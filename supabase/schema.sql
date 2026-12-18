-- Zeiterfassung – Datenbank-Einrichtung für Supabase
-- In Supabase: SQL Editor → „New query“ → diesen Inhalt einfügen → Einladungscode unten ändern → „Run“.
-- Kann gefahrlos mehrmals ausgeführt werden (z. B. um den Einladungscode zu ändern).

------------------------------------------------------------------------------------------------
-- 1) Daten: ein JSON-Dokument pro Benutzer, mit Versionsnummer (erkennt gleichzeitige Änderungen)
------------------------------------------------------------------------------------------------
create table if not exists public.user_data (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  version    integer     not null default 1,
  data       jsonb       not null,
  updated_at timestamptz not null default now()
);

alter table public.user_data enable row level security;

-- Lesen: jede Person nur ihre eigene Zeile
drop policy if exists "eigene Daten lesen" on public.user_data;
create policy "eigene Daten lesen" on public.user_data
  for select to authenticated using ((select auth.uid()) = user_id);

-- Schreiben nur über die Funktion save_user_data (prüft Versionsnummer und Größe)
revoke insert, update, delete, truncate on public.user_data from anon, authenticated;
revoke all on public.user_data from anon;
grant select on public.user_data to authenticated;

create or replace function public.save_user_data(p_version integer, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  cur_version integer;
  cur_data jsonb;
begin
  if uid is null then
    raise exception 'Nicht angemeldet' using errcode = '28000';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'Ungültige Daten' using errcode = '22023';
  end if;
  if octet_length(p_data::text) > 5 * 1024 * 1024 then
    raise exception 'Daten zu groß (max. 5 MB)' using errcode = '22023';
  end if;

  select version, data into cur_version, cur_data
    from public.user_data where user_id = uid for update;

  if not found then
    begin
      insert into public.user_data (user_id, version, data) values (uid, 1, p_data);
      return jsonb_build_object('version', 1);
    exception when unique_violation then
      -- gleichzeitig von einem anderen Gerät angelegt
      select version, data into cur_version, cur_data from public.user_data where user_id = uid;
      return jsonb_build_object('conflict', true, 'version', cur_version, 'data', cur_data);
    end;
  end if;

  if cur_version <> coalesce(p_version, 0) then
    return jsonb_build_object('conflict', true, 'version', cur_version, 'data', cur_data);
  end if;

  update public.user_data
     set version = cur_version + 1, data = p_data, updated_at = now()
   where user_id = uid;
  return jsonb_build_object('version', cur_version + 1);
end;
$$;

revoke execute on function public.save_user_data(integer, jsonb) from public, anon;
grant execute on function public.save_user_data(integer, jsonb) to authenticated;

------------------------------------------------------------------------------------------------
-- 2) Registrierung nur mit Einladungscode
------------------------------------------------------------------------------------------------
create table if not exists public.app_config (
  key   text primary key,
  value text not null
);
alter table public.app_config enable row level security; -- keine Policies: von außen nicht lesbar
revoke all on public.app_config from anon, authenticated;

-- >>> HIER deinen Einladungscode eintragen (leer '' = Registrierung geschlossen) <<<
insert into public.app_config (key, value) values ('invite_code', 'HIER-EINLADUNGSCODE-EINTRAGEN')
  on conflict (key) do update set value = excluded.value;

create or replace function public.check_invite_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  expected text;
begin
  select value into expected from public.app_config where key = 'invite_code';
  if coalesce(expected, '') = '' then
    raise exception 'Registrierung ist geschlossen';
  end if;
  if coalesce(new.raw_user_meta_data ->> 'invite_code', '') <> expected then
    raise exception 'Einladungscode ist falsch';
  end if;
  -- Code nicht beim Benutzer speichern
  new.raw_user_meta_data := new.raw_user_meta_data - 'invite_code';
  return new;
end;
$$;

revoke execute on function public.check_invite_code() from public, anon, authenticated;

drop trigger if exists check_invite_code on auth.users;
create trigger check_invite_code
  before insert on auth.users
  for each row execute function public.check_invite_code();

-- Supabase schreibt die Benutzerdaten nach dem Anlegen noch einmal – auch dabei den Code entfernen
create or replace function public.strip_invite_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.raw_user_meta_data ? 'invite_code' then
    new.raw_user_meta_data := new.raw_user_meta_data - 'invite_code';
  end if;
  return new;
end;
$$;
revoke execute on function public.strip_invite_code() from public, anon, authenticated;

drop trigger if exists strip_invite_code on auth.users;
create trigger strip_invite_code
  before update on auth.users
  for each row execute function public.strip_invite_code();

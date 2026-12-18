# Einrichtung: Supabase + Hostinger

Die Zeiterfassung besteht aus zwei Teilen:

- **Supabase** (kostenlos): Anmeldung und Datenbank.
- **Hostinger**: liefert nur die Seite aus (zeit.michelitsch.org), automatisch aus GitHub.

## 1. Supabase-Projekt anlegen

1. Auf <https://supabase.com> mit dem GitHub-Konto anmelden → **New project**.
2. Name z. B. `zeiterfassung`, ein Datenbank-Passwort vergeben (gut aufheben, wird von der App nicht
   gebraucht), Region **Central EU (Frankfurt)** → **Create new project**. Dauert 1–2 Minuten.

## 2. Datenbank einrichten

1. Links **SQL Editor** → **New query**.
2. Den Inhalt von [`supabase/schema.sql`](supabase/schema.sql) hineinkopieren.
3. In der Zeile mit `HIER-EINLADUNGSCODE-EINTRAGEN` deinen eigenen Einladungscode eintragen
   (z. B. `Sommer-2027-xyz`). Nur wer diesen Code kennt, kann sich registrieren.
4. **Run** klicken → unten muss „Success“ stehen.

Einladungscode später ändern oder Registrierung schließen: im SQL Editor ausführen
```sql
update public.app_config set value = 'NEUER-CODE' where key = 'invite_code';  -- '' = geschlossen
```

## 3. Anmeldung einstellen

1. Links **Authentication** → **Sign In / Providers** → **Email**:
   **Confirm email** ausschalten → **Save**.
   (Der kostenlose Supabase-Mailversand schickt nur an Mitglieder des Projekts – andere Personen würden
   die Bestätigungs-Mail nie bekommen. Der Einladungscode schützt die Registrierung.)
2. **Authentication** → **URL Configuration**: **Site URL** = `https://zeit.michelitsch.org` → **Save**.

## 4. App mit Supabase verbinden (`config.js`)

1. Links **Project Settings** (Zahnrad) → **API** bzw. **Data API** / **API Keys**.
2. Die **Project URL** (`https://….supabase.co`) und den **anon public** bzw. **publishable** Schlüssel
   kopieren.
3. In [`config.js`](config.js) eintragen. Diese beiden Werte sind öffentlich und dürfen auf GitHub stehen.

> ⚠️ Den **service_role**- bzw. **secret**-Schlüssel **niemals** in `config.js` oder sonst irgendwo
> eintragen – er hätte Zugriff auf alle Daten. Die App verweigert den Start, falls er dort steht.

## 5. Hostinger

Hostinger holt sich bei jeder Änderung auf GitHub (`main`) automatisch die neuen Dateien
(hPanel → Website → **GIT**, automatische Bereitstellung). Es ist nichts weiter einzurichten –
PHP und die MySQL-Datenbank werden nicht mehr gebraucht.

Hinweis: Die Bereitstellung ersetzt den kompletten Ordner `public_html`. Dateien, die nur dort und nicht
auf GitHub liegen, werden dabei gelöscht.

## 6. Konto anlegen und alte Daten übernehmen

1. `https://zeit.michelitsch.org` öffnen → **Registrieren** (Name, E-Mail, Passwort, Einladungscode).
2. Daten aus einer früheren Version: **👤** → **JSON importieren** → Sicherungsdatei wählen → **Speichern**.

## Sicherung

Der Knopf **💾 JSON-Sicherung** lädt alle eigenen Daten als Datei herunter
(`zeiterfassung-JJJJ-MM-TT_hh-mm.json`). Über **👤 → JSON importieren** lässt sie sich jederzeit
wieder einspielen. Supabase sichert die Datenbank zusätzlich selbst (kostenloser Plan: tägliche
Sicherungen der letzten Tage).

## Notfall: Server (Supabase) nicht erreichbar

1. Auf der Anmeldeseite **„Server nicht erreichbar? JSON-Sicherung ohne Anmeldung öffnen“** klicken und die
   letzte Sicherungsdatei wählen.
2. Die App läuft dann im **lokalen Modus** (Knopf **💻 Lokaler Modus**): alles funktioniert wie gewohnt, die
   Daten werden aber nur in diesem Browser gespeichert. Bitte regelmäßig **💾 JSON-Sicherung** drücken.
3. Wenn der Server wieder geht: **💻 Lokaler Modus → Lokalen Modus beenden** (lädt automatisch eine
   Sicherung herunter), anmelden und **👤 → JSON importieren** → **Speichern**.

## Feiertage

Gesetzliche Feiertage in Österreich sind automatisch eingetragen. Weitere freie Tage (z. B. 24./31.12.,
Landesfeiertag) in der Spalte **Feiertag** anhaken – der Tag zählt dann mit Soll = 0. Arbeitszeit an einem
Feiertag zählt als Überstunden.

Hinweis zum kostenlosen Plan: Ein Supabase-Projekt, das 7 Tage lang gar nicht benutzt wurde, wird
pausiert und muss dann im Supabase-Dashboard mit einem Klick wieder gestartet werden.

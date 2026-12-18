"use strict";
/* Speicher-Schicht: Anmeldung und Daten laufen über Supabase (Auth + Postgres, siehe supabase/schema.sql).
   Pro Benutzer gibt es ein JSON-Dokument mit Versionsnummer; gleichzeitige Änderungen auf mehreren
   Geräten werden darüber erkannt. Eine Kopie bleibt im Browser, damit die App auch offline
   funktioniert; Änderungen ohne Verbindung werden beim nächsten Speichern hochgeladen.
   Es wird bewusst keine fremde Bibliothek geladen – die Supabase-Schnittstellen werden direkt angesprochen. */
const Store = (() => {
  const CFG = window.ZE_CONFIG || {};
  const BASE = String(CFG.supabaseUrl || "").trim().replace(/\/+$/, "");
  const KEY = String(CFG.supabaseKey || "").trim();
  const LS_SESSION = "ze.session";
  // Schlüssel früherer Versionen (Google Drive, PHP-API) – werden nicht mehr gebraucht
  const OLD_KEYS = ["ze.mode", "ze.etag", "ze.pending", "ze.gdToken", "ze.gdUser", "ze.gdFile", "ze.user"];
  const CONFLICT_MSG =
    "Deine Daten wurden inzwischen auf einem anderen Gerät geändert, und dieses Gerät hat noch nicht hochgeladene Änderungen.\n\n" +
    "OK = Version vom Server übernehmen (Änderungen auf diesem Gerät verwerfen)\n" +
    "Abbrechen = Daten dieses Geräts speichern (überschreibt die Server-Version)";
  const MESSAGES = {
    invalid_credentials: "E-Mail oder Passwort ist falsch.",
    invalid_grant: "E-Mail oder Passwort ist falsch.",
    email_not_confirmed: "Bitte bestätige zuerst deine E-Mail-Adresse (Link in der Bestätigungs-Mail).",
    user_already_exists: "Diese E-Mail-Adresse ist schon registriert – bitte anmelden.",
    email_exists: "Diese E-Mail-Adresse ist schon registriert – bitte anmelden.",
    weak_password: "Das Passwort ist zu schwach (mindestens 8 Zeichen).",
    same_password: "Das neue Passwort muss sich vom alten unterscheiden.",
    over_request_rate_limit: "Zu viele Versuche – bitte in ein paar Minuten erneut versuchen.",
    over_email_send_rate_limit: "Zu viele E-Mails verschickt – bitte später erneut versuchen.",
    signup_disabled: "Die Registrierung ist derzeit abgeschaltet.",
    email_address_invalid: "Diese E-Mail-Adresse wird nicht akzeptiert.",
    validation_failed: "Ungültige Eingabe – bitte E-Mail-Adresse prüfen.",
  };

  let session = null; // { access_token, refresh_token, expires_at, user: { id, email, name } }
  let user = null;
  let refreshing = null;
  // Lokaler Modus (ohne Konto/Server, z. B. wenn Supabase nicht erreichbar ist):
  // Die Daten liegen nur in diesem Browser unter ze.ulocal.*; es wird nichts hochgeladen.
  const LS_LOCAL = "ze.local";
  const LOCAL_USER = { id: "local", email: "", name: "Lokal (ohne Server)", local: true };
  const isLocal = () => !!user && user.local === true;

  const key = (name) => `ze.u${user.id}.${name}`;
  function readJSON(k) {
    try { return JSON.parse(localStorage.getItem(k)); } catch { return null; }
  }
  const baseVersion = () => Number(localStorage.getItem(key("version")) || 0);
  const isPending = () => !!user && !isLocal() && localStorage.getItem(key("pending")) === "1";
  const writeCache = (d) => localStorage.setItem(key("data"), JSON.stringify(d));
  function setSession(s) {
    session = s;
    user = s ? s.user : null;
    if (s) localStorage.setItem(LS_SESSION, JSON.stringify(s));
    else localStorage.removeItem(LS_SESSION);
  }
  function makeError(message, extra = {}) { return Object.assign(new Error(message), extra); }
  // Schutz vor Verwechslung: Der geheime Schlüssel hätte vollen Zugriff auf alle Daten.
  function isSecretKey(k) {
    if (k.startsWith("sb_secret_")) return true;
    try { return JSON.parse(atob(k.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role === "service_role"; }
    catch { return false; }
  }
  const SECRET_KEY = isSecretKey(KEY);

  function translate(json, status) {
    if (json) {
      const code = json.error_code || json.error;
      if (code && MESSAGES[code]) return MESSAGES[code];
      const msg = json.msg || json.message || json.error_description || "";
      // Fehler aus dem Datenbank-Trigger (Einladungscode) kommen bei Supabase nur als Sammelmeldung an
      if (/database error saving new user/i.test(msg)) return "Registrierung abgelehnt – ist der Einladungscode richtig?";
      if (msg) return msg;
    }
    if (status === 0) return "keine Verbindung zum Server";
    return `Serverfehler ${status}`;
  }

  // Aufruf einer Supabase-Schnittstelle. Fehler: e.offline (keine Verbindung) oder e.status (HTTP-Status).
  async function request(path, { method = "GET", body, token } = {}) {
    if (!BASE || !KEY) {
      throw makeError(translateConfig(), { config: true });
    }
    if (SECRET_KEY) {
      throw makeError("In config.js steht der GEHEIME Supabase-Schlüssel! Bitte sofort durch den „anon“/„publishable“-Schlüssel ersetzen und den geheimen Schlüssel in Supabase neu erzeugen.", { config: true });
    }
    // Publishable-Schlüssel (sb_publishable_…) gehören nur in „apikey“, nicht in „Authorization“
    const headers = { apikey: KEY };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    let r;
    try {
      r = await fetch(BASE + path, { method, headers, cache: "no-store",
        body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw makeError("keine Verbindung zum Server", { offline: true });
    }
    const text = await r.text();
    let json = null;
    if (text) { try { json = JSON.parse(text); } catch { /* keine JSON-Antwort */ } }
    if (!r.ok) throw makeError(translate(json, r.status), { status: r.status, body: json });
    return json;
  }

  /* ---------- Sitzung ---------- */
  function sessionFrom(r, fallbackUser) {
    const u = r.user || fallbackUser || {};
    const meta = u.user_metadata || {};
    return {
      access_token: r.access_token,
      refresh_token: r.refresh_token,
      expires_at: Number(r.expires_at) || Math.floor(Date.now() / 1000) + Number(r.expires_in || 3600),
      user: { id: u.id, email: u.email, name: meta.name || (u.name ?? "") },
    };
  }
  function refresh() {
    if (!refreshing) {
      const rt = session && session.refresh_token;
      refreshing = (async () => {
        if (!rt) throw makeError("Nicht angemeldet", { status: 401 });
        try {
          const r = await request("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: rt } });
          setSession(sessionFrom(r, session.user));
        } catch (e) {
          if (e.offline || !e.status || e.status >= 500 || e.status === 429) throw e;
          setSession(null); // Sitzung ungültig (abgemeldet, Passwort geändert, abgelaufen)
          throw makeError("Anmeldung abgelaufen", { status: 401 });
        }
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }
  async function accessToken() {
    if (!session) throw makeError("Nicht angemeldet", { status: 401 });
    if (session.expires_at - 60 < Date.now() / 1000) await refresh();
    return session.access_token;
  }
  // Aufruf mit Anmeldung; bei abgelaufenem Token einmal erneuern und wiederholen
  async function authed(path, opts = {}) {
    try {
      return await request(path, { ...opts, token: await accessToken() });
    } catch (e) {
      if (e.status !== 401 || !session) throw e;
      await refresh();
      return request(path, { ...opts, token: session.access_token });
    }
  }

  // Rückkehr vom Bestätigungslink aus der E-Mail: #access_token=…&refresh_token=…
  async function sessionFromUrl() {
    if (!location.hash || location.hash.length < 2) return null;
    const p = new URLSearchParams(location.hash.slice(1));
    if (!p.has("access_token") && !p.has("error_description")) return null;
    history.replaceState(null, "", location.pathname + location.search);
    if (p.has("error_description")) return { error: "Bestätigungslink ungültig oder abgelaufen – bitte einfach anmelden." };
    const u = await request("/auth/v1/user", { token: p.get("access_token") });
    setSession(sessionFrom({
      access_token: p.get("access_token"), refresh_token: p.get("refresh_token"),
      expires_at: p.get("expires_at"), expires_in: p.get("expires_in"),
    }, u));
    return { user };
  }

  /* ---------- Anmeldung ---------- */
  // Liefert { user, offline?, error? } – user null bedeutet: Anmeldung nötig.
  async function init() {
    OLD_KEYS.forEach((k) => localStorage.removeItem(k));
    if (localStorage.getItem(LS_LOCAL) === "1") {
      user = LOCAL_USER;
      return { user, local: true };
    }
    try {
      const fromUrl = await sessionFromUrl();
      if (fromUrl) return fromUrl.error ? { user: null, error: fromUrl.error } : fromUrl;
    } catch (e) {
      return { user: null, error: e.message };
    }
    const saved = readJSON(LS_SESSION);
    if (!saved || !saved.user || !saved.user.id) return { user: null, error: BASE && KEY ? "" : translateConfig() };
    setSession(saved);
    try {
      await accessToken();
      return { user };
    } catch (e) {
      if (e.offline) return { user, offline: true };
      if (e.status === 401) return { user: null };
      return { user, offline: true, error: e.message };
    }
  }
  function translateConfig() {
    return "Die App ist noch nicht mit Supabase verbunden (config.js ausfüllen, siehe ANLEITUNG.md).";
  }
  async function login(email, password) {
    const r = await request("/auth/v1/token?grant_type=password", { method: "POST", body: { email, password } });
    setSession(sessionFrom(r));
    return user;
  }
  // Liefert { user } oder { confirm: true }, wenn die E-Mail-Adresse erst bestätigt werden muss.
  async function register(name, email, password, code) {
    const redirect = encodeURIComponent(location.origin + location.pathname);
    const r = await request(`/auth/v1/signup?redirect_to=${redirect}`, {
      method: "POST", body: { email, password, data: { name, invite_code: code } },
    });
    if (r && r.access_token) { setSession(sessionFrom(r)); return { user }; }
    return { confirm: true };
  }
  // Lokalen Modus mit Daten (z. B. aus einer JSON-Sicherung) starten – ohne Anmeldung.
  function startLocal(d) {
    setSession(null);
    user = LOCAL_USER;
    localStorage.setItem(LS_LOCAL, "1");
    d.saved_at = new Date().toISOString();
    writeCache(d);
    return user;
  }
  // Abmelden entfernt auch die lokale Kopie (wichtig auf gemeinsam genutzten Geräten).
  // Im lokalen Modus: lokalen Modus beenden und die Daten aus diesem Browser löschen.
  async function logout() {
    if (isLocal()) {
      ["data", "version", "pending"].forEach((n) => localStorage.removeItem(key(n)));
      localStorage.removeItem(LS_LOCAL);
      user = null;
      return;
    }
    if (session) {
      try { await request("/auth/v1/logout?scope=local", { method: "POST", token: session.access_token }); }
      catch { /* offline – Token läuft von selbst ab */ }
    }
    if (user) ["data", "version", "pending"].forEach((n) => localStorage.removeItem(key(n)));
    setSession(null);
  }
  async function changePassword(oldPw, newPw) {
    let r;
    try {
      r = await request("/auth/v1/token?grant_type=password", { method: "POST", body: { email: user.email, password: oldPw } });
    } catch (e) {
      if (e.status === 400) throw makeError("Das aktuelle Passwort ist falsch.");
      throw e;
    }
    setSession(sessionFrom(r)); // frische Anmeldung – Supabase verlangt sie fürs Passwortändern
    await request("/auth/v1/user", { method: "PUT", token: session.access_token, body: { password: newPw } });
    // andere Geräte abmelden
    try { await request("/auth/v1/logout?scope=others", { method: "POST", token: session.access_token }); } catch { /* egal */ }
  }

  /* ---------- Daten ---------- */
  async function put(d, base) {
    const r = await authed("/rest/v1/rpc/save_user_data", { method: "POST", body: { p_version: base, p_data: d } });
    if (r && r.conflict) {
      throw makeError("Konflikt", { status: 409, body: { version: Number(r.version || 0), data: r.data || null } });
    }
    localStorage.setItem(key("version"), String(r.version));
    localStorage.removeItem(key("pending"));
  }
  async function fetchRemote() {
    const rows = await authed("/rest/v1/user_data?select=version,data");
    const row = Array.isArray(rows) ? rows[0] : null;
    return row ? { version: Number(row.version), data: row.data } : { version: 0, data: null };
  }

  // remote = { version, data } vom Server. Liefert die Daten, die nun gelten.
  async function resolveConflict(local, remote) {
    if (!remote || !remote.data) { await put(local, remote ? remote.version : 0); return local; }
    if (confirm(CONFLICT_MSG)) {
      writeCache(remote.data);
      localStorage.setItem(key("version"), String(remote.version));
      localStorage.removeItem(key("pending"));
      return remote.data;
    }
    await put(local, remote.version);
    return local;
  }

  // Liefert { data, info, warn? }. Wirft bei abgelaufener Anmeldung (e.status === 401).
  async function load() {
    const cache = readJSON(key("data"));
    if (isLocal()) {
      return { data: cache, info: "Lokaler Modus – Daten nur in diesem Browser, bitte regelmäßig JSON-Sicherung herunterladen", warn: true };
    }
    let remote;
    try {
      remote = await fetchRemote();
    } catch (e) {
      if (e.status === 401) throw e;
      return { data: cache, info: `Server nicht erreichbar (${e.message}) – lokale Kopie`, warn: true };
    }
    if (!remote.version) {
      // Noch nichts auf dem Server: vorhandene lokale Kopie hochladen
      if (!cache) return { data: null, info: "Willkommen! Noch keine Daten gespeichert." };
      localStorage.setItem(key("version"), "0");
      const res = await save(cache);
      return { data: res.replaced || cache, info: res.message, warn: res.warn };
    }
    if (isPending() && cache) {
      if (baseVersion() === remote.version) {
        const res = await save(cache);
        return { data: res.replaced || cache, info: res.message, warn: res.warn };
      }
      try {
        const d = await resolveConflict(cache, remote);
        return { data: d, info: d === cache ? "Änderungen dieses Geräts hochgeladen" : "Server-Version übernommen" };
      } catch (e) {
        return { data: cache, info: `Nicht hochgeladen (${e.message}) – lokale Kopie`, warn: true };
      }
    }
    writeCache(remote.data);
    localStorage.setItem(key("version"), String(remote.version));
    return { data: remote.data, info: "Daten geladen" };
  }

  // Speichert lokal und lädt zu Supabase hoch.
  // Liefert { message, warn?, replaced?, relogin? } – replaced = übernommene Server-Daten.
  async function save(d) {
    if (!user) return { message: "Abgemeldet – bitte neu anmelden", warn: true, relogin: true };
    d.saved_at = new Date().toISOString();
    writeCache(d);
    const time = new Date().toLocaleTimeString("de-AT");
    if (isLocal()) return { message: `Lokal gespeichert ${time} (ohne Server)` };
    localStorage.setItem(key("pending"), "1");
    const cacheUser = user;
    try {
      try {
        await put(d, baseVersion());
      } catch (e) {
        if (e.status !== 409) throw e;
        const result = await resolveConflict(d, e.body);
        if (result !== d) return { message: "Server-Version übernommen", replaced: result };
      }
      return { message: `Gespeichert ${time}` };
    } catch (e) {
      if (e.status === 401) {
        user = cacheUser; // lokale Kopie bleibt dem Konto zugeordnet, bis neu angemeldet wird
        return { message: "Abgemeldet – Änderungen sind nur lokal gespeichert", warn: true, relogin: true };
      }
      return { message: `Nicht hochgeladen (${e.message}) – lokal gespeichert, wird später übertragen`, warn: true };
    }
  }

  const status = () => ({ user, pending: isPending(), local: isLocal() });

  return { init, login, register, startLocal, logout, changePassword, load, save, status };
})();

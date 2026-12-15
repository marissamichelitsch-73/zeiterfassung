"use strict";
/* Speicher-Schicht: Die Daten liegen pro Benutzer in der MySQL-Datenbank (PHP-API unter api/).
   Eine Kopie bleibt im Browser, damit die App auch offline funktioniert; Änderungen ohne
   Verbindung werden beim nächsten Speichern hochgeladen. Gleichzeitige Änderungen auf
   mehreren Geräten werden über eine Versionsnummer erkannt. */
const Store = (() => {
  const API = "api/index.php";
  const LS_USER = "ze.user";
  // Schlüssel der früheren Version (Google Drive) – werden nicht mehr gebraucht
  const OLD_KEYS = ["ze.mode", "ze.etag", "ze.pending", "ze.gdToken", "ze.gdUser", "ze.gdFile"];
  const CONFLICT_MSG =
    "Deine Daten wurden inzwischen auf einem anderen Gerät geändert, und dieses Gerät hat noch nicht hochgeladene Änderungen.\n\n" +
    "OK = Version vom Server übernehmen (Änderungen auf diesem Gerät verwerfen)\n" +
    "Abbrechen = Daten dieses Geräts speichern (überschreibt die Server-Version)";

  let user = null;

  const key = (name) => `ze.u${user.id}.${name}`;
  function readJSON(k) {
    try { return JSON.parse(localStorage.getItem(k)); } catch { return null; }
  }
  const baseVersion = () => Number(localStorage.getItem(key("version")) || 0);
  const isPending = () => !!user && localStorage.getItem(key("pending")) === "1";
  const writeCache = (d) => localStorage.setItem(key("data"), JSON.stringify(d));
  function setUser(u) {
    user = u;
    if (u) localStorage.setItem(LS_USER, JSON.stringify(u));
    else localStorage.removeItem(LS_USER);
  }

  // Aufruf der Server-API. Fehler: e.offline (keine Verbindung) oder e.status (HTTP-Status).
  async function api(action, body) {
    const opts = { method: body === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store",
      headers: { "X-ZE-Request": "1" } };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    let r;
    try {
      r = await fetch(`${API}?action=${action}`, opts);
    } catch {
      const e = new Error("keine Verbindung zum Server");
      e.offline = true;
      throw e;
    }
    let json = null;
    try { json = await r.json(); } catch { /* keine JSON-Antwort */ }
    if (!r.ok || !json) {
      const e = new Error((json && json.error) ||
        (r.ok ? "Ungültige Antwort vom Server (läuft PHP?)" : `Serverfehler ${r.status}`));
      e.status = r.status;
      e.body = json;
      throw e;
    }
    return json;
  }

  /* ---------- Anmeldung ---------- */
  // Liefert { user, offline? } – user null bedeutet: Anmeldung nötig.
  async function init() {
    OLD_KEYS.forEach((k) => localStorage.removeItem(k));
    try {
      const r = await api("me");
      setUser(r.user);
      return { user };
    } catch (e) {
      if (e.offline) { user = readJSON(LS_USER); return { user, offline: true }; }
      if (e.status === 401) { user = null; return { user: null }; }
      throw e;
    }
  }
  async function login(email, password) {
    setUser((await api("login", { email, password })).user);
    return user;
  }
  async function register(name, email, password, code) {
    setUser((await api("register", { name, email, password, code })).user);
    return user;
  }
  // Abmelden entfernt auch die lokale Kopie (wichtig auf gemeinsam genutzten Geräten).
  async function logout() {
    try { await api("logout", {}); } catch { /* offline – Cookie läuft von selbst ab */ }
    if (user) ["data", "version", "pending"].forEach((n) => localStorage.removeItem(key(n)));
    setUser(null);
  }
  function changePassword(oldPw, newPw) {
    return api("password", { old: oldPw, new: newPw });
  }

  /* ---------- Daten ---------- */
  async function put(d, base) {
    const r = await api("data", { version: base, data: d });
    localStorage.setItem(key("version"), String(r.version));
    localStorage.removeItem(key("pending"));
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
    let remote;
    try {
      remote = await api("data");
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

  // Speichert lokal und lädt auf den Server hoch.
  // Liefert { message, warn?, replaced?, relogin? } – replaced = übernommene Server-Daten.
  async function save(d) {
    d.saved_at = new Date().toISOString();
    writeCache(d);
    localStorage.setItem(key("pending"), "1");
    const time = new Date().toLocaleTimeString("de-AT");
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
        return { message: "Abgemeldet – Änderungen sind nur lokal gespeichert", warn: true, relogin: true };
      }
      return { message: `Nicht hochgeladen (${e.message}) – lokal gespeichert, wird später übertragen`, warn: true };
    }
  }

  const status = () => ({ user, pending: isPending() });

  return { init, login, register, logout, changePassword, load, save, status };
})();

"use strict";
/* Speicher-Schicht: "Nur dieses Gerät" (localStorage) oder Google Drive.
   Eine lokale Kopie wird immer im Browser gehalten, damit die App auch offline funktioniert. */
const Store = (() => {
  const LS = {
    data: "ze.data", mode: "ze.mode", etag: "ze.etag", pending: "ze.pending",
    gdToken: "ze.gdToken", gdUser: "ze.gdUser", gdFile: "ze.gdFile",
  };
  const LABELS = { local: "Nur dieses Gerät", gdrive: "Google Drive" };
  const GD_SCOPE = "https://www.googleapis.com/auth/drive.file";
  const cfg = window.ZE_CONFIG || {};
  const gClientId = () => (cfg.googleClientId || "").trim();
  const gdName = () => cfg.googleFile || "zeiterfassung.json";

  function readCache() {
    try { return JSON.parse(localStorage.getItem(LS.data)); } catch { return null; }
  }
  function writeCache(d) { localStorage.setItem(LS.data, JSON.stringify(d)); }
  const mode = () => (localStorage.getItem(LS.mode) === "gdrive" ? "gdrive" : "local");

  // Einmalige Übernahme aus der früheren Version (lokaler Python-Server).
  async function migrateFromServer() {
    if (readCache()) return;
    try {
      const r = await fetch("api/data", { cache: "no-store" });
      if (r.ok && (r.headers.get("content-type") || "").includes("json")) writeCache(await r.json());
    } catch { /* kein Server – egal */ }
  }

  /* ---------- Google-Anmeldung (Google Identity Services) ---------- */
  let gisLoad = null, gTokenClient = null, gPending = null;
  const gisReady = () => !!(window.google && google.accounts && google.accounts.oauth2);

  function gToken() {
    try {
      const t = JSON.parse(localStorage.getItem(LS.gdToken));
      return t && t.exp > Date.now() + 60000 ? t.token : "";
    } catch { return ""; }
  }

  function loadGis() {
    if (!gClientId()) return Promise.resolve(false);
    if (gisReady()) return Promise.resolve(true);
    if (!gisLoad) gisLoad = new Promise((res) => {
      const s = document.createElement("script");
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.onload = () => res(true);
      s.onerror = () => { gisLoad = null; res(false); };
      document.head.appendChild(s);
    });
    return gisLoad;
  }

  // Muss direkt aus einem Klick aufgerufen werden (öffnet ein Google-Popup).
  function connectGoogle() {
    return new Promise((resolve, reject) => {
      if (!gClientId()) return reject(new Error("Google Drive ist noch nicht eingerichtet (googleClientId in config.js fehlt)"));
      if (!gisReady()) return reject(new Error("Google-Anmeldung nicht verfügbar (offline?)"));
      if (!gTokenClient) {
        gTokenClient = google.accounts.oauth2.initTokenClient({
          client_id: gClientId(), scope: GD_SCOPE,
          callback: (r) => gPending && gPending.ok(r),
          error_callback: (e) => gPending && gPending.fail(e),
        });
      }
      gPending = {
        ok: async (r) => {
          gPending = null;
          if (r.error) return reject(new Error("Google-Anmeldung: " + (r.error_description || r.error)));
          localStorage.setItem(LS.gdToken, JSON.stringify({ token: r.access_token, exp: Date.now() + r.expires_in * 1000 }));
          try {
            const a = await gdFetch("drive/v3/about?fields=user(emailAddress)");
            if (a.ok) localStorage.setItem(LS.gdUser, (await a.json()).user.emailAddress);
          } catch { /* nur Anzeige */ }
          resolve();
        },
        fail: (e) => {
          gPending = null;
          reject(new Error(e && e.type === "popup_failed_to_open"
            ? "Google-Fenster wurde blockiert – bitte Popups für diese Seite erlauben"
            : "Google-Anmeldung abgebrochen"));
        },
      };
      const hint = localStorage.getItem(LS.gdUser);
      gTokenClient.requestAccessToken(hint ? { prompt: "", login_hint: hint } : { prompt: "consent" });
    });
  }

  function logoutGoogle() {
    const t = gToken();
    if (t && gisReady()) google.accounts.oauth2.revoke(t, () => {});
    [LS.gdToken, LS.gdUser, LS.gdFile, LS.etag, LS.pending].forEach((k) => localStorage.removeItem(k));
  }

  /* ---------- Google Drive API v3 (Berechtigung drive.file: nur eigene App-Dateien) ---------- */
  async function gdFetch(url, opts = {}) {
    const r = await fetch("https://www.googleapis.com/" + url, {
      cache: "no-store", ...opts,
      headers: { Authorization: "Bearer " + gToken(), ...(opts.headers || {}) },
    });
    if (r.status === 401) {
      localStorage.removeItem(LS.gdToken);
      throw new Error("Google-Anmeldung abgelaufen");
    }
    return r;
  }
  const gdError = (r) => new Error(`Google-Drive-Fehler ${r.status}`);
  const conflict = () => { const e = new Error("Konflikt"); e.conflict = true; return e; };

  async function gdFileId() {
    const known = localStorage.getItem(LS.gdFile);
    if (known) return known;
    const q = encodeURIComponent(`name='${gdName()}' and trashed=false`);
    const r = await gdFetch(`drive/v3/files?q=${q}&spaces=drive&orderBy=modifiedTime%20desc&fields=files(id)`);
    if (!r.ok) throw gdError(r);
    const f = (await r.json()).files[0];
    if (f) localStorage.setItem(LS.gdFile, f.id);
    return f ? f.id : null;
  }

  async function gdMeta(id) {
    const r = await gdFetch(`drive/v3/files/${id}?fields=version,trashed`);
    if (r.status === 404) return null;
    if (!r.ok) throw gdError(r);
    const m = await r.json();
    return m.trashed ? null : m;
  }

  // Liefert { id, meta } der aktuellen Datei oder { id: null }.
  async function gdLocate() {
    let id = await gdFileId();
    let meta = id && await gdMeta(id);
    if (id && !meta) {
      localStorage.removeItem(LS.gdFile);
      id = await gdFileId();
      meta = id && await gdMeta(id);
    }
    return meta ? { id, meta } : { id: null };
  }

  async function cloudGet() {
    const { id, meta } = await gdLocate();
    if (!id) return null;
    const r = await gdFetch(`drive/v3/files/${id}?alt=media`);
    if (!r.ok) throw gdError(r);
    return { data: await r.json(), etag: meta.version };
  }

  async function cloudPut(d, etag) {
    const json = JSON.stringify(d, null, 2);
    const { id, meta } = await gdLocate();
    let version;
    if (id) {
      // Drive kennt kein If-Match – Version vorher vergleichen.
      if (!etag || meta.version !== etag) throw conflict();
      const r = await gdFetch(`upload/drive/v3/files/${id}?uploadType=media&fields=version`, {
        method: "PATCH", body: json, headers: { "Content-Type": "application/json" },
      });
      if (!r.ok) throw gdError(r);
      version = (await r.json()).version;
    } else {
      const b = "ze" + Date.now();
      const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n` +
        JSON.stringify({ name: gdName(), mimeType: "application/json" }) +
        `\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${json}\r\n--${b}--`;
      const r = await gdFetch("upload/drive/v3/files?uploadType=multipart&fields=id,version", {
        method: "POST", body, headers: { "Content-Type": `multipart/related; boundary=${b}` },
      });
      if (!r.ok) throw gdError(r);
      const f = await r.json();
      localStorage.setItem(LS.gdFile, f.id);
      version = f.version;
    }
    localStorage.setItem(LS.etag, version);
    localStorage.removeItem(LS.pending);
  }

  // Lokale, noch nicht hochgeladene Daten mit Google Drive abgleichen.
  async function syncLocal(local) {
    const flag = localStorage.getItem(LS.pending);
    const remote = await cloudGet();
    if (!remote) { await cloudPut(local, null); return local; }
    const etag = localStorage.getItem(LS.etag);
    if (flag === "1" && etag === remote.etag) { await cloudPut(local, etag); return local; }
    const useCloud = confirm(flag === "migrate"
      ? "In Google Drive gibt es bereits Zeiterfassungs-Daten.\n\nOK = Google-Drive-Daten verwenden\nAbbrechen = Daten dieses Geräts hochladen (überschreibt Google Drive)"
      : "Die Daten in Google Drive wurden auf einem anderen Gerät geändert, und dieses Gerät hat noch nicht hochgeladene Änderungen.\n\nOK = Google-Drive-Version übernehmen (Änderungen hier verwerfen)\nAbbrechen = Daten dieses Geräts hochladen (überschreibt Google Drive)");
    if (useCloud) {
      localStorage.setItem(LS.etag, remote.etag);
      localStorage.removeItem(LS.pending);
      return remote.data;
    }
    await cloudPut(local, remote.etag);
    return local;
  }

  async function load() {
    await migrateFromServer();
    const cache = readCache();
    if (mode() !== "gdrive") return { data: cache, info: "Daten geladen (nur dieses Gerät)" };
    await loadGis();
    if (!gToken()) return { data: cache, info: "Google Drive: nicht angemeldet – lokale Kopie. Zum Verbinden „Speichern“ klicken.", warn: true };
    try {
      let d;
      if (localStorage.getItem(LS.pending) && cache) {
        d = await syncLocal(cache);
      } else {
        const remote = await cloudGet();
        if (remote) { d = remote.data; localStorage.setItem(LS.etag, remote.etag); }
        else { d = cache; if (d) await cloudPut(d, null); }
      }
      if (d) writeCache(d);
      return { data: d, info: `Daten geladen (Google Drive · ${localStorage.getItem(LS.gdUser) || ""})` };
    } catch (e) {
      return { data: cache, info: `Google Drive nicht erreichbar – lokale Kopie (${e.message})`, warn: true };
    }
  }

  // Liefert { message, warn, replaced? } – replaced = übernommene Google-Drive-Daten.
  async function save(d) {
    d.saved_at = new Date().toISOString();
    writeCache(d);
    const time = new Date().toLocaleTimeString("de-AT");
    if (mode() !== "gdrive") return { message: `Gespeichert ${time} (nur dieses Gerät)` };
    if (localStorage.getItem(LS.pending) !== "migrate") localStorage.setItem(LS.pending, "1");
    if (!gToken()) return { message: "Google Drive nicht verbunden – nur im Browser gespeichert", warn: true };
    try {
      let result = d;
      if (localStorage.getItem(LS.pending) === "migrate") {
        result = await syncLocal(d);
      } else {
        try { await cloudPut(d, localStorage.getItem(LS.etag)); }
        catch (e) { if (!e.conflict) throw e; result = await syncLocal(d); }
      }
      if (result !== d) { writeCache(result); return { message: "Google-Drive-Version übernommen", replaced: result }; }
      return { message: `Gespeichert ${time} (Google Drive)` };
    } catch (e) {
      return { message: `Google Drive nicht erreichbar (${e.message}) – im Browser gespeichert, wird später hochgeladen`, warn: true };
    }
  }

  function setMode(m, currentData) {
    if (currentData) writeCache(currentData);
    if (m === "gdrive" && mode() !== "gdrive") {
      localStorage.setItem(LS.pending, "migrate");
      localStorage.removeItem(LS.etag);
    }
    if (m !== "gdrive") localStorage.removeItem(LS.pending);
    localStorage.setItem(LS.mode, m);
  }

  // true, wenn vor dem Speichern eine (Popup-)Anmeldung bei Google nötig ist.
  const needsConnect = () => mode() === "gdrive" && !gToken() && !!gClientId() && gisReady();

  function status() {
    const m = mode();
    return {
      mode: m, label: LABELS[m], cloud: m === "gdrive", ready: m !== "gdrive" || !!gToken(),
      gdConfigured: !!gClientId(), gdUser: localStorage.getItem(LS.gdUser) || "",
      gdReady: !!gToken(), gdFile: gdName(), pending: !!localStorage.getItem(LS.pending),
    };
  }

  return { load, save, setMode, status, LABELS, loadGis, connectGoogle, logoutGoogle, needsConnect };
})();

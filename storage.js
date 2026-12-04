"use strict";
/* Speicher-Schicht: Browser (localStorage), PC-Server (api/data) oder OneDrive (Microsoft Graph).
   Eine lokale Kopie wird immer im Browser gehalten, damit die App auch offline funktioniert. */
const Store = (() => {
  const LS = {
    data: "ze.data", mode: "ze.mode", clientId: "ze.clientId",
    etag: "ze.etag", pending: "ze.pending",
  };
  const SCOPES = ["Files.ReadWrite"];
  const GRAPH = "https://graph.microsoft.com/v1.0/me/drive/root:/";
  const LABELS = { local: "Nur dieses Gerät", server: "PC-Server", onedrive: "OneDrive" };
  const cfg = window.ZE_CONFIG || {};

  let serverAvailable = false;
  let msalApp = null;
  let account = null;
  let msalError = "";

  const clientId = () => localStorage.getItem(LS.clientId) || cfg.onedriveClientId || "";
  const filePath = () => cfg.onedriveFile || "Apps/Zeiterfassung/zeiterfassung.json";
  const fileUrl = () => GRAPH + filePath().split("/").map(encodeURIComponent).join("/");
  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, "");

  function readCache() {
    try { return JSON.parse(localStorage.getItem(LS.data)); } catch { return null; }
  }
  function writeCache(d) { localStorage.setItem(LS.data, JSON.stringify(d)); }

  function mode() {
    const m = localStorage.getItem(LS.mode);
    return m || (serverAvailable ? "server" : "local");
  }

  async function detectServer() {
    try {
      const r = await fetch("api/data", { cache: "no-store" });
      serverAvailable = r.ok && (r.headers.get("content-type") || "").includes("json");
    } catch { serverAvailable = false; }
  }

  async function initMsal() {
    if (!clientId() || !window.msal) return;
    if (msalApp && msalApp.zeClientId === clientId()) return;
    msalApp = new msal.PublicClientApplication({
      auth: {
        clientId: clientId(),
        authority: "https://login.microsoftonline.com/common",
        redirectUri: redirectUri(),
      },
      cache: { cacheLocation: "localStorage" },
    });
    msalApp.zeClientId = clientId();
    await msalApp.initialize();
    const res = await msalApp.handleRedirectPromise();
    account = (res && res.account) || msalApp.getAllAccounts()[0] || null;
  }

  async function token() {
    if (!account) throw new Error("Nicht bei OneDrive angemeldet");
    try {
      return (await msalApp.acquireTokenSilent({ scopes: SCOPES, account })).accessToken;
    } catch (e) {
      if (e instanceof msal.InteractionRequiredAuthError) {
        await msalApp.acquireTokenRedirect({ scopes: SCOPES, account });
      }
      throw e;
    }
  }

  async function cloudGet() {
    const r = await fetch(fileUrl(), { headers: { Authorization: "Bearer " + (await token()) } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`OneDrive-Fehler ${r.status}`);
    const meta = await r.json();
    const c = await fetch(meta["@microsoft.graph.downloadUrl"], { cache: "no-store" });
    if (!c.ok) throw new Error(`OneDrive-Download fehlgeschlagen (${c.status})`);
    return { data: await c.json(), etag: meta.eTag };
  }

  async function cloudPut(d, etag) {
    const headers = { Authorization: "Bearer " + (await token()), "Content-Type": "application/json" };
    if (etag) headers["If-Match"] = etag;
    const r = await fetch(fileUrl() + ":/content", {
      method: "PUT", headers, body: JSON.stringify(d, null, 2),
    });
    if (r.status === 412) { const e = new Error("Konflikt"); e.conflict = true; throw e; }
    if (!r.ok) throw new Error(`OneDrive-Fehler ${r.status}`);
    localStorage.setItem(LS.etag, (await r.json()).eTag);
    localStorage.removeItem(LS.pending);
  }

  // Lokale, noch nicht hochgeladene Daten mit OneDrive abgleichen.
  async function syncLocal(local) {
    const flag = localStorage.getItem(LS.pending);
    const remote = await cloudGet();
    if (!remote) { await cloudPut(local, null); return local; }
    const etag = localStorage.getItem(LS.etag);
    if (flag === "1" && etag === remote.etag) { await cloudPut(local, etag); return local; }
    const useCloud = confirm(flag === "migrate"
      ? "Auf OneDrive gibt es bereits Zeiterfassungs-Daten.\n\nOK = OneDrive-Daten verwenden\nAbbrechen = aktuelle Daten hochladen (überschreibt OneDrive)"
      : "Die Daten auf OneDrive wurden auf einem anderen Gerät geändert, und dieses Gerät hat noch nicht hochgeladene Änderungen.\n\nOK = OneDrive-Version übernehmen (Änderungen hier verwerfen)\nAbbrechen = Daten dieses Geräts hochladen (überschreibt OneDrive)");
    if (useCloud) {
      localStorage.setItem(LS.etag, remote.etag);
      localStorage.removeItem(LS.pending);
      return remote.data;
    }
    await cloudPut(local, remote.etag);
    return local;
  }

  async function load() {
    await detectServer();
    try { await initMsal(); } catch (e) { msalError = e.message; }
    const m = mode();
    const cache = readCache();

    if (m === "server") {
      if (!serverAvailable) return { data: cache, info: "PC-Server nicht erreichbar – lokale Kopie", warn: true };
      const d = await (await fetch("api/data", { cache: "no-store" })).json();
      writeCache(d);
      return { data: d, info: "Daten geladen (PC-Server)" };
    }
    if (m === "onedrive") {
      if (!account) return { data: cache, info: "OneDrive: nicht angemeldet – lokale Kopie", warn: true };
      try {
        let d;
        if (localStorage.getItem(LS.pending) && cache) {
          d = await syncLocal(cache);
        } else {
          const remote = await cloudGet();
          if (remote) {
            d = remote.data;
            localStorage.setItem(LS.etag, remote.etag);
          } else {
            d = cache;
            if (d) await cloudPut(d, null);
          }
        }
        if (d) writeCache(d);
        return { data: d, info: `Daten geladen (OneDrive · ${account.username})` };
      } catch (e) {
        return { data: cache, info: `OneDrive nicht erreichbar – lokale Kopie (${e.message})`, warn: true };
      }
    }
    return { data: cache, info: "Daten geladen (nur dieses Gerät)" };
  }

  // Liefert { message, warn, replaced? } – replaced = Daten aus der Cloud, die übernommen wurden.
  async function save(d) {
    d.saved_at = new Date().toISOString();
    writeCache(d);
    const m = mode();
    const time = new Date().toLocaleTimeString("de-AT");
    if (m === "server") {
      if (!serverAvailable) return { message: "PC-Server nicht erreichbar – nur im Browser gespeichert", warn: true };
      const res = await fetch("api/data", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d),
      });
      if (!res.ok) throw new Error((await res.json()).error || res.statusText);
      return { message: `Gespeichert ${time} (PC-Server)` };
    }
    if (m === "onedrive") {
      if (localStorage.getItem(LS.pending) !== "migrate") localStorage.setItem(LS.pending, "1");
      if (!account) return { message: "Nicht bei OneDrive angemeldet – nur im Browser gespeichert", warn: true };
      try {
        if (localStorage.getItem(LS.pending) === "migrate") {
          const result = await syncLocal(d);
          if (result !== d) { writeCache(result); return { message: "OneDrive-Version übernommen", replaced: result }; }
        } else {
          try {
            await cloudPut(d, localStorage.getItem(LS.etag));
          } catch (e) {
            if (!e.conflict) throw e;
            const result = await syncLocal(d);
            if (result !== d) { writeCache(result); return { message: "OneDrive-Version übernommen", replaced: result }; }
          }
        }
        return { message: `Gespeichert ${time} (OneDrive)` };
      } catch (e) {
        return { message: `OneDrive nicht erreichbar – im Browser gespeichert, wird später hochgeladen`, warn: true };
      }
    }
    return { message: `Gespeichert ${time} (nur dieses Gerät)` };
  }

  function setMode(m, currentData) {
    if (currentData) writeCache(currentData);
    if (m === "onedrive" && mode() !== "onedrive") localStorage.setItem(LS.pending, "migrate");
    if (m !== "onedrive") localStorage.removeItem(LS.pending);
    localStorage.setItem(LS.mode, m);
  }

  function setClientId(id) {
    if (id) localStorage.setItem(LS.clientId, id.trim()); else localStorage.removeItem(LS.clientId);
  }

  async function login(currentData) {
    if (currentData) writeCache(currentData);
    await initMsal();
    if (!msalApp) throw new Error("Bitte zuerst die Client-ID eintragen");
    await msalApp.loginRedirect({ scopes: SCOPES, prompt: "select_account" });
  }

  async function logout() {
    if (msalApp && account) await msalApp.logoutRedirect({ account, postLogoutRedirectUri: redirectUri() });
  }

  function status() {
    return {
      mode: mode(), label: LABELS[mode()], serverAvailable,
      account: account ? account.username : "", clientId: clientId(),
      redirectUri: redirectUri(), file: filePath(), msalError,
      pending: !!localStorage.getItem(LS.pending),
    };
  }

  return { load, save, setMode, setClientId, login, logout, status, LABELS };
})();

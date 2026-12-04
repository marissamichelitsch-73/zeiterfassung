"use strict";
/* Speicher-Schicht: Browser (localStorage), PC-Server (api/data), GitHub (privates Repository)
   oder OneDrive (Microsoft Graph). Eine lokale Kopie wird immer im Browser gehalten,
   damit die App auch offline funktioniert. */
const Store = (() => {
  const LS = {
    data: "ze.data", mode: "ze.mode", clientId: "ze.clientId",
    etag: "ze.etag", pending: "ze.pending", ghRepo: "ze.ghRepo", ghToken: "ze.ghToken",
  };
  const SCOPES = ["Files.ReadWrite"];
  const GRAPH = "https://graph.microsoft.com/v1.0/me/drive/root:/";
  const LABELS = { local: "Nur dieses Gerät", server: "PC-Server", github: "GitHub", onedrive: "OneDrive" };
  const CLOUD = ["github", "onedrive"];
  const cfg = window.ZE_CONFIG || {};

  let serverAvailable = false;
  let msalApp = null;
  let account = null;
  let msalError = "";

  const clientId = () => localStorage.getItem(LS.clientId) || cfg.onedriveClientId || "";
  const filePath = () => cfg.onedriveFile || "Apps/Zeiterfassung/zeiterfassung.json";
  const fileUrl = () => GRAPH + filePath().split("/").map(encodeURIComponent).join("/");
  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, "");
  const ghRepo = () => (localStorage.getItem(LS.ghRepo) || cfg.githubRepo || "").trim();
  const ghToken = () => (localStorage.getItem(LS.ghToken) || "").trim();
  const ghFile = () => cfg.githubFile || "zeiterfassung.json";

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

  /* ---------- OneDrive ---------- */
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

  const onedrive = {
    ready: () => !!account,
    who: () => account ? account.username : "",
    notReady: "OneDrive: nicht angemeldet",
    async get() {
      const r = await fetch(fileUrl(), { headers: { Authorization: "Bearer " + (await token()) } });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`OneDrive-Fehler ${r.status}`);
      const meta = await r.json();
      const c = await fetch(meta["@microsoft.graph.downloadUrl"], { cache: "no-store" });
      if (!c.ok) throw new Error(`OneDrive-Download fehlgeschlagen (${c.status})`);
      return { data: await c.json(), etag: meta.eTag };
    },
    async put(d, etag) {
      const headers = { Authorization: "Bearer " + (await token()), "Content-Type": "application/json" };
      if (etag) headers["If-Match"] = etag;
      const r = await fetch(fileUrl() + ":/content", {
        method: "PUT", headers, body: JSON.stringify(d, null, 2),
      });
      if (r.status === 412) { const e = new Error("Konflikt"); e.conflict = true; throw e; }
      if (!r.ok) throw new Error(`OneDrive-Fehler ${r.status}`);
      return (await r.json()).eTag;
    },
  };

  /* ---------- GitHub (Contents-API, privates Repository) ---------- */
  const b64encode = (s) => {
    const bytes = new TextEncoder().encode(s);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const b64decode = (b) => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

  function ghFetch(url, opts = {}) {
    return fetch("https://api.github.com/" + url, {
      cache: "no-store", ...opts,
      headers: {
        Authorization: "Bearer " + ghToken(), Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}),
      },
    });
  }
  const ghPath = () => `repos/${ghRepo()}/contents/${ghFile().split("/").map(encodeURIComponent).join("/")}`;

  async function ghError(r) {
    if (r.status === 401) return new Error("GitHub-Token ungültig oder abgelaufen");
    if (r.status === 403) return new Error("GitHub: keine Berechtigung (Token braucht Contents: Read and write)");
    if (r.status === 404) return new Error("GitHub: Repository nicht gefunden oder Token hat keinen Zugriff");
    return new Error(`GitHub-Fehler ${r.status}`);
  }

  const github = {
    ready: () => !!(ghRepo() && ghToken()),
    who: () => ghRepo(),
    notReady: "GitHub: Repository/Token fehlt",
    async get() {
      const r = await ghFetch(ghPath());
      if (r.status === 404) {
        const repo = await ghFetch(`repos/${ghRepo()}`);
        if (!repo.ok) throw await ghError(repo);
        return null;
      }
      if (!r.ok) throw await ghError(r);
      const meta = await r.json();
      let content = meta.content;
      if (!content || meta.encoding !== "base64") {
        const blob = await ghFetch(`repos/${ghRepo()}/git/blobs/${meta.sha}`);
        if (!blob.ok) throw await ghError(blob);
        content = (await blob.json()).content;
      }
      return { data: JSON.parse(b64decode(content)), etag: meta.sha };
    },
    async put(d, sha) {
      const body = {
        message: `Zeiterfassung gespeichert ${new Date().toLocaleString("de-AT")}`,
        content: b64encode(JSON.stringify(d, null, 2)),
      };
      if (sha) body.sha = sha;
      const r = await ghFetch(ghPath(), { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
      if (r.status === 409 || r.status === 422) { const e = new Error("Konflikt"); e.conflict = true; throw e; }
      if (!r.ok) throw await ghError(r);
      return (await r.json()).content.sha;
    },
  };

  const providers = { github, onedrive };

  /* ---------- gemeinsame Cloud-Logik ---------- */
  async function cloudPut(p, d, etag) {
    localStorage.setItem(LS.etag, await p.put(d, etag));
    localStorage.removeItem(LS.pending);
  }

  // Lokale, noch nicht hochgeladene Daten mit der Cloud abgleichen.
  async function syncLocal(p, local) {
    const name = LABELS[mode()];
    const flag = localStorage.getItem(LS.pending);
    const remote = await p.get();
    if (!remote) { await cloudPut(p, local, null); return local; }
    const etag = localStorage.getItem(LS.etag);
    if (flag === "1" && etag === remote.etag) { await cloudPut(p, local, etag); return local; }
    const useCloud = confirm(flag === "migrate"
      ? `Auf ${name} gibt es bereits Zeiterfassungs-Daten.\n\nOK = ${name}-Daten verwenden\nAbbrechen = aktuelle Daten hochladen (überschreibt ${name})`
      : `Die Daten auf ${name} wurden auf einem anderen Gerät geändert, und dieses Gerät hat noch nicht hochgeladene Änderungen.\n\nOK = ${name}-Version übernehmen (Änderungen hier verwerfen)\nAbbrechen = Daten dieses Geräts hochladen (überschreibt ${name})`);
    if (useCloud) {
      localStorage.setItem(LS.etag, remote.etag);
      localStorage.removeItem(LS.pending);
      return remote.data;
    }
    await cloudPut(p, local, remote.etag);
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
    if (CLOUD.includes(m)) {
      const p = providers[m];
      if (!p.ready()) return { data: cache, info: `${p.notReady} – lokale Kopie`, warn: true };
      try {
        let d;
        if (localStorage.getItem(LS.pending) && cache) {
          d = await syncLocal(p, cache);
        } else {
          const remote = await p.get();
          if (remote) {
            d = remote.data;
            localStorage.setItem(LS.etag, remote.etag);
          } else {
            d = cache;
            if (d) await cloudPut(p, d, null);
          }
        }
        if (d) writeCache(d);
        return { data: d, info: `Daten geladen (${LABELS[m]} · ${p.who()})` };
      } catch (e) {
        return { data: cache, info: `${LABELS[m]} nicht erreichbar – lokale Kopie (${e.message})`, warn: true };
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
    if (CLOUD.includes(m)) {
      const p = providers[m];
      const name = LABELS[m];
      if (localStorage.getItem(LS.pending) !== "migrate") localStorage.setItem(LS.pending, "1");
      if (!p.ready()) return { message: `${p.notReady} – nur im Browser gespeichert`, warn: true };
      try {
        if (localStorage.getItem(LS.pending) === "migrate") {
          const result = await syncLocal(p, d);
          if (result !== d) { writeCache(result); return { message: `${name}-Version übernommen`, replaced: result }; }
        } else {
          try {
            await cloudPut(p, d, localStorage.getItem(LS.etag));
          } catch (e) {
            if (!e.conflict) throw e;
            const result = await syncLocal(p, d);
            if (result !== d) { writeCache(result); return { message: `${name}-Version übernommen`, replaced: result }; }
          }
        }
        return { message: `Gespeichert ${time} (${name})` };
      } catch (e) {
        return { message: `${name} nicht erreichbar (${e.message}) – im Browser gespeichert, wird später hochgeladen`, warn: true };
      }
    }
    return { message: `Gespeichert ${time} (nur dieses Gerät)` };
  }

  function setMode(m, currentData) {
    if (currentData) writeCache(currentData);
    if (CLOUD.includes(m) && mode() !== m) {
      localStorage.setItem(LS.pending, "migrate");
      localStorage.removeItem(LS.etag);
    }
    if (!CLOUD.includes(m)) localStorage.removeItem(LS.pending);
    localStorage.setItem(LS.mode, m);
  }

  function setClientId(id) {
    if (id) localStorage.setItem(LS.clientId, id.trim()); else localStorage.removeItem(LS.clientId);
  }

  function setGitHub(repo, tok) {
    repo = (repo || "").trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
    if (repo) localStorage.setItem(LS.ghRepo, repo); else localStorage.removeItem(LS.ghRepo);
    if (tok !== undefined) {
      if (tok.trim()) localStorage.setItem(LS.ghToken, tok.trim()); else localStorage.removeItem(LS.ghToken);
    }
  }

  // Prüft Repository und Schreibrecht; liefert Beschreibung oder wirft Fehler.
  async function testGitHub() {
    if (!github.ready()) throw new Error("Bitte Repository und Token eintragen");
    const r = await ghFetch(`repos/${ghRepo()}`);
    if (!r.ok) throw await ghError(r);
    const repo = await r.json();
    if (repo.permissions && !repo.permissions.push) throw new Error("Token hat keine Schreibberechtigung");
    return `Verbunden mit ${repo.full_name}${repo.private ? " (privat)" : " – ACHTUNG: Repository ist öffentlich!"}`;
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
    const m = mode();
    return {
      mode: m, label: LABELS[m], serverAvailable, cloud: CLOUD.includes(m),
      ready: CLOUD.includes(m) ? providers[m].ready() : true,
      account: account ? account.username : "", clientId: clientId(),
      redirectUri: redirectUri(), file: filePath(), msalError,
      ghRepo: ghRepo(), hasGhToken: !!ghToken(), ghFile: ghFile(),
      pending: !!localStorage.getItem(LS.pending),
    };
  }

  return { load, save, setMode, setClientId, setGitHub, testGitHub, login, logout, status, LABELS };
})();

"use strict";

const DAY_NAMES = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];

let data = null;              // { settings, entries }
const holidays = {};          // "YYYY-MM-DD" -> Name
const loadedYears = new Set();
let weekStart = mondayOf(new Date());
let dirty = false;

const $ = (id) => document.getElementById(id);

/* ---------- Datum / Zeit Hilfsfunktionen ---------- */
function pad(n) { return String(n).padStart(2, "0"); }
function iso(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
function mondayOf(d) {
  const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  r.setDate(r.getDate() - ((r.getDay() + 6) % 7));
  return r;
}
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 86400000 + 1) / 7);
}
function fmtDate(d) { return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`; }
function toMin(t) {
  if (!t) return null;
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}
function fromMin(m) {
  m = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}
function fmtH(hours, signed = false) {
  const neg = hours < -1e-9;
  const totalMin = Math.round(Math.abs(hours) * 60);
  const s = `${Math.floor(totalMin / 60)}:${pad(totalMin % 60)}`;
  if (neg) return "−" + s;
  return signed && totalMin > 0 ? "+" + s : s;
}

/* ---------- Berechnung ---------- */
const WORK_DAYS = 5; // Sollstunden immer auf Mo–Fr verteilt
function dailySoll(dow) {
  return dow >= 0 && dow < WORK_DAYS ? Number(data.settings.weekly_hours || 0) / WORK_DAYS : 0;
}
// Feiertag: gesetzlicher Feiertag oder vom Benutzer angehakt (entry.holiday) – Soll = 0
function isHoliday(dateStr) {
  return !!(holidays[dateStr] || (data.entries[dateStr] && data.entries[dateStr].holiday));
}
function sollFor(dateStr, dow) { return isHoliday(dateStr) ? 0 : dailySoll(dow); }
// Dauer eines Zeitraums in Stunden (0, wenn unvollständig)
function spanHours(from, to) {
  if (!from || !to) return 0;
  let diff = toMin(to) - toMin(from);
  if (diff < 0) diff += 1440; // über Mitternacht
  return diff / 60;
}
// Pro Tag sind zwei Zeitbuchungen möglich (from/to und from2/to2); die Zeit dazwischen zählt nicht.
function istFor(entry) {
  if (!entry) return 0;
  return spanHours(entry.from, entry.to) + spanHours(entry.from2, entry.to2);
}
// Urlaubstage zählen immer mit dem normalen Tages-Soll
function istForDay(key, dow) {
  const entry = data.entries[key];
  return entry && entry.vacation ? sollFor(key, dow) : istFor(entry);
}
function hasTimes(e) { return !!(e && (e.from || e.to || e.from2 || e.to2)); }
function hasWork(entry) {
  return !!(entry && ((entry.from && entry.to) || (entry.from2 && entry.to2) || entry.vacation));
}
// Überschneiden sich die beiden Buchungen eines Tages? (nur innerhalb desselben Tages geprüft)
function bookingsOverlap(e) {
  if (!e || !e.from || !e.to || !e.from2 || !e.to2) return false;
  const [a1, a2, b1, b2] = [e.from, e.to, e.from2, e.to2].map(toMin);
  if (a2 <= a1 || b2 <= b1) return false; // über Mitternacht: keine Prüfung
  return a1 < b2 && b1 < a2;
}

/* Saldo: Anfangs-Übertrag + Differenzen ab Montag der Woche des ersten Eintrags + Korrekturen.
   Es werden immer ganze Wochen gezählt: alle Wochen bis inkl. der aktuellen,
   spätere Wochen nur, wenn sie Einträge enthalten. Die angezeigte Woche zählt immer ganz. */
function firstEntryDate() {
  const keys = Object.keys(data.entries).filter((k) => hasWork(data.entries[k])).sort();
  return keys[0] ? iso(mondayOf(new Date(keys[0] + "T00:00"))) : null;
}
function weeksWithWork() {
  const set = new Set();
  for (const [k, e] of Object.entries(data.entries)) if (hasWork(e)) set.add(iso(mondayOf(new Date(k + "T00:00"))));
  return set;
}
function weekDiff(monday) {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const key = iso(addDays(monday, i));
    sum += istForDay(key, i) - sollFor(key, i);
  }
  return sum;
}
function computeBalance() {
  const start = firstEntryDate();
  const curMon = iso(mondayOf(new Date()));
  const ws = iso(weekStart);
  const worked = weeksWithWork();
  let prev = Number(data.settings.carry_initial || 0);
  for (const [k, v] of Object.entries(data.corrections || {})) if (k < ws) prev += Number(v || 0);
  if (start) {
    for (let m = new Date(start + "T00:00"); iso(m) < ws; m = addDays(m, 7)) {
      const mk = iso(m);
      if (mk <= curMon || worked.has(mk)) prev += weekDiff(m);
    }
  }
  const week = start && ws >= start ? weekDiff(weekStart) : 0;
  const corr = Number((data.corrections || {})[ws] || 0);
  return { prev, week, corr, now: prev + week + corr };
}
function signClass(v) { return v > 1e-9 ? "plus" : v < -1e-9 ? "minus" : ""; }

/* ---------- Feiertage ---------- */
function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}
// Gesetzliche Feiertage in Österreich (bundesweit)
function austrianHolidays(y) {
  const e = easterSunday(y);
  const list = [
    [new Date(y, 0, 1), "Neujahr"], [new Date(y, 0, 6), "Heilige Drei Könige"],
    [addDays(e, 1), "Ostermontag"], [new Date(y, 4, 1), "Staatsfeiertag"],
    [addDays(e, 39), "Christi Himmelfahrt"], [addDays(e, 50), "Pfingstmontag"],
    [addDays(e, 60), "Fronleichnam"], [new Date(y, 7, 15), "Mariä Himmelfahrt"],
    [new Date(y, 9, 26), "Nationalfeiertag"], [new Date(y, 10, 1), "Allerheiligen"],
    [new Date(y, 11, 8), "Mariä Empfängnis"], [new Date(y, 11, 25), "Christtag"],
    [new Date(y, 11, 26), "Stefanitag"],
  ];
  return Object.fromEntries(list.map(([d, n]) => [iso(d), n]));
}
async function ensureHolidays(years) {
  for (const y of new Set(years)) {
    if (loadedYears.has(y)) continue;
    Object.assign(holidays, austrianHolidays(y));
    loadedYears.add(y);
  }
}

/* ---------- Laden / Speichern ---------- */
function defaultData() {
  return {
    settings: {
      weekly_hours: 38.5, default_start: "08:00",
      standard: [...Array(7)].map(() => ({ from: "", to: "" })),
      image: "", carry_initial: 0,
    },
    entries: {}, corrections: {},
  };
}
function normalizeData(d) {
  const base = defaultData();
  if (!d || typeof d !== "object") return base;
  Object.assign(base.settings, d.settings || {});
  base.entries = d.entries || {};
  base.corrections = d.corrections || {};
  if (d.saved_at) base.saved_at = d.saved_at;
  return base;
}

// Liefert { info, warn } oder null, wenn neu angemeldet werden muss.
async function loadData() {
  try {
    const res = await Store.load();
    data = normalizeData(res.data);
    return res;
  } catch (e) {
    if (e.status === 401) { showLogin("Deine Anmeldung ist abgelaufen – bitte neu anmelden."); return null; }
    data = normalizeData(null);
    return { info: "Fehler beim Laden: " + e.message, warn: true };
  }
}

let saving = false;
async function saveData() {
  if (!data || saving) return;
  saving = true;
  setStatus("Speichere…");
  try {
    const res = await Store.save(data);
    if (res.replaced) { data = normalizeData(res.replaced); showPhoto(); await render(); }
    dirty = false; // lokal ist immer gespeichert; Upload ggf. später
    setStatus(res.message, !!res.warn);
    if (res.relogin) showLogin("Deine Anmeldung ist abgelaufen. Deine Änderungen sind auf diesem Gerät gespeichert – nach dem Anmelden werden sie hochgeladen.");
  } catch (e) {
    setStatus("Fehler beim Speichern: " + e.message, true);
  } finally {
    saving = false;
    updateAccountLabel();
  }
}

function markDirty() { dirty = true; setStatus("Ungespeicherte Änderungen", true); }
function setStatus(text, warn = false) {
  $("status").textContent = text;
  $("status").classList.toggle("dirty", warn);
}

/* ---------- Wochentabelle ---------- */
async function render() {
  const days = [...Array(7)].map((_, i) => addDays(weekStart, i));
  const years = days.map((d) => d.getFullYear());
  const start = firstEntryDate();
  if (start) for (let y = Number(start.slice(0, 4)); y <= years[6]; y++) years.push(y);
  await ensureHolidays(years);

  $("weekLabel").textContent =
    `KW ${isoWeek(weekStart)} · ${fmtDate(days[0])} – ${fmtDate(days[6])}`;
  $("weeklyHours").value = data.settings.weekly_hours;
  $("weekCorr").value = fmtCorr((data.corrections || {})[iso(weekStart)]);
  $("weekCorr").classList.remove("invalid");
  $("weekCorr").title = "";

  const body = $("weekBody");
  body.innerHTML = "";
  const todayStr = iso(new Date());

  days.forEach((d, dow) => {
    const key = iso(d);
    const entry = data.entries[key] || {};
    const hol = holidays[key];
    const manualHol = !hol && !!entry.holiday;
    const vac = !!entry.vacation;
    const vacAllowed = vac || (!hol && !manualHol && dailySoll(dow) > 0);
    const tr = document.createElement("tr");
    tr.className = hol || manualHol ? "holiday" : dow >= 5 ? "weekend" : "workday";
    if (vac) tr.classList.add("vacation");
    if (key === todayStr) tr.classList.add("today");
    tr.dataset.date = key;
    tr.dataset.dow = dow;

    tr.innerHTML = `
      <td class="day">${DAY_NAMES[dow]}${hol ? `<span class="hol-name">${hol}</span>` : ""}</td>
      <td>${fmtDate(d)}</td>
      <td class="times"><input type="time" data-f="from" value="${esc(entry.from)}" ${vac ? "disabled" : ""} title="1. Buchung: Von">
        <input type="time" class="b2" data-f="from2" value="${esc(entry.from2)}" ${vac ? "disabled" : ""} title="2. Buchung: Von"></td>
      <td class="times"><input type="time" data-f="to" value="${esc(entry.to)}" ${vac ? "disabled" : ""} title="1. Buchung: Bis">
        <input type="time" class="b2" data-f="to2" value="${esc(entry.to2)}" ${vac ? "disabled" : ""} title="2. Buchung: Bis"></td>
      <td class="vac"><input type="checkbox" data-f="vacation" ${vac ? "checked" : ""} ${vacAllowed ? "" : "disabled"}
          title="${vacAllowed ? "Urlaubstag (zählt mit Tages-Sollarbeitszeit)" : "An Feiertagen / arbeitsfreien Tagen nicht möglich"}"></td>
      <td class="vac hol"><input type="checkbox" data-f="holiday" ${hol || manualHol ? "checked" : ""} ${hol ? "disabled" : ""}
          title="${hol ? `Gesetzlicher Feiertag: ${esc(hol)}` : "Als Feiertag behandeln (Soll = 0)"}"></td>
      <td class="soll"></td><td class="ist"></td><td class="diff"></td>
      <td class="comment"><input type="text" data-f="comment" placeholder="Kommentar…">
        <input type="text" data-f="comment2" class="c2" placeholder="2. Kommentar…"></td>`;
    tr.querySelector('[data-f="comment"]').value = entry.comment || "";
    tr.querySelector('[data-f="comment2"]').value = entry.comment2 || "";
    body.appendChild(tr);
  });
  recalc();
}

function recalc() {
  let sSoll = 0, sIst = 0;
  document.querySelectorAll("#weekBody tr").forEach((tr) => {
    const key = tr.dataset.date, dow = Number(tr.dataset.dow);
    const entry = data.entries[key];
    const soll = sollFor(key, dow);
    const ist = istForDay(key, dow);
    const hasTime = hasWork(entry);
    const diff = ist - soll;
    sSoll += soll; sIst += ist;
    const overlap = bookingsOverlap(entry);
    tr.classList.toggle("overlap", overlap);
    tr.querySelectorAll("input.b2").forEach((i) => {
      i.title = overlap ? "Die 2. Buchung überschneidet sich mit der ersten!" : `2. Buchung: ${i.dataset.f === "from2" ? "Von" : "Bis"}`;
    });
    tr.querySelector(".soll").textContent = fmtH(soll);
    tr.querySelector(".ist").textContent = hasTime ? fmtH(ist) : "";
    const dc = tr.querySelector(".diff");
    dc.textContent = hasTime || soll ? fmtH(diff, true) : "";
    dc.className = "diff " + (diff > 1e-9 ? "plus" : diff < -1e-9 ? "minus" : "");
  });
  const sDiff = sIst - sSoll;
  $("sumSoll").textContent = "Soll " + fmtH(sSoll);
  $("sumIst").textContent = "Ist " + fmtH(sIst);
  $("sumDiff").textContent = (sDiff >= 0 ? "Überstunden " : "Fehlstunden ") + fmtH(sDiff, true);
  $("sumDiff").className = sDiff > 1e-9 ? "plus" : sDiff < -1e-9 ? "minus" : "";
  $("sumNote").textContent = `Wochenstunden ${data.settings.weekly_hours} h · Mo–Fr · ${fmtH(dailySoll(0))} / Tag`;

  const b = computeBalance();
  $("balPrev").textContent = fmtH(b.prev, true);
  $("balPrev").className = signClass(b.prev);
  $("balNow").textContent = fmtH(b.now, true);
  $("balNow").className = signClass(b.now);
}

// Stunden-Eingabe in Stunden:Minuten. Akzeptiert z. B. "3:30", "-8:00", "3h30m", "3h", "45m", "-1,5".
// Liefert Stunden als Zahl, null für leer, NaN für ungültig.
function parseHM(text) {
  let s = String(text || "").trim().replace(/\s+/g, "").replace(/^−/, "-").toLowerCase();
  if (!s) return null;
  let sign = 1;
  if (s[0] === "-" || s[0] === "+") { if (s[0] === "-") sign = -1; s = s.slice(1); }
  let m;
  if ((m = /^(\d{1,3}):([0-5]?\d)$/.exec(s))) return sign * (Number(m[1]) + Number(m[2]) / 60);
  if ((m = /^(\d{1,3})h(?:([0-5]?\d)(?:m|min)?)?$/.exec(s))) return sign * (Number(m[1]) + Number(m[2] || 0) / 60);
  if ((m = /^([0-5]?\d)(?:m|min)$/.exec(s))) return sign * (Number(m[1]) / 60);
  if ((m = /^(\d{1,3})(?:[.,](\d+))?$/.exec(s))) return sign * Number(`${m[1]}.${m[2] || 0}`);
  return NaN;
}
function fmtCorr(hours) { return hours ? fmtH(hours, true).replace("−", "-") : ""; }

function onCorrInput(ev) {
  const ws = iso(weekStart);
  const v = parseHM(ev.target.value);
  const invalid = Number.isNaN(v);
  ev.target.classList.toggle("invalid", invalid);
  ev.target.title = invalid ? "Bitte als Stunden:Minuten eingeben, z. B. 3:30 oder -8:00" : "";
  if (invalid) return;
  data.corrections = data.corrections || {};
  if (!v) delete data.corrections[ws];
  else data.corrections[ws] = Math.round(v * 60) / 60;
  markDirty();
  recalc();
}
// Nach der Eingabe einheitlich als Stunden:Minuten anzeigen
function onCorrChange(ev) {
  if (ev.target.classList.contains("invalid")) return;
  ev.target.value = fmtCorr((data.corrections || {})[iso(weekStart)]);
}

function onTableInput(ev) {
  const input = ev.target;
  const f = input.dataset.f;
  if (!f) return;
  const tr = input.closest("tr");
  const key = tr.dataset.date;
  const entry = data.entries[key] || (data.entries[key] = {});
  if (f === "vacation") {
    if (input.checked) {
      const start = toMin(data.settings.default_start || "08:00");
      entry.vacation = true;
      entry.from = fromMin(start);
      entry.to = fromMin(start + sollFor(key, Number(tr.dataset.dow)) * 60);
      delete entry.from2;
      delete entry.to2;
    } else {
      delete entry.vacation;
      entry.from = "";
      entry.to = "";
    }
  } else if (f === "holiday") {
    if (input.checked) {
      entry.holiday = true;
      if (entry.vacation) { // Urlaub an einem Feiertag gibt es nicht – automatisch eingetragene Urlaubszeiten entfernen
        delete entry.vacation;
        entry.from = ""; entry.to = "";
      }
    } else {
      delete entry.holiday;
    }
  } else {
    entry[f] = input.value;
    if ((f === "from2" || f === "to2") && !entry.from2 && !entry.to2) { delete entry.from2; delete entry.to2; }
    if (f === "comment2" && !entry.comment2) delete entry.comment2;
  }
  if (!hasTimes(entry) && !entry.comment && !entry.comment2 && !entry.vacation && !entry.holiday) {
    delete data.entries[key];
  }
  markDirty();
  if (f === "vacation" || f === "holiday") render(); else recalc();
}

// Standardtagesarbeitszeit: hinterlegte Standardzeit des Wochentags, sonst Beginn + Tages-Soll
function standardTimesFor(dow) {
  const std = data.settings.standard[dow];
  if (std && std.from && std.to) return { from: std.from, to: std.to };
  const start = toMin(data.settings.default_start || "08:00");
  return { from: fromMin(start), to: fromMin(start + dailySoll(dow) * 60) };
}

function applyStandardToWeek() {
  let count = 0;
  for (let dow = 0; dow < 7; dow++) {
    const key = iso(addDays(weekStart, dow));
    const std = data.settings.standard[dow];
    if (isHoliday(key) || !std || !std.from || !std.to) continue;
    const entry = data.entries[key] || (data.entries[key] = {});
    if (hasTimes(entry)) continue; // vorhandene Einträge nicht überschreiben
    entry.from = std.from; entry.to = std.to;
    delete entry.pause;
    count++;
  }
  if (count) { markDirty(); render(); }
  setStatus(count ? `${count} Tag(e) mit Standardzeiten befüllt – bitte speichern` : "Keine leeren Tage mit Standardzeit gefunden", !!count);
}

function clearWeek() {
  const keys = [...Array(7)].map((_, i) => iso(addDays(weekStart, i))).filter((k) => data.entries[k]);
  if (!keys.length) { setStatus("Diese Woche enthält keine Einträge"); return; }
  if (!confirm(`Alle Einträge der KW ${isoWeek(weekStart)} löschen (Zeiten, Urlaub, angehakte Feiertage, Kommentare)?`)) return;
  keys.forEach((k) => delete data.entries[k]);
  markDirty();
  render();
  setStatus("Woche geleert – bitte speichern", true);
}

/* ---------- Dialog Standardzeiten ---------- */
function openSettings() {
  const s = data.settings;
  $("dlgWeekly").value = s.weekly_hours;
  $("dlgStart").value = s.default_start || "08:00";
  $("dlgCarry").value = fmtCorr(Number(s.carry_initial || 0));
  $("dlgCarry").setCustomValidity("");
  $("dlgCarry").classList.remove("invalid");
  const stdDays = Array.isArray(s.std_days) ? s.std_days
    : s.standard.some((st) => st && st.from && st.to)
      ? s.standard.map((st) => !!(st && st.from && st.to))
      : DAY_NAMES.map((_, i) => i < WORK_DAYS);
  $("dlgStdBody").innerHTML = DAY_NAMES.map((n, i) => {
    const st = s.standard[i] || {};
    return `<tr data-dow="${i}">
      <td class="vac"><input type="checkbox" data-f="workday" ${stdDays[i] ? "checked" : ""}></td>
      <td>${n}</td><td class="dlg-soll"></td>
      <td><input type="time" data-f="from" value="${esc(st.from)}"></td>
      <td><input type="time" data-f="to" value="${esc(st.to)}"></td>
      <td class="dlg-hours"></td></tr>`;
  }).join("");
  updateDlgSoll();
  $("settingsDlg").returnValue = "";
  $("settingsDlg").showModal();
}

function updateDlgSoll() {
  const weekly = Number($("dlgWeekly").value || 0);
  const per = weekly / WORK_DAYS;
  let sum = 0;
  $("dlgStdBody").querySelectorAll("tr").forEach((tr, i) => {
    tr.querySelector(".dlg-soll").textContent = fmtH(i < WORK_DAYS ? per : 0);
    const h = istFor({
      from: tr.querySelector('[data-f="from"]').value,
      to: tr.querySelector('[data-f="to"]').value,
    });
    sum += h;
    tr.querySelector(".dlg-hours").textContent = h ? fmtH(h) : "";
  });
  const el = $("dlgStdSum");
  const ok = Math.abs(sum - weekly) < 1e-6;
  el.textContent = `${fmtH(sum)} von ${fmtH(weekly)}` + (ok ? " ✓" : " ⚠");
  el.className = ok ? "plus" : "minus";
}
function dlgStdDays() {
  return [...$("dlgStdBody").querySelectorAll('[data-f="workday"]')].map((c) => c.checked);
}
function generateStdTimes() {
  const days = dlgStdDays();
  const n = days.filter(Boolean).length;
  const perMin = n ? (Number($("dlgWeekly").value || 0) / n) * 60 : 0;
  const start = toMin($("dlgStart").value || "08:00");
  $("dlgStdBody").querySelectorAll("tr").forEach((tr, i) => {
    const [f, t] = ["from", "to"].map((k) => tr.querySelector(`[data-f="${k}"]`));
    if (days[i] && perMin > 0) {
      f.value = fromMin(start); t.value = fromMin(start + perMin);
    } else {
      f.value = ""; t.value = "";
    }
  });
  updateDlgSoll();
}
function clearStdTimes() {
  $("dlgStdBody").querySelectorAll('input[type="time"]').forEach((i) => { i.value = ""; });
  updateDlgSoll();
}
function saveSettingsFromDialog() {
  const s = data.settings;
  s.weekly_hours = Number($("dlgWeekly").value || 0);
  const carry = parseHM($("dlgCarry").value);
  if (!Number.isNaN(carry)) s.carry_initial = carry ? Math.round(carry * 60) / 60 : 0;
  s.std_days = dlgStdDays();
  delete s.work_days;
  s.default_start = $("dlgStart").value;
  delete s.default_pause;
  s.standard = [...$("dlgStdBody").querySelectorAll("tr")].map((tr) => ({
    from: tr.querySelector('[data-f="from"]').value,
    to: tr.querySelector('[data-f="to"]').value,
  }));
  markDirty();
  render();
}

/* ---------- Bild ---------- */
function showPhoto() {
  const img = data.settings.image;
  $("photoImg").hidden = !img;
  $("photoRemove").hidden = !img;
  $("photoPlaceholder").hidden = !!img;
  $("photo").classList.toggle("has-img", !!img);
  if (img) $("photoImg").src = img;
}
function loadPhoto(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      // auf max. 300px verkleinern, damit die Daten klein bleiben
      const scale = Math.min(1, 300 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      data.settings.image = c.toDataURL("image/jpeg", 0.85);
      showPhoto();
      markDirty();
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

/* ---------- Druckansicht ---------- */
function esc(s) {
  return String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}
const MONTH_NAMES = ["Jänner", "Februar", "März", "April", "Mai", "Juni", "Juli",
  "August", "September", "Oktober", "November", "Dezember"];

// Eine Woche im Layout der Bildschirm-Wochenansicht; Tage außerhalb des Monats werden abgeschwächt.
function printWeekBlock(monday, month) {
  const savedWeek = weekStart;
  weekStart = monday;
  const b = computeBalance();
  weekStart = savedWeek;
  let rows = "", sSoll = 0, sIst = 0;
  for (let dow = 0; dow < 7; dow++) {
    const d = addDays(monday, dow), key = iso(d);
    const e = data.entries[key] || {};
    const hol = holidays[key];
    const anyHol = isHoliday(key);
    const soll = sollFor(key, dow), ist = istForDay(key, dow), diff = ist - soll;
    sSoll += soll; sIst += ist;
    let cls = anyHol ? "holiday" : dow >= 5 ? "weekend" : "workday";
    if (e.vacation) cls += " vacation";
    if (month != null && d.getMonth() !== month) cls += " outside";
    rows += `<tr class="${cls}">
      <td class="day">${DAY_NAMES[dow]}${hol ? `<span class="hol-name">${esc(hol)}</span>` : ""}</td>
      <td>${fmtDate(d)}</td>
      <td>${esc(e.from)}${e.from2 || e.to2 ? `<br>${esc(e.from2)}` : ""}</td>
      <td>${esc(e.to)}${e.from2 || e.to2 ? `<br>${esc(e.to2)}` : ""}</td>
      <td>${e.vacation ? "&#10003;" : ""}</td>
      <td>${anyHol ? "&#10003;" : ""}</td>
      <td>${fmtH(soll)}</td><td>${hasWork(e) ? fmtH(ist) : ""}</td>
      <td class="diff ${signClass(diff)}">${hasWork(e) || soll ? fmtH(diff, true) : ""}</td>
      <td class="p-comment">${[e.comment, e.comment2].filter(Boolean).map(esc).join("<br>")}</td></tr>`;
  }
  const sDiff = sIst - sSoll;
  return `<div class="p-week">
    <h3>KW ${isoWeek(monday)} · ${fmtDate(monday)} – ${fmtDate(addDays(monday, 6))}</h3>
    <table class="week">
      <thead><tr><th>Tag</th><th>Datum</th><th>Von</th><th>Bis</th><th>Urlaub</th><th>Feiertag</th>
        <th>Soll</th><th>Ist</th><th>Differenz</th><th>Kommentar</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr class="summary"><td colspan="6">Summe Woche</td>
          <td>Soll ${fmtH(sSoll)}</td><td>Ist ${fmtH(sIst)}</td>
          <td class="${signClass(sDiff)}">${sDiff >= 0 ? "Überstunden" : "Fehlstunden"} ${fmtH(sDiff, true)}</td>
          <td class="note">Wochenstunden ${Number(data.settings.weekly_hours || 0)} h · Mo–Fr · ${fmtH(dailySoll(0))} / Tag</td></tr>
        <tr class="balance"><td colspan="6">Überstunden-Saldo</td>
          <td colspan="2">Übertrag <span class="${signClass(b.prev)}">${fmtH(b.prev, true)}</span></td>
          <td>Saldo <span class="${signClass(b.now)}">${fmtH(b.now, true)}</span></td>
          <td class="corr">${b.corr ? `Korrektur diese Woche ${fmtH(b.corr, true)}` : ""}</td></tr>
      </tfoot>
    </table></div>`;
}

async function printView(mode) {
  let title, mondays = [], month = null, monthDays = [];
  if (mode === "week") {
    mondays = [weekStart];
    title = `Woche KW ${isoWeek(weekStart)}`;
  } else {
    const ref = addDays(weekStart, 3); // Monat, in dem der Großteil der Woche liegt
    month = ref.getMonth();
    const first = new Date(ref.getFullYear(), month, 1);
    const last = new Date(ref.getFullYear(), month + 1, 0);
    for (let m = mondayOf(first); m <= last; m = addDays(m, 7)) mondays.push(m);
    for (let d = first; d <= last; d = addDays(d, 1)) monthDays.push(d);
    title = `Monat ${MONTH_NAMES[month]} ${first.getFullYear()}`;
  }
  const start = firstEntryDate();
  const years = mondays.flatMap((m) => [m.getFullYear(), addDays(m, 6).getFullYear()]);
  if (start) for (let y = Number(start.slice(0, 4)); y <= Math.max(...years); y++) years.push(y);
  await ensureHolidays(years);

  let monthSum = "";
  if (mode === "month") {
    let s = 0, i = 0;
    monthDays.forEach((d) => {
      const key = iso(d), dow = (d.getDay() + 6) % 7;
      s += sollFor(key, dow); i += istForDay(key, dow);
    });
    const diff = i - s;
    monthSum = `<table class="week p-monthsum"><tr class="summary">
      <td>Summe ${MONTH_NAMES[month]} (nur Tage des Monats)</td>
      <td>Soll ${fmtH(s)}</td><td>Ist ${fmtH(i)}</td>
      <td class="${signClass(diff)}">${diff >= 0 ? "Überstunden" : "Fehlstunden"} ${fmtH(diff, true)}</td></tr></table>`;
  }

  const st = Store.status();
  const who = st.local ? null : st.user;
  $("printArea").innerHTML = `
    <div class="p-toolbar">
      <button type="button" class="primary" id="pDoPrint">Drucken</button>
      <button type="button" id="pClose">Schließen</button>
      <span class="hint">Tipp: Im Druckdialog kann auch „Als PDF speichern“ gewählt werden.</span>
    </div>
    <div class="p-head"><h1>Zeiterfassung</h1><h2>${title}</h2>${who ? `<h2 class="p-name">${esc(who.name || who.email)}</h2>` : ""}</div>
    ${mondays.map((m) => printWeekBlock(m, month)).join("")}
    ${monthSum}
    <p class="legend p-legend">
      <span class="chip workday"></span> Mo–Fr <span class="chip weekend"></span> Sa–So
      <span class="chip holiday"></span> Feiertag (Soll = 0) <span class="chip vacation"></span> Urlaub (Tages-Soll)
      <span class="p-date">gedruckt am ${fmtDate(new Date())}</span>
    </p>`;
  $("pDoPrint").onclick = () => window.print();
  $("pClose").onclick = closePrintView;
  document.body.classList.add("printing");
  window.scrollTo(0, 0);
}
function closePrintView() {
  document.body.classList.remove("printing");
  $("printArea").innerHTML = "";
}

/* ---------- Anmeldung ---------- */
let authRegister = false;
function setAuthMode(register) {
  authRegister = register;
  $("authView").classList.toggle("register", register);
  $("authTitle").textContent = register ? "Konto anlegen" : "Anmelden";
  $("authSubmit").textContent = register ? "Registrieren" : "Anmelden";
  $("authToggle").textContent = register ? "Schon ein Konto? Anmelden" : "Noch kein Konto? Registrieren";
  $("authPass").autocomplete = register ? "new-password" : "current-password";
  $("authPass").minLength = register ? 8 : 0;
  $("authName").required = register;
  $("authCode").required = register;
  $("authError").textContent = "";
}
function showLogin(message = "") {
  closePrintView();
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  document.body.classList.add("logged-out");
  setAuthMode(false);
  $("authPass").value = "";
  $("authError").textContent = message;
}
async function submitAuth(ev) {
  ev.preventDefault();
  $("authError").textContent = "";
  $("authSubmit").disabled = true;
  try {
    const email = $("authEmail").value.trim(), password = $("authPass").value;
    if (authRegister) {
      const r = await Store.register($("authName").value.trim(), email, password, $("authCode").value.trim());
      if (r.confirm) {
        setAuthMode(false);
        $("authPass").value = "";
        $("authError").textContent = "Fast geschafft: Bitte klicke auf den Link in der Bestätigungs-Mail, danach kannst du dich anmelden.";
        return;
      }
    } else {
      await Store.login(email, password);
    }
    $("authPass").value = "";
    $("authCode").value = "";
    await startApp();
  } catch (e) {
    const serverDown = e.offline || !e.status || e.status >= 500;
    $("authError").textContent = (e.offline ? "Keine Verbindung zum Server – bitte Internetverbindung prüfen." : e.message) +
      (serverDown ? " Falls der Server länger nicht erreichbar ist, kannst du unten deine JSON-Sicherung ohne Anmeldung öffnen." : "");
  } finally {
    $("authSubmit").disabled = false;
  }
}
async function startApp() {
  document.body.classList.remove("logged-out");
  document.body.classList.toggle("local-mode", Store.status().local);
  weekStart = mondayOf(new Date());
  setStatus("Lade…");
  const res = await loadData();
  if (!res) return; // Anmeldung nötig
  dirty = false;
  showPhoto();
  await render();
  setStatus(res.info, !!res.warn);
  updateAccountLabel();
}

/* ---------- Konto / Export / Import ---------- */
function updateAccountLabel() {
  const s = Store.status();
  if (!s.user) return;
  if (s.local) {
    $("accountBtn").textContent = "💻 Lokaler Modus";
    $("accountBtn").title = "Ohne Server: Daten liegen nur in diesem Browser";
    return;
  }
  $("accountBtn").textContent = "👤 " + (s.user.name || s.user.email) + (s.pending ? " ⟳" : "");
  $("accountBtn").title = s.pending
    ? "Änderungen sind noch nicht auf dem Server – werden beim nächsten Speichern übertragen"
    : "Konto, Passwort, Export/Import, Abmelden";
}
function openAccount() {
  const s = Store.status();
  $("accName").textContent = s.local ? "Lokaler Modus (ohne Anmeldung)" : s.user.name || s.user.email;
  $("accEmail").textContent = !s.local && s.user.name ? s.user.email : "";
  $("accSync").textContent = s.local
    ? "Die Daten liegen nur in diesem Browser. Wenn der Server wieder erreichbar ist: JSON-Sicherung herunterladen, " +
      "„Lokalen Modus beenden“, anmelden und die Sicherung mit „JSON importieren“ übernehmen."
    : s.pending
      ? "⟳ Es gibt Änderungen, die noch nicht auf dem Server gespeichert sind."
      : "✓ Alle gespeicherten Daten liegen auf dem Server.";
  $("accLogout").textContent = s.local ? "Lokalen Modus beenden" : "Abmelden";
  $("pwOld").value = ""; $("pwNew").value = "";
  $("pwMsg").textContent = "";
  $("accountDlg").showModal();
}
async function changePassword() {
  const msg = $("pwMsg");
  msg.className = "minus";
  if ($("pwNew").value.length < 8) { msg.textContent = "Das neue Passwort muss mindestens 8 Zeichen haben."; return; }
  try {
    await Store.changePassword($("pwOld").value, $("pwNew").value);
    $("pwOld").value = ""; $("pwNew").value = "";
    msg.textContent = "Passwort geändert ✓ (andere Geräte wurden abgemeldet)";
    msg.className = "plus";
  } catch (e) {
    msg.textContent = e.message;
  }
}
async function logout() {
  if (dirty) await saveData();
  if (Store.status().local) {
    if (!confirm("Lokalen Modus beenden?\n\nZuerst wird automatisch eine JSON-Sicherung mit dem aktuellen Stand heruntergeladen, " +
        "danach werden die Daten aus diesem Browser gelöscht. Nach dem Anmelden kannst du die Sicherung mit „JSON importieren“ übernehmen.")) return;
    exportJson();
    $("accountDlg").close();
    await Store.logout();
    data = null;
    dirty = false;
    document.body.classList.remove("local-mode");
    showLogin("Lokaler Modus beendet – die Sicherung wurde heruntergeladen.");
    return;
  }
  if (Store.status().pending &&
      !confirm("Es gibt Änderungen, die noch nicht auf dem Server gespeichert sind (keine Verbindung?).\n\nTrotzdem abmelden? Diese Änderungen gehen dabei verloren.")) return;
  $("accountDlg").close();
  await Store.logout();
  data = null;
  dirty = false;
  showLogin();
}
// Lokale Sicherung: alle Daten (inkl. noch nicht gespeicherter Änderungen) als JSON-Datei herunterladen
function exportJson() {
  if (!data) return;
  const now = new Date();
  const stamp = `${iso(now)}_${pad(now.getHours())}-${pad(now.getMinutes())}`;
  const blob = new Blob([JSON.stringify({ ...data, exported_at: now.toISOString() }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `zeiterfassung-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  try { localStorage.setItem("ze.lastBackup", now.toISOString()); } catch { /* egal */ }
  updateBackupHint();
  if (!dirty) setStatus(`Sicherung heruntergeladen (${a.download})`);
}
function updateBackupHint() {
  const last = localStorage.getItem("ze.lastBackup");
  const d = last ? new Date(last) : null;
  $("backupBtn").title = "Alle Daten als JSON-Datei auf diesem Gerät sichern (Download)" +
    (d ? `\nLetzte Sicherung: ${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}` : "\nNoch keine Sicherung auf diesem Gerät");
  $("lastBackup").textContent = d
    ? `Letzte Sicherung auf diesem Gerät: ${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    : "Auf diesem Gerät wurde noch keine Sicherung heruntergeladen.";
}
// Liest eine JSON-Sicherung ein; liefert die Daten oder wirft einen Fehler mit verständlicher Meldung.
function readBackupFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const d = JSON.parse(reader.result);
        if (!d || typeof d !== "object" || !d.settings || !d.entries) throw new Error("keine Zeiterfassungs-Datei");
        delete d.exported_at;
        resolve(d);
      } catch (e) {
        reject(new Error(e instanceof SyntaxError ? "Datei ist keine gültige JSON-Datei" : e.message));
      }
    };
    reader.onerror = () => reject(new Error("Datei konnte nicht gelesen werden"));
    reader.readAsText(file);
  });
}
async function importJson(file) {
  if (!file) return;
  try {
    const d = await readBackupFile(file);
    if (!confirm("Aktuelle Daten durch die importierte Datei ersetzen?")) return;
    data = normalizeData(d);
    showPhoto(); await render(); markDirty();
    setStatus("Importiert – bitte speichern", true);
  } catch (e) { alert("Import fehlgeschlagen: " + e.message); }
}
// Notfall ohne Server: JSON-Sicherung im lokalen Modus öffnen (ohne Anmeldung, Daten nur in diesem Browser)
async function openLocalBackup(file) {
  if (!file) return;
  try {
    const d = await readBackupFile(file);
    const saved = d.saved_at ? new Date(d.saved_at) : null;
    if (!confirm(
      "Sicherung ohne Anmeldung öffnen (lokaler Modus)?\n\n" +
      (saved && !isNaN(saved) ? `Stand der Sicherung: ${fmtDate(saved)} ${pad(saved.getHours())}:${pad(saved.getMinutes())}\n\n` : "") +
      "• Die Daten werden nur in diesem Browser gespeichert, nicht auf dem Server.\n" +
      "• Bitte regelmäßig mit „💾 JSON-Sicherung“ eine neue Sicherung herunterladen.\n" +
      "• Wenn der Server wieder geht: 👤 → „Lokalen Modus beenden“, anmelden und die Sicherung importieren.")) return;
    Store.startLocal(normalizeData(d));
    await startApp();
  } catch (e) {
    $("authError").textContent = "Sicherung konnte nicht geöffnet werden: " + e.message;
  }
}

/* ---------- Init ---------- */
async function init() {
  $("authForm").addEventListener("submit", submitAuth);
  $("authToggle").onclick = (e) => { e.preventDefault(); setAuthMode(!authRegister); };
  $("authLocal").onclick = (e) => { e.preventDefault(); $("authLocalFile").click(); };
  $("authLocalFile").onchange = (e) => { openLocalBackup(e.target.files[0]); e.target.value = ""; };

  $("accountBtn").onclick = openAccount;
  $("pwSave").onclick = changePassword;
  $("accLogout").onclick = logout;
  $("stExport").onclick = exportJson;
  $("backupBtn").onclick = exportJson;
  updateBackupHint();
  $("stImport").onclick = () => $("stImportFile").click();
  $("stImportFile").onchange = (e) => { importJson(e.target.files[0]); e.target.value = ""; $("accountDlg").close(); };

  $("prevWeek").onclick = () => { weekStart = addDays(weekStart, -7); render(); };
  $("nextWeek").onclick = () => { weekStart = addDays(weekStart, 7); render(); };
  $("todayBtn").onclick = () => { weekStart = mondayOf(new Date()); render(); };
  $("saveBtn").onclick = () => saveData();
  $("applyStdBtn").onclick = applyStandardToWeek;
  $("clearWeekBtn").onclick = clearWeek;
  $("printWeekBtn").onclick = () => printView("week");
  $("printMonthBtn").onclick = () => printView("month");
  $("weeklyHours").oninput = (e) => {
    data.settings.weekly_hours = Number(e.target.value || 0);
    markDirty(); recalc();
  };
  $("weekBody").addEventListener("input", onTableInput);
  $("weekCorr").addEventListener("input", onCorrInput);
  $("weekCorr").addEventListener("change", onCorrChange);

  $("settingsBtn").onclick = openSettings;
  $("dlgWeekly").oninput = updateDlgSoll;
  // Anfangs-Übertrag in Stunden:Minuten; ungültige Eingabe verhindert „Übernehmen“
  $("dlgCarry").oninput = (e) => {
    const bad = Number.isNaN(parseHM(e.target.value));
    e.target.setCustomValidity(bad ? "Bitte als Stunden:Minuten eingeben, z. B. 12:30 oder -3:15" : "");
    e.target.classList.toggle("invalid", bad);
  };
  $("dlgCarry").onchange = (e) => {
    const v = parseHM(e.target.value);
    if (!Number.isNaN(v)) e.target.value = fmtCorr(v || 0);
  };
  $("dlgStdBody").addEventListener("input", updateDlgSoll);
  $("dlgStdBody").addEventListener("change", (e) => {
    if (e.target.dataset.f === "workday") generateStdTimes();
  });
  $("dlgGenerate").onclick = generateStdTimes;
  $("dlgClearStd").onclick = clearStdTimes;
  $("settingsDlg").addEventListener("close", () => {
    if ($("settingsDlg").returnValue === "ok") saveSettingsFromDialog();
  });

  $("photo").addEventListener("click", (e) => {
    if (e.target.id !== "photoRemove") $("photoInput").click();
  });
  $("photoInput").onchange = (e) => { loadPhoto(e.target.files[0]); e.target.value = ""; };
  $("photoRemove").onclick = () => { data.settings.image = ""; showPhoto(); markDirty(); };

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && data) { e.preventDefault(); saveData(); }
  });
  window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
  // Wieder online: noch nicht hochgeladene Änderungen übertragen
  window.addEventListener("online", () => {
    if (data && !dirty && Store.status().pending) saveData();
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

  let s;
  try {
    s = await Store.init();
  } catch (e) {
    s = { user: null, error: e.message };
  }
  document.body.classList.remove("booting");
  if (s.user) await startApp();
  else showLogin(s.offline ? "Keine Verbindung zum Server – zum Anmelden wird Internet benötigt." : (s.error || ""));
}

init();

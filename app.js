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
function sollFor(dateStr, dow) { return holidays[dateStr] ? 0 : dailySoll(dow); }
function istFor(entry) {
  if (!entry || !entry.from || !entry.to) return 0;
  let diff = toMin(entry.to) - toMin(entry.from);
  if (diff < 0) diff += 1440; // über Mitternacht
  return diff / 60;
}
// Urlaubstage zählen immer mit dem normalen Tages-Soll
function istForDay(key, dow) {
  const entry = data.entries[key];
  return entry && entry.vacation ? sollFor(key, dow) : istFor(entry);
}
function hasWork(entry) { return !!(entry && ((entry.from && entry.to) || entry.vacation)); }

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

/* ---------- Laden / Speichern ---------- */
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

async function loadData() {
  try {
    const res = await Store.load();
    data = normalizeData(res.data);
    return res;
  } catch (e) {
    data = normalizeData(null);
    return { info: "Fehler beim Laden: " + e.message, warn: true };
  }
}

async function saveData() {
  setStatus("Speichere…");
  try {
    const res = await Store.save(data);
    if (res.replaced) { data = normalizeData(res.replaced); showPhoto(); await render(); }
    dirty = false;
    setStatus(res.message, !!res.warn);
  } catch (e) {
    setStatus("Fehler beim Speichern: " + e.message, true);
  }
  updateStorageLabel();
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
  $("weekCorr").value = (data.corrections || {})[iso(weekStart)] ?? "";

  const body = $("weekBody");
  body.innerHTML = "";
  const todayStr = iso(new Date());

  days.forEach((d, dow) => {
    const key = iso(d);
    const entry = data.entries[key] || {};
    const hol = holidays[key];
    const vac = !!entry.vacation;
    const vacAllowed = vac || (!hol && dailySoll(dow) > 0);
    const tr = document.createElement("tr");
    tr.className = hol ? "holiday" : dow >= 5 ? "weekend" : "workday";
    if (vac) tr.classList.add("vacation");
    if (key === todayStr) tr.classList.add("today");
    tr.dataset.date = key;
    tr.dataset.dow = dow;

    tr.innerHTML = `
      <td class="day">${DAY_NAMES[dow]}${hol ? `<span class="hol-name">${hol}</span>` : ""}</td>
      <td>${fmtDate(d)}</td>
      <td><input type="time" data-f="from" value="${entry.from || ""}" ${vac ? "disabled" : ""}></td>
      <td><input type="time" data-f="to" value="${entry.to || ""}" ${vac ? "disabled" : ""}></td>
      <td class="vac"><input type="checkbox" data-f="vacation" ${vac ? "checked" : ""} ${vacAllowed ? "" : "disabled"}
          title="${vacAllowed ? "Urlaubstag (zählt mit Tages-Sollarbeitszeit)" : "An Feiertagen / arbeitsfreien Tagen nicht möglich"}"></td>
      <td class="soll"></td><td class="ist"></td><td class="diff"></td>
      <td class="comment"><input type="text" data-f="comment" placeholder="Kommentar…"></td>`;
    tr.querySelector('[data-f="comment"]').value = entry.comment || "";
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

function onCorrInput(ev) {
  const ws = iso(weekStart);
  data.corrections = data.corrections || {};
  if (ev.target.value === "") delete data.corrections[ws];
  else data.corrections[ws] = Number(ev.target.value);
  markDirty();
  recalc();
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
    } else {
      delete entry.vacation;
      entry.from = "";
      entry.to = "";
    }
  } else {
    entry[f] = input.value;
  }
  if (!entry.from && !entry.to && !entry.comment && !entry.vacation) {
    delete data.entries[key];
  }
  markDirty();
  if (f === "vacation") render(); else recalc();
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
    if (holidays[key] || !std || !std.from || !std.to) continue;
    const entry = data.entries[key] || (data.entries[key] = {});
    if (entry.from || entry.to) continue; // vorhandene Einträge nicht überschreiben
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
  if (!confirm(`Alle Zeiten und Kommentare der KW ${isoWeek(weekStart)} löschen?`)) return;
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
  $("dlgCarry").value = s.carry_initial || 0;
  const stdDays = Array.isArray(s.std_days) ? s.std_days
    : s.standard.some((st) => st && st.from && st.to)
      ? s.standard.map((st) => !!(st && st.from && st.to))
      : DAY_NAMES.map((_, i) => i < WORK_DAYS);
  $("dlgStdBody").innerHTML = DAY_NAMES.map((n, i) => {
    const st = s.standard[i] || {};
    return `<tr data-dow="${i}">
      <td class="vac"><input type="checkbox" data-f="workday" ${stdDays[i] ? "checked" : ""}></td>
      <td>${n}</td><td class="dlg-soll"></td>
      <td><input type="time" data-f="from" value="${st.from || ""}"></td>
      <td><input type="time" data-f="to" value="${st.to || ""}"></td>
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
  s.carry_initial = Number($("dlgCarry").value || 0);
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
      // auf max. 300px verkleinern, damit die JSON-Datei klein bleibt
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
    const soll = sollFor(key, dow), ist = istForDay(key, dow), diff = ist - soll;
    sSoll += soll; sIst += ist;
    let cls = hol ? "holiday" : dow >= 5 ? "weekend" : "workday";
    if (e.vacation) cls += " vacation";
    if (month != null && d.getMonth() !== month) cls += " outside";
    rows += `<tr class="${cls}">
      <td class="day">${DAY_NAMES[dow]}${hol ? `<span class="hol-name">${esc(hol)}</span>` : ""}</td>
      <td>${fmtDate(d)}</td><td>${e.from || ""}</td><td>${e.to || ""}</td>
      <td>${e.vacation ? "&#10003;" : ""}</td>
      <td>${fmtH(soll)}</td><td>${hasWork(e) ? fmtH(ist) : ""}</td>
      <td class="diff ${signClass(diff)}">${hasWork(e) || soll ? fmtH(diff, true) : ""}</td>
      <td class="p-comment">${esc(e.comment)}</td></tr>`;
  }
  const sDiff = sIst - sSoll;
  return `<div class="p-week">
    <h3>KW ${isoWeek(monday)} · ${fmtDate(monday)} – ${fmtDate(addDays(monday, 6))}</h3>
    <table class="week">
      <thead><tr><th>Tag</th><th>Datum</th><th>Von</th><th>Bis</th><th>Urlaub</th>
        <th>Soll</th><th>Ist</th><th>Differenz</th><th>Kommentar</th></tr></thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr class="summary"><td colspan="5">Summe Woche</td>
          <td>Soll ${fmtH(sSoll)}</td><td>Ist ${fmtH(sIst)}</td>
          <td class="${signClass(sDiff)}">${sDiff >= 0 ? "Überstunden" : "Fehlstunden"} ${fmtH(sDiff, true)}</td>
          <td class="note">Wochenstunden ${data.settings.weekly_hours} h · Mo–Fr · ${fmtH(dailySoll(0))} / Tag</td></tr>
        <tr class="balance"><td colspan="5">Überstunden-Saldo</td>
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

  $("printArea").innerHTML = `
    <div class="p-toolbar">
      <button type="button" class="primary" id="pDoPrint">Drucken</button>
      <button type="button" id="pClose">Schließen</button>
      <span class="hint">Tipp: Im Druckdialog kann auch „Als PDF speichern“ gewählt werden.</span>
    </div>
    <div class="p-head"><h1>Zeiterfassung</h1><h2>${title}</h2></div>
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

/* ---------- Speicherort / Export / Import ---------- */
function updateStorageLabel() {
  const s = Store.status();
  let txt = "☁ " + s.label;
  if (s.cloud && !s.ready) txt += " (nicht verbunden)";
  if (s.cloud && s.pending) txt += " ⟳";
  $("storageBtn").textContent = txt;
}
function openStorage() {
  const s = Store.status();
  document.querySelectorAll('input[name="stMode"]').forEach((r) => { r.checked = r.value === s.mode; });
  $("stServerOpt").classList.toggle("disabled", !s.serverAvailable);
  $("stServerOpt").querySelector("input").disabled = !s.serverAvailable && s.mode !== "server";
  $("stClientId").value = s.clientId;
  $("stRedirect").textContent = s.redirectUri;
  $("stFile").textContent = s.file;
  $("stAccount").textContent = s.account ? `Angemeldet als ${s.account}` : "Nicht angemeldet";
  $("stLogin").hidden = !!s.account;
  $("stLogout").hidden = !s.account;
  $("stError").textContent = s.msalError;
  $("stGhRepo").value = s.ghRepo;
  $("stGhToken").value = "";
  $("stGhToken").placeholder = s.hasGhToken ? "•••••• (gespeichert – leer lassen zum Beibehalten)" : "github_pat_…";
  $("stGhFile").textContent = s.ghFile;
  $("stGhResult").textContent = "";
  updateStorageView();
  $("storageDlg").returnValue = "";
  $("storageDlg").showModal();
}
function updateStorageView() {
  const m = document.querySelector('input[name="stMode"]:checked')?.value;
  $("stOneDrive").hidden = m !== "onedrive";
  $("stGitHub").hidden = m !== "github";
}
function applyGitHubFields() {
  const tok = $("stGhToken").value;
  Store.setGitHub($("stGhRepo").value, tok.trim() ? tok : undefined);
}
async function testGitHub() {
  applyGitHubFields();
  const el = $("stGhResult");
  el.className = ""; el.textContent = "Prüfe…";
  try {
    el.textContent = await Store.testGitHub();
    el.className = el.textContent.includes("ACHTUNG") ? "minus" : "plus";
  } catch (e) { el.textContent = e.message; el.className = "minus"; }
}
async function applyStorageMode() {
  const m = document.querySelector('input[name="stMode"]:checked')?.value;
  Store.setClientId($("stClientId").value);
  const before = Store.status();
  applyGitHubFields();
  const ghChanged = m === "github" && before.mode === "github" &&
    (!before.ready || $("stGhRepo").value.trim() !== before.ghRepo);
  if (!m || (m === before.mode && !ghChanged)) return;
  if (ghChanged) Store.setMode("local");
  Store.setMode(m, data);
  setStatus("Speicherort: " + Store.LABELS[m] + " – lade…");
  const res = await loadData();
  showPhoto(); await render();
  dirty = false;
  setStatus(res.info, !!res.warn);
  updateStorageLabel();
}
async function oneDriveLogin() {
  Store.setClientId($("stClientId").value);
  if (!$("stClientId").value.trim()) { $("stError").textContent = "Bitte zuerst die Client-ID eintragen."; return; }
  Store.setMode("onedrive", data);
  try { await Store.login(data); } catch (e) { $("stError").textContent = e.message; }
}
function exportJson() {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `zeiterfassung-${iso(new Date())}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function importJson(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const d = JSON.parse(reader.result);
      if (!d.settings || !d.entries) throw new Error("keine Zeiterfassungs-Datei");
      if (!confirm("Aktuelle Daten durch die importierte Datei ersetzen?")) return;
      data = normalizeData(d);
      showPhoto(); await render(); markDirty();
      setStatus("Importiert – bitte speichern", true);
    } catch (e) { alert("Import fehlgeschlagen: " + e.message); }
  };
  reader.readAsText(file);
}

/* ---------- Init ---------- */
async function init() {
  const res = await loadData();
  showPhoto();
  await render();
  setStatus(res.info, !!res.warn);
  updateStorageLabel();

  $("storageBtn").onclick = openStorage;
  document.querySelectorAll('input[name="stMode"]').forEach((r) => { r.onchange = updateStorageView; });
  $("stLogin").onclick = oneDriveLogin;
  $("stLogout").onclick = () => Store.logout();
  $("stGhTest").onclick = testGitHub;
  $("stExport").onclick = exportJson;
  $("stImport").onclick = () => $("stImportFile").click();
  $("stImportFile").onchange = (e) => { importJson(e.target.files[0]); e.target.value = ""; $("storageDlg").close(); };
  $("storageDlg").addEventListener("close", () => {
    if ($("storageDlg").returnValue === "ok") applyStorageMode();
  });
  window.addEventListener("online", () => {
    if (!dirty && Store.status().cloud && Store.status().pending) saveData();
  });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

  $("prevWeek").onclick = () => { weekStart = addDays(weekStart, -7); render(); };
  $("nextWeek").onclick = () => { weekStart = addDays(weekStart, 7); render(); };
  $("todayBtn").onclick = () => { weekStart = mondayOf(new Date()); render(); };
  $("saveBtn").onclick = saveData;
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

  $("settingsBtn").onclick = openSettings;
  $("dlgWeekly").oninput = updateDlgSoll;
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
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); saveData(); }
  });
  window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
}

init();

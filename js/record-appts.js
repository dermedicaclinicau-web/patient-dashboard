// Treatment Records: what the patient was booked for on each record's day (from the appointment book).
// One read of appts_by_day/{date} per day, shared with the rest of the page (page-cache).
import { db } from "./firebase-config.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { cachedRead } from "./page-cache.js";
import { patientIds } from "./patients.js";
import { escapeHtml } from "./utils.js";

const CANCELLED = /cancel|no.?show|\bdna\b|did not attend/i;
const TRIM_END = /\s*\[?\b(?:prg|prk)\b\]?\s*$/i;                // "Face[prg]" → "Face"
const ADD_ON = /^\[[^\]]*\]\s*(?:add[\s-]*on\s+)?/i;              // "[StimPeel] Add on Peel" → "Peel"
const WR = /^(?:WR|Wrinkle Relaxer)\s+(.+?)(?:\s*-\s*Wrinkle Relaxer)?$/i;
const CAL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';

// null = no appointment book for that day, [] = that day exists but this patient wasn't booked
function dayAppts(key) {
  return cachedRead(`appts_by_day|${key}`, () => getDoc(doc(db, "appts_by_day", key))
    .then((s) => (s.exists() ? (Array.isArray(s.data().appointments) ? s.data().appointments : []) : null)));
}

// "WR Forehead", "WR Frown", "DermaGlow" → [{ name: "Wrinkle Relaxer", areas: ["Forehead", "Frown"] }, { name: "DermaGlow", areas: [] }]
function groupServices(services) {
  const out = [];
  (services || []).forEach((raw) => {
    const s = String(raw || "").replace(ADD_ON, "").replace(TRIM_END, "").trim();
    if (!s) return;
    const w = WR.exec(s);
    const name = w ? "Wrinkle Relaxer" : s;
    let it = out.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!it) out.push((it = { name, areas: [] }));
    if (w && !it.areas.includes(w[1].trim())) it.areas.push(w[1].trim());
  });
  return out;
}

// dateKeys → Map(key → null | [{ time, staff, items }]), one entry per booking time
export async function apptsOnDays(patient, dateKeys) {
  const ids = new Set([patient.id, patient.pttId, ...patientIds(patient)]
    .map((s) => String(s || "").trim().toLowerCase()).filter(Boolean));
  const name = String(patient.name || "").trim().toLowerCase();
  const keys = [...new Set(dateKeys.filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k || "")))];
  const days = await Promise.all(keys.map((k) => dayAppts(k).catch(() => null)));
  const out = new Map();
  keys.forEach((k, i) => {
    const list = days[i];
    if (list === null) { out.set(k, null); return; }
    const byTime = new Map();
    list.forEach((a) => {
      if (CANCELLED.test(String(a.status || ""))) return;
      const pid = String(a.patientId || "").trim().toLowerCase();
      if (pid ? !ids.has(pid) : String(a.patientName || "").trim().toLowerCase() !== name) return;
      const t = String(a.time || "").trim();
      const b = byTime.get(t) || { time: t, sort: Number(a.sortMinutes) || 0, staff: [], services: [] };
      byTime.set(t, b);
      (a.services || []).forEach((s) => { if (s && !b.services.includes(s)) b.services.push(s); });
      const who = String(a.staff || "").trim();
      if (who && !/^unassigned$|\broom\b/i.test(who) && !b.staff.includes(who)) b.staff.push(who);
    });
    out.set(k, [...byTime.values()].sort((a, b) => a.sort - b.sort)
      .map((b) => ({ time: b.time, staff: b.staff.join(" and "), items: groupServices(b.services) })));
  });
  return out;
}

// The badge(s) for one record's day. day: a value from apptsOnDays (undefined while loading)
export function apptBadgeHtml(day) {
  if (day === undefined || day === null) return "";
  if (!day.length) {
    return `<span class="rc-appt is-none" title="The appointment book has no booking for this patient on this day. Check the record's date.">${CAL}No appointment that day</span>`;
  }
  return day.map((a) => {
    const what = a.items.map((it) => it.name + (it.areas.length ? ` (${it.areas.join(", ")})` : ""));
    const shown = what.slice(0, 3).join(", ") + (what.length > 3 ? ` +${what.length - 3}` : "");
    const title = ["Booked", a.time, what.join(", "), a.staff && `with ${a.staff}`].filter(Boolean).join(" · ");
    return `<span class="rc-appt" title="${escapeHtml(title)}">${CAL}<b>Appt${a.time ? ` ${escapeHtml(a.time)}` : ""}</b>${
      shown ? `<span>${escapeHtml(shown)}</span>` : ""}${a.staff ? `<em>${escapeHtml(a.staff)}</em>` : ""}</span>`;
  }).join("");
}
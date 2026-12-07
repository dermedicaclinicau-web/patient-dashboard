// The master treatment plan: one per patient, built from consultations and tracked over time.
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, getDocs, collection, query, orderBy, limit, runTransaction, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { CATEGORIES, canonicalCategory, catKey, PATTERNS, schedulesOf, rowAreas, afterText, AFTER_RE, START_RE } from "./plan-editor.js";
import { scheduleText } from "./plan-frequency.js";

export const PLAN_STATUS = {
  proposed: "Proposed", sent: "Sent to patient", accepted: "Accepted",
  in_progress: "In progress", completed: "Completed", closed: "Closed",
};
export const CONCERN_STATUS = { active: "Active", maintenance: "Maintenance", resolved: "Resolved", not_pursuing: "Not pursuing" };

// One treatment's own status. Anything but active stops its reminders (sessions already done stay).
export const LINE_STATUS = { active: "Active", not_interested: "Not interested", not_relevant: "No longer relevant" };
export const lineOff = (l) => !!l && !!l.status && l.status !== "active";

const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const whole = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, 520) : 0; };
const toDate = (v) => (v && typeof v.toDate === "function" ? v.toDate() : null);
const MONTH_RE = /^\d{4}-\d{2}$/;
export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
// "Skin Needling (Session 1 of 3)" and "skin needling" compare as the same treatment
export const normTx = (s) => String(s || "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/* ---------- Months ---------- */

const MONTH_IX = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// "March 2027", "Mar 2027" or "2027-03" → "2027-03" ("" if it isn't a month)
export function monthKey(s) {
  const t = String(s || "").trim();
  let m = /^(\d{4})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}`;
  m = /([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/.exec(t);
  const mo = m && MONTH_IX[m[1].toLowerCase()];
  return mo ? `${m[2]}-${String(mo).padStart(2, "0")}` : "";
}
export function monthLabel(k) {
  const m = /^(\d{4})-(\d{2})$/.exec(k || "");
  return m ? new Date(+m[1], +m[2] - 1, 1).toLocaleDateString("en-AU", { month: "short", year: "numeric" }) : "";
}

// "10/11/26 at 16:02"
export function stampText(d) {
  if (!(d instanceof Date) || isNaN(d)) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${String(d.getFullYear()).slice(-2)} at ${p(d.getHours())}:${p(d.getMinutes())}`;
}
// "Saved 10/11/26 at 16:02 · Dr Joanna Teh" ("" until the plan has been saved)
export const savedLine = (m) => (m && m.updatedAt
  ? `Saved ${stampText(m.updatedAt)}${m.updatedBy ? ` · ${m.updatedBy}` : ""}` : "");

// "Course of 3, 1 every 4 weeks" · "1 every 3 months" · "Once"
export function patternText(l) {
  return scheduleText(l) || l.frequency || "";
}

// The clinician's comment on how often, shown under the schedule ("" if none).
// Plans saved before comments had their own place keep it after " · " in the frequency wording.
// No schedule: the whole wording is already shown by patternText, so nothing more is shown.
export function lineNote(l) {
  if (!l || !scheduleText(l)) return "";
  if (l.note) return l.note;
  const parts = String(l.frequency || "").trim().split(/\s+·\s+/);
  if (parts.length < 2) return "";
  const sched = normTx(scheduleText(l));
  const rest = parts.filter((p) => normTx(p) !== sched);
  return (rest.length < parts.length ? rest : parts.slice(1)).filter((p) => !AFTER_RE.test(p) && !START_RE.test(p)).join(" · ");
}

// "starts 6 months after the last Ulthera" ("" when it starts as planned)
export const startsText = (l) => {
  const t = l ? afterText(l.afterN, l.afterUnit, l.afterService) : "";
  // No schedule: the frequency wording is shown as it is, and it already says this
  return t && !(!scheduleText(l) && String(l.frequency || "").includes(t)) ? t : "";
};
/* ---------- Clean shapes ---------- */

export function cleanLine(l = {}) {
  return {
    id: clip(l.id, 24) || newId(),
    treatment: clip(l.treatment, 300),
    frequency: clip(l.frequency, 400),
    note: clip(l.note, 300),                // the clinician's comment on how often (e.g. "Neck to be trialled at the first session")
    afterN: whole(l.afterN),                // starts this long after the patient's last afterService (0 = as planned)
    afterUnit: l.afterUnit === "w" ? "w" : "m",
    afterService: clip(l.afterService, 150),
    pattern: PATTERNS.includes(l.pattern) ? l.pattern : "unknown",
    sessions: whole(l.sessions),
    intervalWeeks: whole(l.intervalWeeks),
    intervalUnit: l.intervalUnit === "m" || l.intervalUnit === "w" ? l.intervalUnit : "",   // what staff chose: weeks or months
    priority: /^[a-z0-9]{2,24}$/.test(String(l.priority || "")) ? l.priority : "",   // "" = the concern's priority
    status: LINE_STATUS[l.status] ? l.status : "active",
    statusAt: clip(l.statusAt, 30),
    statusBy: clip(l.statusBy, 120),
    statusNote: clip(l.statusNote, 200),   // why the patient declined it
    rank: whole(l.rank),                    // its place within its priority (0 = not ordered by hand yet)
    area: clip(l.area, 200),                // this treatment's own area and quote (empty: the concern's are shown)
    quote: clip(l.quote, 300),
    description: clip(l.description, 300),   // for the patient's copy (empty: the clinic's description for that treatment)
    startMonth: MONTH_RE.test(l.startMonth || "") ? l.startMonth : "",
    countFrom: /^\d{4}-\d{2}-\d{2}$/.test(l.countFrom || "") ? l.countFrom : "",
    services: [...new Set((Array.isArray(l.services) ? l.services : []).map((s) => clip(s, 150)).filter(Boolean))].slice(0, 60),
    overrides: l.overrides && typeof l.overrides === "object" && !Array.isArray(l.overrides) ? l.overrides : {},
  };
}
export function cleanConcern(c = {}) {
  return {
    key: canonicalCategory(c.key) || clip(c.key, 80),   // a concern saved on a plan is never dropped, even if it was later removed in settings
    status: CONCERN_STATUS[c.status] ? c.status : "active",
    priority: /^[a-z0-9]{2,24}$/.test(String(c.priority || "")) ? c.priority : "",
    description: clip(c.description, 600),
    area: clip(c.area, 200),
    quote: clip(c.quote, 1500),
    comments: clip(c.comments, 1500),
    lines: (Array.isArray(c.lines) ? c.lines : []).map(cleanLine).filter((l) => l.treatment).slice(0, 10),
    sourceRecordId: clip(c.sourceRecordId, 80),
    // A plan can hold the same concern twice (e.g. now and later). Older plans: the id is the concern's name.
    id: clip(c.id, 120) || canonicalCategory(c.key) || clip(c.key, 80),
  };
}
export function cleanEvent(e = {}) {
  return {
    id: clip(e.id, 24) || newId(),
    name: clip(e.name, 100),
    month: monthKey(e.month),
    avoidDowntime: e.avoidDowntime === true,
    source: e.source === "consult" ? "consult" : "staff",
  };
}

// No two concerns in a plan share an id
function uniqueIds(concerns) {
  const seen = new Set();
  return concerns.map((c) => {
    const id = c.id && !seen.has(c.id) ? c.id : `${c.key}#${newId()}`;
    seen.add(id);
    return id === c.id ? c : { ...c, id };
  });
}

function normalisePlan(id, x = {}) {
  return {
    patientId: id,
    patientPttId: String(x.patientPttId || ""),
    patientName: String(x.patientName || ""),
    status: PLAN_STATUS[x.status] ? x.status : "proposed",
    concerns: uniqueIds((Array.isArray(x.concerns) ? x.concerns : []).map(cleanConcern).filter((c) => c.key)),
    events: (Array.isArray(x.events) ? x.events : []).map(cleanEvent).filter((e) => e.name),
    sources: Array.isArray(x.sources) ? x.sources.map(String) : [],
    version: Number(x.version) || 0,
    createdBy: String(x.createdBy || ""), createdAt: toDate(x.createdAt),
    updatedBy: String(x.updatedBy || ""), updatedAt: toDate(x.updatedAt),
  };
}

/* ---------- Reading ---------- */

export async function getMasterPlan(patientId) {
  if (!patientId) return null;
  const s = await getDoc(doc(db, "treatment_plans", patientId));
  return s.exists() ? normalisePlan(s.id, s.data()) : null;
}

export async function listPlanHistory(patientId, max = 30) {
  const snap = await getDocs(query(collection(db, "treatment_plans", patientId, "history"), orderBy("version", "desc"), limit(max)));
  return snap.docs.map((d) => { const x = d.data() || {}; return { id: d.id, ...x, at: toDate(x.at) }; });
}

/* ---------- Linking plan lines to appointment services (plan_settings/services) ---------- */

const STOP = new Set(["and", "the", "for", "with", "per", "session", "sessions", "treatment", "treatments", "area", "areas",
  "full", "face", "left", "right", "add", "standard", "series", "course", "one", "two", "three"]);
const words = (s) => normTx(String(s || "").replace(/\bWR\b/g, "wrinkle relaxer")).split(" ").filter((w) => w.length > 2 && !STOP.has(w));

// Services set up for this concern whose name shares a real word with the treatment
export function matchServices(treatment, concern, services) {
  const tw = words(treatment);
  if (!tw.length || !concern) return [];
  return (services || [])
    .filter((r) => (r.concerns || []).includes(concern))
    .filter((r) => { const sw = words(r.service); return tw.some((w) => sw.includes(w)); })
    .map((r) => r.service).slice(0, 60);
}

// Do a treatment and a service name share a real word? ("Skin Needling full face" ~ "Skin Needling Face")
export function sharesWord(a, b) {
  const x = words(a);
  const y = words(b);
  return x.some((w) => y.includes(w));
}

/* ---------- What a consultation would change ---------- */

function linesFrom(c, startMonth, key, services, countFrom) {
  const texts = String(c.treatment || "").split(/\n+/).map((s) => s.replace(/^[-•*]\s*/, "").trim()).filter(Boolean);
  const freqs = String(c.frequency_interval || "").split(/\n+/).map((s) => s.trim());
  const sch = schedulesOf(c);   // one schedule per treatment line
  const areas = rowAreas(c);    // and its own area ("" = the concern's)
  return (texts.length ? texts : [c.description || "Treatment"]).map((t, i) => {
    const s = sch[i] || {};
    const hasSched = !!scheduleText({ pattern: s.pattern, sessions: s.sessions, intervalWeeks: s.interval_weeks, intervalUnit: s.interval_unit });
    return cleanLine({
      treatment: t,
      area: areas[i] || "",
      frequency: freqs[i] && freqs[i] !== "—" ? freqs[i] : "",
      note: hasSched ? (s.note || "") : "",   // no schedule: the wording itself is shown, comment and all
      afterN: s.after_n, afterUnit: s.after_unit, afterService: s.after_service,
      pattern: s.pattern, sessions: s.sessions, intervalWeeks: s.interval_weeks, intervalUnit: s.interval_unit,
      startMonth: s.start_month || startMonth,   // the month chosen for this treatment wins over the timeline's
      countFrom,
      services: matchServices(t, key, services),
    });
  });
}
// A suggested "event" that's really a treatment or appointment ("HIFU appointment", "Botox review").
// Patient events are life events only: holidays, weddings, birthdays, travel, surgery…
// Same list as PLAN_EVENT_TREATMENT_RE_ in Soap.gs.
const TREATMENT_EVENT_RE = new RegExp("\\b(" + [
  "appointments?", "appts?", "treatments?", "consult(?:ation)?s?", "reviews?", "follow[\\s-]?ups?",
  "injections?", "injectables?", "anti[\\s-]?wrinkle", "wrinkle relaxers?", "botox", "dysport", "xeomin",
  "fillers?", "radiesse", "sculptra", "profhilo", "rejuran", "skin boosters?", "lasers?", "ipl", "bbl", "opl",
  "peels?", "hifu", "ulthera(?:py)?", "skin lifting", "e[\\s-]?skin tight", "firm\\s*(?:&|and)\\s*(?:contour|hydrate|fresh)",
  "micro[\\s-]?needling", "skin needling", "dermaglow", "restoraglow", "genesis", "hydrafacial", "facials?",
  "coolsculpt\\w*", "trusculpt", "vanquish", "prp", "threads?",
].join("|") + ")\\b", "i");

// names: treatment and service names to check against (the consultation's, the clinic's)
export function isTreatmentEvent(name, names = []) {
  const n = ` ${normTx(name)} `;
  if (!n.trim()) return false;
  if (TREATMENT_EVENT_RE.test(String(name))) return true;
  return names.some((t) => { const k = normTx(t); return k.length >= 4 && n.includes(` ${k} `); });
}

// consult = the editable plan model (planFromSidecar / planFromText)
// → { items: [{ kind: new | changed | same | uncategorised, key, before, after }], events: [new events] }
export function planChanges(master, consult, { recordId = "", services = [], fromKey = "", treatments = [] } = {}) {
  const cur = master ? master.concerns : [];
  const tl = consult.timeline || [];
  // ref: the consultation's version. Its start months are compared only where it has one
  // (a month set by hand on the plan isn't a change when the consultation doesn't give one).
  const sig = (x, ref = x) => {
    const wants = new Set(ref.lines.filter((l) => l.startMonth).map((l) => normTx(l.treatment)));
    const hasArea = new Set(ref.lines.filter((l) => l.area).map((l) => normTx(l.treatment)));
    return [x.lines.map((l) => `${normTx(l.treatment)}/${l.pattern}/${l.sessions}/${l.intervalWeeks}/${normTx(lineNote(l))}/${
      l.afterN}${l.afterUnit}${normTx(l.afterService)}/${wants.has(normTx(l.treatment)) ? l.startMonth : ""}/${
      hasArea.has(normTx(l.treatment)) ? normTx(l.area) : ""}`).join("|"), normTx(x.quote)].join("#");
  };
  
  const drafts = (consult.concerns || []).map((c) => {
    const key = canonicalCategory(c.concern_category);
    const start = tl.filter((t) => t.concern && t.concern === c.key).map((t) => monthKey(t.date)).filter(Boolean).sort()[0] || "";
    const after = cleanConcern({
      key: key || CATEGORIES[0], description: c.description, area: c.area, quote: c.quote, comments: c.comments,
      lines: linesFrom(c, start, key, services, fromKey), sourceRecordId: recordId,
    });
    return { key, after, before: null };
  });

  // Which entry already in the plan each one updates:
  // 1) the entry for that concern that shares a treatment with it
  // 2) if the consultation has the concern once, the plan's first entry for it that nothing else is updating
  // Anything else is a new entry: the same concern can be listed more than once.
  const perKey = new Map();
  drafts.forEach((d) => { if (d.key) perKey.set(d.key, (perKey.get(d.key) || 0) + 1); });
  const taken = new Set();
  drafts.forEach((d) => {
    if (!d.key) return;
    const mine = new Set(d.after.lines.map((l) => normTx(l.treatment)));
    const hit = cur.find((x) => x.key === d.key && !taken.has(x.id) && x.lines.some((l) => mine.has(normTx(l.treatment))));
    if (hit) { d.before = hit; taken.add(hit.id); }
  });
  drafts.forEach((d) => {
    if (!d.key || d.before || perKey.get(d.key) !== 1) return;
    const hit = cur.find((x) => x.key === d.key && !taken.has(x.id));
    if (hit) { d.before = hit; taken.add(hit.id); }
  });

  const listed = new Set(cur.map((x) => x.key));   // concerns the plan (or an item above) already has
  const items = drafts.map(({ key, after, before }) => {
    if (!key) return { kind: "uncategorised", key: "", before: null, after: { ...after, key: "" }, targetId: "", again: false };
    if (!before) {
      const again = listed.has(key);
      listed.add(key);
      return { kind: "new", key, before: null, after, targetId: "", again };
    }
    return { kind: sig(before, after) === sig(after) ? "same" : "changed", key, before, after, targetId: before.id, again: false };
  });
  const have = new Set((master ? master.events : []).map((e) => `${normTx(e.name)}|${e.month}`));
  // Treatment names to check events against: this consultation's, the services, and the clinic's list
  const txNames = [
    ...drafts.flatMap((d) => d.after.lines.map((l) => l.treatment)),
    ...(services || []).map((r) => r.service),
    ...(treatments || []).map((t) => t.name),
  ].filter(Boolean);
  const dropped = [];   // suggested "events" that were really treatments (not added)
  const events = (consult.patient_events || [])
    .map((e) => cleanEvent({ name: e.name, month: e.month, avoidDowntime: e.avoid_downtime === true, source: "consult" }))
    .filter((e) => e.name && e.month && !have.has(`${normTx(e.name)}|${e.month}`))
    .filter((e) => (isTreatmentEvent(e.name, txNames) ? (dropped.push(e), false) : true));
  return { items, events, dropped };
}

// The plan after applying the ticked items and events. targetId = the entry a pick updates ("" = a new entry).
export function applyChanges(master, picks, events) {
  const concerns = (master ? master.concerns : []).map((c) => ({ ...c, lines: c.lines.map((l) => ({ ...l })) }));
  picks.forEach(({ key, after, targetId }) => {
    const i = targetId ? concerns.findIndex((c) => c.id === targetId) : -1;
    if (i === -1) {
      // The first entry for a concern is known by the concern's name; another one gets its own id
      concerns.push({ ...after, key, id: concerns.some((c) => c.id === key) ? `${key}#${newId()}` : key });
      return;
    }
    const old = concerns[i];
    const lines = after.lines.map((l) => {
      const prev = old.lines.find((o) => normTx(o.treatment) === normTx(l.treatment));
      // Its own priority is kept. Proposed again in a new consultation: it's active again.
      return prev ? { ...l, id: prev.id, overrides: prev.overrides, countFrom: prev.countFrom || l.countFrom, priority: prev.priority, rank: prev.rank, area: l.area || prev.area, quote: prev.quote, description: prev.description,
        note: l.note || lineNote(prev),   // a new comment replaces it; none keeps the one there
        ...(l.afterService ? {} : { afterN: prev.afterN, afterUnit: prev.afterUnit, afterService: prev.afterService }),
        services: l.services.length ? l.services : prev.services, startMonth: l.startMonth || prev.startMonth } : l;
    });
    // A line that has been tracked (done, moved…) or declined is kept even if the new consultation doesn't mention it
    old.lines.forEach((o) => {
      if ((Object.keys(o.overrides || {}).length || lineOff(o)) && !lines.some((l) => l.id === o.id)) lines.push(o);
    });
    concerns[i] = { ...old, ...after, key, id: old.id, lines, priority: old.priority || after.priority,
      status: ["resolved", "not_pursuing"].includes(old.status) ? "active" : old.status };
  });
  return { status: master ? master.status : "proposed", concerns, events: [...(master ? master.events : []), ...events] };
}

/* ---------- Saving (one numbered version at a time, with history) ---------- */

// meta = { action, summary, recordId, expectedVersion } (expectedVersion 0 = creating it)
export async function saveMasterPlan(patient, next, meta, staff) {
  const me = auth.currentUser && auth.currentUser.uid;
  if (!me) throw new Error("Your session has ended. Log in again.");
  const by = clip(staff && staff.name, 120);
  const ref = doc(db, "treatment_plans", patient.id);
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists() ? snap.data() : null;
    const curV = cur ? Number(cur.version) || 0 : 0;
    // This exact save already went through (a retry after a dropped connection, or a second click): nothing more to do
    if (meta.opId && cur && cur.lastOpId === meta.opId) return curV;
    if (meta.expectedVersion !== undefined && meta.expectedVersion !== curV) {
      throw new Error("Someone else has just changed this plan. Close this and open it again to see their changes.");
    }
    const v = curV + 1;
    tx.set(ref, {
      patientId: patient.id,
      patientPttId: clip(patient.pttId, 80),
      patientName: clip(patient.name, 150),
      status: PLAN_STATUS[next.status] ? next.status : "proposed",
      concerns: uniqueIds((next.concerns || []).map(cleanConcern).filter((c) => c.key)),
      events: (next.events || []).map(cleanEvent).filter((e) => e.name),
      sources: [...new Set([...((cur && cur.sources) || []), meta.recordId].filter(Boolean))].slice(-100),
      version: v,
      lastOpId: clip(meta.opId, 40),
      createdAt: (cur && cur.createdAt) || serverTimestamp(),
      createdBy: cur ? cur.createdBy || "" : by,
      createdByUid: cur ? cur.createdByUid || "" : me,
      updatedAt: serverTimestamp(), updatedBy: by, updatedByUid: me,
    });
    tx.set(doc(db, "treatment_plans", patient.id, "history", String(v)), {
      version: v, action: clip(meta.action, 120), summary: clip(meta.summary, 500), recordId: clip(meta.recordId, 80),
      before: cur ? JSON.stringify({ status: cur.status, concerns: cur.concerns, events: cur.events }).slice(0, 300000) : "",
      at: serverTimestamp(), by, byUid: me,
    });
    return v;
  });
}

/* ---------- After a concern is deleted in settings ---------- */

// Patient plans that list this concern (by any spelling)
export async function countPlansWith(name) {
  const k = catKey(name);
  const hit = (key) => catKey(key) === k || canonicalCategory(key) === name;
  const snap = await getDocs(collection(db, "treatment_plans"));
  return snap.docs.filter((d) => (d.data().concerns || []).some((c) => hit(c && c.key))).length;
}

// Every patient plan still saved under an old concern name (a concern moved into another in settings)
// is saved again under today's name, as a new version with its history. A few at a time.
// onProgress(done, total). Returns { total, failed: [patientIds] }.
export async function syncPlanConcerns(staff, onProgress = () => {}) {
  const stale = (raw) => [...new Set((raw.concerns || []).map((c) => String((c && c.key) || ""))
    .filter((k) => { const n = canonicalCategory(k); return n && n !== k; }))];
  const snap = await getDocs(collection(db, "treatment_plans"));
  const todo = snap.docs.filter((d) => stale(d.data()).length);
  const failed = [];
  let done = 0;
  let next = 0;
  onProgress(0, todo.length);

  const one = async (d) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const s = attempt ? await getDoc(d.ref) : d;   // someone saved it meanwhile: read it again, once
      if (!s.exists()) return;
      const old = stale(s.data());
      if (!old.length) return;
      const p = normalisePlan(s.id, s.data());     // its concerns now carry today's names
      try {
        await saveMasterPlan({ id: s.id, pttId: p.patientPttId, name: p.patientName },
          { status: p.status, concerns: p.concerns, events: p.events },
          { action: "Concern moved in settings", summary: old.map((k) => `${k} → ${canonicalCategory(k)}`).join(", "),
            expectedVersion: p.version, opId: newId() }, staff);
        return;
      } catch (err) {
        if (attempt || !/Someone else/.test((err && err.message) || "")) throw err;
      }
    }
  };
  const worker = async () => {
    while (next < todo.length) {
      const d = todo[next++];
      try { await one(d); } catch (err) { console.warn(`Plan ${d.id} not updated:`, err); failed.push(d.id); }
      onProgress(++done, todo.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { total: todo.length, failed };
}
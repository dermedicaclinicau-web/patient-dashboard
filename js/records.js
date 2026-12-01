import { db, auth } from "./firebase-config.js";
import { collection, query, where, getDocs, FieldPath, doc, getDoc, setDoc, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { nameVariants, parseRecordDate } from "./transcripts.js";
import { listSubmissionsForPatient } from "./form-submissions.js";
import { patientIds } from "./patients.js";
import { cachedRead } from "./page-cache.js";

// The built-in groups. Their words are matched in this order (first match wins, so more specific patterns come first).
// Names, colours, the order on the patient's page and new groups come from Form Builder → Edit groups (see below).
export const CATEGORIES = [
  { key: "wr", title: "Wrinkle Relaxer", color: "#f59e0b",
    match: /wrinkle|relaxer|\bwr\b|anti[\s-]?wrinkle|hyperhidrosis|dysport|botox/i },
  { key: "filler", title: "Filler / Radiesse / Other Injectables", color: "#06b6d4",
    match: /filler|radiesse|hyaluronic|injectable|rejuran|profhilo|skin\s?booster|hyalase|sculptra|fat\s?dissolv|polynucleotide/i },
  { key: "cc", title: "Clear Complexion / OPL", color: "#ec4899",
    match: /clear\s?complexion|\bopl\b|\bipl\b|genesis|laser/i },
  { key: "mn", title: "Refresh Microneedling / RestoraGlow / DermaGlow", color: "#10b981",
    match: /microneedl|restora\s?glow|derma\s?glow|skin\s?needling|\brf\b|radio\s?frequency/i },
  { key: "firm", title: "Ultherapy / Firm / eSkin Tightening", color: "#8b5cf6",
    match: /ulthera|\bfirm\b|exilis|tightening|e\s?skin|\best\b/i },
  { key: "peel", title: "Peel / Vibro", color: "#f97316",
    match: /peel|vibro/i },
  { key: "body", title: "Body Sculpting", color: "#6366f1",
    match: /body|sculpt/i },
];
export const OTHER_CATEGORY = { key: "other", title: "Other", color: "#94a3b8" };

/* ---------- Treatment groups: names, colours, order and new groups (Form Builder → Edit groups) ---------- */
// Saved in form_settings/groups. CATEGORIES and OTHER_CATEGORY are updated in place once loaded, so every page that
// imports them shows the new names. Keys never change, so saved forms follow a rename.
const BUILTIN = CATEGORIES.map((c) => ({ ...c }));   // as shipped: their words, matched in this order
const BASE_OTHER = { ...OTHER_CATEGORY };
export const GROUP_KEY_RE = new RegExp(`^(${[...BUILTIN.map((c) => c.key), "other"].join("|")}|g_[a-z0-9]{6,16})$`);
export const isGroupKey = (k) => GROUP_KEY_RE.test(String(k || ""));
export const groupKeys = () => [...CATEGORIES.map((c) => c.key), "other"];
export const newGroupKey = () => `g_${Math.random().toString(36).slice(2, 10).padEnd(8, "0")}`;
const okColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || "")) ? String(c).toLowerCase() : "");
const cleanTitle = (s) => String(s || "").replace(/\s+/g, " ").trim().slice(0, 60);
const cleanWords = (w) => [...new Set((Array.isArray(w) ? w : String(w || "").split(","))
  .map((x) => String(x || "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 30)).filter((x) => x.length >= 2))].slice(0, 12);
const NEVER = /(?!)/;
const wordsRe = (words) => (words.length
  ? new RegExp(`(^|[^a-z0-9])(${words.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "i") : NEVER);
let removedGroups = [];   // groups added and then removed: kept so they can be brought back

function applyGroups(d) {
  const list = Array.isArray(d && d.list) ? d.list.filter((x) => x && isGroupKey(x.key)) : [];
  const by = new Map(list.map((x) => [x.key, x]));
  const out = [], seen = new Set();
  const add = (key) => {
    if (seen.has(key) || key === "other") return;
    const o = by.get(key) || {};
    const base = BUILTIN.find((b) => b.key === key);
    if (!base && (o.removed === true || !cleanTitle(o.title))) return;
    seen.add(key);
    const words = base ? [] : cleanWords(o.words);
    out.push({ key, title: cleanTitle(o.title) || base.title, color: okColor(o.color) || (base ? base.color : BASE_OTHER.color),
      match: base ? base.match : wordsRe(words), words, custom: !base });
  };
  list.forEach((x) => add(x.key));
  BUILTIN.forEach((b) => add(b.key));   // a built-in group missing from the saved list keeps a place at the end
  CATEGORIES.splice(0, CATEGORIES.length, ...out);
  const o = by.get("other") || {};
  OTHER_CATEGORY.title = cleanTitle(o.title) || BASE_OTHER.title;
  OTHER_CATEGORY.color = okColor(o.color) || BASE_OTHER.color;
  removedGroups = list.filter((x) => x.removed === true && !BUILTIN.some((b) => b.key === x.key) && cleanTitle(x.title))
    .map((x) => ({ key: x.key, title: cleanTitle(x.title), color: okColor(x.color) || BASE_OTHER.color, words: cleanWords(x.words) }));
}

let groupsP = null;
// Loads the saved groups once per visit. A problem here keeps the built-in names.
export function loadGroups({ force = false } = {}) {
  if (!force && groupsP) return groupsP;
  groupsP = getDoc(doc(db, "form_settings", "groups"))
    .then((s) => { applyGroups(s.exists() ? s.data() : null); return CATEGORIES; })
    .catch((err) => { console.warn("Treatment groups not loaded:", err); groupsP = null; return CATEGORIES; });
  return groupsP;
}

// Every group as Edit groups shows it: in order, then Other, then any removed
export function groupSettings() {
  return [
    ...CATEGORIES.map((c) => ({ key: c.key, title: c.title, color: c.color, words: [...(c.words || [])], custom: !!c.custom, removed: false })),
    { key: "other", title: OTHER_CATEGORY.title, color: OTHER_CATEGORY.color, words: [], custom: false, removed: false },
    ...removedGroups.map((g) => ({ ...g, words: [...g.words], custom: true, removed: true })),
  ];
}

export async function saveGroups(list, staff) {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid) throw new Error("Your session has ended. Log in again.");
  const seen = new Set();
  const clean = (Array.isArray(list) ? list : [])
    .filter((g) => g && isGroupKey(g.key) && !seen.has(g.key) && seen.add(g.key))
    .slice(0, 60)
    .map((g) => ({
      key: g.key, title: cleanTitle(g.title), color: okColor(g.color) || BASE_OTHER.color,
      words: g.key.startsWith("g_") ? cleanWords(g.words) : [],
      removed: g.removed === true && g.key.startsWith("g_"),
    }))
    .filter((g) => g.title || !g.key.startsWith("g_"));
  await setDoc(doc(db, "form_settings", "groups"), {
    list: clean, updatedAt: serverTimestamp(), updatedBy: String((staff && staff.name) || "").slice(0, 120), updatedByUid: uid,
  });
  applyGroups({ list: clean });
  groupsP = Promise.resolve(CATEGORIES);
  return CATEGORIES;
}

// Which group a name belongs to: groups added in Form Builder (by their words) first, then the built-in ones
export function categorize(text) {
  const s = String(text || "");
  const own = CATEGORIES.find((c) => c.custom && c.match.test(s));
  if (own) return own.key;
  const cat = BUILTIN.find((c) => c.match.test(s));
  return cat ? cat.key : "other";
}

// Records for a patient: by Patient ID (doc ID or PttID), optionally by name.
// Name matches that carry a DIFFERENT Patient ID are skipped (another patient's record).
async function byPatient(colName, patient, nameField) {
  const ids = [...new Set([patient.pttId, patient.id].filter(Boolean))];
  const names = nameField ? nameVariants(patient) : [];
  const col = collection(db, colName);

  const [idSnap, nameSnap] = await Promise.all([
    ids.length ? getDocs(query(col, where(new FieldPath("Patient ID"), "in", ids))) : null,
    names.length ? getDocs(query(col, where(new FieldPath(nameField), "in", names))) : null,
  ]);

  const out = new Map();
  if (idSnap) idSnap.forEach((d) => {
    if (d.data().deleted !== true) out.set(d.id, { id: d.id, data: d.data(), byName: false });
  });
  if (nameSnap) nameSnap.forEach((d) => {
    if (out.has(d.id) || d.data().deleted === true) return;
    const pid = String(d.data()["Patient ID"] || "").trim();
    if (pid && !ids.includes(pid)) return;
    out.set(d.id, { id: d.id, data: d.data(), byName: true });
  });
  return [...out.values()];
}

// "2026-10-08" -> a date at midday (so it never slips to the day before)
function keyDate(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3], 12) : null;
}

// Consent forms and treatment records filled in on the portal.
// A problem here never stops the sheet records from showing.
async function portalRecords(patient) {
  try {
    const subs = await listSubmissionsForPatient([patient.id, patient.pttId, ...patientIds(patient)]);
    return subs
      .filter((s) => s.category === "consent" || s.category === "treatment")
      .map((s) => ({
        id: `form-${s.id}`,
        portalId: s.id,
        kind: s.category,
        title: s.templateName,
        category: portalCategory(s),
        date: keyDate(s.recordDate),
        dateText: s.recordDate,
        staff: s.createdBy,
        link: "",
        recordId: s.id,
        group: s.group || "",
        dateWas: (s.original && s.original.recordDate) || "",
        matchedByName: false,
      }));
  } catch (err) {
    console.warn("Portal forms couldn't be added to the records:", err);
    return [];
  }
}

const byDateDesc = (a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0);

// Older records: categories staff corrected (record_categories/<kind>__<id>). A problem here never stops the records showing.
export async function categoryFixes(ids) {
  const out = new Map();
  const list = [...new Set(ids)];
  const chunks = [];
  for (let i = 0; i < list.length; i += 30) chunks.push(list.slice(i, i + 30));
  try {
    const snaps = await Promise.all(chunks.map((c) => getDocs(query(collection(db, "record_categories"), where("recordId", "in", c)))));
    snaps.forEach((s) => s.forEach((d) => out.set(d.id, d.data())));
  } catch (err) {
    console.warn("Category corrections not loaded:", err);
  }
  return out;
}
// A corrected category wins over the one guessed from the record's name
export function fixedCat(fixes, kind, id, title) {
  const f = fixes.get(`${kind}__${id}`);
  if (!f || !groupKeys().includes(f.group)) return { category: categorize(title), catFix: null };
  const ch = Array.isArray(f.changes) ? f.changes[f.changes.length - 1] : null;
  return { category: f.group, catFix: ch ? { from: String(ch.from || ""), by: String(ch.by || ""), at: String(ch.at || "") } : null };
}

export function fetchPatientRecords(patient) {
  return cachedRead(`records|${patient.id}|${patientIds(patient).join(",")}|${patient.name || ""}`, () => loadPatientRecords(patient));
}

async function loadPatientRecords(patient) {
  await loadGroups();   // the group names and any new groups, before the records are sorted into them
  const [txDocs, consentDocs, portal] = await Promise.all([
    byPatient("treatment_records", patient, "Patient Name"),
    byPatient("consent_records", patient, null),
    portalRecords(patient),
  ]);
  const fixes = await categoryFixes([...txDocs, ...consentDocs].map((d) => d.id));

  const consents = consentDocs.map(({ id, data, byName }) => {
    const title = String(data["Consent Type"] || "Consent");
    return {
      id, title,
      ...fixedCat(fixes, "consent", id, title),
      date: keyDate(String(data["Record Date"] || "")) || parseRecordDate(data["Record Date"]),
      dateText: String(data["Record Date"] || ""),
      staff: String(data.Staff || ""),
      link: String(data["PDF Link"] || ""),
      recordId: String(data["Record ID"] || ""),
      matchedByName: byName,
      legacyKind: "consent",
      patientName: String(data["Patient Name"] || ""),
      moves: Array.isArray(data.moves) ? data.moves : [],
    };
  }).concat(portal.filter((p) => p.kind === "consent")).sort(byDateDesc);

  const treatments = txDocs.map(({ id, data, byName }) => {
    const title = String(data["Treatment Record Type"] || "Treatment record");
    return {
      id, title,
      ...fixedCat(fixes, "treatment", id, title),
      date: parseRecordDate(data["Record Date"]),
      dateText: String(data["Record Date"] || ""),
      staff: String(data.Staff || ""),
      link: String(data["File PDF Link"] || ""),
      recordId: String(data["Record ID"] || ""),
      matchedByName: byName,
      legacyKind: "treatment",
      patientName: String(data["Patient Name"] || ""),
      moves: Array.isArray(data.moves) ? data.moves : [],
    };
  }).concat(portal.filter((p) => p.kind === "treatment")).sort(byDateDesc);

  // Consent on file = most recent consent in the SAME category dated on/before the treatment day
  treatments.forEach((t) => {
    if (!t.date) { t.consent = undefined; return; } // unknown
    const endOfDay = new Date(t.date.getFullYear(), t.date.getMonth(), t.date.getDate(), 23, 59, 59).getTime();
    t.consent = consents.find((c) => c.category === t.category && c.date && c.date.getTime() <= endOfDay) || null;
  });

  return { treatments, consents };
}

// A portal record's category: one chosen with the Category button wins; then a form name that names a treatment
// ("Wrinkle Relaxer Treatment Record"); then the category it was saved under; otherwise "other"
// A group added in Form Builder was chosen on purpose, so it wins over the name too.
export function portalCategory(s) {
  const keys = groupKeys();
  if (s.groupFixed === true && keys.includes(s.group)) return s.group;
  if (String(s.group || "").startsWith("g_") && keys.includes(s.group)) return s.group;
  const byName = categorize(s.templateName);
  if (byName !== "other") {
    if (s.group && keys.includes(s.group) && s.group !== byName) {
      console.warn(`Portal form "${s.templateName}" (${s.id}) was saved under "${s.group}"; showing it under "${byName}".`);
    }
    return byName;
  }
  return keys.includes(s.group) ? s.group : "other";
}
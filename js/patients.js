import { db, auth } from "./firebase-config.js";
import { formatDobLong, toDateKeyLoose } from "./utils.js";
import { splitAddress, joinAddress } from "./postcodes.js";
import {
  collection, query, where, orderBy, limit, startAfter, getDocs,
  doc, getDoc, setDoc, updateDoc, serverTimestamp, getCountFromServer, Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const COLLECTION = "patient_list";
export const PAGE_SIZE = 20;

/**
 * Fetch one page of patients.
 * mode: "name" (searches NameKey) | "email" (searches EmailKey)
 * term: search text ("" = browse everyone)
 * cursor: last document from the previous page (null for page 1)
 */
export async function fetchPatients({ mode = "name", term = "", cursor = null } = {}) {
  const field = mode === "email" ? "EmailKey" : "NameKey";
  const t = normalise(term, mode);

  const result = await runQuery(field, t, cursor);

  // NameKey is "surname firstname". If "johnny cooney" finds nothing, retry as "cooney johnny".
  if (mode === "name" && !cursor && result.patients.length === 0 && t.includes(" ")) {
    const reversed = reverseName(t);
    const retry = await runQuery(field, reversed, null);
    if (retry.patients.length) return { ...retry, term: reversed };
  }

  return { ...result, term: t };
}

async function runQuery(field, term, cursor) {
  const constraints = [];
  if (term) {
    // "starts with" search: Firestore has no "contains" search
    constraints.push(where(field, ">=", term), where(field, "<=", term + "\uf8ff"));
  }
  constraints.push(orderBy(field));
  if (cursor) constraints.push(startAfter(cursor));
  constraints.push(limit(PAGE_SIZE + 1)); // fetch 1 extra to know if there's a next page

  const snap = await getDocs(query(collection(db, COLLECTION), ...constraints));
  const docs = snap.docs.slice(0, PAGE_SIZE);

  return {
    patients: docs.map(toPatient),
    cursor: docs.length ? docs[docs.length - 1] : null,
    hasMore: snap.docs.length > PAGE_SIZE,
  };
}

function normalise(term, mode) {
  const t = String(term || "").toLowerCase().trim();
  return mode === "email" ? t.replace(/\s+/g, "") : t.replace(/,/g, " ").replace(/\s+/g, " ").trim();
}

function reverseName(t) {
  const parts = t.split(" ");
  return [parts[parts.length - 1], ...parts.slice(0, -1)].join(" ");
}

function toPatient(snap) {
  return patientFromData(snap.id, snap.data());
}

// A patient from raw patient_list fields (a Firestore document or a row of the patient index)
export function patientFromData(id, d) {
  return {
    id,
    pttId: d.PttID || "",
    firstName: d["First Name"] || "",
    lastName: d["Last Name"] || "",
    name: d["Patient Name"] || [d["First Name"], d["Last Name"]].filter(Boolean).join(" ") || "Unnamed patient",
    nameKey: d.NameKey || "",
    email: d.Email || "",
    mobile: d.Mobile || "",
    address: d.Address || "",
    ...addressParts(d),
    medicareNo: String(d["Medicare Number"] ?? ""),
    medicareIrn: String(d["Medicare IRN"] ?? ""),
    medicareExp: String(d["Medicare Expiry"] ?? ""),
    // Use DobKey if it's readable, otherwise work it out from DOB (any common format)
    dobKey: toDateKeyLoose(d.DobKey) || toDateKeyLoose(d.DOB),
    dob: typeof d.DOB === "string" ? d.DOB : "",
    mergedIds: Array.isArray(d.MergedIds) ? d.MergedIds.map(String) : [],
    mergedNames: Array.isArray(d.MergedNames) ? d.MergedNames.map(String) : [],
    mergedInto: String(d.MergedInto || ""),
    marketingOk: d["Marketing OK"] !== false,
    marketingConsent: d["Marketing Consent"] && typeof d["Marketing Consent"] === "object" ? {
      source: String(d["Marketing Consent"].source || ""), at: String(d["Marketing Consent"].at || ""),
      by: String(d["Marketing Consent"].by || ""), note: String(d["Marketing Consent"].note || ""),
    } : null,
  };
}

// Street, suburb, state and postcode: as saved, or split from the one-line Address for patients saved before
const ADDR_KEYS = ["street", "suburb", "state", "postcode"];
const addrKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
function addressParts(d) {
  const saved = ["Street", "Suburb", "State", "Postcode"].some((k) => d[k] !== undefined);
  let p = saved
    ? { street: String(d.Street || ""), suburb: String(d.Suburb || ""), state: String(d.State || ""), postcode: String(d.Postcode || "") }
    : null;
  // Saved in parts, but the one-line Address was changed since by something else: the Address wins
  if (p && addrKey(joinAddress(p)) !== addrKey(d.Address)) p = null;
  const parsed = !p;
  if (!p) p = splitAddress(d.Address || "");
  return { street: p.street, suburb: p.suburb, state: p.state, postcode: p.postcode, addressParsed: parsed };
}
// The address from a form: { parts, address }, or null if the form didn't include an address.
// Newer forms send street / suburb / state / postcode; older ones send one line, which is split here.
function readAddress(input, clean) {
  if (ADDR_KEYS.some((k) => input[k] !== undefined)) {
    const parts = { street: clean(input.street), suburb: clean(input.suburb), state: clean(input.state).toUpperCase(),
      postcode: String(input.postcode ?? "").replace(/\D/g, "") };
    if (parts.postcode && parts.postcode.length !== 4) throw new Error("A postcode has 4 digits.");
    return { parts, address: joinAddress(parts) };
  }
  if (input.address === undefined) return null;
  const address = clean(input.address);
  return { parts: splitAddress(address), address };
}

// Load one patient. Accepts the Firestore doc ID (from the patient list)
// OR the PttID (from calendar cards). A merged duplicate opens the patient it was merged into.
export async function getPatient(id, hops = 0) {
  if (!id) return null;
  let p = null;

  if (!id.includes("/")) {
    const snap = await getDoc(doc(db, COLLECTION, id));
    if (snap.exists()) p = toPatient(snap);
  }
  if (!p) {
    const res = await getDocs(query(collection(db, COLLECTION), where("PttID", "==", id), limit(1)));
    p = res.empty ? null : toPatient(res.docs[0]);
  }

  if (p && p.mergedInto && hops < 3) {
    const kept = await getPatient(p.mergedInto, hops + 1);
    if (kept) return { ...kept, redirectedFrom: p.pttId || p.id };
  }
  return p;
}

// Save edits. Only changed fields are written, and the search keys
// (NameKey, EmailKey, etc.) are kept in sync so search keeps working.
export async function updatePatient(current, input, staff) {
  const clean = (v) => String(v ?? "").trim().replace(/\s+/g, " ");
  const first = clean(input.firstName);
  const last = clean(input.lastName);
  const email = clean(input.email).replace(/\s/g, "");
  const mobile = String(input.mobile ?? "").replace(/\D/g, "");
  const addr = readAddress(input, clean);
  const dobKey = clean(input.dobKey);

  if (!first || !last) throw new Error("First and last name are required.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Please enter a valid email address.");
  if (dobKey && !/^\d{4}-\d{2}-\d{2}$/.test(dobKey)) throw new Error("Please enter a valid date of birth.");

  const updates = {};
  const nameChanged = first !== current.firstName || last !== current.lastName;
  const dobChanged = dobKey !== current.dobKey;
  let nameKey = current.nameKey;

  if (nameChanged) {
    nameKey = `${last} ${first}`.toLowerCase();
    Object.assign(updates, {
      "First Name": first,
      "Last Name": last,
      "Patient Name": `${first} ${last}`,
      NameKey: nameKey,
    });
  }
  if (dobChanged) {
    Object.assign(updates, { DobKey: dobKey, DOB: dobKey ? formatDobLong(dobKey) : "" });
  }
  if (nameChanged || dobChanged) {
    updates.IdentityKey = dobKey ? `${nameKey}|${dobKey}` : nameKey;
  }
  if (email !== current.email) {
    Object.assign(updates, { Email: email, EmailKey: email.toLowerCase() });
  }
  if (mobile !== String(current.mobile).replace(/\D/g, "")) {
    Object.assign(updates, { Mobile: mobile, PhoneKey: mobile });
  }
  // The one-line Address is kept for everything that already reads it (Apps Script, emails, search)
  if (addr && (addr.address !== current.address || ADDR_KEYS.some((k) => addr.parts[k] !== (current[k] || "")))) {
    Object.assign(updates, { Address: addr.address, Street: addr.parts.street, Suburb: addr.parts.suburb,
      State: addr.parts.state, Postcode: addr.parts.postcode });
  }
  // Only what the edit form sends, so older screens never wipe anything
  if (input.medicareNo !== undefined || input.medicareIrn !== undefined || input.medicareExp !== undefined) {
    const mc = cleanMedicare({
      medicareNo: input.medicareNo ?? current.medicareNo,
      medicareIrn: input.medicareIrn ?? current.medicareIrn,
      medicareExp: input.medicareExp ?? current.medicareExp,
      medicareOk: input.medicareOk === true,
    }, { askFirst: true });
    if (mc.no !== current.medicareNo) updates["Medicare Number"] = mc.no;
    if (mc.irn !== current.medicareIrn) updates["Medicare IRN"] = mc.irn;
    if (mc.exp !== current.medicareExp) updates["Medicare Expiry"] = mc.exp;
  }
  if (!Object.keys(updates).length) return { changed: false };

  Object.assign(updates, {
    UpdatedAt: serverTimestamp(),
    UpdatedBy: (staff && staff.name) || "",
    UpdatedByUid: auth.currentUser ? auth.currentUser.uid : "",
  });

  await updateDoc(doc(db, COLLECTION, current.id), updates);
  // Lets the Patient List refresh its in-memory copy (new name / email shows up in search)
  window.dispatchEvent(new CustomEvent("patient-updated", { detail: { id: current.id } }));
  return { changed: true };
}

/* ===================== Patient list helpers ===================== */

// Total number of patients (a cheap aggregation, not a full read)
export async function countPatients() {
  const snap = await getCountFromServer(collection(db, COLLECTION));
  return snap.data().count;
}

// Exact ID match: PttID (as typed or upper-case) or the Firestore document ID
export async function findPatientsById(term) {
  const t = String(term || "").trim();
  if (!t || /\s/.test(t) || t.length > 64) return [];

  const variants = [...new Set([t, t.toUpperCase()])];
  const [byPtt, byDoc] = await Promise.all([
    getDocs(query(collection(db, COLLECTION), where("PttID", "in", variants), limit(10))),
    /^[\w-]+$/.test(t) ? getDoc(doc(db, COLLECTION, t)) : null,
  ]);

  const out = new Map();
  byPtt.forEach((d) => out.set(d.id, toPatient(d)));
  if (byDoc && byDoc.exists()) out.set(byDoc.id, toPatient(byDoc));
  return [...out.values()];
}

// "+61 417 153 855" / "0417153855" / "417153855" -> "417153855"
export function phoneCore(s) {
  let d = String(s || "").replace(/\D/g, "");
  if (d.startsWith("61")) d = d.slice(2);
  else if (d.startsWith("0")) d = d.slice(1);
  return d;
}

// Medicare card: 10 digits (the 9th is a check digit), plus the patient's reference number on the card (IRN, 1–9)
export const medicareDigits = (s) => String(s ?? "").replace(/\D/g, "");
export function medicareValid(s) {
  const d = medicareDigits(s);
  if (!/^[2-6]\d{9}$/.test(d)) return false;
  const sum = [1, 3, 7, 9, 1, 3, 7, 9].reduce((a, w, i) => a + w * Number(d[i]), 0);
  return sum % 10 === Number(d[8]);
}
// The card check on the first 9 digits (works with or without the 10th, the issue number)
function medicareCheckOk(d) {
  if (!/^[2-6]\d{8,9}$/.test(d)) return false;
  const sum = [1, 3, 7, 9, 1, 3, 7, 9].reduce((a, w, i) => a + w * Number(d[i]), 0);
  return sum % 10 === Number(d[8]);
}
// A real Medicare card number (9 or 10 digits that pass the check). Anything else was saved with "Save anyway".
export function medicareLooksRight(s) {
  const t = String(s ?? "").replace(/\s/g, "");
  return /^\d+$/.test(t) && medicareCheckOk(t);
}
// "2123456701" -> "2123 45670 1", "212345670" -> "2123 45670". Anything else as it was typed.
export function formatMedicare(s) {
  const t = String(s ?? "").replace(/\s/g, "");
  if (!/^\d+$/.test(t)) return String(s ?? "");
  if (t.length === 10) return `${t.slice(0, 4)} ${t.slice(4, 9)} ${t.slice(9)}`;
  if (t.length === 9) return `${t.slice(0, 4)} ${t.slice(4)}`;
  return String(s ?? "");
}
// The card's "valid to" month: "03/28", "3/2028" or "2028-03" -> "2028-03". "" if empty, null if it can't be read.
const monthKey = (y, mo) => (mo >= 1 && mo <= 12 && y >= 2000 && y <= 2100 ? `${y}-${String(mo).padStart(2, "0")}` : null);
export function medicareExpiryKey(s) {
  const t = String(s ?? "").trim();
  if (!t) return "";
  let m = /^(\d{4})-(\d{1,2})$/.exec(t);
  if (m) return monthKey(+m[1], +m[2]);
  m = /^(\d{1,2})\s*[/.\- ]\s*(\d{2}|\d{4})$/.exec(t);
  return m ? monthKey(m[2].length === 2 ? 2000 + +m[2] : +m[2], +m[1]) : null;
}
// "2028-03" -> "03/2028"
export function formatMedicareExpiry(k) {
  const m = /^(\d{4})-(\d{2})$/.exec(k || "");
  return m ? `${m[2]}/${m[1]}` : "";
}
// A card is valid to the end of its month
export function medicareExpired(k) {
  const d = new Date();
  return !!k && k < `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
// Checks what was typed. Returns { no, irn, exp } or throws a message for staff.
// 11 digits: the last one is the reference number. 9 digits: no issue number, fine.
// Anything else (a digit wrong, letters, a DVA or overseas number) needs input.medicareOk ("Save anyway"),
// and is then kept exactly as typed. askFirst: the error has code MEDICARE_CHECK, so the page can ask.
function cleanMedicare(input, { askFirst = false } = {}) {
  const raw = String(input.medicareNo ?? "").trim();
  const letters = /[a-z]/i.test(raw);
  let no = medicareDigits(raw);
  let irn = String(input.medicareIrn ?? "").replace(/\D/g, "");
  const exp = medicareExpiryKey(input.medicareExp);
  if (!letters && no.length === 11) {
    const last = no[10];
    if (irn && irn !== last) {
      throw new Error(`The Medicare number has 11 digits. The last one (${last}) looks like the reference number, but the reference box says ${irn}. Check which is right.`);
    }
    no = no.slice(0, 10);
    irn = irn || last;
  }
  if (raw && (letters || ![9, 10].includes(no.length) || !medicareCheckOk(no))) {
    const why = letters ? "It has letters in it, so it isn't a Medicare card number (a DVA or overseas number?)."
      : ![9, 10].includes(no.length) ? `It has ${no.length} digits. A Medicare card number has 10 (9 without the issue number).`
      : "It doesn't pass the Medicare card check, so a digit may be wrong.";
    if (!input.medicareOk) {
      const msg = `Check the Medicare number. ${why}`;
      if (askFirst) throw Object.assign(new Error(msg), { code: "MEDICARE_CHECK" });
      throw new Error(`${msg} Check it, or leave it empty for now and add it on the patient's page.`);
    }
    no = raw.toUpperCase().replace(/[^0-9A-Z /.-]/g, "").replace(/\s+/g, " ").trim().slice(0, 20);   // saved as typed
  }
  if (irn && !/^[1-9]$/.test(irn)) throw new Error("The Medicare reference number is one digit, 1 to 9, beside the patient's name on the card.");
  if (exp === null) throw new Error("Check the Medicare expiry. Type it as it is on the card, for example 03/2028.");
  if ((irn || exp) && !no) throw new Error("Add the Medicare number as well.");
  return { no, irn, exp: exp || "" };
}
// Phone search that copes with numbers stored as 61…, 0… or without the leading 0
export async function searchPatientsByPhone(term) {
  const core = phoneCore(term);
  if (core.length < 3) return [];

  const variants = [core, `0${core}`, `61${core}`];
  const snaps = await Promise.all(variants.map((v) =>
    getDocs(query(collection(db, COLLECTION),
      where("PhoneKey", ">=", v), where("PhoneKey", "<=", v + "\uf8ff"),
      orderBy("PhoneKey"), limit(20)))
  ));

  const out = new Map();
  snaps.forEach((s) => s.forEach((d) => out.set(d.id, toPatient(d))));
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// Every patient document, merged duplicates included (the slow way: one read per patient)
export async function fetchPatientsRaw() {
  const snap = await getDocs(collection(db, COLLECTION));
  return snap.docs.map(toPatient);
}

// Every patient (merged duplicates hidden), sorted by surname
export async function fetchAllPatients() {
  return (await fetchPatientsRaw())
    .filter((p) => !p.mergedInto)
    .sort((a, b) => (a.nameKey || a.name.toLowerCase()).localeCompare(b.nameKey || b.name.toLowerCase()));
}

/* ===================== Fast loading: the nightly index + recent changes ===================== */

const INDEX_MAX_AGE_MS = 3 * 86400000;   // older than this (the nightly build stopped?): read every patient instead
const CHANGE_MARGIN_MS = 30 * 60 * 1000; // overlap, so a computer clock that's a little off can't miss an edit

// { map: Map(id -> patient), builtAt: ms }, or null when the index can't be used
export async function fetchPatientIndex() {
  const metaSnap = await getDoc(doc(db, "patient_index", "meta"));
  if (!metaSnap.exists()) return null;
  const meta = metaSnap.data();
  const builtAt = Date.parse(meta.builtAt || "");
  const parts = Number(meta.parts) || 0;
  if (!builtAt || !parts || Date.now() - builtAt > INDEX_MAX_AGE_MS) return null;

  const snaps = await Promise.all(Array.from({ length: parts }, (_, i) => getDoc(doc(db, "patient_index", `p${i}`))));
  const map = new Map();
  for (const s of snaps) {
    if (!s.exists() || s.data().build !== meta.build) return null; // caught mid-rebuild: use the slow way this once
    JSON.parse(s.data().data || "[]").forEach(([id, d]) => map.set(id, patientFromData(id, d)));
  }
  return map.size === Number(meta.count) ? { map, builtAt } : null;
}

// Patients added or edited since a time (ms)
export async function fetchPatientChanges(sinceMs) {
  const after = Timestamp.fromMillis(Math.max(0, sinceMs - CHANGE_MARGIN_MS));
  const col = collection(db, COLLECTION);
  const [edited, added] = await Promise.all([
    getDocs(query(col, where("UpdatedAt", ">", after))),
    getDocs(query(col, where("CreatedAt", ">", after))),
  ]);
  const out = new Map();
  [edited, added].forEach((snap) => snap.forEach((d) => out.set(d.id, toPatient(d))));
  return [...out.values()];
}

// One patient exactly as stored (no redirect to a merged record), or null
export async function getPatientDoc(id) {
  const snap = await getDoc(doc(db, COLLECTION, id));
  return snap.exists() ? toPatient(snap) : null;
}

/* ===================== New patients ===================== */

// "PAT-" + milliseconds, the same format as existing system-generated IDs
async function newPatientId() {
  for (let i = 0; i < 5; i++) {
    const id = `PAT-${Date.now() + i}`;
    const snap = await getDoc(doc(db, COLLECTION, id));
    if (!snap.exists()) return id;
  }
  throw new Error("Couldn't create a patient ID. Please try again.");
}

// Exact-match check straight from Firestore (catches patients added since the list was loaded)
export async function findPossibleDuplicates({ nameKey, email, mobile }) {
  const col = collection(db, COLLECTION);
  const checks = [];
  if (nameKey) checks.push(getDocs(query(col, where("NameKey", "==", nameKey), limit(10))));
  if (email) checks.push(getDocs(query(col, where("EmailKey", "==", email.toLowerCase()), limit(10))));
  const core = phoneCore(mobile);
  if (core.length >= 8) {
    checks.push(getDocs(query(col, where("PhoneKey", "in", [core, `0${core}`, `61${core}`]), limit(10))));
  }

  const out = new Map();
  (await Promise.all(checks)).forEach((snap) => snap.forEach((d) => {
    const p = toPatient(d);
    if (!p.mergedInto) out.set(d.id, p);
  }));
  return [...out.values()];
}

// Creates a patient with the same fields (and search keys) as existing records
export async function createPatient(input) {
  const clean = (v) => String(v ?? "").trim().replace(/\s+/g, " ");
  const first = clean(input.firstName);
  const last = clean(input.lastName);
  const email = clean(input.email).replace(/\s/g, "");
  const mobile = String(input.mobile ?? "").replace(/\D/g, "");
  const addr = readAddress(input, clean) || { address: "", parts: splitAddress("") };
  const dobKey = clean(input.dobKey);
  const mc = cleanMedicare(input);

  if (!first || !last) throw new Error("First and last name are required.");
  if (phoneCore(mobile).length < 8) throw new Error("Please enter a valid mobile number.");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Please enter a valid email address.");
  if (dobKey && !/^\d{4}-\d{2}-\d{2}$/.test(dobKey)) throw new Error("Please enter a valid date of birth.");

  const user = auth.currentUser;
  if (!user) throw new Error("Please log in again.");
  let staffName = "";
  try { staffName = (await user.getIdTokenResult()).claims.staffName || ""; } catch { /* optional */ }

  const pttId = await newPatientId();
  const nameKey = `${last} ${first}`.toLowerCase();

  await setDoc(doc(db, COLLECTION, pttId), {
    PttID: pttId,
    "First Name": first,
    "Last Name": last,
    "Patient Name": `${first} ${last}`,
    "Medicare Number": mc.no,
    "Medicare IRN": mc.irn,
    "Medicare Expiry": mc.exp,
    NameKey: nameKey,
    Email: email,
    EmailKey: email.toLowerCase(),
    Mobile: mobile,
    PhoneKey: mobile,
    Address: addr.address,
    Street: addr.parts.street,
    Suburb: addr.parts.suburb,
    State: addr.parts.state,
    Postcode: addr.parts.postcode,
    DobKey: dobKey,
    DOB: dobKey ? formatDobLong(dobKey) : "",
    IdentityKey: dobKey ? `${nameKey}|${dobKey}` : nameKey,
    CreatedAt: serverTimestamp(),
    CreatedBy: staffName,
    CreatedByUid: user.uid,
    Source: "Staff dashboard",
  });

  window.dispatchEvent(new CustomEvent("patient-updated", { detail: { id: pttId } }));
  return { id: pttId, pttId, name: `${first} ${last}` };
}

/* ===================== Merged records ===================== */

// Every ID this patient's data may be stored under: their own, plus any merged-in records
export function patientIds(p) {
  return [...new Set([p.pttId, p.id, ...(p.mergedIds || [])]
    .map((s) => String(s || "").trim()).filter(Boolean))].slice(0, 30); // Firestore "in" max is 30
}

// Their name, plus the names of any merged-in records (for records matched by name)
export function patientNames(p) {
  return [...new Set([p.name, ...(p.mergedNames || [])].map((s) => String(s || "").trim()).filter(Boolean))];
}
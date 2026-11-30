// Treatment categories: one list for the clinic, read by the booking checks and the concierge.
// service_settings/categories: { categories, rules, services, updatedAt, updatedBy, updatedByUid }
//   categories: [{ id, name, colour, treatment, match, everyMonths, minWeeks, lengthMin, staff, device }]
//     match: the appointment book categories (the same ones Recall uses) whose services belong here
//   rules: [{ id, after, before, min, ideal, unit, both, note }]  after / before: a category id or "any".
//     min and ideal are in days. unit is only how they're shown ("w" weeks, "d" days).
//   services: { service key → category id }  only the services an Admin moved by hand
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";

// The same as priceKey in service-prices.js (kept here so the two files don't import each other)
const priceKey = (s) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

export const CAT_COLOURS = ["#7f77dd", "#378add", "#ba7517", "#1d9e75", "#d4537e", "#888780", "#d85a30",
  "#0f766e", "#9333ea", "#db2777", "#0891b2", "#ca8a04"];
const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[a-z0-9]{4,24}$/;
const clip = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const intIn = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
const newId = () => Math.random().toString(36).slice(2, 10);
const ref = () => doc(db, "service_settings", "categories");

function cleanCat(c = {}, i = 0) {
  const seen = new Set();
  return {
    id: ID.test(String((c && c.id) || "")) ? c.id : newId(),
    name: clip(c && c.name, 60),
    colour: HEX.test((c && c.colour) || "") ? c.colour.toLowerCase() : CAT_COLOURS[i % CAT_COLOURS.length],
    treatment: !(c && c.treatment === false),
    match: [...new Set((Array.isArray(c && c.match) ? c.match : []).map((m) => clip(m, 80)).filter(Boolean))].slice(0, 10),
    everyMonths: intIn(c && c.everyMonths, 0, 36),   // 0: not set
    minWeeks: intIn(c && c.minWeeks, 0, 104),
    lengthMin: intIn(c && c.lengthMin, 0, 480),
    staff: (Array.isArray(c && c.staff) ? c.staff : [])
      .map((p) => ({ id: clip(p && p.id, 80), name: clip(p && p.name, 80) }))
      .filter((p) => p.id && !seen.has(p.id) && seen.add(p.id)).slice(0, 40),
    device: clip(c && c.device, 60),
  };
}

function cleanRule(r = {}, ids) {
  const side = (v) => (v === "any" || ids.has(v) ? v : "");
  const min = intIn(r && r.min, 0, 730);
  return {
    id: ID.test(String((r && r.id) || "")) ? r.id : newId(),
    after: side(r && r.after),
    before: side(r && r.before),
    min,
    ideal: Math.max(min, intIn(r && r.ideal, 0, 730)),
    unit: r && r.unit === "d" ? "d" : "w",
    both: !!(r && r.both === true),
    note: clip(r && r.note, 200),
  };
}
const okRule = (r) => r.after && r.before && !(r.after === "any" && r.before === "any") && (r.min > 0 || r.ideal > 0);

export function cleanCategorySettings(x = {}) {
  const seenId = new Set();
  const categories = (Array.isArray(x && x.categories) ? x.categories : []).map((c, i) => cleanCat(c, i))
    .filter((c) => c.name && !seenId.has(c.id) && seenId.add(c.id)).slice(0, 40);
  const ids = new Set(categories.map((c) => c.id));
  const tx = new Set(categories.filter((c) => c.treatment).map((c) => c.id));   // waits are only between treatments
  const seenRule = new Set();
  const rules = (Array.isArray(x && x.rules) ? x.rules : []).map((r) => cleanRule(r, tx))
    .filter((r) => okRule(r) && !seenRule.has(r.id) && seenRule.add(r.id)).slice(0, 200);
  const services = {};
  Object.entries(x && x.services && typeof x.services === "object" ? x.services : {}).forEach(([k, v]) => {
    const key = priceKey(k).slice(0, 150);
    if (key && ids.has(v) && Object.keys(services).length < 800) services[key] = v;
  });
  // A copy of each service's appointment book category (kept by Categories and rules), so everyone can work out categories
  const book = {};
  let nb = 0;
  Object.entries(x && x.book && typeof x.book === "object" ? x.book : {}).forEach(([k, v]) => {
    const key = priceKey(k).slice(0, 150);
    const val = clip(v, 80);
    if (key && val && nb < 1500 && !book[key]) { book[key] = val; nb++; }
  });
  return { categories, rules, services, book };
}

// Saved settings, or null when nothing has been saved yet
export async function getCategorySettings() {
  const s = await getDoc(ref());
  return s.exists() ? cleanCategorySettings(s.data()) : null;
}

export async function saveCategorySettings(x, staff) {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid) throw new Error("Your session has ended. Log in again.");
  const clean = cleanCategorySettings(x);
  await setDoc(ref(), { ...clean, updatedAt: serverTimestamp(), updatedBy: clip(staff && staff.name, 120), updatedByUid: uid });
  return clean;
}

// The first list: Recall's categories and intervals, plus one for reviews and consults
export function seedFromRecall(recallCats = []) {
  const categories = recallCats.map((c, i) => cleanCat({ name: c.key, match: [c.key], everyMonths: c.months }, i));
  categories.push(cleanCat({ name: "Reviews and consults", treatment: false, colour: "#94a3b8" }, categories.length));
  return { categories, rules: [], services: {}, book: {} };
}

export const newCategory = (i = 0) => cleanCat({ name: "New category" }, i);
export const newRule = ({ after = "any", before = "any" } = {}) =>
  ({ id: newId(), after, before, min: 14, ideal: 28, unit: "w", both: false, note: "" });

// service name (+ its appointment book category) → { cat, how }. An Admin's pick first, then Recall's
// "Not recalled" words (reviews, consults, touch ups), then the appointment book category. cat is null when none fits.
const squash = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
export function categoryResolver(set, { skipWords = [] } = {}) {
  const byId = new Map(set.categories.map((c) => [c.id, c]));
  const byBook = new Map();
  set.categories.forEach((c) => c.match.forEach((m) => { const k = priceKey(m); if (k && !byBook.has(k)) byBook.set(k, c); }));
  const notTx = set.categories.find((c) => !c.treatment) || null;
  const words = skipWords.map(squash).filter((w) => w.length >= 3);
  return (service, bookCategory = "") => {
    const picked = byId.get(set.services[priceKey(service)]);
    if (picked) return { cat: picked, how: "picked" };
    if (notTx && words.length) {
      const s = squash(service);
      if (words.some((w) => s.includes(w))) return { cat: notTx, how: "words" };
    }
    const b = byBook.get(priceKey(bookCategory || (set.book || {})[priceKey(service)] || ""));
    return b ? { cat: b, how: "book" } : { cat: null, how: "" };
  };
}

// One wait as a sentence: "Laser/OPL/Peel isn't suggested within 2 weeks after Wrinkle Relaxer. From 2 weeks to 4 weeks: check with the clinician."
export function ruleText(r, nameOf) {
  const a = nameOf(r.after);
  const b = nameOf(r.before);
  const B = b.charAt(0).toUpperCase() + b.slice(1);
  const len = (d) => (r.unit === "w" && d % 7 === 0 ? `${d / 7} week${d === 7 ? "" : "s"}` : `${d} day${d === 1 ? "" : "s"}`);
  const min = Number(r.min) || 0;
  const ideal = Math.max(Number(r.ideal) || 0, min);
  const out = [];
  if (min === 1) out.push(`${B} isn't suggested on the same day as ${a}.`);
  else if (min > 1) {
    out.push(r.both ? `${B} and ${a} aren't suggested within ${len(min)} of each other.`
      : `${B} isn't suggested within ${len(min)} after ${a}.`);
  }
  if (ideal > min) {
    out.push(min ? `From ${len(min)} to ${len(ideal)}: check with the clinician.`
      : `${B} within ${len(ideal)} ${r.both ? "of" : "after"} ${a}: check with the clinician.`);
  }
  return out.join(" ");
}


// Recall's "Not recalled" words (recall_settings/config), or Recall's defaults when none are saved
const RECALL_SKIP_DEFAULT = ["Review", "Consult", "Touch up", "Top up", "Follow up"];
export async function loadSkipWords() {
  const s = await getDoc(doc(db, "recall_settings", "config")).catch(() => null);
  const x = s && s.exists() ? s.data() : {};
  return Array.isArray(x.skipServices) ? x.skipServices.map(String) : RECALL_SKIP_DEFAULT.slice();
}

// For other pages: { set, resolve, auto }, or null before Categories and rules is first saved.
// resolve: the category as it is now. auto: what it would be without an Admin's pick.
export async function loadCategoryLookup() {
  const [set, skipWords] = await Promise.all([getCategorySettings(), loadSkipWords()]);
  if (!set) return null;
  return {
    set,
    resolve: categoryResolver(set, { skipWords }),
    auto: categoryResolver({ ...set, services: {} }, { skipWords }),
  };
}

// The appointment book's services: [{ service, category, n }] (the same list Recall uses). Kept for 10 minutes.
let bookMemo = null;
export function loadBookServices(fresh = false) {
  if (!fresh && bookMemo && Date.now() - bookMemo.at < 600000) return bookMemo.p;
  const p = callApi({ action: "recall", op: "services" })
    .then((r) => (Array.isArray(r && r.services) ? r.services : []));
  bookMemo = { at: Date.now(), p };
  p.catch(() => { bookMemo = null; });
  return p;
}

// A service name → its appointment book category ("" when it isn't in the book)
export function bookCategoryOf(book) {
  const m = new Map();
  (book || []).forEach((s) => {
    const k = priceKey(s.service);
    const c = String(s.category || "").trim();
    if (k && c && !m.has(k)) m.set(k, c);
  });
  return (name) => m.get(priceKey(name)) || "";
}

// Puts services (a name and its other names) in a category, or back to Automatic (catId ""). Admins only.
export async function setServiceCategory(names, catId, staff) {
  const cur = await getCategorySettings();
  if (!cur) throw Object.assign(new Error("Save Categories and rules first."), { code: "not-set-up" });
  if (catId && !cur.categories.some((c) => c.id === catId)) throw new Error("That category has been deleted. Reload the page.");
  const services = { ...cur.services };
  (names || []).map(priceKey).filter(Boolean).forEach((k) => { if (catId) services[k] = catId; else delete services[k]; });
  return saveCategorySettings({ ...cur, services }, staff);
}
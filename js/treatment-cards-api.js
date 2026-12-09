// Treatment information library: treatments (with the words that link them to Timely service names) and content cards
// (one answer to one question, tagged with the treatments, areas and concerns it's for).
// The Before/After Gallery shows the published cards that match a photo.
import { db } from "./firebase-config.js";
import { collection, doc, getDoc, getDocs, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { loadCategoryLookup } from "./service-categories-api.js";
import { loadServicePrices, priceLookup, priceKey } from "./service-prices.js";

export const CARD_QUESTIONS = [
  { key: "how", tab: "How it works", q: "How does the treatment work?" },
  { key: "pain", tab: "Is it painful?", q: "Is the treatment painful?" },
  { key: "after", tab: "Afterwards", q: "What can I expect my skin to look like afterwards?" },
  { key: "recovery", tab: "Recovery", q: "What is the recovery time?" },
  { key: "results", tab: "Results", q: "When will I see results?" },
];
// The same 9 concerns as the photos (PHOTO_CONCERNS in patient-photos.js)
export const CARD_CONCERNS = [
  "Expression Lines & Wrinkles", "Volume Loss", "Skin Laxity", "Skin Texture & Quality", "Pigmentation",
  "Redness & Vascular Concerns", "Collagen Replenishment", "Body Contouring", "Acne & Acne Scarring",
];
// One list for photos and cards, so a card's area matches the photo's. One name for each area
// (Smile lines, not also Nasolabial folds; Under eyes, not also Tear trough).
export const AREA_SUGGESTIONS = [
  "Full face", "Forehead", "Frown", "Crow's feet", "Bunny lines", "Eyes", "Under eyes", "Temples", "Cheeks", "Nose",
  "Smile lines", "Lips", "Lip flip", "Marionette lines", "Chin", "Jawline", "Jowls", "Masseter", "Neck", "Décolletage",
  "Chest", "Back", "Arms", "Hands", "Abdomen", "Flanks", "Thighs", "Buttocks",
];

const LIB = doc(db, "treatment_library", "treatments");
const CARDS = collection(db, "treatment_cards");
const KEEP_MS = 5 * 60000;
let txCache = null;
let cardCache = null;

const uniq = (a) => [...new Set((a || []).map((x) => String(x).trim()).filter(Boolean))];
const who = (s) => ({ name: String((s && (s.name || s.staffName)) || "Staff"), uid: String((s && (s.uid || s.id)) || "") });

// " wrinkle relaxer " (lower case, "&" as "and", no apostrophes, a space each end so words match whole)
export function tlNorm(s) {
  return " " + String(s || "").toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim() + " ";
}

export function newTreatmentId() {
  return "tx_" + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
}

function cleanTx(t) {
  t = t || {};
  const url = String(t.url || "").trim();
  return {
    id: String(t.id || ""), name: String(t.name || "").replace(/\s+/g, " ").trim().slice(0, 80),
    match: uniq(t.match).map((m) => m.slice(0, 60)).slice(0, 20),
    cats: uniq(t.cats).slice(0, 20),                                    // category ids from Categories and rules
    services: uniq(t.services).map((s) => s.slice(0, 150)).slice(0, 1000),   // service names, as in Timely
    url: /^https:\/\/\S+$/.test(url) ? url.slice(0, 500) : "", archived: t.archived === true,
  };
}

export async function listTreatments(fresh) {
  if (!fresh && txCache && Date.now() - txCache.at < KEEP_MS) return txCache.list;
  const s = await getDoc(LIB);
  const list = (s.exists() && Array.isArray(s.data().list) ? s.data().list : []).map(cleanTx).filter((t) => t.id && t.name);
  txCache = { at: Date.now(), list };
  return list;
}

// A service name for matching: "Wrinkle Relaxer 3 Areas prg" and "wrinkle relaxer 3 areas" are the same
const svcKey = (s) => priceKey(String(s || "").replace(/\s*\[?\b(?:prg|prk)\b\]?\s*$/i, ""));

// What links services to treatments: Categories and rules, and the price list (for Timely's other names).
// → { categories: [{ id, name }], services: [names], names(t), catOf(t) }. Staff who can't read them get match words only.
let linkCache = null;
export async function loadTreatmentLinks(fresh) {
  if (!fresh && linkCache && Date.now() - linkCache.at < KEEP_MS) return linkCache.links;
  const [lookup, prices] = await Promise.all([
    loadCategoryLookup().catch((e) => { console.warn("Categories not read:", e); return null; }),
    loadServicePrices(fresh).catch((e) => { console.warn("Prices not read:", e); return []; }),
  ]);
  const price = priceLookup(prices);
  const links = {
    categories: lookup ? lookup.set.categories.filter((c) => c.treatment).map((c) => ({ id: c.id, name: c.name })) : [],
    services: [...new Set(prices.filter((p) => p.active !== false).map((p) => String(p.name || "").trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "en-AU")),
    // A name on a photo → itself, plus the price list's name for it when Timely called it something else
    names: (t) => { const s = price(t); return s && s.name && svcKey(s.name) !== svcKey(t) ? [t, s.name] : [t]; },
    catOf: (t) => (lookup ? lookup.resolve(t).cat : null),
  };
  linkCache = { at: Date.now(), links };
  return links;
}

export async function saveTreatments(list, staff) {
  const me = who(staff);
  await setDoc(LIB, { list: list.map(cleanTx).filter((t) => t.id && t.name).slice(0, 80),
    updatedAt: new Date().toISOString(), updatedBy: me.name, updatedByUid: me.uid });
  txCache = null;
}

function toCard(id, d) {
  d = d || {};
  return {
    id, q: String(d.q || "how"), text: String(d.text || ""),
    treatments: uniq(d.treatments), areas: uniq(d.areas), concerns: uniq(d.concerns),
    status: ["draft", "published", "archived"].includes(d.status) ? d.status : "draft",
    reviewedBy: String(d.reviewedBy || ""), reviewedByUid: String(d.reviewedByUid || ""), reviewedAt: String(d.reviewedAt || ""),
    source: d.source && typeof d.source === "object" ? d.source : { ai: false, url: "" },
    history: Array.isArray(d.history) ? d.history : [],
    createdAt: String(d.createdAt || ""), createdBy: String(d.createdBy || ""), createdByUid: String(d.createdByUid || ""),
    updatedAt: String(d.updatedAt || ""), updatedBy: String(d.updatedBy || ""),
  };
}

export async function listCards(fresh) {
  if (!fresh && cardCache && Date.now() - cardCache.at < KEEP_MS) return cardCache.list;
  const snap = await getDocs(CARDS);
  const list = snap.docs.map((s) => toCard(s.id, s.data()));
  cardCache = { at: Date.now(), list };
  return list;
}

// action: "draft" | "publish" | "archive". Publishing records who checked it, and when.
export async function saveCard(card, staff, action) {
  const me = who(staff);
  const now = new Date().toISOString();
  const ref = card.id ? doc(CARDS, card.id) : doc(CARDS);
  const status = action === "publish" ? "published" : action === "archive" ? "archived" : "draft";
  const ai = !!(card.source && card.source.ai);
  const what = action === "publish" ? "Published" : action === "archive" ? "Archived"
    : card.id ? "Saved as a draft" : ai ? "Added as an AI draft from the website" : "Added as a draft";
  const data = {
    q: CARD_QUESTIONS.some((x) => x.key === card.q) ? card.q : "how",
    text: String(card.text || "").replace(/\r/g, "").trim().slice(0, 1500),
    treatments: uniq(card.treatments).slice(0, 20),
    areas: uniq(card.areas).map((a) => a.slice(0, 60)).slice(0, 20),
    concerns: uniq(card.concerns).filter((k) => CARD_CONCERNS.includes(k)).slice(0, 9),
    status,
    reviewedBy: status === "published" ? me.name : String(card.reviewedBy || ""),
    reviewedByUid: status === "published" ? me.uid : String(card.reviewedByUid || ""),
    reviewedAt: status === "published" ? now : String(card.reviewedAt || ""),
    source: { ai, url: String((card.source && card.source.url) || "").slice(0, 500) },
    history: (Array.isArray(card.history) ? card.history : []).concat([{ at: now, by: me.name, what }]).slice(-30),
    createdAt: card.createdAt || now, createdBy: card.createdBy || me.name, createdByUid: card.createdByUid || me.uid,
    updatedAt: now, updatedBy: me.name, updatedByUid: me.uid,
  };
  await setDoc(ref, data);
  cardCache = null;
  return toCard(ref.id, data);
}

/* ---------- Matching a photo ---------- */

function photoList(photo, listKey, textKey) {
  const l = photo && Array.isArray(photo[listKey]) ? photo[listKey] : [];
  if (l.length) return l.map(String).filter(Boolean);
  return String((photo && photo[textKey]) || "").split(/\s*[·,;]\s*/).filter(Boolean);
}

// The treatments a photo belongs to. For each treatment on the photo, the closest link wins: a service ticked
// on a library treatment, then its name or a match word, then its category. So a broad category (e.g. all lasers)
// doesn't add a second treatment when a closer one matches. links: from loadTreatmentLinks (optional).
export function treatmentsForPhoto(txList, photo, links = null) {
  const live = txList.filter((t) => !t.archived);
  const out = new Set();
  photoList(photo, "treatments", "treatment").forEach((raw) => {
    const names = links ? links.names(raw) : [raw];
    const keys = new Set(names.map(svcKey).filter(Boolean));
    const cats = new Set(links ? names.map(links.catOf).filter(Boolean).map((c) => c.id) : []);
    const text = tlNorm(raw);
    const tier = (t) => ((t.services || []).some((s) => keys.has(svcKey(s))) ? 3
      : [t.name].concat(t.match).some((w) => { const k = tlNorm(w); return k.trim() && text.includes(k); }) ? 2
      : (t.cats || []).some((id) => cats.has(id)) ? 1 : 0);
    const scored = live.map((t) => [t, tier(t)]).filter(([, n]) => n);
    const best = Math.max(0, ...scored.map(([, n]) => n));
    scored.forEach(([t, n]) => { if (n === best) out.add(t); });
  });
  return live.filter((t) => out.has(t));
}

function noteLabel(c, areas, concerns, txName = "") {
  const a = c.areas.filter((x) => areas.some((p) => p.includes(tlNorm(x))));
  const k = c.concerns.filter((x) => concerns.includes(x.toLowerCase()));
  const parts = [];
  if (a.length) parts.push("the " + a.join(" and ") + (a.length === 1 ? " area" : " areas"));
  if (k.length) parts.push(k.join(" and "));
  return (txName ? `${txName} · ` : "") + "For " + parts.join(", ");
}

// For each question: the general answers (treatment only), then notes for the photo's areas and concerns.
// Only published cards. → { treatments, tabs: { how: { main, notes: [{ label, card }] }, … }, reviewedBy, reviewedAt, any }
export function cardsForPhoto(txList, cards, photo, links = null) {
  const tx = treatmentsForPhoto(txList, photo, links);
  const txIds = tx.map((t) => t.id);
  const areas = photoList(photo, "areas", "area").map(tlNorm);
  const concerns = photoList(photo, "concerns", "concern").map((c) => c.toLowerCase().trim());
  const fits = cards.filter((c) => c.status === "published"
    && (c.treatments.length || c.concerns.length)
    && (!c.treatments.length || c.treatments.some((id) => txIds.includes(id)))
    && (!c.areas.length || c.areas.some((a) => areas.some((x) => x.includes(tlNorm(a)))))
    && (!c.concerns.length || c.concerns.some((k) => concerns.includes(k.toLowerCase()))));
  const score = (c) => (c.areas.length ? 2 : 0) + (c.concerns.length ? 1 : 0) + (c.treatments.length ? 1 : 0);
  const general = (c) => !c.areas.length && !c.concerns.length;
  // With two treatments on a photo, each extra note says which treatment it's for
  const txName = (c) => (tx.length > 1 ? tx.filter((t) => c.treatments.includes(t.id)).map((t) => t.name).join(" + ") : "");
  const tabs = {};
  CARD_QUESTIONS.forEach(({ key }) => {
    const mine = fits.filter((c) => c.q === key);
    const main = mine.filter(general);
    const notes = mine.filter((c) => !general(c)).sort((a, b) => score(b) - score(a));
    // A treatment with no general answer: its closest card becomes the answer, without a "For …" label
    tx.forEach((t) => {
      if (main.some((c) => c.treatments.includes(t.id))) return;
      const i = notes.findIndex((c) => c.treatments.includes(t.id));
      if (i >= 0) main.push(notes.splice(i, 1)[0]);
    });
    if (!main.length && notes.length) main.push(notes.shift());   // only cards for a concern (any treatment)
    tabs[key] = { main, notes: notes.map((c) => ({ label: noteLabel(c, areas, concerns, txName(c)), card: c })) };
  });
  const last = fits.filter((c) => c.reviewedAt).sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt))[0];
  return { treatments: tx, tabs, reviewedBy: last ? last.reviewedBy : "", reviewedAt: last ? last.reviewedAt : "", any: fits.length > 0 };
}

/* ---------- Showing a card's text ---------- */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// A blank line starts a paragraph; lines starting with "- " or "•" become a list
export function cardTextHtml(text) {
  return String(text || "").replace(/\r/g, "").trim().split(/\n\s*\n/).map((b) => {
    let out = "";
    let para = [];
    let items = [];
    const flushP = () => { if (para.length) out += `<p>${para.map(esc).join("<br>")}</p>`; para = []; };
    const flushL = () => { if (items.length) out += `<ul>${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`; items = []; };
    b.split("\n").map((l) => l.trim()).filter(Boolean).forEach((l) => {
      const m = /^[-•]\s*(.*)$/.exec(l);
      if (m) { flushP(); items.push(m[1]); } else { flushL(); para.push(l); }
    });
    flushP();
    flushL();
    return out;
  }).join("");
}
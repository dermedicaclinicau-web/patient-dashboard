// Treatment information: what clinicians show patients in the Before/After Gallery.
// treatment_info/<id>: { name, match: [words in the service name], url, status: "draft" | "published",
//   answers: { how, pain, after, recovery, results }, notes: [{ on: "area" | "concern", key, tab, text }],
//   reviewedBy, reviewedAt }
import { db } from "./firebase-config.js";
import { collection, getDocs } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const COL = "treatment_info";
// [key, tab label, the question]
export const INFO_QUESTIONS = [
  ["how", "How it works", "How does the treatment work?"],
  ["pain", "Is it painful?", "Is the treatment painful?"],
  ["after", "Afterwards", "What can I expect my skin to look like afterwards?"],
  ["recovery", "Recovery", "What is the recovery time?"],
  ["results", "Results", "When will I see results?"],
];
const KEYS = INFO_QUESTIONS.map(([k]) => k);
const str = (v, max) => String(v ?? "").slice(0, max);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toInfo(id, x) {
  const a = x.answers && typeof x.answers === "object" ? x.answers : {};
  return {
    id,
    name: str(x.name, 120).trim() || "Treatment",
    match: (Array.isArray(x.match) ? x.match : []).map((s) => str(s, 80).trim()).filter(Boolean),
    url: /^https:\/\//i.test(String(x.url || "")) ? str(x.url, 500) : "",
    answers: Object.fromEntries(KEYS.map((k) => [k, str(a[k], 4000)])),
    notes: (Array.isArray(x.notes) ? x.notes : []).filter((n) => n && n.key && n.text).map((n) => ({
      on: n.on === "concern" ? "concern" : "area", key: str(n.key, 80), tab: KEYS.includes(n.tab) ? n.tab : "how", text: str(n.text, 1000),
    })),
    status: x.status === "published" ? "published" : "draft",
    reviewedBy: str(x.reviewedBy, 120), reviewedAt: str(x.reviewedAt, 40),
  };
}

// Every entry, read again at most every 5 minutes
let cache = null;
export async function listTreatmentInfo({ force = false } = {}) {
  if (!force && cache && Date.now() - cache.at < 5 * 60000) return cache.list;
  const snap = await getDocs(collection(db, COL));
  const list = snap.docs.map((d) => toInfo(d.id, d.data() || {}));
  cache = { at: Date.now(), list };
  return list;
}

// "#Crow's Feet & Brow" -> " crows feet and brow " (a space at each end, so only whole words match)
export const infoNorm = (s) => ` ${String(s || "").toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "")
  .replace(/[^a-z0-9]+/g, " ").trim()} `;

// The entry for one treatment name: its name or one of its match words, as whole words. The longest match wins,
// so "Wrinkle Relaxer Review" can have its own entry.
export function infoFor(treatment, list) {
  const t = infoNorm(treatment);
  let best = null, len = 0;
  (list || []).forEach((e) => [e.name, ...e.match].forEach((w) => {
    const k = infoNorm(w);
    if (k.trim() && t.includes(k) && k.length > len) { best = e; len = k.length; }
  }));
  return best;
}

// A photo's published entries, one for each of its treatments (no repeats)
export function infoForPhoto(p, list) {
  const pub = (list || []).filter((e) => e.status === "published");
  const tx = Array.isArray(p.treatments) && p.treatments.length ? p.treatments : [p.treatment];
  const out = [];
  tx.forEach((t) => { const e = infoFor(t, pub); if (e && !out.includes(e)) out.push(e); });
  return out;
}

// The notes for this photo's areas and concerns, on one tab
export function infoNotes(e, p, tab) {
  const has = (vals, key) => (vals || []).some((v) => infoNorm(v) === infoNorm(key));
  return (e ? e.notes : []).filter((n) => n.tab === tab && has(n.on === "concern" ? p.concerns : p.areas, n.key));
}

// Plain text as paragraphs, and lines starting with - or • as a list
export function infoTextHtml(text) {
  return String(text || "").replace(/\r/g, "").split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean).map((b) => {
    const lines = b.split("\n").map((l) => l.trim()).filter(Boolean);
    return lines.every((l) => /^[-•*]\s+/.test(l))
      ? `<ul>${lines.map((l) => `<li>${esc(l.replace(/^[-•*]\s+/, ""))}</li>`).join("")}</ul>`
      : `<p>${lines.map(esc).join("<br>")}</p>`;
  }).join("");
}
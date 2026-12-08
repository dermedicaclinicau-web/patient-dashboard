// Social history as it's shown on the patient page: short answers ("Age: 65") as a row of small boxes,
// long ones ("Personal life events: …") as a heading with the text in short paragraphs, worded as the notes wrote it.
// Used by Pre-Consultation → Social history and Clinical History → Social History, so both look the same.
import { escapeHtml } from "./utils.js";
import { toBullets } from "./transcripts.js";

const LABEL_RE = /^([A-Za-z][A-Za-z0-9 /&'(),-]{0,40}?)\s*:\s+([\s\S]+)$/;   // "Occupation: Airbnb host" (first colon)
const SHORT = 60;    // an answer up to this long goes in a box
const PARA = 280;    // a paragraph is about this long at most (fits the 300-character Edit line)
const MAX_SENTENCES = 3;

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const sentences = (text) => String(text || "").replace(/\s+/g, " ").trim()
  .replace(/([.!?])\s+(?=[A-Z])/g, "$1\u0000").split("\u0000").map((s) => s.trim()).filter(Boolean);

// A very long sentence that's a chain of "; " parts is cut at a semicolon (that piece ends with a full stop)
function pieces(s) {
  if (s.length <= PARA) return [s];
  const out = [];
  let cur = "";
  s.split(/;\s+/).forEach((p) => {
    const next = cur ? `${cur}; ${p}` : p;
    if (cur && next.length > PARA) { out.push(`${cur}.`); cur = cap(p); } else cur = next;
  });
  if (cur) out.push(cur);
  return out;
}

// The text as short paragraphs: up to 3 sentences, about PARA characters each. Wording unchanged.
export function socialParagraphs(text) {
  const paras = [];
  let cur = "";
  let n = 0;
  sentences(text).flatMap(pieces).forEach((u) => {
    if (cur && (cur.length + u.length + 1 > PARA || n >= MAX_SENTENCES)) { paras.push(cur); cur = ""; n = 0; }
    cur = cur ? `${cur} ${u}` : cap(u);
    n++;
  });
  if (cur) paras.push(cur);
  return paras;
}

// One line per paragraph, each keeping its heading ("Personal life events: Lives alone; had an earlier…").
// Used to start the Edit list and for "New from consultations", so no line is longer than the Edit box allows.
export function socialLines(text) {
  return toBullets(text).flatMap((b) => {
    const m = LABEL_RE.exec(String(b || "").trim());
    if (!m) return socialParagraphs(b);
    const label = m[1].trim();
    return socialParagraphs(m[2]).map((p) => `${label}: ${p}`);
  });
}

// items: [{ text, title?, tag? }] (tag = HTML, e.g. a "New" tag). Lines with the same heading sit together.
export function socialListHtml(items) {
  const groups = new Map();   // heading -> { label, paras }
  const loose = [];
  (items || []).forEach((it) => {
    const raw = String(it.text || "").trim();
    const m = LABEL_RE.exec(raw);
    const paras = socialParagraphs(m ? m[2] : raw).map((p) => ({ text: p, title: it.title || "", tag: it.tag || "" }));
    if (!paras.length) return;
    if (!m) { loose.push(...paras); return; }
    const k = m[1].trim().toLowerCase();
    if (!groups.has(k)) groups.set(k, { label: m[1].trim(), paras: [] });
    groups.get(k).paras.push(...paras);
  });
  const short = (t) => t.replace(/[.;,\s]+$/, "");
  const facts = [];
  const blocks = [];
  groups.forEach((g) => (g.paras.length === 1 && short(g.paras[0].text).length <= SHORT ? facts : blocks).push(g));
  const tip = (p) => (p.title ? ` title="${escapeHtml(p.title)}"` : "");
  const text = (ps) => `<div class="shx-text">${ps.map((p) => `<p${tip(p)}>${escapeHtml(p.text)}${p.tag}</p>`).join("")}</div>`;
  return [
    facts.length ? `<dl class="shx-facts">${facts.map((g) => {
      const p = g.paras[0];
      return `<div${tip(p)}><dt>${escapeHtml(g.label)}</dt><dd>${escapeHtml(short(p.text))}${p.tag}</dd></div>`;
    }).join("")}</dl>` : "",
    ...blocks.map((g) => `<div class="shx-block"><p class="shx-label">${escapeHtml(g.label)}</p>${text(g.paras)}</div>`),
    loose.length ? text(loose) : "",
  ].join("");
}

// A consultation's Social History text
export function socialHistoryBodyHtml(text) {
  return socialListHtml(toBullets(text).map((t) => ({ text: t }))) || '<p class="empty-note">Nothing recorded.</p>';
}
// Social history as it's shown on the patient page: short answers ("Age: 65") as a row of small boxes,
// long ones ("Personal life events: …") as a heading with one point per line.
// Used by Pre-Consultation → Social history and Clinical History → Social History, so both look the same.
import { escapeHtml } from "./utils.js";
import { toBullets } from "./transcripts.js";

const LABEL_RE = /^([A-Za-z][A-Za-z0-9 /&'(),-]{0,40}?)\s*:\s+([\s\S]+)$/;   // "Occupation: Airbnb host" (first colon)
const SHORT = 60;   // an answer up to this long goes in a box; longer ones get their own list

const tidy = (s) => {
  const t = String(s || "").replace(/\s+/g, " ").trim().replace(/[.;,]+$/, "");
  return t ? t[0].toUpperCase() + t.slice(1) : "";
};

// "Lives alone; had an earlier appointment … Wine intake of 2 glasses." → one point per part and per sentence
export function socialPoints(text) {
  return String(text || "").split(/;\s+/)
    .flatMap((part) => part.replace(/([.!?])\s+(?=[A-Z])/g, "$1\u0000").split("\u0000"))
    .map(tidy).filter(Boolean);
}

// One short line per point, each keeping its heading ("Personal life events: Lives alone").
// Used to start the Edit list and for "New from consultations", so no line is a whole paragraph.
export function socialLines(text) {
  return toBullets(text).flatMap((b) => {
    const m = LABEL_RE.exec(String(b || "").trim());
    if (!m) return socialPoints(b);
    const label = m[1].trim();
    return socialPoints(m[2]).map((p) => `${label}: ${p}`);
  });
}

// items: [{ text, title?, tag? }] (tag = HTML, e.g. a "New" tag). Lines with the same heading sit together.
export function socialListHtml(items) {
  const groups = new Map();   // heading -> { label, points }
  const loose = [];
  (items || []).forEach((it) => {
    const raw = String(it.text || "").trim();
    const m = LABEL_RE.exec(raw);
    const pts = socialPoints(m ? m[2] : raw).map((p) => ({ text: p, title: it.title || "", tag: it.tag || "" }));
    if (!pts.length) return;
    if (!m) { loose.push(...pts); return; }
    const k = m[1].trim().toLowerCase();
    if (!groups.has(k)) groups.set(k, { label: m[1].trim(), points: [] });
    groups.get(k).points.push(...pts);
  });
  const facts = [];
  const blocks = [];
  groups.forEach((g) => (g.points.length === 1 && g.points[0].text.length <= SHORT ? facts : blocks).push(g));
  const tip = (p) => (p.title ? ` title="${escapeHtml(p.title)}"` : "");
  const list = (ps) => `<ul class="shx-points">${ps.map((p) => `<li${tip(p)}>${escapeHtml(p.text)}${p.tag}</li>`).join("")}</ul>`;
  return [
    facts.length ? `<dl class="shx-facts">${facts.map((g) => {
      const p = g.points[0];
      return `<div${tip(p)}><dt>${escapeHtml(g.label)}</dt><dd>${escapeHtml(p.text)}${p.tag}</dd></div>`;
    }).join("")}</dl>` : "",
    ...blocks.map((g) => `<div class="shx-block"><p class="shx-label">${escapeHtml(g.label)}</p>${list(g.points)}</div>`),
    loose.length ? list(loose) : "",
  ].join("");
}

// A consultation's Social History text
export function socialHistoryBodyHtml(text) {
  return socialListHtml(toBullets(text).map((t) => ({ text: t }))) || '<p class="empty-note">Nothing recorded.</p>';
}
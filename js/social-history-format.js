// Social history as it's shown on the patient page: short answers ("Age: 65") as a row of small boxes,
// long ones ("Personal life events: …") as a heading with one point per line.
// Used by Pre-Consultation → Social history and Clinical History → Social History, so both look the same.
import { escapeHtml } from "./utils.js";
import { toBullets } from "./transcripts.js";

const LABEL_RE = /^([A-Za-z][A-Za-z0-9 /&'(),-]{0,40}?)\s*:\s+([\s\S]+)$/;   // "Occupation: Airbnb host"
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

export function socialHistoryBodyHtml(text) {
  const facts = [];
  const blocks = [];
  const loose = [];
  toBullets(text).forEach((b) => {
    const m = LABEL_RE.exec(String(b || "").trim());
    if (!m) { loose.push(...socialPoints(b)); return; }
    const label = m[1].trim();
    const points = socialPoints(m[2]);
    if (!points.length) return;
    if (points.length === 1 && points[0].length <= SHORT) facts.push([label, points[0]]);
    else blocks.push([label, points]);
  });
  const list = (items) => `<ul class="shx-points">${items.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`;
  return [
    facts.length ? `<dl class="shx-facts">${facts.map(([k, v]) =>
      `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>` : "",
    ...blocks.map(([k, items]) => `<div class="shx-block"><p class="shx-label">${escapeHtml(k)}</p>${list(items)}</div>`),
    loose.length ? list(loose) : "",
  ].join("") || '<p class="empty-note">Nothing recorded.</p>';
}
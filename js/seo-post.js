// SEO → Website → blog posts: write one (or start from an Advisor draft), add the SEO details, check spelling and the
// advertising rules, then save it as a draft, mark it ready for review, publish it or schedule it.
// Saved through Apps Script (action "wordpress") as WordPress's own blocks (paragraphs, headings, lists, images, quotes,
// dividers, two columns, image and text, a button, FAQ), so it can still be edited in WordPress. Blocks are dragged in
// from the left; any other WordPress block is kept exactly as it was. Posts built with Elementor keep their words locked here.
import { callApi } from "./appointments.js";
import { can } from "./perms.js";
import { showToast } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SITE = "Dermedica";
const LIM = { title: [30, 60], desc: [120, 160] };
const STATUS = { publish: "Published", draft: "Draft", pending: "Ready for review", private: "Private", future: "Scheduled" };
const LIVE = ["publish", "future", "private"];
const DRAFT_KEY = "dm.seo.postdraft";
// The toolbar that appears over selected words
const TOOLS = [["bold", "<b>B</b>", "Bold"], ["italic", "<i>I</i>", "Italic"], ["link", "", "Link the selected words"], ["|"],
  ["h2", "H2", "Heading"], ["h3", "H3", "Subheading"], ["p", "¶", "Text"], ["|"],
  ["ul", "• List", "Bullet list"], ["ol", "1. List", "Numbered list"], ["quote", "“", "Quote"]];
// Line icons for the builder (24 × 24)
const ICON = {
  h: '<path d="M6 5v14M18 5v14M6 12h12"/>',
  p: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  list: '<path d="M9 7h11M9 12h11M9 17h11"/><circle cx="4.5" cy="7" r=".8"/><circle cx="4.5" cy="12" r=".8"/><circle cx="4.5" cy="17" r=".8"/>',
  quote: '<path d="M6 17c0-4 1-7 4-9M14 17c0-4 1-7 4-9"/>',
  img: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M21 16l-5-5-9 8"/>',
  media: '<rect x="3" y="5" width="8" height="14" rx="1.5"/><path d="M14 8h7M14 12h7M14 16h5"/>',
  cols: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14"/>',
  btn: '<rect x="3" y="8" width="18" height="8" rx="4"/><path d="M9 12h6"/>',
  faq: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.4 2.4c-.6.3-1 .8-1 1.5v.4M12 16.8v.1"/>',
  hr: '<path d="M3 12h18"/>',
  undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H12"/>',
  redo: '<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H12"/>',
  desk: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  tab: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M11 18h2"/>',
  mob: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  outl: '<rect x="3" y="4" width="18" height="6" rx="1.5" stroke-dasharray="2.5 2"/><rect x="3" y="14" width="18" height="6" rx="1.5" stroke-dasharray="2.5 2"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  phoneoff: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M3 3l18 18"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
};
const svg = (k, n = 18) => `<svg viewBox="0 0 24 24" width="${n}" height="${n}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] || ""}</svg>`;

async function api(op, data = {}) {
  const r = await callApi({ action: "wordpress", op, ...data });
  if (r && r.problem) throw new Error(r.problem);
  return r;
}
const errText = (err) => (err && err.code === "FORBIDDEN"
  ? "You don't have access to do that. Ask an Admin for Website access in Staff → Roles and access."
  : (err && err.message) || "Something went wrong. Try again.");

/** For the Advisor: keep a draft, then open #/seo/website/new to start a post from it.
 *  d: { title, html or text, seoTitle, desc, focus, excerpt, note } */
export function stashPostDraft(d) { try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d || {})); } catch { /* private mode */ } }
export function takePostDraft() {
  try { const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null"); sessionStorage.removeItem(DRAFT_KEY); return d; }
  catch { return null; }
}

let termsP = null;
const loadTerms = () => (termsP ||= api("terms").then((r) => r.categories || []).catch(() => { termsP = null; return []; }));
let staffP = null;
const loadStaff = () => (staffP ||= callApi({ action: "staffList" }).then((r) => (r && r.staff) || []).catch(() => { staffP = null; return []; }));
let infoP = null;
const loadInfo = () => (infoP ||= api("info").catch(() => { infoP = null; return {}; }));
let siteP = null;
const loadSite = () => (siteP ||= api("list").then((r) => r.items || []).catch(() => { siteP = null; return []; }));
let menusP = null;
const loadMenus = () => (menusP ||= api("menus").then((r) => r.menus || []).catch((e) => { menusP = null; throw e; }));

/* ---------- Small helpers ---------- */
const pad = (n) => String(n).padStart(2, "0");
const perth = (ms) => new Date(ms + 8 * 3600e3);   // read with getUTC…
const tomorrow9 = () => { const d = perth(Date.now() + 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T09:00`; };
const nowInput = () => { const d = perth(Date.now() + 10 * 60e3); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const niceWhen = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(s || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).toLocaleString("en-AU",
    { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
};
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const slugify = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
const countClass = (n, [lo, hi]) => `ws-count is-${n > hi ? "warn" : n < lo ? "info" : "good"}`;
const textToHtml = (t) => String(t || "").split(/\n{2,}/).map((x) => x.trim()).filter(Boolean)
  .map((x) => (/^#{2,3}\s/.test(x) ? `<h${x.startsWith("###") ? 3 : 2}>${esc(x.replace(/^#+\s*/, ""))}</h${x.startsWith("###") ? 3 : 2}>`
    : `<p>${esc(x).replace(/\n/g, "<br>")}</p>`)).join("");

// A smaller copy of a photo (longest side 1600 px) as base64, so it uploads and loads quickly
async function shrink(file, max = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement("canvas");
    cv.width = Math.max(1, Math.round(img.naturalWidth * k));
    cv.height = Math.max(1, Math.round(img.naturalHeight * k));
    cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
    const png = file.type === "image/png" && file.size < 1500000;
    const data = cv.toDataURL(png ? "image/png" : "image/jpeg", 0.86);
    return { data: data.split(",")[1], name: `${String(file.name || "image").replace(/\.[^.]+$/, "")}.${png ? "png" : "jpg"}` };
  } finally { URL.revokeObjectURL(url); }
}

/* ---------- The words: tidy HTML in, WordPress blocks out ---------- */

const BLOCKS = new Set(["P", "H2", "H3", "H4", "UL", "OL", "BLOCKQUOTE", "FIGURE", "HR"]);
const HIDE = "dpc-hide-phone";   // the class that hides a block on phones (the plugin's rule on the website)
const INLINE = new Set(["STRONG", "EM", "A", "BR", "IMG", "LI", "FIGCAPTION"]);

// Pasted or saved HTML → only the tags the editor and WordPress blocks use
function cleanHtml(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = String(html || "").replace(/<!--[\s\S]*?-->/g, "");
  const walk = (node) => {
    for (const n of [...node.childNodes]) {
      if (n.nodeType === 8) { n.remove(); continue; }
      if (n.nodeType !== 1) continue;
      let el = n;
      if (/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|FORM|INPUT|BUTTON|SELECT|TEXTAREA|NOSCRIPT|SVG|META|LINK|TITLE)$/.test(el.tagName)) { el.remove(); continue; }
      const swap = (t) => { const x = document.createElement(t); while (el.firstChild) x.appendChild(el.firstChild); el.replaceWith(x); el = x; };
      if (el.tagName === "B") swap("strong");
      else if (el.tagName === "I") swap("em");
      else if (el.tagName === "H1") swap("h2");
      else if (/^H[56]$/.test(el.tagName)) swap("h4");
      if (!BLOCKS.has(el.tagName) && !INLINE.has(el.tagName)) {   // div, span, section…: keep what's inside
        walk(el);
        el.replaceWith(...el.childNodes);
        continue;
      }
      if (el.tagName === "IMG") {
        const m = /wp-image-(\d+)/.exec(el.getAttribute("class") || "");
        if (m && !el.dataset.id) el.setAttribute("data-id", m[1]);
      }
      const hide = BLOCKS.has(el.tagName) && el.classList.contains(HIDE);
      for (const a of [...el.attributes]) {
        const keep = (el.tagName === "A" && ["href", "target", "rel"].includes(a.name))
          || (el.tagName === "IMG" && ["src", "alt", "data-id"].includes(a.name));
        if (!keep) el.removeAttribute(a.name);
      }
      if (hide) el.setAttribute("class", HIDE);
      if (el.tagName === "A" && !/^(https?:|mailto:|tel:|\/|#)/i.test(el.getAttribute("href") || "")) el.removeAttribute("href");
      if (el.tagName === "IMG" && !/^https:\/\//i.test(el.getAttribute("src") || "")) { el.remove(); continue; }
      walk(el);
    }
  };
  walk(tpl.content);
  // Loose words and inline tags at the top become paragraphs; loose images get their own figure
  const out = document.createElement("div");
  let p = null;
  for (const n of [...tpl.content.childNodes]) {
    if (n.nodeType === 1 && BLOCKS.has(n.tagName)) { p = null; out.appendChild(n); continue; }
    if (n.nodeType === 1 && n.tagName === "IMG") { p = null; const f = document.createElement("figure"); f.appendChild(n); out.appendChild(f); continue; }
    if (n.nodeType === 3 && !n.textContent.trim()) { if (p) p.appendChild(n); continue; }
    if (n.nodeType === 1 && n.tagName === "BR" && !p) continue;
    if (!p) { p = document.createElement("p"); out.appendChild(p); }
    p.appendChild(n.nodeType === 1 && ["LI", "FIGCAPTION"].includes(n.tagName) ? document.createTextNode(n.textContent) : n);
  }
  out.querySelectorAll("p img").forEach((img) => {
    const p0 = img.closest("p");
    const f = document.createElement("figure");
    f.appendChild(img);
    p0.after(f);
    if (!p0.textContent.trim() && !p0.querySelector("img")) p0.remove();
  });
  return out.innerHTML;
}

// Blocks shown as plain text in the editor (and rebuilt exactly). Columns, image and text, buttons and FAQ are widgets;
// anything else is kept exactly as it was (a grey box), so nothing made in WordPress is lost.
const FLOW = new Set(["paragraph", "heading", "list", "quote", "image", "separator", "freeform"]);

// WordPress block markup → the top-level blocks { name, attrs, inner, raw }. Words outside any block are "freeform".
function parseTop(src) {
  const re = /<!--\s+(\/)?wp:([a-z][a-z0-9_-]*(?:\/[a-z][a-z0-9_-]*)?)\s+(\{[\s\S]*?\}\s+)?(\/)?-->/g;
  const out = [];
  const loose = (s) => { if (s.trim()) out.push({ name: "freeform", attrs: {}, inner: s, raw: s }); };
  let depth = 0, last = 0, cur = null, m;
  while ((m = re.exec(src))) {
    const [all, close, nm, json, self] = m;
    if (depth === 0) {
      loose(src.slice(last, m.index));
      last = re.lastIndex;
      if (close) continue;
      let attrs = {};
      try { attrs = json ? JSON.parse(json) : {}; } catch { attrs = { unreadable: 1 }; }
      const name = nm.replace(/^core\//, "");
      if (self) { out.push({ name, attrs, inner: "", raw: all }); continue; }
      cur = { name, attrs, start: m.index, from: re.lastIndex };
      depth = 1;
    } else if (!self) {
      depth += close ? -1 : 1;
      if (!depth) {
        out.push({ name: cur.name, attrs: cur.attrs, inner: src.slice(cur.from, m.index), raw: src.slice(cur.start, re.lastIndex) });
        last = re.lastIndex;
      }
    }
  }
  if (depth) out.push({ name: "?", attrs: {}, inner: "", raw: src.slice(cur.start) });   // never closed: kept as it is
  else loose(src.slice(last));
  return out;
}

const RAW = new Map();   // kept blocks: id → their markup, exactly as it was
let rawN = 0;

// A widget in the editor: its frame isn't editable, the words inside are
function wHtml(t, d = {}) {
  if (t === "raw") {
    const id = `r${++rawN}`;
    const name = d.name === "?" ? "unfinished" : d.name;
    RAW.set(id, d.raw);
    return `<div class="bk is-raw" data-bk="raw" data-raw="${id}" data-name="${esc(name)}" contenteditable="false">${rawInner(id, name)}</div>`;
  }
  const head = `<div class="bk${d.hide ? ` ${HIDE}` : ""}" data-bk="${t}" contenteditable="false">`;
  const cell = (h) => `<div class="bk-cell" contenteditable="true">${h || "<p><br></p>"}</div>`;
  const img = d.src ? `<img src="${esc(d.src)}" alt="${esc(d.alt || "")}" data-id="${Number(d.id) || ""}">` : "";
  if (t === "cols") return `${head}<div class="bk-cols">${cell(d.a)}${cell(d.b)}</div></div>`;
  if (t === "media") return `${head}<div class="bk-media"><div class="bk-img">${img}<button type="button" class="lh-btn bk-pick">${
    img ? "Change image" : "Choose an image"}</button></div>${cell(d.a)}</div></div>`;
  if (t === "btn") return `${head}<div class="bk-btnrow"><span class="bk-btn" contenteditable="true" data-ph="Button words">${esc(d.label || "")}</span>
    <button type="button" class="lh-btn is-quiet bk-url" data-url="${esc(d.href || "")}">${d.href ? `🔗 ${esc(d.href)}` : "Add the link"}</button></div></div>`;
  if (t === "faq") return `${head}<div class="bk-faq"><div class="bk-q" contenteditable="true" data-ph="The question">${esc(d.q || "")}</div>${cell(d.a)}</div></div>`;
  return "";
}

// Only these settings (and the phone class) → it can be rebuilt exactly; anything more stays as it was
const plainAttrs = (a, ok) => Object.keys(a || {}).every((k) => ok.includes(k)
  && (k !== "className" || String(a[k]).trim().split(/\s+/).every((c) => c === HIDE)));
const hidOf = (a) => String((a && a.className) || "").split(/\s+/).includes(HIDE);
const kidsOf = (inner) => parseTop(inner).filter((x) => x.name !== "freeform");
const flowOf = (list) => (list.every((x) => FLOW.has(x.name)) ? cleanHtml(list.map((x) => x.raw).join("")) : null);
const frag = (h) => { const t = document.createElement("template"); t.innerHTML = h; return t.content; };

function widgetFrom(b) {
  const a = b.attrs || {}, hide = hidOf(a);
  if (b.name === "columns" && plainAttrs(a, ["className"])) {
    const cols = parseTop(b.inner).filter((x) => x.name === "column");
    if (cols.length !== 2 || cols.some((c) => !plainAttrs(c.attrs, []))) return null;
    const [x, y] = cols.map((c) => flowOf(kidsOf(c.inner)));
    return x == null || y == null ? null : wHtml("cols", { a: x, b: y, hide });
  }
  if (b.name === "media-text" && plainAttrs(a, ["className", "mediaId", "mediaLink", "mediaType"]) && (a.mediaType || "image") === "image") {
    const img = frag(b.inner).querySelector(".wp-block-media-text__media img");
    const txt = flowOf(kidsOf(b.inner));
    if (!img || txt == null || !/^https:\/\//i.test(img.getAttribute("src") || "")) return null;
    return wHtml("media", { src: img.getAttribute("src"), alt: img.getAttribute("alt") || "", id: a.mediaId, a: txt, hide });
  }
  if (b.name === "buttons" && plainAttrs(a, ["className"])) {
    const bs = parseTop(b.inner).filter((x) => x.name === "button");
    if (bs.length !== 1 || !plainAttrs(bs[0].attrs, [])) return null;
    const link = frag(bs[0].inner).querySelector("a");
    if (!link || link.children.length || [...link.attributes].some((x) => !["class", "href"].includes(x.name))) return null;
    return wHtml("btn", { label: link.textContent.trim(), href: link.getAttribute("href") || "", hide });
  }
  if (b.name === "details" && plainAttrs(a, ["className"])) {
    const s = frag(b.inner).querySelector("summary");
    const ans = flowOf(kidsOf(b.inner));
    if (!s || s.children.length || ans == null) return null;
    return wHtml("faq", { q: s.textContent.trim(), a: ans, hide });
  }
  return null;
}

/* ---------- Kept blocks: shown as they read, with their HTML tidied and coloured on request ---------- */
const RAW_NAME = { html: "HTML", builder: "Page builder content", shortcode: "Shortcode", table: "Table", embed: "Embed",
  gallery: "Gallery", group: "Group", cover: "Cover", video: "Video", columns: "Columns", buttons: "Buttons", "media-text": "Image and text",
  details: "FAQ", more: "Read more break", nextpage: "Page break", paragraph: "Text (formatted)", heading: "Heading (formatted)",
  list: "List (formatted)", quote: "Quote (formatted)", image: "Image (formatted)", separator: "Divider (styled)", unfinished: "Unfinished block" };
// Kept blocks whose HTML can be changed here. Others could stop WordPress's own editor recognising them.
const RAW_EDIT = new Set(["html", "paragraph", "heading", "shortcode"]);
const rawLabel = (n) => RAW_NAME[n] || (n.includes("/") ? `Plugin block (${n.split("/")[0]})` : `WordPress block: ${n}`);
// A block's markup → [its opening comment, the HTML inside, its closing comment]
function rawParts(src) {
  const m = /^(\s*<!--\s+wp:[\s\S]*?-->)([\s\S]*?)(<!--\s+\/wp:[\s\S]*?-->\s*)$/.exec(String(src || ""));
  return m ? [m[1], m[2], m[3]] : ["", String(src || ""), ""];
}
const hostLabel = (u) => { try { return new URL(u, location.href).hostname.replace(/^www\./, ""); } catch { return ""; } };
// The HTML as it reads: no scripts, frames, forms, styles or event handlers. Embeds become a labelled box.
function rawView(html) {
  const tpl = document.createElement("template");
  tpl.innerHTML = String(html || "").replace(/<!--[\s\S]*?-->/g, "");
  tpl.content.querySelectorAll("script,style,link,meta,noscript,object,embed,form,input,select,textarea,button").forEach((x) => x.remove());
  tpl.content.querySelectorAll("iframe,video,audio").forEach((x) => {
    const b = document.createElement("div");
    const src = x.getAttribute("src") || (x.querySelector("source") && x.querySelector("source").getAttribute("src")) || "";
    b.className = "bk-embed";
    b.textContent = `${x.tagName === "IFRAME" ? "Embedded content" : x.tagName === "VIDEO" ? "Video" : "Audio"}${src ? ` from ${hostLabel(src)}` : ""}`;
    x.replaceWith(b);
  });
  tpl.content.querySelectorAll("*").forEach((el) => [...el.attributes].forEach((a) => {
    if (/^on/i.test(a.name) || a.name === "style" || a.name === "id" || (/^(href|src)$/.test(a.name) && /^\s*javascript:/i.test(a.value))) el.removeAttribute(a.name);
  }));
  return tpl.innerHTML.trim();
}
// HTML laid out one block per line, indented
const BLOCKISH = /^(div|section|article|header|footer|main|aside|nav|p|h[1-6]|ul|ol|li|table|thead|tbody|tfoot|tr|td|th|figure|figcaption|blockquote|form|iframe|details|summary|dl|dt|dd|video|audio|pre)$/i;
function prettyHtml(src) {
  const toks = String(src || "").match(/<!--[\s\S]*?-->|<\/?[a-z][^>]*>|[^<]+|</gi) || [];
  const out = [];
  let depth = 0, line = "";
  const flush = () => { if (line.trim()) out.push("  ".repeat(depth) + line.trim()); line = ""; };
  for (const t of toks) {
    const m = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(t);
    const block = /^<!--/.test(t) || (m && BLOCKISH.test(m[2]));
    if (!block) { line += m ? t : t.replace(/\s+/g, " "); continue; }
    flush();
    if (m && m[1]) depth = Math.max(0, depth - 1);
    out.push("  ".repeat(depth) + t);
    if (m && !m[1] && !/\/>$/.test(t)) depth++;
  }
  flush();
  return out.join("\n");
}
// Colours for the code view: tags, attribute names, values, comments
const hlHtml = (code) => esc(code)
  .replace(/&lt;!--[\s\S]*?--&gt;/g, (c) => `<span class="hc-c">${c}</span>`)
  .replace(/(&lt;\/?)([a-z][a-z0-9-]*)/gi, '$1<span class="hc-t">$2</span>')
  .replace(/\s([a-z_:][a-z0-9_:.-]*)=(&quot;.*?&quot;)/gi, ' <span class="hc-a">$1</span>=<span class="hc-v">$2</span>');
// A kept block's insides: as it reads (view), its HTML (code), or its HTML to change (edit)
function rawInner(id, name, mode = "view") {
  const src = RAW.get(id) || "";
  const [open, inner] = rawParts(src);
  const canEdit = RAW_EDIT.has(name) && !!open;
  const btn = (rc, label, cls = "is-quiet") => `<button type="button" class="lh-btn ${cls}" data-rc="${rc}">${label}</button>`;
  const head = `<div class="bk-raw-h"><b>${esc(rawLabel(name))}</b><span>${mode === "edit" ? "Change the HTML, then press Done."
    : canEdit ? "Shown as it reads. Kept as it is unless you change its HTML." : "Shown as it reads. Kept exactly as it is: change it in WordPress."}</span>${
    mode === "edit" ? btn("done", "Done", "is-primary")
      : `${mode === "code" ? btn("view", "Show as it reads") : btn("code", "Show HTML")}${canEdit ? btn("edit", "Edit HTML", "") : ""}`}</div>`;
  if (mode === "code") return `${head}<pre class="bk-codeview"><code>${hlHtml(prettyHtml(src))}</code></pre>`;
  if (mode === "edit") return `${head}<textarea class="bk-codeedit" spellcheck="false" aria-label="HTML">${esc(prettyHtml(inner).trim())}</textarea>`;
  return `${head}<div class="bk-raw-view">${rawView(inner)}</div>`;
}

/* ---------- Saved content → the editor ---------- */
// Blocks the editor can rebuild exactly: these settings only, and no colours, highlights or other formatting inside.
// Anything else (alignment, colours, styles, tables, embeds, layout boxes, other blocks) is kept word for word.
const FLOW_OK = { paragraph: [], heading: ["level"], list: ["ordered"], quote: [], image: ["id", "sizeSlug", "linkDestination"], separator: [] };
const RICH = /\sstyle=|<(mark|span|sub|sup|code|kbd|s|u|del|ins|small|abbr|table|iframe|video|audio|script|form)\b/i;
const flowable = (b) => b.name in FLOW_OK && plainAttrs(b.attrs, ["className", ...FLOW_OK[b.name]]) && !RICH.test(b.inner);
// Classic HTML (no blocks), or loose HTML between blocks: plain parts become text, the rest is kept as an HTML block
const SIMPLE = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "LI", "BLOCKQUOTE", "FIGURE", "FIGCAPTION", "HR", "IMG", "BR", "STRONG", "B", "EM", "I", "A"]);
const simpleEl = (el) => SIMPLE.has(el.tagName) && !el.hasAttribute("style")
  && [...el.attributes].every((a) => !/^(id|data-|on)/i.test(a.name)
    && (a.name !== "class" || /^(\s*(wp-[\w-]+|size-[\w-]+|align(left|right|center|none)|dpc-hide-phone)\s*)*$/.test(a.value)))
  && [...el.children].every(simpleEl);
const BUILDER = /\[(vc_|et_pb_|fusion_|av_|tatsu_|cs_|themify_|mk_|zn_)/i;   // another page builder: kept whole
function classicToEditor(src) {
  const s = String(src || "");
  if (!s.trim()) return "";
  if (BUILDER.test(s)) return wHtml("raw", { raw: s, name: "builder" });
  const tpl = document.createElement("template");
  tpl.innerHTML = s;
  const buf = document.createElement("div");
  let out = "";
  const flush = () => { if (buf.childNodes.length) { out += cleanHtml(buf.innerHTML); buf.replaceChildren(); } };
  for (const n of [...tpl.content.childNodes]) {
    if (n.nodeType === 8 && /^\s*(more|nextpage)\b/.test(n.data)) {   // "Read more" and page breaks
      flush();
      const k = /nextpage/.test(n.data) ? "nextpage" : "more";
      out += wHtml("raw", { raw: blk(k, `<!--${n.data}-->`), name: k });
    } else if (n.nodeType === 1 && !simpleEl(n)) {
      flush();
      out += wHtml("raw", { raw: blk("html", n.outerHTML), name: "html" });
    } else buf.appendChild(n);
  }
  flush();
  return out;
}
function toEditor(content) {
  const src = String(content || "");
  if (!/<!--\s+wp:/.test(src)) return classicToEditor(src);
  return parseTop(src).map((b) => (b.name === "freeform" ? classicToEditor(b.raw)
    : flowable(b) ? cleanHtml(b.raw)
    : widgetFrom(b) || wHtml("raw", { raw: b.raw, name: b.name }))).join("");
}

const blk = (name, html, attrs) => `<!-- wp:${name}${attrs ? ` ${JSON.stringify(attrs)}` : ""} -->\n${html}\n<!-- /wp:${name} -->`;
// The editor's words → WordPress block markup
function toBlocks(root) {
  const out = [];
  for (const n of root.childNodes) {
    if (n.nodeType === 3) { if (n.textContent.trim()) out.push(blk("paragraph", `<p>${esc(n.textContent.trim())}</p>`)); continue; }
    if (n.nodeType !== 1) continue;
    if (n.dataset.bk) { const w = widgetBlocks(n); if (w) out.push(w); continue; }
    const tag = n.tagName, on = n.classList.contains(HIDE);
    const ca = (a) => (on ? { ...(a || {}), className: HIDE } : a);
    const cl = (c) => { const v = [c, on ? HIDE : ""].filter(Boolean).join(" "); return v ? ` class="${v}"` : ""; };
    if (tag === "P" || tag === "DIV") {
      if (n.querySelector("img")) { n.querySelectorAll("img").forEach((img) => out.push(imageBlock(img, null, on))); continue; }
      if (!n.textContent.trim()) continue;
      out.push(blk("paragraph", `<p${cl("")}>${n.innerHTML}</p>`, ca(null)));
    } else if (/^H[1-6]$/.test(tag)) {
      if (!n.textContent.trim()) continue;
      const lv = Math.min(4, Math.max(2, Number(tag[1])));
      out.push(blk("heading", `<h${lv}${cl("wp-block-heading")}>${n.innerHTML}</h${lv}>`, ca(lv === 2 ? null : { level: lv })));
    } else if (tag === "UL" || tag === "OL") {
      const items = [...n.children].filter((li) => li.tagName === "LI" && li.textContent.trim())
        .map((li) => blk("list-item", `<li>${li.innerHTML}</li>`)).join("\n");
      if (!items) continue;
      const t = tag.toLowerCase();
      out.push(blk("list", `<${t}${cl("wp-block-list")}>${items}</${t}>`, ca(tag === "OL" ? { ordered: true } : null)));
    } else if (tag === "BLOCKQUOTE") {
      if (!n.textContent.trim()) continue;
      const ps = [...n.querySelectorAll("p")].filter((p) => p.textContent.trim());
      const inner = (ps.length ? ps.map((p) => p.innerHTML) : [n.innerHTML]).map((h) => blk("paragraph", `<p>${h}</p>`)).join("\n");
      out.push(blk("quote", `<blockquote${cl("wp-block-quote")}>${inner}</blockquote>`, ca(null)));
    } else if (tag === "FIGURE" || tag === "IMG") {
      const img = tag === "IMG" ? n : n.querySelector("img");
      if (img) out.push(imageBlock(img, tag === "FIGURE" ? n.querySelector("figcaption") : null, on));
    } else if (tag === "HR") {
      out.push(blk("separator", `<hr${cl("wp-block-separator has-alpha-channel-opacity")}/>`, ca(null)));
    } else if (n.textContent.trim()) {
      out.push(blk("paragraph", `<p${cl("")}>${n.innerHTML}</p>`, ca(null)));
    }
  }
  return out.join("\n\n");
}
// The widgets → WordPress's own blocks (columns, media-text, buttons, details); kept blocks exactly as they were
function widgetBlocks(n) {
  const t = n.dataset.bk, on = n.classList.contains(HIDE);
  const cls = on ? ` ${HIDE}` : "", ca = on ? { className: HIDE } : null;
  if (t === "raw") return RAW.get(n.dataset.raw) || "";
  if (t === "cols") {
    const cells = [...n.querySelectorAll(".bk-cols > .bk-cell")];
    if (!cells.some((c) => c.textContent.trim() || c.querySelector("img"))) return "";
    const cols = cells.map((c) => blk("column", `<div class="wp-block-column">${toBlocks(c)}</div>`)).join("\n");
    return blk("columns", `<div class="wp-block-columns${cls}">${cols}</div>`, ca);
  }
  if (t === "media") {
    const img = n.querySelector(".bk-img img"), inner = toBlocks(n.querySelector(".bk-media > .bk-cell"));
    if (!img) return inner;   // no image chosen yet: just the words
    const id = Number(img.dataset.id) || 0;
    return blk("media-text", `<div class="wp-block-media-text is-stacked-on-mobile${cls}"><figure class="wp-block-media-text__media"><img src="${
      esc(img.getAttribute("src"))}" alt="${esc(img.getAttribute("alt") || "")}" class="${id ? `wp-image-${id} ` : ""}size-full"/></figure><div class="wp-block-media-text__content">${
      inner}</div></div>`, { ...(id ? { mediaId: id } : {}), mediaType: "image", ...(ca || {}) });
  }
  if (t === "btn") {
    const label = n.querySelector(".bk-btn").textContent.replace(/\s+/g, " ").trim();
    const href = n.querySelector(".bk-url").dataset.url || "";
    if (!label) return "";
    return blk("buttons", `<div class="wp-block-buttons${cls}">${blk("button", `<div class="wp-block-button"><a class="wp-block-button__link wp-element-button"${
      href ? ` href="${esc(href)}"` : ""}>${esc(label)}</a></div>`)}</div>`, ca);
  }
  if (t === "faq") {
    const q = n.querySelector(".bk-q").textContent.replace(/\s+/g, " ").trim();
    if (!q) return "";
    return blk("details", `<details class="wp-block-details${cls}"><summary>${esc(q)}</summary>${toBlocks(n.querySelector(".bk-faq > .bk-cell"))}</details>`, ca);
  }
  return "";
}
function imageBlock(img, cap, on) {
  const id = Number(img.dataset.id) || 0;
  const attrs = { ...(id ? { id } : {}), sizeSlug: "large", linkDestination: "none", ...(on ? { className: HIDE } : {}) };
  const capHtml = cap && cap.textContent.trim() ? `<figcaption class="wp-element-caption">${cap.innerHTML}</figcaption>` : "";
  return blk("image", `<figure class="wp-block-image size-large${on ? ` ${HIDE}` : ""}"><img src="${esc(img.getAttribute("src"))}" alt="${esc(img.getAttribute("alt") || "")}"${
    id ? ` class="wp-image-${id}"` : ""}/>${capHtml}</figure>`, attrs);
}

/* ===================== The editor ===================== */
// opts: { id } an existing post · { draft } a new post from the Advisor · onSaved(item) after each save

export async function openPostEditor(opts = {}) {
  injectCss();
  const pub = can("seo.publish");
  const ov = document.createElement("div");
  ov.className = "ws-pe";
  ov.innerHTML = '<div class="ws-pe-bar"><button type="button" class="lh-btn is-quiet" data-a="close">← Back</button></div><div class="ws-pe-load">Opening…</div>';
  document.body.appendChild(ov);
  document.body.classList.add("ws-pe-open");
  const shut = () => { ov.remove(); document.body.classList.remove("ws-pe-open"); };
  ov.querySelector('[data-a="close"]').addEventListener("click", shut);

  let item = null;
  let cats = [], people = [], info = {}, site = [];
  try {
    [item, cats, people, info, site] = await Promise.all([
      opts.id ? api("get", { id: opts.id }).then((r) => r.item) : null, loadTerms(), loadStaff(), loadInfo(), loadSite()]);
  } catch (err) {
    ov.querySelector(".ws-pe-load").innerHTML = `<div class="state"><strong>Couldn't open the post</strong>${esc(errText(err))}</div>`;
    return;
  }
  if (!ov.isConnected) return;

  const dr = !item && opts.draft ? opts.draft : null;
  const kind = item ? (item.type === "page" ? "page" : "post") : opts.type === "page" ? "page" : "post";
  const isPage = kind === "page";
  const noun = isPage ? "page" : "post";
  const s0 = item ? (item.seo && (item.seo.aioseo || item.seo.yoast)) || {} : {};

  const st = {
    id: item ? item.id : 0, status: item ? item.status : "draft", date: item ? item.date : "",
    link: item ? item.link : "", path: item ? item.path : "", editUrl: item ? item.editUrl : "",
    featured: item ? item.featuredId || 0 : 0, featuredUrl: item ? item.featured || "" : "",
    cats: item ? (item.categories || []).map(Number) : [],
    sched: item ? item.status === "future" : false, when: item && item.status === "future" ? String(item.date || "").slice(0, 16).replace(" ", "T") : tomorrow9(),
    revOk: false, revBy: "", busy: false, parent: 0, design: null,
    menuOn: false, menus: null, menusBusy: false, menu: 0, menuParent: 0, menuItem: 0, fresh: false, lk: null,
  };
  const isLive = () => LIVE.includes(st.status);
  const lockReason = () => (item && item.elementor && !item.portalBlock ? `This ${noun} is built with Elementor, so its words are changed on the page itself.`
    : isLive() && !pub ? "It's live, so changing the words needs \"Website: publish and remove\". Everything on the right can still be changed." : "");
  // Clinicians first in the sign-off list
  const clin = people.filter((p) => p.ahpraNo || p.injector || /clinician|doctor|nurse/i.test(p.role || ""));
  const others = people.filter((p) => !clin.includes(p));

  ov.innerHTML = `
    <div class="ws-pe-bar">
      <button type="button" class="lh-btn is-quiet" data-a="close">← Back</button>
      <span data-p="status"></span><span class="ws-pe-saved" data-p="saved"></span>
      <span class="inv-spacer"></span>
      ${isPage || (item && item.elementor) ? `<button type="button" class="lh-btn is-quiet" data-a="design" title="Change it on the page itself: the words, photos, sections and what shows on phones">${
        item && item.elementor ? "✎ Edit on the page" : "Design"}</button>` : ""}
      <button type="button" class="lh-btn is-quiet" data-a="preview" title="See it as it will look, on a computer and a phone">Preview</button>
      <span class="ws-pe-acts" data-p="acts"></span>
    </div>
    <div class="ws-pe-grid">
      <main class="ws-pe-main bb-main">
        ${dr && dr.note ? `<div class="ws-pe-banner">${esc(dr.note)}</div>` : ""}
        <div class="ws-pe-banner" data-p="lock" hidden></div>
        <div class="bb-wrap" data-p="wrap">
          <div class="bb-pal" data-p="pal"></div>
          <div class="bb-cv">
            <div class="bb-pill" data-p="tools">
              <button type="button" data-cmd="undo" title="Undo" aria-label="Undo">${svg("undo")}</button>
              <button type="button" data-cmd="redo" title="Redo" aria-label="Redo">${svg("redo")}</button><i></i>
              <span data-p="dev">${[["desk", "Computer"], ["tab", "Tablet"], ["mob", "Phone"]].map(([k, l], n) =>
                `<button type="button"${n ? "" : ' class="on"'} data-bdev="${k}" title="${l} width" aria-label="${l} width">${svg(k)}</button>`).join("")}</span><i></i>
              <button type="button" data-p="outl" title="Show the outline of every block" aria-label="Show the outline of every block">${svg("outl")}</button>
            </div>
            <div class="bb-page" data-p="page">
              <input class="ws-pe-title" name="title" placeholder="${isPage ? "Page title" : "Post title"}" maxlength="200" value="${esc(item ? item.title : (dr && dr.title) || "")}" />
              <div class="bb-stage" data-p="stage">
                <div class="ws-pe-body" data-p="body" data-ph="Write, or drag a block in from the left"></div>
                <div class="bb-hl" data-p="hl" hidden><span></span></div>
                <div class="bb-sel" data-p="sel" hidden><span></span></div>
                <div class="bb-drop" data-p="drop" hidden></div>
                <div class="bb-hint" data-p="hint" hidden>Type / for a block</div>
                <div class="bb-gut" data-p="gut" hidden><button type="button" data-g="add" title="Add a block below" aria-label="Add a block below">${svg("plus", 16)}</button><span class="bb-grip" draggable="true" title="Drag to move" aria-label="Drag to move">${svg("grip", 16)}</span></div>
                <div class="bb-bar" data-p="bar" hidden></div>
                <div class="bb-fmt" data-p="fmt" hidden>${TOOLS.map(([k, l, t]) => (k === "|" ? "<i></i>"
                  : `<button type="button" data-cmd="${k}" title="${esc(t)}" aria-label="${esc(t)}">${k === "link" ? svg("link", 15) : l}</button>`)).join("")}</div>
                <div class="bb-slash" data-p="slash" role="listbox" aria-label="Blocks" hidden></div>
              </div>
            </div>
          </div>
        </div>
        <input type="file" accept="image/*" data-p="file" hidden />
      </main>
      <aside class="ws-pe-side">
        <section class="ws-pe-sec"><h4>Publish</h4><div data-p="pub"></div></section>
        ${isPage ? '<div data-p="pagebox"></div>' : ""}
        <section class="ws-pe-sec"><h4>Check before publishing <button type="button" class="lh-btn" data-a="assess">✨ Check with Claude</button></h4>
          <div data-p="score"></div><ul class="ws-pe-checks" data-p="checks"></ul><div data-p="proof"></div></section>
        <section class="ws-pe-sec"><h4>Google <button type="button" class="lh-btn" data-a="suggest">✨ Write suggestions</button></h4>
          <div class="ws-prev"><span class="ws-prev-url" data-p="purl"></span><span class="ws-prev-t" data-p="pt"></span><span class="ws-prev-d" data-p="pd"></span></div>
          <label class="lh-field"><span class="lh-label">SEO title <em data-c="t"></em></span>
            <input name="seoTitle" class="fe-input" maxlength="200" value="${esc(s0.title || (dr && dr.seoTitle) || "")}" /></label>
          <div class="ws-sug" data-sug="title"></div>
          <label class="lh-field"><span class="lh-label">Description <em data-c="d"></em></span>
            <textarea name="desc" class="fe-input" rows="3" maxlength="320">${esc(s0.description || (dr && dr.desc) || "")}</textarea></label>
          <div class="ws-sug" data-sug="desc"></div>
          <label class="lh-field"><span class="lh-label">Focus keyphrase</span>
            <input name="focus" class="fe-input" maxlength="120" value="${esc(s0.focus || (dr && dr.focus) || "")}" placeholder="e.g. melasma treatment perth" /></label>
          <div class="ws-sch" data-p="sch"></div>
        </section>
        <section class="ws-pe-sec"${isPage ? " hidden" : ""}><h4>Category and tags</h4>
          <div class="ws-pe-cats">${cats.map((x) => `<label class="fe-check"><input type="checkbox" name="cat" value="${x.id}"${
            st.cats.includes(Number(x.id)) ? " checked" : ""} /> ${esc(x.name)}</label>`).join("") || '<span class="muted">No categories found.</span>'}</div>
          <input name="tags" class="fe-input" placeholder="Tags, separated by commas" value="${esc(item && item.tags ? item.tags.join(", ") : "")}" />
        </section>
        <section class="ws-pe-sec"${isPage ? " hidden" : ""}><h4>Featured image</h4><div class="ws-pe-feat" data-p="feat"></div></section>
        <section class="ws-pe-sec"${isPage ? " hidden" : ""}><h4>Summary</h4>
          <textarea name="excerpt" class="fe-input" rows="3" maxlength="600" placeholder="A sentence or two shown on the blog page (optional)">${esc(item ? item.excerpt || "" : (dr && dr.excerpt) || "")}</textarea></section>
        <section class="ws-pe-sec"><h4>Address</h4>
          <div class="ws-slug"><span>/</span><input name="slug" class="fe-input" maxlength="190" value="${esc(item && !/\?/.test(item.path || "") ? item.slug : "")}"
            placeholder="made from the title when it's published" /><span>/</span></div>
          <p class="ws-pe-note" data-p="slugnote"></p></section>
      </aside>
    </div>`;

  const $ = (k) => ov.querySelector(`[data-p="${k}"]`);
  const F = (n) => ov.querySelector(`[name="${n}"]`);
  const body = $("body");
  body.innerHTML = toEditor(item ? item.contentView || item.content || "" : dr ? dr.html || textToHtml(dr.text) : "");
  tidy();
  let locked = false;
  st.onPage = !!(item && item.elementor && !item.portalBlock);   // Elementor: the page itself shows here, not the Write canvas
  const applyLock = () => {
    const why = lockReason();
    locked = !!why;
    body.contentEditable = locked ? "false" : "true";
    body.querySelectorAll("[data-bk] [contenteditable]").forEach((x) => { x.contentEditable = locked ? "false" : "true"; });
    $("tools").hidden = locked;
    $("pal").hidden = locked;
    $("wrap").classList.toggle("is-locked", locked);
    if (locked) ["bar", "hl", "sel", "gut", "fmt", "slash", "hint"].forEach((k) => { $(k).hidden = true; });
    $("lock").hidden = !locked;
    const onPage = !!(item && item.elementor && !item.portalBlock);
    const pend = onPage && item.pending;
    $("lock").innerHTML = locked ? `${esc(why)}${onPage
      ? ` <button type="button" class="lh-btn is-primary" data-a="design">${pend ? "Continue the changes" : "✎ Edit on the page"}</button>${
        pend ? ` <span class="ws-pe-saved">Changes waiting to publish${pend.by ? `, started by ${esc(pend.by)}` : ""}</span>` : ""}${
        st.vundo ? ' <button type="button" class="lh-btn is-quiet" data-a="vundo">↶ Undo the last publish</button>' : ""}`
      : st.editUrl ? ` <a href="${esc(st.editUrl)}" target="_blank" rel="noopener">Edit in WordPress ↗</a>` : ""}` : "";
    $("wrap").style.display = st.onPage ? "none" : "";   // Elementor: the page itself shows instead
    if (st.onPage) $("lock").hidden = true;
  };
  applyLock();
  document.execCommand("defaultParagraphSeparator", false, "p");

  /* ----- what's on screen now, and what was last saved ----- */
  const val = () => ({
    title: F("title").value.replace(/\s+/g, " ").trim(),
    seoTitle: F("seoTitle").value.replace(/\s+/g, " ").trim(),
    desc: F("desc").value.replace(/\s+/g, " ").trim(),
    focus: F("focus").value.replace(/\s+/g, " ").trim(),
    excerpt: F("excerpt").value.replace(/\s+/g, " ").trim(),
  });
  const snap = () => {
    const v = val();
    return {
      ...v, content: locked ? null : toBlocks(body),
      cats: [...ov.querySelectorAll('[name="cat"]:checked')].map((x) => Number(x.value)).sort((a, b) => a - b).join(","),
      tags: F("tags").value.split(",").map((t) => t.trim()).filter(Boolean).join(","),
      featured: st.featured, slug: slugify(F("slug").value),
    };
  };
  // A new post from the Advisor counts as changed until it's saved
  let base = dr ? { ...snap(), title: "", content: "" } : snap();
  const dirty = () => JSON.stringify(snap()) !== JSON.stringify(base);

  function fieldsToSave(cur) {
    const f = {}, seo = {};
    if (cur.title !== base.title) f.title = cur.title || `Untitled ${noun}`;
    if (!locked && cur.content !== base.content) f.content = cur.content;
    if (cur.excerpt !== base.excerpt) f.excerpt = cur.excerpt;
    if (cur.seoTitle !== base.seoTitle) seo.title = cur.seoTitle;
    if (cur.desc !== base.desc) seo.description = cur.desc;
    if (cur.focus !== base.focus) seo.focus = cur.focus;
    if (Object.keys(seo).length) f.seo = seo;
    if (cur.cats !== base.cats) f.categories = cur.cats ? cur.cats.split(",").map(Number) : [];
    if (cur.tags !== base.tags) f.tags = cur.tags ? cur.tags.split(",") : [];
    if (cur.featured !== base.featured) f.featured = cur.featured;
    if (cur.slug && cur.slug !== base.slug) f.slug = cur.slug;
    return f;
  }

  /* ----- saving ----- */
  async function save(extra = {}, msg = "Saved") {
    if (st.busy) return false;
    const cur = snap();
    const f = { ...fieldsToSave(cur), ...extra };
    if (extra.reviewedBy && adToSend()) f.adOk = adToSend();
    st.busy = true;
    drawTop("Saving…");
    try {
      if (!st.id) {   // the first save makes the draft in WordPress (a page: where it sits, and the design it copies)
        const D = isPage ? st.design : null;
        if (D && (!D.from || D.busy)) { showToast("Choose the page to copy the design from, or choose the standard layout."); return false; }
        const keep = D ? [...D.keep].sort((a, b) => a - b) : [];
        const r = await api("create", { fields: { type: kind, parent: isPage ? st.parent : 0, title: cur.title || `Untitled ${noun}`,
          content: cur.content || "", excerpt: cur.excerpt, seo: { title: cur.seoTitle, description: cur.desc, focus: cur.focus },
          layout: D ? { from: D.from, keep, at: keep.filter((i) => i <= D.after).length, heading: D.heading } : null } });
        item = r.item;
        st.id = item.id;
        base = { ...base, title: cur.title, content: cur.content, excerpt: cur.excerpt, seoTitle: cur.seoTitle, desc: cur.desc, focus: cur.focus };
        ["title", "content", "excerpt", "seo"].forEach((k) => { delete f[k]; });
        afterSave(item, cur, true);
      }
      const keys = Object.keys(f).filter((k) => !["reviewedBy", "adOk"].includes(k));
      if (keys.length) {
        const r = await api("save", { id: st.id, fields: f });
        if (r.item) item = r.item;
        if (f.adOk) adSent();
        if (r.redirect && !r.redirect.ok) showToast(`Saved, but the redirect wasn't made: ${r.redirect.why}`);
      }
      afterSave(item, cur);
      showToast(msg);
      return true;
    } catch (ex) {
      showToast(errText(ex));
      return false;
    } finally {
      st.busy = false;
      drawTop();
    }
  }
  function afterSave(it, cur, partly) {
    st.status = it.status; st.date = it.date; st.link = it.link; st.path = it.path; st.editUrl = it.editUrl;
    st.featured = it.featuredId || 0; st.featuredUrl = it.featured || st.featuredUrl;
    if (it.slug && !/\?/.test(it.path || "")) F("slug").value = it.slug;
    if (!partly) {
      base = { ...snap(), content: cur.content };
      st.savedAt = new Date();
      st.revOk = false;   // a new sign-off for the next change
    }
    applyLock();
    drawPub(); drawFeat(); drawPreview(); drawChecks(); drawPage();
    if (opts.onSaved) opts.onSaved(it);
  }

  /* ----- the top bar and Publish ----- */
  function drawTop(busyText) {
    $("status").innerHTML = `<span class="ws-pill is-${esc(st.status)}">${esc(STATUS[st.status] || st.status)}</span>${
      st.status === "future" && st.date ? ` <span class="ws-pe-saved">for ${esc(niceWhen(st.date))}</span>` : ""}`;
    $("saved").textContent = busyText || (dirty() ? "Not saved" : st.savedAt
      ? `Saved ${st.savedAt.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}` : "");
    const b = st.busy ? " disabled" : "";
    $("acts").innerHTML = isLive()
      ? `<button type="button" class="lh-btn is-primary" data-a="update"${b}>Update</button>`
      : `<button type="button" class="lh-btn" data-a="draft"${b}>Save draft</button>${pub
        ? `<button type="button" class="lh-btn is-primary" data-a="publish"${b}>${st.sched ? "Schedule…" : "Publish…"}</button>`
        : st.status !== "pending" ? `<button type="button" class="lh-btn is-primary" data-a="review"${b}>Ready for review</button>` : ""}`;
  }

  function drawPub() {
    const box = $("pub");
    const opt = (p) => `<option value="${esc(p.name)}"${p.name === st.revBy ? " selected" : ""}>${esc(p.name)}</option>`;
    const sign = `<label class="fe-check"><input type="checkbox" data-in="revOk"${st.revOk ? " checked" : ""} /> A clinician has checked the medical content</label>
      <select class="fe-input" data-in="revBy" aria-label="Who checked it"><option value="">Who checked it?</option>
        ${clin.length ? `<optgroup label="Clinicians">${clin.map(opt).join("")}</optgroup><optgroup label="Others">${others.map(opt).join("")}</optgroup>` : people.map(opt).join("")}</select>`;
    const next = st.status === "publish" && st.id
      ? `<details class="np-nexts"${st.fresh ? " open" : ""}><summary>${st.fresh ? "Published. Next, while it's fresh" : "Help it get found"}</summary>${nextHtml()}</details>` : "";
    if (isPage && pub && st.status === "publish" && !st.menus) needMenus();
    if (!pub) {
      box.innerHTML = `${next}<p class="ws-pe-note">${isLive() ? "It's live. Changes to the words need \"Website: publish and remove\"; titles, Google details, category and images can still be changed."
        : st.status === "pending" ? "Marked ready for review. An Admin can publish it from here." : "Save it as a draft while you work. When it's ready, press Ready for review and an Admin publishes it."}</p>${binBtn()}`;
      return;
    }
    box.innerHTML = isLive() ? `${next}
        ${st.status === "future" ? `<p class="ws-pe-note">Scheduled for <strong>${esc(niceWhen(st.date))}</strong>.</p>
          <label class="lh-field"><span class="lh-label">Change the time</span><input type="datetime-local" class="fe-input" data-in="when" value="${esc(st.when)}" min="${nowInput()}" /></label>
          <button type="button" class="lh-btn" data-a="resched">Save the new time</button>` : '<p class="ws-pe-note">It\'s live on the website.</p>'}
        <div class="ws-pe-sign">${sign}<p class="ws-pe-note">Needed when you change the words.</p></div>
        <button type="button" class="lh-btn is-quiet ws-pe-unpub" data-a="unpublish">Unpublish (back to a draft)</button>`
      : `
        <div class="ws-pe-row"><label class="fe-check"><input type="radio" name="when" value="now"${st.sched ? "" : " checked"} /> Publish now</label>
          <label class="fe-check"><input type="radio" name="when" value="later"${st.sched ? " checked" : ""} /> Schedule</label></div>
        ${st.sched ? `<input type="datetime-local" class="fe-input" data-in="when" value="${esc(st.when)}" min="${nowInput()}" />` : ""}
        ${isPage ? `<div class="np-menu">${menuHtml(true)}</div>` : ""}
        <div class="ws-pe-sign">${sign}</div>
        <p class="ws-pe-note">Times are Perth time.</p>${binBtn()}`;
  }
  const binBtn = () => (st.id && !isLive() ? '<button type="button" class="lh-btn is-quiet ws-pe-unpub" data-a="trash">Move to the bin</button>' : "");

  /* ----- After publishing: the website menu, links from related pages, Search Console ----- */
  function menuHtml(toggle) {
    const head = toggle ? `<label class="fe-check"><input type="checkbox" data-in="menuOn"${st.menuOn ? " checked" : ""} /> Add it to the website menu</label>` : "";
    if (toggle && !st.menuOn) return head;
    const M = st.menus;
    if (!M) return `${head}<p class="ws-pe-note">Reading the menus…</p>`;
    if (!M.length) return `${head}<p class="ws-pe-note">No menus found on the website.</p>`;
    const m = M.find((x) => x.id === st.menu) || M[0];
    const items = m.items || [];
    const top = items.filter((x) => !x.parent);
    const kids = (pid) => items.filter((x) => x.parent === pid);
    return `${head}<select class="fe-input" data-in="menu" aria-label="Which menu">${M.map((x) => `<option value="${x.id}"${x.id === m.id ? " selected" : ""}>${esc(x.name)}${
        (x.locations || []).length ? ` (${esc(x.locations.join(", "))})` : " (not shown on the website)"}</option>`).join("")}</select>
      <select class="fe-input" data-in="menuParent" aria-label="Where in the menu"><option value="0">At the top level</option>${top.map((x) =>
        `<option value="${x.id}"${x.id === st.menuParent ? " selected" : ""}>Under “${esc(x.title)}”</option>${kids(x.id).map((c) =>
          `<option value="${c.id}"${c.id === st.menuParent ? " selected" : ""}>Under “${esc(x.title)} › ${esc(c.title)}”</option>`).join("")}`).join("")}</select>`;
  }
  async function needMenus() {
    if (st.menus || st.menusBusy) return;
    st.menusBusy = true;
    try {
      st.menus = await loadMenus();
      const pick = st.menus.find((m) => (m.locations || []).some((l) => /primary|main|header|menu-1/i.test(l)))
        || st.menus.find((m) => (m.locations || []).length) || st.menus[0];
      if (!st.menu && pick) st.menu = pick.id;
      if (st.id) {
        for (const m of st.menus) {
          const hit = (m.items || []).find((x) => x.object === st.id);
          if (hit) { st.menuItem = hit.id; break; }
        }
      }
    } catch (ex) { st.menus = []; showToast(errText(ex)); }
    finally { st.menusBusy = false; drawPub(); }
  }
  // A change in the Publish box (menu choices, which links to add). true when it was one of these.
  function pubChange(t) {
    const k = t.dataset.in;
    if (k === "menuOn") { st.menuOn = t.checked; drawPub(); if (st.menuOn) needMenus(); return true; }
    if (k === "menu") { st.menu = Number(t.value) || 0; st.menuParent = 0; drawPub(); return true; }
    if (k === "menuParent") { st.menuParent = Number(t.value) || 0; return true; }
    if (t.dataset.lk !== undefined && st.lk && st.lk.pick) {
      const i = Number(t.dataset.lk);
      if (t.checked) st.lk.pick.add(i); else st.lk.pick.delete(i);
      drawPub();
      return true;
    }
    return false;
  }
  function nextHtml() {
    const L = st.lk || {};
    const row = (head, small, act = "") => `<div class="np-next"><div><b>${head}</b>${small ? `<small>${small}</small>` : ""}</div>${act}</div>`;
    const parts = [];
    if (can("seo.fix")) {
      let h = row("Link to it from related pages", "Links from pages Google already shows help it get found sooner.",
        L.rec ? "" : `<button type="button" class="lh-btn" data-a="linkfind"${L.busy ? " disabled" : ""}>${L.busy === "find" ? "Finding…" : L.items ? "Look again" : "Find places"}</button>`);
      if (L.rec) {
        let res = [];
        try { res = JSON.parse(L.rec.results || "[]"); } catch { res = []; }
        h += `<ul class="np-lres">${res.map((r) => `<li class="${r.ok ? "is-ok" : "is-bad"}">${r.ok ? "✓" : "⚠"} ${esc(r.title || r.from)}: “${esc(r.anchor)}”${
          r.ok ? "" : ` (${esc(r.why || "")})`}</li>`).join("")}</ul>
          <button type="button" class="lh-btn is-quiet" data-a="linkundo"${L.busy ? " disabled" : ""}>${L.busy === "undo" ? "Taking them out…" : "↶ Undo the links"}</button>`;
      } else if (L.items) {
        h += L.items.length ? `<div class="np-lks">${L.items.map((x, i) => `<label class="np-lk"><input type="checkbox" data-lk="${i}"${L.pick.has(i) ? " checked" : ""} />
            <span><b>${esc(x.fromTitle || x.from)}</b><small>${esc(x.ctx).replace(esc(x.anchor), `<mark>${esc(x.anchor)}</mark>`)}</small></span></label>`).join("")}</div>
          <button type="button" class="lh-btn is-primary" data-a="linkapply"${L.busy || !L.pick.size ? " disabled" : ""}>${
            L.busy === "apply" ? "Adding…" : `Add ${L.pick.size} link${L.pick.size === 1 ? "" : "s"}`}</button>`
          : `<p class="ws-pe-note">${esc(L.note || "No natural places found on related pages yet. Try again once it has been in Google for a week or two.")}</p>`;
      }
      parts.push(h);
    }
    const gsc = info && info.site && st.link
      ? `https://search.google.com/search-console/inspect?resource_id=${encodeURIComponent(info.site)}&id=${encodeURIComponent(st.link)}` : "";
    if (gsc) parts.push(row("Ask Google to read it", "In Search Console, press Request indexing. New pages can otherwise take days or weeks to show.",
      `<a class="lh-btn" href="${esc(gsc)}" target="_blank" rel="noopener">Open ↗</a>`));
    if (isPage && pub) {
      parts.push(st.menuItem
        ? row("In the website menu", "", `<button type="button" class="lh-btn is-quiet" data-a="menurm">Take it out</button>`)
        : `${row("Add it to the website menu", "")}<div class="np-menu">${menuHtml(false)}<button type="button" class="lh-btn" data-a="menuadd"${
          st.menus && st.menus.length ? "" : " disabled"}>Add to the menu</button></div>`);
    }
    parts.push(row("Share it", esc(st.link), `<button type="button" class="lh-btn" data-a="copylink">Copy the address</button>`));
    return parts.join("");
  }
  const linkId = () => `l_n${st.id}`;   // the record that keeps the links, so they can be undone
  async function linkFind() {
    st.lk = { ...(st.lk || {}), busy: "find" };
    drawPub();
    try {
      const r = await api("linkInFind", { path: st.path, focus: val().focus, title: val().title });
      const items = r.links || [];
      st.lk = { items, pick: new Set(items.map((_, i) => i)), note: r.note || "" };
    } catch (ex) { st.lk = null; showToast(errText(ex)); }
    drawPub();
  }
  async function linkApply() {
    const L = st.lk;
    const links = L.items.filter((_, i) => L.pick.has(i)).map((x) => ({ from: x.from, anchor: x.anchor }));
    if (!links.length) return;
    if (!confirm(`Add a link to this ${noun} on ${links.length} page${links.length === 1 ? "" : "s"}? They change on the website straight away, and you can undo them here.`)) return;
    L.busy = "apply";
    drawPub();
    try { const r = await api("linkApply", { issueId: linkId(), path: st.path, links }); st.lk = { rec: r.rec }; showToast("Links added"); }
    catch (ex) { L.busy = ""; showToast(errText(ex)); }
    drawPub();
  }
  async function linkUndo() {
    const L = st.lk;
    L.busy = "undo";
    drawPub();
    try {
      const r = await api("termUndo", { issueId: linkId() });
      st.lk = r.left ? { rec: r.rec } : null;
      showToast(r.left ? "Some links couldn't be taken out: those pages were edited since" : "Links taken out");
    } catch (ex) { L.busy = ""; showToast(errText(ex)); }
    drawPub();
  }
  async function menuAdd(afterPub) {
    if (!st.menu) { showToast("Choose a menu."); return false; }
    try {
      const r = await api("menuAdd", { id: st.id, menu: st.menu, parent: st.menuParent || 0 });
      st.menuItem = r.itemId || 0;
      menusP = null;
      showToast(r.already ? "It's already in that menu" : "Added to the menu");
      return true;
    } catch (ex) {
      showToast(afterPub ? `Published, but it wasn't added to the menu: ${errText(ex)}` : errText(ex));
      return false;
    } finally { drawPub(); }
  }
  async function menuRemove() {
    if (!confirm(`Take this ${noun} out of the website menu? It stays published.`)) return;
    try { await api("menuAdd", { id: st.id, remove: st.menuItem }); st.menuItem = 0; menusP = null; showToast("Taken out of the menu"); }
    catch (ex) { showToast(errText(ex)); }
    drawPub();
  }
  async function afterPublish() {
    st.fresh = true;
    if (isPage && st.menuOn && st.menu && !st.menuItem) await menuAdd(true);
    drawPub();
    $("pub").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function drawFeat() {
    $("feat").innerHTML = st.featured && st.featuredUrl
      ? `<img src="${esc(st.featuredUrl)}" alt="" /><div class="ws-pe-row"><button type="button" class="lh-btn" data-a="feat">Replace</button>
          <button type="button" class="lh-btn is-quiet" data-a="nofeat">Remove</button></div>`
      : `<button type="button" class="lh-btn" data-a="feat">Add a featured image</button>
         <p class="ws-pe-note">Shown at the top of the post, on the blog page and when it's shared.</p>`;
  }

  /* ----- Google preview ----- */
  const effTitle = () => { const v = val(); return v.seoTitle || `${v.title || "Untitled post"} - ${SITE}`; };
  function drawPreview() {
    const v = val();
    const slug = slugify(F("slug").value) || slugify(v.title) || `your-${noun}`;
    const t = effTitle();
    $("purl").textContent = ["dermedica.com.au", ...(isPage && !st.id ? parentPath().split("/").filter(Boolean) : []), slug].join(" › ");
    $("pt").textContent = cut(t, 60);
    $("pd").textContent = v.desc ? cut(v.desc, 160) : "No description: Google picks some text from the post.";
    $("pd").classList.toggle("is-none", !v.desc);
    F("seoTitle").placeholder = `${v.title || "Untitled post"} - ${SITE}`;
    const ct = ov.querySelector('[data-c="t"]'), cd = ov.querySelector('[data-c="d"]');
    ct.textContent = `${t.length} characters`; ct.className = countClass(t.length, LIM.title);
    cd.textContent = v.desc ? `${v.desc.length} characters` : ""; cd.className = v.desc ? countClass(v.desc.length, LIM.desc) : "ws-count";
    const live = st.status === "publish";
    const slugOpen = !live || (pub && info && info.redirection);
    F("slug").disabled = !slugOpen;
    $("slugnote").textContent = !live ? "You can change it until it's published."
      : !pub ? 'Changing a live address needs "Website: publish and remove".'
      : !(info && info.redirection) ? "Turn on a redirect plugin before changing a live address, so the old one doesn't break."
      : "Changing it sends people from the old address to the new one.";
  }

  /* ----- the check before publishing (Claude, through Apps Script: wpAssess_) ----- */
  let chk = null;      // { issues: [{ id, group, sev, title, why, apply, done }], passed, note, searches }
  let chkSig = "";     // the draft as it was when checked
  let chkBusy = false;
  const SEVW = { bad: 8, warn: 4, tip: 2 };
  const GROUPS = ["Advertising rules", "Spelling and grammar", "Search", "Links", "Content", "Images"];
  const draftNow = () => {
    const v = val();
    return { id: st.id, type: kind, title: v.title, html: locked ? String((item && item.content) || "") : toBlocks(body),
      seoTitle: v.seoTitle, desc: v.desc, focus: v.focus, slug: slugify(F("slug").value),
      page: !!(st.onPage || st.dv), rev: st.pageRev || 0 };   // page: read the page itself · rev: changes made on the page since
  };
  const sigOf = () => JSON.stringify(draftNow());
  const openIssues = () => (chk ? chk.issues.filter((i) => !i.done) : []);
  const mustFix = () => openIssues().filter((i) => i.group === "Advertising rules" && i.sev === "bad");
    // An advertising warning can only be left with a clinician's name and a reason. Both go in the Change log.
  const adOk = [];   // { title, by, why, sent }
  const adToSend = () => {
    const l = adOk.filter((a) => !a.sent).map(({ title, by, why }) => ({ title, by, why }));
    return l.length ? l : undefined;
  };
  const adSent = () => adOk.forEach((a) => { a.sent = true; });
  function askAllow(x) {
    return new Promise((resolve) => {
      let out = null;
      const dlg = document.createElement("dialog");
      dlg.className = "lh-dialog";
      dlg.innerHTML = `<form class="lh-form">
        <div class="lh-dialog-head"><h3>Allow this wording?</h3></div>
        <p>${esc(x.title)}</p>
        <label class="lh-field"><span class="lh-label">Which clinician approved it?</span>
          <select name="by" class="fe-input"><option value="">Choose a clinician</option>${(clin.length ? clin : people).map((p) =>
            `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join("")}</select></label>
        <label class="lh-field"><span class="lh-label">Why is it fine?</span>
          <textarea name="why" class="fe-input" rows="3" maxlength="300"></textarea></label>
        <p class="ws-pe-note">This goes in the Change log when it's published.</p>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-x>Cancel</button>
          <button type="submit" class="lh-btn is-primary">Allow it</button></div></form>`;
      const fm = dlg.querySelector("form"), er = dlg.querySelector(".lh-error");
      dlg.querySelector("[data-x]").addEventListener("click", () => dlg.close());
      fm.addEventListener("submit", (e) => {
        e.preventDefault();
        const by = fm.elements.by.value, why = fm.elements.why.value.replace(/\s+/g, " ").trim();
        if (!by || why.length < 5) {
          er.textContent = !by ? "Choose the clinician who approved it." : "Add a short reason.";
          er.hidden = false;
          return;
        }
        out = { title: x.title, by, why };
        dlg.close();
      });
      dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
      document.body.appendChild(dlg);
      dlg.showModal();
    });
  }
  const applyLabel = (a) => ({ replace: "Fix", field: "Use it", link: "Add link", insert: "Add it", alt: "Add description" }[a.kind] || "Apply");
  const schHtml = (list) => ((list || []).length ? `<p class="ws-sug-h">Searches people use for this: click one for the focus keyphrase</p>
    <div class="ws-sch-list">${list.map((q) => `<button type="button" class="ws-chip" data-kp="${esc(q.q)}">${esc(q.q)}<em>${q.impressions}</em></button>`).join("")}</div>` : "");

  // Quick checks that don't need Claude
  function localChecks() {
    const v = val(), out = [];
    const add = (tone, msg) => out.push({ tone, msg });
    if (!v.title) add("bad", `Add a ${noun} title`);
    const words = st.onPage ? st.pageWords : (body.innerText.match(/\S+/g) || []).length;   // on the page: counted by the check
    if (words != null) add(words >= 20 ? "ok" : "warn", `${words.toLocaleString()} words`);
    if (!isPage) {
      add(st.featured ? "ok" : "warn", st.featured ? "Has a featured image" : "Add a featured image");
      const real = [...ov.querySelectorAll('[name="cat"]:checked')].filter((x) => !/^uncategori[sz]ed$/i.test(x.parentElement.textContent.trim()));
      add(real.length ? "ok" : "warn", real.length ? "Has a category" : "Choose a category");
    }
    return out;
  }

  function drawChecks() {
    $("checks").innerHTML = localChecks().map((c) => `<li class="is-${c.tone}">${esc(c.msg)}</li>`).join("");
    const box = $("proof"), top = $("score");
    if (chkBusy) {
      top.innerHTML = "";
      box.innerHTML = `<div class="np-wait"><span class="np-spin"></span>Claude is reading it: spelling, the advertising rules, how it shows in Google, links and what's missing. About 30 seconds.</div>`;
      return;
    }
    if (!chk) {
      top.innerHTML = "";
      box.innerHTML = '<p class="ws-pe-note">Not checked yet. Check it once you have a first draft, and again as often as you like.</p>';
      return;
    }
    const o = openIssues();
    const sc = Math.max(0, 100 - o.reduce((a, i) => a + (SEVW[i.sev] || 0), 0));
    const bad = o.filter((i) => i.sev === "bad").length;
    const tone = sc >= 85 && !bad ? "good" : sc >= 60 ? "ok" : "bad";
    const C = 2 * Math.PI * 21;
    const nApply = o.filter((i) => i.apply).length;
    top.innerHTML = `<div class="np-score"><svg viewBox="0 0 52 52" class="np-ring is-${tone}" role="img" aria-label="Score ${sc} out of 100">
        <circle cx="26" cy="26" r="21" class="bg"/><circle cx="26" cy="26" r="21" class="fg" stroke-dasharray="${((sc / 100) * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 26 26)"/>
        <text x="26" y="31" text-anchor="middle">${sc}</text></svg>
      <div><strong>${!o.length ? "All done" : bad ? `${bad} to fix before publishing` : sc >= 85 ? "Ready to publish" : "Nearly there"}</strong>
        <small>${o.length ? `${o.length} suggestion${o.length === 1 ? "" : "s"}` : "Nothing left to do"}${chkSig !== sigOf() ? " · changed since the check" : ""}</small></div></div>
      ${chk.note ? `<p class="ws-pe-note">${esc(chk.note)}</p>` : ""}
      ${nApply > 1 ? `<button type="button" class="lh-btn np-all" data-a="applyall">Apply all ${nApply} suggestions</button>` : ""}`;
    box.innerHTML = GROUPS.map((g) => {
      const L = chk.issues.filter((i) => i.group === g);
      if (!L.length) return "";
      const n = L.filter((i) => !i.done).length;
      return `<div class="np-grp"><div class="np-gh"><span>${esc(g)}</span><em class="${n ? "" : "is-done"}">${n ? `${n} to do` : "Done"}</em></div>${L.map((i) => `
        <div class="np-is is-${esc(i.sev)}${i.done ? " is-done" : ""}"><i></i><div>${st.onPage && locOf(i)
          ? `<button type="button" class="np-loc" data-loc="${esc(i.id)}" title="Show it on the page"><b>${esc(i.title)}</b></button>`
          : `<b>${esc(i.title)}</b>`}${i.why ? `<small>${esc(i.why)}</small>` : ""}</div>
          ${i.done ? `<span class="np-ok">${i.done === "applied" ? "✓ Applied" : i.allow ? "Allowed by " + esc(i.allow.by) : "Left as it is"}</span>`
            : `<span class="np-acts">${i.apply ? `<button type="button" class="lh-btn" data-ap="${esc(i.id)}">${esc(applyLabel(i.apply))}</button>` : ""}
              <button type="button" class="lh-btn is-quiet" data-skip="${esc(i.id)}" title="Leave it as it is" aria-label="Leave it as it is">✕</button></span>`}</div>`).join("")}</div>`;
    }).join("") + (chk.passed.length ? `<details class="np-pass"><summary>${chk.passed.length} checks passed</summary><p>${chk.passed.map(esc).join(" · ")}</p></details>` : "");
  }

  async function runAssess() {
    if (chkBusy) return false;
    if (!st.onPage && (body.innerText.match(/\S+/g) || []).length < 20) { showToast("Write a few sentences first, then check it."); return false; }
    const d = draftNow();
    const btn = ov.querySelector('[data-a="assess"]');
    chkBusy = true;
    if (btn) btn.disabled = true;
    drawChecks();
    try {
      const r = await api("assess", { draft: d });
      chk = { note: r.note || "", passed: r.passed || [], issues: (r.issues || []).map((i) => { const a = adOk.find((y) => y.title === i.title); return { ...i, done: a ? "skipped" : "", allow: a }; }) };
      chkSig = JSON.stringify(d);
      if (r.words != null) st.pageWords = r.words;
      if ((r.searches || []).length) $("sch").innerHTML = schHtml(r.searches);
      return true;
    } catch (ex) { showToast(errText(ex)); return false; }
    finally {
      chkBusy = false;
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = "✨ Check again"; }
      drawChecks();
    }
  }

  // Swaps the quoted words for the fix: in the words first (unless they're locked), then the title, Google details and summary
  function applyFix(x, fieldsOnly) {
    if (!fieldsOnly) {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        if (n.parentElement.closest(".is-raw")) continue;   // kept blocks: only their view, not what's saved
        const i = n.data.indexOf(x.quote);
        if (i >= 0) { n.data = n.data.slice(0, i) + x.fix + n.data.slice(i + x.quote.length); return true; }
      }
    }
    for (const name of ["title", "seoTitle", "desc", "excerpt"]) {
      const el = F(name);
      if (el && el.value.includes(x.quote)) { el.value = el.value.replace(x.quote, x.fix); return true; }
    }
    return false;
  }

  // Turns words already in the text into a link (not in a heading or another link)
  function wrapLink(find, href) {
    const low = String(find).toLowerCase();
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (n.parentElement.closest("a,h1,h2,h3,h4,.is-raw")) continue;
      const i = n.data.toLowerCase().indexOf(low);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + find.length);
      const a = document.createElement("a");
      a.setAttribute("href", href);
      r.surroundContents(a);
      return true;
    }
    return false;
  }

  // One suggestion into the draft. false when its words aren't there any more.
  function applyOne(i) {
    const a = i.apply;
    if (!a) return false;
    if (a.kind === "field") {
      const el = F(a.field);
      if (!el || el.disabled) return false;
      el.value = a.value;
      return true;
    }
    if (a.kind === "replace") return applyFix({ quote: a.find, fix: a.text }, locked);
    if (locked) return false;
    if (a.kind === "link") return wrapLink(a.find, a.href);
    if (a.kind === "alt") {
      const img = [...body.querySelectorAll("img")].find((x) => x.getAttribute("src") === a.src);
      if (img) img.setAttribute("alt", a.alt);
      return !!img;
    }
    if (a.kind === "insert") {
      const tpl = document.createElement("div");
      tpl.innerHTML = cleanHtml(a.html);
      const nodes = [...tpl.children];
      body.append(...nodes);
      nodes.forEach((x) => x.classList.add("np-new"));
      setTimeout(() => nodes.forEach((x) => x.classList.remove("np-new")), 2500);
      return true;
    }
    return false;
  }

  async function applyAll() {
    const list = openIssues().filter((i) => i.apply);
    let ok = 0, miss = 0;
    for (const i of list) {   // one at a time: on the page, each change saves before the next
      const done = st.onPage && i.apply.kind !== "field" ? await applyOnPage(i, null, true) : applyOne(i);
      if (done) { i.done = "applied"; ok++; } else miss++;
    }
    chkSig = sigOf();
    changed(); drawChecks();
    showToast(`${ok} applied${miss ? ` · ${miss} couldn't be: change ${miss === 1 ? "it" : "them"} by hand` : ""}`);
  }

  /* ----- On an Elementor page: the check's suggestions are found and made on the page itself ----- */
  const PAGE_WHY = {
    not_found: "Couldn't find those words on the page any more. They may have changed: press Check again.",
    locked: "Those words are in a part of the page that can't be changed here (a shared template or a special widget). Change them in Elementor.",
    split: "Part of those words is bold or a link, so they couldn't be changed automatically. Click the issue to find them, then change them on the page.",
    no_links: "Those words are in a heading or a button, which can't hold a link. Add the link in a text block instead.",
    already_link: "Those words are already a link.",
    loading: "The page is still loading. Try again in a moment.",
  };
  // The words an issue is about: what its fix changes, or the first “quoted” words in its title
  const locOf = (x) => (x.apply && x.apply.find) || (/“([^”]{2,200})”/.exec(x.title || "") || [])[1] || "";
  async function locate(x) {
    const text = locOf(x);
    if (!text || !st.dv || !st.dv.cmd) return;
    if (st.dv.show) st.dv.show();
    const r = await st.dv.cmd({ type: "find", text });
    if (!r.ok) showToast(PAGE_WHY[r.why] || "Couldn't find that on the page.");
  }
  // Makes the suggestion on the page, saved the same way as typing it there. true when it worked.
  async function applyOnPage(x, btn, quiet) {
    const a = x.apply, dv = st.dv;
    // Wording in the title or Google details is changed there, as before
    if (a.kind === "replace" && applyFix({ quote: a.find, fix: a.text }, true)) {
      x.done = "applied"; changed(); drawChecks(); return true;
    }
    if (!dv || !dv.cmd) { if (!quiet) showToast(PAGE_WHY.loading); return false; }
    if (dv.show && !quiet) dv.show();
    if (btn) { btn.disabled = true; btn.textContent = "Applying…"; }
    const r = a.kind === "insert" ? { ok: await dv.queue([{ op: "insert", value: a.html, at: -1 }], true) }
      : await dv.cmd(a.kind === "link" ? { type: "link", find: a.find, href: a.href } : { type: "replace", find: a.find, text: a.text });
    if (r.ok) {
      x.done = "applied";
      drawChecks();
      if (!quiet) showToast(`Changed on the page.${isLive() ? " Publish the changes when you're ready." : ""}`);
      return true;
    }
    if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = applyLabel(a); }
    if (!quiet) showToast(PAGE_WHY[r.why] || "That couldn't be changed here. Change it on the page.");
    return false;
  }
  /* ----- suggestions (the same as Fix it) ----- */
  async function suggest(btn) {
    if (!st.id || (dirty() && !isLive())) {   // suggestions read the saved post
      if (!(await save({}, "Draft saved"))) return;
    }
    btn.disabled = true; btn.textContent = "Writing…";
    ["title", "desc"].forEach((k) => { ov.querySelector(`[data-sug="${k}"]`).innerHTML = '<p class="ws-sug-wait">Reading the post and its Google searches…</p>'; });
    try {
      const r = await api("suggest", { id: st.id, fix: "both", target: val().focus });
      const opt = (k, o) => {
        const lim = k === "title" ? LIM.title : LIM.desc;
        return `<button type="button" class="ws-opt${o.flags.length ? " is-flag" : ""}" data-use="${k}" data-text="${esc(o.text)}">
          <span class="ws-opt-t">${esc(o.text)}</span><span class="ws-opt-m"><span class="${countClass(o.text.length, lim)}">${o.text.length} characters</span>${o.why ? ` · ${esc(o.why)}` : ""}</span>
          ${o.flags.map((f) => `<span class="ws-flag">⚠ ${esc(f)}. Check before using.</span>`).join("")}</button>`;
      };
      ov.querySelector('[data-sug="title"]').innerHTML = (r.titles || []).map((o) => opt("title", o)).join("");
      ov.querySelector('[data-sug="desc"]').innerHTML = (r.descriptions || []).map((o) => opt("desc", o)).join("");
      $("sch").innerHTML = (r.searches || []).length ? `<p class="ws-sug-h">Searches that show it in Google: click one for the focus keyphrase</p>
        <div class="ws-sch-list">${r.searches.map((q) => `<button type="button" class="ws-chip" data-kp="${esc(q.q)}">${esc(q.q)}<em>${q.impressions}</em></button>`).join("")}</div>`
        : r.searchNote ? `<p class="ws-pe-note">${esc(r.searchNote)}</p>` : "";
    } catch (ex) {
      ov.querySelector('[data-sug="title"]').innerHTML = "";
      ov.querySelector('[data-sug="desc"]').innerHTML = `<p class="ws-sug-err">${esc(errText(ex))}</p>`;
    } finally { btn.disabled = false; btn.textContent = "✨ Write new suggestions"; }
  }

  /* ----- images ----- */
  let pickFor = "", savedRange = null;
  const keepRange = () => {
    const sel = window.getSelection();
    savedRange = sel && sel.rangeCount && body.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
  };
  function pickImage(forWhat) { pickFor = forWhat; if (forWhat === "body") keepRange(); $("file").value = ""; $("file").click(); }
  $("file").addEventListener("change", async () => {
    const file = $("file").files[0];
    if (!file) return;
    if (!/^image\//.test(file.type) && !/\.(heic|heif)$/i.test(file.name)) { showToast("Choose an image file."); return; }
    const alt = prompt("Describe the image in a few words (alt text). It helps Google and people using screen readers.", "");
    if (alt === null) return;
    showToast("Uploading the image…");
    try {
      const sh = await shrink(file);
      const r = await api("media", { data: sh.data, name: sh.name, alt: alt.trim(), post: st.id || 0 });
      const imgTag = `<img src="${esc(r.url)}" alt="${esc(alt.trim())}" data-id="${Number(r.id) || ""}">`;
      if (pickFor === "featured") { st.featured = r.id; st.featuredUrl = r.url; drawFeat(); }
      else if (pickFor && pickFor.media) {   // the picture in an Image and text block
        if (pickFor.media.isConnected) pickFor.media.querySelector(".bk-img").innerHTML = `${imgTag}<button type="button" class="lh-btn bk-pick">Change image</button>`;
      } else if (typeof pickFor === "object" && pickFor && "before" in pickFor) {   // an Image block dragged in
        push();
        const f = document.createElement("figure");
        f.innerHTML = imgTag;
        body.insertBefore(f, pickFor.before && pickFor.before.parentNode === body ? pickFor.before : null);
        tidy();
      } else {
        body.focus();
        const sel = window.getSelection();
        if (savedRange) { sel.removeAllRanges(); sel.addRange(savedRange); }
        else { const rg = document.createRange(); rg.selectNodeContents(body); rg.collapse(false); sel.removeAllRanges(); sel.addRange(rg); }
        document.execCommand("insertHTML", false, `<figure><img src="${esc(r.url)}" alt="${esc(alt.trim())}" data-id="${Number(r.id) || ""}"></figure><p><br></p>`);
      }
      changed();
      showToast("Image added");
    } catch (ex) { showToast(errText(ex)); }
  });

  /* ----- Pages: where it sits, and the design it copies (new pages only) ----- */
  const pageList = () => site.filter((x) => x.type === "page" && x.status === "publish" && x.id !== st.id);
  const parentPath = () => {
    const p = site.find((x) => x.id === st.parent);
    return p ? String(p.path || "/").replace(/\/?$/, "/") : "/";
  };
  function drawPage() {
    drawPal();
    const box = $("pagebox");
    if (!box) return;
    if (st.id) {
      const el = !!(item && item.elementor);
      const pend = el && item.pending;
      box.innerHTML = `<section class="ws-pe-sec"><h4>Page</h4><p class="ws-pe-note">${el
        ? `Built with Elementor. ${item.portalBlock ? "The text in Write is the page's main text block. " : ""}${isLive()
          ? "Change the words, photos and sections on the page itself. You change a copy, and the live page updates when the changes are published."
          : "Change the rest of the page on the page itself: the words in every section, photos, their order, and what shows on phones."}`
        : "Uses the website's standard layout."}</p>${pend ? `<p class="ws-pe-note"><b>Changes waiting to publish</b>${
          pend.by ? ` · started by ${esc(pend.by)}` : ""}</p>` : ""}${
        el ? `<button type="button" class="lh-btn" data-a="design">${pend ? "Continue the changes" : "✎ Edit on the page"}</button>` : ""}</section>`;
      return;
    }
    const D = st.design;
    const pages = pageList().slice().sort((a, b) => String(a.path).localeCompare(String(b.path)));
    const els = pageList().filter((x) => x.elementor).sort((a, b) => String(a.title).localeCompare(String(b.title)));
    box.innerHTML = `<section class="ws-pe-sec"><h4>Where it goes</h4>
        <label class="lh-field"><span class="lh-label">Sits under</span><select class="fe-input" data-in="parent">
          <option value="0">Nothing: a top-level page</option>${pages.map((x) => `<option value="${x.id}"${x.id === st.parent ? " selected" : ""}>${esc(x.title)} · ${esc(x.path)}</option>`).join("")}</select></label></section>
      <section class="ws-pe-sec"><h4>Design</h4>
        <label class="fe-check"><input type="radio" name="design" value="plain"${D ? "" : " checked"} /> The website's standard layout</label>
        <label class="fe-check"><input type="radio" name="design" value="copy"${D ? " checked" : ""}${els.length ? "" : " disabled"} /> Copy the design of a page</label>
        ${!els.length ? '<p class="ws-pe-note">No Elementor pages found to copy.</p>' : D ? designHtml(D, els) : ""}</section>`;
  }
  function designHtml(D, els) {
    const pick = `<select class="fe-input" data-in="dfrom" aria-label="The page to copy"><option value="0">Choose a page…</option>${
      els.map((x) => `<option value="${x.id}"${x.id === D.from ? " selected" : ""}>${esc(x.title)}</option>`).join("")}</select>`;
    if (!D.from) return pick;
    if (D.busy) return `${pick}<p class="ws-pe-note">Reading its sections…</p>`;
    if (!D.sections.length) return `${pick}<p class="ws-pe-note">No sections found on that page.</p>`;
    const slot = (v) => `<label class="np-slot${D.after === v ? " is-on" : ""}"><input type="radio" name="dafter" value="${v}"${D.after === v ? " checked" : ""} /> Your text goes here</label>`;
    const rows = [slot(-1)];
    D.sections.forEach((s) => {
      rows.push(`<label class="np-sec${D.keep.has(s.i) ? "" : " is-off"}"><input type="checkbox" data-keep="${s.i}"${D.keep.has(s.i) ? " checked" : ""} />
        <span><b>${esc(s.heading || `Section ${s.i + 1}`)}</b><small>${esc(s.text || (s.widgets || []).join(", "))}</small>${s.shared ? "<small>Has a shared template</small>" : ""}</span></label>`);
      rows.push(slot(s.i));
    });
    return `${pick}<p class="ws-pe-note">Tick the sections to keep, and choose where your text goes.</p><div class="np-secs">${rows.join("")}</div>
      <label class="fe-check"><input type="checkbox" data-in="dhead"${D.heading ? " checked" : ""} /> Use the title as the page's main heading</label>`;
  }
  async function loadDesign(id) {
    const D = st.design;
    Object.assign(D, { from: id, sections: [], keep: new Set(), after: -1, busy: !!id });
    drawPage();
    if (!id) return;
    try {
      const r = await api("layout", { id });
      if (st.design !== D || D.from !== id) return;
      D.sections = r.sections || [];
      // A usual start: keep the first section (the banner) and the last (often the booking block), with the text between
      const n = D.sections.length;
      D.keep = new Set(n > 1 ? [D.sections[0].i, D.sections[n - 1].i] : n ? [D.sections[0].i] : []);
      D.after = n ? D.sections[0].i : -1;
    } catch (ex) { showToast(errText(ex)); }
    finally { D.busy = false; drawPage(); }
  }
  // A change in the Page sections. true when it was one of theirs.
  function pageChange(t) {
    if (!isPage || st.id) return false;
    if (t.dataset.in === "parent") { st.parent = Number(t.value) || 0; drawPreview(); return true; }
    if (t.name === "design") {
      st.design = t.value === "copy" ? { from: 0, sections: [], keep: new Set(), after: -1, heading: true, busy: false } : null;
      drawPage();
      return true;
    }
    const D = st.design;
    if (!D) return false;
    if (t.dataset.in === "dfrom") { loadDesign(Number(t.value) || 0); return true; }
    if (t.dataset.keep !== undefined) { const i = Number(t.dataset.keep); if (t.checked) D.keep.add(i); else D.keep.delete(i); drawPage(); return true; }
    if (t.name === "dafter") { D.after = Number(t.value); drawPage(); return true; }
    if (t.dataset.in === "dhead") { D.heading = t.checked; return true; }
    return false;
  }

  /* ----- Preview: the real page on a computer and a phone, and its speed ----- */
  let pvLink = null;   // { url, expires }: the private preview link
  const speedHtml = (r) => {
    const lab = r.lab || {};
    const tone = r.score >= 90 ? "np-good" : r.score >= 50 ? "np-mid" : "np-bad";
    const s = (ms) => (ms == null ? "—" : `${(ms / 1000).toFixed(1)} s`);
    const kb = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} MB` : `${n} KB`);
    return `<b class="${tone}" style="font-size:17px">${r.score ?? "—"}/100</b> on a phone · main content shows in <b>${s(lab.lcp)}</b>${
      lab.tbt != null ? ` · busy for ${Math.round(lab.tbt)} ms` : ""}${lab.cls != null ? ` · moves ${Number(lab.cls).toFixed(2)}` : ""}${r.weight ? ` · ${kb(r.weight)} in total` : ""}
      ${(r.big || []).length ? `<div style="margin-top:6px">Images to shrink: ${r.big.map((b) => `${esc(b.file)} (could save ${kb(b.save)})`).join(" · ")}</div>`
        : r.score != null && r.score < 90 ? '<div style="margin-top:6px">Most of the time is the theme and plugins, which this page shares with the rest of the website.</div>' : ""}`;
  };
  async function openPreview() {
    let url = "";
    if (st.status === "publish") url = st.link;
    else {
      if (!st.id || (dirty() && !isLive())) { if (!(await save({}, "Draft saved"))) return; }
      try {
        if (!pvLink || pvLink.expires * 1000 < Date.now() + 3600e3) pvLink = await api("preview", { id: st.id });
        url = pvLink.url;
      } catch (ex) { showToast(errText(ex)); return; }
    }
    if (!url) return;
    const m = document.createElement("div");
    m.className = "np-pv";
    m.innerHTML = `<div class="np-pv-bar">
        <div class="np-seg"><button type="button" class="on" data-dev="desk">Computer</button><button type="button" data-dev="mob">Phone</button></div>
        <span class="np-pv-url">${esc(url.replace(/^https?:\/\//, ""))}</span><span class="inv-spacer"></span>
        <button type="button" class="lh-btn" data-pv="speed">Check speed</button>
        <a class="lh-btn is-quiet" href="${esc(url)}" target="_blank" rel="noopener">Open in a new tab ↗</a>
        <button type="button" class="lh-btn is-primary" data-pv="x">Close</button></div>
      <div class="np-pv-speed" data-pv-r hidden></div>
      <div class="np-pv-stage"><div class="np-pv-frame is-desk"><iframe title="Preview" src="${esc(url)}"></iframe></div></div>
      <p class="np-pv-note">${st.status === "publish" ? "The live page." : "A private link that works for 3 days and is hidden from Google. It shows the last saved version."}
        If it stays blank, the website doesn't allow previews inside the portal: use Open in a new tab.</p>`;
    ov.appendChild(m);
    const stage = m.querySelector(".np-pv-stage"), frame = m.querySelector(".np-pv-frame"), ifr = m.querySelector("iframe");
    const fit = () => {
      if (!frame.classList.contains("is-desk")) { ifr.style.cssText = ""; frame.style.height = ""; return; }
      const w = stage.clientWidth - 32, h = stage.clientHeight - 32;
      const k = Math.min(1, w / 1280);
      frame.style.height = `${h}px`;
      ifr.style.cssText = `width:1280px;height:${Math.round(h / k)}px;transform:scale(${k});transform-origin:0 0`;
    };
    fit();
    window.addEventListener("resize", fit);
    m.addEventListener("click", async (e) => {
      const dv = e.target.closest("[data-dev]");
      if (dv) { m.querySelectorAll("[data-dev]").forEach((b) => b.classList.toggle("on", b === dv)); frame.className = `np-pv-frame is-${dv.dataset.dev}`; fit(); return; }
      const b = e.target.closest("[data-pv]");
      if (!b) return;
      if (b.dataset.pv === "x") { window.removeEventListener("resize", fit); m.remove(); return; }
      b.disabled = true;
      b.textContent = "Checking… (about 30 seconds)";
      const box = m.querySelector("[data-pv-r]");
      try { box.innerHTML = speedHtml(await api("speed", { url })); }
      catch (ex) { box.innerHTML = `<span class="np-bad">${esc(errText(ex))}</span>`; }
      finally { box.hidden = false; if (b.isConnected) { b.disabled = false; b.textContent = "Check speed again"; } }
    });
  }

  /* ----- Edit on the page (Design view): the real page at computer, tablet or phone width, changed in place (Elementor) ----- */
  // A draft is changed directly. A live page or post is changed on a hidden copy, so nothing on the website changes until
  // Publish changes (a clinician's sign-off, added to the Change log, and it can be undone). The page runs the plugin's
  // Design script (preview link + &dpc_design=1), which sends each change here. Changes are saved one at a time, in order.
  async function openDesign(o = {}) {
    if (st.dv) { st.dv.full(); return; }   // already open: full screen
    const inline = !!o.inline;
    const liveMode = isLive();
    if (!liveMode && (!st.id || dirty())) { if (!(await save({}, "Draft saved"))) return; }
    if (!item || !item.elementor) {
      showToast(isPage ? "Design works on pages that copy a page's design. This one uses the website's standard layout."
        : `This ${noun} isn't built with Elementor.`);
      return;
    }
    const failed = (msg) => {
      st.dv = null;
      if (inline) { st.onPage = false; applyLock(); }   // show the banner and its button instead
      showToast(msg);
    };
    // A live page: its copy when there are changes waiting, otherwise the live page itself until the first change
    let did = st.id, link = null, liveLink = null, info0 = { elementor: true, canUndo: "" };
    st.dv = { full: () => {} };
    try {
      if (liveMode) {
        liveLink = await api("preview", { id: st.id });
        if (item.pending) { did = item.pending.id; link = await api("preview", { id: did }); info0 = await api("designGet", { id: did }); }
        else { did = 0; link = liveLink; }
      } else {
        if (!pvLink || pvLink.expires * 1000 < Date.now() + 3600e3) pvLink = await api("preview", { id: st.id });
        link = pvLink;
        info0 = await api("designGet", { id: st.id });
      }
    } catch (ex) { failed(errText(ex)); return; }
    if (!info0.elementor) { failed(`This ${noun}'s design couldn't be read. Open it in Elementor.`); return; }
    const origin = new URL(link.url).origin;
    const D = { dev: "desk", y: 0, undo: info0.canUndo || "", changed: !!(liveMode && item.pending && item.pending.changed),
      q: Promise.resolve(), lib: {}, at: 0, ready: false };
    const W = { desk: 1280, tab: 820, mob: 390 };
    const m = document.createElement("div");
    m.className = inline ? "np-dv is-inline" : "np-pv np-dv";
    m.innerHTML = `<div class="np-pv-bar">
        ${inline ? "" : `<div class="np-seg"><button type="button" data-dv="write">${liveMode ? "Details" : "Write"}</button><button type="button" class="on">On the page</button></div>`}
        <div class="np-seg"><button type="button" class="on" data-dev="desk">Computer</button><button type="button" data-dev="tab">Tablet</button><button type="button" data-dev="mob">Phone</button></div>
        <span class="np-dv-st" data-role="st"></span><span class="inv-spacer"></span>
        <button type="button" class="lh-btn" data-dv="undo">↶ Undo</button>
        <span class="np-dv-acts" data-role="acts"></span>
        <a class="lh-btn is-quiet" data-role="elurl" href="#" target="_blank" rel="noopener">Open in Elementor ↗</a>
        ${inline ? '<button type="button" class="lh-btn is-quiet" data-dv="full" title="Full screen">⤢ Full screen</button>'
          : `<button type="button" class="lh-btn${liveMode ? "" : " is-primary"}" data-dv="x">${liveMode ? "Close" : "Done"}</button>`}</div>
      <div class="np-dv-live" data-role="note" hidden></div>
      <div class="np-dv-body">
        <div class="np-pv-stage"><div class="np-pv-frame is-desk"><iframe title="Edit on the page"></iframe></div></div>
        <aside class="np-lib" hidden></aside></div>
      <p class="np-pv-note">Click any words to change them, or a photo to replace it. Hover a section for ↑ ↓, hide and remove, and use + to add a section. Each change saves straight away.</p>`;
    if (inline) { $("lock").hidden = true; $("wrap").style.display = "none"; $("wrap").after(m); }
    else ov.appendChild(m);
    st.dv = { full: () => { if (inline) { m.classList.add("is-full"); syncFull(); } },
      // Brings the page into view first (on narrow screens it sits above the check, not beside it)
      show: () => { const r = m.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight + 40) m.scrollIntoView({ behavior: "smooth", block: "start" }); } };
    // Inside the editor, the page stays in view under the top bar while the right-hand side scrolls
    const pin = () => {
      if (!inline) return;
      const bar = ov.querySelector(".ws-pe-bar");
      const t = (bar ? bar.offsetHeight : 64) + 8;
      m.style.top = `${t}px`;
      m.style.height = `calc(100vh - ${t + 16}px)`;
    };
    pin();
    const stage = m.querySelector(".np-pv-stage"), frame = m.querySelector(".np-pv-frame"), ifr = m.querySelector("iframe");
    const lib = m.querySelector(".np-lib"), stEl = m.querySelector('[data-role="st"]');
    const status = (t) => { stEl.textContent = t; };
    const drawUndo = () => { m.querySelector('[data-dv="undo"]').disabled = !D.undo; };
    const fit = () => {
      if (!m.isConnected) { window.removeEventListener("resize", fit); return; }
      pin();
      const w = W[D.dev], h = stage.clientHeight - 32;
      const k = Math.min(1, (stage.clientWidth - 32) / w);
      frame.className = `np-pv-frame is-${D.dev === "mob" ? "mob" : "desk"}`;
      frame.style.width = `${Math.round(w * k)}px`;
      frame.style.height = `${h}px`;
      ifr.style.cssText = `width:${w}px;height:${Math.round(h / k)}px;transform:scale(${k});transform-origin:0 0`;
    };
    const syncFull = () => {
      const b = m.querySelector('[data-dv="full"]');
      if (b) b.textContent = m.classList.contains("is-full") ? "⤡ Smaller" : "⤢ Full screen";
      requestAnimationFrame(fit);
    };
    const load = () => {
      D.ready = false;
      status("Loading…");
      ifr.src = `${link.url}&dpc_design=1&dpc_y=${D.y}&dpc_t=${Date.now()}`;
    };
    ifr.addEventListener("load", () => setTimeout(() => {
      if (!D.ready && m.isConnected) status("The page didn't answer. If it stays blank, the website is blocking it: use Open in Elementor.");
    }, 2500));
    // The buttons and the note that depend on whether there's a copy
    const drawLive = () => {
      const acts = m.querySelector('[data-role="acts"]'), note = m.querySelector('[data-role="note"]');
      m.querySelector('[data-role="elurl"]').href = liveMode && did && item.pending ? item.pending.elementorUrl : item.elementorUrl || st.editUrl;
      if (!liveMode) { acts.innerHTML = ""; note.hidden = true; return; }
      acts.innerHTML = did
        ? `<button type="button" class="lh-btn is-quiet" data-dv="discard">Discard changes</button>${
          pub ? '<button type="button" class="lh-btn is-primary" data-dv="pub">Publish changes…</button>' : ""}`
        : st.vundo ? '<button type="button" class="lh-btn is-quiet" data-dv="vundo">↶ Undo the last publish</button>' : "";
      note.hidden = false;
      note.textContent = did
        ? `You're changing a copy. The live ${noun} stays as it is until ${pub ? "you press Publish changes" : "someone with “Website: publish and remove” publishes the changes"}.`
        : `This is the live ${noun}. Click any words or photo to change them: changes go on a copy, and the live ${noun} stays as it is until they're published.`;
    };
    // The first change to a live page makes the copy, and the page reloads from it
    async function ensureCopy() {
      if (!liveMode || did) return false;
      status("Making a copy to change…");
      const d = await api("draftStart", { id: st.id });
      did = d.draft.id;
      item.pending = d.draft;
      if (opts.onSaved) opts.onSaved({ ...item });
      link = await api("preview", { id: did });
      drawLive();
      drawPage();
      return true;
    }

    // One change at a time, in order
    async function saveOps(ops, reload) {
      status("Saving…");
      let ok = false;
      try {
        if (await ensureCopy()) reload = true;
        const r = await api("designSave", { id: did, ops, page: st.id });
        if (r.changed) {
          D.changed = true;
          ok = true;
          if (liveMode && item.pending) item.pending.changed = true;
          D.undo = r.canUndo || D.undo;
          st.pageRev = (st.pageRev || 0) + 1;   // the check shows "changed since the check"
          changed();
          status(`Saved ${new Date().toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}`);
          if ((r.flags || []).length) showToast(`Check the wording: ${r.flags[0]}. It may break the advertising rules.`);
        } else {
          status("");
          showToast((r.skipped || []).includes("shared")
            ? "That's part of a shared template used on other pages, so it wasn't changed. Change it in Elementor."
            : "That couldn't be changed here. Change it in Elementor.");
          reload = true;   // show the page as it really is
        }
      } catch (ex) { status(""); showToast(errText(ex)); reload = true; }
      drawUndo();
      if (reload && m.isConnected) load();
      return ok;
    }
    const queue = (ops, reload) => { D.q = D.q.then(() => saveOps(ops, reload)); return D.q; };

    // A new photo: chosen here, made smaller, uploaded to the Media Library, then put in the image widget
    function swapImage(d) {
      const inp = document.createElement("input");
      inp.type = "file";
      inp.accept = "image/*";
      inp.addEventListener("change", async () => {
        const file = inp.files[0];
        if (!file) return;
        if (!/^image\//.test(file.type) && !/\.(heic|heif)$/i.test(file.name)) { showToast("Choose an image file."); return; }
        const alt = prompt("Describe the new photo in a few words (alt text). It helps Google and people using screen readers.", "");
        if (alt === null) return;
        status("Uploading the photo…");
        try {
          const sh = await shrink(file);
          const r = await api("media", { data: sh.data, name: sh.name, alt: alt.trim(), post: st.id });
          queue([{ op: "image", el: d.el, key: d.key || "image", img: r.id }], true);
        } catch (ex) { status(""); showToast(errText(ex)); }
      });
      inp.click();
    }

    // Requests to the page (find, change or link some words), answered by the page's script
    const waiting = new Map();
    let cmdN = 0;
    const cmd = (c) => new Promise((res) => {
      if (!D.ready || !ifr.contentWindow) { res({ ok: false, why: "loading" }); return; }
      const id = ++cmdN;
      waiting.set(id, res);
      ifr.contentWindow.postMessage({ ...c, t: "dpc-cmd", id }, origin);
      setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); res({ ok: false, why: "loading" }); } }, 5000);
    });

    // Messages from the page: only from the website, only from this frame
    const onMsg = (e) => {
      if (!m.isConnected) { window.removeEventListener("message", onMsg); return; }
      if (e.origin !== origin || e.source !== ifr.contentWindow || !e.data || e.data.t !== "dpc") return;
      const d = e.data;
      if (d.type === "ready") { D.ready = true; status(d.ok ? "" : "This page's design couldn't be read here. Use Open in Elementor."); }
      else if (d.type === "scroll") D.y = Number(d.y) || 0;
      else if (d.type === "text") queue([{ op: "text", el: d.el, key: d.key, value: d.value }], false);
      else if (d.type === "image") swapImage(d);
      else if (d.type === "result") { const f = waiting.get(d.id); if (f) { waiting.delete(d.id); f(d); } }
      else if (d.type === "section") {
        if (d.act === "remove" && !confirm("Remove this section from the page? You can undo it.")) return;
        queue([d.act === "hide" ? { op: "hide", el: d.el, device: d.device, on: !!d.on }
          : d.act === "remove" ? { op: "remove", el: d.el } : { op: "move", el: d.el, dir: d.act === "up" ? -1 : 1 }], true);
      } else if (d.type === "add") { D.at = Math.max(0, Number(d.at) || 0); lib.hidden = false; drawLib(); fit(); }
    };
    window.addEventListener("message", onMsg);
    st.dv.cmd = cmd;       // the check uses these to find and fix things on the page
    st.dv.queue = queue;

    // Add a section: copied from one of the website's Elementor pages
    function drawLib() {
      const els = pageList().filter((x) => x.elementor).sort((a, b) => String(a.title).localeCompare(String(b.title)));
      const L = D.lib;
      lib.innerHTML = `<div class="np-lib-h"><b>Add a section</b><button type="button" class="lh-btn is-quiet" data-dv="libx" aria-label="Close">✕</button></div>
        <p class="ws-pe-note">Copied from one of your pages, so it matches the website. It goes ${D.at ? `after section ${D.at}` : "at the top"}.</p>
        <select class="fe-input" data-dv-from aria-label="The page to copy from"><option value="0">Choose a page…</option>${
          els.map((x) => `<option value="${x.id}"${x.id === L.from ? " selected" : ""}>${esc(x.title)}</option>`).join("")}</select>
        ${L.busy ? '<p class="ws-pe-note">Reading its sections…</p>' : (L.sections || []).map((s) => `<div class="np-lib-s">
          <div><b>${esc(s.heading || `Section ${s.i + 1}`)}</b><small>${esc(s.text || (s.widgets || []).join(", "))}</small>${s.shared ? "<small>Has a shared template</small>" : ""}</div>
          <button type="button" class="lh-btn" data-dv-add="${s.i}">Add</button></div>`).join("")}`;
    }
    // Publish the changes: the clinician's sign-off, then the copy goes live
    function drawPubPanel() {
      const opt = (p) => `<option value="${esc(p.name)}"${p.name === st.revBy ? " selected" : ""}>${esc(p.name)}</option>`;
      lib.innerHTML = `<div class="np-lib-h"><b>Publish the changes</b><button type="button" class="lh-btn is-quiet" data-dv="libx" aria-label="Close">✕</button></div>
        <p class="ws-pe-note">They replace the live ${noun} straight away and go in the Change log. You can undo the last publish here afterwards.</p>
        <label class="fe-check"><input type="checkbox" data-dv-in="revOk"${st.revOk ? " checked" : ""} /> A clinician has checked the medical content</label>
        <select class="fe-input" data-dv-in="revBy" aria-label="Who checked it"><option value="">Who checked it?</option>${clin.length
          ? `<optgroup label="Clinicians">${clin.map(opt).join("")}</optgroup><optgroup label="Others">${others.map(opt).join("")}</optgroup>`
          : people.map(opt).join("")}</select>
        <button type="button" class="lh-btn is-primary np-all" data-dv="pubgo">Publish the changes</button>`;
    }
    m.addEventListener("change", async (e) => {
      const k = e.target.dataset.dvIn;
      if (k === "revOk") { st.revOk = e.target.checked; return; }
      if (k === "revBy") { st.revBy = e.target.value; return; }
      if (!e.target.matches("[data-dv-from]")) return;
      const id = Number(e.target.value) || 0;
      D.lib = { from: id, sections: [], busy: !!id };
      drawLib();
      if (!id) return;
      try { const r = await api("layout", { id }); if (D.lib.from === id) D.lib.sections = r.sections || []; }
      catch (ex) { showToast(errText(ex)); }
      if (D.lib.from === id) { D.lib.busy = false; drawLib(); }
    });

    // Back to the live page (after publishing, discarding or undoing a publish)
    const toLive = () => {
      did = 0; link = liveLink; D.changed = false; D.undo = ""; lib.hidden = true;
      drawLive(); drawUndo(); fit(); load();
    };
    const close = async () => {   // the full-screen view only; the one inside the editor stays
      window.removeEventListener("message", onMsg);
      window.removeEventListener("resize", fit);
      status("Finishing…");
      await D.q;
      m.remove();
      st.dv = null;
      if (liveMode) {
        if (D.changed && item.pending) showToast("Your changes are kept on the copy. Publish them when they're ready.");
        applyLock();
        drawPage();
      } else if (D.changed) await refreshFromWp();
    };
    async function publishGo(b) {
      if (!D.changed) { showToast("Nothing has changed on the copy yet."); return; }
      if (!st.revOk || !st.revBy) { showToast("Tick that a clinician has checked the medical content, and choose who."); return; }
      if (!chk || chkSig !== sigOf()) {
        b.disabled = true;
        b.textContent = "Checking the wording… (about 30 seconds)";
        await D.q;
        const ran = await runAssess();
        b.disabled = false;
        b.textContent = "Publish the changes";
        if (!ran && !confirm("The wording check couldn't run. Publish anyway?")) return;
      }
      if (mustFix().length) {   // show the list of warnings, which sits behind the full-screen view
        if (inline) { m.classList.remove("is-full"); syncFull(); } else await close();
        adStop();
        return;
      }
      if (!confirm(`Put these changes on the live ${noun} now?`)) return;
      b.disabled = true;
      b.textContent = "Publishing…";
      await D.q;
      try {
        const r = await api("draftPublish", { id: st.id, reviewedBy: st.revBy, adOk: adToSend() });
        adSent();
        item = { ...item, ...(r.item || {}), pending: null };
        st.vundo = r.fid || "";
        st.revOk = false;
        toLive();
        applyLock(); drawPage(); drawPub();
        if (opts.onSaved) opts.onSaved(item);
        showToast(`Published. The live ${noun} shows the changes now.`);
      } catch (ex) {
        showToast(errText(ex));
        b.disabled = false;
        b.textContent = "Publish the changes";
      }
    }
    m.addEventListener("click", async (e) => {
      const db = e.target.closest("[data-dev]");
      if (db) { D.dev = db.dataset.dev; m.querySelectorAll("[data-dev]").forEach((x) => x.classList.toggle("on", x === db)); fit(); load(); return; }
      const ad = e.target.closest("[data-dv-add]");
      if (ad) { lib.hidden = true; fit(); queue([{ op: "add", from: D.lib.from, si: Number(ad.dataset.dvAdd), at: D.at }], true); return; }
      const b = e.target.closest("[data-dv]");
      if (!b) return;
      const a = b.dataset.dv;
      if (a === "x" || a === "write") await close();
      else if (a === "full") { m.classList.toggle("is-full"); syncFull(); }
      else if (a === "libx") { lib.hidden = true; fit(); }
      else if (a === "pub") { lib.hidden = false; drawPubPanel(); fit(); }
      else if (a === "pubgo") await publishGo(b);
      else if (a === "vundo") { await undoPublish(); drawLive(); load(); }
      else if (a === "discard") {
        if (!confirm(`Throw away the changes on the copy? The live ${noun} stays as it is.`)) return;
        await D.q;
        try {
          await api("draftDiscard", { id: st.id });
          item.pending = null;
          if (opts.onSaved) opts.onSaved({ ...item });
          toLive();
          drawPage();
          showToast("Changes thrown away");
        } catch (ex) { showToast(errText(ex)); }
      } else if (a === "undo" && D.undo && did) {
        D.q = D.q.then(async () => {
          status("Undoing…");
          try { const r = await api("designUndo", { id: did, fid: D.undo }); D.undo = r.canUndo || ""; D.changed = true; status("Undone"); }
          catch (ex) { status(""); showToast(errText(ex)); }
          drawUndo();
          if (m.isConnected) load();
        });
      }
    });
    window.addEventListener("resize", fit);
    drawLive(); fit(); drawUndo(); load();
  }
  // Puts the live page back as it was before the last Publish changes (if it hasn't been edited since)
  async function undoPublish() {
    if (!st.vundo || !confirm(`Put the live ${noun} back as it was before the last publish?`)) return;
    try {
      const r = await api("draftUndo", { id: st.id, fid: st.vundo });
      item = { ...item, ...(r.item || {}) };
      st.vundo = "";
      applyLock();
      if (opts.onSaved) opts.onSaved(item);
      showToast("Put back as it was");
    } catch (ex) { showToast(errText(ex)); }
  }

  // A kept block: Show HTML, Show as it reads, Edit HTML and Done
  function rawAction(b) {
    const box = b.closest('[data-bk="raw"]');
    if (!box) return;
    const id = box.dataset.raw, name = box.dataset.name, act = b.dataset.rc;
    if (act === "done") {
      const ta = box.querySelector(".bk-codeedit");
      const [open, inner, end] = rawParts(RAW.get(id));
      if (ta && ta.value.trim() !== prettyHtml(inner).trim()) {
        push();
        RAW.set(id, `${open}\n${ta.value.trim()}\n${end}`);
        changed();
      }
      box.innerHTML = rawInner(id, name);
      return;
    }
    if (act === "edit" && locked) return;
    box.innerHTML = rawInner(id, name, act);
    if (act === "edit") box.querySelector(".bk-codeedit").focus();
  }

  // After Design: the draft as WordPress has it now (the main text block may have changed there)
  async function refreshFromWp() {
    try {
      const r = await api("get", { id: st.id });
      item = r.item;
      if (!locked && item.content != null) {
        body.innerHTML = toEditor(item.contentView || item.content || "");
        tidy();
        base = { ...base, content: toBlocks(body) };
      }
      drawPage();
      changed();
    } catch (ex) { showToast(errText(ex)); }
  }

  /* ----- the builder: the page on a grey canvas, an outline and a label on every block, a toolbar over selected words,
           + and ⠿ in the margin, and / for a block on an empty line ----- */
  const stage = $("stage"), page = $("page"), wrap = $("wrap");
  const bar = $("bar"), hl = $("hl"), selBox = $("sel"), gut = $("gut"), dropLine = $("drop");
  const hint = $("hint"), fmt = $("fmt"), slash = $("slash");
  const PAL = [["h", "Heading"], ["p", "Text"], ["list", "List"], ["quote", "Quote"], ["img", "Image"], ["media", "Image and text"],
    ["cols", "Columns"], ["btn", "Button"], ["faq", "FAQ"], ["hr", "Divider"]];
  const PALN = Object.fromEntries(PAL);
  const PAL_GROUPS = [["Text", ["h", "p", "list", "quote"]], ["Media", ["img", "media"]], ["Layout", ["cols", "btn", "faq", "hr"]]];
  const WIDE = new Set(["media", "cols", "btn", "faq"]);
  const NEW = { h: "<h2><br></h2>", p: "<p><br></p>", list: "<ul><li><br></li></ul>", quote: "<blockquote><p><br></p></blockquote>", hr: "<hr>" };
  const KIND = { H2: "Heading", H3: "Subheading", H4: "Subheading", P: "Text", UL: "List", OL: "Numbered list", BLOCKQUOTE: "Quote", FIGURE: "Image", HR: "Divider" };
  const BKIND = { cols: "Columns", media: "Image and text", btn: "Button", faq: "FAQ", raw: "WordPress block" };
  const kindOf = (el) => `${el.dataset.bk ? BKIND[el.dataset.bk] || "Block" : KIND[el.tagName] || "Text"}${el.classList.contains(HIDE) ? " · hidden on phones" : ""}`;
  // Pages that copy an Elementor design keep their text in one Elementor block, so only plain blocks go there
  const simple = () => isPage && (item ? !!item.elementor : !!st.design);
  let hov = null, cur = null, gutEl = null, drag = null, dropAt = -1, lastTop = null, structLast = false, slashFor = null, slashIx = 0;
  const ustack = [];   // the words before each move, add or remove, for ↶
  const tops = () => [...body.children];
  const topOf = (n) => { while (n && n.parentNode !== body) n = n.parentNode; return n && n.nodeType === 1 ? n : null; };

  function tidy() {   // loose words into paragraphs, and a line to type on after a block at the end
    for (const n of [...body.childNodes]) {
      if (n.nodeType === 1) continue;
      if (n.nodeType === 3 && n.data.trim()) { const p = document.createElement("p"); n.replaceWith(p); p.appendChild(n); }
      else n.remove();
    }
    const last = body.lastElementChild;
    if (last && last.matches("[data-bk],figure,hr")) body.insertAdjacentHTML("beforeend", "<p><br></p>");
  }
  function push() { ustack.push(body.innerHTML); if (ustack.length > 30) ustack.shift(); structLast = true; }

  function drawPal() {
    const s = simple();
    $("pal").innerHTML = `<div class="bb-pal-in">${PAL_GROUPS.map(([g, ks]) => `<div class="bb-gh">${g}</div><div class="bb-tiles">${ks.map((k) => {
      const off = s && WIDE.has(k);
      return `<div class="bb-tile${off ? " is-off" : ""}" role="button" tabindex="0" data-add="${k}"${off ? ' aria-disabled="true"' : ' draggable="true"'}
        title="${off ? "On pages that copy a design, add sections like this in Design" : "Drag into the page, or click to add it after the line you're on"}">${svg(k, 20)}<span>${esc(PALN[k])}</span></div>`;
    }).join("")}</div>`).join("")}</div>`;
  }

  /* the outlines, labels and tools around the block under the mouse and the selected one */
  function paint() {
    if (!ov.isConnected) return;
    if (cur && !cur.isConnected) { cur = null; drawBar(); }
    if (hov && !hov.isConnected) hov = null;
    const sr = stage.getBoundingClientRect();
    const box = (o, el) => {
      if (!el || locked) { o.hidden = true; return null; }
      const r = el.getBoundingClientRect();
      o.hidden = false;
      Object.assign(o.style, { top: `${r.top - sr.top - 6}px`, left: `${r.left - sr.left - 8}px`, width: `${r.width + 16}px`, height: `${r.height + 12}px` });
      o.firstElementChild.textContent = kindOf(el);
      return r;
    };
    box(hl, hov !== cur ? hov : null);
    const r = box(selBox, cur);
    if (r) {
      bar.hidden = false;
      bar.style.top = `${r.top - sr.top - 6 - bar.offsetHeight / 2}px`;
      bar.style.left = `${Math.max(0, r.right - sr.left - bar.offsetWidth - 2)}px`;
    } else bar.hidden = true;
    gutEl = locked ? null : hov || cur;
    if (gutEl) {
      const g = gutEl.getBoundingClientRect();
      gut.hidden = false;
      gut.style.top = `${g.top - sr.top + Math.min(g.height, 28) / 2 - 12}px`;
      gut.style.left = `${g.left - sr.left - 50}px`;
    } else gut.hidden = true;
  }
  function drawBar() {
    if (!cur) { bar.innerHTML = ""; return; }
    const raw = cur.dataset.bk === "raw", hid = cur.classList.contains(HIDE);
    bar.innerHTML = `<button type="button" data-bb="up" title="Move up" aria-label="Move up">${svg("up", 16)}</button>
      <button type="button" data-bb="dn" title="Move down" aria-label="Move down">${svg("down", 16)}</button>
      <button type="button" data-bb="copy" title="Copy" aria-label="Copy">${svg("copy", 16)}</button>
      ${raw ? "" : `<button type="button" data-bb="hide"${hid ? ' class="on"' : ""} title="${hid ? "Hidden on phones: show it" : "Hide on phones"}" aria-label="${
        hid ? "Show on phones" : "Hide on phones"}">${svg("phoneoff", 16)}</button>`}
      <button type="button" data-bb="rm" title="Remove" aria-label="Remove">${svg("trash", 16)}</button>`;
  }
  function select(el) { if (cur === el) return; cur = el; drawBar(); paint(); }
  function hideBar() { hov = null; cur = null; drawBar(); paint(); }

  // "Type / for a block" on the empty line you're on
  function drawHint() {
    const el = lastTop;
    const show = !locked && !slashFor && el && el.isConnected && el.tagName === "P" && !el.textContent.trim() && !el.querySelector("img")
      && document.activeElement === body;
    hint.hidden = !show;
    if (!show) return;
    const r = el.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    hint.style.top = `${r.top - sr.top}px`;
    hint.style.left = `${r.left - sr.left}px`;
  }

  // The / menu: replaces the line it was opened on
  function openSlash(el, q) {
    const list = PAL.filter(([k, l]) => !(simple() && WIDE.has(k)) && (!q || l.toLowerCase().includes(q)));
    if (!list.length) { closeSlash(); return; }
    if (slashFor !== el) slashIx = 0;
    slashFor = el;
    slashIx = Math.min(slashIx, list.length - 1);
    slash.innerHTML = list.map(([k, l], i) => `<button type="button" role="option" class="${i === slashIx ? "on" : ""}" data-sl="${k}">${svg(k)}<span>${esc(l)}</span></button>`).join("");
    const r = el.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    slash.hidden = false;
    slash.style.top = `${r.bottom - sr.top + 6}px`;
    slash.style.left = `${Math.max(0, r.left - sr.left)}px`;
    hint.hidden = true;
  }
  function closeSlash() { slashFor = null; slashIx = 0; slash.hidden = true; }
  const slashMark = () => [...slash.children].forEach((b, i) => b.classList.toggle("on", i === slashIx));
  function slashCheck() {
    const s = window.getSelection();
    const el = s && s.rangeCount && body.contains(s.anchorNode) ? topOf(s.anchorNode) : null;
    const t = el && el.tagName === "P" ? el.textContent : "";
    if (el && /^\/[a-z ]{0,20}$/i.test(t)) openSlash(el, t.slice(1).trim().toLowerCase());
    else if (slashFor && !(el === slashFor && !t.trim())) closeSlash();
  }
  function pickSlash(k) {
    const el = slashFor;
    closeSlash();
    if (!el || !el.isConnected) return;
    const at = tops().indexOf(el);
    el.remove();
    if (k === "img") { tidy(); changed(); pickImage({ before: tops()[at] || null }); return; }
    place({ add: k }, at);
  }

  function makeBlock(t) {
    const tpl = document.createElement("template");
    tpl.innerHTML = NEW[t] || wHtml(t, t === "btn" ? { label: "Book a consultation" } : {});
    return tpl.content.firstElementChild;
  }
  function caretIn(el) {
    if (el.tagName === "HR") return;
    const w = el.matches("[data-bk]");
    const host = w ? el.querySelector('[contenteditable="true"]') : body;
    if (!host) return;
    const at = w ? host.querySelector("p,li") || host : el.querySelector("li,p") || el;
    host.focus();
    const r = document.createRange();
    r.selectNodeContents(at);
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    lastTop = el;
  }
  // A block dragged or clicked in, or one moved, to position "at" among the blocks
  function place(d, at) {
    closeSlash();
    const ref = tops()[at] || null;
    if (d.move) {
      if (!d.move.isConnected || d.move === ref || d.move.nextElementSibling === ref) return;
      push();
      body.insertBefore(d.move, ref);
      select(d.move);
    } else if (d.add === "img") { pickImage({ before: ref }); return; }
    else {
      push();
      const el = makeBlock(d.add);
      body.insertBefore(el, ref);
      tidy();
      caretIn(el);
      select(el);
    }
    tidy();
    changed();
  }
  const idxAt = (y) => {
    const L = tops();
    for (let i = 0; i < L.length; i++) { const r = L[i].getBoundingClientRect(); if (y < r.top + r.height / 2) return i; }
    return L.length;
  };
  function drawDrop() {
    const L = tops(), sr = stage.getBoundingClientRect();
    const y = !L.length ? 0 : dropAt < L.length ? L[dropAt].getBoundingClientRect().top - sr.top - 8 : L[L.length - 1].getBoundingClientRect().bottom - sr.top + 6;
    dropLine.hidden = false;
    dropLine.style.top = `${y}px`;
  }
  const endDrag = () => { drag = null; dropAt = -1; dropLine.hidden = true; };
  const startDrag = (e, d) => {
    drag = d;
    closeSlash();
    fmt.hidden = true;
    tidy();
    e.dataTransfer.setData("application/x-dpc", d.add || "move");
    e.dataTransfer.effectAllowed = d.add ? "copy" : "move";
  };

  // Hover, select, let go
  stage.addEventListener("mousemove", (e) => {
    if (locked || drag || gut.contains(e.target) || bar.contains(e.target) || fmt.contains(e.target) || slash.contains(e.target)) return;
    const el = topOf(e.target);
    if (el && el !== hov) { hov = el; paint(); }
  });
  stage.addEventListener("mouseleave", () => { if (!drag && hov) { hov = null; paint(); } });
  body.addEventListener("mousedown", (e) => { if (!locked) select(topOf(e.target)); });
  wrap.addEventListener("mousedown", (e) => {
    if (!page.contains(e.target) && !$("pal").contains(e.target) && !$("tools").contains(e.target)) select(null);   // the grey canvas
    if (!slash.contains(e.target)) closeSlash();
  });
  new MutationObserver(() => requestAnimationFrame(() => { paint(); drawHint(); }))
    .observe(body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class"] });
  const onResize = () => { if (!ov.isConnected) { window.removeEventListener("resize", onResize); return; } paint(); };
  window.addEventListener("resize", onResize);
  body.addEventListener("load", paint, true);   // an image finished loading: heights changed
  page.addEventListener("transitionend", paint);

  // Typing
  const noteTop = () => {
    const s = window.getSelection();
    if (s && s.rangeCount && body.contains(s.anchorNode)) lastTop = topOf(s.anchorNode);
    drawHint();
  };
  body.addEventListener("keyup", noteTop);
  body.addEventListener("mouseup", noteTop);
  body.addEventListener("focus", noteTop);
  body.addEventListener("blur", () => { hint.hidden = true; });
  body.addEventListener("input", () => { structLast = false; noteTop(); slashCheck(); });
  body.addEventListener("keydown", (e) => {
    if (slashFor && !slash.hidden) {
      const n = slash.children.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); slashIx = (slashIx + (e.key === "ArrowDown" ? 1 : n - 1)) % n; slashMark(); return; }
      if (e.key === "Enter") { e.preventDefault(); const b = slash.children[slashIx]; if (b) pickSlash(b.dataset.sl); return; }
      if (e.key === "Escape") { e.preventDefault(); closeSlash(); return; }
    }
    if (e.key === "Escape") { select(null); return; }
    if (e.key === "Enter" && e.target.closest && e.target.closest(".bk-btn,.bk-q")) e.preventDefault();   // one line
  });
  slash.addEventListener("mousedown", (e) => {
    const b = e.target.closest("[data-sl]");
    if (!b) return;
    e.preventDefault();
    pickSlash(b.dataset.sl);
  });

  // The toolbar over selected words
  const onSel = () => {
    if (!ov.isConnected) { document.removeEventListener("selectionchange", onSel); return; }
    const s = window.getSelection();
    const a = s && s.anchorNode ? (s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement) : null;
    if (locked || drag || !s || !s.rangeCount || s.isCollapsed || !body.contains(s.anchorNode) || (a && a.closest(".bk-btn,.bk-q,.is-raw"))) { fmt.hidden = true; return; }
    const r = s.getRangeAt(0).getBoundingClientRect(), sr = stage.getBoundingClientRect();
    fmt.hidden = false;
    fmt.style.top = `${r.top - sr.top - fmt.offsetHeight - 8}px`;
    fmt.style.left = `${Math.max(0, Math.min(sr.width - fmt.offsetWidth, r.left - sr.left + r.width / 2 - fmt.offsetWidth / 2))}px`;
  };
  document.addEventListener("selectionchange", onSel);

  // The selected block's tools
  bar.addEventListener("mousedown", (e) => e.preventDefault());
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-bb]");
    if (!b || !cur) return;
    const el = cur, k = b.dataset.bb;
    if (k === "rm" && el.dataset.bk === "raw"
      && !confirm("Remove this block? It was made in WordPress and can't be rebuilt here. ↶ brings it back until you leave.")) return;
    push();
    if (k === "up" && el.previousElementSibling) el.previousElementSibling.before(el);
    else if (k === "dn" && el.nextElementSibling) el.nextElementSibling.after(el);
    else if (k === "copy") {
      const c = el.cloneNode(true);
      if (c.dataset.raw) { const id = `r${++rawN}`; RAW.set(id, RAW.get(el.dataset.raw)); c.dataset.raw = id; }
      el.after(c);
      cur = c;
    } else if (k === "hide") el.classList.toggle(HIDE);
    else if (k === "rm") { el.remove(); cur = null; hov = null; }
    tidy();
    drawBar();
    changed();
    paint();
  });

  // The margin: + opens the block list on a new line below, ⠿ selects and drags
  gut.addEventListener("mousedown", (e) => { if (e.target.closest("[data-g]")) e.preventDefault(); else if (gutEl) select(gutEl); });
  gut.addEventListener("click", (e) => {
    if (!e.target.closest('[data-g="add"]') || !gutEl || locked) return;
    push();
    const p = document.createElement("p");
    p.innerHTML = "<br>";
    gutEl.after(p);
    caretIn(p);
    select(p);
    openSlash(p, "");
  });
  gut.addEventListener("dragstart", (e) => {
    if (!gutEl || !e.target.closest(".bb-grip")) return;
    startDrag(e, { move: gutEl });
    try { e.dataTransfer.setDragImage(gutEl, 16, 16); } catch { /* older browsers */ }
  });

  // Dragging in from the left, and dropping
  $("pal").addEventListener("dragstart", (e) => {
    const p = e.target.closest("[data-add]");
    if (!p || p.classList.contains("is-off") || locked) { e.preventDefault(); return; }
    startDrag(e, { add: p.dataset.add });
  });
  stage.addEventListener("dragover", (e) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = drag.add ? "copy" : "move";
    dropAt = idxAt(e.clientY);
    drawDrop();
  });
  stage.addEventListener("dragleave", (e) => { if (drag && !stage.contains(e.relatedTarget)) dropLine.hidden = true; });
  stage.addEventListener("drop", (e) => {
    if (!drag) return;
    e.preventDefault();
    const d = drag, at = dropAt < 0 ? tops().length : dropAt;
    endDrag();
    place(d, at);
  });
  ov.addEventListener("dragend", endDrag);
  $("pal").addEventListener("click", (e) => {
    const p = e.target.closest("[data-add]");
    if (!p || locked) return;
    if (p.classList.contains("is-off")) { showToast("On pages that copy a design, add sections like this in Design."); return; }
    tidy();
    const L = tops(), i = lastTop && lastTop.parentNode === body ? L.indexOf(lastTop) + 1 : L.length;
    place({ add: p.dataset.add }, i);
  });
  $("pal").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.closest("[data-add]")) { e.preventDefault(); e.target.click(); }
  });

  // Width, and the outlines
  $("dev").addEventListener("click", (e) => {
    const b = e.target.closest("[data-bdev]");
    if (!b) return;
    const d = b.dataset.bdev;
    $("dev").querySelectorAll("[data-bdev]").forEach((x) => x.classList.toggle("on", x === b));
    page.classList.toggle("is-tab", d === "tab");
    page.classList.toggle("is-mob", d === "mob");
    page.style.maxWidth = d === "tab" ? "680px" : d === "mob" ? "400px" : "";
    requestAnimationFrame(paint);
  });
  let outl = true;
  try { outl = localStorage.getItem("dm.bb.outl") !== "0"; } catch { /* private mode */ }
  const drawOutl = () => {
    wrap.classList.toggle("is-outl", outl);
    $("outl").classList.toggle("on", outl);
    $("outl").setAttribute("aria-pressed", String(outl));
  };
  $("outl").addEventListener("click", () => {
    outl = !outl;
    try { localStorage.setItem("dm.bb.outl", outl ? "1" : "0"); } catch { /* private mode */ }
    drawOutl();
  });
  drawOutl();
  /* ----- the toolbar ----- */
  function run(cmd) {
    if (locked) return;
    const s0 = window.getSelection();   // keeps the place inside a column or an FAQ answer
    if (!s0 || !s0.rangeCount || !body.contains(s0.anchorNode)) body.focus();
    const ex = (c, v = null) => document.execCommand(c, false, v);
    if (cmd === "undo" && structLast && ustack.length) {   // the last change was a block moved, added or removed
      body.innerHTML = ustack.pop();
      structLast = ustack.length > 0;
      hideBar();
    } else if (cmd === "p" || cmd === "h2" || cmd === "h3") ex("formatBlock", cmd.toUpperCase());
    else if (cmd === "quote") ex("formatBlock", "BLOCKQUOTE");
    else if (cmd === "bold" || cmd === "italic" || cmd === "undo" || cmd === "redo") ex(cmd);
    else if (cmd === "ul") ex("insertUnorderedList");
    else if (cmd === "ol") ex("insertOrderedList");
    else if (cmd === "hr") ex("insertHorizontalRule");
    else if (cmd === "image") { pickImage("body"); return; }
    else if (cmd === "link") {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) { showToast("Select the words to link first."); return; }
      const u = prompt("Link to: a full address (https://…), or a page on your website starting with / (e.g. /melasma-treatment-perth/)", "/");
      if (!u || !u.trim()) return;
      if (!/^(https?:\/\/|\/|mailto:|tel:)/i.test(u.trim())) { showToast("Start the address with https:// or /"); return; }
      ex("createLink", u.trim());
    }
    changed();
  }

  /* ----- changes ----- */
  let tmr = 0;
  function changed() {
    clearTimeout(tmr);
    tmr = setTimeout(() => { drawPreview(); drawChecks(); drawTop(); }, 350);
  }

  ov.addEventListener("mousedown", (e) => { if (e.target.closest("[data-cmd]")) e.preventDefault(); });   // keeps the selection
  ov.addEventListener("input", (e) => {
    if (e.target.name === "desc" && /\n/.test(e.target.value)) e.target.value = e.target.value.replace(/\n+/g, " ");
    const k = e.target.dataset.in;
    if (k === "when") st.when = e.target.value;
    changed();
  });
  ov.addEventListener("change", (e) => {
    const k = e.target.dataset.in;
    if (k === "revOk") st.revOk = e.target.checked;
    else if (k === "revBy") st.revBy = e.target.value;
    else if (k === "when") st.when = e.target.value;
    else if (e.target.name === "when") { st.sched = e.target.value === "later"; drawPub(); drawTop(); }
    else if (pageChange(e.target)) return;
    else if (pubChange(e.target)) return;
    changed();
  });
  body.addEventListener("paste", (e) => {
    if (locked) return;
    if (e.target.closest && e.target.closest(".bk-codeedit")) return;   // the HTML box pastes as it is
    e.preventDefault();
    const host = e.target.nodeType === 1 ? e.target : e.target.parentElement;
    if (host && host.closest(".bk-btn,.bk-q")) {   // one line: words only
      document.execCommand("insertText", false, e.clipboardData.getData("text/plain").replace(/\s+/g, " ").trim());
      changed();
      return;
    }
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    document.execCommand("insertHTML", false, html ? cleanHtml(html) : textToHtml(text));
    changed();
  });
  body.addEventListener("drop", (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); showToast("Use the Image button to add images."); } });
  body.addEventListener("dblclick", (e) => {
    const img = e.target.closest("img");
    if (!img || locked || img.closest(".is-raw")) return;
    const alt = prompt("Describe this image (alt text):", img.getAttribute("alt") || "");
    if (alt === null) return;
    img.setAttribute("alt", alt.trim());
    changed();
  });

  const close = () => { if (!dirty() || confirm("Leave without saving your changes?")) shut(); };

  // Before publishing: the problems worth a second look
  function blockers() {
    const out = localChecks().filter((c) => c.tone === "bad").map((c) => c.msg);
    if (!chk || chkSig !== sigOf()) out.push("It hasn't been checked since the last change");
    else openIssues().filter((i) => i.sev === "bad").slice(0, 5).forEach((i) => out.push(i.title));
    return out;
  }
  // An open advertising problem stops publishing, until it's fixed or a clinician says it's fine (✕)
  function adStop() {
    const ad = mustFix();
    if (!ad.length) return false;
    showToast(`Fix the advertising wording first (${ad[0].title}), or press ✕ on it if a clinician says it's fine.`);
    $("proof").scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }
  const needSign = () => {
    if (st.revOk && st.revBy) return false;
    showToast("Tick that a clinician has checked the medical content, and choose who.");
    $("pub").scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  };

  ov.addEventListener("click", async (e) => {
    const cmd = e.target.closest("[data-cmd]");
    if (cmd) { run(cmd.dataset.cmd); return; }
    const use = e.target.closest("[data-use]");
    if (use) { F(use.dataset.use === "title" ? "seoTitle" : "desc").value = use.dataset.text; changed(); return; }
    const kp = e.target.closest("[data-kp]");
    if (kp) { F("focus").value = kp.dataset.kp; changed(); return; }
    const lc = e.target.closest("[data-loc]");
    if (lc) { const x = chk && chk.issues.find((i) => i.id === lc.dataset.loc); if (x) await locate(x); return; }
    const ap = e.target.closest("[data-ap]");
    if (ap) {
      const x = chk && chk.issues.find((i) => i.id === ap.dataset.ap);
      if (x && st.onPage && x.apply && x.apply.kind !== "field") { await applyOnPage(x, ap); return; }
      if (x && applyOne(x)) { x.done = "applied"; chkSig = sigOf(); changed(); drawChecks(); }
      else showToast("Couldn't find those exact words any more. Change it by hand, or check again.");
      return;
    }
    const pk = e.target.closest(".bk-pick");
    if (pk) { if (!locked) pickImage({ media: pk.closest("[data-bk]") }); return; }
    const bu = e.target.closest(".bk-url");
    if (bu) {
      if (locked) return;
      const u = prompt("Where the button goes: a page on your website starting with / (e.g. /contact/), or a full address (https://…)", bu.dataset.url || "/");
      if (u === null) return;
      const v = u.trim();
      if (v && !/^(https?:\/\/|\/|mailto:|tel:)/i.test(v)) { showToast("Start the address with https:// or /"); return; }
      bu.dataset.url = v;
      bu.textContent = v ? `🔗 ${v}` : "Add the link";
      changed();
      return;
    }
    const rc = e.target.closest("[data-rc]");
    if (rc) { rawAction(rc); return; }
    const sk = e.target.closest("[data-skip]");
    if (sk) {
      const x = chk && chk.issues.find((i) => i.id === sk.dataset.skip);
      if (!x) return;
      if (x.group === "Advertising rules") {
        if (!pub) { showToast("Reword it, or leave it for someone who can publish to decide."); return; }
        const ok = await askAllow(x);
        if (!ok) return;
        adOk.push(ok);
        x.allow = ok;
      }
      x.done = "skipped";
      drawChecks();
      return;
    }

    const a = e.target.closest("[data-a]");
    if (!a) return;
    const act = a.dataset.a;
    if (act === "close") close();
    else if (act === "draft") await save({}, "Draft saved");
    else if (act === "review") await save({ status: "pending" }, "Marked ready for review");
    else if (act === "assess") await runAssess();
    else if (act === "applyall") applyAll();
    else if (act === "preview") await openPreview();
    else if (act === "design") await openDesign();
    else if (act === "vundo") await undoPublish();
    else if (act === "linkfind") await linkFind();
    else if (act === "linkapply") await linkApply();
    else if (act === "linkundo") await linkUndo();
    else if (act === "menuadd") await menuAdd(false);
    else if (act === "menurm") await menuRemove();
    else if (act === "copylink") {
      try { await navigator.clipboard.writeText(st.link); showToast("Address copied"); }
      catch { showToast(st.link); }
    }
    else if (act === "suggest") await suggest(a);
    else if (act === "feat") pickImage("featured");
    else if (act === "nofeat") { st.featured = 0; st.featuredUrl = ""; drawFeat(); changed(); }
    else if (act === "publish") {
      if (st.sched && !st.when) { showToast("Choose when to publish it."); return; }
      if (needSign()) return;
      if (!chk || chkSig !== sigOf()) await runAssess();
      if (adStop()) return;
      const b = blockers();
      const when = st.sched ? `Schedule it for ${niceWhen(st.when)}?` : "Publish it on the website now?";
      if (!confirm(b.length ? `${when}\n\nStill to look at:\n• ${b.join("\n• ")}` : when)) return;
      if (await save(st.sched ? { status: "future", date: st.when.replace("T", " "), reviewedBy: st.revBy } : { status: "publish", reviewedBy: st.revBy },
        st.sched ? "Scheduled" : "Published. It's live on the website now.")) await afterPublish();
    } else if (act === "update") {
      const wordsChanged = !locked && toBlocks(body) !== base.content;
      if (wordsChanged && needSign()) return;
      if (wordsChanged) {
        if (!chk || chkSig !== sigOf()) await runAssess();
        if (adStop()) return;
        const b = blockers();
        if (b.length && !confirm(`Update the live post?\n\nStill to look at:\n• ${b.join("\n• ")}`)) return;
      }
      await save(wordsChanged ? { reviewedBy: st.revBy } : {}, "Updated. It's live on the website now.");
    } else if (act === "resched") {
      if (!st.when) { showToast("Choose a time."); return; }
      if (needSign()) return;
      await save({ status: "future", date: st.when.replace("T", " "), reviewedBy: st.revBy }, "New time saved");
    } else if (act === "trash") {
      if (!confirm(`Move this ${noun} to the bin? WordPress keeps it for 30 days: bring it back with Undo in the list, or in WordPress → ${isPage ? "Pages" : "Posts"} → Bin.`)) return;
      try {
        await api("trash", { id: st.id });
        showToast("Moved to the bin");
        if (opts.onTrashed) opts.onTrashed({ ...item, id: st.id, title: val().title || (item && item.title) || "" });
        shut();
      } catch (ex) { showToast(errText(ex)); }
    } else if (act === "unpublish") {
      if (!confirm("Take it off the website? It becomes a draft again, and its address stops working until it's published again.")) return;
      await save({ status: "draft" }, "Unpublished: it's a draft again");
    }
  });

  drawTop(); drawPub(); drawFeat(); drawPreview(); drawChecks(); drawPage();
  (body.contentEditable === "true" && !body.textContent.trim() && !F("title").value ? F("title") : body).focus();
  if (st.onPage) openDesign({ inline: true });   // Elementor: the page itself, inside the editor
  else if (opts.design && item && item.elementor) openDesign();
}

/* ===================== SEO → +New WebContent ===================== */
// Start a blog post or a page, and pick up anything in progress. The editor above opens full screen.
// param "new": a draft from the Advisor (stashPostDraft)

export async function mountNewContent(container, { param = "" } = {}) {
  injectCss();
  const root = document.createElement("section");
  root.className = "np";
  container.replaceChildren(root);
  if (!can("seo.pages")) {
    root.innerHTML = '<div class="state"><strong>Writing for the website needs Website access</strong>Ask an Admin for Website access in Staff → Roles and access.</div>';
    return;
  }
  let items = null;
  root.innerHTML = `
    <div class="np-head"><h3>+New WebContent</h3>
      <p class="muted">Write a blog post or a page, let Claude check it (spelling, the advertising rules, Google, links and what's missing), then publish it to the website.</p></div>
    <div class="np-start">
      <button type="button" class="np-card" data-new="post"><span class="np-ic" aria-hidden="true">✍️</span><b>Blog post</b>
        <small>Treatments, skin concerns and clinic news. Shows on the blog.</small></button>
      <button type="button" class="np-card" data-new="page"><span class="np-ic" aria-hidden="true">📄</span><b>Page</b>
        <small>A new page on the website. It can copy the design of a page you already have.</small></button>
    </div>
    <h4 class="np-h">In progress</h4>
    <div data-role="list"><div class="skeleton" style="height:120px;border-radius:12px"></div></div>`;
  const listBox = root.querySelector('[data-role="list"]');

  function draw() {
    if (!items || !listBox.isConnected) return;
    const list = items.filter((x) => ["draft", "pending", "future"].includes(x.status))
      .sort((a, b) => String(b.modified).localeCompare(String(a.modified))).slice(0, 30);
    const binned = [...gone].map(([id, t]) => `<div class="np-row is-gone"><span>“${esc(t || "(no title)")}” moved to the bin.</span>
      <button type="button" class="lh-btn is-quiet" data-undo="${id}">Undo</button></div>`).join("");
    listBox.innerHTML = list.length || gone.size ? `<div class="np-list">${binned}${list.map((x) => `<div class="np-row">
        <button type="button" class="np-open" data-open="${x.id}">
          <span class="np-type">${x.type === "page" ? "Page" : "Blog post"}</span>
          <span class="np-t"><b>${esc(x.title || "(no title)")}</b><small>${esc(x.status === "future" ? `Scheduled for ${niceWhen(x.date)}` : `Edited ${niceWhen(x.modified)}`)}${
            x.author ? ` · ${esc(x.author)}` : ""}</small></span>
          <span class="ws-pill is-${esc(x.status)}">${esc(STATUS[x.status] || x.status)}</span></button>
        ${x.status === "future" ? '<span class="np-del-sp"></span>'
          : `<button type="button" class="np-del" data-del="${x.id}" title="Move to the bin" aria-label="Move ${esc(x.title || "this draft")} to the bin">${svg("trash", 16)}</button>`}</div>`).join("")}</div>`
      : '<p class="ws-pe-note">Nothing in progress. Start a blog post or a page above.</p>';
  }
  const onSaved = (it) => {
    if (!items) return;
    const i = items.findIndex((x) => x.id === it.id);
    if (i >= 0) items[i] = { ...items[i], ...it }; else items.unshift(it);
    siteP = null;   // a new page can be a parent next time
    draw();
  };
  // Moved to the bin this visit (id → title), so Undo can bring them back
  const gone = new Map();
  const onTrashed = (it) => {
    gone.set(it.id, it.title || "");
    if (items) items = items.filter((x) => x.id !== it.id);
    siteP = null;
    draw();
  };
  const open = (o) => openPostEditor({ ...o, onSaved, onTrashed });
  async function trash(id) {
    const x = (items || []).find((i) => i.id === id);
    if (!x) return;
    if (!confirm(`Move “${x.title || "(no title)"}” to the bin?${x.author ? ` It's by ${x.author}.` : ""} WordPress keeps it for 30 days, and Undo brings it back.`)) return;
    try { await api("trash", { id }); onTrashed(x); showToast("Moved to the bin"); }
    catch (ex) { showToast(errText(ex)); }
  }
  async function restore(id, btn) {
    btn.disabled = true;
    try {
      const r = await api("restore", { id });
      gone.delete(id);
      if (r.item) items.unshift(r.item);
      else items = (await api("list", { fresh: true })).items || [];
      siteP = null;
      draw();
      showToast("Brought back as a draft");
    } catch (ex) { btn.disabled = false; showToast(errText(ex)); }
  }

  root.addEventListener("click", (e) => {
    const del = e.target.closest("[data-del]");
    if (del) { trash(Number(del.dataset.del)); return; }
    const un = e.target.closest("[data-undo]");
    if (un) { restore(Number(un.dataset.undo), un); return; }
    const n = e.target.closest("[data-new]");
    if (n) { open({ type: n.dataset.new }); return; }
    const o = e.target.closest("[data-open]");
    if (o) open({ id: Number(o.dataset.open) });
  });

  if (param === "new") open({ draft: takePostDraft(), type: "post" });
  try { items = (await api("list")).items || []; draw(); }
  catch (err) { listBox.innerHTML = `<div class="state"><strong>Couldn't load what's in progress</strong>${esc(errText(err))}</div>`; }
}

function injectCss() {
  if (document.getElementById("np-css-10")) return;
  ["np-css", "np-css-2", "np-css-3", "np-css-4", "np-css-5", "np-css-6", "np-css-7", "np-css-8", "np-css-9"].forEach((id) => document.getElementById(id)?.remove());
  const s = document.createElement("style");
  s.id = "np-css-10";
  s.textContent = `
.np{max-width:1000px}
.np-head h3{margin:0 0 4px;font-size:18px}
.np-start{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:16px 0 22px}
.np-card{display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:18px;border:1px solid #e5e7eb;border-radius:14px;background:#fff;font:inherit;text-align:left;cursor:pointer;transition:border-color .15s,transform .15s,box-shadow .15s}
.np-card:hover{border-color:#14b8a6;transform:translateY(-1px);box-shadow:0 8px 20px rgba(15,118,110,.08)}
.np-card:focus-visible{outline:2px solid #0f766e;outline-offset:2px}
.np-card b{font-size:16px;color:#0f172a}
.np-card small{font-size:13px;color:#64748b;line-height:1.45}
.np-ic{font-size:22px}
.np-h{margin:0 0 8px;font-size:12px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#94a3b8}
.np-list{border:1px solid #e5e7eb;border-radius:14px;background:#fff;overflow:hidden}
.np-row{display:flex;align-items:center;border-top:1px solid #eef0f3;background:#fff}
.np-row:first-child{border-top:0}
.np-row:hover{background:#f8fafc}
.np-open{flex:1;min-width:0;display:grid;grid-template-columns:90px minmax(0,1fr) auto;gap:12px;align-items:center;padding:11px 6px 11px 14px;border:0;background:none;font:inherit;text-align:left;cursor:pointer}
.np-del{flex:none;display:grid;place-items:center;width:34px;height:34px;margin-right:8px;padding:0;border:0;border-radius:8px;background:none;color:#94a3b8;cursor:pointer;opacity:0;transition:opacity .15s}
.np-row:hover .np-del,.np-del:focus-visible{opacity:1}
.np-del:hover{background:#fee2e2;color:#b91c1c}
.np-del-sp{flex:none;width:42px}
.np-row.is-gone{justify-content:space-between;gap:12px;padding:8px 14px;background:#fffbeb;font-size:13px;color:#92400e}
@media (hover:none){.np-del{opacity:1}}
.np-type{font-size:12px;color:#64748b}
.np-t{display:flex;flex-direction:column;min-width:0}
.np-t b{font-size:14px;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.np-t small{font-size:12px;color:#64748b}
.np-score{display:flex;align-items:center;gap:12px;margin:4px 0 8px}
.np-score strong{display:block;font-size:14px}
.np-score small{font-size:12px;color:#64748b}
.np-ring{width:52px;height:52px;flex:none}
.np-ring circle{fill:none;stroke-width:5}
.np-ring .bg{stroke:#f1f5f9}
.np-ring .fg{stroke-linecap:round;transition:stroke-dasharray .4s}
.np-ring.is-good .fg{stroke:#16a34a}.np-ring.is-ok .fg{stroke:#d97706}.np-ring.is-bad .fg{stroke:#dc2626}
.np-ring text{font-size:14px;font-weight:700;fill:#0f172a}
.np-all{width:100%;margin:0 0 6px}
.np-grp{margin-top:10px}
.np-gh{display:flex;font-size:12px;font-weight:600;color:#475569;margin:0 0 5px}
.np-gh em{margin-left:auto;font-style:normal;font-weight:500;color:#b45309}
.np-gh em.is-done{color:#15803d}
.np-is{display:grid;grid-template-columns:8px minmax(0,1fr) auto;gap:8px;align-items:start;padding:8px 10px;margin:0 0 6px;border:1px solid #e5e7eb;border-radius:10px;background:#fff}
.np-is>i{width:8px;height:8px;border-radius:50%;margin-top:6px}
.np-is.is-bad>i{background:#dc2626}.np-is.is-warn>i{background:#f59e0b}.np-is.is-tip>i{background:#2563eb}
.np-is.is-done{opacity:.6}
.np-is.is-done>i{background:#16a34a}
.np-is b{display:block;font-size:12.5px;font-weight:600;color:#0f172a;line-height:1.4}
.np-is small{display:block;font-size:11.5px;color:#64748b;line-height:1.45;margin-top:2px}
.np-loc{display:block;padding:0;border:0;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer}
.np-loc b{text-decoration:underline dotted #94a3b8;text-underline-offset:3px}
.np-loc:hover b,.np-loc:focus-visible b{color:#0f766e;text-decoration-color:#0f766e}
.np-acts{display:flex;gap:4px;align-items:center}
.np-acts .lh-btn{padding:4px 9px;font-size:12px;min-height:0}
.np-ok{font-size:11.5px;color:#15803d;white-space:nowrap}
.np-pass{margin-top:10px;font-size:12px;color:#64748b}
.np-pass p{margin:6px 0 0;line-height:1.6}
.np-wait{display:flex;gap:8px;align-items:flex-start;font-size:12.5px;color:#475569;line-height:1.5}
.np-spin{width:14px;height:14px;flex:none;margin-top:2px;border:2px solid #ccfbf1;border-top-color:#0f766e;border-radius:50%;animation:npspin .8s linear infinite}
@keyframes npspin{to{transform:rotate(360deg)}}
.ws-pe-body .np-new{background:#dcfce7}
.np-secs{display:flex;flex-direction:column;gap:4px;margin:6px 0 8px}
.np-sec{display:flex;gap:8px;align-items:flex-start;padding:7px 9px;border:1px solid #e5e7eb;border-radius:9px;background:#fff;cursor:pointer}
.np-sec.is-off{opacity:.5}
.np-sec span{display:flex;flex-direction:column;min-width:0}
.np-sec b{font-size:12.5px}
.np-sec small{font-size:11.5px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.np-slot{display:flex;gap:6px;align-items:center;padding:3px 9px;border:1px dashed #cbd5e1;border-radius:8px;font-size:11.5px;color:#64748b;cursor:pointer}
.np-slot.is-on{border-color:#0f766e;background:#f0fdfa;color:#0f766e;font-weight:600}
.np-pv{position:fixed;inset:0;z-index:100;display:flex;flex-direction:column;background:rgba(15,23,42,.92)}
.np-pv-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 14px;background:#fff}
.np-pv-url{font-size:12px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:40ch}
.np-seg{display:inline-flex;padding:3px;border-radius:10px;background:#f1f5f9}
.np-seg button{border:0;background:none;padding:5px 12px;border-radius:8px;font:inherit;font-size:13px;cursor:pointer}
.np-seg button.on{background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.1);font-weight:600}
.np-pv-speed{padding:10px 14px;background:#f8fafc;border-top:1px solid #e5e7eb;font-size:13px;line-height:1.5}
.np-pv-stage{flex:1;min-height:0;display:flex;justify-content:center;padding:16px;overflow:hidden}
.np-pv-frame{background:#fff;overflow:hidden}
.np-pv-frame.is-desk{width:100%;border-radius:8px}
.np-pv-frame.is-mob{width:390px;max-width:100%;height:100%;border:10px solid #0f172a;border-radius:30px}
.np-pv-frame.is-mob iframe{width:100%;height:100%}
.np-pv-frame iframe{display:block;border:0}
.np-pv-note{margin:0;padding:6px 14px 10px;font-size:12px;color:#cbd5e1}
.np-bad{color:#b91c1c}.np-good{color:#15803d}.np-mid{color:#b45309}
.np-nexts{margin:0 0 10px;padding:10px 12px;border:1px solid #bbf7d0;border-radius:12px;background:#f0fdf4}
.np-nexts summary{cursor:pointer;font-size:13px;font-weight:700;color:#14532d}
.np-nexts[open] summary{margin-bottom:6px}
.np-next{display:flex;gap:8px;align-items:flex-start;padding:8px 0;border-top:1px solid #dcfce7}
.np-next:first-of-type{border-top:0}
.np-next>div{flex:1;min-width:0}
.np-next b{display:block;font-size:12.5px;color:#0f172a}
.np-next small{display:block;font-size:11.5px;color:#64748b;line-height:1.45;overflow-wrap:anywhere}
.np-next .lh-btn{flex:none;padding:4px 10px;font-size:12px;min-height:0}
.np-lks{display:flex;flex-direction:column;gap:5px;margin:4px 0 8px}
.np-lk{display:flex;gap:8px;align-items:flex-start;padding:7px 9px;border:1px solid #e5e7eb;border-radius:9px;background:#fff;cursor:pointer}
.np-lk span{display:flex;flex-direction:column;min-width:0}
.np-lk b{font-size:12.5px}
.np-lk small{font-size:11.5px;color:#475569;line-height:1.45}
.np-lk mark{background:#ccfbf1;color:inherit;border-radius:3px;padding:0 2px}
.np-lres{list-style:none;margin:4px 0 6px;padding:0;font-size:12px;line-height:1.6}
.np-lres .is-ok{color:#15803d}.np-lres .is-bad{color:#b45309}
.np-menu{display:flex;flex-direction:column;gap:6px;margin:6px 0 8px}
.np-dv-body{flex:1;min-height:0;display:flex;position:relative}
.np-dv-body .np-pv-stage{flex:1;min-width:0}
.np-dv-st{font-size:12px;color:#64748b;white-space:nowrap}
.np-lib{width:320px;flex:none;background:#fff;border-left:1px solid #e5e7eb;overflow:auto;padding:12px 14px}
.np-lib[hidden]{display:none}
.np-lib-h{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:14px}
.np-lib .fe-input{width:100%;margin:6px 0 10px}
.np-lib-s{display:flex;gap:8px;align-items:flex-start;padding:8px 0;border-top:1px solid #eef0f3}
.np-lib-s>div{flex:1;min-width:0;display:flex;flex-direction:column}
.np-lib-s b{font-size:12.5px}
.np-lib-s small{font-size:11.5px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.np-lib-s .lh-btn{padding:4px 10px;font-size:12px;min-height:0}
@media (max-width:760px){.np-lib{position:absolute;right:0;top:0;bottom:0;width:min(320px,90vw);box-shadow:-8px 0 24px rgba(0,0,0,.15)}}
@media (max-width:640px){.np-open{grid-template-columns:minmax(0,1fr) auto}.np-type{display:none}}
.ws-pe-main.bb-main{padding:0;overflow:visible}
.bb-main>.ws-pe-banner{margin:12px 16px 0}
.bb-wrap{display:grid;grid-template-columns:172px minmax(0,1fr);min-height:calc(100vh - 140px)}
.bb-wrap.is-locked{grid-template-columns:minmax(0,1fr)}
.bb-pal[hidden],.bb-pill[hidden],.bb-hl[hidden],.bb-sel[hidden],.bb-gut[hidden],.bb-bar[hidden],.bb-drop[hidden],.bb-hint[hidden],.bb-fmt[hidden],.bb-slash[hidden]{display:none}
.bb-pal{padding:14px 12px;border-right:1px solid #eef0f3;background:#fff;border-radius:14px 0 0 14px}
.bb-pal-in{position:sticky;top:14px}
.bb-gh{font-size:11px;font-weight:600;color:#94a3b8;margin:14px 2px 6px}
.bb-gh:first-child{margin-top:0}
.bb-tiles{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.bb-tile{display:flex;flex-direction:column;align-items:center;gap:5px;padding:10px 4px 8px;border:1px solid #e5e7eb;border-radius:10px;background:#fff;color:#475569;font-size:11.5px;line-height:1.2;text-align:center;cursor:grab;user-select:none;transition:border-color .15s,background .15s}
.bb-tile svg{color:#0f172a}
.bb-tile:hover,.bb-tile:focus-visible{border-color:#14b8a6;background:#f0fdfa;outline:none}
.bb-tile.is-off{opacity:.4;cursor:not-allowed}
.bb-cv{position:relative;min-width:0;padding:64px 28px 48px;background:#f1f5f9;border-radius:0 14px 14px 0}
.bb-wrap.is-locked .bb-cv{border-radius:14px}
.bb-pill{position:absolute;top:14px;left:50%;transform:translateX(-50%);z-index:4;display:flex;align-items:center;gap:2px;padding:3px;border:1px solid #e5e7eb;border-radius:999px;background:#fff}
.bb-pill span{display:flex;gap:2px}
.bb-pill button{display:grid;place-items:center;width:32px;height:30px;min-height:0;padding:0;border:0;border-radius:999px;background:none;color:#64748b;cursor:pointer}
.bb-pill button:hover{background:#f1f5f9;color:#0f172a}
.bb-pill button.on{background:#e2e8f0;color:#0f172a}
.bb-pill>i{width:1px;height:16px;margin:0 3px;background:#e5e7eb}
.bb-page{position:relative;max-width:860px;margin:0 auto;padding:30px 44px 40px 66px;border:1px solid #e5e7eb;border-radius:14px;background:#fff;transition:max-width .2s}
.bb-page .ws-pe-title{margin-bottom:16px}
.bb-stage{position:relative}
.bb-wrap.is-outl .ws-pe-body>*{outline:1px dashed #cbd5e1;outline-offset:4px}
.bb-hl,.bb-sel{position:absolute;z-index:2;pointer-events:none;border-radius:8px}
.bb-hl{border:1.5px solid #99f6e4}
.bb-sel{border:2px solid #0d9488}
.bb-hl span,.bb-sel span{position:absolute;top:-10px;left:10px;padding:1px 7px;border-radius:6px;font-size:10.5px;font-weight:600;line-height:16px;white-space:nowrap}
.bb-hl span{background:#ccfbf1;color:#115e59}
.bb-sel span{background:#0d9488;color:#fff}
.bb-gut{position:absolute;z-index:3;display:flex;align-items:center;justify-content:flex-end;width:50px;padding-right:6px}
.bb-gut button,.bb-grip{display:grid;place-items:center;width:20px;height:24px;min-height:0;padding:0;border:0;border-radius:5px;background:none;color:#94a3b8;cursor:pointer}
.bb-grip{cursor:grab}
.bb-gut button:hover,.bb-grip:hover{background:#e2e8f0;color:#0f172a}
.bb-bar{position:absolute;z-index:4;display:flex;gap:1px;padding:2px;border:1px solid #e2e8f0;border-radius:9px;background:#fff;box-shadow:0 2px 8px rgba(15,23,42,.08)}
.bb-bar button{display:grid;place-items:center;width:28px;height:26px;min-height:0;padding:0;border:0;border-radius:7px;background:none;color:#475569;cursor:pointer}
.bb-bar button:hover{background:#f1f5f9;color:#0f172a}
.bb-bar button.on{background:#fef3c7;color:#92400e}
.bb-bar button[data-bb="rm"]:hover{background:#fee2e2;color:#b91c1c}
.bb-drop{position:absolute;left:-8px;right:-8px;z-index:3;height:3px;border-radius:2px;background:#2563eb;pointer-events:none}
.bb-hint{position:absolute;z-index:1;color:#94a3b8;pointer-events:none}
.bb-fmt{position:absolute;z-index:5;display:flex;align-items:center;gap:1px;padding:3px;border-radius:10px;background:#0f172a;box-shadow:0 6px 18px rgba(15,23,42,.25)}
.bb-fmt button{display:grid;place-items:center;height:28px;min-width:28px;min-height:0;padding:0 8px;border:0;border-radius:7px;background:none;color:#fff;font:inherit;font-size:12.5px;cursor:pointer}
.bb-fmt button:hover{background:rgba(255,255,255,.14)}
.bb-fmt>i{width:1px;height:16px;margin:0 3px;background:rgba(255,255,255,.2)}
.bb-slash{position:absolute;z-index:5;display:flex;flex-direction:column;width:220px;max-height:300px;overflow:auto;padding:5px;border:1px solid #e2e8f0;border-radius:12px;background:#fff;box-shadow:0 10px 28px rgba(15,23,42,.14)}
.bb-slash button{display:flex;align-items:center;gap:10px;min-height:0;padding:7px 9px;border:0;border-radius:8px;background:none;font:inherit;font-size:13px;color:#0f172a;text-align:left;cursor:pointer}
.bb-slash button.on,.bb-slash button:hover{background:#f1f5f9}
.bb-slash svg{color:#475569}
.ws-pe-body>.dpc-hide-phone{border-left:3px solid #fcd34d;padding-left:9px}
.bb-page.is-mob .ws-pe-body>.dpc-hide-phone{opacity:.35}
.ws-pe-body .bk{margin:16px 0}
.bk-cols,.bk-media{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}
.bb-page.is-tab .bk-cols,.bb-page.is-mob .bk-cols,.bb-page.is-mob .bk-media{grid-template-columns:minmax(0,1fr)}
.bk-cell{min-height:44px;padding:4px 10px;border:1px dashed #cbd5e1;border-radius:8px;outline:none}
.bk-cell:focus-within{border-color:#14b8a6;background:#f8fffd}
.bk-img{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:130px;padding:10px;border:1.5px dashed #cbd5e1;border-radius:10px;background:#f8fafc;color:#64748b;font-size:12.5px;text-align:center}
.bk-img img{max-width:100%;border-radius:8px}
.bk-btnrow{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.bk-btn{display:inline-block;min-width:80px;padding:9px 18px;border-radius:8px;background:#0f766e;color:#fff;font-weight:600;outline:none}
.bk-btn:focus{box-shadow:0 0 0 3px #99f6e4}
.bk-url{font-size:12px}
.bk-faq{padding:8px 0;border-top:1px solid #e5e7eb;border-bottom:1px solid #e5e7eb}
.bk-faq .bk-q{margin-bottom:6px;padding:4px 10px;border:1px dashed transparent;border-radius:8px;font-weight:700;outline:none}
.bk-faq .bk-q:focus{border-color:#14b8a6}
.bk [data-ph]:empty::before{content:attr(data-ph);color:#94a3b8}
.bk.is-raw{border:1px solid #e2e8f0;border-radius:10px;background:#fff;overflow:hidden}
.bk-raw-h{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 10px;background:#f8fafc;border-bottom:1px solid #eef0f3;font-size:12px;color:#64748b}
.bk-raw-h b{color:#0f172a;font-size:12px}
.bk-raw-h span{flex:1;min-width:140px}
.bk-raw-h .lh-btn{padding:3px 9px;font-size:12px;min-height:0}
.bk-raw-view{padding:10px 14px;max-height:420px;overflow:auto}
.bk-raw-view a{pointer-events:none}
.bk-raw-view table{border-collapse:collapse;width:100%;font-size:13px}
.bk-raw-view td,.bk-raw-view th{border:1px solid #e2e8f0;padding:5px 8px;text-align:left;vertical-align:top}
.bk-raw-view img{max-width:100%;height:auto}
.bk-raw-view .bk-embed{display:flex;align-items:center;justify-content:center;min-height:90px;border:1px dashed #cbd5e1;border-radius:8px;background:#f8fafc;color:#64748b;font-size:12.5px}
.bk-raw-view:empty::before{content:"Nothing to show here: it may be a form, a script or a setting.";color:#94a3b8;font-size:12.5px}
.bk-codeview{margin:0;padding:10px 14px;max-height:420px;overflow:auto;background:#0f172a;color:#e2e8f0;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
.bk-codeview .hc-t{color:#7dd3fc}.bk-codeview .hc-a{color:#fcd34d}.bk-codeview .hc-v{color:#86efac}.bk-codeview .hc-c{color:#94a3b8;font-style:italic}
.bk-codeedit{display:block;width:100%;min-height:220px;max-height:60vh;padding:10px 14px;border:0;background:#0f172a;color:#e2e8f0;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;resize:vertical;outline:none;box-sizing:border-box}
.np-dv-live{padding:8px 14px;background:#fffbeb;border-top:1px solid #fde68a;color:#92400e;font-size:13px}
.np-dv-live[hidden]{display:none}
.np-dv-acts{display:inline-flex;gap:6px}
.np-dv.is-inline{display:flex;flex-direction:column;height:calc(100vh - 110px);min-height:460px;margin:12px 16px 16px;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;background:#1e293b}
@media (min-width:1000px){.np-dv.is-inline{position:sticky;top:72px;z-index:3}.ws-pe-main:has(> .np-dv.is-inline){align-self:stretch}}
.np-dv.is-inline.is-full{position:fixed;inset:0;z-index:100;margin:0;top:0!important;height:auto!important;border:0;border-radius:0}
.np-dv.is-inline .np-pv-stage{padding:12px}
@media (max-width:900px){.bb-wrap{grid-template-columns:minmax(0,1fr)}.bb-pal{border-right:0;border-bottom:1px solid #eef0f3;border-radius:14px 14px 0 0}.bb-pal-in{position:static}.bb-tiles{grid-template-columns:repeat(auto-fill,minmax(84px,1fr))}.bb-cv{padding:60px 12px 32px;border-radius:0 0 14px 14px}.bb-page{padding:22px 16px 28px 52px}}`;
 document.head.appendChild(s);
}
// SEO → Website: every page and blog post on the website, with how each one shows in Google.
// Read and saved through Apps Script (action "wordpress"), which talks to the Dermedica Portal Connector plugin.
// Changes go live straight away, and each one is added to the Change log.
// Fix it: Claude suggests titles and descriptions from the page's text and its Google searches, checked against the advertising rules.
import { callApi } from "./appointments.js";
import { can } from "./perms.js";
import { showToast } from "./utils.js";
import { openPostEditor } from "./seo-post.js?v=9";
import { db, auth } from "./firebase-config.js";
import { collection, getDocs } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SITE = "Dermedica";
const LIM = { title: [30, 60], desc: [120, 160] };
const TYPE = { page: "Page", post: "Blog post" };
const STATUS = { publish: "Published", draft: "Draft", pending: "Pending review", private: "Private", future: "Scheduled" };
const STATUSES = [["publish", "Published"], ["draft", "Drafts"], ["future", "Scheduled"], ["private", "Private"], ["all", "Everything"]];
const CHECKS = [
  ["", "All"], ["attn", "Needs attention"], ["no-desc", "No description"], ["title-long", "Title too long"],
  ["desc-long", "Description too long"], ["desc-short", "Description too short"], ["no-focus", "No focus keyphrase"],
  ["noindex", "Hidden from Google"],
];
const PAGE = 100;

let cache = null;   // { items, at }: kept while you move between SEO tabs
let info = null;    // the plugins on the site (whether redirects work)

async function api(op, data = {}) {
  const r = await callApi({ action: "wordpress", op, ...data });
  if (r && r.problem) throw new Error(r.problem);
  return r;
}
const errText = (err) => (err && err.code === "FORBIDDEN"
  ? "You don't have access to do that. Ask an Admin for Website access in Staff → Roles and access."
  : (err && err.message) || "Something went wrong. Try again.");

/** A Fix it button for Site health, Tasks or anywhere in SEO. what: "title", "desc" or "both" */
export function fixItHtml(path, what = "both", target = "") {
  return `<button type="button" class="seo-btn ws-fixit" data-wsfix="${esc(`${path}|${what}|${target}`)}" title="Open the page with suggestions written">✨ Fix it</button>`;
}

/* ---------- SEO details ---------- */
const aio = (it) => (it.seo && (it.seo.aioseo || it.seo.yoast)) || {};
const live = (it) => (it.seo && it.seo.live) || {};
const fillTags = (s, title) => String(s || "").replace(/#post_title/g, title).replace(/#separator_sa/g, "-")
  .replace(/#site_title/g, SITE).replace(/#\w+/g, "").replace(/\s+/g, " ").trim();
// The title Google gets when the SEO title is blank: the page title plus the site's ending (" - Dermedica")
function defaultTitle(it, pageTitle) {
  const l = live(it).title || "";
  const suffix = !aio(it).title && it.title && l.startsWith(it.title) ? l.slice(it.title.length) : ` - ${SITE}`;
  return `${pageTitle}${suffix}`;
}
const seoTitle = (it) => live(it).title || (aio(it).title ? fillTags(aio(it).title, it.title) : defaultTitle(it, it.title));

function checksOf(it) {
  const a = aio(it);
  const t = seoTitle(it).length;
  const d = (a.description || "").length;
  const out = [];
  if (t > LIM.title[1]) out.push(["title-long", "Title may be cut off", "warn"]);
  if (!d) out.push(["no-desc", "No description", "bad"]);
  else if (d > LIM.desc[1]) out.push(["desc-long", "Description may be cut off", "warn"]);
  else if (d < LIM.desc[0]) out.push(["desc-short", "Short description", "info"]);
  if (!a.focus) out.push(["no-focus", "No focus keyphrase", "info"]);
  if (a.noindex) out.push(["noindex", "Hidden from Google", "bad"]);
  return out;
}
const hasCheck = (it, k) => (k === "attn" ? checksOf(it).some((c) => c[2] !== "info") : checksOf(it).some((c) => c[0] === k));
// What Fix it should write for this page: "title", "desc", "both" or "" (nothing to fix)
function fixOf(it) {
  const c = checksOf(it).map((x) => x[0]);
  const t = c.includes("title-long");
  const d = c.some((k) => ["no-desc", "desc-long", "desc-short"].includes(k));
  return t && d ? "both" : t ? "title" : d ? "desc" : "";
}

/* ---------- Small helpers ---------- */
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const slugify = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
const niceDate = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
};
const lenTag = (n, [lo, hi], none = "None") => (!n ? `<span class="ws-len is-bad">${none}</span>`
  : `<span class="ws-len is-${n > hi ? "warn" : n < lo ? "info" : "good"}" title="${n} characters">${n}</span>`);
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "dermedica.com.au"; } };
const prefixOf = (it) => (/\?/.test(it.path || "") ? "/" : String(it.path || "/").replace(/[^/]+\/?$/, "") || "/");
const normPath = (s) => String(s || "").replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase() || "/";
const countClass = (n, [lo, hi]) => `ws-count is-${n > hi ? "warn" : n < lo ? "info" : "good"}`;

/* ---------- Pages the portal links to (Task Manager and the Before/After Gallery) ---------- */
const USE_KINDS = {
  tx: { label: "Treatment info", tip: "Task Manager → Treatment information" },
  pre: { label: "Pre-treatment", tip: "Task Manager → Treatment information (pre-treatment link)" },
  ac: { label: "Aftercare", tip: "Task Manager → aftercare" },
  gl: { label: "Gallery", tip: "Before/After Gallery → Treatment info (Settings → Treatment information)" },
};
const USE_ORDER = Object.keys(USE_KINDS);
let uses = null;   // Map: page address → { tx, pre, ac, gl: [names] }. null until read.

// Reads every link the portal uses. A list this person can't read is skipped.
async function loadUses() {
  const site = cache && cache.items.length ? hostOf(cache.items[0].link) : "";
  const m = new Map();
  const add = (kind, link, name) => {
    const url = String(link || "").trim();
    if (!/^https?:\/\/\S+$/i.test(url) || (site && hostOf(url) !== site)) return;
    const k = normPath(url);
    const x = m.get(k) || { tx: [], pre: [], ac: [], gl: [] };
    if (name && !x[kind].includes(name)) x[kind].push(name);
    m.set(k, x);
  };
  const [cfg, ac, gl] = await Promise.all([
    getDocs(collection(db, "TREATMENT-CONFIGURATIONS")).catch((e) => { console.warn("Treatment information not read:", e); return null; }),
    import("./task-sources.js").then((x) => x.loadSource("aftercare")).catch((e) => { console.warn("Aftercare Bank not read:", e); return []; }),
    import("./treatment-cards-api.js").then((x) => x.listTreatments()).catch((e) => { console.warn("Treatment library not read:", e); return []; }),
  ]);
  // Each web address on a treatment: a pre-treatment or aftercare field by its name, otherwise its information page
  if (cfg) {
    cfg.forEach((d) => {
      const x = d.data() || {};
      const name = String(x["Treatment Name"] || x.name || x.Name || d.id).trim();
      Object.entries(x).forEach(([key, v]) => {
        if (typeof v !== "string") return;
        const kind = /\bpre[\s_-]?(treat|care|proc|app|consult)|before|prep/i.test(key) ? "pre"
          : /after|post[\s_-]?(treat|care|proc)/i.test(key) ? "ac" : "tx";
        add(kind, v, name);
      });
    });
  }
  (ac || []).forEach((o) => add("ac", o.link, o.label));
  (gl || []).filter((t) => !t.archived).forEach((t) => add("gl", t.url, t.name));
  return m;
}
const usesOf = (it) => (uses ? uses.get(normPath(it.path)) || null : null);
const usedFor = (it, k) => {
  const u = usesOf(it);
  const any = !!u && USE_ORDER.some((x) => u[x].length);
  if (k === "none") return !any;
  return !!u && (k === "any" ? any : !!(u[k] && u[k].length));
};
const useText = (it) => {
  const u = usesOf(it);
  return u ? USE_ORDER.filter((k) => u[k].length).map((k) => `${USE_KINDS[k].label} ${u[k].join(" ")}`).join(" ") : "";
};
const useBadges = (it) => {
  const u = usesOf(it);
  return u ? USE_ORDER.filter((k) => u[k].length).map((k) =>
    `<span class="ws-badge ws-use is-${k}" title="${esc(`${USE_KINDS[k].tip}: ${u[k].join(", ")}`)}">${esc(USE_KINDS[k].label)}</span>`).join("") : "";
};
const useLine = (it) => {
  const u = usesOf(it);
  const parts = u ? USE_ORDER.filter((k) => u[k].length).map((k) => `<b>${esc(USE_KINDS[k].label)}</b> (${esc(u[k].join(", "))})`) : [];
  return parts.length ? `<p class="ws-uses">Used in the portal: ${parts.join(" · ")}</p>` : "";
};

/* ---------- Where each page stands in Google (Search Console, last 28 days) ---------- */
let ranks = null;   // Map: page address → { p: position, c: clicks, i: times seen, pp: position the 28 days before, q: top search, qp }
let rankNote = "", rankPeriod = "";
async function loadRanks(fresh) {
  try {
    const r = await api("ranks", { fresh: !!fresh });
    if (!r || !r.pages) throw new Error("Apps Script didn't answer with Google's numbers. Deploy a new version of the script.");
    ranks = new Map(Object.entries(r.pages));
    rankNote = r.note || "";
    rankPeriod = r.period || "";
  } catch (e) {
    console.warn("Google positions not read:", e);
    ranks = new Map();
    rankNote = `Google's numbers couldn't be read: ${errText(e)}`;
  }
}
// Published pages only (a draft's address is "/?page_id=…", which would look like the home page)
const rankOf = (it) => (ranks && it.status === "publish" ? ranks.get(normPath(it.path)) || null : null);
const posTxt = (p) => String(Math.max(1, Math.round(p)));
const nice = (n) => (n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const rankTest = (it, v) => {
  const r = rankOf(it);
  if (v === "none") return !r || !r.i;
  if (!r || !r.i) return false;
  if (v === "top3") return r.p <= 3;
  if (v === "p1") return r.p <= 10;
  if (v === "p2") return r.p > 10 && r.p <= 20;
  if (v === "low") return r.p > 20;
  const d = r.pp == null ? 0 : r.pp - r.p;   // more than 0: moved up
  if (v === "up") return d >= 1;
  if (v === "down") return d <= -1;
  return true;
};
function rankCell(it) {
  if (it.status !== "publish") return '<span class="muted">—</span>';
  if (!ranks) return '<span class="muted">…</span>';
  const r = rankOf(it);
  if (!r || !r.i) return '<span class="ws-rk is-none" title="Not seen in Google searches in the last 28 days">Not seen</span>';
  const band = r.p <= 3 ? "top" : r.p <= 10 ? "p1" : r.p <= 20 ? "p2" : "low";
  const d = r.pp == null ? null : r.pp - r.p;
  const mv = d == null ? '<small class="ws-rk-mv is-new" title="Not seen in the 28 days before">New</small>'
    : Math.abs(d) < 1 ? "" : `<small class="ws-rk-mv is-${d > 0 ? "up" : "down"}" title="Was #${posTxt(r.pp)} in the 28 days before">${
      d > 0 ? "▲" : "▼"} ${Math.round(Math.abs(d))}</small>`;
  return `<span class="ws-rk is-${band}" title="Average position ${r.p} in Google searches, last 28 days">#${posTxt(r.p)}</span>${mv}
    <small class="ws-rk-n">${nice(r.c)} click${r.c === 1 ? "" : "s"} · ${nice(r.i)} seen</small>${r.q
      ? `<small class="ws-rk-q" title="The search it's seen for most: “${esc(r.q)}”, average position ${r.qp}">“${esc(cut(r.q, 30))}” #${posTxt(r.qp)}</small>` : ""}`;
}

/* ---------- Who changed each page last, and when (so two people don't work on the same page) ---------- */
let edits = null;   // Map: page id → { at, by, what, src: "p" from the portal · "w" in WordPress or Elementor }
async function loadEdits() {
  try { const r = await api("edits"); edits = new Map(Object.entries(r.edits || {})); }
  catch (e) { console.warn("Who changed what not read:", e); edits = new Map(); }
}
// The newest of the portal's record and the page's own last save (WordPress saves reach the record each night)
function lastEdit(it) {
  const r = edits ? edits.get(String(it.id)) || null : null;
  const wp = Date.parse(String(it.modified || "").replace(" ", "T")) || 0;
  if (wp && (!r || wp > r.at + 120000)) return { at: wp, by: it.editedBy || "", what: r ? (it.elementor ? "In Elementor" : "In WordPress") : "", src: "w" };
  return r;
}
const whenTxt = (ms) => {
  const d = new Date(ms), now = new Date(), mins = Math.round((now - d) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 864e5);
  const time = d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
  if (diff === 0) return `Today, ${time}`;
  if (diff === 1) return `Yesterday, ${time}`;
  return d.toLocaleDateString("en-AU", diff > 300 ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" });
};
function editedCell(it) {
  const e = lastEdit(it);
  if (!e) return '<span class="muted">—</span>';
  const who = [e.by, e.what].filter(Boolean).join(" · ");
  return `<span class="ws-ed${Date.now() - e.at < 864e5 ? " is-fresh" : ""}" title="${esc(new Date(e.at).toLocaleString("en-AU"))}">${esc(whenTxt(e.at))}</span>${
    who ? `<small class="ws-ed-by" title="${esc(who)}">${esc(cut(who, 40))}</small>` : ""}`;
}

/* ---------- Sorting and column filters ---------- */
let keep = null;   // sort and filters, kept while you move between SEO tabs
const DEF = { type: "", status: "publish", rank: "", use: "", title: "", desc: "", focus: "", edited: "" };
const titleBand = (it) => { const n = seoTitle(it).length; return n > LIM.title[1] ? "long" : n < LIM.title[0] ? "short" : "good"; };
const descBand = (it) => { const n = (aio(it).description || "").length; return !n ? "none" : n > LIM.desc[1] ? "long" : n < LIM.desc[0] ? "short" : "good"; };
const daysAgo = (s) => { const t = Date.parse(s || ""); return isNaN(t) ? Infinity : (Date.now() - t) / 864e5; };
const FUNNEL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8.5V19l-4 2v-7.5z"/></svg>';

// dir: which way the first click sorts (1 = A to Z / smallest first, -1 = largest or newest first)
const COLS = [
  { key: "page", label: "Page", f: "type", dir: 1, get: (it) => (it.title || "").toLowerCase() || null },
  { key: "status", label: "Status", f: "status", dir: 1, get: (it) => STATUS[it.status] || it.status },
  { key: "rank", label: "In Google", f: "rank", dir: 1, get: (it) => { const r = rankOf(it); return r && r.i ? r.p : null; } },
  { key: "google", label: "How it shows in Google", f: "title", dir: -1, get: (it) => seoTitle(it).length },
  { key: "desc", label: "Description", f: "desc", dir: 1, get: (it) => (aio(it).description || "").length },
  { key: "focus", label: "Focus keyphrase", f: "focus", dir: 1, sm: true, get: (it) => (aio(it).focus || "").toLowerCase() || null },
  { key: "use", label: "In the portal", f: "use", dir: 1, sm: true,
    get: (it) => { const u = usesOf(it); const i = u ? USE_ORDER.findIndex((k) => u[k].length) : -1; return i < 0 ? null : i; } },
  { key: "edited", label: "Last changed", f: "edited", dir: -1, sm: true, get: (it) => { const e = lastEdit(it); return e ? e.at : null; } },
];

// all: the option that means "no filter"
const FILTERS = {
  type: { all: "", opts: [["", "Pages and blog posts"], ["page", "Pages"], ["post", "Blog posts"]], test: (it, v) => it.type === v },
  status: { all: "all", opts: STATUSES, test: (it, v) => it.status === v },
  rank: { all: "", opts: [["", "Any"], ["top3", "Top 3"], ["p1", "Page 1 (1 to 10)"], ["p2", "Page 2 (11 to 20)"],
    ["low", "Lower than 20"], ["none", "Not seen in Google"], ["up", "Moved up"], ["down", "Moved down"]], test: rankTest },
  title: { all: "", opts: [["", "Any length"], ["good", "Good length (30 to 60)"], ["long", "Too long (over 60)"],
    ["short", "Short (under 30)"], ["default", "Uses the default title"]],
    test: (it, v) => (v === "default" ? !aio(it).title : titleBand(it) === v) },
  desc: { all: "", opts: [["", "Any"], ["none", "No description"], ["short", "Short (under 120)"],
    ["good", "Good length (120 to 160)"], ["long", "Too long (over 160)"]], test: (it, v) => descBand(it) === v },
  focus: { all: "", opts: [["", "Any"], ["set", "Has a focus keyphrase"], ["none", "No focus keyphrase"]],
    test: (it, v) => (v === "set" ? !!aio(it).focus : !aio(it).focus) },
  use: { all: "", opts: [["", "Used or not"], ["any", "Used in the portal"], ["none", "Not used in the portal"],
    ...USE_ORDER.map((k) => [k, USE_KINDS[k].label])], test: (it, v) => usedFor(it, v) },
  edited: { all: "", opts: [["", "Any time"], ["1", "In the last 24 hours"], ["7", "In the last 7 days"], ["30", "In the last 30 days"],
    ["90", "In the last 3 months"], ["old", "More than a year ago"]],
    test: (it, v) => {
      const e = lastEdit(it);
      const d = e ? (Date.now() - e.at) / 864e5 : Infinity;
      return v === "old" ? d > 365 : d <= +v;
    } },
};
const filterLabel = (fk, v) => (FILTERS[fk].opts.find((o) => o[0] === v) || [])[1] || "";

/* ===================== The list ===================== */

export async function mountSeoSite(container, { param = "", priorityInfo = [] } = {}) {
  // Page owners (Settings → ★ Priority pages). Published pages only.
  const owners = new Map((Array.isArray(priorityInfo) ? priorityInfo : []).filter((x) => x && x.path && x.owner)
    .map((x) => [normPath(x.path), { id: x.owner, name: x.ownerName || "Someone" }]));
  const ownerOf = (it) => (it.status === "publish" ? owners.get(normPath(it.path)) || null : null);
  const otherOwner = (it) => { const o = ownerOf(it); return o && o.id !== (auth.currentUser?.uid || "") ? o : null; };
  
  const root = document.createElement("section");
  root.className = "ws";
  container.replaceChildren(root);
  const edit = can("seo.pages");
  const pub = can("seo.publish");
  const st = { ...DEF, q: "", chk: "", sort: { key: "", dir: 1 }, ...(keep || {}), n: PAGE };

  if (!info) api("info").then((r) => { info = r; }).catch(() => { info = {}; });
  root.innerHTML = '<div class="skeleton" style="height:320px;border-radius:14px"></div>';
  try { if (!cache) await load(false); }
  catch (err) {
    console.error("Website pages failed:", err);
    root.innerHTML = `<div class="state"><strong>Couldn't load the website's pages</strong>${esc(errText(err))}</div>`;
    return;
  }
  if (!root.isConnected) return;

  async function load(fresh) {
    const r = await api("list", { fresh });
    cache = { items: r.items || [], at: r.at || new Date().toISOString() };
  }

  root.innerHTML = `
    <div class="ws-top">
      <div><h3>Website pages and posts</h3>
        <p class="muted">How each page shows in Google. Changes go live on the website straight away, and are added to the Change log.</p></div>
      <div class="ws-acts"><small class="muted" data-role="at"></small>
        <button type="button" class="lh-btn is-quiet" data-act="refresh">Refresh</button>
        ${edit ? '<button type="button" class="lh-btn is-primary" data-act="newpost">+New WebContent</button>' : ""}</div>
    </div>
    <div class="ws-tools">
      <input type="search" class="fe-input" data-role="q" placeholder="Search a title or address" aria-label="Search" />
      <select class="fe-input" data-role="type" aria-label="Type">
        <option value="">Pages and blog posts</option><option value="page">Pages</option><option value="post">Blog posts</option></select>
      <select class="fe-input" data-role="status" aria-label="Status">${STATUSES.map(([v, l]) =>
        `<option value="${v}"${v === st.status ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>
      <select class="fe-input" data-role="use" aria-label="Used in the portal">
        <option value="">Used in the portal or not</option>
        <option value="any">Used in the portal</option>
        <option value="none">Not used in the portal</option>
        ${USE_ORDER.map((k) => `<option value="${k}">${esc(USE_KINDS[k].label)}</option>`).join("")}</select>
    </div>
    <div class="ws-rank-sum" data-role="ranksum"></div>
    <div class="ws-chips" data-role="chips" role="group" aria-label="Show"></div>
    <div data-role="body"></div>`;
  const $ = (r) => root.querySelector(`[data-role="${r}"]`);
  $("q").value = st.q;

  // skip: leave one column's filter out (for the counts in that column's menu)
  const pool = (skip = "") => cache.items.filter((it) =>
    Object.keys(FILTERS).every((k) => k === skip || st[k] === FILTERS[k].all || FILTERS[k].test(it, st[k]))
    && (!st.q || `${it.title} ${it.path} ${seoTitle(it)} ${aio(it).focus || ""} ${useText(it)} ${(lastEdit(it) || {}).by || ""}`.toLowerCase().includes(st.q)));

  const narrowed = () => !!(st.q || st.chk || Object.keys(DEF).some((k) => st[k] !== DEF[k]));

  function sortRows(rows) {
    const c = COLS.find((x) => x.key === st.sort.key);
    if (!c) return rows;
    const d = st.sort.dir;
    return rows.map((it, i) => ({ it, i, v: c.get(it) })).sort((A, B) => {
      if (A.v == null && B.v == null) return A.i - B.i;
      if (A.v == null) return 1;   // empty always last
      if (B.v == null) return -1;
      const r = typeof A.v === "string" ? A.v.localeCompare(B.v) : A.v - B.v;
      return r * d || A.i - B.i;
    }).map((x) => x.it);
  }

  /* ----- A column's filter menu ----- */
  let pop = null;
  const onOut = (e) => {
    if (pop && !pop.el.contains(e.target) && !(e.target.closest && e.target.closest(`[data-colf="${pop.key}"]`))) closePop();
  };
  const onScroll = (e) => { if (pop && !(e.target instanceof Node && pop.el.contains(e.target))) closePop(); };
  function closePop() {
    if (!pop) return;
    const b = root.querySelector(`[data-colf="${pop.key}"]`);
    if (b) b.setAttribute("aria-expanded", "false");
    pop.el.remove();
    pop = null;
    document.removeEventListener("pointerdown", onOut, true);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", closePop);
    window.removeEventListener("hashchange", closePop);
  }
  function openPop(btn, fk) {
    const same = pop && pop.key === fk;
    closePop();
    if (same) return;
    const F = FILTERS[fk];
    const base = pool(fk).filter((it) => !st.chk || hasCheck(it, st.chk));
    const el = document.createElement("div");
    el.className = "ws-pop";
    el.setAttribute("role", "menu");
    el.innerHTML = `<p class="ws-pop-h">${esc(COLS.find((c) => c.f === fk).label)}</p>` + F.opts.map(([v, l]) => {
      const n = ((fk === "use" && !uses) || (fk === "rank" && !ranks)) && v ? "…" : v === F.all ? base.length : base.filter((it) => F.test(it, v)).length;
      const on = st[fk] === v;
      return `<button type="button" role="menuitemradio" aria-checked="${on}" class="ws-pop-o${on ? " is-on" : ""}${n === 0 && !on ? " is-zero" : ""}" data-v="${esc(v)}">
        <span class="ws-pop-tick" aria-hidden="true">${on ? "✓" : ""}</span><span>${esc(l)}</span><em>${n}</em></button>`;
    }).join("");
    document.body.appendChild(el);
    const r = btn.getBoundingClientRect();
    el.style.top = `${Math.max(8, Math.min(r.bottom + 6, innerHeight - el.offsetHeight - 8))}px`;
    el.style.left = `${Math.max(8, Math.min(r.left - 12, innerWidth - el.offsetWidth - 8))}px`;
    btn.setAttribute("aria-expanded", "true");
    pop = { el, key: fk };
    el.addEventListener("click", (e) => {
      const o = e.target.closest("[data-v]");
      if (!o) return;
      st[fk] = o.dataset.v;
      st.n = PAGE;
      closePop();
      drawBody();
      const b = root.querySelector(`[data-colf="${fk}"]`);
      if (b) b.focus();
    });
    el.addEventListener("keydown", (e) => {
      const items = [...el.querySelectorAll("button")];
      const i = items.indexOf(document.activeElement);
      if (e.key === "Escape") {
        e.preventDefault();
        closePop();
        const b = root.querySelector(`[data-colf="${fk}"]`);
        if (b) b.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
      }
    });
    document.addEventListener("pointerdown", onOut, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", closePop);
    window.addEventListener("hashchange", closePop);
    (el.querySelector(".is-on") || el.querySelector("button")).focus();
  }

  const thHtml = (c) => {
    const on = st.sort.key === c.key;
    const act = c.f && st[c.f] !== FILTERS[c.f].all;
    const lbl = c.label.toLowerCase();
    return `<th class="ws-th${c.sm ? " ws-hide-sm" : ""}${on ? " is-sorted" : ""}" aria-sort="${on ? (st.sort.dir > 0 ? "ascending" : "descending") : "none"}"><span class="ws-th-in">
      <button type="button" class="ws-th-sort" data-sort="${c.key}" title="Sort by ${esc(lbl)}">${esc(c.label)}<span class="ws-th-ar" aria-hidden="true">${on ? (st.sort.dir > 0 ? "▲" : "▼") : "↕"}</span></button>
      ${c.f ? `<button type="button" class="ws-th-f${act ? " is-on" : ""}" data-colf="${c.f}" aria-haspopup="menu" aria-expanded="false"
        aria-label="Filter by ${esc(lbl)}" title="${esc(act ? `Showing: ${filterLabel(c.f, st[c.f])}` : `Filter by ${lbl}`)}">${FUNNEL}</button>` : ""}</span></th>`;
  };

  const rowHtml = (it) => {
    const a = aio(it);
    const t = seoTitle(it);
    return `<tr data-id="${it.id}" tabindex="0">
      <td><strong>${esc(it.title || "(no title)")}</strong><small>${esc(it.path)}</small>
        ${it.type === "post" ? '<span class="ws-badge">Blog post</span>' : ""}${ownerOf(it) ? `<span class="ws-badge">${esc(otherOwner(it) ? `${ownerOf(it).name}'s page` : "Your page")}</span>` : ""}${it.elementor ? '<span class="ws-badge is-el">Elementor</span>' : ""}${
          it.pending ? `<span class="ws-badge is-warn" title="Changes made on the page are waiting to be published${it.pending.by ? ` (started by ${esc(it.pending.by)})` : ""}">Changes waiting</span>` : ""}<span class="ws-use-sm">${useBadges(it)}</span>
        ${checksOf(it).filter((c) => c[2] !== "info").map((c) => `<span class="ws-badge is-${c[2]}">${esc(c[1])}</span>`).join("")}</td>
      <td><span class="ws-pill is-${esc(it.status)}">${esc(STATUS[it.status] || it.status)}</span></td>
      <td class="ws-rkcell">${rankCell(it)}</td>
      <td class="ws-st">${lenTag(t.length, LIM.title)} ${esc(cut(t, 70))}${a.title ? "" : '<small>Default title</small>'}</td>
      <td>${lenTag((a.description || "").length, LIM.desc)}</td>
      <td class="ws-hide-sm">${a.focus ? esc(a.focus) : '<span class="muted">None</span>'}</td>
      <td class="ws-hide-sm ws-usecell">${!uses ? '<span class="muted">Checking…</span>' : useBadges(it) || '<span class="muted">—</span>'}</td>
      <td class="ws-hide-sm">${editedCell(it)}</td></tr>`;
  };
  // Where the pages in view stand in Google (the Google filter itself left out, so the numbers don't change when you click one)
  const rankSumHtml = () => {
    if (!ranks) return '<span class="ws-rs-h">In Google</span><span class="muted">Reading Search Console…</span>';
    if (!ranks.size) return `<span class="ws-rs-h">In Google</span><span class="muted">${esc(rankNote || "No Google numbers yet.")}</span>`;
    let c = 0, i = 0;
    const n = { top3: 0, p1: 0, up: 0, down: 0, none: 0 };
    pool("rank").forEach((it) => {
      const r = rankOf(it);
      if (!r || !r.i) { n.none++; return; }
      c += r.c; i += r.i;
      ["top3", "p1", "up", "down"].forEach((k) => { if (rankTest(it, k)) n[k]++; });
    });
    const b = (k, label) => `<button type="button" class="ws-rs${st.rank === k ? " is-on" : ""}" data-rk="${k}" aria-pressed="${st.rank === k}"><b>${n[k]}</b> ${label}</button>`;
    return `<span class="ws-rs-h" title="${esc(rankPeriod)}">In Google, last 28 days</span>
      <span class="ws-rs-t"><b>${nice(c)}</b> clicks · <b>${nice(i)}</b> times seen</span>
      ${b("top3", "in the top 3")}${b("p1", "on page 1")}${b("up", "moved up")}${b("down", "moved down")}${b("none", "not seen")}`;
  };

  function drawBody() {
    keep = { ...st, sort: { ...st.sort } };
    ["type", "status", "use"].forEach((k) => { const s = $(k); if (s && s.value !== st[k]) s.value = st[k]; });
    $("at").textContent = `Read ${new Date(cache.at).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}`;
    $("ranksum").innerHTML = rankSumHtml();
    if ((st.use && !uses) || (st.rank && !ranks)) {
      $("chips").innerHTML = "";
      $("body").innerHTML = `<p class="ws-empty">${st.rank && !ranks ? "Reading where the pages stand in Google…"
        : "Checking which pages Task Manager and the gallery use…"}</p>`;
      return;
    }
    const list = pool();
    const nar = narrowed();
    $("chips").innerHTML = CHECKS.map(([k, l]) => {
      const n = k ? list.filter((it) => hasCheck(it, k)).length : list.length;
      const on = st.chk === k;
      return `<button type="button" class="ws-chip${on ? " is-on" : ""}${!n && !on && k ? " is-zero" : ""}" data-chk="${k}" aria-pressed="${on}">${esc(l)}<em>${n}</em></button>`;
    }).join("") + (nar ? '<button type="button" class="ws-chip is-clear" data-act="clearf">Clear filters</button>' : "");
    const rows = sortRows(list.filter((it) => !st.chk || hasCheck(it, st.chk)));
    $("body").innerHTML = `<div class="ws-wrap"><table class="ws-table"><thead><tr>${COLS.map(thHtml).join("")}</tr></thead>
      <tbody>${rows.length ? rows.slice(0, st.n).map(rowHtml).join("")
        : `<tr class="ws-none"><td colspan="${COLS.length}"><p class="ws-empty">Nothing matches.${nar
          ? ' <button type="button" class="lh-btn is-quiet" data-act="clearf">Clear filters</button>' : ""}</p></td></tr>`}</tbody></table></div>
      ${rows.length > st.n ? `<button type="button" class="lh-btn is-quiet ws-more" data-act="more">Show ${Math.min(PAGE, rows.length - st.n)} more of ${rows.length - st.n}</button>` : ""}`;
  }
  
  drawBody();
  // Which pages the portal links to: read in the background, then the tags appear
  const startUses = () => {
    loadUses().then((m) => { uses = m; })
      .catch((err) => { console.warn("Portal links not read:", err); uses = new Map(); })
      .finally(() => { if (root.isConnected) drawBody(); });
  };
  if (!uses) startUses();
  // Where each page stands in Google: read in the background, then the column fills in
  const startRanks = (fresh) => { loadRanks(fresh).finally(() => { if (root.isConnected) drawBody(); }); };
  if (!ranks) startRanks(false);
  // Who changed what: read each time the tab opens, because it changes as the team works
  const startEdits = () => { loadEdits().finally(() => { if (root.isConnected) drawBody(); }); };
  startEdits();

  const byId = (id) => cache.items.find((x) => String(x.id) === String(id));
  const openId = (id, opts) => { const it = byId(id); if (it) openEditor(it, opts); };
  // A saved post goes back into the list (new ones at the top)
  const upsert = (item) => {
    const i = cache.items.findIndex((x) => x.id === item.id);
    if (i >= 0) cache.items[i] = { ...cache.items[i], ...item }; else cache.items.unshift(item);
    if (root.isConnected) drawBody();
    startEdits();
  };
  // Edit content: Elementor pages and posts open on the page itself, everything else in the editor
  const editContent = (it) => openPostEditor({ id: it.id, design: !!it.elementor, onSaved: upsert,
    onTrashed: (x) => { cache.items = cache.items.filter((y) => y.id !== x.id); if (root.isConnected) drawBody(); } });

  // Clicking a row opens a small menu: Edit content, SEO title and description, the live page, Elementor or WordPress
  let rm = null;
  const rmOut = (e) => { if (rm && !rm.el.contains(e.target)) closeRowMenu(); };
  const rmScroll = (e) => { if (rm && !(e.target instanceof Node && rm.el.contains(e.target))) closeRowMenu(); };
  function closeRowMenu(focusRow) {
    if (!rm) return;
    const id = rm.id;
    rm.el.remove();
    rm = null;
    document.removeEventListener("pointerdown", rmOut, true);
    window.removeEventListener("scroll", rmScroll, true);
    window.removeEventListener("resize", closeRowMenu);
    window.removeEventListener("hashchange", closeRowMenu);
    if (focusRow === true) { const tr = root.querySelector(`tr[data-id="${id}"]`); if (tr) tr.focus(); }
  }
  function openRow(id, at) {
    const it = byId(id);
    if (!it) return;
    closeRowMenu();
    closePop();
    const item = (tag, attrs, ic, label, sub) => `<${tag} role="menuitem" class="ws-pop-o" ${attrs}><span class="ws-pop-tick" aria-hidden="true">${ic}</span><span>${
      esc(label)}${sub ? `<small>${esc(sub)}</small>` : ""}</span></${tag}>`;
    const wpUrl = it.elementor ? it.elementorUrl || it.editUrl : it.editUrl;
    const el = document.createElement("div");
    el.className = "ws-pop ws-rmenu";
    el.setAttribute("role", "menu");
    const le = lastEdit(it);
    const own = otherOwner(it);
    const soon = le && Date.now() - le.at < 2 * 3600e3;   // in the last 2 hours: someone may still be working on it
    el.innerHTML = `<p class="ws-pop-h">${esc(cut(it.title || "(no title)", 46))}</p>${own
      ? `<p class="ws-pop-last is-soon">⚠ This is ${esc(own.name)}'s page. Check with them before you start.</p>` : ""}${le && le.by
      ? `<p class="ws-pop-last${soon ? " is-soon" : ""}">${soon ? "⚠ " : ""}Changed ${esc(whenTxt(le.at).replace(/^(Today|Yesterday|Just now)/, (m) => m.toLowerCase()))} by ${
        esc(le.by)}${le.what ? ` · ${esc(cut(le.what, 40))}` : ""}${soon ? ". If that wasn't you, check with them before you start." : ""}</p>` : ""}${[
      edit ? item("button", 'type="button" data-rm="edit"', "✎", "Edit content",
        it.pending ? "Changes waiting to publish" : it.elementor ? "Change the words and photos on the page itself" : "Open it in the editor") : "",
      item("button", 'type="button" data-rm="seo"', "G", "SEO title and description", "How it shows in Google"),
      it.status === "publish" ? item("a", `href="${esc(it.link)}" target="_blank" rel="noopener"`, "↗", "View live page", it.path) : "",
      edit && wpUrl ? item("a", `href="${esc(wpUrl)}" target="_blank" rel="noopener"`, "↗", it.elementor ? "Edit in Elementor" : "Edit in WordPress", "") : "",
    ].join("")}`;
    document.body.appendChild(el);
    const tr = root.querySelector(`tr[data-id="${id}"]`);
    const b = tr ? tr.getBoundingClientRect() : null;
    const p = at || (b ? { x: b.left + 24, y: b.top + Math.min(b.height, 44) } : { x: 40, y: 120 });
    el.style.top = `${Math.max(8, Math.min(p.y + 6, innerHeight - el.offsetHeight - 8))}px`;
    el.style.left = `${Math.max(8, Math.min(p.x - 12, innerWidth - el.offsetWidth - 8))}px`;
    rm = { el, id };
    el.addEventListener("click", (e) => {
      if (e.target.closest("a")) { setTimeout(closeRowMenu); return; }   // the link opens first
      const x = e.target.closest("[data-rm]");
      if (!x) return;
      closeRowMenu();
      if (x.dataset.rm === "edit") editContent(it); else openEditor(it);
    });
    el.addEventListener("keydown", (e) => {
      const list = [...el.querySelectorAll('[role="menuitem"]')];
      const i = list.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); closeRowMenu(true); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); list[(i + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length].focus(); }
      else if (e.key === "Tab") closeRowMenu();
    });
    document.addEventListener("pointerdown", rmOut, true);
    window.addEventListener("scroll", rmScroll, true);
    window.addEventListener("resize", closeRowMenu);
    window.addEventListener("hashchange", closeRowMenu);
    const first = el.querySelector('[role="menuitem"]');
    if (first) first.focus();
  }

  root.addEventListener("input", (e) => {
    if (e.target.dataset.role === "q") { st.q = e.target.value.trim().toLowerCase(); st.n = PAGE; drawBody(); }
  });
  root.addEventListener("change", (e) => {
    const r = e.target.dataset.role;
    if (r === "type" || r === "status" || r === "use") { st[r] = e.target.value; st.n = PAGE; drawBody(); }
  });
  root.addEventListener("keydown", (e) => {
    const tr = e.target.closest && e.target.closest("tr[data-id]");
    if (tr && e.target === tr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openRow(tr.dataset.id); }
  });
  root.addEventListener("click", async (e) => {
    const so = e.target.closest("[data-sort]");
    if (so) {
      const c = COLS.find((x) => x.key === so.dataset.sort);
      if (st.sort.key !== c.key) st.sort = { key: c.key, dir: c.dir };
      else if (st.sort.dir === c.dir) st.sort.dir = -c.dir;
      else st.sort = { key: "", dir: 1 };   // third click: back to WordPress's order
      drawBody();
      const b = root.querySelector(`[data-sort="${c.key}"]`);
      if (b) b.focus();
      return;
    }
    const cf = e.target.closest("[data-colf]");
    if (cf) { openPop(cf, cf.dataset.colf); return; }
    const fx = e.target.closest("[data-fix]");
    if (fx) { openId(fx.dataset.fix, { fix: fx.dataset.what || "both" }); return; }
    const rk = e.target.closest("[data-rk]");
    if (rk) { st.rank = st.rank === rk.dataset.rk ? "" : rk.dataset.rk; st.n = PAGE; drawBody(); return; }
    const ch = e.target.closest("[data-chk]");
    if (ch) { st.chk = st.chk === ch.dataset.chk ? "" : ch.dataset.chk; st.n = PAGE; drawBody(); return; }
    const tr = e.target.closest("tr[data-id]");
    if (tr) { openRow(tr.dataset.id, { x: e.clientX, y: e.clientY }); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "more") { st.n += PAGE; drawBody(); }
    if (a.dataset.act === "clearf") { Object.assign(st, DEF, { q: "", chk: "", n: PAGE }); $("q").value = ""; drawBody(); return; }
    if (a.dataset.act === "newpost") location.hash = "#/seo/write";
    if (a.dataset.act === "refresh") {
      a.disabled = true;
      a.textContent = "Reading the website…";
      try { await load(true); uses = null; startUses(); ranks = null; startRanks(true); startEdits(); drawBody(); showToast("Up to date"); }
      catch (err) { showToast(errText(err)); }
      finally { a.disabled = false; a.textContent = "Refresh"; }
    }
  });

  /* ===================== One page ===================== */
  // opts.fix: "title", "desc" or "both" starts the suggestions as soon as it opens

  function openEditor(it, opts = {}) {
    const a = aio(it);
    const isPub = it.status === "publish";
    const slugOpen = pub && (!isPub || (info && info.redirection));
    const slugNote = !pub ? 'Changing the address needs "Website: publish and remove".'
      : !slugOpen ? "Turn on a redirect plugin before changing a published page's address, so the old address doesn't break."
      : isPub ? "Changing it sends people from the old address to the new one. Google takes a few weeks to catch up, so only change it if you need to." : "";
    const ro = edit ? "" : " disabled";
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ws-dlg";
    dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>${esc(it.title || "(no title)")}</h3>
        <p>${esc([TYPE[it.type], STATUS[it.status] || it.status, `edited ${niceDate(it.modified)}${it.author ? ` by ${it.author}` : ""}`].join(" · "))}</p>
        ${useLine(it)}${otherOwner(it) ? `<p class="ws-warn">This is ${esc(otherOwner(it).name)}'s page. Check with them before changing it.</p>` : ""}</div>
      <div class="ws-prev" aria-label="How it may look in Google">
        <div class="ws-prev-head"><small>Google preview</small>
          ${edit ? '<button type="button" class="lh-btn ws-ai-btn" data-act="suggest">✨ Write suggestions</button>' : ""}</div>
        <span class="ws-prev-url" data-p="url"></span><span class="ws-prev-t" data-p="t"></span><span class="ws-prev-d" data-p="d"></span></div>
      <p class="ws-sug-note" data-p="note" hidden></p>
      <label class="lh-field"><span class="lh-label">Page title</span>
        <input name="title" class="fe-input" maxlength="200" value="${esc(it.title)}"${ro} />
        <small class="fe-note">The page's name in WordPress.${it.elementor ? " The heading people see on the page is set in Elementor." : ""}</small></label>
      <label class="lh-field"><span class="lh-label">SEO title <em data-c="t"></em></span>
        <input name="seoTitle" class="fe-input" maxlength="200" value="${esc(a.title || "")}"${ro} />
        <small class="fe-note">What Google shows as the link. Leave it blank to use the default (shown in grey). Aim for 50 to 60 characters.</small></label>
      <div class="ws-sug" data-sug="title"></div>
      ${/#\w+/.test(a.title || "") ? '<p class="ws-warn">This uses All in One SEO tags (like #post_title). Typing your own title replaces them.</p>' : ""}
      <label class="lh-field"><span class="lh-label">Description <em data-c="d"></em></span>
        <textarea name="desc" class="fe-input" rows="3" maxlength="320"${ro}>${esc(a.description || "")}</textarea>
        <small class="fe-note">The text under the link in Google. Aim for 120 to 160 characters.</small></label>
      <div class="ws-sug" data-sug="desc"></div>
      <label class="lh-field"><span class="lh-label">Focus keyphrase</span>
        <input name="focus" class="fe-input" maxlength="120" value="${esc(a.focus || "")}" placeholder="e.g. neck pigmentation"${ro} /></label>
      <div class="ws-sch" data-p="sch"></div>
      <ul class="ws-kp" data-p="kp"></ul>
      <label class="lh-field"><span class="lh-label">Address</span>
        <span class="ws-slug"><span>${esc(prefixOf(it))}</span><input name="slug" class="fe-input" maxlength="190" value="${esc(it.slug)}"${slugOpen ? "" : " disabled"} /><span>/</span></span>
        ${slugNote || (slugOpen && usesOf(it)) ? `<small class="fe-note">${esc([slugNote, slugOpen && usesOf(it)
          ? "Task Manager or the gallery link to this address: update those links to the new one too." : ""].filter(Boolean).join(" "))}</small>` : ""}</label>
      ${pub ? `<label class="fe-check"><input type="checkbox" name="noindex"${a.noindex ? " checked" : ""} /> Hide this page from Google</label>`
        : a.noindex ? '<p class="ws-warn">This page is hidden from Google.</p>' : ""}
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions ws-dlg-acts">
        <a class="lh-btn is-quiet" href="${esc(it.link)}" target="_blank" rel="noopener">Open page ↗</a>
        ${it.elementor ? `<a class="lh-btn is-quiet" href="${esc(it.elementorUrl || it.editUrl)}" target="_blank" rel="noopener">Edit in Elementor ↗</a>`
          : `<a class="lh-btn is-quiet" href="${esc(it.editUrl)}" target="_blank" rel="noopener">Edit in WordPress ↗</a>`}
        <span class="inv-spacer"></span>
        <button type="button" class="lh-btn is-quiet" data-act="cancel">${edit ? "Cancel" : "Close"}</button>
        ${edit ? '<button type="submit" class="lh-btn is-primary">Save</button>' : ""}
      </div></form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector("form");
    const f = form.elements;
    const err = dlg.querySelector(".lh-error");
    const P = (k) => dlg.querySelector(`[data-p="${k}"]`);
    const S = (k) => dlg.querySelector(`[data-sug="${k}"]`);

    const val = () => ({
      title: f.title.value.replace(/\s+/g, " ").trim(),
      seoTitle: f.seoTitle.value.replace(/\s+/g, " ").trim(),
      desc: f.desc.value.replace(/\s+/g, " ").trim(),
      focus: f.focus.value.replace(/\s+/g, " ").trim(),
      slug: slugify(f.slug.value),
      noindex: f.noindex ? f.noindex.checked : !!a.noindex,
    });
    // From a task step: its words become the focus keyphrase, if there isn't one yet
    if (edit && opts.target && opts.target[0] !== "!" && !f.focus.value) f.focus.value = opts.target;
    const start = JSON.stringify(val());
    const dirty = () => JSON.stringify(val()) !== start;
    if (edit && opts.preset) {   // from the Advisor: its title and description, ready to check and save
      if (opts.preset.seoTitle) f.seoTitle.value = opts.preset.seoTitle;
      if (opts.preset.desc) f.desc.value = opts.preset.desc;
      P("note").textContent = "From the Advisor: check the title and description, then Save.";
      P("note").hidden = false;
    }
    const count = (el, n, lim) => { el.textContent = n ? `${n} characters` : ""; el.className = n ? countClass(n, lim) : "ws-count"; };

    function update() {
      const v = val();
      const title = v.seoTitle ? fillTags(v.seoTitle, v.title) : defaultTitle(it, v.title);
      f.seoTitle.placeholder = defaultTitle(it, v.title);
      const desc = v.desc || (!a.description && live(it).description) || "";
      const path = isPub ? `${prefixOf(it)}${v.slug}/` : it.path;
      P("url").textContent = [hostOf(it.link), ...String(path).split(/[/?]/).filter(Boolean)].join(" › ");
      P("t").textContent = cut(title, 60);
      P("d").textContent = desc ? cut(desc, 160) : "No description: Google picks some text from the page.";
      P("d").classList.toggle("is-none", !desc);
      count(dlg.querySelector('[data-c="t"]'), title.length, LIM.title);
      count(dlg.querySelector('[data-c="d"]'), v.desc.length, LIM.desc);
      const kp = v.focus.toLowerCase();
      P("kp").innerHTML = kp ? [["In the SEO title", title.toLowerCase().includes(kp)],
        ["In the description", desc.toLowerCase().includes(kp)],
        ["In the address", v.slug.includes(slugify(kp))]]
        .map(([l, ok]) => `<li class="${ok ? "is-ok" : ""}">${ok ? "✓" : "✗"} ${esc(l)}</li>`).join("") : "";
      // The suggestion in use is marked
      dlg.querySelectorAll("[data-use]").forEach((b) => {
        const cur = b.dataset.use === "title" ? v.seoTitle : v.desc;
        b.classList.toggle("is-on", !!cur && b.dataset.text === cur);
      });
    }

    /* ----- Suggestions (Fix it) ----- */
    let busy = false;
    const optHtml = (k, o) => {
      const n = o.text.length;
      const lim = k === "title" ? LIM.title : LIM.desc;
      return `<button type="button" class="ws-opt${o.flags.length ? " is-flag" : ""}" data-use="${k}" data-text="${esc(o.text)}">
        <span class="ws-opt-t">${esc(o.text)}</span>
        <span class="ws-opt-m"><span class="${countClass(n, lim)}">${n} characters</span>${o.why ? ` · ${esc(o.why)}` : ""}</span>
        ${o.flags.map((x) => `<span class="ws-flag">⚠ ${esc(x)}. Check before using.</span>`).join("")}</button>`;
    };
    async function suggest() {
      if (busy) return;
      busy = true;
      const b = dlg.querySelector('[data-act="suggest"]');
      if (b) { b.disabled = true; b.textContent = "Writing suggestions…"; }
      const fix = opts.fix || "both";
      ["title", "desc"].forEach((k) => {
        S(k).innerHTML = fix === "both" || fix === k ? '<p class="ws-sug-wait">Reading the page and its Google searches…</p>' : "";
      });
      P("note").hidden = true;
      try {
        const r = await api("suggest", { id: it.id, fix, target: opts.target || "" });
        if (!dlg.isConnected) return;
        S("title").innerHTML = (r.titles || []).length
          ? `<p class="ws-sug-h">Suggested SEO titles: click one to use it</p>${r.titles.map((o) => optHtml("title", o)).join("")}` : "";
        S("desc").innerHTML = (r.descriptions || []).length
          ? `<p class="ws-sug-h">Suggested descriptions: click one to use it</p>${r.descriptions.map((o) => optHtml("desc", o)).join("")}` : "";
        const sch = r.searches || [];
        P("sch").innerHTML = sch.length ? `<p class="ws-sug-h">Searches that show this page in Google (last 90 days): click one to make it the focus keyphrase</p>
          <div class="ws-sch-list">${sch.map((q) => `<button type="button" class="ws-chip" data-kp="${esc(q.q)}"
            title="${q.impressions} times in Google · ${q.clicks} clicks · position ${q.position}">${esc(q.q)}<em>${q.impressions}</em></button>`).join("")}</div>` : "";
        P("note").textContent = [r.searchNote, "Suggestions are a starting point: check they're accurate for this page before saving."].filter(Boolean).join(" ");
        P("note").hidden = false;
        update();
        const firstBox = fix === "desc" ? S("desc") : S("title");
        if (firstBox && firstBox.firstElementChild) firstBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } catch (ex) {
        S("title").innerHTML = "";
        S("desc").innerHTML = `<p class="ws-sug-err">${esc(errText(ex))}</p>`;
      } finally {
        busy = false;
        if (b && b.isConnected) { b.disabled = false; b.textContent = "✨ Write new suggestions"; }
      }
    }

    update();
    form.addEventListener("input", (e) => {
      if (e.target.name === "desc" && /\n/.test(e.target.value)) e.target.value = e.target.value.replace(/\n+/g, " ");
      update();
    });
    dlg.addEventListener("click", (e) => {
      const use = e.target.closest("[data-use]");
      if (use && edit) {
        const field = use.dataset.use === "title" ? f.seoTitle : f.desc;
        field.value = use.dataset.text;
        update();
        field.focus();
        return;
      }
      const kp = e.target.closest("[data-kp]");
      if (kp && edit) { f.focus.value = kp.dataset.kp; update(); return; }
      if (e.target.closest('[data-act="suggest"]')) suggest();
    });

    const close = () => { if (!edit || !dirty() || confirm("Close without saving your changes?")) dlg.close(); };
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", close);
    dlg.addEventListener("close", () => dlg.remove());

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!edit) return;
      const v = val();
      if (!v.title) { err.textContent = "The page title can't be empty."; err.hidden = false; return; }
      const fields = {};
      if (v.title !== it.title) fields.title = v.title;
      const seo = {};
      if (v.seoTitle !== (a.title || "")) seo.title = v.seoTitle;
      if (v.desc !== (a.description || "")) seo.description = v.desc;
      if (v.focus !== (a.focus || "")) seo.focus = v.focus;
      if (pub && v.noindex !== !!a.noindex) {
        if (v.noindex && !confirm(`Hide "${it.title}" from Google? It will drop out of search results over the next few days.`)) return;
        seo.noindex = v.noindex;
      }
      if (Object.keys(seo).length) fields.seo = seo;
      if (slugOpen && v.slug && v.slug !== it.slug) fields.slug = v.slug;
      if (!Object.keys(fields).length) { dlg.close(); showToast("Nothing changed"); return; }

      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      btn.textContent = "Saving…";
      err.hidden = true;
      try {
        const r = await api("save", { id: it.id, fields });
        const i = cache.items.findIndex((x) => x.id === it.id);
        if (i >= 0 && r.item) cache.items[i] = r.item;
        dlg.close();
        drawBody();
        startEdits();
        if (r.redirect && !r.redirect.ok) showToast(`Saved, but the redirect wasn't made: ${r.redirect.why}`);
        else showToast(isPub ? "Saved. It's live on the website now." : "Saved");
      } catch (ex) {
        err.textContent = errText(ex);
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = "Save";
      }
    });
    dlg.showModal();
    if (edit && opts.fix) suggest();
  }

  // Opening a page straight away:
  //   #/seo/website/<id>            that page
  //   "path:/address/"              from a page's panel in Pages
  //   "fix:<what>:/address/"        from a Fix it button: opens it and writes suggestions
  const pv = String(param || "");
  const byPath = (p) => { const want = normPath(p); return cache.items.find((x) => normPath(x.path) === want) || cache.items.find((x) => normPath(x.link) === want); };
  const notFound = () => showToast("That page isn't in WordPress's list of pages and posts (it may be a category or archive page).");
  if (pv === "new" && edit) { location.hash = "#/seo/write/new"; return; }   // a draft from the Advisor: +New WebContent opens it
  if (pv === "set") {   // from the Advisor's "Use on the page"
    let s = null;
    try { s = JSON.parse(sessionStorage.getItem("dm.seo.setmeta") || "null"); sessionStorage.removeItem("dm.seo.setmeta"); } catch { s = null; }
    const it = s && byPath(s.path);
    if (it) openEditor(it, { preset: { seoTitle: s.seoTitle || "", desc: s.desc || "" } });
    else if (s) notFound();
    return;
  }
  const fm = /^fix:(title|desc|both)?:([^:]*):(.*)$/.exec(pv);
  if (/^\d+$/.test(pv)) openId(pv);
  else if (fm) {
    const it = byPath(fm[3]);
    let target = "";
    try { target = decodeURIComponent(fm[2]); } catch { target = ""; }
    if (it) openEditor(it, { fix: edit ? fm[1] || "both" : "", target }); else notFound();
  }
  else if (pv.startsWith("path:")) { const it = byPath(pv.slice(5)); if (it) openEditor(it); else notFound(); }
}
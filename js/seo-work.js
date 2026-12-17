// seo-work.js — SEO Phase 2: Keywords, Opportunities, Change log, Settings.
// Used by seo.js. Reads seo_state/queries, seo_queries, seo_settings/main, seo_opps, seo_log.

import { db, auth } from "./firebase-config.js";
import {
  doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc, collection, query, where, getDocs, serverTimestamp, writeBatch,
  arrayUnion, arrayRemove,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { loadHealth, viewHealth, healthPanelHtml } from "./seo-health.js";
import { loadAudience, viewAudience } from "./seo-audience.js";
import { listStaffDetails } from "./staff-details.js";

const BRAND = "__brand", OTHER = "__other", ALL = "__all", PRI = "__priority";
const EXP_CTR = [0.28, 0.16, 0.11, 0.08, 0.06, 0.045]; // rough click rate for positions 1–6
const PER_TYPE = 40;                                     // open opportunities shown per type
const PRI_MAX = 50;                                      // priority pages (same as MAX in seo-priority.js and SEO3_MAX_PAGES_ in Seo3.gs)
const OPP = {
  striking: { label: "Close to page 1", tone: "blue" },
  ctr:      { label: "Low click rate", tone: "amber" },
  decay:    { label: "Losing clicks", tone: "red" },
  cannibal: { label: "Pages competing", tone: "violet" },
  area: { label: "Local area", tone: "green" },
};
const STATUS = { open: "To do", doing: "Doing", done: "Done", ignored: "Ignored" };
const LOG_TYPES = ["Content", "Title / meta", "New page", "Technical", "Links", "Google Ads", "Other"];
const LOG_TITLE = {
  striking: (o) => `Improved the page for “${o.title}”`,
  ctr: (o) => `Rewrote title and description for “${o.title}”`,
  decay: (o) => `Refreshed ${o.title}`,
  cannibal: (o) => `Fixed pages competing for “${o.title}”`,
  area: (o) => `Improved local content for ${o.title}`,
};
// [name, concern words, treatment words]. Specific topics first: a search goes into the first topic that matches.
const SUGGESTED = {
  topics: [
    ["Pigmentation", "pigmentation, melasma, sun spot, sunspot, age spot, freckle, dark spot, dark patch, dark neck, discolo", "pico, cosmelan, dermamelan"],
    ["Rosacea & redness", "rosacea, redness, capillar, flushing, angioma", "ipl, bbl, vascular laser"],
    ["Acne & scarring", "acne, scar, breakout, pimple", ""],
    ["Skin tightening", "crepey, sagging, loose skin, jowl, ageing, aging", "ultherapy, ulthera, hifu, exilis, tightening"],
    ["Body", "stretch mark, cellulite", "fat freezing, coolsculpt, cryolipolysis, fat reduction"],
    ["Anti-wrinkle", "wrinkle, frown, crow's feet, crows feet, fine lines", "anti-wrinkle, botox"],
    ["Fillers", "lips, cheek, jawline, chin", "filler"],
    ["Needling & laser", "", "needling, laser, resurfacing, fraxel"],
    ["Peels & facials", "", "peel, facial, hydrafacial, dermaplan"],
    ["Skin care", "", "skincare, skin care, serum, sunscreen, spf, retinol, vitamin c, moisturiser"],
  ].map(([name, cw, tw]) => {
    const split = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
    return { name, concern: split(cw), treatment: split(tw) };
  }),
  brand: ["dermedica"],
};

// Words that name a treatment rather than a skin concern. Used once, to sort topic words saved before the split.
const TREATMENT_WORDS = ["laser", "ipl", "bbl", "pico", "fraxel", "resurfac", "peel", "facial", "dermaplan", "needling", "filler",
  "inject", "anti-wrinkle", "botox", "dysport", "ultherapy", "ulthera", "hifu", "exilis", "cosmelan", "dermamelan", "prp", "booster",
  "profhilo", "thread", "coolsculpt", "fat freez", "cryolipo", "serum", "sunscreen", "spf", "retinol", "vitamin c", "moisturis",
  "skincare", "skin care", "cream", "tightening", "treatment", "removal", "therapy"];
const guessKind = (word) => (TREATMENT_WORDS.some((t) => word.includes(t)) ? "treatment" : "concern");

// Same starting list as SEO3_COMPLIANCE_ in Seo3.gs
const COMPLIANCE = [
  ["botox", "Prescription medicine brand name (TGA)"], ["dysport", "Prescription medicine brand name (TGA)"],
  ["xeomin", "Prescription medicine brand name (TGA)"], ["letybo", "Prescription medicine brand name (TGA)"],
  ["relatox", "Prescription medicine brand name (TGA)"], ["botulinum", "Prescription medicine (TGA)"],
  ["guarantee", "Promises a result (AHPRA)"], ["guaranteed", "Promises a result (AHPRA)"],
  ["risk-free", "Downplays risk (AHPRA)"], ["risk free", "Downplays risk (AHPRA)"],
  ["pain-free", "Downplays risk (AHPRA)"], ["pain free", "Downplays risk (AHPRA)"], ["painless", "Downplays risk (AHPRA)"],
  ["no downtime", "Downplays risk (AHPRA)"], ["completely safe", "Downplays risk (AHPRA)"], ["100% safe", "Downplays risk (AHPRA)"],
  ["miracle", "Creates unrealistic expectations (AHPRA)"], ["permanent results", "Creates unrealistic expectations (AHPRA)"],
  ["lunchtime", "Trivialises a procedure (AHPRA)"],
].map(([word, why]) => ({ word, why }));

/* ---------- small helpers ---------- */

const norm = (s) => String(s || "").trim().toLowerCase();
const uid = () => auth.currentUser?.uid || "";
const myName = (c) => c.staff?.name || c.staff?.displayName || auth.currentUser?.displayName || "";
const todayPerth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date());
const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const tsDate = (t) => (t?.toDate ? t.toDate() : t instanceof Date ? t : null);
const errMsg = (e) => (/permission/i.test(e?.message || "") ? "You don't have permission to do that." : e?.message || String(e));
const todo = (t) => `<p class="seo-w-todo"><strong>What to do:</strong> ${t}</p>`;
const byDateDesc = (a, b) => b.date.localeCompare(a.date) || ((tsDate(b.createdAt)?.getTime() || 0) - (tsDate(a.createdAt)?.getTime() || 0));

function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
const oppId = (key) => "o_" + hash(key) + hash("|" + key);

function toast(msg, bad) {
  const t = document.createElement("div");
  t.className = "seo-w-toast" + (bad ? " is-bad" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), bad ? 6000 : 2500);
}

/** Permission check. Uses opts.can if app.js passes one, otherwise the staff record. Database rules have the final say. */
export function makeCan(opts = {}) {
  if (typeof opts.can === "function") return (k) => !!opts.can(k);
  const s = opts.staff || {};
  const p = s.perms || s.permissions || s.access || null;
  return (k) => {
    if (Array.isArray(p)) return p.includes(k);
    if (p && typeof p === "object" && k in p) return !!p[k];
    if (/admin/i.test(String(s.role || ""))) return true;
    return k !== "seo.manage";
  };
}

/* ---------- data ---------- */

const wcache = { v: null, pending: null };

export async function loadWork(force) {
  injectWorkCss();
  if (wcache.v && !force) return wcache.v;
  if (wcache.pending) return wcache.pending;
  wcache.pending = (async () => {
    const w = { queries: [], qs: null, settings: null, wp: null, cpages: null, cpagesAt: null, opps: {}, log: [], errors: {}, prefill: null, health: null, audience: null,
      tracks: [], trackSum: null };
    const safe = async (k, fn) => { try { await fn(); } catch (e) { w.errors[k] = e.message || String(e); } };
    await Promise.all([
      safe("queries", async () => {
        const s = await getDoc(doc(db, "seo_state", "queries"));
        if (!s.exists()) return;
        w.qs = s.data();
        if (!w.qs.build) return;
        const snap = await getDocs(query(collection(db, "seo_queries"), where("build", "==", w.qs.build)));
        snap.docs.map((d) => d.data()).sort((a, b) => a.n - b.n)
          .forEach((c) => JSON.parse(c.rows || "[]").forEach((r) => w.queries.push(rowToQ(r))));
      }),
      safe("health", async () => { w.health = await loadHealth(); }),
      safe("audience", async () => { w.audience = await loadAudience(); }),
      safe("settings", async () => {
        const s = await getDoc(doc(db, "seo_settings", "main"));
        if (s.exists()) w.settings = s.data();
      }),
      safe("cpages", async () => {   // the pages in clusters, read each morning (Seo8.gs)
        const s = await getDoc(doc(db, "seo_state", "clusterpages"));
        if (!s.exists()) return;
        try { w.cpages = JSON.parse(s.data().json || "{}"); w.cpagesAt = s.data().at || null; } catch { w.cpages = null; }
      }),
      safe("wp", async () => {   // page titles from WordPress (SeoWp.gs)
        const s = await getDoc(doc(db, "seo_settings", "wp"));
        if (!s.exists()) return;
        const d = s.data();
        let pages = [];
        try { pages = JSON.parse(d.pages || "[]"); } catch { pages = []; }
        w.wp = { pages: Array.isArray(pages) ? pages : [], at: d.at || null, problems: d.problems || "" };
      }),
      safe("opps", async () => {
        const s = await getDocs(collection(db, "seo_opps"));
        s.docs.forEach((d) => { w.opps[d.id] = d.data(); });
      }),
      safe("tracks", async () => {   // did each change help? (Seo13.gs, each morning)
        const [s, t] = await Promise.all([getDoc(doc(db, "seo_state", "fix_tracks")), getDocs(collection(db, "seo_fix_tracks"))]);
        w.trackSum = s.exists() ? jsonFields(s.data(), ["month"]) : null;
        w.tracks = t.docs.map((d) => ({ ...jsonFields(d.data(), ["cps", "logs", "overlap", "base"]), id: d.id })).filter((T) => T.date && T.path);
      }),
      safe("log", async () => {
        const s = await getDocs(collection(db, "seo_log"));
        w.log = s.docs.map((d) => ({ id: d.id, ...d.data() }))
          .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date || "")).sort(byDateDesc);
      }),
    ]);
    classify(w);

    return w;
  })();
  try { const v = await wcache.pending; wcache.v = v; return v; } finally { wcache.pending = null; }
}

// A saved document whose fields may be JSON text (or all of it in one "json" field)
function jsonFields(d, keys) {
  let x = { ...d };
  if (typeof x.json === "string") { try { x = { ...x, ...JSON.parse(x.json) }; } catch { /* keep the fields */ } }
  for (const k of keys) if (typeof x[k] === "string") { try { x[k] = JSON.parse(x[k]); } catch { /* keep as is */ } }
  return x;
}

function rowToQ(r) {
  const [q, c, i, pos, pc, pi, ppos, pages, ppages] = r;
  const list = (a) => (a || []).map(([path, c2, i2, p2]) => ({ path, c: c2, i: i2, pos: p2 }));
  return {
    q: String(q), c, i, pos, pc, pi, ppos, ctr: i ? c / i : 0,
    pages: list(pages),
    ppages: Array.isArray(ppages) ? list(ppages) : null,   // null: data from before this was added
  };
}

function settingsOf(w) {
  const s = w.settings || {};
  return {
    topics: (Array.isArray(s.topics) ? s.topics : []).map((t) => {
      const list = (a) => [...new Set((Array.isArray(a) ? a : []).map(norm).filter(Boolean))];
      const split = Array.isArray(t.concern) || Array.isArray(t.treatment);
      const all = list(t.words);
      // Saved before the split: sort the words as a starting point
      const concern = split ? list(t.concern) : all.filter((x) => guessKind(x) === "concern");
      const treatment = split ? list(t.treatment).filter((x) => !concern.includes(x)) : all.filter((x) => guessKind(x) === "treatment");
      return {
        name: String(t.name || "").trim(), words: split ? [...concern, ...treatment] : all, concern, treatment,
        pages: (Array.isArray(t.pages) ? t.pages : []).map(String).filter(Boolean), guessed: !split,
      };
    }).filter((t) => t.name),
    brand: (s.brand || []).map(norm).filter(Boolean),
    keyPages: (Array.isArray(s.keyPages) ? s.keyPages : []).map(String).filter(Boolean),
    compliance: Array.isArray(s.compliance)   // null = never saved (the suggested list applies)
      ? s.compliance.map((x) => ({ word: String(x?.word || "").trim(), why: String(x?.why || "").trim() })).filter((x) => x.word)
      : null,
  };
}

function classify(w) {
  const st = settingsOf(w);
  for (const q of w.queries) {
    const l = q.q.toLowerCase();
    q.kind = "";
    if (st.brand.some((b) => l.includes(b))) { q.topic = BRAND; continue; }
    const t = st.topics.find((t) => t.words.some((x) => l.includes(x)));
    q.topic = t ? t.name : OTHER;
    if (t) {   // found by the problem ("melasma") or by the treatment ("cosmelan peel")?
      const tr = t.treatment.some((x) => l.includes(x)), co = t.concern.some((x) => l.includes(x));
      q.kind = tr && co ? "both" : tr ? "treatment" : "concern";
    }
  }
}

/* ---------- Page panel: why a page changed, and the pages it shares searches with ---------- */

export const npath = (s) => String(s || "").split("#")[0].split("?")[0].replace(/\/+$/, "").toLowerCase() || "/";

// Priority pages: keyPages (also read by Site health) + priorityInfo [{ path, target, goal, support, note }]
export function prioritySettings(w) {
  const s = w?.settings || {};
  return {
    paths: (Array.isArray(s.keyPages) ? s.keyPages : []).map(String).filter(Boolean),
    info: (Array.isArray(s.priorityInfo) ? s.priorityInfo : []).filter((x) => x && x.path),
  };
}
// Quick lookups for the tabs: which pages are priority pages, and which searches are their targets
function priorityLookup(w) {
  const { paths, info } = prioritySettings(w);
  const pathSet = new Set(paths.map(npath));
  const targets = new Map();
  for (const x of info) if (x.target && pathSet.has(npath(x.path))) targets.set(String(x.target).toLowerCase(), x.path);
  return {
    any: pathSet.size > 0,
    isPage: (path) => !!path && pathSet.has(npath(path)),
    targetOf: (q) => targets.get(String(q || "").toLowerCase()) || "",
  };
}

// ★ next to a page in the tabs. Admins can click it (seo.js handles data-star); everyone else only sees ★.
function star(c, path) {
  if (!path) return "";
  const on = priorityLookup(c.work).isPage(path);
  const e = c.h.esc;
  if (!c.isAdmin) return on ? `<span class="seo-star is-on" title="Priority page">★</span>` : "";
  return `<button type="button" class="seo-star${on ? " is-on" : ""}" data-star="${e(path)}" aria-pressed="${on}"
    title="${on ? "Priority page. Click to unstar" : "Star as a priority page"}">${on ? "★" : "☆"}</button>`;
}

// "/neck-pigmentation-perth/" → "Neck pigmentation perth" (until WordPress gives the real title)
export function prettyPath(p) {
  let s = String(p || "").split("?")[0].replace(/\/+$/, "").split("/").pop();
  if (!s) return "Home page";
  try { s = decodeURIComponent(s); } catch { /* keep as is */ }
  s = s.replace(/[-_]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Every page: WordPress's list (with titles) plus pages Google shows, with 28-day clicks
export function pageIndex(w, data) {
  if (w._pidx && w._pidx.data === data && w._pidx.wp === w.wp) return w._pidx;
  const map = new Map();
  const hasWp = !!(w.wp && w.wp.pages.length);
  for (const p of w.wp?.pages || []) {
    const k = npath(p.path);
    if (!map.has(k)) map.set(k, { path: p.path, title: p.title || "", clicks: 0, impr: 0, wp: true });
  }
  for (const p of data?.pages || []) {
    const k = npath(p.path);
    const x = map.get(k);
    if (x) { x.clicks += p.m28.clicks || 0; x.impr += p.m28.impressions || 0; continue; }
    if (hasWp && (!(p.m28.impressions > 0) || p.path.includes("?"))) continue;   // old addresses nobody sees
    map.set(k, { path: p.path, title: "", clicks: p.m28.clicks || 0, impr: p.m28.impressions || 0, wp: hasWp ? false : null });
  }
  const list = [...map.values()].sort((a, b) => b.clicks - a.clicks || b.impr - a.impr || a.path.localeCompare(b.path));
  w._pidx = { data, wp: w.wp, hasWp, list, get: (path) => map.get(npath(path)) || null };
  return w._pidx;
}
export const titleOf = (w, data, path) => (w && pageIndex(w, data).get(path)?.title) || prettyPath(path);

// Content clusters: seo_settings/main.clusters = [{ id, name, main, pages: [{ path, role: 'sup' | 'merge' }] }] (admins)
export function clustersOf(w) {
  const list = Array.isArray(w?.settings?.clusters) ? w.settings.clusters : [];
  return list.filter((x) => x && x.main).map((x) => ({
    id: String(x.id || ""), name: String(x.name || ""), main: String(x.main),
    pages: (Array.isArray(x.pages) ? x.pages : []).filter((p) => p && p.path && npath(p.path) !== npath(x.main))
      .map((p) => ({ path: String(p.path), role: p.role === "merge" ? "merge" : "sup" })),
  }));
}
export const clusterOfMain = (w, path) => clustersOf(w).find((x) => npath(x.main) === npath(path)) || null;

// Does "from" link to "to"? true / false, or null when that page hasn't been read yet
export function linkState(w, from, to) {
  const t = npath(to);
  const hp = (w?.health?.pages || []).find((x) => npath(x.path) === npath(from));
  if (hp && Array.isArray(hp.links)) return hp.links.some((l) => npath(l) === t);
  const cp = w?.cpages?.[npath(from)];
  if (cp && Array.isArray(cp.links) && cp.status === 200) return cp.links.some((l) => npath(l) === t);
  return null;
}
// Does "from" redirect to "to"? true / false, or null when not read yet
export function redirectState(w, from, to) {
  const cp = w?.cpages?.[npath(from)];
  if (!cp || !cp.status) return null;
  return !!cp.redirect && npath(cp.redirect) === npath(to);
}

// The page with this address. Search Console can list the same page twice (with and without the end slash):
// use the one with the search data.
export function pageOf(data, path) {
  const me = npath(path);
  return (data?.pages || []).filter((x) => npath(x.path) === me)
    .sort((a, b) => (b.m28?.impressions || 0) - (a.m28?.impressions || 0) || (b.m28?.sessions || 0) - (a.m28?.sessions || 0))[0] || null;
}

// Drag to reorder, with a mouse, a finger or a pen. Rows have data-sort-key; the handle inside a row has data-sort-grip.
// onDrop(keys in their new order, old position, new position)
export function makeSortable(box, onDrop) {
  let drag = null;
  const rowsOf = (row) => [...row.parentElement.children].filter((r) => r.matches("[data-sort-key]"));
  const move = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    for (const r of rowsOf(drag.row)) {
      if (r === drag.row) continue;
      const b = r.getBoundingClientRect();
      if (e.clientY > b.top && e.clientY < b.bottom) {
        const after = e.clientY > b.top + b.height / 2;
        const ref = after ? r.nextSibling : r;
        if (ref !== drag.row && ref !== drag.row.nextSibling) { r.parentElement.insertBefore(drag.row, ref); drag.moved = true; }
        break;
      }
    }
    if (e.clientY < 70) window.scrollBy(0, -14);
    else if (e.clientY > window.innerHeight - 70) window.scrollBy(0, 14);
  };
  const end = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const d = drag;
    drag = null;
    document.removeEventListener("pointermove", move);
    document.removeEventListener("pointerup", end);
    document.removeEventListener("pointercancel", end);
    d.row.classList.remove("is-dragging");
    // The click that follows a drag shouldn't open the row too
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener("click", stop, true);
    setTimeout(() => { window.removeEventListener("click", stop, true); document.body.classList.remove("seo-dragging"); }, 350);
    const keys = rowsOf(d.row).map((r) => r.dataset.sortKey);
    const to = keys.indexOf(d.row.dataset.sortKey);
    if (d.moved && to !== d.from) onDrop(keys, d.from, to);
  };
  box.addEventListener("pointerdown", (e) => {
    const grip = e.target.closest("[data-sort-grip]");
    if (!grip || !box.contains(grip) || (e.button != null && e.button > 0)) return;
    const row = grip.closest("[data-sort-key]");
    if (!row) return;
    e.preventDefault();
    drag = { row, id: e.pointerId, from: rowsOf(row).indexOf(row), moved: false };
    row.classList.add("is-dragging");
    document.body.classList.add("seo-dragging");
    document.addEventListener("pointermove", move, { passive: false });
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
  });
}

// Priority changes go into the page's trail (seo_task_log, action 'priority'). Notes start lower case: "moved to #2 (was #3)".
export async function logPriority(c, entries) {
  const list = (entries || []).filter((e) => e && e.path).slice(0, 50);
  if (!list.length) return;
  const b = writeBatch(db);
  const day = todayPerth();
  const role = String(c.staff?.role || c.staff?.staffRole || (c.isAdmin ? "Admin" : ""));
  for (const e of list) {
    b.set(doc(collection(db, "seo_task_log")), {
      taskId: "", path: e.path, taskTitle: "", stepId: "", text: "", note: String(e.note || "").slice(0, 500),
      action: "priority", by: uid(), byName: myName(c), role, day, at: serverTimestamp(),
    });
  }
  try { await b.commit(); } catch (err) { console.warn("Priority change not logged:", err); }
}

// Settings → Tasks. Stored in seo_settings/main.tasks (admins only). Older saves used tasksPerDay.
export function taskConfig(w) {
  const s = w?.settings || {};
  const t = s.tasks && typeof s.tasks === "object" ? s.tasks : {};
  const ai = t.ai && typeof t.ai === "object" ? t.ai : {};
  const num = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || d));
  return {
    perDay: num(t.perDay ?? s.tasksPerDay, 30, 1, 30),
    spread: t.spread !== false,
    ai: {
      on: ai.on !== false,
      every: Number(ai.every) === 14 ? 14 : 7,
      minImpr: num(ai.minImpr, 30, 10, 500),
      minScore: num(ai.minScore, 4, 3, 5),
      perPage: num(ai.perPage, 1, 1, 3),
      drafts: ai.drafts !== false,
    },
  };
}

// The advertising wording list (Settings), used so tasks never suggest a banned word
export const complianceWords = (w) => (settingsOf(w).compliance || COMPLIANCE).map((x) => x.word);

// The old opportunity cards, shown under Tasks → All ideas
export function renderOppsInto(wrap, c) {
  const w = c.work;
  const ui = w.ui || (w.ui = { topic: ALL, qsort: "i", qdir: -1, qfilter: "", qlimit: 100, qopen: null, ostatus: "open", otype: "all" });
  viewOpps(wrap, c, ui);
}

export function priorityOf(w, path) {
  const { paths, info } = prioritySettings(w);
  const hit = paths.find((x) => npath(x) === npath(path));
  if (!hit) return null;
  const meta = info.find((x) => npath(x.path) === npath(hit)) || {};
  return { target: "", goal: "", support: "", note: "", ...meta, path: hit };
}
// Who looks after a page: { id, name }, or null
export function ownerOf(w, path) {
  const p = priorityOf(w, path);
  return p && p.owner ? { id: p.owner, name: p.ownerName || "Someone" } : null;
}
const signed = (n) => { const r = Math.round(n); return (r > 0 ? "+" : r < 0 ? "−" : "") + Math.abs(r).toLocaleString("en-AU"); };
const toneOf = (n) => (Math.round(n) > 0 ? "up" : Math.round(n) < 0 ? "down" : "flat");

// Splits a page's click change (last 28 days vs the 28 before) into: fewer/more searches, clicks moving between
// pages on the site, ranking, and click rate. Only searches Google shows (10+ impressions, top 5 pages each).
export function pageStory(w, p) {
  const me = npath(p.path);
  const mine = (list) => (list || []).find((x) => npath(x.path) === me) || null;
  const b = { demand: 0, shift: 0, rank: 0, ctr: 0 };
  const shiftBy = new Map();
  const related = new Map();
  const moves = [];
  let seen = 0;

  for (const q of w.queries) {
    const now = mine(q.pages), was = mine(q.ppages);
    if (!now && !was) continue;
    const Pc = now?.c || 0, Pp = was?.c || 0;
    seen += Pc - Pp;

    // 1. What this page would have got if only the number of searches had changed
    const expected = q.pi > 0 ? Pp * (q.i / q.pi) : Pp;
    b.demand += expected - Pp;
    let rem = Pc - expected;

    // 2. Clicks that moved to (or from) other pages on the site for this search
    const others = new Map();
    const put = (x, k) => {
      const key = npath(x.path);
      if (key === me) return;
      const o = others.get(key) || { path: x.path, now: null, was: null };
      o[k] = x;
      others.set(key, o);
    };
    q.pages.forEach((x) => put(x, "now"));
    (q.ppages || []).forEach((x) => put(x, "was"));
    let up = 0, down = 0;
    for (const o of others.values()) {
      o.d = (o.now?.c || 0) - (o.was?.c || 0);
      if (o.d > 0) up += o.d; else down -= o.d;
    }
    if (rem < 0 && up > 0) {
      const take = Math.min(-rem, up);
      b.shift -= take; rem += take;
      for (const o of others.values()) if (o.d > 0) shiftBy.set(o.path, (shiftBy.get(o.path) || 0) - (take * o.d) / up);
    } else if (rem > 0 && down > 0) {
      const take = Math.min(rem, down);
      b.shift += take; rem -= take;
      for (const o of others.values()) if (o.d < 0) shiftBy.set(o.path, (shiftBy.get(o.path) || 0) + (take * -o.d) / down);
    }

    // 3. What's left: ranking if the position moved half a place or more, otherwise click rate
    const worse = (was && !now) || (now?.pos != null && was?.pos != null && now.pos - was.pos >= 0.5);
    const better = (now && !was) || (now?.pos != null && was?.pos != null && was.pos - now.pos >= 0.5);
    if ((rem < 0 && worse) || (rem > 0 && better)) b.rank += rem; else b.ctr += rem;

    // Pages that show for the same searches
    for (const o of others.values()) {
      const k = npath(o.path);
      const r = related.get(k) || { path: o.path, n: 0, imp: 0, myNow: 0, myWas: 0, thNow: 0, thWas: 0, myPw: 0, myPi: 0, thPw: 0, thPi: 0 };
      r.n++; r.imp += q.i;
      r.myNow += Pc; r.myWas += Pp; r.thNow += o.now?.c || 0; r.thWas += o.was?.c || 0;
      if (now?.pos != null) { r.myPw += now.pos * now.i; r.myPi += now.i; }
      if (o.now?.pos != null) { r.thPw += o.now.pos * o.now.i; r.thPi += o.now.i; }
      related.set(k, r);
    }
    const rival = [...others.values()].filter((o) => o.now).sort((a, c2) => c2.now.c - a.now.c || c2.now.i - a.now.i)[0] || null;
    moves.push({ q: q.q, Pc, Pp, now, was, rival });
  }
  return { b, seen, shiftBy, moves, related: [...related.values()].sort((a, c2) => c2.imp - a.imp) };
}

// Starting details for a new priority page: its busiest non-brand search, and the page it shares the most searches with
export function suggestPriority(w, data, path) {
  const me = npath(path);
  let best = null;
  for (const q of w.queries) {
    if (q.topic === BRAND) continue;
    const x = q.pages.find((y) => npath(y.path) === me);
    if (x && (!best || x.i > best.i)) best = { q: q.q, i: x.i, pos: x.pos };
  }
  let support = "";
  const p = (data?.pages || []).find((x) => npath(x.path) === me);
  if (p && w.queries.some((q) => q.ppages)) {
    const r = pageStory(w, p).related[0];
    if (r && r.imp >= 50) support = r.path;
  }
  return { target: best ? best.q : "", goal: best && best.pos != null && best.pos <= 5 ? "top3" : "page1", support };
}

/* ---------- Action plan: step by step, on and off the page ---------- */

const STOPW = new Set(["in", "for", "the", "a", "an", "of", "and", "to", "on", "with", "near", "me", "my", "is", "are", "what", "how", "best"]);
const words = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((t) => t.length > 1 && !STOPW.has(t));
const hasWords = (text, phrase) => {
  const t = String(text || "").toLowerCase();
  const ws = words(phrase);
  return ws.length > 0 && ws.every((x) => t.includes(x.replace(/s$/, "")));
};
const SMALLW = new Set(["in", "for", "and", "of", "the", "to", "with", "on", "a", "or", "vs"]);
const titleCase = (s) => String(s).replace(/[a-z0-9']+/gi, (m, i) =>
  (i && SMALLW.has(m.toLowerCase()) ? m.toLowerCase() : m.charAt(0).toUpperCase() + m.slice(1)));
const QUESTION = /\b(how|what|why|when|does|do|can|is|are|should|which|vs|or|safe|hurt|last|long)\b/;
const PRICE = /\b(cost|costs|price|prices|pricing|how much|cheap|fee|fees)\b/;
const EFFORT_TIP = { Quick: "Under 30 minutes", Medium: "A few hours", Bigger: "A day, or the website person" };
const plainOf = (html) => String(html).replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ").trim();

function planHtml(w, p, s, h, open, linksTo) {
  const me = npath(p.path);
  const hpOf = (path) => (w.health?.pages || []).find((x) => npath(x.path) === npath(path)) || null;
  const hp = hpOf(p.path);
  const banned = (settingsOf(w).compliance || COMPLIANCE).map((x) => x.word);
  const flagged = (t) => banned.find((b) =>
    new RegExp(`(^|[^a-z0-9])${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i").test(t)) || "";
  const q = (t) => `“${h.esc(t)}”`;

  // The searches this page shows for (brand searches left out), busiest first
  const mine = [];
  for (const x of w.queries) {
    if (x.topic === BRAND) continue;
    const pg = x.pages.find((y) => npath(y.path) === me);
    if (pg) mine.push({ q: x.q, i: pg.i, c: pg.c, pos: pg.pos });
  }
  mine.sort((a, b) => b.i - a.i);
  const usable = mine.filter((m) => !flagged(m.q));
  const pri = priorityOf(w, p.path);
  const target = pri?.target && !flagged(pri.target) ? pri.target : "";
  const main = target || (usable[0] || {}).q || "";
  const topBad = mine[0] && flagged(mine[0].q) ? mine[0] : null;
  const others = usable.filter((m) => m.q !== main).slice(0, 5).map((m) => m.q);
  const questions = usable.filter((m) => QUESTION.test(m.q)).slice(0, 4).map((m) => m.q);
  const priceQ = usable.find((m) => PRICE.test(m.q));

  // The page taking its clicks, or else the related page ranking above it
  const shifts = [...s.shiftBy.entries()].filter(([, v]) => v <= -1).sort((a, b) => a[1] - b[1]);
  const r0 = s.related[0];
  const rival = pri?.support ? pri.support : shifts[0] ? shifts[0][0]
    : r0 && r0.thPi && r0.myPi && r0.thPw / r0.thPi < r0.myPw / r0.myPi ? r0.path : "";
  const rhp = rival ? hpOf(rival) : null;

  const on = [], between = [], off = [], then = [];
  const step = (list, effort, html) => list.push({ effort, html });

  /* On this page (anything that stops the rest working comes first) */
  const g = hp?.google;
  if (g && !g.err && g.v !== "PASS") {
    step(on, "Quick", `Get the page into Google first: in Search Console open URL Inspection for it and press <strong>Request indexing</strong>. Google says: ${h.esc(g.cs || "not indexed")}.${
      g.link ? ` <a class="seo-w-link" href="${h.esc(g.link)}" target="_blank" rel="noopener">Open it ↗</a>` : ""}`);
  }
  const wording = (hp?.issues || []).filter((i) => i.group === "wording" && !["ignored", "fixed"].includes(i.status));
  if (wording.length) {
    step(on, "Quick", `Fix the advertising wording first: ${wording.map((i) => h.esc(i.msg)).join("; ")}. Rankings don't matter if the page breaks TGA or AHPRA rules.`);
  }
  if (topBad) {
    step(on, "Quick", `The busiest search for this page is ${q(topBad.q)}, but “${h.esc(flagged(topBad.q))}” can't be used in your advertising. Use the general name (e.g. “anti-wrinkle injections”) in titles and headings instead of chasing that word.`);
  }
  if (!hp) {
    step(on, "Quick", `Add this page to <a class="seo-w-link" href="#/seo/settings">SEO → Settings → Key pages</a> so its title, heading, wording, links and speed are checked every night. Until then, check the steps below yourself.`);
  }
  if (main) {
    const t = titleCase(main);
    const suggestion = (t + " | Dermedica").length <= 60 ? t + " | Dermedica" : t;
    if (!hp) step(on, "Quick", `Make sure the page title starts with ${q(main)}, for example ${q(suggestion)}. Keep it under 60 characters.`);
    else if (!hp.title) step(on, "Quick", `Add a page title, for example ${q(suggestion)}.`);
    else if (!hasWords(hp.title, main)) {
      step(on, "Quick", `Change the page title so it starts with the main search, ${q(main)}. Now: ${q(hp.title)}. Try ${q(suggestion)} (${suggestion.length} characters; Google shows about 60).`);
    } else if (hp.title.length > 60) {
      step(on, "Quick", `Shorten the title to under 60 characters so Google doesn't cut it off. Now ${hp.title.length}: ${q(hp.title)}.`);
    }
    if (hp && (!hp.h1 || !hasWords(hp.h1Text, main))) {
      step(on, "Quick", hp.h1 ? `Change the main heading (H1) to say ${q(t)}. Now: ${q(hp.h1Text)}.`
        : `Add one main heading (H1) at the top that says ${q(t)}.`);
    }
    const d = hp ? String(hp.desc || "") : "";
    if (hp && (!d || !hasWords(d, main) || d.length > 160 || d.length < 70)) {
      step(on, "Quick", `Rewrite the meta description (120–155 characters): who it's for, what the treatment does, and how to book, using ${q(main)}. Don't promise results or say it's painless or risk-free.${
        d ? ` Now (${d.length} characters): ${q(d)}` : " There isn't one now."}`);
    }
  }
  const rWords = rhp?.words || 0;
  if (hp && hp.words && (hp.words < 600 || (rWords && hp.words < rWords * 0.7))) {
    step(on, "Bigger", `Add depth. The page has about ${h.fmtInt(hp.words)} words${rWords ? `; ${open(rival)} has about ${h.fmtInt(rWords)}` : ""}.
      Treatment pages that rank usually cover what it is, who it suits, how many sessions, downtime, when results show, risks and side effects, cost, and FAQs. Add what's missing, each under its own heading.`);
  }
  if (others.length) {
    step(on, "Medium", `Cover the other searches this page shows for, using the words in a heading or the first sentence of a section: ${others.map(q).join(", ")}.`);
  }
  if (questions.length) step(on, "Medium", `Add an FAQ section answering each in 2–3 sentences: ${questions.map(q).join(", ")}.`);
  if (priceQ) {
    step(on, "Medium", `People search ${q(priceQ.q)}. Add a “Cost” section with a price range or “from $…”, what changes the price, and whether a consultation is needed first. Prices are fine in health advertising when they're clear and include all costs.`);
  }
  step(on, "Quick", `Show who wrote or medically reviewed the page, and when (e.g. “Reviewed by [doctor's name], [qualifications], [month year]”). Google looks for this on health pages.`);
  const m28 = p.m28 || {};
  if (m28.sessions >= 30 && m28.conversions / m28.sessions < 0.02) {
    step(on, "Medium", `Make booking easier: ${h.fmtInt(m28.sessions)} people arrived from Google in 28 days, but only ${h.fmtInt(m28.conversions)} took a key action. Put a Book button and the phone number near the top, and again after the cost and FAQs.`);
  }
  const sp = hp?.speed;
  if (sp && sp.score != null && sp.score < 50) {
    step(on, "Bigger", `Speed it up (mobile score ${sp.score}/100): compress and resize the top image, use WebP, and remove sliders, pop-ups or plugins the page doesn't need.`);
  }
  if (hp?.noAlt) step(on, "Quick", `Add short alt text to ${hp.noAlt} image${hp.noAlt === 1 ? "" : "s"} saying what each shows.`);

  /* Between your pages */
  if (rival) {
    const l = linksTo(rival, p.path);
    step(between, "Quick", `Decide which page should own ${q(main || "these searches")}. Usually it's the treatment page people book from (this one), and ${open(rival)} stays the guide that answers questions.`);
    step(between, "Quick", `${l === true ? `${open(rival)} already links here: make sure the link text says` : `Add a link from ${open(rival)} to this page with the link text`} ${q(main || "the treatment name")}. Put it near the top and again at the end, with a line like “Ready to treat it? Book a consultation”.`);
    if (rhp?.title && main && hasWords(rhp.title, main)) {
      step(between, "Quick", `Take ${q(main)} out of ${open(rival)}'s title and main heading, and aim it at the question instead${
        questions[0] ? `, like ${q(titleCase(questions[0]))}` : ""}. Now: ${q(rhp.title)}.`);
    }
    if (linksTo(p.path, rival) === false) step(between, "Quick", `Link back from this page to ${open(rival)} (“Read our full guide”), so the two pages support each other.`);
    step(between, "Quick", `Don't delete or redirect ${open(rival)}: it's bringing in visitors. Just make the two pages' jobs clear.`);
  }
  const helpers = s.related.filter((r) => npath(r.path) !== npath(rival) && linksTo(r.path, p.path) === false).slice(0, 3);
  if (helpers.length) {
    step(between, "Quick", `Add links to this page from ${helpers.map((r) => open(r.path)).join(", ")}. They show for the same searches but don't link here.`);
  }
  step(between, "Medium", `Link to this page from 2–3 related blog posts and from the treatments menu, using ${q(main || "the treatment name")} as the link text.`);

  /* Off the site */
  const term = main ? titleCase(main.replace(/\bperth\b/gi, "").replace(/\s+/g, " ").trim()) || titleCase(main) : "this treatment";
  step(off, "Quick", `Google Business Profile: add “${h.esc(term)}” as a Service with a short description and a link to this page, and post about it once a month with a photo and the link.`);
  step(off, "Medium", `Ask patients for a Google review after their treatment (by email or text, with no incentive). Don't copy reviews onto the website or ads: AHPRA doesn't allow testimonials in advertising.`);
  step(off, "Bigger", `Get a few relevant links to this page: your booking profiles (e.g. HotDoc, HealthEngine), the product suppliers' “find a clinic” pages, and local business or community sites. Avoid paid link schemes.`);
  if (s.b.demand <= -5) {
    step(off, "Medium", `Fewer people are searching, so reach the people you already have: send this page to patients interested in ${h.esc(term.toLowerCase())} through Task Manager → Marketing.`);
  }

  /* Then */
  step(then, "Quick", `Log each change in the Change log (the button below), so it shows on the Overview chart.`);
  step(then, "Quick", `After updating the page, press Request indexing in Search Console, then check this panel again in 2–4 weeks. Changes usually take 1–4 weeks to show in Google.`);

  const groups = [["On this page", on], ["Between your pages", between], ["Off the site", off], ["Then", then]].filter(([, l]) => l.length);
  const brief = [`Action plan: ${p.path}`, main ? `Main search: ${main}` : null]
    .concat(...groups.map(([title, list]) => ["", title.toUpperCase(), ...list.map((x, i) => `${i + 1}. [${x.effort}] ${plainOf(x.html)}`)]))
    .filter((x) => x !== null).join("\n");

  return `<details class="seo-w-plan"${s.seen < 0 && !pri ? " open" : ""}>
    <summary>${pri ? "More ideas" : "Action plan"} <small>step by step${main ? ` · ${target ? "target search" : "main search"} ${q(main)}` : ""}</small></summary>
    ${groups.map(([title, list]) => `<h4>${title}</h4><ol>${list.map((x) =>
      `<li><span class="seo-w-eff is-${x.effort.toLowerCase()}" title="${EFFORT_TIP[x.effort]}">${x.effort}</span> ${x.html}</li>`).join("")}</ol>`).join("")}
    <div class="seo-w-acts"><button class="seo-btn" type="button" data-copyplan>Copy as a brief</button>
      <span class="seo-note">Worked out from this page's searches and the last Site health check. Check each step makes sense before doing it.</span></div>
    <textarea data-plantext hidden>${h.esc(brief)}</textarea>
  </details>`;
}

function storyHtml(w, p, h) {
  if (!w.queries.length) return "";
  if (!w.queries.some((q) => q.ppages)) {
    return `<h3>Why it changed</h3><p class="seo-note">In Apps Script, run <code>runSeoQueries()</code> once to see why this page changed and which pages compete with it.</p>`;
  }
  const s = pageStory(w, p);
  if (!s.moves.length) return `<h3>Why it changed</h3><p class="seo-note">No searches with enough impressions to explain it.</p>`;

  const open = (path) => {
    const id = h.idOf ? h.idOf(path) : "";
    return id ? `<button class="seo-w-link" data-open="${h.esc(id)}">${h.esc(path)}</button>` : h.esc(path);
  };
  const links = new Map((w.health?.pages || []).filter((x) => Array.isArray(x.links))
    .map((x) => [npath(x.path), new Set(x.links.map(npath))]));
  const linksTo = (from, to) => { const l = links.get(npath(from)); return l ? l.has(npath(to)) : null; };

  const total = p.m28.clicks - p.prev28.clicks;
  const shifts = [...s.shiftBy.entries()].filter(([, v]) => Math.abs(v) >= 1)
    .sort((a, c2) => Math.abs(c2[1]) - Math.abs(a[1])).slice(0, 3);
  const parts = [
    ["demand", s.b.demand < 0 ? "Fewer people searching" : "More people searching", s.b.demand,
      "The searches themselves went " + (s.b.demand < 0 ? "down" : "up")],
    ["shift", s.b.shift < 0 ? "Moved to other pages on the site" : "Moved here from other pages", s.b.shift,
      shifts.map(([path, v]) => `${v < 0 ? "→" : "←"} ${open(path)} ${signed(v)}`).join("<br>")],
    ["rank", s.b.rank < 0 ? "Ranking lower" : "Ranking higher", s.b.rank, "Its position on these searches moved"],
    ["ctr", s.b.ctr < 0 ? "Fewer people clicking" : "More people clicking", s.b.ctr, "At about the same position"],
  ].filter((x) => Math.abs(Math.round(x[2])) >= 1);

  // The biggest cause in the same direction as the change
  const main = parts.filter((x) => Math.sign(x[2]) === Math.sign(s.seen))
    .sort((a, c2) => Math.abs(c2[2]) - Math.abs(a[2]))[0] || null;

  let tip = "";
  if (main && s.seen < 0) {
    if (main[0] === "shift" && shifts.length) {
      const [rp] = shifts[0];
      const l = linksTo(rp, p.path);
      tip = `Google now sends some of these searches to ${open(rp)} instead. If this page is where you want people to land
        (to book), make it the clear answer: put the search words in its title and main heading, and
        ${l === false ? `add a link from ${open(rp)} to this page using those words (it doesn't link here at the moment).`
          : l === true ? `make sure the link from ${open(rp)} to this page uses those words (it already links here).`
          : `add a link from ${open(rp)} to this page using those words.`}
        Keep ${open(rp)} as the guide that answers the question, then points people here to book.`;
    } else if (main[0] === "demand") {
      tip = "Fewer people searched for these terms, so it isn't something the page did. Compare with the same time last year on the Overview: it may be seasonal.";
    } else if (main[0] === "rank") {
      tip = "This page ranks lower for its searches. Check Site health for problems, refresh the content, and look at who ranks above you for the searches below.";
    } else {
      tip = "It ranks about the same, but fewer people click. Rewrite the title and description to match these searches, and check whether Google now shows ads, a map or “People also ask” above it.";
    }
  }

  const rel = s.related.filter((r) => r.n >= 2 || r.imp >= 50).slice(0, 5);
  const pos = (pw, pi) => (pi ? h.fmtPos(pw / pi) : "—");
  const linkCell = (r) => {
    const a = linksTo(r.path, p.path), b2 = linksTo(p.path, r.path);
    if (a == null && b2 == null) return `<span class="seo-note">not a key page</span>`;
    return [a == null ? "" : a ? "links here ✓" : "doesn't link here", b2 == null ? "" : b2 ? "this links to it ✓" : "this doesn't link to it"]
      .filter(Boolean).join("<br>");
  };

  const moves = s.moves.filter((m) => m.Pc !== m.Pp)
    .sort((a, c2) => Math.abs(c2.Pc - c2.Pp) - Math.abs(a.Pc - a.Pp)).slice(0, 6);

  return `
    <h3>Why it changed <small class="seo-note">(28 days vs the 28 before)</small></h3>
    ${parts.length ? `<ul class="seo-w-why">${parts.map(([k, label, v, sub]) => `
      <li class="${main && main[0] === k ? "is-main" : ""}"><span>${h.esc(label)}${sub ? `<small>${sub}</small>` : ""}</span>
        <span class="n ${toneOf(v)}">${signed(v)}</span></li>`).join("")}</ul>` : ""}
    ${tip ? `<div class="seo-w-tip"><strong>In short:</strong> ${tip}</div>` : ""}
    ${planHtml(w, p, s, h, open, linksTo)}
    <p class="seo-note">From searches Google shows (10+ impressions). They explain ${signed(s.seen)} of this page's ${signed(total)} clicks; the rest are rarer searches.</p>

    ${rel.length ? `
      <h3>Pages showing for the same searches</h3>
      <table class="seo-w-mini seo-w-rel"><thead><tr><th>Page</th><th>Shared</th><th>This page</th><th>That page</th><th>Position</th><th>Links</th></tr></thead>
        <tbody>${rel.map((r) => `<tr>
          <td>${open(r.path)}</td>
          <td>${h.fmtInt(r.n)}</td>
          <td>${h.fmtInt(r.myWas)} → <strong>${h.fmtInt(r.myNow)}</strong></td>
          <td>${h.fmtInt(r.thWas)} → <strong>${h.fmtInt(r.thNow)}</strong></td>
          <td>${pos(r.myPw, r.myPi)} / ${pos(r.thPw, r.thPi)}</td>
          <td class="seo-note">${linkCell(r)}</td></tr>`).join("")}</tbody></table>
      <p class="seo-note">Clicks on the searches they share, before → now. Position: this page / that page.</p>` : ""}

    ${moves.length ? `
      <h3>Searches that moved</h3>
      <table class="seo-w-mini"><thead><tr><th>Search</th><th>This page</th><th>Also showing now</th></tr></thead>
        <tbody>${moves.map((m) => `<tr>
          <td>${h.esc(m.q)}</td>
          <td>${h.fmtInt(m.Pp)} → <strong>${h.fmtInt(m.Pc)}</strong><br><span class="seo-note">pos ${h.fmtPos(m.was?.pos ?? null)} → ${h.fmtPos(m.now?.pos ?? null)}</span></td>
          <td>${m.rival ? `${open(m.rival.path)}<br><span class="seo-note">${h.fmtInt(m.rival.was?.c || 0)} → ${h.fmtInt(m.rival.now.c)} clicks · pos ${h.fmtPos(m.rival.now.pos)}</span>` : `<span class="seo-note">—</span>`}</td>
        </tr>`).join("")}</tbody></table>` : ""}`;
}

/* ---------- used by seo.js ---------- */

// Results (Seo13.gs): what each verdict says, and what each kind of change is called
export const VERDICT = {
  helped: ["Helped", "green"], flat: ["No clear change", "grey"], worse: ["Worse", "red"],
  early: ["Too early", "blue"], thin: ["Not enough visits", "grey"], undone: ["Changed back", "grey"],
};
export const KIND_LABEL = {
  snippet: "Title and description", content: "Wording and content", links: "Links",
  engage: "First screen and bounce", speed: "Speed", index: "Indexing",
};
export function trackChip(T, h) {
  const done = T.status === "final" || T.status === "undone";
  const [l, tone] = VERDICT[T.status === "undone" ? "undone" : T.verdict] || VERDICT.early;
  const label = done ? l
    : T.verdict && T.verdict !== "early" && VERDICT[T.verdict] ? `So far: ${VERDICT[T.verdict][0].toLowerCase()}`
    : `Measuring · day ${Math.max(0, Math.min(28, T.day || 0))}`;
  return `<span class="seo-vx is-${done ? tone : "blue"}" title="${h.esc(T.reason || "")}">${h.esc(label)}</span>`;
}
// A page's results (with or without the end slash), newest first
export const tracksFor = (w, path) => (w?.tracks || []).filter((T) => npath(T.path) === npath(path))
  .sort((a, b) => b.date.localeCompare(a.date));
// The result for one Change log entry: by its id, or the same page on the same day
function trackOfLog(w, e) {
  const ts = w?.tracks || [];
  return ts.find((T) => (T.logs || []).some((l) => (typeof l === "string" ? l : l?.id) === e.id))
    || (e.url ? ts.find((T) => T.date === e.date && npath(T.path) === npath(e.url)) : null) || null;
}

export function logMarks(w) {
  return (w?.log || []).map((e) => ({ date: e.date, title: `${e.date} · ${e.title}${e.url ? " (" + e.url + ")" : ""}` }));
}


export function pagePanelExtras(w, p, h, can) {
  if (!w) return "";
  const qs = [];
  const me = npath(p.path);
  for (const q of w.queries) { const x = q.pages.find((y) => npath(y.path) === me); if (x) qs.push({ q: q.q, ...x }); }
  qs.sort((a, b) => b.i - a.i);
  const logs = w.log.filter((e) => e.url && npath(e.url) === me);
  const tracks = tracksFor(w, p.path).slice(0, 6);
  return `<div class="seo-w-panel">${healthPanelHtml(w.health, p)}<div data-ptasks></div>${storyHtml(w, p, h)}
    <h3>Did the changes help?</h3>
    ${tracks.length ? `<ul class="seo-w-fxlist">${tracks.map((T) => `<li>
        <div>${trackChip(T, h)} <span class="seo-note">${h.fmtDate(T.date)} · ${h.esc(KIND_LABEL[T.kind] || T.kind)}</span></div>
        <div>${h.esc(T.title || "")}</div>
        ${T.reason ? `<div class="seo-note">${h.esc(T.reason)}</div>` : ""}
        <button class="seo-w-link" type="button" data-tab="results" data-rsgo="${h.esc(T.id)}">See the details</button></li>`).join("")}</ul>`
      : `<p class="seo-note">${w.errors.tracks ? "Results couldn't be read." : "Nothing to measure yet. Changes made from the portal are measured automatically."}</p>`}
    <h3>Top searches for this page <small class="seo-note">(28 days)</small></h3>
    ${qs.length
      ? `<table class="seo-kv"><tr><th>Search</th><th>Clicks</th><th>Impr.</th><th>Pos.</th></tr>${qs.slice(0, 15).map((x) =>
          `<tr><td>${h.esc(x.q)}</td><td>${h.fmtInt(x.c)}</td><td>${h.fmtInt(x.i)}</td><td>${h.fmtPos(x.pos)}</td></tr>`).join("")}</table>
         ${qs.length > 15 ? `<p class="seo-note">and ${qs.length - 15} more</p>` : ""}`
      : `<p class="seo-note">${w.queries.length ? "No searches with enough impressions." : "Search data isn't loaded yet."}</p>`}
    <h3>Changes to this page</h3>
    ${logs.length
      ? `<ul class="seo-w-plog">${logs.map((e) => {
          const T = trackOfLog(w, e);
          return `<li><span>${h.fmtDate(e.date)}</span> ${h.esc(e.title)}${T ? " " + trackChip(T, h) : ""}</li>`;
        }).join("")}</ul>`
      : `<p class="seo-note">None logged.</p>`}
    ${can("seo.work") ? `<button class="seo-btn" data-logpage="${h.esc(p.path)}">Log a change to this page</button>` : ""}
  </div>`;
}

export function renderWorkTab(tab, body, c) {
  injectWorkCss();
  const w = c.work;
  const ui = w.ui || (w.ui = { topic: ALL, qsort: "i", qdir: -1, qfilter: "", qlimit: 100, qopen: null, ostatus: "open", otype: "all" });
  const wrap = document.createElement("div");
  wrap.className = "seo-w";
  body.replaceChildren(wrap);
  ({ keywords: viewKeywords, opps: viewOpps, health: viewHealth, audience: viewAudience, log: viewLog, settings: viewSettings }[tab] || viewKeywords)(wrap, c, ui);
}

/* ---------- shared bits ---------- */

function staleWarn(c) {
  const qs = c.work.qs;
  return qs && qs.ok === false
    ? `<div class="seo-warn">The last search data update failed, so these numbers may be out of date: ${c.h.esc(qs.error || "")}</div>` : "";
}

function noQueries(c) {
  const { work: w, h } = c;
  const err = w.errors.queries;
  return `${staleWarn(c)}<div class="seo-empty">${err
    ? h.esc(errMsg({ message: err }))
    : "No search data yet. In Apps Script, run <code>runSeoQueries()</code> once, then <code>installSeoQueriesTrigger()</code>."}</div>`;
}

function pagesList(pages, c) {
  const { h } = c;
  if (!pages.length) return `<span class="seo-note">No page data.</span>`;
  const tot = pages.reduce((s, p) => s + p.i, 0) || 1;
  return `<table class="seo-w-mini"><thead><tr><th>Page</th><th>Clicks</th><th>Impressions</th><th>Share</th><th>Position</th></tr></thead>
    <tbody>${pages.map((p) => {
      const pg = c.byPath.get(p.path);
      const name = star(c, p.path) + (pg ? `<button class="seo-w-link" data-open="${pg.id}">${h.esc(p.path)}</button>` : h.esc(p.path));
      return `<tr><td>${name}</td><td>${h.fmtInt(p.c)}</td><td>${h.fmtInt(p.i)}</td><td>${Math.round((p.i / tot) * 100)}%</td><td>${h.fmtPos(p.pos)}</td></tr>`;
    }).join("")}</tbody></table>`;
}

/* ---------- Keywords ---------- */

function viewKeywords(wrap, c, ui) {
  const { work: w, h } = c;
  if (!w.queries.length) { wrap.innerHTML = noQueries(c); return; }
  const qs = w.qs || {};
  const pl = priorityLookup(w);
  const isPriQ = (q) => !!pl.targetOf(q.q) || pl.isPage(q.pages[0]?.path);
  const label = (t) => (t === ALL ? "All searches" : t === PRI ? "★ Priority pages' searches" : t === BRAND ? "Brand searches"
    : t === OTHER ? "Not in a topic" : t);

  const COLS = [
    { k: "q", l: "Search", get: (q) => q.q, asc: true },
    { k: "c", l: "Clicks", get: (q) => q.c },
    { k: "dc", l: "vs prev", get: (q) => q.c - q.pc },
    { k: "i", l: "Impressions", get: (q) => q.i },
    { k: "ctr", l: "CTR", get: (q) => q.ctr },
    { k: "pos", l: "Position", get: (q) => q.pos, asc: true },
    { k: "dpos", l: "Moved", get: (q) => (q.pos != null && q.ppos != null ? q.ppos - q.pos : null) },
    { k: "page", l: "Top page", get: (q) => q.pages[0]?.path || "", asc: true },
  ];

  // Google Ads on the same search (Ads tab numbers, last 90 days), when they're loaded
  const adMap = (() => {
    const A = c.ads;
    if (!A || A.none || !Array.isArray(A.kw)) return null;
    const nk = (s) => String(s || "").toLowerCase().replace(/[+\[\]"]/g, " ").replace(/\s+/g, " ").trim();
    const m = new Map();
    A.kw.forEach((k) => {
      if (k.kw === "(not set)") return;
      const x = m.get(nk(k.kw)) || { cost: 0, clicks: 0, ke: 0, sess: 0 };
      x.cost += k.cost; x.clicks += k.clicks; x.ke += k.ke;
      m.set(nk(k.kw), x);
    });
    (A.q || []).forEach((s) => {
      const x = m.get(nk(s.q)) || { cost: 0, clicks: 0, ke: 0, sess: 0 };
      x.sess += s.sess;
      m.set(nk(s.q), x);
    });
    return m.size ? { get: (q) => m.get(nk(q)) || null } : null;
  })();
  const adCell = (s) => {
    const a = adMap.get(s);
    if (!a) return `<span class="seo-note">—</span>`;
    if (a.cost) {
      return `<span title="${h.fmtInt(a.clicks)} ad clicks · ${h.fmtInt(a.ke)} key events, last 90 days">$${h.fmtInt(a.cost)}</span>`;
    }
    return `<span class="seo-note" title="People clicked an ad after this search (it matched another keyword)">${h.fmtInt(a.sess)} visits</span>`;
  };
  if (adMap) COLS.splice(COLS.length - 1, 0, { k: "ad", l: "Ads (90d)", get: (q) => { const a = adMap.get(q.q); return a ? a.cost : null; } });

  function groups() {
    const order = [ALL, PRI, ...settingsOf(w).topics.map((t) => t.name), OTHER, BRAND];
    const g = new Map(order.map((k) => [k, { k, n: 0, c: 0, i: 0, pw: 0, pc: 0, pi: 0, ppw: 0 }]));
    for (const q of w.queries) {
      for (const k of isPriQ(q) ? [ALL, PRI, q.topic] : [ALL, q.topic]) {
        const a = g.get(k);
        if (!a) continue;
        a.n++; a.c += q.c; a.i += q.i; a.pc += q.pc; a.pi += q.pi;
        if (q.pos != null) a.pw += q.pos * q.i;
        if (q.ppos != null) a.ppw += q.ppos * q.pi;
      }
    }
    return [...g.values()].filter((a) => a.n);
  }

  function draw() {
    const noTopics = !settingsOf(w).topics.length;
    wrap.innerHTML = `
      ${staleWarn(c)}
      <p class="seo-note seo-w-intro">Searches people used to find the site, ${h.fmtDate(qs.from, false)} – ${h.fmtDate(qs.to)} vs the 28 days before ·
        ${h.fmtInt(w.queries.length)} searches. Google hides rare searches, so these won't add up exactly to the Overview totals.
        ${c.can("seo.manage") ? `Topics are set in <a href="#/seo/settings">Settings</a>.` : ""}
        ${adMap ? " Ads: what you spent in Google Ads on the same search in the last 90 days." : ""}</p>
      ${noTopics ? `<div class="seo-warn">No topics set up yet, so every search is under “Not in a topic”.${c.can("seo.manage") ? ` Go to <a href="#/seo/settings">Settings</a> and start with the suggested topics.` : ""}</div>` : ""}
      <div class="seo-table-wrap seo-w-topics"><table class="seo-table">
        <thead><tr><th>Topic</th><th>Searches</th><th>Clicks</th><th>vs prev</th><th>Impressions</th><th>Avg position</th><th>Moved</th></tr></thead>
        <tbody>${groups().map((a) => {
          const pos = a.i ? a.pw / a.i : null, ppos = a.pi ? a.ppw / a.pi : null;
          return `<tr data-w-topic="${h.esc(a.k)}" class="${ui.topic === a.k ? "is-on" : ""}">
            <td><strong>${h.esc(label(a.k))}</strong></td><td>${h.fmtInt(a.n)}</td><td>${h.fmtInt(a.c)}</td><td>${h.delta(a.c, a.pc)}</td>
            <td>${h.fmtInt(a.i)}</td><td>${h.fmtPos(pos)}</td><td>${h.delta(pos, ppos, { invert: true, abs: true })}</td></tr>`;
        }).join("")}</tbody></table></div>
      <div class="seo-row seo-w-qhead">
        <h3>${h.esc(label(ui.topic))}</h3>
        ${[["", "All"], ["concern", "Concern"], ["treatment", "Treatment"]].map(([k, l]) =>
          `<button class="seo-w-chip ${(ui.qkind || "") === k ? "is-on" : ""}" type="button" data-w-qkind="${k}"
            title="${k === "concern" ? "Found by the problem, e.g. melasma" : k === "treatment" ? "Found by the treatment, e.g. cosmelan peel" : ""}">${l}</button>`).join("")}
        <span class="seo-sp"></span>
        <input class="seo-input" type="search" data-w-q placeholder="Filter searches, e.g. melasma" value="${h.esc(ui.qfilter)}">
      </div>
      <div class="seo-table-wrap" data-w-qtable></div>
      <p class="seo-note" style="margin-top:8px">Click a search to see which pages show for it.</p>`;
    drawQ();
  }

  function qRow(q) {
    const row = `<tr data-w-qopen="${h.esc(q.q)}" class="${ui.qopen === q.q ? "is-on" : ""}">
      <td><div class="seo-path">${pl.targetOf(q.q) ? `<span class="seo-star is-on" title="Target search for ${h.esc(pl.targetOf(q.q))}">★</span>` : ""}${h.esc(q.q)}</div></td><td>${h.fmtInt(q.c)}</td><td>${h.delta(q.c, q.pc)}</td>
      <td>${h.fmtInt(q.i)}</td><td>${h.fmtPct(q.ctr)}</td><td>${h.fmtPos(q.pos)}</td>
      <td>${h.delta(q.pos, q.ppos, { invert: true, abs: true })}</td>
      ${adMap ? `<td>${adCell(q.q)}</td>` : ""}
      <td><div class="seo-path seo-w-toppage">${pl.isPage(q.pages[0]?.path) ? `<span class="seo-star is-on" title="Priority page">★</span>` : ""}${h.esc(q.pages[0]?.path || "—")}</div></td></tr>`;
    return ui.qopen === q.q ? row + `<tr class="seo-w-sub"><td colspan="${COLS.length}">${pagesList(q.pages, c)}</td></tr>` : row;
  }

  function drawQ() {
    const f = norm(ui.qfilter);
    const col = COLS.find((x) => x.k === ui.qsort) || COLS[3];
    let rows = w.queries.filter((q) => (ui.topic === ALL || (ui.topic === PRI ? isPriQ(q) : q.topic === ui.topic))
      && (!f || q.q.toLowerCase().includes(f)) && (!ui.qkind || q.kind === ui.qkind || q.kind === "both"));
    rows.sort((a, b) => {
      const va = col.get(a), vb = col.get(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * ui.qdir;
    });
    const total = rows.length;
    rows = rows.slice(0, ui.qlimit);
    wrap.querySelector("[data-w-qtable]").innerHTML = `
      <table class="seo-table">
        <thead><tr>${COLS.map((x) => `<th data-w-qsort="${x.k}" class="${ui.qsort === x.k ? "on" : ""}">${x.l}${ui.qsort === x.k ? (ui.qdir > 0 ? " ↑" : " ↓") : ""}</th>`).join("")}</tr></thead>
        <tbody>${rows.map(qRow).join("")}</tbody>
      </table>
      ${total > ui.qlimit ? `<div style="padding:10px;text-align:center"><button class="seo-btn" data-w-qmore>Show all ${h.fmtInt(total)}</button></div>` : ""}
      ${!total ? `<div class="seo-empty">No searches match.</div>` : ""}`;
  }

  wrap.onclick = (e) => {
    if (e.target.closest("[data-open]")) return;
    const t = e.target.closest("[data-w-qkind],[data-w-topic],[data-w-qsort],[data-w-qopen],[data-w-qmore]");
    if (!t) return;
    const d = t.dataset;
    if (d.wQkind !== undefined) { ui.qkind = d.wQkind; ui.qopen = null; ui.qlimit = 100; draw(); }
    else if (d.wTopic !== undefined) { ui.topic = d.wTopic; ui.qopen = null; ui.qlimit = 100; draw(); }
    else if (d.wQsort !== undefined) {
      const col = COLS.find((x) => x.k === d.wQsort);
      if (ui.qsort === d.wQsort) ui.qdir *= -1;
      else { ui.qsort = d.wQsort; ui.qdir = col.asc ? 1 : -1; }
      drawQ();
    }
    else if (d.wQopen !== undefined) { ui.qopen = ui.qopen === d.wQopen ? null : d.wQopen; drawQ(); }
    else if (d.wQmore !== undefined) { ui.qlimit = Infinity; drawQ(); }
  };
  wrap.oninput = (e) => {
    if (!e.target.matches("[data-w-q]")) return;
    ui.qfilter = e.target.value; ui.qlimit = 100; ui.qopen = null; drawQ();
  };
  draw();
}

/* ---------- Opportunities ---------- */

function buildOpps(c) {
  const { work: w, data } = c;
  const by = { striking: [], ctr: [], decay: [], cannibal: [], area: [] };
  // Areas people search for, where the site isn't on page 1
  for (const a of w.audience?.areas || []) {
    const s = a.search;
    if (!s?.cur || s.cur.i < 50 || s.cur.pos == null || s.cur.pos <= 8) continue;
    by.area.push({ type: "area", key: "area:" + a.name, title: a.name, url: s.queries?.[0]?.[4] || "",
      gain: Math.max(0, Math.round(s.cur.i * EXP_CTR[2] - s.cur.c)), area: a });
  }
  for (const q of w.queries) {
    if (q.topic === BRAND || q.pos == null) continue;
    if (q.pos >= 8 && q.pos <= 20 && q.i >= 50) {
      by.striking.push({ type: "striking", key: "striking:" + q.q, title: q.q, url: q.pages[0]?.path || "",
        gain: Math.max(0, Math.round(q.i * EXP_CTR[2] - q.c)), q });
    }
    if (q.pos <= 6 && q.i >= 100) {
      const exp = EXP_CTR[Math.max(0, Math.round(q.pos) - 1)];
      if (q.ctr < exp * 0.5) {
        by.ctr.push({ type: "ctr", key: "ctr:" + q.q, title: q.q, url: q.pages[0]?.path || "",
          gain: Math.max(0, Math.round(q.i * exp - q.c)), q, exp });
      }
    }
    if (q.i >= 100 && q.pages.length >= 2) {
      const tot = q.pages.reduce((s, p) => s + p.i, 0);
      const comp = q.pages.filter((p) => p.i >= tot * 0.15);
      if (comp.length >= 2) by.cannibal.push({ type: "cannibal", key: "cannibal:" + q.q, title: q.q, url: comp[0].path, gain: 0, score: q.i, q });
    }
  }
  for (const p of data.pages) {
    const now = p.m28.clicks, before = p.prev28.clicks;
    if (before >= 15 && now <= before * 0.7) {
      by.decay.push({ type: "decay", key: "decay:" + p.path, title: p.path, url: p.path, gain: before - now, page: p });
    }
  }

  const list = [];
  const pl = priorityLookup(w);
  // Priority = the card's own page is a priority page, or the search is a page's target search
  const priOf = (o) => (pl.isPage(o.url) || (o.q && pl.targetOf(o.q.q)) ? 1 : 0);
  for (const arr of Object.values(by)) {
    arr.forEach((o) => { o.pri = priOf(o); });
    arr.sort((a, b) => (b.pri - a.pri) || (b.gain || b.score || 0) - (a.gain || a.score || 0));
    let shown = 0;
    for (const o of arr) {
      o.id = oppId(o.key);
      o.st = w.opps[o.id] || null;
      o.status = o.st?.status || "open";
      if (o.status !== "open" || shown++ < PER_TYPE) list.push(o);
    }
  }
  // Ones someone acted on that the latest data no longer flags
  const seen = new Set(list.map((o) => o.id));
  for (const [id, s] of Object.entries(w.opps)) {
    if (seen.has(id) || !s.status || s.status === "open") continue;
    list.push({ id, key: s.key, type: s.type, title: s.label, url: s.url, gain: 0, st: s, status: s.status, stale: true, pri: pl.isPage(s.url) ? 1 : 0 });
  }
  return list;
}

function oppBody(o, c) {
  const { h } = c, q = o.q;
  if (o.stale) return `<p class="seo-note">The latest data no longer flags this. It's kept because someone marked it.</p>`;
  if (o.type === "striking") {
    return `<p>Average position <strong>${h.fmtPos(q.pos)}</strong> from ${h.fmtInt(q.i)} impressions (${h.fmtInt(q.c)} clicks). It's close to the top of page 1.</p>
      ${todo("Add a section that answers this search directly, use the words in a heading, and link to the page from related pages and blog posts.")}`;
  }
  if (o.type === "ctr") {
    return `<p>Ranks at position <strong>${h.fmtPos(q.pos)}</strong>, but only <strong>${h.fmtPct(q.ctr)}</strong> of ${h.fmtInt(q.i)} people click. Around ${h.fmtPct(o.exp)} is typical for that spot.</p>
      ${todo("Rewrite the page title and meta description so they match this search and give a clear reason to click.")}`;
  }
  if (o.type === "decay") {
    const p = o.page;
    return `<p><strong>${h.fmtInt(p.m28.clicks)}</strong> clicks in the last 28 days, down from ${h.fmtInt(p.prev28.clicks)} ${h.delta(p.m28.clicks, p.prev28.clicks)}</p>
      ${Array.isArray(p.weekly) ? `<div class="seo-w-spark">${h.sparkline(p.weekly, 160, 30)} <span class="seo-note">clicks, last 12 weeks</span></div>` : ""}
      ${todo("Open the page details to see which searches it lost. Refresh the content, check it loads quickly, and make sure related pages still link to it.")}`;
  }
  if (o.type === "area") {
    const s = o.area.search;
    return `<p>Searches mentioning <strong>${h.esc(o.title)}</strong> were seen ${h.fmtInt(s.cur.i)} times (${h.fmtInt(s.cur.c)} clicks),
        at an average position of <strong>${h.fmtPos(s.cur.pos)}</strong>.</p>
      <p class="seo-note">Top searches: ${s.queries.slice(0, 3).map((q) => h.esc(q[0])).join(" · ")}</p>
      ${todo("Add a section or page for this area: name the suburbs you see patients from, travel time and parking, and link to it from your treatment pages. A Google Business Profile post mentioning the area helps too.")}`;
  }
  if (o.type === "cannibal") {
    return `<p>${q.pages.length} pages show for this search (${h.fmtInt(q.i)} impressions), so Google splits between them.</p>
      ${pagesList(q.pages, c)}
      ${todo("Choose one page to own this search. Link to it from the others using these words, and take the phrase out of the other pages' titles and headings.")}`;
  }
  return "";
}

function oppCard(o, c) {
  const { h } = c;
  const T = OPP[o.type] || { label: o.type || "Other", tone: "grey" };
  const canWork = c.can("seo.work");
  const pg = o.url ? c.byPath.get(o.url) : null;
  const btn = (st, l, on) => `<button class="seo-btn ${on ? "on" : ""}" data-w-ost="${st}" data-w-id="${o.id}">${l}</button>`;
  const acts = !canWork ? ""
    : o.status === "open" ? btn("doing", "Start", true) + btn("done", "Done") + btn("ignored", "Ignore")
    : o.status === "doing" ? btn("done", "Done", true) + `<button class="seo-btn" data-w-olog="${o.id}">Log the change</button>` + btn("open", "Back to to-do")
    : btn("open", "Back to to-do");
  const at = tsDate(o.st?.at);
  const quoted = o.type === "decay" ? h.esc(o.title) : `“${h.esc(o.title)}”`;
  return `<article class="seo-w-card is-${T.tone}${o.pri ? " is-pri" : ""}">
    <header><span class="seo-w-pill is-${T.tone}">${h.esc(T.label)}</span>
      ${o.pri ? `<span class="seo-w-pill is-pri">★ Priority${o.q && priorityLookup(c.work).targetOf(o.q.q) ? " · target search" : ""}</span>` : ""}
      ${o.gain > 0 ? `<span class="seo-w-gain">≈ +${h.fmtInt(o.gain)} clicks / 28 days</span>` : ""}</header>
    <h4>${quoted}</h4>
    ${oppBody(o, c)}
    ${(o.type === "striking" || o.type === "ctr" || o.type === "area" || o.stale) && o.url
      ? `<p class="seo-note">Page: ${star(c, o.url)}${pg ? `<button class="seo-w-link" data-open="${pg.id}">${h.esc(o.url)}</button>` : h.esc(o.url)}</p>` : ""}
    ${o.type === "decay" && pg && !o.stale ? `<p><button class="seo-w-link" data-open="${pg.id}">Open page details</button></p>` : ""}
    ${o.st ? `<p class="seo-note">${STATUS[o.status] || ""} · ${h.esc(o.st.byName || "someone")}${at ? " · " + at.toLocaleDateString("en-AU", { day: "numeric", month: "short" }) : ""}</p>` : ""}
    ${canWork
      ? `<details class="seo-w-note"${o.st?.note ? " open" : ""}><summary>Note</summary>
          <textarea class="seo-input" rows="2" maxlength="2000" data-w-note="${o.id}">${h.esc(o.st?.note || "")}</textarea>
          <button class="seo-btn" data-w-savenote="${o.id}">Save note</button></details>`
      : o.st?.note ? `<p class="seo-w-notetext">${h.esc(o.st.note)}</p>` : ""}
    ${acts ? `<div class="seo-w-acts">${acts}</div>` : ""}
  </article>`;
}

async function saveOpp(c, o, patch) {
  const cur = c.work.opps[o.id] || {};
  const d = {
    key: o.key, type: o.type || "", label: String(o.title || "").slice(0, 300), url: o.url || "",
    status: patch.status ?? cur.status ?? "open",
    note: String(patch.note ?? cur.note ?? "").slice(0, 2000),
    by: uid(), byName: myName(c), at: serverTimestamp(),
  };
  await setDoc(doc(db, "seo_opps", o.id), d);
  c.work.opps[o.id] = { ...d, at: new Date() };
}

function viewOpps(wrap, c, ui) {
  const { work: w, h } = c;
  let byId = new Map();

  function draw() {
    const list = buildOpps(c);
    byId = new Map(list.map((o) => [o.id, o]));
    const inType = list.filter((o) => (ui.otype === "all" || o.type === ui.otype) && (!ui.opri || o.pri));
    const counts = {};
    for (const o of inType) counts[o.status] = (counts[o.status] || 0) + 1;
    const tcount = {};
    for (const o of list) if (o.status === ui.ostatus) tcount[o.type] = (tcount[o.type] || 0) + 1;
    const show = inType.filter((o) => o.status === ui.ostatus).sort((a, b) => (b.pri || 0) - (a.pri || 0));

    wrap.innerHTML = `
      ${staleWarn(c)}
      ${!w.queries.length ? `<div class="seo-warn">Search data isn't loaded yet, so only “Losing clicks” can be worked out. Run <code>runSeoQueries()</code> in Apps Script.</div>` : ""}
      <div class="seo-row">${Object.entries(STATUS).map(([k, l]) =>
        `<button class="seo-btn ${ui.ostatus === k ? "on" : ""}" data-w-status="${k}">${l} <span class="seo-w-n">${counts[k] || 0}</span></button>`).join("")}
        <span class="seo-sp"></span>
        ${priorityLookup(w).any ? `<button class="seo-w-chip ${ui.opri ? "is-on" : ""}" data-w-opri>★ Priority pages only</button>` : ""}</div>
      <div class="seo-row">${[["all", "All types"], ...Object.entries(OPP).map(([k, v]) => [k, v.label])].map(([k, l]) =>
        `<button class="seo-w-chip ${ui.otype === k ? "is-on" : ""}" data-w-type="${k}">${h.esc(l)}${k !== "all" ? ` <em>${tcount[k] || 0}</em>` : ""}</button>`).join("")}</div>
      <p class="seo-note">Worked out from the last 28 days. Brand searches are left out. Extra clicks are a rough estimate, so use them to pick what to do first.</p>
      ${show.length ? `<div class="seo-w-grid">${show.map((o) => oppCard(o, c)).join("")}</div>` : `<div class="seo-empty">Nothing here.</div>`}`;
  }

  wrap.onclick = async (e) => {
    if (e.target.closest("[data-open]")) return;
    const t = e.target.closest("[data-w-opri],[data-w-status],[data-w-type],[data-w-ost],[data-w-olog],[data-w-savenote]");
    if (!t) return;
    const d = t.dataset;
    if (d.wOpri !== undefined) { ui.opri = !ui.opri; draw(); return; }
    if (d.wStatus) { ui.ostatus = d.wStatus; draw(); return; }
    if (d.wType) { ui.otype = d.wType; draw(); return; }
    const o = byId.get(d.wId || d.wOlog || d.wSavenote);
    if (!o) return;
    if (d.wOlog) {
      w.prefill = { url: o.url, title: (LOG_TITLE[o.type] || ((x) => x.title))(o),
        opp: { id: o.id, key: o.key, type: o.type, title: o.title, url: o.url } };
      c.setTab("log");
      return;
    }
    t.disabled = true;
    try {
      if (d.wOst) await saveOpp(c, o, { status: d.wOst });
      else { await saveOpp(c, o, { note: wrap.querySelector(`[data-w-note="${o.id}"]`).value.trim() }); toast("Note saved"); }
      draw();
    } catch (err) { t.disabled = false; toast(errMsg(err), true); }
  };
  draw();
}

/* ---------- Change log ---------- */

function effect(e, c) {
  const { data, h } = c;
  const T = trackOfLog(c.work, e);
  if (T) {
    return `${trackChip(T, h)} <span class="seo-note">${h.esc(T.reason || "")}</span>
      <button class="seo-w-link" type="button" data-tab="results" data-rsgo="${h.esc(T.id)}">Details</button>`;
  }
  const end = data.ov.periodEnd;
  const gap = Math.floor((Date.parse(end) - Date.parse(e.date)) / 864e5);
  if (gap < 14) return `<span class="seo-note">Too soon to see an effect (needs 2 weeks of data after the change).</span>`;
  const ba = (b, a, what) => `<span class="seo-note">${what}:</span> ${b.toFixed(1)} → <strong>${a.toFixed(1)}</strong> ${h.delta(a, b)}`;
  const pg = e.url ? pageOf(c.data, e.url) : null;
  if (pg && Array.isArray(pg.weekly) && pg.weekly.length === 12) {
    const wEnd = (i) => h.addDays(end, -7 * (11 - i));
    const k = pg.weekly.findIndex((_, i) => e.date <= wEnd(i) && e.date >= h.addDays(wEnd(i), -6));
    if (k >= 0) {
      const b = pg.weekly.slice(Math.max(0, k - 4), k), a = pg.weekly.slice(k + 1, k + 5);
      if (b.length >= 2 && a.length >= 2) return ba(avg(b), avg(a), "Page clicks per week, before → after");
    }
  }
  const n = Math.min(28, gap);
  const b = h.sumRange(data.days, h.addDays(e.date, -28), h.addDays(e.date, -1)).clicks / 4;
  const a = (h.sumRange(data.days, h.addDays(e.date, 1), h.addDays(e.date, n)).clicks / n) * 7;
  return ba(b, a, pg ? "Site clicks per week (not enough page history)" : "Site clicks per week, before → after");
}

function viewLog(wrap, c, ui) {
  const { work: w, h } = c;
  const canWork = c.can("seo.work"), canManage = c.can("seo.manage");
  const me = uid();
  const plL = priorityLookup(w);
  const paths = c.data.pages.map((p) => p.path).sort((a, b) => (plL.isPage(b) - plL.isPage(a)) || a.localeCompare(b));
  let pre = w.prefill || null;
  let edit = null;
  w.prefill = null;

  function formHtml() {
    const f = edit || {
      date: todayPerth(), type: pre?.type || (pre?.opp?.type === "ctr" ? "Title / meta" : "Content"),
      title: pre?.title || "", url: pre?.url || "", note: "",
    };
    return `<form class="seo-card seo-w-form" data-w-form>
      <h3>${edit ? "Edit change" : "Log a change"}</h3>
      ${pre?.opp && !edit ? `<p class="seo-note">From the opportunity “${h.esc(pre.opp.title)}”.</p>` : ""}
      <div class="seo-w-fgrid">
        <label>Date<input class="seo-input" type="date" name="date" required max="${todayPerth()}" value="${h.esc(f.date)}"></label>
        <label>Type<select class="seo-input" name="type">${LOG_TYPES.map((t) => `<option ${t === f.type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="is-wide">What changed<input class="seo-input" name="title" required maxlength="200" value="${h.esc(f.title)}" placeholder="e.g. Rewrote the melasma page title"></label>
        <label class="is-wide">Page <small>(leave empty for a site-wide change)</small>
          <input class="seo-input" name="url" list="seo-w-paths" value="${h.esc(f.url || "")}" placeholder="/melasma-treatment-perth/"></label>
        <label class="is-wide">Notes<textarea class="seo-input" name="note" rows="3" maxlength="2000">${h.esc(f.note || "")}</textarea></label>
      </div>
      <datalist id="seo-w-paths">${paths.map((p) => `<option value="${h.esc(p)}"${plL.isPage(p) ? ' label="★ Priority page"' : ""}>`).join("")}</datalist>
      ${pre?.opp && !edit ? `<label class="seo-check"><input type="checkbox" name="done" checked> Mark the opportunity as done</label>` : ""}
      <div class="seo-w-acts">
        <button class="seo-btn on" type="submit">${edit ? "Save changes" : "Save"}</button>
        ${edit || pre ? `<button class="seo-btn" type="button" data-w-cancel>Cancel</button>` : ""}
      </div>
    </form>`;
  }

  function listHtml() {
    if (!w.log.length) {
      return `<div class="seo-empty">No changes logged yet. Log title rewrites, content updates, new pages and technical fixes here, so you can see what moved the numbers.</div>`;
    }
    const entries = ui.lpri ? w.log.filter((e) => plL.isPage(e.url)) : w.log;
    if (!entries.length) return `<div class="seo-empty">No changes logged for priority pages yet.</div>`;
    let month = "";
    return entries.map((e) => {
      const m = e.date.slice(0, 7);
      const head = m !== month
        ? `<h4 class="seo-w-month">${new Date(e.date + "T00:00:00Z").toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" })}</h4>` : "";
      month = m;
      const pg = e.url ? pageOf(c.data, e.url) : null;
      const mine = canManage || (canWork && e.by === me);
      return head + `<div class="seo-w-entry">
        <div class="seo-w-edate">${h.fmtDate(e.date)}</div>
        <div class="seo-w-emain">
          <div><span class="seo-w-pill is-grey">${h.esc(e.type || "Other")}</span> <strong>${h.esc(e.title)}</strong></div>
          <div class="seo-note">${e.url ? star(c, e.url) + (pg ? `<button class="seo-w-link" data-open="${pg.id}">${h.esc(e.url)}</button>` : h.esc(e.url)) : "Site-wide"}</div>
          ${e.note ? `<p class="seo-w-enote">${h.esc(e.note)}</p>` : ""}
          <div class="seo-w-effect">${effect(e, c)}</div>
          ${e.byName ? `<div class="seo-note">${h.esc(e.byName)}</div>` : ""}
        </div>
        ${mine ? `<div class="seo-w-acts"><button class="seo-btn" data-w-edit="${e.id}">Edit</button><button class="seo-btn" data-w-del="${e.id}">Delete</button></div>` : ""}
      </div>`;
    }).join("");
  }

  function draw() {
    wrap.innerHTML = `<div class="seo-w-log${canWork ? "" : " is-ro"}">
      ${canWork ? formHtml() : ""}
      <div class="seo-card">
        <div class="seo-row" style="margin:0 0 4px"><h3 style="margin:0">Changes</h3><span class="seo-sp"></span>
          ${plL.any ? `<button class="seo-w-chip ${ui.lpri ? "is-on" : ""}" type="button" data-w-lpri>★ Priority pages only</button>` : ""}</div>
        <p class="seo-note">Before/after numbers are a rough guide. Seasons, ads and other changes move them too.</p>
        ${listHtml()}
      </div>
    </div>`;
  }

  wrap.onsubmit = async (ev) => {
    ev.preventDefault();
    const fm = ev.target, fd = new FormData(fm);
    const btn = fm.querySelector("[type=submit]");
    let url = String(fd.get("url") || "").trim().replace(/^https?:\/\/[^/]+/i, "");
    if (url && !url.startsWith("/")) url = "/" + url;
    const v = {
      date: String(fd.get("date") || ""), type: String(fd.get("type") || "Other"),
      title: String(fd.get("title") || "").trim().slice(0, 200), url,
      note: String(fd.get("note") || "").trim().slice(0, 2000),
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date) || !v.title) { toast("Add a date and what changed.", true); return; }
    btn.disabled = true;
    try {
      if (edit) {
        await updateDoc(doc(db, "seo_log", edit.id), { ...v, updatedAt: serverTimestamp() });
        Object.assign(edit, v);
      } else {
        const d = { ...v, by: uid(), byName: myName(c), createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
        if (pre?.opp) d.oppId = pre.opp.id;
        const ref = await addDoc(collection(db, "seo_log"), d);
        w.log.push({ ...d, id: ref.id, createdAt: new Date(), updatedAt: new Date() });
        if (pre?.opp && fd.get("done")) await saveOpp(c, pre.opp, { status: "done" }).catch((e) => toast(errMsg(e), true));
      }
      w.log.sort(byDateDesc);
      edit = null; pre = null;
      toast("Saved");
      draw();
    } catch (e) { btn.disabled = false; toast(errMsg(e), true); }
  };

  wrap.onclick = async (e) => {
    if (e.target.closest("[data-open]")) return;
    const t = e.target.closest("[data-w-lpri],[data-w-edit],[data-w-del],[data-w-cancel]");
    if (!t) return;
    const d = t.dataset;
    if (d.wLpri !== undefined) { ui.lpri = !ui.lpri; draw(); return; }
    if (d.wCancel !== undefined) { edit = null; pre = null; draw(); return; }
    const entry = w.log.find((x) => x.id === (d.wEdit || d.wDel));
    if (!entry) return;
    if (d.wEdit) {
      edit = entry; pre = null; draw();
      wrap.querySelector("[data-w-form]")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (!confirm(`Delete “${entry.title}”?`)) return;
    t.disabled = true;
    try {
      await deleteDoc(doc(db, "seo_log", entry.id));
      w.log = w.log.filter((x) => x !== entry);
      draw();
    } catch (err) { t.disabled = false; toast(errMsg(err), true); }
  };
  draw();
}

/* ---------- Settings ---------- */

// Words left out when suggesting what to add from an unsorted search
const OSTOP = new Set(["in", "for", "the", "a", "an", "of", "and", "to", "on", "with", "near", "me", "my", "is", "are", "what", "how",
  "why", "does", "do", "best", "perth", "wa", "vs", "versus", "cost", "costs", "price", "prices", "before", "after", "treatment",
  "treatments", "causes", "cause", "clinic", "removal", "remove"]);

function wordFor(q, all) {
  const l = String(q).toLowerCase();
  const t = l.replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter((x) => x && !OSTOP.has(x));
  if (!t.length) return l.trim();
  if (t.length >= 2) {
    const two = t[0] + " " + t[1];
    if (l.includes(two) && (t[0].length <= 4 || all.filter((x) => x.includes(two)).length >= 2)) return two;
  }
  return t[0];
}

function viewSettings(wrap, c, ui) {
  const { work: w, h } = c;
  if (!c.can("seo.manage")) { wrap.innerHTML = `<div class="seo-empty">Only people with SEO settings access can change these.</div>`; return; }
  if (!ui.sset) ui.sset = "topics";
  const st = settingsOf(w);
  const idx = pageIndex(w, c.data);
  const tsWhen = (t) => {
    const d = tsDate(t) || (t ? new Date(t) : null);
    return d && !isNaN(d) ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  };

  let guessed = st.topics.some((t) => t.guessed);
  let topics = st.topics.map((t) => ({ name: t.name, concern: t.concern.slice(), treatment: t.treatment.slice(), pages: t.pages.slice() }));
  let brand = st.brand.slice();
  let spellWords = (Array.isArray(w.settings?.spellWords) ? w.settings.spellWords : []).slice();
  let keyPages = st.keyPages.slice();
  let wording = (st.compliance || COMPLIANCE).map((x) => ({ word: x.word, why: x.why }));
  let sel = -1, tPick = false, tFind = "", tMore = false;
  let pPick = false, pFind = "", pFilt = "all", pMore = false;
  let cOpen = "", cMore = false, wEdit = false;
  let groupsBy = new Map();
  let tMatch = [], tSugList = [];   // pages matching the search, and suggested pages not yet ticked
  let lastStatus = "";
  let team = [];   // the SEO team, for page owners
  let ownQ = Promise.resolve();

  const busy = new Set(idx.list.filter((x) => x.clicks > 0).slice(0, 15).map((x) => npath(x.path)));
  const plural = (n, word) => `${h.fmtInt(n)} ${word}${n === 1 ? "" : "s"}`;
  const matches = (x, f) => !f || (x.title + " " + x.path).toLowerCase().includes(f);
  const itemsWith = (paths) => {
    const extra = paths.filter((p) => !idx.get(p)).map((p) => ({ path: p, title: "", clicks: 0, impr: 0, wp: idx.hasWp ? false : null }));
    return extra.length ? idx.list.concat(extra) : idx.list;
  };
  // Which topic a search goes into with the words as they are now (-1 none, -2 brand)
  const previewTopic = (text) => {
    const l = String(text).toLowerCase();
    if (brand.some((b) => l.includes(b))) return -2;
    return topics.findIndex((t) => t.concern.some((x) => l.includes(x)) || t.treatment.some((x) => l.includes(x)));
  };

  /* ----- saving: every change saves straight away ----- */

  function setStatus(s) {
    lastStatus = s;
    const el = wrap.querySelector("[data-w-sstat]");
    if (el) el.textContent = s;
  }
  let queue = Promise.resolve();
  function persist(fields) {
    setStatus("Saving…");
    queue = queue.then(async () => {
      await setDoc(doc(db, "seo_settings", "main"), { ...fields, updatedBy: uid(), updatedAt: serverTimestamp() }, { merge: true });
      w.settings = { ...(w.settings || {}), ...fields };
      if (fields.topics || fields.brand) { classify(w); if (w.ui) w.ui.topic = ALL; }
      setStatus("Saved ✓");
    }).catch((err) => { setStatus("Not saved"); toast(errMsg(err), true); });
    return queue;
  }
  // Site health adds spelling words too (Reject → Never flag it again), so only the words changed here are sent
  function saveSpell(add, remove) {
    setStatus("Saving…");
    queue = queue.then(async () => {
      const ref = doc(db, "seo_settings", "main");
      const meta = { updatedBy: uid(), updatedAt: serverTimestamp() };
      if (add.length) await setDoc(ref, { spellWords: arrayUnion(...add), ...meta }, { merge: true });
      if (remove.length) await setDoc(ref, { spellWords: arrayRemove(...remove), ...meta }, { merge: true });
      const cur = Array.isArray(w.settings?.spellWords) ? w.settings.spellWords : [];
      w.settings = { ...(w.settings || {}), spellWords: [...new Set(cur.concat(add))].filter((x) => !remove.includes(x)) };
      setStatus("Saved ✓");
    }).catch((err) => { setStatus("Not saved"); toast(errMsg(err), true); });
    return queue;
  }
  const cleanTopics = () => topics.map((x) => {
    const concern = [...new Set(x.concern.map(norm).filter(Boolean))].slice(0, 60);
    const treatment = [...new Set(x.treatment.map(norm).filter(Boolean))].filter((y) => !concern.includes(y)).slice(0, 60);
    return { name: (x.name.trim() || "Untitled topic").slice(0, 60), concern, treatment, words: [...concern, ...treatment],
      pages: [...new Set(x.pages)].slice(0, 300) };
  });
  let tTimer = null;
  function saveTopics(now) {   // typing and ticking come in bursts, so wait half a second
    clearTimeout(tTimer);
    setStatus("Saving…");
    tTimer = setTimeout(() => { guessed = false; persist({ topics: cleanTopics() }); }, now ? 0 : 500);
  }
  function savePriority() {
    const pages = [...new Map(keyPages.map((p) => [npath(p), p])).values()].slice(0, PRI_MAX);
    const { info, paths: before } = prioritySettings(w);
    const keep = new Set(pages.map(npath));
    const had = new Set(before.map(npath));
    logPriority(c, pages.filter((p) => !had.has(npath(p))).map((p) => ({ path: p, note: `added as priority page #${pages.indexOf(p) + 1}` }))
      .concat(before.filter((p) => !keep.has(npath(p))).map((p) => ({ path: p, note: "removed from priority pages" }))));
    const have = new Set(info.map((x) => npath(x.path)));
    const now = new Date().toISOString();
    const priorityInfo = info.filter((x) => keep.has(npath(x.path)))
      .concat(pages.filter((p) => !have.has(npath(p))).map((p) => ({ path: p, ...suggestPriority(w, c.data, p), note: "", by: uid(), at: now })));
    w.settings = { ...(w.settings || {}), keyPages: pages, priorityInfo };   // the cards update straight away
    return persist({ keyPages: pages, priorityInfo });
  }

  // A page's owner. Its unassigned tasks, and the old owner's, go to the new one. One change at a time.
  function setOwner(path, id) {
    ownQ = ownQ.then(async () => {
      const { info } = prioritySettings(w);
      const cur = info.find((x) => npath(x.path) === npath(path)) || { path, target: "", goal: "", support: "", note: "" };
      const from = cur.owner || "";
      if (from === id) return;
      const name = (team.find((p) => p.id === id) || {}).name || "";
      await persist({ priorityInfo: info.filter((x) => npath(x.path) !== npath(path))
        .concat([{ ...cur, owner: id, ownerName: name, by: uid(), at: new Date().toISOString() }]) });
      if ((prioritySettings(w).info.find((x) => npath(x.path) === npath(path))?.owner || "") !== id) {   // not saved
        const box = wrap.querySelector("[data-w-pcards]");
        if (box) box.innerHTML = pcardsHtml();
        return;
      }
      logPriority(c, [{ path, note: id ? `made ${name} the page's owner` : "removed the page's owner" }]);
      if (!id) { toast("No owner now. Tasks already given out stay where they are."); return; }
      const { giveToOwner } = await import("./seo-tasks.js");
      const n = await giveToOwner(c, path, from, { id, name });
      toast(`${name} owns this page${n ? `. ${plural(n, "task")} moved to them` : ""}`);
    }).catch((err) => toast(errMsg(err), true));
  }

  /* ----- word chips ----- */

  function addWords(i, k, text) {
    const t = topics[i];
    if (!t) return 0;
    const other = k === "concern" ? "treatment" : "concern";
    let n = 0;
    for (const raw of String(text).split(",")) {
      const x = norm(raw).slice(0, 60);
      if (!x || t[k].includes(x)) continue;
      t[other] = t[other].filter((y) => y !== x);   // a word is one or the other
      t[k].push(x);
      n++;
    }
    return n;
  }
  function addBrand(text) {
    let n = 0;
    for (const raw of String(text).split(",")) {
      const x = norm(raw).slice(0, 40);
      if (x && !brand.includes(x)) { brand.push(x); n++; }
    }
    return n;
  }
  // Words typed but not yet added with Enter
  function commitPending() {
    let t = 0, b = 0;
    wrap.querySelectorAll("[data-w-chipin]").forEach((el) => {
      if (!el.value.trim()) return;
      const [i, k] = el.dataset.wChipin.split("|");
      t += addWords(+i, k, el.value);
      el.value = "";
    });
    const bi = wrap.querySelector("[data-w-bin]");
    if (bi && bi.value.trim()) { b += addBrand(bi.value); bi.value = ""; }
    if (t) saveTopics();
    if (b) persist({ brand: brand.slice(0, 20) });
  }
  const chipBox = (i, k, label, ph) => `<div>
    <div class="seo-note">${label}</div>
    <div class="seo-w-chips">${topics[i][k].map((x, j) => `<span class="seo-w-tag is-${k[0]}">${h.esc(x)}<button type="button"
        data-w-chipx="${i}|${k}|${j}" aria-label="Remove ${h.esc(x)}">×</button></span>`).join("")}
      <input data-w-chipin="${i}|${k}" placeholder="${ph}" maxlength="60" aria-label="${label}"></div></div>`;

  /* ----- page tick lists ----- */

  function pickRows(items, isOn, isSug, attr, readonly) {
    return items.map((x) => {
      const on = isOn(x);
      return `<label class="seo-w-pk${on ? " is-on" : ""}">
        <input type="checkbox" ${attr}="${h.esc(x.path)}"${on ? " checked" : ""}${readonly ? " disabled" : ""}>
        <span class="seo-w-pkt"><span class="t">${h.esc(x.title || prettyPath(x.path))}${!on && isSug(x) ? "<em>suggested</em>" : ""}${
          x.wp === false ? `<em class="is-old" title="Not in WordPress's page list: an old address, or a redirect">not on the website</em>` : ""}</span>
          <span class="p">${h.esc(x.path)}</span></span>
        <span class="seo-w-pkc" title="Clicks from Google, last 28 days">${x.clicks ? h.fmtInt(x.clicks) : "—"}</span></label>`;
    }).join("");
  }

  function topicSuggest(i) {
    const t = topics[i];
    const ws = t.concern.concat(t.treatment);
    const out = new Set();
    if (!ws.length) return out;
    const by = new Map();
    for (const q of w.queries) {
      if (previewTopic(q.q) !== i) continue;
      for (const p of q.pages) by.set(npath(p.path), (by.get(npath(p.path)) || 0) + p.i);
    }
    const tot = [...by.values()].reduce((a, b) => a + b, 0) || 1;
    [...by.entries()].filter(([, v]) => v / tot >= 0.05).sort((a, b) => b[1] - a[1]).slice(0, 6).forEach(([k]) => out.add(k));
    for (const x of idx.list) {
      if (out.size >= 10) break;
      const hay = (x.title + " " + x.path).toLowerCase().replace(/[-_/]+/g, " ");
      if (ws.some((wd) => hay.includes(wd))) out.add(npath(x.path));
    }
    return out;
  }

  function tListHtml(i) {
    const t = topics[i];
    const on = new Set(t.pages.map(npath));
    const sug = topicSuggest(i);
    const f = norm(tFind);
    const items = itemsWith(t.pages).filter((x) => matches(x, f)).sort((a, b) =>
      on.has(npath(b.path)) - on.has(npath(a.path)) || sug.has(npath(b.path)) - sug.has(npath(a.path)) || b.clicks - a.clicks);
    tMatch = f ? items.map((x) => x.path) : [];
    tSugList = items.filter((x) => !on.has(npath(x.path)) && sug.has(npath(x.path))).map((x) => x.path);
    const onN = f ? items.filter((x) => on.has(npath(x.path))).length : on.size;
    const offN = items.length - onN;

    const bar = `<div class="seo-w-pkbar">
      <span class="seo-note">${f ? `${plural(items.length, "page")} match “${h.esc(tFind.trim())}” · ${h.fmtInt(onN)} ticked`
        : `${plural(on.size, "page")} ticked`}</span>
      <span class="seo-sp"></span>
      ${f ? (offN ? `<button class="seo-btn" type="button" data-w-tall>Tick all ${h.fmtInt(items.length)}</button>` : "")
        : (tSugList.length ? `<button class="seo-btn" type="button" data-w-tall>Tick all ${h.fmtInt(tSugList.length)} suggested</button>` : "")}
      ${onN ? `<button class="seo-btn" type="button" data-w-tnone>${f ? "Untick these" : "Untick all"}</button>` : ""}
    </div>`;

    if (!items.length) return bar + `<p class="seo-note">No pages match.</p>`;
    const lim = tMore ? 300 : f ? 30 : Math.max(8, on.size + Math.min(sug.size, 6));
    return bar + `<div class="seo-w-pklist">${pickRows(items.slice(0, lim), (x) => on.has(npath(x.path)), (x) => sug.has(npath(x.path)), "data-w-tpage")}</div>
      ${items.length > lim ? `<button class="seo-w-link" type="button" data-w-tmore>Show ${h.fmtInt(items.length - lim)} more</button>` : ""}`;
  }

  function pListHtml() {
    const on = new Set(keyPages.map(npath));
    const f = norm(pFind);
    let items = itemsWith(keyPages).filter((x) => matches(x, f));
    if (pFilt === "sel") items = items.filter((x) => on.has(npath(x.path)));
    else if (pFilt === "sug") items = items.filter((x) => !on.has(npath(x.path)) && busy.has(npath(x.path)));
    items.sort((a, b) => on.has(npath(b.path)) - on.has(npath(a.path)) || b.clicks - a.clicks);
    const lim = pMore ? 1000 : f ? 40 : Math.max(12, on.size + 4);
    if (!items.length) return `<p class="seo-note">${pFilt === "sug" ? "Your busiest pages are all ticked." : "No pages match."}</p>`;
    return `<div class="seo-w-pklist">${pickRows(items.slice(0, lim), (x) => on.has(npath(x.path)), (x) => busy.has(npath(x.path)), "data-w-ppage", false)}</div>
      ${items.length > lim ? `<button class="seo-w-link" type="button" data-w-pmore>Show ${h.fmtInt(items.length - lim)} more</button>` : ""}`;
  }

  /* ----- Topics ----- */

  function stats() {
    const per = topics.map(() => ({ i: 0, c: 0, n: 0 }));
    let tot = 0, cov = 0;
    const rest = [];
    for (const q of w.queries) {
      const k = previewTopic(q.q);
      if (k === -2) continue;
      tot += q.i;
      if (k >= 0) { cov += q.i; per[k].i += q.i; per[k].c += q.c; per[k].n++; } else rest.push(q);
    }
    return { per, tot, cov, rest };
  }

  function clustersOf(rest) {
    const all = rest.map((q) => q.q.toLowerCase());
    const by = new Map();
    for (const q of rest) {
      const wd = wordFor(q.q, all);
      const g = by.get(wd) || { w: wd, qs: [], i: 0 };
      g.qs.push(q);
      g.i += q.i;
      by.set(wd, g);
    }
    return [...by.values()].sort((a, b) => b.i - a.i);
  }

  // The topic whose pages these searches land on (a linked page counts fully, a page whose title has the topic's words counts half)
  function guessTopic(g) {
    const score = topics.map(() => 0);
    let tot = 0;
    for (const q of g.qs) {
      for (const p of q.pages) {
        tot += p.i;
        const k = npath(p.path);
        const hay = ((idx.get(p.path)?.title || "") + " " + p.path).toLowerCase().replace(/[-_/]+/g, " ");
        topics.forEach((t, i) => {
          if (t.pages.some((x) => npath(x) === k)) score[i] += p.i;
          else if (t.concern.concat(t.treatment).some((x) => hay.includes(x))) score[i] += p.i * 0.5;
        });
      }
    }
    let best = -1;
    score.forEach((s, i) => { if (s > 0 && (best < 0 || s > score[best])) best = i; });
    return best >= 0 && score[best] >= tot * 0.3 ? best : -1;
  }

  function cardHtml(t, i, p, maxI) {
    const nw = t.concern.length + t.treatment.length;
    const warn = !nw ? "no words yet" : !t.pages.length ? "no pages" : "";
    return `<button type="button" class="seo-w-tcard${i === sel ? " is-sel" : ""}" data-w-tcard="${i}" aria-expanded="${i === sel}">
      <span class="seo-w-tch"><strong>${h.esc(t.name || "Untitled topic")}</strong><span class="seo-note" title="Impressions, last 28 days">${h.fmtInt(p.i)}</span></span>
      <span class="seo-w-bar"><i style="width:${Math.round((p.i / maxI) * 100)}%"></i></span>
      <span class="seo-note">${t.concern.length} concern · ${t.treatment.length} treatment · ${warn
        ? `<span class="seo-w-warn">⚠ ${warn}</span>` : plural(t.pages.length, "page")}</span>
      <span class="seo-note">${plural(p.n, "search")} · ${plural(p.c, "click")}</span></button>`;
  }

  function editorHtml(i) {
    const t = topics[i];
    return `<div class="seo-w-tedit">
      <div class="seo-w-tedit-h">
        <input class="seo-input" data-w-tname="${i}" value="${h.esc(t.name)}" placeholder="Topic name" maxlength="60" aria-label="Topic name">
        <span class="seo-sp"></span>
        <button class="seo-btn" type="button" data-w-up="${i}" title="Earlier: checked first"${i ? "" : " disabled"}>↑</button>
        <button class="seo-btn" type="button" data-w-down="${i}" title="Later"${i < topics.length - 1 ? "" : " disabled"}>↓</button>
        <button class="seo-btn" type="button" data-w-rm="${i}">Delete</button>
        <button class="seo-btn on" type="button" data-w-tclose>Done</button>
      </div>
      <div class="seo-w-tcols">
        ${chipBox(i, "concern", "Concern words: what people have", "melasma, then Enter")}
        ${chipBox(i, "treatment", "Treatment words: what they want done", "cosmelan peel, then Enter")}
      </div>
      <div class="seo-w-tpages">
        <strong>Pages</strong>
        ${t.pages.length ? t.pages.map((p) => `<span class="seo-w-ptag" title="${h.esc(p)}">${h.esc(titleOf(w, c.data, p))}<button type="button"
            data-w-tpx="${h.esc(p)}" aria-label="Remove ${h.esc(p)}">×</button></span>`).join("") : `<span class="seo-note">None yet</span>`}
        <span class="seo-sp"></span>
        <button class="seo-btn" type="button" data-w-tpick>${tPick ? "Close the list" : "Choose pages"}</button>
      </div>
      ${tPick ? `<div class="seo-row" style="margin:8px 0 6px"><span class="seo-note">Tick the pages for this topic. A page can be in more than one.</span><span class="seo-sp"></span>
          <input class="seo-input seo-w-find" type="search" data-w-tfind placeholder="Search pages" value="${h.esc(tFind)}"></div>
        <div data-w-tlist>${tListHtml(i)}</div>` : ""}
    </div>`;
  }

  function clustersHtml(groups) {
    groupsBy = new Map(groups.map((g) => [g.w, g]));
    if (!w.queries.length) return `<p class="seo-note">No search data yet.</p>`;
    if (!groups.length) return `<p class="seo-note">Every search is in a topic.</p>`;
    const lim = cMore ? 60 : 10;
    const opts = (to) => topics.map((t, i) => `<option value="${i}"${i === to ? " selected" : ""}>${h.esc(t.name || "Untitled topic")}</option>`).join("");
    return `<div class="seo-w-clist">${groups.slice(0, lim).map((g) => {
      g.kind = guessKind(g.w);
      g.to = guessTopic(g);
      const open = cOpen === g.w;
      const to = g.to >= 0 ? topics[g.to].name : "";
      return `<div class="seo-w-cl" data-w-cl="${h.esc(g.w)}">
        <div class="seo-w-clm">
          <div><strong>${h.esc(g.w)}</strong> <span class="seo-w-tag is-${g.kind[0]}">${g.kind}</span></div>
          <div class="seo-note">${plural(g.qs.length, "search")} · ${h.fmtInt(g.i)} impressions${to ? ` → <strong>${h.esc(to)}</strong>` : ""}</div>
          <div class="seo-note seo-w-clq">${g.qs.slice(0, 3).map((q) => h.esc(q.q)).join(" · ")}${g.qs.length > 3 ? " …" : ""}</div>
        </div>
        <div class="seo-w-cla">
          ${to ? `<button class="seo-btn on" type="button" data-w-cadd>Add</button>` : ""}
          <button class="seo-btn" type="button" data-w-copen aria-expanded="${open}" title="Change the word or topic">${to ? "⌄" : "Choose topic"}</button>
        </div>
        ${open ? `<div class="seo-w-oacts">
          <input class="seo-input" data-w-oword value="${h.esc(g.w)}" maxlength="60" aria-label="Word to add">
          <select class="seo-input" data-w-otopic aria-label="Topic"><option value="">Choose topic</option>${opts(g.to)}<option value="new">New topic…</option></select>
          <select class="seo-input" data-w-okind aria-label="Concern or treatment">
            <option value="concern"${g.kind === "concern" ? " selected" : ""}>as concern</option>
            <option value="treatment"${g.kind === "treatment" ? " selected" : ""}>as treatment</option></select>
          <button class="seo-btn on" type="button" data-w-oadd>Add</button></div>` : ""}
      </div>`;
    }).join("")}</div>
    ${groups.length > lim ? `<button class="seo-w-link" type="button" data-w-cmore>Show ${h.fmtInt(Math.min(groups.length, 60) - lim)} more</button>` : ""}`;
  }

  function topicsHtml() {
    const s = stats();
    const pct = s.tot ? Math.round((s.cov / s.tot) * 100) : 0;
    const groups = clustersOf(s.rest);
    const maxI = Math.max(1, ...s.per.map((x) => x.i));
    return `
      <div class="seo-w-cov">
        <div class="seo-row" style="margin:0">
          <span class="seo-w-covn">${pct}%</span>
          <span class="seo-note">of search impressions are in a topic (brand searches left out)</span><span class="seo-sp"></span>
          <span class="seo-note">${groups.length ? plural(groups.length, "group") + " to sort" : "All sorted"}</span>
        </div>
        <div class="seo-w-bar is-big"><i style="width:${pct}%"></i></div>
      </div>
      ${guessed ? `<div class="seo-w-tip">Your topic words were sorted into concern and treatment automatically. Open each topic to check them.
        <button class="seo-btn" type="button" data-w-gok>They look right</button></div>` : ""}
      <div class="seo-row" style="margin:16px 0 8px">
        <h3 style="margin:0">Your topics</h3>
        <span class="seo-w-tag is-c">concern</span><span class="seo-w-tag is-t">treatment</span>
        <span class="seo-sp"></span>
        <button class="seo-btn" type="button" data-w-add>+ Add topic</button>
      </div>
      ${topics.length ? `
        <div class="seo-w-tcards">${topics.map((t, i) => cardHtml(t, i, s.per[i], maxI)).join("")}</div>
        ${sel >= 0 && topics[sel] ? editorHtml(sel) : ""}
        <p class="seo-note" style="margin-top:8px">A search goes into the first topic that matches, in this order. Open a topic to move it.
          <button class="seo-w-link" type="button" data-w-suggest>Start again with the suggested topics</button></p>`
        : `<div class="seo-empty">No topics yet.<br><br><button class="seo-btn on" type="button" data-w-suggest>Start with the suggested topics</button></div>`}
      <div class="seo-row" style="margin:22px 0 2px">
        <h3 style="margin:0">Searches to sort</h3>
        <span class="seo-note">grouped by the word they share, with the topic guessed where it can be</span>
      </div>
      ${clustersHtml(groups)}`;
  }

  /* ----- Priority pages ----- */

  function pcardsHtml() {
    const numOf = new Map(keyPages.map((p, i) => [npath(p), i + 1]));
    const rows = (c.prRows ? c.prRows() : []).slice().sort((a, b) => (numOf.get(npath(a.path)) || 99) - (numOf.get(npath(b.path)) || 99));
    if (!rows.length) {
      return `<div class="seo-empty">No priority pages yet, so Site health checks the home page and your 15 busiest pages.${
        c.isAdmin ? `<br><br><button class="seo-btn on" type="button" data-w-ppick>Add pages</button>` : ""}</div>`;
    }
    const n = (tone) => rows.filter((r) => r.tone === tone).length;
    const noTarget = rows.filter((r) => !r.pr.target).length;
    const ownerCell = (r) => {
      const id = r.pr.owner || "";
      if (!c.isAdmin) return id ? h.esc(r.pr.ownerName || "Someone") : `<span class="seo-note">Nobody</span>`;
      const list = id && !team.some((p) => p.id === id) ? [...team, { id, name: r.pr.ownerName || "Someone" }] : team;
      return `<select class="seo-input" style="min-width:130px;padding:4px 8px" data-w-owner="${h.esc(r.path)}" aria-label="Page owner">
        <option value="">Nobody</option>${list.map((p) => `<option value="${h.esc(p.id)}"${p.id === id ? " selected" : ""}>${h.esc(p.name)}</option>`).join("")}</select>`;
    };
    const target = (r) => {
      if (!r.pr.target) return `<span class="seo-note">Not set</span>`;
      const pos = r.pos == null ? "not showing" : `position ${h.fmtPos(r.pos)}`;
      const goal = r.goalMax ? (r.goalMet ? ` · <span class="seo-w-ok">✓ ${h.esc(r.goalLabel)}</span>` : ` · goal ${h.esc(r.goalLabel)}`) : "";
      return `<div class="seo-w-ptitle">“${h.esc(r.pr.target)}”</div>
        <div class="seo-note">${pos} ${r.pos != null ? h.delta(r.pos, r.ppos, { invert: true, abs: true }) : ""}${goal}</div>`;
    };
    return `
      <div class="seo-w-psum">${[["red", "dropping or not in Google"], ["amber", "need work"], ["green", "on track"], ["grey", "no data yet"]]
        .filter(([k]) => n(k)).map(([k, l]) => `<span class="seo-pr-pill is-${k}">${n(k)} ${l}</span>`).join("")}</div>
      ${noTarget && c.isAdmin ? `<div class="seo-w-tip">${plural(noTarget, "page")} ${noTarget === 1 ? "has" : "have"} no target search,
          so the status can't check a goal. <button class="seo-btn" type="button" data-w-pfill>Suggest target searches</button>
          <span class="seo-note">Uses each page's busiest search. Change any of them from the page panel.</span></div>` : ""}
      <div class="seo-table-wrap" style="max-height:none"><table class="seo-table seo-w-plist">
        <thead><tr><th>Page</th><th>Status</th><th>Owner</th><th>Target search</th><th>Clicks</th><th>12 weeks</th><th></th></tr></thead>
        <tbody>${rows.map((r) => `<tr data-sort-key="${h.esc(r.path)}"${pageOf(c.data, r.path) ? ` data-open="${h.esc(pageOf(c.data, r.path).id)}"` : ""}>
          <td><div class="seo-w-pt">${c.isAdmin ? `<span class="seo-w-grip" data-sort-grip title="Drag to change the order" aria-hidden="true">⋮⋮</span>` : ""}
            <span class="seo-w-pnum" title="Priority number">#${numOf.get(npath(r.path)) || "–"}</span>
            <div style="min-width:0"><div class="seo-w-ptitle" title="${h.esc(titleOf(w, c.data, r.path))}"><strong>${h.esc(titleOf(w, c.data, r.path))}</strong></div>
              <div class="seo-note seo-w-mono seo-w-ptitle">${h.esc(r.path)}</div></div></div></td>
          <td><span class="seo-pr-pill is-${r.tone}">${h.esc(r.label)}</span>
            ${r.why.length ? `<div class="seo-w-pwhy">${h.esc(r.why[0])}</div>` : ""}</td>
          <td>${ownerCell(r)}</td>
          <td>${target(r)}</td>
          <td>${r.p ? `${h.fmtInt(r.p.m28.clicks)} ${h.delta(r.p.m28.clicks, r.p.prev28.clicks)}` : "—"}</td>
          <td>${r.p && Array.isArray(r.p.weekly) ? h.sparkline(r.p.weekly) : ""}</td>
          <td class="seo-w-pact">${c.isAdmin ? `<button class="seo-btn" type="button" data-w-prm="${h.esc(r.path)}">Remove</button>` : ""}</td>
        </tr>`).join("")}</tbody></table></div>
      <p class="seo-note" style="margin-top:6px">Last 28 days vs the 28 before. Click a page to open it.
        ${c.isAdmin ? "Drag ⋮⋮ to change the order. " : ""}Each page's comments and history are in SEO → Tasks → ★ Pages.</p>`;
  }

  function priHtml() {
    const wpLine = w.wp?.pages?.length ? `Page titles from WordPress, updated ${h.esc(tsWhen(w.wp.at))}.`
      : w.errors.wp ? `Page titles couldn't be read: ${h.esc(errMsg({ message: w.errors.wp }))}`
      : "Page titles show once WordPress is connected (run seoWpSync in Apps Script).";
    return `
      <div class="seo-row" style="margin:0 0 4px">
        <h3 style="margin:0" data-w-pcount>${keyPages.length} of ${PRI_MAX} priority pages</h3><span class="seo-sp"></span>
        ${c.isAdmin ? `<button class="seo-btn${pPick ? "" : " on"}" type="button" data-w-ppick>${pPick ? "Close the list" : "+ Add pages"}</button>` : ""}
      </div>
      <p class="seo-note" style="margin:4px 0 8px">Tasks a day and AI suggestions are set in
        <button class="seo-w-link" type="button" data-w-sset="tasks">Settings → Tasks</button>.</p>
      <p class="seo-note">They show first across SEO, and Site health checks them every night. Dropping pages are listed first.
        Set a page's target search and goal in its ★ box (Open).${c.isAdmin ? "" : " Only admins can change priority pages."}</p>
      ${pPick && c.isAdmin ? `<div class="seo-card seo-w-picker">
        <div class="seo-row">
          ${[["all", "All pages"], ["sel", "Ticked"], ["sug", "Suggested"]].map(([k, l]) =>
            `<button class="seo-w-chip ${pFilt === k ? "is-on" : ""}" type="button" data-w-pf="${k}">${l}</button>`).join("")}
          <span class="seo-sp"></span>
          <input class="seo-input seo-w-find" type="search" data-w-pfind placeholder="Search title or address" value="${h.esc(pFind)}">
        </div>
        <div data-w-plist>${pListHtml()}</div>
        <div class="seo-w-acts"><button class="seo-btn" type="button" data-w-top>Tick the busiest pages</button></div>
      </div>` : ""}
      <div data-w-pcards>${pcardsHtml()}</div>
      <p class="seo-note" style="margin-top:8px">${wpLine}</p>`;
  }

  /* ----- Tasks ----- */

  function tasksHtml() {
    const t = taskConfig(w);
    const ro = c.isAdmin ? "" : " disabled";
    const row = (title, help, ctl) => `<div class="seo-w-cfgrow"><div><strong>${title}</strong><small>${help}</small></div><div class="seo-w-cfgctl">${ctl}</div></div>`;
    const sel = (k, opts, v) => `<select class="seo-input" data-w-cfg="${k}"${ro}>${opts.map(([val, l]) =>
      `<option value="${val}"${String(val) === String(v) ? " selected" : ""}>${l}</option>`).join("")}</select>`;
    const box = (k, on) => `<label class="seo-w-switch"><input type="checkbox" data-w-cfg="${k}"${on ? " checked" : ""}${ro}><span>${on ? "On" : "Off"}</span></label>`;
    return `
      ${c.isAdmin ? "" : `<div class="seo-w-tip">Only admins can change task settings.</div>`}
      <div class="seo-card">
        <h3 style="margin:0 0 4px">Daily list</h3>
        <p class="seo-note">Made each morning from the priority pages' action plans, for the SEO team.</p>
        ${row("Tasks per day", "Up to 30. Unfinished tasks carry over and count towards it.",
          `<input type="range" min="1" max="30" step="1" data-w-cfg="perDay" value="${t.perDay}"${ro} aria-label="Tasks per day">
           <output class="seo-w-cfgn" data-w-cfgout>${t.perDay}</output>`)}
        ${row("Spread across pages", "Every priority page gets one task before any page gets a second. Dropping pages come first either way.",
          box("spread", t.spread))}
        <p class="seo-note" style="margin-top:8px">The website checks ticked steps every night at about 9pm.
          Changes here apply from the next list. Today's list can be topped up in Tasks → Today.</p>
      </div>
      <div class="seo-card">
        <div class="seo-row" style="margin:0 0 4px"><h3 style="margin:0">AI suggestions</h3><span class="seo-pr-pill is-grey">Coming next</span></div>
        <p class="seo-note">Claude reviews each priority page quietly at night and suggests extra tasks. A suggestion is kept only if it's
          backed by real searches, worth the effort, checkable on the website, not already done, and within the advertising rules.</p>
        ${row("AI suggestions", "Off: only the rule-based tasks are made.", box("ai.on", t.ai.on))}
        ${row("Review each page", "Sooner if its clicks drop, or it's changed in WordPress.",
          sel("ai.every", [[7, "Every week"], [14, "Every 2 weeks"]], t.ai.every))}
        ${row("Backed by at least", "Search impressions (last 28 days) behind the searches a task targets.",
          `<input class="seo-input seo-w-cfgnum" type="number" min="10" max="500" step="10" data-w-cfg="ai.minImpr" value="${t.ai.minImpr}"${ro}> <span class="seo-note">impressions</span>`)}
        ${row("Quality bar", "A second, quick review scores each task for SEO value. Lower scores are dropped.",
          sel("ai.minScore", [[3, "3 out of 5 (more tasks)"], [4, "4 out of 5"], [5, "5 out of 5 (only the best)"]], t.ai.minScore))}
        ${row("AI tasks per page", "Each time a page is reviewed.", sel("ai.perPage", [[1, "1"], [2, "2"], [3, "3"]], t.ai.perPage))}
        ${row("Draft wording", "Suggested titles, descriptions and FAQ answers, labelled “Draft from Claude: check before publishing”.",
          box("ai.drafts", t.ai.drafts))}
      </div>`;
  }

  /* ----- Brand and wording ----- */

  function brandHtml() {
    return `
      <div class="seo-card">
        <h3 style="margin:0 0 4px">Brand words</h3>
        <p class="seo-note">Searches containing these are grouped as Brand and left out of Opportunities and the coverage meter.</p>
        <div class="seo-w-chips">${brand.map((b, j) => `<span class="seo-w-tag is-b">${h.esc(b)}<button type="button" data-w-bx="${j}"
            aria-label="Remove ${h.esc(b)}">×</button></span>`).join("")}
          <input data-w-bin placeholder="Add a brand word, then Enter" maxlength="40" aria-label="Brand word"></div>
      </div>
      <div class="seo-card">
        <h3 style="margin:0 0 4px">Spelling: words to accept</h3>
        <p class="seo-note">Names, treatments and products the spelling check shouldn't flag. Common ones (Dermedica, Ultherapy, Cosmelan, HydraFacial and more),
          your brand words and your topic words are already accepted.</p>
        <div class="seo-w-chips">${spellWords.map((b, j) => `<span class="seo-w-tag is-b">${h.esc(b)}<button type="button" data-w-swx="${j}"
            aria-label="Remove ${h.esc(b)}">×</button></span>`).join("")}
          <input data-w-swin placeholder="Add a word, then Enter" maxlength="40" aria-label="Word to accept"></div>
      </div>
      <div class="seo-card">
        <div class="seo-row" style="margin:0 0 4px"><h3 style="margin:0">Advertising wording</h3>
          <span class="seo-note">${plural(wording.length, "word")}</span><span class="seo-sp"></span>
          <button class="seo-btn" type="button" data-w-wedit>${wEdit ? "Done" : "Edit list"}</button></div>
        <p class="seo-note">Site health looks for these on priority pages, including titles, descriptions and image alt text. Whole words only.
          This is a starting list, not legal advice: have it checked by your compliance adviser.</p>
        ${wEdit ? `<p class="seo-note">One per line, with the reason after a <code>|</code>. Saves when you click outside the box.</p>
            <textarea class="seo-input seo-w-full seo-w-ta" rows="12" data-w-words>${h.esc(wording.map((x) => (x.why ? `${x.word} | ${x.why}` : x.word)).join("\n"))}</textarea>
            <div class="seo-w-acts"><button class="seo-btn" type="button" data-w-wdefault>Reset to the suggested list</button></div>`
          : `<div>${wording.map((x) => `<span class="seo-w-tag is-r" title="${h.esc(x.why || "")}">${h.esc(x.word)}</span>`).join("")}</div>`}
      </div>`;
  }

  function saveWording(text) {
    const list = [];
    const seen = new Set();
    for (const l of String(text).split(/\n+/)) {
      const [wd, ...rest] = l.split("|");
      const word = norm(wd);
      if (!word || seen.has(word)) continue;
      seen.add(word);
      list.push({ word: word.slice(0, 80), why: rest.join("|").trim().slice(0, 150) });
    }
    wording = list.slice(0, 200);
    persist({ compliance: wording });
  }

  /* ----- the page ----- */

  function draw() {
    const tabs = [["topics", "Topics"], ["pri", `★ Priority pages <span class="seo-w-n">${keyPages.length}</span>`],
      ["tasks", "Tasks"], ["brand", "Brand and wording"]];
    wrap.innerHTML = `
      <div class="seo-row seo-w-stabs">
        ${tabs.map(([k, l]) => `<button class="seo-w-stab ${ui.sset === k ? "is-on" : ""}" type="button" data-w-sset="${k}">${l}</button>`).join("")}
        <span class="seo-sp"></span><span class="seo-note" data-w-sstat>${h.esc(lastStatus)}</span>
      </div>
      ${ui.sset === "pri" ? priHtml() : ui.sset === "tasks" ? tasksHtml() : ui.sset === "brand" ? brandHtml() : topicsHtml()}`;
  }
  const refocus = (s) => wrap.querySelector(s)?.focus();

  wrap.oninput = (e) => {
    const t = e.target;
    if (t.dataset.wCfg === "perDay") {   // the number beside the slider follows it; saving happens on release
      const out = wrap.querySelector("[data-w-cfgout]");
      if (out) out.textContent = t.value;
      return;
    }
    if (t.dataset.wTname !== undefined) { topics[+t.dataset.wTname].name = t.value; }
    else if (t.dataset.wChipin !== undefined && t.value.includes(",")) {
      const [i, k] = t.dataset.wChipin.split("|");
      if (addWords(+i, k, t.value)) saveTopics();
      draw(); refocus(`[data-w-chipin="${i}|${k}"]`);
    }
    else if (t.matches("[data-w-tfind]")) { tFind = t.value; tMore = false; wrap.querySelector("[data-w-tlist]").innerHTML = tListHtml(sel); }
    else if (t.matches("[data-w-pfind]")) { pFind = t.value; pMore = false; wrap.querySelector("[data-w-plist]").innerHTML = pListHtml(); }
  };

  wrap.onchange = (e) => {
    const t = e.target;
    const row = t.closest(".seo-w-pk");
    if (t.dataset.wCfg !== undefined) {
      if (!c.isAdmin) return;
      const cur = taskConfig(w);
      const next = { perDay: cur.perDay, spread: cur.spread, ai: { ...cur.ai } };
      const k = t.dataset.wCfg;
      const v = t.type === "checkbox" ? t.checked : Number(t.value);
      if (k.startsWith("ai.")) next.ai[k.slice(3)] = v; else next[k] = v;
      w.settings = { ...(w.settings || {}), tasks: next };
      persist({ tasks: next });
      const lab = t.closest(".seo-w-switch")?.querySelector("span");
      if (lab) lab.textContent = t.checked ? "On" : "Off";
      return;
    }
    if (t.dataset.wOwner !== undefined) { if (c.isAdmin) setOwner(t.dataset.wOwner, t.value); return; }
    if (t.matches("[data-w-tpd]")) {
      const n = Math.min(30, Math.max(1, Math.round(Number(t.value) || 5)));
      t.value = n;
      persist({ tasksPerDay: n });
      return;
    }
    if (t.dataset.wTname !== undefined) { saveTopics(); draw(); }
    else if (t.matches("[data-w-words]")) saveWording(t.value);
    else if (t.dataset.wTpage !== undefined && topics[sel]) {
      const tp = topics[sel], k = npath(t.dataset.wTpage);
      tp.pages = t.checked ? tp.pages.concat([t.dataset.wTpage]) : tp.pages.filter((p) => npath(p) !== k);
      row?.classList.toggle("is-on", t.checked);
      saveTopics();
      const bar = wrap.querySelector("[data-w-tlist] .seo-w-pkbar");
      if (bar) {   // redraw just the bar, so the list doesn't jump around while ticking
        const tmp = document.createElement("div");
        tmp.innerHTML = tListHtml(sel);
        const fresh = tmp.querySelector(".seo-w-pkbar");
        if (fresh) bar.replaceWith(fresh);
      }
    } else if (t.dataset.wPpage !== undefined && c.isAdmin) {
      const k = npath(t.dataset.wPpage);
      if (t.checked && keyPages.length >= PRI_MAX) { t.checked = false; toast(`You can have up to ${PRI_MAX} priority pages. Remove one first.`, true); return; }
      keyPages = t.checked ? keyPages.concat([t.dataset.wPpage]) : keyPages.filter((p) => npath(p) !== k);
      row?.classList.toggle("is-on", t.checked);
      savePriority();
      const cnt = wrap.querySelector("[data-w-pcount]");
      if (cnt) cnt.textContent = `${keyPages.length} of ${PRI_MAX} priority pages`;
      wrap.querySelector("[data-w-pcards]").innerHTML = pcardsHtml();
    }
  };

  wrap.onkeydown = (e) => {
    const ci = e.target.closest?.("[data-w-chipin]");
    if (ci) {
      const [i, k] = ci.dataset.wChipin.split("|");
      if (e.key === "Enter" || e.key === ",") {
        e.preventDefault();
        if (addWords(+i, k, ci.value)) { saveTopics(); draw(); refocus(`[data-w-chipin="${i}|${k}"]`); } else ci.value = "";
      } else if (e.key === "Backspace" && !ci.value && topics[+i][k].length) {
        topics[+i][k].pop(); saveTopics(); draw(); refocus(`[data-w-chipin="${i}|${k}"]`);
      }
      return;
    }
    const si = e.target.closest?.("[data-w-swin]");
    if (si && (e.key === "Enter" || e.key === ",")) {
      e.preventDefault();
      const add = si.value.split(",").map((x) => norm(x).slice(0, 40)).filter((x) => x && !spellWords.includes(x));
      if (add.length) { spellWords = spellWords.concat(add); saveSpell(add, []); draw(); refocus("[data-w-swin]"); }
      else si.value = "";
      return;
    }
    const bi = e.target.closest?.("[data-w-bin]");
    if (bi && (e.key === "Enter" || e.key === ",")) {
      e.preventDefault();
      if (addBrand(bi.value)) { persist({ brand: brand.slice(0, 20) }); draw(); refocus("[data-w-bin]"); } else bi.value = "";
    }
  };

  wrap.onclick = (e) => {
    if (e.target.closest(".seo-w-pk")) return;   // tick boxes use onchange
    if (e.target.closest("[data-w-owner]")) { e.stopPropagation(); return; }   // don't open the page panel too
    const t = e.target.closest("button");
    if (!t || t.dataset.open !== undefined) return;   // rows and Open buttons: seo.js opens the page panel
    // Buttons inside a clickable row shouldn't also open the panel
    if (t.dataset.wPrm !== undefined || t.dataset.wPfill !== undefined) e.stopPropagation();
    commitPending();
    const d = t.dataset;

    if (d.wSset !== undefined) { ui.sset = d.wSset; draw(); return; }

    /* topics */
    if (d.wTcard !== undefined) {
      const i = +d.wTcard;
      sel = sel === i ? -1 : i; tPick = false; tFind = ""; tMore = false;
      draw();
      if (sel >= 0) wrap.querySelector(".seo-w-tedit")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      return;
    }
    if (d.wAdd !== undefined) {
      topics.push({ name: "New topic", concern: [], treatment: [], pages: [] });
      sel = topics.length - 1; tPick = false;
      saveTopics(); draw();
      const el = wrap.querySelector(`[data-w-tname="${sel}"]`);
      el?.focus(); el?.select();
      return;
    }
    if (d.wTclose !== undefined) { sel = -1; draw(); return; }
    if (d.wChipx !== undefined) {
      const [i, k, j] = d.wChipx.split("|");
      topics[+i][k].splice(+j, 1); saveTopics(); draw(); return;
    }
    if (d.wRm !== undefined) {
      const i = +d.wRm;
      if (!confirm(`Delete the topic “${topics[i].name || "Untitled topic"}”? Its searches go back to “Searches to sort”.`)) return;
      topics.splice(i, 1); sel = -1; saveTopics(true); draw(); return;
    }
    if (d.wUp !== undefined || d.wDown !== undefined) {
      const i = +(d.wUp ?? d.wDown), j = d.wUp !== undefined ? i - 1 : i + 1;
      if (j < 0 || j >= topics.length) return;
      [topics[i], topics[j]] = [topics[j], topics[i]];
      sel = j; saveTopics(); draw(); return;
    }
    if (d.wTpick !== undefined) { tPick = !tPick; tFind = ""; tMore = false; draw(); return; }
    if (d.wTpx !== undefined && topics[sel]) {
      topics[sel].pages = topics[sel].pages.filter((p) => npath(p) !== npath(d.wTpx));
      saveTopics(); draw(); return;
    }
    if (d.wTall !== undefined && topics[sel]) {
      const tp = topics[sel];
      const have = new Set(tp.pages.map(npath));
      const add = (tFind.trim() ? tMatch : tSugList).filter((p) => !have.has(npath(p)));
      if (!add.length) return;
      tp.pages = tp.pages.concat(add);
      saveTopics(); draw(); refocus("[data-w-tfind]");
      toast(`Ticked ${plural(add.length, "page")}`);
      return;
    }
    if (d.wTnone !== undefined && topics[sel]) {
      const tp = topics[sel];
      if (tFind.trim()) {
        const drop = new Set(tMatch.map(npath));
        tp.pages = tp.pages.filter((p) => !drop.has(npath(p)));
      } else {
        if (!confirm(`Untick all ${tp.pages.length} pages from ${tp.name}?`)) return;
        tp.pages = [];
      }
      saveTopics(); draw(); refocus("[data-w-tfind]");
      return;
    }
    if (d.wTmore !== undefined) { tMore = true; wrap.querySelector("[data-w-tlist]").innerHTML = tListHtml(sel); return; }
    if (d.wGok !== undefined) { guessed = false; saveTopics(true); draw(); return; }
    if (d.wSuggest !== undefined) {
      if (topics.length && !confirm("Replace your topics with the suggested list? Pages ticked on topics with the same name are kept.")) return;
      const keep = new Map(topics.map((x) => [x.name.toLowerCase(), x.pages]));
      topics = SUGGESTED.topics.map((x) => ({ name: x.name, concern: x.concern.slice(), treatment: x.treatment.slice(),
        pages: (keep.get(x.name.toLowerCase()) || []).slice() }));
      if (!brand.length) { brand = SUGGESTED.brand.slice(); persist({ brand }); }
      sel = -1; saveTopics(true); draw(); return;
    }

    /* searches to sort */
    if (d.wCmore !== undefined) { cMore = true; draw(); return; }
    const cl = t.closest("[data-w-cl]");
    const g = cl ? groupsBy.get(cl.dataset.wCl) : null;
    if (g && d.wCopen !== undefined) { cOpen = cOpen === g.w ? "" : g.w; draw(); return; }
    if (g && (d.wCadd !== undefined || d.wOadd !== undefined)) {
      let word = g.w, i = g.to, kind = g.kind;
      if (d.wOadd !== undefined) {
        word = norm(cl.querySelector("[data-w-oword]").value);
        const ti = cl.querySelector("[data-w-otopic]").value;
        kind = cl.querySelector("[data-w-okind]").value;
        if (!word) { toast("Type the word to add.", true); return; }
        if (ti === "") { toast("Choose a topic.", true); return; }
        if (ti === "new") {
          const name = prompt("Name for the new topic", titleCase(word));
          if (!name || !name.trim()) return;
          topics.push({ name: name.trim().slice(0, 60), concern: [], treatment: [], pages: [] });
          i = topics.length - 1;
        } else i = +ti;
      }
      if (i < 0 || !topics[i]) return;
      addWords(i, kind, word);
      cOpen = "";
      saveTopics(true);
      toast(`Added “${word}” to ${topics[i].name}`);
      draw();
      return;
    }

    /* priority pages */
    if (d.wPpick !== undefined) { pPick = !pPick; pFind = ""; pMore = false; draw(); return; }
    if (d.wPf !== undefined) { pFilt = d.wPf; pMore = false; draw(); return; }
    if (d.wPmore !== undefined) { pMore = true; wrap.querySelector("[data-w-plist]").innerHTML = pListHtml(); return; }
    if (d.wTop !== undefined && c.isAdmin) {
      if (keyPages.length && !confirm("Replace your priority pages with the home page and the 15 busiest pages?")) return;
      keyPages = ["/", ...idx.list.filter((x) => x.clicks > 0 && npath(x.path) !== "/").slice(0, 15).map((x) => x.path)];
      savePriority(); draw(); return;
    }
    if (d.wPfill !== undefined && c.isAdmin) {
      const { paths, info } = prioritySettings(w);
      const now = new Date().toISOString();
      let n = 0;
      const next = paths.map((p) => {
        const cur = info.find((x) => npath(x.path) === npath(p)) || { path: p, target: "", goal: "", support: "", note: "" };
        if (cur.target) return cur;   // keep targets someone already chose
        const s = suggestPriority(w, c.data, p);
        if (!s.target) return cur;
        n++;
        return { ...cur, path: cur.path || p, target: s.target, goal: cur.goal || s.goal, support: cur.support || s.support, by: uid(), at: now };
      });
      if (!n) { toast("These pages don't have enough searches yet to suggest one.", true); return; }
      w.settings = { ...(w.settings || {}), priorityInfo: next };
      persist({ priorityInfo: next });
      toast(`Suggested ${plural(n, "target search")}. Check them in each page's panel.`);
      draw();
      return;
    }
    if (d.wPrm !== undefined && c.isAdmin) {
      if (!confirm(`Remove ${d.wPrm} from priority pages? Site health stops checking it.`)) return;
      keyPages = keyPages.filter((p) => npath(p) !== npath(d.wPrm));
      savePriority(); draw(); return;
    }

    /* brand and wording */
    if (d.wSwx !== undefined) { const gone = spellWords.splice(+d.wSwx, 1); saveSpell([], gone); draw(); return; }
    if (d.wBx !== undefined) { brand.splice(+d.wBx, 1); persist({ brand: brand.slice() }); draw(); return; }
    if (d.wWedit !== undefined) {
      const ta = wrap.querySelector("[data-w-words]");
      if (ta) saveWording(ta.value);
      wEdit = !wEdit; draw(); return;
    }
    if (d.wWdefault !== undefined) {
      if (!confirm("Replace the advertising wording list with the suggested list?")) return;
      saveWording(COMPLIANCE.map((x) => `${x.word} | ${x.why}`).join("\n"));
      draw(); return;
    }
  };
  // Drag to reorder priority pages (admins)
  makeSortable(wrap, (keys, from, to) => {
    if (!c.isAdmin) return;
    keyPages = keys.slice();
    savePriority();
    logPriority(c, [{ path: keys[to], note: `moved to #${to + 1} (was #${from + 1})` }]);
    const box = wrap.querySelector("[data-w-pcards]");
    if (box) box.innerHTML = pcardsHtml();   // renumber
  });
  if (c.isAdmin) {
    listStaffDetails().then((list) => {
      team = (list || []).filter((s) => s.id && s.seo).map((s) => ({ id: s.id, name: s.name || "Staff" }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const box = wrap.querySelector("[data-w-pcards]");
      if (box) box.innerHTML = pcardsHtml();
    }).catch((err) => console.warn("Staff not loaded for page owners:", err));
  }

  draw();
}

/* ---------- styles ---------- */

const CSS = `
.seo-w-intro{margin:0 0 12px}
.seo-w-topics{max-height:none;margin-bottom:6px}
.seo-table tr.is-on td{background:rgba(37,99,235,.07)}
.seo-w-qhead{margin-top:18px}
.seo-w-qhead h3{margin:0;font-size:15px}
.seo-w-toppage{max-width:260px;color:var(--text-muted,#6b7280)}
.seo-table tr.seo-w-sub td{background:#f8fafc;white-space:normal;cursor:default}
.seo-w-mini{width:100%;border-collapse:collapse;font-size:12.5px}
.seo-w-mini th,.seo-w-mini td{padding:5px 8px;text-align:right;border-top:1px solid var(--border,#e5e7eb)}
.seo-w-mini th:first-child,.seo-w-mini td:first-child{text-align:left;word-break:break-all}
.seo-w-link{border:0;background:none;padding:0;color:var(--accent,#2563eb);font:inherit;cursor:pointer;text-align:left;word-break:break-all}
.seo-w-link:hover{text-decoration:underline}
.seo-w-n{display:inline-block;min-width:18px;margin-left:4px;padding:0 6px;border-radius:999px;background:rgba(0,0,0,.08);font-size:11px}
.seo-btn.on .seo-w-n{background:rgba(255,255,255,.25)}
.seo-w-chip{border:1px solid var(--border,#e5e7eb);background:var(--card,#fff);color:inherit;border-radius:999px;padding:4px 12px;font:inherit;font-size:12.5px;cursor:pointer}
.seo-w-chip em{font-style:normal;color:var(--text-muted,#6b7280);margin-left:3px}
.seo-w-chip.is-on{border-color:var(--accent,#2563eb);background:#eff6ff;color:#1d4ed8}
.seo-w-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
.seo-w-card{display:flex;flex-direction:column;gap:6px;padding:14px;background:var(--card,#fff);border:1px solid var(--border,#e5e7eb);border-top:3px solid var(--tone,#94a3b8);border-radius:10px;font-size:13px;min-width:0}
.seo-w-card.is-blue{--tone:#2563eb}.seo-w-card.is-amber{--tone:#d97706}.seo-w-card.is-red{--tone:#dc2626}.seo-w-card.is-violet{--tone:#7c3aed}
.seo-w-card header{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
.seo-w-card h4{margin:2px 0;font-size:15px;word-break:break-word}
.seo-w-card p{margin:0;line-height:1.45}
.seo-w-pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:var(--pbg,#f1f5f9);color:var(--pfg,#475569)}
.seo-w-pill.is-blue{--pbg:#eff6ff;--pfg:#1d4ed8}.seo-w-pill.is-amber{--pbg:#fffbeb;--pfg:#b45309}
.seo-w-pill.is-red{--pbg:#fef2f2;--pfg:#b91c1c}.seo-w-pill.is-violet{--pbg:#f5f3ff;--pfg:#6d28d9}
.seo-w-gain{font-size:12px;font-weight:600;color:#16a34a}
.seo-w-todo{padding:8px 10px;border-radius:8px;background:#f8fafc}
.seo-w-spark{display:flex;align-items:center;gap:8px}
.seo-w-note summary{cursor:pointer;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-w-note textarea{display:block;width:100%;min-width:0;margin:6px 0;box-sizing:border-box;resize:vertical}
.seo-w-notetext{padding:8px 10px;border-radius:8px;background:#fffbeb}
.seo-w-acts{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding-top:6px}
.seo-w-card .seo-w-acts{margin-top:auto}
.seo-w-log{display:grid;grid-template-columns:minmax(280px,380px) minmax(0,1fr);gap:16px;align-items:start}
.seo-w-log.is-ro{grid-template-columns:minmax(0,1fr)}
.seo-w-form h3{margin:0 0 8px;font-size:15px}
.seo-w-fgrid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0}
.seo-w-fgrid label{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:var(--text-muted,#6b7280)}
.seo-w-fgrid label small{font-weight:400}
.seo-w-fgrid .is-wide{grid-column:1/-1}
.seo-w-fgrid .seo-input{width:100%;min-width:0;box-sizing:border-box;font-weight:400}
.seo-w-month{margin:16px 0 4px;font-size:12px;letter-spacing:.05em;text-transform:uppercase;color:var(--text-muted,#6b7280)}
.seo-w-entry{display:grid;grid-template-columns:100px minmax(0,1fr) auto;gap:12px;padding:10px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-w-edate{font-size:12px;color:var(--text-muted,#6b7280)}
.seo-w-emain{display:flex;flex-direction:column;gap:3px;min-width:0}
.seo-w-enote{margin:2px 0;white-space:pre-wrap}
.seo-w-effect{font-size:12px}
.seo-w-entry .seo-w-acts{padding-top:0;align-items:flex-start}
.seo-w-set{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(260px,1fr);gap:16px;align-items:start}
.seo-w-trow{display:grid;grid-template-columns:180px minmax(0,1fr) auto auto;gap:6px;margin-bottom:6px}
.seo-w-trow .seo-input,.seo-w-full{width:100%;min-width:0;box-sizing:border-box}
.seo-w-panel h3{margin:18px 0 6px;font-size:14px}
.seo-w-why{list-style:none;margin:6px 0 8px;padding:0;font-size:13px}
.seo-w-why li{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:6px 0;border-top:1px solid var(--border,#e5e7eb)}
.seo-w-why li.is-main{font-weight:600}
.seo-w-why small{display:block;margin-top:2px;font-weight:400;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-w-why .n{white-space:nowrap;font-weight:600}
.seo-w-why .n.up{color:#16a34a}.seo-w-why .n.down{color:#dc2626}.seo-w-why .n.flat{color:var(--text-muted,#6b7280)}
.seo-w-tip{padding:8px 10px;border-radius:8px;background:#eff6ff;font-size:13px;line-height:1.45;margin:6px 0 8px}
.seo-w-rel td{vertical-align:top}
.seo-w-plan{margin:8px 0 10px;padding:8px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff)}
.seo-w-plan summary{cursor:pointer;font-weight:600;font-size:14px}
.seo-w-plan summary small{font-weight:400;color:var(--text-muted,#6b7280)}
.seo-w-plan h4{margin:12px 0 4px;font-size:11.5px;letter-spacing:.05em;text-transform:uppercase;color:var(--text-muted,#6b7280)}
.seo-w-plan ol{margin:0;padding-left:20px;font-size:13px;line-height:1.5}
.seo-w-plan li{margin:0 0 7px}
.seo-w-eff{display:inline-block;padding:0 6px;border-radius:999px;font-size:10.5px;font-weight:600;vertical-align:1px;cursor:help}
.seo-w-eff.is-quick{background:#ecfdf5;color:#047857}
.seo-w-eff.is-medium{background:#fffbeb;color:#b45309}
.seo-w-eff.is-bigger{background:#fef2f2;color:#b91c1c}
.seo-w-mini td{vertical-align:top}
.seo-w-plog{margin:0 0 10px;padding-left:18px;font-size:13px}
.seo-w-plog span{color:var(--text-muted,#6b7280);margin-right:4px}
.seo-mark line{stroke:#f59e0b;stroke-width:1.5;stroke-dasharray:4 4}
.seo-mark circle{fill:#f59e0b;cursor:help}
.seo-w-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2000;padding:10px 16px;border-radius:999px;background:#0f172a;color:#fff;font-size:14px;box-shadow:0 8px 24px rgba(0,0,0,.2)}
.seo-w-toast.is-bad{background:#b91c1c}
.seo-star{border:0;background:none;padding:0 5px 0 0;font:inherit;font-size:15px;line-height:1;color:#cbd5e1;cursor:pointer;vertical-align:-1px}
.seo-star:hover,.seo-star.is-on{color:#f59e0b}
span.seo-star{cursor:default}
.seo-w-pill.is-pri{--pbg:#fffbeb;--pfg:#b45309}
.seo-w-card.is-pri{background:linear-gradient(#fffdf5,#fff 45%)}
.seo-w-legend{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin:4px 0 10px;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-w-tag{display:inline-flex;align-items:center;gap:2px;margin:0 4px 4px 0;padding:1px 8px;border-radius:999px;font-size:12px;line-height:1.6;white-space:nowrap}
.seo-w-tag.is-c{background:#f5f3ff;color:#5b21b6}
.seo-w-tag.is-t{background:#ecfdf5;color:#047857}
.seo-w-tag button{border:0;background:none;padding:0 0 0 3px;font:inherit;font-size:14px;line-height:1;color:inherit;cursor:pointer;opacity:.6}
.seo-w-tag button:hover{opacity:1}
.seo-w-thead,.seo-w-trow2{display:grid;grid-template-columns:150px minmax(0,1fr) minmax(0,1fr) 72px;gap:10px;align-items:start}
.seo-w-thead{padding:0 8px 4px;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-w-trow2{padding:9px 8px;border-top:1px solid var(--border,#e5e7eb);font-size:13px;cursor:pointer}
.seo-w-trow2:hover{background:#f8fafc}
.seo-w-trow2.is-open{background:#eff6ff;border-radius:8px 8px 0 0}
.seo-w-trow2 .is-none{color:#b45309}
.seo-w-tedit{margin:0 0 10px;padding:12px;border:1px solid #bfdbfe;border-top:0;border-radius:0 0 10px 10px}
.seo-w-tedit-h{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.seo-w-tedit-h .seo-input{flex:0 1 240px;min-width:0;font-weight:600}
.seo-w-tcols{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}
.seo-w-chips{display:flex;flex-wrap:wrap;align-items:center;min-height:38px;margin-top:4px;padding:6px 8px 2px;border:1px solid var(--border,#e5e7eb);border-radius:8px;background:var(--card,#fff);box-sizing:border-box}
.seo-w-chips input{flex:1;min-width:110px;margin-bottom:4px;border:0;outline:0;background:none;font:inherit;font-size:13px;color:inherit}
.seo-w-find{min-width:0;width:220px}
.seo-w-pklist{border:1px solid var(--border,#e5e7eb);border-radius:8px;background:var(--card,#fff)}
.seo-w-pk{display:grid;grid-template-columns:18px minmax(0,1fr) 56px;gap:10px;align-items:center;padding:7px 10px;border-top:1px solid var(--border,#e5e7eb);font-size:13px;cursor:pointer}
.seo-w-pk:first-child{border-top:0}
.seo-w-pk:hover{background:#f8fafc}
.seo-w-pk.is-on{background:#eff6ff}
.seo-w-pk input{margin:0}
.seo-w-pkt{min-width:0}
.seo-w-pkt .t,.seo-w-pkt .p{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-w-pkt .p{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;color:var(--text-muted,#6b7280)}
.seo-w-pkt em{margin-left:6px;padding:0 6px;border-radius:999px;background:#fffbeb;color:#b45309;font-style:normal;font-size:11px}
.seo-w-pkt em.is-old{background:#f1f5f9;color:#475569}
.seo-w-pkc{text-align:right;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-w-orow{padding:9px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-w-orow > div:first-child{display:flex;justify-content:space-between;gap:8px}
.seo-w-oacts{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:6px}
.seo-w-oacts .seo-input{width:100%;min-width:0;box-sizing:border-box;padding:4px 8px}
.seo-w-cfgrow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:16px;align-items:center;padding:10px 0;border-top:1px solid var(--border,#e5e7eb)}
.seo-w-cfgrow strong{display:block;font-size:13px}
.seo-w-cfgrow small{display:block;margin-top:2px;font-size:12px;line-height:1.4;color:var(--text-muted,#6b7280)}
.seo-w-cfgctl{display:flex;align-items:center;gap:8px;justify-content:flex-end}
.seo-w-cfgctl input[type=range]{width:200px}
.seo-w-cfgctl select.seo-input{min-width:0}
.seo-w-cfgn{min-width:28px;font-size:18px;font-weight:700;text-align:right}
.seo-w-cfgnum{min-width:0;width:90px}
.seo-w-switch{display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer}
@media (max-width:640px){.seo-w-cfgrow{grid-template-columns:1fr}.seo-w-cfgctl{justify-content:flex-start}}
.seo-w-psum{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}
.seo-w-plist th,.seo-w-plist td{text-align:left;vertical-align:top}
.seo-w-plist td{white-space:normal}
.seo-w-plist td:first-child{width:38%;max-width:420px}
.seo-w-pt{display:flex;gap:6px;align-items:flex-start;min-width:0}
.seo-w-ptitle{max-width:380px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-w-pwhy{max-width:260px;margin-top:3px;font-size:12px;line-height:1.4;color:var(--text-muted,#6b7280)}
.seo-w-ok{color:#047857;font-weight:600}
.seo-w-pnum{flex:none;min-width:28px;font-size:12px;font-weight:700;color:#b45309}
.seo-w-grip,.seo-t-grip{flex:none;padding:2px 4px;margin-left:-4px;color:#94a3b8;font-size:14px;letter-spacing:-2px;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}
.seo-w-grip:hover,.seo-t-grip:hover{color:#475569}
[data-sort-key].is-dragging{position:relative;z-index:2;background:#eff6ff !important;box-shadow:0 6px 18px rgba(15,23,42,.15)}
[data-sort-key].is-dragging td{background:#eff6ff}
body.seo-dragging,body.seo-dragging *{cursor:grabbing !important;user-select:none !important;-webkit-user-select:none !important}
.seo-w-pact{text-align:right !important;white-space:nowrap !important}
.seo-w-pkbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 6px}
.seo-w-pkbar .seo-btn{padding:4px 10px;font-size:12px}
.seo-w-stabs{gap:6px;margin-bottom:14px}
.seo-w-stab{border:1px solid var(--border,#e5e7eb);background:var(--card,#fff);color:inherit;border-radius:999px;padding:6px 14px;font:inherit;font-size:13px;cursor:pointer}
.seo-w-stab.is-on{border-color:var(--accent,#2563eb);background:#eff6ff;color:#1d4ed8;font-weight:600}
.seo-w-cov{padding:12px 14px;border-radius:10px;background:#f8fafc;border:1px solid var(--border,#e5e7eb)}
.seo-w-covn{font-size:26px;font-weight:700;line-height:1}
.seo-w-bar{display:block;height:6px;margin:8px 0 6px;border-radius:3px;background:#e5e7eb;overflow:hidden}
.seo-w-bar.is-big{height:8px;margin-bottom:0}
.seo-w-bar i{display:block;height:100%;border-radius:3px;background:var(--accent,#2563eb)}
.seo-w-tcards{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px}
.seo-w-tcard{display:block;width:100%;padding:12px 14px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff);color:inherit;font:inherit;text-align:left;cursor:pointer}
.seo-w-tcard:hover{border-color:#93c5fd}
.seo-w-tcard.is-sel{border-color:var(--accent,#2563eb);box-shadow:0 0 0 1px var(--accent,#2563eb)}
.seo-w-tcard > .seo-note{display:block;margin-top:2px}
.seo-w-tch{display:flex;justify-content:space-between;gap:8px;font-size:14px}
.seo-w-warn{color:#b45309;font-weight:600}
.seo-w-tedit{margin:10px 0 0;padding:12px 14px;border:1px solid #bfdbfe;border-radius:10px;background:var(--card,#fff)}
.seo-w-tpages{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:12px;font-size:13px}
.seo-w-ptag{display:inline-flex;align-items:center;gap:2px;max-width:280px;padding:2px 8px;border:1px solid var(--border,#e5e7eb);border-radius:999px;font-size:12px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.seo-w-ptag button,.seo-w-tag button{border:0;background:none;padding:0 0 0 3px;font:inherit;font-size:14px;line-height:1;color:inherit;cursor:pointer;opacity:.6}
.seo-w-clist{border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff);margin-top:8px}
.seo-w-cl{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 12px;align-items:center;padding:10px 14px;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-w-cl:first-child{border-top:0}
.seo-w-clm{min-width:0}
.seo-w-clq{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-w-cla{display:flex;gap:6px}
.seo-w-cl .seo-w-oacts{grid-column:1/-1;grid-template-columns:minmax(0,1fr) minmax(0,1fr) 140px auto;margin:4px 0 0}
.seo-w-tag.is-b{background:#f1f5f9;color:#334155}
.seo-w-tag.is-r{background:#fef2f2;color:#b91c1c;cursor:help}
.seo-w-picker{margin:10px 0}
.seo-w-pcards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px;margin-top:10px}
.seo-w-pcard{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff);font-size:13px;min-width:0}
.seo-w-pch{display:flex;gap:6px;align-items:flex-start}
.seo-w-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
.seo-w-pmeta{display:flex;align-items:center;gap:8px;min-width:0}
.seo-w-pwhy{margin:0;line-height:1.4}
.seo-w-pcard .seo-w-acts{margin-top:auto}
.seo-pr-pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap}
.seo-pr-pill.is-red{background:#fef2f2;color:#b91c1c}.seo-pr-pill.is-amber{background:#fffbeb;color:#b45309}
.seo-pr-pill.is-green{background:#ecfdf5;color:#047857}.seo-pr-pill.is-grey{background:#f1f5f9;color:#475569}
.seo-vx{display:inline-flex;align-items:center;gap:4px;padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;background:#f1f5f9;color:#475569;vertical-align:1px}
.seo-vx.is-green{background:#ecfdf5;color:#047857}.seo-vx.is-red{background:#fef2f2;color:#b91c1c}
.seo-vx.is-blue{background:#eff6ff;color:#1d4ed8}.seo-vx.is-amber{background:#fffbeb;color:#b45309}
.seo-w-fxlist{list-style:none;margin:0 0 8px;padding:0;font-size:13px}
.seo-w-fxlist li{padding:7px 0;border-top:1px solid var(--border,#e5e7eb)}
.seo-w-fxlist li:first-child{border-top:0}
.seo-w-fxlist li > div{margin-top:2px}
@media (max-width:900px){.seo-w-log,.seo-w-set{grid-template-columns:1fr}}
@media (max-width:640px){.seo-w-cl .seo-w-oacts{grid-template-columns:1fr 1fr}}
@media (max-width:640px){
  .seo-w-thead{display:none}
  .seo-w-trow2{grid-template-columns:1fr}
  .seo-w-tcols{grid-template-columns:1fr}
  .seo-w-find{width:100%}
}
@media (max-width:640px){
  .seo-w-entry{grid-template-columns:1fr}
  .seo-w-trow{grid-template-columns:1fr auto auto}
  .seo-w-trow input:first-child{grid-column:1/-1}
  .seo-w-fgrid{grid-template-columns:1fr}
}
`;

function injectWorkCss() {
  if (document.getElementById("seo-work-css")) return;
  const s = document.createElement("style");
  s.id = "seo-work-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
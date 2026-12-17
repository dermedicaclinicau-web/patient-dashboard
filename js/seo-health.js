// seo-health.js — SEO Phase 3: the Site health tab, and speed + issues in the page panel.
// Reads seo_state/health, seo_health (current build) and seo_issues (what staff have ignored).

import { db, auth } from "./firebase-config.js";
import { contentHtml, contentClick, recheckPages, altBody, fixApi, fixErr, askConfirm, askAdOk, adOkNote, injectCss as fxCss } from "./seo-content.js";
import { peekLeads, leadsByPage } from "./seo-leads.js?v=3";
import { loadConflicts, conflictsHtml, conflictsClick, conflictsBadge } from "./seo-conflicts.js?v=2";
import {
  doc, getDoc, setDoc, collection, query, where, orderBy, limit, getDocs, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const SEV = {
  high: { label: "High", tone: "red", rank: 0 },
  medium: { label: "Medium", tone: "amber", rank: 1 },
  low: { label: "Low", tone: "grey", rank: 2 },
};
const GROUPS = { booking: "Bookings and tracking", speed: "Speed", index: "Indexing", content: "Titles & content", links: "Links", images: "Images", wording: "Advertising wording" };
const LOG_TYPE = { booking: "Technical", speed: "Technical", index: "Technical", links: "Links", images: "Content", content: "Title / meta", wording: "Content" };
const HELP = {
  fetch: "Check the page opens in a browser. If it does, the website may be blocking automated checks.",
  blocked: "Ask whoever looks after the website to allow requests from Google's servers (Google Apps Script), or turn off bot blocking for these pages.",
  status: "Fix the page. If it's gone on purpose, remove it from Key pages and redirect the old address to the best page.",
  redirect: "Change the key page in Settings to the address it ends up at, and point menus and links straight there.",
  noindex: "Turn off 'noindex' in the page's SEO settings (in Yoast: Advanced → Allow search engines to show this page). Only leave it on pages that should stay out of Google.",
  no_canonical: "Set a canonical tag that points to the page itself. SEO plugins like Yoast do this automatically.",
  canonical: "The canonical should normally point to the page itself. When it points elsewhere, Google may ignore this page.",
  no_title: "Add a title that says what the page is about, e.g. 'Melasma Treatment Perth | Dermedica'.",
  title_long: "Keep titles to about 60 characters so Google doesn't cut them off. Put the most important words first.",
  title_short: "Make the title more descriptive: the treatment, the place and the clinic name.",
  dup_title: "Give each page its own title, so Google knows which page to show for which search.",
  no_desc: "Add a meta description of 120–155 characters that sums up the page and gives a reason to click.",
  desc_long: "Trim the description to about 155 characters so it isn't cut off.",
  desc_short: "Expand the description to 120–155 characters.",
  dup_desc: "Write a different description for each page.",
  no_h1: "Give the page one main heading (H1) that says what it's about.",
  many_h1: "Keep one H1 for the main heading and change the others to H2 or H3.",
  alt: "Add short alt text describing each image. It helps Google Images and people using screen readers. Decorative images can have empty alt text.",
  broken_link: "Fix or remove the link, or redirect the missing address to the right page.",
  redirect_links: "Update these links to point straight at the final address.",
  wording: "Reword this. Prescription medicine names can't be used in advertising to the public, and AHPRA's guidelines don't allow wording that promises results or downplays risk. Check with your compliance adviser if unsure.",
  cwv_lcp: "Usually the main image or banner is too big. Compress it, use WebP, and make sure the top image isn't lazy-loaded.",
  cwv_inp: "Too much JavaScript is running. Remove unused plugins, sliders and chat widgets, or load them later.",
  cwv_cls: "Give images, embeds and banners a fixed size so the page doesn't shift while they load.",
  score: "Open the page in pagespeed.web.dev to see the biggest problems. Large images and too many plugins are the usual causes.",
  g_not_indexed: "Open the page in URL Inspection (the Inspect link) and press Request indexing. 'Crawled – currently not indexed' means Google saw it but didn't think it was worth adding: make it more useful and clearly different from your other pages, and link to it from the menu or related pages. 'Discovered – currently not indexed' or 'URL is unknown' means Google hasn't visited yet: make sure it's in the sitemap and linked from other pages.",
  g_blocked: "Something tells Google not to index this page. Turn off 'noindex' in the page's SEO settings (in Yoast: Advanced → Allow search engines to show this page).",
  g_robots: "robots.txt stops Google visiting this page. Open dermedica.com.au/robots.txt and remove the Disallow line that matches it (in Yoast: Tools → File editor).",
  g_fetch: "Google couldn't load the page the last time it tried. Check it opens, isn't password protected and doesn't redirect in a loop, then Request indexing.",
  g_canonical: "Google treats a different address as the main version, so this one won't show in search. Make the canonical tag, menu links and sitemap all use the same address, and redirect the other version to it.",
  g_stale: "Google hasn't visited for a while. Link to the page from the home page or menu, update it, and Request indexing in URL Inspection.",
  g_sitemap_missing: "Add the page to the sitemap. Yoast and Rank Math do this automatically unless the page is set to noindex or excluded in their settings.",
  g_rich: "Fix the structured data (schema). Test the page at search.google.com/test/rich-results to see exactly what's wrong.",
  g_error: "Google's URL Inspection didn't answer for this page. It's checked again tomorrow.",
  sm_none: "Submit your sitemap in Search Console → Sitemaps. With Yoast it's usually https://dermedica.com.au/sitemap_index.xml.",
  sm_errors: "Open Search Console → Sitemaps and click the sitemap to see the problems.",
  sm_stale: "Google hasn't read the sitemap recently. Resubmit it in Search Console → Sitemaps.",
  sm_pages_out: "These pages are in the sitemap but not in Google. Check each in the In Google view: improve thin or duplicate pages, and take pages nobody should find (tags, old offers, test pages) out of the sitemap.",
  sm_clicks_missing: "These pages get clicks but aren't in the sitemap. Add them. If they're old addresses, redirect them to the current page.",
  no_tag: "Add the Google Analytics tag to this page. It's usually missing because the page uses a different template or page-builder layout from the rest of the site, or a plugin was set to skip it. Until it's fixed, bookings and enquiries from this page aren't counted.",
  other_tag: "Use the same Google Analytics ID as the rest of the site, or visits to this page are counted in a different account. Check the page's template and any custom code added to it.",
  no_tag_site: "Check Google Analytics is installed (Site Kit, Tag Manager or the theme's settings). If it's added through Cloudflare Zaraz or server-side tagging, press Ignore.",
  no_cta: "Add a clear way to book near the top: a Book a consultation button, an enquiry form, or a phone number people can tap. People who arrive from Google can't book from this page right now.",
  no_cta_body: "Add a Book a consultation button to the page itself, near the top, and another after the main sections. On phones the menu is folded away, so the button there isn't seen.",
  cta_low: "Add a Book a consultation button near the top, after the first short paragraph. Most visitors on phones decide in the first screen or two.",
  booking_down: "Open the link and check it works. If the booking system's address changed, update the link in the website's header, buttons and booking pages.",
};
const LIMITS = { lcp: [2500, 4000], inp: [200, 500], cls: [0.1, 0.25] };

// Bounce rate (Seo12.gs): [sessions, engaged, seconds, …] → 0–1
const bRate = (a) => (a && a[0] ? 1 - a[1] / a[0] : null);
const pctB = (r) => (r == null ? "—" : Math.round(r * 100) + "%");
const durB = (s) => (s == null || !isFinite(s) ? "—" : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s`);
const chipB = (r, n) => (r == null || n < 10 ? '<span class="seo-note">—</span>'
  : `<span class="seo-bnc is-${r <= 0.45 ? "good" : r <= 0.65 ? "ok" : "high"}"${n < 20 ? ' title="Fewer than 20 visits: not much to go on"' : ""}>${pctB(r)}</span>`);

// Fix it (SEO → Website): the issues it can write a suggestion for
const FIX = { no_title: "title", title_long: "title", title_short: "title", dup_title: "title",
  no_desc: "desc", desc_long: "desc", desc_short: "desc", dup_desc: "desc" };
const fixBtn = (path, what, target = "") =>
  `<button class="seo-btn" type="button" data-wsfix="${esc(`${path}|${what}|${target}`)}" title="Open the page's SEO settings">Open in the Website tab</button>`;

// One-click fixes on the Issues tab: state per issue while the page is open { opts, pick, text, now, items, h1, busy, err }
const HX = new Map();
const CHECKING = new Set();   // pages being checked now
// Reads one page again (SeoNow.gs) and updates Site health with the answer. Also used by seo-tasks.js.
export async function checkPageNow(c, path) {
  const r = await fixApi("healthNow", { path });
  const H = c.work.health;
  if (r.page && H) {
    H.rawPages = H.rawPages.map((p) => (p.id === r.page.id ? { ...p, ...r.page } : p));
    applySkip(H);
  }
  document.dispatchEvent(new CustomEvent("seo:page-checked", { detail: { path, tasks: r.tasks || {} } }));   // Tasks and the page panel
  return r;
}

const META = { no_title: "title", title_long: "title", title_short: "title", dup_title: "title",
  no_desc: "desc", desc_long: "desc", desc_short: "desc", dup_desc: "desc" };
const LIM = { title: [30, 60], desc: [120, 155] };
const spinH = '<span class="seo-fx-spin" aria-hidden="true"></span>';
// 🧭 Fix with the Advisor: which problems, and the question it starts with
const ADVK = { cwv_lcp: "speed", cwv_inp: "speed", cwv_cls: "speed", score: "speed", noindex: "index", canonical: "index", no_canonical: "index",
  g_not_indexed: "index", g_blocked: "index", g_fetch: "index", g_canonical: "index", g_stale: "index", g_robots: "index",
  no_cta: "booking", no_cta_body: "booking", cta_low: "booking" };
const ADVQ = {
  speed: (p) => `The page ${p} is slow on phones. What's slowing it down, and what exactly should we change to make it faster?`,
  bounce: (p) => `Too many visitors from Google leave ${p} straight away. Why, and what should we change at the top of the page, in the title and in the description so it matches what they searched for?`,
  index: (p) => `Google isn't showing ${p} properly in search. What's the cause, and what should we change to fix it?`,
  page: (p) => `What should we fix first on ${p} to get more people from Google to book, and exactly how?`,
  booking: (p) => `People who find ${p} on Google have no easy way to book. Where should the Book a consultation button and enquiry form go, especially on phones, and what should the button say?`,
};
const advBtn = (path, kind, show) => (show
  ? `<button class="seo-btn seo-h-adv" type="button" data-h-adv="${esc(path)}|${kind}" title="Opens the Advisor with this page and problem filled in">🧭 Fix with the Advisor</button>` : "");

// Priority pages (seo_settings/main.keyPages). Read here so this file doesn't import seo-work.js.
const normP = (s) => String(s || "").split("#")[0].split("?")[0].replace(/\/+$/, "").toLowerCase() || "/";
function priOf(c) {
  const s = c.work?.settings || {};
  const set = new Set((Array.isArray(s.keyPages) ? s.keyPages : []).map(normP));
  return (path) => (set.has(normP(path)) ? 1 : 0);
}
const starMark = (on) => (on ? `<span class="seo-star is-on" title="Priority page">★</span>` : "");

// Pages not to check (seo_settings/healthskip): [{ path, sub, reason, by, at }]. sub: every page under it too.
const SKIP_WHY = ["Private or members only", "Thank-you or confirmation page", "Test or old page", "Hidden from Google on purpose", "Other"];
const skipKey = (p) => {
  let s = String(p || "").trim().replace(/^https?:\/\/[^/]+/i, "").split("#")[0].split("?")[0];
  try { s = decodeURIComponent(s); } catch { /* as is */ }
  if (!s.startsWith("/")) s = "/" + s;
  return s.replace(/\/+$/, "").toLowerCase() || "/";
};
function skipTest(list) {
  const L = (list || []).map((x) => ({ k: skipKey(x.path), sub: !!x.sub }));
  if (!L.length) return () => false;
  return (path) => {
    if (!path || path === "Whole site") return false;
    const k = skipKey(path);
    return L.some((x) => k === x.k || (x.sub && x.k !== "/" && k.startsWith(x.k + "/")));
  };
}
const cleanPath = (v) => {
  let s = String(v || "").trim().replace(/^https?:\/\/[^/]+/i, "").split("#")[0].split("?")[0];
  if (!s) return "";
  return s.startsWith("/") ? s : "/" + s;
};

/* ---------- helpers ---------- */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const uid = () => auth.currentUser?.uid || "";
const myName = (c) => c.staff?.name || c.staff?.displayName || auth.currentUser?.displayName || "";
const tsDate = (t) => (t?.toDate ? t.toDate() : t ? new Date(t) : null);
const errText = (m) => (/permission/i.test(String(m)) ? "You don't have permission to do that." : String(m));
const when = (t) => {
  const d = tsDate(t);
  return d && !isNaN(d) ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
};
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
const issueId = (path, key) => "i_" + hash(path + "|" + key) + hash("#" + key + path);

function toast(msg, bad) {
  const t = document.createElement("div");
  t.className = "seo-w-toast" + (bad ? " is-bad" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), bad ? 6000 : 2500);
}

const rate = (k, v) => {
  if (v == null) return "";
  if (k === "score") return v >= 90 ? "good" : v >= 50 ? "ni" : "poor";
  return v <= LIMITS[k][0] ? "good" : v <= LIMITS[k][1] ? "ni" : "poor";
};
const fmtM = { lcp: (v) => (v / 1000).toFixed(1) + " s", inp: (v) => Math.round(v) + " ms", cls: (v) => Number(v).toFixed(2), score: (v) => String(v) };
const val = (k, v) => (v == null ? "—" : `<span class="seo-h-${rate(k, v)}">${fmtM[k](v)}</span>`);

// What to show for a page: real-visitor data for the page if Google has it, otherwise its lab test
function metricsOf(sp) {
  if (!sp) return null;
  const f = sp.field && sp.field.src === "page" ? sp.field : null;
  return {
    score: sp.score ?? null,
    lcp: f?.lcp?.v ?? sp.lab?.lcp ?? null,
    inp: f?.inp?.v ?? null,
    cls: f?.cls?.v ?? sp.lab?.cls ?? null,
    from: f ? "Real visitors" : "Google's test",
    pass: f ? ["lcp", "inp", "cls"].every((k) => !f[k] || f[k].c === "FAST") : null,
  };
}

/* ---------- Google indexing (Seo5.gs → seo_index/main) ---------- */

const STATE = {
  BLOCKED_BY_META_TAG: "a noindex tag", BLOCKED_BY_HTTP_HEADER: "a noindex header", BLOCKED_BY_ROBOTS_TXT: "robots.txt",
  NOT_FOUND: "Not found (404)", SOFT_404: "Looks like an empty or error page (soft 404)", ACCESS_DENIED: "Access denied (401)",
  ACCESS_FORBIDDEN: "Forbidden (403)", SERVER_ERROR: "Server error (5xx)", REDIRECT_ERROR: "Redirect error",
  BLOCKED_ROBOTS_TXT: "Blocked by robots.txt", INVALID_URL: "Invalid address", BLOCKED_4XX: "Another 4xx error",
  INTERNAL_CRAWL_ERROR: "Google had an internal error",
};
const stateText = (s) => STATE[s] || String(s || "").toLowerCase().replace(/_/g, " ");
const normU = (u) => String(u || "").toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/#.*$/, "").replace(/\/+$/, "");
const shortU = (u) => String(u || "").replace(/^https?:\/\/[^/]+/i, "") || "/";
const daysSince = (iso) => { const t = Date.parse(iso || ""); return t ? Math.max(0, Math.floor((Date.now() - t) / 864e5)) : null; };
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

function googleIssues(r, inSitemap) {
  const out = [];
  const add = (sev, code, msg, detail, key) => out.push({ group: "index", sev, code, msg, detail: detail || "", key: key || code });
  if (!r) return out;
  if (r.err) { add("low", "g_error", "Google's URL Inspection didn't answer", r.err); return out; }
  if (r.rb === "DISALLOWED") add("high", "g_robots", "Google is blocked by robots.txt");
  if (/^BLOCKED/.test(r.is || "")) add("high", "g_blocked", "Google is told not to index it", "Set by " + stateText(r.is));
  if (r.pf && !/^(SUCCESSFUL|PAGE_FETCH_STATE_UNSPECIFIED)$/.test(r.pf)) add("high", "g_fetch", "Google couldn't load it last time", stateText(r.pf));
  if (r.v !== "PASS") add("high", "g_not_indexed", "Not in Google", r.cs || "Unknown to Google");
  else if (r.gc && r.uc && normU(r.gc) !== normU(r.uc)) add("medium", "g_canonical", "Google chose a different main version", "Google uses " + r.gc);
  const d = daysSince(r.lc);
  if (d != null && d > 60) add("low", "g_stale", `Google last visited ${d} days ago`);
  if (inSitemap === false) add("low", "g_sitemap_missing", "Not in the sitemap");
  for (const x of r.rr || []) if (x.e) add("medium", "g_rich", `Structured data error: ${x.t}`, x.m, "g_rich:" + x.t);
  return out;
}

function attachIndex(out) {
  const X = out.index?.data;
  if (!X) return;
  const missing = new Set(X.keyNotInSitemap || []);
  for (const p of out.pages) {
    p.google = X.key?.[p.path] || null;
    const dr = X.dropped?.[p.path];   // in Google at the last check, not now (Seo5.gs)
    p.issues = (p.issues || []).concat(googleIssues(p.google, X.sitemapUrls ? !missing.has(p.path) : null)
      .map((i) => (dr && i.code === "g_not_indexed" ? { ...i, since: dr.day, msg: "Dropped out of Google" } : i)));
  }
  const site = [];
  const add = (sev, code, msg, detail, key) => site.push({ group: "index", sev, code, msg, detail: detail || "", key: key || code });
  if (!X.sitemaps?.length) {
    add("medium", "sm_none", X.sitemapUrls ? "Sitemap not submitted to Search Console" : "No sitemap found",
      X.sitemapUrls ? `One was ${X.sitemapSource || "found"} with ${X.sitemapUrls} pages, but Search Console doesn't have it.` : "None in Search Console, robots.txt or the usual addresses.");
  }
  for (const s of X.sitemaps || []) {
    if (s.errors) add("high", "sm_errors", `Sitemap has ${plural(s.errors, "error")}`, s.path, "sm_errors:" + s.path);
    if (s.warnings) add("low", "sm_errors", `Sitemap has ${plural(s.warnings, "warning")}`, s.path, "sm_warn:" + s.path);
    const d = daysSince(s.downloaded);
    if (d != null && d > 14) add("low", "sm_stale", `Google last read the sitemap ${d} days ago`, s.path, "sm_stale:" + s.path);
  }
  const outOf = Object.entries(X.others || {}).filter(([, r]) => r && !r.err && r.v && r.v !== "PASS");
  if (outOf.length) {
    add("medium", "sm_pages_out", `${plural(outOf.length, "sitemap page")} ${outOf.length === 1 ? "isn't" : "aren't"} in Google`,
      outOf.slice(0, 8).map(([p, r]) => `${p} (${r.cs || "unknown"})`).join(" · ") + (outOf.length > 8 ? ` and ${outOf.length - 8} more` : ""));
  }
  if (X.notInSitemap?.length) {
    add("low", "sm_clicks_missing", `${plural(X.notInSitemap.length, "page")} with clicks ${X.notInSitemap.length === 1 ? "isn't" : "aren't"} in the sitemap`,
      X.notInSitemap.slice(0, 8).map(([p]) => p).join(", "));
  }
  out.site = { path: "Whole site", url: "https://search.google.com/search-console", issues: site };
}

/* ---------- data ---------- */

export async function loadHealth() {
  injectCss();
  const out = { state: null, pages: [], rawPages: [], status: {}, skip: [], scores: {} };
  const s = await getDoc(doc(db, "seo_state", "health"));
  if (!s.exists()) return out;
  out.state = s.data();
  const jobs = [
    getDocs(collection(db, "seo_issues"))   // what staff have ignored or fixed
      .then((snap) => snap.docs.forEach((d) => { out.status[d.id] = d.data(); }))
      .catch((e) => console.warn("Ignored and fixed problems not read:", e)),
    getDocs(query(collection(db, "seo_scores"), orderBy("day", "desc"), limit(90)))   // one score a day, shared by everyone
      .then((snap) => snap.docs.forEach((d) => { out.scores[d.id] = Number(d.data().score); }))
      .catch((e) => console.warn("Score history not read:", e)),
    loadConflicts().then((x) => { out.conflicts = x; })   // Site health → Conflicts (SeoConflicts.gs)
      .catch((e) => console.warn("SEO conflicts not read:", e)),
    getDoc(doc(db, "seo_settings", "healthskip")).then((x) => {   // Pages not to check
      let l = [];
      try { l = JSON.parse((x.exists() && x.data().json) || "[]"); } catch { l = []; }
      out.skip = Array.isArray(l) ? l.filter((v) => v && v.path) : [];
    }).catch((e) => console.warn("Pages not to check not read:", e)),
    getDoc(doc(db, "seo_state", "content")).then(async (x) => {   // Site health → Content (Seo9.gs)
      if (!x.exists()) return;
      const [dp, du, cs] = await Promise.all([getDoc(doc(db, "seo_content", "deep")), getDoc(doc(db, "seo_content", "dups")),
        getDoc(doc(db, "seo_content", "consist"))]);
      const j = (d, def) => { try { return d.exists() && d.data().json ? JSON.parse(d.data().json) : def; } catch { return def; } };
      out.contentRaw = { state: x.data(), deep: j(dp, {}), dups: j(du, []), consist: j(cs, []) };
    }).catch((e) => console.warn("SEO content checks not read:", e)),
    getDoc(doc(db, "seo_index", "main")).then((x) => {
      if (!x.exists()) return;
      const d = x.data();
      out.index = { state: d, raw: null, data: null };
      try { out.index.raw = d.json ? JSON.parse(d.json) : null; } catch { /* unreadable: shown as not checked */ }
    }).catch((e) => console.warn("SEO index not read:", e)),
  ];
  if (out.state.build) {
    jobs.push(getDocs(query(collection(db, "seo_health"), where("build", "==", out.state.build)))
      .then((snap) => { out.rawPages = snap.docs.map((d) => ({ id: d.id, ...d.data() })); }));
  }
  await Promise.all(jobs);
  return applySkip(out);
}

// Leaves out the pages not to check, then works out Google's issues and each issue's status.
// Runs again from the untouched data whenever the list changes, so nothing is lost.
function applySkip(out) {
  const sk = skipTest(out.skip);
  out.skipTest = sk;
  out.pages = out.rawPages.filter((p) => !sk(p.path)).map((p) => ({ ...p, issues: (p.issues || []).map((i) => ({ ...i })) }));
  if (out.index) {
    const R = out.index.raw;
    out.index.data = R ? { ...R,
      others: Object.fromEntries(Object.entries(R.others || {}).filter(([p]) => !sk(p))),
      notInSitemap: (R.notInSitemap || []).filter((x) => !sk(x[0])),
      keyNotInSitemap: (R.keyNotInSitemap || []).filter((p) => !sk(p)) } : null;
  }
  if (out.contentRaw) {
    const C = out.contentRaw;
    const vals = (x) => (Array.isArray(x) ? x : x && typeof x === "object" ? Object.values(x) : [x]);
    const touches = (x) => vals(x).some((v) => typeof v === "string" && v.startsWith("/") && sk(v));
    out.content = { ...C,
      deep: Object.fromEntries(Object.entries(C.deep || {}).filter(([k]) => !sk(k))),
      dups: Array.isArray(C.dups) ? C.dups.filter((x) => !touches(x)) : C.dups,
      consist: Array.isArray(C.consist) ? C.consist.filter((x) => !touches(x)) : C.consist };
  }
  out.site = null;
  attachIndex(out);
  // Problems across the site from the nightly check (bookings and tracking)
  const sx = (Array.isArray(out.state.siteIssues) ? out.state.siteIssues : []).map((i) => ({ ...i }));
  if (sx.length) {
    out.site = out.site || { path: "Whole site", url: "", issues: [] };
    out.site.issues = out.site.issues.concat(sx);
  }
  // Since the last check: which problems are new, and which cleared
  const b = String(out.state.build || "");
  out.buildDay = b.length >= 8 ? `${b.slice(0, 4)}-${b.slice(4, 6)}-${b.slice(6, 8)}` : "";
  out.goneList = out.pages.flatMap((p) => (p.goneDay && p.goneDay === out.buildDay ? (p.gone || []).map((g) => ({ ...g, path: p.path })) : []))
    .concat(out.state.siteGoneDay && out.state.siteGoneDay === out.buildDay ? (out.state.siteGone || []).map((g) => ({ ...g, path: "Whole site" })) : []);
  const checkedAt = tsDate(out.state.at);
  for (const p of out.pages.concat(out.site ? [out.site] : [])) {
    for (const i of p.issues || []) {
      i.path = p.path;
      i.url = p.url;
      i.id = issueId(p.path, i.key);
      i.st = out.status[i.id] || null;
      // Fixed since the last check: waiting to drop off. Fixed before it and still found: the fix didn't take, so it's open again.
      const readAt = tsDate(p.checkedAt) || checkedAt;
      const fixedSince = i.st?.status === "fixed" && (!readAt || (tsDate(i.st.at) || 0) > readAt);
      i.status = i.st?.status === "ignored" ? "ignored" : fixedSince ? "fixed" : "open";
      i.isNew = !!i.since && i.since === out.buildDay && i.group !== "speed";
    }
  }
  return out;
}

async function setStatus(c, i, status, note) {
  const d = {
    key: i.key, label: (i.msg + (i.detail ? " · " + i.detail : "")).slice(0, 300), path: i.path,
    status, note: String(note || "").slice(0, 1000), by: uid(), byName: myName(c), at: serverTimestamp(),
  };
  await setDoc(doc(db, "seo_issues", i.id), d);
  i.st = { ...d, at: new Date() };
  i.status = status === "ignored" ? "ignored" : "open";
  c.work.health.status[i.id] = i.st;
}

/* ---------- the page panel (seo-work.js → pagePanelExtras) ---------- */

const PANELS = new Map();   // path → { H, p, err, msg }
let REDRAW = null;          // redraws Site health when it's open behind the panel

export function healthPanelHtml(H, p) {
  if (!H || !H.state) return "";
  PANELS.set(p.path, { H, p, err: "", msg: "" });
  return `<div data-hp-box="${esc(p.path)}">${panelInner(H, p)}</div>`;
}

function panelInner(H, p) {
  if (H.skipTest && H.skipTest(p.path)) {
    return `<p class="seo-note" style="margin-top:14px">🚫 Site health doesn't check this page: it's on the Pages not to check list (SEO → Site health).</p>`;
  }
  const k = H.pages.find((x) => x.path === p.path);
  if (!k) return `<p class="seo-note" style="margin-top:14px">Site health checks priority pages only. Star this page (☆, admins) to check its speed, titles, links and wording every night.</p>`;
  const P = PANELS.get(p.path) || {}, busy = CHECKING.has(p.path);
  const m = metricsOf(k.speed), g = k.google;
  const by = (s) => (k.issues || []).filter((i) => i.status === s).sort((a, b) => SEV[a.sev].rank - SEV[b.sev].rank);
  const open = by("open"), fixed = by("fixed"), ignored = by("ignored");
  const cleared = k.goneDay && k.goneDay === H.buildDay ? (k.gone || []).length : 0;
  const gLine = g && !g.err ? `<p class="seo-note">In Google: ${g.v === "PASS" ? '<span class="seo-h-good">yes</span>' : '<span class="seo-h-poor">no</span>'}${g.cs ? " · " + esc(g.cs) : ""}${g.lc ? " · Google last visited " + daysSince(g.lc) + " days ago" : ""}${g.link ? ` · <a class="seo-w-link" href="${esc(g.link)}" target="_blank" rel="noopener">Inspect ↗</a>` : ""}</p>` : "";
  const row = (pill, i) => `<li>${pill} ${esc(i.msg)}</li>`;
  const list = open.map((i) => row(`<span class="seo-w-pill is-${SEV[i.sev].tone}">${SEV[i.sev].label}</span>`, i))
    .concat(fixed.map((i) => row(`<span class="seo-sh-donepill">✓ Fixed</span>`, i))).join("");
  const notes = [k.checkedAt ? "Checked " + esc(when(k.checkedAt)) : "", cleared ? `✓ ${cleared} cleared today` : "",
    ignored.length ? `${ignored.length} ignored` : "", P.msg ? esc(P.msg) : ""].filter(Boolean).join(" · ");
  return `<div class="seo-row" style="margin:14px 0 4px"><h3 style="margin:0">Site health</h3><span class="seo-sp"></span>
      <button class="seo-btn" type="button" data-hp-now="${esc(p.path)}"${busy ? " disabled" : ""}>${busy ? "Checking…" : "↻ Check now"}</button></div>
    <p class="seo-note">${notes}</p>
    ${P.err ? `<p class="seo-note seo-h-poor">${esc(P.err)}</p>` : ""}${gLine}
    ${m ? `<p class="seo-note">Mobile score ${val("score", m.score)} · LCP ${val("lcp", m.lcp)} · INP ${val("inp", m.inp)} · CLS ${val("cls", m.cls)} · ${esc(m.from)}</p>`
      : `<p class="seo-note">Speed not checked yet.</p>`}
    ${list ? `<ul class="seo-h-plist">${list}</ul>` : `<p class="seo-note">No open issues.</p>`}
    <p><a class="seo-w-link" href="#/seo/health">Open Site health</a></p>`;
}

// Check now in the page panel
document.addEventListener("click", async (e) => {
  const b = e.target.closest && e.target.closest("[data-hp-now]");
  const path = b && b.dataset.hpNow, P = path && PANELS.get(path);
  if (!P) return;
  e.stopPropagation();
  if (CHECKING.has(path)) return;
  const show = () => document.querySelectorAll("[data-hp-box]").forEach((x) => {
    if (x.dataset.hpBox === path) x.innerHTML = panelInner(P.H, P.p);
  });
  CHECKING.add(path);
  P.err = ""; P.msg = "";
  show();
  try {
    const r = await checkPageNow({ work: { health: P.H } }, path);
    const n = Object.values(r.tasks || {}).flatMap((t) => Object.values(t.steps || {}))
      .filter((s) => s.status === "confirmed" || s.status === "done").length;
    P.msg = n ? `${plural(n, "task step")} finished ✓` : "";
  } catch (err) { P.err = fixErr(err); }
  finally {
    CHECKING.delete(path);
    show();
    if (REDRAW) REDRAW();
  }
}, true);

/* ---------- the tab ---------- */

export function viewHealth(wrap, c, ui) {
  const H = c.work.health;
  if (!H || !H.state) {
    const err = c.work.errors?.health;
    wrap.innerHTML = `<div class="seo-empty">${err ? esc(errText(err))
      : "No site health data yet. In Apps Script, run <code>runSeoHealth()</code> once (it takes a few minutes), then <code>installSeoHealthTrigger()</code>."}</div>`;
    return;
  }
  if (!ui.hview) Object.assign(ui, { hview: "issues", hsev: "all", hgroup: "all", hstatus: "open" });
  if (ui.hcode === undefined) Object.assign(ui, { hcode: "", hone: false, hfix: false });   // one problem only, one-click only, Fixed today open
  
  if (ui.hkpi === undefined) Object.assign(ui, { hkpi: "", hkx: "", hpage: "" });   // the number card that's open, its open row, Issues for one page
  if (ui.hskips === undefined) Object.assign(ui, { hskips: false, hskipAdd: "" });   // the Pages not to check card, and the page filled in
  if (ui.hnew === undefined) Object.assign(ui, { hnew: false, hgone: false });       // only new problems, the cleared list open
  fxCss();   // the Accept / overlay styles, also when Issues is opened first
  if (ui.hgo === undefined) Object.assign(ui, { hgo: "", hmore: false });   // the problem that's open in To fix, and the extra filters
  const canWork = c.can("seo.work");
  const isPri = priOf(c);
  // Page owners (Settings → ★ Priority pages)
  const owners = new Map((Array.isArray(c.work?.settings?.priorityInfo) ? c.work.settings.priorityInfo : [])
    .filter((x) => x && x.path && x.owner).map((x) => [normP(x.path), { id: x.owner, name: x.ownerName || "Someone" }]));
  const ownerFor = (path) => (path === "Whole site" ? null : owners.get(normP(path)) || null);
  const ownTag = (path) => {
    const o = ownerFor(path);
    return !o ? "" : o.id === uid() ? `<span class="seo-w-pill is-blue">Your page</span>` : `<span class="seo-w-pill">${esc(o.name)}'s page</span>`;
  };
  const canSkip = c.can("seo.manage");
  const nowBtn = (path) => (path && path !== "Whole site" && (canWork || c.can("seo.fix") || c.can("seo.pages"))
    ? `<button class="seo-btn" type="button" data-h-now="${esc(path)}"${CHECKING.has(path) ? " disabled" : ""}>${
      CHECKING.has(path) ? "Checking…" : "↻ Check now"}</button>` : "");
  async function checkNow(path, quiet) {
    if (CHECKING.has(path)) return;
    CHECKING.add(path);
    draw();
    try {
      const r = await checkPageNow(c, path);
      const n = Object.values(r.tasks || {}).flatMap((t) => Object.values(t.steps || {}))
        .filter((s) => s.status === "confirmed" || s.status === "done").length;
      if (n) toast(`Checked. ${plural(n, "task step")} finished too ✓`);
      else if (!quiet) toast("Checked just now");
    } catch (err) { if (!quiet) toast(fixErr(err), true); }
    finally {
      CHECKING.delete(path);
      const a = document.activeElement;   // don't redraw over something being typed
      if (wrap.isConnected && !(a && wrap.contains(a) && a.matches("input:not([type=checkbox]),textarea"))) draw();
    }
  }
  const skipBtn = (path) => (canSkip && path && path !== "Whole site"
    ? `<button class="seo-btn seo-sk-btn" type="button" data-h-skip="${esc(path)}" title="For private, members-only, thank-you or test pages: Site health stops checking it">🚫 Don't check</button>` : "");
  // What's at stake on a page: its clicks (last 28 days) and website enquiries (last 12 months, once they've loaded)
  const LM = leadsByPage(peekLeads());
  const clicksBy = new Map();
  (c.data?.pages || []).forEach((p) => { const k = skipKey(p.path); clicksBy.set(k, (clicksBy.get(k) || 0) + (p.m28?.clicks || 0)); });
  const siteClicks = [...clicksBy.values()].reduce((a, n) => a + n, 0);
  const siteEnq = LM ? [...LM.values()].reduce((a, v) => a + (v.enq || 0), 0) : 0;
  const stakeOf = (path) => {
    if (path === "Whole site") return { clicks: siteClicks, enq: siteEnq };
    const k = skipKey(path), l = LM ? LM.get(k) : null;
    return { clicks: clicksBy.get(k) || 0, enq: l ? l.enq || 0 : 0 };
  };
  const stakeW = (s) => Math.log2(2 + s.clicks + s.enq * 20);
  const SEVW = { high: 10, medium: 3, low: 1 };
  const scoreI = (i) => SEVW[i.sev] * stakeW(stakeOf(i.path));
  const stakeTxt = (s) => [s.clicks ? `${c.h.fmtInt(s.clicks)} click${s.clicks === 1 ? "" : "s"} a month` : "",
    s.enq ? `${s.enq} enquir${s.enq === 1 ? "y" : "ies"} in 12 months` : ""].filter(Boolean).join(" · ");
  let byId = new Map();
  // A page's engagement from SEO's data (any version of its address)
  const engOf = (path) => {
    const k = normP(path);
    const p = (c.data?.pages || []).find((x) => x.eng && normP(x.path) === k);
    return p ? p.eng : null;
  };
  const highBounce = (e) => !!e && e.c[0] >= 20 && bRate(e.c) > 0.65;

  /* --- Click a number: what's behind it --- */

  // What to try on a page that loses visitors (also used by the Engagement view)
  const tipsOf = (hp, e) => {
    if (!highBounce(e)) return "";
    const out = [];
    const mob = e.m[0] >= 10 ? bRate(e.m) : null, desk = e.d[0] >= 10 ? bRate(e.d) : null;
    const m = metricsOf(hp.speed);
    if (mob != null && desk != null && mob - desk >= 0.1) out.push("Check it on a phone: the top should load fast, with the Book button showing straight away.");
    if (m && m.score != null && m.score < 50) out.push(`It's slow on phones (score ${m.score}): compress the top image.`);
    if (e.c[2] / e.c[0] < 20) out.push("People leave within seconds: make the first screen answer what they searched for.");
    if (hp.words && hp.words < 400) out.push(`Only about ${hp.words} words: add what people want to know (cost, downtime, results).`);
    if (!out.length) out.push("Add a short answer near the top, and links to related treatments, so people read on.");
    return out.slice(0, 2).join(" ");
  };
  const VNAME = { lcp: "Loading (LCP)", inp: "Responding (INP)", cls: "Shifting (CLS)" };
  const CODE_L = {
    fetch: "Page couldn't be read", blocked: "Website blocks the check", status: "Page returns an error", redirect: "Priority page redirects",
    noindex: "Hidden from Google (noindex)", no_canonical: "No canonical tag", canonical: "Canonical points elsewhere",
    no_title: "No title", title_long: "Title too long", title_short: "Title too short", dup_title: "Same title as another page",
    no_desc: "No meta description", desc_long: "Meta description too long", desc_short: "Meta description too short", dup_desc: "Same description as another page",
    no_h1: "No main heading (H1)", many_h1: "More than one main heading", alt: "Images without alt text",
    broken_link: "Broken links", redirect_links: "Links that redirect", wording: "Advertising wording",
    cwv_lcp: "Slow to load (LCP)", cwv_inp: "Slow to respond (INP)", cwv_cls: "Page shifts while loading (CLS)", score: "Low mobile score",
    g_not_indexed: "Not in Google", g_blocked: "Google told not to index it", g_robots: "Blocked by robots.txt", g_fetch: "Google couldn't load it",
    g_canonical: "Google chose a different main version", g_stale: "Google hasn't visited lately", g_sitemap_missing: "Not in the sitemap",
    g_rich: "Structured data errors", g_error: "URL Inspection didn't answer",
    sm_none: "No sitemap in Search Console", sm_errors: "Sitemap errors", sm_stale: "Sitemap not read lately",
    sm_pages_out: "Sitemap pages not in Google", sm_clicks_missing: "Pages with clicks missing from the sitemap",
    no_tag: "Google Analytics missing", other_tag: "A different Analytics ID", no_tag_site: "No Analytics tag found",
    no_cta: "No way to book", no_cta_body: "Book button only in the menu", cta_low: "Book button far down the page",
    booking_down: "Booking link doesn't open",
  };
  const fixable = (code) => (META[code] ? c.can("seo.pages")
    : ["redirect_links", "broken_link", "many_h1", "alt"].includes(code) && c.can("seo.fix"));

  // Score, "Do these first", and fixes from today
  const avgScore = () => {
    const s = H.pages.map((p) => metricsOf(p.speed)?.score).filter((v) => v != null);
    return s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length) : null;
  };
  function scoreOf(all) {
    const open = all.filter((i) => i.status === "open");
    const pen = open.reduce((a, i) => a + (i.sev === "high" ? 6 : i.sev === "medium" ? 2 : 0.5), 0);
    const issues = Math.max(0, 100 - (pen / Math.max(1, H.pages.length)) * 10);
    const speed = avgScore();
    const gk = H.pages.filter((p) => p.google && !p.google.err);
    const google = gk.length ? (gk.filter((p) => p.google.v === "PASS").length / gk.length) * 100 : null;
    let w = 0.6, s = 0.6 * issues;
    if (speed != null) { w += 0.25; s += 0.25 * speed; }
    if (google != null) { w += 0.15; s += 0.15 * google; }
    return Math.round(s / w);
  }
  const perthDay = (d) => d.toLocaleDateString("en-CA", { timeZone: "Australia/Perth" });
  const pastDays = () => Object.keys(H.scores || {}).filter((k) => k < perthDay(new Date())).sort();
  function trendOf(score) {
    const days = pastDays(), week = perthDay(new Date(Date.now() - 7 * 864e5));
    const past = days.filter((k) => k <= week).pop() || days[0];
    if (!past) return "High issues and phone speed count most";
    const d = score - H.scores[past];
    const since = "since " + new Date(past + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
    return d > 0 ? `Up ${d} ${since}` : d < 0 ? `Down ${-d} ${since}` : `No change ${since}`;
  }
  function scoreLine(score) {
    const v = pastDays().map((k) => H.scores[k]).concat([score]);
    return v.length > 2 ? `<div style="margin-top:6px">${c.h.sparkline(v, 120, 24)}</div>` : "";
  }
  // Saved once a day, after that morning's check
  function saveScore(score) {
    const day = perthDay(new Date());
    if (!H.pages.length || H.state.ok === false || H.buildDay !== day || (H.scores || {})[day] != null) return;
    H.scores = { ...(H.scores || {}), [day]: score };
    setDoc(doc(db, "seo_scores", day), { day, score, by: uid(), byName: myName(c), at: serverTimestamp() })
      .catch((e) => console.warn("Score not saved (someone may have saved it first):", e));
  }
  function todoOf(all, max = 3) {
    const by = new Map();
    all.filter((i) => i.status === "open").forEach((i) => {
      const g = by.get(i.code) || { code: i.code, sev: i.sev, pages: new Set(), n: 0, site: true };
      g.n++; g.pages.add(i.path);
      if (i.path !== "Whole site") g.site = false;
      if (SEV[i.sev].rank < SEV[g.sev].rank) g.sev = i.sev;
      by.set(i.code, g);
    });
    // How serious, how many pages, and how much those pages bring in (clicks and enquiries)
    return [...by.values()].map((g) => {
      const s = [...g.pages].reduce((a, p) => { const v = stakeOf(p); return { clicks: a.clicks + v.clicks, enq: a.enq + v.enq }; }, { clicks: 0, enq: 0 });
      return { ...g, stake: s, w: SEVW[g.sev] * Math.sqrt(g.site ? g.n : g.pages.size) * stakeW(s) * (fixable(g.code) ? 1.3 : 1) };
    }).sort((a, b) => b.w - a.w).slice(0, max);
  }
  function fixedToday(all) {
    const day = (d) => (d && !isNaN(d) ? d.toLocaleDateString("en-AU", { timeZone: "Australia/Perth" }) : "");
    const today = day(new Date());
    const ids = new Set(all.map((i) => i.id));
    const GRP = { meta: "content", links: "links", wording: "wording", alt: "images" };
    // Fixed today but already cleared by a check since: rebuilt from the saved record so it can still be reviewed or undone
    const gone = Object.entries(H.status || {})
      .filter(([id, st]) => !ids.has(id) && st && st.status === "fixed" && st.kind === "hx" && day(tsDate(st.at)) === today)
      .map(([id, st]) => ({ id, key: st.key, path: st.path || "", url: "", msg: String(st.label || "Fixed").split(" · ")[0], detail: "",
        sev: "low", group: GRP[st.fix] || "content", code: "", st, status: "fixed", gone: true }));
    return all.filter((i) => i.status === "fixed").concat(gone)
      .sort((a, b) => (tsDate(b.st?.at) || 0) - (tsDate(a.st?.at) || 0));
  }
  const fieldOf = (sp) => (sp && sp.field && sp.field.src === "page" ? sp.field : null);
  const openOf = (all, path) => all.filter((i) => i.status === "open" && i.path === path);
  const pageLink = (path) => {
    if (path === "Whole site") return "<b>Whole site</b>";
    const pg = c.byPath.get(path);
    return starMark(isPri(path)) + (pg ? `<button class="seo-w-link" type="button" data-open="${pg.id}">${esc(path)}</button>` : esc(path));
  };
  const openBtn = (path) => { const pg = c.byPath.get(path); return pg ? `<button class="seo-btn" type="button" data-open="${pg.id}">Open page details</button>` : ""; };
  const goBtn = (label, o) => `<button class="seo-btn" type="button" data-hk-go="${esc(JSON.stringify(o))}">${esc(label)} →</button>`;
  const psBtn = (url) => (url ? `<a class="seo-btn" href="https://pagespeed.web.dev/report?url=${encodeURIComponent(url)}&form_factor=mobile" target="_blank" rel="noopener">Test it on PageSpeed ↗</a>` : "");
  const hkActs = (btns) => `<div class="seo-hk-acts">${btns.filter(Boolean).join("")}</div>`;
  const hkStats = (pairs) => `<div class="seo-hk-stats">${pairs.filter(Boolean).map(([l, v]) => `<div><small>${l}</small>${v}</div>`).join("")}</div>`;
  const hkTable = (head, rows) => `<div class="seo-table-wrap" style="max-height:none"><table class="seo-table seo-hk-t"><thead><tr>${
    head.map((x) => `<th>${x}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  const hkRow = (k, cells, detail) => {
    const on = ui.hkx === k;
    return `<tr class="seo-hk-r${on ? " is-open" : ""}" data-hk-x="${esc(k)}" tabindex="0" aria-expanded="${on}">${
      cells.map((x, n) => `<td>${n === 0 ? `<i class="seo-hk-car">${on ? "▾" : "▸"}</i>` : ""}${x}</td>`).join("")}</tr>${
      on ? `<tr class="seo-hk-xr"><td colspan="${cells.length}">${detail()}</td></tr>` : ""}`;
  };
  const split = (parts) => {
    const shown = parts.filter((p) => p.n);
    if (!shown.length) return "";
    return `<div class="seo-hk-split" role="img" aria-label="${esc(shown.map((p) => `${p.label}: ${p.n}`).join(", "))}">${
      shown.map((p) => `<i class="is-${p.tone}" style="flex:${p.n}" title="${esc(p.label)}: ${p.n}"></i>`).join("")}</div>
      <div class="seo-hk-legend">${shown.map((p) => `<span><i class="is-${p.tone}"></i>${esc(p.label)} <b>${p.n}</b></span>`).join("")}</div>`;
  };
  const bars = (items) => {
    if (!items.length) return "";
    const max = Math.max(1, ...items.map((x) => x.n));
    return `<div class="seo-hk-bars">${items.map((x) => `<div class="seo-hk-bar"><span>${esc(x.label)}</span><b><i style="width:${
      Math.round((x.n / max) * 100)}%"></i></b><em>${x.n}</em></div>`).join("")}</div>`;
  };
  const sevPills = (list) => {
    const parts = ["high", "medium", "low"].map((s) => [s, list.filter((i) => i.sev === s).length]).filter((x) => x[1]);
    return parts.length ? parts.map(([s, n]) => `<span class="seo-w-pill is-${SEV[s].tone}" title="${SEV[s].label}">${n} ${SEV[s].label.toLowerCase()}</span>`).join(" ")
      : `<span class="seo-h-good">✓ None</span>`;
  };
  const issueList = (list, max = 8) => (list.length
    ? `<ul class="seo-hk-il">${list.slice().sort((a, b) => SEV[a.sev].rank - SEV[b.sev].rank).slice(0, max).map((i) =>
      `<li><span class="seo-w-pill is-${SEV[i.sev].tone}">${SEV[i.sev].label}</span> ${esc(i.msg)}${
        i.detail ? ` <span class="seo-note">· ${esc(String(i.detail).slice(0, 120))}</span>` : ""}${
        fixable(i.code) ? ` <span class="seo-hk-one" title="Fix it in one click on the Issues tab">✨ one click</span>` : ""}</li>`).join("")}</ul>${
      list.length > max ? `<p class="seo-note">and ${list.length - max} more</p>` : ""}`
    : `<p class="seo-h-good" style="margin:4px 0">No open issues. 👍</p>`);
  const helpBox = (code) => (HELP[code] ? `<div class="seo-hk-help"><b>How to fix</b><p>${esc(HELP[code])}</p></div>` : "");
  const gCell = (g) => (!g ? `<span class="seo-note">—</span>` : g.err ? `<span class="seo-note">Not answered</span>`
    : g.v === "PASS" ? `<span class="seo-h-good">✓ Yes</span>` : `<span class="seo-h-poor">✗ No</span>`);
  const hkCard = (key, o) => `<div class="seo-card seo-hk">
    <div class="seo-hk-head"><div><h3>${o.title}</h3>${o.sub ? `<div class="seo-note">${o.sub}</div>` : ""}</div><span class="seo-sp"></span>
      <button class="seo-btn" type="button" data-h-kpi="${key}">✕ Close</button></div>
    ${o.sum ? `<p class="seo-hk-sum">${o.sum}</p>` : ""}${o.viz || ""}${o.body || ""}
    ${o.note ? `<p class="seo-note" style="margin:8px 0 0">${o.note}</p>` : ""}
    ${o.tip ? `<div class="seo-hk-tip">💡 ${o.tip}</div>` : ""}
    ${o.body && o.body.indexOf("data-hk-x") !== -1 ? `<p class="seo-note" style="margin:8px 0 0">Click a row to see more.</p>` : ""}
  </div>`;

  function pagesCard(all) {
    const rows = H.pages.map((p) => {
      const iss = openOf(all, p.path), m = metricsOf(p.speed), g = p.google, e = engOf(p.path);
      const out = !!(g && !g.err && g.v !== "PASS");
      const bad = iss.reduce((a, i) => a + (i.sev === "high" ? 100 : i.sev === "medium" ? 10 : 1), 0) + (out ? 100 : 0) + (m?.score != null && m.score < 50 ? 30 : 0);
      return { p, iss, m, g, e, bad };
    }).sort((a, b) => b.bad - a.bad || a.p.path.localeCompare(b.p.path));
    const clean = rows.filter((x) => !x.iss.length).length;
    const hi = rows.filter((x) => x.iss.some((i) => i.sev === "high")).length;
    const worst = rows.find((x) => x.bad > 0);
    const sum = `${plural(rows.length, "priority page")} checked${H.state.at ? ` (${esc(when(H.state.at))})` : ""}. ${
      clean ? `<b>${clean}</b> ${clean === 1 ? "has" : "have"} no open issues` : "Every page has something to fix"}${
      hi ? `, <b class="seo-h-poor">${hi}</b> ${hi === 1 ? "has" : "have"} a high issue` : ""}.${worst ? ` Start with ${pageLink(worst.p.path)}.` : ""}`;
    const body = hkTable(["Page", "Open issues", "Mobile score", "In Google", "Bounce"], rows.map(({ p, iss, m, g, e }) => hkRow("p:" + p.path, [
      pageLink(p.path), sevPills(iss), m ? val("score", m.score) : `<span class="seo-note">—</span>`, gCell(g),
      e && e.c[0] ? chipB(bRate(e.c), e.c[0]) : `<span class="seo-note">—</span>`,
    ], () => issueList(iss) + hkActs([openBtn(p.path), iss.length ? goBtn("See its issues", { view: "issues", page: p.path }) : "", advBtn(p.path, "page", true), skipBtn(p.path)]))));
    return hkCard("pages", { title: "Priority pages: how each one is doing", sub: "Most to fix first", sum,
      viz: split([{ n: clean, tone: "green", label: "No open issues" }, { n: rows.length - clean - hi, tone: "amber", label: "Medium or low only" },
        { n: hi, tone: "red", label: "Has a high issue" }]),
      body, tip: "Site health checks priority pages every night. A fixed issue drops off at the next check (about 8am)." });
  }

  function sevCard(all, sev) {
    const every = sev === "all";
    const S = every ? { label: "Open" } : SEV[sev];
    const list = all.filter((i) => i.status === "open" && (every || i.sev === sev));
    const by = new Map();
    list.forEach((i) => {
      const g = by.get(i.code) || { code: i.code, group: i.group, sev: i.sev, label: CODE_L[i.code] || i.msg, items: [] };
      g.items.push(i);
      if (SEV[i.sev].rank < SEV[g.sev].rank) g.sev = i.sev;
      by.set(i.code, g);
    });
    const groups = [...by.values()].map((g) => ({ ...g, pages: new Set(g.items.map((i) => i.path)).size }))
      .sort((a, b) => (every ? SEV[a.sev].rank - SEV[b.sev].rank : 0) || b.items.length - a.items.length || a.label.localeCompare(b.label));
    const pages = new Set(list.map((i) => i.path)).size;
    const quick = list.filter((i) => fixable(i.code) && i.path !== "Whole site").length;
    const types = {};
    list.forEach((i) => { types[i.group] = (types[i.group] || 0) + 1; });
    const sum = list.length
      ? `<b>${list.length}</b> open ${every ? "" : S.label.toLowerCase() + " "}issue${list.length === 1 ? "" : "s"} on ${plural(pages, "page")}. ${every ? "Start with" : "Most common"}: <b>${esc(groups[0].label)}</b> (${groups[0].items.length}).${
        quick ? ` <span class="seo-hk-one">✨ ${quick} can be fixed in one click</span>` : ""}`
      : `No open ${every ? "" : S.label.toLowerCase() + " "}issues. 👍`;
    const body = groups.length ? hkTable(["Problem", "Type", "Pages", "Fix"], groups.map((g) => hkRow("c:" + g.code, [
      `${every ? `<span class="seo-w-pill is-${SEV[g.sev].tone}">${SEV[g.sev].label}</span> ` : ""}<b>${esc(g.label)}</b>`,
      `<span class="seo-note">${esc(GROUPS[g.group] || g.group)}</span>`, String(g.pages),
      fixable(g.code) ? `<span class="seo-hk-one">✨ One click</span>` : HELP[g.code] ? `<span class="seo-note">How-to</span>` : "—",
    ], () => `<ul class="seo-hk-il">${g.items.slice(0, 12).map((i) => `<li>${pageLink(i.path)}${
      i.detail ? ` <span class="seo-note">· ${esc(String(i.detail).slice(0, 140))}</span>` : ""}</li>`).join("")}</ul>${
      g.items.length > 12 ? `<p class="seo-note">and ${g.items.length - 12} more</p>` : ""}${helpBox(g.code)}${
      hkActs([goBtn(fixable(g.code) ? "Fix them in To fix" : "See them in To fix", { view: "issues", sev: every ? "all" : sev, code: g.code })])}`))) : "";
    return hkCard(sev, { title: every ? "Open issues: what they are" : `${S.label} issues: what they are`,
      sub: every ? "Every open issue on priority pages, worst first" : "Open issues on priority pages, grouped by problem", sum,
      viz: list.length ? bars(Object.entries(types).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ label: GROUPS[k] || k, n }))) : "",
      body, tip: every ? "Red ones first: they can stop a page showing in Google or put people off booking."
        : { high: "Fix these first: they can stop a page showing in Google or put people off booking.",
          medium: "Worth doing this week: they hold pages back in Google.",
          low: "Small wins. Do them when you're working on the page anyway." }[sev] });
  }


  function scoreCard() {
    const rows = H.pages.map((p) => ({ p, m: metricsOf(p.speed) })).sort((a, b) => (a.m?.score ?? 999) - (b.m?.score ?? 999));
    const sc = rows.filter((x) => x.m && x.m.score != null);
    const count = (f) => sc.filter((x) => f(x.m.score)).length;
    const good = count((s) => s >= 90), ni = count((s) => s >= 50 && s < 90), poor = count((s) => s < 50);
    const avg = sc.length ? Math.round(sc.reduce((a, x) => a + x.m.score, 0) / sc.length) : null;
    const worst = sc[0];
    const sum = avg == null ? "No pages have been speed-tested yet."
      : `Average <b>${val("score", avg)}</b> out of 100 on phones. ${good ? `${good} fast` : "None fast"}${ni ? `, ${ni} need work` : ""}${
        poor ? `, <b class="seo-h-poor">${poor} slow</b>` : ""}.${worst && worst.m.score < 90 ? ` Slowest: ${pageLink(worst.p.path)} (${worst.m.score}).` : ""}`;
    const body = hkTable(["Page", "Score", VNAME.lcp, VNAME.cls, VNAME.inp, "Trend", "Measured from"], rows.map(({ p, m }) => {
      const hist = (p.history || []).map((r) => r.s).filter((v) => v != null);
      if (!m) {
        return hkRow("s:" + p.path, [pageLink(p.path), `<span class="seo-note">${esc(p.speedError || "Not tested yet")}</span>`, "", "", "", "", ""],
          () => `<p class="seo-note">${esc(p.speedError || "Speed is tested three times a day. It shows here after the next test.")}</p>${hkActs([psBtn(p.url), openBtn(p.path)])}`);
      }
      return hkRow("s:" + p.path, [pageLink(p.path), val("score", m.score), val("lcp", m.lcp), val("cls", m.cls), val("inp", m.inp),
        hist.length > 1 ? c.h.sparkline(hist, 80, 20) : "", `<span class="seo-note">${esc(m.from)}</span>`], () => {
        const why = ["lcp", "inp", "cls"].filter((k) => m[k] != null && rate(k, m[k]) !== "good").map((k) =>
          `<li><b>${VNAME[k]}: ${fmtM[k](m[k])}</b> <span class="seo-note">(${rate(k, m[k]) === "poor" ? "slow" : "needs work"})</span><br>${esc(HELP["cwv_" + k])}</li>`);
        if (!why.length && m.score != null && m.score < 90) why.push(`<li>${esc(HELP.score)}</li>`);
        return hkStats([["Mobile score", val("score", m.score)], [VNAME.lcp, val("lcp", m.lcp)], [VNAME.inp, val("inp", m.inp)], [VNAME.cls, val("cls", m.cls)],
          ["Measured from", esc(m.from)], ["Tested", p.speedAt ? esc(when(p.speedAt)) : "—"],
          hist.length > 1 ? ["Lowest / highest kept", `${Math.min(...hist)} / ${Math.max(...hist)}`] : null])
          + (why.length ? `<div class="seo-hk-h">What's holding it back</div><ul class="seo-hk-why">${why.join("")}</ul>`
            : `<p class="seo-h-good" style="margin:4px 0">Fast on phones. Nothing to do here. 👍</p>`)
          + hkActs([psBtn(p.url), advBtn(p.path, "speed", why.length > 0), openBtn(p.path)]);
      });
    }));
    return hkCard("score", { title: "Mobile speed: page by page", sub: "Google PageSpeed Insights on a phone, slowest first", sum,
      viz: split([{ n: good, tone: "green", label: "Fast (90+)" }, { n: ni, tone: "amber", label: "Needs work (50–89)" },
        { n: poor, tone: "red", label: "Slow (under 50)" }, { n: rows.length - sc.length, tone: "grey", label: "Not tested" }]),
      body, note: `<button type="button" class="seo-sh-link" data-h-kpi="cwv">See real visitors (Core Web Vitals) →</button>`,
      tip: "Loading (LCP) matters most, to visitors and to Google. It's nearly always the big image at the top: compress it, and don't lazy-load it." }); 
    }

  function googleCard(all) {
    if (!H.index?.data) {
      return hkCard("google", { title: "Priority pages in Google", body: `<p class="seo-note">No indexing data yet. In Apps Script, run <code>runSeoIndex()</code> once.</p>` });
    }
    const X = H.index.data, missing = new Set(X.keyNotInSitemap || []);
    const day = (iso) => { const d = daysSince(iso); return d == null ? "—" : d === 0 ? "today" : d + " days ago"; };
    const rows = H.pages.map((p) => {
      const g = p.google, diff = !!(g && g.gc && g.uc && normU(g.gc) !== normU(g.uc));
      const rank = !g ? 4 : g.err ? 3 : g.v !== "PASS" ? 0 : diff ? 1 : (daysSince(g.lc) || 0) > 60 ? 2 : 2.5;
      return { p, g, diff, rank };
    }).sort((a, b) => a.rank - b.rank || a.p.path.localeCompare(b.p.path));
    const chk = rows.filter((x) => x.g && !x.g.err), yes = chk.filter((x) => x.g.v === "PASS"), no = chk.filter((x) => x.g.v !== "PASS");
    const other = yes.filter((x) => x.diff).length;
    const sum = chk.length
      ? `<b>${yes.length} of ${chk.length}</b> priority pages are in Google.${no.length ? ` Not in Google: ${no.slice(0, 3).map((x) => pageLink(x.p.path)).join(", ")}${
        no.length > 3 ? ` and ${no.length - 3} more` : ""}.` : " 👍"}${other ? ` ${plural(other, "page")} ${other === 1 ? "has" : "have"} a different main version in Google.` : ""}`
      : "Not checked yet.";
    const body = hkTable(["Page", "In Google", "Google says", "Google's last visit", "Main version", "In sitemap"], rows.map(({ p, g, diff }) => hkRow("g:" + p.path, [
      pageLink(p.path), gCell(g), `<span class="seo-note">${esc(g?.err ? g.err : g?.cs || "")}</span>`, g && !g.err ? day(g.lc) : "—",
      diff ? `<span class="seo-h-ni" title="${esc(g.gc)}">${esc(shortU(g.gc))}</span>` : g && !g.err ? `<span class="seo-note">Same</span>` : "—",
      X.sitemapUrls ? (missing.has(p.path) ? `<span class="seo-h-poor">No</span>` : `<span class="seo-h-good">Yes</span>`) : "—",
    ], () => {
      const idx = openOf(all, p.path).filter((i) => i.group === "index").sort((a, b) => SEV[a.sev].rank - SEV[b.sev].rank);
      return issueList(idx) + (idx[0] ? helpBox(idx[0].code) : "")
        + hkActs([g?.link ? `<a class="seo-btn" href="${esc(g.link)}" target="_blank" rel="noopener">Inspect in Search Console ↗</a>` : "",
          advBtn(p.path, "index", idx.length > 0), goBtn("Open In Google", { view: "index" })]);
    })));
    return hkCard("google", { title: "Priority pages in Google", sub: "Search Console's URL Inspection, checked each morning. Problems first.", sum,
      viz: split([{ n: yes.length, tone: "green", label: "In Google" }, { n: no.length, tone: "red", label: "Not in Google" },
        { n: rows.length - chk.length, tone: "grey", label: "Not checked" }]),
      body, note: goBtn("Sitemaps and other pages", { view: "index" }), tip: "After fixing a page, open Inspect and press Request indexing. Google usually visits within a few days." });
  }

  function cwvCard() {
    const rows = H.pages.map((p) => {
      const f = fieldOf(p.speed);
      return { p, f, fails: f ? ["lcp", "inp", "cls"].filter((k) => f[k] && f[k].c && f[k].c !== "FAST") : [] };
    });
    const withF = rows.filter((x) => x.f).sort((a, b) => b.fails.length - a.fails.length || a.p.path.localeCompare(b.p.path));
    const pass = withF.filter((x) => !x.fails.length).length, noData = rows.length - withF.length;
    const failN = { lcp: 0, inp: 0, cls: 0 };
    withF.forEach((x) => x.fails.forEach((k) => { failN[k]++; }));
    const top = Object.entries(failN).sort((a, b) => b[1] - a[1])[0];
    const cell = (f, k) => (f && f[k] ? `<span class="seo-h-${f[k].c === "FAST" ? "good" : f[k].c === "AVERAGE" ? "ni" : "poor"}">${fmtM[k](f[k].v)}</span>` : "—");
    const sum = withF.length
      ? `<b>${pass} of ${withF.length}</b> pages pass with real visitors.${top && top[1] ? ` Most common problem: <b>${VNAME[top[0]]}</b> on ${plural(top[1], "page")}.` : " 👍"}`
      : "None of the priority pages have enough visits from Chrome users yet for real-visitor data.";
    const body = withF.length ? hkTable(["Page", "Result", VNAME.lcp, VNAME.inp, VNAME.cls], withF.map(({ p, f, fails }) => hkRow("w:" + p.path, [
      pageLink(p.path), fails.length ? `<span class="seo-h-poor">✗ ${fails.length} failing</span>` : `<span class="seo-h-good">✓ Pass</span>`,
      cell(f, "lcp"), cell(f, "inp"), cell(f, "cls"),
    ], () => (fails.length
      ? `<ul class="seo-hk-why">${fails.map((k) => `<li><b>${VNAME[k]}: ${fmtM[k](f[k].v)}</b><br>${esc(HELP["cwv_" + k])}</li>`).join("")}</ul>`
      : `<p class="seo-h-good" style="margin:4px 0">All three are good for real visitors. 👍</p>`)
      + hkActs([psBtn(p.url), advBtn(p.path, "speed", fails.length > 0), openBtn(p.path)])))) : "";
    return hkCard("cwv", { title: "Core Web Vitals: real visitors", sub: "Chrome users over the last 28 days. Google uses these in ranking.", sum,
      viz: split([{ n: pass, tone: "green", label: "Pass" }, { n: withF.length - pass, tone: "red", label: "Fail" }, { n: noData, tone: "grey", label: "Not enough visits" }])
        + bars(["lcp", "inp", "cls"].filter((k) => failN[k]).map((k) => ({ label: VNAME[k], n: failN[k] }))),
      body, note: noData ? `${plural(noData, "page")} ${noData === 1 ? "doesn't" : "don't"} have enough real visits yet, so ${
        noData === 1 ? "it's" : "they're"} judged on Google's test instead (Avg mobile score).` : "",
      tip: "These are 28 days of real visits, so a fix takes up to four weeks to show fully here. Google's test (Avg mobile score) shows it the next day." });
  }

  function bounceCard() {
    const E = c.data?.eng;
    if (!E) return hkCard("bounce", { title: "Visitors who leave straight away", body: `<p class="seo-note">No engagement data yet.</p>` });
    const rows = H.pages.map((hp) => ({ hp, e: engOf(hp.path) })).filter((x) => x.e && x.e.c[0])
      .sort((a, b) => (b.e.c[0] >= 20) - (a.e.c[0] >= 20) || bRate(b.e.c) - bRate(a.e.c));
    const judged = rows.filter((x) => x.e.c[0] >= 20);
    const hi = judged.filter((x) => bRate(x.e.c) > 0.65), fair = judged.filter((x) => bRate(x.e.c) > 0.45 && bRate(x.e.c) <= 0.65);
    const s = E.site.c;
    const sum = `${hi.length ? `<b class="seo-h-poor">${hi.length}</b> priority page${hi.length === 1 ? " loses" : "s lose"} more than 65% of Google visitors straight away.`
      : "No priority page loses more than 65% of Google visitors. 👍"} Whole site: ${chipB(bRate(s), s[0])}.`;
    const body = rows.length ? hkTable(["Page", "Visits", "Bounce", "vs before", "Engaged time", "Phones", "Computers"], rows.map(({ hp, e }) => {
      const b = bRate(e.c), was = e.p[0] >= 20 ? bRate(e.p) : null;
      return hkRow("b:" + hp.path, [pageLink(hp.path), c.h.fmtInt(e.c[0]), chipB(b, e.c[0]),
        was == null || e.c[0] < 20 ? "—" : c.h.delta(b * 100, was * 100, { invert: true, abs: true, digits: 0 }),
        durB(e.c[2] / e.c[0]), chipB(bRate(e.m), e.m[0]), chipB(bRate(e.d), e.d[0])], () => {
        const t = tipsOf(hp, e);
        return hkStats([["Visits from Google", c.h.fmtInt(e.c[0])], ["Bounce", chipB(b, e.c[0])], ["28 days before", was == null ? "—" : pctB(was)],
          ["Engaged time", durB(e.c[2] / e.c[0])], ["Key events", c.h.fmtInt(e.c[3] || 0)]])
          + (t ? `<div class="seo-hk-h">What to try</div><p class="seo-hk-p">${esc(t)}</p>`
            : `<p class="seo-note">${e.c[0] < 20 ? "Fewer than 20 visits: not judged yet." : "This page keeps visitors well. 👍"}</p>`)
          + hkActs([advBtn(hp.path, "bounce", highBounce(e)), goBtn("Open Engagement", { view: "engage" }), openBtn(hp.path)]);
      });
    })) : `<p class="seo-note">No visits from Google to priority pages in the last 28 days.</p>`;
    return hkCard("bounce", { title: "Visitors who leave straight away", sub: `Visits from Google · ${esc(E.from || "")} to ${esc(E.to || "")}`, sum,
      viz: split([{ n: judged.length - hi.length - fair.length, tone: "green", label: "Good (45% or less)" }, { n: fair.length, tone: "amber", label: "Fair (45–65%)" },
        { n: hi.length, tone: "red", label: "High (over 65%)" }, { n: rows.length - judged.length, tone: "grey", label: "Under 20 visits" }]),
      body, tip: "A bounce is a visit that left within 10 seconds without clicking or booking. The first screen has to answer what they searched for, with a clear way to book." });
  }

  /* --- Pages not to check --- */
  const PRIV = /\/(thank-?you|thanks|confirm(ation)?|login|log-in|sign-?in|my-account|account|cart|checkout|members?|portal|private|test|staging|draft|wp-admin|wp-login)(\/|$|-)/i;
  const knownPaths = () => {
    const m = new Map();
    const add = (p) => { if (typeof p === "string" && p.startsWith("/")) m.set(skipKey(p), p); };
    (H.rawPages || []).forEach((p) => add(p.path));
    Object.keys(H.index?.raw?.others || {}).forEach(add);
    (H.index?.raw?.notInSitemap || []).forEach((x) => add(x[0]));
    (c.data?.pages || []).forEach((p) => add(p.path));
    return [...m.values()].sort().slice(0, 800);
  };
  function suggestSkips() {
    const sk = H.skipTest || (() => false);
    const out = [], seen = new Set();
    const add = (path, why, reason) => {
      const k = skipKey(path);
      if (k === "/" || seen.has(k) || sk(path) || isPri(path)) return;
      seen.add(k);
      out.push({ path, why, reason });
    };
    Object.entries(H.index?.raw?.others || {}).forEach(([p, r]) => {
      if (r && /noindex|blocked|robots|401|403|access/i.test(`${r.cs || ""} ${r.is || ""}`)) add(p, `Google says: ${r.cs || stateText(r.is)}`, "Hidden from Google on purpose");
    });
    (H.rawPages || []).forEach((p) => {
      if ((p.issues || []).some((i) => i.code === "noindex")) add(p.path, "It's set to noindex, so it's hidden from Google on purpose", "Hidden from Google on purpose");
    });
    knownPaths().forEach((p) => {
      if (!PRIV.test(p)) return;
      add(p, "The address looks private or one-off", /thank|thanks|confirm/i.test(p) ? "Thank-you or confirmation page"
        : /test|staging|draft/i.test(p) ? "Test or old page" : "Private or members only");
    });
    return out.slice(0, 8);
  }
  function skipsCard() {
    const L = H.skip || [];
    const sugg = canSkip ? suggestSkips() : [];
    const day = (iso) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
    return `<div class="seo-card seo-hk seo-sk">
      <div class="seo-hk-head"><div><h3>Pages not to check</h3>
        <div class="seo-note">Private, members-only, thank-you and test pages. Site health leaves them out of every list, count and score.</div></div>
        <span class="seo-sp"></span><button class="seo-btn" type="button" data-h-skips>✕ Close</button></div>
      ${L.length ? `<ul class="seo-hk-il">${L.map((s, n) => `<li class="seo-sk-row"><div><b>${esc(s.path)}</b>${
          s.sub ? ` <span class="seo-note">and every page under it</span>` : ""}
          <div class="seo-note">${[s.reason, s.by, day(s.at)].filter(Boolean).map(esc).join(" · ")}</div></div>
          ${canSkip ? `<button class="seo-btn" type="button" data-h-unskip="${n}">Check it again</button>` : ""}</li>`).join("")}</ul>`
        : `<p class="seo-note" style="margin:8px 0">Every page is checked.</p>`}
      ${canSkip ? `<div class="seo-sk-add">
          <label>Page <input class="seo-input" list="seo-sk-pages" data-sk-path value="${esc(ui.hskipAdd)}" placeholder="e.g. /members/ or a page address"></label>
          <datalist id="seo-sk-pages">${knownPaths().map((p) => `<option value="${esc(p)}">`).join("")}</datalist>
          <label class="seo-check"><input type="checkbox" data-sk-sub> and every page under it</label>
          <select class="seo-input seo-select" data-sk-why aria-label="Why">${SKIP_WHY.map((r) => `<option>${esc(r)}</option>`).join("")}</select>
          <button class="seo-btn on" type="button" data-h-skipadd>Don't check it</button></div>`
        : `<p class="seo-note">Only admins can change this list.</p>`}
      ${sugg.length ? `<div class="seo-hk-h">These look private or hidden on purpose</div>
        <ul class="seo-hk-il">${sugg.map((x) => `<li class="seo-sk-row"><div><b>${esc(x.path)}</b><div class="seo-note">${esc(x.why)}</div></div>
          <button class="seo-btn" type="button" data-h-skipone="${esc(`${x.path}|${x.reason}`)}">🚫 Don't check</button></li>`).join("")}</ul>` : ""}
    </div>`;
  }
  async function skipSave(list, msg) {
    try {
      await setDoc(doc(db, "seo_settings", "healthskip"), { json: JSON.stringify(list.slice(0, 300)), count: list.length,
        updatedAt: serverTimestamp(), by: uid(), byName: myName(c) });
      H.skip = list;
      applySkip(H);
      ui.hskipAdd = "";
      toast(msg);
    } catch (err) {
      toast(/permission/i.test(String(err.message || err)) ? "You don't have permission to change this list. Only admins can." : errText(err.message || err), true);
    }
    draw();
  }

  // Since the last check: new problems, and the ones that cleared
  function sinceHtml(open) {
    const nw = open.filter((i) => i.isNew);
    const gone = (H.goneList || []).filter((g) => !H.skipTest || !H.skipTest(g.path));
    if (!nw.length && !gone.length) return "";
    const nh = nw.filter((i) => i.sev === "high").length;
    return `<div class="seo-sh-since${nh ? " is-bad" : ""}">
      <b>Since the last check</b>
      ${nw.length ? `<button type="button" class="seo-sh-sb is-new" data-h-new>${plural(nw.length, "new problem")}${nh ? ` · ${nh} high` : ""}</button>` : ""}
      ${gone.length ? `<button type="button" class="seo-sh-sb is-gone" data-h-gonex aria-expanded="${!!ui.hgone}">✓ ${gone.length} cleared</button>` : ""}
      <span class="seo-note">${esc(when(H.state.at))}</span>
      ${ui.hgone && gone.length ? `<ul class="seo-sh-gl">${gone.map((g) => `<li><span class="seo-sh-donepill">✓ Cleared</span> ${
        esc(CODE_L[g.code] || g.msg)} <span class="seo-note">· ${esc(g.path)}</span></li>`).join("")}</ul>` : ""}
    </div>`;
  }

  function kpiHtml(all) {
    switch (ui.hkpi) {
      case "issues": return sevCard(all, "all");
      case "pages": return pagesCard(all);
      case "high": case "medium": case "low": return sevCard(all, ui.hkpi);
      case "score": return scoreCard();
      case "google": return googleCard(all);
      case "cwv": return cwvCard();
      case "bounce": return bounceCard();
      default: return "";
    }
  }
  function summary(all) {
    const open = all.filter((i) => i.status === "open");
    const cnt = (s) => open.filter((i) => i.sev === s).length;
    const sc = scoreOf(all), avg = avgScore();
    const tone = sc >= 80 ? "good" : sc >= 50 ? "ni" : "poor";
    const word = sc >= 80 ? "Good" : sc >= 50 ? "Needs work" : "Poor";
    const C = 2 * Math.PI * 44;
    const todo = todoOf(all);
    const real = H.pages.map((p) => metricsOf(p.speed)).filter((m) => m && m.pass !== null);
    const gk = H.pages.filter((p) => p.google && !p.google.err);
    const gin = gk.filter((p) => p.google.v === "PASS").length;
    const hb = H.pages.filter((p) => highBounce(engOf(p.path))).length;
    const card = (key, label, value, sub, extra = "") => `<button type="button" class="seo-sh-card${ui.hkpi === key ? " is-on" : ""}" data-h-kpi="${key}"
      aria-expanded="${ui.hkpi === key}" title="See what's behind this number"><span class="seo-sh-cl">${label}</span><span class="seo-sh-cv">${value}</span>${extra}<span class="seo-sh-cs">${sub}</span></button>`;
    const bar = open.length ? `<span class="seo-sh-bar" aria-hidden="true"><i class="is-h" style="flex:${cnt("high")}"></i><i class="is-m" style="flex:${cnt("medium")}"></i><i class="is-l" style="flex:${cnt("low")}"></i></span>` : "";
    const doRow = (t) => `<div class="seo-sh-do"><span class="seo-w-pill is-${SEV[t.sev].tone}">${SEV[t.sev].label}</span>
      <span class="seo-sh-dt">${esc(CODE_L[t.code] || t.code)} <span class="seo-note">· ${t.site ? plural(t.n, "problem") : plural(t.pages.size, "page")}${
        !t.site && stakeTxt(t.stake) ? ` · ≈ ${esc(stakeTxt(t.stake))} at stake` : ""}</span></span>
      <button class="seo-btn" type="button" data-h-do="${esc(t.code)}">${fixable(t.code) ? "✨ Fix in one click" : "See them →"}</button></div>`;
    return `
      <div class="seo-sh-head">Checked ${esc(when(H.state.at))} · <button type="button" class="seo-sh-link" data-h-kpi="pages">${plural(H.pages.length, "priority page")}</button></div>
      <div class="seo-sh-top">
        <div class="seo-sh-box seo-sh-score" title="Open issues count most (high ones most of all), then phone speed, then pages in Google">
          <svg class="seo-sh-ring is-${tone}" viewBox="0 0 104 104" role="img" aria-label="Site health ${sc} out of 100">
            <circle class="bg" cx="52" cy="52" r="44" fill="none" stroke-width="10"/>
            <circle class="fg" cx="52" cy="52" r="44" fill="none" stroke-width="10" stroke-linecap="round"
              stroke-dasharray="${((sc / 100) * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 52 52)"/>
            <text x="52" y="61" text-anchor="middle">${sc}</text></svg>
          <div><div class="seo-sh-word is-${tone}">${word}</div><div class="seo-sh-trend">${esc(trendOf(sc))}</div>${scoreLine(sc)}</div>
        </div>
        <div class="seo-sh-box seo-sh-todo"><h3>Do these first</h3>
          ${todo.length ? todo.map(doRow).join("") : `<p class="seo-note" style="margin:6px 14px 12px">Nothing open. 👍</p>`}</div>
      </div>
      <div class="seo-sh-cards">
        ${card("issues", "Open issues", open.length, `${cnt("high")} high · ${cnt("medium")} medium · ${cnt("low")} low`, bar)}
        ${card("score", "Phone speed", avg == null ? "—" : `<span class="seo-h-${rate("score", avg)}">${avg}</span><small> /100</small>`,
          real.length ? `Core Web Vitals: ${real.filter((m) => m.pass).length} of ${real.length} pass` : "Google's test, on a phone")}
        ${H.index?.data ? card("google", "In Google", gk.length ? `<span class="${gin === gk.length ? "seo-h-good" : "seo-h-poor"}">${gin}/${gk.length}</span>` : "—",
          !gk.length ? "Not checked yet" : gin === gk.length ? "All priority pages" : `${gk.length - gin} not in Google`) : ""}
        ${c.data?.eng ? card("bounce", "Leave straight away", hb ? `<span class="seo-h-poor">${hb}</span>` : "0", "priority pages over 65%") : ""}
      </div>`;
  }
  
  // inGroup: inside a problem in To fix, where the help is shown once at the top
  function issueRow(i, inGroup) {
    const g = inGroup === true;
    const pg = c.byPath.get(i.path);
    const where = starMark(isPri(i.path)) + (pg ? `<button class="seo-w-link" data-open="${pg.id}">${esc(i.path)}</button>`
      : i.url ? `<a class="seo-w-link" href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i.path)}</a>` : esc(i.path));
    const ignored = i.status === "ignored", done = i.status === "fixed", onPage = i.path !== "Whole site";
    const lvl = done ? `<span class="seo-sh-donepill">✓ Fixed</span>` : `<span class="seo-w-pill is-${SEV[i.sev].tone}">${SEV[i.sev].label}</span>`;
    const acts = (() => {
      if (done) return "";
      if (ignored) return canWork ? `<div class="seo-w-acts"><button class="seo-btn" type="button" data-h-undo="${i.id}">Back to open</button></div>` : "";
      const main = (onPage && ADVK[i.code] ? advBtn(i.path, ADVK[i.code], true) : "")
        + (i.group !== "speed" && !/^g_/.test(i.code) ? nowBtn(i.path) : "");
      const more = (onPage && FIX[i.code] && c.can("seo.pages") ? fixBtn(i.path, FIX[i.code]) : "")
        + (canWork ? `<button class="seo-btn" type="button" data-h-log="${i.id}">Log a fix</button>` : "")
        + (canWork && (i.group !== "wording" || c.can("seo.publish")) ? `<button class="seo-btn" type="button" data-h-ignore="${i.id}">Ignore</button>` : "")
        + skipBtn(i.path);
      return main || more ? `<div class="seo-w-acts">${main}${more
        ? `<details class="seo-hm"><summary class="seo-btn">More ▾</summary><div class="seo-hm-b">${more}</div></details>` : ""}</div>` : "";
    })();
    return `<div class="seo-h-issue is-${done ? "done" : SEV[i.sev].tone}" data-hx-row>
      <div class="seo-h-ihead">${lvl}${i.isNew && !done ? `<span class="seo-sh-new" title="Found at the last check">New</span>` : ""}${
        g ? "" : `<span class="seo-note">${esc(GROUPS[i.group] || i.group)}</span> · `}${where}${
        !done && onPage && stakeTxt(stakeOf(i.path)) ? `<span class="seo-note seo-sh-stake">· ${esc(stakeTxt(stakeOf(i.path)))}</span>` : ""}${ownTag(i.path)}</div>
      <div><strong>${esc(i.msg)}</strong>${i.detail ? `<div class="seo-note seo-h-detail">${esc(i.detail)}</div>` : ""}</div>
      ${!g && !done && HELP[i.code] ? `<details class="seo-h-help"><summary>How to fix</summary><p>${esc(HELP[i.code])}</p></details>` : ""}
      ${!ignored ? hxBody(i) : ""}
      ${ignored ? `<p class="seo-note">Ignored by ${esc(i.st?.byName || "someone")}${i.st?.at ? " · " + esc(when(i.st.at)) : ""}${i.st?.note ? ": " + esc(i.st.note) : ""}</p>` : ""}
      ${acts}
    </div>`;
  }  
  
  /* --- One-click fixes on the Issues tab --- */
  const shortI = (u) => String(u || "").replace(/^https?:\/\/[^/]+/i, "") || "/";
  function hxBody(i) {
    if (i.path === "Whole site") return "";
    const F = HX.get(i.id) || {};
    const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
    if (i.status === "fixed" && i.st?.kind === "hx") return hxDone(i, i.st, F, errBox);
    const again = i.status === "open" && i.st?.status === "fixed" && i.st.kind === "hx"
      ? `<p class="seo-note" style="margin:8px 0 0">⚠ This was changed, but the page still has the problem. Undo the change, or try again below.</p>${hxDone(i, i.st, F, "")}` : "";
    return again + hxFix(i, F, errBox);
  }
  function hxFix(i, F, errBox) {
    const field = META[i.code];
    if (field) return c.can("seo.pages") ? metaBody(i, field, F, errBox) : "";
    if (!c.can("seo.fix")) return "";
    if (i.code === "redirect_links" || i.code === "broken_link") return linksBody(i, F, errBox);
    if (i.code === "many_h1") return h1Body(i, F, errBox);
    if (i.code === "alt") return altBody(c, i.path);
    if (i.code === "wording") return wordBody(i, F, errBox);
    return "";
  }

  function metaBody(i, field, F, errBox) {
    const name = field === "title" ? "title" : "meta description";
    if (!F.opts) {
      return `<div class="seo-fx-bar"><button class="seo-fx-b is-accept" type="button" data-hx-meta="${i.id}"${F.busy ? " disabled" : ""}>${
        F.busy === "go" ? spinH + "Writing options… (about 15 seconds)" : `✨ Write a new ${name}`}</button></div>${errBox}`;
    }
    const L = LIM[field], pick = F.pick ?? 0;
    return `<div class="seo-fx-opts">
      ${F.now ? `<div class="seo-fx-col is-now"><div class="seo-fx-lab">Now · ${F.now.length} characters</div><div class="seo-fx-txt">${esc(F.now)}</div></div>` : ""}
      <div class="seo-fx-lab" style="margin-top:6px">Choose the ${name}</div>
      ${F.opts.map((o, n) => `<button type="button" class="seo-fx-opt${pick === n ? " is-on" : ""}${(o.flags || []).length ? " is-flag" : ""}" data-hx-pick="${i.id}|${n}" aria-pressed="${pick === n}">
        <span class="seo-fx-radio"></span><span class="seo-fx-otxt"><b>${esc(o.text)}</b>
        <small>${o.text.length} characters${o.text.length >= L[0] && o.text.length <= L[1] ? " ✓" : ` · best ${L[0]}–${L[1]}`}${o.why ? " · " + esc(o.why) : ""}</small>
        ${(o.flags || []).map((f) => `<small class="seo-fx-flag">⚠ ${esc(f)}</small>`).join("")}</span></button>`).join("")}
      <label class="seo-fx-lab" style="display:block;margin-top:8px">Or edit it
        <input class="seo-input seo-hx-in" data-hx-text="${i.id}" value="${esc(F.text ?? "")}" maxlength="${field === "title" ? 70 : 170}"></label></div>
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-hx-metaok="${i.id}"${F.busy ? " disabled" : ""}>${F.busy === "apply" ? spinH + "Saving…" : "✓ Use it on the page"}</button>
      <button class="seo-fx-b is-ghost" type="button" data-hx-meta="${i.id}"${F.busy ? " disabled" : ""}>${F.busy === "go" ? spinH + "Writing…" : "↻ More options"}</button>
      <button class="seo-fx-b is-ghost" type="button" data-hx-cancel="${i.id}"${F.busy ? " disabled" : ""}>Cancel</button></div>${errBox}`;
  }

  function linksBody(i, F, errBox) {
    const broken = i.code === "broken_link";
    if (!F.items) {
      return `<div class="seo-fx-bar"><button class="seo-fx-b is-accept" type="button" data-hx-links="${i.id}"${F.busy ? " disabled" : ""}>${
        F.busy === "go" ? spinH + "Checking the links on the page…" : broken ? "🔧 Fix this link" : "🔧 Update the links"}</button></div>${errBox}`;
    }
    if (!F.items.length) {
      return `<p class="seo-note" style="margin:8px 0 0">Nothing to change now: ${broken ? "the link works again" : "the links go straight to their pages"}, or ${
        broken ? "it's" : "they're"} in the menu or footer. This issue clears at the next check.</p>
        <div class="seo-fx-bar"><button class="seo-fx-b is-ghost" type="button" data-hx-cancel="${i.id}">Close</button></div>${errBox}`;
    }
    return `<div class="seo-fx-places">
      <div class="seo-fx-lab">${broken ? "Where should the link go instead?" : `${plural(F.items.length, "link")} to update. The words stay the same.`}</div>
      ${F.items.map((x, n) => `<div class="seo-fx-place"><span class="seo-fx-pn">${n + 1}</span>
        <div class="seo-fx-txt"><del class="seo-fx-del">${esc(shortI(x.abs))}</del>${broken ? ` <span class="seo-note">(error ${x.code})</span>`
          : ` → <ins class="seo-fx-ins">${esc(shortI(x.to))}</ins>`}</div>
        ${broken ? `<select class="seo-input seo-hx-sel" data-hx-to="${n}" aria-label="Where the link goes">
          ${(x.options || []).map((o) => `<option value="${esc(o.path)}"${x.choice === o.path ? " selected" : ""}>${esc(o.title || o.path)} (${esc(o.path)})</option>`).join("")}
          <option value=""${x.choice === "" ? " selected" : ""}>Remove the link (keep the words)</option></select>` : ""}</div>`).join("")}
      <div class="seo-fx-bar">
        <button class="seo-fx-b is-accept" type="button" data-hx-linksok="${i.id}"${F.busy ? " disabled" : ""}>${F.busy === "apply" ? spinH + "Updating…" : "✓ Update on the page"}</button>
        <button class="seo-fx-b is-ghost" type="button" data-hx-cancel="${i.id}"${F.busy ? " disabled" : ""}>Cancel</button></div></div>${errBox}`;
  }

  function h1Body(i, F, errBox) {
    if (!F.h1) {
      return `<div class="seo-fx-bar"><button class="seo-fx-b is-accept" type="button" data-hx-h1="${i.id}"${F.busy ? " disabled" : ""}>${
        F.busy === "go" ? spinH + "Reading the page…" : "🔧 Fix the headings"}</button></div>${errBox}`;
    }
    const h = F.h1;
    if (!h.convert.length) {
      return `<p class="seo-note" style="margin:8px 0 0">The extra main headings aren't in the page's own content (they come from the theme or a template), so they can't be changed from here.</p>
        <div class="seo-fx-bar"><button class="seo-fx-b is-ghost" type="button" data-hx-cancel="${i.id}">Close</button></div>${errBox}`;
    }
    return `<div class="seo-fx-places">
      <div class="seo-fx-lab">${h.keep ? `“${esc(h.texts[0] || "")}” stays the main heading.` : "The theme already shows the page's main heading."}
        These become section headings (H2). They may look a little smaller.</div>
      <ul class="seo-fx-mlist">${h.convert.map((t) => `<li>“${esc(t)}”</li>`).join("")}</ul>
      <div class="seo-fx-bar">
        <button class="seo-fx-b is-accept" type="button" data-hx-h1ok="${i.id}"${F.busy ? " disabled" : ""}>${F.busy === "apply" ? spinH + "Changing…" : `✓ Change ${plural(h.convert.length, "heading")}`}</button>
        <button class="seo-fx-b is-ghost" type="button" data-hx-cancel="${i.id}"${F.busy ? " disabled" : ""}>Cancel</button></div></div>${errBox}`;
  }

  function wordBody(i, F, errBox) {
    if (!F.places) {
      return `<div class="seo-fx-bar"><button class="seo-fx-b is-accept" type="button" data-hx-word="${i.id}"${F.busy ? " disabled" : ""}>${
        F.busy === "go" ? spinH + "Finding it on the page and writing options… (about 20 seconds)" : "✨ Suggest compliant wording"}</button></div>${errBox}`;
    }
    if (!F.places.length) {
      return `<p class="seo-note" style="margin:8px 0 0">${esc(F.note || "The flagged wording isn't on the page any more. This issue clears at the next check.")}</p>
        <div class="seo-fx-bar"><button class="seo-fx-b is-ghost" type="button" data-hx-cancel="${i.id}">Close</button></div>${errBox}`;
    }
    const on = F.places.filter((p) => p.ok && p.on).length;
    const busy = F.busy ? " disabled" : "";
    return `<div class="seo-fx-places">
      <div class="seo-fx-lab">${plural(F.places.length, "place")} on the page. Choose the new wording for each, or edit it.</div>
      ${F.places.map((p, x) => p.ok ? `<div class="seo-hx-wp${p.on ? "" : " is-off"}">
        <label class="seo-hx-won"><input type="checkbox" data-hx-won="${x}"${p.on ? " checked" : ""}><span class="seo-fx-pn">${x + 1}</span> Change this one</label>
        <div class="seo-fx-txt seo-hx-wsent">${esc(p.before)}<del class="seo-fx-del">${esc(p.find)}</del>${esc(p.after)}</div>
        ${p.options.map((o, k) => `<button type="button" class="seo-fx-opt${p.pick === k ? " is-on" : ""}${(o.flags || []).length ? " is-flag" : ""}" data-hx-wpick="${i.id}|${x}|${k}" aria-pressed="${p.pick === k}">
          <span class="seo-fx-radio"></span><span class="seo-fx-otxt"><b>${esc(o.text)}</b>${o.why ? `<small>${esc(o.why)}</small>` : ""}
          ${(o.flags || []).map((f) => `<small class="seo-fx-flag">⚠ ${esc(f)}</small>`).join("")}</span></button>`).join("")}
        ${!p.options.length ? `<p class="seo-note" style="margin:4px 0">No options came back for this one. Edit it below, or press Regenerate.</p>` : ""}
        <label class="seo-fx-lab" style="display:block;margin-top:6px">Or edit it
          <input class="seo-input seo-hx-in" data-hx-wtext="${x}" value="${esc(p.text || "")}" maxlength="600"></label>
        <div class="seo-fx-txt seo-hx-wsent seo-hx-after"><span class="seo-note">After:</span> ${esc(p.before)}<ins class="seo-fx-ins">${esc(p.text || "")}</ins>${esc(p.after)}</div>
      </div>` : `<div class="seo-hx-wp is-off"><span class="seo-fx-pn">${x + 1}</span>
        <div class="seo-fx-txt seo-hx-wsent">${esc(p.before)}<b>${esc(p.old || "")}</b>${esc(p.after)}</div>
        <p class="seo-note" style="margin:4px 0 0">⚠ ${esc(p.why || "Change this one in WordPress.")}</p></div>`).join("")}
    </div>
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-hx-wordok="${i.id}"${busy || !on ? " disabled" : ""}>${
        F.busy === "apply" ? spinH + "Changing…" : `✓ Accept${on ? ` ${plural(on, "change")}` : ""}`}</button>
      <button class="seo-fx-b is-ghost" type="button" data-hx-word="${i.id}"${busy}>${F.busy === "go" ? spinH + "Writing…" : "↻ Regenerate"}</button>
      ${c.can("seo.publish") ? `<button class="seo-fx-b is-ghost" type="button" data-hx-wreject="${i.id}"${busy}>✕ Not a problem here</button>` : ""}
      <button class="seo-fx-b is-ghost" type="button" data-hx-cancel="${i.id}"${busy}>Cancel</button></div>${errBox}`;
  }

  function hxDone(i, st, F, errBox) {
    let lines = [];
    try { lines = JSON.parse(st.results || "[]"); } catch { lines = []; }
    const what = st.fix === "meta" ? `New ${st.field === "desc" ? "meta description" : "title"} saved`
      : st.fix === "links" ? `${plural(Number(st.count) || 0, "link")} updated`
      : st.fix === "wording" ? `Wording changed in ${plural(Number(st.count) || 0, "place")}`
      : `${plural(Number(st.count) || 0, "heading")} changed to H2`;
    return `<div class="seo-fx is-done">
      <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>${what}</strong><span class="seo-sp"></span>
        <span class="seo-note">${esc(st.byName || "")}${st.at ? " · " + esc(when(st.at)) : ""}</span></div>
      ${st.fix === "meta" ? `<div class="seo-fx-sum">${st.from ? `<del class="seo-fx-del">${esc(st.from)}</del> → ` : ""}<ins class="seo-fx-ins">${esc(st.to || "")}</ins></div>
        ${st.verified === false ? `<div class="seo-note">Not on the live page yet: the page cache can take a few minutes.</div>` : ""}` : ""}
      ${lines.length ? `<ul class="seo-fx-res">${lines.map((l) => `<li class="is-ok"><span>✓</span><span class="seo-note">${esc(l)}</span></li>`).join("")}</ul>` : ""}
      ${st.note ? `<div class="seo-note">${esc(st.note)}</div>` : ""}
      <div class="seo-fx-bar">
        ${st.link ? `<a class="seo-fx-b is-accept" href="${esc(st.link)}" target="_blank" rel="noopener">View live page ↗</a>` : ""}
        ${c.can(st.fix === "meta" ? "seo.pages" : "seo.fix") ? `<button class="seo-fx-b is-ghost" type="button" data-hx-undo="${i.id}"${F.busy ? " disabled" : ""}>${
          F.busy === "undo" ? spinH + "Putting it back…" : "↶ Undo"}</button>` : ""}
        <span class="seo-sp"></span><span class="seo-note">${i.gone ? "Cleared from the list at the last check." : CHECKING.has(i.path) ? "Checking the page now…" : i.status === "open" ? "" : "Drops off at the next check."}</span></div>${errBox}</div>`;
  }

  async function hxClick(e) {
    const t = e.target.closest("[data-h-adv],[data-hx-meta],[data-hx-pick],[data-hx-metaok],[data-hx-links],[data-hx-linksok],[data-hx-h1],[data-hx-h1ok],[data-hx-cancel],[data-hx-undo],[data-hx-word],[data-hx-wpick],[data-hx-wordok],[data-hx-wreject]");
    if (!t) return false;
    e.stopPropagation();   // some sit inside a row that opens the page panel
    const d = t.dataset;
    if (d.hAdv) {
      const cut = d.hAdv.lastIndexOf("|"), path = d.hAdv.slice(0, cut), kind = d.hAdv.slice(cut + 1);
      c.work.advPrefill = { mode: "page", page: path, text: (ADVQ[kind] || ADVQ.index)(path) };
      c.setTab("advisor");
      return true;
    }
    const id = d.hxMeta || d.hxMetaok || d.hxLinks || d.hxLinksok || d.hxH1 || d.hxH1ok || d.hxCancel || d.hxUndo
      || d.hxWord || d.hxWordok || d.hxWreject || String(d.hxPick || d.hxWpick || "").split("|")[0];
    const i = byId.get(id);
    if (!i) return true;
    const F = HX.get(id) || {};
    HX.set(id, F);
    const row = t.closest("[data-hx-row]");   // what's typed and chosen, kept before the row is drawn again
    const inp = row?.querySelector("[data-hx-text]");
    if (inp) F.text = inp.value.replace(/\s+/g, " ").trim();
    row?.querySelectorAll("[data-hx-to]").forEach((s) => { const it = F.items?.[Number(s.dataset.hxTo)]; if (it) it.choice = s.value; });
    row?.querySelectorAll("[data-hx-wtext]").forEach((x) => { const p = F.places?.[Number(x.dataset.hxWtext)]; if (p) p.text = x.value.replace(/\s+/g, " ").trim(); });
    row?.querySelectorAll("[data-hx-won]").forEach((x) => { const p = F.places?.[Number(x.dataset.hxWon)]; if (p) p.on = x.checked; });
    const field = META[i.code];
    const base = { issueId: id, path: i.path, key: i.key, label: (i.msg + (i.detail ? " · " + i.detail : "")).slice(0, 300) };
    const run = async (busy, op, body = {}) => {
      F.busy = busy; F.err = ""; draw();
      try { return await fixApi(op, { ...base, ...body }); }
      catch (err) { F.err = fixErr(err); return null; }
      finally { F.busy = ""; draw(); }
    };
    const saved = (r, msg) => { c.work.health.status[id] = r.rec; i.st = r.rec; i.status = r.rec?.status === "fixed" ? "fixed" : "open";
      HX.delete(id); toast(msg + " · moved to Fixed today"); draw(); checkNow(i.path, true); };
    const po = ownerFor(i.path);
    const page = `<div class="seo-fx-mpage"><b>${esc(i.path)}</b></div>${po && po.id !== uid()
      ? `<div class="seo-fx-err"><span>⚠</span><div>This is ${esc(po.name)}'s page. Check with them before changing it.</div></div>` : ""}`;
    const after = `<ul class="seo-fx-mlist"><li>Live straight away.</li><li>It's added to the Change log, and you can <b>Undo</b> it from here.</li></ul>`;

    if (d.hxCancel) { HX.delete(id); draw(); return true; }
    // Advertising wording: suggest or regenerate, choose, accept, reject
    if (d.hxWord) {
      const r = await run("go", "hxWord", { msg: i.msg, detail: i.detail || "" });
      if (r) {
        F.note = r.note || "";
        F.places = (r.places || []).map((p) => {
          const k = (p.options || []).findIndex((o) => !(o.flags || []).length);
          const pick = k < 0 ? 0 : k;
          return { ...p, options: p.options || [], pick, text: p.options?.[pick]?.text || "", on: !!p.ok && !!p.options?.length };
        });
        if (F.places.some((p) => p.ok) && !F.places.some((p) => p.options.length)) F.err = "No new wording came back. Press Regenerate.";
        draw();
      }
      return true;
    }
    if (d.hxWpick) {
      const [, n, k] = d.hxWpick.split("|").map(Number);
      const p = F.places?.[n];
      if (p && p.options[k]) { p.pick = k; p.text = p.options[k].text; p.on = true; }
      draw();
      return true;
    }
    if (d.hxWordok) {
      const items = (F.places || []).filter((p) => p.ok && p.on && p.text);
      if (!items.length) { F.err = "Tick at least one change."; draw(); return true; }
      const yes = await askConfirm({ title: `Change the wording in ${plural(items.length, "place")}?`, ok: "✓ Yes, change it",
        body: `${page}${items.map((x) => `<div class="seo-fx-ba">
          <div class="seo-fx-col is-now"><div class="seo-fx-lab">Now</div><div class="seo-fx-txt">${esc(x.before)}<del class="seo-fx-del">${esc(x.find)}</del>${esc(x.after)}</div></div>
          <div class="seo-fx-arrow" aria-hidden="true">→</div>
          <div class="seo-fx-col is-new"><div class="seo-fx-lab">After</div><div class="seo-fx-txt">${esc(x.before)}<ins class="seo-fx-ins">${esc(x.text)}</ins>${esc(x.after)}</div></div></div>`).join("")}${after}` });
      if (!yes) return true;
      const r = await run("apply", "hxWordApply", { items: items.map((x) => ({ find: x.find, text: x.text, term: x.term || "",
        before: String(x.before || "").slice(-80), after: String(x.after || "").slice(0, 80) })) });
      if (r) saved(r, "Reworded ✓");
      return true;
    }
    if (d.hxWreject) {
      const ok = await askAdOk(i.msg);
      if (!ok) return true;
      try {
        await setStatus(c, i, "ignored", adOkNote(ok));
        HX.delete(id);
        toast("Marked as not a problem");
        draw();
        checkNow(i.path, true);
      } catch (err) { F.err = errText(err.message || err); draw(); }
      return true;
    }
    if (d.hxPick) {
      const n = Number(d.hxPick.split("|")[1]);
      F.pick = n; F.text = F.opts?.[n]?.text || "";
      draw();
      return true;
    }
    if (d.hxMeta) {
      const r = await run("go", "hxMeta", { field });
      if (r) {
        F.opts = r.options || [];
        F.now = r.now || "";
        const ok = F.opts.findIndex((o) => !(o.flags || []).length);
        F.pick = ok < 0 ? 0 : ok;
        F.text = F.opts[F.pick]?.text || "";
        if (!F.opts.length) F.err = "No options came back. Try again.";
        draw();
      }
      return true;
    }
    if (d.hxMetaok) {
      const text = F.text || "";
      if (text.length < (field === "title" ? 20 : 50)) { F.err = `That's too short for a ${field === "title" ? "title" : "meta description"}.`; draw(); return true; }
      const yes = await askConfirm({ title: `Use this ${field === "title" ? "title" : "meta description"} on the page?`, ok: "✓ Yes, use it",
        body: `${page}<div class="seo-fx-ba">
          <div class="seo-fx-col is-now"><div class="seo-fx-lab">Now</div><div class="seo-fx-txt">${F.now ? esc(F.now) : "<i>(none)</i>"}</div></div>
          <div class="seo-fx-arrow" aria-hidden="true">→</div>
          <div class="seo-fx-col is-new"><div class="seo-fx-lab">After · ${text.length} characters</div><div class="seo-fx-txt">${esc(text)}</div></div></div>
          <ul class="seo-fx-mlist"><li>Saved in your SEO plugin and live straight away. Google usually shows it within a few days to two weeks.</li>
            <li>It's added to the Change log, and you can <b>Undo</b> it from here.</li></ul>` });
      if (!yes) return true;
      const r = await run("apply", "hxMetaApply", { field, value: text });
      if (r) saved(r, "Saved ✓");
      return true;
    }
    if (d.hxLinks) {
      const broken = i.code === "broken_link";
      const r = await run("go", "hxLinks", { kind: broken ? "broken" : "redirect", only: broken ? i.detail : "" });
      if (r) { F.items = (r.items || []).map((x) => ({ ...x, choice: x.options?.[0]?.path ?? "" })); draw(); }
      return true;
    }
    if (d.hxLinksok) {
      const broken = i.code === "broken_link";
      const items = (F.items || []).map((x) => ({ from: x.abs, to: broken ? x.choice : x.to }));
      const yes = await askConfirm({ title: `Update ${plural(items.length, "link")} on this page?`, ok: "✓ Yes, update them",
        body: `${page}<ul class="seo-fx-mlist">${items.map((x) => `<li>${esc(shortI(x.from))} → ${x.to ? `<b>${esc(shortI(x.to))}</b>` : "<i>link removed, words kept</i>"}</li>`).join("")}</ul>${after}` });
      if (!yes) return true;
      const r = await run("apply", "hxLinksApply", { items });
      if (r) saved(r, "Links updated ✓");
      return true;
    }
    if (d.hxH1) {
      const r = await run("go", "hxH1");
      if (r) { F.h1 = r; draw(); }
      return true;
    }
    if (d.hxH1ok) {
      const yes = await askConfirm({ title: `Change ${plural(F.h1?.convert?.length || 0, "heading")} to section headings?`, ok: "✓ Yes, change them",
        body: `${page}<ul class="seo-fx-mlist">${(F.h1?.convert || []).map((x) => `<li>“${esc(x)}” → H2</li>`).join("")}</ul>${after}` });
      if (!yes) return true;
      const r = await run("apply", "hxH1Apply");
      if (r) saved(r, "Headings fixed ✓");
      return true;
    }
    if (d.hxUndo) {
      const yes = await askConfirm({ title: "Undo this change?", ok: "↶ Yes, undo it", tone: "reject",
        body: `${page}<ul class="seo-fx-mlist"><li>The page goes back to how it was before.</li>
          <li>If someone has edited the page in WordPress since, it can't be undone from here.</li></ul>` });
      if (!yes) return true;
      const r = await run("undo", "hxUndo");
      if (r) { c.work.health.status[id] = r.rec; i.st = r.rec; i.status = "open"; toast("Put back"); draw(); checkNow(i.path, true); }
      return true;
    }
    return true;
  }
  // The extra filters show when opened, or while one of them is in use
  function filtersOpen() {
    return !!ui.hmore || ui.hstatus === "ignored" || ui.hgroup !== "all" || ui.hsev === "medium" || ui.hsev === "low";
  }

  // To fix: one line per problem, in the same order as "Do these first". Open it to see its pages.
  function groupsHtml(list) {
    const by = new Map();
    list.forEach((i) => {
      const g = by.get(i.code) || { code: i.code, sev: i.sev, items: [] };
      g.items.push(i);
      if (SEV[i.sev].rank < SEV[g.sev].rank) g.sev = i.sev;
      by.set(i.code, g);
    });
    const rank = new Map(todoOf(list, 999).map((g, n) => [g.code, n]));
    return [...by.values()]
      .sort((a, b) => (rank.get(a.code) ?? 999) - (rank.get(b.code) ?? 999) || SEV[a.sev].rank - SEV[b.sev].rank)
      .map((g) => {
        const on = ui.hgo === g.code;
        const paths = [...new Set(g.items.map((i) => i.path))], site = paths.every((p) => p === "Whole site");
        const stake = site ? "" : stakeTxt(paths.reduce((a, p) => { const v = stakeOf(p); return { clicks: a.clicks + v.clicks, enq: a.enq + v.enq }; }, { clicks: 0, enq: 0 }));
        const nw = g.items.filter((i) => i.isNew).length;
        return `<div class="seo-hg${on ? " is-open" : ""}">
          <button type="button" class="seo-hg-h" data-h-grp="${esc(g.code)}" aria-expanded="${on}">
            <span class="seo-w-pill is-${SEV[g.sev].tone}">${SEV[g.sev].label}</span>
            <span class="seo-hg-t"><b>${esc(CODE_L[g.code] || g.items[0].msg)}</b>
              <small>${site ? plural(g.items.length, "problem") : plural(paths.length, "page")}${stake ? " · " + esc(stake) : ""}</small></span>
            ${nw ? `<span class="seo-sh-new">${nw} new</span>` : ""}
            ${!site && fixable(g.code) ? `<span class="seo-hk-one">✨ One click</span>` : ""}
            <span class="seo-sh-chev" aria-hidden="true">▾</span></button>
          ${on ? `<div class="seo-hg-b">${ui.hstatus === "open" ? helpBox(g.code) : ""}${g.items.map((i) => issueRow(i, true)).join("")}</div>` : ""}
        </div>`;
      }).join("");
  }

  function issuesHtml(all, fx) {
    const match = (i) => (ui.hsev === "all" || i.sev === ui.hsev) && (ui.hgroup === "all" || i.group === ui.hgroup)
      && (!ui.hpage || i.path === ui.hpage) && (!ui.hcode || i.code === ui.hcode)
      && (!ui.hone || (fixable(i.code) && i.path !== "Whole site")) && (!ui.hnew || i.isNew) && (!ui.hmine || ownerFor(i.path)?.id === uid());
    const inStatus = all.filter((i) => i.status === ui.hstatus);
    const counts = { open: all.filter((i) => i.status === "open").length, ignored: all.filter((i) => i.status === "ignored").length };
    const gcount = {};
    for (const i of inStatus) gcount[i.group] = (gcount[i.group] || 0) + 1;
    const sevN = (s) => inStatus.filter((i) => i.sev === s).length;
    const quick = inStatus.filter((i) => fixable(i.code) && i.path !== "Whole site").length;
    const mineN = inStatus.filter((i) => ownerFor(i.path)?.id === uid()).length;
    const shown = inStatus.filter(match).sort((a, b) => scoreI(b) - scoreI(a) || a.path.localeCompare(b.path));
    const chip = (attr, k, l, on, n) => `<button type="button" class="seo-w-chip ${on ? "is-on" : ""}" ${attr}="${k}">${esc(l)}${n != null ? ` <em>${n}</em>` : ""}</button>`;
    const only = (l, attr) => `<span class="seo-w-chip is-on">${esc(l)} <button type="button" class="seo-hk-clear" ${attr} title="Show everything">✕</button></span>`;
    const fxs = ui.hstatus === "open" ? fx.filter((i) => !ui.hpage || i.path === ui.hpage) : [];
    const who = [...new Set(fxs.map((i) => i.st?.byName).filter(Boolean))].join(", ");
    const more = filtersOpen();
    return `
      <div class="seo-row">
        ${chip("data-h-all", "1", "All", ui.hsev === "all" && !ui.hone && !ui.hmine, inStatus.length)}
        ${mineN || ui.hmine ? chip("data-h-mine", "1", "My pages", ui.hmine, mineN) : ""}
        ${sevN("high") || ui.hsev === "high" ? chip("data-h-sev", "high", "High", ui.hsev === "high", sevN("high")) : ""}
        ${quick || ui.hone ? chip("data-h-one", "1", "✨ One click", ui.hone, quick) : ""}
        <span class="seo-sp"></span>
        <button type="button" class="seo-w-chip ${more ? "is-on" : ""}" data-h-more aria-expanded="${more}">${more ? "Clear filters ✕" : "Filters ▾"}</button>
      </div>
      ${more ? `<div class="seo-row">
        <button type="button" class="seo-btn ${ui.hstatus === "open" ? "on" : ""}" data-h-status="open">Open <span class="seo-w-n">${counts.open}</span></button>
        <button type="button" class="seo-btn ${ui.hstatus === "ignored" ? "on" : ""}" data-h-status="ignored">Ignored <span class="seo-w-n">${counts.ignored}</span></button>
        ${chip("data-h-sev", "medium", "Medium", ui.hsev === "medium", sevN("medium"))}
        ${chip("data-h-sev", "low", "Low", ui.hsev === "low", sevN("low"))}
      </div>
      <div class="seo-row">
        ${chip("data-h-group", "all", "All types", ui.hgroup === "all")}
        ${Object.entries(GROUPS).filter(([k]) => gcount[k] || ui.hgroup === k)
          .map(([k, l]) => chip("data-h-group", k, l, ui.hgroup === k, gcount[k] || 0)).join("")}
      </div>` : ""}
      ${ui.hnew || ui.hpage || ui.hcode ? `<div class="seo-row">
        ${ui.hnew ? only("Only new since the last check", "data-h-newx") : ""}
        ${ui.hpage ? only("Only " + ui.hpage, "data-h-page") : ""}
        ${ui.hcode ? only("Only: " + (CODE_L[ui.hcode] || ui.hcode), "data-h-code") : ""}
      </div>` : ""}
      ${shown.length ? (ui.hpage ? shown.map((i) => issueRow(i)).join("") : groupsHtml(shown))
        : `<div class="seo-empty">${inStatus.length ? `Nothing matches these filters. ${ui.hstatus === "open" ? goBtn(`Show all ${inStatus.length}`, { view: "issues" }) : ""}`
        : ui.hstatus === "open" ? "Nothing to fix here. 👍" : "Nothing ignored."}</div>`}
      ${fxs.length ? `<div class="seo-sh-fixed${ui.hfix ? " is-open" : ""}">
        <button type="button" class="seo-sh-fixed-h" data-h-fixed aria-expanded="${!!ui.hfix}">
          <span class="seo-sh-tick" aria-hidden="true">✓</span><b>${fxs.length} fixed today</b>
          <span class="seo-note">${who ? "by " + esc(who) + " · " : ""}${ui.hfix ? "Hide" : "Show to review or undo"}</span>
          <span class="seo-sh-chev" aria-hidden="true">▾</span></button>
        ${ui.hfix ? `<div class="seo-sh-fixed-list">${fxs.map((i) => issueRow(i)).join("")}</div>` : ""}</div>` : ""}
      <p class="seo-note" style="margin-top:8px">Fixed something by hand in WordPress? Open the problem and press ↻ Check now on that page.</p>`;
  }
  
  function speedHtml() {
    const rows = H.pages.slice().sort((a, b) => (isPri(b.path) - isPri(a.path)) || (a.speed?.score ?? 999) - (b.speed?.score ?? 999));
    return `<div class="seo-table-wrap"><table class="seo-table">
      <thead><tr><th>Page</th><th>Mobile score</th><th>Loading (LCP)</th><th>Responding (INP)</th><th>Shifting (CLS)</th><th>Measured from</th><th>Trend</th><th>Checked</th><th></th></tr></thead>
      <tbody>${rows.map((p) => {
        const m = metricsOf(p.speed);
        const pg = c.byPath.get(p.path);
        const scores = (p.history || []).map((r) => r.s).filter((v) => v != null);
        return `<tr ${pg ? `data-open="${pg.id}"` : ""}>
          <td><div class="seo-path" title="${esc(p.url)}">${starMark(isPri(p.path))}${esc(p.path)}</div></td>
          ${m ? `<td>${val("score", m.score)}</td><td>${val("lcp", m.lcp)}</td><td>${val("inp", m.inp)}</td><td>${val("cls", m.cls)}</td><td>${esc(m.from)}</td>`
            : `<td colspan="5" class="seo-note">${p.speedError ? esc(p.speedError) : "Not checked yet"}</td>`}
          <td>${scores.length > 1 ? c.h.sparkline(scores, 90, 22) : ""}</td>
          <td class="seo-note">${p.speedAt ? esc(when(p.speedAt)) : "—"}</td>
          <td>${advBtn(p.path, "speed", !!m && ((m.score != null && m.score < 70) || m.pass === false))}</td>
        </tr>`;
      }).join("")}</tbody></table></div>
      <p class="seo-note" style="margin-top:8px">Mobile, from Google PageSpeed Insights. Good: LCP under 2.5 s, INP under 200 ms, CLS under 0.1, score 90+.
        “Real visitors” is Chrome data from the last 28 days. Pages without enough visits show Google's lab test instead (no INP).</p>`;
  }

  function indexHtml() {
    const I = H.index;
    if (!I?.data) {
      return `<div class="seo-empty">${I?.state?.error ? esc(I.state.error)
        : "No Google indexing data yet. In Apps Script, run <code>runSeoIndex()</code> once, then <code>installSeoIndexTrigger()</code>."}</div>`;
    }
    const X = I.data;
    const yes = (b) => (b ? `<span class="seo-h-good">Yes</span>` : `<span class="seo-h-poor">No</span>`);
    const day = (iso) => { const d = daysSince(iso); return d == null ? "—" : d === 0 ? "today" : d + " days ago"; };
    const missing = new Set(X.keyNotInSitemap || []);
    const inspect = (r) => (r?.link ? `<a class="seo-w-link" href="${esc(r.link)}" target="_blank" rel="noopener">Inspect ↗</a>` : "");

    const keyRows = H.pages.map((p) => {
      const r = p.google;
      const pg = c.byPath.get(p.path);
      const name = pg ? `<button class="seo-w-link" data-open="${pg.id}">${esc(p.path)}</button>` : esc(p.path);
      if (!r) return `<tr><td>${name}</td><td colspan="7" class="seo-note">Not checked yet</td></tr>`;
      if (r.err) return `<tr><td>${name}</td><td colspan="7" class="seo-note">${esc(r.err)}</td></tr>`;
      const diff = r.gc && r.uc && normU(r.gc) !== normU(r.uc);
      const rich = (r.rr || []).map((x) => esc(x.t) + (x.e ? ` <span class="seo-h-poor">${plural(x.e, "error")}</span>` : "")).join(", ");
      return `<tr><td>${name}</td><td>${yes(r.v === "PASS")}</td><td class="seo-note">${esc(r.cs || "")}</td><td>${day(r.lc)}</td>
        <td>${diff ? `<span class="seo-h-ni" title="${esc(r.gc)}">${esc(shortU(r.gc))}</span>` : `<span class="seo-note">Same</span>`}</td>
        <td>${X.sitemapUrls ? yes(!missing.has(p.path)) : "—"}</td><td class="seo-note">${rich || "—"}</td>
        <td>${inspect(r)} ${advBtn(p.path, "index", r.v !== "PASS" || diff)} ${skipBtn(p.path)}</td></tr>`;
    }).join("");

    const fmtD = (iso) => (iso ? new Date(iso).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—");
    const smRows = (X.sitemaps || []).map((s) => `<tr><td>${esc(shortU(s.path))}${s.pending ? ' <span class="seo-note">(waiting for Google)</span>' : ""}</td>
      <td>${fmtD(s.submitted)}</td><td>${fmtD(s.downloaded)}</td><td>${s.urls ? c.h.fmtInt(s.urls) : "—"}</td>
      <td>${s.errors ? `<span class="seo-h-poor">${s.errors}</span>` : "0"}</td><td>${s.warnings || 0}</td></tr>`).join("");

    const others = Object.entries(X.others || {});
    const outOf = others.filter(([, r]) => r && !r.err && r.v && r.v !== "PASS");
    const otherRows = outOf.slice(0, 100).map(([p, r]) =>
      `<tr><td><a class="seo-w-link" href="${esc((H.pages[0]?.url || "").replace(/^(https?:\/\/[^/]+).*$/, "$1") + p)}" target="_blank" rel="noopener">${esc(p)}</a></td>
        <td class="seo-note">${esc(r.cs || "")}</td><td>${day(r.lc)}</td><td class="seo-note">${esc(r.at || "")}</td><td>${inspect(r)} ${skipBtn(p)}</td></tr>`).join("");

    return `
      ${I.state.ok === false && I.state.error ? `<div class="seo-warn">${esc(I.state.error)}</div>` : ""}
      ${X.quota ? `<div class="seo-warn">Google's daily URL Inspection limit was reached. The rest are checked tomorrow.</div>` : ""}
      <div class="seo-card"><h3>Priority pages in Google</h3>
        <div class="seo-table-wrap" style="max-height:none"><table class="seo-table">
          <thead><tr><th>Page</th><th>In Google</th><th>Google says</th><th>Google's last visit</th><th>Main version</th><th>In sitemap</th><th>Rich results</th><th></th></tr></thead>
          <tbody>${keyRows}</tbody></table></div>
        <p class="seo-note" style="margin-top:6px">From Search Console's URL Inspection. “Main version” is the address Google treats as the real one. If it isn't this page, this page won't show in search.</p>
      </div>
      <div class="seo-card"><h3>Sitemaps</h3>
        ${smRows ? `<table class="seo-table"><thead><tr><th>Sitemap</th><th>Submitted</th><th>Google last read it</th><th>Pages</th><th>Errors</th><th>Warnings</th></tr></thead><tbody>${smRows}</tbody></table>`
          : `<p class="seo-note">No sitemap submitted to Search Console.${X.sitemapUrls ? ` One was ${esc(X.sitemapSource || "found")} with ${c.h.fmtInt(X.sitemapUrls)} pages.` : ""}</p>`}
        <p class="seo-note" style="margin-top:6px">${c.h.fmtInt(X.sitemapUrls || 0)} pages in the sitemap: ${c.h.fmtInt(X.sitemapSeen || 0)} are in Google (they had search impressions),
          ${c.h.fmtInt(others.length)} more checked with URL Inspection so far (up to 60 a day), ${c.h.fmtInt(outOf.length)} not in Google.</p>
      </div>
      <div class="seo-card"><h3>Sitemap pages not in Google${(() => {
        const n = Object.keys(I.raw?.others || {}).length - others.length;
        return n > 0 ? ` <small class="seo-note">${plural(n, "page")} not checked, on purpose</small>` : "";
      })()}</h3>
        ${otherRows ? `<table class="seo-table"><thead><tr><th>Page</th><th>Google says</th><th>Google's last visit</th><th>Checked</th><th></th></tr></thead><tbody>${otherRows}</tbody></table>
            ${outOf.length > 100 ? `<p class="seo-note">and ${outOf.length - 100} more</p>` : ""}`
          : `<p class="seo-note">${others.length ? "None found so far. 👍" : "Not checked yet."}</p>`}
      </div>
      ${X.notInSitemap?.length ? `<div class="seo-card"><h3>Pages with clicks that aren't in the sitemap</h3>
        <ul class="seo-h-plist">${X.notInSitemap.map(([p, n]) => {
          const pg = c.byPath.get(p);
          return `<li>${pg ? `<button class="seo-w-link" data-open="${pg.id}">${esc(p)}</button>` : esc(p)} <span class="seo-note">· ${plural(n, "click")} in 28 days</span> ${skipBtn(p)}</li>`;
        }).join("")}</ul></div>` : ""}`;
  }
  // Engagement: how many Google visitors each priority page keeps, and what to try
  function engageHtml() {
    const E = c.data?.eng;
    if (!E) {
      return `<div class="seo-empty">No engagement data yet. In Apps Script, run <code>runSeoEngagement()</code> once, then <code>installSeoEngagementTrigger()</code>.</div>`;
    }
    const s = E.site.c, dev = E.site.dev || {};
    const dRow = (k, l) => (dev[k] && dev[k][0] ? `<span>${l} ${chipB(bRate(dev[k]), dev[k][0])}</span>` : "");
    const rows = H.pages.map((hp) => ({ hp, e: engOf(hp.path) })).sort((a, b) => {
      const ok = (x) => (x.e && x.e.c[0] >= 20 ? 1 : 0);
      return ok(b) - ok(a) || (bRate(b.e?.c) ?? -1) - (bRate(a.e?.c) ?? -1);
    });
    return `
      <div class="seo-card"><div class="seo-row" style="margin:0;gap:14px">
        <strong>Google visitors who left straight away: ${chipB(bRate(s), s[0])}</strong>
        ${dRow("mobile", "Phones")}${dRow("desktop", "Computers")}${dRow("tablet", "Tablets")}
        <span class="seo-sp"></span><span class="seo-note">${esc(E.from || "")} to ${esc(E.to || "")} · ${c.h.fmtInt(s[0])} visits from Google</span></div>
        ${E.state && E.state.ok === false ? `<div class="seo-warn" style="margin:8px 0 0">The last engagement update failed: ${esc(E.state.error || "")}</div>` : ""}
      </div>
      <div class="seo-table-wrap"><table class="seo-table seo-h-eng">
        <thead><tr><th>Page</th><th>Visits</th><th>Bounce</th><th>vs before</th><th>Engaged time</th><th>Phones</th><th>Computers</th><th>Key events</th><th>What to try</th></tr></thead>
        <tbody>${rows.map(({ hp, e }) => {
          const pg = c.byPath.get(hp.path);
          const name = starMark(isPri(hp.path)) + (pg ? `<button class="seo-w-link" data-open="${pg.id}">${esc(hp.path)}</button>` : esc(hp.path));
          if (!e || !e.c[0]) return `<tr><td>${name}</td><td colspan="8" class="seo-note">No visits from Google in the last 28 days.</td></tr>`;
          const b = bRate(e.c), was = e.p[0] >= 20 ? bRate(e.p) : null;
          return `<tr><td>${name}</td><td>${c.h.fmtInt(e.c[0])}</td><td>${chipB(b, e.c[0])}</td>
            <td>${was == null || e.c[0] < 20 ? "—" : c.h.delta(b * 100, was * 100, { invert: true, abs: true, digits: 0 })}</td>
            <td>${durB(e.c[2] / e.c[0])}</td><td>${chipB(bRate(e.m), e.m[0])}</td><td>${chipB(bRate(e.d), e.d[0])}</td>
            <td>${c.h.fmtInt(e.c[3] || 0)}</td><td class="seo-h-try">${esc(tipsOf(hp, e))}${advBtn(hp.path, "bounce", highBounce(e))}</td></tr>`;
        }).join("")}</tbody></table></div>
      <p class="seo-note" style="margin-top:8px">A bounce is a visit from Google that left without engaging: under 10 seconds, no second page, no booking or enquiry.
        Green up to 45%, red over 65%. “vs before” is in points against the 28 days before. Pages with fewer than 20 visits aren't judged.</p>`;
  }
  function draw() {
    const all = H.pages.concat(H.site ? [H.site] : []).flatMap((p) => p.issues || []);
    const fx = fixedToday(all);
    byId = new Map(all.concat(fx.filter((i) => i.gone)).map((i) => [i.id, i]));
    const st = H.state;
    const open = all.filter((i) => i.status === "open");
    const hi = open.some((i) => i.sev === "high");
    const avg = avgScore();
    const notIn = H.pages.filter((p) => p.google && !p.google.err && p.google.v !== "PASS").length;
    const hb = c.data?.eng ? H.pages.filter((p) => highBounce(engOf(p.path))).length : 0;
    const n = (v, tone) => (v ? `<span class="seo-sh-n is-${tone}">${v}</span>` : "");
    const tab = (v, l, b = "") => `<button type="button" role="tab" class="seo-sh-tab${ui.hview === v ? " is-on" : ""}" data-h-view="${v}" aria-selected="${ui.hview === v}">${l}${b}</button>`;
    wrap.innerHTML = `
      ${st.ok === false ? `<div class="seo-warn">The last site health check failed, so this may be out of date: ${esc(st.error || "")}</div>` : ""}
      ${st.blocked ? `<div class="seo-warn">${plural(st.blocked, "key page")} couldn't be read. The website may be blocking automated checks.</div>` : ""}
      ${st.speedProblem ? `<div class="seo-warn">${esc(st.speedProblem)}</div>` : ""}
      ${sinceHtml(open)}
      ${summary(all)}
      ${ui.hkpi ? kpiHtml(all) : ""}
      ${ui.hskips ? skipsCard() : ""}
      <div class="seo-sh-tabs" role="tablist" aria-label="Site health">
        ${tab("issues", "To fix", n(open.length, hi ? "red" : "amber"))}
        ${tab("content", "Proofreading")}
        ${ui.hview === "speed" ? tab("speed", "Speed") : ""}
        ${ui.hview === "engage" ? tab("engage", "Visitors") : ""}
        ${ui.hview === "index" ? tab("index", "In Google") : ""}
        ${(() => { const b = conflictsBadge(H); return tab("conflicts", "Conflicts", n(b.n, b.high ? "red" : "amber")); })()}
      </div>
      <p class="seo-sh-note">${[st.linksChecked != null ? `${st.linksChecked} of ${st.linksFound} internal links checked` : "",
        c.isAdmin ? `Star pages (☆) in the <a href="#/seo/pages">Pages tab</a> to check them` : "",
        (H.skip || []).length || canSkip ? `<button type="button" class="seo-sh-link" data-h-skips>${(H.skip || []).length
          ? `🚫 ${plural(H.skip.length, "page")} not checked` : "Pages not to check"}</button>` : ""].filter(Boolean).join(" · ")}</p>
      ${ui.hview === "conflicts" ? conflictsHtml(c, ui) : ui.hview === "content" ? contentHtml(c, ui) : ui.hview === "speed" ? speedHtml() : ui.hview === "engage" ? engageHtml()
        : ui.hview === "index" ? indexHtml() : issuesHtml(all, fx)}`;
  }
  wrap.onclick = async (e) => {
    const nw = e.target.closest("[data-h-now]");
    if (nw && wrap.contains(nw)) { e.stopPropagation(); await checkNow(nw.dataset.hNow); return; }
    if (await hxClick(e)) return;   // one-click fixes and Fix with the Advisor (first: some sit inside a row that opens the page panel)
    if (await conflictsClick(e, c, ui, draw)) return;   // Conflicts: its own buttons (data-cf-…)
    // Pages not to check: open the card, add a page, take one off
    const skB = e.target.closest("[data-h-skip],[data-h-skips],[data-h-skipadd],[data-h-skipone],[data-h-unskip]");
    if (skB && wrap.contains(skB)) {
      e.stopPropagation();
      const d = skB.dataset;
      const toCard = () => wrap.querySelector(".seo-sk")?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (d.hSkips !== undefined) { ui.hskips = !ui.hskips; ui.hskipAdd = ""; draw(); if (ui.hskips) toCard(); return; }
      if (d.hSkip !== undefined) { ui.hskips = true; ui.hskipAdd = d.hSkip; draw(); toCard(); return; }
      if (!canSkip) return;
      const L = (H.skip || []).slice();
      if (d.hUnskip !== undefined) {
        const s = L[Number(d.hUnskip)];
        if (!s || !confirm(`Check ${s.path}${s.sub ? " and the pages under it" : ""} again? It comes back into Site health straight away.`)) return;
        L.splice(Number(d.hUnskip), 1);
        await skipSave(L, "Checked again from now on");
        return;
      }
      let path, sub = false, reason = "";
      if (d.hSkipone) {
        const cut = d.hSkipone.lastIndexOf("|");
        path = d.hSkipone.slice(0, cut);
        reason = d.hSkipone.slice(cut + 1);
      } else {
        const box = skB.closest(".seo-sk");
        path = box?.querySelector("[data-sk-path]")?.value;
        sub = !!box?.querySelector("[data-sk-sub]")?.checked;
        reason = box?.querySelector("[data-sk-why]")?.value || "";
      }
      path = cleanPath(path);
      if (!path) { toast("Type the page's address, e.g. /members/", true); return; }
      if (skipKey(path) === "/") { toast("The home page can't be left out.", true); return; }
      if (L.some((s) => skipKey(s.path) === skipKey(path) && !!s.sub === sub)) { toast("It's already on the list."); return; }
      if (isPri(path) && !confirm(`${path} is a priority page. Stop checking it anyway? (Unstar it in Pages if it shouldn't be a priority.)`)) return;
      skB.disabled = true;
      L.push({ path, sub, reason, by: myName(c), at: new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date()) });
      await skipSave(L, sub ? "Those pages won't be checked" : "That page won't be checked");
      return;
    }
    if (e.target.closest("[data-open]")) return;   // seo.js opens the page panel
    // The number cards: open or close a card, open a row, or go to a view with its filters set
    const hk = e.target.closest("[data-h-kpi],[data-hk-x],[data-hk-go],[data-h-page],[data-h-do],[data-h-fixed],[data-h-code],[data-h-one],[data-h-new],[data-h-newx],[data-h-gonex],[data-h-grp],[data-h-more],[data-h-all],[data-h-mine]");
    if (hk && wrap.contains(hk)) {
      const d = hk.dataset;
      if (d.hGrp !== undefined) {
        ui.hgo = ui.hgo === d.hGrp ? "" : d.hGrp;
        draw();
        wrap.querySelector(`[data-h-grp="${d.hGrp}"]`)?.scrollIntoView({ block: "nearest" });
        return;
      }
      if (d.hAll !== undefined) { Object.assign(ui, { hsev: "all", hone: false, hnew: false, hmine: false, hcode: "", hpage: "" }); draw(); return; }
      if (d.hMore !== undefined) {
        Object.assign(ui, filtersOpen() ? { hmore: false, hstatus: "open", hgroup: "all", hsev: ui.hsev === "high" ? "high" : "all" } : { hmore: true });
        draw();
        return;
      }
      if (d.hkX !== undefined) {
        const inner = e.target.closest("button,a");
        if (inner && inner !== hk && hk.contains(inner)) return;
        ui.hkx = ui.hkx === d.hkX ? "" : d.hkX;
        draw();
        return;
      }
      if (d.hKpi !== undefined) { ui.hkpi = ui.hkpi === d.hKpi ? "" : d.hKpi; ui.hkx = ""; draw(); return; }
      if (d.hPage !== undefined) { ui.hpage = ""; draw(); return; }
      if (d.hCode !== undefined) { ui.hcode = ""; draw(); return; }
      if (d.hMine !== undefined) { ui.hmine = !ui.hmine; draw(); return; }
      if (d.hOne !== undefined) { ui.hone = !ui.hone; draw(); return; }
      if (d.hNewx !== undefined) { ui.hnew = false; draw(); return; }
      if (d.hGonex !== undefined) { ui.hgone = !ui.hgone; draw(); return; }
      if (d.hNew !== undefined) {
        Object.assign(ui, { hview: "issues", hstatus: "open", hsev: "all", hgroup: "all", hpage: "", hcode: "", hone: false, hnew: true, hkpi: "", hkx: "" });
        draw();
        wrap.querySelector(".seo-sh-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (d.hFixed !== undefined) { ui.hfix = !ui.hfix; draw(); return; }
      let o = {};
      if (d.hDo !== undefined) o = { view: "issues", code: d.hDo };
      else { try { o = JSON.parse(d.hkGo || "{}"); } catch { o = {}; } }
      ui.hview = o.view || "issues";
      if (ui.hview === "issues") Object.assign(ui, { hstatus: "open", hsev: o.sev || "all", hgroup: o.group || "all", hpage: o.page || "", hcode: o.code || "", hgo: o.code || "", hmore: false, hone: false, hnew: false, hmine: false });
      ui.hkpi = ""; ui.hkx = "";
      draw();
      wrap.querySelector(".seo-sh-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    
    if (await contentClick(e, c, ui, draw)) return;   // the Content view's buttons
    const t = e.target.closest("[data-h-view],[data-h-sev],[data-h-group],[data-h-status],[data-h-log],[data-h-ignore],[data-h-undo]");
    if (!t) return;
    const d = t.dataset;
    if (d.hView) { ui.hview = d.hView; draw(); return; }
    if (d.hSev) { ui.hsev = d.hSev; draw(); return; }
    if (d.hGroup) { ui.hgroup = d.hGroup; draw(); return; }
    if (d.hStatus) { ui.hstatus = d.hStatus; draw(); return; }
    const i = byId.get(d.hLog || d.hIgnore || d.hUndo);
    if (!i) return;
    if (d.hLog) {
      c.work.prefill = { url: i.path, title: ("Fixed: " + i.msg).slice(0, 200), type: LOG_TYPE[i.group] || "Technical" };
      c.setTab("log");
      return;
    }
    let note = "";
    if (d.hIgnore) {
      if (i.group === "wording") {
        const ok = await askAdOk(i.msg);
        if (!ok) return;
        note = adOkNote(ok);
      } else {
        note = prompt("Why ignore this? (optional)", "");
        if (note === null) return;
      }
    }
    t.disabled = true;
    try {
      await setStatus(c, i, d.hIgnore ? "ignored" : "open", note);
      toast(d.hIgnore ? "Ignored" : "Back on the list");
      draw();
      if (i.path !== "Whole site") checkNow(i.path, true);
    } catch (err) { t.disabled = false; toast(errText(err.message || err), true); }
  };

  // Enter or Space opens a row in a number card
  wrap.onkeydown = (e) => {
    const r = e.target.closest && e.target.closest("[data-hk-x]");
    if (r && wrap.contains(r) && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); r.click(); }
  };
  // Typing your own wording updates its "After" line straight away
  if (!wrap.dataset.hxWordIn) {
    wrap.dataset.hxWordIn = "1";
    wrap.addEventListener("input", (e) => {
      const x = e.target.closest && e.target.closest("[data-hx-wtext]");
      const ins = x && x.closest(".seo-hx-wp")?.querySelector(".seo-hx-after ins");
      if (ins) ins.textContent = x.value;
    });
  }
  draw();
  REDRAW = () => {   // after a check from the page panel: only if Site health is showing and nobody is typing
    const a = document.activeElement;
    if (wrap.isConnected && wrap.querySelector(".seo-sh-tabs")
      && !(a && wrap.contains(a) && a.matches("input:not([type=checkbox]),textarea"))) draw();
  };
  saveScore(scoreOf(H.pages.concat(H.site ? [H.site] : []).flatMap((p) => p.issues || [])));
  // Refresh on this tab: re-check the pages changed from here, so fixed issues drop off now
  if (c.work.recheckNow) { c.work.recheckNow = false; recheckPages(c, draw); }
}

/* ---------- styles ---------- */

const CSS = `
.seo-h-issue{padding:12px 14px;margin-bottom:8px;background:var(--card,#fff);border:1px solid var(--border,#e5e7eb);border-left:3px solid var(--tone,#94a3b8);border-radius:10px;font-size:13px}
.seo-h-issue.is-red{--tone:#dc2626}.seo-h-issue.is-amber{--tone:#d97706}
.seo-h-ihead{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:4px}
.seo-h-detail{margin-top:2px;word-break:break-word}
.seo-h-help summary{cursor:pointer;margin-top:6px;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-h-help p{margin:6px 0 0;padding:8px 10px;border-radius:8px;background:#f8fafc;line-height:1.45}
.seo-h-good{color:#16a34a;font-weight:600}.seo-h-ni{color:#d97706;font-weight:600}.seo-h-poor{color:#dc2626;font-weight:600}
.seo-h-plist{list-style:none;margin:0 0 8px;padding:0;font-size:13px}
.seo-h-plist li{padding:5px 0;border-top:1px solid var(--border,#e5e7eb)}
.seo-w-ta{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;resize:vertical}
.seo-hx-in{display:block;width:100%;max-width:640px;margin-top:4px;box-sizing:border-box;font-weight:400;text-transform:none;letter-spacing:0}
.seo-hx-sel{max-width:320px;min-width:0}
.seo-h-adv{margin-left:4px;white-space:nowrap}
.seo-h-try .seo-h-adv{display:inline-block;margin:6px 0 0}
.seo-h-issue .seo-fx.is-done{margin-top:10px}
.seo-hk-tiles .seo-kpi[data-h-kpi]{cursor:pointer;font:inherit;text-align:left;transition:transform .12s ease,box-shadow .12s ease,border-color .12s ease}
.seo-hk-tiles .seo-kpi[data-h-kpi]:hover{transform:translateY(-1px);box-shadow:0 6px 16px rgba(15,23,42,.08)}
.seo-hk-tiles .seo-kpi[data-h-kpi]:focus-visible{outline:2px solid var(--accent,#2563eb);outline-offset:2px}
.seo-hk-tiles .seo-kpi.is-on{border-color:var(--accent,#2563eb);box-shadow:0 0 0 3px rgba(37,99,235,.14)}
.seo-hk{border-color:#bfdbfe;box-shadow:0 8px 24px rgba(37,99,235,.07);animation:seoHkIn .18s ease-out}
@keyframes seoHkIn{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
.seo-hk-head{display:flex;align-items:flex-start;gap:10px;margin-bottom:2px}
.seo-hk-head h3{margin:0 0 2px}
.seo-hk-sum{margin:8px 0 10px;font-size:14px;line-height:1.6}
.seo-hk-split{display:flex;gap:2px;height:10px;margin:2px 0 8px;border-radius:6px;overflow:hidden;background:#f1f5f9}
.seo-hk-split i{display:block;min-width:6px}
.seo-hk-legend{display:flex;flex-wrap:wrap;gap:6px 16px;margin:0 0 14px;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-hk-legend i{display:inline-block;width:9px;height:9px;margin-right:6px;border-radius:3px;vertical-align:-1px}
.seo-hk-legend b{color:var(--text,#111827);margin-left:2px}
.seo-hk .is-green{background:#22c55e}.seo-hk .is-amber{background:#f59e0b}.seo-hk .is-red{background:#ef4444}.seo-hk .is-grey{background:#cbd5e1}
.seo-hk-bars{display:grid;gap:6px;max-width:560px;margin:0 0 14px}
.seo-hk-bar{display:grid;grid-template-columns:190px minmax(0,1fr) 34px;align-items:center;gap:10px;font-size:12.5px}
.seo-hk-bar b{height:8px;border-radius:5px;background:#f1f5f9;overflow:hidden}
.seo-hk-bar b i{display:block;height:100%;border-radius:5px;background:linear-gradient(90deg,#60a5fa,#2563eb)}
.seo-hk-bar em{font-style:normal;font-weight:600;text-align:right}
.seo-hk-t tbody tr.seo-hk-r{cursor:pointer;transition:background .1s}
.seo-hk-t tbody tr.seo-hk-r:hover{background:#f8fbff}
.seo-hk-t tbody tr.seo-hk-r.is-open{background:#eff6ff}
.seo-hk-t tbody tr.seo-hk-r:focus-visible{outline:2px solid var(--accent,#2563eb);outline-offset:-2px}
.seo-hk-car{display:inline-block;width:14px;font-style:normal;color:var(--text-muted,#6b7280)}
.seo-hk-t tr.seo-hk-xr td{white-space:normal;text-align:left;max-width:none;padding:12px 16px 14px 30px;background:#f8fbff;border-top:0}
.seo-hk-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px 16px;margin:0 0 10px;font-size:13px}
.seo-hk-stats small{display:block;font-size:11.5px;color:var(--text-muted,#6b7280)}
.seo-hk-h{margin:8px 0 4px;font-size:12px;font-weight:700;letter-spacing:.02em;color:var(--text-muted,#6b7280);text-transform:uppercase}
.seo-hk-il,.seo-hk-why{margin:0 0 6px;padding:0;list-style:none;font-size:13px;line-height:1.5}
.seo-hk-il li{padding:5px 0;border-top:1px solid var(--border,#e5e7eb)}
.seo-hk-il li:first-child{border-top:0}
.seo-hk-why li{margin:0 0 6px;padding:8px 10px;border-radius:8px;background:#fff;border:1px solid var(--border,#e5e7eb)}
.seo-hk-p{margin:0 0 6px;font-size:13px;line-height:1.5}
.seo-hk-help{margin:8px 0;padding:8px 12px;border-radius:8px;background:#fff;border:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-hk-help p{margin:4px 0 0;line-height:1.5}
.seo-hk-one{display:inline-block;padding:1px 8px;border-radius:999px;background:#f5f3ff;color:#6d28d9;font-size:11.5px;font-weight:600;white-space:nowrap}
.seo-hk-acts{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px}
.seo-hk-acts a.seo-btn{text-decoration:none}
.seo-hk-tip{margin-top:12px;padding:9px 12px;border-radius:8px;background:#fffbeb;border:1px solid #fde68a;font-size:13px;line-height:1.5}
.seo-hk-clear{border:0;background:none;padding:0 0 0 6px;cursor:pointer;font:inherit;color:inherit;opacity:.7}
.seo-hk-clear:hover{opacity:1}
@media (max-width:640px){.seo-hk-bar{grid-template-columns:120px minmax(0,1fr) 28px}.seo-hk-t tr.seo-hk-xr td{padding:10px 12px}}
.seo-hx-wp{padding:12px 0;border-top:1px solid var(--border,#e5e7eb);transition:opacity .15s}
.seo-hx-wp:first-of-type{border-top:0}
.seo-hx-wp.is-off{opacity:.55}
.seo-hx-won{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;cursor:pointer;margin-bottom:6px}
.seo-hx-wsent{margin:4px 0 8px;padding:8px 10px;border-radius:8px;background:#f8fafc;line-height:1.6}
.seo-hx-after{background:#f0fdf4;margin-top:8px}
.seo-sk-row{display:flex;align-items:center;gap:10px}
.seo-sk-row > div{flex:1;min-width:0;word-break:break-word}
.seo-sk-add{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:10px 0 4px;padding:10px 12px;border:1px dashed #cbd5e1;border-radius:10px;background:#f8fafc}
.seo-sk-add label{display:flex;align-items:center;gap:6px;font-size:13px}
.seo-sk-add input[data-sk-path]{min-width:260px}
.seo-sk-btn{white-space:nowrap}
.seo-sh-since{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;margin:0 0 12px;padding:10px 14px;border:1px solid #bfdbfe;border-radius:12px;background:#eff6ff;font-size:13px}
.seo-sh-since.is-bad{border-color:#fecaca;background:#fef2f2}
.seo-sh-sb{padding:3px 10px;border:1px solid transparent;border-radius:999px;background:#fff;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}
.seo-sh-sb.is-new{border-color:#fca5a5;color:#b91c1c}
.seo-sh-sb.is-gone{border-color:#86efac;color:#15803d}
.seo-sh-gl{flex-basis:100%;list-style:none;margin:4px 0 0;padding:0}
.seo-sh-gl li{padding:4px 0;border-top:1px solid #dbeafe}
.seo-sh-new{padding:1px 7px;border-radius:999px;background:#dc2626;color:#fff;font-size:10.5px;font-weight:700;letter-spacing:.02em}
.seo-sh-stake{margin-left:2px}

/* ---------- SEO → Site health: summary, tabs, Fixed today ---------- */
.seo-sh-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;margin:0 0 12px;font-size:13px;color:#64748b}
.seo-sh-link{padding:0;border:0;background:none;font:inherit;color:#0f766e;text-decoration:underline;text-underline-offset:2px;cursor:pointer}
.seo-sh-top{display:grid;grid-template-columns:230px minmax(0,1fr);gap:12px;margin-bottom:12px}
.seo-sh-box{background:#fff;border:1px solid #e5e7eb;border-radius:14px}
.seo-sh-score{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:16px;text-align:center}
.seo-sh-ring{width:108px;height:108px;flex:none}
.seo-sh-ring .bg{stroke:#f1f5f9}
.seo-sh-ring .fg{transition:stroke-dasharray .6s ease}
.seo-sh-ring.is-good .fg{stroke:#16a34a}.seo-sh-ring.is-ni .fg{stroke:#d97706}.seo-sh-ring.is-poor .fg{stroke:#dc2626}
.seo-sh-ring text{font-size:26px;font-weight:700;fill:#0f172a}
.seo-sh-word{font-size:15px;font-weight:700}
.seo-sh-word.is-good{color:#15803d}.seo-sh-word.is-ni{color:#b45309}.seo-sh-word.is-poor{color:#b91c1c}
.seo-sh-trend{margin-top:2px;font-size:12px;color:#64748b}
.seo-sh-todo{padding:12px 0 4px}
.seo-sh-todo h3{margin:0 14px 6px;font-size:14px}
.seo-sh-do{display:flex;align-items:center;gap:10px;padding:10px 14px;border-top:1px solid #f1f5f9}
.seo-sh-dt{flex:1;min-width:0;font-size:13.5px;font-weight:600;color:#0f172a}
.seo-sh-dt .seo-note{font-weight:400}
.seo-sh-do .seo-btn{flex:none;white-space:nowrap}
.seo-sh-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-bottom:16px}
.seo-sh-card{display:flex;flex-direction:column;align-items:flex-start;gap:3px;min-width:0;padding:12px 14px;border:1px solid #e5e7eb;border-radius:14px;
  background:#fff;font:inherit;text-align:left;cursor:pointer;transition:border-color .15s,box-shadow .15s,transform .15s}
.seo-sh-card:hover{border-color:#94a3b8;transform:translateY(-1px)}
.seo-sh-card:focus-visible{outline:2px solid #0f766e;outline-offset:2px}
.seo-sh-card.is-on{border-color:#0f766e;box-shadow:0 0 0 3px rgba(15,118,110,.14)}
.seo-sh-cl{font-size:12px;color:#64748b}
.seo-sh-cv{font-size:24px;font-weight:700;line-height:1.15;color:#0f172a}
.seo-sh-cv small{font-size:12px;font-weight:500;color:#64748b}
.seo-sh-cs{font-size:12px;color:#64748b}
.seo-sh-bar{display:flex;width:100%;height:6px;margin:4px 0 2px;border-radius:4px;overflow:hidden;background:#f1f5f9}
.seo-sh-bar i{display:block;min-width:0}
.seo-sh-bar .is-h{background:#ef4444}.seo-sh-bar .is-m{background:#f59e0b}.seo-sh-bar .is-l{background:#cbd5e1}
.seo-sh-tabs{display:flex;gap:2px;border-bottom:1px solid #e5e7eb;overflow-x:auto;scrollbar-width:none;scroll-margin-top:80px}
.seo-sh-tabs::-webkit-scrollbar{display:none}
.seo-sh-tab{flex:none;display:inline-flex;align-items:center;gap:6px;height:44px;margin-bottom:-1px;padding:0 14px;border:0;border-bottom:2px solid transparent;
  background:none;font:inherit;font-size:14px;font-weight:600;color:#64748b;white-space:nowrap;cursor:pointer}
.seo-sh-tab:hover{color:#0f172a}
.seo-sh-tab.is-on{color:#0f766e;border-bottom-color:#0f766e}
.seo-sh-tab:focus-visible{outline:2px solid #0f766e;outline-offset:-2px}
.seo-sh-n{min-width:20px;padding:0 6px;border-radius:999px;font-size:11px;font-weight:700;line-height:20px;text-align:center}
.seo-sh-n.is-red{background:#fee2e2;color:#b91c1c}.seo-sh-n.is-amber{background:#fef3c7;color:#92400e}
.seo-sh-note{margin:6px 0 12px;font-size:12px;color:#64748b;text-align:right}
.seo-sh-note:empty{display:none}
.seo-hg{margin-bottom:8px;border:1px solid #e5e7eb;border-radius:12px;background:#fff}
.seo-hg.is-open{border-color:#94a3b8}
.seo-hg-h{display:flex;align-items:center;gap:10px;width:100%;min-height:52px;padding:10px 14px;border:0;border-radius:12px;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer}
.seo-hg-h:hover{background:#f8fafc}
.seo-hg-h:focus-visible{outline:2px solid #0f766e;outline-offset:-2px}
.seo-hg-h .seo-w-pill{flex:none;min-width:58px;box-sizing:border-box;text-align:center}
.seo-hg-t{flex:1;min-width:0}
.seo-hg-t b{display:block;font-size:14px;font-weight:600;color:#0f172a}
.seo-hg-t small{display:block;margin-top:1px;font-size:12px;color:#64748b}
.seo-hg.is-open .seo-sh-chev{transform:rotate(180deg)}
.seo-hg-b{padding:0 10px 10px}
.seo-hg-b .seo-h-issue:last-child{margin-bottom:0}
.seo-hm summary{display:inline-block;list-style:none}
.seo-hm summary::-webkit-details-marker{display:none}
.seo-hm[open]{flex-basis:100%}
.seo-hm-b{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
@media (max-width:760px){.seo-hg-h{flex-wrap:wrap}.seo-hm,.seo-hm summary{width:100%;box-sizing:border-box;text-align:center}}
.seo-h-issue.is-done{--tone:#16a34a}
.seo-sh-donepill{padding:1px 8px;border-radius:999px;background:#dcfce7;color:#166534;font-size:11px;font-weight:700}
.seo-sh-fixed{margin-top:14px;border:1px solid #bbf7d0;border-radius:12px;background:#f0fdf4}
.seo-sh-fixed-h{display:flex;align-items:center;gap:10px;width:100%;padding:12px 14px;border:0;background:none;font:inherit;text-align:left;color:#14532d;cursor:pointer}
.seo-sh-fixed-h .seo-note{flex:1;min-width:0}
.seo-sh-tick{display:grid;place-items:center;width:24px;height:24px;flex:none;border-radius:50%;background:#16a34a;color:#fff;font-size:13px;font-weight:700}
.seo-sh-chev{transition:transform .15s}
.seo-sh-fixed.is-open .seo-sh-chev{transform:rotate(180deg)}
.seo-sh-fixed-list{padding:0 10px 10px}
.seo-sh-fixed-list .seo-h-issue{margin-bottom:6px}

/* Phones and narrow iPads */
@media (max-width:760px){
  .seo-sh-top{grid-template-columns:minmax(0,1fr)}
  .seo-sh-score{flex-direction:row;justify-content:flex-start;gap:14px;padding:12px 14px;text-align:left}
  .seo-sh-ring{width:68px;height:68px}
  .seo-sh-cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
  .seo-sh-card{padding:10px 12px}
  .seo-sh-cv{font-size:20px}
  .seo-sh-do{flex-wrap:wrap}
  .seo-sh-do .seo-btn{width:100%;min-height:40px}
  .seo-sh-note{text-align:left}
  .seo-h-issue{padding:12px}
  .seo-h-issue .seo-w-acts{display:flex;flex-direction:column;align-items:stretch;gap:6px}
  .seo-h-issue .seo-w-acts .seo-btn{width:100%;min-height:40px;margin:0}
  .seo-h-issue .seo-fx-bar{flex-wrap:wrap}
  .seo-h-issue .seo-fx-bar .seo-fx-b{flex:1 1 auto;min-height:40px;justify-content:center}
  .seo-sh-fixed-h{flex-wrap:wrap}
  .seo-sh-fixed-h .seo-note{flex-basis:100%;order:3}
}
`;

function injectCss() {
  if (document.getElementById("seo-health-css")) return;
  const s = document.createElement("style");
  s.id = "seo-health-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
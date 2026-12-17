// seo.js — SEO section, Phase 1: Overview + Pages
// Reads: seo_state/overview, seo_state/run, seo_pages (current build only)

// ⚠️ Make these match recall.js exactly (same Firebase version, same db instance)
import { db } from "./firebase-config.js";
import { doc, getDoc, collection, query, where, getDocs } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { loadWork, renderWorkTab, pagePanelExtras, logMarks, makeCan, titleOf } from "./seo-work.js";
import { renderTasks, myTaskCounts, peekMyTasks, pageTasks, pageTasksHtml } from "./seo-tasks.js";
import { renderClusters } from "./seo-clusters.js";
import { renderAdvisor } from "./seo-advisor.js";
import { drillHtml, loadWindows } from "./seo-drill.js";
import { compareHtml } from "./seo-compare.js";
import { mountSeoSite } from "./seo-site.js";
import { mountNewContent } from "./seo-post.js?v=9";
import { priorityCardHtml, panelPriorityHtml, starHtml, toggleStar, savePriorityDetails, isPriorityPath, prToast, priorityRows } from "./seo-priority.js";
import { renderAds, clearAds, loadAds, adsPageHtml, peekAds, adsTotals } from "./seo-ads.js";
import { loadLeads, peekLeads, clearLeads, leadsPageHtml, leadsTotals, leadsByPage, leadsNoPage, leadsRevenue, money } from "./seo-leads.js?v=3";
import { renderResults } from "./seo-results.js";
import { renderGbp, clearGbp, loadGbp, peekGbp, gbpTotals, gbpReplyCount } from "./seo-gbp.js";
import { renderSocial } from "./seo-social.js";
import { renderTeamReport } from "./seo-team.js";
import { trackSeoTime } from "./seo-activity.js";
import { loadTasks, tasksStale, clearTasks, workHtml, moverTag, extrasHtml } from "./seo-workcard.js";
const TABS = [
  { id: "overview", label: "Overview", group: "insights", icon: "dash", desc: "What changed and what to do next" },
  { id: "advisor", label: "Advisor", group: "insights", icon: "spark", desc: "Ask a question, get a plan" },
  { id: "pages", label: "Pages", group: "insights", icon: "files", desc: "Every page and its numbers" },
  { id: "keywords", label: "Keywords", group: "insights", icon: "key", desc: "What people search for" },
  { id: "audience", label: "Audience", group: "insights", icon: "users", desc: "Who visits, and from where" },
  { id: "website", label: "Website", group: "content", icon: "globe", desc: "Titles, descriptions and pages" },
  { id: "write", label: "New WebContent", group: "content", icon: "fileplus", desc: "Write a new page or blog post" },
  { id: "ads", label: "Ads", group: "channels", icon: "ad", desc: "Google Ads spend and enquiries" },
  { id: "gbp", label: "Google Business", group: "channels", icon: "pin", desc: "Profile views, calls and reviews" },
  { id: "social", label: "Social", group: "channels", icon: "share", desc: "Posts to plan and approve" },
  { id: "opps", label: "Tasks", group: "work", icon: "task", desc: "Who's doing what, and by when" },
  { id: "health", label: "Site health", group: "work", icon: "pulse", desc: "Problems to fix on the website" },
  { id: "results", label: "Results", group: "work", icon: "trophy", desc: "Did the changes work?" },
  { id: "log", label: "Change log", group: "work", icon: "history", desc: "Everything that was changed" },
  { id: "reports", label: "Reports", group: "admin", icon: "report", desc: "Team time and output", admin: true },
  { id: "settings", label: "Settings", group: "admin", icon: "sliders", desc: "Brand words, priorities and more", manage: true },
];

// The SEO menu's groups: each has its own colour (icon, soft background, text, border)
const NAV_GROUPS = [
  { id: "insights", label: "Insights", icon: "chart", c: "#0f6e56", soft: "#e1f5ee", ink: "#085041", line: "#9fe1cb" },
  { id: "content", label: "Content", icon: "pencil", c: "#534ab7", soft: "#eeedfe", ink: "#3c3489", line: "#cecbf6" },
  { id: "channels", label: "Channels", icon: "speaker", c: "#854f0b", soft: "#faeeda", ink: "#633806", line: "#fac775" },
  { id: "work", label: "Work", icon: "checklist", c: "#185fa5", soft: "#e6f1fb", ink: "#0c447c", line: "#b5d4f4" },
  { id: "admin", label: "Admin", icon: "shield", c: "#5f5e5a", soft: "#f1efe8", ink: "#444441", line: "#d3d1c7" },
];
const navVars = (g) => `--nc:${g.c};--ns:${g.soft};--ni:${g.ink};--nl:${g.line}`;

const NAV_ICONS = {
  chart: '<path d="M4 19h16"/><path d="M4 15l4-6 4 2 4-5 4 4"/>',
  pencil: '<path d="M4 20h4L18.5 9.5a2.8 2.8 0 0 0-4-4L4 16v4"/><path d="M13.5 6.5l4 4"/>',
  speaker: '<path d="M3 11v2a1 1 0 0 0 1 1h3l6 5V5L7 10H4a1 1 0 0 0-1 1z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/><path d="M19 6a8.5 8.5 0 0 1 0 12"/>',
  checklist: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>',
  shield: '<path d="M12 3l8 4v5c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V7z"/>',
  dash: '<rect x="4" y="4" width="6" height="8" rx="1"/><rect x="4" y="16" width="6" height="4" rx="1"/><rect x="14" y="12" width="6" height="8" rx="1"/><rect x="14" y="4" width="6" height="4" rx="1"/>',
  spark: '<path d="M12 3l1.9 4.6 4.6 1.9-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/><path d="M19 15l.8 2.2 2.2.8-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  files: '<path d="M15 3v4a1 1 0 0 0 1 1h4"/><path d="M18 17h-7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4l5 5v7a2 2 0 0 1-2 2z"/><path d="M16 17v2a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M10.85 12.15L19 4M18 5l2 2M15 8l2 2"/>',
  users: '<circle cx="9" cy="7" r="4"/><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2"/><path d="M16 3.13a4 4 0 0 1 0 7.75M21 21v-2a4 4 0 0 0-3-3.85"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M11.5 3a17 17 0 0 0 0 18M12.5 3a17 17 0 0 1 0 18"/>',
  fileplus: '<path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/><path d="M12 11v6M9 14h6"/>',
  ad: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 15v-4a2 2 0 0 1 4 0v4M7 13h4"/><path d="M17 9v6M17 12h-1.5a1.5 1.5 0 0 0 0 3H17"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  share: '<circle cx="6" cy="12" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8.7 10.7l6.6-3.4M8.7 13.3l6.6 3.4"/>',
  task: '<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="2"/><path d="M9 14l2 2 4-4"/>',
  pulse: '<path d="M3 12h4l3-8 4 16 3-8h4"/>',
  trophy: '<path d="M8 21h8M12 17v4"/><path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M5 9a2 2 0 0 1 0-4h2M19 9a2 2 0 0 0 0-4h-2"/>',
  history: '<path d="M12 8v4l2 2"/><path d="M3.05 11a9 9 0 1 1 .5 4M3 4v5h5"/>',
  report: '<path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="8" y="3" width="8" height="4" rx="1"/><path d="M9 17v-4M12 17v-6M15 17v-2"/>',
  sliders: '<path d="M4 6h8M16 6h4M4 12h2M10 12h10M4 18h11M19 18h1"/><circle cx="14" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  chev: '<path d="M6 9l6 6 6-6"/>',
};
const navIcon = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${NAV_ICONS[k] || ""}</svg>`;

const METRICS = {
  clicks:      { label: "Clicks",           fmt: (v) => fmtInt(v) },
  impressions: { label: "Impressions",      fmt: (v) => fmtInt(v) },
  ctr:         { label: "CTR",              fmt: (v) => fmtPct(v) },
  position:    { label: "Avg position",     fmt: (v) => fmtPos(v), invert: true },
  sessions:    { label: "Organic sessions", fmt: (v) => fmtInt(v) },
  bounce:      { label: "Bounce rate",      fmt: (v) => fmtB(v), invert: true },
  nonBrand:    { label: "Non-brand clicks", fmt: (v) => fmtInt(v), brand: true },
};

/* ---------- data (cached for the session; Refresh reloads) ---------- */

const cache = { data: null, pending: null };

async function loadData(force) {
  if (cache.data && !force) return cache.data;
  if (cache.pending) return cache.pending;
  cache.pending = (async () => {
    const [ovSnap, runSnap, engSnap] = await Promise.all([
      getDoc(doc(db, "seo_state", "overview")),
      getDoc(doc(db, "seo_state", "run")),
      getDoc(doc(db, "seo_state", "engagement")).catch(() => null),   // Seo12.gs: bounce rate by page and device
    ]);
    if (!ovSnap.exists()) throw new Error("No SEO data yet. Run runSeoNightly() in Apps Script.");
    const ov = ovSnap.data();
    const cols = ov.cols;
    const days = JSON.parse(ov.days).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));

    const snap = await getDocs(query(collection(db, "seo_pages"), where("build", "==", ov.build)));
    const pages = snap.docs.map((d) => {
      const p = { id: d.id, ...d.data() };
      p.dailyArr = typeof p.daily === "string" ? (p.daily ? p.daily.split(",").map(Number) : []) : null;
      p.dailyIArr = typeof p.dailyI === "string" ? (p.dailyI ? p.dailyI.split(",").map(Number) : []) : null;
      p.dailyPArr = typeof p.dailyP === "string" ? (p.dailyP ? p.dailyP.split(",").map((v) => Number(v) / 10) : []) : null;
      p.dClicks = p.m28.clicks - p.prev28.clicks;
      // positive = moved up (better)
      p.dPos = p.m28.position != null && p.prev28.position != null ? p.prev28.position - p.m28.position : null;
      return p;
    });

    let eng = null;
    try {
      if (engSnap && engSnap.exists() && engSnap.data().json) eng = { ...JSON.parse(engSnap.data().json), state: engSnap.data() };
    } catch (e) { console.warn("Engagement not read:", e); }
    for (const p of pages) p.eng = eng && eng.pages ? eng.pages[tkey(p.path)] || null : null;
    cache.data = { ov, days, pages, eng, run: runSnap.exists() ? runSnap.data() : null };
    return cache.data;
  })();
  try { return await cache.pending; } finally { cache.pending = null; }
}

/* ---------- helpers ---------- */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtInt = (n) => Math.round(n || 0).toLocaleString("en-AU");
const fmtPct = (r) => ((r || 0) * 100).toFixed(2) + "%";
const fmtPos = (p) => (p == null ? "—" : p.toFixed(1));

/* Bounce rate: visits from Google that left without engaging (GA4). [sessions, engaged, seconds…] → 0–1 */
const fmtB = (r) => (r == null ? "—" : Math.round(r * 100) + "%");
const fmtDur = (s) => (s == null || !isFinite(s) ? "—" : s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, "0")}s`);
const bRate = (a) => (a && a[0] ? 1 - a[1] / a[0] : null);
const bTone = (r) => (r == null ? "" : r <= 0.45 ? "good" : r <= 0.65 ? "ok" : "high");
// A page's bounce rate, last 28 days: from the engagement update, otherwise from the nightly numbers
const pageBounce = (p) => (p.eng && p.eng.c[0] ? bRate(p.eng.c) : p.m28.sessions ? 1 - (p.m28.engaged || 0) / p.m28.sessions : null);
const pageTime = (p) => (p.eng && p.eng.c[0] ? p.eng.c[2] / p.eng.c[0] : null);
const bChip = (r, n) => (r == null ? `<span class="seo-note">—</span>`
  : `<span class="seo-bnc is-${bTone(r)}"${n != null && n < 20 ? ' title="Fewer than 20 visits: not much to go on"' : ""}>${fmtB(r)}</span>`);

function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);

function addYears(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y + n, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) dt.setUTCDate(0);   // 29 Feb → 28 Feb
  return dt.toISOString().slice(0, 10);
}

const PRESETS = [
  ["7", "7 days"], ["28", "28 days"], ["90", "90 days"], ["thisMonth", "This month"], ["lastMonth", "Last month"],
  ["ytd", "This year"], ["12m", "12 months"], ["custom", "Custom"],
];

/** The chosen dates. end = last settled day; first / last = the data's first and last days */
function rangeOf(ui, end, first, last) {
  const clamp = (d) => (d < first ? first : d > last ? last : d);
  const L = new Date(last + "T00:00:00Z");
  let from, to = end;
  switch (ui.preset) {
    case "7": case "28": case "90": from = addDays(end, -(Number(ui.preset) - 1)); break;
    case "thisMonth": from = last.slice(0, 8) + "01"; to = last; break;
    case "lastMonth":
      from = new Date(Date.UTC(L.getUTCFullYear(), L.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
      to = new Date(Date.UTC(L.getUTCFullYear(), L.getUTCMonth(), 0)).toISOString().slice(0, 10);
      break;
    case "ytd": from = last.slice(0, 4) + "-01-01"; to = last; break;
    case "12m": from = addDays(addYears(end, -1), 1); break;
    default: from = ui.from || addDays(end, -27); to = ui.to || end;
  }
  from = clamp(from); to = clamp(to);
  if (from > to) [from, to] = [to, from];
  return { from, to, n: daysBetween(from, to) + 1 };
}

function compareOf(r, mode, first) {
  if (mode === "none") return null;
  let from, to;
  if (mode === "year") { from = addYears(r.from, -1); to = addYears(r.to, -1); }
  else { to = addDays(r.from, -1); from = addDays(to, -(r.n - 1)); }
  return { from, to, ok: from >= first, name: mode === "year" ? "Same time last year" : "Previous period" };
}

const autoGran = (n) => (n <= 45 ? "day" : n <= 400 ? "week" : "month");

/** Days, weeks (ending on the last day) or calendar months between two dates */
function buckets(from, to, gran) {
  const out = [];
  if (gran === "day") {
    for (let d = from; d <= to; d = addDays(d, 1)) out.push({ start: d, end: d });
  } else if (gran === "week") {
    for (let e = to; e >= from;) {
      const s = addDays(e, -6) < from ? from : addDays(e, -6);
      out.unshift({ start: s, end: e });
      e = addDays(s, -1);
    }
  } else {
    for (let s = from; s <= to;) {
      const [y, m] = s.split("-").map(Number);
      const me = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const e = me > to ? to : me;
      out.push({ start: s, end: e });
      s = addDays(e, 1);
    }
  }
  return out;
}

function bucketLabel(b, gran) {
  const len = daysBetween(b.start, b.end) + 1;
  const f = (iso, o) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { ...o, timeZone: "UTC" });
  if (gran === "day") return f(b.start, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  if (gran === "month") {
    const full = b.start.endsWith("-01") && addDays(b.end, 1).endsWith("-01");
    return f(b.start, { month: "long", year: "numeric" }) + (full ? "" : ` (${fmtDate(b.start, false)} – ${fmtDate(b.end, false)})`);
  }
  return `${fmtDate(b.start, false)} – ${fmtDate(b.end)}${len < 7 ? ` (${len} days)` : ""}`;
}

function fmtDate(iso, withYear = true) {
  return new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU",
    { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
}

/** Totals over [from, to]; position is impression-weighted. nonBrand is null unless every day has brand data. */
function sumRange(days, from, to) {
  const t = { clicks: 0, impressions: 0, posW: 0, posI: 0, sessions: 0, engaged: 0, conversions: 0, aiSessions: 0,
    brandClicks: 0, brandImpressions: 0, days: 0, brandDays: 0 };
  for (const d of days) {
    if (d.date < from || d.date > to) continue;
    t.days++;
    t.clicks += d.clicks; t.impressions += d.impressions;
    if (d.position != null && d.impressions) { t.posW += d.position * d.impressions; t.posI += d.impressions; }
    t.sessions += d.sessions; t.engaged += d.engaged; t.conversions += d.conversions; t.aiSessions += d.aiSessions;
    if (d.brandClicks != null) { t.brandClicks += d.brandClicks; t.brandImpressions += d.brandImpressions || 0; t.brandDays++; }
  }
  t.ctr = t.impressions ? t.clicks / t.impressions : 0;
  t.bounce = t.sessions ? 1 - t.engaged / t.sessions : null;
  t.position = t.posI ? t.posW / t.posI : null;
  t.nonBrand = t.days && t.brandDays === t.days ? t.clicks - t.brandClicks : null;
  t.brandShare = t.nonBrand != null && t.clicks ? t.brandClicks / t.clicks : null;
  return t;
}

/** Change chip. invert: lower is better (position). abs: show absolute difference instead of % */
// dir: the arrow shows which way the number moved (bounce rate). Otherwise it shows better or worse (position).
function delta(cur, prev, { invert = false, abs = false, digits = 1, dir = false } = {}) {
  if (cur == null || prev == null) return `<span class="seo-d flat">—</span>`;
  const diff = cur - prev;
  if (Math.abs(diff) < 1e-9) return `<span class="seo-d flat">no change</span>`;
  const good = invert ? diff < 0 : diff > 0;
  const arrow = (dir ? diff > 0 : good) ? "▲" : "▼";
  const txt = abs ? Math.abs(diff).toFixed(digits) : prev ? Math.abs((diff / prev) * 100).toFixed(0) + "%" : "new";
  return `<span class="seo-d ${good ? "up" : "down"}">${arrow} ${txt}</span>`;
}

// Copies text when navigator.clipboard isn't available (older iPads, non-https)
function fallbackCopy(txt) {
  const ta = document.createElement("textarea");
  ta.value = txt;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
}

function sparkline(vals, w = 84, h = 22) {
  const max = Math.max(1, ...vals);
  const step = w / Math.max(1, vals.length - 1);
  const pts = vals.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(" ");
  return `<svg class="seo-spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`;
}

function bars(vals, labels, w = 400, h = 120) {
  const max = Math.max(1, ...vals);
  const bw = w / vals.length;
  return `<svg viewBox="0 0 ${w} ${h + 18}" class="seo-bars">${vals.map((v, i) => {
    const bh = (v / max) * (h - 4);
    return `<g><title>${esc(labels[i])}: ${fmtInt(v)} clicks</title>
      <rect x="${(i * bw + 2).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${(bw - 4).toFixed(1)}" height="${bh.toFixed(1)}" rx="2"/></g>`;
  }).join("")}
  <text x="0" y="${h + 14}">${esc(labels[0])}</text><text x="${w}" y="${h + 14}" text-anchor="end">${esc(labels[labels.length - 1])}</text></svg>`;
}

/** Line chart. points: [{ start, end, label, v }]. cmp: [{ label, v }] (same length) or null */
// multi: more lines [{ label, color, pts: [{ v }] }]; color / name: the main line's colour and name (for pages)
function lineChart(points, { invert = false, fmt = fmtInt, marks = [], cmp = null, freshAfter = "", gran = "week", multi = null, color = "", name = "", labels = false } = {}) {
  const W = 820, H = 240, L = 52, R = 12, T = labels ? 24 : 12, B = 28;   // more room at the top for the numbers
  const w = W - L - R, h = H - T - B;
  const vals = points.concat(cmp || [], ...(multi || []).map((s) => s.pts)).map((p) => p.v).filter((v) => v != null);
  if (!vals.length) return `<div class="seo-empty">No data for these dates</div>`;
  let min = Math.min(...vals), max = Math.max(...vals);
  if (!invert) min = Math.min(0, min);
  if (max === min) max = min + 1;
  const n = points.length;
  const x = (i) => L + (n === 1 ? w / 2 : (i / (n - 1)) * w);
  const y = (v) => T + (invert ? (v - min) / (max - min) : 1 - (v - min) / (max - min)) * h;
  const path = (arr) => {
    let d = "", pen = false;
    arr.forEach((p, i) => {
      if (p.v == null) { pen = false; return; }
      d += (pen ? "L" : "M") + x(i).toFixed(1) + "," + y(p.v).toFixed(1);
      pen = true;
    });
    return d;
  };

  const grid = [0, 1, 2, 3, 4].map((k) => {
    const v = min + ((max - min) * k) / 4;
    return `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="seo-grid"/>
      <text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${esc(fmt(v))}</text>`;
  }).join("");

  // About 7 labels along the bottom, whatever the length
  const every = Math.max(1, Math.ceil(n / 7));
  const xl = points.map((p, i) => {
    if (i % every) return "";
    const d = new Date(p.start + "T00:00:00Z");
    const t = gran === "month"
      ? d.toLocaleDateString("en-AU", { month: "short", year: "2-digit", timeZone: "UTC" })
      : d.toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
    return `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : "middle"}">${esc(t)}</text>`;
  }).join("");

  const step = n > 1 ? w / (n - 1) : w;

  // Days Search Console is still settling (after the last complete day)
  const fi = freshAfter ? points.findIndex((p) => p.end > freshAfter) : -1;
  const fx = fi >= 0 ? Math.max(L, x(fi) - step / 2) : 0;
  const fresh = fi >= 0
    ? `<rect class="seo-fresh" x="${fx.toFixed(1)}" y="${T}" width="${(W - R - fx).toFixed(1)}" height="${h}"><title>Search Console may still update these days</title></rect>`
    : "";

  const dotStyle = color ? ` style="fill:${color}"` : "";
  const dots = n <= 62 && !(multi && multi.length) ? points.map((p, i) => (p.v == null ? ""
    : `<circle class="seo-dot" cx="${x(i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="${n <= 31 ? 2.5 : 1.8}"${dotStyle}/>`)).join("") : "";
  const more = (multi || []).map((s) => `<path d="${path(s.pts)}" class="seo-line" style="stroke:${s.color}"/>`).join("");

  const hits = points.map((p, i) => {
    const c = cmp && cmp[i];
    const val = (v) => (v == null ? "—" : fmt(v));
    const tip = multi && multi.length
      ? [p.label, `${name}: ${val(p.v)}`, ...multi.map((s) => `${s.label}: ${val(s.pts[i]?.v)}`)].join("\n")
      : `${p.label}${name ? ` · ${name}` : ""}: ${val(p.v)}` + (c ? `\n${c.label}: ${val(c.v)}` : "");
    return `<rect x="${(x(i) - step / 2).toFixed(1)}" y="${T}" width="${step.toFixed(1)}" height="${h}" fill="transparent"><title>${esc(tip)}</title></rect>`;
  }).join("");

  // Change log marks. A mark can carry its own colour (its page's line on the Pages chart)
  const byIdx = {};
  for (const mk of marks) {
    const i = points.findIndex((p) => mk.date >= p.start && mk.date <= p.end);
    if (i >= 0) (byIdx[i] = byIdx[i] || []).push(mk);
  }
  const mks = Object.entries(byIdx).map(([i, list]) => {
    const xx = x(+i).toFixed(1);
    const cols = [...new Set(list.map((m) => m.color || ""))];
    const col = cols.length === 1 && cols[0] ? cols[0] : "";
    return `<g class="seo-mark"><line x1="${xx}" x2="${xx}" y1="${T}" y2="${T + h}"${col ? ` style="stroke:${col}"` : ""}/>
      <circle cx="${xx}" cy="${T + 5}" r="${list.length > 1 ? 6 : 5}"${col ? ` style="fill:${col}"` : ""}/><title>${esc(list.map((m) => m.title).join("\n"))}</title></g>`;
  }).join("");

  // Numbers on the chart: each line's peaks (highest first, skipping any that would overlap) and its latest point.
  // With 14 points or fewer, every point. "Peak" means highest on screen, so for position it's the best (lowest) number.
  const placed = [];
  const labelLine = (arr, col) => {
    const P = arr.map((p, i) => (p.v == null ? null : { i, v: p.v, X: x(i), Y: y(p.v) }));
    const real = P.filter(Boolean);
    if (!real.length) return;
    let pick;
    if (n <= 14) pick = real;
    else {
      pick = real.filter((p) => {
        const a = P[p.i - 1], b = P[p.i + 1];
        return (!a || p.Y <= a.Y) && (!b || p.Y <= b.Y) && ((a && p.Y < a.Y) || (b && p.Y < b.Y));
      });
      const last = real[real.length - 1];
      if (!pick.includes(last)) pick.push(last);
    }
    pick.sort((p, q) => p.Y - q.Y);
    let count = 0;
    for (const p of pick) {
      if (count >= 10 && n > 14) break;
      if (placed.some((o) => Math.abs(o.X - p.X) < 28 && Math.abs(o.Y - p.Y) < 16)) continue;
      placed.push({ X: p.X, Y: p.Y, txt: fmt(p.v), col });
      count++;
    }
  };
  if (labels) {
    labelLine(points, color || "var(--accent,#2563eb)");
    (multi || []).forEach((s) => labelLine(s.pts, s.color));
  }
  const vlabs = placed.map((l) => `<text class="seo-vlab" x="${l.X.toFixed(1)}" y="${Math.max(T - 6, l.Y - 8).toFixed(1)}" text-anchor="middle" style="fill:${l.col}">${esc(l.txt)}</text>`).join("");

  return `<svg viewBox="0 0 ${W} ${H}">${fresh}${grid}${xl}${cmp ? `<path d="${path(cmp)}" class="seo-line-cmp"/>` : ""}${more}<path d="${path(points)}" class="seo-line"${color ? ` style="stroke:${color}"` : ""}/>${dots}${vlabs}${hits}${mks}</svg>`;
}


/* ---------- the Trend card's pages ---------- */

const TCOLORS = ["#2563eb", "#16a34a", "#ea580c", "#9333ea", "#db2777", "#0891b2"];
const TMAX = 6;
const PAGE_METRICS = ["clicks", "impressions", "ctr", "position"];
// A page's address for matching: no website address in front, no ?query or #part, no end slash, lower case
const tkey = (p) => {
  let s = String(p || "").trim().replace(/^https?:\/\/[^/]+/i, "").split("#")[0].split("?")[0];
  try { s = decodeURIComponent(s); } catch { /* as is */ }
  if (!s.startsWith("/")) s = "/" + s;
  return s.replace(/\/+$/, "").toLowerCase() || "/";
};
const shortT = (s, n = 34) => (String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s));

/** Clicks, impressions, CTR or position for some pages over [from, to], from their daily numbers */
function pageVal(pgs, from, to, metric) {
  let c = 0, i = 0, pw = 0;
  for (const p of pgs) {
    if (!Array.isArray(p.dailyArr) || !p.dailyFrom) continue;
    const i0 = Math.max(0, daysBetween(p.dailyFrom, from)), i1 = daysBetween(p.dailyFrom, to);
    for (let d = i0; d <= i1; d++) {
      c += p.dailyArr[d] || 0;
      const imp = p.dailyIArr ? p.dailyIArr[d] || 0 : 0;
      i += imp;
      if (p.dailyPArr && imp) pw += (p.dailyPArr[d] || 0) * imp;
    }
  }
  if (metric === "clicks") return c;
  if (metric === "impressions") return i;
  if (metric === "ctr") return i ? c / i : null;
  return i ? pw / i : null;
}

/* ---------- styles ---------- */

const CSS = `
.seo{padding:4px 0 40px}
.seo-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px}
.seo-head h1{margin:0;font-size:22px}
.seo-meta{color:var(--text-muted,#6b7280);font-size:13px;flex:1}
.seo-btn{border:1px solid var(--border,#e5e7eb);background:var(--card,#fff);color:inherit;border-radius:8px;padding:6px 12px;cursor:pointer;font:inherit;font-size:13px}
.seo-btn.on{background:var(--accent,#2563eb);border-color:var(--accent,#2563eb);color:#fff}
.seo-nav{position:relative;display:flex;flex-wrap:wrap;gap:8px;margin:0 0 18px;padding-bottom:14px;border-bottom:1px solid var(--border,#e5e7eb)}
.seo-nav-g{display:flex;align-items:center;gap:10px;min-height:52px;padding:7px 12px 7px 7px;border:1px solid transparent;border-radius:14px;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer;transition:background-color .15s,border-color .15s,box-shadow .15s}
.seo-nav-g:hover{background:#f8fafc;border-color:#e5e7eb}
.seo-nav-g.is-on{background:var(--ns);border-color:var(--nl)}
.seo-nav-g.is-open{background:#fff;border-color:#cbd5e1;box-shadow:0 6px 18px -10px rgba(15,23,42,.35)}
.seo-nav-g:focus-visible,.seo-nav-tile:focus-visible{outline:2px solid var(--nc);outline-offset:2px}
.seo-nav-ic{position:relative;display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:10px;background:var(--ns);color:var(--nc);transition:background-color .15s,color .15s}
.seo-nav-ic svg{width:19px;height:19px}
.seo-nav-g.is-on .seo-nav-ic,.seo-nav-tile.is-on .seo-nav-ic{background:var(--nc);color:#fff}
.seo-nav-dot{position:absolute;top:-3px;right:-3px;width:10px;height:10px;border-radius:50%;background:#dc2626;box-shadow:0 0 0 2px #fff}
.seo-nav-t{display:flex;flex-direction:column;min-width:0;line-height:1.25}
.seo-nav-t b{font-size:14px;font-weight:600;color:#0f172a}
.seo-nav-t small{font-size:12px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.seo-nav-g.is-on .seo-nav-t small{color:var(--ni);font-weight:600}
.seo-nav-car{display:flex;margin-left:2px;color:#94a3b8;transition:transform .15s}
.seo-nav-car svg{width:16px;height:16px}
.seo-nav-g.is-open .seo-nav-car{transform:rotate(180deg)}
.seo-nav-menu{position:absolute;z-index:50;width:340px;max-width:calc(100vw - 24px);display:grid;gap:2px;padding:8px;background:#fff;border:1px solid #e2e8f0;border-radius:16px;box-shadow:0 18px 40px -12px rgba(15,23,42,.28),0 2px 6px rgba(15,23,42,.06);animation:seoNavIn .14s ease-out}
@keyframes seoNavIn{from{opacity:0;transform:translateY(-4px)}}
.seo-nav-tile{display:flex;align-items:center;gap:12px;width:100%;padding:9px 10px;border:0;border-radius:10px;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer}
.seo-nav-tile:hover{background:#f8fafc}
.seo-nav-tile.is-on{background:var(--ns)}
.seo-nav-tile .seo-nav-ic{width:34px;height:34px}
.seo-nav-tile .seo-nav-t{flex:1}
.seo-nav-tile .seo-nav-t b{font-size:13.5px}
.seo-nav-tile .seo-nav-t small{white-space:normal}
.seo-nav-n{min-width:20px;height:20px;padding:0 6px;box-sizing:border-box;border-radius:999px;background:#dc2626;color:#fff;font-size:11px;font-weight:700;line-height:20px;text-align:center}
@media (max-width:640px){.seo-nav-g{flex:1 1 calc(50% - 4px);min-width:0}.seo-nav-menu{left:0 !important;right:0;width:auto;max-width:none}}
@media (prefers-reduced-motion:reduce){.seo-nav-menu{animation:none}.seo-nav-g,.seo-nav-ic,.seo-nav-car{transition:none}}
.seo-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.seo-row .seo-sp{flex:1}
.seo-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-bottom:16px}
.seo-kpi,.seo-card{background:var(--card,#fff);border:1px solid var(--border,#e5e7eb);border-radius:10px}
.seo-kpi{padding:12px}
button.seo-kpi{display:block;width:100%;font:inherit;color:inherit;text-align:left;cursor:pointer;transition:border-color .15s,box-shadow .15s}
button.seo-kpi:hover{border-color:#93c5fd}
button.seo-kpi.is-on{border-color:var(--accent,#2563eb);box-shadow:0 0 0 1px var(--accent,#2563eb)}
.seo-kpi .l{font-size:12px;color:var(--text-muted,#6b7280)}
.seo-kpi .v{font-size:22px;font-weight:600;margin:4px 0}
.seo-kpi .p{font-size:11px;color:var(--text-muted,#6b7280)}
.seo-d{font-size:12px;font-weight:600}
.seo-d.up{color:#16a34a}.seo-d.down{color:#dc2626}.seo-d.flat{color:var(--text-muted,#6b7280);font-weight:400}
.seo-card{padding:14px;margin-bottom:16px}
.seo-card h3{margin:0 0 10px;font-size:15px}
.seo-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px}
.seo-list{list-style:none;margin:0;padding:0}
.seo-list li{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:7px 0;border-top:1px solid var(--border,#e5e7eb);cursor:pointer;font-size:13px}
.seo-list li:first-child{border-top:0}
.seo-list li:hover .seo-path{text-decoration:underline}
.seo-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.seo-movers li{align-items:flex-start}
.seo-movers .seo-path small{display:block;font-size:11.5px;color:var(--text-muted,#6b7280);overflow:hidden;text-overflow:ellipsis}
.seo-mv-n{white-space:nowrap}
.seo-card h3 small{font-weight:400;margin-left:4px}
.seo-wc{background:#fbfdff}
.seo-wc-list{list-style:none;margin:0;padding:0;font-size:13.5px;line-height:1.5}
.seo-wc-list li{position:relative;padding:6px 0 6px 22px;border-top:1px solid var(--border,#e5e7eb)}
.seo-wc-list li:first-child{border-top:0}
.seo-wc-list li::before{position:absolute;left:3px;top:7px;font-size:11px;font-weight:700}
.seo-wc-list li.is-up::before{content:"▲";color:#16a34a}
.seo-wc-list li.is-down::before{content:"▼";color:#dc2626}
.seo-wc-list li.is-flat::before{content:"•";color:#94a3b8}
.seo-wc-list li.is-note::before{content:"✎";color:#d97706}
.seo-chart svg{width:100%;height:auto;display:block}
.seo-chart text,.seo-bars text{font-size:11px;fill:var(--text-muted,#6b7280)}
.seo-grid{stroke:var(--border,#e5e7eb);stroke-width:1}
.seo-line{fill:none;stroke:var(--accent,#2563eb);stroke-width:2}
.seo-line-cmp{fill:none;stroke:#94a3b8;stroke-width:1.5;stroke-dasharray:5 4}
.seo-dot{fill:var(--accent,#2563eb)}
.seo-chart text.seo-vlab{font-size:11px;font-weight:700;paint-order:stroke;stroke:var(--card,#fff);stroke-width:3px;stroke-linejoin:round;pointer-events:none}
.seo-fresh{fill:#f1f5f9}
.seo-range{gap:6px}
.seo-range label{display:flex;align-items:center;gap:6px}
.seo-date,.seo-select{min-width:0;padding:5px 8px}
.seo-btn:disabled{opacity:.45;cursor:not-allowed}
.seo-legend{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--text-muted,#6b7280);margin-top:6px}
.seo-legend span{display:inline-block;width:22px;height:0;border-top:2px solid var(--accent,#2563eb);margin-left:10px}
.seo-legend span:first-child{margin-left:0}
.seo-legend .is-cmp{border-top:2px dashed #94a3b8}
.seo-seg{display:inline-flex;gap:3px;padding:3px;border-radius:10px;background:#f1f5f9}
.seo-seg button{border:0;background:none;padding:5px 12px;border-radius:8px;font:inherit;font-size:13px;cursor:pointer;color:inherit}
.seo-seg button.on{background:var(--card,#fff);box-shadow:0 1px 2px rgba(0,0,0,.08);font-weight:600}
.seo-tp{margin:0 0 10px;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:#fafbfc}
.seo-tp-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.seo-tp-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 4px 3px 10px;border:1px solid var(--border,#e5e7eb);border-radius:999px;background:var(--card,#fff);font-size:12.5px}
.seo-tp-chip i{width:10px;height:10px;border-radius:50%}
.seo-tp-chip button{border:0;background:none;padding:0 6px;font-size:15px;line-height:1;cursor:pointer;color:var(--text-muted,#6b7280)}
.seo-tp-chip button:hover{color:#dc2626}
.seo-tp-combo{position:relative}
.seo-tp-msg{margin:0 0 8px;padding:8px 12px;border-radius:8px;background:#eff6ff;border:1px solid #bfdbfe;font-size:13px}
.seo-tp-nochart{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:200px;padding:20px;
  border:1px dashed var(--border,#e5e7eb);border-radius:10px;text-align:center;font-size:13.5px;color:var(--text-muted,#6b7280);line-height:1.6}
.seo-tp-nochart b{color:var(--text,#1e293b)}
.seo-tp-add{min-width:280px;padding:6px 12px;border-radius:999px}
.seo-tp-add:focus{outline:none;border-color:var(--accent,#2563eb);box-shadow:0 0 0 3px rgba(37,99,235,.15)}
.seo-tp-res{display:none;position:absolute;left:0;top:calc(100% + 6px);z-index:30;width:min(460px,90vw);max-height:360px;overflow:auto;
  padding:6px;border:1px solid var(--border,#e5e7eb);border-radius:12px;background:var(--card,#fff);box-shadow:0 12px 32px rgba(15,23,42,.14)}
.seo-tp-combo:focus-within .seo-tp-res{display:block}
.seo-tp-src{padding:4px 8px 6px;font-size:11.5px;color:var(--text-muted,#6b7280)}
.seo-tp-opt{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:1px 10px;width:100%;padding:8px 10px;border:0;border-radius:8px;
  background:none;font:inherit;text-align:left;cursor:pointer;color:inherit}
.seo-tp-opt:hover,.seo-tp-opt.is-on{background:#eff6ff}
.seo-tp-opt .t{font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-tp-opt .n{font-size:12px;color:var(--text-muted,#6b7280);white-space:nowrap;align-self:center}
.seo-tp-opt .p{grid-column:1 / -1;font-size:11.5px;color:var(--text-muted,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-tp-star{color:#f59e0b;font-weight:400;margin-right:4px}
.seo-tp-empty,.seo-tp-more{padding:10px;font-size:12.5px;color:var(--text-muted,#6b7280)}
.seo-tp-more{border-top:1px solid var(--border,#e5e7eb);margin-top:4px}
.seo-bars{width:100%;height:auto}
.seo-bars rect{fill:var(--accent,#2563eb);opacity:.8}
.seo-spark{color:var(--accent,#2563eb);vertical-align:middle}
.seo-table-wrap{overflow:auto;max-height:70vh;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff)}
.seo-table{width:100%;border-collapse:collapse;font-size:13px}
.seo-table th{position:sticky;top:0;z-index:1;background:var(--card,#fff);text-align:right;padding:8px 10px;border-bottom:1px solid var(--border,#e5e7eb);white-space:nowrap;cursor:pointer;user-select:none;font-weight:600}
.seo-table th.on{color:var(--accent,#2563eb)}
.seo-table td{text-align:right;padding:7px 10px;border-top:1px solid var(--border,#e5e7eb);white-space:nowrap}
.seo-table th:first-child,.seo-table td:first-child{text-align:left;max-width:380px}
.seo-table tbody tr{cursor:pointer}
.seo-table tbody tr:hover{background:rgba(37,99,235,.05)}
.seo-input{border:1px solid var(--border,#e5e7eb);border-radius:8px;padding:6px 10px;font:inherit;font-size:13px;min-width:240px;background:var(--card,#fff);color:inherit}
.seo-check{font-size:13px;display:flex;align-items:center;gap:6px}
.seo-empty{padding:40px;text-align:center;color:var(--text-muted,#6b7280)}
.seo-err{color:#dc2626}
.seo-warn{background:#fef3c7;border:1px solid #fcd34d;color:#78350f;border-radius:8px;padding:8px 12px;margin-bottom:12px;font-size:13px}
.seo-note{font-size:12px;color:var(--text-muted,#6b7280)}
.seo-panel{position:fixed;top:0;right:0;bottom:0;width:min(460px,100vw);background:var(--card,#fff);border-left:1px solid var(--border,#e5e7eb);box-shadow:-8px 0 24px rgba(0,0,0,.08);z-index:1000;overflow:auto;padding:18px}
.seo-panel[hidden]{display:none}
.seo-panel h2{font-size:16px;margin:0 0 4px;word-break:break-all}
.seo-panel .x{float:right}
.seo-kv{width:100%;border-collapse:collapse;font-size:13px;margin:12px 0}
.seo-kv th,.seo-kv td{padding:6px 4px;border-top:1px solid var(--border,#e5e7eb);text-align:right}
.seo-kv th:first-child,.seo-kv td:first-child{text-align:left;font-weight:400;color:var(--text-muted,#6b7280)}
.seo-ad-panel{margin:14px 0 0;padding:10px 12px;border:1px solid #c7d2fe;border-radius:10px;background:#f8faff}
.seo-ad-panel .seo-kv{margin:8px 0 0}
.seo-ld-panel{margin:14px 0 0;padding:10px 12px;border:1px solid #bbf7d0;border-radius:10px;background:#f0fdf4}
.seo-ld-panel .seo-kv{margin:8px 0 0}
`;

function injectCss() {
  if (document.getElementById("seo-css")) return;
  const s = document.createElement("style");
  s.id = "seo-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

/* ---------- page ---------- */

export async function mountSeo(el, opts = {}) {
  const { param } = opts;
  injectCss();

  const can = makeCan(opts);
  trackSeoTime(opts.staff);   // time in the SEO section, for Reports
  const isAdmin = opts.isAdmin === true || /^admin$/i.test(String(opts.staff?.role || opts.staff?.staffRole || ""));
  const seoAll = can("menu.seo");
  const socialOk = can("social.plan") || can("social.approve");
  const tabs = (seoAll ? TABS.filter((t) => !t.manage || can("seo.manage")) : TABS.filter((t) => t.id === "social"))
    .filter((t) => t.id !== "social" || socialOk)
    .filter((t) => !t.admin || isAdmin);
  let work = null;
  const [rawTab, ...paramRest] = String(param || "").split("/");
  const param0 = rawTab === "tasks" ? "opps" : rawTab;            // #/seo/tasks (Start of Day, emails) is the Tasks tab
  let tasksParam = param0 === "opps" ? paramRest.slice(0, 2) : []; // #/seo/tasks/review/2026-12-15
  let tab = tabs.some((t) => t.id === param0) ? param0 : seoAll ? "overview" : "social";
  let siteParam = tab === "website" ? paramRest.join("/") : "";   // which page the Website tab opens
  let writeParam = tab === "write" ? paramRest.join("/") : "";    // "new": a draft from the Advisor
  const ui = { preset: "28", from: "", to: "", compare: "prev", gran: "auto", metric: "clicks",
    sortKey: "clicks", sortDir: -1, filter: "", hideZero: true, limit: 100, pview: "table", kpi: "", drtab: "", drOpen: "" };
  let W = null;          // the Overview drill-downs (seo_windows), loaded the first time a card is opened
  let wForce = false;
  const OV_KEY = "dm.seo.overview";
  try {
    const s = JSON.parse(sessionStorage.getItem(OV_KEY) || "{}") || {};
    ["preset", "from", "to", "compare", "gran", "metric"].forEach((k) => { if (typeof s[k] === "string") ui[k] = s[k]; });
  } catch { /* private mode */ }
  const saveOv = () => {
    try {
      sessionStorage.setItem(OV_KEY, JSON.stringify({ preset: ui.preset, from: ui.from, to: ui.to,
        compare: ui.compare, gran: ui.gran, metric: ui.metric }));
    } catch { /* private mode */ }
  };
  // The Trend card: whole site or pages, which pages, separate lines or combined (remembered on this device)
  const TR_KEY = "dm.seo.trend";
  try {
    const s = JSON.parse(localStorage.getItem(TR_KEY) || "{}") || {};
    ui.tshow = s.tshow === "pages" ? "pages" : "site";
    ui.tpages = Array.isArray(s.tpages) ? s.tpages.filter((x) => typeof x === "string").slice(0, TMAX) : [];
    ui.tmode = s.tmode === "sum" ? "sum" : "sep";
    ui.tnum = s.tnum !== false;   // numbers on the chart: on unless turned off
  } catch { ui.tshow = "site"; ui.tpages = []; ui.tmode = "sep"; ui.tnum = true; }
  const saveTr = () => { try { localStorage.setItem(TR_KEY, JSON.stringify({ tshow: ui.tshow, tpages: ui.tpages, tmode: ui.tmode, tnum: ui.tnum })); } catch { /* private mode */ } };
  // The page search in the Trend card: every WordPress page and post, plus any page Google knows
  let tpActive = 0, tpLast = [];
  const tpAll = () => {
    const m = new Map();
    const typeName = (t) => (!t || t === "page" ? "Page" : t === "post" ? "Blog post" : String(t).replace(/[-_]/g, " ").replace(/^./, (ch) => ch.toUpperCase()));
    (work?.wp?.pages || []).forEach((p) => {
      const raw = p && (p.path || p.url || p.link);
      if (!raw) return;
      const path = String(raw).replace(/^https?:\/\/[^/]+/i, "") || "/";
      m.set(tkey(path), { path, title: p.title || titleOf(work, data, path), type: typeName(p.type), clicks: 0 });
    });
    data.pages.forEach((p) => {
      const k = tkey(p.path);
      const x = m.get(k);
      if (x) { x.clicks += p.m28.clicks; x.path = p.path; }   // use Google's version of the address
      else if (p.m28.impressions > 0) m.set(k, { path: p.path, title: titleOf(work, data, p.path), type: "Page", clicks: p.m28.clicks });
    });
    return [...m.values()];
  };
  const tpResults = (q) => {
    const chosen = new Set(ui.tpages.map(tkey));
    const ws = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    const all = tpAll();
    const hits = all.filter((x) => !chosen.has(tkey(x.path)) && ws.every((w) => (x.title + " " + x.path).toLowerCase().includes(w)))
      .sort((a, b) => b.clicks - a.clicks || a.title.localeCompare(b.title));
    tpLast = hits.slice(0, 8);
    if (tpActive >= tpLast.length) tpActive = Math.max(0, tpLast.length - 1);
    if (!tpLast.length) return `<div class="seo-tp-empty">No pages match “${esc(q)}”.</div>`;
    return `<div class="seo-tp-src">${ws.length ? `${fmtInt(hits.length)} match${hits.length === 1 ? "" : "es"}` : `${fmtInt(all.length)} pages from WordPress and Google · busiest first`}</div>` +
      tpLast.map((x, i) => `<button type="button" class="seo-tp-opt${i === tpActive ? " is-on" : ""}" role="option" aria-selected="${i === tpActive}" data-tpick="${esc(x.path)}">
        <span class="t">${isPriorityPath(work, x.path) ? `<b class="seo-tp-star">★</b>` : ""}${esc(x.title)}</span>
        <span class="n">${x.clicks ? `${fmtInt(x.clicks)} clicks` : esc(x.type)}</span>
        <span class="p">${esc(x.path)}</span></button>`).join("") +
      (hits.length > 8 ? `<div class="seo-tp-more">${fmtInt(hits.length - 8)} more. Keep typing to narrow it down.</div>` : "");
  };
  const tpRefresh = (input) => {
    const box = input.closest(".seo-tp-combo")?.querySelector("[data-tpres]");
    if (box) box.innerHTML = tpResults(input.value);
  };

  const addTPages = (paths) => {
    const seen = new Set(ui.tpages.map(tkey));
    for (const p of paths) {
      if (ui.tpages.length >= TMAX) break;
      if (!p || seen.has(tkey(p))) continue;
      seen.add(tkey(p));
      ui.tpages.push(p);
    }
    ui.tshow = "pages";
    saveTr();
    render();
  };

  // The Overview's Priority pages card: open or collapsed, status filter, show all (remembered on this device)
  const PR_KEY = "dm.seo.prcard";
  const prc = (() => {
    try { return { open: false, filter: "", all: false, ...JSON.parse(localStorage.getItem(PR_KEY) || "{}") }; }
    catch { return { open: false, filter: "", all: false }; }
  })();
  const savePrc = () => { try { localStorage.setItem(PR_KEY, JSON.stringify(prc)); } catch { /* private mode */ } };

  const currentRange = () => {
    const d = data.days, end = data.ov.periodEnd;
    return rangeOf(ui, end, d[0]?.date || end, d[d.length - 1]?.date || end);
  };
  let data = null;
  let panelId = null;   // the page open in the side panel
  let prEdit = null;    // the priority page whose details are being edited

  el.innerHTML = `
    <div class="seo">
      <div class="seo-head">
        <h1>${seoAll ? "SEO" : "Social"}</h1>
        <div class="seo-meta" data-meta></div>
        <button class="seo-btn" data-reload>Refresh</button>
      </div>
      <nav class="seo-nav" data-nav aria-label="SEO sections"></nav>
      <div data-body></div>
      <div class="seo-panel" data-panel hidden></div>
    </div>`;

  const $ = (s) => el.querySelector(s);
  const root = $(".seo");            // listeners go here, not on #content, so they're removed with the page
  const body = $("[data-body]");
  const panel = $("[data-panel]");


  // The SEO menu: groups that open a short menu of pages. A group with only one page is a plain button.
  let navOpen = "";
  const navEl = $("[data-nav]");

  function navBadges() {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date());
    const worse = (work?.tracks || []).filter((T) => T.status === "final" && T.verdict === "worse" && daysBetween(T.date, today) <= 75).length;
    const reviews = gbpReplyCount(isAdmin);
    const mt = peekMyTasks();
    const due = mt ? mt.overdue + mt.today : 0;
    return {
      opps: due ? { n: due, tip: [mt.overdue ? `${mt.overdue} of your tasks overdue` : "", mt.today ? `${mt.today} due today` : ""].filter(Boolean).join(", ") } : null,
      results: worse ? { n: worse, tip: `${worse} change${worse === 1 ? "" : "s"} made things worse in the last 10 weeks` } : null,
      gbp: reviews ? { n: reviews, tip: `${reviews} review${reviews === 1 ? "" : "s"} without a reply` } : null,
    };
  }

  function setTabs() {
    const B = navBadges();
    const groups = NAV_GROUPS.map((g) => ({ ...g, items: tabs.filter((t) => t.group === g.id) })).filter((g) => g.items.length);
    const og = groups.find((g) => g.id === navOpen && g.items.length > 1);
    if (!og) navOpen = "";
    const nb = (b) => (b ? `<span class="seo-nav-n" title="${esc(b.tip)}">${b.n}</span>` : "");
    let h = groups.map((g) => {
      const one = g.items.length === 1;
      const cur = g.items.find((t) => t.id === tab);
      const open = navOpen === g.id;
      const flags = g.items.filter((t) => B[t.id]).map((t) => B[t.id].tip);
      const sub = cur ? cur.label : one ? g.items[0].label : `${g.items.length} pages`;
      const act = one ? `data-tab="${g.items[0].id}"` : `data-navg="${g.id}" aria-haspopup="true" aria-expanded="${open}"`;
      return `<button type="button" class="seo-nav-g${cur ? " is-on" : ""}${open ? " is-open" : ""}" style="${navVars(g)}" ${act}${
        flags.length ? ` title="${esc(flags.join(" · "))}"` : ""}${cur ? ' aria-current="page"' : ""}>
        <span class="seo-nav-ic">${navIcon(g.icon)}${flags.length && !one ? '<span class="seo-nav-dot"></span>' : ""}</span>
        <span class="seo-nav-t"><b>${esc(g.label)}</b><small>${esc(sub)}</small></span>
        ${one ? nb(B[g.items[0].id]) : `<span class="seo-nav-car">${navIcon("chev")}</span>`}</button>`;
    }).join("");
    if (og) {
      h += `<div class="seo-nav-menu" role="menu" data-navmenu style="${navVars(og)}">${og.items.map((t) =>
        `<button type="button" role="menuitem" class="seo-nav-tile${t.id === tab ? " is-on" : ""}" data-tab="${t.id}"${t.id === tab ? ' aria-current="page"' : ""}>
          <span class="seo-nav-ic">${navIcon(t.icon)}</span>
          <span class="seo-nav-t"><b>${esc(t.label)}</b><small>${esc(t.desc)}</small></span>${nb(B[t.id])}</button>`).join("")}</div>`;
    }
    navEl.innerHTML = h;
    // Line the menu up under its button, kept inside the page (phones: full width, from the CSS)
    const menu = navEl.querySelector("[data-navmenu]"), btn = og && navEl.querySelector(`[data-navg="${og.id}"]`);
    if (menu && btn) {
      menu.style.top = btn.offsetTop + btn.offsetHeight + 8 + "px";
      menu.style.left = Math.max(0, Math.min(btn.offsetLeft, navEl.clientWidth - menu.offsetWidth)) + "px";
    }
  }

  // Open or close a group. Choosing a page is done by the main click handler (data-tab), after the menu closes here.
  navEl.addEventListener("click", (e) => {
    if (e.target.closest("[data-tab]")) { navOpen = ""; return; }
    const g = e.target.closest("[data-navg]");
    if (!g) return;
    navOpen = navOpen === g.dataset.navg ? "" : g.dataset.navg;
    setTabs();
    // Opened with the keyboard: move to the page that's showing, or the first one
    if (navOpen && e.detail === 0) navEl.querySelector(".seo-nav-tile.is-on, .seo-nav-tile")?.focus();
  });

  // Escape closes the menu; the arrow keys move up and down it
  navEl.addEventListener("keydown", (e) => {
    if (!navOpen) return;
    if (e.key === "Escape") {
      const id = navOpen;
      navOpen = "";
      setTabs();
      navEl.querySelector(`[data-navg="${id}"]`)?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const items = [...navEl.querySelectorAll(".seo-nav-tile")];
      if (!items.length) return;
      e.preventDefault();
      const down = e.key === "ArrowDown", i = items.indexOf(document.activeElement);
      items[i < 0 ? (down ? 0 : items.length - 1) : (i + (down ? 1 : -1) + items.length) % items.length].focus();
    }
  });

  // A click anywhere else closes it. A button the menu has just redrawn is already off the page: that's a click inside.
  document.addEventListener("click", function navOutside(e) {
    if (!navEl.isConnected) { document.removeEventListener("click", navOutside); return; }
    if (!e.target.isConnected) return;
    if (navOpen && !navEl.contains(e.target)) { navOpen = ""; setTabs(); }
  });

  // Google Business says its review count changed (seo-gbp.js)
  document.addEventListener("seo:nav-counts", function navCounts() {
    if (!navEl.isConnected) { document.removeEventListener("seo:nav-counts", navCounts); return; }
    setTabs();
  });

  async function load(force) {
    if (!seoAll) { render(); return; }
    body.innerHTML = `<div class="seo-empty">Loading…</div>`;
    try {
      [data, work] = await Promise.all([loadData(force), loadWork(force)]);
      if (force) { W = null; wForce = true; clearAds(); clearLeads(); clearGbp(); clearTasks(); }
      renderMeta();
      render();
      myTaskCounts().catch(() => { /* the badge just doesn't show */ });
      // The Ads numbers load in the background, then the Overview and Keywords show them
      if (!peekAds()) {
        loadAds().then(() => { if (root.isConnected && (tab === "overview" || tab === "keywords")) render(); })
          .catch(() => { /* no Ads data: those parts just don't show */ });
      }
      loadGbp().then(() => {
        if (!root.isConnected) return;
        setTabs();
        if (tab === "overview" && peekGbp()) render();
      }).catch(() => { /* not connected yet */ });
      if (!peekLeads()) {
        loadLeads().then(() => {
          if (!root.isConnected) return;
          if (tab === "overview") render();
          else if (tab === "pages" && ui.pview !== "clusters") renderTable();
        })
          .catch(() => { /* no enquiry data yet */ });
      }
    } catch (e) {
      const msg = /permission/i.test(e.message) ? "You don't have access to SEO data (needs the SEO menu permission)." : e.message;
      body.innerHTML = `<div class="seo-empty seo-err">${esc(msg)}</div>`;
    }
  }

  function renderMeta() {
    const { ov, run } = data;
    const at = run?.at?.toDate ? run.at.toDate() : ov.updatedAt?.toDate?.();
    $("[data-meta]").innerHTML =
      `Search data to ${fmtDate(ov.periodEnd)} · ${fmtInt(ov.pageCount)} pages` +
      (at ? ` · updated ${at.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : "");
  }

  function ctx() {
    return {
      data, work, can, isAdmin, staff: opts.staff, ads: peekAds(),
      h: { esc, fmtInt, fmtPct, fmtPos, delta, addDays, fmtDate, sumRange, sparkline },
      byPath: new Map(data.pages.map((p) => [p.path, p])),
      kit: { PRESETS, rangeOf, compareOf, buckets, bucketLabel, autoGran, daysBetween, lineChart, tkey },
      prRows: () => priorityRows(ctx()),   // priority page status, used by Settings
      setTab: (id) => { tab = id; history.replaceState(null, "", "#/seo/" + id); render(); },
    };
  }

  function render() {
    setTabs();
    if (tab === "social") {
      renderSocial(body, { can, isAdmin, staff: opts.staff, work,
        setTab: (id) => { tab = id; history.replaceState(null, "", "#/seo/" + id); render(); } });
      return;
    }
    const warn = data.run && data.run.ok === false
      ? `<div class="seo-warn">The last nightly update failed, so these numbers may be out of date: ${esc(data.run.error || "")}</div>` : "";
    if (tab === "advisor") { renderAdvisor(body, ctx()); return; }
    if (tab === "ads") { renderAds(body, ctx()); return; }
    if (tab === "gbp") { renderGbp(body, ctx()); return; }
    if (tab === "website") { const sp = siteParam; siteParam = ""; mountSeoSite(body, { param: sp, priorityInfo: work?.settings?.priorityInfo }); return; }
    if (tab === "write") { const wp = writeParam; writeParam = ""; mountNewContent(body, { param: wp }); return; }
    if (tab === "opps") {
      if (tasksParam.length && work) {
        work.tui = { ...(work.tui || { view: "", skip: "", expand: "" }), view: tasksParam[0] || "", eodDay: tasksParam[1] || "" };
        tasksParam = [];
      }
      renderTasks(body, ctx());
      return;
    }
    if (tab === "results") { renderResults(body, ctx()); return; }
    if (tab === "reports") { renderTeamReport(body, ctx()); return; }
    if (tab === "pages" && ui.pview === "clusters") { renderClusters(body, ctx()); return; }
    if (tab !== "overview" && tab !== "pages") { renderWorkTab(tab, body, ctx()); return; }
    // Today's tasks for the Work and results card (read again after a minute, so ticks made in Tasks show)
    if (tab === "overview" && tasksStale()) {
      loadTasks().then(() => { if (root.isConnected && tab === "overview") render(); }).catch(() => {});
    }
    body.innerHTML = warn + (tab === "overview" ? overviewHtml() : pagesShellHtml());
    if (tab === "pages") renderTable();
  }

    /* ----- Overview → Bounce rate: what's behind it ----- */
  function bounceHtml(cur, prev, cmp) {
    const E = data.eng;
    const head = `<div class="seo-row" style="margin:0 0 6px"><h3 style="margin:0">Bounce rate: what's behind it</h3><span class="seo-sp"></span>
      <button class="seo-btn" type="button" data-drclose>Close</button></div>`;
    const what = `<details class="seo-bn-what"><summary>What counts as a bounce?</summary>
      <p>A visit from Google where the person left without engaging: under 10 seconds, no second page, and no booking or enquiry.
      Lower is better. For treatment pages, under 45% is good, and over 65% usually means the page isn't giving people what they searched for.</p></details>`;
    const sentence = cur.bounce == null ? "" : `<p class="seo-bn-sum"><strong>${fmtB(cur.bounce)}</strong> of visits from Google left straight away in these dates${
      prev && prev.bounce != null ? ` (${fmtB(prev.bounce)} ${esc(cmp.name.toLowerCase())})` : ""}: about <strong>${fmtInt(cur.sessions * cur.bounce)}</strong> of ${fmtInt(cur.sessions)} visits.</p>`;
    if (!E) {
      return `<div class="seo-card seo-bn">${head}${sentence}<p class="seo-note">Pages and phone vs computer numbers appear once the engagement update has run.
        In Apps Script, run <code>runSeoEngagement</code> once, then <code>installSeoEngagementTrigger</code>.</p>${what}</div>`;
    }
    // Phones and computers
    const dev = E.site.dev || {};
    const tot = Object.values(dev).reduce((a, x) => a + x[0], 0) || 1;
    const devRow = (k, l) => {
      const x = dev[k];
      if (!x || !x[0]) return "";
      const share = Math.round((x[0] / tot) * 100);
      return `<div class="seo-bn-dev"><span>${l}</span><span class="seo-bn-bar"><i style="width:${share}%"></i></span>
        <span class="seo-note">${share}% of visits</span>${bChip(bRate(x), x[0])}<span class="seo-note">${fmtDur(x[2] / x[0])} engaged</span></div>`;
    };
    const mob = dev.mobile, desk = dev.desktop;
    const gap = mob && desk && mob[0] >= 30 && desk[0] >= 30 ? bRate(mob) - bRate(desk) : 0;
    // Pages losing the most visitors (each address once)
    const byK = new Map();
    for (const p of data.pages) if (p.eng && !byK.has(tkey(p.path))) byK.set(tkey(p.path), p);
    const rows = [...byK.values()].filter((p) => p.eng.c[0] >= 20)
      .map((p) => ({ p, b: bRate(p.eng.c), was: p.eng.p[0] >= 20 ? bRate(p.eng.p) : null, lost: p.eng.c[0] - p.eng.c[1] }))
      .sort((a, b) => b.lost - a.lost).slice(0, 15);
    const table = rows.length ? `<div class="seo-table-wrap" style="max-height:none"><table class="seo-table">
      <thead><tr><th>Page</th><th>Visits</th><th>Bounce</th><th>vs before</th><th>Engaged time</th><th>Mobile</th><th>Desktop</th></tr></thead>
      <tbody>${rows.map(({ p, b, was }) => `<tr data-open="${esc(p.id)}">
        <td><div class="seo-path" title="${esc(p.path)}">${starHtml(ctx(), p.path)}${esc(titleOf(work, data, p.path))}</div></td>
        <td>${fmtInt(p.eng.c[0])}</td><td>${bChip(b, p.eng.c[0])}</td>
        <td>${was == null ? "—" : delta(b * 100, was * 100, { invert: true, abs: true, digits: 0, dir: true })}</td>
        <td>${fmtDur(p.eng.c[2] / p.eng.c[0])}</td>
        <td>${p.eng.m[0] >= 10 ? bChip(bRate(p.eng.m), p.eng.m[0]) : "—"}</td>
        <td>${p.eng.d[0] >= 10 ? bChip(bRate(p.eng.d), p.eng.d[0]) : "—"}</td></tr>`).join("")}</tbody></table></div>`
      : `<p class="seo-note">Not enough visits per page yet (20 or more).</p>`;
    const tips = [];
    if (gap >= 0.1) tips.push(`Visitors on phones leave ${Math.round(gap * 100)} points more often than on computers. Open your main pages on a phone: does the top load fast, and is the next step (Book a consultation) clear without scrolling?`);
    if (rows[0] && rows[0].b > 0.65) tips.push(`Start with “${titleOf(work, data, rows[0].p.path)}”: it loses the most visitors. Make sure its first screen answers what people searched for.`);
    const at = E.at ? new Date(E.at).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
    return `<div class="seo-card seo-bn">${head}${sentence}
      ${E.state && E.state.ok === false ? `<div class="seo-warn">The last engagement update failed: ${esc(E.state.error || "")}</div>` : ""}
      <h4 class="seo-bn-h">Phones and computers <span class="seo-note">· last 28 days</span></h4>
      ${devRow("mobile", "Mobile")}${devRow("desktop", "Desktop")}${devRow("tablet", "Tablet")}
      <h4 class="seo-bn-h">Pages losing the most visitors <span class="seo-note">· last 28 days, vs the 28 before (points)</span></h4>${table}
      ${tips.length ? `<div class="seo-bn-tips">${tips.map((x) => `<p>💡 ${esc(x)}</p>`).join("")}</div>` : ""}
      <div class="seo-w-acts" style="margin-top:10px">
        <button class="seo-btn" type="button" data-drask="${esc("Which pages have the highest bounce rate from Google visitors, and what should we change on them to keep people reading and booking?")}">Ask the Advisor about this</button>
        <span class="seo-note">${at ? `Updated ${esc(at)}` : ""}</span></div>
      ${what}</div>`;
  }

  /* ----- Overview ----- */

  function overviewHtml() {
    const { ov, days, pages } = data;
    const first = days[0]?.date || ov.periodEnd, last = days[days.length - 1]?.date || ov.periodEnd;
    const r = rangeOf(ui, ov.periodEnd, first, last);
    const cmp = compareOf(r, ui.compare, first);
    const cur = sumRange(days, r.from, r.to);
    const prev = cmp && cmp.ok ? sumRange(days, cmp.from, cmp.to) : null;
    const hasBrand = cur.nonBrand != null;

    const LABELS = {};
    const tile = (label, value, d, notes, key) => {
      const ns = notes.filter(Boolean);
      LABELS[key] = label;
      return `<button type="button" class="seo-kpi${ui.kpi === key ? " is-on" : ""}" data-kpi="${key}" aria-expanded="${ui.kpi === key}"
        title="See what's behind this number"><div class="l">${label}</div><div class="v">${value}</div>${d || ""}${ns.length ? `<div class="p">${ns.join(" · ")}</div>` : ""}</button>`;
    };
    const kpi = (label, key, f, opts = {}, note = "") => tile(label, f(cur[key]),
      prev ? delta(cur[key], prev[key], opts) : "",
      [prev && prev[key] != null ? `vs ${f(prev[key])}` : "", note], key);

    const kpis = [
      kpi("Clicks", "clicks", fmtInt),
      ...(hasBrand ? [
        kpi("Non-brand clicks", "nonBrand", fmtInt, {}, "treatment searches"),
        kpi("Brand clicks", "brandClicks", fmtInt, {}, cur.brandShare != null ? Math.round(cur.brandShare * 100) + "% of clicks" : ""),
      ] : []),
      kpi("Impressions", "impressions", fmtInt),
      kpi("CTR", "ctr", fmtPct),
      kpi("Avg position", "position", fmtPos, { invert: true, abs: true }, "lower is better"),
      kpi("Organic sessions", "sessions", fmtInt, {}, "GA4"),
      tile("Bounce rate", fmtB(cur.bounce),
        prev && cur.bounce != null && prev.bounce != null
          ? delta(cur.bounce * 100, prev.bounce * 100, { invert: true, abs: true, digits: 1, dir: true }).replace(/<\/span>$/, " pts</span>") : "",
        [prev && prev.bounce != null ? `vs ${fmtB(prev.bounce)}` : "", "left straight away · lower is better"], "bounce"),
      kpi("Organic key events", "conversions", fmtInt, {}, "GA4"),
      kpi("AI assistant visits", "aiSessions", fmtInt, {}, "ChatGPT, Perplexity…"),
    ].join("");

    // The chart: days, weeks or months across the chosen dates, and the comparison lined up underneath
    // Single pages have a few clicks a day, so weeks read better there
    let gran = ui.gran === "auto" ? (ui.tshow === "pages" && r.n > 14 && r.n <= 400 ? "week" : autoGran(r.n)) : ui.gran;
    if ((gran === "day" && r.n > 120) || (gran === "month" && r.n < 45)) gran = autoGran(r.n);
    const hasPI = data.pages.some((p) => Array.isArray(p.dailyIArr) && p.dailyIArr.length);
    const mk = METRICS[ui.metric] && (!METRICS[ui.metric].brand || hasBrand) ? ui.metric : "clicks";
    const wantPages = ui.tshow === "pages" && ui.tpages.length > 0;
    const siteOnly = wantPages && !PAGE_METRICS.includes(mk);   // e.g. Organic sessions: only recorded for the whole site
    const pageMode = wantPages && !siteOnly;
    const pageWaiting = pageMode && mk !== "clicks" && !hasPI;   // page impressions and position not saved yet
    const m = METRICS[mk];
    const bks = buckets(r.from, r.to, gran);
    const off = prev ? daysBetween(cmp.from, r.from) : 0;
    let points, cpts = null, multi = null, lineColor = "", lineName = "", pageLegend = "", trendMarks = logMarks(work);
    if (!pageMode) {
      points = bks.map((b) => ({ ...b, label: bucketLabel(b, gran), v: sumRange(days, b.start, b.end)[mk] }));
      cpts = prev ? bks.map((b) => {
        const s = addDays(b.start, -off), e = addDays(b.end, -off);
        return { label: bucketLabel({ start: s, end: e }, gran), v: sumRange(days, s, e)[mk] };
      }) : null;
    } else {
      const groups = ui.tpages.map((path, i) => ({ path, color: TCOLORS[i % TCOLORS.length], title: titleOf(work, data, path),
        pages: data.pages.filter((p) => tkey(p.path) === tkey(path)) }));
      const keys = new Set(ui.tpages.map(tkey));
      const gOf = new Map(groups.map((g) => [tkey(g.path), g]));
      trendMarks = (work?.log || []).filter((e) => e.date && keys.has(tkey(e.url || ""))).map((e) => {
        const g = gOf.get(tkey(e.url));
        return { date: e.date, title: `${fmtDate(e.date)} · ${shortT(g.title)}: ${e.title || "Change"}`, color: ui.tmode === "sum" ? "" : g.color };
      });
      if (ui.tmode === "sum") {
        const all = groups.flatMap((g) => g.pages);
        lineColor = "#7c3aed";
        lineName = `${groups.length} page${groups.length === 1 ? "" : "s"} combined`;
        points = bks.map((b) => ({ ...b, label: bucketLabel(b, gran), v: pageVal(all, b.start, b.end, mk) }));
        cpts = prev ? bks.map((b) => {
          const s = addDays(b.start, -off), e = addDays(b.end, -off);
          return { label: bucketLabel({ start: s, end: e }, gran), v: pageVal(all, s, e, mk) };
        }) : null;
        pageLegend = `<div class="seo-legend"><span style="border-top-color:${lineColor}"></span>${esc(lineName)}: ${esc(fmtDate(r.from, false))} – ${esc(fmtDate(r.to))}
          ${cpts ? `<span class="is-cmp"></span>${esc(cmp.name)}: ${esc(fmtDate(cmp.from, false))} – ${esc(fmtDate(cmp.to))}` : ""}</div>`;
      } else {
        const ser = groups.map((g) => ({ label: shortT(g.title), color: g.color, pts: bks.map((b) => ({ v: pageVal(g.pages, b.start, b.end, mk) })) }));
        lineColor = ser[0].color;
        lineName = ser[0].label;
        points = bks.map((b, i) => ({ ...b, label: bucketLabel(b, gran), v: ser[0].pts[i].v }));
        multi = ser.slice(1);
        pageLegend = `<div class="seo-legend">${ser.map((s) => `<span style="border-top-color:${s.color}"></span>${esc(s.label)}`).join("")}</div>`;
      }
    }

    // The page picker (Trend card, Pages)
    tpActive = 0;
    const tClusters = (Array.isArray(work?.settings?.clusters) ? work.settings.clusters : []).filter((x) => x && x.main);
    const tTopics = (Array.isArray(work?.settings?.topics) ? work.settings.topics : []).filter((x) => x && Array.isArray(x.pages) && x.pages.length);
    const pickerHtml = ui.tshow !== "pages" ? "" : `<div class="seo-tp">
      <div class="seo-tp-chips">
        ${ui.tpages.map((p, i) => `<span class="seo-tp-chip"><i style="background:${TCOLORS[i % TCOLORS.length]}"></i>${esc(shortT(titleOf(work, data, p)))}
          <button type="button" data-tprm="${esc(p)}" aria-label="Remove ${esc(titleOf(work, data, p))}">×</button></span>`).join("")}
        ${ui.tpages.length < TMAX ? `<div class="seo-tp-combo">
            <input class="seo-input seo-tp-add" data-tpq placeholder="+ Add a page: type its name" autocomplete="off" spellcheck="false"
              role="combobox" aria-autocomplete="list" aria-controls="seo-tp-res" aria-label="Add a page to the chart">
            <div class="seo-tp-res" id="seo-tp-res" role="listbox" data-tpres>${tpResults("")}</div>
          </div>` : `<span class="seo-note">Up to ${TMAX} pages. Remove one to add another.</span>`}
      </div>
      <div class="seo-row" style="margin:8px 0 0">
        <span class="seo-note">Quick picks:</span>
        <button class="seo-btn" type="button" data-tquick="pri">★ Top 5 priority pages</button>
        ${tClusters.length ? `<select class="seo-input seo-select" data-tcluster aria-label="Pick a cluster"><option value="">A cluster…</option>
          ${tClusters.map((x, i) => `<option value="${i}">${esc(x.name || titleOf(work, data, x.main))}</option>`).join("")}</select>` : ""}
        ${tTopics.length ? `<select class="seo-input seo-select" data-ttopic aria-label="Pick a topic"><option value="">A topic…</option>
          ${tTopics.map((x, i) => `<option value="${i}">${esc(x.name || "Topic")}</option>`).join("")}</select>` : ""}
        ${ui.tpages.length ? `<button class="seo-btn" type="button" data-tclear>Clear</button>` : ""}
        <span class="seo-sp"></span>
        <span class="seo-seg">
          <button type="button" class="${ui.tmode === "sep" ? "on" : ""}" data-tmode="sep">Separate lines</button>
          <button type="button" class="${ui.tmode === "sum" ? "on" : ""}" data-tmode="sum">Combined</button></span>
      </div>
      ${!ui.tpages.length ? `<p class="seo-note" style="margin:6px 0 0">Choose up to ${TMAX} pages to compare.</p>` : ""}
      ${!hasPI ? `<p class="seo-note" style="margin:6px 0 0">Impressions, CTR and Position for pages appear after the next nightly update. Clicks work now.</p>` : ""}
    </div>`;

    const fresh = r.to > ov.periodEnd ? daysBetween(ov.periodEnd, r.to) : 0;
    const rangeText = `${fmtDate(r.from)} – ${fmtDate(r.to)} · ${r.n} day${r.n === 1 ? "" : "s"}` +
      (cmp ? (cmp.ok ? ` · vs ${fmtDate(cmp.from)} – ${fmtDate(cmp.to)}` : ` · no comparison: search data starts ${fmtDate(first)}`) : "");

    // Pages gaining and losing clicks over the chosen dates, from each page's daily clicks.
    // Until the nightly job has added those, the last 28 days vs the 28 before.
    const hasDaily = pages.some((p) => Array.isArray(p.dailyArr));
    const clicksIn = (p, a, b) => {
      if (!Array.isArray(p.dailyArr) || !p.dailyFrom) return null;
      const i0 = Math.max(0, daysBetween(p.dailyFrom, a)), i1 = Math.min(p.dailyArr.length - 1, daysBetween(p.dailyFrom, b));
      let s = 0;
      for (let i = i0; i <= i1; i++) s += p.dailyArr[i] || 0;
      return s;
    };
    const keyOf = (p) => String(p.path || "").split("?")[0].replace(/\/+$/, "").toLowerCase() || "/";
    const byKey = new Map();   // the same page with and without the end slash counts as one
    for (const p of pages) {
      const now = hasDaily ? clicksIn(p, r.from, r.to) : p.m28.clicks;
      const was = hasDaily ? (prev ? clicksIn(p, cmp.from, cmp.to) : null) : p.prev28.clicks;
      if (now == null) continue;
      const k = keyOf(p);
      const x = byKey.get(k);
      if (!x) { byKey.set(k, { p, now, was, imp: p.m28.impressions || 0 }); continue; }
      x.now += now;
      if (was != null) x.was = (x.was || 0) + was;
      if ((p.m28.impressions || 0) > x.imp) { x.p = p; x.imp = p.m28.impressions || 0; }
    }
    const moved = [...byKey.values()].filter((m) => m.now + (m.was || 0) >= 5);
    const showCmp = hasDaily ? !!prev : true;
    const winners = showCmp ? moved.filter((m) => m.was != null && m.now > m.was).sort((a, b) => (b.now - b.was) - (a.now - a.was)).slice(0, 8) : [];
    const losers = showCmp ? moved.filter((m) => m.was != null && m.now < m.was).sort((a, b) => (a.now - a.was) - (b.now - b.was)).slice(0, 8) : [];
    const top = showCmp ? [] : moved.slice().sort((a, b) => b.now - a.now).slice(0, 8);
    const cx = ctx();
    const list = (arr, losing = false) => arr.length
      ? `<ul class="seo-list seo-movers">${arr.map((m) => `
          <li data-open="${m.p.id}"><span class="seo-path" title="${esc(m.p.url)}">${starHtml(cx, m.p.path)}${esc(titleOf(work, data, m.p.path))}
            <small>${esc(m.p.path)}</small>${moverTag(cx, m.p.path, losing)}</span>
          <span class="seo-mv-n">${fmtInt(m.now)} ${m.was != null ? delta(m.now, m.was) : ""}</span></li>`).join("")}</ul>`
      : `<div class="seo-note">Nothing notable for these dates.</div>`;
    // Work and results: what was done in these dates, and what to do next
    const wk = workHtml(cx, { r, cur, prev, cmp: cmp && cmp.ok ? cmp : null, winners, losers,
      driversOk: hasDaily || (ui.preset === "28" && ui.compare === "prev") });
    // From search to revenue, Topics up and down, Quick wins
    const ldNow = leadsTotals(r.from, r.to);
    const ex = extrasHtml(cx, { r, cur, prev, cmp: cmp && cmp.ok ? cmp : null, money,
      leads: { loaded: !!peekLeads(), now: ldNow, rev: leadsRevenue(r.from, r.to),
        was: ldNow && prev && cmp.from >= ldNow.first ? leadsTotals(cmp.from, cmp.to) : null } });
    const moveRange = !hasDaily ? "last 28 days vs the 28 before"
      : `${fmtDate(r.from, false)} – ${fmtDate(r.to)}${prev ? ` vs ${fmtDate(cmp.from, false)} – ${fmtDate(cmp.to)}` : ""}`;

    // "What changed": a few plain sentences about what moved, worked out from the numbers on this page
    const changedHtml = (() => {
      if (!prev) return "";
      const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
      const signed = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + fmtInt(Math.abs(n));
      const shortT = (s) => (s.length > 40 ? s.slice(0, 39) + "…" : s);
      const lines = [];

      // 1. Clicks, and the pages behind the change (only when the page lists match these dates)
      const dc = cur.clicks - prev.clicks, pc = pct(cur.clicks, prev.clicks);
      const dir = dc > 0 ? "up" : dc < 0 ? "down" : "flat";
      const driversOk = hasDaily || (ui.preset === "28" && ui.compare === "prev");
      const drivers = driversOk && dir !== "flat" ? (dc > 0 ? winners : losers).slice(0, 2) : [];
      const name = (m) => `<button class="seo-w-link" type="button" data-open="${esc(m.p.id)}">${esc(shortT(titleOf(work, data, m.p.path)))}</button> (${signed(m.now - m.was)})`;
      lines.push([dir, `Clicks ${dir === "flat" ? "held steady" : `${dir} ${Math.abs(pc ?? 0)}%`} (${fmtInt(cur.clicks)} vs ${fmtInt(prev.clicks)})${
        drivers.length ? `, mostly ${drivers.map(name).join(" and ")}` : ""}.`]);

      // 2. Brand searches (people who already know the clinic) or treatment searches (SEO)
      if (hasBrand && prev.nonBrand != null && dc !== 0) {
        const db = cur.brandClicks - prev.brandClicks, dn = cur.nonBrand - prev.nonBrand;
        const tot = Math.abs(db) + Math.abs(dn);
        if (tot >= 5) {
          const share = Math.abs(db) / tot;
          if (share >= 0.6) lines.push([db >= 0 ? "up" : "down", `Most of that is brand searches, people looking for the clinic by name (${signed(db)}). Treatment searches: ${signed(dn)}.`]);
          else if (share <= 0.4) lines.push([dn >= 0 ? "up" : "down", `Most of that is treatment searches (${signed(dn)}), so it's coming from SEO rather than people who already know the clinic. Brand searches: ${signed(db)}.`]);
        }
      }

      // 3. Seen more or less often, and whether people clicked
      const pi = pct(cur.impressions, prev.impressions);
      if (pi != null && Math.abs(pi) >= 15) {
        const ctrDown = cur.ctr < prev.ctr * 0.85, ctrUp = cur.ctr > prev.ctr * 1.15;
        lines.push([pi > 0 ? "up" : "down", `Seen ${pi > 0 ? "more" : "less"} often in Google (impressions ${pi > 0 ? "+" : "−"}${Math.abs(pi)}%)${
          ctrDown ? `, but a smaller share clicked (CTR ${fmtPct(prev.ctr)} → ${fmtPct(cur.ctr)}). That usually means showing for new searches where the site ranks lower.`
          : ctrUp ? `, and a bigger share clicked (CTR ${fmtPct(prev.ctr)} → ${fmtPct(cur.ctr)}).` : "."}`]);
      }

      // 4. Average position, when it moved a full place or more
      if (cur.position != null && prev.position != null && Math.abs(cur.position - prev.position) >= 1) {
        const better = cur.position < prev.position;
        lines.push([better ? "up" : "down", `Average position ${better ? "improved" : "slipped"} from ${fmtPos(prev.position)} to ${fmtPos(cur.position)}.`]);
      }

      // 5. Bookings and enquiries from Google visitors (GA4 key events)
      const pk = pct(cur.conversions, prev.conversions);
      if (pk != null && Math.abs(pk) >= 25 && Math.abs(cur.conversions - prev.conversions) >= 5) {
        lines.splice(pk <= -40 ? 1 : lines.length, 0, [pk > 0 ? "up" : "down", `Key events from Google visitors (bookings and enquiries tracked in GA4) ${pk > 0 ? "rose" : "fell"} ${Math.abs(pk)}%: ${fmtInt(cur.conversions)} vs ${fmtInt(prev.conversions)}.`]);
      }

      // 5b. Google Ads in the same dates (once its numbers are loaded)
      const ads = adsTotals(r.from, r.to);
      const adsWas = ads && cmp.from >= ads.first ? adsTotals(cmp.from, cmp.to) : null;
      if (ads && (ads.cost || ads.clicks)) {
        // Under $50 before: a percentage says nothing, so the earlier spend is shown instead
        const pa = adsWas && adsWas.cost >= 50 ? pct(ads.cost, adsWas.cost) : null;
        const adsBefore = adsWas && adsWas.cost < 50 && ads.cost >= 50 ? ` (up from $${fmtInt(adsWas.cost)})` : "";
        lines.push(["flat", `Google Ads: $${fmtInt(ads.cost)} spent${pa != null && Math.abs(pa) >= 10 ? ` (${pa > 0 ? "+" : "−"}${Math.abs(pa)}%)` : ""}${adsBefore}, ${
          fmtInt(ads.clicks)} ad clicks${ads.enq != null ? `, ${fmtInt(ads.enq)} enquir${ads.enq === 1 ? "y" : "ies"}${
          ads.enq ? ` ($${fmtInt(ads.cost / ads.enq)} each)` : ""}` : ""}. <button class="seo-w-link" type="button" data-tab="ads">Open Ads</button>`]);
      }

      // 5c. Website enquiries from free search, by the page they came in on
      const ld = leadsTotals(r.from, r.to);
      if (ld && ld.enq) {
        const was = cmp.from >= ld.first ? leadsTotals(cmp.from, cmp.to) : null;
        const tone = !was ? "flat" : ld.enq > was.enq ? "up" : ld.enq < was.enq ? "down" : "flat";
        lines.push([tone, `Enquiries from free search: <strong>${fmtInt(ld.enq)}</strong>${was ? ` (was ${fmtInt(was.enq)})` : ""}${
          ld.other ? ` · Google ${fmtInt(ld.google)}, other ${fmtInt(ld.other)}` : ""} · ${fmtInt(ld.came)} came in${
          ld.top ? ` · most from ${esc(titleOf(work, data, ld.top.path))} (${fmtInt(ld.top.n)})` : ""}`]);
      }
      const nop = leadsNoPage(r.from, r.to);
      if (nop) {
        lines.push(["flat", `Enquiries with no page known: <strong>${fmtInt(nop.n)}</strong> (${esc(nop.parts.join(", "))})${
          nop.from > r.from ? ` since ${esc(fmtDate(nop.from, false))}, when tracking began` : ""}. They came in another way, so no page gets the credit.`]);
      }
      const rv = leadsRevenue(r.from, r.to);
      if (rv && rv.payers) {
        lines.push(["flat", `Revenue from website enquiries in these dates: <strong>${money(rv.rev)}</strong> so far, from ${fmtInt(rv.payers)} patient${
          rv.payers === 1 ? "" : "s"}${rv.ads ? ` (${money(rv.ads)} from Google Ads visitors)` : ""} · inc GST, up to 12 months after they enquired.
          <button class="seo-w-link" type="button" data-tab="pages">See it by page</button>`]);
      }

      // 5d. Google Business Profile in the same dates (once its numbers are loaded)
      const gb = gbpTotals(r.from, r.to);
      if (gb && (gb.views || gb.actions)) {
        const off = daysBetween(cmp.from, r.from);
        const gw = cmp.from >= gb.first ? gbpTotals(cmp.from, addDays(gb.to, -off)) : null;
        const pv = gw ? pct(gb.views, gw.views) : null, pa = gw ? pct(gb.actions, gw.actions) : null;
        const chg = (p) => (p != null && Math.abs(p) >= 10 ? ` (${p > 0 ? "+" : "−"}${Math.abs(p)}%)` : "");
        lines.push([pa == null ? "flat" : pa >= 10 ? "up" : pa <= -10 ? "down" : "flat",
          `Google Business profile: ${fmtInt(gb.views)} views${chg(pv)}, ${fmtInt(gb.actions)} actions${chg(pa)} (${fmtInt(gb.calls)} calls, ${
            fmtInt(gb.website)} website clicks, ${fmtInt(gb.directions)} directions)${
            gb.reviews ? `, ${fmtInt(gb.reviews)} new review${gb.reviews === 1 ? "" : "s"}` : ""}${
            gb.to < r.to ? `. Google's numbers run to ${esc(fmtDate(gb.to, false))}` : ""}. <button class="seo-w-link" type="button" data-tab="gbp">Open Google Business</button>`]);
      }

      // 6. Changes logged in these dates (including tasks the website check finished)
      const logged = (work?.log || []).filter((e) => e.date >= r.from && e.date <= r.to);
      if (logged.length) {
        const tasks = logged.filter((e) => e.taskId).length;
        lines.push(["note", `${logged.length} change${logged.length === 1 ? "" : "s"} logged in these dates${
          tasks ? `, including ${tasks} task${tasks === 1 ? "" : "s"} confirmed on the website` : ""}. <button class="seo-w-link" type="button" data-tab="log">See the Change log</button>`]);
      }

      return `<div class="seo-card seo-wc">
        <div class="seo-row" style="margin:0 0 4px"><h3 style="margin:0">What changed</h3>
          <span class="seo-note">${esc(fmtDate(r.from, false))} – ${esc(fmtDate(r.to))} vs ${esc(cmp.name.toLowerCase())}</span></div>
        <ul class="seo-wc-list">${lines.slice(0, 9).map(([d, t]) => `<li class="is-${d}">${t}</li>`).join("")}</ul>
        ${fresh ? `<p class="seo-note" style="margin:6px 0 0">The last ${fresh} day${fresh === 1 ? "" : "s"} may still change while Search Console settles.</p>` : ""}
      </div>`;
    })();

    return `
      <div class="seo-row seo-range">
        ${PRESETS.map(([k, l]) => `<button class="seo-btn ${ui.preset === k ? "on" : ""}" data-preset="${k}">${l}</button>`).join("")}
      </div>
      <div class="seo-row seo-range">
        ${ui.preset === "custom" ? `
          <label class="seo-note">From <input type="date" class="seo-input seo-date" data-from min="${first}" max="${last}" value="${r.from}"></label>
          <label class="seo-note">To <input type="date" class="seo-input seo-date" data-to min="${first}" max="${last}" value="${r.to}"></label>` : ""}
        <label class="seo-note">Compare to
          <select class="seo-input seo-select" data-compare>
            ${[["prev", "Previous period"], ["year", "Same time last year"], ["none", "No comparison"]].map(([k, l]) =>
              `<option value="${k}"${ui.compare === k ? " selected" : ""}>${l}</option>`).join("")}
          </select></label>
        <span class="seo-note">${esc(rangeText)}</span>
      </div>
      ${fresh ? `<p class="seo-note" style="margin:-4px 0 12px">The last ${fresh} day${fresh === 1 ? "" : "s"} may still change: Search Console takes about 3 days to settle. They're shaded on the chart.</p>` : ""}
      ${wk.line}
      <div class="seo-kpis">${kpis}</div>
      ${ui.kpi === "bounce" ? bounceHtml(cur, prev, cmp) : ui.kpi && LABELS[ui.kpi] ? (W
        ? drillHtml(ctx(), { key: ui.kpi, label: LABELS[ui.kpi], r, cmp: cmp && cmp.ok ? cmp : null, compareMode: ui.compare,
            preset: ui.preset, W, tab: ui.drtab, cur, prev, open: ui.drOpen })
        : (loadWindows(wForce).then((x) => { W = x; wForce = false; if (tab === "overview") render(); })
            .catch((e) => { console.warn("Drill-downs not loaded:", e); W = {}; if (tab === "overview") render(); }),
          `<div class="seo-card seo-empty">Loading…</div>`)) : ""}
      ${wk.card}
      ${ex}
      ${changedHtml}
      ${priorityCardHtml(ctx(), prc)}
      <div class="seo-card">
        <div class="seo-row">
          <h3 style="margin:0" data-trend>Trend</h3>
          <span class="seo-seg">
            <button type="button" class="${ui.tshow !== "pages" ? "on" : ""}" data-tshow="site">Whole site</button>
            <button type="button" class="${ui.tshow === "pages" ? "on" : ""}" data-tshow="pages">Pages</button></span>
          ${[["day", "Daily"], ["week", "Weekly"], ["month", "Monthly"]].map(([k, l]) => {
            const off2 = (k === "day" && r.n > 120) || (k === "month" && r.n < 45);
            return `<button class="seo-btn ${gran === k ? "on" : ""}" data-gran="${k}"${off2
              ? ` disabled title="${k === "day" ? "Choose 120 days or fewer" : "Choose at least 45 days"}"` : ""}>${l}</button>`;
          }).join("")}
          <button type="button" class="seo-btn ${ui.tnum ? "on" : ""}" data-tnum aria-pressed="${ui.tnum}" title="Show the numbers on the chart">123 Numbers</button>
          <span class="seo-sp"></span>
          ${Object.entries(METRICS).filter(([, v]) => !v.brand || hasBrand).map(([k, v]) => {
            const tip = ui.tshow === "pages" && !PAGE_METRICS.includes(k) ? ` title="Shown for the whole site: not recorded for single pages"` : "";
            return `<button class="seo-btn ${mk === k ? "on" : ""}" data-metric="${k}"${tip}>${v.label}</button>`;
          }).join("")}
        </div>
        ${pickerHtml}
        ${siteOnly ? `<div class="seo-tp-msg">${esc(m.label)} isn't recorded for single pages, so this shows <b>the whole site</b>.
          Choose Clicks, Impressions, CTR or Avg position to compare your pages.</div>` : ""}
        <div class="seo-chart">${pageWaiting
          ? `<div class="seo-tp-nochart"><b>${esc(m.label)} for single pages isn't saved yet.</b><br>
              The nightly update adds it. To see it now, run <code>runSeoNightly</code> once in Apps Script, then press Refresh.</div>`
          : pageMode && !points.concat(...(multi || []).map((s) => s.pts)).some((p) => p.v)
            ? `<div class="seo-tp-nochart"><b>No ${esc(m.label.toLowerCase())} from Google for ${ui.tpages.length === 1 ? "this page" : "these pages"} in these dates.</b><br>
                Google may not be showing ${ui.tpages.length === 1 ? "it" : "them"} yet. Try a longer date range.</div>`
            : lineChart(points, { ...m, marks: trendMarks, cmp: cpts, freshAfter: ov.periodEnd, gran, multi, color: lineColor, name: lineName, labels: ui.tnum })}</div>
        ${pageMode ? pageLegend : cpts ? `<div class="seo-legend"><span></span>${esc(fmtDate(r.from, false))} – ${esc(fmtDate(r.to))}
          <span class="is-cmp"></span>${esc(cmp.name)}: ${esc(fmtDate(cmp.from, false))} – ${esc(fmtDate(cmp.to))}</div>` : ""}
        ${pageMode && ui.tmode === "sep" && prev ? `<div class="seo-note">Choose Combined to compare these pages with ${esc(cmp.name.toLowerCase())}.</div>` : ""}
        ${wantPages && ui.tpages.length === 2 ? compareHtml(ctx(), { a: ui.tpages[0], b: ui.tpages[1], r, colors: TCOLORS, pageVal, hasPI }) : ""}
        ${wantPages && ui.tpages.length > 2 ? `<p class="seo-note" style="margin-top:8px">Choose exactly 2 pages to see them head to head.</p>` : ""}
        ${work?.log?.length ? `<div class="seo-note">${pageMode && ui.tmode === "sep" ? "Dotted lines are changes to these pages, in the colour of the page's line."
          : "Orange dotted lines are changes from the Change log."} Hover the dot to see them.</div>` : ""}
        ${m.invert ? `<div class="seo-note">Position axis is flipped: up means ranking higher.</div>` : ""}
        ${hasBrand ? `<div class="seo-note">Brand = searches with your brand words (SEO → Settings). Non-brand includes rare searches Google hides.</div>` : ""}
      </div>
      ${showCmp ? `<div class="seo-grid2">
        <div class="seo-card"><h3>Gaining clicks <small class="seo-note">${esc(moveRange)}</small></h3>${list(winners)}</div>
        <div class="seo-card"><h3>Losing clicks <small class="seo-note">${esc(moveRange)}</small></h3>${list(losers, true)}</div>
      </div>` : `<div class="seo-card"><h3>Pages with the most clicks <small class="seo-note">${esc(moveRange)}</small></h3>${list(top)}</div>`}
      ${hasDaily ? "" : `<p class="seo-note">These lists use the last 28 days until the nightly update adds each page's daily clicks.</p>`}`;
  }


  /* ----- Pages ----- */

  // Website enquiries by page (seo-leads.js): null until they've loaded
  let LM = null;
  const leadOf = (p) => (LM ? LM.get(tkey(p.path)) || null : null);
  const leadCell = (x, k) => (x && x[k]
    ? `<strong>${fmtInt(x[k])}</strong>${k === "came" && x.enq ? ` <span class="seo-note">${Math.round((x.came / x.enq) * 100)}%</span>` : ""}`
    : `<span class="seo-note">0</span>`);
  const revOn = () => !!(LM && LM.revenue);
  const revCell = (x) => (x && x.rev ? `<strong>${money(x.rev)}</strong>` : `<span class="seo-note">$0</span>`);

  const COLS = [
    { key: "path",        label: "Page",         get: (p) => p.path },
    { key: "clicks",      label: "Clicks",       get: (p) => p.m28.clicks },
    { key: "dClicks",     label: "vs prev",      get: (p) => p.dClicks },
    { key: "impressions", label: "Impressions",  get: (p) => p.m28.impressions },
    { key: "ctr",         label: "CTR",          get: (p) => p.m28.ctr },
    { key: "position",    label: "Position",     get: (p) => p.m28.position, nullsLast: true, asc: true },
    { key: "dPos",        label: "Moved",        get: (p) => p.dPos },
    { key: "sessions",    label: "Org. sessions", get: (p) => p.m28.sessions },
    { key: "conversions", label: "Key events",   get: (p) => p.m28.conversions },
    { key: "enq",         label: "Enquiries",    get: (p) => (LM ? leadOf(p)?.enq || 0 : null),
      tip: "People who arrived on this page from anywhere, then sent a website enquiry (last 12 months)" },
    { key: "came",        label: "Came in",      get: (p) => (LM ? leadOf(p)?.came || 0 : null),
      tip: "Of those, how many came in for an appointment (and what share of the page's enquiries)" },
    { key: "rev",         label: "Revenue so far", get: (p) => (revOn() ? leadOf(p)?.rev || 0 : null),
      tip: "What those people paid from the day they enquired, up to 12 months (invoices, inc GST)" },
    { key: "revPer",      label: "Per enquiry",  nullsLast: true,
      get: (p) => { const x = revOn() ? leadOf(p) : null; return x && x.enq ? x.rev / x.enq : null; },
      tip: "Revenue so far divided by the page's enquiries" },
    { key: "bounce",      label: "Bounce",       get: (p) => pageBounce(p), nullsLast: true },
    { key: "engTime",     label: "Engaged time", get: (p) => pageTime(p), nullsLast: true },
    { key: "weekly",      label: "12 weeks",     get: null },
  ];

  function pagesShellHtml() {
    return `
      <div class="seo-row">
        <button class="seo-btn on" type="button" data-pview="table">All pages</button>
        <button class="seo-btn" type="button" data-pview="clusters">Clusters</button>
        <input class="seo-input" data-filter placeholder="Filter pages, e.g. pigmentation" value="${esc(ui.filter)}">
        <label class="seo-check"><input type="checkbox" data-hidezero ${ui.hideZero ? "checked" : ""}> Hide pages with no activity</label>
        <label class="seo-check"><input type="checkbox" data-prionly ${ui.priOnly ? "checked" : ""}> ★ Priority pages only</label>
        <label class="seo-check"><input type="checkbox" data-withleads ${ui.withLeads ? "checked" : ""}> Only pages with enquiries</label>
        <span class="seo-sp"></span><span class="seo-note" data-count></span>
      </div>
      <div class="seo-table-wrap" data-table></div>
      <div class="seo-note" style="margin-top:8px">Last 28 complete days of search data vs the 28 before. Organic sessions and key events from GA4.
        Bounce: visits from Google that left straight away (green up to 45%, red over 65%). Engaged time: per visit.
        Enquiries and Came in: website enquiries from people who arrived on that page, over the last 12 months (from when tracking began).
        Phone calls and walk-ins aren't counted. Revenue so far: what those people paid from the day they enquired, up to 12 months,
        from the invoices (inc GST). It shows once the invoice history is loaded.</div>`;
  }

  function renderTable() {
    LM = leadsByPage(peekLeads());
    const f = ui.filter.trim().toLowerCase();
    let rows = data.pages.filter((p) =>
      (!f || p.url.toLowerCase().includes(f)) && (!ui.priOnly || isPriorityPath(work, p.path)) &&
      (!ui.withLeads || (leadOf(p)?.enq || 0) > 0) &&
      (!ui.hideZero || p.m28.clicks || p.m28.impressions || p.m28.sessions || leadOf(p)?.enq));

    const col = COLS.find((c) => c.key === ui.sortKey) || COLS[1];
    rows.sort((a, b) => {
      const va = col.get(a), vb = col.get(b);
      if (va == null && vb == null) return 0;
      if (va == null) return 1;           // empty values always last
      if (vb == null) return -1;
      return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * ui.sortDir;
    });

    const total = rows.length;
    rows = rows.slice(0, ui.limit);
    const cx = ctx();
    $("[data-count]").textContent = `${fmtInt(total)} pages`;

    $("[data-table]").innerHTML = `
      <table class="seo-table">
        <thead><tr>${COLS.map((c) => `<th data-sort="${c.get ? c.key : ""}" class="${ui.sortKey === c.key ? "on" : ""}"${c.tip ? ` title="${esc(c.tip)}"` : ""}>${c.label}${ui.sortKey === c.key ? (ui.sortDir > 0 ? " ↑" : " ↓") : ""}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((p) => `
          <tr data-open="${p.id}">
            <td><div class="seo-path" title="${esc(p.url)}">${starHtml(cx, p.path)}${esc(p.path)}</div></td>
            <td>${fmtInt(p.m28.clicks)}</td>
            <td>${delta(p.m28.clicks, p.prev28.clicks)}</td>
            <td>${fmtInt(p.m28.impressions)}</td>
            <td>${fmtPct(p.m28.ctr)}</td>
            <td>${fmtPos(p.m28.position)}</td>
            <td>${delta(p.m28.position, p.prev28.position, { invert: true, abs: true })}</td>
            <td>${fmtInt(p.m28.sessions)}</td>
            <td>${fmtInt(p.m28.conversions)}</td>
            <td>${LM ? leadCell(leadOf(p), "enq") : "—"}</td>
            <td>${LM ? leadCell(leadOf(p), "came") : "—"}</td>
            <td>${revOn() ? revCell(leadOf(p)) : "—"}</td>
            <td>${revOn() && leadOf(p)?.enq ? money(leadOf(p).rev / leadOf(p).enq) : "—"}</td>
            <td>${bChip(pageBounce(p), p.eng ? p.eng.c[0] : p.m28.sessions)}</td>
            <td>${fmtDur(pageTime(p))}</td>
            <td>${sparkline(p.weekly)}</td>
          </tr>`).join("")}</tbody>
      </table>
      ${total > ui.limit ? `<div style="padding:10px;text-align:center"><button class="seo-btn" data-more>Show all ${fmtInt(total)}</button></div>` : ""}
      ${!total ? `<div class="seo-empty">No pages match.</div>` : ""}`;
  }

  /* ----- Page panel ----- */

  function openPanel(id) {
    const p = data.pages.find((x) => x.id === id);
    if (!p) return;
    panelId = id;
    if (prEdit && prEdit !== p.path) prEdit = null;
    const end = data.ov.periodEnd;
    const weekLabels = p.weekly.map((_, i) => "Week to " + fmtDate(addDays(end, -7 * (11 - i)), false));
    const row = (label, cur, prev, fmt, opts) =>
      `<tr><td>${label}</td><td>${fmt(cur)}</td><td>${prev == null ? "—" : fmt(prev)}</td><td>${prev == null ? "" : delta(cur, prev, opts)}</td></tr>`;

    panel.innerHTML = `
      <button class="seo-btn x" data-close>Close</button>
      <h2>${esc(titleOf(work, data, p.path))}</h2>
      <div class="seo-note" style="word-break:break-all;margin-bottom:2px">${esc(p.path)}</div>
      <a href="${esc(p.url)}" target="_blank" rel="noopener" class="seo-note">Open page ↗</a>
      <button class="seo-btn" type="button" data-advpage="${esc(p.path)}" style="margin-left:8px">Ask the Advisor about this page</button>
      <button class="seo-btn" type="button" data-wsedit="${esc(p.path)}" style="margin-left:8px">Edit title and description</button>
      ${panelPriorityHtml({ ...ctx(), h: { esc, fmtInt, fmtPos, idOf: (path) => data.pages.find((x) => x.path === path)?.id || "" } }, p, prEdit === p.path)}
      <table class="seo-kv">
        <tr><th></th><th>Last 28d</th><th>Prev 28d</th><th></th></tr>
        ${row("Clicks", p.m28.clicks, p.prev28.clicks, fmtInt)}
        ${row("Impressions", p.m28.impressions, p.prev28.impressions, fmtInt)}
        ${row("CTR", p.m28.ctr, p.prev28.ctr, fmtPct)}
        ${row("Avg position", p.m28.position, p.prev28.position, fmtPos, { invert: true, abs: true })}
        ${row("Organic sessions", p.m28.sessions, null, fmtInt)}
        ${row("Engaged sessions", p.m28.engaged, null, fmtInt)}
        ${row("Key events", p.m28.conversions, null, fmtInt)}
      </table>
      ${(() => {
        const b = pageBounce(p);
        if (b == null) return "";
        const e = p.eng;
        const was = e && e.p[0] >= 20 ? bRate(e.p) : null;
        const mob = e && e.m[0] >= 10 ? bRate(e.m) : null, desk = e && e.d[0] >= 10 ? bRate(e.d) : null;
        const tip = b <= 0.65 ? "" : mob != null && desk != null && mob - desk >= 0.1
          ? "Visitors on phones leave much more often: check how the top of the page looks and loads on a phone."
          : "Most Google visitors leave straight away: make sure the first screen answers what they searched for, with a clear next step.";
        return `<div class="seo-bn-panel"><div class="seo-row" style="margin:0"><strong>Bounce rate</strong>${bChip(b, e ? e.c[0] : p.m28.sessions)}
            ${was != null ? `${delta(b * 100, was * 100, { invert: true, abs: true, digits: 0, dir: true })}<span class="seo-note">points vs the 28 days before</span>` : ""}</div>
          <p class="seo-note" style="margin:4px 0 0">${[e && e.c[0] ? `Engaged time ${fmtDur(e.c[2] / e.c[0])} a visit` : "",
            mob != null ? `Mobile ${fmtB(mob)}` : "", desk != null ? `Desktop ${fmtB(desk)}` : ""].filter(Boolean).join(" · ")}</p>
          ${tip ? `<p class="seo-bn-tip">💡 ${esc(tip)}</p>` : ""}</div>`;
      })()}
      <div data-pleads></div>
      <div data-pads></div>
      <h3 style="font-size:14px;margin:16px 0 6px">Clicks per week</h3>
      ${bars(p.weekly, weekLabels)}
      ${pagePanelExtras(work, p, { esc, fmtInt, fmtPos, fmtDate, delta,
        idOf: (path) => {
          const n = (s) => String(s || "").split("#")[0].split("?")[0].replace(/\/+$/, "").toLowerCase() || "/";
          const hit = data.pages.find((x) => x.path === path) || data.pages.find((x) => n(x.path) === n(path));
          return hit ? hit.id : "";
        } }, can)}`;
    panel.hidden = false;
    panel.scrollTop = 0;
    showPageTasks(p.path);
    // Google Ads visitors to this page (only shown when there are some)
    loadAds().then((A) => {
      const box = panel.querySelector("[data-pads]");
      if (box && panelId === id) box.innerHTML = adsPageHtml(A, p.path, { esc }, tkey);
    }).catch(() => { /* no Ads data: nothing to show */ });
    loadLeads().then((L) => {
      const box = panel.querySelector("[data-pleads]");
      if (box && panelId === id) box.innerHTML = leadsPageHtml(L, p.path, { esc });
    }).catch(() => { /* no enquiry data yet */ });
  }

    // This page's tasks in the panel, read again after a Check now
  function showPageTasks(path) {
    const id = panelId;
    pageTasks(path).then((list) => {
      const box = panel.querySelector("[data-ptasks]");
      if (box && panelId === id) box.innerHTML = pageTasksHtml(list);
    }).catch((e) => console.warn("Page tasks not loaded:", e));
  }
  document.addEventListener("seo:page-checked", function panelChecked(e) {
    if (!root.isConnected) { document.removeEventListener("seo:page-checked", panelChecked); return; }
    const p = !panel.hidden && data ? data.pages.find((x) => x.id === panelId) : null;
    if (p && tkey(p.path) === tkey(e.detail?.path)) showPageTasks(p.path);
  });
  
  /* ----- events (delegated) ----- */

  root.addEventListener("click", (e) => {
    const t = e.target.closest("[data-ptask],[data-ktopic],[data-wsfix],[data-wsedit],[data-tnum],[data-cmp2],[data-cmpcl],[data-tpick],[data-tshow],[data-tprm],[data-tquick],[data-tclear],[data-tmode],[data-drx],[data-kpi],[data-drtab],[data-drclose],[data-kq],[data-drask],[data-advpage],[data-prtoggle],[data-prf],[data-prall],[data-pview],[data-star],[data-pedit],[data-pcancel],[data-psave],[data-tab],[data-preset],[data-gran],[data-metric],[data-sort],[data-open],[data-close],[data-more],[data-reload],[data-logpage],[data-copyplan]");
    if (!t || !root.contains(t)) return;
    const ds = t.dataset;
    // Page panel → this task, open in Tasks
    if (ds.ptask !== undefined) {
      panel.hidden = true;
      if (work) { work.tui = work.tui || { view: "", skip: "", expand: "" }; work.tui.want = ds.ptask; }
      tab = "opps";
      history.replaceState(null, "", "#/seo/opps");
      render();
      return;
    }
    // A Fix it button (Site health, Tasks…) → the Website tab, the page open, suggestions being written.
    // data-wsfix = "path|title, desc or both|words to use (or !words to keep out)"
    if (ds.wsfix !== undefined) {
      const [path, what, ...rest] = ds.wsfix.split("|");
      if (!path) return;
      panel.hidden = true;
      tab = "website";
      siteParam = `fix:${["title", "desc", "both"].includes(what) ? what : "both"}:${encodeURIComponent(rest.join("|"))}:${path}`;
      history.replaceState(null, "", "#/seo/website");
      render();
      return;
    }

    // Page panel → the Website tab, with this page open in the editor
    if (ds.wsedit !== undefined) {
      panel.hidden = true;
      tab = "website";
      siteParam = "path:" + ds.wsedit;
      history.replaceState(null, "", "#/seo/website");
      render();
      return;
    }

    // Overview drill-downs
    if (ds.tnum !== undefined) { ui.tnum = !ui.tnum; saveTr(); render(); return; }

    // Pages: All pages or Clusters
    if (ds.pview !== undefined) { ui.pview = ds.pview === "clusters" ? "clusters" : "table"; render(); return; }

    // Head to head: open 2 pages in the Trend card (from Site health duplicates, drill-downs…)
    if (ds.cmp2 !== undefined) {
      const [a, b] = ds.cmp2.split("|");
      if (!a || !b) return;
      ui.tshow = "pages"; ui.tpages = [a, b]; ui.tmode = "sep"; saveTr();
      panel.hidden = true;
      tab = "overview";
      history.replaceState(null, "", "#/seo");
      render();
      root.querySelector("[data-trend]")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    // Head to head → Clusters, with the roles filled in (an admin saves it)
    if (ds.cmpcl !== undefined) {
      const [keep, other, role] = ds.cmpcl.split("|");
      const cls = Array.isArray(work?.settings?.clusters) ? work.settings.clusters : [];
      const hit = cls.find((x) => x && x.main && [x.main, ...(x.pages || []).map((p) => p.path)].some((p) => tkey(p) === tkey(keep) || tkey(p) === tkey(other)));
      work.cui = {
        sel: hit ? String(hit.id || "") : "", node: 0, find: "", adding: false,
        draft: hit ? null : { id: "c_" + Date.now().toString(36), name: shortT(titleOf(work, data, keep), 40), main: keep,
          pages: [{ path: other, role: role === "merge" ? "merge" : "sup" }], isNew: true },
      };
      if (hit) prToast(`These pages are already in the “${hit.name || "…"}” cluster, so it's opened.`);
      ui.pview = "clusters";
      tab = "pages";
      history.replaceState(null, "", "#/seo/pages");
      render();
      return;
    }

    // The Trend card: pages
    if (ds.tpick !== undefined) {
      addTPages([ds.tpick]);
      root.querySelector("[data-tpq]")?.focus();   // ready for the next one
      return;
    }
    if (ds.tshow !== undefined) { ui.tshow = ds.tshow; if (ui.gran === "day") ui.gran = "auto"; saveTr(); saveOv(); render(); return; }
    if (ds.tprm !== undefined) { ui.tpages = ui.tpages.filter((p) => tkey(p) !== tkey(ds.tprm)); saveTr(); render(); return; }
    if (ds.tclear !== undefined) { ui.tpages = []; saveTr(); render(); return; }
    if (ds.tmode !== undefined) { ui.tmode = ds.tmode === "sum" ? "sum" : "sep"; saveTr(); render(); return; }
    if (ds.tquick === "pri") {
      const pri = Array.isArray(work?.settings?.keyPages) ? work.settings.keyPages : [];
      if (!pri.length) { prToast("There are no priority pages yet.", true); return; }
      ui.tpages = [];
      addTPages(pri.slice(0, 5));
      return;
    }
    if (ds.drx !== undefined) { ui.drOpen = ui.drOpen === ds.drx ? "" : ds.drx; render(); return; }
    if (ds.kpi !== undefined) { ui.kpi = ui.kpi === ds.kpi ? "" : ds.kpi; ui.drtab = ""; ui.drOpen = ""; render(); return; }
    if (ds.drtab !== undefined) { ui.drtab = ds.drtab; ui.drOpen = ""; render(); return; }
    if (ds.drclose !== undefined) { ui.kpi = ""; render(); return; }
    if (ds.kq !== undefined) {   // a search: open it in Keywords
      work.ui = work.ui || { topic: "__all", qsort: "i", qdir: -1, qfilter: "", qlimit: 100, qopen: null, ostatus: "open", otype: "all" };
      Object.assign(work.ui, { topic: "__all", qfilter: ds.kq, qopen: ds.kq, qlimit: 100 });
      tab = "keywords";
      history.replaceState(null, "", "#/seo/keywords");
      render();
      return;
    }
    if (ds.ktopic !== undefined) {   // a topic tile: open its searches in Keywords
      work.ui = work.ui || { topic: "__all", qsort: "i", qdir: -1, qfilter: "", qlimit: 100, qopen: null, ostatus: "open", otype: "all" };
      Object.assign(work.ui, { topic: ds.ktopic, qfilter: "", qopen: null, qlimit: 100 });
      tab = "keywords";
      history.replaceState(null, "", "#/seo/keywords");
      render();
      return;
    }
    if (ds.drask !== undefined) {   // ask the Advisor, with the question written
      work.advPrefill = { mode: "question", text: ds.drask };
      tab = "advisor";
      history.replaceState(null, "", "#/seo/advisor");
      render();
      return;
    }
    if (ds.advpage !== undefined) {
      panel.hidden = true;
      if (work) work.advPrefill = { page: ds.advpage, mode: "page" };
      tab = "advisor";
      history.replaceState(null, "", "#/seo/advisor");
      render();
      return;
    }

    // The Overview's Priority pages card
    if (ds.prtoggle !== undefined) { prc.open = !prc.open; savePrc(); render(); return; }
    if (ds.prf !== undefined) { prc.filter = prc.filter === ds.prf ? "" : ds.prf; prc.open = true; prc.all = false; savePrc(); render(); return; }
    if (ds.prall !== undefined) { prc.all = !prc.all; savePrc(); render(); return; }

    // Priority pages (admins only). These come first, because the star sits inside clickable rows.
    if (ds.star !== undefined || ds.pedit !== undefined || ds.pcancel !== undefined || ds.psave !== undefined) {
      if (!isAdmin) return;
      priorityAction(t, ds);
      return;
    }

    if (ds.tab !== undefined) {
      panel.hidden = true;
      if (ds.rsgo && work) work.rui = { ...(work.rui || {}), v: "", kind: "", q: "", pri: false, open: ds.rsgo, scroll: true };
      tab = ds.tab;
      // replaceState doesn't fire hashchange, so the router won't remount the page
      history.replaceState(null, "", "#/seo" + (tab === "overview" ? "" : "/" + tab));
      if (data) render(); else setTabs();
    } else if (ds.preset) {
      if (ds.preset === "custom" && data) {   // start Custom from the dates showing now
        const r = currentRange();
        ui.from = r.from; ui.to = r.to;
      }
      ui.preset = ds.preset; saveOv(); render();
    }
    else if (ds.gran) { ui.gran = ds.gran; saveOv(); render(); }
    else if (ds.metric) { ui.metric = ds.metric; saveOv(); render(); }
    else if (ds.sort !== undefined) {
      if (!ds.sort) return; // the sparkline column isn't sortable
      const col = COLS.find((c) => c.key === ds.sort);
      if (ui.sortKey === ds.sort) ui.sortDir *= -1;
      else { ui.sortKey = ds.sort; ui.sortDir = col.asc || col.key === "path" ? 1 : -1; }
      renderTable();
    }
    else if (ds.copyplan !== undefined) {
      const txt = panel.querySelector("[data-plantext]")?.value || "";
      const done = (ok) => {
        t.textContent = ok ? "Copied ✓" : "Couldn't copy";
        setTimeout(() => { if (t.isConnected) t.textContent = "Copy as a brief"; }, 2000);
      };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(txt).then(() => done(true)).catch(() => done(fallbackCopy(txt)));
      else done(fallbackCopy(txt));
    }
    else if (ds.open) openPanel(ds.open);
    else if (ds.close !== undefined) panel.hidden = true;
    else if (ds.more !== undefined) { ui.limit = Infinity; renderTable(); }
    else if (ds.reload !== undefined) {
      panel.hidden = true;
      const recheck = tab === "health";
      load(true).then(() => {
        // Site health: re-check the pages fixed from here (seo-health.js picks this up)
        if (recheck && work && tab === "health") { work.recheckNow = true; render(); }
      });
    }
    else if (ds.logpage !== undefined) {
      panel.hidden = true;
      if (work) work.prefill = { url: ds.logpage };
      tab = "log";
      history.replaceState(null, "", "#/seo/log");
      render();
    }
  });

  // After a priority page changes: redraw the tab, and the panel if it's open
  function afterPriority() {
    if (tab === "pages") renderTable(); else render();
    if (!panel.hidden && panelId) openPanel(panelId);
  }

  async function priorityAction(t, ds) {
    if (ds.pedit !== undefined) { prEdit = ds.pedit; if (panelId) openPanel(panelId); return; }
    if (ds.pcancel !== undefined) { prEdit = null; if (panelId) openPanel(panelId); return; }
    t.disabled = true;
    try {
      if (ds.star !== undefined) {
        const on = await toggleStar(ctx(), ds.star);
        if (on === null) return;
        // Starred from the panel: open the details straight away to check them
        prEdit = on && !panel.hidden ? ds.star : null;
      } else {
        const val = (k) => panel.querySelector(`[data-pf="${k}"]`)?.value || "";
        await savePriorityDetails(ctx(), ds.psave, { target: val("target"), goal: val("goal"), support: val("support"), note: val("note") });
        prEdit = null;
        prToast("Saved");
      }
      afterPriority();
    } catch (err) {
      console.error("Priority page not saved:", err);
      prToast(/permission/i.test(err.message || "") ? "You don't have permission to change priority pages." : (err.message || "Couldn't save. Try again."), true);
    } finally {
      if (t.isConnected) t.disabled = false;
    }
  }

  root.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("[data-compare]")) { ui.compare = t.value; saveOv(); render(); }
    else if (t.matches("[data-tpadd]")) {
      const mm = /—\s*(\/\S*)$/.exec(t.value);
      if (mm) addTPages([mm[1]]);
    }
    else if (t.matches("[data-tcluster]") && t.value !== "") {
      const cl = (work?.settings?.clusters || []).filter((x) => x && x.main)[+t.value];
      if (cl) { ui.tpages = []; addTPages([cl.main, ...(cl.pages || []).map((p) => p.path)]); }
    }
    else if (t.matches("[data-ttopic]") && t.value !== "") {
      const tp = (work?.settings?.topics || []).filter((x) => x && Array.isArray(x.pages) && x.pages.length)[+t.value];
      if (tp) { ui.tpages = []; addTPages(tp.pages); }
    }
    else if (t.matches("[data-from],[data-to]")) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(t.value)) return;
      ui[t.matches("[data-from]") ? "from" : "to"] = t.value;
      saveOv(); render();
    }
  });

  root.addEventListener("input", (e) => {
    if (e.target.matches("[data-tpq]")) { tpActive = 0; tpRefresh(e.target); }
    else if (e.target.matches("[data-filter]")) { ui.filter = e.target.value; ui.limit = 100; renderTable(); }
    else if (e.target.matches("[data-hidezero]")) { ui.hideZero = e.target.checked; renderTable(); }
    else if (e.target.matches("[data-prionly]")) { ui.priOnly = e.target.checked; renderTable(); }
    else if (e.target.matches("[data-withleads]")) { ui.withLeads = e.target.checked; ui.limit = 100; renderTable(); }
  });

  // The page search: keep the box focused while a result is clicked (Safari doesn't focus buttons), and the keyboard
  root.addEventListener("mousedown", (e) => { if (e.target.closest("[data-tpick]")) e.preventDefault(); });
  root.addEventListener("keydown", (e) => {
    const input = e.target.closest?.("[data-tpq]");
    if (!input) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!tpLast.length) return;
      tpActive = (tpActive + (e.key === "ArrowDown" ? 1 : -1) + tpLast.length) % tpLast.length;
      tpRefresh(input);
      input.closest(".seo-tp-combo")?.querySelector(".seo-tp-opt.is-on")?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const pick = tpLast[tpActive];
      if (pick) { addTPages([pick.path]); root.querySelector("[data-tpq]")?.focus(); }
    } else if (e.key === "Escape") {
      input.value = "";
      input.blur();
    }
  });

  const onKey = (e) => {
    if (!document.body.contains(panel)) { document.removeEventListener("keydown", onKey); return; }
    if (e.key === "Escape") panel.hidden = true;
    // Enter or Space on a drill-down row opens it
    const row = e.target.closest?.("[data-drx]");
    if (row && root.contains(row) && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); row.click(); }
  };
  document.addEventListener("keydown", onKey);

  document.addEventListener("click", function outside(e) {
    if (!document.body.contains(panel)) { document.removeEventListener("click", outside); return; }
    // A button that redraws the panel (Edit, Save, Cancel, Unstar) is already gone from the page here: that's still a click inside it
    if (!e.target.isConnected) return;
    if (document.body.classList.contains("seo-dragging")) return;
    if (!panel.hidden && !panel.contains(e.target) && !e.target.closest("[data-open]")) panel.hidden = true;
  });

  setTabs();
  await load(false);
}
// My dashboard → Start & end of day (Admins only).
// The card: today, or the last day people worked, with whoever needs a look first.
// The window: one person's whole day (mood, SEO tasks, answers, kit), next / previous,
// and Mark as reviewed with a note back to them (also marks their SEO day reviewed).
// The full report is at #/home/days.
import { listKitDays } from "./inventory-api.js";
import { MOODS } from "./end-of-day-api.js";
import { isAdmin } from "./perms.js";
import { mountDayReport } from "./reports.js";
import { showToast } from "./utils.js";
import { callApi } from "./appointments.js";
import { listReviewsOn, saveReview, removeReview } from "./eod-reviews.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const toDate = (v) => (!v ? null : v instanceof Date ? v : typeof v.toDate === "function" ? v.toDate() : new Date(v));
const timeOf = (v) => { const d = toDate(v); return d && !isNaN(d) ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : ""; };
const face = (v) => { const m = MOODS.find(([n]) => n === Math.round(v)); return m ? m[1] : ""; };
const moodLabel = (v) => { const m = MOODS.find(([n]) => n === Math.round(v)); return m ? m[2] : ""; };
const off = (n) => Math.abs(Number(n) || 0) > 0.001;
const fmt = (n) => String(+Number(n || 0).toFixed(1));
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (d) => (d && !isNaN(d) ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : "");
const startOf = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const niceKey = (key, long = false) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU",
    long ? { weekday: "long", day: "numeric", month: "long" } : { weekday: "short", day: "numeric", month: "short" }) : "";
};
const lastLabel = (key) => (key === keyOf(addDays(startOf(new Date()), -1)) ? "Yesterday" : niceKey(key));
const firstName = (n) => String(n || "").trim().replace(/^(dr|prof)\.?\s+/i, "").split(/\s+/)[0] || "them";
const initials = (n) => String(n || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";
const hue = (s) => [...String(s || "")].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const avatar = (n) => `<span class="tk-av" style="--h:${hue(n)}">${esc(initials(n))}</span>`;
const dayOf = (d) => d.dateKey || keyOf(toDate((d.start && d.start.at) || (d.end && d.end.at)));
// Kit day records are saved as <uid>__<day>: the ID gives the staff ID if the field isn't there
const uidOf = (d) => String(d.staffUid || d.uid || String(d.id || "").split("__")[0] || "");
const answersOf = (e) => (e && Array.isArray(e.answers) ? e.answers : []);
const seoAnswer = (e) => answersOf(e).find((a) => a.id === "q_seo" && String(a.text || "").trim()) || null;
const SEO_REVIEW = (key) => `#/seo/tasks/review/${encodeURIComponent(key)}`;   // the same page as the Admin email's link
const CAL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';

const VIEW_KEY = "dm.days.view";
const readView = () => { try { return localStorage.getItem(VIEW_KEY) === "last" ? "last" : "today"; } catch { return "today"; } };
const saveView = (v) => { try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };

/* ---------- The full report page ---------- */

export function mountStaffDays(container) {
  const root = document.createElement("section");
  root.className = "page wide";
  container.replaceChildren(root);
  if (!isAdmin()) {
    root.innerHTML = '<div class="state"><strong>Admins only</strong>Start and End of Day reports are for Admins.</div>';
    return;
  }
  root.innerHTML = `
    <a class="back-link" href="#/home">← My dashboard</a>
    <div class="fb-head">
      <div><h2>Start &amp; end of day</h2>
        <p class="muted">Each person's Start of Day kit count, End of Day count and answers.
          An overnight kit difference opens an investigation automatically.</p></div>
      <div class="fb-head-actions"><a class="btn-ghost" href="#/tasks/end-of-day">Edit End of day questions</a></div>
    </div>
    <div data-role="body"></div>`;
  mountDayReport(root.querySelector('[data-role="body"]'));
}

/* ---------- The data: today, and the last day anyone worked (shared by the card and Needs you now) ---------- */

let cache = null;
function loadDays() {
  if (cache && Date.now() - cache.at < 20000) return cache.p;
  const p = (async () => {
    const today = startOf(new Date());
    const [todays, recent] = await Promise.all([listKitDays(today, addDays(today, 1)), listKitDays(addDays(today, -7), today)]);
    const todayKey = keyOf(today);
    const lastKey = recent.map(dayOf).filter(Boolean).sort().pop() || "";
    const reviews = (key) => (key ? listReviewsOn(key).catch((err) => { console.warn("Reviews not loaded:", err); return new Map(); })
      : Promise.resolve(new Map()));
    const [rT, rL] = await Promise.all([reviews(todayKey), reviews(lastKey)]);
    return {
      today: { key: todayKey, days: todays, reviews: rT },
      last: { key: lastKey, days: recent.filter((d) => dayOf(d) === lastKey), reviews: rL },
    };
  })();
  cache = { at: Date.now(), p };
  p.catch(() => { if (cache && cache.p === p) cache = null; });
  return p;
}

// The SEO comparison for a day (Apps Script, Admins): per person, how many lines to check. Loaded after the card shows.
const seoCache = new Map();   // day → { at, p }
function loadSeo(key) {
  const c = seoCache.get(key);
  if (c && Date.now() - c.at < 60000) return c.p;
  const p = callApi({ action: "seoEod", op: "day", day: key })
    .then((r) => new Map((r.people || []).map((x) => {
      const n = (x.report && x.report.counts) || {};
      return [String(x.uid), { flags: Number(n.flags) || 0, warns: Number(n.warns) || 0, saved: !!x.saved }];
    })))
    .catch((err) => { console.warn("SEO end of day not loaded:", err); seoCache.delete(key); return null; });
  seoCache.set(key, { at: Date.now(), p });
  return p;
}

function rowOf(d, reviews, seoMap = null) {
  const s = d.start || null, e = d.end || null;
  const sItems = (s && s.items) || [];
  const items = [...((s && !s.notInjecting && s.items) || []), ...((e && e.items) || [])];
  const overnight = sItems.some((it) => it.overnight && it.overnight.compared && off(it.overnight.gap));
  const diff = items.some((it) => off(it.variance));
  const unknown = sItems.some((it) => Array.isArray(it.unknown) && it.unknown.length);
  const answers = answersOf(e);
  const moodA = answers.find((a) => a.type === "mood" && Number(a.value));
  const mood = moodA ? Number(moodA.value) : null;
  const kit = s && s.notInjecting ? ["info", "Not injecting"]
    : overnight ? ["bad", "Overnight difference"]
    : diff || unknown ? ["warn", "Kit difference"]
    : items.length ? ["ok", "Kit matched"] : null;
  const uid = uidOf(d);
  const si = uid && seoMap ? seoMap.get(uid) || null : null;
  return {
    d, uid, name: d.staffName || "—", start: s ? toDate(s.at) : null, end: e ? toDate(e.at) : null,
    mood, low: mood !== null && mood <= 2, kit, overnight,
    help: answers.some((a) => a.type === "taskflags" && /need help/i.test(String(a.text || ""))),
    seo: !!seoAnswer(e), seoInfo: si, seoFlags: si ? si.flags : 0, seoWarns: si ? si.warns : 0,
    rev: uid ? reviews.get(uid) || null : null,
  };
}
// Needs a look first: overnight difference, asked for help or SEO doesn't match, a rough day, then not reviewed yet
const need = (r) => (r.overnight ? 0 : r.help || r.seoFlags ? 1 : r.low ? 2 : r.end && !r.rev ? 3 : !r.end ? 4 : 5);
const byNeed = (a, b) => need(a) - need(b) || a.name.localeCompare(b.name, "en-AU");
const openCount = (v) => v.days.map((d) => rowOf(d, v.reviews)).filter((r) => r.end && r.uid && !r.rev).length;
const seoTag = (r) => (r.seoFlags ? `<span class="inv-flag is-bad">SEO: ${r.seoFlags} to check</span>`
  : r.seoWarns ? `<span class="inv-flag is-warn">SEO: ${r.seoWarns} to look at</span>`
  : r.seo ? `<span class="inv-flag ${r.seoInfo ? "is-ok" : "is-info"}">SEO${r.seoInfo ? " ✓" : ""}</span>` : "");

// For Needs you now: the last working day's reports not reviewed yet
export async function daysToReview() {
  if (!isAdmin()) return null;
  const v = await loadDays();
  if (!v.last.key) return null;
  const open = v.last.days.map((d) => rowOf(d, v.last.reviews)).filter((r) => r.end && r.uid && !r.rev);
  return { label: lastLabel(v.last.key), key: v.last.key, count: open.length,
    help: open.filter((r) => r.help || r.low || r.overnight).length };
}

/* ---------- The card on My dashboard ---------- */

let current = null;
export function setDayView(v) {
  const host = current;
  const sd = host && host.isConnected ? host._sd : null;
  const view = v === "last" ? "last" : "today";
  if (sd && view === "last" && !sd.views.last.key) return;
  saveView(view);
  if (sd) { sd.view = view; draw(host); }
}

export async function renderDayCard(host, { staff = null } = {}) {
  if (!host) return;
  if (!isAdmin()) { host.remove(); return; }
  current = host;
  // The header is drawn once (so its collapse button stays); only the body below it changes
  host.innerHTML = `<div class="md-card-head"><span class="md-hic">${CAL}</span><h3>Start &amp; end of day</h3>
      <a class="md-link" href="#/home/days">Full report →</a></div>
    <div data-role="sd-body"><div class="skeleton" style="height:90px;border-radius:10px"></div></div>`;
  try {
    const views = await loadDays();
    if (!host.isConnected) return;
    host._sd = { staff, views, view: readView(), rows: [] };
    if (host._sd.view === "last" && !views.last.key) host._sd.view = "today";
    draw(host);
    bind(host);
  } catch (err) {
    console.error("Start & end of day card failed:", err);
    const body = host.querySelector('[data-role="sd-body"]');
    if (body) body.innerHTML = `<p class="tb-none tb-bad">${err && err.code === "permission-denied"
      ? "Blocked. Check the inv_kitdays Firestore rule has been published." : "Couldn't load the days."}</p>`;
  }
}

function draw(host) {
  const sd = host._sd;
  const body = host.querySelector('[data-role="sd-body"]');
  if (!sd || !body) return;
  const v = sd.views[sd.view];
  const last = sd.views.last;
  const rows = v.days.map((d) => rowOf(d, v.reviews, v.seo)).sort(byNeed);
  sd.rows = rows;

  // The SEO comparison follows a moment later (only when someone answered about SEO tasks)
  if (v.key && v.seo === undefined && !v.seoP && rows.some((r) => r.seo)) {
    v.seoP = loadSeo(v.key).then((m) => {
      v.seo = m || null;
      if (host.isConnected && host._sd && host._sd.views[host._sd.view] === v) draw(host);
    });
  }

  const tab = (k, label, n, dis = false) => `<button type="button" role="tab" class="sdv-tab${sd.view === k ? " is-on" : ""}"
    data-sd-view="${k}" aria-selected="${sd.view === k}"${dis ? " disabled" : ""}>${esc(label)}${n ? `<em title="${n} to review">${n}</em>` : ""}</button>`;
  const tabs = `<div class="sdv-tabs" role="tablist">${tab("today", "Today", openCount(sd.views.today))}${
    tab("last", last.key ? lastLabel(last.key) : "Earlier", last.key ? openCount(last) : 0, !last.key)}</div>`;

  if (!rows.length) {
    const goLast = sd.view === "today" && last.days.length
      ? `<button type="button" class="lh-btn" data-sd-view="last">See ${esc(lastLabel(last.key) === "Yesterday" ? "yesterday" : niceKey(last.key))} →</button>` : "";
    body.innerHTML = `${tabs}<div class="sdv-empty"><p>${sd.view === "today"
      ? "Nobody has started or ended their day yet today." : "Nothing from the past week."}</p>${goLast}</div>`;
    return;
  }

  const moods = rows.map((r) => r.mood).filter((m) => m !== null);
  const avg = moods.length ? moods.reduce((a, n) => a + n, 0) / moods.length : null;
  const toReview = rows.filter((r) => r.end && r.uid && !r.rev).length;
  const nOver = rows.filter((r) => r.overnight).length;
  const stats = `<div class="md-stats">
    <div><strong>${rows.filter((r) => r.start).length}</strong><span>Started</span></div>
    <div><strong>${rows.filter((r) => r.end).length}</strong><span>Ended</span></div>
    <div><strong>${avg === null ? "—" : `${face(avg)} ${avg.toFixed(1)}`}</strong><span>How the day went</span></div>
    <div><strong class="${toReview ? "sdv-num-warn" : ""}">${toReview}</strong><span>To review</span></div>
    ${nOver ? `<div><strong class="rp-neg">${nOver}</strong><span>Overnight differences</span></div>` : ""}
  </div>`;

  const rowHtml = (r, i) => {
    const tags = [
      r.kit ? `<span class="inv-flag is-${r.kit[0]}">${esc(r.kit[1])}</span>` : "",
      r.help ? '<span class="inv-flag is-bad">Needs help</span>' : "",
      seoTag(r),
    ].join("");
    const status = !r.end ? '<span class="sdv-status">Still working</span>'
      : r.rev ? '<span class="sdv-status is-done">Reviewed ✓</span>'
      : r.uid ? '<span class="sdv-status is-todo">Review ›</span>' : '<span class="sdv-status">View ›</span>';
    const times = `${r.start ? timeOf(r.start) : "No start"} → ${r.end ? timeOf(r.end) : "not ended"}`;
    const cls = r.overnight || r.help || r.seoFlags ? " is-alert" : r.low ? " is-low" : "";
    return `<li><button type="button" class="sdv-row${cls}" data-day-i="${i}" aria-label="Open ${esc(r.name)}'s day">
      ${avatar(r.name)}
      <span class="sdv-who"><strong>${esc(r.name)}</strong><small>${esc(times)}</small></span>
      <span class="sdv-mood"${r.mood !== null ? ` title="${esc(moodLabel(r.mood))} (${r.mood} of 5)"` : ""}>${r.mood !== null ? face(r.mood) : ""}</span>
      <span class="sdv-tags">${tags}</span>${status}</button></li>`;
  };
  body.innerHTML = `${tabs}${stats}<ul class="sdv-list">${rows.map(rowHtml).join("")}</ul>
    ${toReview ? '<p class="sdv-hint">Tap a name to see their whole day and mark it reviewed.</p>' : ""}`;
}

function bind(host) {
  if (host.dataset.sdBound) return;
  host.dataset.sdBound = "1";
  host.addEventListener("click", (ev) => {
    const t = ev.target.closest("[data-sd-view]");
    if (t) { if (!t.disabled) setDayView(t.dataset.sdView); return; }
    const b = ev.target.closest("[data-day-i]");
    const i = b ? Number(b.dataset.dayI) : -1;
    if (b && host._sd && host._sd.rows[i]) openDayDetail(host, i);
  });
}

/* ---------- One person's whole day ---------- */

function kitTable(s, e) {
  if (s && s.notInjecting) return '<p class="muted">Not injecting this day.</p>';
  const by = new Map();
  const put = (it, f) => {
    const id = it.productId || it.productName || "?";
    const x = by.get(id) || { name: "", unit: "", start: null, used: null, end: null, diff: 0, overnight: null };
    if (!x.name && it.productName) x.name = it.productName;
    if (!x.unit && it.doseUnit) x.unit = it.doseUnit;
    if (f === "start") {
      x.start = it.counted;
      if (it.overnight && it.overnight.compared && off(it.overnight.gap)) x.overnight = Number(it.overnight.gap);
    } else {
      x.end = it.counted;
      x.used = it.usedToday;
      if (off(it.variance)) x.diff = Number(it.variance);
    }
    by.set(id, x);
  };
  if (s) (s.items || []).forEach((it) => put(it, "start"));
  if (e) (e.items || []).forEach((it) => put(it, "end"));
  const rows = [...by.values()];
  if (!rows.length) return "";
  const num = (v, unit) => (v === null || v === undefined || v === "" ? "—" : `${fmt(v)}${unit ? ` ${esc(unit)}` : ""}`);
  const sign = (n) => `${n > 0 ? "+" : ""}${fmt(n)}`;
  return `<div class="rp-scroll"><table class="inv-table">
    <thead><tr><th>Product</th><th>Start</th><th>Used</th><th>End</th><th>Difference</th></tr></thead>
    <tbody>${rows.map((x) => `<tr><td>${esc(x.name || "Product")}</td>
      <td>${num(x.start, x.unit)}${x.overnight !== null ? ` <span class="inv-flag is-bad" title="Compared with last night's count">Overnight ${sign(x.overnight)}</span>` : ""}</td>
      <td>${num(x.used, x.unit)}</td><td>${num(x.end, x.unit)}</td>
      <td>${x.diff ? `<span class="inv-flag is-warn">${sign(x.diff)}</span>` : x.end !== null ? "✓" : "—"}</td></tr>`).join("")}</tbody>
  </table></div>`;
}

// "Title: Done (note)" lines, as End of Day writes them, then "Also: …"
function seoList(text) {
  const lines = String(text || "").split("\n");
  const at = lines.findIndex((l) => /^Also: /.test(l.trim()));
  const tasks = (at === -1 ? lines : lines.slice(0, at)).map((l) => l.trim()).filter(Boolean);
  const also = at === -1 ? "" : lines.slice(at).join("\n").trim().replace(/^Also: /, "");
  const TONE = { "Done": "is-ok", "Worked on it": "is-warn", "Didn't get to it": "" };
  return `<ul class="sdv-seo">${tasks.map((l) => {
    const m = /^(.*): (Done|Worked on it|Didn't get to it)(?: \((.*)\))?$/.exec(l);
    if (!m) return `<li><span class="sdv-seo-t">${esc(l)}</span></li>`;
    return `<li><span class="sdv-seo-t">${esc(m[1])}${m[3] ? `<small>${esc(m[3])}</small>` : ""}</span>
      <span class="inv-flag ${TONE[m[2]]}">${esc(m[2])}</span></li>`;
  }).join("")}</ul>${also ? `<p class="sdv-seo-also"><b>Also:</b> ${esc(also)}</p>` : ""}`;
}

// The line under the SEO tasks: what the comparison with the board found
function seoSummary(r) {
  if (!r.seoInfo) return "";
  const bits = [];
  if (r.seoFlags) bits.push(`${r.seoFlags} to check`);
  if (r.seoWarns) bits.push(`${r.seoWarns} to look at`);
  return `<p class="sdv-seo-sum ${bits.length ? "is-warn" : "is-ok"}">${bits.length
    ? `Compared with the board: ${esc(bits.join(" · "))}` : "✓ Everything matches the board"}</p>`;
}

function reviewHtml(r, first, showForm) {
  if (!r.d.end) return `<p class="muted">Once ${esc(first)} ends this day, you can mark it reviewed.</p>`;
  if (!r.uid) return '<p class="muted">This day can\'t be marked reviewed (the record has no staff ID).</p>';
  if (showForm) {
    return `<label class="lh-field"><span class="lh-label">Note to ${esc(first)} <small>(optional · shows on their dashboard)</small></span>
      <textarea class="fe-input" data-sd-note rows="2" maxlength="1000" placeholder="e.g. Great work on the FAQ pages today!">${
        esc(r.rev ? r.rev.note || "" : "")}</textarea></label>`;
  }
  const rv = r.rev;
  const at = toDate(rv.reviewedAt);
  const when = at && !isNaN(at) ? at.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  return `<div class="sdv-reviewed"><b>✓ Reviewed</b><span class="muted">${esc([rv.reviewedBy && `by ${rv.reviewedBy}`, when].filter(Boolean).join(" · "))}</span>
    ${rv.note ? `<blockquote>${esc(rv.note)}</blockquote><small class="muted">${rv.seenAt
      ? `${esc(first)} has seen your note.` : `${esc(first)} will see this on their dashboard.`}</small>` : ""}
    <div class="sdv-rev-acts"><button type="button" class="rc-link" data-sd="edit">${rv.note ? "Change note" : "Add a note"}</button>
      <button type="button" class="rc-link" data-sd="undo">Undo review</button></div></div>`;
}

// Keeps SEO → Tasks → Review in step with the dashboard (never holds anything up)
function syncSeoReview(r, key, extra) {
  if (!r.seo && !r.seoInfo) return;
  callApi({ action: "seoEod", op: "review", uid: r.uid, day: key, ...extra })
    .catch((err) => console.warn("SEO review not updated:", err));
}

function openDayDetail(host, startAt) {
  const sd = host._sd;
  const v = sd.views[sd.view];
  const rows = sd.rows;
  const n = rows.length;
  let i = startAt;
  let editing = false;
  let changed = false;
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog th-dialog sdv-dlg";
  const refresh = () => { changed = true; if (host.isConnected) draw(host); };
  const nextOpen = (from) => {
    for (let k = 1; k < n; k++) { const j = (from + k) % n; const x = rows[j]; if (x.end && x.uid && !x.rev) return j; }
    return -1;
  };
  const go = (step) => { i = (i + step + n) % n; editing = false; render(); };

  const render = () => {
    const r = rows[i];
    const s = r.d.start || null, e = r.d.end || null;
    const first = firstName(r.name);
    const answers = answersOf(e).filter((a) => String(a.text || "").trim() && a.type !== "mood" && a.id !== "q_seo");
    const seoA = seoAnswer(e);
    const kit = kitTable(s, e);
    const showForm = !!(e && r.uid) && (!r.rev || editing);
    const tags = [
      r.kit ? `<span class="inv-flag is-${r.kit[0]}">${esc(r.kit[1])}</span>` : "",
      r.help ? '<span class="inv-flag is-bad">Needs help</span>' : "",
      seoTag(r),
    ].join("");
    dlg.innerHTML = `<div class="lh-form">
      <div class="lh-dialog-head sdv-head">${avatar(r.name)}
        <div><h3>${esc(r.name)}</h3><p>${esc(niceKey(v.key, true))} · ${s ? `Started ${esc(timeOf(s.at))}` : "No Start of Day"} · ${
          e ? `Ended ${esc(timeOf(e.at))}` : "Hasn't ended their day yet"}</p></div>
        ${n > 1 ? `<div class="sdv-nav"><button type="button" class="lh-btn is-quiet" data-sd="prev" aria-label="Previous person">‹</button>
          <span>${i + 1} of ${n}</span><button type="button" class="lh-btn is-quiet" data-sd="next" aria-label="Next person">›</button></div>` : ""}
      </div>
      ${tags ? `<div class="sdv-tags sdv-dtags">${tags}</div>` : ""}
      ${r.mood !== null ? `<div class="sdv-moodbig${r.low ? " is-low" : ""}"><span aria-hidden="true">${face(r.mood)}</span>
        <div><b>${esc(moodLabel(r.mood))}</b><small>How ${esc(first)}'s day went</small></div></div>` : ""}
      ${seoA ? `<section class="eod-sec"><h4>SEO tasks</h4>${seoList(seoA.text)}${seoSummary(r)}
        <a class="lh-btn" href="${SEO_REVIEW(v.key)}" data-close>${r.seoFlags || r.seoWarns ? "See what doesn't match →" : "Compare with the SEO board →"}</a></section>` : ""}
      <section class="eod-sec"><h4>Answers</h4>${answers.length
        ? `<dl class="eod-answers">${answers.map((a) => `<dt>${esc(a.label)}</dt><dd${
          a.type === "taskflags" && /need help/i.test(a.text) ? ' class="sdv-help"' : ""}>${esc(a.text)}</dd>`).join("")}</dl>`
        : `<p class="muted">${e ? "No other answers." : `${esc(first)} hasn't ended this day yet.`}</p>`}</section>
      ${kit ? `<section class="eod-sec"><h4>Kit</h4>${kit}</section>` : ""}
      <section class="eod-sec sdv-review"><h4>Review</h4>${reviewHtml(r, first, showForm)}</section>
      <p class="lh-error" role="alert" hidden data-sd-err></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-sd="close">Close</button>
        ${showForm ? `<button type="button" class="lh-btn is-primary" data-sd="mark">${editing ? "Save note" : "✓ Mark as reviewed"}</button>` : ""}
      </div></div>`;
    dlg.scrollTop = 0;
    const f = editing ? dlg.querySelector("[data-sd-note]") : dlg.querySelector('[data-sd="mark"], [data-sd="next"], [data-sd="close"]');
    if (f) f.focus({ preventScroll: true });
  };

  dlg.addEventListener("click", async (ev) => {
    if (ev.target.closest("[data-close]")) { dlg.close(); return; }
    const b = ev.target.closest("[data-sd]");
    if (!b || b.disabled) return;
    const act = b.dataset.sd;
    if (act === "close") { dlg.close(); return; }
    if (act === "prev" || act === "next") { go(act === "next" ? 1 : -1); return; }
    if (act === "edit") { editing = true; render(); return; }
    const r = rows[i];
    const first = firstName(r.name);
    const label = b.textContent;
    const err = dlg.querySelector("[data-sd-err]");
    const fail = (ex) => {
      console.error("Review not saved:", ex);
      err.textContent = ex && ex.code === "permission-denied"
        ? "Couldn't save. Check the eod_reviews Firestore rule has been published." : "Couldn't save. Check your connection and try again.";
      err.hidden = false;
      b.disabled = false;
      b.textContent = label;
    };
    b.disabled = true;
    b.textContent = "Saving…";
    if (act === "undo") {
      try { await removeReview(v.key, r.uid); } catch (ex) { fail(ex); return; }
      syncSeoReview(r, v.key, { clear: true });
      r.rev = null;
      v.reviews.delete(r.uid);
      editing = false;
      refresh();
      render();
      showToast("Review undone.");
      return;
    }
    if (act === "mark") {
      const note = (dlg.querySelector("[data-sd-note]")?.value || "").trim().slice(0, 1000);
      const wasEditing = editing;
      let rec;
      try { rec = await saveReview({ key: v.key, uid: r.uid, name: r.name, note }, sd.staff); } catch (ex) { fail(ex); return; }
      syncSeoReview(r, v.key, { note });
      r.rev = rec;
      v.reviews.set(r.uid, rec);
      editing = false;
      refresh();
      const j = wasEditing ? -1 : nextOpen(i);
      if (j !== -1) { i = j; showToast(`Reviewed ✓ Next: ${rows[j].name}`); }
      else showToast(note ? `Saved. ${first} will see your note on their dashboard.` : wasEditing ? "Saved." : "Reviewed ✓ That's everyone.");
      render();
    }
  });
  dlg.addEventListener("keydown", (ev) => {
    if (n < 2 || ev.target.closest("textarea, input")) return;
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") { ev.preventDefault(); go(ev.key === "ArrowRight" ? 1 : -1); }
  });
  dlg.addEventListener("close", () => {
    dlg.remove();
    if (changed) window.dispatchEvent(new Event("eodreview:changed"));   // My dashboard updates Needs you now
  });
  document.body.appendChild(dlg);
  render();
  dlg.showModal();
}
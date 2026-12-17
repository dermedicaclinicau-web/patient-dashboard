// seo-workcard.js — SEO → Overview: the work behind the numbers.
// The hero (a verdict, the 12-week trend, changes that helped, today's tasks, clicks waiting in tasks),
// the "Work and results" card (Done in these dates as a timeline, What works for you, To do next),
// and the tags on Gaining and Losing clicks.
// Reads seo_tasks and seo_task_days/<today> (the same as Tasks). Everything else comes from loadWork().
import { db } from "./firebase-config.js";
import { doc, getDoc, getDocs, collection, query, where } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { npath, titleOf, pageOf, trackChip, VERDICT, KIND_LABEL, complianceWords, priorityOf } from "./seo-work.js";
import { priorityRows } from "./seo-priority.js";
import { gbpReplyCount } from "./seo-gbp.js";

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" });
const todayPerth = () => DAY.format(new Date());
const tsDate = (t) => (t?.toDate ? t.toDate() : t ? new Date(t) : null);
const plural = (n, w) => `${Number(n).toLocaleString("en-AU")} ${w}${n === 1 ? "" : "s"}`;
const shortT = (s, n = 42) => (String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s));

// The result for one Change log entry: by its id, or the same page on the same day (the same as the Change log uses)
function trackOfLog(w, e) {
  const ts = w?.tracks || [];
  return ts.find((T) => (T.logs || []).some((l) => (typeof l === "string" ? l : l?.id) === e.id))
    || (e.url ? ts.find((T) => T.date === e.date && npath(T.path) === npath(e.url)) : null) || null;
}

/* ---------- today's Tasks (read again after a minute, so ticks made in Tasks show here) ---------- */

let TS = null, TSp = null;
export const peekTasks = () => TS;
export const clearTasks = () => { TS = null; };
export const tasksStale = () => !TSp && (!TS || Date.now() - TS.at > 60000);
export function loadTasks() {
  if (TSp) return TSp;
  TSp = (async () => {
    const day = todayPerth();
    try {
      const [ts, waiting] = await Promise.all([getDocs(collection(db, "seo_tasks")),
        getDocs(query(collection(db, "social_posts"), where("status", "==", "waiting"))).then((s) => s.size).catch(() => 0)]);   // no Social access: 0
      const tasks = ts.docs.map((d) => ({ steps: {}, order: [], ...d.data(), id: d.id }));
      // Today on the Board: assigned tasks due today or overdue, and those finished today
      const doneDay = (t) => { const d = tsDate(t.doneAt); return d && !isNaN(d) ? DAY.format(d) : ""; };
      const ids = tasks.filter((t) => t.assignee && t.status !== "dismissed" && /^\d{4}-\d{2}-\d{2}$/.test(t.due || "")
        && (t.status === "done" ? doneDay(t) === day : t.due <= day)).map((t) => t.id);
      TS = { at: Date.now(), day, tasks, ids, waiting };
    } catch (e) {
      console.warn("Tasks not read for the Overview:", e);
      TS = { at: Date.now(), day, tasks: [], ids: null, failed: true };
    }
    return TS;
  })().finally(() => { TSp = null; });
  return TSp;
}

const stepsOf = (t) => (t.order || []).map((id) => t.steps?.[id]).filter((s) => s && s.text);
const doneish = (s) => s.status === "confirmed" || s.status === "done";
const finished = (t) => t.status === "done" || (stepsOf(t).length > 0 && stepsOf(t).every(doneish));
const isOpen = (t) => t.status !== "dismissed" && !finished(t);

// Today's list: tasks finished, steps done and steps waiting for tonight's check. null = not made yet (or not loaded)
function todayInfo() {
  if (!TS || TS.failed || !TS.ids) return null;
  const list = TS.ids.map((id) => TS.tasks.find((t) => t.id === id)).filter(Boolean);
  const st = list.flatMap(stepsOf);
  return { total: list.length, done: list.filter(finished).length, steps: st.length,
    a: st.filter(doneish).length, b: st.filter((s) => s.status === "ticked").length };
}
// Rough clicks a month the open tasks are worth (from each task's plan), or null while loading
const openGain = () => (!TS || TS.failed ? null : Math.round(TS.tasks
  .filter((t) => isOpen(t) && (!t.skipUntil || t.skipUntil <= TS.day)).reduce((a, t) => a + (Number(t.gain) || 0), 0)));
// Steps ticked in Tasks that tonight's check couldn't find on the website
const missingSteps = () => (!TS ? 0 : TS.tasks.filter(isOpen).flatMap(stepsOf)
  .filter((s) => s.missing && (!s.status || s.status === "todo")).length);

// The work on one page: its latest change in the last 8 weeks (with its result), and its open tasks
function workOn(c, path) {
  const k = npath(path);
  const since = c.h.addDays(c.data.ov.periodEnd, -56);
  const log = (c.work.log || []).find((e) => e.url && npath(e.url) === k && e.date >= since) || null;   // newest first
  const open = TS ? TS.tasks.filter((t) => npath(t.path) === k && isOpen(t)) : [];
  return {
    log, T: log ? trackOfLog(c.work, log) : null, open: open.length,
    today: !!(TS && TS.ids && open.some((t) => TS.ids.includes(t.id))), known: !!TS && !TS.failed,
  };
}

/* ---------- small pictures ---------- */

function ring(frac, tone, label) {
  const r = 20, L = 2 * Math.PI * r, f = Math.max(0, Math.min(1, Number(frac) || 0));
  return `<svg class="seo-ow-ring" viewBox="0 0 50 50" aria-hidden="true">
    <circle cx="25" cy="25" r="${r}" class="bg"/>
    ${f > 0 ? `<circle cx="25" cy="25" r="${r}" class="fg is-${tone}" stroke-dasharray="${(L * f).toFixed(1)} ${L.toFixed(1)}" transform="rotate(-90 25 25)"/>` : ""}
    <text x="25" y="29" text-anchor="middle">${label}</text></svg>`;
}

// Site clicks for the 12 weeks up to the end of these dates; weeks inside the dates are darker
function weekBars(c, r) {
  const h = c.h, weeks = [];
  for (let i = 11; i >= 0; i--) {
    const e = h.addDays(r.to, -7 * i), s = h.addDays(e, -6);
    weeks.push({ s, e, v: h.sumRange(c.data.days, s, e).clicks });
  }
  const max = Math.max(1, ...weeks.map((x) => x.v));
  const W = 96, H = 46, bw = W / 12;
  return `<svg class="seo-ow-bars" viewBox="0 0 ${W} ${H}" aria-hidden="true">${weeks.map((x, i) => {
    const bh = Math.max(2, (x.v / max) * (H - 4));
    return `<rect x="${(i * bw + 1).toFixed(1)}" y="${(H - bh).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5"
      class="${x.e >= r.from ? "on" : ""}"><title>${h.fmtDate(x.s, false)} – ${h.fmtDate(x.e)}: ${h.fmtInt(x.v)} clicks</title></rect>`;
  }).join("")}</svg>`;
}

// Growing, holding steady or slipping: treatment-search clicks (or all clicks) and key events vs the comparison
function verdictOf({ cur, prev }) {
  if (!prev) return null;
  const nb = cur.nonBrand != null && prev.nonBrand != null;
  const k = nb ? "nonBrand" : "clicks";
  const pc = (x, y) => (y ? (x - y) / y : 0);
  const cl = pc(cur[k], prev[k]);
  const keOk = prev.conversions >= 10;
  const ke = keOk ? pc(cur.conversions, prev.conversions) : 0;
  const sg = (v) => `${v >= 0 ? "+" : "−"}${Math.abs(Math.round(v * 100))}%`;
  const why = `${nb ? "Treatment-search clicks" : "Clicks"} ${sg(cl)}${keOk ? `, key events ${sg(ke)}` : ""}, vs the comparison dates`;
  if (cl <= -0.05 || ke <= -0.25) return { tone: "red", label: "Slipping", why };
  if (cl >= 0.05 && ke > -0.2) return { tone: "green", label: "Growing", why };
  return { tone: "amber", label: "Holding steady", why };
}

/* ---------- the tag under a page in Gaining / Losing clicks ---------- */

export function moverTag(c, path, losing = false) {
  injectCss();
  const x = workOn(c, path), h = c.h;
  if (x.log) {
    const T = x.T;
    const res = !T ? "" : T.status === "undone" ? "changed back"
      : T.status === "final" ? String((VERDICT[T.verdict] || [""])[0]).toLowerCase() : "measuring";
    const tone = T && T.status === "final" ? ({ helped: "green", worse: "red" }[T.verdict] || "grey") : "blue";
    return `<span class="seo-ow-tag is-${tone}" title="${h.esc(x.log.title || "")}">Changed ${h.fmtDate(x.log.date, false)}${res ? ` · ${h.esc(res)}` : ""}</span>`;
  }
  if (x.today) return `<span class="seo-ow-tag is-blue">Due today</span>`;
  if (x.open) return `<span class="seo-ow-tag is-blue">Task waiting</span>`;
  return losing && x.known ? `<span class="seo-ow-tag is-amber">No action yet</span>` : "";
}

/* ---------- Done in these dates (a timeline) ---------- */

const bucket = (T) => (!T ? "none" : T.status === "undone" ? "undone"
  : T.status === "final" ? (T.verdict === "thin" ? "flat" : T.verdict) : "measuring");
const RANK = { worse: 0, helped: 1, measuring: 2, flat: 3, undone: 4, none: 5 };

function doneInfo(c, r) {
  const w = c.work, h = c.h;
  const logs = (w.log || []).filter((e) => e.date >= r.from && e.date <= r.to);
  const inR = (t) => { const d = tsDate(t); if (!d || isNaN(d)) return false; const k = DAY.format(d); return k >= r.from && k <= r.to; };
  const tasksDone = TS && !TS.failed ? TS.tasks.filter((t) => t.status === "done" && inR(t.doneAt)).length : 0;
  const rows = logs.map((e) => { const T = trackOfLog(w, e); return { e, T, b: bucket(T) }; });
  const n = (k) => rows.filter((x) => x.b === k).length;
  const info = { n: logs.length, helped: n("helped"), worse: n("worse"), flat: n("flat"), measuring: n("measuring") };
  info.judged = info.helped + info.worse + info.flat;
  if (!logs.length) {
    info.html = `<div class="seo-ow-empty"><strong>No changes logged in these dates${tasksDone ? `, but ${plural(tasksDone, "task")} finished` : ""}.</strong>
      <span>Changes made from Site health, Tasks or the Website tab are logged and measured automatically. Anything else, add in the Change log.</span>
      <button class="seo-btn" type="button" data-tab="log">Open the Change log</button></div>`;
    return info;
  }
  const pill = (k, tone, label) => (n(k) ? `<span class="seo-vx is-${tone}">${n(k)} ${label}</span>` : "");
  const who = new Map();
  logs.forEach((e) => { if (e.byName) who.set(e.byName, (who.get(e.byName) || 0) + 1); });
  const whoTxt = [...who].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(", ");
  const list = rows.sort((a, b) => RANK[a.b] - RANK[b.b] || b.e.date.localeCompare(a.e.date)).slice(0, 7);
  info.html = `
    <div class="seo-ow-sum">${pill("helped", "green", "helped")}${pill("worse", "red", "made it worse")}${pill("flat", "grey", "no clear change")}${
      pill("measuring", "blue", "still measuring")}${pill("undone", "grey", "changed back")}${pill("none", "grey", "not measured")}</div>
    <ol class="seo-ow-tl">${list.map(({ e, T, b }) => {
      const id = e.url ? pageOf(c.data, e.url)?.id || "" : "";
      const where = e.url ? titleOf(w, c.data, e.url) : e.source === "gbp" ? "Google Business" : "Site-wide";
      return `<li class="is-${b}"><span class="dot" aria-hidden="true"></span>
        <span class="when">${h.fmtDate(e.date, false)}</span>
        <div class="what"><div class="ti">${h.esc(e.title || "Change")}</div>
          <div class="seo-note">${id ? `<button class="seo-w-link" type="button" data-open="${h.esc(id)}">${h.esc(shortT(where, 48))}</button>` : h.esc(where)}${
            e.byName ? ` · ${h.esc(e.byName)}` : ""}</div></div>
        <div class="res">${T ? `<button type="button" class="seo-ow-chipbtn" data-tab="results" data-rsgo="${h.esc(T.id)}" title="See the result">${trackChip(T, h)}</button>`
          : `<span class="seo-vx">Not measured</span>`}</div></li>`;
    }).join("")}</ol>
    <div class="seo-ow-foot"><span class="seo-note">${plural(logs.length, "change")}${tasksDone ? ` · ${plural(tasksDone, "task")} finished` : ""}${
      whoTxt ? ` · by ${h.esc(whoTxt)}` : ""}</span>
      ${logs.length > 7 ? `<button class="seo-w-link" type="button" data-tab="log">See all ${logs.length}</button>` : ""}</div>`;
  return info;
}

/* ---------- What works for you: which kind of change helps most (finished results, last 4 months) ---------- */

function worksHtml(c) {
  const h = c.h;
  const since = h.addDays(todayPerth(), -120);
  const by = new Map();
  (c.work.tracks || []).forEach((T) => {
    if (T.status !== "final" || !["helped", "flat", "worse"].includes(T.verdict) || T.date < since) return;
    const x = by.get(T.kind) || { k: T.kind, n: 0, helped: 0, worse: 0 };
    x.n++;
    if (T.verdict === "helped") x.helped++;
    if (T.verdict === "worse") x.worse++;
    by.set(T.kind, x);
  });
  const list = [...by.values()].filter((x) => x.n >= 2)
    .sort((a, b) => b.helped / b.n - a.helped / a.n || b.n - a.n).slice(0, 4);
  if (!list.length) {
    return `<div class="seo-ow-ww"><div class="seo-ow-wwh"><strong>What works for you</strong></div>
      <p class="seo-note" style="margin:0">Shows here once a few changes have finished measuring (28 days after each).</p></div>`;
  }
  const best = list[0];
  return `<div class="seo-ow-ww">
    <div class="seo-ow-wwh"><strong>What works for you</strong><span class="seo-note">finished results, last 4 months</span></div>
    ${list.map((x) => `<div class="seo-ow-wwr"><span class="k">${h.esc(KIND_LABEL[x.k] || x.k)}</span>
      <span class="seo-ow-wwbar" title="${x.helped} helped · ${x.worse} worse · ${x.n - x.helped - x.worse} no clear change">
        <i class="g" style="width:${(x.helped / x.n) * 100}%"></i><i class="r" style="width:${(x.worse / x.n) * 100}%"></i></span>
      <span class="seo-note">${x.helped} of ${x.n} helped</span></div>`).join("")}
    ${best.helped / best.n >= 0.5 ? `<p class="seo-ow-tip">💡 ${h.esc(KIND_LABEL[best.k] || best.k)} changes work best on your site. Do more of those first.</p>` : ""}
  </div>`;
}

/* ---------- To do next ---------- */

const ICON = { alert: "!", worse: "↶", star: "★", down: "↓", check: "?", post: "✎", review: "☆" };

// The few things that most need someone, most urgent first (up to 5). act: the button's data attributes.
function nextUp(c, { r, cur, prev, losers }) {
  const w = c.work, h = c.h, out = [];
  const id = (p) => pageOf(c.data, p)?.id || "";

  // 1. Bookings and enquiries from Google visitors falling hard
  if (prev && prev.conversions >= 10 && cur.conversions <= prev.conversions * 0.6) {
    const pc = Math.round((1 - cur.conversions / prev.conversions) * 100);
    out.push({ tone: "red", icon: "alert", short: "find out why key events fell", label: "Ask the Advisor",
      title: `Bookings and enquiries from Google fell ${pc}%`,
      text: `${h.fmtInt(cur.conversions)} key events vs ${h.fmtInt(prev.conversions)}. Check the booking button and enquiry form still work, and that GA4 still records them.`,
      act: `data-drask="${h.esc(`Key events (bookings and enquiries) from Google visitors fell from ${prev.conversions} to ${cur.conversions} between ${r.from} and ${r.to}, while clicks went from ${prev.clicks} to ${cur.clicks}. What are the most likely causes, and what should we check first?`)}"` });
  }

  // 2. Changes that made things worse (last 10 weeks, the same as the Results tab's red number)
  const recent = h.addDays(todayPerth(), -75);
  (w.tracks || []).filter((T) => T.status === "final" && T.verdict === "worse" && T.date >= recent)
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 2).forEach((T) => out.push({
      tone: "red", icon: "worse", short: `check “${shortT(T.title || "a change", 30)}”`, label: "See why",
      title: "A change made things worse",
      text: `“${T.title || "A change"}” on ${titleOf(w, c.data, T.path)} (${h.fmtDate(T.date, false)}). Undo it, or ask the Advisor why.`,
      act: `data-tab="results" data-rsgo="${h.esc(T.id)}"` }));

  // Serious problems in Site health, posts waiting for approval, and Google reviews without a reply
  const hi = (w.health?.pages || []).concat(w.health?.site ? [w.health.site] : []).flatMap((p) => p.issues || [])
    .filter((i) => i.sev === "high" && i.status === "open");
  if (hi.length) {
    const where1 = hi[0].path === "Whole site" ? "the whole site" : titleOf(w, c.data, hi[0].path);
    out.push({ tone: "red", icon: "alert", short: `fix ${plural(hi.length, "serious problem")}`, label: "Open Site health",
      title: `${plural(hi.length, "serious problem")} on the website`,
      text: `For example: ${hi[0].msg} (${where1}). New ones are added to the Board each morning.`, act: `data-tab="health"` });
  }
  const posts = c.can("social.approve") ? Number(TS?.waiting) || 0 : 0;
  if (posts) {
    out.push({ tone: "amber", icon: "post", short: `approve ${plural(posts, "post")}`, label: "Open Social",
      title: `${plural(posts, "post")} waiting for your approval`, text: "They can't be posted until someone approves them.", act: `data-tab="social"` });
  }
  const revs = Number(gbpReplyCount(c.isAdmin)) || 0;
  if (revs) {
    out.push({ tone: "amber", icon: "review", short: `reply to ${plural(revs, "review")}`, label: "Open reviews",
      title: `${plural(revs, "Google review")} without a reply`, text: "Keep replies general: don't confirm that someone is a patient.", act: `data-tab="gbp"` });
  }

  // 3. Priority pages dropping (or not in Google) that nobody is working on
  let rows = [];
  try { rows = priorityRows(c); } catch (e) { rows = []; }
  const since28 = h.addDays(c.data.ov.periodEnd, -28);
  rows.filter((x) => x.tone === "red").filter((x) => {
    const o = workOn(c, x.path);
    return !(o.log && o.log.date >= since28) && !o.today;
  }).slice(0, 2).forEach((x) => {
    const o = workOn(c, x.path), name = titleOf(w, c.data, x.path), pid = id(x.path);
    out.push({ tone: "red", icon: "star", short: shortT(name, 36),
      title: `${shortT(name, 48)} ${x.label === "Not in Google" ? "isn't in Google" : "is dropping"}`,
      text: `${x.why[0] ? x.why[0].replace(/\.$/, "") + ". " : ""}${o.open ? "Its tasks aren't due yet, or nobody has taken them." : "Nothing has been changed on it in the last 4 weeks."}`,
      label: o.open ? "Open Tasks" : "Open its plan",
      act: o.open ? `data-tab="opps"` : pid ? `data-open="${h.esc(pid)}"` : "" });
  });

  // 4. Steps ticked in Tasks that the website check couldn't find
  const miss = missingSteps();
  if (miss) {
    out.push({ tone: "amber", icon: "check", short: "check the steps not found", label: "Open Tasks",
      title: `${plural(miss, "ticked step")} not found on the website`,
      text: "They were ticked in Tasks, but the nightly check couldn't see the change. Check it was published (and the page cache cleared).",
      act: `data-tab="opps"` });
  }

  // 5. Other pages losing clicks that nobody has looked at
  const pri = new Set(rows.map((x) => npath(x.path)));
  (losers || []).filter((m) => m.was != null && m.was - m.now >= 15 && !pri.has(npath(m.p.path))).forEach((m) => {
    const o = workOn(c, m.p.path);
    if (o.log || o.open || !o.known) return;
    const name = titleOf(w, c.data, m.p.path);
    out.push({ tone: "amber", icon: "down", short: shortT(name, 36), label: "See why",
      title: `${shortT(name, 48)} lost ${h.fmtInt(m.was - m.now)} clicks`,
      text: "Nobody has worked on it yet. Its panel shows which searches it lost, and why.",
      act: `data-open="${h.esc(m.p.id)}"` });
  });
  return out.slice(0, 7);
}

function todayHtml() {
  if (!TS) return `<div class="seo-ow-today"><span class="seo-note">Loading today's tasks…</span></div>`;
  if (TS.failed) return `<div class="seo-ow-today"><span class="seo-note">Today's tasks couldn't be read.</span></div>`;
  const t = todayInfo();
  if (!t || !t.total) {
    return `<div class="seo-ow-today seo-row" style="margin:0"><span class="seo-note">Nothing due today or overdue on the Board.</span>
      <span class="seo-sp"></span><button class="seo-btn" type="button" data-tab="opps">Open Tasks</button></div>`;
  }
  const pct = (n) => (t.steps ? (n / t.steps) * 100 : 0);
  return `<div class="seo-ow-today">
    <div class="seo-row" style="margin:0"><strong>Due today or overdue: ${t.done} of ${plural(t.total, "task")} finished</strong><span class="seo-sp"></span>
      <button class="seo-btn" type="button" data-tab="opps">Open Tasks</button></div>
    <div class="seo-ow-bar"><i class="g" style="width:${pct(t.a)}%"></i><i class="y" style="width:${pct(t.b)}%"></i></div>
    <span class="seo-note">${t.a} steps done · ${t.b} checked on the website tonight · ${t.steps - t.a - t.b} to do</span></div>`;
}

/* ---------- the hero and the card ---------- */

// a: { r, cur, prev, cmp, winners, losers, driversOk } → { line (the hero), card }
export function workHtml(c, a) {
  injectCss();
  const h = c.h;
  const done = doneInfo(c, a.r);
  const next = nextUp(c, a);
  const v = verdictOf(a);
  const t = todayInfo();
  const gain = openGain();

  // The sentence
  const bits = [];
  if (a.prev) {
    const dc = a.cur.clicks - a.prev.clicks;
    const pc = a.prev.clicks ? Math.round(Math.abs(dc / a.prev.clicks) * 100) : 0;
    const drv = a.driversOk && dc ? (dc > 0 ? a.winners : a.losers)[0] : null;
    bits.push(dc ? `Clicks ${dc > 0 ? "up" : "down"} ${pc}%${drv ? `, mostly ${h.esc(shortT(titleOf(c.work, c.data, drv.p.path), 40))}` : ""}.`
      : "Clicks held steady.");
  }
  bits.push(done.n ? `${plural(done.n, "change")} made${done.judged ? `: ${done.helped} helped, ${done.worse} made it worse`
    : done.measuring ? ", still being measured" : ""}.` : "No changes logged in these dates.");
  if (TS && !next.length) bits.push("Nothing urgent.");

  // The four tiles
  const tile = (vis, big, label, note, act = "") => {
    const inner = `${vis}<span class="tx"><b>${big}</b><span class="l">${label}</span><small>${note}</small></span>`;
    return act ? `<button type="button" class="seo-ow-stat" ${act}>${inner}</button>` : `<div class="seo-ow-stat">${inner}</div>`;
  };
  const tiles = [
    tile(weekBars(c, a.r), `${h.fmtInt(a.cur.clicks)} ${a.prev ? h.delta(a.cur.clicks, a.prev.clicks) : ""}`,
      "Clicks in these dates", "last 12 weeks · these dates darker"),
    done.judged
      ? tile(ring(done.helped / done.judged, done.helped >= done.worse ? "green" : "red", `${Math.round((done.helped / done.judged) * 100)}%`),
          `${done.helped} of ${done.judged}`, "Changes that helped",
          `${done.measuring ? `${done.measuring} still measuring · ` : ""}judged after 28 days`, `data-tab="results"`)
      : tile(ring(0, "blue", h.fmtInt(done.n)), h.fmtInt(done.n), "Changes made",
          done.measuring ? `${done.measuring} still measuring` : "results show after 28 days", `data-tab="log"`),
    t && t.total ? tile(ring(t.done / t.total, t.done === t.total ? "green" : "amber", `${t.done}/${t.total}`),
          `${t.done} of ${t.total}`, "Due today, finished", `${t.a} steps done · ${t.b} checking tonight`, `data-tab="opps"`)
      : tile(ring(0, "grey", "–"), t ? "0" : "—", "Due today", !TS ? "loading…" : TS.failed ? "couldn't be read" : "nothing due on the Board", `data-tab="opps"`),
    tile(`<span class="seo-ow-plus" aria-hidden="true">↗</span>`, gain == null ? "…" : `≈ +${h.fmtInt(gain)}`,
      "Clicks a month waiting in open tasks", "a rough estimate from the task plans", `data-tab="opps"`),
  ].join("");

  const go = next[0] && next[0].act
    ? `<button type="button" class="seo-ow-go is-${next[0].tone}" ${next[0].act}>Next: ${h.esc(next[0].short)} <span aria-hidden="true">→</span></button>` : "";
  const line = `<section class="seo-ow-hero">
    <div class="seo-ow-hl">
      <div class="seo-ow-top">${v ? `<span class="seo-ow-vd is-${v.tone}" title="${h.esc(v.why)}">${v.label}</span>` : ""}
        <span class="seo-note">${h.fmtDate(a.r.from, false)} – ${h.fmtDate(a.r.to)}</span></div>
      <p class="seo-ow-say">${bits.join(" ")}</p>
      ${go}
    </div>
    <div class="seo-ow-stats">${tiles}</div>
  </section>`;

  const card = `<div class="seo-card seo-ow">
    <div class="seo-ow-col">
      <div class="seo-ow-colh"><h3>Done in these dates</h3><span class="seo-sp"></span>
        <button class="seo-w-link" type="button" data-tab="log">Change log</button>
        <button class="seo-w-link" type="button" data-tab="results">Results</button></div>
      ${done.html}
      ${worksHtml(c)}
    </div>
    <div class="seo-ow-col">
      <div class="seo-ow-colh"><h3>To do next</h3><span class="seo-sp"></span>
        <button class="seo-w-link" type="button" data-tab="opps">All tasks</button></div>
      ${todayHtml()}
      ${next.length ? `<ol class="seo-ow-todo">${next.map((x) => `<li class="is-${x.tone}">
          <span class="ic" aria-hidden="true">${ICON[x.icon] || "!"}</span>
          <div class="tx"><strong>${h.esc(x.title)}</strong><span>${h.esc(x.text)}</span></div>
          ${x.act ? `<button class="seo-btn" type="button" ${x.act}>${h.esc(x.label)}</button>` : ""}</li>`).join("")}</ol>`
        : TS ? `<div class="seo-ow-clear"><span aria-hidden="true">✓</span>Nothing urgent: no priority page dropping without work, and no change that made things worse.</div>` : ""}
    </div></div>`;
  return { line, card };
}

/* ---------- From search to revenue: a click on Google, a visit, a booking, money ---------- */

// a: { r, cur, prev, cmp, money, leads: { loaded, now, was, rev } }
function journeyHtml(c, a) {
  const h = c.h, { cur, prev } = a, L = a.leads || {};
  const ld = L.now && L.now.enq != null ? L.now : null, was = L.was, rv = L.rev;
  const pc = (x, y) => (x != null && y != null && y >= 5 ? Math.round(((x - y) / y) * 100) : null);
  const steps = [
    { label: "Clicks from Google", v: cur.clicks, p: prev?.clicks, note: "Search Console" },
    { label: "Visits from search", v: cur.sessions, p: prev?.sessions, note: "GA4 · Google and other search engines" },
    { label: "Key events", v: cur.conversions, p: prev?.conversions,
      note: cur.sessions ? `${((cur.conversions / cur.sessions) * 100).toFixed(1)}% of visits · bookings and forms (GA4)` : "bookings and forms (GA4)" },
    { label: "Enquiries", v: ld ? ld.enq : null, p: was ? was.enq : null,
      note: ld && cur.sessions ? `${((ld.enq / cur.sessions) * 100).toFixed(1)}% of visits · from free search` : "from free search" },
    { label: "Came in", v: ld ? ld.came : null, p: was ? was.came : null,
      note: ld && ld.enq ? `${Math.round((ld.came / ld.enq) * 100)}% of enquiries` : "" },
  ];
  const chg = steps.map((s) => pc(s.v, s.p));
  let worst = -1;
  chg.forEach((x, i) => { if (x != null && x <= -15 && (worst < 0 || x < chg[worst])) worst = i; });
  const cell = (s, i) => `<div class="seo-ow-js${i === worst ? " is-worst" : ""}">
    ${i === worst ? `<span class="seo-ow-jflag">Biggest fall</span>` : ""}
    <span class="l">${s.label}</span>
    <b>${s.v == null ? (L.loaded ? "—" : "…") : h.fmtInt(s.v)}</b>
    ${s.v != null && s.p != null ? h.delta(s.v, s.p) : ""}
    <small>${h.esc(s.note)}</small></div>`;
  const money = a.money || ((n) => "$" + h.fmtInt(n));
  const revCell = `<div class="seo-ow-js is-money"><span class="l">Revenue so far</span>
    <b>${rv && rv.payers != null ? money(rv.rev || 0) : L.loaded ? "—" : "…"}</b>
    <small>${rv && rv.payers ? `from ${plural(rv.payers, "patient")}${rv.rev && ld && ld.enq ? ` · ${money(rv.rev / ld.enq)} an enquiry` : ""} · inc GST`
      : "once the invoice history is loaded"}</small></div>`;

  // Plain tips: where the chain is breaking
  const tips = [];
  const vP = chg[1], kP = chg[2];
  if (vP != null && kP != null && kP - vP <= -25) {
    tips.push(`Visits ${vP >= 0 ? "rose" : "fell"} ${Math.abs(vP)}% but key events fell ${Math.abs(kP)}%: people are still arriving, but fewer book or enquire. Check the booking button, the enquiry form and the GA4 tracking first.`);
  }
  if (ld && ld.enq >= 10 && cur.conversions < ld.enq * 0.67) {
    tips.push(`There were more enquiries (${h.fmtInt(ld.enq)}) than key events (${h.fmtInt(cur.conversions)}), so GA4 is probably missing some bookings or forms. Worth checking what counts as a key event.`);
  }
  if (ld && ld.enq >= 10 && ld.came / ld.enq < 0.4) {
    tips.push(`Fewer than half of enquiries came in (${Math.round((ld.came / ld.enq) * 100)}%). The gap may be the follow-up after the enquiry, not SEO.`);
  }
  if (!tips.length && worst >= 0) tips.push(`The biggest fall is in ${steps[worst].label.toLowerCase()} (${chg[worst]}%). Start there.`);

  return `<div class="seo-card seo-ow-jr">
    <div class="seo-ow-colh"><h3>From search to revenue</h3>
      <span class="seo-note">${h.fmtDate(a.r.from, false)} – ${h.fmtDate(a.r.to)}${a.cmp ? ` · vs ${h.esc(a.cmp.name.toLowerCase())}` : ""}</span>
      <span class="seo-sp"></span><button class="seo-w-link" type="button" data-tab="pages">By page</button></div>
    <div class="seo-ow-jrow">${[...steps.map(cell), revCell].join(`<span class="seo-ow-jarr" aria-hidden="true">›</span>`)}</div>
    ${tips.length ? `<div class="seo-ow-jtips">${tips.map((x) => `<p>💡 ${h.esc(x)}</p>`).join("")}</div>` : ""}
    <p class="seo-note" style="margin:8px 0 0">Enquiries and Came in are website enquiries from free search. Phone calls and walk-ins aren't counted.
      Revenue counts what those patients paid up to 12 months after they enquired, so recent dates look lower.</p></div>`;
}

/* ---------- Topics up and down (last 28 days vs the 28 before, from Keywords) ---------- */

function topicsHtml(c) {
  const w = c.work, h = c.h;
  const head = `<div class="seo-ow-colh"><h3>Topics up and down</h3><span class="seo-note">last 28 days vs the 28 before</span></div>`;
  if (!(w.queries || []).length) return `<div class="seo-card">${head}<p class="seo-note">Search data isn't loaded yet.</p></div>`;
  const g = new Map();
  for (const q of w.queries) {
    if (!q.topic || q.topic === "__brand" || q.topic === "__other") continue;
    const x = g.get(q.topic) || { name: q.topic, c: 0, pc: 0, i: 0, pi: 0, pw: 0, ppw: 0 };
    x.c += q.c || 0; x.pc += q.pc || 0; x.i += q.i || 0; x.pi += q.pi || 0;
    if (q.pos != null) x.pw += q.pos * (q.i || 0);
    if (q.ppos != null) x.ppw += q.ppos * (q.pi || 0);
    g.set(q.topic, x);
  }
  const list = [...g.values()].sort((a, b) => b.i - a.i).slice(0, 8);
  if (!list.length) {
    return `<div class="seo-card">${head}<p class="seo-note">No topics set up yet, so searches can't be grouped.
      ${c.can("seo.manage") ? `<button class="seo-w-link" type="button" data-tab="settings">Set them up in Settings</button>` : ""}</p></div>`;
  }
  const pct = (x) => (x.pc >= 5 ? Math.round(((x.c - x.pc) / x.pc) * 100) : null);
  const tone = (x) => { const p = pct(x); return p == null ? "flat" : p >= 10 ? "up" : p <= -10 ? "down" : "flat"; };
  const maxI = Math.max(1, ...list.map((x) => x.i));
  const up = list.filter((x) => tone(x) === "up").sort((a, b) => (b.c - b.pc) - (a.c - a.pc))[0];
  const down = list.filter((x) => tone(x) === "down").sort((a, b) => (a.c - a.pc) - (b.c - b.pc))[0];
  const say = [up && `Growing: <strong>${h.esc(up.name)}</strong> (${pct(up) > 0 ? "+" : ""}${pct(up)}%)`,
    down && `Slipping: <strong>${h.esc(down.name)}</strong> (${pct(down)}%)`].filter(Boolean).join(" · ");
  return `<div class="seo-card">${head}
    ${say ? `<p class="seo-ow-say2">${say}</p>` : `<p class="seo-ow-say2">No topic moved more than 10%.</p>`}
    <div class="seo-ow-tps">${list.map((x) => {
      const pos = x.i ? x.pw / x.i : null, ppos = x.pi ? x.ppw / x.pi : null;
      return `<button type="button" class="seo-ow-tp is-${tone(x)}" data-ktopic="${h.esc(x.name)}" title="Open these searches in Keywords">
        <span class="n">${h.esc(x.name)}</span>
        <span class="v"><b>${h.fmtInt(x.c)}</b> clicks ${h.delta(x.c, x.pc)}</span>
        <span class="seo-note">Position ${h.fmtPos(pos)} ${pos != null && ppos != null ? h.delta(pos, ppos, { invert: true, abs: true }) : ""}</span>
        <span class="seo-ow-tpbar" title="${h.fmtInt(x.i)} impressions"><i style="width:${(x.i / maxI) * 100}%"></i></span></button>`;
    }).join("")}</div>
    <p class="seo-note" style="margin:8px 0 0">The bar shows how often each topic is seen in Google. Brand searches are left out.</p></div>`;
}

/* ---------- Quick wins: just off page 1, or ranking well but few people clicking ---------- */

function winsHtml(c) {
  const w = c.work, h = c.h;
  const head = `<div class="seo-ow-colh"><h3>Quick wins</h3><span class="seo-note">last 28 days</span><span class="seo-sp"></span>
    <button class="seo-w-link" type="button" data-tab="opps">All ideas</button></div>`;
  if (!(w.queries || []).length) return `<div class="seo-card">${head}<p class="seo-note">Search data isn't loaded yet.</p></div>`;
  // Searches with words the advertising rules don't allow can't be targeted, so they're left out
  const banned = complianceWords(w).map((b) => new RegExp(`(^|[^a-z0-9])${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i"));
  const bad = (t) => banned.some((re) => re.test(t));
  const EXP = [0.28, 0.16, 0.11, 0.08, 0.06, 0.045];   // rough click rate for positions 1–6
  const all = [];
  for (const q of w.queries) {
    if (q.topic === "__brand" || q.pos == null || !q.pages || !q.pages[0] || bad(q.q)) continue;
    const page = q.pages[0].path;
    if (q.pos >= 8 && q.pos <= 20 && q.i >= 50) {
      all.push({ kind: "close", q, page, gain: Math.max(0, Math.round(q.i * EXP[2] - q.c)) });
    } else if (q.pos <= 6 && q.i >= 100) {
      const exp = EXP[Math.max(0, Math.round(q.pos) - 1)];
      if (q.ctr < exp * 0.5) all.push({ kind: "ctr", q, page, exp, gain: Math.max(0, Math.round(q.i * exp - q.c)) });
    }
  }
  const seen = new Set();
  const list = all.map((x) => ({ ...x, pri: !!priorityOf(w, x.page) }))
    .sort((a, b) => b.gain * (b.pri ? 1.5 : 1) - a.gain * (a.pri ? 1.5 : 1))
    .filter((x) => x.gain >= 3 && !seen.has(npath(x.page)) && seen.add(npath(x.page))).slice(0, 3);
  if (!list.length) {
    return `<div class="seo-card">${head}<p class="seo-note">No quick wins right now: no searches just off page 1, or ranking well with few clicks, with enough impressions.</p></div>`;
  }
  const total = list.reduce((s, x) => s + x.gain, 0);
  return `<div class="seo-card">${head}
    <ol class="seo-ow-wins">${list.map((x) => {
      const o = workOn(c, x.page), id = pageOf(c.data, x.page)?.id || "";
      const tag = o.log ? `<span class="seo-ow-tag is-blue">Changed ${h.fmtDate(o.log.date, false)}</span>`
        : o.open ? `<span class="seo-ow-tag is-blue">Task waiting</span>` : "";
      const why = x.kind === "close"
        ? `Position ${h.fmtPos(x.q.pos)}, just off page 1. Reaching the top 3 could bring about ${h.fmtInt(x.gain)} more clicks a month.`
        : `Position ${h.fmtPos(x.q.pos)}, but only ${(x.q.ctr * 100).toFixed(1)}% click (about ${Math.round(x.exp * 100)}% is usual there). A better title and description could bring about ${h.fmtInt(x.gain)} more.`;
      const act = x.kind === "ctr"
        ? `<button class="seo-btn" type="button" data-wsfix="${h.esc(`${x.page}|both|${x.q.q}`)}">Write a new title</button>`
        : id ? `<button class="seo-btn" type="button" data-open="${h.esc(id)}">Open its plan</button>` : "";
      return `<li><span class="seo-ow-wg" title="Clicks a month, a rough estimate">≈ +${h.fmtInt(x.gain)}</span>
        <div class="tx"><strong>“${h.esc(x.q.q)}”${x.pri ? ` <span class="seo-star is-on" title="Priority page">★</span>` : ""}</strong>
          <span class="seo-note">${h.esc(shortT(titleOf(w, c.data, x.page), 50))} · ${h.fmtInt(x.q.i)} impressions</span>
          <span>${h.esc(why)}</span>${tag}</div>
        <div class="acts">${act}<button class="seo-w-link" type="button" data-kq="${h.esc(x.q.q)}">See in Keywords</button></div></li>`;
    }).join("")}</ol>
    <p class="seo-note" style="margin:6px 0 0">Together about ${h.fmtInt(total)} more clicks a month. A rough estimate, so use it to choose what to do first.</p></div>`;
}

// The three cards together, for the Overview
export function extrasHtml(c, a) {
  injectCss();
  return `${journeyHtml(c, a)}<div class="seo-ow-two">${topicsHtml(c)}${winsHtml(c)}</div>`;
}

/* ---------- styles ---------- */

const CSS = `
.seo-ow-hero{display:grid;grid-template-columns:minmax(260px,1fr) minmax(0,2.2fr);gap:16px;align-items:stretch;margin:0 0 16px;padding:16px;
  border:1px solid #dbe4f0;border-radius:14px;background:linear-gradient(135deg,#f5f9ff 0%,#fff 60%)}
.seo-ow-hl{display:flex;flex-direction:column;gap:8px;min-width:0}
.seo-ow-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.seo-ow-vd{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;cursor:help}
.seo-ow-vd::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.seo-ow-vd.is-green{background:#ecfdf5;color:#047857}.seo-ow-vd.is-amber{background:#fffbeb;color:#b45309}.seo-ow-vd.is-red{background:#fef2f2;color:#b91c1c}
.seo-ow-say{margin:0;font-size:15px;line-height:1.5;color:var(--text,#0f172a)}
.seo-ow-go{align-self:flex-start;display:inline-flex;align-items:center;gap:6px;margin-top:auto;padding:8px 14px;border:0;border-radius:10px;
  font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;color:#fff;background:var(--accent,#2563eb);box-shadow:0 2px 6px rgba(37,99,235,.25);transition:transform .12s}
.seo-ow-go:hover{transform:translateY(-1px)}
.seo-ow-go.is-red{background:#dc2626;box-shadow:0 2px 6px rgba(220,38,38,.25)}
.seo-ow-go.is-amber{background:#d97706;box-shadow:0 2px 6px rgba(217,119,6,.25)}
.seo-ow-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px}
.seo-ow-stat{display:flex;align-items:center;gap:12px;min-width:0;padding:12px;border:1px solid var(--border,#e5e7eb);border-radius:12px;
  background:var(--card,#fff);font:inherit;color:inherit;text-align:left;transition:border-color .15s,box-shadow .15s}
button.seo-ow-stat{cursor:pointer}
button.seo-ow-stat:hover{border-color:#93c5fd;box-shadow:0 2px 10px rgba(37,99,235,.08)}
.seo-ow-stat .tx{display:flex;flex-direction:column;min-width:0}
.seo-ow-stat b{font-size:20px;line-height:1.15;white-space:nowrap}
.seo-ow-stat b .seo-d{margin-left:4px;font-size:12px}
.seo-ow-stat .l{font-size:12.5px;font-weight:600;color:var(--text,#1e293b)}
.seo-ow-stat small{font-size:11.5px;color:var(--text-muted,#6b7280);line-height:1.35}
.seo-ow-ring{width:50px;height:50px;flex:none}
.seo-ow-ring .bg{fill:none;stroke:#e5e7eb;stroke-width:6}
.seo-ow-ring .fg{fill:none;stroke-width:6;stroke-linecap:round}
.seo-ow-ring .fg.is-green{stroke:#16a34a}.seo-ow-ring .fg.is-amber{stroke:#f59e0b}.seo-ow-ring .fg.is-red{stroke:#dc2626}
.seo-ow-ring .fg.is-blue{stroke:#2563eb}.seo-ow-ring .fg.is-grey{stroke:#94a3b8}
.seo-ow-ring text{font-size:11px;font-weight:700;fill:#0f172a}
.seo-ow-bars{width:64px;height:46px;flex:none}
.seo-ow-bars rect{fill:#cbd5e1}
.seo-ow-bars rect.on{fill:var(--accent,#2563eb)}
.seo-ow-plus{display:inline-flex;align-items:center;justify-content:center;flex:none;width:50px;height:50px;border-radius:50%;
  background:#ecfdf5;color:#047857;font-size:22px;font-weight:700}
.seo-ow{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px}
.seo-ow-col{min-width:0}
.seo-ow-colh{display:flex;align-items:center;gap:10px;margin:0 0 8px}
.seo-ow-colh h3{margin:0}
.seo-ow-colh .seo-w-link{font-size:13px}
.seo-ow-sum{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}
.seo-ow-tl{list-style:none;margin:0;padding:0;position:relative}
.seo-ow-tl::before{content:"";position:absolute;left:5px;top:10px;bottom:10px;width:2px;background:#e5e7eb}
.seo-ow-tl li{display:grid;grid-template-columns:12px 52px minmax(0,1fr) auto;gap:10px;align-items:start;padding:8px 0;font-size:13px;position:relative}
.seo-ow-tl .dot{width:12px;height:12px;margin-top:3px;border-radius:50%;background:#94a3b8;box-shadow:0 0 0 3px var(--card,#fff);position:relative;z-index:1}
.seo-ow-tl li.is-helped .dot{background:#16a34a}.seo-ow-tl li.is-worse .dot{background:#dc2626}.seo-ow-tl li.is-measuring .dot{background:#2563eb}
.seo-ow-tl .when{font-size:12px;color:var(--text-muted,#6b7280);padding-top:1px;white-space:nowrap}
.seo-ow-tl .what{min-width:0}
.seo-ow-tl .ti{font-weight:600;line-height:1.35;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.seo-ow-tl .res{padding-top:1px}
.seo-ow-chipbtn{padding:0;border:0;background:none;cursor:pointer;font:inherit}
.seo-ow-chipbtn:hover .seo-vx{filter:brightness(.95);text-decoration:underline}
.seo-ow-foot{display:flex;align-items:center;gap:10px;margin-top:4px}
.seo-ow-empty{display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:14px;border:1px dashed var(--border,#e5e7eb);border-radius:10px;font-size:13px}
.seo-ow-empty span{color:var(--text-muted,#6b7280);line-height:1.45}
.seo-ow-ww{margin-top:14px;padding:12px;border-radius:10px;background:#f8fafc;border:1px solid var(--border,#e5e7eb)}
.seo-ow-wwh{display:flex;align-items:baseline;gap:8px;margin:0 0 6px;font-size:13px}
.seo-ow-wwr{display:grid;grid-template-columns:minmax(0,1fr) 110px 88px;gap:10px;align-items:center;padding:4px 0;font-size:13px}
.seo-ow-wwr .k{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-ow-wwbar{display:flex;height:8px;border-radius:4px;background:#e5e7eb;overflow:hidden}
.seo-ow-wwbar i{display:block;height:100%}.seo-ow-wwbar .g{background:#16a34a}.seo-ow-wwbar .r{background:#dc2626}
.seo-ow-tip{margin:8px 0 0;font-size:13px;line-height:1.45}
.seo-ow-today{padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:#f8fafc;font-size:13px}
.seo-ow-bar{display:flex;height:8px;margin:8px 0 6px;border-radius:4px;background:#e5e7eb;overflow:hidden}
.seo-ow-bar i{display:block;height:100%}
.seo-ow-bar .g{background:#16a34a}.seo-ow-bar .y{background:#f59e0b}
.seo-ow-todo{list-style:none;margin:10px 0 0;padding:0}
.seo-ow-todo li{display:grid;grid-template-columns:28px minmax(0,1fr) auto;gap:10px;align-items:start;margin-bottom:8px;padding:10px 12px;
  border:1px solid var(--border,#e5e7eb);border-left:4px solid #94a3b8;border-radius:10px;background:var(--card,#fff);font-size:13px;line-height:1.45}
.seo-ow-todo li.is-red{border-left-color:#dc2626}
.seo-ow-todo li.is-amber{border-left-color:#d97706}
.seo-ow-todo .ic{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;font-weight:800;font-size:14px;background:#f1f5f9;color:#475569}
.seo-ow-todo li.is-red .ic{background:#fef2f2;color:#b91c1c}
.seo-ow-todo li.is-amber .ic{background:#fffbeb;color:#b45309}
.seo-ow-todo .tx{display:flex;flex-direction:column;gap:2px;min-width:0}
.seo-ow-todo .tx span{color:var(--text-muted,#6b7280)}
.seo-ow-todo .seo-btn{align-self:center;white-space:nowrap}
.seo-ow-clear{display:flex;align-items:center;gap:10px;margin-top:10px;padding:12px;border-radius:10px;background:#ecfdf5;color:#065f46;font-size:13px}
.seo-ow-clear span{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:#16a34a;color:#fff;font-weight:700}
.seo-ow-tag{display:inline-block;margin-top:3px;padding:0 7px;border-radius:999px;font-size:11px;font-weight:600;background:#f1f5f9;color:#475569}
.seo-ow-tag.is-green{background:#ecfdf5;color:#047857}.seo-ow-tag.is-red{background:#fef2f2;color:#b91c1c}
.seo-ow-tag.is-blue{background:#eff6ff;color:#1d4ed8}.seo-ow-tag.is-amber{background:#fffbeb;color:#b45309}
.seo-ow-jr{background:linear-gradient(180deg,#fff,#fbfdff)}
.seo-ow-jrow{display:flex;align-items:stretch;gap:4px;overflow-x:auto;padding:12px 2px 2px}
.seo-ow-js{position:relative;flex:1 1 0;min-width:130px;display:flex;flex-direction:column;gap:2px;padding:12px;border:1px solid var(--border,#e5e7eb);border-radius:12px;background:var(--card,#fff)}
.seo-ow-js .l{font-size:12px;color:var(--text-muted,#6b7280)}
.seo-ow-js b{font-size:20px;line-height:1.2}
.seo-ow-js small{font-size:11.5px;line-height:1.35;color:var(--text-muted,#6b7280)}
.seo-ow-js.is-worst{border-color:#fca5a5;background:#fff7f7;box-shadow:0 0 0 1px #fca5a5}
.seo-ow-js.is-money{border-color:#bbf7d0;background:#f0fdf4}
.seo-ow-js.is-money b{color:#047857}
.seo-ow-jflag{position:absolute;top:-9px;left:10px;padding:0 7px;border-radius:999px;background:#dc2626;color:#fff;font-size:10.5px;font-weight:700;line-height:18px}
.seo-ow-jarr{align-self:center;flex:none;color:#cbd5e1;font-size:22px;font-weight:700}
.seo-ow-jtips{margin-top:10px;padding:10px 12px;border-radius:10px;background:#eff6ff;font-size:13px;line-height:1.45}
.seo-ow-jtips p{margin:0}.seo-ow-jtips p+p{margin-top:6px}
.seo-ow-two{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px}
.seo-ow-two > .seo-card{min-width:0}
.seo-ow-say2{margin:0 0 10px;font-size:13px}
.seo-ow-tps{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.seo-ow-tp{display:flex;flex-direction:column;gap:3px;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-left:4px solid #94a3b8;border-radius:10px;
  background:var(--card,#fff);font:inherit;color:inherit;text-align:left;cursor:pointer;transition:border-color .15s,box-shadow .15s}
.seo-ow-tp:hover{box-shadow:0 2px 10px rgba(37,99,235,.08)}
.seo-ow-tp.is-up{border-left-color:#16a34a}.seo-ow-tp.is-down{border-left-color:#dc2626}
.seo-ow-tp .n{font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-ow-tp .v{font-size:13px}
.seo-ow-tp .v b{font-size:16px}
.seo-ow-tpbar{display:block;height:4px;margin-top:3px;border-radius:2px;background:#eef2f7;overflow:hidden}
.seo-ow-tpbar i{display:block;height:100%;background:#93c5fd}
.seo-ow-wins{list-style:none;margin:0;padding:0}
.seo-ow-wins li{display:grid;grid-template-columns:64px minmax(0,1fr) auto;gap:12px;align-items:start;padding:10px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px;line-height:1.45}
.seo-ow-wins li:first-child{border-top:0}
.seo-ow-wg{display:inline-flex;align-items:center;justify-content:center;padding:6px 0;border-radius:10px;background:#ecfdf5;color:#047857;font-weight:800;font-size:14px}
.seo-ow-wins .tx{display:flex;flex-direction:column;gap:2px;min-width:0}
.seo-ow-wins .seo-ow-tag{align-self:flex-start}
.seo-ow-wins .acts{display:flex;flex-direction:column;align-items:flex-end;gap:6px}
@media (max-width:1000px){.seo-ow-two{grid-template-columns:1fr}}
@media (max-width:560px){.seo-ow-wins li{grid-template-columns:56px minmax(0,1fr)}.seo-ow-wins .acts{grid-column:2;flex-direction:row;align-items:center}}
@media (max-width:1100px){.seo-ow-hero{grid-template-columns:1fr}}
@media (max-width:900px){.seo-ow{grid-template-columns:1fr}}
@media (max-width:560px){.seo-ow-todo li{grid-template-columns:28px minmax(0,1fr)}.seo-ow-todo .seo-btn{grid-column:2;justify-self:start}
  .seo-ow-tl li{grid-template-columns:12px minmax(0,1fr) auto}.seo-ow-tl .when{display:none}}
`;
function injectCss() {
  if (document.getElementById("seo-ow-css")) return;
  const s = document.createElement("style");
  s.id = "seo-ow-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
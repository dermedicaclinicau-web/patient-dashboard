// seo-workcard.js — SEO → Overview: the work behind the numbers.
// A one-line summary of the period, the "Work and results" card (Done in these dates · To do next),
// and the tags on Gaining and Losing clicks (Changed … · Task waiting · No action yet).
// Reads seo_tasks and seo_task_days/<today> (the same as Tasks). Everything else comes from loadWork().
import { db } from "./firebase-config.js";
import { doc, getDoc, getDocs, collection } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { npath, titleOf, pageOf, trackChip, VERDICT } from "./seo-work.js";
import { priorityRows } from "./seo-priority.js";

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
      const [ts, dd] = await Promise.all([getDocs(collection(db, "seo_tasks")), getDoc(doc(db, "seo_task_days", day))]);
      TS = { at: Date.now(), day, tasks: ts.docs.map((d) => ({ steps: {}, order: [], ...d.data(), id: d.id })),
        ids: dd.exists() ? dd.data().ids || [] : null };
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
  if (x.today) return `<span class="seo-ow-tag is-blue">On today's task list</span>`;
  if (x.open) return `<span class="seo-ow-tag is-blue">Task waiting</span>`;
  return losing && x.known ? `<span class="seo-ow-tag is-amber">No action yet</span>` : "";
}

/* ---------- Done in these dates ---------- */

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
    info.html = `<p class="seo-note">No changes logged in these dates${tasksDone ? `, but ${plural(tasksDone, "task")} finished` : ""}.
      Changes made from Site health, Tasks or the Website tab are logged and measured automatically. Anything else, log in the Change log.</p>`;
    return info;
  }
  const pill = (k, tone, label) => (n(k) ? `<span class="seo-vx is-${tone}">${n(k)} ${label}</span>` : "");
  const who = new Map();
  logs.forEach((e) => { if (e.byName) who.set(e.byName, (who.get(e.byName) || 0) + 1); });
  const whoTxt = [...who].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(", ");
  const list = rows.sort((a, b) => RANK[a.b] - RANK[b.b] || b.e.date.localeCompare(a.e.date)).slice(0, 6);
  info.html = `
    <p style="margin:0 0 6px"><strong>${plural(logs.length, "change")}</strong>${tasksDone ? ` · ${plural(tasksDone, "task")} finished` : ""}${
      whoTxt ? ` <span class="seo-note">· by ${h.esc(whoTxt)}</span>` : ""}</p>
    <div class="seo-ow-sum">${pill("helped", "green", "helped")}${pill("worse", "red", "made it worse")}${pill("flat", "grey", "no clear change")}${
      pill("measuring", "blue", "still measuring")}${pill("undone", "grey", "changed back")}${pill("none", "grey", "not measured")}</div>
    <ul class="seo-ow-done">${list.map(({ e, T }) => {
      const id = e.url ? pageOf(c.data, e.url)?.id || "" : "";
      const where = e.url ? titleOf(w, c.data, e.url) : e.source === "gbp" ? "Google Business" : "Site-wide";
      return `<li><div class="seo-ow-r1">${T ? trackChip(T, h) : `<span class="seo-vx">Not measured</span>`}
          <span class="seo-note">${h.fmtDate(e.date, false)}${e.byName ? ` · ${h.esc(e.byName)}` : ""}</span>
          ${T ? `<button class="seo-w-link" type="button" data-tab="results" data-rsgo="${h.esc(T.id)}">Details</button>` : ""}</div>
        <div>${h.esc(e.title || "Change")}</div>
        <div class="seo-note">${id ? `<button class="seo-w-link" type="button" data-open="${h.esc(id)}">${h.esc(where)}</button>` : h.esc(where)}</div></li>`;
    }).join("")}</ul>
    ${logs.length > 6 ? `<button class="seo-w-link" type="button" data-tab="log">See all ${logs.length} in the Change log</button>` : ""}`;
  return info;
}

/* ---------- To do next ---------- */

function todayHtml() {
  if (!TS) return `<p class="seo-note">Loading today's tasks…</p>`;
  if (TS.failed) return `<p class="seo-note">Today's tasks couldn't be read.</p>`;
  if (!TS.ids) {
    return `<div class="seo-ow-today seo-row" style="margin:0"><span class="seo-note">Today's task list isn't made yet. It's made when the SEO team opens Tasks.</span>
      <span class="seo-sp"></span><button class="seo-btn" type="button" data-tab="opps">Open Tasks</button></div>`;
  }
  const list = TS.ids.map((id) => TS.tasks.find((t) => t.id === id)).filter(Boolean);
  const st = list.flatMap(stepsOf);
  const a = st.filter(doneish).length, b = st.filter((s) => s.status === "ticked").length;
  const pct = (n) => (st.length ? (n / st.length) * 100 : 0);
  return `<div class="seo-ow-today">
    <div class="seo-row" style="margin:0"><strong>Today: ${list.filter(finished).length} of ${plural(list.length, "task")} finished</strong>
      <span class="seo-sp"></span><button class="seo-btn" type="button" data-tab="opps">Open Tasks</button></div>
    <div class="seo-ow-bar"><i class="g" style="width:${pct(a)}%"></i><i class="y" style="width:${pct(b)}%"></i></div>
    <span class="seo-note">${a} steps done · ${b} checked on the website tonight · ${st.length - a - b} to do</span></div>`;
}

// The few things that most need someone, most urgent first (up to 5)
function nextUp(c, { r, cur, prev, losers }) {
  const w = c.work, h = c.h, out = [];
  const id = (p) => pageOf(c.data, p)?.id || "";

  // 1. Bookings and enquiries from Google visitors falling hard
  if (prev && prev.conversions >= 10 && cur.conversions <= prev.conversions * 0.6) {
    const pc = Math.round((1 - cur.conversions / prev.conversions) * 100);
    out.push({ tone: "red", short: "find out why key events fell",
      text: `Key events from Google visitors (bookings and enquiries tracked in GA4) fell ${pc}%: ${h.fmtInt(cur.conversions)} vs ${h.fmtInt(prev.conversions)}. Check the booking button and enquiry form still work, and that GA4 still records them.`,
      btn: `<button class="seo-btn" type="button" data-drask="${h.esc(`Key events (bookings and enquiries) from Google visitors fell from ${prev.conversions} to ${cur.conversions} between ${r.from} and ${r.to}, while clicks went from ${prev.clicks} to ${cur.clicks}. What are the most likely causes, and what should we check first?`)}">Ask the Advisor</button>` });
  }

  // 2. Changes that made things worse (last 10 weeks, the same as the Results tab's red number)
  const recent = h.addDays(todayPerth(), -75);
  (w.tracks || []).filter((T) => T.status === "final" && T.verdict === "worse" && T.date >= recent)
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 2).forEach((T) => out.push({
      tone: "red", short: `check “${shortT(T.title || "a change", 30)}”`,
      text: `“${T.title || "A change"}” on ${titleOf(w, c.data, T.path)} (${h.fmtDate(T.date, false)}) made things worse over 4 weeks. Undo it, or ask the Advisor why.`,
      btn: `<button class="seo-btn" type="button" data-tab="results" data-rsgo="${h.esc(T.id)}">See why</button>` }));

  // 3. Priority pages dropping (or not in Google) that nobody is working on
  let rows = [];
  try { rows = priorityRows(c); } catch (e) { rows = []; }
  const since28 = h.addDays(c.data.ov.periodEnd, -28);
  rows.filter((x) => x.tone === "red").filter((x) => {
    const o = workOn(c, x.path);
    return !(o.log && o.log.date >= since28) && !o.today;
  }).slice(0, 2).forEach((x) => {
    const o = workOn(c, x.path), name = titleOf(w, c.data, x.path), pid = id(x.path);
    out.push({ tone: "red", short: shortT(name, 36),
      text: `★ ${name} ${x.label === "Not in Google" ? "isn't in Google" : "is dropping"}${x.why[0] ? `: ${x.why[0].replace(/\.$/, "")}` : ""}. ${
        o.open ? "Its tasks aren't on today's list." : "Nothing has been changed on it in the last 4 weeks."}`,
      btn: o.open ? `<button class="seo-btn" type="button" data-tab="opps">Open Tasks</button>`
        : pid ? `<button class="seo-btn" type="button" data-open="${h.esc(pid)}">Open its plan</button>` : "" });
  });

  // 4. Other pages losing clicks that nobody has looked at
  const pri = new Set(rows.map((x) => npath(x.path)));
  (losers || []).filter((m) => m.was != null && m.was - m.now >= 15 && !pri.has(npath(m.p.path))).forEach((m) => {
    if (out.length >= 5) return;
    const o = workOn(c, m.p.path);
    if (o.log || o.open || !o.known) return;
    const name = titleOf(w, c.data, m.p.path);
    out.push({ tone: "amber", short: shortT(name, 36),
      text: `${name} lost ${h.fmtInt(m.was - m.now)} clicks, and nobody has worked on it.`,
      btn: `<button class="seo-btn" type="button" data-open="${h.esc(m.p.id)}">See why</button>` });
  });
  return out.slice(0, 5);
}

/* ---------- the summary line and the card ---------- */

// a: { r, cur, prev, cmp, winners, losers, driversOk } → { line, card }
export function workHtml(c, a) {
  injectCss();
  const h = c.h;
  const done = doneInfo(c, a.r);
  const next = nextUp(c, a);

  const bits = [];
  if (a.prev) {
    const dc = a.cur.clicks - a.prev.clicks;
    const pc = a.prev.clicks ? Math.round(Math.abs(dc / a.prev.clicks) * 100) : 0;
    const drv = a.driversOk && dc ? (dc > 0 ? a.winners : a.losers)[0] : null;
    bits.push(dc ? `Clicks ${dc > 0 ? "up" : "down"} ${pc}%${drv ? `, mostly ${h.esc(shortT(titleOf(c.work, c.data, drv.p.path), 40))}` : ""}.`
      : "Clicks held steady.");
  }
  bits.push(done.n ? `${plural(done.n, "change")} made${done.judged ? `: ${done.helped} helped, ${done.worse} made it worse`
    : done.measuring ? ", still being measured" : ""}.` : "No changes logged.");
  if (TS && TS.ids) {
    const list = TS.ids.map((id) => TS.tasks.find((t) => t.id === id)).filter(Boolean);
    bits.push(`Today: ${list.filter(finished).length} of ${plural(list.length, "task")} finished.`);
  }
  if (next[0]) bits.push(`<strong>Next:</strong> ${h.esc(next[0].short)}.`);
  else if (TS) bits.push("Nothing urgent.");
  const line = `<p class="seo-ow-line"><span class="seo-note">${h.fmtDate(a.r.from, false)} – ${h.fmtDate(a.r.to)}</span> ${bits.join(" ")}</p>`;

  const card = `<div class="seo-card seo-ow">
    <div class="seo-ow-col">
      <div class="seo-row" style="margin:0 0 6px"><h3 style="margin:0">Done in these dates</h3><span class="seo-sp"></span>
        <button class="seo-w-link" type="button" data-tab="log">Change log</button>
        <button class="seo-w-link" type="button" data-tab="results">Results</button></div>
      ${done.html}
    </div>
    <div class="seo-ow-col">
      <h3 style="margin:0 0 6px">To do next</h3>
      ${todayHtml()}
      ${next.length ? `<ul class="seo-ow-next">${next.map((x) => `<li class="is-${x.tone}"><span>${h.esc(x.text)}</span>${x.btn}</li>`).join("")}</ul>`
        : TS ? `<p class="seo-note" style="margin-top:10px">Nothing urgent: no priority page dropping without work, and no change that made things worse.</p>` : ""}
    </div></div>`;
  return { line, card };
}

const CSS = `
.seo-ow-line{margin:0 0 12px;padding:10px 14px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:#f8fafc;font-size:14px;line-height:1.5}
.seo-ow{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:22px}
.seo-ow-col{min-width:0}
.seo-ow-col .seo-w-link{margin-left:10px;font-size:13px}
.seo-ow-sum{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 6px}
.seo-ow-done{list-style:none;margin:0;padding:0;font-size:13px;line-height:1.45}
.seo-ow-done li{padding:7px 0;border-top:1px solid var(--border,#e5e7eb)}
.seo-ow-done li:first-child{border-top:0}
.seo-ow-done .seo-w-link{margin-left:0}
.seo-ow-r1{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:2px}
.seo-ow-today{padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:#f8fafc;font-size:13px}
.seo-ow-bar{display:flex;height:8px;margin:8px 0 6px;border-radius:4px;background:#e5e7eb;overflow:hidden}
.seo-ow-bar i{display:block;height:100%}
.seo-ow-bar .g{background:#16a34a}.seo-ow-bar .y{background:#f59e0b}
.seo-ow-next{list-style:none;margin:10px 0 0;padding:0;font-size:13px;line-height:1.45}
.seo-ow-next li{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:6px;padding:8px 10px;border-left:3px solid #94a3b8;border-radius:8px;background:#fafafa}
.seo-ow-next li.is-red{border-left-color:#dc2626;background:#fef2f2}
.seo-ow-next li.is-amber{border-left-color:#d97706;background:#fffbeb}
.seo-ow-next .seo-btn{flex:none}
.seo-ow-tag{display:inline-block;margin-top:3px;padding:0 7px;border-radius:999px;font-size:11px;font-weight:600;background:#f1f5f9;color:#475569}
.seo-ow-tag.is-green{background:#ecfdf5;color:#047857}.seo-ow-tag.is-red{background:#fef2f2;color:#b91c1c}
.seo-ow-tag.is-blue{background:#eff6ff;color:#1d4ed8}.seo-ow-tag.is-amber{background:#fffbeb;color:#b45309}
@media (max-width:900px){.seo-ow{grid-template-columns:1fr}}
`;
function injectCss() {
  if (document.getElementById("seo-ow-css")) return;
  const s = document.createElement("style");
  s.id = "seo-ow-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
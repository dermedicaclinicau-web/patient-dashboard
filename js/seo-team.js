// seo-team.js — SEO → Reports (Admins only).
// The SEO results for a period, and what each person did and when: time in the SEO section, the first and last thing they did
// each day, steps ticked and whether the nightly website check confirmed them, skips, changes logged and whether they helped,
// saves made to the website (from the portal, and straight in WordPress), the pages they worked on, and Social posts.
// Plus an Admin's note per person per month.
// Reads: seo_task_log, seo_task_days, seo_tasks, social_posts, seo_staff_reviews, seo_activity, seo_wp_edits, and the SEO data seo.js loaded.
// Writes (Admins only): seo_staff_reviews/{yyyy-mm}__{person}, and seo_settings/main.wpPeople (which WordPress login is which person).
import { db, auth } from "./firebase-config.js";
import { collection, doc, getDoc, getDocs, query, where, setDoc, updateDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { titleOf, trackChip } from "./seo-work.js";
import { callApi } from "./appointments.js";

const PERIODS = [["today", "Today"], ["yesterday", "Yesterday"], ["7", "Last 7 days"], ["28", "Last 28 days"],
  ["thisMonth", "This month"], ["lastMonth", "Last month"], ["90", "Last 90 days"]];
const GRANS = [["day", "Daily"], ["week", "Weekly"], ["month", "Monthly"]];
const REVIEW = { good: ["On track", "green"], ok: ["Needs support", "amber"], concern: ["Concern", "red"] };
const SYSTEM = new Set(["website", "website check"]);
const VERDICTS = ["helped", "flat", "worse", "thin"];

/* ---------- helpers ---------- */

const tsDate = (t) => (t?.toDate ? t.toDate() : t instanceof Date ? t : t ? new Date(t) : null);
const ms = (t) => tsDate(t)?.getTime() || 0;
const PERTH = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" });
const HM = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Perth", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const todayPerth = () => PERTH.format(new Date());
const perthDay = (v) => { const d = tsDate(v); return d && !isNaN(d) ? PERTH.format(d) : ""; };
const minOf = (d) => { const [h, m] = HM.format(d).split(":").map(Number); return (h % 24) * 60 + m; };
const clock = (min) => { const h = Math.floor(min / 60) % 24, m = min % 60; return `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`; };
const dur = (min) => (!min ? "—" : min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}`);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
const weekStart = (iso) => addDays(iso, -((new Date(iso + "T00:00:00Z").getUTCDay() + 6) % 7));
const pkey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
const firstWord = (s) => pkey(s).split("-")[0] || "";
const pageKey = (p) => String(p || "").trim().replace(/^https?:\/\/[^/]+/i, "").split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase() || "/";
const pk = (path, wpId) => (path ? pageKey(path) : wpId ? "wp:" + wpId : "");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
const fmtDay = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const fmtShort = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
const monthName = (ym) => new Date(ym.slice(0, 7) + "-01T00:00:00Z").toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
const when = (t) => {
  const d = tsDate(t);
  return d && !isNaN(d) ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Australia/Perth" }) : "";
};
const verdictOf = (T) => (T.status === "undone" ? "undone" : T.status === "final" && VERDICTS.includes(T.verdict) ? T.verdict : "measuring");
const savesOf = (x) => x.site.length + x.wp.filter((e) => e.kind !== "auto").length;

function periodOf(p) {
  const t = todayPerth();
  if (p === "today") return { from: t, to: t };
  if (p === "yesterday") { const y = addDays(t, -1); return { from: y, to: y }; }
  if (p === "thisMonth") return { from: t.slice(0, 8) + "01", to: t };
  if (p === "lastMonth") {
    const [y, m] = t.split("-").map(Number);
    return { from: new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10), to: new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10) };
  }
  const n = Number(p) || 28;
  return { from: addDays(t, -(n - 1)), to: t };
}

const counts = () => ({ helped: 0, flat: 0, worse: 0, thin: 0, measuring: 0, undone: 0 });
const blank = (key, name) => ({
  key, name, role: "", days: new Map(), time: new Map(), pages: new Map(), site: [], wp: [], minutes: 0,
  ticked: 0, manual: 0, confirmed: 0, notFound: 0, unticked: 0, waiting: 0,
  skips: [], dismissed: [], misses: [], comments: 0, lists: 0, priority: 0, changes: [],
  made: counts(), record: counts(),
  social: { created: 0, sent: 0, approvedFirst: 0, approvedAfter: 0, changes: 0, rejected: 0, posted: 0, approvals: 0, reviews: 0 },
});

/* ---------- putting the report together ---------- */

async function build(c, from, to) {
  const inRange = (d) => !!d && d >= from && d <= to;
  const [logS, dayS, taskS, postS, revS, actS, wpS, staffR] = await Promise.all([
    // 4 weeks earlier too, so a step ticked before the period but confirmed in it is credited to whoever ticked it
    getDocs(query(collection(db, "seo_task_log"), where("day", ">=", addDays(from, -28)), where("day", "<=", to))),
    getDocs(query(collection(db, "seo_task_days"), where("day", ">=", from), where("day", "<=", to))),
    getDocs(collection(db, "seo_tasks")).catch((e) => { console.warn("Reports: tasks not read", e); return null; }),
    getDocs(collection(db, "social_posts")).catch((e) => { console.warn("Reports: Social not read", e); return null; }),
    getDocs(query(collection(db, "seo_staff_reviews"), where("month", "==", to.slice(0, 7))))
      .catch((e) => { console.warn("Reports: notes not read (publish the seo_staff_reviews rule)", e); return null; }),
    getDocs(query(collection(db, "seo_activity"), where("day", ">=", from), where("day", "<=", to)))
      .catch((e) => { console.warn("Reports: time in SEO not read (publish the seo_activity rule)", e); return null; }),
    getDocs(query(collection(db, "seo_wp_edits"), where("day", ">=", from), where("day", "<=", to)))
      .catch((e) => { console.warn("Reports: website saves not read (publish the seo_wp_edits rule)", e); return null; }),
    callApi({ action: "staffList" }).then((r) => (r && r.staff) || []).catch(() => []),
  ]);

  const P = new Map();
  const who = (name) => {
    const n = String(name || "").trim();
    const k = pkey(n);
    if (!k || SYSTEM.has(n.toLowerCase())) return null;
    if (!P.has(k)) P.set(k, blank(k, n));
    return P.get(k);
  };
  const team = { ticked: 0, manual: 0, confirmed: 0, foundDone: 0, notFound: 0, tasksDone: 0, skipped: 0, changes: 0, posted: 0,
    saves: 0, minutes: 0, made: counts() };

  // One record per person per day. mins: every minute of work (0–1439, Perth time). seo: the minutes in the SEO section.
  // wpm: WordPress editing. Plus their first and last minute, and what they did.
  const dayRec = (x, day) => {
    let r = x.time.get(day);
    if (!r) {
      r = { mins: new Set(), seo: new Set(), wpm: new Set(), wpAt: [], first: null, last: null,
        acts: 0, steps: 0, changes: 0, wp: 0, posts: 0, pages: new Set() };
      x.time.set(day, r);
    }
    return r;
  };
  const addMin = (r, m, part = "") => {
    if (!(m >= 0 && m < 1440)) return;
    r.mins.add(m);
    if (part) r[part].add(m);
    r.first = r.first == null ? m : Math.min(r.first, m);
    r.last = r.last == null ? m + 1 : Math.max(r.last, m + 1);
  };
  // The 5 minutes around something they did
  const addBlock = (r, m, part = "") => { const s = Math.floor(m / 5) * 5; for (let k = s; k < s + 5; k++) addMin(r, k, part); };
  // An action at a time (or on a day, when the time isn't known or is for another day)
  const stamp = (x, at, what = "", page = "", dayIn = "") => {
    if (!x) return;
    const d = tsDate(at);
    const ok = !!d && !isNaN(d) && (!dayIn || perthDay(d) === dayIn);
    const day = ok ? perthDay(d) : dayIn;
    if (!inRange(day)) return;
    const r = dayRec(x, day);
    if (ok) addBlock(r, minOf(d));   // about 5 minutes for each thing they did
    r.acts++;
    if (what) r[what]++;
    if (page) r.pages.add(page);
    x.days.set(day, (x.days.get(day) || 0) + 1);
  };
  // The pages each person worked on, and what they did there
  const onPage = (x, path, kind, day, title = "", wpId = 0) => {
    if (!x || !inRange(day)) return;
    const k = pk(path, wpId);
    if (!k) return;
    let pg = x.pages.get(k);
    if (!pg) { pg = { key: k, path: path || "", title: "", steps: 0, changes: 0, site: 0, wp: 0, last: "" }; x.pages.set(k, pg); }
    pg[kind]++;
    if (day > pg.last) pg.last = day;
    if (title && !pg.title) pg.title = String(title);
  };

  // Who ticked each step: the latest tick in the log, otherwise the name saved on the step
  const stepBy = new Map(), waitingBy = new Map();
  for (const d of taskS ? taskS.docs : []) {
    for (const [sid, s] of Object.entries(d.data().steps || {})) {
      if (!s || !s.byName) continue;
      stepBy.set(`${d.id}|${sid}`, s.byName);
      if (s.status === "ticked") waitingBy.set(pkey(s.byName), (waitingBy.get(pkey(s.byName)) || 0) + 1);
    }
  }

  /* Tasks: ticks, skips and comments by people; confirmed and not found by the nightly website check */
  const tickBy = new Map();
  const log = logS.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => ms(a.at) - ms(b.at));
  for (const e of log) {
    const key = `${e.taskId || ""}|${e.stepId || ""}`;
    const inR = inRange(e.day);
    if (e.by === "website") {
      if (!inR) continue;
      if (e.action === "confirm") {
        // "Found already done on the website": nobody ticked it, so nobody is credited
        const name = /^confirmed/i.test(e.note || "") ? tickBy.get(key) || stepBy.get(key) : "";
        const x = name ? who(name) : null;
        if (x) { x.confirmed++; team.confirmed++; } else team.foundDone++;
      } else if (e.action === "missing") {
        team.notFound++;
        const x = who(tickBy.get(key) || stepBy.get(key));
        if (x) { x.notFound++; x.misses.push(e); }
      } else if (e.action === "taskdone") team.tasksDone++;
      continue;
    }
    if (e.action === "tick" || e.action === "done") tickBy.set(key, e.byName || "");
    if (!inR) continue;
    const x = who(e.byName);
    if (!x) continue;
    if (e.role && !x.role) x.role = String(e.role);
    const step = e.action === "tick" || e.action === "done";
    stamp(x, e.at, step ? "steps" : "", step ? pk(e.path) : "", e.day);
    if (step && e.path) onPage(x, e.path, "steps", e.day);
    if (e.action === "tick") { x.ticked++; team.ticked++; }
    else if (e.action === "done") { x.manual++; team.manual++; }
    else if (e.action === "untick") x.unticked++;
    else if (e.action === "skip") { x.skips.push(e); team.skipped++; }
    else if (e.action === "dismiss") x.dismissed.push(e);
    else if (e.action === "comment") x.comments++;
    else if (e.action === "add" || e.action === "plan") x.lists++;
    else if (e.action === "priority") x.priority++;
  }

  /* Change log, what each change did (Results), and fixes made on the website from Site health and the Advisor */
  const trackByLog = new Map();
  for (const T of c.work.tracks || []) {
    for (const l of T.logs || []) {
      const id = typeof l === "string" ? l : l && l.id;
      if (id) trackByLog.set(id, T);
    }
  }
  for (const e of c.work.log || []) {
    if (!inRange(e.date) || e.by === "website") continue;
    const x = who(e.byName);
    if (!x) continue;
    const T = trackByLog.get(e.id) || null;
    x.changes.push({ ...e, T });
    team.changes++;
    stamp(x, e.at || e.createdAt, "changes", pk(e.url), e.date);
    if (e.url) onPage(x, e.url, "changes", e.date);
    if (e.source === "site-health" || e.source === "advisor") {
      x.site.push({ at: e.at || e.createdAt, title: e.title, path: e.url || "", source: "portal", kind: "save",
        what: e.source === "advisor" ? "Change from the SEO Advisor" : "Fix from Site health" });
      dayRec(x, e.date).wp++;
      team.saves++;
      if (e.url) onPage(x, e.url, "site", e.date);
    }
    const v = T ? verdictOf(T) : "measuring";
    x.made[v]++;
    team.made[v]++;
  }

  /* Social: written, sent for approval, approved first time or sent back, posted by hand */
  for (const d of postS ? postS.docs : []) {
    const p = d.data();
    const creator = p.createdByName || "";
    const cd = perthDay(p.createdAt);
    if (inRange(cd) && p.status !== "deleted") { const x = who(creator); if (x) { x.social.created++; stamp(x, p.createdAt, "posts", "", cd); } }
    let sentBack = false;
    for (const hh of Array.isArray(p.history) ? p.history : []) {
      const day = perthDay(hh.at), what = String(hh.what || ""), inR = inRange(day);
      if (/^(changes requested|rejected)/i.test(what)) {
        if (inR) {
          const cx = who(creator);
          if (cx) cx.social[/^rejected/i.test(what) ? "rejected" : "changes"]++;
          const rx = who(hh.by);
          if (rx) { rx.social.reviews++; stamp(rx, hh.at, "", "", day); }
        }
        sentBack = true;
        continue;
      }
      if (!inR) continue;
      const x = who(hh.by);
      if (/sent for approval/i.test(what)) { if (x) { x.social.sent++; stamp(x, hh.at, "", "", day); } }
      else if (/^approved and scheduled/i.test(what)) {
        if (x) { x.social.approvals++; stamp(x, hh.at, "", "", day); }
        const cx = who(creator);
        if (cx && pkey(creator) !== pkey(hh.by)) cx.social[sentBack ? "approvedAfter" : "approvedFirst"]++;
      }
    }
    for (const v of Object.values(p.published || {})) {
      const day = perthDay(v && v.at);
      if (!inRange(day)) continue;
      team.posted++;
      if (v.manual) { const x = who(v.by); if (x) { x.social.posted++; stamp(x, v.at, "", "", day); } }
    }
  }

  /* Website saves: from the portal (with the person's name), and straight in WordPress (matched to a person) */
  const staffNames = [...new Set((staffR || []).map((s) => String((s && s.name) || "").trim()).filter(Boolean))].sort();
  const wpMap = (c.work.settings && c.work.settings.wpPeople) || {};
  const unmapped = new Map();
  const guessStaff = (u) => {
    const pool = staffNames.length ? staffNames : [...P.values()].map((x) => x.name);
    const full = pkey(u.name);
    const same = pool.find((n) => full && pkey(n) === full);
    if (same) return same;
    for (const w of [firstWord(u.name), firstWord(String(u.email || "").split("@")[0]), firstWord(u.login)]) {
      if (w.length < 3) continue;
      const hit = pool.filter((n) => firstWord(n) === w);
      if (hit.length === 1) return hit[0];
    }
    return "";
  };
  for (const d of wpS ? wpS.docs : []) {
    const e = { id: d.id, ...d.data() };
    if (!inRange(e.day)) continue;
    let x = null;
    if (e.source === "portal") x = who(e.byName);
    else {
      const u = e.wpUser || {};
      const k = String(u.login || (u.id ? "#" + u.id : "unknown"));
      const m = wpMap[k];
      if (m === "-") continue;   // marked "Not SEO work"
      const name = m || guessStaff(u);
      if (!name) {
        const q = unmapped.get(k) || { login: k, name: u.name || "", email: u.email || "", n: 0 };
        if (e.kind !== "auto") q.n++;
        unmapped.set(k, q);
        continue;
      }
      x = who(name);
    }
    if (!x) continue;
    const real = e.kind !== "auto";   // an autosave counts towards time, not as a save
    stamp(x, e.at, real ? "wp" : "", pk(e.path, e.wpId), e.day);
    if (e.source !== "portal") {   // for the WordPress editing time
      const wd = tsDate(e.at);
      if (wd && !isNaN(wd) && perthDay(wd) === e.day) dayRec(x, e.day).wpAt.push(minOf(wd));
    }
    (e.source === "portal" ? x.site : x.wp).push(e);
    if (real) { onPage(x, e.path, e.source === "portal" ? "site" : "wp", e.day, e.title, e.wpId); team.saves++; }
  }

  /* Time in the SEO section: each minute in use (days before the change: 5-minute blocks) */
  const actDocs = actS ? actS.docs.map((d) => d.data()) : [];
  const nameByUid = new Map();
  actDocs.forEach((a) => { if (a.uid && String(a.name || "").trim()) nameByUid.set(a.uid, String(a.name).trim()); });
  // The name they logged in with. If it isn't written the same way elsewhere ("Jasper" and "Jasper Lee"),
  // it joins the one person with the same first name, so their time and their work stay on one card.
  const whoTime = (a) => {
    const n = String(a.name || "").trim() || nameByUid.get(a.uid) || "";
    if (!pkey(n) || P.has(pkey(n))) return who(n);
    const same = [...P.values()].filter((p) => firstWord(p.name) === firstWord(n));
    return same.length === 1 ? same[0] : who(n);
  };
  for (const a of actDocs) {
    if (!inRange(a.day)) continue;
    const x = whoTime(a);
    if (!x) continue;
    const r = dayRec(x, a.day);
    for (const s of Array.isArray(a.mins) ? a.mins : []) addMin(r, Number(s), "seo");
    for (const s of Array.isArray(a.slots) ? a.slots : []) {
      const n = Number(s);
      if (n >= 0 && n < 288) addBlock(r, n * 5, "seo");
    }
  }

  /* For the people in the report: steps waiting for tonight's check, their 6-month track record, and their time */
  for (const [k, n] of waitingBy) { const x = P.get(k); if (x) x.waiting = n; }
  const since = addDays(to, -182);
  for (const T of c.work.tracks || []) {
    if (!T.date || T.date < since || T.date > to) continue;
    const names = new Set((T.logs || []).map((l) => (l && typeof l === "object" ? pkey(l.by) : "")).filter(Boolean));
    for (const k of names) { const x = P.get(k); if (x) x.record[verdictOf(T)]++; }
  }
  // WordPress editing: about 5 minutes for each save, plus the time between two saves up to 20 minutes apart
  const WP_GAP = 20;
  for (const x of P.values()) {
    x.activeDays = new Set(x.days.keys());
    x.seoMin = 0;
    x.wpMin = 0;
    for (const [day, r] of x.time) {
      const t = [...new Set(r.wpAt)].sort((a, b) => a - b);
      t.forEach((m, i) => {
        addBlock(r, m, "wpm");
        const n = t[i + 1];
        if (n != null && n - m <= WP_GAP) for (let k = m; k < n; k++) addMin(r, k, "wpm");
      });
      if (r.mins.size) x.activeDays.add(day);
      x.seoMin += r.seo.size;
      x.wpMin += r.wpm.size;
    }
    x.minutes = [...x.time.values()].reduce((a, r) => a + r.mins.size, 0);
    team.minutes += x.minutes;
  }

  const listSet = new Set(dayS.docs.map((d) => d.data().day || d.id));
  const effort = (x) => x.ticked + x.manual + x.changes.length + savesOf(x) + x.social.created + x.social.posted
    + x.social.approvals + Math.round(x.minutes / 30);
  return {
    from, to, team, listSet, listDays: listSet.size,
    listTasks: dayS.docs.reduce((a, d) => a + ((d.data().ids || []).length), 0),
    people: [...P.values()].sort((a, b) => effort(b) - effort(a) || a.name.localeCompare(b.name)),
    reviews: new Map((revS ? revS.docs : []).map((d) => [d.data().personKey, d.data()])),
    reviewsOk: !!revS, socialOk: !!postS, actOk: !!actS, wpOk: !!wpS, wpCount: wpS ? wpS.size : 0,
    unmapped: [...unmapped.values()].sort((a, b) => b.n - a.n),
    staffNames: staffNames.length ? staffNames : [...P.values()].map((x) => x.name).sort(),
  };
}

// What's worth a look, and what's going well. Small numbers are left alone: they say too little.
function flagsOf(x, R) {
  const bad = [], good = [];
  const checked = x.confirmed + x.notFound;
  if (checked >= 5 && x.confirmed / checked < 0.7) bad.push(`${x.notFound} of ${checked} ticked steps weren't found on the website`);
  else if (x.notFound >= 3) bad.push(`${x.notFound} ticked steps weren't found on the website`);
  if (checked >= 5 && x.confirmed / checked >= 0.9) good.push(`${pct(x.confirmed, checked)}% of their ticked steps were confirmed on the website`);
  if (x.skips.length >= 3) bad.push(`Skipped ${x.skips.length} tasks: check the reasons below`);
  if (x.unticked >= 3) bad.push(`Undid ${x.unticked} ticks`);
  if (R.listDays >= 5 && (x.ticked + x.manual) > 0 && x.activeDays.size < R.listDays * 0.5) {
    bad.push(`Active on ${x.activeDays.size} of the ${R.listDays} days with a task list`);
  }
  if (x.record.worse >= 2) bad.push(`${x.record.worse} of their changes made things worse (last 6 months)`);
  if (x.record.helped >= 2) good.push(`${x.record.helped} of their changes helped (last 6 months)`);
  const s = x.social, judged = s.approvedFirst + s.approvedAfter + s.rejected;
  if (judged >= 3 && s.changes + s.rejected > s.approvedFirst) bad.push(`More posts sent back (${s.changes + s.rejected}) than approved first time (${s.approvedFirst})`);
  if (judged >= 3 && s.approvedFirst / judged >= 0.8) good.push(`${s.approvedFirst} of ${judged} posts approved first time`);
  return { bad, good };
}

/* ---------- AI summary (Admins only): the numbers below, written up by Claude through Apps Script (SeoTeamAi.gs) ---------- */

const AI_COL = "seo_team_ai";
const PROD = { strong: ["Strong", "good"], steady: ["Steady", "ok"], low: ["Below expected", "low"], unclear: ["Can't tell yet", "na"] };
const aiId = (from, to) => `${from}__${to}`;
const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const median = (a) => { const s = a.filter((v) => v != null).sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };

// What the numbers look like now. When they change, the saved summary is marked out of date.
const basisOf = (R, list) => [list.map((x) => x.key).sort().join(","), R.team.ticked, R.team.manual, R.team.confirmed,
  R.team.notFound, R.team.changes, R.team.saves, R.team.posted].join("|");

// The site's SEO results for the dates, vs the same number of days before
function seoFacts(c, R) {
  const h = c.h, end = c.data?.ov?.periodEnd;
  if (!end || R.from > end) return null;
  const sTo = R.to > end ? end : R.to, n = daysBetween(R.from, sTo) + 1;
  const cur = h.sumRange(c.data.days, R.from, sTo), prev = h.sumRange(c.data.days, addDays(R.from, -n), addDays(R.from, -1));
  const pick = (o) => ({ clicks: o.clicks, nonBrandClicks: o.nonBrand ?? null, impressions: o.impressions,
    avgPosition: o.position != null ? Math.round(o.position * 10) / 10 : null, keyEvents: o.conversions });
  return { dates: `${R.from} to ${sTo}`, now: pick(cur), daysBefore: prev.days >= n * 0.8 ? pick(prev) : null };
}

// Output for the days and time worked, for the productivity part of the AI summary
function prodOf(x, R) {
  const r1 = (v) => Math.round(v * 10) / 10;
  const steps = x.ticked + x.manual, saves = savesOf(x);
  const out = steps + x.changes.length + saves + x.social.created + x.social.posted;
  const days = x.activeDays.size, hrs = x.minutes / 60, checked = x.confirmed + x.notFound;
  const listDaysActive = [...x.activeDays].filter((d) => R.listSet.has(d)).length;
  return {
    outputTotal: out,
    outputParts: { stepsDone: steps, changesLogged: x.changes.length, websiteSaves: saves,
      socialWritten: x.social.created, socialPostedByHand: x.social.posted },
    outputPerActiveDay: days ? r1(out / days) : null,
    stepsPerActiveDay: days ? r1(steps / days) : null,
    outputPerTrackedHour: hrs >= 2 ? r1(out / hrs) : null,
    trackedHours: r1(hrs),
    activeOnTaskListDays: R.listDays ? `${listDaysActive} of ${R.listDays}` : null,
    confirmedPct: checked >= 5 ? pct(x.confirmed, checked) : null,
    pagesWorkedOn: x.pages.size,
    enoughData: days >= 5 && out >= 10,
  };
}

// The team's output, from each person's numbers
function teamProd(people, R) {
  const r1 = (v) => Math.round(v * 10) / 10;
  const out = people.reduce((a, p) => a + ((p.productivity && p.productivity.outputTotal) || 0), 0);
  const hrs = people.reduce((a, p) => a + ((p.productivity && p.productivity.trackedHours) || 0), 0);
  return { outputTotal: out, outputPerTaskListDay: R.listDays ? r1(out / R.listDays) : null,
    outputPerTrackedHour: hrs >= 2 ? r1(out / hrs) : null, trackedHours: r1(hrs) };
}

// One person's numbers, plus the period before (PR) when it was built
function factsOf(c, R, x, PR) {
  const f = flagsOf(x, R), checked = x.confirmed + x.notFound, s = x.social;
  const worked = [...x.time.values()].filter((r) => r.first != null);
  const timeDays = [...x.time.values()].filter((r) => r.mins.size).length;
  const wd = {};
  for (const d of x.activeDays) { const k = WD[(new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7]; wd[k] = (wd[k] || 0) + 1; }
  const st = median(worked.map((r) => r.first)), fin = median(worked.map((r) => r.last));
  const px = PR ? PR.people.find((p) => p.key === x.key) : null;
  const main = [...x.pages.values()].sort((a, b) => (b.steps + b.changes + b.site + b.wp) - (a.steps + a.changes + a.site + a.wp)).slice(0, 5)
    .map((pg) => (pg.path && pg.path.startsWith("/") ? pg.title || titleOf(c.work, c.data, pg.path) : pg.title || "A template or draft"));
  return {
    name: x.name, role: x.role || "",
    daysActive: x.activeDays.size, daysWithTaskList: R.listDays, activeWeekdays: wd,
    time: { totalMinutes: x.minutes, seoSectionMinutes: x.seoMin, wordpressMinutes: x.wpMin,
      avgMinutesPerDayWorked: timeDays ? Math.round(x.minutes / timeDays) : 0,
      usualStart: st == null ? "" : clock(st), usualFinish: fin == null ? "" : clock(fin) },
    steps: { ticked: x.ticked, markedDoneCantBeChecked: x.manual, confirmedOnWebsite: x.confirmed, notFoundOnWebsite: x.notFound,
      confirmedRatePct: pct(x.confirmed, checked), waitingForTonightsCheck: x.waiting, unticked: x.unticked },
    skippedTotal: x.skips.length,
    skipped: x.skips.slice(0, 8).map((e) => ({ task: String(e.taskTitle || "A task").slice(0, 100), reason: String(e.note || "none given").slice(0, 160) })),
    aiTasksDismissed: x.dismissed.length,
    changesLogged: x.changes.length, changeResults: x.made,
    changeExamples: x.changes.slice(0, 6).map((e) => ({ title: String(e.title || "A change").slice(0, 100), result: e.T ? verdictOf(e.T) : "not measured" })),
    trackRecord6Months: x.record,
    websiteSaves: { fromPortal: x.site.length, inWordPress: x.wp.filter((e) => e.kind !== "auto").length },
    pagesWorkedOn: x.pages.size, mainPages: main,
    comments: x.comments, taskListsMade: x.lists,
    social: { written: s.created, sentForApproval: s.sent, approvedFirstTime: s.approvedFirst, approvedAfterChanges: s.approvedAfter,
      sentBackForChanges: s.changes, rejected: s.rejected, postedByHand: s.posted, approvedOthersPosts: s.approvals, sentBackOthersPosts: s.reviews },
    productivity: prodOf(x, R),
    portalFlags: { concerns: f.bad, goingWell: f.good },
    periodBefore: !PR ? null : !px ? "No activity in the period before" : {
      daysActive: px.activeDays.size, totalMinutes: px.minutes, ticked: px.ticked + px.manual, confirmedOnWebsite: px.confirmed,
      notFoundOnWebsite: px.notFound, changesLogged: px.changes.length, websiteSaves: savesOf(px), socialWritten: px.social.created,
      productivity: prodOf(px, PR) },
  };
}
// Shorter, for the team summary
const slimFacts = ({ skipped, changeExamples, mainPages, activeWeekdays, ...rest }) => rest;

function teamFacts(c, R, PR, people) {
  const t = R.team, checked = t.confirmed + t.notFound;
  return {
    dates: `${R.from} to ${R.to}`, days: daysBetween(R.from, R.to) + 1, seoResults: seoFacts(c, R),
    team: { timeMinutes: t.minutes, websiteSaves: t.saves, daysWithTaskList: R.listDays, tasksOnLists: R.listTasks,
      stepsTicked: t.ticked, markedDone: t.manual, confirmedOnWebsite: t.confirmed, confirmedRatePct: pct(t.confirmed, checked),
      notFoundOnWebsite: t.notFound, alreadyDoneFoundByCheck: t.foundDone, tasksFinished: t.tasksDone, tasksSkipped: t.skipped,
      changesLogged: t.changes, changeResults: t.made, socialPostsPublished: R.socialOk ? t.posted : null },
    teamProductivity: teamProd(people, R),
    teamBefore: PR ? { timeMinutes: PR.team.minutes, websiteSaves: PR.team.saves, stepsTicked: PR.team.ticked + PR.team.manual,
      confirmedOnWebsite: PR.team.confirmed, notFoundOnWebsite: PR.team.notFound, changesLogged: PR.team.changes,
      // Admins left out of the period before too when none are in this one (Hide Admins)
      productivity: teamProd(PR.people.filter((x) => people.some((p) => /^admin$/i.test(p.role)) || !/^admin$/i.test(x.role))
        .map((x) => ({ productivity: prodOf(x, PR) })), PR) } : null,
    dataGaps: [!R.actOk && "Time in SEO couldn't be read", !R.wpOk && "Website saves couldn't be read", !R.socialOk && "Social couldn't be read",
      R.unmapped.length && `${R.unmapped.length} WordPress login(s) aren't matched to a person, so their saves aren't counted`].filter(Boolean),
    people,
  };
}

async function aiApi(op, facts) {
  const r = await callApi({ action: "seoTeamAi", op, facts: JSON.stringify(facts) });
  if (!r) throw new Error("No answer from the server. Try again.");
  if (r.problem) throw new Error(r.problem);
  if (r.ok === false) {
    throw new Error(r.error === "FORBIDDEN" ? "Only Admins can write the summary."
      : r.error === "UNAUTHORIZED" ? "You've been signed out. Sign in again, then try again." : r.error || "Something went wrong.");
  }
  return r.result || {};
}

// Runs the jobs n at a time
async function pool(jobs, n, after) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => {
    while (i < jobs.length) { const j = jobs[i++]; await j(); after(); }
  }));
}

// A person's summary as plain text, for their monthly note
const noteText = (p) => [p.headline, p.summary,
  p.productivity && p.productivity.rating ? `Productivity: ${(PROD[p.productivity.rating] || PROD.unclear)[0]}. ${p.productivity.summary || ""}`.trim() : "",
  ...[["Went well", p.strengths], ["To look at", p.watch], ["To raise", p.talk]]
    .filter(([, a]) => Array.isArray(a) && a.length).map(([l, a]) => `${l}:\n${a.map((s) => "• " + s).join("\n")}`)]
  .filter(Boolean).join("\n\n");

/* ---------- the tab ---------- */

export async function renderTeamReport(body, c) {
  injectCss();
  const h = c.h, esc = h.esc;
  const wrap = document.createElement("div");
  wrap.className = "seo-rp";
  body.replaceChildren(wrap);
  if (!c.isAdmin) { wrap.innerHTML = `<div class="seo-empty">Reports are for Admins only.</div>`; return; }
  const ui = c.work.rpui || (c.work.rpui = { period: "28", hideAdmins: false, gran: "day" });
  if (!ui.gran) ui.gran = "day";
  const pend = {};   // statuses chosen but not saved yet
  let R = null;
  let AI = null, PR = null, prKey = "";   // the saved AI summary for these dates, and the period before (built when it's needed)
  const aiRun = { busy: false, done: 0, total: 0, err: "", one: "" };

  async function go() {
    const { from, to } = periodOf(ui.period);
    wrap.innerHTML = `<div class="seo-empty">Putting the report together…</div>`;
    try { R = await build(c, from, to); }
    catch (e) {
      console.error("Report not built:", e);
      if (wrap.isConnected) {
        wrap.innerHTML = `<div class="seo-empty seo-err">${esc(/permission/i.test(e?.message || "")
          ? "The report couldn't read the team's records. Check you're signed in as an Admin." : e?.message || String(e))}</div>`;
      }
      return;
    }
    AI = null; PR = null; prKey = ""; aiRun.err = "";
    try {
      const s = await getDoc(doc(db, AI_COL, aiId(from, to)));
      if (s.exists()) AI = JSON.parse(s.data().json || "null");
    } catch (e) { console.warn("Reports: saved AI summary not read (publish the seo_team_ai rule)", e); }
    if (wrap.isConnected) draw();
  }

  /* SEO results for the dates */
  function seoHtml() {
    const end = c.data.ov.periodEnd;
    if (R.from > end) {
      return `<div class="seo-card"><h3>SEO results</h3><p class="seo-note">Search Console's numbers only run to ${h.fmtDate(end)}, so these dates aren't in yet.</p></div>`;
    }
    const sTo = R.to > end ? end : R.to;
    const n = daysBetween(R.from, sTo) + 1;
    const cur = h.sumRange(c.data.days, R.from, sTo);
    const prev = h.sumRange(c.data.days, addDays(R.from, -n), addDays(R.from, -1));
    const has = prev.days >= n * 0.8;
    const pctB = (v) => (v == null ? "—" : Math.round(v * 100) + "%");
    const tile = (l, v, d, note) => `<div class="seo-kpi"><div class="l">${l}</div><div class="v">${v}</div>${has ? d : ""}${note ? `<div class="p">${note}</div>` : ""}</div>`;
    return `<div class="seo-card"><div class="seo-row" style="margin:0 0 8px"><h3 style="margin:0">SEO results</h3>
        <span class="seo-note">${h.fmtDate(R.from)} – ${h.fmtDate(sTo)}${sTo < R.to ? " (Search Console is about 3 days behind)" : ""}${has ? ` · vs the ${n} days before` : ""}</span></div>
      <div class="seo-kpis">
        ${tile("Clicks", h.fmtInt(cur.clicks), h.delta(cur.clicks, prev.clicks), "")}
        ${cur.nonBrand != null ? tile("Non-brand clicks", h.fmtInt(cur.nonBrand), h.delta(cur.nonBrand, prev.nonBrand), "treatment searches") : ""}
        ${tile("Impressions", h.fmtInt(cur.impressions), h.delta(cur.impressions, prev.impressions), "")}
        ${tile("Avg position", h.fmtPos(cur.position), h.delta(cur.position, prev.position, { invert: true, abs: true }), "lower is better")}
        ${tile("Organic key events", h.fmtInt(cur.conversions), h.delta(cur.conversions, prev.conversions), "GA4")}
        ${tile("Bounce rate", pctB(cur.bounce), cur.bounce != null && prev.bounce != null
          ? h.delta(cur.bounce * 100, prev.bounce * 100, { invert: true, abs: true, digits: 1 }) : "", "lower is better")}
      </div></div>`;
  }

  const madeBar = (m) => {
    const parts = [["helped", "Helped", "g"], ["flat", "No clear change", "n"], ["thin", "Not enough visits", "n"], ["worse", "Worse", "r"], ["measuring", "Still measuring", "b"]]
      .filter(([k]) => m[k]);
    const tot = parts.reduce((a, [k]) => a + m[k], 0);
    if (!tot) return "";
    return `<span class="seo-rp-bar">${parts.map(([k, l, cl]) => `<i class="${cl}" style="width:${(m[k] / tot) * 100}%" title="${l}: ${m[k]}"></i>`).join("")}</span>
      <span class="seo-note">${parts.map(([k, l]) => `${l} ${m[k]}`).join(" · ")}</span>`;
  };

  const tileOf = (l, v, note, tone = "") => `<div class="seo-rp-t${tone ? " is-" + tone : ""}"><span>${l}</span><strong>${v}</strong>${note ? `<small>${note}</small>` : ""}</div>`;

  /* The team as a whole */
  function teamHtml() {
    const t = R.team;
    const checked = t.confirmed + t.notFound;
    return `<div class="seo-card"><h3>The team</h3>
      <div class="seo-rp-tiles">
        ${tileOf("Time in SEO", dur(t.minutes), "active time, everyone together")}
        ${tileOf("Website saves", t.saves, "from the portal and WordPress")}
        ${tileOf("Days with a task list", R.listDays, R.listTasks ? `${plural(R.listTasks, "task")} on the lists` : "")}
        ${tileOf("Steps ticked", t.ticked, t.manual ? `+ ${t.manual} marked done (can't be checked)` : "")}
        ${tileOf("Confirmed on the website", t.confirmed, checked ? `${pct(t.confirmed, checked)}% of the ticks checked` : "",
          checked >= 5 ? (t.confirmed / checked >= 0.9 ? "good" : t.confirmed / checked < 0.7 ? "bad" : "") : "")}
        ${tileOf("Not found on the website", t.notFound, "", t.notFound >= 3 ? "bad" : "")}
        ${tileOf("Tasks finished", t.tasksDone, t.foundDone ? `${t.foundDone} steps were already done` : "")}
        ${tileOf("Changes logged", t.changes, "")}
        ${R.socialOk ? tileOf("Posts published", t.posted, "every channel") : ""}
      </div>
      ${t.changes ? `<div class="seo-rp-rec"><strong>What the changes made in these dates did</strong>${madeBar(t.made)}</div>` : ""}
    </div>`;
  }

  /* Notices, and WordPress logins to match to people */
  function accountsHtml() {
    const notes = [];
    if (!R.actOk) notes.push("Time in SEO couldn't be read: publish the Firestore rule for seo_activity.");
    if (!R.wpOk) notes.push("Website saves couldn't be read: publish the Firestore rule for seo_wp_edits.");
    else if (!R.wpCount) notes.push("No website saves in these dates yet. Saves made straight in WordPress are read each night, after the 6am SEO update.");
    const un = R.unmapped;
    if (!notes.length && !un.length) return "";
    const opts = R.staffNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    return `<div class="seo-card seo-rp-acc">${notes.map((t) => `<p class="seo-rp-warn">${esc(t)}</p>`).join("")}
      ${un.length ? `<h3>WordPress logins to match</h3>
        <p class="seo-note">These logins saved pages in WordPress, but the report couldn't tell who they are. Choose the person, or leave them out.</p>
        <div class="seo-table-wrap" style="max-height:none"><table class="seo-table seo-rp-sheet"><thead><tr><th>WordPress login</th><th>Saves</th><th>Who is it?</th></tr></thead>
        <tbody>${un.map((u) => `<tr><td><strong>${esc(u.name || u.login)}</strong> <span class="seo-note">${esc([u.login, u.email].filter(Boolean).join(" · "))}</span></td>
          <td>${u.n}</td><td><select class="seo-input seo-select" data-rp-wpmap="${esc(u.login)}"><option value="">Choose…</option>${opts}
            <option value="-">Not SEO work: leave out</option></select></td></tr>`).join("")}</tbody></table></div>
        <div class="seo-w-acts"><button class="seo-btn on" type="button" data-rp-wpsave>Save</button></div>` : ""}
    </div>`;
  }

  const shownPeople = () => R.people.filter((x) => !(ui.hideAdmins && /^admin$/i.test(x.role)));

  function glanceHtml(list) {
    if (!list.length) return `<div class="seo-card seo-empty">No SEO or Social activity in these dates.</div>`;
    return `<div class="seo-card"><h3>At a glance</h3>
      <div class="seo-table-wrap" style="max-height:none"><table class="seo-table seo-rp-glance">
        <thead><tr><th>Person</th><th>Days active</th><th>Time in SEO</th><th>Ticked</th><th>Confirmed</th><th>Not found</th>
          <th>Website saves</th><th>Pages</th><th>Changes</th><th>Posts</th><th>Your note</th></tr></thead>
        <tbody>${list.map((x) => {
          const checked = x.confirmed + x.notFound, rv = R.reviews.get(x.key);
          return `<tr data-rp-go="${esc(x.key)}">
            <td><strong>${esc(x.name)}</strong>${x.role ? ` <span class="seo-note">${esc(x.role)}</span>` : ""}</td>
            <td>${x.activeDays.size}${R.listDays ? ` <span class="seo-note">of ${R.listDays}</span>` : ""}</td>
            <td>${dur(x.minutes)}</td>
            <td>${x.ticked + x.manual}</td>
            <td>${x.confirmed}${checked ? ` <span class="seo-note">${pct(x.confirmed, checked)}%</span>` : ""}</td>
            <td>${x.notFound || "—"}</td><td>${savesOf(x) || "—"}</td><td>${x.pages.size || "—"}</td><td>${x.changes.length || "—"}</td>
            <td>${x.social.created || x.social.posted ? `${x.social.created} written · ${x.social.posted} posted` : "—"}</td>
            <td>${rv && REVIEW[rv.status] ? `<span class="seo-pr-pill is-${REVIEW[rv.status][1]}">${REVIEW[rv.status][0]}</span>` : rv ? "Note saved" : "—"}</td></tr>`;
        }).join("")}</tbody></table></div>
      <p class="seo-note" style="margin-top:6px">Click a person to go to their card.</p></div>`;
  }

  // One square a day: darker means more done. Faded: no task list that day.
  function stripHtml(x) {
    const cells = [];
    for (let d = R.from; d <= R.to; d = addDays(d, 1)) {
      const n = x.days.get(d) || 0;
      const lv = !n ? 0 : n < 3 ? 1 : n < 8 ? 2 : 3;
      const list = R.listSet.has(d);
      const r = x.time.get(d);
      const t = r && r.mins.size ? ` · ${dur(r.mins.size)} in SEO` : "";
      cells.push(`<i class="l${lv}${list ? "" : " is-off"}" title="${esc(fmtDay(d))}: ${n ? plural(n, "thing") + " done" : "nothing"}${t}${list ? "" : " · no task list"}"></i>`);
    }
    return `<div class="seo-rp-strip">${cells.join("")}</div>`;
  }

  /* Time and work: day by day, week by week or month by month */
  function sheetRows(x) {
    const g = ui.gran;
    const out = new Map();
    for (const [day, r] of x.time) {
      const k = g === "day" ? day : g === "week" ? weekStart(day) : day.slice(0, 7);
      let a = out.get(k);
      if (!a) { a = { k, days: new Set(), mins: 0, steps: 0, changes: 0, wp: 0, posts: 0, pages: new Set(), first: null, last: null }; out.set(k, a); }
      if (r.acts || r.mins.size) a.days.add(day);
      a.mins += r.mins.size;
      a.steps += r.steps; a.changes += r.changes; a.wp += r.wp; a.posts += r.posts;
      r.pages.forEach((p) => a.pages.add(p));
      if (r.first != null) a.first = a.first == null ? r.first : Math.min(a.first, r.first);
      if (r.last != null) a.last = a.last == null ? r.last : Math.max(a.last, r.last);
    }
    return [...out.values()].sort((p, q) => q.k.localeCompare(p.k));
  }
  function sheetHtml(x) {
    const g = ui.gran;
    const rows = sheetRows(x);
    if (!rows.length) return "";
    const label = (k) => (g === "day" ? fmtDay(k) : g === "week" ? `${fmtShort(k)} – ${fmtShort(addDays(k, 6))}` : monthName(k));
    return `<details class="seo-rp-det" open><summary>Time and work, ${g === "day" ? "day by day" : g === "week" ? "week by week" : "month by month"} <em>${rows.length}</em></summary>
      <div class="seo-table-wrap" style="max-height:none;margin-top:6px"><table class="seo-table seo-rp-sheet">
        <thead><tr><th>${g === "day" ? "Day" : g === "week" ? "Week" : "Month"}</th><th>${g === "day" ? "Start – finish" : "Days"}</th>
          <th title="Active time in the SEO section, plus the times they saved or ticked something">Time in SEO</th>
          <th>Steps ticked</th><th>Changes logged</th><th>Website saves</th><th>Posts</th><th>Pages</th></tr></thead>
        <tbody>${rows.map((a) => `<tr><td>${esc(label(a.k))}</td>
          <td>${g === "day" ? (a.first == null ? "—" : `${clock(a.first)} – ${clock(a.last)} <span class="seo-note">· ${dur(a.last - a.first)} span</span>`) : a.days.size}</td>
          <td>${dur(a.mins)}</td><td>${a.steps || "—"}</td><td>${a.changes || "—"}</td><td>${a.wp || "—"}</td><td>${a.posts || "—"}</td><td>${a.pages.size || "—"}</td></tr>`).join("")}
        </tbody></table></div></details>`;
  }

  /* The pages each person worked on */
  function pagesHtml(x) {
    const list = [...x.pages.values()].sort((a, b) => b.last.localeCompare(a.last)
      || (b.steps + b.changes + b.site + b.wp) - (a.steps + a.changes + a.site + a.wp));
    if (!list.length) return "";
    const name = (pg) => (pg.path && pg.path.startsWith("/") ? pg.title || titleOf(c.work, c.data, pg.path) : pg.title || "A template or draft");
    return `<details class="seo-rp-det"><summary>Pages worked on <em>${list.length}</em></summary><ul>${list.slice(0, 60).map((pg) => {
      const bits = [pg.steps && `${plural(pg.steps, "step")} ticked`, pg.changes && `${plural(pg.changes, "change")} logged`,
        pg.site && `${plural(pg.site, "save")} from the portal`, pg.wp && `${plural(pg.wp, "save")} in WordPress`].filter(Boolean);
      return `<li><strong>${esc(name(pg))}</strong>${pg.path ? ` <span class="seo-note">${esc(pg.path)}</span>` : ""}
        <div class="seo-note">${esc(bits.join(" · "))} · last ${esc(fmtDay(pg.last))}</div></li>`;
    }).join("")}</ul>${list.length > 60 ? `<p class="seo-note">and ${list.length - 60} more</p>` : ""}</details>`;
  }

  function socialHtml(x) {
    const s = x.social;
    const bits = [
      s.created && `${plural(s.created, "post")} written`, s.sent && `${s.sent} sent for approval`,
      s.approvedFirst && `${s.approvedFirst} approved first time`, s.approvedAfter && `${s.approvedAfter} approved after changes`,
      s.changes && `${s.changes} sent back for changes`, s.rejected && `${s.rejected} rejected`,
      s.posted && `${s.posted} posted by hand`, s.approvals && `approved ${plural(s.approvals, "post")}`,
      s.reviews && `sent back ${plural(s.reviews, "post")}`,
    ].filter(Boolean);
    return bits.length ? `<div class="seo-rp-rec"><strong>Social</strong><span class="seo-note">${esc(bits.join(" · "))}</span></div>` : "";
  }

  function detailsHtml(x) {
    const page = (p) => (p ? esc(titleOf(c.work, c.data, p)) : "");
    const sec = (title, n, inner) => (n ? `<details class="seo-rp-det"><summary>${title} <em>${n}</em></summary>${inner}</details>` : "");
    const saves = [...x.site, ...x.wp.filter((e) => e.kind !== "auto")].sort((a, b) => ms(b.at) - ms(a.at));
    return [
      sec("Website saves", saves.length, `<ul>${saves.slice(0, 50).map((e) => `<li><span class="seo-note">${esc(when(e.at))}</span> ${esc(e.title || "A page")}
        <span class="seo-note">· ${esc(e.source === "portal" ? (e.what || "Saved from the portal") : `Saved in WordPress${e.elementor ? " (Elementor)" : ""}`)}${
          e.status && e.status !== "publish" ? ` · ${esc(e.status === "draft" ? "a draft" : e.status)}` : ""}</span></li>`).join("")}</ul>${
        saves.length > 50 ? `<p class="seo-note">and ${saves.length - 50} more</p>` : ""}`),
      sec("Skipped", x.skips.length, `<ul>${x.skips.map((e) => `<li><span class="seo-note">${esc(fmtDay(e.day))}</span> ${esc(e.taskTitle || "A task")}${
        e.path ? ` <span class="seo-note">· ${page(e.path)}</span>` : ""}<div class="seo-note">Reason: ${esc(e.note || "none given")}</div></li>`).join("")}</ul>`),
      sec("Not found on the website", x.misses.length, `<ul>${x.misses.map((e) => `<li><span class="seo-note">${esc(fmtDay(e.day))}</span> ${esc(e.text || "A step")}${
        e.path ? ` <span class="seo-note">· ${page(e.path)}</span>` : ""}</li>`).join("")}</ul>`),
      sec("Changes logged", x.changes.length, `<ul>${x.changes.map((e) => `<li><span class="seo-note">${esc(fmtDay(e.date))}</span> ${esc(e.title || "A change")}${
        e.url ? ` <span class="seo-note">· ${page(e.url)}</span>` : ""} ${e.T ? trackChip(e.T, h) : `<span class="seo-vx">Not measured</span>`}</li>`).join("")}</ul>`),
      sec("AI tasks dismissed", x.dismissed.length, `<ul>${x.dismissed.map((e) => `<li>${esc(e.taskTitle || "A task")}<div class="seo-note">Reason: ${esc(e.note || "")}</div></li>`).join("")}</ul>`),
    ].join("");
  }

  function reviewHtml(x) {
    const month = R.to.slice(0, 7);
    if (!R.reviewsOk) return `<div class="seo-rp-review"><p class="seo-note">Notes need the new Firestore rule for seo_staff_reviews.</p></div>`;
    const rv = R.reviews.get(x.key) || null;
    const st = pend[x.key] ?? (rv ? rv.status : "");
    const hist = rv && Array.isArray(rv.log) ? rv.log.slice(0, -1).reverse() : [];
    return `<div class="seo-rp-review">
      <div class="seo-row" style="margin:0 0 6px"><strong>Your note for ${esc(monthName(month))}</strong><span class="seo-sp"></span>
        <span class="seo-note">${rv ? `Saved by ${esc(rv.byName || "")} · ${esc(when(rv.at))}` : "Only Admins can see this"}</span></div>
      <div class="seo-rp-st">${Object.entries(REVIEW).map(([k, [l, tone]]) =>
        `<button type="button" class="seo-rp-chip is-${tone}${st === k ? " is-on" : ""}" data-rp-st="${esc(x.key)}|${k}" aria-pressed="${st === k}">${l}</button>`).join("")}</div>
      <textarea class="seo-input seo-rp-note" data-rp-note="${esc(x.key)}" rows="3" maxlength="2000"
        placeholder="e.g. Good month: steady every day. Ask her to check the page is published before ticking.">${esc(rv ? rv.note || "" : "")}</textarea>
      <div class="seo-w-acts"><button class="seo-btn on" type="button" data-rp-save="${esc(x.key)}">Save note</button></div>
      ${hist.length ? `<details class="seo-rp-det"><summary>Earlier versions <em>${hist.length}</em></summary><ul>${hist.map((l) =>
        `<li><span class="seo-note">${esc(when(l.at))} · ${esc(l.by || "")}</span> ${REVIEW[l.status] ? `<b>${REVIEW[l.status][0]}</b> ` : ""}${esc(l.note || "")}</li>`).join("")}</ul></details>` : ""}
    </div>`;
  }

  function cardHtml(x) {
    const f = flagsOf(x, R);
    const checked = x.confirmed + x.notFound;
    const rate = pct(x.confirmed, checked);
    const rv = R.reviews.get(x.key);
    const rec = x.record;
    const recN = VERDICTS.reduce((a, k) => a + rec[k], 0) + rec.measuring;
    const timeDays = [...x.time.values()].filter((r) => r.mins.size).length;
    const wpSaves = x.wp.filter((e) => e.kind !== "auto").length;
    return `<article class="seo-card seo-rp-card" id="rp-${esc(x.key)}">
      <div class="seo-rp-ch"><div><h3>${esc(x.name)}</h3>
        <span class="seo-note">${x.role ? esc(x.role) + " · " : ""}active on ${plural(x.activeDays.size, "day")}${R.listDays ? ` (${R.listDays} days had a task list)` : ""}${
          x.minutes ? ` · ${dur(x.minutes)} in SEO` : ""}</span></div>
        <span class="seo-sp"></span>${rv && REVIEW[rv.status] ? `<span class="seo-pr-pill is-${REVIEW[rv.status][1]}">${REVIEW[rv.status][0]}</span>` : ""}</div>
      ${stripHtml(x)}
      <div class="seo-rp-tiles">
        ${tileOf("Time in SEO", dur(x.minutes), timeDays ? `about ${dur(Math.round(x.minutes / timeDays))} a day · SEO section ${dur(x.seoMin)}${
          x.wpMin ? ` · WordPress about ${dur(x.wpMin)}` : ""}` : "")}
        ${tileOf("Website saves", savesOf(x), savesOf(x) ? `${x.site.length} from the portal · ${wpSaves} in WordPress` : "")}
        ${tileOf("Pages worked on", x.pages.size, "")}
        ${tileOf("Steps ticked", x.ticked, x.manual ? `+ ${x.manual} marked done (can't be checked)` : "")}
        ${tileOf("Confirmed on the website", x.confirmed, rate == null ? "none checked yet" : `${rate}% of their ticks checked`,
          checked >= 5 ? (rate >= 90 ? "good" : rate < 70 ? "bad" : "") : "")}
        ${tileOf("Not found", x.notFound, x.notFound ? "ticked, but not on the website" : "", x.notFound >= 3 ? "bad" : "")}
        ${tileOf("Checking tonight", x.waiting, "ticked now")}
        ${tileOf("Skipped", x.skips.length, x.unticked ? `undid ${plural(x.unticked, "tick")}` : "", x.skips.length >= 3 ? "warn" : "")}
        ${tileOf("Changes logged", x.changes.length, x.comments ? plural(x.comments, "comment") : "")}
      </div>
      ${f.bad.length || f.good.length ? `<ul class="seo-rp-flags">${f.bad.map((t) => `<li class="is-bad">${esc(t)}</li>`).join("")}${
        f.good.map((t) => `<li class="is-good">${esc(t)}</li>`).join("")}</ul>` : ""}
      <div data-rp-aiper="${esc(x.key)}">${aiPersonHtml(x)}</div>
      ${sheetHtml(x)}
      ${pagesHtml(x)}
      ${x.changes.length ? `<div class="seo-rp-rec"><strong>Changes in these dates</strong>${madeBar(x.made)}</div>` : ""}
      ${recN ? `<div class="seo-rp-rec"><strong>Did their changes help?</strong><span class="seo-note">last 6 months, judged 28 days after each change</span>${madeBar(rec)}</div>` : ""}
      ${socialHtml(x)}
      ${detailsHtml(x)}
      <div data-rp-rev="${esc(x.key)}">${reviewHtml(x)}</div>
    </article>`;
  }

  /* --- AI summary --- */
  const aiList = (a) => (Array.isArray(a) && a.length ? `<ul>${a.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "");
  const aiBox = (cls, label, a) => { const l = aiList(a); return l ? `<div class="${cls}"><b>${label}</b>${l}</div>` : ""; };
  const prodHtml = (pr) => {
    if (!pr || !pr.rating) return "";
    const [l, cl] = PROD[pr.rating] || PROD.unclear;
    return `<div class="seo-rp-prod is-${cl}"><div class="seo-rp-prodh"><span>Productivity</span><b>${esc(l)}</b></div>
      ${pr.summary ? `<p>${esc(pr.summary)}</p>` : ""}${aiList(pr.evidence)}</div>`;
  };

  function aiCardHtml() {
    const list = shownPeople();
    if (!list.length) return "";
    const T = AI && AI.team, busy = aiRun.busy;
    const saved = AI && AI.people ? list.filter((x) => AI.people[x.key] && !AI.people[x.key].err) : [];
    if (ui.aiWho && ui.aiWho !== "team" && !list.some((x) => x.key === ui.aiWho)) ui.aiWho = "";
    const who = ui.aiWho || "";
    const mine = who && who !== "team" && AI && AI.people && AI.people[who] && !AI.people[who].err;
    const label = who === "team" ? (T ? "↻ Write the team summary again" : "✨ Write the team summary")
      : who ? (mine ? "↻ Write their summary again" : "✨ Write their summary")
      : (T || saved.length ? "↻ Write it all again" : "✨ Write the summary");
    const pick = `<select class="seo-input seo-select seo-rp-aiwho" data-rp-aiwho aria-label="Who the summary is for"${busy ? " disabled" : ""}>
        <option value=""${!who ? " selected" : ""}>Everyone: the team and each person</option>
        <option value="team"${who === "team" ? " selected" : ""}>The team only</option>
        <optgroup label="One person">${list.map((x) =>
          `<option value="${esc(x.key)}"${who === x.key ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</optgroup>
      </select>`;
    const head = `<div class="seo-row seo-rp-aibar"><h3 style="margin:0">AI summary</h3>
      ${AI && AI.at ? `<span class="seo-note">${esc(AI.byName || "")} · ${esc(when(AI.at))}</span>` : ""}
      <span class="seo-sp"></span>${pick}
      <button class="seo-btn on" type="button" data-rp-ai${busy ? " disabled" : ""}>${label}</button></div>`;
    const prog = busy ? `<div class="seo-rp-aiprog"><span class="seo-rp-spin" aria-hidden="true"></span>Writing… ${aiRun.done} of ${aiRun.total} done (about 10–20 seconds each)</div>` : "";
    const err = aiRun.err ? `<p class="seo-rp-aierr">⚠ ${esc(aiRun.err)}</p>` : "";
    const stale = AI && AI.basis && AI.basis !== basisOf(R, list) ? `<p class="seo-rp-aistale">The numbers have changed since this was written.</p>` : "";
    const done = saved.length ? `<p class="seo-note" style="margin:0 0 6px">Written for ${saved.map((x) =>
      `<button type="button" class="seo-w-link" data-rp-go="${esc(x.key)}">${esc(x.name)}</button>`).join(", ")}. Their summaries are on their cards below.</p>` : "";
    if (!T) {
      return `<div class="seo-card seo-rp-ai">${head}${stale}
        ${saved.length ? done : `<p class="seo-note" style="margin:6px 0 0">Choose who it's for, then press the button. Claude reads the numbers in this report
          (not the raw logs) and writes what went well, what to look at, and what to raise in a one-to-one.
          ${esc(fmtDay(R.from))}${R.to !== R.from ? " – " + esc(fmtDay(R.to)) : ""}. Only Admins see it.</p>`}
        ${prog}${err}</div>`;
    }
    return `<div class="seo-card seo-rp-ai">${head}${stale}
      ${T.headline ? `<p class="seo-rp-aihead">${esc(T.headline)}</p>` : ""}
      ${T.summary ? `<p class="seo-rp-aip">${esc(T.summary)}</p>` : ""}
      ${prodHtml(T.productivity)}
      <div class="seo-rp-aigrid">${aiBox("is-good", "Working well", T.working)}${aiBox("is-watch", "To look at", T.watch)}${aiBox("is-tip", "Try this", T.suggestions)}</div>
      ${done}${prog}${err}
      <p class="seo-note" style="margin:8px 0 0">Written by AI from the numbers below. Check it against the cards before you act on it.</p></div>`;
  }

  function aiPersonHtml(x) {
    const P = AI && AI.people ? AI.people[x.key] : null, busy = aiRun.busy;
    const writing = busy && (aiRun.one === x.key || (!aiRun.one && !P));
    const again = (l) => `<button class="seo-btn" type="button" data-rp-aione="${esc(x.key)}"${busy ? " disabled" : ""}>${writing ? "Writing…" : l}</button>`;
    if (!P) return `<div class="seo-rp-aiper is-empty"><span class="seo-note">${writing ? "Writing their summary…" : "No AI summary for this person yet."}</span><span class="seo-sp"></span>${again("✨ Write it")}</div>`;
    if (P.err) return `<div class="seo-rp-aiper is-empty"><span class="seo-rp-aierr" style="margin:0">⚠ ${esc(P.err)}</span><span class="seo-sp"></span>${again("Try again")}</div>`;
    return `<div class="seo-rp-aiper">
      <div class="seo-rp-aiph"><span class="seo-rp-aitag">✨ AI summary</span><b>${esc(P.headline || "")}</b></div>
      ${P.summary ? `<p class="seo-rp-aip">${esc(P.summary)}</p>` : ""}
      ${P.trend ? `<p class="seo-note" style="margin:0 0 6px">${esc(P.trend)}</p>` : ""}
      ${prodHtml(P.productivity)}
      <div class="seo-rp-aigrid">${aiBox("is-good", "Went well", P.strengths)}${aiBox("is-watch", "To look at", P.watch)}${aiBox("is-tip", "To raise in a one-to-one", P.talk)}</div>
      <div class="seo-w-acts"><button class="seo-btn" type="button" data-rp-aiuse="${esc(x.key)}">Use as my note</button>${again("↻ Write again")}</div></div>`;
  }

  // Redraws only the summary parts, so notes being typed aren't lost
  function paintAi() {
    if (!wrap.isConnected || !R) return;
    const box = wrap.querySelector("[data-rp-aibox]");
    if (box) box.innerHTML = aiCardHtml();
    wrap.querySelectorAll("[data-rp-aiper]").forEach((el) => {
      const x = R.people.find((p) => p.key === el.dataset.rpAiper);
      if (x) el.innerHTML = aiPersonHtml(x);
    });
  }

  // mode: "" everyone (the team and each person) · "team" the team only · a person's key: just them.
  // Only "everyone" replaces what's saved; the others keep the rest.
  async function writeAi(mode = "") {
    if (aiRun.busy || !R) return;
    const R0 = R, list = shownPeople();
    const all = !mode, teamOnly = mode === "team";
    const targets = all ? list : teamOnly ? [] : list.filter((x) => x.key === mode);
    if (!all && !teamOnly && !targets.length) return;
    const withTeam = all || teamOnly;
    Object.assign(aiRun, { busy: true, done: 0, total: targets.length + (withTeam ? 1 : 0), err: "", one: all ? "" : mode });
    paintAi();
    try {
      // The period before, the same length, so each summary can say what changed
      const n = daysBetween(R0.from, R0.to) + 1, pf = addDays(R0.from, -n), pt = addDays(R0.from, -1);
      if (prKey !== `${pf}|${pt}`) {
        PR = await build(c, pf, pt).catch((e) => { console.warn("Reports: the period before not built", e); return null; });
        prKey = `${pf}|${pt}`;
      }
      if (R !== R0) return;
      const F = new Map(list.map((x) => [x.key, factsOf(c, R0, x, PR)]));
      const next = all || !AI ? { team: null, people: {} } : { ...AI, people: { ...(AI.people || {}) } };
      AI = next;
      const jobs = [];
      if (withTeam) {
        jobs.push(async () => {
          try { next.team = await aiApi("team", teamFacts(c, R0, PR, list.map((x) => slimFacts(F.get(x.key))))); }
          catch (e) { aiRun.err = "The team summary wasn't written: " + e.message; }
        });
      }
      targets.forEach((x) => jobs.push(async () => {
        try {
          next.people[x.key] = await aiApi("person", { dates: `${R0.from} to ${R0.to}`, days: n, daysWithTaskList: R0.listDays, person: F.get(x.key) });
        } catch (e) { next.people[x.key] = { err: e.message }; }
      }));
      await pool(jobs, 3, () => { aiRun.done++; if (R === R0) paintAi(); });
      const people = Object.fromEntries(Object.entries(next.people).filter(([, p]) => p && !p.err));
      if (!next.team && !Object.keys(people).length) return;   // nothing worth saving
      const me = String(c.staff?.name || auth.currentUser?.displayName || "Admin").slice(0, 120);
      if (all || !next.basis) next.basis = basisOf(R0, list);
      Object.assign(next, { at: new Date().toISOString(), byName: me });
      await setDoc(doc(db, AI_COL, aiId(R0.from, R0.to)), {
        from: R0.from, to: R0.to, at: serverTimestamp(), byName: me, byUid: auth.currentUser?.uid || "",
        json: JSON.stringify({ ...next, people }),
      });
      toast(teamOnly ? "Team summary saved" : !all ? "Summary saved" : "Summaries saved");
      if (!all && !teamOnly) document.getElementById("rp-" + mode)?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      aiRun.err = /permission/i.test(e?.message || "") ? "Written, but not saved: publish the Firestore rule for seo_team_ai." : e?.message || String(e);
    } finally {
      aiRun.busy = false; aiRun.one = "";
      if (R === R0) paintAi();
    }
  }

  function draw() {
    const list = shownPeople();
    const anyAdmin = R.people.some((x) => /^admin$/i.test(x.role));
    wrap.innerHTML = `
      <div class="seo-row seo-rp-head"><h2>Reports</h2><span class="seo-note">Admins only</span><span class="seo-sp"></span>
        ${PERIODS.map(([k, l]) => `<button class="seo-btn${ui.period === k ? " on" : ""}" type="button" data-rp-period="${k}">${l}</button>`).join("")}
        <button class="seo-btn" type="button" data-rp-reload>Refresh</button></div>
      <p class="seo-note" style="margin:-4px 0 12px">${esc(fmtDay(R.from))}${R.to !== R.from ? ` – ${esc(fmtDay(R.to))}` : ""} · ${plural(daysBetween(R.from, R.to) + 1, "day")}
        ${R.socialOk ? "" : " · Social couldn't be read, so it's left out"}</p>
      ${seoHtml()}
      ${teamHtml()}
      <div data-rp-aibox>${aiCardHtml()}</div>
      ${accountsHtml()}
      ${anyAdmin ? `<label class="seo-check" style="margin:0 0 10px"><input type="checkbox" data-rp-hideadm${ui.hideAdmins ? " checked" : ""}> Hide Admins</label>` : ""}
      ${glanceHtml(list)}
      ${list.length ? `<div class="seo-row seo-rp-gran"><strong>Time and work on each card:</strong>
        <span class="seo-seg">${GRANS.map(([k, l]) => `<button type="button" class="${ui.gran === k ? "on" : ""}" data-rp-gran="${k}">${l}</button>`).join("")}</span></div>` : ""}
      ${list.map(cardHtml).join("")}
      <div class="seo-card seo-rp-how"><h3>How it's worked out</h3><ul>
        <li><strong>Time in SEO</strong>: each minute the person had the SEO section showing and had used it in the last 3 minutes
          (tapping, typing, scrolling or moving the mouse), about 5 minutes for each tick, change or save, and WordPress editing:
          about 5 minutes for each save made straight in WordPress, plus the time between two saves up to 20 minutes apart.
          Long WordPress sessions with one save at the end, and work in other places (Google Docs, Canva, Meta), aren't fully counted,
          so use it as a guide, not a timesheet. Days before 5 Dec 2026 were counted in 5-minute blocks and read a little high.</li>
        <li><strong>Start – finish</strong>: the first and last block of work that day. The span includes breaks.</li>
        <li><strong>Website saves</strong>: pages and posts saved from the portal (the Website tab, + New WebContent, Site health fixes, Advisor changes), and
          pages saved straight in WordPress or Elementor with the person's own login. WordPress saves are read each night. Autosaves count towards time only.</li>
        <li><strong>Confirmed</strong>: the nightly website check found the change on the page. It's credited to whoever ticked the step.
          Steps the check found already done, with nobody ticking them, aren't credited to anyone.</li>
        <li><strong>Not found</strong>: ticked, but not on the website two nights running. Usually the change wasn't published, or was made on the wrong page.</li>
        <li><strong>Did their changes help?</strong>: from Results, 28 days after each change, allowing for the season. Some changes take longer than that to show.</li>
        <li><strong>Days active</strong>: days with time in SEO, or at least one tick, skip, comment, change, website save or Social action.</li>
        <li>Use these numbers to start a conversation, not as a score. A month with few ticks can still be a good month if the work was big.</li>
      </ul></div>`;
  }

  wrap.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-rp-period],[data-rp-reload],[data-rp-go],[data-rp-st],[data-rp-save],[data-rp-gran],[data-rp-wpsave],[data-rp-ai],[data-rp-aione],[data-rp-aiuse]");
    if (!b || !wrap.contains(b)) return;
    const d = b.dataset;
    if ((d.rpPeriod || d.rpReload !== undefined) && aiRun.busy) { toast("Wait for the summary to finish first.", true); return; }
    if (d.rpAi !== undefined) {
      const who = ui.aiWho || "";
      const has = !who ? !!(AI && (AI.team || Object.keys(AI.people || {}).length))
        : who === "team" ? !!(AI && AI.team) : !!(AI && AI.people && AI.people[who] && !AI.people[who].err);
      if (has && !confirm(!who ? "Write everything again? It replaces every summary saved for these dates."
        : "Write it again? It replaces the one saved for these dates.")) return;
      writeAi(who);
      return;
    }
    if (d.rpAione) { writeAi(d.rpAione); return; }
    if (d.rpAiuse) {
      const P = AI?.people?.[d.rpAiuse];
      const ta = wrap.querySelector(`[data-rp-note="${window.CSS.escape(d.rpAiuse)}"]`);
      if (!P || P.err || !ta) return;
      if (ta.value.trim() && !confirm("Replace what's in the note box with the AI summary? Nothing is saved until you press Save note.")) return;
      ta.value = noteText(P).slice(0, 2000);
      ta.scrollIntoView({ behavior: "smooth", block: "center" });
      ta.focus({ preventScroll: true });
      toast("Copied into the note. Check it, then press Save note.");
      return;
    }
    if (d.rpPeriod) { ui.period = d.rpPeriod; go(); return; }
    if (d.rpReload !== undefined) { go(); return; }
    if (d.rpGran) { ui.gran = d.rpGran; draw(); return; }
    if (d.rpGo) { document.getElementById("rp-" + d.rpGo)?.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    if (d.rpWpsave !== undefined) {
      const map = { ...((c.work.settings && c.work.settings.wpPeople) || {}) };
      let n = 0;
      wrap.querySelectorAll("[data-rp-wpmap]").forEach((s) => { if (s.value) { map[s.dataset.rpWpmap] = s.value; n++; } });
      if (!n) { toast("Choose who each login is first.", true); return; }
      b.disabled = true;
      try {
        await updateDoc(doc(db, "seo_settings", "main"), { wpPeople: map });
        c.work.settings = { ...(c.work.settings || {}), wpPeople: map };
        toast("Saved");
        go();
      } catch (err) {
        b.disabled = false;
        toast(/permission/i.test(err?.message || "") ? "Not saved: you need SEO settings access." : err?.message || String(err), true);
      }
      return;
    }
    if (d.rpSt) {
      const [key, st] = d.rpSt.split("|");
      const cur = pend[key] ?? (R.reviews.get(key)?.status || "");
      pend[key] = cur === st ? "" : st;
      b.closest(".seo-rp-st").querySelectorAll("[data-rp-st]").forEach((x) => {
        const on = x.dataset.rpSt === `${key}|${pend[key]}`;
        x.classList.toggle("is-on", on);
        x.setAttribute("aria-pressed", String(on));
      });
      return;
    }
    if (d.rpSave) {
      const x = R.people.find((p) => p.key === d.rpSave);
      if (!x) return;
      const box = wrap.querySelector(`[data-rp-rev="${window.CSS.escape(x.key)}"]`);   // window.: this file's CSS is the styles string
      const note = (box?.querySelector("[data-rp-note]")?.value || "").trim().slice(0, 2000);
      const prev = R.reviews.get(x.key) || null;
      const status = pend[x.key] ?? (prev ? prev.status : "");
      if (!status && !note) { toast("Choose how they're going, or write a note.", true); return; }
      const month = R.to.slice(0, 7);
      const me = String(c.staff?.name || auth.currentUser?.displayName || "Admin").slice(0, 120);
      const data = {
        month, personKey: x.key, personName: x.name.slice(0, 120), status, note,
        byName: me, byUid: auth.currentUser?.uid || "", at: serverTimestamp(),
        log: [...(prev && Array.isArray(prev.log) ? prev.log : []), { at: new Date().toISOString(), by: me, status, note: note.slice(0, 300) }].slice(-30),
      };
      b.disabled = true;
      try {
        await setDoc(doc(db, "seo_staff_reviews", `${month}__${x.key}`), data);
        R.reviews.set(x.key, { ...data, at: new Date() });
        delete pend[x.key];
        if (box) box.innerHTML = reviewHtml(x);
        toast("Note saved");
      } catch (err) {
        b.disabled = false;
        toast(/permission/i.test(err?.message || "") ? "Not saved: publish the Firestore rule for seo_staff_reviews." : err?.message || String(err), true);
      }
    }
  });
  wrap.addEventListener("change", (e) => {
    if (e.target.matches("[data-rp-hideadm]")) { ui.hideAdmins = e.target.checked; draw(); }
    else if (e.target.matches("[data-rp-aiwho]")) { ui.aiWho = e.target.value; paintAi(); }
  });

  await go();
}

function toast(msg, bad) {
  const t = document.createElement("div");
  t.className = "seo-w-toast" + (bad ? " is-bad" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), bad ? 6000 : 2500);
}

/* ---------- styles ---------- */

const CSS = `
.seo-rp-head{gap:6px;margin-bottom:8px}
.seo-rp-head h2{margin:0;font-size:18px}
.seo-rp-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin:10px 0}
.seo-rp-t{padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:#f8fafc}
.seo-rp-t span{display:block;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-rp-t strong{display:block;font-size:22px;margin:2px 0}
.seo-rp-t small{display:block;font-size:11.5px;color:var(--text-muted,#6b7280);line-height:1.35}
.seo-rp-t.is-good strong{color:#15803d}.seo-rp-t.is-bad strong{color:#b91c1c}.seo-rp-t.is-warn strong{color:#b45309}
.seo-rp-rec{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:8px 0;font-size:13px}
.seo-rp-bar{display:inline-flex;width:180px;height:8px;border-radius:4px;overflow:hidden;background:#e5e7eb}
.seo-rp-bar i{display:block;height:100%}
.seo-rp-bar .g{background:#16a34a}.seo-rp-bar .n{background:#94a3b8}.seo-rp-bar .r{background:#dc2626}.seo-rp-bar .b{background:#93c5fd}
.seo-rp-glance tbody tr{cursor:pointer}
.seo-rp-glance td:first-child{white-space:normal}
.seo-rp-sheet tbody tr{cursor:default}
.seo-rp-sheet th,.seo-rp-sheet td{text-align:left}
.seo-rp-gran{gap:8px;margin:4px 0 10px;font-size:13px}
.seo-rp-acc .seo-rp-warn{margin:0 0 6px;font-size:13px;color:#92400e}
.seo-rp-acc h3{margin-top:4px}
.seo-rp-card h3{margin:0;font-size:16px}
.seo-rp-ch{display:flex;align-items:flex-start;gap:8px}
.seo-rp-strip{display:flex;flex-wrap:wrap;gap:2px;margin:10px 0 2px}
.seo-rp-strip i{width:11px;height:11px;border-radius:2px;background:#e5e7eb}
.seo-rp-strip i.l1{background:#bbf7d0}.seo-rp-strip i.l2{background:#4ade80}.seo-rp-strip i.l3{background:#15803d}
.seo-rp-strip i.is-off{opacity:.45}
.seo-rp-flags{list-style:none;margin:6px 0;padding:0;font-size:13px}
.seo-rp-flags li{position:relative;padding:4px 0 4px 22px;line-height:1.4}
.seo-rp-flags li::before{position:absolute;left:3px;top:4px;font-weight:700}
.seo-rp-flags li.is-bad::before{content:"!";color:#b45309}
.seo-rp-flags li.is-good::before{content:"✓";color:#16a34a}
.seo-rp-det{margin:6px 0;font-size:13px}
.seo-rp-det summary{cursor:pointer;font-weight:600}
.seo-rp-det summary em{font-style:normal;font-weight:400;color:var(--text-muted,#6b7280);margin-left:4px}
.seo-rp-det ul{margin:6px 0 0;padding-left:18px;line-height:1.5}
.seo-rp-det li{margin-bottom:4px}
.seo-rp-review{margin-top:12px;padding:12px;border:1px solid #c7d2fe;border-radius:10px;background:#f8faff}
.seo-rp-st{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.seo-rp-chip{border:1px solid var(--border,#e5e7eb);background:var(--card,#fff);border-radius:999px;padding:4px 12px;font:inherit;font-size:12.5px;cursor:pointer}
.seo-rp-chip.is-green.is-on{background:#ecfdf5;border-color:#16a34a;color:#047857;font-weight:600}
.seo-rp-chip.is-amber.is-on{background:#fffbeb;border-color:#d97706;color:#b45309;font-weight:600}
.seo-rp-chip.is-red.is-on{background:#fef2f2;border-color:#dc2626;color:#b91c1c;font-weight:600}
.seo-rp-note{display:block;width:100%;min-width:0;box-sizing:border-box;resize:vertical}
.seo-rp-how ul{margin:0;padding-left:18px;font-size:13px;line-height:1.55}
.seo-rp-ai{border-color:#c7d2fe;background:linear-gradient(180deg,#f8faff,#fff)}
.seo-rp-aihead{margin:4px 0 6px;font-size:15px;font-weight:600;line-height:1.45}
.seo-rp-aip{margin:0 0 8px;font-size:13.5px;line-height:1.55}
.seo-rp-aigrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px;margin:6px 0}
.seo-rp-aigrid:empty{display:none}
.seo-rp-aigrid > div{padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:#fff;font-size:13px}
.seo-rp-aigrid b{display:block;margin-bottom:4px;font-size:12px}
.seo-rp-aigrid .is-good b{color:#15803d}.seo-rp-aigrid .is-watch b{color:#b45309}.seo-rp-aigrid .is-tip b{color:#4338ca}
.seo-rp-aigrid ul{margin:0;padding-left:18px;line-height:1.5}
.seo-rp-aiper{margin:10px 0;padding:12px;border:1px solid #c7d2fe;border-radius:10px;background:#f8faff}
.seo-rp-aiper.is-empty{display:flex;align-items:center;gap:8px;padding:8px 12px}
.seo-rp-aiph{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:4px;font-size:14px}
.seo-rp-aitag{padding:1px 8px;border-radius:999px;background:#e0e7ff;color:#3730a3;font-size:11px;font-weight:700}
.seo-rp-aistale{margin:0 0 6px;padding:6px 10px;border-radius:8px;background:#fffbeb;color:#92400e;font-size:12.5px}
.seo-rp-aierr{margin:8px 0 0;color:#b91c1c;font-size:13px}
.seo-rp-aibar{flex-wrap:wrap;gap:8px;margin:0 0 6px}
.seo-rp-aiwho{max-width:280px;min-width:0}
.seo-rp-prod{margin:6px 0 8px;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-left-width:4px;border-radius:10px;background:#fff;font-size:13px}
.seo-rp-prod p{margin:4px 0;line-height:1.5}
.seo-rp-prod ul{margin:4px 0 0;padding-left:18px;line-height:1.5;color:var(--text-muted,#4b5563)}
.seo-rp-prodh{display:flex;align-items:center;gap:8px}
.seo-rp-prodh span{font-size:12px;font-weight:600;color:var(--text-muted,#6b7280)}
.seo-rp-prodh b{padding:1px 10px;border-radius:999px;font-size:12px}
.seo-rp-prod.is-good{border-left-color:#16a34a}.seo-rp-prod.is-good b{background:#dcfce7;color:#166534}
.seo-rp-prod.is-ok{border-left-color:#0ea5e9}.seo-rp-prod.is-ok b{background:#e0f2fe;color:#075985}
.seo-rp-prod.is-low{border-left-color:#d97706}.seo-rp-prod.is-low b{background:#fef3c7;color:#92400e}
.seo-rp-prod.is-na{border-left-color:#94a3b8}.seo-rp-prod.is-na b{background:#f1f5f9;color:#475569}
@media (max-width:640px){.seo-rp-aiwho{max-width:none;flex:1 1 100%}.seo-rp-aibar .seo-btn{flex:1 1 auto}}
.seo-rp-aiprog{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:13px;color:#4338ca}
.seo-rp-spin{display:inline-block;width:12px;height:12px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:seoRpSpin .8s linear infinite}
@keyframes seoRpSpin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.seo-rp-spin{animation:none}}
`;

function injectCss() {
  if (document.getElementById("seo-team-css-3")) return;
  document.getElementById("seo-team-css")?.remove();
  document.getElementById("seo-team-css-2")?.remove();
  const s = document.createElement("style");
  s.id = "seo-team-css-3";
  s.textContent = CSS;
  document.head.appendChild(s);
}
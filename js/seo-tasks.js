// seo-tasks.js — SEO → Tasks: a short daily list for the SEO team, made from the priority pages' action plans.
// Firestore:
//   seo_tasks/{t_…}            one job on one priority page, with steps { s_…: { text, detail, effort, check, status, by, byName, at, … } }
//                              step status: todo → ticked (checked on the website tonight) → confirmed (permanent).
//                              'done' is for steps that can't be checked (marked by a person).
//   seo_task_days/{yyyy-mm-dd} that day's list { day, ids, perDay, builtBy, builtByName, builtAt }
//   seo_task_log/{auto}        every tick, untick, skip, check and plan. Never changed or deleted.
// Seo6.gs checks the website each night and confirms steps.

import { db, auth } from "./firebase-config.js";
import {
  doc, getDoc, getDocs, collection, query, where, orderBy, limit, writeBatch, runTransaction, serverTimestamp, arrayUnion,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { npath, pageStory, priorityOf, prioritySettings, titleOf, complianceWords, renderOppsInto, taskConfig, pageOf, makeSortable,
  clusterOfMain, linkState, redirectState, ownerOf }   from "./seo-work.js";
import { contentIssues, contentClick, altBody, issueFixHtml, altIssueId, fixApi, fixErr, askConfirm, injectCss as fxCss }
  from "./seo-content.js";
import { loadGbpProfile } from "./seo-gbp.js";
import { listStaffDetails } from "./staff-details.js";
import { mountSeoEodReview } from "./seo-eod-review.js";
import { checkPageNow } from "./seo-health.js";

const GROUPS = {
  basics:  { order: 0, factor: 1,   title: () => "Fix what's holding it back" },
  match:   { order: 1, factor: 0.6, title: (m) => (m ? `Make it match “${m}”` : "Tidy the title and description") },
  connect: { order: 2, factor: 0.3, title: (m, r) => `Link it with ${r}` },
  content: { order: 3, factor: 0.4, title: () => "Add what people search for" },
  speed:   { order: 4, factor: 0.1, title: () => "Speed and images" },
  engage:  { order: 2.5, factor: 0.25, title: () => "Keep Google visitors on the page" },
  off:     { order: 5, factor: 0.1, title: () => "Promote it off the site" },
  ai:      { order: 1.5, factor: 1, title: () => "" },   // made by Seo7.gs (Claude), after "match", before "connect"
  cluster: { order: 1.8, factor: 0.4, title: (m, r, cl) => `Tidy the ${cl?.name || "page"} cluster` },
  quality: { order: 0.5, factor: 0.2, title: () => "Fix spelling, grammar and wording" },
  advisor: { order: 0.2, factor: 0, title: () => "" },     // from the Advisor (website steps)
  marketing: { order: 0.3, factor: 0, title: () => "" },   // from the Advisor (marketing steps, ticked by hand)
  ads: { order: 0.25, factor: 0, title: () => "" },        // from the Ads tab (Add to Tasks)
};
const CHECK = {
  title: "Page title", titleMax: "Page title", titleNot: "Other page's title", h1: "Main heading", desc: "Description",
  heading: "Headings", headingAny: "Headings", text: "Page text", words: "Word count", link: "Links", absent: "Page text",
  alt: "Images", speed: "Speed", index: "In Google", manual: "Not checked", redirect: "Redirect", faqSchema: "FAQ schema", health: "Site health",
};
const STOPW = new Set(["in", "for", "the", "a", "an", "of", "and", "to", "on", "with", "near", "me", "my", "is", "are", "what", "how", "best"]);
// Fix it (SEO → Website): steps that change a title or description, and what to write
const FIXK = { title: "title", titleMax: "title", titleNot: "title", desc: "desc" };
const QUESTION = /\b(how|what|why|when|does|do|can|is|are|should|which|vs|or|safe|hurt|last|long)\b/;
const PRICE = /\b(cost|costs|price|prices|pricing|how much|cheap|fee|fees)\b/;
const SMALLW = new Set(["in", "for", "and", "of", "the", "to", "with", "on", "a", "or", "vs"]);

/* ---------- helpers ---------- */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const uid = () => auth.currentUser?.uid || "";
const myName = (c) => c.staff?.name || c.staff?.displayName || auth.currentUser?.displayName || "";
const roleOf = (c) => String(c.staff?.role || c.staff?.staffRole || (c.isAdmin ? "Admin" : ""));
const canDo = (c) => !!c.isAdmin || /^seo$/i.test(roleOf(c)) || (typeof c.can === "function" && c.can("seo.work"));
const todayPerth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fmtDay = (iso) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) : "");
const tsDate = (t) => (t?.toDate ? t.toDate() : t ? new Date(t) : null);
const when = (t) => {
  const d = tsDate(t);
  return d && !isNaN(d) ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
};
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const errMsg = (e) => (/permission/i.test(e?.message || "") ? "You don't have permission to do that." : e?.message || String(e));
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
const tid = (path, group) => "t_" + hash(npath(path) + "|" + group) + hash(group + "#" + npath(path));
const sid = (taskId, key) => "s_" + hash(taskId + "|" + key) + hash(key + "#");
const words = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((t) => t.length > 1 && !STOPW.has(t));
const hasWords = (text, phrase) => {
  const t = String(text || "").toLowerCase();
  const ws = words(phrase);
  return ws.length > 0 && ws.every((x) => t.includes(x.replace(/s$/, "")));
};
const titleCase = (s) => String(s).replace(/[a-z0-9']+/gi, (m, i) =>
  (i && SMALLW.has(m.toLowerCase()) ? m.toLowerCase() : m.charAt(0).toUpperCase() + m.slice(1)));

function toast(msg, bad) {
  const t = document.createElement("div");
  t.className = "seo-w-toast" + (bad ? " is-bad" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), bad ? 6000 : 2500);
}
function copyText(txt) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(txt).then(() => true).catch(() => fallback());
  return Promise.resolve(fallback());
  function fallback() {
    const ta = document.createElement("textarea");
    ta.value = txt; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/* ---------- making tasks from a priority page's action plan ---------- */

function planTasks(c, path) {
  const w = c.work, me = npath(path);
  const pri = priorityOf(w, path) || {};
  const p = pageOf(c.data, path);
  const hpOf = (x) => (w.health?.pages || []).find((y) => npath(y.path) === npath(x)) || null;
  const hp = hpOf(path);
  const banned = complianceWords(w);
  const flagged = (t) => banned.find((b) =>
    new RegExp(`(^|[^a-z0-9])${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i").test(t)) || "";

  const mine = [];
  for (const q of w.queries) {
    if (q.topic === "__brand") continue;
    const x = q.pages.find((y) => npath(y.path) === me);
    if (x) mine.push({ q: q.q, i: x.i, c: x.c, pos: x.pos });
  }
  mine.sort((a, b) => b.i - a.i);
  const usable = mine.filter((m) => !flagged(m.q));
  const main = pri.target && !flagged(pri.target) ? pri.target : (usable[0] || {}).q || "";
  const questions = usable.filter((m) => m.q !== main && QUESTION.test(m.q)).slice(0, 2);
  const priceQ = usable.find((m) => PRICE.test(m.q));

  const s = p && w.queries.some((q) => q.ppages) ? pageStory(w, p) : null;
  let rival = pri.support || "";
  if (!rival && s) {
    const shifts = [...s.shiftBy.entries()].filter(([, v]) => v <= -1).sort((a, b) => a[1] - b[1]);
    const r0 = s.related[0];
    rival = shifts[0] ? shifts[0][0] : r0 && r0.thPi && r0.myPi && r0.thPw / r0.thPi < r0.myPw / r0.myPi ? r0.path : "";
  }
  // Not itself, and not the home page: it shares searches with everything, so "link it with Home" isn't useful
  if (rival && (npath(rival) === me || npath(rival) === "/")) rival = "";
  const cl = clusterOfMain(w, path);
  if (cl && cl.pages.length) rival = "";   // the cluster's own task links its pages together
  const rTitle = rival ? titleOf(w, c.data, rival) : "";
  const rhp = rival ? hpOf(rival) : null;

  let gain = 0;
  for (const m of mine) if (m.pos != null && m.pos > 3 && m.pos <= 20) gain += Math.max(0, m.i * 0.11 - m.c);

  const g = {};
  const add = (k, key, text, effort, check, detail) => (g[k] || (g[k] = [])).push({ key, text, effort, check, detail: detail || "" });
  const pg = { page: path };

  /* Fix the basics */
  const goo = hp?.google;
  if (goo && !goo.err && goo.v !== "PASS") {
    add("basics", "index", "Get it into Google: open URL Inspection in Search Console and press Request indexing", "Quick", { k: "index", ...pg },
      `Google says: ${goo.cs || "not indexed"}`);
  }
  for (const i of (hp?.issues || []).filter((x) => x.group === "wording" && !["ignored", "fixed"].includes(x.status))) {
    const word = String(i.key || "").replace(/^word:/, "");
    if (word) add("basics", "absent:" + word, `Remove or reword “${word}” (advertising rules)`, "Quick", { k: "absent", ...pg, word }, i.detail);
  }

  /* Spelling, grammar and advertising wording (Site health → Content), and FAQs */
  for (const i of contentIssues(w, path).filter((x) => !x.ignored && !x.fixed).slice(0, 10)) {
    const lab = { spelling: "Spelling", grammar: "Grammar", au: "Australian English", consistency: "Make it consistent" }[i.type];
    add("quality", "q:" + i.id, i.type === "compliance" ? `Reword “${i.text}” (advertising rules)` : `${lab}: change “${i.text}” to “${i.fix}”`, "Quick",
      { k: "absent", ...pg, word: String(i.ph || i.text).toLowerCase() },
      i.type === "compliance" ? `${i.why}${i.fix ? ` Suggested: “${i.fix}”` : ""}` : i.ctx);
  }
  const cd = w.health?.content?.deep?.[me];
  if (cd && !cd.faq) {
    add("quality", "faqsec", "Add an FAQ section with 3–5 questions people ask", "Medium",
      { k: "headingAny", ...pg, any: ["faq", "frequently asked", "questions"] }, "Use your SEO plugin's FAQ block, so the page also gets FAQ schema.");
  } else if (cd && !cd.faqSchema) {
    add("quality", "faqschema", "Add FAQ schema to the FAQ section", "Quick", { k: "faqSchema", ...pg },
      "Rebuild the questions with your SEO plugin's FAQ block (Yoast or Rank Math).");
  }

  /* Match the target search */
  if (main) {
    const tc = titleCase(main);
    const sug = (tc + " | Dermedica").length <= 60 ? tc + " | Dermedica" : tc;
    if (!hp || !hasWords(hp.title, main)) {
      add("match", "title", `Start the page title with “${main}”`, "Quick", { k: "title", ...pg, has: main },
        `${hp?.title ? `Now: “${hp.title}” · ` : ""}Try: “${sug}”`);
    } else if (hp.title.length > 60) {
      add("match", "titleMax", "Shorten the title to under 60 characters", "Quick", { k: "titleMax", ...pg, max: 60 }, `Now ${hp.title.length}: “${hp.title}”`);
    }
    if (!hp || !hp.h1 || !hasWords(hp.h1Text, main)) {
      add("match", "h1", `Make the main heading (H1) say “${tc}”`, "Quick", { k: "h1", ...pg, has: main }, hp?.h1Text ? `Now: “${hp.h1Text}”` : "");
    }
    const d = String(hp?.desc || "");
    if (!hp || !d || !hasWords(d, main) || d.length > 160 || d.length < 70) {
      add("match", "desc", `Rewrite the meta description (120–155 characters) using “${main}”`, "Quick",
        { k: "desc", ...pg, min: 70, max: 160, has: main },
        (d ? `Now (${d.length} characters): “${d}” · ` : "") + "Who it's for, what it does, how to book. No promises of results.");
    }
  }

  /* Link pages */
  if (rival) {
    add("connect", "link:" + npath(rival), `On “${rTitle}”, add a link to this page with the words “${main || "the treatment name"}”`, "Quick",
      { k: "link", page: rival, to: path }, "Near the top, and again at the end with “Book a consultation”.");
    if (rhp?.title && main && hasWords(rhp.title, main)) {
      add("connect", "rivaltitle", `Take “${main}” out of “${rTitle}”'s title, and aim it at the question instead`, "Quick",
        { k: "titleNot", page: rival, has: main }, `Now: “${rhp.title}”`);
    }
    add("connect", "back:" + npath(rival), `Link from this page back to “${rTitle}” (e.g. “Read our full guide”)`, "Quick", { k: "link", ...pg, to: rival });
  }

  /* The cluster: supporting pages link here, competing pages step back, merged pages redirect here */
  if (cl) {
    for (const m of cl.pages) {
      const mt = titleOf(w, c.data, m.path);
      if (m.role === "merge") {
        if (redirectState(w, m.path, path) !== true) {
          add("cluster", "redir:" + npath(m.path), `Merge “${mt}” into this page, then redirect its address here (301)`, "Bigger",
            { k: "redirect", page: m.path, to: path },
            `First move anything useful from ${m.path} into this page. Then redirect ${m.path} to ${path} (in Yoast, or a redirect plugin).`);
        }
        continue;
      }
      if (linkState(w, m.path, path) !== true) {
        add("cluster", "clink:" + npath(m.path), `On “${mt}”, add a link to this page with the words “${main || "the treatment name"}”`, "Quick",
          { k: "link", page: m.path, to: path }, "Near the top, and again at the end with “Book a consultation”.");
      }
      const mtitle = hpOf(m.path)?.title || w.cpages?.[npath(m.path)]?.title || "";
      if (main && mtitle && hasWords(mtitle, main)) {
        add("cluster", "cnot:" + npath(m.path), `Take “${main}” out of “${mt}”'s title, and aim it at its own question`, "Quick",
          { k: "titleNot", page: m.path, has: main }, `Now: “${mtitle}”`);
      }
    }
  }

  /* Content */
  for (const q of questions) {
    add("content", "faq:" + q.q, `Add an FAQ heading that answers “${q.q}”`, "Medium", { k: "heading", ...pg, has: q.q }, "2–3 sentences under the heading.");
  }
  if (priceQ) {
    add("content", "cost", "Add a “Cost” section", "Medium", { k: "headingAny", ...pg, any: ["cost", "price", "pricing", "fee", "investment"] },
      `People search “${priceQ.q}”. A price range or “from $…”, what changes the price, and whether a consultation is needed.`);
  }
  if (hp && hp.words && hp.words < 600) {
    const target = Math.max(800, Math.round(((rhp?.words || 0) * 0.9) / 100) * 100);
    add("content", "words", `Add depth: about ${hp.words} words now, aim for ${target}+`, "Bigger", { k: "words", ...pg, min: target },
      "What it is, who it suits, sessions, downtime, results, risks, cost, FAQs.");
  }
  add("content", "reviewed", "Show who medically reviewed the page, and when", "Quick",
    { k: "text", ...pg, any: ["reviewed by", "medically reviewed", "written by"] }, "e.g. “Medically reviewed by Dr …, [month year]”");

  /* Speed and images */
  if (hp?.speed?.score != null && hp.speed.score < 50) {
    add("speed", "speed", `Speed it up: mobile score ${hp.speed.score}/100`, "Bigger", { k: "speed", ...pg, min: 50 },
      "Compress and resize the top image, use WebP, remove sliders or plugins it doesn't need.");
  }
  if (hp?.noAlt) add("speed", "alt", `Add alt text to ${plural(hp.noAlt, "image")}`, "Quick", { k: "alt", ...pg });

  /* Keep visitors on the page: over 65% of Google visitors leaving straight away (Seo12.gs, last 28 days) */
  const eg = p && p.eng;
  if (eg && eg.c[0] >= 20 && 1 - eg.c[1] / eg.c[0] > 0.65) {
    const b = Math.round((1 - eg.c[1] / eg.c[0]) * 100);
    const mob = eg.m[0] >= 10 ? 1 - eg.m[1] / eg.m[0] : null, desk = eg.d[0] >= 10 ? 1 - eg.d[1] / eg.d[0] : null;
    const facts = `${b}% of ${eg.c[0]} visits from Google left straight away in the last 28 days.`;
    add("engage", "eng:top", `Make the first screen answer “${main || titleOf(w, c.data, path)}”, with a Book a consultation button`, "Medium",
      { k: "manual" }, `${facts} Put a 2–3 sentence answer and the button above the first image.`);
    if (mob != null && desk != null && mob - desk >= 0.1) {
      add("engage", "eng:mobile", "Check the page on a phone: the top loads fast and the Book button shows without scrolling", "Quick",
        { k: "manual" }, `Phones ${Math.round(mob * 100)}% vs computers ${Math.round(desk * 100)}%.`);
    }
    add("engage", "eng:links", "Add links to 2–3 related treatments or guides, so people read on", "Quick",
      { k: "manual" }, "One part-way down, and the rest at the end next to “Book a consultation”.");
  }

  /* Off the site */
  const term = main ? titleCase(main.replace(/\bperth\b/gi, "").replace(/\s+/g, " ").trim()) || titleCase(main) : titleOf(w, c.data, path);
  add("off", "gbp", `Add “${term}” as a service on Google Business Profile, with a link to this page`, "Quick", { k: "manual", gbp: term });

  return Object.entries(g).map(([k, steps]) => ({
    id: tid(path, k), path, group: k, title: GROUPS[k].title(main, rTitle, cl), main,
    gain: Math.round(gain * GROUPS[k].factor), steps,
  }));
}

/* ---------- data ---------- */

async function load(S) {
  const [ts, lg] = await Promise.all([
    getDocs(collection(db, "seo_tasks")),
    getDocs(query(collection(db, "seo_task_log"), orderBy("at", "desc"), limit(800))),
  ]);
  S.tasks = new Map(ts.docs.map((d) => [d.id, { steps: {}, order: [], ...d.data(), id: d.id }]));
  S.log = lg.docs.map((d) => ({ id: d.id, ...d.data() }));
}

const isPri = (c, path) => !!priorityOf(c.work, path);
const started = (t) => (t.order || []).some((id) => t.steps[id] && t.steps[id].status !== "todo");
// Someone asked for these (the Advisor, or Add to Tasks on the Ads tab), so they're live on any page
const asked = (t) => t.source === "advisor" || t.source === "ads";
const isLive = (c, t) => t.status !== "done" && t.status !== "dismissed" && (asked(t) || t.source === "health" || isPri(c, t.path) || started(t));

// Priority number first (#1 before #2), then the kind of job, then the expected gain
function rankOf(c) {
  const num = new Map(prioritySettings(c.work).paths.map((p, i) => [npath(p), i]));
  // Tasks from the Advisor (goals and page reviews) come first: someone asked for them
  return (a, b) => (asked(b) - asked(a)) || (num.get(npath(a.path)) ?? 999) - (num.get(npath(b.path)) ?? 999)
    || GROUPS[a.group].order - GROUPS[b.group].order || (b.gain || 0) - (a.gain || 0);
}
const priNum = (c, path) => {
  const i = prioritySettings(c.work).paths.findIndex((p) => npath(p) === npath(path));
  return i >= 0 ? i + 1 : 0;
};
/* ---------- Due dates, stages, and "my tasks" counts (Work menu badge, Start of Day) ---------- */
const EFFORT_DAYS = { Quick: 2, Medium: 5, Bigger: 10 };
// The task's biggest step decides how long it gets
function effortOf(t) {
  const e = (t.order || []).map((id) => t.steps && t.steps[id] && t.steps[id].effort).filter(Boolean);
  return e.includes("Bigger") ? "Bigger" : e.includes("Medium") ? "Medium" : "Quick";
}
// A due date on a weekend moves to the Monday
function onWeekday(iso) {
  const d = new Date(iso + "T00:00:00Z").getUTCDay();
  return d === 6 ? addDays(iso, 2) : d === 0 ? addDays(iso, 1) : iso;
}
const defaultDue = (t) => onWeekday(addDays(todayPerth(), EFFORT_DAYS[effortOf(t)] || 5));
const daysLeft = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || "")
  ? Math.round((Date.parse(iso + "T00:00:00Z") - Date.parse(todayPerth() + "T00:00:00Z")) / 864e5) : null);
const perthDay = (v) => {
  const d = tsDate(v);
  return d && !isNaN(d) ? new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Perth" }).format(d) : "";
};
// To do · Doing · Checking tonight (every step left is ticked) · Done
function stageOf(t) {
  if (t.status === "done") return "done";
  const st = (t.order || []).map((id) => t.steps && t.steps[id]).filter((s) => s && s.text);
  const left = st.filter((s) => s.status !== "confirmed" && s.status !== "done");
  if (st.length && !left.length) return "checking";   // every step finished: tonight's check marks it done
  if (left.length && left.every((s) => s.status === "ticked")) return "checking";
  return st.some((s) => s.status && s.status !== "todo") ? "doing" : "todo";
}
function dueChip(t) {
  if (t.status === "done") {
    const d = perthDay(t.doneAt);
    return `<span class="tb-due is-done">Done${t.due && d ? (d <= t.due ? " on time" : " late") : ""}</span>`;
  }
  const n = daysLeft(t.due);
  if (n === null) return t.assignee ? '<span class="tb-due">No due date</span>' : "";
  if (n < 0) return `<span class="tb-due is-late">${-n} day${n === -1 ? "" : "s"} overdue</span>`;
  if (n === 0) return '<span class="tb-due is-today">Due today</span>';
  if (n === 1) return '<span class="tb-due">Due tomorrow</span>';
  return `<span class="tb-due">Due ${esc(fmtDay(t.due))}</span>`;
}

/* ---------- Page owners: a page's tasks go to its owner. Only serious problems get a due date. ---------- */
const serious = (t) => t.source === "health" || t.group === "basics"
  || Object.values(t.steps || {}).some((s) => s?.check?.k === "health" && s.status !== "confirmed" && s.status !== "done");
function ownerFields(c, t) {
  const o = ownerOf(c.work, t.path);
  return o ? { assignee: o.id, assigneeName: o.name, due: serious(t) ? defaultDue(t) : "", assignedBy: uid(),
    assignedByName: "the page's owner setting", assignedAt: new Date().toISOString() } : {};
}
// Settings → ★ Priority pages: the page's unassigned tasks, and the old owner's, go to the new owner
export async function giveToOwner(c, path, from, owner) {
  const list = (await pageTasks(path)).filter((t) => t.status !== "done" && !["marketing", "ads"].includes(t.group)
    && (!t.assignee || (from && t.assignee === from)) && t.assignee !== owner.id);
  if (!list.length) return 0;
  const b = writeBatch(db);
  for (const t of list) {
    b.update(doc(db, "seo_tasks", t.id), { assignee: owner.id, assigneeName: owner.name, due: t.due || (serious(t) ? defaultDue(t) : ""),
      assignedBy: uid(), assignedByName: myName(c), assignedAt: new Date().toISOString(), updatedAt: serverTimestamp() });
  }
  b.set(doc(collection(db, "seo_task_log")), { taskId: "", path, taskTitle: `${plural(list.length, "task")} on this page`, stepId: "", text: "",
    note: `to ${owner.name}, who owns it`, action: "assign", by: uid(), byName: myName(c), role: roleOf(c), day: todayPerth(), at: serverTimestamp() });
  await b.commit();
  return list.length;
}

// The logged-in person's open tasks. Used by the Work menu badge, and Start of Day next..
let MINE = null;
export const peekMyTasks = () => MINE;
export async function myTaskCounts({ force = false } = {}) {
  const me = uid();
  if (!me) return null;
  if (!force && MINE && MINE.uid === me && Date.now() - MINE.at < 60000) return MINE;
  const snap = await getDocs(query(collection(db, "seo_tasks"), where("assignee", "==", me)));
  setMine(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  return MINE;
}
function setMine(list) {
  const me = uid();
  const open = list.filter((t) => t.assignee === me && t.status !== "done" && t.status !== "dismissed");
  MINE = {
    uid: me, at: Date.now(), open: open.length,
    overdue: open.filter((t) => daysLeft(t.due) < 0).length,
    today: open.filter((t) => daysLeft(t.due) === 0).length,
    list: open.map((t) => ({ id: t.id, title: t.title || "", path: t.path, due: t.due || "" }))
      .sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999")),
  };
  document.dispatchEvent(new CustomEvent("seo:nav-counts"));
}
// Comments you haven't seen yet (remembered on this device)
const seenKey = () => "dm.seo.seen." + uid();
const seenMap = () => { try { return JSON.parse(localStorage.getItem(seenKey()) || "{}") || {}; } catch { return {}; } };
const markSeen = (k) => { try { const m = seenMap(); m[k] = Date.now(); localStorage.setItem(seenKey(), JSON.stringify(m)); } catch { /* private mode */ } };
const isNew = (l, seen) => l.action === "comment" && l.by !== uid() && (tsDate(l.at)?.getTime() || 0) > (seen[npath(l.path || "")] || 0);

// Keeps the ranking, but takes each page's best task first, then each page's second, and so on
function spread(list) {
  const seen = new Map();
  return list.map((t, i) => {
    const k = npath(t.path);
    const n = seen.get(k) || 0;
    seen.set(k, n + 1);
    return { t, i, n };
  }).sort((a, b) => a.n - b.n || a.i - b.i).map((x) => x.t);
}

// New tasks and new steps are added; existing steps (and anything ticked) are never touched
async function syncTasks(c, S, light) {   // light: only new tasks and steps (no estimate refresh)
  const { paths } = prioritySettings(c.work);
  let batch = writeBatch(db), n = 0;
  const flush = async () => { if (n) { await batch.commit(); batch = writeBatch(db); n = 0; } };
  for (const path of paths) {
    for (const t of planTasks(c, path)) {
      const ex = S.tasks.get(t.id);
      if (ex && ex.status === "done") continue;
      const order = ex ? [...(ex.order || [])] : [];
      const fresh = {};
      for (const st of t.steps) {
        const id = sid(t.id, st.key);
        if (ex?.steps?.[id]) continue;
        fresh[id] = { text: st.text, detail: st.detail, effort: st.effort, check: st.check, status: "todo", by: "", byName: "", at: "" };
        order.push(id);
      }
      const hasNew = Object.keys(fresh).length > 0;
      if (ex && !hasNew && ex.title === t.title && (light || ex.gain === t.gain)) continue;
      const d = { path, group: t.group, title: t.title, gain: t.gain, order, updatedAt: serverTimestamp() };
      if (hasNew) d.steps = fresh;
      if (!ex) Object.assign(d, { status: "open", skipUntil: "", skipNote: "", createdAt: serverTimestamp() }, ownerFields(c, d));
      batch.set(doc(db, "seo_tasks", t.id), d, { merge: true });
      if (++n >= 400) await flush();
      S.tasks.set(t.id, { ...(ex || { status: "open", skipUntil: "" }), ...d, id: t.id, steps: { ...(ex?.steps || {}), ...fresh }, order });
    }
  }
  await flush();
}

async function ensureToday(c, S) {
  const day = todayPerth();
  const ref = doc(db, "seo_task_days", day);
  const snap = await getDoc(ref);
  if (snap.exists()) { S.day = snap.data(); return; }
  if (!S.canDo) { S.day = null; return; }
  await syncTasks(c, S);
  const cfg = taskConfig(c.work);
  const perDay = cfg.perDay;
  const prev = await getDocs(query(collection(db, "seo_task_days"), orderBy("day", "desc"), limit(1)));
  const prevIds = new Set(prev.docs[0]?.data().ids || []);
  const open = [...S.tasks.values()].filter((t) => isLive(c, t) && (!t.skipUntil || t.skipUntil <= day));
  const rank = rankOf(c);
  const carry = open.filter((t) => prevIds.has(t.id) || started(t)).sort(rank);
  const ranked = open.filter((t) => !carry.includes(t)).sort(rank);
  const rest = cfg.spread ? spread(ranked) : ranked;
  const ids = carry.concat(rest).slice(0, Math.min(30, Math.max(perDay, carry.length))).map((t) => t.id);
  let made = false;
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (s.exists()) { S.day = s.data(); return; }   // someone else made it a moment ago
    const d = { day, ids, perDay, builtBy: uid(), builtByName: myName(c), builtAt: serverTimestamp() };
    tx.set(ref, d);
    S.day = { ...d, builtAt: new Date() };
    made = true;
  });
  if (made) await logOnly(c, S, { action: "plan", note: `${plural(ids.length, "task")} for ${fmtDay(day)}${carry.length ? `, ${carry.length} carried over` : ""}` });
}

/* ---------- actions (every change is logged with who and when) ---------- */

function applyLocal(t, changes) {
  for (const [k, v] of Object.entries(changes)) {
    const parts = k.split(".");
    let o = t;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] || (o[parts[i]] = {});
    o[parts[parts.length - 1]] = v;
  }
}

async function act(c, S, t, changes, log) {
  const b = writeBatch(db);
  b.update(doc(db, "seo_tasks", t.id), { ...changes, updatedAt: serverTimestamp() });
  const entry = {
    taskId: t.id, path: t.path, taskTitle: t.title, stepId: "", text: "", note: "",
    by: uid(), byName: myName(c), role: roleOf(c), day: todayPerth(), at: serverTimestamp(), ...log,
  };
  b.set(doc(collection(db, "seo_task_log")), entry);
  await b.commit();
  applyLocal(t, changes);
  S.log.unshift({ ...entry, at: new Date() });
}

async function logOnly(c, S, log) {
  const entry = {
    taskId: "", path: "", taskTitle: "", stepId: "", text: "", note: "",
    by: uid(), byName: myName(c), role: roleOf(c), day: todayPerth(), at: serverTimestamp(), ...log,
  };
  const b = writeBatch(db);
  b.set(doc(collection(db, "seo_task_log")), entry);
  await b.commit();
  S.log.unshift({ ...entry, at: new Date() });
}

/* ---------- the tab ---------- */

export async function renderTasks(body, c) {
  injectCss();
  fxCss();   // the Accept / Undo styles from Site health
  const wrap = document.createElement("div");
  wrap.className = "seo-t";
  body.replaceChildren(wrap);
  wrap.innerHTML = `<div class="seo-empty">Loading tasks…</div>`;
  const ui = c.work.tui || (c.work.tui = { view: "", skip: "", expand: "" });
  ui.open = ui.want || "";   // a card opened from the page panel, otherwise none
  ui.want = "";
  const S = { tasks: new Map(), log: [], day: null, canDo: canDo(c), trail: {} };
  let TEAM = [];   // the board's columns: [{ id, name }]
  try {
    await load(S);
    if (S.canDo) {
      // New priority pages and plan steps show up straight away. Once a day the click estimates are refreshed too.
      const SYNC = "dm.seo.tasksync";
      let full = false;
      try { full = localStorage.getItem(SYNC) !== todayPerth(); } catch { full = false; }
      await syncTasks(c, S, !full);
      if (full) { try { localStorage.setItem(SYNC, todayPerth()); } catch { /* private mode */ } }
    }
    TEAM = (await listStaffDetails().catch((err) => { console.warn("Staff not loaded for the board:", err); return []; }))
      .filter((s) => s.id && s.seo).map((s) => ({ id: s.id, name: s.name || "Staff" }));
  } catch (e) {
    console.error("Tasks not loaded:", e);
    wrap.innerHTML = `<div class="seo-empty seo-err">${esc(/permission/i.test(e.message || "")
      ? "Tasks need the new database rules (seo_tasks, seo_task_days, seo_task_log)." : e.message || String(e))}</div>`;
    return;
  }

  const day = todayPerth();
  const pageId = (path) => pageOf(c.data, path)?.id || "";

  // Google Business Profile services (SeoGbp.gs, read each morning), for the "add it as a service" steps
  let GBP = null;
  try { GBP = await loadGbpProfile(); } catch { GBP = null; }
  const gbpTerm = (s) => s.check?.gbp || (/^Add “(.+)” as a service on Google Business Profile/.exec(s.text || "") || [])[1] || "";
  // The service it matches, "" if none, null if the profile can't be checked
  const gbpFound = (s) => {
    const term = gbpTerm(s);
    if (!term || !GBP || !Array.isArray(GBP.services)) return null;
    const core = words(term).filter((x) => !/^(treatments?|clinics?|services?)$/.test(x));
    if (!core.length) return null;
    return GBP.services.find((sv) => { const t = String(sv).toLowerCase(); return core.every((x) => t.includes(x.replace(/s$/, ""))); }) || "";
  };
  const gbpLine = (s) => {
    if (!gbpTerm(s) || s.status === "done" || s.status === "confirmed") return "";
    const hit = gbpFound(s);
    if (hit === null) return "";
    return hit ? `<div class="seo-note">✓ On your Google Business Profile as “${esc(hit)}”.</div>`
      : `<div class="seo-note">Not on your Google Business Profile yet. Once it's added there, this step is marked done the morning after.</div>`;
  };
  // Steps whose service is now on the profile: marked done (and logged)
  async function gbpAutoDone() {
    if (!S.canDo || !GBP) return 0;
    let n = 0;
    for (const t of S.tasks.values()) {
      if (t.status === "done" || t.status === "dismissed") continue;
      for (const s of stepsOf(t)) {
        if (s.status && s.status !== "todo") continue;
        const hit = gbpFound(s);
        if (!hit) continue;
        const P = `steps.${s.id}.`;
        try {
          await act(c, S, t, { [P + "status"]: "done", [P + "by"]: uid(), [P + "byName"]: myName(c), [P + "at"]: new Date().toISOString() },
            { action: "done", stepId: s.id, text: s.text, note: `Found on the Google Business Profile: “${hit}”` });
          n++;
        } catch (e) { console.warn("Google profile step not marked done:", e); return n; }
      }
    }
    return n;
  }
  const canFix = typeof c.can === "function" ? c.can("seo.pages") : S.canDo;
  // One-click changes on a step: titles and descriptions, alt text, spelling, grammar and wording.
  // The same tools as Site health. A change made here ticks the step, and tonight's website check confirms it.
  const AP = c.work.tap || (c.work.tap = new Map());   // "taskId|stepId" → { opts, pick, text, now, busy, err }
  const canAltFix = typeof c.can === "function" && c.can("seo.fix");
  const hStatus = () => (c.work.health ? c.work.health.status || (c.work.health.status = {}) : {});
  const stepIssueId = (t, s) => "i_t" + hash(t.id + "|" + s.id) + hash(s.id + "#t");
  const qIssue = (path, word) => contentIssues(c.work, path)
    .find((x) => String(x.ph || x.text).toLowerCase() === String(word || "").toLowerCase()) || null;
  const metaTarget = (s) => (s.check.k === "titleNot" ? (s.check.has ? "!" + s.check.has : "") : s.check.has || "");
  const spinT = '<span class="seo-fx-spin" aria-hidden="true"></span>';

  function applyHtml(t, s) {
    const k = s.check?.k, path = s.check?.page || t.path;
    const over = s.status === "confirmed";   // confirmed: only today's change still shows, so it can be undone
    if (over && perthDay(s.at) !== day) return "";
    const field = FIXK[k];
    if (field) return canFix ? metaApplyHtml(t, s, field, path) : "";
    if (!c.work.health || !canAltFix) return "";
    if (k === "alt") return over && hStatus()[altIssueId(path)]?.status !== "fixed" ? "" : `<div class="seo-t-apply">${altBody(c, path)}</div>`;
    if (k === "absent" && t.group === "quality") {
      const i = qIssue(path, s.check.word);
      return i && (!over || i.fixed) ? `<div class="seo-t-apply">${issueFixHtml(c, i.id)}</div>` : "";
    }
    return "";
  }

  function metaApplyHtml(t, s, field, path) {
    const key = t.id + "|" + s.id;
    const F = AP.get(key) || {};
    const st = hStatus()[stepIssueId(t, s)];
    const name = field === "title" ? "title" : "meta description";
    const err = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
    if (st?.status === "fixed" && st.kind === "hx") {
      return `<div class="seo-t-apply"><div class="seo-fx is-done">
        <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>New ${name} on the website</strong><span class="seo-sp"></span>
          <span class="seo-note">${esc(st.byName || "")}${st.at ? " · " + esc(when(st.at)) : ""}</span></div>
        <div class="seo-fx-sum">${st.from ? `<del class="seo-fx-del">${esc(st.from)}</del> → ` : ""}<ins class="seo-fx-ins">${esc(st.to || "")}</ins></div>
        ${st.verified === false ? `<div class="seo-note">Not on the live page yet: the page cache can take a few minutes.</div>` : ""}
        <div class="seo-fx-bar">
          ${st.link ? `<a class="seo-fx-b is-accept" href="${esc(st.link)}" target="_blank" rel="noopener">View live page ↗</a>` : ""}
          ${canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ta-undo="${esc(key)}"${F.busy ? " disabled" : ""}>${
            F.busy === "undo" ? spinT + "Putting it back…" : "↶ Undo"}</button>` : ""}
        </div>${err}</div></div>`;
    }
    if (s.status && s.status !== "todo") return "";
    if (!F.opts) {
      return `<div class="seo-t-apply"><div class="seo-fx-bar">
        <button class="seo-fx-b is-accept" type="button" data-ta-go="${esc(key)}"${F.busy ? " disabled" : ""}>${
          F.busy === "go" ? spinT + "Writing options… (about 15 seconds)" : `✨ Write a new ${name}`}</button>
        <button class="seo-fx-b is-ghost" type="button" data-wsfix="${esc(`${path}|${field}|${metaTarget(s)}`)}">Open in the Website tab</button>
      </div>${err}</div>`;
    }
    const L = field === "title" ? [30, 60] : [120, 155], pick = F.pick ?? 0;
    return `<div class="seo-t-apply"><div class="seo-fx-opts">
        ${F.now ? `<div class="seo-fx-col is-now"><div class="seo-fx-lab">Now · ${F.now.length} characters</div><div class="seo-fx-txt">${esc(F.now)}</div></div>` : ""}
        <div class="seo-fx-lab" style="margin-top:6px">Choose the ${name}</div>
        ${F.opts.map((o, n) => `<button type="button" class="seo-fx-opt${pick === n ? " is-on" : ""}${(o.flags || []).length ? " is-flag" : ""}"
            data-ta-pick="${esc(key)}|${n}" aria-pressed="${pick === n}"><span class="seo-fx-radio"></span><span class="seo-fx-otxt"><b>${esc(o.text)}</b>
          <small>${o.text.length} characters${o.text.length >= L[0] && o.text.length <= L[1] ? " ✓" : ` · best ${L[0]}–${L[1]}`}${o.why ? " · " + esc(o.why) : ""}</small>
          ${(o.flags || []).map((f) => `<small class="seo-fx-flag">⚠ ${esc(f)}</small>`).join("")}</span></button>`).join("")}
        <label class="seo-fx-lab" style="display:block;margin-top:8px">Or edit it
          <input class="seo-input seo-t-apin" data-ta-text="${esc(key)}" value="${esc(F.text ?? "")}" maxlength="${field === "title" ? 70 : 170}"></label></div>
      <div class="seo-fx-bar">
        <button class="seo-fx-b is-accept" type="button" data-ta-ok="${esc(key)}"${F.busy ? " disabled" : ""}>${F.busy === "apply" ? spinT + "Saving…" : "✓ Use it on the page"}</button>
        <button class="seo-fx-b is-ghost" type="button" data-ta-go="${esc(key)}"${F.busy ? " disabled" : ""}>${F.busy === "go" ? spinT + "Writing…" : "↻ More options"}</button>
        <button class="seo-fx-b is-ghost" type="button" data-ta-cancel="${esc(key)}"${F.busy ? " disabled" : ""}>Cancel</button></div>${err}</div>`;
  }

  // Tick a step after its change was made here (only the SEO team and admins can tick)
  async function tickStep(t, sId, note) {
    const s = t.steps[sId];
    if (!S.canDo || !s || (s.status && s.status !== "todo")) return;
    const P = `steps.${sId}.`;
    try {
      await act(c, S, t, { [P + "status"]: "ticked", [P + "by"]: uid(), [P + "byName"]: myName(c),
        [P + "at"]: new Date().toISOString(), [P + "misses"]: 0, [P + "missing"]: false },
        { action: "tick", stepId: sId, text: s.text, note });
    } catch (e) { toast("Changed on the website, but the step couldn't be ticked: " + errMsg(e), true); }
  }

  // After an alt text or wording change: tick the steps it finished
  async function tickApplied() {
    const H = hStatus(), pages = new Set();
    for (const t of [...S.tasks.values()].filter((x) => x.status !== "done" && x.status !== "dismissed")) {
      for (const s of stepsOf(t)) {
        if (s.status && s.status !== "todo") continue;
        const path = s.check?.page || t.path;
        const done = s.check?.k === "alt" ? H[altIssueId(path)]?.status === "fixed"
          : s.check?.k === "absent" && t.group === "quality" ? !!qIssue(path, s.check.word)?.fixed : false;
        if (done) { await tickStep(t, s.id, "Changed on the website from Tasks"); pages.add(path); }
      }
    }
    draw();
    if (pages.size) checkNow([...pages], true);
  }

  // Puts what a check changed into the tasks on screen. Returns how many steps it finished.
  function mergeChecked(tasks) {
    let n = 0;
    for (const [id, x] of Object.entries(tasks || {})) {
      const t = S.tasks.get(id);
      if (!t) continue;
      for (const [sId, v] of Object.entries(x.steps || {})) {
        t.steps[sId] = { ...(t.steps[sId] || {}), ...v };
        if (v.status === "confirmed" || v.status === "done") n++;
      }
      if (x.done) Object.assign(t, { status: "done", doneAt: new Date().toISOString() });
      if (x.open) Object.assign(t, { status: "open", doneAt: "" });
    }
    return n;
  }
  const typing = () => {
    const a = document.activeElement;
    return !!(a && wrap.contains(a) && a.matches("input:not([type=checkbox]),textarea"));
  };
  async function checkNow(paths, quiet) {
    if (ui.now || !paths.length) return;
    ui.now = true;
    draw();
    let n = 0;
    try {
      for (const path of paths.slice(0, 4)) n += mergeChecked((await checkPageNow(c, path)).tasks);
      if (n) toast(`${plural(n, "step")} finished ✓`);
      else if (!quiet) toast("Checked. Nothing new found on the page.");
    } catch (err) { if (!quiet) toast(fixErr(err), true); }
    finally {
      ui.now = false;
      setMine([...S.tasks.values()]);
      if (wrap.isConnected && !typing()) draw();
    }
  }
  // Write, choose, apply and undo a title or description
  async function applyClick(e) {
    const b = e.target.closest("[data-ta-go],[data-ta-pick],[data-ta-ok],[data-ta-cancel],[data-ta-undo]");
    if (!b) return false;
    e.stopPropagation();
    const d = b.dataset;
    const [tId, sId, n] = String(d.taGo || d.taPick || d.taOk || d.taCancel || d.taUndo).split("|");
    const key = tId + "|" + sId;
    const t = S.tasks.get(tId);
    const s = t && t.steps[sId] ? { id: sId, ...t.steps[sId] } : null;
    if (!s) return true;
    const F = AP.get(key) || {};
    AP.set(key, F);
    const inp = b.closest(".seo-t-apply")?.querySelector("[data-ta-text]");
    if (inp) F.text = inp.value.replace(/\s+/g, " ").trim();
    const field = FIXK[s.check?.k], path = s.check?.page || t.path, iid = stepIssueId(t, s);
    const name = field === "title" ? "title" : "meta description";
    const base = { issueId: iid, path, key: ("task:" + sId).slice(0, 300), label: s.text.slice(0, 300) };
    const run = async (busy, op, body = {}) => {
      F.busy = busy; F.err = ""; draw();
      try { return await fixApi(op, { ...base, ...body }); }
      catch (err) { F.err = fixErr(err); return null; }
      finally { F.busy = ""; draw(); }
    };

    if (d.taCancel) { AP.delete(key); draw(); return true; }
    if (d.taPick) { F.pick = Number(n); F.text = F.opts?.[F.pick]?.text || ""; draw(); return true; }
    if (d.taGo) {
      const r = await run("go", "hxMeta", { field, target: metaTarget(s) });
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
    if (d.taOk) {
      const text = F.text || "";
      if (text.length < (field === "title" ? 20 : 50)) { F.err = `That's too short for a ${name}.`; draw(); return true; }
      const yes = await askConfirm({ title: `Use this ${name} on the page?`, ok: "✓ Yes, use it",
        body: `<div class="seo-fx-mpage"><b>${esc(titleOf(c.work, c.data, path))}</b><span class="seo-note seo-w-mono">${esc(path)}</span></div>${ownWarn(path)}
          <div class="seo-fx-ba">
            <div class="seo-fx-col is-now"><div class="seo-fx-lab">Now</div><div class="seo-fx-txt">${F.now ? esc(F.now) : "<i>(none)</i>"}</div></div>
            <div class="seo-fx-arrow" aria-hidden="true">→</div>
            <div class="seo-fx-col is-new"><div class="seo-fx-lab">After · ${text.length} characters</div><div class="seo-fx-txt">${esc(text)}</div></div></div>
          <ul class="seo-fx-mlist"><li>Live straight away, and added to the Change log.</li>
            <li>The step is ticked, and tonight's website check confirms it.</li><li>You can <b>Undo</b> it from this card.</li></ul>` });
      if (!yes) return true;
      const r = await run("apply", "hxMetaApply", { field, value: text });
      if (r) {
        hStatus()[iid] = r.rec;
        AP.delete(key);
        await tickStep(t, sId, "Changed on the website from Tasks");
        toast("Saved on the website ✓ Step ticked.");
        draw();
        checkNow([path], true);
      }
      return true;
    }
    if (d.taUndo) {
      const yes = await askConfirm({ title: `Put the old ${name} back?`, ok: "↶ Yes, put it back", tone: "reject",
        body: `<ul class="seo-fx-mlist"><li>The page goes back to how it was, and the step goes back on the list.</li>
          <li>If someone has edited the page in WordPress since, it can't be undone from here.</li></ul>` });
      if (!yes) return true;
      const r = await run("undo", "hxUndo");
      if (r) {
        hStatus()[iid] = r.rec;
                if (S.canDo && ["ticked", "confirmed"].includes(t.steps[sId]?.status)) {
          const P = `steps.${sId}.`;
          try {
            await act(c, S, t, { [P + "status"]: "todo", [P + "by"]: "", [P + "byName"]: "", [P + "at"]: "" },
              { action: "untick", stepId: sId, text: s.text, note: "Change undone from Tasks" });
          } catch (e2) { console.warn("Step not unticked:", e2); }
        }
        toast("Put back");
        draw();
        checkNow([path], true);
      }
      return true;
    }
    return true;
  }
  const stepsOf = (t) => (t.order || []).map((id) => ({ id, ...t.steps[id] })).filter((s) => s.text);
  const doneish = (s) => s.status === "confirmed" || s.status === "done";
  const todayTasks = () => (S.day?.ids || []).map((id) => S.tasks.get(id)).filter(Boolean);

  function ring(t) {
    const st = stepsOf(t), n = st.length || 1;
    const a = st.filter(doneish).length / n, b = st.filter((s) => s.status === "ticked").length / n;
    const r = 15, L = 2 * Math.PI * r;
    return `<svg class="seo-t-ring" viewBox="0 0 38 38" aria-hidden="true">
      <circle cx="19" cy="19" r="${r}" fill="none" stroke="#e5e7eb" stroke-width="4"/>
      <circle cx="19" cy="19" r="${r}" fill="none" stroke="#16a34a" stroke-width="4" stroke-dasharray="${L * a} ${L}" transform="rotate(-90 19 19)" stroke-linecap="round"/>
      <circle cx="19" cy="19" r="${r}" fill="none" stroke="#f59e0b" stroke-width="4" stroke-dasharray="0 ${L * a} ${L * b} ${L}" transform="rotate(-90 19 19)" stroke-linecap="round"/>
    </svg>`;
  }

  function stepRow(t, s) {
    
    const icon = s.status === "confirmed" ? "✓" : s.status === "done" ? "✓" : s.status === "ticked" ? "◷" : "";
    const who = s.status === "confirmed" ? `Confirmed on the website${s.confirmedAt ? " " + esc(when(s.confirmedAt)) : ""}${s.byName ? ` · ticked by ${esc(s.byName)}` : ""}`
      : s.status === "done" && s.auto === "ignored" ? `Left as it is in Site health${s.byName ? ` by ${esc(s.byName)}` : ""}`
    : s.status === "done" ? `${esc(s.byName || "Someone")} · ${esc(when(s.at))} · marked done (can't be checked)`
      : s.status === "ticked" ? `${esc(s.byName || "Someone")} · ${esc(when(s.at))} · checked on the website tonight`
      : s.missing ? `<span class="seo-t-miss">⚠ Ticked before, but not found on the website. Check the change was published.</span>` : "";
    return `<div class="seo-t-step is-${s.status || "todo"}">
      <button type="button" class="seo-t-ck is-${s.status || "todo"}" data-t-ck="${t.id}|${s.id}"
        title="${s.status === "confirmed" ? "Confirmed on the website: stays done" : s.status === "todo" ? "Mark done" : "Undo the tick"}"
        aria-label="${s.status === "todo" ? "Mark done" : "Step status"}">${icon}</button>
      <div class="seo-t-sm">
        <div>${esc(s.text)} <span class="seo-w-eff is-${String(s.effort || "quick").toLowerCase()}">${esc(s.effort || "Quick")}</span></div>
        ${s.detail ? `<div class="seo-note">${esc(s.detail)}</div>` : ""}
        ${otherOwner(t, s)}
        ${who ? `<div class="seo-note">${who}</div>` : ""}
        ${gbpLine(s)}
        ${applyHtml(t, s)}
      </div>
      <span class="seo-note seo-t-chk" title="What tonight's website check looks at">${esc(gbpTerm(s) ? "Google profile" : CHECK[s.check?.k] || "")}</span>
    </div>`;
  }

  function taskCard(t) {
    const st = stepsOf(t);
    const n = st.filter(doneish).length;
    const skipped = t.skipUntil && t.skipUntil > day;
    const title = titleOf(c.work, c.data, t.path);
    const head = `<div class="seo-t-chead">${ring(t)}
      <div style="min-width:0">
        <div class="seo-t-page">${priNum(c, t.path) ? `<span class="seo-t-num">#${priNum(c, t.path)}</span>` : ""}${esc(title)}</div>
        <div class="seo-t-title">${t.source === "ai" ? `<span class="seo-t-ai" title="Suggested by Claude${t.score ? `, quality ${t.score}/5` : ""}">AI</span>` : ""}${
          t.source === "ads" ? `<span class="seo-t-ai" style="background:#eff6ff;color:#1d4ed8" title="Added from the Ads tab">ADS</span>` : ""}${esc(t.title)}</div>
        ${t.why ? `<div class="seo-note">${esc(t.why)}</div>` : ""}
      </div>
      <div class="seo-t-side">${t.gain ? `<div class="seo-t-gain">≈ +${t.gain} clicks</div>` : ""}<div class="seo-note">${n}/${st.length} steps</div></div>
    </div>`;
    if (t.status === "done") {
      return `<div class="seo-t-card is-done">${head}<p class="seo-note">Finished ${esc(when(t.doneAt))}. In the Change log, so its effect shows there.</p></div>`;
    }
    if (t.status === "dismissed") {
      return `<div class="seo-t-card is-skipped">${head}
        <p class="seo-note"><span class="seo-pr-pill is-grey">Dismissed</span> ${esc(t.dismissNote || "")} · by ${esc(t.dismissByName || "someone")}</p></div>`;
    }
    if (skipped) {
      return `<div class="seo-t-card is-skipped">${head}
        <p class="seo-note"><span class="seo-pr-pill is-red">Skipped</span> ${esc(t.skipNote || "")} · by ${esc(t.skipByName || "someone")} · back ${esc(fmtDay(t.skipUntil))}</p>
        ${S.canDo ? `<div class="seo-w-acts"><button class="seo-btn" type="button" data-t-unskip="${t.id}">Bring it back today</button></div>` : ""}</div>`;
    }
    const pid = pageId(t.path);
    return `<div class="seo-t-card">${head}
      <div class="seo-t-steps">${st.map((s) => stepRow(t, s)).join("")}</div>
      ${ui.skip === t.id ? `<div class="seo-t-skip">
          <input class="seo-input" data-t-why placeholder="Why skip? e.g. waiting for the doctor to review" maxlength="300">
          <label class="seo-note">Back on <input class="seo-input" type="date" data-t-until min="${addDays(day, 1)}" value="${addDays(day, 1)}"></label>
          <button class="seo-btn on" type="button" data-t-skipok="${t.id}">Skip</button>
          <button class="seo-btn" type="button" data-t-skipno>Cancel</button>
          <div class="seo-t-err" data-t-err></div></div>`
        : `<div class="seo-w-acts">
          <button class="seo-btn" type="button" data-t-copy="${t.id}">Copy brief</button>
          ${S.canDo ? `<button class="seo-btn" type="button" data-t-now="${t.id}"${ui.now ? " disabled" : ""}>${ui.now ? "Checking…" : "↻ Check now"}</button>` : ""}
          ${(() => {
            const seen = seenMap();
            const cm = commentsOf(t.path);
            const nw = cm.filter((l) => isNew(l, seen)).length;
            const open = ui.thread === t.id;
            return `<button class="seo-btn${nw && !open ? " seo-t-newbtn" : ""}${open ? " on" : ""}" type="button" data-t-thread="${t.id}" aria-expanded="${open}">${
              open ? "Hide comments" : nw ? `${nw} new comment${nw === 1 ? "" : "s"}` : cm.length ? `Comments (${cm.length})` : "Comment"}</button>`;
          })()}
          ${pid ? `<button class="seo-btn" type="button" data-open="${esc(pid)}">Open the page's plan</button>` : ""}
          <span class="seo-sp"></span>
          ${S.canDo && t.source === "ai" ? `<button class="seo-btn" type="button" data-t-dismiss="${t.id}">Dismiss</button>` : ""}
          ${S.canDo ? `<button class="seo-btn" type="button" data-t-skip="${t.id}">Waiting on</button>` : ""}</div>`}
      ${ui.thread === t.id ? `<div class="seo-t-cwrap">
          <div class="seo-t-chead2"><strong>Comments on this page</strong><span class="seo-sp"></span>
            <button class="seo-w-link" type="button" data-t-cmts="${esc(t.path)}">See the page's full history</button></div>
          ${threadHtml(t.path)}</div>` : ""}
    </div>`;
  }

  /* views */

  // Priority pages with nothing on today's list, and the tasks that would fill it to the daily limit
  function todayGaps() {
    if (!S.day || !S.canDo) return { missing: [], fill: [] };
    const inToday = new Set(S.day.ids || []);
    const skippedNow = (t) => t.skipUntil && t.skipUntil > day;
    const active = todayTasks().filter((t) => t.status !== "done" && !skippedNow(t)).length;
    const cand = spread([...S.tasks.values()]
      .filter((t) => isLive(c, t) && !inToday.has(t.id) && !skippedNow(t)).sort(rankOf(c)));
    const covered = new Set(todayTasks().map((t) => npath(t.path)));
    const first = new Map();
    for (const t of cand) {
      const k = npath(t.path);
      if (!covered.has(k) && !first.has(k) && isPri(c, t.path)) first.set(k, t);
    }
    return { missing: [...first.values()], fill: cand.slice(0, Math.max(0, taskConfig(c.work).perDay - active)) };
  }

  function todayHtml() {
    if (!S.day) {
      return `<div class="seo-empty">Today's list is made when someone in the SEO team opens Tasks.</div>`;
    }
    const list = todayTasks();
    const st = list.flatMap(stepsOf);
    const a = st.filter(doneish).length, b = st.filter((s) => s.status === "ticked").length;
    return `
      <div class="seo-t-prog">
        <div class="seo-t-hb"><i class="g" style="width:${st.length ? (a / st.length) * 100 : 0}%"></i><i class="y" style="width:${st.length ? (b / st.length) * 100 : 0}%"></i></div>
        <span class="seo-note">${a} done · ${b} checking tonight · ${st.length - a - b} to do</span>
      </div>
      <p class="seo-note">${plural(list.length, "task")} · up to ${taskConfig(c.work).perDay} a day · list made by ${esc(S.day.builtByName || "the SEO team")}.
        Unfinished tasks carry over to tomorrow. ${S.canDo ? "" : "Only the SEO team and admins can tick steps."}</p>
      ${(() => {
        const g = todayGaps();
        if (g.missing.length) {
          return `<div class="seo-w-tip seo-row" style="margin:0 0 10px">${plural(g.missing.length, "priority page")} ${g.missing.length === 1 ? "isn't" : "aren't"} on today's list yet.
            <button class="seo-btn" type="button" data-t-addmissing>Add a task for each</button></div>`;
        }
        return g.fill.length ? `<div class="seo-w-tip">Today's list has room for ${plural(g.fill.length, "more task")}.
          <button class="seo-btn" type="button" data-t-topup>Fill it up</button></div>` : "";
      })()}
      ${list.length ? list.map(taskCard).join("") : `<div class="seo-empty">No tasks today. Star more priority pages, or add tasks from Up next.</div>`}`;
  }

  function nextHtml() {
    const inToday = new Set(S.day?.ids || []);
    const list = [...S.tasks.values()].filter((t) => isLive(c, t) && !inToday.has(t.id)).sort(rankOf(c));
    if (!list.length) return `<div class="seo-empty">Nothing waiting. Every priority page's plan is on today's list or done.</div>`;
    const tone = new Map((c.prRows ? c.prRows() : []).map((r) => [npath(r.path), r]));
    const byPage = new Map();
    for (const t of list) (byPage.get(npath(t.path)) || byPage.set(npath(t.path), []).get(npath(t.path))).push(t);
    return `<p class="seo-note">${plural(list.length, "task")} waiting, in the order they'll come up. Dropping pages first.</p>` +
      [...byPage.values()].map((ts) => {
        const r = tone.get(npath(ts[0].path));
        return `<div class="seo-t-group">
          <div class="seo-t-ghead"><span class="seo-star is-on">★</span><strong>${esc(titleOf(c.work, c.data, ts[0].path))}</strong>
            ${r ? `<span class="seo-pr-pill is-${r.tone}">${esc(r.label)}</span>` : ""}</div>
          ${ts.map((t) => {
            const st = stepsOf(t);
            const skipped = t.skipUntil && t.skipUntil > day;
            return `<div class="seo-t-row">
              <div style="min-width:0"><div>${t.source === "ai" ? `<span class="seo-t-ai">AI</span>` : ""}${esc(t.title)}</div>
                <div class="seo-note">${plural(st.length, "step")}${st.filter(doneish).length ? ` · ${st.filter(doneish).length} done` : ""}${
                  skipped ? ` · skipped until ${esc(fmtDay(t.skipUntil))}: ${esc(t.skipNote || "")}` : ""}</div></div>
              ${t.gain ? `<span class="seo-t-gain">≈ +${t.gain}</span>` : "<span></span>"}
              ${S.canDo && S.day ? `<button class="seo-btn" type="button" data-t-add="${t.id}">Add to today</button>` : "<span></span>"}
            </div>`;
          }).join("")}</div>`;
      }).join("");
  }

  function checkingHtml() {
    const rows = [];
    for (const t of S.tasks.values()) for (const s of stepsOf(t)) if (s.status === "ticked") rows.push({ t, s });
    if (!rows.length) return `<div class="seo-empty">Nothing waiting for the website check.</div>`;
    return `<p class="seo-note">Ticked steps are checked on the website tonight (about 9pm). Not found two nights running, they go back on the list.</p>
      <div class="seo-t-card">${rows.map(({ t, s }) => `<div class="seo-t-step is-ticked">
        <span class="seo-t-ck is-ticked">◷</span>
        <div class="seo-t-sm"><div>${esc(s.text)}</div>
          <div class="seo-note">${esc(titleOf(c.work, c.data, t.path))} · ${esc(s.byName || "")} · ${esc(when(s.at))}${s.misses ? " · not found last night" : ""}</div></div>
        <span class="seo-note seo-t-chk">${esc(CHECK[s.check?.k] || "")}</span></div>`).join("")}</div>`;
  }

  function doneHtml() {
    const list = [...S.tasks.values()].filter((t) => t.status === "done").sort((a, b) => (tsDate(b.doneAt) || 0) - (tsDate(a.doneAt) || 0));
    if (!list.length) return `<div class="seo-empty">No finished tasks yet. A task finishes when the website check confirms every step.</div>`;
    return `<div class="seo-t-card">${list.map((t) => {
      const who = [...new Set(stepsOf(t).map((s) => s.byName).filter(Boolean))];
      return `<div class="seo-t-row">
        <span class="seo-t-ck is-confirmed">✓</span>
        <div style="min-width:0"><div>${esc(t.title)}</div>
          <div class="seo-note">${esc(titleOf(c.work, c.data, t.path))} · finished ${esc(when(t.doneAt))}${who.length ? ` · by ${esc(who.join(", "))}` : ""}</div></div>
        <button class="seo-w-link" type="button" data-t-log>See the effect in the Change log</button>
      </div>`;
    }).join("")}</div>`;
  }

  // A page's comments, oldest first like a chat
  function commentsOf(p) {
    const k = npath(p);
    return (S.trail[k] || S.log).filter((l) => l.action === "comment" && npath(l.path || "") === k)
      .sort((a, b) => (tsDate(a.at)?.getTime() || 0) - (tsDate(b.at)?.getTime() || 0));
  }

  function bubble(l) {
    return `<div class="seo-t-cmt${l.by === uid() ? " is-me" : ""}">
      <div class="seo-t-cmeta"><strong>${esc(l.by === uid() ? "You" : l.byName || "Someone")}</strong>${l.role ? ` <span class="seo-note">${esc(l.role)}</span>` : ""}
        <span class="seo-note">· ${esc(when(l.at))}</span></div>
      <div class="seo-t-ctext">${esc(l.text)}</div></div>`;
  }

  function threadHtml(p) {
    const list = commentsOf(p);
    return `<div class="seo-t-thread">
      ${list.length ? list.map(bubble).join("") : `<p class="seo-note">No comments yet.</p>`}
      ${S.canDo ? `<div class="seo-t-cbox">
          <textarea class="seo-input" rows="2" maxlength="1000"
            placeholder="Write a comment, e.g. “Jasper, the doctors want this page updated before the spring promo”"></textarea>
          <div class="seo-w-acts"><button class="seo-btn on" type="button" data-t-cadd="${esc(p)}">Send</button>
            <span class="seo-note">The SEO team and admins see it. Comments can't be edited or deleted.</span></div>
          <div class="seo-t-err" data-t-cerr></div></div>` : ""}
    </div>`;
  }

  // The page's full trail, loaded once when first needed
  async function ensureTrail(p) {
    const k = npath(p);
    if (S.trail[k]) return;
    try {
      const snap = await getDocs(query(collection(db, "seo_task_log"), where("path", "==", p)));
      S.trail[k] = snap.docs.map((x) => ({ id: x.id, ...x.data() }));
    } catch (e) {
      console.warn("Trail not loaded:", e);
      S.trail[k] = S.log.filter((l) => npath(l.path || "") === k);
    }
    draw();
  }

  function trailRow(l) {
    const at = esc(when(l.at));
    if (l.action === "comment") {
      return `<div class="seo-t-cmt${l.by === uid() ? " is-me" : ""}">
        <div class="seo-t-cmeta"><strong>${esc(l.byName || "Someone")}</strong>${l.role ? ` <span class="seo-note">${esc(l.role)}</span>` : ""}
          <span class="seo-note">· ${at}</span></div>
        <div class="seo-t-ctext">${esc(l.text)}</div></div>`;
    }
    const q = (s) => `“${esc(s)}”`;
    const what = {
      priority: esc(l.note), auto: `Site health added to ${q(l.taskTitle)}: ${esc(l.note)}`, tick: `ticked ${q(l.text)}`, done: `marked done ${q(l.text)}`,
      untick: `undid the tick on ${q(l.text)}${l.note ? ": " + esc(l.note) : ""}`, confirm: `Website confirmed ${q(l.text)}`,
      missing: `Not found on the website: ${q(l.text)}`, skip: `skipped ${q(l.taskTitle)}: ${esc(l.note)}`,
      unskip: `brought back ${q(l.taskTitle)}`, add: `added ${q(l.taskTitle)} to the day's list`,
      taskdone: `Task finished: ${q(l.taskTitle)}`, 
      dismiss: `dismissed the AI task ${q(l.taskTitle)}: ${esc(l.note)}`,
      assign: `gave ${q(l.taskTitle)} ${esc(l.note)}`, unassign: `put ${q(l.taskTitle)} back in Unassigned`,
      pickup: `took ${q(l.taskTitle)} · ${esc(l.note)}`, due: `changed ${q(l.taskTitle)}: ${esc(l.note)}`,
    }[l.action] || esc(l.action);
    const system = l.by === "website" || ["confirm", "missing", "taskdone"].includes(l.action);
    return `<div class="seo-t-ev"><span class="seo-note">${at}</span> ${system ? "" : `<strong>${esc(l.byName || "Someone")}</strong> `}${what}</div>`;
  }

  function trailHtml(p) {
    const k = npath(p);
    const acts = (S.trail[k] || S.log.filter((l) => npath(l.path || "") === k))
      .filter((l) => l.action !== "comment")
      .sort((a, b) => (tsDate(b.at)?.getTime() || 0) - (tsDate(a.at)?.getTime() || 0));
    const KEY = ["priority", "auto", "taskdone", "skip", "unskip", "dismiss", "missing", "untick"];
    const shown = ui.allActs ? acts : acts.filter((l) => KEY.includes(l.action));
    return `<div class="seo-t-trail2">
      <div class="seo-t-tcol"><h4>Comments</h4>${threadHtml(p)}</div>
      <div class="seo-t-tcol">
        <div class="seo-row" style="margin:0 0 6px"><h4 style="margin:0">History</h4><span class="seo-sp"></span>
          <button class="seo-w-chip ${ui.allActs ? "is-on" : ""}" type="button" data-t-allacts>${
            ui.allActs ? "Key changes only" : `Show every tick and check (${acts.length})`}</button></div>
        ${S.trail[k] ? "" : `<p class="seo-note">Loading…</p>`}
        ${shown.length ? shown.slice(0, ui.allActs ? 200 : 40).map(trailRow).join("")
          : `<p class="seo-note">${ui.allActs ? "Nothing yet." : "No key changes yet. Priority changes, finished tasks, skips and problems show here."}</p>`}
      </div>
    </div>`;
  }
  function pagesHtml() {
    const paths = prioritySettings(c.work).paths;
    if (!paths.length) return `<div class="seo-empty">No priority pages yet. Star pages in the Pages tab or Settings → ★ Priority pages.</div>`;
    const rows = new Map((c.prRows ? c.prRows() : []).map((r) => [npath(r.path), r]));
    const seen = seenMap();
    return `<p class="seo-note">Tasks follow this order, #1 first. ${c.isAdmin ? "Drag ⋮⋮ or use the arrows to change it." : "Admins can change the order."}
        Click a page for its comments and history.</p>
      <div class="seo-t-plist">${paths.map((p, i) => {
        const k = npath(p);
        const r = rows.get(k);
        const st = [...S.tasks.values()].filter((t) => npath(t.path) === k && t.status !== "dismissed").flatMap(stepsOf);
        const d = st.filter(doneish).length, y = st.filter((s) => s.status === "ticked").length;
        const cm = S.log.filter((l) => l.action === "comment" && npath(l.path || "") === k);
        const nw = cm.filter((l) => isNew(l, seen)).length;
        const open = ui.page === k;
        return `<div class="seo-t-pp${open ? " is-open" : ""}" data-sort-key="${esc(p)}">
          <div class="seo-t-pph" data-t-page="${esc(p)}" role="button" tabindex="0" aria-expanded="${open}">
            <span class="seo-t-num is-big">${c.isAdmin ? `<span class="seo-t-grip" data-sort-grip title="Drag to change the order" aria-hidden="true">⋮⋮</span>` : ""}#${i + 1}</span>
            ${c.isAdmin ? `<span class="seo-t-move">
              <button class="seo-btn" type="button" data-t-mv="${i}|-1" title="Move up" aria-label="Move up"${i ? "" : " disabled"}>↑</button>
              <button class="seo-btn" type="button" data-t-mv="${i}|1" title="Move down" aria-label="Move down"${i < paths.length - 1 ? "" : " disabled"}>↓</button></span>` : ""}
            <div style="min-width:0"><strong class="seo-path" style="display:block">${esc(titleOf(c.work, c.data, p))}</strong>
              <span class="seo-note seo-path" style="display:block">${esc(p)}${ownerOf(c.work, p) ? ` · ${esc(ownerOf(c.work, p).name)}'s page` : ""}</span></div>
            ${r ? `<span class="seo-pr-pill is-${r.tone}">${esc(r.label)}</span>` : "<span></span>"}
            <div class="seo-t-ppbar"><div class="seo-t-hb"><i class="g" style="width:${st.length ? (d / st.length) * 100 : 0}%"></i><i class="y" style="width:${st.length ? (y / st.length) * 100 : 0}%"></i></div>
              <span class="seo-note">${d}/${st.length} steps</span></div>
            <span class="seo-t-cm${nw ? " is-new" : ""}">${nw ? `${nw} new` : cm.length ? `${cm.length} comment${cm.length === 1 ? "" : "s"}` : ""}</span>
          </div>
          ${open ? trailHtml(p) : ""}
        </div>`;
      }).join("")}</div>`;
  }

  async function openPage(p) {
    const k = npath(p);
    ui.page = ui.page === k ? "" : k;
    ui.allActs = false;
    draw();
    if (!ui.page) return;
    markSeen(k);
    ensureTrail(p);
  }

  function reviewHtml() {
    const since = addDays(day, -6);
    const recent = S.log.filter((l) => (l.day || "") >= since);
    const cnt = (...a) => recent.filter((l) => a.includes(l.action)).length;
    const waiting = [...S.tasks.values()].flatMap(stepsOf).filter((s) => s.status === "ticked").length;
    const days = Array.from({ length: 7 }, (_, i) => addDays(since, i));
    const per = days.map((d) => {
      const L = recent.filter((l) => l.day === d);
      const k = (...a) => L.filter((l) => a.includes(l.action)).length;
      return { d, g: k("confirm"), y: k("tick", "done"), r: k("skip"), m: k("missing") };
    });
    const max = Math.max(1, ...per.map((x) => x.g + x.y + x.r + x.m));
    const bar = (v, cls) => (v ? `<i class="${cls}" style="height:${(v / max) * 110}px" title="${v}"></i>` : "");

    const rows = c.prRows ? c.prRows() : [];
    const pages = rows.map((r) => {
      const st = [...S.tasks.values()].filter((t) => npath(t.path) === npath(r.path)).flatMap(stepsOf);
      const d = st.filter(doneish).length, y = st.filter((s) => s.status === "ticked").length;
      return `<div class="seo-t-prow">
        <span class="seo-path"><span class="seo-star is-on">★</span>${esc(titleOf(c.work, c.data, r.path))}</span>
        <div class="seo-t-hb"><i class="g" style="width:${st.length ? (d / st.length) * 100 : 0}%"></i><i class="y" style="width:${st.length ? (y / st.length) * 100 : 0}%"></i></div>
        <span class="seo-note">${d}/${st.length}</span>
        <span class="seo-pr-pill is-${r.tone}">${esc(r.label)}</span></div>`;
    }).join("");

    const ICON = {
      tick: ["◷", "is-y"], done: ["✓", "is-b"], untick: ["↺", ""], confirm: ["✓", "is-g"], missing: ["⚠", "is-y"], skip: ["⏭", "is-r"],
      unskip: ["↩", ""], add: ["+", ""], plan: ["☰", ""], taskdone: ["★", "is-g"], dismiss: ["✕", "is-r"],
      assign: ["→", "is-b"], unassign: ["↩", ""], pickup: ["✋", "is-b"], due: ["📅", ""],
    };
    const line = (l) => {
      const q = (s) => `“${esc(s)}”`;
      const who = esc(l.byName || "Someone");
      return {
        auto: `Site health added serious problems to ${q(l.taskTitle)}`,
        tick: `${who} ticked ${q(l.text)}`, done: `${who} marked done ${q(l.text)} (can't be checked)`,
        untick: `${who} undid the tick on ${q(l.text)}`, confirm: `Website confirmed ${q(l.text)}`,
        missing: `Not found on the website: ${q(l.text)}`, skip: `${who} skipped ${q(l.taskTitle)}`,
        unskip: `${who} brought back ${q(l.taskTitle)}`,
        add: l.taskTitle ? `${who} added ${q(l.taskTitle)} to today` : `${who} topped up today's list`,
        plan: `${who} made the day's list`, taskdone: `Task finished: ${q(l.taskTitle)}`,
        dismiss: `${who} dismissed the AI task ${q(l.taskTitle)}`,
        assign: `${who} gave ${q(l.taskTitle)} ${esc(l.note)}`, unassign: `${who} put ${q(l.taskTitle)} back in Unassigned`,
        pickup: `${who} took ${q(l.taskTitle)} · ${esc(l.note)}`, due: `${who} changed ${q(l.taskTitle)}: ${esc(l.note)}`,
      }[l.action] || esc(l.action);
    };
    const feed = S.log.slice(0, 80).map((l) => {
      const [ic, cls] = ICON[l.action] || ["•", ""];
      return `<div class="seo-t-frow"><span class="seo-t-fi ${cls}">${ic}</span>
        <div style="min-width:0">${line(l)}${l.path ? ` <span class="seo-note">· ${esc(titleOf(c.work, c.data, l.path))}</span>` : ""}
          <div class="seo-note">${esc(when(l.at))}${l.note ? " · " + esc(l.note) : ""}</div></div></div>`;
    }).join("");

    return `${isAdm ? '<div data-eod-review></div>' : ""}${teamHtml()}
      <div class="seo-t-mets">
        <div><span>Ticked this week</span><strong>${cnt("tick", "done")}</strong></div>
        <div><span>Confirmed on the website</span><strong class="is-g">${cnt("confirm")}</strong></div>
        <div><span>Checking tonight</span><strong class="is-y">${waiting}</strong></div>
        <div><span>Skipped</span><strong class="is-r">${cnt("skip")}</strong></div>
        <div><span>Not found</span><strong class="is-y">${cnt("missing")}</strong></div>
      </div>
      <div class="seo-card">
        <div class="seo-row" style="margin:0"><h3 style="margin:0">Last 7 days</h3><span class="seo-sp"></span>
          <span class="seo-note"><i class="seo-t-lg g"></i>confirmed <i class="seo-t-lg y"></i>ticked <i class="seo-t-lg r"></i>skipped <i class="seo-t-lg m"></i>not found</span></div>
        <div class="seo-t-week">${per.map((x) => `<div title="${esc(fmtDay(x.d))}: ${x.g} confirmed, ${x.y} ticked, ${x.r} skipped, ${x.m} not found">
          <div class="seo-t-stack">${bar(x.m, "m")}${bar(x.r, "r")}${bar(x.y, "y")}${bar(x.g, "g")}</div>
          <span class="seo-note">${esc(fmtDay(x.d).split(",")[0])}</span></div>`).join("")}</div>
      </div>
      <div class="seo-card"><h3>Priority pages: how far through their plans</h3>${pages || `<p class="seo-note">No priority pages yet.</p>`}</div>
      ${(() => {
        const all = [...S.tasks.values()];
        const sum = (L) => ({ n: L.length, done: L.filter((t) => t.status === "done").length, dis: L.filter((t) => t.status === "dismissed").length });
        const a = sum(all.filter((t) => t.source === "ai")), r = sum(all.filter((t) => t.source !== "ai"));
        if (!a.n) return `<div class="seo-card"><h3>AI suggestions</h3><p class="seo-note">None yet. Claude reviews a few priority pages each night (Settings → Tasks).</p></div>`;
        const pct = (x, n) => (n ? Math.round((x / n) * 100) + "%" : "—");
        const reasons = S.log.filter((l) => l.action === "dismiss").slice(0, 5);
        return `<div class="seo-card"><h3>AI suggestions vs rule-based tasks</h3>
          <table class="seo-w-mini"><thead><tr><th></th><th>Made</th><th>Finished</th><th>Dismissed</th></tr></thead><tbody>
            <tr><td><span class="seo-t-ai">AI</span> Claude</td><td>${a.n}</td><td>${a.done} (${pct(a.done, a.n)})</td><td>${a.dis} (${pct(a.dis, a.n)})</td></tr>
            <tr><td>Rule-based</td><td>${r.n}</td><td>${r.done} (${pct(r.done, r.n)})</td><td>—</td></tr></tbody></table>
          ${reasons.length ? `<p class="seo-note" style="margin-top:8px">Recent reasons for dismissing: ${reasons.map((l) => `“${esc(l.note || "")}”`).join(" · ")}</p>` : ""}
          <p class="seo-note">Each finished task has a Change log entry, which shows its effect on clicks.</p></div>`;
      })()}
      <div class="seo-card"><h3>Activity</h3>${feed || `<p class="seo-note">Nothing yet.</p>`}</div>`;
  }

   /* ---------- The board: who's doing what, and by when ---------- */
  const me = uid();
  const isAdm = !!c.isAdmin;
  // Select several on the Board (admins): give, date or prioritise many tasks at once
  const SEL = new Set();
  let selMode = false;
  const BULK = { to: "__keep", mode: "size", due: "", pri: "", why: "" };
  const picking = () => selMode && isAdm && ui.view === "board";
  const onBoard = (t) => t.status !== "done" && t.status !== "dismissed" && (isLive(c, t) || !!t.assignee);
  const nameOf = (id) => (TEAM.find((p) => p.id === id) || {}).name
    || ([...S.tasks.values()].find((t) => t.assignee === id) || {}).assigneeName || "Someone";
  // Columns: the team (you first), and anyone else who has a task
  const people = () => {
    const m = new Map(TEAM.map((p) => [p.id, p]));
    for (const t of S.tasks.values()) {
      if (onBoard(t) && t.assignee && !m.has(t.assignee)) m.set(t.assignee, { id: t.assignee, name: t.assigneeName || "Someone" });
    }
    return [...m.values()].sort((a, b) => (b.id === me) - (a.id === me) || a.name.localeCompare(b.name));
  };
  const assignable = () => { const L = people(); return !me || L.some((p) => p.id === me) ? L : [...L, { id: me, name: myName(c) || "Me" }]; };
  const AV = ["#ede9fe|#5b21b6", "#ccfbf1|#115e59", "#ffedd5|#9a3412", "#dbeafe|#1e40af", "#fce7f3|#9d174d", "#dcfce7|#166534"];
  function avatar(id, nm) {
    if (!id) return '<span class="tb-av is-none" title="Not assigned">?</span>';
    const name = nm || nameOf(id);
    const [bg, fg] = AV[parseInt(hash(id), 36) % AV.length].split("|");
    return `<span class="tb-av" style="background:${bg};color:${fg}" title="${esc(name)}">${esc(name.trim().charAt(0).toUpperCase() || "?")}</span>`;
  }
  const byDue = (a, b) => (a.due || "9999").localeCompare(b.due || "9999")
    || ((b.priority === "high") - (a.priority === "high")) || rankOf(c)(a, b);

  // Assign, unassign, change the due date or priority. Moving a date later keeps the reason.
  // The changes for one task: assign, unassign, due date, priority. Moving a date later keeps the reason.
  function changesFor(t, { to, due, priority, reason }) {
    const changes = {};
    const now = new Date().toISOString();
    if (to !== undefined && to !== (t.assignee || "")) {
      Object.assign(changes, { assignee: to, assigneeName: to ? nameOf(to) : "", assignedBy: uid(), assignedByName: myName(c), assignedAt: now });
    }
    if (due !== undefined && due !== (t.due || "")) {
      changes.due = due;
      if (t.due && due) {
        changes.dueLog = [...(Array.isArray(t.dueLog) ? t.dueLog : []),
          { from: t.due, to: due, reason: String(reason || "").slice(0, 200), by: myName(c), at: now }].slice(-30);
      }
    }
    if (priority !== undefined && priority !== (t.priority || "normal")) changes.priority = priority;
    if (!Object.keys(changes).length) return null;
    const action = "assignee" in changes ? (to ? "assign" : "unassign") : "due";
    const note = ["assignee" in changes ? (to ? `to ${nameOf(to)}` : "back to Unassigned") : "",
      "due" in changes ? `due ${due ? fmtDay(due) : "none"}` : "", changes.priority ? `${changes.priority} priority` : "",
      reason && changes.dueLog ? `reason: ${reason}` : ""].filter(Boolean).join(" · ").slice(0, 500);
    return { changes, action, note };
  }

  async function assignTask(t, opts, how) {
    const x = changesFor(t, opts);
    if (!x) return false;
    await act(c, S, t, x.changes, { action: how || x.action, note: x.note });
    setMine([...S.tasks.values()]);
    return true;
  }

  function boardCard(t, showWho) {
    const st = stepsOf(t), n = st.filter(doneish).length;
    const waiting = t.skipUntil && t.skipUntil > day;
    const seen = seenMap();
    const nw = commentsOf(t.path).filter((l) => isNew(l, seen)).length;
    const pn = priNum(c, t.path);
    const pick = picking(), on = pick && SEL.has(t.id);
    return `<div class="tb-card${ui.open === t.id ? " is-on" : ""}${t.priority === "high" ? " is-high" : ""}${pick ? " is-pick" : ""}${on ? " is-sel" : ""}"
        data-t-card="${t.id}" tabindex="0" role="${pick ? "checkbox" : "button"}"${pick ? ` aria-checked="${on}"` : ""}
        draggable="${isAdm && !pick}" aria-label="${esc(t.title || "Task")}">
      ${pick ? `<span class="tb-ck" aria-hidden="true">${on ? "✓" : ""}</span>` : ""}
      <div class="tb-pg">${pn ? `<b>#${pn}</b> ` : ""}${esc(titleOf(c.work, c.data, t.path))}</div>
      <div class="tb-tt">${t.source === "ai" ? '<span class="seo-t-ai">AI</span>' : ""}${esc(t.title || "Task")}</div>
      <div class="tb-bar"><i style="width:${st.length ? (n / st.length) * 100 : 0}%"></i></div>
      <div class="tb-foot">${waiting ? `<span class="tb-due is-wait">Waiting until ${esc(fmtDay(t.skipUntil))}</span>` : dueChip(t)}
        <span class="seo-sp"></span>${nw ? '<span class="tb-cm" title="New comment">💬</span>' : ""}
        <span class="seo-note">${n}/${st.length}</span>${showWho ? avatar(t.assignee, t.assigneeName) : ""}</div>
      ${!pick && !t.assignee && S.canDo && t.status !== "done" ? `<button class="tb-take" type="button" data-t-take="${t.id}">Take it · due ${esc(fmtDay(t.due || defaultDue(t)))}</button>` : ""}
    </div>`;
  }

  
    function bulkHtml(live) {
    if (!picking()) return "";
    for (const id of [...SEL]) { const t = S.tasks.get(id); if (!t || !onBoard(t)) SEL.delete(id); }
    const un = live.filter((t) => !t.assignee);
    const n = SEL.size;
    const sel = (k, v) => (BULK[k] === v ? " selected" : "");
    const hasDue = [...SEL].some((id) => S.tasks.get(id)?.due);
    return `<div class="tb-bulk" role="region" aria-label="Change several tasks">
      <div class="tb-bulk-row">
        <strong>${n ? `${plural(n, "task")} selected` : "Tap tasks to select them"}</strong>
        ${un.some((t) => !SEL.has(t.id)) ? `<button class="seo-btn" type="button" data-tb-all>Select all unassigned (${un.length})</button>` : ""}
        ${n ? `<button class="seo-btn" type="button" data-tb-none>Clear</button>` : ""}
        <span class="seo-sp"></span>
        <button class="seo-btn" type="button" data-tb-exit>Done</button>
      </div>
      ${n ? `<div class="tb-bulk-row">
        <label>Give to<select class="seo-input" data-tb="to">
          <option value="__keep"${sel("to", "__keep")}>Keep who has them</option>
          <option value=""${sel("to", "")}>Unassigned</option>
          ${assignable().map((p) => `<option value="${esc(p.id)}"${sel("to", p.id)}>${esc(p.id === me ? `${p.name} (you)` : p.name)}</option>`).join("")}</select></label>
        <label>Due<select class="seo-input" data-tb="mode">
          <option value="size"${sel("mode", "size")}>By size if none set (Quick 2 days, Medium 5, Bigger 10)</option>
          <option value="date"${sel("mode", "date")}>One date for all</option></select></label>
        ${BULK.mode === "date" ? `<input class="seo-input" type="date" data-tb="due" min="${day}" value="${esc(BULK.due)}" aria-label="Due date">` : ""}
        <label>Priority<select class="seo-input" data-tb="pri">
          <option value=""${sel("pri", "")}>Keep</option>
          ${[["high", "High"], ["normal", "Normal"], ["low", "Low"]].map(([v, l]) => `<option value="${v}"${sel("pri", v)}>${l}</option>`).join("")}</select></label>
        ${BULK.mode === "date" && hasDue ? `<label>Why later?<input class="seo-input" data-tb="why" maxlength="200" value="${esc(BULK.why)}"
          placeholder="Only needed if a date moves later"></label>` : ""}
        <button class="seo-btn on" type="button" data-tb-apply>Apply to ${plural(n, "task")}</button>
        <div class="seo-t-err" data-tb-err></div>
      </div>` : ""}
    </div>`;
  }

  // What would change on each selected task (tasks with nothing to change are left out)
  function bulkPlan() {
    const to = BULK.to === "__keep" ? undefined : BULK.to;
    return [...SEL].map((id) => S.tasks.get(id)).filter((t) => t && onBoard(t)).map((t) => {
      const who = to === undefined ? t.assignee || "" : to;
      const due = to === "" ? "" : !who ? undefined : BULK.mode === "date" ? BULK.due : t.due || (to !== undefined && to !== (t.assignee || "") ? defaultDue(t) : "");
      return { t, x: changesFor(t, { to, due, priority: BULK.pri || undefined, reason: BULK.why.trim() }) };
    }).filter((p) => p.x);
  }

  async function bulkApply(btn) {
    const err = wrap.querySelector("[data-tb-err]");
    const say = (m) => { if (err) err.textContent = m; };
    if (BULK.mode === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(BULK.due)) { say("Choose the due date."); return; }
    const plan = bulkPlan();
    if (!plan.length) { say("Nothing would change. Choose who to give them to, a date or a priority."); return; }
    if (plan.some(({ t, x }) => t.due && x.changes.due && x.changes.due > t.due) && BULK.why.trim().length < 3) {
      say("Some of these move to a later date. Add a short reason."); return;
    }
    const to = BULK.to === "__keep" ? null : BULK.to;
    const yes = await askConfirm({ title: `Change ${plural(plan.length, "task")}?`, ok: "✓ Yes, change them",
      body: `<ul class="seo-fx-mlist">
        ${to === null ? "" : `<li>${to ? `Given to <b>${esc(nameOf(to))}</b>` : "Back to <b>Unassigned</b> (due dates cleared)"}</li>`}
        ${to !== "" ? `<li>Due: ${BULK.mode === "date" ? `<b>${esc(fmtDay(BULK.due))}</b> for all` : "by size, unless a date is already set"}</li>` : ""}
        ${BULK.pri ? `<li>Priority: <b>${esc(BULK.pri)}</b></li>` : ""}
        <li>Each one is logged, as if done one at a time.</li></ul>` });
    if (!yes) return;
    btn.disabled = true;
    say("");
    let done = 0;
    try {
      for (let i = 0; i < plan.length; i += 200) {   // 2 writes a task, and a batch takes up to 500
        const part = plan.slice(i, i + 200);
        const b = writeBatch(db);
        const logs = part.map(({ t, x }) => {
          b.update(doc(db, "seo_tasks", t.id), { ...x.changes, updatedAt: serverTimestamp() });
          const entry = { taskId: t.id, path: t.path, taskTitle: t.title, stepId: "", text: "", action: x.action,
            note: `${x.note} · several at once`.slice(0, 500), by: uid(), byName: myName(c), role: roleOf(c), day: todayPerth(), at: serverTimestamp() };
          b.set(doc(collection(db, "seo_task_log")), entry);
          return entry;
        });
        await b.commit();
        part.forEach(({ t, x }) => { applyLocal(t, x.changes); SEL.delete(t.id); });
        logs.forEach((l) => S.log.unshift({ ...l, at: new Date() }));
        done += part.length;
      }
      BULK.why = "";
      toast(`${plural(done, "task")} changed`);
    } catch (e2) {
      console.error("Changing several tasks failed:", e2);
      toast(`${done ? `${plural(done, "task")} changed, then it stopped: ` : ""}${errMsg(e2)}`, true);
    }
    setMine([...S.tasks.values()]);
    draw();
  }


  function boardTop(live) {
    const since = addDays(day, -6);
    const box = (cls, l, n) => `<div class="tb-met ${cls}"><span>${l}</span><strong>${n}</strong></div>`;
    return `<div class="tb-mets">
      ${box("is-late", "Overdue", live.filter((t) => t.assignee && daysLeft(t.due) < 0).length)}
      ${box("is-today", "Due today", live.filter((t) => t.assignee && daysLeft(t.due) === 0).length)}
      ${box("", "Steps checking tonight", [...S.tasks.values()].flatMap(stepsOf).filter((s) => s.status === "ticked").length)}
      ${box("is-done", "Done this week", [...S.tasks.values()].filter((t) => t.status === "done" && perthDay(t.doneAt) >= since).length)}</div>`;
  }

  function col(head, sub, list, o = {}) {
    return `<div class="tb-col${o.me ? " is-me" : ""}"${o.id !== undefined ? ` data-t-col="${esc(o.id)}"` : ""}>
      <div class="tb-colh">${head}</div><div class="tb-cols${o.warn ? " is-late" : ""}">${sub}</div>
      <div class="tb-list">${list.map((t) => boardCard(t, o.who)).join("") || `<p class="tb-empty">${o.empty || "Nothing here."}</p>`}</div>${o.more || ""}</div>`;
  }

  // Someone else's page: a warning before changing it, and a note on steps that touch it
  function ownWarn(path) {
    const o = ownerOf(c.work, path);
    return o && o.id !== me ? `<div class="seo-fx-err"><span>⚠</span><div>This is ${esc(o.name)}'s page. Check with them before changing it.</div></div>` : "";
  }
  function otherOwner(t, s) {
    const p = s.check?.page;
    const o = p && npath(p) !== npath(t.path) ? ownerOf(c.work, p) : null;
    return o && o.id !== t.assignee ? `<div class="seo-note">This step changes ${esc(o.name)}'s page.</div>` : "";
  }
  // Tasks with no date: the first 5, and a button for the rest
  function cutUndated(L, id) {
    const rest = L.filter((t) => !t.due).slice(5);
    if (!rest.length || ui.allUn === id) return { list: L, more: "" };
    return { list: L.filter((t) => !rest.includes(t)),
      more: `<button class="seo-btn tb-more" type="button" data-t-und="${esc(id)}">Show ${rest.length} more with no date</button>` };
  }

  function boardHtml() {
    const live = [...S.tasks.values()].filter(onBoard);
    const un = live.filter((t) => !t.assignee).sort(rankOf(c));
    const shown = un.slice(0, ui.unN || 12);
    let h = col("<strong>Unassigned</strong>", `${un.length} waiting · priority pages first`, shown, {
      id: "", empty: "Every task has someone on it.",
      more: un.length > shown.length ? `<button class="seo-btn tb-more" type="button" data-t-more>Show ${Math.min(12, un.length - shown.length)} more</button>` : "",
    });
    for (const p of people()) {
      const L = live.filter((t) => t.assignee === p.id).sort(byDue);
      const late = L.filter((t) => daysLeft(t.due) < 0).length;
      h += col(`${avatar(p.id, p.name)}<strong>${esc(p.id === me ? "You" : p.name)}</strong>`,
        `${plural(L.length, "task")}${late ? ` · ${late} overdue` : ""}`, cutUndated(L, p.id).list,
        { id: p.id, more: cutUndated(L, p.id).more, warn: late, me: p.id === me, empty: isAdm ? "Drag a task here, or open one and choose them." : "No tasks yet." });
    }
    const tools = isAdm && !selMode ? `<div class="tb-tools"><button class="seo-btn" type="button" data-tb-start>☑ Select several</button></div>` : "";
    return `${boardTop(live)}${tools}<div class="tb-board">${h}</div>${bulkHtml(live)}`;
  }

  function mineHtml() {
    const L = [...S.tasks.values()].filter((t) => onBoard(t) && t.assignee === me).sort(byDue);
    const un = [...S.tasks.values()].filter((t) => onBoard(t) && !t.assignee).length;
    if (!L.length) {
      return `<div class="seo-empty">Nothing on your list.${S.canDo && un
        ? ` <button class="seo-btn" type="button" data-t-view="board">Pick up a task (${un} waiting)</button>` : ""}</div>`;
    }
    const G = [["Overdue", (t) => daysLeft(t.due) < 0, "is-late"], ["Due today", (t) => daysLeft(t.due) === 0, "is-today"],
      ["This week", (t) => { const n = daysLeft(t.due); return n > 0 && n <= 7; }, ""], ["Later", (t) => daysLeft(t.due) > 7, ""],
      ["No due date", (t) => !t.due, ""]];
    return G.map(([label, f, cls]) => {
      const list = L.filter(f);
      return list.length ? `<h3 class="tb-gh ${cls}">${label} <span class="seo-note">${list.length}</span></h3>
        <div class="tb-grid">${cutUndated(list, "mine").list.map((t) => boardCard(t, false)).join("")}</div>${cutUndated(list, "mine").more}` : "";
    }).join("");
  }

  function statusHtml() {
    const since = addDays(day, -6);
    const all = [...S.tasks.values()].filter((t) => (onBoard(t) && t.assignee) || (t.status === "done" && perthDay(t.doneAt) >= since));
    return `<div class="tb-board">${[["todo", "To do", ""], ["doing", "Doing", ""], ["checking", "Checking tonight", "Website check about 9pm"],
      ["done", "Done this week", ""]].map(([k, l, sub]) => {
      const L = all.filter((t) => stageOf(t) === k).sort(byDue);
      return col(`<strong>${l}</strong>`, sub || plural(L.length, "task"), L.slice(0, 40), { who: true });
    }).join("")}</div>`;
  }

  // Review: open, overdue and finished on time, per person (last 30 days)
  function teamHtml() {
    const since = addDays(day, -29);
    const rows = people().map((p) => {
      const L = [...S.tasks.values()].filter((t) => t.assignee === p.id);
      const done = L.filter((t) => t.status === "done" && perthDay(t.doneAt) >= since);
      const onTime = done.filter((t) => !t.due || perthDay(t.doneAt) <= t.due).length;
      return { p, open: L.filter(onBoard).length, late: L.filter((t) => onBoard(t) && daysLeft(t.due) < 0).length,
        done: done.length, pct: done.length ? Math.round((onTime / done.length) * 100) : null };
    });
    if (!rows.length) return "";
    return `<div class="seo-card"><h3>Who's doing what <small class="seo-note">done in the last 30 days</small></h3>
      <table class="seo-w-mini"><thead><tr><th>Person</th><th>Open</th><th>Overdue</th><th>Done</th><th>On time</th></tr></thead><tbody>${
      rows.map((r) => `<tr><td>${avatar(r.p.id, r.p.name)} ${esc(r.p.name)}</td><td>${r.open}</td><td>${r.late ? `<b class="tb-late">${r.late}</b>` : "0"}</td>
        <td>${r.done}</td><td>${r.pct == null ? "—" : r.pct + "%"}</td></tr>`).join("")}</tbody></table>
      <p class="seo-note">A task is done when tonight's website check confirms every step. On time: done on or before its due date.</p></div>`;
  }

  // The open card: who has it, when it's due, then its steps, comments and buttons
  function drawerHtml() {
    const t = ui.open && S.tasks.get(ui.open);
    if (!t) return "";
    const box = isAdm ? `<div class="tb-assign">
        <label>Assigned to<select class="seo-input" data-ta="to"><option value="">Unassigned</option>${assignable().map((p) =>
          `<option value="${esc(p.id)}"${p.id === t.assignee ? " selected" : ""}>${esc(p.id === me ? `${p.name} (you)` : p.name)}</option>`).join("")}</select></label>
        <label>Due date<input class="seo-input" type="date" data-ta="due" value="${esc(t.due || "")}"></label>
        <label>Priority<select class="seo-input" data-ta="pri">${[["high", "High"], ["normal", "Normal"], ["low", "Low"]].map(([v, l]) =>
          `<option value="${v}"${(t.priority || "normal") === v ? " selected" : ""}>${l}</option>`).join("")}</select></label>
        <label data-ta-whybox hidden>Why later?<input class="seo-input" data-ta="why" maxlength="200" placeholder="Waiting for Dr Teh to check the wording"></label>
        <button class="seo-btn on" type="button" data-t-asave="${t.id}">Save</button>
        <div class="seo-t-err" data-ta-err></div>
        <small class="seo-note" style="flex-basis:100%">No due date chosen: it's set from the task's size (Quick 2 days, Medium 5, Bigger 10).</small></div>`
      : `<div class="tb-assign is-ro">${t.assignee ? `${avatar(t.assignee, t.assigneeName)}<strong>${esc(t.assignee === me ? "Yours" : t.assigneeName || "Someone")}</strong>` : '<span class="seo-note">Not assigned yet.</span>'}
          ${dueChip(t)}${t.assignedByName ? `<span class="seo-note">Assigned by ${esc(t.assignedByName)}${t.assignedAt ? ` · ${esc(when(t.assignedAt))}` : ""}</span>` : ""}
          ${!t.assignee && S.canDo ? `<button class="seo-btn on" type="button" data-t-take="${t.id}">Take it · due ${esc(fmtDay(t.due || defaultDue(t)))}</button>` : ""}
          ${t.assignee === me && t.due ? '<span class="seo-note" style="flex-basis:100%">Need more time? Add a comment and an Admin can move the date.</span>' : ""}</div>`;
    const dl = (Array.isArray(t.dueLog) ? t.dueLog : []).slice().reverse();
    return `<div class="tb-dback" data-t-close></div>
      <aside class="tb-drawer" role="dialog" aria-label="${esc(t.title || "Task")}">
        <div class="tb-dhead"><span class="seo-sp"></span><button class="seo-btn" type="button" data-t-close>✕ Close</button></div>
        ${box}
        ${dl.length ? `<details class="tb-dlog"><summary>Due date moved ${plural(dl.length, "time")}</summary><ul>${dl.map((x) =>
          `<li>${esc(fmtDay(x.from))} → ${esc(fmtDay(x.to))}${x.reason ? `: ${esc(x.reason)}` : ""} <span class="seo-note">· ${esc(x.by || "")} · ${esc(when(x.at))}</span></li>`).join("")}</ul></details>` : ""}
        ${taskCard(t)}
      </aside>`;
  }
  let EOD_EL = null;   // the End of Day review, kept across redraws
  function draw() {
    const dr = wrap.querySelector(".tb-drawer");
    const keepTop = dr ? dr.scrollTop : 0;
    const all = [...S.tasks.values()];
    const mine = all.filter((t) => onBoard(t) && t.assignee === me);
    const mineLate = mine.filter((t) => daysLeft(t.due) < 0).length;
    const seen = seenMap();
    const newCm = S.log.filter((l) => isNew(l, seen) && isPri(c, l.path || "")).length;
    if (!ui.view || ["today", "next", "checking"].includes(ui.view)) ui.view = isAdm || !mine.length ? "board" : "mine";
    const num = (v, late) => (v != null ? ` <span class="seo-w-n${late ? " is-late" : ""}">${v}</span>` : "");
    const tabs = [["board", "Board"], ["mine", "My tasks", mine.length, mineLate], ["status", "By status"],
      ["pages", newCm ? `★ Pages <span class="seo-t-dot">${newCm} new</span>` : "★ Pages"],
      ["done", "Done", all.filter((t) => t.status === "done").length], ["review", "Review"], ["ideas", "All ideas"]];
    const help = {
      board: isAdm ? "Drag a task onto someone, open it to choose who and set the due date, or Select several to change many at once."
        : "Take a task from Unassigned when you're ready for more. Tick each step as you go: tonight's website check confirms it.",
      mine: "Your tasks, soonest first. Tick each step as you go: tonight's website check confirms it.",
      status: "Assigned tasks, by where they're up to.",
    }[ui.view];
    wrap.innerHTML = `
      <div class="seo-row seo-t-head">
        <h2 style="margin:0;font-size:18px">SEO tasks</h2><span class="seo-note">${esc(fmtDay(day))}</span><span class="seo-sp"></span>
        ${tabs.map(([k, l, v, late]) => `<button class="seo-w-stab ${ui.view === k ? "is-on" : ""}" type="button" data-t-view="${k}">${l}${num(v, late)}</button>`).join("")}
      </div>
      ${help ? `<p class="seo-note tb-help">${esc(help)}</p>` : ""}
      <div data-t-body>${ui.view === "board" ? boardHtml() : ui.view === "mine" ? mineHtml() : ui.view === "status" ? statusHtml()
        : ui.view === "pages" ? pagesHtml() : ui.view === "done" ? doneHtml() : ui.view === "review" ? reviewHtml() : ""}</div>
      ${drawerHtml()}`;
    if (ui.view === "ideas") {
      const box = wrap.querySelector("[data-t-body]");
      box.innerHTML = `<p class="seo-note">Every opportunity from the search data, including pages that aren't priority pages. Star a page to turn its ideas into tasks.</p><div></div>`;
      renderOppsInto(box.lastElementChild, c);
    }
    const eodBox = ui.view === "review" && wrap.querySelector("[data-eod-review]");
    if (eodBox) {
      if (!EOD_EL) { EOD_EL = document.createElement("div"); mountSeoEodReview(EOD_EL, { day: ui.eodDay || undefined }); }
      eodBox.replaceWith(EOD_EL);
    }
    const dr2 = wrap.querySelector(".tb-drawer");
    if (dr2 && keepTop) dr2.scrollTop = keepTop;
  }

  // Admins: drag a card onto someone's column (or back to Unassigned)
  if (isAdm) {
    wrap.addEventListener("dragstart", (e) => {
      const cd = e.target.closest && e.target.closest("[data-t-card]");
      if (!cd) return;
      e.dataTransfer.setData("text/plain", cd.dataset.tCard);
      e.dataTransfer.effectAllowed = "move";
      cd.classList.add("is-drag");
    });
    wrap.addEventListener("dragend", () => wrap.querySelectorAll(".is-drag, .is-drop").forEach((x) => x.classList.remove("is-drag", "is-drop")));
    wrap.addEventListener("dragover", (e) => {
      const cl = e.target.closest && e.target.closest("[data-t-col]");
      if (!cl) return;
      e.preventDefault();
      wrap.querySelectorAll(".tb-col.is-drop").forEach((x) => { if (x !== cl) x.classList.remove("is-drop"); });
      cl.classList.add("is-drop");
    });
    wrap.addEventListener("drop", async (e) => {
      const cl = e.target.closest && e.target.closest("[data-t-col]");
      if (!cl) return;
      e.preventDefault();
      const t = S.tasks.get(e.dataTransfer.getData("text/plain"));
      const to = cl.dataset.tCol;
      if (!t || to === (t.assignee || "")) { draw(); return; }
      try {
        await assignTask(t, { to, due: to ? t.due || defaultDue(t) : "" });
        toast(to ? `Given to ${nameOf(to)}, due ${fmtDay(t.due)}` : "Back in Unassigned");
      } catch (e2) { toast(errMsg(e2), true); }
      draw();
    });
  }

  // Moving a due date later shows the "Why later?" box
  wrap.addEventListener("input", (e) => {
    if (!e.target.dataset || e.target.dataset.ta !== "due") return;
    const t = S.tasks.get(ui.open);
    const why = e.target.closest(".tb-assign")?.querySelector("[data-ta-whybox]");
    if (why) why.hidden = !(t && t.due && e.target.value && e.target.value > t.due);
  });


  wrap.addEventListener("click", async (e) => {
    if (await applyClick(e)) return;   // titles and descriptions
    if (await contentClick(e, c, ui, draw)) { await tickApplied(); return; }   // alt text, spelling, grammar and wording
    // The board: close the open card, or open a card (not when a button inside it was pressed)
    if (e.target.closest("[data-t-close]")) { ui.open = ""; draw(); return; }
    // Select several (Board, admins)
    const tb = e.target.closest("[data-tb-start],[data-tb-exit],[data-tb-all],[data-tb-none],[data-tb-apply]");
    if (tb) {
      const k = tb.dataset;
      if (k.tbApply !== undefined) { await bulkApply(tb); return; }
      if (k.tbStart !== undefined) { selMode = true; ui.open = ""; }
      else if (k.tbExit !== undefined) { selMode = false; SEL.clear(); }
      else if (k.tbNone !== undefined) SEL.clear();
      else if (k.tbAll !== undefined) {
        const un = [...S.tasks.values()].filter((t) => onBoard(t) && !t.assignee);
        un.forEach((t) => SEL.add(t.id));
        ui.unN = Math.max(ui.unN || 12, un.length);   // show them all, so you can see what's selected
      }
      draw();
      return;
    }
    const cardEl = e.target.closest("[data-t-card]");
    const inner = e.target.closest("button, a, input, select, textarea, summary, label");
    if (cardEl && picking()) {   // selecting: a tap ticks the card instead of opening it
      const id = cardEl.dataset.tCard;
      if (SEL.has(id)) SEL.delete(id); else SEL.add(id);
      draw();
      return;
    }
    if (cardEl && !(inner && cardEl.contains(inner))) { ui.open = cardEl.dataset.tCard; ui.skip = ""; ui.thread = ""; draw(); return; }
    const t0 = e.target.closest("button");
    if (!t0) {
      const ph = e.target.closest("[data-t-page]");
      if (ph) openPage(ph.dataset.tPage);
      return;
    }
    if (t0.dataset.open !== undefined) return;   // seo.js opens the page panel
    const d = t0.dataset;
    if (d.tUnd !== undefined) { ui.allUn = d.tUnd; draw(); return; }
    if (d.tMore !== undefined) { ui.unN = (ui.unN || 12) + 12; draw(); return; }
    if (d.tTake) {
      const t = S.tasks.get(d.tTake);
      if (!t || !S.canDo) return;
      if (t.assignee) { toast(`${t.assigneeName || "Someone"} already has this one.`, true); return; }
      t0.disabled = true;
      try {
        await assignTask(t, { to: me, due: t.due || defaultDue(t) }, "pickup");
        toast(`It's yours. Due ${fmtDay(t.due)}.`);
        draw();
      } catch (e2) {
        t0.disabled = false;
        toast(/permission/i.test(e2?.message || "") ? "Someone else has just taken it. Press Refresh." : errMsg(e2), true);
      }
      return;
    }
    if (d.tAsave) {
      const t = S.tasks.get(d.tAsave);
      const box = t0.closest(".tb-assign");
      if (!t || !box || !isAdm) return;
      const v = (k) => (box.querySelector(`[data-ta="${k}"]`) || {}).value || "";
      const to = v("to"), pick = v("due"), why = v("why").trim();
      const err = box.querySelector("[data-ta-err]");
      if (pick && !/^\d{4}-\d{2}-\d{2}$/.test(pick)) { err.textContent = "Choose a date."; return; }
      if (t.due && pick && pick > t.due && why.length < 3) {
        box.querySelector("[data-ta-whybox]").hidden = false;
        err.textContent = "Moving the date later needs a short reason.";
        return;
      }
      t0.disabled = true;
      try {
        const done = await assignTask(t, { to, due: !to ? "" : pick || (!t.due && to === (t.assignee || "") ? "" : defaultDue(t)), priority: v("pri") || "normal", reason: why });
        toast(done ? "Saved" : "Nothing changed");
        draw();
      } catch (e2) { t0.disabled = false; err.textContent = errMsg(e2); }
      return;
    }
    if (d.tNow) {
      const t = S.tasks.get(d.tNow);
      if (t) {
        await checkNow([...new Map(stepsOf(t).filter((s) => !doneish(s) && s.check?.k !== "manual")
          .map((s) => [npath(s.check?.page || t.path), s.check?.page || t.path])).values()]);
      }
      return;
    }
    if (d.tCmts) { ui.view = "pages"; ui.page = ""; ui.thread = ""; openPage(d.tCmts); return; }
    if (d.tAllacts !== undefined) { ui.allActs = !ui.allActs; draw(); return; }
    if (d.tThread) {
      const t = S.tasks.get(d.tThread);
      ui.thread = ui.thread === d.tThread ? "" : d.tThread;
      draw();
      if (ui.thread && t) {
        markSeen(npath(t.path));
        ensureTrail(t.path);
        wrap.querySelector(`[data-t-thread="${d.tThread}"]`)?.closest(".seo-t-card")?.querySelector(".seo-t-cbox textarea")?.focus();
      }
      return;
    }

    if (d.tMv) {
      if (!c.isAdmin) { toast("Only admins can change the order.", true); return; }
      const [i, dir] = d.tMv.split("|").map(Number);
      const paths = prioritySettings(c.work).paths.slice();
      const j = i + dir;
      if (j < 0 || j >= paths.length) return;
      [paths[i], paths[j]] = [paths[j], paths[i]];
      t0.disabled = true;
      await saveOrder(paths, i, j);
      return;
    }

    if (d.tCadd) {
      if (!S.canDo) { toast("Only the SEO team and admins can comment.", true); return; }
      const cbox = t0.closest(".seo-t-cbox");
      const txt = (cbox?.querySelector("textarea")?.value || "").trim();
      if (txt.length < 2) { const er = cbox?.querySelector("[data-t-cerr]"); if (er) er.textContent = "Write a comment first."; return; }
      t0.disabled = true;
      try {
        const entry = { taskId: "", path: d.tCadd, taskTitle: "", stepId: "", text: txt.slice(0, 1000), note: "",
          action: "comment", by: uid(), byName: myName(c), role: roleOf(c), day, at: serverTimestamp() };
        const b = writeBatch(db);
        b.set(doc(collection(db, "seo_task_log")), entry);
        await b.commit();
        const local = { ...entry, at: new Date() };
        S.log.unshift(local);
        const k = npath(d.tCadd);
        (S.trail[k] || (S.trail[k] = [])).unshift(local);
        markSeen(k);
        toast("Comment added");
        draw();
      } catch (e2) { t0.disabled = false; toast(errMsg(e2), true); }
      return;
    }
    if (d.tView) { ui.view = d.tView; ui.skip = ""; draw(); return; }
    if (d.tLog !== undefined) { c.setTab("log"); return; }
    if (d.tCopy) {
      const t = S.tasks.get(d.tCopy);
      const txt = [`${t.title} — ${titleOf(c.work, c.data, t.path)}`, `Page: ${t.path}`, ""]
        .concat(stepsOf(t).filter((s) => !doneish(s)).map((s, i) => `${i + 1}. ${s.text}${s.detail ? `\n   ${s.detail}` : ""}`)).join("\n");
      const ok = await copyText(txt);
      toast(ok ? "Brief copied" : "Couldn't copy", !ok);
      return;
    }
    if (!S.canDo && (d.tCk || d.tSkip || d.tAdd || d.tUnskip || d.tAddmissing !== undefined || d.tTopup !== undefined)) {
      toast("Only the SEO team and admins can change tasks.", true); return;
    }

    if (d.tAddmissing !== undefined || d.tTopup !== undefined) {
      const g = todayGaps();
      const add = (d.tTopup !== undefined ? g.fill : g.missing).map((t) => t.id).slice(0, Math.max(0, 40 - (S.day.ids || []).length));
      if (!add.length) return;
      const note = `${plural(add.length, "task")} added: ${add.map((id) => S.tasks.get(id)?.title || "").join(", ")}`.slice(0, 500);
      t0.disabled = true;
      try {
        const b = writeBatch(db);
        b.update(doc(db, "seo_task_days", day), { ids: arrayUnion(...add) });
        b.set(doc(collection(db, "seo_task_log")), { taskId: "", path: "", taskTitle: "", stepId: "", text: "", action: "add", note,
          by: uid(), byName: myName(c), role: roleOf(c), day, at: serverTimestamp() });
        await b.commit();
        S.day.ids = [...(S.day.ids || []), ...add];
        S.log.unshift({ action: "add", note, byName: myName(c), at: new Date(), day });
        toast(`Added ${plural(add.length, "task")} to today`);
        draw();
      } catch (e2) { t0.disabled = false; toast(errMsg(e2), true); }
      return;
    }

    if (d.tCk) {
      const [taskId, stepId] = d.tCk.split("|");
      const t = S.tasks.get(taskId), s = t?.steps[stepId];
      if (!s) return;
      if (s.status === "confirmed") { toast("Confirmed on the website, so it stays done."); return; }
      const P = `steps.${stepId}.`;
      t0.disabled = true;
      try {
        if (s.status === "todo" || !s.status) {
          const manual = s.check?.k === "manual";
          await act(c, S, t, { [P + "status"]: manual ? "done" : "ticked", [P + "by"]: uid(), [P + "byName"]: myName(c),
            [P + "at"]: new Date().toISOString(), [P + "misses"]: 0, [P + "missing"]: false },
            { action: manual ? "done" : "tick", stepId, text: s.text });
          toast(manual ? "Marked done" : "Ticked. Checked on the website tonight.");
        } else {
          const note = prompt(`Undo the tick on “${s.text}”? This is logged. Reason (optional):`, "");
          if (note === null) { t0.disabled = false; return; }
          await act(c, S, t, { [P + "status"]: "todo", [P + "by"]: "", [P + "byName"]: "", [P + "at"]: "" },
            { action: "untick", stepId, text: s.text, note: note.trim().slice(0, 300) });
        }
        draw();
      } catch (err) { t0.disabled = false; toast(errMsg(err), true); }
      return;
    }
    if (d.tDismiss) {
      if (!S.canDo) { toast("Only the SEO team and admins can change tasks.", true); return; }
      const t = S.tasks.get(d.tDismiss);
      const why = prompt(`Dismiss “${t.title}”? Claude is told the reason next time. Why?`, "");
      if (why === null) return;
      if (why.trim().length < 3) { toast("Add a short reason.", true); return; }
      t0.disabled = true;
      try {
        await act(c, S, t, { status: "dismissed", dismissNote: why.trim().slice(0, 300), dismissBy: uid(), dismissByName: myName(c),
          dismissAt: new Date().toISOString() }, { action: "dismiss", note: why.trim().slice(0, 300) });
        toast("Dismissed");
        draw();
      } catch (e2) { t0.disabled = false; toast(errMsg(e2), true); }
      return;
    }
    if (d.tSkip) { ui.skip = d.tSkip; draw(); wrap.querySelector("[data-t-why]")?.focus(); return; }
    if (d.tSkipno !== undefined) { ui.skip = ""; draw(); return; }
    if (d.tSkipok) {
      const t = S.tasks.get(d.tSkipok);
      const why = wrap.querySelector("[data-t-why]").value.trim();
      const until = wrap.querySelector("[data-t-until]").value;
      const err = wrap.querySelector("[data-t-err]");
      if (!why) { err.textContent = "Add a reason first."; return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until <= day) { err.textContent = "Choose a day after today."; return; }
      t0.disabled = true;
      try {
        await act(c, S, t, { skipUntil: until, skipNote: why.slice(0, 300), skipBy: uid(), skipByName: myName(c), skipAt: new Date().toISOString() },
          { action: "skip", note: `${why.slice(0, 300)} · back ${fmtDay(until)}` });
        ui.skip = "";
        toast(`Skipped until ${fmtDay(until)}`);
        draw();
      } catch (e2) { t0.disabled = false; toast(errMsg(e2), true); }
      return;
    }
    if (d.tUnskip) {
      const t = S.tasks.get(d.tUnskip);
      t0.disabled = true;
      try { await act(c, S, t, { skipUntil: "", skipNote: "" }, { action: "unskip" }); draw(); }
      catch (e2) { t0.disabled = false; toast(errMsg(e2), true); }
      return;
    }
    if (d.tAdd) {
      const t = S.tasks.get(d.tAdd);
      t0.disabled = true;
      try {
        const b = writeBatch(db);
        b.update(doc(db, "seo_task_days", day), { ids: arrayUnion(t.id) });
        b.set(doc(collection(db, "seo_task_log")), { taskId: t.id, path: t.path, taskTitle: t.title, stepId: "", text: "", note: "",
          action: "add", by: uid(), byName: myName(c), role: roleOf(c), day, at: serverTimestamp() });
        if (t.skipUntil) b.update(doc(db, "seo_tasks", t.id), { skipUntil: "", skipNote: "", updatedAt: serverTimestamp() });
        await b.commit();
        S.day.ids = [...(S.day.ids || []), t.id];
        t.skipUntil = "";
        S.log.unshift({ taskId: t.id, path: t.path, taskTitle: t.title, action: "add", byName: myName(c), at: new Date(), day });
        toast("Added to today");
        draw();
      } catch (e2) { t0.disabled = false; toast(errMsg(e2), true); }
    }
  });

  // Save a new priority order, and log the page that moved in its trail
  async function saveOrder(paths, from, to) {
    try {
      const b = writeBatch(db);
      b.set(doc(db, "seo_settings", "main"), { keyPages: paths, updatedBy: uid(), updatedAt: serverTimestamp() }, { merge: true });
      const entry = { taskId: "", path: paths[to], taskTitle: "", stepId: "", text: "", note: `moved to #${to + 1} (was #${from + 1})`,
        action: "priority", by: uid(), byName: myName(c), role: roleOf(c), day, at: serverTimestamp() };
      b.set(doc(collection(db, "seo_task_log")), entry);
      await b.commit();
      c.work.settings = { ...(c.work.settings || {}), keyPages: paths };
      const local = { ...entry, at: new Date() };
      S.log.unshift(local);
      if (S.trail[npath(paths[to])]) S.trail[npath(paths[to])].unshift(local);
    } catch (e2) { toast(errMsg(e2), true); }
    draw();
  }

  makeSortable(wrap, (keys, from, to) => { if (c.isAdmin) saveOrder(keys, from, to); });

  wrap.addEventListener("keydown", (e) => {
    const cd = e.target.closest && e.target.closest("[data-t-card]");
    if (!cd || e.target !== cd || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    const id = cd.dataset.tCard;
    if (picking()) { if (SEL.has(id)) SEL.delete(id); else SEL.add(id); } else ui.open = id;
    draw();
    if (picking()) wrap.querySelector(`[data-t-card="${id}"]`)?.focus();
  });

  // A page was checked from its panel: update the tasks here too
  document.addEventListener("seo:page-checked", function tkChecked(e) {
    if (!wrap.isConnected) { document.removeEventListener("seo:page-checked", tkChecked); return; }
    if (ui.now) return;   // this tab's own check does it
    mergeChecked(e.detail?.tasks);
    setMine([...S.tasks.values()]);
    if (!typing()) draw();
  });


  document.addEventListener("keydown", function tbEsc(e) {
    if (!wrap.isConnected) { document.removeEventListener("keydown", tbEsc); return; }
    if (e.key !== "Escape" || document.querySelector("dialog[open]")) return;
    if (ui.open) { ui.open = ""; draw(); }
    else if (selMode) { selMode = false; SEL.clear(); draw(); }
  });
  // The bar's choices are kept while you tick more cards
  const bulkField = (e) => {
    const k = e.target.dataset && e.target.dataset.tb;
    if (!k || !(k in BULK)) return;
    BULK[k] = e.target.value;
    if (e.type === "change" && k === "mode") draw();   // show or hide the date
  };
  wrap.addEventListener("input", bulkField);
  wrap.addEventListener("change", bulkField);

  gbpAutoDone().then((n) => {
    if (n && wrap.isConnected) { toast(`${plural(n, "step")} found on the Google Business Profile ✓`); draw(); }
  });

  setMine([...S.tasks.values()]);   // the Work menu badge
  draw();
}

/* ---------- the page panel: this page's tasks, with the same ticks ---------- */

export async function pageTasks(path) {
  const base = String(path || "/").split("#")[0].split("?")[0].replace(/\/+$/, "");
  const snap = await getDocs(query(collection(db, "seo_tasks"), where("path", "in", [...new Set([path, base || "/", base + "/"])])));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((t) => t.status !== "dismissed")
    .sort((a, b) => (GROUPS[a.group]?.order ?? 9) - (GROUPS[b.group]?.order ?? 9));
}

export function pageTasksHtml(list) {
  if (!list.length) return "";
  injectCss();
  const stepsIn = (t) => (t.order || []).map((id) => t.steps && t.steps[id]).filter((s) => s && s.text);
  const fin = (s) => s.status === "confirmed" || s.status === "done";
  const row = (s) => {
    const st = s.status || "todo";
    return `<div class="seo-t-step is-${st}">
      <span class="seo-t-ck is-${st}" style="cursor:default" aria-hidden="true">${fin(s) ? "✓" : st === "ticked" ? "◷" : ""}</span>
      <div class="seo-t-sm"><div>${esc(s.text)}</div>${st === "ticked"
        ? `<div class="seo-note">Ticked by ${esc(s.byName || "someone")}, checked on the website tonight</div>` : ""}</div></div>`;
  };
  const all = list.flatMap(stepsIn), open = list.filter((t) => t.status !== "done");
  return `<h3>Tasks for this page <small class="seo-note">${all.filter(fin).length} of ${all.length} steps done</small></h3>
    ${open.length ? open.map((t, i) => {
      const st = stepsIn(t);
      return `<details class="seo-w-plan"${i ? "" : " open"}>
        <summary>${esc(t.title || "Task")} <small>${st.filter(fin).length}/${st.length}</small></summary>
        <p class="seo-note" style="margin:4px 0 0">${esc(t.assigneeName || "Not assigned")}${t.due ? ` · due ${esc(fmtDay(t.due))}` : ""}</p>
        ${st.map(row).join("")}
        <div class="seo-w-acts"><button class="seo-btn" type="button" data-ptask="${esc(t.id)}">Open in Tasks</button></div></details>`;
    }).join("") : `<p class="seo-note">Every task for this page is done. 👍</p>`}`;
}

/* ---------- styles ---------- */

const CSS = `
.seo-t-head{gap:6px;margin-bottom:12px}
.seo-t-prog{display:flex;align-items:center;gap:10px;margin:2px 0 6px}
.seo-t-hb{flex:1;display:flex;height:8px;border-radius:4px;background:#e5e7eb;overflow:hidden;min-width:60px}
.seo-t-hb i{display:block;height:100%}
.seo-t-hb .g,.seo-t-stack .g,.seo-t-lg.g{background:#16a34a}
.seo-t-hb .y,.seo-t-stack .y,.seo-t-lg.y{background:#f59e0b}
.seo-t-stack .r,.seo-t-lg.r{background:#dc2626}
.seo-t-stack .m,.seo-t-lg.m{background:#fde68a}
.seo-t-card{margin:0 0 10px;padding:12px 14px;border:1px solid var(--border,#e5e7eb);border-radius:12px;background:var(--card,#fff)}
.seo-t-card.is-skipped{opacity:.7}
.seo-t-card.is-done{background:#f0fdf4;border-color:#bbf7d0}
.seo-t-chead{display:grid;grid-template-columns:38px minmax(0,1fr) auto;gap:12px;align-items:center}
.seo-t-ring{width:38px;height:38px}
.seo-t-page{font-size:12px;color:var(--text-muted,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-t-title{font-size:15px;font-weight:600;margin-top:1px}
.seo-t-side{text-align:right}
.seo-t-gain{font-size:12px;font-weight:600;color:#16a34a;white-space:nowrap}
.seo-t-num{display:inline-block;margin-right:6px;font-weight:700;color:#b45309}
.seo-t-num.is-big{min-width:34px;margin:0;font-size:16px}
.seo-t-newbtn{border-color:#f59e0b !important;background:#fffbeb !important;color:#b45309 !important;font-weight:600}
.seo-t-dot{margin-left:4px;padding:0 6px;border-radius:999px;background:#f59e0b;color:#fff;font-size:11px;font-weight:700}
.seo-t-plist{border:1px solid var(--border,#e5e7eb);border-radius:12px;background:var(--card,#fff);overflow:hidden}
.seo-t-pp{border-top:1px solid var(--border,#e5e7eb)}
.seo-t-pp:first-child{border-top:0}
.seo-t-pp.is-open{background:#fafbff}
.seo-t-pph{display:grid;grid-template-columns:auto auto minmax(0,1fr) auto 170px 90px;gap:12px;align-items:center;padding:10px 14px;cursor:pointer}
.seo-t-pph:hover{background:#f8fafc}
.seo-t-move{display:flex;gap:2px}
.seo-t-move .seo-btn{padding:2px 8px}
.seo-t-ppbar{display:flex;align-items:center;gap:8px}
.seo-t-cm{font-size:12px;color:var(--text-muted,#6b7280);text-align:right}
.seo-t-cm.is-new{color:#b45309;font-weight:700}
.seo-t-trail{padding:4px 14px 14px 60px}
.seo-t-cbox{margin:4px 0 10px}
.seo-t-cbox textarea{width:100%;min-width:0;box-sizing:border-box;resize:vertical}
.seo-t-cmt{margin:8px 0;padding:8px 12px;border-radius:10px;background:#eff6ff;max-width:640px}
.seo-t-cmt.is-me{background:#f1f5f9}
.seo-t-cmeta{font-size:12px}
.seo-t-ctext{margin-top:3px;font-size:13px;line-height:1.45;white-space:pre-wrap;word-break:break-word}
.seo-t-ev{padding:5px 0;font-size:12.5px;border-top:1px dashed var(--border,#e5e7eb)}
.seo-t-cwrap{margin-top:10px;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:#f8fafc}
.seo-t-chead2{display:flex;align-items:center;gap:8px;margin-bottom:4px;font-size:13px}
.seo-t-thread{display:flex;flex-direction:column}
.seo-t-thread .seo-t-cmt{max-width:85%;align-self:flex-start;margin:6px 0}
.seo-t-thread .seo-t-cmt.is-me{align-self:flex-end;background:#e0f2fe}
.seo-t-thread .seo-t-cbox{margin:8px 0 0}
.seo-t-thread textarea{width:100%;min-width:0;box-sizing:border-box;resize:vertical}
.seo-t-trail2{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:20px;padding:6px 14px 16px 60px}
.seo-t-tcol h4{margin:0 0 6px;font-size:11.5px;letter-spacing:.05em;text-transform:uppercase;color:var(--text-muted,#6b7280)}
.seo-t-tcol .seo-t-ev:first-of-type{border-top:0}
@media (max-width:900px){.seo-t-trail2{grid-template-columns:1fr;padding-left:14px}}
@media (max-width:760px){
  .seo-t-pph{grid-template-columns:auto minmax(0,1fr) auto}
  .seo-t-pph .seo-t-move,.seo-t-ppbar{grid-column:2}
  .seo-t-trail{padding-left:14px}
}
.seo-t-ai{display:inline-block;margin-right:6px;padding:0 6px;border-radius:999px;background:#f5f3ff;color:#6d28d9;font-size:10.5px;font-weight:700;letter-spacing:.03em;vertical-align:2px}
.seo-t-steps{margin-top:8px}
.seo-t-apply{margin-top:8px}
.seo-t-apply .seo-fx{border-top:0;padding-top:0}
.seo-t-apply .seo-fx.is-done{padding-top:12px}
.seo-t-apin{display:block;width:100%;max-width:640px;margin-top:4px;box-sizing:border-box;font-weight:400;text-transform:none;letter-spacing:0}
.seo-t-step{display:grid;grid-template-columns:24px minmax(0,1fr) auto;gap:10px;align-items:start;padding:8px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-t-step.is-confirmed .seo-t-sm > div:first-child{color:var(--text-muted,#6b7280)}
.seo-t-sm{min-width:0;line-height:1.45}
.seo-t-sm .seo-note{margin-top:2px}
.seo-t-ck{width:20px;height:20px;margin-top:1px;padding:0;border:1.5px solid #94a3b8;border-radius:6px;background:var(--card,#fff);color:#fff;font-size:12px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
.seo-t-ck:hover{border-color:var(--accent,#2563eb)}
.seo-t-ck.is-ticked{background:#fffbeb;border-color:#f59e0b;color:#b45309}
.seo-t-ck.is-done{background:#2563eb;border-color:#2563eb}
.seo-t-ck.is-confirmed{background:#16a34a;border-color:#16a34a;cursor:default}
.seo-t-chk{white-space:nowrap}
.seo-t-miss{color:#b45309;font-weight:600}
.seo-t-skip{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
.seo-t-skip [data-t-why]{flex:1;min-width:220px}
.seo-t-skip label{display:flex;align-items:center;gap:6px}
.seo-t-skip input[type=date]{min-width:0}
.seo-t-err{flex-basis:100%;font-size:12px;color:#dc2626}
.seo-t-group{margin:0 0 10px;padding:10px 14px;border:1px solid var(--border,#e5e7eb);border-radius:12px;background:var(--card,#fff)}
.seo-t-ghead{display:flex;align-items:center;gap:6px;margin-bottom:4px;font-size:14px}
.seo-t-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-t-card .seo-t-row{grid-template-columns:24px minmax(0,1fr) auto}
.seo-t-card .seo-t-row:first-child{border-top:0}
.seo-t-mets{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin-bottom:12px}
.seo-t-mets div{padding:10px 12px;border-radius:10px;background:#f8fafc;border:1px solid var(--border,#e5e7eb)}
.seo-t-mets span{display:block;font-size:12px;color:var(--text-muted,#6b7280)}
.seo-t-mets strong{font-size:22px}
.seo-t-mets .is-g{color:#16a34a}.seo-t-mets .is-y{color:#d97706}.seo-t-mets .is-r{color:#dc2626}
.seo-t-week{display:grid;grid-template-columns:repeat(7,1fr);gap:10px;align-items:end;height:150px;margin-top:10px}
.seo-t-week > div{display:flex;flex-direction:column;align-items:center;gap:4px;height:100%;justify-content:flex-end}
.seo-t-stack{display:flex;flex-direction:column;gap:2px;width:60%;max-width:46px}
.seo-t-stack i{display:block;border-radius:3px}
.seo-t-lg{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 3px 0 10px;vertical-align:-1px}
.seo-t-prow{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) 48px 110px;gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-t-frow{display:grid;grid-template-columns:24px minmax(0,1fr);gap:8px;padding:7px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-t-fi{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;background:#f1f5f9;font-size:11px}
.seo-t-fi.is-g{background:#dcfce7;color:#15803d}.seo-t-fi.is-y{background:#fef3c7;color:#b45309}
.seo-t-fi.is-r{background:#fee2e2;color:#b91c1c}.seo-t-fi.is-b{background:#dbeafe;color:#1d4ed8}
@media (max-width:640px){
  .seo-t-step{grid-template-columns:24px minmax(0,1fr)}
  .seo-t-chk{grid-column:2}
  .seo-t-prow{grid-template-columns:1fr 1fr}
}
`;

function injectCss() {
  if (document.getElementById("seo-tasks-css")) return;
  const s = document.createElement("style");
  s.id = "seo-tasks-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
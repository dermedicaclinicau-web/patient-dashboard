// seo-content.js — Site health → Content: spelling and grammar, duplicate content, FAQs, advertising rules, freshness.
// Reads what Seo9.gs saves each night (loaded by seo-health.js into work.health.content).
// Ignoring uses seo_issues, like the rest of Site health. "Add to my words" adds to seo_settings/main.spellWords.
// Used by seo-health.js (the view) and seo-tasks.js (tasks). Imports nothing from seo-work.js.

import { db, auth } from "./firebase-config.js";
import { doc, setDoc, serverTimestamp, arrayUnion } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";

// Accept / Reject / Regenerate state per issue while the page is open: { opts, pick, busy, err, editUrl, reject }
const FX = new Map();
async function fixApi(op, data) {
  const r = await callApi({ action: "wordpress", op, ...data });
  if (r && r.problem) { const e = new Error(r.problem); e.editUrl = r.editUrl || ""; throw e; }
  return r;
}
// Duplicate pairs being rewritten (by pair id)
const DP = new Map();
// The page's numbers from Search Console (the address with the most impressions)
const pageObj = (c, path) => (c.data?.pages || []).filter((x) => npath(x.path) === npath(path))
  .sort((a, b) => (b.m28?.impressions || 0) - (a.m28?.impressions || 0))[0] || null;
// Rewrite on the page with fewer clicks, so the one Google prefers stays as it is
const dupDefault = (c, x) => ((pageObj(c, x.a)?.m28?.clicks || 0) < (pageObj(c, x.b)?.m28?.clicks || 0) ? x.a : x.b);
// Links to a page (LK) and alt text on a page (AL)
const LK = new Map();
const AL = new Map();
const lkId = (path) => "l_" + hash("lk|" + npath(path)) + hash(npath(path) + "#lk");
const alId = (path) => "a_" + hash("al|" + npath(path)) + hash(npath(path) + "#al");
// New sections (by page): Write FAQs (WF) and the reviewed line (RV)
const WF = new Map();
const RV = new Map();
const wfId = (path) => "w_" + hash("wf|" + npath(path)) + hash(npath(path) + "#wf");
const rvId = (path) => "r_" + hash("rv|" + npath(path)) + hash(npath(path) + "#rv");
let STAFFP = null, STAFF = [];
const loadStaff = () => (STAFFP ||= callApi({ action: "staffList" })
  .then((r) => { STAFF = (r && r.staff) || []; return STAFF; }).catch(() => { STAFFP = null; return []; }));
const isClin = (p) => !!(p.ahpraNo || p.injector || /clinician|doctor|nurse/i.test(p.role || "") || /^dr\b/i.test(p.name || ""));
const whoOf = (p) => String(p.quals || p.name || "").trim();
const monthNow = () => new Date().toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "Australia/Perth" });
// Consistency across pages (by group id) and FAQ schema (by page): what's chosen, previews, busy, errors
const TM = new Map();
const FQ = new Map();
const faqId = (path) => "q_" + hash("faq|" + npath(path)) + hash(npath(path) + "#faq");
// Re-checking pages now (Refresh on Site health, or Re-check this page)
const RC = { busy: false, n: 0, msg: "", bad: false };
const fixErr = (e) => (e?.code === "FORBIDDEN" || /FORBIDDEN/.test(e?.message || "")
  ? "You don't have access to fix wording on the website. Ask an Admin to turn on “Site health: fix wording on the website”."
  : e?.message || "Something went wrong. Try again.");

const TYPE = { spelling: ["Spelling", "red"], grammar: ["Grammar", "amber"], au: ["Australian English", "blue"],
  compliance: ["Advertising rules", "red"], consistency: ["Consistency", "violet"] };
const isProof = (t) => t === "spelling" || t === "grammar" || t === "au";
const QUESTION = /\b(how|what|why|when|does|do|can|is|are|should|which|vs|safe|hurt|last|long|cost|price|much)\b/;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const npath = (s) => String(s || "").split("#")[0].split("?")[0].replace(/\/+$/, "").toLowerCase() || "/";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
export const contentIssueId = (path, i) => {
  const t = String(i.text || "").toLowerCase();
  return "c_" + hash(npath(path) + "|" + i.type + "|" + t) + hash(i.type + "#" + t);
};
const dupId = (a, b) => { const [x, y] = [npath(a), npath(b)].sort(); return "d_" + hash(x + "|" + y) + hash(y + "#" + x); };
const groupId = (key) => "k_" + hash("consist|" + key) + hash(key + "#consist");
const toD = (t) => { const d = t?.toDate ? t.toDate() : t ? new Date(t) : null; return d && !isNaN(d) ? d : null; };
const whenC = (t) => { const d = toD(t); return d ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : ""; };
const hoursAgo = (t) => { const d = toD(t); return d ? (Date.now() - d.getTime()) / 36e5 : null; };
// Fixes made today that a re-check has since cleared: rebuilt from the saved record, so they can still be reviewed or undone
const perthDay = (d) => (d ? d.toLocaleDateString("en-AU", { timeZone: "Australia/Perth" }) : "");
function goneFixes(w, liveIds) {
  const today = perthDay(new Date());
  return Object.entries(w.health?.status || {})
    .filter(([id, s]) => id.startsWith("c_") && !liveIds.has(id) && s?.status === "fixed" && s.path && perthDay(toD(s.at)) === today)
    .map(([id, s]) => {
      const k = String(s.key || ""), cut = k.indexOf(":");
      const type = s.type || (cut > 0 ? k.slice(0, cut) : "");
      return { id, path: s.path, type: TYPE[type] ? type : "spelling", text: s.from || (cut > 0 ? k.slice(cut + 1) : ""),
        st: s, fixed: true, gone: true, ignored: false, rejects: [] };
    });
}
// The green "N fixed today" bar: tap to open, review, or undo
const whoOfList = (arr) => [...new Set(arr.map((x) => x.st?.byName).filter(Boolean))].join(", ");
function fixedFold(ui, n, who, inner, tools = "") {
  if (!n) return "";
  return `<div class="seo-sh-fixed${ui.cfix ? " is-open" : ""}">
    <button type="button" class="seo-sh-fixed-h" data-ch-cfix aria-expanded="${!!ui.cfix}">
      <span class="seo-sh-tick" aria-hidden="true">✓</span><b>${n} fixed today</b>
      <span class="seo-note">${who ? "by " + esc(who) + " · " : ""}${ui.cfix ? "Hide" : "Show to review or undo"}</span>
      <span class="seo-sh-chev" aria-hidden="true">▾</span></button>
    ${ui.cfix ? `<div class="seo-sh-fixed-list">${tools}${inner}</div>` : ""}</div>`;
}
function toast(msg, bad) {
  const t = document.createElement("div");
  t.className = "seo-w-toast" + (bad ? " is-bad" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), bad ? 6000 : 2500);
}
const pretty = (p) => {
  let s = String(p || "").split("?")[0].replace(/\/+$/, "").split("/").pop();
  if (!s) return "Home page";
  try { s = decodeURIComponent(s); } catch { /* as is */ }
  s = s.replace(/[-_]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
// Someone else's page (Settings → ★ Priority pages → Owner): a warning before changing it
const ownWarn = (w, path) => {
  const x = (Array.isArray(w?.settings?.priorityInfo) ? w.settings.priorityInfo : []).find((p) => p && p.path && p.owner && npath(p.path) === npath(path));
  return x && x.owner !== (auth.currentUser?.uid || "")
    ? `<div class="seo-fx-err"><span>⚠</span><div>This is ${esc(x.ownerName || "someone else")}'s page. Check with them before changing it.</div></div>` : "";
};
const titleIn = (w, path) => (w?.wp?.pages || []).find((p) => npath(p.path) === npath(path))?.title || pretty(path);
const pageId = (c, path) => (c.data?.pages || []).filter((x) => npath(x.path) === npath(path))
  .sort((a, b) => (b.m28?.impressions || 0) - (a.m28?.impressions || 0))[0]?.id || "";

// The forms Consistency replaced on this page ("skin care" → "skincare"), until tonight's check reads it again
function termGone(w, path) {
  const k = npath(path), st = w?.health?.status || {}, out = [];
  for (const g of w?.health?.content?.consist || []) {
    const s = st[groupId(g.key)];
    if (s?.status !== "fixed") continue;
    let res = [];
    try { res = JSON.parse(s.results || "[]"); } catch { res = []; }
    for (const r of res) if (r.ok && r.count && r.from && npath(r.path) === k) out.push(String(r.from).toLowerCase());
  }
  return out;
}

// A page's proofreading problems (words you've accepted left out), with whether each was ignored
export function contentIssues(w, path) {
  const d = w?.health?.content?.deep?.[npath(path)];
  if (!d || !d.ai || !Array.isArray(d.ai.issues)) return [];
  const ok = new Set((Array.isArray(w.settings?.spellWords) ? w.settings.spellWords : []).map((x) => String(x).toLowerCase()));
  // "Never flag this again" from Reject (seo_settings/main.proofIgnore: "type|text")
  const skip = new Set((Array.isArray(w.settings?.proofIgnore) ? w.settings.proofIgnore : []).map((x) => String(x).toLowerCase()));
  const gone = termGone(w, d.path || path);   // already changed from Consistency
  return d.ai.issues
    .filter((i) => !((i.type === "spelling" || i.type === "au") && ok.has(String(i.text).toLowerCase())))
    .filter((i) => !skip.has(i.type + "|" + String(i.text).toLowerCase()))
    .filter((i) => { const t = String(i.text).toLowerCase(); return !gone.some((f) => t === f || (i.type === "consistency" && t.includes(f))); })
    .map((i) => {
      const id = contentIssueId(d.path || path, i);
      const st = w.health.status?.[id] || null;
      let rejects = [];
      try { rejects = st?.rejects ? JSON.parse(st.rejects) : []; } catch { rejects = []; }
      return { ...i, id, path: d.path || path, st, rejects,
        ignored: st?.status === "ignored", fixed: st?.status === "fixed" };
    });
}

function freshWhy(d) {
  const out = [];
  if (d.mod) {
    const months = Math.floor((Date.now() - Date.parse(d.mod + "T00:00:00Z")) / (30.4 * 864e5));
    if (months >= 12) out.push(`Not updated in WordPress for ${months} months`);
  }
  if (!d.reviewed) out.push("No “medically reviewed by” line");
  if ((d.inbound || 0) < 3) out.push(`Only ${plural(d.inbound || 0, "other page")} link${(d.inbound || 0) === 1 ? "s" : ""} here`);
  if (d.words && d.words < 300) out.push(`Only about ${d.words} words`);
  return out;
}

function mark(ctx, text) {
  const s = String(ctx || ""), t = String(text || "");
  const at = s.toLowerCase().indexOf(t.toLowerCase());
  if (at < 0 || !t) return esc(s);
  return esc(s.slice(0, at)) + `<mark class="seo-ct-hi">${esc(s.slice(at, at + t.length))}</mark>` + esc(s.slice(at + t.length));
}

/* ---------- the view ---------- */

export function contentHtml(c, ui) {
  injectCss();
  const w = c.work, H = w.health, h = c.h;
  const C = H?.content;
  if (!C) {
    return `<div class="seo-empty">Content checks haven't run yet. In Apps Script, run <code>runSeoContent()</code> once
      (it takes a minute or two), then <code>installSeoContentTrigger()</code>.</div>`;
  }
  const cat = ui.ccat || "spell";
  const showIgn = !!ui.cign;
  const canWork = c.can("seo.work"), canManage = c.can("seo.manage");
  const st = C.state || {};
  const deep = Object.values(C.deep || {}).filter((d) => d && d.path);
  const issues = deep.flatMap((d) => contentIssues(w, d.path));
  const gone = goneFixes(w, new Set(issues.map((i) => i.id)));
  const dupsAll = (C.dups || []).map((x) => {
    const id = dupId(x.a, x.b);
    const s = H.status?.[id] || null;
    return { ...x, id, st: s, ignored: s?.status === "ignored" };
  });
  const consistAll = (C.consist || []).map((g) => {
    const id = groupId(g.key);
    const s = H.status?.[id] || null;
    return { ...g, id, st: s, ignored: s?.status === "ignored" };
  });
  const noFaq = deep.filter((d) => !d.faq || !d.faqSchema);
  const fresh = deep.map((d) => ({ d, why: freshWhy(d) })).filter((x) => x.why.length);

  // Pages proofread so far. Before any are, the counts are unknown, not 0.
  const proofed = deep.filter((d) => d.ai).length;
  const open = (test) => issues.filter((i) => !i.ignored && !i.fixed && test(i.type));
  const openSpell = open(isProof), openAds = open((t) => t === "compliance"), openCons = open((t) => t === "consistency");
  const groupsOpen = consistAll.filter((g) => !g.ignored && g.st?.status !== "fixed").length;
  const groupsDone = consistAll.filter((g) => g.st?.status === "fixed").length;
  const pagesIn = (list) => new Set(list.map((i) => npath(i.path))).size;
  const tiles = [
    ["spell", "Spelling and grammar", proofed ? openSpell.length : null,
      proofed ? `on ${plural(pagesIn(openSpell), "page")} · ${proofed} of ${deep.length} proofread` : `not proofread yet · ${deep.length} waiting`],
    ["dup", "Duplicate content", dupsAll.filter((x) => !x.ignored && x.st?.status !== "fixed").length, "pairs of pages"],
    ["consist", "Consistency", proofed || consistAll.length ? groupsOpen + openCons.length : null,
      proofed || consistAll.length ? `${groupsOpen} across pages · ${openCons.length} within pages${groupsDone ? ` · ${groupsDone} changed` : ""}` : "not checked yet"],
    ["faq", "FAQs", noFaq.length, "pages to improve"],
    ["ads", "Advertising rules", proofed ? openAds.length : null, proofed ? "TGA and AHPRA" : "not proofread yet"],
    ["fresh", "Freshness and trust", fresh.length, "pages"],
  ];

  let body = "";
  if (cat === "spell" || cat === "ads") {
    const pick = (i) => (cat === "ads" ? i.type === "compliance" : isProof(i.type));
    body = issuesHtml(c, issues.filter((i) => pick(i) && i.ignored === showIgn), canWork, canManage, cat, proofed, ui,
      showIgn ? [] : gone.filter(pick));
  } else if (cat === "consist") {
    body = consistHtml(c, ui, consistAll.filter((g) => g.ignored === showIgn),
      issues.filter((i) => i.type === "consistency" && i.ignored === showIgn), canWork, canManage, proofed,
      showIgn ? [] : gone.filter((i) => i.type === "consistency"));
  } else if (cat === "dup") {
    body = dupsHtml(c, ui, dupsAll.filter((x) => x.ignored === showIgn), canWork);
  } else if (cat === "faq") {
    body = faqHtml(c, noFaq);
  } else {
    body = freshHtml(c, fresh);
  }

  // Warnings when the data is old: the nightly read (about 1am) or the proofreading (every 20 minutes)
  const readAge = hoursAgo(st.at), proofAge = hoursAgo(st.proofAt);
  const warns = [];
  if (st.ok === false) warns.push(`The last content check failed, so this may be out of date: ${esc(st.error || "")}`);
  else if (readAge != null && readAge > 36) {
    warns.push(`Pages were last read ${esc(whenC(st.at))}. This runs every night at about 1am, so it may be failing:
      in Apps Script, check Executions → runSeoContent.`);
  }
  if (st.aiLeft && (proofAge == null ? readAge != null && readAge > 3 : proofAge > 3)) {
    warns.push(`${plural(st.aiLeft, "page")} ${st.aiLeft === 1 ? "is" : "are"} waiting to be proofread, but proofreading hasn't run
      ${st.proofAt ? "since " + esc(whenC(st.proofAt)) : "yet"}. In Apps Script, check that runSeoProofread is in runPortalJobs.`);
  }

  return `
    ${warns.map((x) => `<div class="seo-warn">${x}</div>`).join("")}
    ${RC.busy ? `<div class="seo-fx-banner"><span class="seo-fx-spin"></span>Re-checking ${plural(RC.n, "page")} on the live website… about 30 seconds.</div>`
      : RC.msg ? `<div class="seo-fx-banner ${RC.bad ? "is-bad" : "is-ok"}">${RC.bad ? "⚠" : "✓"} ${esc(RC.msg)}</div>` : ""}
    <div class="seo-ct-tiles">${tiles.map(([k, l, n, s]) => `<button type="button" class="seo-ct-tile${cat === k ? " is-on" : ""}" data-ch-cat="${k}">
      <span class="seo-note">${l}</span><strong>${n == null ? "—" : h.fmtInt(n)}</strong><span class="seo-note">${s}</span></button>`).join("")}</div>
    ${["spell", "ads", "dup", "consist"].includes(cat) ? `<div class="seo-row"><span class="seo-sp"></span>
      <button type="button" class="seo-w-chip ${showIgn ? "is-on" : ""}" data-ch-showign>${showIgn ? "Show open" : "Show ignored"}</button></div>` : ""}
    ${body}
    <p class="seo-note" style="margin-top:10px">Pages read ${esc(whenC(st.at))} (${st.deepRead || 0} of ${st.deepTotal || 0} priority and cluster pages) ·
      proofread ${st.proofAt ? esc(whenC(st.proofAt)) : "not yet"}${st.proofModel ? ` (${esc(st.proofModel)})` : ""} ·
      ${st.aiLeft ? `${plural(st.aiLeft, "page")} waiting (done every 20 minutes)` : proofed ? "all proofread" : "proofreading not started"} ·
      ${st.siteIndexed || 0} of ${st.siteTotal || 0} pages compared for duplicates (about 60 more each night).
      Menus, footers and text repeated on many pages aren't checked.</p>`;
}

// Links to pages by their titles (up to 4)
function pageLinks(c, paths) {
  return paths.slice(0, 4).map((p) => {
    const pid = pageId(c, p);
    return pid ? `<button class="seo-w-link" type="button" data-open="${esc(pid)}">${esc(titleIn(c.work, p))}</button>` : esc(titleIn(c.work, p));
  }).join(", ") + (paths.length > 4 ? ` and ${paths.length - 4} more` : "");
}

// Terms written different ways across pages: open ones as an even grid of cards, changed ones folded into one list.
// Then pages that contradict themselves.
function consistHtml(c, ui, groups, pageIssues, canWork, canManage, proofed, goneC = []) {
  const open = groups.filter((g) => g.st?.status !== "fixed");
  const done = groups.filter((g) => g.st?.status === "fixed");
  if (!open.length && !done.length && !pageIssues.length && !goneC.length) {
    return `<div class="seo-empty">${proofed ? "Nothing written different ways, and no page contradicts itself." : "Not checked yet."}</div>`;
  }
  let out = "";
  if (open.length || done.length) {
    out += `<div class="seo-card"><h3 style="margin:0 0 4px">Written different ways across your pages</h3>
      ${open.length ? `<p class="seo-note">Choose the way to write it, preview the changes, then use it everywhere. Words written in capitals (headings) are left as they are.</p>
        <div class="seo-ct-tgrid">${open.map((g) => termRow(c, g, canWork)).join("")}</div>`
        : `<p class="seo-note">Nothing left to choose. 👍</p>`}
      ${done.length ? `<div class="seo-ct-done">
        <button type="button" class="seo-ct-dtog" data-ch-tdone aria-expanded="${!!ui.cdone}">
          <span class="seo-ct-car">${ui.cdone ? "▾" : "▸"}</span><strong>Changed (${done.length})</strong>
          <span class="seo-note">each drops off after tonight's check</span></button>
        ${ui.cdone ? done.map((g) => termDoneRow(c, g)).join("") : ""}</div>` : ""}
    </div>`;
  }
  if (pageIssues.length || goneC.length) {
    out += `<h3 style="margin:16px 0 8px;font-size:14px">Pages that contradict themselves</h3>`
      + issuesHtml(c, pageIssues, canWork, canManage, "consist", proofed, ui, goneC);
  }
  return out;
}

// A change made from here, as one line: the words, how many pages, who and when, and Undo
function termDoneRow(c, g) {
  const T = TM.get(g.id) || {};
  let res = [];
  try { res = JSON.parse(g.st.results || "[]"); } catch { res = []; }
  const ok = res.filter((r) => r.ok && r.count), bad = res.filter((r) => !r.ok);
  const from = [...new Set(ok.map((r) => r.from).filter(Boolean))];
  const pages = new Set(ok.map((r) => npath(r.path))).size;
  return `<div class="seo-ct-drow">
    <div style="min-width:0">
      <span class="seo-fx-sum">${from.map((f) => `<del class="seo-fx-del">${esc(f)}</del>`).join(" ")} → <ins class="seo-fx-ins">${esc(g.st.to || "")}</ins></span>
      <div class="seo-note">${plural(pages, "page")}${bad.length ? ` · <span class="seo-ct-bad">${bad.length} couldn't be changed</span>` : ""} · ${
        esc(g.st.byName || "")}${g.st.at ? " · " + esc(whenC(g.st.at)) : ""}</div>
      <details class="seo-ct-dmore"><summary>Pages</summary><ul class="seo-fx-res">${res.map((r) => `<li class="${r.ok ? (r.count ? "is-ok" : "") : "is-bad"}">
        <span>${r.ok ? (r.count ? "✓" : "–") : "⚠"}</span><b>${esc(r.title || r.path)}</b>
        <span class="seo-note">“${esc(r.from)}”${r.ok ? (r.count ? ` · ${plural(r.count, "place")}` : " · nothing to change") : ` · ${esc(r.why || "")}`}</span>
        ${r.ok && r.count && r.link ? `<a class="seo-w-link" href="${esc(r.link)}" target="_blank" rel="noopener">View ↗</a>` : ""}</li>`).join("")}</ul></details>
      ${T.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(T.err)}</div></div>` : ""}
    </div>
    ${c.can("seo.fix") ? `<button class="seo-fx-b is-ghost" type="button" data-ch-tundo="${esc(g.id)}"${T.busy ? " disabled" : ""}>${
      T.busy === "undo" ? spin + "Putting it back…" : "↶ Undo"}</button>` : ""}
  </div>`;
}


// One term: choose the way to write it, preview, use it everywhere (or the result, with Undo)
function termRow(c, g, canWork) {
  const canFix = c.can("seo.fix");
  const T = TM.get(g.id) || {};
  const pick = T.pick || g.forms[0].f;
  const errBox = T.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(T.err)}</div></div>` : "";

  if (g.st?.status === "fixed") {
    let res = [];
    try { res = JSON.parse(g.st.results || "[]"); } catch { res = []; }
    const changed = new Set(res.filter((r) => r.ok && r.count).map((r) => npath(r.path))).size;
    return `<div class="seo-fx is-done">
      <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>Now written “${esc(g.st.to || "")}” on ${plural(changed, "page")}</strong>
        <span class="seo-sp"></span><span class="seo-note">${esc(g.st.byName || "")}${g.st.at ? " · " + esc(whenC(g.st.at)) : ""}</span></div>
      <ul class="seo-fx-res">${res.map((r) => `<li class="${r.ok ? (r.count ? "is-ok" : "") : "is-bad"}">
        <span>${r.ok ? (r.count ? "✓" : "–") : "⚠"}</span><b>${esc(r.title || r.path)}</b>
        <span class="seo-note">“${esc(r.from)}”${r.ok ? (r.count ? ` · ${plural(r.count, "place")}` : " · nothing to change") : ` · ${esc(r.why || "")}`}</span>
        ${r.ok && r.count && r.link ? `<a class="seo-w-link" href="${esc(r.link)}" target="_blank" rel="noopener">View ↗</a>` : ""}</li>`).join("")}</ul>
      ${g.st.note ? `<div class="seo-note">${esc(g.st.note)}</div>` : ""}
      <div class="seo-fx-bar">${canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ch-tundo="${esc(g.id)}"${T.busy ? " disabled" : ""}>${
        T.busy === "undo" ? spin + "Putting it back…" : "↶ Undo on every page"}</button>` : ""}
        <span class="seo-sp"></span><span class="seo-note">Drops off after tonight's check.</span></div>${errBox}</div>`;
  }

  if (g.ignored) {
    return `<div class="seo-fx is-ignored"><div class="seo-fx-head">${g.forms.map((f) => `<span class="seo-pr-pill is-grey">${esc(f.f)}</span>`).join("")}
      <span class="seo-sp"></span>${canWork || canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ch-undo="${esc(g.id)}">Back to open</button>` : ""}</div>
      <div class="seo-note">Ignored by ${esc(g.st?.byName || "someone")}${g.st?.note ? `: ${esc(g.st.note)}` : ""}</div></div>`;
  }

  const others = g.forms.filter((f) => f.f !== pick);
  const forms = `<div class="seo-fx-forms">${g.forms.map((f, n) => {
    const on = f.f === pick;
    return canFix
      ? `<button type="button" class="seo-fx-form${on ? " is-on" : ""}" data-ch-tpick="${esc(g.id)}|${n}" aria-pressed="${on}" title="${esc(f.pages.join(", "))}">
          <span class="seo-fx-radio"></span><span><b>${esc(f.f)}</b><small>${plural(f.n, "time")} · ${plural(f.pages.length, "page")}${n === 0 ? " · most used" : ""}</small></span></button>`
      : `<span class="seo-pr-pill is-${n ? "amber" : "green"}" title="${esc(f.pages.join(", "))}">${esc(f.f)} <em>×${f.n}</em></span>`;
  }).join("")}</div>`;
  const line = (ctx, from) => {
    const p = ctxParts(ctx, from);
    return p ? `…${esc(p[0])}<del class="seo-fx-del">${esc(p[1])}</del><ins class="seo-fx-ins">${esc(pick)}</ins>${esc(p[2])}…` : esc(ctx);
  };
  const prev = T.prev ? `<div class="seo-fx-prevlist"><div class="seo-fx-lab">What changes</div>${T.prev.map((p) => `
      <div class="seo-fx-pp${p.count ? "" : " is-skip"}"><div><b>${esc(p.title || p.path)}</b>
        <span class="seo-note">${p.count ? plural(p.count, "place") : esc(p.why || "nothing to change")}</span></div>
        ${(p.contexts || []).map((x) => `<div class="seo-fx-txt">${line(x, p.from)}</div>`).join("")}</div>`).join("")}</div>` : "";
  const total = (T.prev || []).reduce((a, p) => a + (p.count || 0), 0);
  const bar = (canFix ? (T.prev
      ? `<button class="seo-fx-b is-accept" type="button" data-ch-tapply="${esc(g.id)}"${!total || T.busy ? " disabled" : ""}>${
          T.busy === "apply" ? spin + "Changing the pages…" : `✓ Use “${esc(pick)}” everywhere`}</button>
         <button class="seo-fx-b is-ghost" type="button" data-ch-tcancel="${esc(g.id)}"${T.busy ? " disabled" : ""}>Cancel</button>`
      : `<button class="seo-fx-b is-accept" type="button" data-ch-tprev="${esc(g.id)}"${T.busy ? " disabled" : ""}>${
          T.busy === "prev" ? spin + "Reading the pages…" : "Preview the changes"}</button>`) : "")
    + (canWork ? `<button class="seo-fx-b is-ghost" type="button" data-ch-ign="${esc(g.id)}">Ignore</button>` : "");

  return `<div class="seo-fx${T.prev ? " is-wide" : ""}">
    <div class="seo-fx-head"><span class="seo-pr-pill is-violet">Written ${g.forms.length} ways</span>
      <span class="seo-fx-sum">${others.map((f) => `<del class="seo-fx-del">${esc(f.f)}</del>`).join(" ")} → <ins class="seo-fx-ins">${esc(pick)}</ins></span></div>
    ${canFix ? `<div class="seo-fx-lab" style="margin-top:10px">Choose the way to write it</div>` : ""}${forms}
    <div class="seo-note" style="margin-top:6px">${others.map((f) => `“${esc(f.f)}” is on ${pageLinks(c, f.pages)}`).join(" · ")}</div>
    ${prev}<div class="seo-fx-bar">${bar}</div>${errBox}</div>`;
}

function issuesHtml(c, list, canWork, canManage, cat, proofed = 1, ui = {}, gone = []) {
  const open = list.filter((i) => !i.fixed);
  const done = list.filter((i) => i.fixed).concat(gone);
  if (!open.length && !done.length) {
    if (!proofed) {
      return `<div class="seo-empty">These pages haven't been proofread yet. Proofreading runs every 20 minutes until every priority and cluster page is done.</div>`;
    }
    return `<div class="seo-empty">${cat === "ads" ? "No advertising rule problems found." : cat === "consist" ? "No page contradicts itself."
      : "No spelling or grammar mistakes found."}</div>`;
  }
  const byPage = (arr) => {
    const m = new Map();
    arr.forEach((i) => { const k = npath(i.path); if (!m.has(k)) m.set(k, []); m.get(k).push(i); });
    return [...m.values()];
  };
  const openHtml = open.length ? byPage(open).map((arr) => {
    const pid = pageId(c, arr[0].path);
    return `<div class="seo-card seo-ct-page">
      <div class="seo-row" style="margin:0 0 2px"><strong>${esc(titleIn(c.work, arr[0].path))}</strong>
        <span class="seo-note">${plural(arr.length, "thing")} to fix</span><span class="seo-sp"></span>
        ${c.can("seo.fix") || canWork ? `<button class="seo-fx-b is-ghost" type="button" data-ch-recheck="${esc(arr[0].path)}"${RC.busy ? " disabled" : ""}
          title="Read and proofread this page again now">↻ Re-check this page</button>` : ""}
        ${pid ? `<button class="seo-btn" type="button" data-open="${esc(pid)}">Open page details</button>` : ""}</div>
      <div class="seo-note seo-w-mono">${esc(arr[0].path)}</div>
      ${arr.map((i) => fixRow(c, i, canWork, canManage)).join("")}
    </div>`;
  }).join("") + `<p class="seo-note">Accept changes the wording on the live website straight away and adds it to the Change log.
    Elementor and normal pages both work. If the words are in a header, footer or template, or have bold or a link inside them,
    it tells you to change them in WordPress instead.</p>`
    : `<div class="seo-empty">Nothing left to fix here. 👍</div>`;
  const waiting = done.some((i) => !i.gone);
  const tools = waiting && (c.can("seo.fix") || canWork) ? `<div class="seo-ct-ftools"><button class="seo-fx-b is-ghost" type="button" data-ch-recheckall${
    RC.busy ? " disabled" : ""}>↻ Re-check these pages now</button></div>` : "";
  const inner = byPage(done).map((arr) => `<div class="seo-ct-fpage">
    <div class="seo-ct-fh"><strong>${esc(titleIn(c.work, arr[0].path))}</strong><span class="seo-note seo-w-mono">${esc(arr[0].path)}</span></div>
    ${arr.map((i) => fixRow(c, i, canWork, canManage)).join("")}</div>`).join("");
  return openHtml + fixedFold(ui, done.length, whoOfList(done), inner, tools);
}

// The sentence around the problem, split into [before, the words, after]
function ctxParts(ctx, text) {
  const s = String(ctx || ""), t = String(text || "");
  const at = t ? s.toLowerCase().indexOf(t.toLowerCase()) : -1;
  return at < 0 ? null : [s.slice(0, at), s.slice(at, at + t.length), s.slice(at + t.length)];
}

// "Now on the page" → "After the change", side by side
function beforeAfter(i, fix) {
  const p = ctxParts(i.ctx, i.text);
  const now = p ? `${esc(p[0])}<del class="seo-fx-del">${esc(p[1])}</del>${esc(p[2])}` : `<del class="seo-fx-del">${esc(i.text)}</del>`;
  const after = !fix ? `<span class="seo-fx-wait">No wording yet. Press <b>Regenerate</b> to get some.</span>`
    : p ? `${esc(p[0])}<ins class="seo-fx-ins">${esc(fix)}</ins>${esc(p[2])}` : `<ins class="seo-fx-ins">${esc(fix)}</ins>`;
  return `<div class="seo-fx-ba">
    <div class="seo-fx-col is-now"><div class="seo-fx-lab">Now on the page</div><div class="seo-fx-txt">${now}</div></div>
    <div class="seo-fx-arrow" aria-hidden="true">→</div>
    <div class="seo-fx-col is-new"><div class="seo-fx-lab">After the change</div><div class="seo-fx-txt">${after}</div></div>
  </div>`;
}

const spin = '<span class="seo-fx-spin" aria-hidden="true"></span>';
// A capital at the start of the original is kept
const caseLike = (old, fix) => {
  const a = String(old || "").charAt(0), b = String(fix || "");
  return a && a !== a.toLowerCase() && b && b.charAt(0) === b.charAt(0).toLowerCase() ? b.charAt(0).toUpperCase() + b.slice(1) : b;
};
// One place on the page: …before ~~old~~ new after…
const placeLine = (p, fix) => `${esc(p.pre)}<del class="seo-fx-del">${esc(p.old)}</del><ins class="seo-fx-ins">${esc(caseLike(p.old, fix))}</ins>${esc(p.post)}`;

// The words are on the page more than once: choose which one changes
function placesHtml(i, f, fix) {
  return `<div class="seo-fx-places">
    <div class="seo-fx-lab">“${esc(i.text)}” is on this page ${f.places.length} times. Which should change?</div>
    ${f.places.map((p, n) => `<div class="seo-fx-place">
      <span class="seo-fx-pn">${n + 1}</span>
      <div class="seo-fx-txt">${placeLine(p, fix)}</div>
      ${p.ok ? `<button class="seo-fx-b is-accept" type="button" data-ch-place="${esc(i.id)}|${n}"${f.busy ? " disabled" : ""}>${
          f.busy === "at" + n ? spin + "Changing…" : "Change this one"}</button>`
        : `<span class="seo-note">${esc(p.why)}</span>`}
    </div>`).join("")}
    <div class="seo-fx-bar">
      ${f.places.length > 1 ? `<button class="seo-fx-b is-ghost" type="button" data-ch-placeall="${esc(i.id)}"${f.busy ? " disabled" : ""}>${
        f.busy === "all" ? spin + "Changing…" : `Change all ${f.places.length}`}</button>` : ""}
      <button class="seo-fx-b is-ghost" type="button" data-ch-placeno="${esc(i.id)}"${f.busy ? " disabled" : ""}>Cancel</button>
    </div></div>`;
}

// One problem: what's wrong, the fix, and Accept / Reject / Regenerate (or the result)
function fixRow(c, i, canWork, canManage) {
  const [lab, tone] = TYPE[i.type] || ["Check", "grey"];
  const canFix = c.can("seo.fix");
  const isWord = i.type === "spelling" || i.type === "au";
  const f = FX.get(i.id) || {};
  const fix = f.pick != null ? f.pick : i.fix || "";
  const errBox = f.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(f.err)}${f.editUrl
    ? ` <a class="seo-w-link" href="${esc(f.editUrl)}" target="_blank" rel="noopener">Edit in WordPress ↗</a>` : ""}</div></div>` : "";

  // Done: changed on the website
  if (i.fixed) {
    const s = i.st || {};
    const seen = s.checked === false ? "" : s.verified ? "Seen on the live page"
      : "Not showing on the live page yet: the page cache can take a minute";
    return `<div class="seo-fx is-done">
      <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>Updated on the website</strong>
        <span class="seo-pr-pill is-${tone}">${lab}</span><span class="seo-sp"></span>
        <span class="seo-note">${esc(s.byName || "")}${s.at ? " · " + esc(whenC(s.at)) : ""}</span></div>
      <div class="seo-fx-sum"><del class="seo-fx-del">${esc(s.from || i.text)}</del> → <ins class="seo-fx-ins">${esc(s.to || "")}</ins>${
        Number(s.count) > 1 ? ` <span class="seo-note">· ${s.count} places on the page</span>` : ""}</div>
      ${seen ? `<div class="seo-note" style="margin-top:4px">${esc(seen)}</div>` : ""}
      <div class="seo-fx-bar">
        ${s.link ? `<a class="seo-fx-b is-accept" href="${esc(s.link)}" target="_blank" rel="noopener">View live page ↗</a>` : ""}
        ${canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ch-${i.gone ? "gundo" : "fundo"}="${esc(i.id)}"${f.busy ? " disabled" : ""}>${
          f.busy === "undo" ? spin + "Putting it back…" : "↶ Undo"}</button>` : ""}
        <span class="seo-sp"></span><span class="seo-note">${i.gone ? "Cleared from the list when the page was re-checked."
          : "Drops off when the page is re-checked (Refresh, or tonight)."}</span>
      </div>${errBox}</div>`;
  }

  // Ignored
  if (i.ignored) {
    return `<div class="seo-fx is-ignored">
      <div class="seo-fx-head"><span class="seo-pr-pill is-${tone}">${lab}</span>
        <span class="seo-fx-sum"><span>${esc(i.text)}</span></span><span class="seo-sp"></span>
        ${canWork || canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ch-undo="${esc(i.id)}">Back to open</button>` : ""}</div>
      <div class="seo-note">Ignored by ${esc(i.st?.byName || "someone")}${i.st?.note ? `: ${esc(i.st.note)}` : ""}</div></div>`;
  }

  // Open
  const summary = `<span class="seo-fx-sum"><del class="seo-fx-del">${esc(i.text)}</del>${
    fix ? ` → <ins class="seo-fx-ins">${esc(fix)}</ins>` : ""}</span>`;
  const rej = i.rejects.length ? `<div class="seo-fx-prev">Rejected before: ${i.rejects.slice(-2).map((r) =>
    `“${esc(r.text)}” <span class="seo-note">(${esc(r.reason)}${r.byName ? `, ${esc(r.byName)}` : ""})</span>`).join(" · ")}</div>` : "";
  const opts = (f.opts || []).length ? `<div class="seo-fx-opts"><div class="seo-fx-lab">Choose the wording to use</div>
    ${f.opts.map((o, n) => `<button type="button" class="seo-fx-opt${fix === o.text ? " is-on" : ""}${(o.flags || []).length ? " is-flag" : ""}"
        data-ch-pick="${esc(i.id)}|${n}" aria-pressed="${fix === o.text}"><span class="seo-fx-radio"></span>
        <span class="seo-fx-otxt"><b>${esc(o.text)}</b>${o.why ? `<small>${esc(o.why)}</small>` : ""}${
        (o.flags || []).map((x) => `<small class="seo-fx-flag">⚠ ${esc(x)}</small>`).join("")}</span></button>`).join("")}
    ${i.fix ? `<button type="button" class="seo-fx-opt${fix === i.fix ? " is-on" : ""}" data-ch-pick="${esc(i.id)}|orig" aria-pressed="${fix === i.fix}">
      <span class="seo-fx-radio"></span><span class="seo-fx-otxt"><b>${esc(i.fix)}</b><small>The first suggestion</small></span></button>` : ""}</div>` : "";
  const rejForm = f.reject ? `<div class="seo-fx-rej">
    <div class="seo-fx-lab">Why are you rejecting it? <span class="seo-note">Claude is told, so it doesn't suggest it again</span></div>
    <textarea class="seo-input" rows="2" maxlength="300" data-ch-why placeholder="e.g. we always write skin care as two words"></textarea>
    <div class="seo-fx-lab" style="margin-top:8px">Then</div>
    <div class="seo-fx-choices">${[
      ["keep", "Keep it on the list", "Just not this suggestion. Press Regenerate for other wording."],
      ["here", "Ignore it on this page", "It moves to Show ignored."],
      ["everywhere", "Never flag it again", isWord ? `“${esc(i.text)}” is added to your words.` : "On any page."],
    ].filter(([v]) => i.type !== "compliance" || v === "keep" || (v === "here" && c.can("seo.publish"))).map(([v, l, s], n, all) => `<label class="seo-fx-choice"><input type="radio" name="sc_${esc(i.id)}" value="${v}"${v === (all.some((x) => x[0] === "here") ? "here" : "keep") ? " checked" : ""}>
        <span><b>${l}</b><small>${s}</small></span></label>`).join("")}</div>
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-reject" type="button" data-ch-rejok="${esc(i.id)}"${f.busy ? " disabled" : ""}>${
        f.busy === "reject" ? spin + "Saving…" : "Reject it"}</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-rejno="${esc(i.id)}">Cancel</button></div></div>` : "";

  const bar = canFix ? `<div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-ch-accept="${esc(i.id)}"${!fix || f.busy ? " disabled" : ""}
        title="${fix ? "Change it on the live website now" : "Press Regenerate for wording to use"}">${
        f.busy === "accept" ? spin + "Updating the website…" : f.busy === "places" ? spin + "Finding each place on the page…" : "✓ Accept change"}</button>
      <button class="seo-fx-b is-reject${f.reject ? " is-on" : ""}" type="button" data-ch-rej="${esc(i.id)}"${f.busy ? " disabled" : ""}>✕ Reject</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-regen="${esc(i.id)}"${f.busy ? " disabled" : ""}>${
        f.busy === "regen" ? spin + "Writing options…" : (f.opts || []).length ? "↻ More options" : "↻ Regenerate"}</button>
      <span class="seo-sp"></span>
      ${isWord ? `<span class="seo-note">Changes every copy on this page</span>` : ""}
    </div>`
    : `<div class="seo-fx-bar">${canWork && (i.type !== "compliance" || c.can("seo.publish")) ? `<button class="seo-fx-b is-ghost" type="button" data-ch-ign="${esc(i.id)}">Ignore</button>` : ""}
        ${isWord && canManage ? `<button class="seo-fx-b is-ghost" type="button" data-ch-word="${esc(i.text)}">Add to my words</button>` : ""}</div>`;

  return `<div class="seo-fx">
    <div class="seo-fx-head"><span class="seo-pr-pill is-${tone}">${lab}</span>${summary}</div>
    ${i.why ? `<div class="seo-fx-why"><b>Why:</b> ${esc(i.why)}</div>` : ""}
    ${beforeAfter(i, fix)}${rej}${opts}${f.places ? placesHtml(i, f, fix) : bar}${rejForm}${errBox}
  </div>`;
}

/* ---------- The overlay (instead of the browser's pop-up) ---------- */
// askConfirm({ title, body (HTML), ok, tone: "accept" | "reject" }) → true / false
function askConfirm({ title, body, ok = "Confirm", tone = "accept" }) {
  injectCss();
  return new Promise((resolve) => {
    const before = document.activeElement;
    const ov = document.createElement("div");
    ov.className = "seo-fx-ov";
    ov.innerHTML = `<div class="seo-fx-modal" role="dialog" aria-modal="true" aria-labelledby="seo-fx-mt">
      <h3 id="seo-fx-mt">${esc(title)}</h3>
      <div class="seo-fx-mbody">${body}</div>
      <div class="seo-fx-bar seo-fx-mbar">
        <span class="seo-sp"></span>
        <button type="button" class="seo-fx-b is-ghost" data-x>Cancel</button>
        <button type="button" class="seo-fx-b is-${tone}" data-ok>${esc(ok)}</button>
      </div></div>`;
    const key = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === "Tab") {   // keep the keyboard inside the overlay
        const bs = [...ov.querySelectorAll("button,a[href]")];
        const i = bs.indexOf(document.activeElement);
        e.preventDefault();
        bs[(i + (e.shiftKey ? -1 : 1) + bs.length) % bs.length].focus();
      }
    };
    const done = (v) => {
      document.removeEventListener("keydown", key, true);
      ov.classList.add("is-out");
      setTimeout(() => ov.remove(), 120);
      before?.focus?.();
      resolve(v);
    };
    ov.addEventListener("click", (e) => {
      if (e.target === ov || e.target.closest("[data-x]")) done(false);
      else if (e.target.closest("[data-ok]")) done(true);
    });
    document.addEventListener("keydown", key, true);
    document.body.appendChild(ov);
    ov.querySelector("[data-ok]").focus();
  });
}

function dupsHtml(c, ui, list, canWork) {
  if (!list.length) return `<div class="seo-empty">No pages that say nearly the same thing, among the pages compared so far.</div>`;
  const canFix = c.can("seo.fix");
  const done = list.filter((x) => x.st?.status === "fixed" && x.st?.kind === "dup");
  const open = list.filter((x) => !done.includes(x));
  const line = (p) => {
    const pid = pageId(c, p);
    return `<div class="seo-ct-pp"><strong>${esc(titleIn(c.work, p))}</strong><div class="seo-note seo-w-mono">${esc(p)}</div>
      ${pid ? `<button class="seo-w-link" type="button" data-open="${esc(pid)}">Open page details</button>` : ""}</div>`;
  };
  const openHtml = open.length ? open.map((x) => `<div class="seo-card" data-fxcard>
      <div class="seo-row" style="margin:0 0 6px"><span class="seo-pr-pill is-${x.sim >= 70 ? "red" : "amber"}">${x.sim}% the same</span>
        <strong>${plural(x.shared, "paragraph")} repeat</strong></div>
      <div class="seo-ct-pair">${line(x.a)}${line(x.b)}</div>
      ${x.sample ? `<div class="seo-ct-q">“${esc(x.sample)}…”</div>` : ""}
      <p class="seo-note" style="margin:6px 0 0">Google usually shows only one of two near-identical pages. Rewrite the shared paragraphs on one of them
        so each page answers its own question, or make one the main page and merge the other into it (SEO → Pages → Clusters).</p>
      ${x.ignored ? `<p class="seo-note">Ignored by ${esc(x.st?.byName || "someone")}${x.st?.note ? `: ${esc(x.st.note)}` : ""}</p>` : ""}
      ${canFix && !x.ignored ? dupRewrite(c, x) : ""}
      <div class="seo-fx-bar">
        <button class="seo-fx-b is-ghost" type="button" data-cmp2="${esc(x.a)}|${esc(x.b)}">Compare them head to head</button>
        ${canWork ? (x.ignored ? `<button class="seo-fx-b is-ghost" type="button" data-ch-undo="${esc(x.id)}">Back to open</button>`
          : `<button class="seo-fx-b is-ghost" type="button" data-ch-ign="${esc(x.id)}">Ignore</button>`) : ""}
      </div>
    </div>`).join("") : `<div class="seo-empty">Nothing left to fix here. 👍</div>`;
  return openHtml + fixedFold(ui, done.length, whoOfList(done), done.map((x) => dupDone(c, x, canFix)).join(""));
}
// Choose the page, Claude rewrites the shared paragraphs, you check each one
function dupRewrite(c, x) {
  const F = DP.get(x.id) || {};
  const change = F.pick || dupDefault(c, x);
  const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
  const opt = (p, k) => {
    const pg = pageObj(c, p), on = npath(p) === npath(change);
    return `<button type="button" class="seo-fx-form${on ? " is-on" : ""}" data-ch-dppick="${esc(x.id)}|${k}" aria-pressed="${on}"${F.busy ? " disabled" : ""}>
      <span class="seo-fx-radio"></span><span><b>${esc(titleIn(c.work, p))}</b>
      <small>${pg ? `${c.h.fmtInt(pg.m28.clicks)} clicks from Google in 28 days` : "no clicks from Google"}</small></span></button>`;
  };
  let out = `<div class="seo-fx-dup">
    <div class="seo-fx-lab">Rewrite the shared paragraphs on</div>
    <div class="seo-fx-forms">${opt(x.a, "a")}${opt(x.b, "b")}</div>
    <p class="seo-note" style="margin:4px 0 0">Usually the page with fewer clicks, so the page Google prefers stays exactly as it is.</p>`;
  if (!F.items) {
    return out + `<div class="seo-fx-bar"><button class="seo-fx-b is-accept" type="button" data-ch-dpgo="${esc(x.id)}"${F.busy ? " disabled" : ""}>${
      F.busy === "go" ? spin + "Claude is rewriting… (about 30 seconds)" : `✍️ Rewrite them on “${esc(titleIn(c.work, change))}”`}</button></div>${errBox}</div>`;
  }
  const off = F.off || new Set();
  const n = F.items.length - off.size;
  out += `<div class="seo-fx-lab" style="margin-top:12px">${plural(F.items.length, "shared paragraph")}: check each new version</div>
    ${F.items.map((it, i) => `<div class="seo-fx-dpi${off.has(i) ? " is-off" : ""}">
      <div class="seo-fx-head">
        <button type="button" class="seo-fx-tog${off.has(i) ? "" : " is-on"}" data-ch-dptick="${esc(x.id)}|${i}" aria-pressed="${!off.has(i)}">
          <span class="seo-fx-check">${off.has(i) ? "" : "✓"}</span>${off.has(i) ? "Leave as it is" : "Use the new version"}</button>
        ${it.why ? `<span class="seo-note">${esc(it.why)}</span>` : ""}</div>
      <div class="seo-fx-ba">
        <div class="seo-fx-col is-now"><div class="seo-fx-lab">Now on both pages</div><div class="seo-fx-txt">${esc(it.old)}</div></div>
        <div class="seo-fx-arrow" aria-hidden="true">→</div>
        <div class="seo-fx-col is-new"><div class="seo-fx-lab">New version on this page</div>
          <textarea class="seo-input seo-fx-dpt" data-dp-text="${i}" rows="6" aria-label="New version of paragraph ${i + 1}">${esc(it.text)}</textarea></div></div>
      ${(it.flags || []).map((f) => `<small class="seo-fx-flag">⚠ ${esc(f)}. Reword it before using.</small>`).join("")}
    </div>`).join("")}
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-ch-dpapply="${esc(x.id)}"${!n || F.busy ? " disabled" : ""}>${
        F.busy === "apply" ? spin + "Changing the page…" : `✓ Use the new wording (${plural(n, "paragraph")})`}</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-dpgo="${esc(x.id)}"${F.busy ? " disabled" : ""}>${F.busy === "go" ? spin + "Writing…" : "↻ Write again"}</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-dpcancel="${esc(x.id)}"${F.busy ? " disabled" : ""}>Cancel</button>
    </div>${errBox}</div>`;
  return out;
}

// Rewritten from here: each paragraph, View, and one Undo
function dupDone(c, x, canFix) {
  const st = x.st, F = DP.get(x.id) || {};
  let res = [];
  try { res = JSON.parse(st.results || "[]"); } catch { res = []; }
  const ok = res.filter((r) => r.ok).length;
  const change = st.change || st.path;
  const other = st.other || (npath(change) === npath(x.a) ? x.b : x.a);
  const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
  return `<div class="seo-card"><div class="seo-fx is-done" style="margin:0">
    <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>Rewrote ${plural(ok, "paragraph")} on “${esc(titleIn(c.work, change))}”</strong>
      <span class="seo-sp"></span><span class="seo-note">${esc(st.byName || "")}${st.at ? " · " + esc(whenC(st.at)) : ""}</span></div>
    <div class="seo-note">So it no longer repeats “${esc(titleIn(c.work, other))}”</div>
    <ul class="seo-fx-res">${res.map((r) => `<li class="${r.ok ? "is-ok" : "is-bad"}"><span>${r.ok ? "✓" : "⚠"}</span>
      <span class="seo-note">“${esc(r.old)}…”${r.ok ? "" : " · " + esc(r.why || "")}</span>
      ${!r.ok && r.text ? `<details class="seo-fx-paste"><summary>New wording to paste in WordPress</summary><p>${esc(r.text)}</p></details>` : ""}</li>`).join("")}</ul>
    <div class="seo-fx-bar">
      ${st.link ? `<a class="seo-fx-b is-accept" href="${esc(st.link)}" target="_blank" rel="noopener">View live page ↗</a>` : ""}
      ${canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ch-dpundo="${esc(x.id)}"${F.busy ? " disabled" : ""}>${
        F.busy === "undo" ? spin + "Putting it back…" : "↶ Undo"}</button>` : ""}
      <span class="seo-sp"></span><span class="seo-note">The pair drops off once tonight's check reads the page again.</span>
    </div>${errBox}</div></div>`;
}


function faqHtml(c, list) {
  const w = c.work, H = w.health;
  const canFix = c.can("seo.fix");
  const inList = new Set(list.map((d) => npath(d.path)));
  const doneOf = (idf) => Object.values(H?.content?.deep || {})
    .filter((d) => d && d.path && !inList.has(npath(d.path)) && H.status?.[idf(d.path)]?.status === "fixed");
  const doneSchema = doneOf(faqId), doneSection = doneOf(wfId);
  if (!list.length && !doneSchema.length && !doneSection.length) {
    return `<div class="seo-empty">Every priority and cluster page has an FAQ section with FAQ schema.</div>`;
  }
  const cards = list.map((d) => {
    const pid = pageId(c, d.path);
    const head = `<div class="seo-row" style="margin:0 0 2px"><span class="seo-pr-pill is-amber">${d.faq ? "No FAQ schema" : "No FAQ section"}</span>
      <strong>${esc(titleIn(w, d.path))}</strong><span class="seo-sp"></span>
      ${pid ? `<button class="seo-btn" type="button" data-open="${esc(pid)}">Open page details</button>` : ""}</div>`;
    return `<div class="seo-card" data-fxcard>${head}${d.faq ? faqSchemaBody(c, d, canFix) : writeFaqBody(c, d, canFix)}</div>`;
  }).join("");
  const doneCard = (t, arr, html) => (arr.length ? `<div class="seo-card"><h3 style="margin:0 0 6px">${t}</h3>${arr.map(html).join("")}</div>` : "");
  return cards
    + doneCard("FAQ sections added from here", doneSection, (d) => insertDone(c, d.path, H.status[wfId(d.path)], "faq", canFix, WF.get(npath(d.path)) || {}, true))
    + doneCard("FAQ schema added from here", doneSchema, (d) => faqSchemaBody(c, d, canFix, true))
    + `<p class="seo-note">FAQ schema tells Google the questions and answers on the page. New FAQ sections need a clinician's sign-off.</p>`;
}

// A page with no FAQ section: Claude drafts one, you edit it, a clinician signs off, it goes on the page with its schema
function writeFaqBody(c, d, canFix) {
  const st = c.work.health.status?.[wfId(d.path)];
  const F = WF.get(npath(d.path)) || {};
  if (st?.status === "fixed") return insertDone(c, d.path, st, "faq", canFix, F);
  const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
  const me = npath(d.path);
  const qs = (c.work.queries || []).filter((q) => q.topic !== "__brand" && QUESTION.test(q.q))
    .map((q) => ({ q: q.q, x: q.pages.find((p) => npath(p.path) === me) })).filter((r) => r.x)
    .sort((a, b) => b.x.i - a.x.i).slice(0, 4);
  const intro = qs.length
    ? `<p class="seo-note" style="margin:4px 0 2px">People search these, so they make good FAQ questions:</p>
       <ul class="seo-ct-qs">${qs.map((r) => `<li>${esc(r.q)} <span class="seo-note">(${c.h.fmtInt(r.x.i)} impressions)</span></li>`).join("")}</ul>`
    : `<p class="seo-note" style="margin:4px 0 0">An FAQ section answers what patients ask (cost, sessions, downtime, results), and helps the page show for those searches.</p>`;
  if (!canFix) return intro;
  if (!F.items) {
    return `${intro}<div class="seo-fx-bar"><button class="seo-fx-b is-accept" type="button" data-ch-wfgo="${esc(d.path)}"${F.busy ? " disabled" : ""}>${
      F.busy === "go" ? spin + "Claude is writing… (about 20 seconds)" : "✨ Write FAQs"}</button></div>${errBox}`;
  }
  return `<div class="seo-fx-lab" style="margin-top:10px">Draft from Claude: check every answer is right for this page</div>
    <div class="seo-fx-wf">${F.items.map((x, i) => `<div class="seo-fx-wfi">
      <div class="seo-fx-wfn">${i + 1}</div>
      <div class="seo-fx-wfb">
        <input class="seo-input" data-wf-q="${i}" value="${esc(x.q)}" maxlength="200" placeholder="The question" aria-label="Question ${i + 1}">
        <textarea class="seo-input" data-wf-a="${i}" rows="3" maxlength="900" placeholder="The answer: 2 to 3 sentences" aria-label="Answer ${i + 1}">${esc(x.a)}</textarea>
        ${x.why ? `<small class="seo-note">${esc(x.why)}</small>` : ""}
        ${(x.flags || []).map((f) => `<small class="seo-fx-flag">⚠ ${esc(f)}. Reword it before adding.</small>`).join("")}</div>
      <button class="seo-fx-x" type="button" data-ch-wfrm="${esc(d.path)}|${i}" aria-label="Remove question ${i + 1}" title="Remove">✕</button></div>`).join("")}</div>
    <div class="seo-fx-bar" style="margin-top:6px">
      <button class="seo-fx-b is-ghost" type="button" data-ch-wfadd="${esc(d.path)}"${F.items.length >= 8 ? " disabled" : ""}>＋ Add a question</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-wfgo="${esc(d.path)}"${F.busy ? " disabled" : ""}>${F.busy === "go" ? spin + "Writing…" : "↻ Write again"}</button></div>
    ${whereHtml(F, "faq")}${signoffHtml(F, "faq")}
    <p class="seo-note" style="margin:8px 0 0">${F.schemaOk === false ? "Another plugin already adds FAQ schema to this page, so only the section is added."
      : "FAQ schema is added with it, so Google can show these questions in search."}</p>
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-ch-wfapply="${esc(d.path)}"${F.busy ? " disabled" : ""}>${
        F.busy === "apply" ? spin + "Adding it to the page…" : `✓ Add to the page (${plural(F.items.length, "question")})`}</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-wfcancel="${esc(d.path)}"${F.busy ? " disabled" : ""}>Cancel</button></div>${errBox}`;
}

// Where it goes: before one of the page's headings, near the top, or at the end
function whereHtml(F, kind) {
  const opts = kind === "review" ? [["top", "Near the top, under the main heading"]] : [];
  (F.outline || []).forEach((h) => opts.push(["before:" + h.text, `${h.level === 3 ? "— " : ""}Before “${h.text}”`]));
  opts.push(["end", "At the end of the page's content"]);
  const cur = F.where || (kind === "review" ? "top" : "end");
  return `<label class="seo-fx-lab" style="display:block;margin-top:12px">Where it goes
    <select class="seo-input seo-fx-where" data-where>${opts.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
}

// The clinician's sign-off: a tick, and who
function signoffHtml(F, kind) {
  const clin = STAFF.filter(isClin), others = STAFF.filter((p) => !isClin(p));
  const opt = (p) => {
    const v = whoOf(p);
    const l = p.quals && !String(p.quals).includes(p.name) ? `${p.name} (${p.quals})` : v;
    return v ? `<option value="${esc(v)}"${F.reviewer === v ? " selected" : ""}>${esc(l)}</option>` : "";
  };
  return `<div class="seo-fx-sign">
    <div class="seo-fx-lab">Clinician sign-off</div>
    <label class="seo-fx-signck"><input type="checkbox" data-sign-ok${F.checked ? " checked" : ""}>
      ${kind === "review" ? "They have reviewed this page's medical content" : "A clinician has checked these questions and answers"}</label>
    <select class="seo-input" data-sign-who aria-label="Who checked it"><option value="">${kind === "review" ? "Who reviewed it?" : "Who checked it?"}</option>
      ${clin.length ? `<optgroup label="Clinicians">${clin.map(opt).join("")}</optgroup>` : ""}
      ${others.length ? `<optgroup label="Others">${others.map(opt).join("")}</optgroup>` : ""}</select>
    ${kind === "review" ? `<small class="seo-note">The line uses their title and qualifications from Staff → Edit (e.g. “Dr Jane Smith, MBBS FRACGP”).</small>` : ""}
  </div>`;
}

// Added from here: what, who checked it, View and Undo
function insertDone(c, path, st, kind, canFix, F, compact) {
  const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
  const what = kind === "faq" ? `FAQ section added · ${plural(Number(st.count) || 0, "question")}${st.schema ? " with FAQ schema" : ""}` : "“Reviewed by” line added";
  return `<div class="seo-fx is-done">
    <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>${what}${compact ? `: ${esc(titleIn(c.work, path))}` : ""}</strong>
      <span class="seo-sp"></span><span class="seo-note">${esc(st.byName || "")}${st.at ? " · " + esc(whenC(st.at)) : ""}</span></div>
    <div class="seo-note">Checked by ${esc(st.reviewer || "")}${st.checked === false ? "" : st.verified ? " · seen on the live page"
      : " · not showing on the live page yet (the page cache can take a minute)"}</div>
    <div class="seo-fx-bar">
      ${st.link ? `<a class="seo-fx-b is-accept" href="${esc(st.link)}" target="_blank" rel="noopener">View live page ↗</a>` : ""}
      ${canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ch-insundo="${kind}|${esc(path)}"${F.busy ? " disabled" : ""}>${
        F.busy === "undo" ? spin + "Removing…" : "↶ Undo"}</button>` : ""}
    </div>${errBox}</div>`;
}

// Freshness: a page without a "medically reviewed by" line
function reviewBody(c, d, canFix) {
  const st = c.work.health.status?.[rvId(d.path)];
  const F = RV.get(npath(d.path)) || {};
  if (st?.status === "fixed") return insertDone(c, d.path, st, "review", canFix, F);
  if (!canFix || d.reviewed) return "";
  const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
  if (!F.outline) {
    return `<div class="seo-fx-bar"><button class="seo-fx-b is-ghost" type="button" data-ch-rvgo="${esc(d.path)}"${F.busy ? " disabled" : ""}>${
      F.busy === "go" ? spin + "Reading the page…" : "＋ Add a “medically reviewed by” line"}</button></div>${errBox}`;
  }
  return `<div class="seo-fx-rv">${signoffHtml(F, "review")}${whereHtml(F, "review")}
    <div class="seo-fx-lab" style="margin-top:10px">It will say</div>
    <div class="seo-fx-col is-new"><em>Medically reviewed by ${esc(F.reviewer || "[the person you choose]")} · ${esc(monthNow())}</em></div>
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-ch-rvapply="${esc(d.path)}"${F.busy ? " disabled" : ""}>${F.busy === "apply" ? spin + "Adding it…" : "✓ Add the line"}</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-rvcancel="${esc(d.path)}"${F.busy ? " disabled" : ""}>Cancel</button></div>${errBox}</div>`;
}
// A page with questions but no FAQ schema: find them, tick, add (or the result, with Undo)
function faqSchemaBody(c, d, canFix, compact) {
  const k = npath(d.path), st = c.work.health.status?.[faqId(d.path)];
  const F = FQ.get(k) || {};
  const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
  if (st?.status === "fixed") {
    return `<div class="seo-fx is-done">
      <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>FAQ schema added${compact ? `: ${esc(titleIn(c.work, d.path))}` : ""}</strong>
        <span class="seo-note">${plural(Number(st.count) || 0, "question")}</span><span class="seo-sp"></span>
        <span class="seo-note">${esc(st.byName || "")}${st.at ? " · " + esc(whenC(st.at)) : ""}</span></div>
      ${st.checked === false ? "" : `<div class="seo-note">${st.verified ? "Seen on the live page" : "Not showing on the live page yet: the page cache can take a minute"}</div>`}
      <div class="seo-fx-bar">
        ${st.link ? `<a class="seo-fx-b is-accept" href="https://search.google.com/test/rich-results?url=${encodeURIComponent(st.link)}" target="_blank" rel="noopener">Test it in Google ↗</a>` : ""}
        ${canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ch-fqundo="${esc(d.path)}"${F.busy ? " disabled" : ""}>${
          F.busy === "undo" ? spin + "Removing…" : "↶ Undo"}</button>` : ""}
      </div>${errBox}</div>`;
  }
  if (!canFix) {
    return `<p class="seo-note" style="margin:4px 0 0">The page has questions, but no FAQ schema. Someone with “fix wording on the website” access can add it from here.</p>`;
  }
  if (!F.pairs) {
    return `<p class="seo-note" style="margin:4px 0 0">The page has questions, but Google can't tell they're an FAQ. Add FAQ schema from the questions already on the page.</p>
      <div class="seo-fx-bar"><button class="seo-fx-b is-accept" type="button" data-ch-fqprev="${esc(d.path)}"${F.busy ? " disabled" : ""}>${
        F.busy === "prev" ? spin + "Reading the page…" : "Find the questions"}</button></div>${errBox}`;
  }
  const off = F.off || new Set();
  const n = F.pairs.length - off.size;
  return `<div class="seo-fx-lab" style="margin-top:8px">Questions found on the page: tick the ones to include</div>
    <div class="seo-fx-faqs">${F.pairs.map((p, i) => `<button type="button" class="seo-fx-faq${off.has(i) ? "" : " is-on"}" data-ch-fqtick="${esc(d.path)}|${i}" aria-pressed="${!off.has(i)}">
      <span class="seo-fx-check">${off.has(i) ? "" : "✓"}</span>
      <span class="seo-fx-otxt"><b>${esc(p.q)}</b><small>${esc(p.a.length > 220 ? p.a.slice(0, 219) + "…" : p.a)}</small>
        ${(p.flags || []).map((x) => `<small class="seo-fx-flag">⚠ ${esc(x)}. Left out unless you tick it.</small>`).join("")}</span></button>`).join("")}</div>
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-ch-fqapply="${esc(d.path)}"${!n || F.busy ? " disabled" : ""}>${
        F.busy === "apply" ? spin + "Adding it…" : `✓ Add FAQ schema (${plural(n, "question")})`}</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-fqcancel="${esc(d.path)}"${F.busy ? " disabled" : ""}>Cancel</button>
    </div>${errBox}`;
}

function freshHtml(c, list) {
  const w = c.work, H = w.health, canFix = c.can("seo.fix");
  const inList = new Set(list.map(({ d }) => npath(d.path)));
  const doneOf = (idf) => Object.values(H?.content?.deep || {})
    .filter((d) => d && d.path && !inList.has(npath(d.path)) && H.status?.[idf(d.path)]?.status === "fixed");
  const doneRv = doneOf(rvId), doneLk = doneOf(lkId);
  if (!list.length && !doneRv.length && !doneLk.length) return `<div class="seo-empty">Every priority and cluster page looks current and well supported.</div>`;
  return `${list.length ? `<div class="seo-card">${list.map(({ d, why }) => {
    const pid = pageId(c, d.path);
    const needLinks = (d.inbound || 0) < 3 || H.status?.[lkId(d.path)]?.status === "fixed";
    return `<div class="seo-ct-row" data-fxcard>
      <div class="seo-row" style="margin:0"><strong>${esc(titleIn(w, d.path))}</strong><span class="seo-sp"></span>
        ${pid ? `<button class="seo-w-link" type="button" data-open="${esc(pid)}">Open page details</button>` : ""}</div>
      <div>${why.map((x) => `<span class="seo-pr-pill is-grey" style="margin:2px 4px 0 0">${esc(x)}</span>`).join("")}</div>
      ${reviewBody(c, d, canFix)}${needLinks ? linkBody(c, d, canFix) : ""}</div>`;
  }).join("")}</div>` : ""}
  ${doneRv.length ? `<div class="seo-card"><h3 style="margin:0 0 6px">“Reviewed by” lines added from here</h3>
    ${doneRv.map((d) => insertDone(c, d.path, H.status[rvId(d.path)], "review", canFix, RV.get(npath(d.path)) || {}, true)).join("")}</div>` : ""}
  ${doneLk.length ? `<div class="seo-card"><h3 style="margin:0 0 6px">Links added from here</h3>
    ${doneLk.map((d) => linkBody(c, d, canFix, true)).join("")}</div>` : ""}
  <p class="seo-note">Links counted from the pages compared so far, so the numbers grow over the first week.</p>`;
}

// Freshness: a page few others link to. Claude finds sentences on related pages to link from.
function linkBody(c, d, canFix, compact) {
  const st = c.work.health.status?.[lkId(d.path)];
  const F = LK.get(npath(d.path)) || {};
  const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
  if (st?.status === "fixed") {
    let res = [];
    try { res = JSON.parse(st.results || "[]"); } catch { res = []; }
    const ok = res.filter((r) => r.ok).length;
    return `<div class="seo-fx is-done">
      <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>Linked from ${plural(ok, "page")}${compact ? `: ${esc(titleIn(c.work, d.path))}` : ""}</strong>
        <span class="seo-sp"></span><span class="seo-note">${esc(st.byName || "")}${st.at ? " · " + esc(whenC(st.at)) : ""}</span></div>
      <ul class="seo-fx-res">${res.map((r) => `<li class="${r.ok ? "is-ok" : "is-bad"}"><span>${r.ok ? "✓" : "⚠"}</span><b>${esc(r.title || r.from)}</b>
        <span class="seo-note">“${esc(r.anchor)}”${r.ok ? "" : " · " + esc(r.why || "")}</span>
        ${r.ok && r.link ? `<a class="seo-w-link" href="${esc(r.link)}" target="_blank" rel="noopener">View ↗</a>` : ""}</li>`).join("")}</ul>
      ${st.note ? `<div class="seo-note">${esc(st.note)}</div>` : ""}
      <div class="seo-fx-bar">${canFix ? `<button class="seo-fx-b is-ghost" type="button" data-ch-lkundo="${esc(d.path)}"${F.busy ? " disabled" : ""}>${
        F.busy === "undo" ? spin + "Removing…" : "↶ Undo every link"}</button>` : ""}
        <span class="seo-sp"></span><span class="seo-note">The count of pages linking here updates tonight.</span></div>${errBox}</div>`;
  }
  if (!canFix) return "";
  if (!F.links) {
    return `<div class="seo-fx-bar"><button class="seo-fx-b is-ghost" type="button" data-ch-lkgo="${esc(d.path)}"${F.busy ? " disabled" : ""}>${
      F.busy === "go" ? spin + "Reading related pages… (about 30 seconds)" : "🔗 Find places to link here"}</button></div>${errBox}`;
  }
  const off = F.off || new Set();
  const n = F.links.length - off.size;
  return `<div class="seo-fx-lab" style="margin-top:10px">Links to add: the underlined words become a link to this page</div>
    ${F.links.length ? `<div class="seo-fx-faqs">${F.links.map((l, i) => {
      const p = ctxParts(l.ctx, l.anchor);
      const s = p ? `${esc(p[0])}<u class="seo-fx-a">${esc(p[1])}</u>${esc(p[2])}` : esc(l.ctx);
      return `<button type="button" class="seo-fx-faq${off.has(i) ? "" : " is-on"}" data-ch-lktick="${esc(d.path)}|${i}" aria-pressed="${!off.has(i)}">
        <span class="seo-fx-check">${off.has(i) ? "" : "✓"}</span>
        <span class="seo-fx-otxt"><b>On “${esc(l.fromTitle || l.from)}”</b><span class="seo-fx-lctx">${s}</span>${l.why ? `<small>${esc(l.why)}</small>` : ""}</span></button>`;
    }).join("")}</div>` : `<p class="seo-note">No natural places found on the related pages. Adding the page to a topic or cluster in Settings gives Claude more to work with.</p>`}
    ${(F.skipped || []).length ? `<p class="seo-note" style="margin:6px 0 0">Already link here: ${F.skipped.map((s) => esc(s.title || s.from)).join(", ")}</p>` : ""}
    <div class="seo-fx-bar">
      ${F.links.length ? `<button class="seo-fx-b is-accept" type="button" data-ch-lkapply="${esc(d.path)}"${!n || F.busy ? " disabled" : ""}>${
        F.busy === "apply" ? spin + "Adding the links…" : `✓ Add ${plural(n, "link")}`}</button>` : ""}
      <button class="seo-fx-b is-ghost" type="button" data-ch-lkcancel="${esc(d.path)}"${F.busy ? " disabled" : ""}>Cancel</button></div>${errBox}`;
}

// Site health → Issues → "images have no alt text": Claude describes them, you check, it's saved to WordPress
export function altBody(c, path) {
  injectCss();
  const st = c.work.health.status?.[alId(path)];
  const F = AL.get(npath(path)) || {};
  const errBox = F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : "";
  if (st?.status === "fixed") {
    let res = [];
    try { res = JSON.parse(st.results || "[]"); } catch { res = []; }
    return `<div class="seo-fx is-done">
      <div class="seo-fx-head"><span class="seo-fx-tick">✓</span><strong>Alt text saved for ${plural(Number(st.count) || 0, "image")}</strong>
        <span class="seo-sp"></span><span class="seo-note">${esc(st.byName || "")}${st.at ? " · " + esc(whenC(st.at)) : ""}</span></div>
      <ul class="seo-fx-res">${res.map((r) => {
        const ok = r.library || r.page;
        const where = [r.library ? "saved to the image in the Media Library" : "", r.page ? "added on this page" : ""].filter(Boolean).join(" · ")
          || "not found in WordPress: it may come from the theme or a plugin";
        return `<li class="${ok ? "is-ok" : "is-bad"}"><span>${ok ? "✓" : "⚠"}</span><b>${esc(r.alt || "(decorative)")}</b><span class="seo-note">${esc(where)}</span></li>`;
      }).join("")}</ul>
      ${st.left != null ? `<div class="seo-note">${st.left ? `${plural(st.left, "image")} on the page still ${st.left === 1 ? "has" : "have"} no alt text.` : "Every image on the page now has alt text."}</div>` : ""}
      <div class="seo-fx-bar">${c.can("seo.fix") ? `<button class="seo-fx-b is-ghost" type="button" data-ch-alundo="${esc(path)}"${F.busy ? " disabled" : ""}>${
        F.busy === "undo" ? spin + "Putting it back…" : "↶ Undo"}</button>` : ""}
        <span class="seo-sp"></span><span class="seo-note">This issue clears at the next Site health check (about 8am).</span></div>${errBox}</div>`;
  }
  if (!F.images) {
    return `<div class="seo-fx-bar"><button class="seo-fx-b is-accept" type="button" data-ch-algo="${esc(path)}"${F.busy ? " disabled" : ""}>${
      F.busy === "go" ? spin + "Claude is looking at the images…" : "✨ Write alt text"}</button></div>${errBox}`;
  }
  return `<div data-fxcard><div class="seo-fx-lab" style="margin-top:10px">Check each description${F.skipped ? ` <span class="seo-note">(${plural(F.skipped, "image")} couldn't be read)</span>` : ""}</div>
    <div class="seo-fx-alts">${F.images.map((m, i) => `<div class="seo-fx-alt">
      <img src="${esc(m.src)}" alt="" loading="lazy" referrerpolicy="no-referrer">
      <div class="seo-fx-wfb">
        <input class="seo-input" data-al-alt="${i}" value="${esc(m.alt)}" maxlength="200" placeholder="What the image shows" aria-label="Alt text for image ${i + 1}">
        <label class="seo-check"><input type="checkbox" data-al-dec="${i}"${m.decorative ? " checked" : ""}> Decorative: no description needed</label>
        ${(m.flags || []).map((f) => `<small class="seo-fx-flag">⚠ ${esc(f)}</small>`).join("")}
        <small class="seo-note seo-w-mono">${esc(m.src.split("/").pop().split("?")[0])}</small></div></div>`).join("")}</div>
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-ch-alapply="${esc(path)}"${F.busy ? " disabled" : ""}>${
        F.busy === "apply" ? spin + "Saving…" : `✓ Save alt text (${plural(F.images.length, "image")})`}</button>
      <button class="seo-fx-b is-ghost" type="button" data-ch-alcancel="${esc(path)}"${F.busy ? " disabled" : ""}>Cancel</button></div>${errBox}</div>`;
}

// Advertising wording can only be left with a clinician's name and a reason (Site health and Proofreading)
export const adOkNote = (ok) => `Approved by ${ok.by}: ${ok.why}`;
export function askAdOk(text, why = "") {   // → { by, why }, or null when cancelled
  return new Promise((resolve) => {
    let out = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog";
    dlg.innerHTML = `<form class="lh-form">
      <div class="lh-dialog-head"><h3>Allow this wording?</h3></div>
      <p>${esc(text)}</p>
      <label class="lh-field"><span class="lh-label">Which clinician approved it?</span>
        <select name="by" class="fe-input"><option value="">Loading the list…</option></select></label>
      <label class="lh-field"><span class="lh-label">Why is it fine?</span>
        <textarea name="why" class="fe-input" rows="3" maxlength="300">${esc(why)}</textarea></label>
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-x>Cancel</button>
        <button type="submit" class="lh-btn is-primary">Allow it</button></div></form>`;
    const fm = dlg.querySelector("form"), er = dlg.querySelector(".lh-error");
    loadStaff().then(() => {
      const clin = STAFF.filter(isClin), list = (clin.length ? clin : STAFF).filter((p) => p.name);
      fm.elements.by.innerHTML = `<option value="">${list.length ? "Choose a clinician" : "The list didn't load. Close this and try again."}</option>`
        + list.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join("");
    });
    dlg.querySelector("[data-x]").addEventListener("click", () => dlg.close());
    fm.addEventListener("submit", (e) => {
      e.preventDefault();
      const by = fm.elements.by.value, w = fm.elements.why.value.replace(/\s+/g, " ").trim();
      if (!by || w.length < 5) {
        er.textContent = !by ? "Choose the clinician who approved it." : "Add a short reason.";
        er.hidden = false;
        return;
      }
      out = { by, why: w };
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

/* ---------- clicks (called by seo-health.js) ---------- */

export async function contentClick(e, c, ui, redraw) {
  const t = e.target.closest("[data-ch-cat],[data-ch-tdone],[data-ch-cfix],[data-ch-gundo],[data-ch-recheckall],[data-ch-ign],[data-ch-undo],[data-ch-word],[data-ch-showign]," +
    "[data-ch-accept],[data-ch-rej],[data-ch-rejok],[data-ch-rejno],[data-ch-regen],[data-ch-pick],[data-ch-fundo],[data-ch-recheck]," +
    "[data-ch-place],[data-ch-placeall],[data-ch-placeno]," +
    "[data-ch-tpick],[data-ch-tprev],[data-ch-tapply],[data-ch-tcancel],[data-ch-tundo]," +
    "[data-ch-fqprev],[data-ch-fqtick],[data-ch-fqapply],[data-ch-fqcancel],[data-ch-fqundo]," +
    "[data-ch-wfgo],[data-ch-wfadd],[data-ch-wfrm],[data-ch-wfapply],[data-ch-wfcancel],[data-ch-rvgo],[data-ch-rvapply],[data-ch-rvcancel],[data-ch-insundo]," +
    "[data-ch-lkgo],[data-ch-lktick],[data-ch-lkapply],[data-ch-lkcancel],[data-ch-lkundo]," +
    "[data-ch-algo],[data-ch-alapply],[data-ch-alcancel],[data-ch-alundo]," +
    "[data-ch-dppick],[data-ch-dpgo],[data-ch-dptick],[data-ch-dpapply],[data-ch-dpcancel],[data-ch-dpundo]");
  if (!t) return false;
  const d = t.dataset, w = c.work, H = w.health;
  if (d.chCat) { ui.ccat = d.chCat; ui.cign = false; redraw(); return true; }
  if (d.chShowign !== undefined) { ui.cign = !ui.cign; redraw(); return true; }
  if (d.chTdone !== undefined) { ui.cdone = !ui.cdone; redraw(); return true; }
  if (d.chRecheck) { await recheckPages(c, redraw, [d.chRecheck]); return true; }
  if (d.chCfix !== undefined) { ui.cfix = !ui.cfix; redraw(); return true; }
  if (d.chRecheckall !== undefined) { await recheckPages(c, redraw); return true; }
  if (d.chGundo) {   // Undo a fix the re-check has already cleared from the list
    const id = d.chGundo, s = H?.status?.[id] || {};
    const f = FX.get(id) || {};
    FX.set(id, f);
    const yes = await askConfirm({ title: "Put the old wording back?", ok: "↶ Yes, put it back", tone: "reject",
      body: `<div class="seo-fx-mpage"><b>${esc(titleIn(w, s.path))}</b><span class="seo-note seo-w-mono">${esc(s.path || "")}</span></div>
        <div class="seo-fx-sum" style="margin:10px 0"><del class="seo-fx-del">${esc(s.to || "")}</del> → <ins class="seo-fx-ins">${esc(s.from || "")}</ins></div>
        <ul class="seo-fx-mlist"><li>It goes live straight away, and the Change log notes it.</li>
          <li>If someone has edited the page in WordPress since, it can't be put back from here.</li></ul>` });
    if (!yes) return true;
    f.busy = "undo"; f.err = ""; redraw();
    try {
      const r = await fixApi("fixUndo", { issueId: id });
      H.status[id] = r.rec;
      FX.delete(id);
      toast("Put back");
      if (s.path) recheckPages(c, redraw, [s.path]);   // the problem shows again once the page is read
    } catch (err) { f.err = fixErr(err); f.editUrl = err?.editUrl || ""; }
    finally { f.busy = ""; redraw(); }
    return true;
  }
  if (d.chTpick || d.chTprev || d.chTapply || d.chTcancel || d.chTundo) { await termClick(d, c, redraw); return true; }
  if (d.chFqprev || d.chFqtick || d.chFqapply || d.chFqcancel || d.chFqundo) { await faqClick(d, c, redraw); return true; }
  if (d.chLkgo || d.chLktick || d.chLkapply || d.chLkcancel || d.chLkundo) { await lkClick(d, c, redraw); return true; }
  if (d.chDppick || d.chDpgo || d.chDptick || d.chDpapply || d.chDpcancel || d.chDpundo) { await dpClick(t, d, c, redraw); return true; }
  if (d.chAlgo || d.chAlapply || d.chAlcancel || d.chAlundo) { await alClick(t, d, c, redraw); return true; }
  if (d.chWfgo || d.chWfadd || d.chWfrm || d.chWfapply || d.chWfcancel || d.chRvgo || d.chRvapply || d.chRvcancel || d.chInsundo) {
    await insClick(t, d, c, redraw);
    return true;
  }
  const fxId = d.chAccept || d.chRej || d.chRejok || d.chRejno || d.chRegen || d.chFundo || (d.chPick ? d.chPick.split("|")[0] : "")
    || (d.chPlace ? d.chPlace.split("|")[0] : "") || d.chPlaceall || d.chPlaceno;
  if (fxId) { await fixClick(t, d, fxId, c, redraw); return true; }

  if (d.chWord) {
    const word = d.chWord.toLowerCase().slice(0, 40);
    t.disabled = true;
    try {
      await setDoc(doc(db, "seo_settings", "main"),
        { spellWords: arrayUnion(word), updatedBy: auth.currentUser?.uid || "", updatedAt: serverTimestamp() }, { merge: true });
      w.settings = { ...(w.settings || {}), spellWords: [...new Set([...(w.settings?.spellWords || []), word])] };
      toast(`“${word}” won't be flagged again`);
      redraw();
    } catch (err) { t.disabled = false; toast(/permission/i.test(err.message || "") ? "You need SEO settings access to add words." : err.message, true); }
    return true;
  }

  const id = d.chIgn || d.chUndo;
  const deep = Object.values(H?.content?.deep || {});
  let item = deep.flatMap((x) => contentIssues(w, x.path)).find((i) => i.id === id);
  let key, label, path;
  if (item) { key = item.type + ":" + item.text; label = `${(TYPE[item.type] || ["Check"])[0]}: ${item.text}`; path = item.path; }
  else {
    const dd = (H?.content?.dups || []).find((x) => dupId(x.a, x.b) === id);
    const g = dd ? null : (H?.content?.consist || []).find((x) => groupId(x.key) === id);
    if (dd) { key = "dup:" + npath(dd.a) + "|" + npath(dd.b); label = `Duplicate content: ${dd.a} and ${dd.b}`; path = dd.a; }
    else if (g) {
      key = "consist:" + g.key; label = `Written different ways: ${g.forms.map((f) => f.f).join(" / ")}`;
      path = g.forms[0]?.pages?.[0] || "/";
    } else return true;
  }
  let note = "";
  if (d.chIgn) {
    if (item && item.type === "compliance") {
      if (!c.can("seo.publish")) { toast("Someone who can publish decides this.", true); return true; }
      const ok = await askAdOk(item.text);
      if (!ok) return true;
      note = adOkNote(ok);
    } else {
      note = prompt("Why ignore this? (optional)", "");
      if (note === null) return true;
    }
  }
  t.disabled = true;
  try {
    const data = {
      key: key.slice(0, 300), label: label.slice(0, 300), path, status: d.chIgn ? "ignored" : "open",
      note: String(note || "").slice(0, 1000), by: auth.currentUser?.uid || "",
      byName: c.staff?.name || c.staff?.displayName || auth.currentUser?.displayName || "", at: serverTimestamp(),
    };
    await setDoc(doc(db, "seo_issues", id), data);
    H.status = H.status || {};
    H.status[id] = { ...data, at: new Date() };
    toast(d.chIgn ? "Ignored" : "Back on the list");
    redraw();
  } catch (err) { t.disabled = false; toast(/permission/i.test(err.message || "") ? "You don't have permission to do that." : err.message, true); }
  return true;
}

/* ---------- Duplicate content (Apps Script: dupFind / dupApply / termUndo) ---------- */

async function dpClick(t, d, c, redraw) {
  const w = c.work, H = w.health;
  H.status = H.status || {};
  const raw = String(d.chDppick || d.chDpgo || d.chDptick || d.chDpapply || d.chDpcancel || d.chDpundo);
  const id = raw.split("|")[0];
  const x = (H?.content?.dups || []).find((y) => dupId(y.a, y.b) === id);
  if (!x) return;
  const F = DP.get(id) || {};
  DP.set(id, F);
  F.off = F.off || new Set();
  const card = t.closest("[data-fxcard]");
  if (card && F.items) {   // what's been edited, before the card is drawn again
    card.querySelectorAll("[data-dp-text]").forEach((el) => { const it = F.items[Number(el.dataset.dpText)]; if (it) it.text = el.value.trim(); });
  }
  const change = F.pick || dupDefault(c, x);
  const other = npath(change) === npath(x.a) ? x.b : x.a;

  if (d.chDppick) {
    const p = raw.split("|")[1] === "a" ? x.a : x.b;
    if (npath(p) !== npath(change)) { F.pick = p; F.items = null; F.off = new Set(); F.err = ""; }
    redraw();
    return;
  }
  if (d.chDptick) {
    const i = Number(raw.split("|")[1]);
    if (F.off.has(i)) F.off.delete(i); else F.off.add(i);
    redraw();
    return;
  }
  if (d.chDpcancel) { DP.delete(id); redraw(); return; }
  if (d.chDpgo) {
    F.busy = "go"; F.err = ""; redraw();
    try {
      const r = await fixApi("dupFind", { change, other });
      F.items = r.items || [];
      F.off = new Set(F.items.map((it, i) => ((it.flags || []).length ? i : -1)).filter((i) => i >= 0));   // flagged ones start as "leave"
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }
  if (d.chDpapply) {
    const items = (F.items || []).filter((_, i) => !F.off.has(i)).map((it) => ({ old: it.old, text: String(it.text || "").trim() }));
    if (items.some((it) => it.text.length < 20)) { F.err = "Each new version needs a full paragraph, or set it to Leave as it is."; redraw(); return; }
    if (!items.length) return;
    const yes = await askConfirm({ title: `Change ${plural(items.length, "paragraph")} on “${titleIn(w, change)}”?`, ok: "✓ Yes, change them",
      body: `<div class="seo-fx-mpage"><b>${esc(titleIn(w, change))}</b><span class="seo-note seo-w-mono">${esc(change)}</span></div>${ownWarn(w, change)}
        <ul class="seo-fx-mlist"><li>Only this page changes. “${esc(titleIn(w, other))}” stays exactly as it is.</li>
          <li>Live straight away, added to the Change log, and one <b>Undo</b> puts every paragraph back.</li></ul>` });
    if (!yes) return;
    F.busy = "apply"; F.err = ""; redraw();
    try {
      const r = await fixApi("dupApply", { issueId: id, change, other, items });
      H.status[id] = r.rec;
      DP.delete(id);
      toast("Paragraphs rewritten ✓");
      redraw();
      recheckPages(c, redraw, [change]);   // proofread the new wording straight away
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }
  if (d.chDpundo) {
    const yes = await askConfirm({ title: "Put the old paragraphs back?", ok: "↶ Yes, put them back", tone: "reject",
      body: `<ul class="seo-fx-mlist"><li>The page goes back to the wording it shared with the other page.</li>
        <li>If the page has been edited in WordPress since, it can't be put back from here.</li></ul>` });
    if (!yes) return;
    F.busy = "undo"; F.err = ""; redraw();
    try {
      const r = await fixApi("termUndo", { issueId: id });
      H.status[id] = r.rec;
      toast(r.left ? "Partly put back: one or more paragraphs were edited since" : "Put back");
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
  }
}

/* ---------- Links (Apps Script: linkFind / linkApply / termUndo) and alt text (altFind / altApply / fixUndo) ---------- */

async function lkClick(d, c, redraw) {
  const H = c.work.health;
  H.status = H.status || {};
  const raw = String(d.chLkgo || d.chLktick || d.chLkapply || d.chLkcancel || d.chLkundo);
  const path = d.chLktick ? raw.slice(0, raw.lastIndexOf("|")) : raw;
  const k = npath(path), id = lkId(path);
  const F = LK.get(k) || {};
  LK.set(k, F);
  F.off = F.off || new Set();

  if (d.chLktick) {
    const i = Number(raw.slice(raw.lastIndexOf("|") + 1));
    if (F.off.has(i)) F.off.delete(i); else F.off.add(i);
    redraw();
    return;
  }
  if (d.chLkcancel) { LK.delete(k); redraw(); return; }
  if (d.chLkgo) {
    F.busy = "go"; F.err = ""; redraw();
    try { const r = await fixApi("linkFind", { path }); F.links = r.links || []; F.skipped = r.skipped || []; F.off = new Set(); }
    catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }
  if (d.chLkapply) {
    const links = (F.links || []).filter((_, i) => !F.off.has(i));
    if (!links.length) return;
    const yes = await askConfirm({ title: `Add ${plural(links.length, "link")} to “${titleIn(c.work, path)}”?`, ok: "✓ Yes, add them",
      body: `<ul class="seo-fx-mlist">${links.map((l) => `<li>On <b>${esc(l.fromTitle || l.from)}</b>: “${esc(l.anchor)}”</li>`).join("")}</ul>
        <ul class="seo-fx-mlist"><li>The words stay the same. They just become a link. Live straight away.</li>
          <li>It's added to the Change log, and one <b>Undo</b> removes every link.</li></ul>` });
    if (!yes) return;
    F.busy = "apply"; F.err = ""; redraw();
    try {
      const r = await fixApi("linkApply", { issueId: id, path, links: links.map((l) => ({ from: l.from, anchor: l.anchor })) });
      H.status[id] = r.rec;
      LK.delete(k);
      toast("Links added ✓");
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }
  if (d.chLkundo) {
    const yes = await askConfirm({ title: "Remove every link added here?", ok: "↶ Yes, remove them", tone: "reject",
      body: `<ul class="seo-fx-mlist"><li>The words stay. Only the links are removed.</li>
        <li>A page edited in WordPress since can't be changed back from here: it's listed if so.</li></ul>` });
    if (!yes) return;
    F.busy = "undo"; F.err = ""; redraw();
    try {
      const r = await fixApi("termUndo", { issueId: id });
      H.status[id] = r.rec;
      toast(r.left ? `Removed, except on ${plural(r.left, "page")} edited since` : "Links removed");
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
  }
}

async function alClick(t, d, c, redraw) {
  const H = c.work.health;
  H.status = H.status || {};
  const path = String(d.chAlgo || d.chAlapply || d.chAlcancel || d.chAlundo);
  const k = npath(path), id = alId(path);
  const F = AL.get(k) || {};
  AL.set(k, F);
  const card = t.closest("[data-fxcard]");
  if (card && F.images) {   // what's typed, before the card is drawn again
    card.querySelectorAll("[data-al-alt]").forEach((el) => { const m = F.images[Number(el.dataset.alAlt)]; if (m) m.alt = el.value.trim(); });
    card.querySelectorAll("[data-al-dec]").forEach((el) => { const m = F.images[Number(el.dataset.alDec)]; if (m) m.decorative = el.checked; });
  }
  if (d.chAlcancel) { AL.delete(k); redraw(); return; }
  if (d.chAlgo) {
    F.busy = "go"; F.err = ""; redraw();
    try { const r = await fixApi("altFind", { path }); F.images = r.images || []; F.skipped = r.skipped || 0; }
    catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }
  if (d.chAlapply) {
    const items = (F.images || []).map((m) => ({ src: m.src, alt: m.decorative ? "" : m.alt }));
    const missing = (F.images || []).filter((m) => !m.decorative && String(m.alt || "").length < 3).length;
    if (missing) { F.err = `${plural(missing, "image")} still ${missing === 1 ? "needs" : "need"} a description, or tick Decorative.`; redraw(); return; }
    const yes = await askConfirm({ title: `Save alt text for ${plural(items.length, "image")}?`, ok: "✓ Yes, save it",
      body: `${ownWarn(c.work, path)}<ul class="seo-fx-mlist">${items.map((x) => `<li>${x.alt ? esc(x.alt) : "<i>Decorative</i>"}</li>`).join("")}</ul>
        <ul class="seo-fx-mlist"><li>Saved to each image in the Media Library, so every page using it gets it too.</li>
          <li>It's added to the Change log, and you can <b>Undo</b> it.</li></ul>` });
    if (!yes) return;
    F.busy = "apply"; F.err = ""; redraw();
    try {
      const r = await fixApi("altApply", { issueId: id, path, items });
      H.status[id] = r.rec;
      AL.delete(k);
      toast("Alt text saved ✓");
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }
  if (d.chAlundo) {
    const yes = await askConfirm({ title: "Put the old alt text back?", ok: "↶ Yes, put it back", tone: "reject",
      body: `<ul class="seo-fx-mlist"><li>The images go back to how they were, in the Media Library and on this page.</li></ul>` });
    if (!yes) return;
    F.busy = "undo"; F.err = ""; redraw();
    try { const r = await fixApi("fixUndo", { issueId: id }); H.status[id] = r.rec; toast("Put back"); }
    catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
  }
}

/* ---------- New sections (Apps Script: faqWrite / pageOutline / insertApply, and fixUndo) ---------- */

// What's typed and chosen in the card, kept before the card is drawn again
function syncCard(card, F) {
  if (!card) return;
  if (F.items) {
    card.querySelectorAll("[data-wf-q]").forEach((el) => { const x = F.items[Number(el.dataset.wfQ)]; if (x) x.q = el.value; });
    card.querySelectorAll("[data-wf-a]").forEach((el) => { const x = F.items[Number(el.dataset.wfA)]; if (x) x.a = el.value; });
  }
  const ok = card.querySelector("[data-sign-ok]"), who = card.querySelector("[data-sign-who]"), wh = card.querySelector("[data-where]");
  if (ok) F.checked = ok.checked;
  if (who) F.reviewer = who.value;
  if (wh) F.where = wh.value;
}
// FAQs go just above a "Book" or "Contact" heading if there is one, otherwise at the end
const faqWhere = (outline) => {
  const h = (outline || []).find((x) => /\b(book|contact|consult|enquir|get started|next step)/i.test(x.text));
  return h ? "before:" + h.text : "end";
};
const whereText = (where) => (where === "end" ? "at the end of the page's content" : where === "top" ? "near the top, under the main heading"
  : `before “${where.slice(7)}”`);

async function insClick(t, d, c, redraw) {
  const w = c.work, H = w.health;
  H.status = H.status || {};
  const raw = String(d.chWfgo || d.chWfadd || d.chWfrm || d.chWfapply || d.chWfcancel || d.chRvgo || d.chRvapply || d.chRvcancel || d.chInsundo);
  let path = raw, kind = d.chRvgo || d.chRvapply || d.chRvcancel ? "review" : "faq", idx = -1;
  if (d.chWfrm) { idx = Number(raw.slice(raw.lastIndexOf("|") + 1)); path = raw.slice(0, raw.lastIndexOf("|")); }
  if (d.chInsundo) { kind = raw.split("|")[0]; path = raw.slice(raw.indexOf("|") + 1); }
  const k = npath(path), MAP = kind === "review" ? RV : WF;
  const id = kind === "review" ? rvId(path) : wfId(path);
  const F = MAP.get(k) || {};
  MAP.set(k, F);
  syncCard(t.closest("[data-fxcard]"), F);

  if (d.chWfcancel || d.chRvcancel) { MAP.delete(k); redraw(); return; }
  if (d.chWfrm) { F.items.splice(idx, 1); redraw(); return; }
  if (d.chWfadd) { F.items.push({ q: "", a: "", flags: [] }); redraw(); return; }

  if (d.chWfgo || d.chRvgo) {
    F.busy = "go"; F.err = ""; redraw();
    try {
      const [r] = await Promise.all([fixApi(kind === "faq" ? "faqWrite" : "pageOutline", { path }), loadStaff()]);
      F.outline = r.outline || [];
      if (kind === "faq") { F.items = r.items || []; F.schemaOk = r.schemaOk !== false; if (!F.where) F.where = faqWhere(F.outline); }
      else if (r.reviewed) { F.err = "This page already has a “reviewed by” line. Press Re-check this page on the Spelling tab to update the list."; F.outline = null; }
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }

  if (d.chWfapply || d.chRvapply) {
    if (!F.checked || !F.reviewer) { F.err = "Tick that a clinician has checked it, and choose who."; redraw(); return; }
    const items = kind === "faq" ? (F.items || []).map((x) => ({ q: String(x.q || "").trim(), a: String(x.a || "").trim() })).filter((x) => x.q && x.a) : [];
    if (kind === "faq" && items.length < 2) { F.err = "Add at least 2 questions, each with an answer."; redraw(); return; }
    const yes = await askConfirm({
      title: kind === "faq" ? "Add this FAQ section to the live page?" : "Add the “reviewed by” line to the live page?",
      ok: kind === "faq" ? "✓ Yes, add it" : "✓ Yes, add the line",
      body: `<div class="seo-fx-mpage"><b>${esc(titleIn(w, path))}</b><span class="seo-note seo-w-mono">${esc(path)}</span></div>${ownWarn(w, path)}
        ${kind === "faq" ? `<ul class="seo-fx-mlist">${items.map((x) => `<li>${esc(x.q)}</li>`).join("")}</ul>`
          : `<div class="seo-fx-col is-new" style="margin-top:10px"><em>Medically reviewed by ${esc(F.reviewer)} · ${esc(monthNow())}</em></div>`}
        <ul class="seo-fx-mlist"><li>It goes ${esc(whereText(F.where || (kind === "faq" ? "end" : "top")))}, live straight away.</li>
          <li>Checked by <b>${esc(F.reviewer)}</b>. That's saved in the Change log.</li>
          <li>You can <b>Undo</b> it afterwards.</li></ul>`,
    });
    if (!yes) return;
    F.busy = "apply"; F.err = ""; redraw();
    try {
      const r = await fixApi("insertApply", { issueId: id, path, kind, where: F.where || (kind === "faq" ? "end" : "top"),
        items: kind === "faq" ? items : undefined, reviewer: F.reviewer, checked: F.checked === true });
      H.status[id] = r.rec;
      MAP.delete(k);
      toast(kind === "faq" ? "FAQ section added ✓" : "“Reviewed by” line added ✓");
      redraw();
      recheckPages(c, redraw, [path]);
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }

  if (d.chInsundo) {
    const yes = await askConfirm({ title: kind === "faq" ? "Remove the FAQ section?" : "Remove the “reviewed by” line?",
      ok: "↶ Yes, remove it", tone: "reject",
      body: `<ul class="seo-fx-mlist"><li>The page goes back to how it was before it was added${kind === "faq" ? ", FAQ schema included" : ""}.</li>
        <li>If the page has been edited in WordPress since, it can't be removed from here.</li></ul>` });
    if (!yes) return;
    F.busy = "undo"; F.err = ""; redraw();
    try {
      const r = await fixApi("fixUndo", { issueId: id });
      H.status[id] = r.rec;
      MAP.delete(k);
      toast("Removed");
      redraw();
      recheckPages(c, redraw, [path]);
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
  }
}
/* ---------- Consistency across pages (Apps Script: termPreview / termApply / termUndo) ---------- */

async function termClick(d, c, redraw) {
  const w = c.work, H = w.health;
  H.status = H.status || {};
  const gid = String(d.chTpick || d.chTprev || d.chTapply || d.chTcancel || d.chTundo).split("|")[0];
  const g = (H?.content?.consist || []).find((x) => groupId(x.key) === gid);
  if (!g) return;
  const T = TM.get(gid) || {};
  TM.set(gid, T);
  const pick = T.pick || g.forms[0].f;

  if (d.chTpick) {
    const f = g.forms[Number(d.chTpick.split("|")[1])];
    if (f) { T.pick = f.f; T.prev = null; T.err = ""; }
    redraw();
    return;
  }
  if (d.chTcancel) { T.prev = null; T.err = ""; redraw(); return; }
  if (d.chTprev) {
    T.busy = "prev"; T.err = ""; redraw();
    try { const r = await fixApi("termPreview", { key: g.key, to: pick }); T.prev = r.pages || []; }
    catch (err) { T.err = fixErr(err); }
    finally { T.busy = ""; redraw(); }
    return;
  }
  if (d.chTapply) {
    const pages = (T.prev || []).filter((p) => p.count);
    const places = pages.reduce((a, p) => a + p.count, 0);
    const yes = await askConfirm({
      title: `Use “${pick}” on ${plural(new Set(pages.map((p) => npath(p.path))).size, "page")}?`,
      ok: "✓ Yes, change them",
      body: `<div class="seo-fx-sum">${g.forms.filter((f) => f.f !== pick).map((f) => `<del class="seo-fx-del">${esc(f.f)}</del>`).join(" ")}
          → <ins class="seo-fx-ins">${esc(pick)}</ins></div>
        <ul class="seo-fx-mlist"><li>${plural(places, "place")} change on the live website straight away.</li>
          <li>Words written in capitals (headings) are left as they are.</li>
          <li>It's added to the Change log, and one <b>Undo</b> puts every page back.</li></ul>`,
    });
    if (!yes) return;
    T.busy = "apply"; T.err = ""; redraw();
    try {
      const r = await fixApi("termApply", { issueId: gid, key: g.key, to: pick });
      H.status[gid] = r.rec;
      TM.delete(gid);
      toast(`Now written “${pick}” across your pages ✓`);
    } catch (err) { T.err = fixErr(err); }
    finally { T.busy = ""; redraw(); }
    return;
  }
  if (d.chTundo) {
    const yes = await askConfirm({ title: "Put the old wording back on every page?", ok: "↶ Yes, put it back", tone: "reject",
      body: `<ul class="seo-fx-mlist"><li>Every page changed from here goes back to how it was.</li>
        <li>A page edited in WordPress since can't be put back from here: it's listed if so.</li></ul>` });
    if (!yes) return;
    T.busy = "undo"; T.err = ""; redraw();
    try {
      const r = await fixApi("termUndo", { issueId: gid });
      H.status[gid] = r.rec;
      toast(r.left ? `Put back, except ${plural(r.left, "page")} edited since` : "Put back on every page");
    } catch (err) { T.err = fixErr(err); }
    finally { T.busy = ""; redraw(); }
  }
}

/* ---------- FAQ schema (Apps Script: faqPreview / faqApply, and fixUndo) ---------- */

async function faqClick(d, c, redraw) {
  const w = c.work, H = w.health;
  H.status = H.status || {};
  const raw = String(d.chFqprev || d.chFqapply || d.chFqcancel || d.chFqundo || d.chFqtick);
  const path = d.chFqtick ? raw.slice(0, raw.lastIndexOf("|")) : raw;
  const k = npath(path);
  const F = FQ.get(k) || {};
  FQ.set(k, F);
  F.off = F.off || new Set();

  if (d.chFqtick) {
    const i = Number(raw.slice(raw.lastIndexOf("|") + 1));
    if (F.off.has(i)) F.off.delete(i); else F.off.add(i);
    redraw();
    return;
  }
  if (d.chFqcancel) { F.pairs = null; F.err = ""; redraw(); return; }
  if (d.chFqprev) {
    F.busy = "prev"; F.err = ""; redraw();
    try {
      const r = await fixApi("faqPreview", { path });
      F.pairs = r.pairs || [];
      F.off = new Set(F.pairs.map((p, i) => ((p.flags || []).length ? i : -1)).filter((i) => i >= 0));   // flagged ones start unticked
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }
  if (d.chFqapply) {
    const qs = (F.pairs || []).filter((_, i) => !F.off.has(i)).map((p) => p.q);
    if (!qs.length) { F.err = "Tick at least one question."; redraw(); return; }
    const yes = await askConfirm({ title: "Add FAQ schema to this page?", ok: "✓ Yes, add it",
      body: `<div class="seo-fx-mpage"><b>${esc(titleIn(w, path))}</b><span class="seo-note seo-w-mono">${esc(path)}</span></div>${ownWarn(w, path)}
        <ul class="seo-fx-mlist">${qs.slice(0, 8).map((q) => `<li>${esc(q)}</li>`).join("")}${qs.length > 8 ? `<li>and ${qs.length - 8} more</li>` : ""}</ul>
        <ul class="seo-fx-mlist"><li>Google reads these questions and answers from the page. Nothing visitors see changes.</li>
          <li>It's added to the Change log, and you can <b>Undo</b> it.</li></ul>` });
    if (!yes) return;
    F.busy = "apply"; F.err = ""; redraw();
    try {
      const r = await fixApi("faqApply", { issueId: faqId(path), path, questions: qs });
      H.status[faqId(path)] = r.rec;
      FQ.delete(k);
      toast("FAQ schema added ✓");
      redraw();
      recheckPages(c, redraw, [path]);   // the FAQ tile updates once the page is read again
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
    return;
  }
  if (d.chFqundo) {
    const yes = await askConfirm({ title: "Remove the FAQ schema from this page?", ok: "↶ Yes, remove it", tone: "reject",
      body: `<ul class="seo-fx-mlist"><li>The questions stay on the page. Only the schema for Google is removed.</li></ul>` });
    if (!yes) return;
    F.busy = "undo"; F.err = ""; redraw();
    try {
      const r = await fixApi("fixUndo", { issueId: faqId(path) });
      H.status[faqId(path)] = r.rec;
      toast("FAQ schema removed");
      redraw();
      recheckPages(c, redraw, [path]);
    } catch (err) { F.err = fixErr(err); }
    finally { F.busy = ""; redraw(); }
  }
}

/* ---------- Re-check pages now (Apps Script: wordpress → recheck) ---------- */
// paths: the pages to re-check. Left out: the pages with changes made from here that tonight's check hasn't seen yet.
export async function recheckPages(c, redraw, paths) {
  const w = c.work, C = w.health?.content;
  if (!C || RC.busy || !(c.can("seo.fix") || c.can("seo.work"))) return;
  if (!paths) {
    paths = [...new Set(Object.values(C.deep || {}).filter((d) => d && d.path)
      .flatMap((d) => contentIssues(w, d.path)).filter((i) => i.fixed).map((i) => i.path))];
  }
  if (!paths.length) return;
  const now = paths.slice(0, 4);
  Object.assign(RC, { busy: true, n: now.length, msg: "", bad: false });
  redraw();
  try {
    const r = await fixApi("recheck", { paths: now });
    for (const [k, v] of Object.entries(r.entries || {})) C.deep[k] = v;
    const left = paths.length - now.length;
    RC.msg = `Re-checked ${plural(r.done || 0, "page")} just now.${r.failed ? ` ${plural(r.failed, "page")} couldn't be proofread: try again in a minute.` : ""}${
      left ? ` ${plural(left, "more page")} ${left === 1 ? "is" : "are"} re-checked when you press Refresh again.` : ""}`;
  } catch (err) { RC.msg = fixErr(err); RC.bad = true; }
  finally { RC.busy = false; redraw(); }
}

/* ---------- Accept, Reject, Regenerate, Undo (Apps Script: wordpress → fixApply / fixReject / fixRegen / fixUndo) ---------- */

async function fixClick(t, d, id, c, redraw) {
  const w = c.work, H = w.health;
  H.status = H.status || {};
  const item = Object.values(H?.content?.deep || {}).flatMap((x) => contentIssues(w, x.path)).find((i) => i.id === id);
  if (!item) return;
  const f = FX.get(id) || {};
  FX.set(id, f);
  const base = { issueId: id, path: item.path, text: item.text, type: item.type };
  const fail = (err) => { f.err = fixErr(err); f.editUrl = err?.editUrl || ""; };
  const fixNow = f.pick != null ? f.pick : item.fix || "";

  if (d.chPick) {
    const n = d.chPick.split("|")[1];
    f.pick = n === "orig" ? item.fix : (f.opts || [])[Number(n)]?.text ?? f.pick;
    f.err = "";
    redraw();
    return;
  }
  if (d.chRej) { f.reject = !f.reject; f.err = ""; redraw(); return; }
  if (d.chRejno) { f.reject = false; redraw(); return; }

  if (d.chAccept) {
    if (!fixNow) return;
    const everyCopy = item.type === "spelling" || item.type === "au";
    const yes = await askConfirm({
      title: "Change it on the live website?",
      ok: "✓ Yes, change it",
      body: `<div class="seo-fx-mpage"><b>${esc(titleIn(w, item.path))}</b><span class="seo-note seo-w-mono">${esc(item.path)}</span></div>${ownWarn(w, item.path)}
        ${beforeAfter(item, fixNow)}
        <ul class="seo-fx-mlist">
          <li>It goes live straight away.</li>
          ${everyCopy ? `<li>Every place “${esc(item.text)}” appears on this page is changed.</li>` : ""}
          <li>It's added to the Change log, and you can <b>Undo</b> it afterwards.</li>
        </ul>`,
    });
    if (!yes) return;
    f.busy = "accept"; f.err = ""; redraw();
    let many = false;
    try {
      const r = await fixApi("fixApply", { ...base, fix: fixNow });
      H.status[id] = r.rec;
      FX.delete(id);
      toast("Updated on the website ✓");
    } catch (err) {
      many = /is on this page \d+ times/i.test(err?.message || "");   // the same words in more than one place
      if (!many) fail(err);
    } finally { f.busy = ""; redraw(); }
    if (many) {
      f.busy = "places"; redraw();
      try { const r = await fixApi("fixPlaces", base); f.places = r.places || []; f.err = ""; }
      catch (err) { fail(err); }
      finally { f.busy = ""; redraw(); }
    }
    return;
  }

  if (d.chPlaceno) { f.places = null; f.err = ""; redraw(); return; }
  if (d.chPlace || d.chPlaceall) {
    const all = !!d.chPlaceall;
    const n = all ? -1 : Number(d.chPlace.split("|")[1]);
    const p = all ? null : (f.places || [])[n];
    if (!all && !p) return;
    const yes = await askConfirm({
      title: all ? `Change all ${f.places.length} places?` : "Change this place on the live website?",
      ok: "✓ Yes, change it",
      body: `<div class="seo-fx-mpage"><b>${esc(titleIn(w, item.path))}</b><span class="seo-note seo-w-mono">${esc(item.path)}</span></div>${ownWarn(w, item.path)}
        ${(all ? f.places : [p]).map((x) => `<div class="seo-fx-col is-new" style="margin-top:8px">${placeLine(x, fixNow)}</div>`).join("")}
        <ul class="seo-fx-mlist"><li>It goes live straight away${all ? "" : ". The other places stay as they are"}.</li>
          <li>It's added to the Change log, and you can <b>Undo</b> it afterwards.</li></ul>`,
    });
    if (!yes) return;
    f.busy = all ? "all" : "at" + n; f.err = ""; redraw();
    try {
      const r = await fixApi("fixApplyAt", { ...base, fix: fixNow, find: p ? p.find : "", all });
      H.status[id] = r.rec;
      FX.delete(id);
      toast("Updated on the website ✓");
    } catch (err) { fail(err); }
    finally { f.busy = ""; redraw(); }
    return;
  }

  if (d.chRegen) {
    f.busy = "regen"; f.err = ""; redraw();
    try {
      const r = await fixApi("fixRegen", base);
      f.opts = Array.isArray(r.options) ? r.options : [];
      const firstOk = f.opts.find((o) => !(o.flags || []).length);
      if (firstOk) f.pick = firstOk.text;
      if (!f.opts.length) f.err = "No new wording came back. Try again.";
    } catch (err) { fail(err); }
    finally { f.busy = ""; redraw(); }
    return;
  }

  if (d.chRejok) {
    const box = t.closest(".seo-fx-rej");
    let reason = String(box?.querySelector("[data-ch-why]")?.value || "").trim();
    const scope = box?.querySelector('input[type="radio"]:checked')?.value || "here";
    if (reason.length < 3) { f.err = "Add a short reason, so Claude knows not to suggest it again."; redraw(); return; }
    if (item.type === "compliance" && scope !== "keep") {
      const ok = await askAdOk(item.text, reason);
      if (!ok) return;
      reason = adOkNote(ok);
    }
    f.busy = "reject"; f.err = ""; redraw();
    try {
      const r = await fixApi("fixReject", { ...base, reason, scope, fix: fixNow });
      H.status[id] = r.rec;
      if (r.settings) w.settings = { ...(w.settings || {}), ...r.settings };
      FX.delete(id);
      toast(scope === "keep" ? "Rejected. It stays on the list: press Regenerate for other wording."
        : scope === "everywhere" ? "It won't be flagged again" : "Ignored on this page");
    } catch (err) { fail(err); }
    finally { f.busy = ""; redraw(); }
    return;
  }

  if (d.chFundo) {
    const s = item.st || {};
    const yes = await askConfirm({
      title: "Put the old wording back?",
      ok: "↶ Yes, put it back",
      tone: "reject",
      body: `<div class="seo-fx-mpage"><b>${esc(titleIn(w, item.path))}</b><span class="seo-note seo-w-mono">${esc(item.path)}</span></div>${ownWarn(w, item.path)}
        <div class="seo-fx-sum" style="margin:10px 0"><del class="seo-fx-del">${esc(s.to || "")}</del> → <ins class="seo-fx-ins">${esc(s.from || item.text)}</ins></div>
        <ul class="seo-fx-mlist"><li>It goes live straight away, and the Change log notes it.</li>
          <li>If someone has edited the page in WordPress since, it can't be put back from here.</li></ul>`,
    });
    if (!yes) return;
    f.busy = "undo"; f.err = ""; redraw();
    try {
      const r = await fixApi("fixUndo", { issueId: id });
      H.status[id] = r.rec;
      toast("Put back");
    } catch (err) { fail(err); }
    finally { f.busy = ""; redraw(); }
  }
}
/* ---------- styles ---------- */

const CSS = `
.seo-ct-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:12px}
.seo-ct-tile{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff);font:inherit;text-align:left;cursor:pointer;color:inherit}
.seo-ct-tile strong{font-size:22px}
.seo-ct-tile:hover{border-color:#93c5fd}
.seo-ct-tile.is-on{border-color:var(--accent,#2563eb);box-shadow:0 0 0 1px var(--accent,#2563eb)}
.seo-ct-page .seo-ct-row:first-of-type{margin-top:6px}
.seo-ct-row{padding:9px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-ct-q{margin:6px 0;padding:8px 10px;border-radius:8px;background:#f8fafc;font-size:13px;line-height:1.55}
.seo-ct-hi{background:#fee2e2;color:#991b1b;border-radius:3px;padding:0 2px}
.seo-ct-fix{background:#dcfce7;color:#166534;border-radius:3px;padding:0 3px;font-weight:600}
.seo-ct-pair{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.seo-ct-pp{padding:8px 10px;border:1px solid var(--border,#e5e7eb);border-radius:8px;font-size:13px;min-width:0}
.seo-ct-qs{margin:2px 0 6px;padding-left:18px;font-size:13px}
.seo-pr-pill.is-blue{background:#eff6ff;color:#1d4ed8}
.seo-pr-pill.is-violet{background:#f5f3ff;color:#6d28d9}
.seo-pr-pill.is-green{background:#ecfdf5;color:#047857}
.seo-ct-forms{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px}
.seo-ct-forms .seo-pr-pill{cursor:help}
.seo-ct-forms em{font-style:normal;opacity:.7;margin-left:2px}
.seo-fx-dup{margin:12px 0 0;padding:12px 14px;border:1px solid #c7d2fe;border-radius:12px;background:#f8faff}
.seo-fx-dpi{margin:10px 0 0;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:12px;background:var(--card,#fff)}
.seo-fx-dpi.is-off .seo-fx-col.is-new{opacity:.45}
.seo-fx-tog{display:inline-flex;align-items:center;gap:8px;padding:4px 12px 4px 6px;border:1px solid var(--border,#e5e7eb);border-radius:999px;
  background:var(--card,#fff);font:inherit;font-size:13px;font-weight:600;cursor:pointer;color:inherit}
.seo-fx-tog.is-on{border-color:#16a34a;background:#f0fdf4;color:#166534}
.seo-fx-tog.is-on .seo-fx-check{background:#16a34a;border-color:#16a34a}
.seo-fx-dpt{display:block;width:100%;min-width:0;box-sizing:border-box;resize:vertical;line-height:1.55;background:var(--card,#fff)}
.seo-fx-paste{flex-basis:100%;margin:4px 0 0 22px}
.seo-fx-paste summary{cursor:pointer;font-size:12.5px;color:var(--accent,#2563eb)}
.seo-fx-paste p{margin:6px 0 0;padding:8px 10px;border-radius:8px;background:var(--card,#fff);border:1px solid #bbf7d0;font-size:13px;line-height:1.55;user-select:all}
.seo-fx-lctx{display:block;margin:3px 0;font-size:13px;line-height:1.55;color:inherit}
.seo-fx-a{text-decoration:underline;text-decoration-color:#16a34a;text-decoration-thickness:2px;text-underline-offset:3px;background:#f0fdf4;border-radius:3px;padding:0 2px}
.seo-fx-alts{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:8px;margin:4px 0 0}
.seo-fx-alt{display:grid;grid-template-columns:96px minmax(0,1fr);gap:10px;align-items:start;padding:10px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff)}
.seo-fx-alt img{width:96px;height:96px;object-fit:cover;border-radius:8px;background:#f1f5f9}
.seo-fx-alt .seo-check{font-size:12.5px}
.seo-fx-wf{display:grid;gap:8px;margin:4px 0 0}
.seo-fx-wfi{display:grid;grid-template-columns:26px minmax(0,1fr) 30px;gap:8px;align-items:start;padding:10px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff)}
.seo-fx-wfn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:#eff6ff;color:#1d4ed8;font-size:12px;font-weight:700}
.seo-fx-wfb{display:flex;flex-direction:column;gap:6px;min-width:0}
.seo-fx-wfb .seo-input{width:100%;min-width:0;box-sizing:border-box}
.seo-fx-wfb input.seo-input{font-weight:600}
.seo-fx-wfb textarea{resize:vertical;line-height:1.5}
.seo-fx-wfb small.seo-fx-flag{color:#b45309}
.seo-fx-x{width:28px;height:28px;border:1px solid var(--border,#e5e7eb);border-radius:50%;background:var(--card,#fff);color:var(--text-muted,#6b7280);cursor:pointer}
.seo-fx-x:hover{border-color:#f87171;color:#b91c1c}
.seo-fx-where{display:block;width:100%;max-width:520px;margin-top:4px;box-sizing:border-box;font-weight:400}
.seo-fx-sign{margin:12px 0 0;padding:10px 12px;border:1px solid #c7d2fe;border-radius:10px;background:#f8faff}
.seo-fx-signck{display:flex;align-items:center;gap:8px;margin:2px 0 8px;font-size:13.5px;font-weight:600}
.seo-fx-sign select{width:100%;max-width:420px;box-sizing:border-box}
.seo-fx-sign small{display:block;margin-top:6px}
.seo-fx-rv{margin-top:6px}
.seo-fx-forms{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 0}
.seo-fx-form{display:flex;align-items:flex-start;gap:8px;padding:8px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;
  background:var(--card,#fff);font:inherit;font-size:13.5px;text-align:left;cursor:pointer;color:inherit}
.seo-fx-form:hover{border-color:#86efac}
.seo-fx-form.is-on{border-color:#16a34a;background:#f0fdf4;box-shadow:0 0 0 1px #16a34a}
.seo-fx-form.is-on .seo-fx-radio{border-color:#16a34a;background:radial-gradient(#16a34a 45%,transparent 50%)}
.seo-fx-form small{display:block;font-size:11.5px;color:var(--text-muted,#6b7280)}
.seo-fx-prevlist{margin:12px 0 0;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:12px;background:#fafbfc}
.seo-fx-pp{padding:8px 0;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-fx-pp:first-of-type{border-top:0}
.seo-fx-pp.is-skip{opacity:.6}
.seo-fx-pp .seo-fx-txt{margin:4px 0 0;padding:6px 10px;border-radius:8px;background:var(--card,#fff);line-height:1.55}
.seo-fx-res{list-style:none;margin:8px 0 0;padding:0;font-size:13px}
.seo-fx-res li{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;padding:5px 0;border-top:1px solid #dcfce7}
.seo-fx-res li:first-child{border-top:0}
.seo-fx-res li.is-bad{color:#991b1b}
.seo-fx-faqs{display:grid;gap:6px;margin:4px 0 0}
.seo-fx-faq{display:flex;align-items:flex-start;gap:10px;width:100%;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;
  background:var(--card,#fff);font:inherit;font-size:13.5px;text-align:left;cursor:pointer;color:inherit}
.seo-fx-faq.is-on{border-color:#16a34a;background:#f6fef9}
.seo-fx-check{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;margin-top:1px;
  border:2px solid #94a3b8;border-radius:5px;color:#fff;font-size:12px;font-weight:700}
.seo-fx-faq.is-on .seo-fx-check{background:#16a34a;border-color:#16a34a}

.seo-fx-places{margin:12px 0 0;padding:12px 14px;border:1px solid #c7d2fe;border-radius:12px;background:#f8faff}
.seo-fx-place{display:grid;grid-template-columns:26px minmax(0,1fr) auto;gap:10px;align-items:center;margin:8px 0 0;padding:10px 12px;
  border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff)}
.seo-fx-place .seo-fx-txt{font-size:13.5px;line-height:1.6}
.seo-fx-pn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:50%;background:#eef2ff;color:#4338ca;font-size:12px;font-weight:700}
@media (max-width:640px){.seo-fx-place{grid-template-columns:26px minmax(0,1fr)}.seo-fx-place .seo-fx-b{grid-column:1 / -1}}
.seo-fx-banner{display:flex;align-items:center;gap:8px;margin:0 0 12px;padding:10px 14px;border-radius:10px;font-size:13.5px;
  background:#eff6ff;border:1px solid #bfdbfe;color:#1e40af}
.seo-fx-banner.is-ok{background:#f0fdf4;border-color:#bbf7d0;color:#166534}
.seo-fx-banner.is-bad{background:#fef2f2;border-color:#fecaca;color:#991b1b}
.seo-ct-page .seo-fx-b{min-height:32px;padding:0 12px;font-size:12.5px}
/* An issue */
.seo-fx{padding:14px 0;border-top:1px solid var(--border,#e5e7eb)}
.seo-ct-page .seo-fx:first-of-type{margin-top:8px}
.seo-fx-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.seo-fx-sum{font-size:15px;line-height:1.4}
.seo-fx-why{margin:6px 0 0;font-size:12.5px;color:var(--text-muted,#6b7280)}
.seo-fx-why b{color:inherit;font-weight:600}
.seo-fx-del{background:#fee2e2;color:#991b1b;text-decoration:line-through;text-decoration-thickness:2px;border-radius:4px;padding:0 3px}
.seo-fx-ins{background:#dcfce7;color:#166534;text-decoration:none;font-weight:600;border-radius:4px;padding:0 3px}
/* Before → after */
.seo-fx-ba{display:grid;grid-template-columns:minmax(0,1fr) 28px minmax(0,1fr);gap:8px;align-items:stretch;margin:10px 0 0}
.seo-fx-col{padding:10px 12px;border-radius:10px;font-size:13.5px;line-height:1.6}
.seo-fx-col.is-now{background:#fff7f7;border:1px solid #fde2e2}
.seo-fx-col.is-new{background:#f6fef9;border:1px solid #d1fadf}
.seo-fx-lab{margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--text-muted,#6b7280)}
.seo-fx-arrow{display:flex;align-items:center;justify-content:center;font-size:18px;color:#94a3b8}
.seo-fx-wait{color:var(--text-muted,#6b7280);font-style:italic}
.seo-fx-prev{margin:8px 0 0;padding:6px 10px;border-radius:8px;background:#f8fafc;font-size:12.5px}
/* Buttons */
.seo-fx-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:12px 0 0}
.seo-fx-b{display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:0 16px;border-radius:999px;border:1px solid transparent;
  font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;text-decoration:none;white-space:nowrap;transition:background .15s,border-color .15s,box-shadow .15s}
.seo-fx-b:focus-visible{outline:none;box-shadow:0 0 0 3px rgba(37,99,235,.3)}
.seo-fx-b:disabled{opacity:.55;cursor:not-allowed}
.seo-fx-b.is-accept{background:#16a34a;color:#fff}
.seo-fx-b.is-accept:hover:not(:disabled){background:#15803d}
.seo-fx-b.is-reject{background:var(--card,#fff);color:#b91c1c;border-color:#fecaca}
.seo-fx-b.is-reject:hover:not(:disabled),.seo-fx-b.is-reject.is-on{background:#fef2f2;border-color:#f87171}
.seo-fx-b.is-ghost{background:var(--card,#fff);color:inherit;border-color:var(--border,#e5e7eb);font-weight:500}
.seo-fx-b.is-ghost:hover:not(:disabled){border-color:#93c5fd;background:#f8fbff}
.seo-fx-spin{width:14px;height:14px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:seo-fx-spin .7s linear infinite}
@keyframes seo-fx-spin{to{transform:rotate(360deg)}}
/* Options from Regenerate */
.seo-fx-opts{display:grid;gap:6px;margin:12px 0 0}
.seo-fx-opt{display:flex;align-items:flex-start;gap:10px;width:100%;padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:10px;
  background:var(--card,#fff);font:inherit;font-size:13.5px;text-align:left;cursor:pointer;color:inherit}
.seo-fx-opt:hover{border-color:#86efac}
.seo-fx-opt.is-on{border-color:#16a34a;background:#f0fdf4;box-shadow:0 0 0 1px #16a34a}
.seo-fx-opt.is-flag{border-color:#fcd34d}
.seo-fx-radio{flex:none;width:16px;height:16px;margin-top:2px;border:2px solid #94a3b8;border-radius:50%}
.seo-fx-opt.is-on .seo-fx-radio{border-color:#16a34a;background:radial-gradient(#16a34a 45%,transparent 50%)}
.seo-fx-otxt{display:flex;flex-direction:column;gap:2px;min-width:0}
.seo-fx-otxt small{font-size:12px;color:var(--text-muted,#6b7280)}
.seo-fx-otxt small.seo-fx-flag{color:#b45309}
/* Reject */
.seo-fx-rej{margin:12px 0 0;padding:12px 14px;border:1px solid #fecaca;border-radius:12px;background:#fffafa}
.seo-fx-rej textarea{display:block;width:100%;min-width:0;box-sizing:border-box;resize:vertical}
.seo-fx-choices{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:6px}
.seo-fx-choice{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:var(--card,#fff);cursor:pointer}
.seo-fx-choice:has(input:checked){border-color:#f87171;background:#fef2f2}
.seo-fx-choice input{margin-top:3px}
.seo-fx-choice span{display:flex;flex-direction:column;font-size:13px}
.seo-fx-choice small{font-size:12px;color:var(--text-muted,#6b7280)}
.seo-fx-err{display:flex;gap:8px;margin:10px 0 0;padding:10px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:13px;line-height:1.45}
/* Done and ignored */
.seo-fx.is-done{margin:10px 0 0;padding:12px 14px;border:1px solid #bbf7d0;border-radius:12px;background:#f0fdf4}
.seo-fx-tick{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:#16a34a;color:#fff;font-size:13px;font-weight:700}
.seo-fx.is-done .seo-fx-sum{margin-top:6px}
.seo-fx.is-ignored{opacity:.75}
/* The overlay */
.seo-fx-ov{position:fixed;inset:0;z-index:3000;display:flex;align-items:center;justify-content:center;padding:16px;
  background:rgba(15,23,42,.45);backdrop-filter:blur(2px);animation:seo-fx-in .14s ease-out}
.seo-fx-ov.is-out{opacity:0;transition:opacity .12s}
.seo-fx-modal{width:min(620px,100%);max-height:calc(100vh - 32px);overflow:auto;padding:20px 22px;border-radius:16px;background:var(--card,#fff);
  box-shadow:0 24px 60px rgba(15,23,42,.25);animation:seo-fx-up .16s ease-out}
.seo-fx-modal h3{margin:0 0 12px;font-size:18px}
.seo-fx-mpage{display:flex;flex-direction:column;gap:2px;font-size:14px}
.seo-fx-mlist{margin:12px 0 0;padding-left:18px;font-size:13px;line-height:1.6;color:var(--text-muted,#475569)}
.seo-fx-mbar{margin-top:18px}
@keyframes seo-fx-in{from{opacity:0}}
@keyframes seo-fx-up{from{transform:translateY(8px);opacity:0}}
@media (max-width:640px){
  .seo-fx-ba{grid-template-columns:1fr}
  .seo-fx-arrow{transform:rotate(90deg);height:18px}
  .seo-fx-b{flex:1 1 auto;justify-content:center}
}
.seo-ct-rej .seo-check{margin:2px 0}
/* Consistency: open terms as an even grid, changed ones as a compact list */
.seo-ct-tgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(360px,100%),1fr));gap:10px;align-items:start;margin-top:10px}
.seo-ct-tgrid > .seo-fx{display:block;width:auto;min-width:0;margin:0;padding:12px 14px;border:1px solid var(--border,#e5e7eb);border-radius:12px;
  background:var(--card,#fff);font-size:13.5px;font-weight:400;line-height:1.45;white-space:normal;text-align:left;color:inherit}
.seo-ct-tgrid > .seo-fx.is-wide{grid-column:1 / -1}
.seo-ct-tgrid > .seo-fx.is-ignored{opacity:.75}
.seo-ct-tgrid .seo-fx-form{flex:1 1 150px}
.seo-ct-done{margin-top:14px;padding-top:4px;border-top:1px solid var(--border,#e5e7eb)}
.seo-ct-dtog{display:flex;align-items:center;gap:8px;width:100%;padding:8px 0;border:0;background:none;font:inherit;font-size:13.5px;color:inherit;text-align:left;cursor:pointer}
.seo-ct-car{display:inline-block;width:14px;color:var(--text-muted,#6b7280)}
.seo-ct-drow{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:start;padding:8px 0 8px 22px;border-top:1px solid var(--border,#e5e7eb);font-size:13px}
.seo-ct-drow .seo-fx-sum{font-size:13.5px}
.seo-ct-drow .seo-fx-b{min-height:30px;padding:0 12px;font-size:12.5px}
.seo-ct-dmore summary{cursor:pointer;font-size:12px;color:var(--accent,#2563eb);margin-top:2px}
.seo-ct-bad{color:#b91c1c;font-weight:600}
@media (max-width:640px){.seo-ct-pair{grid-template-columns:1fr}}
/* Tiles in the new style, the fixed-today bar's page groups, and phones */
.seo-ct-tile{padding:12px 14px;border-radius:14px;transition:border-color .15s,box-shadow .15s,transform .15s}
.seo-ct-tile:hover{border-color:#94a3b8;transform:translateY(-1px)}
.seo-ct-tile.is-on{border-color:#0f766e;box-shadow:0 0 0 3px rgba(15,118,110,.14)}
.seo-ct-tile:focus-visible{outline:2px solid #0f766e;outline-offset:2px}
.seo-ct-ftools{display:flex;justify-content:flex-end;margin:0 0 4px}
.seo-ct-fpage{margin:8px 0 0;padding:10px 12px;border:1px solid #dcfce7;border-radius:10px;background:#fff}
.seo-ct-fpage .seo-fx.is-done{margin:8px 0 0}
.seo-ct-fh{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px;font-size:13px}
.seo-sh-fixed-list > .seo-card{margin:8px 0 0}
@media (max-width:760px){
  .seo-ct-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
  .seo-ct-tile strong{font-size:18px}
  .seo-ct-page > .seo-row{flex-wrap:wrap}
  .seo-ct-page > .seo-row .seo-sp{display:none}
  .seo-ct-page > .seo-row .seo-btn,.seo-ct-page > .seo-row .seo-fx-b{flex:1 1 auto;justify-content:center}
  .seo-ct-drow{grid-template-columns:1fr;padding-left:0}
}
`;

function injectCss() {
  if (document.getElementById("seo-content-css")) return;
  const s = document.createElement("style");
  s.id = "seo-content-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

// SEO → Tasks: the same Accept / Reject / Regenerate card for one problem
export function issueFixHtml(c, issueId) {
  injectCss();
  const w = c.work;
  const i = Object.values(w?.health?.content?.deep || {}).filter((d) => d && d.path)
    .flatMap((d) => contentIssues(w, d.path)).find((x) => x.id === issueId);
  return i ? `<div data-fxcard>${fixRow(c, i, c.can("seo.work"), c.can("seo.manage"))}</div>` : "";
}

// Shared with the Advisor's one-click changes (seo-advisor-act.js) and SEO → Tasks (seo-tasks.js)
export { fixApi, fixErr, askConfirm, injectCss, alId as altIssueId };
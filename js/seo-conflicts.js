// seo-conflicts.js — SEO → Site health → Conflicts.
// Pages Google shows for the same searches (SeoConflicts.gs → seo_conflicts/main): which one to keep,
// what to do with the other, and the buttons to do it. Statuses live in seo_issues/x_… like other issues.
// Recheck (SeoConflicts.gs → wpCfRecheck_, op cfRecheck): is the change on the website, and does Google still show both?
// Results are saved in seo_conflicts/checks. Conflicts marked done are rechecked every morning.

import { db, auth } from "./firebase-config.js";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { fixApi, fixErr, askConfirm } from "./seo-content.js";
import { peekLeads, leadsByPage, money } from "./seo-leads.js?v=3";

const SEV = {
  high: { label: "High", tone: "red", rank: 0 },
  medium: { label: "Medium", tone: "amber", rank: 1 },
  low: { label: "Low", tone: "grey", rank: 2 },
};
const ACT = {
  merge: { label: "Merge", tone: "red" },
  remove: { label: "Remove", tone: "red" },
  differentiate: { label: "Make them different", tone: "amber" },
  leave: { label: "Leave both", tone: "grey" },
};
const WEB = {
  fixed: { label: "✓ Changes found", cls: "ok" },
  partly: { label: "Partly done", cls: "part" },
  not: { label: "Not done yet", cls: "no" },
  broken: { label: "Page to keep doesn't open", cls: "no" },
  unread: { label: "Couldn't read the pages", cls: "grey" },
};
const GST = { both: "Google still shows both", less: "Google shows both much less", one: "Google now shows one" };
const DONE_DAYS = 28;   // a conflict marked done stays in Done this long while Google catches up
const WAIT_DAYS = 17;   // Google's numbers cover 14 days and run 3 behind, so a change shows after about this long
const CF = new Map();   // per conflict while the page is open: { busy, err, review, keep, act, link, linked }
const ALL = { busy: false, err: "" };   // Recheck all

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const fmtInt = (n) => Math.round(n || 0).toLocaleString("en-AU");
const plural = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many || one + "s"}`;
const tsDate = (t) => (t?.toDate ? t.toDate() : t ? new Date(t) : null);
const when = (t) => {
  const d = tsDate(t);
  return d && !isNaN(d) ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
};
const daysAgo = (t) => { const d = tsDate(t); return d && !isNaN(d) ? Math.max(0, Math.floor((Date.now() - d) / 864e5)) : null; };
const fmtDay = (iso) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" }) : "");
const norm = (p) => {
  let s = String(p || "").trim().replace(/^https?:\/\/[^/]+/i, "").split("#")[0].split("?")[0];
  try { s = decodeURIComponent(s); } catch { /* as is */ }
  if (!s.startsWith("/")) s = "/" + s;
  return s.replace(/\/+$/, "").toLowerCase() || "/";
};
const short = (p, n = 48) => { const s = String(p.title || p.path || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const other = (k) => (k === "a" ? "b" : "a");
const typeName = (t) => (t === "post" ? "Blog post" : !t || t === "page" ? "Page" : String(t).replace(/[-_]/g, " "));
const spin = '<span class="seo-fx-spin" aria-hidden="true"></span>';

function toast(msg, bad) {
  const t = document.createElement("div");
  t.className = "seo-w-toast" + (bad ? " is-bad" : "");
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), bad ? 6000 : 2500);
}

/* ---------- data ---------- */

export async function loadConflicts() {
  const s = await getDoc(doc(db, "seo_conflicts", "main"));
  if (!s.exists()) return null;
  const d = s.data();
  let list = [];
  try { list = JSON.parse(d.json || "[]"); } catch { list = []; }
  let checks = {};
  try {
    const k = await getDoc(doc(db, "seo_conflicts", "checks"));
    checks = k.exists() ? JSON.parse(k.data().json || "{}") || {} : {};
  } catch (e) { console.warn("Conflict rechecks not read:", e); }
  return { state: d, list: Array.isArray(list) ? list : [], checks };
}

const keepChecks = (c, checks) => {
  const C = c.work.health?.conflicts;
  if (C && checks) C.checks = { ...(C.checks || {}), ...checks };
};

// Each conflict with its status: open, done or left, and its latest recheck (ck).
// Marked done but the recheck finds nothing on the website: back to open (reopened).
// Marked done, rechecked, and Google shows one page: resolved, and it never ages out of Done.
function withStatus(H) {
  const C = H?.conflicts;
  if (!C) return [];
  const sk = H.skipTest || (() => false);
  const checks = C.checks || {};
  return C.list.filter((x) => x && x.a && x.b && !sk(x.a.path) && !sk(x.b.path)).map((x) => {
    const st = H.status?.[x.id] || null;
    const ck = checks[x.id] || null;
    const at = tsDate(st?.at);
    const since = !!(ck && at && !isNaN(at) && Date.parse(ck.at) > at.getTime());   // rechecked since it was marked
    const base = { ...x, st, ck, since };
    if (st?.status === "ignored") return { ...base, s: "left" };
    if (st?.status === "fixed") {
      if (since && ck.web === "not") return { ...base, s: "open", reopened: true };
      const google = since && ck.g && ck.g.state !== "both" ? ck.g.state : "";
      const old = at && !isNaN(at) && (Date.now() - at) / 864e5 > DONE_DAYS;
      if (old && !google) return { ...base, s: "open", again: true };
      return { ...base, s: "done", resolved: google === "one" && ck.web !== "partly" && ck.web !== "broken" };
    }
    return { ...base, s: "open" };
  });
}

export function conflictsBadge(H) {
  const open = withStatus(H).filter((x) => x.s === "open");
  return { n: open.length, high: open.some((x) => x.sev === "high") };
}

async function setSt(c, x, status, note) {
  const O = x[other(x.keep)];
  const d = {
    key: ("conflict:" + x.a.path + "|" + x.b.path).slice(0, 300),
    label: `Conflict: ${x.a.path} and ${x.b.path} for “${x.top}”`.slice(0, 300),
    path: O.path, status, note: String(note || "").slice(0, 1000),
    by: auth.currentUser?.uid || "", byName: c.staff?.name || c.staff?.displayName || auth.currentUser?.displayName || "",
    at: serverTimestamp(),
  };
  await setDoc(doc(db, "seo_issues", x.id), d);
  c.work.health.status[x.id] = { ...d, at: new Date() };
}

/* ---------- the view ---------- */

export function conflictsHtml(c, ui) {
  injectCss();
  const H = c.work.health, C = H.conflicts;
  if (!C) {
    return `<div class="seo-empty">Conflicts haven't been checked yet. In Apps Script, run <code>runSeoConflicts()</code> once,
      then <code>installSeoConflictsTrigger()</code>.</div>`;
  }
  if (!["open", "done", "left"].includes(ui.cfv)) ui.cfv = "open";
  const by = { open: [], done: [], left: [] };
  withStatus(H).forEach((x) => by[x.s].push(x));
  const list = by[ui.cfv].slice().sort((a, b) => (b.reopened ? 1 : 0) - (a.reopened ? 1 : 0)
    || (SEV[a.sev]?.rank ?? 2) - (SEV[b.sev]?.rank ?? 2) || b.score - a.score);
  const S = C.state || {};
  const hi = by.open.filter((x) => x.sev === "high").length;
  const LM = leadsByPage(peekLeads());
  const fmtD = (iso) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
  const chip = (v, l, n) => `<button type="button" class="seo-btn ${ui.cfv === v ? "on" : ""}" data-cf-v="${v}">${l} <span class="seo-w-n">${n}</span></button>`;
  const empty = { open: "Nothing to sort out. 👍", done: "Nothing marked done in the last 4 weeks.", left: "Nothing left as it is." }[ui.cfv];
  const canCheck = c.can("seo.work") || c.can("seo.fix");
  return `
    ${S.ok === false ? `<div class="seo-warn">The last conflicts check failed, so this may be out of date: ${esc(S.error || "")}</div>` : ""}
    <div class="seo-card seo-cf-intro">
      <p class="seo-cf-sum">${by.open.length
        ? `Google shows two of your pages for the same searches in <b>${by.open.length}</b> place${by.open.length === 1 ? "" : "s"}${
          hi ? ` (<b class="seo-h-poor">${hi} high</b>)` : ""}. They compete with each other, and Google often ranks both lower than it would rank one clear page.`
        : "None of your pages compete for the same searches right now. 👍"}</p>
      <p class="seo-note">Search Console, ${esc(fmtD(S.from))} to ${esc(fmtD(S.to))}. Searches for the clinic's name are left out. Checked ${esc(when(S.at))}.</p>
      <details class="seo-h-help"><summary>How it decides</summary><p>Two pages conflict when Google shows both for the same search, each at least
        10 times in 90 days, in the top 40. <b>The page to keep</b>: your cluster plan first, then the home page, a priority page (★) or a cluster's main page;
        otherwise the one that brought more clicks and key events from Google; if they're close, the one ranking higher. <b>The other page</b>:
        Remove when it had almost no clicks and nothing of its own; Merge when most of its searches are shared and it brings in less than half as much;
        otherwise Make them different. Nothing changes on the website until you choose to. Check both pages with Claude for a second opinion that reads the pages themselves.</p>
        <p><b>Recheck</b> reads both pages to see whether the change is on the website (the redirect, the new title, the link), and Search Console's
        last 14 days to see whether Google still shows both. Conflicts marked done are rechecked every morning: they show Resolved once Google
        shows one page, and come back to To sort out if the change is no longer on the website.</p></details>
    </div>
    <div class="seo-row">${chip("open", "To sort out", by.open.length)}${chip("done", "Done", by.done.length)}${chip("left", "Left as they are", by.left.length)}
      <span class="seo-sp"></span>
      ${canCheck ? `<button type="button" class="seo-btn" data-cf-all${ALL.busy ? " disabled" : ""}>${
        ALL.busy ? spin + "Rechecking all… (about a minute)" : "↻ Recheck all"}</button>` : ""}</div>
    ${ALL.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(ALL.err)}</div></div>` : ""}
    ${list.length ? list.map((x, i) => cardHtml(c, x, ui.cfx === undefined ? i === 0 : ui.cfx === x.id, LM)).join("")
      : `<div class="seo-empty">${empty}</div>`}`;
}

function pageBox(c, p, isKeep, act, LM) {
  const pg = c.byPath.get(p.path);
  const l = LM ? LM.get(norm(p.path)) : null;
  const tag = isKeep ? "✓ Keep" : { merge: "Merge into the page to keep", remove: "Redirect, then unpublish",
    differentiate: "Keep, with its own focus", leave: "Keep as it is" }[act];
  const name = pg ? `<button class="seo-w-link" type="button" data-open="${pg.id}">${esc(p.path)}</button>` : esc(p.path);
  return `<div class="seo-cf-pg${isKeep ? " is-keep" : ""}">
    <div class="seo-cf-tag">${esc(tag)}</div>
    <div class="seo-cf-t" title="${esc(p.title || p.path)}">${p.pri ? '<span class="seo-star is-on">★</span> ' : ""}${esc(p.title || p.path)}</div>
    <div class="seo-note seo-cf-path">${name} · ${esc(typeName(p.type))}${p.home ? " · home page" : ""}${
      p.link ? ` · <a class="seo-w-link" href="${esc(p.link)}" target="_blank" rel="noopener">Open ↗</a>` : ""}</div>
    <div class="seo-cf-nums"><span><b>${fmtInt(p.clicks)}</b> clicks</span><span><b>${fmtInt(p.ke)}</b> key events</span>
      <span>position <b>${p.spos == null ? "—" : p.spos}</b> on these searches</span>
      ${l && l.enq ? `<span><b>${fmtInt(l.enq)}</b> enquir${l.enq === 1 ? "y" : "ies"}${l.rev ? ` · ${money(l.rev)}` : ""}</span>` : ""}</div>
  </div>`;
}

// The small label in the card's heading
function ckPill(x) {
  const k = x.ck;
  if (x.reopened) return `<span class="seo-cf-ck is-no" title="Marked done, but the recheck didn't find the change on the website">↺ Reopened</span>`;
  if (x.s === "done") {
    if (x.resolved) return `<span class="seo-cf-ck is-ok" title="The change is on the website and Google shows one page">✓ Resolved</span>`;
    return x.since && k.web !== "not" ? `<span class="seo-cf-ck is-wait" title="The change is on the website. Google takes 2 to 4 weeks to catch up.">Waiting for Google</span>` : "";
  }
  if (x.s !== "open" || !k || !WEB[k.web]) return "";
  return `<span class="seo-cf-ck is-${WEB[k.web].cls}">${WEB[k.web].label}</span>`;
}

function gText(x, k) {
  const g = k.g;
  if (!g) return `<span class="seo-note">Google's numbers couldn't be read this time.</span>`;
  const range = `${fmtDay(g.from)} to ${fmtDay(g.to)}`;
  const marked = x.st?.status === "fixed" ? daysAgo(x.st.at) : null;
  const early = marked != null && marked < WAIT_DAYS;
  if (g.state === "one") return `<b>Google:</b> only one of them showed for these searches (${range}). 👍`;
  if (g.state === "less") {
    return `<b>Google:</b> both still showed for ${plural(g.n, "search", "searches")}, but much less: about ${fmtInt(g.shared)} shared showings (${range}),
      down from about ${fmtInt(g.before)} before. Nearly there.`;
  }
  return `<b>Google:</b> both still showed for ${plural(g.n, "search", "searches")}: about ${fmtInt(g.shared)} shared showings (${range}),
    against about ${fmtInt(g.before)} before.${early ? ` That's expected for now: it was marked done ${marked === 0 ? "today" : plural(marked, "day") + " ago"},
    and Google takes 2 to 4 weeks to catch up.` : ""}`;
}

function checkHtml(x, keep, act, full) {
  const k = x.ck;
  if (!k) return "";
  const who = k.auto ? " automatically" : k.by ? ` by ${esc(k.by)}` : "";
  const line = `Rechecked ${esc(when(k.at))}${who}`;
  if (!full) {
    return `<p class="seo-note seo-cf-ckline">${line}${WEB[k.web] ? ` · ${WEB[k.web].label}` : ""}${k.g && GST[k.g.state] ? ` · ${GST[k.g.state]}` : ""}</p>`;
  }
  const icon = (ok) => (ok === true ? "✓" : ok === false ? "✗" : ok === "warn" ? "!" : "·");
  const cls = (ok) => (ok === true ? "ok" : ok === false ? "no" : ok === "warn" ? "warn" : "info");
  const earlier = k.keep !== keep || k.act !== act;
  return `<div class="seo-cf-check">
    <div class="seo-fx-lab">Recheck ${WEB[k.web] ? `<span class="seo-cf-ck is-${WEB[k.web].cls}">${WEB[k.web].label}</span>` : ""}<span class="seo-note"> · ${line}</span></div>
    ${earlier ? `<p class="seo-note" style="margin:4px 0">Checked against the earlier plan (${esc(ACT[k.act]?.label || k.act)}, keeping ${
      esc(x[k.keep]?.path || "")}). Press Recheck to check this one.</p>` : ""}
    ${(k.items || []).length ? `<ul class="seo-cf-ckl">${k.items.map((i) => `<li class="is-${cls(i.ok)}"><span>${icon(i.ok)}</span><span>${esc(i.text)}</span></li>`).join("")}</ul>` : ""}
    <p class="seo-cf-g">${gText(x, k)}</p></div>`;
}

function cardHtml(c, x, open, LM) {
  const F = CF.get(x.id) || {};
  const keep = F.keep || x.keep, act = F.act || x.act;
  const K = x[keep], O = x[other(keep)];
  const sev = SEV[x.sev] || SEV.low;
  const done = x.s === "done", left = x.s === "left";
  const tone = done ? "done" : left ? "grey" : sev.tone;
  const head = `<div class="seo-cf-head">
    ${done ? `<span class="seo-sh-donepill">✓ Done</span>` : left ? `<span class="seo-w-pill is-grey">Left as they are</span>`
      : `<span class="seo-w-pill is-${sev.tone}">${sev.label}</span>`}
    ${ckPill(x)}
    <span class="seo-cf-top">“${esc(x.top)}”</span>
    <span class="seo-note">· ${plural(x.n, "shared search", "shared searches")} · Google showed both about ${fmtInt(x.month)} times a month</span>
    ${x.swap ? `<span class="seo-cf-swap" title="Google switched which page it showed most between the first and second half of the 90 days">Google keeps switching</span>` : ""}
    ${x.cluster ? `<span class="seo-note">· cluster “${esc(x.cluster)}”</span>` : ""}
    <span class="seo-sp"></span>
    <button type="button" class="seo-btn" data-cf-x="${x.id}" aria-expanded="${open}">${open ? "Hide" : "Details"}</button></div>`;
  const recTxt = {
    merge: `Keep <b>${esc(short(K))}</b>. Move what's useful from <b>${esc(short(O))}</b> into it, then redirect ${esc(O.path)} there.`,
    remove: `Keep <b>${esc(short(K))}</b>. <b>${esc(short(O))}</b> brings almost nothing from Google: redirect it to the page to keep, then unpublish it.`,
    differentiate: `Keep both. Give <b>${esc(short(O))}</b> its own focus so it stops competing for “${esc(x.top)}”, and link it to <b>${esc(short(K))}</b>.`,
    leave: "Leave both as they are: each one mostly shows for its own searches.",
  }[act];
  const rec = `<div class="seo-cf-rec"><span class="seo-w-pill is-${ACT[act].tone}">${ACT[act].label}</span>${recTxt}${
    F.act ? ` <span class="seo-note">(Claude's suggestion)</span>` : ""}</div>`;
  const stNote = (done || left || x.again || x.reopened) && x.st ? `<p class="seo-note" style="margin:8px 0 0">${
    x.reopened ? "↺ Marked done" : x.again ? "⚠ Marked done" : done ? "Marked done" : "Left as they are"}
    by ${esc(x.st.byName || "someone")}${x.st.at ? " · " + esc(when(x.st.at)) : ""}${x.st.note ? ": " + esc(x.st.note) : ""}${
    x.reopened ? `. The recheck on ${esc(when(x.ck.at))} didn't find the change on the website, so it's back on the list.`
      : x.again ? `. Google still shows both pages ${DONE_DAYS}+ days later: check the redirect works and the links point to the page to keep.`
      : done ? (x.resolved ? ". Google now shows one page for these searches. 👍" : ". It drops off once Google stops showing both, usually within 2 to 4 weeks.") : ""}</p>` : "";
  const pair = `<div class="seo-cf-pair">${pageBox(c, K, true, act, LM)}<div class="seo-cf-vs">vs</div>${pageBox(c, O, false, act, LM)}</div>`;
  if (!open) return `<div class="seo-cf is-${tone}">${head}${pair}${rec}${checkHtml(x, keep, act, false)}${stNote}</div>`;

  const pos = (v) => (v == null ? "—" : v);
  const rows = (x.q || []).slice(0, 8).map((s) => `<tr><td>${esc(s.q)}</td>
    <td>${pos(s[keep + "p"])} <span class="seo-note">· ${fmtInt(s[keep + "i"])}×</span></td>
    <td>${pos(s[other(keep) + "p"])} <span class="seo-note">· ${fmtInt(s[other(keep) + "i"])}×</span></td></tr>`).join("");
  return `<div class="seo-cf is-${tone}">${head}${pair}
    <p class="seo-note" style="margin:6px 0 0">Clicks, key events and positions from Google over the last 90 days. Enquiries over 12 months.</p>
    ${rec}
    <ul class="seo-cf-why">${(x.why || []).map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
    <div class="seo-table-wrap seo-cf-q" style="max-height:none"><table class="seo-table">
      <thead><tr><th>Search both show for</th><th>Page to keep: position · shown</th><th>Other page: position · shown</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    ${reviewHtml(x, F, keep, act)}
    ${checkHtml(x, keep, act, true)}
    ${actsHtml(c, x, F, K, O, act)}
    ${stNote}
    ${F.err ? `<div class="seo-fx-err"><span>⚠</span><div>${esc(F.err)}</div></div>` : ""}</div>`;
}

function reviewHtml(x, F, keep, act) {
  const busy = F.busy ? " disabled" : "";
  if (!F.review) {
    return `<div class="seo-fx-bar"><button class="seo-fx-b is-ghost" type="button" data-cf-review="${x.id}"${busy}>${
      F.busy === "review" ? spin + "Reading both pages… (about 20 seconds)" : "🔍 Check both pages with Claude"}</button></div>`;
  }
  const R = F.review;
  const RK = x[R.keep], RO = x[other(R.keep)];
  const agree = R.keep === x.keep && R.action === x.act;
  const using = keep === R.keep && act === R.action;
  return `<div class="seo-cf-rev">
    <div class="seo-fx-lab">Claude's view: ${agree ? '<span class="seo-cf-ok">agrees with the numbers</span>' : '<span class="seo-cf-diff">suggests something different</span>'}</div>
    <p style="margin:4px 0"><b>${esc(ACT[R.action].label)}</b>, keeping <b>${esc(short(RK))}</b>. ${esc(R.summary)}</p>
    <p class="seo-note" style="margin:0 0 4px">${R.same_intent ? "Same intent: people searching want the same thing from both pages."
      : "Different intent: each page answers a different need."} · ${fmtInt(R.words.a)} and ${fmtInt(R.words.b)} words ·
      ${R.shared ? `at least ${plural(R.shared, "paragraph")} the same on both` : "no paragraphs the same"}</p>
    ${R.reasons.length ? `<ul class="seo-cf-why">${R.reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
    ${R.move.length ? `<div class="seo-fx-lab" style="margin-top:8px">Worth moving from ${esc(short(RO))} into ${esc(short(RK))}</div>
      <ul class="seo-cf-why">${R.move.map((m) => `<li><b>${esc(m.heading)}</b>${m.why ? `: ${esc(m.why)}` : ""}</li>`).join("")}</ul>` : ""}
    ${R.other_focus ? `<p style="margin:6px 0 0">Give ${esc(short(RO))} its own focus: <b>“${esc(R.other_focus)}”</b></p>` : ""}
    <div class="seo-fx-bar">
      ${!agree && !using ? `<button class="seo-fx-b is-accept" type="button" data-cf-use="${x.id}">Use Claude's suggestion</button>` : ""}
      ${!agree && using ? `<button class="seo-fx-b is-ghost" type="button" data-cf-use="${x.id}">Back to the numbers' suggestion</button>` : ""}
      <button class="seo-fx-b is-ghost" type="button" data-cf-review="${x.id}"${busy}>${F.busy === "review" ? spin + "Reading…" : "↻ Check again"}</button></div>
  </div>`;
}

function linkHtml(x, F, K, O) {
  const busy = F.busy ? " disabled" : "";
  if (F.linked) {
    return `<div class="seo-cf-link"><span class="seo-cf-ok">✓ Linked</span> “${esc(F.linked.anchor)}” on ${esc(O.path)} now goes to ${esc(K.path)}.
      <button class="seo-fx-b is-ghost" type="button" data-cf-linkundo="${x.id}"${busy}>${F.busy === "undo" ? spin + "Putting it back…" : "↶ Undo"}</button></div>`;
  }
  if (!F.link) {
    return `<div class="seo-fx-bar"><button class="seo-fx-b is-ghost" type="button" data-cf-link="${x.id}"${busy}>${
      F.busy === "link" ? spin + "Finding a place on the page…" : `🔗 Link ${esc(short(O, 30))} to the page to keep`}</button></div>`;
  }
  if (F.link.already) return `<p class="seo-note">✓ ${esc(O.path)} already links to ${esc(K.path)}.</p>`;
  const l = F.link.links[0];
  if (!l) return `<p class="seo-note">No natural place for a link was found on ${esc(O.path)}. Add a sentence about ${esc(x.top)} that links to ${esc(K.path)} in WordPress.</p>`;
  const i = l.ctx.indexOf(l.anchor);
  const ctx = i < 0 ? esc(l.ctx) : esc(l.ctx.slice(0, i)) + `<ins class="seo-fx-ins">${esc(l.anchor)}</ins>` + esc(l.ctx.slice(i + l.anchor.length));
  return `<div class="seo-cf-link"><div class="seo-fx-lab">Suggested link on ${esc(O.path)}</div>
    <div class="seo-fx-txt">${ctx}</div>${l.why ? `<div class="seo-note">${esc(l.why)}</div>` : ""}
    <div class="seo-fx-bar">
      <button class="seo-fx-b is-accept" type="button" data-cf-linkok="${x.id}"${busy}>${F.busy === "apply" ? spin + "Adding…" : "✓ Add this link"}</button>
      <button class="seo-fx-b is-ghost" type="button" data-cf-linkx="${x.id}"${busy}>Cancel</button></div></div>`;
}

function actsHtml(c, x, F, K, O, act) {
  const busy = F.busy ? " disabled" : "";
  const work = c.can("seo.work");
  const canCheck = work || c.can("seo.fix");
  const keep = F.keep || x.keep;
  const cmp = `<button class="seo-fx-b is-ghost" type="button" data-cmp2="${esc(K.path + "|" + O.path)}">Compare head to head</button>`;
  const recheck = canCheck ? `<button class="seo-fx-b is-ghost" type="button" data-cf-recheck="${x.id}"${busy}>${
    F.busy === "check" ? spin + "Rechecking… (about 15 seconds)" : "↻ Recheck"}</button>` : "";
  if (x.s !== "open") {
    return `<div class="seo-fx-bar">${recheck}${work ? `<button class="seo-fx-b is-ghost" type="button" data-cf-reopen="${x.id}"${busy}>Back to open</button>` : ""}${cmp}</div>`;
  }
  const top = x.top, focus = F.review?.other_focus || "";
  const k = x.ck, same = !!k && k.keep === keep && k.act === act;
  const ready = same && k.web === "fixed" && act !== "leave";
  let steps = "", main = "";
  if (act === "merge" || act === "remove") {
    steps = `<ol class="seo-cf-steps">
      ${act === "merge" ? `<li><b>Move what's useful</b> from ${esc(O.path)} into ${esc(K.path)}${F.review?.move?.length ? " (Claude's list is above)" : ""}.
        Check the wording against the advertising rules.</li>` : ""}
      <li><b>Redirect the old address.</b> In WordPress → Tools → Redirection (or your SEO plugin's Redirects), add a 301 from
        <code>${esc(O.path)}</code> to <code>${esc(K.path)}</code>.</li>
      <li><b>Unpublish ${esc(O.path)}</b> (set it to Draft) once the redirect works, so nobody lands on a missing page.</li>
      <li><b>Point links at the page to keep.</b> Any left behind show in To fix as “Links that redirect”, with a one-click fix.</li>
      <li>Press <b>↻ Recheck</b> to confirm it's on the website, then <b>Mark done</b>. It goes in the Change log, so Results can show whether it worked.</li></ol>`;
  } else if (act === "differentiate") {
    steps = `<ol class="seo-cf-steps">
      <li><b>Give ${esc(O.path)} its own focus:</b> a new title and description without “${esc(top)}”${focus ? `, aimed at “${esc(focus)}”` : ""}.</li>
      <li><b>Link it to ${esc(K.path)}</b> with words about ${esc(top)}, so Google sees which page is the main one.</li>
      <li><b>Make sure ${esc(K.path)} answers “${esc(top)}” fully</b>, near the top.</li>
      <li>Press <b>↻ Recheck</b> to confirm it's on the website, then <b>Mark done</b>.</li></ol>`;
    if (c.can("seo.pages")) {
      main += `<button class="seo-fx-b is-accept" type="button" data-wsfix="${esc(`${O.path}|both|!${top}`)}"
        title="Opens it in the Website tab, with suggestions that leave these words out">✨ New title without “${esc(top)}”</button>`;
      if (focus) main += `<button class="seo-fx-b is-accept" type="button" data-wsfix="${esc(`${O.path}|both|${focus}`)}">✨ Aim it at “${esc(focus)}”</button>`;
    }
  }
  const leave = act === "leave";
  const hint = ready ? `<p class="seo-cf-hint">✓ The change is on the website. Press <b>Mark done</b>: Site health then rechecks it every morning while Google catches up.</p>` : "";
  return `${steps}
    ${act === "differentiate" && c.can("seo.fix") ? linkHtml(x, F, K, O) : ""}
    ${hint}
    <div class="seo-fx-bar">${main}
      ${recheck}
      ${work && !leave ? `<button class="seo-fx-b ${ready ? "is-accept" : "is-ghost"}" type="button" data-cf-done="${x.id}"${busy}>✓ Mark done</button>` : ""}
      ${work ? `<button class="seo-fx-b ${leave ? "is-accept" : "is-ghost"}" type="button" data-cf-leave="${x.id}"${busy}>Leave both as they are</button>` : ""}
      ${cmp}
      <button class="seo-fx-b is-ghost" type="button" data-cmpcl="${esc(`${K.path}|${O.path}|${act === "merge" || act === "remove" ? "merge" : "sup"}`)}">Plan it in Clusters</button>
      <button class="seo-fx-b is-ghost" type="button" data-cf-adv="${x.id}">🧭 Ask the Advisor</button></div>`;
}

/* ---------- clicks (from seo-health.js) ---------- */

export async function conflictsClick(e, c, ui, draw) {
  const t = e.target.closest("[data-cf-v],[data-cf-x],[data-cf-review],[data-cf-use],[data-cf-link],[data-cf-linkok],[data-cf-linkx],[data-cf-linkundo],[data-cf-adv],[data-cf-done],[data-cf-leave],[data-cf-reopen],[data-cf-recheck],[data-cf-all]");
  if (!t) return false;
  e.stopPropagation();
  const d = t.dataset;
  if (d.cfV) { ui.cfv = d.cfV; ui.cfx = undefined; draw(); return true; }
  if (d.cfAll !== undefined) {
    if (ALL.busy) return true;
    const picks = {};
    CF.forEach((F, id) => { if (F.act) picks[id] = { keep: F.keep, act: F.act }; });
    ALL.busy = true; ALL.err = ""; draw();
    try {
      const r = await fixApi("cfRecheck", { all: true, picks });
      if (r?.problem) ALL.err = r.problem;
      else if (r?.checks) {
        keepChecks(c, r.checks);
        const v = Object.values(r.checks);
        toast(`${plural(v.length, "conflict")} rechecked · ${v.filter((k) => k.web === "fixed").length} with the change on the website`);
        if (r.saved === false) toast("Rechecked, but not saved: another SEO update was running. Try again in a few minutes.", true);
      }
    } catch (err) { ALL.err = fixErr(err); }
    finally { ALL.busy = false; draw(); }
    return true;
  }
  const id = d.cfX || d.cfReview || d.cfUse || d.cfLink || d.cfLinkok || d.cfLinkx || d.cfLinkundo || d.cfAdv || d.cfDone || d.cfLeave || d.cfReopen || d.cfRecheck;
  const x = withStatus(c.work.health).find((y) => y.id === id);
  if (!x) return true;
  if (d.cfX !== undefined) {
    const isOpen = t.getAttribute("aria-expanded") === "true";
    ui.cfx = isOpen ? "-" : id;
    draw();
    return true;
  }
  const F = CF.get(id) || {};
  CF.set(id, F);
  const keep = F.keep || x.keep, act = F.act || x.act;
  const K = x[keep], O = x[other(keep)];
  const run = async (busy, op, body) => {
    F.busy = busy; F.err = ""; draw();
    try { return await fixApi(op, body); }
    catch (err) { F.err = fixErr(err); return null; }
    finally { F.busy = ""; draw(); }
  };

  if (d.cfRecheck) {
    const r = await run("check", "cfRecheck", { id, keep, act });
    if (r?.problem) { F.err = r.problem; draw(); return true; }
    const k = r?.checks?.[id];
    if (!k) return true;
    keepChecks(c, r.checks);
    const back = x.s === "done" && k.web === "not";
    toast(back ? "The change isn't on the website, so it's back in To sort out"
      : { fixed: "Change found on the website ✓", partly: "Partly done: see the list", not: "Not done yet",
        broken: "The page to keep doesn't open", unread: "Couldn't read the pages" }[k.web] || "Rechecked",
      back || ["not", "broken", "unread"].includes(k.web));
    if (r.saved === false) toast("Rechecked, but not saved: another SEO update was running.", true);
    draw();
    return true;
  }
  if (d.cfReview) {
    const r = await run("review", "cfReview", { id, fresh: !!F.review });
    if (r?.review) { F.review = r.review; draw(); }
    return true;
  }
  if (d.cfUse) {
    if (F.act) { F.keep = ""; F.act = ""; }   // back to the numbers
    else if (F.review) { F.keep = F.review.keep; F.act = F.review.action; }
    F.link = null; F.linked = null;
    draw();
    return true;
  }
  if (d.cfLink) {
    const r = await run("link", "cfLink", { id, keep });
    if (r) { F.link = { already: !!r.already, links: r.links || [] }; draw(); }
    return true;
  }
  if (d.cfLinkx) { F.link = null; draw(); return true; }
  if (d.cfLinkok) {
    const l = F.link?.links?.[0];
    if (!l) return true;
    const yes = await askConfirm({ title: "Add this link?", ok: "✓ Yes, add it",
      body: `<div class="seo-fx-mpage"><b>${esc(O.path)}</b></div>
        <p>“${esc(l.anchor)}” will link to <b>${esc(K.path)}</b>. Nothing else on the page changes.</p>
        <ul class="seo-fx-mlist"><li>Live straight away.</li><li>It's added to the Change log, and you can <b>Undo</b> it from here.</li></ul>` });
    if (!yes) return true;
    const issueId = "l_" + id.slice(2);
    const r = await run("apply", "linkApply", { issueId, path: K.path, links: [{ from: O.path, anchor: l.anchor }] });
    if (r) { F.linked = { issueId, anchor: l.anchor }; toast("Linked ✓"); draw(); }
    return true;
  }
  if (d.cfLinkundo) {
    const r = await run("undo", "termUndo", { issueId: F.linked?.issueId });
    if (r) { F.linked = null; F.link = null; toast("Put back"); draw(); }
    return true;
  }
  if (d.cfAdv) {
    c.work.advPrefill = { mode: "question", text: `${K.path} and ${O.path} both show in Google for “${x.top}” and compete with each other. ` +
      `Which should we keep, and exactly what should we change on the other one?` };
    c.setTab("advisor");
    return true;
  }
  if (d.cfDone) {
    const what = {
      merge: `Merged ${O.path} into ${K.path} and redirected it (301)`,
      remove: `Redirected ${O.path} to ${K.path} (301) and unpublished it`,
      differentiate: `New focus for ${O.path}, so it stops competing with ${K.path} for “${x.top}”`,
    }[act] || "Sorted out";
    const note = prompt("What was done? It's saved with the conflict, and the Change log opens so you can log it.", what);
    if (note === null) return true;
    try {
      await setSt(c, x, "fixed", note.trim() || what);
      // Recheck straight away, in the background, so Done shows whether it's on the website (and which plan was done)
      fixApi("cfRecheck", { id, keep, act }).then((r) => keepChecks(c, r?.checks)).catch(() => { /* the morning recheck picks it up */ });
      c.work.prefill = { url: O.path, title: (note.trim() || what).slice(0, 200), type: act === "differentiate" ? "Content" : "Technical" };
      toast("Marked done");
      c.setTab("log");
    } catch (err) {
      F.err = /permission/i.test(String(err.message || err)) ? "You don't have permission to change this." : String(err.message || err);
      draw();
    }
    return true;
  }
  if (d.cfLeave || d.cfReopen) {
    let note = "";
    if (d.cfLeave) {
      note = prompt("Why leave both pages as they are? The reason is kept with the conflict.", F.review?.action === "leave" ? F.review.summary : "");
      if (note === null) return true;
      if (note.trim().length < 3) { F.err = "Add a short reason, so others know why they were left."; draw(); return true; }
    }
    try {
      await setSt(c, x, d.cfLeave ? "ignored" : "open", note.trim());
      toast(d.cfLeave ? "Left as they are" : "Back on the list");
      ui.cfx = undefined;
      draw();
    } catch (err) {
      F.err = /permission/i.test(String(err.message || err)) ? "You don't have permission to change this." : String(err.message || err);
      draw();
    }
    return true;
  }
  return true;
}

/* ---------- styles ---------- */

const CSS = `
.seo-cf-intro p{margin:0 0 4px}
.seo-cf-intro .seo-h-help p + p{margin-top:6px}
.seo-cf-sum{font-size:14px;line-height:1.6}
.seo-cf{margin-bottom:12px;padding:14px;background:#fff;border:1px solid #e5e7eb;border-left:3px solid var(--tone,#94a3b8);border-radius:12px;font-size:13px}
.seo-cf.is-red{--tone:#dc2626}.seo-cf.is-amber{--tone:#d97706}.seo-cf.is-done{--tone:#16a34a}
.seo-cf-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin-bottom:10px}
.seo-cf-top{font-weight:700;font-size:13.5px}
.seo-cf-swap{padding:1px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:11.5px;font-weight:600}
.seo-cf-pair{display:grid;grid-template-columns:minmax(0,1fr) 28px minmax(0,1fr);gap:8px;align-items:stretch}
.seo-cf-vs{display:grid;place-items:center;color:#94a3b8;font-weight:700;font-size:12px}
.seo-cf-pg{min-width:0;padding:10px 12px;border:1px solid #e5e7eb;border-radius:10px;background:#f8fafc}
.seo-cf-pg.is-keep{border-color:#86efac;background:#f0fdf4}
.seo-cf-tag{margin-bottom:2px;font-size:11px;font-weight:700;letter-spacing:.03em;text-transform:uppercase;color:#64748b}
.seo-cf-pg.is-keep .seo-cf-tag{color:#15803d}
.seo-cf-t{font-size:13.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-cf-path{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.seo-cf-nums{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:6px;font-size:12px;color:#475569}
.seo-cf-rec{margin:10px 0 0;padding:10px 12px;border:1px solid #bfdbfe;border-radius:10px;background:#eff6ff;line-height:1.55}
.seo-cf-rec .seo-w-pill{margin-right:6px}
.seo-cf-why,.seo-cf-steps{margin:8px 0 0;padding-left:20px;line-height:1.55}
.seo-cf-why li,.seo-cf-steps li{margin:3px 0}
.seo-cf-steps code{padding:1px 5px;border-radius:4px;background:#f1f5f9;font-size:12px}
.seo-cf-q{margin-top:10px}
.seo-cf-q tbody tr{cursor:default}
.seo-cf-q td:first-child{white-space:normal}
.seo-cf-rev{margin-top:10px;padding:10px 12px;border:1px solid #ddd6fe;border-radius:10px;background:#faf5ff;line-height:1.55}
.seo-cf-ok{color:#15803d;font-weight:700}.seo-cf-diff{color:#b45309;font-weight:700}
.seo-cf-link{margin-top:10px;padding:10px 12px;border:1px dashed #cbd5e1;border-radius:10px}
.seo-cf-ck{padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:700;white-space:nowrap}
.seo-cf-ck.is-ok{background:#dcfce7;color:#166534}
.seo-cf-ck.is-part,.seo-cf-ck.is-wait{background:#fef3c7;color:#92400e}
.seo-cf-ck.is-no{background:#fee2e2;color:#b91c1c}
.seo-cf-ck.is-grey{background:#f1f5f9;color:#475569}
.seo-cf-ckline{margin:6px 0 0}
.seo-cf-check{margin-top:10px;padding:10px 12px;border:1px solid #e5e7eb;border-radius:10px;background:#f8fafc;line-height:1.5}
.seo-cf-ckl{list-style:none;margin:6px 0 0;padding:0}
.seo-cf-ckl li{display:flex;gap:8px;padding:3px 0}
.seo-cf-ckl li > span:first-child{flex:none;width:16px;font-weight:700;text-align:center}
.seo-cf-ckl li.is-ok > span:first-child{color:#16a34a}
.seo-cf-ckl li.is-no > span:first-child{color:#dc2626}
.seo-cf-ckl li.is-warn > span:first-child{color:#d97706}
.seo-cf-ckl li.is-info{color:#64748b}
.seo-cf-g{margin:8px 0 0}
.seo-cf-hint{margin:10px 0 0;padding:8px 12px;border:1px solid #bbf7d0;border-radius:8px;background:#f0fdf4;line-height:1.5}
@media (max-width:760px){
  .seo-cf-pair{grid-template-columns:minmax(0,1fr)}
  .seo-cf-vs{display:none}
  .seo-cf .seo-fx-bar{flex-wrap:wrap}
  .seo-cf .seo-fx-bar .seo-fx-b{flex:1 1 auto;min-height:40px;justify-content:center}
}
`;

function injectCss() {
  if (document.getElementById("seo-conflicts-css")) return;
  const s = document.createElement("style");
  s.id = "seo-conflicts-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
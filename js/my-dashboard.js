// My dashboard (#/home): a personal summary for whoever is logged in.
// Only reads existing data: kits, borrows, JT releases, requests, treatment usage and saved forms.
// Today strip and quick actions at the top; each person can reorder, hide and collapse the cards (kept on this device).
// Tasks: done, notes, passing on and reopening go through Apps Script (staffTask), which tells the person who assigned it.
import { can, isInjector, isAdmin } from "./perms.js";
import { openTaskPanel, statusPillHtml, isTaskOpen } from "./task-panel.js";
import {
  listProducts, listAllLots, listKits, listLoans, listReleases, listRequests, listMyUsage, listShortUsage, listPos,
  isKitProduct, kitUnits, expiryState, plural, unitPlural, lowAt, myUid, reqNumber, REQ_STATUS, REL_STATUS, countDue, countLocs, dayKey, listCountsOn,
  listCounts, listShortAll, listInvestigations, listUnrecordedTreatments, getCountSettings, getMyKitDay,
} from "./inventory-api.js";
import { listMySubmissions } from "./form-submissions.js";
import { db } from "./firebase-config.js";
import { doc, getDoc, getDocs, collection, query, where, limit, FieldPath } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { confirmDialog } from "./dialog.js";
import { showSoapPanel } from "./soap-panel.js";
import { parseRecordDate } from "./transcripts.js";
import { callApi } from "./appointments.js";
import { showToast } from "./utils.js";
import { renderDayCard, daysToReview, setDayView } from "./staff-days.js";
import { myUnseenReviews, markReviewSeen } from "./eod-reviews.js";
import { openStartOfDayKit, isStartOfDayOff } from "./start-of-day.js";
import { mountMyNotes } from "./my-notes.js";
import { mountRecordingJobs } from "./recording-bar.js";
import { mountMyVisits } from "./my-visits.js";
import { mountMyFollowUps } from "./prospects.js";
import { getDashPrefs, saveDashPrefs, syncDashPrefs } from "./dash-prefs.js";
import { enableDashArrange } from "./dash-arrange.js";
import { mountKitRestock } from "./kit-restock.js";
import { mountTxRecords } from "./tx-records-card.js";
import { myOldDrafts, draftHref, DRAFT_REMIND_DAYS } from "./record-drafts.js";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => String(+Number(n || 0).toFixed(1));
const DAY = 864e5;
const niceKey = (key) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
};
const shortDay = (d) => (d ? d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : "");
const toMs = (v) => (v && v.toDate ? v.toDate().getTime() : v ? Date.parse(v) || 0 : 0);
const ICON = {
  alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  ok: '<polyline points="20 6 9 17 4 12"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>',
  count: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/><polyline points="9 14 11 16 15 12"/>',
  kit: '<path d="m18 2 4 4"/><path d="m17 7 3-3"/><path d="M19 9 8.7 19.3a2.4 2.4 0 0 1-3.4 0l-.6-.6a2.4 2.4 0 0 1 0-3.4L15 5"/><path d="m9 11 4 4"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><line x1="7" y1="12" x2="17" y2="12"/>',
  box: '<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/>',
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="14 3 14 9 20 9"/><line x1="8" y1="14" x2="14" y2="14"/>',
  cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>',
  chev: '<polyline points="6 9 12 15 18 9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  refund: '<path d="M3 12a9 9 0 1 0 3-6.7"/><polyline points="3 3 3 9 9 9"/><path d="M12 8v8"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
};
const svg = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
// Each card's header icon (coloured with the card's Arrange colour, if it has one)
const CARD_ICON = {
  "Needs you now": ICON.alert, "Visits without a record": ICON.note, "My appointments & notes": ICON.cal,
  Tasks: ICON.ok, "My follow-ups": ICON.chat, "My kit": ICON.kit, "My records": ICON.note,
  "What I used": ICON.box, "My requests": ICON.box, "Stock I use": ICON.box, "Clinic overview": ICON.info,
  "Start & end of day": ICON.cal, "My refunds": ICON.refund, "Treatment records": ICON.count,
};
const cardHead = (title) => `${CARD_ICON[title] ? `<span class="md-hic">${svg(CARD_ICON[title])}</span>` : ""}<h3>${esc(title)}</h3>`;
const card = (title, inner, cls = "", link = "") => `
  <section class="md-card ${cls}">
    <div class="md-card-head">${cardHead(title)}${link}</div>
    ${inner}
  </section>`;
// An empty card shrinks to one line
const quiet = (title, text, href = "") => (href
  ? `<a class="md-card md-quiet" href="${href}"><strong>${esc(title)}</strong><span>${esc(text)}</span><i aria-hidden="true">›</i></a>`
  : `<div class="md-card md-quiet"><strong>${esc(title)}</strong><span>${esc(text)}</span></div>`);

// The cards, in their default order. "notes" is for everyone; "visits" for anyone who records treatments; the rest need their dash.* tick.
const DASH_CARDS = [
  ["attention", "Needs you now"], ["visits", "Visits without a record"], ["txrecords", "Treatment records"],
  ["appts", "My appointments & notes"], ["tasks", "Tasks"],
  ["refunds", "My refunds"],
  ["followups", "My follow-ups"],
  ["notes", "My notes"], ["days", "Start & end of day"], ["kit", "My kit"], ["records", "My records"], ["usage", "What I used"],
  ["requests", "My requests"], ["stock", "Stock I use"], ["overview", "Clinic overview"],
];
const SIDE_CARDS = new Set(["notes", "kit", "requests", "stock"]);
const allowedCard = (k) => k === "notes" || k === "refunds" || (k === "visits" ? can("consult.record")
  : k === "txrecords" ? can("consult.record") || can("dash.records")
  : k === "followups" ? can("menu.prospects") : can(`dash.${k}`));

// Per person: hidden and collapsed cards, the order, columns and colours (dash-prefs.js: this device and their login)
const hideKey = (uid) => ({ uid, f: "hidden" });
const foldKey = (uid) => ({ uid, f: "folded" });
const readSet = (k) => new Set(getDashPrefs(k.uid)[k.f]);
const writeSet = (k, set) => saveDashPrefs(k.uid, { [k.f]: [...set] });
const readOrder = (uid) => getDashPrefs(uid).order;
const writeOrder = (uid, list) => saveDashPrefs(uid, { order: list });
// Left or right column: where they've put it, otherwise its usual place
const sideOf = (uid, k) => { const c = getDashPrefs(uid).cols[k]; return c ? c === "side" : SIDE_CARDS.has(k); };
const colorAttr = (uid, k) => { const c = getDashPrefs(uid).colors[k]; return c ? ` data-mdc="${c}"` : ""; };
// Saved order first. A card that's new since then goes straight after the card before it in the default order.
const byOrder = (list, order) => {
  const keys = DASH_CARDS.map(([k]) => k);
  if (!order.length) return [...list].sort((a, b) => keys.indexOf(a[0]) - keys.indexOf(b[0]));
  const seq = order.filter((k) => keys.includes(k));
  keys.forEach((k, i) => {
    if (seq.includes(k)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) { const p = seq.indexOf(keys[j]); if (p !== -1) { at = p + 1; break; } }
    seq.splice(at, 0, k);
  });
  return [...list].sort((a, b) => seq.indexOf(a[0]) - seq.indexOf(b[0]));
};

// Today's appointments for this staff member (matched on their name in the schedule)
async function myAppointments(staff, key) {
  const snap = await getDoc(doc(db, "appts_by_day", key));
  const list = snap.exists() && Array.isArray(snap.data().appointments) ? snap.data().appointments : [];
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  const full = norm(staff && staff.name);
  const first = full.split(" ")[0];
  if (!first) return [];
  return list.filter((a) => {
    const n = norm(a.staff);
    return n && (n === full || n.includes(full) || full.includes(n) || n.split(" ")[0] === first);
  }).sort((a, b) => (a.sortMinutes || 0) - (b.sortMinutes || 0));
}

// Every staff task that isn't done (Open, In progress, On hold), soonest due first
async function openTasks() {
  const snap = await getDocs(query(collection(db, "staff-task-list"), where("status", "in", ["Open", "In progress", "On hold"])));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(a.dueDate || "9999").localeCompare(String(b.dueDate || "9999")));
}
// Every task I've assigned, open or done (for "Done in the last 7 days")
async function myCreatedTasks(uid) {
  if (!uid) return [];
  const snap = await getDocs(query(collection(db, "staff-task-list"), where("createdByUid", "==", uid)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
// Tasks that were for me or that I finished, done in the last 90 days, newest first
async function myDoneTasks(ids, name) {
  const col = collection(db, "staff-task-list");
  const idList = [...new Set((ids || []).filter(Boolean).map(String))].slice(0, 10);
  const jobs = [];
  if (idList.length) jobs.push(getDocs(query(col, where("assignedToId", "in", idList))));
  if (name) jobs.push(getDocs(query(col, where("completedBy", "==", name))));
  const res = await Promise.allSettled(jobs);
  if (jobs.length && res.every((r) => r.status === "rejected")) throw res[0].reason;
  const seen = new Map();
  res.forEach((r) => { if (r.status === "fulfilled") r.value.docs.forEach((d) => seen.set(d.id, { id: d.id, ...d.data() })); });
  const ms = (t) => toMs(t.completedAt || t.updatedAt);
  const since = Date.now() - 90 * DAY;
  return [...seen.values()].filter((t) => !isTaskOpen(t) && ms(t) >= since).sort((a, b) => ms(b) - ms(a));
}
// Emails from Task Manager waiting to go out (the same list as Task history → Scheduled), soonest first
const SCHED_WAITING = ["scheduled", "failed", "sending"];
async function scheduledEmails() {
  const snap = await getDocs(query(collection(db, "task_scheduled"), where("status", "in", SCHED_WAITING), limit(200)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((s) => SCHED_WAITING.includes(s.status))
    .sort((a, b) => (Number(a.sendAtMs) || 0) - (Number(b.sendAtMs) || 0));
}

// Recall call-backs due today (or missed on an earlier day) for me. Uses the same query as Recall's "My calls" count.
async function myCallBacks(uid) {
  if (!uid) return [];
  const snap = await getDocs(query(collection(db, "recalls"),
    where("status", "==", "open"), where("stage", "==", "call"), where("assignedToId", "==", uid)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }))
    .filter((c) => c.callBackDue)
    .sort((a, b) => String(a.callBackDue).localeCompare(String(b.callBackDue)));
}
// Open refunds: which tasks are refund steps, and which steps are mine
async function openRefunds() {
  const snap = await getDocs(query(collection(db, "refunds"), where("status", "==", "open")));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
const refWaiting = (steps, s) => s.key !== "approve" && steps.some((x) => x.key === "approve" && !x.done);
const TASK_TAB_KEY = "dm.dash.tasktab";
const readTaskTab = () => { try { return localStorage.getItem(TASK_TAB_KEY) || "mine"; } catch { return "mine"; } };
const saveTaskTab = (v) => { try { localStorage.setItem(TASK_TAB_KEY, v); } catch { /* private mode */ } };

function taskErr(ex) {
  return {
    FORBIDDEN: "Only the person it's for, the person who assigned it, or an Admin can change this task.",
    NOT_FOUND: "This task has been removed.",
    NO_NOTE: "Write a note first.",
    NO_STAFF: "Choose someone to pass it to.",
    DONE: "It's already done. Reopen it first.",
    BUSY: "The server is busy. Try again in a moment.",
    UNAUTHORIZED: "Your session has expired. Log out and back in.",
    INVALID_PIN: "The server hasn't been updated yet. Deploy a new Apps Script version.",
  }[ex && ex.code] || "Couldn't save. Try again.";
}

// A small window with a form. onSubmit throws to show an error and keep the window open.
function taskDialog({ title, intro = "", inner, submit = "", cancel = "Cancel", onSubmit, wide = false }) {
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog " + (wide ? "th-dialog" : "fe-confirm");
  dlg.innerHTML = `<form class="lh-form" novalidate>
    <div class="lh-dialog-head"><h3>${esc(title)}</h3>${intro ? `<p>${intro}</p>` : ""}</div>
    ${inner}
    <p class="lh-error" role="alert" hidden></p>
    <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-act="cancel">${esc(cancel)}</button>
      ${submit ? `<button type="submit" class="lh-btn is-primary">${esc(submit)}</button>` : ""}</div></form>`;
  const form = dlg.querySelector("form");
  const err = dlg.querySelector(".lh-error");
  dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!onSubmit) { dlg.close(); return; }
    const btn = form.querySelector('[type="submit"]');
    err.hidden = true;
    if (btn) { btn.disabled = true; btn.dataset.label = btn.textContent; btn.textContent = "Saving…"; }
    try {
      await onSubmit(form);
      dlg.close();
    } catch (ex) {
      console.error("Task change failed:", ex);
      err.textContent = ex && ex.message && !ex.code ? ex.message : taskErr(ex);
      err.hidden = false;
      if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label; }
    }
  });
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
  return dlg;
}

// My consultation notes (from recordings), newest first. Reviewed or still a Draft.
async function myNotes(staff) {
  const name = String((staff && staff.name) || "").trim();
  if (!name) return [];
  const snap = await getDocs(query(collection(db, "appointment_transcripts"), where(new FieldPath("Staff Name"), "==", name)));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return {
      id: d.id,
      patientName: String(x["Patient Name"] || ""),
      patientId: String(x["Patient ID"] || ""),
      patientDocId: String(x["Patient Doc ID"] || ""),
      reviewed: /^reviewed$/i.test(String(x.Status || "")),
      date: parseRecordDate(x["Record Date and Time"]),
      dateText: String(x["Record Date and Time"] || ""),
    };
  }).sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0));
}

// Forms saved today (any staff), to show which of my patients have their forms done
async function formsToday(key) {
  const snap = await getDocs(query(collection(db, "form_submissions"), where("recordDate", "==", key)));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { patientId: String(x.patientId || ""), pttId: String(x.patientPttId || ""), name: String(x.patientName || "") };
  });
}

export async function mountMyDashboard(container, { staff } = {}) {
  const first = String((staff && staff.name) || "").split(" ")[0];
  const hr = new Date().getHours();
  const greet = hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening";

  const root = document.createElement("section");
  root.className = "page wide md";
  root.innerHTML = `
    <header class="md-hero">
      <div class="md-hero-main">
        <p class="md-hero-date">${esc(new Date().toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long", year: "numeric" }))}
          · <span data-role="updated">loading…</span></p>
        <h2>${greet}${first ? `, ${esc(first)}` : ""}</h2>
        <p class="md-hero-sum" data-role="summary">Getting your day ready…</p>
      </div>
      <div class="md-hero-acts">
        <button type="button" class="btn-ghost" data-act="arrange" aria-pressed="false">${svg(ICON.grid)}<span>Arrange</span></button>
        <button type="button" class="btn-ghost" data-act="customise">${svg(ICON.sliders)}<span>Customise</span></button>
        <button type="button" class="btn-ghost" data-act="refresh">${svg(ICON.refresh)}<span>Refresh</span></button>
      </div>
    </header>
    <div data-role="rec-jobs" class="md-rec-slot" hidden></div>
    <div data-role="body"></div>`;
  container.replaceChildren(root);
  const body = root.querySelector('[data-role="body"]');
  mountRecordingJobs(root.querySelector('[data-role="rec-jobs"]'));   // live; outside body, so Refresh doesn't redraw it

  const canKit = isInjector();
  const canManage = can("inventory.manage");
  const canOrder = canManage || can("inventory.order");
  const canJt = canManage || can("inventory.jt");
  const canReq = can("inventory.request");
  const canReport = can("menu.reports");
  const canCount = can("inventory.count") || canOrder;
  const safe = (p, fallback) => Promise.resolve(p).catch((err) => { console.warn("Dashboard:", err); return fallback; });
  /* ---------- While it loads: every card in place, each saying "Loading…" ---------- */
  const LOADING = '<div class="mv-loading"><span class="mv-spin" aria-hidden="true"></span>Loading…</div>';
  function shellHtml() {
    const me = myUid();
    const hidden = readSet(hideKey(me));
    const here = (k) => allowedCard(k) && !hidden.has(k)
      && !(k === "kit" && !canKit) && !(k === "overview" && !(canOrder || canJt)) && !(k === "days" && !isAdmin());
    const list = byOrder(DASH_CARDS, readOrder(me)).filter(([k]) => here(k));
    const box = ([k, label]) => (k === "visits" ? '<section class="md-card" data-role="visits"></section>'
      : k === "txrecords" ? '<section class="md-card" data-role="txrecords"></section>'
      : k === "followups" ? '<section class="md-card" data-role="followups"></section>'
      : `<section class="md-card is-loading"${colorAttr(me, k)}><div class="md-card-head">${cardHead(label)}</div>${LOADING}</section>`);
    const main = list.filter(([k]) => !sideOf(me, k));
    const side = list.filter(([k]) => sideOf(me, k));
    const kpis = `<div class="md-kpis">${[0, 1, 2].map(() => `<div class="md-kpi is-loading">
      <span class="md-kpi-l">Loading…</span><span class="md-kpi-v">—</span><span class="md-kpi-s">&nbsp;</span></div>`).join("")}</div>`;
    return `${kpis}<div class="md-layout${side.length ? "" : " is-single"}">
        <div class="md-col md-main">${main.map(box).join("")}</div>
        ${side.length ? `<div class="md-col md-side">${side.map(box).join("")}</div>` : ""}
      </div>`;
  }
  // Shows the shells, and starts the visits card straight away (it loads on its own)
  function showShell() {
    body.innerHTML = shellHtml();
    placeVisits();
    placeTxRecords();
    placeFollowUps();
  }

  /* ---------- Visits without a record: made once, so it keeps its place and doesn't reload with the rest ---------- */
  let visitsCard = null;
  let visitsCtl = null;
  function visitsSection() {
    if (visitsCard) return visitsCard;
    visitsCard = document.createElement("section");
    visitsCard.className = "md-card md-visits-card";
    visitsCard.innerHTML = `<div class="md-card-head">${cardHead("Visits without a record")}
        <span class="md-count" data-role="vcount" hidden></span>
        ${can("paper.enter") ? '<a class="md-link" href="#/paper">Open Paper records</a>' : ""}</div>
      <div data-role="vbody"></div>`;
    visitsCtl = mountMyVisits(visitsCard.querySelector('[data-role="vbody"]'), {
      onCount: (n) => {
        const b = visitsCard.querySelector('[data-role="vcount"]');
        b.hidden = !n;
        b.textContent = n ? String(n) : "";
      },
    });
    return visitsCard;
  }
  function placeVisits() {
    const slot = body.querySelector('[data-role="visits"]');
    if (slot && allowedCard("visits")) slot.replaceWith(visitsSection());
  }

  /* ---------- My follow-ups (prospects): made once and kept live, like Visits without a record ---------- */
  let fuCard = null;
  function followUpsSection() {
    if (fuCard) return fuCard;
    fuCard = document.createElement("section");
    fuCard.className = "md-card md-fu-card";
    fuCard.innerHTML = `<div class="md-card-head">${cardHead("My follow-ups")}
        <span class="md-count" data-role="fucount" hidden></span>
        <a class="md-link" href="#/prospects/followups">All follow-ups</a></div>
      <div data-role="fubody"></div>`;
    mountMyFollowUps(fuCard.querySelector('[data-role="fubody"]'), {
      bare: true,
      alive: () => root.isConnected,
      onCount: (due) => {
        const b = fuCard.querySelector('[data-role="fucount"]');
        b.hidden = !due;
        b.textContent = due ? String(due) : "";
        b.title = due ? `${due} due today or overdue` : "";
      },
    });
    return fuCard;
  }
  function placeFollowUps() {
    const slot = body.querySelector('[data-role="followups"]');
    if (slot && allowedCard("followups")) slot.replaceWith(followUpsSection());
  }

  /* ---------- Treatment records: made once and kept live, like Visits without a record ---------- */
  let txCard = null;
  let txCtl = null;
  function txSection() {
    if (txCard) return txCard;
    txCard = document.createElement("section");
    txCard.className = "md-card md-tx-card";
    txCard.innerHTML = `<div class="md-card-head">${cardHead("Treatment records")}
        <span class="md-count is-draft" data-role="txcount" hidden></span></div>
      <div data-role="txbody"></div>`;
    txCtl = mountTxRecords(txCard.querySelector('[data-role="txbody"]'), {
      onCount: (n) => {
        const b = txCard.querySelector('[data-role="txcount"]');
        b.hidden = !n;
        b.textContent = n ? `${n} draft${n === 1 ? "" : "s"}` : "";
        b.title = n ? "Your drafts waiting to be finished" : "";
      },
    });
    return txCard;
  }
  function placeTxRecords() {
    const slot = body.querySelector('[data-role="txrecords"]');
    if (slot && allowedCard("txrecords")) slot.replaceWith(txSection());
  }

  showShell();
  // Arrange: drag cards and choose colours
  const arrange = enableDashArrange(root, {
    uid: () => myUid(),
    onMove: ({ main, side }) => {
      const me = myUid();
      const p = getDashPrefs(me);
      const cols = { ...p.cols };
      main.forEach((k) => { cols[k] = "main"; });
      side.forEach((k) => { cols[k] = "side"; });
      const seen = new Set([...main, ...side]);
      const rest = byOrder(DASH_CARDS, p.order).map(([k]) => k).filter((k) => !seen.has(k));
      saveDashPrefs(me, { order: [...main, ...side, ...rest], cols });
    },
    onColor: (k, c) => {
      const me = myUid();
      const colors = { ...getDashPrefs(me).colors };
      if (c) colors[k] = c; else delete colors[k];
      saveDashPrefs(me, { colors });
    },
  });

  // Their layout from their login (e.g. set up on another iPad): redraw if it's different from this device's
  syncDashPrefs(myUid()).then((changed) => {
    if (changed && root.isConnected) { showShell(); load(); }
  });
  let drawTasks = () => {};
  let drawDoneList = () => {};
  let loadedAt = 0;
  let taskMap = new Map();
  let taskState = { tasks: [], myCreated: [], myDone: [], doneErr: false };
  // Done tab: its filters, sort and how many rows show (kept while the page is open)
  const DONE_STEP = 25;
  let doneShown = DONE_STEP;
  let doneQ = "";
  let donePeriod = "30";   // "today", "7", "30" or "90" (days)
  let doneFrom = "";       // who assigned it ("" = anyone)
  let doneWho = "";        // "" anyone, "me", "other"
  let doneSort = { k: "done", dir: -1 };
  let schedScope = "mine";   // Scheduled tab: "mine" or "all"
  // For me: by any of my staff IDs, or my name. doneByMe: I'm the one who ticked it.
  const nmMe = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  const myIdList = () => [...new Set([myUid(), staff && staff.id, staff && staff.staffId, staff && staff.uid].filter(Boolean).map(String))];
  const isMineTask = (t) => (!!t.assignedToId && myIdList().includes(String(t.assignedToId)))
    || (!!t.assignedToName && nmMe(t.assignedToName) === nmMe(staff && staff.name));
  const doneByMe = (t) => !!t.completedBy && nmMe(t.completedBy) === nmMe(staff && staff.name);
  const doneMs = (t) => toMs(t.completedAt || t.updatedAt);
  // A scheduled email I set up (by login if it was saved, otherwise by name)
  const isMineSched = (s) => (!!s.createdByUid && s.createdByUid === myUid())
    || (!!s.createdBy && nmMe(s.createdBy) === nmMe(staff && staff.name));

  // "Updated 2 min ago", kept current while the page is open
  const updatedEl = root.querySelector('[data-role="updated"]');
  const tickUpdated = () => {
    if (!root.isConnected) { clearInterval(updTimer); return; }
    if (!loadedAt) return;
    const mins = Math.floor((Date.now() - loadedAt) / 60000);
    updatedEl.textContent = mins < 1 ? "updated just now" : `updated ${mins} min ago`;
  };
  const updTimer = setInterval(tickUpdated, 30000);

  async function load() {
    const me0 = myUid();
    const hidden = readSet(hideKey(me0));
    const show = (k) => allowedCard(k) && !hidden.has(k);
    const todayKey = dayKey();
    const reviewsP = safe(myUnseenReviews(me0), []);
    const toReviewP = isAdmin() && show("days") ? safe(daysToReview(), null) : Promise.resolve(null);
    const [products, lots, kits, loans, rels, myReqs, usage, records, shorts, pos, allReqs, countsToday, appts, tasks, openCounts, allShorts, notes, formsT, invs, unrec, countCfg, myDay, myCreated, callBacks, refunds, sodOff, myDone, sched, oldDrafts] = await Promise.all([
      safe(listProducts(), []),
      safe(listAllLots(), []),
      safe(listKits(), []),
      safe(listLoans(), []),
      safe(listReleases(), []),
      canReq ? safe(listRequests({ mine: true }), []) : [],
      safe(listMyUsage(31), []),
      safe(listMySubmissions(31), []),
      canOrder || canJt ? safe(listShortUsage(), []) : [],
      canOrder ? safe(listPos(), []) : [],
      canOrder ? safe(listRequests({ max: 300 }), []) : [],
      safe(listCountsOn(todayKey), []),
      show("appts") ? safe(myAppointments(staff, todayKey), []) : [],
      safe(openTasks(), []),
      canReport ? safe(listCounts({ openOnly: true }), []) : [],
      canReport ? safe(listShortAll(), []) : [],
      show("appts") ? safe(myNotes(staff), []) : [],
      show("appts") ? safe(formsToday(todayKey), []) : [],
      can("inventory.count") || canOrder || canReport ? safe(listInvestigations({ open: true }), []) : [],
      show("attention") && (can("consult.record") || canReport)
        ? safe(listUnrecordedTreatments({ fromKey: dayKey(new Date(Date.now() - 7 * DAY)), toKey: dayKey(new Date(Date.now() - DAY)) }), { items: [] })
        : { items: [] },
      safe(getCountSettings(), { dueBy: "10:00" }),
      canKit ? safe(getMyKitDay(), null) : null,
      show("tasks") ? safe(myCreatedTasks(me0), []) : [],
      show("attention") && (can("recall.work") || can("recall.manage")) ? safe(myCallBacks(me0), []) : [],
      safe(openRefunds(), []),
      safe(isStartOfDayOff(), false),
      show("tasks") ? safe(myDoneTasks(myIdList(), staff && staff.name), null) : [],
      show("tasks") ? safe(scheduledEmails(), null) : null,
      show("attention") ? safe(myOldDrafts(), []) : [],
    ]);
    if (!root.isConnected) return;
    const [reviewNotes, dayReview] = await Promise.all([reviewsP, toReviewP]);
    if (!root.isConnected) return;
    const me = myUid();
    const now = Date.now();
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const myKits = kits.filter((k) => k.staffUid === me);
    const byId = new Map(products.map((p) => [p.id, p]));
    const lotsOf = (pid) => lots.filter((l) => l.productId === pid);
    // Tasks assigned to me: by staff ID (whichever ID the staff list uses) or, failing that, by name
    const nmT = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
    const myIds = [me, staff && staff.id, staff && staff.staffId, staff && staff.uid].filter(Boolean).map(String);
    const isMine = (t) => (!!t.assignedToId && myIds.includes(String(t.assignedToId)))
      || (!!t.assignedToName && nmT(t.assignedToName) === nmT(staff && staff.name));

    /* ---------- Needs my attention ---------- */
    const att = [];
    // What's been counted today (by anyone): Shelf/JT per product, kits per lot
    const doneKeys = new Set(countsToday.flatMap((c) => c.lines.map((l) =>
      l.loc === "kit" ? `kit|${l.ref}` : c.kind === "opening" ? `${l.productId}|${l.loc}` : "")));
    // Opening count: the Shelf, JT-only products and every injector's kit for kit products due today.
    // JT storage is optional for products also counted on the Shelf (the same rule as the count page and the card).
    let countLeft = null;
    let countLate = false;
    let countDueText = "";
    if (canCount) {
      const dueKeys = products.filter((p) => countDue(p)).flatMap((p) => {
        const locs = countLocs(p);
        return [
          ...locs.filter((loc) => !(loc === "jt" && locs.includes("shelf"))).map((loc) => `${p.id}|${loc}`),
          ...(isKitProduct(p) ? kits.filter((k) => k.productId === p.id).map((k) => `kit|${k.id}`) : []),
        ];
      });
      if (dueKeys.length) {
        countLeft = dueKeys.filter((k) => !doneKeys.has(k)).length;
        const [dh, dm] = String(countCfg.dueBy || "10:00").split(":").map(Number);
        const nowD = new Date();
        countLate = nowD.getHours() * 60 + nowD.getMinutes() >= dh * 60 + dm;
        countDueText = `${((dh + 11) % 12) + 1}:${String(dm).padStart(2, "0")}${dh < 12 ? "am" : "pm"}`;
        if (countLeft) {
          att.push({ tone: countLate ? "bad" : "warn",
            text: countLate ? `Opening count overdue (due ${countDueText}): ${countLeft} still to count` : `Opening count: ${countLeft} still to count (due ${countDueText})`,
            href: "#/tasks/count", act: "Count now" });
        }
      }
    }
    // Reporting: differences and saved-short records waiting for someone
    if (canReport) {
      const diffs = openCounts.reduce((a, c) => a + (Number(c.openCount) || 0), 0);
      if (diffs) att.push({ tone: "warn", text: `${diffs} count difference${diffs === 1 ? "" : "s"} to review`,
        href: "#/reports/variance", act: "Review" });
      const shortOpen = allShorts.filter((u) => !u.resolved).length;
      if (shortOpen) att.push({ tone: "bad", text: `${shortOpen} saved short record${shortOpen === 1 ? "" : "s"} to resolve`,
        href: "#/reports/short", act: "Resolve" });
    }
    // Investigations: recounts for the onsite team (never the first counter, unless allowed), reviews for admins
    if (invs.length) {
      const recounts = canCount ? invs.filter((v) => v.status === "recount" && (v.openedByUid !== me || v.aloneApproved === true)) : [];
      if (recounts.length === 1) {
        att.push({ tone: "warn", text: `Recount needed: ${recounts[0].productName} (${recounts[0].loc === "jt" ? "JT storage" : "Shelf"})`,
          href: `#/inventory/investigations/${encodeURIComponent(recounts[0].id)}`, act: "Recount" });
      } else if (recounts.length) {
        att.push({ tone: "warn", text: `${recounts.length} recounts needed`, href: "#/inventory/investigations", act: "Recount" });
      }
      if (canManage) {
        const reviews = invs.filter((v) => v.status === "review").length;
        if (reviews) att.push({ tone: "bad", text: `${reviews} investigation${reviews === 1 ? " needs" : "s need"} your review`,
          href: "#/inventory/investigations", act: "Review" });
        const stuck = invs.filter((v) => v.status === "recount" && v.aloneApproved !== true && v.openedAt && now - v.openedAt > DAY).length;
        if (stuck) att.push({ tone: "info", text: `${stuck} recount${stuck === 1 ? " has" : "s have"} been waiting over a day`,
          href: "#/inventory/investigations", act: "Open" });
      }
    }

    // Booked for a service that uses stock, but no treatment record used it (the last 7 days, up to yesterday)
    if (unrec.items.length) {
      const nmS = (s) => String(s || "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
      const meFull = nmS(staff && staff.name);
      const meFirst = meFull.split(" ")[0];
      const isMineAppt = (b) => {
        const n = nmS(b.staff);
        return !!n && !!meFull && (n === meFull || n.includes(meFull) || meFull.includes(n) || n.split(" ")[0] === meFirst);
      };
      if (can("consult.record")) {
        const mine = unrec.items.filter(isMineAppt);
        mine.slice(0, 3).forEach((b) => att.push({
          tone: "warn", text: `No products recorded for ${b.patientName || "a patient"} (${niceKey(b.dateKey)}, ${b.services.join(", ")})`,
          href: b.patientId ? `#/patient/${encodeURIComponent(b.patientId)}` : "#/calendar", act: "Open",
        }));
        if (mine.length > 3) att.push({ tone: "warn", text: `…and ${mine.length - 3} more of your bookings with no products recorded`,
          href: canReport ? "#/reports/notrecorded" : "#/calendar", act: "View" });
      }
      if (canReport) att.push({ tone: "info", text: `${unrec.items.length} booking${unrec.items.length === 1 ? "" : "s"} in the last week with no products recorded`,
        href: "#/reports/notrecorded", act: "Review" });
    }
    // My consultation notes still in Draft (oldest first, so the longest-waiting opens first)
    const drafts = notes.filter((n) => !n.reviewed);
    if (drafts.length) {
      const oldest = drafts[drafts.length - 1];
      att.push({ tone: "warn", notesId: oldest.id,
        text: `${drafts.length} consultation note${drafts.length === 1 ? "" : "s"} to review${
          drafts.length > 1 ? ` (oldest: ${oldest.patientName || "patient"}${oldest.date ? `, ${shortDay(oldest.date)}` : ""})` : ` (${oldest.patientName || "patient"})`}`,
        act: "Review" });
    }
    // Recall: patients I said I'd call back
    if (callBacks.length) {
      const late = callBacks.filter((c) => String(c.callBackDue) < todayKey).length;
      const names = callBacks.slice(0, 3).map((c) => c.patientName || "a patient").join(", ");
      att.push({
        tone: late ? "bad" : "warn",
        text: `${callBacks.length} recall call-back${callBacks.length === 1 ? "" : "s"} due${
          late ? ` (${late} from an earlier day)` : " today"}: ${names}${callBacks.length > 3 ? ` and ${callBacks.length - 3} more` : ""}`,
        href: "#/recall", act: "Call",
      });
    }
    // Refunds: which tasks are refund steps (finished on the refund page), and the steps waiting on me
    const refundByTask = new Map();
    refunds.forEach((r) => (r.steps || []).forEach((s) => { if (s.taskId) refundByTask.set(s.taskId, r.id); }));
    const myRefSteps = refunds.flatMap((r) => (r.steps || [])
      .filter((s) => !s.done && s.whoId && myIds.includes(String(s.whoId)) && !refWaiting(r.steps || [], s))
      .map((s) => ({ r, s })))
      .sort((a, b) => String(a.s.dueDate || "9999").localeCompare(String(b.s.dueDate || "9999")));
    const lateRef = myRefSteps.filter(({ s }) => s.dueDate && s.dueDate < todayKey);
    if (lateRef.length === 1) {
      const { r, s } = lateRef[0];
      att.push({ tone: "bad", text: `Refund step overdue: ${s.title} for ${r.patientName || "a patient"}`,
        href: `#/refunds/r/${encodeURIComponent(r.id)}`, act: "Open" });
    } else if (lateRef.length) {
      att.push({ tone: "bad", text: `${lateRef.length} refund steps overdue`, href: "#/refunds/mine", act: "Open" });
    }
    // My drafts nobody has finished for 2 days or more (oldest first)
    if (oldDrafts.length) {
      const d0 = oldDrafts[0];
      const days = Math.floor((now - d0.updatedAt.getTime()) / DAY);
      att.push(oldDrafts.length === 1
        ? { tone: "warn", text: `Draft record waiting ${days} days: ${d0.templateName} for ${d0.patientName || "a patient"}`,
            href: draftHref(d0.patientId, d0), act: "Continue" }
        : { tone: "warn", txDrafts: true, act: "View",
            text: `${oldDrafts.length} draft records waiting ${DRAFT_REMIND_DAYS} days or more (oldest: ${d0.patientName || "a patient"}, ${days} days)` });
    }
    const myOverdue = tasks.filter((t) => isMine(t) && t.dueDate && t.dueDate < todayKey).length;
    if (myOverdue) att.push({ tone: "bad", ttab: "mine",
      text: `${myOverdue} of your task${myOverdue === 1 ? " is" : "s are"} overdue`, act: "View" });
    // A scheduled email of mine that didn't go
    const schedFailed = (sched || []).filter((s) => s.status === "failed" && isMineSched(s));
    if (schedFailed.length) att.push({ tone: "bad", ttab: "scheduled",
      text: schedFailed.length === 1
        ? `Scheduled email not sent: ${schedFailed[0].taskName || "Email"}${schedFailed[0].patientName ? ` (${schedFailed[0].patientName})` : ""}`
        : `${schedFailed.length} scheduled emails weren't sent`, act: "View" });
    // Start of Day: injectors holding a kit who haven't done today's count (e.g. pressed "Remind me later")
    const sodPending = canKit && !sodOff && !(myDay && (myDay.start || myDay.end))
      && myKits.some((k) => { const p = byId.get(k.productId); return p && p.active && isKitProduct(p); });
    if (sodPending) att.unshift({ tone: "warn", sod: true, text: "Start of Day: your kit count isn't done yet", act: "Count my kit" });
    // My kit: lots due today that nobody has counted yet (not repeated while the Start of Day count is waiting)
    if (canKit && !sodPending) {
      const mineDue = myKits.filter((k) => countDue(byId.get(k.productId)) && !doneKeys.has(`kit|${k.id}`));
      if (mineDue.length) att.push({
        tone: "info", text: `Your kit hasn't been counted today (${[...new Set(mineDue.map((k) => k.productName))].join(", ")})`,
        href: "#/tasks/count/kit", act: "Check kit",
      });
    }
    loans.filter((l) => l.fromUid === me && l.status === "unconfirmed").forEach((l) => att.push({
      tone: "warn", text: `${l.toName} took ${fmt(l.units)} ${l.doseUnit} of ${l.productName} from your opened vial`,
      href: "#/inventory/kits", act: "Confirm",
    }));
    if (canJt) rels.filter((r) => r.status === "pending").forEach((r) => att.push({
      tone: "info", text: `${r.requestedBy} asked for ${plural(r.qty, r.unit)} of ${r.productName} from JT storage`,
      href: "#/inventory/kits", act: "Review",
    }));
    rels.filter((r) => r.requestedByUid === me && r.status === "approved" && r.handledAt && now - r.handledAt < 3 * DAY).forEach((r) => att.push({
      tone: "ok", text: `${plural(r.qty, r.unit)} of ${r.productName} is on the Shelf for you`,
      gotoKit: true, act: "Take it",
    }));
    usage.filter((u) => u.short && u.resolved !== true && now - u.at < 14 * DAY).forEach((u) => att.push({
      tone: "bad", text: `Saved short for ${u.patientName}: ${u.lines.filter((l) => l.short > 0).map((l) => `${l.name} by ${fmt(l.short)} ${l.unit}`).join(", ")}`,
      href: `#/form-record/${encodeURIComponent(u.submissionId)}`, act: "Open",
    }));
    myKits.forEach((k) => {
      const s = expiryState(k.expiry);
      if (s) att.push({
        tone: s === "expired" ? "bad" : "warn",
        text: `${k.productName} in your kit ${s === "expired" ? "has expired" : "expires soon"} (${niceKey(k.expiry)})`,
        href: "#/inventory/kits", act: "Kit",
      });
    });
    myReqs.filter((r) => r.status === "declined" && r.handledAt && now - r.handledAt < 14 * DAY).forEach((r) => att.push({
      tone: "warn", text: `Your request ${reqNumber(r)} was declined${r.response ? `: ${r.response}` : ""}`,
      href: "#/inventory/requests", act: "View",
    }));
    // End of Day: an Admin's note on my day
    reviewNotes.forEach((rv) => att.push({ tone: "info", reviewId: rv.id,
      text: `${rv.reviewedBy || "An Admin"} on your day (${niceKey(rv.dayKey)}): “${rv.note}”`, act: "Got it" }));
    // Admins: End of Day reports from the last working day not reviewed yet
    if (dayReview && dayReview.count) att.push({ tone: dayReview.help ? "warn" : "info", dayView: "last",
      text: `${dayReview.label}: ${dayReview.count} End of Day report${dayReview.count === 1 ? "" : "s"} to review${
        dayReview.help ? ` (${dayReview.help} need${dayReview.help === 1 ? "s" : ""} a look)` : ""}`, act: "Review" });

    // Most urgent first (Start of Day stays on top); otherwise in the order they were added
    const RANK = { bad: 0, warn: 1, info: 2, ok: 3 };
    att.sort((a, b) => (a.sod ? -1 : RANK[a.tone] ?? 2) - (b.sod ? -1 : RANK[b.tone] ?? 2));
    const toneIcon = { bad: ICON.alert, warn: ICON.alert, info: ICON.info, ok: ICON.ok };
    const attAct = (a) => (a.reviewId
      ? `<button type="button" class="lh-btn" data-review-seen="${esc(a.reviewId)}">${esc(a.act)}</button>`
      : a.dayView
        ? `<button type="button" class="lh-btn is-primary" data-days-view="${esc(a.dayView)}">${esc(a.act)}</button>`
      : a.sod
        ? `<button type="button" class="lh-btn is-primary" data-sod="1">${esc(a.act)}</button>`
      : a.notesId
        ? `<button type="button" class="lh-btn" data-notes="${esc(a.notesId)}">${esc(a.act)}</button>`
      : a.gotoKit
        ? `<button type="button" class="lh-btn is-primary" data-goto-card="kit">${esc(a.act)}</button>`
      : a.txDrafts
        ? `<button type="button" class="lh-btn" data-tr-goto="1">${esc(a.act)}</button>`
      : a.ttab
        ? `<button type="button" class="lh-btn" data-ttab="${esc(a.ttab)}" data-goto="tasks">${esc(a.act)}</button>`
        : `<a class="lh-btn" href="${a.href}">${esc(a.act)}</a>`);
    const attentionHtml = !att.length
      ? quiet("Needs you now", "Nothing needs you right now ✓")
      : card("Needs you now", `<ul class="md-att">${att.map((a) => `<li class="is-${a.tone}">
          <span class="md-att-ic">${svg(toneIcon[a.tone] || ICON.info)}</span>
          <span class="md-att-t">${esc(a.text)}</span>${attAct(a)}</li>`).join("")}</ul>`,
        "md-att-card", `<span class="md-count">${att.length}</span>`);

    /* ---------- My kit: what's in it, and restocking (kit-restock.js fills it in) ---------- */
    const kitProducts = products.filter((p) => p.active && isKitProduct(p));
    const kitHtml = !canKit || !kitProducts.length ? "" : card("My kit", '<div data-role="kit-restock"></div>',
      "md-kit-card", can("menu.inventory") ? '<a class="md-link" href="#/inventory/kits">Open Kits</a>' : "");

    /* ---------- My records (grouped by form) ---------- */
    const todayN = records.filter((s) => s.createdAt >= today).length;
    const weekN = records.filter((s) => now - s.createdAt < 7 * DAY).length;
    const recGroups = new Map();
    records.slice(0, 40).forEach((s) => {
      const k = s.templateName || "Form";
      if (!recGroups.has(k)) recGroups.set(k, []);
      recGroups.get(k).push(s);
    });
    const whoList = (list) => {
      const u = [...new Set(list.map((s) => s.patientName).filter(Boolean))];
      return u.slice(0, 2).join(", ") + (u.length > 2 ? ` +${u.length - 2}` : "");
    };
    const recRow = ([name, list]) => (list.length === 1
      ? `<li><a class="md-rrow" href="#/form-record/${encodeURIComponent(list[0].id)}">
          <span><strong>${esc(name)}</strong><small>${esc(list[0].patientName || "")}</small></span>
          <small>${esc(shortDay(list[0].createdAt))}</small></a></li>`
      : `<li><details class="md-rgrp"><summary class="md-rrow">
          <span><strong>${esc(name)} <em>×${list.length}</em></strong><small>${esc(whoList(list))}</small></span>
          <small>${esc(shortDay(list[0].createdAt))}</small></summary>
          <ul>${list.map((s) => `<li><a href="#/form-record/${encodeURIComponent(s.id)}"><span>${esc(s.patientName || "Patient")}</span>
            <small>${esc(shortDay(s.createdAt))}</small></a></li>`).join("")}</ul></details></li>`);
    const recordsHtml = card("My records", `
      <div class="md-stats"><div><strong>${todayN}</strong><span>Today</span></div><div><strong>${weekN}</strong><span>Last 7 days</span></div></div>
      ${records.length ? `<ul class="md-rlist">${[...recGroups].slice(0, 6).map(recRow).join("")}</ul>`
        : '<p class="tb-none">No forms saved in the last month.</p>'}`);
        
    /* ---------- What I used ---------- */
    const agg = new Map();
    usage.forEach((u) => u.lines.forEach((l) => {
      const key = l.productId || l.name;
      const dosedLine = l.kind !== "kit" && !!l.doseUnit;
      const a = agg.get(key) || { name: l.name, unit: l.kind === "kit" ? l.unit : dosedLine ? l.doseUnit : l.unit, plain: l.kind !== "kit" && !dosedLine, week: 0, month: 0, waste: 0 };
      const v = dosedLine ? Number(l.doseTotal) || 0 : Number(l.total) || 0;
      a.month += v;
      if (now - u.at < 7 * DAY) a.week += v;
      a.waste += Number(l.waste) || 0;
      agg.set(key, a);
    }));
    const amt = (a, n) => (a.plain ? plural(+fmt(n), a.unit) : `${fmt(n)} ${a.unit}`);
    const usedRows = [...agg.values()].sort((a, b) => a.name.localeCompare(b.name));
    const usedHtml = !usedRows.length ? quiet("What I used", "Nothing recorded in the last 30 days") : card("What I used", `<table class="inv-table md-used">
      <thead><tr><th>Product</th><th>Last 7 days</th><th>Last 30 days</th><th>Discarded</th></tr></thead><tbody>${usedRows.map((a) => `
        <tr><td>${esc(a.name)}</td><td>${a.week ? esc(amt(a, a.week)) : "—"}</td><td>${esc(amt(a, a.month))}</td>
          <td>${a.waste ? esc(`${fmt(a.waste)} ${a.unit}`) : "—"}</td></tr>`).join("")}</tbody></table>`);

    /* ---------- My requests ---------- */
    const myRels = rels.filter((r) => r.requestedByUid === me).slice(0, 4);
    const reqItems = [
      ...myReqs.slice(0, 6).map((r) => ({ at: r.createdAt, label: `${reqNumber(r)} · ${r.items.map((it) => it.name).join(", ")}`,
        status: r.status, statusText: REQ_STATUS[r.status], href: "#/inventory/requests" })),
      ...myRels.map((r) => ({ at: r.createdAt, label: `JT storage · ${plural(r.qty, r.unit)} of ${r.productName}`,
        status: r.status, statusText: REL_STATUS[r.status], href: "#/inventory/kits" })),
    ].sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0)).slice(0, 8);
    const reqHtml = !reqItems.length
      ? quiet("My requests", canReq ? "None yet · request an order" : "None yet", canReq ? "#/tasks/order" : "")
      : card("My requests", `<ul class="md-list">${reqItems.map((r) => `<li><a href="${r.href}">
        <span>${esc(r.label)}</span><span class="rq-status is-${esc(r.status)}">${esc(r.statusText)}</span><small>${esc(shortDay(r.at))}</small></a></li>`).join("")}</ul>`,
      "", canReq ? '<a class="md-link" href="#/tasks/order">+ Request order</a>' : "");

    /* ---------- Stock I use ---------- */
    const usedIds = [...new Set(usage.flatMap((u) => u.lines.map((l) => l.productId)).filter(Boolean))];
    const stockRows = usedIds.map((id) => byId.get(id)).filter((p) => p && p.active).map((p) => {
      const ex = lotsOf(p.id).map((l) => expiryState(l.expiry));
      const flag = lowAt(p, "shelf") ? ["warn", "Low on Shelf"] : ex.includes("expired") ? ["bad", "Expired stock"] : ex.includes("soon") ? ["warn", "Expires soon"] : null;
      return `<tr><td>${esc(p.name)}</td><td>${esc(plural(p.stock.shelf, p.stockUnit))}</td><td>${esc(plural(p.stock.jt, p.stockUnit))}</td>
        <td>${flag ? `<span class="inv-flag is-${flag[0]}">${esc(flag[1])}</span>` : ""}</td></tr>`;
    });
    const stockHtml = !stockRows.length ? quiet("Stock I use", "Shows once you record products in a treatment") : card("Stock I use", `<table class="inv-table">
      <thead><tr><th>Product</th><th>Shelf</th><th>JT storage</th><th></th></tr></thead><tbody>${stockRows.join("")}</tbody></table>`,
      "", '<a class="md-link" href="#/inventory/stock">Open Inventory</a>');

    /* ---------- Clinic overview ---------- */
    let overviewHtml = "";
    if (canOrder || canJt) {
      const active = products.filter((p) => p.active);
      const low = active.filter((p) => lowAt(p, "shelf") || lowAt(p, "jt")).length;
      const expSoon = active.filter((p) => lotsOf(p.id).some((l) => expiryState(l.expiry) === "soon")).length;
      const expired = active.filter((p) => lotsOf(p.id).some((l) => expiryState(l.expiry) === "expired")).length;
      const tiles = [
        [low, "Low stock", "#/inventory/stock", "warn"],
        [expSoon, "Expiring within 60 days", "#/inventory/stock", "warn"],
        [expired, "With expired stock", "#/inventory/stock", "bad"],
        ...(canOrder ? [
          [allReqs.filter((r) => r.status === "open").length, "Open requests", "#/inventory/requests", "info"],
          [pos.filter((p) => ["sent", "part"].includes(p.status)).length, "Deliveries waiting", "#/inventory/orders", "info"],
        ] : []),
        [loans.filter((l) => l.status === "unconfirmed").length, "Borrows to confirm", "#/inventory/kits", "info"],
        [loans.filter((l) => l.status === "disputed").length, "Disputed borrows", "#/inventory/kits", "bad"],
        [shorts.length, "Saved short (30 days)", canReport ? "#/reports/short" : "#/inventory/kits", "bad"],
      ];
      overviewHtml = card("Clinic overview", `<div class="md-tiles">${tiles.map(([n, label, href, tone]) => `
        <a class="md-tile${n ? ` is-${tone}` : ""}" href="${href}"><strong>${n}</strong><span>${esc(label)}</span></a>`).join("")}</div>`, "md-wide");
    }

    /* ---------- My appointments & notes ---------- */
    const low = (s) => String(s || "").trim().toLowerCase();
    const nm = (s) => low(s).replace(/\s+/g, " ");
    // Same patient: by ID when the appointment has one, otherwise (or as well) by exact name
    const samePatient = (a, ids, name) => {
      const aid = low(a.patientId);
      return (aid && ids.map(low).includes(aid)) || (!!nm(a.patientName) && nm(a.patientName) === nm(name));
    };
    const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
    const todayNotes = notes.filter((n) => n.date && dayKey(n.date) === todayKey);

    const apptRow = (a) => {
      const forms = formsT.filter((f) => samePatient(a, [f.patientId, f.pttId], f.name));
      const note = todayNotes.find((n) => samePatient(a, [n.patientId, n.patientDocId], n.patientName));
      const past = Number.isFinite(Number(a.sortMinutes)) && Number(a.sortMinutes) + 15 < nowMin;
      const chips = [
        forms.length
          ? `<span class="md-chip is-ok">✓ ${forms.length} form${forms.length === 1 ? "" : "s"}</span>`
          : '<span class="md-chip">No forms yet</span>',
        note
          ? (note.reviewed
            ? '<span class="md-chip is-ok">✓ Notes reviewed</span>'
            : `<button type="button" class="md-chip is-warn" data-notes="${esc(note.id)}">Notes to review</button>`)
          : past ? '<span class="md-chip">No notes recorded</span>' : "",
      ].join("");
      const href = a.patientId ? `#/patient/${encodeURIComponent(a.patientId)}` : "#/calendar";
      return `<li class="md-appt">
        <a href="${href}"><strong>${esc(a.time || "")}</strong><span>${esc(a.patientName || "")}</span>
          <small>${esc((a.services || []).join(", "))}</small></a>
        <div class="md-chips">${chips}</div></li>`;
    };

    const draftList = notes.filter((n) => !n.reviewed);
    const notesBlock = draftList.length ? `
      <div class="md-sub">
        <h4>Notes to review <em>${draftList.length}</em></h4>
        <ul class="md-list md-notes">${draftList.slice(0, 6).map((n) => `<li>
          <button type="button" data-notes="${esc(n.id)}"><strong>${esc(n.patientName || "Patient")}</strong>
            <span>${esc(n.date ? shortDay(n.date) : n.dateText)}</span><small>Review →</small></button></li>`).join("")}</ul>
        ${draftList.length > 6 ? `<small class="muted">and ${draftList.length - 6} more</small>` : ""}
      </div>` : "";

    const apptHtml = card("My appointments & notes", `
      ${appts.length ? `<ul class="md-list md-appts">${appts.map(apptRow).join("")}</ul>` : '<p class="tb-none">No appointments for you today.</p>'}
      ${notesBlock || (notes.length ? '<p class="md-clear md-sub">✓ All your consultation notes are reviewed.</p>' : "")}`,
      "", '<a class="md-link" href="#/calendar">Open Calendar</a>');

    /* ---------- Tasks: mine, ones I assigned, everyone ---------- */
    const in7 = dayKey(new Date(Date.now() + 7 * DAY));
    const sortDue = (a, b) => String(a.dueDate || "9999").localeCompare(String(b.dueDate || "9999"));
    taskState = { tasks, myCreated, myDone: myDone || [], doneErr: myDone === null, sched };
    const taskLists = () => {
      const ts = taskState.tasks;
      return {
        mineList: ts.filter(isMine).sort(sortDue),
        createdList: ts.filter((t) => t.createdByUid === me && !isMine(t)).sort(sortDue),
        dueNowList: ts.filter((t) => t.dueDate && t.dueDate <= todayKey).sort(sortDue),
        doneRecent: taskState.myCreated.filter((t) => t.status === "Completed" && now - toMs(t.completedAt) < 7 * DAY)
          .sort((a, b) => toMs(b.completedAt) - toMs(a.completedAt)),
      };
    };
    taskMap = new Map([...(myDone || []), ...tasks, ...myCreated].map((t) => [t.id, t]));
    const { mineList } = taskLists();   // for the tiles at the top

    const initials = (n) => String(n || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";
    const hue = (s) => [...String(s || "")].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
    const avatarHtml = (n) => `<span class="tk-av" style="--h:${hue(n)}">${esc(initials(n))}</span>`;
    // One task, Asana-style: tick on the left, click anywhere else to open it
    const taskRow = (t, who, done = false) => {
      const overdue = !done && !!t.dueDate && t.dueDate < todayKey;
      const comments = Array.isArray(t.notes) ? t.notes.length : 0;
      const last = comments ? t.notes[comments - 1] : null;
      const doneAt = toMs(t.completedAt);
      const doneWhen = !doneAt ? "" : dayKey(new Date(doneAt)) === todayKey
        ? new Date(doneAt).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : shortDay(new Date(doneAt));
      const dueText = done
        ? `Done by ${doneByMe(t) ? "you" : t.completedBy || "someone"}${doneWhen ? ` · ${doneWhen}` : ""}`
        : `${overdue ? "Overdue · " : t.dueDate === todayKey ? "Today · " : ""}${niceKey(t.dueDate) || "No due date"}`;
      const personHtml = who === "to"
        ? `<span class="md-twho" title="Who it's for">${t.assignedToName ? `${avatarHtml(t.assignedToName)}${esc(t.assignedToName)}` : "For anyone"}</span>`
        : t.createdBy ? `<span class="md-twho">From ${esc(t.createdBy)}</span>` : "";
      const patientHtml = !t.patientName ? ""
        : t.patientId ? `<a href="#/patient/${encodeURIComponent(t.patientId)}">${esc(t.patientName)}</a>` : `<span>${esc(t.patientName)}</span>`;
      const refId = refundByTask.get(t.id);
      const refHref = refId ? `#/refunds/r/${encodeURIComponent(refId)}` : "";
      return `<li class="md-trow${overdue ? " is-overdue" : ""}${done ? " is-done" : ""}">
        ${done ? '<span class="md-tcheck" aria-hidden="true">✓</span>'
          : refId ? `<a class="md-tcheck" href="${refHref}" title="Finish this step on the refund" aria-label="Open the refund">›</a>`
          : `<button type="button" class="md-tcheck" data-task-done="${esc(t.id)}" title="Mark as done" aria-label="Mark as done">✓</button>`}
        <div class="md-tbody" ${refId ? `data-refund="${esc(refHref)}"` : `data-task-open="${esc(t.id)}"`} role="button" tabindex="0" aria-label="Open task: ${esc(t.taskText || "Task")}">
          <span class="md-ttitle">${esc(t.taskText || "Untitled reminder")}</span>
          <span class="md-tmeta">${done ? "" : statusPillHtml(t)}${patientHtml}
            <span class="md-tdue${overdue ? " is-late" : ""}">${esc(dueText)}</span>${personHtml}
            ${comments ? `<span class="md-tcount" title="${comments} comment${comments === 1 ? "" : "s"}">${svg(ICON.chat)}${comments}</span>` : ""}</span>
          ${last ? `<span class="md-tnote">“${esc(last.text)}” · ${esc(last.by || "")}</span>` : ""}
        </div>
        <div class="md-task-acts">
          ${t.runId ? `<button type="button" class="lh-btn is-quiet" data-task-email="${esc(t.runId)}" title="Open the email it came from">Email</button>` : ""}
          ${done ? `<button type="button" class="lh-btn is-quiet" data-task-reopen="${esc(t.id)}">Reopen</button>` : ""}
        </div></li>`;
    };
    const group = (title, list, who, done = false) => (list.length ? `
      <p class="md-grp">${esc(title)} <em>${list.length}</em></p>
      <ul class="md-tlist">${list.slice(0, 10).map((t) => taskRow(t, who, done)).join("")}</ul>
      ${list.length > 10 ? `<small class="muted">and ${list.length - 10} more</small>` : ""}` : "");

    // Done: what I've finished (or was for me), as a table with filters, search and sorting
    const yKey = (() => { const d = new Date(today); d.setDate(d.getDate() - 1); return dayKey(d); })();
    const doneDay = (t) => dayKey(new Date(doneMs(t)));
    const madeMs = (t) => toMs(t.createdAt);
    const thisYear = new Date().getFullYear();
    const dShort = (ms) => { const d = new Date(ms); return d.toLocaleDateString("en-AU", { day: "numeric", month: "short",
      ...(d.getFullYear() !== thisYear ? { year: "numeric" } : {}) }); };
    const tShort = (ms) => new Date(ms).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
    const doneWhenText = (ms) => {
      if (!ms) return "—";
      const k = dayKey(new Date(ms));
      return `${k === todayKey ? "Today" : k === yKey ? "Yesterday" : dShort(ms)}, ${tShort(ms)}`;
    };
    const tookText = (t) => {
      const a = madeMs(t), b = doneMs(t);
      if (!a || !b || b < a) return "—";
      const h = (b - a) / 36e5;
      if (h < 1) return "Under 1 h";
      if (h < 24) return `${Math.round(h)} h`;
      const d = Math.round(h / 24);
      return `${d} day${d === 1 ? "" : "s"}`;
    };

    const doneSummaryHtml = () => {
      const list = taskState.myDone;
      const days = [...Array(7)].map((_, i) => { const d = new Date(today); d.setDate(d.getDate() - (6 - i)); return d; });
      const counts = days.map((d) => { const k = dayKey(d); return list.filter((t) => doneDay(t) === k).length; });
      const max = Math.max(1, ...counts);
      const week = counts.reduce((a, b) => a + b, 0);
      const month = list.filter((t) => now - doneMs(t) < 30 * DAY).length;
      return `<div class="md-dsum">
        <div class="md-dstats">
          <div><strong>${counts[6]}</strong><span>Today</span></div>
          <div><strong>${week}</strong><span>Last 7 days</span></div>
          <div><strong>${month}</strong><span>Last 30 days</span></div>
        </div>
        <div class="md-dbars" role="img" aria-label="${esc(`Tasks done each day: ${days.map((d, i) => `${shortDay(d)} ${counts[i]}`).join(", ")}`)}">
          ${days.map((d, i) => `<span class="md-dbar${i === 6 ? " is-today" : ""}" title="${esc(shortDay(d))}: ${counts[i]} done">
            <b>${counts[i] || ""}</b><i style="height:${counts[i] ? Math.max(6, Math.round((counts[i] / max) * 40)) : 3}px"></i>
            <small>${esc(d.toLocaleDateString("en-AU", { weekday: "narrow" }))}</small></span>`).join("")}
        </div></div>`;
    };

    const doneFiltersHtml = () => {
      const froms = [...new Set(taskState.myDone.map((t) => t.createdBy).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      return `<div class="md-dt-bar">
        <div class="md-dt-seg" role="group" aria-label="When">${[["today", "Today"], ["7", "7 days"], ["30", "30 days"], ["90", "90 days"]]
          .map(([v, l]) => `<button type="button" data-done-period="${v}" aria-pressed="${donePeriod === v}">${l}</button>`).join("")}</div>
        <select class="fb-select" data-done-from aria-label="Assigned by"><option value="">From anyone</option>${froms.map((n) =>
          `<option value="${esc(n)}"${n === doneFrom ? " selected" : ""}>From ${esc(n)}</option>`).join("")}</select>
        <select class="fb-select" data-done-who aria-label="Done by">
          <option value="">Done by anyone</option>
          <option value="me"${doneWho === "me" ? " selected" : ""}>Done by me</option>
          <option value="other"${doneWho === "other" ? " selected" : ""}>Done by someone else</option></select>
        <input type="search" class="fe-input md-dt-q" data-done-q value="${esc(doneQ)}"
          placeholder="Search a task, patient or who assigned it" aria-label="Search your finished tasks" />
      </div>`;
    };

    const doneFiltered = () => {
      const q = doneQ.trim().toLowerCase();
      const cut = now - Number(donePeriod) * DAY;
      const list = taskState.myDone.filter((t) => {
        if (donePeriod === "today" ? doneDay(t) !== todayKey : doneMs(t) < cut) return false;
        if (doneFrom && (t.createdBy || "") !== doneFrom) return false;
        if (doneWho === "me" && !doneByMe(t)) return false;
        if (doneWho === "other" && doneByMe(t)) return false;
        return !q || [t.taskText, t.patientName, t.createdBy, t.taskName, t.completedBy].join(" ").toLowerCase().includes(q);
      });
      const key = {
        done: doneMs, made: madeMs,
        took: (t) => (madeMs(t) && doneMs(t) ? doneMs(t) - madeMs(t) : Infinity),
        task: (t) => String(t.taskText || "").toLowerCase(),
        patient: (t) => String(t.patientName || "~").toLowerCase(),
        from: (t) => String(t.createdBy || "~").toLowerCase(),
      }[doneSort.k] || doneMs;
      return list.sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * doneSort.dir; });
    };

    const doneRowHtml = (t) => {
      const notesL = Array.isArray(t.notes) ? t.notes : [];
      const last = notesL.length ? notesL[notesL.length - 1] : null;
      const pt = !t.patientName ? '<span class="muted">—</span>' : t.patientId
        ? `<a href="#/patient/${encodeURIComponent(t.patientId)}">${esc(t.patientName)}</a>` : esc(t.patientName);
      return `<tr>
        <td class="md-dt-task"><button type="button" class="md-dt-open" data-task-open="${esc(t.id)}" title="${esc(t.taskText || "Task")}">
            <span class="md-dt-title">${esc(t.taskText || "Untitled reminder")}</span></button>
          ${last ? `<small class="md-dt-note" title="${esc(last.text)}">“${esc(last.text)}”${last.by ? ` · ${esc(last.by)}` : ""}</small>` : ""}</td>
        <td data-l="Patient">${pt}</td>
        <td data-l="From">${esc(t.createdBy || "—")}</td>
        <td data-l="Created">${madeMs(t) ? esc(dShort(madeMs(t))) : "—"}</td>
        <td data-l="Completed" class="md-dt-done">${esc(doneWhenText(doneMs(t)))}</td>
        <td data-l="Took">${esc(tookText(t))}</td>
        <td data-l="Done by">${doneByMe(t) ? "<b>You</b>" : esc(t.completedBy || "—")}</td>
        <td class="md-dt-act"><button type="button" class="lh-btn is-quiet" data-task-reopen="${esc(t.id)}">Reopen</button></td>
      </tr>`;
    };

    const DONE_COLS = [["task", "Task"], ["patient", "Patient"], ["from", "From"], ["made", "Created"], ["done", "Completed"], ["took", "Took"]];
    const doneListHtml = () => {
      if (taskState.doneErr) return '<p class="tb-none tb-bad">Couldn\'t load your finished tasks. Press Refresh to try again.</p>';
      if (!taskState.myDone.length) return '<p class="tb-none">Nothing finished in the last 90 days yet. Tasks you mark as done show here.</p>';
      const list = doneFiltered();
      const count = `<p class="md-dt-count">${list.length} task${list.length === 1 ? "" : "s"}</p>`;
      if (!list.length) return count + '<p class="tb-none">Nothing matches. Try a longer time, or clear the search.</p>';
      const rows = list.slice(0, doneShown);
      const th = (k, l) => {
        const on = doneSort.k === k;
        return `<th${on ? ` aria-sort="${doneSort.dir > 0 ? "ascending" : "descending"}"` : ""}><button type="button" data-done-sort="${k}">
          ${l}<span aria-hidden="true">${on ? (doneSort.dir > 0 ? "▲" : "▼") : "↕"}</span></button></th>`;
      };
      return count + `<div class="md-dt-wrap"><table class="md-dt">
          <thead><tr>${DONE_COLS.map(([k, l]) => th(k, l)).join("")}<th>Done by</th><th><span class="sr-only">Reopen</span></th></tr></thead>
          <tbody>${rows.map(doneRowHtml).join("")}</tbody></table></div>`
        + (list.length > rows.length
          ? `<button type="button" class="lh-btn is-quiet md-tmore" data-done-more>Show ${Math.min(DONE_STEP, list.length - rows.length)} more</button>` : "");
    };
    drawDoneList = () => {
      const el = body.querySelector('[data-role="done-list"]');
      if (el) el.innerHTML = doneListHtml();
    };

    // Scheduled: emails waiting to go out
    const tmrKey = (() => { const d = new Date(today); d.setDate(d.getDate() + 1); return dayKey(d); })();
    const sendDay = (ms) => {
      ms = Number(ms) || 0;
      if (!ms) return "—";
      const d = new Date(ms);
      const k = dayKey(d);
      const day = k === todayKey ? "Today" : k === tmrKey ? "Tomorrow"
        : d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
      return `${day}, ${tShort(ms)}`;
    };
    const inText = (ms) => {
      const m = Math.round(((Number(ms) || 0) - Date.now()) / 60000);
      if (m <= 0) return "Any moment now";
      if (m < 60) return `in ${m} min`;
      const h = Math.round(m / 60);
      if (h < 24) return `in ${h} h`;
      const d = Math.round(h / 24);
      return `in ${d} day${d === 1 ? "" : "s"}`;
    };
    const schedTo = (s) => {
      if (s.category === "patient") {
        const n = s.patientName || s.to || "The patient";
        return s.patientId ? `<a href="#/patient/${encodeURIComponent(s.patientId)}">${esc(n)}</a>` : esc(n);
      }
      const n = (s.staffIds || []).length;
      return `${n} staff member${n === 1 ? "" : "s"}`;
    };
    const schedRowHtml = (s) => {
      const failed = s.status === "failed";
      const sending = s.status === "sending";
      const id = esc(s.id);
      return `<tr class="${failed ? "is-failed" : ""}">
        <td data-l="Sends" class="md-st-when"><strong>${esc(sendDay(s.sendAtMs))}</strong>
          <small>${esc(failed ? "Not sent" : sending ? "Sending now…" : inText(s.sendAtMs))}</small></td>
        <td class="md-dt-task"><button type="button" class="md-dt-open" data-sched-act="preview" data-sched-id="${id}" title="Read the email">
            <span class="md-dt-title">${esc(s.taskName || s.subject || "Email")}</span></button>
          ${s.subject && s.subject !== s.taskName ? `<small class="md-dt-note">${esc(s.subject)}</small>` : ""}
          ${failed && s.lastError ? `<small class="md-st-err">${esc(s.lastError)}</small>` : ""}</td>
        <td data-l="To">${schedTo(s)}</td>
        <td data-l="By">${isMineSched(s) ? "<b>You</b>" : esc(s.createdBy || "—")}</td>
        <td class="md-dt-act">${sending ? "" : `<div class="md-st-acts">
          <button type="button" class="lh-btn is-quiet" data-sched-act="when" data-sched-id="${id}">Change time</button>
          <button type="button" class="lh-btn is-quiet" data-sched-act="now" data-sched-id="${id}">Send now</button>
          <button type="button" class="lh-btn is-quiet md-st-no" data-sched-act="cancel" data-sched-id="${id}">Don't send</button></div>`}</td>
      </tr>`;
    };
    const schedTabHtml = () => {
      const all = taskState.sched || [];
      const mine = all.filter(isMineSched);
      const list = schedScope === "all" ? all : mine;
      const bar = `<div class="md-dt-bar">
        <div class="md-dt-seg" role="group" aria-label="Whose emails">
          <button type="button" data-sched-scope="mine" aria-pressed="${schedScope === "mine"}">Scheduled by me (${mine.length})</button>
          <button type="button" data-sched-scope="all" aria-pressed="${schedScope === "all"}">Everyone (${all.length})</button></div>
        <a class="md-link" href="#/tasks/history/scheduled">Open Task history</a></div>`;
      if (!list.length) {
        return bar + `<p class="tb-none">${schedScope === "all" ? "No emails are waiting to be sent."
          : "You have no emails waiting to be sent. In Task Manager, choose <strong>Schedule</strong> instead of Send email."}</p>`;
      }
      return bar + `<div class="md-dt-wrap"><table class="md-dt md-st">
        <thead><tr><th>Sends</th><th>Task</th><th>To</th><th>By</th><th><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${list.map(schedRowHtml).join("")}</tbody></table></div>`;
    };
    const schedStrip = () => {
      const mine = (taskState.sched || []).filter(isMineSched);
      if (!mine.length) return "";
      const failedN = mine.filter((s) => s.status === "failed").length;
      const next = mine.find((s) => s.status === "scheduled") || mine[0];
      return `<button type="button" class="md-donestrip md-schedstrip${failedN ? " is-bad" : ""}" data-ttab="scheduled">
        <span class="md-donestrip-ic" aria-hidden="true">${svg(ICON.clock)}</span>
        <span><strong>${failedN ? `${failedN} scheduled email${failedN === 1 ? "" : "s"} not sent`
          : `${mine.length} email${mine.length === 1 ? "" : "s"} scheduled`}</strong>
          <small>Next: ${esc(sendDay(next.sendAtMs))} · ${esc(next.taskName || next.subject || "Email")}</small></span>
        <em>See them →</em></button>`;
    };

    const tasksInner = () => {
      const { mineList, createdList, dueNowList, doneRecent } = taskLists();
      const doneWeek = taskState.myDone.filter((t) => now - doneMs(t) < 7 * DAY).length;
      const hasSched = taskState.sched !== null && taskState.sched !== undefined;
      const schedMineN = hasSched ? taskState.sched.filter(isMineSched).length : 0;
      let tab = readTaskTab();
      if (tab === "scheduled" && !hasSched) tab = "mine";
      const tabs = `<div class="md-ttabs">${[["mine", `Mine (${mineList.length})`],
        ...(hasSched ? [["scheduled", `Scheduled${schedMineN ? ` (${schedMineN})` : ""}`]] : []),
        ["done", `Done${doneWeek ? ` (${doneWeek})` : ""}`],
        ["created", `I assigned (${createdList.length})`], ["all", "Everyone"]]
        .map(([k, l]) => `<button type="button" class="md-ttab${tab === k ? " is-on" : ""}" data-ttab="${k}">${esc(l)}</button>`).join("")}</div>`;
      if (tab === "scheduled") return tabs + schedTabHtml();
      if (tab === "done") {
        return tabs + (taskState.myDone.length ? doneSummaryHtml() + doneFiltersHtml() : "")
          + `<div class="md-done-list" data-role="done-list">${doneListHtml()}</div>`;
      }
      if (tab === "created") {
        return tabs + (createdList.length || doneRecent.length
          ? group("Waiting on others", createdList, "to") + group("Done in the last 7 days", doneRecent, "to", true)
          : '<p class="tb-none">No tasks you\'ve assigned to others.</p>');
      }
      if (tab === "all") {
        return tabs + (dueNowList.length ? group("Due today or overdue", dueNowList, "to") : '<p class="tb-none">No open tasks due today.</p>');
      }
      const od = mineList.filter((t) => t.dueDate && t.dueDate < todayKey);
      const td = mineList.filter((t) => t.dueDate === todayKey);
      const soon = mineList.filter((t) => !t.dueDate || (t.dueDate > todayKey && t.dueDate <= in7));
      const later = mineList.filter((t) => t.dueDate && t.dueDate > in7);
      // What's done today: one line, not the whole list
      const doneToday = taskState.myDone.filter((t) => doneDay(t) === todayKey);
      const strip = doneToday.length
        ? `<button type="button" class="md-donestrip" data-ttab="done" data-done-period="today">
            <span class="md-donestrip-ic" aria-hidden="true">✓</span>
            <span><strong>${doneToday.length} done today</strong><small>Last: ${esc(doneToday[0].taskText || "Task")}</small></span>
            <em>See them →</em></button>`
        : taskState.myDone.length ? `<button type="button" class="md-tlink" data-ttab="done">See everything you've done${
          doneWeek ? ` (${doneWeek} this week)` : ""} →</button>` : "";
      return tabs + (mineList.length
        ? group("Overdue", od, "from") + group("Today", td, "from") + group("Next 7 days", soon, "from")
          + group("Later", later, "from")
          + (!od.length && !td.length && !soon.length && !later.length ? '<p class="tb-none">Nothing due this week. 👍</p>' : "")
        : '<p class="tb-none">Nothing assigned to you. 👍</p>') + schedStrip() + strip;
    };
    drawTasks = () => {
      const el = body.querySelector('[data-role="tasks-card"]');
      if (el) el.innerHTML = tasksInner();
    };    
    const tasksHtml = card("Tasks", `<div data-role="tasks-card">${tasksInner()}</div>`, "md-tasks-card");

    /* ---------- My refunds: steps waiting on me ---------- */
    const refundsHtml = !myRefSteps.length ? quiet("My refunds", "No refund steps for you", "#/refunds")
      : card("My refunds", `<ul class="md-list">${myRefSteps.slice(0, 8).map(({ r, s }) => {
          const late = s.dueDate && s.dueDate < todayKey;
          const when = late ? "Overdue" : s.dueDate === todayKey ? "Due today" : s.dueDate ? `Due ${niceKey(s.dueDate)}` : "";
          return `<li><a href="#/refunds/r/${encodeURIComponent(r.id)}">
            <span><strong>${esc(r.patientName || "Patient")}</strong> · ${esc(s.title || "Refund step")}</span>
            <span class="rq-status ${late ? "is-declined" : "is-open"}">${esc(when)}</span>
            <small>$${Number(r.total || 0).toFixed(2)}</small></a></li>`;
        }).join("")}</ul>${myRefSteps.length > 8 ? `<small class="muted">and ${myRefSteps.length - 8} more</small>` : ""}`,
        "", '<a class="md-link" href="#/refunds/mine">Open Refunds</a>');

    /* ---------- My notes (filled in by my-notes.js) and Start & end of day (Admins, by staff-days.js) ---------- */
    const notesHtml = '<section class="md-card md-notes-card" data-role="notes"></section>';
    const daysHtml = '<section class="md-card md-wide" data-role="days"></section>';

    /* ---------- Today at a glance ---------- */
    const kpis = [];
    if (show("appts")) {
      const next = appts.find((a) => Number(a.sortMinutes) >= nowMin);
      kpis.push({ label: "Appointments today", icon: ICON.cal, value: appts.length, attr: 'data-goto-card="appts"',
        sub: appts.length ? (next && next.time ? `Next at ${next.time}` : "All done for today") : "None booked" });
    }
    if (show("tasks")) {
      const od = mineList.filter((t) => t.dueDate && t.dueDate < todayKey).length;
      const due = mineList.filter((t) => t.dueDate && t.dueDate <= todayKey).length;
      const doneTodayN = taskState.myDone.filter((t) => dayKey(new Date(doneMs(t))) === todayKey).length;
      kpis.push({ label: "My tasks due", icon: ICON.ok, value: due, tone: od ? "bad" : due ? "warn" : "ok",
        sub: od ? `${od} overdue` : due ? "Due today" : doneTodayN ? `All clear · ${doneTodayN} done today ✓` : "All clear",
        attr: 'data-ttab="mine" data-goto="tasks"' });
    }
    if (countLeft !== null) {
      kpis.push({ label: "Opening count", icon: ICON.count, value: countLeft || "Done", unit: countLeft ? "left" : "",
        tone: countLeft ? (countLate ? "bad" : "warn") : "ok", href: "#/tasks/count",
        sub: countLeft ? (countLate ? `Overdue · due ${countDueText}` : `Due by ${countDueText}`) : "Everything counted" });
    }
    if (canKit && kitProducts.length) {
      const kitIds = new Set(kitProducts.map((p) => p.id));
      const units = myKits.filter((k) => kitIds.has(k.productId)).reduce((a, k) => a + kitUnits(k), 0);
      kpis.push({ label: "My kit", icon: ICON.kit, value: fmt(units),
        unit: kitProducts.length === 1 ? kitProducts[0].doseUnit : "units",
        tone: sodPending || !units ? "warn" : "",
        sub: sodPending ? "Count not done yet" : !units ? "Your kit is empty" : kitProducts.map((p) => p.name).join(", "),
        attr: sodPending ? 'data-sod="1"' : 'data-goto-card="kit"', href: "" });
    }
    if (drafts.length && kpis.length < 5) {
      kpis.push({ label: "Notes to review", icon: ICON.note, value: drafts.length, tone: "warn",
        sub: `Oldest: ${drafts[drafts.length - 1].patientName || "patient"}`, attr: `data-notes="${esc(drafts[drafts.length - 1].id)}"` });
    }
    const kpiHtml = kpis.length ? `<div class="md-kpis">${kpis.map((p) => {
      const inner = `<span class="md-kpi-l">${svg(p.icon)}${esc(p.label)}</span>
        <span class="md-kpi-v">${esc(String(p.value))}${p.unit ? `<small>${esc(p.unit)}</small>` : ""}</span>
        <span class="md-kpi-s">${esc(p.sub)}</span>`;
      const cls = `md-kpi${p.tone ? ` is-${p.tone}` : ""}`;
      return p.href ? `<a class="${cls}" href="${p.href}">${inner}</a>` : `<button type="button" class="${cls}" ${p.attr || ""}>${inner}</button>`;
    }).join("")}</div>` : "";

    /* ---------- Quick actions (only what this person can do) ---------- */
    const qa = [
      canCount && `<a class="md-qa" href="#/tasks/count">${svg(ICON.count)}Start the count</a>`,
      canKit && `<a class="md-qa" href="#/tasks/count/kit">${svg(ICON.kit)}Check my kit</a>`,
      can("menu.scanner") && `<a class="md-qa" href="#/scanner">${svg(ICON.scan)}Scan</a>`,
      canReq && `<a class="md-qa" href="#/tasks/order">${svg(ICON.box)}Request stock</a>`,
      show("notes") && `<button type="button" class="md-qa" data-act="new-note">${svg(ICON.note)}New note</button>`,
      can("menu.calendar") && `<a class="md-qa" href="#/calendar">${svg(ICON.cal)}Calendar</a>`,
    ].filter(Boolean);
    const qaTop = qa.length ? `<div class="md-qas md-qas-top">${qa.join("")}</div>` : "";
    const qaCard = qa.length ? `<section class="md-card md-qa-card"><div class="md-card-head"><h3>Quick actions</h3></div>
      <div class="md-qagrid">${qa.join("")}</div></section>` : "";

    /* ---------- The cards: work on the left, tools on the right, each in this person's order ---------- */
    const SIDE = SIDE_CARDS;
    const CARDS = [["attention", attentionHtml], ["visits", '<section class="md-card" data-role="visits"></section>'],
      ["txrecords", '<section class="md-card" data-role="txrecords"></section>'],
      ["appts", apptHtml], ["tasks", tasksHtml], ["refunds", refundsHtml], ["followups", '<section class="md-card" data-role="followups"></section>'],
      ["notes", notesHtml], ["days", daysHtml],
      ["kit", kitHtml], ["records", recordsHtml], ["usage", usedHtml], ["requests", reqHtml], ["stock", stockHtml], ["overview", overviewHtml]];
    const shown = byOrder(CARDS, readOrder(me)).filter(([k, h]) => h && show(k));
    const mainCards = shown.filter(([k]) => !sideOf(me, k));
    const sideCards = shown.filter(([k]) => sideOf(me, k));
    const hasSide = !!(qaCard || sideCards.length);
    body.innerHTML = `${kpiHtml}${qaTop}${shown.length || qaCard
      ? `<div class="md-layout${hasSide ? "" : " is-single"}">
          <div class="md-col md-main">${mainCards.map(([, h]) => h).join("")}</div>
          <div class="md-col md-side">${qaCard}${sideCards.map(([, h]) => h).join("")}</div>
        </div>`
      : '<div class="tm-empty">Nothing to show yet. Use <strong>Customise</strong> to choose your cards, or ask an Admin to turn some on for you.</div>'}`;
    const grid = body.querySelector(".md-layout");
    if (grid) {
      placeVisits();
      placeTxRecords();
      placeFollowUps();
      const tag = (col, list) => {
        if (!col) return;
        [...col.querySelectorAll(":scope > .md-card:not(.md-qa-card)")].forEach((el, i) => { if (list[i]) el.dataset.card = list[i][0]; });
      };
      tag(grid.querySelector(".md-main"), mainCards);
      tag(grid.querySelector(".md-side"), sideCards);
      const notesEl = grid.querySelector('[data-role="notes"]');
      if (notesEl) {
        notesEl.innerHTML = `<div class="md-ph-head"><h3>My notes</h3></div>${LOADING}`;
        mountMyNotes(notesEl);
      }
      const kitEl = grid.querySelector('[data-role="kit-restock"]');
      if (kitEl) mountKitRestock(kitEl, { staff, bare: true, onChange: () => load() });
      addFolds(grid, me);
    }
    // Start & end of day fills itself in a moment later: give it its ⌄ button once its header appears
    const daysEl = body.querySelector('[data-role="days"]');
    if (daysEl && isAdmin() && !daysEl.innerHTML.trim()) daysEl.innerHTML = `<div class="md-ph-head"><h3>Start &amp; end of day</h3></div>${LOADING}`;
    renderDayCard(daysEl, { staff }); // Admins only; does nothing if the card is hidden
    if (grid && daysEl) {
      if (daysEl.querySelector(".md-card-head")) {
        addFolds(grid, me);
      } else {
        const mo = new MutationObserver(() => {
          if (!daysEl.isConnected) { mo.disconnect(); return; }
          if (daysEl.querySelector(".md-card-head")) { mo.disconnect(); addFolds(grid, me); }
        });
        mo.observe(daysEl, { childList: true, subtree: true });
      }
    }
    // The line under the greeting
    const sumEl = root.querySelector('[data-role="summary"]');
    if (sumEl) {
      const bits = [];
      if (show("appts")) bits.push(appts.length ? `${appts.length} appointment${appts.length === 1 ? "" : "s"} today` : "no appointments today");
      if (show("tasks")) {
        const due = mineList.filter((t) => t.dueDate && t.dueDate <= todayKey).length;
        if (due) bits.push(`${due} task${due === 1 ? "" : "s"} due`);
        const dn = taskState.myDone.filter((t) => dayKey(new Date(doneMs(t))) === todayKey).length;
        if (dn) bits.push(`${dn} done today`);
      }
      bits.push(att.length ? `${att.length} thing${att.length === 1 ? " needs" : "s need"} you` : "nothing needs you right now");
      const line = bits.join(" · ");
      sumEl.textContent = line.charAt(0).toUpperCase() + line.slice(1);
    }
    loadedAt = Date.now();
    tickUpdated();
  }

  /* ---------- Collapsing a card (remembered per person) ---------- */
  function addFolds(grid, me) {
    const folded = readSet(foldKey(me));
    grid.querySelectorAll(".md-col > [data-card]").forEach((el) => {
      const head = el.querySelector(".md-card-head");
      if (!head || head.querySelector(".md-fold")) return;
      const k = el.dataset.card;
      const isFolded = folded.has(k);
      el.classList.toggle("is-collapsed", isFolded);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "md-fold";
      b.dataset.fold = k;
      b.setAttribute("aria-expanded", String(!isFolded));
      b.setAttribute("aria-label", isFolded ? "Show this card" : "Collapse this card");
      b.title = isFolded ? "Show" : "Collapse";
      b.innerHTML = svg(ICON.chev);
      head.appendChild(b);
    });
    arrange.decorate(grid);
  }

  function setFolded(k, fold) {
    const me = myUid();
    const folded = readSet(foldKey(me));
    if (fold) folded.add(k); else folded.delete(k);
    writeSet(foldKey(me), folded);
    const el = body.querySelector(`[data-card="${CSS.escape(k)}"]`);
    if (!el) return null;
    el.classList.toggle("is-collapsed", fold);
    const b = el.querySelector("[data-fold]");
    if (b) {
      b.setAttribute("aria-expanded", String(!fold));
      b.setAttribute("aria-label", fold ? "Show this card" : "Collapse this card");
      b.title = fold ? "Show" : "Collapse";
    }
    return el;
  }
  // Opens a card (if it was collapsed) and scrolls to it
  function goToCard(k) {
    const el = setFolded(k, false);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    return el;
  }

  /* ---------- Tasks: done, notes, passing on, reopening, the email ---------- */
  const taskCall = (op, id, extra = {}) => callApi({ action: "staffTask", op, id, ...extra });
  const taskLabel = (t) => `<strong>${esc(t.taskText || "Task")}</strong>${t.patientName ? ` · ${esc(t.patientName)}` : ""}`;

  function doneDialog(t) {
    const tellsSomeone = t.createdByUid && t.createdByUid !== myUid();
    taskDialog({
      title: "Mark as done?", intro: taskLabel(t),
      inner: `<label class="lh-field"><span class="lh-label">Note <small>(optional)</small></span>
        <textarea name="note" rows="3" maxlength="500" placeholder="e.g. Called her and booked her in for Tuesday"></textarea></label>
        ${tellsSomeone ? `<small class="muted">${esc(t.createdBy || "The person who assigned it")} gets an email to say it's done.</small>` : ""}`,
      submit: "✓ Done",
      onSubmit: async (form) => {
        const note = form.elements.note.value.trim();
        const before = taskMap.get(t.id) || t;
        // Done straight away; put back if the save fails
        patchTask({ ...before, status: "Completed", completedAt: new Date().toISOString(),
          completedBy: (staff && staff.name) || "" });
        showToast("Task marked as done");
        taskCall("done", t.id, { note })
          .then(() => load())
          .catch((err) => {
            console.error("Done failed:", err);
            patchTask(before);
            showToast(taskErr(err));
          });
      },
    });
  }

    // The task window (status, who it's for, due date, comments). The dashboard reloads once it closes, if anything changed.
  function openTask(id) {
    let changed = false;
    const dlg = openTaskPanel(id, {
      staff: { uid: myUid(), name: staff && staff.name, role: isAdmin() ? "Admin" : "" },
      onChange: (nt) => { changed = true; patchTask(nt); },
    });
    dlg.addEventListener("close", () => { if (changed && root.isConnected) load(); });
  }

  // One task changed: update the Tasks card straight away (the rest of the dashboard reloads quietly afterwards)
  function patchTask(nt) {
    if (!nt || !nt.id) return;
    const put = (list) => {
      const i = list.findIndex((x) => x.id === nt.id);
      if (i === -1) list.push(nt); else list[i] = { ...list[i], ...nt };
    };
    if (isTaskOpen(nt)) put(taskState.tasks);
    else taskState.tasks = taskState.tasks.filter((x) => x.id !== nt.id);
    if (nt.createdByUid === myUid()) put(taskState.myCreated);
    // Done: in as soon as it's ticked (for me, or by me); out again if it's reopened
    taskState.myDone = taskState.myDone.filter((x) => x.id !== nt.id);
    if (!isTaskOpen(nt) && (isMineTask(nt) || doneByMe(nt))) taskState.myDone.unshift(nt);
    taskMap.set(nt.id, nt);
    drawTasks();
  }

  function emailDialog(runId) {
    const dlg = taskDialog({
      title: "The task email", cancel: "Close", wide: true,
      inner: '<div data-role="mail"><p class="tb-none">Loading…</p></div>',
    });
    getDoc(doc(db, "task_runs", runId)).then((snap) => {
      const box = dlg.querySelector('[data-role="mail"]');
      if (!box) return;
      if (!snap.exists()) { box.innerHTML = '<p class="tb-none">This email isn\'t in Task history any more.</p>'; return; }
      const r = snap.data() || {};
      const sent = r.sentAt ? new Date(r.sentAt).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
      box.innerHTML = `<div class="th-meta">
          <div><span>Subject</span><strong>${esc(r.subject || "")}</strong></div>
          <div><span>Sent</span>${esc([sent, r.sentBy && `by ${r.sentBy}`].filter(Boolean).join(" "))}</div>
          <div><span>To</span>${esc((r.recipients || []).map((x) => x.name || x.email).join(", "))}</div>
        </div><iframe class="md-tmail-frame" sandbox="" title="The email"></iframe>`;
      box.querySelector("iframe").srcdoc = String(r.html || "");
    }).catch((err) => {
      console.warn("Task email not read:", err);
      const box = dlg.querySelector('[data-role="mail"]');
      if (box) box.innerHTML = '<p class="tb-none tb-bad">Couldn\'t open the email.</p>';
    });
  }

  /* ---------- Scheduled emails: read, change time, send now, don't send (the same as Task history) ---------- */
  const SCHED_BUSY = { reschedule: "Saving…", sendNow: "Sending…", cancel: "Cancelling…" };
  async function schedAction(btn) {
    const s = (taskState.sched || []).find((x) => x.id === btn.dataset.schedId);
    if (!s) return;
    const a = btn.dataset.schedAct;
    let th;
    try { th = await import("./task-history.js"); } catch (err) { console.error(err); showToast("Couldn't open that. Try again."); return; }
    if (a === "preview") { th.openEmail(s, true); return; }
    let payload = null;
    let done = "";
    if (a === "when") {
      const { pickSendTime, fmtSendTime } = await import("./task-later.js");
      const pick = await pickSendTime({ title: "Change when it's sent", confirmLabel: "Save", current: s.sendAtMs });
      if (!pick) return;
      payload = { op: "reschedule", id: s.id, sendAt: new Date(pick.ms).toISOString() };
      done = `Now sending ${fmtSendTime(pick.ms)}`;
    } else if (a === "now") {
      const ok = await confirmDialog({
        title: "Send it now?",
        message: `“${s.taskName || "This email"}” goes ${s.category === "patient" ? `to ${s.patientName || s.to} ` : ""}straight away, with the appointments as they are now.`,
        confirmLabel: "Send now", tone: "info",
      });
      if (!ok) return;
      payload = { op: "sendNow", id: s.id };
      done = "Sent";
    } else if (a === "cancel") {
      const ok = await confirmDialog({
        title: "Don't send this email?",
        message: "It's cancelled and won't be sent. Run the task again to schedule a new one.",
        confirmLabel: "Don't send it", cancelLabel: "Keep it", tone: "danger",
      });
      if (!ok) return;
      payload = { op: "cancel", id: s.id };
      done = "Cancelled. It won't be sent.";
    } else return;

    const row = btn.closest("tr");
    const btns = row ? [...row.querySelectorAll("button")] : [btn];
    const label = btn.textContent;
    btns.forEach((b) => { b.disabled = true; });
    btn.textContent = SCHED_BUSY[payload.op] || "Saving…";
    try {
      await callApi({ action: "scheduleTaskEmail", ...payload });
      if (payload.op === "reschedule") {
        const ms = Date.parse(payload.sendAt);
        taskState.sched = taskState.sched
          .map((x) => (x.id === s.id ? { ...x, sendAtMs: ms, status: "scheduled", lastError: "" } : x))
          .sort((x, y) => (Number(x.sendAtMs) || 0) - (Number(y.sendAtMs) || 0));
      } else {
        taskState.sched = taskState.sched.filter((x) => x.id !== s.id);
      }
      drawTasks();
      showToast(done);
      load().catch(() => {});
    } catch (err) {
      console.error("Scheduled email change failed:", err);
      showToast(th.schedError(err));
      if (btn.isConnected) { btns.forEach((b) => { b.disabled = false; }); btn.textContent = label; }
    }
  }

  root.addEventListener("click", (e) => {
    const sa = e.target.closest("[data-sched-act]");
    if (sa) { schedAction(sa); return; }
    const sc = e.target.closest("[data-sched-scope]");
    if (sc) { schedScope = sc.dataset.schedScope; drawTasks(); return; }
    // Patient names open the patient's page in a new tab, so My dashboard stays open
    const pl = e.target.closest('a[href^="#/patient/"]');
    if (pl && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      window.open(location.pathname + location.search + pl.getAttribute("href"), "_blank", "noopener");
      return;
    }
    const fb = e.target.closest("[data-fold]");
    if (fb) {
      const el = fb.closest("[data-card]");
      setFolded(fb.dataset.fold, !el.classList.contains("is-collapsed"));
      return;
    }
    const dv = e.target.closest("[data-days-view]");
    if (dv) { setDayView(dv.dataset.daysView); if (!goToCard("days")) location.hash = "#/home/days"; return; }
    const rs = e.target.closest("[data-review-seen]");
    if (rs) {
      rs.disabled = true;
      markReviewSeen(rs.dataset.reviewSeen)
        .then(() => { showToast("Thanks 👍"); load(); })
        .catch((err) => { console.error(err); showToast("Couldn't save. Try again."); rs.disabled = false; });
      return;
    }
    if (e.target.closest("[data-tr-goto]")) { goToCard("txrecords"); if (txCtl) txCtl.show("drafts", "mine"); return; }
    const gc = e.target.closest("[data-goto-card]");
    if (gc) { goToCard(gc.dataset.gotoCard); return; }
    if (e.target.closest('[data-act="new-note"]')) {
      const el = goToCard("notes");
      const btn = el && el.querySelector('[data-act="new"]');
      if (btn) setTimeout(() => btn.click(), 300);
      return;
    }
    const sb = e.target.closest("[data-sod]");
    if (sb) {
      sb.disabled = true;
      openStartOfDayKit(staff).finally(() => { sb.disabled = false; });
      return;
    }
    const nb = e.target.closest("[data-notes]");
    if (nb) { showSoapPanel(nb.dataset.notes, { mode: "open" }); return; }
    if (e.target.closest("[data-done-more]")) { doneShown += DONE_STEP; drawDoneList(); return; }
    const ds = e.target.closest("[data-done-sort]");
    if (ds) {
      const k = ds.dataset.doneSort;
      doneSort = doneSort.k === k ? { k, dir: -doneSort.dir } : { k, dir: k === "done" || k === "made" ? -1 : 1 };
      drawDoneList();
      return;
    }
    const dp = e.target.closest("[data-done-period]");
    if (dp) {
      donePeriod = dp.dataset.donePeriod;
      doneShown = DONE_STEP;
      if (dp.dataset.ttab) { saveTaskTab(dp.dataset.ttab); drawTasks(); return; }   // the green "done today" line on Mine
      root.querySelectorAll(".md-dt-seg [data-done-period]").forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.donePeriod === donePeriod)));
      drawDoneList();
      return;
    }
    const tt = e.target.closest("[data-ttab]");
    if (tt) {
      saveTaskTab(tt.dataset.ttab);
      drawTasks();
      if (tt.dataset.goto) goToCard("tasks");
      return;
    }
    const td = e.target.closest("[data-task-done]");
    if (td) { const t = taskMap.get(td.dataset.taskDone); if (t) doneDialog(t); return; }
    const rf = e.target.closest("[data-refund]");
    if (rf && !e.target.closest("a")) { location.hash = rf.dataset.refund; return; }
    const to = e.target.closest("[data-task-open]");
    if (to && !e.target.closest("a")) { openTask(to.dataset.taskOpen); return; }
    const te = e.target.closest("[data-task-email]");
    if (te) { emailDialog(te.dataset.taskEmail); return; }
    const tr = e.target.closest("[data-task-reopen]");
    if (tr) {
      tr.disabled = true;
      taskCall("reopen", tr.dataset.taskReopen)
        .then(() => { showToast("Reopened. It's back on their list."); load(); })
        .catch((err) => { console.error(err); showToast(taskErr(err)); tr.disabled = false; });
      return;
    }
    if (e.target.closest('[data-act="refresh"]')) {
      showShell();
      if (visitsCtl) visitsCtl.reload();
      if (txCtl) txCtl.reload();
      load();
      return;
    }
    if (e.target.closest('[data-act="customise"]')) openCustomise();
  });

  root.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-task-open]")) {
      e.preventDefault();
      openTask(e.target.dataset.taskOpen);
    }
  });
  // Done tab: searching and the filters redraw only the table, so the search box keeps its place
  root.addEventListener("input", (e) => {
    if (!e.target.matches("[data-done-q]")) return;
    doneQ = e.target.value;
    doneShown = DONE_STEP;
    drawDoneList();
  });
  root.addEventListener("change", (e) => {
    if (e.target.matches("[data-done-from]")) doneFrom = e.target.value;
    else if (e.target.matches("[data-done-who]")) doneWho = e.target.value;
    else return;
    doneShown = DONE_STEP;
    drawDoneList();
  });

  /* ---------- Customise: which cards, and in what order ---------- */
  function openCustomise() {
    const me = myUid();
    const hidden = readSet(hideKey(me));
    let list = byOrder(DASH_CARDS.filter(([k]) => allowedCard(k)), readOrder(me))
      .map(([k, label]) => ({ k, label, on: !hidden.has(k) }));
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog md-cz-dlg";
    dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>Customise my dashboard</h3>
        <p>Tick the cards you want, and use ▲ ▼ to put them in your order. Cards not listed here are turned off for you by an Admin.</p></div>
      <ol class="md-cz" data-role="list"></ol>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="reset">Reset to default</button>
        <span style="flex:1"></span>
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Save</button>
      </div></form>`;
    document.body.appendChild(dlg);
    const ol = dlg.querySelector('[data-role="list"]');
    const draw = (focusSel = "") => {
      ol.innerHTML = list.map((r, i) => `<li class="md-cz-row">
        <label class="fe-check"><input type="checkbox" data-k="${r.k}"${r.on ? " checked" : ""} /> ${esc(r.label)}</label>
        <span class="md-cz-mv">
          <button type="button" class="sc-ar-mv" data-mv="up" data-i="${i}" aria-label="Move ${esc(r.label)} up"${i === 0 ? " disabled" : ""}>▲</button>
          <button type="button" class="sc-ar-mv" data-mv="down" data-i="${i}" aria-label="Move ${esc(r.label)} down"${i === list.length - 1 ? " disabled" : ""}>▼</button>
        </span></li>`).join("");
      if (focusSel) { const f = ol.querySelector(focusSel); if (f && !f.disabled) f.focus(); }
    };
    draw();
    ol.addEventListener("change", (e) => {
      const r = list.find((x) => x.k === e.target.dataset.k);
      if (r) r.on = e.target.checked;
    });
    ol.addEventListener("click", (e) => {
      const b = e.target.closest("[data-mv]");
      if (!b) return;
      const i = Number(b.dataset.i);
      const j = b.dataset.mv === "up" ? i - 1 : i + 1;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      draw(`[data-mv="${b.dataset.mv}"][data-i="${j}"]`);
    });
    let resetAll = false;
    dlg.querySelector('[data-act="reset"]').addEventListener("click", () => {
      list = DASH_CARDS.filter(([k]) => allowedCard(k)).map(([k, label]) => ({ k, label, on: true }));
      resetAll = true;
      draw();
    });
    dlg.addEventListener("close", () => dlg.remove());
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (resetAll) saveDashPrefs(me, { cols: {}, colors: {} });
      writeSet(hideKey(me), new Set(list.filter((r) => !r.on).map((r) => r.k)));
      writeOrder(me, list.map((r) => r.k));
      dlg.close();
      showShell();
      load();
    });
    dlg.showModal();
  }

  // Start of Day saved (or found already done): reload so the reminder goes away
  const onKitDay = () => {
    if (!root.isConnected) { window.removeEventListener("kitday:changed", onKitDay); return; }
    load();
  };
  window.addEventListener("kitday:changed", onKitDay);
  load().catch((err) => {
    console.error("Dashboard failed:", err);
    if (root.isConnected) body.innerHTML = '<div class="tm-empty is-error">Couldn\'t load your dashboard. Check your connection and try again.</div>';
  });
  // A day reviewed in the Start & end of day window: Needs you now follows
  const onReview = () => {
    if (!root.isConnected) { window.removeEventListener("eodreview:changed", onReview); return; }
    load();
  };
  window.addEventListener("eodreview:changed", onReview);
}
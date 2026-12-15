import { db, auth } from "./firebase-config.js";
import { doc, getDoc, updateDoc, collection, query, where, getDocs, addDoc, onSnapshot }
from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { SECTIONS, parseSoap, assembleSoap, transcriptHtml, cleanPlaceholders, transcriptToText, transcriptSpeakers } from "./soap.js";
import {
  readSidecar, buildSidecar, planFromSidecar, planToSidecarPlan, planToText, priorCategories,
  planCardHtml, planFieldHtml, getPlanValue, setPlanValue, refFrom, catKey, planFromText,
  schedulesOf, setSchedule, treatmentLines, areaRepeats, applyStartMonth, rowAreas, CATEGORIES, addTreatment,
} from "./plan-editor.js";
import { freqHtml, mountFreq, countOf } from "./plan-frequency.js";
import { fetchTranscriptRecords, parseRecordDate } from "./transcripts.js";
import {
  emailItemsFrom, emailCardHtml, openEmailComposer, openEmailInTab, emailItemsToText, emailItemsToSidecar, emailTimelineFrom,
} from "./email-composer.js";

import { callApi } from "./appointments.js";
import { confirmDialog } from "./dialog.js";
import { openFixTranscript } from "./fix-transcript.js";
import { escapeHtml, showToast, toDateKey } from "./utils.js";
import { openPlanReview } from "./master-plan-review.js";
import { setStateTab } from "./tab-icon.js";
import { fetchPreconsult } from "./appointments.js";
import { visitsFrom, lastVisitOf, afterMatch, fromAnchor, dayLabel, dateKeyOf, addMonths, thisMonth } from "./plan-track.js";
import { getPlanSettings } from "./plan-api.js";
import { monthLabel } from "./master-plan-api.js";
import { serviceKey } from "./inventory-api.js";
import { photosForPatient, canSeePhotos, photoThumb } from "./patient-photos-api.js";
import { openPhoto, resultText, baTags, baClass, shownBa } from "./patient-photos.js";

const svg = (p) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICONS = {
  steth: svg('<path d="M4.8 2.3A.3.3 0 1 0 5 2H4a2 2 0 0 0-2 2v5a6 6 0 0 0 6 6 6 6 0 0 0 6-6V4a2 2 0 0 0-2-2h-1a.2.2 0 1 0 .3.3"/><path d="M8 15v1a6 6 0 0 0 6 6 6 6 0 0 0 6-6v-4"/><circle cx="20" cy="10" r="2"/>'),
  users: svg('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
  brain: svg('<path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 4.44-2.04Z"/><path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-4.44-2.04Z"/>'),
  pill: svg('<path d="M10.5 20.5 3.5 13.5a5 5 0 0 1 7-7l7 7a5 5 0 0 1-7 7z"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/>'),
  heart: svg('<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>'),
  clipboard: svg('<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>'),
  alert: svg('<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
  mail: svg('<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>'),
  calendar: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>'),
  note: svg('<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>'),
  lines: svg('<line x1="21" y1="6" x2="3" y2="6"/><line x1="15" y1="12" x2="3" y2="12"/><line x1="17" y1="18" x2="3" y2="18"/>'),
  chev: svg('<polyline points="9 18 15 12 9 6"/>'),
  max: svg('<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>'),
  restore: svg('<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/>'),
  popout: svg('<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>'),
  dock: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="15" y1="3" x2="15" y2="21"/>'),
  minimise: svg('<polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/>'),
  close: svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
  trash: svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
  scissors: svg('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/>'),
  regen: svg('<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>'),
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"];
const STORE_KEY = "soapPanel"; // { id, mode }, per browser tab

let staff = null;
let panel = null;
let tab = null;
let content = null; // the panel's re-rendered area (resize handles live outside it)
let mode = "min";
let current = null; // { id, data, parsed, original, extras, dirty }
let host = null;    // the Consultation tab: the notes sit inside the page there (mode "page")

/* ===================== Public API ===================== */

export function initSoapPanel(currentStaff) {
  staff = currentStaff;
  ensureDom();
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || "null");
    if (saved && saved.id) showSoapPanel(saved.id, { mode: "min" });
  } catch { /* ignore */ }
}

export function hasUnsavedNotes() {
  return !!(current && current.dirty);
}

// On logout: close without asking
export function closeSoapPanel() {
  stopRegenWatch();
  current = null;
  mode = "min";   // not "page" any more, so leaving the page can't reopen it
  if (panel) {
    panel.hidden = true;
    content.innerHTML = "";
    panel.classList.remove("is-max", "is-page");
    if (panel.parentNode !== document.body) document.body.appendChild(panel);   // out of the page it was in
  }
  if (tab) tab.hidden = true;
  try { sessionStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
}

// Summaries open full page in their own tab (#/notes/<id>). One tab per set of notes: opening it again goes to that tab.
const OPEN_IN_TAB = true;
function openInTab(recordId) {
  if (!OPEN_IN_TAB || !recordId) return false;
  const url = `${location.href.split("#")[0]}#/notes/${encodeURIComponent(recordId)}`;
  let w = null;
  try { w = window.open(url, `dm-notes-${String(recordId).replace(/[^A-Za-z0-9_-]/g, "")}`); } catch { w = null; }
  if (!w) return false;            // pop-ups blocked: the panel instead
  try { w.focus(); } catch { /* the browser decides */ }
  return true;
}

export async function showSoapPanel(recordId, { mode: wanted = "open", host: into = null } = {}) {
  if (!recordId) return;
  ensureDom();
  if (into) host = into;
  // Opened from a badge, a recording or My dashboard: its own tab, full page
  if (!into && (wanted === "open" || wanted === "max") && openInTab(recordId)) return;
  if (current && current.id !== recordId && current.dirty && !(await confirmDialog({
    title: "Discard unsaved changes?",
    message: "You have unsaved changes to the notes that are open. Opening other notes will discard them.",
    confirmLabel: "Discard changes",
    tone: "warning",
  }))) return;

  if (!current || current.id !== recordId) {
    setMode(wanted);
    await load(recordId);
  } else {
    setMode(wanted);
  }
}

/* ===================== Layout ===================== */

function ensureDom() {
  if (panel) return;
  panel = document.createElement("aside");
  panel.className = "sp";
  panel.hidden = true;
  panel.setAttribute("aria-label", "Consultation notes");
  content = document.createElement("div");
  content.className = "sp-content";
  panel.appendChild(content);
  panel.insertAdjacentHTML("beforeend", ["l", "r", "t", "b", "tl", "tr", "bl", "br"]
    .map((d) => `<div class="sp-rz sp-rz-${d}" data-rz="${d}" aria-hidden="true"></div>`).join(""));
  document.body.appendChild(panel);

  tab = document.createElement("button");
  tab.type = "button";
  tab.className = "sp-tab";
  tab.hidden = true;
  document.body.appendChild(tab);

  tab.addEventListener("click", () => {
    // Unsaved edits here stay in this panel; otherwise the notes open full page in their own tab
    if (current && current.id && !current.dirty && openInTab(current.id)) { closeSoapPanel(); return; }
    setMode("open");
  });
  panel.addEventListener("click", onClick);
  // Move + resize
  panel.addEventListener("pointerdown", onPointerDown);
  panel.addEventListener("pointermove", onPointerMove);
  panel.addEventListener("pointerup", onPointerUp);
  panel.addEventListener("pointercancel", onPointerUp);
  panel.addEventListener("dblclick", (e) => {
    if (e.target.closest(".sp-head") && !e.target.closest("button, a, input, select, textarea")) toggleDock();
  });
  window.addEventListener("resize", () => applyLayout());

    // Treatment Plan card: finish an inline edit, category drop-down, keyboard
  panel.addEventListener("focusout", (e) => {
    if (e.target.matches && e.target.matches("textarea.pe-input")) commitPlanEdit(e.target);
    // Finished editing a section: back to the tidy view
    if (e.target.matches && e.target.matches("textarea[data-key], textarea[data-extra]")) closeEdit(e.target);
  });
  // Enable "Draft Email" only when at least one treatment is ticked
  // Treatment Info to Email: Draft is on when a treatment (with Treatment information ticked) or the timeline is ticked
  panel.addEventListener("change", (e) => {
    if (!e.target.matches("[data-em-check], [data-em-part]")) return;
    const tx = panel.querySelector('[data-em-part="tx"]');
    const tl = panel.querySelector('[data-em-part="tl"]');
    const txOn = !tx || tx.checked;
    const list = panel.querySelector("[data-email-card] .em-list");
    if (list) list.classList.toggle("is-off", !txOn);
    const btn = panel.querySelector(".em-draft");
    if (btn) btn.disabled = !((txOn && panel.querySelector("[data-em-check]:checked")) || (tl && tl.checked));
  });

  panel.addEventListener("change", (e) => {
    if (!e.target.matches("select.pe-cat") || !current || !current.plan) return;
    const c = current.plan.concerns[Number(e.target.dataset.ci)];
    if (c) { c.concern_category = e.target.value; markDirty(); rerenderPlan(); }
  });
  panel.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches(".sp-read")) {
      e.preventDefault();
      openEdit(e.target);
      return;
    }
    if (e.key === "Escape" && e.target.matches && e.target.matches("textarea[data-key], textarea[data-extra]")) {
      e.target.blur();   // keeps the changes, shows the tidy view
      return;
    }
    if (e.target.matches && e.target.matches("textarea.pe-input") && e.key === "Escape") {
      e.target.value = getPlanValue(current.plan, refFrom(e.target)); // cancel
      e.target.blur();
      return;
    }
    if ((e.key === "Enter" || e.key === " ") && e.target.matches && e.target.matches(".sp-grid > .sp-card > header")) {
      e.preventDefault();
      toggleCard(e.target.parentElement);
      return;
    }
    const field = e.target.closest && e.target.closest(".pe-field");
    if (field && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); startPlanEdit(field); }
  });

  panel.addEventListener("input", (e) => {
    if (e.target.matches("textarea")) autosize(e.target);
    if (e.target.matches("textarea[data-key], textarea[data-extra]")) {
      markDirty();
      const card = e.target.closest(".sp-card");
      const peek = card && card.querySelector(":scope > header .sp-peek");
      if (peek) {
        const info = cardInfo(card);
        peek.textContent = info.peek;
        card.classList.toggle("is-empty", info.empty);
        updateSecBar();
      }
    }
  });

  window.addEventListener("beforeunload", (e) => {
    if (hasUnsavedNotes()) { e.preventDefault(); e.returnValue = ""; }
  });

  // An email sent from its own tab: mark those treatments as emailed here too
  try {
    const ch = new BroadcastChannel("dm-notes");
    ch.onmessage = (e) => {
      const m = e.data;
      if (!m || m.type !== "email-sent" || !m.entry || !current || !current.data || current.id !== m.id) return;
      const log = Array.isArray(current.data["Treatment Emails Sent"]) ? current.data["Treatment Emails Sent"] : [];
      current.data["Treatment Emails Sent"] = [...log, m.entry];
      rerenderEmail();
    };
  } catch { /* older browsers: shows after a refresh */ }
}

function setMode(next) {
  if (next === "page" && !(host && host.isConnected)) next = "max";   // the page has gone: full size instead
  mode = next;
  // In page mode the notes live inside the Consultation page; otherwise on top of everything
  const home = mode === "page" ? host : document.body;
  if (panel.parentNode !== home) home.appendChild(panel);
  panel.hidden = mode === "min";
  panel.classList.toggle("is-max", mode === "max");
  panel.classList.toggle("is-page", mode === "page");
  applyLayout();
  updateTab();
  if (!panel.hidden) requestAnimationFrame(autosizeAll);
  try {
    if (current && current.id) sessionStorage.setItem(STORE_KEY, JSON.stringify({ id: current.id, mode }));
  } catch { /* ignore */ }
}

// Leaving the Consultation page: the notes go back to being the usual panel (kept open as the Notes tab)
export function detachSoapPanel() {
  // Minimised: the Notes tab shows only if notes are still loaded (closed or deleted: nothing shows)
  if (panel && mode === "page") setMode("min");
  host = null;
}

function updateTab() {
  if (!tab) return;
  const show = mode === "min" && !!current;
  tab.hidden = !show;
  if (!show) return;
  const status = current.data ? String(current.data.Status || "Draft") : "Loading";
  const label = current.regenWait ? "Writing…" : /^reviewed$/i.test(status) ? "Reviewed" : current.data ? "Draft" : "…";
  tab.innerHTML = `${ICONS.note}<span>Notes</span><em>${escapeHtml(label)}${current.dirty ? " •" : ""}</em>`;
  tab.classList.remove("pulse");
  void tab.offsetWidth;
  tab.classList.add("pulse");
}

function autosize(ta) {
  ta.style.height = "auto";
  const min = ta.classList.contains("pe-input") ? 0 : 72; // inline plan fields stay compact
  ta.style.height = `${Math.max(ta.scrollHeight, min)}px`;
}

function autosizeAll() {
  if (panel) panel.querySelectorAll("textarea").forEach(autosize);
}

/* ===================== Loading ===================== */

async function load(id) {
  current = { id, data: null };
  updateTab();
  content.innerHTML = `<div class="sp-loading"><div class="spinner"></div><p>Loading notes…</p></div>`;

  try {
    const snap = await getDoc(doc(db, "appointment_transcripts", id));
    if (!current || current.id !== id) return;
    if (!snap.exists()) throw new Error("This record no longer exists.");

    const data = snap.data();
    const parsed = parseSoap(data["Gemini SOAP"]);
    const original = {};
    SECTIONS.forEach((s) => { original[s.key] = cleanPlaceholders(parsed.sections[s.key]); });

    const sidecarObj = readSidecar(data["Gemini SOAP"]);
    // Prefer the recorder's sidecar; for older records, read the plan text instead
    const plan = planFromSidecar(sidecarObj) || planFromText(parsed.sections.plan);
    current = {
      id, data, parsed, original, extras: parsed.extras.map((x) => ({ ...x })), dirty: false,
      sidecarObj, plan, planSnapshot: JSON.stringify(plan), priorCats: null,
    };
     current.emailItems = emailItemsFrom(sidecarObj, parsed.sections.email);
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify({ id, mode })); } catch { /* ignore */ }
    const regenAt = Date.parse(String(data["Regen Started"] || "")) || 0;
    const rewriting = data["Regen State"] === "running" && Date.now() - regenAt < REGEN_MAX_MS;
    current.regenWait = rewriting ? { at: regenAt } : null;
    render();
    if (rewriting) watchRegen(id, regenAt);
    loadPersonalNotes();
    loadPriorCategories();
    loadVisitPhotos();
  } catch (err) {
    if (!current || current.id !== id) return;
    console.error("Loading notes failed:", err);
    content.innerHTML = `
      <div class="sp-loading">
        <p>${escapeHtml(err.code === "permission-denied" ? "You don't have permission to view these notes." : err.message || "Couldn't load the notes.")}</p>
        <button type="button" class="btn-ghost sm" data-sp="close">Close</button>
      </div>`;
  }
  updateTab();
}

/* ===================== Sections that open and close ===================== */

const OPEN_KEY = "sp-open";   // which sections each person keeps open (this computer only, never patient data)
const CHEV = svg('<polyline points="6 9 12 15 18 9"/>');
function openPrefs() { try { return JSON.parse(localStorage.getItem(OPEN_KEY)) || {}; } catch { return {}; } }
function saveOpenPref(key, open) {
  if (!key) return;
  const p = openPrefs();
  p[key] = open;
  try { localStorage.setItem(OPEN_KEY, JSON.stringify(p)); } catch { /* not essential */ }
}

// What a section shows on its closed bar, and whether it's empty
function cardInfo(card) {
  const key = card.dataset.sec || "";
  if (key === "plan" && current && current.plan) {
    const p = current.plan;
    if (p.intent === "reviewing_existing") return { empty: false, peek: "Review of existing plan" };
    const cs = p.concerns || [];
    return {
      empty: !cs.length,
      peek: cs.length ? `${cs.length} concern${cs.length === 1 ? "" : "s"} · ${cs.map((c) => c.concern_category || "Concern").join(", ")}` : "Nothing recorded",
    };
  }
  if (key === "email" && card.matches("[data-email-card]")) {
    const n = (current && current.emailItems ? current.emailItems : []).length;
    const v = emailTimelineSteps();
    const peek = [n && `${n} treatment${n === 1 ? "" : "s"}`, v && `timeline (${v} visit${v === 1 ? "" : "s"})`].filter(Boolean).join(" · ");
    return { empty: !n && !v, peek: peek || "Nothing recorded" };
  }
  if (key === "pn") return { empty: false, peek: "" };
  const ta = card.querySelector(":scope > textarea");
  const v = ta ? ta.value.trim() : "";
  return { empty: !v, peek: v ? v.split(/\n+/)[0].replace(/^\s*[-•*]\s*/, "") : "Nothing recorded" };
}

// Every section's bar: a preview, a chevron, and open or closed. Empty ones start closed;
// the rest open, unless this person keeps that kind of section closed.
function setupCards() {
  if (!panel) return;
  const prefs = openPrefs();
  panel.querySelectorAll(".sp-grid > .sp-card").forEach((card) => {
    const head = card.querySelector(":scope > header");
    if (!head) return;
    const info = cardInfo(card);
    if (!head.querySelector(".sp-peek")) head.insertAdjacentHTML("beforeend", `<span class="sp-peek"></span><span class="sp-chev">${CHEV}</span>`);
    head.querySelector(".sp-peek").textContent = info.peek;
    card.classList.toggle("is-empty", info.empty);
    if (!card.dataset.ready) {
      card.dataset.ready = "1";
      const key = card.dataset.sec;
      card.classList.toggle("is-closed", info.empty ? true : key in prefs ? !prefs[key] : false);
    }
    head.tabIndex = 0;
    head.setAttribute("role", "button");
    head.setAttribute("aria-expanded", String(!card.classList.contains("is-closed")));
  });
  updateSecBar();
}

function toggleCard(card, open = card.classList.contains("is-closed"), remember = true) {
  card.classList.toggle("is-closed", !open);
  const head = card.querySelector(":scope > header");
  if (head) head.setAttribute("aria-expanded", String(open));
  if (open) card.querySelectorAll("textarea").forEach(autosize);
  if (remember) saveOpenPref(card.dataset.sec, open);
  updateSecBar();
}

function setAllCards(open) {
  panel.querySelectorAll(".sp-grid > .sp-card").forEach((c) => toggleCard(c, open, false));
}

function updateSecBar() {
  const el = panel && panel.querySelector('[data-role="seccount"]');
  if (!el) return;
  const cards = [...panel.querySelectorAll(".sp-grid > .sp-card")];
  const empty = cards.filter((c) => c.classList.contains("is-empty")).length;
  el.textContent = `${cards.length} section${cards.length === 1 ? "" : "s"}${empty ? ` · ${empty} empty` : ""}`;
}

/* ===================== Easy-to-read sections (click to edit) ===================== */
// Each text section shows as tidy paragraphs. Clicking it opens the usual box; clicking away shows the tidy view again.

const READ_LONG = 300;                              // a longer paragraph is split into shorter ones
const READ_COLS = 600;                              // a full-width section longer than this is shown in columns
const READ_HEAD_RE = /^(?:\d{1,2}\.\s.{2,80}[^.]|[^.!?:]{2,50}:|[A-Z][A-Z0-9 &/'()-]{2,40})$/;   // "Objective:", "MOTIVATION", "1. Lip volume"
const readCols = (v) => String(v || "").trim().length > READ_COLS;
const LABEL_RE = /^([A-Z][^:.!?]{1,40}):\s+(.+)$/;  // "Personal life events: …" gets a bold label
const BULLET_RE = /^\s*[-•*]\s+/;

// Where a runaway stretch starts (the AI repeating itself, e.g. "nicely properly faithfully…"), or -1.
// Cut back to the start of that sentence, so the good text before it stays.
// Ordinary words ending in "ly" (a schedule says July, yearly, monthly; notes say likely)
const NOT_ADVERB = /^(?:july|only|family|early|daily|weekly|monthly|yearly|quarterly|fortnightly|apply|reply|supply|rely|italy|ally|belly|jelly|ugly|lovely|friendly|likely|unlikely)$/;
// The same four words over and over: the AI stuck in a loop. A list that repeats treatment names isn't one.
function loops(win) {
  const seen = new Map();
  for (let k = 0; k + 4 <= win.length; k++) {
    const g = win.slice(k, k + 4).join(" ");
    const n = (seen.get(g) || 0) + 1;
    if (n >= 4) return true;
    seen.set(g, n);
  }
  return false;
}
function garbledAt(text) {
  const t = String(text || "");
  const words = [...t.matchAll(/[A-Za-z']+/g)];
  const W = 40;
  for (let i = 0; i + W <= words.length; i += 5) {
    const win = words.slice(i, i + W);
    const lw = win.map((m) => m[0].toLowerCase());
    const ly = lw.filter((w) => w.length > 3 && /ly$/.test(w) && !NOT_ADVERB.test(w)).length;
    if (ly / W > 0.35 || (new Set(lw).size / W < 0.4 && loops(lw))) {
      const at = win[0].index;
      const cut = Math.max(t.lastIndexOf(". ", at), t.lastIndexOf("\n", at));
      return cut < 0 ? 0 : cut + 1;
    }
  }
  return -1;
}

function splitLong(t) {
  if (t.length <= READ_LONG) return [t];
  const sents = t.match(/[^.!?]+[.!?]+["')\]]*(?:\s+|$)|[^.!?]+$/g) || [t];
  const out = [];
  let cur = "";
  sents.forEach((s) => {
    if (cur && (cur + s).length > READ_LONG) { out.push(cur.trim()); cur = ""; }
    cur += s;
  });
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const lineHtml = (s) => {
  const m = LABEL_RE.exec(s);
  return m ? `<strong>${escapeHtml(m[1])}:</strong> ${escapeHtml(m[2])}` : escapeHtml(s);
};

function readHtml(text) {
  const t = String(text || "").trim();
  if (!t) return '<p class="sp-read-empty">Nothing recorded.</p>';
  const out = [];
  let list = [];
  const flush = () => {
    if (list.length) { out.push(`<ul>${list.map((x) => `<li>${lineHtml(x)}</li>`).join("")}</ul>`); list = []; }
  };
  t.split(/\n+/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    if (BULLET_RE.test(line)) { list.push(line.replace(BULLET_RE, "")); return; }
    flush();
    if (READ_HEAD_RE.test(line)) { out.push(`<p class="sp-read-h">${escapeHtml(line)}</p>`); return; }
    splitLong(line).forEach((p, i) => out.push(`<p>${i ? escapeHtml(p) : lineHtml(p)}</p>`));
  });
  flush();
  return out.join("");
}

// The tidy view, with any runaway text hidden behind a note
function readBodyHtml(value) {
  const v = String(value || "");
  const g = garbledAt(v);
  if (g < 0) return readHtml(v);
  return readHtml(v.slice(0, g)) + `<div class="sp-garble" role="note">${ICONS.alert}
    <span><strong>The rest of this section is garbled.</strong> The AI repeated itself, so it's hidden here. Remove it, or press Regenerate.</span>
    <button type="button" class="sp-mini" data-sp="trim-garble">Remove it</button></div>`;
}

// One text section: the tidy view, and the box it's edited in (hidden until clicked)
function readBlockHtml(attr, title, value) {
  return `<div class="sp-read${readCols(value) ? " is-cols" : ""}" tabindex="0" title="Click to edit" aria-label="${escapeHtml(title)}. Press Enter to edit">${readBodyHtml(value)}</div>
    <textarea ${attr} placeholder="Nothing recorded." hidden>${escapeHtml(value || "")}</textarea>`;
}

function openEdit(rd) {
  const card = rd.closest(".sp-card");
  const ta = card && card.querySelector(":scope > textarea");
  if (!ta) return;
  rd.hidden = true;
  ta.hidden = false;
  autosize(ta);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function closeEdit(ta) {
  const card = ta.closest(".sp-card");
  const rd = card && card.querySelector(":scope > .sp-read");
  if (!rd) return;
  rd.innerHTML = readBodyHtml(ta.value);
  rd.classList.toggle("is-cols", readCols(ta.value));
  ta.hidden = true;
  rd.hidden = false;
}

// "Remove it": keeps the good text before the runaway part
function trimGarble(btn) {
  const card = btn.closest(".sp-card");
  const ta = card && card.querySelector(":scope > textarea");
  if (!ta) return;
  const g = garbledAt(ta.value);
  if (g < 0) return;
  ta.value = ta.value.slice(0, g).trim();
  markDirty();
  closeEdit(ta);
  const info = cardInfo(card);
  const peek = card.querySelector(":scope > header .sp-peek");
  if (peek) peek.textContent = info.peek;
  card.classList.toggle("is-empty", info.empty);
  updateSecBar();
  showToast("Garbled text removed. Save to keep the change.");
}

/* ===================== Rendering ===================== */

function render() {
  const d = current.data;
  const status = String(d.Status || "Draft");
  const reviewed = /^reviewed$/i.test(status);
  const pasted = /^pasted/i.test(String(d.Source || ""));
  const hasSoap = !!String(d["Gemini SOAP"] || "").trim();
  const keepPn = panel.querySelector("[data-pn]") ? panel.querySelector("[data-pn]").value : null;
  const suggestions = Array.isArray(d["Suggested Personal Notes"]) ? d["Suggested Personal Notes"] : [];
  
  // The recorder couldn't write the notes ("Transcribed - SOAP Failed (regenerate available)")
  const soapFailed = !hasSoap && /fail/i.test(status);
  const statusLabel = reviewed ? "Reviewed" : soapFailed ? "Notes not written" : status;
  content.innerHTML = `
    <div class="sp-head">
      <div class="sp-head-main">
        <p class="sp-eyebrow">Consultation notes</p>
        <h3>${patientLinkHtml(d)}</h3>
        <p class="sp-meta">${escapeHtml(d["Record Date and Time"] || "")}${d["Staff Name"] ? ` · ${escapeHtml(d["Staff Name"])}` : ""}</p>
      </div>
      <span class="sp-status ${reviewed ? "is-reviewed" : "is-draft"}">${escapeHtml(statusLabel)}</span>
      <div class="sp-head-actions">
        <button type="button" class="sp-icon-btn" data-sp="float" title="${layout.docked ? "Pop out (move anywhere)" : "Dock to the right"}" aria-label="Pop out or dock">${layout.docked ? ICONS.popout : ICONS.dock}</button>
        <button type="button" class="sp-icon-btn" data-sp="max" title="${mode === "max" ? "Restore" : "Maximise"}" aria-label="Maximise">${mode === "max" ? ICONS.restore : ICONS.max}</button>
        <button type="button" class="sp-icon-btn" data-sp="min" title="Minimise" aria-label="Minimise">${ICONS.minimise}</button>
        <button type="button" class="sp-icon-btn" data-sp="close" title="Close" aria-label="Close">${ICONS.close}</button>
      </div>
    </div>

    <div class="sp-body">
      ${reviewed && d["Reviewed By"] ? `<p class="sp-banner ok">Reviewed by ${escapeHtml(d["Reviewed By"])}${d["Reviewed At"] ? ` on ${escapeHtml(stamp(new Date(d["Reviewed At"])))}` : ""}.</p>` : ""}
      ${!reviewed && d["Last Regenerated"] && d["Previous Gemini SOAP"] && d["Previous Gemini SOAP"] !== d["Gemini SOAP"]
        ? `<p class="sp-banner info">Notes regenerated ${escapeHtml(d["Last Regenerated"])}${d["Regenerated By"] ? ` by ${escapeHtml(d["Regenerated By"])}` : ""}.
             <button type="button" class="sp-link" data-sp="undo-regen">Restore previous version</button></p>`
        : ""}
      <div data-role="regen"></div>
      <div data-role="nonotes">${!hasSoap ? (soapFailed
        ? `<p class="sp-banner warn">The notes couldn't be written when this was recorded. The transcript is safe.
             <button type="button" class="sp-link" data-sp="regenerate">Regenerate now</button></p>`
        : `<p class="sp-banner warn">Clinical notes haven't been generated for this record yet. You can still type notes below.</p>`) : ""}</div>
      ${pasted ? `<p class="sp-banner info">Pasted${d["Paste Mode"] ? ` (${escapeHtml(String(d["Paste Mode"]).toLowerCase())})` : ""}${
        d["Created By"] ? ` by ${escapeHtml(d["Created By"])}` : ""}. The original text is under “Pasted text” below.</p>` : ""}
      ${Array.isArray(d["Merged From"]) && d["Merged From"].length
        ? `<p class="sp-banner info">These notes combine ${d["Merged From"].length + 1} recordings of this consultation${
            d["Merged By"] ? ` (merged: ${escapeHtml(String(d["Merged By"]))})` : ""}. The raw transcript below contains all of them.</p>`
        : ""}
      ${fixBannerHtml(d)}
      ${d["Transcript Edited At"] ? `<p class="sp-banner info">Transcript edited ${escapeHtml(stamp(new Date(d["Transcript Edited At"])))}${
        d["Transcript Edited By"] ? ` by ${escapeHtml(d["Transcript Edited By"])}` : ""}. The first version is kept.</p>` : ""}
      ${rulesHtml(d)}
      ${visitPhotosHtml()}

      <details class="sp-raw">
        <summary>${ICONS.chev}${ICONS.lines}<span>${pasted ? "Pasted text" : "Raw transcript"}</span>${
          canEditTranscript(d) || canFixTranscript(d) ? `<span class="sp-raw-acts">${
            canEditTranscript(d) ? `<button type="button" class="sp-secbtn" data-sp="edit-transcript"
              title="Fix words that were heard wrongly, or who said them">${ICONS.note}Edit</button>` : ""}${
            canFixTranscript(d) ? `<button type="button" class="sp-secbtn" data-sp="fix-transcript"
              title="Move part of the recording to another patient, or leave out lines that aren't needed">Fix transcript</button>` : ""}</span>` : ""}</summary>
        <div class="sp-raw-body">${transcriptHtml(d["Full Raw Transcript"], escapeHtml)}</div>
      </details>

      <div class="sp-secbar"><span data-role="seccount"></span>
        <button type="button" class="sp-secbtn" data-sp="expand-all">Expand all</button>
        <button type="button" class="sp-secbtn" data-sp="collapse-all">Collapse all</button></div>

      <div class="sp-grid">
        ${SECTIONS.map((s) => sectionHtml(s, current.original[s.key])).join("")}
        ${current.extras.map((x, i) => `
          <section class="sp-card sp-tone-slate full" data-sec="extra">
            <header>${ICONS.note}<span>${escapeHtml(x.heading)}</span></header>
            ${readBlockHtml(`data-extra="${i}"`, x.heading, x.text)}
          </section>`).join("")}

        <section class="sp-card sp-tone-pink full sp-pn" data-sec="pn">
          <header>${ICONS.note}<span>Personal Notes</span>
            <button type="button" class="sp-mini" data-sp="save-note">Save Note</button></header>
          <textarea data-pn placeholder="Add a personal note for future visits…">${escapeHtml(keepPn !== null ? keepPn : suggestions.join("\n"))}</textarea>
          ${suggestions.length && keepPn === null ? `<p class="sp-hint">Suggested from this consultation. Edit before saving.</p>` : ""}
          <div class="sp-prev">
            <p class="sp-prev-title">Previous notes</p>
            <div class="sp-prev-list"><p class="sp-empty">Loading…</p></div>
          </div>
        </section>
      </div>
    </div>

    <div class="sp-foot">
      ${reviewed ? "" : `<button type="button" class="sp-del" data-sp="delete" title="Delete this recording">${ICONS.trash}Delete</button>`}
      ${reviewed ? "" : `<button type="button" class="sp-regen" data-sp="regenerate" title="Write the notes again from the transcript">${ICONS.regen}Regenerate</button>`}
      ${canFixTranscript(d) ? `<button type="button" class="sp-regen" data-sp="fix-transcript" title="Move part of the recording to another patient, or leave out lines that aren't needed">${ICONS.scissors}Fix transcript</button>` : ""}
      <span class="sp-save-state">${saveStateText()}</span>
      <button type="button" class="btn-ghost" data-sp="save-draft">Save as Draft</button>
      <button type="button" class="btn-primary" data-sp="save-reviewed">Save as Reviewed</button>
    </div>`;

  setupCards();
  drawVisitThumbs();
  if (!panel.hidden) requestAnimationFrame(autosizeAll);
  // Own tab: its title says whose notes, and whether they're reviewed
  if (mode === "page" && !document.body.classList.contains("is-consult")) {
    setStateTab(reviewed ? "notesReviewed" : "notesDraft", { patient: d["Patient Name"] || "Patient" });
  }
  drawRegenBanner();   // "Rewriting the notes…", or why the last Regenerate didn't work
}

// The patient's name, linked to their dashboard (#/patient/<id>). Plain text if the record isn't linked to a patient.
function patientLinkHtml(d) {
  const name = escapeHtml(d["Patient Name"] || "Patient");
  const pid = String(d["Patient Doc ID"] || d["Patient ID"] || "").trim();
  if (!pid) return name;
  return `<a class="sp-name" href="#/patient/${encodeURIComponent(pid)}" data-sp-patient="${escapeHtml(pid)}"
    title="Open ${name}'s dashboard">${name}</a>`;
}

// What the recording rules did on this recording (System configuration → Recording rules)
function rulesHtml(d) {
  const hits = Array.isArray(d["Rule Hits"]) ? d["Rule Hits"] : [];
  const err = String(d["Rule Error"] || "");
  if (!hits.length && !err) return "";
  return `<div class="sp-rules">
    ${hits.length ? `<p class="sp-rules-title">${ICONS.alert}<span>Recording rules that fired</span></p>
      <ul>${hits.map((h) => {
        const did = [
          (h.flags || []).length && "highlighted in the notes",
          (h.notes || []).length && "added to the notes",
          (h.reminders || []).length && `reminder${h.reminders.length > 1 ? "s" : ""} created`,
        ].filter(Boolean).join(" · ");
        const why = (h.heard || []).length ? `heard “${h.heard.join(", ")}”` : h.said ? `“${h.said}”` : "";
        return `<li><strong>${escapeHtml(h.name || "Rule")}</strong>${why ? ` <span>${escapeHtml(why)}</span>` : ""}${
          did ? `<em>${escapeHtml(did)}</em>` : ""}</li>`;
      }).join("")}</ul>` : ""}
    ${err ? `<p class="sp-rules-err">Recording rules couldn't run for this recording: ${escapeHtml(err)}</p>` : ""}
  </div>`;
}

// How many visits the plan's suggested timeline has (0 = nothing to email)
function emailTimelineSteps() {
  return current && current.plan ? emailTimelineFrom(current.plan).visits.length : 0;
}

function sectionHtml(s, value) {
  // Structured Treatment Plan card when the record has the recorder's sidecar
  if (s.key === "plan" && current && current.plan) {
    return `<section class="sp-card sp-tone-green full" data-plan-card data-sec="plan">${planCardHtml(current.plan, current.priorCats)}</section>`;
  }
    // Treatment Info to Email: checklist + composer
  // Shown with treatments to email, or with only the timeline when there's no email text at all (nothing is hidden)
  const emItems = (current && current.emailItems) || [];
  if (s.key === "email" && current && (emItems.length || (!String(value || "").trim() && emailTimelineSteps()))) {
    return `<section class="sp-card sp-tone-indigo" data-email-card data-sec="email">${
      emailCardHtml(emItems, current.data["Treatment Emails Sent"], emailTimelineSteps())}</section>`;
  }
  const planActions = "";
  return `
    <section class="sp-card sp-tone-${s.tone} ${s.full ? "full" : ""}" data-sec="${escapeHtml(s.key)}">
      <header>${ICONS[s.icon]}<span>${escapeHtml(s.title)}</span>${planActions}</header>
      ${readBlockHtml(`data-key="${s.key}"`, s.title, value)}
    </section>`;
}

function saveStateText() {
  if (current.dirty) return "Unsaved changes";
  const d = current.data;
  return d["Last Saved"] ? `Last saved ${escapeHtml(d["Last Saved"])}${d["Last Saved By"] ? ` by ${escapeHtml(d["Last Saved By"])}` : ""}` : "";
}

function markDirty() {
  if (!current || current.dirty) return;
  current.dirty = true;
  const el = panel.querySelector(".sp-save-state");
  if (el) { el.textContent = "Unsaved changes"; el.classList.add("dirty"); }
}

/* ===================== Actions ===================== */

async function onClick(e) {
  // The patient's name → their dashboard
  const pl = e.target.closest("a[data-sp-patient]");
  if (pl) {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;   // the browser opens it in a new tab
    e.preventDefault();
    const hash = pl.getAttribute("href");
    if (mode === "page") {
      // Notes in their own tab: the dashboard in another tab (the same one each time), so the notes stay open
      const w = window.open(pl.href, `dm-patient-${pl.dataset.spPatient.replace(/[^A-Za-z0-9_-]/g, "")}`);
      if (w) { try { w.focus(); } catch { /* the browser decides */ } return; }
      if (hasUnsavedNotes()) { showToast("Allow pop-ups for the portal, or save the notes first."); return; }
      location.hash = hash;   // pop-ups blocked and nothing unsaved: this tab
      return;
    }
    // The side panel: the dashboard in this tab, with the panel kept out of the way
    if (mode === "max") setMode("min");
    location.hash = hash;
    return;
  }
  // A section's bar: open or close it (its own buttons still work as before)
  const hd = e.target.closest("header");
  if (hd && hd.parentElement && hd.parentElement.matches(".sp-grid > .sp-card")
      && !e.target.closest("button, a, input, select, textarea, label")) {
    toggleCard(hd.parentElement);
    return;
  }
  // A section's text: click it to edit
  const rd = e.target.closest(".sp-read");
  if (rd && !e.target.closest("button, a")) { openEdit(rd); return; }
  // Treatment Plan card: click a line to edit, or add/remove items
  if (current && current.plan) {
    const field = e.target.closest(".pe-field");
    if (field) { startPlanEdit(field); return; }
    const pe = e.target.closest("[data-pe]");
    if (pe) { planAction(pe); return; }
  }
  const vph = e.target.closest("[data-vph]");
  if (vph && current && current.visitPhotos) {
    const p = current.visitPhotos.find((x) => x.id === vph.dataset.vph);
    if (p) openPhoto(p, { onChange: () => loadVisitPhotos() });
    return;
  }
  const soon = e.target.closest("[data-soon]");
  if (soon) { showToast(`${soon.dataset.soon}: coming soon`); return; }

  const btn = e.target.closest("[data-sp]");
  if (!btn) return;
  const action = btn.dataset.sp;

  if (action === "max") { setMode(mode === "max" ? "open" : "max"); if (current && current.data) refreshHeaderIcon(); }
  else if (action === "min") setMode("min");
  else if (action === "float") toggleDock();
  else if (action === "close") {
    if (hasUnsavedNotes() && !(await confirmDialog({
      title: "Close without saving?",
      message: "Your changes to these notes haven't been saved yet.",
      confirmLabel: "Close without saving",
      tone: "warning",
    }))) return;
    closeSoapPanel();
  }
  else if (action === "save-draft") save("Draft", btn);
  else if (action === "save-reviewed") save("Reviewed", btn);
  else if (action === "save-note") saveNote(btn);
  else if (action === "regenerate") regenerate();
  else if (action === "fix-transcript") { e.preventDefault(); fixTranscript(); }
  else if (action === "edit-transcript") { e.preventDefault(); editTranscript(); }
  else if (action === "open-split") { if (btn.dataset.id) showSoapPanel(btn.dataset.id, { mode: "open" }); }
  else if (action === "undo-regen") undoRegenerate();
  else if (action === "email-draft") draftEmail();
  else if (action === "email-from-plan") emailFromPlan(btn);
  else if (action === "plan-from-notes") planFromNotes(btn);
  else if (action === "delete") showDeleteConfirm();
  else if (action === "delete-cancel") hideDeleteConfirm();
  else if (action === "delete-confirm") doDelete(btn);
  else if (action === "to-master") applyToMaster();
  else if (action === "trim-garble") trimGarble(btn);
  else if (action === "expand-all") setAllCards(true);
  else if (action === "collapse-all") setAllCards(false);
}

function refreshHeaderIcon() {
  const b = panel.querySelector('[data-sp="max"]');
  if (b) b.innerHTML = mode === "max" ? ICONS.restore : ICONS.max;
}

function stamp(d) {
  const h = d.getHours() % 12 || 12;
  const ampm = d.getHours() < 12 ? "AM" : "PM";
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} ${h}:${String(d.getMinutes()).padStart(2, "0")} ${ampm}`;
}

async function save(status, btn) {
  if (!current || !current.data) return;
  const user = auth.currentUser;
  if (!user || !staff) { showToast("Please log in again to save."); return; }
  // Reviewed notes shouldn't keep garbled text by accident
  if (status === "Reviewed") {
    const bad = [...panel.querySelectorAll("textarea[data-key], textarea[data-extra]")]
      .filter((ta) => garbledAt(ta.value) >= 0)
      .map((ta) => (ta.closest(".sp-card").querySelector(":scope > header span") || {}).textContent || "A section");
    if (bad.length && !(await confirmDialog({
      title: "Some text looks garbled",
      message: `${bad.join(", ")} still ${bad.length === 1 ? "has" : "have"} garbled text. Remove it first, or save as Reviewed anyway?`,
      confirmLabel: "Save anyway",
      tone: "warning",
    }))) return;
  }

  const values = {};
  panel.querySelectorAll("textarea[data-key]").forEach((ta) => { values[ta.dataset.key] = ta.value; });
  const extras = current.extras.map((x, i) => {
    const ta = panel.querySelector(`textarea[data-extra="${i}"]`);
    return { heading: x.heading, text: ta ? ta.value : x.text };
  });
  // The email card isn't a text box: use the rebuilt list, or keep the text as it was
  if (current.emailEdited) values.email = emailItemsToText(current.emailItems);
  else if (current.emailItems && current.emailItems.length) values.email = current.original.email;
  const changed = (k) => String(values[k] || "").trim() !== String(current.original[k] || "").trim();
  let sidecar = "";
  let keepSidecar = false;

  if (current.plan) panel.querySelectorAll("textarea.pe-input").forEach(commitPlanEdit);

  if (current.plan && current.plan.fromText && JSON.stringify(current.plan) === current.planSnapshot) {
    // Older record whose plan wasn't touched: keep its original text exactly
    values.plan = current.parsed.sections.plan || "";
    keepSidecar = !changed("email");
  } else if (current.plan) {
    // Structured plan: rebuild BOTH the plan text and a matching sidecar
    values.plan = planToText(current.plan);
    const sc = { plan: planToSidecarPlan(current.plan) };
    const oldEmail = current.sidecarObj && Array.isArray(current.sidecarObj.email) ? current.sidecarObj.email : null;
    // Keep the recorder's email items only if the email text wasn't edited (otherwise they'd be out of date)
    const emailForSidecar = current.emailEdited
      ? emailItemsToSidecar(current.emailItems)         // rebuilt from the plan
      : (oldEmail && !changed("email") ? oldEmail : null);
    sidecar = buildSidecar(emailForSidecar ? { email: emailForSidecar, plan: sc.plan } : sc);
  } else {
    // Plain-text plan: if the plan or email text changed, the old sidecar would be out of date, so drop it
    keepSidecar = !changed("plan") && !changed("email");
  }

  const soap = assembleSoap(current.parsed, values, extras, { keepSidecar, sidecar });

  const now = new Date();
  const update = {
    "Gemini SOAP": soap,
    "Status": status,
    "Last Saved": stamp(now),
    "Last Saved By": staff.name,
    "Last Saved By Uid": user.uid,
  };
  if (status === "Reviewed") {
    Object.assign(update, { "Reviewed By": staff.name, "Reviewed By Uid": user.uid, "Reviewed At": now.toISOString() });
  }

  const buttons = panel.querySelectorAll(".sp-foot button");
  buttons.forEach((b) => { b.disabled = true; });
  const label = btn.textContent;
  btn.textContent = "Saving…";
  const unlock = () => { buttons.forEach((b) => { b.disabled = false; }); btn.textContent = label; };

  // Changed since these notes were opened (saved in another tab, signed off, or rewritten in the background)?
  try {
    const fresh = await getDoc(doc(db, "appointment_transcripts", current.id));
    const f = fresh.exists() ? fresh.data() : null;
    if (!f) { unlock(); showToast("This record no longer exists."); return; }
    const theirs = String(f["Gemini SOAP"] || "") !== String(current.data["Gemini SOAP"] || "");
    const signed = /^reviewed$/i.test(String(f.Status || "")) && !/^reviewed$/i.test(String(current.data.Status || ""));
    if (theirs || signed) {
      const regen = f["Last Regenerated"] && f["Last Regenerated"] !== current.data["Last Regenerated"];
      const who = (regen ? f["Regenerated By"] : f["Last Saved By"]) || "Someone";
      const when = (regen ? f["Last Regenerated"] : f["Last Saved"]) || "";
      const ok = await confirmDialog({
        title: "These notes changed since you opened them",
        message: `${who} ${signed ? "signed them off" : regen ? "rewrote them" : "saved them"}${when ? ` (${when})` : ""}.\n\n` +
          "Saving now replaces that version with what's on your screen. To keep theirs instead, copy anything you need, then refresh this tab.",
        confirmLabel: "Replace with mine",
        tone: "danger",
      });
      if (!ok) { unlock(); return; }
    }
  } catch (err) {
    console.warn("Couldn't check for newer notes before saving:", err);   // the save still goes ahead
  }

  try {
    await updateDoc(doc(db, "appointment_transcripts", current.id), update);
    Object.assign(current.data, update);
    current.parsed = parseSoap(soap);
    SECTIONS.forEach((s) => { current.original[s.key] = cleanPlaceholders(current.parsed.sections[s.key]); });
    current.extras = current.parsed.extras.map((x) => ({ ...x }));
    current.dirty = false;
    current.sidecarObj = readSidecar(soap);
    current.plan = planFromSidecar(current.sidecarObj) || planFromText(current.parsed.sections.plan);
    current.planSnapshot = JSON.stringify(current.plan);
    current.emailItems = emailItemsFrom(current.sidecarObj, current.parsed.sections.email);
    current.emailEdited = false;
    render();
    loadPersonalNotes();
    updateTab();
    showToast(status === "Reviewed" ? "Notes saved as Reviewed" : "Draft saved");
    // The patient's page in another tab updates its Summary badge (Draft / Reviewed)
    try {
      const ch = new BroadcastChannel("dm-notes");
      ch.postMessage({ type: "notes-saved", id: current.id, status: status === "Reviewed" ? "reviewed" : "draft" });
      ch.close();
    } catch { /* older browsers: the badge updates on the next reload */ }
  } catch (err) {
    console.error("Saving notes failed:", err);
    showToast(err.code === "permission-denied"
      ? "You don't have permission to save these notes."
      : "Couldn't save. Check your connection and try again.");
    buttons.forEach((b) => { b.disabled = false; });
    btn.textContent = label;
  }
}

/* ===================== Photos from this visit ===================== */
// Before-and-after photos for this patient with this day as the treatment date or the photo date.
// Staff with clinical access only; nothing shows for anyone else.

async function loadVisitPhotos() {
  if (!current || !current.data) return;
  const id = current.id;
  const d = current.data;
  const when = parseRecordDate(d["Record Date and Time"]);
  const ids = [d["Patient Doc ID"], d["Patient ID"]].map((s) => String(s || "").trim()).filter(Boolean);
  if (!when || !ids.length) return;
  try {
    if (!(await canSeePhotos())) return;
    const key = toDateKey(when);
    const list = (await photosForPatient(ids)).filter((p) => p.apptDate === key || p.takenDate === key);
    if (!current || current.id !== id) return;
    current.visitPhotos = list;
    const el = panel.querySelector('[data-role="vphotos"]');
    if (el) { el.outerHTML = visitPhotosHtml(); drawVisitThumbs(); }
  } catch (err) {
    console.warn("Visit photos not loaded:", err);
  }
}

function visitPhotosHtml() {
  const list = (current && current.visitPhotos) || [];
  if (!list.length) return '<div class="sp-photos" data-role="vphotos" hidden></div>';
  const cam = svg('<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>');
  return `<div class="sp-photos" data-role="vphotos">
    <p class="sp-photos-h">${cam}<span>Photos from this visit</span><em>${list.length}</em></p>
    <div class="sp-photos-row">${list.map((p) => `
      <button type="button" class="sp-ph" data-vph="${escapeHtml(p.id)}" title="${escapeHtml(`${p.treatment} · ${resultText(p)}`)}">
        <span class="sp-ph-img${baClass(p.layout)}"><span class="sp-ph-pic" data-vth="${escapeHtml(p.id)}"></span>${shownBa(p) ? baTags(p.layout) : ""}</span><small>${escapeHtml(p.treatment)}</small></button>`).join("")}</div>
  </div>`;
}

function drawVisitThumbs() {
  const list = (current && current.visitPhotos) || [];
  if (!panel || !list.length) return;
  panel.querySelectorAll("[data-vth]").forEach((el) => {
    const p = list.find((x) => x.id === el.dataset.vth);
    if (p) photoThumb(p).then((u) => { if (el.isConnected) el.innerHTML = `<img src="${escapeHtml(u)}" alt="" />`; }).catch(() => { /* blank */ });
  });
}

/* ===================== Personal notes ===================== */

async function loadPersonalNotes() {
  if (!current || !current.data) return;
  const id = current.id;
  const box = panel.querySelector(".sp-prev-list");
  if (!box) return;

  const d = current.data;
  const ids = [...new Set([d["Patient ID"], d["Patient Doc ID"]].map((s) => String(s || "").trim()).filter(Boolean))];
  if (!ids.length) { box.innerHTML = `<p class="sp-empty">No previous notes.</p>`; return; }

  try {
    const snap = await getDocs(query(collection(db, "patient_personal_notes"), where("patientId", "in", ids)));
    if (!current || current.id !== id) return;
    const notes = snap.docs.map((x) => x.data()).filter((n) => !n.deleted)
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
    box.innerHTML = notes.length
      ? notes.map((n) => {
          const when = n.createdAt ? stamp(new Date(n.createdAt)) : (n.noteDate || "");
          return `<div class="sp-note"><p>${escapeHtml(n.note || "")}</p><span>${escapeHtml(when)}${n.createdBy ? ` · ${escapeHtml(n.createdBy)}` : ""}</span></div>`;
        }).join("")
      : `<p class="sp-empty">No previous notes.</p>`;
  } catch (err) {
    console.warn("Personal notes failed:", err);
    if (current && current.id === id) box.innerHTML = `<p class="sp-empty">Couldn't load previous notes.</p>`;
  }
}

async function saveNote(btn) {
  const ta = panel.querySelector("[data-pn]");
  const note = ta ? ta.value.trim() : "";
  if (!note) { showToast("Write a note first"); return; }
  const user = auth.currentUser;
  if (!user || !staff) { showToast("Please log in again to save."); return; }

  const d = current.data;
  btn.disabled = true;
  btn.textContent = "Saving…";
  try {
    await addDoc(collection(db, "patient_personal_notes"), {
      createdAt: new Date().toISOString(),
      createdBy: staff.name,
      createdByUid: user.uid,
      note,
      noteDate: toDateKey(),
      patientId: String(d["Patient ID"] || "").trim(),
      patientName: String(d["Patient Name"] || "").trim(),
      recordId: current.id,
      updatedAt: "",
      updatedBy: "",
    });
    ta.value = "";
    const hint = panel.querySelector(".sp-hint");
    if (hint) hint.remove();
    autosize(ta);
    showToast("Personal note saved");
    loadPersonalNotes();
  } catch (err) {
    console.error("Saving personal note failed:", err);
    showToast(err.code === "permission-denied" ? "You don't have permission to save notes." : "Couldn't save the note.");
  } finally {
    btn.disabled = false;
    btn.textContent = "Save Note";
  }
}

/* ===================== Delete ===================== */

function showDeleteConfirm() {
  const foot = panel.querySelector(".sp-foot");
  if (!foot || foot.classList.contains("is-confirm")) return;
  foot.dataset.prev = foot.innerHTML; // restore on Cancel, keeping any unsaved edits above intact
  foot.classList.add("is-confirm");
  foot.innerHTML = `
    <div class="sp-del-confirm">
      <p><strong>Delete this recording?</strong> The notes, transcript and audio will be permanently removed.
        This can't be undone. A record of who deleted it, when and why is kept.</p>
      <input type="text" class="sp-del-reason" maxlength="300"
             placeholder="Reason, e.g. wrong patient or test recording" aria-label="Reason for deleting" />
      <div class="sp-del-actions">
        <button type="button" class="btn-ghost" data-sp="delete-cancel">Cancel</button>
        <button type="button" class="sp-del solid" data-sp="delete-confirm">${ICONS.trash}Delete permanently</button>
      </div>
    </div>`;
  foot.querySelector(".sp-del-reason").focus();
}

function hideDeleteConfirm() {
  const foot = panel.querySelector(".sp-foot");
  if (!foot || !foot.classList.contains("is-confirm")) return;
  foot.classList.remove("is-confirm");
  foot.innerHTML = foot.dataset.prev || "";
}

async function doDelete(btn) {
  if (!current || !current.id) return;
  const reasonEl = panel.querySelector(".sp-del-reason");
  const reason = reasonEl ? reasonEl.value.trim() : "";
  if (reason.length < 3) {
    showToast("Please give a short reason");
    if (reasonEl) reasonEl.focus();
    return;
  }

  const id = current.id;
  btn.disabled = true;
  btn.innerHTML = "Deleting…";

  try {
    await callApi({ action: "deleteRecording", recordId: id, reason });
    current.dirty = false;
    closeSoapPanel();
    showToast("Recording deleted");
    window.dispatchEvent(new CustomEvent("recording-deleted", { detail: { id } }));
    // Refresh the patient page so the deleted notes disappear from its sections
    if (location.hash.startsWith("#/patient/")) window.dispatchEvent(new HashChangeEvent("hashchange"));
  } catch (err) {
    console.error("Delete failed:", err.code || "(no code)", err.detail || "", err);
    const messages = {
      BAD_REQUEST: "This record's ID isn't in the expected format, so it can't be deleted here.",
      SERVER_ERROR: `Couldn't delete: ${err.detail || "something went wrong on the server"}.`,
      FORBIDDEN: "Only the clinician who recorded this, or an Admin, can delete it.",
      REVIEWED: "Reviewed notes can't be deleted.",
      NOT_FOUND: "This recording has already been deleted.",
      REASON_REQUIRED: "Please give a short reason.",
      UNAUTHORIZED: "Your session has expired. Please log in again.",
    };
    showToast(messages[err.code] || "Couldn't delete. Please try again.");
    btn.disabled = false;
    btn.innerHTML = `${ICONS.trash}Delete permanently`;
  }
}

   // The plan in these notes → the patient's master plan (review first)
   function applyToMaster() {
     if (!current || !current.data || !current.plan) return;
     if (current.dirty) { showToast("Save the notes first, then add them to the master plan."); return; }
     const d = current.data;
     const id = String(d["Patient Doc ID"] || d["Patient ID"] || "").trim();
     if (!id) { showToast("These notes aren't linked to a patient record."); return; }
     openPlanReview({
       patient: { id, pttId: String(d["Patient ID"] || ""), name: String(d["Patient Name"] || "") },
       consult: current.plan, recordId: current.id, recordDate: parseRecordDate(d["Record Date and Time"]), staff,
       onDone: () => window.dispatchEvent(new CustomEvent("master-plan-updated", { detail: { patientId: id } })),
     });
   }

/* ===================== Treatment Plan card ===================== */

function rerenderPlan() {
  const card = panel.querySelector("[data-plan-card]");
  if (card && current && current.plan) card.innerHTML = planCardHtml(current.plan, current.priorCats);
  setupCards();
}

function startPlanEdit(field) {
  if (!current || !current.plan) return;
  const ref = refFrom(field);
  const ta = document.createElement("textarea");
  ta.className = "pe-input";
  ta.dataset.pf = ref.pf;
  if (ref.ci !== undefined) ta.dataset.ci = ref.ci;
  if (ref.ti !== undefined) ta.dataset.ti = ref.ti;
  if (ref.si !== undefined) ta.dataset.si = ref.si;   // which treatment row
  ta.placeholder = field.dataset.ph || "";
  ta.value = getPlanValue(current.plan, ref);
  // A treatment with no area of its own shows the concern's area: start from that text, so a word can be fixed
  if (ref.pf === "row_area" && !String(ta.value).trim() && ref.ci !== undefined) {
    const inherited = String(getPlanValue(current.plan, { pf: "area", ci: ref.ci }) || "").trim();
    if (inherited) { ta.value = inherited; ta.dataset.inherit = inherited; }
  }
  field.replaceWith(ta);
  autosize(ta);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function commitPlanEdit(ta) {
  if (!current || !current.plan || ta.dataset.done) return;
  ta.dataset.done = "1";
  const ref = refFrom(ta);
  const before = String(getPlanValue(current.plan, ref)).trim();
  const after = ta.value.trim();
  // Started from the concern's area and left as it was: nothing changed (it keeps following the concern's area)
  const same = ta.dataset.inherit !== undefined && after === ta.dataset.inherit;
  if (after !== before && !same) {
    setPlanValue(current.plan, ref, after);
    markDirty();
    // A treatment added or removed changes the rows: draw the card again
    if (ref.pf === "row_treatment") { rerenderPlan(); return; }
  }
  const tpl = document.createElement("template");
  tpl.innerHTML = planFieldHtml(current.plan, ref).trim();   // as it's saved (e.g. "$198", not "Name - $198")
  if (ta.isConnected) ta.replaceWith(tpl.content.firstElementChild);
  // A treatment's area changed: the concern's other area cells may now read differently
  if (ref.pf === "row_area" && ref.ci !== undefined && after !== before) refreshAreaCells(ref.ci);
  // The concern's area shows on each treatment without its own: update those cells
  if (ref.pf === "area" && ref.ci !== undefined && after !== before) {
    panel.querySelectorAll(`.pe-field[data-pf="row_area"][data-ci="${ref.ci}"]`).forEach((el) => {
      const t = document.createElement("template");
      t.innerHTML = planFieldHtml(current.plan, refFrom(el)).trim();
      el.replaceWith(t.content.firstElementChild);
    });
  }
}

// The area cells of one concern, drawn again after a treatment's area changed (and which ones repeat the row above).
// Updated in place rather than replaced, so a click that moved straight to another area cell still opens it.
function refreshAreaCells(ci) {
  const c = current && current.plan && current.plan.concerns[Number(ci)];
  if (!c) return;
  const repeat = areaRepeats(c);
  panel.querySelectorAll(`td.pe-ctx-area[data-ci="${ci}"]`).forEach((td) => {
    td.classList.toggle("is-repeat", !!repeat[Number(td.dataset.si)]);
    const el = td.querySelector(".pe-field");
    if (!el) return;   // being edited
    const t = document.createElement("template");
    t.innerHTML = planFieldHtml(current.plan, refFrom(el)).trim();
    const fresh = t.content.firstElementChild;
    el.innerHTML = fresh.innerHTML;
    el.dataset.ph = fresh.dataset.ph;
  });
}

async function planAction(btn) {
  const plan = current.plan;
  const open = panel.querySelector("textarea.pe-input");
  if (open) commitPlanEdit(open);
  const action = btn.dataset.pe;
  if (action === "freq") { editFrequency(Number(btn.dataset.ci), Number(btn.dataset.si)); return; }

  if (action === "remove-concern") {
    const i = Number(btn.dataset.ci);
    const c = plan.concerns[i];
    const name = `concern ${String.fromCharCode(65 + i)}${c && c.concern_category ? ` (${c.concern_category})` : ""}`;
    if (!(await confirmDialog({
      title: `Remove ${name}?`,
      message: "It will be taken out of the treatment plan. Nothing is saved until you click Save.",
      confirmLabel: "Remove",
      tone: "danger",
    }))) return;
    plan.concerns.splice(i, 1);
  } else if (action === "add-concern") {
    plan.concerns.push({ description: "", concern_category: "", area: "", treatment: "", frequency_interval: "", quote: "", comments: "" });
    if (plan.intent !== "new_plan") plan.intent = "new_plan";
  } else if (action === "remove-step") {
    plan.timeline.splice(Number(btn.dataset.ti), 1);
  } else if (action === "add-step") {
    plan.timeline.push({ date: "", treatment: "", pretreatment_instructions: "" });
  } else {
    return;
  }

  markDirty();
  rerenderPlan();

  // Jump straight into editing the new item
  if (action === "add-concern") {
    const f = panel.querySelector(`.pe-field[data-pf="description"][data-ci="${plan.concerns.length - 1}"]`);
    if (f) startPlanEdit(f);
  }
  if (action === "add-step") {
    const f = panel.querySelector(`.pe-field[data-pf="date"][data-ti="${plan.timeline.length - 1}"]`);
    if (f) startPlanEdit(f);
  }
}

// The patient's appointments (for "starts after the last …"), read once per set of notes
function patientVisits() {
  if (!current || !current.data) return Promise.resolve([]);
  if (current.visitsJob) return current.visitsJob;
  const d = current.data;
  current.visitsJob = fetchPreconsult({
    id: String(d["Patient Doc ID"] || ""), pttId: String(d["Patient ID"] || ""),
    name: String(d["Patient Name"] || ""), firstName: "", lastName: "", mergedIds: [],
  })
    .then((res) => (res && res.found ? visitsFrom(res.data) : []))
    .catch((err) => { console.warn("Visit history not loaded:", err); return []; });
  return current.visitsJob;
}
// The clinic's appointment services (System configuration → Treatment plans)
let svcJob = null;
function clinicServices() {
  if (!svcJob) svcJob = getPlanSettings().then((s) => s.services.filter((r) => !r.notTreatment).map((r) => r.service)).catch(() => []);
  return svcJob;
}

// How often for one treatment in a concern: the same control as the master plan, plus when it starts
function editFrequency(ci, si) {
  const c = current && current.plan && current.plan.concerns[ci];
  if (!c) return;
  const s = schedulesOf(c)[si] || {};
  const name = treatmentLines(c)[si] || c.concern_category || "This treatment";
  const was = String(c.frequency_interval || "").split(/\n+/)[si] || "";
  const set = Array.isArray(c.schedules) && c.schedules[si];
  const hasAfter = !!(s.after_n && s.after_service);
  const first = String(current.data["Patient Name"] || "").split(" ")[0] || "The patient";
  const seg = (nm, items, on) => items.map(([v, l]) =>
    `<label class="fe-seg-btn"><input type="radio" name="${nm}" value="${v}"${v === on ? " checked" : ""} /><span>${l}</span></label>`).join("");
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog pe-freq-dlg";
  dlg.innerHTML = `
    <form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>How often</h3><p>${escapeHtml(name)}</p></div>
      ${freqHtml({ pattern: s.pattern, sessions: s.sessions, intervalWeeks: s.interval_weeks, intervalUnit: s.interval_unit })}
      <div class="pe-after">
        <span class="lh-label">When it starts</span>
        <div class="fe-seg">${seg("startmode", [["plan", "As planned"], ["after", "After another treatment"]], hasAfter ? "after" : "plan")}</div>
        <div class="pe-start" data-role="startline"${hasAfter ? " hidden" : ""}>
          <div class="pe-start-row">
            <span>First one in</span>
            <input class="fe-input pe-start-m" name="start_month" type="month" min="${thisMonth()}"
              value="${escapeHtml(s.start_month || "")}" placeholder="2027-05" aria-label="Month the first one is due" />
            <button type="button" class="lh-btn is-quiet" data-start="">Clear</button>
          </div>
          <div class="fq-quick" data-role="startquick"></div>
        </div>
        <div class="pe-after-line" data-role="afterline"${hasAfter ? "" : " hidden"}>
          <span>Start</span>
          <input class="fe-input pe-after-n" name="after_n" type="number" min="1" max="520" step="1" inputmode="numeric"
            value="${escapeHtml(String(s.after_n || 6))}" aria-label="How many" />
          <span class="fe-seg">${seg("after_unit", [["w", "Weeks"], ["m", "Months"]], s.after_unit === "w" ? "w" : "m")}</span>
          <span>after the last</span>
          <input class="fe-input pe-after-svc" name="after_service" list="pe-after-list" maxlength="150" autocomplete="off"
            value="${escapeHtml(s.after_service || "")}" placeholder="e.g. Ulthera" aria-label="Which treatment" />
          <datalist id="pe-after-list"></datalist>
        </div>
        <p class="pe-after-hint" data-role="afterhint" hidden></p>
      </div>
      <label class="lh-field"><span class="lh-label">Note (optional)</span>
        <input name="note" maxlength="200" value="${escapeHtml(s.note || "")}" placeholder="e.g. Start after summer" /></label>
      ${was && was !== "—" && !set ? `<p class="fe-note">Recorded as: “${escapeHtml(was)}”</p>` : ""}
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Done</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
  const form = dlg.querySelector("form");
  const f = form.elements;
  const freq = mountFreq(dlg);
  const err = dlg.querySelector(".lh-error");
  const today = dateKeyOf(new Date());
  let visits = [];

  // The check underneath: her last one, and when the first of this treatment will be due
  // As planned: the month the first one is due, with quick picks (one counts from her last visit for this treatment)
  const nowM = thisMonth();
  const lastDone = () => {
    for (let i = visits.length - 1; i >= 0; i--) {
      if (!visits[i].future && visits[i].services.some((sv) => afterMatch(sv, name))) return visits[i].dateKey;
    }
    return "";
  };
  const syncStart = (hint) => {
    const m = f.start_month.value;
    const v = freq.read();
    const unit = v.intervalUnit === "m" ? "m" : "w";
    const every = v.pattern === "once" ? 0 : countOf(v.intervalWeeks, v.intervalUnit);
    const last = every ? lastDone() : "";
    const fromLast = last ? fromAnchor(last, every, unit) : "";
    const picks = [[addMonths(nowM, 1), "Next month"], [addMonths(nowM, 3), "In 3 mths"],
      [addMonths(nowM, 6), "In 6 mths"], [addMonths(nowM, 12), "In 12 mths"]];
    if (fromLast) {
      picks.push([fromLast < nowM ? nowM : fromLast, `${every} ${unit === "m" ? "mth" : "wk"}${every === 1 ? "" : "s"} after the last one (${
        dayLabel(last)})${fromLast < nowM ? " · due now" : ""}`]);
    }
    dlg.querySelector('[data-role="startquick"]').innerHTML = picks.map(([k, l]) =>
      `<button type="button" class="fq-chip${k === m ? " is-on" : ""}" data-start="${k}">${escapeHtml(l)}</button>`).join("");
    hint.textContent = m ? `${first}'s first ${name} is due in ${monthLabel(m)}. The suggested timeline moves it there, and any later ones keep the same gaps.`
      : last ? `${first}'s last ${name} was ${dayLabel(last)}. Choose a month, or plan it from her last one. With no month, the timeline stays as the conversation had it.`
      : "No month chosen: the suggested timeline stays as the conversation had it.";
    hint.hidden = false;
  };

  const syncAfter = () => {
    const on = f.startmode.value === "after";
    dlg.querySelector('[data-role="afterline"]').hidden = !on;
    dlg.querySelector('[data-role="startline"]').hidden = on;
    const hint = dlg.querySelector('[data-role="afterhint"]');
    if (!on) { syncStart(hint); return; }
    const svc = f.after_service.value.trim();
    const n = parseInt(f.after_n.value, 10) || 0;
    if (!svc || !n) { hint.hidden = true; return; }
    const unit = f.after_unit.value === "w" ? "w" : "m";
    const last = lastVisitOf(visits, svc);
    const inPlan = !last && current.plan.concerns.some((x) => treatmentLines(x).some((t) => afterMatch(t, svc)));
    hint.textContent = last
      ? `${first}'s last ${svc} ${last > today ? `is booked for ${dayLabel(last)}` : `was ${dayLabel(last)}`}, so the first ${name} is due ${monthLabel(fromAnchor(last, n, unit))}.`
      : inPlan ? `${svc} isn't done or booked yet. The first ${name} is counted from when ${svc} is planned.`
      : `No ${svc} in ${first}'s appointments yet. ${name} is planned once one is done or booked.`;
    hint.hidden = false;
  };
  form.addEventListener("input", syncAfter);
  form.addEventListener("change", syncAfter);
  dlg.addEventListener("click", (e) => {
    const b = e.target.closest("[data-start]");
    if (!b) return;
    f.start_month.value = b.dataset.start;
    syncAfter();
  });

  // Suggestions: what this patient has had (newest first, with the date), then the clinic's services
  Promise.all([patientVisits(), clinicServices()]).then(([v, svcs]) => {
    visits = v;
    if (!dlg.isConnected) return;
    const seen = new Set();
    const opts = [];
    for (let i = v.length - 1; i >= 0; i--) v[i].services.forEach((sv) => {
      const k = serviceKey(sv);
      if (seen.has(k)) return;
      seen.add(k);
      opts.push(`<option value="${escapeHtml(sv)}">${escapeHtml(`Last ${dayLabel(v[i].dateKey)}`)}</option>`);
    });
    svcs.forEach((sv) => { const k = serviceKey(sv); if (!seen.has(k)) { seen.add(k); opts.push(`<option value="${escapeHtml(sv)}"></option>`); } });
    dlg.querySelector("#pe-after-list").innerHTML = opts.join("");
    syncAfter();
  });
  syncAfter();

  dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const fail = (t) => { err.textContent = t; err.hidden = false; };
    const v = freq.read();
    if (v.pattern === "course" && !v.sessions) { fail("Enter how many sessions the course has."); return; }
    const after = f.startmode.value === "after";
    const an = parseInt(f.after_n.value, 10);
    const asvc = f.after_service.value.trim();
    if (after && (!(an >= 1) || !asvc)) { fail("Enter how long after, and which treatment."); return; }
    // A month already saved can stay, even once it's passed; a new one is this month or later
    const sm = after ? "" : f.start_month.value.trim();
    if (sm && (!/^\d{4}-\d{2}$/.test(sm) || (sm < thisMonth() && sm !== (s.start_month || "")))) {
      fail("Choose this month or a later one.");
      return;
    }
    setSchedule(c, si, {
      pattern: v.pattern, sessions: v.sessions, interval_weeks: v.intervalWeeks, interval_unit: v.intervalUnit,
      note: f.note.value,
      start_month: sm,
      after_n: after ? an : 0, after_unit: after ? (f.after_unit.value === "w" ? "w" : "m") : "", after_service: after ? asvc : "",
    });
    // First one in: the suggested timeline follows (no month: back to where the conversation had it)
    const moved = applyStartMonth(current.plan, ci, si);
    markDirty();
    rerenderPlan();
    dlg.close();
    if (moved) showToast(`${moved} Save to keep it.`);
  });
}

// NEW vs UPDATE: categories this patient already had a plan for in EARLIER consultations
async function loadPriorCategories() {
  if (!current || !current.plan) return;
  const id = current.id;
  const d = current.data;
  const thisDate = parseRecordDate(d["Record Date and Time"]);

  try {
    const records = await fetchTranscriptRecords({
      id: String(d["Patient Doc ID"] || ""), pttId: String(d["Patient ID"] || ""),
      name: String(d["Patient Name"] || ""), firstName: "", lastName: "",
    });
    if (!current || current.id !== id) return;

    const cats = new Set();
    records.forEach((r) => {
      if (r.id === id) return;
      if (thisDate && r.date && r.date >= thisDate) return; // only consultations before this one
      priorCategories(r.soap).forEach((c) => cats.add(catKey(c)));
    });
    current.priorCats = cats;
    rerenderPlan();
  } catch (err) {
    console.warn("Couldn't work out NEW / UPDATE badges:", err);
  }
}

/* ===================== Treatment Info to Email ===================== */

function rerenderEmail() {
  const card = panel.querySelector("[data-email-card]");
  if (card && current) {
    card.innerHTML = emailCardHtml(current.emailItems || [], current.data["Treatment Emails Sent"], emailTimelineSteps());
  }
  setupCards();
}

function draftEmail() {
  if (!current || !current.data) return;
  const tx = panel.querySelector('[data-em-part="tx"]');
  const tl = panel.querySelector('[data-em-part="tl"]');
  const picked = !tx || tx.checked
    ? [...panel.querySelectorAll("[data-em-check]:checked")].map((cb) => (current.emailItems || [])[Number(cb.dataset.emCheck)]).filter(Boolean)
    : [];
  let timeline = null;
  if (tl && tl.checked) {
    if (current.dirty) { showToast("Save the notes first, so the email has the timeline as saved."); return; }
    timeline = emailTimelineFrom(current.plan);
    if (!timeline.visits.length) timeline = null;
  }
  if (!picked.length && !timeline) { showToast("Tick a treatment or the suggested timeline"); return; }

  const id = current.id;
  // Its own tab, so staff can carry on here while it sends. Pop-ups blocked: the overlay as before.
  if (openEmailInTab({ items: picked, timeline, recordId: id })) return;
  openEmailComposer({
    items: picked,
    timeline,
    recordId: id,
    record: current.data,
    staff,
    onSent: (entry) => {
      if (!current || current.id !== id) return;
      const log = Array.isArray(current.data["Treatment Emails Sent"]) ? current.data["Treatment Emails Sent"] : [];
      current.data["Treatment Emails Sent"] = [...log, entry];
      rerenderEmail();
    },
  });
}

/* ===================== Regenerate notes ===================== */

function showBusy(title, detail) {
  hideBusy();
  panel.insertAdjacentHTML("beforeend", `
    <div class="sp-busy" role="status">
      <div class="spinner"></div>
      <strong>${escapeHtml(title)}</strong>
      <span>${escapeHtml(detail || "")}</span>
    </div>`);
}

function hideBusy() {
  const el = panel.querySelector(".sp-busy");
  if (el) el.remove();
}

async function regenerate() {
  if (!current || !current.data || current.regenWait) return;
  const ok = await confirmDialog({
    title: "Regenerate the notes?",
    message: "Gemini will write the notes again from the transcript and replace them with a new Draft.\n\n" +
      "The current version is kept, so you can restore it if you prefer it." +
      (hasUnsavedNotes() ? "\n\nYour unsaved edits will be lost." : ""),
    confirmLabel: "Regenerate",
    tone: hasUnsavedNotes() ? "warning" : "info",
  });
  if (!ok) return;

  runRegenerate(current.id, "Regenerating the notes…");
}

const REGEN_ERRORS = {
  REVIEWED: "Reviewed notes can't be regenerated. Save as Draft first if you really need to.",
  NO_TRANSCRIPT: "There's no transcript saved for this record, so it can't be regenerated.",
  BUSY: "These notes are already being regenerated. Please wait a moment.",
  MERGED: "These notes were joined to another set of notes. Open those notes and regenerate them there.",
  FORBIDDEN: "You don't have access to regenerate notes.",
  GEMINI_FAILED: "Gemini couldn't write the notes just now. Please try again in a minute.",
  NOT_FOUND: "This record no longer exists.",
  UNAUTHORIZED: "Your session has expired. Please log in again.",
  CHANGED: "Someone saved or signed off these notes while they were being rewritten, so nothing was replaced. Press Regenerate again if you still want new notes.",
};

function notifySaved(id) {
  try {
    const ch = new BroadcastChannel("dm-notes");
    ch.postMessage({ type: "notes-saved", id, status: "draft" });
    ch.close();
  } catch { /* the badge updates on the next reload */ }
}

/* ===================== Regenerate: on the server, without anyone waiting ===================== */
// Apps Script marks the record "Regen State": running → done (the new notes are saved) or failed ("Regen Error").
// This panel follows the record live, so staff can keep working, minimise the notes or close the tab.
const REGEN_MAX_MS = 7 * 60000;   // Apps Script stops a request at about 6 minutes
let regenUnsub = null, regenTimer = 0;

function stopRegenWatch() {
  if (regenUnsub) { regenUnsub(); regenUnsub = null; }
  clearTimeout(regenTimer);
}

function runRegenerate(id) {
  if (!current || current.id !== id || current.regenWait) return;
  current.dirty = false;   // they agreed to lose unsaved edits
  current.regenError = null;
  current.regenWait = { at: Date.now() };
  drawRegenBanner();
  watchRegen(id);
  callApi({ action: "regenerateSoap", recordId: id })
    .then(() => { if (current && current.id === id && current.regenWait) finishRegen(id, null); })
    .catch((err) => {
      console.error("Regenerate failed:", err.code || "(no code)", err);
      // Already running (another tab), or no clear answer (the connection dropped): the record is still followed
      if (err.code === "BUSY" || (!REGEN_ERRORS[err.code] && err.code !== "SERVER_ERROR")) return;
      finishRegen(id, { code: err.code, detail: String(err.detail || ""),
        msg: REGEN_ERRORS[err.code] || "Something went wrong on the server. Press Try again." });
    });
}

// Follows the record until the new notes are saved, or it says why not
function watchRegen(id, startedAt = Date.now()) {
  stopRegenWatch();
  const d0 = (current && current.data) || {};
  const was = { regen: String(d0["Last Regenerated"] || ""), ended: String(d0["Regen Ended"] || "") };
  regenUnsub = onSnapshot(doc(db, "appointment_transcripts", id), (snap) => {
    if (!current || current.id !== id || !current.regenWait) { stopRegenWatch(); return; }
    if (!snap.exists()) return;
    const d = snap.data();
    if (d["Regen State"] === "running") {   // still going: show which step it's on
      const step = String(d["Regen Step"] || "write");
      if (current.regenWait.step !== step) { current.regenWait.step = step; drawRegenBanner(); }
      return;
    }
    if (String(d["Last Regenerated"] || "") !== was.regen) { finishRegen(id, null); return; }
    if (d["Regen State"] === "failed" && String(d["Regen Ended"] || "") !== was.ended) {
      const code = String(d["Regen Code"] || "");
      finishRegen(id, { code, detail: String(d["Regen Error"] || ""),
        msg: REGEN_ERRORS[code] || "Couldn't rewrite the notes." });
    }
  }, (err) => console.warn("Not following the rewrite:", err));
  const left = Math.max(5000, REGEN_MAX_MS - (Date.now() - startedAt));
  regenTimer = setTimeout(() => finishRegen(id, { code: "TIMEOUT", detail: "",
    msg: "This took longer than Apps Script allows, so it stopped. Press Try again." }), left);
}

async function finishRegen(id, error) {
  if (!current || current.id !== id || !current.regenWait) return;
  stopRegenWatch();
  current.regenWait = null;
  if (error) {
    current.regenError = { ...error, at: new Date().toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) };
    drawRegenBanner();
    showToast(error.msg);
    return;
  }
  current.dirty = false;
  await load(id);   // the new notes
  showToast("Notes rewritten. Check them, then save.");
  notifySaved(id);   // the patient's page updates its Summary badge
}

// The strip at the top: rewriting (with the time and step), or why the last Regenerate didn't work.
// Nothing else on the page is redrawn.
let regenTick = 0;
function drawRegenBanner() {
  if (!panel || !current || !current.data) return;
  const waiting = !!current.regenWait;
  const box = panel.querySelector('[data-role="regen"]');
  if (box) box.innerHTML = regenBannerHtml();
  const none = panel.querySelector('[data-role="nonotes"]');
  if (none) none.hidden = !!(waiting || current.regenError);
  const grid = panel.querySelector(".sp-grid");
  if (grid) grid.classList.toggle("is-regen", waiting);   // faded: these are about to be replaced
  panel.querySelectorAll('[data-sp="regenerate"]').forEach((b) => { b.disabled = waiting; });
  const fb = panel.querySelector('.sp-foot [data-sp="regenerate"]');
  if (fb) fb.innerHTML = waiting ? `${ICONS.regen}Regenerating… ${regenClock(current.regenWait.at)}` : `${ICONS.regen}Regenerate`;
  clearInterval(regenTick);
  if (waiting) regenTick = setInterval(tickRegen, 1000);
  updateTab();
  if (mode === "page" && !document.body.classList.contains("is-consult")) {
    const reviewed = /^reviewed$/i.test(String(current.data.Status || ""));
    setStateTab(waiting ? "writing" : reviewed ? "notesReviewed" : "notesDraft",
      { patient: current.data["Patient Name"] || "Patient" });
  }
}

// Every second while it runs: the time on the strip and the button (stops by itself when it's done or closed)
function tickRegen() {
  if (!panel || !panel.isConnected || !current || !current.regenWait) { clearInterval(regenTick); return; }
  const at = current.regenWait.at;
  const t = panel.querySelector('[data-role="regen-time"]');
  if (t) t.textContent = regenClock(at);
  const n = panel.querySelector('[data-role="regen-note"]');
  if (n) n.textContent = regenNote(at);
  const fb = panel.querySelector('.sp-foot [data-sp="regenerate"]');
  if (fb) fb.innerHTML = `${ICONS.regen}Regenerating… ${regenClock(at)}`;
}

// 0:42
function regenClock(at) {
  const s = Math.max(0, Math.round((Date.now() - (at || Date.now())) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function regenNote(at) {
  return Date.now() - (at || Date.now()) < 120000
    ? "Usually 30 seconds to 2 minutes. Keep working, minimise this or close the tab: the new notes are saved by themselves."
    : "Taking longer than usual. It can run for up to 6 minutes. You can leave this and come back: the notes are saved by themselves.";
}

function regenBannerHtml() {
  const w = current.regenWait;
  if (w) {
    const now = w.step === "save" ? 2 : 1;   // reading the transcript is done as soon as it starts
    const steps = ["Reading the transcript",
      w.step === "claude" ? "Writing the notes (Gemini didn't finish, so Claude is writing them)" : "Writing the notes", "Saving them"];
    return `<div class="sp-banner info sp-regen-wait" role="status"><span class="sp-regen-spin" aria-hidden="true"></span>
      <div class="sp-regen-main">
        <p><strong>Regenerating the notes…</strong><span class="sp-regen-time" data-role="regen-time">${regenClock(w.at)}</span></p>
        <ol class="sp-regen-steps">${steps.map((t, i) =>
          `<li class="${i < now ? "is-done" : i === now ? "is-now" : ""}">${i < now ? "✓ " : ""}${escapeHtml(t)}</li>`).join("")}</ol>
        <p class="sp-regen-note" data-role="regen-note">${escapeHtml(regenNote(w.at))}</p>
      </div></div>`;
  }
  const e = current.regenError;
  if (!e) return "";
  return `<div class="sp-banner warn" role="alert"><strong>Regenerate didn't work (${escapeHtml(e.at)}).</strong>
    ${escapeHtml(e.msg)}${e.code || e.detail ? ` <small class="muted">${escapeHtml([e.code, e.detail].filter(Boolean).join(" · "))}</small>` : ""}
    <button type="button" class="sp-link" data-sp="regenerate">Try again</button></div>`;
}
async function undoRegenerate() {
  if (!current || !current.data) return;
  const prev = current.data["Previous Gemini SOAP"];
  if (!prev) return;
  if (!(await confirmDialog({
    title: "Restore the previous version?",
    message: "The regenerated notes will be replaced by the version from before you regenerated.",
    confirmLabel: "Restore",
    tone: "info",
  }))) return;

  const user = auth.currentUser;
  if (!user || !staff) { showToast("Please log in again."); return; }

  const id = current.id;
  try {
    await updateDoc(doc(db, "appointment_transcripts", id), {
      "Gemini SOAP": prev,
      "Status": "Draft",
      "Last Saved": stamp(new Date()),
      "Last Saved By": staff.name,
      "Last Saved By Uid": user.uid,
    });
    current.dirty = false;
    await load(id);
    showToast("Previous version restored");
  } catch (err) {
    console.error("Restore failed:", err);
    showToast(err.code === "permission-denied"
      ? "You don't have permission to change these notes."
      : "Couldn't restore. Please try again.");
  }
}
/* ===================== Fix transcript ===================== */
// Move part of a recording to another patient, or leave out lines that aren't needed (fix-transcript.js).
// Apps Script checks who's allowed as well. The button only shows when it would work.

function canFixTranscript(d) {
  if (/^reviewed$/i.test(String(d.Status || "")) || String(d.Source || "") !== "Dashboard recording") return false;
  if (d["Merged Into"] || /^merged$|processing/i.test(String(d.Status || ""))) return false;
  if (!String(d["Full Raw Transcript"] || "").trim()) return false;
  const uid = auth.currentUser ? auth.currentUser.uid : "";
  if (uid && (d["Staff Uid"] === uid || d["Created By Uid"] === uid)) return true;
  const role = String((staff && (staff.role || staff.staffRole)) || "");
  const perms = staff && Array.isArray(staff.perms) ? staff.perms : [];
  return /^admin$/i.test(role) || perms.includes("consult.delete");
}

// What was done to this transcript, and where moved notes came from
function fixBannerHtml(d) {
  const out = [];
  const fixes = Array.isArray(d["Transcript Fixes"]) ? d["Transcript Fixes"] : [];
  const f = fixes[fixes.length - 1];
  if (f) {
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const bits = [
      f.moved ? `${plural(f.moved, "line")} moved to ${f.toPatientName || "another patient"}` : "",
      f.dropped ? `${plural(f.dropped, "line")} left out as not needed` : "",
    ].filter(Boolean).join(", ");
    const reason = String(f.reason || "").replace(/[.\s]+$/, "");
    out.push(`<p class="sp-banner info">Transcript fixed${f.at ? ` ${escapeHtml(stamp(new Date(f.at)))}` : ""}${
      f.by ? ` by ${escapeHtml(f.by)}` : ""}${bits ? `: ${escapeHtml(bits)}` : ""}.${reason ? ` Reason: ${escapeHtml(reason)}.` : ""}${
      f.moved && f.toRecordId ? ` <button type="button" class="sp-link" data-sp="open-split" data-id="${escapeHtml(f.toRecordId)}">Open ${
        escapeHtml(f.toPatientName || "their")}'s notes</button>` : ""}</p>`);
  }
  if (d["Split From"]) {
    out.push(`<p class="sp-banner info">These notes came from part of ${escapeHtml(d["Split From Patient"] || "another patient")}'s recording${
      d["Split By"] ? `, moved by ${escapeHtml(d["Split By"])}` : ""}. The audio stays with that recording.</p>`);
  }
  return out.join("");
}

// callApi throws on ok:false. The Fix transcript window wants a reply with a plain message instead.
const FIX_ERRORS = {
  UNAUTHORIZED: "Your session has expired. Please log in again.",
  FORBIDDEN: "You don't have access to fix transcripts.",
  BAD_REQUEST: "This record can't be fixed here.",
};
async function fixApi(action, body) {
  try { return await callApi({ action, ...body }); }
  catch (err) {
    console.error("Fix transcript call failed:", err.code || "(no code)", err);
    if (FIX_ERRORS[err.code]) return { ok: false, problem: FIX_ERRORS[err.code] };
    return { ok: false, problem: body && body.op === "save"
      ? "No reply from the server. Close this, reopen the notes and check whether they changed before trying again."
      : "Couldn't reach the server. Try again." };
  }
}

async function fixTranscript() {
  if (!current || !current.data) return;
  if (hasUnsavedNotes() && !(await confirmDialog({
    title: "Discard unsaved changes?",
    message: "Fixing the transcript writes the notes again, so your unsaved edits will be lost.",
    confirmLabel: "Discard and continue",
    tone: "warning",
  }))) return;
  const id = current.id;
  openFixTranscript({
    recordId: id,
    api: fixApi,
    onDone: async (res) => {
      if (!current || current.id !== id) return;
      current.dirty = false;
      await load(id);
      updateTab();
      showToast(res.moved ? `Transcript split. ${res.toPatientName}'s notes are written.` : "Transcript fixed. The notes were written again.");
      try {
        const ch = new BroadcastChannel("dm-notes");
        ch.postMessage({ type: "notes-saved", id, status: "draft" });
        ch.close();
      } catch { /* the badge updates on the next reload */ }
      // The patient page shows the new notes for both patients
      if (location.hash.startsWith("#/patient/")) window.dispatchEvent(new HashChangeEvent("hashchange"));
    },
    onOpenRecord: (rid) => showSoapPanel(rid, { mode: "open" }),
  });
}
/* ===================== Edit transcript ===================== */
// The clinician who recorded it (or an Admin). Apps Script checks this again and rebuilds the speaker formatting.

function canEditTranscript(d) {
  if (/^reviewed$/i.test(String(d.Status || "")) || d["Merged Into"] || /^merged$|processing/i.test(String(d.Status || ""))) return false;
  if (!String(d["Full Raw Transcript"] || "").trim()) return false;
  const uid = auth.currentUser ? auth.currentUser.uid : "";
  if (uid && (d["Staff Uid"] === uid || d["Created By Uid"] === uid)) return true;
  const nm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (!d["Staff Uid"] && staff && nm(staff.name) && nm(staff.name) === nm(d["Staff Name"])) return true;
  return /^admin$/i.test(String((staff && (staff.role || staff.staffRole)) || ""));
}

const TX_EDIT_ERRORS = {
  UNAUTHORIZED: "Your session has expired. Please log in again.",
  FORBIDDEN: "You don't have access to edit transcripts.",
  NOT_FOUND: "This record no longer exists.",
  BAD_REQUEST: "The server hasn't been updated yet. In Apps Script, deploy a new version.",
  INVALID_PIN: "The server hasn't been updated yet. In Apps Script, deploy a new version.",
};

function editTranscript() {
  if (!current || !current.data) return;
  const d = current.data;
  const id = current.id;
  const raw = String(d["Full Raw Transcript"] || "");
  const plain = !/<\w/.test(raw);
  const speakers = plain ? [] : transcriptSpeakers(raw);
  const original = String(d["Original Raw Transcript"] || "");
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog sp-tx-dlg";
  dlg.innerHTML = `<form class="lh-form" novalidate>
    <div class="lh-dialog-head"><h3>Edit transcript</h3>
      <p>${plain ? "Fix any words that were heard wrongly."
        : "Fix any words that were heard wrongly, or who said them. Each turn starts with who's speaking, like <b>Patient:</b>. A line without a name joins the turn above."}</p></div>
    ${speakers.length ? `<p class="sp-tx-who">Speakers: ${speakers.map((s) => `<code>${escapeHtml(s)}:</code>`).join(" ")}</p>` : ""}
    <textarea class="fe-input sp-tx-text" name="text" spellcheck="true" aria-label="Transcript">${escapeHtml(transcriptToText(raw))}</textarea>
    <label class="lh-field"><span class="lh-label">What you changed (optional)</span>
      <input name="note" maxlength="300" placeholder="e.g. Fixed product names" /></label>
    <p class="fe-note">The first version is always kept. The notes only change if you choose <strong>Save and rewrite the notes</strong>.</p>
    <p class="lh-error" role="alert" hidden></p>
    <div class="lh-actions">
      ${original ? '<button type="button" class="lh-btn is-quiet" data-act="original">Start again from the original</button><span style="flex:1"></span>' : ""}
      <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
      <button type="button" class="lh-btn" data-act="save">Save transcript</button>
      <button type="button" class="lh-btn is-primary" data-act="rewrite">Save and rewrite the notes</button>
    </div></form>`;
  document.body.appendChild(dlg);
  const ta = dlg.querySelector("textarea");
  const err = dlg.querySelector(".lh-error");
  const startText = ta.value;
  let busy = false;
  dlg.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.addEventListener("submit", (e) => e.preventDefault());

  dlg.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || busy) return;
    const act = b.dataset.act;
    if (act === "original") {
      if (!(await confirmDialog({
        title: "Start again from the original?",
        message: "The text here is replaced with the transcript as it was first recorded. Nothing is saved until you press Save.",
        confirmLabel: "Use the original", tone: "warning",
      }))) return;
      ta.value = transcriptToText(original);
      return;
    }
    if (act === "cancel") {
      if (ta.value !== startText && !(await confirmDialog({
        title: "Close without saving?", message: "Your changes to the transcript haven't been saved.",
        confirmLabel: "Close without saving", tone: "warning",
      }))) return;
      dlg.close();
      return;
    }
    const rewrite = act === "rewrite";
    if (!ta.value.trim()) { err.textContent = "The transcript can't be empty."; err.hidden = false; return; }
    if (rewrite && hasUnsavedNotes() && !(await confirmDialog({
      title: "Discard unsaved changes?",
      message: "Rewriting replaces the notes, so your unsaved edits to them will be lost.",
      confirmLabel: "Discard and rewrite", tone: "warning",
    }))) return;

    busy = true;
    err.hidden = true;
    const buttons = dlg.querySelectorAll("button");
    buttons.forEach((x) => { x.disabled = true; });
    const label = b.textContent;
    b.textContent = "Saving…";
    try {
      // Only the transcript here (quick). Rewriting the notes runs afterwards, with the Regenerate overlay.
      const res = await callApi({
        action: "editTranscript", recordId: id, text: ta.value,
        note: dlg.querySelector('[name="note"]').value, base: String(d["Transcript Edited At"] || ""), rewrite: false,
      });
      if (res.problem) throw new Error(res.problem);
      busy = false;
      dlg.close();
      if (!current || current.id !== id) return;
      if (res.unchanged && !rewrite) { showToast("Nothing was changed."); return; }
      if (rewrite) {
        current.dirty = false;   // they agreed above to lose unsaved edits
        runRegenerate(id, res.unchanged ? "Rewriting the notes…" : "Transcript saved. Rewriting the notes…");
      } else {
        // Only the transcript changes: any unsaved edits to the notes stay as they are
        Object.assign(current.data, {
          "Full Raw Transcript": res.html, "Transcript Edited At": res.editedAt,
          "Transcript Edited By": (staff && staff.name) || "",
          "Original Raw Transcript": current.data["Original Raw Transcript"] || raw,
        });
        const rb = panel.querySelector(".sp-raw-body");
        if (rb) rb.innerHTML = transcriptHtml(res.html, escapeHtml);
        showToast("Transcript saved. Press Regenerate to write the notes again from it.");
      }
    } catch (ex) {
      console.error("Edit transcript failed:", ex.code || "(no code)", ex);
      busy = false;
      buttons.forEach((x) => { x.disabled = false; });
      b.textContent = label;
      err.textContent = TX_EDIT_ERRORS[ex.code] || ex.message || "Couldn't save the transcript. Try again.";
      err.hidden = false;
    }
  });
  dlg.showModal();
  ta.focus();
  ta.setSelectionRange(0, 0);
}

/* ===================== Update plan from notes ===================== */
// Treatments the clinical notes recommend that the plan doesn't have. Only adds; nothing is saved until Save.

const PFN_ERRORS = {
  UNAUTHORIZED: "Your session has expired. Please log in again.",
  FORBIDDEN: "You don't have access to change consultation notes.",
  BAD_REQUEST: "The server hasn't been updated yet. In Apps Script, deploy a new version.",
  INVALID_PIN: "The server hasn't been updated yet. In Apps Script, deploy a new version.",
};

async function planFromNotes(btn) {
  if (!current || !current.plan) return;
  panel.querySelectorAll("textarea.pe-input").forEach(commitPlanEdit);   // include an edit still in progress
  const val = (k) => {
    const ta = panel.querySelector(`textarea[data-key="${k}"]`);
    return (ta ? ta.value : String(current.original[k] || "")).trim();
  };
  const notes = val("clinical");
  if (notes.length < 20) { showToast("Write the clinical notes first."); return; }

  const id = current.id;
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = "Reading the notes…";
  let res;
  try {
    res = await callApi({
      action: "planFromNotes", recordId: id, notes, booking: val("booking"), categories: CATEGORIES,
      plan: current.plan.concerns.map((c) => ({
        category: c.concern_category, area: c.area, treatments: treatmentLines(c), areas: rowAreas(c), frequency: c.frequency_interval,
      })),
    });
  } catch (err) {
    console.error("Update plan from notes failed:", err.code || "(no code)", err);
    showToast(PFN_ERRORS[err.code] || "Couldn't read the notes just now. Try again.");
    return;
  } finally {
    if (btn.isConnected) { btn.disabled = false; btn.innerHTML = label; }
  }
  if (!current || current.id !== id || !current.plan) return;
  if (res.problem) { showToast(res.problem); return; }
  const items = Array.isArray(res.items) ? res.items : [];
  if (!items.length) { showToast("Everything the clinical notes recommend is already in the plan."); return; }
  openPlanSuggestions(items);
}

function openPlanSuggestions(items) {
  const id = current.id;
  const reviewing = current.plan.intent === "reviewing_existing";
  const opts = (cat) => {
    const list = cat && !CATEGORIES.includes(cat) ? [cat, ...CATEGORIES] : CATEGORIES;
    return `<option value=""${cat ? "" : " selected"}>New concern (no category)</option>` +
      list.map((o) => `<option${o === cat ? " selected" : ""}>${escapeHtml(o)}</option>`).join("");
  };
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog pfn-dlg";
  dlg.innerHTML = `<form class="lh-form" novalidate>
    <div class="lh-dialog-head"><h3>Add to the treatment plan?</h3>
      <p>These are in the clinical notes but not in the plan. Tick what to add. Nothing is saved until you press Save.</p></div>
    ${reviewing ? '<p class="fe-note">This consultation was a review of an existing plan. Adding treatments makes it a new plan.</p>' : ""}
    <ul class="pfn-list">${items.map((it, i) => {
      const meta = [it.frequency, it.quote].filter(Boolean).join(" · ");
      return `<li>
        <label class="pfn-row"><input type="checkbox" data-pick="${i}" checked />
          <span><b>${escapeHtml(it.treatment)}</b>${it.area ? ` · ${escapeHtml(it.area)}` : ""}
            ${meta ? `<small>${escapeHtml(meta)}</small>` : ""}
            ${it.comment ? `<small>${escapeHtml(it.comment)}</small>` : ""}
            ${it.evidence ? `<q>${escapeHtml(it.evidence)}</q>` : ""}</span></label>
        <select class="fe-input" data-cat="${i}" aria-label="Concern for ${escapeHtml(it.treatment)}">${opts(it.category)}</select>
      </li>`;
    }).join("")}</ul>
    <div class="lh-actions">
      <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
      <button type="submit" class="lh-btn is-primary">Add to plan</button>
    </div></form>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
  dlg.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!current || current.id !== id || !current.plan) { dlg.close(); return; }
    const added = [], had = [], full = [];
    items.forEach((it, i) => {
      if (!dlg.querySelector(`[data-pick="${i}"]`).checked) return;
      const r = addTreatment(current.plan, { ...it, category: dlg.querySelector(`[data-cat="${i}"]`).value });
      (!r ? full : r.dup ? had : added).push(it.treatment);
    });
    dlg.close();
    if (added.length) { markDirty(); rerenderPlan(); }
    const msg = [
      added.length && `Added ${added.join(", ")}. Check the plan, then Save.`,
      had.length && `${had.join(", ")} ${had.length === 1 ? "was" : "were"} already there.`,
      full.length && `${full.join(", ")} couldn't be added: a plan holds 6 concerns.`,
    ].filter(Boolean).join(" ");
    showToast(msg || "Nothing was added.");
  });
  dlg.showModal();
}

/* ===================== Update email from plan ===================== */

async function emailFromPlan(btn) {
  if (!current || !current.plan) return;
  panel.querySelectorAll("textarea.pe-input").forEach(commitPlanEdit); // include an edit still in progress

  const concerns = current.plan.concerns.filter((c) => String(c.treatment || "").trim());
  if (!concerns.length) { showToast("Add a treatment to the plan first"); return; }

  if (current.emailItems && current.emailItems.length && !(await confirmDialog({
    title: "Update the email list from the plan?",
    message: "The Treatment Info to Email list will be rebuilt from the treatment plan, including any quotes or treatments you've changed.\n\n" +
      "Nothing is saved until you click Save.",
    confirmLabel: "Update list",
    tone: "info",
  }))) return;

  const id = current.id;
  const label = btn.innerHTML;
  btn.disabled = true;
  btn.textContent = "Updating…";

  try {
    const res = await callApi({
      action: "emailFromPlan",
      plan: concerns.map((c) => ({
        category: c.concern_category, area: c.area, treatment: c.treatment,
        frequency: c.frequency_interval, quote: c.quote, comments: c.comments,
      })),
      current: current.emailItems || [],
    });
    if (!current || current.id !== id) return;

    const items = emailItemsFrom({ email: res.items || [] }, "");
    if (!items.length) { showToast("No treatments could be matched from the plan."); return; }

    current.emailItems = items;
    current.emailEdited = true;
    markDirty();

    // Replace just the email card (other unsaved edits stay as they are)
    const html = `<section class="sp-card sp-tone-indigo em-flash" data-email-card data-sec="email">${emailCardHtml(items, current.data["Treatment Emails Sent"], emailTimelineSteps())}</section>`;
    const existing = panel.querySelector("[data-email-card]") ||
      (panel.querySelector('textarea[data-key="email"]') || {}).closest?.(".sp-card");
    if (existing) existing.outerHTML = html;
    setupCards();
    const card = panel.querySelector("[data-email-card]");
    if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });

    showToast("Treatment Info to Email updated. Review it, then Save.");
  } catch (err) {
    console.error("Update email from plan failed:", err.code || "(no code)", err);
    const messages = {
      GEMINI_FAILED: "Gemini couldn't update the list just now. Please try again.",
      UNAUTHORIZED: "Your session has expired. Please log in again.",
    };
    showToast(messages[err.code] || "Couldn't update the email list. Please try again.");
  } finally {
    if (btn.isConnected) { btn.disabled = false; btn.innerHTML = label; }
  }
}

/* ===================== Move & resize ===================== */

const LAYOUT_KEY = "sp-layout"; // size/position only, never patient data
const MIN_W = 380;
const MIN_H = 320;
const DEFAULT_LAYOUT = { docked: true, width: 560, x: 80, y: 90, w: 560, h: 640 };
let layout = loadLayout();
let drag = null;

function loadLayout() {
  try { return { ...DEFAULT_LAYOUT, ...(JSON.parse(localStorage.getItem(LAYOUT_KEY)) || {}) }; }
  catch { return { ...DEFAULT_LAYOUT }; }
}

function saveLayout() {
  try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* ignore */ }
}

const isSmall = () => window.innerWidth < 860;
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

// Keeps the panel usable when the browser window changes size
function fitToViewport() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  layout.width = clamp(layout.width, MIN_W, vw - 80);
  layout.w = clamp(layout.w, MIN_W, vw - 16);
  layout.h = clamp(layout.h, MIN_H, vh - 16);
  layout.x = clamp(layout.x, 120 - layout.w, vw - 120); // at least 120px stays on screen
  layout.y = clamp(layout.y, 8, vh - 56);               // the header is always reachable
}

function applyLayout() {
  if (!panel) return;
  if (mode === "page") {   // part of the page: no position or size of its own
    panel.classList.remove("is-floating");
    const st = panel.style;
    st.left = st.top = st.width = st.height = st.right = st.bottom = "";
    return;
  }
  const floating = !layout.docked && mode !== "max" && !isSmall();
  panel.classList.toggle("is-floating", floating);

  const s = panel.style;
  s.left = s.top = s.width = s.height = s.right = s.bottom = "";
  if (mode !== "max" && !isSmall()) {
    fitToViewport();
    if (floating) {
      Object.assign(s, {
        left: `${layout.x}px`, top: `${layout.y}px`, width: `${layout.w}px`, height: `${layout.h}px`,
        right: "auto", bottom: "auto",
      });
    } else {
      s.width = `${layout.width}px`;
    }
  }

  const btn = panel.querySelector('[data-sp="float"]');
  if (btn) {
    btn.innerHTML = layout.docked ? ICONS.popout : ICONS.dock;
    btn.title = layout.docked ? "Pop out (move anywhere)" : "Dock to the right";
  }
}

function toggleDock() {
  if (isSmall() || mode === "page") return;
  if (mode === "max") setMode("open");
  layout.docked = !layout.docked;
  applyLayout();
  saveLayout();
}

function onPointerDown(e) {
  if (e.button !== 0 || isSmall() || mode === "max" || mode === "page") return;
  const handle = e.target.closest(".sp-rz");
  const head = !handle && e.target.closest(".sp-head");
  if (!handle && !head) return;
  if (head && e.target.closest("button, a, input, select, textarea")) return;
  e.preventDefault();

  // Pulling the header of the docked panel pops it out right where it is
  if (head && layout.docked) {
    const r = panel.getBoundingClientRect();
    Object.assign(layout, {
      docked: false, x: r.left, y: r.top, w: r.width, h: Math.min(r.height, window.innerHeight - 40),
    });
    applyLayout();
  }

  drag = { kind: handle ? handle.dataset.rz : "move", sx: e.clientX, sy: e.clientY, start: { ...layout }, pid: e.pointerId };
  panel.setPointerCapture(e.pointerId);
  document.body.classList.add("sp-dragging");
}

function onPointerMove(e) {
  if (!drag || e.pointerId !== drag.pid) return;
  const dx = e.clientX - drag.sx;
  const dy = e.clientY - drag.sy;
  const st = drag.start;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  if (drag.kind === "move") {
    layout.x = st.x + dx;
    layout.y = st.y + dy;
    panel.classList.toggle("sp-snap", e.clientX > vw - 24); // hint: drop here to dock
  } else if (layout.docked) {
    layout.width = clamp(vw - e.clientX, MIN_W, vw - 80); // docked: only the left edge resizes
  } else {
    const k = drag.kind;
    if (k.includes("r")) layout.w = clamp(st.w + dx, MIN_W, vw - st.x - 8);
    if (k.includes("b")) layout.h = clamp(st.h + dy, MIN_H, vh - st.y - 8);
    if (k.includes("l")) { const w = clamp(st.w - dx, MIN_W, st.x + st.w - 8); layout.x = st.x + st.w - w; layout.w = w; }
    if (k.includes("t")) { const h = clamp(st.h - dy, MIN_H, st.y + st.h - 8); layout.y = st.y + st.h - h; layout.h = h; }
  }
  applyLayout();
}

function onPointerUp(e) {
  if (!drag || e.pointerId !== drag.pid) return;
  if (drag.kind === "move" && e.clientX > window.innerWidth - 24) layout.docked = true; // dropped on the right edge
  panel.classList.remove("sp-snap");
  try { panel.releasePointerCapture(drag.pid); } catch { /* already released */ }
  drag = null;
  document.body.classList.remove("sp-dragging");
  applyLayout();
  saveLayout();
}
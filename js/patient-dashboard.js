import { getPatient, updatePatient, patientIds, formatMedicare, formatMedicareExpiry, medicareExpired, medicareLooksRight } from "./patients.js";
import { fetchDayAppointments, fetchPreconsult } from "./appointments.js";
import { mountOpportunities } from './patient-opportunities.js';
import { fetchOpenReminders, completeReminder } from "./reminders.js";
import { openReminderDialog } from "./reminder-dialog.js";
import { mountPersonalNotes } from "./personal-notes-view.js";
import { skincareSectionHtml, mountSkincare } from "./skincare-view.js";
import { recordsSectionHtml, mountRecords } from "./records-view.js";
import { formRecordsSectionHtml, mountFormRecords } from "./form-records.js";
import { setRecordingPatient } from "./recording-bar.js";
import { historySectionHtml, mountHistory, txShort } from "./history-view.js";
import { latestMerge, undoMerge } from "./merge-patients.js";
import { confirmDialog, alertDialog } from "./dialog.js";
import { deleteDraft, announceDraft } from "./record-drafts.js";

import {
  billingRxSectionHtml, mountBillingRx, injectableReferralSectionHtml, interestsCommsSectionHtml, fetchBillingAndRx,
} from "./billing-rx-view.js";
import {
  clinicalHistorySectionHtml, mountClinicalHistory, renderClinicalHistory, renderClinicalHistoryError,
} from "./clinical-history-view.js";
import { patientTasksSectionHtml, mountPatientTasks } from "./patient-tasks.js";
import {
  fetchTranscriptRecords, socialHistoryEntries, toBullets, allTreatmentPlans,
  parseTimeline, extractSection,
} from "./transcripts.js";
import {
  readSidecar, planFromSidecar, planFromText, canonicalCategory,
  treatmentLines, rowAreas, scheduleLabels, schedulesOf, quoteRows, quoteShown,
} from "./plan-editor.js";
import { createPlanOverview } from "./plan-overview.js";
import { socialHistoryBodyHtml } from "./social-history-format.js";
import { monthKey, monthLabel } from "./master-plan-api.js";
import { CONCERN_COLOURS } from "./plan-api.js";
import { openPlanReview } from "./master-plan-review.js";
import {
  escapeHtml, getInitials, hueFromString, formatDobLong, calcAge,
  formatMobile, toTelHref, toDateKey, showToast, formatUpdated,
  parseDateKey, formatShortDate,
} from "./utils.js";
import { listSubmissionsForPatient } from "./form-submissions.js";
import { showSoapPanel } from "./soap-panel.js";
import { fetchPatientRecords } from "./records.js";
import { openTaskPanel, statusPillHtml } from "./task-panel.js";
import { myUid } from "./inventory-api.js";
import { can, isAdmin } from "./perms.js";
import { fetchMentions } from "./chat-api.js";
import { openChat } from "./chat.js";
import { openSmsDialog } from "./sms-dialog.js";
import { db } from "./firebase-config.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { copyOldWrRecord } from "./wr-copy.js";
import { listTaskTypes } from "./task-types.js";
import { startPageCache, stopPageCache, clearPageCache } from "./page-cache.js";
import { openPasteNotes } from "./paste-notes.js";
import { loadTagLib, tagChipsHtml, openTagPicker } from "./patient-tags.js";
import { openSspBuilder } from "./ssp-edit.js";
import { mountPatientInterests } from "./patient-interests.js";
import { photosSectionHtml, mountPatientPhotos, openPhoto, resultText } from "./patient-photos.js";
import { photosForPatient, canSeePhotos } from "./patient-photos-api.js";
import { wireAddressInputs, STATES, stateOfPostcode } from "./postcodes.js";
/* ===================== Config ===================== */

const DOC_ACTIONS = [
  ["Consent record", "consent"],
  ["Treatment record", "treatment"],
  ["Prescription", "rx"], ["Create Script", "script", "rx-write"],
  ["Skin script (SSP)", "ssp", "create-ssp"],
  ["General note", "note"],
  ["Personal note", "lock", "add-note"],
  ["Paste Heidi notes", "paste", "paste-notes"],  
  ["+ Reminder", "bell", "add-reminder"],
  ["+ Staff Task", "staff", "staff-task"],
];
// Shown first on phones; the rest sit behind "Show more" (icon names from DOC_ACTIONS)
const DOC_TOP = ["consent", "treatment", "rx", "bell"];
// Short names for the Add row in the patient bar (shown once the page is scrolled)
const DOC_SHORT = { consent: "Consent", treatment: "Tx record", rx: "Prescription", script: "Script", ssp: "SSP",
  note: "Note", lock: "Personal note", paste: "Heidi notes", bell: "Reminder", staff: "Staff task" };
// The actions this person can use: the same list for the tiles and the Add row
const docActions = () => DOC_ACTIONS.filter(([, , action]) =>
  (action !== "staff-task" || (can("tasks.run") && can("tasks.staff"))) &&
  (action !== "paste-notes" || can("consult.record")) &&
  (action !== "rx-write" || can("rx.write")));
// Order and look of the Pre-Consultation section.
// field = pcn_results column | unit = pill wording ("one|many", or "value" to show the value itself)
// tone = colour style | action = [button label, "coming soon" name]
const PRECONSULT_SECTIONS = [
  { key: "reminders", title: "Reminders", icon: "bell", custom: true,
    action: ["+ Add", "Add reminder", "add-reminder"] },
  { key: "today", today: true },
  { key: "personal-notes", title: "Personal notes", icon: "pin", custom: true,
    action: ["+ Add", "Add personal note", "add-note"] },
  { key: "social-history", title: "Social history", icon: "user", custom: true,
    remember: false }, // always starts collapsed
  { key: "past-appts", title: "Past appointments", icon: "clock", field: "other", unit: "visit|visits", tone: "green" },
  { key: "recent-visits", visits: true },
  { key: "future-visits", title: "Future visits", icon: "calendar", field: "futureVisits", unit: "visit|visits", tone: "purple" },
  //{ key: "overdue", title: "Overdue treatments", icon: "alert", field: "overdue", unit: "overdue|overdue", tone: "red" },
  { key: "packages", title: "Customer packages", icon: "box", field: "packages", unit: "active|active" },

];

// Each inner array is one row; two items sit side by side
const VISIT_CATEGORIES = [
  [{ title: "Wrinkle Relaxer", field: "wrinkleRelaxer", color: "mint" },
   { title: "Filler / Radiesse", field: "fillerRadiesse", color: "blue" }],
  [{ title: "Hydra Repair / Skin Remodelling / Collagen Growth", field: "hydraRepair", color: "pink" },
   { title: "Other Injectables", field: "otherInjectables", color: "grey" }],
  [{ title: "RestoraGlow / RF / DermaGlow / Skin Needling", field: "restoraGlow", color: "lavender" },
   { title: "Collagen Activator", field: "collagenActivator", color: "cream" }],
  [{ title: "Laser / OPL / Peel", field: "laserOplPeel", color: "peach" },
   { title: "Firm / Ulthera / eST", field: "firmUlthera", color: "tan" }],
  [{ title: "Body Sculpting", field: "bodySculpting", color: "rose" }],
];

/* ===================== Past appointments ===================== */

const PA_SHOW = 8; // visits shown before "Show older visits"
const PA_SHOW_CATEGORY = 4; // category cards are half-width, so show fewer before "Show older"

// Tags on the end of service names that mean nothing to staff, e.g. "Face[prg]", "Application prk"
const PA_TRIM = /\s*\[?\b(?:prg|prk)\b\]?\s*$/i;

// The same service on different areas becomes one line with area tags.
// The first ( ) in "re" is the area.
const PA_GROUPS = [
  { name: "Wrinkle Relaxer", re: /^(?:WR|Wrinkle Relaxer)\s+(.+?)(?:\s*-\s*Wrinkle Relaxer)?$/i },
];

// Colour dot for each service (first match wins; anything else is "skin")
const PA_KINDS = [
  ["rev", /^review\b/i],
  ["inj", /wrinkle relaxer|\bfiller\b|radiesse|belotero|juvederm|profhilo|sculptra|skin ?booster|hydra repair|collagen growth|xeomin|botox|dysport/i],
];
const PA_KIND_LABEL = { inj: "Injectables", skin: "Skin", rev: "Review" };

// Record badges on each visit day, in this order
const PA_BADGES = {
  tx: { short: "Tx Record", full: "Treatment record" },
  cons: { short: "Cons Record", full: "Consent record" },
  rx: { short: "Rx", full: "Prescription" },
  summary: { short: "Summary", full: "Summary" },
  photo: { short: "Photos", full: "Photo" },
};
// "No Tx Record" warning on injectables visits from this date (YYYY-MM-DD). Visits before the portal had
// treatment records aren't checked. Set in Firestore: ui_settings/records → txCheckFrom ("" turns the warning off).
// Until it's read, or if it can't be, the default is used.
const PA_TX_CHECK_DEFAULT = "2026-07-01";
let paTxCheckFrom = PA_TX_CHECK_DEFAULT;
let paTxCheckLoad = null;
function loadTxCheckFrom() {
  if (!paTxCheckLoad) {
    paTxCheckLoad = getDoc(doc(db, "ui_settings", "records"))
      .then((snap) => {
        const v = snap.exists() ? snap.data().txCheckFrom : undefined;
        if (v === "" || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v))) paTxCheckFrom = v;
      })
      .catch((err) => { console.warn("Tx Record check date not read, using the default:", err); });
  }
  return paTxCheckLoad;
}

// Which badge a completed form gets ("" = no badge)
function paFormKind(s) {
  const c = String(s.category || "").toLowerCase();
  if (c === "treatment") return "tx";
  if (c === "consent") return "cons";
  if (c === "rx" || c === "prescription" || /prescription/i.test(s.templateName || "")) return "rx";
  if (c === "summary") return "summary";
  return "";
}
/* ===================== Icons ===================== */

const svg = (paths, cls = "") =>
  `<svg ${cls ? `class="${cls}" ` : ""}viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const FILE = '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>';
const SPARK_ICON = svg('<path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/><path d="M19 17l.7 2.1L22 20l-2.3.9L19 23l-.7-2.1L16 20l2.3-.9z"/>');

const ICONS = {
  back: svg('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  phone: svg('<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>'),
  mail: svg('<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>'),
  sms: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
  bell: svg('<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>'),
  calendar: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>'),
  consent: svg(FILE + '<polyline points="9 15 11 17 15 13"/>'),
  treatment: svg(FILE + '<line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/>'),
  rx: svg('<path d="M10.5 20.5 3.5 13.5a5 5 0 0 1 7-7l7 7a5 5 0 0 1-7 7z"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/>'),
  ssp: svg('<path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/>'),
  script: svg(FILE + '<path d="M9 12h2.5a1.5 1.5 0 0 1 0 3H9v-3zm0 3v3m2.2-3 2.6 3"/>'),
  summary: svg('<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="16" x2="13" y2="16"/>'),
  note: svg('<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>'),
  lock: svg('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
  pin: svg('<line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>'),
  user: svg('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
  staff: svg('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
  clock: svg('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
  layers: svg('<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>'),
  alert: svg('<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
  box: svg('<path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>'),
  refresh: svg('<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>'),
  chevRight: svg('<polyline points="9 18 15 12 9 6"/>'),
  tick: svg('<polyline points="20 6 9 17 4 12"/>'),
  route: svg('<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>'),
  chev: svg('<polyline points="6 9 12 15 18 9"/>', "sum-chev"),
  paste: svg('<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="16" x2="13" y2="16"/>'),
  copy: svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  mapPin: svg('<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>'),
  idCard: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="12" r="2"/><line x1="13" y1="10" x2="18" y2="10"/><line x1="13" y1="14" x2="17" y2="14"/>'),
  cake: svg('<path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M7 8v3M12 8v3M17 8v3"/>'),
};

/* ===================== Remember open/closed sections ===================== */

// Every section starts collapsed each time a patient is opened: staff expand what they need
function isOpen() { return false; }
// Phone width (cards stacked, menus as bottom sheets)
const narrow = () => window.matchMedia("(max-width: 760px)").matches;
const touch = () => window.matchMedia("(pointer: coarse)").matches;
// Below 860px the category cards sit in one column and the patient bar stops sticking (styles.css)
const stacked = () => window.matchMedia("(max-width: 860px)").matches;
// When the browser has a moment (at most 1.2 s), so the first sections draw first
const whenIdle = (fn) => ("requestIdleCallback" in window
  ? window.requestIdleCallback(() => fn(), { timeout: 1200 })
  : setTimeout(fn, 250));
/* ===================== Page ===================== */

export async function mountPatientDashboard(container, patientId, { staff, onBack } = {}) {
  // Own root element: if the user navigates away mid-load, root is detached
  // and late results are safely ignored.
  const root = document.createElement("section");
  root.className = "page wide patient-page";
  root.innerHTML = `<div class="patient-bar"><div class="skeleton sm"></div></div>`;
  container.replaceChildren(root);
  const cacheToken = startPageCache();   // sections share one read of each patient's records
  const stopOpps = mountOpportunities(root, { patientId });   // starts loading now, appears above Pre-Consultation
  let patient = null;
  let todayAppts = [];
  let preData = null;
  let notesView = null;
  let tasksView = null;
  let dialog, form, formError, saveBtn;
  let pastForms = [];          // badge records from completed forms
  let pastSummaries = [];      // badge records from recorded consultations
  let pastFormsLoaded = false;
  let transcriptRecords = [];  // consultations, newest first (for the master plan)
  let planView = null;         // the Treatment Plan overview
  let planSources = null;      // consultations already in the master plan ([] = no plan yet, null = not known)
  let recordsView = null;      // Treatment Records + Consent Records
  let photosView = null;       // Photos (before and after)
  let pastPhotos = new Map();  // photo id -> photo, for the Photos badges in Past appointments
  let interestsView = null;    // Treatment Interested In (quotes from billing sheets, and added by hand)
  let billingView = null;      // Billing & Prescriptions (reloads when a prescription draft changes)
  let reminderCount = 0;       // for the chips on the collapsed Pre-Consultation header
  let allergies = null;        // { known, items } from Clinical History; null until read
  let mentions = [];           // chat messages that link this patient
  let extras = null;           // from the patient record, written by Apps Script: spend tier and "opted out of texts"
  let restMounted = false;     // Skincare, Records, Other forms, History, Tasks, Billing
  let mountRest = () => {};    // set once the page is drawn (sections opened early call it straight away)
  // Skin script (SSP): the tile and the Skincare section's "Create new SSP" open the builder in a new tab.
  // Caught first (capture phase), so no other click handler also opens it in this tab.
  // Product Prescriptions → + Add: the prescription writer, patient filled in (for people who write prescriptions).
  // Caught first (capture phase), so the form picker doesn't open as well. Everyone else keeps the usual + Add.
  root.addEventListener("click", (e) => {
    const b = e.target.closest('[data-create="prescription"][data-rxkind="product"]');
    if (!b || !root.contains(b) || !patient || !can("rx.write")) return;
    e.preventDefault();
    e.stopPropagation();
    location.hash = `#/prescriptions/new/${encodeURIComponent(patient.id)}`;
  }, true);
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-action='create-ssp']");
    if (!b || !root.contains(b) || !patient) return;
    e.preventDefault();
    e.stopPropagation();
    openSspBuilder(patient.id);   // a new tab that closes after saving (pop-ups blocked: this tab)
  }, true);
  root.addEventListener("click", (e) => {
    const t = e.target;
    // Buttons inside a section header must not also open/close that section
    if (t.closest("summary button")) e.preventDefault();
    const wc = t.closest("[data-wrcopy]");
    if (wc) {
      e.preventDefault();   // the record row may be a link or open a panel: only copy
      e.stopPropagation();
      copyOldWrRecord({ patientId: patient.id, record: wc.dataset.wrcopy });
      return;
    }
    const dd = t.closest("[data-draft-del]");
    if (dd) { discardDraft(dd); return; }
    const peek = t.closest("[data-peek]");
    if (peek) {
      const pc = root.querySelector('details[data-key="preconsult"]');
      if (pc) pc.open = true;
      const target = root.querySelector(peek.dataset.peek);
      if (target) {
        if (target.tagName === "DETAILS") target.open = true;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      return;
    }
    const mnRow = t.closest("[data-mention]");
    if (mnRow) {
      const d = mnRow.closest("details");
      if (d) d.open = false;
      openChat(mnRow.dataset.mention, mnRow.dataset.msg);
      return;
    }
    if (t.closest("[data-action='go-allergies']")) {
      const card = root.querySelector('.hx-card[data-hx="allergies"]');
      if (card) { card.open = true; card.scrollIntoView({ behavior: "smooth", block: "center" }); }
      return;
    }
    if (t.closest("[data-action='expand-all']")) { topSections().forEach((d) => { d.open = true; }); return; }
    if (t.closest("[data-action='collapse-all']")) {
      root.querySelectorAll("details:not(.pa-bdg-menu)").forEach((d) => { d.open = false; });
      root.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const refreshBtn = t.closest("[data-action='refresh-pc']");
    if (refreshBtn) { refreshAll(refreshBtn); return; }
    if (t.closest("[data-action='merge-info']")) { mergeInfo(); return; }
    if (t.closest("[data-action='concierge']")) {
      import("./concierge-chat.js")
        .then((m) => m.openPatientConcierge(patient))
        .catch((err) => { console.error("Concierge not loaded:", err); showToast("The Concierge couldn't open. Refresh and try again."); });
      return;
    }
    if (t.closest("[data-action='add-reminder']")) { addReminderFlow(); return; }
    if (t.closest("[data-action='rx-write']")) { location.hash = `#/prescriptions/new/${encodeURIComponent(patient.id)}`; return; }
    if (t.closest("[data-action='paste-notes']")) {
      openPasteNotes({
        patient, staff,
        onSaved: () => { clearPageCache(); loadTranscriptSections(); },   // badges, plans and history show the new notes
      });
      return;
    }
    const staffTaskBtn = t.closest("[data-action='staff-task']");
    if (staffTaskBtn) { openStaffTaskMenu(staffTaskBtn); return; }
    if (t.closest("[data-action='sms']")) { openSmsDialog({ patient }); return; }
    const tagBtn = t.closest("[data-action='edit-tags']");
    if (tagBtn) {
      openTagPicker({
        anchor: tagBtn, patientId: patient.id, name: patient.firstName || patient.name,
        current: (extras && extras.tags) || [],
        onSaved: (tags) => {
          loadTagLib().then((lib) => { extras = { ...(extras || {}), tags, lib }; renderTop(); });
          showToast("Tags saved");
        },
      });
      return;
    }

    const openT = t.closest("[data-action='task-open']");
    if (openT && !t.closest("a")) { openTask(openT.dataset.id); return; }
    const doneBtn = t.closest("[data-action='task-done']");
    if (doneBtn) { completeTask(doneBtn); return; }
    if (t.closest(".back-btn, [data-action='back']")) { if (onBack) onBack(); return; }
    const paMore = t.closest("[data-action='pa-more']");
    if (paMore) {
      const card = paMore.closest("details.sub-card");
      if (card && card._pa) { card._pa.all = !card._pa.all; renderPastAppts(card); }
      return;
    }
    const tpEdit = t.closest("[data-action='tp-edit']");
    if (tpEdit) { showSoapPanel(tpEdit.dataset.rid); return; }   // the notes, with the plan card
    const mpApply = t.closest("[data-action='mp-apply']");
    if (mpApply) { applyFromRecord(transcriptRecords.find((r) => r.id === mpApply.dataset.rid)); return; }
    const phBtn = t.closest("[data-pa-photo]");
    if (phBtn) {
      const menu = phBtn.closest(".pa-bdg-menu");
      if (menu) menu.open = false;
      const p = pastPhotos.get(phBtn.dataset.paPhoto);
      if (p) openPhoto(p, { onChange: () => { loadPastForms(); if (photosView) photosView.reload(); } });
      return;
    }
    const sumBtn = t.closest("[data-pa-summary]");
    if (sumBtn) {
      const menu = sumBtn.closest(".pa-bdg-menu");
      if (menu) menu.open = false;
      showSoapPanel(sumBtn.dataset.paSummary); // the Consultation notes panel
      return;
    }
    const docMore = t.closest("[data-action='doc-more']");
    if (docMore) {
      const all = docMore.closest(".doc-tiles").classList.toggle("is-all");
      docMore.setAttribute("aria-expanded", String(all));
      docMore.querySelector("span").textContent = all ? "Show fewer" : docMore.dataset.label;
      return;
    }
    const soon = t.closest("[data-soon]");
    if (soon) { showToast(`${soon.dataset.soon}: coming soon`); return; }
    // Patient bar: copy a detail, or "+ Add Medicare" opens Edit on that box
    const copyBtn = t.closest(".patient-bar [data-copy]");
    if (copyBtn) {
      const fail = () => showToast("Couldn't copy. Select the text and copy it instead.");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(copyBtn.dataset.copy).then(() => showToast(`${copyBtn.dataset.what} copied`), fail);
      } else fail();
      return;
    }
    const addField = t.closest(".patient-bar [data-edit-field]");
    if (addField) { openEdit(addField.dataset.editField); return; }
    if (t.closest(".pb-edit")) { openEdit(); return; }
    if (t.closest("[data-close]")) { dialog.close(); }
  });

  // <details> "toggle" doesn't bubble, so listen in the capture phase
  root.addEventListener("toggle", (e) => {
    const d = e.target;
    if (!d.matches || !d.matches("details")) return;
    if (d.open) mountRest();                                       // opened before the rest had loaded
    if (!d.matches("details[data-key]")) return;
    if (d.open && d._pa && d._pa.stale) renderPastAppts(d);        // day cards are drawn when first opened
    // Category cards side by side open and close together (not when they're stacked)
    if (d.dataset.pair !== undefined && !stacked()) {
      root.querySelectorAll(`details[data-pair="${CSS.escape(d.dataset.pair)}"]`).forEach((o) => {
        if (o !== d && o.open !== d.open) o.open = d.open;
      });
    }
  }, true);

  root.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-action='task-open']")) {
      e.preventDefault();
      openTask(e.target.dataset.id);
    }
  });

    // Allergies for the patient bar (sent by Clinical History once it has read the records)
  root.addEventListener("allergies-ready", (e) => {
    allergies = e.detail || null;
    if (patient && root.querySelector(".patient-bar .pb-top")) renderTop();
  });

  // Close any open record-badge menu (e.g. "Tx Record ×2") when clicking elsewhere
  const closeBadgeMenus = (e) => {
    if (!root.isConnected) { document.removeEventListener("click", closeBadgeMenus); return; } // left this patient
    root.querySelectorAll(".pa-bdg-menu[open], .pb-mn[open]").forEach((m) => { if (!m.contains(e.target)) m.open = false; });
  };
  // The notes panel can update the master plan too: refresh the bar when it does
  const onPlanUpdated = (e) => {
    if (!root.isConnected) { window.removeEventListener("master-plan-updated", onPlanUpdated); return; }
    if (patient && e.detail && [patient.id, ...patientIds(patient)].includes(e.detail.patientId)) loadMasterPlan();
  };
  window.addEventListener("master-plan-updated", onPlanUpdated);

  document.addEventListener("click", closeBadgeMenus);

  try {
    patient = await getPatient(patientId);
  } catch (err) {
    console.error("Load patient failed:", err);
    if (root.isConnected) {
      root.innerHTML = stateHtml(
        "Couldn't load this patient",
        err.code === "permission-denied"
          ? "You don't have permission to view this patient."
          : "Check your connection and try again."
      );
    }
    return;
  }

  if (!root.isConnected) return;
  if (!patient) {
    root.innerHTML = stateHtml("Patient not found", "This patient record doesn't exist or may have been removed.");
    return;
  }

  root.innerHTML = `
    <div class="patient-bar"></div>

    <div>
      <p class="eyebrow">Clinical documentation</p>
      ${(() => {
          const tiles = docActions();
          const extra = tiles.filter(([, icon]) => !DOC_TOP.includes(icon)).length;
          return `<div class="doc-tiles">
            ${tiles.map(([label, icon, action]) =>
              `<button type="button" class="doc-tile is-${icon}${DOC_TOP.includes(icon) ? "" : " is-more"}" ${
                action ? `data-action="${action}"` : `data-soon="${escapeHtml(label)}"`}>${ICONS[icon]}<span>${escapeHtml(label)}</span></button>`
            ).join("")}
            ${extra ? `<button type="button" class="doc-more" data-action="doc-more" aria-expanded="false" data-label="Show ${extra} more">
              <span>Show ${extra} more</span>${ICONS.chev}</button>` : ""}
          </div>`;
        })()}
    </div>

    <div class="pd-toolbar">
      <button type="button" class="btn-ghost sm" data-action="expand-all">Expand all</button>
      <button type="button" class="btn-ghost sm" data-action="collapse-all">Collapse all</button>
    </div>

    ${can("menu.calendar") ? `<div class="pd-cc-row">
      <button type="button" class="pd-cc-btn" data-action="concierge">${SPARK_ICON}<span>Concierge</span>
        <small>Ask about ${escapeHtml(patient.firstName || patient.name)}'s bookings</small></button>
    </div>` : ""}

    ${preConsultHtml()}

    ${historySectionHtml()}

    ${clinicalHistorySectionHtml()}

    ${treatmentPlansSectionHtml()}

    ${photosSectionHtml()}
    
    ${skincareSectionHtml()}
    
    ${recordsSectionHtml()}

    ${formRecordsSectionHtml()}

    ${patientTasksSectionHtml()}
       
    ${billingRxSectionHtml()}
        
    ${injectableReferralSectionHtml()}

    ${interestsCommsSectionHtml()}

    ${dialogHtml()}`;

  // Every section starts collapsed, whichever file draws it
  try { localStorage.removeItem("pd-open-sections"); } catch { /* private mode */ }   // old saved open/closed state
  topSections().forEach((d) => { d.open = false; });
  root.querySelectorAll("details.sub-card, details.tp-history").forEach((d) => { d.open = false; });

  const bar = root.querySelector(".patient-bar");
  const todaySlot = root.querySelector(".today-slot");
  dialog = root.querySelector(".patient-dialog");
  form = dialog.querySelector("form");
  formError = dialog.querySelector(".form-error");
  saveBtn = dialog.querySelector("[type='submit']");
  autoExpiry(form.elements.medicareExp);
  const addr = wireAddressInputs({
    street: form.elements.street, suburb: form.elements.suburb, state: form.elements.state, postcode: form.elements.postcode,
    note: dialog.querySelector('[data-role="addr-note"]'), list: dialog.querySelector("#pd-suburb-list"),
  });
  planView = createPlanOverview(root.querySelector('[data-role="mpbar"]'), {
    patient, staff,
    pre: () => preData,
    today: () => todayAppts,
    consults: () => transcriptRecords,
    recordsOn: (key) => [...pastForms, ...pastSummaries].filter((r) => r.dateKey === key),
    latestConsult: () => latestConsultRecord(),
    applyLatest: () => applyFromRecord(latestConsultRecord()),
    onReminder: () => { loadReminders(); if (tasksView) tasksView.reload(); },
    onPlan: (m, s) => {
      planSources = m ? m.sources : [];
      if (s && s.concerns && s.concerns.length) {
        conLook.clear();
        s.concerns.forEach((k) => conLook.set(k.name, k));
      }
      markPlanStates(root, planSources);
      paintConcerns(root);
    },
  });

    // Top-level sections: <details> directly on the page, or one level down (e.g. the Clinical History rows)
  function topSections() {
    return [...root.children].flatMap((el) => (el.matches("details") ? [el] : [...el.querySelectorAll(":scope > details")]));
  }
  // Chips on the Pre-Consultation header, so the key things show while it's collapsed
  function renderPeek() {
    const el = root.querySelector(".pc-peek");
    if (!el) return;
    el.innerHTML = [
      todayAppts.length && `<button type="button" class="pc-chip is-today" data-peek=".today-slot">Appt today ${escapeHtml(todayAppts[0].time || "")}</button>`,
      reminderCount && `<button type="button" class="pc-chip is-rmd" data-peek='details[data-key="reminders"]'>${reminderCount} reminder${reminderCount === 1 ? "" : "s"}</button>`,
    ].filter(Boolean).join("");
  }
  
    // Scrolled down: the patient bar shrinks to name + chips (a gap between the two points stops it flickering)
  let compact = false, ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      if (!root.isConnected) { window.removeEventListener("scroll", onScroll); return; }
      const y = window.scrollY;
      const next = !stacked() && (compact ? y > 60 : y > 180);   // the bar only shrinks while it's sticky      
      if (next !== compact) { compact = next; bar.classList.toggle("is-compact", compact); }
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  function renderTop() {
    bar.innerHTML = barHtml(patient, todayAppts, preData, allergies, mentions, extras) + quickAddHtml();
  }

  function openEdit(focus = "") {
    const f = form.elements;
    form.reset();
    f.firstName.value = patient.firstName;
    f.lastName.value = patient.lastName;
    f.dobKey.value = patient.dobKey;
    f.dobKey.max = toDateKey();
    f.mobile.value = patient.mobile;
    f.email.value = patient.email;
    f.street.value = patient.street || "";
    f.suburb.value = patient.suburb || "";
    f.state.value = patient.state || stateOfPostcode(patient.postcode) || "";
    f.postcode.value = patient.postcode || "";
    f.medicareNo.value = formatMedicare(patient.medicareNo);
    f.medicareIrn.value = patient.medicareIrn || "";
    f.medicareExp.value = formatMedicareExpiry(patient.medicareExp);
    f.pttId.value = patient.pttId || patient.id;
    formError.textContent = "";
    addr.reset(patient.address, patient.addressParsed);   // checks the suburb and postcode match
    dialog.showModal();
    if (focus && f[focus]) f[focus].focus();   // "+ Add Medicare" lands on the Medicare box
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    saveEdit(false);
  });

  // medicareOk: staff said "Save anyway" to a Medicare number that isn't a standard card number
  async function saveEdit(medicareOk) {
    const f = form.elements;
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
    formError.textContent = "";
    try {
      const { changed } = await updatePatient(patient, {
        firstName: f.firstName.value,
        lastName: f.lastName.value,
        dobKey: f.dobKey.value,
        mobile: f.mobile.value,
        email: f.email.value,
        street: f.street.value,
        suburb: f.suburb.value,
        state: f.state.value,
        postcode: f.postcode.value,
        medicareNo: f.medicareNo.value,
        medicareIrn: f.medicareIrn.value,
        medicareExp: f.medicareExp.value,
        medicareOk,
      }, staff);
      if (changed) {
        patient = (await getPatient(patient.id)) || patient;
        renderTop();
        showToast("Patient details updated");
      } else {
        showToast("No changes to save");
      }
      dialog.close();
    } catch (err) {
      if (err.code === "MEDICARE_CHECK") {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save changes";
        const ok = await confirmDialog({
          title: "Save this Medicare number?",
          message: `${err.message}\n\nIf it's right (for example a DVA or overseas number), save it as it's typed.`,
          confirmLabel: "Save anyway", tone: "warning",
        });
        if (ok) await saveEdit(true);
        else f.medicareNo.focus();
        return;
      }
      console.error("Update patient failed:", err);
      formError.textContent = err.code === "permission-denied"
        ? "You don't have permission to make this change."
        : err.code ? "Couldn't save changes. Please try again." : err.message;
    } finally {
      if (saveBtn.textContent === "Saving…") {
        saveBtn.disabled = false;
        saveBtn.textContent = "Save changes";
      }
    }
  }
  renderTop();

  // What staff look at first loads straight away
  loadTxCheckFrom();
  loadToday();
  setRecordingPatient(patient); // shows "Ready to record" for this patient
  loadPreconsultData();
  loadPastForms();
  loadReminders();
  notesView = mountPersonalNotes(root, patient, staff);
  loadTranscriptSections();
  mountClinicalHistory(root, patient, staff);   // also sends the allergies to the patient bar
  loadMentions();
  loadExtras();

  // The rest once the page has drawn, or straight away if a section is opened first
  mountRest = () => {
    if (restMounted || !root.isConnected) return;
    restMounted = true;
    mountSkincare(root, patient, staff);
    recordsView = mountRecords(root, patient, staff);
    mountFormRecords(root, patient);
    mountHistory(root, patient);
    tasksView = mountPatientTasks(root, patient);
    billingView = mountBillingRx(root, patient, { staff, onChange: () => loadPastForms() });
    interestsView = mountPatientInterests(root, patient, staff);
    photosView = mountPatientPhotos(root, patient, { onChange: () => loadPastForms() });
  };
  whenIdle(mountRest);
  // A form saved for this patient in another tab: refresh what it affects
  const myIds = new Set([patient.id, ...patientIds(patient)]);
  const onFormSavedElsewhere = (m) => {
    if (!root.isConnected) { stopListening(); return; }
    if (!m || !myIds.has(m.patientId)) return;
    if (m.type === "draft-saved") { refreshDrafts(); return; }   // a draft saved or discarded in another tab
    if (m.type !== "form-saved") return;
    clearPageCache();   // a new record exists
    if (restMounted) mountFormRecords(root, patient);   // Other forms (loads fresh anyway if not yet)
    if (billingView && m.category === "prescription") billingView.reload();   // a finished prescription draft
    loadPastForms();                   // Tx / Cons / Rx badges and the "No Tx Record" warning
    if (recordsView && ["consent", "treatment"].includes(m.category)) recordsView.reload(); // Treatment / Consent Records
    showToast("A form was saved in another tab. This page has been updated.");
  };
  let savedBc = null;
  const onSavedStorage = (e) => {
    if (e.key !== "dm.formSaved" || !e.newValue) return;
    try { onFormSavedElsewhere(JSON.parse(e.newValue)); } catch { /* ignore */ }
  };
  try {
    savedBc = new BroadcastChannel("dm-forms");
    savedBc.onmessage = (e) => onFormSavedElsewhere(e.data);
  } catch {
    savedBc = null;
    window.addEventListener("storage", onSavedStorage);   // older browsers
  }
  function stopListening() {
    if (savedBc) { savedBc.close(); savedBc = null; }
    window.removeEventListener("storage", onSavedStorage);
  }

  // Left this patient (or the page reloaded it): drop every page-wide listener straight away
  const onLeave = () => setTimeout(() => {
    if (root.isConnected) return;   // still here (e.g. a hash change inside the page)
    stopListening();
    stopPageCache(cacheToken);
    stopOpps();
    document.removeEventListener("click", closeBadgeMenus);
    window.removeEventListener("master-plan-updated", onPlanUpdated);
    window.removeEventListener("hashchange", onLeave);
    window.removeEventListener("scroll", onScroll);
  }, 0);
  window.addEventListener("hashchange", onLeave);

  // Notes saved in their own tab: the consultation plans, badges and history here follow
  try {
    const notesBc = new BroadcastChannel("dm-notes");
    notesBc.onmessage = (e) => {
      if (!root.isConnected) { notesBc.close(); return; }
      if (e.data && e.data.type === "notes-saved" && transcriptRecords.some((r) => r.id === e.data.id)) {
        clearPageCache();
        loadTranscriptSections();
      }
    };
  } catch { /* older browsers: Refresh shows the change */ }

  // Treatment plan + Social history, both from appointment_transcripts (fetched once)
  async function loadTranscriptSections() {
    const socialCard = root.querySelector('details[data-key="social-history"]');
    const cards = [socialCard].filter(Boolean);
    try {
      const records = await fetchTranscriptRecords(patient);
      if (!root.isConnected) return;
      transcriptRecords = records;

      // Summary badges on the Past appointments day cards
      pastSummaries = records.filter((r) => r.date && r.soap.trim()).map((r) => ({
        dateKey: toDateKey(r.date), kind: "summary", summaryId: r.id,
        label: `Consultation${r.staff ? ` · ${r.staff}` : ""}`,
        draft: /draft/i.test(String(r.status ?? r.Status ?? "")),
      }));
      pushPastRecords();

      if (socialCard) {
        const entries = socialHistoryEntries(records);
        fillCard(socialCard,
          entries.length ? `${entries.length} ${entries.length === 1 ? "entry" : "entries"}` : "None recorded",
          entries.length ? socialHistoryHtml(entries) : `<p class="empty-note">No social history recorded.</p>`,
          !entries.length);
      }

      renderTreatmentPlans(root, records);
      markPlanStates(root, planSources);
      renderClinicalHistory(root, records);
    } catch (err) {
      if (!root.isConnected) return;
      console.error("Transcript sections failed:", err);
      const tpBody = root.querySelector(".tp-body");
      if (tpBody) tpBody.innerHTML = `<p class="empty-note error">Couldn't load treatment plans.</p>`;
      renderClinicalHistoryError(root);
      const msg = err.code === "permission-denied"
        ? "Consultation records aren't accessible. Check the Firestore rules."
        : "Couldn't load consultation records.";
      cards.forEach((c) => fillCard(c, "—", `<p class="empty-note error">${msg}</p>`, false));
    }
    loadMasterPlan(); // once, whether the consultations loaded or not
  }
  
  function fillCard(card, pill, html, isEmpty) {
    card.querySelector(".hint").textContent = pill;
    card.querySelector(".sub-body").innerHTML = html;
    card.classList.toggle("is-empty", isEmpty);
  }

  // Refresh button: reload all pre-consultation data in place
  async function refreshAll(btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.classList.add("is-loading");
    clearPageCache();   // Refresh means read again
    await Promise.allSettled([
      loadToday(), loadPreconsultData(), loadReminders(), loadTranscriptSections(), loadPastForms(), loadMentions(), loadExtras(),
      notesView ? notesView.reload() : null,
      tasksView ? tasksView.reload() : null,
      recordsView ? recordsView.reload() : null,
      interestsView ? interestsView.reload() : null,
      photosView ? photosView.reload() : null,
    ]);
    if (btn.isConnected) {
      btn.disabled = false;
      btn.classList.remove("is-loading");
    }
  }

  // Spend tier, "opted out of texts", tags and recall hold, straight from the patient record
  async function loadExtras() {
    try {
      const [s, lib] = await Promise.all([getDoc(doc(db, "patient_list", patient.id)), loadTagLib()]);
      if (!root.isConnected) return;
      const x = s.exists() ? s.data() : {};
      const obj = (v) => (v && typeof v === "object" ? v : null);
      extras = {
        spend: obj(x.Spend), smsStop: obj(x["SMS Opt Out"]), hold: obj(x["Recall Hold"]),
        tags: Array.isArray(x.Tags) ? x.Tags.map(String) : [], lib,
      };
      renderTop();
    } catch (err) {
      console.warn("Spend, opt-outs and tags not loaded:", err);
    }
  }

  // Chat messages that link this patient (for the chip in the patient bar)
  async function loadMentions() {
    try {
      mentions = await fetchMentions(patient.id, myUid(), isAdmin());
      if (root.isConnected) renderTop();
    } catch (err) {
      console.warn("Chat mentions not loaded:", err);
    }
  }

  // Reminders from Firestore 'staff-task-list' (open/not completed only)
  async function loadReminders() {
    const card = root.querySelector('details[data-key="reminders"]');
    if (!card) return;
    const hint = card.querySelector(".hint");
    const body = card.querySelector(".sub-body");

    try {
      const tasks = await fetchOpenReminders(patient);
      if (!root.isConnected) return;

      hint.textContent = `${tasks.length} pending`;
      body.innerHTML = tasks.length
        ? remindersHtml(tasks)
        : `<p class="empty-note">No pending reminders for this patient.</p>`;
      card.classList.toggle("is-empty", !tasks.length);
      card.classList.toggle("has-items", tasks.length > 0);   // the count stands out, but it stays collapsed
      reminderCount = tasks.length;
      renderPeek();
    } catch (err) {
      if (!root.isConnected) return;
      console.error("Reminders failed:", err);
      hint.textContent = "—";
      body.innerHTML = `<p class="empty-note error">${
        err.code === "permission-denied"
          ? "Reminders aren't accessible. Check the Firestore rules."
          : "Couldn't load reminders."
      }</p>`;
    }
  }

  // Record badges on the Past appointments day cards
  function pushPastRecords() {
    setPastApptRecords(root, [...pastForms, ...pastSummaries], pastFormsLoaded);
  }

  async function loadPastForms() {
    const [recs, subs, scripts, photos] = await Promise.allSettled([
      fetchPatientRecords(patient),                                      // Treatment + Consent Records (old and portal)
      listSubmissionsForPatient([patient.id, ...patientIds(patient)]),   // other portal forms (Rx, Summary)
      fetchBillingAndRx(patient),                                        // Prescription + Injectable Prescription Records
      canSeePhotos().then((ok) => (ok ? photosForPatient([patient.id, ...patientIds(patient)]) : [])),   // before-and-after photos
    ]);
    if (!root.isConnected) return;

    const list = [];
    const label = (r) => [r.title, r.staff && `by ${r.staff}`].filter(Boolean).join(" · ");
    const hrefOf = (r) => (r.portalId ? `#/form-record/${encodeURIComponent(r.portalId)}`
      : /^https:\/\//i.test(r.link || "") ? r.link : "");

    if (recs.status === "fulfilled") {
      const add = (kind) => (r) => {
        if (!(r.date instanceof Date) || isNaN(r.date)) return;
        list.push({ dateKey: toDateKey(r.date), kind, href: hrefOf(r), label: label(r),
          short: kind === "tx" ? txShort(r.title) : "" });
      };
      (recs.value.treatments || []).forEach(add("tx"));
      (recs.value.consents || []).forEach(add("cons"));
    } else {
      console.warn("Record badges: treatment/consent records failed:", recs.reason);
    }

    if (subs.status === "fulfilled") {
      subs.value.forEach((s) => {
        const kind = paFormKind(s);
        if ((kind === "rx" || kind === "summary") && s.recordDate) {
          list.push({ dateKey: s.recordDate, kind, href: `#/form-record/${encodeURIComponent(s.id)}`,
            label: [s.templateName, s.createdBy && `by ${s.createdBy}`].filter(Boolean).join(" · ") });
        }
      });
    } else {
      console.warn("Record badges: forms failed:", subs.reason);
    }
    if (scripts.status === "fulfilled") {
      [...(scripts.value.rx || []), ...(scripts.value.injectables || [])].filter((r) => !r.portalId).forEach((r) => {
        if (!(r.date instanceof Date) || isNaN(r.date)) return;
        list.push({
          dateKey: toDateKey(r.date), kind: "rx",
          href: r.written && can("rx.write") ? `#/prescriptions/view/${encodeURIComponent(r.written)}`
            : /^https:\/\//i.test(r.link || "") ? r.link : "",
          label: [r.title, r.staff && `by ${r.staff}`].filter(Boolean).join(" · "),
        });
      });
    } else {
      console.warn("Record badges: prescriptions failed:", scripts.reason);
    }
    // Photos: a badge on the treatment day
    pastPhotos = new Map();
    if (photos.status === "fulfilled") {
      photos.value.forEach((p) => {
        pastPhotos.set(p.id, p);
        list.push({ dateKey: p.apptDate, kind: "photo", photoId: p.id, label: `${p.treatment} · ${resultText(p)}` });
      });
    } else {
      console.warn("Record badges: photos failed:", photos.reason);
    }
    await loadTxCheckFrom(); // already read by now (it started with the page); this just makes sure
    if (!root.isConnected) return;
    pastForms = list;
    pastFormsLoaded = recs.status === "fulfilled"; // "No Tx Record" only when treatment records actually loaded
    pushPastRecords();
  }

  // The newest consultation with a new treatment plan
  function latestConsultRecord() {
    return transcriptRecords.find((r) => { const c = consultPlanOf(r); return c && c.intent !== "reviewing_existing" && c.concerns.length; }) || null;
  }

  function applyFromRecord(r) {
    const consult = r ? consultPlanOf(r) : null;
    if (!consult) { showToast("This consultation's plan couldn't be read as concerns, so it can't be added automatically."); return; }
    openPlanReview({
      patient: { id: patient.id, pttId: patient.pttId || "", name: patient.name },
      consult, recordId: r.id, recordDate: r.date, staff, onDone: loadMasterPlan,
    });
  }

  function loadMasterPlan() {
    if (planView) planView.load();
  }
  async function mergeInfo() {
    const ids = patient.mergedIds.join(", ");
    const admin = /^admin$/i.test(String((staff && staff.role) || ""));
    let m = null;
    try { m = await latestMerge(patient.id); } catch (err) { console.warn("Merge lookup failed:", err); }

    if (!admin || !m) {
      await alertDialog({
        title: "Merged record",
        message: `This patient also includes records stored under: ${ids}.` +
          (admin ? "" : "\n\nOnly an Admin can undo a merge."),
      });
      return;
    }

    const when = m.mergedAt ? new Date(m.mergedAt).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
    const names = (m.duplicates || []).map((d) => `${d.name} (${d.pttId || d.id})`).join(", ");
    const ok = await confirmDialog({
      title: "Undo the latest merge?",
      message: `Merged${when ? ` on ${when}` : ""}${m.mergedBy ? ` by ${m.mergedBy}` : ""}: ${names}.\n\n` +
        "Undoing makes them separate patients again, and puts this patient's details and clinical lists back as they were " +
        "before the merge. Edits made to those since the merge will be lost.",
      confirmLabel: "Undo merge",
      tone: "danger",
    });
    if (!ok) return;

    try {
      await undoMerge(m);
      showToast("Merge undone");
      window.dispatchEvent(new HashChangeEvent("hashchange")); // reload this page
    } catch (err) {
      console.error("Undo merge failed:", err);
      showToast(err.code === "not-admin" || err.code === "permission-denied"
        ? "Only Admins can undo a merge."
        : "Couldn't undo the merge. Please try again.");
    }
  }
   let staffMenu = null;
  function closeStaffMenu() {
    if (!staffMenu) return;
    const m = staffMenu;
    staffMenu = null;
    m.el.remove();
    m.btn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", m.outside, true);
    document.removeEventListener("keydown", m.key, true);
    window.removeEventListener("resize", m.resize);
    window.removeEventListener("hashchange", closeStaffMenu);
  }

  async function openStaffTaskMenu(btn) {
    if (staffMenu && staffMenu.btn === btn) { closeStaffMenu(); return; }
    closeStaffMenu();
    const el = document.createElement("div");
    el.className = "fp-menu st-menu";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "Choose a staff task");
    el.innerHTML = `<div class="fp-head">Staff task about ${escapeHtml(patient.firstName || patient.name)}</div>
      <div class="fp-body"><p class="fp-loading">Loading tasks…</p></div>`;
    document.body.appendChild(el);

    if (narrow()) {
      // A sheet along the bottom of the phone
      el.classList.add("is-sheet");
      Object.assign(el.style, { left: "8px", right: "8px", width: "auto", top: "auto", bottom: "8px", maxHeight: "75dvh" });
    } else {
      // Under the tile, or above it when there isn't room below
      const r = btn.getBoundingClientRect();
      const w = Math.min(360, window.innerWidth - 16);
      el.style.width = `${w}px`;
      el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
      const below = window.innerHeight - r.bottom - 14;
      if (below >= 260 || below >= r.top) {
        el.style.top = `${r.bottom + 6}px`;
        el.style.maxHeight = `${Math.max(200, below)}px`;
      } else {
        el.style.bottom = `${window.innerHeight - r.top + 6}px`;
        el.style.maxHeight = `${r.top - 14}px`;
      }
    }

    btn.setAttribute("aria-expanded", "true");
    const outside = (e) => { if (!el.contains(e.target) && !btn.contains(e.target)) closeStaffMenu(); };
    const key = (e) => { if (e.key === "Escape") { closeStaffMenu(); btn.focus(); } };
    // The phone keyboard opening resizes the window: only a real width change closes the menu
    const startW = window.innerWidth;
    const resize = () => { if (Math.abs(window.innerWidth - startW) > 40) closeStaffMenu(); };
    staffMenu = { el, btn, outside, key, resize };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("resize", resize);
    window.addEventListener("hashchange", closeStaffMenu);

    const body = el.querySelector(".fp-body");
    let tasks;
    try {
      tasks = (await listTaskTypes({ isAdmin: false })).filter((x) => x.category === "staff" && !x.useFor);
    } catch (err) {
      console.error("Staff tasks failed:", err);
      if (staffMenu && staffMenu.el === el) body.innerHTML = '<p class="fp-empty">Couldn\'t load the tasks. Check your connection and try again.</p>';
      return;
    }
    if (!staffMenu || staffMenu.el !== el) return;   // closed while loading

    if (!tasks.length) {
      const admin = /^admin$/i.test(String((staff && staff.role) || ""));
      body.innerHTML = `<p class="fp-empty">No To Staff tasks are published yet.${admin ? ' <a href="#/tasks/types">Set one up in Task types</a>.' : " Ask an Admin to set one up."}</p>`;
      return;
    }
    // Tasks about a patient first, then by name
    tasks.sort((a, b) => (Number(b.recipients.aboutPatient) - Number(a.recipients.aboutPatient)) || a.name.localeCompare(b.name, "en-AU"));
    body.innerHTML = `${tasks.length > 6 ? '<input type="search" class="fp-search" placeholder="Search tasks" aria-label="Search tasks" />' : ""}
      <div class="fp-list">${tasks.map((x) => `
        <a class="fp-item" href="#/tasks/run/${encodeURIComponent(x.id)}/${encodeURIComponent(patient.id)}" data-find="${escapeHtml(`${x.name} ${x.description}`.toLowerCase())}">
          <span>${escapeHtml(x.name)}${x.recipients.aboutPatient ? ' <em class="st-menu-tag">Patient filled in</em>' : ""}</span>
          <small>${escapeHtml(x.description || (x.recipients.aboutPatient ? `About ${patient.name}` : "Email to staff"))}</small>
        </a>`).join("")}</div>
      <p class="fp-empty" data-role="none" hidden>No tasks match that search.</p>`;
    const search = body.querySelector(".fp-search");
    if (search) {
      if (!touch()) search.focus();
      search.addEventListener("input", () => {
        const q = search.value.trim().toLowerCase();
        let any = false;
        body.querySelectorAll("[data-find]").forEach((a) => { a.hidden = !!q && !a.dataset.find.includes(q); if (!a.hidden) any = true; });
        body.querySelector('[data-role="none"]').hidden = any;
      });
    } else {
      const first = body.querySelector(".fp-item");
      if (first) first.focus();
    }
  }
    // Drafts: Discard asks first. Nothing was on the record or taken off stock, so only the draft goes.
  async function discardDraft(btn) {
    if (btn.disabled) return;
    const ok = await confirmDialog({
      title: "Discard this draft?",
      message: `${btn.dataset.name || "The draft"}: the answers typed so far are removed. Nothing was added to ${
        patient.firstName || patient.name}'s record or taken off stock, so nothing else changes. This can't be undone.`,
      confirmLabel: "Discard draft", tone: "danger",
    });
    if (!ok || !root.isConnected) return;
    btn.disabled = true;
    try {
      await deleteDraft(btn.dataset.draftDel);
      announceDraft(patient.id, btn.dataset.draftDel);
      showToast("Draft discarded");
      refreshDrafts();
    } catch (err) {
      console.error("Draft not discarded:", err);
      btn.disabled = false;
      showToast(err.code === "permission-denied"
        ? "Couldn't discard it. Check the Firestore rule for form_drafts has been published."
        : "Couldn't discard the draft. Try again.");
    }
  }
  // One reload for the sections that show drafts (this tab and a message from another tab can both ask)
  let draftReloadTimer = 0;
  function refreshDrafts() {
    clearTimeout(draftReloadTimer);
    draftReloadTimer = setTimeout(() => {
      if (!root.isConnected) return;
      clearPageCache();
      if (recordsView) recordsView.reload();
      if (restMounted) mountFormRecords(root, patient);
      if (billingView) billingView.reload();
    }, 300);
  }
  
  async function addReminderFlow() {
    const saved = await openReminderDialog({ patient, staff });
    if (!saved || !root.isConnected) return;
    showToast("Reminder added");
    const pc = root.querySelector('details[data-key="preconsult"]');
    if (pc) pc.open = true;
    await loadReminders();
    const rc = root.querySelector('details[data-key="reminders"]');
    if (rc) rc.open = true;   // show the reminder just added
    if (tasksView) tasksView.reload();
  }

  async function completeTask(btn) {
    const id = btn.dataset.id;
    if (!id || btn.disabled) return;
    // The same task can be in Reminders and in Tasks: both change straight away
    const btns = [...root.querySelectorAll(`[data-action='task-done'][data-id="${CSS.escape(id)}"]`)];
    btns.forEach((b) => { b.disabled = true; b.closest("li")?.classList.add("is-leaving"); });
    showToast("Reminder marked as done");
    try {
      await completeReminder(id, staff);
      loadReminders();
      if (tasksView) tasksView.reload();
    } catch (err) {
      console.error("Completing reminder failed:", err);
      btns.forEach((b) => { b.disabled = false; b.closest("li")?.classList.remove("is-leaving"); });
      showToast(err.code === "FORBIDDEN" || err.code === "permission-denied"
        ? "You don't have permission to update this reminder."
        : err.code === "UNAUTHORIZED" ? "Your session has expired. Log out and back in."
        : "Couldn't update the reminder.");
    }
  }
  
  function openTask(id) {
    let changed = false;
    const dlg = openTaskPanel(id, {
      staff: { uid: myUid(), name: staff && staff.name, role: staff && staff.role },
      onChange: () => { changed = true; },
    });
    dlg.addEventListener("close", () => {
      if (!changed || !root.isConnected) return;
      loadReminders();
      if (tasksView) tasksView.reload();
    });
  }
  // Today's appointment: fills the highlight block AND the "Appt today" chip
  async function loadToday() {
    try {
      todayAppts = await loadTodayAppts(patient);
      if (!root.isConnected) return;
      todaySlot.innerHTML = todayHtml(todayAppts);
      renderTop();
      renderPeek();
      if (planView) planView.redraw();
    } catch (err) {
      if (!root.isConnected) return;
      console.error("Today's appointment failed:", err);
      const msg = err.code === "UNAUTHORIZED"
        ? "Session expired. Log out and back in to see today's appointments."
        : "Couldn't load today's appointments.";
      todaySlot.innerHTML = todayHtml([], msg);
    }
  }

  // Pre-consultation data from pcn_results
  async function loadPreconsultData() {
    try {
      const res = await fetchPreconsult(patient);
      if (!root.isConnected) return;
      preData = res.found ? res.data : null;
      fillPreconsult(root, preData, res.lastUpdated);
      renderTop();
      if (planView) planView.redraw();
    } catch (err) {
      if (!root.isConnected) return;
      console.error("Pre-consultation load failed:", err);
      fillPreconsultError(root, err);
    }
  }
}

/* ===================== Templates ===================== */

function show(value, display) {
  return value ? (display ?? escapeHtml(value)) : `<span class="missing">Not provided</span>`;
}

function roundLink(href, icon, label, missingMsg) {
  return href
    ? `<a class="round-btn" href="${escapeHtml(href)}" aria-label="${label}" title="${label}">${ICONS[icon]}</a>`
    : `<span class="round-btn is-disabled" aria-disabled="true" title="${missingMsg}">${ICONS[icon]}</span>`;
}

// The oldest visit in Past appointments ("Mar 2023"), or "" until that list has loaded
function patientSince(pre) {
  if (!pre) return "";
  const visits = paParse(toLines(pre.other)).visits;   // newest first
  const first = visits.length ? visits[visits.length - 1].date : null;
  return first ? first.toLocaleDateString("en-AU", { month: "short", year: "numeric" }) : "";
}

// "+ Add Medicare": opens Edit on that box. Staff who can't edit see the plain text instead (styles.css).
const addHtml = (field, label, alt = "Not provided") =>
  `<button type="button" class="pb-add" data-edit-field="${field}">+ Add ${escapeHtml(label)}</button><span class="missing pb-add-alt">${escapeHtml(alt)}</span>`;

const copyHtml = (value, what) =>
  `<button type="button" class="pb-copy" data-copy="${escapeHtml(value)}" data-what="${escapeHtml(what)}" aria-label="Copy ${escapeHtml(what.toLowerCase())}" title="Copy">${ICONS.copy}</button>`;

// "Birthday today" / "Birthday in 3 days" (within a week)
function birthdayChipHtml(dob) {
  if (!dob) return "";
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const next = new Date(now.getFullYear(), dob.getMonth(), dob.getDate());
  if (next < now) next.setFullYear(now.getFullYear() + 1);
  const days = Math.round((next - now) / 864e5);
  if (days > 7) return "";
  const text = days === 0 ? "Birthday today" : days === 1 ? "Birthday tomorrow" : `Birthday in ${days} days`;
  return `<span class="chip chip-bday">${ICONS.cake}<span>${text}</span></span>`;
}

// "Today · 9:15 am · Hyalase · Dr Teh": tapping it jumps to today's appointment
function todayPillHtml(list) {
  const a = list[0];
  const svcs = a.services || [];
  const what = [a.time, svcs.slice(0, 2).join(", ") + (svcs.length > 2 ? ` +${svcs.length - 2}` : ""), a.staff]
    .filter(Boolean).map(escapeHtml).join(" · ");
  return `<button type="button" class="pb-today" data-peek=".today-slot" title="Show today's appointment">
    <b>Today</b><span>${what}</span>${list.length > 1 ? `<em>+${list.length - 1} more</em>` : ""}</button>`;
}

// "Mentioned in 2 chats": the list of who linked this patient, and where. A red dot if one is from thef last 2 days.
function mentionChipHtml(list) {
  if (!list || !list.length) return "";
  const n = new Set(list.map((m) => m.chatId)).size;
  const fresh = list.some((m) => m.at && Date.now() - m.at.getTime() < 2 * 864e5);
  const day = (d) => (d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short" }) : "");
  return `<details class="pb-mn">
    <summary class="chip chip-chat${fresh ? " is-new" : ""}" title="Chats that link this patient">${ICONS.sms}<span>Mentioned in ${n} chat${n === 1 ? "" : "s"}</span></summary>
    <div class="pb-mn-pop">
      <strong>Linked in chat</strong>
      ${list.slice(0, 8).map((m) => `<button type="button" class="pb-mn-row" data-mention="${escapeHtml(m.chatId)}" data-msg="${escapeHtml(m.msgId)}">
        <span class="pb-mn-av" style="--h:${hueFromString(m.by)}">${escapeHtml(getInitials(m.by))}</span>
        <span class="pb-mn-t"><b>${escapeHtml(m.by)}${m.kind === "help" ? " · Help" : ""}</b><small>${escapeHtml(m.text || "Linked this patient")}</small></span>
        <em>${escapeHtml(day(m.at))}</em></button>`).join("")}
    </div></details>`;
}

// The Clinical documentation tiles again, as small pills along the bottom of the patient bar.
// Only shown once the bar is compact (styles.css). Same buttons, so they do exactly what the tiles do.
function quickAddHtml() {
  return `<div class="pb-qa" role="toolbar" aria-label="Add to this patient's record">
    <span class="pb-qa-l">Add</span>
    <div class="pb-qa-row">${docActions().map(([label, icon, action]) =>
      `<button type="button" class="doc-tile pb-qa-btn is-${icon}" ${action ? `data-action="${action}"` : `data-soon="${escapeHtml(label)}"`}
        title="${escapeHtml(label)}">${ICONS[icon]}<span>${escapeHtml(DOC_SHORT[icon] || label)}</span></button>`).join("")}</div>
  </div>`;
}

function barHtml(p, today = [], pre = null, allergies = null, mentions = [], extras = null) {
  const age = calcAge(p.dobKey);
  const dob = p.dobKey ? parseDateKey(p.dobKey) : null;
  const dobText = dob ? dob.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : (p.dob || "");
  const tel = toTelHref(p.mobile);
  const mobile = p.mobile ? formatMobile(p.mobile) : "";
  const since = patientSince(pre);
  const nm = /^(.*\S)\s*(#\d+)$/.exec(p.name || "");   // "Ashley Hanna #1": the "#1" sits with the ID
  const name = nm ? nm[1] : (p.name || "");

  // 31 yrs · born 19 Jan 1995 · patient since Mar 2023
  const sub = [
    age != null && `${age} yrs`,
    dobText ? `born ${escapeHtml(dobText)}` : addHtml("dobKey", "date of birth", "No date of birth"),
    since && `patient since ${escapeHtml(since)}`,
  ].filter(Boolean).map((s) => `<span>${s}</span>`).join('<i class="pb-dot" aria-hidden="true"></i>');

  // Today's appointment | things to watch for | other notes
  const groups = [
    today.length ? todayPillHtml(today) : "",
    [allergyChipHtml(allergies), pre && pre.overdue && overdueChipHtml(pre.overdue), p.marketingOk === false && dncChipHtml(p),
      extras && extras.smsStop && smsStopChipHtml(extras.smsStop), extras && holdChipHtml(extras.hold)]
      .filter(Boolean).join(""),
    [
      extras && extras.spend && tierChipHtml(extras.spend),
      extras && tagsBarHtml(extras),
      mentionChipHtml(mentions),
      birthdayChipHtml(dob),
      p.mergedIds && p.mergedIds.length &&
        `<button type="button" class="chip chip-merged" data-action="merge-info">Merged · ${p.mergedIds.length} other ID${p.mergedIds.length > 1 ? "s" : ""}</button>`,
      p.redirectedFrom && `<span class="chip">Opened from merged record ${escapeHtml(p.redirectedFrom)}</span>`,
    ].filter(Boolean).join(""),
  ].filter(Boolean);

  const medicare = p.medicareNo
    ? `<span class="pb-val is-wrap">${escapeHtml(formatMedicare(p.medicareNo))}${
        medicareLooksRight(p.medicareNo) ? "" : ' <span class="missing" title="Saved with Save anyway: check it against their card">not a standard Medicare number</span>'}${
        p.medicareIrn ? ` <span class="pb-age">· Ref ${escapeHtml(p.medicareIrn)}</span>` : ""}${
        p.medicareExp ? ` <span class="pb-age">· Exp ${escapeHtml(formatMedicareExpiry(p.medicareExp))}</span>${
          medicareExpired(p.medicareExp) ? ' <span class="missing">expired</span>' : ""}` : ""}</span>`
    : addHtml("medicareNo", "Medicare");

  return `
    <div class="pb-top">
      <button type="button" class="icon-btn back-btn" aria-label="Back" title="Back">${ICONS.back}</button>
      <span class="pb-avatar" style="--h:${hueFromString(p.name)}">${escapeHtml(getInitials(name))}${
        today.length ? `<i class="pb-av-badge" title="Appointment today">${ICONS.clock}</i>` : ""}</span>
      <div class="pb-main">
        <div class="pb-name-row">
          <h2 class="pb-name serif">${escapeHtml(name)}</h2>
          ${nm || p.pttId ? `<span class="pb-id">${[nm && nm[2], p.pttId && `ID ${p.pttId}`].filter(Boolean).map(escapeHtml).join(" · ")}</span>` : ""}
        </div>
        ${sub ? `<p class="pb-sub">${sub}</p>` : ""}
      </div>
      <div class="pb-actions">
        <div class="pb-contact" role="group" aria-label="Contact ${escapeHtml(p.firstName || name)}">
          ${roundLink(tel && `tel:${tel}`, "phone", "Call", "No mobile number on file")}
          ${tel && can("sms.send")
            ? `<button type="button" class="round-btn" data-action="sms" aria-label="Text" title="Text">${ICONS.sms}</button>`
            : roundLink(tel && `sms:${tel}`, "sms", "SMS", "No mobile number on file")}
          <button type="button" class="round-btn" data-task-picker="patient" data-email="${escapeHtml(p.email || "")}" data-name="${escapeHtml(p.firstName || name)}" aria-label="Email" title="Email">${ICONS.mail}</button>
          <button type="button" class="round-btn" data-action="add-reminder" aria-label="Add reminder" title="Add reminder">${ICONS.bell}</button>
        </div>
        <button type="button" class="btn-ghost sm pb-edit">${ICONS.edit}<span>Edit</span></button>
      </div>
    </div>
    ${groups.length ? `<div class="pb-status">${groups.join('<span class="pb-sep" aria-hidden="true"></span>')}</div>` : ""}
    <dl class="pb-details">
      <div><dt>${ICONS.phone}<span>Mobile</span></dt><dd>${mobile
        ? `<span class="pb-val">${escapeHtml(mobile)}</span>${copyHtml(mobile, "Mobile")}` : addHtml("mobile", "mobile")}</dd></div>
      <div><dt>${ICONS.mail}<span>Email</span></dt><dd>${p.email
        ? `<span class="pb-val" title="${escapeHtml(p.email)}">${escapeHtml(p.email)}</span>${copyHtml(p.email, "Email")}` : addHtml("email", "email")}</dd></div>
      <div><dt>${ICONS.mapPin}<span>Address</span></dt><dd>${p.address
        ? `<span class="pb-val" title="${escapeHtml(p.address)}">${escapeHtml(p.address)}</span>${copyHtml(p.address, "Address")}` : addHtml("street", "address")}</dd></div>
      <div><dt>${ICONS.idCard}<span>Medicare</span></dt><dd>${medicare}</dd></div>
    </dl>`;
}

// Allergies: red with the list, green when none, amber when nothing has been recorded
function allergyChipHtml(al) {
  if (!al) return "";
  if (al.items.length) {
    const shown = al.items.slice(0, 3).join(", ") + (al.items.length > 3 ? ` +${al.items.length - 3}` : "");
    return `<button type="button" class="chip chip-allergy" data-action="go-allergies" title="${escapeHtml(al.items.join(", "))}">${ICONS.alert}<span>Allergies: ${escapeHtml(shown)}</span></button>`;
  }
  return al.known
    ? `<button type="button" class="chip chip-nka" data-action="go-allergies">No known allergies</button>`
    : `<button type="button" class="chip chip-allergy-unknown" data-action="go-allergies">Allergies not recorded</button>`;
}

// "Do not contact" chip: why and when on hover. Care messages are still allowed, so the label says so.
function dncChipHtml(p) {
  const c = p.marketingConsent || {};
  const d = c.at ? new Date(c.at) : null;
  const bits = [
    c.source,
    d && !isNaN(d) ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "",
    c.by && c.by !== "The patient" ? `by ${c.by}` : "",
  ].filter(Boolean).join(" · ");
  const title = `On the do-not-contact list${bits ? ` (${bits})` : ""}${c.note ? `: ${c.note}` : ""}. ` +
    "No marketing or recall emails and texts. Messages about their appointments and care are fine.";
  return `<span class="chip chip-dnc" title="${escapeHtml(title)}">Do not contact · marketing & recall</span>`;
}

// Spend tier (Code.gs → recallSpend_): the last 12 months, from Day Sheet prices.
// The dollars show on hover only for people with Recall settings or billing access.
const TIER_NAMES = { platinum: "Platinum", gold: "Gold", silver: "Silver" };
function tierChipHtml(s) {
  const name = TIER_NAMES[s.tier];
  if (!name) return "";
  const money = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-AU")}`;
  const v = Number(s.visits12) || 0;
  const title = can("recall.manage") || can("billing.view")
    ? `${name}: ${money(s.m12)} in the last 12 months · ${money(s.all)} all time · ${v} visit${v === 1 ? "" : "s"} in 12 months. From Day Sheet prices.`
    : `${name}: one of the clinic's top patients by spend in the last 12 months.`;
  return `<span class="chip chip-tier is-${escapeHtml(s.tier)}" title="${escapeHtml(title)}">${escapeHtml(name)}</span>`;
}

// Tags, with "+ Tag" / "Edit tags" for anyone who can tag patients
function tagsBarHtml(x) {
  const chips = tagChipsHtml(x.tags, x.lib);
  const canTag = can("patients.edit") || can("recall.work") || can("recall.manage");
  if (!chips && !canTag) return "";
  return `${chips}${canTag ? `<button type="button" class="chip chip-addtag" data-action="edit-tags">${
    x.tags && x.tags.length ? "Edit tags" : "+ Tag"}</button>` : ""}`;
}

// "Recall on hold": until a date, or until someone takes it off (Recall → Put on hold)
function holdChipHtml(h) {
  if (!h) return "";
  if (h.until && h.until <= toDateKey()) return "";   // the hold has ended
  const day = (k) => { const d = parseDateKey(k); return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : k; };
  const title = `Recall is on hold${h.until ? ` until ${day(h.until)}` : " until someone takes it off"}${h.reason ? `: ${h.reason}` : ""}${
    h.by ? `. Set by ${h.by}` : ""}.`;
  return `<span class="chip chip-hold" title="${escapeHtml(title)}">${ICONS.clock}<span>Recall on hold${
    h.until ? ` until ${escapeHtml(day(h.until))}` : ""}</span></span>`;
}

// "No texts": the mobile replied STOP, or is on Textmagic's opt-out list (Code.gs → smsOptoutPatients_)
function smsStopChipHtml(s) {
  const d = s.at ? new Date(s.at) : null;
  const when = d && !isNaN(d) ? ` on ${d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}` : "";
  const how = s.source === "Textmagic" ? "Opted out of texts in Textmagic" : "Replied STOP to a text";
  return `<span class="chip chip-nosms" title="${escapeHtml(`${how}${when}. No recall or marketing texts go to this mobile.`)}">${
    ICONS.sms}<span>No texts</span></span>`;
}

// "Overdue treatments" chip with a bubble listing what's due (hover on desktop, tap on iPad)
function overdueChipHtml(value) {
  const lines = toLines(value);
  if (!lines.length) return "";
  return `
    <span class="od-wrap">
      <button type="button" class="chip chip-alert od-chip" aria-describedby="od-tip">
        ${ICONS.alert}<span>Overdue treatments</span><em>${lines.length}</em>
      </button>
      <span class="od-tip" id="od-tip" role="tooltip">
        <strong>Overdue treatments</strong>
        <ul>${lines.map((l) => `<li>${overdueLineHtml(l)}</li>`).join("")}</ul>
      </span>
    </span>`;
}

// "Wrinkle Relaxer - last visit 21/4/2026" → bold name, detail underneath
function overdueLineHtml(line) {
  const m = /^(.+?)\s*(?:\s[-–—]\s|:\s)\s*(.+)$/.exec(line);
  return m
    ? `<b>${escapeHtml(m[1])}</b><small>${escapeHtml(m[2])}</small>`
    : `<b>${escapeHtml(line)}</b>`;
}

function subCard({ key, title, icon = "", body = "", pill = "", tone = "", action = null,
                   field = "", unit = "", extraClass = "", open = false, remember = true, pair = "" }) {
  return `
    <details class="sub-card ${tone ? `tone-${tone}` : ""} ${extraClass}" data-key="${escapeHtml(key)}"${
      pair !== "" ? ` data-pair="${escapeHtml(String(pair))}"` : ""}${
      field ? ` data-field="${escapeHtml(field)}"` : ""}${unit ? ` data-unit="${escapeHtml(unit)}"` : ""} ${
      (remember ? isOpen(key, open) : open) ? "open" : ""}>
      <summary>
        <span class="sum-left">
          ${icon ? `<span class="sum-icon">${ICONS[icon]}</span>` : ""}
          <span class="sum-label">${escapeHtml(title)}</span>
          <span class="hint"${pill ? "" : " hidden"}>${escapeHtml(pill)}</span>
        </span>
        <span class="sum-right">
          ${action ? `<button type="button" class="sum-action" ${action[2]
            ? `data-action="${escapeHtml(action[2])}"`
            : `data-soon="${escapeHtml(action[1])}"`}>${escapeHtml(action[0])}</button>` : ""}
          ${ICONS.chev}
        </span>
      </summary>
      <div class="sub-body">${body}</div>
    </details>`;
}

function preConsultHtml() {
  const loading = `<div class="skeleton xs"></div>`;

  const blocks = PRECONSULT_SECTIONS.map((s) => {
    if (s.today) return `<div class="today-slot">${todayHtml(null)}</div>`;
    if (s.visits) return visitsHtml();
    const loads = s.field || s.custom;
    return subCard({
      key: s.key, title: s.title, icon: s.icon, tone: s.tone, action: s.action,
      field: s.field, unit: s.unit, remember: s.remember !== false,
      pill: loads ? "…" : s.pill,
      body: loads ? loading : `<p class="empty-note">${escapeHtml(s.empty)}</p>`,
    });
  }).join("");

  return `
    <details class="section-card pc-card" data-key="preconsult" ${isOpen("preconsult", true) ? "open" : ""}>
      <summary>
        <span class="pc-head">${ICONS.chev}<span class="pc-head-ic">${ICONS.summary}</span><span class="pc-title">Pre-Consultation Information</span><span class="pc-peek"></span><span class="pc-updated"></span></span>
        <button type="button" class="pc-refresh" data-action="refresh-pc">${ICONS.refresh}<span>Refresh</span></button>
      </summary>
      <div class="section-body pc-body">${blocks}</div>
    </details>`;
}

function visitsHtml() {
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const cards = VISIT_CATEGORIES.flatMap((row, ri) => {
    // Both cards in a row start the same way: open or closed as the row was last left
    const open = isOpen(`visit-${slug(row[0].title)}`, false);
    return row.map((c) => subCard({
      key: `visit-${slug(c.title)}`, title: c.title, tone: c.color,
      field: c.field, unit: "visit|visits", extraClass: "visit-card",
      remember: false, open, pair: ri,
      body: `<div class="skeleton xs"></div>`,
    }));
  }).join("");

  return `
    <div class="visits-block">
      <p class="visits-label">${ICONS.layers}<span>Recent visits by category</span></p>
      <div class="pc-grid pairs">${cards}</div>
    </div>`;
}

// list: null = loading, [] = none, [..] = appointments. errorMsg shows an error state.
function todayHtml(list, errorMsg = "") {
  // Nothing today, still checking, or couldn't load: one quiet line
  if (errorMsg || list === null || !list.length) {
    const text = errorMsg ? escapeHtml(errorMsg) : list === null ? "Checking today's bookings…" : "No appointment today";
    return `
      <div class="today-card is-quiet${errorMsg ? " error" : ""}">
        <span class="today-icon">${ICONS.calendar}</span>
        <div><p class="today-label">Today's appointment</p><p class="today-text">${text}</p></div>
      </div>`;
  }
  // One row per booking: time · services · clinician
  return `
    <div class="today-card">
      <span class="today-icon">${ICONS.calendar}</span>
      <div class="today-main">
        <p class="today-label">${list.length > 1 ? `Today's appointments · ${list.length}` : "Today's appointment"}</p>
        <ul class="today-list">${list.map((a) => `
          <li>
            ${a.time ? `<b class="today-time">${escapeHtml(a.time)}</b>` : ""}
            <span class="today-svc">${escapeHtml((a.services || []).join(", ") || "Appointment")}</span>
            ${a.staff ? `<span class="today-who"><i class="tk-av" style="--h:${hueFromString(a.staff)}">${escapeHtml(getInitials(a.staff))}</i>${escapeHtml(a.staff)}</span>` : ""}
          </li>`).join("")}
        </ul>
      </div>
    </div>`;
}

// Medicare expiry: "03" → "03/", "4" → "04/", so staff only type the numbers. Backspace isn't fought.
function autoExpiry(input) {
  input.addEventListener("input", (e) => {
    const deleting = String(e.inputType || "").startsWith("delete");
    const raw = input.value.trim();
    const sep = /^(\d{1,2})\s*[/.\- ]\s*(\d{0,4})/.exec(raw);   // typed or pasted with its own separator
    let d = sep ? sep[1].padStart(2, "0") + sep[2] : raw.replace(/\D/g, "");
    d = d.slice(0, 6);
    if (d.length === 1 && Number(d) > 1 && !deleting) d = `0${d}`;   // 2–9 can only be 02–09
    const mm = Number(d.slice(0, 2));
    if (d.length >= 2 && (mm < 1 || mm > 12)) d = d.slice(0, 1);    // no month 13, or 00
    const v = d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}`
      : d.length === 2 && !deleting ? `${d}/` : d;
    if (v !== input.value) input.value = v;
  });
}
function dialogHtml() {
  return `
    <dialog class="dialog wide-dialog patient-dialog">
      <form class="dialog-body">
        <h2 class="serif">Edit patient details</h2>
        <div class="field-grid">
          <label class="field"><span>First name</span><input name="firstName" required maxlength="60" /></label>
          <label class="field"><span>Last name</span><input name="lastName" required maxlength="60" /></label>
          <label class="field"><span>Date of birth</span><input name="dobKey" type="date" /></label>
          <label class="field"><span>Mobile</span><input name="mobile" type="tel" maxlength="20" /></label>
          <label class="field full"><span>Email</span><input name="email" type="email" maxlength="120" /></label>
          <label class="field full"><span>Street address</span><input name="street" maxlength="150" autocomplete="off" placeholder="Unit 4/91 Scarborough Beach Rd" /></label>
          <label class="field"><span>Suburb</span><input name="suburb" maxlength="60" autocomplete="off" list="pd-suburb-list" placeholder="Start typing, e.g. Scarb" /></label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            <label class="field"><span>State</span><select name="state" class="fb-select"><option value="">State</option>${
              STATES.map((s) => `<option>${s}</option>`).join("")}</select></label>
            <label class="field"><span>Postcode</span><input name="postcode" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="6019" /></label>
          </div>
          <datalist id="pd-suburb-list"></datalist>
          <p data-role="addr-note" hidden style="grid-column:1/-1;margin:-4px 0 4px;font-size:13px;line-height:1.7"></p>
          <label class="field"><span>Medicare number</span><input name="medicareNo" maxlength="24" placeholder="2123 45670 1" autocomplete="off" />
            <small class="muted">10 digits on the card. If you add the reference number on the end, it goes in its own box.</small></label>
          <label class="field"><span>Medicare reference no.</span><input name="medicareIrn" inputmode="numeric" maxlength="1" placeholder="1–9" autocomplete="off" /></label>
          <label class="field"><span>Medicare expiry</span><input name="medicareExp" inputmode="numeric" maxlength="7" placeholder="MM/YYYY" autocomplete="off" /></label>
          <label class="field full"><span>Patient ID (can't be changed)</span><input name="pttId" disabled /></label>
        </div>
        <p class="form-error" role="alert"></p>
        <div class="dialog-actions">
          <button type="button" class="btn-ghost" data-close>Cancel</button>
          <button type="submit" class="btn-primary">Save changes</button>
        </div>
      </form>
    </dialog>`;
}

function stateHtml(title, msg) {
  return `<div class="state"><strong>${escapeHtml(title)}</strong>${escapeHtml(msg)}<br>
    <button type="button" class="btn-ghost sm retry" data-action="back">Go back</button></div>`;
}

/* ===================== Data ===================== */

async function loadTodayAppts(patient) {
  const data = await fetchDayAppointments(toDateKey());
  const ids = patientIds(patient).map((s) => s.toLowerCase());
  const name = patient.name.toLowerCase();

  return (data.appointments || [])
    .filter((a) => a.patientId
      ? ids.includes(a.patientId.toLowerCase())
      : (a.patientName || "").toLowerCase() === name) // name fallback only when the row has no ID
    .sort((a, b) => a.sortMinutes - b.sortMinutes);
}

/* ===================== Pre-consultation data ===================== */

// A cell with several entries on separate lines becomes a list
function toLines(value) {
  return String(value || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

// Pill wording per section: "3 visits", "0 overdue", "1 active", or the value itself
function pillText(lines, unit) {
  if (unit === "value") {
    if (!lines.length) return "No record";
    return lines.length === 1 && lines[0].length <= 22 ? lines[0] : `${lines.length} records`;
  }
  const [one, many] = (unit || "entry|entries").split("|");
  return `${lines.length} ${lines.length === 1 ? one : many}`;
}

function valueHtml(lines) {
  if (lines.length === 1) return `<p class="pc-value">${escapeHtml(lines[0])}</p>`;
  return `<ul class="pc-list">${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`;
}

function fillPreconsult(root, data, lastUpdated) {
  const updated = root.querySelector(".pc-updated");
  if (updated) updated.textContent = lastUpdated ? `Updated ${formatUpdated(new Date(lastUpdated))}` : "";

  root.querySelectorAll("details[data-field]").forEach((d) => {
    const lines = toLines(data ? data[d.dataset.field] : "");
    const hint = d.querySelector(".hint");
    hint.textContent = pillText(lines, d.dataset.unit);
    // Category bars only show a count when there's something in them
    hint.hidden = d.classList.contains("visit-card") && !lines.length;
    d.classList.toggle("is-empty", !lines.length);

    // Past appointments and the category cards: day cards
    if (d.dataset.key === "past-appts" || d.classList.contains("visit-card")) {
      const prev = d._pa;
      d._pa = { ...paParse(lines), all: prev ? prev.all : false, records: prev ? prev.records : new Map(), formsLoaded: prev ? prev.formsLoaded : false };
      if (d._pa.visits.length) {
        const n = d._pa.visits.length;
        hint.textContent = `${n} ${n === 1 ? "visit" : "visits"}`;
        renderPastAppts(d);
        return;
      }
    }

    d.querySelector(".sub-body").innerHTML = lines.length
      ? valueHtml(lines)
      : `<p class="empty-note">${data ? "Nothing recorded." : "No pre-consultation record found for this patient."}</p>`;
  });
}

function fillPreconsultError(root, err) {
  const msg = err.code === "UNAUTHORIZED"
    ? "Session expired. Log out and back in to load this."
    : "Couldn't load pre-consultation data.";
  root.querySelectorAll("details[data-field]").forEach((d) => {
    const hint = d.querySelector(".hint");
    hint.textContent = "—";
    hint.hidden = false;
    d.querySelector(".sub-body").innerHTML = `<p class="empty-note error">${msg}</p>`;
  });
}

/* ===================== Past appointments: day cards ===================== */

const paKind = (name) => (PA_KINDS.find(([, re]) => re.test(name)) || ["skin"])[0];

// "DermaGlow Standard Neck" under "DermaGlow Standard Face" → "Neck"
function paAddLabel(parent, name) {
  const a = parent.toLowerCase().split(/\s+/);
  const b = name.split(/\s+/);
  let n = 0;
  while (n < b.length - 1 && a[n] === b[n].toLowerCase()) n++;
  return n >= 2 ? b.slice(n).join(" ") : name;
}

// "2/9/2026 - Peel (Clinician), [StimPeel] Add on Peel 2 areas (Dr Teh)" → one visit, newest first
function paParse(lines) {
  const byDay = new Map();
  const other = [];
  lines.forEach((line) => {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-\s*(.+)$/.exec(line);
    const date = m && new Date(+m[3], +m[2] - 1, +m[1]);
    if (!date || isNaN(date)) { other.push(line); return; }
    const key = toDateKey(date);
    const v = byDay.get(key) || { key, date, items: [] };
    byDay.set(key, v);
    const items = v.items;

    // Split on "), " so names with their own brackets, e.g. "Review 15(post treatment)", stay whole
    const parts = m[4].split(/\)\s*,\s*/);
    parts.forEach((raw, i) => {
      const txt = (i < parts.length - 1 ? `${raw})` : raw).trim();
      if (!txt) return;
      const w = /^(.*\S)\s+\(([^()]*)\)$/.exec(txt);   // last "(Clinician)"
      let name = (w ? w[1] : txt).replace(/^\*+/, "").trim();
      const who = w ? w[2].trim() : "";
      const add = /^\[[^\]]*\]\s*add[\s-]*on\s+/i.exec(name);
      if (add) name = name.slice(add[0].length);
      name = name.replace(PA_TRIM, "").trim();
      if (!name) return;

      const grp = !add && PA_GROUPS.map((g) => [g, g.re.exec(name)]).find(([, x]) => x);
      if (grp) {
        const [g, x] = grp;
        const area = x[1].trim();
        const prev = items.find((it) => it.group === g.name && it.who === who);
        if (prev) { if (!prev.areas.includes(area)) prev.areas.push(area); return; }
        items.push({ name: g.name, group: g.name, areas: [area], adds: [], who, kind: paKind(g.name) });
        return;
      }
      if (add) {
        const parent = [...items].reverse().find((it) => !it.group);
        if (parent) { parent.adds.push(paAddLabel(parent.name, name)); return; }
      }
      items.push({ name, group: "", areas: [], adds: [], who, kind: paKind(name) });
    });
  });
  const visits = [...byDay.values()].filter((v) => v.items.length).sort((a, b) => b.date - a.date);
  return { visits, other };
}

function paAgo(d) {
  const days = Math.floor((Date.now() - d.getTime()) / 864e5);
  if (days < 1) return "Today";
  if (days < 14) return `${days} day${days === 1 ? "" : "s"} ago`;
  if (days < 63) return `${Math.round(days / 7)} wks ago`;
  if (days < 365) return `${Math.max(2, Math.round(days / 30.4))} mths ago`;
  const y = Math.floor(days / 365);
  return `${y} yr${y === 1 ? "" : "s"} ago`;
}

// A badge (or a line in its menu): summaries open the notes panel, records open their form or file
function paRecHtml(r, cls, text) {
  const title = escapeHtml(r.label || "");
  if (r.photoId) {
    return `<button type="button" class="${cls}" data-pa-photo="${escapeHtml(r.photoId)}" title="${title}">${text}</button>`;
  }
  if (r.summaryId) {
    return `<button type="button" class="${cls}" data-pa-summary="${escapeHtml(r.summaryId)}" title="${title}">${text}</button>`;
  }
  if (!r.href) return `<span class="${cls}" title="${title} (no file attached)">${text}</span>`;
  // Every record opens in a new tab, so staff can keep the patient page open
  const rel = /^https?:\/\//i.test(r.href) ? "noopener noreferrer" : "noopener";
  return `<a class="${cls}" href="${escapeHtml(r.href)}" target="_blank" rel="${rel}" title="${title}">${text}</a>`;
}

function paBadgesHtml(recs, missing) {
  const by = new Map();
  (recs || []).forEach((r) => {
    if (!PA_BADGES[r.kind]) return;
    if (!by.has(r.kind)) by.set(r.kind, []);
    by.get(r.kind).push(r);
  });
  const html = Object.keys(PA_BADGES).filter((k) => by.has(k)).map((k) => {
    const b = PA_BADGES[k];
    const list = by.get(k);
    const draft = list.some((r) => r.draft) ? " is-draft" : "";   // brown while the notes are a draft
    // Treatment records: "Txr - WR" when every record that day is the same treatment (the full name shows on hover)
    const shorts = [...new Set(list.map((r) => r.short || ""))];
    const text = k === "tx" && shorts.length === 1 && shorts[0] ? `Txr - ${shorts[0]}` : b.short;
    if (list.length === 1) return paRecHtml(list[0], `pa-bdg is-${k}${draft}`, escapeHtml(text));
    return `<details class="pa-bdg-menu"><summary class="pa-bdg is-${k}${draft}">${escapeHtml(text)} ×${list.length}</summary>
      <div class="pa-bdg-pop">${list.map((r) => paRecHtml(r, `pa-pop-item${r.draft ? " is-draft" : ""}`, escapeHtml(r.label || b.full))).join("")}</div></details>`;
  }).join("") + (missing ? '<span class="pa-bdg is-missing" title="Injectables were booked but there\'s no treatment record for this day">No Tx Record</span>' : "");
  return html ? `<div class="pa-badges">${html}</div>` : "";
}


function paCardHtml(v, recs, formsLoaded) {
  const day = v.date.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });
  const missing = formsLoaded && !!paTxCheckFrom && v.key >= paTxCheckFrom && v.key < toDateKey()
    && v.items.some((it) => it.kind === "inj") && !(recs || []).some((r) => r.kind === "tx");
  return `
    <article class="pa-card${missing ? " is-missing" : ""}">
      <div class="pa-date"><b>${escapeHtml(day)}</b><span>${escapeHtml(paAgo(v.date))}</span></div>
      <ul class="pa-items">${v.items.map((it) => `
        <li class="pa-item"><i class="pa-dot is-${it.kind}" aria-hidden="true"></i>
          <div>${escapeHtml(it.name)}${it.areas.map((a) => ` <span class="pa-area">${escapeHtml(a)}</span>`).join("")}${
            it.who ? ` <span class="pa-who">· ${escapeHtml(it.who)}</span>` : ""}${
            it.adds.length ? `<div class="pa-adds">${it.adds.map((a) => `+ ${escapeHtml(a)}`).join(" · ")}</div>` : ""}</div></li>`).join("")}
      </ul>
      ${paBadgesHtml(recs, missing)}
    </article>`;
}

function renderPastAppts(card) {
  const st = card._pa;
  if (!st) return;
  if (!card.open) { st.stale = true; return; }   // drawn when it's opened (the visit count is already shown)
  st.stale = false;
  const limit = card.classList.contains("visit-card") ? PA_SHOW_CATEGORY : PA_SHOW;
  const shown = st.all ? st.visits : st.visits.slice(0, limit);
  const kinds = new Set(shown.flatMap((v) => v.items.map((it) => it.kind)));

  // The colour legend only helps when there's more than one kind to tell apart
  let html = kinds.size > 1 ? `<div class="pa-legend">${Object.keys(PA_KIND_LABEL).filter((k) => kinds.has(k)).map((k) =>
    `<span><i class="pa-dot is-${k}" aria-hidden="true"></i>${PA_KIND_LABEL[k]}</span>`).join("")}</div>` : "";
  let year = null;
  shown.forEach((v) => {
    const y = v.date.getFullYear();
    if (y !== year) {
      if (year !== null) html += "</div>";
      html += `<p class="pa-year">${y}</p><div class="pa-grid">`;
      year = y;
    }
    html += paCardHtml(v, st.records.get(v.key), st.formsLoaded);
    });
  if (year !== null) html += "</div>";

  const more = st.visits.length - shown.length;
  if (more > 0) {
    const newest = st.visits[limit].date.getFullYear();
    const oldest = st.visits[st.visits.length - 1].date.getFullYear();
    html += `<button type="button" class="pa-more" data-action="pa-more">Show ${more} older visit${more === 1 ? "" : "s"} (${
      oldest === newest ? oldest : `${oldest} to ${newest}`})</button>`;
  } else if (st.all && st.visits.length > limit) {
    html += `<button type="button" class="pa-more" data-action="pa-more">Show fewer</button>`;
  }
  if (st.other.length) html += `<ul class="pc-list pa-other">${st.other.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`;
  card.querySelector(".sub-body").innerHTML = html;
}

// list: [{ dateKey, kind, href | summaryId, label }]. formsLoaded: records were read, so "No Tx Record" is trustworthy.
// Goes to Past appointments AND every category card.
function setPastApptRecords(root, list, formsLoaded) {
  const map = new Map();
  (list || []).forEach((r) => {
    if (!r.dateKey || !r.kind) return;
    if (!map.has(r.dateKey)) map.set(r.dateKey, []);
    map.get(r.dateKey).push(r);
  });
  root.querySelectorAll('details[data-key="past-appts"], details.visit-card').forEach((card) => {
    if (!card._pa) { card._pa = { visits: [], other: [], all: false, records: map, formsLoaded }; return; }
    card._pa.records = map;
    card._pa.formsLoaded = formsLoaded;
    if (card._pa.visits.length) renderPastAppts(card);
  });
}

/* ===================== Reminders ===================== */

function remindersHtml(tasks) {
  const today = toDateKey();
  const todayDate = parseDateKey(today);

  return `<ul class="task-list">${tasks.map((t) => {
    const dueKey = String(t.dueDate || "").trim();
    const due = parseDateKey(dueKey);
    const days = due && todayDate ? Math.round((due - todayDate) / 864e5) : null;
    const overdue = days !== null && days < 0;
    const tone = !due ? "is-none" : overdue ? "is-late" : days === 0 ? "is-today" : "";
    const dueLabel = !due ? (dueKey ? `Due ${dueKey}` : "No due date")
      : overdue ? `${-days} day${days === -1 ? "" : "s"} overdue`
      : days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : `Due in ${days} days`;
    const status = String(t.status || "Open").trim();
    const comments = Array.isArray(t.notes) ? t.notes.length : 0;
    const who = String(t.assignedToName || "").trim();

    const badge = due
      ? `<span class="rmd-date ${tone}"><b>${due.getDate()}</b><small>${escapeHtml(
          due.toLocaleDateString("en-AU", { month: "short" }))}</small></span>`
      : `<span class="rmd-date is-none"><b>–</b><small>Date</small></span>`;

    const meta = [
      `<span class="rmd-due ${tone}">${escapeHtml(dueLabel)}</span>`,
      who
        ? `<span class="rmd-who"><span class="tk-av" style="--h:${hueFromString(who)}">${escapeHtml(getInitials(who))}</span>For ${escapeHtml(who)}</span>`
        : `<span class="rmd-who">For anyone</span>`,
      t.createdBy ? `<span>Added by ${escapeHtml(t.createdBy)}</span>` : "",
      comments ? `<span>${comments} comment${comments === 1 ? "" : "s"}</span>` : "",
      status.toLowerCase() !== "open" ? statusPillHtml(t) : "",
    ].filter(Boolean).join("");

    return `
      <li class="task has-action rmd${overdue ? " is-overdue" : ""}">
        ${badge}
        <div class="task-main is-clickable" data-action="task-open" data-id="${escapeHtml(t.id)}" role="button" tabindex="0"
          title="Open this reminder">
          <span class="task-text">${escapeHtml(t.taskText || "Untitled reminder")}</span>
          <span class="rmd-meta">${meta}</span>
        </div>
        <button type="button" class="task-done" data-action="task-done" data-id="${escapeHtml(t.id)}" title="Mark as done">${ICONS.tick}Done</button>
      </li>`;
  }).join("")}</ul>`;
}

/* ===================== Social history ===================== */

// "Aug 13, 2026"
function shortDate(r) {
  if (!r.date) return r.dateText || "Undated";
  return `${r.date.toLocaleString("en-US", { month: "short" })} ${r.date.getDate()}, ${r.date.getFullYear()}`;
}

function socialHistoryHtml(entries) {
  return `<div class="sh-list">${entries.map((e) => `
      <div class="sh-entry">
        <p class="sh-head">
          <span class="sh-date">${escapeHtml(shortDate(e))}</span>
          ${e.staff ? `<span class="sh-staff">· ${escapeHtml(e.staff)}</span>` : ""}
          ${e.matchedByName ? `<span class="task-flag neutral">Matched by name</span>` : ""}
        </p>
        ${socialHistoryBodyHtml(e.text)}
      </div>`).join("")}</div>`;
}

/* ===================== Master plan ===================== */

// A consultation's plan as the editable model (structured sidecar, or the plan text), or null
function consultPlanOf(r) {
  if (!r || !r.soap) return null;
  return planFromSidecar(readSidecar(r.soap)) || planFromText(extractSection(r.soap, "TREATMENT PLAN"));
}

/* ===================== Treatment Plan section ===================== */
// The notes panel saves a hidden copy of the plan inside the notes (<!-- STRUCTURED_SIDECAR:… -->)
// so it can reopen it exactly. It's for the editor, not for reading: leave it out of everything shown here.
// (Apply to master plan still reads it from the full notes, which aren't changed.)
const isSidecarLine = (s) => /<!--|-->|STRUCTURED_SIDECAR/i.test(String(s || ""));
const cleanLines = (arr) => (Array.isArray(arr) ? arr.filter((l) => !isSidecarLine(l)) : []);

function cleanPlan(p) {
  const parsed = p.parsed || {};
  return {
    ...p,
    plan: String(p.plan || "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/^.*STRUCTURED_SIDECAR.*$/gm, "")
      .trim(),
    parsed: {
      ...parsed,
      intro: cleanLines(parsed.intro),
      timeline: cleanLines(parsed.timeline),
      concerns: (parsed.concerns || []).map((c) => ({
        ...c,
        description: cleanLines(c.description),
        area: cleanLines(c.area),
        treatment: cleanLines(c.treatment),
        frequency: cleanLines(c.frequency),
        quote: cleanLines(c.quote),
        comments: cleanLines(c.comments),
      })),
    },
  };
}

function treatmentPlansSectionHtml() {
  return `
    <details class="section-card tp-card" data-key="tp-section" ${isOpen("tp-section", true) ? "open" : ""}>
      <summary>
        <span class="pc-head">${ICONS.chev}<span class="tp-head-ic">${ICONS.route}</span><span class="pc-title">Treatment Plan</span><span class="hint tp-count">…</span></span>
      </summary>
      <div class="mp-wrap" data-role="mpbar"><div class="skeleton sm"></div></div>
      <details class="tp-history" data-key="tp-history" ${isOpen("tp-history", false) ? "open" : ""}>
        <summary>
          <span class="tp-hist-title">Consultation plans</span>
          <span class="hint tp-hist-count">…</span>
          ${ICONS.chev}
        </summary>
        <div class="section-body tp-body"><div class="skeleton sm"></div></div>
      </details>
    </details>`;
}

function renderTreatmentPlans(root, records) {
  const section = root.querySelector('details[data-key="tp-section"]');
  if (!section) return;

  const plans = allTreatmentPlans(records).map(cleanPlan);
  const dates = new Set(plans.map((p) => (p.date ? toDateKey(p.date) : p.dateText)));
  const newest = plans.find((p) => p.date);
  section.querySelector(".tp-hist-count").textContent = plans.length
    ? `${dates.size} consultation${dates.size === 1 ? "" : "s"}${newest ? ` · latest ${formatShortDate(newest.date)}` : ""}`
    : "None yet";

  const body = section.querySelector(".tp-body");
  if (!plans.length) {
    body.innerHTML = `<p class="empty-note">No treatment plans on record.</p>`;
    return;
  }

  // Group by record date (records are already newest first)
  const groups = new Map();
  plans.forEach((p) => {
    const key = p.date ? toDateKey(p.date) : `undated-${p.dateText}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  });

  body.innerHTML = [...groups.values()].map((g, i) => planGroupHtml(g, i === 0)).join("");
}

function planGroupHtml(group, isLatest) {
  const first = group[0];
  const dateText = first.date ? formatShortDate(first.date) : (first.dateText || "Undated");
  const staff = [...new Set(group.map((p) => p.staff).filter(Boolean))].join(", ");
  const shown = group.map(planConcerns);
  const concerns = shown.reduce((n, list) => n + list.length, 0);
  const areas = shown.reduce((n, list) => n + list.reduce((m, c) => m + areaCount(c), 0), 0);
  // Consultations here whose plan can go into the master plan
  const addable = group.filter((p) => { const c = consultPlanOf(p); return c && c.intent !== "reviewing_existing" && c.concerns.length; });
  const kind = addable.length ? "plan" : concerns ? "manual" : "review";
  const state = kind === "plan" ? '<span class="tp-state" hidden></span>'   // filled in once the master plan has loaded
    : kind === "review" ? '<span class="tp-state">Review only</span>'
    : '<span class="tp-state" title="This older plan can\'t be read as concerns. Use + Add a treatment on the treatment plan.">Add by hand</span>';
  const editBtn = (p) => `<button type="button" class="tp-edit" data-action="tp-edit" data-rid="${escapeHtml(p.id)}"
    title="Open this consultation's notes">${ICONS.edit}<span>${can("consult.record") ? "Edit" : "Notes"}</span></button>`;

  return `
    <details class="tp-record" data-kind="${kind}"${
      addable.length ? ` data-rids="${escapeHtml(addable.map((p) => p.id).join(" "))}"` : ""} ${isLatest ? "open" : ""}>
      <summary>
        <span class="sum-left">
          <span class="tp-date">${escapeHtml(dateText)}</span>
          ${staff ? `<span class="tp-by">${escapeHtml(staff)}</span>` : ""}
          ${concerns ? `<span class="hint">${concerns} ${concerns === 1 ? "concern" : "concerns"}${
            areas ? ` · ${areas} ${areas === 1 ? "area" : "areas"}` : ""}</span>` : ""}
          ${state}
          ${isLatest ? `<span class="tp-latest">Latest</span>` : ""}
          ${group.some((p) => p.matchedByName) ? `<span class="task-flag neutral">Matched by name</span>` : ""}
        </span>
        <span class="tp-sum-right">
          ${group.length === 1 ? editBtn(first) : ""}
          ${addable.length ? `<button type="button" class="tp-apply" data-action="mp-apply" data-rid="${escapeHtml(addable[0].id)}">Add to master plan</button>` : ""}
          ${ICONS.chev}
        </span>
      </summary>
      <div class="tp-record-body">${group.map((p) => (group.length > 1
        ? `<div class="tp-rec-bar"><span>${escapeHtml(p.staff || "Consultation")}</span>${editBtn(p)}</div>` : "") + planBodyHtml(p)).join("")}</div>
    </details>`;
}

// "In the master plan" / "Not added yet" on each consultation plan. sources = the consultations the master plan was built from.
function markPlanStates(root, sources) {
  root.querySelectorAll('.tp-record[data-kind="plan"]').forEach((d) => {
    const badge = d.querySelector(".tp-state");
    const btn = d.querySelector(".tp-apply");
    if (!badge) return;
    if (!sources) { badge.hidden = true; return; }
    const ids = (d.dataset.rids || "").split(" ").filter(Boolean);
    const todo = ids.filter((id) => !sources.includes(id));
    badge.hidden = false;
    badge.textContent = todo.length ? "Not added yet" : "In the master plan";
    badge.className = `tp-state ${todo.length ? "is-new" : "is-in"}`;
    if (btn) {
      btn.dataset.rid = todo[0] || ids[0];
      btn.textContent = todo.length ? "Add to master plan" : "Compare with master plan";
      btn.classList.toggle("is-primary", todo.length > 0);
    }
  });
}


function planBodyHtml(p) {
  const { intro, timeline } = p.parsed;
  const concerns = planConcerns(p);

  // Unstructured plans (e.g. "REVIEW OF EXISTING PLAN") show as a clean note
  if (!concerns.length && !timeline.length) {
    return `<div class="tp-note">${escapeHtml(p.plan)}</div>`;
  }

  // The timeline comes from the plan's saved steps (each linked to its concern); older plans fall back to the text
  const consult = consultPlanOf(p);
  const steps = consult && consult.intent !== "reviewing_existing" && consult.timeline.some((t) => t.date || t.treatment);

  return `
    ${intro.length ? `<div class="tp-note">${intro.map(escapeHtml).join("<br>")}</div>` : ""}
    ${concerns.map(concernHtml).join("")}
    ${steps ? planTimelineHtml(consult) : timeline.length ? timelineHtml(timeline) : ""}`;
}

// The concerns to show for one consultation: the structured plan when there is one, otherwise what the plan text gives
function planConcerns(p) {
  const consult = consultPlanOf(p);
  if (consult && consult.intent !== "reviewing_existing" && consult.concerns.length) return consult.concerns;
  return p.parsed.concerns.map((c) => {
    const cat = canonicalCategory(c.title);
    return {
      concern_category: cat,
      title: cat ? "" : c.title,
      description: c.description.join(" "),
      area: c.area.join(", "),
      treatment: c.treatment.join("\n"),
      frequency_interval: c.frequency.join("\n"),
      quote: c.quote.join("\n"),
      comments: c.comments.join("\n"),
    };
  });
}

const areaKey = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

// One row per treatment: its area (the concern's area when it has none of its own), how often, quote and comment
function concernRows(c) {
  const names = treatmentLines(c);
  if (!names.length) {
    return [{ area: String(c.area || "").trim(), name: "", freq: String(c.frequency_interval || "").trim(),
      quote: String(c.quote || "").trim(), note: "" }];
  }
  const areas = rowAreas(c);
  const labels = scheduleLabels(c);
  const sch = schedulesOf(c);
  const quotes = quoteRows(c);
  const rows = names.map((name, i) => {
    let freq = labels[i] || "";
    let note = (sch[i] && sch[i].note) || "";
    if (note && freq === note) note = "";                                   // couldn't be read as a schedule: it's the frequency
    else if (note && freq.endsWith(` · ${note}`)) freq = freq.slice(0, -(note.length + 3));
    return { area: String(areas[i] || c.area || "").trim(), name, freq, quote: quoteShown(quotes[i] || "", name), note };
  });
  // One frequency written for several treatments (older plans) applies to all of them
  const freqs = String(c.frequency_interval || "").split(/\n+/).map((s) => s.trim()).filter((s) => s && s !== "—");
  if (rows.length > 1 && freqs.length === 1 && !Array.isArray(c.schedules)) {
    rows.forEach((r) => { if (!r.freq) r.freq = rows[0].freq; });
  }
  return rows;
}

// Same-area rows sit together, in the order their area first appears
function areaGroups(rows) {
  const map = new Map();
  rows.forEach((r) => {
    const k = areaKey(r.area);
    if (!map.has(k)) map.set(k, { area: r.area, rows: [] });
    map.get(k).rows.push(r);
  });
  return [...map.values()];
}

const areaCount = (c) => new Set(concernRows(c).map((r) => areaKey(r.area)).filter(Boolean)).size;

// Quote with the dollar amounts in bold: "$998 for 2 applicators"
const priceHtml = (s) => escapeHtml(s)
  .replace(/\$\s?\d[\d,]*(?:\.\d{1,2})?/g, (m) => `<b class="concern-price">${m}</b>`)
  .replace(/\n/g, "<br>");
const ctxNone = (t) => `<span class="ctx-none">${t}</span>`;

// The concern's colour from Treatment plan settings ("" = not known: the card keeps its A/B/C colour)
function concernColour(cat) {
  if (!cat) return "";
  const k = conLook.get(cat) || conLook.get(canonicalCategory(cat));
  const col = (k && k.colour) || CONCERN_COLOURS[cat] || CONCERN_COLOURS[canonicalCategory(cat)] || "";
  return /^#[0-9a-f]{3,8}$/i.test(col) ? col : "";
}
const toneStyle = (col) => (col ? ` style="--c:${col};--cb:color-mix(in srgb, ${col} 7%, #fff)"` : "");

function concernHtml(c, i) {
  const cat = c.concern_category || "";
  const heading = cat ? conLookOf(cat).label : (c.title || c.description || "Concern");
  const sub = cat || c.title ? c.description : "";
  const rows = concernRows(c);
  const groups = areaGroups(rows);
  const named = groups.filter((g) => g.area).length;
  const hasNote = rows.some((r) => r.note);   // no comments in this concern: the Comment column is left out

  const body = groups.map((g) => `<tbody class="ctx-grp">${g.rows.map((r, k) => `
    <tr>
      ${k ? "" : `<td class="ctx-area"${g.rows.length > 1 ? ` rowspan="${g.rows.length}"` : ""}><span>${ICONS.mapPin}${
        g.area ? escapeHtml(g.area) : "<em>Area not set</em>"}</span></td>`}
      <td class="ctx-tx" data-lbl="Treatment">${r.name ? escapeHtml(r.name) : ctxNone("Not recorded")}</td>
      <td data-lbl="Frequency"${r.freq ? "" : ' class="is-empty"'}>${r.freq ? escapeHtml(r.freq).replace(/\n/g, "<br>") : ctxNone("Not discussed")}</td>
      <td data-lbl="Quote"${r.quote ? "" : ' class="is-empty"'}>${r.quote ? priceHtml(r.quote) : ctxNone("Not discussed")}</td>
      ${hasNote ? `<td class="ctx-note${r.note ? "" : " is-empty"}" data-lbl="Comment">${r.note ? escapeHtml(r.note) : ctxNone("—")}</td>` : ""}
    </tr>`).join("")}</tbody>`).join("");

  return `
    <article class="concern"${cat ? ` data-con="${escapeHtml(cat)}"` : ""}${toneStyle(concernColour(cat))}>
      <header class="concern-head">
        <span class="concern-badge">${String.fromCharCode(65 + i)}</span>
        <div class="concern-titles">
          <h4${cat ? " data-con-label" : ""}>${escapeHtml(heading)}</h4>
          ${sub ? `<p>${escapeHtml(sub)}</p>` : ""}
        </div>
        ${named ? `<span class="concern-count">${named} ${named === 1 ? "area" : "areas"}</span>` : ""}
      </header>
      <table class="concern-tx${hasNote ? "" : " no-note"}">
        <colgroup><col class="c-area"><col class="c-tx"><col class="c-freq"><col class="c-quote">${hasNote ? '<col class="c-note">' : ""}</colgroup>
        <thead><tr><th>${ICONS.mapPin}Area</th><th>Treatment</th><th>Frequency</th><th>Quote</th>${hasNote ? "<th>Comment</th>" : ""}</tr></thead>
        ${body}
      </table>
      ${c.comments ? `<div class="concern-note">${ICONS.sms}<span>${escapeHtml(c.comments).replace(/\n/g, "<br>")}</span></div>` : ""}
    </article>`;
}

// "August 2026" -> "Aug 2026" (other labels unchanged)
function shortMonth(label) {
  const m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(label || "");
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}` : (label || "");
}

// [1] -> "visit 1", [1, 4] -> "visits 1 and 4", [1, 2, 4] -> "visits 1, 2 and 4"
function visitList(nums) {
  if (nums.length === 1) return `visit ${nums[0]}`;
  return `visits ${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`;
}

function timelineHtml(lines) {
  const { visits, notes } = parseTimeline(lines);
  if (!visits.length) return "";

  const labelled = visits.filter((v) => v.label);
  const span = labelled.length > 1
    ? `${shortMonth(labelled[0].label)} to ${shortMonth(labelled[labelled.length - 1].label)}`
    : "";
  const summary = `${visits.length} ${visits.length === 1 ? "visit" : "visits"}${span ? ` · ${span}` : ""}`;

  const notesHtml = notes.map((n) => `
    <div class="tl-note">
      ${ICONS.alert}
      <div>
        <strong>${escapeHtml(n.label)}</strong>
        <span class="tl-applies">(${visitList(n.visits)})</span>
        <div>${escapeHtml(n.text)}</div>
      </div>
    </div>`).join("");

  const stepsHtml = visits.map((v, i) => `
    <div class="tl-step">
      <span class="tl-num">${i + 1}</span>
      <span class="tl-mon">${escapeHtml(shortMonth(v.label) || "Planned")}</span>
      <div class="tl-card">
        ${v.items.map((it) => `
          <div class="tl-tx">
            <b>${escapeHtml(it.name)}</b>
            ${it.detail ? `<span>${escapeHtml(it.detail)}</span>` : ""}
          </div>`).join("")}
        ${v.notes.length ? `<span class="tl-warn">${ICONS.alert}Instructions</span>` : ""}
      </div>
    </div>`).join("");

  return `
    <div class="tp-timeline">
      <div class="tl-top">
        <p class="tp-label">${ICONS.route}<span>Suggested timeline</span></p>
        <span class="tl-count">${escapeHtml(summary)}</span>
      </div>
      ${notesHtml}
      <div class="tl-scroll">
        <div class="tl-steps" style="--steps:${visits.length}">${stepsHtml}</div>
      </div>
    </div>`;
}


/* ===================== Timeline from the plan's saved steps ===================== */

// Concern names and colours from Treatment plan settings (filled in when the master plan loads)
const conLook = new Map();
const conLookOf = (name) => conLook.get(name) || conLook.get(canonicalCategory(name))
  || { label: name, colour: CONCERN_COLOURS[name] || "#888780" };

// The settings arrived after the timelines were drawn: put the clinic's names and colours on them
function paintConcerns(root) {
  root.querySelectorAll(".tl-tx[data-con], .concern[data-con]").forEach((n) => {
    const k = conLookOf(n.dataset.con);
    if (n.classList.contains("tl-tx")) n.style.setProperty("--c", k.colour);
    else {
      const col = concernColour(n.dataset.con);
      if (col) {
        n.style.setProperty("--c", col);
        n.style.setProperty("--cb", `color-mix(in srgb, ${col} 7%, #fff)`);
      }
    }
    const label = n.querySelector("[data-con-label]");
    if (label) label.textContent = k.label;
  });
}

// consult = the plan model (planFromSidecar / planFromText): steps grouped by month, each treatment tagged with its concern
function planTimelineHtml(consult) {
  const cons = new Map(consult.concerns.filter((c) => c.key).map((c) => [c.key, c]));
  // A step not linked to a concern: the concern whose treatments share a word with it (older plans), else none
  const SKIP = new Set(["full", "face", "area", "areas", "session", "sessions", "treatment", "with"]);
  const words = (s) => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !SKIP.has(w));
  const guess = (name) => {
    const w = new Set(words(name));
    return w.size ? consult.concerns.find((x) => words(x.treatment).some((y) => w.has(y))) || null : null;
  };
  const groups = new Map();
  consult.timeline.forEach((t, i) => {
    if (!t.date && !t.treatment) return;
    const mk = monthKey(t.date);
    const id = mk || `x-${t.date || i}`;
    if (!groups.has(id)) groups.set(id, { mk, label: mk ? monthLabel(mk) : (t.date || "Planned"), items: [], notes: [] });
    const g = groups.get(id);
    const c = cons.get(t.concern) || null;
    String(t.treatment || "").split(/\n+/).map((s) => s.replace(/^[-•*]\s*/, "").trim()).filter(Boolean)
      .forEach((name) => g.items.push({ name, c: c || guess(name) }));
    if (t.pretreatment_instructions) g.notes.push(t.pretreatment_instructions);
  });
  // Months in order; steps without a readable month keep their place at the end
  const visits = [...groups.values()].sort((a, b) => (a.mk && b.mk ? a.mk.localeCompare(b.mk) : a.mk ? -1 : b.mk ? 1 : 0));
  if (!visits.length) return "";

  const dated = visits.filter((v) => v.mk);
  const span = dated.length > 1 ? `${dated[0].label} to ${dated[dated.length - 1].label}` : "";
  const summary = `${visits.length} ${visits.length === 1 ? "visit" : "visits"}${span ? ` · ${span}` : ""}`;

  // The same instructions on several visits are shown once
  const notes = new Map();
  visits.forEach((v, i) => v.notes.forEach((text) => {
    if (!notes.has(text)) notes.set(text, []);
    if (!notes.get(text).includes(i + 1)) notes.get(text).push(i + 1);
  }));
  const notesHtml = [...notes.entries()].map(([text, nums]) => `
    <div class="tl-note">
      ${ICONS.alert}
      <div>
        <strong>Before treatment</strong>
        <span class="tl-applies">(${visitList(nums)})</span>
        <div>${escapeHtml(text).replace(/\n/g, "<br>")}</div>
      </div>
    </div>`).join("");

  const txHtml = ({ name, c }) => {
    if (!c) {
      return `<div class="tl-tx is-loose"><b>${escapeHtml(name)}</b>
        <span class="tl-con is-loose" title="This treatment isn't listed under any concern in this plan">Not in a concern above</span></div>`;
    }
    const cat = c.concern_category;
    const look = conLookOf(cat);
    return `<div class="tl-tx has-con"${cat ? ` data-con="${escapeHtml(cat)}"` : ""} style="--c:${escapeHtml(cat ? look.colour : "#94a3b8")}">
      <b>${escapeHtml(name)}</b>
      <span class="tl-con"><i></i>${escapeHtml(String(c.key).toUpperCase())} · <span data-con-label>${
        escapeHtml(cat ? look.label : (c.description || "Concern").slice(0, 40))}</span></span>
    </div>`;
  };

  const stepsHtml = visits.map((v, i) => `
    <div class="tl-step">
      <span class="tl-num">${i + 1}</span>
      <span class="tl-mon">${escapeHtml(v.label)}</span>
      <div class="tl-card">
        ${v.items.map(txHtml).join("")}
        ${v.notes.length ? `<span class="tl-warn">${ICONS.alert}Instructions</span>` : ""}
      </div>
    </div>`).join("");

  return `
    <div class="tp-timeline">
      <div class="tl-top">
        <p class="tp-label">${ICONS.route}<span>Suggested timeline</span></p>
        <span class="tl-count">${escapeHtml(summary)}</span>
      </div>
      ${notesHtml}
      <div class="tl-scroll">
        <div class="tl-steps" style="--steps:${visits.length}">${stepsHtml}</div>
      </div>
    </div>`;
}
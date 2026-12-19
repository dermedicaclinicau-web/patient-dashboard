// Fill in a published form for a patient: #/fill/<patientId>/<templateId>
// View a saved one:                      #/form-record/<submissionId>
import { getFormTemplate, getFormVersion, getLetterhead, categoryLabel, listPublishedForms } from "./form-templates.js";
import { fetchPatientRecords } from "./records.js";
import { fetchBillingAndRx } from "./billing-rx-view.js";
import { esc, svg, ICONS, FIELD_TYPES, renderField, normaliseField, watermarkHtml, canRequire,
  choiceList, otherLabel, syncChoiceExtras, readExtras, writeExtras, readImageQs, writeImageQs, STAFF_FILLS,
  tableCols, tableMax, tableRowHtml, syncTableRows, tableClick, tableTotal, tableRecalc, spanClass, syncButtons,
  readTableDisc, readTablePays, tableInvRead, tableInvWrite, tableInvoice, apptFillOn, apptMatch } from "./form-fields.js";
import { listMarkingSets, markSummary } from "./marking-sets.js";
import { evaluateCalcs, formatCalc } from "./form-calc.js";
import { fetchDayAppointments } from "./appointments.js";
import { letterheadHtml, DEFAULT_LETTERHEAD } from "./form-letterhead.js";
import { getPatient, patientIds, formatMedicare, formatMedicareExpiry } from "./patients.js";
import { saveSubmission, getSubmission, listSubmissionsForPatient } from "./form-submissions.js";
import { confirmDialog } from "./dialog.js";
import { showToast, formatDobLong, formatMobile } from "./utils.js";
import { refreshPrinterStatus } from "./printer-status.js";
import { queueDelivery, takeDelivery, openEmailComposer, sendToPrinter, deliveriesHtml, deliveryError, downloadFormPdf, printFormHere } from "./form-delivery.js";
import { conditionPasses, visibleIds } from "./form-conditions.js";
import { formGroup } from "./form-templates.js";
import { highlightRecord, openDeleteRecordDialog } from "./records-view.js";
import { formTitleHtml } from "./form-fields.js";
import { hydrateBankImages } from "./image-bank-api.js";
import { attachAnnotators } from "./form-annotate.js";
import { bankImageTry, bankFailHtml } from "./image-bank-api.js";
import { mountAftercareField } from "./aftercare-field.js";
import { mountPhotoField } from "./photo-field.js";
import { mountConsumablesField, consumablesViewHtml } from "./consumables-field.js";
import { consumeInTx, listUsageForSubmission } from "./inventory-api.js";
import { listStaffDetails, staffDetailsFor, storedStaffDetails } from "./staff-details.js";
import { mountSpecialistField } from "./specialist-field.js";
import { tagValues, collectTagNodes, applyTagNodes, fillTags, formFieldTags } from "./form-tags.js";
import { mountRichTextField } from "./rich-field.js";
import { openMoveRecordDialog, canMoveRecords, movesHtml } from "./record-move.js";
import { signaturePad, readField, applyVisibility, isBlank, fieldTagValues, ONLINE_TYPES } from "./form-live.js";
import { readDraft, writeDraft, clearDraft, pruneDrafts, askResumeDraft } from "./form-draft.js";
import { getDraft, saveDraft, deleteDraft, listDraftsFresh, announceDraft, draftPatientIds, draftWhen, draftHref } from "./record-drafts.js";
import { rxKindOf } from "./form-templates.js";
export { readField, applyVisibility, answerTagText, fieldTagValues } from "./form-live.js";
import { loadClinicalAlerts, clinicalBannerHtml, allergyChipText } from "./clinical-alerts.js";
import { can, isAdmin, canEditRecord } from "./perms.js";
import { setFormTab } from "./tab-icon.js";
import { loadRecentWr, recentTreatment, wrPics, tagQuestion, wrAgo } from "./wr-recent.js";
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, updateDoc, arrayUnion, increment, serverTimestamp, collection, query, where, getDocs, onSnapshot }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const BAR_ICONS = {
  back: ic('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>'),
  print: ic('<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>'),
  mail: ic('<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>'),
  check: ic('<polyline points="20 6 9 17 4 12"/>'),
  download: ic('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>'),
  send: ic('<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>'),
  hand: ic('<rect x="5" y="2" width="14" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/>'),
  edit: ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  trash: ic('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
  draft: ic('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><circle cx="12" cy="15" r="3"/><polyline points="12 13.5 12 15 13 16"/>'),
};

const LAYOUT = ["text_block", "space", "letterhead", "watermark", "button"]; // nothing is saved for these
const PNG_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALERT_CATEGORIES = ["consent", "treatment", "prescription", "rx"]; // forms that show allergies and medical history

// Hand to patient: the questions a patient sees (the same as filling in online, minus the record date)
const forPatient = (f) => ONLINE_TYPES.includes(f.type) && f.type !== "record_date" && !f.liveHide
  && !(f.type === "image" && (f.source === "staff" || f.annotate === true))
  && !(f.type === "signature" && f.signer === "practitioner")
  && !(f.type === "table" && tableInvoice(f)); // invoices and payments stay with staff
// Locked for the patient: survives a refresh in this tab only
const HAND_KEY = "dm.handover";
function readHand(pid, tid) {
  try {
    const h = JSON.parse(sessionStorage.getItem(HAND_KEY) || "null");
    return h && h.p === pid && h.t === tid && h.h ? h.h : "";
  } catch { return ""; }
}
function writeHand(pid, tid, h) { try { sessionStorage.setItem(HAND_KEY, JSON.stringify({ p: pid, t: tid, h })); } catch { /* ignore */ } }
function clearHand() { try { sessionStorage.removeItem(HAND_KEY); } catch { /* ignore */ } }
async function hashCode(code) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`dm-hand:${code}`));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// A small window asking for the hand-over code. Resolves with the code, or null if cancelled.
function askCode({ title, text, confirm, hide = false, check }) {
  return new Promise((resolve) => {
    let result = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog fe-confirm";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${esc(title)}</h3><p>${esc(text)}</p></div>
        <input class="ho-pin" type="${hide ? "password" : "text"}" inputmode="numeric" autocomplete="off" maxlength="6" aria-label="Code" />
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="no">Cancel</button>
          <button type="submit" class="lh-btn is-primary">${esc(confirm)}</button>
        </div>
      </form>`;
    const input = dlg.querySelector("input");
    const err = dlg.querySelector(".lh-error");
    input.addEventListener("input", () => { input.value = input.value.replace(/\D/g, "").slice(0, 6); err.hidden = true; });
    dlg.querySelector('[data-act="no"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = await check(input.value);
      if (msg) { err.textContent = msg; err.hidden = false; input.select(); return; }
      result = input.value;
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    document.body.appendChild(dlg);
    dlg.showModal();
    input.focus();
  });
}

const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayIso = () => isoOf(new Date());
const $all = (el, s) => [...el.querySelectorAll(s)];

// The whole action bar stays at the top while scrolling (form name, patient, allergies and the buttons),
// under the portal's top bar if that stays on screen. Once stuck it gets a stronger, tighter look (styles.css).
function watchBar(root) {
  const bar = root.querySelector(".ff-bar");
  if (!bar) return;
  const tb = document.querySelector(".topbar");
  const tbPos = tb ? getComputedStyle(tb).position : "";
  const offset = tb && (tbPos === "sticky" || tbPos === "fixed") ? Math.round(tb.getBoundingClientRect().height) : 0;
  bar.style.position = "sticky";
  bar.style.top = `${offset}px`;
  if (!("IntersectionObserver" in window)) return;
  const mark = document.createElement("div");
  mark.className = "ff-bar-mark";
  mark.setAttribute("aria-hidden", "true");
  bar.before(mark);
  const obs = new IntersectionObserver(([e]) => {
    if (!bar.isConnected) { obs.disconnect(); return; }
    bar.classList.toggle("is-stuck", !e.isIntersecting);
  }, { rootMargin: `-${offset + 1}px 0px 0px 0px` });
  obs.observe(mark);
}
// "Fill in consent now": remembers the treatment form while the consent is filled in
const RETURN_KEY = "dm.consentReturn";
function readReturn() {
  try {
    const r = JSON.parse(sessionStorage.getItem(RETURN_KEY) || "null");
    return r && Date.now() - Number(r.at || 0) < 3 * 3600000 ? r : null;
  } catch { return null; }
}
function writeReturn(r) { try { sessionStorage.setItem(RETURN_KEY, JSON.stringify(r)); } catch { /* storage full or private mode */ } }
function clearReturn() { try { sessionStorage.removeItem(RETURN_KEY); } catch { /* ignore */ } }
// "Copy and create new": answers and marks from an earlier record, waiting for the form to open.
// localStorage, so it reaches the new tab. Taken once, and only within 10 minutes.
const COPY_KEY = "dm.copyInto";
export function queueCopy(c) {
  try { localStorage.setItem(COPY_KEY, JSON.stringify({ ...c, at: Date.now() })); return true; } catch { return false; }
}
function takeCopy(pid, tid) {
  try {
    const c = JSON.parse(localStorage.getItem(COPY_KEY) || "null");
    if (!c || c.p !== pid || c.t !== tid) return null;
    localStorage.removeItem(COPY_KEY);
    return Date.now() - Number(c.at || 0) < 10 * 60000 ? c : null;
  } catch { return null; }
}
// "Saved" overlay on the record page, after saving in its own tab.
// sessionStorage, so it only ever shows in the tab that saved it.
const SAVED_KEY = "dm.justSaved";
const SAVED_OVERLAY = ["treatment", "consent", "prescription"];   // these get the Saved pop-up after saving
const SAVE_ONLY = ["treatment"];   // filling these in shows only Save: email and print are on the saved record
function markJustSaved(id, edited = false) {
  try { sessionStorage.setItem(SAVED_KEY, JSON.stringify({ id, edited, at: Date.now() })); } catch { /* private mode */ }
}
function takeJustSaved(id) {
  try {
    const s = JSON.parse(sessionStorage.getItem(SAVED_KEY) || "null");
    if (!s || s.id !== id) return null;
    sessionStorage.removeItem(SAVED_KEY);
    return Date.now() - Number(s.at || 0) < 60000 ? s : null;
  } catch { return null; }
}

// "Open in new tab": the consent tab knows what it was opened for from its window name,
// and tells the other tabs when a form is saved (BroadcastChannel, or localStorage on older browsers)
const TAB_PREFIX = "dm-consent:";
const tabName = (o) => TAB_PREFIX + encodeURIComponent(JSON.stringify(o));
function readTabMode(pid, tid) {
  const n = String(window.name || "");
  if (!n.startsWith(TAB_PREFIX)) return null;
  try {
    const o = JSON.parse(decodeURIComponent(n.slice(TAB_PREFIX.length)));
    return o && o.p === pid && o.t === tid ? o : null;
  } catch { return null; }
}
const SAVED_CH = "dm-forms";
function announceSaved(msg) {
  try { const bc = new BroadcastChannel(SAVED_CH); bc.postMessage(msg); bc.close(); } catch { /* not supported */ }
  try { localStorage.setItem("dm.formSaved", JSON.stringify({ ...msg, at: Date.now() })); } catch { /* ignore */ }
}
function onFormSaved(fn) {
  const handle = (m) => { if (m && m.type === "form-saved") fn(m); };
  let bc = null;
  try { bc = new BroadcastChannel(SAVED_CH); bc.onmessage = (e) => handle(e.data); } catch { bc = null; }
  const onStorage = (e) => {
    if (e.key !== "dm.formSaved" || !e.newValue) return;
    try { handle(JSON.parse(e.newValue)); } catch { /* ignore */ }
  };
  if (!bc) window.addEventListener("storage", onStorage);
  return () => { if (bc) bc.close(); window.removeEventListener("storage", onStorage); };
}

function niceDate(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  if (!m) return key || "";
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

function sheetHtml({ name, fields, settings, letterhead }) {
  const ctx = { live: true, fields, consentForms: [], letterhead, calcValues: null };
  const showLh = !(settings && settings.showLetterhead === false);
  return `
    ${watermarkHtml(fields, letterhead)}
    ${showLh ? `<div class="fe-lh-wrap">${letterheadHtml(letterhead)}</div>` : ""}
    ${formTitleHtml(name, settings || {})}
    <div class="fe-fields">${fields.map((f) => {
      const body = renderField(f, ctx);
      return body ? `<div class="fe-field${spanClass(f)}" data-fid="${esc(f.id)}">${body}</div>` : "";
    }).join("")}</div>`;
}

// Consent check and Prescription check: what was found, or buttons to fill one in now (here, or in a new tab).
// live: the form being filled in (Check again, and when it was last checked). The saved record shows neither.
function consentHtml(f, res, { canStart = false, waiting = false, live = false, checking = false, checkedAt = null } = {}) {
  const rx = f.type === "prescription_status";
  const months = Number(f.months) || (rx ? 6 : 12);
  const icon = svg(ICONS[f.type] || ICONS.consent_status);
  if (res && res.found) {
    return `<div class="fe-consent">${icon}<span>${rx ? "Prescription" : "Signed"} ${res.name ? `“${esc(res.name)}” ` : ""}on ${esc(niceDate(res.date))}.${
      res.submissionId ? ` <a href="#/form-record/${encodeURIComponent(res.submissionId)}">View it</a>`
      : res.link ? ` <a href="${esc(res.link)}" target="_blank" rel="noopener noreferrer">View PDF</a>` : ""}</span></div>`;
  }
  const kind = rx ? "Prescription" : "Consent";
  const noun = rx ? "prescription" : "consent";
  const id = esc(f.consentFormId || "");
  const at = checkedAt ? checkedAt.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "";
  const note = waiting
    ? `<small class="fe-consent-wait">Opened in a new tab. This updates by itself when it's saved.</small>`
    : live && (at || checking)
      ? `<small class="fe-consent-wait">${checking ? "Checking again…" : `Last checked ${esc(at)}. This updates by itself when one is saved.`}</small>`
      : "";
  const again = live
    ? `<button type="button" class="ff-btn is-quiet" data-consent-recheck${checking ? " disabled" : ""}>${checking ? "Checking…" : "Check again"}</button>`
    : "";
  const fill = canStart && f.consentFormId
    ? `<button type="button" class="ff-btn is-primary fe-consent-go" data-consent-tab="${id}" data-kind="${kind}"
        title="Opens the ${noun} in a new tab. This form stays open and updates when it's saved.">${
        waiting ? `Go to the ${noun} tab ↗` : `Fill in ${noun} now ↗`}</button>`
    : "";
  return `<div class="fe-consent is-warn">${icon}<span>No ${rx ? "prescription" : "signed consent"} in the last ${months} months.${
    f.block ? ` This form can't be saved until ${rx ? "there's a valid prescription" : "one is signed"}.` : ""}${note}</span>${
    again || fill ? `<span class="fe-consent-acts" style="display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end">${again}${fill}</span>` : ""}</div>`;
}

function writeField(f, w, v) {
  const set = (el, val) => { if (el) el.value = val ?? ""; };
  switch (f.type) {
    case "short_text": case "long_text": case "email": case "date": case "record_date":
      set(w.querySelector(".fe-in"), v); break;
    case "number":
      set(w.querySelector("input[data-in]"), v); break;
    case "dropdown":
      set(w.querySelector("select"), v); break;
    case "single_choice": {
      const list = choiceList(f);
      $all(w, 'input[type="radio"]').forEach((x, i) => { x.checked = list[i] === v; });
      break;
    }
    case "checkboxes": {
      const s = new Set(Array.isArray(v) ? v : []);
      const list = choiceList(f);
      $all(w, 'input[type="checkbox"]').forEach((x, i) => { x.checked = s.has(list[i]); });
      break;
    }
    case "checkbox_notes": {
      const m = new Map((Array.isArray(v) ? v : []).map((r) => [r.option, r.note]));
      const list = choiceList(f);
      $all(w, ".fe-optnote").forEach((row, i) => {
        const box = row.querySelector('input[type="checkbox"]');
        if (box) box.checked = m.has(list[i]);
        set(row.querySelector(".fe-note-in"), m.get(list[i]) || "");
      });
      break;
    }
    case "sub_checks": {
      const rows = Array.isArray(v) ? v : [];
      const m = new Map(rows.map((r) => [r.option, new Set(r.subs || [])]));
      $all(w, ".fe-sub").forEach((row, i) => {
        const boxes = $all(row, 'input[type="checkbox"]');
        if (row.classList.contains("is-other")) {
          const hit = rows.find((r) => r.option === otherLabel(f) && "other" in r);
          if (boxes[0]) boxes[0].checked = !!hit;
          set(row.querySelector("[data-other]"), hit ? hit.other : "");
          return;
        }
        const grp = f.groups[i] || { label: "", subs: [] };
        const subs = m.get(grp.label);
        const subList = [...(grp.subs || []), ...(grp.other ? [otherLabel(f)] : [])];
        const hit = rows.find((r) => r.option === grp.label);
        if (boxes[0]) boxes[0].checked = !!subs;
        boxes.slice(1).forEach((b, j) => { b.checked = !!subs && subs.has(subList[j]); });
        set(row.querySelector("[data-subother]"), (hit && hit.subOther) || "");
        const sn = new Map(((hit && Array.isArray(hit.subNotes)) ? hit.subNotes : []).map((n) => [n.sub, n.note]));
        $all(row, "[data-subcmt]").forEach((c) => { c.value = sn.get((grp.subs || [])[Number(c.dataset.subcmt)]) || ""; });
      });
      syncChoiceExtras(f, w);
      break;
    }
    case "table": {
      const saved = Array.isArray(v) ? v : [];
      const tbody = w.querySelector("tbody");
      const want = Math.min(saved.length, tableMax(f));
      if (tbody) while (tbody.rows.length < want) tbody.insertAdjacentHTML("beforeend", tableRowHtml(f, true, true));
      const cols = tableCols(f);
      $all(w, "tbody tr").forEach((tr, r) => {
        const cells = saved[r] && Array.isArray(saved[r].cells) ? saved[r].cells : [];
        cols.forEach((c, ci) => {
          const el = tr.querySelector(`[data-c="${ci}"]`);
          if (!el) return;
          if (c.type === "check") el.checked = cells[ci] === true;
          else if (c.type !== "calc") el.value = cells[ci] === null || cells[ci] === undefined || cells[ci] === false ? "" : String(cells[ci]);
        });
      });
      syncTableRows(f, w);
      tableRecalc(f, w); // Calculated cells and totals
      break;
    }
    case "calculation": {
      const out = w.querySelector("[data-calc]");
      if (out) out.textContent = formatCalc(v, f) || "—";
      break;
    }
    case "clinician": {
      const sel = w.querySelector("[data-clin-pick]");
      if (sel && v && v.staffId) {
        if (![...sel.options].some((o) => o.value === v.staffId)) {
          sel.insertAdjacentHTML("beforeend", `<option value="${esc(v.staffId)}">${esc(v.name || "Clinician")}</option>`);
        }
        sel.value = v.staffId;
      }
      $all(w, "[data-cpart]").forEach((el) => { el.value = (v && v[el.dataset.cpart]) || ""; });
      break;
    }
    case "rich_text":
      if (w.rtWrite) w.rtWrite(v);
      break;
    case "specialist":
      if (w.spWrite) w.spWrite(v);
      break;
    case "patient":
      $all(w, "[data-part]").forEach((el) => { el.value = (v && v[el.dataset.part]) || ""; });
      break;
  }
}


// The meaningful part of a form / record name: years, versions and filler words removed, so
// "2026 Wrinkle Relaxer Consent Form" and "Wrinkle Relaxer Consent Form" both become "wrinkle relaxer".
const NAME_NOISE = new Set(["consent", "consents", "form", "forms", "record", "records", "version", "new", "updated",
  "copy", "of", "for", "and", "the", "patient", "prescription", "prescriptions", "script", "scripts", "rx", "s4"]);
function coreName(s) {
  return String(s || "").toLowerCase()
    .replace(/\bwr\b/g, "wrinkle relaxer")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !NAME_NOISE.has(w) && !/^(19|20)\d{2}$/.test(w) && !/^v\d+$/.test(w))
    .join(" ");
}

// This patient's saved forms straight from Firestore (never a cached copy), so one saved a moment ago is found
const subQuery = (patient) => query(collection(db, "form_submissions"), where("patientId", "in",
  [...new Set([patient.id, patient.pttId, ...patientIds(patient)].filter(Boolean).map(String))].slice(0, 30)));
async function freshSubs(patient) {
  const snap = await getDocs(subQuery(patient));
  return snap.docs.map((d) => {
    const x = d.data();
    return { id: d.id, templateId: String(x.templateId || ""), templateName: String(x.templateName || ""),
      category: String(x.category || ""), recordDate: String(x.recordDate || ""), deleted: x.deleted === true };
  });
}

// Consent check: the chosen consent form filled in on the portal, or a consent with the same name
// (years and "Consent Form" ignored), on the portal or in the older consent records.
// Prescription check: the chosen prescription form filled in on the portal, or a prescription with the same name
// (years and "S4 / Prescription" ignored) on the portal or on the patient's Prescription cards (older records or scanned).
async function checkConsents(consentFields, patient) {
  const needConsents = consentFields.some((f) => f.type === "consent_status");
  const needRx = consentFields.some((f) => f.type === "prescription_status");
  const [listed, fresh, recs, forms, rxData] = await Promise.all([
    listSubmissionsForPatient([patient.id, ...patientIds(patient)])
      .catch((err) => { console.warn("Saved forms list not read:", err); return null; }),
    freshSubs(patient).catch((err) => { console.warn("Saved forms not read fresh:", err); return null; }),
    needConsents
      ? fetchPatientRecords(patient).catch((err) => { console.warn("Older consents not checked:", err); return null; })
      : null,
    listPublishedForms().catch(() => []),
    needRx
      ? fetchBillingAndRx(patient).catch((err) => { console.warn("Older prescriptions not checked:", err); return null; })
      : null,
  ]);
  if (!listed && !fresh) throw new Error("This patient's saved forms couldn't be read.");
  // The fresh read wins (a deleted form drops out); the usual list fills in anything it can't see
  const byId = new Map((listed || []).map((s) => [s.id, s]));
  (fresh || []).forEach((s) => byId.set(s.id, { ...(byId.get(s.id) || {}), ...s }));
  const subs = [...byId.values()].filter((s) => s.deleted !== true);
  const newest = (list) => list.sort((a, b) => String(b.recordDate).localeCompare(String(a.recordDate)))[0] || null;

  // Every prescription on the patient's two Prescription cards, newest first (null if they couldn't be loaded)
  const allRx = rxData && (rxData.injectables || rxData.rx)
    ? [...(rxData.injectables || []), ...(rxData.rx || [])]
        .sort((a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0))
    : null;

  const out = {};
  consentFields.forEach((f) => {
    const isRx = f.type === "prescription_status";
    const cut = new Date();
    cut.setMonth(cut.getMonth() - (Number(f.months) || (isRx ? 6 : 12)));
    cut.setHours(0, 0, 0, 0);
    const cutKey = isoOf(cut);
    const tpl = forms.find((t) => t.id === f.consentFormId);
    const want = tpl ? coreName(tpl.name) : "";
    const pdf = (r) => (!r.portalId && /^https:\/\//i.test(r.link || "") ? r.link : "");
    const found = (date, submissionId, name, link = "") => { out[f.id] = { found: true, date, submissionId, name, link }; };

    // 1) The chosen form, filled in on the portal
    const hit = f.consentFormId ? newest(subs.filter((s) => s.templateId === f.consentFormId && s.recordDate >= cutKey)) : null;
    if (hit) { found(hit.recordDate, hit.id, hit.templateName); return; }

    // 2) The same kind of form with the same name, filled in on the portal
    if (want) {
      const same = newest(subs.filter((s) => s.category === (isRx ? "prescription" : "consent")
        && s.recordDate >= cutKey && coreName(s.templateName) === want));
      if (same) { found(same.recordDate, same.id, same.templateName); return; }
    }

    // 3) Consent checks: an older consent record with the same name
    if (!isRx && recs && want) {
      const c = recs.consents.find((x) => x.date && x.date >= cut && coreName(x.title) === want);
      if (c) { found(isoOf(c.date), c.portalId || "", c.title, pdf(c)); return; }
    }

    // 4) Prescription checks: the same name on either Prescription card (older records and scanned)
    if (isRx && allRx && want) {
      const p = allRx.find((x) => x.date && x.date >= cut && coreName(x.title) === want);
      if (p) { found(isoOf(p.date), p.portalId || "", p.title, pdf(p)); return; }
    }

    out[f.id] = { found: false, date: "", submissionId: "", name: "" };
  });
  return out;
}
// Editing a saved form: the parts that can't be changed are shown as they were saved
function showSavedViews(sheet, fields, sub, staff) {
  fields.forEach((f) => {
    const w = sheet.querySelector(`[data-fid="${CSS.escape(f.id)}"]`);
    if (!w) return;
    const v = sub.answers[f.id];
    if (f.type === "image" && f.source === "staff") { mountPhotoField(w, f, { saved: v || null }); return; }
    if (f.type === "image" && f.annotate && f.fileId) {
      const saved = v && typeof v === "object" ? v : {};
      const sum = markSummary(saved);
      const fig = w.querySelector("figure");
      if (sum && fig) fig.insertAdjacentHTML("beforeend", `<p class="an-sum">${esc(sum)}</p>`);
      const box = w.querySelector("[data-annot-img]");
      if (box) {
        bankImageTry(f.fileId)
          .then((src) => {   // not over the marking tools, if they opened first
            if (box.isConnected && !box.classList.contains("is-drawing")) box.innerHTML = `<span class="an-view"><img src="${esc(src)}" alt="" />${
              PNG_RE.test(saved.drawing || "") ? `<img class="an-over" src="${esc(saved.drawing)}" alt="Markings" />` : ""}</span>`;
          })
          .catch((err) => { if (box.isConnected && !box.classList.contains("is-drawing")) box.innerHTML = bankFailHtml(err); });
      }
      return;
    }
    if (f.type === "aftercare") { mountAftercareField(w, f, { saved: v || null }); return; }
    if (f.type === "consumables") {
      const host = w.querySelector("[data-cs-host]");
      if (host) host.outerHTML = consumablesViewHtml(v) + '<p class="fe-help">Products used are corrected with the button below (amount, product, or which batch it came from), so stock follows the change.</p>';
      renderUsage(w, sub, staff);   // the live stock record, with Correct products used…
    }
  });
}

// "Crow's feet was treated recently": Treatment or Touch-up? Resolves "treatment", "touchup", or null (Back to the form)
function askWrArea(f, hit, { canCancel = false } = {}) {
  return new Promise((resolve) => {
    let out = null;
    const area = String(f.label || f.fileName || "This area").trim();
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog fe-confirm wr-again";
    dlg.innerHTML = `<div class="lh-form">
      <div class="lh-dialog-head"><h3>${esc(area)} was treated recently</h3>
        <p>Treated on <strong>${esc(niceDate(hit.date))}</strong> (${esc(wrAgo(hit.days))})${hit.by ? ` by ${esc(hit.by)}` : ""}.
          ${hit.form ? `<br><small>${esc(hit.form)}</small>` : ""}</p></div>
      <p class="wr-again-q">Is today a <strong>Treatment</strong> or a <strong>Touch-up</strong>?</p>
      <div class="lh-actions">
        ${canCancel ? '<button type="button" class="lh-btn is-quiet" data-act="back">Back to the form</button>' : ""}
        <button type="button" class="lh-btn" data-act="treatment">Treatment</button>
        <button type="button" class="lh-btn is-primary" data-act="touchup">Touch-up</button>
      </div></div>`;
    dlg.addEventListener("cancel", (e) => { if (!canCancel) e.preventDefault(); });
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      out = b.dataset.act === "back" ? null : b.dataset.act;
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    dlg.showModal();
    dlg.querySelector('[data-act="touchup"]').focus();
  });
}
// Treatment records: pictures to mark with nothing on them. A reminder only, never required.
// items: [{ name, src }]. Resolves "save" (save without markings), or "mark" (go back and add them).
function askNoMarks(items) {
  return new Promise((resolve) => {
    let out = "mark";
    const one = items.length === 1;
    const thumb = (it, cls) => (it.src ? `<img class="${cls}" src="${esc(it.src)}" alt="" />` : "");
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog fe-confirm nm-dlg";
    dlg.innerHTML = `<div class="lh-form">
      <div class="nm-head"><span class="nm-ico">${svg(ICONS.signature)}</span>
        <div><h3>No marking noted${one ? "" : ` on ${items.length} pictures`}</h3>
          <p>${one ? `<strong>${esc(items[0].name)}</strong> has nothing marked or drawn on it.`
            : "These pictures have nothing marked or drawn on them."} You can still save: the record shows the picture without markings.</p></div></div>
      ${one ? thumb(items[0], "nm-one")
        : `<ul class="nm-list">${items.map((it) => `<li>${thumb(it, "")}<span>${esc(it.name)}</span></li>`).join("")}</ul>`}
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="save">Save without markings</button>
        <button type="button" class="lh-btn is-primary" data-act="mark">Add markings</button>
      </div></div>`;
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      out = b.dataset.act;
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });   // Esc: back to the form
    document.body.appendChild(dlg);
    dlg.showModal();
    dlg.querySelector('[data-act="mark"]').focus();
  });
}
// The reason for an edit, asked before it's saved. Resolves the text, or null.
function editReasonDialog(stock = [], lost = []) {
  return new Promise((resolve) => {
    let out = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog fe-confirm";
    dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>Save the changes?</h3><p>The reason is kept on the record with what changed, and shows on the PDF.</p></div>
      ${stock.length ? `<div style="margin:0 0 10px;padding:10px 12px;border-radius:10px;background:#fffbeb;border:1px solid #fcd34d;color:#78350f;font-size:13px">
        <strong>Products used aren't changed by this edit</strong>
        <ul style="margin:6px 0;padding-left:18px">${stock.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
        The stock record still shows what was taken off on the day. Someone with Manage inventory can fix it on the record with Correct products used….</div>` : ""}
      ${lost.length ? `<div style="margin:0 0 10px;padding:10px 12px;border-radius:10px;background:#fffbeb;border:1px solid #fcd34d;color:#78350f;font-size:13px">
        <strong>Some drawing won't be kept</strong><br>
        ${esc(lost.join(", "))}: freehand drawing, plain dots and plain lines from the original aren't kept, because they were saved before they could be changed.
        To keep them, cancel and choose Back to as saved on that picture.</div>` : ""}
      <textarea class="fe-input" rows="3" maxlength="300" placeholder="e.g. Wrong area ticked; corrected after checking with Dr Teh"></textarea>
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-act="no">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Save changes</button></div></form>`;
    const ta = dlg.querySelector("textarea");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="no"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = ta.value.trim();
      if (v.length < 3) { err.textContent = "Add a short reason."; err.hidden = false; return; }
      out = v;
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    dlg.showModal();
    ta.focus();
  });
}

// Edits made after a form was saved, shown on the record page
function editsHtml(list) {
  const edits = (Array.isArray(list) ? list : []).filter((e) => e && e.kind === "answers");
  if (!edits.length) return "";
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }); };
  return `<ul class="ff-log rm-log">${edits.slice().reverse().map((e) => `<li>Edited by <strong>${esc(e.by || "staff")}</strong>, ${esc(when(e.at))}${
    e.reason ? ` · ${esc(e.reason)}` : ""}${(e.changes || []).length ? `: ${esc(e.changes.join(", "))}` : ""}${
    (e.stock || []).length ? `<br><small>Products used not changed: ${esc(e.stock.join("; "))}</small>` : ""}</li>`).join("")}</ul>`;
}

// The record page's Products used: from the stock records (where corrections are made), not the answers saved with the form
async function renderUsage(w, sub, staff) {
  let list = [];
  try { list = await listUsageForSubmission(sub.id); } catch (err) { console.warn("Usage not loaded:", err); return; }
  if (!w.isConnected || !list.length) return;
  const u = list[0];
  const last = u.corrections[u.corrections.length - 1] || {};
  const note = u.deleted
    ? `<p class="fe-help tb-bad">Products removed by ${esc(u.deletedBy || "")}${u.deleteReason ? `: ${esc(u.deleteReason)}` : ""}. Stock was put back.</p>`
    : u.corrected ? `<p class="fe-help">Corrected by ${esc(u.correctedBy || "")}${last.reason ? `: ${esc(last.reason)}` : ""}.</p>` : "";
  const html = (u.deleted ? '<p class="fe-help">Nothing used (removed).</p>' : consumablesViewHtml({ lines: u.lines })) + note
    + (can("inventory.manage") && !u.deleted ? '<button type="button" class="lh-btn" data-act="correct-usage">Correct products used…</button>' : "");
  const old = w.querySelector(".cs-usage") || w.querySelector(".cs-view");
  if (old) old.outerHTML = `<div class="cs-usage">${html}</div>`;
  else w.insertAdjacentHTML("beforeend", `<div class="cs-usage">${html}</div>`);
  const b = w.querySelector('[data-act="correct-usage"]');
  if (b) b.addEventListener("click", () => import("./reports.js").then((m) => m.openCorrection(u.id, staff, () => renderUsage(w, sub, staff))));
}

// Who saved it, read from the record itself if the loaded copy doesn't carry it
async function withSavedBy(sub, id) {
  if (!sub || sub.createdByUid) return sub;
  try {
    const s = await getDoc(doc(db, "form_submissions", id));
    if (s.exists()) sub.createdByUid = String(s.data().createdByUid || "");
  } catch (err) { console.warn("Saved-by not read:", err); }
  return sub;
}
// A draft's markings on each picture, as attachAnnotators puts them back
function draftMarks(draft, fields) {
  const out = {};
  fields.forEach((f) => {
    const v = draft.answers[f.id];
    if (f.type === "image" && f.source !== "staff" && v && typeof v === "object"
      && (Array.isArray(v.marks) || Array.isArray(v.strokes) || Array.isArray(v.arrows))) {
      out[f.id] = { marks: v.marks || [], arrows: v.arrows || [], strokes: v.strokes };
    }
  });
  return Object.keys(out).length ? out : null;
}

/* ===================== Fill in ===================== */

// embedded (Task Manager overlay): { onSaved(submissionId), onCancel(), saveLabel }
export async function mountFormFill(container, param, { staff, embedded = null } = {}) {
  const [pid = "", tid = "", mode = "", editId = ""] = String(param || "").split("/");
  const editing = !embedded && mode === "edit" && !!editId;   // #/fill/<patient>/<form>/edit/<record>: an Admin changing a saved form
  const patientHref = `#/patient/${encodeURIComponent(pid)}`;
  const draftId0 = !embedded && mode === "draft" ? editId : "";   // #/fill/<patient>/<form>/draft/<draft>: carrying on a draft
  const tabMode = embedded || editing || draftId0 ? null : readTabMode(pid, tid);   // opened with "Open in new tab"
  const ret = embedded || tabMode || editing || draftId0 ? null : readReturn();
  const isConsentLeg = !!(ret && ret.patientId === pid && ret.consentId === tid);   // filling in the consent
  const isReturnLeg = !!(ret && ret.patientId === pid && ret.templateId === tid && !isConsentLeg); // back on the treatment form
  const copy = embedded || tabMode || isReturnLeg || editing || draftId0 ? null : takeCopy(pid, tid);   // "Copy and create new"
  const handSaved = embedded || tabMode || editing || draftId0 ? "" : readHand(pid, tid); // locked for the patient before a refresh
  const exitHref = editing ? `#/form-record/${encodeURIComponent(editId)}` : isConsentLeg ? ret.returnHash : patientHref;
  const back = embedded ? "" : `<a class="back-link" href="${patientHref}">← Back to patient</a>`;
  const root = document.createElement("section");
  root.className = "page wide";
  root.innerHTML = back + '<div class="skeleton" style="height:420px;border-radius:14px"></div>';
  container.replaceChildren(root);

  const fail = (title, msg) => {
    if (root.isConnected) root.innerHTML = back + `<div class="state"><strong>${esc(title)}</strong>${esc(msg)}</div>`;
  };
  if (!pid || !tid) { fail("Form not found", "Go back to the patient and choose a form again."); return; }

  let tpl, patient, ver, letterhead, markSets = [], sub = null, draft = null;
  try {
    [tpl, patient, sub, draft] = await Promise.all([
      getFormTemplate(tid).catch((err) => { if (err && err.code === "permission-denied") return null; throw err; }),
      getPatient(pid),
      editing ? getSubmission(editId) : null,
      draftId0 ? getDraft(draftId0) : null,
    ]);
    if (!patient) { fail("Patient not found", "Go back to the patient list and try again."); return; }
    if (draftId0 && (!draft || draft.templateId !== tid || !draftPatientIds(patient).includes(draft.patientId))) {
      fail("This draft isn't here any more", "It may have been finished or discarded. Open the patient's page to see their records.");
      return;
    }
    if (editing) sub = await withSavedBy(sub, editId);
    if (editing) {
      if (!sub || sub.templateId !== tid || sub.patientId !== pid) { fail("Record not found", "It may have been moved to another patient. Open it from their page."); return; }
      if (!canEditRecord(sub)) {
        fail("You can't change this record", "You can only change records you saved yourself, and only if an Admin has turned that on for you.");
        return;
      }
      if (sub.deleted) { fail("This record was deleted", "Restore it from the record page first."); return; }
      if (!tpl) tpl = { category: sub.category, status: "", version: sub.version };
    } else if (!tpl || tpl.status !== "live" || !tpl.version) {
      fail("This form isn't available", "It may have been unpublished. Go back to the patient and choose another.");
      return;
    }
    [ver, letterhead, markSets] = await Promise.all([
      getFormVersion(tid, editing ? sub.version : tpl.version),   // the version it was filled in on
      getLetterhead().catch(() => DEFAULT_LETTERHEAD),
      listMarkingSets().catch(() => []),
    ]);
  } catch (err) {
    console.error("Fill form load failed:", err);
    fail("Couldn't open this form", "Check your connection and try again.");
    return;
  }
  if (!root.isConnected) return;
  if (!ver) { fail("Couldn't open this form", "The published copy is missing. Ask an admin to publish it again."); return; }

  // The TxR (or C / Rx) tab icon and title while it's being filled in. Not inside a Task Manager overlay.
  if (!embedded) setFormTab(tpl.category, ver.name, patient.name);

  const fields = ver.fields.map(normaliseField).filter(Boolean);
  const showAlerts = ALERT_CATEGORIES.includes(tpl.category) && can("clinical.view");
  const offerLast = tpl.category !== "consent" && !isReturnLeg && !copy && !editing && !draftId0; // consent is always given fresh
  const saveOnly = !embedded && !editing && SAVE_ONLY.includes(tpl.category);
  const offerHand = !saveOnly && !embedded && !editing && fields.some((f) => forPatient(f)
    && !LAYOUT.includes(f.type) && !["patient", "calculation", "image"].includes(f.type));
  root.innerHTML = `
    <div class="ff-wrap">
      <div class="ff-bar" role="region" aria-label="Form actions">
        <div class="ff-bar-inner">
          ${embedded
            ? `<button type="button" class="ff-back" data-act="emb-cancel" aria-label="Cancel" title="Cancel">${BAR_ICONS.back}</button>`
            : `<a class="ff-back" href="${exitHref}" aria-label="Back" title="Back">${BAR_ICONS.back}</a>`}
          <div class="ff-bar-title">
            <strong>${editing ? "Editing: " : ""}${esc(ver.name)}</strong>
            <span><b class="ff-bar-pt">${esc(patient.name)}</b> · ${esc(categoryLabel(tpl.category))} · Version ${ver.version}${editing ? ` · saved ${esc(niceDate(sub.recordDate))}` : ""}</span>
            ${editing ? "" : '<div class="ff-appt" data-role="appt" hidden></div>'}
            ${showAlerts ? '<button type="button" class="ff-allergy" data-role="allergy-chip" hidden></button>' : ""}
          </div>
          <span class="ff-progress" data-role="progress" hidden></span>
          <div class="ff-bar-actions">${embedded ? `
            <button type="button" class="ff-btn is-quiet" data-act="emb-cancel">Cancel</button>
            ${embedded.download ? `<button type="button" class="ff-btn" data-save="download">${BAR_ICONS.download}<span>${esc(embedded.download)}</span></button>` : ""}
            <button type="button" class="ff-btn is-primary" data-save="save">${BAR_ICONS.check}<span>${esc(embedded.saveLabel || "Save")}</span></button>` : editing ? `
            <a class="ff-btn is-quiet" href="${exitHref}">Cancel</a>
            <button type="button" class="ff-btn is-primary" data-save="save">${BAR_ICONS.check}<span>Save changes</span></button>` : `
            <a class="ff-btn is-quiet" href="${exitHref}">Cancel</a>
            ${saveOnly ? "" : `
            ${offerHand ? `<button type="button" class="ff-btn" data-act="handover">${BAR_ICONS.hand}<span>Hand to patient</span></button>` : ""}
            <button type="button" class="ff-btn" data-save="print">${BAR_ICONS.print}<span>Save &amp; print</span></button>
            <span data-printer-status></span>
            <button type="button" class="ff-btn" data-save="email">${BAR_ICONS.mail}<span>Save &amp; email</span></button>
            <button type="button" class="ff-btn" data-save="download">${BAR_ICONS.download}<span>Save &amp; download</span></button>`}
            <button type="button" class="ff-btn ff-draft-btn" data-save="draft"
              title="Keep the answers so far and finish it later, on any device. Nothing is added to the record or taken off stock yet.">${BAR_ICONS.draft}<span>Save as draft</span></button>
            <button type="button" class="ff-btn is-primary" data-save="save">${BAR_ICONS.check}<span>Save</span></button>`}
          </div>
        </div>
        <p class="ff-msg" data-role="msg" aria-live="polite"></p>
        ${editing ? '<p class="ff-return">Changing a saved form. Signatures, photos and aftercare stay as they were. Markings on pictures can be changed; a picture you don\'t change keeps exactly what was saved. Products used are corrected with the button under their table, so stock follows. Each save needs a reason and is kept on the record.</p>' : ""}
        ${isConsentLeg ? `<p class="ff-return">${esc(ret.kind || "Consent")} for <strong>${esc(ret.templateName)}</strong>. When you save, you'll go back to it.</p>` : ""}
        ${tabMode ? `<p class="ff-return">${esc(tabMode.k || "Consent")} for <strong>${esc(tabMode.n)}</strong>, which is open in your other tab.
          When you save, this tab closes and that form updates.
          <button type="button" class="ff-btn is-quiet ff-profile" data-act="open-profile">Patient profile ↗</button></p>` : ""}      
        </div>
      ${copy ? `<div class="ff-copied" data-role="copied"><strong>Copied from ${esc(copy.fromLabel || "an earlier record")}</strong>
        <span>Check every area, mark and answer before saving. Batch numbers, products used and signatures are today's, so they aren't copied.</span>
        ${(copy.notes || []).length ? `<ul>${copy.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}</div>` : ""}
      ${draft ? `<div class="ff-draft-note" data-role="draft-note"><strong>Continuing a draft</strong>
        <span>Started ${esc(draftWhen(draft.createdAt))}${draft.createdBy ? ` by ${esc(draft.createdBy)}` : ""}${
          draft.updatedBy && draft.updatedAt ? `, last saved ${esc(draftWhen(draft.updatedAt))} by ${esc(draft.updatedBy)}` : ""}.
          Signatures and aftercare are added before saving. Press Save when it's finished, or Save as draft to carry on later.</span>
        ${Number(draft.version) !== Number(ver.version) ? "<span>The form has been updated since, so check the answers.</span>" : ""}
        <ul></ul></div>` : ""}
      ${!draftId0 && !editing && !embedded ? '<div class="ff-last ff-has-draft" data-role="has-draft" hidden></div>' : ""}
      ${offerLast ? '<div class="ff-last" data-role="last" hidden></div>' : ""}
      ${showAlerts ? `<div data-role="alerts">${clinicalBannerHtml(null)}</div>` : ""}
      ${offerHand ? `<div class="ho-bar" data-role="ho-bar" hidden>
        <p><strong>Please fill in your part of this form.</strong> Tap I've finished when you're done.</p>
        <span class="ho-acts">
          <button type="button" class="ho-staff" data-act="ho-unlock">Staff</button>
          <button type="button" class="ff-btn is-primary" data-act="ho-finish">I've finished</button>
        </span>
      </div>
      <div class="ho-done" data-role="ho-done" hidden>
        <h2>Thank you${patient.firstName ? `, ${esc(patient.firstName)}` : ""}</h2>
        <p>Please hand the iPad back to the staff member.</p>
        <div class="retry">
          <button type="button" class="btn-ghost" data-act="ho-back">Back to my answers</button>
          <button type="button" class="btn-primary" data-act="ho-unlock">Staff: take it back</button>
        </div>
      </div>` : ""}
      <div class="fe-sheet ff-sheet" data-role="sheet">${sheetHtml({ name: ver.name, fields, settings: ver.settings, letterhead })}</div>
    </div>`;

  const sheet = root.querySelector('[data-role="sheet"]');
  hydrateBankImages(sheet);
  watchBar(root);
  // Allergies and medical history, loaded in the background (the form never waits for it)
  if (showAlerts) {
    const host = root.querySelector('[data-role="alerts"]');
    const chip = root.querySelector('[data-role="allergy-chip"]');
    chip.addEventListener("click", () => host.scrollIntoView({ block: "start", behavior: "smooth" }));
    loadClinicalAlerts(patient)
      .then((a) => {
        if (!root.isConnected) return;
        host.innerHTML = clinicalBannerHtml(a);
        const t = allergyChipText(a);
        chip.textContent = t;
        chip.title = t ? `${t}. Tap to see the details.` : "";
        chip.hidden = !t;
      })
      .catch((err) => {
        console.warn("Allergy banner failed:", err);
        if (root.isConnected) host.innerHTML = clinicalBannerHtml(null, { error: true });
      });
  }
  const annots = {};   // filled as each picture loads (editing: when its markings are opened)
  if (!editing) attachAnnotators(sheet, fields, {
    markSets,
    into: annots,
    initial: (copy && copy.marks) || (draft && draftMarks(draft, fields)) || null,
    onInitial: (f, skipped) => {
      if (!skipped.length) return;
      const box = root.querySelector('[data-role="copied"], [data-role="draft-note"]');
      const list = box && (box.querySelector("ul") || box.appendChild(document.createElement("ul")));
      if (list) list.insertAdjacentHTML("beforeend", `<li>${esc(f.label || "A picture")}: ${skipped.length} mark${
        skipped.length === 1 ? "" : "s"} (${esc([...new Set(skipped)].join(", "))}) couldn't be placed, because the marking set has no such value. Add ${
        skipped.length === 1 ? "it" : "them"} by hand.</li>`);
    },
  });
  // "Treatment or touch-up?" under a picture: the answer sets every mark's tag (the picture's own toggle is hidden)
  sheet.addEventListener("change", (e) => {
    const t = e.target;
    if (!t.closest("[data-imgq]") || !(t.type === "radio" || t.tagName === "SELECT") || !t.value) return;
    const w = t.closest("[data-fid]");
    const an = w && annots[w.dataset.fid];
    if (an && an.setTag) an.setTag(t.value);
  });
  const msgEl = root.querySelector('[data-role="msg"]');
  const progressEl = root.querySelector('[data-role="progress"]');
  const saveBtns = $all(root, "[data-save]");
  // Editing: these keep what was saved. They're shown, not changed.
  const locked = new Set(editing ? fields.filter((f) => ["aftercare", "consumables", "photo"].includes(f.type)
    || (f.type === "image" && (f.source === "staff" || f.annotate))).map((f) => f.id) : []);
  if (editing) showSavedViews(sheet, fields, sub, staff);
  // A picture's marks total: from its marking tools, or as saved (editing, markings not opened)
  const picTotal = (id) => {
    if (editing && locked.has(id)) {   // not opened, or still loading: the saved total
      const v = sub.answers[id];
      return v && typeof v === "object" && Number.isFinite(Number(v.total)) ? Number(v.total) : null;
    }
    const a = annots[id];
    return a && a.total ? a.total() : null;
  };
  // Saved before lines and dots were kept separately: only the marks (and arrows with a value) come back
  const oldInkOf = (id) => {
    const v = editing ? sub.answers[id] : null;
    return !!v && typeof v === "object" && !Array.isArray(v.strokes) && PNG_RE.test(v.drawing || "");
  };
  const wrap = (id) => sheet.querySelector(`[data-fid="${CSS.escape(id)}"]`);
  // Hidden from staff: hidden with a class, not `hidden`, so calculations, tags and show-when rules still read the answer
  fields.forEach((f) => { if (f.liveHide) { const w = wrap(f.id); if (w) w.classList.add("is-livehide"); } });
  const tagNodes = collectTagNodes(sheet);
  const pads = {};
  const consent = {};
  let calc = {};
  let shown = new Set(fields.map((f) => f.id));
  let dirty = false, saving = false;
  let draftId = draftId0;                 // the saved draft this form carries on (set by the first Save as draft)
  let lastProgress = { need: 0, done: 0 };   // "4 of 6 required", kept with a draft
    // Unsaved answers kept on this device (form-draft.js). Off until any old draft has been offered.
  let draftReady = false, draftPending = false, draftDone = false, draftTimer = 0;
  function noteChange() {
    dirty = true;
    draftPending = true;
    if (!draftReady || draftDone) return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraftNow, 1500);
  }

  // Signature pads (with name + date), and photos (coming next)
  fields.forEach((f) => {
    const w = wrap(f.id);
    if (!w) return;
    if (f.type === "signature") {
      let host = w.querySelector(".fe-sig");
      if (!host) return;
      const savedSig = editing && PNG_RE.test((sub.signatures || {})[f.id] || "") ? sub.signatures[f.id] : "";
      const savedA = editing && sub.answers[f.id] && typeof sub.answers[f.id] === "object" ? sub.answers[f.id] : null;
      if (savedSig) {   // a signature already given stays exactly as it was
        host.insertAdjacentHTML("afterend", `<img class="sig-img" src="${esc(savedSig)}" alt="Signature" />`);
        host.remove();
        host = w.querySelector(".sig-img");
        pads[f.id] = { isEmpty: () => false, toDataURL: () => savedSig };
      } else {
        pads[f.id] = signaturePad(host);
      }
      if (f.showNameDate !== false) {
        const fixed = f.signer === "practitioner" ? ((staff && staff.name) || "")
          : (f.signer || "patient") === "patient" ? (patient.name || "") : "";
        const name = savedA && savedA.name ? savedA.name : fixed;
        const date = savedA && savedA.date ? savedA.date : todayIso();
        host.insertAdjacentHTML("afterend", `
          <div class="sig-meta">
            <label><small>Name</small><input class="fe-in" type="text" data-sig-name maxlength="120" value="${esc(name)}"${fixed || savedSig ? " readonly" : ' placeholder="Name of the person signing"'} /></label>
            <label><small>Date</small><input class="fe-in" type="date" data-sig-date value="${esc(date)}" readonly /></label>
          </div>`);
      }
    }
    if (f.type === "photo") {
      const el = w.querySelector(".fe-photo");
      if (el) el.outerHTML = '<p class="fe-help">Taking photos on forms is coming soon.</p>';
    }
  });
  // Aftercare panels
  fields.filter((f) => f.type === "aftercare" && !locked.has(f.id)).forEach((f) => {
    mountAftercareField(wrap(f.id), f, { onChange: () => { dirty = true; }, patient, staff, actions: true });
  });

    // Photo questions
  fields.filter((f) => f.type === "image" && f.source === "staff" && !locked.has(f.id)).forEach((f) => {
    mountPhotoField(wrap(f.id), f, { patient, onChange: () => { dirty = true; } });
  });

  // Products used. An amount can follow a marked picture, Calculation or Number on this form.
  const linkedValue = (id) => {
    const src = fields.find((x) => x.id === id);
    const w = wrap(id);
    if (!src || (w && w.hidden)) return null;
    if (src.type === "image") return picTotal(id);
    if (src.type === "calculation") return Number.isFinite(calc[id]) ? calc[id] : null;
    if (src.type === "number") {
      const el = sheet.querySelector(`input[data-in="${CSS.escape(id)}"]`);
      return el && el.value !== "" ? Number(el.value) : null;
    }
    return null;
  };
  const linkedLabel = (id) => {
    const src = fields.find((x) => x.id === id);
    return !src ? "the form" : src.type === "image" ? (src.label || src.fileName || "the picture") : (src.label || "the form");
  };
  fields.filter((f) => f.type === "consumables" && !locked.has(f.id)).forEach((f) => {
    mountConsumablesField(wrap(f.id), f, { staff, onChange: () => { dirty = true; }, linked: linkedValue, linkLabel: linkedLabel });
  });
  // Referral specialist: from the Specialist Bank. Staff can add or correct one here.
  fields.filter((f) => f.type === "specialist").forEach((f) => {
    mountSpecialistField(wrap(f.id), f, { staff, onChange: noteChange });
  });
  // Rich text answers: their starting text fills in from the patient now, and from the specialist once chosen
  fields.filter((f) => f.type === "rich_text").forEach((f) => {
    mountRichTextField(wrap(f.id), f, { onChange: noteChange, tags: tagValues({ patient, staff, recordDate: todayIso() }) });
  });

  const P = {
    "patient.name": patient.name,
    "patient.firstName": patient.firstName,
    "patient.lastName": patient.lastName,
    "patient.dob": patient.dobKey,
    "patient.email": patient.email,
    "patient.mobile": patient.mobile,
    "patient.address": patient.address,
    "patient.street": patient.street,
    "patient.suburb": patient.suburb,
    "patient.state": patient.state,
    "patient.postcode": patient.postcode,
    "patient.medicare": formatMedicare(patient.medicareNo),
    "patient.medicareIrn": patient.medicareIrn,
    "patient.medicareExp": formatMedicareExpiry(patient.medicareExp),
    "today": todayIso(),
    "staff.name": (staff && staff.name) || "",
  };
  const PART_VALUES = {
    name: patient.name,
    dob: formatDobLong(patient.dobKey) || patient.dob,
    mobile: patient.mobile ? formatMobile(patient.mobile) : "",
    email: patient.email,
    address: patient.address,
    street: patient.street,
    suburb: patient.suburb,
    state: patient.state,
    postcode: patient.postcode,
    medicare: formatMedicare(patient.medicareNo),
    medicareIrn: patient.medicareIrn,
    medicareExp: formatMedicareExpiry(patient.medicareExp),
    pttId: patient.pttId || patient.id,
  };
  
  fields.forEach((f) => {
    const w = wrap(f.id);
    if (!w) return;
    if (f.fill && P[f.fill]) {
      const el = w.querySelector(".fe-in");
      if (el) el.value = P[f.fill];
    }
    if (f.type === "patient") {
      $all(w, "[data-part]").forEach((el) => {
        el.value = PART_VALUES[el.dataset.part] || "";
        el.readOnly = true;
      });
    }
  });


  // Clinician details and the staff number fills: from Staff. Shown straight away from this device's last copy,
  // then updated when the fresh list arrives. A box staff have typed in is never changed.
  let staffList = storedStaffDetails() || [];
  const meDetails = () => staffDetailsFor(staffList, staff) || { id: "", name: (staff && staff.name) || "" };
  // Fills a box if it's empty or still holds what was filled in automatically (staff haven't typed in it)
  const autoSet = (el, v, overwrite) => {
    const val = v || "";
    const untouched = el.dataset.autofill !== undefined && el.value === el.dataset.autofill;
    if (!overwrite && el.value && !untouched) return;
    el.value = val;
    el.dataset.autofill = val;
  };
  const fillClin = (w, d, overwrite) => $all(w, "[data-cpart]").forEach((el) => autoSet(el, d && d[el.dataset.cpart], overwrite));
  const applyStaff = (list) => {
    staffList = list;
    const me = meDetails();
    fields.forEach((f) => {
      const w = wrap(f.id);
      if (!w) return;
      const sel = f.type === "clinician" ? w.querySelector("[data-clin-pick]") : null;
      if (sel) {   // the clinician list, keeping the one chosen or saved (even if they've since been turned off)
        const keep = sel.value;
        const old = keep ? sel.querySelector(`option[value="${CSS.escape(keep)}"]`) : null;
        sel.innerHTML = '<option value="">Choose a clinician</option>' + list.map((s) =>
          `<option value="${esc(s.id)}">${esc(s.name)}${s.providerNo ? ` · ${esc(s.providerNo)}` : ""}</option>`).join("");
        if (old && !list.some((s) => s.id === keep)) sel.appendChild(old);
        sel.value = editing ? keep : keep || me.id || "";
      }
      if (editing) return;   // a saved record keeps exactly the details it was saved with
      if (STAFF_FILLS.includes(f.fill)) {
        const el = w.querySelector(".fe-in");
        if (el) autoSet(el, me[f.fill.slice(6)], false);
      }
      if (f.type === "clinician") {
        const picked = sel && sel.value && sel.value !== me.id ? list.find((s) => s.id === sel.value) : null;
        fillClin(w, picked || me, false);
      }
    });
  };
  fields.filter((f) => f.type === "clinician").forEach((f) => { const w = wrap(f.id); if (w) fillClin(w, meDetails(), false); });
  if (fields.some((f) => f.type === "clinician" || STAFF_FILLS.includes(f.fill))) {
    if (staffList.length) applyStaff(staffList);   // straight away, from this device's last copy
    listStaffDetails()
      .then((list) => {
        if (!root.isConnected) return;
        applyStaff(list);   // the fresh list: updates anything that changed, unless staff typed in it
        refresh();
      })
      .catch((err) => console.warn("Staff details not loaded:", err));
  }

  // Merge tags: the patient, the staff member, the record date and the specialist chosen on this form
  const liveTags = () => {
    const spF = fields.find((f) => f.type === "specialist" && shown.has(f.id));
    const spW = spF && wrap(spF.id);
    const rdF = fields.find((f) => f.type === "record_date" && shown.has(f.id));
    const rdEl = rdF && wrap(rdF.id) && wrap(rdF.id).querySelector(".fe-in");
    return fieldTagValues(sheet, fields, tagValues({
      patient, staff, specialist: spW && spW.spRead ? spW.spRead() : null,
      recordDate: (rdEl && rdEl.value) || todayIso(),
    }), rctx());
  };

  /* ---------- Calculations + which questions show ---------- */
  const rctx = () => ({ pads, calc, consent, annots });

  const updateCalcs = () => {
    calc = evaluateCalcs(fields, (f, col) => {
      const w = wrap(f.id);
      if (w && w.hidden) return null; // hidden questions count as unanswered
      if (f.type === "table") return tableTotal(f, w, col);
      if (f.type === "image") return picTotal(f.id);
      const el = sheet.querySelector(`input[data-in="${CSS.escape(f.id)}"]`);
      return el ? el.value : null;
    });
    Object.keys(calc).forEach((id) => {
      const out = sheet.querySelector(`[data-calc="${CSS.escape(id)}"]`);
      const f = fields.find((x) => x.id === id);
      if (out && f) out.textContent = formatCalc(calc[id], f) || "—";
    });
  };

  // Twice, because a calculation can depend on what's shown and decide what's shown
  const refresh = () => {
    fields.forEach((f) => { if (f.type === "table") tableRecalc(f, wrap(f.id)); });
    updateCalcs();
    shown = applyVisibility(sheet, fields, rctx());
    updateCalcs();
    shown = applyVisibility(sheet, fields, rctx());
    fields.forEach((f) => {
      if (f.type !== "consumables") return;
      const w = wrap(f.id);
      if (w && w.csSync) w.csSync();
    });
    updateProgress();
    const tv = liveTags();
    applyTagNodes(tagNodes, tv, null); // an empty tag stays visible until it can be filled
    syncButtons(sheet, fields, tv);
    fields.forEach((f) => {
      if (f.type !== "rich_text") return;
      const w = wrap(f.id);
      if (w && w.rtRetag) w.rtRetag(tv);
    });
  };

  // "2 of 4 required" in the top bar (only questions that are showing count)
  function updateProgress() {
    let need = 0, done = 0;
    fields.forEach((f) => {
      if (!f.required || !canRequire(f.type) || LAYOUT.includes(f.type) || f.type === "photo") return;
      if (!shown.has(f.id) || f.liveHide || locked.has(f.id)) return;;
      const w = wrap(f.id);
      if (!w) return;
      need++;
      if (!isBlank(readField(f, w, rctx()))) done++;
    });
    lastProgress = { need, done };
    progressEl.hidden = !need;
    progressEl.classList.toggle("is-done", done === need);
    progressEl.textContent = done === need ? "All required answered" : `${done} of ${need} required`;
  }
  // Back from "Fill in consent now": put the answers back
  if (isReturnLeg) {
    const a = ret.answers || {};
    fields.forEach((f) => {
      const w = wrap(f.id);
      if (!w || !(f.id in a)) return;
      tableInvWrite(f, w, a);
      writeField(f, w, a[f.id]);
      writeExtras(f, w, a[`${f.id}__x`]);
    });

    $all(sheet, "[data-linked]").forEach((el) => { if (el.value) el.dataset.touched = "1"; });
    clearReturn();
    dirty = Object.keys(a).length > 0;
    const redo = fields.some((f) => f.type === "signature" || f.type === "aftercare" || (f.type === "image" && (f.source === "staff" || f.annotate)));
    showToast(redo
      ? "Welcome back. Your answers are restored. Add any signatures, photos or aftercare again."
      : "Welcome back. Your answers are restored.");
  }
  if (editing) {   // the saved answers, back in the boxes
    restoreAnswers(sub.answers || {});
    fields.forEach((f) => {
      const v = sub.answers[f.id];
      const w = wrap(f.id);
      if (f.type === "image" && w && v && typeof v === "object") writeImageQs(f, w, v.questions);
    });
    dirty = false;
  }
  if (copy) {
    restoreAnswers(copy.answers || {});
    Object.entries(copy.imageQs || {}).forEach(([id, qs]) => {
      const f = fields.find((x) => x.id === id);
      const w = wrap(id);
      if (f && w) writeImageQs(f, w, qs);   // e.g. "Treatment or touch-up?" under the picture
    });
    dirty = true;
  }
  if (draft) {   // carrying on a draft: answers, the questions under pictures, photos and products
    const a = draft.answers || {};
    restoreAnswers(a);
    const extra = root.querySelector('[data-role="draft-note"] ul');
    fields.forEach((f) => {
      const v = a[f.id];
      const w = wrap(f.id);
      if (!w || !v || typeof v !== "object") return;
      if (f.type === "image" && f.source !== "staff") writeImageQs(f, w, v.questions);
      if (f.type === "image" && f.source === "staff" && w.photoWrite) w.photoWrite(v.photos);
      if (f.type === "consumables" && Array.isArray(v.lines) && v.lines.length) {
        if (w.csWrite) w.csWrite(v);
        else if (extra) {
          const txt = v.lines.map((l) => [l.name, l.total ?? l.amount, l.unit]
            .filter((x) => x !== undefined && x !== null && x !== "").join(" ")).join(", ");
          extra.insertAdjacentHTML("beforeend", `<li>Products typed in the draft: <strong>${esc(txt)}</strong>.
            Amounts that follow the face chart fill in by themselves; type any others again below.</li>`);
        }
      }
    });
    dirty = false;
  }
  refresh();

  /* ---------- Editing: the markings on pictures open ready to change ---------- */
  if (editing) {
    const markable = fields.filter((f) => f.type === "image" && f.source !== "staff" && f.annotate && f.fileId);
    const savedPic = (f) => (sub.answers[f.id] && typeof sub.answers[f.id] === "object" ? sub.answers[f.id] : {});
    const OLD_NOTE = "Saved before drawn lines were kept separately. The marks are back and can be changed. If you change anything on this picture, its freehand drawing, plain dots and plain lines are left off. Leave it untouched to keep it exactly as saved.";
    const bar = (f, html) => {
      const w = wrap(f.id);
      if (!w) return;
      const old = w.querySelector(".ff-remark");
      if (old) old.remove();
      if (html) w.insertAdjacentHTML("beforeend", `<div class="ff-remark" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px">${html}</div>`);
    };

    function openMarks(f) {
      const w = wrap(f.id);
      if (!w || annots[f.id]) return;
      w.querySelectorAll(".an-sum").forEach((x) => x.remove());
      bar(f, '<small class="fe-help">Loading the markings…</small>');
      attachAnnotators(sheet, [f], {
        markSets, into: annots, restore: true, initial: { [f.id]: savedPic(f) },
        // After the picture is set up (a cached picture loads before it's added to annots)
        onInitial: (ff, skipped) => setTimeout(() => {
          if (!root.isConnected) return;
          locked.delete(f.id);
          const tq = tagQuestion(f);   // new marks follow "Treatment or touch-up?"
          const ans = tq ? readImageQs(f, w).find((x) => x.id === tq.id) : null;
          if (ans && annots[f.id] && annots[f.id].setTag) annots[f.id].setTag(ans.value);
          bar(f, `${skipped.length ? `<small class="fe-help" style="color:#b45309">${skipped.length} mark${skipped.length === 1 ? "" : "s"} (${
            esc([...new Set(skipped)].join(", "))}) couldn't be put back, because the marking set no longer has that value.</small>` : ""}${
            oldInkOf(f.id) ? `<small class="fe-help" style="color:#b45309">${esc(OLD_NOTE)}</small>` : ""}
            <button type="button" class="lh-btn is-quiet" data-unmark="${esc(f.id)}">Back to as saved</button>`);
          refresh();
        }, 0),
      });
    }

    // Back to the markings as saved: a fresh chart, so the old chart's buttons stop listening
    function resetMarks(f) {
      const w = wrap(f.id);
      const box = w && w.querySelector("[data-annot-img]");
      if (!box) return;
      delete annots[f.id];
      locked.add(f.id);
      const fresh = box.cloneNode(false);   // a copy without the old chart's listeners
      fresh.classList.remove("is-drawing");
      box.replaceWith(fresh);
      const head = w.querySelector("[data-chart-total]");
      if (head) head.innerHTML = "";
      openMarks(f);
      refresh();
    }

    markable.forEach(openMarks);
    sheet.addEventListener("click", (e) => {
      const k = e.target.closest("[data-unmark]");
      const f = k && fields.find((x) => x.id === k.dataset.unmark);
      if (f) resetMarks(f);
    });
  }
  // Consent and prescription checks: in the background, and again whenever one is saved for this patient
  // (another tab, another device, an online form), when this tab comes back into view, or with Check again
  const consentFields = fields.filter((f) => f.type === "consent_status" || f.type === "prescription_status");
  let consentReady = !consentFields.length;
  const waitingFor = new Set();   // consent forms opened in a new tab and not found yet
  let consentJob = null;
  let consentAgain = false;       // asked again while a check was running: one more once it finishes
  let lastChecked = null;
  const paintConsents = () => consentFields.forEach((f) => {
    const el = wrap(f.id) && wrap(f.id).querySelector(".fe-consent");
    if (el) el.outerHTML = consentHtml(f, consent[f.id], {
      canStart: !embedded && !editing,   // no leaving the overlay mid-task
      live: !editing,
      waiting: waitingFor.has(f.consentFormId),
      checking: !!consentJob && consentReady,   // "Checking…" on a recheck, not the first check
      checkedAt: lastChecked,
    });
  });
  function runConsentCheck(again = false) {
    if (!consentFields.length) return Promise.resolve();
    if (consentJob) { if (again) consentAgain = true; return consentJob; }
    const before = new Set(consentFields.filter((f) => consent[f.id] && consent[f.id].found).map((f) => f.id));
    consentJob = checkConsents(consentFields, patient)
      .then((res) => { Object.assign(consent, res); lastChecked = new Date(); })
      .catch((err) => {
        console.warn("Consent check failed:", err);
        if (!again) consentFields.forEach((f) => { consent[f.id] = { found: false, date: "", submissionId: "", name: "" }; });
        else showToast("Couldn't check the records just now. Try Check again in a moment.");
      })
      .finally(() => {
        consentJob = null;
        consentReady = true;
        if (!root.isConnected) return;
        const found = consentFields.filter((f) => consent[f.id] && consent[f.id].found && !before.has(f.id));
        found.forEach((f) => waitingFor.delete(f.consentFormId));
        paintConsents();
        refresh();
        if (again && found.length) {
          showToast(`${found.map((f) => consent[f.id].name || "It").join(", ")} is now on file. Carry on with ${ver.name}.`);
        }
        if (consentAgain) { consentAgain = false; runConsentCheck(true); }
      });
    if (again && consentReady) paintConsents();
    return consentJob;
  }
  if (editing) {   // the checks stay as they were when it was saved
    consentFields.forEach((f) => { consent[f.id] = sub.answers[f.id] || { found: false, date: "", submissionId: "", name: "" }; });
    consentReady = true;
    paintConsents();
  } else runConsentCheck();

  let stopConsentWatch = () => {};   // the Task Manager overlay calls this when it closes
  if (consentFields.length && !editing) {
    let timer = 0;
    const soon = () => { clearTimeout(timer); timer = setTimeout(() => { if (root.isConnected) runConsentCheck(true); }, 300); };
    const relevant = (templateId, category) => ["consent", "prescription"].includes(category)
      || consentFields.some((f) => f.consentFormId === templateId);

    // 1) Live: a form saved or changed for this patient anywhere (another tab or device, an online form)
    let first = true;
    const offLive = onSnapshot(subQuery(patient), (snap) => {
      if (!root.isConnected) { cleanup(); return; }
      if (first) { first = false; return; }   // what was already there: the first check covers it
      if (snap.docChanges().some((c) => {
        const x = c.doc.data() || {};
        return relevant(String(x.templateId || ""), String(x.category || ""));
      })) soon();
    }, (err) => console.warn("Live consent check stopped:", err));

    // 2) Another tab on this computer says it saved one (usually just before Firestore's own update)
    const offSaved = onFormSaved((m) => {
      if (!root.isConnected) { cleanup(); return; }
      if (m.patientId === patient.id && relevant(m.templateId, m.category)) soon();
    });

    // 3) Back on this tab with something still missing
    const onVis = () => {
      if (!root.isConnected) { cleanup(); return; }
      if (document.visibilityState !== "visible") return;
      const missing = consentFields.some((f) => !(consent[f.id] && consent[f.id].found));
      if (waitingFor.size || (missing && (!lastChecked || Date.now() - lastChecked.getTime() > 15000))) soon();
    };
    document.addEventListener("visibilitychange", onVis);

    const onLeave = () => setTimeout(() => { if (!root.isConnected) cleanup(); }, 0);
    window.addEventListener("hashchange", onLeave);
    stopConsentWatch = () => cleanup();
    function cleanup() {
      clearTimeout(timer);
      offLive();
      offSaved();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("hashchange", onLeave);
    }
  }
  
  /* ---------- Wrinkle Relaxer: an area treated again within 6 weeks ---------- */
  const isWr = !embedded && !editing && tpl.category === "treatment" && formGroup({ name: ver.name,
    settings: { ...(ver.settings || {}), ...(tpl.settings && typeof tpl.settings.group === "string" ? { group: tpl.settings.group } : {}) } }) === "wr";
  const wrAreas = isWr ? wrPics(fields) : [];
  let wrRecent = null;           // fieldId -> earlier treatments, once loaded
  const wrAsked = new Map();     // fieldId -> the answer given on this form (it isn't asked again)
  let wrBusy = false, wrTimer = 0;
  const wrKey = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
  const recordDateNow = () => {
    const rd = fields.find((f) => f.type === "record_date" && shown.has(f.id));
    const el = rd && wrap(rd.id) && wrap(rd.id).querySelector(".fe-in");
    return (el && /^\d{4}-\d{2}-\d{2}$/.test(el.value) ? el.value : "") || todayIso();
  };
  // Is this area set to Treatment now? Its "Treatment or touch-up?" answer, else the tags on its marks
  function wrChoice(f) {
    const w = wrap(f.id);
    if (!w || w.hidden || !shown.has(f.id)) return "";
    const q = tagQuestion(f);
    const a = q ? readImageQs(f, w).find((x) => x.id === q.id) : null;
    if (a) return wrKey(a.value) === "treatment" ? "treatment" : "touchup";
    const an = annots[f.id];
    const md = an && an.markData ? an.markData() : null;
    return md && md.marks.some((m) => wrKey(m.tag) === "treatment") ? "treatment" : "";
  }
  // Areas set to Treatment that were treated in the 6 weeks before this record, not yet answered: [{ f, hit }]
  const wrClashes = () => (wrRecent ? wrAreas.map((f) => {
    if (wrAsked.has(f.id) || wrChoice(f) !== "treatment") return null;
    const hit = recentTreatment(wrRecent.get(f.id), recordDateNow());
    return hit ? { f, hit } : null;
  }).filter(Boolean) : []);
  // Touch-up: the answer in the bar and the marks already placed both change
  function wrToTouchup(f) {
    const w = wrap(f.id);
    const q = tagQuestion(f);
    const opt = q && (q.options || []).find((o) => wrKey(o) === "touchup");
    if (w && q && opt) {
      writeImageQs(f, w, [...readImageQs(f, w).filter((x) => x.id !== q.id),
        { id: q.id, label: q.label, value: opt, ...(q.type === "checks" ? { values: [opt] } : {}) }]);
    }
    const an = annots[f.id];
    if (!(an && an.setTag && opt && an.setTag(opt)) && an && an.retag) an.retag("treatment", "touchup");
    noteChange();
    refresh();
  }
  // canCancel: at Save, "Back to the form" stops the save. → false if stopped
  async function wrResolve(list, canCancel) {
    for (const { f, hit } of list) {
      const pick = await askWrArea(f, hit, { canCancel });
      if (!root.isConnected || !pick) return false;
      wrAsked.set(f.id, pick);
      if (pick === "touchup") wrToTouchup(f);
    }
    return true;
  }
  function wrCheckSoon() {
    clearTimeout(wrTimer);
    wrTimer = setTimeout(async () => {
      if (wrBusy || saving || !root.isConnected || document.querySelector("dialog[open]")) return;
      const list = wrClashes();
      if (!list.length) return;
      wrBusy = true;
      try { await wrResolve(list, false); } finally { wrBusy = false; }
    }, 400);
  }
  if (wrAreas.length) {
    loadRecentWr(patient, fields, { templateId: tid })
      .then((m) => { wrRecent = m; wrCheckSoon(); })
      .catch((err) => { console.warn("Earlier Wrinkle Relaxer treatments not checked:", err); wrRecent = new Map(); });
    sheet.addEventListener("input", wrCheckSoon);   // a Treatment answer or mark placed
  }

  /* ---------- From today's appointment: the booked services choose the answers ---------- */
  const apptFields = editing ? [] : fields.filter(apptFillOn);
  const CANCELLED = /cancel|no.?show|\bdna\b|did not attend/i;
  const nameKeyOf = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  // This patient's appointments today (not cancelled): read once, shared by the bar and the answers below
  let todayJob = null;
  function todayAppts() {
    if (!todayJob) {
      const ids = new Set([patient.id, ...patientIds(patient)].filter(Boolean).map(String));
      const me = nameKeyOf(patient.name);
      todayJob = fetchDayAppointments(todayIso())
        .then((day) => (day.appointments || []).filter((a) => !CANCELLED.test(String(a.status || ""))
          && (a.patientId ? ids.has(String(a.patientId)) : !!me && nameKeyOf(a.patientName) === me)))
        .catch((err) => { todayJob = null; throw err; });   // a failed read can be tried again
    }
    return todayJob;
  }

  // The bar at the top: today's booking, so staff can see what the patient is in for
  const apptEl = root.querySelector('[data-role="appt"]');
  if (apptEl) {
    todayAppts()
      .then((list) => {
        if (!root.isConnected || !list.length) return;
        apptEl.innerHTML = `<span class="ff-appt-k">Today</span>${list.map((a) => {
          const svc = (a.services || []).filter(Boolean).join(", ") || "Appointment";
          const who = a.staff && !/^unassigned$/i.test(a.staff) ? String(a.staff) : "";
          const tip = [a.time, svc, who && `with ${who}`].filter(Boolean).join(" · ");
          return `<span class="ff-appt-i" title="${esc(tip)}">${a.time ? `<b>${esc(a.time)}</b>` : ""}<span>${esc(svc)}</span>${
            who ? `<small>${esc(who)}</small>` : ""}</span>`;
        }).join("")}`;
        apptEl.hidden = false;
      })
      .catch((err) => console.warn("Today's appointment not shown:", err));
  }
  function apptNote(w, html, warn = false) {
    const old = w.querySelector(".ff-apptnote");
    if (old) old.remove();
    w.insertAdjacentHTML("beforeend", `<p class="fe-help ff-apptnote${warn ? " is-warn" : ""}">${html}</p>`);
  }
  async function applyApptFill() {
    if (!apptFields.length || !root.isConnected) return;
    if (recordDateNow() !== todayIso()) return;   // backdated: today's booking isn't this record's
    let mine;
    try {
      mine = await todayAppts();
    } catch (err) {
      console.warn("Today's appointments not loaded:", err);
      apptFields.forEach((f) => {
        const w = wrap(f.id);
        if (w && !w.dataset.staffTouched) apptNote(w, "Couldn't check today's appointments, so nothing was chosen. Choose the answers below.", true);
      });
      return;
    }
    if (!root.isConnected) return;
    const services = mine.flatMap((a) => (a.services || []).map((s) => ({
      service: s,
      label: [s, a.time, a.staff && !/^unassigned$/i.test(a.staff) ? `with ${a.staff}` : ""].filter(Boolean).join(" · "),
    })));
    if (!services.length) return;   // nothing booked today: nothing to say
    const booked = [...new Set(services.map((x) => x.service))].join(", ");
    apptFields.forEach((f) => {
      const w = wrap(f.id);
      if (!w || w.dataset.staffTouched) return;   // staff have already answered it
      const m = apptMatch(f, services);
      const multi = f.type === "checkboxes" || f.type === "checkbox_notes";
      if (!m.ticks.length) {
        apptNote(w, `Today's booking (${esc(booked)}) didn't match an answer here. Choose ${multi ? "them" : "one"} below.`);
        return;
      }
      if (!multi && m.ticks.length > 1) {
        apptNote(w, `Today's booking matches more than one answer (${esc(m.ticks.join(", "))}). Choose one below.`, true);
        return;
      }
      const now = readField(f, w, rctx());
      if (f.type === "checkboxes") {
        writeField(f, w, [...new Set([...(Array.isArray(now) ? now : []), ...m.ticks])]);
      } else if (f.type === "checkbox_notes") {
        const have = Array.isArray(now) ? now : [];
        writeField(f, w, [...have, ...m.ticks.filter((o) => !have.some((r) => r.option === o)).map((o) => ({ option: o, note: "" }))]);
      } else {
        writeField(f, w, m.ticks[0]);
      }
      syncChoiceExtras(f, w);
      apptNote(w, `${multi ? "Ticked" : "Chosen"} from today's appointment: <strong>${esc(m.used.join("; "))}</strong>. Check before saving.`);
    });
    refresh();
  }

  /* ---------- Unsaved answers kept on this device ---------- */
  // Never kept: things that can't be stored safely or come back by themselves
  const NO_DRAFT = ["photo", "signature", "image", "aftercare", "consumables", "consent_status",
    "prescription_status", "patient", "calculation"];

  function draftAnswers() {
    const a = {};
    fields.forEach((f) => {
      if (LAYOUT.includes(f.type) || NO_DRAFT.includes(f.type)) return;
      const w = wrap(f.id);
      if (!w || w.hidden) return;
      a[f.id] = readField(f, w, rctx());
      const x = readExtras(f, w);
      if (x) a[`${f.id}__x`] = x;
      if (f.type === "table") Object.assign(a, tableInvRead(f, w)); // discount and payments
    });
    return a;
  }

  function restoreAnswers(a) {
    fields.forEach((f) => {
      const w = wrap(f.id);
      if (!w || !(f.id in a)) return;
      w.dataset.staffTouched = "1";   // answers put back: today's appointment doesn't change them
      tableInvWrite(f, w, a);
      writeField(f, w, a[f.id]);
      writeExtras(f, w, a[`${f.id}__x`]);
    });
    $all(sheet, "[data-linked]").forEach((el) => { if (el.value) el.dataset.touched = "1"; });
  }

  // Works on the page even after leaving it, so the last few seconds of typing are never lost
  function saveDraftNow() {
    clearTimeout(draftTimer);
    if (!draftReady || !draftPending || draftDone) return;
    draftPending = false;
    writeDraft(pid, tid, { version: ver.version, by: (staff && staff.name) || "", answers: draftAnswers() });
  }
  const onDraftHide = () => { if (document.visibilityState === "hidden") saveDraftNow(); };
  const onDraftLeave = () => { if (root.isConnected) return; saveDraftNow(); stopDraft(); };
  function stopDraft() {
    clearTimeout(draftTimer);
    document.removeEventListener("visibilitychange", onDraftHide);
    window.removeEventListener("pagehide", saveDraftNow);
    window.removeEventListener("hashchange", onDraftLeave);
  }
  function finishDraft() { draftDone = true; stopDraft(); clearDraft(pid, tid); }
  document.addEventListener("visibilitychange", onDraftHide);
  window.addEventListener("pagehide", saveDraftNow);
  window.addEventListener("hashchange", onDraftLeave);

  // An earlier draft of this form for this patient: offer to put it back (not when editing a saved one)
  if (!editing) (async () => {
    pruneDrafts();
    let old = isReturnLeg || copy ? null : readDraft(pid, tid);
    if (old && draft && draft.updatedAt && Number(old.at) <= draft.updatedAt.getTime()) {   // the saved draft is newer
      clearDraft(pid, tid);
      old = null;
    }
    if (old && Object.keys(old.answers).length) {
      const resume = handSaved ? true : await askResumeDraft(old, { updated: Number(old.version) !== Number(ver.version) });
      if (!root.isConnected) return;
      if (resume) {
        restoreAnswers(old.answers);
        dirty = true;
        refresh();
        const redo = fields.some((f) => ["signature", "aftercare", "consumables"].includes(f.type)
          || (f.type === "image" && (f.source === "staff" || f.annotate)));
        showToast(redo
          ? "Answers put back. Add any signatures, photos, drawings, aftercare and products again."
          : "Answers put back.");
      } else {
        clearDraft(pid, tid);
      }
    }
    draftPending = false; // anything that happened while setting up isn't staff typing
    draftReady = true;
    if (!isReturnLeg) applyApptFill();   // after any draft, so put-back answers win
  })();


  /* ---------- Start from the last one ---------- */
  // Never copied from an earlier visit: anything that belongs to today
  const NO_COPY = [...NO_DRAFT, "record_date", "date", "clinician"];
  const lastEl = root.querySelector('[data-role="last"]');
  let lastSub = null;

  if (lastEl) {
    listSubmissionsForPatient([patient.id, ...patientIds(patient)]) // newest first, answers included
      .then((subs) => {
        const prev = subs.find((s) => s.templateId === tid);
        if (!prev || !root.isConnected) return;
        lastSub = prev;
        lastEl.innerHTML = `
          <span>${esc(ver.name)} was last filled in for ${esc(patient.firstName || patient.name)} on
            <strong>${esc(niceDate(prev.recordDate))}</strong>${prev.createdBy ? ` by ${esc(prev.createdBy)}` : ""}.</span>
          <span class="ff-last-acts">
            <button type="button" class="ff-btn" data-act="copy-last">Start from that one</button>
            <button type="button" class="ff-btn is-quiet" data-act="copy-dismiss">No thanks</button>
          </span>`;
        lastEl.hidden = false;
      })
      .catch((err) => console.warn("Last form not checked:", err));

    lastEl.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="copy-last"]')) copyLast();
      else if (e.target.closest('[data-act="copy-dismiss"]')) lastEl.hidden = true;
    });
  }
  // A new form when this patient already has a draft of it: offer the draft, so there aren't two
  const hasDraftEl = root.querySelector('[data-role="has-draft"]');
  if (hasDraftEl) {
    listDraftsFresh(patient)
      .then((list) => {
        const d = list.find((x) => x.templateId === tid);
        if (!d || !root.isConnected || draftId) return;
        hasDraftEl.innerHTML = `
          <span>There's a draft of ${esc(ver.name)} for ${esc(patient.firstName || patient.name)}, saved
            <strong>${esc(draftWhen(d.updatedAt))}</strong>${d.updatedBy || d.createdBy ? ` by ${esc(d.updatedBy || d.createdBy)}` : ""}.</span>
          <span class="ff-last-acts">
            <a class="ff-btn is-primary" href="${draftHref(patient.id, d)}">Continue the draft</a>
            <button type="button" class="ff-btn is-quiet" data-act="draft-dismiss">Start a new one</button>
          </span>`;
        hasDraftEl.hidden = false;
      })
      .catch((err) => console.warn("Drafts not checked:", err));
    hasDraftEl.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="draft-dismiss"]')) hasDraftEl.hidden = true;
    });
  }
  async function copyLast() {
    if (!lastSub) return;
    if (dirty && !(await confirmDialog({
      title: "Replace your answers?",
      message: `Answers you've already typed will be replaced with the ones from ${niceDate(lastSub.recordDate)}.`,
      confirmLabel: "Replace", tone: "warning",
    }))) return;
    if (!root.isConnected) return;

    const a = lastSub.answers || {};
    const pick = {};
    fields.forEach((f) => {
      if (LAYOUT.includes(f.type) || NO_COPY.includes(f.type) || f.fill || !(f.id in a)) return; // f.fill: fills in by itself
      pick[f.id] = a[f.id];
      if (`${f.id}__x` in a) pick[`${f.id}__x`] = a[`${f.id}__x`];
      if (f.type === "table") Object.assign(pick, tableInvRead(f, wrap(f.id))); // today's discount and payments stay
    });
    if (!Object.keys(pick).some((k) => !k.includes("__"))) {
      showToast("There was nothing on that form to copy.");
      lastEl.hidden = true;
      return;
    }
    restoreAnswers(pick);
    noteChange();
    refresh();
    lastEl.hidden = true;
    const changed = Number(lastSub.version) !== Number(ver.version);
    showToast(`Answers copied from ${niceDate(lastSub.recordDate)}. Check each one${
      changed ? ", and any questions added since" : ""}, then add today's signatures and photos.`);
  }

  /* ---------- Hand to patient ---------- */
  let handLock = "";   // the hashed code while the patient has the iPad
  let handFails = 0, handWaitUntil = 0;
  const wrapEl = root.querySelector(".ff-wrap");
  const hoBar = root.querySelector('[data-role="ho-bar"]');
  const hoDone = root.querySelector('[data-role="ho-done"]');

  // Swiping back stays on this page while it's locked
  const onHandPop = () => {
    if (!root.isConnected) { window.removeEventListener("popstate", onHandPop); document.body.classList.remove("ff-handing"); return; }
    if (handLock) history.pushState({ dmHand: 1 }, "", location.href);
  };

  function enterHandover() {
    wrapEl.classList.add("is-handover");
    document.body.classList.add("ff-handing");
    fields.forEach((f) => { const w = wrap(f.id); if (w && !forPatient(f)) w.classList.add("is-staffonly"); });
    hoBar.hidden = false;
    hoDone.hidden = true;
    sheet.hidden = false;
    history.pushState({ dmHand: 1 }, "", location.href);
    window.addEventListener("popstate", onHandPop);
    const el = document.documentElement;
    const fs = el.requestFullscreen || el.webkitRequestFullscreen;
    if (fs) { try { const p = fs.call(el); if (p && p.catch) p.catch(() => {}); } catch { /* not allowed here */ } }
    wrapEl.scrollTop = 0;
  }

  function leaveHandover() {
    handLock = "";
    clearHand();
    wrapEl.classList.remove("is-handover");
    document.body.classList.remove("ff-handing");
    $all(sheet, ".is-staffonly").forEach((w) => w.classList.remove("is-staffonly"));
    hoBar.hidden = true;
    hoDone.hidden = true;
    sheet.hidden = false;
    msgEl.textContent = "";
    window.removeEventListener("popstate", onHandPop);
    const out = document.exitFullscreen || document.webkitExitFullscreen;
    if ((document.fullscreenElement || document.webkitFullscreenElement) && out) {
      try { const p = out.call(document); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
    }
    refresh();
    window.scrollTo(0, 0);
    showToast("Back to you. Check the patient's answers, then save.");
  }

  async function startHandover() {
    const code = await askCode({
      title: "Hand to the patient",
      text: "Choose a 4 to 6 digit code. You'll need it to take the iPad back. The patient only sees their own questions.",
      confirm: "Hand over",
      check: (v) => (/^\d{4,6}$/.test(v) ? "" : "Use 4 to 6 numbers."),
    });
    if (!code || !root.isConnected) return;
    handLock = await hashCode(code);
    writeHand(pid, tid, handLock);
    handFails = 0;
    enterHandover();
  }

  async function unlockHandover() {
    const code = await askCode({
      title: "Staff only",
      text: "Enter the code chosen when the iPad was handed over.",
      confirm: "Unlock",
      hide: true,
      check: async (v) => {
        if (Date.now() < handWaitUntil) return "Too many tries. Wait 30 seconds, then try again.";
        if ((await hashCode(v)) === handLock) return "";
        handFails++;
        if (handFails >= 5) { handFails = 0; handWaitUntil = Date.now() + 30000; return "Too many tries. Wait 30 seconds, then try again."; }
        return "That code isn't right.";
      },
    });
    if (code && root.isConnected) leaveHandover();
  }

  // The patient's required questions only; staff questions are checked when staff save
  function patientFinished() {
    refresh();
    const mine = problems().filter((p) => { const f = fields.find((x) => x.id === p.id); return f && forPatient(f); });
    showProblems(mine);
    if (mine.length) return;
    sheet.hidden = true;
    hoBar.hidden = true;
    hoDone.hidden = false;
    wrapEl.scrollTop = 0;
  }

  if (offerHand) {
    root.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="handover"]')) startHandover();
      else if (e.target.closest('[data-act="ho-finish"]')) patientFinished();
      else if (e.target.closest('[data-act="ho-unlock"]')) unlockHandover();
      else if (e.target.closest('[data-act="ho-back"]')) { hoDone.hidden = true; sheet.hidden = false; hoBar.hidden = false; }
    });
    if (handSaved) { handLock = handSaved; enterHandover(); } // refreshed while the patient had it
  }

    sheet.addEventListener("input", (e) => {
    if (e.target.matches && e.target.matches("[data-linked]")) e.target.dataset.touched = "1"; // staff typed: stop following
    const tw = e.target.closest && e.target.closest("[data-fid]");
    if (tw) tw.dataset.staffTouched = "1";   // today's appointment doesn't change it now
    const clinPick = e.target.closest("[data-clin-pick]");
    if (clinPick) {
      const d = staffList.find((s) => s.id === clinPick.value);
      fillClin(clinPick.closest("[data-fid]"), d || {}, true);
    }
    noteChange();
    refresh();
    const w = e.target.closest("[data-fid]");
    if (w && w.classList.contains("is-invalid")) {
      w.classList.remove("is-invalid");
      const err = w.querySelector(".ff-err");
      if (err) err.remove();
    }
    // Ticking "Other" (or a choice that asks for details) jumps into its box
    const t = e.target;
    if (w && t.matches('input[type="radio"], input[type="checkbox"], select') && (t.tagName === "SELECT" || t.checked)) {
      const row = t.closest(".fe-optx");
      const box = row ? row.querySelector("[data-other], [data-cmt], [data-subother], [data-subcmt]") : w.querySelector("[data-other]:not([hidden]), [data-cmt]:not([hidden])");
      if (box && !box.hidden) box.focus();
    }
  });

    // Tables: + Add a row / remove an added row
  sheet.addEventListener("click", (e) => {
    if (tableClick(e.target, fields)) { noteChange(); refresh(); }
  });
  fields.filter((f) => f.type === "table").forEach((f) => syncTableRows(f, wrap(f.id)));

  // The same-tab way (used if the browser blocks the new tab): keep the answers so far, open the consent here, come back after
  function fillHere(cid, kind) {
    const draft = {};
    fields.forEach((f) => {
      if (LAYOUT.includes(f.type) || ["photo", "signature", "image", "aftercare", "consumables", "consent_status", "prescription_status"].includes(f.type)) return;
      const w = wrap(f.id);
      if (!w || w.hidden) return;
      draft[f.id] = readField(f, w, rctx());
      const x = readExtras(f, w);
      if (x) draft[`${f.id}__x`] = x;
      if (f.type === "table") Object.assign(draft, tableInvRead(f, w));
    });
    writeReturn({
      at: Date.now(), patientId: pid, templateId: tid, templateName: ver.name,
      consentId: cid, kind,
      returnHash: `#/fill/${encodeURIComponent(pid)}/${encodeURIComponent(tid)}`,
      answers: draft,
    });
    dirty = false; // the answers are kept, so don't ask "Leave without saving?"
    location.hash = `#/fill/${encodeURIComponent(pid)}/${encodeURIComponent(cid)}`;
  }

  root.addEventListener("click", (e) => {
    if (e.target.closest("[data-consent-recheck]")) { runConsentCheck(true); return; }
    // "Fill in consent / prescription now": a new tab, so this form stays exactly as it is
    const btn = e.target.closest("[data-consent-tab], [data-consent-go]");
    if (btn) {
      const cid = btn.dataset.consentTab || btn.dataset.consentGo;
      const kind = btn.dataset.kind || "Consent";
      const w = window.open(`${location.pathname}${location.search}#/fill/${encodeURIComponent(pid)}/${encodeURIComponent(cid)}`,
        tabName({ p: pid, t: cid, n: ver.name, k: kind }));
      if (w) {
        try { w.focus(); } catch { /* ignore */ }
        waitingFor.add(cid);
        paintConsents();
        return;
      }
      // Pop-ups blocked: the same-tab way instead
      showToast(`Opening the ${kind.toLowerCase()} here. You'll come back to ${ver.name} when it's saved.`);
      fillHere(cid, kind);
      return;
    }
    // The consent tab: the patient's profile in another tab
    if (e.target.closest('[data-act="open-profile"]')) {
      window.open(`${location.pathname}${location.search}${patientHref}`, "_blank");
    }
  });

  /* ---------- Treatment records: a picture with no markings (a reminder, never required) ---------- */
  const markPics = !editing && tpl.category === "treatment"
    ? fields.filter((f) => f.type === "image" && f.source !== "staff" && f.annotate && f.fileId) : [];
  const markOkd = new Set();   // pictures staff chose to save without markings
  const picName = (f) => String(f.label || f.fileName || "This picture").trim();
  // Showing, loaded, and nothing on it
  const unmarked = () => markPics.filter((f) => {
    const w = wrap(f.id), a = annots[f.id];
    return w && a && !w.hidden && !f.liveHide && shown.has(f.id) && a.isEmpty();
  });
  const clearNoMark = (w) => {
    w.classList.remove("is-nomark");
    const n = w.querySelector(".ff-nomark");
    if (n) n.remove();
  };
  function flagUnmarked(list) {
    $all(sheet, ".is-nomark").forEach(clearNoMark);
    list.forEach((f) => {
      const w = wrap(f.id);
      if (!w) return;
      w.classList.remove("is-nomark");
      void w.offsetWidth;   // the outline pulses again each time
      w.classList.add("is-nomark");
      w.insertAdjacentHTML("beforeend", `<p class="ff-nomark" role="status">${svg(ICONS.signature)}<span>No marking noted on
        <strong>${esc(picName(f))}</strong> yet. Tap the picture to place a mark, or draw on it.</span></p>`);
    });
  }
  // The note goes as soon as anything is placed on the picture
  if (markPics.length) {
    sheet.addEventListener("input", (e) => {
      const w = e.target.closest && e.target.closest(".is-nomark");
      const a = w && annots[w.dataset.fid];
      if (a && !a.isEmpty()) clearNoMark(w);
    });
  }

  /* ---------- Checking and saving ---------- */
  function problems() {
    const out = [];
    const t = todayIso();
    fields.forEach((f) => {
      if (LAYOUT.includes(f.type) || f.type === "photo") return;
      if (!shown.has(f.id)) return; // hidden questions are never required
      if (f.liveHide) return;       // staff can't see it, so they can't be asked to fix it
      if (locked.has(f.id)) return;  // kept as saved
      const w = wrap(f.id);
      if (!w) return;
      const v = readField(f, w, rctx());
      if (f.type === "image" && f.source !== "staff") {
        const got = new Set(readImageQs(f, w).map((q) => q.id));
        const miss = (f.questions || []).find((q) => q.required && String(q.label || "").trim() && !got.has(q.id));
        if (miss) { out.push({ id: f.id, msg: `Answer “${miss.label}”.` }); return; }
      }
      if (f.type === "aftercare" && w.acProblem) {
        const m = w.acProblem();
        if (m) { out.push({ id: f.id, msg: m }); return; }
      }
      if (f.type === "consumables" && w.csProblem) {
        const m = w.csProblem();
        if (m) { out.push({ id: f.id, msg: m }); return; }
      }
      if (f.required && canRequire(f.type) && isBlank(v)) {
        out.push({ id: f.id, msg: f.type === "signature" ? "Sign here before saving." : "Answer this question." });
        return;
      }
      if (f.type === "email" && v && !EMAIL_RE.test(v)) out.push({ id: f.id, msg: "Enter a valid email address." });
      if (f.type === "table") {
        const inv = tableInvoice(f);
        const d = readTableDisc(f, w);
        if (inv && inv.disc === "percent" && d !== null && d > 100) out.push({ id: f.id, msg: "The discount can't be more than 100%." });
        else if (readTablePays(f, w).some((p) => p.amount > 0 && !p.method)) out.push({ id: f.id, msg: "Choose how each payment was made." });
        else if (readTablePays(f, w).some((p) => p.amount > 0 && !p.date)) out.push({ id: f.id, msg: "Add the date of each payment." });
      }
      if (f.type === "date" && v) {
        if (f.range === "past" && v > t) out.push({ id: f.id, msg: "Choose today or an earlier date." });
        if (f.range === "future" && v < t) out.push({ id: f.id, msg: "Choose today or a later date." });
      }
      if (f.type === "number" && v !== null) {
        if (f.min !== null && f.min !== undefined && v < Number(f.min)) out.push({ id: f.id, msg: `Enter ${f.min} or more.` });
        else if (f.max !== null && f.max !== undefined && v > Number(f.max)) out.push({ id: f.id, msg: `Enter ${f.max} or less.` });
      }
      if (f.type === "signature" && v && f.showNameDate !== false && !v.name) {
        out.push({ id: f.id, msg: "Add the name of the person signing." });
      }
      if ((f.type === "consent_status" || f.type === "prescription_status") && f.block && !(consent[f.id] && consent[f.id].found)) {
        out.push({ id: f.id, msg: f.type === "prescription_status"
          ? "There's no valid prescription on file, so this form can't be saved yet."
          : "There's no valid consent on file, so this form can't be saved yet." });
      }
      if (w.photoFailed && w.photoFailed()) {
        out.push({ id: f.id, msg: "A photo didn't upload. Tap Retry on it, or remove it." });
      }
      const ob = w.querySelector("[data-other]");
      const onRow = w.querySelector(".fe-optnote.is-other");
      const onTicked = onRow && onRow.querySelector('input[type="checkbox"]').checked;
      const subOtherEmpty = $all(w, "[data-subother]").some((x) => !x.hidden && !x.value.trim());
      if ((ob && !ob.hidden && !ob.value.trim()) || (onTicked && !onRow.querySelector(".fe-note-in").value.trim()) || subOtherEmpty) {
        out.push({ id: f.id, msg: `Type the “${otherLabel(f)}” answer.` });
      } else if (f.commentRequired && $all(w, "[data-cmt]").some((c) => !c.hidden && !c.value.trim())) {
        out.push({ id: f.id, msg: "Add the details for the ticked answer." });
      } else if ($all(w, "[data-subcmt][data-req]").some((c) => !c.hidden && !c.value.trim())) {
        out.push({ id: f.id, msg: "Add the comment for the ticked sub-option." });
      }
    });
    return out;
  }

  function showProblems(list) {
    $all(sheet, ".ff-err").forEach((e) => e.remove());
    $all(sheet, ".is-invalid").forEach((e) => e.classList.remove("is-invalid"));
    list.forEach(({ id, msg }) => {
      const w = wrap(id);
      if (!w) return;
      w.classList.add("is-invalid");
      w.insertAdjacentHTML("beforeend", `<p class="ff-err" role="alert">${esc(msg)}</p>`);
    });
    msgEl.textContent = list.length ? `${list.length} question${list.length === 1 ? " needs" : "s need"} attention.` : "";
    if (list.length) {
      const first = wrap(list[0].id);
      first.scrollIntoView({ block: "center", behavior: "smooth" });
      const inp = first.querySelector("input:not([readonly]):not([type='hidden']), textarea, select");
      if (inp) inp.focus({ preventScroll: true });
    }
  }
  // The consent tab, once saved: says so, then closes itself
  function showTabDone() {
    root.innerHTML = `<div class="state ff-tab-done"><strong>${esc(ver.name)} saved</strong>
      ${esc(tabMode.n)} in your other tab has been updated. This tab will close by itself.
      <div class="retry">
        <button type="button" class="btn-primary" data-act="tab-close">Close this tab</button>
        <a class="btn-ghost" href="${patientHref}">Open ${esc(patient.name)}'s page</a>
      </div></div>`;
    root.querySelector('[data-act="tab-close"]').addEventListener("click", () => window.close());
    setTimeout(() => window.close(), 1500);
  }
  async function save(kind) {
    if (kind === "draft") { saveAsDraft(); return; }
    if (saving) return;
    if (!consentReady) { msgEl.textContent = "Still checking consent records. Try again in a moment."; return; }
    // Let photos that are still uploading finish first
    const pending = fields.map((f) => { const w = wrap(f.id); return w && w.photoPending ? w.photoPending() : null; }).filter(Boolean);
    if (pending.length) {
      msgEl.textContent = "Finishing photo uploads…";
      await Promise.all(pending);
      msgEl.textContent = "";
    }
    refresh();
    const list = problems();
    showProblems(list);
    if (list.length) return;
    // Pictures to mark with nothing on them: a reminder, never required
    const bare = unmarked().filter((f) => !markOkd.has(f.id));
    if (bare.length) {
      const pick = await askNoMarks(bare.map((f) => {
        const img = wrap(f.id).querySelector(".an-stage img");
        return { name: picName(f), src: (img && img.src) || "" };
      }));
      if (!root.isConnected) return;
      if (pick !== "save") {
        flagUnmarked(bare);
        wrap(bare[0].id).scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }
      bare.forEach((f) => markOkd.add(f.id));
      flagUnmarked([]);
    }
    // Wrinkle Relaxer: any area set to Treatment that was treated in the last 6 weeks
    if (wrAreas.length) {
      if (!wrRecent) {
        msgEl.textContent = "Checking earlier Wrinkle Relaxer treatments…";
        wrRecent = await loadRecentWr(patient, fields, { templateId: tid }).catch(() => new Map());
        msgEl.textContent = "";
      }
      const clash = wrClashes();
      if (clash.length && !(await wrResolve(clash, true))) return;
    }

    // Only questions that are showing are saved
    const answers = {}, signatures = {};
    fields.forEach((f) => {
      if (LAYOUT.includes(f.type) || f.type === "photo") return;
      if (!shown.has(f.id)) return;
      const w = wrap(f.id);
      if (!w) return;
      answers[f.id] = readField(f, w, rctx());
      const extra = readExtras(f, w);
      if (extra) answers[`${f.id}__x`] = extra;
      if (f.type === "table") Object.assign(answers, tableInvRead(f, w)); // discount and payments
      if (f.type === "image" && f.source !== "staff") {
        const a = annots[f.id];
        const out = {};
        if (a && !a.isEmpty()) {
          out.drawing = a.toDataURL();
          if (a.markData) Object.assign(out, a.markData());
          const ink = a.strokeData ? a.strokeData() : null;   // so the markings can be changed later
          if (Array.isArray(ink)) out.strokes = ink;
        }
        const qs = readImageQs(f, w);
        if (qs.length) out.questions = qs;
        answers[f.id] = Object.keys(out).length ? out : "";
      }
      if (f.type === "signature" && pads[f.id] && !pads[f.id].isEmpty()) signatures[f.id] = pads[f.id].toDataURL();
    });
    answers.__tags = liveTags(); // frozen, so the saved copy and PDF always read the same
    const rd = fields.find((f) => f.type === "record_date" && shown.has(f.id));
    let recordDate = rd ? answers[rd.id] : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recordDate || "")) recordDate = todayIso();
    if (editing) {
      // Pictures not opened, or opened and left as they were, keep exactly what was saved
      const keep = new Set([...locked, ...Object.keys(annots).filter((id) => annots[id] && annots[id].isChanged && !annots[id].isChanged())]);
      keep.forEach((id) => {
        const f = fields.find((x) => x.id === id);
        const was = sub.answers[id];
        if (f && f.type === "image" && f.source !== "staff" && was && typeof was === "object") {
          const qs = readImageQs(f, wrap(id));   // the questions under the picture can change; the markings can't
          const { questions, ...rest } = was;
          answers[id] = qs.length ? { ...rest, questions: qs } : rest;
        } else if (was !== undefined) answers[id] = was;
      });
      await saveEdit(answers, recordDate);
      return;
    }
    // Products used: taken off stock in the same save as the record
    const csLines = fields.filter((f) => f.type === "consumables" && shown.has(f.id))
      .flatMap((f) => { const w = wrap(f.id); return w && w.csPlan ? w.csPlan() : []; });

    const btn = saveBtns.find((b) => b.dataset.save === kind);
    const lbl = btn && btn.querySelector("span"); const label = lbl ? lbl.textContent : "";
    saving = true;
    saveBtns.forEach((b) => { b.disabled = true; });
    if (lbl) lbl.textContent = "Saving…";
    msgEl.textContent = "";
    try {
      const id = await saveSubmission({
        templateId: tid,
        templateName: ver.name,
        category: tpl.category,
        // The treatment group as it's set now (it changes without publishing), otherwise as published
        group: formGroup({ name: ver.name, settings: { ...(ver.settings || {}),
          ...(tpl.settings && typeof tpl.settings.group === "string" ? { group: tpl.settings.group } : {}) } }),
        version: ver.version,
        patientId: patient.id,
        patientPttId: patient.pttId || "",
        patientName: patient.name || "",
        recordDate,
        answers,
        signatures,
      }, staff, csLines.length ? {
        consume: (tx, subId) => consumeInTx(tx, {
          submissionId: subId, lines: csLines, patientId: patient.id, patientName: patient.name || "",
          formName: ver.name, recordDate, staff,
        }),
      } : undefined);
      dirty = false;
      finishDraft();
      if (draftId) await deleteDraft(draftId).catch((err) => console.warn("Draft not removed after saving:", err));
      // Any other tab with this patient's form open checks its consents again
      announceSaved({ type: "form-saved", patientId: patient.id, templateId: tid, category: tpl.category, submissionId: id });
      if (embedded) { stopConsentWatch(); embedded.onSaved(id, kind); return; }
      if (tabMode) {
        window.name = "";   // this tab is an ordinary tab again
        if (kind === "save") { showTabDone(); return; }
      }
      if (kind === "save" && isConsentLeg) {
        location.hash = ret.returnHash;
        showToast(`${ver.name} saved. Back to ${ret.templateName}.`);
      } else if (kind === "save" && SAVED_OVERLAY.includes(tpl.category)) {
        // Stay on this record (its TxR tab) with a Saved overlay. The profile tab updates itself.
        highlightRecord(id);
        markJustSaved(id);
        location.replace(`#/form-record/${encodeURIComponent(id)}`);   // replace: Back doesn't return to the empty form
      } else if (kind === "save") {
        if (tpl.category === "consent" || tpl.category === "treatment") highlightRecord(id);
        location.hash = patientHref;
        showToast(`${ver.name} saved to ${patient.name}'s record`);
      } else {
        // Open the saved form, which then emails or prints it
        queueDelivery(id, kind);
        location.hash = `#/form-record/${encodeURIComponent(id)}`;
        showToast(`${ver.name} saved`);
      }
    } catch (err) {
      console.error("Save form failed:", err);
      msgEl.textContent = err.code === "permission-denied"
        ? "Couldn't save. Check the Firestore rules for form_submissions have been published."
        : err.code ? "Couldn't save. Check your connection and try again." : err.message;
      saveBtns.forEach((b) => { b.disabled = false; });
      if (lbl) lbl.textContent = label;
    } finally {
      saving = false;
    }
  }

  // Editing: the new answers replace the saved ones. The reason and what changed are kept on the record.
  // Products used that followed an answer this edit changes (a picture's marks total, a Calculation or a Number)
  function stockChanges(answers) {
    const before = sub.answers || {};
    const num = (v) => (v && typeof v === "object" ? Number(v.total) : v === "" || v === null || v === undefined ? NaN : Number(v));
    const n2 = (x) => String(+x.toFixed(2));
    const out = [];
    fields.filter((f) => f.type === "consumables" && shown.has(f.id)).forEach((cf) => (cf.items || []).forEach((it) => {
      if (!it.from) return;
      const a = num(before[it.from]), b = num(answers[it.from]);
      if (!Number.isFinite(a) && !Number.isFinite(b)) return;
      const was = Number.isFinite(a) ? a : 0, now = Number.isFinite(b) ? b : 0;
      if (Math.abs(was - now) < 1e-6) return;
      const src = fields.find((x) => x.id === it.from);
      out.push(`${it.name}: ${src ? src.label || src.fileName || "the form" : "the form"} went from ${n2(was)} to ${n2(now)} ${it.unit || ""}`.trim());
    }));
    return out;
  }

  async function saveEdit(answers, recordDate) {
    const stock = stockChanges(answers);
    const lost = fields.filter((f) => oldInkOf(f.id) && annots[f.id] && annots[f.id].isChanged && annots[f.id].isChanged())
      .map((f) => String(f.label || f.fileName || "A picture").trim());
    const reason = await editReasonDialog(stock, lost);
    if (!reason) return;
    saving = true;
    saveBtns.forEach((b) => { b.disabled = true; });
    msgEl.textContent = "Saving…";
    try {
      const ref = doc(db, "form_submissions", editId);
      const snap = await getDoc(ref);
      if (!snap.exists()) throw new Error("This record no longer exists.");
      const cur = snap.data();
      if (cur.deleted === true) throw new Error("This record has been deleted.");
      const before = cur.answers || {};
      const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
      const changed = [...new Set([...Object.keys(before), ...Object.keys(answers)])].filter((k) => k !== "__tags" && !same(before[k], answers[k]));
      if (!changed.length && recordDate === (cur.recordDate || "")) { msgEl.textContent = "Nothing has changed."; return; }
      if (JSON.stringify(answers).length > 900000) throw new Error("This record is too large to save. Remove some freehand drawing and try again.");
      const labelOf = (k) => { const f = fields.find((x) => x.id === k.replace(/__(x|d|p)$/, "")); return f ? (f.label || FIELD_TYPES[f.type].name) : k; };
      const clipV = (v) => {
        if (v && typeof v === "object" && !Array.isArray(v) && ("drawing" in v || "marks" in v)) {   // a picture: its summary, not the image data
          return markSummary(v) || (v.drawing ? "Markings" : "No markings");
        }
        const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
        return s.length > 1000 ? `${s.slice(0, 1000)}…` : s;
      };
      const labels = [...new Set(changed.map(labelOf))];
      if (recordDate !== cur.recordDate) labels.unshift(`Record date ${cur.recordDate} → ${recordDate}`);
      const by = (staff && staff.name) || "";
      const byUid = (auth.currentUser && auth.currentUser.uid) || "";
      await updateDoc(ref, {
        answers, recordDate,
        original: cur.original || { recordDate: cur.recordDate },
        edits: arrayUnion({
          kind: "answers", reason, at: new Date().toISOString(), by, byUid, from: cur.recordDate, to: recordDate,
          changes: labels.slice(0, 40),
          diff: Object.fromEntries(changed.slice(0, 40).map((k) => [k, { from: clipV(before[k]), to: clipV(answers[k]) }])),
          ...(stock.length ? { stock: stock.slice(0, 20) } : {}),
        }),
        editCount: increment(1), editedAt: serverTimestamp(), editedBy: by, editedByUid: byUid,
      });
      dirty = false;
      announceSaved({ type: "form-saved", patientId: patient.id, templateId: tid, category: tpl.category, submissionId: editId });
      if (SAVED_OVERLAY.includes(tpl.category)) {
        markJustSaved(editId, true);
        location.replace(exitHref);
      } else {
        showToast("Changes saved. The edit is kept on the record.");
        location.hash = exitHref;
      }
    } catch (err) {
      console.error("Edit form failed:", err);
      msgEl.textContent = err.code === "permission-denied"
        ? "Couldn't save. You can only change records you saved yourself, and only if an Admin has turned that on for you."
        : err.code ? "Couldn't save. Check your connection and try again." : err.message;
    } finally {
      saving = false;
      if (root.isConnected) saveBtns.forEach((b) => { b.disabled = false; });
    }
  }
  /* ---------- Save as draft: finish it later, on any device ---------- */
  // No questions are checked. Nothing goes on the patient's record or comes off stock until Save.
  async function saveAsDraft() {
    if (saving) return;
    const btn = saveBtns.find((b) => b.dataset.save === "draft");
    const lbl = btn && btn.querySelector("span");
    saving = true;
    saveBtns.forEach((b) => { b.disabled = true; });
    if (lbl) lbl.textContent = "Saving draft…";
    msgEl.textContent = "";
    try {
      // Photos still uploading (and their markings) finish first, so the draft can show them again
      const pend = fields.map((f) => { const w = wrap(f.id); return w && w.photoPending ? w.photoPending() : null; }).filter(Boolean);
      if (pend.length) await Promise.all(pend);
      refresh();
      const answers = draftAnswers();
      fields.forEach((f) => {
        const w = wrap(f.id);
        if (!w || w.hidden) return;
        if (f.type === "image" && f.source !== "staff") {   // marks, lines, arrows and the questions under it
          const a = annots[f.id];
          const out = {};
          if (a && !a.isEmpty()) {
            if (a.markData) Object.assign(out, a.markData());
            const ink = a.strokeData ? a.strokeData() : null;
            if (Array.isArray(ink)) out.strokes = ink;
          }
          const qs = readImageQs(f, w);
          if (qs.length) out.questions = qs;
          if (Object.keys(out).length) answers[f.id] = out;
        }
        if (f.type === "image" && f.source === "staff" && w.photoRead) {   // photos are already uploaded
          const ph = w.photoRead();
          if (ph.photos.length) answers[f.id] = ph;
        }
        if (f.type === "consumables" && w.csRead) {
          const cs = w.csRead();
          if (cs && Array.isArray(cs.lines) && cs.lines.length) answers[f.id] = cs;
        }
      });
      if (JSON.stringify(answers).length > 900000) {
        throw new Error("This draft is too large to save. Remove some freehand drawing and try again.");
      }
      const rd = fields.find((f) => f.type === "record_date" && shown.has(f.id));
      const rdv = rd ? answers[rd.id] : "";
      const data = {
        patientId: (draft && draft.patientId) || patient.id, patientPttId: patient.pttId || "", patientName: patient.name || "",
        templateId: tid, templateName: ver.name, category: tpl.category,
        group: formGroup({ name: ver.name, settings: { ...(ver.settings || {}),
          ...(tpl.settings && typeof tpl.settings.group === "string" ? { group: tpl.settings.group } : {}) } }),
        rxKind: tpl.category === "prescription" ? rxKindOf({ name: ver.name, settings: ver.settings }) : "",
        version: ver.version,
        recordDate: /^\d{4}-\d{2}-\d{2}$/.test(rdv || "") ? rdv : "",
        answers,
        progress: lastProgress,
      };
      let id;
      try {
        id = await saveDraft(draftId, data, staff);
      } catch (err) {
        if (draftId && err && err.code === "not-found") id = await saveDraft("", data, staff);   // discarded meanwhile: a new draft
        else throw err;
      }
      if (!draftId) {   // the address now opens this draft, so a refresh carries on from it
        history.replaceState(history.state, "", `#/fill/${encodeURIComponent(pid)}/${encodeURIComponent(tid)}/draft/${encodeURIComponent(id)}`);
        if (hasDraftEl) hasDraftEl.hidden = true;
      }
      draftId = id;
      dirty = false;
      draftPending = false;
      clearDraft(pid, tid);   // the copy on this device isn't needed now
      announceDraft(patient.id, id);
      showDraftSaved({ name: ver.name, patient, patientHref });
    } catch (err) {
      console.error("Save as draft failed:", err);
      msgEl.textContent = err.code === "permission-denied"
        ? "Couldn't save the draft. Check the Firestore rule for form_drafts has been published."
        : err.code ? "Couldn't save the draft. Check your connection and try again." : err.message;
    } finally {
      saving = false;
      if (root.isConnected) {
        saveBtns.forEach((b) => { b.disabled = false; });
        if (lbl) lbl.textContent = "Save as draft";
      }
    }
  }
  saveBtns.forEach((b) => b.addEventListener("click", () => save(b.dataset.save)));

    // Inside an overlay: Cancel asks first if anything has been filled in
  if (embedded) {
    root.addEventListener("click", async (e) => {
      if (!e.target.closest('[data-act="emb-cancel"]')) return;
      if (dirty && !(await confirmDialog({
        title: "Close without saving?",
        message: "Typed answers are kept on this device for 12 hours, so you can carry on later. Signatures, photos and drawings will be lost.",
        confirmLabel: "Close without saving", tone: "warning",
      }))) return;
      dirty = false;
      stopConsentWatch();
      embedded.onCancel();
    });
  }
  
  /* ---------- Don't lose answers by accident ---------- */
  const onBeforeUnload = (e) => { if (dirty && root.isConnected) { e.preventDefault(); e.returnValue = ""; } };
  const guard = async (e) => {
    if (!root.isConnected) {
      document.removeEventListener("click", guard, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
      return;
    }
    const a = e.target.closest('a[href^="#/"]');
    if (!a || !dirty || a.closest(".fe-consent")) return;
    e.preventDefault();
    e.stopPropagation();
    const ok = await confirmDialog({
      title: "Leave without saving?",
      message: "Typed answers are kept on this device for 12 hours, so you can carry on later. Signatures, photos and drawings will be lost.",
      confirmLabel: "Leave without saving",
      tone: "warning",
    });
    if (ok) { dirty = false; location.hash = a.getAttribute("href"); }
  };
  document.addEventListener("click", guard, true);
  window.addEventListener("beforeunload", onBeforeUnload);
}

/* ===================== View a saved form ===================== */

export async function mountFormRecord(container, submissionId, { staff } = {}) {
  const root = document.createElement("section");
  root.className = "page wide";
  root.innerHTML = '<a class="back-link" href="#/patients">← Back</a><div class="skeleton" style="height:420px;border-radius:14px"></div>';
  container.replaceChildren(root);

  const fail = (title, msg, href = "#/patients") => {
    if (root.isConnected) root.innerHTML = `<a class="back-link" href="${href}">← Back</a><div class="state"><strong>${esc(title)}</strong>${esc(msg)}</div>`;
  };

  let sub, ver, letterhead;
  try {
    sub = await withSavedBy(await getSubmission(submissionId), submissionId);
    if (!sub) { fail("Form not found", "It may have been opened from an old link."); return; }
    [ver, letterhead] = await Promise.all([
      getFormVersion(sub.templateId, sub.version),
      getLetterhead().catch(() => DEFAULT_LETTERHEAD),
    ]);
  } catch (err) {
    console.error("Form record load failed:", err);
    fail("Couldn't open this form", "Check your connection and try again.");
    return;
  }
  if (!root.isConnected) return;
  const patientHref = `#/patient/${encodeURIComponent(sub.patientId)}`;
  if (!ver) { fail("Couldn't show this form", "The version it was filled in on is missing.", patientHref); return; }

  const fields = ver.fields.map(normaliseField).filter(Boolean);
    root.innerHTML = `
    <div class="ff-wrap ff-view">
      <div class="ff-bar" role="region" aria-label="Form actions">
        <div class="ff-bar-inner">
          <a class="ff-back" href="${patientHref}" aria-label="Back to patient" title="Back to patient">${BAR_ICONS.back}</a>
          <div class="ff-bar-title">
            <strong>${esc(sub.templateName)}</strong>
            <span>${esc(sub.patientName)} · ${esc(niceDate(sub.recordDate))}${sub.createdBy ? ` · by ${esc(sub.createdBy)}` : ""} · Version ${sub.version}</span>
          </div>
          <span class="ff-saved-pill">${BAR_ICONS.check}Saved</span>
          <div class="ff-bar-actions">
            <button type="button" class="ff-btn" data-act="email">${BAR_ICONS.mail}<span>Email</span></button>
            <button type="button" class="ff-btn" data-act="printer">${BAR_ICONS.send}<span>Send to printer</span></button>
            <span data-printer-status></span>
            <button type="button" class="ff-btn" data-act="print">${BAR_ICONS.print}<span>Print here</span></button>
            <button type="button" class="ff-btn" data-act="download">${BAR_ICONS.download}<span>Download PDF</span></button>
            ${canMoveRecords() ? `<button type="button" class="ff-btn" data-act="move" title="Saved to the wrong patient? Move it">${BAR_ICONS.send}<span>Move</span></button>` : ""}
            ${canEditRecord(sub) && !sub.deleted ? `<a class="ff-btn" href="#/fill/${encodeURIComponent(sub.patientId)}/${encodeURIComponent(sub.templateId)}/edit/${encodeURIComponent(sub.id)}" title="Change the answers. The reason is kept on the record.">${BAR_ICONS.edit}<span>Edit</span></a>` : ""}
            ${isAdmin() ? `<button type="button" class="ff-btn" data-act="${sub.deleted ? "restore" : "delete"}">${BAR_ICONS.trash}<span>${sub.deleted ? "Restore" : "Delete"}</span></button>` : ""}
          </div>
        </div>
      </div>
      <div data-role="log">${deliveriesHtml(sub.deliveries)}</div>
      <div data-role="moves">${movesHtml(sub.moves)}</div>
      <div data-role="edits">${editsHtml(sub.edits)}</div>
      ${sub.deleted ? `<div class="ff-online ff-deleted"><strong>This record was deleted</strong><span>${esc(sub.deletedBy || "")}${
        sub.deletedAt ? ` · ${esc(sub.deletedAt.toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }))}` : ""}${
        sub.deleteReason ? `: ${esc(sub.deleteReason)}` : ""}. It's hidden from the patient's page and the reports.</span></div>` : ""}
      ${sub.online ? `<div class="ff-online"><strong>Filled in online by the patient</strong>${
        Array.isArray(sub.online.changed) && sub.online.changed.length
          ? `<span>They changed their details on the form. Their record hasn't been changed: ${sub.online.changed.map((c) =>
              `${esc(c.what)} ${esc(c.from || "(none)")} → <strong>${esc(c.to)}</strong>`).join(" · ")}</span>`
          : ""}</div>` : ""}
      ${(() => {
        const r = readReturn();
        return r && r.patientId === sub.patientId && r.consentId === sub.templateId
          ? `<div class="ff-return-bar"><span>${esc(r.kind || "Consent")} saved. Carry on with <strong>${esc(r.templateName)}</strong>.</span>
              <a class="ff-btn is-primary" href="${esc(r.returnHash)}">Continue with ${esc(r.templateName)} →</a></div>`
          : "";
      })()}
      <div class="fe-sheet ff-sheet ff-print" data-role="sheet">${sheetHtml({ name: ver.name, fields, settings: ver.settings, letterhead })}</div>
    </div>`;

  const sheet = root.querySelector('[data-role="sheet"]');
  hydrateBankImages(sheet);
  watchBar(root);
  const shownIds = visibleIds(fields, sub.answers);
  fields.forEach((f) => {
    const w = sheet.querySelector(`[data-fid="${CSS.escape(f.id)}"]`);
    if (!w) return;
    if (!shownIds.has(f.id)) { w.hidden = true; return; } // wasn't shown when it was filled in
    if (f.liveHide && !f.liveHideShow) { w.hidden = true; return; } // hidden from staff and not part of the saved copy
    if (f.pdfHide && !f.liveHide) w.classList.add("is-pdf-hide");
    if (f.type === "signature") {
      const host = w.querySelector(".fe-sig");
      const src = sub.signatures[f.id];
      const v = sub.answers[f.id];
      const meta = v && typeof v === "object" && (v.name || v.date)
        ? `<p class="fe-help fe-help-after">Signed${v.name ? ` by ${esc(v.name)}` : ""}${v.date ? ` on ${esc(niceDate(v.date))}` : ""}</p>`
        : "";
      if (host) host.outerHTML = (src && PNG_RE.test(src)
        ? `<img class="sig-img" src="${esc(src)}" alt="Signature" />`
        : '<div class="fe-sig"><span>Not signed</span></div>') + meta;
      return;
    }
    if (f.type === "consent_status" || f.type === "prescription_status") {
      const el = w.querySelector(".fe-consent");
      if (el) el.outerHTML = consentHtml(f, sub.answers[f.id]);
      return;
    }
    if (f.type === "photo") {
      const el = w.querySelector(".fe-photo");
      if (el) el.outerHTML = '<p class="fe-help">No photos.</p>';
      return;
    }
    if (f.type === "image" && f.source !== "staff") {
      const v = sub.answers[f.id];
      const saved = v && typeof v === "object" ? v : {};
      writeImageQs(f, w, saved.questions);
      const sum = markSummary(saved);
      const fig = w.querySelector("figure");
      const head = w.querySelector("[data-chart-total]");   // Compact layout: the total sits in the bar
      if (head) {
        head.innerHTML = Number.isFinite(Number(saved.total))
          ? `${esc(saved.totalLabel || "Total")}:<b>${esc(String(+Number(saved.total).toFixed(2)))}</b>${esc(saved.unit || "")}` : "";
      }
      if (sum && fig) fig.insertAdjacentHTML("beforeend", `<p class="an-sum">${esc(sum)}</p>`);
      if (f.annotate && f.fileId) {
        const box = w.querySelector("[data-annot-img]");
        const drawing = PNG_RE.test(saved.drawing || "") ? saved.drawing : "";
        if (box) {
          bankImageTry(f.fileId)
            .then((src) => {
              if (box.isConnected) box.innerHTML = `<span class="an-view"><img src="${esc(src)}" alt="" />${
                drawing ? `<img class="an-over" src="${esc(drawing)}" alt="Markings" />` : ""}</span>`;
            })
            .catch((err) => { if (box.isConnected) box.innerHTML = bankFailHtml(err); });
        }
      }
      return;
    }
    if (f.type === "image" && f.source === "staff") {
      mountPhotoField(w, f, { saved: sub.answers[f.id] || null });
      return;
    }
    if (f.type === "aftercare") {
      mountAftercareField(w, f, { saved: sub.answers[f.id] || null });
      return;
    }
    if (f.type === "rich_text") {
      mountRichTextField(w, f, { saved: sub.answers[f.id] || null });
      return;
    }
    if (f.type === "specialist") {
      mountSpecialistField(w, f, { saved: sub.answers[f.id] || null });
      return;
    }
    if (f.type === "consumables") {
      const host = w.querySelector("[data-cs-host]");
      if (host) host.outerHTML = consumablesViewHtml(sub.answers[f.id]);
      return;
    }
    tableInvWrite(f, w, sub.answers);
    writeField(f, w, sub.answers[f.id]);
    writeExtras(f, w, sub.answers[`${f.id}__x`]);
    $all(w, "[data-subcmt]").forEach((c) => { if (!c.value) c.hidden = true; }); // no comment typed: nothing to show
  });
  // Merge tags, as they were when the form was saved (older forms: worked out from the record)
  const savedTags = {
    ...tagValues({ patient: { name: sub.patientName }, staff: { name: sub.createdBy }, recordDate: sub.recordDate, today: sub.recordDate }),
    ...((sub.answers && sub.answers.__tags) || {}),
  };
  applyTagNodes(collectTagNodes(sheet), savedTags);
  syncButtons(sheet, fields, savedTags);
  $all(sheet, "[data-tadd], [data-trm], [data-tpayadd], [data-tpayrm]").forEach((b) => b.remove()); // a saved form can't change
  $all(sheet, "[data-tpay] .fe-tpay-row").forEach((r) => { // an unused payment line
    const m = r.querySelector("[data-pm]"), a = r.querySelector("[data-pa]");
    if (!(m && m.value) && !(a && a.value)) r.remove();
  });
  // Products used: the stock record, with Correct for Manage inventory. One form has one stock record, shown under its first products field.
  const csWrap = fields.filter((f) => f.type === "consumables" && shownIds.has(f.id)).map((f) => sheet.querySelector(`[data-fid="${CSS.escape(f.id)}"]`)).find(Boolean);
  if (csWrap) renderUsage(csWrap, sub, staff);
  $all(sheet, "input, textarea, select").forEach((el) => { el.disabled = true; });

  /* ---------- Email / send to printer / print here ---------- */
  const logEl = root.querySelector('[data-role="log"]');
  const printerBtn = root.querySelector('[data-act="printer"]');
  const addEntry = (entry) => {
    if (!entry || !root.isConnected) return;
    sub.deliveries.push(entry);
    logEl.innerHTML = deliveriesHtml(sub.deliveries);
  };

  const emailFlow = async () => addEntry(await openEmailComposer({ sub, ver, letterhead, staff }));

  const downloadBtn = root.querySelector('[data-act="download"]');
  const downloadFlow = async () => {
    if (!downloadBtn || downloadBtn.disabled) return;
    downloadBtn.disabled = true;
    downloadBtn.querySelector("span").textContent = "Preparing…";
    try {
      const name = await downloadFormPdf({ sub, ver, letterhead });
      if (name) showToast("PDF downloaded");
    } catch (err) {
      console.error("Download PDF failed:", err);
      showToast("Couldn't make the PDF. Try again.");
    } finally {
      if (downloadBtn.isConnected) {
        downloadBtn.disabled = false;
        downloadBtn.querySelector("span").textContent = "Download PDF";
      }
    }
  };

  const printerFlow = async () => {
    if (printerBtn.disabled) return;
    printerBtn.disabled = true;
    printerBtn.querySelector("span").textContent = "Sending…";
    try {
      const entry = await sendToPrinter({ sub, ver, letterhead });
      addEntry(entry);
      showToast(entry && entry.note ? entry.note : "Sent to the printer");
    } catch (err) {
      console.error("Send to printer failed:", err);
      showToast(deliveryError(err));
    } finally {
      if (printerBtn.isConnected) { printerBtn.disabled = false; printerBtn.querySelector("span").textContent = "Send to printer"; }
      refreshPrinterStatus(true);   // the pill shows straight away if the printer is offline
    }
  };

  // Print here: the same PDF as Download and Send to printer (so "Fit on one A4 page" applies here too)
  const printBtn = root.querySelector('[data-act="print"]');
  const printFlow = async () => {
    if (!printBtn || printBtn.disabled) return;
    printBtn.disabled = true;
    printBtn.querySelector("span").textContent = "Preparing…";
    try {
      await printFormHere({ sub, ver, letterhead });
    } catch (err) {
      console.error("Print here failed:", err);
      showToast("Couldn't make the PDF to print. Try again, or use Download PDF.");
    } finally {
      if (printBtn.isConnected) {
        printBtn.disabled = false;
        printBtn.querySelector("span").textContent = "Print here";
      }
    }
  };

  root.addEventListener("click", (e) => {
    if (e.target.closest('[data-act="email"]')) emailFlow();
    else if (e.target.closest('[data-act="printer"]')) printerFlow();
    else if (e.target.closest('[data-act="print"]')) printFlow();
    else if (e.target.closest('[data-act="download"]')) downloadFlow();
    else if (e.target.closest('[data-act="delete"], [data-act="restore"]')) {
      openDeleteRecordDialog({ sub, restore: !!sub.deleted, staff }).then((done) => {
        if (done && container.isConnected) mountFormRecord(container, submissionId, { staff });
      });
    }
    else if (e.target.closest('[data-act="move"]')) {
      openMoveRecordDialog({ sub }).then((res) => {
        if (res && container.isConnected) mountFormRecord(container, submissionId, { staff }); // show it on the new patient
      });
    }
  });

  // Arrived here from "Save & email" or "Save & print"
  const next = takeDelivery(submissionId);
  if (next === "email") emailFlow();
  else if (next === "print") printerFlow();
  else if (next === "download") downloadFlow();

  // Just saved in this tab: the Saved overlay
  const just = takeJustSaved(submissionId);
  if (just && !next && root.isConnected) {
    showSavedOverlay({
      sub, edited: just.edited, patientHref,
      editHref: canEditRecord(sub) && !sub.deleted
        ? `#/fill/${encodeURIComponent(sub.patientId)}/${encodeURIComponent(sub.templateId)}/edit/${encodeURIComponent(sub.id)}` : "",
    });
  }
}

// "Saved" with Close tab / Edit. Close tab only works in a tab the portal opened; otherwise it offers the profile.
function showSavedOverlay({ sub, edited, patientHref, editHref }) {
  const first = String(sub.patientName || "").split(" ")[0] || "the patient";
  const dlg = document.createElement("dialog");
  dlg.className = "ff-saved-dlg";
  dlg.setAttribute("aria-labelledby", "ff-saved-title");
  dlg.innerHTML = `
    <div class="ff-saved-box">
      <span class="ff-saved-tick">${BAR_ICONS.check}</span>
      <p class="ff-saved-kicker">${edited ? "Changes saved" : "Saved"}</p>
      <h2 id="ff-saved-title">${esc(sub.templateName)}</h2>
      <p class="ff-saved-who"><strong>${esc(sub.patientName)}</strong> · ${esc(niceDate(sub.recordDate))}${
        sub.createdBy ? ` · by ${esc(sub.createdBy)}` : ""}</p>
      <p class="ff-saved-note">It's on ${esc(first)}'s profile. If the profile is open in another tab, it has updated by itself.</p>
      <div class="ff-saved-next" data-role="saved-next" hidden></div>
      <div class="ff-saved-acts">
        ${editHref
          ? `<a class="ff-btn" href="${editHref}">${BAR_ICONS.edit}<span>Edit</span></a>`
          : '<button type="button" class="ff-btn" data-act="saved-view">View record</button>'}
        <button type="button" class="ff-btn is-primary" data-act="saved-close">Close tab</button>
      </div>
      <p class="ff-saved-msg" role="status" hidden></p>
    </div>`;
  const onHash = () => { if (dlg.open) dlg.close(); };
  dlg.addEventListener("close", () => { window.removeEventListener("hashchange", onHash); dlg.remove(); });
  window.addEventListener("hashchange", onHash);

  dlg.addEventListener("click", (e) => {
    if (e.target.closest("a")) { dlg.close(); return; }                 // Edit, or the profile link
    if (e.target.closest('[data-act="saved-view"]')) { dlg.close(); return; }
    const btn = e.target.closest('[data-act="saved-close"]');
    if (!btn) return;
    window.close();
    setTimeout(() => {
      if (window.closed || !dlg.isConnected) return;
      // Not a tab the portal opened, so the browser won't let it close itself
      const msg = dlg.querySelector(".ff-saved-msg");
      msg.textContent = "This browser won't let the portal close this tab. Close it yourself, or go to the profile.";
      msg.hidden = false;
      btn.outerHTML = `<a class="ff-btn is-primary" href="${patientHref}">Go to ${esc(first)}'s profile</a>`;
    }, 400);
  });

  document.body.appendChild(dlg);
  dlg.showModal();
  dlg.querySelector('[data-act="saved-close"]').focus();

  // A consent just saved: offer the treatment record in the same treatment group (the same forms as "Create Tx")
  if (sub.category === "consent" && !edited) {
    const group = sub.group || formGroup({ name: sub.templateName });
    if (group && group !== "other") {
      listPublishedForms()
        .then((forms) => {
          if (!dlg.isConnected || !dlg.open) return;
          const tx = forms.filter((t) => t.category === "treatment" && formGroup(t) === group).slice(0, 4);
          if (!tx.length) return;
          const host = dlg.querySelector('[data-role="saved-next"]');
          host.innerHTML = (tx.length > 1 ? '<p class="ff-saved-next-h">Next: start a treatment record</p>' : "")
            + tx.map((t) => `<a class="ff-btn is-primary" href="#/fill/${encodeURIComponent(sub.patientId)}/${encodeURIComponent(t.id)}">${
              BAR_ICONS.edit}<span>Start ${esc(t.name)}</span></a>`).join("");
          host.hidden = false;
          // The treatment record is the main next step now, so Close tab steps back
          const close = dlg.querySelector('[data-act="saved-close"]');
          if (close) close.classList.remove("is-primary");
          const go = host.querySelector("a");
          if (go) go.focus();
        })
        .catch((err) => console.warn("Treatment record not offered:", err));
    }
  }
}

// "Draft saved": Keep working, or Close tab (the profile, if the browser won't close it)
function showDraftSaved({ name, patient, patientHref }) {
  const first = patient.firstName || String(patient.name || "").split(" ")[0] || "the patient";
  const dlg = document.createElement("dialog");
  dlg.className = "ff-saved-dlg is-draft";
  dlg.innerHTML = `
    <div class="ff-saved-box">
      <span class="ff-saved-tick">${BAR_ICONS.draft}</span>
      <p class="ff-saved-kicker">Draft saved</p>
      <h2>${esc(name)}</h2>
      <p class="ff-saved-who"><strong>${esc(patient.name)}</strong></p>
      <p class="ff-saved-note">It's on ${esc(first)}'s page with a <strong>Draft</strong> tag. Anyone can press
        <strong>Continue record</strong> there to finish it, on any device. Nothing has been added to the record or taken off stock yet.</p>
      <div class="ff-saved-acts">
        <button type="button" class="ff-btn" data-act="draft-keep">Keep working</button>
        <button type="button" class="ff-btn is-primary" data-act="draft-close">Close tab</button>
      </div>
      <p class="ff-saved-msg" role="status" hidden></p>
    </div>`;
  const onHash = () => { if (dlg.open) dlg.close(); };
  dlg.addEventListener("close", () => { window.removeEventListener("hashchange", onHash); dlg.remove(); });
  window.addEventListener("hashchange", onHash);
  dlg.addEventListener("click", (e) => {
    if (e.target.closest("a") || e.target.closest('[data-act="draft-keep"]')) { dlg.close(); return; }
    const btn = e.target.closest('[data-act="draft-close"]');
    if (!btn) return;
    window.close();
    setTimeout(() => {
      if (window.closed || !dlg.isConnected) return;
      const msg = dlg.querySelector(".ff-saved-msg");
      msg.textContent = "This browser won't let the portal close this tab. Close it yourself, or go to the profile.";
      msg.hidden = false;
      btn.outerHTML = `<a class="ff-btn is-primary" href="${patientHref}">Go to ${esc(first)}'s profile</a>`;
    }, 400);
  });
  document.body.appendChild(dlg);
  dlg.showModal();
  dlg.querySelector('[data-act="draft-close"]').focus();
}
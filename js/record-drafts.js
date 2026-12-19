// Draft records: a form saved part-way with "Save as draft", to finish later on any device.
// Kept apart from finished records (form_submissions): a draft is never a clinical record, never takes stock,
// and never shows in reports, the Tx Record badges or the "No Tx Record" check. Saving the form removes its draft.
import { db, auth } from "./firebase-config.js";
import { collection, query, where, getDocs, getDoc, doc, addDoc, updateDoc, deleteDoc, serverTimestamp, limit }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { patientIds } from "./patients.js";
import { cachedRead } from "./page-cache.js";

const COL = "form_drafts";
export const DRAFT_REMIND_DAYS = 2;   // after this, the person who started it is reminded on My dashboard

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const enc = encodeURIComponent;
const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  go: ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  trash: ic('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
};
const toDate = (v) => {
  if (!v) return null;
  const d = typeof v.toDate === "function" ? v.toDate() : new Date(v);
  return isNaN(d) ? null : d;
};
const time = (d) => (d ? d.getTime() : 0);

function shape(s) {
  const x = s.data() || {};
  const p = x.progress && typeof x.progress === "object" ? x.progress : null;
  return {
    id: s.id,
    patientId: String(x.patientId || ""),
    patientName: String(x.patientName || ""),
    templateId: String(x.templateId || ""),
    templateName: String(x.templateName || "Form"),
    category: String(x.category || ""),
    group: String(x.group || ""),
    rxKind: String(x.rxKind || ""),
    version: Number(x.version) || 0,
    recordDate: String(x.recordDate || ""),
    answers: x.answers && typeof x.answers === "object" ? x.answers : {},
    progress: p ? { need: Number(p.need) || 0, done: Number(p.done) || 0 } : null,
    createdBy: String(x.createdBy || ""),
    createdByUid: String(x.createdByUid || ""),
    createdAt: toDate(x.createdAt),
    updatedBy: String(x.updatedBy || ""),
    updatedByUid: String(x.updatedByUid || ""),
    updatedAt: toDate(x.updatedAt) || toDate(x.createdAt),
  };
}

// Every id this patient's drafts can be saved under (merged records included)
export const draftPatientIds = (patient) =>
  [...new Set([patient.id, patient.pttId, ...patientIds(patient)].filter(Boolean).map(String))].slice(0, 30);

// Straight from Firestore (the form page uses this, so a draft saved a moment ago is found)
export async function listDraftsFresh(patient) {
  const snap = await getDocs(query(collection(db, COL), where("patientId", "in", draftPatientIds(patient))));
  return snap.docs.map(shape).sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
}
// The patient's page: one read shared by Treatment / Consent Records, Prescriptions and Other forms
export function fetchDrafts(patient) {
  return cachedRead(`drafts|${patient.id}|${patientIds(patient).join(",")}`, () => listDraftsFresh(patient));
}

export async function getDraft(id) {
  const s = await getDoc(doc(db, COL, id));
  return s.exists() ? shape(s) : null;
}

// id "" makes a new draft. → the draft's id
export async function saveDraft(id, data, staff) {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid) throw new Error("Your session has ended. Log in again, then save the draft.");
  const by = String((staff && staff.name) || "").slice(0, 120);
  const body = { ...data, updatedAt: serverTimestamp(), updatedBy: by, updatedByUid: uid };
  if (id) { await updateDoc(doc(db, COL, id), body); return id; }
  const ref = await addDoc(collection(db, COL), { ...body, createdAt: serverTimestamp(), createdBy: by, createdByUid: uid });
  return ref.id;
}

export const deleteDraft = (id) => deleteDoc(doc(db, COL, id));

// Drafts this person started that nobody has saved for a while (My dashboard → Needs you now)
export async function myOldDrafts(days = DRAFT_REMIND_DAYS) {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid) return [];
  const snap = await getDocs(query(collection(db, COL), where("createdByUid", "==", uid)));
  const cut = Date.now() - days * 864e5;
  return snap.docs.map(shape).filter((d) => d.updatedAt && d.updatedAt.getTime() <= cut)
    .sort((a, b) => time(a.updatedAt) - time(b.updatedAt));
}
// Every draft in the clinic (My dashboard → Treatment records), longest waiting first
export async function listDrafts({ max = 300 } = {}) {
  const snap = await getDocs(query(collection(db, COL), limit(max)));
  return snap.docs.map(shape).sort((a, b) => time(a.updatedAt) - time(b.updatedAt));
}
// Tells other tabs (the patient's page) that a draft was saved or discarded
export function announceDraft(patientId, draftId) {
  const msg = { type: "draft-saved", patientId, draftId };
  try { const bc = new BroadcastChannel("dm-forms"); bc.postMessage(msg); bc.close(); } catch { /* not supported */ }
  try { localStorage.setItem("dm.formSaved", JSON.stringify({ ...msg, at: Date.now() })); } catch { /* ignore */ }
}

// "2:15 pm today", "yesterday, 2:15 pm", "17 Dec, 2:15 pm"
export function draftWhen(d) {
  if (!d) return "";
  const t = d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  if (diff === 0) return `${t} today`;
  if (diff === 1) return `yesterday, ${t}`;
  return `${d.toLocaleDateString("en-AU", { day: "numeric", month: "short" })}, ${t}`;
}

const keyText = (k) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
};
export const draftHref = (patientId, d) => `#/fill/${enc(patientId)}/${enc(d.templateId)}/draft/${enc(d.id)}`;

// One draft on the patient's page: amber, dashed, with Continue record and Discard
export function draftItemHtml(d, patientId) {
  const days = d.updatedAt ? Math.floor((Date.now() - d.updatedAt.getTime()) / 864e5) : 0;
  const old = days >= DRAFT_REMIND_DAYS;
  const p = d.progress && d.progress.need
    ? (d.progress.done >= d.progress.need ? "All required answered" : `${d.progress.done} of ${d.progress.need} required`) : "";
  const who = d.updatedBy || d.createdBy;
  const saved = d.updatedAt ? `Saved ${draftWhen(d.updatedAt)}${who ? ` by ${who}` : ""}` : "";
  const meta = [p, saved].filter(Boolean).join(" · ");
  const date = keyText(d.recordDate);
  return `<article class="rc-item is-draft${old ? " is-old" : ""}" data-draft="${esc(d.id)}">
    <div class="rc-item-top"><h4>${esc(d.templateName)}</h4>${date ? `<span class="rc-date">${esc(date)}</span>` : ""}</div>
    <div class="rc-badges"><span class="rc-badge draft">Draft${old ? ` · waiting ${days} days` : ""}</span></div>
    ${meta ? `<p class="rc-staff">${esc(meta)}</p>` : ""}
    <div class="rc-actions">
      <a class="rc-act is-continue" href="${draftHref(patientId, d)}" target="_blank" rel="noopener">${I.go}Continue record</a>
      <button type="button" class="rc-act danger" data-draft-del="${esc(d.id)}" data-name="${esc(d.templateName)}">${I.trash}Discard</button>
    </div>
  </article>`;
}

// "2 drafts" just before a section's count badge (removed when there are none)
export function setDraftPill(anchor, n) {
  if (!anchor || !anchor.parentElement) return;
  let pill = anchor.parentElement.querySelector(":scope > .rc-draft-pill");
  if (!n) { if (pill) pill.remove(); return; }
  if (!pill) {
    pill = document.createElement("span");
    pill.className = "rc-draft-pill";
    anchor.before(pill);
  }
  pill.textContent = `${n} draft${n === 1 ? "" : "s"}`;
  pill.title = `${n} record${n === 1 ? "" : "s"} saved as a draft, waiting to be finished`;
}
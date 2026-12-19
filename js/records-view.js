import { fetchPatientRecords, CATEGORIES, OTHER_CATEGORY, categorize, portalCategory } from "./records.js";
import { fetchDrafts, draftItemHtml, setDraftPill } from "./record-drafts.js";
import { escapeHtml, parseDateKey, toDateKey } from "./utils.js";
import { getSubmission, listSubmissionsForPatient } from "./form-submissions.js";
import { fetchBillingAndRx } from "./billing-rx-view.js";
import { patientIds } from "./patients.js";
import { getFormVersion, listPublishedForms } from "./form-templates.js";
import { openMoveRecordDialog, canMoveRecords } from "./record-move.js";
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, setDoc, updateDoc, arrayUnion, increment, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { showToast } from "./utils.js";
import { isAdmin } from "./perms.js";
import { callApi } from "./appointments.js";
import { deleteUsage, listUsageForSubmission } from "./inventory-api.js";
import { answerTagText } from "./form-live.js";
import { clearPageCache } from "./page-cache.js";
import { apptsOnDays, apptBadgeHtml } from "./record-appts.js";

const svg = (p, cls = "") =>
  `<svg ${cls ? `class="${cls}" ` : ""}viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICONS = {
  chev: svg('<polyline points="6 9 12 15 18 9"/>', "sum-chev"),
  chevRight: svg('<polyline points="9 18 15 12 9 6"/>', "rc-chev"),
  view: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  rename: svg('<polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/>'),
  move: svg('<polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/>'),
  trash: svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
  plus: svg('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
  copy: svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  tag: svg('<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>'),
};

const ALL_CATS = [...CATEGORIES, OTHER_CATEGORY];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmt = (r) => (r.date ? `${MONTHS[r.date.getMonth()]} ${r.date.getDate()}, ${r.date.getFullYear()}` : (r.dateText || "Undated"));

function isOpenSaved(key, fallback) {
  try {
    const s = JSON.parse(localStorage.getItem("pd-open-sections")) || {};
    return key in s ? !!s[key] : fallback;
  } catch { return fallback; }
}
/* ===================== Prescriptions on consent records ===================== */
// Portal consents: the form's Prescription check (set in Form Builder) decides. Its result was saved with the consent;
// if no prescription was on file then, one saved since still counts.
// Old-app consents (PDFs) aren't linked to a form, so injectables consents look for any prescription close to the day.

const RX_AFTER_DAYS = 3;    // a prescription up to this many days after the consent still counts
const RX_LEGACY_DAYS = 3;   // old-app consents: this many days either side
const DAY_MS = 864e5;
const dayNo = (d) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
const isDate = (d) => d instanceof Date && !isNaN(d);

// The meaningful part of a form name, the same way the live form's Prescription check matches them
// ("2026 S4 Xeomin Prescription" and "Xeomin" both become "xeomin")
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

// Old-app consents only: injectables need a prescription
function legacyNeedsRx(c) {
  if (c.category === "wr") return true;
  const cat = ALL_CATS.find((x) => x.key === c.category);
  return /wrinkle|filler|radiesse|injectable/i.test(cat ? cat.title : "");
}

// A published form version's questions (null if it couldn't be read), fetched once each
const verCache = new Map();
function versionFields(templateId, version) {
  const k = `${templateId}|${version}`;
  if (!verCache.has(k)) {
    verCache.set(k, getFormVersion(templateId, version).then((v) => (v ? v.fields : [])).catch(() => null));
  }
  return verCache.get(k);
}

// Every prescription for this patient, the patient's saved forms (for the consents' saved checks), and the published forms
async function fetchPrescriptions(patient) {
  const [scripts, subs, forms] = await Promise.allSettled([
    fetchBillingAndRx(patient),
    listSubmissionsForPatient([patient.id, ...patientIds(patient)]),
    listPublishedForms(),
  ]);
  const list = [];
  if (scripts.status === "fulfilled") {
    // Portal ones come from the saved forms below, so they aren't counted twice
    [...(scripts.value.rx || []), ...(scripts.value.injectables || [])].filter((r) => !r.portalId).forEach((r) => {
      if (!isDate(r.date)) return;
      list.push({ date: r.date, title: r.title || "Prescription", templateId: "",
        href: /^https:\/\//i.test(r.link || "") ? r.link : "" });
    });
  } else {
    console.warn("Consent prescriptions: older records failed:", scripts.reason);
  }
  const allSubs = subs.status === "fulfilled" ? subs.value : [];
  if (subs.status !== "fulfilled") console.warn("Consent prescriptions: portal forms failed:", subs.reason);
  allSubs.forEach((s) => {
    const cat = String(s.category || "").toLowerCase();
    const isRx = cat === "rx" || cat === "prescription" || /prescription/i.test(s.templateName || "");
    const d = isRx ? parseDateKey(s.recordDate) : null;
    if (d) list.push({ date: d, title: s.templateName || "Prescription", templateId: s.templateId,
      href: `#/form-record/${encodeURIComponent(s.id)}` });
  });
  return {
    list,
    subs: allSubs,
    forms: forms.status === "fulfilled" ? forms.value : [],
    ok: scripts.status === "fulfilled" && subs.status === "fulfilled",
  };
}

// The prescription closest to the consent day, from `monthsBefore` months before it up to RX_AFTER_DAYS after
function closestRx(list, date, monthsBefore, daysAfter = RX_AFTER_DAYS) {
  const from = new Date(date);
  from.setMonth(from.getMonth() - monthsBefore);
  const lo = dayNo(from);
  const hi = dayNo(date) + daysAfter;
  const day = dayNo(date);
  let best = null;
  let gap = Infinity;
  list.forEach((p) => {
    const n = dayNo(p.date);
    if (n < lo || n > hi) return;
    const g = Math.abs(n - day);
    if (g < gap) { best = p; gap = g; }
  });
  return best;
}

// Sets c.rxState ("ok" | "none" | "unknown") and c.rx on the consents that need a prescription
async function markPrescriptions(consents, rx) {
  const subById = new Map(rx.subs.map((s) => [s.id, s]));
  const formById = new Map(rx.forms.map((t) => [t.id, t]));

  await Promise.all(consents.map(async (c) => {
    if (c.portalId) {
      const sub = subById.get(c.portalId);
      if (!sub) return;   // couldn't be read: no tag rather than a wrong one
      // The Prescription check on the version it was filled in on, or on the form as it is now (older consents)
      const saved = await versionFields(sub.templateId, sub.version);
      const now = formById.get(sub.templateId);
      const isCheck = (x) => x && x.type === "prescription_status";
      const f = (saved || []).find(isCheck) || ((now && now.fields) || []).find(isCheck);
      if (!f) {
        if (saved === null && !now) c.rxState = "unknown";
        return;   // this consent form doesn't ask for a prescription
      }

      // Found when the consent was saved
      const a = sub.answers && sub.answers[f.id];
      if (a && a.found) {
        c.rxState = "ok";
        c.rx = {
          date: parseDateKey(a.date) || c.date,
          title: a.name || "Prescription",
          href: a.submissionId ? `#/form-record/${encodeURIComponent(a.submissionId)}`
            : /^https:\/\//i.test(a.link || "") ? a.link : "",
        };
        return;
      }

      // Not on file then: one of that prescription form saved since?
      if (!isDate(c.date)) { c.rxState = "unknown"; return; }
      const tpl = formById.get(f.consentFormId);
      const want = tpl ? coreName(tpl.name) : "";
      const mine = rx.list.filter((p) => (f.consentFormId && p.templateId === f.consentFormId) || (want && coreName(p.title) === want));
      c.rx = closestRx(mine, c.date, Number(f.months) || 6);
      c.rxState = c.rx ? "ok" : rx.ok ? "none" : "unknown";
      return;
    }

    // Old-app consents: the prescription closest to the day, up to RX_LEGACY_DAYS either side
    if (!legacyNeedsRx(c)) return;
    if (!isDate(c.date)) { c.rxState = "unknown"; return; }
    const day = dayNo(c.date);
    const gap = (p) => Math.abs(dayNo(p.date) - day);
    c.rx = rx.list.filter((p) => gap(p) <= RX_LEGACY_DAYS).sort((a, b) => gap(a) - gap(b))[0] || null;
    c.rxState = c.rx ? "ok" : rx.ok ? "none" : "unknown";
  }));
}

// Set by the fill-in page after saving, so the new record is opened and highlighted
let highlightId = null;
export function highlightRecord(submissionId) { highlightId = submissionId; }

/* ===================== Layout ===================== */

export function recordsSectionHtml() {
  const open = isOpenSaved("records", true) ? "open" : "";
  return `
    <div class="rc-grid">
      <details class="rc-card" data-key="records" ${open}>
        <summary>
          <span class="rc-title">${ICONS.chev}Treatment Records</span>
          <span class="sk-badge rc-tx-count">–</span>
        </summary>
        <div class="rc-body rc-tx-body"><div class="skeleton sm"></div></div>
      </details>

      <details class="rc-card" data-key="records" ${open}>
        <summary>
          <span class="rc-title">${ICONS.chev}Consent Records</span>
          <span class="sk-badge rc-cs-count">–</span>
        </summary>
        <div class="rc-body rc-cs-body"><div class="skeleton sm"></div></div>
      </details>
    </div>`;
}

/* ===================== Behaviour ===================== */

export function mountRecords(root, patient, staff = null) {
  const grid = root.querySelector(".rc-grid");
  if (!grid) return;
  const [txCard, csCard] = grid.querySelectorAll(".rc-card");
  const txBody = grid.querySelector(".rc-tx-body");
  const csBody = grid.querySelector(".rc-cs-body");

  let loaded = false;
  let loading = null;
  let lists = { treatment: [], consent: [] }; // the loaded records, for the Move button
  // The patient's booking on each treatment record's day: filled in after the cards are drawn
  let apptSeq = 0;
  async function fillAppts(treatments) {
    const seq = ++apptSeq;
    const keys = treatments.filter((t) => isDate(t.date)).map((t) => toDateKey(t.date));
    if (!keys.length) return;
    let days;
    try {
      days = await apptsOnDays(patient, keys);
    } catch (err) {
      console.warn("Appointment badges not loaded:", err);
      return;   // the records still show, just without the badge
    }
    if (seq !== apptSeq || !grid.isConnected) return;   // reloaded meanwhile: the newer run fills them
    txBody.querySelectorAll(".rc-appts[data-day]").forEach((el) => {
      el.innerHTML = apptBadgeHtml(days.get(el.dataset.day));
    });
  }


  function showHighlight() {
    const id = highlightId;
    highlightId = null;
    if (!id) return;
    const item = grid.querySelector(`[data-sub="${CSS.escape(id)}"]`);
    if (!item) return;
    const cat = item.closest("details.rc-cat");
    if (cat) cat.open = true;
    requestAnimationFrame(() => {
      item.scrollIntoView({ block: "center", behavior: "smooth" });
      item.classList.add("is-new");
    });
  }

  function load() {
    if (loaded || loading) return loading;
    loading = (async () => {
      try {
        const [{ treatments, consents }, rx, drafts] = await Promise.all([
          fetchPatientRecords(patient),
          fetchPrescriptions(patient).catch((err) => {
            console.warn("Consent prescriptions failed:", err);
            return { list: [], subs: [], forms: [], ok: false };
          }),
          fetchDrafts(patient).catch((err) => { console.warn("Drafts not loaded:", err); return []; }),
        ]);
        // Drafts sit under the same treatment group the finished record would
        const dr = drafts.map((d) => ({ ...d, cat: portalCategory({ id: d.id, templateName: d.templateName, group: d.group }) }));
        const txDrafts = dr.filter((d) => d.category === "treatment");
        const csDrafts = dr.filter((d) => d.category === "consent");
        await markPrescriptions(consents, rx).catch((err) => console.warn("Consent prescriptions not marked:", err));
        if (!grid.isConnected) return;
        loaded = true;
        lists = { treatment: treatments, consent: consents };
        grid.querySelector(".rc-tx-count").textContent = treatments.length;
        grid.querySelector(".rc-cs-count").textContent = consents.length;
        txCard.classList.toggle("is-empty", !treatments.length && !txDrafts.length);
        csCard.classList.toggle("is-empty", !consents.length && !csDrafts.length);
        txBody.innerHTML = treatmentsHtml(treatments, txDrafts, patient.id);
        csBody.innerHTML = consentsHtml(consents, csDrafts, patient.id);
        setDraftPill(grid.querySelector(".rc-tx-count"), txDrafts.length);
        setDraftPill(grid.querySelector(".rc-cs-count"), csDrafts.length);
        fillAppts(treatments);   // not awaited: the cards show first
        showHighlight();
      } catch (err) {
        if (!grid.isConnected) return;
        console.error("Records load failed:", err);
        const msg = err.code === "permission-denied"
          ? "Records aren't accessible. Check the Firestore rules."
          : "Couldn't load records.";
        txBody.innerHTML = csBody.innerHTML = `<p class="rc-empty">${msg}</p>`;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  // Opening/closing one card does the same to the other
  grid.addEventListener("toggle", (e) => {
    const card = e.target;
    if (!card.classList || !card.classList.contains("rc-card")) return;
    const other = card === txCard ? csCard : txCard;
    if (other.open !== card.open) other.open = card.open;
    if (card.open) load();
  }, true);

  // Move a record to another patient (portal forms and older records), then reload this patient's records
  grid.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-move-sub], [data-move-legacy]");
    if (!b || b.disabled) return;
    e.preventDefault();
    b.disabled = true;
    try {
      let res = null;
      if (b.dataset.moveSub) {
        const sub = await getSubmission(b.dataset.moveSub);
        if (sub) res = await openMoveRecordDialog({ sub });
      } else {
        const kind = b.dataset.moveLegacy;
        const r = (lists[kind] || []).find((x) => !x.portalId && x.id === b.dataset.id);
        if (r) {
          res = await openMoveRecordDialog({ legacy: {
            kind, id: r.id, title: r.title, dateText: r.dateText,
            patientName: r.patientName || patient.name, patientId: patient.id, matchedByName: r.matchedByName,
          } });
        }
      }
      if (res && grid.isConnected) reload();
    } catch (err) {
      console.error("Move failed:", err);
    } finally {
      b.disabled = false;
    }
  });
  // Category: put a portal record under the right treatment (only where it's listed; the form isn't changed)
  grid.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-recat]");
    if (!b || b.disabled) return;
    e.preventDefault();
    const r = [...lists.treatment, ...lists.consent].find((x) => x.portalId === b.dataset.recat);
    if (!r) return;
    const pick = await pickCategory(r);
    if (!pick || !grid.isConnected) return;
    const kindChanged = pick.kind !== r.kind;
    const groupChanged = pick.group !== r.category;
    if (!kindChanged && !groupChanged) return;
    b.disabled = true;
    try {
      await updateDoc(doc(db, "form_submissions", r.portalId), {
        group: pick.group,
        groupFixed: true,
        ...(kindChanged ? { category: pick.kind } : {}),
        recordChanges: arrayUnion({
          fromKind: r.kind, toKind: pick.kind, fromGroup: r.category, toGroup: pick.group,
          at: new Date().toISOString(),
          by: (staff && staff.name) || "", byUid: (auth.currentUser && auth.currentUser.uid) || "",
        }),
      });
      const catTitle = (ALL_CATS.find((c) => c.key === pick.group) || {}).title || pick.group;
      showToast(kindChanged
        ? `Now a ${pick.kind === "consent" ? "consent" : "treatment"} record under ${catTitle}`
        : `Moved to ${catTitle}`);
      reload();
    } catch (err) {
      console.error("Category change failed:", err);
      showToast(err.code === "permission-denied"
        ? "Changing the category is blocked. The form_submissions Firestore rule needs updating."
        : "Couldn't change the category. Try again.");
    } finally {
      b.disabled = false;
    }
  });
  // Category for older records: saved in record_categories, with each change kept. The record itself isn't changed.
  grid.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-recat-legacy]");
    if (!b || b.disabled) return;
    e.preventDefault();
    const kind = b.dataset.recatLegacy;
    const r = (lists[kind] || []).find((x) => !x.portalId && x.id === b.dataset.id);
    if (!r) return;
    const pick = await pickCategory(r, false);
    if (!pick || !grid.isConnected || pick.group === r.category) return;
    b.disabled = true;
    try {
      const ref = doc(db, "record_categories", `${kind}__${r.id}`);
      const snap = await getDoc(ref);
      const prev = snap.exists() && Array.isArray(snap.data().changes) ? snap.data().changes : [];
      const by = (staff && staff.name) || "";
      const byUid = (auth.currentUser && auth.currentUser.uid) || "";
      await setDoc(ref, {
        kind, recordId: r.id, group: pick.group,
        changes: [...prev, { from: r.category, to: pick.group, at: new Date().toISOString(), by, byUid }].slice(-50),
        updatedAt: serverTimestamp(), updatedBy: by, updatedByUid: byUid,
      });
      showToast(`Moved to ${(ALL_CATS.find((c) => c.key === pick.group) || {}).title || pick.group}`);
      reload();
    } catch (err) {
      console.error("Category change failed:", err);
      showToast(err.code === "permission-denied"
        ? "Changing the category is blocked. Check the record_categories Firestore rule has been published, and your Move records access."
        : "Couldn't change the category. Try again.");
    } finally {
      b.disabled = false;
    }
  });
  // Edit date: correct a portal record's date. The first original date and every change are kept.
  grid.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-edit-sub]");
    if (!b || b.disabled) return;
    e.preventDefault();
    const r = [...lists.treatment, ...lists.consent].find((x) => x.portalId === b.dataset.editSub);
    if (!r) return;
    const res = await editDateDialog(r);
    if (!res || !grid.isConnected) return;
    b.disabled = true;
    try {
      const ref = doc(db, "form_submissions", r.portalId);
      const snap = await getDoc(ref);
      if (!snap.exists()) { showToast("This record no longer exists."); return; }
      const cur = snap.data();
      const answers = { ...(cur.answers || {}) };

      // The form's own Record date question: shown on the form, the PDF and print, so it changes too
      const fields = (await versionFields(cur.templateId, cur.version)) || [];
      const dateQ = fields.find((f) => f && f.type === "record_date" && answers[f.id] === cur.recordDate)
        || fields.find((f) => f && f.type === "record_date");
      const answerOld = dateQ && typeof answers[dateQ.id] === "string" ? answers[dateQ.id] : "";

      if (cur.recordDate === res.date && (!dateQ || answerOld === res.date)) {
        showToast("That's already the record's date.");
        return;
      }
      if (dateQ) {
        answers[dateQ.id] = res.date;
        // Tags saved with the form that showed the old date ("28 October 2026")
        if (answers.__tags && typeof answers.__tags === "object") {
          const tags = { ...answers.__tags };
          const olds = new Set([cur.recordDate, answerOld].filter(Boolean).map((d) => answerTagText(dateQ, d)));
          const now = answerTagText(dateQ, res.date);
          Object.keys(tags).forEach((k) => { if (olds.has(tags[k])) tags[k] = now; });
          answers.__tags = tags;
        }
      }

      const by = (staff && staff.name) || "";
      const byUid = (auth.currentUser && auth.currentUser.uid) || "";
      await updateDoc(ref, {
        recordDate: res.date,
        ...(dateQ ? { answers } : {}),
        original: cur.original || { recordDate: cur.recordDate },
        edits: arrayUnion({
          field: "recordDate", from: cur.recordDate, to: res.date, reason: res.reason,
          fieldId: dateQ ? dateQ.id : "", answerFrom: answerOld,
          at: new Date().toISOString(), by, byUid,
        }),
        editCount: increment(1),
        editedAt: serverTimestamp(),
        editedBy: by,
        editedByUid: byUid,
      });
      showToast(`Date changed to ${fmt({ date: parseDateKey(res.date) })}`);
      reload();
    } catch (err) {
      console.error("Date change failed:", err);
      showToast(err.code === "permission-denied"
        ? "Changing the date is blocked. Check the form_submissions Firestore rule and your Move records access."
        : "Couldn't change the date. Try again.");
    } finally {
      b.disabled = false;
    }
  });
  // Delete (Admins): a record is hidden, never removed. Portal forms also put their products back into stock.
  grid.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-del-sub], [data-del-legacy]");
    if (!b || b.disabled) return;
    e.preventDefault();
    b.disabled = true;
    try {
      let done = false;
      if (b.dataset.delSub) {
        const sub = await getSubmission(b.dataset.delSub);
        if (sub) done = await openDeleteRecordDialog({ sub, staff });
      } else {
        const kind = b.dataset.delLegacy;
        const r = (lists[kind] || []).find((x) => !x.portalId && x.id === b.dataset.id);
        if (r) done = await openDeleteRecordDialog({ legacy: { kind, id: r.id, title: r.title, dateText: fmt(r) }, staff });
      }
      if (done && grid.isConnected) reload();
    } catch (err) {
      console.error("Delete failed:", err);
    } finally {
      b.disabled = false;
    }
  });
  if (highlightId && !txCard.open) txCard.open = true; // just saved a record: show it
  // Counts on the collapsed bars: load quietly once the page has drawn (a little after Skin Script, so they don't all start at once)
  if (txCard.open) load();
  else setTimeout(() => { if (grid.isConnected) load(); }, 900);

  // Loads the records again, e.g. after a form is saved in another tab.
  // Waits for a load already in progress, so the newer record isn't missed.
  async function reload() {
    if (!grid.isConnected) return;
    if (loading) await loading;
    clearPageCache();   // the records changed, or a form was saved: read them again
    loaded = false;
    txBody.innerHTML = csBody.innerHTML = '<div class="skeleton sm"></div>';
    return load();
  }
  return { reload };
}
// Delete or restore a record (Admins). Portal forms: hidden with who and why; their products go back into stock.
// Older records (PDFs from the old app): marked by Apps Script. Resolves true once done.
export function openDeleteRecordDialog({ sub = null, legacy = null, restore = false, staff = null } = {}) {
  if (!isAdmin()) { showToast("Only an Admin can delete a record."); return Promise.resolve(false); }
  const title = sub ? sub.templateName : legacy.title;
  const dateText = sub ? fmt({ date: parseDateKey(sub.recordDate) }) : legacy.dateText;
  const verb = restore ? "Restore" : "Delete";
  return new Promise((resolve) => {
    let done = false, usage = [];
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog rc-cat-dlg";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${verb} this record?</h3>
          <p>${escapeHtml(title)} · ${escapeHtml(dateText)}${legacy ? " · older record (PDF)" : ""}</p></div>
        <p class="fe-note">${restore ? "It goes back on the patient's page and into the reports."
          : "It's hidden from the patient's page, the badges and the reports, and an Admin can restore it from the record itself. Nothing is ever removed."}</p>
        <div data-role="usage"></div>
        <label class="rc-edit-f"><span>Reason</span>
          <textarea name="reason" rows="2" maxlength="500" placeholder="${restore ? "e.g. Deleted by mistake" : "e.g. Saved twice; this is the duplicate"}"></textarea></label>
        <p class="rc-edit-err" role="alert"></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn ${restore ? "is-primary" : "is-danger"}">${verb} record</button>
        </div>
      </form>`;
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".rc-edit-err");
    if (sub && !restore) {
      listUsageForSubmission(sub.id).then((list) => {
        usage = list.filter((u) => !u.deleted && u.lines.some((l) => Number(l.total) > 0));
        const box = dlg.querySelector('[data-role="usage"]');
        if (box && usage.length) {
          const names = [...new Set(usage.flatMap((u) => u.lines.filter((l) => Number(l.total) > 0).map((l) => l.name)))];
          box.innerHTML = `<label class="fe-check"><input type="checkbox" name="stock" checked /> Also put the products used back into stock (${escapeHtml(names.join(", "))})</label>`;
        }
      }).catch((e) => console.warn("Usage not checked:", e));
    }
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const reason = form.querySelector("textarea").value.trim();
      if (reason.length < 3) { err.textContent = "Add a short reason."; return; }
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      err.textContent = "";
      try {
        const by = (staff && staff.name) || "";
        const byUid = (auth.currentUser && auth.currentUser.uid) || "";
        if (sub) {
          await updateDoc(doc(db, "form_submissions", sub.id), {
            deleted: !restore, deletedAt: serverTimestamp(), deletedBy: by, deletedByUid: byUid, deleteReason: reason,
            deleteLog: arrayUnion({ action: restore ? "restored" : "deleted", at: new Date().toISOString(), by, byUid, reason }),
          });
          if (!restore && form.elements.stock && form.elements.stock.checked) {
            for (const u of usage) {
              await deleteUsage(u.id, `Record deleted: ${reason}`, staff)
                .catch((ex) => { console.warn("Usage not removed:", ex); showToast(`The products weren't put back: ${ex.message || "try it from Reporting → Usage"}`); });
            }
          }
        } else {
          await callApi({ action: "records", op: "deleteLegacy", kind: legacy.kind, recordId: legacy.id, restore, reason });
        }
        done = true;
        showToast(restore ? "Record restored" : "Record deleted");
        dlg.close();
      } catch (ex) {
        console.error("Delete record failed:", ex);
        err.textContent = ex.code === "permission-denied" ? "Blocked. Check the form_submissions Firestore rule for Admin deletes has been published."
          : ex.code === "INVALID_PIN" || ex.code === "BAD_REQUEST" ? "The server hasn't been updated yet. Deploy a new Apps Script version."
          : ex.message || "Couldn't do that. Try again.";
        btn.disabled = false;
      }
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(done); });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}
/* ===================== Templates ===================== */

function groupBy(items) {
  const map = new Map(ALL_CATS.map((c) => [c.key, []]));
  items.forEach((it) => (map.get(it.category) || map.get("other")).push(it));
  return map;
}

function viewLink(link) {
  return /^https:\/\//i.test(link)
    ? `<a class="rc-act" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${ICONS.view}View</a>`
    : `<span class="rc-act is-disabled" title="No file attached">${ICONS.view}View</span>`;
}

function portalView(r) {
  const id = encodeURIComponent(r.portalId);
  let html = '<a class="rc-act" href="#/form-record/' + id + '" target="_blank" rel="noopener">' + ICONS.view + 'View</a>';
  if (canMoveRecords()) {
    html += '<button type="button" class="rc-act" data-edit-sub="' + escapeHtml(r.portalId) + '" title="Correct the record date">' + ICONS.edit + 'Edit date</button>';
    html += '<button type="button" class="rc-act" data-move-sub="' + escapeHtml(r.portalId) + '">' + ICONS.move + 'Move</button>';
    html += '<button type="button" class="rc-act" data-recat="' + escapeHtml(r.portalId) + '" title="Change whether it\'s a treatment or consent record, and which treatment it\'s under">' + ICONS.tag + 'Type &amp; category</button>';
  }
  if (isAdmin()) html += '<button type="button" class="rc-act danger" data-del-sub="' + escapeHtml(r.portalId) + '" title="Hide this record (Admins). It can be restored.">' + ICONS.trash + 'Delete</button>';
  return html;
}

// The window for a record's type and category. Resolves with { kind, group }, or null.
// withKind false (older records): the category only, without Type
function pickCategory(r, withKind = true) {
  return new Promise((resolve) => {
    let picked = null;
    const suggested = categorize(r.title);
    const kinds = [["treatment", "Treatment record"], ["consent", "Consent record"]];
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog rc-cat-dlg";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Type &amp; category</h3>
          <p>${escapeHtml(r.title)} · ${escapeHtml(fmt(r))}</p></div>

        ${withKind ? `<div class="rc-cat-sec">
          <span class="rc-cat-h">Type</span>
          <div class="rc-cat-opts is-two">${kinds.map(([k, label]) => `
            <label class="rc-cat-opt">
              <input type="radio" name="kind" value="${k}"${k === r.kind ? " checked" : ""} />
              <span>${label}</span>${k === r.kind ? "<small>Now</small>" : ""}
            </label>`).join("")}</div>
        </div>` : ""}

        <div class="rc-cat-sec">
          <span class="rc-cat-h">Category</span>
          <div class="rc-cat-opts">${ALL_CATS.map((c) => `
            <label class="rc-cat-opt">
              <input type="radio" name="cat" value="${c.key}"${c.key === r.category ? " checked" : ""} />
              <span class="rc-dot" style="background:${c.color}"></span>
              <span>${escapeHtml(c.title)}</span>
              ${c.key === r.category ? "<small>Now</small>"
                : c.key === suggested && suggested !== "other" ? '<small class="is-sug">Suggested from the form name</small>' : ""}
            </label>`).join("")}</div>
        </div>

        <p class="fe-note">${withKind ? "Only changes where it's listed. The form and its answers stay exactly as they are."
          : "Only changes where it's listed. The record and its PDF stay exactly as they are."}</p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Save</button>
        </div>
      </form>`;
    const form = dlg.querySelector("form");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const kind = (form.querySelector('input[name="kind"]:checked') || {}).value || r.kind;
      const group = (form.querySelector('input[name="cat"]:checked') || {}).value || r.category;
      picked = { kind, group };
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(picked); });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}
// The Edit date window. Resolves with { date, reason }, or null.
function editDateDialog(r) {
  return new Promise((resolve) => {
    let picked = null;
    const today = toDateKey();
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog rc-cat-dlg";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Edit record date</h3>
          <p>${escapeHtml(r.title)} · saved as ${escapeHtml(fmt(r))}</p></div>
        <label class="rc-edit-f"><span>Correct date</span>
          <input type="date" name="date" value="${escapeHtml(r.dateText || "")}" max="${today}" required /></label>
        <label class="rc-edit-f"><span>Reason for the change</span>
          <textarea name="reason" rows="2" maxlength="300" required
            placeholder="e.g. Filled in the day after the treatment"></textarea></label>
        <p class="rc-edit-err" role="alert"></p>
        <p class="fe-note">Only the date changes. The answers and signatures stay exactly as they are,
          and the original date is kept with the record.</p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Save</button>
        </div>
      </form>`;
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".rc-edit-err");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const date = form.querySelector('input[name="date"]').value;
      const reason = form.querySelector('textarea[name="reason"]').value.trim();
      if (!parseDateKey(date)) { err.textContent = "Choose a date."; return; }
      if (date > today) { err.textContent = "The date can't be in the future."; return; }
      if (reason.length < 3) { err.textContent = "Add a short reason for the change."; return; }
      picked = { date, reason };
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(picked); });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

// "Date corrected · first saved as 27 Oct 2026"
function dateEditedNote(r) {
  if (!r.dateWas || r.dateWas === r.dateText) return "";
  const d = parseDateKey(r.dateWas);
  return `<p class="rc-moved">Date corrected · first saved as ${escapeHtml(d ? fmt({ date: d }) : r.dateWas)}</p>`;
}
const legacyMove = (kind, r) => (canMoveRecords()
  ? `<button type="button" class="rc-act" data-move-legacy="${kind}" data-id="${escapeHtml(r.id)}">${ICONS.move}Move</button>` : "");
// Older records: which treatment it's listed under (Admins, and Move records)
const legacyCat = (kind, r) => (canMoveRecords() || isAdmin()
  ? `<button type="button" class="rc-act" data-recat-legacy="${kind}" data-id="${escapeHtml(r.id)}" title="Change which treatment it's listed under">${ICONS.tag}Category</button>` : "");
// "Category changed from Wrinkle Relaxer · by Bethany · 19 Nov 2026"
function catNote(r) {
  const f = r.catFix;
  if (!f) return "";
  const from = (ALL_CATS.find((c) => c.key === f.from) || {}).title || "";
  const d = new Date(f.at);
  return `<p class="rc-moved">Category changed${from ? ` from ${escapeHtml(from)}` : ""}${f.by ? ` · by ${escapeHtml(f.by)}` : ""}${
    isNaN(d) ? "" : ` · ${escapeHtml(d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }))}`}</p>`;
}
// Old-app Wrinkle Relaxer records: start a new portal record with the same markings
const wrCopyBtn = (t) => (t.category === "wr" && t.recordId
  ? `<button type="button" class="rc-act" data-wrcopy="${escapeHtml(t.recordId)}" title="Open a new Wrinkle Relaxer record with these markings">${ICONS.copy}Copy and create new</button>`
  : "");
function movedNote(r) {
  const m = r.moves && r.moves[r.moves.length - 1];
  if (!m) return "";
  const d = new Date(m.at);
  return `<p class="rc-moved">Moved here from ${escapeHtml(m.fromName || "another patient")}${
    isNaN(d) ? "" : ` · ${escapeHtml(d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }))}`}</p>`;
}

// Drafts by treatment group
function groupDrafts(drafts) {
  const map = new Map();
  (drafts || []).forEach((d) => {
    const k = ALL_CATS.some((c) => c.key === d.cat) ? d.cat : "other";
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(d);
  });
  return map;
}

function categoryHtml(cat, items, inner, actions = "", drafts = [], pid = "") {
  return `
    <details class="rc-cat">
      <summary>
        <span class="rc-cat-left">
          ${ICONS.chevRight}
          <span class="rc-dot" style="background:${cat.color}"></span>
          <span class="rc-cat-name">${escapeHtml(cat.title)}</span>
          ${items.length ? `<span class="rc-cat-count">· ${items.length}</span>` : ""}
          ${drafts.length ? `<span class="rc-cat-draft">${drafts.length} draft${drafts.length === 1 ? "" : "s"}</span>` : ""}
        </span>
        ${actions}
      </summary>
      <div class="rc-cat-body">${drafts.map((d) => draftItemHtml(d, pid)).join("")}${
        items.length ? items.map(inner).join("") : drafts.length ? "" : `<p class="rc-empty">No records yet.</p>`}</div>
    </details>`;
}


function treatmentsHtml(treatments, drafts = [], pid = "") {
  const groups = groupBy(treatments);
  const dg = groupDrafts(drafts);
  return ALL_CATS
    .filter((c) => c.key !== "other" || groups.get("other").length || dg.has("other")) // "Other" only when used
    .map((cat) => categoryHtml(cat, groups.get(cat.key), txItemHtml, `
      <span class="rc-cat-actions">
        <button type="button" class="rc-link" data-create="consent" data-group="${cat.key}">${ICONS.plus}Create Consent</button>
        <span class="rc-sep">|</span>
        <button type="button" class="rc-link" data-create="treatment" data-group="${cat.key}">${ICONS.plus}Create Tx</button>
      </span>`, dg.get(cat.key) || [], pid))
    .join("");
}

function consentsHtml(consents, drafts = [], pid = "") {
  if (!consents.length && !drafts.length) return `<p class="rc-empty pad">No consent records on file.</p>`;
  const groups = groupBy(consents);
  const dg = groupDrafts(drafts);
  return ALL_CATS
    .filter((c) => groups.get(c.key).length || dg.has(c.key)) // only categories with consents or drafts
    .map((cat) => categoryHtml(cat, groups.get(cat.key), consentItemHtml, "", dg.get(cat.key) || [], pid))
    .join("");
}

function rxBadge(c) {
  if (!c.rxState) return "";   // this consent doesn't need a prescription
  if (c.rxState === "unknown") return `<span class="rc-badge warn">Prescription status unknown</span>`;
  if (c.rxState === "none") return `<span class="rc-badge warn">⚠ No prescription found</span>`;
  const text = `✓ Prescription on file · ${escapeHtml(fmt(c.rx))}`;
  return c.rx.href
    ? `<a class="rc-badge ok" href="${escapeHtml(c.rx.href)}" target="_blank" rel="noopener" title="${escapeHtml(c.rx.title)}">${text}</a>`
    : `<span class="rc-badge ok" title="${escapeHtml(c.rx.title)} (no file attached)">${text}</span>`;
}
function consentBadge(t) {
  if (t.consent === undefined) return `<span class="rc-badge warn">Consent status unknown (no record date)</span>`;
  if (t.consent) return `<span class="rc-badge ok">✓ Consent on file · ${escapeHtml(fmt(t.consent))}</span>`;
  return `<span class="rc-badge warn">⚠ No consent found</span>`;
}
// Where the appointment badge goes (filled in by fillAppts once the appointment book is read)
const apptSlot = (r) => (isDate(r.date) ? `<div class="rc-appts" data-day="${toDateKey(r.date)}"></div>` : "");
function txItemHtml(t) {
  if (t.portalId) {
    return `
      <article class="rc-item" data-sub="${escapeHtml(t.portalId)}">
        <div class="rc-item-top"><h4>${escapeHtml(t.title)}</h4><span class="rc-date">${escapeHtml(fmt(t))}</span></div>
        <div class="rc-badges"><span class="rc-badge portal">Portal form</span>${consentBadge(t)}</div>
        ${apptSlot(t)}
        ${t.staff ? `<p class="rc-staff">${escapeHtml(t.staff)}</p>` : ""}
        ${dateEditedNote(t)}
        <div class="rc-actions">${portalView(t)}</div>
      </article>`;
  }
  return `
    <article class="rc-item">
      <div class="rc-item-top"><h4>${escapeHtml(t.title)}</h4><span class="rc-date">${escapeHtml(fmt(t))}</span></div>
      ${consentBadge(t)}
      ${apptSlot(t)}
      ${t.staff ? `<p class="rc-staff">${escapeHtml(t.staff)}</p>` : ""}
      ${t.matchedByName ? `<span class="task-flag neutral">Matched by name</span>` : ""}
      ${movedNote(t)}
      ${catNote(t)}
      <div class="rc-actions">
        ${viewLink(t.link)}
        ${wrCopyBtn(t)}
        ${legacyMove("treatment", t)}
        ${legacyCat("treatment", t)}
        <button type="button" class="rc-act" data-soon="Edit record">${ICONS.edit}Edit Record</button>
        <button type="button" class="rc-act" data-soon="Rename record">${ICONS.rename}Rename</button>
        ${isAdmin() ? `<button type="button" class="rc-act danger" data-del-legacy="treatment" data-id="${escapeHtml(t.id)}">${ICONS.trash}Delete</button>` : ""}
      </div>
    </article>`;
}

function consentItemHtml(c) {
  if (c.portalId) {
    return `
      <article class="rc-item" data-sub="${escapeHtml(c.portalId)}">
        <div class="rc-item-top"><h4>${escapeHtml(c.title)}</h4><span class="rc-date">${escapeHtml(fmt(c))}</span></div>
        <div class="rc-badges"><span class="rc-badge portal">Portal form</span>${rxBadge(c)}</div>
        ${c.staff ? `<p class="rc-staff">${escapeHtml(c.staff)}</p>` : ""}
        ${dateEditedNote(c)}
        <div class="rc-actions">${portalView(c)}</div>
      </article>`;
  }
  return `
    <article class="rc-item">
      <div class="rc-item-top"><h4>${escapeHtml(c.title)}</h4><span class="rc-date">${escapeHtml(fmt(c))}</span></div>
      ${rxBadge(c)}
      ${c.staff ? `<p class="rc-staff">${escapeHtml(c.staff)}</p>` : ""}
      ${movedNote(c)}
      ${catNote(c)}
      <div class="rc-actions">
        ${viewLink(c.link)}
        ${legacyMove("consent", c)}
        ${legacyCat("consent", c)}
        <button type="button" class="rc-act" data-soon="Edit consent">${ICONS.edit}Edit</button>
        ${isAdmin() ? `<button type="button" class="rc-act danger" data-del-legacy="consent" data-id="${escapeHtml(c.id)}">${ICONS.trash}Delete</button>` : ""}
      </div>
    </article>`;
}
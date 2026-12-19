import { db, auth } from "./firebase-config.js";
import { collection, query, where, getDocs, FieldPath, doc, getDoc, runTransaction, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { escapeHtml, showToast, toDateKey } from "./utils.js";
import { callApi } from "./appointments.js";
import { confirmDialog } from "./dialog.js";
import { parseRecordDate } from "./transcripts.js";
import { patientIds } from "./patients.js";
import { listSubmissionsForPatient } from "./form-submissions.js";
import { getFormVersion, rxKindOf } from "./form-templates.js";
import { cachedRead, clearPageCache } from "./page-cache.js";
import { can } from "./perms.js";
import { rxProductList, addRxProducts } from "./rx-products.js";
import { fetchDrafts, draftItemHtml, setDraftPill } from "./record-drafts.js";


const PAGE = 6;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const svg = (p, cls = "") =>
  `<svg ${cls ? `class="${cls}" ` : ""}viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICONS = {
  chev: svg('<polyline points="6 9 12 15 18 9"/>', "sum-chev"),
  receipt: svg('<path d="M4 2v20l3-2 3 2 3-2 3 2 3-2 1 .7V2l-1 .7-3-2-3 2-3-2-3 2-3-2z"/><line x1="8" y1="8" x2="16" y2="8"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="12" y2="16"/>'),
  rx: svg('<path d="M10.5 20.5 3.5 13.5a5 5 0 0 1 7-7l7 7a5 5 0 0 1-7 7z"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/>'),
  view: svg('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'),
  file: svg('<path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  trash: svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
  syringe: svg('<path d="m18 2 4 4"/><path d="m17 7 3-3"/><path d="M19 9 8.7 19.3a2.4 2.4 0 0 1-3.4 0l-.6-.6a2.4 2.4 0 0 1 0-3.4L15 5"/><path d="m9 11 4 4"/><path d="m5 19-3 3"/><path d="m14 4 6 6"/>'),
  send: svg('<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>'),
  star: svg('<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>'),
  message: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
  copy: svg('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
};

const fmt = (it) => (it.date ? `${MONTHS[it.date.getMonth()]} ${it.date.getDate()}, ${it.date.getFullYear()}` : (it.dateText || "Undated"));
const byDateDesc = (a, b) => (b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0);
const isArchived = (v) => /^(true|yes|y|1|archived)$/i.test(String(v || "").trim());
const driveLink = (id) => (/^[\w-]{10,}$/.test(String(id || "")) ? `https://drive.google.com/file/d/${id}/view` : "");
// Injectable prescription types (everything else stays in the "Prescription" card)
const INJECTABLE_RE = /xeomin|botox|dysport|letybo|relatox|wrinkle|toxin|\bha\b|hyaluronic|filler|radiesse|sculptra|rejuran|profhilo|skin\s?booster|hyalase|polynucleotide|injectable/i;
const isInjectable = (r) => INJECTABLE_RE.test(r.title);
// "2026-10-08" -> a date at midday (so it never slips to the day before)
const keyDate = (key) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3], 12) : null;
};

// "3 mo ago"
function agoText(d) {
  if (!(d instanceof Date) || isNaN(d)) return "";
  const days = Math.floor((Date.now() - d.getTime()) / 864e5);
  if (days < 1) return "today";
  if (days < 2) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const mo = Math.floor(days / 30.44);
  if (mo < 12) return `${mo} mo ago`;
  const y = Math.floor(mo / 12);
  return `${y} yr${y === 1 ? "" : "s"} ago`;
}

// The date as a block: 12 / MAR / 2026
const dateBlock = (it) => (it.date instanceof Date && !isNaN(it.date)
  ? `<span class="bp-date" title="${escapeHtml(fmt(it))}"><b>${it.date.getDate()}</b><span>${MONTHS[it.date.getMonth()]}</span><small>${it.date.getFullYear()}</small></span>`
  : `<span class="bp-date is-none" title="${escapeHtml(it.dateText || "Undated")}"><b>–</b><span>Undated</span></span>`);

// Prescriptions filled in on the portal, sorted by the type set on the version they were filled in on
async function portalPrescriptions(patient) {
  try {
    const subs = (await listSubmissionsForPatient([patient.id, ...patientIds(patient)]))
      .filter((s) => s.category === "prescription");
    const versions = new Map();
    await Promise.all([...new Set(subs.map((s) => `${s.templateId}|${s.version}`))].map(async (key) => {
      const [tid, v] = key.split("|");
      versions.set(key, await getFormVersion(tid, v).catch(() => null));
    }));
    return subs.map((s) => {
      const ver = versions.get(`${s.templateId}|${s.version}`);
      return {
        kind: rxKindOf(ver ? { name: ver.name, settings: ver.settings } : { name: s.templateName }),
        title: s.templateName,
        date: keyDate(s.recordDate),
        dateText: s.recordDate,
        staff: s.createdBy ? `by ${s.createdBy}` : "",
        recordId: "",
        link: "",
        portalId: s.id,
      };
    });
  } catch (err) {
    console.warn("Portal prescriptions couldn't be added:", err);
    return [];
  }
}

function isOpenSaved(key, fallback) {
  try {
    const s = JSON.parse(localStorage.getItem("pd-open-sections")) || {};
    return key in s ? !!s[key] : fallback;
  } catch { return fallback; }
}

/* ===================== Data ===================== */

export function fetchBillingAndRx(patient) {
  return cachedRead(`rxb|${patient.id}|${patientIds(patient).join(",")}`, () => loadBillingAndRx(patient));
}

async function loadBillingAndRx(patient) {
  const ids = patientIds(patient);
  if (!ids.length) return { billing: [], rx: [], injectables: [] };

  const [scanRes, rxRes, portalRes, rxScanRes] = await Promise.allSettled([
    getDocs(query(collection(db, "scanned_file_log"), where("PatientID", "in", ids))),
    getDocs(query(collection(db, "prescription_record"), where(new FieldPath("Patient ID"), "in", ids))),
    portalPrescriptions(patient),
    getDocs(query(collection(db, "scans"), where("patientIds", "array-contains-any", ids))),
  ]);
  const portal = portalRes.status === "fulfilled" ? portalRes.value : [];
  // Prescriptions saved from the Scanner: one row per item, with the photo
  const scannedRx = rxScanRes.status === "fulfilled"
    ? rxScanRes.value.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((s) => s.kind === "rx" && s.status !== "deleted")
        .flatMap((s) => (Array.isArray(s.items) ? s.items : []).map((it, i) => ({
          title: String(it.product || "Prescription"),
          date: keyDate(s.recordDate), dateText: String(s.recordDate || ""),
          staff: s.source === "written" ? `Written by ${s.prescriber || s.by || "staff"}` : s.by ? `Scanned by ${s.by}` : "",
          recordId: String(s.scriptNumber || ""),
          link: s.photo && s.photo.url ? String(s.photo.url) : "",
          detail: [it.strengths, it.quantity && `Qty ${it.quantity}`, it.directions, it.repeats && `${it.repeats} repeats`]
            .filter(Boolean).join(" · "),
          scanned: s.source !== "written",
          written: s.source === "written" ? s.id : "",
          copyUrl: s.source === "written" && s.copy && /^https:\/\//.test(String(s.copy.url || "")) ? String(s.copy.url) : "",
          itemCount: Array.isArray(s.items) ? s.items.length : 1,
          scanId: s.source !== "written" ? s.id : "",   // scanned ones can be corrected here
          itemIdx: i,
          editNote: lastEditNote(s),
        })))
    : [];
  if (rxScanRes.status === "rejected") console.warn("Scanned prescriptions couldn't be loaded:", rxScanRes.reason);
  const billing = scanRes.status === "fulfilled"
    ? scanRes.value.docs
        .map((d) => ({ docId: d.id, ...d.data() }))
        .filter((f) => String(f.FileType || "").trim().toLowerCase() === "billing sheet")
        .filter((f) => !isArchived(f.Archived))
        .map((f) => ({
          title: "Billing Sheet",
          // ISO timestamps are UTC; parsing gives the correct LOCAL date (e.g. 22 Sep in Perth)
          date: parseRecordDate(f.RecordDate) || parseRecordDate(f.Timestamp),
          dateText: String(f.RecordDate || ""),
          staff: String(f.AssignedBy || ""),
          fileName: String(f.StoredName || f.OriginalName || ""),
          link: driveLink(f.FileID),
        }))
        .sort(byDateDesc)
    : null;

  const rx = rxRes.status === "fulfilled"
    ? rxRes.value.docs
        .map((d) => d.data())
        .map((r) => ({
          title: String(r["Prescription Type"] || "Prescription"),
          date: parseRecordDate(r["Record Date"]),
          dateText: String(r["Record Date"] || ""),
          staff: String(r.Staff || ""),
          recordId: String(r["Record ID"] || ""),
          link: String(r["PDF Link"] || ""),
        }))
        .sort(byDateDesc)
    : null;

  [scanRes, rxRes].forEach((r) => { if (r.status === "rejected") console.error("Billing/Rx load failed:", r.reason); });
  return {
    billing,
    rx: rx ? [...rx.filter((r) => !isInjectable(r)), ...portal.filter((p) => p.kind === "product"), ...scannedRx].sort(byDateDesc) : null,
    injectables: rx ? [...rx.filter(isInjectable), ...portal.filter((p) => p.kind === "treatment")].sort(byDateDesc) : null,
  };
}

/* ===================== Layout ===================== */

export function billingRxSectionHtml() {
  const open = isOpenSaved("billing-rx", true) ? "open" : "";
  // The heading sits beside the rows, not around them: the dashboard's Expand all / Collapse all finds the cards one level down
  return `
    <div class="bp-grid">
      <details class="rc-card bp-card bp-billing" data-key="billing-rx" ${open}>
        <summary>
          <span class="rc-title">${ICONS.chev}<span class="bp-icon billing">${ICONS.receipt}</span>Billing Sheet</span>
          <span class="sk-badge bp-billing-count">–</span>
        </summary>
        <div class="rc-body"><div class="bp-list bp-billing-body"><div class="skeleton sm"></div></div></div>
      </details>

      <details class="rc-card bp-card bp-rx" data-key="billing-rx" ${open}>
        <summary>
          <span class="rc-title">${ICONS.chev}<span class="bp-icon rx">${ICONS.rx}</span>Product Prescriptions</span>
          <span class="sk-tools">
            <button type="button" class="rc-link" data-create="prescription" data-rxkind="product">+ Add</button>
            <span class="sk-badge bp-rx-count">–</span>
          </span>
        </summary>
        <div class="rc-body"><div class="bp-list bp-rx-body"><div class="skeleton sm"></div></div></div>
      </details>
    </div>`;
}

/* ===================== Behaviour ===================== */

export function mountBillingRx(root, patient, { staff = null, onChange = null } = {}) {
  const grid = root.querySelector(".bp-grid");
  if (!grid) return;
  const irGrid = root.querySelector(".ir-grid");
  const phGrid = root.querySelector(".ic-grid");

  const VIEWS = {
    billing: { scope: grid, body: ".bp-billing-body", count: ".bp-billing-count", item: billingHtml, icon: "receipt",
               empty: "No billing sheets on file.", what: "billing sheets" },
    rx: { scope: grid, body: ".bp-rx-body", count: ".bp-rx-count", item: rxHtml, icon: "rx",
          empty: "No other prescriptions on file.", what: "prescriptions" },
    injectables: irGrid && { scope: irGrid, body: ".ir-body", count: ".ir-count", item: rxHtml, icon: "syringe",
                             empty: "No injectable prescriptions on file.", what: "injectable prescriptions" },
  };

  let data = null;
  let drafts = [];   // prescription forms saved as a draft
  let loading = false;
  const shown = { billing: PAGE, rx: PAGE, injectables: PAGE };

  // The "Billing & Prescriptions" heading: opens or closes every card in its three rows
  const head = root.querySelector(".bp-head");
  const cardsAll = () => [grid, irGrid, phGrid].filter(Boolean).flatMap((g) => [...g.querySelectorAll(":scope > details")]);
  const syncHead = () => {
    if (!head) return;
    const all = cardsAll().every((c) => c.open);
    head.classList.toggle("is-open", all);
    head.setAttribute("aria-expanded", String(all));
  };
  if (head) head.addEventListener("click", () => {
    const cards = cardsAll();
    const open = cards.some((c) => !c.open);   // any closed: open them all
    cards.forEach((c) => { c.open = open; });
  });
  root.addEventListener("toggle", (e) => {
    if (e.target.matches && e.target.matches(".bp-card")) syncHead();
  }, true);
  syncHead();

  function renderHead() {
    const el = head && head.querySelector(".bp-head-sum");
    if (!el || !data) return;
    const nRx = (data.rx || []).length + (data.injectables || []).length;
    const last = (data.billing || []).find((b) => b.date);
    const bits = [last && `Last billed ${agoText(last.date)}`, nRx && `${nRx} prescription${nRx === 1 ? "" : "s"}`].filter(Boolean);
    el.innerHTML = bits.length ? `<span class="sec-ago">${escapeHtml(bits.join(" · "))}</span>` : "";
  }

  async function load() {
    if (data || loading) return;
    loading = true;
    try {
      [data, drafts] = await Promise.all([
        fetchBillingAndRx(patient),
        fetchDrafts(patient).catch((err) => { console.warn("Drafts not loaded:", err); return []; }),
      ]);
      if (!grid.isConnected) return;
      Object.keys(VIEWS).forEach((k) => { if (VIEWS[k]) render(k); });
      renderHead();
    } catch (err) {
      console.error("Billing / prescriptions load failed:", err);
      if (!grid.isConnected) return;
      Object.values(VIEWS).filter(Boolean).forEach((v) => {
        v.scope.querySelector(v.count).textContent = "!";
        v.scope.querySelector(v.body).innerHTML = '<p class="rc-empty">Couldn\'t load these. Check your connection and try again.</p>';
      });
    } finally {
      loading = false;
    }
  }

  function render(kind) {
    const v = VIEWS[kind];
    const items = data[kind];
    const body = v.scope.querySelector(v.body);
    const countEl = v.scope.querySelector(v.count);
    countEl.textContent = items ? items.length : "!";
    // Prescription drafts: product ones here, injectable ones under Injectable Prescription Records
    const want = { rx: "product", injectables: "treatment" }[kind];
    const mine = want ? drafts.filter((d) => d.category === "prescription" && (d.rxKind || "product") === want) : [];
    setDraftPill(countEl, mine.length);
    const dHtml = mine.map((d) => draftItemHtml(d, patient.id)).join("");
    const cardEl = body.closest("details");
    if (cardEl) cardEl.classList.toggle("is-empty", !!items && !items.length && !mine.length);   // dimmed on the closed bar

    if (!items) {
      body.innerHTML = dHtml + `<p class="rc-empty">Couldn't load ${v.what}. Check the Firestore rules.</p>`;
      return;
    }
    if (!items.length) {
      body.innerHTML = dHtml || `<div class="bp-empty"><span class="bp-empty-ic">${ICONS[v.icon]}</span><p>${v.empty}</p></div>`;
      return;
    }

    const remaining = items.length - shown[kind];
    body.innerHTML = dHtml +
      items.slice(0, shown[kind]).map(v.item).join("") +
      (remaining > 0
        ? `<button type="button" class="bp-more" data-bp-more="${kind}">Load ${Math.min(PAGE, remaining)} more · ${remaining} remaining</button>`
        : "");
  }


  // Each row opens/closes together; opening a data row loads the data
  syncRow(grid, load);
  if (irGrid) syncRow(irGrid, load);
  if (phGrid) syncRow(phGrid);

  // Delete a written prescription: asks first. It leaves the patient's file; the record and its PDF are kept, marked deleted.
  async function deleteWritten(btn) {
    const id = btn.dataset.rxDel;
    const n = Number(btn.dataset.n) || 1;
    if (!(await confirmDialog({
      title: "Delete this prescription?",
      message: `It's removed from the patient's file${n > 1 ? `, with all ${n} medicines on that script` : ""}. ` +
        "It's kept on record as deleted, and its PDF stays in Drive marked \"DELETED\".",
      confirmLabel: "Delete", tone: "warning",
    }))) return;
    btn.disabled = true;
    try {
      const res = await callApi({ action: "rx", op: "delete", id });
      if (!res || res.ok === false || res.problem) {
        showToast((res && res.problem) || "Couldn't delete it. Try again.");
        btn.disabled = false;
        return;
      }
      if (data && data.rx) data.rx = data.rx.filter((r) => r.written !== id);
      if (grid.isConnected) { render("rx"); renderHead(); }
      showToast("Prescription deleted");
    } catch (err) {
      console.error("Prescription not deleted:", err);
      showToast("Couldn't delete it. Check your connection.");
      btn.disabled = false;
    }
  }

  // Correct a scanned prescription: the date and script number (shared by every medicine on that script) and this
  // medicine's details. The first scanned values are kept, and each change is logged with who, when and what.
  async function editScanned(btn) {
    const scanId = btn.dataset.rxEdit;
    const idx = Number(btn.dataset.i) || 0;
    let s = null;
    try {
      const snap = await getDoc(doc(db, "scans", scanId));
      s = snap.exists() ? snap.data() : null;
    } catch (err) {
      console.error("Scanned prescription not opened:", err);
      showToast("Couldn't open it. Check your connection.");
      return;
    }
    if (!s || s.status === "deleted" || !Array.isArray(s.items) || !s.items[idx]) {
      showToast("This prescription can't be found any more. Refresh the page.");
      return;
    }
    const res = await rxEditDialog({ s, it: s.items[idx], n: s.items.length });
    if (!res) return;
    const name = (staff && staff.name) || "";
    const uid = auth.currentUser && auth.currentUser.uid;
    let productChanged = false;
    try {
      await runTransaction(db, async (tx) => {
        const ref = doc(db, "scans", scanId);
        const snap = await tx.get(ref);
        const cur = snap.exists() ? snap.data() : null;
        if (!cur || cur.status === "deleted" || !Array.isArray(cur.items) || !cur.items[idx]) {
          throw Object.assign(new Error("This prescription was deleted or changed. Refresh the page."), { code: "gone" });
        }
        const changes = [];
        const same = (a, b) => String(a ?? "").trim() === String(b ?? "").trim();
        if (!same(cur.recordDate, res.recordDate)) changes.push({ field: "Date", from: String(cur.recordDate || ""), to: res.recordDate });
        if (!same(cur.scriptNumber, res.scriptNumber)) changes.push({ field: "Script no.", from: String(cur.scriptNumber || ""), to: res.scriptNumber });
        const old = cur.items[idx];
        const upd = { ...old };
        RX_FIELDS.forEach(([k, label]) => {
          if (same(old[k], res[k])) return;   // unchanged fields keep exactly what was saved
          changes.push({ field: label, from: String(old[k] ?? ""), to: res[k] });
          upd[k] = res[k];
          if (k === "product") productChanged = true;
        });
        if (!changes.length) throw Object.assign(new Error("Nothing was changed."), { code: "same" });
        const entry = { at: new Date().toISOString(), by: name, byUid: uid || "", from: "Patient page",
          item: idx, reason: res.reason, changes };
        tx.update(ref, {
          recordDate: res.recordDate,
          scriptNumber: res.scriptNumber,
          items: cur.items.map((x, i) => (i === idx ? upd : x)),
          ...(cur.original ? {} : { original: {   // the first scanned values, kept for good
            recordDate: String(cur.recordDate || ""), scriptNumber: String(cur.scriptNumber || ""),
            prescriber: String(cur.prescriber || ""), items: cur.items } }),
          edits: [...(Array.isArray(cur.edits) ? cur.edits : []), entry].slice(-30),
          editCount: Number(cur.editCount || 0) + 1,
          editedAt: serverTimestamp(), editedBy: name, editedByUid: uid,
        });
      });
    } catch (err) {
      if (err && err.code === "same") { showToast("Nothing was changed."); return; }
      console.error("Scanned prescription not corrected:", err);
      showToast(err && err.code === "permission-denied"
        ? "You don't have access to correct scanned prescriptions. Ask an Admin."
        : (err && err.code === "gone" && err.message) || "Couldn't save the change. Try again.");
      return;
    }
    if (productChanged) addRxProducts([res.product], staff).catch(() => {});   // the Scanner learns the corrected name
    showToast("Prescription corrected");
    clearPageCache();
    data = null;
    await load();
    if (onChange) onChange();   // Past appointments: the Rx badge follows a new date
  }

  [grid, irGrid].filter(Boolean).forEach((g) =>
    g.addEventListener("click", (e) => {
      const del = e.target.closest("[data-rx-del]");
      if (del) { deleteWritten(del); return; }
      const ed = e.target.closest("[data-rx-edit]");
      if (ed) { editScanned(ed); return; }
      const more = e.target.closest("[data-bp-more]");
      if (!more) return;
      const kind = more.dataset.bpMore;
      shown[kind] += PAGE;
      render(kind);
    })
  );

  const anyOpen = [grid, irGrid].filter(Boolean).some((g) => g.querySelector(":scope > details[open]"));
  // Counts on the collapsed bars: load quietly once the page has drawn (after Skin Script and Records)
  if (anyOpen) load();
  else setTimeout(() => { if (grid.isConnected) load(); }, 1200);

  // A draft saved, finished or discarded: read again (the caller clears the page cache first)
  return {
    reload: async () => {
      if (loading || !grid.isConnected) return;
      data = null;
      await load();
    },
  };
}

// Cards in the same row open/close together; onOpen runs when the row is opened
function syncRow(row, onOpen) {
  const cards = [...row.querySelectorAll(":scope > details")];
  row.addEventListener("toggle", (e) => {
    const card = e.target;
    if (!cards.includes(card)) return;
    cards.forEach((c) => { if (c !== card && c.open !== card.open) c.open = card.open; });
    if (card.open && onOpen) onOpen();
  }, true);
}

/* ===================== New rows: Injectables + Referral, Interests + Communication ===================== */

function placeholderCard(rowKey, open, icon, iconClass, title, message, addLabel) {
  return `
    <details class="rc-card bp-card bp-${iconClass} is-soon" data-key="${rowKey}" ${open}>
      <summary>
        <span class="rc-title">${ICONS.chev}<span class="bp-icon ${iconClass}">${ICONS[icon]}</span>${title}</span>
        <span class="sk-tools">
          ${addLabel ? `<button type="button" class="rc-link" data-soon="${addLabel}">+ Add</button>` : ""}
          <span class="ph-badge">Soon</span>
        </span>
      </summary>
      <div class="rc-body"><div class="bp-empty"><span class="bp-empty-ic">${ICONS[icon]}</span><p>${message}</p></div></div>
    </details>`;
}

export function injectableReferralSectionHtml() {
  const open = isOpenSaved("inj-referral", true) ? "open" : "";
  return `
    <div class="ir-grid">
      <details class="rc-card ir-card bp-card bp-inj" data-key="inj-referral" ${open}>
        <summary>
          <span class="rc-title">${ICONS.chev}<span class="bp-icon inj">${ICONS.syringe}</span>Injectable Prescription Records</span>
          <span class="sk-tools">
            <button type="button" class="rc-link" data-create="prescription" data-rxkind="treatment">+ Add</button>
            <span class="sk-badge ir-count">–</span>
          </span>
        </summary>
        <div class="rc-body"><div class="bp-list ir-body"><div class="skeleton sm"></div></div></div>
      </details>
      ${placeholderCard("inj-referral", open, "send", "ref", "Referral Letter",
        "Referral letters will appear here once connected.", "Add referral letter")}
    </div>`;
}

export function interestsCommsSectionHtml() {
  const open = isOpenSaved("interests-comms", true) ? "open" : "";
  // Treatment Interested In: filled in by patient-interests.js (quotes from billing sheets, and ones added by hand)
  return `
    <div class="ic-grid">
      <details class="rc-card bp-card bp-interest" data-key="interests-comms" ${open}>
        <summary>
          <span class="rc-title">${ICONS.chev}<span class="bp-icon interest">${ICONS.star}</span>Treatment Interested In</span>
          <span class="sk-tools">
            <button type="button" class="rc-link" data-pi="add">+ Add</button>
            <span class="sk-badge pi-count">–</span>
          </span>
        </summary>
        <div class="rc-body"><div class="pi-host"><div class="skeleton sm"></div></div></div>
      </details>
      ${placeholderCard("interests-comms", open, "message", "comms", "Communication Log",
        "Calls, emails and SMS with this patient will appear here once connected.", "Log communication")}
    </div>`;
}

/* ===================== Correcting a scanned prescription ===================== */

// The Scanner prescriptions tick (Admins have it). Step 4 of the rules change adds prescription writers.
const canEditScan = () => can("scanner.rx") || can("rx.write");
const RX_FIELDS = [["product", "Product"], ["strengths", "Strength"], ["quantity", "Quantity"],
  ["directions", "Directions"], ["repeats", "Repeats"]];

// "Corrected 2 times. Last by Phoenix on 10 Dec 2026: Date, Product (scanner misread it)"
function lastEditNote(s) {
  const n = Number(s.editCount) || 0;
  if (!n) return "";
  const e = Array.isArray(s.edits) && s.edits.length ? s.edits[s.edits.length - 1] || {} : {};
  const raw = e.at || s.editedAt;
  const d = raw && typeof raw.toDate === "function" ? raw.toDate() : raw ? new Date(raw) : null;
  const when = d && !isNaN(d) ? ` on ${d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}` : "";
  const what = Array.isArray(e.changes) && e.changes.length ? `: ${e.changes.map((c) => c.field).join(", ")}` : "";
  return `Corrected${n > 1 ? ` ${n} times` : ""}. Last by ${e.by || s.editedBy || "staff"}${when}${what}${e.reason ? ` (${e.reason})` : ""}`;
}

// → { recordDate, scriptNumber, product, strengths, quantity, directions, repeats, reason }, or null if cancelled
function rxEditDialog({ s, it, n }) {
  return new Promise((resolve) => {
    let out = null;
    const v = (x) => escapeHtml(String(x ?? ""));
    const today = toDateKey();
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog";
    dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>Correct this prescription</h3>
        <p>Fix anything the Scanner read wrongly. The original scan is kept, and the change is saved with your name.</p></div>
      <label class="lh-field"><span class="lh-label">Prescription date</span>
        <input type="date" data-k="recordDate" max="${today}" value="${v(s.recordDate)}" /></label>
      <label class="lh-field"><span class="lh-label">Script no.</span>
        <input type="text" data-k="scriptNumber" maxlength="40" value="${v(s.scriptNumber)}" autocomplete="off" /></label>
      ${n > 1 ? `<p class="muted">The date and script number are the same for all ${n} medicines on this script.</p>` : ""}
      <label class="lh-field"><span class="lh-label">Product</span>
        <input type="text" data-k="product" maxlength="150" list="rx-edit-names" value="${v(it.product)}" autocomplete="off" />
        <datalist id="rx-edit-names">${rxProductList().map((p) => `<option value="${escapeHtml(p)}"></option>`).join("")}</datalist></label>
      <label class="lh-field"><span class="lh-label">Strength or ingredients</span>
        <input type="text" data-k="strengths" maxlength="300" value="${v(it.strengths)}" autocomplete="off" /></label>
      <label class="lh-field"><span class="lh-label">Quantity</span>
        <input type="text" data-k="quantity" maxlength="60" value="${v(it.quantity)}" autocomplete="off" /></label>
      <label class="lh-field"><span class="lh-label">Directions</span>
        <textarea data-k="directions" rows="2" maxlength="500">${v(it.directions)}</textarea></label>
      <label class="lh-field"><span class="lh-label">Repeats</span>
        <input type="text" data-k="repeats" maxlength="10" inputmode="numeric" value="${v(it.repeats)}" autocomplete="off" /></label>
      <label class="lh-field"><span class="lh-label">Reason for the change (optional)</span>
        <input type="text" data-k="reason" maxlength="200" placeholder="e.g. The Scanner misread the date" autocomplete="off" /></label>
      <p class="lh-error" data-role="err" role="alert" hidden></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Save changes</button>
      </div>
    </form>`;
    const form = dlg.querySelector("form");
    const err = dlg.querySelector('[data-role="err"]');
    const val = (k) => String(form.querySelector(`[data-k="${k}"]`).value || "").replace(/\s+/g, " ").trim();
    const fail = (msg, k) => { err.textContent = msg; err.hidden = false; form.querySelector(`[data-k="${k}"]`).focus(); };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const r = {
        recordDate: val("recordDate"), scriptNumber: val("scriptNumber"), product: val("product"),
        strengths: val("strengths"), quantity: val("quantity"),
        directions: String(form.querySelector('[data-k="directions"]').value || "").trim(),
        repeats: val("repeats"), reason: val("reason"),
      };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.recordDate)) { fail("Choose the prescription date.", "recordDate"); return; }
      if (r.recordDate > today) { fail("The date can't be in the future.", "recordDate"); return; }
      if (!r.product) { fail("Type the product name.", "product"); return; }
      out = r;
      dlg.close();
    });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

/* ===================== Templates ===================== */

function viewLink(link) {
  return /^https:\/\//i.test(link || "")
    ? `<a class="rc-act" href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer">${ICONS.view}View</a>`
    : `<span class="rc-act is-disabled" title="No file attached">${ICONS.view}View</span>`;
}

// One record: the date as a block on the left, the details beside it
const itemHtml = (it, inner) =>
  `<article class="rc-item bp-item">${dateBlock(it)}<div class="bp-main">${inner}</div></article>`;

function billingHtml(b) {
  return itemHtml(b, `
    <h4>${escapeHtml(b.title)}</h4>
    ${b.staff ? `<p class="rc-staff">Assigned by ${escapeHtml(b.staff)}</p>` : ""}
    ${b.fileName ? `<p class="bp-file">${ICONS.file}<span>${escapeHtml(b.fileName)}</span></p>` : ""}
    <div class="rc-actions">
      ${viewLink(b.link)}
      <button type="button" class="rc-act danger" data-soon="Delete billing sheet">${ICONS.trash}Delete</button>
    </div>`);
}

function rxHtml(r) {
  const tag = (r.written ? '<span class="bp-portal">Written</span>'
    : r.scanned ? '<span class="bp-portal is-scan">Scanned</span>'
    : r.portalId ? '<span class="bp-portal">Portal form</span>' : "")
    + (r.editNote ? `<span class="bp-portal is-edited" title="${escapeHtml(r.editNote)}">Edited</span>` : "");
  // Every record opens in a new tab, so the patient page stays open
  // Written: View opens the copy on the form (saved when printed). Reprint is for prescribers.
  const acts = r.written
    ? [r.copyUrl ? `<a class="rc-act" href="${escapeHtml(r.copyUrl)}" target="_blank" rel="noopener noreferrer">${ICONS.view}View</a>`
         : `<span class="rc-act is-disabled" title="Its PDF is made the next time it's printed or saved">${ICONS.view}View</span>`,
       can("rx.write") ? `<a class="rc-act" href="#/prescriptions/copy/${encodeURIComponent(r.written)}" target="_blank" rel="noopener" title="A new script with the same medicines, dated today">${ICONS.copy}Copy &amp; new</a>` : "",
       can("rx.write") ? `<a class="rc-act" href="#/prescriptions/view/${encodeURIComponent(r.written)}" target="_blank" rel="noopener">${ICONS.edit}Reprint</a>` : "",
       can("rx.write") ? `<button type="button" class="rc-act danger" data-rx-del="${escapeHtml(r.written)}" data-n="${Number(r.itemCount) || 1}">${ICONS.trash}Delete</button>` : ""].join("")
    : r.portalId
    ? `<a class="rc-act" href="#/form-record/${encodeURIComponent(r.portalId)}" target="_blank" rel="noopener">${ICONS.view}View</a>`
    : r.scanned ? viewLink(r.link) + (r.scanId && canEditScan()
      ? `<button type="button" class="rc-act" data-rx-edit="${escapeHtml(r.scanId)}" data-i="${Number(r.itemIdx) || 0}">${ICONS.edit}Edit</button>` : "")
    : `${viewLink(r.link)}
       <button type="button" class="rc-act" data-soon="Edit prescription">${ICONS.edit}Edit</button>
       <button type="button" class="rc-act danger" data-soon="Delete prescription">${ICONS.trash}Delete</button>`;
  return itemHtml(r, `
    <div class="bp-item-top"><h4>${escapeHtml(r.title)}</h4>${tag}</div>
    ${r.detail ? `<p class="bp-detail">${escapeHtml(r.detail)}</p>` : ""}
    ${r.staff ? `<p class="rc-staff">${escapeHtml(r.staff)}</p>` : ""}
    ${r.recordId ? `<p class="bp-id">${r.scanned ? "Script no. " : ""}${escapeHtml(r.recordId)}</p>` : ""}
    <div class="rc-actions">${acts}</div>`);
}
// Scanner, tap and go: prescriptions and billing sheets are saved without anyone waiting.
// Sure → saved. Not sure → saved as "Needs checking", with a task for whoever checks scans
// (app_settings/scanner.reviewerUid, else the one active staff member called Bethany).
// Prescriptions that need checking stay off the patient's record until they're checked.
// The scan is saved first and the task after it, so a failed save that's tried again never makes a second task.
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, setDoc, collection, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { reviewRx, findRxPatient, saveRxScan, staffList, getScan,
  startReview, reviewBilling, findBooking, saveBillingScan,
  reviewDocket, rankPos, listOpenPos, matchStaff, saveDocketScan, markDocketTransferred, findDocketByJob,
  claimDocketMove, releaseDocketMove } from "./scanner-api.js";
import { settleRescan, closeReplacedTask } from "./scanner-dedupe.js";
import { rxProductList } from "./rx-products.js";
import { dayKey, listAllLots, findJtLot, transferFromJt, listReleases } from "./inventory-api.js";
import { callApi } from "./appointments.js";

const addDays = (key, n) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

const pad2 = (n) => String(n).padStart(2, "0");
const localKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
// When a delivery was received: the date written by hand on the docket ("Received 14/12/26"), never the printed
// docket or invoice date (that's when the supplier sent it). The reader can return the printed date in both places,
// so a received date the same as the printed one only counts when the reader says it was handwritten.
// No handwritten date, or not a sensible one (in the future, or over 60 days ago): when it was scanned.
export function receivedAtFrom(review, result = null, scannedAt = new Date()) {
  const d = String((review && review.receivedDate) || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return scannedAt;
  const written = !!(result && result.receivedDateHandwritten === true && String(result.receivedDate || "") === d);
  if (!written && d === String((review && review.docketDate) || "")) return scannedAt;
  const t = /^\d{2}:\d{2}$/.test((review && review.receivedTime) || "") ? review.receivedTime
    : d === localKey(scannedAt) ? `${pad2(scannedAt.getHours())}:${pad2(scannedAt.getMinutes())}` : "12:00";
  const at = new Date(`${d}T${t}`);
  const days = (scannedAt - at) / 864e5;
  return !isNaN(at) && days > -1 && days < 60 ? at : scannedAt;
}

// Who checks scans: looked up once per page load
let reviewerP = null;
export function scanReviewer() {
  if (!reviewerP) {
    reviewerP = (async () => {
      const snap = await getDoc(doc(db, "app_settings", "scanner")).catch(() => null);
      const set = snap && snap.exists() ? snap.data() : {};
      const people = await staffList().catch(() => []);
      if (set.reviewerUid) {
        const p = people.find((x) => x.id === set.reviewerUid);
        if (p) return p;
        if (!people.length) return { id: String(set.reviewerUid), name: String(set.reviewerName || "the reviewer") };
      }
      const named = people.filter((x) => /^bethany\b/i.test(String(x.name || "")));
      return named.length === 1 ? named[0] : null;
    })().catch(() => null);
  }
  return reviewerP;
}

const checkText = (what, name, reasons) =>
  `Check a scanned ${what}${name ? ` for “${name}”` : ""}: ${reasons.join("; ")}. Open the Scanner → To check.`;

// A new task's place: its ID goes on the scan, and the task itself is written once the scan is saved
const newTaskRef = () => doc(collection(db, "staff-task-list"));

async function makeTask(ref, { reviewer, patientId = "", patientName = "", text, staff }) {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid) return;
  const by = String((staff && staff.name) || "Scanner").slice(0, 120);
  await setDoc(ref, {
    patientId: String(patientId || ""), patientName: String(patientName || ""),
    taskText: String(text || "").slice(0, 500), dueDate: dayKey(), status: "Open",
    assignedToId: reviewer ? String(reviewer.id) : "", assignedToName: reviewer ? String(reviewer.name || "") : "",
    createdAt: serverTimestamp(), createdBy: by, createdByUid: uid,
    notes: [], history: [{ at: new Date().toISOString(), by, what: reviewer ? `Assigned to ${reviewer.name}` : "Added" }],
  });
}
const taskOrNothing = (p) => p.catch((err) => console.warn("Check task not made:", err));

// A second photo of the same script, sheet or docket: kept as one scan (scanner-dedupe.js). Never stops the save.
const rescan = (kind, id, staff) => settleRescan(kind, id, { staff })
  .catch((err) => { console.warn("Rescan check skipped:", err); return null; });

/* ---------- Prescriptions ---------- */
// → { saved: true, id, patient, review }  or  { saved: false, id, reasons, reviewer, guess, review }
export async function autoRx({ photo, result, staff }) {
  const review = reviewRx(result, rxProductList());
  const today = dayKey();
  const reviewerLater = scanReviewer();
  // A second photo of the same script is handled after saving (settleRescan), so no lookup is needed here
  const pm = await findRxPatient(review).catch(() => ({ match: null, sure: false, candidates: [] }));

  const reasons = [];
  if (!review.patientName) reasons.push("Patient's name not read");
  else if (!pm.match) reasons.push((pm.candidates || []).length ? "Not sure which patient" : "Patient not found");
  else if (!pm.sure) reasons.push(`Probably ${pm.match.name}, but check`);
  const items = review.items;
  if (!items.length) reasons.push("Nothing prescribed was read");
  else if (items.some((it) => !it.product)) reasons.push("An item isn't on the prescription product list");
  else if (items.some((it) => it.conf < 0.6)) reasons.push("An item was hard to read");
  if (!review.date) reasons.push("Date not read");
  else if (review.date > today) reasons.push("Date is in the future");
  else if (review.date < addDays(today, -365)) reasons.push("Date is more than a year ago");


  const rxItems = items.map((it) => ({ ...it, custom: false }));
  if (!reasons.length) {
    const saved = await saveRxScan({ photo, result, review, patient: pm.match, date: review.date, items: rxItems, auto: true }, staff);
    const r = await rescan("rx", saved.id, staff);
    closeReplacedTask(r);
    if (!r) return { saved: true, id: saved.id, patient: pm.match, review };
    return { saved: r.clean, id: r.into, patient: pm.match, review, rescan: r.kept, reasons: r.clean ? [] : r.reasons };
  }
  const reviewer = await reviewerLater;
  const guess = pm.match || (pm.candidates || [])[0] || null;
  const taskRef = newTaskRef();
  const saved = await saveRxScan({ photo, result, review, patient: null, date: review.date, items: rxItems,
    check: { reasons, guess, taskId: taskRef.id, reviewer } }, staff);
  const r = await rescan("rx", saved.id, staff);
  closeReplacedTask(r);
  // Kept on an earlier scan: a task is only made when that scan still needs checking and has no task yet
  if (!r || r.taskId === taskRef.id) {
    await taskOrNothing(makeTask(taskRef, { reviewer, staff,
      patientId: pm.match ? String(pm.match.id || "") : "",   // only when the patient is probably right
      patientName: pm.match ? pm.match.name : review.patientName,
      text: checkText("prescription", review.patientName, reasons) }));
  }
  if (r && r.clean) return { saved: true, id: r.into, patient: pm.match, review, rescan: r.kept };
  return { saved: false, id: r ? r.into : saved.id, reasons: r && r.reasons.length ? r.reasons : reasons,
    reviewer, guess, review, rescan: r ? r.kept : "" };
}

/* ---------- Billing sheets ---------- */
// Always saved to the patient (billing sheets never change stock). Anything not clean is marked Needs checking.
// → { saved: true, id, name, review }  or  { saved: false, id, name, reasons, reviewer, review }
export async function autoBilling({ photo, result, products, staff }) {
  let review = reviewBilling(startReview(result, products), result, products);
  const reviewerLater = scanReviewer();
  const booking = await findBooking(review).catch(() => null);
  // No date on the sheet, but matched on the scan date: keep that date, the same as checking it by hand
  if (booking && booking.fromScan) {
    result.dateFromScan = booking.date;
    review = reviewBilling(review.lines, result, products);
  }
  const a = booking && booking.match;
  const patient = a ? { id: String(a.patientId || ""), name: a.patientName || "", time: a.time || "", staff: a.staff || "" } : null;
  const name = (patient && patient.name) || review.patientName;


  const reasons = [];
  if (!review.lines.length) reasons.push("No products were read");
  if (!patient) reasons.push(review.patientName ? "Not matched to a booking" : "Patient's name not read");
  const flags = [...new Set(review.lines.flatMap((l) => l.flags.map(([, m]) => `${l.product ? l.product.name : "A product"}: ${m}`)))];
  reasons.push(...flags.slice(0, 4));
  if (flags.length > 4) reasons.push(`and ${flags.length - 4} more`);


  if (!reasons.length) {
    const saved = await saveBillingScan({ photo, result, review, patient, auto: true }, staff);
    const r = await rescan("billing", saved.id, staff);
    closeReplacedTask(r);
    if (!r) return { saved: true, id: saved.id, name, review };
    return { saved: r.clean, id: r.into, name: r.name || name, review, rescan: r.kept, reasons: r.clean ? [] : r.reasons };
  }
  const reviewer = await reviewerLater;
  const taskRef = newTaskRef();
  const saved = await saveBillingScan({ photo, result, review, patient, check: { reasons, taskId: taskRef.id, reviewer } }, staff);
  const r = await rescan("billing", saved.id, staff);
  closeReplacedTask(r);
  // Kept on an earlier scan: a task is only made when that scan still needs checking and has no task yet
  if (!r || r.taskId === taskRef.id) {
    await taskOrNothing(makeTask(taskRef, { reviewer, staff, patientName: name,
      text: checkText("billing sheet", name, reasons) }));
  }
  if (r && r.clean) return { saved: true, id: r.into, name: r.name || name, review, rescan: r.kept };
  return { saved: false, id: r ? r.into : saved.id, name: (r && r.name) || name,
    reasons: r && r.reasons.length ? r.reasons : reasons, reviewer, review, rescan: r ? r.kept : "" };
}

/* ---------- Delivery dockets (the Scan app): saved by themselves ---------- */
// A supplier delivery is linked to its order only when it's clear (the PO number is on it, or it's that supplier's
// only open order), and waits for the Onsite Team to receive it.
// An internal transfer (every line from JT storage) is moved to the Shelf by itself, the same as "Move to the Shelf"
// on the docket screen, when every line is clear. Otherwise it waits, and the Onsite Team is emailed to finish it.
// jobId: the background scan's id. Tried again, the same docket is used, so stock is never moved twice.
// → { id, po, review, moved?: { moved, releases }, why?: why it wasn't moved }
export async function autoDocket({ photo, result, products, staff, jobId = "" }) {
  const review = reviewDocket(result, products);
  const transfer = review.transferType === "transfer";
  let done = jobId ? await findDocketByJob(jobId).catch(() => null) : null;
  // Put aside as a rescan on the first try: carry on with the docket it was kept on
  if (done && done.mergedInto) done = (await getScan(done.mergedInto).catch(() => null)) || done;
  if (done && done.status === "transferred") {
    return { id: done.id, po: null, review, moved: { moved: done.moved || [], releases: [] } };
  }
  if (done && done.status === "received") return { id: done.id, po: null, review };
  const [pos, people] = await Promise.all([transfer ? [] : listOpenPos().catch(() => []), staffList().catch(() => [])]);
  const ranked = rankPos(review, pos);
  const top = ranked[0];
  const sameSupplier = ranked.filter((r) => r.supplierMatch);
  const po = !transfer && top && (top.numberMatch || (top.supplierMatch && sameSupplier.length === 1)) ? top.po : null;
  const who = matchStaff(review.receivedByText, people);
  const byName = who ? who.name : (staff && staff.name) || "";
  let id = done ? done.id : "";
  if (!id) {
    const at = receivedAtFrom(review, result);   // the handwritten "Received" date, never the printed one
    const byId = new Map(products.map((p) => [p.id, p]));
    const onPo = new Set(po ? (po.lines || []).map((l) => l.productId).filter(Boolean) : []);
    const lines = review.lines.map((l) => {
      const p = byId.get(l.productId);
      const tracked = !!(p && p.tracked);
      return {
        productId: l.productId, productName: p ? p.name : "", text: l.text, code: l.code, qty: l.qty, unit: l.unit,
        batch: tracked ? String(l.batch || "").trim() : "", expiry: tracked ? String(l.expiry || "") : "", edited: false,
        formQty: l.formQty ?? null, toShelf: l.toShelf ?? null, toJt: l.toJt ?? null,
        toShelfTick: !!l.toShelfTick, toJtTick: !!l.toJtTick, fromJt: !!l.fromJt,
        extra: !!po && !(l.productId && onPo.has(l.productId)), skip: transfer ? false : !!l.fromJt,
      };
    });
    const saved = await saveDocketScan({
      photo, result, review, lines, po, jobId,
      receivedBy: byName, receivedAt: at, note: "",
      receivedByUid: who ? who.id : String((staff && (staff.uid || staff.id)) || (auth.currentUser && auth.currentUser.uid) || ""),
    }, staff);
    id = saved.id;
    // The same docket scanned before: kept as one, so an internal transfer is never moved twice
    const r = await rescan("docket", id, staff);
    if (r) {
      id = r.into;
      if (r.status === "transferred") return { id, po: null, review, moved: { moved: r.moved || [], releases: [] }, rescan: r.kept };
      if (r.status === "received") return { id, po: null, review, rescan: r.kept };
    }
  }
  if (!transfer) return { id, po, review };
  const t = await autoTransfer(id, review, products, staff, byName).catch((err) => {
    console.warn("Internal transfer not moved by itself:", err);
    return { why: err && err.code === "permission-denied"
      ? "your access doesn't include moving JT storage stock"
      : "something went wrong while moving it" };
  });
  return { id, po: null, review, ...t };
}

// Every line matched to one batch in JT storage, with enough there, or nothing moves. → { moved } or { why }
async function autoTransfer(scanId, review, products, staff, byName) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const lots = await listAllLots();
  const used = new Map();
  const go = [];
  for (const l of review.lines) {
    if (!l.qty) continue;
    const p = byId.get(l.productId);
    if (!p) return { why: `“${l.text || "a line"}” isn't matched to a product` };
    if (l.conf < 0.6 || l.codeClash) return { why: `it needs checking that ${p.name} is the right product` };
    if (l.qtyCheck) return { why: `the ${p.name} quantities don't add up` };
    const f = findJtLot(p, lots, l.batch, l.expiry);
    // No batch on the form: the only batch in JT storage is used (the same as the docket screen)
    const noBatch = !String(l.batch || "").trim();
    const lot = f.match || (noBatch && p.tracked && f.options.length === 1 ? f.options[0] : null);
    if (!lot) {
      return { why: !f.options.length ? `there's no ${p.name} in JT storage`
        : f.sameBatch && f.sameBatch.length ? `the ${p.name} batch is in JT storage with a different expiry`
        : `it couldn't tell which ${p.name} batch in JT storage was moved` };
    }
    const total = (used.get(lot.id) || 0) + l.qty;
    used.set(lot.id, total);
    if (total > lot.qty) return { why: `JT storage only has ${lot.qty} of ${p.name}${lot.batch ? ` (${lot.batch})` : ""}` };
    go.push({ productId: p.id, batch: lot.batch, expiry: lot.expiry, qty: l.qty });
  }
  if (!go.length) return { why: "no quantities were read" };

  const pids = new Set(go.map((x) => x.productId));
  const waiting = await listReleases(100)
    .then((list) => list.filter((r) => r.status === "pending" && pids.has(r.productId))).catch(() => []);
  const note = `Moved by itself from the scanned docket${byName ? ` · Scanned by ${byName}` : ""}`;
  const claim = await claimDocketMove(scanId);
  if (claim !== "ok") {
    return { why: claim === "done" ? "it was already moved to the Shelf"
      : claim === "started" ? "a move for this docket was started before. Check JT storage and the Shelf before moving it"
      : "it's no longer waiting" };
  }
  let res;
  try {
    try {
      res = await transferFromJt(go, { scanId, note, approve: waiting.length > 0 }, staff);
    } catch (err) {
      // Not allowed to approve JT requests: nothing moved (rolled back), so it's moved without approving them
      if (!(err && err.code === "permission-denied" && waiting.length)) throw err;
      res = await transferFromJt(go, { scanId, note, approve: false }, staff);
    }
  } catch (err) {
    await releaseDocketMove(scanId).catch(() => {});   // nothing moved, so it can be tried again
    throw err;
  }
  await markDocketTransferred(scanId, res).catch((err) =>
    console.error("Stock moved, but the docket wasn't marked as moved. It won't be moved again by itself:", err));
  (res.releases || []).forEach((r) => callApi({ action: "inventory", op: "notifyReleaseUpdate", releaseId: r.id })
    .catch((err) => console.warn("Release email failed:", err)));
  return { moved: res };
}

/* ---------- Dockets saved before the automatic move: tried again ---------- */
// Every waiting docket (from today unless all: true) that reads as an internal transfer is moved, the same way as a new scan.
// Anything unclear is left for the docket screen. → one line per docket, for console.table
export async function retryWaitingTransfers(staff, { all = false } = {}) {
  const [{ listWaitingDockets }, { listProducts }] = await Promise.all([import("./scanner-api.js"), import("./inventory-api.js")]);
  const [waiting, products] = await Promise.all([listWaitingDockets(), listProducts()]);
  const today = dayKey();
  const out = [];
  for (const scan of waiting) {
    if (!all && scan.dateKey !== today) continue;
    let result = null;
    try { result = JSON.parse(scan.raw || "null"); } catch { result = null; }
    if (!result) { out.push({ docket: scan.id, result: "Skipped: what was read wasn't kept" }); continue; }
    const review = reviewDocket(result, products);
    if (review.transferType !== "transfer") continue;   // supplier deliveries and mixed forms: left as they are
    const t = await autoTransfer(scan.id, review, products, staff, scan.receivedBy || scan.by || "")
      .catch((err) => ({ why: err && err.code === "permission-denied"
        ? "your access doesn't include moving JT storage stock" : String((err && err.message) || err) }));
    out.push({ docket: scan.id, scanned: scan.by || "",
      result: t.moved ? `Moved: ${(t.moved.moved || []).map((m) => `${m.qty} × ${m.name}`).join(", ")}` : `Not moved: ${t.why}` });
  }
  return out.length ? out : [{ result: "No waiting internal transfer dockets found" }];
}

// For the console: run once in a while to move internal transfer dockets that are still waiting
window.dmRetryTransfers = retryWaitingTransfers;
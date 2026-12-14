// Scanner: a second photo of the same billing sheet, prescription or delivery docket.
// It's kept as ONE scan, with nobody asked. The copy that reads more stays on the FIRST scan (the same id, so its
// emails, check task, follow-ups and history carry on). The other copy is put aside (status "deleted", mergedInto).
//   · A person's own save (manual) always wins.
//   · An automatic read never overwrites a scan a person has checked or saved by hand.
//   · A received or moved docket, and an internal transfer, are never overwritten (stock may already have moved).
// Same sheet: same patient and appointment date (and time, if both have one).
// Same script: same script number; otherwise same patient, date and products.
// Same docket: same docket number and supplier; a form with no number: the same lines, scanned within 30 minutes.
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, getDocs, collection, query, where, runTransaction, serverTimestamp, deleteField }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";

// Never copied from the new photo onto the first scan: who and when it was first scanned, its edits, emails and stock
const KEEP = new Set(["kind", "by", "byUid", "at", "jobId", "original", "edits", "editCount", "editedAt", "editedBy", "editedByUid",
  "emailedAt", "emailedTo", "reminders", "remindedAt", "emailOff",
  "billEmailedAt", "billEmailedTo", "billReminders", "billRemindedAt", "billEmailOff", "sysEmail",
  "receiptId", "moved", "releaseIds", "transferType", "linkedAt", "events",
  "poLinkedBy", "poLinkedByUid", "poLinkedAt", "restoredBy", "restoredByUid", "restoredAt",
  "checkTaskId", "merges", "mergeCount", "mergedAt", "mergedBy", "mergedByUid",
  "mergedInto", "deleteReason", "deletedAt", "deletedBy", "deletedByUid", "status"]);
const LOCKED = ["received", "transferred"];
const NEEDS_CHECK = ["check", "flagged"];
const FORM_GAP_MS = 30 * 60000;
const WORD = { billing: "billing sheet", rx: "prescription", docket: "docket" };

const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "");
const filled = (v) => v !== null && v !== undefined && String(v).trim() !== "";
const normName = (s) => String(s || "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
const normCode = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const atMs = (s) => {
  const a = s && s.at;
  return a && typeof a.toMillis === "function" ? a.toMillis() : Date.parse(a) || 0;
};
const est = (snap) => snap.data({ serverTimestamps: "estimate" });
const isClean = (s) => !NEEDS_CHECK.includes(s.status);
const isTransfer = (s) => s.transferType === "transfer" || /"transferType"\s*:\s*"transfer"/.test(String(s.raw || ""));
// Checked or saved by a person: an automatic read never replaces it
const confirmed = (s) => Number(s.editCount) > 0
  || (s.kind === "docket" ? Array.isArray(s.events) && s.events.length > 0
    : isClean(s) && s.autoSaved !== true && s.auto !== true);

const sameName = (a, b) => {
  const x = normName(a), y = normName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const xs = x.split(" "), ys = y.split(" ");
  return xs.length > 1 && ys.length > 1 && xs[0] === ys[0] && xs[xs.length - 1] === ys[ys.length - 1];
};

/* ---------- Is it the same sheet, script or docket? ---------- */

const billDate = (s) => day(s.apptDate) || day(s.dateKey);
function sameBilling(a, b) {
  if (!billDate(a) || billDate(a) !== billDate(b)) return false;
  const ta = String(a.apptTime || "").trim().toLowerCase(), tb = String(b.apptTime || "").trim().toLowerCase();
  if (ta && tb && ta !== tb) return false;
  if (filled(a.patientPttId) && filled(b.patientPttId)) {
    return String(a.patientPttId).toLowerCase() === String(b.patientPttId).toLowerCase();
  }
  return sameName(a.patientName || a.readName, b.patientName || b.readName) || sameName(a.readName, b.readName);
}

const rxWho = (s) => String(s.patientId || (s.suggested && s.suggested.id) || "");
const rxProducts = (s) => [...new Set((s.items || []).map((it) => String(it.product || "").toLowerCase().trim()).filter(Boolean))];
function sameRx(a, b) {
  const x = normCode(a.scriptNumber), y = normCode(b.scriptNumber);
  if (x.length >= 5 && y.length >= 5) return x === y;
  if (!day(a.recordDate) || day(a.recordDate) !== day(b.recordDate)) return false;
  const wa = rxWho(a), wb = rxWho(b);
  if (!(wa && wb ? wa === wb : sameName(a.readName || a.patientName, b.readName || b.patientName))) return false;
  const pa = rxProducts(a), pb = rxProducts(b);
  if (!pa.length || !pb.length) return true;
  const [small, big] = pa.length <= pb.length ? [pa, pb] : [pb, pa];
  return small.every((p) => big.includes(p));   // a clearer copy can read more items, never different ones
}

// Products and quantities read on a docket: two copies of one docket agree on every product both read
const qtyMap = (s) => {
  const m = new Map();
  (s.lines || []).forEach((l) => { if (!l.skip && l.productId) m.set(l.productId, (m.get(l.productId) || 0) + (Number(l.qty) || 0)); });
  return m;
};
function sameQtys(a, b) {
  const ma = qtyMap(a), mb = qtyMap(b);
  if (!ma.size || !mb.size) return true;   // no products matched on one of them: the number decides
  const common = [...ma.keys()].filter((k) => mb.has(k));
  return common.length > 0 && common.every((k) => ma.get(k) === mb.get(k));
}
const dkLines = (s) => (s.lines || []).filter((l) => !l.skip && (l.productId || l.text))
  .map((l) => `${l.productId || normName(l.text)}:${Number(l.qty) || 0}`).sort().join("|");
function sameDocket(a, b) {
  const x = normCode(a.docketNumber), y = normCode(b.docketNumber);
  if (x && y) {
    if (x !== y) return false;
    const sa = normName(a.supplierName).split(" ")[0], sb = normName(b.supplierName).split(" ")[0];
    if (sa && sb && sa !== sb) return false;
    const da = day(a.docketDate), db = day(b.docketDate);
    if (da && db && da !== db) return false;
    return sameQtys(a, b);   // e.g. two CX notes with the same customer number but 3 and 6 of each: two deliveries
  }
  if (x || y) return false;
  const la = dkLines(a);   // a form with no number: only a re-photograph of the very same form
  return !!la && la === dkLines(b) && Math.abs(atMs(a) - atMs(b)) < FORM_GAP_MS;
}

async function findSame(kind, s) {
  const filters = [];
  if (kind === "billing") {
    const d = billDate(s);
    if (!d) return [];
    filters.push(where("apptDate", "==", d), where("dateKey", "==", d));
  } else if (kind === "rx") {
    if (filled(s.scriptNumber)) filters.push(where("scriptNumber", "==", s.scriptNumber));
    if (day(s.recordDate)) filters.push(where("recordDate", "==", s.recordDate));
  } else if (filled(s.docketNumber)) {
    filters.push(where("docketNumber", "==", s.docketNumber));
  } else if (s.dateKey) {
    filters.push(where("dateKey", "==", s.dateKey));
  }
  if (!filters.length) return [];
  const snaps = await Promise.all(filters.map((f) => getDocs(query(collection(db, "scans"), f))));
  const seen = new Map();
  snaps.forEach((sn) => sn.forEach((d) => { if (d.id !== s.id) seen.set(d.id, { id: d.id, ...est(d) }); }));
  const same = kind === "billing" ? sameBilling : kind === "rx" ? sameRx : sameDocket;
  return [...seen.values()].filter((x) => x.kind === kind && x.status !== "deleted" && same(s, x));
}

/* ---------- Which copy reads more ---------- */

function score(s) {
  let n = isClean(s) ? 2 : 0;
  if (s.kind === "billing") {
    n += filled(s.patientPttId) ? 3 : filled(s.patientName) ? 1 : 0;
    if (day(s.apptDate)) n += 1;
    if (filled(s.apptTime)) n += 1;
    if (filled(s.provider)) n += 1;
    (s.lines || []).forEach((l) => {
      if (l.productId) n += 3;
      if ((parseInt(l.take, 10) || 0) > 0) n += 1;
      if (filled(l.fee)) n += 1;
    });
    n -= Math.min(5, Number(s.flagCount) || 0);
  } else if (s.kind === "rx") {
    if (filled(s.patientId)) n += 3;
    if (day(s.recordDate)) n += 1;
    if (filled(s.scriptNumber)) n += 1;
    if (filled(s.prescriber)) n += 1;
    (s.items || []).forEach((it) => {
      if (filled(it.product)) n += 3;
      if (filled(it.quantity)) n += 1;
      if (filled(it.directions)) n += 1;
      if (filled(it.strengths)) n += 1;
    });
  } else {
    if (filled(s.docketNumber)) n += 1;
    if (filled(s.supplierName)) n += 1;
    if (day(s.docketDate)) n += 1;
    if (filled(s.poId)) n += 2;
    (s.lines || []).forEach((l) => {
      if (l.productId) n += 3;
      if ((Number(l.qty) || 0) > 0) n += 1;
      if (filled(l.batch)) n += 1;
      if (filled(l.expiry)) n += 1;
    });
  }
  return n;
}

function newWins(t, m, manual) {
  if (t.kind === "docket" && (LOCKED.includes(t.status) || isTransfer(t))) return false;
  if (manual) return true;
  if (confirmed(t)) return false;
  return score(m) >= score(t);   // the same or better: the newest photo wins
}

// What the first scan read before it was replaced (the photo is kept on the entry itself)
const snapshot = (s) => {
  const o = {};
  Object.keys(s).forEach((k) => { if (!KEEP.has(k) && k !== "raw" && k !== "photo") o[k] = s[k]; });
  o.status = s.status || "";
  return o;
};

/* ---------- After every save ---------- */
// → null (no earlier scan: nothing to do), or
//   { into, kept: "new" | "old", status, clean, reasons, taskId, closeTaskId, moved, photo, name }
// taskId: the check task the kept scan should have. A caller only makes its own new task when this is that task's id.
export async function settleRescan(kind, id, { manual = false, staff = null } = {}) {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid || !WORD[kind] || !id) return null;
  const meRef = doc(db, "scans", id);
  const first = await getDoc(meRef);
  if (!first.exists()) return null;
  const me = { id, ...est(first) };
  if (me.status === "deleted") return null;
  if (kind === "billing" && !filled(me.patientPttId) && !normName(me.patientName || me.readName)) return null;
  const same = await findSame(kind, me);
  if (!same.length) return null;
  const meAt = atMs(me) || Date.now();
  const order = (a, b) => ((a.id === id ? meAt : atMs(a)) - (b.id === id ? meAt : atMs(b))) || (a.id < b.id ? -1 : 1);
  const target = [...same, me].sort(order)[0];
  if (target.id === id) return null;   // this is the first copy: later ones are kept on it
  const by = String((staff && staff.name) || "Scanner").slice(0, 120);

  return runTransaction(db, async (tx) => {
    let tRef = doc(db, "scans", target.id);
    let tSnap = await tx.get(tRef);
    for (let hop = 0; hop < 3 && tSnap.exists() && tSnap.data().status === "deleted" && tSnap.data().mergedInto; hop++) {
      tRef = doc(db, "scans", tSnap.data().mergedInto);
      tSnap = await tx.get(tRef);
    }
    const mSnap = await tx.get(meRef);
    if (tRef.id === id || !tSnap.exists() || tSnap.data().status === "deleted") return null;
    if (!mSnap.exists() || mSnap.data().status === "deleted") return null;
    const t = tSnap.data(), m = mSnap.data();
    const touch = !(t.kind === "docket" && LOCKED.includes(t.status));   // a received or moved docket is left alone
    const wins = touch && newWins(t, m, manual);
    let final = t;
    let closeTaskId = "";

    if (touch) {
      const patch = {
        mergeCount: (Number(t.mergeCount) || 0) + 1, mergedAt: serverTimestamp(), mergedBy: by, mergedByUid: uid,
        merges: [...(Array.isArray(t.merges) ? t.merges : []), {
          at: new Date().toISOString(), by, byUid: uid, from: id, kept: wins ? "new" : "old", manual: !!manual,
          scoreNew: score(m), scoreOld: score(t), photo: (wins ? t.photo : m.photo) || null, prev: wins ? snapshot(t) : null,
        }].slice(-20),
      };
      const removed = [];
      if (wins) {
        Object.keys(m).forEach((k) => { if (!KEEP.has(k)) patch[k] = m[k]; });
        if (kind === "docket" && !m.poId && t.poId) {
          ["poId", "poNumber", "supplierName"].forEach((k) => { if (k in t) patch[k] = t[k]; });
        }
        Object.keys(t).forEach((k) => {
          if (!KEEP.has(k) && !(k in patch)) { patch[k] = deleteField(); removed.push(k); }
        });
        patch.status = kind === "docket" ? (patch.poId ? "linked" : "unlinked") : (m.status || t.status);
        const tTask = String(t.checkTaskId || ""), mTask = String(m.checkTaskId || "");
        if (!tTask && mTask && !isClean(m)) patch.checkTaskId = mTask;   // the caller makes this task
        if (tTask && isClean(m) && !isClean(t)) closeTaskId = tTask;     // nothing to check any more
      }
      tx.update(tRef, patch);
      final = { ...t };
      Object.keys(patch).forEach((k) => { if (removed.includes(k)) delete final[k]; else final[k] = patch[k]; });
    }
    tx.update(meRef, {
      status: "deleted", mergedInto: tRef.id, deletedAt: serverTimestamp(), deletedBy: by,
      deleteReason: wins
        ? `Another photo of the same ${WORD[kind]}: it read better, so it replaced the first scan`
        : `Another photo of the same ${WORD[kind]}: the first scan was kept`,
    });
    return {
      into: tRef.id, kept: wins ? "new" : "old", status: final.status, clean: isClean(final),
      reasons: Array.isArray(final.checkReasons) ? final.checkReasons : [],
      taskId: String(final.checkTaskId || ""), closeTaskId,
      moved: final.moved || [], photo: final.photo || null, name: String(final.patientName || ""),
    };
  });
}

// A clearer copy cleared a scan that needed checking: its check task is marked done
export function closeReplacedTask(r) {
  if (!r || !r.closeTaskId) return;
  callApi({ action: "staffTask", op: "status", id: r.closeTaskId, status: "Completed",
    note: "A clearer photo of the same sheet was scanned, so it no longer needs checking" })
    .catch((err) => console.warn("Check task not closed:", err));
}
// Patient photos (before and after). Files in Storage: patient_photos/<id>/full and /thumb.
// Details in Firestore: patient_photos/<id>, each linked to a patient, a treatment and an appointment date.
// Staff with clinical access only (the Firestore and Storage rules check this too).
// Pictures are kept in memory while the page is open, never saved on the computer.
import { db, auth, storage } from "./firebase-config.js";
import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, query, where, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { ref as sref, uploadBytes, getBlob } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

const COL = "patient_photos";
const OK_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const LAYOUTS = ["single", "side", "stacked"];   // one photo, or before and after in one picture
const MAX_SIDE = 3000;               // a before-and-after side by side is wide
const MAX_BYTES = 12 * 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message || code), { code });
const ms = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : 0);
const clean = (s, max) => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
// Marks which part of a save was refused, so the message can say which
const step = (name) => (err) => { if (err && typeof err === "object" && !err.step) err.step = name; throw err; };

async function who() {
  const u = auth.currentUser;
  if (!u) throw fail("UNAUTHORIZED");
  let name = "";
  try { name = String((await u.getIdTokenResult()).claims.staffName || ""); } catch { /* not essential */ }
  return { uid: u.uid, name };
}

// Admins and staff with clinical access (the same as the rules)
export async function canSeePhotos() {
  try { if (auth.authStateReady) await auth.authStateReady(); } catch { /* carry on */ }
  const u = auth.currentUser;
  if (!u) return false;
  try {
    const c = (await u.getIdTokenResult()).claims;
    return /^admin$/i.test(String(c.staffRole || "")) || (Array.isArray(c.perms) && c.perms.includes("clinical.view"));
  } catch { return false; }
}

// Up to 10, tidied, no repeats (ignoring capitals)
function tidyList(v, max) {
  const seen = new Set();
  return (Array.isArray(v) ? v : [v]).map((s) => clean(s, max)).filter((s) => {
    const k = s.toLowerCase();
    if (!s || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, 10);
}
const listOr = (v, old) => (Array.isArray(v) && v.length ? tidyList(v, 120) : old);
// "Forehead, Cheeks" or "Frown & Crow's feet": one area each
export const splitAreas = (s) => String(s || "").split(/\s*[,;/]\s*|\s+(?:and|&)\s+/i).map((x) => x.trim()).filter(Boolean);
// What's saved: the lists, and the same joined up as text (for searching, and screens that show one line)
export function tagFields({ treatments = [], areas = [], concerns = [] }) {
  const t = tidyList(treatments, 120);
  const a = tidyList(areas, 60);
  const c = tidyList(concerns, 60);
  return {
    treatments: t, areas: a, concerns: c,
    treatment: t.join(" + ").slice(0, 120), area: a.join(", ").slice(0, 200), concern: c.join(", ").slice(0, 300),
  };
}

function toPhoto(id, x, now = 0) {
  return {
    id, patientId: x.patientId || "", patientName: x.patientName || "Patient", pttId: x.pttId || "",
    apptDate: x.apptDate || "", takenDate: x.takenDate || x.apptDate || "", treatment: x.treatment || "",
    marketingOk: x.marketingOk === true, marketingBy: x.marketingBy || "", marketingAt: x.marketingAt || "",
    area: x.area || "", concern: x.concern || "",
    // Several of each. Older photos: one treatment and one concern, and the area as text.
    treatments: listOr(x.treatments, x.treatment ? [x.treatment] : []),
    areas: listOr(x.areas, splitAreas(x.area)),
    concerns: listOr(x.concerns, x.concern ? [x.concern] : []),
    layout: LAYOUTS.includes(x.layout) ? x.layout : "single",
    maskBoxes: x.mask && Array.isArray(x.mask.boxes) ? x.mask.boxes : [],
    maskData: x.mask && typeof x.mask === "object" ? x.mask : {},
    maskLabels: !!(x.mask && x.mask.labels && x.mask.labels.on),
    maskedPath: x.maskedPath || "", maskedThumbPath: x.maskedThumbPath || "", maskedAt: x.maskedAt || "", maskedBy: x.maskedBy || "",
    folderId: x.folderId || "", name: x.name || "", mime: x.mime || "image/jpeg", size: x.size || 0,
    width: x.width || 0, height: x.height || 0, fullPath: x.fullPath || "", thumbPath: x.thumbPath || "",
    trashed: x.trashed === true, log: Array.isArray(x.log) ? x.log : [],
    createdBy: x.createdBy || "", created: ms(x.createdAt) || now, updatedBy: x.updatedBy || "", updated: ms(x.updatedAt) || now,
  };
}
// Newest photo first, then the newest treatment
const newest = (a, b) => b.takenDate.localeCompare(a.takenDate) || b.apptDate.localeCompare(a.apptDate) || b.created - a.created;

async function listWhere(field, op, value) {
  const snap = await getDocs(query(collection(db, COL), where(field, op, value)));
  return snap.docs.map((d) => toPhoto(d.id, d.data() || {})).filter((p) => !p.trashed).sort(newest);
}
export const photosInFolder = (folderId) => listWhere("folderId", "==", folderId || "");
export const photosOnDate = (dateKey) => listWhere("apptDate", "==", dateKey).then((l) => l.filter((p) => p.patientId));

// A patient's photos (their ids, PttID and any merged ids, up to 10). Read again at most every 30 seconds,
// or straight away after a photo is added or changed.
const patCache = new Map();   // ids -> { at, list }
export async function photosForPatient(ids, { force = false } = {}) {
  const list = [...new Set((ids || []).map((s) => String(s || "").trim()).filter(Boolean))].slice(0, 10);
  if (!list.length) return [];
  const key = list.join("|");
  const hit = patCache.get(key);
  if (!force && hit && Date.now() - hit.at < 30 * 1000) return hit.list;
  const [a, b] = await Promise.all([listWhere("patientId", "in", list), listWhere("pttId", "in", list)]);
  const seen = new Set();
  const out = [...a, ...b].filter((p) => !seen.has(p.id) && seen.add(p.id)).sort(newest);
  patCache.set(key, { at: Date.now(), list: out });
  return out;
}
export function forgetPhotos() { patCache.clear(); }

// How many photos are in these folders (to check a folder is empty before it stops being a patient photos folder)
export async function photosCountIn(folderIds) {
  const ids = [...new Set(folderIds)];
  let n = 0;
  for (let i = 0; i < ids.length; i += 10) {
    const snap = await getDocs(query(collection(db, COL), where("folderId", "in", ids.slice(i, i + 10))));
    snap.forEach((d) => { if ((d.data() || {}).trashed !== true) n++; });
  }
  return n;
}

/* ---------- Adding ---------- */

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(fail("BAD_TYPE")); };
    img.src = url;
  });
}
const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
function paint(img, w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  const g = c.getContext("2d");
  g.fillStyle = "#fff";   // JPEG has no see-through parts
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  return c;
}
// Big photos are made smaller (longest side 3000 px), plus a small copy for the grid
async function prepare(file) {
  if (!OK_TYPES.includes(file.type)) throw fail("BAD_TYPE");
  if (file.size > 40 * 1024 * 1024) throw fail("TOO_LARGE");
  const img = await loadImage(file);
  const W = img.naturalWidth || 1;
  const H = img.naturalHeight || 1;
  let blob = file;
  let mime = file.type;
  let width = W;
  let height = H;
  const s = Math.min(1, MAX_SIDE / Math.max(W, H));
  if (s < 1 || file.size > 4 * 1024 * 1024) {
    const c = paint(img, W * s, H * s);
    const out = await toBlob(c, "image/jpeg", 0.9);
    if (out && (s < 1 || out.size < file.size)) { blob = out; mime = "image/jpeg"; width = c.width; height = c.height; }
  }
  if (blob.size > MAX_BYTES) throw fail("TOO_LARGE");
  const t = Math.min(1, 600 / Math.max(W, H));
  const tc = paint(img, W * t, H * t);
  let thumb = await toBlob(tc, "image/webp", 0.82);
  if (!thumb || thumb.type !== "image/webp") thumb = await toBlob(tc, "image/jpeg", 0.85);
  return { blob, mime, width, height, thumb };
}

// patient: { id (patient_list id), name, pttId }. Dates are "YYYY-MM-DD".
export async function photoUpload({ file, folderId, patient, apptDate, takenDate, treatment = "", treatments, areas, concerns,
  area = "", concern = "", marketingOk, layout }) {
  const pt = patient && patient.id ? patient : { id: "", name: "", pttId: "" };   // no patient: Image Bank and gallery only
  const tags = tagFields({ treatments: treatments || [treatment], areas: areas || splitAreas(area), concerns: concerns || [concern] });
  if (!tags.treatment) throw fail("NO_TREATMENT");
  // The rules only accept a photo linked to a record in the patient list: checked first, so nothing is uploaded for nothing
  const rec = pt.id ? await getDoc(doc(db, "patient_list", pt.id)).catch(() => null) : null;
  if (rec && !rec.exists()) throw fail("NO_RECORD");
  const p = await prepare(file);
  const me = await who();
  const ref = doc(collection(db, COL));
  const fullPath = `${COL}/${ref.id}/full`;
  const thumbPath = `${COL}/${ref.id}/thumb`;
  const meta = { cacheControl: "private, no-store" };
  await uploadBytes(sref(storage, fullPath), p.blob, { ...meta, contentType: p.mime }).catch(step("file"));
  await uploadBytes(sref(storage, thumbPath), p.thumb, { ...meta, contentType: p.thumb.type || "image/jpeg" }).catch(step("file"));
  const now = new Date().toISOString();
  const data = {
    patientId: pt.id, patientName: clean(pt.name, 120), pttId: clean(pt.pttId, 60),
    apptDate, takenDate: takenDate || apptDate, marketingOk: !!marketingOk, ...tags,
    layout: LAYOUTS.includes(layout) ? layout : "single",
    marketingBy: marketingOk ? me.name : "", marketingAt: marketingOk ? now : "",
    folderId: folderId || "", name: clean(file.name, 160), mime: p.mime, size: p.blob.size, width: p.width, height: p.height,
    fullPath, thumbPath, trashed: false, deleteReason: "",
    log: [{ at: now, by: me.name, what: "Added" }],
    createdAt: serverTimestamp(), createdBy: me.name, createdByUid: me.uid,
    updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid,
  };
  await setDoc(ref, data).catch(step("details"));
  forgetPhotos();
  return toPhoto(ref.id, { ...data, createdAt: null, updatedAt: null }, Date.now());
}

/* ---------- Changing ---------- */

// Changes a photo's details, with a line in its log. Records who noted the marketing agreement.
export async function photoUpdate(p, changes, what) {
  const me = await who();
  const now = new Date().toISOString();
  const data = { ...changes };
  if ("layout" in data && !LAYOUTS.includes(data.layout)) data.layout = "single";
  if ("marketingOk" in data) {
    data.marketingOk = !!data.marketingOk;
    if (data.marketingOk !== p.marketingOk) {
      data.marketingBy = data.marketingOk ? me.name : "";
      data.marketingAt = data.marketingOk ? now : "";
    }
  }
  const log = [...(p.log || []), { at: now, by: me.name, what: clean(what, 200) }].slice(-50);
  await updateDoc(doc(db, COL, p.id), { ...data, log, updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid })
    .catch(step("details"));
  forgetPhotos();
  Object.assign(p, data, { log, updatedBy: me.name, updated: Date.now() });
  return p;
}
// Hidden from everyone, never removed
export const photoTrash = (p, reason) => photoUpdate(p, { trashed: true, deleteReason: clean(reason, 300) }, `Deleted: ${clean(reason, 150)}`);
export async function photoMove(list, folderId) {
  for (const p of list) await photoUpdate(p, { folderId: folderId || "" }, "Moved to another folder");
}

// The privacy copy: the same photo with identifying features covered, and Before, After and the logo if chosen.
// The original files never change. mask: { boxes, labels, logo } (kept so it can be changed later). blob, thumb: the finished copy.
export async function photoSaveMask(p, { mask, blob, thumb, layout = "", aiBase = null }) {
  const me = await who();
  const ts = Date.now();
  const maskedPath = `${COL}/${p.id}/masked-${ts}`;
  const maskedThumbPath = `${COL}/${p.id}/mthumb-${ts}`;
  const meta = { cacheControl: "private, no-store" };
  await uploadBytes(sref(storage, maskedPath), blob, { ...meta, contentType: "image/jpeg" }).catch(step("copy"));
  await uploadBytes(sref(storage, maskedThumbPath), thumb, { ...meta, contentType: thumb.type || "image/jpeg" }).catch(step("copy"));
  // The AI's version (before the eyes, Before and After and the logo go on), so it can be changed later without asking the AI again
  if (aiBase && mask.ai) {
    const aiPath = `${COL}/${p.id}/aibase-${ts}`;
    await uploadBytes(sref(storage, aiPath), aiBase, { ...meta, contentType: "image/jpeg" }).catch(step("copy"));
    mask.ai.base = aiPath;
  }
  // The type can be changed in the editor too (e.g. a side-by-side saved as one photo)
  const extra = layout && LAYOUTS.includes(layout) && layout !== p.layout ? { layout } : {};
  await photoUpdate(p, { mask, maskedPath, maskedThumbPath, maskedAt: new Date().toISOString(), maskedBy: me.name, ...extra },
    `${p.maskedPath ? "Privacy copy changed" : "Privacy copy made"}${
      extra.layout ? (extra.layout === "single" ? " (set as one photo)" : " (set as before and after)") : ""}${
      mask.ai ? ` · AI: ${clean(mask.ai.what, 80)}` : ""}`);
  p.maskBoxes = mask.boxes || [];
  p.maskData = mask;
  p.maskLabels = !!(mask.labels && mask.labels.on);
  return p;
}
// Back to showing the photo as taken (the earlier privacy copy files stay in Storage, unused)
export async function photoClearMask(p) {
  await photoUpdate(p, { mask: { boxes: [] }, maskedPath: "", maskedThumbPath: "", maskedAt: "", maskedBy: "" }, "Privacy copy removed");
  p.maskBoxes = [];
  p.maskData = { boxes: [] };
  p.maskLabels = false;
  return p;
}

/* ---------- Showing ---------- */

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});
const picCache = new Map();   // path -> Promise<data URL>, while this page is open only
function pic(path) {
  if (!path) return Promise.reject(fail("NOT_FOUND"));
  if (!picCache.has(path)) {
    const job = getBlob(sref(storage, path)).then(blobToDataUrl);
    picCache.set(path, job);
    job.catch(() => picCache.delete(path));
  }
  return picCache.get(path);
}
// Grids show the privacy copy when there is one
export const photoThumb = (p) => (p.maskedThumbPath ? pic(p.maskedThumbPath) : Promise.reject(fail("NONE")))
  .catch(() => pic(p.thumbPath)).catch(() => pic(p.fullPath));
export const photoFull = (p) => pic(p.fullPath);
export const photoMasked = (p) => pic(p.maskedPath);
export const photoFile = (path) => pic(path);

export function photoError(err) {
  const code = String((err && err.code) || "");
  if (/permission-denied|storage\/unauthorized/.test(code)) {
    const where = {
      file: "Storage refused the photo file",
      copy: "Storage refused the privacy copy file",
      details: "Firestore refused the photo's details",
    }[err.step];
    if (where) {
      return `Not saved: ${where} (${code}). Check the latest Storage and Firestore rules are published in the Firebase console, then log out of the portal and back in.`;
    }
    return "Only staff with clinical access can see or add patient photos. If you should have access, check the Firestore and Storage rules have been published.";
  }
  if (code === "NO_RECORD") {
    return "That patient isn't in the patient list, so the photo can't be linked to them. Press Change and search for them by name.";
  }
  if (code === "BAD_TYPE") return "Only JPG, PNG or WebP photos can be added.";
  if (code === "TOO_LARGE") return "That photo is too large (12 MB maximum after resizing).";
  if (code === "NO_PATIENT") return "Choose the patient first.";
  if (code === "NO_TREATMENT") return "Add the treatment first.";
  if (code === "UNAUTHORIZED") return "Your session has expired. Log out and back in, then try again.";
  if (/unavailable|retry-limit/.test(code)) return "The connection dropped. Check your internet and try again.";
  return (err && err.message && !code) ? err.message : `Something went wrong${code ? ` (${code})` : ""}. Try again.`;
}
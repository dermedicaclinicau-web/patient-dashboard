// Recording consultations.
// The live recording: one at a time (there's one microphone). Complete Appointment hands it to the background
// straight away, so the next appointment can be recorded while the last one uploads and becomes notes.
// Background recordings ("jobs"): any number at once, each with its own upload, progress and notes.
// Audio stays on this device (IndexedDB) until its job is created, so a closed tab or a logout loses nothing.
import { storage, db, auth } from "./firebase-config.js";
import { ref, uploadBytesResumable } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import { doc, getDoc, setDoc, serverTimestamp, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import { toDateKey } from "./utils.js";
import { setBusy } from "./force-refresh.js";


/* ===================== State ===================== */

const IDLE = { status: "idle", recId: null, patient: null, staff: null, elapsedMs: 0, startedAt: null, mime: "",
  continuesId: "", priorMs: 0,   // continuesId: the earlier recording this one joins; priorMs: how long that was
  separate: false,               // "Start a new appointment": its own notes, even if there's an earlier one today
  offer: null };                 // the earlier recording it could join { id, ms, time }, for the join / separate switch
const live = { ...IDLE };   // status: idle | recording | paused | stopping

// recId → { recId, patient, staff, elapsedMs, startedAt, at, status, stage, progress, error, transcriptId, announced }
// status: recovered (on this device, not uploaded) | uploading | error (upload failed) | processing | failed | ready
const jobs = new Map();

const listeners = new Set();
let mediaRecorder = null;
let stream = null;
let chunkSeq = 0;
let runStart = 0;
let wakeLock = null;
let tickTimer = null;
let lastMetaSave = 0;
let checkedFor = "";               // the person the unfinished-recordings check last ran for
const pendingWrites = new Set();
const uploads = new Map();         // recId → the running upload
const watchers = new Map();        // recId → stop watching its job

const LIVE_BUSY = ["recording", "paused", "stopping"];
const elapsed = () => live.elapsedMs + (live.status === "recording" ? performance.now() - runStart : 0);
const myUid = () => (auth.currentUser && auth.currentUser.uid) || "";

// Why recordings stop. Read it in any tab's console: JSON.parse(localStorage.getItem("dm-rec-log"))
const LOG_KEY = "dm-rec-log";
function recLog(event, extra = {}) {
  const entry = {
    at: new Date().toISOString(), event, recId: live.recId, status: live.status,
    patient: live.patient && live.patient.name, hidden: document.hidden,
    caller: (new Error().stack || "").split("\n").slice(2, 6).map((s) => s.trim()).join(" | "), ...extra,
  };
  try {
    const list = JSON.parse(localStorage.getItem(LOG_KEY) || "[]");
    list.push(entry);
    localStorage.setItem(LOG_KEY, JSON.stringify(list.slice(-150)));
  } catch { /* not essential */ }
  console.warn("[recorder]", event, entry);
}

export function getState() {
  const l = { ...live, elapsedMs: elapsed() };
  return {
    ...l,   // older callers read status / patient from the top
    live: l,
    remote: remote ? { ...remote } : null,   // a recording in another tab
    jobs: [...jobs.values()].sort((a, b) => (a.at || 0) - (b.at || 0)).map((j) => ({ ...j })),
    parked: parkedMine(),   // paused for another patient, ready to continue
  };
}

export function subscribe(fn) {
  listeners.add(fn);
  fn(getState());
  return () => listeners.delete(fn);
}

function emit() {
  const liveKey = `${live.status}|${live.recId}`;
  if (liveKey !== lastLiveKey) { lastLiveKey = liveKey; announceLive(); }
  const s = getState();
  listeners.forEach((fn) => fn(s));
}

// The microphone is in use
export const isRecorderBusy = () => LIVE_BUSY.includes(live.status);
// A finished recording is still on its way up
export const hasPendingUploads = () => [...jobs.values()].some((j) => j.status === "uploading");

/* ===================== Across tabs ===================== */
// Locks: one live recording on this computer at a time, and each recording belongs to the tab that's
// recording or uploading it, so another tab never uploads it too. A lock is let go by itself when its tab closes.
const MIC_LOCK = "dm-mic";
const recLock = (recId) => `dm-rec-${recId}`;
const held = new Map();   // lock name → let it go

function holdLock(name) {
  if (!navigator.locks) return Promise.resolve(true);   // older browsers: no locks, as before
  if (held.has(name)) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(false); return undefined; }
      return new Promise((release) => { held.set(name, release); resolve(true); });
    }).catch(() => resolve(true));
  });
}
function dropLock(name) {
  const release = held.get(name);
  if (release) { held.delete(name); release(); }
}
function dropAllLocks() { [...held.keys()].forEach(dropLock); }

// Tells the other tabs whether this one is recording (so they show "Recording in another tab")
const TAB_ID = Math.random().toString(36).slice(2);
let remote = null;        // { tab, status, recId, patient, at } — a recording in another tab
let lastLiveKey = "";
let lastBeat = 0;
let bc = null;
try { bc = new BroadcastChannel("dm-rec-live"); } catch { bc = null; }

function announceLive() {
  if (!bc) return;
  lastBeat = Date.now();
  const busy = LIVE_BUSY.includes(live.status);
  try {
    bc.postMessage({ type: "live", tab: TAB_ID, status: busy ? live.status : "idle",
      recId: busy ? live.recId : null, patient: busy ? live.patient : null });
  } catch { /* not essential */ }
}
const beat = () => { if (Date.now() - lastBeat > 4000) announceLive(); };

if (bc) {
  bc.onmessage = (e) => {
    const m = e.data || {};
    if (m.tab === TAB_ID) return;
    if (m.type === "ask") { if (LIVE_BUSY.includes(live.status)) announceLive(); return; }
    // Another tab is starting a recording: complete this one (it's kept, uploads and becomes notes as usual)
    if (m.type === "stop-request") {
      if (live.status === "recording" || live.status === "paused") {
        // The same patient in another tab: keep this one. The other tab gives up after 10 s and says it's recording elsewhere.
        if (m.patient && m.patient.id && live.patient && m.patient.id === live.patient.id) {
          recLog("stop-request-ignored-same-patient", { fromTab: m.tab });
          announceLive();
          return;
        }
        recLog("stop-request-from-other-tab", { by: m.patient && m.patient.name, fromTab: m.tab });
        const stopped = live.patient;
        completeRecording({ park: true, kind: "done" })
          .then(() => window.dispatchEvent(new CustomEvent("recording-taken-over", { detail: { stopped, by: m.patient || null } })))
          .catch((err) => console.error("Couldn't stop this recording for the new one:", err));
      }
      return;
    }
    if (m.type !== "live") return;
    if (m.status === "idle") { if (remote && remote.tab === m.tab) { remote = null; emit(); } return; }
    const changed = !remote || remote.recId !== m.recId || remote.status !== m.status;
    remote = { tab: m.tab, status: m.status, recId: m.recId, patient: m.patient, at: Date.now() };
    if (changed) emit();
  };
  try { bc.postMessage({ type: "ask", tab: TAB_ID }); } catch { /* not essential */ }
}
// A tab that crashed never says it stopped: forget it after 15 seconds of silence
// A tab that crashed never says it stopped. Background tabs (Chromebooks especially) send their heartbeat late,
// so the microphone lock decides: while another tab holds it, that recording is still going.
setInterval(async () => {
  if (!remote || Date.now() - remote.at < 15000) return;
  if (navigator.locks && navigator.locks.query && !held.has(MIC_LOCK)) {
    try {
      const s = await navigator.locks.query();
      if ((s.held || []).some((l) => l.name === MIC_LOCK)) { remote.at = Date.now(); return; }
    } catch { /* falls through */ }
  }
  remote = null;
  emit();
}, 5000);
window.addEventListener("pagehide", () => {
  if (bc && LIVE_BUSY.includes(live.status)) {
    try { bc.postMessage({ type: "live", tab: TAB_ID, status: "idle" }); } catch { /* closing */ }
  }
});

/* ===================== IndexedDB: crash-safe chunk storage ===================== */

const DB_NAME = "dermedica-recordings";
const CHUNKS = "chunks";
const META = "meta";

let dbPromise = null;   // one connection, reused (it used to open a new one every time)

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore(CHUNKS, { keyPath: ["recId", "seq"] });
      d.createObjectStore(META, { keyPath: "recId" });
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); dbPromise = null; };
      d.onclose = () => { dbPromise = null; };
      resolve(d);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

async function withStore(name, mode, fn) {
  const d = await openDb();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(name, mode);
    const req = fn(tx.objectStore(name));
    tx.oncomplete = () => resolve(req && "result" in req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const chunkRange = (recId) => IDBKeyRange.bound([recId, 0], [recId, Number.MAX_SAFE_INTEGER]);
const putChunk = (recId, seq, blob) => withStore(CHUNKS, "readwrite", (s) => s.put({ recId, seq, blob }));
const getChunks = (recId) => withStore(CHUNKS, "readonly", (s) => s.getAll(chunkRange(recId)));
const putMeta = (meta) => withStore(META, "readwrite", (s) => s.put(meta));
const getMeta = (recId) => withStore(META, "readonly", (s) => s.get(recId));
const getAllMeta = () => withStore(META, "readonly", (s) => s.getAll());

// The audio and its details go together, or not at all
async function deleteRecording(recId) {
  const d = await openDb();
  await new Promise((resolve, reject) => {
    const tx = d.transaction([CHUNKS, META], "readwrite");
    tx.objectStore(CHUNKS).delete(chunkRange(recId));
    tx.objectStore(META).delete(recId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
function metaFromLive() {
  return {
    recId: live.recId, patient: live.patient, staff: live.staff,
    startedAt: live.startedAt, mime: live.mime, elapsedMs: elapsed(),
    continuesId: live.continuesId || "", priorMs: live.priorMs || 0, separate: !!live.separate,
  };
}

/* ===================== Recordings still becoming notes (remembered across a refresh) ===================== */

/* ===================== Paused for another patient ("continues later") ===================== */
// A recording stopped because another patient's started is noted here (this device, today, the person logged in).
// Recording that patient again continues it: the new part carries continuesId, so it joins the same notes.
// Kept in localStorage, so every tab (the patient page and the Consultation tab) sees the same list.

const PARK_KEY = "dm-rec-parked-v1";
const REC_ID_RE = /^REC-[A-Z0-9-]{6,40}$/;
let lastUnparked = null;   // put back if the continuing recording is cancelled

function readParkedAll() {
  try {
    const v = JSON.parse(localStorage.getItem(PARK_KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function writeParkedAll(list) {
  try { localStorage.setItem(PARK_KEY, JSON.stringify(list.slice(-30))); } catch { /* not essential */ }
}
// This person's recordings today that can be resumed (both kinds)
function recentMine() {
  const me = myUid();
  const today = toDateKey();
  return readParkedAll().filter((p) => p && p.uid === me && p.day === today && p.patient && p.patient.id);
}
// Shown as paused with Continue: only recordings the microphone stopped.
// Older entries (no kind) were all completed, so they're hidden too.
function parkedMine() { return recentMine().filter((p) => p.kind === "mic"); }

// kind "mic": the microphone was lost, so it shows as paused with Continue.
// kind "done": completed because another patient started. Not shown anywhere; only remembered so Resume appointment
// can find it before the server has it (still uploading or being written).
function park(meta, kind = "mic") {
  const me = myUid();
  if (!me || !meta || !meta.patient) return;
  const today = toDateKey();
  const all = readParkedAll().filter((p) => p && p.day === today);   // yesterday's are tidied away
  const i = all.findIndex((p) => p.uid === me && p.patient && p.patient.id === meta.patient.id);
  const entry = {
    uid: me, day: today, patient: meta.patient, at: Date.now(), kind,
    recId: meta.continuesId || meta.recId,                      // the first part: the notes every part joins
    elapsedMs: (meta.priorMs || 0) + (meta.elapsedMs || 0),     // the whole appointment so far
  };
  if (i >= 0) all[i] = entry; else all.push(entry);
  writeParkedAll(all);
  emit();
}
// No longer paused: being recorded again, or hidden with ×. Returns what was there.
export function unpark(patientId) {
  const me = myUid();
  const all = readParkedAll();
  const hit = all.find((p) => p && p.uid === me && p.patient && p.patient.id === patientId);
  if (!hit) return null;
  writeParkedAll(all.filter((p) => p !== hit));
  emit();
  return hit;
}

window.addEventListener("storage", (e) => { if (e.key === PARK_KEY) emit(); });

// From this device: a paused recording, or this person's recordings of the patient today in this tab.
// pending: it may not be on the server yet (still uploading, or paused in the last 15 minutes)
function localContinuation(patientId) {
  const me = myUid();
  const today = toDateKey();
  const mine = [...jobs.values()].filter((j) => j.patient && j.patient.id === patientId
    && j.staff && j.staff.uid === me && j.startedAt && toDateKey(new Date(j.startedAt)) === today
    && ["uploading", "processing", "ready"].includes(j.status))
    .sort((a, b) => (a.at || 0) - (b.at || 0));
  const uploading = mine.some((j) => j.status === "uploading");
  const p = recentMine().find((x) => x.patient.id === patientId);
  if (p && REC_ID_RE.test(String(p.recId || ""))) {
    return { id: p.recId, ms: p.elapsedMs || 0, pending: uploading || Date.now() - (p.at || 0) < 15 * 60000 };
  }
  if (!mine.length) return null;
  return { id: mine[0].continuesId || mine[0].recId, ms: mine.reduce((t, j) => t + (j.elapsedMs || 0), 0), pending: uploading };
}

// What recording this patient again would continue, for the patient page and the bar.
// → { id, ms, time, edited, editedBy } · { none: true, reviewed } (the server found nothing to join) · null (couldn't check)
export async function checkContinuation(patient) {
  if (!patient || !patient.id) return null;
  const local = localContinuation(patient.id);
  let res = null;
  try { res = await callApi({ action: "recordingContinue", ids: [patient.id, patient.pttId].filter(Boolean) }); }
  catch (err) { console.warn("Continue check failed:", err); }
  const answered = !!(res && res.ok !== false && !res.problem);
  const t = answered ? res.target : null;
  if (t && REC_ID_RE.test(String(t.id || ""))) {
    return {
      id: t.id, ms: Math.max((Number(t.seconds) || 0) * 1000, local ? local.ms : 0),
      time: String(t.time || ""), edited: !!t.edited, editedBy: String(t.editedBy || ""),
    };
  }
  // Not on the server yet, or the server couldn't be asked: what's on this device
  if (local && (!answered || local.pending)) return { id: local.id, ms: local.ms, time: "", edited: false, editedBy: "" };
  if (answered) return { none: true, reviewed: !!res.reviewed };
  return null;
}

// Asked while the recording is already running (the microphone never waits). Keeps the join / separate switch up to date,
// and corrects what this device guessed. A recording someone chose to keep separate never joins by itself.
function lookupContinuation(patient, recId) {
  checkContinuation(patient).then((info) => {
    if (!info || live.recId !== recId) return;
    if (info.id) {
      live.offer = { id: info.id, ms: info.ms || 0, time: info.time || "" };
      if (live.separate) { emit(); return; }
      const same = info.id === live.continuesId;
      live.priorMs = same ? Math.max(live.priorMs || 0, info.ms || 0) : (info.ms || 0);
      live.continuesId = info.id;
    } else if (info.none) {
      live.offer = null;   // nothing to join (e.g. today's notes are signed off)
      if (!live.continuesId) { emit(); return; }
      live.continuesId = "";
      live.priorMs = 0;
    } else {
      return;
    }
    putMeta(metaFromLive()).catch(() => {});
    emit();
  }).catch(() => {});
}

// The switch on the Consultation tab and the recording bar: join the earlier notes, or make this one separate.
// Can be changed until Complete appointment (nothing is decided on the server until it's uploaded).
export function setJoin(join) {
  if (live.status !== "recording" && live.status !== "paused") return false;
  if (join) {
    if (!live.offer || !REC_ID_RE.test(String(live.offer.id || ""))) return false;
    live.continuesId = live.offer.id;
    live.priorMs = live.offer.ms || 0;
    live.separate = false;
  } else {
    live.continuesId = "";
    live.priorMs = 0;
    live.separate = true;
  }
  putMeta(metaFromLive()).catch(() => {});
  emit();
  return true;
}

const TRACK_KEY = "dm-rec-jobs-v1";
const DAY = 864e5;

function readTracked() {
  try {
    const v = JSON.parse(localStorage.getItem(TRACK_KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function saveTracked() {
  const me = myUid();
  if (!me) return;
  const mine = [...jobs.values()].filter((j) => ["processing", "failed", "ready"].includes(j.status))
    .map((j) => ({ recId: j.recId, patient: j.patient, staff: j.staff, elapsedMs: j.elapsedMs, at: j.at,
      startedAt: j.startedAt || "", continuesId: j.continuesId || "", priorMs: j.priorMs || 0,
      merged: !!j.merged, announced: !!j.announced, uid: me }));
  // Someone else's on a shared iPad are kept (for a day)
  const others = readTracked().filter((t) => t.uid !== me && Date.now() - (t.at || 0) < DAY);
  try { localStorage.setItem(TRACK_KEY, JSON.stringify([...others, ...mine].slice(-40))); } catch { /* not essential */ }
}

/* ===================== Jobs ===================== */

function addJob(meta, status) {
  jobs.set(meta.recId, {
    recId: meta.recId, patient: meta.patient || null, staff: meta.staff || null, elapsedMs: meta.elapsedMs || 0,
    startedAt: meta.startedAt || "", at: meta.at || Date.now(), status, stage: "", progress: 0, error: "",
    transcriptId: "", merged: !!meta.merged, announced: !!meta.announced,
    continuesId: meta.continuesId || "", priorMs: meta.priorMs || 0,
  });
}

function setJob(recId, patch) {
  const j = jobs.get(recId);
  if (!j) return;
  const statusChanged = patch.status && patch.status !== j.status;
  Object.assign(j, patch);
  if (statusChanged) saveTracked();
  emit();
}

/* ===================== Helpers ===================== */

function pickMime() {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return options.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
}

async function acquireWakeLock() {
  try { if ("wakeLock" in navigator) wakeLock = await navigator.wakeLock.request("screen"); } catch { /* not critical */ }
}

function releaseWakeLock() {
  try { if (wakeLock) wakeLock.release(); } catch { /* ignore */ }
  wakeLock = null;
}

function stopStream() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}

function startTick() {
  clearInterval(tickTimer);
  tickTimer = setInterval(() => {
    beat();   // other tabs know this one is still recording (paused too)
    if (live.status !== "recording") return;
    emit();
    if (Date.now() - lastMetaSave > 10_000) {
      lastMetaSave = Date.now();
      putMeta(metaFromLive()).catch(() => {});
    }
  }, 1000);
}

function stopTick() {
  clearInterval(tickTimer);
  tickTimer = null;
}

function resetLive() {
  Object.assign(live, IDLE);
  emit();
}

// Waits for the recorder to flush its last chunk and for all chunk saves to finish
async function stopRecorder() {
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    await new Promise((resolve) => {
      mediaRecorder.addEventListener("stop", resolve, { once: true });
      mediaRecorder.stop();
    });
  }
  await Promise.allSettled([...pendingWrites]);
  mediaRecorder = null;
  stopStream();
  releaseWakeLock();
  stopTick();
}

/* ===================== The live recording ===================== */
// takeOver: a recording already running (here or in another tab) is paused for later, then this one starts.
// continuesId / priorMs: the earlier recording this one joins (found here if not given).
// → { recId, stopped, continues } where stopped is the patient whose recording was paused (or null).
// pinned: the rest of an appointment already under way (microphone back, or Continue recording): it joins exactly
// continuesId, the server isn't asked, and there's no join / separate switch
export async function startRecording(patient, staff, { takeOver = false, continuesId = "", priorMs = 0, separate = false, offer = null, pinned = false } = {}) {
  let stopped = null;
  if (isRecorderBusy()) {
    if (!takeOver || live.status === "stopping") {
      throw new Error(`The recording for ${live.patient ? live.patient.name : "another patient"} is still going. Complete or cancel it first.`);
    }
    stopped = live.patient;
    await completeRecording({ park: true, kind: "done" });   // completed: uploads and becomes notes. Resume appointment can join it later
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new Error("This browser can't record audio. Please use Chrome, Edge or Safari.");
  }

  if (!(await holdLock(MIC_LOCK))) {
    if (takeOver) {
      // Ask the tab that's recording to pause it, then wait (up to 10 seconds) for the microphone
      stopped = (remote && remote.patient) || stopped || { name: "the other patient" };
      try { if (bc) bc.postMessage({ type: "stop-request", tab: TAB_ID, patient: { id: patient.id, name: patient.name } }); } catch { /* no channel */ }
      for (let i = 0; i < 40 && !(await holdLock(MIC_LOCK)); i++) await new Promise((r) => setTimeout(r, 250));
    }
    if (!held.has(MIC_LOCK)) {
      const busyErr = new Error(`A recording${remote && remote.patient ? ` for ${remote.patient.name}` : ""} is running in another tab. Complete or cancel it there first.`);
      busyErr.code = "BUSY_ELSEWHERE";
      throw busyErr;
    }
  }
  const mime = pickMime();
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    mediaRecorder = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
  } catch (err) {
    stopStream();
    dropLock(MIC_LOCK);
    throw err;
  }

  const recId = `REC-${toDateKey().replace(/-/g, "")}-${Date.now().toString(36).toUpperCase()}`;
  // Continuing this patient's recording from earlier today: the new part joins the same notes
  // Chose to continue: that recording. Chose a new appointment: none. Neither given (older callers): this device's guess.
  const cont = REC_ID_RE.test(String(continuesId || "")) ? { id: String(continuesId), ms: Number(priorMs) || 0 }
    : separate ? null : localContinuation(patient.id);
  const off = pinned ? null : offer && REC_ID_RE.test(String(offer.id || ""))
    ? { id: String(offer.id), ms: Number(offer.ms) || 0, time: String(offer.time || "") }
    : cont ? { id: cont.id, ms: cont.ms, time: "" } : null;
  Object.assign(live, {
    status: "recording", recId,
    patient: { id: patient.id, pttId: patient.pttId || "", name: patient.name },
    staff: { uid: staff.uid, name: staff.name },
    elapsedMs: 0, startedAt: new Date().toISOString(),
    mime: mediaRecorder.mimeType || mime || "audio/webm",
    continuesId: cont ? cont.id : "", priorMs: cont ? cont.ms : 0,
    separate: !cont && !!separate, offer: off,
  });
  lastUnparked = unpark(patient.id);   // it's being recorded again, so it's no longer paused
  chunkSeq = 0;
  await holdLock(recLock(recId));   // this tab looks after this recording until it's uploaded
  await putMeta(metaFromLive());

  // Every chunk is saved to the device as it arrives
  mediaRecorder.ondataavailable = (e) => {
    if (!e.data || !e.data.size) return;
    const p = putChunk(recId, chunkSeq++, e.data).catch((err) => console.error("Chunk save failed:", err));
    pendingWrites.add(p);
    p.finally(() => pendingWrites.delete(p));
  };

  // Microphone unplugged / permission revoked: save what we have
    stream.getAudioTracks().forEach((t) => {
    t.onended = () => {
      if (live.status !== "recording" && live.status !== "paused") return;
      recLog("mic-ended", { label: t.label });
      recoverMic();
    };
    t.onmute = () => recLog("mic-muted", { label: t.label });
    t.onunmute = () => recLog("mic-unmuted", { label: t.label });
  });
  mediaRecorder.onerror = (e) => recLog("recorder-error", { error: String((e && e.error && (e.error.name + ": " + e.error.message)) || e) });

  mediaRecorder.start(5000); // a chunk every 5 seconds
  runStart = performance.now();
  lastMetaSave = Date.now();
  acquireWakeLock();
  startTick();
  emit();
  if (!pinned) lookupContinuation(patient, recId);   // checks with the server even when this device found one
  return { recId, stopped, continues: cont ? cont.id : "" };
}

// The microphone dropped (Chromebook asleep, lid closed, headset unplugged): this part is saved and uploads,
// then a new part starts that joins the same notes. If the microphone can't come back, it's left paused to Continue.
let micRecovering = false;
async function recoverMic() {
  if (micRecovering) return;
  micRecovering = true;
  setBusy("mic-recover", true);   // "Update everyone's portal" waits while the microphone comes back
  const patient = live.patient;
  const who = live.staff;
  const wasPaused = live.status === "paused";
  const contId = live.continuesId || live.recId;
  const prior = (live.priorMs || 0) + elapsed();
  try {
    await completeRecording({ park: true });
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
      try {
        await startRecording(patient, who, { continuesId: contId, priorMs: prior, pinned: true });
        if (wasPaused) pauseRecording();
        recLog("mic-recovered", { attempt: i + 1 });
        window.dispatchEvent(new CustomEvent("recording-mic-recovered", { detail: { patient } }));
        return;
      } catch (e) {
        recLog("mic-recover-failed", { attempt: i + 1, error: String((e && e.name) || e) });
      }
    }
    window.dispatchEvent(new CustomEvent("recording-stopped-itself", { detail: { reason: "mic-ended", patient } }));
  } finally {
    micRecovering = false;
    setBusy("mic-recover", false);
  }
}
export const isRecoveringMic = () => micRecovering;

// The microphone itself: muted while paused, so nothing is captured even where the browser can't pause its recorder
function micOn(on) {
  if (stream) stream.getAudioTracks().forEach((t) => { t.enabled = on; });
}

export function pauseRecording() {
  if (live.status !== "recording") return;
  micOn(false);
  try {
    if (mediaRecorder && mediaRecorder.state === "recording") mediaRecorder.pause();
  } catch (err) {
    console.warn("This browser couldn't pause its recorder. The microphone is muted instead:", err);
  }
  live.elapsedMs += performance.now() - runStart;
  live.status = "paused";
  putMeta(metaFromLive()).catch(() => {});
  emit();
}

export function resumeRecording() {
  if (live.status !== "paused") return;
  micOn(true);
  try {
    if (mediaRecorder && mediaRecorder.state === "paused") mediaRecorder.resume();
  } catch (err) {
    console.warn("This browser couldn't resume its recorder. The microphone is on again:", err);
  }
  runStart = performance.now();
  live.status = "recording";
  emit();
}
// Saves the last seconds, frees the microphone, and sends the recording on in the background.
// park: stopped for another patient, so it shows as paused and can be continued
export async function completeRecording({ park: parkIt = false, kind = "mic" } = {}) {
  if (live.status !== "recording" && live.status !== "paused") return;
  recLog(parkIt ? `complete-${kind}` : "complete", { elapsedMs: Math.round(elapsed()) });
  if (live.status === "recording") live.elapsedMs += performance.now() - runStart;
  live.status = "stopping";
  emit();

  await stopRecorder();
  const meta = metaFromLive();
  if (parkIt) park(meta, kind);   // noted BEFORE the microphone is free, so the tab taking over always sees it
  dropLock(MIC_LOCK);          // the microphone is free; the recording itself stays this tab's until uploaded
  await putMeta(meta).catch(() => {});
  lastUnparked = null;
  resetLive();                 // ready for the next patient straight away
  addJob(meta, "uploading");
  emit();
  runUpload(meta.recId);       // not awaited: it carries on in the background
}
export async function cancelRecording() {
  if (live.status !== "recording" && live.status !== "paused") return;
  const id = live.recId;
  await stopRecorder();
  await deleteRecording(id).catch(() => {});
  dropLock(MIC_LOCK);
  dropLock(recLock(id));
  // Cancelled while continuing: the earlier recording is paused again, ready to continue
  if (lastUnparked) { writeParkedAll(readParkedAll().concat([lastUnparked])); lastUnparked = null; }
  resetLive();
}

// On logout: stop the mic and any uploads, but KEEP the audio on the device for upload at the next login
export async function suspendRecorder() {
  if (live.status === "recording" || live.status === "paused") {
    recLog("suspended (logout / auth change)", { elapsedMs: Math.round(elapsed()) });
    if (live.status === "recording") live.elapsedMs += performance.now() - runStart;
    await stopRecorder();
    await putMeta(metaFromLive()).catch(() => {});
  }
  uploads.forEach((task) => { try { if (task) task.cancel(); } catch { /* already finished */ } });
  uploads.clear();
  watchers.forEach((stop) => stop());
  watchers.clear();
  jobs.clear();
  checkedFor = "";
  dropAllLocks();
  resetLive();
}

/* ===================== Upload (background) ===================== */

// Recovered or failed uploads: send now
export function uploadNow(recId) {
  const j = jobs.get(recId);
  if (j && ["recovered", "error"].includes(j.status)) runUpload(recId);
}
// Is this recording already on the server? (The device copy wasn't cleared last time.)
// → "ready" | "deleted" | the job's status | null (not there, or couldn't check)
async function serverCopy(recId) {
  try {
    const job = await getDoc(doc(db, "recording_jobs", recId));
    if (job.exists()) return String(job.data().status || "uploaded");
  } catch (err) { console.warn("Recording job not checked:", err); }
  try {
    const tr = await getDoc(doc(db, "appointment_transcripts", recId));
    if (tr.exists()) return "ready";
  } catch (err) { console.warn("Transcript not checked:", err); }
  try {
    const del = await getDoc(doc(db, "deleted_records", recId));
    if (del.exists()) return "deleted";   // deleted by staff: never upload it again
  } catch { /* not readable here: fine */ }
  return null;
}

// Already uploaded: clear the device copy, and either drop the chip or follow its notes
async function settleUploaded(recId, status) {
  await deleteRecording(recId).catch((err) => console.warn("Device copy not cleared:", err));
  dropLock(recLock(recId));
  uploads.delete(recId);
  if (!jobs.has(recId)) return;
  if (status === "ready" || status === "deleted") {
    stopWatching(recId);
    jobs.delete(recId);
    saveTracked();
    emit();
    return;
  }
  setJob(recId, { status: "processing", stage: status, progress: 1, error: "" });
  watchJob(recId);
}
async function runUpload(recId) {
  if (!jobs.has(recId) || uploads.has(recId)) return;
  uploads.set(recId, null);   // claims it straight away, so this tab doesn't start it twice
  if (!(await holdLock(recLock(recId)))) {   // another tab is recording or uploading it
    uploads.delete(recId);
    jobs.delete(recId);
    saveTracked();
    emit();
    return;
  }
  setJob(recId, { status: "uploading", progress: 0, error: "" });
  const already = await serverCopy(recId);
  if (already) { await settleUploaded(recId, already); return; }
  if (!jobs.has(recId)) { uploads.delete(recId); return; }   // logged out while checking
  try {
    const meta = await getMeta(recId);
    if (!meta) throw new Error("This recording isn't on this device any more.");
    const chunks = await getChunks(recId);
    if (!chunks.length) throw new Error("No audio was captured. Check the microphone and try again.");

    const baseType = String(meta.mime || "audio/webm").split(";")[0];
    const blob = new Blob(chunks.map((c) => c.blob), { type: baseType });
    const ext = baseType.includes("mp4") ? "m4a" : baseType.includes("ogg") ? "ogg" : "webm";
    const patientKey = String(meta.patient.pttId || meta.patient.id).replace(/[/#[\]]/g, "_");
    const path = `appointment_audio/${patientKey}/${recId}.${ext}`;

    await new Promise((resolve, reject) => {
      const task = uploadBytesResumable(ref(storage, path), blob, {
        contentType: baseType,
        customMetadata: { recordingId: recId, patientId: patientKey },
      });
      uploads.set(recId, task);
      task.on("state_changed",
        (snap) => {
          const j = jobs.get(recId);
          if (!j) return;
          j.progress = snap.totalBytes ? snap.bytesTransferred / snap.totalBytes : 0;
          emit();
        },
        reject,
        resolve);
    });
    uploads.delete(recId);
    if (!jobs.has(recId)) return;   // logged out mid-upload: it goes again at the next login

    await setDoc(doc(db, "recording_jobs", recId), {
      recordingId: recId,
      status: "uploaded",
      audioPath: path,
      mimeType: baseType,
      sizeBytes: blob.size,
      durationSec: Math.round((meta.elapsedMs || 0) / 1000),
      patientId: meta.patient.pttId || "",
      patientDocId: meta.patient.id || "",
      patientName: meta.patient.name || "",
      staffName: (meta.staff && meta.staff.name) || "",
      createdByUid: myUid(),
      startedAt: meta.startedAt,
      continuesId: REC_ID_RE.test(String(meta.continuesId || "")) ? meta.continuesId : "",
      separate: meta.separate === true,   // Apps Script never joins it to earlier notes
      consent: true,
      createdAt: serverTimestamp(),
    });

    await deleteRecording(recId); // the device copy is no longer needed
    dropLock(recLock(recId));
    startProcessing(recId);
  } catch (err) {
    uploads.delete(recId);
    if (!jobs.has(recId) || (err && err.code === "storage/canceled")) return;
    // Refused because it's already there (e.g. another tab finished it first): not a failure
    const already = await serverCopy(recId);
    if (already) { await settleUploaded(recId, already); return; }
    console.error("Recording upload failed:", err);
    setJob(recId, {
      status: "error",
      error: err.code === "storage/unauthorized" || err.code === "permission-denied"
        ? "Upload was blocked. Make sure you're logged in, then try again."
        : (err.message || "Upload failed. Check your connection and try again."),
    });
  }
}

/* ===================== Processing (Deepgram → Gemini, in Apps Script) ===================== */

function stopWatching(recId) {
  const stop = watchers.get(recId);
  if (stop) { stop(); watchers.delete(recId); }
}

// Live progress from the server via the recording_jobs document
function watchJob(recId) {
  stopWatching(recId);
  watchers.set(recId, onSnapshot(doc(db, "recording_jobs", recId), (snap) => {
    if (!jobs.has(recId)) { stopWatching(recId); return; }
    // The recording was deleted on the server: its chip goes too (but not just because the iPad is offline)
    if (!snap.exists()) { if (!snap.metadata.fromCache) dismissJob(recId); return; }
    const job = snap.data();
    if (job.status === "ready") {
      stopWatching(recId);
      setJob(recId, { status: "ready", transcriptId: job.transcriptId || recId, merged: !!job.mergedInto, error: "" });
    } else if (job.status === "failed") {
      setJob(recId, { status: "failed", error: job.error || "Processing failed." });
    } else {
      setJob(recId, { status: "processing", stage: job.status });
    }
  }, (err) => console.warn("Watching the recording job failed:", err)));
}

// Step 1 (transcribe) and step 2 (write notes) run as separate server calls
async function kickProcessing(recId, round = 0) {
  try {
    const res = await callApi({ action: "processRecording", recordingId: recId });
    if (res && res.next && round < 3 && jobs.has(recId)) kickProcessing(recId, round + 1);
  } catch (err) {
    console.warn("Process request didn't complete (the 5-minute sweeper will continue it):", err);
  }
}

function startProcessing(recId) {
  setJob(recId, { status: "processing", stage: "uploaded", error: "", progress: 1 });
  watchJob(recId);
  kickProcessing(recId);
}

export function retryProcessing(recId) {
  const j = jobs.get(recId);
  if (j && j.status === "failed") startProcessing(recId);
}

/* ===================== Tidying the list ===================== */

// Hides a recording that's safely uploaded (its notes still finish on the server)
export function dismissJob(recId) {
  const j = jobs.get(recId);
  if (!j || ["uploading", "recovered", "error"].includes(j.status)) return;   // audio not safe yet: Discard instead
  stopWatching(recId);
  jobs.delete(recId);
  saveTracked();
  emit();
}

// Deletes a recording that's only on this device
export async function discardJob(recId) {
  const j = jobs.get(recId);
  if (!j || !["recovered", "error"].includes(j.status)) return;
  await deleteRecording(recId).catch(() => {});
  dropLock(recLock(recId));
  jobs.delete(recId);
  emit();
}

// The notes panel has been shown for this one (so it doesn't slide out again after a refresh)
export function markAnnounced(recId) {
  const j = jobs.get(recId);
  if (!j || j.announced) return;
  j.announced = true;
  saveTracked();
}

/* ===================== After a crash / closed tab / logout ===================== */

export async function checkForUnfinished() {
  const me = myUid();
  if (!me || checkedFor === me) return;
  checkedFor = me;

  // 1. Audio still on this device (never uploaded). Your own goes straight up; anyone else's waits for a tap.
  try {
    const metas = await getAllMeta();
    for (const m of metas) {
      if (!m || !m.recId || m.recId === live.recId || jobs.has(m.recId)) continue;
      // Still being recorded or uploaded in another tab: not ours to pick up
      if (!(await holdLock(recLock(m.recId)))) continue;
      addJob({ ...m, at: Date.parse(m.startedAt) || Date.now() }, "recovered");
      if (m.staff && m.staff.uid === me) runUpload(m.recId);
      // On the server already: forget the device copy (their notes are theirs to review)
      else serverCopy(m.recId).then((s) => { if (s) settleUploaded(m.recId, "ready"); });
    }
  } catch (err) {
    console.warn("Recording recovery check failed:", err);
  }

  // 2. Uploaded, and still being turned into notes when the page was closed
  readTracked()
    .filter((t) => t.uid === me && Date.now() - (t.at || 0) < DAY && t.recId && !jobs.has(t.recId))
    .forEach((t) => {
      addJob(t, "processing");
      watchJob(t.recId);
    });
  emit();
}

/* ===================== Safety nets ===================== */

window.addEventListener("beforeunload", (e) => {
  if (isRecorderBusy() || hasPendingUploads()) {
    e.preventDefault();
    e.returnValue = ""; // browser shows "Leave site?"
  }
});

window.addEventListener("pagehide", () => { if (isRecorderBusy()) recLog("pagehide-while-recording"); });
document.addEventListener("visibilitychange", () => {
  if (isRecorderBusy()) recLog(document.hidden ? "tab-hidden" : "tab-visible");
  if (document.visibilityState === "visible" && (live.status === "recording" || live.status === "paused")) {
    acquireWakeLock(); // wake lock is dropped when the tab is hidden
  }
});
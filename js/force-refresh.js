// "Update everyone's portal": an admin asks every open portal to refresh (app_settings/refresh → { id, at, by }).
// Each portal waits until it's safe (no recording, no form handed to a patient, not typing, no dialog open),
// shows a short countdown, then re-downloads the portal's files and reloads (like Ctrl+Shift+R).
import { db, auth } from "./firebase-config.js";
import { doc, onSnapshot, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { freshReload } from "./fresh-reload.js";

const COUNTDOWN = 15;                 // seconds
const SNOOZE = 5 * 60 * 1000;
const MAX_SNOOZES = 2;
const TYPING = 60 * 1000;             // typed in the last minute (while in a text box): wait
const SPREAD = 3 * 60 * 1000;         // each device picks its own moment in the next 3 minutes, so they don't all hit GitHub at once

/* ---------- Is anything going on that a refresh would lose? ---------- */
// Recordings: every recorder started anywhere in the portal is tracked (this file loads first)
const recorders = new Set();
if (window.MediaRecorder && !MediaRecorder.prototype.__dmTracked) {
  const start = MediaRecorder.prototype.start;
  MediaRecorder.prototype.start = function (...a) { recorders.add(this); return start.apply(this, a); };
  MediaRecorder.prototype.__dmTracked = true;
}
// The microphone: any mic opened by the portal and not yet closed
const mics = new Set();
const md = navigator.mediaDevices;
if (md && md.getUserMedia && !md.__dmTracked) {
  const gum = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    const s = await gum(c);
    s.getAudioTracks().forEach((t) => mics.add(t));
    return s;
  };
  md.__dmTracked = true;
}
const isRecording = () => {
  for (const r of recorders) { if (r.state === "inactive") recorders.delete(r); }
  for (const t of mics) { if (t.readyState === "ended") mics.delete(t); }
  return recorders.size > 0 || mics.size > 0;
};

// Anything else can say "not now": setBusy("my-key", true) … setBusy("my-key", false)
const busyKeys = new Set();
export function setBusy(key, on) { if (on) busyKeys.add(key); else busyKeys.delete(key); }

let lastActivity = 0;
["keydown", "input"].forEach((e) => window.addEventListener(e, () => { lastActivity = Date.now(); }, { capture: true, passive: true }));

function blocker() {
  if (isRecording()) return "recording";
  if (document.body.classList.contains("ff-handing")) return "handover";
  if (busyKeys.size) return "busy";
  if (document.querySelector("dialog[open]")) return "dialog";
  const a = document.activeElement;
  if (a && a.matches("input, textarea, select, [contenteditable='true']") && Date.now() - lastActivity < TYPING) return "typing";
  return "";
}

/* ---------- Waiting, the countdown, and the refresh ---------- */
let pending = null;        // the request being acted on
let seenId = null;         // the request already handled by this page
let countdown = null;
let snoozeUntil = 0;
let snoozes = 0;
let reloading = false;
let loop = null;
let bar = null;
// The last request this computer refreshed for, kept across reloads, so one request can never refresh it twice
const DONE_KEY = "dm-refresh-done";
const doneId = () => { try { return localStorage.getItem(DONE_KEY) || ""; } catch { return ""; } };
const markDone = (id) => { try { if (id) localStorage.setItem(DONE_KEY, id); } catch { /* private mode */ } };

function showBar(kind) {
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "fr-bar";
    bar.setAttribute("role", "status");
    bar.addEventListener("click", (e) => {
      const b = e.target.closest("[data-fr]");
      if (!b) return;
      if (b.dataset.fr === "now") hardReload();
      else { snoozes += 1; snoozeUntil = Date.now() + SNOOZE; countdown = null; hideBar(); }
    });
    document.body.appendChild(bar);
  }
  if (bar.dataset.kind !== kind) {
    bar.dataset.kind = kind;
    bar.innerHTML = kind === "wait"
      ? "<span>The portal has been updated. It'll refresh after your recording finishes.</span>"
      : `<span>The portal has been updated. Refreshing in <b data-role="n"></b>s…</span>
         <button type="button" class="fr-btn is-primary" data-fr="now">Refresh now</button>
         ${snoozes < MAX_SNOOZES ? '<button type="button" class="fr-btn" data-fr="later">Not yet</button>' : ""}`;
  }
  const n = bar.querySelector('[data-role="n"]');
  if (n) n.textContent = String(countdown);
  bar.hidden = false;
}
function hideBar() { if (bar) { bar.hidden = true; bar.dataset.kind = ""; } }

function step() {
  if (!pending || reloading) return;
  if (Date.now() < snoozeUntil) return;
  if (Date.now() < pending.startAt) return;   // this device's moment hasn't come yet
  const why = blocker();
  if (why) {
    countdown = null;
    if (why === "recording") showBar("wait"); else hideBar();   // never shown to a patient
    return;
  }
  if (document.hidden) { hardReload(); return; }               // nobody's looking: refresh now
  countdown = countdown === null ? COUNTDOWN : countdown - 1;
  if (countdown <= 0) { hardReload(); return; }
  showBar("count");
}

// Re-downloads the portal's own files (skipping the browser's saved copies), then reloads
async function hardReload() {
  if (reloading) return;
  reloading = true;
  if (pending) markDone(pending.id);
  // Nobody looking at this tab: wait up to a minute at random, so the whole clinic doesn't refresh at once.
  // Back on the tab by then (or busy again): the usual countdown instead of a refresh without warning.
  if (document.hidden) {
    await new Promise((r) => setTimeout(r, Math.random() * 60000));
    if (!document.hidden || blocker()) { reloading = false; countdown = null; return; }
  }
  if (bar) bar.innerHTML = "<span>Refreshing…</span>";
  const went = await freshReload([], { jitterMs: 0 });
  if (!went) console.warn("Refresh postponed: the website is busy. Trying again in 5 minutes.");
  // Still here (e.g. "Leave site?" was cancelled): try again in 5 minutes
  setTimeout(() => { reloading = false; countdown = null; snoozeUntil = Date.now() + SNOOZE; hideBar(); }, 3000);
}


/* ---------- Listening for the request ---------- */
let unsub = null;
onAuthStateChanged(auth, (u) => {
  if (unsub) { unsub(); unsub = null; }
  if (!u) return;
  let first = true;
  unsub = onSnapshot(doc(db, "app_settings", "refresh"), { includeMetadataChanges: true }, (s) => {
    if (s.metadata.fromCache) return;   // only the server's copy: the one saved on this computer can be out of date
    const x = s.exists() ? s.data() : null;
    const id = x && typeof x.id === "string" ? x.id : "";
    // The request already there when this page opened is old news, and so is one this computer already refreshed for
    if (first) { first = false; seenId = id; return; }
    if (!id || id === seenId || id === doneId()) return;
    seenId = id;
    // Sent to some people only (Chat → Refresh their portal): everyone else ignores it
    const uids = Array.isArray(x.uids) ? x.uids.map(String) : [];
    if (uids.length && !uids.includes(u.uid)) return;
    pending = { id, by: String(x.by || ""), startAt: Date.now() + Math.random() * SPREAD };
    countdown = null;
    snoozes = 0;
    snoozeUntil = 0;
    clearInterval(loop);
    loop = setInterval(step, 1000);
    step();
  }, (err) => console.warn("Refresh signal not loaded:", err));
});

/* ---------- Admins: ask everyone to refresh ---------- */
// uids: only these people's portals (empty: everyone's)
export async function requestRefresh(staff, uids = []) {
  const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  seenId = id;   // not this tab: you've just pushed, refresh yourself with Ctrl+Shift+R
  await setDoc(doc(db, "app_settings", "refresh"), {
    id, at: serverTimestamp(), by: String((staff && staff.name) || "").slice(0, 120),
    uids: (Array.isArray(uids) ? uids : []).map(String).filter(Boolean).slice(0, 40),
  });
}
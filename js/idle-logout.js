// idle-logout.js — logs the portal out after a set time with nobody using it, and after a set number of hours
// whatever happens. Admins set both in System configuration → Log-out times (session_settings/main);
// changes reach every open portal straight away. Started and stopped by app.js.
import { db } from "./firebase-config.js";
import { doc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { logout } from "./auth.js";
import { isRecorderBusy, hasPendingUploads } from "./recorder.js";
import { hasUnsavedNotes } from "./soap-panel.js";

const DEFAULT_IDLE = 30;          // minutes, until an Admin saves the settings
const DEFAULT_HOURS = 12;         // the server's login pass lasts 12 hours, so this is also the most allowed
const WARN_IDLE = 60 * 1000;      // "Still there?" shows this long before the idle log-out
const WARN_MAX = 5 * 60 * 1000;   // the banner shows this long before the hour limit
const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "scroll", "mousemove"];
const CH = typeof BroadcastChannel === "function" ? new BroadcastChannel("dermedica-portal-idle") : null;

let on = false;
let uid = "";
let unsub = null;
let timer = null;
let lastActive = Date.now();
let lastSent = 0;
let lastBusySent = 0;
let busyElsewhere = 0;   // another tab is recording or uploading until about then
let settings = {};
let cfg = { idleMin: DEFAULT_IDLE, hours: DEFAULT_HOURS };
let reason = "";
let reasonAt = 0;
let box = null;
let banner = null;
let pingedAt = 0;   // when this tab asked the others "is anyone using the portal?" before an idle log-out

const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const busyHere = () => { try { return isRecorderBusy() || hasPendingUploads(); } catch { return false; } };
const notesAtRisk = () => { try { return hasUnsavedNotes(); } catch { return false; } };

// Someone used the portal (here, or in another tab)
function mark(at, share = true, force = false) {
  if (at > lastActive) lastActive = at;
  if (share && CH && (force || at - lastSent > 15000)) { lastSent = at; CH.postMessage({ t: "active", at }); }
}
function shareBusy(now) {
  if (CH && now - lastBusySent > 15000) { lastBusySent = now; CH.postMessage({ t: "busy", at: now }); }
}

if (CH) {
  CH.addEventListener("message", (e) => {
    const m = e.data || {};
    if (m.t === "reason") { reason = String(m.text || ""); reasonAt = Date.now(); return; }
    if (!on) return;
    if (m.t === "active") mark(Number(m.at) || 0, false);
    else if (m.t === "busy") { busyElsewhere = Math.max(busyElsewhere, (Number(m.at) || 0) + 75000); mark(Number(m.at) || 0, false); }
    else if (m.t === "ping") CH.postMessage({ t: "active", at: lastActive });
  });
}

const onAct = (e) => {
  if (!on || (box && box.contains(e.target))) return;   // the "Still there?" buttons do their own thing
  mark(Date.now());
  if (box) check();
};
// Coming back to the tab isn't use by itself: after a long gap the portal logs out first
const onVis = () => { if (document.visibilityState === "visible") check(); };

function apply() {
  const p = (settings.people && settings.people[uid]) || {};
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : null);
  const idle = num(p.idleMinutes) ?? num(settings.idleMinutes) ?? DEFAULT_IDLE;
  const hours = num(p.maxHours) ?? num(settings.maxHours) ?? DEFAULT_HOURS;
  cfg = { idleMin: Math.max(0, Math.min(480, idle)), hours: Math.max(1, Math.min(DEFAULT_HOURS, hours)) };
  hideWarn();   // shown again with the new times at the next check if still needed
}

function check() {
  if (!on) return;
  const now = Date.now();
  const here = busyHere();
  if (here) { mark(now); shareBusy(now); }
  const busy = here || now < busyElsewhere;

  // 1. The hour limit, counted from the PIN login (shared by every tab of that login)
  const loginAt = Number(sessionStorage.getItem("loginAt")) || now;
  const left = loginAt + cfg.hours * 3600000 - now;
  if (left <= 0 && !busy) {
    out(`You were logged out after ${plural(cfg.hours, "hour")}, the longest a login lasts. Log in again with your PIN.`);
    return;
  }
  if (left <= WARN_MAX) {
    showBanner(busy
      ? `You've ${left > 0 ? "nearly reached" : "reached"} the ${plural(cfg.hours, "hour")} limit. The portal logs out once the recording has finished uploading.`
      : `For security, the portal logs out in ${mmss(left)} (the ${plural(cfg.hours, "hour")} limit). Save what you're working on.`, !busy);
  } else hideBanner();

  // 2. Nobody using it
  if (!cfg.idleMin || busy) { pingedAt = 0; hideWarn(); return; }
  const idleMs = cfg.idleMin * 60000, idle = now - lastActive;
  if (idle >= idleMs) {
    // Check first that no other portal tab is in use. A tab that was asleep in the background may not have
    // heard from the others yet. A tab in use answers with when it was last used, which cancels this.
    if (CH && !pingedAt) { pingedAt = now; CH.postMessage({ t: "ping" }); return; }
    if (CH && now - pingedAt < 2000) return;
    pingedAt = 0;
    out(`You were logged out after ${cfg.idleMin} minutes without use, to keep patient information private.`);
    return;
  }
  pingedAt = 0;
  if (idle >= idleMs - WARN_IDLE) showWarn(idleMs - idle); else hideWarn();
}

function out(msg) {
  if (!on) return;
  reason = msg; reasonAt = Date.now();
  if (msg && CH) CH.postMessage({ t: "reason", text: msg });
  stopIdleLogout();
  logout();   // every other portal tab logs out too (auth.js)
}

function showWarn(ms) {
  if (!box) {
    injectCss();
    if (CH) CH.postMessage({ t: "ping" });   // a tab someone is using answers straight away
    box = document.createElement("div");
    box.className = "il-back";
    box.innerHTML = `<div class="il-card" role="alertdialog" aria-modal="true" aria-labelledby="il-t" aria-describedby="il-d">
      <h2 id="il-t">Still there?</h2>
      <p id="il-d">For privacy, the portal logs out after ${cfg.idleMin} minutes without use.</p>
      <p class="il-count">Logging out in <b data-il-left></b></p>
      ${notesAtRisk() ? `<p class="il-risk">You have unsaved clinical notes. They'll be lost if the portal logs out.</p>` : ""}
      <div class="il-acts">
        <button type="button" class="il-btn" data-il-out>Log out now</button>
        <button type="button" class="il-btn is-main" data-il-stay>I'm still here</button></div></div>`;
    box.addEventListener("click", (e) => {
      if (e.target.closest("[data-il-stay]")) { mark(Date.now(), true, true); hideWarn(); }
      else if (e.target.closest("[data-il-out]")) out("");
    });
    document.body.appendChild(box);
    box.querySelector("[data-il-stay]").focus({ preventScroll: true });
  }
  box.querySelector("[data-il-left]").textContent = mmss(ms);
}
function hideWarn() { if (box) { box.remove(); box = null; } }

function showBanner(text, canOut) {
  injectCss();
  if (!banner) {
    banner = document.createElement("div");
    banner.className = "il-ban";
    banner.innerHTML = `<span data-il-bt></span><button type="button" class="il-btn" data-il-bout>Log out now</button>`;
    banner.addEventListener("click", (e) => { if (e.target.closest("[data-il-bout]")) out(""); });
    document.body.appendChild(banner);
  }
  banner.querySelector("[data-il-bt]").textContent = text;
  banner.querySelector("[data-il-bout]").hidden = !canOut;
}
function hideBanner() { if (banner) { banner.remove(); banner = null; } }

export function startIdleLogout(staff) {
  stopIdleLogout();
  if (!staff || !staff.uid) return;
  on = true;
  uid = staff.uid;
  lastActive = Date.now();
  pingedAt = 0;
  mark(lastActive, true, true);   // opening a tab is use: the other tabs reset their idle time too
  if (!Number(sessionStorage.getItem("loginAt"))) sessionStorage.setItem("loginAt", String(Date.now()));
  ACTIVITY.forEach((ev) => document.addEventListener(ev, onAct, { capture: true, passive: true }));
  document.addEventListener("visibilitychange", onVis);
  timer = setInterval(check, 1000);
  apply();
  unsub = onSnapshot(doc(db, "session_settings", "main"),
    (s) => { settings = s.exists() ? s.data() : {}; apply(); },
    (err) => { console.warn("Log-out times not read, using the defaults:", err); settings = {}; apply(); });
}

export function stopIdleLogout() {
  on = false;
  pingedAt = 0;
  clearInterval(timer);
  timer = null;
  if (unsub) { unsub(); unsub = null; }
  ACTIVITY.forEach((ev) => document.removeEventListener(ev, onAct, { capture: true }));
  document.removeEventListener("visibilitychange", onVis);
  hideWarn();
  hideBanner();
}

// Why the portal logged out by itself (for the login screen), once
export function takeLogoutReason() {
  const r = reason && Date.now() - reasonAt < 15000 ? reason : "";
  reason = "";
  return r;
}

const CSS = `
.il-back{position:fixed;inset:0;z-index:10000;display:grid;place-items:center;padding:16px;background:rgba(15,23,42,.55);
  -webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
.il-card{width:min(420px,100%);padding:22px;border-radius:16px;background:#fff;color:#0f172a;font-size:14px;line-height:1.5;
  box-shadow:0 24px 60px rgba(15,23,42,.3)}
.il-card h2{margin:0 0 6px;font-size:18px}
.il-card p{margin:0 0 8px}
.il-count{font-size:15px}
.il-count b{font-variant-numeric:tabular-nums}
.il-risk{padding:8px 10px;border-radius:8px;background:#fef2f2;color:#991b1b}
.il-acts{display:flex;justify-content:flex-end;gap:8px;margin-top:14px}
.il-btn{min-height:40px;padding:0 14px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;color:inherit;font:inherit;font-weight:600;cursor:pointer}
.il-btn.is-main{background:#0f766e;border-color:#0f766e;color:#fff}
.il-btn:focus-visible{outline:2px solid #0f766e;outline-offset:2px}
.il-ban{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;align-items:center;gap:12px;
  max-width:calc(100vw - 24px);padding:10px 14px;border:1px solid #fcd34d;border-radius:12px;background:#fffbeb;color:#78350f;
  font-size:13.5px;box-shadow:0 8px 24px rgba(15,23,42,.15)}
.il-ban .il-btn{flex:none;min-height:32px}
@media (max-width:600px){.il-ban{flex-wrap:wrap}}
`;
function injectCss() {
  if (document.getElementById("idle-logout-css")) return;
  const s = document.createElement("style");
  s.id = "idle-logout-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
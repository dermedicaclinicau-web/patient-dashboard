// Keeps every open portal page, and the Dermedica Scan app, on the latest version.
// version.json (written by deploy.ps1) says which version is live: one small request every 5 minutes, only while the tab
// is on screen. When there's a new version:
//  · it waits 11 minutes first (GitHub Pages can hand out old copies for up to 10 minutes after a push)
//  · the Scanner on its camera screen, with nothing being read or saved, updates by itself
//  · anywhere else it updates at a quiet moment (nobody has touched the device for 10 minutes, or they change page)
//  · never while recording, uploading a recording, or with something half-done on screen
// Updating downloads only the files this page uses, never the whole site, then reloads.
// If GitHub says "too many requests", it doesn't reload (that would land on GitHub's error page) and leaves it 30 minutes.
// Any button with data-get-latest ("Get latest version") updates straight away. updates.js uses window.dmUpdateNow.

const CHECK_EVERY = 5 * 60000;    // how often it asks (only while the tab is on screen)
const FIRST_CHECK = 20000;        // the first time, once the page has loaded
const SNOOZE = 30 * 60000;        // "Later"
const AT_ONCE = 4;                // files downloaded at the same time while updating
const LAST_KEY = "dm.updateSig";  // the version last updated to, so a mix-up can never reload over and over
const QUIET = true;               // updates install by themselves at a quiet moment, with no bar (false: show the bar)
const IDLE_FOR = 10 * 60000;      // "quiet": nobody has touched the device for this long
const CDN_WAIT = 11 * 60000;      // after a new version is first seen, before updating
const BACKOFF = 30 * 60000;       // GitHub said "too many requests": leave it alone this long

let lastCheck = 0, checking = false, ready = false, readySig = "", readyAt = 0, snoozeUntil = 0, bar = null, updating = false;
let runningVer = "";              // the version this page started with
let backoffUntil = 0;
let lastInput = Date.now();
["pointerdown", "keydown", "wheel", "touchstart"].forEach((t) =>
  window.addEventListener(t, () => { lastInput = Date.now(); }, { capture: true, passive: true }));

// Something half-done on screen: a window open, someone typing, a field changed but not saved, a message editor,
// or a scan open (not the camera). Then the update waits.
function pageBusy() {
  if (document.querySelector("dialog[open]")) return true;
  const a = document.activeElement;
  if (a && a.matches && a.matches("input, textarea, select, [contenteditable]")) return true;
  if (document.querySelector('[contenteditable=""], [contenteditable="true"]')) return true;
  const scan = document.querySelector(".page.scan");
  if (scan && !scan.classList.contains("is-cam")) return true;
  for (const el of document.querySelectorAll("input, textarea, select")) {
    if (el.tagName === "SELECT") {
      if (el.multiple) continue;
      const def = [...el.options].findIndex((o) => o.defaultSelected);
      if (el.selectedIndex !== (def < 0 ? 0 : def)) return true;
    } else if (el.type === "checkbox" || el.type === "radio") {
      if (el.checked !== el.defaultChecked) return true;
    } else if (!["hidden", "file", "search", "button", "submit"].includes(el.type) && el.value !== el.defaultValue) {
      return true;
    }
  }
  return false;
}
try { performance.setResourceTimingBufferSize(2000); } catch { /* older browsers */ }

// A recording in any tab on this device: recording or paused (dm-mic), or still uploading (dm-rec-…, until it's on the server)
async function recordingActive() {
  try {
    if (!navigator.locks || !navigator.locks.query) return false;
    const s = await navigator.locks.query();
    return (s.held || []).some((l) => l.name === "dm-mic" || String(l.name).startsWith("dm-rec-"));
  } catch { return false; }
}

const pageUrl = () => location.origin + location.pathname + location.search;
// This site's own scripts and styles this page has loaded (Firebase and other sites are left out).
// Kept with their ?v= so they match the copy the browser really has.
function ownFiles() {
  const out = new Set();
  performance.getEntriesByType("resource").forEach((e) => {
    try {
      const u = new URL(e.name);
      if (u.origin === location.origin && /\.(m?js|css)$/i.test(u.pathname)) out.add(u.origin + u.pathname + u.search);
    } catch { /* not a web address */ }
  });
  return [...out];
}

// Downloads fresh copies, a few at a time. Stops at the first "too many requests" and says so.
async function refreshFiles(list) {
  let limited = false;
  for (let i = 0; i < list.length && !limited; i += AT_ONCE) {
    await Promise.all(list.slice(i, i + AT_ONCE).map((url) => fetch(url, { cache: "reload" })
      .then((r) => { if (r.status === 429) limited = true; return r.arrayBuffer(); })
      .catch(() => {})));
  }
  return !limited;
}

async function liveVersion() {
  const r = await fetch(`./version.json?m=${Math.floor(Date.now() / 60000)}`, { cache: "no-store" }).catch(() => null);
  if (!r) return null;
  if (r.status === 429) { backoffUntil = Date.now() + BACKOFF; return null; }
  if (!r.ok) return null;
  try { return await r.json(); } catch { return null; }
}

async function check() {
  // A tab in the background doesn't ask at all; it checks when it's looked at again
  if (ready || checking || updating || !navigator.onLine || document.hidden || Date.now() < backoffUntil) return;
  checking = true;
  lastCheck = Date.now();
  let v = null;
  try { v = await liveVersion(); } finally { checking = false; }
  const ver = String((v && (v.version || v.v)) || "");
  if (!ver) return;
  if (!runningVer) { runningVer = ver; return; }   // the first look: this is what we're running
  if (ver === runningVer) return;
  let last = "";
  try { last = localStorage.getItem(LAST_KEY) || ""; } catch { /* private mode */ }
  if (ver === last) { console.warn("Portal update: already updated to", ver); return; }
  ready = true;
  readySig = ver;
  readyAt = Date.now();
  console.log(`Portal update ready: version ${ver} (installs after ${CDN_WAIT / 60000} minutes, at a quiet moment)`);
}

const waitedForGitHub = () => Date.now() - readyAt >= CDN_WAIT;

// The Scanner on its camera screen, with nothing being read or saved, no docket pages waiting and no window open
async function scannerIdle() {
  const page = document.querySelector(".page.scan");
  if (!page || !page.classList.contains("is-cam") || document.querySelector("dialog[open]")) return false;
  if (page.querySelector(".scan-pageback")) return false;
  try {
    const { queueState } = await import("./scanner-queue.js");
    return queueState().busy === 0;
  } catch { return false; }
}

async function offer() {
  if (!ready || updating || !waitedForGitHub() || Date.now() < backoffUntil) return;
  if (await scannerIdle()) { update(); return; }
  if (QUIET) {
    if (Date.now() - lastInput >= IDLE_FOR && !pageBusy()) update();
    return;
  }
  if (Date.now() >= snoozeUntil) showBar();
}

// btn: someone pressed a button (straight away). soon: changing page (no random wait). Otherwise: by itself.
async function update(btn = null, soon = false) {
  if (updating) return;
  if (!btn && (!navigator.onLine || Date.now() < backoffUntil)) return;
  updating = true;
  const label = btn ? btn.textContent : "";
  const stop = () => {
    updating = false;
    if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = label; }
  };
  // Never over a recording, in this tab or another (the Consultation tab), or one still uploading
  if (await recordingActive()) {
    if (btn) window.alert("A consultation is being recorded or uploaded. Get the latest version once it has finished.");
    console.warn("Portal update waiting: a recording is in progress");
    stop();
    return;
  }
  // By itself: a random 0–5 minutes first, so the clinic's devices don't all go at once
  if (!btn && !soon) {
    await new Promise((res) => setTimeout(res, Math.random() * 5 * 60000));
    const inUse = Date.now() - lastInput < 60000 && !(await scannerIdle());
    if (inUse || pageBusy() || (await recordingActive()) || Date.now() < backoffUntil) { stop(); return; }   // tries again later
  }
  if (btn) { btn.disabled = true; btn.textContent = "Updating…"; }

  // The page itself first. If GitHub isn't answering properly, stay on this working page (no reload onto its error page).
  const page = await fetch(pageUrl(), { cache: "reload" }).catch(() => null);
  if (!page || !page.ok) {
    if (page && page.status === 429) backoffUntil = Date.now() + BACKOFF;
    console.warn("Portal update postponed: the website didn't answer", page ? page.status : "offline");
    if (btn) window.alert("The portal's website is busy right now. Nothing is lost. Try again in a few minutes.");
    stop();
    return;
  }
  page.arrayBuffer().catch(() => {});
  // Only the files this page uses (not the whole site)
  if (!(await refreshFiles(ownFiles()))) {
    backoffUntil = Date.now() + BACKOFF;
    console.warn("Portal update postponed: GitHub said too many requests");
    if (btn) window.alert("The portal's website is busy right now. Nothing is lost. Try again in a few minutes.");
    stop();
    return;
  }
  if (readySig) { try { localStorage.setItem(LAST_KEY, readySig); } catch { /* private mode */ } }
  location.reload();
}
// For updates.js: its "Refresh now" bar, and the login screen, update the same careful way
window.dmUpdateNow = ({ btn = null, soon = false } = {}) => update(btn, soon);

// "Get latest version": straight away. Mid-scan, it asks first (photos waiting to be saved are kept on the device).
async function getLatest(btn) {
  if (updating) return;
  const scan = document.querySelector(".page.scan");
  // A scan open (not the camera), or a checkout with items listed or being read
  const busy = !!scan && ((!scan.classList.contains("is-cam") && !scan.querySelector(".cr"))
    || !!scan.querySelector('.cr [data-cr="save"], .cr-reading'));
  if (busy && !window.confirm("Anything not saved on this screen will be lost. Get the latest version now?")) return;
  update(btn);
}
document.addEventListener("click", (e) => {
  const b = e.target.closest && e.target.closest("[data-get-latest]");
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  getLatest(b);
}, true);

const BTN = "border:0;border-radius:8px;padding:8px 12px;font:600 14px system-ui,-apple-system,sans-serif;cursor:pointer;";
function showBar() {
  if (bar) return;
  bar = document.createElement("div");
  bar.setAttribute("role", "status");
  bar.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top, 0px) + 10px);"
    + "z-index:2147483000;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px 10px 16px;border-radius:12px;"
    + "background:#1f2937;color:#fff;font:500 14px/1.35 system-ui,-apple-system,sans-serif;"
    + "box-shadow:0 6px 24px rgba(0,0,0,.25);max-width:calc(100vw - 24px);";
  bar.innerHTML = `<span><strong>A new version of the portal is ready.</strong><br>
      <small style="opacity:.8">Save what you're working on first.</small></span>
    <button type="button" data-u="go" style="${BTN}background:#fff;color:#1f2937">Update now</button>
    <button type="button" data-u="later" style="${BTN}background:transparent;color:#fff">Later</button>`;
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-u]");
    if (!b) return;
    if (b.dataset.u === "go") { update(b); return; }
    bar.remove();
    bar = null;
    snoozeUntil = Date.now() + SNOOZE;
  });
  document.body.appendChild(bar);
}

setTimeout(check, FIRST_CHECK);
setInterval(() => {
  if (ready) offer();                                         // waiting for a quiet moment, or for "Later" to pass
  else if (Date.now() - lastCheck >= CHECK_EVERY) check();
}, 30000);
document.addEventListener("visibilitychange", () => {        // an iPad woken up, or a tab switched back to
  if (document.hidden) return;
  if (ready) offer();
  else if (Date.now() - lastCheck >= 60000) check();
});
window.addEventListener("online", () => { if (!ready) check(); });
// Changing page: a natural moment to update (a short pause first, so the page just left can finish saving)
window.addEventListener("hashchange", () => {
  if (!QUIET || !ready || updating || !waitedForGitHub()) return;
  setTimeout(() => { if (ready && !updating && !pageBusy()) update(null, true); }, 2000);
});
window.dmCheckUpdate = () => { lastCheck = 0; return check(); };   // for testing from the console
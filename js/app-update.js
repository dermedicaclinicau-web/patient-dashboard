// Keeps every open portal page, and the Dermedica Scan app, on the latest version.
// Every few minutes it asks the website whether any of this page's own files (its scripts, styles and the page itself)
// have changed since this device loaded them. If they have:
//  · the Scanner on its camera screen, with nothing being read or saved, updates by itself
//  · everywhere else, a bar offers "Update now" (or "Later": it asks again in 30 minutes)
// Any button with data-get-latest ("Get latest version") updates straight away.
// Updating downloads the new files first, then reloads, so nobody ends up on a mix of old and new.
// Nothing to remember when pushing: no version number.

const CHECK_EVERY = 5 * 60000;    // how often it asks the website
const FIRST_CHECK = 20000;        // the first time, once the page has loaded
const SNOOZE = 30 * 60000;        // "Later"
const AT_ONCE = 6;                // files asked about at the same time
const LAST_KEY = "dm.updateSig";  // the change behind the last update, so a mix-up can never reload over and over
const QUIET = true;               // updates install by themselves at a quiet moment, with no bar (false: show the bar)
const IDLE_FOR = 10 * 60000;      // "quiet": nobody has touched the device for this long

const running = new Map();        // file → the version this page is running
let lastCheck = 0, checking = false, ready = false, readySig = "", snoozeUntil = 0, bar = null, updating = false;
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
try { performance.setResourceTimingBufferSize(1000); } catch { /* older browsers */ }

// A consultation recording in any tab on this device (recorder.js holds the "dm-mic" lock while recording or paused)
async function recordingActive() {
  try {
    if (!navigator.locks || !navigator.locks.query) return false;
    const s = await navigator.locks.query();
    // Recording or paused (dm-mic), or a recording still uploading (recorder.js keeps dm-rec-… until it's on the server)
    return (s.held || []).some((l) => l.name === "dm-mic" || String(l.name).startsWith("dm-rec-"));
  } catch { return false; }
}

const pageUrl = () => location.origin + location.pathname + location.search;
// This site's own scripts and styles this page has loaded (Firebase and other sites are left out).
// Kept with their ?v= so they match the copy the browser really has.
function ownFiles() {
  const out = new Set([pageUrl()]);
  performance.getEntriesByType("resource").forEach((e) => {
    try {
      const u = new URL(e.name);
      if (u.origin === location.origin && /\.(m?js|css)$/i.test(u.pathname)) out.add(u.origin + u.pathname + u.search);
    } catch { /* not a web address */ }
  });
  return [...out];
}
const stampOf = (r) => (r && r.ok ? r.headers.get("etag") || r.headers.get("last-modified") || "" : "");
async function inBatches(list, fn) {
  for (let i = 0; i < list.length; i += AT_ONCE) await Promise.all(list.slice(i, i + AT_ONCE).map(fn));
}

// The version this page loaded: read from the browser's own copy, so nothing is downloaded
async function loadedStamp(url) {
  if (!running.has(url)) {
    const r = await fetch(url, { cache: "force-cache" }).catch(() => null);
    running.set(url, stampOf(r));
    if (r && r.body) r.body.cancel().catch(() => {});
  }
  return running.get(url);
}

// version.json (written at every deploy) says which version is live. Asking for it is one request,
// instead of one for every script and style. With every device behind the clinic's one address, that hit GitHub's limit.
let runningVer = "";     // the version this page started with
let readyFiles = [];     // the files that changed, if version.json lists them
let backoffUntil = 0;    // GitHub said "too many": don't ask again for a while
async function liveVersion() {
  const r = await fetch(`./version.json?m=${Math.floor(Date.now() / 60000)}`, { cache: "no-store" }).catch(() => null);
  if (!r) return null;
  if (r.status === 429) { backoffUntil = Date.now() + 30 * 60000; return null; }
  if (!r.ok) return null;
  try { return await r.json(); } catch { return null; }
}

async function check() {
  // A tab in the background (or a computer left on another tab) doesn't ask at all; it checks when it's looked at again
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
  readyFiles = Array.isArray(v.files) ? v.files.filter((f) => typeof f === "string") : [];
  console.log(`Portal update ready: version ${ver}`);
  offer();
}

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
  if (!ready || updating) return;
  if (await scannerIdle()) { update(); return; }
  if (QUIET) {
    if (Date.now() - lastInput >= IDLE_FOR && !pageBusy()) update();
    return;
  }
  if (Date.now() >= snoozeUntil) showBar();
}
async function update(btn, soon = false) {
  if (updating) return;
  updating = true;
  // Never reload over a recording, in this tab or another (the Consultation tab). It updates once the recording ends.
  if (await recordingActive()) {
    updating = false;
    if (btn) window.alert("A consultation is being recorded. Get the latest version once it has finished.");
    console.warn("Portal update waiting: a recording is in progress");
    return;
  }
  // Updating by itself: wait a random 0–5 minutes, so the clinic's devices don't all download at once
  if (!btn && !soon) {
    await new Promise((res) => setTimeout(res, Math.random() * 5 * 60000));
    const inUse = Date.now() - lastInput < 60000 && !(await scannerIdle());
    if (inUse || pageBusy() || (await recordingActive())) { updating = false; return; }   // tries again later
  }
  if (btn) { btn.disabled = true; btn.textContent = "Updating…"; }
  if (readySig) { try { localStorage.setItem(LAST_KEY, readySig); } catch { /* private mode */ } }
  // Only the files that changed (when version.json lists them), otherwise this page's scripts and styles
  const list = readyFiles.length
    ? [pageUrl(), ...readyFiles.map((f) => { try { return new URL(f, location.href).href; } catch { return ""; } }).filter(Boolean)]
    : ownFiles();
  await inBatches(list, (url) => fetch(url, { cache: "reload" }).then((r) => r.arrayBuffer()).catch(() => {}));
  location.reload();
}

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
  if (ready) offer();                                         // the Scanner may have gone idle, or "Later" has passed
  else if (Date.now() - lastCheck >= CHECK_EVERY) check();
}, 30000);
document.addEventListener("visibilitychange", () => {        // an iPad woken up, or a tab switched back to
  if (document.hidden) return;
  if (ready) offer();
  else if (Date.now() - lastCheck >= 60000) check();
});
window.addEventListener("online", () => { if (!ready) check(); });
// Moving to another page: a natural moment to update (a short pause first, so the page just left can finish saving)
window.addEventListener("hashchange", () => {
  if (!QUIET || !ready || updating) return;
  setTimeout(() => { if (ready && !updating && !pageBusy()) update(null, true); }, 2000);   // changing page: update now
});
window.dmCheckUpdate = () => { lastCheck = 0; return check(); };   // for testing from the console
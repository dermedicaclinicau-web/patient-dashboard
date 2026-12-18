// Tells open portals when a new version has been deployed (version.json, written by deploy.ps1).
import { freshReload } from "./fresh-reload.js";
import { setAppVersion } from "./presence.js";
const CHECK_EVERY = 5 * 60 * 1000;
const CDN_WAIT = 11 * 60 * 1000;   // GitHub Pages can hand out the old files for up to 10 minutes after a deploy
let loaded = null;     // the version this page started with
let lastCheck = 0;
let banner = null;
let autoReload = () => false;
let seen = { version: "", at: 0 };
let waitTimer = null;
let started = false;   // so logging in and out doesn't start extra timers
let pauseUntil = 0;    // GitHub said "too many requests": don't ask for a while

function deployedAt(v) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(String((v && v.version) || ""));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - 8 * 3600000 : 0;
}

async function fetchVersion() {
  // Changes once a minute (not every request), so the browser doesn't keep a long list of them
  const res = await fetch(`./version.json?m=${Math.floor(Date.now() / 60000)}`, { cache: "no-store" });
  if (res.status === 429) { pauseUntil = Date.now() + 30 * 60000; return null; }   // leave GitHub alone for 30 minutes
  if (!res.ok) return null;   // an error: just try again next time
  return res.json();
}

async function refreshNow(v, auto = false) {
  // One careful way to update for the whole portal (app-update.js): only this page's files, never onto GitHub's error page
  if (typeof window.dmUpdateNow === "function") {
    const btn = !auto && banner ? banner.querySelector('[data-act="refresh"]') : null;
    await window.dmUpdateNow({ btn });
    return;
  }
  if (banner) {
    const btn = banner.querySelector('[data-act="refresh"]');
    if (btn) { btn.disabled = true; btn.textContent = "Updating…"; }
  }
  const files = Array.isArray(v && v.files) ? v.files : [];
  // Automatic refreshes wait up to 2 minutes at random, so the clinic's computers don't all go at once
  await freshReload(files, { jitterMs: auto ? 600000 : 0 });   // idle computers spread over 10 minutes
}

function showBanner(v) {
  if (banner) return;
  banner = document.createElement("div");
  banner.className = "upd-bar";
  banner.setAttribute("role", "status");
  banner.innerHTML = `
    <span>✨ <strong>A new version of the portal is ready.</strong> Finish what you're doing, then refresh.</span>
    <span class="upd-acts">
      <button type="button" class="upd-btn is-primary" data-act="refresh">Refresh now</button>
      <button type="button" class="upd-btn" data-act="later">Later</button>
    </span>`;
  banner.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    if (b.dataset.act === "refresh") refreshNow(v);
    if (b.dataset.act === "later") { banner.remove(); banner = null; }
  });
  document.body.appendChild(banner);
}

async function check(force = false) {
  if (!force && Date.now() - lastCheck < 60000) return; // at most once a minute
  if (document.hidden && !force) return;
  if (Date.now() < pauseUntil) return;
  lastCheck = Date.now();
  let v = null;
  try { v = await fetchVersion(); } catch { return; }
  if (!v || !v.version) return;
  if (!loaded) { loaded = v.version; setAppVersion(loaded, false); return; }
  if (v.version === loaded || banner) return;

  if (seen.version !== v.version) seen = { version: v.version, at: Date.now() };
  const d = deployedAt(v);
  const since = d && d <= seen.at && seen.at - d < 2 * 3600000 ? d : seen.at;
  const wait = since + CDN_WAIT - Date.now();
  if (wait > 0) {
    clearTimeout(waitTimer);
    waitTimer = setTimeout(() => check(true), Math.min(wait + 1000, CHECK_EVERY));
    return;
  }

  setAppVersion(loaded, true);   // Admins see this person is behind (Chat → On the portal now)
  if (autoReload()) { refreshNow(v, true); return; }  // e.g. on the login screen: nothing to lose
  showBanner(v);
}

// canAutoReload: returns true when it's safe to refresh without asking
export function initUpdateCheck({ canAutoReload } = {}) {
  if (typeof canAutoReload === "function") autoReload = canAutoReload;
  if (started) return;          // already running: only the rule above changes
  started = true;
  check(true);
  setInterval(() => { if (!document.hidden) check(true); }, CHECK_EVERY);   // dormant in the background
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
  window.addEventListener("focus", () => check());
}
// A small log of errors on this device (the last 7 days, up to 60 different ones), for System configuration → Portal health.
// Switched on once in app.js (installErrorLog). When app.js also calls startErrorReports, new errors are sent to the
// server too, so Portal health can show errors from every device in one place. The server takes out emails,
// phone numbers and logins before saving anything.
export const ERR_KEY = "dm.errLog";
const MAX = 60;
const KEEP = 7 * 864e5;
// Noise the browser makes that isn't a real problem
const IGNORE = /ResizeObserver loop|^Script error\.?$/i;
const LOCK_KEY = "dm.errSending";   // one tab sends at a time
const BASE_WAIT = 5 * 60000;        // at most one send every 5 minutes (longer after a failure)

const textOf = (x) => {
  if (x instanceof Error) return `${x.name && x.name !== "Error" ? `${x.name}: ` : ""}${x.message}${x.code ? ` (${x.code})` : ""}`;
  if (x && typeof x === "object") {
    if (x.message) return `${x.message}${x.code ? ` (${x.code})` : ""}`;
    try { return JSON.stringify(x).slice(0, 200); } catch { return String(x); }
  }
  return String(x);
};

export function readErrorLog() {
  try {
    const list = JSON.parse(localStorage.getItem(ERR_KEY) || "[]");
    return Array.isArray(list) ? list.filter((e) => e && Date.now() - Number(e.last) < KEEP) : [];
  } catch { return []; }
}
function writeLog(list) {
  try { localStorage.setItem(ERR_KEY, JSON.stringify(list.slice(-MAX))); } catch { /* full, or private browsing */ }
}
export function clearErrorLog() {
  try { localStorage.removeItem(ERR_KEY); } catch { /* private browsing */ }
}
export const errorLogOn = () => window.__dmErrLog === true;

// Sent: how many of each error the server already has (e.sn)
const unsent = (e) => (Number(e.n) || 1) > (Number(e.sn) || 0);
let sender = null, timer = 0, nextAt = 0, busy = false, wait = BASE_WAIT, lastTry = 0;
export const errorReportsOn = () => !!sender;
export const pendingErrorCount = () => readErrorLog().filter(unsent).length;

function add(kind, msg, where = "") {
  const m = String(msg || "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!m || IGNORE.test(m)) return;
  const page = (location.hash || "#/").split("?")[0].slice(0, 80);
  const now = Date.now();
  const list = readErrorLog();
  const same = list.find((e) => e.msg === m && e.page === page);
  if (same) { same.n = (Number(same.n) || 1) + 1; same.last = now; }
  else list.push({ kind, msg: m, where: String(where).slice(0, 160), page, first: now, last: now, n: 1 });
  list.sort((a, b) => a.last - b.last);
  writeLog(list);
  soon(20000);
}

/* ---------- Sending to the server ---------- */

function soon(ms) {
  if (!sender) return;
  const due = Math.max(ms, lastTry + wait - Date.now());   // keeps to the wait after a send, or a failure
  const at = Date.now() + due;
  if (timer && nextAt <= at) return;
  clearTimeout(timer);
  nextAt = at;
  timer = setTimeout(() => { timer = 0; nextAt = 0; sendNow(); }, due);
}

function meta() {
  let version = "";
  try {
    const s = [...document.scripts].find((x) => /\/app\.js(\?|$)/.test(x.src));
    version = s ? new URL(s.src).searchParams.get("v") || "" : "";
  } catch { /* not essential */ }
  return { ua: navigator.userAgent, screen: `${window.innerWidth}×${window.innerHeight}`, version };
}

async function sendNow() {
  if (!sender || busy || !navigator.onLine) return;
  const list = readErrorLog().filter(unsent).sort((a, b) => b.last - a.last).slice(0, 25);
  if (!list.length) return;
  try {
    const held = Number(localStorage.getItem(LOCK_KEY) || 0);
    if (Date.now() - held < 60000) { soon(BASE_WAIT); return; }   // another tab is sending
    localStorage.setItem(LOCK_KEY, String(Date.now()));
  } catch { /* private browsing: just send */ }
  busy = true;
  lastTry = Date.now();
  try {
    await sender(list.map((e) => {
      const [file, line] = String(e.where || "").split(":");
      return { kind: e.kind, msg: e.msg, src: file || "", line: Number(line) || 0, page: e.page,
        count: (Number(e.n) || 1) - (Number(e.sn) || 0) };
    }), meta());
    const all = readErrorLog();
    list.forEach((s) => {
      const e = all.find((x) => x.msg === s.msg && x.page === s.page);
      if (e) e.sn = Number(s.n) || 1;
    });
    writeLog(all);
    wait = BASE_WAIT;
  } catch (err) {
    wait = Math.min(wait * 2, 60 * 60000);
    console.warn("Portal health: errors not sent yet:", (err && err.message) || err);   // warn, so it isn't logged as an error
  } finally {
    busy = false;
    try { localStorage.removeItem(LOCK_KEY); } catch { /* private browsing */ }
    if (readErrorLog().some(unsent)) soon(BASE_WAIT);
  }
}

// app.js calls this once someone is logged in: send(errors, info) → a promise
export function startErrorReports(send) {
  if (typeof send !== "function" || window.top !== window) return;   // the layout check's background pages don't send
  const first = !sender;
  sender = send;
  if (!first) return;
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") sendNow(); });
  window.addEventListener("online", () => soon(15000));
  soon(15000);
}

export function installErrorLog() {
  if (window.__dmErrLog) return;
  window.__dmErrLog = true;
  // Script errors, and files or pictures that didn't load (those only show up in the capture phase)
  window.addEventListener("error", (e) => {
    const t = e.target;
    if (t && t !== window && t.tagName) {
      const src = String(t.src || t.href || "").split("?")[0].split("/").pop();
      add("load", `Couldn't load ${t.tagName.toLowerCase()}${src ? `: ${src}` : ""}`);
      return;
    }
    add("script", e.message || textOf(e.error),
      e.filename ? `${String(e.filename).split("?")[0].split("/").pop()}:${e.lineno}` : "");
  }, true);
  window.addEventListener("unhandledrejection", (e) => add("promise", textOf(e.reason)));
  // The portal already reports failures with console.error ("Save failed:", err): those are kept too
  const orig = console.error.bind(console);
  console.error = (...args) => {
    try { add("console", args.map(textOf).join(" ")); } catch { /* never stop the real message */ }
    orig(...args);
  };
}
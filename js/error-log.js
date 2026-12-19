// A small log of errors on this device (the last 7 days, up to 60 different ones), for System configuration → Portal health.
// Switched on once in app.js. It only records on this device: nothing is sent anywhere.
export const ERR_KEY = "dm.errLog";
const MAX = 60;
const KEEP = 7 * 864e5;
// Noise the browser makes that isn't a real problem
const IGNORE = /ResizeObserver loop|^Script error\.?$/i;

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
export function clearErrorLog() {
  try { localStorage.removeItem(ERR_KEY); } catch { /* private browsing */ }
}
export const errorLogOn = () => window.__dmErrLog === true;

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
  try { localStorage.setItem(ERR_KEY, JSON.stringify(list.slice(-MAX))); } catch { /* full, or private browsing */ }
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
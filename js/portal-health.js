// System configuration → Portal health (#/settings/health). Admins only.
// Checks the connection, the server, your login, this device and the clinic's data, and says in plain words what needs
// attention. Also lists errors sent from every device, and checks each page's layout at phone, iPad and computer widths.
// Everything only reads, except "Mark as fixed" on an error.
import { db, auth } from "./firebase-config.js";
import {
  collection, doc, getDocs, getDocFromServer, getCountFromServer, query, where, limit,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import {
  listProducts, listAllLots, getPlaces, listOpenContainers, machinePlan, machineAlert, expiryState, plural,
  listCounts, listInvestigations, listShortUsage, listRequests, awaitingApproval, reqNumber, listPos,
} from "./inventory-api.js";
import { readErrorLog, clearErrorLog, errorLogOn, errorReportsOn, pendingErrorCount } from "./error-log.js";
import { showToast } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const keyDate = (k) => { const [y, m, d] = String(k).split("-").map(Number); return new Date(y, m - 1, d); };
const daysSince = (d) => (d instanceof Date && !isNaN(d) ? Math.floor((Date.now() - d.getTime()) / 864e5) : 0);
const ms = (n) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);
const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
};
const HOME_TZ = "Australia/Perth";
const noAccess = (err) => !!err && err.code === "permission-denied";

const STATUS = {
  ok: "OK", warn: "Check", bad: "Problem", info: "Info", skip: "Couldn't check", run: "Checking…",
};
const DOT = { ok: "✓", warn: "!", bad: "×", info: "i", skip: "–", run: "" };
const CHIP = {
  bad: (n) => plural(n, "problem"), warn: (n) => `${n} to check`, ok: (n) => `${n} OK`,
  info: (n) => `${n} for information`, skip: (n) => `${n} couldn't check`,
};

const GROUPS = [
  { key: "conn", title: "Connection", sub: "Can this device reach the portal's services, and how quickly?" },
  { key: "server", title: "Server", sub: "Checked by Apps Script: background jobs, uploads, anything stuck, email and texts, and every staff member's login." },
  { key: "login", title: "Your login", sub: "Your sign-in to the portal." },
  { key: "device", title: "This device", sub: "Checked on the device you're using now. Each device can be different." },
  { key: "data", title: "Clinic data", sub: "Things that have been waiting too long, or could stop something working." },
];

// The server's states → this page's
const SRV_STATE = { ok: "ok", warn: "warn", bad: "bad", info: "info", unknown: "skip" };

// Asks the server, and treats { ok: false } as a failure
async function api(body) {
  const r = await callApi(body);
  if (r && r.ok === false) { const e = new Error(r.error || "SERVER_ERROR"); e.code = r.error; throw e; }
  return r || {};
}

function srvFail(err) {
  const m = String((err && (err.code || err.message)) || err || "");
  if (/TIMEOUT/.test(m)) {
    return { status: "bad", text: "The server took too long to answer.",
      fix: "Press Check again. If it keeps happening, look in Apps Script → Executions." };
  }
  if (/FORBIDDEN/.test(m)) return { status: "skip", text: "Only Admins can run the server checks." };
  // Without the doPost line, the request falls through to the PIN login, which answers INVALID_PIN
  if (/INVALID_PIN|BAD_REQUEST/.test(m)) {
    return { status: "bad", text: "The server doesn't have the Portal health update yet.",
      fix: "In Apps Script, add PortalHealth.gs and the portalHealth line in doPost, then Deploy → Manage deployments → Edit → New version." };
  }
  return { status: "bad", text: `Couldn't reach the server checks: ${m.slice(0, 200)}`,
    fix: "If you've just added PortalHealth.gs, check it was deployed as a new version." };
}

// "Safari 17 on iPad"
function deviceOf(ua, touch) {
  ua = String(ua || "");
  const name = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox"
    : /Safari\//.test(ua) ? "Safari" : "Browser";
  const ver = Number((ua.match(/(?:Edg|CriOS|Chrome|FxiOS|Firefox|Version)\/(\d+)/) || [])[1]) || 0;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && touch) ? "iPad"
    : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "";
  return { name, ver, os, text: `${name}${ver ? ` ${ver}` : ""}${os ? ` on ${os}` : ""}` };
}

/* ===================== Connection ===================== */

async function checkNet() {
  if (!navigator.onLine) {
    return { status: "bad", text: "This device is offline.", fix: "Check the Wi-Fi or mobile data, then press Check again." };
  }
  const c = navigator.connection;
  const bits = c ? [c.effectiveType && c.effectiveType.toUpperCase(), c.rtt ? `${c.rtt} ms delay` : "",
    c.downlink ? `${c.downlink} Mb/s` : "", c.saveData ? "Data saver on" : ""].filter(Boolean) : [];
  const slow = !!c && (/2g/.test(c.effectiveType || "") || Number(c.rtt) > 600);
  return {
    status: slow ? "warn" : "ok",
    text: slow ? "Online, but the connection is slow." : "Online.",
    details: bits.length ? [`Connection: ${bits.join(" · ")}`] : [],
    fix: slow ? "Saving and loading will be slow. Move closer to the Wi-Fi, or switch from mobile data to Wi-Fi." : "",
  };
}

async function checkDb() {
  const t = performance.now();
  try { await getDocFromServer(doc(db, "inv_settings", "counting")); }
  catch (err) { if (!noAccess(err)) throw err; }   // "no access" still means the database answered
  const n = Math.round(performance.now() - t);
  if (n > 2500) {
    return { status: "bad", text: `Very slow: answered in ${ms(n)}.`,
      fix: "Pages and saves will be slow. Check the connection. If every device is slow, it may be Google's side: try again in a few minutes." };
  }
  if (n > 900) return { status: "warn", text: `A bit slow: answered in ${ms(n)}.`, fix: "Usually the connection. Check again on Wi-Fi." };
  return { status: "ok", text: `Answered in ${ms(n)}.` };
}

async function checkApi() {
  const call = async () => {
    const t = performance.now();
    await callApi({ action: "staff", op: "invTabs" });
    return Math.round(performance.now() - t);
  };
  const a = await call();
  if (a < 2500) return { status: "ok", text: `Answered in ${ms(a)}.` };
  const b = await call();   // the first call after a quiet spell wakes it up
  const details = [`First answer: ${ms(a)} (it may have been asleep)`, `Second answer: ${ms(b)}`];
  if (b < 2500) return { status: "ok", text: `Answered in ${ms(b)} once awake.`, details };
  return {
    status: b > 7000 ? "bad" : "warn", text: `Slow: ${ms(b)} even once awake.`, details,
    fix: "Emails, scans, forms sent to patients and logging in all go through it. If it stays slow, check Apps Script → Executions for jobs that are running long or failing.",
  };
}

/* ===================== Your login ===================== */

async function checkToken() {
  const u = auth.currentUser;
  if (!u) return { status: "bad", text: "Not signed in to the database.", fix: "Log out and log back in." };
  const r = await u.getIdTokenResult();
  const STD = new Set(["iss", "aud", "auth_time", "user_id", "sub", "iat", "exp", "email", "email_verified",
    "phone_number", "name", "picture", "firebase", "uid"]);
  const custom = Object.fromEntries(Object.entries(r.claims || {}).filter(([k]) => !STD.has(k)));
  const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
  const size = bytes(custom);
  const top = Object.entries(custom).map(([k, v]) => [k, bytes(v)]).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const mins = Math.round((new Date(r.expirationTime).getTime() - Date.now()) / 60000);
  const details = [
    top.length ? `Largest parts: ${top.map(([k, n]) => `${k} (${n} bytes)`).join(", ")}` : "",
    mins > 0 ? `Renews by itself in about ${mins} min` : "",
    "This checks your own login. Server → Login token size checks everyone's.",
  ].filter(Boolean);
  if (size >= 950) {
    return { status: "bad", text: `Your login details use ${size} of the 1,000 bytes allowed.`, details,
      fix: "Past 1,000 bytes, logging in fails. Keep the staff photo link out of the login, or remove Access ticks that aren't needed." };
  }
  if (size >= 800) {
    return { status: "warn", text: `Your login details use ${size} of the 1,000 bytes allowed.`, details,
      fix: "Getting close. Adding more Access ticks could stop this login working." };
  }
  return { status: "ok", text: `Your login details use ${size} of the 1,000 bytes allowed.`, details };
}

/* ===================== This device ===================== */

async function checkTime() {
  const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone) || "";
  let off = null;
  try {
    const t0 = Date.now();
    const res = await fetch(`${location.origin}${location.pathname}`, { method: "HEAD", cache: "no-store" });
    const t1 = Date.now();
    const h = res.headers.get("date");
    if (h) off = Math.round(((t0 + t1) / 2 - (Date.parse(h) + 500)) / 1000);   // the header is in whole seconds
  } catch { /* checked below without it */ }
  const details = [
    `Device time: ${new Date().toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" })}`,
    `Time zone: ${tz || "unknown"}`,
    off === null ? "Couldn't compare the clock with the internet." : `Clock is ${Math.abs(off)} s ${off >= 0 ? "ahead" : "behind"}`,
  ];
  if (off !== null && Math.abs(off) > 300) {
    return { status: "bad", text: `The clock is ${Math.round(Math.abs(off) / 60)} minutes ${off >= 0 ? "ahead" : "behind"}.`, details,
      fix: "Turn on Set date and time automatically in the device's settings. A wrong clock can put records on the wrong day and log people out." };
  }
  if (tz && tz !== HOME_TZ) {
    return { status: "warn", text: `The time zone is ${tz}, not Perth.`, details,
      fix: "Dates are worked out on the device, so records saved near midnight can land on the wrong day. Set the device's time zone to Perth." };
  }
  if (off !== null && Math.abs(off) > 60) {
    return { status: "warn", text: `The clock is ${Math.abs(off)} s ${off >= 0 ? "ahead" : "behind"}.`, details,
      fix: "Turn on Set date and time automatically in the device's settings." };
  }
  return { status: "ok", text: "Clock and time zone are right.", details };
}

async function checkBrowser() {
  const { name, ver, os, text } = deviceOf(navigator.userAgent, navigator.maxTouchPoints > 1);
  const app = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const w = window.innerWidth, h = window.innerHeight;
  const details = [
    `${text}${app ? " (added to the Home Screen)" : ""}`,
    `Screen: ${w} × ${h}${window.devicePixelRatio > 1 ? ` at ${window.devicePixelRatio}×` : ""}${navigator.maxTouchPoints > 0 ? " · touch" : ""}`,
  ];
  const old = ver && ((name === "Safari" && ver < 16) || (name !== "Safari" && name !== "Browser" && ver < 110));
  if (old) {
    return { status: "warn", text: `${name} ${ver} is out of date.`, details,
      fix: os === "iPad" || os === "iPhone" ? "Update the iPad or iPhone in Settings → General → Software Update." : "Update the browser." };
  }
  if (w < 360) {
    return { status: "warn", text: "The window is very narrow.", details,
      fix: "Some pages are hard to use this narrow. Turn the device sideways or widen the window." };
  }
  return { status: "ok", text: details[0], details };
}

async function checkSpace() {
  let local = true;
  try { localStorage.setItem("dm.health.test", "1"); localStorage.removeItem("dm.health.test"); } catch { local = false; }
  const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate().catch(() => null) : null;
  const mb = (n) => `${Math.round(n / 1048576)} MB`;
  const details = est && est.quota ? [`Using ${mb(est.usage || 0)} of ${mb(est.quota)}`] : [];
  if (!local) {
    return { status: "warn", text: "This browser won't keep anything between visits.", details,
      fix: "Probably private browsing. Drafts, remembered rooms and settings aren't kept. Use a normal window." };
  }
  if (est && est.quota && (est.quota - (est.usage || 0)) < 50 * 1048576) {
    return { status: "warn", text: "Very little storage space left for the portal.", details,
      fix: "Free up space on the device. Photos and saved data may fail to keep." };
  }
  return { status: "ok", text: "Storage works and there's room.", details };
}

async function checkFiles() {
  const all = performance.getEntriesByType("resource");
  const mine = all.filter((e) => e.name.startsWith(location.origin));
  const nameOf = (e) => { try { return new URL(e.name).pathname.split("/").pop() || e.name; } catch { return e.name; } };
  const vers = new Map();
  mine.filter((e) => /\.m?js(\?|$)/.test(e.name)).forEach((e) => {
    const u = new URL(e.name);
    const f = u.pathname.split("/").pop();
    if (!vers.has(f)) vers.set(f, new Set());
    vers.get(f).add(u.searchParams.get("v") || "none");
  });
  const twice = [...vers].filter(([, s]) => s.size > 1);
  const failed = mine.filter((e) => Number(e.responseStatus) >= 400);
  const slow = all.filter((e) => e.duration > 4000).sort((a, b) => b.duration - a.duration).slice(0, 5);
  const details = [
    ...twice.map(([f, s]) => `${f} is loaded twice: ${[...s].map((v) => (v === "none" ? "without ?v" : `?v=${v}`)).join(" and ")}`),
    ...failed.map((e) => `${nameOf(e)} didn't load (error ${e.responseStatus})`),
    ...slow.map((e) => `${nameOf(e)} took ${ms(Math.round(e.duration))} to load`),
    `${vers.size} app files loaded in this tab${all.length >= 250 ? " (the browser only keeps the first 250, so later ones aren't checked)" : ""}`,
  ];
  if (twice.length) {
    return { status: "bad", text: `${plural(twice.length, "file")} loaded twice with different versions.`, details,
      fix: "Every file that imports it (and app.js) must use the same ?v= number. Otherwise two copies run side by side, which can show old data or lose changes. Fix the numbers, then reload." };
  }
  if (failed.length) {
    return { status: "bad", text: `${plural(failed.length, "file")} didn't load.`, details,
      fix: "Reload the page. If it keeps happening, the file may be missing from the site." };
  }
  if (slow.length) {
    return { status: "warn", text: `${plural(slow.length, "file")} loaded slowly.`, details,
      fix: "Usually the connection. Reload on a better connection and check again." };
  }
  return { status: "ok", text: `${vers.size} app files loaded, each with one version.`, details };
}

async function checkFresh() {
  const opened = performance.timeOrigin;
  const hrs = (Date.now() - opened) / 36e5;
  if (hrs >= 12) {
    return { status: "warn", text: `This tab was opened ${Math.round(hrs)} hours ago.`,
      fix: "Reload to get the latest updates. Forms and drafts left open this long can also show old stock, so reload before completing them." };
  }
  return { status: "ok", text: `Loaded ${ago(opened)}.` };
}

async function checkErrors() {
  if (!errorLogOn()) {
    return { status: "info", text: "Error logging isn't switched on yet.",
      fix: "Add the two lines to the top of app.js. After that, errors on this device are listed here." };
  }
  const list = readErrorLog();
  const sending = errorReportsOn();
  const waiting = pendingErrorCount();
  const sendLine = sending
    ? (waiting ? `${plural(waiting, "error")} waiting to be sent to the server` : "All sent to the server")
    : "Not being sent to the server yet: add startErrorReports to app.js";
  if (!list.length) return { status: "ok", text: "No errors in the last 7 days.", details: [sendLine] };
  const today = list.filter((e) => Date.now() - e.last < 864e5);
  const total = today.reduce((a, e) => a + (Number(e.n) || 1), 0);
  const details = [sendLine, ...list.slice().sort((a, b) => b.last - a.last).slice(0, 10).map((e) =>
    `${e.n > 1 ? `${e.n}× ` : ""}${e.msg} · ${e.page}${e.where ? ` · ${e.where}` : ""} · ${ago(e.last)}`)];
  return {
    status: total >= 10 ? "bad" : today.length ? "warn" : "info",
    text: today.length ? `${plural(total, "error")} in the last 24 hours.`
      : `None today. ${plural(list.length, "different error")} earlier this week.`,
    details,
    fix: sending
      ? "These went wrong behind the scenes on this device. They're also sent to the server, so they show under Errors on every device below."
      : "These went wrong behind the scenes on this device. A few after a dropped connection are normal. The same one again and again is worth sending: press Copy report.",
    actions: [{ label: "Clear the list on this device", fn: async () => { clearErrorLog(); } }],
  };
}

/* ===================== Clinic data ===================== */

async function checkOutbox() {
  const snap = await getDocs(query(collection(db, "notify_outbox"), where("status", "==", "new"), limit(50)));
  if (snap.empty) return { status: "ok", text: "Nothing waiting to go out." };
  const ages = snap.docs.map((d) => { const c = d.data().createdAt; return c && c.toDate ? c.toDate() : null; }).filter(Boolean);
  const old = ages.filter((d) => Date.now() - d.getTime() > 30 * 60000);
  if (old.length) {
    const oldest = Math.min(...old.map((d) => d.getTime()));
    return { status: "bad", text: `${plural(old.length, "notification")} stuck, the oldest from ${ago(oldest)}.`,
      fix: "The notifications job (every 5 minutes) may have stopped. In Apps Script → Triggers, check runNotifications is there, and look in Executions for failures." };
  }
  return { status: "info", text: `${plural(snap.size, "notification")} waiting. Normal for a few minutes.` };
}

async function checkCounts() {
  const counts = (await listCounts({ openOnly: true })).filter((c) => !c.superseded);
  const lines = counts.flatMap((c) => c.lines.filter((l) => l.status === "open").map((l) => ({ c, l })));
  if (!lines.length) return { status: "ok", text: "No count differences waiting." };
  const oldest = counts.map((c) => c.dateKey).filter(Boolean).sort()[0];
  const age = oldest ? daysSince(keyDate(oldest)) : 0;
  const where = (l) => (l.loc === "kit" ? `${l.staffName || "a"} kit` : l.loc === "jt" ? "JT storage" : "Shelf");
  return {
    status: age > 7 ? "warn" : "info",
    text: `${plural(lines.length, "difference")} waiting to be reviewed${age ? `, the oldest from ${age} days ago` : ""}.`,
    details: lines.slice(0, 8).map(({ c, l }) => `${l.productName} · ${where(l)} · ${l.variance > 0 ? "+" : ""}${l.variance} · ${c.dateKey}`),
    fix: "Review them in Reporting → Count differences. Left too long, they're hard to explain.",
  };
}

async function checkInvest() {
  const list = await listInvestigations({ open: true });
  if (!list.length) return { status: "ok", text: "No investigations open." };
  const old = list.filter((x) => daysSince(x.openedAt) > 7);
  return {
    status: old.length ? "warn" : "info",
    text: `${plural(list.length, "investigation")} open${old.length ? `, ${old.length} for more than a week` : ""}.`,
    details: list.slice(0, 8).map((x) => `${x.productName} · ${x.status === "recount" ? "waiting for a recount" : "waiting for admin review"} · opened ${daysSince(x.openedAt)} days ago`),
    link: { href: "#/inventory/investigations", label: "Open Investigations" },
  };
}

async function checkShort() {
  const list = await listShortUsage();
  if (!list.length) return { status: "ok", text: "No treatment records saved short in the last 30 days." };
  const old = list.filter((u) => daysSince(u.at) > 3);
  return {
    status: old.length ? "warn" : "info",
    text: `${plural(list.length, "treatment record")} saved without enough stock, not sorted out yet.`,
    details: list.slice(0, 8).map((u) => `${u.patientName || "Patient"} · ${u.formName || "Treatment record"} · ${
      u.lines.filter((l) => Number(l.short) > 0).map((l) => `${l.name} short by ${l.short} ${l.unit || ""}`.trim()).join(", ")}`),
    fix: "Check the kit or Shelf, then count it so stock is right again.",
    link: { href: "#/inventory/kits", label: "Open Kits" },
  };
}

async function checkNotInStock() {
  const snap = await getCountFromServer(query(collection(db, "inv_not_in_stock"), where("status", "==", "open")));
  const n = snap.data().count;
  if (!n) return { status: "ok", text: "Nothing waiting in Used, but not in stock." };
  return { status: "warn", text: `${plural(n, "item")} used in rooms but not taken off stock yet.`,
    fix: "An Admin needs to sort these out in Used, but not in stock, so stock and the opening counts stay right." };
}

async function checkRequests() {
  const open = (await listRequests({ max: 300 })).filter((r) => r.status === "open" && !r.deleted);
  const appr = open.filter((r) => awaitingApproval(r) && daysSince(r.createdAt) >= 2);
  const stale = open.filter((r) => !awaitingApproval(r) && daysSince(r.createdAt) >= 7);
  if (!appr.length && !stale.length) {
    return { status: "ok", text: open.length ? `${plural(open.length, "open request")}, none waiting too long.` : "No open order requests." };
  }
  return {
    status: "warn",
    text: [appr.length && `${appr.length} waiting for approval for 2+ days`, stale.length && `${stale.length} not ordered after a week`]
      .filter(Boolean).join(" · ") + ".",
    details: [...appr, ...stale].slice(0, 8).map((r) => `${reqNumber(r)} · ${r.requestedBy || "Someone"} · ${
      awaitingApproval(r) ? "waiting for approval" : "not ordered yet"} · ${daysSince(r.createdAt)} days`),
    link: { href: "#/inventory/requests", label: "Open Requests" },
  };
}

async function checkPos() {
  const late = (await listPos())
    .filter((po) => ["sent", "part"].includes(po.status) && !po.historical)
    .map((po) => ({ po, d: daysSince(po.sentAt || (po.orderDate ? keyDate(po.orderDate) : null)) }))
    .filter((x) => x.d >= 21);
  if (!late.length) return { status: "ok", text: "No orders waiting more than 3 weeks." };
  return {
    status: "warn", text: `${plural(late.length, "order")} sent more than 3 weeks ago and not fully received.`,
    details: late.slice(0, 8).map(({ po, d }) => `${po.number} · ${po.supplier.name || "Supplier"} · ${d} days`),
    fix: "Check with the supplier, or receive it if it has arrived. If it was received another way, its docket may not have been linked.",
    link: { href: "#/inventory/receive", label: "Open Pending delivery" },
  };
}

async function checkExpired(ctx) {
  const [products, lots] = await Promise.all([ctx.products(), ctx.lots()]);
  const name = new Map(products.map((p) => [p.id, p.name]));
  const gone = lots.filter((l) => l.qty > 0 && expiryState(l.expiry) === "expired");
  if (!gone.length) return { status: "ok", text: "No expired stock on the Shelf or in JT storage." };
  const by = new Map();
  gone.forEach((l) => { const k = name.get(l.productId) || "Unknown product"; by.set(k, (by.get(k) || 0) + l.qty); });
  return {
    status: "warn", text: `${plural(gone.length, "batch")} past expiry still in stock.`,
    details: [...by].slice(0, 10).map(([n, q]) => `${n}: ${q}`),
    fix: "Write them off (Stock → the product → Write off), or correct the expiry if it was typed wrong.",
    link: { href: "#/inventory/stock", label: "Open Stock" },
  };
}

async function checkMachines(ctx) {
  const [products, lots, places, open] = await Promise.all([ctx.products(), ctx.lots(), ctx.places(), ctx.open()]);
  const alerts = machinePlan({ products, lots, places, open })
    .flatMap((g) => g.items.filter(machineAlert).map((x) => ({ g, x })));
  if (!alerts.length) return { status: "ok", text: "Every machine has a consumable fitted, with a spare ready." };
  return {
    status: "warn", text: `${plural(alerts.length, "machine consumable")} need${alerts.length === 1 ? "s" : ""} attention.`,
    details: alerts.slice(0, 8).map(({ g, x }) => `${g.place.name}: ${x.p.name} · ${!x.fitted.length ? "nothing fitted"
      : x.out ? "used up" : "running low, no spare kept with it"}`),
    link: { href: "#/inventory/topups", label: "Open Room top-ups" },
  };
}

async function checkEdits() {
  const snap = await getCountFromServer(query(collection(db, "form_submissions"), where("editCount", ">=", 25)));
  const n = snap.data().count;
  if (!n) return { status: "ok", text: "No saved records near the 30-change limit." };
  return { status: "warn", text: `${plural(n, "saved record")} changed 25 times or more.`,
    fix: "After 30 changes, a record can't be changed any more and saving shows a misleading message. Ask for the limit to be raised." };
}

const CHECKS = [
  { id: "net", group: "conn", title: "Internet", run: checkNet },
  { id: "db", group: "conn", title: "Database", run: checkDb },
  { id: "api", group: "conn", title: "Server (Apps Script)", run: checkApi },
  { id: "token", group: "login", title: "Login size", run: checkToken },
  { id: "time", group: "device", title: "Date, time and time zone", run: checkTime },
  { id: "browser", group: "device", title: "Browser and screen", run: checkBrowser },
  { id: "space", group: "device", title: "Storage on this device", run: checkSpace },
  { id: "files", group: "device", title: "App files", run: checkFiles },
  { id: "fresh", group: "device", title: "How long this tab has been open", run: checkFresh },
  { id: "errors", group: "device", title: "Errors on this device", run: checkErrors },
  { id: "outbox", group: "data", title: "Emails and notifications going out", run: checkOutbox },
  { id: "counts", group: "data", title: "Count differences", run: checkCounts },
  { id: "invest", group: "data", title: "Investigations", run: checkInvest },
  { id: "short", group: "data", title: "Treatment records saved short", run: checkShort },
  { id: "nis", group: "data", title: "Used, but not in stock", run: checkNotInStock },
  { id: "reqs", group: "data", title: "Order requests", run: checkRequests },
  { id: "pos", group: "data", title: "Orders not delivered", run: checkPos },
  { id: "expired", group: "data", title: "Expired stock", run: checkExpired },
  { id: "machines", group: "data", title: "Machines", run: checkMachines },
  { id: "edits", group: "data", title: "Records near the change limit", run: checkEdits },
];

/* ===================== Page layout (opened in the background) ===================== */

const WIDTHS = [
  { key: "phone", label: "Phone", w: 390, h: 844 },
  { key: "ipad", label: "iPad", w: 820, h: 1180 },
  { key: "computer", label: "Computer", w: 1366, h: 900 },
];

// Waits until the page stops changing (or max ms)
const settle = (win, max, quiet, min = 0) => new Promise((res) => {
  const start = Date.now();
  let t = 0;
  let mo = null;
  const finish = () => { if (mo) mo.disconnect(); clearTimeout(t); clearTimeout(cap); res(); };
  const kick = () => { clearTimeout(t); t = setTimeout(() => (Date.now() - start >= min ? finish() : kick()), quiet); };
  try {
    mo = new win.MutationObserver(kick);
    mo.observe(win.document.documentElement, { childList: true, subtree: true, characterData: true });
  } catch { /* not ready yet: the time limits still apply */ }
  kick();
  const cap = setTimeout(finish, max);
});

const describe = (n) => {
  const cls = typeof n.className === "string" ? n.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
  const t = (n.textContent || "").replace(/\s+/g, " ").trim().slice(0, 30);
  return `${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ""}${cls ? `.${cls}` : ""}${t ? ` ("${t}")` : ""}`;
};

function measure(win, w, hash) {
  const doc = win.document;
  const vw = doc.documentElement.clientWidth || win.innerWidth;
  const vh = win.innerHeight;
  const shown = (n) => { const cs = win.getComputedStyle(n); return cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0; };
  const clipped = (n) => {
    for (let p = n.parentElement; p && p !== doc.body && p !== doc.documentElement; p = p.parentElement) {
      const ox = win.getComputedStyle(p).overflowX;
      if (ox === "auto" || ox === "scroll" || ox === "hidden" || ox === "clip") return true;
    }
    return false;
  };
  const inputs = [...doc.querySelectorAll("input")].filter((i) => i.getBoundingClientRect().width > 0 && shown(i));
  if (inputs.some((i) => i.type === "password" || /\bpin\b/i.test(`${i.id} ${i.name} ${i.placeholder || ""} ${i.getAttribute("aria-label") || ""}`))) {
    return { status: "skip", short: "Asked for a PIN",
      text: "The page opened in the background asked for a PIN, so it couldn't be checked.",
      details: ["Log out and back in, then press Check page layout again."] };
  }

  const scroll = Math.max(0, doc.documentElement.scrollWidth - vw);
  const nodes = doc.body ? doc.body.getElementsByTagName("*") : [];
  const wide = [];
  for (let i = 0; i < nodes.length && i < 8000; i++) {
    const n = nodes[i];
    if (n.ownerSVGElement) continue;   // the insides of icons
    const r = n.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (!(r.right > vw + 2 && r.left < vw - 1)) continue;   // only things partly past the right edge (not closed menus)
    if (!shown(n) || clipped(n)) continue;
    wide.push({ n, r });
  }
  // The innermost ones are usually the cause
  const leaves = wide.filter((x) => !wide.some((y) => y !== x && x.n.contains(y.n)));

  const details = [];
  const here = (win.location.hash || "").split("?")[0];
  if (here && here !== hash) details.push(`Opened ${here} instead (maybe no access, or it redirects)`);
  leaves.slice(0, 5).forEach((x) => details.push(`${describe(x.n)}: ${Math.round(x.r.width)} px wide, reaches ${Math.round(x.r.right)} px`));
  if (leaves.length > 5) details.push(`and ${leaves.length - 5} more`);

  // A pop-up covering the page (Start of Day, End of Day…)
  const cover = [...doc.body.children].find((n) => {
    const cs = win.getComputedStyle(n);
    if (cs.position !== "fixed" || !shown(n) || Number(cs.zIndex) < 100) return false;
    const r = n.getBoundingClientRect();
    return r.width * r.height > vw * vh * 0.8;
  });
  if (cover) details.push(`A pop-up (${describe(cover)}) was covering the page, so what's underneath may not have been checked`);

  if (w.key === "phone") {
    const small = [...doc.querySelectorAll('button, [role="button"], select, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])')]
      .filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0 && Math.min(r.width, r.height) < 32 && shown(b); });
    if (small.length) {
      details.push(`${plural(small.length, "button")} smaller than 32 px, hard to tap: ${small.slice(0, 3).map(describe).join(", ")}`);
    }
  }

  if (scroll > 8) {
    return { status: "bad", short: "Scrolls sideways", details,
      text: `The whole page is ${scroll} px wider than the screen, so it scrolls sideways.` };
  }
  if (leaves.length) {
    return { status: "warn", short: "Cut off", details,
      text: "Something reaches past the edge of the screen and is cut off." };
  }
  return { status: "ok", short: "Fits", text: "Everything fits the screen.", details };
}

/* ===================== The page ===================== */

const withTimeout = (p, n) => new Promise((res, rej) => {
  const t = setTimeout(() => rej(new Error("TIMEOUT")), n);
  Promise.resolve(p).then((v) => { clearTimeout(t); res(v); }, (e) => { clearTimeout(t); rej(e); });
});

function errResult(err, c) {
  if (noAccess(err)) return { status: "skip", text: "Your access doesn't allow this to be checked." };
  if (err && err.message === "TIMEOUT") {
    return { status: "bad", text: "Took too long to answer.", fix: "Check the connection, then press Check again." };
  }
  const msg = String((err && err.message) || err || "Unknown error").slice(0, 300);
  if (err && err.code === "failed-precondition") {
    return { status: "bad", text: "The database needs an index for this check.", details: [msg] };
  }
  return { status: c.group === "data" ? "skip" : "bad", text: `Couldn't check: ${msg}` };
}

function makeCtx() {
  const once = (fn) => { let p = null; return () => (p || (p = fn())); };
  return { products: once(listProducts), lots: once(listAllLots), places: once(getPlaces), open: once(listOpenContainers) };
}

export function mountPortalHealth(el, { staff = null } = {}) {
  injectCss();
  const SRV_WAIT = [{ id: "srv", group: "server", title: "Server checks" }];
  const st = {
    results: new Map(), open: new Set(), running: false, at: null,
    srvDefs: SRV_WAIT,
    fleet: { rows: [], days: 7, showFixed: false, loading: false, loaded: false, problem: "", open: new Set() },
    layout: { running: false, stop: false, routes: [], res: new Map(), open: new Set(), at: null, step: "" },
  };
  const allDefs = () => CHECKS.concat(st.srvDefs);
  const defsOf = (key) => allDefs().filter((c) => c.group === key);

  const srvListHtml = () => {
    let last = "";
    return st.srvDefs.map((c) => {
      const h = c.sgroup && c.sgroup !== last ? `<div class="ph-sub">${esc(c.sgroup)}</div>` : "";
      if (c.sgroup) last = c.sgroup;
      return `${h}<div class="ph-row" data-id="${esc(c.id)}"></div>`;
    }).join("");
  };

  function draw() {
    el.innerHTML = `<div class="ph">
      <div class="ph-hero" data-role="hero"></div>
      ${GROUPS.map((g) => `<section class="ph-group">
        <header><h3>${esc(g.title)}</h3><p>${esc(g.sub)}</p></header>
        <div class="ph-list"${g.key === "server" ? ' data-role="srv"' : ""}>${g.key === "server" ? srvListHtml()
          : CHECKS.filter((c) => c.group === g.key).map((c) => `<div class="ph-row" data-id="${c.id}"></div>`).join("")}</div>
      </section>`).join("")}
      <section class="ph-group" data-role="fleet"></section>
      <section class="ph-group" data-role="layout"></section>
      <p class="ph-next">Only reads: nothing is changed, except when you mark an error as fixed.</p>
    </div>`;
    allDefs().forEach((c) => drawRow(c.id));
    drawHero();
    drawFleet();
    drawLayout();
  }

  function drawServer() {
    const box = el.querySelector('[data-role="srv"]');
    if (!box) return;
    box.innerHTML = srvListHtml();
    st.srvDefs.forEach((c) => drawRow(c.id));
  }

  function drawRow(id) {
    const row = el.querySelector(`.ph-row[data-id="${id}"]`);
    const c = allDefs().find((x) => x.id === id);
    if (!row || !c) return;
    const r = st.results.get(id) || (st.running ? { status: "run", text: "" } : { status: "skip", text: "Not checked yet." });
    const more = !!((r.details && r.details.length) || r.fix || r.link || (r.actions && r.actions.length));
    const open = more && st.open.has(id);
    row.className = `ph-row is-${r.status}${open ? " is-open" : ""}`;
    row.innerHTML = `<button type="button" class="ph-row-h" data-toggle="${esc(id)}"${more ? "" : " disabled"} aria-expanded="${open}">
        <span class="ph-dot" aria-hidden="true">${DOT[r.status]}</span>
        <span class="ph-row-t"><strong>${esc(c.title)}</strong>${r.text ? `<small>${esc(r.text)}</small>` : ""}</span>
        <span class="ph-pill">${STATUS[r.status]}</span>
        ${more ? '<span class="ph-chev" aria-hidden="true"></span>' : ""}
      </button>
      ${open ? `<div class="ph-row-b">
        ${r.details && r.details.length ? `<ul>${r.details.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` : ""}
        ${r.fix ? `<p class="ph-fix"><strong>What to do:</strong> ${esc(r.fix)}</p>` : ""}
        ${r.link || (r.actions && r.actions.length) ? `<div class="ph-acts">
          ${r.link ? `<a class="lh-btn" href="${esc(r.link.href)}">${esc(r.link.label)}</a>` : ""}
          ${(r.actions || []).map((a, i) => `<button type="button" class="lh-btn" data-act="${esc(id)}" data-i="${i}">${esc(a.label)}</button>`).join("")}
        </div>` : ""}
      </div>` : ""}`;
  }

  function drawHero() {
    const hero = el.querySelector('[data-role="hero"]');
    if (!hero) return;
    const vals = [...st.results.values()];
    const n = (s) => vals.filter((r) => r.status === s).length;
    const bad = n("bad"), warn = n("warn");
    const tone = st.running ? "run" : bad ? "bad" : warn ? "warn" : "ok";
    const title = st.running ? `Checking… ${vals.length} of ${allDefs().length}`
      : bad ? `${plural(bad, "problem")} need${bad === 1 ? "s" : ""} attention`
      : warn ? `${plural(warn, "thing")} to keep an eye on` : "Everything looks healthy";
    const attn = allDefs().filter((c) => { const r = st.results.get(c.id); return r && (r.status === "bad" || r.status === "warn"); })
      .sort((a, b) => (st.results.get(a.id).status === "bad" ? 0 : 1) - (st.results.get(b.id).status === "bad" ? 0 : 1));
    hero.className = `ph-hero is-${tone}`;
    hero.innerHTML = `<span class="ph-big" aria-hidden="true">${tone === "run" ? "" : DOT[tone]}</span>
      <div class="ph-hero-t">
        <h3>${esc(title)}</h3>
        <p>${st.running ? "Running the checks. This takes a few seconds."
          : st.at ? `Checked at ${esc(st.at.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }))}, on this device and the server` : ""}</p>
        <div class="ph-chips">${["bad", "warn", "ok", "info", "skip"].filter((s) => n(s))
          .map((s) => `<span class="ph-chip is-${s}">${esc(CHIP[s](n(s)))}</span>`).join("")}</div>
        ${attn.length && !st.running ? `<div class="ph-attn">${attn.slice(0, 12).map((c) =>
          `<button type="button" class="ph-jump is-${st.results.get(c.id).status}" data-jump="${esc(c.id)}">${esc(c.title)}</button>`).join("")}${
          attn.length > 12 ? `<span class="ph-chip">and ${attn.length - 12} more</span>` : ""}</div>` : ""}
      </div>
      <div class="ph-hero-acts">
        <button type="button" class="lh-btn" data-ph="copy"${st.running ? " disabled" : ""}>Copy report</button>
        <button type="button" class="lh-btn is-primary" data-ph="run"${st.running ? " disabled" : ""}>${st.running ? "Checking…" : "Check again"}</button>
      </div>`;
  }

  async function runOne(c, ctx) {
    let r;
    try { r = await withTimeout(c.run(ctx), c.group === "data" ? 30000 : 20000); }
    catch (err) { console.warn(`Portal health: ${c.title}`, err); r = errResult(err, c); }
    st.results.set(c.id, r);
    if (r.status === "bad" || r.status === "warn") st.open.add(c.id);
    if (el.isConnected) { drawRow(c.id); drawHero(); }
  }

  async function runServer() {
    st.srvDefs = SRV_WAIT;
    if (el.isConnected) drawServer();
    let res;
    try { res = await withTimeout(api({ action: "portalHealth", op: "server" }), 90000); }
    catch (err) {
      console.warn("Portal health: server checks", err);
      res = null;
      st.results.set("srv", srvFail(err));
    }
    if (res && (res.problem || !Array.isArray(res.checks))) {
      st.results.set("srv", { status: "bad", text: res.problem || "The server didn't send any checks back." });
      res = null;
    }
    if (res) {
      st.results.delete("srv");
      st.srvDefs = res.checks.map((c, i) => ({ id: `srv-${i}`, group: "server", sgroup: c.group || "", title: c.label || "Check" }));
      res.checks.forEach((c, i) => {
        const r = {
          status: SRV_STATE[c.state] || "skip", text: String(c.value || ""),
          details: String(c.detail || "").split("\n").map((s) => s.trim()).filter(Boolean), fix: String(c.fix || ""),
        };
        st.results.set(`srv-${i}`, r);
        if (r.status === "bad" || r.status === "warn") st.open.add(`srv-${i}`);
      });
    } else {
      st.open.add("srv");
    }
    if (el.isConnected) { drawServer(); drawHero(); }
  }

  async function run() {
    if (st.running) return;
    st.running = true;
    st.results.clear();
    st.open.clear();
    st.srvDefs = SRV_WAIT;
    draw();
    const ctx = makeCtx();
    // Connection first, so the speed checks aren't slowed down by everything else loading
    await Promise.all(CHECKS.filter((c) => c.group === "conn").map((c) => runOne(c, ctx)));
    loadFleet();
    await Promise.all([runServer(), ...CHECKS.filter((c) => c.group !== "conn").map((c) => runOne(c, ctx))]);
    st.running = false;
    st.at = new Date();
    if (el.isConnected) { allDefs().forEach((c) => drawRow(c.id)); drawHero(); }
  }

  /* ---------- Errors on every device ---------- */

  async function loadFleet() {
    const f = st.fleet;
    f.loading = true;
    f.problem = "";
    drawFleet();
    try {
      const r = await withTimeout(api({ action: "portalHealth", op: "errors", days: f.days }), 30000);
      f.rows = Array.isArray(r.rows) ? r.rows : [];
      if (r.problem) f.problem = r.problem;
    } catch (err) {
      console.warn("Portal health: errors from every device", err);
      f.problem = srvFail(err).text;
    }
    f.loading = false;
    f.loaded = true;
    if (el.isConnected) drawFleet();
  }

  function drawFleet() {
    const box = el.querySelector('[data-role="fleet"]');
    if (!box) return;
    const f = st.fleet;
    const fixedN = f.rows.filter((r) => r.resolvedAt).length;
    const shown = f.rows.filter((r) => f.showFixed || !r.resolvedAt);
    let body;
    if (f.problem) body = `<div class="ph-empty is-bad">${esc(f.problem)}</div>`;
    else if (!f.loaded) body = '<div class="ph-empty">Loading…</div>';
    else if (!shown.length) {
      body = `<div class="ph-empty">No errors sent from any device ${f.days === 1 ? "in the last 24 hours" : `in the last ${f.days} days`}${fixedN && !f.showFixed ? " (apart from ones marked as fixed)" : ""}.</div>`;
    } else {
      body = shown.map((r) => {
        const open = f.open.has(r.id);
        const where = [r.src ? `${r.src}${r.line ? `:${r.line}` : ""}` : "", (r.pages || []).slice(0, 3).join(", ")].filter(Boolean).join(" · ");
        const who = r.staff && r.staff.length ? `${r.staff.length === 1 ? r.staff[0] : `${r.staff.length} people`}` : "";
        const meta = [where, who, r.lastAt ? `last ${ago(Date.parse(r.lastAt))}` : ""].filter(Boolean).join(" · ");
        const dev = deviceOf(r.ua, false).text;
        return `<div class="ph-err${r.resolvedAt ? " is-fixed" : ""}${open ? " is-open" : ""}">
          <button type="button" class="ph-err-h" data-fleet-open="${esc(r.id)}" aria-expanded="${open}">
            <span class="ph-count">${Number(r.count) || 1}×</span>
            <span class="ph-row-t"><strong>${esc(r.msg)}</strong>${meta ? `<small>${esc(meta)}</small>` : ""}</span>
            ${r.back ? '<span class="ph-pill is-bad">Came back</span>' : ""}
            ${r.resolvedAt ? '<span class="ph-pill">Fixed</span>' : ""}
            <span class="ph-chev" aria-hidden="true"></span>
          </button>
          ${open ? `<div class="ph-row-b">
            <ul>
              ${r.firstAt ? `<li>First seen ${esc(new Date(r.firstAt).toLocaleString("en-AU", { dateStyle: "medium", timeStyle: "short" }))}</li>` : ""}
              ${r.staff && r.staff.length ? `<li>Seen by ${esc(r.staff.join(", "))}</li>` : ""}
              ${r.pages && r.pages.length ? `<li>On ${esc(r.pages.join(", "))}</li>` : ""}
              <li>Last on ${esc(dev)}${r.screen ? ` · ${esc(r.screen)}` : ""}${r.version ? ` · app version ${esc(r.version)}` : ""}${r.lastBy ? ` · ${esc(r.lastBy)}` : ""}</li>
              ${r.kind ? `<li>Kind: ${esc(r.kind)}</li>` : ""}
              ${r.resolvedAt ? `<li>Marked as fixed by ${esc(r.resolvedBy || "someone")}, ${esc(ago(Date.parse(r.resolvedAt)))}</li>` : ""}
            </ul>
            ${r.stack ? `<pre class="ph-stack">${esc(r.stack)}</pre>` : ""}
            <div class="ph-acts">
              <button type="button" class="lh-btn" data-fleet="${r.resolvedAt ? "undo" : "fixed"}" data-id="${esc(r.id)}">${r.resolvedAt ? "Not fixed after all" : "Mark as fixed"}</button>
            </div>
          </div>` : ""}
        </div>`;
      }).join("");
    }
    box.innerHTML = `<header class="ph-head2">
        <div><h3>Errors on every device</h3><p>Sent in by each device that's logged in. The same error on several devices shows once, with how many times and by whom.</p></div>
        <div class="ph-tools">
          <select data-fleet-days aria-label="How far back">${[1, 7, 30].map((d) => `<option value="${d}"${d === f.days ? " selected" : ""}>${
            d === 1 ? "Last 24 hours" : `Last ${d} days`}</option>`).join("")}</select>
          ${fixedN ? `<label class="ph-check"><input type="checkbox" data-fleet-fixed${f.showFixed ? " checked" : ""}> Show fixed (${fixedN})</label>` : ""}
          <button type="button" class="lh-btn" data-fleet="refresh"${f.loading ? " disabled" : ""}>${f.loading ? "Loading…" : "Refresh"}</button>
        </div>
      </header>
      <div class="ph-list">${body}</div>`;
  }

  async function resolveErr(id, undo, btn) {
    btn.disabled = true;
    try {
      await api({ action: "portalHealth", op: "resolve", ids: [id], undo });
      const r = st.fleet.rows.find((x) => x.id === id);
      if (r) {
        r.resolvedAt = undo ? "" : new Date().toISOString();
        r.resolvedBy = undo ? "" : (staff && staff.name) || "you";
        r.back = false;
      }
      if (!undo) st.fleet.open.delete(id);
      showToast(undo ? "Put back on the list." : "Marked as fixed. It comes back by itself if it happens again.");
    } catch (err) {
      console.warn("Portal health: mark as fixed", err);
      showToast("Couldn't save that. Try again.");
    }
    drawFleet();
  }

  /* ---------- Page layout ---------- */

  function layoutRoutes() {
    const seen = new Set();
    const out = [];
    document.querySelectorAll('a[href^="#/"]').forEach((a) => {
      if (el.contains(a)) return;   // links on this page aren't pages to check
      const h = (a.getAttribute("href") || "").split("?")[0];
      if (!h || seen.has(h) || /health|logout|login/i.test(h)) return;
      seen.add(h);
      out.push({ hash: h, name: (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40) || h });
    });
    return out.slice(0, 30);
  }

  async function openFrame(w, first) {
    const f = document.createElement("iframe");
    f.name = "dm-layout-check";
    f.title = "Layout check";
    f.setAttribute("aria-hidden", "true");
    f.tabIndex = -1;
    f.style.cssText = `position:fixed;left:-30000px;top:0;width:${w.w}px;height:${w.h}px;border:0;visibility:hidden;pointer-events:none`;
    const loaded = new Promise((res, rej) => {
      f.addEventListener("load", res, { once: true });
      setTimeout(() => rej(new Error("The portal took too long to open.")), 30000);
    });
    f.src = `${location.pathname}${location.search}${first}`;
    document.body.appendChild(f);
    try {
      await loaded;
      await settle(f.contentWindow, 15000, 1200, 2000);
    } catch (err) { f.remove(); throw err; }
    return f;
  }

  async function checkPage(frame, hash, w) {
    const win = frame.contentWindow;
    if ((win.location.hash || "").split("?")[0] !== hash) {
      win.location.hash = hash;
      await settle(win, 10000, 800, 1200);
    }
    win.scrollTo(0, 0);
    return measure(win, w, hash);
  }

  async function runLayout() {
    const L = st.layout;
    if (L.running) return;
    L.routes = layoutRoutes();
    if (!L.routes.length) { showToast("No pages found in the menu to check."); return; }
    L.running = true;
    L.stop = false;
    L.res = new Map();
    L.open = new Set();
    L.step = "Starting…";
    drawLayout();
    try {
      for (const w of WIDTHS) {
        if (L.stop || !el.isConnected) break;
        L.step = `${w.label}: opening the portal…`;
        drawLayout();
        let frame = null;
        try {
          frame = await openFrame(w, L.routes[0].hash);
          for (const rt of L.routes) {
            if (L.stop || !el.isConnected) break;
            L.step = `${w.label} (${w.w} px): ${rt.name}`;
            drawLayout();
            let r;
            try { r = await checkPage(frame, rt.hash, w); }
            catch (err) { r = { status: "skip", short: "Couldn't check", text: String((err && err.message) || err).slice(0, 200), details: [] }; }
            L.res.set(`${rt.hash}|${w.key}`, r);
            if (r.status === "bad") L.open.add(rt.hash);
            drawLayout();
          }
        } catch (err) {
          L.routes.forEach((rt) => {
            const k = `${rt.hash}|${w.key}`;
            if (!L.res.has(k)) L.res.set(k, { status: "skip", short: "Couldn't open", text: String((err && err.message) || err), details: [] });
          });
        } finally {
          if (frame) frame.remove();
        }
      }
    } finally {
      L.running = false;
      L.at = new Date();
      L.step = "";
      if (el.isConnected) drawLayout();
    }
  }

  function drawLayout() {
    const box = el.querySelector('[data-role="layout"]');
    if (!box) return;
    const L = st.layout;
    const cells = [...L.res.values()];
    const badN = new Set([...L.res].filter(([, r]) => r.status === "bad" || r.status === "warn").map(([k]) => k.split("|")[0])).size;
    const table = L.routes.length ? `<div class="ph-tablewrap"><table class="ph-lay">
        <thead><tr><th>Page</th>${WIDTHS.map((w) => `<th>${esc(w.label)}<small>${w.w} px</small></th>`).join("")}</tr></thead>
        <tbody>${L.routes.map((rt) => {
          const open = L.open.has(rt.hash);
          const res = WIDTHS.map((w) => L.res.get(`${rt.hash}|${w.key}`));
          const more = res.some((r) => r && ((r.details && r.details.length) || r.status !== "ok"));
          return `<tr class="ph-lay-r${open ? " is-open" : ""}" data-lay-row="${esc(rt.hash)}">
              <td><strong>${esc(rt.name)}</strong><small>${esc(rt.hash)}</small></td>
              ${res.map((r) => `<td class="ph-cell is-${r ? r.status : (L.running ? "run" : "skip")}"><span class="ph-dot" aria-hidden="true">${
                r ? DOT[r.status] : ""}</span>${esc(r ? r.short : "")}</td>`).join("")}
            </tr>${open && more ? `<tr class="ph-lay-d"><td colspan="${WIDTHS.length + 1}">${WIDTHS.map((w, i) => {
              const r = res[i];
              if (!r) return "";
              return `<p><strong>${esc(w.label)}:</strong> ${esc(r.text || r.short)}</p>${r.details && r.details.length
                ? `<ul>${r.details.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` : ""}`;
            }).join("")}${res.some((r) => r && (r.status === "bad" || r.status === "warn"))
              ? '<p class="ph-fix"><strong>What to do:</strong> usually a picture, table or long link with a fixed width. Give it max-width:100%, or put a wide table in a box that scrolls sideways on its own.</p>' : ""}</td></tr>` : ""}`;
        }).join("")}</tbody></table></div>` : "";
    box.innerHTML = `<header class="ph-head2">
        <div><h3>Page layout</h3><p>Opens each page in the menu in the background at phone, iPad and computer widths, and looks for anything wider than the screen. Takes a minute or two. Nothing is changed.</p></div>
        <div class="ph-tools">
          <button type="button" class="lh-btn${L.running ? "" : " is-primary"}" data-lay="${L.running ? "stop" : "run"}">${
            L.running ? "Stop" : L.at ? "Check page layout again" : "Check page layout"}</button>
        </div>
      </header>
      ${L.running ? `<p class="ph-step">${esc(L.step)}</p>` : ""}
      ${!L.running && L.at && cells.length ? `<p class="ph-step">${badN ? `${plural(badN, "page")} to look at. Tap a page for details.`
        : `All ${plural(L.routes.length, "page")} fit every width.`}</p>` : ""}
      ${table}`;
  }

  /* ---------- Copy report ---------- */

  function report() {
    const lines = [`Portal health · ${(st.at || new Date()).toLocaleString("en-AU")}${staff && staff.name ? ` · ${staff.name}` : ""}`, ""];
    GROUPS.forEach((g) => {
      lines.push(g.title.toUpperCase());
      defsOf(g.key).forEach((c) => {
        const r = st.results.get(c.id);
        if (!r) return;
        lines.push(`[${STATUS[r.status]}] ${c.sgroup ? `${c.sgroup} › ` : ""}${c.title}: ${r.text || ""}`);
        (r.details || []).slice(0, 8).forEach((d) => lines.push(`    - ${d}`));
      });
      lines.push("");
    });
    const errs = st.fleet.rows.filter((r) => !r.resolvedAt);
    if (st.fleet.loaded) {
      lines.push(`ERRORS ON EVERY DEVICE (last ${st.fleet.days === 1 ? "24 hours" : `${st.fleet.days} days`})`);
      if (!errs.length) lines.push("None");
      errs.slice(0, 15).forEach((r) => lines.push(`${r.count}× ${r.msg} · ${(r.pages || []).join(", ")} · ${(r.staff || []).join(", ")}${r.back ? " · came back" : ""}`));
      lines.push("");
    }
    if (st.layout.at) {
      lines.push("PAGE LAYOUT");
      let any = false;
      st.layout.routes.forEach((rt) => {
        const bits = WIDTHS.map((w) => { const r = st.layout.res.get(`${rt.hash}|${w.key}`); return r && r.status !== "ok" ? `${w.label}: ${r.short}` : ""; }).filter(Boolean);
        if (bits.length) { any = true; lines.push(`${rt.name} (${rt.hash}): ${bits.join(" · ")}`); }
      });
      if (!any) lines.push("Every page fits phone, iPad and computer widths.");
    }
    return lines.join("\n");
  }

  async function copy() {
    const text = report();
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* nothing more to try */ }
      ta.remove();
    }
    showToast("Report copied. Paste it into a message or email.");
  }

  /* ---------- Clicks ---------- */

  el.addEventListener("change", (e) => {
    if (e.target.matches("[data-fleet-days]")) { st.fleet.days = Number(e.target.value) || 7; loadFleet(); return; }
    if (e.target.matches("[data-fleet-fixed]")) { st.fleet.showFixed = e.target.checked; drawFleet(); }
  });

  el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-ph]");
    if (b) { if (b.dataset.ph === "run") run(); else copy(); return; }

    const fl = e.target.closest("[data-fleet]");
    if (fl) {
      if (fl.dataset.fleet === "refresh") loadFleet();
      else resolveErr(fl.dataset.id, fl.dataset.fleet === "undo", fl);
      return;
    }
    const fo = e.target.closest("[data-fleet-open]");
    if (fo) {
      const id = fo.dataset.fleetOpen;
      if (st.fleet.open.has(id)) st.fleet.open.delete(id); else st.fleet.open.add(id);
      drawFleet();
      return;
    }

    const lb = e.target.closest("[data-lay]");
    if (lb) {
      if (lb.dataset.lay === "stop") { st.layout.stop = true; lb.disabled = true; }
      else runLayout();
      return;
    }
    const lr = e.target.closest("[data-lay-row]");
    if (lr) {
      const h = lr.dataset.layRow;
      if (st.layout.open.has(h)) st.layout.open.delete(h); else st.layout.open.add(h);
      drawLayout();
      return;
    }

    const j = e.target.closest("[data-jump]");
    if (j) {
      st.open.add(j.dataset.jump);
      drawRow(j.dataset.jump);
      const row = el.querySelector(`.ph-row[data-id="${j.dataset.jump}"]`);
      if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const t = e.target.closest("[data-toggle]");
    if (t) {
      const id = t.dataset.toggle;
      if (st.open.has(id)) st.open.delete(id); else st.open.add(id);
      drawRow(id);
      return;
    }
    const a = e.target.closest("[data-act]");
    if (a) {
      const c = CHECKS.find((x) => x.id === a.dataset.act);
      const r = c && st.results.get(c.id);
      const act = r && r.actions && r.actions[Number(a.dataset.i)];
      if (!act) return;
      a.disabled = true;
      try { await act.fn(); } catch (err) { console.warn("Portal health action failed:", err); }
      runOne(c, makeCtx());   // check that one again
    }
  });

  run();
}

function injectCss() {
  if (document.getElementById("ph-css")) return;
  const s = document.createElement("style");
  s.id = "ph-css";
  s.textContent = `
.ph{max-width:980px}
.ph-hero{display:flex;flex-wrap:wrap;align-items:flex-start;gap:16px;margin:0 0 20px;padding:18px 20px;border:1px solid #e5e7eb;border-radius:18px;background:#fff}
.ph-hero.is-ok{background:linear-gradient(135deg,#f0fdf4,#fff 70%);border-color:#bbf7d0}
.ph-hero.is-warn{background:linear-gradient(135deg,#fffbeb,#fff 70%);border-color:#fde68a}
.ph-hero.is-bad{background:linear-gradient(135deg,#fef2f2,#fff 70%);border-color:#fecaca}
.ph-big{display:grid;place-items:center;flex:none;width:54px;height:54px;border-radius:50%;background:#94a3b8;color:#fff;font-size:26px;font-weight:700}
.ph-hero.is-ok .ph-big{background:#16a34a}.ph-hero.is-warn .ph-big{background:#d97706}.ph-hero.is-bad .ph-big{background:#dc2626}
.ph-hero.is-run .ph-big{background:none;border:4px solid #ccfbf1;border-top-color:#0f766e;animation:ph-rot .8s linear infinite}
.ph-hero-t{flex:1;min-width:220px}
.ph-hero-t h3{margin:2px 0 2px;font-size:20px;color:#0f172a}
.ph-hero-t p{margin:0;font-size:13.5px;color:#64748b}
.ph-hero-acts{display:flex;gap:8px;flex-wrap:wrap}
.ph-chips,.ph-attn{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.ph-chip{padding:2px 10px;border-radius:999px;font-size:12.5px;font-weight:600;background:#f1f5f9;color:#475569}
.ph-chip.is-bad{background:#fee2e2;color:#b91c1c}.ph-chip.is-warn{background:#fef3c7;color:#92400e}
.ph-chip.is-ok{background:#dcfce7;color:#166534}.ph-chip.is-info{background:#dbeafe;color:#1d4ed8}
.ph-jump{padding:5px 12px;border:1px solid #fecaca;border-radius:999px;background:#fff;color:#b91c1c;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.ph-jump.is-warn{border-color:#fde68a;color:#92400e}
.ph-jump:hover{background:#fff7ed}
.ph-group{margin:0 0 18px}
.ph-group header h3,.ph-head2 h3{margin:0;font-size:16px;color:#0f172a}
.ph-group header p,.ph-head2 p{margin:2px 0 8px;font-size:13px;color:#64748b}
.ph-head2{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:10px}
.ph-head2 p{max-width:620px}
.ph-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:8px}
.ph-tools select{padding:7px 10px;border:1px solid #cbd5e1;border-radius:10px;font:inherit;font-size:13.5px;background:#fff}
.ph-check{display:inline-flex;align-items:center;gap:6px;font-size:13.5px;color:#334155}
.ph-list{border:1px solid #e5e7eb;border-radius:14px;background:#fff;overflow:hidden}
.ph-row + .ph-row{border-top:1px solid #eef0f3}
.ph-sub{padding:8px 14px 5px;font-size:11.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#64748b;background:#f8fafc;border-top:1px solid #eef0f3}
.ph-sub:first-child{border-top:0}
.ph-row-h{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;border:0;background:none;font:inherit;text-align:left;cursor:pointer}
.ph-row-h:disabled{cursor:default}
.ph-row-h:not(:disabled):hover{background:#f8fafc}
.ph-row-h:focus-visible,.ph-err-h:focus-visible{outline:2px solid #0f766e;outline-offset:-2px}
.ph-dot{display:grid;place-items:center;flex:none;width:26px;height:26px;border-radius:50%;background:#e2e8f0;color:#475569;font-size:14px;font-weight:700}
.ph-row.is-ok .ph-dot,.ph-cell.is-ok .ph-dot{background:#dcfce7;color:#166534}
.ph-row.is-warn .ph-dot,.ph-cell.is-warn .ph-dot{background:#fef3c7;color:#92400e}
.ph-row.is-bad .ph-dot,.ph-cell.is-bad .ph-dot{background:#fee2e2;color:#b91c1c}
.ph-row.is-info .ph-dot,.ph-cell.is-info .ph-dot{background:#dbeafe;color:#1d4ed8}
.ph-row.is-run .ph-dot,.ph-cell.is-run .ph-dot{background:none;border:3px solid #ccfbf1;border-top-color:#0f766e;animation:ph-rot .8s linear infinite}
.ph-row-t{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.ph-row-t strong{font-size:14.5px;color:#0f172a;overflow-wrap:anywhere}
.ph-row-t small{font-size:13px;color:#475569;overflow-wrap:anywhere}
.ph-pill{flex:none;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;background:#f1f5f9;color:#64748b}
.ph-row.is-ok .ph-pill{background:#dcfce7;color:#166534}
.ph-row.is-warn .ph-pill{background:#fef3c7;color:#92400e}
.ph-row.is-bad .ph-pill,.ph-pill.is-bad{background:#fee2e2;color:#b91c1c}
.ph-row.is-info .ph-pill{background:#dbeafe;color:#1d4ed8}
.ph-chev{flex:none;width:8px;height:8px;border-right:2px solid #94a3b8;border-bottom:2px solid #94a3b8;transform:rotate(45deg);transition:transform .15s}
.ph-row.is-open .ph-chev,.ph-err.is-open .ph-chev{transform:rotate(-135deg)}
.ph-row-b{padding:0 16px 14px 52px;font-size:13.5px;color:#334155}
.ph-row-b ul{margin:0 0 8px;padding-left:18px}
.ph-row-b li{margin:2px 0;overflow-wrap:anywhere}
.ph-fix{margin:0 0 8px;padding:9px 12px;border-radius:10px;background:#f8fafc}
.ph-acts{display:flex;gap:8px;flex-wrap:wrap}
.ph-empty{padding:14px 16px;font-size:13.5px;color:#64748b}
.ph-empty.is-bad{color:#b91c1c}
.ph-err + .ph-err{border-top:1px solid #eef0f3}
.ph-err-h{display:flex;align-items:center;gap:12px;width:100%;padding:11px 14px;border:0;background:none;font:inherit;text-align:left;cursor:pointer}
.ph-err-h:hover{background:#f8fafc}
.ph-count{flex:none;min-width:40px;padding:2px 8px;border-radius:999px;background:#fee2e2;color:#b91c1c;font-size:12.5px;font-weight:700;text-align:center}
.ph-err.is-fixed .ph-count{background:#f1f5f9;color:#64748b}
.ph-err.is-fixed .ph-row-t strong{color:#64748b}
.ph-stack{margin:6px 0 10px;padding:8px 10px;border-radius:8px;background:#0f172a;color:#e2e8f0;font-size:12px;line-height:1.45;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto}
.ph-step{margin:0 0 8px;font-size:13.5px;color:#0f766e}
.ph-tablewrap{overflow-x:auto;border:1px solid #e5e7eb;border-radius:14px;background:#fff}
.ph-lay{width:100%;border-collapse:collapse;font-size:13.5px}
.ph-lay th{padding:10px 12px;text-align:left;font-size:12.5px;color:#475569;background:#f8fafc;border-bottom:1px solid #e5e7eb}
.ph-lay th small,.ph-lay td small{display:block;font-weight:400;font-size:11.5px;color:#94a3b8}
.ph-lay td{padding:9px 12px;border-top:1px solid #eef0f3;vertical-align:middle}
.ph-lay-r{cursor:pointer}
.ph-lay-r:hover{background:#f8fafc}
.ph-cell{white-space:nowrap}
.ph-cell .ph-dot{display:inline-grid;width:22px;height:22px;font-size:12px;margin-right:6px;vertical-align:middle}
.ph-lay-d td{background:#fbfcfd;font-size:13px;color:#334155}
.ph-lay-d p{margin:4px 0}
.ph-lay-d ul{margin:0 0 6px;padding-left:18px}
.ph-lay-d li{overflow-wrap:anywhere}
.ph-next{margin:4px 0 0;font-size:12.5px;color:#94a3b8}
@keyframes ph-rot{to{transform:rotate(360deg)}}
@media (max-width:640px){.ph-row-b{padding-left:16px}.ph-pill{display:none}.ph-hero-acts{width:100%}.ph-hero-acts .lh-btn{flex:1}}
@media (prefers-reduced-motion:reduce){.ph-hero.is-run .ph-big,.ph-row.is-run .ph-dot,.ph-cell.is-run .ph-dot{animation:none}}`;
  document.head.appendChild(s);
}
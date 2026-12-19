// System configuration → Portal health (#/settings/health). Admins only.
// Checks the connection, your login, this device and the clinic's data, and says in plain words what needs attention.
// Every check only reads: nothing is changed. A check your access doesn't allow says so instead of failing.
import { db, auth } from "./firebase-config.js";
import {
  collection, doc, getDocs, getDocFromServer, getCountFromServer, query, where, limit,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import {
  listProducts, listAllLots, getPlaces, listOpenContainers, machinePlan, machineAlert, expiryState, plural,
  listCounts, listInvestigations, listShortUsage, listRequests, awaitingApproval, reqNumber, listPos,
} from "./inventory-api.js";
import { readErrorLog, clearErrorLog, errorLogOn } from "./error-log.js";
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
  { key: "login", title: "Your login", sub: "Your sign-in to the portal." },
  { key: "device", title: "This device", sub: "Checked on the device you're using now. Each device can be different." },
  { key: "data", title: "Clinic data", sub: "Things that have been waiting too long, or could stop something working." },
];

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
    "This checks your own login. Staff with more access ticks, or a long photo link, may be closer to the limit.",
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
  const ua = navigator.userAgent;
  const name = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox"
    : /Safari\//.test(ua) ? "Safari" : "Browser";
  const ver = Number((ua.match(/(?:Edg|CriOS|Chrome|FxiOS|Firefox|Version)\/(\d+)/) || [])[1]) || 0;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iPad"
    : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "";
  const app = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const w = window.innerWidth, h = window.innerHeight;
  const details = [
    `${name}${ver ? ` ${ver}` : ""}${os ? ` on ${os}` : ""}${app ? " (added to the Home Screen)" : ""}`,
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
  if (!list.length) return { status: "ok", text: "No errors in the last 7 days." };
  const today = list.filter((e) => Date.now() - e.last < 864e5);
  const total = today.reduce((a, e) => a + (Number(e.n) || 1), 0);
  const details = list.slice().sort((a, b) => b.last - a.last).slice(0, 10).map((e) =>
    `${e.n > 1 ? `${e.n}× ` : ""}${e.msg} · ${e.page}${e.where ? ` · ${e.where}` : ""} · ${ago(e.last)}`);
  return {
    status: total >= 10 ? "bad" : today.length ? "warn" : "info",
    text: today.length ? `${plural(total, "error")} in the last 24 hours.`
      : `None today. ${plural(list.length, "different error")} earlier this week.`,
    details,
    fix: "These went wrong behind the scenes on this device. A few after a dropped connection are normal. The same one again and again is worth sending: press Copy report.",
    actions: [{ label: "Clear the list", fn: async () => { clearErrorLog(); } }],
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
  const st = { results: new Map(), open: new Set(), running: false, at: null };

  function draw() {
    el.innerHTML = `<div class="ph">
      <div class="ph-hero" data-role="hero"></div>
      ${GROUPS.map((g) => `<section class="ph-group">
        <header><h3>${esc(g.title)}</h3><p>${esc(g.sub)}</p></header>
        <div class="ph-list">${CHECKS.filter((c) => c.group === g.key).map((c) => `<div class="ph-row" data-id="${c.id}"></div>`).join("")}</div>
      </section>`).join("")}
      <p class="ph-next">Only reads: nothing is changed. Coming next: checks run on the server (scheduled jobs, email quota,
        every staff member's login), errors from every device in one place, and a layout check of each page on phone, iPad and computer sizes.</p>
    </div>`;
    CHECKS.forEach((c) => drawRow(c.id));
    drawHero();
  }

  function drawRow(id) {
    const row = el.querySelector(`.ph-row[data-id="${id}"]`);
    const c = CHECKS.find((x) => x.id === id);
    if (!row || !c) return;
    const r = st.results.get(id) || (st.running ? { status: "run", text: "" } : { status: "skip", text: "Not checked yet." });
    const more = !!((r.details && r.details.length) || r.fix || r.link || (r.actions && r.actions.length));
    const open = more && st.open.has(id);
    row.className = `ph-row is-${r.status}${open ? " is-open" : ""}`;
    row.innerHTML = `<button type="button" class="ph-row-h" data-toggle="${id}"${more ? "" : " disabled"} aria-expanded="${open}">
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
          ${(r.actions || []).map((a, i) => `<button type="button" class="lh-btn" data-act="${id}" data-i="${i}">${esc(a.label)}</button>`).join("")}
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
    const title = st.running ? `Checking… ${vals.length} of ${CHECKS.length}`
      : bad ? `${plural(bad, "problem")} need${bad === 1 ? "s" : ""} attention`
      : warn ? `${plural(warn, "thing")} to keep an eye on` : "Everything looks healthy";
    const attn = CHECKS.filter((c) => { const r = st.results.get(c.id); return r && (r.status === "bad" || r.status === "warn"); })
      .sort((a, b) => (st.results.get(a.id).status === "bad" ? 0 : 1) - (st.results.get(b.id).status === "bad" ? 0 : 1));
    hero.className = `ph-hero is-${tone}`;
    hero.innerHTML = `<span class="ph-big" aria-hidden="true">${tone === "run" ? "" : DOT[tone]}</span>
      <div class="ph-hero-t">
        <h3>${esc(title)}</h3>
        <p>${st.running ? "Running the checks. This takes a few seconds."
          : st.at ? `Checked at ${esc(st.at.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }))}, on this device` : ""}</p>
        <div class="ph-chips">${["bad", "warn", "ok", "info", "skip"].filter((s) => n(s))
          .map((s) => `<span class="ph-chip is-${s}">${esc(CHIP[s](n(s)))}</span>`).join("")}</div>
        ${attn.length && !st.running ? `<div class="ph-attn">${attn.map((c) =>
          `<button type="button" class="ph-jump is-${st.results.get(c.id).status}" data-jump="${c.id}">${esc(c.title)}</button>`).join("")}</div>` : ""}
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

  async function run() {
    if (st.running) return;
    st.running = true;
    st.results.clear();
    st.open.clear();
    draw();
    const ctx = makeCtx();
    // Connection first, so the speed checks aren't slowed down by everything else loading
    await Promise.all(CHECKS.filter((c) => c.group === "conn").map((c) => runOne(c, ctx)));
    await Promise.all(CHECKS.filter((c) => c.group !== "conn").map((c) => runOne(c, ctx)));
    st.running = false;
    st.at = new Date();
    if (el.isConnected) { CHECKS.forEach((c) => drawRow(c.id)); drawHero(); }
  }

  function report() {
    const lines = [`Portal health · ${(st.at || new Date()).toLocaleString("en-AU")}${staff && staff.name ? ` · ${staff.name}` : ""}`, ""];
    GROUPS.forEach((g) => {
      lines.push(g.title.toUpperCase());
      CHECKS.filter((c) => c.group === g.key).forEach((c) => {
        const r = st.results.get(c.id);
        if (!r) return;
        lines.push(`[${STATUS[r.status]}] ${c.title}: ${r.text || ""}`);
        (r.details || []).slice(0, 8).forEach((d) => lines.push(`    - ${d}`));
      });
      lines.push("");
    });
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

  el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-ph]");
    if (b) { if (b.dataset.ph === "run") run(); else copy(); return; }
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
.ph-group header h3{margin:0;font-size:16px;color:#0f172a}
.ph-group header p{margin:2px 0 8px;font-size:13px;color:#64748b}
.ph-list{border:1px solid #e5e7eb;border-radius:14px;background:#fff;overflow:hidden}
.ph-row + .ph-row{border-top:1px solid #eef0f3}
.ph-row-h{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;border:0;background:none;font:inherit;text-align:left;cursor:pointer}
.ph-row-h:disabled{cursor:default}
.ph-row-h:not(:disabled):hover{background:#f8fafc}
.ph-row-h:focus-visible{outline:2px solid #0f766e;outline-offset:-2px}
.ph-dot{display:grid;place-items:center;flex:none;width:26px;height:26px;border-radius:50%;background:#e2e8f0;color:#475569;font-size:14px;font-weight:700}
.ph-row.is-ok .ph-dot{background:#dcfce7;color:#166534}
.ph-row.is-warn .ph-dot{background:#fef3c7;color:#92400e}
.ph-row.is-bad .ph-dot{background:#fee2e2;color:#b91c1c}
.ph-row.is-info .ph-dot{background:#dbeafe;color:#1d4ed8}
.ph-row.is-run .ph-dot{background:none;border:3px solid #ccfbf1;border-top-color:#0f766e;animation:ph-rot .8s linear infinite}
.ph-row-t{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.ph-row-t strong{font-size:14.5px;color:#0f172a}
.ph-row-t small{font-size:13px;color:#475569}
.ph-pill{flex:none;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;background:#f1f5f9;color:#64748b}
.ph-row.is-ok .ph-pill{background:#dcfce7;color:#166534}
.ph-row.is-warn .ph-pill{background:#fef3c7;color:#92400e}
.ph-row.is-bad .ph-pill{background:#fee2e2;color:#b91c1c}
.ph-row.is-info .ph-pill{background:#dbeafe;color:#1d4ed8}
.ph-chev{flex:none;width:8px;height:8px;border-right:2px solid #94a3b8;border-bottom:2px solid #94a3b8;transform:rotate(45deg);transition:transform .15s}
.ph-row.is-open .ph-chev{transform:rotate(-135deg)}
.ph-row-b{padding:0 16px 14px 52px;font-size:13.5px;color:#334155}
.ph-row-b ul{margin:0 0 8px;padding-left:18px}
.ph-row-b li{margin:2px 0}
.ph-fix{margin:0 0 8px;padding:9px 12px;border-radius:10px;background:#f8fafc}
.ph-acts{display:flex;gap:8px;flex-wrap:wrap}
.ph-next{margin:4px 0 0;font-size:12.5px;color:#94a3b8}
@keyframes ph-rot{to{transform:rotate(360deg)}}
@media (max-width:640px){.ph-row-b{padding-left:16px}.ph-pill{display:none}.ph-hero-acts{width:100%}.ph-hero-acts .lh-btn{flex:1}}
@media (prefers-reduced-motion:reduce){.ph-hero.is-run .ph-big,.ph-row.is-run .ph-dot{animation:none}}`;
  document.head.appendChild(s);
}
// Reporting → patient lists: Packages left, Skin Scripts expiring, New patients not back.
// The lists are worked out by Apps Script (action "reports"); contacts are logged in Firestore report_contacts.
// Each list has summary cards, two breakdowns you can click to filter by, and the patients.
import { db, auth } from "./firebase-config.js";
import { collection, doc, getDocs, query, where, setDoc, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import { showToast, getInitials, hueFromString } from "./utils.js";
import { downloadCsv } from "./reports.js";
import { saveList } from "./concierge-list.js";
import { openSmsDialog } from "./sms-dialog.js";

const MAX_SEND = 250;   // the most one list can hold (concierge-list.js)
const idOf = (r) => (r && r.id ? String(r.id) : "");
// Making campaign drafts needs Marketing access (checked again by Apps Script)
async function canMarket() {
  try {
    const c = (await auth.currentUser.getIdTokenResult()).claims || {};
    return String(c.staffRole || "").toLowerCase() === "admin" || (Array.isArray(c.perms) && c.perms.includes("marketing.manage"));
  } catch { return false; }
}

export const PATIENT_TABS = [["packages", "Packages left"], ["ssp", "Skin Scripts expiring"], ["newpts", "New patients not back"]];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayKey = () => keyOf(new Date());
const parse = (k) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const addDays = (k, n) => { const d = parse(k); d.setDate(d.getDate() + n); return keyOf(d); };
const nice = (k) => { const d = parse(k); return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : ""; };
const between = (a, b) => { const x = parse(a), y = parse(b); return x && y ? Math.round((y - x) / 864e5) : null; };
const money = (n) => `$${Math.round(n).toLocaleString("en-AU")}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const rel = (d) => (d === null ? "" : d === 0 ? "today" : d > 0 ? `in ${plural(d, "day")}` : `${plural(-d, "day")} ago`);

const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  users: ic('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
  cal: ic('<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>'),
  money: ic('<line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>'),
  clock: ic('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
  alert: ic('<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
  chat: ic('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
  spark: ic('<path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/>'),
  phone: ic('<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>'),
  mail: ic('<path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/>'),
  doc: ic('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'),
};

const OUTCOMES = [["booked", "Booked"], ["spoke", "Spoke to them"], ["message", "Left a message"],
  ["sent", "Sent a text or email"], ["callback", "Call back later"], ["not_interested", "Not interested"]];
const OUT = Object.fromEntries(OUTCOMES);

// The same key on every list, safe for a Firestore document ID
const rowKey = (r) => String(r.id || `ptt_${r.ptt || r.name}`).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120);

const RECENT = 14 * 864e5;
const HOW = { call: "Called", text: "Texted", email: "Emailed" };

// Off the list for now: a logged contact (not interested until changed, call back until the date, anything else
// for 14 days), or anything sent from Task Manager, the patient page or Recall in the last 14 days
function contacted(c, sent, today) {
  if (c && c.outcome === "callback") return !!c.until && c.until > today;
  if (c && c.outcome === "not_interested") return true;
  if (c && c.at && Date.now() - c.at.getTime() < RECENT) return true;
  return !!(sent && Date.now() - Date.parse(sent.at) < RECENT);
}

async function loadContacts(kind) {
  const snap = await getDocs(query(collection(db, "report_contacts"), where("list", "==", kind)));
  const m = new Map();
  snap.forEach((d) => {
    const x = d.data() || {};
    m.set(String(x.key || ""), { ...x, at: x.at && typeof x.at.toDate === "function" ? x.at.toDate() : null });
  });
  return m;
}

/* ---------- Shared pieces ---------- */
const patientCell = (r) => {
  const name = r.name || "Patient";
  const tel = String(r.mobile || "").replace(/\s/g, "");
  const flags = `${r.dnc ? '<span class="inv-flag is-bad">Do not contact</span>' : ""}${
    r.id ? "" : '<span class="inv-flag is-warn" title="No Patient ID, or it isn\'t in the Patient List">Not linked</span>'}`;
  return `<div class="pr-who"><span class="pr-av" style="--h:${hueFromString(name)}">${esc(getInitials(name))}</span>
    <div>${r.id ? `<a class="pr-name" href="#/patient/${encodeURIComponent(r.id)}">${esc(name)}</a>` : `<span class="pr-name">${esc(name)}</span>`}
      <div class="pr-meta">${tel ? `<a href="tel:${esc(tel)}">${I.phone}${esc(r.mobile)}</a>` : ""}${
        r.email ? `<a href="mailto:${esc(r.email)}">${I.mail}${esc(r.email)}</a>` : ""}</div>
      ${flags ? `<div class="pr-flags">${flags}</div>` : ""}</div></div>`;
};
const pill = (cls, text) => `<span class="pr-pill is-${cls}">${esc(text)}</span>`;
const lastCell = (r, today) => {
  if (!r.last) return '<span class="muted">—</span>';
  const d = -between(today, r.last);
  return `${esc(nice(r.last))}<br>${pill(d > 180 ? "bad" : d > 90 ? "warn" : "ok", rel(-d))}`;
};
const nextCell = (r) => (r.next ? `${esc(nice(r.next))}${(r.nextSvc || []).length ? `<span class="pr-sub">${esc(r.nextSvc.join(", "))}</span>` : ""}`
  : '<span class="muted">Nothing booked</span>');
const sum = (list, f) => list.reduce((a, x) => a + (Number(f(x.r)) || 0), 0);

// New patients: a consult (or a Medicare item / review) only, or what they had
const consultOnly = (r) => (r.firstSvc || []).length > 0 && r.firstSvc.every((s) => /consult|medicare|review/i.test(s));
const firstKind = (r) => (consultOnly(r) ? "Consult only"
  : (r.firstCat || []).find((c) => !/consult|^other$|^add ons$/i.test(c)) || "Other treatment");
const expBucket = (r, today) => {
  const d = between(today, r.expires);
  return d === null ? "No expiry" : d <= 30 ? "Within 30 days" : d <= 90 ? "31 to 90 days" : "Later";
};
const sspBucket = (r, today) => {
  const d = between(today, r.expires);
  return d >= 0 ? "Expires in the next 30 days" : d >= -30 ? "Expired in the last 30 days"
    : d >= -90 ? "Expired 1 to 3 months ago" : "Expired 3 to 12 months ago";
};

// Is anything booked between two dates (inclusive)? Blank From = today, blank To = no end.
// upcoming = every future booking date; next = only the earliest one
function bookedBetween(r, from, to, today) {
  let a = from || today, b = to || "9999-12-31";
  if (b < a) [a, b] = [b, a];
  const dates = Array.isArray(r.upcoming) ? r.upcoming : r.next ? [r.next] : [];
  return dates.some((d) => d >= a && d <= b);
}

// Filters on every list
const SHARED = [
  { k: "dnc", type: "check", label: "Hide do not contact", def: false },
  { k: "via", type: "select", label: "Contact by", def: "any", options: [["any", "Any"], ["mobile", "Has a mobile"], ["email", "Has an email"]] },
];
const sharedOk = (r, f) => (!f.dnc || !r.dnc) && (f.via === "any" || (f.via === "mobile" ? !!r.mobile : !!r.email));
// A choice list from the patients on the list ("Anyone", then each name A–Z)
const choicesOf = (rows, of, all) => [["all", all],
  ...[...new Set(rows.map(of).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en-AU")).map((v) => [v, v])];

/* ---------- The three lists ---------- */
const LISTS = {
  packages: {
    intro: "Patients with visits still left on a package. They've already paid, so these are the easiest to bring back.",
    find: "Filter: patient, package or mobile",
    send: true,   // tick boxes → SMS or Email campaign
    filters: [
      { k: "book", type: "select", label: "Bookings", def: "none", tools: true, options: [["any", "Everyone"],
        ["none", "Nothing booked at all"], ["range", "Nothing booked between…"]] },
      { k: "bfrom", type: "date", label: "From", def: "", showIf: (f) => f.book === "range", range: (t) => [t, addDays(t, 730)] },
      { k: "bto", type: "date", label: "To", def: "", showIf: (f) => f.book === "range", range: (t) => [t, addDays(t, 730)] },
      { k: "exp", type: "select", label: "Expires", def: "any", options: [["any", "Any time"], ["30", "In the next 30 days"],
        ["60", "In the next 60 days"], ["90", "In the next 90 days"], ["none", "No expiry date"]] },
    ],
    match(r, f, today) {
      if (f.book === "none" && r.next) return false;
      if (f.book === "range" && bookedBetween(r, f.bfrom, f.bto, today)) return false;
      if (f.exp === "none") return !r.expires;
      if (f.exp !== "any") { const d = between(today, r.expires); return d !== null && d <= Number(f.exp); }
      return true;
    },
    sort: (a, b) => (a.expires || "9999").localeCompare(b.expires || "9999") || (b.value || 0) - (a.value || 0),
    cards(list, today) {
      const value = sum(list, (r) => r.value);
      const soon = list.filter((x) => { const d = between(today, x.r.expires); return d !== null && d <= 30; }).length;
      return [
        { v: new Set(list.map((x) => x.r.id || x.r.name)).size, l: "Patients", sub: plural(list.length, "package") + " with visits left", tone: "teal", icon: I.users },
        { v: sum(list, (r) => r.left), l: "Visits left", sub: "on these packages", tone: "violet", icon: I.cal },
        { v: value ? money(value) : "—", l: "Already paid for", sub: "the value of those visits", tone: "amber", icon: I.money },
        { v: soon, l: "Expire within 30 days", sub: soon ? "contact these first" : "none expiring soon", tone: soon ? "rose" : "slate", icon: I.alert },
      ];
    },
    groups: [
      { k: "exp", title: "Expires", order: ["Within 30 days", "31 to 90 days", "Later", "No expiry"], of: expBucket },
      { k: "pkg", title: "Package", of: (r) => r.pkg },
    ],
    head: ["Package", "Visits left", "Expires", "Last visit", "Next booking", "Value"],
    sorts: [(r) => r.pkg, (r) => Number(r.left), (r) => r.expires, (r) => r.last, (r) => r.next, (r) => Number(r.value)],
    cells: (r, today) => {
      const d = between(today, r.expires);
      return [
        `<strong>${esc(r.pkg)}</strong>${r.status ? `<span class="pr-sub">${esc(r.status)}</span>` : ""}`,
        `<span class="pr-big">${esc(r.left)}</span>${(r.lines || []).length
          ? `<span class="pr-sub">${esc(r.lines.map((l) => `${l.svc || "Service"} ×${l.left}`).join(", "))}</span>` : ""}`,
        r.expires ? `${esc(nice(r.expires))}<br>${pill(d <= 30 ? "bad" : d <= 90 ? "warn" : "ok", rel(d))}` : '<span class="muted">No expiry</span>',
        lastCell(r, today), nextCell(r), r.value ? `<strong>${esc(money(r.value))}</strong>` : "—",
      ];
    },
    csvHead: ["Package", "Status", "Visits left", "Services left", "Expires", "Value ($)"],
    csvRow: (r) => [r.pkg, r.status, r.left, (r.lines || []).map((l) => `${l.svc} x${l.left}`).join("; "), r.expires, r.value || ""],
  },

  ssp: {
    intro: "Patients whose most recent Skin Script has expired or is about to. A good reason to book a skin review.",
    filters: [
      { k: "win", type: "select", label: "Show", def: "both", tools: true, options: [["soon", "Expiring in the next 30 days"],
        ["recent", "Expired in the last 90 days"], ["both", "Both of those"], ["older", "Expired 3 to 12 months ago"], ["custom", "Choose dates"]] },
      { k: "from", type: "date", label: "Expires from", def: "", showIf: (f) => f.win === "custom", range: (t) => [addDays(t, -365), addDays(t, 120)] },
      { k: "to", type: "date", label: "to", def: "", showIf: (f) => f.win === "custom", range: (t) => [addDays(t, -365), addDays(t, 120)] },
      { k: "by", type: "select", label: "Made by", def: "all", dyn: (rows) => choicesOf(rows, (r) => r.by || "Not recorded", "Anyone") },
      { k: "seen", type: "select", label: "Last visit", def: "any", options: [["any", "Any time"], ["0-90", "In the last 3 months"],
        ["90-180", "3 to 6 months ago"], ["180-365", "6 to 12 months ago"], ["365-99999", "Over a year ago"]] },
      { k: "nb", type: "check", label: "Only patients with nothing booked", def: true },
    ],
    match(r, f, today) {
      if (f.nb && r.next) return false;
      if (f.by !== "all" && (r.by || "Not recorded") !== f.by) return false;
      if (f.seen !== "any") {
        const [lo, hi] = f.seen.split("-").map(Number);
        const s = r.last ? between(r.last, today) : 99999;
        if (s < lo || s > hi) return false;
      }
      if (f.win === "custom") return String(r.expires) >= (f.from || "0000") && String(r.expires) <= (f.to || "9999");
      const d = between(today, r.expires);
      if (d === null) return false;
      if (f.win === "soon") return d >= 0 && d <= 30;
      if (f.win === "recent") return d < 0 && d >= -90;
      if (f.win === "older") return d < -90 && d >= -365;
      return d >= -90 && d <= 30;
    },
    sort: (a, b, today) => Math.abs(between(today, a.expires)) - Math.abs(between(today, b.expires)),
    cards(list, today) {
      const soon = list.filter((x) => between(today, x.r.expires) >= 0).length;
      const stale = list.filter((x) => !x.r.last || between(x.r.last, today) > 180).length;
      return [
        { v: list.length, l: "Patients", sub: "due a Skin Script review", tone: "teal", icon: I.users },
        { v: soon, l: "Expiring soon", sub: "still valid for now", tone: "amber", icon: I.clock },
        { v: list.length - soon, l: "Expired", sub: "no current Skin Script", tone: list.length - soon ? "rose" : "slate", icon: I.alert },
        { v: stale, l: "Not seen in 6+ months", sub: "may need a full skin review", tone: "violet", icon: I.cal },
      ];
    },
    groups: [
      { k: "when", title: "When", of: sspBucket, order: ["Expires in the next 30 days", "Expired in the last 30 days",
        "Expired 1 to 3 months ago", "Expired 3 to 12 months ago"] },
      { k: "by", title: "Skin Script made by", of: (r) => r.by || "Not recorded" },
    ],
    head: ["Skin Script", "Expires", "Last visit", "Next booking"],
    sorts: [(r) => r.date, (r) => r.expires, (r) => r.last, (r) => r.next],
    cells: (r, today) => {
      const d = between(today, r.expires);
      return [
        `<strong>${esc(nice(r.date))}</strong>${r.by ? `<span class="pr-sub">by ${esc(r.by)}</span>` : ""}`,
        `${esc(nice(r.expires))}<br>${pill(d < -30 ? "bad" : d < 0 ? "warn" : "ok", d < 0 ? `Expired ${rel(d)}` : `Expires ${rel(d)}`)}`,
        lastCell(r, today), nextCell(r),
      ];
    },
    csvHead: ["Skin Script date", "Made by", "Expires"],
    csvRow: (r) => [r.date, r.by, r.expires],
  },

  newpts: {
    intro: "Patients who came in once and haven't been back, with nothing booked.",
    filters: [
      { k: "since", type: "select", label: "Their visit was", def: "30-180", tools: true, options: [["30-90", "1 to 3 months ago"],
        ["30-180", "1 to 6 months ago"], ["90-180", "3 to 6 months ago"], ["180-365", "6 to 12 months ago"],
        ["0-365", "In the last 12 months"], ["custom", "Choose dates"]] },
      { k: "from", type: "date", label: "From", def: "", showIf: (f) => f.since === "custom" },
      { k: "to", type: "date", label: "To", def: "", showIf: (f) => f.since === "custom" },
      { k: "staff", type: "select", label: "Seen by", def: "all", dyn: (rows) => choicesOf(rows, (r) => r.firstStaff, "Any clinician") },
      { k: "kind", type: "select", label: "Visit was for", def: "all",
        dyn: (rows) => [["all", "Anything"], ["Consult only", "Consult only"], ["treated", "Had a treatment"],
          ...choicesOf(rows.filter((r) => !consultOnly(r)), firstKind, "").slice(1)] },
    ],
    match(r, f, today) {
      if (f.staff !== "all" && r.firstStaff !== f.staff) return false;
      if (f.kind === "treated" && consultOnly(r)) return false;
      if (f.kind !== "all" && f.kind !== "treated" && firstKind(r) !== f.kind) return false;
      if (f.since === "custom") return String(r.first) >= (f.from || "0000") && String(r.first) <= (f.to || "9999");
      const [lo, hi] = String(f.since).split("-").map(Number);
      const d = between(r.first, today);
      return d !== null && d >= lo && d <= hi;
    },
    sort: (a, b) => String(b.first).localeCompare(String(a.first)),
    cards(list, today) {
      const n = list.length;
      const c = list.filter((x) => consultOnly(x.r)).length;
      const avg = n ? Math.round(sum(list, (r) => between(r.first, today)) / n) : 0;
      return [
        { v: n, l: "Didn't come back", sub: "one visit, nothing booked", tone: "teal", icon: I.users },
        { v: c, l: "Consult only", sub: n ? `${Math.round((c / n) * 100)}% didn't start treatment` : "", tone: "violet", icon: I.chat },
        { v: n - c, l: "Had a treatment", sub: "but haven't returned", tone: "amber", icon: I.spark },
        { v: n ? `${avg} days` : "—", l: "Since their visit", sub: "on average", tone: "slate", icon: I.clock },
      ];
    },
    groups: [
      { k: "kind", title: "Their visit was for", of: firstKind },
      { k: "staff", title: "Seen by", of: (r) => r.firstStaff },
    ],
    head: ["Their visit", "Treatment", "With"],
    sorts: [(r) => r.first, firstKind, (r) => r.firstStaff],
    cells: (r, today) => {
      const d = between(r.first, today);
      const kind = firstKind(r);
      return [
        `${esc(nice(r.first))}<br>${pill(d > 150 ? "bad" : d > 90 ? "warn" : "ok", rel(-d))}`,
        `<span class="pr-chip${kind === "Consult only" ? " is-consult" : ""}">${esc(kind)}</span>${
          (r.firstSvc || []).length ? `<span class="pr-sub">${esc(r.firstSvc.join(", "))}</span>` : ""}`,
        esc(r.firstStaff || "—"),
      ];
    },
    csvHead: ["Visit date", "Visit was for", "Treatment", "With"],
    csvRow: (r) => [r.first, firstKind(r), (r.firstSvc || []).join("; "), r.firstStaff],
  },
};
/* ---------- Sorting by a heading: Patient, the list's own columns, then Contact ---------- */
const lastContact = (x) => Math.max(x.c && x.c.at ? x.c.at.getTime() : 0, x.r.sent ? Date.parse(x.r.sent.at) || 0 : 0);
const sortVal = (L, i, x) => (i === 0 ? x.r.name : i > L.sorts.length ? lastContact(x) : L.sorts[i - 1](x.r));
// Blanks always go last; ties keep the list's usual order
function sortBy(rows, L, s) {
  const val = new Map(rows.map((x) => [x, sortVal(L, s.i, x)]));
  rows.sort((a, b) => {
    const p = val.get(a), q = val.get(b);
    if (!p || !q) return p ? -1 : q ? 1 : 0;
    return s.dir * (typeof p === "number" ? p - q
      : String(p).localeCompare(String(q), "en-AU", { numeric: true, sensitivity: "base" }));
  });
}
/* ---------- The page ---------- */
export function mountPatientReport(body, kind, staff) {
  const L = LISTS[kind];
  const st = { rows: [], contacts: new Map(), f: {}, q: "", done: false, pick: null, at: "", today: todayKey(), list: [],
    sel: new Set(), used: new Set(), canSend: false, sending: false, sort: null };
  const allFilters = () => L.filters.concat(SHARED);
  const defaults = () => { const f = {}; allFilters().forEach((x) => { f[x.k] = x.def; }); return f; };
  st.f = defaults();
  body.innerHTML = `<p class="muted rp-range">${esc(L.intro)}</p><div data-role="tools"></div><div data-role="out"></div>
    <div class="pr-sendbar" data-role="sendbar" hidden></div>`;
  const barEl = body.querySelector('[data-role="sendbar"]');
  const toolsEl = body.querySelector('[data-role="tools"]');
  const out = body.querySelector('[data-role="out"]');
  const gval = (g, r) => g.of(r, st.today) || "Not recorded";

  function drawTools() {
    const opt = (v, l, cur) => `<option value="${esc(v)}"${String(cur) === String(v) ? " selected" : ""}>${esc(l)}</option>`;
    toolsEl.innerHTML = `<div class="inv-tools rp-tools">
      ${allFilters().filter((x) => !x.showIf || x.showIf(st.f)).map((x) => {
        if (x.type === "date") {
          const [mn, mx] = x.range ? x.range(st.today) : [addDays(st.today, -365), st.today];
          return `<label class="rp-from">${esc(x.label)} <input class="fe-in" type="date" data-f="${x.k}" min="${mn}" max="${mx}"
            value="${esc(st.f[x.k] || "")}" /></label>`;
        }
        if (x.type === "check") {
          return `<label class="fe-check"><input type="checkbox" data-f="${x.k}"${st.f[x.k] ? " checked" : ""} /> ${esc(x.label)}</label>`;
        }
        const options = x.dyn ? x.dyn(st.rows) : x.options;
        // A remembered choice that's no longer on the list goes back to the default
        if (!options.some(([v]) => String(v) === String(st.f[x.k]))) st.f[x.k] = x.def;
        return `<label class="rp-from">${esc(x.label)} <select class="fb-select" data-f="${x.k}">${
          options.map(([v, l]) => opt(v, l, st.f[x.k])).join("")}</select></label>`;
      }).join("")}
      <input type="search" class="fe-input rp-find" data-f="q" placeholder="${esc(L.find || "Filter: patient or mobile")}" value="${esc(st.q)}" aria-label="Filter" />
      <label class="fe-check"><input type="checkbox" data-f="done"${st.done ? " checked" : ""} /> Show people already contacted</label>
      <button type="button" class="rc-link" data-act="reset">Reset</button>
      <span class="inv-spacer"></span>
      <button type="button" class="ff-btn" data-act="refresh">Refresh</button>
      <button type="button" class="ff-btn" data-act="csv">Export CSV</button>
    </div>`;
  }
  // The filters, search and "already contacted" → base; a clicked bar narrows base → list
  function compute() {
    const q = st.q.trim().toLowerCase();
    let hidden = 0;
    const base = [];
    st.rows.forEach((r) => {
      if (!sharedOk(r, st.f) || !L.match(r, st.f, st.today)) return;
      if (q && ![r.name, r.mobile, r.email, r.pkg].join(" ").toLowerCase().includes(q)) return;
      const c = st.contacts.get(rowKey(r));
      if (!st.done && contacted(c, r.sent, st.today)) { hidden++; return; }
      base.push({ r, c });
    });
    base.sort((a, b) => L.sort(a.r, b.r, st.today));
    if (st.sort) sortBy(base, L, st.sort);
    const g = st.pick && L.groups.find((x) => x.k === st.pick.g);
    const list = g ? base.filter((x) => gval(g, x.r) === st.pick.v) : base;
    return { base, list, hidden };
  }

  const cardHtml = (c) => `<div class="pr-card is-${c.tone || "teal"}"><span class="pr-card-i">${c.icon || ""}</span>
    <div><strong>${esc(String(c.v))}</strong><span>${esc(c.l)}</span>${c.sub ? `<small>${esc(c.sub)}</small>` : ""}</div></div>`;

  function breakHtml(g, base) {
    const counts = new Map();
    base.forEach((x) => { const v = gval(g, x.r); counts.set(v, (counts.get(v) || 0) + 1); });
    const rows = g.order ? g.order.filter((v) => counts.has(v)).map((v) => [v, counts.get(v)])
      : [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const top = rows.slice(0, 7);
    const rest = rows.slice(7).reduce((a, [, n]) => a + n, 0);
    const max = Math.max(1, ...top.map(([, n]) => n));
    return `<section class="pr-break"><h4>${esc(g.title)}</h4>${top.map(([v, n]) => {
      const on = st.pick && st.pick.g === g.k && st.pick.v === v;
      return `<button type="button" class="pr-bar${on ? " is-on" : ""}" data-pick="${esc(g.k)}" data-v="${esc(v)}"
          title="${on ? "Show everyone" : `Show only ${esc(v)}`}">
        <span class="pr-bar-l">${esc(v)}</span><span class="pr-bar-t"><span style="width:${Math.max(4, Math.round((n / max) * 100))}%"></span></span>
        <span class="pr-bar-n">${n}</span></button>`;
    }).join("")}${rest ? `<p class="pr-bar-more">+ ${rest} more in smaller groups</p>` : ""}</section>`;
  }

  const day = (d) => d.toLocaleDateString("en-AU", { day: "numeric", month: "short" });

    /* ---------- Text a patient from the list ---------- */
  const textBtn = (r, i) => {
    const why = !r.id ? "Not linked to a patient record" : !r.mobile ? "No mobile on file"
      : r.dnc && kind !== "packages" ? "Do not contact" : "";
    return `<button type="button" class="lh-btn pr-log" data-text="${i}"${why ? ` disabled title="${esc(why)}"` : ""}>${I.phone}<span>Text</span></button>`;
  };
  function textPatient(r) {
    const left = Number(r.left) || 0;
    const until = r.expires && r.expires >= st.today ? `, valid until ${nice(r.expires)}` : "";
    const draft = kind === "packages" && !r.next && left
      ? `Hi {First name}, it's Dermedica. You still have ${plural(left, "visit")} left on your package${until}. Reply or call us to book your next visit.` : "";
    openSmsDialog({ patient: { id: r.id, name: r.name, mobile: r.mobile }, draft, onSent: (text) => markSent(r, text) });
  }
  // Logged straight away, so nobody texts them again before the list refreshes
  async function markSent(r, text) {
    const key = rowKey(r);
    const cur = st.contacts.get(key);
    const now = new Date();
    const by = String((staff && staff.name) || "").slice(0, 120);
    const src = (PATIENT_TABS.find(([k]) => k === kind) || ["", "Patient list"])[1];
    st.rows.forEach((x) => { if (rowKey(x) === key) x.sent = { at: now.toISOString(), how: "text", by, src, what: "", auto: false }; });
    st.sel.delete(idOf(r));
    // "Not interested" and a call-back date still to come stay as they are
    const keep = cur && (cur.outcome === "not_interested" || (cur.outcome === "callback" && cur.until > st.today));
    if (!keep) {
      const data = { list: kind, key, patientId: r.id || "", patientName: String(r.name || "").slice(0, 120), outcome: "sent",
        note: `Texted: ${text}`.slice(0, 500), until: "", by, byUid: auth.currentUser ? auth.currentUser.uid : "", at: serverTimestamp() };
      try {
        await setDoc(doc(db, "report_contacts", `${kind}__${key}`), data);
        st.contacts.set(key, { ...data, at: now });
      } catch (err) {
        console.error("Text sent but not logged:", err);
        showToast("The text was sent, but it couldn't be logged on this list.");
      }
    }
    if (out.isConnected) redraw(true);
  }

  // The latest of: what was logged here, and what was sent from Task Manager, the patient page or Recall
  const contactCell = (c, s, i, r) => {
    const sentAt = s ? new Date(s.at) : null;
    const showSent = s && !isNaN(sentAt) && (!c || !c.at || sentAt > c.at);
    return `${c ? `<div class="rp-done"><span class="inv-flag ${c.outcome === "booked" ? "is-ok"
      : c.outcome === "not_interested" ? "is-bad" : "is-info"}">${esc(OUT[c.outcome] || c.outcome)}</span>
        <small>${esc([c.at ? day(c.at) : "", c.by,
          c.outcome === "callback" && c.until ? `call back ${nice(c.until)}` : ""].filter(Boolean).join(" · "))}</small>
        ${c.note ? `<small>“${esc(c.note)}”</small>` : ""}</div>` : ""}
      ${showSent ? `<div class="rp-done pr-sent"><span class="inv-flag ${s.auto ? "is-info" : "is-ok"}">${esc(HOW[s.how] || "Contacted")}${
          s.what ? ` · ${esc(s.what)}` : ""}</span>
        <small>${esc([day(sentAt), s.by, s.src].filter(Boolean).join(" · "))}${s.auto ? " · automatic" : ""}</small></div>` : ""}
      <div class="pr-acts">${textBtn(r, i)}
        <button type="button" class="lh-btn pr-log" data-log="${i}">${I.chat}<span>${c ? "Update" : "Log contact"}</span></button></div>`;
  };
  const headCell = (h, i) => {
    const on = st.sort && st.sort.i === i;
    const up = on && st.sort.dir > 0;
    return `<th aria-sort="${on ? (up ? "ascending" : "descending") : "none"}"><button type="button"
      class="pr-sort${on ? " is-on" : ""}" data-sort="${i}">${esc(h)}<span aria-hidden="true">${on ? (up ? "▲" : "▼") : "↕"}</span></button></th>`;
  };
  // Redraws without losing your place in the scrolling list
  function redraw(keepTop) {
    const a = out.querySelector(".rp-scroll");
    const x = a ? a.scrollLeft : 0, y = a && keepTop ? a.scrollTop : 0;
    draw();
    const b = out.querySelector(".rp-scroll");
    if (b) { b.scrollLeft = x; b.scrollTop = y; }
  }
  function draw() {
    const { base, list, hidden } = compute();
    st.list = list;
    const g = st.pick && L.groups.find((x) => x.k === st.pick.g);
    const shown = list.slice(0, 500);
    const heads = ["Patient", ...L.head, "Contact"];
    out.innerHTML = `
      <div class="pr-cards">${L.cards(list, st.today).map(cardHtml).join("")}</div>
      ${base.length ? `<div class="pr-breaks">${L.groups.map((x) => breakHtml(x, base)).join("")}</div>` : ""}
      <div class="pr-listhead"><strong>${plural(new Set(list.map((x) => x.r.id || x.r.name)).size, "patient")}</strong>
        ${g ? `<span class="pr-chip is-consult">${esc(g.title)}: ${esc(st.pick.v)}</span>
          <button type="button" class="rc-link" data-act="unpick">Show everyone</button>` : ""}
        ${hidden ? `<span class="muted">· ${hidden} contacted recently (hidden)</span>` : ""}
        <span class="inv-spacer"></span>
        ${st.at ? `<small class="muted">Worked out at ${esc(new Date(st.at).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }))}</small>` : ""}
      </div>
      ${list.length ? `<section class="tb-card"><div class="rp-scroll"><table class="inv-table rp-table pr-table">
          <thead><tr>${L.send && st.canSend ? '<th class="pr-tick"><input type="checkbox" data-selall aria-label="Tick everyone on this list" title="Tick everyone on this list" /></th>' : ""}${heads.map(headCell).join("")}</tr></thead>
          <tbody>${shown.map((x, i) => {
            const cells = [patientCell(x.r), ...L.cells(x.r, st.today), contactCell(x.c, x.r.sent, i, x.r)];
            return `<tr>${tickCell(x.r)}${cells.map((c, j) => `<td data-label="${esc(heads[j])}"${j === cells.length - 1 ? ' class="pr-contact"' : ""}>${c}</td>`).join("")}</tr>`;
          }).join("")}</tbody>
        </table></div>${list.length > 500 ? `<p class="muted rp-note">Showing the first 500. Export CSV for all ${list.length}.</p>` : ""}</section>`
        : `<div class="tm-empty">${hidden ? "Everyone here has been contacted. 👍" : "Nobody matches. 👍"}</div>`}`;
    drawSel();
  }
  /* ---------- Tick patients → SMS or Email campaign ---------- */
  const tickCell = (r) => {
    if (!L.send || !st.canSend) return "";
    const id = idOf(r);
    return `<td class="pr-tick"><input type="checkbox" ${id ? `data-sel="${esc(id)}"` : 'disabled title="Not linked to a patient record"'}
      aria-label="Tick ${esc(r.name || "patient")}" /></td>`;
  };
  const listIds = () => [...new Set(st.list.map((x) => idOf(x.r)).filter(Boolean))];
  // One entry per ticked patient, however many packages they have
  function ticked() {
    const m = new Map();
    st.rows.forEach((r) => {
      const id = idOf(r);
      if (!id || !st.sel.has(id)) return;
      const x = m.get(id) || { r, pkgs: [] };
      if (r.pkg && !x.pkgs.includes(r.pkg)) x.pkgs.push(r.pkg);
      m.set(id, x);
    });
    return [...m.values()];
  }

  // Updates the boxes and the bar without redrawing the table
  function drawSel() {
    if (!L.send || !st.canSend) { barEl.hidden = true; return; }
    out.querySelectorAll("[data-sel]").forEach((b) => { b.checked = st.sel.has(b.dataset.sel); });
    const ids = listIds();
    const on = ids.filter((id) => st.sel.has(id)).length;
    const all = out.querySelector("[data-selall]");
    if (all) {
      all.disabled = !ids.length;
      all.checked = !!ids.length && on === ids.length;
      all.indeterminate = on > 0 && on < ids.length;
    }
    const t = ticked();
    barEl.hidden = !t.length;
    if (!t.length) { barEl.innerHTML = ""; return; }
    const mob = t.filter((x) => x.r.mobile).length;
    const em = t.filter((x) => x.r.email).length;
    const dnc = t.filter((x) => x.r.dnc).length;
    const away = t.length - on;
    const off = (n) => (st.sending || !n ? " disabled" : "");
    barEl.innerHTML = `<strong>${plural(t.length, "patient")} ticked</strong>
      <small>${[`${mob} with a mobile`, `${em} with an email`, dnc ? `${dnc} do not contact (will be left out)` : "",
        away ? `${away} not showing with these filters` : ""].filter(Boolean).join(" · ")}</small>
      <button type="button" class="ff-btn is-primary" data-send="sms"${off(mob)}>Create an SMS Campaign</button>
      <button type="button" class="ff-btn is-primary" data-send="email"${off(em)}>Create an Email Campaign</button>
      <button type="button" class="rc-link" data-act="selclear">Clear</button>`;
  }

  function tickOne(id, on) {
    if (!on) st.sel.delete(id);
    else if (st.sel.size >= MAX_SEND) showToast(`Up to ${MAX_SEND} patients in one campaign.`);
    else st.sel.add(id);
    drawSel();
  }
  function tickAll(on) {
    const ids = listIds();
    if (!on) { ids.forEach((id) => st.sel.delete(id)); drawSel(); return; }
    // A long list goes in groups: patients already put in a draft are skipped the next time
    const left = ids.filter((id) => !st.used.has(id));
    (ids.length > MAX_SEND && left.length ? left : ids).forEach((id) => { if (st.sel.size < MAX_SEND) st.sel.add(id); });
    if (ids.some((id) => !st.sel.has(id))) {
      showToast(`${st.sel.size} ticked. One campaign takes up to ${MAX_SEND}: make it, press Clear, then tick all again for the next group.`);
    }
    drawSel();
  }

  async function sendTicked(what) {
    const t = ticked();
    if (st.sending || !t.length) return;
    const kindName = what === "sms" ? "SMS" : "Email";
    const tab = window.open("", "_blank");   // opened now, so the browser doesn't block it
    st.sending = true;
    drawSel();
    try {
      const label = (PATIENT_TABS.find(([k]) => k === kind) || ["", "Patient list"])[1];
      const listId = await saveList({
        title: `${label}, ${nice(st.today)}`,
        rows: t.map((x) => ({ pid: idOf(x.r), name: x.r.name, services: x.pkgs })),
      });
      const res = await callApi({ action: "marketing", op: what === "sms" ? "smsDraftFromList" : "emailDraftFromList", listId });
      if (res.problem) throw new Error(res.problem);
      t.forEach((x) => st.used.add(idOf(x.r)));
      const hash = `#/tasks/marketing/campaigns/${encodeURIComponent(res.campaignId)}`;
      if (tab) { tab.opener = null; tab.location.href = new URL(hash, location.href).href; } else location.hash = hash;
      const n = Number(res.count) || 0;
      showToast(`${kindName} draft made for ${plural(n, "patient")}${n < t.length ? ` (${t.length - n} couldn't be added)` : ""}. Finish and send it from there.`);
    } catch (err) {
      console.error(`${kindName} draft not made:`, err);
      if (tab) tab.close();
      showToast(err.code === "permission-denied" ? "Couldn't save the list. It may need Calendar access."
        : err.code === "FORBIDDEN" ? "Making campaigns needs Marketing access."
        : err.code === "BAD_REQUEST" ? "The server hasn't been updated yet. In Apps Script, deploy a new version."
        : err.message || `Couldn't make the ${kindName} draft. Try again.`);
    } finally {
      st.sending = false;
      if (barEl.isConnected) drawSel();
    }
  }
  async function load(fresh = false) {
    const t0 = Date.now();
    const note = "The first time can take up to a minute or two: it reads the whole appointment book. After that it's quick for 10 minutes.";
    out.innerHTML = `<div class="tm-empty"><strong>Working it out…</strong><br><small class="muted" data-role="secs">${esc(note)}</small></div>`;
    const tick = setInterval(() => {
      const el = out.querySelector('[data-role="secs"]');
      if (!el) { clearInterval(tick); return; }
      const s = Math.round((Date.now() - t0) / 1000);
      if (s >= 5) el.textContent = `${s} seconds… ${note}`;
    }, 1000);
    try {
      const [res, contacts, canSend] = await Promise.all([
        callApi({ action: "reports", op: kind, fresh }),
        loadContacts(kind).catch((err) => { console.warn("Contacts not loaded:", err); return new Map(); }),
        L.send ? canMarket() : false,
      ]);
      if (!out.isConnected) return;
      if (res.problem) { out.innerHTML = `<div class="tm-empty is-error">${esc(res.problem)}</div>`; return; }
      Object.assign(st, { rows: Array.isArray(res.rows) ? res.rows : [], at: res.at || "", today: res.today || todayKey(), contacts });
      st.canSend = canSend;
      const still = new Set(st.rows.map(idOf));
      st.sel = new Set([...st.sel].filter((id) => still.has(id)));
      drawTools();
      draw();
    } catch (err) {
      console.error(`${kind} report failed:`, err);
      if (!out.isConnected) return;
      out.innerHTML = `<div class="tm-empty is-error">${esc(err && err.code === "FORBIDDEN"
        ? "You don't have access to patient lists. Ask an Admin to tick “Reporting: patient lists” for your role."
        : err && (err.code === "INVALID_PIN" || err.code === "BAD_REQUEST")
          ? "The server hasn't been updated yet. In Apps Script, deploy a new version."
          : (err && err.message) || "Couldn't load the report. Try again.")}</div>`;
    } finally {
      clearInterval(tick);
    }
  }

  function logContact(r) {
    const key = rowKey(r);
    const cur = st.contacts.get(key);
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog inv-dlg";
    dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>${esc(r.name || "Patient")}</h3>
        <p>${esc([r.mobile, r.email].filter(Boolean).join(" · ") || "No contact details on file")}</p></div>
      ${r.dnc ? `<p class="tb-info">They're on the do-not-contact list.${kind === "packages" ? " You can still contact them about visits they've already paid for." : ""}</p>` : ""}
      ${cur ? `<p class="muted">Last time: ${esc(OUT[cur.outcome] || cur.outcome)}${cur.by ? ` · ${esc(cur.by)}` : ""}${cur.note ? ` · “${esc(cur.note)}”` : ""}</p>` : ""}
      <div class="lh-field"><span class="lh-label">What happened?</span>
        <div class="pr-outs">${OUTCOMES.map(([v, l]) => `<label class="fe-check"><input type="radio" name="out" value="${v}" /> ${esc(l)}</label>`).join("")}</div></div>
      <label class="lh-field" data-role="when" hidden><span class="lh-label">Call back on</span>
        <input class="fe-input" type="date" name="until" min="${addDays(todayKey(), 1)}" /></label>
      <label class="lh-field"><span class="lh-label">Note (optional)</span>
        <textarea name="note" rows="2" maxlength="500" placeholder="e.g. Away until March, will book then"></textarea></label>
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Save</button>
      </div></form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener("close", () => dlg.remove());
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    const when = dlg.querySelector('[data-role="when"]');
    form.addEventListener("change", (e) => { if (e.target.name === "out") when.hidden = e.target.value !== "callback"; });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const outcome = (form.querySelector('[name="out"]:checked') || {}).value || "";
      const until = form.elements.until.value;
      const note = form.elements.note.value.trim().slice(0, 500);
      err.hidden = true;
      if (!outcome) { err.textContent = "Choose what happened."; err.hidden = false; return; }
      if (outcome === "callback" && !(until > todayKey())) { err.textContent = "Choose a call-back date after today."; err.hidden = false; return; }
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      const data = {
        list: kind, key, patientId: r.id || "", patientName: String(r.name || "").slice(0, 120), outcome, note,
        until: outcome === "callback" ? until : "", by: String((staff && staff.name) || "").slice(0, 120),
        byUid: auth.currentUser ? auth.currentUser.uid : "", at: serverTimestamp(),
      };
      try {
        await setDoc(doc(db, "report_contacts", `${kind}__${key}`), data);
        st.contacts.set(key, { ...data, at: new Date() });
        st.sel.delete(idOf(r));   // just contacted: not in the next campaign unless ticked again
        dlg.close();
        showToast(outcome === "booked" ? "Saved. They come off the list once the booking is in the appointment book." : "Saved.");
        redraw(true);
      } catch (ex) {
        console.error("Contact not saved:", ex);
        err.textContent = ex && ex.code === "permission-denied"
          ? "Couldn't save. Check the report_contacts Firestore rule has been published." : "Couldn't save. Try again.";
        err.hidden = false;
        btn.disabled = false;
      }
    });
    dlg.showModal();
  }

  function exportCsv() {
    const { list } = compute();
    if (!list.length) { showToast("Nothing to export."); return; }
    downloadCsv(`${kind}-${st.today}.csv`, [
      ["Patient", "Patient ID", "Mobile", "Email", "Do not contact", ...L.csvHead, "Last visit", "Next booking",
        "Contact", "Contacted on", "Contacted by", "Note", "Last message", "Sent on", "Sent by"],
      ...list.map(({ r, c }) => {
        const s = r.sent;
        return [r.name, r.ptt || r.id, r.mobile, r.email, r.dnc ? "Yes" : "", ...L.csvRow(r), r.last || "", r.next || "",
          c ? OUT[c.outcome] || c.outcome : "", c && c.at ? keyOf(c.at) : "", c ? c.by || "" : "", c ? c.note || "" : "",
          s ? `${HOW[s.how] || "Contacted"}${s.what ? ` (${s.what})` : ""} · ${s.src}${s.auto ? " (automatic)" : ""}` : "",
          s ? String(s.at).slice(0, 10) : "", s ? s.by || "" : ""];
      }),
    ]);
  }

  body.addEventListener("change", (e) => {
    if (e.target.matches("[data-selall]")) { tickAll(e.target.checked); return; }
    if (e.target.matches("[data-sel]")) { tickOne(e.target.dataset.sel, e.target.checked); return; }
    const k = e.target.dataset.f;
    if (!k || k === "q") return;
    if (k === "done") st.done = e.target.checked;
    else { st.f[k] = e.target.type === "checkbox" ? e.target.checked : e.target.value; st.pick = null; }
    if ((allFilters().find((x) => x.k === k) || {}).tools) drawTools();
    draw();
  });
  let qTimer = null;
  body.addEventListener("input", (e) => {
    if (e.target.dataset.f !== "q") return;
    st.q = e.target.value;
    clearTimeout(qTimer);
    qTimer = setTimeout(draw, 200);
  });
  body.addEventListener("click", (e) => {
    const sb = e.target.closest("[data-send]");
    if (sb) { sendTicked(sb.dataset.send); return; }
    if (e.target.closest('[data-act="selclear"]')) { st.sel.clear(); drawSel(); return; }

    const so = e.target.closest("[data-sort]");
    if (so) {
      const i = Number(so.dataset.sort);
      const cur = st.sort && st.sort.i === i ? st.sort : null;
      // Numbers start with the biggest, names and dates with the first
      const first = typeof st.list.map((x) => sortVal(L, i, x)).find(Boolean) === "number" ? -1 : 1;
      st.sort = !cur ? { i, dir: first } : cur.dir === first ? { i, dir: -first } : null;
      redraw(false);
      const b = out.querySelector(`[data-sort="${i}"]`);
      if (b) b.focus({ preventScroll: true });
      return;
    }

    const pk = e.target.closest("[data-pick]");
    if (pk) {
      const same = st.pick && st.pick.g === pk.dataset.pick && st.pick.v === pk.dataset.v;
      st.pick = same ? null : { g: pk.dataset.pick, v: pk.dataset.v };
      draw();
      return;
    }
    if (e.target.closest('[data-act="unpick"]')) { st.pick = null; draw(); return; }
    if (e.target.closest('[data-act="reset"]')) {
      Object.assign(st, { f: defaults(), q: "", done: false, pick: null, sort: null });
      drawTools();
      draw();
      return;
    }
    const tx = e.target.closest("[data-text]");
    if (tx) { const x = st.list[Number(tx.dataset.text)]; if (x) textPatient(x.r); return; }
    
    const lg = e.target.closest("[data-log]");
    if (lg) { const x = st.list[Number(lg.dataset.log)]; if (x) logContact(x.r); return; }
    if (e.target.closest('[data-act="refresh"]')) { load(true); return; }
    if (e.target.closest('[data-act="csv"]')) exportCsv();
  });

  drawTools();
  load();
}
// Settings → System emails: the emails the portal sends to staff by itself, built from cards like Email flows.
// Each one starts from a moment in the portal (a docket scanned, an order not delivered…) and runs its cards top to bottom.
// Saved in system_emails/<id>. Apps Script sends them, and stops each one by itself when the moment is finished
// (the delivery is received, the sheet is saved…). While testing, every email goes to whoever turned it on.
// Anything no live system email picks up still gets the built-in email.

import { db } from "./firebase-config.js";
import {
  collection, doc, getDoc, getDocs, addDoc, updateDoc, serverTimestamp, query, where, limit, orderBy,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import { createRichEditor } from "./rich-editor.js";
import { hydrateRichImages } from "./rich-html.js";
import { openImagePicker } from "./image-bank.js";
import { getLetterhead } from "./form-templates.js";
import {
  fillTemplate, fillTemplateHtml, emailShell, clinicDetails, subjectHtml, EMAIL_BACKGROUNDS, EMAIL_ACCENTS,
} from "./task-tokens.js";
import { fetchStaffList } from "./task-types.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";
import { settingsHeaderHtml } from "./settings.js";

const COL = "system_emails";
const RUNS = "system_email_runs";
const BASE = "#/settings/system-emails";
const MAX_STEPS = 40;
const MAX_DEPTH = 3;
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  mail: ic('<rect x="3" y="5" width="18" height="14" rx="2"/><polyline points="3 7 12 13 21 7"/>'),
  clock: ic('<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>'),
  branch: ic('<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10"/><path d="M18 11c0 4-6 3-12 6"/>'),
  check: ic('<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>'),
  stop: ic('<circle cx="12" cy="12" r="9"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/>'),
  plus: ic('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
  back: ic('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>'),
  trash: ic('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
  copy: ic('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  up: ic('<polyline points="18 15 12 9 6 15"/>'),
  down: ic('<polyline points="6 9 12 15 18 9"/>'),
  chev: ic('<polyline points="9 18 15 12 9 6"/>'),
  box: ic('<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><polyline points="3 8 12 13 21 8"/><line x1="12" y1="13" x2="12" y2="21"/>'),
  receipt: ic('<path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="9" y1="12" x2="15" y2="12"/>'),
  truck: ic('<rect x="1" y="6" width="14" height="11" rx="1"/><path d="M15 9h4l3 3v5h-7"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>'),
  lock: ic('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  swap: ic('<polyline points="17 3 21 7 17 11"/><path d="M3 7h18"/><polyline points="7 13 3 17 7 21"/><path d="M21 17H3"/>'),
  undo: ic('<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>'),
  search: ic('<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.6" y2="16.6"/>'),
  cash: ic('<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="3"/>'),
  tasks: ic('<polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>'),
  notes: ic('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/>'),
  social: ic('<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/>'),
  flow: ic('<circle cx="6" cy="5" r="2"/><circle cx="18" cy="19" r="2"/><path d="M8 5h6a4 4 0 0 1 0 8H10a4 4 0 0 0 0 8h6"/>'),
  sun: ic('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: ic('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
  syringe: ic('<path d="M18 2l4 4"/><path d="M17 7l3-3"/><path d="M19 9L8.7 19.3a1 1 0 0 1-1.4 0l-2.6-2.6a1 1 0 0 1 0-1.4L15 5"/><path d="M9 11l4 4"/><path d="M5 19l-3 3"/>'),
  alert: ic('<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
  list: ic('<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>'),
};

/* ===================== Moments: what can start a system email ===================== */
// Apps Script has a matching definition for each (which records, when it starts, when it's finished).
// "tick" is the Staff → Roles & access tick whose holders get it by default.

const MOMENTS = [
  {
    key: "docket.waiting", group: "Scanner", icon: "box", label: "A delivery docket is scanned", short: "Delivery docket",
    record: "docket", tick: ["notify.docket", "Delivery dockets"], photo: true,
    people: [["scannedBy", "Whoever scanned it"]],
    blanks: [["Supplier", "Example Supplies"], ["PO number", "PO-EXS-12042026"], ["Docket number", "INV-88213"],
      ["Scanned by", "Reception"], ["Scanned at", "4 Dec, 10:42 am"], ["Item count", "6"], ["Days waiting", "2 days"]],
    blocks: ["Docket table", "Receive button", "Steps"], need: "Receive button", button: "Receive this delivery",
    fields: [["supplier", "Supplier", "text"], ["items", "Number of items", "number"],
      ["transfer", "It's an internal transfer from JT storage", "bool"], ["linked", "It's linked to an order", "bool"]],
    finished: "the delivery is received, done as an internal transfer, or the docket is deleted",
    builtin: "Attention Onsite Team, with the docket's items and a Receive button. One reminder the next working day.",
  },
  {
    key: "billing.flagged", group: "Scanner", icon: "receipt", label: "A billing sheet needs checking", short: "Billing sheet",
    record: "billing sheet", tick: ["notify.billing", "Billing sheets"], photo: false,
    people: [["scannedBy", "Whoever scanned it"]],
    blanks: [["Patient name", "Jane Citizen"], ["Visit date", "3 Dec 2026"], ["Clinician", "Dr Teh"],
      ["Scanned by", "Reception"], ["Scanned at", "4 Dec, 10:42 am"], ["Flag count", "2"], ["Days waiting", "1 day"]],
    blocks: ["Flags", "Open button"], need: "Open button", button: "Check the billing sheet",
    fields: [["clinician", "Clinician", "text"], ["flags", "Number of things to check", "number"], ["scannedBy", "Scanned by", "text"]],
    finished: "the sheet is saved or deleted",
    builtin: "What needs checking, and a button to open the sheet. No reminders.",
  },
  {
    key: "po.waiting", group: "Inventory", icon: "truck", label: "An order hasn't been delivered", short: "Order not delivered",
    record: "order", tick: ["inventory.order", "Order stock"], photo: false,
    people: [["sentBy", "Whoever sent the order"]],
    blanks: [["Supplier", "Example Supplies"], ["PO number", "PO-EXS-12042026"], ["Sent by", "Bethany"],
      ["Sent on", "1 Dec 2026"], ["Item count", "6"], ["Days waiting", "3 days"]],
    blocks: ["Order table", "Open button"], need: "Open button", button: "Open the order",
    fields: [["supplier", "Supplier", "text"], ["items", "Number of items", "number"], ["part", "Part of it has arrived", "bool"]],
    finished: "the whole order is received",
  },
  {
    key: "release.pending", group: "Inventory", icon: "lock", label: "A JT storage release is waiting", short: "JT storage release",
    record: "release", tick: ["inventory.jt", "Approve JT storage releases"], photo: false,
    people: [["requestedBy", "Whoever asked for it"]],
    blanks: [["Product", "Example Filler 1ml"], ["Quantity", "2"], ["Requested by", "Dr Teh"],
      ["Requested at", "4 Dec, 9:15 am"], ["Days waiting", "1 day"]],
    blocks: ["Open button"], need: "Open button", button: "Approve or decline",
    fields: [["product", "Product", "text"], ["qty", "Quantity", "number"], ["requestedBy", "Requested by", "text"]],
    finished: "it's approved, declined or cancelled",
  },
  {
    key: "loan.unconfirmed", group: "Inventory", icon: "swap", label: "Borrowed stock hasn't been confirmed", short: "Borrowed stock",
    record: "loan", tick: null, photo: false,
    people: [["lender", "Whoever lent it"], ["borrower", "Whoever borrowed it"]],
    blanks: [["Product", "Example Toxin 100u"], ["Units", "20"], ["Borrowed by", "Nurse Kim"], ["Lent by", "Dr Teh"],
      ["Borrowed at", "3 Dec, 2:40 pm"], ["Days waiting", "1 day"]],
    blocks: ["Open button"], need: "Open button", button: "Confirm or dispute",
    fields: [["product", "Product", "text"], ["units", "Units", "number"]],
    finished: "the lender confirms or disputes it",
  },
  {
    key: "return.credit", group: "Inventory", icon: "undo", label: "A supplier return is waiting for its credit", short: "Supplier return",
    record: "return", tick: ["inventory.order", "Order stock"], photo: false,
    people: [["returnedBy", "Whoever returned it"]],
    blanks: [["Supplier", "Example Supplies"], ["Product", "Example Serum 30ml"], ["Quantity", "2"],
      ["Returned by", "Bethany"], ["Returned on", "20 Nov 2026"], ["Days waiting", "14 days"]],
    blocks: ["Open button"], need: "Open button", button: "Mark the credit received",
    fields: [["supplier", "Supplier", "text"], ["qty", "Quantity", "number"]],
    finished: "the credit is marked received",
  },
  {
    key: "investigation.open", group: "Inventory", icon: "search", label: "A count investigation is waiting", short: "Count investigation",
    record: "investigation", tick: ["inventory.manage", "Manage inventory"], photo: false,
    people: [["openedBy", "Whoever opened it"]],
    blanks: [["Product", "Example Serum 30ml"], ["Difference", "−2"], ["Stage", "Waiting for a recount"],
      ["Opened by", "Reception"], ["Opened at", "4 Dec, 8:05 am"], ["Days waiting", "1 day"]],
    blocks: ["Open button"], need: "Open button", button: "Open the investigation",
    fields: [["product", "Product", "text"], ["stage", "Stage", "choice", [["recount", "Waiting for a recount"], ["review", "Waiting for review"]]]],
    finished: "it's closed",
  },
  {
    key: "kit.low", group: "Inventory", icon: "syringe", label: "An injector's kit is running low", short: "Kit running low",
    record: "kit", tick: null, photo: false,
    people: [["staff", "The injector"]],
    blanks: [["Staff name", "Nurse Kim"], ["Product", "Example Toxin 100u"], ["Units left", "60 units"], ["Vials unopened", "0"],
      ["Opened vial", "60 units"], ["Low level", "1 vial (100 units)"], ["Days waiting", "1 day"]],
    blocks: ["Kit table", "Open button"], need: "Open button", button: "Restock my kit",
    fields: [["staff", "Injector", "text"], ["product", "Product", "text"], ["units", "Units left", "number"],
      ["vials", "Unopened vials", "number"]],
    finished: "they restock it to at least one full vial",
  },
  {
    key: "stock.unstocked", group: "Inventory", icon: "alert", label: "Something was used that wasn't in stock", short: "Used, not in stock",
    record: "item", tick: ["inventory.manage", "Manage inventory"], photo: false,
    people: [["usedBy", "Whoever checked it out"]],
    blanks: [["Product", "Example Cartridge 1.5mm"], ["Quantity", "1 item"], ["Where", "Room 5"], ["Used by", "Nurse Kim"],
      ["Used at", "4 Dec, 2:10 pm"], ["Reason", "None recorded in stock anywhere"], ["Days waiting", "1 day"]],
    blocks: ["Open button"], need: "Open button", button: "Sort out the stock",
    fields: [["product", "Product", "text"], ["qty", "Quantity", "number"], ["place", "Where", "text"],
      ["reason", "Reason", "choice", [["none-in-stock", "None in stock anywhere"], ["short", "Not enough in stock"], ["save-failed", "The stock change didn't save"]]],
      ["kind", "Used in", "choice", [["room", "A room"], ["machine", "A machine"]]]],
    finished: "it's settled or ignored",
  },
  {
    key: "request.waiting", group: "Inventory", icon: "list", label: "An order request is waiting for approval", short: "Order request",
    record: "request", tick: null, photo: false,
    people: [["approver", "The order approver"], ["requestedBy", "Whoever asked"]],
    blanks: [["Requested by", "Jody"], ["Items", "Example Serum 30ml, Example Cleanser 200ml"], ["Item count", "2"],
      ["Urgency", "Urgent"], ["Requested at", "4 Dec, 9:15 am"], ["Note", "Completely out on the Shelf"], ["Days waiting", "1 day"]],
    blocks: ["Request table", "Open button"], need: "Open button", button: "Approve or decline",
    fields: [["requestedBy", "Requested by", "text"], ["items", "Number of items", "number"], ["urgent", "It's urgent", "bool"]],
    finished: "it's approved, declined or cancelled",
  },
  {
    key: "eod.done", group: "Start & End of Day", icon: "moon", label: "A staff member ends their day", short: "End of Day",
    record: "day", tick: null, photo: false, event: true,
    people: [["staff", "The staff member themselves"]],
    blanks: [["Staff name", "Nurse Kim"], ["Date", "4 Dec 2026"], ["Started at", "8:02 am"], ["Ended at", "5:41 pm"],
      ["Hours", "9 h 39 min"], ["Kit differences", "0"]],
    blocks: ["Answers", "Kit counts"], need: "",
    fields: [["staff", "Staff member", "text"], ["differences", "Kit differences", "number"], ["injector", "They counted a kit", "bool"]],
    finished: "its cards have run (once for each End of Day)",
  },
  {
    key: "sod.done", group: "Start & End of Day", icon: "sun", label: "A staff member starts their day", short: "Start of Day",
    record: "day", tick: null, photo: false, event: true,
    people: [["staff", "The staff member themselves"]],
    blanks: [["Staff name", "Nurse Kim"], ["Date", "4 Dec 2026"], ["Started at", "8:02 am"],
      ["Kit differences", "0"], ["Overnight differences", "0"]],
    blocks: ["Kit counts"], need: "",
    fields: [["staff", "Staff member", "text"], ["differences", "Kit differences", "number"],
      ["overnight", "Overnight kit differences", "number"], ["notInjecting", "Not injecting today", "bool"]],
    finished: "its cards have run (once for each Start of Day)",
  },
  { key: "refund.step", group: "Refunds", icon: "cash", label: "A refund step is waiting", soon: true },
  { key: "task.overdue", group: "Tasks", icon: "tasks", label: "A staff task is overdue", soon: true },
  { key: "notes.draft", group: "Clinical", icon: "notes", label: "Consultation notes are still Draft", soon: true },
  { key: "social.waiting", group: "Social", icon: "social", label: "A social post is waiting for approval", soon: true },
];
const GROUPS = [...new Set(MOMENTS.map((m) => m.group))];
const momentBy = (k) => MOMENTS.find((m) => m.key === k && !m.soon) || null;
const COMMON = [["days", "Days waiting", "number"]];
const fieldsOf = (m) => [...((m && m.fields) || []), ...COMMON];
const fieldOf = (m, k) => fieldsOf(m).find((f) => f[0] === k) || null;

// Example parts for the preview. The real ones are built by Apps Script for each record.
const tdS = "padding:9px 12px;border-top:1px solid #e5e7eb";
const tableHtml = (rows, acc) => `<div style="margin:16px 0;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1e293b">
  <tr style="background:${acc}"><th align="left" style="padding:10px 12px;color:#fff;font-size:13px">Item</th>
    <th align="right" style="padding:10px 12px;color:#fff;font-size:13px">Qty</th></tr>
  ${rows.map(([n, q]) => `<tr><td style="${tdS}">${n}</td><td align="right" style="${tdS}">${q}</td></tr>`).join("")}</table></div>`;
const btnHtml = (label, acc) => `<p style="margin:18px 0"><a href="#" style="display:inline-block;padding:12px 26px;background:${acc};color:#fff;border-radius:999px;font-weight:700;text-decoration:none">${esc(label)}</a></p>`;
const qaHtml = (rows, acc, h1 = "Question", h2 = "Answer") => `<div style="margin:16px 0;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1e293b">
  <tr style="background:${acc}"><th align="left" style="padding:10px 12px;color:#fff;font-size:13px">${h1}</th>
    <th align="left" style="padding:10px 12px;color:#fff;font-size:13px">${h2}</th></tr>
  ${rows.map(([q, a]) => `<tr><td style="${tdS}">${q}</td><td style="${tdS}">${a}</td></tr>`).join("")}</table></div>`;
function sampleBlock(name, m, acc) {
  if (name === "Docket table" || name === "Order table") return tableHtml([["Example Serum 30ml", 4], ["Example Cleanser 200ml", 2]], acc);
  if (name === "Receive button" || name === "Open button") return btnHtml(m.button, acc);
  if (name === "Steps") return `<ol style="margin:0 0 14px 18px;padding:0;line-height:1.7"><li>Open the order with the button.</li>
    <li>Check each item against the box and fix the numbers with − and +.</li><li>Press Receive stock.</li></ol>`;
  if (name === "Flags") return `<ul style="margin:0 0 14px 18px;padding:0;line-height:1.7"><li>Date not on the sheet: the scan date is used</li>
    <li>Written “Xmas”, but a fee of $45 was read</li></ul>`;
  if (name === "Answers") return qaHtml([["How did today go?", "Busy but smooth"], ["Anything to restock?", "Gauze in Room 3"], ["Any incidents?", "No"]], acc);
  if (name === "Kit counts") return qaHtml([["Example Toxin 100u", "250 units · matches"], ["Example Filler 1ml", "3 · 1 short"]], acc, "Product", "Counted");
  if (name === "Kit table") return qaHtml([["Batch 550349 · exp 2028-03-31", "0 vials unopened · 60 units open"]], acc, "Batch", "In the kit");
  if (name === "Request table") return tableHtml([["Example Serum 30ml", "6 items"], ["Example Cleanser 200ml", "4 items"]], acc);
  return "";
}
// A part on a line of its own replaces the whole paragraph (the same as Apps Script does)
function insertBlocks(html, m, acc) {
  const wrap = "(?:\\s|&nbsp;|<br\\s*\\/?>|<\\/?(?:span|strong|b|em|i|mark|u)\\b[^>]*>)*";
  let out = String(html || "");
  for (const b of m.blocks) {
    const name = b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const block = sampleBlock(b, m, acc);
    out = out.replace(new RegExp(`<p\\b[^>]*>${wrap}\\{\\s*${name}\\s*\\}${wrap}<\\/p>`, "gi"), () => block)
      .replace(new RegExp(`\\{\\s*${name}\\s*\\}`, "gi"), () => block);
  }
  return out;
}

/* ===================== Cards ===================== */

const TYPES = {
  email: { label: "Email staff", short: "Email staff", icon: "mail", tone: "is-staff" },
  wait: { label: "Wait", short: "Wait", icon: "clock", tone: "" },
  branch: { label: "If / else", short: "If / else", icon: "branch", tone: "is-branch" },
  todo: { label: "Add a staff to-do", short: "Staff to-do", icon: "check", tone: "is-staff" },
  stop: { label: "End", short: "End", icon: "stop", tone: "" },
};
const ADDABLE = ["email", "wait", "branch", "todo", "stop"];
const IS_BRANCH = (s) => s.type === "branch";
const WAIT_UNITS = [["hours", "hours", 72], ["workdays", "working days", 30], ["days", "days", 60], ["nextday", "Until 9 am the next working day", 0]];
const DUE_DAYS = [[0, "Today"], [1, "Tomorrow"], [2, "In 2 days"], [3, "In 3 days"], [7, "In a week"]];
// Every hour of the day: From is midnight to 11 pm, Until is 1 am to midnight
const hourLabel = (h) => (h === 0 || h === 24 ? "Midnight" : h === 12 ? "12 pm" : h < 12 ? `${h} am` : `${h - 12} pm`);
const HOUR_FROM = Array.from({ length: 24 }, (_, h) => [h, hourLabel(h)]);
const HOUR_TO = Array.from({ length: 24 }, (_, i) => [i + 1, hourLabel(i + 1)]);
const DAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]];
// The sending window in plain words
const hoursText = (h) => (h.from === 0 && h.to === 24 ? "at any time of day" : `${label(HOUR_FROM, h.from)} to ${label(HOUR_TO, h.to)}`);
const daysText = (h) => {
  const s = h.days.join(",");
  return s === "0,1,2,3,4,5,6" ? "every day" : s === "1,2,3,4,5" ? "Monday to Friday" : s === "1,2,3,4,5,6" ? "Monday to Saturday"
    : DAYS.filter(([d]) => h.days.includes(d)).map(([, l]) => l).join(", ");
};
const OPS = {
  text: [["is", "is"], ["not", "isn't"], ["has", "contains"]],
  number: [["gt", "is more than"], ["lt", "is less than"], ["eq", "is"]],
  bool: [["yes", "Yes"], ["no", "No"]],
  choice: [["is", "is"], ["not", "isn't"]],
};

const newId = () => "s_" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
const arr = (v, n) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, n) : []);
const label = (pairs, v) => (pairs.find((p) => String(p[0]) === String(v)) || [])[1] || "";
const pickNum = (pairs, v, d) => (pairs.some((p) => p[0] === Number(v)) ? Number(v) : d);
const plainText = (html) => String(html || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim();
const P = (...lines) => lines.map((l) => `<p>${l}</p>`).join("");

function blank(type) {
  const who = { to: "tick", person: "", roles: [], staffIds: [] };
  const cfg = type === "email" ? { ...who, fallback: "", photo: true, subject: "", body: "" }
    : type === "wait" ? { num: 1, unit: "workdays" }
    : type === "branch" ? { rules: { match: "all", rules: [] }, yes: [], no: [] }
    : type === "todo" ? { ...who, text: "", dueDays: 0 }
    : {};
  return { id: newId(), type, cfg };
}

function cleanRules(g) {
  const r = g && typeof g === "object" ? g : {};
  return {
    match: r.match === "any" ? "any" : "all",
    rules: (Array.isArray(r.rules) ? r.rules : []).slice(0, 20)
      .map((x) => ({ field: String((x && x.field) || ""), op: String((x && x.op) || ""), value: String((x && x.value) ?? "") })),
  };
}
function newRule(m) {
  const f = fieldsOf(m)[0];
  return { field: f[0], op: OPS[f[2]][0][0], value: f[2] === "choice" ? f[3][0][0] : "" };
}
function rulesProblem(g, m, need) {
  if (!g.rules.length) return need ? "Add at least one rule" : "";
  for (const r of g.rules) {
    const f = fieldOf(m, r.field);
    if (!f) return "A rule uses a detail this moment doesn't have";
    if (f[2] === "bool") continue;
    if (!String(r.value).trim()) return `Fill in “${f[1]}”`;
    if (f[2] === "number" && !Number.isFinite(Number(r.value))) return `“${f[1]}” needs a number`;
  }
  return "";
}
function describeRules(g, m) {
  if (!g.rules.length) return "No rules yet";
  return g.rules.map((r) => {
    const f = fieldOf(m, r.field);
    if (!f) return "?";
    if (f[2] === "bool") return r.op === "no" ? `not: ${f[1].toLowerCase()}` : f[1];
    const v = f[2] === "choice" ? label(f[3], r.value) : r.value;
    return `${f[1]} ${label(OPS[f[2]], r.op)} ${v || "…"}`;
  }).join(g.match === "any" ? " or " : " and ");
}

function cleanSteps(list) {
  return (Array.isArray(list) ? list : []).filter((s) => s && TYPES[s.type]).map((s) => {
    const b = blank(s.type);
    const cfg = { ...b.cfg, ...(s.cfg || {}) };
    if (s.type === "branch") { cfg.rules = cleanRules(cfg.rules); cfg.yes = cleanSteps(cfg.yes); cfg.no = cleanSteps(cfg.no); }
    if (s.type === "email" || s.type === "todo") { cfg.roles = arr(cfg.roles, 30); cfg.staffIds = arr(cfg.staffIds, 80); }
    return { id: String(s.id || b.id), type: s.type, cfg };
  });
}
function find(list, id, depth = 1) {
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (s.id === id) return { list, i, depth };
    if (IS_BRANCH(s)) {
      const r = find(s.cfg.yes, id, depth + 1) || find(s.cfg.no, id, depth + 1);
      if (r) return r;
    }
  }
  return null;
}
function walk(list, fn, depth = 1) {
  list.forEach((s) => {
    fn(s, depth);
    if (IS_BRANCH(s)) { walk(s.cfg.yes, fn, depth + 1); walk(s.cfg.no, fn, depth + 1); }
  });
}
function count(list) { let n = 0; walk(list || [], () => n++); return n; }

function toText(c, m) {
  if (c.to === "tick") return m && m.tick ? `Everyone with “${m.tick[1]}”` : "Choose who gets it";
  if (c.to === "person") return label((m && m.people) || [], c.person) || "Choose who";
  if (c.to === "roles") return c.roles.length ? c.roles.join(", ") : "Choose a role";
  if (c.to === "staff") return `${c.staffIds.length} chosen staff`;
  return "The Admins";
}
function waitText(c) {
  if (c.unit === "nextday") return "Until 9 am the next working day";
  const n = Number(c.num) || 0;
  const u = label(WAIT_UNITS, c.unit) || "days";
  return `${n} ${n === 1 ? u.replace(/s$/, "") : u}`;
}
function summary(s, m) {
  const c = s.cfg;
  if (s.type === "email") return `To ${toText(c, m)} · ${c.subject.trim() || "No subject yet"}`;
  if (s.type === "wait") return waitText(c);
  if (s.type === "branch") return describeRules(c.rules, m);
  if (s.type === "todo") return (String(c.text || "").trim() || "No to-do written yet").slice(0, 90);
  return "Nothing more for this one";
}
function whoProblems(c, m) {
  const out = [];
  if (c.to === "tick" && !(m && m.tick)) out.push("This moment has no tick: choose who gets it");
  if (c.to === "person" && !c.person) out.push("Choose who on the record gets it");
  if (c.to === "roles" && !c.roles.length) out.push("Choose at least one role");
  if (c.to === "staff" && !c.staffIds.length) out.push("Choose at least one staff member");
  return out;
}
function stepProblems(s, depth, m) {
  const c = s.cfg;
  const out = [];
  if (s.type === "email") {
    out.push(...whoProblems(c, m));
    if (c.fallback && !EMAIL_RE.test(c.fallback)) out.push("The backup email address doesn't look right");
    if (!c.subject.trim()) out.push("Add a subject");
    if (!plainText(c.body)) out.push("Write the message");
  } else if (s.type === "wait" && c.unit !== "nextday") {
    const max = (WAIT_UNITS.find((u) => u[0] === c.unit) || WAIT_UNITS[1])[2];
    const n = Number(c.num);
    if (!Number.isInteger(n) || n < 1 || n > max) out.push(`Choose 1 to ${max} ${label(WAIT_UNITS, c.unit)}`);
  } else if (s.type === "branch") {
    if (depth > MAX_DEPTH) out.push(`If / else can only go ${MAX_DEPTH} deep`);
    const p = rulesProblem(c.rules, m, true);
    if (p) out.push(p);
  } else if (s.type === "todo") {
    if (!String(c.text || "").trim()) out.push("Write the to-do");
    out.push(...whoProblems(c, m));
  }
  return out;
}
function flowProblems(flow) {
  const out = [];
  const m = momentBy(flow.trigger.moment);
  if (!flow.name.trim()) out.push("Give it a name.");
  if (flow.hours.from >= flow.hours.to) out.push("When emails go out: choose an Until time after the From time.");
  if (!m) { out.push("Choose what starts it."); return out; }
  const tp = rulesProblem(flow.trigger.rules, m, false);
  if (tp) out.push(`Start rules: ${tp}.`);
  if (!flow.steps.length) out.push("Add at least one card under the trigger.");
  if (count(flow.steps) > MAX_STEPS) out.push(`Up to ${MAX_STEPS} cards.`);
  let n = 0;
  walk(flow.steps, (s, depth) => {
    n++;
    const p = stepProblems(s, depth, m);
    if (p.length) out.push(`Card ${n} (${TYPES[s.type].short}): ${p[0]}.`);
  });
  return out;
}

/* ===================== Saving ===================== */

// When emails go out: hours, days of the week, and clinic closed days.
// skipClosed is what the older Apps Script reads ("not on weekends or clinic closed days"), so it's kept in step:
// on only for Monday to Friday with closed days off. Any other choice sends every day until Apps Script reads the days.
function withSkip(h) {
  h.skipClosed = !!h.closed && h.days.join(",") === "1,2,3,4,5";
  return h;
}
function hoursOf(h = {}) {
  let days = Array.isArray(h.days) ? h.days.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
    : h.skipClosed === false ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
  days = [...new Set(days)].sort();
  if (!days.length) days = [1, 2, 3, 4, 5];
  const closed = typeof h.closed === "boolean" ? h.closed : h.skipClosed !== false;
  return withSkip({ from: pickNum(HOUR_FROM, h.from, 8), to: pickNum(HOUR_TO, h.to, 18), days, closed });
}

function snapshot(d = {}) {
  const t = d.trigger || {}, h = d.hours || {};
  return {
    name: String(d.name || ""),
    description: String(d.description || ""),
    trigger: { moment: momentBy(t.moment) ? t.moment : "docket.waiting",
  existing: t.existing === true && !(momentBy(t.moment) || {}).event, rules: cleanRules(t.rules) },
    steps: cleanSteps(d.steps),
    hours: hoursOf(h),
    style: { background: EMAIL_BACKGROUNDS[0], accent: EMAIL_ACCENTS[0], width: 600, logo: true, footer: true, ...(d.style || {}) },
  };
}
// Each email is finished here (design, logo and clinic details), so Apps Script only fills in the record's blanks and parts
function rendered(steps, style, lh) {
  const copy = JSON.parse(JSON.stringify(steps));
  if (!lh) return copy;
  const c = clinicDetails(lh);
  const vals = new Map([["clinic phone", c.phone || ""], ["clinic email", c.email || ""], ["clinic address", c.address || ""]]);
  walk(copy, (s) => {
    if (s.type === "email") s.cfg.html = emailShell(fillTemplateHtml(s.cfg.body || "", vals), style, { clinic: c, hasLogo: !!lh.logo });
  });
  return copy;
}
const toDoc = (f, lh) => JSON.parse(JSON.stringify({
  name: f.name.trim().slice(0, 120) || "Untitled system email",
  description: f.description.trim().slice(0, 300),
  trigger: f.trigger, steps: rendered(f.steps, f.style, lh), hours: f.hours, style: f.style,
}));
const by = (staff) => ({ updatedBy: String((staff && staff.name) || ""), updatedByUid: String((staff && staff.uid) || "") });

async function createSys(data, staff) {
  const ref = await addDoc(collection(db, COL), {
    ...toDoc(snapshot(data)), status: "draft", sendMode: "test",
    createdAt: serverTimestamp(), createdBy: String((staff && staff.name) || ""), createdByUid: String((staff && staff.uid) || ""),
    updatedAt: serverTimestamp(), ...by(staff),
  });
  return ref.id;
}
async function saveSys(id, flow, staff, status, lh, extra = {}) {
  const patch = { ...toDoc(flow, lh), ...extra, updatedAt: serverTimestamp(), ...by(staff) };
  if (status) patch.status = status;
  await updateDoc(doc(db, COL, id), patch);
}
function editedAgo(v) {
  const date = v && v.toDate ? v.toDate() : null;
  if (!date) return "";
  const mins = Math.floor((Date.now() - date.getTime()) / 60000);
  if (mins < 1) return "Edited just now";
  if (mins < 60) return `Edited ${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `Edited ${hrs} hour${hrs === 1 ? "" : "s"} ago`;
  return "Edited " + date.toLocaleDateString("en-AU", { day: "numeric", month: "short" });
}

/* ===================== Ready-made ===================== */

function recipe(m) {
  const card = (type, cfg) => ({ id: newId(), type, cfg: { ...blank(type).cfg, ...cfg } });
  const to = m.tick ? { to: "tick" } : { to: "person", person: m.people[0][0] };
  const blank0 = m.blanks[0][0];
  if (m.key === "eod.done") {
    return {
      name: "End of Day summary",
      description: "Tells the Admins each time someone ends their day, with their answers and kit counts.",
      trigger: { moment: m.key },
      steps: [card("email", { to: "admins", photo: false, subject: "End of Day: {Staff name}, {Date}",
        body: P("Hi,", "<strong>{Staff name}</strong> ended their day at {Ended at} (started {Started at}, {Hours}).",
          "{Answers}", "{Kit counts}") })],
    };
  }
  if (m.key === "sod.done") {
    return {
      name: "Start of Day: kit difference",
      description: "Tells the Admins when someone's kit doesn't match at Start of Day.",
      trigger: { moment: m.key, rules: { match: "any", rules: [
        { field: "differences", op: "gt", value: "0" }, { field: "overnight", op: "gt", value: "0" }] } },
      steps: [card("email", { to: "admins", photo: false, subject: "Start of Day kit difference: {Staff name}, {Date}",
        body: P("Hi,", "<strong>{Staff name}</strong> started their day at {Started at}. Their kit count has "
          + "{Kit differences} difference(s), and {Overnight differences} since their last End of Day.", "{Kit counts}") })],
    };
  }
  if (m.key === "kit.low") {
    return {
      name: "Kit running low",
      description: "Tells an injector when their kit drops below one full vial, and reminds them 2 working days later.",
      trigger: { moment: m.key },
      steps: [
        card("email", { to: "person", person: "staff", photo: false, subject: "Your kit is running low: {Product}",
          body: P("Hi {Staff name},", "You have <strong>{Units left}</strong> of {Product} left in your kit, less than {Low level}.",
            "{Kit table}", "{Open button}", "Take more from the Shelf, or ask for a JT storage release if the Shelf has none.") }),
        card("wait", { unit: "workdays", num: 2 }),
        card("email", { to: "person", person: "staff", photo: false, subject: "Reminder: your kit is still low on {Product}",
          body: P("Hi {Staff name},", "Your kit has had less than {Low level} of {Product} for {Days waiting}.", "{Kit table}", "{Open button}") }),
      ],
    };
  }
  if (m.key === "stock.unstocked") {
    return {
      name: "Used, but not in stock",
      description: "Tells the stock team when a checkout saved something that wasn't in stock, and reminds them 2 working days later.",
      trigger: { moment: m.key },
      steps: [
        card("email", { ...to, photo: false, subject: "Used, not in stock: {Product}",
          body: P("Hi,", "<strong>{Used by}</strong> used {Quantity} of <strong>{Product}</strong> in {Where} at {Used at}, but it wasn't in stock: {Reason}.",
            "The checkout was saved. Please check the stock and settle it.", "{Open button}") }),
        card("wait", { unit: "workdays", num: 2 }),
        card("email", { ...to, photo: false, subject: "Reminder: still to settle, {Product}",
          body: P("Hi,", "{Product} ({Quantity}, {Where}) has been waiting to be settled for {Days waiting}.", "{Open button}") }),
      ],
    };
  }
  if (m.key === "request.waiting") {
    return {
      name: "Order request waiting for approval",
      description: "Reminds the order approver about a request still waiting after a working day.",
      trigger: { moment: m.key },
      steps: [
        card("wait", { unit: "workdays", num: 1 }),
        card("email", { to: "person", person: "approver", photo: false, subject: "Still waiting for approval: order request from {Requested by}",
          body: P("Hi,", "An order request from <strong>{Requested by}</strong> ({Urgency}) has been waiting {Days waiting}:",
            "{Request table}", "{Open button}") }),
      ],
    };
  }
  if (m.key === "docket.waiting") {
    return {
      name: "Delivery docket scanned",
      description: "Tells the Onsite Team to receive a delivery, with a reminder the next working day. Internal transfers keep the built-in email.",
      trigger: { moment: m.key, rules: { match: "all", rules: [{ field: "transfer", op: "no", value: "" }] } },
      steps: [
        card("email", { ...to, fallback: "info@dermedica.com.au", photo: true,
          subject: "Attention Onsite Team - {Supplier} to be Received",
          body: P("Hi team,", "A delivery from <strong>{Supplier}</strong> has arrived. {Scanned by} scanned the docket at {Scanned at}. Please receive it today, so the stock shows on the Shelf.",
            "{Docket table}", "{Receive button}", "{Steps}", "Stuck? Ask Bethany.") }),
        card("wait", { unit: "nextday", num: 1 }),
        card("email", { ...to, fallback: "info@dermedica.com.au", photo: false,
          subject: "Reminder: Attention Onsite Team - {Supplier} to be Received",
          body: P("Hi team,", "The delivery from <strong>{Supplier}</strong> was scanned {Days waiting} ago and still hasn't been received.",
            "{Receive button}", "{Docket table}", "Stuck? Ask Bethany.") }),
      ],
    };
  }
  if (m.key === "billing.flagged") {
    return {
      name: "Billing sheet needs checking",
      description: "Asks for a flagged billing sheet to be fixed, then reminds, then tells the Admins.",
      trigger: { moment: m.key },
      steps: [
        card("email", { ...to, photo: false, subject: "Billing sheet to check: {Patient name}, {Visit date}",
          body: P("Hi,", "The billing sheet for <strong>{Patient name}</strong> ({Visit date}, with {Clinician}) was scanned by {Scanned by} and needs checking:",
            "{Flags}", "{Open button}", "Fix anything that's wrong in Scanner → Today, then save it.") }),
        card("wait", { unit: "workdays", num: 1 }),
        card("email", { ...to, photo: false, subject: "Reminder: billing sheet to check for {Patient name}",
          body: P("Hi,", "The billing sheet for <strong>{Patient name}</strong> ({Visit date}) was scanned {Days waiting} ago and still needs checking:",
            "{Flags}", "{Open button}") }),
        card("wait", { unit: "workdays", num: 2 }),
        card("email", { to: "admins", photo: false, subject: "Still not checked: billing sheet for {Patient name}",
          body: P("Hi,", "The billing sheet for <strong>{Patient name}</strong> ({Visit date}) has been waiting {Days waiting} and hasn't been checked.",
            "{Flags}", "{Open button}") }),
      ],
    };
  }
  return {
    name: m.short,
    description: `An email when ${m.label.charAt(0).toLowerCase() + m.label.slice(1)}, and a reminder 2 working days later.`,
    trigger: { moment: m.key },
    steps: [
      card("email", { ...to, photo: false, subject: `${m.short}: {${blank0}}`,
        body: P("Hi,", `${m.label}: <strong>{${blank0}}</strong>.`, `{${m.need}}`) }),
      card("wait", { unit: "workdays", num: 2 }),
      card("email", { ...to, photo: false, subject: `Reminder: ${m.short.toLowerCase()}, {${blank0}}`,
        body: P("Hi,", `This has been waiting {Days waiting}: <strong>{${blank0}}</strong>.`, `{${m.need}}`) }),
    ],
  };
}

/* ===================== Entry ===================== */

export async function mountSystemEmails(container, { param = "", staff } = {}) {
  const id = String(param).split("/")[1] || "";
  const root = document.createElement("section");
  root.className = "page wide ef-page se-page";
  container.replaceChildren(root);
  if (!/^admin$/i.test(String((staff && staff.role) || ""))) {
    root.innerHTML = '<div class="state"><strong>Admins only</strong>Only Admins can change system emails.</div>';
    return;
  }
  return id ? mountEditor(root, id, staff) : mountList(root, staff);
}

/* ===================== The list ===================== */

async function mountList(root, staff) {
  root.innerHTML = `
    ${settingsHeaderHtml("system-emails")}
    <div class="tb-head">
      <div><h3 class="tm-h">System emails</h3>
        <p class="muted tm-sub">Emails the portal sends to staff by itself when something is waiting on them: a delivery to receive,
          a billing sheet to check, an order that hasn't arrived. Each one stops by itself as soon as the job is done.</p></div>
      <div class="ff-bar-actions"><button type="button" class="ff-btn is-primary" data-act="new">${I.plus}<span>New system email</span></button></div>
    </div>
    <div class="tm-tasks" data-role="list"><div class="skeleton tm-skel"></div><div class="skeleton tm-skel"></div></div>
    <h4 class="se-h">Built-in emails</h4>
    <p class="muted se-note">These keep going for anything your system emails don't pick up, so nothing is missed while you build your own.</p>
    <div class="tm-tasks" data-role="builtin"></div>
    <p class="muted se-note">Emails about stock arriving, count differences and kits are in Inventory → Notifications.</p>`;
  const list = root.querySelector('[data-role="list"]');
  const builtin = root.querySelector('[data-role="builtin"]');
  let items = [];

  try {
    const snap = await getDocs(collection(db, COL));
    items = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .filter((x) => x.trigger && x.trigger.moment && x.status !== "archived")
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  } catch (err) {
    console.error("System emails load failed:", err);
    if (list.isConnected) list.innerHTML = `<div class="tm-empty is-error">${err && err.code === "permission-denied"
      ? "System emails are blocked. Publish the system_emails Firestore rule, then log out and in again."
      : "Couldn't load system emails. Check your connection and try again."}</div>`;
    return;
  }
  if (!list.isConnected) return;

  list.innerHTML = items.length ? items.map((f) => {
    const m = momentBy(f.trigger.moment);
    const n = count(f.steps);
    const live = f.status === "live", testing = live && f.sendMode !== "real";
    return `<a class="tm-task" href="${BASE}/${encodeURIComponent(f.id)}">
      <span class="tm-task-icon">${I[(m && m.icon) || "flow"]}</span>
      <span class="tm-task-main"><strong>${esc(f.name)}</strong>
        <small>${esc([m ? m.label : "Unknown moment", `${n} card${n === 1 ? "" : "s"}`, editedAgo(f.updatedAt)].filter(Boolean).join(" · "))}</small></span>
      <span class="tb-pill ${live && !testing ? "is-live" : "is-draft"}">${live ? (testing ? "Live · testing" : "Live") : "Draft"}</span>
      <span class="tm-task-go">${I.chev}</span></a>`;
  }).join("") : `<div class="tm-empty"><strong>No system emails of your own yet.</strong><br>
      Start from a ready-made one (each is filled in and ready to check), or customise a built-in email below.
      <div class="tm-empty-act"><button type="button" class="ff-btn is-primary" data-act="new">New system email</button></div></div>`;

  builtin.innerHTML = MOMENTS.filter((m) => m.builtin).map((m) => {
    const live = items.filter((x) => x.status === "live" && x.trigger.moment === m.key);
    return `<div class="tm-task se-builtin">
      <span class="tm-task-icon">${I[m.icon]}</span>
      <span class="tm-task-main"><strong>${esc(m.label)}</strong>
        <small>${esc(live.length ? `Only for ${m.record}s that ${live.map((x) => `“${x.name}”`).join(" and ")} ${live.length === 1 ? "leaves" : "leave"} out.` : m.builtin)}</small></span>
      <span class="tb-pill ${live.length ? "is-draft" : "is-live"}">${live.length ? "Standing by" : "On"}</span>
      <button type="button" class="lh-btn" data-customise="${m.key}">Customise</button></div>`;
  }).join("");

  root.addEventListener("click", async (e) => {
    if (e.target.closest('[data-act="new"]')) { gallery(staff); return; }
    const cu = e.target.closest("[data-customise]");
    if (!cu || cu.disabled) return;
    cu.disabled = true;
    try {
      const id = await createSys(recipe(momentBy(cu.dataset.customise)), staff);
      showToast("Made as a draft with today's wording. Change anything, then turn it on.");
      location.hash = `${BASE}/${encodeURIComponent(id)}`;
    } catch (ex) {
      console.error("Create system email failed:", ex);
      showToast(ex && ex.code === "permission-denied" ? "Publish the system_emails Firestore rule first." : "Couldn't create it. Try again.");
      cu.disabled = false;
    }
  });
}

function gallery(staff) {
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog ef-gallery-dlg";
  dlg.innerHTML = `
    <div class="lh-form">
      <div class="lh-dialog-head"><h3>New system email</h3>
        <p>Pick what starts it. It's made as a draft with the wording filled in: check it, then turn it on.</p></div>
      ${GROUPS.map((g) => `<p class="se-ghead">${esc(g)}</p><div class="ef-gallery">${MOMENTS.filter((m) => m.group === g).map((m) => `
        <button type="button" class="ef-recipe${m.soon ? " is-soon" : ""}" data-moment="${m.key}"${m.soon ? " disabled" : ""}>
          <span class="ef-recipe-ico">${I[m.icon] || I.flow}</span>
          <span><strong>${esc(m.label)}</strong><small>${m.soon ? "Coming soon"
            : esc(m.event ? `An email to the Admins each time ${m.label.charAt(0).toLowerCase() + m.label.slice(1).replace(/^a staff member /, "someone ")}.`
           : `An email to ${m.tick ? `everyone with “${m.tick[1]}”` : m.people[0][1].toLowerCase()}, then a reminder until ${m.finished}.`)}</small></span>
        </button>`).join("")}</div>`).join("")}
      <div class="ef-gallery"><button type="button" class="ef-recipe is-blank" data-moment="blank">
        <span class="ef-recipe-ico">${I.plus}</span>
        <span><strong>Start from scratch</strong><small>An empty one. Choose what starts it, then add your own cards.</small></span></button></div>
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button></div>
    </div>`;
  const err = dlg.querySelector(".lh-error");
  dlg.addEventListener("click", async (e) => {
    if (e.target.closest('[data-act="cancel"]')) { dlg.close(); return; }
    const b = e.target.closest("[data-moment]");
    if (!b || b.disabled) return;
    const m = momentBy(b.dataset.moment);
    dlg.querySelectorAll("[data-moment]").forEach((x) => { x.disabled = true; });
    b.querySelector("strong").textContent = "Creating…";
    err.hidden = true;
    try {
      const id = await createSys(m ? recipe(m) : { name: "New system email", trigger: { moment: "docket.waiting" } }, staff);
      dlg.close();
      showToast(m ? "Made as a draft. Check the wording, then turn it on." : "Made. Choose what starts it, then add cards.");
      location.hash = `${BASE}/${encodeURIComponent(id)}`;
    } catch (ex) {
      console.error("Create system email failed:", ex);
      err.textContent = ex && ex.code === "permission-denied" ? "Publish the system_emails Firestore rule first." : "Couldn't create it. Try again.";
      err.hidden = false;
      dlg.querySelectorAll("[data-moment]").forEach((x) => { x.disabled = x.classList.contains("is-soon"); });
    }
  });
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
}

/* ===================== The builder ===================== */

async function mountEditor(root, id, staff) {
  const back = `<a class="back-link" href="${BASE}">← System emails</a>`;
  root.innerHTML = back + '<div class="skeleton" style="height:420px;border-radius:14px"></div>';
  let loaded;
  try {
    const d = await getDoc(doc(db, COL, id));
    loaded = d.exists() ? { id: d.id, ...d.data() } : null;
  } catch (err) {
    console.error("System email load failed:", err);
    if (root.isConnected) root.innerHTML = back + '<div class="state error"><strong>Couldn\'t open this email</strong>Check your connection and try again.</div>';
    return;
  }
  if (!root.isConnected) return;
  if (!loaded || loaded.status === "archived" || !loaded.trigger) {
    root.innerHTML = back + '<div class="state"><strong>This system email has been deleted</strong>Go back to choose another.</div>';
    return;
  }

  const flow = snapshot(loaded);
  let status = loaded.status;
  let mode = loaded.sendMode === "real" ? "real" : "test";
  let sel = null, menuAt = null;
  let letterhead = null, staffList = null, staffError = false;
  let runs = null, runsErr = "", runsLoading = false;
  let editor = null, lastText = null;
  let dirty = false, saving = false, saveTimer = null;
  const lhReady = getLetterhead().then((lh) => { letterhead = lh || {}; }).catch(() => { letterhead = {}; });
  const mo = () => momentBy(flow.trigger.moment) || MOMENTS[0];

  root.innerHTML = `
    <div class="ff-wrap tb-wrap ef-wrap">
      <div class="ff-bar" role="region" aria-label="System email actions">
        <div class="ff-bar-inner">
          <a class="ff-back" href="${BASE}" aria-label="Back to System emails" title="Back to System emails">${I.back}</a>
          <div class="ff-bar-title"><strong data-role="title"></strong>
            <span><span data-role="sub"></span> · <span data-role="state">All changes saved</span></span></div>
          <span class="tb-pill" data-role="pill"></span>
          <div class="ff-bar-actions">
            <button type="button" class="ff-btn is-quiet" data-act="delete">${I.trash}<span>Delete</span></button>
            <button type="button" class="ff-btn" data-act="duplicate">${I.copy}<span>Duplicate</span></button>
            <button type="button" class="ff-btn" data-act="test">${I.mail}<span>Send me a test</span></button>
            <button type="button" class="ff-btn" data-act="mode" hidden><span>Send to staff</span></button>
            <button type="button" class="ff-btn is-primary" data-act="live"><span>Turn on</span></button>
          </div>
        </div>
        <p class="ff-msg" data-role="msg" aria-live="polite"></p>
      </div>
      <div class="ef-grid">
        <div class="ef-stage">
          <details class="ef-story" open><summary>What this email does</summary><div class="ef-story-body" data-role="story"></div></details>
          <div class="ef-pal" role="group" aria-label="Add a card">
            <span>Add after the selected card</span>
            ${ADDABLE.map((t) => `<button type="button" class="ef-pal-btn" data-pal="${t}">${I[TYPES[t].icon]}<span>${esc(TYPES[t].short)}</span></button>`).join("")}
          </div>
          <div class="ef-vp" data-role="canvas" aria-label="Canvas">
            <div class="ef-world" data-role="world"></div>
            <div class="ef-zoom" role="group" aria-label="Zoom">
              <button type="button" data-zoom="out" aria-label="Zoom out" title="Zoom out">−</button>
              <button type="button" data-zoom="100" data-role="zoom" title="Back to 100%">100%</button>
              <button type="button" data-zoom="in" aria-label="Zoom in" title="Zoom in">+</button>
              <button type="button" data-zoom="fit" title="Fit the whole thing">Fit</button>
            </div>
            <p class="ef-hint">Drag the background to move around · Ctrl + scroll or pinch to zoom</p>
          </div>
        </div>
        <aside class="ef-side" data-role="side" aria-label="Card settings"></aside>
      </div>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const canvas = $('[data-role="canvas"]');
  const world = $('[data-role="world"]');
  const side = $('[data-role="side"]');
  const stateEl = $('[data-role="state"]');
  const msgEl = $('[data-role="msg"]');
  const liveBtn = $('[data-act="live"]');
  const storyBody = $('[data-role="story"]');
  const zoomLbl = $('[data-role="zoom"]');

  /* ---------- Saving (as you go, like Email flows) ---------- */
  function setState(s) {
    stateEl.textContent = s === "saving" ? "Saving…" : s === "dirty" ? "Unsaved changes" : s === "error" ? "Couldn't save. Retrying…" : "All changes saved";
  }
  function changed() {
    dirty = true;
    setState("dirty");
    msgEl.textContent = "";
    renderBar();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 800);
  }
  async function flush() {
    clearTimeout(saveTimer);
    if (!dirty || saving) return;
    saving = true;
    dirty = false;
    setState("saving");
    let failed = false;
    try {
      await lhReady;
      await saveSys(id, flow, staff, null, letterhead);
      setState(dirty ? "dirty" : "saved");
    } catch (err) {
      console.error("System email save failed:", err);
      failed = true;
      dirty = true;
      setState("error");
    } finally {
      saving = false;
      if (dirty) saveTimer = setTimeout(flush, failed ? 4000 : 400);
    }
  }
  async function settle() {
    if (dirty) await flush();
    while (saving) await new Promise((r) => setTimeout(r, 100));
  }
  const onBeforeUnload = (e) => { if (dirty || saving) { e.preventDefault(); e.returnValue = ""; } };
  const onHashChange = () => {
    if (root.isConnected) return;
    flush();
    window.removeEventListener("hashchange", onHashChange);
    window.removeEventListener("beforeunload", onBeforeUnload);
  };
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("hashchange", onHashChange);

  /* ---------- Top bar ---------- */
  function renderBar() {
    const live = status === "live";
    const n = count(flow.steps);
    $('[data-role="title"]').textContent = flow.name.trim() || "Untitled system email";
    $('[data-role="sub"]').textContent = `${mo().label} · ${n} card${n === 1 ? "" : "s"}`;
    const pill = $('[data-role="pill"]');
    pill.className = "tb-pill " + (live && mode === "real" ? "is-live" : "is-draft");
    pill.textContent = live ? (mode === "real" ? "Live" : "Live · testing") : "Draft";
    liveBtn.querySelector("span").textContent = live ? "Turn off" : "Turn on";
    liveBtn.classList.toggle("is-primary", !live);
    const modeBtn = $('[data-act="mode"]');
    modeBtn.hidden = !live;
    modeBtn.querySelector("span").textContent = mode === "real" ? "Back to testing" : "Send to staff";
    modeBtn.classList.toggle("is-primary", live && mode !== "real");
    renderStory();
  }

  /* ---------- Canvas ---------- */
  const CW = 260, CH = 88, GAP = 64, HG = 48, SPLIT = 24, LBL = 64, PAD = 60;
  const view = { x: 0, y: 0, z: 1, ready: false };
  let pos = new Map();

  function measure(list) {
    let w = CW;
    for (const s of list) if (IS_BRANCH(s)) w = Math.max(w, measure(s.cfg.yes) + HG + measure(s.cfg.no));
    return w;
  }
  function layout() {
    const L = { cards: [], plus: [], labels: [], d: "" };
    const line = (d) => { L.d += d; };
    const opensEnd = (list) => !list.length || list[list.length - 1].type !== "stop";
    function place(items, cx, yIn, key, depth) {
      let prev = yIn;
      for (let i = 0; ; i++) {
        const s = items[i];
        const py = prev + GAP / 2;
        L.plus.push({ key, x: cx, y: py });
        if (!s) { line(`M${cx} ${prev}V${py}`); return py + 14; }
        const top = prev + GAP, bot = top + CH;
        line(`M${cx} ${prev}V${top}`);
        L.cards.push({ s, depth, x: cx - CW / 2, y: top });
        if (s.type === "stop") return bot;
        if (!IS_BRANCH(s)) { prev = bot; key = "after:" + s.id; continue; }
        const wy = measure(s.cfg.yes), wn = measure(s.cfg.no), total = wy + HG + wn;
        const lx = cx - total / 2 + wy / 2, rx = cx + total / 2 - wn / 2;
        const sy = bot + SPLIT, cy = bot + LBL;
        line(`M${cx} ${bot}V${sy}M${lx} ${sy}H${rx}M${lx} ${sy}V${cy}M${rx} ${sy}V${cy}`);
        L.labels.push({ yes: true, x: lx, y: (sy + cy) / 2, t: "Yes" }, { yes: false, x: rx, y: (sy + cy) / 2, t: "No" });
        const ey = place(s.cfg.yes, lx, cy, `start:${s.id}:yes`, depth + 1);
        const en = place(s.cfg.no, rx, cy, `start:${s.id}:no`, depth + 1);
        if (i === items.length - 1) return Math.max(ey, en);
        const my = Math.max(ey, en) + SPLIT;
        if (opensEnd(s.cfg.yes)) line(`M${lx} ${ey}V${my}`);
        if (opensEnd(s.cfg.no)) line(`M${rx} ${en}V${my}`);
        line(`M${lx} ${my}H${rx}`);
        prev = my;
        key = "after:" + s.id;
      }
    }
    const inner = measure(flow.steps);
    const cx = PAD + inner / 2;
    L.trigger = { x: cx - CW / 2, y: PAD };
    L.h = place(flow.steps, cx, PAD + CH, "start:root", 1) + PAD;
    L.w = inner + PAD * 2;
    return L;
  }
  function triggerText() {
    const n = flow.trigger.rules.rules.length;
    return mo().label + (n ? ` · ${n} rule${n === 1 ? "" : "s"}` : "");
  }
  function cardHtml(s, depth, x, y) {
    const t = TYPES[s.type];
    const probs = stepProblems(s, depth, mo());
    const on = sel === s.id;
    const full = summary(s, mo());
    return `<div class="ef-card is-t-${s.type}${on ? " is-sel" : ""}${probs.length ? " is-bad" : ""}"
      style="left:${x}px;top:${y}px;width:${CW}px;height:${CH}px"
      data-pick="${esc(s.id)}" tabindex="0" role="button" aria-pressed="${on}" title="${esc(full)}">
      <span class="ef-ico ${t.tone}">${I[t.icon]}</span>
      <span class="ef-card-main"><small>${esc(t.label)}</small><strong>${esc(full)}</strong>
        ${probs.length ? `<em class="ef-card-warn">${esc(probs[0])}</em>` : ""}</span>
    </div>`;
  }
  function renderCanvas() {
    const L = layout();
    pos = new Map(L.cards.map((c) => [c.s.id, c]));
    const on = sel === "trigger";
    const menu = menuAt && L.plus.find((p) => p.key === menuAt);
    world.style.width = L.w + "px";
    world.style.height = L.h + "px";
    world.innerHTML = `
      <svg class="ef-lines" width="${L.w}" height="${L.h}" aria-hidden="true"><path d="${L.d}"/></svg>
      <div class="ef-card is-t-trigger${on ? " is-sel" : ""}" style="left:${L.trigger.x}px;top:${L.trigger.y}px;width:${CW}px;height:${CH}px"
        data-pick="trigger" tabindex="0" role="button" aria-pressed="${on}">
        <span class="ef-ico is-trigger">${I[mo().icon]}</span>
        <span class="ef-card-main"><small>When this happens</small><strong>${esc(triggerText())}</strong></span>
      </div>
      ${L.cards.map((c) => cardHtml(c.s, c.depth, c.x, c.y)).join("")}
      ${L.labels.map((b) => `<span class="ef-bl${b.yes ? " is-yes" : ""}" style="left:${b.x}px;top:${b.y}px">${esc(b.t)}</span>`).join("")}
      ${L.plus.map((p) => `<button type="button" class="ef-plus${p.key === menuAt ? " is-open" : ""}" style="left:${p.x}px;top:${p.y}px"
        data-add="${esc(p.key)}" aria-label="Add a card here" aria-expanded="${p.key === menuAt}">${I.plus}</button>`).join("")}
      ${menu ? `<div class="ef-menu" style="left:${menu.x}px;top:${menu.y + 22}px">${ADDABLE.map((t) =>
        `<button type="button" data-ins="${esc(menu.key)}" data-type="${t}">${I[TYPES[t].icon]}<span>${esc(TYPES[t].short)}</span></button>`).join("")}</div>` : ""}`;
    if (!view.ready && canvas.clientWidth) { fit(true); view.ready = true; }
    applyView();
    renderStory();
  }

  /* ---------- What it does, in plain words ---------- */
  function storyStep(s) {
    const c = s.cfg, m = mo();
    const path = (title, items) => `<div class="ef-story-path"><b>${title}</b>${items.length
      ? `<ol>${items.map(storyStep).join("")}</ol>` : '<p class="ef-story-none">Nothing on this path.</p>'}</div>`;
    if (s.type === "branch") return `<li><span>Check: ${esc(describeRules(c.rules, m))}</span>${path("Yes", c.yes)}${path("No", c.no)}</li>`;
    const text = s.type === "email" ? `Email ${toText(c, m)}: “${c.subject.trim() || "no subject yet"}”`
      : s.type === "wait" ? `Wait: ${waitText(c).toLowerCase()}`
      : s.type === "todo" ? `Give ${toText(c, m)} a to-do: “${summary(s, m)}”`
      : "End";
    return `<li><span>${esc(text)}</span></li>`;
  }
  function renderStory() {
    if (!storyBody) return;
    const m = mo(), h = flow.hours;
    const probs = flowProblems(flow);
    const rules = flow.trigger.rules.rules.length ? ` Only for ${m.record}s where ${describeRules(flow.trigger.rules, m)}.` : "";
    storyBody.innerHTML = `
      <p><b>Starts:</b> ${esc(m.label)}.${esc(rules)}</p>
      ${flow.steps.length ? `<ol class="ef-story-steps">${flow.steps.map(storyStep).join("")}</ol>`
        : '<p class="ef-story-none">No cards yet. Press + under the trigger to add the first one.</p>'}
      <p><b>Stops by itself</b> as soon as ${esc(m.finished)}. Emails go out ${esc(hoursText(h))}, ${esc(daysText(h))},
        Perth time${h.closed ? ", not on clinic closed days" : ""}.</p>
      ${m.builtin ? `<p class="muted">${esc(m.record.charAt(0).toUpperCase() + m.record.slice(1))}s this doesn't start for still get the built-in email.</p>` : ""}
      ${probs.length ? `<p class="ef-story-warn"><b>${probs.length} thing${probs.length === 1 ? "" : "s"} to finish before it can be turned on.</b> ${esc(probs[0])}</p>`
        : status === "live" ? "" : '<p class="ef-story-ok">Ready to turn on.</p>'}`;
  }

  /* ---------- Moving and zooming ---------- */
  const clampZ = (z) => Math.min(1.6, Math.max(0.3, z));
  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
    const g = 20 * view.z;
    canvas.style.backgroundSize = `${g}px ${g}px`;
    canvas.style.backgroundPosition = `${view.x}px ${view.y}px`;
    zoomLbl.textContent = Math.round(view.z * 100) + "%";
  }
  function zoomAt(f, px, py) {
    const z = clampZ(view.z * f);
    view.x = px - (px - view.x) * (z / view.z);
    view.y = py - (py - view.y) * (z / view.z);
    view.z = z;
    applyView();
  }
  function fit(widthOnly) {
    const vw = canvas.clientWidth, vh = canvas.clientHeight;
    const w = parseFloat(world.style.width) || 1, h = parseFloat(world.style.height) || 1;
    view.z = clampZ(Math.min(1, (vw - 24) / w, widthOnly ? 1 : (vh - 24) / h));
    view.x = (vw - w * view.z) / 2;
    view.y = widthOnly ? 0 : (vh - h * view.z) / 2;
    applyView();
  }
  function reveal(cardId) {
    const c = pos.get(cardId);
    if (!c) return;
    const vw = canvas.clientWidth, vh = canvas.clientHeight;
    const sx = view.x + c.x * view.z, sy = view.y + c.y * view.z;
    if (sx >= 0 && sy >= 0 && sx + CW * view.z <= vw && sy + CH * view.z <= vh) return;
    view.x = vw / 2 - (c.x + CW / 2) * view.z;
    view.y = vh / 2 - (c.y + CH / 2) * view.z;
    applyView();
  }
  const ptrs = new Map();
  let dragDist = 0;
  const spread = () => { const [a, b] = [...ptrs.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button > 0 || e.target.closest("[data-pick], [data-add], [data-ins], [data-zoom], .ef-menu")) return;
    canvas.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) dragDist = 0;
    canvas.classList.add("is-panning");
  });
  canvas.addEventListener("pointermove", (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    if (ptrs.size === 2) {
      const before = spread();
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const [a, b] = [...ptrs.values()];
      const r = canvas.getBoundingClientRect();
      zoomAt(spread() / before, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
    } else {
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      view.x += dx; view.y += dy;
      dragDist += Math.abs(dx) + Math.abs(dy);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      applyView();
    }
  });
  const endPtr = (e) => { ptrs.delete(e.pointerId); if (!ptrs.size) canvas.classList.remove("is-panning"); };
  canvas.addEventListener("pointerup", endPtr);
  canvas.addEventListener("pointercancel", endPtr);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = canvas.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    } else { view.x -= e.deltaX; view.y -= e.deltaY; applyView(); }
  }, { passive: false });

  /* ---------- Adding cards ---------- */
  function insertAt(key, type) {
    if (count(flow.steps) >= MAX_STEPS) { showToast(`Up to ${MAX_STEPS} cards.`); return; }
    let list, idx, depth;
    if (key === "start:root") { list = flow.steps; idx = 0; depth = 1; }
    else if (key.startsWith("after:")) {
      const r = find(flow.steps, key.slice(6));
      if (!r) return;
      list = r.list; idx = r.i + 1; depth = r.depth;
    } else {
      const [, bid, sideKey] = key.split(":");
      const r = find(flow.steps, bid);
      if (!r) return;
      list = r.list[r.i].cfg[sideKey]; idx = 0; depth = r.depth + 1;
    }
    if (type === "branch" && depth > MAX_DEPTH) { showToast(`If / else can only go ${MAX_DEPTH} deep.`); return; }
    if (type === "stop" && idx < list.length) { showToast("End goes at the bottom of a path. Add it after the last card."); return; }
    const s = blank(type);
    const m = mo();
    if ((type === "email" || type === "todo") && !m.tick) { s.cfg.to = m.people.length ? "person" : "admins"; s.cfg.person = m.people.length ? m.people[0][0] : ""; }
    if (type === "email") s.cfg.photo = !!m.photo;
    if (type === "branch") s.cfg.rules.rules.push(newRule(m));
    list.splice(idx, 0, s);
    menuAt = null;
    sel = s.id;
    changed();
    renderCanvas();
    renderSide();
    reveal(s.id);
  }
  function palAdd(type) {
    if (!sel || sel === "trigger") {
      const last = flow.steps[flow.steps.length - 1];
      if (last && (last.type === "stop" || IS_BRANCH(last))) {
        showToast(IS_BRANCH(last) ? "Click a card inside one of its paths first, then add." : "It already ends here. Click a card first, then add.");
        return;
      }
      insertAt(last ? "after:" + last.id : "start:root", type);
      return;
    }
    const r = find(flow.steps, sel);
    if (!r) return;
    const cur = r.list[r.i];
    if (IS_BRANCH(cur)) { insertAt(`start:${cur.id}:yes`, type); return; }
    if (cur.type === "stop") { showToast("Nothing can go after End."); return; }
    insertAt("after:" + cur.id, type);
  }
  function pick(cardId) {
    sel = sel === cardId ? null : cardId;
    menuAt = null;
    renderCanvas();
    renderSide();
    if (sel && window.matchMedia("(max-width: 1100px)").matches) side.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  canvas.addEventListener("click", (e) => {
    const zb = e.target.closest("[data-zoom]");
    if (zb) {
      const k = zb.dataset.zoom, cw = canvas.clientWidth / 2, ch = canvas.clientHeight / 2;
      if (k === "fit") fit(false);
      else if (k === "100") zoomAt(1 / view.z, cw, ch);
      else zoomAt(k === "in" ? 1.2 : 1 / 1.2, cw, ch);
      return;
    }
    const ins = e.target.closest("[data-ins]");
    if (ins) { insertAt(ins.dataset.ins, ins.dataset.type); return; }
    const add = e.target.closest("[data-add]");
    if (add) { menuAt = menuAt === add.dataset.add ? null : add.dataset.add; renderCanvas(); return; }
    const card = e.target.closest("[data-pick]");
    if (card) { pick(card.dataset.pick); return; }
    if (menuAt && dragDist < 4 && !e.target.closest(".ef-menu")) { menuAt = null; renderCanvas(); }
  });
  canvas.addEventListener("keydown", (e) => {
    const card = e.target.closest("[data-pick]");
    if (card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pick(card.dataset.pick); }
    if (e.key === "Escape" && menuAt) { menuAt = null; renderCanvas(); }
  });
  root.querySelector(".ef-pal").addEventListener("click", (e) => {
    const b = e.target.closest("[data-pal]");
    if (b) palAdd(b.dataset.pal);
  });

  /* ---------- Side panel ---------- */
  const opt = (pairs, cur) => pairs.map(([v, l]) => `<option value="${esc(v)}"${String(cur) === String(v) ? " selected" : ""}>${esc(l)}</option>`).join("");
  const chipsHtml = (withBlocks) => {
    const m = mo();
    return `<div class="tb-chips">
      <div class="tb-chipgroup"><span>Details</span><div class="fe-chiprow">${m.blanks.map(([k]) =>
        `<button type="button" class="fe-ins" data-token="${esc(k)}">{${esc(k)}}</button>`).join("")}</div></div>
      ${withBlocks ? `<div class="tb-chipgroup"><span>Parts the portal builds <small>(message only)</small></span><div class="fe-chiprow">${m.blocks.map((b) =>
        `<button type="button" class="fe-ins is-smart" data-token="${esc(b)}">{${esc(b)}}</button>`).join("")}</div></div>` : ""}
    </div>`;
  };
  const editorGroups = () => {
    const m = mo();
    return [
      { title: "Details", tokens: m.blanks.map(([name]) => ({ name, kind: "", hint: "" })) },
      { title: "Parts the portal builds", tokens: m.blocks.map((name) => ({ name, kind: "smart", hint: "" })) },
    ];
  };
  function whoHtml(c) {
    const m = mo();
    const modes = [
      m.tick && ["tick", `Everyone with the “${m.tick[1]}” tick`],
      m.people.length && ["person", "Someone on the record"],
      ["roles", "Everyone in a role"], ["staff", "Chosen staff"], ["admins", "The Admins"],
    ].filter(Boolean);
    let more = "";
    if (c.to === "tick") more = '<small class="muted">Change who has the tick in Staff → Roles & access. Admins only get it if Always allow is ticked on their own record.</small>';
    else if (c.to === "person") more = `<select class="fb-select" data-k="person"><option value="">Choose who</option>${opt(m.people, c.person)}</select>`;
    else if (c.to === "roles" || c.to === "staff") {
      if (staffList === null) more = `<p class="tb-none">${staffError ? "Couldn't load the staff list. Refresh to try again." : "Loading staff…"}</p>`;
      else if (c.to === "roles") {
        const roles = [...new Set(["Admin", ...staffList.map((x) => x.role).filter(Boolean)])];
        more = `<div class="ef-checks">${roles.map((r) => `<label class="fe-check"><input type="checkbox" data-rolecheck="${esc(r)}"${c.roles.includes(r) ? " checked" : ""} /> ${esc(r)}</label>`).join("")}</div>`;
      } else {
        more = `<div class="ef-checks">${staffList.map((x) => `<label class="fe-check"><input type="checkbox" data-staffcheck="${esc(x.id)}"${c.staffIds.includes(x.id) ? " checked" : ""}${x.hasEmail ? "" : " disabled"} />
          ${esc(x.name)} <small class="muted">${esc(x.role || "")}${x.hasEmail ? "" : " · no email on file"}</small></label>`).join("")}</div>`;
      }
    }
    return `<label class="tb-field"><span>Send to</span><select class="fb-select" data-k="to" data-rerender>${opt(modes, c.to)}</select></label>${more}`;
  }
  function rulesHtml(g, rg, empty) {
    const m = mo(), fs = fieldsOf(m);
    return `<div class="se-rules">
      ${g.rules.length > 1 ? `<label class="se-match">Match <select class="fb-select" data-rm="${rg}">${opt([["all", "all of these"], ["any", "any of these"]], g.match)}</select></label>` : ""}
      ${g.rules.length ? g.rules.map((r, i) => {
        const f = fieldOf(m, r.field) || fs[0];
        const type = f[2];
        const at = `data-rg="${rg}" data-ri="${i}"`;
        const val = type === "bool" ? "<span></span>"
          : type === "choice" ? `<select class="fb-select" ${at} data-rk="value">${opt(f[3], r.value)}</select>`
          : `<input class="fe-input" ${at} data-rk="value" type="${type === "number" ? "number" : "text"}" maxlength="120" value="${esc(r.value)}" placeholder="${type === "number" ? "e.g. 2" : "Type…"}" />`;
        return `<div class="se-rule">
          <select class="fb-select" ${at} data-rk="field">${opt(fs.map(([k, l]) => [k, l]), f[0])}</select>
          <select class="fb-select" ${at} data-rk="op">${opt(OPS[type], r.op)}</select>
          ${val}
          <button type="button" class="ib-tool is-danger" data-act="rule-del" ${at} aria-label="Remove rule" title="Remove">${I.trash}</button>
        </div>`;
      }).join("") : `<p class="tb-none">${esc(empty)}</p>`}
      <button type="button" class="lh-btn is-quiet" data-act="rule-add" data-rg="${rg}">${I.plus}<span>Add a rule</span></button>
    </div>`;
  }

  function settingsHtml() {
    const t = flow.trigger, h = flow.hours, s = flow.style, m = mo();
    const sw = (key, list) => `<div class="tb-swatches">${list.map((c) => `
      <label class="tb-sw" title="${c}"><input type="radio" name="se-${key}" data-style="${key}" value="${c}"${s[key] === c ? " checked" : ""} />
        <span style="background:${c}"></span></label>`).join("")}</div>`;
    return `
      <div class="ef-side-head"><span class="ef-ico is-trigger">${I[m.icon]}</span>
        <div><strong>Settings</strong><small>Click a card on the left to set it up</small></div></div>
      <section class="ef-sec" data-role="runs"></section>
      <section class="ef-sec"><h4>About this email</h4>
        <label class="tb-field"><span>Name</span><input class="fe-input" data-f="name" maxlength="120" value="${esc(flow.name)}" /></label>
        <label class="tb-field"><span>Description <small>(optional)</small></span>
          <textarea class="fe-input" data-f="description" rows="2" maxlength="300">${esc(flow.description)}</textarea></label>
      </section>
      <section class="ef-sec"><h4>When this happens</h4>
        ${GROUPS.map((g) => `<p class="se-ghead">${esc(g)}</p><div class="ef-radios">${MOMENTS.filter((x) => x.group === g).map((x) => `
          <label class="fe-check${x.soon ? " is-soon" : ""}"><input type="radio" name="se-moment" data-f="trigger.moment" value="${x.key}"${t.moment === x.key ? " checked" : ""}${x.soon ? " disabled" : ""} />
            ${esc(x.label)}${x.soon ? ' <small class="muted">· coming soon</small>' : ""}</label>`).join("")}</div>`).join("")}
        <div class="tb-field"><span>Only start for ${esc(m.record)}s where… <small>(optional)</small></span>
          ${rulesHtml(t.rules, "trigger", `Every ${m.record} starts it.`)}</div>
        ${m.event ? "" : `<label class="fe-check"><input type="checkbox" data-f="trigger.existing"${t.existing ? " checked" : ""} />
          Also start for ${esc(m.record)}s already waiting when it's turned on</label>`}
        <p class="tb-info">It stops by itself as soon as ${esc(m.finished)}.${m.builtin
          ? ` ${esc(m.record.charAt(0).toUpperCase() + m.record.slice(1))}s it doesn't start for still get the built-in email.` : ""}</p>
      </section>
      <section class="ef-sec"><h4>When emails go out</h4>
        <div class="se-row">
          <label class="tb-field"><span>From</span><select class="fb-select" data-f="hours.from">${opt(HOUR_FROM, h.from)}</select></label>
          <label class="tb-field"><span>Until</span><select class="fb-select" data-f="hours.to">${opt(HOUR_TO, h.to)}</select></label>
        </div>
        <div class="tb-field"><span>On these days</span>
          <div style="display:flex;flex-wrap:wrap;gap:4px 14px">${DAYS.map(([d, l]) => `<label class="fe-check"><input type="checkbox" data-day="${d}"${
            h.days.includes(d) ? " checked" : ""} /> ${l}</label>`).join("")}</div></div>
        <label class="fe-check"><input type="checkbox" data-f="hours.closed"${h.closed ? " checked" : ""} /> Not on clinic closed days</label>
        <small class="muted">Perth time. Midnight to midnight means any time of day. One that comes due outside these hours or days
          goes out at the next allowed time. Changing these also moves any already waiting, within 5 minutes.</small>
      </section>
      <section class="ef-sec"><h4>Email design</h4>
        <div class="tb-field"><span>Background</span>${sw("background", EMAIL_BACKGROUNDS)}</div>
        <div class="tb-field"><span>Accent <small>(headings, links and buttons)</small></span>${sw("accent", EMAIL_ACCENTS)}</div>
        <label class="fe-check"><input type="checkbox" data-style="logo"${s.logo ? " checked" : ""} /> Clinic logo at the top</label>
        <label class="fe-check"><input type="checkbox" data-style="footer"${s.footer ? " checked" : ""} /> Clinic details at the bottom</label>
      </section>`;
  }

  function stepBodyHtml(s) {
    const c = s.cfg, m = mo();
    if (s.type === "email") {
      const missing = m.need && !new RegExp(`\\{\\s*${m.need}\\s*\\}`, "i").test(c.body || "");
      return `
        <section class="ef-sec">
          ${whoHtml(c)}
          <label class="tb-field"><span>If nobody gets it, send it to <small>(optional)</small></span>
            <input class="fe-input" type="email" data-k="fallback" maxlength="254" value="${esc(c.fallback)}" placeholder="name@dermedica.com.au" /></label>
          ${m.photo ? `<label class="fe-check"><input type="checkbox" data-k="photo"${c.photo ? " checked" : ""} /> Attach the photo of the ${esc(m.record)}</label>` : ""}
        </section>
        <section class="ef-sec">
          <label class="tb-field"><span>Subject</span>
            <input class="fe-input" data-k="subject" data-tokens maxlength="200" value="${esc(c.subject)}" /></label>
          <div class="tb-field"><span>Message</span><div data-role="editor"></div></div>
          ${chipsHtml(true)}
          <small class="muted">Tap a detail to add it where your cursor is. Put each part the portal builds on a line of its own,
            and it becomes the whole table, list or button.</small>
          ${missing ? `<p class="se-warn">Without {${esc(m.need)}}, staff get no button to open the ${esc(m.record)}.</p>` : ""}
        </section>
        <section class="ef-sec"><h4>Preview <small>(with example details)</small></h4><div data-role="prev"></div></section>`;
    }
    if (s.type === "wait") {
      return `
        <section class="ef-sec">
          <div class="tb-field"><span>Wait for</span>
            <div class="fe-num ef-wait">
              ${c.unit === "nextday" ? "" : `<input class="fe-input" type="number" min="1" max="72" step="1" data-k="num" value="${esc(c.num)}" />`}
              <select class="fb-select" data-k="unit" data-rerender>${opt(WAIT_UNITS.map(([v, l]) => [v, l]), c.unit)}</select>
            </div></div>
          <p class="tb-info">Counted from the card before. Working days skip weekends and clinic closed days.
            If the ${esc(m.record)} is finished while waiting, nothing more is sent.</p>
        </section>`;
    }
    if (s.type === "branch") {
      return `
        <section class="ef-sec">
          <div class="tb-field"><span>Check</span>${rulesHtml(c.rules, "step", "Add a rule to decide what goes down Yes.")}</div>
          <p class="tb-info">${esc(m.record.charAt(0).toUpperCase() + m.record.slice(1))}s that match carry on down <strong>Yes</strong>.
            Everything else goes down <strong>No</strong>. Checked when it gets to this card, so “Days waiting” is how long it's been by then.</p>
        </section>`;
    }
    if (s.type === "todo") {
      return `
        <section class="ef-sec">
          ${whoHtml(c)}
          <label class="tb-field"><span>To-do</span>
            <textarea class="fe-input" data-k="text" data-tokens rows="4" maxlength="480"
              placeholder="e.g. Follow up {Supplier}: the order hasn't arrived">${esc(c.text)}</textarea></label>
          ${chipsHtml(false)}
          <label class="tb-field"><span>Due</span><select class="fb-select" data-k="dueDays">${opt(DUE_DAYS, c.dueDays)}</select></label>
          <p class="tb-info">It goes on their task list (My dashboard → Tasks) and they get an email. While testing, it comes to you, marked [Test].</p>
        </section>`;
    }
    return '<section class="ef-sec"><p class="tb-info">This path stops here. Paths without End also stop after their last card.</p></section>';
  }

  const sideBusy = () => side.contains(document.activeElement)
    && document.activeElement.matches("input, textarea, select, [contenteditable]");
  let sideRedrawDue = false;
  function redrawSideSoon() {
    if (!root.isConnected || editor) return;
    if (sideBusy()) { sideRedrawDue = true; return; }
    renderSide();
  }
  side.addEventListener("focusout", () => setTimeout(() => {
    if (sideRedrawDue && !sideBusy()) { sideRedrawDue = false; redrawSideSoon(); }
  }, 0));
  function selStep() {
    if (!sel || sel === "trigger") return null;
    const r = find(flow.steps, sel);
    return r ? r.list[r.i] : null;
  }

  function renderSide() {
    editor = null;
    lastText = null;
    const r = sel && sel !== "trigger" ? find(flow.steps, sel) : null;
    if (!r) {
      if (sel !== "trigger") sel = null;
      side.innerHTML = settingsHtml();
      renderRuns();
      return;
    }
    const s = r.list[r.i];
    const t = TYPES[s.type];
    side.innerHTML = `
      <div class="ef-side-head"><span class="ef-ico ${t.tone}">${I[t.icon]}</span>
        <div><strong>${esc(t.label)}</strong><small>Card ${r.i + 1} of ${r.list.length} on this path</small></div>
        <button type="button" class="ef-x" data-act="close" aria-label="Close and show settings">×</button></div>
      <div class="ef-side-tools">
        <button type="button" class="ib-tool" data-move="-1"${r.i === 0 ? " disabled" : ""} aria-label="Move up" title="Move up">${I.up}</button>
        <button type="button" class="ib-tool" data-move="1"${r.i === r.list.length - 1 ? " disabled" : ""} aria-label="Move down" title="Move down">${I.down}</button>
        <button type="button" class="ib-tool is-danger" data-act="remove" aria-label="Remove card" title="Remove">${I.trash}</button>
      </div>
      ${stepBodyHtml(s)}`;
    if (s.type === "email") {
      editor = createRichEditor(side.querySelector('[data-role="editor"]'), {
        onInput: () => { s.cfg.body = editor.getHtml(); changed(); renderCanvas(); previewSoon(); warnNeed(s); },
        onFocus: () => { lastText = null; },
        pickImage: () => openImagePicker({ isAdmin: true }),
        accent: () => flow.style.accent,
        logo: () => (letterhead && letterhead.logo) || "",
        tokens: editorGroups,
      });
      editor.setHtml(s.cfg.body || "");
      renderPreview();
    }
    if ((s.type === "email" || s.type === "todo") && (s.cfg.to === "roles" || s.cfg.to === "staff")) loadStaff();
  }
  function warnNeed(s) {
    const m = mo();
    const missing = m.need && !new RegExp(`\\{\\s*${m.need}\\s*\\}`, "i").test(s.cfg.body || "");
    let w = side.querySelector(".se-warn");
    if (!missing) { if (w) w.remove(); return; }
    if (w) return;
    w = document.createElement("p");
    w.className = "se-warn";
    w.textContent = `Without {${m.need}}, staff get no button to open the ${m.record}.`;
    const chips = side.querySelector(".tb-chips");
    if (chips) chips.parentNode.appendChild(w);
  }

  function sampleVals() {
    const c = clinicDetails(letterhead);
    const vals = new Map(mo().blanks.map(([k, v]) => [k.toLowerCase(), v]));
    vals.set("clinic phone", c.phone || "");
    vals.set("clinic email", c.email || "");
    vals.set("clinic address", c.address || "");
    return vals;
  }
  function renderPreview() {
    const box = side.querySelector('[data-role="prev"]');
    const s = selStep();
    if (!box || !s || s.type !== "email") return;
    const m = mo(), lh = letterhead || {}, vals = sampleVals();
    const inner = fillTemplateHtml(insertBlocks(s.cfg.body || "", m, flow.style.accent || "#5fae96"), vals);
    box.innerHTML = `<div class="tb-mail">
      <div class="tb-mail-row"><span>To</span><span>${esc(toText(s.cfg, m))}</span></div>
      <div class="tb-mail-row"><span>Subject</span><strong>${subjectHtml(fillTemplate(s.cfg.subject, vals)) || "<em>No subject yet</em>"}</strong></div>
      ${m.photo && s.cfg.photo ? `<div class="tb-mail-row"><span>Attached</span><span>The photo of the ${esc(m.record)}</span></div>` : ""}
      <div class="tb-mail-body tb-mail-shell" data-role="shell">${plainText(s.cfg.body)
        ? emailShell(inner, flow.style, { clinic: clinicDetails(lh), hasLogo: !!lh.logo }) : '<p class="tb-none">No message yet.</p>'}</div></div>`;
    hydrateRichImages(box.querySelector('[data-role="shell"]'), { logo: lh.logo || "" });
  }
  let prevTimer = 0;
  const previewSoon = () => { clearTimeout(prevTimer); prevTimer = setTimeout(renderPreview, 300); };

  function loadStaff() {
    if (staffList !== null || staffError) return;
    fetchStaffList()
      .then((l) => { staffList = l; })
      .catch((err) => { console.warn("Staff list failed:", err); staffError = true; })
      .finally(redrawSideSoon);
  }

  /* ---------- Changes ---------- */
  const groupFor = (rg) => (rg === "trigger" ? flow.trigger.rules : (selStep() && selStep().cfg.rules) || null);
  function setFlowValue(path, el) {
    const v = el.type === "checkbox" ? el.checked : el.value;
    if (path === "name" || path === "description") { flow[path] = v; return; }
    const [a, b] = path.split(".");
    flow[a][b] = ["hours.from", "hours.to"].includes(path) ? Number(v) : v;
    if (a === "hours") withSkip(flow.hours);
  }

  side.addEventListener("focusin", (e) => { if (e.target.matches("[data-tokens]")) lastText = e.target; });
  side.addEventListener("mousedown", (e) => { if (e.target.closest("[data-token]")) e.preventDefault(); });

  side.addEventListener("input", (e) => {
    const el = e.target, d = el.dataset;
    if (el.closest(".re")) return;   // the message editor reports its own changes
    if (d.f !== undefined) {
      setFlowValue(d.f, el);
      if (d.f === "trigger.moment") {
        flow.trigger.rules = { match: "all", rules: [] };
        const m = mo();
        if (m.event) flow.trigger.existing = false;
        walk(flow.steps, (s) => {
          if ((s.type === "email" || s.type === "todo") && s.cfg.to === "tick" && !m.tick) { s.cfg.to = m.people.length ? "person" : "admins"; s.cfg.person = m.people.length ? m.people[0][0] : ""; }
          if (s.type === "email" && !m.photo) s.cfg.photo = false;
        });
        renderSide();
      }
      changed();
      renderCanvas();
      return;
    }
    if (d.style !== undefined) {
      flow.style[d.style] = el.type === "checkbox" ? el.checked : el.value;
      changed();
      return;
    }
    if (d.day !== undefined) {   // a day of the week ticked or unticked
      const set = new Set(flow.hours.days);
      if (el.checked) set.add(Number(d.day)); else set.delete(Number(d.day));
      if (!set.size) { el.checked = true; showToast("Choose at least one day."); return; }
      flow.hours.days = [...set].sort();
      withSkip(flow.hours);
      changed();
      return;
    }
    if (d.rm !== undefined) {
      const g = groupFor(d.rm);
      if (g) { g.match = el.value === "any" ? "any" : "all"; changed(); renderCanvas(); }
      return;
    }
    if (d.rk !== undefined) {
      const g = groupFor(d.rg);
      const r = g && g.rules[Number(d.ri)];
      if (!r) return;
      if (d.rk === "field") {
        const f = fieldOf(mo(), el.value);
        if (!f) return;
        r.field = f[0]; r.op = OPS[f[2]][0][0]; r.value = f[2] === "choice" ? f[3][0][0] : "";
        changed(); renderCanvas(); renderSide();
        return;
      }
      r[d.rk] = el.value;
      changed(); renderCanvas();
      return;
    }
    const s = selStep();
    if (!s) return;
    if (d.k) {
      const k = d.k;
      s.cfg[k] = el.type === "checkbox" ? el.checked : ["num", "dueDays"].includes(k) ? Number(el.value) : el.value;
      if (k === "to" && (el.value === "roles" || el.value === "staff")) loadStaff();
      if (k === "to" && el.value === "person" && !s.cfg.person) s.cfg.person = (mo().people[0] || [""])[0];
    } else if (d.rolecheck !== undefined) {
      const set = new Set(s.cfg.roles);
      if (el.checked) set.add(d.rolecheck); else set.delete(d.rolecheck);
      s.cfg.roles = [...set];
    } else if (d.staffcheck !== undefined) {
      const set = new Set(s.cfg.staffIds);
      if (el.checked) set.add(d.staffcheck); else set.delete(d.staffcheck);
      s.cfg.staffIds = [...set];
    } else return;
    changed();
    renderCanvas();
    if (d.rerender !== undefined) renderSide();
    else if (s.type === "email") previewSoon();
  });

  side.addEventListener("click", async (e) => {
    if (e.target.closest('[data-act="runs-refresh"]')) { runs = null; renderRuns(); return; }
    const sr = e.target.closest("[data-stoprun]");
    if (sr) { stopRun(sr); return; }
    const sn = e.target.closest("[data-sendnow]");
    if (sn) { sendNow(sn); return; }

    const ra = e.target.closest('[data-act="rule-add"]');
    if (ra) {
      const g = groupFor(ra.dataset.rg);
      if (!g) return;
      if (g.rules.length >= 20) { showToast("Up to 20 rules."); return; }
      g.rules.push(newRule(mo()));
      changed(); renderCanvas(); renderSide();
      return;
    }
    const rd = e.target.closest('[data-act="rule-del"]');
    if (rd) {
      const g = groupFor(rd.dataset.rg);
      if (!g) return;
      g.rules.splice(Number(rd.dataset.ri), 1);
      changed(); renderCanvas(); renderSide();
      return;
    }

    const tok = e.target.closest("[data-token]");
    if (tok) {
      const name = tok.dataset.token;
      if (lastText && lastText.isConnected) {
        const el = lastText;
        if (mo().blocks.includes(name) && el.dataset.k === "subject") { showToast("Parts the portal builds can only go in the message."); return; }
        const ins = `{${name}}`;
        const start = el.selectionStart ?? el.value.length, end = el.selectionEnd ?? start;
        el.value = el.value.slice(0, start) + ins + el.value.slice(end);
        el.focus();
        el.setSelectionRange(start + ins.length, start + ins.length);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (editor) editor.insertToken(name);
      else showToast("Click in the subject or message first.");
      return;
    }
    if (e.target.closest('[data-act="close"]')) { sel = null; renderCanvas(); renderSide(); return; }

    const mv = e.target.closest("[data-move]");
    if (mv && sel) {
      const r = find(flow.steps, sel);
      if (!r) return;
      const j = r.i + Number(mv.dataset.move);
      if (j < 0 || j >= r.list.length) return;
      if (r.list[r.i].type === "stop" || r.list[j].type === "stop") { showToast("End always stays at the bottom of its path."); return; }
      [r.list[r.i], r.list[j]] = [r.list[j], r.list[r.i]];
      changed(); renderCanvas(); renderSide();
      return;
    }
    if (e.target.closest('[data-act="remove"]') && sel) {
      const r = find(flow.steps, sel);
      if (!r) return;
      const s = r.list[r.i];
      const inside = IS_BRANCH(s) ? count(s.cfg.yes) + count(s.cfg.no) : 0;
      if (inside && !(await confirmDialog({
        title: "Remove this If / else?",
        message: `The ${inside} card${inside === 1 ? "" : "s"} inside Yes and No will be removed too. Anything waiting at them stops.`,
        confirmLabel: "Remove", tone: "danger",
      }))) return;
      const at = find(flow.steps, s.id);
      if (!at) return;
      at.list.splice(at.i, 1);
      sel = null;
      changed(); renderCanvas(); renderSide();
    }
  });

  /* ---------- Records going through it ---------- */
  const RUN_ST = { active: ["Waiting", "is-active"], done: ["Finished", "is-done"], stopped: ["Stopped", ""], failed: ["Not sent", "is-failed"] };
  const when = (ms) => (ms ? new Date(Number(ms)).toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");
  async function loadRuns() {
    if (runsLoading) return;
    runsLoading = true;
    try {
      let snap;
      try {
        snap = await getDocs(query(collection(db, RUNS), where("sysId", "==", id), orderBy("startedAt", "desc"), limit(100)));
      } catch (e2) {
        if (!e2 || e2.code !== "failed-precondition") throw e2;
        console.warn("Make the system_email_runs index (sysId, startedAt) so the newest show first:", e2.message);
        snap = await getDocs(query(collection(db, RUNS), where("sysId", "==", id), limit(100)));
      }
      runs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.startedAt || "").localeCompare(String(a.startedAt || "")));
      runsErr = "";
    } catch (err) {
      console.warn("System email runs failed:", err);
      runs = [];
      runsErr = err && err.code === "permission-denied" ? "blocked" : "error";
    } finally {
      runsLoading = false;
    }
    if (root.isConnected) renderRuns();
  }
  function runHtml(r) {
    const [lbl, cls] = RUN_ST[r.status] || [r.status || "", ""];
    const testing = r.mode === "test" && r.status === "active";
    const at = r.status === "active" && r.next ? find(flow.steps, r.next) : null;
    const step = at ? at.list[at.i] : null;
    const next = step ? `Next: ${TYPES[step.type].short}${Number(r.dueAt) > Date.now() ? ` · ${when(r.dueAt)}` : ""}` : "";
    return `<div class="ef-run">
      <div class="ef-run-top"><strong>${esc(r.title || "Unknown")}</strong>
        <span class="ef-st ${testing ? "is-test" : cls}">${testing ? "Testing" : esc(lbl)}</span></div>
      <small>${esc([`Started ${when(Date.parse(r.startedAt || "")) || ""}`, `${Number(r.sent) || 0} sent`].join(" · "))}</small>
      ${next ? `<small>${esc(next)}</small>` : ""}
      ${r.reason && r.status !== "active" ? `<small>${esc(r.reason)}</small>` : ""}
      ${r.status === "active" ? `<div class="ef-run-acts">
        <button type="button" class="lh-btn" data-sendnow="${esc(r.id)}">Send now</button>
        <button type="button" class="lh-btn is-quiet" data-stoprun="${esc(r.id)}">Stop for this one</button></div>` : ""}
    </div>`;
  }
  function renderRuns() {
    const box = side.querySelector('[data-role="runs"]');
    if (!box) return;
    const m = mo();
    if (runs === null) { box.innerHTML = `<h4>${esc(m.short)}s going through it</h4><p class="tb-none">Loading…</p>`; loadRuns(); return; }
    const n = (k) => runs.filter((r) => r.status === k).length;
    const list = runs.slice(0, 12);
    box.innerHTML = `
      <div class="ef-runs-head"><h4>${esc(m.short)}s going through it</h4>
        <button type="button" class="lh-btn is-quiet" data-act="runs-refresh">Refresh</button></div>
      ${runsErr ? `<p class="tb-none tb-bad">${runsErr === "blocked" ? "Blocked. Publish the system_email_runs Firestore rule." : "Couldn't load. Press Refresh."}</p>` : ""}
      ${!runs.length && !runsErr ? `<p class="tb-none">${status === "live" ? `Nothing yet. It starts when ${esc(m.label.charAt(0).toLowerCase() + m.label.slice(1))}.`
        : "Nothing yet. Turn it on to start it, or use Send me a test."}</p>` : ""}
      ${runs.length ? `<div class="ef-runs-n">${Object.keys(RUN_ST).filter((k) => n(k))
        .map((k) => `<span class="ef-st ${RUN_ST[k][1]}">${n(k)} ${RUN_ST[k][0].toLowerCase()}</span>`).join("")}</div>` : ""}
      ${list.map(runHtml).join("")}
      ${runs.length > list.length ? `<small class="muted">Showing the latest ${list.length} of ${runs.length}.</small>` : ""}`;
  }
  async function stopRun(btn) {
    if (!(await confirmDialog({
      title: "Stop for this one?", message: "Nothing more is sent about it from this system email.",
      confirmLabel: "Stop", cancelLabel: "Keep going", tone: "danger",
    }))) return;
    btn.disabled = true;
    try {
      const r = await callApi({ action: "systemEmail", op: "stopRun", runId: btn.dataset.stoprun });
      if (r && r.ok === false) throw Object.assign(new Error("Not stopped"), { code: r.error });
      showToast("Stopped.");
      runs = null;
      renderRuns();
    } catch (ex) {
      console.error("Stop failed:", ex);
      showToast(ex && ex.code === "NOT_ACTIVE" ? "It has already finished." : "Couldn't stop it. Try again.");
      if (btn.isConnected) btn.disabled = false;
    }
  }

  /* ---------- Send now: the next card goes straight away, whatever the hours ---------- */
  const NOW_ERR = {
    QUOTA: "The clinic's email limit for today is nearly used up. Try again tomorrow.",
    NOT_FOUND: "That one isn't there any more. Press Refresh.",
    FORBIDDEN: "Only Admins can do this.",
    UNAUTHORIZED: "Your login has timed out. Log out and back in, then try again.",
  };
  async function sendNow(btn) {
    const run = (runs || []).find((x) => x.id === btn.dataset.sendnow);
    if (!(await confirmDialog({
      title: "Send it now?",
      message: `The next card for “${(run && run.title) || "this one"}” runs now, whatever the sending hours, and any wait it's in is skipped. Cards after it carry on as normal.`
        + (run && run.mode === "test" ? "\n\nIt started while testing, so the email comes to you, marked [Test]." : ""),
      confirmLabel: "Send now", tone: "info",
    }))) return;
    btn.disabled = true;
    try {
      const r = await callApi({ action: "systemEmail", op: "sendNow", runId: btn.dataset.sendnow });
      if (!r || r.ok === false) throw Object.assign(new Error("Not sent"), { code: r && r.error });
      if (r.problem) showToast(r.problem);
      else if (r.status === "failed") showToast(`It couldn't send: ${r.reason || "check Apps Script → Executions."}`);
      else if (r.sent) showToast(r.status === "done" ? "Sent. That was the last card." : "Sent.");
      else showToast(r.status === "done" ? "Finished: there was nothing more to send." : "Moved on to the next card.");
      runs = null;
      renderRuns();
    } catch (ex) {
      console.error("Send now failed:", ex);
      showToast(NOW_ERR[ex && ex.code] || "Couldn't send it. Try again.");
      if (btn.isConnected) btn.disabled = false;
    }
  }

  /* ---------- Send me a test ---------- */
  const TEST_ERR = {
    NO_EXAMPLE: "There's nothing to use as an example yet. Once one has been scanned or saved, try again.",
    NO_EMAIL: "Add your email address in Staff first, so the test can reach you.",
    FORBIDDEN: "Only Admins can send a test.",
    UNAUTHORIZED: "Your login has timed out. Log out and back in, then try again. Your changes are saved.",
    QUOTA: "The clinic's email limit for today is nearly used up. Try again tomorrow.",
    RATE_LIMITED: "You've sent a lot of tests in the last hour. Try again a little later.",
  };
  async function sendTest(btn) {
    const probs = flowProblems(flow);
    if (probs.length) { msgEl.textContent = probs[0]; return; }
    btn.disabled = true;
    showToast("Sending the test…");
    try {
      await settle();
      const r = await callApi({ action: "systemEmail", op: "test", sysId: id });
      if (!r || r.ok === false || !r.to) throw Object.assign(new Error("Not sent"), { code: r && r.error, detail: r && r.detail });
      const dlg = document.createElement("dialog");
      dlg.className = "lh-dialog";
      dlg.innerHTML = `<div class="lh-form">
        <div class="lh-dialog-head"><h3>Test sent</h3>
          <p>${Number(r.sent) || 0} email${Number(r.sent) === 1 ? "" : "s"} sent to ${esc(r.to)}, marked [Test], using ${esc(r.example || `the latest ${mo().record}`)}. Waits were skipped.</p></div>
        ${(r.steps || []).length ? `<ol class="ef-steps">${r.steps.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>` : ""}
        <div class="lh-actions"><button type="button" class="lh-btn is-primary" data-act="ok">Done</button></div></div>`;
      dlg.addEventListener("click", (ev) => { if (ev.target.closest('[data-act="ok"]')) dlg.close(); });
      dlg.addEventListener("close", () => dlg.remove());
      document.body.appendChild(dlg);
      dlg.showModal();
    } catch (ex) {
      console.error("System email test failed:", ex);
      showToast(TEST_ERR[ex && ex.code] || (ex && ex.detail) || "Couldn't send the test. Check Apps Script → Executions.");
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  }

  /* ---------- Top bar actions ---------- */
  root.querySelector(".ff-bar").addEventListener("click", async (e) => {
    const act = e.target.closest("[data-act]");
    if (!act) return;
    const a = act.dataset.act;
    if (a === "test") { sendTest(act); return; }

    if (a === "mode") {
      const toReal = mode !== "real";
      if (!(await confirmDialog(toReal ? {
        title: "Start sending to staff?",
        message: "From now on, the emails go to the people on each card.\n\nAnything that started while you were testing keeps sending to you.",
        confirmLabel: "Send to staff", cancelLabel: "Keep testing", tone: "warning",
      } : {
        title: "Go back to testing?", message: "From now on, the emails come to you instead, marked [Test].",
        confirmLabel: "Back to testing", tone: "info",
      }))) return;
      await settle();
      try {
        await saveSys(id, flow, staff, null, letterhead, toReal ? { sendMode: "real" }
          : { sendMode: "test", testUid: String((staff && staff.uid) || ""), testName: String((staff && staff.name) || "") });
        mode = toReal ? "real" : "test";
        renderBar();
        showToast(toReal ? "Now sending to staff." : "Back to testing. Emails come to you.");
      } catch (err) { console.error(err); showToast("Couldn't change it. Try again."); }
      return;
    }

    if (a === "live") {
      if (status === "live") {
        await settle();
        try {
          await saveSys(id, flow, staff, "draft", letterhead);
          status = "draft";
          renderBar();
          showToast(mo().builtin ? "Turned off. The built-in email takes over again." : "Turned off.");
        } catch (err) { console.error(err); showToast("Couldn't turn it off. Try again."); }
        return;
      }
      const probs = flowProblems(flow);
      if (probs.length) {
        msgEl.textContent = probs[0] + (probs.length > 1 ? ` (and ${probs.length - 1} more: look for the orange cards)` : "");
        return;
      }
      const m = mo();
      const who = m.event ? `Each new ${m.short} starts it as soon as it's saved`
        : `${flow.trigger.existing ? `${m.record.charAt(0).toUpperCase() + m.record.slice(1)}s already waiting start within 15 minutes, and new ones` : `New ${m.record}s`} start it as soon as they come in`;
        
     const builtinNote = m.builtin ? `\n\nThe built-in email stops for every ${m.record} this starts for. Anything it leaves out still gets the built-in one.` : "";
      if (!(await confirmDialog({
        title: `Turn on “${flow.name.trim()}”?`,
        message: mode === "real" ? `${who}.${builtinNote}`
          : `${who}, but every email comes to you, marked [Test], until you press Send to staff.${builtinNote}`,
        confirmLabel: "Turn on", tone: "info",
      }))) return;
      await settle();
      try {
        await saveSys(id, flow, staff, "live", letterhead, {
          liveAt: new Date().toISOString(), sendMode: mode,
          testUid: String((staff && staff.uid) || ""), testName: String((staff && staff.name) || ""),
        });
        status = "live";
        renderBar();
        if (!sel) renderSide();
        showToast(mode === "real" ? "Turned on." : "Turned on for testing. Emails come to you.");
      } catch (err) {
        console.error("Turn on failed:", err);
        showToast(err.code === "permission-denied" ? "Only Admins can turn it on." : "Couldn't turn it on. Try again.");
      }
      return;
    }

    if (a === "duplicate") {
      await settle();
      try {
        const copy = await createSys({ ...flow, name: `${flow.name} (copy)`.slice(0, 120) }, staff);
        showToast("Copy made as a draft. You're now editing the copy.");
        location.hash = `${BASE}/${encodeURIComponent(copy)}`;
      } catch (err) { console.error(err); showToast("Couldn't make a copy. Try again."); }
      return;
    }

    if (a === "delete") {
      if (!(await confirmDialog({
        title: `Delete “${flow.name.trim() || "Untitled system email"}”?`,
        message: `It's removed from System emails and nothing more is sent from it.${mo().builtin ? " The built-in email takes over again." : ""}`,
        confirmLabel: "Delete", tone: "danger",
      }))) return;
      await settle();
      try {
        await saveSys(id, flow, staff, "archived", letterhead);
        location.hash = BASE;
      } catch (err) { console.error(err); showToast("Couldn't delete. Try again."); }
    }
  });

  /* ---------- Start ---------- */
  renderBar();
  renderCanvas();
  renderSide();
  lhReady.finally(() => { if (root.isConnected) renderPreview(); });
}
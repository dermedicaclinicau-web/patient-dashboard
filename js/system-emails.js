// Settings → System emails: the emails the portal sends to staff by itself (delivery dockets, billing sheets…).
// Saved in system_emails/<key>. Apps Script reads them when it sends. Anything not changed uses the built-in email.
// The message is plain text: an empty line starts a new paragraph, and {Blanks} are filled in when it's sent.

import { db } from "./firebase-config.js";
import { doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import { fetchStaffList } from "./task-types.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";
import { settingsHeaderHtml } from "./settings.js";

const COL = "system_emails";
const BASE = "#/settings/system-emails";
const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const BLANK_RE = /\{\s*([^{}]{1,40}?)\s*\}/g;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  mail: ic('<rect x="3" y="5" width="18" height="14" rx="2"/><polyline points="3 7 12 13 21 7"/>'),
  chev: ic('<polyline points="9 18 15 12 9 6"/>'),
  back: ic('<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>'),
};

/* ===================== The emails ===================== */

// Example parts for the preview. The real ones are built by Apps Script from the scan.
const td = "padding:8px 10px;border-top:1px solid #e5e7eb";
const BTN = (t) => `<p style="margin:16px 0"><a href="#" style="display:inline-block;padding:11px 22px;background:#5fae96;color:#fff;border-radius:999px;font-weight:700;text-decoration:none">${t}</a></p>`;
const SAMPLE = {
  "Docket table": `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:14px;margin:0 0 14px">
    <tr style="background:#f1f5f9"><th align="left" style="padding:8px 10px">Item</th><th align="right" style="padding:8px 10px">Qty</th></tr>
    <tr><td style="${td}">Example Serum 30ml</td><td align="right" style="${td}">4</td></tr>
    <tr><td style="${td}">Example Cleanser 200ml</td><td align="right" style="${td}">2</td></tr></table>`,
  "Receive button": BTN("Receive this delivery"),
  "Steps": `<ol style="margin:0 0 14px 18px;padding:0;line-height:1.6"><li>Open the order with the button.</li>
    <li>Check each item against the box and fix the numbers with − and +.</li><li>Press Receive stock.</li></ol>`,
  "Flags": `<ul style="margin:0 0 14px 18px;padding:0;line-height:1.6"><li>Date not on the sheet: the scan date is used</li>
    <li>Written “Xmas”, but a fee of $45 was read</li></ul>`,
  "Open button": BTN("Check the billing sheet"),
};

const EMAILS = [
  {
    key: "docket",
    title: "Delivery docket scanned",
    about: "Sent when a delivery docket is scanned, so the Onsite Team receives the delivery. Internal transfers from JT storage have their own email and aren't changed here.",
    tick: "Delivery dockets",
    fallback: "info@dermedica.com.au",
    photo: true,
    blanks: [["Supplier", "Example Supplies"], ["PO number", "PO-EXS-12042026"], ["Docket number", "INV-88213"],
      ["Scanned by", "Reception"], ["Scanned at", "4 Dec, 10:42 am"], ["Item count", "6"], ["Days waiting", "2 days"]],
    blocks: ["Docket table", "Receive button", "Steps"],
    need: "Receive button", needWhat: "the order",
    email: {
      subject: "Attention Onsite Team - {Supplier} to be Received",
      body: "Hi team,\n\nA delivery from {Supplier} has arrived. {Scanned by} scanned the docket at {Scanned at}. Please receive it today, so the stock shows on the Shelf.\n\n{Docket table}\n\n{Receive button}\n\n{Steps}\n\nStuck? Ask Bethany.",
    },
    reminder: {
      label: "Remind them if it hasn't been received",
      stops: "Reminders stop as soon as the delivery is received, done as an internal transfer, or the docket is deleted.",
      subject: "Reminder: Attention Onsite Team - {Supplier} to be Received",
      body: "Hi team,\n\nThe delivery from {Supplier} was scanned {Days waiting} ago and still hasn't been received.\n\n{Receive button}\n\n{Docket table}\n\nStuck? Ask Bethany.",
    },
  },
  {
    key: "billing_check",
    title: "Billing sheet needs checking",
    about: "Sent when a scanned billing sheet is flagged Needs checking, so it's fixed before it's saved.",
    tick: "Billing sheets",
    fallback: "",
    photo: false,
    blanks: [["Patient name", "Jane Citizen"], ["Visit date", "3 Dec 2026"], ["Clinician", "Dr Teh"],
      ["Scanned by", "Reception"], ["Scanned at", "4 Dec, 10:42 am"], ["Flag count", "2"], ["Days waiting", "1 day"]],
    blocks: ["Flags", "Open button"],
    need: "Open button", needWhat: "the billing sheet",
    email: {
      subject: "Billing sheet to check: {Patient name}, {Visit date}",
      body: "Hi,\n\nThe billing sheet for {Patient name} ({Visit date}, with {Clinician}) was scanned by {Scanned by} and needs checking:\n\n{Flags}\n\n{Open button}\n\nFix anything that's wrong in Scanner → Today, then save it.",
    },
    reminder: {
      label: "Remind them if it hasn't been checked",
      stops: "Reminders stop as soon as the sheet is saved or deleted.",
      subject: "Reminder: billing sheet to check for {Patient name}",
      body: "Hi,\n\nThe billing sheet for {Patient name} ({Visit date}) was scanned {Days waiting} ago and still needs checking:\n\n{Flags}\n\n{Open button}",
    },
  },
];

const FIRST = [["hours:2", "2 hours after it's scanned"], ["hours:4", "4 hours after it's scanned"],
  ["nextday", "The next working day at 9 am"], ["hours:48", "2 days after it's scanned"]];
const REPEAT = [[0, "No more reminders"], [1, "Every working day"], [2, "Every 2 days"], [3, "Every 3 days"], [7, "Every week"]];
const MAXR = [[2, "2 reminders"], [3, "3 reminders"], [5, "5 reminders"]];

/* ===================== Settings ===================== */

const arr = (v, n) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, n) : []);
const pickNum = (pairs, v, d) => (pairs.some((p) => p[0] === Number(v)) ? Number(v) : d);
const cleanWording = (w) => (w && typeof w === "object"
  ? { subject: String(w.subject || "").slice(0, 200), body: String(w.body || "").slice(0, 5000) } : null);

function defaults(def) {
  return {
    on: true,
    to: { mode: "tick", roles: [], staffIds: [], fallback: def.fallback || "" },
    attachPhoto: true,
    wording: null,
    reminder: { on: true, first: "nextday", repeatDays: 0, max: 2, skipClosed: true, escalate: false, wording: null },
  };
}
function clean(d, def) {
  const b = defaults(def), t = d.to || {}, r = d.reminder || {};
  return {
    on: d.on !== false,
    to: {
      mode: ["tick", "roles", "staff"].includes(t.mode) ? t.mode : "tick",
      roles: arr(t.roles, 30), staffIds: arr(t.staffIds, 80),
      fallback: String(t.fallback ?? b.to.fallback).trim().slice(0, 254),
    },
    attachPhoto: d.attachPhoto !== false,
    wording: cleanWording(d.wording),
    reminder: {
      on: r.on !== false,
      first: FIRST.some((f) => f[0] === r.first) ? r.first : b.reminder.first,
      repeatDays: pickNum(REPEAT, r.repeatDays, 0),
      max: pickNum(MAXR, r.max, 2),
      skipClosed: r.skipClosed !== false,
      escalate: r.escalate === true,
      wording: cleanWording(r.wording),
    },
  };
}
const label = (pairs, v) => (pairs.find((p) => String(p[0]) === String(v)) || [])[1] || "";
function toText(to, def) {
  if (to.mode === "roles") return to.roles.length ? `To ${to.roles.join(", ")}` : "No role chosen";
  if (to.mode === "staff") return `To ${to.staffIds.length} chosen staff`;
  return `Everyone with the ${def.tick} tick`;
}
function remText(r) {
  if (!r.on) return "No reminders";
  const first = label(FIRST, r.first).replace(" it's scanned", "").toLowerCase();
  return `Reminder ${first}${r.repeatDays ? `, then ${label(REPEAT, r.repeatDays).toLowerCase()} (up to ${r.max})` : ""}`;
}

// Blanks that aren't in this email, or parts in the subject
function wordingProblems(w, def, who) {
  if (!w) return [];
  const out = [];
  if (!w.subject.trim()) out.push(`${who}: add a subject.`);
  if (!w.body.trim()) out.push(`${who}: write the message.`);
  const known = new Set([...def.blanks.map((b) => b[0].toLowerCase()), ...def.blocks.map((b) => b.toLowerCase())]);
  for (const m of `${w.subject}\n${w.body}`.matchAll(BLANK_RE)) {
    if (!known.has(m[1].trim().toLowerCase())) { out.push(`${who}: {${m[1].trim()}} isn't a blank this email has.`); break; }
  }
  const blockIn = def.blocks.find((b) => new RegExp(`\\{\\s*${b}\\s*\\}`, "i").test(w.subject));
  if (blockIn) out.push(`${who}: {${blockIn}} can only go in the message, not the subject.`);
  return out;
}

/* ===================== Preview ===================== */

function fillSubject(subject, def) {
  const vals = new Map(def.blanks.map(([k, v]) => [k.toLowerCase(), esc(v)]));
  return esc(subject).replace(BLANK_RE, (m, k) => vals.get(k.trim().toLowerCase()) ?? m);
}
function fillBody(body, def) {
  const vals = new Map(def.blanks.map(([k, v]) => [k.toLowerCase(), esc(v)]));
  const blocks = new Map(def.blocks.map((b) => [b.toLowerCase(), SAMPLE[b] || ""]));
  const fill = (s) => s.replace(BLANK_RE, (m, k) => {
    const key = k.trim().toLowerCase();
    return vals.get(key) ?? blocks.get(key) ?? m;
  });
  return String(body || "").trim().split(/\n\s*\n/).map((para) => {
    const t = para.trim();
    const only = /^\{\s*([^{}]+?)\s*\}$/.exec(t);
    if (only && blocks.has(only[1].toLowerCase())) return blocks.get(only[1].toLowerCase());
    return `<p style="margin:0 0 14px">${fill(esc(t)).replace(/\n/g, "<br>")}</p>`;
  }).join("");
}

/* ===================== Entry ===================== */

export async function mountSystemEmails(container, { param = "", staff } = {}) {
  const key = String(param).split("/")[1] || "";
  const admin = /^admin$/i.test(String((staff && staff.role) || ""));
  const root = document.createElement("section");
  root.className = "page wide se-page";
  container.replaceChildren(root);
  if (!admin) {
    root.innerHTML = '<div class="state"><strong>Admins only</strong>Only Admins can change system emails.</div>';
    return;
  }
  const def = EMAILS.find((e) => e.key === key);
  return def ? mountEditor(root, def, staff) : mountList(root);
}

/* ===================== The list ===================== */

async function mountList(root) {
  root.innerHTML = `
    ${settingsHeaderHtml("system-emails")}
    <div class="tb-head"><div>
      <h3 class="tm-h">System emails</h3>
      <p class="muted tm-sub">The emails the portal sends to staff by itself. Choose who gets each one, change the wording,
        and set the reminders. Anything you haven't changed uses the built-in email.</p>
    </div></div>
    <div class="tm-tasks" data-role="list">${EMAILS.map(() => '<div class="skeleton tm-skel"></div>').join("")}</div>
    <p class="muted se-note">Emails about stock, orders, counts and kits are in Inventory → Notifications.</p>`;
  const list = root.querySelector('[data-role="list"]');
  let snaps;
  try {
    snaps = await Promise.all(EMAILS.map((e) => getDoc(doc(db, COL, e.key))));
  } catch (err) {
    console.error("System emails load failed:", err);
    if (list.isConnected) list.innerHTML = `<div class="tm-empty is-error">${err && err.code === "permission-denied"
      ? "System emails are blocked. Publish the system_emails Firestore rule, then log out and in again."
      : "Couldn't load system emails. Check your connection and try again."}</div>`;
    return;
  }
  if (!list.isConnected) return;
  list.innerHTML = EMAILS.map((e, i) => {
    const saved = snaps[i].exists() ? clean(snaps[i].data(), e) : null;
    const c = saved || defaults(e);
    const bits = [c.wording ? "Your wording" : "Built-in wording", toText(c.to, e), e.reminder ? remText(c.reminder) : ""];
    return `<a class="tm-task" href="${BASE}/${e.key}">
      <span class="tm-task-icon">${I.mail}</span>
      <span class="tm-task-main"><strong>${esc(e.title)}</strong><small>${esc(bits.filter(Boolean).join(" · "))}</small></span>
      <span class="tb-pill ${c.on ? "is-live" : "is-draft"}">${c.on ? "On" : "Off"}</span>
      <span class="tm-task-go">${I.chev}</span>
    </a>`;
  }).join("");
}

/* ===================== One email ===================== */

async function mountEditor(root, def, staff) {
  const back = `<a class="back-link" href="${BASE}">← System emails</a>`;
  root.innerHTML = back + '<div class="skeleton" style="height:420px;border-radius:14px"></div>';
  let snap;
  try { snap = await getDoc(doc(db, COL, def.key)); }
  catch (err) {
    console.error("System email load failed:", err);
    if (root.isConnected) root.innerHTML = back + `<div class="state error"><strong>Couldn't open this email</strong>${err && err.code === "permission-denied"
      ? "Publish the system_emails Firestore rule, then log out and in again." : "Check your connection and try again."}</div>`;
    return;
  }
  if (!root.isConnected) return;

  const cfg = snap.exists() ? clean(snap.data(), def) : defaults(def);
  let everSaved = snap.exists();
  const kept = { main: cfg.wording, rem: cfg.reminder.wording };   // wording kept while "built-in" is chosen
  let dirty = false, busy = false, staffList = null, staffErr = false, lastText = null;

  root.innerHTML = `
    <div class="ff-bar" role="region" aria-label="Email actions">
      <div class="ff-bar-inner">
        <a class="ff-back" href="${BASE}" data-act="back" aria-label="Back to System emails" title="Back to System emails">${I.back}</a>
        <div class="ff-bar-title"><strong>${esc(def.title)}</strong><span data-role="state"></span></div>
        <div class="ff-bar-actions">
          <button type="button" class="ff-btn" data-act="test">${I.mail}<span>Send me a test</span></button>
          ${def.reminder ? '<button type="button" class="ff-btn" data-act="test-rem"><span>Test the reminder</span></button>' : ""}
          <button type="button" class="ff-btn is-primary" data-act="save"><span>Save</span></button>
        </div>
      </div>
      <p class="ff-msg" data-role="msg" aria-live="polite"></p>
    </div>
    <p class="muted tm-sub">${esc(def.about)}</p>
    <div class="se-grid">
      <div class="se-col" data-role="left"></div>
      <div class="se-col" data-role="right"></div>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const left = $('[data-role="left"]'), right = $('[data-role="right"]');
  const stateEl = $('[data-role="state"]'), msgEl = $('[data-role="msg"]');
  const opt = (pairs, cur) => pairs.map(([v, l]) => `<option value="${esc(v)}"${String(cur) === String(v) ? " selected" : ""}>${esc(l)}</option>`).join("");
  const getW = (which) => (which === "main" ? cfg.wording : cfg.reminder.wording);
  const setW = (which, w) => { if (which === "main") cfg.wording = w; else cfg.reminder.wording = w; };
  const tpl = (which) => { const t = which === "main" ? def.email : def.reminder; return { subject: t.subject, body: t.body }; };

  function setState() {
    stateEl.textContent = dirty ? "Unsaved changes" : everSaved ? "Saved" : "Built-in settings (nothing changed yet)";
  }
  function changed() { dirty = true; msgEl.textContent = ""; setState(); }

  /* ---------- Left: sending, who, reminders ---------- */
  function pickHtml() {
    const t = cfg.to;
    if (t.mode === "tick") {
      return `<small class="muted">Change who has the tick in Staff → Roles & access. Admins only get it if Always allow is ticked on their own record.</small>`;
    }
    if (staffList === null) return `<p class="tb-none">${staffErr ? "Couldn't load the staff list. Refresh to try again." : "Loading staff…"}</p>`;
    if (t.mode === "roles") {
      const roles = [...new Set(["Admin", ...staffList.map((x) => x.role).filter(Boolean)])];
      return `<div class="ef-checks">${roles.map((r) => `<label class="fe-check"><input type="checkbox" data-rolecheck="${esc(r)}"${
        t.roles.includes(r) ? " checked" : ""} /> ${esc(r)}</label>`).join("")}</div>`;
    }
    return `<div class="ef-checks">${staffList.map((x) => `<label class="fe-check"><input type="checkbox" data-staffcheck="${esc(x.id)}"${
      t.staffIds.includes(x.id) ? " checked" : ""}${x.hasEmail ? "" : " disabled"} />
      ${esc(x.name)} <small class="muted">${esc(x.role || "")}${x.hasEmail ? "" : " · no email on file"}</small></label>`).join("")}</div>`;
  }
  function reminderHtml() {
    const r = cfg.reminder;
    return `<section class="ef-sec"><h4>Reminders</h4>
      <label class="fe-check"><input type="checkbox" data-r="on"${r.on ? " checked" : ""} /> ${esc(def.reminder.label)}</label>
      ${r.on ? `
        <label class="tb-field"><span>First reminder</span><select class="fb-select" data-r="first">${opt(FIRST, r.first)}</select></label>
        <label class="tb-field"><span>After that</span><select class="fb-select" data-r="repeatDays">${opt(REPEAT, r.repeatDays)}</select></label>
        ${r.repeatDays ? `<label class="tb-field"><span>At most</span><select class="fb-select" data-r="max">${opt(MAXR, r.max)}</select></label>` : ""}
        <label class="fe-check"><input type="checkbox" data-r="skipClosed"${r.skipClosed ? " checked" : ""} /> Not on weekends or clinic closed days</label>
        <label class="fe-check"><input type="checkbox" data-r="escalate"${r.escalate ? " checked" : ""} /> The last reminder also goes to the Admins</label>
        <p class="tb-info">${esc(def.reminder.stops)} Reminders go out between 8 am and 6 pm Perth time.</p>` : ""}
    </section>`;
  }
  function renderLeft() {
    const t = cfg.to;
    const modes = [["tick", `Everyone with the “${def.tick}” tick in Staff → Roles & access`],
      ["roles", "Everyone in a role"], ["staff", "Chosen staff"]];
    left.innerHTML = `
      <section class="ef-sec"><h4>Sending</h4>
        <label class="fe-check"><input type="checkbox" data-on${cfg.on ? " checked" : ""} /> Send this email</label>
        ${cfg.on ? "" : '<div class="tb-problems">Off: nobody gets this email or its reminders.</div>'}
      </section>
      <section class="ef-sec"><h4>Who gets it</h4>
        <div class="ef-radios">${modes.map(([v, l]) => `<label class="fe-check"><input type="radio" name="se-to" data-to-mode value="${v}"${
          t.mode === v ? " checked" : ""} /> ${esc(l)}</label>`).join("")}</div>
        ${pickHtml()}
        <label class="tb-field"><span>If nobody gets it, send it to <small>(optional)</small></span>
          <input class="fe-input" type="email" data-fallback maxlength="254" value="${esc(t.fallback)}" placeholder="name@dermedica.com.au" /></label>
        ${def.photo ? `<label class="fe-check"><input type="checkbox" data-photo${cfg.attachPhoto ? " checked" : ""} /> Attach the photo of the docket</label>` : ""}
      </section>
      ${def.reminder ? reminderHtml() : ""}`;
  }

  /* ---------- Right: the wording ---------- */
  const chipsHtml = () => `<div class="tb-chips">
    <div class="tb-chipgroup"><span>Details</span><div class="fe-chiprow">${def.blanks.map(([k]) =>
      `<button type="button" class="fe-ins" data-token="${esc(k)}">{${esc(k)}}</button>`).join("")}</div></div>
    <div class="tb-chipgroup"><span>Parts the portal builds <small>(message only)</small></span><div class="fe-chiprow">${def.blocks.map((b) =>
      `<button type="button" class="fe-ins is-smart" data-token="${esc(b)}">{${esc(b)}}</button>`).join("")}</div></div>
  </div>`;
  function wordingHtml(which) {
    const w = getW(which);
    return `
      <div class="ef-radios">
        <label class="fe-check"><input type="radio" name="wm-${which}" data-wmode="${which}" value="built"${w ? "" : " checked"} /> Use the built-in email</label>
        <label class="fe-check"><input type="radio" name="wm-${which}" data-wmode="${which}" value="own"${w ? " checked" : ""} /> Write my own</label>
      </div>
      ${w ? `
        <label class="tb-field"><span>Subject</span>
          <input class="fe-input" data-w="${which}" data-wk="subject" data-tokens maxlength="200" value="${esc(w.subject)}" /></label>
        <label class="tb-field"><span>Message</span>
          <textarea class="fe-input" data-w="${which}" data-wk="body" data-tokens rows="12" maxlength="5000">${esc(w.body)}</textarea></label>
        ${chipsHtml()}
        <small class="muted">Tap a blank to add it where your cursor is. Leave an empty line between paragraphs,
          and put each part the portal builds on a line of its own.</small>
        <div data-role="prev-${which}"></div>`
      : '<p class="tb-info">Staff get the same email as today. Choose Write my own to change it.</p>'}`;
  }
  function drawPreview(which) {
    const box = right.querySelector(`[data-role="prev-${which}"]`);
    const w = getW(which);
    if (!box || !w) return;
    const missing = def.need && !new RegExp(`\\{\\s*${def.need}\\s*\\}`, "i").test(w.body);
    box.innerHTML = `
      ${missing ? `<p class="se-warn">Without {${esc(def.need)}}, staff get no link to ${esc(def.needWhat)}.</p>` : ""}
      <div class="tb-mail">
        <div class="tb-mail-row"><span>Subject</span><strong>${fillSubject(w.subject, def) || "<em>No subject yet</em>"}</strong></div>
        <div class="tb-mail-body">${fillBody(w.body, def) || '<p class="tb-none">No message yet.</p>'}</div>
      </div>
      <small class="muted">With example details. The real email has the clinic's logo and footer around it.</small>`;
  }
  function renderRight() {
    right.innerHTML = `
      <section class="ef-sec"><h4>The email</h4>${wordingHtml("main")}</section>
      ${def.reminder && cfg.reminder.on ? `<section class="ef-sec"><h4>The reminder email</h4>${wordingHtml("rem")}</section>` : ""}`;
    drawPreview("main");
    drawPreview("rem");
  }

  function loadStaff() {
    if (staffList !== null || staffErr) return;
    fetchStaffList()
      .then((l) => { staffList = l; })
      .catch((err) => { console.warn("Staff list failed:", err); staffErr = true; })
      .finally(() => { if (root.isConnected) renderLeft(); });
  }

  /* ---------- Changes ---------- */
  root.addEventListener("focusin", (e) => { if (e.target.matches("[data-tokens]")) lastText = e.target; });
  root.addEventListener("mousedown", (e) => { if (e.target.closest("[data-token]")) e.preventDefault(); });

  root.addEventListener("input", (e) => {
    const el = e.target, d = el.dataset;
    if (d.on !== undefined) { cfg.on = el.checked; renderLeft(); }
    else if (d.toMode !== undefined) { cfg.to.mode = el.value; if (el.value !== "tick") loadStaff(); renderLeft(); }
    else if (d.rolecheck !== undefined) {
      const s = new Set(cfg.to.roles);
      if (el.checked) s.add(d.rolecheck); else s.delete(d.rolecheck);
      cfg.to.roles = [...s];
    } else if (d.staffcheck !== undefined) {
      const s = new Set(cfg.to.staffIds);
      if (el.checked) s.add(d.staffcheck); else s.delete(d.staffcheck);
      cfg.to.staffIds = [...s];
    } else if (d.fallback !== undefined) cfg.to.fallback = el.value.trim();
    else if (d.photo !== undefined) cfg.attachPhoto = el.checked;
    else if (d.r !== undefined) {
      const k = d.r;
      cfg.reminder[k] = el.type === "checkbox" ? el.checked : ["repeatDays", "max"].includes(k) ? Number(el.value) : el.value;
      if (k === "on" || k === "repeatDays") renderLeft();
      if (k === "on") renderRight();
    } else if (d.wmode !== undefined) {
      const which = d.wmode;
      if (el.value === "own") setW(which, kept[which] || tpl(which));
      else { kept[which] = getW(which) || kept[which]; setW(which, null); }
      renderRight();
    } else if (d.w !== undefined) {
      const w = getW(d.w);
      if (!w) return;
      w[d.wk] = el.value;
      kept[d.w] = w;
      drawPreview(d.w);
    } else return;
    changed();
  });

  /* ---------- Save and test ---------- */
  function problems() {
    const out = [];
    const t = cfg.to;
    if (t.mode === "roles" && !t.roles.length) out.push("Choose at least one role.");
    if (t.mode === "staff" && !t.staffIds.length) out.push("Choose at least one staff member.");
    if (t.fallback && !EMAIL_RE.test(t.fallback)) out.push("The fallback email address doesn't look right.");
    out.push(...wordingProblems(cfg.wording, def, "The email"));
    if (def.reminder && cfg.reminder.on) out.push(...wordingProblems(cfg.reminder.wording, def, "The reminder"));
    return out;
  }
  async function save() {
    const p = problems();
    if (p.length) { msgEl.textContent = p[0]; return false; }
    if (busy) return false;
    busy = true;
    try {
      await setDoc(doc(db, COL, def.key), {
        ...JSON.parse(JSON.stringify(cfg)),
        updatedAt: serverTimestamp(),
        updatedBy: String((staff && staff.name) || ""),
        updatedByUid: String((staff && staff.uid) || ""),
      });
      dirty = false;
      everSaved = true;
      setState();
      showToast("Saved. The next email uses these settings.");
      return true;
    } catch (err) {
      console.error("System email save failed:", err);
      msgEl.textContent = err && err.code === "permission-denied"
        ? "Couldn't save: only Admins can, and the system_emails Firestore rule must be published."
        : "Couldn't save. Check your connection and try again.";
      return false;
    } finally {
      busy = false;
    }
  }
  const TEST_ERR = {
    NO_EXAMPLE: "There's nothing to use as an example yet. Scan one first, then try again.",
    NO_EMAIL: "Add your email address in Staff first, so the test can reach you.",
    FORBIDDEN: "Only Admins can send a test.",
    UNAUTHORIZED: "Your login has timed out. Log out and back in, then try again.",
    QUOTA: "The clinic's email limit for today is nearly used up. Try again tomorrow.",
  };
  async function test(rem, btn) {
    if (dirty && !(await save())) return;
    if (rem && !cfg.reminder.on) { showToast("Turn reminders on first."); return; }
    btn.disabled = true;
    try {
      const r = await callApi({ action: "systemEmail", op: "test", key: def.key, reminder: !!rem });
      if (!r || r.ok === false || !r.to) throw Object.assign(new Error("Not sent"), { code: r && r.error, detail: r && r.detail });
      showToast(`Test sent to ${r.to}, using the latest real ${def.key === "docket" ? "docket" : "billing sheet"}.`);
    } catch (ex) {
      console.error("System email test failed:", ex);
      showToast(TEST_ERR[ex && ex.code] || (ex && ex.detail) || "Couldn't send the test. Check Apps Script → Executions.");
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  }

  root.addEventListener("click", async (e) => {
    const tok = e.target.closest("[data-token]");
    if (tok) {
      const el = lastText;
      if (!el || !el.isConnected) { showToast("Click in the subject or message first."); return; }
      const ins = `{${tok.dataset.token}}`;
      const s = el.selectionStart ?? el.value.length, en = el.selectionEnd ?? s;
      el.value = el.value.slice(0, s) + ins + el.value.slice(en);
      el.focus();
      el.setSelectionRange(s + ins.length, s + ins.length);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    const a = act.dataset.act;
    if (a === "back") {
      if (!dirty) return;
      e.preventDefault();
      if (await confirmDialog({ title: "Leave without saving?", message: "Your changes to this email haven't been saved.",
        confirmLabel: "Leave", cancelLabel: "Stay", tone: "warning" })) { dirty = false; location.hash = BASE; }
      return;
    }
    if (a === "save") { save(); return; }
    if (a === "test" || a === "test-rem") test(a === "test-rem", act);
  });

  const onBeforeUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
  const onHashChange = () => {
    if (root.isConnected) return;
    window.removeEventListener("beforeunload", onBeforeUnload);
    window.removeEventListener("hashchange", onHashChange);
  };
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("hashchange", onHashChange);

  setState();
  renderLeft();
  renderRight();
  if (cfg.to.mode !== "tick") loadStaff();
}
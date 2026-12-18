// Recall (#/recall): patients due for their next treatment, worked by the recall team.
// The cards (recalls/{id}) are made, booked and closed by Apps Script (Code.gs → Recall) from the appointment book.
// Every change goes through Apps Script (action "recall"), so each card keeps a full history.
// Only the tab on screen is loaded, 50 at a time; the numbers come from Firestore count queries.
// With a Last visit filter on, each tab is one list sorted by last visit (Firestore can only sort by the date it filters on).
// Logging a call: tap what happened. It saves after 5 seconds (Undo until then). After No answer or Left voicemail
// a text is offered (Recall settings → Texts → After a missed call).
// Pressing Call turns the card into "On a call" (timer, outcomes first). Start calling works through My calls one at a time.
import { db, auth } from "./firebase-config.js";
import { collection, query, where, orderBy, limit, onSnapshot, getDocs, getDoc, doc, getCountFromServer }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";
import { normRecallSettings } from "./recall-settings.js";
import { installRecallEmail, openRecallEmail, valuesFor } from "./recall-email.js"; installRecallEmail();
import { loadRecallEmailTemplates } from "./recall-emails.js";
import { getLetterhead } from "./form-templates.js";
import { fillTemplate, fillTemplateHtml, emailShell, clinicDetails } from "./task-tokens.js";
import { hydrateRichImages } from "./rich-html.js";
import { fillDateTokens } from "./date-tokens.js";
import { loadTagLib, tagChipsHtml, openTagPicker } from "./patient-tags.js";
import { can as canPerm } from "./perms.js";
import "./sms-count.js";

const COL = "recalls";
const PAGE = 50;
const UNDO_MS = 5000;
const OUTCOMES = [["no_answer", "No answer"], ["voicemail", "Left voicemail"], ["spoke", "Spoke to them"],
  ["texted", "Sent a text"], ["booked", "Booked"]];
const LABEL = Object.fromEntries(OUTCOMES);
// The answers to "What happened?" [outcome, label, key]. A text sent with the Text button logs itself.
const TILES = [["no_answer", "No answer", "N"], ["voicemail", "Left voicemail", "V"], ["spoke", "Spoke to them", "S"], ["booked", "Booked", "B"]];
// Text, email or chat: the same keys (N = no response, S = got through, B = booked)
const TILES_MSG = [["no_answer", "No reply yet", "N"], ["spoke", "They replied", "S"], ["booked", "Booked", "B"]];
const tilesFor = (via) => (via && via !== "phone" ? TILES_MSG : TILES);
const VIA_WORD = { text: ["Texted", "by text"], email: ["Emailed", "by email"], chat: ["Messaged on chat", "on chat"] };
const outcomeLabel = (k, via) => {
  const w = VIA_WORD[via];
  if (!w) return LABEL[k] || "";
  return k === "booked" ? `Booked ${w[1]}` : k === "spoke" ? `Replied ${w[1]}` : `${w[0]} · no reply yet`;
};
const VIA_HINT = {
  text: "A text you sent yourself, e.g. from your mobile or the Textmagic website. The Text button above logs its own texts.",
  email: "An email you sent from your own inbox. The Email button above logs its own emails.",
  chat: "Facebook, Instagram, WhatsApp or the website chat.",
};
const MISSED = new Set(["no_answer", "voicemail"]);
const GROUPS = [["just", "Just due · last 30 days", (d) => d <= 30], ["over", "Overdue · 1 to 6 months", (d) => d > 30 && d <= 182],
  ["lapsed", "Lapsed · over 6 months", (d) => d > 182]];
const LV_OPTS = [["", "Any time"], ["3", "Past 3 months"], ["3-6", "3 to 6 months ago"],
  ["6-12", "6 to 12 months ago"], ["12+", "Over a year ago"], ["custom", "Choose dates…"]];
const APPT_OPTS = [["", "Any"], ["yes", "Has one booked"], ["no", "None booked"]];
// Spend tiers (Code.gs → recallSpend_): from the Day Sheet, the last 12 months
const TIERS = { platinum: "Platinum", gold: "Gold", silver: "Silver" };
const TIER_RANK = { platinum: 0, gold: 1, silver: 2 };
const SPEND_OPTS = [["", "Any"], ["platinum", "Platinum"], ["gold", "Gold"], ["silver", "Silver"],
  ["pg", "Platinum or Gold"], ["none", "No tier"]];
const money = (n) => `$${Math.round(Number(n) || 0).toLocaleString("en-AU")}`;
const PICKS = [["Tomorrow", (t) => addDays(t, 1)], ["Next week", (t) => addDays(t, 7)],
  ["2 weeks", (t) => addDays(t, 14)], ["1 month", (t) => addMonths(t, 1)]];
const SESSION_KEYS = [["1–4", "Phone · Text · Email · Chat"], ["N", "No answer / no reply"], ["V", "Voicemail"],
  ["S", "Spoke / replied"], ["B", "Booked"], ["C", "Call"],
  ["T", "Send the offered text"], ["U", "Undo"], ["↓", "Skip"], ["↑", "Previous"], ["Esc", "Pause"]];

const REPLY_TAG = { yes: "Wants to book", stop: "Opted out", other: "Replied" };
const STOP_LINE = "Reply STOP to opt out.";
const withStop = (t) => { const s = String(t || "").replace(/\s+/g, " ").trim(); return /reply\s+stop/i.test(s) ? s : `${s}${s ? " " : ""}${STOP_LINE}`; };
const smsCount = (t) => {
  const full = withStop(t);
  const r = typeof window.smsInfo === "function" ? window.smsInfo(full) : null;
  const n = r ? r.chars : full.length;
  const parts = r ? r.parts : (n <= 160 ? 1 : Math.ceil(n / 153));
  const odd = r && r.unicode
    ? ` · has ${Array.isArray(r.odd) && r.odd.length ? r.odd.join(" ") : "special characters"}, so it's split into 70-character parts` : "";
  return `${n} characters · ${parts} text${parts === 1 ? "" : "s"}${odd}`;
};
const smsInfo = (t) => `${smsCount(t)}${/reply\s+stop/i.test(String(t || "")) ? "" : ` · "${STOP_LINE}" is added at the end`}`;

/* ---------- Icons ---------- */
const svg = (p, w = 2) => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const PHONE = '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>';
const I = {
  phone: svg(PHONE),
  phoneOff: svg(`${PHONE}<line x1="2" y1="2" x2="22" y2="22"/>`),
  voicemail: svg('<circle cx="6" cy="12" r="4"/><circle cx="18" cy="12" r="4"/><line x1="6" y1="16" x2="18" y2="16"/>'),
  chat: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
  msg: svg('<path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.8-.9L3 21l1.9-5.2A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z"/>'),
  cal: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/><polyline points="9 16 11 18 15 14"/>'),
  mail: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><polyline points="3 7 12 13 21 7"/>'),
  user: svg('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
  x: svg('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
  check: svg('<polyline points="20 6 9 17 4 12"/>', 2.4),
  undo: svg('<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>'),
  send: svg('<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>'),
  edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  filter: svg('<polygon points="22 3 2 3 10 12.5 10 19 14 21 14 12.5 22 3"/>'),
  ban: svg('<circle cx="12" cy="12" r="9"/><line x1="5.7" y1="5.7" x2="18.3" y2="18.3"/>'),
  reply: svg('<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>'),
  clock: svg('<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>'),
  dot: svg('<circle cx="12" cy="12" r="3"/>'),
  chev: svg('<polyline points="6 9 12 15 18 9"/>'),
  headset: svg('<path d="M3 14v-2a9 9 0 0 1 18 0v2"/><path d="M21 19a2 2 0 0 1-2 2h-1v-7h3z"/><path d="M3 19a2 2 0 0 0 2 2h1v-7H3z"/>'),
  play: svg('<polygon points="6 4 20 12 6 20 6 4"/>'),
  pause: svg('<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'),
  next: svg('<polyline points="9 6 15 12 9 18"/>'),
  prev: svg('<polyline points="15 6 9 12 15 18"/>'),
  chats: svg('<path d="M14 9a2 2 0 0 1-2 2H6l-3 3V4a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-3-3h-6a2 2 0 0 1-2-2v-1"/>'),
};
const TILE_ICON = { no_answer: I.phoneOff, voicemail: I.voicemail, spoke: I.chat, booked: I.cal };
const TILE_ICON_MSG = { no_answer: I.clock, spoke: I.reply, booked: I.cal };
const tileIcon = (k, via) => (via && via !== "phone" ? TILE_ICON_MSG : TILE_ICON)[k] || "";
const VIAS = [["phone", "Phone", I.phone], ["text", "Text", I.msg], ["email", "Email", I.mail], ["chat", "Chat", I.chats]];
const REACH = [["phone", I.phone, "call"], ["text", I.msg, "text"], ["email", I.mail, "email"], ["chat", I.chats, "chat"]];
const PHONE_OUT = /^(No answer|Left voicemail|Spoke to them|Booked)$/;
// Which way a History line reached them ("" = not a contact from us)
function channelOf(l) {
  const w = String((l && l.what) || ""), k = l && l.kind;
  if (k === "contact") return /^They replied/.test(w) ? "" : String(l.via || "");
  if (k === "call") return w === "Sent a text" ? "text" : PHONE_OUT.test(w) ? "phone" : "";
  if (k === "text" || (k === "flow" && /^Text sent/.test(w))) return "text";
  if (k === "email" || (k === "flow" && /^Email sent/.test(w))) return "email";
  return "";
}
function contactCounts(c) {
  const n = { phone: 0, text: 0, email: 0, chat: 0 };
  c.log.forEach((l) => { const ch = channelOf(l); if (ch in n) n[ch]++; });
  return n;
}
function reachHtml(c) {
  const n = contactCounts(c);
  const bits = REACH.filter(([k]) => n[k]);
  if (!bits.length) return "";
  const title = bits.map(([k, , w]) => plural(n[k], w)).join(" · ");
  return `<span class="rc-reach" title="Contacted so far: ${esc(title)}">${bits.map(([k, ic]) =>
    `<span class="rc-reach-i is-${k}">${ic}<b>${n[k]}</b></span>`).join("")}</span>`;
}
function contactText(c) {
  const n = contactCounts(c);
  const bits = REACH.filter(([k]) => n[k]).map(([k, , w]) => plural(n[k], w));
  return bits.length ? bits.join(" · ") : "Not yet";
}
const CH_NAME = { phone: "Call", text: "Text", email: "Email", chat: "Chat" };
const PREF_WORD = { phone: "a call", text: "texts", email: "email", chat: "chat" };
// "today", "yesterday", "3 days ago"
function agoText(iso) {
  const d = new Date(iso || "");
  if (isNaN(d)) return "";
  const n = daysFrom(fmtKey(d), todayKey());
  return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
}
// Every contact, oldest first. Ours: ch, ok (got through). Theirs: in (they replied).
function trailOf(c) {
  const out = [];
  c.log.forEach((l) => {
    const w = String(l.what || ""), k = l.kind;
    if (k === "reply" && !/STOP/i.test(w)) { out.push({ ch: "text", in: true, at: l.at, what: w }); return; }
    if (k === "contact" && /^They replied/.test(w)) { out.push({ ch: l.via || "text", in: true, at: l.at, what: w }); return; }
    const ch = channelOf(l);
    if (ch) out.push({ ch, ok: /^(Spoke to them|Booked)/.test(w), at: l.at, what: w });
  });
  return out;
}
// The dots on each row: the last 5 contacts, oldest on the left
function trailHtml(c) {
  const tr = trailOf(c).slice(-5);
  if (!tr.length) return "";
  return `<span class="rc-trail">${tr.map((x) => `<i class="is-${x.ch}${x.in ? " is-in" : x.ok ? " is-ok" : ""}" title="${esc(
    `${x.in ? x.what : `${CH_NAME[x.ch]}: ${x.what.replace(/ · waiting to hear back$/, "")}`} · ${dayOf(x.at)}`)}"></i>`).join("")}</span>`;
}
// "Call after 3pm" → 15, "after 10:30am" → 10.5, "after 3" → 15
const toHour = (m) => {
  let h = Number(m[1]) + (Number(m[2]) || 0) / 60;
  if (m[3] === "pm" && h < 12) h += 12;
  else if (m[3] === "am" && h >= 12) h -= 12;
  else if (!m[3] && h < 8) h += 12;
  return h;
};
const hourText = (x) => {
  const d = new Date();
  d.setHours(Math.floor(x), Math.round((x % 1) * 60), 0, 0);
  return d.toLocaleTimeString("en-AU", d.getMinutes() ? { hour: "numeric", minute: "2-digit" } : { hour: "numeric" });
};
function lastContactText(c) {
  const l = c.log.slice().reverse().find((x) => channelOf(x));
  if (!l) return "Not yet";
  const what = String(l.what || "").replace(/ · waiting to hear back$/, ", no reply yet").slice(0, 60);
  return `${what} · ${dayOf(l.at)}${l.byUid ? (l.by ? ` · ${first(l.by)}` : "") : " · automatic"}`;
}
const histIcon = (w) => {
  const s = String(w || "").toLowerCase();
  return /repl/.test(s) ? I.reply : /voicemail/.test(s) ? I.voicemail : /no answer/.test(s) ? I.phoneOff
    : /spoke/.test(s) ? I.chat : /book/.test(s) ? I.cal : /chat/.test(s) ? I.chats : /email/.test(s) ? I.mail : /text|sms/.test(s) ? I.msg
    : /given|assign|shared/.test(s) ? I.user : /stop|close|pause/.test(s) ? I.ban : /call back/.test(s) ? I.clock : I.dot;
};

/* ---------- Helpers ---------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayKey = () => fmtKey(new Date());
const keyDate = (k) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(k || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const addDays = (k, n) => { const d = keyDate(k); d.setDate(d.getDate() + n); return fmtKey(d); };
const addMonths = (k, n) => {
  const d = keyDate(k);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return fmtKey(d);
};
const nice = (k) => { const d = keyDate(k); return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : ""; };
const short = (k) => { const d = keyDate(k); return d ? d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : ""; };
const dayOf = (iso) => { const d = new Date(iso || ""); return isNaN(d) ? "" : d.toLocaleDateString("en-AU", { day: "numeric", month: "short" }); };
const daysFrom = (a, b) => { const x = keyDate(a), y = keyDate(b); return x && y ? Math.round((y - x) / 86400000) : 0; };
const when = (iso) => { const d = new Date(iso || ""); return isNaN(d) ? "" : d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); };
const first = (n) => String(n || "").split(" ")[0];
const plural = (n, w) => `${Number(n).toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
// "Victoria Winters}}" → "Victoria Winters": stray brackets and marks from the appointment book are dropped
const cleanName = (s) => String(s || "").replace(/[{}[\]<>|\\~^*_=+#]+/g, " ").replace(/\s+/g, " ").trim()
  .replace(/^[^\p{L}(]+|[^\p{L})'.]+$/gu, "").trim();
// "Xuan (shwen) Ting" → "XT": nicknames in brackets or quotes and stray marks are ignored
const initials = (n) => {
  const w = String(n || "").replace(/\([^)]*\)|\[[^\]]*\]|"[^"]*"/g, " ").split(/\s+/)
    .map((x) => x.replace(/[^A-Za-z']/g, "")).filter((x) => /[A-Za-z]/.test(x));
  return w.length ? (w[0][0] + (w.length > 1 ? w[w.length - 1][0] : "")).toUpperCase() : "?";
};
// Same treatment = same avatar colour
const hue = (s) => { let h = 0; for (const ch of String(s || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h % 6; };
// "61414498026" → "0414 498 026"; anything else is shown as it is
const mobileText = (m) => {
  let d = String(m || "").replace(/\D/g, "");
  if (/^610?4\d{8}$/.test(d)) d = `0${d.slice(-9)}`;   // 61428…, 610428… and +61 428… all become 0428…
  if (/^4\d{8}$/.test(d)) d = `0${d}`;
  return /^04\d{8}$/.test(d) ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : String(m || "").trim();
};
const telOf = (m) => mobileText(m).replace(/[^\d+]/g, "");
const isMobile = (m) => /^04\d{8}$/.test(telOf(m));
const me = () => (auth.currentUser && auth.currentUser.uid) || "";
const can = (_staff, p) => canPerm(p);   // from the login token (perms.js), so role ticks count too
const nameKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9' -]/g, " ").replace(/\s+/g, " ").trim(); // same as recallKeys_
const blank = () => ({ note: "", remind: "", reason: "", until: "", sms: null, smsKey: "main", all: null, holdUntil: "", holdWhy: "", via: "phone" });
// "Stop all their recalls" starts ticked for reasons about the person, not one treatment
const allDefault = (r) => !!r && (r.dnc || /moved|pregnan|breastfeed|passed|deceased/i.test(r.label));
const errText = (err, fallback) => (err && err.code === "permission-denied"
  ? "You don't have access to Recall. Check Recall access in Staff, and that the Firestore rules are published."
  : err && err.code === "UNAUTHORIZED" ? "Your login has timed out. Log out and back in, then try again"
  : (err && err.message) || fallback);
const dncTitle = (c) => `On the do-not-contact list${c.dncWhy ? ` (${c.dncWhy})` : ""}. ` +
  "No recall texts or emails. Calls and messages about their care are fine.";
// "3 Nov 2026" from an ISO time
const dayYear = (iso) => { const d = new Date(iso || ""); return isNaN(d) ? "" : d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }); };
// Opted out of texts: Textmagic's list, or they replied STOP (Code.gs → tmUnsubSync_ / recallStop_)
const smsStopText = (c) => (!c.smsStop ? ""
  : `${c.smsStop.source === "Textmagic" ? "Opted out of texts in Textmagic" : "Replied STOP to a text"}${
    c.smsStop.at ? ` on ${dayYear(c.smsStop.at)}` : ""}. No texts to this mobile. Calls${c.dnc ? " about their care" : " and emails"} are still fine.`);
const getPref = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : v === "1"; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v ? "1" : "0"); } catch { /* not essential */ } };
// The note box grows with what's typed (up to 240px, then it scrolls)
const grow = (ta) => { ta.style.height = "auto"; ta.style.height = `${Math.min(ta.scrollHeight + 2, 240)}px`; };
const textedAt = (c) => { const d = new Date(c.lastTextAt || ""); return isNaN(d) ? 0 : d.getTime(); };
// Handled: someone called, texted, emailed or chatted with them, and they haven't booked yet
const HANDLED_WAIT = 2;       // days a handled card sits in "Handled · waiting to hear back" in My calls
const HANDLED_TAB_DAYS = 7;   // how far back the Handled tab looks
const isHandled = (c, t) => c.status === "open" && !c.replyOpen && !!c.lastContactDay && daysFrom(c.lastContactDay, t) < HANDLED_WAIT;
const recentDone = (c, t) => c.status === "open" && !!c.lastContactDay && daysFrom(c.lastContactDay, t) < HANDLED_TAB_DAYS;
// "No answer today", "Texted yesterday · Allie"
function handledLabel(c, t) {
  const l = c.log.slice().reverse().find((x) => x.byUid && channelOf(x));
  if (!l) {
    const n = daysFrom(c.lastContactDay, t);
    return `Contacted ${n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`}`;
  }
  const w = String(l.what || "");
  const what = l.kind === "contact" ? ({ text: "Texted", email: "Emailed", chat: "Chat sent" }[l.via] || "Contacted")
    : l.kind === "text" || w === "Sent a text" ? "Texted" : l.kind === "email" ? "Emailed" : w;
  return `${what} ${agoText(l.at)}${l.byUid !== me() && l.by ? ` · ${first(l.by)}` : ""}`;
}

// Redraws a box without losing the cursor: the focused field (by data-role) and its selection come back
function keepFocus(box, fn) {
  const ae = document.activeElement;
  const role = ae && box.contains(ae) && ae.dataset ? ae.dataset.role || "" : "";
  let a = null, b = null;
  try { if (role && typeof ae.selectionStart === "number") { a = ae.selectionStart; b = ae.selectionEnd; } } catch { /* not a text box */ }
  const top = box.scrollTop;
  fn();
  box.scrollTop = top;
  if (!role) return;
  const el = box.querySelector(`[data-role="${role}"]`);
  if (!el) return;
  el.focus({ preventScroll: true });
  if (a != null) { try { el.setSelectionRange(a, b); } catch { /* not a text box */ } }
}

function dueText(c, t) {
  if (c.status === "booked") return c.bookedFor ? `Booked for ${short(c.bookedFor)}` : "Booked by phone";
  if (c.stage === "later") {
    if (c.onHold) return c.holdUntil ? `On hold until ${short(c.holdUntil)}` : "On hold";
    return c.pauseReason ? `Paused until ${short(c.remindOn)}` : `Call back ${short(c.remindOn)}`;
  }
  const d = daysFrom(c.dueDate, t);
  if (d < 0) return `Due in ${plural(-d, "day")}`;
  if (d === 0) return "Due today";
  if (d < 60) return `Due ${plural(d, "day")} ago`;
  return `${plural(Math.round(d / 30.4), "month")} overdue`;
}
function lateness(c, t) {
  if (c.status !== "open" || c.stage === "later") return "";
  const d = daysFrom(c.dueDate, t);
  return d > 182 ? "is-old" : d > 30 ? "is-late" : "";
}
// The coloured edge on each row: teal just due, amber overdue, red lapsed
function rail(c, t) {
  if (c.status !== "open" || c.stage === "later") return "";
  const d = daysFrom(c.dueDate, t);
  return d > 182 ? "r-old" : d > 30 ? "r-late" : "r-due";
}

function norm(snap) {
  const x = snap.data() || {};
  const s = (k) => String(x[k] || "");
  return {
    id: snap.id, patientId: s("patientId"), patientName: cleanName(x.patientName), mobile: s("mobile"), email: s("email"),
    category: s("category"), lastVisit: s("lastVisit"), lastStaff: s("lastStaff"),
    lastServices: Array.isArray(x.lastServices) ? x.lastServices.map(String) : [],
    dueDate: s("dueDate"), status: s("status") || "open", stage: s("stage") || "due",
    assignedToId: s("assignedToId"), assignedToName: s("assignedToName"), remindOn: s("remindOn"), pauseReason: s("pauseReason"),
    attempts: Number(x.attempts) || 0, bookedFor: s("bookedFor"), bookedAt: s("bookedAt"),
    closeReason: s("closeReason"), closedAt: s("closedAt"), closedBy: s("closedBy"),
    reply: x.reply && typeof x.reply === "object"
      ? { at: String(x.reply.at || ""), text: String(x.reply.text || ""), kind: String(x.reply.kind || "other") } : null,
    replyOpen: x.replyOpen === true, months: Number(x.months) || 0,
    lastTextAt: s("lastTextAt"), textHoldUntil: s("textHoldUntil"), texts: Number(x.texts) || 0,
    lastContactDay: s("lastContactDay"), lastContactBy: s("lastContactBy"),
    flowState: s("flowState"), flowDueAt: Number(x.flowDueAt) || 0,
    joinedCat: s("joinedCat"), alsoDue: Array.isArray(x.alsoDue) ? x.alsoDue.map(String) : [],
    dnc: x.dnc === true, dncWhy: s("dncWhy"), nextAppt: s("nextAppt"), callBackDue: s("callBackDue"),
    spendTier: s("spendTier"), spend12: Number(x.spend12) || 0, spendAll: Number(x.spendAll) || 0,
    spendVisits12: Number(x.spendVisits12) || 0,
    tags: Array.isArray(x.tags) ? x.tags.map(String) : [], onHold: x.onHold === true, holdUntil: s("holdUntil"),
    smsStop: x.smsStop && typeof x.smsStop === "object"
      ? { at: String(x.smsStop.at || ""), source: String(x.smsStop.source || "") } : null,
    log: Array.isArray(x.log) ? x.log : [], updatedAt: s("updatedAt"),
  };
}

export function mountRecall(container, { staff = null } = {}) {
  const root = document.createElement("section");
  root.className = "page rc";
  root.innerHTML = `
    <div class="rc-top"><h2>Recall</h2><span class="inv-spacer"></span>
      <button type="button" class="rc-start" data-act="session-start" hidden title="Work through My calls one patient at a time">${I.headset}<span>Start calling</span></button>
      <a class="lh-btn is-quiet" href="#/recall/messages">Texts &amp; emails</a>
      <button type="button" class="lh-btn is-quiet" data-act="optouts" title="Mobiles that opted out of texts">Opted out</button>
      ${can(staff, "recall.manage") ? '<a class="lh-btn is-quiet" href="#/recall/results">Results</a>' : ""}
      ${can(staff, "recall.manage") ? '<a class="lh-btn is-quiet" href="#/settings/recall">Recall settings</a>' : ""}</div>
    <div class="rc-stats2" data-role="stats"></div>
    <div class="rc-bar">
      <div class="rc-tabs" data-role="tabs" role="tablist"></div>
      <details class="rc-filters" data-role="filters">
        <summary class="lh-btn is-quiet">${I.filter}<span>Filters</span><span data-role="fcount"></span></summary>
        <div class="rc-fpop">
          <label class="rc-f-row" data-role="whoRow"><span>Whose calls</span>
            <select class="fb-select" data-role="who" aria-label="Whose calls"></select></label>
          <div class="rc-f-row"><span>Last visit</span><span class="rc-lv" data-role="lvbox"></span></div>
          <label class="rc-f-row"><span>Upcoming visit</span>
            <select class="fb-select" data-role="appt" aria-label="Upcoming visit">${APPT_OPTS.map(([k, l]) =>
              `<option value="${k}">${esc(l)}</option>`).join("")}</select></label>
          <label class="rc-f-row"><span>Spend</span>
            <select class="fb-select" data-role="spend" aria-label="Spend">${SPEND_OPTS.map(([k, l]) =>
              `<option value="${k}">${esc(l)}</option>`).join("")}</select></label>
          <label class="rc-f-row"><span>Tag</span>
            <select class="fb-select" data-role="tagf" aria-label="Tag"><option value="">Any</option></select></label>
          <label class="fe-check rc-f-row rc-f-tick"><input type="checkbox" data-role="spendFirst" />
            <span>My calls: higher spend first</span></label>
        </div>
      </details>
      <button type="button" class="lh-btn is-quiet rc-selbtn" data-act="pick-mode" title="Tick several patients and text them together">${I.check}<span>Select</span></button>
      <span class="inv-spacer"></span>
      <input type="search" class="fe-input rc-q" data-role="q" placeholder="Find a patient by name, mobile or email" aria-label="Find a patient" />
    </div>
    <div class="rc-chips"><div class="rc-actives" data-role="active"></div><div class="rc-cats" data-role="chips"></div></div>
    <div class="rc-bulkbar" data-role="bulkbar" hidden></div>
    <div class="rc-layout">
      <div data-role="list"></div>
      <aside class="tb-card rc-panel" data-role="panel" aria-label="Recall card" hidden></aside>
    </div>
    <div class="rc-session" data-role="session" aria-label="Calling session" hidden></div>
    <div class="rc-ub" data-role="undo" role="status" aria-live="polite" hidden></div>`;
  container.replaceChildren(root);
  const $ = (r) => root.querySelector(`[data-role="${r}"]`);

  const ui = { tab: "mine", who: "mine", cat: "", q: "", lv: "", lvFrom: "", lvTo: "", appt: "", spend: "", tag: "" };
  // Upcoming visit and Spend: both added to every list and count
  const apptWhere = () => [
    ...(ui.appt ? [where("hasAppt", "==", ui.appt === "yes")] : []),
    ...(ui.tag ? [where("tags", "array-contains", ui.tag)] : []),
    ...(ui.spend === "pg" ? [where("spendTier", "in", ["platinum", "gold"])]
      : ui.spend ? [where("spendTier", "==", ui.spend === "none" ? "" : ui.spend)] : []),
  ];
  let settings = normRecallSettings({});
  let people = [];
  let sections = [];
  let found = null;          // search results (null when not searching)
  let searching = false;
  const extra = new Map();   // cards that have left the list, still open in the panel
  let counts = {};
  let chipCounts = {};
  let sel = "";
  let seenSel = false;
  let panelSig = "", panelId = "";
  let moreOpen = false;
  let doneOpen = false;      // My calls → "Handled · waiting to hear back" unfolded
  let dncOpen = false;       // "Do not contact · not called" unfolded
  let draft = blank();
  const saving = new Map();   // card id → what's being saved ("Saving: No answer")
  let autoNext = getPref("rc_autonext", true);
  let pickMode = false;       // Select: tapping a row ticks it instead of opening it
  const picked = new Set();   // card ids ticked for "Text them"
  let spendFirst = getPref("rc_spendfirst", false);
  let spendInfo = null;   // recall_settings/spend_status: where each tier starts
  let tagLib = [];        // the clinic's patient tags (patient-tags.js)
  const showMoney = can(staff, "recall.manage");
  const tierTitle = (c) => {
    const name = TIERS[c.spendTier] || "";
    if (showMoney) {
      return `${name}: ${money(c.spend12)} in the last 12 months · ${money(c.spendAll)} all time · ` +
        `${plural(c.spendVisits12, "visit")} in 12 months. ${spendInfo && spendInfo.source === "invoices"
          ? "From invoices (what they paid, inc GST)." : "From Day Sheet prices."}`;
    }
    const from = spendInfo && spendInfo.from && spendInfo.from[c.spendTier];
    return `${name}: one of the clinic's top patients by spend in the last 12 months${from ? ` (${money(from)} or more)` : ""}.`;
  };
  const tierPill = (c, cls = "") => (TIERS[c.spendTier]
    ? ` <span class="rc-tier is-${esc(c.spendTier)}${cls}" title="${esc(tierTitle(c))}">${esc(TIERS[c.spendTier])}</span>` : "");
  // My calls: higher spend first within each group (when ticked), otherwise as loaded (most recently due first)
  const bySpend = (list) => (!spendFirst ? list : list.slice().sort((a, b) =>
    (TIER_RANK[a.spendTier] ?? 9) - (TIER_RANK[b.spendTier] ?? 9) || b.spend12 - a.spend12));
  let countTimer = 0, countSeq = 0, searchTimer = 0, searchSeq = 0;
  let lastCounts = 0;   // when the numbers were last counted
  let jumpTo = "";            // a group to scroll to once My calls has loaded ("replies", "callbacks")

  // The call just logged: saved after UNDO_MS unless Undo is pressed. One at a time.
  let pend = null;            // { id, first, label, body, kept, deadline, timer, tick, auto, counted }
  let bar = null;             // the bar at the bottom: { id, first, text, state: wait | saving | saved | failed, sent }
  let offer = null;           // the text (or email) offered after a missed call
  let quietNote = "";
  let barHide = 0;
  let lastErr = "";   // why the last save didn't go through (shown on the bar)

  // On a call (after pressing Call): { id, start }. A calling session: { ids, calls, booked, paused, done, waitMore }.
  let call = null, callTick = 0;
  let session = null;
  let sessionSig = "", sessionId = "";

  // History: each card's texts and emails, from Apps Script (op "timeline")
  const tl = new Map();          // card id → { state: "loading" | "ok" | "error", data, for: the card's updatedAt }
  let tlFilter = "all";
  const openMail = new Set();    // emails opened in History (they stay open when the panel redraws)
  const tlSig = (id) => `${(tl.get(id) || {}).state || ""}|${tlFilter}`;
  function needTimeline(c) {
    const t = tl.get(c.id);
    if (t && (t.state === "loading" || t.for === c.updatedAt)) return;
    const fresh = !!t;   // the card has changed since: read it again
    tl.set(c.id, { state: "loading", data: t ? t.data : null, for: c.updatedAt });
    callApi({ action: "recall", op: "timeline", id: c.id, fresh })
      .then((r) => {
        if (!r || r.problem) throw new Error((r && r.problem) || "");
        tl.set(c.id, { state: "ok", data: r, for: c.updatedAt });
      })
      .catch((err) => {
        const old = tl.get(c.id);
        tl.set(c.id, { state: "error", data: old && old.data, for: c.updatedAt, error: errText(err, "") });
      })
      .finally(() => { if (root.isConnected && sel === c.id) drawPanel(true); });
  }

  /* ---------- Last visit filter ---------- */
  function lvRange() {
    const t = todayKey();
    switch (ui.lv) {
      case "3": return { from: addMonths(t, -3), to: t };
      case "3-6": return { from: addMonths(t, -6), to: addDays(addMonths(t, -3), -1) };
      case "6-12": return { from: addMonths(t, -12), to: addDays(addMonths(t, -6), -1) };
      case "12+": return { from: "", to: addDays(addMonths(t, -12), -1) };
      case "custom": {
        let a = ui.lvFrom, b = ui.lvTo;
        if (a && b && a > b) [a, b] = [b, a];
        return a || b ? { from: a, to: b } : null;
      }
      default: return null;
    }
  }
  const lvWhere = (r) => [...(r.from ? [where("lastVisit", ">=", r.from)] : []), ...(r.to ? [where("lastVisit", "<=", r.to)] : [])];

  /* ---------- What each tab loads ---------- */
  function tabBase(tab) {
    if (tab === "handled") {
      const w = [where("status", "==", "open"), where("lastContactDay", ">=", addDays(todayKey(), -(HANDLED_TAB_DAYS - 1)))];
      if (ui.who === "mine") w.push(where("lastContactBy", "==", me()));
      else if (ui.who !== "all") w.push(where("lastContactBy", "==", ui.who));
      return w;
    }
    if (tab === "mine") {
      const w = [where("status", "==", "open"), where("stage", "==", "call")];
      if (ui.who === "mine") w.push(where("assignedToId", "==", me()));
      else if (ui.who !== "all") w.push(where("assignedToId", "==", ui.who));
      return w;
    }
    if (tab === "waiting") return [where("status", "==", "open"), where("stage", "==", "due")];
    if (tab === "later") return [where("status", "==", "open"), where("stage", "==", "later")];
    return [where("status", "==", "booked")];
  }
  function tabSections() {
    const t = todayKey(), d30 = addDays(t, -30), d182 = addDays(t, -182);
    const base = [...tabBase(ui.tab), ...(ui.cat ? [where("category", "==", ui.cat)] : []), ...apptWhere()];
    if (ui.tab === "handled") return [{ key: "handled", title: "", where: base, order: ["lastContactDay", "desc"] }];
    const lv = lvRange();
    if (lv) return [{ key: ui.tab, title: "", where: [...base, ...lvWhere(lv)], order: ["lastVisit", "desc"] }];
    const due = ["dueDate", "desc"];
    if (ui.tab === "waiting") return [
      { key: "just", title: "Just due · last 30 days", where: [...base, where("dueDate", ">=", d30)], order: due },
      { key: "over", title: "Overdue · 1 to 6 months", where: [...base, where("dueDate", "<", d30), where("dueDate", ">=", d182)], order: due },
      { key: "lapsed", title: "Lapsed · over 6 months", where: [...base, where("dueDate", "<", d182)], order: due, lazy: true },
    ];
    if (ui.tab === "later") return [{ key: "later", title: "", where: base, order: ["remindOn", "asc"] }];
    if (ui.tab === "booked") return [{ key: "booked", title: "", where: base, order: ["bookedFor", "asc"] }];
    return [{ key: "mine", title: "", where: base, order: due }];
  }

  const inRows = (id) => sections.some((s) => s.rows.some((x) => x.id === id));
  function findCard(id) {
    for (const s of sections) { const c = s.rows.find((x) => x.id === id); if (c) return c; }
    return extra.get(id) || (found && found.find((x) => x.id === id)) || null;
  }
  const busyLabel = (id) => saving.get(id) || (pend && pend.id === id ? `Saving: ${pend.label}` : "");

  function stopAll() { sections.forEach((s) => { if (s.stop) s.stop(); s.stop = null; }); }

  function listen(sec) {
    if (sec.stop) sec.stop();
    const q = query(collection(db, COL), ...sec.where, orderBy(sec.order[0], sec.order[1]), limit(sec.n));
    sec.stop = onSnapshot(q, (snap) => {
      if (!root.isConnected) { stopAll(); return; }
      sec.rows = snap.docs.map(norm);
      sec.more = snap.size >= sec.n;
      sec.loaded = true;
      sec.error = "";
      const here = sel ? inRows(sel) : false;
      if (sel && seenSel && !here) keepOpen(sel);   // the open card has left this list
      seenSel = here;
      // The calling session asked for the next 50: they join the end of it
      if (session && session.waitMore && sec.key === "mine") {
        session.waitMore = false;
        const last = session.ids[session.ids.length - 1];
        const add = shownIds().filter((id) => !session.ids.includes(id) && (findCard(id) || {}).status === "open");
        session.ids.push(...add);
        if (add.length) sessionMove(1, last);
      }
      drawList();
      drawPanel(false);
      drawStats();
      drawStart();
      if (jumpTo && sec.key === "mine") { const g = jumpTo; jumpTo = ""; scrollGroup(g); }
      if (Date.now() - lastCounts > 45000) scheduleCounts();   // others' changes: at most every 45 seconds
    }, (err) => {
      if (!root.isConnected) return;
      console.error("Recall list failed. If this mentions an index, open the link to create it:", err);
      sec.loaded = true;
      sec.error = /index/i.test(String(err && err.message)) ? "This list needs a Firestore index. An Admin can create it from the link in the browser console."
        : errText(err, "Couldn't load this list.");
      drawList();
    });
  }

  function drawBar() { drawTabs(); drawWho(); drawLv(); drawFilters(); drawChips(); drawStart(); }
  function build() {
    stopAll();
    picked.clear();
    if (ui.tab === "booked") pickMode = false;
    sections = tabSections().map((s) => ({ ...s, n: PAGE, rows: [], loaded: false, more: false, error: "", open: !s.lazy, count: null, stop: null }));
    sections.filter((s) => s.open).forEach(listen);
    drawBar(); drawList(); drawPanel(true);
    scheduleCounts(0);
  }

  /* ---------- Numbers ---------- */
  const countOf = async (cons) => {
    try { return (await getCountFromServer(query(collection(db, COL), ...cons))).data().count; }
    catch (err) { console.warn("Recall count failed. If this mentions an index, open the link to create it:", err); return null; }
  };
  function scheduleCounts(delay = 1500) { clearTimeout(countTimer); countTimer = setTimeout(loadCounts, delay); }

  async function loadCounts() {
    if (!root.isConnected) return;
    const seq = ++countSeq;
    lastCounts = Date.now();
    const t = todayKey(), uid = me();
    const cat = [...(ui.cat ? [where("category", "==", ui.cat)] : []), ...apptWhere()];
    const lv = lvRange();
    const lvc = lv ? [...lvWhere(lv), orderBy("lastVisit", "desc")] : [];   // the same indexes as the lists
    const cats = settings.categories.filter((c) => c.on).map((c) => c.key);
    const mine = [where("status", "==", "open"), where("stage", "==", "call"), where("assignedToId", "==", uid)];
    const jobs = {
      mine: countOf([...tabBase("mine"), ...cat, ...lvc]),
      waiting: countOf([...tabBase("waiting"), ...cat, ...lvc]),
      later: countOf([...tabBase("later"), ...cat, ...lvc]),
      booked: countOf([...tabBase("booked"), ...cat, ...lvc]),
      handled: countOf([...tabBase("handled"), ...cat]),
      logged: countOf([where("lastContactBy", "==", uid), where("lastContactDay", "==", t)]),
      replies: countOf([...mine, where("replyOpen", "==", true)]),
      callBacks: countOf([...mine, where("callBackDue", ">", ""), where("callBackDue", "<=", t), orderBy("callBackDue")]),
      bookedMonth: countOf([where("bookedAt", ">=", keyDate(`${t.slice(0, 8)}01`).toISOString())]),
    };
    cats.forEach((k) => { jobs[`cat:${k}`] = countOf([...tabBase(ui.tab), where("category", "==", k), ...apptWhere(), ...(ui.tab === "handled" ? [] : lvc)]); });
    sections.forEach((s) => { if (s.title) jobs[`sec:${s.key}`] = countOf([...s.where, orderBy(s.order[0], s.order[1])]); });
    const keys = Object.keys(jobs);
    const vals = await Promise.all(keys.map((k) => jobs[k]));
    if (seq !== countSeq || !root.isConnected) return;
    counts = Object.fromEntries(keys.map((k, i) => [k, vals[i]]));
    chipCounts = Object.fromEntries(cats.map((k) => [k, counts[`cat:${k}`]]));
    sections.forEach((s) => { if (`sec:${s.key}` in counts) s.count = counts[`sec:${s.key}`]; });
    drawStats(); drawTabs(); drawChips(); drawList();
  }

  /* ---------- Search ---------- */
  async function runSearch() {
    const q = ui.q.trim();
    const seq = ++searchSeq;
    if (q.length < 2) { found = null; searching = false; drawBar(); drawList(); return; }
    const look = (field, p) => getDocs(query(collection(db, COL), where(field, ">=", p), where(field, "<=", `${p}\uf8ff`), orderBy(field), limit(25)));
    const jobs = [];
    if (q.includes("@")) jobs.push(look("emailKey", q.toLowerCase()));
    else {
      const digits = q.replace(/\D/g, "");
      if (digits.length >= 3 && digits.length >= q.replace(/[\s()+-]/g, "").length) {
        jobs.push(look("mobileKey", digits.replace(/^614/, "04").replace(/^4/, "04")));
      } else {
        const k = nameKey(q);
        if (k.length >= 2) jobs.push(look("nameKey", k), look("nameKeyR", k));
      }
    }
    if (!jobs.length) { found = []; searching = false; drawList(); return; }
    searching = true;
    drawBar(); drawList();
    try {
      const snaps = await Promise.all(jobs);
      if (seq !== searchSeq) return;
      const seen = new Set();
      const out = [];
      snaps.forEach((s) => s.docs.forEach((d) => {
        if (seen.has(d.id)) return;
        seen.add(d.id);
        const c = norm(d);
        if (c.status !== "closed") out.push(c);
      }));
      found = out.sort((a, b) => a.patientName.localeCompare(b.patientName)).slice(0, 30);
    } catch (err) {
      console.error("Recall search failed:", err);
      found = [];
      showToast(errText(err, "Couldn't search. Try again."));
    } finally {
      if (seq === searchSeq) { searching = false; drawList(); }
    }
  }

  /* ---------- Drawing ---------- */
  // My calls fully loaded with no filters: the numbers come straight from the list, so they're exact
  const exactMine = () => (ui.tab === "mine" && ui.who === "mine" && !ui.cat && !ui.appt && !ui.spend && !ui.tag && !lvRange()
    ? sections.find((s) => s.key === "mine" && s.loaded && !s.more && !s.error) : null);

  function drawStats() {
    const v = (x) => (x == null ? "–" : Number(x).toLocaleString());
    const target = settings.perDay || 15;
    const done = counts.logged;
    const pct = done == null ? 0 : Math.min(100, Math.round((done / target) * 100));
    const mine = exactMine();
    const replies = mine ? mine.rows.filter((c) => c.replyOpen).length : counts.replies;
    const cbs = mine ? callBacks(mine.rows).length : counts.callBacks;
    $("stats").innerHTML = `
      <button type="button" class="rc-stat2" data-go="mine" title="Patients you called, texted, emailed or chatted with today"><strong>${v(done)}<em>/${target}</em></strong>
        <span class="rc-stat2-txt"><small>Contacted today</small><span class="rc-prog"><i style="width:${pct}%"></i></span></span></button>
      <button type="button" class="rc-stat2${replies ? " is-accent" : ""}" data-go="replies"><strong>${v(replies)}</strong>
        <span class="rc-stat2-txt"><small>Replies waiting</small></span></button>
      <button type="button" class="rc-stat2${cbs ? " is-warn" : ""}" data-go="callbacks"><strong>${v(cbs)}</strong>
        <span class="rc-stat2-txt"><small>Call-backs due</small></span></button>
      <button type="button" class="rc-stat2 is-good" data-go="booked"
        title="Recall cards booked since the 1st of this month, including patients who have since come in. The Booked tab shows the ones still waiting for their appointment."><strong>${v(counts.bookedMonth)}</strong>
        <span class="rc-stat2-txt"><small>Booked this month</small></span></button>`;
  }

  // "Start calling" shows on My calls once there's someone to call
  function drawStart() {
    const b = root.querySelector('[data-act="session-start"]');
    const sec = sections.find((s) => s.key === "mine");
    b.hidden = !(ui.tab === "mine" && ui.q.trim().length < 2 && sec && sec.loaded && sec.rows.length);
  }

  function drawTabs() {
    const searchingNow = ui.q.trim().length >= 2;
    const tab = (k, label) => {
      const n = counts[k];
      const on = ui.tab === k && !searchingNow;
      return `<button type="button" class="rc-tab${on ? " is-on" : ""}" data-tab="${k}" role="tab" aria-selected="${on}">${esc(label)}${n != null ? ` <em>${n.toLocaleString()}</em>` : ""}</button>`;
    };
    $("tabs").innerHTML = tab("mine", ui.who === "mine" ? "My calls" : "Calls") + tab("waiting", "Waiting") +
      tab("later", "Call back") + tab("handled", "Handled") + tab("booked", "Booked");
  }

  function drawWho() {
    const s = $("who");
    $("whoRow").hidden = ui.tab !== "mine" && ui.tab !== "handled";
    const team = new Set(settings.team);
    const opts = [["mine", "Mine"], ["all", "Everyone's"],
      ...people.filter((p) => team.has(p.id) && p.id !== me()).map((p) => [p.id, p.name])];
    if (!opts.some(([k]) => k === ui.who)) opts.push([ui.who, "Someone else"]);
    s.innerHTML = opts.map(([k, l]) => `<option value="${esc(k)}"${k === ui.who ? " selected" : ""}>${esc(l)}</option>`).join("");
  }

  function drawLv() {
    $("appt").value = ui.appt;
    $("spend").value = ui.spend;
    $("spendFirst").checked = spendFirst;
    $("tagf").innerHTML = `<option value="">Any</option>${tagLib.map((x) =>
      `<option value="${esc(x.id)}"${x.id === ui.tag ? " selected" : ""}>${esc(x.label)}</option>`).join("")}`;
    const t = todayKey();
    $("lvbox").innerHTML = `<select class="fb-select" data-role="lv" aria-label="Last visit">${LV_OPTS.map(([k, l]) =>
      `<option value="${k}"${k === ui.lv ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>` +
      (ui.lv === "custom" ? `<span class="rc-lv-dates">
        <input type="date" class="fe-input" data-role="lvFrom" max="${t}" value="${esc(ui.lvFrom)}" aria-label="From" />
        <span>to</span>
        <input type="date" class="fe-input" data-role="lvTo" max="${t}" value="${esc(ui.lvTo)}" aria-label="To" /></span>` : "");
  }

  // The Filters button (with how many are on) and a chip for each one, to clear it
  function drawFilters() {
    const searchingNow = ui.q.trim().length >= 2;
    $("filters").hidden = searchingNow;
    const active = [];
    if ((ui.tab === "mine" || ui.tab === "handled") && ui.who !== "mine") {
      const p = people.find((x) => x.id === ui.who);
      active.push(["who", ui.who === "all" ? "Everyone's calls" : `${p ? p.name : "Someone else"}'s calls`]);
    }
    if (ui.lv) {
      const r = lvRange();
      active.push(["lv", ui.lv === "custom"
        ? (r ? `Last visit: ${[r.from && nice(r.from), r.to && nice(r.to)].filter(Boolean).join(" to ")}` : "Last visit: choose dates")
        : `Last visit: ${(LV_OPTS.find(([k]) => k === ui.lv) || ["", ""])[1].toLowerCase()}`]);
    }
    if (ui.appt) active.push(["appt", ui.appt === "yes" ? "Has an upcoming visit" : "No upcoming visit"]);
    if (ui.spend) active.push(["spend", `Spend: ${(SPEND_OPTS.find(([k]) => k === ui.spend) || ["", ""])[1]}`]);
    if (ui.tag) active.push(["tag", `Tag: ${(tagLib.find((x) => x.id === ui.tag) || { label: "…" }).label}`]);
    $("fcount").textContent = active.length ? ` · ${active.length}` : "";
    $("filters").classList.toggle("is-on", !!active.length);
    $("active").innerHTML = searchingNow ? "" : active.map(([k, l]) =>
      `<button type="button" class="rc-active" data-clear="${k}" aria-label="Clear ${esc(l)}">${esc(l)}${I.x}</button>`).join("");
  }

  function drawChips() {
    const box = $("chips");
    box.hidden = ui.q.trim().length >= 2;
    const cats = settings.categories.filter((c) => c.on).map((c) => c.key)
      .filter((k) => (chipCounts[k] || 0) > 0 || k === ui.cat);
    box.innerHTML = `<button type="button" class="rc-chip${!ui.cat ? " is-on" : ""}" data-cat="">All treatments</button>` +
      cats.map((k) => `<button type="button" class="rc-chip${ui.cat === k ? " is-on" : ""}" data-cat="${esc(k)}">${esc(k)}${
        chipCounts[k] != null ? ` <em>${chipCounts[k].toLocaleString()}</em>` : ""}</button>`).join("");
  }

  function rowHtml(c, t) {
    const on = c.id === sel;
    const meta = [esc([c.category, ...(c.sibs || []).map((x) => x.category)].join(" + ")), `<span class="${lateness(c, t)}">${esc(dueText(c, t))}</span>`,
      c.lastStaff ? esc(`last with ${c.lastStaff}`) : "",
      c.nextAppt && c.status === "open" && c.nextAppt >= t ? `<span class="rc-appt">Appt ${esc(short(c.nextAppt))}</span>` : ""]
      .filter(Boolean).join(" · ");
    const side = c.assignedToId && c.assignedToId !== me() ? first(c.assignedToName) : "";
    const sv = busyLabel(c.id);
    const onCall = call && call.id === c.id;
    const tag = sv ? `<span class="rc-tag is-saving">${esc(sv)}…</span>`
      : onCall ? '<span class="rc-tag is-call">On a call</span>'
      : c.replyOpen && c.reply
        ? `<span class="rc-tag is-${esc(c.reply.kind)}">${esc(REPLY_TAG[c.reply.kind] || "Replied")}</span>`
      : c.callBackDue && c.status === "open" && c.stage === "call"
        ? `<span class="rc-tag is-cb" title="Due ${esc(short(c.callBackDue))}">${c.callBackDue < t
          ? `Call back · ${esc(plural(daysFrom(c.callBackDue, t), "day"))} late` : "Call back today"}</span>`
      : recentDone(c, t) ? `<span class="rc-tag is-done">${I.check}<span>${esc(handledLabel(c, t))}</span></span>`
      : c.status === "open" && c.flowState === "wait" && c.flowDueAt
        ? `<span class="rc-tag is-flow">Flow: waiting until ${esc(short(fmtKey(new Date(c.flowDueAt))))}</span>`
      : c.status === "open" && c.flowState === "joined" ? `<span class="rc-tag is-flow">With their ${esc(c.joinedCat || "other")} recall</span>`
      : c.status === "open" && c.flowState === "released" ? '<span class="rc-tag is-flow">Flow: starts soon</span>'
      : c.status === "open" && c.flowState === "run" ? '<span class="rc-tag is-flow">Flow: sending soon</span>'
      : c.status === "open" && c.flowState === "queued" ? '<span class="rc-tag is-flow">Flow: starts soon</span>'
      : c.status === "open" && !c.assignedToId && c.textHoldUntil > t ? '<span class="rc-tag">Texted · waiting for a reply</span>'
      : c.status === "open" && c.alsoDue.length ? `<span class="rc-tag">Also due: ${esc(c.alsoDue.join(", "))}</span>` : "";
    const tel = telOf(c.mobile);
    const name = esc(c.patientName || "this patient");
    const contact = tel
      ? (on ? `<a class="rc-call is-main" href="tel:${esc(tel)}" data-call="${esc(c.id)}">${I.phone}<span>Call</span></a>`
        : `<a class="rc-call-ic" href="tel:${esc(tel)}" data-call="${esc(c.id)}" aria-label="Call ${name}" title="Call ${esc(mobileText(c.mobile))}">${I.phone}</a>`)
      : c.email && !c.dnc
        ? `<a class="rc-call-ic" href="mailto:${esc(c.email)}" data-card="${esc(c.id)}" aria-label="Email ${name}" title="No mobile · email them">${I.mail}</a>`
        : `<span class="rc-nomob">${c.email ? "No mobile" : "No mobile or email"}</span>`;
    const isPicked = picked.has(c.id);
    const avatar = pickMode && c.status === "open"
      ? `<span class="rc-av rc-av-pick"><input type="checkbox" class="rc-pick" data-pickc="${esc(c.id)}"${isPicked ? " checked" : ""} aria-label="Select ${name}" /></span>`
      : `<span class="rc-av h${hue(c.category)}" aria-hidden="true">${esc(initials(c.patientName))}</span>`;
    return `<div class="rc-item ${rail(c, t)}${on ? " is-on" : ""}${isPicked ? " is-picked" : ""}" data-card="${esc(c.id)}" role="button" tabindex="0" aria-expanded="${on}">
        ${avatar}
        <span class="rc-main"><strong>${esc(c.patientName || "Unknown patient")}${tierPill(c)}${c.dnc
          ? ` <span class="rc-dnc" title="${esc(dncTitle(c))}">Do not contact</span>`
          : c.smsStop ? ` <span class="rc-dnc is-sms" title="${esc(smsStopText(c))}">No texts</span>` : ""}</strong><small>${meta}</small>${
          tagChipsHtml(c.tags, tagLib, { max: 3, cls: "is-row" })}</span>
        ${tag}
        ${trailHtml(c)}${reachHtml(c)}
        ${side ? `<span class="rc-side">${esc(side)}</span>` : ""}
        ${contact}
      </div>`;
  }
  const isCallBack = (c) => !!c.callBackDue && !c.replyOpen && c.status === "open" && c.stage === "call";
  const callBacks = (rows) => rows.filter(isCallBack).sort((a, b) => a.callBackDue.localeCompare(b.callBackDue));
  // No phone number and no email: nothing anyone can do from this list
  const noWay = (c) => !telOf(c.mobile) && !c.email;
  // On the do-not-contact list: kept aside, unless they've replied (then they need an answer)
  const hush = (c) => c.dnc && c.status === "open" && !c.replyOpen;
  function dncBlock(list, t) {
    if (!list.length) return "";
    return `<details class="rc-done rc-dncgrp" data-role="dncGroup"${dncOpen ? " open" : ""}>
      <summary><span class="rc-done-ic">${I.ban}</span>
        <span class="rc-done-t"><strong>Do not contact · not called</strong>
          <small>On the do-not-contact list. Kept here so you can check them. Left out of Start calling and Select all.</small></span>
        <em>${list.length}</em><span class="rc-done-chev">${I.chev}</span></summary>
      <div class="rc-list">${list.map((c) => rowHtml(c, t)).join("")}</div></details>`;
  }
  // My calls: one row per patient. Their other cards ride along (sibs) on the most urgent one.
  const urgency = (c, t) => (c.replyOpen ? 0 : isCallBack(c) ? 1 : isHandled(c, t) ? 3 : 2);
  function onePerPatient(rows, t) {
    const out = new Map();
    rows.forEach((c) => {
      const k = c.patientId || c.id;
      const cur = out.get(k);
      if (!cur) { out.set(k, { ...c, sibs: [] }); return; }
      const a = urgency(c, t), b = urgency(cur, t);
      if (a < b || (a === b && c.dueDate < cur.dueDate)) {
        const { sibs, ...was } = cur;
        out.set(k, { ...c, sibs: [...sibs, was] });
      } else cur.sibs.push(c);
    });
    return [...out.values()];
  }
  function groupedRows(rows, t) {
    const block = (g, title, list) => (list.length
      ? `<div class="rc-sub-h" data-g="${g}">${esc(title)}</div><div class="rc-list">${list.map((c) => rowHtml(c, t)).join("")}</div>` : "");
    rows = onePerPatient(rows, t);
    const quiet = rows.filter(hush);
    rows = rows.filter((c) => !hush(c));
    const rest = rows.filter((c) => !c.replyOpen && !isCallBack(c) && !noWay(c));
    const stuck = rows.filter((c) => noWay(c) && !c.replyOpen && !isCallBack(c));
    const todo = rest.filter((c) => !isHandled(c, t));
    const done = rest.filter((c) => isHandled(c, t)).sort((a, b) => b.lastContactDay.localeCompare(a.lastContactDay));
    const top = block("replies", "Replied · follow up first", rows.filter((c) => c.replyOpen)) +
      block("callbacks", "Call-backs due · oldest first", callBacks(rows)) +
      GROUPS.map(([g, title, test]) => block(g, title, bySpend(todo.filter((c) => test(daysFrom(c.dueDate, t)))))).join("");
    const allDone = !top && done.length ? `<div class="rc-alldone">${I.check}<div><strong>All done for now</strong>
      <small>Everyone in these calls has been contacted. Anyone who doesn't reply moves back up here after ${HANDLED_WAIT} days.</small></div></div>` : "";
    const handled = done.length ? `<details class="rc-done" data-role="doneGroup"${doneOpen || !top ? " open" : ""}${!top && !doneOpen ? ' data-auto="1"' : ""}>
        <summary><span class="rc-done-ic">${I.check}</span>
          <span class="rc-done-t"><strong>Handled · waiting to hear back</strong>
            <small>Contacted in the last ${HANDLED_WAIT} days. They move back up if there's no reply.</small></span>
          <em>${done.length}</em><span class="rc-done-chev">${I.chev}</span></summary>
        <div class="rc-list">${done.map((c) => rowHtml(c, t)).join("")}</div></details>` : "";
    return top + allDone + handled +
      block("noway", "No mobile or email · update their details on the patient page, or stop recall", stuck) +
      dncBlock(quiet, t);
  }
  // Handled tab: grouped by the day they were contacted
  function handledRows(rows, t) {
    const groups = [];
    rows.forEach((c) => {
      let g = groups[groups.length - 1];
      if (!g || g.k !== c.lastContactDay) groups.push((g = { k: c.lastContactDay, list: [] }));
      g.list.push(c);
    });
    const label = (k) => (k === t ? "Today" : k === addDays(t, -1) ? "Yesterday" : short(k));
    return `<p class="rc-done-intro">${I.check}<span>Contacted in the last ${HANDLED_TAB_DAYS} days and not booked yet.
        Replies still show up in My calls.</span></p>` +
      groups.map((g) => `<div class="rc-sub-h">${esc(label(g.k))} · ${g.list.length}</div>
        <div class="rc-list">${g.list.map((c) => rowHtml(c, t)).join("")}</div>`).join("");
  }
  function scrollGroup(g) {
    if (!g) return;
    const h = root.querySelector(`.rc-sub-h[data-g="${g}"]`);
    if (h) h.scrollIntoView({ behavior: "smooth", block: "start" });
    else showToast(g === "replies" ? "No replies waiting right now." : "No call-backs due right now.");
  }

  function emptyText(sec) {
    if (sec.key === "handled" && !ui.tag && !ui.spend && !ui.appt && !ui.cat) {
      return ui.who === "mine" ? `You haven't contacted anyone in the last ${HANDLED_TAB_DAYS} days. Patients you call, text, email or chat with show up here.`
        : `Nobody has been contacted in the last ${HANDLED_TAB_DAYS} days.`;
    }
    if (ui.tag) return "Nobody here with that tag.";
    if (ui.spend) return "Nobody here in that spend tier.";
    if (ui.appt) return ui.appt === "yes" ? "Nobody here with an upcoming visit." : "Nobody here without an upcoming visit.";
    if (lvRange()) return ui.cat ? `Nobody here for ${ui.cat} with a last visit in those dates.` : "Nobody here with a last visit in those dates.";
    if (ui.cat) return `Nobody here for ${ui.cat}.`;
    if (sec.key === "mine") {
      if (ui.who !== "mine") return "No calls here right now.";
      return counts.waiting ? "No calls given to you right now. New ones are shared out from Waiting every hour." : "Nothing to call right now.";
    }
    return { just: "Nobody newly due.", over: "Nobody in this group.", lapsed: "Nobody in this group.",
      later: "No call-backs or pauses.", booked: "Nobody booked from Recall right now." }[sec.key] || "Nobody here.";
  }

  function sectionHtml(sec, t) {
    const head = sec.title ? `<div class="rc-sec-h"><span>${esc(sec.title)}</span>${sec.count != null ? `<em>${sec.count.toLocaleString()}</em>` : ""}</div>` : "";
    if (!sec.open) {
      return `<div class="rc-sec"><button type="button" class="rc-lapsed" data-open="${sec.key}"><span>${esc(sec.title)}${
        sec.count != null ? ` · ${plural(sec.count, "patient")}` : ""}</span><em>Show</em></button></div>`;
    }
    if (sec.error) return `<div class="rc-sec">${head}<p class="rc-empty">${esc(sec.error)}</p></div>`;
    if (!sec.loaded) return `<div class="rc-sec">${head}<div class="skeleton" style="height:140px;border-radius:12px"></div></div>`;
    const body = !sec.rows.length ? `<p class="rc-empty">${esc(emptyText(sec))}</p>`
      : sec.key === "mine" ? groupedRows(sec.rows, t) : sec.key === "handled" ? handledRows(sec.rows, t)
        : (() => {
          const keep = sec.rows.filter((c) => !hush(c));
          return (keep.length ? `<div class="rc-list">${keep.map((c) => rowHtml(c, t)).join("")}</div>` : "") +
            dncBlock(sec.rows.filter(hush), t);
        })();
    const more = sec.more ? `<button type="button" class="lh-btn is-quiet rc-more" data-more="${sec.key}">Load ${PAGE} more</button>` : "";
    return `<div class="rc-sec">${head}${body}${more}</div>`;
  }

  function drawList() {
    const t = todayKey();
    const box = $("list");
    drawBulk();
    if (ui.q.trim().length >= 2) {
      if (searching || !found) { box.innerHTML = '<div class="skeleton" style="height:140px;border-radius:12px"></div>'; return; }
      box.innerHTML = `<div class="rc-sec"><div class="rc-sec-h"><span>Matching patients</span><em>${found.length}</em></div>${
        found.length ? `<div class="rc-list">${found.map((c) => rowHtml(c, t)).join("")}</div>`
          : `<p class="rc-empty">No open recall for “${esc(ui.q.trim())}”.</p>`}</div>`;
      return;
    }
    box.innerHTML = sections.map((s) => sectionHtml(s, t)).join("");
  }

  // The rows in the order they're on screen (for "open the next patient")
  function shownIds() {
    if (ui.q.trim().length >= 2) return (found || []).map((c) => c.id);
    const t = todayKey();
    const out = [];
    sections.forEach((s) => {
      if (!s.open || !s.loaded) return;
      if (s.key === "mine") {
        const rows = onePerPatient(s.rows, t).filter((c) => !hush(c));
        rows.forEach((c) => { if (c.replyOpen) out.push(c.id); });
        callBacks(rows).forEach((c) => out.push(c.id));
        GROUPS.forEach(([, , test]) => bySpend(rows.filter((c) =>
          !c.replyOpen && !isCallBack(c) && !noWay(c) && !isHandled(c, t) && test(daysFrom(c.dueDate, t)))).forEach((c) => out.push(c.id)));
        if (doneOpen) rows.filter((c) => !c.replyOpen && !isCallBack(c) && !noWay(c) && isHandled(c, t)).forEach((c) => out.push(c.id));
      }
      else s.rows.forEach((c) => { if (!hush(c)) out.push(c.id); });
    });
    return out;
  }

  // A text for this card, from Recall settings → Texts (the usual one, the one after a missed call, or a saved one)
  function fillSms(c, template = settings.sms.template) {
    const s = settings.sms || {};
    const cat = settings.categories.find((x) => x.key === c.category);
    const months = c.lastVisit ? Math.max(1, Math.round(daysFrom(c.lastVisit, todayKey()) / 30.4)) : (cat ? cat.months : "");
    const firstName = String(c.patientName || "").replace(/\([^)]*\)/g, " ").trim().split(/\s+/)[0] || "there";
    return String(template || "")
      .replace(/\{\s*first name\s*\}/gi, firstName)
      .replace(/\{\s*treatment\s*\}/gi, () => {
        const names = [c.category, ...c.alsoDue].map((k) => (settings.categories.find((x) => x.key === k) || {}).smsName || "treatment")
          .filter((n, i, a) => a.indexOf(n) === i);
        return names.length <= 1 ? names[0] || "treatment" : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
      })
      .replace(/\{\s*months\s*\}/gi, String(months))
      .replace(/\{\s*clinic phone\s*\}/gi, s.phone || "")
      .replace(/\s+/g, " ").trim();
  }
  // The messages to choose from in the Text window [key, name, template]
  function smsChoices() {
    const s = settings.sms || {};
    return [["main", "Recall reminder", s.template], ["missed", "After a missed call", s.missedTemplate],
      ...(Array.isArray(s.saved) ? s.saved : []).map((m, i) => [`s${i}`, m.name, m.text])];
  }

  /* ---------- One card: the pieces (the panel and the calling session both use them) ---------- */
  function chipsHtml(c, t) {
    const dueCls = rail(c, t).replace("r-", "is-");
    return [
      TIERS[c.spendTier] ? `<span class="rc-pill rc-tier is-${esc(c.spendTier)}" title="${esc(tierTitle(c))}">${esc(TIERS[c.spendTier])}</span>` : "",
      c.category ? `<span class="rc-pill is-cat">${esc(c.category)}</span>` : "",
      `<span class="rc-pill ${dueCls}">${esc(dueText(c, t))}</span>`,
      c.alsoDue.length ? `<span class="rc-pill is-also">Also due: ${esc(c.alsoDue.join(", "))}</span>` : "",
    ].join("");
  }
  // On hold: why, until when, and Take off hold
  function holdNoteHtml(c) {
    if (!c.onHold || c.status !== "open") return "";
    const why = String(c.pauseReason || "").replace(/^On hold:?\s*/i, "");
    return `<div class="rc-hold-note"><div><strong>On hold</strong>${why ? ` · ${esc(why)}` : ""}<br>
      <small>${c.holdUntil ? `Back on the list ${esc(nice(c.holdUntil))}` : "Until someone takes it off"}. No calls, and no texts or emails from the flow.</small></div>
      <button type="button" class="lh-btn" data-act="hold-off">Take off hold</button></div>`;
  }
  function tagRowHtml(c) {
    if (!c.patientId) return "";
    return `<div class="rc-tagrow">${tagChipsHtml(c.tags, tagLib) || ""}
      <button type="button" class="rc-tag-edit" data-act="tags">${c.tags.length ? "Edit tags" : "+ Add a tag"}</button></div>`;
  }
  // Their other open cards on this list (shown as one row): tap one to open it
  function sibsHtml(c) {
    if (!c.patientId || c.status !== "open") return "";
    const others = [];
    sections.forEach((s) => s.rows.forEach((x) => {
      if (x.id !== c.id && x.patientId === c.patientId && x.status === "open" && !others.some((o) => o.id === x.id)) others.push(x);
    }));
    if (!others.length) return "";
    const t = todayKey();
    return `<div class="rc-sibs"><small>Also due</small>${others.map((x) =>
      `<button type="button" class="rc-chip" data-card="${esc(x.id)}">${esc(x.category)} · ${esc(dueText(x, t))}</button>`).join("")}
      <small class="muted">A call, text or email logged on this card counts for these too.</small></div>`;
  }
  function noticesHtml(c) {
    return holdNoteHtml(c) + tagRowHtml(c) + sibsHtml(c) + (c.reply ? `<div class="rc-reply${c.replyOpen ? " is-open" : ""}"><strong>${esc(REPLY_TAG[c.reply.kind] || "Replied")} · ${esc(when(c.reply.at))}</strong>
        <p>${esc(c.reply.text)}</p></div>` : "") +
      (c.dnc ? `<div class="rc-dnc-note"><strong>Do not contact</strong> · ${esc(dncTitle(c))}</div>`
        : c.smsStop ? `<div class="rc-dnc-note is-sms"><strong>No texts</strong> · ${esc(smsStopText(c))}</div>` : "");
  }
  function ctxHtml(c, t) {
    const items = [
      ["Last visit", c.lastVisit ? `${nice(c.lastVisit)}${c.lastStaff ? ` with ${c.lastStaff}` : ""}` : "Not known"],
      ["Had", c.lastServices.join(", ") || "–"],
      ["Contacted so far", contactText(c)],
      ["Last contact", lastContactText(c)],
      ["Upcoming", c.nextAppt && c.nextAppt >= t ? short(c.nextAppt) : "Nothing booked"],
      ["Due", nice(c.dueDate) || "–"],
      ...(c.spendAll || c.spendTier ? [["Spent", showMoney
        ? `${money(c.spend12)} in 12 months · ${money(c.spendAll)} all time`
        : TIERS[c.spendTier] ? `${TIERS[c.spendTier]} tier` : "–"]] : []),
    ];
    return `<div class="rc-ctx">${items.map(([a, b]) => `<div><small>${esc(a)}</small><span>${esc(b)}</span></div>`).join("")}</div>`;
  }
  // Call on top (unless it's drawn elsewhere), then Text · Email · Patient
  function contactHtml(c, withCall = true) {
    const tel = telOf(c.mobile);
    const tn = c.status === "open" ? callTimeNote(c) : null;
    return `${tn ? `<p class="rc-time${tn.bad ? " is-bad" : " is-ok"}">${I.clock}<span>${esc(tn.text)}</span></p>` : ""}<div class="rc-contact">
      ${withCall ? (tel ? `<a class="rc-call is-main${tn && tn.bad ? " is-offtime" : ""}" href="tel:${esc(tel)}" data-call="${esc(c.id)}">${I.phone}<span>Call ${esc(mobileText(c.mobile))}</span></a>`
        : '<span class="rc-nomob">No mobile on file</span>') : ""}
      ${tel && c.status !== "closed" ? (c.dnc || c.smsStop
        ? `<button type="button" class="lh-btn" disabled title="${esc(c.dnc ? dncTitle(c) : smsStopText(c))}">${I.msg}<span>Text</span></button>`
        : `<button type="button" class="lh-btn" data-act="sms">${I.msg}<span>Text</span></button>`) : ""}
      ${c.email ? (c.dnc
        ? `<button type="button" class="lh-btn" disabled title="${esc(dncTitle(c))}">${I.mail}<span>Email</span></button>`
        : `<a class="lh-btn" href="mailto:${esc(c.email)}" data-card="${esc(c.id)}">${I.mail}<span>Email</span></a>`) : ""}
      ${c.patientId ? `<a class="lh-btn" href="#/patient/${encodeURIComponent(c.patientId)}" title="Open their patient page">${I.user}<span>Patient</span></a>` : ""}
    </div>`;
  }
  function smsBoxHtml() {
    if (draft.sms == null) return "";
    return `<div class="rc-sms">
      <label class="rc-sms-pick"><span>Message</span>
        <select class="fb-select" data-role="smsPick" aria-label="Message">${smsChoices().map(([k, l]) =>
          `<option value="${esc(k)}"${draft.smsKey === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
      <textarea class="fe-input" data-role="sms" rows="4" maxlength="560" aria-label="Text message">${esc(draft.sms)}</textarea>
      <small class="fe-note" data-role="smsInfo">${esc(smsInfo(draft.sms))}</small>
      <div class="rc-row"><span class="inv-spacer"></span>
        <button type="button" class="lh-btn is-quiet" data-act="sms-cancel">Cancel</button>
        <button type="button" class="btn-primary" data-act="sms-send">${I.send}<span>Send text</span></button></div>
    </div>`;
  }
  function onCallHtml(c, t, withSub = true) {
    const sub = [c.category, dueText(c, t),
      c.lastServices.length ? `last had ${c.lastServices.join(", ")}${c.lastStaff ? ` with ${c.lastStaff}` : ""}` : c.lastStaff ? `last with ${c.lastStaff}` : "",
      c.alsoDue.length ? `also due: ${c.alsoDue.join(", ")}` : ""].filter(Boolean).join(" · ");
    return `<div class="rc-oncall"><span class="rc-oncall-dot" aria-hidden="true"></span>
        <strong>On a call with ${esc(first(c.patientName) || "them")}</strong>
        <span class="rc-oncall-t" data-role="callTime">${clock(Date.now() - call.start)}</span></div>
      ${withSub ? `<p class="rc-oncall-sub">${esc(sub)}</p>` : ""}`;
  }
  // What their tags say: preferred way, no calls, best time to call
  function prefsOf(c) {
    const out = { via: "", noCalls: false, after: null, before: null };
    (c.tags || []).forEach((id) => {
      const tg = tagLib.find((x) => x.id === id);
      const low = String((tg && tg.label) || "").toLowerCase();
      if (!low) return;
      if (/\b(no|don'?t|do not|never)\b[^,.]*\b(calls?|phone|ring)\b/.test(low)) out.noCalls = true;
      if (/prefer|only|best|likes?/.test(low)) {
        const v = /\b(text|texts|sms)\b/.test(low) ? "text" : /\be-?mails?\b/.test(low) ? "email"
          : /\b(chat|messenger|facebook|fb|instagram|insta|whatsapp|dm)\b/.test(low) ? "chat"
          : /\b(call|calls|phone|ring)\b/.test(low) ? "phone" : "";
        if (v && !out.via && !(v === "phone" && out.noCalls)) out.via = v;
      }
      const a = /\bafter\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/.exec(low);
      const b = /\bbefore\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/.exec(low);
      if (a) out.after = toHour(a);
      if (b) out.before = toHour(b);
      if (/\bmornings?\b/.test(low) && out.before == null) out.before = 12;
      if (/\bafternoons?\b/.test(low) && out.after == null) out.after = 12;
      if (/\bevenings?\b/.test(low) && out.after == null) out.after = 17;
    });
    if (out.noCalls && out.via === "phone") out.via = "";
    return out;
  }

  // Is now a good time to call them? null when their tags don't say
  function callTimeNote(c) {
    const p = prefsOf(c);
    if (p.noCalls) return { bad: true, when: "", text: "Their tag says not to call. Text or email them instead." };
    if (p.after == null && p.before == null) return null;
    const now = new Date();
    const h = now.getHours() + now.getMinutes() / 60;
    const win = p.after != null && p.before != null ? `between ${hourText(p.after)} and ${hourText(p.before)}`
      : p.after != null ? `after ${hourText(p.after)}` : `before ${hourText(p.before)}`;
    const bad = (p.after != null && h < p.after) || (p.before != null && h >= p.before);
    const nowT = now.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
    return { bad, when: `Best ${win}.`, text: bad ? `Prefers calls ${win}. It's ${nowT} now.` : `Prefers calls ${win}. Now's a good time.` };
  }

  // "Try next": one suggestion worked out from what's been tried. { via, text, tone } or null
  function nextStep(c) {
    if (c.status !== "open" || c.onHold) return null;
    const p = prefsOf(c);
    const f = first(c.patientName) || "They";
    const canCall = !!telOf(c.mobile) && !p.noCalls;
    const canText = isMobile(c.mobile) && !c.dnc && !c.smsStop;
    const canEmail = !!c.email && !c.dnc;
    const can = { phone: canCall, text: canText, email: canEmail, chat: !c.dnc };
    const tn = callTimeNote(c);
    const tip = tn && tn.bad && tn.when ? ` ${tn.when}` : "";
    const ring = (text, tone) => ({ via: "phone", text: text + tip, tone });
    const tr = trailOf(c);
    const last = tr[tr.length - 1];
    const age = (x) => (x ? daysFrom(fmtKey(new Date(x.at)), todayKey()) : 999);
    const ON = { text: "by text", email: "by email", chat: "on chat" };
    const DID = { text: "Texted", email: "Emailed", chat: "Messaged on chat" };

    // 1. A text reply is waiting
    if (c.replyOpen && c.reply) {
      const yes = c.reply.kind === "yes";
      const said = `${f} replied ${yes ? "YES" : "to a text"} ${agoText(c.reply.at)}${yes ? ": they want to book" : ""}.`;
      // Prefers messages (or can't be called): answer by text
      if (canText && (!canCall || p.via === "text" || p.via === "email")) {
        return { via: "text", text: `${said} ${canCall ? "Their tag says they prefer messages, so text them back." : "Text them back."}`, tone: "good" };
      }
      if (canCall) return ring(`${said} Give them a call.`, "good");
      return { via: null, text: `${said} Reply by email or chat.`, tone: "good" };
    }
        // 1b. A call-back was promised and it's due
    if (c.callBackDue && c.callBackDue <= todayKey()) {
      const late = daysFrom(c.callBackDue, todayKey());
      const due = late <= 0 ? "today" : `${plural(late, "day")} ago (${short(c.callBackDue)})`;
      if (canCall && p.via !== "text" && p.via !== "email") return ring(`Call-back due ${due}. Call them as promised.`);
      if (canText) return { via: "text", text: `Call-back due ${due}. ${canCall ? "Their tag says they prefer messages, so text them." : "Text them."}` };
    }
    // 2. They replied by email or chat lately
    if (last && last.in && last.ch !== "phone" && age(last) <= 14) {
      return { via: last.ch, text: `${f} replied ${ON[last.ch] || ""} ${agoText(last.at)}. Follow up there.`, tone: "good" };
    }
    // 3. Spoke to them lately
    if (last && last.ok && age(last) <= 14) return { via: null, text: `Spoke to them ${agoText(last.at)}. Follow up as agreed.`, tone: "wait" };
    // 4. Not contacted yet
    if (!tr.length) {
      if (p.via && can[p.via]) {
        return p.via === "phone" ? ring("Not contacted yet. Their tag says they prefer a call.")
          : { via: p.via, text: `Not contacted yet. Their tag says they prefer ${PREF_WORD[p.via]}.` };
      }
      if (canCall) return ring("Not contacted yet. Start with a call.");
      if (canText) return { via: "text", text: "Their tag says not to call. Start with a text." };
      if (canEmail) return { via: "email", text: `${p.noCalls ? "Their tag says not to call" : "No mobile on file"}. Start with an email.` };
      return null;
    }
    const outs = tr.filter((x) => !x.in);
    const heard = tr.some((x) => x.in || x.ok);
    // 5. Something went out in the last 2 days: give them time
    if (!last.in && last.ch !== "phone" && age(last) < 2) {
      return { via: null, text: `${DID[last.ch]} ${agoText(last.at)}. Give them a day or two to reply.`, tone: "wait" };
    }
    // 6. Lots of tries, never heard back
    if (!heard && outs.length >= 6) {
      return { via: null, text: `Tried ${outs.length} times without hearing back. If the next try doesn't work, use Stop recall below.`, tone: "stop" };
    }
    // 7. Their preferred way wasn't the last one tried
    if (p.via && can[p.via] && last.ch !== p.via) {
      return p.via === "phone" ? ring("Their tag says they prefer a call. Try that next.")
        : { via: p.via, text: `Their tag says they prefer ${PREF_WORD[p.via]}. Try that next.` };
    }
    // 8. Calls going unanswered
    let miss = 0;
    for (let i = tr.length - 1; i >= 0 && tr[i].ch === "phone" && !tr[i].ok && !tr[i].in; i--) miss++;
    if (miss >= 2) {
      const lastText = tr.slice().reverse().find((x) => x.ch === "text" && !x.in);
      if (canText && age(lastText) > 3) return { via: "text", text: `${miss} calls with no answer. Try a text next.` };
      if (canEmail) return { via: "email", text: `${miss} calls with no answer. Try an email next.` };
    }
    // 9. A text, email or chat with no reply
    if (!last.in && last.ch !== "phone" && canCall) return ring(`${DID[last.ch]} ${agoText(last.at)} with no reply. Give them a call.`);
    // 10. One missed call
    if (miss === 1 && canCall) return ring(`No answer ${agoText(last.at)}. Try again at a different time of day.`);
    return null;
  }

  // The button on "Try next" that does it
  function nextBtn(c, nx) {
    const tel = telOf(c.mobile);
    if (nx.via === "phone" && tel) return `<a class="rc-next-go" href="tel:${esc(tel)}" data-call="${esc(c.id)}">${I.phone}<span>Call now</span></a>`;
    if (nx.via === "text" && draft.sms == null) return `<button type="button" class="rc-next-go" data-act="sms">${I.msg}<span>Write a text</span></button>`;
    if (nx.via === "email" && c.email) return `<a class="rc-next-go" href="mailto:${esc(c.email)}" data-card="${esc(c.id)}">${I.mail}<span>Write an email</span></a>`;
    if (nx.via === "chat" && draft.via !== "chat") return `<button type="button" class="rc-next-go" data-via="chat">${I.chats}<span>Log a chat</span></button>`;
    return "";
  }

  function viaHtml(c) {
    const p = prefsOf(c);
    const nx = nextStep(c);
    const banner = nx ? `<div class="rc-next is-${nx.tone || "go"}">
        <span class="rc-next-ic">${nx.via ? (VIAS.find((v) => v[0] === nx.via) || [])[2] || I.dot : nx.tone === "stop" ? I.ban : I.clock}</span>
        <div class="rc-next-t"><small>Try next</small><strong>${esc(nx.text)}</strong></div>
        ${nextBtn(c, nx)}</div>` : "";
    return `${banner}<div class="rc-ask">How did you reach them?</div>
      <div class="rc-via" role="radiogroup" aria-label="How did you reach them?">${VIAS.map(([k, l, ic], i) => {
        const on = draft.via === k;
        const cls = `${on ? " is-on" : ""}${nx && nx.via === k && !on ? " is-next" : ""}`;
        return `<button type="button" class="rc-via-b${cls}" data-via="${k}" role="radio" aria-checked="${on}"${
          p.via === k ? ' title="Their preferred way, from their tags"' : ""}>
          ${p.via === k ? '<span class="rc-star" aria-label="Preferred">★</span>' : ""}${ic}<span>${esc(l)}</span><kbd>${i + 1}</kbd></button>`;
      }).join("")}</div>
      ${VIA_HINT[draft.via] ? `<p class="rc-via-hint">${esc(VIA_HINT[draft.via])}</p>` : ""}`;
  }
  function workHtml(c, t, inSession) {
    if (c.status === "closed") {
      return `<div class="rc-state">Closed: ${esc(c.closeReason)}${c.closedBy ? ` · ${esc(c.closedBy)}` : ""}${c.closedAt ? ` · ${esc(when(c.closedAt))}` : ""}</div>
        ${c.closeReason === "Came in" ? "" : '<button type="button" class="lh-btn" data-act="reopen">Reopen</button>'}`;
    }
    if (c.status === "booked") {
      return `<div class="rc-state is-ok">${c.bookedFor
        ? `Booked for ${esc(nice(c.bookedFor))}. The card closes by itself when they come in.`
        : "Marked as booked by phone. If it isn't in the appointment book within 3 days, the card goes back to My calls."}</div>
        <button type="button" class="lh-btn" data-act="reopen">Not booked after all</button>`;
    }
    const onCall = !!(call && call.id === c.id);
    const via = onCall ? "phone" : draft.via || "phone";
    const ownDate = !!draft.remind && !PICKS.some(([, fn]) => fn(t) === draft.remind);   // picked from the calendar
    return `
      ${onCall ? "" : viaHtml(c)}
      <div class="rc-ask">${onCall ? "How did it go?" : "What happened?"}</div>
      <div class="rc-tiles${via === "phone" ? "" : " is-3"}">${tilesFor(via).map(([k, l, key]) => `<button type="button" class="rc-tile${k === "booked" ? " is-good" : ""}" data-out="${k}">
        ${tileIcon(k, via)}<span>${esc(l)}</span><kbd>${key}</kbd></button>`).join("")}</div>
      <textarea class="fe-input rc-note" data-role="note" rows="2" maxlength="1000"
        placeholder="Add a note or call-back first if you like, then tap what happened">${esc(draft.note)}</textarea>
      <div class="rc-cb"><small class="rc-cb-lbl">Call back</small><div class="rc-cb-picks">${PICKS.map(([l, fn], i) =>
        `<button type="button" class="rc-chip${draft.remind === fn(t) ? " is-on" : ""}" data-pick="${i}">${esc(l)}</button>`).join("")}
        <span class="rc-cb-date">
          <button type="button" class="rc-chip rc-cb-pick${ownDate ? " is-on" : ""}" data-act="pick-date" title="Choose a date"
            aria-label="${ownDate ? `Call back ${esc(short(draft.remind))}. Change the date` : "Choose a date"}">${I.cal}${
            ownDate ? `<span>${esc(short(draft.remind))}</span>` : ""}</button>
          <input type="date" class="rc-cb-input" data-remind min="${addDays(t, 1)}" value="${esc(draft.remind)}" tabindex="-1" aria-hidden="true" />
        </span></div></div>
      <div class="rc-work-foot">
        ${inSession || onCall ? "" : `<label class="fe-check rc-auto"><input type="checkbox" data-role="auto"${autoNext ? " checked" : ""} /> Open the next patient after</label>`}
        <span class="inv-spacer"></span>
        ${onCall ? '<button type="button" class="lh-btn is-quiet" data-act="call-end" title="Close the call screen without logging">Log it later</button>' : ""}
        <button type="button" class="lh-btn is-quiet" data-act="save">${draft.remind ? "Save call-back" : "Save note"}</button>
      </div>`;
  }
  function moreHtml(c, t) {
    if (c.status === "closed") return "";
    const team = new Set(settings.team);
    const ppl = [...people].sort((a, b) => (team.has(b.id) - team.has(a.id)) || String(a.name).localeCompare(String(b.name)));
    if (c.assignedToId && !ppl.some((s) => s.id === c.assignedToId)) ppl.unshift({ id: c.assignedToId, name: c.assignedToName || "Someone" });
    const reason = settings.reasons.find((r) => r.label === draft.reason);
    const stop = c.status !== "open" ? "" : `
      <div class="rc-f-row"><span>Stop recall</span>
        <div class="rc-row">
          <select class="fb-select" data-role="reason" aria-label="Reason">
            <option value="">Choose a reason</option>${settings.reasons.map((r) =>
              `<option value="${esc(r.label)}"${r.label === draft.reason ? " selected" : ""}>${esc(r.label)}</option>`).join("")}</select>
          ${reason && reason.askDate ? `<label>until <input type="date" class="fe-input" data-role="until" min="${addDays(t, 1)}" value="${esc(draft.until)}" /></label>` : ""}
          <button type="button" class="lh-btn" data-act="close">${reason && reason.askDate ? "Pause" : "Stop"}</button>
        </div>
        ${reason ? `<label class="fe-check rc-all"><input type="checkbox" data-role="allCards"${
          reason.dnc ? " checked disabled" : (draft.all ?? allDefault(reason)) ? " checked" : ""} />
          ${reason.askDate ? "Pause" : "Stop"} all their recalls, not just ${esc(c.category || "this one")}</label>` : ""}
        ${reason && reason.dnc ? '<small class="fe-note">This also puts them on the do-not-contact list, and stops all their recalls.</small>' : ""}</div>`;
    return `<details class="rc-more" data-role="more"${moreOpen ? " open" : ""}>
      <summary><span>Given to ${esc(c.assignedToName || "nobody yet")}${c.status === "open" ? " · Hold or stop recall" : ""}</span>${I.chev}</summary>
      <div class="rc-more-body">
        <label class="rc-f-row"><span>Given to</span>
          <select class="fb-select" data-role="assign" aria-label="Given to">
            <option value="">Nobody yet (waiting)</option>${ppl.map((s) =>
              `<option value="${esc(s.id)}"${s.id === c.assignedToId ? " selected" : ""}>${esc(s.name)}${team.size && !team.has(s.id) ? " (not in the recall team)" : ""}</option>`).join("")}
          </select></label>
        ${c.status === "open" && !c.onHold && c.patientId ? `
        <div class="rc-f-row"><span>Put on hold</span>
          <div class="rc-row">
            <input type="date" class="fe-input" data-role="holdUntil" min="${addDays(t, 1)}" value="${esc(draft.holdUntil)}" aria-label="On hold until" />
            <input class="fe-input" data-role="holdWhy" maxlength="80" placeholder="Why, e.g. overseas until March" value="${esc(draft.holdWhy)}" aria-label="Why" />
            <button type="button" class="lh-btn" data-act="hold">Put on hold</button>
          </div>
          <small class="fe-note">Leave the date empty to keep it on hold until someone takes it off. All their recalls pause,
            including texts and emails from the flow.</small></div>` : ""}
        ${stop}
      </div></details>`;
  }
  /* ---------- History: texts, emails, calls and changes, by day ---------- */
  const tlDay = (iso) => {
    const d = new Date(iso || "");
    if (isNaN(d)) return "";
    const k = fmtKey(d), t = todayKey();
    if (k === t) return "Today";
    if (k === addDays(t, -1)) return "Yesterday";
    return d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short",
      ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
  };
  const tlTime = (iso) => { const d = new Date(iso || ""); return isNaN(d) ? "" : d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }); };
  const tlAuto = (by) => /^recall( flow)?$/i.test(String(by || ""));

  // The card's own History, with its texts and emails swapped for the full ones once they've loaded
  function tlItems(c) {
    const t = tl.get(c.id);
    const d = t && t.data;
    const haveTexts = !!(d && Array.isArray(d.texts));
    const haveMail = !!(d && Array.isArray(d.emails));
    const out = [];
    c.log.forEach((l) => {
      const w = String(l.what || "");
      const isText = l.kind === "text" || (l.kind === "flow" && /^Text sent/.test(w));
      const isMail = l.kind === "email" || (l.kind === "flow" && /^Email sent/.test(w));
      const isReply = l.kind === "reply" && /^Replied(: wants to book| STOP)?$/.test(w);
      if ((isText || isReply) && haveTexts) return;
      if (isMail && haveMail) return;
      if (isText && l.note) out.push({ type: "sms", dir: "out", at: l.at, text: l.note, by: l.by, auto: !l.byUid });
      else if (isReply && l.note) out.push({ type: "sms", dir: "in", at: l.at, text: l.note, kind: /STOP/.test(w) ? "stop" : /book/.test(w) ? "yes" : "other" });
      else if (isMail) out.push({ type: "mail", dir: "out", at: l.at, subject: w.replace(/^Email sent:\s*/, ""), text: "", by: l.by, auto: !l.byUid });
      else out.push({ type: "ev", at: l.at, what: w, note: l.note, by: l.by, kind: l.kind });
    });
    if (haveTexts) d.texts.forEach((m) => out.push({ type: "sms", dir: m.dir, at: m.at, text: m.text, by: m.by, src: m.src,
      kind: m.kind, status: m.status || "", auto: tlAuto(m.by) }));
    if (haveMail) d.emails.forEach((m) => out.push({ type: "mail", ...m }));
    return out.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
  }

  function tlItemHtml(x, c) {
    const meta = (bits) => `<small class="rc-tl-meta">${bits.filter(Boolean).map(esc).join(" · ")}</small>`;
    if (x.type === "sms") {
      const who = x.dir === "in" ? first(c.patientName) || "Patient" : x.auto ? "Automatic" : x.by || "Clinic";
      const tag = x.dir === "in" && x.kind && x.kind !== "other"
        ? `<span class="rc-tl-tag is-${esc(x.kind)}">${esc(REPLY_TAG[x.kind] || "")}</span>` : "";
      return `<div class="rc-tl-msg is-${x.dir}"><span class="rc-tl-ic">${I.msg}</span><div class="rc-tl-body">
        <div class="rc-tl-bubble">${esc(x.text)}</div>
        ${meta([x.dir === "in" ? "Text received" : "Text sent", who, x.src && x.src !== "Recall" ? x.src : "", tlTime(x.at)])}${
          x.dir === "out" && x.status ? `<span class="rc-tl-st is-${x.status === "Failed" ? "bad" : x.status === "Delivered" ? "ok" : "wait"}">${
            x.status === "Failed" ? I.x : x.status === "Delivered" ? I.check : I.clock}${esc(x.status)}</span>` : ""}${tag}</div></div>`;
    }
    if (x.type === "mail") {
      const key = x.id || `${x.at}|${x.subject}`;
      const who = x.dir === "in" ? x.from || first(c.patientName) : x.auto ? "Automatic" : x.by || x.from || "Clinic";
      const prev = String(x.text || "").replace(/\s+/g, " ").trim().slice(0, 140);
      return `<details class="rc-tl-mail is-${x.dir}${x.bulk ? " is-bulk" : ""}" data-mail="${esc(key)}"${openMail.has(key) ? " open" : ""}>
        <summary><span class="rc-tl-ic">${I.mail}</span><span class="rc-tl-mhead">
          <strong>${esc(x.subject || "(no subject)")}</strong>${prev ? `<span class="rc-tl-prev">${esc(prev)}</span>` : ""}
          ${meta([x.dir === "in" ? "Email received" : x.bulk ? "Marketing email" : "Email sent", who, tlTime(x.at)])}</span></summary>
        ${x.text ? `<div class="rc-tl-mbody">${esc(x.text)}</div>` : '<p class="rc-tl-mbody muted">Only the subject was saved for this one.</p>'}
        ${/^https:\/\/mail\.google\.com\//.test(String(x.link || "")) ? `<a class="rc-tl-open" href="${esc(x.link)}" target="_blank" rel="noopener">Open in Gmail</a>` : ""}
      </details>`;
    }
    return `<div class="rc-tl-ev${x.kind === "call" || x.kind === "contact" ? " is-call" : ""}"><span class="rc-tl-ic">${histIcon(x.what)}</span><div>
      <strong>${esc(x.what)}</strong>${x.note ? `<p>${esc(x.note)}</p>` : ""}${meta([x.by, tlTime(x.at)])}</div></div>`;
  }

  function histHtml(c, max = 0) {
    const t = tl.get(c.id);
    const all = tlItems(c);
    if (!all.length && !(t && t.state === "loading")) return "";
    // "If / else: No", "Waiting 7 days…": the flow's own workings, out of the way unless asked for
    const isStep = (x) => x.type === "ev" && /^(If \/ else|Wait)/i.test(String(x.what || ""));
    const groups = [["all", "All", (x) => !isStep(x)], ["sms", "Texts", (x) => x.type === "sms"],
      ["mail", "Emails", (x) => x.type === "mail"], ["calls", "Calls & chats", (x) => x.type === "ev" && (x.kind === "call" || x.kind === "contact")],
      ["steps", "Flow steps", isStep]];
    const items = all.filter((groups.find((g) => g[0] === tlFilter) || groups[0])[2]);
    const shown = max ? items.slice(0, max) : items;
    let day = "";
    const body = shown.map((x) => {
      const dl = tlDay(x.at);
      const head = dl !== day ? `<div class="rc-tl-day"><span>${esc(dl)}</span></div>` : "";
      day = dl;
      return head + tlItemHtml(x, c);
    }).join("");
    const d = t && t.data;
    const status = !t || t.state === "loading" ? '<small class="rc-tl-status">Loading texts and emails…</small>'
      : t.state === "error" ? `<small class="rc-tl-status is-err">Texts and emails couldn't be loaded.
          <button type="button" class="rc-tl-retry" data-act="tl-retry">Try again</button></small>`
      : d && (d.textError || d.emailError) ? `<small class="rc-tl-status">${esc([d.textError, d.emailError].filter(Boolean).join(" "))}</small>` : "";
    return `<div class="rc-tl-wrap">
      <div class="rc-tl-top"><h4 class="rc-h">History</h4><span class="inv-spacer"></span>
        <div class="rc-tl-filters">${groups.map(([k, l, fn]) => {
          const n = all.filter(fn).length;
          return k === "all" || n ? `<button type="button" class="rc-chip${tlFilter === k ? " is-on" : ""}" data-tlf="${k}">${esc(l)}${
            k === "all" ? "" : ` <em>${n}</em>`}</button>` : "";
        }).join("")}</div></div>
      ${status}
      ${items.length ? `<div class="rc-tl">${body}</div>` : '<p class="rc-empty">Nothing here yet.</p>'}
      ${max && items.length > max ? `<small class="muted">Latest ${max} of ${items.length}. Open the card for all of them.</small>` : ""}
    </div>`;
  }

  function panelHtml(c, sv) {
    const t = todayKey();
    const onCall = !!(call && call.id === c.id) && c.status === "open";
    return `
      <div class="rc-ph"><span class="rc-av rc-av-lg h${hue(c.category)}" aria-hidden="true">${esc(initials(c.patientName))}</span>
        <div class="rc-ph-main"><h3>${esc(c.patientName || "Unknown patient")}</h3><div class="rc-pchips">${chipsHtml(c, t)}</div></div>
        <button type="button" class="rc-x" data-act="deselect" aria-label="Close">${I.x}</button></div>
      ${noticesHtml(c)}
      ${onCall ? onCallHtml(c, t) : contactHtml(c) + smsBoxHtml() + ctxHtml(c, t)}
      ${sv ? `<p class="rc-saving-line" role="status">${esc(sv)}…</p>` : ""}
      <div class="rc-work">${workHtml(c, t, false)}</div>
      ${moreHtml(c, t)}${histHtml(c)}`;
  }

  function drawPanel(force) {
    if (session) { drawSession(force); return; }
    const p = $("panel");
    const c = sel ? findCard(sel) : null;
    if (!c) { p.hidden = true; p.innerHTML = ""; panelSig = ""; panelId = ""; return; }
    const sv = busyLabel(c.id);
    needTimeline(c);
    const sig = `${c.id}|${c.updatedAt}|${c.status}|${people.length}|${sv}|${call && call.id === c.id ? "call" : ""}|${tlSig(c.id)}`;
    if (!force && sig === panelSig) return;
    const same = panelId === c.id;
    panelSig = sig;
    panelId = c.id;
    p.hidden = false;
    p.classList.toggle("is-saving", !!sv);
    const render = () => {
      p.innerHTML = panelHtml(c, sv);
      const nb = p.querySelector('[data-role="note"]');
      if (nb) grow(nb);
    };
    if (same) keepFocus(p, render);   // a colleague or the flow saved: keep the cursor where it was
    else { render(); p.scrollTop = 0; }
  }

  /* ---------- Calling session: My calls, one patient at a time ---------- */
  function sessionHtml(c) {
    const s = session, t = todayKey(), n = s.ids.length;
    const pos = c ? Math.max(1, s.ids.indexOf(c.id) + 1) : n;
    const pct = s.done ? 100 : Math.round(((pos - 1) / n) * 100);
    const live = !s.done && !s.paused;
    const top = `<div class="rc-ss-top">
        <div class="rc-ss-title"><strong>${I.headset}<span>Calling session</span></strong>
          <small>${s.done ? "Finished" : `${pos} of ${n}`} · ${plural(s.calls, "contact")} logged · ${s.booked} booked</small></div>
        <span class="inv-spacer"></span>
        ${live ? `<button type="button" class="lh-btn is-quiet" data-act="session-prev" title="Previous patient (↑)">${I.prev}<span>Previous</span></button>
          <button type="button" class="lh-btn is-quiet" data-act="session-skip" title="Skip for now (↓)"><span>Skip</span>${I.next}</button>
          <button type="button" class="lh-btn" data-act="session-pause" title="Pause (Esc)">${I.pause}<span>Pause</span></button>` : ""}
        <button type="button" class="lh-btn" data-act="session-end">${I.x}<span>End</span></button>
      </div>
      <span class="rc-prog rc-ss-prog"><i style="width:${pct}%"></i></span>`;
    if (s.paused) {
      return `${top}<div class="tb-card rc-ss-msg"><strong>Paused</strong>
        <p>${pos} of ${n} · ${plural(s.calls, "contact")} logged so far.</p>
        <div class="rc-ss-msg-acts"><button type="button" class="btn-primary" data-act="session-resume">${I.play}<span>Resume</span></button>
          <button type="button" class="lh-btn" data-act="session-end">End session</button></div></div>`;
    }
    if (s.done) {
      const sec = sections.find((x) => x.key === "mine");
      return `${top}<div class="tb-card rc-ss-msg"><strong>${s.waitMore ? "Loading the next patients…" : "That's everyone in the list"}</strong>
        <p>${plural(s.calls, "contact")} logged · ${s.booked} booked this session.</p>
        <div class="rc-ss-msg-acts">${sec && sec.more && !s.waitMore
          ? `<button type="button" class="btn-primary" data-act="session-more">Keep going: load ${PAGE} more</button>` : ""}
          <button type="button" class="lh-btn" data-act="session-end">Back to Recall</button></div></div>`;
    }
    if (!c) return `${top}<div class="skeleton" style="height:360px;border-radius:14px"></div>`;
    const tel = telOf(c.mobile);
    const onCall = !!(call && call.id === c.id) && c.status === "open";
    const sv = busyLabel(c.id);
    return `${top}<div class="rc-ss-grid">
      <section class="tb-card rc-ss-who">
        <div class="rc-ss-head"><span class="rc-av rc-av-xl h${hue(c.category)}" aria-hidden="true">${esc(initials(c.patientName))}</span>
          <div><h3>${esc(c.patientName || "Unknown patient")}</h3><div class="rc-pchips">${chipsHtml(c, t)}</div></div></div>
        ${noticesHtml(c)}
        ${onCall ? onCallHtml(c, t, false) : `<div class="rc-ss-num">${tel ? esc(mobileText(c.mobile)) : "No mobile on file"}</div>
          ${tel ? `<a class="rc-call is-main is-big${c.status === "open" && (callTimeNote(c) || {}).bad ? " is-offtime" : ""}" href="tel:${esc(tel)}" data-call="${esc(c.id)}">${I.phone}<span>Call</span><kbd>C</kbd></a>` : ""}`}
        ${contactHtml(c, false)}${smsBoxHtml()}
        ${ctxHtml(c, t)}
      </section>
      <section class="tb-card rc-ss-work${sv ? " is-saving" : ""}">
        ${sv ? `<p class="rc-saving-line" role="status">${esc(sv)}…</p>` : ""}
        <div class="rc-work">${workHtml(c, t, true)}</div>
        ${moreHtml(c, t)}${histHtml(c, 5)}
      </section></div>
      <p class="rc-ss-keys">${SESSION_KEYS.map(([k, l]) => `<span><kbd>${k}</kbd> ${esc(l)}</span>`).join("")}</p>`;
  }

  function drawSession(force) {
    const box = $("session");
    const s = session;
    const c = !s.done && sel ? findCard(sel) : null;
    if (!s.done && !s.paused && sel && !c) {   // their card has gone (booked or moved by someone else): on to the next
      setTimeout(() => { if (session && !session.done && sel && !findCard(sel)) sessionMove(1, sel); }, 0);
    }
    const sv = c ? busyLabel(c.id) : "";
    if (c) needTimeline(c);
    const sig = [s.done, s.paused, s.waitMore, s.calls, s.booked, c ? `${c.id}|${c.updatedAt}|${c.status}|${tlSig(c.id)}` : "",
      sv, call ? call.id : "", people.length].join("|");
    if (!force && sig === sessionSig) return;
    const same = !!c && sessionId === c.id;
    sessionSig = sig;
    sessionId = c ? c.id : "";
    const render = () => {
      box.innerHTML = sessionHtml(c);
      const nb = box.querySelector('[data-role="note"]');
      if (nb) grow(nb);
    };
    if (same) keepFocus(box, render); else render();
  }

  // The next (dir 1) or previous (dir -1) open card in the session. Past the last one, the session is finished.
  function sessionMove(dir, fromId = sel) {
    const s = session;
    if (!s) return false;
    const i = s.ids.indexOf(fromId);
    for (let j = i + dir; j >= 0 && j < s.ids.length; j += dir) {
      const id = s.ids[j];
      const c = findCard(id);
      if (c && c.status === "open" && !busyLabel(id)) { s.done = false; openCard(id); return true; }
    }
    if (dir > 0) { endCall(); s.done = true; sel = ""; drawPanel(true); }
    else showToast("This is the first patient in the session.");
    return false;
  }

  function startSession() {
    if (ui.tab !== "mine" || ui.q.trim().length >= 2) return;
    const ids = shownIds().filter((id) => { const c = findCard(id); return c && c.status === "open" && !isHandled(c, todayKey()); });
    if (!ids.length) { showToast("Everyone here has been contacted. Nice work!"); return; }
    pickMode = false;
    picked.clear();
    session = { ids, calls: 0, booked: 0, paused: false, done: false, waitMore: false };
    sessionSig = ""; sessionId = "";
    root.classList.add("is-session");
    const p = $("panel");
    p.hidden = true; p.innerHTML = ""; panelSig = ""; panelId = "";
    $("session").hidden = false;
    const startId = sel && ids.includes(sel) && !busyLabel(sel) ? sel : ids.find((id) => !busyLabel(id));
    if (startId) openCard(startId); else { session.done = true; drawPanel(true); }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function endSession() {
    if (!session) return;
    const s = session;
    session = null;
    endCall();
    root.classList.remove("is-session");
    const box = $("session");
    box.hidden = true; box.innerHTML = ""; sessionSig = ""; sessionId = "";
    drawList();
    drawPanel(true);
    drawStart();
    if (s.calls) showToast(`Session ended: ${plural(s.calls, "contact")} logged, ${s.booked} booked.`);
  }

  /* ---------- On a call ---------- */
  function startCall(id) {
    endCall();
    call = { id, start: Date.now() };
    callTick = setInterval(() => {
      const el = root.querySelector('[data-role="callTime"]');
      if (el && call) el.textContent = clock(Date.now() - call.start);
    }, 1000);
    if (sel !== id) openCard(id);
    else { drawList(); drawPanel(true); }
    const first = root.querySelector('.rc-tile[data-out="no_answer"]');
    if (first) first.focus({ preventScroll: true });
  }
  function endCall() {
    if (callTick) clearInterval(callTick);
    callTick = 0;
    const had = !!call;
    call = null;
    return had;
  }

  function openCard(id) {
    if (call && call.id !== id) endCall();
    sel = id;
    seenSel = inRows(id);
    draft = blank();
    moreOpen = false;
    // Their preferred way (from their tags) is chosen for them, if it's possible for this patient
    const oc = findCard(id);
    const pv = oc && oc.status === "open" && !oc.dnc ? prefsOf(oc).via : "";
    if (pv && pv !== "phone" && (pv !== "text" || (isMobile(oc.mobile) && !oc.smsStop)) && (pv !== "email" || oc.email)) draft.via = pv;
    drawList();
    drawPanel(true);
    if (session) return;
    const row = root.querySelector(`[data-card="${CSS.escape(id)}"]`);
    if (row) row.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  function select(id) {
    if (pend && pend.id === id) commit();   // reopening it: save now
    if (sel === id) { endCall(); sel = ""; seenSel = false; draft = blank(); drawList(); drawPanel(true); return; }
    openCard(id);
  }
  // After logging a call: the next open card that was below this one (not one still saving)
  function goNext(fromId, ids) {
    const i = ids.indexOf(fromId);
    const next = ids.slice(i + 1).find((id) => { const c = findCard(id); return c && c.status === "open" && !busyLabel(id); });
    if (next) openCard(next);
    else { sel = ""; draft = blank(); drawList(); drawPanel(true); }
  }
  // ↓ / ↑ on the board: the next or previous patient in the list
  function moveSel(dir) {
    const ids = shownIds();
    if (!ids.length) return;
    const i = ids.indexOf(sel);
    const j = i === -1 ? (dir > 0 ? 0 : ids.length - 1) : i + dir;
    if (j >= 0 && j < ids.length) openCard(ids[j]);
  }

  // Saves through Apps Script (1 to 3 seconds). The card shows "Saving…" meanwhile; other cards can be worked.
  async function act(op, extraBody, { id = sel, label = "Saving", btn = null } = {}) {
    if (!id) return false;
    if (pend && pend.id === id && !(await commit())) return false;   // the call logged just before goes first
    if (saving.has(id)) { lastErr = "Still saving the last change"; showToast("Still saving the last change. One moment."); return false; }
    const c = findCard(id);
    saving.set(id, label);
    if (btn) btn.disabled = true;
    drawList();
    if (id === sel) drawPanel(true);
    try {
      lastErr = "";
      const res = await callApi({ action: "recall", op, id, ...extraBody });
      if (res && res.problem) {
        lastErr = String(res.problem);
        showToast(`${c && c.patientName ? `${c.patientName}: ` : ""}${res.problem}`);
        return false;
      }
      scheduleCounts(800);
      if (sel === id && !inRows(id)) keepOpen(id);
      return true;
    } catch (err) {
      console.error(`Recall ${op} failed:`, err);
      lastErr = errText(err, "No answer from the server");
      showToast(`${c && c.patientName ? `${c.patientName}: ` : ""}${errText(err, "Couldn't save. Try again.")}`);
      return false;
    } finally {
      saving.delete(id);
      if (btn && btn.isConnected) btn.disabled = false;
      if (root.isConnected) { drawList(); if (id === sel) drawPanel(true); }
    }
  }

  async function keepOpen(id) {
    try { const s = await getDoc(doc(db, COL, id)); if (s.exists()) extra.set(id, norm(s)); } catch { /* the panel just closes */ }
    if (sel === id) drawPanel(true);
  }

  /* ---------- Logging a call, Undo, and the text after a missed call ---------- */
  // What to offer after No answer / Left voicemail: a text, an email, nothing, or why not ({ skip })
  function missedOffer(c, k) {
    if (!MISSED.has(k)) return null;
    const mode = settings.sms.missedMode;
    if (mode === "off" || c.dnc || c.status !== "open") return null;
    const last = textedAt(c);
    if (last) {
      const days = Math.floor((Date.now() - last) / 864e5);
      if (days < settings.sms.missedQuiet) {
        return { skip: days < 1 ? "Texted today, so no text is offered." : `Texted ${plural(days, "day")} ago, so no text is offered.` };
      }
    }
    if (isMobile(c.mobile) && !c.smsStop) return { kind: "sms", text: fillSms(c, settings.sms.missedTemplate), auto: mode === "auto" };
    if (c.email) return { kind: "email", auto: false, why: c.smsStop ? "They've opted out of texts." : "No mobile on file." };
    if (c.smsStop) return { skip: "They've opted out of texts, so no text is offered." };
    return { skip: "No mobile or email on file, so there's nothing to send." };
  }

  function logOutcome(k) {
    const id = sel;
    const c = findCard(id);
    if (!c || c.status !== "open") return;
    if (busyLabel(id)) { showToast("Still saving the last change. One moment."); return; }
    const via = call && call.id === id ? "phone" : draft.via || "phone";
    if (!tilesFor(via).some(([x]) => x === k)) return;   // e.g. V (voicemail) while Chat is chosen
    // Do not contact / opted out of texts: sending a text, email or chat needs a note saying why
    if (via !== "phone" && k === "no_answer" && !draft.note.trim() && (c.dnc || (via === "text" && c.smsStop))) {
      showToast(`${c.dnc ? "They're on the do-not-contact list" : "This mobile opted out of texts"}. Add a note saying why you contacted them first.`);
      const nb = root.querySelector('[data-role="note"]');
      if (nb) nb.focus();
      return;
    }
    if (pend) commit();   // the call before this one saves now
    endCall();
    const f = first(c.patientName) || "Patient";
    const kept = { ...draft };
    const ids = shownIds();
    const label = outcomeLabel(k, via);
    const o = via === "phone" ? missedOffer(c, k) : null;   // the "text them?" offer is only after a missed call
    clearTimeout(barHide); barHide = 0;
    offer = o && o.kind ? { ...o, id, first: f, mobile: c.mobile, email: c.email, editing: false, busy: false } : null;
    quietNote = o && o.skip ? o.skip : "";
    pend = { id, first: f, label, body: { outcome: k, via, note: kept.note, remindOn: kept.remind }, kept,
      deadline: Date.now() + UNDO_MS, auto: offer && offer.auto ? offer : null, counted: session ? k : "" };
    pend.timer = setTimeout(commit, UNDO_MS);
    pend.tick = setInterval(tickUndo, 500);
    bar = { id, first: f, text: `${f}: ${label.toLowerCase()}`, state: "wait", sent: false };
    draft = blank();
    if (session) {
      session.calls += 1;
      if (k === "booked") session.booked += 1;
      sessionMove(1, id);
    } else if (autoNext) goNext(id, ids);
    else { drawList(); drawPanel(true); }
    drawUndo();
  }

  // Sends the call that's waiting. Returns false if it couldn't be saved (the card opens again, with what was typed).
  async function commit() {
    const p = pend;
    if (!p) return true;
    pend = null;
    clearTimeout(p.timer);
    clearInterval(p.tick);
    if (bar && bar.id === p.id) bar.state = "saving";
    drawUndo();
    const ok = await act("log", p.body, { id: p.id, label: `Saving: ${p.label}` });
    if (bar && bar.id === p.id) { bar.state = ok ? "saved" : "failed"; bar.why = ok ? "" : lastErr; }
    if (!ok) {
      if (offer && offer.id === p.id) offer = null;
      if (root.isConnected && sel !== p.id) {
        if (session) session.done = false;
        sel = p.id; seenSel = inRows(p.id); draft = p.kept; drawList(); drawPanel(true);
      }
    } else if (p.auto) {
      // "Send the text automatically" in Recall settings: it goes once the call is saved
      const sent = await act("text", { text: p.auto.text }, { id: p.id, label: "Sending the text" });
      if (sent) {
        if (bar && bar.id === p.id) bar.sent = true; else showToast(`${p.first}: text sent`);
        if (offer === p.auto) offer = null;
      } else if (offer === p.auto) offer.auto = false;   // it couldn't go: offer the button instead
    }
    drawUndo();
    return ok;
  }

  function undo() {
    const p = pend;
    if (!p) return;
    pend = null;
    clearTimeout(p.timer);
    clearInterval(p.tick);
    if (offer && offer.id === p.id) offer = null;
    bar = null;
    quietNote = "";
    if (session && p.counted) {
      session.calls = Math.max(0, session.calls - 1);
      if (p.counted === "booked") session.booked = Math.max(0, session.booked - 1);
      session.done = false;
      session.paused = false;
    }
    sel = p.id;
    seenSel = inRows(p.id);
    draft = p.kept;
    moreOpen = false;
    drawList();
    drawPanel(true);
    drawUndo();
    if (!session) {
      const row = root.querySelector(`[data-card="${CSS.escape(p.id)}"]`);
      if (row) row.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
    showToast("Undone. Nothing was saved.");
  }

  async function sendOffer() {
    const o = offer;
    if (!o || o.kind !== "sms" || o.busy) return;
    if (String(o.text || "").trim().length < 10) { showToast("Write the message first."); return; }
    if (pend && pend.id === o.id && !(await commit())) return;   // the call goes into History first
    if (offer !== o) return;
    o.busy = true;
    drawUndo();
    const ok = await act("text", { text: o.text }, { id: o.id, label: "Sending the text" });
    o.busy = false;
    if (offer === o && ok) {
      offer = null;
      if (bar && bar.id === o.id) bar.sent = true;
      else showToast(`${o.first}: text sent`);
    }
    drawUndo();
  }

  function dismissBar() {
    if (pend) commit();
    clearTimeout(barHide); barHide = 0;
    bar = null; offer = null; quietNote = "";
    drawUndo();
  }

  const secsLeft = () => (pend ? Math.max(0, Math.ceil((pend.deadline - Date.now()) / 1000)) : 0);
  function tickUndo() { const el = $("undoLeft"); if (el) el.textContent = `${secsLeft()}s`; }

  function drawUndo() {
    const el = $("undo");
    if (!el) return;
    if (!bar && !offer) { el.hidden = true; el.innerHTML = ""; return; }
    const o = offer;
    let line = "";
    if (bar) {
      const ic = bar.state === "failed" ? I.x : bar.state === "wait" ? I.clock : I.check;
      const st = bar.state === "wait" ? `<small>Saving in <b data-role="undoLeft">${secsLeft()}s</b></small>`
        : bar.state === "saving" ? "<small>Saving…</small>"
        : bar.state === "failed" ? `<small>Couldn't save${bar.why ? `: ${esc(bar.why.replace(/[.\s]+$/, ""))}` : ""}. It's open again so you can try again.</small>`
        : "<small>Saved</small>";
      line = `<div class="rc-ub-line is-${bar.state}"><span class="rc-ub-ic">${ic}</span>
        <span class="rc-ub-t"><strong>${esc(bar.text)}</strong> ${st}</span>
        ${pend && pend.id === bar.id ? `<button type="button" class="rc-ub-undo" data-act="undo">${I.undo}<span>Undo</span><kbd>U</kbd></button>` : ""}
        <button type="button" class="rc-ub-x" data-act="bar-x" aria-label="Close">${I.x}</button></div>`;
    }
    const notes = (quietNote ? `<p class="rc-ub-note">${esc(quietNote)}</p>` : "") +
      (bar && bar.sent ? `<p class="rc-ub-note is-ok">${I.check} Text sent to ${esc(bar.first)}.</p>` : "");
    let off = "";
    if (o && o.kind === "sms") {
      off = `<div class="rc-ub-offer">
        <strong>${o.auto ? `A text goes to ${esc(o.first)} once this saves` : `Send ${esc(o.first)} a text so they know it was you?`}</strong>
        ${o.editing ? `<textarea class="fe-input" data-role="offerText" rows="3" maxlength="560" aria-label="Text message">${esc(o.text)}</textarea>`
          : `<div class="rc-bubble">${esc(withStop(o.text))}</div>`}
        <small data-role="offerInfo">To ${esc(mobileText(o.mobile))} · ${esc(smsCount(o.text))}</small>
        <div class="rc-ub-acts">
          ${o.auto ? "" : `<button type="button" class="rc-ub-send" data-act="offer-send"${o.busy ? " disabled" : ""}>${I.send}<span>${
            o.busy ? "Sending…" : "Send text"}</span><kbd>T</kbd></button>`}
          <button type="button" class="lh-btn is-quiet" data-act="offer-edit">${o.editing ? "Done" : `${I.edit}<span>Edit</span>`}</button>
          <span class="inv-spacer"></span>
          <button type="button" class="lh-btn is-quiet" data-act="offer-no">${o.auto ? "Don't send" : "Not now"}</button>
        </div></div>`;
    } else if (o && o.kind === "email") {
      off = `<div class="rc-ub-offer"><strong>${esc(o.why || "No mobile on file.")} Email ${esc(o.first)} instead?</strong>
        <div class="rc-ub-acts"><button type="button" class="rc-ub-send" data-act="offer-email">${I.mail}<span>Write an email</span></button>
          <span class="inv-spacer"></span><button type="button" class="lh-btn is-quiet" data-act="offer-no">Not now</button></div></div>`;
    }
    el.hidden = false;
    keepFocus(el, () => { el.innerHTML = line + notes + off; });
    // A saved line on its own fades after a few seconds
    if (bar && (bar.state === "saved" || bar.state === "failed") && !o && !pend && !barHide) {
      const b = bar;
      barHide = setTimeout(() => {
        barHide = 0;
        if (bar === b && !offer && !pend) { bar = null; quietNote = ""; drawUndo(); }
      }, b.state === "failed" ? 8000 : 4500);
    }
  }
  /* ---------- Select several patients and text them together ---------- */
  const BULK_MAX = 50;   // more than this: an SMS campaign with Patients on Recall (batches, reply tracking)

  function setPickMode(on) {
    pickMode = !!on && !session;
    picked.clear();
    if (pickMode && sel) { endCall(); sel = ""; draft = blank(); drawPanel(true); }
    drawList();
  }
  function togglePick(id) {
    const c = findCard(id);
    if (!c || c.status !== "open") { select(id); return; }   // booked cards (e.g. in search) open as usual
    if (picked.has(id)) picked.delete(id); else picked.add(id);
    drawList();
  }
  function drawBulk() {
    const el = $("bulkbar");
    const btn = root.querySelector('[data-act="pick-mode"]');
    if (btn) { btn.hidden = ui.tab === "booked" && ui.q.trim().length < 2; btn.classList.toggle("is-on", pickMode); }
    if (!pickMode || session) { el.hidden = true; el.innerHTML = ""; return; }
    [...picked].forEach((id) => { const c = findCard(id); if (!c || c.status !== "open") picked.delete(id); });
    const n = picked.size;
    const open = shownIds().filter((id) => { const c = findCard(id); return c && c.status === "open"; });
    const rest = open.filter((id) => !picked.has(id)).length;
    el.hidden = false;
    el.innerHTML = `<strong>${n ? `${plural(n, "patient")} selected` : "Tap patients to select them"}</strong>
      ${rest ? `<button type="button" class="lh-btn is-quiet" data-act="bulk-all">Select all ${open.length} on screen</button>` : ""}
      ${n ? '<button type="button" class="lh-btn is-quiet" data-act="bulk-none">Clear</button>' : ""}
      <span class="inv-spacer"></span>
      <button type="button" class="lh-btn" data-act="bulk-email"${n ? "" : " disabled"}>${I.mail}<span>Email them</span></button>
      <button type="button" class="btn-primary" data-act="bulk-text"${n ? "" : " disabled"}>${I.msg}<span>Text them</span></button>
      <button type="button" class="lh-btn" data-act="pick-mode">Done</button>`;
  }
  // Why a card can't be in a group text ("" = it can)
  function bulkWhy(c, quietDays) {
    if (!c || c.status !== "open") return "no longer open";
    if (c.onHold) return "on hold";
    if (c.dnc) return "on the do-not-contact list";
    if (c.smsStop) return "opted out of texts";
    if (!isMobile(c.mobile)) return "no mobile";
    if (c.replyOpen) return "replied: answer them yourself";
    if (busyLabel(c.id)) return "still saving";
    const at = textedAt(c);
    if (quietDays && at && Date.now() - at < quietDays * 864e5) return `texted in the last ${plural(quietDays, "day")}`;
    return "";
  }
  // Who gets it and who's left out, in screen order. One text per mobile.
  function bulkPlan(quietDays) {
    const order = shownIds();
    const pos = (id) => order.indexOf(id) + 1 || 1e9;
    const go = [], out = [], seen = new Set();
    [...picked].sort((a, b) => pos(a) - pos(b)).forEach((id) => {
      const c = findCard(id);
      let why = bulkWhy(c, quietDays);
      if (!why && seen.has(telOf(c.mobile))) why = "shares a mobile with someone above";
      if (why) out.push({ id, name: (c && c.patientName) || "A patient", why });
      else { seen.add(telOf(c.mobile)); go.push(id); }
    });
    return { go, out };
  }

  function openBulkText() {
    if (!picked.size || session || root.querySelector("dialog.rc-bulk")) return;
    const choices = smsChoices();
    const qd = settings.sms.missedQuiet || 7;
    const st = { key: choices[0][0], tpl: String(choices[0][2] || ""), quiet: true, state: "edit",
      plan: null, done: 0, sent: 0, failed: [], stop: false };
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog rc-bulk";
    dlg.setAttribute("aria-label", "Text the selected patients");
    root.appendChild(dlg);
    const plan = () => bulkPlan(st.quiet ? qd : 0);
    const head = (title, x = true) => `<div class="rc-oo-head"><h3>${esc(title)}</h3><span class="inv-spacer"></span>${
      x ? `<button type="button" class="rc-x" data-b="close" aria-label="Close">${I.x}</button>` : ""}</div>`;

    function drawPv(p) {
      const box = dlg.querySelector('[data-b="pv"]');
      if (!box) return;
      const c = p.go.length ? findCard(p.go[0]) : null;
      if (!c) { box.innerHTML = ""; return; }
      const text = fillSms(c, st.tpl);
      const left = text.match(/\{[^{}]*\}/g) || [];
      const h = new Date().getHours();
      box.innerHTML = `<small class="muted">${esc(first(c.patientName) || "The first patient")} gets:</small>
        <div class="rc-bubble">${esc(withStop(text))}</div>
        <small class="fe-note">${esc(smsCount(text))}</small>
        ${left.length ? `<small class="du-warn">${esc(left.join(" "))} can't be filled in. Use {First name}, {Treatment}, {Months} or {Clinic phone}.</small>` : ""}
        ${h < 8 || h >= 20 ? '<small class="du-warn">It\'s outside 8 am to 8 pm. These texts go straight away.</small>' : ""}`;
    }

    function draw() {
      if (st.state === "edit") {
        const p = plan();
        const many = p.go.length > BULK_MAX;
        const nm = (id) => esc((findCard(id) || {}).patientName || "A patient");
        dlg.innerHTML = `${head(`Text ${plural(p.go.length, "patient")}`)}
          <label class="rc-sms-pick"><span>Message</span>
            <select class="fb-select" data-b="pick">${choices.map(([k, l]) =>
              `<option value="${esc(k)}"${st.key === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
          <textarea class="fe-input rc-bulk-text" data-b="tpl" rows="4" maxlength="560" aria-label="Message">${esc(st.tpl)}</textarea>
          <small class="fe-note">The blanks are filled in for each patient. Each text goes into their History, and replies come back to their card.</small>
          <div class="rc-bulk-pv" data-b="pv"></div>
          <label class="fe-check"><input type="checkbox" data-b="quiet"${st.quiet ? " checked" : ""} />
            Leave out anyone texted in the last ${plural(qd, "day")}</label>
          ${p.go.length ? `<details class="rc-bulk-who"><summary>Getting it · ${p.go.length}</summary>
            <ul>${p.go.map((id) => `<li>${nm(id)}</li>`).join("")}</ul></details>` : ""}
          ${p.out.length ? `<details class="rc-bulk-who"${p.go.length ? "" : " open"}><summary>Left out · ${p.out.length}</summary>
            <ul>${p.out.map((x) => `<li>${esc(x.name)} <small>${esc(x.why)}</small></li>`).join("")}</ul></details>` : ""}
          ${many ? `<p class="du-warn">Up to ${BULK_MAX} at a time. For more, use an SMS campaign with Patients on Recall: it sends in batches and tracks replies.</p>` : ""}
          <div class="rc-row"><span class="inv-spacer"></span>
            <button type="button" class="lh-btn is-quiet" data-b="close">Cancel</button>
            <button type="button" class="btn-primary" data-b="send"${p.go.length && !many ? "" : " disabled"}>${I.send}<span>Send ${plural(p.go.length, "text")}</span></button></div>`;
        drawPv(p);
        return;
      }
      const total = st.plan.go.length;
      const bad = st.failed.length;
      if (st.state === "sending") {
        dlg.innerHTML = `${head("Sending texts…", false)}
          <span class="rc-prog"><i style="width:${Math.round((st.done / total) * 100)}%"></i></span>
          <p>${st.sent} of ${total} sent${bad ? ` · ${bad} not sent` : ""}. Keep this open until it's done.</p>
          <div class="rc-row"><span class="inv-spacer"></span>
            <button type="button" class="lh-btn" data-b="stop"${st.stop ? " disabled" : ""}>${st.stop ? "Stopping…" : "Stop"}</button></div>`;
        return;
      }
      dlg.innerHTML = `${head(st.stop ? "Stopped" : "Done")}
        <p><strong>${plural(st.sent, "text")} sent.</strong>${st.stop && st.done < total ? ` ${total - st.done} not sent because you stopped.` : ""}</p>
        ${bad ? `<p>Not sent:</p><ul class="rc-bulk-fail">${st.failed.map((x) => `<li>${esc(x.name)} <small>${esc(x.why)}</small></li>`).join("")}</ul>` : ""}
        <div class="rc-row"><span class="inv-spacer"></span><button type="button" class="btn-primary" data-b="close">Close</button></div>`;
    }

    async function send() {
      if (String(st.tpl).replace(/\s+/g, " ").trim().length < 10) { showToast("Write the message first."); return; }
      if (pend && picked.has(pend.id) && !(await commit())) return;   // a call logged just before goes first
      const p = plan();
      if (!p.go.length || p.go.length > BULK_MAX) { draw(); return; }
      st.state = "sending";
      st.plan = p;
      draw();
      for (const id of p.go) {
        if (st.stop) break;
        const c = findCard(id);
        const name = (c && c.patientName) || "A patient";
        const why = bulkWhy(c, st.quiet ? qd : 0);   // checked again: it may have changed since
        if (why) { st.failed.push({ name, why }); st.done += 1; draw(); continue; }
        saving.set(id, "Sending the text");
        if (root.isConnected) { drawList(); if (id === sel) drawPanel(true); }
        try {
          const r = await callApi({ action: "recall", op: "text", id, text: fillSms(c, st.tpl) });
          if (r && r.problem) st.failed.push({ name, why: r.problem });
          else { st.sent += 1; picked.delete(id); }
        } catch (err) {
          st.failed.push({ name, why: errText(err, "Couldn't send.") });
        } finally {
          saving.delete(id);
          st.done += 1;
          if (root.isConnected) { drawList(); if (id === sel) drawPanel(true); }
        }
        draw();
      }
      st.state = "done";
      scheduleCounts(800);
      draw();
    }

    dlg.addEventListener("cancel", (e) => { if (st.state === "sending") e.preventDefault(); });
    dlg.addEventListener("close", () => { dlg.remove(); if (root.isConnected) drawList(); });
    dlg.addEventListener("input", (e) => {
      if (e.target.dataset.b !== "tpl") return;
      st.tpl = e.target.value;
      drawPv(plan());
    });
    dlg.addEventListener("change", (e) => {
      const b = e.target.dataset.b;
      if (b === "pick") {
        const ch = choices.find(([k]) => k === e.target.value);
        if (ch) { st.key = ch[0]; st.tpl = String(ch[2] || ""); draw(); }
      } else if (b === "quiet") { st.quiet = e.target.checked; draw(); }
    });
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("[data-b]");
      if (!b || b.tagName === "SELECT" || b.tagName === "TEXTAREA" || b.tagName === "INPUT") return;
      if (b.dataset.b === "close") dlg.close();
      else if (b.dataset.b === "send") send();
      else if (b.dataset.b === "stop") { st.stop = true; draw(); }
    });
    draw();
    dlg.showModal();
  }

  /* ---------- Select several patients and email them together ---------- */
  const isEmailAddr = (s) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(String(s || "").trim());
  // When we last emailed them, from the card's History (staff, the flow, or logged by hand)
  const emailedAt = (c) => c.log.reduce((t, l) => {
    if (channelOf(l) !== "email") return t;
    const x = new Date(l.at || "").getTime();
    return x > t ? x : t;
  }, 0);
  // Why a card can't be in a group email ("" = it can)
  function emailWhy(c, quietDays) {
    if (!c || c.status !== "open") return "no longer open";
    if (c.onHold) return "on hold";
    if (c.dnc) return "on the do-not-contact list";
    if (!isEmailAddr(c.email)) return "no email address";
    if (c.replyOpen) return "replied: answer them yourself";
    if (busyLabel(c.id)) return "still saving";
    const at = emailedAt(c);
    if (quietDays && at && Date.now() - at < quietDays * 864e5) return `emailed in the last ${plural(quietDays, "day")}`;
    return "";
  }
  // Who gets it and who's left out, in screen order. One email per address.
  function emailPlan(quietDays) {
    const order = shownIds();
    const pos = (id) => order.indexOf(id) + 1 || 1e9;
    const go = [], out = [], seen = new Set();
    [...picked].sort((a, b) => pos(a) - pos(b)).forEach((id) => {
      const c = findCard(id);
      let why = emailWhy(c, quietDays);
      const key = c ? String(c.email || "").trim().toLowerCase() : "";
      if (!why && seen.has(key)) why = "shares an email address with someone above";
      if (why) out.push({ id, name: (c && c.patientName) || "A patient", why });
      else { seen.add(key); go.push(id); }
    });
    return { go, out };
  }

  async function openBulkEmail() {
    if (!picked.size || session || root.querySelector("dialog.rc-bulk")) return;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog rc-bulk";
    dlg.setAttribute("aria-label", "Email the selected patients");
    root.appendChild(dlg);
    const head = (title, x = true) => `<div class="rc-oo-head"><h3>${esc(title)}</h3><span class="inv-spacer"></span>${
      x ? `<button type="button" class="rc-x" data-b="close" aria-label="Close">${I.x}</button>` : ""}</div>`;
    const qd = settings.sms.missedQuiet || 7;
    const LEFT = /\{[A-Za-z ]+\}/;   // a blank that wasn't filled in
    let tpls = null, lh = {};
    const st = { tplId: "", quiet: true, state: "loading", error: "", plan: null, done: 0, sent: 0, failed: [], stop: false };
    const tpl = () => tpls.templates.find((t) => t.id === st.tplId) || tpls.templates[0];
    const plan = () => emailPlan(st.quiet ? qd : 0);
    // The same steps as the compose window: blanks filled, then the clinic's email design around it
    const mailFor = (c) => {
      const t = tpl();
      const vals = valuesFor(c, settings, lh);
      const subject = fillTemplate(fillDateTokens(t.subject || ""), vals).replace(/\s+/g, " ").trim();
      const body = fillTemplateHtml(fillDateTokens(t.body || ""), vals);
      return { subject, body, html: emailShell(body, tpls.style, { clinic: clinicDetails(lh), hasLogo: !!lh.logo }) };
    };

    function draw() {
      if (st.state === "loading") {
        dlg.innerHTML = `${head("Email patients")}<div class="skeleton" style="height:200px;border-radius:12px"></div>`;
        return;
      }
      if (st.state === "error") { dlg.innerHTML = `${head("Email patients")}<p class="rc-empty">${esc(st.error)}</p>`; return; }
      if (st.state === "edit") {
        const p = plan();
        const many = p.go.length > BULK_MAX;
        const c0 = p.go.length ? findCard(p.go[0]) : null;
        const m0 = c0 ? mailFor(c0) : null;
        const blankLeft = !!m0 && LEFT.test(m0.subject + m0.body);
        const noSubject = !!m0 && !m0.subject;
        const ready = p.go.length && !many && !blankLeft && !noSubject;
        const nm = (id) => esc((findCard(id) || {}).patientName || "A patient");
        dlg.innerHTML = `${head(`Email ${plural(p.go.length, "patient")}`)}
          <label class="rc-sms-pick"><span>Template</span>
            <select class="fb-select" data-b="tpl">${tpls.templates.map((t) =>
              `<option value="${esc(t.id)}"${t.id === st.tplId ? " selected" : ""}>${t.isDefault ? "★ " : ""}${esc(t.name)}</option>`).join("")}</select></label>
          <small class="fe-note">Each patient gets their own details filled in. It's sent from the clinic's email with an unsubscribe
            link, and saved to their card's History. To change the wording, edit the template in Recall settings → Email templates.</small>
          ${m0 ? `<div class="rc-bulk-pv"><small class="muted">${esc(first(c0.patientName) || "The first patient")} gets:</small>
            <div class="tb-mail">
              <div class="tb-mail-row"><span>To</span><span>${esc(c0.patientName)} &lt;${esc(c0.email)}&gt;</span></div>
              <div class="tb-mail-row"><span>Subject</span><strong>${m0.subject ? esc(m0.subject) : "<em>No subject</em>"}</strong></div>
              <div class="tb-mail-body tb-mail-shell" data-b="shell">${m0.html}</div></div>
            ${noSubject ? '<small class="du-warn">This template has no subject. Add one in Email templates.</small>' : ""}
            ${blankLeft ? '<small class="du-warn">This template has a {blank} that can\'t be filled in. Fix it in Email templates first.</small>' : ""}
          </div>` : ""}
          <label class="fe-check"><input type="checkbox" data-b="quiet"${st.quiet ? " checked" : ""} />
            Leave out anyone emailed in the last ${plural(qd, "day")}</label>
          ${p.go.length ? `<details class="rc-bulk-who"><summary>Getting it · ${p.go.length}</summary>
            <ul>${p.go.map((id) => `<li>${nm(id)}</li>`).join("")}</ul></details>` : ""}
          ${p.out.length ? `<details class="rc-bulk-who"${p.go.length ? "" : " open"}><summary>Left out · ${p.out.length}</summary>
            <ul>${p.out.map((x) => `<li>${esc(x.name)} <small>${esc(x.why)}</small></li>`).join("")}</ul></details>` : ""}
          ${many ? `<p class="du-warn">Up to ${BULK_MAX} at a time. For more, use an email campaign in Marketing.</p>` : ""}
          <div class="rc-row"><span class="inv-spacer"></span>
            <button type="button" class="lh-btn is-quiet" data-b="close">Cancel</button>
            <button type="button" class="btn-primary" data-b="send"${ready ? "" : " disabled"}>${I.send}<span>Send ${plural(p.go.length, "email")}</span></button></div>`;
        const sh = dlg.querySelector('[data-b="shell"]');
        if (sh) hydrateRichImages(sh, { logo: lh.logo || "" });
        return;
      }
      const total = st.plan.go.length;
      const bad = st.failed.length;
      if (st.state === "sending") {
        dlg.innerHTML = `${head("Sending emails…", false)}
          <span class="rc-prog"><i style="width:${Math.round((st.done / total) * 100)}%"></i></span>
          <p>${st.sent} of ${total} sent${bad ? ` · ${bad} not sent` : ""}. Keep this open until it's done.</p>
          <div class="rc-row"><span class="inv-spacer"></span>
            <button type="button" class="lh-btn" data-b="stop"${st.stop ? " disabled" : ""}>${st.stop ? "Stopping…" : "Stop"}</button></div>`;
        return;
      }
      dlg.innerHTML = `${head(st.stop ? "Stopped" : "Done")}
        <p><strong>${plural(st.sent, "email")} sent.</strong>${st.stop && st.done < total ? ` ${total - st.done} not sent because you stopped.` : ""}</p>
        ${bad ? `<p>Not sent:</p><ul class="rc-bulk-fail">${st.failed.map((x) => `<li>${esc(x.name)} <small>${esc(x.why)}</small></li>`).join("")}</ul>` : ""}
        <div class="rc-row"><span class="inv-spacer"></span><button type="button" class="btn-primary" data-b="close">Close</button></div>`;
    }

    async function send() {
      if (pend && picked.has(pend.id) && !(await commit())) return;   // a call logged just before goes first
      const p = plan();
      if (!p.go.length || p.go.length > BULK_MAX) { draw(); return; }
      st.state = "sending";
      st.plan = p;
      draw();
      for (const id of p.go) {
        if (st.stop) break;
        const c = findCard(id);
        const name = (c && c.patientName) || "A patient";
        let why = emailWhy(c, st.quiet ? qd : 0);   // checked again: it may have changed since
        const m = why ? null : mailFor(c);
        if (m && (!m.subject || LEFT.test(m.subject + m.body))) why = "a blank couldn't be filled in";
        if (why) { st.failed.push({ name, why }); st.done += 1; draw(); continue; }
        saving.set(id, "Sending the email");
        if (root.isConnected) { drawList(); if (id === sel) drawPanel(true); }
        try {
          const r = await callApi({ action: "recall", op: "sendEmail", id, to: String(c.email).trim(), saveEmail: false,
            subject: m.subject, html: m.html });
          if (r && r.problem) st.failed.push({ name, why: r.problem });
          else if (r && r.ok === false) st.failed.push({ name, why: r.detail || r.error || "Couldn't send." });
          else { st.sent += 1; picked.delete(id); }
        } catch (err) {
          st.failed.push({ name, why: (err && err.detail) || errText(err, "Couldn't send.") });
        } finally {
          saving.delete(id);
          st.done += 1;
          if (root.isConnected) { drawList(); if (id === sel) drawPanel(true); }
        }
        draw();
      }
      st.state = "done";
      scheduleCounts(800);
      draw();
    }

    dlg.addEventListener("cancel", (e) => { if (st.state === "sending") e.preventDefault(); });
    dlg.addEventListener("close", () => { dlg.remove(); if (root.isConnected) drawList(); });
    dlg.addEventListener("change", (e) => {
      const b = e.target.dataset.b;
      if (b === "tpl") { st.tplId = e.target.value; draw(); }
      else if (b === "quiet") { st.quiet = e.target.checked; draw(); }
    });
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("[data-b]");
      if (!b || b.tagName === "SELECT" || b.tagName === "INPUT") return;
      if (b.dataset.b === "close") dlg.close();
      else if (b.dataset.b === "send") send();
      else if (b.dataset.b === "stop") { st.stop = true; draw(); }
    });
    draw();
    dlg.showModal();
    try {
      const [t, l] = await Promise.all([loadRecallEmailTemplates(), getLetterhead().catch(() => ({}))]);
      tpls = t;
      lh = l || {};
      st.tplId = (t.templates.find((x) => x.isDefault) || t.templates[0]).id;
      st.state = "edit";
    } catch (err) {
      console.error("Bulk email: templates failed:", err);
      st.state = "error";
      st.error = errText(err, "Couldn't load the email templates. Try again.");
    }
    if (dlg.isConnected) draw();
  }

  /* ---------- Opted out of texts: Textmagic's list and STOP replies ---------- */
  function ooRow(r) {
    const mob = mobileText(r.phone);
    const src = r.source === "Textmagic" ? "Opted out in Textmagic" : "Replied STOP";
    const cards = [r.open ? plural(r.open, "open recall") : "", r.booked ? `${r.booked} booked` : ""].filter(Boolean).join(" · ");
    return `<li class="rc-oo-row" data-q="${esc(`${r.name || ""} ${r.phone} ${mob}`.toLowerCase())}">
      <div class="rc-oo-main"><strong>${esc(r.name || mob)}</strong>
        <small>${esc([r.name ? mob : "", src, dayYear(r.at)].filter(Boolean).join(" · "))}</small></div>
      ${cards ? `<span class="rc-oo-cards">${esc(cards)}</span>` : ""}
      ${r.patientId ? `<a class="lh-btn is-quiet" href="#/patient/${encodeURIComponent(r.patientId)}">${I.user}<span>Patient</span></a>` : ""}
    </li>`;
  }

  async function showOptouts(sync = false) {
    let dlg = root.querySelector("dialog.rc-oo");
    if (!dlg) {
      dlg = document.createElement("dialog");
      dlg.className = "rc-oo";
      dlg.setAttribute("aria-label", "Opted out of texts");
      root.appendChild(dlg);
      dlg.addEventListener("click", (e) => {
        if (e.target === dlg || e.target.closest('[data-oo="close"]')) { dlg.close(); return; }
        const sb = e.target.closest('[data-oo="sync"]');
        if (sb && !sb.disabled) showOptouts(true);
      });
      dlg.addEventListener("input", (e) => {
        if (e.target.dataset.oo !== "q") return;
        const q = e.target.value.trim().toLowerCase();
        const digits = q.replace(/\D/g, "");
        let n = 0;
        dlg.querySelectorAll(".rc-oo-row").forEach((li) => {
          const hit = !q || li.dataset.q.includes(q) || (digits.length >= 3 && li.dataset.q.replace(/\D/g, "").includes(digits));
          li.hidden = !hit;
          if (hit) n++;
        });
        const none = dlg.querySelector('[data-oo="none"]');
        if (none) { none.hidden = n > 0; none.textContent = "No match."; }
      });
    }
    const head = `<div class="rc-oo-head"><h3>Opted out of texts</h3><span class="inv-spacer"></span>
      <button type="button" class="rc-x" data-oo="close" aria-label="Close">${I.x}</button></div>`;
    dlg.innerHTML = `${head}<p class="fe-note">${sync ? "Checking Textmagic…" : "Loading…"}</p>
      <div class="skeleton" style="height:220px;border-radius:12px"></div>`;
    if (!dlg.open) dlg.showModal();

    let res;
    try { res = await callApi({ action: "recall", op: "smsOptouts", sync }); }
    catch (err) { res = { problem: errText(err, "Couldn't load the list. Try again.") }; }
    if (!dlg.isConnected || !dlg.open) return;
    if (!res || res.problem) {
      dlg.innerHTML = `${head}<p class="rc-empty">${esc((res && res.problem) || "Couldn't load the list. Try again.")}</p>`;
      return;
    }
    const rows = Array.isArray(res.rows) ? res.rows : [];
    const st = res.status || {};
    const fromTm = rows.filter((r) => r.source === "Textmagic").length;
    dlg.innerHTML = `${head}
      <p class="fe-note">No recall texts go to these mobiles. Calls are still fine, and emails too unless they're on the
        do-not-contact list. ${esc(plural(rows.length, "mobile"))}: ${fromTm} from Textmagic's list, ${rows.length - fromTm} replied STOP${
        st.at ? `. Textmagic last checked ${esc(when(st.at))}` : ""}.</p>
      <div class="rc-oo-bar">
        <input type="search" class="fe-input" data-oo="q" placeholder="Find a name or mobile" aria-label="Find a name or mobile" />
        ${can(staff, "recall.manage") ? '<button type="button" class="lh-btn" data-oo="sync">Check Textmagic now</button>' : ""}
      </div>
      ${rows.length ? `<ul class="rc-oo-list">${rows.map(ooRow).join("")}</ul>` : ""}
      <p class="rc-empty" data-oo="none"${rows.length ? " hidden" : ""}>Nobody has opted out of texts.</p>`;
    if (sync) showToast(st.added ? `${plural(st.added, "new opt-out")} from Textmagic` : "Up to date with Textmagic");
  }

  /* ---------- Events ---------- */
  root.addEventListener("input", (e) => {
    const r = e.target.dataset.role;
    if (r === "q") {
      ui.q = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(runSearch, 300);
    } else if (r === "note") { draft.note = e.target.value; grow(e.target); }
    else if (r === "holdWhy") { draft.holdWhy = e.target.value; }
    else if (r === "sms") {
      draft.sms = e.target.value;
      const info = $("smsInfo");
      if (info) info.textContent = smsInfo(draft.sms);
    } else if (r === "offerText" && offer) {
      offer.text = e.target.value;
      const info = $("offerInfo");
      if (info) info.textContent = `To ${mobileText(offer.mobile)} · ${smsCount(offer.text)}`;
    }
  });
  root.addEventListener("toggle", (e) => {   // toggle doesn't bubble, so this listens on the way down
    const ds = e.target.dataset || {};
    if (ds.role === "more") moreOpen = e.target.open;
    if (ds.role === "doneGroup" && !e.target.dataset.auto) doneOpen = e.target.open;
    if (ds.role === "dncGroup") dncOpen = e.target.open;
    if (ds.mail) { if (e.target.open) openMail.add(ds.mail); else openMail.delete(ds.mail); }
  }, true);
  root.addEventListener("change", async (e) => {
    const el = e.target;
    if (el.dataset.pickc) { togglePick(el.dataset.pickc); return; }
    const r = el.dataset.role;
    if (r === "who") { ui.who = el.value; sel = ""; build(); return; }
    if (r === "appt") { ui.appt = el.value; sel = ""; build(); return; }
    if (r === "spend") { ui.spend = el.value; sel = ""; build(); return; }
    if (r === "tagf") { ui.tag = el.value; sel = ""; build(); return; }
    if (r === "holdUntil") { draft.holdUntil = el.value; return; }
    if (r === "spendFirst") { spendFirst = el.checked; setPref("rc_spendfirst", spendFirst); drawList(); return; }
    if (r === "lv") {
      ui.lv = el.value;
      sel = "";
      if (ui.lv === "custom" && !ui.lvFrom && !ui.lvTo) { drawLv(); drawFilters(); return; }   // wait for a date
      build();
      return;
    }
    if (r === "lvFrom" || r === "lvTo") { ui[r] = el.value; sel = ""; build(); return; }
    if (r === "auto") { autoNext = el.checked; setPref("rc_autonext", autoNext); return; }
    if (r === "smsPick") {
      const ch = smsChoices().find(([k]) => k === el.value);
      const c = findCard(sel);
      if (ch && c) { draft.smsKey = ch[0]; draft.sms = fillSms(c, ch[2]); drawPanel(true); }
      return;
    }
    if (el.matches("[data-remind]")) { draft.remind = el.value; el.blur(); drawPanel(true); return; }   // blur: N, V, S, B keep working
    if (r === "until") { draft.until = el.value; return; }
    if (r === "allCards") { draft.all = el.checked; return; }
    if (r === "reason") { draft.reason = el.value; draft.all = null; drawPanel(true); return; }
    if (r === "assign" && !(await act("assign", { toId: el.value }, { label: "Saving", btn: el }))) drawPanel(true);
  });
  root.addEventListener("keydown", (e) => {
    const row = e.target.closest && e.target.closest(".rc-item");
    if (row && e.target === row && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      if (pickMode) togglePick(row.dataset.card); else select(row.dataset.card);
    }
  });

  // Keys: N, V, S, B log a call · C calls · T sends the offered text · U undoes · ↓ ↑ (or J K) move · Esc closes or pauses
  const onKey = (e) => {
    if (!root.isConnected) { document.removeEventListener("keydown", onKey); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (document.querySelector("dialog[open]") || document.querySelector(".rem:not(.is-min)")) return;
    const k = e.key.toLowerCase();
    if (session && session.paused) {
      if (k === "enter" && !/^(BUTTON|A)$/.test(t.tagName)) { e.preventDefault(); session.paused = false; drawPanel(true); }
      return;
    }
    if (k === "escape") {
      const f = $("filters");
      if (f.open) { f.open = false; return; }
      if (bar || offer) { dismissBar(); return; }
      if (session) { if (!session.done) { session.paused = true; drawPanel(true); } return; }
      if (pickMode && !sel) { setPickMode(false); return; }
      if (sel) { endCall(); sel = ""; drawList(); drawPanel(true); }
      return;
    }
    if (k === "u" && pend) { e.preventDefault(); undo(); return; }
    if (k === "t" && offer && offer.kind === "sms" && !offer.auto) { e.preventDefault(); sendOffer(); return; }
    if (k === "arrowdown" || k === "arrowup" || k === "j" || k === "k") {
      if (!session && !sel && (k === "arrowdown" || k === "arrowup")) return;   // nothing open: arrows scroll the page
      e.preventDefault();
      const dir = k === "arrowdown" || k === "j" ? 1 : -1;
      if (session) { if (!session.done) sessionMove(dir); } else moveSel(dir);
      return;
    }
    if (k === "c" && sel) {
      const a = root.querySelector(`a[data-call="${CSS.escape(sel)}"]`);
      if (a) { e.preventDefault(); a.click(); }
      return;
    }
    if (/^[1-4]$/.test(k) && sel && !(call && call.id === sel)) {
      const c = findCard(sel);
      if (c && c.status === "open") { e.preventDefault(); draft.via = VIAS[Number(k) - 1][0]; drawPanel(true); }
      return;
    }
    const tile = tilesFor(call && call.id === sel ? "phone" : draft.via).find((x) => x[2].toLowerCase() === k);
    if (tile && sel) {
      const c = findCard(sel);
      if (c && c.status === "open") { e.preventDefault(); logOutcome(tile[0]); }
    }
  };
  document.addEventListener("keydown", onKey);

  // The Filters menu closes when clicking anywhere else
  const onDocClick = (e) => {
    if (!root.isConnected) { document.removeEventListener("click", onDocClick); return; }
    const f = $("filters");
    if (f && f.open && !f.contains(e.target)) f.open = false;
  };
  document.addEventListener("click", onDocClick);

  root.addEventListener("click", async (e) => {
    // iPads and phones: tapping the dimmed list beside the card closes the card
    if (e.target.classList && e.target.classList.contains("rc-layout") && !$("panel").hidden
      && window.matchMedia("(max-width: 1279px)").matches) {
      endCall(); sel = ""; drawList(); drawPanel(true);
      return;
    }
    if (e.target.closest(".rc-pick")) return;   // the tick box: its change event does it
    // Calling: the phone dials (if it can) and the card turns into "On a call"
    const telA = e.target.closest('a[href^="tel:"]');
    if (telA) {
      const row = telA.closest(".rc-item");
      const id = telA.dataset.call || (row && row.dataset.card) || sel;
      if (id) setTimeout(() => startCall(id), 0);
      return;
    }
    if (e.target.closest('a[href^="mailto:"]')) return;

    const go = e.target.closest("[data-go]");
    if (go) {
      const g = go.dataset.go;
      const onMine = ui.tab === "mine" && ui.who === "mine" && ui.q.trim().length < 2;
      if (g === "booked") { if (ui.tab !== "booked") { ui.tab = "booked"; ui.q = ""; $("q").value = ""; found = null; sel = ""; build(); } return; }
      if (onMine) { scrollGroup(g === "mine" ? "" : g); return; }
      ui.tab = "mine"; ui.who = "mine"; ui.q = ""; $("q").value = ""; found = null; sel = "";
      jumpTo = g === "mine" ? "" : g;
      build();
      return;
    }
    const clr = e.target.closest("[data-clear]");
    if (clr) {
      const k = clr.dataset.clear;
      if (k === "who") ui.who = "mine";
      if (k === "lv") { ui.lv = ""; ui.lvFrom = ""; ui.lvTo = ""; }
      if (k === "appt") ui.appt = "";
      if (k === "spend") ui.spend = "";
      if (k === "tag") ui.tag = "";
      sel = "";
      build();
      return;
    }
    const pk = e.target.closest("[data-pick]");
    if (pk) {
      const v = PICKS[Number(pk.dataset.pick)][1](todayKey());
      draft.remind = draft.remind === v ? "" : v;
      drawPanel(true);
      return;
    }
    const tb = e.target.closest("[data-tab]");
    if (tb) { ui.tab = tb.dataset.tab; ui.q = ""; $("q").value = ""; found = null; sel = ""; endCall(); build(); return; }
    const ch = e.target.closest("[data-cat]");
    if (ch) { ui.cat = ch.dataset.cat; sel = ""; endCall(); build(); return; }
    const opn = e.target.closest("[data-open]");
    if (opn) {
      const s = sections.find((x) => x.key === opn.dataset.open);
      if (s) { s.open = true; listen(s); drawList(); }
      return;
    }
    const more = e.target.closest("[data-more]");
    if (more) {
      const s = sections.find((x) => x.key === more.dataset.more);
      if (s) { s.n += PAGE; more.disabled = true; more.textContent = "Loading…"; listen(s); }
      return;
    }
    const tf = e.target.closest("[data-tlf]");
    if (tf) { tlFilter = tf.dataset.tlf; drawPanel(true); return; }
    const vb = e.target.closest("[data-via]");
    if (vb) { draft.via = vb.dataset.via; drawPanel(true); return; }
    const out = e.target.closest("[data-out]");
    if (out) { logOutcome(out.dataset.out); return; }
    const row = e.target.closest("[data-card]");
    if (row) {
      if (pickMode && row.classList.contains("rc-item")) togglePick(row.dataset.card); else select(row.dataset.card);
      return;
    }

    const b = e.target.closest("[data-act]");
    if (!b) return;
    const a = b.dataset.act;
    if (a === "optouts") { showOptouts(false); return; }
    if (a === "pick-mode") { setPickMode(!pickMode); return; }
    if (a === "bulk-all") {
      shownIds().forEach((id) => { const c = findCard(id); if (c && c.status === "open") picked.add(id); });
      drawList();
      return;
    }
    if (a === "bulk-none") { picked.clear(); drawList(); return; }
    if (a === "bulk-text") { openBulkText(); return; }
    if (a === "bulk-email") { openBulkEmail(); return; }
    if (a === "session-start") { startSession(); return; }
    if (a === "session-end") { endSession(); return; }
    if (a === "session-pause") { if (session) { session.paused = true; drawPanel(true); } return; }
    if (a === "session-resume") { if (session) { session.paused = false; drawPanel(true); } return; }
    if (a === "session-skip") { sessionMove(1); return; }
    if (a === "session-prev") { sessionMove(-1); return; }
    if (a === "session-more") {
      const sec = sections.find((x) => x.key === "mine");
      if (session && sec && sec.more) { session.waitMore = true; sec.n += PAGE; listen(sec); drawPanel(true); }
      return;
    }
    if (a === "call-end") { endCall(); drawList(); drawPanel(true); return; }
    if (a === "tl-retry") { tl.delete(sel); drawPanel(true); return; }
    if (a === "tags") {
      const c = findCard(sel);
      if (!c || !c.patientId) return;
      openTagPicker({ anchor: b, patientId: c.patientId, name: first(c.patientName), current: c.tags,
        onSaved: () => { loadTagLib().then((l) => { tagLib = l; drawLv(); drawList(); }); showToast("Tags saved"); } });
      return;
    }
    if (a === "hold") {
      const until = draft.holdUntil;
      if (await act("hold", { until, reason: draft.holdWhy.trim() }, { label: "Putting on hold", btn: b })) {
        draft = blank();
        showToast(until ? `On hold until ${short(until)}` : "On hold until someone takes it off");
      }
      return;
    }
    if (a === "hold-off") {
      if (await act("holdOff", {}, { label: "Taking off hold", btn: b })) showToast("Off hold. They're back on the list.");
      return;
    }
    if (a === "undo") { undo(); return; }
    if (a === "bar-x") { dismissBar(); return; }
    if (a === "offer-send") { sendOffer(); return; }
    if (a === "offer-edit") {
      if (!offer) return;
      offer.editing = !offer.editing;
      drawUndo();
      const ta = $("offerText");
      if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      return;
    }
    if (a === "offer-no") {
      if (offer && pend && pend.auto === offer) pend.auto = null;   // "Don't send" before it saves
      offer = null;
      drawUndo();
      return;
    }
    if (a === "offer-email") {
      const o = offer;
      offer = null;
      drawUndo();
      if (o && o.email) openRecallEmail({ email: o.email, cardId: o.id });
      return;
    }
    if (a === "pick-date") {
      const inp = root.querySelector("[data-remind]");
      if (inp) { try { inp.showPicker(); } catch { inp.focus(); inp.click(); } }
      return;
    }
    if (a === "deselect") { endCall(); sel = ""; drawList(); drawPanel(true); return; }
    if (a === "sms") {
      const c = findCard(sel);
      if (!c) return;
      draft.smsKey = "main";
      draft.sms = fillSms(c);
      drawPanel(true);
      const ta = $("sms");
      if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      return;
    }
    if (a === "sms-cancel") { draft.sms = null; drawPanel(true); return; }
    if (a === "sms-send") {
      if (String(draft.sms || "").trim().length < 10) { showToast("Write the message first."); return; }
      if (await act("text", { text: draft.sms }, { label: "Sending the text", btn: b })) { draft.sms = null; drawPanel(true); showToast("Text sent"); }
      return;
    }
    if (a === "save") {
      if (!draft.note.trim() && !draft.remind) { showToast("Write a note or choose a call-back date first."); return; }
      const from = sel, kept = { ...draft };
      const c = findCard(from);
      const what = kept.remind ? "Call back" : "Note";
      const ok = await act("log", { outcome: "", note: kept.note, remindOn: kept.remind }, { id: from, label: `Saving: ${what}` });
      if (ok) {
        if (sel === from) { draft = { ...draft, note: "", remind: "" }; drawPanel(true); }
        showToast(`${c ? `${first(c.patientName)}: ` : ""}${what} saved`);
      }
      return;
    }
    if (a === "close") {
      const r = settings.reasons.find((x) => x.label === draft.reason);
      if (!r) { showToast("Choose a reason."); return; }
      if (r.askDate && !draft.until) { showToast("Choose when to start recalling them again."); return; }
      if (r.dnc && !(await confirmDialog({ title: "Don't contact again?", message: "All their recalls stop, and they go on the do-not-contact list for marketing emails.", confirmLabel: "Stop and add to the list", tone: "danger" }))) return;
      const ids = shownIds(), from = sel;
      const all = r.dnc || (draft.all ?? allDefault(r));
      if (await act("close", { reason: r.label, until: draft.until, note: draft.note, all }, { label: r.askDate ? "Pausing" : "Stopping recall", btn: b })) {
        draft = blank();
        drawPanel(true);
        showToast(all ? (r.askDate ? "Paused for all their treatments" : "Recall stopped for all their treatments")
          : (r.askDate ? "Paused" : "Recall stopped"));
        if (sel === from) { if (session) sessionMove(1, from); else if (autoNext) goNext(from, ids); }
      }
      return;
    }
    if (a === "reopen") {
      const rc = findCard(sel);
      if (rc && rc.closeReason === "Replied STOP" && !(await confirmDialog({
        title: "Reopen after they replied STOP?",
        message: "They asked for no more texts, and they stay on the do-not-contact list. " +
          "Only reopen it if they've asked to be called about booking.",
        confirmLabel: "Reopen", tone: "warning",
      }))) return;
      if (await act("reopen", {}, { label: "Reopening", btn: b })) showToast("Reopened");
    }
  });

  // Leaving with a call still waiting to save: it saves now (the browser asks first, so it has time)
  const onUnload = (e) => { if (pend) { commit(); e.preventDefault(); e.returnValue = ""; } };
  window.addEventListener("beforeunload", onUnload);
  window.addEventListener("hashchange", function off() {
    setTimeout(() => {
      if (root.isConnected) return;
      if (pend) commit();
      endCall();
      stopAll(); clearTimeout(countTimer); clearTimeout(searchTimer); clearTimeout(barHide);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onDocClick);
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("hashchange", off);
    }, 0);
  });

  /* ---------- Start ---------- */
  getDoc(doc(db, "recall_settings", "config"))
    .then((s) => { settings = normRecallSettings(s.exists() ? s.data() : {}); drawWho(); drawChips(); drawStats(); drawPanel(true); scheduleCounts(0); })
    .catch(() => {});
  callApi({ action: "staffList" }).then((r) => { people = (r && r.staff) || []; drawWho(); drawFilters(); drawPanel(true); }).catch(() => {});
  loadTagLib().then((l) => { tagLib = l; drawLv(); drawList(); drawPanel(true); });
  getDoc(doc(db, "recall_settings", "spend_status"))
    .then((s) => { spendInfo = s.exists() ? s.data() : null; drawList(); drawPanel(true); })
    .catch(() => {});
  drawStats();
  build();
}
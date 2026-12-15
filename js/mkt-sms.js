// Task Manager → Marketing → Campaigns: SMS campaigns (mkt_campaigns with channel "sms").
// One source per campaign: patients (everyone who's visited, or only those who match the filters), Recall, or prospects.
// Code.gs → smscBuild_ makes the list (one text per mobile). Scheduling hands it to Apps Script, which makes the list again
// when it's time and texts in batches through Textmagic, 8 am to 8 pm Perth. Every text ends with "Reply STOP to opt out."
// Results (delivered, replies, opt-outs, bookings) are added up by Apps Script (smscTally_) about every 20 minutes.
import { db, auth } from "./firebase-config.js";
import { collection, doc, addDoc, updateDoc, getDocs, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";
import { esc } from "./mkt-email.js";
import { mountRuleBuilder, cleanGroup, groupProblem, describeGroup, blankGroup, loadProductNames } from "./flow-rules.js";

const COL = "mkt_campaigns";
const LIST_HREF = "#/tasks/marketing/campaigns";
const BACK = `<a class="back-link" href="${LIST_HREF}">← Campaigns</a>`;
// The opt-out line at the end of every text. Saved in Apps Script (Code.gs → smsOptLine_, sms_settings/config) and
// loaded with smsOptions. The rules match smsOptLineProblem_: it must say STOP, 8 to 50 characters.
const STOP_DEFAULT = "Reply STOP to opt out.";
const STOP_MAX = 50;
let stopLine = STOP_DEFAULT;
let stopDefault = STOP_DEFAULT;
let stopReady = null;
// Curly quotes and long dashes would make every text Unicode (70 characters a text), so they're swapped for plain ones
export const cleanStopLine = (t) => String(t || "").replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"')
  .replace(/[–—‒−]/g, "-").replace(/…/g, "...").replace(/\s+/g, " ").trim();
const stopProblem = (t) => {
  if (!t) return "Type the opt-out line.";
  if (!/\bstop\b/i.test(t)) return "It has to tell them to reply STOP.";
  if (t.length < 8) return "Make it at least 8 characters.";
  if (t.length > STOP_MAX) return `Keep it to ${STOP_MAX} characters.`;
  return "";
};
const takeStopLine = (r) => {
  if (r && typeof r.optOutLine === "string" && r.optOutLine.trim()) stopLine = cleanStopLine(r.optOutLine);
  if (r && typeof r.optOutDefault === "string" && r.optOutDefault.trim()) stopDefault = cleanStopLine(r.optOutDefault);
};
// For pages that don't load smsOptions themselves (a sent campaign): fetched once per visit
export function loadStopLine() {
  if (!stopReady) {
    stopReady = callApi({ action: "marketing", op: "smsOptions" })
      .then((r) => { if (!r.problem) takeStopLine(r); return stopLine; })
      .catch(() => { stopReady = null; return stopLine; });
  }
  return stopReady;
}
// {Opt out link} is no longer used in texts: replying STOP opts them out, and Email flows → "A patient opts out of texts"
// emails them the form. Older drafts that still have it are stopped before sending (problems()).
const OPT_RE = /\{\s*opt out link\s*\}/i;
// Links: Apps Script (smsShorten_) swaps each one for the person's own go.dermedica.com.au link, which counts their click.
// Each counts as 35 characters (SMS_GO_LEN_ in Code.gs). This example is exactly 35, so the length shown is right.
const GO_SAMPLE = "https://go.dermedica.com.au/Ab3dE6g";
const MAX_LINKS = 3;
const LINK_RE = /https?:\/\/[^\s<>"]+/gi;
const MAX_TEXT = 560;
const PACE_MINS = [[10, "10 minutes"], [20, "20 minutes"], [30, "30 minutes"], [60, "1 hour"]];
const PACE_DEFAULT = { n: 25, mins: 30 };

/* ---------- Who it goes to ---------- */
const SOURCES = [
  ["patients", "Patients", "Everyone who's visited, or only patients who match your filters"],
  ["recall", "Patients on Recall", "People due for their next treatment"],
  ["prospects", "Prospects", "People who've enquired, from the Prospect Dashboard"],
];
// A follow-up to an email campaign (Make a list from this): who opened, didn't open, clicked…
const LIST_KINDS = ["opened", "notOpened", "clicked", "notClicked", "link"];
const cleanList = (l) => {
  const x = l || {};
  return { campaignId: String(x.campaignId || "").slice(0, 80), kind: LIST_KINDS.includes(x.kind) ? x.kind : "opened",
    link: Math.max(0, Math.floor(Number(x.link) || 0)), name: String(x.name || "").slice(0, 120), label: String(x.label || "").slice(0, 80) };
};
export function smsListText(l) {
  const n = `“${l.name || "an email campaign"}”`;
  if (l.kind === "link") return `Clicked “${l.label || "a link"}” in ${n}`;
  return ({ opened: `Opened ${n}`, notOpened: `Didn't open ${n}`, clicked: `Clicked a link in ${n}`,
    notClicked: `Didn't click a link in ${n}` })[l.kind] || `From ${n}`;
}
// The sources this draft can use: a follow-up also keeps its email campaign as the first choice
// A list from Calendar → Concierge (Use this list → SMS): exactly those patients. Made by Apps Script (smscDraftFromList_).
const cleanPick = (p) => {
  const x = p || {};
  return {
    ids: [...new Set((Array.isArray(x.ids) ? x.ids : []).map((s) => String(s).trim()).filter(Boolean))].slice(0, 250),
    noRecord: Math.max(0, Math.floor(Number(x.noRecord) || 0)),
    title: String(x.title || "").slice(0, 150), listId: String(x.listId || "").slice(0, 120),
    by: String(x.by || "").slice(0, 120), at: String(x.at || "").slice(0, 40),
  };
};
export function smsPickText(p) {
  const n = p.ids.length;
  return `${n.toLocaleString("en-AU")} patient${n === 1 ? "" : "s"} from the Concierge list “${p.title || "Concierge list"}”`;
}
// The sources this draft can use: a Concierge list or an email follow-up stays the first choice
const srcOptions = (a) => [
  ...(a.pick.ids.length ? [["pick", "From the Concierge", smsPickText(a.pick)]] : []),
  ...(a.list.campaignId ? [["list", "From an email campaign", smsListText(a.list)]] : []),
  ...SOURCES,
];
const YEARS = [[0, "Any time"], [1, "In the last year"], [2, "In the last 2 years"], [3, "In the last 3 years"], [5, "In the last 5 years"]];
const PROS_STAGES = [["new", "New enquiry"], ["contacted", "Contacted"], ["consult_booked", "Consultation booked"],
  ["consulted", "Consulted"], ["tx_booked", "Treatment booked"], ["treated", "Treated"], ["active", "Active patient"]];
const PROS_DEFAULT = ["new", "contacted", "consult_booked", "consulted", "tx_booked", "treated"];
const PROS_SOURCES = ["Web form", "Phone call", "Walk-in", "Online chat", "Instagram", "Facebook", "Referral", "Booked directly", "Other"];
// The same rules as email campaigns (MKT_RULE_FIELDS_ in Code.gs)
const RULE_FIELDS = ["hist.bought", "hist.bought_between", "hist.days_since", "appt.has_future", "appt.next_days", "appt.last_days",
  "appt.visits", "appt.future_service", "appt.past_service", "appt.visit_between", "appt.last_between", "ssp.active", "ssp.age_days",
  "ssp.expiry_days", "plan.status", "plan.due", "plan.overdue", "form.saved", "pt.age", "pt.birth_year", "pt.birthday", "pt.email"];
const DUE = [["notyet", "Not due yet"], ["just", "Just due · last 30 days"], ["over", "Overdue · 1 to 6 months"],
  ["lapsed", "Lapsed · over 6 months"], ["dates", "Choose dates…"]];
const SPEND = [["platinum", "Platinum"], ["gold", "Gold"], ["silver", "Silver"], ["none", "No tier"]];
const UNITS = [["days", "days"], ["weeks", "weeks"], ["months", "months"]];

/* ---------- The blanks, per source ---------- */
const FILL = {
  first: ["{First name}", "Their first name"],
  treatment: ["{Treatment}", "Everything they're due for, e.g. anti-wrinkle and filler treatment"],
  months: ["{Months}", "Months since their last visit"],
  due: ["{Due date}", "When they were due"],
  seen: ["{Last seen with}", "Who they last saw"],
  last: ["{Last visit}", "The date of their last visit"],
  next: ["{Next appointment}", "Their next booked appointment, if they have one"],
  interest: ["{Interest}", "What they enquired about"],
  phone: ["{Clinic phone}", "The clinic's number (Recall settings → Texts)"],
};
const FILLS_BY = {
  patients: [FILL.first, FILL.last, FILL.next, FILL.phone],
  recall: [FILL.first, FILL.treatment, FILL.months, FILL.due, FILL.seen, FILL.phone],
  prospects: [FILL.first, FILL.interest, FILL.phone],
  list: [FILL.first, FILL.last, FILL.next, FILL.phone],
  pick: [FILL.first, FILL.last, FILL.next, FILL.phone],
};
const KNOWN_BY = {
  patients: ["first name", "full name", "last visit", "next appointment", "clinic phone"],
  recall: ["first name", "full name", "treatment", "main treatment", "months", "due date", "last visit", "last seen with", "clinic phone"],
  prospects: ["first name", "full name", "interest", "clinic phone"],
  list: ["first name", "full name", "last visit", "next appointment", "clinic phone"],
  pick: ["first name", "full name", "last visit", "next appointment", "clinic phone"],

};
const PLACEHOLDER = {
  patients: "Hi {First name}, it's Dermedica. It's been a while since we've seen you. Reply YES and we'll call you to book.",
  recall: "Hi {First name}, it's Dermedica. You're due for your {Treatment}. Reply YES and we'll call you to book.",
  prospects: "Hi {First name}, it's Dermedica following up on your enquiry about {Interest}. Reply YES and we'll give you a call.",
  list: "Hi {First name}, it's Dermedica. Our specials finish soon. Reply YES and we'll call you to book.",
  pick: "Hi {First name}, it's Dermedica. We'd love to see you again. Reply YES and we'll call you to book.",
};
const REPLY_NOTE = {
  patients: "Replies show in the text conversation on their patient page, and whoever schedules the campaign is emailed.",
  recall: "Replies go onto their recall card for the recall team, and YES replies are flagged “Wants to book”.",
  prospects: "Replies go on the prospect's Timeline, they're flagged as waiting, and the person they're given to is emailed.",
  list: "Replies show in the text conversation on their patient page, and whoever schedules the campaign is emailed.",
  pick: "Replies show in the text conversation on their patient page, and whoever schedules the campaign is emailed.",

};
const ALWAYS = {
  patients: "Always left out: anyone on the do-not-contact list, with no mobile, or who replied STOP or opted out in Textmagic, " +
    "and merged duplicates. People who share a mobile get one text between them, to whoever visited most recently.",
  recall: "Always left out: anyone booked, on hold, on the do-not-contact list, with no mobile, or who replied STOP or opted out " +
    "in Textmagic. People who share a mobile get one text between them, to whoever is most overdue.",
  prospects: "Always left out: Lost prospects, anyone on the do-not-contact list, with no mobile, or who replied STOP or opted out " +
    "in Textmagic. People who share a mobile get one text between them, to whoever enquired most recently.",
  list: "Only patients the email campaign went to. Always left out: anyone on the do-not-contact list, with no mobile, or who replied " +
    "STOP or opted out in Textmagic, and merged duplicates. People who share a mobile get one text between them.",
  pick: "Only the patients on your Concierge list. Always left out: anyone on the do-not-contact list, with no mobile, or who " +
    "replied STOP or opted out in Textmagic, and merged duplicates. People who share a mobile get one text between them.",

};
// Why people weren't included, in the order Apps Script checks them
const OUT = [["noRecord", "have no patient record"], ["gone", "were merged or removed"],
  ["hold", "on hold"], ["dnc", "on the do-not-contact list"], ["noMobile", "no mobile"], ["optedOut", "opted out of texts"],
  ["appt", "have an appointment booked"], ["flow", "in the Recall flow"], ["wasPatient", "were patients before they enquired"],
  ["texted", "texted recently"], ["shared", "share a mobile with someone on the list"], ["leftOut", "left out by you"]];
const STATUS = {
  draft: ["Draft", "is-draft"], scheduled: ["Scheduled", "is-sched"], building: ["Getting ready", "is-live"],
  sending: ["Sending", "is-live"], paused: ["Paused", "is-paused"], sent: ["Sent", "is-sent"], cancelled: ["Cancelled", "is-cancel"],
};

/* ---------- Helpers ---------- */
const n0 = (v) => Number(v || 0).toLocaleString("en-AU");
const pct = (a, b) => (Number(b) > 0 ? Math.min(100, Math.round((Number(a || 0) / Number(b)) * 100)) : 0);
const rate = (n, of) => (Number(of) > 0 ? `${(Math.round((Number(n || 0) / Number(of)) * 1000) / 10).toLocaleString("en-AU")}%` : "–");
const toDate = (v) => {
  if (v && typeof v.toDate === "function") return v.toDate();
  if (typeof v === "string" && v) { const d = new Date(v); return isNaN(d) ? null : d; }
  return null;
};
const when = (d) => (d && !isNaN(d) ? d.toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");
const shortWhen = (v) => { const d = toDate(v); return d ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : ""; };
const dayText = (k) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(k || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : ""; };
const mobileText = (m) => { const d = String(m || "").replace(/\D/g, ""); return /^04\d{8}$/.test(d) ? `${d.slice(0, 4)} ${d.slice(4, 7)} ${d.slice(7)}` : String(m || ""); };
const minsText = (m) => (PACE_MINS.find(([x]) => x === m) || [0, `${m} minutes`])[1];
const whoOf = (staff) => String((staff && staff.name) || "").slice(0, 120);
const me = () => {
  const u = auth.currentUser && auth.currentUser.uid;
  if (!u) throw new Error("Your session has ended. Log in again.");
  return u;
};
const errText = (err, fallback) => (err && err.code === "permission-denied"
  ? "You don't have access to campaigns. Check Marketing access in Staff, and that the Firestore rules are published."
  : (err && err.message) || fallback);
const pill = (s) => `<span class="mc-pill ${(STATUS[s] || STATUS.draft)[1]}">${esc((STATUS[s] || [s])[0])}</span>`;
const isDay = (k) => /^\d{4}-\d{2}-\d{2}$/.test(String(k || ""));
// The line under a person's name: their treatments (Recall), last visit (patients) or interest (prospects)
const infoOf = (x) => x.info
  || (x.cat ? [[x.cat, ...(x.also || [])].join(", "), x.due && `due ${dayText(x.due)}`].filter(Boolean).join(" · ") : "")
  || x.int || (x.lv ? `last visit ${dayText(x.lv)}` : "");

/* ---------- The text ---------- */
const GSM = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€";
export const withStop = (t, line = stopLine) => {
  const s = String(t || "").replace(/\s+/g, " ").trim();
  const has = /reply\s+stop/i.test(s) || (line && s.toLowerCase().includes(line.toLowerCase()));
  return has ? s : `${s}${s ? " " : ""}${line}`;
};

// Links in a text: the ones Apps Script shortens. Links already on go.dermedica.com.au, or the old unsubscribe page, stay as they are.
const trimLink = (u) => u.replace(/[.,;:!?)\]'"]+$/, "");
const willShorten = (u) => !/^https?:\/\/go\.dermedica\.com\.au(\/|$)/i.test(u) && !/\/unsubscribe\.html/i.test(u);
export const smsLinks = (t) => [...String(t || "").matchAll(LINK_RE)].map((m) => trimLink(m[0])).filter(willShorten);
// The text as it's sent: each link swapped for an example the same length as the real short link
export const asSent = (t) => String(t || "").replace(LINK_RE, (m) => {
  const u = trimLink(m);
  return (willShorten(u) ? GO_SAMPLE : u) + m.slice(u.length);
});
// "www.dermedica.com.au/…" with no https:// isn't shortened or tracked
const bareLink = (t) => /(^|[\s(])(www\.[a-z0-9-]+\.[a-z]|[a-z0-9-]+\.com\.au\/)/i.test(String(t || "").replace(LINK_RE, " "));

// How long it is, and how many texts it takes. One curly quote or emoji makes the whole text Unicode (70 a text).
export function smsLength(t) {
  let len = 0;
  const odd = [];
  for (const ch of t) {
    if (GSM.includes(ch)) len += 1;
    else if (GSM_EXT.includes(ch)) len += 2;
    else if (!odd.includes(ch)) odd.push(ch);
  }
  const uni = odd.length > 0;
  if (uni) len = t.length;
  const parts = len <= (uni ? 70 : 160) ? 1 : Math.ceil(len / (uni ? 67 : 153));
  return { len, parts, uni, odd };
}
const fill = (t, vals) => String(t || "").replace(/\{\s*([A-Za-z][A-Za-z ]{0,40}?)\s*\}/g, (m, k) => {
  const key = k.toLowerCase().replace(/\s+/g, " ");
  return vals && key in vals ? String(vals[key] ?? "") : m;
});
const unknownTags = (t, src) => [...String(t || "").matchAll(/\{\s*([^{}]{1,40}?)\s*\}/g)].map((m) => m[1])
  .filter((k) => !(KNOWN_BY[src] || []).includes(k.toLowerCase().replace(/\s+/g, " ")) && !/^today\b/i.test(k)
    && !/^opt out link$/i.test(k.replace(/\s+/g, " ").trim()));
const sampleVals = (phone) => ({
  "first name": "Sarah", "full name": "Sarah Smith", treatment: "anti-wrinkle treatment", "main treatment": "anti-wrinkle treatment",
  months: "5", "due date": dayText(new Date(Date.now() - 20 * 864e5).toISOString()),
  "last visit": dayText(new Date(Date.now() - 200 * 864e5).toISOString()), "last seen with": "Dr Teh",
  "next appointment": "", interest: "anti-wrinkle treatment", "clinic phone": phone || "08 9000 0000",
});

/* ---------- The campaign ---------- */
export function cleanAud(a) {
  a = a || {};
  const list = cleanList(a.list);
  const pick = cleanPick(a.pick);
  // A Concierge list, an email follow-up, or one of the usual sources (drafts made before sources were added: Recall)
  const source = a.source === "pick" ? (pick.ids.length ? "pick" : "patients")
    : a.source === "list" ? (list.campaignId ? "list" : "patients")
    : SOURCES.some(([k]) => k === a.source) ? a.source : "recall";
  const d = a.due || {};
  const q = a.quiet || {};
  const pt = a.patients || {};
  const pr = a.prospects || {};
  const stages = [...new Set((Array.isArray(pr.stages) ? pr.stages : []).filter((s) => PROS_STAGES.some(([k]) => k === s)))];
  const years = Number(pt.years);
  return {
    source,
    list,
    pick,
    cats: [...new Set((Array.isArray(a.cats) ? a.cats : []).map(String))].slice(0, 20),
    // Several can be ticked; none ticked = any. Older drafts kept one of each.
    dues: [...new Set(Array.isArray(a.dues) ? a.dues.map(String) : d.mode && d.mode !== "any" ? [String(d.mode)] : [])]
      .filter((k) => DUE.some(([x]) => x === k)),
    due: { from: isDay(d.from) ? d.from : "", to: isDay(d.to) ? d.to : "" },
    later: a.later === true,
    whos: [...new Set(Array.isArray(a.whos) ? a.whos.map(String) : a.who && a.who !== "any" ? [String(a.who)] : [])].slice(0, 40),
    whoNames: (Array.isArray(a.whoNames) ? a.whoNames.map(String) : a.whoName ? [String(a.whoName)] : []).slice(0, 40),
    spends: [...new Set(Array.isArray(a.spends) ? a.spends.map(String)
      : a.spend === "pg" ? ["platinum", "gold"] : a.spend ? [String(a.spend)] : [])].filter((k) => SPEND.some(([x]) => x === k)),
    tags: [...new Set(Array.isArray(a.tags) ? a.tags.map(String) : a.tag ? [String(a.tag)] : [])].slice(0, 20),
    tagNames: (Array.isArray(a.tagNames) ? a.tagNames.map(String) : a.tagName ? [String(a.tagName)] : []).slice(0, 20),
    skipAppt: a.skipAppt === undefined ? source === "recall" : a.skipAppt === true,
    skipFlow: a.skipFlow !== false,
    quiet: { on: q.on !== false, n: Math.max(1, Math.min(365, Math.floor(Number(q.n) || 30))),
      unit: UNITS.some(([k]) => k === q.unit) ? q.unit : "days" },
    exclude: (Array.isArray(a.exclude) ? a.exclude : []).filter((x) => x && x.m).slice(0, 500)
      .map((x) => ({ m: String(x.m), n: String(x.n || "").slice(0, 120) })),
    patients: {
      years: YEARS.some(([y]) => y === years) ? years : 2,
      rules: cleanGroup(pt.rules || blankGroup()),
    },
    prospects: {
      stages: stages.length ? stages : PROS_DEFAULT.slice(),
      sources: [...new Set((Array.isArray(pr.sources) ? pr.sources : []).map(String))].slice(0, 12),
      interest: String(pr.interest || "").slice(0, 60),
      from: isDay(pr.from) ? pr.from : "", to: isDay(pr.to) ? pr.to : "",
      who: String(pr.who || "any"), whoName: String(pr.whoName || ""),
      skipWasPatient: pr.skipWasPatient !== false,
      older: pr.older === true,
    },
  };
}
const cleanPace = (p) => {
  const n = Math.floor(Number(p && p.n) || 0);
  const mins = Number(p && p.mins) || 0;
  return n >= 10 && n <= 100 && PACE_MINS.some(([m]) => m === mins) ? { n, mins } : { ...PACE_DEFAULT };
};

export function normSms(snap) {
  const x = snap.data() || {};
  const st = x.stats && typeof x.stats === "object" ? x.stats : {};
  const num = (v) => Number(v) || 0;
  return {
    id: snap.id, channel: "sms", name: String(x.name || "Untitled campaign"),
    status: STATUS[x.status] ? String(x.status) : "draft",
    text: String(x.text || ""), audience: cleanAud(x.audience), pace: cleanPace(x.pace), weekdaysOnly: x.weekdaysOnly === true,
    sendAtMs: num(x.sendAtMs), total: num(x.total), sent: num(x.sent), skipped: num(x.skipped), failed: num(x.failed),
    stats: { delivered: num(st.delivered), undelivered: num(st.undelivered), pending: num(st.pending), replied: num(st.replied),
      yes: num(st.yes), other: num(st.other), optedOut: num(st.optedOut), booked: num(st.booked),
      clicked: num(st.clicked), clicksTotal: num(st.clicksTotal), clickedBooked: num(st.clickedBooked), tallyAt: String(st.tallyAt || "") },
    buildStats: x.buildStats && typeof x.buildStats === "object" ? x.buildStats : null,
    paceChanges: Array.isArray(x.paceChanges) ? x.paceChanges : [],
    waiting: String(x.waiting || ""), lastError: String(x.lastError || ""), note: String(x.note || ""),
    startedAt: toDate(x.startedAt), finishedAt: toDate(x.finishedAt), updatedAt: toDate(x.updatedAt),
    createdBy: String(x.createdBy || ""), scheduledBy: String(x.scheduledBy || ""),
  };
}

// New campaigns start with Patients
export async function createSmsCampaign(base, staff) {
  const uid = me();
  const ref = await addDoc(collection(db, COL), {
    name: String(base.name || "").replace(/\s+/g, " ").trim().slice(0, 120) || "Untitled campaign",
    status: "draft", channel: "sms", text: String(base.text || "").slice(0, MAX_TEXT),
    audience: cleanAud(base.audience || { source: "patients" }), pace: cleanPace(base.pace), weekdaysOnly: base.weekdaysOnly === true,
    createdAt: serverTimestamp(), createdBy: whoOf(staff), createdByUid: uid,
    updatedAt: serverTimestamp(), updatedBy: whoOf(staff), updatedByUid: uid,
  });
  return ref.id;
}

async function saveSms(c, staff) {
  await updateDoc(doc(db, COL, c.id), {
    name: String(c.name || "").replace(/\s+/g, " ").trim().slice(0, 120) || "Untitled campaign",
    text: String(c.text || "").slice(0, MAX_TEXT), audience: cleanAud(c.audience), pace: cleanPace(c.pace),
    weekdaysOnly: c.weekdaysOnly === true,
    updatedAt: serverTimestamp(), updatedBy: whoOf(staff), updatedByUid: me(),
  });
}

export function smsAudText(a) {
  const quiet = a.quiet.on ? `not texted in ${a.quiet.n} ${a.quiet.n === 1 ? a.quiet.unit.replace(/s$/, "") : a.quiet.unit}` : "";
  if (a.source === "pick") {
    const bits = [smsPickText(a.pick)];
    if (a.skipAppt) bits.push("no appointment booked");
    if (quiet) bits.push(quiet);
    return `Concierge list · ${bits.join(" · ")}`;
  }
  if (a.source === "list") {
    const bits = [smsListText(a.list)];
    if (a.patients.rules.rules.length) bits.push(describeGroup(a.patients.rules));
    if (a.skipAppt) bits.push("no appointment booked");
    if (quiet) bits.push(quiet);
    return `Email follow-up · ${bits.join(" · ")}`;
  }
  if (a.source === "patients") {
    const y = a.patients.years;
    const bits = [y ? `visited in the last ${y === 1 ? "year" : `${y} years`}` : "everyone"];
    if (a.patients.rules.rules.length) bits.push(describeGroup(a.patients.rules));
    if (a.skipAppt) bits.push("no appointment booked");
    if (quiet) bits.push(quiet);
    return `Patients · ${bits.join(" · ")}`;
  }
  if (a.source === "prospects") {
    const p = a.prospects;
    const same = p.stages.length === PROS_DEFAULT.length && PROS_DEFAULT.every((s) => p.stages.includes(s));
    const bits = [same ? "every open stage" : p.stages.map((s) => (PROS_STAGES.find(([k]) => k === s) || ["", s])[1]).join(", ")];
    if (p.sources.length) bits.push(p.sources.join(", "));
    if (p.interest) bits.push(`interested in “${p.interest}”`);
    if (p.from || p.to) bits.push(`enquired ${[p.from && dayText(p.from), p.to && dayText(p.to)].filter(Boolean).join(" to ")}`);
    if (p.who === "none") bits.push("not given to anyone");
    else if (p.who !== "any") bits.push(`given to ${p.whoName || "someone"}`);
    if (!p.skipWasPatient) bits.push("including past patients");
    if (p.older) bits.push("including older enquiries");
    if (quiet) bits.push(quiet);
    return `Prospects · ${bits.join(" · ")}`;
  }
  const nameOf = (list, k) => (list.find(([x]) => x === k) || ["", k])[1];
  const bits = [a.cats.length ? a.cats.join(", ") : "every recalled treatment"];
  if (a.dues.length) {
    bits.push(a.dues.map((k) => (k === "dates"
      ? `due ${[a.due.from && dayText(a.due.from), a.due.to && dayText(a.due.to)].filter(Boolean).join(" to ") || "between dates"}`
      : nameOf(DUE, k).toLowerCase())).join(" or "));
  }
  if (a.whos.length) bits.push(`given to ${a.whoNames.length === a.whos.length ? a.whoNames.join(" or ") : `${a.whos.length} people`}`);
  if (a.spends.length) bits.push(`spend: ${a.spends.map((k) => nameOf(SPEND, k)).join(" or ")}`);
  if (a.tags.length) bits.push(`tag: ${a.tagNames.length === a.tags.length ? a.tagNames.join(" or ") : `${a.tags.length} tags`}`);
  if (quiet) bits.push(quiet);
  if (a.later) bits.push("including call-backs");
  if (!a.skipAppt) bits.push("including people with a booking");
  return `Recall · ${bits.join(" · ")}`;
}

function outText(s, leftOut) {
  return OUT.filter(([k]) => (k === "leftOut" ? leftOut : s[k])).map(([k, l]) => `${n0(k === "leftOut" ? leftOut : s[k])} ${l}`).join(" · ");
}

/* ===================== A draft ===================== */

export function mountSmsDraft(page, c, staff) {
  const root = document.createElement("div");
  page.replaceChildren(root);
  let opts = null;
  let sample = null;
  let timer = 0;
  let dirty = false;
  let saving = null;
  let lastCount = null;
  let showWho = false;
  let optBusy = false;     // saving the opt-out line
  let optServer = false;   // Apps Script sent the line, so it can be changed
  let whoQ = "";
  let whoShown = 100;
  let testTo = "";
  try { testTo = localStorage.getItem("mkt.smsTestTo") || ""; } catch { /* private mode */ }
  const src = () => c.audience.source;
  const stepHead = (key, title) => `<div class="mc-step-h"><span class="mc-tick" data-tick="${key}" aria-hidden="true"></span>
    <div><h4>${title}</h4><small class="muted" data-sum="${key}"></small></div></div>`;
  const opt = (list, cur) => list.map(([k, l]) => `<option value="${esc(String(k))}"${String(k) === String(cur) ? " selected" : ""}>${esc(l)}</option>`).join("");
  const a0 = c.audience;

  root.innerHTML = `
    ${BACK}
    <div class="mc-head">
      <input class="fe-name mc-name" data-role="name" maxlength="120" value="${esc(c.name)}" aria-label="Campaign name" />
      <span class="mc-pill is-sms">SMS</span>
      <span class="fe-state is-saved" data-role="state">All changes saved</span>
      <span class="inv-spacer"></span>
      <button type="button" class="btn-ghost" data-act="dup">Duplicate</button>
      <button type="button" class="btn-ghost" data-act="delete">Delete</button>
    </div>
    <div class="sc-warn" data-role="warn" hidden></div>

    <section class="tb-card mc-step">
      ${stepHead("to", "To")}
      <div class="mc-opts sc-srcs">${srcOptions(a0).map(([k, l, h]) => `<label class="mc-opt">
        <input type="radio" name="sc-src" value="${k}"${a0.source === k ? " checked" : ""} />
        <span><strong>${esc(l)}</strong><small>${esc(h)}</small></span></label>`).join("")}</div>

      <div class="sc-panel" data-src="patients"${["patients", "list", "pick"].includes(a0.source) ? "" : " hidden"}>
        <p class="fe-note" data-role="pt-list" hidden></p>
        <label class="sc-f" data-role="pt-years"><span class="sc-f-l">Last visit</span>
          <select class="fb-select" data-a="patients.years" aria-label="Last visit">${opt(YEARS, a0.patients.years)}</select></label>
        <div class="sc-f" data-role="pt-rules"><span class="sc-f-l">Only patients who match these filters (optional)</span>
          <div class="mc-rules" data-role="rules"><p class="muted">Loading…</p></div></div>
        <small class="fe-note" data-role="pt-rules-note">For example: last visit between two dates, had a service like “laser”, has no appointment booked,
          bought a product, or birthday this month.</small>
        <div class="sc-ticks"><label class="fe-check"><input type="checkbox" data-a="skipAppt" data-role="pt-appt"${a0.skipAppt ? " checked" : ""} />
          Leave out anyone with an appointment booked</label></div>
      </div>
      <div class="sc-panel" data-src="recall" data-role="f-recall"${a0.source === "recall" ? "" : " hidden"}><p class="muted">Loading Recall…</p></div>
      <div class="sc-panel" data-src="prospects" data-role="f-prospects"${a0.source === "prospects" ? "" : " hidden"}><p class="muted">Loading…</p></div>

      <div class="sc-quiet">
        <label class="fe-check"><input type="checkbox" data-a="quiet.on"${a0.quiet.on ? " checked" : ""} /> Not texted in the last</label>
        <input type="number" class="fe-input sc-num" data-a="quiet.n" min="1" max="365" value="${a0.quiet.n}" aria-label="How many" />
        <select class="fb-select" data-a="quiet.unit" aria-label="Days, weeks or months">${opt(UNITS, a0.quiet.unit)}</select>
      </div>
      <small class="fe-note">Counts every text from the portal: Recall, the Recall flow, patient pages, prospects and other SMS campaigns.</small>
      <div class="mc-count"><button type="button" class="lh-btn" data-act="count">Count patients</button><span data-role="count"></span></div>
      <div data-role="excl"></div>
      <div class="mc-who" data-role="who" hidden></div>
      <p class="fe-note" data-role="always"></p>
    </section>

    <section class="tb-card mc-step">
      ${stepHead("msg", "Message")}
      <div class="sc-msg">
        <div>
          <textarea class="fe-input sc-text" data-role="text" rows="5" maxlength="${MAX_TEXT}" aria-label="Text message">${esc(c.text)}</textarea>
          <div class="mb-tags" data-role="fills"></div>
          <small class="fe-note" data-role="len"></small>
          <div class="sc-optline" data-role="optLine">
            <span class="sc-f-l">Opt-out line, added to the end of every text</span>
            <div class="sc-optline-row">
              <input class="fe-input" data-role="optLineIn" maxlength="${STOP_MAX}" value="${esc(stopLine)}" aria-label="Opt-out line" disabled />
              <button type="button" class="lh-btn" data-act="optSave" disabled>Save</button>
              <button type="button" class="lh-btn is-quiet" data-act="optUndo" hidden>Undo</button>
              <button type="button" class="lh-btn is-quiet" data-act="optReset" hidden>Use default</button>
            </div>
            <small class="fe-note" data-role="optLineMsg">Loading…</small>
          </div>
          <p class="fe-note">Anyone who replies STOP is opted out, and the “Opted out of texts” email flow (when it's on) emails
            them the opt-out form. <span data-role="replyNote"></span></p>
          <p class="fe-note" data-role="optNote" hidden></p>
          <div class="sc-test">
            <input class="fe-input" data-role="testTo" inputmode="tel" placeholder="Your mobile" value="${esc(testTo)}" aria-label="Send a test to" />
            <button type="button" class="lh-btn" data-act="test">Send a test</button>
          </div>
        </div>
        <div class="sc-phone"><div class="sc-phone-top" data-role="pvName"></div><div class="sc-bubble" data-role="pv"></div>
          <small class="muted" data-role="pvNote"></small></div>
      </div>
    </section>

    <section class="tb-card mc-step">
      ${stepHead("send", "Send")}
      <div class="mc-opts">
        <label class="mc-opt"><input type="radio" name="sc-when" value="now" checked />
          <span><strong>Send now</strong><small>Starts within 10 minutes, between 8 am and 8 pm</small></span></label>
        <label class="mc-opt"><input type="radio" name="sc-when" value="later" />
          <span><strong>Schedule</strong><small>Choose a day and time</small></span></label>
      </div>
      <input type="datetime-local" class="fe-input mc-at" data-role="at" hidden aria-label="Send on" />
      <div class="lh-field mc-pace"><span class="lh-label">Send in batches</span>
        <div class="mc-pace-row">
          <input type="number" class="fe-input" data-role="pace-n" min="10" max="100" step="5" inputmode="numeric" value="${c.pace.n}" aria-label="Texts in each batch" />
          <span>texts every</span>
          <select class="fb-select" data-role="pace-mins" aria-label="How often">${opt(PACE_MINS, c.pace.mins)}</select>
        </div>
        <small class="fe-note" data-role="pace-note"></small></div>
      <label class="fe-check"><input type="checkbox" data-role="weekdays"${c.weekdaysOnly ? " checked" : ""} /> Weekdays only</label>
      <p class="fe-note">Texts only go out between 8 am and 8 pm Perth time. Anything left at 8 pm carries on at 8 am.</p>
      <div data-role="checks"></div>
      <div class="lh-actions"><button type="button" class="btn-primary" data-act="schedule">Send now</button></div>
    </section>`;

  const $ = (r) => root.querySelector(`[data-role="${r}"]`);
  const later = () => root.querySelector('input[name="sc-when"]:checked').value === "later";

  /* ---------- Saving ---------- */
  const stateEl = $("state");
  const setState = (s, msg = "") => {
    stateEl.className = `fe-state is-${s}`;
    stateEl.textContent = s === "saving" ? "Saving…" : s === "dirty" ? "Unsaved changes" : s === "error" ? msg : "All changes saved";
  };
  async function save() {
    clearTimeout(timer);
    if (saving) await saving;
    if (!dirty) return true;
    dirty = false;
    setState("saving");
    saving = saveSms(c, staff)
      .then(() => { setState(dirty ? "dirty" : "saved"); return true; })
      .catch((err) => {
        console.error("Save SMS campaign failed:", err);
        dirty = true;
        setState("error", err && err.code === "permission-denied" ? "Not saved: no access" : "Not saved. Check your connection.");
        return false;
      })
      .finally(() => { saving = null; });
    return saving;
  }
  const touch = () => { dirty = true; setState("dirty"); clearTimeout(timer); timer = setTimeout(save, 900); refresh(); };

  /* ---------- Who it goes to ---------- */
  function drawSource() {
    const s = src();
    // A follow-up uses the Patients panel without "Last visit": its people come from the email campaign
    // A follow-up or a Concierge list uses the Patients panel without "Last visit": its people are already chosen
    const panel = s === "list" || s === "pick" ? "patients" : s;
    root.querySelectorAll(".sc-panel").forEach((p) => { p.hidden = p.dataset.src !== panel; });
    $("pt-years").hidden = s !== "patients";
    $("pt-rules").hidden = s === "pick";
    $("pt-rules-note").hidden = s === "pick";
    const ln = $("pt-list");
    ln.hidden = s !== "list" && s !== "pick";
    if (s === "list") {
      ln.innerHTML = `<strong>${esc(smsListText(c.audience.list))}</strong>. Worked out again when it starts sending, ` +
        "from that email campaign's latest results.";
    }
    if (s === "pick") {
      const p = c.audience.pick;
      ln.innerHTML = `<strong>${esc(smsPickText(p))}</strong>${p.by ? `, made by ${esc(p.by)}` : ""}${p.at ? ` on ${esc(dayText(p.at))}` : ""}. ` +
        "Only these patients get it." + (p.noRecord ? ` ${n0(p.noRecord)} ${p.noRecord === 1 ? "person" : "people"} on the list ` +
        "had no patient record, so they can't be texted." : "");
    }
    
    $("pt-appt").checked = c.audience.skipAppt;
    $("fills").innerHTML = `<small class="muted">Insert:</small>${FILLS_BY[s].map(([t, h]) =>
      `<button type="button" class="ch-chip" data-fill="${esc(t)}" title="${esc(h)}">${esc(t)}</button>`).join("")}`;
    $("text").placeholder = PLACEHOLDER[s];
    $("replyNote").textContent = REPLY_NOTE[s];
    $("always").textContent = `${ALWAYS[s]} The list is made again when it starts sending, so anyone who books or opts out before then is left out.`;
    root.querySelector('[data-act="count"]').textContent = s === "prospects" ? "Count prospects" : "Count patients";
  }

  // A row of tick-chips: tick as many as you like; the first chip ("All" / "Any") clears the row
  const chips = (key, list, allLabel) => {
    const on = c.audience[key];
    return `<div class="sc-chips">
      <button type="button" class="rc-chip${!on.length ? " is-on" : ""}" data-multi="${key}" data-mv="">${esc(allLabel)}</button>
      ${list.map(([k, l]) => `<button type="button" class="rc-chip${on.includes(k) ? " is-on" : ""}" data-multi="${key}" data-mv="${esc(k)}">${esc(l)}</button>`).join("")}
    </div>`;
  };

  /* ---------- Recall filters: compact dropdowns of tick boxes ---------- */
  // Ticking "Any" clears the others; ticking an option unticks "Any"
  const DD = {
    cats: { label: "Treatments", any: "All treatments", list: () => opts.categories.map((x) => [x.key, x.key]) },
    dues: { label: "Due", any: "Any time", list: () => DUE },
    whos: { label: "Given to", any: "Anyone",
      list: () => [["none", "Nobody yet"], ...opts.staff.filter((s) => s.team).map((s) => [s.id, s.name])],
      more: () => opts.staff.filter((s) => !s.team).map((s) => [s.id, s.name]), moreLabel: "Not in the recall team" },
    spends: { label: "Spend", any: "Any spend", list: () => SPEND },
    tags: { label: "Tag", any: "Any tag", list: () => [["none", "No tag"], ...opts.tags.map((t) => [t.id, t.label])] },
  };
  const ddAll = (key) => [...DD[key].list(), ...(DD[key].more ? DD[key].more() : [])];
  const ddText = (key) => {
    const on = c.audience[key];
    if (!on.length) return DD[key].any;
    const names = on.map((k) => (ddAll(key).find(([x]) => x === k) || ["", k])[1]);
    return names.length <= 2 ? names.join(", ") : `${names.length} selected`;
  };
  const ddHtml = (key) => {
    const d = DD[key];
    const on = c.audience[key];
    const box = ([k, l]) => `<label class="sc-dd-opt"><input type="checkbox" data-dd="${key}" value="${esc(k)}"${on.includes(k) ? " checked" : ""} /> ${esc(l)}</label>`;
    const more = d.more ? d.more() : [];
    return `<details class="sc-dd${on.length ? " is-set" : ""}" data-ddkey="${key}">
      <summary><small>${esc(d.label)}</small><span data-ddtext="${key}">${esc(ddText(key))}</span></summary>
      <div class="sc-dd-menu">
        <label class="sc-dd-opt is-any"><input type="checkbox" data-dd="${key}" value=""${!on.length ? " checked" : ""} /> ${esc(d.any)}</label>
        ${d.list().map(box).join("")}
        ${more.length ? `<div class="sc-dd-h">${esc(d.moreLabel)}</div>${more.map(box).join("")}` : ""}
        ${key === "dues" ? `<div class="sc-dd-dates" data-role="due-dates"${on.includes("dates") ? "" : " hidden"}>
          <input type="date" class="fe-input" data-a="due.from" value="${esc(c.audience.due.from)}" aria-label="Due from" /><span>to</span>
          <input type="date" class="fe-input" data-a="due.to" value="${esc(c.audience.due.to)}" aria-label="Due to" /></div>` : ""}
      </div>
    </details>`;
  };

  function drawRecall() {
    if (!opts) return;
    const a = c.audience;
    $("f-recall").innerHTML = `
      <div class="sc-dds">${["cats", "dues", "whos", "spends", "tags"].map(ddHtml).join("")}</div>
      <details class="sc-more"><summary>More options</summary>
        <div class="sc-ticks">
          <label class="fe-check"><input type="checkbox" data-a="skipAppt"${a.skipAppt ? " checked" : ""} /> Leave out anyone with an appointment booked</label>
          <label class="fe-check"><input type="checkbox" data-a="skipFlow"${a.skipFlow ? " checked" : ""} /> Leave out anyone the Recall flow is texting</label>
          <label class="fe-check"><input type="checkbox" data-a="later"${a.later ? " checked" : ""} /> Include call-backs and paused recalls</label>
        </div>
      </details>`;
  }
  
  function drawProspects() {
    if (!opts) return;
    const p = c.audience.prospects;
    const sources = opts.prosSources || PROS_SOURCES;
    $("f-prospects").innerHTML = `
      <div class="sc-f"><span class="sc-f-l">Stage</span><div class="sc-chips">
        ${PROS_STAGES.map(([k, l]) => `<button type="button" class="rc-chip${p.stages.includes(k) ? " is-on" : ""}" data-pstage="${k}">${esc(l)}</button>`).join("")}
      </div><small class="fe-note">Lost prospects are always left out.</small></div>
      <div class="sc-f"><span class="sc-f-l">How they found us</span><div class="sc-chips">
        <button type="button" class="rc-chip${!p.sources.length ? " is-on" : ""}" data-psrc="">Any</button>
        ${sources.map((s) => `<button type="button" class="rc-chip${p.sources.includes(s) ? " is-on" : ""}" data-psrc="${esc(s)}">${esc(s)}</button>`).join("")}
      </div></div>
      <div class="sc-grid">
        <label class="sc-f"><span class="sc-f-l">Interested in</span>
          <input class="fe-input" data-a="prospects.interest" maxlength="60" placeholder="e.g. laser" value="${esc(p.interest)}" /></label>
        <div class="sc-f"><span class="sc-f-l">Enquired</span><span class="sc-dates">
          <input type="date" class="fe-input" data-a="prospects.from" value="${esc(p.from)}" aria-label="Enquired from" /><span>to</span>
          <input type="date" class="fe-input" data-a="prospects.to" value="${esc(p.to)}" aria-label="Enquired to" /></span></div>
        <label class="sc-f"><span class="sc-f-l">Given to</span>
          <select class="fb-select" data-a="prospects.who">${opt([["any", "Anyone"], ["none", "Nobody yet"],
            ...opts.staff.map((s) => [s.id, s.name])], p.who)}</select></label>
      </div>
      <div class="sc-ticks">
        <label class="fe-check"><input type="checkbox" data-a="prospects.skipWasPatient"${p.skipWasPatient ? " checked" : ""} />
          Leave out people who were patients before they enquired</label>
        <label class="fe-check"><input type="checkbox" data-a="prospects.older"${p.older ? " checked" : ""} />
          Include older enquiries (more than 90 days ago)</label>
      </div>`;
  }
  const drawFilters = () => { drawRecall(); drawProspects(); };

  // The rule builder is made once and kept (its own changes come back through onChange)
  loadProductNames().catch(() => []).then((names) => {
    if (!root.isConnected) return;
    mountRuleBuilder($("rules"), c.audience.patients.rules, {
      names, only: RULE_FIELDS,
      empty: src() === "list" ? "No filters: everyone on the list." : "No filters: everyone who visited in that time.",
      onChange: () => audChanged(false),
    });
  });

  const exSet = () => new Set(c.audience.exclude.map((x) => x.m));
  const people = () => (lastCount && Array.isArray(lastCount.people) ? lastCount.people : null);
  const leftOutOf = () => { const p = people(); if (!p) return 0; const s = exSet(); return p.filter((x) => s.has(x.m)).length; };
  const sendCount = () => (lastCount ? Math.max(0, Number(lastCount.count || 0) - leftOutOf()) : 0);
  const vals = () => ({ ...(sample || sampleVals(opts && opts.phone)) });
  // Counted as it's sent: each link shortened to 35 characters
  const textParts = () => smsLength(withStop(asSent(fill(c.text, vals())), currentLine())).parts;

  function drawCount() {
    const out = $("count");
    if (lastCount) {
      const s = lastCount.stats || {};
      const rest = outText(s, leftOutOf());
      const parts = textParts();
      const what = { patients: "patients match", recall: "on Recall match", prospects: "prospects match", list: "on the list", pick: "on the list" }[src()];
      out.innerHTML = `<strong>${n0(s.matched)} ${what}</strong>${rest ? ` · ${esc(rest)}` : ""} →
        <strong class="sc-will">${n0(sendCount())} will get it</strong>
        <button type="button" class="lh-btn is-quiet" data-act="who">${showWho ? "Hide the list" : "See who"}</button>
        ${lastCount.partial ? `<small class="muted mc-excl">Checked ${n0(lastCount.checked)} of ${n0(lastCount.total)} patients against the
          filters so far, so there may be more. The full list is worked out when it sends.</small>` : ""}
        <small class="muted mc-excl">About ${n0(sendCount() * parts)} texts from your Textmagic credit (${parts} per person).</small>`;
    } else {
      out.textContent = "";
    }
    const ex = c.audience.exclude;
    $("excl").innerHTML = ex.length && !showWho
      ? `<p class="mc-exnote">${n0(ex.length)} ${ex.length === 1 ? "person" : "people"} left out by you · <button type="button" class="lh-btn is-quiet" data-act="who">Manage</button></p>` : "";
    drawWho();
  }

  const personHtml = (x, out) => `<li class="mc-person${out ? " is-out" : ""}">
    <span class="mc-person-main"><strong>${esc(x.n || "Unknown")}</strong>
      <small>${esc([mobileText(x.m), infoOf(x)].filter(Boolean).join(" · "))}</small></span>
    <button type="button" class="lh-btn${out ? "" : " is-quiet"}" data-${out ? "incl" : "excl"}="${esc(x.m)}">${out ? "Include again" : "Leave out"}</button></li>`;

  function drawWho() {
    const box = $("who");
    box.hidden = !showWho;
    if (!showWho) { box.innerHTML = ""; return; }
    if (!box.querySelector('[data-role="who-q"]')) {
      box.innerHTML = `<div class="mc-who-head">
          <input type="search" class="fe-input" data-role="who-q" placeholder="Find someone by name or mobile" aria-label="Find someone" value="${esc(whoQ)}" />
          <button type="button" class="lh-btn is-quiet" data-act="who">Close</button></div>
        <div data-role="who-list"></div>`;
    }
    drawWhoList();
  }
  function drawWhoList() {
    const list = $("who").querySelector('[data-role="who-list"]');
    if (!list) return;
    const q = whoQ.trim().toLowerCase();
    const qd = q.replace(/\D/g, "");
    const hit = (x) => !q || String(x.n || "").toLowerCase().includes(q) || (qd.length >= 3 && String(x.m).includes(qd));
    const s = exSet();
    const out = c.audience.exclude.filter(hit);
    const p = people();
    const rows = p ? p.filter((x) => !s.has(x.m) && hit(x)) : [];
    const more = rows.length - whoShown;
    list.innerHTML = `
      ${out.length ? `<h5 class="mc-who-h">Left out by you (${n0(c.audience.exclude.length)})</h5>
        <ul class="mc-people">${out.map((x) => personHtml(x, true)).join("")}</ul>` : ""}
      ${p ? `<h5 class="mc-who-h">Will get it (${n0(p.length - leftOutOf())}${lastCount.more ? "+" : ""})</h5>
        ${rows.length ? `<ul class="mc-people">${rows.slice(0, whoShown).map((x) => personHtml(x, false)).join("")}</ul>`
          : `<p class="muted">${q ? "Nobody matches that search." : "Nobody left on the list."}</p>`}
        ${more > 0 ? `<button type="button" class="lh-btn is-quiet" data-act="who-more">Show ${n0(Math.min(100, more))} more · ${n0(more)} not shown yet</button>` : ""}
        ${lastCount.more ? `<p class="fe-note">Another ${n0(lastCount.more)} match but aren't listed here.</p>` : ""}`
        : '<p class="fe-note">Press Count to see everyone who matches.</p>'}`;
  }

  function audProblem() {
    const a = c.audience;
    if (a.source === "recall" && a.dues.includes("dates") && !a.due.from && !a.due.to) return "Choose the due dates.";
    if (a.source === "list" && !a.list.campaignId) return "This follow-up has lost its email campaign. Make it again from that campaign.";
    if (a.source === "patients" || a.source === "list") { const p = groupProblem(a.patients.rules, false); if (p) return p; }
    if (a.source === "prospects" && !a.prospects.stages.length) return "Choose at least one stage.";
    return "";
  }

  async function count() {
    const bad = audProblem();
    if (bad) { showToast(bad); return; }
    const btn = root.querySelector('[data-act="count"]');
    const out = $("count");
    btn.disabled = true;
    out.innerHTML = `<span class="muted">Counting…${["patients", "list"].includes(src()) && c.audience.patients.rules.rules.length ? " this can take a few minutes with filters" : ""}</span>`;
    try {
      const res = await callApi({ action: "marketing", op: "smsCount", audience: cleanAud(c.audience) });
      if (res.problem) { out.innerHTML = `<span class="du-warn">${esc(res.problem)}</span>`; return; }
      // An older Apps Script would count other people: a follow-up only counts once the server says it read the list
      // An older Apps Script would count other people: these only count once the server says it read the list
      if ((src() === "list" || src() === "pick") && res.source !== src()) {
        out.innerHTML = '<span class="du-warn">The server hasn\'t been updated for this yet. In Apps Script, deploy a new version.</span>';
        return;
      }
      if (res.source && res.source !== src()) return;   // the source was changed while it counted
      lastCount = res;
      if (res.sample) sample = res.sample;
      whoShown = 100;
      drawCount();
      drawPreview();
      drawPace();
      refresh();
    } catch (err) {
      out.innerHTML = `<span class="du-warn">${esc(errText(err, "Couldn't count. Try again."))}</span>`;
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------- The opt-out line ---------- */
  // What the preview uses: the line being typed, once it's allowed, otherwise the saved line
  function currentLine() {
    const t = cleanStopLine($("optLineIn").value);
    return t && !stopProblem(t) ? t : stopLine;
  }
  const optUnsaved = () => optServer && cleanStopLine($("optLineIn").value) !== stopLine;
  function drawOptLine() {
    const inp = $("optLineIn");
    const msg = $("optLineMsg");
    const bSave = root.querySelector('[data-act="optSave"]');
    const bUndo = root.querySelector('[data-act="optUndo"]');
    const bReset = root.querySelector('[data-act="optReset"]');
    if (!opts || !optServer) {
      inp.disabled = true;
      bSave.disabled = true;
      bUndo.hidden = true;
      bReset.hidden = true;
      if (opts) msg.innerHTML = '<span class="du-warn">To change this line, deploy a new version of Apps Script (Deploy → Manage deployments → Edit → New version).</span>';
      return;
    }
    const t = cleanStopLine(inp.value);
    const changed = t !== stopLine;
    const bad = changed ? stopProblem(t) : "";
    $("optLine").classList.toggle("is-dirty", changed);
    inp.disabled = optBusy;
    bSave.disabled = optBusy || !changed || !!bad;
    bUndo.hidden = !changed;
    bUndo.disabled = optBusy;
    bReset.hidden = changed || stopLine === stopDefault;
    bReset.disabled = optBusy;
    msg.innerHTML = bad ? `<span class="du-warn">${esc(bad)}</span>`
      : changed ? `<span class="du-warn">Not saved yet.</span> The preview shows the new line. ${t.length} of ${STOP_MAX} characters.`
      : "Used on every text from the portal: SMS campaigns, Recall, the Recall flow and email-flow texts." +
        (stopLine === stopDefault ? "" : ` The default is “${esc(stopDefault)}”.`);
  }
  const lineChanged = () => { drawOptLine(); drawPreview(); if (lastCount) drawCount(); refresh(); };
  async function saveOptLine(reset) {
    const t = cleanStopLine($("optLineIn").value);
    if (!reset) {
      const bad = stopProblem(t);
      if (bad) { showToast(bad); return; }
      if (t === stopLine) return;
    }
    const next = reset ? stopDefault : t;
    const ok = await confirmDialog({
      title: reset ? "Go back to the default opt-out line?" : "Change the opt-out line?",
      message: `Every text from the portal will end with “${next}”: SMS campaigns, Recall, the Recall flow and email-flow texts. ` +
        "Campaigns already sending use it from their next batch. Texts already sent don't change.",
      confirmLabel: reset ? "Use default" : "Change it", tone: "primary",
    });
    if (!ok) return;
    optBusy = true;
    drawOptLine();
    try {
      const res = await callApi(reset ? { action: "marketing", op: "smsOptLineSet", reset: true }
        : { action: "marketing", op: "smsOptLineSet", line: t });
      if (res.problem) { showToast(res.problem); return; }
      stopLine = cleanStopLine(res.line || next);
      $("optLineIn").value = stopLine;
      showToast("Opt-out line saved");
    } catch (err) {
      showToast(errText(err, "Couldn't save the opt-out line. Try again."));
    } finally {
      optBusy = false;
      lineChanged();
    }
  }

  /* ---------- The message ---------- */
  function drawPreview() {
    const v = vals();
    const full = withStop(asSent(fill(c.text, v)), currentLine());
    $("pv").textContent = c.text.trim() ? full : "Your message appears here.";
    $("pvName").textContent = v["full name"] || "";
    $("pvNote").textContent = sample ? "As the first person on the list gets it. Each person gets their own details and links."
      : "An example. Press Count to see it for a real person.";
    const L = smsLength(full);
    const bad = unknownTags(c.text, src());
    const n = smsLinks(c.text).length;
    $("len").innerHTML = `${n0(L.len)} characters · ${L.parts} text${L.parts === 1 ? "" : "s"} each (names vary a little)` +
      (n ? ` · ${n} link${n === 1 ? "" : "s"}, 35 characters each` : "") +
      (L.uni ? ` · <span class="du-warn">${esc(L.odd.slice(0, 5).join(" "))} ${L.odd.length === 1 ? "isn't" : "aren't"} a standard text
        character, so each text holds 70 characters, not 160. Straight quotes ' " are fine.</span>` : "") +
      (bad.length ? ` · <span class="du-warn">{${esc(bad.join("}, {"))}} can't be filled in for this list</span>` : "");
    const note = $("optNote");
    const old = OPT_RE.test(c.text);
    const bare = bareLink(c.text);
    note.hidden = !(n || old || bare);
    if (!note.hidden) {
      note.innerHTML = [
        old ? '<span class="du-warn">Take out {Opt out link}. Texts don\'t carry an opt-out link any more: replying STOP opts them out, and the “Opted out of texts” email flow sends them the form.</span>' : "",
        n > MAX_LINKS ? `<span class="du-warn">Up to ${MAX_LINKS} links in a text.</span>` : "",
        n ? "Each link becomes a short go.dermedica.com.au link of its own for each person, so Results shows who clicked, and who clicked then booked. Clicks on test texts aren't counted." : "",
        bare ? '<span class="du-warn">Start links with https:// (for example https://dermedica.com.au/…), so they\'re shortened and tracked.</span>' : "",
      ].filter(Boolean).join(" ");
    }
  }
  async function sendTest() {
    const to = $("testTo").value.trim();
    if (!to) { showToast("Type your mobile number first."); return; }
    if (optUnsaved()) { showToast("Save the opt-out line first, or press Undo, so the test uses it."); return; }
    try { localStorage.setItem("mkt.smsTestTo", to); } catch { /* private mode */ }
    const btn = root.querySelector('[data-act="test"]');
    btn.disabled = true;
    try {
      const res = await callApi({ action: "marketing", op: "smsTest", to, text: c.text, vals: vals() });
      if (res.problem) { showToast(res.problem); return; }
      showToast(`Test sent to ${to}`);
    } catch (err) { showToast(errText(err, "Couldn't send the test.")); }
    finally { btn.disabled = false; }
  }

  /* ---------- Sending ---------- */
  function drawPace() {
    const perHour = Math.round((c.pace.n * 60) / c.pace.mins);
    const will = lastCount ? sendCount() : 0;
    const hrs = will ? Math.ceil(will / perHour) : 0;
    $("pace-note").textContent = `About ${n0(perHour)} texts an hour.` +
      (will ? ` ${n0(will)} people take about ${hrs <= 1 ? "an hour" : `${hrs} hours`} of sending${hrs > 12 ? `, over about ${Math.ceil(hrs / 12)} days` : ""}.` : "") +
      " Smaller batches mean replies come in at a pace the team can call back.";
  }

  function problems() {
    const out = [];
    const t = c.text.trim();
    if (opts && !opts.ready) out.push("Textmagic isn't set up yet. Add the Textmagic details in Apps Script → Script Properties.");
    if (opts && !opts.canSend) out.push('You can\'t send texts. Ask an admin to tick "Text patients from their page" for you in Staff.');
    const bad = audProblem();
    if (bad) out.push(`To: ${bad.replace(/\.$/, "")}.`);
    // A follow-up is only sent once a count shows the server read the email campaign's list
    else if ((src() === "list" || src() === "pick") && !(lastCount && lastCount.source === src())) {
      out.push("To: press Count patients to check the list before it's sent.");
    }
    if (t.length < 10) out.push("Message: write the message.");
    else if (!/dermedica/i.test(t)) out.push("Message: say it's from Dermedica. Every marketing text has to say who sent it.");
    if (OPT_RE.test(t)) out.push("Message: take out {Opt out link}. Replying STOP opts them out, and the Opted out of texts email flow sends the form.");
    if (smsLinks(t).length > MAX_LINKS) out.push(`Message: up to ${MAX_LINKS} links in a text.`);
    if (optUnsaved()) out.push("Message: save the new opt-out line, or press Undo.");
    const tags = unknownTags(t, src());
    if (tags.length) out.push(`Message: {${tags.join("}, {")}} can't be filled in for this list.`);
    return out;
  }

  function refresh() {
    const p = problems();
    const done = { to: !p.some((x) => x.startsWith("To")), msg: !p.some((x) => x.startsWith("Message")), send: !p.length };
    Object.keys(done).forEach((k) => { const el = root.querySelector(`[data-tick="${k}"]`); if (el) el.classList.toggle("is-done", done[k]); });
    const sum = (k, v) => { const el = root.querySelector(`[data-sum="${k}"]`); if (el) el.textContent = v; };
    sum("to", smsAudText(c.audience) + (lastCount ? ` · ${n0(sendCount())} people` : ""));
    sum("msg", c.text.trim() ? c.text.trim().slice(0, 90) + (c.text.trim().length > 90 ? "…" : "") : "No message yet");
    sum("send", `${later() ? "Scheduled" : "Now"} · ${c.pace.n} every ${minsText(c.pace.mins)}${c.weekdaysOnly ? " · weekdays only" : ""}`);
    $("checks").innerHTML = p.length
      ? `<div class="mb-checks"><strong>Before sending</strong><ul>${p.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`
      : `<div class="mb-checks is-ok">Ready to send${lastCount ? ` to ${n0(sendCount())} people` : ""}. Send yourself a test first.</div>`;
    const warn = $("warn");
    warn.hidden = !(opts && !opts.ready);
    if (!warn.hidden) warn.textContent = "Textmagic isn't set up, so texts can't be sent yet. You can still build the campaign.";
  }

  async function schedule() {
    const p = problems();
    if (p.length) { showToast(p[0]); return; }
    let sendAt = "";
    if (later()) {
      const ms = $("at").value ? new Date($("at").value).getTime() : NaN;
      if (!(ms > Date.now() + 5 * 60000)) { showToast("Choose a time at least 5 minutes from now."); return; }
      sendAt = new Date(ms).toISOString();
    }
    if (!(await save())) { showToast("The latest changes couldn't be saved. Try again."); return; }
    const howMany = lastCount ? `about ${n0(sendCount())} people${lastCount.partial ? " or more" : ""}` : "everyone who matches when it's time";
    const replies = { patients: "Replies show on their patient page and you're emailed.", recall: "Replies go to the recall team.",
      list: "Replies show on their patient page and you're emailed.",
      pick: "Replies show on their patient page and you're emailed.",
      prospects: "Replies go on the prospect's Timeline and the team is emailed." }[src()];
    const ok = await confirmDialog({
      title: later() ? `Schedule "${c.name}"?` : `Send "${c.name}" now?`,
      message: `It texts ${howMany}, ${later() ? `starting ${when(new Date(sendAt))}` : "starting within 10 minutes"}, ` +
        `${c.pace.n} every ${minsText(c.pace.mins)}, between 8 am and 8 pm${c.weekdaysOnly ? " on weekdays" : ""}. ` +
        `${replies} You can pause or cancel it while it's sending.`,
      confirmLabel: later() ? "Schedule" : "Send now", tone: "primary",
    });
    if (!ok) return;
    const btn = root.querySelector('[data-act="schedule"]');
    btn.disabled = true;
    try {
      const res = await callApi({ action: "marketing", op: "campaignSchedule", campaignId: c.id, now: !later(), sendAt });
      if (res.problem) { showToast(res.problem); btn.disabled = false; return; }
      showToast(later() ? `Scheduled for ${when(new Date(res.sendAt))}` : "Sending starts within 10 minutes");
    } catch (err) {
      showToast(errText(err, "Couldn't schedule it. Try again."));
      btn.disabled = false;
    }
  }

  /* ---------- Events ---------- */
  const setA = (path, v) => {
    const ks = path.split(".");
    let o = c.audience;
    for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]];
    o[ks[ks.length - 1]] = v;
  };
  const audChanged = (redraw) => { lastCount = null; showWho = false; if (redraw) drawFilters(); drawCount(); drawPace(); touch(); };

  root.addEventListener("input", (e) => {
    const el = e.target;
    if (el.closest(".mc-rules")) return;   // the rule builder tells us through onChange
    const r = el.dataset.role;
    if (r === "optLineIn") { lineChanged(); return; }   // saved with its own button, not with the campaign
    if (r === "name") { c.name = el.value; touch(); return; }
    if (r === "text") { c.text = el.value; drawPreview(); if (lastCount) drawCount(); touch(); return; }
    if (r === "who-q") { whoQ = el.value; whoShown = 100; drawWhoList(); return; }
    if (r === "pace-n") {
      const n = Math.round(Number(el.value));
      if (n >= 10 && n <= 100) { c.pace = { ...c.pace, n }; drawPace(); touch(); }
      return;
    }
    if (el.dataset.a === "quiet.n") {
      const n = Math.floor(Number(el.value));
      if (n >= 1 && n <= 365) { c.audience.quiet.n = n; audChanged(false); }
      return;
    }
    if (el.dataset.a === "prospects.interest") { c.audience.prospects.interest = el.value.slice(0, 60); audChanged(false); }
  });
  root.addEventListener("change", (e) => {
    const el = e.target;
    if (el.closest(".mc-rules")) return;
    if (el.dataset.dd !== undefined) {
      const key = el.dataset.dd;
      if (!el.value) c.audience[key] = [];   // "Any" clears the rest
      else {
        const s = new Set(c.audience[key]);
        if (el.checked) s.add(el.value); else s.delete(el.value);
        c.audience[key] = [...s];
      }
      const on = c.audience[key];
      el.closest(".sc-dd-menu").querySelectorAll(`input[data-dd="${key}"]`).forEach((b) => {
        b.checked = b.value ? on.includes(b.value) : !on.length;
      });
      root.querySelector(`[data-ddtext="${key}"]`).textContent = ddText(key);
      root.querySelector(`[data-ddkey="${key}"]`).classList.toggle("is-set", on.length > 0);
      if (key === "dues") $("due-dates").hidden = !on.includes("dates");
      if (key === "whos") {
        c.audience.whoNames = on.map((id) => (id === "none" ? "nobody yet"
          : ((opts && opts.staff.find((x) => x.id === id)) || {}).name || "someone"));
      }
      if (key === "tags") {
        c.audience.tagNames = on.map((id) => (id === "none" ? "no tag"
          : ((opts && opts.tags.find((x) => x.id === id)) || {}).label || "a tag"));
      }
      audChanged(false);
      return;
    }
    if (el.name === "sc-src") {
      c.audience.source = el.value;
      c.audience.skipAppt = el.value === "recall";   // each source starts with its own default
      sample = null;
      drawSource();
      drawFilters();
      drawPreview();
      audChanged(false);
      return;
    }
    const a = el.dataset.a;
    if (a) {
      if (a === "quiet.n") { el.value = c.audience.quiet.n; return; }
      if (a === "prospects.interest") return;   // already saved as it was typed
      let v = el.type === "checkbox" ? el.checked : el.value;
      if (a === "patients.years") v = Number(v) || 0;
      setA(a, v);
      if (a === "who") {
        const s = opts && opts.staff.find((x) => x.id === el.value);
        c.audience.whoName = s ? s.name : "";
      }
      if (a === "prospects.who") {
        const s = opts && opts.staff.find((x) => x.id === el.value);
        c.audience.prospects.whoName = s ? s.name : "";
      }
      if (a === "tag") {
        const t = opts && opts.tags.find((x) => x.id === el.value);
        c.audience.tagName = t ? t.label : "";
      }
      if (a === "skipAppt") $("pt-appt").checked = el.checked;
      audChanged(a === "due.mode" || (a === "skipAppt" && src() === "patients"));
      return;
    }
    const r = el.dataset.role;
    if (r === "pace-mins") { c.pace = { ...c.pace, mins: Number(el.value) }; drawPace(); touch(); return; }
    if (r === "pace-n") {
      if (!(Number(el.value) >= 10 && Number(el.value) <= 100)) showToast("A batch can be 10 to 100 texts.");
      el.value = c.pace.n;
      return;
    }
    if (r === "weekdays") { c.weekdaysOnly = el.checked; touch(); return; }
    if (el.name === "sc-when") {
      $("at").hidden = !later();
      root.querySelector('[data-act="schedule"]').textContent = later() ? "Schedule" : "Send now";
      if (later() && !$("at").value) {
        const d = new Date(Date.now() + 86400000);
        $("at").value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}T10:00`;
      }
      refresh();
    }
  });
  root.addEventListener("mousedown", (e) => { if (e.target.closest("[data-fill]")) e.preventDefault(); });
  root.addEventListener("click", async (e) => {
    if (e.target.closest(".mc-rules")) return;
    const cat = e.target.closest("[data-cat]");
    if (cat) {
      const k = cat.dataset.cat;
      const s = new Set(c.audience.cats);
      if (!k) s.clear(); else if (s.has(k)) s.delete(k); else s.add(k);
      c.audience.cats = [...s];
      audChanged(true);
      return;
    }
    const mc = e.target.closest("[data-multi]");
    if (mc) {
      const key = mc.dataset.multi;
      const v = mc.dataset.mv;
      const s = new Set(c.audience[key]);
      if (!v) s.clear(); else if (s.has(v)) s.delete(v); else s.add(v);
      c.audience[key] = [...s];
      if (key === "whos") {
        c.audience.whoNames = c.audience.whos.map((id) => (id === "none" ? "nobody yet"
          : ((opts && opts.staff.find((x) => x.id === id)) || {}).name || "someone"));
      }
      if (key === "tags") {
        c.audience.tagNames = c.audience.tags.map((id) => (id === "none" ? "no tag"
          : ((opts && opts.tags.find((x) => x.id === id)) || {}).label || "a tag"));
      }
      audChanged(true);
      return;
    }
    const ps = e.target.closest("[data-pstage]");
    if (ps) {
      const k = ps.dataset.pstage;
      const s = new Set(c.audience.prospects.stages);
      if (s.has(k)) {
        if (s.size === 1) { showToast("Keep at least one stage."); return; }
        s.delete(k);
      } else s.add(k);
      c.audience.prospects.stages = PROS_STAGES.map(([x]) => x).filter((x) => s.has(x));
      audChanged(true);
      return;
    }
    const psrc = e.target.closest("[data-psrc]");
    if (psrc) {
      const k = psrc.dataset.psrc;
      const s = new Set(c.audience.prospects.sources);
      if (!k) s.clear(); else if (s.has(k)) s.delete(k); else s.add(k);
      c.audience.prospects.sources = [...s];
      audChanged(true);
      return;
    }
    const fl = e.target.closest("[data-fill]");
    if (fl) {
      const ta = $("text");
      const at = ta.selectionStart ?? ta.value.length;
      ta.value = ta.value.slice(0, at) + fl.dataset.fill + ta.value.slice(ta.selectionEnd ?? at);
      ta.focus();
      ta.setSelectionRange(at + fl.dataset.fill.length, at + fl.dataset.fill.length);
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const exb = e.target.closest("[data-excl]");
    if (exb) {
      if (c.audience.exclude.length >= 500) { showToast("Up to 500 people can be left out. Use a filter instead."); return; }
      const p = (people() || []).find((x) => x.m === exb.dataset.excl);
      if (p) { c.audience.exclude = [...c.audience.exclude, { m: p.m, n: p.n || "" }]; touch(); drawCount(); drawPace(); }
      return;
    }
    const inb = e.target.closest("[data-incl]");
    if (inb) { c.audience.exclude = c.audience.exclude.filter((x) => x.m !== inb.dataset.incl); touch(); drawCount(); drawPace(); return; }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    const a = act.dataset.act;
    if (a === "who") { showWho = !showWho; whoShown = 100; drawCount(); return; }
    if (a === "who-more") { whoShown += 100; drawWhoList(); return; }
    if (a === "count") { count(); return; }
    if (a === "test") { sendTest(); return; }
    if (a === "schedule") { schedule(); return; }
    if (a === "optSave") { saveOptLine(false); return; }
    if (a === "optReset") { saveOptLine(true); return; }
    if (a === "optUndo") { $("optLineIn").value = stopLine; lineChanged(); return; }
    if (a === "dup") {
      try {
        await save();
        const nid = await createSmsCampaign({ ...c, name: `Copy of ${c.name}`.slice(0, 120) }, staff);
        location.hash = `${LIST_HREF}/${encodeURIComponent(nid)}`;
      } catch (err) { showToast(errText(err, "Couldn't duplicate it.")); }
      return;
    }
    if (a === "delete") {
      const ok = await confirmDialog({ title: `Delete "${c.name}"?`, message: "The draft is removed from the list.", confirmLabel: "Delete", tone: "danger" });
      if (!ok) return;
      try {
        clearTimeout(timer);
        dirty = false;
        await updateDoc(doc(db, COL, c.id), { status: "archived", updatedAt: serverTimestamp(), updatedBy: whoOf(staff), updatedByUid: me() });
        location.hash = LIST_HREF;
      } catch (err) { showToast(errText(err, "Couldn't delete it.")); }
    }
  });
  // One dropdown open at a time; a click elsewhere (or Esc) closes them
  root.addEventListener("toggle", (e) => {
    const d = e.target;
    if (!d.matches || !d.matches("details.sc-dd") || !d.open) return;
    root.querySelectorAll("details.sc-dd[open]").forEach((x) => { if (x !== d) x.open = false; });
  }, true);
  const closeDropdowns = (e) => {
    if (!root.isConnected) {
      document.removeEventListener("click", closeDropdowns);
      document.removeEventListener("keydown", closeDropdowns);
      return;
    }
    if (e.type === "keydown" && e.key !== "Escape") return;
    root.querySelectorAll("details.sc-dd[open]").forEach((x) => { if (e.type === "keydown" || !x.contains(e.target)) x.open = false; });
  };
  document.addEventListener("click", closeDropdowns);
  document.addEventListener("keydown", closeDropdowns);
  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.dataset.role === "optLineIn") { e.preventDefault(); saveOptLine(false); }
  });
  callApi({ action: "marketing", op: "smsOptions" })
    .then((r) => {
      if (!root.isConnected) return;
      if (r.problem) throw new Error(r.problem);
      opts = r;
      optServer = typeof r.optOutLine === "string";   // an older Apps Script doesn't send it
      takeStopLine(r);
      stopReady = Promise.resolve(stopLine);
      $("optLineIn").value = stopLine;
      drawOptLine();
      drawFilters();
      drawPreview();
      refresh();
    })
    .catch((err) => {
      if (!root.isConnected) return;
      const msg = `<p class="du-warn">${esc(errText(err, "Couldn't load the options."))}</p>`;
      $("f-recall").innerHTML = msg;
      $("f-prospects").innerHTML = msg;
      $("optLineMsg").textContent = "Couldn't load the opt-out line. Refresh the page.";
    });
  drawSource();
  drawPreview();
  drawPace();
  drawCount();
  refresh();
  return { close() { if (dirty) save(); clearTimeout(timer); } };
}

/* ===================== Scheduled, sending or sent ===================== */

// A send row someone tapped a link on (smsGoRecord_: ck = first click, cks = how many taps)
const clickedRow = (x) => !!x.ck || Number(x.cks) > 0;
const WHO = [
  ["sent", "Sent", (x) => x.st === "sent"],
  ["delivered", "Delivered", (x) => x.dl === "Delivered"],
  ["undelivered", "Not delivered", (x) => x.st === "sent" && x.dl === "Failed"],
  ["failed", "Not sent", (x) => x.st === "failed"],
  ["replied", "Replied", (x) => !!x.rp],
  ["yes", "Wants to book", (x) => !!x.rp && x.rp.kind === "yes"],
  ["clicked", "Clicked", (x) => clickedRow(x)],
  ["clickbooked", "Clicked, then booked", (x) => clickedRow(x) && !!x.bk],
  ["stop", "Opted out", (x) => !!x.out],
  ["booked", "Booked", (x) => !!x.bk],
  ["skipped", "Skipped", (x) => x.st === "skipped"],
  ["queued", "Still to go", (x) => x.st === "queued" || x.st === "sending"],
];

const REPLY_NAME = { yes: "Wants to book", stop: "Replied STOP", other: "Replied" };
const BOOKED_HELP = {
  recall: "Booked counts bookings within 60 days, from the appointment book or booked by phone in Recall.",
  patients: "Booked counts a new appointment within 60 days of the text.",
  prospects: "Booked counts prospects moved to a booked stage within 60 days of the text.",
  list: "Booked counts a new appointment within 60 days of the text.",
  pick: "Booked counts a new appointment within 60 days of the text. Appointments already booked when the list was made don't count.",
};

const statBox = (label, val, help = "") => `<div class="mc-stat"><small>${esc(label)}</small><strong>${val}</strong>${help ? `<em>${esc(help)}</em>` : ""}</div>`;
const statLink = (label, val, help, f) => `<button type="button" class="mc-stat is-link" data-whof="${f}" title="See who">` +
  `<small>${esc(label)}</small><strong>${val}</strong>${help ? `<em>${esc(help)}</em>` : ""}</button>`;

function whoCsv(c, rows) {
  const cell = (v) => { let s = String(v ?? ""); if (/^[=+\-@]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
  const lines = [["Name", "Mobile", "Details", "Sent", "Delivery", "Reply", "Opted out", "Clicked", "Clicks", "Booked", "Note"],
    ...rows.map((x) => [x.n, mobileText(x.m), infoOf(x), shortWhen(x.at),
      x.st === "sent" ? x.dl || "Sent" : x.st, x.rp ? x.rp.text : "", x.out ? "Yes" : "",
      clickedRow(x) ? shortWhen(x.ck) || "Yes" : "", Number(x.cks) || "", x.bk || "", x.why || ""])];
  const blob = new Blob(["\ufeff" + lines.map((l) => l.map(cell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${c.name.replace(/[\\/:*?"<>|]+/g, "-")} - texts.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function mountSmsView(page, c0, staff) {
  const root = document.createElement("div");
  page.replaceChildren(root);
  root.innerHTML = `
    ${BACK}
    <div class="mc-head">
      <div class="mc-title"><h2 data-v="name"></h2><div class="mc-sub" data-v="sub"></div></div>
      <span class="inv-spacer"></span>
      <div class="mc-acts" data-v="acts"></div>
    </div>
    <p class="mc-wait" data-v="wait" hidden></p>
    <section class="tb-card mc-prog" data-v="prog"></section>
    <section class="tb-card mc-report" data-v="report" hidden></section>
    <div class="mc-grid">
      <section class="tb-card"><h4 class="mc-h">Details</h4><dl class="mc-dl" data-v="dl"></dl></section>
      <section class="tb-card"><h4 class="mc-h">The text</h4>
        <div class="sc-phone"><div class="sc-bubble" data-v="text"></div></div>
        <small class="fe-note">Tags like {First name} are filled in, and links shortened, for each person. The opt-out line shown is the current one.</small></section>
    </div>
    <section class="tb-card mc-whobox" data-v="whobox" hidden></section>`;
  const v = (k) => root.querySelector(`[data-v="${k}"]`);
  let c = c0;
  const who = { rows: null, f: "sent", q: "", busy: false, tried: false, shown: 200 };

  /* ---------- Who ---------- */
  async function loadWho() {
    if (who.busy) return;
    who.busy = true;
    who.tried = true;
    try {
      const snap = await getDocs(collection(db, COL, c.id, "sms"));
      who.rows = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.i || 0) - (b.i || 0));
    } catch (err) {
      console.error("SMS recipients failed:", err);
      showToast(errText(err, "Couldn't load who it went to."));
    } finally {
      who.busy = false;
    }
    drawWho();
  }
  function drawWho() {
    const box = v("whobox");
    if (!who.rows) {
      box.innerHTML = `<h4 class="mc-h">Who</h4><button type="button" class="lh-btn" data-act="who-load"${who.busy ? " disabled" : ""}>${who.busy ? "Loading…" : "See who"}</button>`;
      return;
    }
    if (!box.querySelector('[data-role="who-q"]')) {
      box.innerHTML = `<div class="mc-who-top"><h4 class="mc-h">Who</h4><span class="inv-spacer"></span>
          <button type="button" class="lh-btn is-quiet" data-act="who-load">Refresh</button>
          <button type="button" class="lh-btn is-quiet" data-act="who-csv">Download CSV</button></div>
        <div class="pt-tabs mc-filters" data-role="who-f" role="group" aria-label="Show"></div>
        <div class="mc-who-head"><input type="search" class="fe-input" data-role="who-q" placeholder="Find someone by name or mobile" aria-label="Find someone" /></div>
        <div data-role="who-list"></div>`;
    }
    drawWhoList();
  }
  const whoRows = () => {
    const fn = (WHO.find((x) => x[0] === who.f) || WHO[0])[2];
    const q = who.q.trim().toLowerCase();
    const qd = q.replace(/\D/g, "");
    return who.rows.filter((x) => fn(x) && (!q || String(x.n || "").toLowerCase().includes(q) || (qd.length >= 3 && String(x.m).includes(qd))));
  };
  function drawWhoList() {
    const box = v("whobox");
    box.querySelector('[data-role="who-f"]').innerHTML = WHO.map(([k, l, fn]) => {
      const n = who.rows.filter(fn).length;
      return n || k === "sent" ? `<button type="button" data-whof="${k}" class="${who.f === k ? "active" : ""}">${esc(l)} <em>${n0(n)}</em></button>` : "";
    }).join("");
    const rows = whoRows();
    const dash = '<span class="muted">–</span>';
    const delivery = (x) => (x.st === "failed" ? '<span class="mc-pill is-cancel">Not sent</span>'
      : x.st === "skipped" ? '<span class="mc-pill is-draft">Skipped</span>'
      : x.st === "queued" || x.st === "sending" ? '<span class="muted">Still to go</span>'
      : x.dl === "Delivered" ? '<span class="mc-pill is-sent">Delivered</span>'
      : x.dl === "Failed" ? '<span class="mc-pill is-cancel">Not delivered</span>' : '<span class="muted">Sent</span>');
    const nameCell = (x) => {
      const href = x.pr ? `#/prospects/${encodeURIComponent(x.pr)}` : x.p ? `#/patient/${encodeURIComponent(x.p)}` : "";
      const nm = `<strong>${esc(x.n || "Unknown")}</strong>`;
      return href ? `<a href="${href}">${nm}</a>` : nm;
    };
    const links = smsLinks(c.text).length > 0 || c.stats.clicked > 0;
    const clickCell = (x) => (clickedRow(x)
      ? `✓${Number(x.cks) > 1 ? ` ${n0(x.cks)}×` : ""}${shortWhen(x.ck) ? `<small>${esc(shortWhen(x.ck))}</small>` : ""}` : dash);
    box.querySelector('[data-role="who-list"]').innerHTML = rows.length ? `
      <div class="mk-scroll"><table class="inv-table mc-whotable">
        <thead><tr><th>Who</th><th>Sent</th><th>Delivery</th><th>Reply</th>${links ? "<th>Clicked</th>" : ""}<th>Booked</th></tr></thead>
        <tbody>${rows.slice(0, who.shown).map((x) => `<tr>
          <td>${nameCell(x)}<small>${esc([mobileText(x.m), infoOf(x)].filter(Boolean).join(" · "))}</small></td>
          <td>${x.at ? esc(shortWhen(x.at)) : dash}</td>
          <td>${delivery(x)}${x.why ? `<small>${esc(x.why)}</small>` : ""}</td>
          <td>${x.rp ? `<span class="mc-pill ${x.rp.kind === "yes" ? "is-yes" : x.rp.kind === "stop" ? "is-cancel" : "is-sched"}">${esc(REPLY_NAME[x.rp.kind] || "Replied")}</span>
            <small class="sc-rp">${esc(x.rp.text || "")}</small>` : x.out ? '<span class="mc-pill is-cancel">Opted out</span>' : dash}</td>
          ${links ? `<td>${clickCell(x)}</td>` : ""}
          <td>${x.bk ? `✓ ${esc(dayText(x.bk))}` : dash}</td></tr>`).join("")}</tbody></table></div>
      ${rows.length > who.shown ? `<button type="button" class="lh-btn is-quiet" data-act="who-more">Show ${n0(Math.min(200, rows.length - who.shown))} more</button>` : ""}`
      : `<p class="muted">${who.q ? "Nobody matches that search." : "Nobody here yet."}</p>`;
    root.querySelectorAll(".mc-stat[data-whof]").forEach((b) => b.classList.toggle("is-active", b.dataset.whof === who.f));
  }

  /* ---------- Pause, cancel, update ---------- */
  const control = async (act) => {
    const msgs = {
      cancel: ["Cancel this campaign?", "It stops now. Texts already sent can't be taken back.", "Cancel campaign", "danger"],
      unschedule: ["Change this campaign?", "It goes back to a draft so you can change it, then schedule it again.", "Back to a draft", "primary"],
    };
    if (msgs[act]) {
      const [title, message, confirmLabel, tone] = msgs[act];
      if (!(await confirmDialog({ title, message, confirmLabel, tone }))) return;
    }
    try {
      const res = await callApi({ action: "marketing", op: "campaignControl", campaignId: c.id, act });
      if (res.problem) showToast(res.problem);
    } catch (err) { showToast(errText(err, "Couldn't do that. Try again.")); }
  };

  root.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-ctl]");
    if (b) { b.disabled = true; await control(b.dataset.ctl); if (b.isConnected) b.disabled = false; return; }
    const wf = e.target.closest("[data-whof]");
    if (wf) {
      who.f = wf.dataset.whof;
      who.shown = 200;
      if (who.rows) drawWhoList(); else await loadWho();
      v("whobox").scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const act = e.target.closest("[data-act]");
    if (!act) return;
    const a = act.dataset.act;
    if (a === "pace") { paceDialog(); return; }
    if (a === "who-load") { loadWho(); return; }
    if (a === "who-csv") { if (who.rows) whoCsv(c, whoRows()); return; }
    if (a === "who-more") { who.shown += 200; drawWhoList(); return; }
    if (a === "tally") {
      act.disabled = true;
      try {
        const res = await callApi({ action: "marketing", op: "smsRefresh", campaignId: c.id });
        showToast(res.recent ? "Updated a moment ago. Try again in a couple of minutes." : "Results updated");
        if (who.rows) loadWho();
      } catch (err) { showToast(errText(err, "Couldn't update the results.")); }
      finally { if (act.isConnected) act.disabled = false; }
      return;
    }
    if (a === "dup") {
      try {
        const nid = await createSmsCampaign({ ...c, name: `Copy of ${c.name}`.slice(0, 120) }, staff);
        location.hash = `${LIST_HREF}/${encodeURIComponent(nid)}`;
      } catch (err) { showToast(errText(err, "Couldn't duplicate it.")); }
    }
  });
  root.addEventListener("input", (e) => {
    if (e.target.dataset.role === "who-q") { who.q = e.target.value; who.shown = 200; drawWhoList(); }
  });
  /* ---------- Change batches (while it's sending or paused) ---------- */
  function paceDialog() {
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog mk-dlg";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Change batches</h3>
          <p>Applies from the next batch. Texts already sent aren't affected, and the list of people stays the same.</p></div>
        <div class="lh-field"><span class="lh-label">Send in batches</span>
          <div class="mc-pace-row">
            <input type="number" class="fe-input" name="n" min="10" max="100" step="5" inputmode="numeric" value="${c.pace.n}" aria-label="Texts in each batch" />
            <span>texts every</span>
            <select class="fb-select" name="mins" aria-label="How often">${PACE_MINS.map(([m, l]) =>
              `<option value="${m}"${c.pace.mins === m ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>
          </div>
          <small class="fe-note" data-x="note"></small></div>
        <label class="fe-check"><input type="checkbox" name="wd"${c.weekdaysOnly ? " checked" : ""} /> Weekdays only</label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-x="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Save</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener("close", () => dlg.remove());
    dlg.showModal();
    const f = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    const note = () => {
      const n = Math.round(Number(f.elements.n.value) || 0);
      const mins = Number(f.elements.mins.value) || 30;
      const left = Math.max(0, c.total - (c.sent + c.skipped + c.failed));
      if (!(n >= 10 && n <= 100)) { dlg.querySelector('[data-x="note"]').textContent = "A batch can be 10 to 100 texts."; return; }
      const perHour = Math.round((n * 60) / mins);
      const hrs = left ? Math.ceil(left / perHour) : 0;
      dlg.querySelector('[data-x="note"]').textContent = `About ${n0(perHour)} texts an hour.` +
        (left ? ` ${n0(left)} still to go: about ${hrs <= 1 ? "an hour" : `${hrs} hours`} of sending${hrs > 12 ? `, over about ${Math.ceil(hrs / 12)} days` : ""}.` : "") +
        (c.status === "paused" ? " Press Resume when you're ready." : "");
    };
    f.addEventListener("input", note);
    f.addEventListener("change", note);
    note();
    dlg.querySelector('[data-x="cancel"]').addEventListener("click", () => dlg.close());
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const n = Math.round(Number(f.elements.n.value) || 0);
      const mins = Number(f.elements.mins.value) || 0;
      if (!(n >= 10 && n <= 100)) { err.textContent = "A batch can be 10 to 100 texts."; err.hidden = false; return; }
      const btn = f.querySelector('[type="submit"]');
      btn.disabled = true;
      try {
        const res = await callApi({ action: "marketing", op: "smsPace", campaignId: c.id, n, mins, weekdaysOnly: f.elements.wd.checked });
        if (res.problem) throw new Error(res.problem);
        dlg.close();
        showToast(res.same ? "Nothing changed." : c.status === "paused"
          ? "Batches changed. Press Resume when you're ready." : "Batches changed. The next batch uses the new pace.");
      } catch (ex) {
        err.textContent = errText(ex, "Couldn't change the batches. Try again.");
        err.hidden = false;
        btn.disabled = false;
      }
    });
  }
  function update(next) {
    c = next;
    v("name").textContent = c.name;
    const sub = c.status === "scheduled" ? `Sends ${when(new Date(c.sendAtMs))}`
      : c.status === "sent" ? (c.finishedAt ? `Finished ${when(c.finishedAt)}` : "Finished")
      : c.status === "cancelled" ? "Cancelled" : c.startedAt ? `Started ${when(c.startedAt)}` : "";
    v("sub").innerHTML = `${pill(c.status)} <span class="mc-pill is-sms">SMS</span> <span class="muted">${esc(sub)}</span>`;
    const btn = (act, label, cls = "btn-ghost") => `<button type="button" class="${cls}" data-ctl="${act}">${label}</button>`;
    v("acts").innerHTML = [
      ["scheduled", "building", "sending", "paused"].includes(c.status)
        ? '<button type="button" class="btn-ghost" data-act="pace">Change batches</button>' : "",
      c.status === "scheduled" ? btn("unschedule", "Change it") : "",
      ["scheduled", "building", "sending"].includes(c.status) ? btn("pause", "Pause") : "",
      c.status === "paused" ? btn("resume", "Resume", "btn-primary") : "",
      !["sent", "cancelled"].includes(c.status) ? btn("cancel", "Cancel") : "",
      '<button type="button" class="btn-ghost" data-act="dup">Duplicate</button>',
    ].join("");
    const wait = c.lastError ? `Problem: ${c.lastError}` : c.note || (["building", "sending"].includes(c.status) ? c.waiting : "");
    v("wait").textContent = wait;
    v("wait").hidden = !wait;
    v("wait").classList.toggle("is-bad", !!c.lastError);

    const done = c.sent + c.skipped + c.failed;
    const left = c.total - done;
    const hrs = left > 0 ? Math.ceil(left / ((c.pace.n * 60) / c.pace.mins)) : 0;
    v("prog").innerHTML = c.status === "scheduled"
      ? `<p class="mc-big">Scheduled for <strong>${esc(when(new Date(c.sendAtMs)))}</strong>. The list is made then, so anyone who books or opts out before then is left out.</p>`
      : c.status === "building" ? `<p class="mc-big">Making the list…</p>`
      : `<div class="mc-bar"><span style="width:${pct(done, c.total)}%"></span></div>
        <small class="muted">${n0(c.sent)} of ${n0(c.total)} sent</small>
        <div class="mc-stats">
          ${statBox("People", n0(c.total))}
          ${c.sent ? statLink("Sent", n0(c.sent), "", "sent") : statBox("Sent", "0")}
          ${c.skipped ? statLink("Skipped", n0(c.skipped), "Booked, opted out or texted since the list was made", "skipped") : statBox("Skipped", "0")}
          ${c.failed ? statLink("Not sent", n0(c.failed), "", "failed") : statBox("Not sent", "0")}
        </div>
        ${["sending", "paused"].includes(c.status) && left > 0 ? `<p class="muted mc-eta">${n0(left)} still to go: about ${hrs <= 1 ? "an hour" : `${hrs} hours`}
          of sending at ${c.pace.n} every ${esc(minsText(c.pace.mins))}, between 8 am and 8 pm${c.weekdaysOnly ? " on weekdays" : ""}.</p>` : ""}`;

    const s = c.stats;
    const links = smsLinks(c.text).length > 0 || s.clicked > 0;
    const rep = v("report");
    rep.hidden = !(c.sent > 0);
    if (c.sent > 0) {
      rep.innerHTML = `<h4 class="mc-h">Results</h4>
        <div class="mc-stats">
          ${statLink("Delivered", rate(s.delivered, c.sent), `${n0(s.delivered)} texts${s.pending ? ` · ${n0(s.pending)} not confirmed yet` : ""}`, "delivered")}
          ${statLink("Replied", rate(s.replied, c.sent), `${n0(s.replied)} people`, "replied")}
          ${statLink("Wants to book", rate(s.yes, c.sent), `${n0(s.yes)} replied YES`, "yes")}
          ${links ? statLink("Clicked", rate(s.clicked, c.sent), `${n0(s.clicked)} people · ${n0(s.clicksTotal)} clicks`, "clicked") : ""}
          ${links ? statLink("Clicked, then booked", rate(s.clickedBooked, s.clicked), `${n0(s.clickedBooked)} of ${n0(s.clicked)} who clicked`, "clickbooked") : ""}
          ${statLink("Opted out", rate(s.optedOut, c.sent), `${n0(s.optedOut)} people`, "stop")}
          ${statLink("Booked", rate(s.booked, c.sent), `${n0(s.booked)} within 60 days`, "booked")}
          ${s.undelivered ? statLink("Not delivered", n0(s.undelivered), "Wrong or old numbers", "undelivered") : ""}
        </div>
        <p class="fe-note">${s.tallyAt ? `Updated ${esc(shortWhen(s.tallyAt))}.` : "The first results come within about 20 minutes."}
          <button type="button" class="lh-btn is-quiet" data-act="tally">Update now</button>
          A reply counts if it comes within 14 days of the text. ${esc(BOOKED_HELP[c.audience.source] || BOOKED_HELP.recall)}
          ${links ? "Clicked counts each person once; clicks counts every tap. Clicks on test texts aren't counted." : ""}</p>`;
    }

    v("text").textContent = withStop(c.text);
    const b = c.buildStats;
    const row = (k, val) => (val ? `<dt>${esc(k)}</dt><dd>${esc(val)}</dd>` : "");
    v("dl").innerHTML = row("To", smsAudText(c.audience)) +
      row("When the list was made", b ? `${n0(b.matched)} matched${outText(b, b.leftOut || 0) ? ` · ${outText(b, b.leftOut || 0)}` : ""} → ${n0(c.total)} texted` : "") +
      row("Left out by you", c.audience.exclude.length ? `${n0(c.audience.exclude.length)} people` : "") +
      row("Batches", `${c.pace.n} every ${minsText(c.pace.mins)}`) +
      row("Batches changed", c.paceChanges.length
        ? c.paceChanges.slice(-3).reverse().map((x) => `${shortWhen(x.at)} by ${x.by || "staff"}: ${x.from} → ${x.to}`).join(" · ") : "") +
      row("Hours", `8 am to 8 pm${c.weekdaysOnly ? ", weekdays only" : ""}`) +
      row("Scheduled by", c.scheduledBy) + row("Made by", c.createdBy);

    const wb = v("whobox");
    const any = c.sent + c.skipped + c.failed > 0;
    wb.hidden = !any;
    if (any && !wb.innerHTML) drawWho();
    if (any && !who.rows && !who.busy && !who.tried) loadWho();
  }
  loadStopLine().then(() => { if (root.isConnected) v("text").textContent = withStop(c.text); });
  return { update };
}
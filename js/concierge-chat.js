// Calendar → Concierge: ask about the clinic's appointments in your own words, e.g. "Who's having Wrinkle Relaxer today?"
// Claude (Apps Script: Concierge.gs → ccChat_) works out what to look up. The lookups run here, reading each day the same
// way the calendar does (the Day Sheet plus bookings added or changed in the portal), with the person's own access.
import { auth, db } from "./firebase-config.js";
import { doc, getDoc, setDoc, deleteDoc, serverTimestamp, Timestamp, collection, query, where, getDocs, limit } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { confirmDialog } from "./dialog.js";
import { callApi, fetchDayAppointments } from "./appointments.js";
import { loadCheckRules } from "./treatment-check.js";
import { clockToMin, minToText } from "./shift.js";
import { escapeHtml as esc, toDateKey, parseDateKey, addDays, showToast } from "./utils.js";
import { patientIds } from "./patients.js";
import { saveList, sendToChat, downloadListCsv, copyListNames, patientsOf } from "./concierge-list.js";

const MAX_DAYS = 92;          // days one lookup reads
const MAX_ROWS = 250;         // bookings one lookup sends back
const MAX_TURNS = 8;          // lookups for one question
const KEEP_CHARS = 250000;    // the chat sent each time: older questions drop off past this
const CANCELLED = /cancel|no.?show|\bdna\b|did not attend/i;
const EXAMPLES = ["Who's having Wrinkle Relaxer today?", "What has Dr Teh got tomorrow?",
  "Who's coming in tomorrow with a package they could use?", "Is Allie free after 3 pm on Friday?"];
const SPARK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/><path d="M19 17l.7 2.1L22 20l-2.3.9L19 23l-.7-2.1L16 20l2.3-.9z"/></svg>';
const CLOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/><polyline points="12 7 12 12 15 14"/></svg>';
const CARDS_SHOWN = 12;   // cards drawn under an answer; the table has them all
// Claude's ready button, when the question says what the list is for ([[offer: …]]). Email, recall and flow come later.
const OFFERS = {
  table: () => "Open as a table",
  chat: () => "Send to a staff chat",
  sms: (n) => `Create an SMS Campaign for ${n} patient${n === 1 ? "" : "s"}`,
  email: (n) => `Create an Email Campaign for ${n} patient${n === 1 ? "" : "s"}`,
};
// SMS drafts need Marketing access (checked again by Apps Script). Read from the login token when the panel opens.
let canMkt = false;
async function checkMkt() {
  try {
    const c = (await auth.currentUser.getIdTokenResult()).claims || {};
    canMkt = String(c.staffRole || "").toLowerCase() === "admin" || (Array.isArray(c.perms) && c.perms.includes("marketing.manage"));
  } catch { canMkt = false; }
  if (panel && !panel.hidden && !busy) draw();
}
const HIST_KEEP = 40;    // messages kept in a saved patient chat (20 questions and answers)
const HIST_DAYS = 90;    // a saved chat is removed this long after its last question (Firestore TTL on expireAt)
const FOOT = "From the Day Sheet as last uploaded, plus bookings added in the portal. Bookings and patient names are sent to Claude to answer.";

const norm = (s) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
const words = (s) => norm(s).split(" ").filter(Boolean);
// Every word asked for starts a word in the text: "teh" finds "Dr Joanna Teh", "relax" finds "Wrinkle Relaxer"
const hasAll = (text, q) => { const h = ` ${norm(text)} `; return words(q).every((w) => h.includes(` ${w}`)); };
const dayLabel = (k) => {
  const d = parseDateKey(k);
  return d ? d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : String(k || "");
};
const stamp = (v) => {
  const d = v ? new Date(v) : null;
  return d && !isNaN(d) ? d.toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "unknown";
};
// The day the calendar is showing (the calendar keeps it in the address)
const viewingNow = () => { const m = /^#\/calendar\/(\d{4}-\d{2}-\d{2})/.exec(location.hash); return m ? m[1] : toDateKey(); };

/* ---------- Reading the calendar ---------- */

const dayCache = new Map();   // dateKey -> { at, p }, kept 2 minutes
function readDay(k) {
  const hit = dayCache.get(k);
  if (hit && Date.now() - hit.at < 120000) return hit.p;
  const p = fetchDayAppointments(k);
  dayCache.set(k, { at: Date.now(), p });
  p.catch(() => dayCache.delete(k));
  return p;
}
async function eachLimit(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const j = i++; out[j] = await fn(list[j]); }
  }));
  return out;
}

// Each booking Claude sees gets a short ref ("a12"), so its answer can say which cards to show
const refs = new Map();    // ref -> the booking
const refOf = new Map();   // a booking's identity -> its ref
function rowOf(k, a) {
  const id = `${k}|${a.staff}|${a.sortMinutes}|${a.patientId || a.patientName}|${(a.services || []).join(",")}`;
  let ref = refOf.get(id);
  if (!ref) { ref = `a${refOf.size + 1}`; refOf.set(id, ref); }
  const row = { ...a, ref, dateKey: k };
  refs.set(ref, row);
  return row;
}
// What Claude is told about a booking
function brief(r) {
  const bal = Number(String(r.balance || "").replace(/[^0-9.-]/g, "")) || 0;
  const end = /[-–]\s*(.+)$/.exec(String(r.timeRange || ""));
  const out = {
    ref: r.ref, date: r.dateKey, day: dayLabel(r.dateKey), time: r.time || "", until: end ? end[1].trim() : "",
    clinician: r.staff || "", patient: r.patientName || "", patientId: r.patientId || "", services: r.services || [],
  };
  if (r.status) out.status = r.status;
  if (bal > 0) out.owing = `$${bal.toFixed(2)}`;
  if (r.manual) out.addedInPortal = true;
  if (r.portalChange) {
    const c = r.portalChange;
    out.changedInPortal = c.cancel ? `marked ${c.cancel}` : `moved from ${c.fromTime} with ${c.fromStaff}`;
  }
  return out;
}

async function findAppointments(inp = {}) {
  const from = String(inp.from || "");
  const to = String(inp.to || inp.from || "");
  if (!parseDateKey(from) || !parseDateKey(to)) return { error: "from and to must be dates written YYYY-MM-DD." };
  if (to < from) return { error: "to is before from." };
  const list = [];
  for (let k = from; k <= to; k = addDays(k, 1)) {
    list.push(k);
    if (list.length > MAX_DAYS) return { error: `That's more than ${MAX_DAYS} days. Look up a shorter range, or make several lookups.` };
  }
  const look = inp.treatment ? await loadCheckRules().catch(() => null) : null;
  const catName = (s) => { try { const r = look && look.resolve(s); return (r && r.cat && r.cat.name) || ""; } catch { return ""; } };
  const read = await eachLimit(list, 8, (k) => readDay(k).then((d) => ({ k, d }), (err) => ({ k, err })));

  const rows = [];
  const failed = [];
  let updated = "";
  read.forEach(({ k, d, err }) => {
    if (err) { console.warn("Concierge: day not read", k, err); failed.push(k); return; }
    if (!updated && d.lastUpdated) updated = d.lastUpdated;
    (d.appointments || []).forEach((a) => {
      if (!inp.include_cancelled && CANCELLED.test(String(a.status || ""))) return;
      if (inp.clinician && !hasAll(a.staff, inp.clinician)) return;
      if (inp.patient) {
        const want = String(inp.patient).trim().toLowerCase();
        const id = String(a.patientId || "").trim().toLowerCase();
        // The patient on screen: any of their IDs (a merged record has several), or their exact name when a booking has no ID
        const mine = focusPt && focusPt.ids.includes(want);
        const ok = mine
          ? (id ? focusPt.ids.includes(id) : norm(a.patientName) === norm(focusPt.name))
          : id === want || hasAll(a.patientName, inp.patient);
        if (!ok) return;
      }
      if (inp.treatment && !(a.services || []).some((s) => hasAll(s, inp.treatment) || hasAll(catName(s), inp.treatment))) return;
      rows.push(rowOf(k, a));
    });
  });
  rows.sort((a, b) => a.dateKey.localeCompare(b.dateKey) || (Number(a.sortMinutes) || 0) - (Number(b.sortMinutes) || 0));
  return {
    from, to, daysRead: list.length - failed.length, total: rows.length,
    bookings: rows.slice(0, MAX_ROWS).map(brief),
    ...(rows.length > MAX_ROWS ? { note: `Only the first ${MAX_ROWS} are listed. Narrow the search to see the rest.` } : {}),
    ...(failed.length ? { couldNotRead: failed } : {}),
    daySheetUploaded: stamp(updated),
  };
}

// Lookups only Apps Script can do (the packages sheet, everyone's work schedules)
async function serverTool(tool, input) {
  try {
    const r = await callApi({ action: "concierge", op: "tool", tool, input });
    return (r && r.result) || { error: "No answer from the server." };
  } catch (err) {
    console.warn(`Concierge ${tool} lookup failed:`, err);
    return { error: err.code === "BAD_REQUEST" || err.code === "INVALID_PIN"
      ? "The server hasn't been updated yet: deploy a new version in Apps Script." : "That lookup couldn't be done just now." };
  }
}

// Packages, with the names of patients already seen in a lookup
async function findPackages(inp = {}) {
  const res = await serverTool("packages", inp);
  if (res.error) return res;
  const names = new Map();
  refs.forEach((r) => { if (r.patientId) names.set(String(r.patientId).toLowerCase(), r.patientName); });
  (res.packages || []).forEach((p) => { const n = names.get(String(p.patientId).toLowerCase()); if (n) p.patient = n; });
  return res;
}

// A calendar column and a rostered person: their "Name in the appointment book", or the same name words ("Dr Teh" / "Dr Joanna Teh")
const staffWords = (s) => words(s).filter((w) => w !== "dr");
function staffIs(col, w) {
  if (w.appointmentBookName) return norm(col) === norm(w.appointmentBookName);
  const x = staffWords(col), y = staffWords(w.name);
  return !!x.length && !!y.length && (x.every((v) => y.includes(v)) || y.every((v) => x.includes(v)));
}
// When a booking ends (minutes after midnight)
function endMin(a) {
  const m = /[-–]\s*(.+)$/.exec(String(a.timeRange || ""));
  const e = m ? clockToMin(m[1]) : null;
  const s = Number(a.sortMinutes);
  return e !== null && e > s ? e : s + (Number(a.durationMin) || 30);
}

const hoursCache = new Map();   // dateKey -> { at, p }, kept 5 minutes
function hoursOn(dk) {
  const hit = hoursCache.get(dk);
  if (hit && Date.now() - hit.at < 300000) return hit.p;
  const p = serverTool("hours", { date: dk });
  hoursCache.set(dk, { at: Date.now(), p });
  p.then((r) => { if (r && r.error) hoursCache.delete(dk); });
  return p;
}

async function freeTime(inp = {}) {
  const dk = String(inp.date || "");
  if (!parseDateKey(dk)) return { error: "date must be written YYYY-MM-DD." };
  const min = Math.max(5, Math.min(240, Math.round(Number(inp.min_minutes) || 15)));
  const [h, d] = await Promise.all([hoursOn(dk), readDay(dk)]);
  if (h.error) return h;
  const appts = (d.appointments || []).filter((a) => !CANCELLED.test(String(a.status || "")) && Number.isFinite(Number(a.sortMinutes)));
  const now = new Date();
  const from = dk === toDateKey() ? Math.ceil((now.getHours() * 60 + now.getMinutes() + 15) / 5) * 5 : 0;   // today: from now on
  const people = (h.working || []).filter((w) => !inp.clinician || hasAll(`${w.name} ${w.appointmentBookName}`, inp.clinician));
  const matched = new Set();
  const working = people.map((w) => {
    const mine = appts.filter((a) => staffIs(a.staff, w));
    mine.forEach((a) => matched.add(a));
    const busy = mine.map((a) => ({ s: Number(a.sortMinutes), e: endMin(a) })).sort((a, b) => a.s - b.s);
    const free = [];
    const gap = (s, e) => { if (e - s >= min) free.push({ from: minToText(s), to: minToText(e), minutes: e - s }); };
    let t = Math.max(w.start, from);
    busy.forEach((b) => { if (b.e <= t) return; gap(t, Math.min(b.s, w.end)); t = Math.max(t, b.e); });
    gap(t, w.end);
    return { clinician: w.name, calendarColumn: w.appointmentBookName || w.name, hours: `${minToText(w.start)} to ${minToText(w.end)}`,
      does: w.does, bookings: mine.length, free };
  });
  // Columns with bookings but nobody rostered to match (rooms, or someone without a schedule)
  const other = {};
  if (!inp.clinician) {
    appts.filter((a) => !matched.has(a)).forEach((a) => {
      (other[a.staff] = other[a.staff] || []).push(`${a.time}${a.timeRange ? ` (${a.timeRange})` : ""}`);
    });
  }
  return {
    date: dk, day: dayLabel(dk), ...(h.closed ? { clinicClosed: true } : {}), ...(from ? { note: "Today: free time from now on." } : {}),
    working, off: h.off || [], noWorkSchedule: h.noSchedule || [],
    otherColumns: Object.entries(other).map(([column, bookings]) => ({ column, bookings })),
    daySheetUploaded: stamp(d.lastUpdated),
  };
}

async function runTool(name, input) {
  if (name === "find_appointments") return findAppointments(input);
  if (name === "find_packages") return findPackages(input);
  if (name === "free_time") return freeTime(input);
  return { error: `There's no lookup called ${name}.` };
}

/* ---------- The conversation ---------- */

let convo = [];     // what Claude has seen: questions, its replies, the lookups
let shown = [];     // what's drawn: [{ who: "me" | "cc", text, cards, error }]
let busy = false;
let status = "";
let panel = null;

// The calendar's chat, and one for each patient page it's opened from. The one not showing is kept here.
let scope = "calendar";      // "calendar", or "patient:<id>"
const saved = new Map();     // scope -> { convo, shown }
let focusPt = null;          // the patient on screen, in a patient chat: { id, pttId, name, first, ids }

/* ---------- Saved patient chats (concierge_chats: one document per chat, only for the person who had it) ---------- */

let chatId = null;           // the saved chat on screen (its document name); null until its first answer
let listing = false;         // showing the list of chats instead of the chat
const lists = new Map();     // scope -> this person's saved chats about that patient, newest first
const loaded = new Set();    // scopes whose saved chats have been read (or are being read)

const newChatId = (pid) => `${auth.currentUser.uid}__${encodeURIComponent(pid)}__${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
// The booking cards of an answer: kept with the message, so they still show after the chat is reopened
const rowsOf = (m) => m.rows || (m.cards || []).map((r) => refs.get(r)).filter(Boolean);
const slim = (r) => ({
  dateKey: r.dateKey, time: r.time || "", sortMinutes: Number(r.sortMinutes) || 0, staff: r.staff || "", patientName: r.patientName || "",
  patientId: r.patientId || "", services: (r.services || []).slice(0, 8), status: r.status || "", manual: !!r.manual,
});
// Only finished questions: each one followed by its answer (an error or an unanswered question is left out)
function pairsOf(list) {
  const out = [];
  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i], b = list[i + 1];
    if (a && b && a.who === "me" && a.text && b.who === "cc" && !b.error) { out.push(a, b); i++; }
  }
  return out;
}
const lastAtOf = (list) => (list.length ? Number(list[list.length - 1].at) || 0 : 0);
const byNewest = (a, b) => b.lastAt - a.lastAt;

function upsertList(sc, entry) {
  const arr = (lists.get(sc) || []).filter((c) => c.id !== entry.id);
  arr.push(entry);
  lists.set(sc, arr.sort(byNewest));
}

function saveHistory(pt, list, id) {
  if (!pt || !id || !auth.currentUser) return;
  const keep = pairsOf(list).slice(-HIST_KEEP).map((m) => (m.who === "me"
    ? { who: "me", text: String(m.text).slice(0, 600), at: m.at || Date.now() }
    : { who: "cc", text: String(m.text || ""), at: m.at || Date.now(), rows: rowsOf(m).slice(0, 100).map(slim), offer: m.offer || "" }));
  if (!keep.length) return;
  const title = keep[0].text.slice(0, 90);
  upsertList(`patient:${pt.id}`, { id, title, lastAt: lastAtOf(keep), count: keep.length / 2, shown: keep });
  setDoc(doc(db, "concierge_chats", id), {
    uid: auth.currentUser.uid, patientId: pt.id, title, shown: keep, updatedAt: serverTimestamp(),
    expireAt: Timestamp.fromMillis(Date.now() + HIST_DAYS * 864e5),
  }).catch((err) => console.warn("Concierge: chat not saved:", err));
}

// A saved chat, ready to carry on. Claude is told it's old, so it looks bookings up again.
function asChat(c) {
  return {
    chatId: c.id,
    shown: c.shown.map((m) => ({ ...m, old: true })),
    convo: c.shown.map((m, i) => (m.who === "me"
      ? { role: "user", content: (i === 0 ? `[Earlier chat, last used ${stamp(c.lastAt)}. Bookings may have changed since: look them up again before relying on anything below.]\n` : "") + m.text }
      : { role: "assistant", content: [{ type: "text", text: m.text || "(Showed the bookings.)" }] })),
  };
}

// This person's chats about the patient, read once. Opened with an empty chat: carries on from the latest.
async function loadHistory(sc, pid) {
  const u = auth.currentUser;
  if (!u || loaded.has(sc)) return;
  loaded.add(sc);
  let found;
  try {
    const snap = await getDocs(query(collection(db, "concierge_chats"),
      where("uid", "==", u.uid), where("patientId", "==", pid), limit(50)));
    found = snap.docs.map((d) => {
      const x = d.data();
      const sh = pairsOf(Array.isArray(x.shown) ? x.shown : []);
      return { id: d.id, title: String(x.title || (sh[0] && sh[0].text) || "Chat").slice(0, 90), lastAt: lastAtOf(sh), count: sh.length / 2, shown: sh };
    }).filter((c) => c.shown.length);
  } catch (err) {
    loaded.delete(sc);
    console.warn("Concierge: earlier chats not read:", err);
    return;
  }
  const mine = lists.get(sc) || [];
  found.forEach((c) => { if (!mine.some((m) => m.id === c.id)) mine.push(c); });
  lists.set(sc, mine.sort(byNewest));
  const cur = scope === sc ? { shown } : saved.get(sc) || { shown: [] };
  if (!cur.shown.length && mine.length) {
    if (scope === sc) openSavedChat(mine[0].id);
    else saved.set(sc, asChat(mine[0]));
  } else if (scope === sc && !busy) draw();
}

function openSavedChat(id) {
  if (busy) return;
  if (id !== chatId) {
    const c = (lists.get(scope) || []).find((x) => x.id === id);
    if (!c) return;
    ({ convo, shown, chatId } = asChat(c));
  }
  listing = false;
  draw();
}

// The chat on screen is already saved, so it stays under Chats
function newChat() {
  if (busy) return;
  reset();
  const ta = panel && panel.querySelector("textarea");
  if (ta) ta.focus();
}

async function deleteChat(id) {
  if (busy) return;
  const c = (lists.get(scope) || []).find((x) => x.id === id);
  if (!c) return;
  const ok = await confirmDialog({
    title: "Delete this chat?", message: `"${c.title}" will be deleted. This can't be undone.`,
    confirmLabel: "Delete", tone: "danger",
  });
  if (!ok) return;
  try { await deleteDoc(doc(db, "concierge_chats", id)); }
  catch (err) { console.warn("Concierge: chat not deleted:", err); showToast("Couldn't delete the chat. Try again."); return; }
  lists.set(scope, (lists.get(scope) || []).filter((x) => x.id !== id));
  if (chatId === id) { convo = []; shown = []; chatId = null; }
  draw();
}

function listHtml() {
  const arr = lists.get(scope) || [];
  const when = (t) => new Date(t).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return `<div class="ccc-list">
    <button type="button" class="ccc-back" data-cc="list">‹ Back to the chat</button>
    ${arr.length ? arr.slice(0, 20).map((c) => `<div class="ccc-li${c.id === chatId ? " is-current" : ""}">
      <button type="button" class="ccc-li-open" data-chat="${esc(c.id)}">
        <b>${esc(c.title)}</b>
        <small>${esc(when(c.lastAt))} · ${c.count} question${c.count === 1 ? "" : "s"}${c.id === chatId ? " · on screen" : ""}</small>
      </button>
      <button type="button" class="ccc-li-del" data-chatdel="${esc(c.id)}" aria-label="Delete this chat" title="Delete">×</button>
    </div>`).join("") : `<p class="ccc-none">No saved chats about ${esc(focusPt ? focusPt.first : "this patient")} yet.</p>`}
  </div>`;
}

// The clock in the header, with how many chats are saved (patient chats only, once there's one)
function updateListBtn() {
  const b = panel && panel.querySelector(".ccc-hist");
  if (!b) return;
  const n = focusPt ? (lists.get(scope) || []).length : 0;
  b.hidden = !n;
  b.setAttribute("aria-pressed", String(listing));
  const label = listing ? "Back to the chat" : `Your chats (${n})`;
  b.title = label;
  b.setAttribute("aria-label", label);
  b.querySelector(".ccc-hist-n").textContent = n > 99 ? "99+" : String(n);
}

function useScope(next) {
  if (next === scope) return;
  saved.set(scope, { convo, shown, chatId });
  const s = saved.get(next) || { convo: [], shown: [], chatId: null };
  convo = s.convo;
  shown = s.shown;
  chatId = s.chatId || null;
  listing = false;
  scope = next;
}


const examples = () => (focusPt ? [
  `When is ${focusPt.first} next booked?`,
  `What has ${focusPt.first} had in the last 3 months?`,
  `Does ${focusPt.first} have a package they could use?`,
  `Who could see ${focusPt.first} this week for their next treatment?`,
] : EXAMPLES);
// On a patient page every question says who's on screen, so Claude looks them up by their ID (names can be shared)
const aboutPatient = () => (focusPt
  ? `[Asked from ${focusPt.name}'s patient page. Unless I name someone else, "they", "she", "he" and "this patient" mean ${
    focusPt.name} (patient ID ${focusPt.id}${focusPt.pttId && focusPt.pttId !== focusPt.id ? `, also ${focusPt.pttId}` : ""}). `
    + "Use that ID for their lookups.]\n"
  : "");
function labels() {
  if (!panel) return;
  const p = panel.querySelector(".ccc-title p");
  if (p) p.textContent = focusPt ? `About ${focusPt.name}` : "Ask about bookings";
  const ta = panel.querySelector("textarea");
  if (ta) ta.placeholder = focusPt ? `Ask about ${focusPt.first}…` : "Ask about bookings…";
  const foot = panel.querySelector(".ccc-foot");
  if (foot) foot.textContent = focusPt ? `${FOOT} Your chat about ${focusPt.first} is kept for ${HIST_DAYS} days, and only you can see it.` : FOOT;
}

function trim() {
  while (JSON.stringify(convo).length > KEEP_CHARS) {
    const next = convo.findIndex((m, i) => i > 0 && m.role === "user" && typeof m.content === "string");
    if (next <= 0) break;
    convo = convo.slice(next);   // whole earlier questions drop off, so every lookup still has its answer
  }
}

function statusOf(uses) {
  const u = uses[0];
  const i = (u && u.input) || {};
  if (u && u.name === "find_appointments") {
    return `Looking up bookings, ${i.to && i.to !== i.from ? `${dayLabel(i.from)} to ${dayLabel(i.to)}` : dayLabel(i.from)}…`;
  }
  if (u && u.name === "find_packages") return "Checking their packages…";
  if (u && u.name === "free_time") return `Checking who's free, ${dayLabel(i.date)}…`;
  return "Looking it up…";
}
function setStatus(t) {
  status = t;
  const el = panel && panel.querySelector('[data-role="status"]');
  if (el) el.textContent = t;
}

// The reply's text, the cards it asks for ([[cards: a3, a7]]) and the button it offers ([[offer: sms]])
function finalOf(content) {
  const text = content.filter((b) => b && b.type === "text").map((b) => b.text).join("\n").trim();
  const m = /\[\[\s*cards\s*:\s*([^\]]*)\]\]/i.exec(text);
  const cards = m ? [...new Set(m[1].split(/[\s,]+/).filter((r) => refs.has(r)))].slice(0, 250) : [];
  const o = /\[\[\s*offer\s*:\s*([a-z]+)\s*\]\]/i.exec(text);
  const clean = text.replace(/\[\[\s*(cards|offer)\s*:[^\]]*\]\]/gi, "").trim();
  return { text: clean || (cards.length ? "" : "Nothing found."), cards, offer: o ? o[1].toLowerCase() : "" };
}
async function askClaude(q) {
  convo.push({ role: "user", content: q });
  trim();
  const viewing = viewingNow();
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    let r;
    try { r = await callApi({ action: "concierge", op: "chat", viewing, messages: convo }); }
    catch (err) {
      throw new Error(err.code === "FORBIDDEN" ? "The Concierge needs Calendar access."
        : err.code === "BAD_REQUEST" || err.code === "INVALID_PIN" ? "The server hasn't been updated yet. In Apps Script, deploy a new version."
        : err.message || "Couldn't reach the server. Try again.");
    }
    if (r.problem) throw new Error(r.problem);
    const content = Array.isArray(r.content) ? r.content : [];
    convo.push({ role: "assistant", content });
    const uses = content.filter((b) => b && b.type === "tool_use");
    if (r.stop !== "tool_use" || !uses.length) return finalOf(content);
    setStatus(statusOf(uses));
    const results = await Promise.all(uses.map(async (u) => {
      let out;
      try { out = await runTool(u.name, u.input || {}); }
      catch (err) { console.warn("Concierge lookup failed:", err); out = { error: "That lookup failed. Try a shorter range." }; }
      return { type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out), ...(out && out.error ? { is_error: true } : {}) };
    }));
    convo.push({ role: "user", content: results });
    setStatus("Thinking…");
  }
  throw new Error("That needed too many lookups. Try a narrower question.");
}

async function send(q) {
  q = String(q || "").trim();
  if (busy || !q) return;
  const before = convo.slice();
  const pt = focusPt;   // a patient chat is saved for this person once answered
  if (pt && !chatId) chatId = newChatId(pt.id);
  const id = chatId;

  busy = true;
  shown.push({ who: "me", text: q, at: Date.now() });
  status = "Thinking…";
  draw();
  try {
    const a = await askClaude(aboutPatient() + q);
    shown.push({ who: "cc", ...a, rows: a.cards.map((r) => refs.get(r)).filter(Boolean), at: Date.now() });
  } catch (err) {
    console.error("Concierge chat failed:", err);
    convo = before;   // a question that didn't finish is left out, so the next one starts clean
    shown.push({ who: "cc", text: err.message || "Something went wrong. Try again.", error: true, at: Date.now() });
  } finally {
    busy = false;
    status = "";
    draw();
    if (pt) saveHistory(pt, shown, id);
  }
}


/* ---------- Drawing ---------- */

function textHtml(t) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
  const out = [];
  let list = [];
  const flush = () => { if (list.length) { out.push(`<ul>${list.map((l) => `<li>${inline(l)}</li>`).join("")}</ul>`); list = []; } };
  String(t || "").split("\n").forEach((line) => {
    const li = /^\s*[-•*]\s+(.*)$/.exec(line);
    if (li) { list.push(li[1]); return; }
    flush();
    if (line.trim()) out.push(`<p>${inline(line.trim())}</p>`);
  });
  flush();
  return out.join("");
}

function cardHtml(r, manyDays, viewing) {
  const off = CANCELLED.test(String(r.status || ""));
  const name = esc(r.patientName || "Unknown patient");
  return `<div class="ccc-card${off ? " is-off" : ""}">
    <div class="ccc-when"><b>${esc(r.time || "—")}</b>${manyDays ? `<small>${esc(dayLabel(r.dateKey))}</small>` : ""}</div>
    <div class="ccc-what">
      ${r.patientId ? `<a href="#/patient/${encodeURIComponent(r.patientId)}" target="_blank" rel="noopener">${name}</a>` : `<span>${name}</span>`}
      <small>${esc((r.services || []).join(", ") || "Appointment")}</small>
      <small class="ccc-who">${esc(r.staff || "")}${r.status ? ` · ${esc(r.status)}` : ""}${r.manual ? " · Added in portal" : ""}</small>
    </div>
    ${focusPt
      ? `<a class="ccc-go" href="#/calendar/${esc(r.dateKey)}" target="_blank" rel="noopener" title="Open this day on the calendar in a new tab">Show day ›</a>`
      : r.dateKey !== viewing ? `<a class="ccc-go" href="#/calendar/${esc(r.dateKey)}" title="Show this day on the calendar">Show day ›</a>` : ""}
  </div>`;
}

function msgHtml(m, viewing, i) {
  const old = m.old ? " is-old" : "";
  if (m.who === "me") return `<div class="ccc-msg is-me${old}">${esc(m.text)}</div>`;
  const rows = rowsOf(m);
  const some = rows.slice(0, CARDS_SHOWN);
  const manyDays = new Set(some.map((r) => r.dateKey)).size > 1;
  return `<div class="ccc-msg is-cc${m.error ? " is-error" : ""}${old}">${textHtml(m.text)}${
    some.length ? `<div class="ccc-cards">${some.map((r) => cardHtml(r, manyDays, viewing)).join("")}</div>` : ""}${
    rows.length > CARDS_SHOWN ? `<p class="ccc-more">Showing ${CARDS_SHOWN} of ${rows.length} bookings. Open as a table to see them all.</p>` : ""}${
    useBarHtml(m, rows, i)}</div>`;
}

// "Use this list": under an answer with two or more patients (or more bookings than fit as cards)
// "Use this list": under an answer with two or more patients (or more bookings than fit as cards)
const DRAFTS = ["sms", "email"];
function useBarHtml(m, rows, i) {
  if (m.error || !rows.length) return "";
  const pts = patientsOf(rows);
  const n = pts.length;
  if (n < 2 && rows.length <= CARDS_SHOWN) return "";
  const nRec = pts.filter((p) => p.pid).length;   // only patients with a record can be texted or emailed
  const can = (k) => !!OFFERS[k] && (!DRAFTS.includes(k) || (canMkt && nRec > 0));
  const offer = can(m.offer) ? m.offer : "";
  const label = (k) => OFFERS[k](DRAFTS.includes(k) ? nRec : n);
  const btn = (what, cls) => `<button type="button" class="${cls}" data-use="${what}">${esc(label(what))}</button>`;
  const more = (k) => (offer !== k && can(k) ? `<button type="button" data-use="${k}">${esc(label(k))}</button>` : "");
  return `<div class="ccc-use" data-i="${i}">
    <span class="ccc-use-n">${n} patient${n === 1 ? "" : "s"}${rows.length > n ? ` · ${rows.length} bookings` : ""}</span>
    ${offer ? btn(offer, "btn-primary sm") : ""}
    ${offer !== "table" ? btn("table", "btn-ghost sm") : ""}
    <details class="ccc-use-more"><summary>More</summary><div class="ccc-use-pop">
      ${more("sms")}${more("email")}
      ${nRec ? `<button type="button" data-use="tag">Tag ${nRec} patient${nRec === 1 ? "" : "s"}…</button>` : ""}
      ${offer !== "chat" ? '<button type="button" data-use="chat">Send to a staff chat</button>' : ""}
      <button type="button" data-use="copy">Copy names</button>
      <button type="button" data-use="csv">Download CSV</button>
    </div></details>
  </div>`;
}

// A list used: saved once per answer (kept 7 days), then opened, sent, or made into an SMS draft.
// The new tab opens straight away, before saving, so the browser doesn't block it.
async function useList(i, what) {
  const m = shown[i];
  if (!m || m.useBusy) return;
  const rows = rowsOf(m);
  const title = shown[i - 1] && shown[i - 1].who === "me" ? shown[i - 1].text : "Concierge list";
  if (what === "copy") { copyListNames(rows); return; }
  if (what === "csv") { downloadListCsv(title, rows); return; }
  const tab = what === "table" || DRAFTS.includes(what) ? window.open("", "_blank") : null;
  const go = (hash) => {
    const url = new URL(hash, location.href).href;
    if (tab) { tab.opener = null; tab.location.href = url; } else window.open(url, "_blank", "noopener");
  };
  m.useBusy = true;
  try {
    let id = m.listId && Date.now() - (m.listAt || 0) < 6 * 864e5 ? m.listId : "";
    if (!id) {
      try {
        id = await saveList({ title, rows });
        m.listId = id;
        m.listAt = Date.now();
      } catch (err) {
        console.error("Concierge list not saved:", err);
        if (tab) tab.close();
        showToast("Couldn't save the list. Try again.");
        return;
      }
    }
    if (what === "table") go(`#/concierge-list/${encodeURIComponent(id)}`);
    else if (what === "chat") sendToChat({ id, title, rows });
    else if (DRAFTS.includes(what)) {
      const kind = what === "sms" ? "SMS" : "email";
      try {
        const r = await callApi({ action: "marketing", op: what === "sms" ? "smsDraftFromList" : "emailDraftFromList", listId: id });
        if (r.problem) throw new Error(r.problem);
        go(`#/tasks/marketing/campaigns/${encodeURIComponent(r.campaignId)}`);
        showToast(`${kind === "SMS" ? "SMS" : "Email"} draft made for ${r.count} patient${r.count === 1 ? "" : "s"}. ` +
          (what === "sms" ? "Write the message and send it from there." : "Choose the email and send it from there."));
      } catch (err) {
        console.error(`${kind} draft not made:`, err);
        if (tab) tab.close();
        showToast(err.code === "FORBIDDEN" ? "Making campaigns needs Marketing access."
          : err.code === "BAD_REQUEST" ? "The server hasn't been updated yet. In Apps Script, deploy a new version."
          : err.message || `Couldn't make the ${kind} draft. Try again.`);
      }
    }
    else if (what === "tag") await tagList(id);
  } finally {
    m.useBusy = false;
  }
}

function draw() {
  if (!panel) return;
  const log = panel.querySelector('[data-role="log"]');
  if (listing && focusPt) {
    log.innerHTML = listHtml();
    const sb = panel.querySelector('[data-role="send"]');
    if (sb) sb.disabled = true;   // back to the chat first
    updateListBtn();
    return;
  }

  if (!shown.length && !busy) {
    log.innerHTML = `<div class="ccc-empty"><p>${focusPt
      ? `Ask about ${esc(focusPt.first)}'s bookings, for example:` : "Ask about bookings on any day, for example:"}</p>
      <div class="ccc-ex">${examples().map((q) => `<button type="button" data-ex="${esc(q)}">${esc(q)}</button>`).join("")}</div></div>`;
  } else {
    const viewing = viewingNow();
    const today = toDateKey();
    let prev = null;
    log.innerHTML = shown.map((m, i) => {
      const k = m.at ? toDateKey(new Date(m.at)) : "";
      // A date line where the day changes (none for a chat that's all from today)
      const line = k && k !== prev && (prev !== null || k !== today)
        ? `<div class="ccc-day"><span>${esc(k === today ? "Today" : dayLabel(k))}</span></div>` : "";
      prev = k || prev;
      return line + msgHtml(m, viewing, i);
    }).join("")
      + (busy ? `<div class="ccc-wait"><span class="ccc-dot"></span><span data-role="status">${esc(status)}</span></div>` : "");
    log.scrollTop = log.scrollHeight;
  }
  const btn = panel.querySelector('[data-role="send"]');
  if (btn) btn.disabled = busy;
  updateListBtn();
}

function reset(remove = false) {
  convo = [];
  shown = [];
  chatId = null;
  listing = false;
  if (!remove) { draw(); return; }   // New chat: a fresh chat (a saved one stays under Chats)
  // Logging out: every chat is forgotten here (they have patient names in them)
  refs.clear();
  refOf.clear();
  dayCache.clear();
  saved.clear();
  lists.clear();
  loaded.clear();
  scope = "calendar";
  focusPt = null;
  canMkt = false;
  if (panel) { panel.remove(); panel = null; }
  document.body.classList.remove("ccc-open", "ccc-pt");
  nudgeCorner(false);
}


// Anything fixed in the bottom-right corner (the staff chat button) moves to the left of the panel while it's open
let nudged = [];
function nudgeCorner(on) {
  nudged.forEach((el) => el.classList.remove("ccc-nudged"));
  nudged = [];
  if (!on) return;
  [[innerWidth - 40, innerHeight - 40], [innerWidth - 40, innerHeight - 100]].forEach(([x, y]) => {
    let el = document.elementFromPoint(x, y);
    while (el && el !== document.body && getComputedStyle(el).position !== "fixed") el = el.parentElement;
    if (!el || el === document.body || el === panel || nudged.includes(el)) return;
    if (el.getBoundingClientRect().width > innerWidth / 2) return;   // a bar across the screen, not a button
    el.classList.add("ccc-nudged");
    nudged.push(el);
  });
}

function close() {
  if (!panel) return;
  panel.hidden = true;
  document.body.classList.remove("ccc-open", "ccc-pt");
  nudgeCorner(false);
}

function build() {
  panel = document.createElement("aside");
  panel.className = "ccc";
  panel.hidden = true;   // shown by openConciergeChat, once the corner has been checked
  panel.setAttribute("aria-label", "Concierge");
  panel.innerHTML = `
    <div class="ccc-head">
      <div class="ccc-title"><span class="ccc-spark">${SPARK}</span>
        <div><h3>Concierge</h3><p>Ask about bookings</p></div></div>
      <div class="ccc-acts">
        <button type="button" class="btn-ghost sm icon-only ccc-hist" data-cc="list" hidden aria-label="Your chats" title="Your chats">${CLOCK}<span class="ccc-hist-n"></span></button>
        <button type="button" class="btn-ghost sm" data-cc="new">New chat</button>
        <button type="button" class="btn-ghost sm icon-only" data-cc="close" aria-label="Close" title="Close">×</button>
      </div>
    </div>
    <div class="ccc-log" data-role="log" aria-live="polite"></div>
    <form class="ccc-ask" data-role="ask">
      <textarea rows="1" maxlength="600" placeholder="Ask about bookings…" aria-label="Your question"></textarea>
      <button type="submit" class="btn-primary sm" data-role="send">Ask</button>
    </form>
    <p class="ccc-foot">From the Day Sheet as last uploaded, plus bookings added in the portal. Bookings and patient names are sent to Claude to answer.</p>`;
  document.body.appendChild(panel);
  const ta = panel.querySelector("textarea");
  const grow = () => { ta.style.height = "auto"; ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`; };
  ta.addEventListener("input", grow);
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); panel.querySelector('[data-role="ask"]').requestSubmit(); }
  });
  panel.querySelector('[data-role="ask"]').addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy || !ta.value.trim()) return;
    const q = ta.value;
    ta.value = "";
    grow();
    send(q);
  });
  panel.addEventListener("click", (e) => {
    const ex = e.target.closest("[data-ex]");
    if (ex) { send(ex.dataset.ex); return; }
    const use = e.target.closest("[data-use]");
    if (use) {
      const bar = use.closest("[data-i]");
      const d = use.closest("details");
      if (d) d.open = false;
      if (bar) useList(Number(bar.dataset.i), use.dataset.use);
      return;
    }

    const del = e.target.closest("[data-chatdel]");
    if (del) { deleteChat(del.dataset.chatdel); return; }
    const pick = e.target.closest("[data-chat]");
    if (pick) { openSavedChat(pick.dataset.chat); return; }
    const b = e.target.closest("[data-cc]");
    if (!b) return;
    if (b.dataset.cc === "close") close();
    else if (b.dataset.cc === "new") newChat();
    else if (b.dataset.cc === "list" && !busy) { listing = !listing; draw(); }
  });
  panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } });
}

// The drawer on the right, under the portal's top bar. On a patient's page the page makes room for it (styles.css),
// so the patient's page can still be scrolled and read while asking.
function showSide() {
  checkMkt();
  const tb = document.querySelector(".topbar");
  const top = tb && getComputedStyle(tb).position !== "static" ? Math.round(tb.getBoundingClientRect().bottom) : 0;
  panel.style.top = `${Math.max(0, top)}px`;
  if (panel.hidden) nudgeCorner(true);   // checked before the panel covers the corner
  panel.hidden = false;
  document.body.classList.add("ccc-open");
  document.body.classList.toggle("ccc-pt", !!focusPt);
  document.documentElement.style.setProperty("--ccc-w", `${panel.offsetWidth}px`);
  draw();
  panel.querySelector("textarea").focus();
}

// Opened from the calendar's Concierge button. The chat stays while you're on the calendar, even if it's closed and opened again.
export function openConciergeChat() {
  if (busy && scope !== "calendar") { showToast("The Concierge is still answering a question about a patient. Try again in a moment."); return; }
  if (!panel) build();
  useScope("calendar");
  focusPt = null;
  labels();
  showSide();
}

// Opened from a patient's page: the same drawer, about that patient. Each patient has their own chat.
// The button again closes it.
export function openPatientConcierge(patient) {
  if (!patient || !patient.id) return;
  const next = `patient:${patient.id}`;
  if (panel && !panel.hidden && scope === next) { close(); return; }
  if (busy && scope !== next) { showToast("The Concierge is still answering another question. Try again in a moment."); return; }
  if (!panel) build();
  useScope(next);
  const ids = [...new Set([patient.id, ...patientIds(patient)].filter(Boolean).map((s) => String(s).trim().toLowerCase()))];
  focusPt = {
    id: String(patient.id), pttId: String(patient.pttId || ""), name: String(patient.name || "this patient"),
    first: String(patient.firstName || String(patient.name || "").split(" ")[0] || "them"), ids,
  };
  labels();
  showSide();
  loadHistory(next, focusPt.id);
}

// Still on the page it was opened from: the calendar, or this patient's page (by any of their IDs)
function onItsPage() {
  if (!focusPt) return /^#\/calendar(\/|$)/.test(location.hash);
  const m = /^#\/patient\/([^/]+)/.exec(location.hash);
  if (!m) return false;
  let id = m[1];
  try { id = decodeURIComponent(id); } catch { /* left as it is */ }
  return focusPt.ids.includes(id.trim().toLowerCase());
}
// Leaving that page closes it; logging out forgets the chats
window.addEventListener("hashchange", () => { if (panel && !panel.hidden && !onItsPage()) close(); });auth.onAuthStateChanged((u) => { if (!u) reset(true); });

// Use this list → Tag these patients: a patient tag on everyone with a record.
// Email flows and email campaigns can then use "Patient tag is …" as a rule.
async function tagList(listId) {
  let names = [];
  try {
    const d = await getDoc(doc(db, "ui_settings", "patient_tags"));
    names = (d.exists() && Array.isArray(d.data().tags) ? d.data().tags : [])
      .map((t) => String((t && t.label) || "")).filter(Boolean);
  } catch { /* typing a tag still works */ }
  const label = await askTag(names);
  if (!label) return;
  try {
    const r = await callApi({ action: "recall", op: "tagMany", listId, label });
    if (r.problem) throw new Error(r.problem);
    const bits = [];
    if (r.already) bits.push(`${r.already} already had it`);
    if (r.full) bits.push(`${r.full} have 20 tags already`);
    if (r.noRecord) bits.push(`${r.noRecord} with no patient record`);
    showToast(`Tagged ${r.tagged} patient${r.tagged === 1 ? "" : "s"} "${r.tag}"${r.made ? " (a new tag)" : ""}` +
      (bits.length ? `. Not tagged: ${bits.join(", ")}.` : "."));
  } catch (err) {
    console.error("Tag not added:", err);
    showToast(err.code === "FORBIDDEN" ? "Tagging patients needs Edit patient details (or Recall) access."
      : err.code === "BAD_REQUEST" ? "The server hasn't been updated yet. In Apps Script, deploy a new version."
      : err.message || "Couldn't add the tag. Try again.");
  }
}

// → the tag's name, or "" if cancelled
function askTag(names) {
  return new Promise((resolve) => {
    let out = "";
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog";
    const listId = "ccTags_" + Math.random().toString(36).slice(2, 8);
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Tag these patients</h3>
          <p>Choose a tag or type a new one. An Email flow or campaign can use it with the rule "Patient tag".</p></div>
        <label class="lh-field"><span class="lh-label">Tag</span>
          <input class="fe-input" name="tag" maxlength="40" list="${listId}" placeholder="e.g. Vibro Oct follow-up" autocomplete="off" /></label>
        <datalist id="${listId}">${names.map((n) => `<option value="${esc(n)}"></option>`).join("")}</datalist>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Add tag</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = form.elements.tag.value.replace(/\s+/g, " ").trim();
      if (v.length < 2) { err.textContent = "Type the tag first."; err.hidden = false; return; }
      out = v;
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    dlg.showModal();
    form.elements.tag.focus();
  });
}
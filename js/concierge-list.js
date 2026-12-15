// Concierge lists: a list the Concierge found (its booking cards), saved so it can be opened as a table in a new tab,
// sent to a staff chat, copied or downloaded. concierge_lists/{uid}__{random}: kept 7 days (Firestore TTL on expireAt).
// Anyone with Calendar access can open a list's link (so it can be shared in a chat). Nobody can change a saved list.
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, setDoc, serverTimestamp, Timestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { clockToMin } from "./shift.js";
import { escapeHtml as esc, parseDateKey, showToast } from "./utils.js";

export const LIST_DAYS = 7;
const MAX_ROWS = 250;

const dayLabel = (k) => {
  const d = parseDateKey(k);
  return d ? d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : "";
};
const longDate = (d) => d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

/* ---------- The list's rows ---------- */

// One booking in the list's own shape. Takes a Concierge booking ({ patientId, patientName, dateKey, staff, … }) or a list row.
export function toListRow(r = {}) {
  const time = String(r.time || "").slice(0, 20);
  const raw = r.sort ?? r.sortMinutes;
  const n = Number(raw);
  const sort = raw !== undefined && raw !== null && raw !== "" && Number.isFinite(n) ? n : ((time ? clockToMin(time) : null) ?? 0);
  const date = String(r.date ?? r.dateKey ?? "");
  return {
    pid: String(r.pid ?? r.patientId ?? "").trim().slice(0, 120),
    name: String(r.name ?? r.patientName ?? "").trim().slice(0, 120) || "Unknown patient",
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
    time, sort,
    services: (Array.isArray(r.services) ? r.services : []).map(String).slice(0, 8),
    clinician: String(r.clinician ?? r.staff ?? "").slice(0, 80),
    status: String(r.status || "").slice(0, 40),
  };
}
const whenKey = (r) => `${r.date || "9999-99-99"}|${String(Math.max(0, Math.round(r.sort))).padStart(4, "0")}`;
const byWhen = (a, b) => whenKey(a).localeCompare(whenKey(b));

// One entry per patient (by patient ID, or by name when a booking has no ID), each with their bookings in order
export function patientsOf(list) {
  const map = new Map();
  (list || []).map(toListRow).forEach((r) => {
    const k = r.pid ? `id:${r.pid.toLowerCase()}` : `name:${r.name.toLowerCase()}`;
    const p = map.get(k) || { pid: r.pid, name: r.name, bookings: [], services: [], clinicians: [] };
    map.set(k, p);
    p.bookings.push(r);
    r.services.forEach((s) => { if (!p.services.includes(s)) p.services.push(s); });
    if (r.clinician && !p.clinicians.includes(r.clinician)) p.clinicians.push(r.clinician);
  });
  return [...map.values()].map((p) => { p.bookings.sort(byWhen); return p; });
}

/* ---------- Saving, copying, downloading ---------- */

export async function saveList({ title, rows }) {
  const u = auth.currentUser;
  if (!u) throw new Error("Your session has ended. Log in again.");
  const id = `${u.uid}__${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  await setDoc(doc(db, "concierge_lists", id), {
    uid: u.uid, title: String(title || "Concierge list").slice(0, 200),
    rows: (rows || []).slice(0, MAX_ROWS).map(toListRow),
    createdAt: serverTimestamp(), expireAt: Timestamp.fromMillis(Date.now() + LIST_DAYS * 864e5),
  });
  return id;
}

export function copyListNames(list) {
  const names = patientsOf(list).map((p) => p.name);
  const done = () => showToast(`${names.length} name${names.length === 1 ? "" : "s"} copied`);
  const fail = () => showToast("Couldn't copy. Use Download CSV instead.");
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(names.join("\n")).then(done, fail);
  else fail();
}

// A cell for the CSV. Anything starting like a formula is kept as text, so a spreadsheet can't run it.
const cell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const fileName = (t) => String(t || "Concierge list").replace(/[^A-Za-z0-9 _.-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Concierge list";

export function downloadListCsv(title, list) {
  const rows = (list || []).map(toListRow).sort(byWhen);
  const lines = [["Patient", "Patient ID", "Date", "Time", "Treatment", "Clinician", "Status"].join(",")]
    .concat(rows.map((r) => [r.name, r.pid, r.date, r.time, r.services.join("; "), r.clinician, r.status].map(cell).join(",")));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  a.download = `${fileName(title)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------- Sending to a staff chat ---------- */

function chatText(title, list, note) {
  const pts = patientsOf(list);
  const head = `${note ? `${note}\n\n` : ""}Concierge list: ${title}\n${pts.length} patient${pts.length === 1 ? "" : "s"}:`;
  const lines = [];
  let len = head.length;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const b = p.bookings[0];
    const when = b && b.date ? ` · ${dayLabel(b.date)}${b.time ? ` ${b.time}` : ""}${p.bookings.length > 1 ? ` (+${p.bookings.length - 1})` : ""}` : "";
    const line = `• ${p.name}${when}${p.services.length ? ` · ${p.services.slice(0, 2).join(", ")}` : ""}`;
    if (len + line.length > 3700) { lines.push(`+ ${pts.length - i} more in the list`); break; }
    lines.push(line);
    len += line.length + 1;
  }
  return `${head}\n${lines.join("\n")}`;
}

// Choose one of your chats; the list goes as a message with a link to the table
export async function sendToChat({ id, title, rows, staff = null }) {
  const me = auth.currentUser && auth.currentUser.uid;
  if (!me) return;
  // Your name on the message (the panel isn't given it: the top bar shows it)
  const myName = String((staff && staff.name) || (document.getElementById("staff-name") || {}).textContent || "").trim();
  const n = patientsOf(rows).length;
  let stop = () => {};
  const dlg = document.createElement("dialog");
  dlg.className = "dialog ccl-pick";
  dlg.innerHTML = `<div class="dialog-body">
    <h2 class="serif">Send to a staff chat</h2>
    <p class="muted">${n} patient${n === 1 ? "" : "s"}, with a link to the list. The link works for ${LIST_DAYS} days, for anyone with Calendar access.</p>
    <label class="field"><span>Add a note (optional)</span>
      <input type="text" maxlength="300" data-role="note" placeholder="Can you call these about the Hydrate promo?"></label>
    <div class="ccl-chats" data-role="chats"><p class="muted">Loading your chats…</p></div>
    <div class="dialog-actions"><button type="button" class="btn-ghost" data-close>Cancel</button></div>
  </div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => { stop(); dlg.remove(); });
  dlg.showModal();
  const box = dlg.querySelector('[data-role="chats"]');

  let api;
  try { api = await import("./chat-api.js"); }
  catch (err) { console.error("Chat not loaded:", err); box.innerHTML = '<p class="muted">The chat couldn\'t load. Refresh and try again.</p>'; return; }
  const nameOf = (c) => (c.kind === "group" ? c.name || "Group"
    : c.kind === "help" ? (c.members[0] === me ? "Help (the Admins)" : `Help · ${c.names[c.members[0]] || "Staff"}`)
    : c.names[c.members.find((u) => u !== me)] || "Staff");
  let chats = [];
  let sending = false;
  stop = api.watchChats(me, false, (list) => {
    chats = list.filter((c) => !api.isHiddenFor(c, me))
      .sort((a, b) => (b.lastAt ? b.lastAt.getTime() : 0) - (a.lastAt ? a.lastAt.getTime() : 0));
    if (sending) return;
    box.innerHTML = chats.length ? chats.map((c) => `<button type="button" class="ccl-chat" data-chat="${esc(c.id)}">
        <b>${esc(nameOf(c))}</b>${c.lastText ? `<small>${esc(c.lastText)}</small>` : ""}</button>`).join("")
      : '<p class="muted">You don\'t have any chats yet. Start one from the chat button, then send the list.</p>';
  }, (err) => {
    console.error("Chats not read:", err);
    box.innerHTML = '<p class="muted">Your chats couldn\'t be read. Try again.</p>';
  });

  dlg.addEventListener("click", async (e) => {
    if (e.target === dlg || e.target.closest("[data-close]")) { dlg.close(); return; }
    const b = e.target.closest("[data-chat]");
    if (!b || sending) return;
    const chat = chats.find((c) => c.id === b.dataset.chat);
    if (!chat) return;
    sending = true;
    box.querySelectorAll("button").forEach((x) => { x.disabled = true; });
    b.querySelector("b").textContent = "Sending…";
    try {
      const note = dlg.querySelector('[data-role="note"]').value.trim();
      await api.sendMessage(chat, chatText(title, rows, note),
        { hash: `#/concierge-list/${id}`, label: "Open the list" }, { name: myName });
      showToast(`Sent to ${nameOf(chat)}`);
      dlg.close();
    } catch (err) {
      console.error("List not sent:", err);
      showToast("Couldn't send it. Try again.");
      sending = false;
      box.querySelectorAll("button").forEach((x) => { x.disabled = false; });
      b.querySelector("b").textContent = nameOf(chat);
    }
  });
}

/* ---------- The table: #/concierge-list/<id> ---------- */

const stateHtml = (title, msg) => `<div class="state"><strong>${esc(title)}</strong>${esc(msg)}</div>`;

export async function mountConciergeList(container, id, { staff } = {}) {
  const root = document.createElement("section");
  root.className = "page wide ccl-page";
  root.innerHTML = '<div class="skeleton sm"></div>';
  container.replaceChildren(root);

  let data = null;
  try {
    const s = await getDoc(doc(db, "concierge_lists", String(id || "")));
    data = s.exists() ? s.data() : null;
  } catch (err) {
    console.error("Concierge list not read:", err);
    if (root.isConnected) {
      root.innerHTML = stateHtml("Couldn't open this list", err.code === "permission-denied"
        ? "Opening Concierge lists needs Calendar access." : "Check your connection and try again.");
    }
    return;
  }
  if (!root.isConnected) return;
  const exp = data && data.expireAt && data.expireAt.toDate ? data.expireAt.toDate() : null;
  if (!data || (exp && exp < new Date())) {
    root.innerHTML = stateHtml("This list has expired", `Concierge lists are kept for ${LIST_DAYS} days. Ask the Concierge again for a fresh one.`);
    return;
  }

  const rows = (Array.isArray(data.rows) ? data.rows : []).map(toListRow);
  const title = String(data.title || "Concierge list");
  const made = data.createdAt && data.createdAt.toDate ? data.createdAt.toDate() : null;
  const pts = patientsOf(rows);
  document.title = `${title.slice(0, 60)} · Concierge list`;

  let view = pts.length < rows.length ? "patients" : "bookings";
  let q = "";
  let sortKey = "when";
  let dir = 1;
  let visible = rows;   // what Copy names and CSV use

  root.innerHTML = `
    <div class="ccl-head">
      <p class="eyebrow">Concierge list</p>
      <h2 class="serif">${esc(title)}</h2>
      <p class="ccl-meta">${pts.length} patient${pts.length === 1 ? "" : "s"} · ${rows.length} booking${rows.length === 1 ? "" : "s"}${
        made ? ` · made ${esc(longDate(made))}` : ""}${exp ? ` · kept until ${esc(longDate(exp))}` : ""}.
        Bookings as they were when the Concierge looked them up.</p>
    </div>
    <div class="ccl-bar">
      <input type="search" class="ccl-search" placeholder="Search names, treatments, clinicians…" aria-label="Search the list">
      <div class="ccl-seg" role="group" aria-label="Show">
        <button type="button" data-view="patients">One row per patient</button>
        <button type="button" data-view="bookings">Every booking</button>
      </div>
      <button type="button" class="btn-ghost sm" data-act="copy">Copy names</button>
      <button type="button" class="btn-ghost sm" data-act="csv">Download CSV</button>
      <button type="button" class="btn-primary sm" data-act="chat">Send to a staff chat</button>
    </div>
    <div class="ccl-wrap" data-role="table"></div>
    <p class="ccl-count" data-role="count"></p>`;

  const tableBox = root.querySelector('[data-role="table"]');
  const countEl = root.querySelector('[data-role="count"]');
  const ptLink = (p) => (p.pid
    ? `<a href="#/patient/${encodeURIComponent(p.pid)}" target="_blank" rel="noopener">${esc(p.name)}</a>` : esc(p.name));
  const th = (key, label) => `<th aria-sort="${sortKey === key ? (dir > 0 ? "ascending" : "descending") : "none"}">
    <button type="button" data-sort="${key}">${label}</button></th>`;

  function draw() {
    root.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (text) => words.every((w) => text.toLowerCase().includes(w));
    const sorter = (keys) => (a, b) => keys[sortKey](a).localeCompare(keys[sortKey](b), "en-AU") * dir;

    if (view === "patients") {
      const keys = {
        when: (p) => whenKey(p.bookings[0]), name: (p) => p.name.toLowerCase(),
        count: (p) => String(p.bookings.length).padStart(4, "0"),
        tx: (p) => p.services.join(", ").toLowerCase(), who: (p) => p.clinicians.join(", ").toLowerCase(),
      };
      if (!keys[sortKey]) sortKey = "when";
      const list = pts.filter((p) => hit(`${p.name} ${p.services.join(" ")} ${p.clinicians.join(" ")} ${
        p.bookings.map((b) => dayLabel(b.date)).join(" ")}`)).sort(sorter(keys));
      visible = list.flatMap((p) => p.bookings);
      tableBox.innerHTML = list.length ? `<table class="ccl-table">
        <thead><tr>${th("name", "Patient")}${th("count", "Bookings")}${th("when", "When")}${th("tx", "Treatments")}${th("who", "Clinicians")}</tr></thead>
        <tbody>${list.map((p) => {
          const b = p.bookings[0];
          return `<tr><td>${ptLink(p)}</td><td>${p.bookings.length}</td>
            <td>${esc(b.date ? `${dayLabel(b.date)}${b.time ? ` ${b.time}` : ""}` : "—")}${
              p.bookings.length > 1 ? ` <small>+${p.bookings.length - 1} more</small>` : ""}</td>
            <td>${esc(p.services.join(", ") || "—")}</td><td>${esc(p.clinicians.join(", ") || "—")}</td></tr>`;
        }).join("")}</tbody></table>` : '<p class="ccl-none">Nothing matches that search.</p>';
      countEl.textContent = words.length ? `Showing ${list.length} of ${pts.length} patients` : "";
    } else {
      const keys = {
        when: (r) => whenKey(r), name: (r) => r.name.toLowerCase(), tx: (r) => r.services.join(", ").toLowerCase(),
        who: (r) => r.clinician.toLowerCase(), status: (r) => r.status.toLowerCase(),
      };
      if (!keys[sortKey]) sortKey = "when";
      const list = rows.filter((r) => hit(`${r.name} ${r.services.join(" ")} ${r.clinician} ${r.status} ${dayLabel(r.date)}`)).sort(sorter(keys));
      visible = list;
      tableBox.innerHTML = list.length ? `<table class="ccl-table">
        <thead><tr>${th("when", "Date and time")}${th("name", "Patient")}${th("tx", "Treatment")}${th("who", "Clinician")}${th("status", "Status")}</tr></thead>
        <tbody>${list.map((r) => `<tr>
          <td>${esc(r.date ? dayLabel(r.date) : "—")}${r.time ? ` <small>${esc(r.time)}</small>` : ""}</td>
          <td>${ptLink(r)}</td><td>${esc(r.services.join(", ") || "—")}</td>
          <td>${esc(r.clinician || "—")}</td><td>${esc(r.status || "")}</td></tr>`).join("")}</tbody></table>`
        : '<p class="ccl-none">Nothing matches that search.</p>';
      countEl.textContent = words.length ? `Showing ${list.length} of ${rows.length} bookings` : "";
    }
  }

  root.querySelector(".ccl-search").addEventListener("input", (e) => { q = e.target.value; draw(); });
  root.addEventListener("click", (e) => {
    const v = e.target.closest("[data-view]");
    if (v) { view = v.dataset.view; sortKey = "when"; dir = 1; draw(); return; }
    const s = e.target.closest("[data-sort]");
    if (s) { if (sortKey === s.dataset.sort) dir = -dir; else { sortKey = s.dataset.sort; dir = 1; } draw(); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "copy") copyListNames(visible);
    else if (a.dataset.act === "csv") downloadListCsv(title, visible);
    else if (a.dataset.act === "chat") sendToChat({ id, title, rows, staff });
  });
  draw();
}
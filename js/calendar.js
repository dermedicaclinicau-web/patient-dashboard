import { fetchDayAppointments } from "./appointments.js";
import { fetchDayBadges } from "./calendar-badges.js";
import { loadCheckRules, patientVisits, checkBooking } from "./treatment-check.js";
import { logout } from "./auth.js";
import { openEndOfDay, endOfDayStatus } from "./end-of-day.js";
import { minToText } from "./shift.js";
import {
  escapeHtml, hueFromString, toDateKey, parseDateKey, addDays,
  formatLongDate, formatShortDate, formatUpdated, showToast,
} from "./utils.js";
import { can } from "./perms.js";
import { confirmDialog } from "./dialog.js";
import { openBookingDialog } from "./booking-dialog.js";
import { openConcierge, loadConciergeDay } from "./concierge-panel.js";
import { removeManualAppt } from "./manual-appts.js";
import { openBillingSheets } from "./billing-sheets.js";
import { openApptEdit, changeClass, changeTagsHtml } from "./appt-edit.js";
import { photosOnDate, canSeePhotos } from "./patient-photos-api.js";
import { openPhotoSet } from "./patient-photos.js";

// Column order, left to right. Each entry matches any staff name that CONTAINS it as whole words
// (capitals, dots and spaces don't matter): "Teh" matches "Dr Joanna Teh" and "Dr. Teh".
// Staff not listed come next, A–Z. "Unassigned" is always last.
const STAFF_ORDER = ["Teh", "Jacquie", "Allie", "Dermedica Clinician", "Park Room"];

// [header background, header underline]
const COLUMN_COLOURS = [
  ["#f8f0cf", "#e9d98f"], ["#ecf6d6", "#cfe6a1"], ["#ecdcf7", "#c9a6e8"],
  ["#d9f4ef", "#9fded3"], ["#d9f5dc", "#a3e0aa"], ["#fde4d9", "#f3b79d"], ["#dde8fb", "#a9c3f0"],
];

const ICON_CAL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`;
const ICON_REFRESH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`;
const ICON_EDIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>`;

export function mountCalendar(container, param) {
  let dateKey = parseDateKey(param) ? param : toDateKey();
  const cache = new Map(); // dateKey -> data, for this visit only
  const badgeCache = new Map(); // dateKey -> badgesFor(), for this visit only
  const soonCache = new Map();  // dateKey -> Map(patient ID -> their visits), for the "! Too soon" badges
  const ccCache = new Map();    // dateKey -> the Concierge's day (or null), for the "! Check Concierge" badges
  const photoCache = new Map(); // dateKey -> that day's patient photos, for the "Photos" badges
  let seq = 0;

  container.innerHTML = `
    <section class="page wide">
      <div class="page-head"><h2>Daily Schedule</h2></div>

      <div class="cal-toolbar">
        <div class="cal-nav">
          <button type="button" class="btn-ghost icon-only" data-nav="prev" aria-label="Previous day">‹</button>
          <button type="button" class="btn-ghost" data-nav="today">Today</button>
          <button type="button" class="btn-ghost icon-only" data-nav="next" aria-label="Next day">›</button>
          <div class="date-picker" role="button" tabindex="0" aria-label="Choose a date">
            ${ICON_CAL}<span class="date-label"></span>
            <input type="date" class="date-input" tabindex="-1" aria-hidden="true" />
          </div>
        </div>

        <div class="cal-title">
          <h3 class="cal-heading"></h3>
          <p class="cal-updated"></p>
        </div>

        <div class="cal-actions">
          ${can("calendar.book") ? '<button type="button" class="btn-primary cal-addbook" data-addbook>+ Add booking</button>' : ""}
          ${can("calendar.billing") ? '<button type="button" class="btn-ghost" data-printsheets>Print billing sheets</button>' : ""}
          <button type="button" class="btn-ghost cal-concierge" data-concierge><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/><path d="M19 17l.7 2.1L22 20l-2.3.9L19 23l-.7-2.1L16 20l2.3-.9z"/></svg><span>Concierge</span></button>
          <button type="button" class="btn-ghost cal-refresh">${ICON_REFRESH}<span>Refresh</span></button>
        </div>
      </div>

      <div class="cal-board"></div>
    </section>`;

  const q = (sel) => container.querySelector(sel);
  const heading = q(".cal-heading");
  const updated = q(".cal-updated");
  const dateLabel = q(".date-label");
  const dateInput = q(".date-input");
  const datePicker = q(".date-picker");
  const todayBtn = q("[data-nav='today']");
  const refreshBtn = q(".cal-refresh");
  const board = q(".cal-board");
  let shown = [];   // the day's appointments on the board (to find a booking to edit)

  function renderHeader() {
    const d = parseDateKey(dateKey);
    heading.textContent = formatLongDate(d);
    dateLabel.textContent = formatShortDate(d);
    dateInput.value = dateKey;
    todayBtn.classList.toggle("is-today", dateKey === toDateKey());
    // Update the URL without re-running the router
    history.replaceState(null, "", `#/calendar/${dateKey}`);
  }

  async function load(force = false) {
    const mySeq = ++seq;
    if (force) { badgeCache.delete(dateKey); soonCache.delete(dateKey); ccCache.delete(dateKey); photoCache.delete(dateKey); }
    renderHeader();

    if (!force && cache.has(dateKey)) {
      refreshBtn.disabled = false;
      renderBoard(cache.get(dateKey));
      return;
    }

    board.innerHTML = skeletonBoard();
    updated.textContent = "Loading…";
    refreshBtn.disabled = true;

    try {
      const data = await fetchDayAppointments(dateKey);
      if (mySeq !== seq) return; // user already moved to another day
      cache.set(dateKey, data);
      renderBoard(data);
    } catch (err) {
      if (mySeq !== seq) return;
      console.error("Calendar load failed:", err);
      updated.textContent = "";
      board.innerHTML = errorState(err);
    } finally {
      if (mySeq === seq) refreshBtn.disabled = false;
    }
  }

  function renderBoard(data) {
    updated.textContent = data.lastUpdated
      ? `Data last uploaded: ${formatUpdated(new Date(data.lastUpdated))}`
      : "";

    const appts = data.appointments || [];
    shown = appts;
    if (!appts.length) {
      board.innerHTML = `<div class="state"><strong>No appointments</strong>Nothing is scheduled for this day.</div>`;
      return;
    }

    appts.forEach((a, i) => { a._i = i; }); // lets badges find their card later
    const byStaff = new Map();
    for (const a of appts) {
      if (!byStaff.has(a.staff)) byStaff.set(a.staff, []);
      byStaff.get(a.staff).push(a);
    }

    board.innerHTML = `<div class="cal-columns">${
      sortStaff([...byStaff.keys()]).map((name) => staffColumn(name, byStaff.get(name))).join("")
    }</div>`;

    paintEod();
    loadBadges(appts);
  }

  // The red End of Day button under the logged-in clinician's column (today only)
  function paintEod() {
    if (!board.isConnected) return;
    const slots = [...board.querySelectorAll(".cal-eod-slot")];
    slots.forEach((el) => { el.innerHTML = ""; });
    const s = endOfDayStatus();
    if (!s.show || !s.name || dateKey !== toDateKey()) return;
    const slot = slots.find((el) => isMyColumn(el.dataset.eodCol, s.name, s.apptName));
    if (slot) slot.innerHTML = eodButtonHtml(s);
  }

  // Follows the day as it goes: red → flashing → Day ended (checked every minute, and straight after saving)
  const onEodStatus = () => {
    if (!board.isConnected) { window.removeEventListener("eod:status", onEodStatus); return; }
    paintEod();
  };
  window.addEventListener("eod:status", onEodStatus);

  // Notes saved as Draft or Reviewed in their own tab: this day's badges are read again
  let notesBc = null;
  try { notesBc = new BroadcastChannel("dm-notes"); } catch { notesBc = null; }
  if (notesBc) notesBc.onmessage = (e) => {
    if (!board.isConnected) { notesBc.close(); return; }
    if (!e.data || e.data.type !== "notes-saved" || !shown.length) return;
    badgeCache.delete(dateKey);
    loadBadges(shown);
  };
  // A consent saved in another tab: the warnings are checked again
  let formsBc = null;
  try { formsBc = new BroadcastChannel("dm-forms"); } catch { formsBc = null; }
  if (formsBc) formsBc.onmessage = (e) => {
    if (!board.isConnected) { formsBc.close(); return; }
    const m = e.data || {};
    if (m.type !== "form-saved" || m.category !== "consent" || !shown.length) return;
    badgeCache.delete(dateKey);
    loadBadges(shown);
  };
    // Badges load after the schedule is shown, so they never slow it down
  async function loadBadges(appts) {
    const key = dateKey;
    const mySeq = seq;
    try {
      let badgesFor = badgeCache.get(key);
      if (!badgesFor) {
        badgesFor = await fetchDayBadges(key, appts);
        badgeCache.set(key, badgesFor);
      }
      if (mySeq !== seq || !board.isConnected) return; // user moved to another day

      board.querySelectorAll(".appt[data-i]").forEach((card) => {
        const a = appts[Number(card.dataset.i)];
        const slot = card.querySelector(".appt-badges");
        if (!a || !slot) return;
        const rows = String(card.dataset.rows || card.dataset.i).split(",").map(Number).map((i) => appts[i]).filter(Boolean);
        slot.innerHTML = badgesFor(a).map(badgeHtml).join("")
          + (badgesFor.consentFor ? badgesFor.consentFor(rows).map(noConsentHtml).join("") : "");
      });
    } catch (err) {
      console.warn("Calendar badges failed:", err);
    }
    if (mySeq === seq && board.isConnected) {
      paintSoon(appts, key, mySeq);
      paintConcierge(appts, key, mySeq);
      paintPhotos(appts, key, mySeq);
    }
  }

  // Each card's live bookings: who and which services (cancelled and no-show left out)
  function cardsOf(appts) {
    return [...board.querySelectorAll(".appt[data-i]")].map((card) => {
      const rows = String(card.dataset.rows || card.dataset.i).split(",").map(Number).map((i) => appts[i]).filter(Boolean)
        .filter((a) => !/cancel|no.?show|\bdna\b|did not attend/i.test(String(a.status || "")));
      return {
        card,
        pid: rows.length ? String(rows[0].patientId || "").trim() : "",
        name: rows.length ? String(rows[0].patientName || "") : "",
        services: rows.flatMap((a) => a.services || []),
      };
    }).filter((c) => c.pid && c.services.length);
  }

  // "! Too soon" / "! Check": today and later. One read per patient, six at a time, after the other badges.
  async function paintSoon(appts, key, mySeq) {
    if (key < toDateKey()) return;
    const cards = cardsOf(appts);
    if (!cards.length) return;
    let look;
    try { look = await loadCheckRules(); } catch (err) { console.warn("Too-soon check: rules not read", err); return; }
    if (!look || mySeq !== seq || !board.isConnected) return;   // no look: Categories and rules not set up yet

    const hist = soonCache.get(key) || new Map();
    soonCache.set(key, hist);
    const todo = [...new Set(cards.map((c) => c.pid))].filter((p) => !hist.has(p));
    for (let i = 0; i < todo.length; i += 6) {
      await Promise.all(todo.slice(i, i + 6).map(async (pid) => {
        const c = cards.find((x) => x.pid === pid);
        try { hist.set(pid, await patientVisits({ id: pid, pttId: pid, name: c.name, mergedIds: [] })); }
        catch (err) { console.warn("Too-soon check: visits not read for", pid, err); hist.set(pid, null); }
      }));
      if (mySeq !== seq || !board.isConnected) return;   // moved to another day
    }

    cards.forEach(({ card, pid, services }) => {
      const slot = card.querySelector(".appt-badges");
      if (!slot) return;
      slot.querySelectorAll(".cb-soon").forEach((n) => n.remove());
      const h = hist.get(pid);
      if (!h || !h.found) return;
      const res = checkBooking(look, { dateKey: key, services }, h.visits);
      if (res.stop || res.check) slot.insertAdjacentHTML("beforeend", tooSoonHtml(res));
    });
  }

  // "! Check Concierge": patients booked this day who the Concierge suggests adding something for (today and later)
  async function paintConcierge(appts, key, mySeq) {
    if (key < toDateKey()) return;
    let day = ccCache.get(key);
    if (day === undefined) {
      try { day = await loadConciergeDay(key); } catch (err) { console.warn("Concierge badges not read:", err); day = null; }
      ccCache.set(key, day);
    }
    if (!day || mySeq !== seq || !board.isConnected) return;
    const byId = new Map();
    [...(day.coming || []), ...(day.done || []).filter((x) => x.group === "coming")].forEach((x) => [x.pid, x.ptt, ...(x.ptts || [])].forEach((id) => {
      const k = String(id || "").trim().toLowerCase();
      if (k && !byId.has(k)) byId.set(k, x);
    }));
    board.querySelectorAll(".appt[data-i]").forEach((card) => {
      const slot = card.querySelector(".appt-badges");
      if (!slot) return;
      slot.querySelectorAll(".cb-cc").forEach((n) => n.remove());
      const a = appts[Number(card.dataset.i)];
      const x = a && byId.get(String(a.patientId || "").trim().toLowerCase());
      if (!x) return;
      const lg = (day.log || {})[`${x.pid}|${x.catId}`];
      if (lg && lg.outcome === "not_now") return;
      if (lg && lg.outcome === "booked") {
        slot.insertAdjacentHTML("beforeend", `<button type="button" class="cb cb-cc is-booked" data-action="concierge"
          data-pid="${escapeHtml(x.pid)}" title="${escapeHtml(`Concierge: ${x.cat} booked by ${lg.by || "staff"}. Check it's in Timely.`)}">✓ Concierge booked</button>`);
        return;
      }
      const tip = [
        `Concierge: add ${x.cat} ${x.side === "before" ? "before" : "after"} this visit, with ${x.staff} at ${x.start}.`,
        (x.ai && x.ai.why) || x.say || "",
        "Tap to open the Concierge.",
      ].filter(Boolean).join("\n");
      slot.insertAdjacentHTML("beforeend", `<button type="button" class="cb cb-cc" data-action="concierge"
        data-pid="${escapeHtml(x.pid)}" title="${escapeHtml(tip)}">! Check Concierge</button>`);
    });
  }
  // "Photos": before-and-after photos with this day as their treatment date (staff with clinical access only)
  const photosOf = (key, pid) => {
    const k = String(pid || "").trim().toLowerCase();
    return k ? (photoCache.get(key) || []).filter((p) => [p.patientId, p.pttId].some((x) => String(x || "").toLowerCase() === k)) : [];
  };
  async function paintPhotos(appts, key, mySeq) {
    let list = photoCache.get(key);
    if (list === undefined) {
      try { list = (await canSeePhotos()) ? await photosOnDate(key) : []; }
      catch (err) { console.warn("Calendar photos not read:", err); list = []; }
      photoCache.set(key, list);
    }
    if (mySeq !== seq || !board.isConnected) return;
    board.querySelectorAll(".cb-photo").forEach((n) => n.remove());   // a photo deleted or moved: its badge goes too
    if (!list.length) return;
    board.querySelectorAll(".appt[data-i]").forEach((card) => {
      const slot = card.querySelector(".appt-badges");
      if (!slot) return;
      const a = appts[Number(card.dataset.i)];
      const mine = a ? photosOf(key, a.patientId) : [];
      if (!mine.length) return;
      const tip = mine.map((p) => p.treatment).filter((v, i, arr) => arr.indexOf(v) === i).join(", ");
      slot.insertAdjacentHTML("beforeend", `<button type="button" class="cb cb-photo" data-action="photos"
        data-pid="${escapeHtml(String(a.patientId))}" title="${escapeHtml(`Photos: ${tip}. Tap to see them.`)}">Photos${mine.length > 1 ? ` ×${mine.length}` : ""}</button>`);
    });
  }

  // Refresh pressed in the Concierge: this day's badges are read again
  const onConcierge = (e) => {
    if (!board.isConnected) { window.removeEventListener("concierge:changed", onConcierge); return; }
    const d = e.detail && e.detail.date;
    ccCache.delete(d);
    if (d === dateKey && shown.length) paintConcierge(shown, dateKey, seq);
  };
  window.addEventListener("concierge:changed", onConcierge);

  // Navigation
  container.querySelectorAll("[data-nav]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const nav = btn.dataset.nav;
      dateKey = nav === "today" ? toDateKey() : addDays(dateKey, nav === "next" ? 1 : -1);
      load();
    })
  );

  // Date picker: open the native calendar popup
  const openPicker = () => {
    try { dateInput.showPicker(); } catch { dateInput.focus(); }
  };
  datePicker.addEventListener("click", openPicker);
  datePicker.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPicker(); }
  });
  dateInput.addEventListener("change", () => {
    if (parseDateKey(dateInput.value)) {
      dateKey = dateInput.value;
      load();
    }
  });

  refreshBtn.addEventListener("click", () => load(true));
  const printBtn = q("[data-printsheets]");   // only there for people who can print billing sheets
  if (printBtn) printBtn.addEventListener("click", () => openBillingSheets({ dateKey, appts: shown }));
  const ccBtn = q("[data-concierge]");
  if (ccBtn) ccBtn.addEventListener("click", () => openConcierge({ dateKey }));

  /* ---------- Bookings added here ---------- */
  // Names and services from the days already looked at, for the suggestions
  function known(pick) {
    const out = new Set();
    cache.forEach((d) => (d.appointments || []).forEach((a) => pick(a).forEach((v) => { if (v) out.add(v); })));
    return [...out];
  }
  function bookingChanged(key) {
    cache.delete(key);
    badgeCache.delete(key);
    soonCache.delete(key);
    window.dispatchEvent(new Event("appts:changed"));   // End of Day works out the finish time again
  }
  async function openBooking(defaults = {}, existing = null) {
    const res = await openBookingDialog({
      dateKey,
      defaultStaff: defaults.staff || "",
      staffNames: known((a) => [a.staff]).filter((s) => !/^unassigned$/i.test(s)),
      services: known((a) => a.services || []),
      existing,
    });
    if (!res) return;
    bookingChanged(res.dateKey);
    if (existing && existing.dateKey !== res.dateKey) bookingChanged(existing.dateKey);
    if (res.dateKey === dateKey) {
      load(true);
      showToast(existing ? "Booking updated" : "Booking added. Remember to book it in Timely too.");
    } else {
      load(true);
      showToast(`Booking saved for ${formatShortDate(parseDateKey(res.dateKey))}.`);
    }
  }
  async function removeBooking(a) {
    const ok = await confirmDialog({
      title: "Remove this booking?",
      message: `${a.patientName} at ${a.time} with ${a.staff}. This only removes it from the portal calendar, not from Timely.`,
      confirmLabel: "Remove", tone: "warning",
    });
    if (!ok) return;
    try {
      await removeManualAppt(a.manualId);
      bookingChanged(dateKey);
      load(true);
      showToast("Booking removed");
    } catch (err) {
      console.error("Remove booking failed:", err);
      showToast(err && err.code === "permission-denied"
        ? "Not allowed. Check your “Add bookings” access." : "Couldn't remove it. Try again.");
    }
  }
  const addBtn = q("[data-addbook]");
  if (addBtn) addBtn.addEventListener("click", () => openBooking());

  board.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    if (btn.dataset.action === "retry") load(true);
    if (btn.dataset.action === "relogin") logout();
    if (btn.dataset.action === "eod") openEndOfDay();
    if (btn.dataset.action === "mappt-add") openBooking({ staff: btn.dataset.staff || "" });
    if (btn.dataset.action === "photos") {
      e.preventDefault();   // the card is a link to the patient: only open the photos
      e.stopPropagation();
      const list = photosOf(dateKey, btn.dataset.pid);
      if (list.length) {
        openPhotoSet(list, {
          title: `${list[0].patientName} · photos`,
          onChange: () => { photoCache.delete(dateKey); paintPhotos(shown, dateKey, seq); },
        });
      }
      return;
    }
    if (btn.dataset.action === "concierge") {
      e.preventDefault();   // the card is a link to the patient: only open the Concierge
      e.stopPropagation();
      openConcierge({ dateKey, focus: btn.dataset.pid || "" });
      return;
    }
    // A Day Sheet booking (or a whole visit): change the time, who it's with, cancelled / no-show
    if (btn.dataset.action === "appt-edit") {
      e.preventDefault();   // the card is a link to the patient: only open the window
      e.stopPropagation();
      const rows = String(btn.dataset.rows || "").split(",").map(Number).map((i) => shown[i]).filter(Boolean);
      if (!rows.length) return;
      const columns = sortStaff([...new Set([...shown.map((a) => a.staff), ...known((a) => [a.staff])])]
        .filter((s) => s && !/^unassigned$/i.test(s)));
      openApptEdit({
        dateKey, rows, columns,
        onSaved: () => { bookingChanged(dateKey); load(true); },
      });
      return;
    }
    if (btn.dataset.action === "mappt-edit" || btn.dataset.action === "mappt-remove") {
      e.preventDefault();
      const a = shown.find((x) => x.manualId === btn.dataset.id);
      if (!a) return;
      if (btn.dataset.action === "mappt-edit") openBooking({}, a);
      else removeBooking(a);
    }
  });

  load();
}

/* ---------- helpers & templates ---------- */

const UNLISTED = 1000;   // staff not in STAFF_ORDER
const LAST = 2000;       // "Unassigned"
const normName = (s) => ` ${String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

function staffRank(name) {
  const n = normName(name);
  if (n.trim() === "unassigned") return LAST;
  const i = STAFF_ORDER.findIndex((s) => n.includes(normName(s)));
  return i === -1 ? UNLISTED : i;
}

function sortStaff(names) {
  return names.sort((a, b) => staffRank(a) - staffRank(b) || a.localeCompare(b));
}

// Same staff = same colour every day
function coloursFor(name) {
  const rank = staffRank(name);
  const i = rank < STAFF_ORDER.length ? rank : hueFromString(name);
  return COLUMN_COLOURS[i % COLUMN_COLOURS.length];
}

function staffColumn(name, appts) {
  const [bg, line] = coloursFor(name);
  appts.sort((a, b) => a.sortMinutes - b.sortMinutes || a.patientName.localeCompare(b.patientName));
  return `
    <div class="cal-col" style="--col-bg:${bg};--col-line:${line}">
      <div class="cal-col-head">${escapeHtml(name)}${can("calendar.book") && !/^unassigned$/i.test(name)
        ? `<button type="button" class="cal-col-add" data-action="mappt-add" data-staff="${escapeHtml(name)}"
            aria-label="Add a booking with ${escapeHtml(name)}" title="Add a booking with ${escapeHtml(name)}">+</button>` : ""}</div>
      <div class="cal-col-body">${groupVisits(appts).map((g) => (g.length > 1 ? visitCard(g) : apptCard(g[0]))).join("")}<div class="cal-eod-slot" data-eod-col="${escapeHtml(name)}"></div></div>
    </div>`;
}

// Cancelled / no-show = greyed out; completed / arrived = green
function statusClass(s) {
  const v = String(s || "").toLowerCase();
  if (/cancel|no.?show|\bdna\b|did not attend/.test(v)) return "is-cancelled";
  if (/complete|arrived|checked|attended|paid/.test(v)) return "is-done";
  return "";
}

// The patient's page, in a new tab (so the calendar stays open)
function patientHref(id) {
  return `href="#/patient/${encodeURIComponent(id)}" target="_blank"`;
}

function parseBalance(b) {
  const n = Number(String(b || "").replace(/[^0-9.-]/g, ""));
  return isFinite(n) ? n : 0;
}
/* ---------- One card per visit ---------- */

// A later booking for the same patient in the same column joins their visit
// if it starts within this many minutes of their previous booking
const VISIT_GAP_MIN = 90;

// Who a booking is for. Portal bookings ("") always get their own card, for Edit and Remove.
function visitKey(a) {
  if (a.manual) return "";
  const id = String(a.patientId || "").trim();
  if (id) return "id:" + id;
  const n = String(a.patientName || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return n && n !== "unknown patient" ? "n:" + n : "";
}

// appts are already in time order. Returns [[a], [a, a, a], …] in order of each visit's first booking.
function groupVisits(appts) {
  const out = [];
  const open = new Map();   // patient → their latest visit
  for (const a of appts) {
    const k = visitKey(a);
    const g = k ? open.get(k) : null;
    if (g && a.sortMinutes - g[g.length - 1].sortMinutes <= VISIT_GAP_MIN) { g.push(a); continue; }
    const visit = [a];
    out.push(visit);
    if (k) open.set(k, visit);
  }
  return out;
}

// The pencil on a Day Sheet card. Every booking on the card goes with it, so a visit moves together.
function editBtnHtml(rows) {
  if (!can("calendar.book")) return "";
  const ids = rows.map((a) => a._i).filter(Number.isInteger);
  if (!ids.length) return "";
  return `<button type="button" class="appt-edit" data-action="appt-edit" data-rows="${ids.join(",")}"
    aria-label="Change this booking" title="Change booking">${ICON_EDIT}</button>`;
}

// "1:00 pm - 1:15 pm" → "1:15 pm" (falls back to the start time)
function endTime(a) {
  const m = String(a.timeRange || "").match(/[-–]\s*([0-9].*)$/);
  return m ? m[1].trim() : (a.time || "");
}

// Several bookings in a row: one card, each treatment with its own time
// Several bookings in a row: one card, the treatments listed as bullets
function visitCard(group) {
  const first = group[0];
  const last = group[group.length - 1];
  const lineCls = group.map((a) => statusClass(a.status));
  const cls = lineCls.every((c) => c === "is-cancelled") ? "is-cancelled"
    : lineCls.every((c) => c === "is-done") ? "is-done" : "";

  const statuses = [...new Set(group.map((a) => String(a.status || "").trim()).filter(Boolean))];
  const perLine = statuses.length > 1;   // different statuses: show each one beside its treatment

  const lines = group.map((a, i) => {
    const svc = (a.services || []).join(", ") || "Appointment";
    const off = lineCls[i] === "is-cancelled";
    const st = perLine && a.status
      ? ` <em class="appt-sstat ${lineCls[i]}">${escapeHtml(a.status)}</em>` : "";
    return `<span class="appt-service${off ? " is-off" : ""}"><span>${escapeHtml(svc)}</span>${st}</span>`;
  }).join("");

  const balance = Math.max(0, ...group.map((a) => parseBalance(a.balance)));   // the balance repeats on each booking
  const extras = [
    !perLine && statuses.length ? `<span class="appt-status ${cls}">${escapeHtml(statuses[0])}</span>` : "",
    balance > 0 ? `<span class="appt-balance">$${balance.toFixed(2)} owing</span>` : "",
  ].join("");

  const inner = `
    <span class="appt-time">${escapeHtml(first.time || "—")} – ${escapeHtml(endTime(last))}<span class="appt-count">${group.length} bookings</span></span>
    <span class="appt-name">${escapeHtml(first.patientName || "Unknown patient")}</span>
    ${changeTagsHtml(group)}
    <span class="appt-badges"></span>
    <span class="appt-services">${lines}</span>
    ${extras ? `<span class="appt-extras">${extras}</span>` : ""}
    ${editBtnHtml(group)}`;

  // Hovering over the card shows each booking's time
  const title = escapeHtml(group.map((a) =>
    [a.timeRange || a.time, (a.services || []).join(", "), a.resources].filter(Boolean).join(" · ")).join("\n"));
  const classes = `appt is-visit ${cls}${changeClass(group)}`.trim();
  const idx = Number.isInteger(first._i)
    ? ` data-i="${first._i}" data-rows="${group.map((a) => a._i).filter(Number.isInteger).join(",")}"` : "";

  return first.patientId
    ? `<a class="${classes}"${idx} ${patientHref(first.patientId)} title="${title}">${inner}</a>`
    : `<div class="${classes}"${idx} title="${title}">${inner}</div>`;
}

// [label, class, what it is (shown on hover)]
const BADGES = {
  plan: ["TPlan", "cb-plan", "Treatment plan"],
  summary: ["Summary", "cb-summary", "Appointment summary"],
  tx: ["Tx", "cb-tx", "Treatment record"],
  consent: ["Cons", "cb-consent", "Consent record"],
  rx: ["Rx", "cb-rx", "Prescription"],
};

// "Tx WR": the record type, then the treatment it's for. Summary also shows Draft or ✓ Reviewed. Hover shows the full names.
function badgeHtml(b) {
  const [label, cls, full] = BADGES[b.type] || [b.type, "", b.type];
  const st = b.type === "summary" ? b.status : "";
  const count = b.drafts + b.reviewed > 1
    ? `${b.drafts + b.reviewed} summaries: ${[b.drafts && `${b.drafts} draft`, b.reviewed && `${b.reviewed} reviewed`].filter(Boolean).join(", ")}`
    : st === "reviewed" ? "Reviewed" : st ? "Draft, not reviewed yet" : "";
  const tip = [`${full}${b.catTitle ? ` · ${b.catTitle}` : ""}`, count, ...(st ? [] : b.titles || [])].filter(Boolean).join("\n");
  return `<span class="cb ${cls}${st ? ` is-${st}` : ""}" title="${escapeHtml(tip)}">${label}${
    b.code ? `<b class="cb-code">${escapeHtml(b.code)}</b>` : ""}${
    st ? `<b class="cb-st">${st === "reviewed" ? "✓" : "Draft"}</b>` : ""}</span>`;
}
// "! Cs WR": booked for a treatment that needs consent, and none is valid on the visit day
function noConsentHtml(b) {
  const nice = (k) => { const d = parseDateKey(k); return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : k; };
  const tip = [
    `No valid consent for ${b.catTitle || "this treatment"} (valid for ${b.months} months).`,
    b.last ? `Last one: ${nice(b.last.date)} (${b.last.title}), ${b.beforeVisit ? "expires before this visit" : "expired"}.`
      : "None on file.",
    `Booked: ${b.services.join(", ")}`,
  ].join("\n");
  return `<span class="cb cb-nocons" title="${escapeHtml(tip)}">! Cs${b.code ? `<b class="cb-code">${escapeHtml(b.code)}</b>` : ""}</span>`;
}
// "! Too soon" (red) or "! Check" (amber): the reasons show on hover
function tooSoonHtml(res) {
  const lines = res.items.flatMap((it) => it.notes.filter((n) => n.level !== "info").map((n) => `${it.service}: ${n.text}`));
  const tip = [res.stop ? "Too soon for this treatment." : "Check with the clinician.", ...lines,
    "From Settings → Categories and rules, and their visits as of the last PCN update."].join("\n");
  return `<span class="cb cb-soon${res.stop ? "" : " is-check"}" title="${escapeHtml(tip)}">! ${res.stop ? "Too soon" : "Check"}</span>`;
}

// A booking added in the portal: tagged, with Edit and Remove
function manualCard(a) {
  const services = (a.services || []).map((s) => `<span class="appt-service">${escapeHtml(s)}</span>`).join("");
  const name = escapeHtml(a.patientName || "Unknown patient");
  const idx = Number.isInteger(a._i) ? ` data-i="${a._i}"` : "";
  const id = escapeHtml(a.manualId);
  return `<div class="appt is-manual${a.notInTimely ? " is-missing" : ""}"${idx} title="${escapeHtml([a.timeRange, a.note].filter(Boolean).join(" · "))}">
    <span class="appt-time">${escapeHtml(a.time || "—")}</span>
    ${a.patientId ? `<a class="appt-name" ${patientHref(a.patientId)}>${name}</a>` : `<span class="appt-name">${name}</span>`}
    <span class="appt-badges"></span>
    ${services ? `<span class="appt-services">${services}</span>` : ""}
    ${a.note ? `<span class="appt-note">${escapeHtml(a.note)}</span>` : ""}
    <span class="appt-manual-tag">${a.notInTimely ? "Not in Timely yet" : "Added in portal"}${a.createdBy ? ` · ${escapeHtml(a.createdBy)}` : ""}</span>
    ${can("calendar.book") ? `<span class="appt-manual-acts">
      <button type="button" data-action="mappt-edit" data-id="${id}">Edit</button>
      <button type="button" data-action="mappt-remove" data-id="${id}">Remove</button></span>` : ""}
  </div>`;
}

function apptCard(a) {
  if (a.manual) return manualCard(a);
  const services = (a.services || [])
    .map((s) => `<span class="appt-service">${escapeHtml(s)}</span>`)
    .join("");

  const cls = statusClass(a.status);
  const balance = parseBalance(a.balance);
  const extras = [
    a.status ? `<span class="appt-status ${cls}">${escapeHtml(a.status)}</span>` : "",
    balance > 0 ? `<span class="appt-balance">$${balance.toFixed(2)} owing</span>` : "",
  ].join("");

  const inner = `
    <span class="appt-time">${escapeHtml(a.time || "—")}</span>
    <span class="appt-name">${escapeHtml(a.patientName || "Unknown patient")}</span>
    ${changeTagsHtml([a])}
    <span class="appt-badges"></span>
    ${services ? `<span class="appt-services">${services}</span>` : ""}
    ${extras ? `<span class="appt-extras">${extras}</span>` : ""}
    ${editBtnHtml([a])}`;

  const title = escapeHtml([a.timeRange || a.time, a.resources].filter(Boolean).join(" · "));
  const classes = `appt ${cls}${changeClass([a])}`.trim();
  const idx = Number.isInteger(a._i) ? ` data-i="${a._i}"` : "";

  return a.patientId
    ? `<a class="${classes}"${idx} ${patientHref(a.patientId)} title="${title}">${inner}</a>`
    : `<div class="${classes}"${idx} title="${title}">${inner}</div>`;
}

/* ---------- End of Day button ---------- */

const NAME_TITLES = new Set(["dr", "doctor", "prof", "mr", "mrs", "ms", "miss", "nurse"]);
const nameWords = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
  .split(" ").filter((w) => w && !NAME_TITLES.has(w));

// "Dr Teh" is Dr Joanna Teh's column: every word of the column (ignoring titles) is in her name.
// A short form also counts ("Jess" for Jessica). Rooms and Unassigned are never anyone's.
function isMyColumn(column, myName, apptName = "") {
  // Set in Staff → Edit → Work schedule: that column exactly (capitals, dots and spaces don't matter)
  if (apptName) return normName(column) === normName(apptName);
  const c = nameWords(column);
  const m = nameWords(myName);
  if (!c.length || !m.length) return false;
  if (c.join(" ") === "unassigned" || c.includes("room") || c.includes("clinician")) return false;
  return c.every((w) => m.some((x) => x === w || (w.length >= 3 && x.startsWith(w))));
}

const ICON_MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const ICON_TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

function eodButtonHtml(s) {
  if (s.ended) {
    const at = s.endedAt instanceof Date && !isNaN(s.endedAt)
      ? ` ${s.endedAt.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}` : "";
    return `<button type="button" class="cal-eod is-done" data-action="eod" title="See what you entered today">${ICON_TICK}<span>Day ended${escapeHtml(at)}</span></button>`;
  }
  const n = new Date();
  const left = s.finish - (n.getHours() * 60 + n.getMinutes());
  const sub = s.urgent
    ? (left > 0 ? `Finish in ${left} min` : "Time to end your day")
    : `You finish at ${minToText(s.finish)}`;
  return `<button type="button" class="cal-eod${s.urgent ? " is-urgent" : ""}" data-action="eod">${ICON_MOON}
    <span>End of Day</span><small>${escapeHtml(sub)}</small></button>`;
}

function skeletonBoard() {
  const col = `<div class="skel-col"><div class="skeleton head"></div>${
    `<div class="skeleton"></div>`.repeat(4)
  }</div>`;
  return `<div class="cal-columns">${col.repeat(4)}</div>`;
}

function errorState(err) {
  if (err && err.code === "UNAUTHORIZED") {
    return `<div class="state error"><strong>Session expired</strong>${escapeHtml(err.message)}<br>
      <button type="button" class="btn-ghost sm retry" data-action="relogin">Log in again</button></div>`;
  }
  return `<div class="state error"><strong>Couldn't load the schedule</strong>${escapeHtml(err.message)}<br>
    <button type="button" class="btn-ghost sm retry" data-action="retry">Try again</button></div>`;
}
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
import { openConciergeChat } from "./concierge-chat.js";
import { removeManualAppt } from "./manual-appts.js";
import { openBillingSheets } from "./billing-sheets.js";
import { openApptEdit, changeClass, changeTagsHtml } from "./appt-edit.js";
import { photosOnDate, canSeePhotos } from "./patient-photos-api.js";
import { openPhotoSet } from "./patient-photos.js";
import { categorize, CATEGORIES } from "./records.js";
import { attachCalendarDrag } from "./calendar-drag.js";
// Column order, left to right. Each entry matches any staff name that CONTAINS it as whole words
// (capitals, dots and spaces don't matter): "Teh" matches "Dr Joanna Teh" and "Dr. Teh".
// Staff not listed come next, A–Z. "Unassigned" is always last.
const STAFF_ORDER = ["Teh", "Jacquie", "Allie", "Dermedica Clinician", "Park Room"];

// [header background, header underline]
const COLUMN_COLOURS = [
  ["#f8f0cf", "#e9d98f"], ["#ecf6d6", "#cfe6a1"], ["#ecdcf7", "#c9a6e8"],
  ["#d9f4ef", "#9fded3"], ["#d9f5dc", "#a3e0aa"], ["#fde4d9", "#f3b79d"], ["#dde8fb", "#a9c3f0"],
];

// The time grid: 7 am to 9 pm (stretched if a booking falls outside), and the row heights
const DAY_START = 7 * 60;
const DAY_END = 21 * 60;
const ZOOM_PX = { s: 96, m: 180, l: 264 };           // pixels per hour (15 min = 24, 45, 66)
const ZOOM_NAME = { s: "Compact", m: "Normal", l: "Roomy" };
const MIN_PX = 22;                                    // the shortest a booking is drawn
const CARD = ".gx-appt[data-i]";
const CANCELLED = /cancel|no.?show|\bdna\b|did not attend/i;
const REVIEW_SVC = /\breview|consult|follow.?up|check.?up/i;
const CAT_KEYS = ["wr", "filler", "cc", "mn", "firm", "peel", "body"];

const pref = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

const ICON_CAL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`;
const ICON_REFRESH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`;
const ICON_EDIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>`;

export function mountCalendar(container, param) {
  let dateKey = parseDateKey(param) ? param : toDateKey();
  const cache = new Map(); // dateKey -> data, for this visit only
  const badgeCache = new Map(); // dateKey -> badgesFor(), for this visit only
  const soonCache = new Map();  // dateKey -> Map(patient ID -> their visits), for the "! Too soon" badges
  const photoCache = new Map(); // dateKey -> that day's patient photos, for the "Photos" badges
  let seq = 0;
  let zoom = ZOOM_PX[pref("cal.zoom2", "l")] ? pref("cal.zoom2", "l") : "l";
  let showCancelled = pref("cal.cancelled", "0") === "1";
  let grid = null;          // { start, end, hr } of the grid on screen
  let renderedDay = "";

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

      <div class="cal-viewbar"></div>
      <div class="cal-board is-grid"></div>
    </section>`;

  const q = (sel) => container.querySelector(sel);
  const heading = q(".cal-heading");
  const updated = q(".cal-updated");
  const dateLabel = q(".date-label");
  const dateInput = q(".date-input");
  const datePicker = q(".date-picker");
  const todayBtn = q("[data-nav='today']");
  const refreshBtn = q(".cal-refresh");
  const viewbar = q(".cal-viewbar");
  const board = q(".cal-board");
  let shown = [];   // the day's appointments (to find a booking to edit)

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
    if (force) { badgeCache.delete(dateKey); soonCache.delete(dateKey); photoCache.delete(dateKey); }
    renderHeader();

    if (!force && cache.has(dateKey)) {
      refreshBtn.disabled = false;
      renderBoard(cache.get(dateKey), "day");
      return;
    }

    const sameDay = force && renderedDay === dateKey && grid;
    if (!sameDay) { board.innerHTML = skeletonBoard(); viewbar.innerHTML = ""; }
    updated.textContent = "Loading…";
    refreshBtn.disabled = true;

    try {
      const data = await fetchDayAppointments(dateKey);
      if (mySeq !== seq) return; // user already moved to another day
      cache.set(dateKey, data);
      renderBoard(data, sameDay ? "keep" : "day");
    } catch (err) {
      if (mySeq !== seq) return;
      console.error("Calendar load failed:", err);
      updated.textContent = "";
      viewbar.innerHTML = "";
      grid = null;
      board.innerHTML = errorState(err);
    } finally {
      if (mySeq === seq) refreshBtn.disabled = false;
    }
  }

  // how: "day" = a new day (scroll to now, or the first booking), "keep" = same place, "anchor" = same time of day
  function renderBoard(data, how = "day") {
    updated.textContent = data.lastUpdated
      ? `Data last uploaded: ${formatUpdated(new Date(data.lastUpdated))}`
      : "";

    const appts = data.appointments || [];
    shown = appts;
    const prevTop = board.scrollTop;
    const prevLeft = board.scrollLeft;
    const anchor = grid && how === "anchor" ? grid.start + (prevTop / grid.hr) * 60 : null;

    if (!appts.length) {
      grid = null;
      renderedDay = dateKey;
      viewbar.innerHTML = "";
      board.innerHTML = `<div class="state"><strong>No appointments</strong>Nothing is scheduled for this day.</div>`;
      return;
    }

    appts.forEach((a, i) => { a._i = i; timeOf(a); }); // _i lets badges find their card later
    const live = appts.filter((a) => showCancelled || !a._off);
    const span = live.length ? live : appts;
    const start = Math.max(0, Math.min(DAY_START, Math.floor(Math.min(...span.map((a) => a._s)) / 60) * 60));
    const end = Math.min(24 * 60, Math.max(DAY_END, Math.ceil(Math.max(...span.map((a) => a._e)) / 60) * 60));
    grid = { start, end, hr: ZOOM_PX[zoom] };

    const byStaff = new Map();
    for (const a of appts) {
      if (!byStaff.has(a.staff)) byStaff.set(a.staff, []);
      byStaff.get(a.staff).push(a);
    }
    board.innerHTML = gridHtml(sortStaff([...byStaff.keys()]), byStaff, grid, showCancelled);
    renderViewbar(appts, live);

    if (how === "keep" && renderedDay === dateKey) {
      board.scrollTop = prevTop;
      board.scrollLeft = prevLeft;
    } else if (anchor != null) {
      board.scrollTop = Math.max(0, ((anchor - start) / 60) * grid.hr);
      board.scrollLeft = prevLeft;
    } else {
      const n = new Date();
      const first = live.length ? Math.min(...live.map((a) => a._s)) : start;
      const target = dateKey === toDateKey() ? n.getHours() * 60 + n.getMinutes() - 60 : first - 30;
      board.scrollTop = Math.max(0, ((Math.max(start, target) - start) / 60) * grid.hr);
      board.scrollLeft = 0;
    }
    renderedDay = dateKey;

    paintEod();
    paintNow();
    loadBadges(appts);
  }

  // Above the grid: the colour key, Show cancelled, and the row height
  function renderViewbar(appts, live) {
    const cats = new Set(live.filter((a) => !a._off).map((a) => catOf([a])));
    const order = [...CAT_KEYS, "review", "other"].filter((k) => cats.has(k));
    const nCx = appts.filter((a) => a._off).length;
    const pencil = live.some((a) => /pencil/i.test(String(a.status || "")));
    viewbar.innerHTML = `
      <div class="cal-legend">${order.map((k) => `<span class="gxc-${k}"><i></i>${escapeHtml(catTitle(k))}</span>`).join("")}${
        pencil ? '<span class="is-pencil"><i></i>Pencilled in</span>' : ""}</div>
      ${nCx ? `<label class="cal-cxl"><input type="checkbox" data-view="cx"${showCancelled ? " checked" : ""} /> Show cancelled <em>${nCx}</em></label>` : ""}
      <div class="cal-zoom" role="group" aria-label="Row height">${Object.keys(ZOOM_PX).map((z) =>
        `<button type="button" data-zoom="${z}" aria-pressed="${z === zoom}">${ZOOM_NAME[z]}</button>`).join("")}</div>`;
  }
  viewbar.addEventListener("change", (e) => {
    if (e.target.dataset.view !== "cx") return;
    showCancelled = e.target.checked;
    setPref("cal.cancelled", showCancelled ? "1" : "0");
    const d = cache.get(dateKey);
    if (d) renderBoard(d, "anchor");
  });
  viewbar.addEventListener("click", (e) => {
    const z = e.target.closest("[data-zoom]");
    if (!z || z.dataset.zoom === zoom) return;
    zoom = z.dataset.zoom;
    setPref("cal.zoom2", zoom);
    const d = cache.get(dateKey);
    if (d) renderBoard(d, "anchor");
  });

  // The red End of Day button in the logged-in clinician's column header (today only)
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

  // The red "now" line, and the time already gone lightly shaded (today only, moved every minute)
  function paintNow() {
    board.querySelectorAll(".gx-now, .gx-past, .gx-now-t").forEach((n) => n.remove());
    if (!grid || dateKey !== toDateKey()) return;
    const d = new Date();
    const m = d.getHours() * 60 + d.getMinutes();
    if (m < grid.start || m > grid.end) return;
    const top = (((m - grid.start) / 60) * grid.hr).toFixed(1);
    board.querySelectorAll(".gx-col").forEach((col) =>
      col.insertAdjacentHTML("afterbegin", `<i class="gx-past" style="height:${top}px"></i><i class="gx-now" style="top:${top}px"></i>`));
    const times = board.querySelector(".gx-times");
    if (times) times.insertAdjacentHTML("beforeend", `<b class="gx-now-t" style="top:${top}px">${escapeHtml(clockLabel(m, true))}</b>`);
  }
  const nowTimer = setInterval(() => {
    if (!board.isConnected) { clearInterval(nowTimer); return; }
    paintNow();
  }, 60000);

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

      board.querySelectorAll(CARD).forEach((card) => {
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
      paintPhotos(appts, key, mySeq);
    }
  }

  // Each card's live bookings: who and which services (cancelled and no-show left out)
  function cardsOf(appts) {
    return [...board.querySelectorAll(CARD)].map((card) => {
      const rows = String(card.dataset.rows || card.dataset.i).split(",").map(Number).map((i) => appts[i]).filter(Boolean)
        .filter((a) => !CANCELLED.test(String(a.status || "")));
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
    board.querySelectorAll(CARD).forEach((card) => {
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
  if (ccBtn) ccBtn.addEventListener("click", () => openConciergeChat());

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
      defaultTime: defaults.time || "",   // "HH:MM", from a click on an empty slot
      staffNames: known((a) => [a.staff]).filter((s) => !/^unassigned$/i.test(s)),
      services: known((a) => a.services || []),
      existing,
    });
    if (!res) return;
    bookingChanged(res.dateKey);
    if (existing && existing.dateKey !== res.dateKey) bookingChanged(existing.dateKey);
    load(true);
    if (res.dateKey === dateKey) {
      showToast(existing ? "Booking updated" : "Booking added. Remember to book it in Timely too.");
    } else {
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

  /* ---------- Clicking on the grid ---------- */
  // Which 15-minute slot a point in a column is
  const slotAt = (col, clientY) => {
    const r = col.getBoundingClientRect();
    const m = grid.start + Math.floor((((clientY - r.top) / grid.hr) * 60) / 15) * 15;
    return Math.max(grid.start, Math.min(grid.end - 15, m));
  };
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const touchOnly = window.matchMedia ? window.matchMedia("(hover: none)").matches : false;

  board.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (btn) {
      const act = btn.dataset.action;
      if (act === "retry") { load(true); return; }
      if (act === "relogin") { logout(); return; }
      if (act === "eod") { openEndOfDay(); return; }
      if (act === "mappt-add") { openBooking({ staff: btn.dataset.staff || "" }); return; }
      if (act === "photos") {
        e.preventDefault();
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
      // A Day Sheet booking (or a whole visit): change the time, who it's with, cancelled / no-show
      if (act === "appt-edit") {
        e.preventDefault();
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
      if (act === "mappt-edit" || act === "mappt-remove") {
        e.preventDefault();
        const a = shown.find((x) => x.manualId === btn.dataset.id);
        if (!a) return;
        if (act === "mappt-edit") openBooking({}, a);
        else removeBooking(a);
      }
      return;
    }

    // A booking: opens the patient (on an iPad, the first tap shows all its details)
    const blk = e.target.closest(".gx-appt");
    if (blk) {
      if (e.target.closest("a, button, input, select, textarea, label")) return;
      if (touchOnly && !blk.classList.contains("is-open")) {
        board.querySelectorAll(".gx-appt.is-open").forEach((n) => n.classList.remove("is-open"));
        blk.classList.add("is-open");
        return;
      }
      const link = blk.querySelector("a.gx-name");
      if (link) window.open(link.href, "_blank", "noopener");
      return;
    }

    // An empty slot: Add booking for that person
    const col = e.target.closest(".gx-col[data-staff]");
    if (col && grid) openBooking({ staff: col.dataset.staff, time: hhmm(slotAt(col, e.clientY)) });
  });

  // The dashed "+ 10:15 am" box that follows the mouse over empty slots
  let ghost = null;
  const hideGhost = () => { if (ghost) ghost.classList.remove("is-on"); };
  if (can("calendar.book") && !touchOnly) {
    board.addEventListener("mousemove", (e) => {
      const col = grid && e.target.closest(".gx-col[data-staff]");
      if (!col || e.target.closest(".gx-appt")) { hideGhost(); return; }
      const m = slotAt(col, e.clientY);
      if (!ghost) { ghost = document.createElement("div"); ghost.className = "gx-ghost"; ghost.setAttribute("aria-hidden", "true"); }
      if (ghost.parentNode !== col) col.appendChild(ghost);
      ghost.style.top = `${(((m - grid.start) / 60) * grid.hr).toFixed(1)}px`;
      ghost.textContent = `+ ${clockLabel(m, true)}`;
      ghost.classList.add("is-on");
    });
    board.addEventListener("mouseleave", hideGhost);
  }
  // Drag a booking to move it, or its bottom edge to change how long it is
  attachCalendarDrag(board, {
    getGrid: () => grid,
    getDay: () => dateKey,
    getRows: () => shown,
    canMove: () => can("calendar.book"),
    rerender: () => { const d = cache.get(dateKey); if (d) renderBoard(d, "keep"); },
    reload: () => { bookingChanged(dateKey); load(true); },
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

// The patient's page, in a new tab (so the calendar stays open)
function patientHref(id) {
  return `href="#/patient/${encodeURIComponent(id)}" target="_blank" rel="noopener"`;
}

function parseBalance(b) {
  const n = Number(String(b || "").replace(/[^0-9.-]/g, ""));
  return isFinite(n) ? n : 0;
}

/* ---------- Times ---------- */

// "9:30 am" / "21:30" → minutes since midnight
function clockMin(t) {
  const m = /(\d{1,2})[:.](\d{2})\s*([ap])?/i.exec(String(t || ""));
  if (!m) return null;
  let h = Number(m[1]) % 24;
  if (m[3]) {
    const pm = /p/i.test(m[3]);
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
  }
  return h * 60 + Number(m[2]);
}
// 570 → "9:30 am" (or "9:30" for the half-hour labels)
function clockLabel(m, ampm) {
  const h = Math.floor(m / 60) % 24;
  return `${h % 12 || 12}:${String(m % 60).padStart(2, "0")}${ampm ? (h < 12 ? " am" : " pm") : ""}`;
}
// "1:00 pm - 1:15 pm" → "1:15 pm" (falls back to the start time)
function endTime(a) {
  const m = String(a.timeRange || "").match(/[-–]\s*([0-9].*)$/);
  return m ? m[1].trim() : (a.time || "");
}
// Start and end of a booking in minutes, and whether it's cancelled. A booking with no end is 15 minutes.
function timeOf(a) {
  const sm = Number(a.sortMinutes);
  let s = Number.isFinite(sm) && sm >= 0 && sm < 24 * 60 ? sm : clockMin(a.time);
  if (s == null) s = DAY_START;
  let e = clockMin(endTime(a));
  if (e != null && e < s && e + 720 > s) e += 720;   // "1:00 - 2:00" with no am/pm
  if (e == null || e <= s) e = s + 15;
  a._s = s;
  a._e = Math.min(e, 24 * 60);
  a._off = CANCELLED.test(String(a.status || ""));
}

/* ---------- Treatment colours ---------- */

function catOf(rows) {
  for (const a of rows) {
    for (const s of a.services || []) {
      const t = String(s || "").trim();
      if (!t) continue;
      if (REVIEW_SVC.test(t)) return "review";
      const k = categorize(t);
      return CAT_KEYS.includes(k) ? k : "other";
    }
  }
  return "other";
}
function catTitle(k) {
  const c = CATEGORIES.find((x) => x.key === k);
  return c ? c.title : k === "review" ? "Reviews & consults" : "Other";
}

/* ---------- Laying out a column ---------- */

// Who a booking is for. Portal bookings ("") always get their own block, for Edit and Remove.
function visitKey(a) {
  if (a.manual) return "";
  const id = String(a.patientId || "").trim();
  if (id) return "id:" + id;
  const n = String(a.patientName || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return n && n !== "unknown patient" ? "n:" + n : "";
}

// Back-to-back bookings for the same patient become one block, so a visit reads as one.
// A gap between them keeps them apart, so the gap still shows. Cancelled bookings stay on their own.
function groupBlocks(list) {
  const out = [];
  const open = new Map();
  for (const a of list) {
    const k = a._off ? "" : visitKey(a);
    const b = k ? open.get(k) : null;
    if (b && a._s <= b.e) { b.rows.push(a); b.e = Math.max(b.e, a._e); continue; }
    const nb = { rows: [a], s: a._s, e: a._e };
    out.push(nb);
    if (k) open.set(k, nb);
  }
  return out;
}

// Overlapping blocks sit side by side: each gets a lane, and knows how many lanes its group has
function layoutLanes(blocks, minVis) {
  blocks.sort((x, y) => x.s - y.s || y.e - x.e);
  let cluster = [];
  let laneEnds = [];
  let cEnd = -1;
  const close = () => { cluster.forEach((b) => { b.lanes = laneEnds.length; }); cluster = []; laneEnds = []; };
  for (const b of blocks) {
    const ve = Math.max(b.e, b.s + minVis);   // as tall as it's drawn
    if (cluster.length && b.s >= cEnd) close();
    let lane = laneEnds.findIndex((end) => end <= b.s);
    if (lane === -1) { lane = laneEnds.length; laneEnds.push(ve); } else laneEnds[lane] = ve;
    b.lane = lane;
    cluster.push(b);
    cEnd = Math.max(cEnd, ve);
  }
  close();
}

function posStyle(b, g) {
  const top = ((b.s - g.start) / 60) * g.hr;
  const h = Math.max(((b.e - b.s) / 60) * g.hr, MIN_PX) - 2;
  const n = b.lanes || 1;
  return `top:${top.toFixed(1)}px;--bh:${h.toFixed(1)}px;height:var(--bh);` +
    `left:calc(${b.lane} * (100% - 6px) / ${n} + 3px);width:calc((100% - 6px) / ${n} - 2px)`;
}

function gridHtml(names, byStaff, g, showCx) {
  const body = ((g.end - g.start) / 60) * g.hr;
  const minVis = Math.ceil((MIN_PX / g.hr) * 60);
  const book = can("calendar.book");

  const heads = names.map((name) => {
    const [bg, line] = coloursFor(name);
    const n = byStaff.get(name).filter((a) => !a._off).length;
    const add = book && !/^unassigned$/i.test(name);
    return `<div class="gx-colhead" style="--col-bg:${bg};--col-line:${line}">
      <strong>${escapeHtml(name)}</strong><small>${n ? `${n} booking${n === 1 ? "" : "s"}` : "No bookings"}</small>
      ${add ? `<button type="button" class="cal-col-add" data-action="mappt-add" data-staff="${escapeHtml(name)}"
        aria-label="Add a booking with ${escapeHtml(name)}" title="Add a booking with ${escapeHtml(name)}">+</button>` : ""}
      <div class="cal-eod-slot" data-eod-col="${escapeHtml(name)}"></div>
    </div>`;
  }).join("");

  let labels = "";
  for (let m = g.start; m < g.end; m += (g.hr >= 170 ? 15 : 30)) {
    labels += `<span class="gx-tl${m % 60 ? " is-half" : ""}" style="top:${(((m - g.start) / 60) * g.hr).toFixed(1)}px">${clockLabel(m, !(m % 60))}</span>`;
  }

  const cols = names.map((name) => {
    const list = byStaff.get(name).filter((a) => showCx || !a._off)
      .sort((x, y) => x._s - y._s || String(x.patientName || "").localeCompare(String(y.patientName || "")));
    const blocks = groupBlocks(list);
    layoutLanes(blocks, minVis);
    const add = book && !/^unassigned$/i.test(name);
    return `<div class="gx-col" data-col="${escapeHtml(name)}"${add ? ` data-staff="${escapeHtml(name)}"` : ""}>${blocks.map((b) => blockHtml(b, g)).join("")}</div>`;
  }).join("");

  return `<div class="gx" style="--cols:${names.length};--hr:${g.hr}px;--gh:${body.toFixed(1)}px">
    <div class="gx-corner"></div>${heads}<div class="gx-times">${labels}</div>${cols}</div>`;
}

/* ---------- One block on the grid ---------- */

// The pencil on a Day Sheet booking. Every booking in the block goes with it, so a visit moves together.
function editBtnHtml(rows) {
  if (!can("calendar.book")) return "";
  const ids = rows.map((a) => a._i).filter(Number.isInteger);
  if (!ids.length) return "";
  return `<button type="button" class="appt-edit" data-action="appt-edit" data-rows="${ids.join(",")}"
    aria-label="Change this booking" title="Change booking">${ICON_EDIT}</button>`;
}

function statusOf(rows) {
  const sts = [...new Set(rows.map((a) => String(a.status || "").trim()).filter(Boolean))];
  return {
    off: rows.every((a) => a._off),
    pencil: rows.some((a) => /pencil/i.test(String(a.status || ""))),
    done: rows.every((a) => /complete|arrived|checked|attended|paid/i.test(String(a.status || ""))),
    label: sts.filter((s) => !/^confirmed$/i.test(s)).join(" / "),   // Confirmed is the usual, so it isn't shown
  };
}

function nameHtml(a) {
  const name = escapeHtml(a.patientName || "Unknown patient");
  return a.patientId
    ? `<a class="gx-name" ${patientHref(a.patientId)} draggable="false">${name}</a>`
    : `<span class="gx-name">${name}</span>`;
}

// The bar along the bottom edge: drag it to change how long the booking is
const RESIZE = '<i class="gx-rs" data-rs aria-hidden="true"></i>';

function blockHtml(b, g) {
  const rows = b.rows;
  const a = rows[0];
  if (a.manual) return manualBlock(b, g);

  const st = statusOf(rows);
  const drag = can("calendar.book") && !st.off && !st.done;   // cancelled and completed bookings stay put
  const tiny = ((b.e - b.s) / 60) * g.hr < 34;
  const cls = ["gx-appt", `gxc-${catOf(rows)}`, st.off && "is-cancelled", st.pencil && "is-pencil", st.done && "is-done",
    tiny && "is-tiny", drag && "can-drag"].filter(Boolean).join(" ");
  const last = rows[rows.length - 1];
  const when = rows.length > 1 ? `${a.time || ""} – ${endTime(last)}` : (a.time || "");
  const svc = rows.map((r) => (r.services || []).join(", ") || "Appointment").join(" + ");
  const res = [...new Set(rows.map((r) => String(r.resources || "").trim()).filter(Boolean))].join(" · ");
  const owing = Math.max(0, ...rows.map((r) => parseBalance(r.balance)));
  const extras = [
    st.label ? `<span class="gx-pill${st.off ? " is-off" : st.done ? " is-done" : ""}">${escapeHtml(st.label)}</span>` : "",
    owing > 0 ? `<span class="gx-pill is-owe">$${owing.toFixed(2)} owing</span>` : "",
    rows.length > 1 ? `<span class="gx-pill">${rows.length} bookings</span>` : "",
  ].join("");
  const title = rows.map((r) => [r.timeRange || r.time, (r.services || []).join(", "), r.resources, r.status]
    .filter(Boolean).join(" · ")).join("\n");

  return `<div class="${cls}${changeClass(rows)}" data-i="${a._i}" data-rows="${rows.map((r) => r._i).join(",")}"
    data-s="${b.s}" data-e="${b.e}" style="${posStyle(b, g)}" title="${escapeHtml(title)}">
    <div class="gx-l1"><span class="gx-t">${escapeHtml(when)}</span>${nameHtml(a)}</div>
    <div class="gx-svc">${escapeHtml(svc)}</div>
    ${res ? `<div class="gx-res">${escapeHtml(res)}</div>` : ""}
    ${changeTagsHtml(rows)}
    <span class="appt-badges"></span>
    ${extras ? `<div class="gx-extras">${extras}</div>` : ""}
    ${editBtnHtml(rows)}
    ${drag ? RESIZE : ""}
  </div>`;
}

// A booking added in the portal: dashed, tagged, with Edit and Remove
function manualBlock(b, g) {
  const a = b.rows[0];
  const drag = can("calendar.book");
  const tiny = ((b.e - b.s) / 60) * g.hr < 34;
  const svc = (a.services || []).join(", ");
  const id = escapeHtml(a.manualId);
  const cls = ["gx-appt", "is-manual", `gxc-${catOf([a])}`, a.notInTimely && "is-missing", tiny && "is-tiny", drag && "can-drag"]
    .filter(Boolean).join(" ");
  return `<div class="${cls}" data-i="${a._i}" data-s="${b.s}" data-e="${b.e}" style="${posStyle(b, g)}"
    title="${escapeHtml([a.timeRange || a.time, svc, a.note].filter(Boolean).join(" · "))}">
    <div class="gx-l1"><span class="gx-t">${escapeHtml(a.time || "")}</span>${nameHtml(a)}</div>
    ${svc ? `<div class="gx-svc">${escapeHtml(svc)}</div>` : ""}
    ${a.note ? `<div class="gx-note">${escapeHtml(a.note)}</div>` : ""}
    <span class="appt-badges"></span>
    <div class="gx-extras"><span class="gx-pill is-portal">${a.notInTimely ? "Not in Timely yet" : "Added in portal"}${
      a.createdBy ? ` · ${escapeHtml(a.createdBy)}` : ""}</span></div>
    ${drag ? `<div class="gx-macts">
      <button type="button" data-action="mappt-edit" data-id="${id}">Edit</button>
      <button type="button" data-action="mappt-remove" data-id="${id}">Remove</button></div>` : ""}
    ${drag ? RESIZE : ""}
  </div>`;
}

/* ---------- Badges ---------- */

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
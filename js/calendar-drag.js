// Calendar → drag a booking to move it (another time, or someone else's column),
// or drag its bottom edge to change how long it is. Asks before saving, then offers Undo.
// Day Sheet bookings are saved as a portal change (the same as the pencil); portal bookings are simply moved.
import { saveApptChange, removeApptChange, saveManualAppt, minToClock } from "./manual-appts.js";
import { escapeHtml, showToast } from "./utils.js";

const SNAP = 15;          // minutes
const HOLD_MS = 450;      // iPad: press and hold this long before it moves
const EDGE = 40;          // px from the board's edge where it scrolls by itself
const snapTo = (m) => Math.round(m / SNAP) * SNAP;
const pad = (n) => String(n).padStart(2, "0");
const hhmm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const lenText = (m) => (m >= 60 ? `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);
const TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

function clockMin(t) {
  const m = /(\d{1,2}):(\d{2})\s*([ap])?/i.exec(String(t || ""));
  if (!m) return null;
  let h = Number(m[1]) % 24;
  if (m[3]) { const pm = /p/i.test(m[3]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  return h * 60 + Number(m[2]);
}
// "9:00 am - 9:30 am" → 30
function rangeLen(text) {
  const [a, b] = String(text || "").split(/\s*[-–]\s*/);
  const s = clockMin(a), e = clockMin(b);
  return s != null && e != null && e > s ? e - s : null;
}

/**
 * ctx: { getGrid, getDay, getRows, canMove, rerender, reload }
 */
export function attachCalendarDrag(board, ctx) {
  let pend = null;   // pressed, not moving yet
  let drag = null;   // moving
  let justDragged = false;
  let bar = null;

  const suppressClick = () => { justDragged = true; setTimeout(() => { justDragged = false; }, 350); };
  const onClickCapture = (e) => { if (justDragged) { e.preventDefault(); e.stopImmediatePropagation(); } };
  board.addEventListener("click", onClickCapture, true);
  board.addEventListener("pointerdown", onDown);
  board.addEventListener("touchmove", (e) => { if (drag) e.preventDefault(); }, { passive: false });
  board.addEventListener("contextmenu", (e) => { if (pend || drag) e.preventDefault(); });
  window.addEventListener("pointermove", onMove, { passive: false });
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey);
  function detach() {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey);
  }
  const alive = () => { if (board.isConnected) return true; detach(); return false; };

  const rowsOf = (blk) => {
    const rows = ctx.getRows();
    return String(blk.dataset.rows || blk.dataset.i).split(",").map(Number).map((i) => rows[i]).filter(Boolean);
  };
  const colAt = (x) => [...board.querySelectorAll(".gx-col[data-col]")]
    .find((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x < r.right; });
  const usable = (c) => c && c.dataset.col && !/^unassigned$/i.test(c.dataset.col);

  function onDown(e) {
    if (e.button !== 0 || pend || drag || !ctx.canMove() || !ctx.getGrid()) return;
    const blk = e.target.closest(".gx-appt.can-drag");
    if (!blk) return;
    const rs = !!e.target.closest("[data-rs]");
    if (!rs && e.target.closest("button, input, select, textarea, label")) return;
    const rows = rowsOf(blk);
    if (!rows.length) return;
    pend = {
      blk, rows, rs, id: e.pointerId, touch: e.pointerType !== "mouse",
      x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY,
      s: Number(blk.dataset.s), e: Number(blk.dataset.e),
    };
    if (rs) e.preventDefault();
    if (pend.touch && !rs) pend.timer = setTimeout(() => { if (pend) begin(); }, HOLD_MS);
  }

  function cancelPend() { if (pend) clearTimeout(pend.timer); pend = null; }

  function onMove(e) {
    if (!alive()) return;
    if (pend && e.pointerId === pend.id) {
      pend.lx = e.clientX; pend.ly = e.clientY;
      const far = Math.hypot(e.clientX - pend.x, e.clientY - pend.y);
      if (pend.touch && !pend.rs) { if (far > 10) cancelPend(); return; }   // a swipe: let it scroll
      if (far > 4) begin();
      return;
    }
    if (drag && e.pointerId === drag.id) {
      drag.px = e.clientX; drag.py = e.clientY;
      if (e.cancelable) e.preventDefault();
      place();
    }
  }

  function begin() {
    const p = pend;
    pend = null;
    clearTimeout(p.timer);
    const g = ctx.getGrid();
    const col = p.blk.closest(".gx-col");
    if (!g || !col) return;
    const top = col.getBoundingClientRect().top;
    drag = {
      ...p, g, col, from: col.dataset.col || "", px: p.lx, py: p.ly,
      grab: ((p.y - top) / g.hr) * 60 + g.start - p.s,          // where in the booking it was picked up
      lastS: Math.max(...p.rows.map((r) => r._s)),               // the last booking's start (for the length)
      box: document.createElement("div"),
    };
    drag.box.className = "gx-drop" + (p.rs ? " is-resize" : "");
    board.classList.add("is-dragging");
    p.blk.classList.add("is-dragging");
    if (p.touch && navigator.vibrate) navigator.vibrate(12);
    place();
    drag.raf = requestAnimationFrame(edgeScroll);
  }

  // Where it would land, shown as a box in the column
  function place() {
    const d = drag, g = d.g;
    let col = d.col;
    if (!d.rs) {
      const c = colAt(d.px);
      if (usable(c)) col = c; else if (d.to) col = d.to.col;
    }
    const pm = ((d.py - col.getBoundingClientRect().top) / g.hr) * 60 + g.start;
    let s = d.s, e = d.e;
    if (d.rs) {
      const min = Math.ceil((d.lastS + 5) / SNAP) * SNAP;
      e = Math.max(min, Math.min(g.end, d.lastS + 480, snapTo(pm)));
    } else {
      const dur = d.e - d.s;
      s = Math.max(g.start, Math.min(g.end - dur, snapTo(pm - d.grab)));
      e = s + dur;
    }
    const staff = col.dataset.col;
    const clash = clashesFor(d.rows, staff, s, e);
    d.to = { s, e, staff, col, clash };

    const box = d.box;
    if (box.parentNode !== col) col.appendChild(box);
    box.style.top = `${(((s - g.start) / 60) * g.hr).toFixed(1)}px`;
    box.style.height = `${(Math.max(((e - s) / 60) * g.hr, 22) - 2).toFixed(1)}px`;
    box.classList.toggle("is-clash", clash.length > 0);
    box.textContent = d.rs
      ? `Ends ${minToClock(e)} · ${lenText(e - s)}`
      : `${minToClock(s)}${staff !== d.from ? ` · ${staff}` : ""}`;
  }

  function clashesFor(rows, staff, s, e) {
    const seen = new Set();
    return ctx.getRows()
      .filter((a) => !rows.includes(a) && !a._off && a.staff === staff && a._s < e && a._e > s)
      .map((a) => `${a.patientName || "someone"} at ${a.time}`)
      .filter((t) => !seen.has(t) && seen.add(t));
  }

  // Near an edge of the board: it scrolls by itself
  function edgeScroll() {
    if (!drag) return;
    const r = board.getBoundingClientRect();
    const head = (board.querySelector(".gx-colhead") || {}).offsetHeight || 0;
    const times = (board.querySelector(".gx-times") || {}).offsetWidth || 0;
    let dy = 0, dx = 0;
    if (drag.py > r.bottom - EDGE) dy = 12; else if (drag.py < r.top + head + EDGE / 2) dy = -12;
    if (!drag.rs) { if (drag.px > r.right - EDGE) dx = 12; else if (drag.px < r.left + times + EDGE / 2) dx = -12; }
    if (dy || dx) {
      const t = board.scrollTop, l = board.scrollLeft;
      board.scrollTop += dy;
      board.scrollLeft += dx;
      if (board.scrollTop !== t || board.scrollLeft !== l) place();
    }
    drag.raf = requestAnimationFrame(edgeScroll);
  }

  function stopDrag(keepBox = false) {
    const d = drag;
    drag = null;
    if (!d) return null;
    cancelAnimationFrame(d.raf);
    board.classList.remove("is-dragging");
    if (!keepBox) { d.box.remove(); d.blk.classList.remove("is-dragging"); }
    return d;
  }

  function onUp(e) {
    if (pend && e.pointerId === pend.id) { cancelPend(); return; }   // a click or tap: handled as usual
    if (!drag || e.pointerId !== drag.id) return;
    suppressClick();
    const d = stopDrag(true);
    const to = d.to;
    if (!to || (to.s === d.s && to.e === d.e && to.staff === d.from)) {
      d.box.remove();
      d.blk.classList.remove("is-dragging");
      return;
    }
    drop(d);
  }
  function onCancel(e) {
    if (pend && e.pointerId === pend.id) cancelPend();
    else if (drag && e.pointerId === drag.id) { stopDrag(); suppressClick(); }
  }
  function onKey(e) {
    if (e.key === "Escape" && drag) { stopDrag(); suppressClick(); }
  }

  async function drop(d) {
    const { s, e, staff, clash } = d.to;
    const a = d.rows[0];
    const name = a.patientName || "this patient";
    const manual = !!a.manual;
    const day = ctx.getDay();
    const ok = await confirmMove({
      title: d.rs ? "Change how long it is?" : "Move this booking?",
      who: `${name}${d.rows.length > 1 ? ` · ${d.rows.length} bookings, moved together` : ""}`,
      from: `${minToClock(d.s)} – ${minToClock(d.e)} with ${d.from}`,
      to: `${minToClock(s)} – ${minToClock(e)} with ${staff}`,
      clash,
      okLabel: d.rs ? "Change it" : "Move it",
      note: manual ? "" : "Change it in Timely too. The portal shows this until the next Day Sheet upload has it.",
    });
    d.box.remove();
    d.blk.classList.remove("is-dragging");
    if (!ok || !board.isConnected) return;

    let plan;
    try {
      plan = manual ? manualPlan(d, day, s, e, staff) : sheetPlan(d, day, s - d.s, staff, d.rs ? e - d.lastS : 0);
    } catch (err) {
      showToast(err.message || "Couldn't move it.");
      return;
    }

    // Moved on screen straight away, then saved
    const before = d.rows.map((r) => ({ r, sortMinutes: r.sortMinutes, time: r.time, timeRange: r.timeRange, staff: r.staff }));
    const by = s - d.s;
    d.rows.forEach((r) => {
      const ns = r._s + by;
      const ne = d.rs && r._s === d.lastS ? e : r._e + by;
      Object.assign(r, { sortMinutes: ns, time: minToClock(ns), timeRange: `${minToClock(ns)} - ${minToClock(ne)}`, staff });
    });
    ctx.rerender();
    showBar("Saving…");

    try {
      const undo = await (manual ? runManual(plan) : runSheet(plan));
      if (board.isConnected) ctx.reload();
      const what = d.rs ? `now ends at ${minToClock(e)}` : `moved to ${minToClock(s)}${staff !== d.from ? ` with ${staff}` : ""}`;
      showBar(`${name} ${what}.${manual ? "" : " Change it in Timely too."}`, undo);
    } catch (err) {
      console.error("Calendar move failed:", err);
      before.forEach((b) => Object.assign(b.r, { sortMinutes: b.sortMinutes, time: b.time, timeRange: b.timeRange, staff: b.staff }));
      ctx.rerender();
      hideBar();
      showToast(err && err.code === "permission-denied" ? "Not allowed. Check your “Add bookings” access."
        : (err && !err.code && err.message) || "Couldn't save the move. Try again.");
    }
  }

  // The bar at the bottom: Saving… / Moved, with Undo
  function showBar(text, undo = null) {
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "tpx-ub";
      bar.setAttribute("role", "status");
      bar.setAttribute("aria-live", "polite");
      document.body.appendChild(bar);
    }
    clearTimeout(bar._t);
    bar.innerHTML = `${TICK}<span>${escapeHtml(text)}</span>${undo ? '<button type="button" data-undo>Undo</button>' : ""}
      <button type="button" class="tpx-ub-x" aria-label="Close">×</button>`;
    bar.onclick = async (e) => {
      if (e.target.closest(".tpx-ub-x")) { hideBar(); return; }
      const b = e.target.closest("[data-undo]");
      if (!b || !undo) return;
      b.disabled = true;
      b.textContent = "Undoing…";
      try {
        await undo();
        if (board.isConnected) ctx.reload();
        showBar("Put back.");
      } catch (err) {
        console.error("Undo failed:", err);
        showBar("Couldn't undo. Use the pencil to change it back.");
      }
    };
    if (!/…$/.test(text)) bar._t = setTimeout(hideBar, undo ? 10000 : 4000);
  }
  function hideBar() {
    if (!bar) return;
    clearTimeout(bar._t);
    bar.remove();
    bar = null;
  }
}

/* ---------- Saving ---------- */

// A Day Sheet booking: the same portal change the pencil saves (moved together, with any earlier change kept)
function sheetPlan(d, day, by, toStaff, newLastLen) {
  const list = d.rows.filter((r) => !r.manual);
  const orig = (r) => r.orig || r;
  const pc = list[0].portalChange || null;
  const live = pc && !pc.conflict ? pc : null;
  const fromMins = (live && live.fromMins && live.fromMins.length ? live.fromMins : list.map((r) => Number(orig(r).sortMinutes)))
    .map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!fromMins.length) throw new Error("This booking's time couldn't be read.");
  const origStaff = String(orig(list[0]).staff || "");
  const shiftNow = (Number(list[0].sortMinutes) - Number(orig(list[0]).sortMinutes)) || 0;
  const lens = { ...((live && live.lens) || {}) };
  if (newLastLen > 0) {
    const last = list.reduce((x, y) => (Number(y.sortMinutes) > Number(x.sortMinutes) ? y : x));
    const key = String(Number(orig(last).sortMinutes));
    if (newLastLen === rangeLen(orig(last).timeRange)) delete lens[key];   // back to Timely's length
    else lens[key] = newLastLen;
  }
  const base = {
    dateKey: day, patientId: list[0].patientId || "", patientName: list[0].patientName || "",
    staff: origStaff, fromMins, cancel: live ? live.cancel || "" : "", note: pc ? pc.note || "" : "",
  };
  const next = { ...base, toMin: fromMins[0] + shiftNow + by, toStaff, lens };
  const prev = live ? { ...base, toMin: fromMins[0] + shiftNow, toStaff: live.toStaff || origStaff, lens: live.lens || {} } : null;
  const plain = next.toMin === fromMins[0] && toStaff === origStaff && !next.cancel && !next.note && !Object.keys(lens).length;
  return { changeId: pc ? pc.id : "", next, prev, plain };
}

// Returns what Undo does (or null when there's nothing to undo to)
async function runSheet(p) {
  if (p.plain) {   // back to exactly what the Day Sheet says
    if (!p.changeId) return null;
    await removeApptChange(p.changeId);
    return p.prev ? () => saveApptChange(p.prev, p.changeId) : null;
  }
  const id = await saveApptChange(p.next, p.changeId);
  if (p.prev) return () => saveApptChange(p.prev, p.changeId);
  return p.changeId ? null : () => removeApptChange(id);
}

// A booking added in the portal: simply moved
function manualPlan(d, day, s, e, staff) {
  const a = d.rows[0];
  const base = {
    dateKey: a.dateKey || day, patientId: a.patientId || "", patientName: a.patientName || "",
    services: a.services || [], note: a.note || "",
  };
  return {
    id: a.manualId,
    next: { ...base, staff, start: hhmm(s), durationMin: e - s },
    prev: { ...base, staff: a.staff, start: a.start || hhmm(d.s), durationMin: Number(a.durationMin) || d.e - d.s },
  };
}
async function runManual(p) {
  await saveManualAppt(p.next, p.id);
  return () => saveManualAppt(p.prev, p.id);
}

/* ---------- Asking first ---------- */

function confirmMove({ title, who, from, to, clash, note, okLabel }) {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog cmv-dlg";
    dlg.innerHTML = `
      <form class="lh-form">
        <div class="lh-dialog-head"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(who)}</p></div>
        <div class="cmv-ft">
          <div><small>Now</small><b>${escapeHtml(from)}</b></div>
          <span aria-hidden="true">→</span>
          <div class="is-to"><small>New</small><b>${escapeHtml(to)}</b></div>
        </div>
        ${clash.length ? `<p class="ae-warn">Overlaps ${escapeHtml(clash.join(", "))}.</p>` : ""}
        ${note ? `<p class="ae-tip">${escapeHtml(note)}</p>` : ""}
        <div class="lh-actions">
          <button type="button" class="lh-btn" data-act="no">Cancel</button>
          <button type="submit" class="lh-btn is-primary">${escapeHtml(okLabel)}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    let ok = false;
    dlg.querySelector('[data-act="no"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", (e) => { e.preventDefault(); ok = true; dlg.close(); });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(ok); });
    dlg.showModal();
    dlg.querySelector('[type="submit"]').focus();
  });
}
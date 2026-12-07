// Patient photos (before and after): the details window (who, which treatment, when) and the photo window.
// Used by Image Bank patient photos folders.
import { fetchDayAppointments } from "./appointments.js";
import { getPatient } from "./patients.js";
import { photoThumb, photoFull, photoUpdate, photoTrash, photoError } from "./patient-photos-api.js";
import { showToast, toDateKey, parseDateKey } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- How long ---------- */

const daysBetween = (a, b) => {
  const x = parseDateKey(a);
  const y = parseDateKey(b);
  return x && y ? Math.round((y - x) / 864e5) : null;
};
// "3 Mar 2027"
export function dayText(k) {
  const d = parseDateKey(k);
  return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
}
// 5 → "5 days", 21 → "3 weeks", 75 → "2 months", 800 → "2 years"
export function spanText(days) {
  const n = Math.abs(days);
  const u = (v, w) => `${v} ${w}${v === 1 ? "" : "s"}`;
  if (n < 14) return u(n, "day");
  if (n < 70) return u(Math.round(n / 7), "week");
  if (n < 730) return u(Math.round(n / 30.44), "month");
  return u(Math.round(n / 365.25), "year");
}
// "6 weeks after treatment", "Day of treatment"
export function resultText(p) {
  const d = daysBetween(p.apptDate, p.takenDate);
  if (d === null) return "";
  if (d === 0) return "Day of treatment";
  return `${spanText(d)} ${d > 0 ? "after" : "before"} treatment`;
}
// "4 months ago"
export function agoText(k) {
  const d = daysBetween(k, toDateKey());
  if (d === null) return "";
  return d <= 0 ? "today" : `${spanText(d)} ago`;
}
// The short line on a tile: "Tx 3 Mar 2027 · 6 weeks after"
export function photoWhen(p) {
  const d = daysBetween(p.apptDate, p.takenDate);
  return `Tx ${dayText(p.apptDate)}${d ? ` · ${spanText(d)} ${d > 0 ? "after" : "before"}` : ""}`;
}

/* ---------- Who, which treatment, when ---------- */

// file: a new photo (shown as a preview). photo: one being changed. last: the answers for the previous photo in this upload.
// Resolves with { patient: { id, name, pttId }, apptDate, takenDate, treatment, marketingOk } or null if cancelled.
export function photoDetailsDialog({ file = null, photo = null, last = null, count = "" } = {}) {
  return new Promise((resolve) => {
    const today = toDateKey();
    const was = photo || last || {};
    let pick = photo ? { id: photo.patientId, name: photo.patientName, pttId: photo.pttId }
      : last && last.patient ? { ...last.patient } : null;
    let day = [];        // that day's bookings: [{ pid, name, time, staff, services }]
    let out = null;
    let preview = "";
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog pp-dlg";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${photo ? "Photo details" : "Who is this photo for?"}</h3>${count ? `<p>${esc(count)}</p>` : ""}</div>
        <div class="pp-grid">
          <div class="pp-prev" data-role="pic"><div class="skeleton" style="height:180px;width:100%"></div></div>
          <div class="pp-fields">
            <label class="lh-field"><span class="lh-label">Treatment date (the appointment)</span>
              <input type="date" name="apptDate" max="${today}" value="${esc(was.apptDate || today)}" /></label>
            <div class="lh-field"><span class="lh-label">Patient</span>
              <div class="pp-chosen" data-role="chosen"></div>
              <div data-role="day"></div>
              <details class="pp-other"><summary>Not on that day's list?</summary>
                <div class="pp-find"><input name="pid" placeholder="Patient ID, e.g. PAT-1712345678901" autocomplete="off" />
                  <button type="button" class="lh-btn" data-act="find">Find</button></div></details>
            </div>
            <label class="lh-field"><span class="lh-label">Treatment</span>
              <input name="treatment" list="pp-tx" maxlength="120" value="${esc(was.treatment || "")}" placeholder="Type, or choose from the list" />
              <datalist id="pp-tx"></datalist></label>
            <label class="lh-field"><span class="lh-label">Photo taken</span>
              <input type="date" name="takenDate" max="${today}" value="${esc(was.takenDate || today)}" />
              <small class="muted">For a before-and-after, the day the after photo was taken.</small></label>
            <p class="pp-result" data-role="result"></p>
            <label class="pp-mkt"><input type="checkbox" name="mkt"${photo && photo.marketingOk ? " checked" : ""} />
              <span>The patient has agreed in writing to this photo being used in marketing</span></label>
          </div>
        </div>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">${count ? "Stop adding" : "Cancel"}</button>
          <button type="submit" class="lh-btn is-primary">${photo ? "Save" : "Add photo"}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector("form");
    const f = form.elements;
    const err = dlg.querySelector(".lh-error");
    const okBtn = dlg.querySelector('[type="submit"]');
    const fail = (t) => { err.textContent = t; err.hidden = false; };
    const isPick = (x) => !!pick && [pick.apptPid, pick.id, pick.pttId].filter(Boolean).includes(x.pid);

    function drawChosen() {
      dlg.querySelector('[data-role="chosen"]').innerHTML = pick
        ? `<span class="pp-chip">${esc(pick.name)}${pick.pttId ? ` <small>${esc(pick.pttId)}</small>` : ""}</span>`
        : '<span class="muted">Choose from that day\'s bookings below.</span>';
    }
    function drawDay() {
      const box = dlg.querySelector('[data-role="day"]');
      if (!day.length) { box.innerHTML = '<p class="muted pp-none">No bookings with a patient on that day.</p>'; return; }
      box.innerHTML = `<div class="pp-list" role="radiogroup" aria-label="Patients booked that day">${day.map((x) => {
        const on = isPick(x);
        return `<button type="button" role="radio" aria-checked="${on}" class="pp-pt${on ? " is-on" : ""}" data-pt="${esc(x.pid)}">
          <b>${esc(x.name)}</b><small>${esc([x.time, x.services.join(", "), x.staff].filter(Boolean).join(" · "))}</small></button>`;
      }).join("")}</div>`;
    }
    function fillTx() {
      const mine = (day.find(isPick) || {}).services || [];
      const all = [...new Set([...mine, ...day.flatMap((x) => x.services)])];
      dlg.querySelector("#pp-tx").innerHTML = all.map((s) => `<option value="${esc(s)}"></option>`).join("");
      if (!f.treatment.value.trim() && mine.length === 1) f.treatment.value = mine[0];
    }
    function showResult() {
      const r = resultText({ apptDate: f.apptDate.value, takenDate: f.takenDate.value || today });
      dlg.querySelector('[data-role="result"]').textContent = r ? `Photo from ${r.charAt(0).toLowerCase()}${r.slice(1)}.` : "";
    }
    async function loadDay() {
      const k = f.apptDate.value;
      const box = dlg.querySelector('[data-role="day"]');
      day = [];
      if (!parseDateKey(k)) { box.innerHTML = ""; return; }
      box.innerHTML = '<p class="muted pp-none">Loading that day\'s bookings…</p>';
      try {
        const data = await fetchDayAppointments(k);
        if (f.apptDate.value !== k || !dlg.isConnected) return;
        const by = new Map();
        [...(data.appointments || [])].sort((a, b) => (a.sortMinutes || 0) - (b.sortMinutes || 0)).forEach((a) => {
          const pid = String(a.patientId || "").trim();
          if (!pid) return;
          const x = by.get(pid) || { pid, name: a.patientName || "Patient", time: a.time || "", staff: a.staff || "", services: [] };
          (a.services || []).forEach((s) => { if (s && !x.services.includes(s)) x.services.push(s); });
          by.set(pid, x);
        });
        day = [...by.values()];
        drawDay();
        fillTx();
      } catch (ex) {
        console.warn("Day's bookings not loaded:", ex);
        if (dlg.isConnected) box.innerHTML = '<p class="muted pp-none">That day\'s bookings couldn\'t be loaded. Use the Patient ID instead.</p>';
      }
    }

    f.apptDate.addEventListener("change", () => { showResult(); loadDay(); });
    f.takenDate.addEventListener("input", showResult);
    f.pid.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); dlg.querySelector('[data-act="find"]').click(); }
    });
    dlg.addEventListener("click", async (e) => {
      const pt = e.target.closest("[data-pt]");
      if (pt) {
        const x = day.find((d) => d.pid === pt.dataset.pt);
        if (!x) return;
        pick = { apptPid: x.pid, id: "", name: x.name, pttId: "" };
        err.hidden = true;
        drawChosen();
        drawDay();
        fillTx();
        return;
      }
      const b = e.target.closest("[data-act]");
      if (!b) return;
      if (b.dataset.act === "cancel") { dlg.close(); return; }
      if (b.dataset.act === "find") {
        const v = f.pid.value.trim();
        if (!v) return;
        b.disabled = true;
        try {
          const p = await getPatient(v);
          if (!p) fail("No patient with that ID.");
          else {
            pick = { id: p.id, name: p.name, pttId: p.pttId || "" };
            err.hidden = true;
            drawChosen();
            drawDay();
            fillTx();
          }
        } catch (ex) {
          console.warn("Patient lookup failed:", ex);
          fail("That patient couldn't be looked up. Try again.");
        }
        b.disabled = false;
      }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      const apptDate = f.apptDate.value;
      const takenDate = f.takenDate.value || today;
      const treatment = f.treatment.value.replace(/\s+/g, " ").trim();
      if (!parseDateKey(apptDate)) { fail("Choose the treatment date."); return; }
      if (apptDate > today || takenDate > today) { fail("Dates can't be in the future."); return; }
      if (!pick) { fail("Choose the patient."); return; }
      if (!treatment) { fail("Enter the treatment."); return; }
      let patient = pick.id ? { id: pick.id, name: pick.name, pttId: pick.pttId || "" } : null;
      if (!patient) {
        // A booking's patient: find their patient record
        okBtn.disabled = true;
        try {
          const p = await getPatient(pick.apptPid);
          if (p) patient = { id: p.id, name: p.name || pick.name, pttId: p.pttId || "" };
        } catch (ex) { console.warn("Patient lookup failed:", ex); }
        okBtn.disabled = false;
        if (!patient) { fail("That patient isn't in the patient list. Use their Patient ID under “Not on that day's list?”."); return; }
      }
      out = { patient, apptDate, takenDate, treatment: treatment.slice(0, 120), marketingOk: f.mkt.checked };
      dlg.close();
    });

    const picEl = dlg.querySelector('[data-role="pic"]');
    if (file) {
      preview = URL.createObjectURL(file);
      picEl.innerHTML = `<img src="${preview}" alt="" />`;
    } else if (photo) {
      photoThumb(photo).then((u) => { if (dlg.isConnected) picEl.innerHTML = `<img src="${esc(u)}" alt="" />`; })
        .catch(() => { if (dlg.isConnected) picEl.innerHTML = ""; });
    }
    dlg.addEventListener("close", () => { if (preview) URL.revokeObjectURL(preview); dlg.remove(); resolve(out); });
    dlg.showModal();
    drawChosen();
    showResult();
    loadDay();
  });
}

/* ---------- One photo ---------- */

// The photo, its details, and Edit, Open patient and Delete. onChange: after any change.
export function openPhoto(p, { onChange = () => {} } = {}) {
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog ib-preview pp-view";
  const stamp = (t) => (t ? new Date(t).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
  function draw() {
    dlg.innerHTML = `
      <div class="ib-prev-head"><strong>${esc(p.patientName)} · ${esc(p.treatment)}</strong>
        <div class="ib-prev-acts">
          <a class="lh-btn" href="#/patient/${encodeURIComponent(p.patientId)}" target="_blank" rel="noopener">Open patient</a>
          <button type="button" class="lh-btn" data-act="edit">Edit details</button>
          <button type="button" class="lh-btn is-quiet" data-act="close">Close</button>
        </div></div>
      <div class="pp-view-body">
        <div class="ib-prev-body" data-role="pic"><div class="skeleton" style="height:320px;width:100%;border-radius:10px"></div></div>
        <dl class="ib-info-dl pp-dl">
          <dt>Patient</dt><dd>${esc(p.patientName)}${p.pttId ? ` <small class="muted">${esc(p.pttId)}</small>` : ""}</dd>
          <dt>Treatment</dt><dd>${esc(p.treatment)}</dd>
          <dt>Treatment date</dt><dd>${esc(dayText(p.apptDate))} <small class="muted">${esc(agoText(p.apptDate))}</small></dd>
          <dt>Photo taken</dt><dd>${esc(dayText(p.takenDate))} <small class="muted">${esc(resultText(p))}</small></dd>
          <dt>Marketing</dt><dd>${p.marketingOk
            ? `Patient agreed${p.marketingBy ? ` (recorded by ${esc(p.marketingBy)}${p.marketingAt ? `, ${esc(stamp(p.marketingAt))}` : ""})` : ""}`
            : "Not agreed: clinical record only"}</dd>
          <dt>Added</dt><dd>${esc([stamp(p.created), p.createdBy && `by ${p.createdBy}`].filter(Boolean).join(" "))}</dd>
          ${p.log.length > 1 ? `<dt>Changes</dt><dd>${p.log.slice(1).slice(-5).reverse().map((l) =>
            `<div class="pp-log">${esc(l.what)} <small class="muted">${esc([stamp(l.at), l.by].filter(Boolean).join(" · "))}</small></div>`).join("")}</dd>` : ""}
        </dl>
      </div>
      <div class="pp-view-foot"><button type="button" class="ff-btn is-danger" data-act="delete">Delete photo</button></div>`;
    photoFull(p)
      .then((src) => { const el = dlg.querySelector('[data-role="pic"]'); if (el) el.innerHTML = `<img src="${esc(src)}" alt="" />`; })
      .catch((ex) => { const el = dlg.querySelector('[data-role="pic"]'); if (el) el.innerHTML = `<p class="ib-empty is-error">${esc(photoError(ex))}</p>`; });
  }
  dlg.addEventListener("click", async (e) => {
    if (e.target === dlg) { dlg.close(); return; }
    if (e.target.closest("a[href]")) return;
    const b = e.target.closest("[data-act]");
    if (!b) return;
    if (b.dataset.act === "close") { dlg.close(); return; }
    if (b.dataset.act === "edit") {
      const r = await photoDetailsDialog({ photo: p });
      if (!r) return;
      try {
        await photoUpdate(p, {
          patientId: r.patient.id, patientName: r.patient.name, pttId: r.patient.pttId,
          apptDate: r.apptDate, takenDate: r.takenDate, treatment: r.treatment, marketingOk: r.marketingOk,
        }, "Details changed");
        if (dlg.isConnected) draw();
        showToast("Photo details saved");
        onChange();
      } catch (ex) { showToast(photoError(ex)); }
      return;
    }
    if (b.dataset.act === "delete") {
      const why = await reasonDialog(`Delete this photo of ${p.patientName}?`);
      if (!why) return;
      try {
        await photoTrash(p, why);
        showToast("Photo deleted");
        dlg.close();
        onChange();
      } catch (ex) { showToast(photoError(ex)); }
    }
  });
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  draw();
  dlg.showModal();
}

// Why a photo is being deleted (kept in its log)
function reasonDialog(title) {
  return new Promise((resolve) => {
    let out = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog fe-confirm";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${esc(title)}</h3>
          <p>It's hidden from everyone, not removed. Who deleted it, when and why are kept.</p></div>
        <label class="lh-field"><span class="lh-label">Reason</span>
          <input maxlength="300" placeholder="e.g. Wrong patient, or a duplicate" /></label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Delete photo</button>
        </div>
      </form>`;
    const input = dlg.querySelector("input");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (v.length < 3) { err.textContent = "Give a short reason."; err.hidden = false; return; }
      out = v;
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    dlg.showModal();
    input.focus();
  });
}
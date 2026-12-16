// Patient photos (before and after): the details window (who, which treatment, when), the photo window,
// a set of photos, and the Photos gallery on the patient's page.
import { fetchDayAppointments } from "./appointments.js";
import { getPatient, patientIds } from "./patients.js";
import { searchPatients, warmPatients } from "./patient-list.js";
import { bankFolders } from "./image-bank-api.js";
import {
  photoThumb, photoFull, photoMasked, photoUpdate, photoTrash, photoUpload, photoError, photosForPatient, canSeePhotos, tagFields,
} from "./patient-photos-api.js";
import { openMaskEditor } from "./patient-photo-mask.js";
import {
  listTreatments, listCards, cardsForPhoto, cardTextHtml, tlNorm, treatmentsForPhoto, CARD_QUESTIONS, AREA_SUGGESTIONS,
  loadTreatmentLinks,
} from "./treatment-cards-api.js";
import { confirmDialog } from "./dialog.js";
import { can } from "./perms.js";
import { showToast, toDateKey, parseDateKey, formatMobile, formatDobLong } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (p, cls = "") => `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const CAM = ic('<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>');
const CHEV = ic('<polyline points="6 9 12 15 18 9"/>', "sum-chev");
const SHIELD = ic('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>');
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// The master treatment plan's 9 concerns (the same names as PLAN_CONCERNS in Soap.gs)
export const PHOTO_CONCERNS = [
  "Expression Lines & Wrinkles", "Volume Loss", "Skin Laxity", "Skin Texture & Quality", "Pigmentation",
  "Redness & Vascular Concerns", "Collagen Replenishment", "Body Contouring", "Acne & Acne Scarring",
];
// Suggestions for Area (anything else can be typed): the same list as the Treatment information library
const AREAS = AREA_SUGGESTIONS;
// What's shown instead of the patient's name: "Wrinkle Relaxer · Frown"
export const photoTitle = (p) => [p.treatment, p.area].map((s) => String(s || "").trim()).filter(Boolean).join(" · ") || "Patient photo";

/* ---------- Before and after in one picture ---------- */

const BA = { side: "Before and after, side by side", stacked: "Before and after, one above the other" };
const BA_OPTS = [["single", "One photo", ""], ["side", "Before & after", "side by side"], ["stacked", "Before & after", "one above the other"]];
// The BEFORE and AFTER labels, laid over the picture (inside an element with baClass)
export function baTags(layout) {
  return BA[layout] ? '<span class="ba-tag is-b">Before</span><span class="ba-tag is-a">After</span>' : "";
}
export const baClass = (layout) => (BA[layout] ? ` ba is-${layout}` : "");
// Grids show the privacy copy: when Before and After are already written on it, no overlay labels on top
export const shownBa = (p) => !(p.maskedThumbPath && p.maskLabels);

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
// The short line on an Image Bank tile: "Tx 3 Mar 2027 · 6 weeks after"
export function photoWhen(p) {
  const d = daysBetween(p.apptDate, p.takenDate);
  if (!p.apptDate) return p.takenDate ? `Photo ${dayText(p.takenDate)}` : "";
  return `Tx ${dayText(p.apptDate)}${d ? ` · ${spanText(d)} ${d > 0 ? "after" : "before"}` : ""}`;
}

/* ---------- Thumbnails ---------- */

function tileHtml(p) {
  const hid = !!p.maskedPath;
  return `<button type="button" class="ph-tile" data-ph-open="${esc(p.id)}" title="${esc([photoTitle(p), p.concern, BA[p.layout], resultText(p),
    hid && "Identifying features hidden"].filter(Boolean).join(" · "))}">
    <span class="ph-img${baClass(p.layout)}"><span class="pph-pic" data-ph-th="${esc(p.id)}">${CAM}</span>${shownBa(p) ? baTags(p.layout) : ""}${
      p.marketingOk ? `<em class="ph-mkt${hid ? "" : " is-warn"}">${hid ? "✓ Consented" : "✓ Consented · not hidden"}</em>` : ""}${
      hid ? `<em class="ph-hid">${SHIELD}Hidden</em>` : ""}</span>
    <span class="ph-t"><b>${esc(photoTitle(p))}</b><small>${esc(resultText(p))}</small></span></button>`;
}
// Loads the small pictures as they come on screen (a closed section loads nothing)
function watchThumbs(scope, list) {
  const els = scope.querySelectorAll("[data-ph-th]:not(.is-loaded)");
  const go = (el) => {
    const p = list.find((x) => x.id === el.dataset.phTh);
    if (!p) return;
    el.classList.add("is-loaded");
    photoThumb(p).then((u) => { if (el.isConnected) el.innerHTML = `<img src="${esc(u)}" alt="" />`; }).catch(() => { /* keep the icon */ });
  };
  if (!("IntersectionObserver" in window)) { els.forEach(go); return; }
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    io.unobserve(e.target);
    go(e.target);
  }), { rootMargin: "200px" });
  els.forEach((el) => io.observe(el));
}

/* ---------- Who, which treatment, when ---------- */

// Day Sheet service names tidied for a treatment name: "DermaGlow Max Face prg" → "DermaGlow Max Face"
const cleanSvc = (s) => String(s || "").replace(/\s*\[?\b(?:prg|prk)\b\]?\s*$/i, "").replace(/\s+/g, " ").trim();
// Reviews and consults go to the end of the list: photos are rarely of those
const lateSvc = (s) => /^(review|consult)/i.test(s);
const tidyList = (arr) => {
  const u = [...new Set((arr || []).map(cleanSvc).filter(Boolean))];
  return [...u.filter((s) => !lateSvc(s)), ...u.filter(lateSvc)];
};
// Every word typed is in the text somewhere (any order, any capitals)
const matches = (text, q) => {
  const t = String(text || "").toLowerCase();
  return String(q || "").toLowerCase().split(/\s+/).filter(Boolean).every((w) => t.includes(w));
};
// "30 Sep"
const shortDay = (k) => {
  const d = parseDateKey(k);
  return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short" }) : "";
};

// A text box with its own list underneath: styled, and works with the keyboard (↑ ↓ Enter Esc).
// items(text) → [{ group, label, sub, off }] (off: a note, not something to pick). onPick(item).
function comboBox(input, pop, items, onPick) {
  let list = [];
  let at = -1;
  const ok = (i) => !!list[i] && !list[i].off;
  const mark = () => pop.querySelectorAll("[data-opt]").forEach((b) => {
    const on = Number(b.dataset.opt) === at;
    b.classList.toggle("is-on", on);
    b.setAttribute("aria-selected", String(on));
    if (!on) return;
    const top = b.offsetTop;
    const bottom = top + b.offsetHeight;
    if (top < pop.scrollTop) pop.scrollTop = top;
    else if (bottom > pop.scrollTop + pop.clientHeight) pop.scrollTop = bottom - pop.clientHeight;
  });
  function hide() { pop.hidden = true; at = -1; }
  function draw() {
    list = items(input.value.trim());
    at = input.value.trim() ? list.findIndex((x) => !x.off) : -1;
    if (!list.length) { hide(); pop.innerHTML = ""; return; }
    let g = "";
    pop.innerHTML = list.map((x, i) => {
      const head = x.group && x.group !== g ? `<p class="pp-pop-h">${esc((g = x.group))}</p>` : "";
      const inner = `<b>${esc(x.label)}</b>${x.sub ? `<small>${esc(x.sub)}</small>` : ""}`;
      return head + (x.off ? `<p class="pp-opt is-off">${inner}</p>`
        : `<button type="button" class="pp-opt" role="option" data-opt="${i}" tabindex="-1">${inner}</button>`);
    }).join("");
    pop.hidden = false;
    mark();
  }
  function step(d) {
    let i = at < 0 ? (d > 0 ? -1 : list.length) : at;
    for (let n = 0; n < list.length; n++) {
      i = (i + d + list.length) % list.length;
      if (ok(i)) { at = i; mark(); return; }
    }
  }
  function pick(i) {
    if (!ok(i)) return;
    const x = list[i];
    hide();
    onPick(x);
  }
  input.addEventListener("focus", draw);
  input.addEventListener("input", draw);
  input.addEventListener("blur", () => setTimeout(hide, 150));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (pop.hidden) draw(); else step(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter" && !pop.hidden) {
      e.preventDefault();
      if (at >= 0) pick(at); else hide();
    } else if (e.key === "Escape" && !pop.hidden) {
      e.preventDefault();   // closes the list, not the window
      e.stopPropagation();
      hide();
    }
  });
  pop.addEventListener("mousedown", (e) => e.preventDefault());   // the box keeps focus while picking
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("[data-opt]");
    if (b) pick(Number(b.dataset.opt));
  });
  return { refresh: () => { if (document.activeElement === input) draw(); }, hide };
}

// file: a new photo (shown as a preview). photo: one being changed. last: the answers for the previous photo in this upload.
// patient: { id, name, pttId } to start with (the patient's page). folders: [{ id, label }] to choose from (the patient's page).
// Resolves with { patient: { id, name, pttId }, apptDate, takenDate, treatment, marketingOk, folderId (only with folders) },
// or null if cancelled.
export function photoDetailsDialog({ file = null, photo = null, last = null, count = "", patient = null, folders = null, folderId = "", layout: hint = "" } = {}) {
  return new Promise((resolve) => {
    const today = toDateKey();
    const was = photo || last || {};
    const lay0 = (photo && photo.layout) || hint || (last && last.layout) || "single";
    const hide0 = last ? last.hide !== false : true;
    const noDate0 = !!(photo || last) && !was.apptDate;   // saved without a treatment date
    let pick = photo ? (photo.patientId ? { id: photo.patientId, name: photo.patientName, pttId: photo.pttId } : null)
      : last && last.patient ? (last.patient.id ? { ...last.patient } : null) : patient ? { ...patient } : null;
    let day = [];        // that day's bookings: [{ pid, name, time, staff, services }]
    let found = [];      // patients found by the search
    let foundFor = "";   // what those results were searched for
    let seq = 0;
    let timer = 0;
    let out = null;
    let preview = "";
    const fl = Array.isArray(folders) ? folders : null;
    const curFolder = (last && last.folderId) || folderId || (fl && fl[0] ? fl[0].id : "");
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog pp-dlg";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Photo details</h3>${count ? `<p>${esc(count)}</p>` : ""}</div>
        <div class="pp-grid">
          <div class="pp-prev" data-role="pic"><div class="skeleton" style="height:180px;width:100%"></div></div>
          <div class="pp-fields">
            <div class="lh-field"><span class="lh-label">What's in this photo?</span>
              <div class="pp-lays" role="radiogroup" aria-label="What's in this photo?">${BA_OPTS.map(([k, a, b]) => `
                <label class="pp-lay"><input type="radio" name="layout" value="${k}"${k === lay0 ? " checked" : ""} />
                  <span class="pp-lay-ic is-${k}" aria-hidden="true">${k === "single" ? "<i></i>" : "<i>B</i><i>A</i>"}</span>
                  <span class="pp-lay-t">${a}${b ? `<small>${b}</small>` : ""}</span></label>`).join("")}
              </div></div>
            <label class="lh-field"><span class="lh-label">Treatment date (the appointment)</span>
              <input type="date" name="apptDate" max="${today}" value="${noDate0 ? "" : esc(was.apptDate || today)}"${noDate0 ? " disabled" : ""} /></label>
            <label class="pp-mkt"><input type="checkbox" name="noDate"${noDate0 ? " checked" : ""} />
              <span>I don't know the treatment date</span></label>
            <div class="lh-field"><span class="lh-label">Patient${patient ? "" : ' <small class="muted">(optional: leave blank to show it only in the Image Bank and Before/After Gallery)</small>'}</span>
              <div class="pp-pick" data-role="chosen" hidden></div>
              <div class="pp-combo" data-role="ptbox">
                <input class="fe-input" type="search" data-role="q" autocomplete="off" aria-label="Patient"
                  placeholder="Type a name or mobile, or choose from that day's bookings" />
                <div class="pp-pop" data-role="ptpop" role="listbox" hidden></div>
              </div>
            </div>
            <div class="lh-field"><span class="lh-label">Treatments</span>
              <div class="pp-tok"><span data-role="txchips"></span>
                <div class="pp-combo">
                  <input class="fe-input" name="treatment" maxlength="120" autocomplete="off" aria-label="Add a treatment"
                    placeholder="Type, or choose from the list. Enter adds it" />
                  <div class="pp-pop" data-role="txpop" role="listbox" hidden></div>
                </div></div>
              <div class="pp-txq" data-role="txq"></div>
            </div>
            <div class="lh-field"><span class="lh-label">Areas</span>
              <div class="pp-tok"><span data-role="archips"></span>
                <div class="pp-combo">
                  <input class="fe-input" name="area" maxlength="60" autocomplete="off" aria-label="Add an area"
                    placeholder="e.g. Frown, Lips or Full face. Enter adds it" />
                  <div class="pp-pop" data-role="arpop" role="listbox" hidden></div>
                </div></div>
              <small class="muted">Shown with the treatments as the photo's name, e.g. Wrinkle Relaxer · Frown, Crow's feet. The patient's name stays hidden.</small>
            </div>
            <div class="lh-field"><span class="lh-label">Concerns <small class="muted">(tap all that apply)</small></span>
              <div class="pp-cons" data-role="cons"></div>
            </div>
            <label class="lh-field"><span class="lh-label">Photo taken</span>
              <input type="date" name="takenDate" max="${today}" value="${esc(was.takenDate || (noDate0 ? "" : today))}" />
              <small class="muted">For a before-and-after, the day the after photo was taken.</small></label>
            <p class="pp-result" data-role="result"></p>
            <label class="pp-mkt"><input type="checkbox" name="mkt"${photo && photo.marketingOk ? " checked" : ""} />
              <span>The patient has agreed in writing to this photo being used in marketing</span></label>
            ${file ? `<label class="pp-mkt"><input type="checkbox" name="hide"${hide0 ? " checked" : ""} />
              <span>Make the privacy copy after saving: AI changes, eyes covered, Before and After, logo (recommended)</span></label>` : ""}
            ${fl && fl.length > 1 ? `<label class="lh-field"><span class="lh-label">Image Bank folder</span>
              <select class="fb-select" name="folder">${fl.map((x) =>
                `<option value="${esc(x.id)}"${x.id === curFolder ? " selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label>` : ""}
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
    const qIn = dlg.querySelector('[data-role="q"]');
    const err = dlg.querySelector(".lh-error");
    const okBtn = dlg.querySelector('[type="submit"]');
    const fail = (t) => { err.textContent = t; err.hidden = false; };
    const isPick = (x) => !!pick && [pick.apptPid, pick.id, pick.pttId].filter(Boolean)
      .some((id) => String(id).toLowerCase() === x.pid.toLowerCase());
    const firstName = () => String((pick && pick.name) || "").split(" ")[0];
    const myServices = () => tidyList((day.find(isPick) || {}).services);

    // Treatments, areas and concerns: several of each
    const tags = {
      tx: [...(was.treatments || (was.treatment ? [was.treatment] : []))],
      ar: [...(was.areas || [])],
      co: [...(was.concerns || (was.concern ? [was.concern] : []))],
    };
    const hasTag = (k, v) => tags[k].some((x) => x.toLowerCase() === String(v).toLowerCase());
    function addTag(k, v) {
      v = String(v || "").replace(/\s+/g, " ").replace(/^[,\s]+|[,\s]+$/g, "").slice(0, k === "tx" ? 120 : 60);
      if (!v || hasTag(k, v) || tags[k].length >= 10) return;
      tags[k].push(v);
      drawTags();
    }
    function dropTag(k, v) {
      tags[k] = tags[k].filter((x) => x.toLowerCase() !== String(v).toLowerCase());
      drawTags();
    }
    function drawTags() {
      [["tx", "txchips"], ["ar", "archips"]].forEach(([k, role]) => {
        dlg.querySelector(`[data-role="${role}"]`).innerHTML = tags[k].map((v) =>
          `<span class="pp-tag">${esc(v)}<button type="button" data-untag="${k}" data-v="${esc(v)}" aria-label="Remove ${esc(v)}">×</button></span>`).join("");
      });
      dlg.querySelector('[data-role="cons"]').innerHTML = PHOTO_CONCERNS.map((c) => {
        const on = hasTag("co", c);
        return `<button type="button" class="pp-txc${on ? " is-on" : ""}" data-con="${esc(c)}" aria-pressed="${on}">${esc(c)}</button>`;
      }).join("");
      drawTxChips();
    }

    // The chosen patient as a chip, with Change. Nobody chosen yet: the search box.
    function drawChosen() {
      const box = dlg.querySelector('[data-role="chosen"]');
      dlg.querySelector('[data-role="ptbox"]').hidden = !!pick;
      box.hidden = !pick;
      box.innerHTML = pick ? `<span class="pp-chip">${esc(pick.name)}${pick.pttId ? ` <small>${esc(pick.pttId)}</small>` : ""}</span>
        <button type="button" class="lh-btn is-quiet" data-act="change">Change</button>
        ${pick.sub ? `<small class="pp-pick-sub">${esc(pick.sub)}</small>` : ""}` : "";
    }
    // One-tap chips: what this patient was booked for that day
    function drawTxChips() {
      const mine = myServices();
      dlg.querySelector('[data-role="txq"]').innerHTML = mine.length
        ? `<span class="muted">Booked for ${esc(firstName())}:</span>${mine.map((s) =>
          `<button type="button" class="pp-txc${hasTag("tx", s) ? " is-on" : ""}" data-tx="${esc(s)}" aria-pressed="${hasTag("tx", s)}">${esc(s)}</button>`).join("")}`
        : "";
    }
    // When they were booked for just one treatment, it's filled in
    function fillTx() {
      const mine = myServices();
      if (!tags.tx.length && mine.length === 1) addTag("tx", mine[0]);
      drawTxChips();
    }
    function showResult() {
      const r = resultText({ apptDate: f.apptDate.value, takenDate: f.takenDate.value || today });
      dlg.querySelector('[data-role="result"]').textContent = r ? `Photo from ${r.charAt(0).toLowerCase()}${r.slice(1)}.` : "";
    }

    // Patient: that day's bookings first, then everyone else who matches
    const ptCombo = comboBox(qIn, dlg.querySelector('[data-role="ptpop"]'), (q) => {
      const booked = day.filter((x) => !q || matches(x.name, q)).map((x) => ({
        kind: "day", x, group: `Booked on ${shortDay(f.apptDate.value)}`, label: x.name,
        sub: [x.time, tidyList(x.services).join(", "), x.staff].filter(Boolean).join(" · "),
      }));
      if (q.length < 2) return booked;
      if (foundFor !== q) return [...booked, { off: true, group: "All patients", label: "Searching…" }];
      const onDay = new Set(day.map((x) => x.pid.toLowerCase()));
      const more = found
        .filter((p) => !onDay.has(String(p.pttId || "").toLowerCase()) && !onDay.has(String(p.id || "").toLowerCase()))
        .map((p) => ({
          kind: "found", p, group: "All patients", label: p.name,
          sub: [formatDobLong(p.dobKey), p.mobile && formatMobile(p.mobile), p.pttId].filter(Boolean).join(" · "),
        }));
      return booked.length || more.length ? [...booked, ...more]
        : [{ off: true, label: "No patients match", sub: "Check the spelling, or try their mobile number" }];
    }, (it) => {
      pick = it.kind === "day"
        ? { apptPid: it.x.pid, id: "", name: it.x.name, pttId: "", sub: it.sub }
        : { id: it.p.id, name: it.p.name, pttId: it.p.pttId || "", sub: it.sub };
      qIn.value = "";
      err.hidden = true;
      drawChosen();
      fillTx();
      if (!tags.tx.length) f.treatment.focus();
    });
    qIn.addEventListener("focus", () => warmPatients(), { once: true });   // the list loads while they start typing
    qIn.addEventListener("input", () => {
      clearTimeout(timer);
      const q = qIn.value.trim();
      if (q.length < 2) return;
      timer = setTimeout(async () => {
        const my = ++seq;
        let r = [];
        try { r = await searchPatients(q, 8); } catch (ex) { console.warn("Patient search failed:", ex); }
        if (my !== seq || !dlg.isConnected) return;
        found = r;
        foundFor = q;
        ptCombo.refresh();
      }, 250);
    });

    // Treatment: what they were booked for, then the other treatments that day. Anything else can be typed.
    const txCombo = comboBox(f.treatment, dlg.querySelector('[data-role="txpop"]'), (q) => {
      const mine = myServices();
      const rest = tidyList(day.flatMap((x) => x.services)).filter((s) => !mine.includes(s));
      const who = firstName();
      return [
        ...mine.filter((s) => !hasTag("tx", s) && matches(s, q)).map((s) => ({ group: who ? `Booked for ${who}` : "Booked", label: s })),
        ...rest.filter((s) => !hasTag("tx", s) && matches(s, q)).map((s) => ({ group: `Other treatments on ${shortDay(f.apptDate.value)}`, label: s })),
      ].slice(0, 40);
    }, (it) => { addTag("tx", it.label); f.treatment.value = ""; });
    // Areas: suggestions as you type. Anything else can be typed.
    comboBox(f.area, dlg.querySelector('[data-role="arpop"]'),
      (q) => AREAS.filter((a) => !hasTag("ar", a) && matches(a, q)).map((a) => ({ label: a })),
      (it) => { addTag("ar", it.label); f.area.value = ""; });
    // Typed and not in the list: Enter or a comma adds it. Backspace in an empty box takes the last one off.
    [["tx", f.treatment], ["ar", f.area]].forEach(([k, inp]) => {
      inp.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === ",") && !e.defaultPrevented && inp.value.trim()) {
          e.preventDefault();
          addTag(k, inp.value);
          inp.value = "";
        } else if (e.key === "," && !inp.value.trim()) {
          e.preventDefault();
        } else if (e.key === "Backspace" && !inp.value && tags[k].length) {
          dropTag(k, tags[k][tags[k].length - 1]);
        }
      });
    });

    async function loadDay() {
      const k = f.apptDate.value;
      day = [];
      if (!parseDateKey(k)) { drawTxChips(); return; }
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
      } catch (ex) {
        console.warn("Day's bookings not loaded:", ex);
      }
      if (!dlg.isConnected) return;
      ptCombo.refresh();
      txCombo.refresh();
      fillTx();
    }

    f.apptDate.addEventListener("change", () => { showResult(); loadDay(); });
    f.noDate.addEventListener("change", () => {
      const on = f.noDate.checked;
      f.apptDate.disabled = on;
      f.apptDate.value = on ? "" : (was.apptDate || today);
      // "Photo taken" starts on today: cleared too, unless it was already saved with the photo
      if (on && f.takenDate.value === today && !(photo && photo.takenDate)) f.takenDate.value = "";
      else if (!on && !f.takenDate.value) f.takenDate.value = was.takenDate || today;
      showResult();
      loadDay();
    });
    f.takenDate.addEventListener("input", showResult);
    dlg.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="change"]')) {
        pick = null;
        drawChosen();
        drawTxChips();
        qIn.focus();
        return;
      }
      const tx = e.target.closest("[data-tx]");
      if (tx) { if (hasTag("tx", tx.dataset.tx)) dropTag("tx", tx.dataset.tx); else addTag("tx", tx.dataset.tx); txCombo.hide(); return; }
      const un = e.target.closest("[data-untag]");
      if (un) { dropTag(un.dataset.untag, un.dataset.v); return; }
      const co = e.target.closest("[data-con]");
      if (co) { if (hasTag("co", co.dataset.con)) dropTag("co", co.dataset.con); else addTag("co", co.dataset.con); return; }
      if (e.target.closest('[data-act="cancel"]')) dlg.close();
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      const noDate = f.noDate.checked;
      const apptDate = noDate ? "" : f.apptDate.value;
      const takenDate = f.takenDate.value || (noDate ? "" : today);
      // Typed but not added yet: it still counts
      if (f.treatment.value.trim()) { addTag("tx", f.treatment.value); f.treatment.value = ""; }
      if (f.area.value.trim()) { addTag("ar", f.area.value); f.area.value = ""; }
      if (!noDate && !parseDateKey(apptDate)) { fail("Choose the treatment date, or tick that you don't know it."); return; }
      if (apptDate > today || takenDate > today) { fail("Dates can't be in the future."); return; }
      if (!pick && qIn.value.trim()) {   // typed but not chosen: never saved without the patient by accident
        fail("Choose the patient from the list, or clear the box to save without a patient.");
        qIn.focus();
        return;
      }
      if (!pick && patient) { fail("Choose the patient."); qIn.focus(); return; }   // added from a patient's page
      if (!tags.tx.length) { fail("Add the treatment."); f.treatment.focus(); return; }
      if (!tags.ar.length) { fail("Add the area, e.g. Frown, Lips or Full face. It's shown instead of the patient's name."); f.area.focus(); return; }
      if (!pick && photo && photo.patientId && !(await confirmDialog({
        title: "Remove the patient from this photo?",
        message: "It won't show on their page any more. It stays in the Image Bank and Before/After Gallery.",
        confirmLabel: "Remove patient", tone: "warning",
      }))) return;
      let pt = !pick ? { id: "", name: "", pttId: "" }
        : pick.id ? { id: pick.id, name: pick.name, pttId: pick.pttId || "" } : null;
      if (!pt) {
        // A booking's patient: find their patient record
        okBtn.disabled = true;
        try {
          const p = await getPatient(pick.apptPid);
          if (p) pt = { id: p.id, name: p.name || pick.name, pttId: p.pttId || "" };
        } catch (ex) { console.warn("Patient lookup failed:", ex); }
        okBtn.disabled = false;
        if (!pt) { fail("That patient isn't in the patient list. Press Change and type their name to find them."); return; }
      }
      out = { patient: pt, apptDate, takenDate, treatments: [...tags.tx], areas: [...tags.ar], concerns: [...tags.co],
        marketingOk: f.mkt.checked,
        layout: f.layout.value || "single", hide: !!(f.hide && f.hide.checked) };
      if (fl) out.folderId = fl.length > 1 ? f.folder.value : curFolder;
      dlg.close();
    });

    const picEl = dlg.querySelector('[data-role="pic"]');
    const layNow = () => f.layout.value || "single";
    // The preview, with BEFORE and AFTER on it when it's a before-and-after
    const showPic = (src) => {
      picEl.innerHTML = `<span class="ba-box${baClass(layNow())}" data-role="ba"><img src="${esc(src)}" alt="" />${baTags(layNow())}</span>`;
    };
    function drawBa() {
      const box = dlg.querySelector('[data-role="ba"]');
      if (!box) return;
      box.className = `ba-box${baClass(layNow())}`;
      box.querySelectorAll(".ba-tag").forEach((t) => t.remove());
      box.insertAdjacentHTML("beforeend", baTags(layNow()));
    }
    form.addEventListener("change", (e) => { if (e.target.name === "layout") drawBa(); });
    if (file) {
      preview = URL.createObjectURL(file);
      showPic(preview);
    } else if (photo) {
      photoThumb(photo).then((u) => { if (dlg.isConnected) showPic(u); })
        .catch(() => { if (dlg.isConnected) picEl.innerHTML = ""; });
    }
    dlg.addEventListener("close", () => { clearTimeout(timer); if (preview) URL.revokeObjectURL(preview); dlg.remove(); resolve(out); });
    dlg.showModal();
    drawChosen();
    showResult();
    drawTags();
    loadDay();
    if (!pick) qIn.focus();   // the day's bookings drop down as soon as they load
  });
}


/* ---------- One photo ---------- */

// The photo, its details, and Edit, Hide identifying features, Open patient and Delete. onChange: after any change.
// When there's a privacy copy it shows first; Original shows the photo as taken.
// showName: the patient's name shows straight away (their own page). Everywhere else it's hidden until Show is
// pressed, so photos can be shown to other patients.
// showcase: the Patient Photos page. Only the photo, and More details with what a patient needs to know.
// related: the other photos in the gallery, for Treatment info → Before and after
export function openPhoto(p, { onChange = () => {}, showName = false, showcase = false, related = [] } = {}) {
  let named = showName;
  // The buttons and details show straight away on the patient's own page. Elsewhere it opens as a clean view
  // for showing patients, with everything else behind More details.
  let more = showName;
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog ib-preview pp-view";
  const stamp = (t) => (t ? new Date(t).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
  let orig = false;   // showing the original instead of the privacy copy
  let tok = 0;
  // Before/After Gallery: the photo full size. Treatment info opens a panel beside it, with a tab for each
  // question patients ask, and Before and after: other photos of the same treatment.
  const listOf = (a, one) => (Array.isArray(a) && a.length ? a : one ? [one] : []);
  const TI_ICON = {
    how: ic('<path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>'),
    pain: ic('<path d="m18 2 4 4"/><path d="m17 7 3-3"/><path d="M19 9 8.7 19.3a2.4 2.4 0 0 1-3.4 0l-.6-.6a2.4 2.4 0 0 1 0-3.4L15 5"/><path d="m9 11 4 4"/><path d="m5 19-3 3"/>'),
    after: ic('<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
    recovery: ic('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
    results: ic('<polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/>'),
    ba: ic('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>'),
  };
  const INFO_TABS = [...CARD_QUESTIONS.map((q) => [q.key, q.tab, q.q]),
    ["ba", "Before and after", "Before and after: the same treatment"]];
  let info = (() => { try { return localStorage.getItem("pp-info-open") === "1"; } catch { return false; } })();
  let tab = "how";
  let view = null;      // this photo's published cards, from the Treatment information library (null: loading)
  let lib = [];         // the library's treatments (for Before and after)
  let links = null;     // services and categories linked to treatments (null: match words only)
  let infoErr = false;
  const back = [];      // photos opened from Before and after, to go back to
  const PANEL_W = 520;  // Treatment info's width beside the photo
  // Send treatment info: staff who can run To Patient tasks
  const canSend = (() => { try { return can("tasks.run") && can("tasks.patient"); } catch { return false; } })();
  // Treatment info open: the window grows by the panel's width, so the photo stays the size it was
  // (as far as the screen allows). Under 900px wide the panel goes under the photo instead.
  function sizeShow() {
    if (!showcase) return;
    dlg.style.width = "";
    dlg.style.maxWidth = "";
    if (!info || !dlg.open || window.innerWidth < 900) return;   // measured only once the window is on screen
    dlg.classList.remove("has-info");
    const base = dlg.getBoundingClientRect().width;
    dlg.classList.add("has-info");
    if (base < 400) return;   // not laid out yet: leave the usual size
    dlg.style.width = `${Math.round(Math.min(base + PANEL_W + 24, window.innerWidth - 24))}px`;
    dlg.style.maxWidth = "none";
  }
  const onResize = () => sizeShow();
  window.addEventListener("resize", onResize);
  dlg.addEventListener("close", () => window.removeEventListener("resize", onResize));
  const NO_VIEW = { treatments: [], tabs: {}, reviewedBy: "", reviewedAt: "", any: false };

  function loadInfo() {
    const want = p;
    view = null;
    infoErr = false;
    drawInfo();
    Promise.all([listTreatments(), listCards(), loadTreatmentLinks().catch(() => null)])
      .then(([tx, cards, lk]) => { if (want === p) { lib = tx; links = lk; view = cardsForPhoto(tx, cards, p, lk); } })
      .catch((ex) => { console.warn("Treatment information not loaded:", ex); if (want === p) { lib = []; view = NO_VIEW; infoErr = true; } })
      .finally(() => { if (want === p && dlg.isConnected) drawInfo(); });
  }

  // Other photos of the same treatment and the same area that the patients agreed can be shown: the same concern first.
  // A photo with no area: any photo of the same treatment.
  function relatedOf() {
    // The same treatment: the same name, or both photos belong to the same treatment in the library
    const mine = listOf(p.treatments, p.treatment).map(tlNorm);
    const mineIds = treatmentsForPhoto(lib, p, links).map((t) => t.id);
    const same = (x) => listOf(x.treatments, x.treatment).some((t) => mine.includes(tlNorm(t)))
      || treatmentsForPhoto(lib, x, links).some((t) => mineIds.includes(t.id));
    const overlap = (a, b) => a.some((v) => b.some((w) => tlNorm(v) === tlNorm(w)));
    const ar = listOf(p.areas, p.area);
    const co = listOf(p.concerns, p.concern);
    return (related || []).filter((x) => x.id !== p.id && x.marketingOk && same(x)
      && (!ar.length || overlap(listOf(x.areas, x.area), ar))).map((x) => {
      const c = overlap(listOf(x.concerns, x.concern), co);
      return { x, s: c ? 1 : 0, why: ar.length ? (c ? "Same area and concern" : "Same area") : c ? "Same concern" : "Same treatment" };
    }).sort((m, n) => n.s - m.s || String(n.x.takenDate).localeCompare(String(m.x.takenDate))).slice(0, 12);
  }

  function drawInfo() {
    const box = dlg.querySelector('[data-role="info"]');
    if (!box) return;
    box.hidden = !info;
    if (!info) return;
    if (view === null) { box.innerHTML = '<div class="skeleton" style="height:260px;border-radius:14px"></div>'; return; }
    const tabOf = (k) => (view.tabs && view.tabs[k]) || { main: [], notes: [] };
    const has = (k) => k === "ba" || tabOf(k).main.length > 0 || tabOf(k).notes.length > 0;
    if (!has(tab)) tab = INFO_TABS.find(([k]) => has(k))[0];
    const txt = listOf(p.treatments, p.treatment).join(" + ");
    const names = view.treatments.map((t) => t.name);
    const chips = (names.length ? names : [txt]).map((n) => `<span class="pp-ti-chip">${esc(n)}</span>`).join("")
      + [...listOf(p.areas, p.area), ...listOf(p.concerns, p.concern)].map((x) => `<span class="pp-ti-chip is-area">${esc(x)}</span>`).join("");
    const msg = view.any ? "" : `<p class="pp-ti-msg">${infoErr
      ? "Treatment information couldn't be loaded. Check your connection."
      : `No treatment information has been published for ${esc(txt)} yet.`}</p>`;
    let body;
    if (tab === "ba") {
      const rel = relatedOf();
      const arTxt = listOf(p.areas, p.area).join(", ");
      body = `<h4 class="pp-ti-q">Before and after: the same treatment${arTxt ? ` on the ${esc(arTxt)}` : ""}</h4>${rel.length
        ? `<div class="pp-ti-rel">${rel.map(({ x, why }) => `<button type="button" class="pp-ti-pair" data-rel="${esc(x.id)}" title="${esc(photoTitle(x))}">
            <span class="pp-ti-th${baClass(x.layout)}"><span class="pph-pic" data-ph-th="${esc(x.id)}">${CAM}</span>${shownBa(x) ? baTags(x.layout) : ""}</span>
            <b>${esc(photoTitle(x))}</b><small>${esc([why, resultText(x)].filter(Boolean).join(" · "))}</small></button>`).join("")}</div>
          <p class="pp-ti-small">Only photos the patients agreed can be shown. Names are never shown.</p>`
        : `<p class="pp-ti-none">No other photos of this treatment${arTxt ? ` on the ${esc(arTxt)}` : ""} that patients agreed can be shown.</p>`}`;
    } else {
      const q = INFO_TABS.find(([k]) => k === tab);
      const cur = tabOf(tab);
      // With two treatments on one photo, each general answer says which treatment it's for
      const many = view.treatments.length > 1;
      const forTx = (c) => c.treatments.map((id) => (view.treatments.find((x) => x.id === id) || {}).name).filter(Boolean).join(" + ");
      body = `<h4 class="pp-ti-q">${esc(q[2])}</h4>${cur.main.map((c) =>
          `<div class="pp-ti-a">${many && forTx(c) ? `<b class="pp-ti-for">${esc(forTx(c))}</b>` : ""}${cardTextHtml(c.text)}</div>`).join("")}${
        cur.notes.map((n) => `<div class="pp-ti-note"><b>${esc(n.label)}</b>${cardTextHtml(n.card.text)}</div>`).join("")}`;
    }
    const url = (view.treatments.find((x) => x.url) || {}).url || "";
    const checked = view.reviewedAt
      ? new Date(view.reviewedAt).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
    box.innerHTML = `
      <div class="pp-ti-head">${chips}</div>${msg}
      <div class="pp-ti-tabs" role="tablist" aria-label="About this treatment">${INFO_TABS.map(([k, label]) =>
        `<button type="button" role="tab" class="pp-ti-tab" data-tab="${k}" aria-selected="${k === tab}"${has(k) ? "" : " disabled"}>${TI_ICON[k]}<span>${esc(label)}</span></button>`).join("")}</div>
      <div class="pp-ti-body" role="tabpanel">${body}</div>
      <div class="pp-ti-foot"><span>General information only. Results vary between patients.</span>${
        view.reviewedBy ? `<span>Checked by ${esc(view.reviewedBy)}${checked ? `, ${esc(checked)}` : ""}</span>` : ""}${
        url ? `<a href="${esc(url)}" target="_blank" rel="noopener">More on our website</a>` : ""}${
        canSend ? '<button type="button" class="lh-btn is-primary pp-ti-send" data-act="send-info">Send treatment info</button>' : ""}</div>`;
    if (tab === "ba") watchThumbs(box, relatedOf().map((r) => r.x));
  }
  function drawShow() {
    const t = ++tok;
    dlg.classList.add("is-show");
    dlg.classList.toggle("has-info", info);
    dlg.innerHTML = `
      <div class="ib-prev-head"><strong>${esc(photoTitle(p))}</strong>
        <div class="ib-prev-acts">
          ${back.length ? '<button type="button" class="lh-btn is-quiet" data-act="back">← Previous photo</button>' : ""}
          <button type="button" class="lh-btn${info ? " is-on" : ""}" data-act="info" aria-expanded="${info}">${info ? "Hide treatment info" : "Treatment info"}</button>
          <button type="button" class="lh-btn is-quiet" data-act="close">Close</button>
        </div></div>
      <div class="pp-view-body pp-show-body">
        <div class="ib-prev-body" data-role="pic"><div class="skeleton" style="height:320px;width:100%;border-radius:10px"></div></div>
        <section class="pp-ti" data-role="info" aria-label="Treatment information"${info ? "" : " hidden"}></section>
      </div>`;
    sizeShow();
    loadInfo();
    // The privacy copy when there is one
    (p.maskedPath ? photoMasked(p) : photoFull(p))
      .then((src) => { const el = dlg.querySelector('[data-role="pic"]');
        if (el && t === tok) el.innerHTML = `<span class="ba-box${baClass(p.layout)}"><img src="${esc(src)}" alt="" />${
          p.maskedPath && p.maskLabels ? "" : baTags(p.layout)}</span>`; })
      .catch((ex) => { const el = dlg.querySelector('[data-role="pic"]');
        if (el && t === tok) el.innerHTML = `<p class="ib-empty is-error">${esc(photoError(ex))}</p>`; });
  }


  function draw() {
    if (showcase) { drawShow(); return; }
    const hid = !!p.maskedPath;
    const masked = hid && !orig;
    const t = ++tok;
    dlg.classList.toggle("is-present", !more);
    dlg.innerHTML = `
      <div class="ib-prev-head"><strong>${esc(photoTitle(p))}</strong>
        <div class="ib-prev-acts">
          ${named && p.patientId ? `<a class="lh-btn" href="#/patient/${encodeURIComponent(p.patientId)}" target="_blank" rel="noopener">Open patient</a>` : ""}
          <button type="button" class="lh-btn" data-act="edit">Edit details</button>
          <button type="button" class="lh-btn" data-act="mask">${hid ? "Edit privacy copy" : "Hide identifying features"}</button>
          ${hid ? '<button type="button" class="lh-btn" data-act="download">Download privacy copy</button>' : ""}
          <button type="button" class="lh-btn" data-act="more" aria-expanded="${more}">${more ? "Hide details" : "More details"}</button>
          <button type="button" class="lh-btn is-quiet" data-act="close">Close</button>
        </div></div>
      ${p.marketingOk && !hid ? `<p class="pp-warn">${SHIELD}<span>Agreed for marketing, but the eyes and other identifying features
        aren't hidden yet. Press <b>Hide identifying features</b> before this photo is shared.</span></p>` : ""}
      ${hid ? `<div class="pp-sw" role="group" aria-label="Which version">
        <button type="button" class="${masked ? "is-on" : ""}" data-view="mask" aria-pressed="${masked}">${SHIELD}Privacy copy</button>
        <button type="button" class="${masked ? "" : "is-on"}" data-view="orig" aria-pressed="${!masked}">Original</button></div>` : ""}
      <div class="pp-view-body">
        <div class="ib-prev-body" data-role="pic"><div class="skeleton" style="height:320px;width:100%;border-radius:10px"></div></div>
        <dl class="ib-info-dl pp-dl">
          <dt>Patient</dt><dd>${!p.patientId ? '<span class="muted">Not linked to a patient</span>' : named
            ? `${esc(p.patientName)}${p.pttId ? ` <small class="muted">${esc(p.pttId)}</small>` : ""}${
              showName ? "" : ' <button type="button" class="lh-btn is-quiet" data-act="who">Hide</button>'}`
            : '<span class="muted">Hidden</span> <button type="button" class="lh-btn is-quiet" data-act="who">Show</button>'}</dd>
          <dt>${p.treatments.length > 1 ? "Treatments" : "Treatment"}</dt><dd>${esc(p.treatments.join(", ") || p.treatment)}</dd>
          ${p.areas.length ? `<dt>${p.areas.length > 1 ? "Areas" : "Area"}</dt><dd>${esc(p.areas.join(", "))}</dd>` : ""}
          ${p.concerns.length ? `<dt>${p.concerns.length > 1 ? "Concerns" : "Concern"}</dt><dd>${esc(p.concerns.join(", "))}</dd>` : ""}
          ${BA[p.layout] ? `<dt>Type</dt><dd>${esc(BA[p.layout])}</dd>` : ""}
          <dt>Treatment date</dt><dd>${esc(dayText(p.apptDate) || "Not recorded")} <small class="muted">${esc(agoText(p.apptDate))}</small></dd>
          <dt>Photo taken</dt><dd>${esc(dayText(p.takenDate) || "Not recorded")} <small class="muted">${esc(resultText(p))}</small></dd>
          <dt>Marketing</dt><dd>${p.marketingOk
            ? `Patient agreed${p.marketingBy ? ` (recorded by ${esc(p.marketingBy)}${p.marketingAt ? `, ${esc(stamp(p.marketingAt))}` : ""})` : ""}`
            : "Not agreed: clinical record only"}</dd>
          <dt>Identity</dt><dd>${hid
            ? `Hidden in the privacy copy${p.maskedBy ? ` (by ${esc(p.maskedBy)}${p.maskedAt ? `, ${esc(stamp(p.maskedAt))}` : ""})` : ""}`
            : "Not hidden"}${hid && p.maskData && p.maskData.ai
            ? `<br><small class="pp-ai">AI changes: ${esc(p.maskData.ai.what || "yes")}</small>` : ""}</dd>
          <dt>Added</dt><dd>${esc([stamp(p.created), p.createdBy && `by ${p.createdBy}`].filter(Boolean).join(" "))}</dd>
          ${p.log.length > 1 ? `<dt>Changes</dt><dd>${p.log.slice(1).slice(-5).reverse().map((l) =>
            `<div class="pp-log">${esc(l.what)} <small class="muted">${esc([stamp(l.at), l.by].filter(Boolean).join(" · "))}</small></div>`).join("")}</dd>` : ""}
        </dl>
      </div>
      <div class="pp-view-foot"><button type="button" class="ff-btn is-danger" data-act="delete">Delete photo</button></div>`;
    (masked ? photoMasked(p) : photoFull(p))
      .then((src) => { const el = dlg.querySelector('[data-role="pic"]');
        if (el && t === tok) el.innerHTML = `<span class="ba-box${baClass(p.layout)}"><img src="${esc(src)}" alt="" />${
          masked && p.maskLabels ? "" : baTags(p.layout)}</span>`; })
      .catch((ex) => { const el = dlg.querySelector('[data-role="pic"]');
        if (el && t === tok) el.innerHTML = `<p class="ib-empty is-error">${esc(photoError(ex))}</p>`; });
  }
  dlg.addEventListener("click", async (e) => {
    if (e.target === dlg) { dlg.close(); return; }
    if (e.target.closest("a[href]")) return;
    const v = e.target.closest("[data-view]");
    if (v) { orig = v.dataset.view === "orig"; draw(); return; }
    const tb = e.target.closest("[data-tab]");
    if (tb) { if (!tb.disabled) { tab = tb.dataset.tab; drawInfo(); } return; }
    const rl = e.target.closest("[data-rel]");
    if (rl) {   // Before and after: open that photo here (Previous photo comes back)
      const x = related.find((r) => r.id === rl.dataset.rel);
      if (x) { back.push(p); p = x; drawShow(); }
      return;
    }
    const b = e.target.closest("[data-act]");
    if (!b) return;
    if (b.dataset.act === "close") { dlg.close(); return; }
    if (b.dataset.act === "send-info") {   // loaded only when needed, so the gallery stays quick
      import("./treatment-send.js")
        .then((m) => m.openSendTreatmentInfo({ treatments: (view && view.treatments) || [] }))
        .catch((ex) => { console.error("Send treatment info didn't open:", ex); showToast("Couldn't open Send treatment info. Refresh the page and try again."); });
      return;
    }
    if (b.dataset.act === "info") {   // Before/After Gallery: Treatment info on or off (remembered on this computer)
      info = !info;
      try { localStorage.setItem("pp-info-open", info ? "1" : "0"); } catch { /* not essential */ }
      dlg.classList.toggle("has-info", info);
      b.textContent = info ? "Hide treatment info" : "Treatment info";
      b.classList.toggle("is-on", info);
      b.setAttribute("aria-expanded", String(info));
      drawInfo();
      sizeShow();
      return;
    }
    if (b.dataset.act === "back") { const prev = back.pop(); if (prev) { p = prev; drawShow(); } return; }
    if (b.dataset.act === "more") {   // no redraw, so the photo doesn't reload
      more = !more;
      dlg.classList.toggle("is-present", !more);
      b.textContent = more ? "Hide details" : "More details";
      b.setAttribute("aria-expanded", String(more));
      return;
    }
    if (b.dataset.act === "who") { named = !named; draw(); return; }
    if (b.dataset.act === "mask") {
      if (await openMaskEditor(p)) { orig = false; if (dlg.isConnected) draw(); onChange(); }
      return;
    }
    if (b.dataset.act === "download") {
      if (p.maskData && p.maskData.ai && !(await confirmDialog({
        title: "This copy was changed with AI",
        message: `This privacy copy was changed with AI (${p.maskData.ai.what || "AI changes"}). Ahpra's rules on edited before and after photos apply to advertising: check it's suitable before using it.`,
        confirmLabel: "Download", tone: "warning",
      }))) return;
      try {
        const src = await photoMasked(p);
        const a = document.createElement("a");
        a.href = src;
        // No patient name in the file name: this copy is the one that leaves the clinic
        a.download = `${[p.treatment, p.takenDate, "privacy"].join(" ").replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-")}.jpg`;
        document.body.appendChild(a);
        a.click();
        a.remove();
      } catch (ex) { showToast(photoError(ex)); }
      return;
    }
    if (b.dataset.act === "edit") {
      const r = await photoDetailsDialog({ photo: p });
      if (!r) return;
      try {
        await photoUpdate(p, {
          patientId: r.patient.id, patientName: r.patient.name, pttId: r.patient.pttId,
          apptDate: r.apptDate, takenDate: r.takenDate, ...tagFields(r), marketingOk: r.marketingOk, layout: r.layout,
        }, p.patientId && !r.patient.id ? `Patient removed${p.pttId ? ` (was ${p.pttId})` : ""}` : "Details changed");
        if (!p.patientId) named = false;
        if (dlg.isConnected) draw();
        showToast("Photo details saved");
        onChange();
      } catch (ex) { showToast(photoError(ex)); }
      return;
    }
    if (b.dataset.act === "delete") {
      const why = await reasonDialog(named ? `Delete this photo of ${p.patientName}?` : `Delete “${photoTitle(p)}”?`);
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
  sizeShow();   // now it's on screen, it can be measured (before the first paint, so nothing jumps)
}
// Several photos (e.g. from the calendar): a grid; tap one to open it. One photo opens straight away.
export function openPhotoSet(list, { title = "Photos", onChange = () => {} } = {}) {
  if (!list || !list.length) return;
  if (list.length === 1) { openPhoto(list[0], { onChange }); return; }
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog ib-preview ph-set";
  dlg.innerHTML = `
    <div class="ib-prev-head"><strong>${esc(title)}</strong>
      <div class="ib-prev-acts"><button type="button" class="lh-btn is-quiet" data-act="close">Close</button></div></div>
    <div class="ph-grid">${list.map(tileHtml).join("")}</div>`;
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg || e.target.closest('[data-act="close"]')) { dlg.close(); return; }
    const o = e.target.closest("[data-ph-open]");
    if (!o) return;
    const p = list.find((x) => x.id === o.dataset.phOpen);
    if (p) openPhoto(p, { onChange: () => { dlg.close(); onChange(); } });
  });
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
  watchThumbs(dlg, list);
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

/* ---------- The patient's page: Photos ---------- */

// Patient photos folders, with where they sit in the Image Bank: [{ id, label }]
export async function photoFolders() {
  const tree = await bankFolders();
  const byId = new Map(tree.map((f) => [f.id, f]));
  const label = (f) => {
    const names = [];
    for (let x = f, g = 0; x && g++ < 30; x = byId.get(x.parentId)) names.unshift(x.name);
    return names.join(" › ");
  };
  return tree.filter((f) => f.photos).map((f) => ({ id: f.id, label: label(f) }));
}

function pickFiles(cb) {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = "image/jpeg,image/png,image/webp";
  inp.multiple = true;
  inp.hidden = true;
  inp.addEventListener("change", () => { const files = [...inp.files]; inp.remove(); if (files.length) cb(files); });
  inp.addEventListener("cancel", () => inp.remove());
  document.body.appendChild(inp);
  inp.click();
}

export function photosSectionHtml() {
  return `
    <details class="section-card ph-card" data-key="photos">
      <summary>
        <span class="pc-head">${CHEV}<span class="ph-head-ic">${CAM}</span><span class="pc-title">Photos</span><span class="hint ph-count">…</span></span>
        <button type="button" class="ph-add" data-ph="add">+ Add photos</button>
      </summary>
      <div class="section-body ph-body"><div class="skeleton sm"></div></div>
    </details>`;
}

// The gallery: grouped by treatment date, newest first, with a chip for each treatment. Staff without
// clinical access don't see the section at all. onChange: after a photo is added, changed or deleted.
export function mountPatientPhotos(root, patient, { onChange = () => {} } = {}) {
  const card = root.querySelector('details[data-key="photos"]');
  if (!card) return { reload: () => {} };
  const body = card.querySelector(".ph-body");
  const hint = card.querySelector(".ph-count");
  const me = { id: patient.id, name: patient.name, pttId: patient.pttId || "" };
  let list = [];
  let tx = "";   // the treatment chip that's on ("" = all)
  let tok = 0;
  const changed = () => { load(true); onChange(); };

  async function load(force = false) {
    const t = ++tok;
    if (!(await canSeePhotos())) { card.remove(); return; }
    try {
      const l = await photosForPatient([patient.id, ...patientIds(patient)], { force });
      if (t !== tok || !card.isConnected) return;
      list = l;
      draw();
    } catch (err) {
      if (t !== tok || !card.isConnected) return;
      console.error("Patient photos failed:", err);
      hint.textContent = "—";
      body.innerHTML = `<p class="empty-note error">${esc(photoError(err))}</p>`;
    }
  }

  function draw() {
    hint.textContent = list.length ? plural(list.length, "photo") : "None yet";
    card.classList.toggle("is-empty", !list.length);
    if (!list.length) {
      body.innerHTML = '<p class="empty-note">No photos for this patient yet. Use <b>+ Add photos</b>, or add them in a patient photos folder in the Image Bank.</p>';
      return;
    }
    const counts = new Map();
    list.forEach((p) => counts.set(p.treatment, (counts.get(p.treatment) || 0) + 1));
    if (tx && !counts.has(tx)) tx = "";
    const chips = counts.size > 1 ? `<div class="ph-chips">
      <button type="button" class="ph-chip${tx ? "" : " is-on"}" data-tx="">All <em>${list.length}</em></button>
      ${[...counts].sort((a, b) => b[1] - a[1]).map(([t, n]) =>
        `<button type="button" class="ph-chip${t === tx ? " is-on" : ""}" data-tx="${esc(t)}">${esc(t)} <em>${n}</em></button>`).join("")}</div>` : "";
    const shown = tx ? list.filter((p) => p.treatment === tx) : list;
    const groups = new Map();
    shown.forEach((p) => { if (!groups.has(p.apptDate)) groups.set(p.apptDate, []); groups.get(p.apptDate).push(p); });
    body.innerHTML = chips + [...groups.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([k, ps]) => `
      <div class="ph-group">
        <p class="ph-date"><b>${esc(dayText(k) || "Treatment date not recorded")}</b> · ${esc([...new Set(ps.map((p) => p.treatment))].join(", "))}
          ${k ? `<span class="muted">· ${esc(agoText(k))}</span>` : ""}</p>
        <div class="ph-grid">${ps.map(tileHtml).join("")}</div>
      </div>`).join("");
    watchThumbs(body, list);
  }

  async function addPhotos() {
    let folders;
    try { folders = await photoFolders(); } catch (err) { showToast(photoError(err)); return; }
    if (!folders.length) {
      showToast("First make a patient photos folder in the Image Bank: ⋯ on a folder → Make it a patient photos folder.");
      return;
    }
    pickFiles(async (files) => {
      let last = null;
      let n = 0;
      for (let i = 0; i < files.length; i++) {
        const d = await photoDetailsDialog({ file: files[i], last, patient: me, folders,
          count: files.length > 1 ? `Photo ${i + 1} of ${files.length}` : "" });
        if (!d) break;
        last = d;
        showToast("Saving the photo…");
        try {
          const np = await photoUpload({ file: files[i], ...d });
          n++;
          if (d.hide) await openMaskEditor(np);
        }
        catch (err) { console.error("Patient photo upload failed:", err); showToast(photoError(err)); }
      }
      if (n) { showToast(n === 1 ? "Photo added" : `${n} photos added`); card.open = true; changed(); }
    });
  }

  card.addEventListener("click", (e) => {
    if (e.target.closest('[data-ph="add"]')) { e.preventDefault(); addPhotos(); return; }
    const c = e.target.closest("[data-tx]");
    if (c) { tx = c.dataset.tx; draw(); return; }
    const o = e.target.closest("[data-ph-open]");
    if (o) {
      const p = list.find((x) => x.id === o.dataset.phOpen);
      if (p) openPhoto(p, { onChange: changed, showName: true });
    }
  });
  load();
  return { reload: () => load(true) };
}
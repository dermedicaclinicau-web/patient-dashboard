// Before/After Gallery → Treatment info → Send treatment info. Emails the patient the treatment information,
// using the Task Manager template (a live To Patient task with a Treatments field), without leaving the photo.
// Sent the same way as Task Manager (sendTaskEmail), so it's in Task history and on the patient's file.
// Privacy: the photo's own patient is never used, and no list of other patients is shown; staff search by name.
import { auth } from "./firebase-config.js";
import { listTaskTypes, TASK_CHOICE_TYPES, parseAttachment } from "./task-types.js";
import { loadSource } from "./task-sources.js";
import { searchPatients } from "./task-runner.js";
import { getPatient } from "./patients.js";
import { callApi } from "./appointments.js";
import { formatChoice, fillTemplate, fillTemplateHtml, emailShell, clinicDetails, EMAIL_RE } from "./task-tokens.js";
import { hydrateRichImages } from "./rich-html.js";
import { getLetterhead } from "./form-templates.js";
import { printablePdf } from "./form-delivery.js";
import { tlNorm } from "./treatment-cards-api.js";
import { can } from "./perms.js";
import { showToast, formatMobile, formatDobLong } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const todayLong = () => new Date().toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
const txFieldOf = (t) => t.fields.find((f) => TASK_CHOICE_TYPES.includes(f.type) && f.source === "treatments");
const FULL_ONLY = /\{\s*(upcoming appointments|treatment plan|skin script|aftercare)\s*\}/i;

async function myName() {
  try { return String((await auth.currentUser.getIdTokenResult()).claims.staffName || ""); } catch { return ""; }
}

// What only the full task screen can do: [] when it can be sent from the photo
function blockers(task) {
  const tx = txFieldOf(task);
  const out = [];
  if (FULL_ONLY.test(`${task.subject} ${task.body}`)) {
    out.push("Its message uses {Upcoming appointments}, {Treatment plan}, {Skin Script} or {Aftercare}, which are filled in on the full task screen.");
  }
  if (task.fields.some((f) => f !== tx && f.required)) out.push("It has other questions that must be answered.");
  if (task.attachments.some((a) => parseAttachment(a).mode !== "blank")) out.push("It attaches a form that's filled in before sending.");
  return out;
}

function sendError(err) {
  const code = err && (err.code || err.error);
  return {
    UNAUTHORIZED: "Your session has expired. Refresh the page and try again.",
    TASK_NOT_LIVE: "The email template has been unpublished. Ask an Admin to publish it again.",
    NO_PATIENT: "Choose the patient first.",
    BAD_EMAIL: "Check the email address and try again.",
    RATE_LIMITED: "You've sent a lot of emails in the last hour. Try again a little later.",
    QUOTA: "The clinic's email limit for today has been reached. Try again tomorrow.",
    PDF_FAILED: "The attachment couldn't be prepared. Try again.",
    INVALID_PIN: "The server hasn't been updated yet. In Apps Script, deploy a new version.",
  }[code] || (err && err.message && !code ? err.message : `Couldn't send${code ? ` (${code})` : ""}. Try again.`);
}

// treatments: the photo's treatments from the Treatment information library ({ name, url, match })
export async function openSendTreatmentInfo({ treatments = [] } = {}) {
  if (!can("tasks.run") || !can("tasks.patient")) {
    showToast("Ask an Admin for access to To Patient tasks to send treatment information.");
    return;
  }
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog ts-dlg";
  dlg.innerHTML = '<div class="skeleton" style="height:260px;border-radius:12px"></div>';
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
  const $ = (s) => dlg.querySelector(s);
  const fail = (title, msg) => {
    dlg.innerHTML = `<div class="lh-form"><div class="lh-dialog-head"><h3>${esc(title)}</h3><p>${esc(msg)}</p></div>
      <div class="lh-actions"><button type="button" class="lh-btn is-primary" data-act="cancel">Close</button></div></div>`;
    $('[data-act="cancel"]').addEventListener("click", () => dlg.close());
  };

  const S = { tasks: [], task: null, opts: [], picked: new Set(), patient: null, to: "", results: [], status: "", seq: 0,
    sending: false, lh: null, me: "" };
  let config = [];
  try {
    let types;
    [types, config, S.lh, S.me] = await Promise.all([
      listTaskTypes({ isAdmin: false }),
      loadSource("treatments").catch(() => []),
      getLetterhead().catch(() => null),
      myName(),
    ]);
    const isInfo = (t) => (/treatment info/i.test(t.name) ? 1 : 0);
    S.tasks = types.filter((t) => t.category === "patient" && !t.useFor && txFieldOf(t))
      .sort((a, b) => isInfo(b) - isInfo(a) || a.name.localeCompare(b.name, "en-AU"));
  } catch (err) {
    console.error("Send treatment info not loaded:", err);
    if (dlg.isConnected) fail("Couldn't open this", "Check your connection and try again.");
    return;
  }
  if (!dlg.isConnected) return;
  if (!S.tasks.length) {
    fail("No email template yet", "In Task Manager → Task types, publish a To Patient task with a Treatments field (for example Send Treatment Information).");
    return;
  }
  S.task = S.tasks[0];

  // The photo's treatments first (named as in Settings, with Settings' website link), then the rest of the list
  const fromPhoto = treatments.map((t) => {
    const words = [t.name, ...(t.match || [])].map(tlNorm).filter((w) => w.trim());
    const hit = config.find((o) => tlNorm(o.label) === tlNorm(t.name)) || config.find((o) => words.some((w) => tlNorm(o.label).includes(w)));
    return { label: t.name, link: t.url || (hit && hit.link) || "", photo: true, same: hit ? hit.label : "" };
  });
  const taken = new Set(fromPhoto.flatMap((o) => [tlNorm(o.label), o.same && tlNorm(o.same)]).filter(Boolean));
  S.opts = [...fromPhoto, ...config.filter((o) => !taken.has(tlNorm(o.label)))];
  fromPhoto.forEach((o) => S.picked.add(o.label));

  dlg.innerHTML = `<form class="lh-form ts-form" novalidate>
      <div class="lh-dialog-head"><h3>Send treatment information</h3>
        <p>Emails the patient the information and website links, using the Task Manager template. It's saved in Task history and on their file.</p></div>
      <div class="ts-sec"><span class="lh-label">Who is it for?</span><div data-role="who"></div></div>
      <div class="ts-sec"><span class="lh-label">Treatments</span><div data-role="tx"></div></div>
      ${S.tasks.length > 1 ? `<label class="ts-sec"><span class="lh-label">Email template</span>
        <select class="fb-select" data-role="task">${S.tasks.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join("")}</select></label>` : ""}
      <details class="ts-sec ts-prev-wrap" data-role="prevwrap"><summary>Preview the email</summary><div data-role="prev"></div></details>
      <div data-role="block"></div>
      <p class="lh-error" role="alert" data-role="err" hidden></p>
      <div class="lh-actions">
        <a class="lh-btn is-quiet" data-role="full" href="#">Open in Task Manager</a>
        <span class="ts-sp"></span>
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        <button type="submit" class="lh-btn is-primary" data-role="send">Send email</button>
      </div></form>`;
  const form = $("form");
  const showErr = (m) => { const p = $('[data-role="err"]'); p.textContent = m || ""; p.hidden = !m; };

  /* ---------- Who ---------- */
  function checkTo() {
    const w = $('[data-role="towarn"]');
    if (!w) return;
    const onFile = String((S.patient && S.patient.email) || "").toLowerCase();
    const v = S.to.trim().toLowerCase();
    w.textContent = onFile ? "This isn't the email address on the patient's record." : "There's no email on this patient's record. Type one in.";
    w.hidden = onFile ? (!v || v === onFile) : false;
  }
  function drawResults() {
    const box = $('[data-role="results"]');
    if (!box) return;
    box.innerHTML = S.status === "searching" ? '<p class="muted ts-note">Searching…</p>'
      : S.status === "none" ? '<p class="muted ts-note">No patients found. Try their last name.</p>'
      : S.status === "error" ? '<p class="ts-warn">Couldn\'t search. Check your connection.</p>'
      : S.results.map((r) => `<button type="button" class="ts-res" data-pid="${esc(r.id)}"><b>${esc(r.name)}</b>${
          r.dob ? `<small>DOB ${esc(r.dob)}</small>` : ""}</button>`).join("");
  }
  function drawWho() {
    const box = $('[data-role="who"]');
    if (S.patient) {
      const p = S.patient;
      box.innerHTML = `<div class="ts-chosen"><span class="ts-pchip"><b>${esc(p.name)}</b><small>${esc([formatDobLong(p.dobKey) || p.dob,
          p.mobile && formatMobile(p.mobile)].filter(Boolean).join(" · "))}</small></span>
          <button type="button" class="lh-btn is-quiet" data-act="change">Change</button></div>
        <label class="lh-field"><span class="lh-label">Email</span>
          <input class="fe-input" type="email" data-role="to" maxlength="254" value="${esc(S.to)}" placeholder="No email on file. Type one in."></label>
        <small class="ts-warn" data-role="towarn" hidden></small>`;
      checkTo();
      return;
    }
    box.innerHTML = `<input class="fe-input" type="search" data-role="q" placeholder="Search for the patient by name" autocomplete="off"
        spellcheck="false" aria-label="Search for the patient"><div class="ts-results" data-role="results"></div>`;
    drawResults();
  }
  async function choose(pid) {
    let p = null;
    try { p = await getPatient(pid); } catch (err) { console.warn("Patient not loaded:", err); }
    if (!dlg.isConnected) return;
    if (!p) { showErr("Couldn't open that patient. Try again."); return; }
    S.patient = p;
    S.to = p.email || "";
    showErr("");
    drawWho(); drawFull(); drawPreview();
    const to = $('[data-role="to"]');
    if (to && !to.value) to.focus();
  }

  /* ---------- Treatments ---------- */
  function drawTx() {
    $('[data-role="tx"]').innerHTML = `${S.opts.length > 8
        ? '<input type="search" class="fe-input ts-txq" data-role="txq" placeholder="Find another treatment" aria-label="Find a treatment">' : ""}
      <div class="ts-txlist">${S.opts.map((o, i) => `<label class="ts-tx${o.photo ? " is-photo" : ""}" data-find="${esc(o.label.toLowerCase())}">
          <input type="checkbox" data-tx="${i}"${S.picked.has(o.label) ? " checked" : ""}><span>${esc(o.label)}</span>
          ${o.photo ? "<em>This photo</em>" : ""}${o.link ? "" : '<small class="ts-nolink">No website link</small>'}</label>`).join("")
        || '<p class="muted ts-note">No treatments to choose from.</p>'}</div>`;
  }
  const chosen = () => S.opts.filter((o) => S.picked.has(o.label));

  /* ---------- The email ---------- */
  function values() {
    const p = S.patient || {};
    const c = clinicDetails(S.lh);
    const f = txFieldOf(S.task);
    const m = new Map();
    const set = (k, v) => m.set(k.toLowerCase(), v == null ? "" : String(v));
    set("First name", p.firstName); set("Full name", p.name); set("Email", S.to.trim() || p.email);
    set("Mobile", p.mobile ? formatMobile(p.mobile) : ""); set("Date of birth", formatDobLong(p.dobKey) || p.dob);
    set("Today", todayLong()); set("Staff name", S.me);
    set("Clinic phone", c.phone); set("Clinic email", c.email); set("Clinic address", c.address);
    set("Treatment info", formatChoice({ ...f, display: "links" }, chosen()));
    S.task.fields.forEach((x) => { if (x.label.trim()) set(x.label.trim(), x === f ? formatChoice(x, chosen()) : ""); });
    return m;
  }
  const subjectOf = (v) => fillTemplate(S.task.subject, v).replace(/\[\[([^|\]]+)\|[^\]]+\]\]/g, "$1").trim();
  const htmlOf = (v) => emailShell(fillTemplateHtml(S.task.body, v), S.task.style,
    { clinic: clinicDetails(S.lh), hasLogo: !!(S.lh && S.lh.logo) });
  function drawPreview() {
    const box = $('[data-role="prev"]');
    if (!box || !$('[data-role="prevwrap"]').open) return;
    const v = values();
    box.innerHTML = `<p class="ts-subj"><span>Subject</span>${esc(subjectOf(v))}</p><div class="ts-mail">${htmlOf(v)}</div>`;
    hydrateRichImages(box.querySelector(".ts-mail"), { logo: (S.lh && S.lh.logo) || "" });
  }
  function drawFull() {
    $('[data-role="full"]').href = `#/tasks/run/${encodeURIComponent(S.task.id)}${S.patient ? `/${encodeURIComponent(S.patient.id)}` : ""}`;
    const b = blockers(S.task);
    $('[data-role="send"]').disabled = !!b.length || S.sending;
    $('[data-role="block"]').innerHTML = b.length ? `<p class="ts-block"><b>“${esc(S.task.name)}” needs the full task screen.</b>
      ${esc(b[0])} Use <b>Open in Task Manager</b>.</p>` : "";
  }

  /* ---------- Events ---------- */
  let timer = 0;
  dlg.addEventListener("input", (e) => {
    const t = e.target;
    if (t.matches('[data-role="q"]')) {
      clearTimeout(timer);
      const q = t.value.trim();
      if (q.length < 2) { S.results = []; S.status = ""; drawResults(); return; }
      S.status = "searching";
      drawResults();
      const my = ++S.seq;
      timer = setTimeout(async () => {
        try {
          const r = await searchPatients(q);
          if (my !== S.seq) return;
          S.results = r;
          S.status = r.length ? "" : "none";
        } catch (err) {
          console.warn("Patient search failed:", err);
          if (my !== S.seq) return;
          S.results = [];
          S.status = "error";
        }
        if (dlg.isConnected) drawResults();
      }, 250);
    } else if (t.matches('[data-role="to"]')) {
      S.to = t.value;
      checkTo();
    } else if (t.matches('[data-role="txq"]')) {
      const q = t.value.trim().toLowerCase();
      dlg.querySelectorAll(".ts-tx").forEach((r) => { r.hidden = !!q && !r.classList.contains("is-photo") && !r.dataset.find.includes(q); });
    } else if (t.matches("[data-tx]")) {
      const o = S.opts[Number(t.dataset.tx)];
      if (t.checked) S.picked.add(o.label); else S.picked.delete(o.label);
      drawPreview();
    } else if (t.matches('[data-role="task"]')) {
      S.task = S.tasks[Number(t.value)];
      drawFull();
      drawPreview();
    }
  });
  $('[data-role="prevwrap"]').addEventListener("toggle", drawPreview);
  dlg.addEventListener("click", (e) => {
    if (e.target.closest('[data-role="full"]')) {   // going to Task Manager: close the photo too
      document.querySelectorAll("dialog[open]").forEach((d) => d.close());
      return;
    }
    if (e.target.closest('[data-act="cancel"]')) { dlg.close(); return; }
    if (e.target.closest('[data-act="change"]')) {
      S.patient = null;
      S.to = "";
      drawWho(); drawFull(); drawPreview();
      const q = $('[data-role="q"]');
      if (q) q.focus();
      return;
    }
    const r = e.target.closest("[data-pid]");
    if (r) choose(r.dataset.pid);
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (S.sending) return;
    const prob = !S.patient ? "Search for the patient this is for, and choose them."
      : !EMAIL_RE.test(S.to.trim()) ? "Enter the patient's email address."
      : !chosen().length ? "Tick at least one treatment."
      : blockers(S.task)[0] || "";
    if (prob) { showErr(prob); return; }
    S.sending = true;
    showErr("");
    const btn = $('[data-role="send"]');
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      const v = values();
      const f = txFieldOf(S.task);
      const attachments = [];
      for (const a of S.task.attachments.map(parseAttachment)) attachments.push(await printablePdf({ templateId: a.id, patient: S.patient }));
      const answers = S.task.fields.filter((x) => x.label.trim()).map((x) => ({
        id: x.id, label: x.label.trim(), type: x.type,
        value: x === f ? chosen().map((o) => o.label) : "",
        text: x === f ? formatChoice(x, chosen()).slice(0, 3000) : "",
      }));
      const r = await callApi({
        action: "sendTaskEmail", taskId: S.task.id, patientId: S.patient.id, to: S.to.trim(),
        cc: S.task.recipients.cc || "", staffIds: [], todo: null, answers,
        subject: subjectOf(v), html: htmlOf(v), attachments,
      });
      if (r && r.ok === false) throw Object.assign(new Error(r.error || "SERVER_ERROR"), { code: r.error });
      showToast(`Treatment information sent to ${S.patient.name}`);
      dlg.close();
    } catch (err) {
      console.error("Treatment info not sent:", err);
      showErr(sendError(err));
      btn.disabled = false;
      btn.textContent = "Send email";
    } finally {
      S.sending = false;
    }
  });

  drawWho();
  drawTx();
  drawFull();
  const q = $('[data-role="q"]');
  if (q) q.focus();
}
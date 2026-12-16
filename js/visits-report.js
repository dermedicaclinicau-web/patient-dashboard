// Reporting → Patient visits: who came in between two dates, for chosen services, and whether they're booked again
import { callApi } from "./appointments.js";
import { showToast } from "./utils.js";
import { auth } from "./firebase-config.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (k) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const addDays = (k, n) => { const d = parse(k); d.setDate(d.getDate() + n); return keyOf(d); };
const nice = (k) => { const d = parse(k); return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : ""; };
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const PRESETS = [["30", "Last 30 days"], ["90", "Last 90 days"], ["180", "Last 6 months"], ["365", "Last 12 months"],
  ["year", "This year"], ["custom", "Choose dates"]];
const SENT_HOW = { email: "Emailed", text: "Texted", call: "Called", chat: "Chatted", reply: "Replied" };
const MAX_PICK = 250;   // patients in one campaign draft (the same limit as Apps Script)
const SKELETON = '<div class="skeleton" style="height:320px;border-radius:14px"></div>';

export function mountVisitsReport(body, { csv } = {}) {
  const today = keyOf(new Date());
  const yesterday = addDays(today, -1);
  const st = {
    preset: "90", from: addDays(yesterday, -89), to: yesterday, data: null,
    svcs: new Set(), svcQ: "", panel: false, staff: -1, next: "all", q: "", hideDnc: false,
    sort: "lastDay", dir: -1, show: 300,
    typedFrom: "", typedTo: "",   // Choose dates: what's in the boxes, used when Show is pressed
    picked: new Set(), making: "",   // ticked patients (kept while filtering), and the draft being made
  };
  const MIN_DAY = "2015-01-01";
  // "" when the typed dates can be used, otherwise why not
  function datesProblem(from, to) {
    const ok = (k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && k >= MIN_DAY && k <= yesterday && !!parse(k);
    if (!from || !to) return "Choose both dates.";
    if (!ok(from) || !ok(to)) return `Dates need to be between ${nice(MIN_DAY)} and yesterday.`;
    if (from > to) return "The From date needs to be before the To date.";
    if ((parse(to) - parse(from)) / 864e5 > 731) return "Choose up to two years at a time.";
    return "";
  }

  body.innerHTML = `<div data-role="tools"></div><div data-role="panel"></div><div data-role="out">${SKELETON}</div>
    <div class="vr-pickbar" data-role="pick" hidden></div>`;
  const pickEl = body.querySelector('[data-role="pick"]');
  const toolsEl = body.querySelector('[data-role="tools"]');
  const panelEl = body.querySelector('[data-role="panel"]');
  const out = body.querySelector('[data-role="out"]');

const VR_PRESETS = [
  ["30", "Last 30 days"], ["90", "Last 3 months"], ["180", "Last 6 months"],
  ["365", "Last 12 months"], ["year", "This year"], ["custom", "Choose dates"],
];
const kOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function setPreset(v) {
  st.preset = v;
  if (v === "custom") return;
  const end = parse(yesterday);
  const start = v === "year"
    ? new Date(end.getFullYear(), 0, 1)
    : new Date(end.getFullYear(), end.getMonth(), end.getDate() - Number(v) + 1);
  st.from = kOf(start) > yesterday ? yesterday : kOf(start);   // 1 January: "This year" is just yesterday
  st.to = yesterday;
}

    // Choose dates: keeps what's typed, and says (without redrawing) whether Show will work
  function typedDate() {
    const fromEl = toolsEl.querySelector('[data-f="from"]');
    const toEl = toolsEl.querySelector('[data-f="to"]');
    if (!fromEl || !toEl) return "";
    st.typedFrom = fromEl.value;
    st.typedTo = toEl.value;
    const why = datesProblem(st.typedFrom, st.typedTo);
    const msg = toolsEl.querySelector('[data-role="datemsg"]');
    const same = st.typedFrom === st.from && st.typedTo === st.to;
    if (msg) {
      msg.textContent = why && st.typedFrom && st.typedTo ? why : !why && !same ? "Press Show to update the report." : "";
      msg.classList.toggle("is-bad", !!why && !!st.typedFrom && !!st.typedTo);
    }
    return why;
  }

  function applyDates() {
    const why = typedDate();
    if (why) {
      const msg = toolsEl.querySelector('[data-role="datemsg"]');
      if (msg) { msg.textContent = why; msg.classList.add("is-bad"); }
      return;
    }
    if (st.typedFrom === st.from && st.typedTo === st.to && st.data) return;
    st.from = st.typedFrom;
    st.to = st.typedTo;
    drawTools();
    load();
  }

  toolsEl.addEventListener("click", (e) => {
  const p = e.target.closest("[data-preset]");
  if (p) {
    if (p.dataset.preset === st.preset) return;
    setPreset(p.dataset.preset);
    st.typedFrom = st.from;
    st.typedTo = st.to;
    drawTools();
    if (st.preset === "custom") toolsEl.querySelector('[data-f="from"]')?.focus();
    else load();
    return;
  }
  if (e.target.closest('[data-act="reset"]')) {
    st.svcs.clear();
    st.svcQ = ""; st.staff = -1; st.next = "all"; st.q = ""; st.hideDnc = false; st.panel = false;
    st.show = 300;
    setPreset("90");
    st.picked.clear();
    drawPick();
    st.typedFrom = st.from;
    st.typedTo = st.to;
    drawTools();
    drawPanel();
    load();
  }
});

  async function load(fresh = false) {
    out.innerHTML = SKELETON;
    try {
      const r = await callApi({ action: "reports", op: "visits", from: st.from, to: st.to, fresh });
      if (!out.isConnected) return;
      if (r.problem) { out.innerHTML = `<div class="tm-empty is-error">${esc(r.problem)}</div>`; return; }
      // Services picked before still apply, if they're in the new dates too
      const keep = st.data ? [...st.svcs].map((i) => st.data.services[i]) : [];
      const staffName = st.data && st.staff >= 0 ? st.data.staff[st.staff] : "";
      st.data = r;
      st.svcs = new Set(keep.map((s) => r.services.indexOf(s)).filter((i) => i >= 0));
      st.staff = staffName ? r.staff.indexOf(staffName) : -1;
      st.show = 300;
      drawTools();
      drawPanel();
      draw();
    } catch (err) {
      console.error("Patient visits failed:", err);
      if (out.isConnected) out.innerHTML = `<div class="tm-empty is-error">${esc((err && err.message) || "Couldn't load the report. Try again.")}</div>`;
    }
  }

function drawTools() {
  const nSvc = st.svcs.size;
  const staffList = (st.data && st.data.staff) || [];
  const datesHtml = st.preset === "custom" ? `
      <span class="vr-dates">
        <label class="rp-from">From <input class="fe-in" type="date" data-f="from" value="${esc(st.typedFrom || st.from)}"
          min="${MIN_DAY}" max="${esc(yesterday)}" /></label>
        <label class="rp-from">To <input class="fe-in" type="date" data-f="to" value="${esc(st.typedTo || st.to)}"
          min="${MIN_DAY}" max="${esc(yesterday)}" /></label>
        <button type="button" class="lh-btn is-primary" data-act="apply-dates">Show</button>
        <small class="vr-datemsg" data-role="datemsg" aria-live="polite"></small>
      </span>`
    : `<p class="vr-step-note">From <strong>${esc(nice(st.from))}</strong> to <strong>${esc(nice(st.to))}</strong></p>`;

  toolsEl.innerHTML = `
    <div class="vr-steps">
      <div class="vr-step">
        <div class="vr-step-head"><span class="vr-num">1</span>
          <div><strong>When did they visit?</strong><small>Pick a time period</small></div></div>
        <div class="vr-chips" role="group" aria-label="Time period">${VR_PRESETS.map(([v, l]) =>
          `<button type="button" class="vr-chip${st.preset === v ? " is-on" : ""}" data-preset="${v}" aria-pressed="${st.preset === v}">${l}</button>`).join("")}
        </div>
        ${datesHtml}
      </div>

      <div class="vr-step">
        <div class="vr-step-head"><span class="vr-num">2</span>
          <div><strong>What treatment did they have?</strong><small>Leave as is for every treatment</small></div></div>
        <button type="button" class="vr-pick${nSvc ? " is-set" : ""}" data-act="panel" aria-expanded="${!!st.panel}">
          <strong>${nSvc ? `${nSvc} treatment${nSvc === 1 ? "" : "s"} chosen` : "Any treatment"}</strong>
          <span>${st.panel ? "Close ▴" : "Choose ▾"}</span>
        </button>
        <p class="vr-step-note">${nSvc
          ? "Shows patients who had <strong>at least one</strong> of these."
          : "Press <strong>Choose</strong> to pick treatments, e.g. Wrinkle Relaxer."}</p>
      </div>

      <div class="vr-step">
        <div class="vr-step-head"><span class="vr-num">3</span>
          <div><strong>Narrow it down</strong><small>Optional</small></div></div>
        <div class="vr-narrow">
          <label class="vr-field">Seen by
            <select class="fb-select" data-f="staff">
              <option value="-1"${st.staff < 0 ? " selected" : ""}>Any clinician</option>
              ${staffList.map((n, i) => `<option value="${i}"${String(st.staff) === String(i) ? " selected" : ""}>${esc(n)}</option>`).join("")}
            </select></label>
          <label class="vr-field">Next visit
            <select class="fb-select" data-f="next">
              <option value="all"${st.next !== "yes" && st.next !== "no" ? " selected" : ""}>Anyone</option>
              <option value="yes"${st.next === "yes" ? " selected" : ""}>Has one booked</option>
              <option value="no"${st.next === "no" ? " selected" : ""}>Nothing booked</option>
            </select></label>
          <label class="vr-field is-wide">Find a patient
            <input type="search" class="fe-in" data-f="q" value="${esc(st.q || "")}" placeholder="Type a name, mobile or email" /></label>
          <label class="fe-check is-wide"><input type="checkbox" data-f="dnc"${st.hideDnc ? " checked" : ""} />
            Hide patients marked do not contact</label>
        </div>
      </div>
    </div>
    <div class="vr-actbar">
      <button type="button" class="lh-btn is-quiet" data-act="reset">↺ Start again</button>
      <span class="vr-spacer"></span>
      <button type="button" class="lh-btn" data-act="refresh">Refresh</button>
      <button type="button" class="lh-btn" data-act="csv">⬇ Download list</button>
    </div>`;
}

  // How many patients had each service in these dates
  function serviceCounts() {
    const d = st.data;
    const n = new Array(d.services.length).fill(0);
    d.pts.forEach((p) => {
      const seen = new Set();
      p.v.forEach(([, s]) => s.forEach((i) => seen.add(i)));
      seen.forEach((i) => { n[i]++; });
    });
    return n;
  }

  function drawPanel() {
    if (!st.panel || !st.data) { panelEl.innerHTML = ""; return; }
    const d = st.data;
    const counts = serviceCounts();
    const q = st.svcQ.trim().toLowerCase();
    const list = d.services.map((s, i) => ({ s, i, n: counts[i] }))
      .filter((x) => !q || x.s.toLowerCase().includes(q))
      .sort((a, b) => Number(st.svcs.has(b.i)) - Number(st.svcs.has(a.i)) || b.n - a.n || a.s.localeCompare(b.s));
    panelEl.innerHTML = `<section class="tb-card vr-panel">
      <div class="vr-panel-head">
        <input type="search" class="fe-input" data-f="svcQ" placeholder="Find a service, e.g. wrinkle, filler, laser" value="${esc(st.svcQ)}" />
        ${q && list.length ? `<button type="button" class="lh-btn" data-act="svc-all">Tick all shown (${list.length})</button>` : ""}
        ${st.svcs.size ? '<button type="button" class="lh-btn is-quiet" data-act="svc-none">Clear (any service)</button>' : ""}
        <button type="button" class="lh-btn is-primary" data-act="panel">Done</button>
      </div>
      <p class="muted vr-hint">A patient is listed if any of their visits in these dates was for a ticked service. Nothing ticked = any service.</p>
      <div class="vr-svcs">${list.slice(0, 300).map((x) => `<label class="fe-check vr-svc">
        <input type="checkbox" data-svc="${x.i}"${st.svcs.has(x.i) ? " checked" : ""} /> <span>${esc(x.s)}</span><small>${x.n}</small></label>`).join("")
        || '<p class="muted">No services match.</p>'}</div>
      ${list.length > 300 ? `<p class="muted vr-hint">Showing 300 of ${list.length}. Type to narrow it down.</p>` : ""}
    </section>`;
  }

  // Patients with at least one matching visit. withNext false: the upcoming filter isn't applied (for the cards)
  function matches(withNext = true) {
    const d = st.data;
    const q = st.q.trim().toLowerCase();
    const outRows = [];
    d.pts.forEach((p) => {
      if (st.hideDnc && p.dnc) return;
      if (q && !`${p.name} ${p.mobile} ${p.email}`.toLowerCase().includes(q)) return;
      if (withNext && st.next === "yes" && !p.next) return;
      if (withNext && st.next === "no" && p.next) return;
      const vis = p.v.filter(([, s, t]) => (!st.svcs.size || s.some((i) => st.svcs.has(i))) && (st.staff < 0 || t === st.staff));
      if (!vis.length) return;
      const lastV = vis[vis.length - 1];
      outRows.push({ p, n: vis.length, lastDay: lastV[0], lastSvcs: lastV[1].map((i) => d.services[i]),
        lastStaff: d.staff[lastV[2]] || "", firstDay: vis[0][0] });
    });
    return outRows;
  }

  function sorted(rows) {
    const k = st.sort, dir = st.dir;
    const val = (r) => (k === "name" ? r.p.name.toLowerCase() : k === "n" ? r.n : k === "next" ? (r.p.next || "9999")
      : k === "last" ? r.p.last : r.lastDay);
    return rows.sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir || a.p.name.localeCompare(b.p.name); });
  }

  // keep: stay at the same place in the list (Show more, ticking everyone)
  function draw(keep = false) {
    if (!st.data) return;
    const oldBox = out.querySelector(".vr-scroll");
    const at = keep && oldBox ? oldBox.scrollTop : 0;
    const base = matches(false);
    const rows = sorted(matches(true));
    const withNext = base.filter((r) => r.p.next).length;
    const visits = rows.reduce((a, r) => a + r.n, 0);
    const card = (v, cls, num, label) => `<div class="inv-stat ${cls}${st.next === v ? " is-active" : ""}" data-next="${v}"
      role="button" tabindex="0"><strong>${num}</strong><span>${esc(label)}</span></div>`;
    const th = (k, l) => `<th data-sort="${k}" class="vr-sort${st.sort === k ? " is-on" : ""}">${esc(l)}${st.sort === k ? (st.dir < 0 ? " ↓" : " ↑") : ""}</th>`;
    const logLine = (l) => `<span class="vr-log is-${esc(l.k)}"><b>${SENT_HOW[l.k] || "Contacted"}</b> ${
      esc(new Date(l.a).toLocaleDateString("en-AU", { day: "numeric", month: "short" }))}${l.w ? ` · ${esc(l.w)}` : ""}${l.b ? ` · ${esc(l.b)}` : ""}</span>`;
    const logHtml = (list) => (!list || !list.length ? '<small class="muted">Nothing in 90 days</small>'
      : list.slice(0, 3).map(logLine).join("") + (list.length > 3
        ? `<details class="vr-logmore"><summary>${list.length - 3} more</summary>${list.slice(3).map(logLine).join("")}</details>` : ""));
    out.innerHTML = `
      <p class="muted rp-range">${esc(nice(st.from))} – ${esc(nice(st.to))} · ${plural(rows.length, "patient")} · ${plural(visits, "visit")}${
        st.svcs.size ? ` for ${esc([...st.svcs].map((i) => st.data.services[i]).slice(0, 3).join(", "))}${st.svcs.size > 3 ? ` and ${st.svcs.size - 3} more` : ""}` : ""}${
        st.data.cached ? ` · <small>worked out ${esc(new Date(st.data.at).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }))}</small>` : ""}</p>
      <div class="inv-stats">
        ${card("all", "", base.length, "Patients")}
        ${card("yes", "", withNext, "Have an upcoming visit")}
        ${card("no", base.length - withNext ? "is-warn" : "", base.length - withNext, "No upcoming visit")}
      </div>
      ${rows.length ? `<section class="tb-card"><div class="rp-scroll vr-scroll"><table class="inv-table rp-table vr-table">
        <thead><tr>${canMkt ? '<th class="vr-tick"><input type="checkbox" data-f="pickall" aria-label="Tick everyone in this list" title="Tick everyone in this list" /></th>' : ""}${th("name", "Patient")}${th("n", "Visits")}${th("lastDay", "Last matching visit")}${th("last", "Last visit (any)")}${
          th("next", "Next booked")}<th>Contact</th><th>Recent contact</th></tr></thead>
        <tbody>${rows.slice(0, st.show).map((r) => `<tr${canMkt && st.picked.has(r.p.id) ? ' class="is-picked"' : ""}>${canMkt ? tickCell(r.p) : ""}
          <td>${r.p.id ? `<a href="#/patient/${encodeURIComponent(r.p.id)}" target="_blank" rel="noopener">${esc(r.p.name || "Patient")}</a>` : esc(r.p.name || "—")}${
            r.p.dnc ? ' <span class="inv-flag is-warn">Do not contact</span>' : ""}</td>
          <td>${r.n}</td>
          <td>${esc(nice(r.lastDay))}<small class="muted">${esc(r.lastSvcs.join(", "))}${r.lastStaff ? ` · ${esc(r.lastStaff)}` : ""}</small></td>
          <td>${r.p.last && r.p.last !== r.lastDay ? esc(nice(r.p.last)) : '<span class="muted">same</span>'}</td>
          <td>${r.p.next ? `<strong>${esc(nice(r.p.next))}</strong><small class="muted">${esc(r.p.nextSvc.join(", "))}</small>`
            : '<span class="inv-flag">None booked</span>'}</td>
          <td><small>${esc(r.p.mobile || "")}${r.p.mobile && r.p.email ? "<br>" : ""}${esc(r.p.email || "")}</small></td>
          <td class="vr-logs">${logHtml(r.p.log)}</td></tr>`).join("")}</tbody>
      </table></div>
      ${rows.length > st.show ? `<p class="rp-note"><button type="button" class="lh-btn" data-act="more">Show ${Math.min(300, rows.length - st.show)} more</button>
        <span class="muted">of ${rows.length}</span></p>` : ""}</section>`
      : `<div class="tm-empty">${st.data.pts.length ? "Nobody matches these filters." : "No visits in these dates."}</div>`}`;
    fitBox();
    drawPick();
    const box = out.querySelector(".vr-scroll");
    if (box && at) box.scrollTop = at;
  }

  // The list scrolls in its own box, sized so the three boxes, the headings and the tick bar all fit on the screen
  function fitBox() {
    const box = out.querySelector(".vr-scroll");
    const stats = out.querySelector(".inv-stats");
    if (!box || !stats) return;
    const tb = document.querySelector(".topbar");
    const top = tb && getComputedStyle(tb).position !== "static" ? Math.max(0, tb.getBoundingClientRect().bottom) : 0;
    const around = out.getBoundingClientRect().bottom - stats.getBoundingClientRect().top - box.offsetHeight;
    const bar = pickEl.hidden ? 0 : pickEl.offsetHeight + 24;
    box.style.maxHeight = `${Math.max(320, Math.round(window.innerHeight - top - around - bar - 24))}px`;
  }
  new ResizeObserver(fitBox).observe(pickEl);   // the tick bar appearing or going
  const onSize = () => {
    if (!out.isConnected) { window.removeEventListener("resize", onSize); return; }
    fitBox();
  };
  window.addEventListener("resize", onSize);

  /* ---------- Ticking patients, and making a campaign draft ---------- */

  // Tick boxes only show with Marketing access (checked again by Apps Script)
  let canMkt = false;
  (async () => {
    try {
      const c = (await auth.currentUser.getIdTokenResult()).claims || {};
      canMkt = String(c.staffRole || "").toLowerCase() === "admin"
        || (Array.isArray(c.perms) && c.perms.includes("marketing.manage"));
    } catch { canMkt = false; }
    if (canMkt && st.data && out.isConnected) draw();
  })();

  const canPick = (p) => !!p.id && !p.dnc;
  function tickCell(p) {
    const why = !p.id ? "Not linked to a patient record" : p.dnc ? "Do not contact" : "";
    return `<td class="vr-tick"><input type="checkbox" aria-label="Tick ${esc(p.name || "patient")}" ${
      why ? `disabled title="${esc(why)}"` : `data-pick="${esc(p.id)}"${st.picked.has(p.id) ? " checked" : ""}`} /></td>`;
  }

  function drawPick() {
    const n = st.picked.size;
    const list = st.data ? matches(true).map((r) => r.p).filter(canPick) : [];
    const here = list.filter((p) => st.picked.has(p.id)).length;
    const all = out.querySelector('[data-f="pickall"]');
    if (all) {
      all.checked = here > 0 && here === list.length;
      all.indeterminate = here > 0 && here < list.length;
      all.disabled = !list.length;
    }
    pickEl.hidden = !canMkt || !n;
    if (pickEl.hidden) { pickEl.innerHTML = ""; return; }
    const off = st.making ? " disabled" : "";
    pickEl.innerHTML = `<strong>${plural(n, "patient")} ticked</strong>
      ${n > here ? `<span class="muted">${n - here} not in the list above (hidden by your filters or dates)</span>` : ""}
      <span class="vr-spacer"></span>
      <button type="button" class="lh-btn is-quiet" data-act="pick-clear"${off}>Clear ticks</button>
      <button type="button" class="lh-btn is-primary" data-act="mk-email"${off}>${st.making === "email" ? "Making the draft…" : "Email campaign"}</button>
      <button type="button" class="lh-btn is-primary" data-act="mk-sms"${off}>${st.making === "sms" ? "Making the draft…" : "SMS campaign"}</button>`;
  }

  function pickAll(on) {
    let full = false;
    sorted(matches(true)).map((r) => r.p).filter(canPick).forEach((p) => {
      if (!on) st.picked.delete(p.id);
      else if (st.picked.has(p.id)) return;
      else if (st.picked.size < MAX_PICK) st.picked.add(p.id);
      else full = true;
    });
    if (full) showToast(`Only the first ${MAX_PICK} were ticked. That's the most for one campaign.`);
    draw(true);
  }

  function pickTitle() {
    const svc = [...st.svcs].map((i) => st.data.services[i]).slice(0, 2).join(", ");
    return `Patient visits${svc ? `: ${svc}` : ""}, ${nice(st.from)} to ${nice(st.to)}`;
  }

  // A draft with only the ticked patients. Nothing is sent from here.
  // The tab opens first, before saving, so the browser doesn't block it.
  async function makeDraft(kind) {
    if (st.making || !st.picked.size) return;
    const word = kind === "sms" ? "SMS" : "Email";
    const tab = window.open("", "_blank");
    st.making = kind;
    drawPick();
    try {
      const r = await callApi({ action: "marketing", op: kind === "sms" ? "smsDraftFromList" : "emailDraftFromList",
        patientIds: [...st.picked], title: pickTitle() });
      if (r.problem) throw new Error(r.problem);
      const url = new URL(`#/tasks/marketing/campaigns/${encodeURIComponent(r.campaignId)}`, location.href).href;
      if (tab) { tab.opener = null; tab.location.href = url; } else location.href = url;
      showToast(`${word} draft made for ${plural(r.count, "patient")}. Nothing has been sent yet.`);
    } catch (err) {
      console.error(`${word} draft not made:`, err);
      if (tab) tab.close();
      showToast(err.code === "FORBIDDEN" ? "Making campaigns needs Marketing access."
        : err.code === "BAD_REQUEST" ? "The server hasn't been updated yet. In Apps Script, deploy a new version."
        : err.message || "Couldn't make the draft. Try again.");
    } finally {
      st.making = "";
      drawPick();
    }
  }

  function exportCsv() {
    if (!st.data || !csv) return;
    const rows = sorted(matches(true));
    if (!rows.length) { showToast("Nothing to export."); return; }
    const names = (r) => r.p.v.filter(([, s, t]) => (!st.svcs.size || s.some((i) => st.svcs.has(i))) && (st.staff < 0 || t === st.staff))
      .map(([d, s]) => `${d}: ${s.map((i) => st.data.services[i]).join(", ")}`).join(" | ");
    csv(`patient-visits-${st.from}-to-${st.to}.csv`, [
      ["Patient", "Mobile", "Email", "Do not contact", "Matching visits", "First matching visit", "Last matching visit",
        "Last matching services", "Clinician", "Last visit (any)", "Next booked", "Next services", "Recent contact (last 90 days)", "All matching visits"],
      ...rows.map((r) => [r.p.name, r.p.mobile, r.p.email, r.p.dnc ? "Yes" : "", r.n, r.firstDay, r.lastDay, r.lastSvcs.join(", "),
        r.lastStaff, r.p.last, r.p.next || "", r.p.nextSvc.join(", "),
        (r.p.log || []).map((l) => `${SENT_HOW[l.k] || "Contacted"} ${String(l.a).slice(0, 10)}${l.w ? ` (${l.w})` : ""}`).join(" | "), names(r)]),
    ]);
  }

  /* ---------- Events ---------- */

  body.addEventListener("change", (e) => {
    const t = e.target;
    const f = t.dataset.f;
    if (f === "pickall") { pickAll(t.checked); return; }
    if (t.dataset.pick !== undefined) {
      if (t.checked && st.picked.size >= MAX_PICK) {
        t.checked = false;
        showToast(`You can tick up to ${MAX_PICK} patients at a time.`);
        return;
      }
      if (t.checked) st.picked.add(t.dataset.pick); else st.picked.delete(t.dataset.pick);
      t.closest("tr").classList.toggle("is-picked", t.checked);
      drawPick();
      return;
    }
    if (t.dataset.svc !== undefined) {
      const i = Number(t.dataset.svc);
      if (t.checked) st.svcs.add(i); else st.svcs.delete(i);
      st.show = 300;
      drawTools();
      draw();
      return;
    }
    if (f === "preset") {
      setPreset(t.value);
      st.typedFrom = st.from;
      st.typedTo = st.to;
      drawTools();
      if (st.preset !== "custom") load();
      return;
    }
    if (f === "from" || f === "to") { typedDate(); return; }   // nothing reloads while a date is being typed
    if (f === "staff") { st.staff = Number(t.value); st.show = 300; draw(); return; }
    if (f === "next") { st.next = t.value; st.show = 300; draw(); return; }
    if (f === "dnc") { st.hideDnc = t.checked; draw(); }
  });

  let timer = null;
  body.addEventListener("input", (e) => {
    const f = e.target.dataset.f;
    if (f !== "q" && f !== "svcQ") return;
    st[f] = e.target.value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (f === "svcQ") {
        const pos = e.target.selectionStart;
        drawPanel();
        const el = panelEl.querySelector('[data-f="svcQ"]');
        if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch { /* not a text box */ } }
      } else { st.show = 300; draw(); }
    }, 200);
  });

  body.addEventListener("click", (e) => {
    const nx = e.target.closest("[data-next]");
    if (nx) { st.next = nx.dataset.next; st.show = 300; drawTools(); draw(); return; }
    const so = e.target.closest("th[data-sort]");
    if (so) {
      const k = so.dataset.sort;
      st.dir = st.sort === k ? -st.dir : (k === "name" || k === "next" ? 1 : -1);
      st.sort = k;
      draw();
      return;
    }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    const act = a.dataset.act;
    if (act === "apply-dates") { applyDates(); return; }
    if (act === "panel") { st.panel = !st.panel; drawTools(); drawPanel(); if (st.panel) panelEl.querySelector('[data-f="svcQ"]')?.focus(); }
    else if (act === "svc-all") {
      const q = st.svcQ.trim().toLowerCase();
      st.data.services.forEach((s, i) => { if (s.toLowerCase().includes(q)) st.svcs.add(i); });
      st.show = 300; drawTools(); drawPanel(); draw();
    } else if (act === "svc-none") { st.svcs.clear(); drawTools(); drawPanel(); draw(); }
    else if (act === "more") { st.show += 300; draw(true); }
    else if (act === "refresh") load(true);
    else if (act === "csv") exportCsv();
    else if (act === "pick-clear") { st.picked.clear(); draw(true); }
    else if (act === "mk-email") makeDraft("email");
    else if (act === "mk-sms") makeDraft("sms");
  });

  body.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.target.dataset.f === "from" || e.target.dataset.f === "to")) {
      e.preventDefault();
      applyDates();
      return;
    }
    const nx = e.target.closest && e.target.closest("[data-next]");
    if (nx && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); nx.click(); }
  });

  st.typedFrom = st.from;
  st.typedTo = st.to;
  drawTools();
  load();
}
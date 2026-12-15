// Staff (Admins only): add staff, edit, roles & access, reset PINs, turn access on or off, activity log.
import { callApi } from "./appointments.js";
import { confirmDialog } from "./dialog.js";
import { showToast, escapeHtml as esc, getInitials, hueFromString } from "./utils.js";
import { uploadStaffPhoto, photoErrText } from "./staff-photo.js";
import { IDLE_CHOICES, idleText, hoursText, loadSessionFor, saveSessionFor } from "./session-person.js?v=2";

const api = (op, extra = {}) => callApi({ action: "staff", op, ...extra });
const ERR = {
  LAST_ADMIN: "There must always be at least one active Admin.",
  SELF: "You can't turn off your own account.",
  PIN_TAKEN: "Another staff member already uses that PIN. Choose a different one.",
  BAD_PIN: "PINs are 4 to 8 digits.",
  BAD_NAME: "Enter the staff member's name.",
  BAD_EMAIL: "Check the email address.",
  BAD_PHOTO: "That photo couldn't be used. Upload it again.",
  BAD_ROLE: "Choose a role.",
  ROLE_IN_USE: "Someone still has that role. Change their role first, then remove it.",
  ROLE_EXISTS: "There's already a role with that name.",
  BAD_ROLE_NAME: "Role names can use letters, numbers, spaces, & and - (up to 40 characters).",
  FORBIDDEN: "Only Admins can manage staff.",
  NOT_FOUND: "That staff member couldn't be found. Refresh and try again.",
  INVALID_PIN: "The server hasn't been updated yet. In Apps Script, deploy a new version.",
  BAD_REQUEST: "The server hasn't been updated yet. In Apps Script, deploy a new version.",
  UNAUTHORIZED: "Your session has ended. Log out and back in.",
  BAD_PROVIDER: "Check the provider number: 6 digits, then a location character and a letter (e.g. 2345671A).",
  BAD_PRESCRIBER: "Check the prescriber number: 6 or 7 digits.",
  BAD_AHPRA: "Check the AHPRA number: 3 letters and 10 digits (e.g. MED0001234567).",
  BAD_HOURS: "Check the work hours: each working day needs a start and a finish, with the finish after the start.",
  BAD_LEAVE: "Check the leave dates: leave can't end before it starts.",
};
const errText = (err) => ERR[err && err.code] ||
  (err && err.code ? `Something went wrong (${err.code}). Check Apps Script → Executions.` : (err && err.message) || "Something went wrong.");
const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d) ? d.toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
};
const SCHED_DAYS = [["mo", "Monday"], ["tu", "Tuesday"], ["we", "Wednesday"], ["th", "Thursday"], ["fr", "Friday"], ["sa", "Saturday"], ["su", "Sunday"]];
const LEAVE_TYPES = ["Annual leave", "Sick", "Other"];
const isoDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const shortDay = (k) => new Date(`${k}T12:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
const leaveNow = (s) => {
  const t = isoDay();
  const l = ((s.schedule && s.schedule.leave) || []).find((x) => x.from <= t && t <= x.to);
  return l ? ` · On leave until ${shortDay(l.to)}` : "";
};

const leaveRow = (l = {}) => `<div class="st-leave-row">
    <input class="fe-input" type="date" data-lv="from" value="${esc(l.from || "")}" aria-label="Leave from" />
    <span class="muted">to</span>
    <input class="fe-input" type="date" data-lv="to" value="${esc(l.to || "")}" aria-label="Leave to" />
    <select class="fb-select" data-lv="type" aria-label="Type of leave">${LEAVE_TYPES.map((t) =>
      `<option${t === (l.type || "Annual leave") ? " selected" : ""}>${t}</option>`).join("")}</select>
    <input class="fe-input" data-lv="note" maxlength="120" placeholder="Note (optional)" value="${esc(l.note || "")}" />
    <button type="button" class="hx-x" data-act="leave-rm" aria-label="Remove this leave" title="Remove">×</button>
  </div>`;

function schedHtml(s) {
  const sc = (s && s.schedule) || {};
  const week = sc.week || {};
  return `
    <p class="stx-sub">Used to pop up End of day before they finish, and to email them if they forget. Leave it empty to use the clinic finish time.</p>
    <div class="st-week">${SCHED_DAYS.map(([k, label]) => {
      const d = week[k] || {};
      return `<div class="st-day${d.on ? "" : " is-off"}" data-day="${k}">
        <label class="st-day-name"><input type="checkbox" data-sd="on"${d.on ? " checked" : ""} /><span>${label}</span></label>
        <input class="fe-input" type="time" data-sd="start" value="${esc(d.start || "08:30")}" aria-label="${label} start" />
        <span class="st-day-to">to</span>
        <input class="fe-input" type="time" data-sd="end" value="${esc(d.end || "17:00")}" aria-label="${label} finish" />
        <span class="st-day-off">Not working</span>
      </div>`;
    }).join("")}</div>
    <button type="button" class="lh-btn is-quiet st-copy" data-act="sched-copy">Copy the first working day's hours to the others</button>
    <div class="st-leave"><span class="lh-label">Leave</span>
      <div data-role="leave">${(sc.leave || []).map(leaveRow).join("")}</div>
      <button type="button" class="lh-btn is-quiet" data-act="leave-add">+ Add leave</button>
    </div>
    <label class="lh-field"><span class="lh-label">Name in the appointment book (optional)</span>
      <input name="apptName" maxlength="80" placeholder="e.g. Dr Teh" autocomplete="off" data-lpignore="true" data-1p-ignore="true"
        value="${esc(sc.apptName || "")}" /></label>
    <small class="fe-note">For clinicians: if their last appointment runs past their finish time, End of day waits until it's nearly over.</small>`;
}

function readSched(dlg) {
  const week = {};
  for (const [k, label] of SCHED_DAYS) {
    const row = dlg.querySelector(`[data-day="${k}"]`);
    const on = row.querySelector('[data-sd="on"]').checked;
    const start = row.querySelector('[data-sd="start"]').value;
    const end = row.querySelector('[data-sd="end"]').value;
    if (on && (!start || !end || end <= start)) {
      return { error: `${label}: the finish time needs to be after the start time.`, focus: row.querySelector('[data-sd="end"]') };
    }
    week[k] = { on, start: on ? start : "", end: on ? end : "" };
  }
  const leave = [];
  for (const row of dlg.querySelectorAll(".st-leave-row")) {
    const g = (f) => row.querySelector(`[data-lv="${f}"]`).value.trim();
    const from = g("from");
    const to = g("to") || from;
    if (!from && !g("to")) continue;
    if (!from) return { error: "Each leave needs its first day.", focus: row.querySelector('[data-lv="from"]') };
    if (to < from) return { error: "Leave can't end before it starts.", focus: row.querySelector('[data-lv="to"]') };
    leave.push({ from, to, type: g("type"), note: g("note") });
  }
  return { schedule: { week, leave, apptName: dlg.querySelector('[name="apptName"]').value.trim() } };
}

// Shows a button is working: spinner, wording, disabled. After 4 seconds: "Still saving…". Returns done() to put it back.
function busy(btn, text = "Saving…") {
  if (!btn) return () => {};
  const html = btn.innerHTML;
  const spin = '<span class="st-spin" aria-hidden="true"></span>';
  btn.disabled = true;
  btn.classList.add("is-busy");
  btn.setAttribute("aria-busy", "true");
  btn.innerHTML = spin + esc(text);
  const slow = setTimeout(() => { if (btn.isConnected) btn.innerHTML = `${spin}Still saving…`; }, 4000);
  return () => {
    clearTimeout(slow);
    if (!btn.isConnected) return;
    btn.disabled = false;
    btn.classList.remove("is-busy");
    btn.removeAttribute("aria-busy");
    btn.innerHTML = html;
  };
}

export function mountStaffManager(container, { staff: me = null } = {}) {
  const root = document.createElement("section");
  root.className = "page wide";
  root.innerHTML = `
    <div class="fb-head">
      <div><h2>Staff</h2><p class="muted">Add staff, set their role and access, reset PINs and turn access on or off.</p></div>
      <div class="fb-head-actions"><button type="button" class="btn-primary" data-act="add">+ Add staff</button></div>
    </div>
    <div data-role="lock"></div>
    <div class="st-bar">
      <div class="pt-tabs" role="tablist">
        <button type="button" data-tab="staff" class="active">Staff</button>
        <button type="button" data-tab="roles">Roles &amp; access</button>
        <button type="button" data-tab="audit">Activity</button>
      </div>
      <div class="st-tools" data-role="tools">
        <input type="search" class="fe-input st-search" data-role="q" placeholder="Search staff…" aria-label="Search staff" />
        <select class="fb-select st-filter" data-role="rolefilter" aria-label="Role"><option value="">All roles</option></select>
        <label class="fe-check"><input type="checkbox" data-role="inactive" /> Show turned-off staff</label>
      </div>
    </div>
    <div data-role="body"><div class="skeleton" style="height:240px;border-radius:14px"></div></div>`;
  container.replaceChildren(root);
  const $ = (s) => root.querySelector(s);
  const body = $('[data-role="body"]');
  let list = [];
  let roleNames = ["Admin", "Clinician", "Reception"];
  let catalogue = [];   // [{ key, group, label }]
  let roleTicks = {};   // { Clinician: [...], Reception: [...] }
  let tab = "staff";
  let dirty = false;    // role changes not saved yet
  let savedNames = roleNames;   // roles the server knows (used in the Edit staff window)
  let savedTicks = {};  // role access as saved on the server (the Edit window's "role default" uses this, not unsaved ticks)
  // Admins have everything, except the email ticks (notify.*): those only with Always allow on themselves
  const isNotify = (key) => /^notify\./.test(key);
  const savedHas = (role, key) => (/^admin$/i.test(role) && !isNotify(key)) || (savedTicks[role] || []).includes(key);

  // A "tabs" group sits straight under the group it belongs to
  const GROUP_AFTER = { "Inventory tabs": "Inventory" };
  const groups = () => {
    const out = [...new Set(catalogue.map((p) => p.group))];
    Object.keys(GROUP_AFTER).forEach((g) => {
      const i = out.indexOf(g);
      if (i === -1 || out.indexOf(GROUP_AFTER[g]) === -1) return;
      out.splice(i, 1);
      out.splice(out.indexOf(GROUP_AFTER[g]) + 1, 0, g);
    });
    return out;
  };
  const roleHas = (role, key) => (/^admin$/i.test(role) && !isNotify(key)) || (roleTicks[role] || []).includes(key);

  function renderLock(locked) {
    $('[data-role="lock"]').innerHTML = locked
      ? `<div class="st-lock"><span><strong>Logins are locked</strong> after too many wrong PINs. They unlock on their own within 15 minutes.</span>
          <button type="button" class="lh-btn is-primary" data-act="unlock">Unlock now</button></div>` : "";
  }

  /* ---------- Staff tab ---------- */
  function renderStaff() {
    const q = $('[data-role="q"]').value.trim().toLowerCase();
    const r = $('[data-role="rolefilter"]').value;
    const showOff = $('[data-role="inactive"]').checked;
    const rows = list.filter((s) => (showOff || s.active) && (!r || s.role === r) &&
      (!q || `${s.name} ${s.email} ${s.role}`.toLowerCase().includes(q)));
    const off = list.filter((s) => !s.active).length;
    const exceptions = (s) => {
      const n = ((s.access && s.access.allow) || []).length + ((s.access && s.access.deny) || []).length;
      return n ? ` · ${n} access exception${n === 1 ? "" : "s"}` : "";
    };
    body.innerHTML = rows.length ? `<div class="st-list">${rows.map((s) => `
      <div class="st-row${s.active ? "" : " is-off"}">
        <span class="st-avatar" style="--h:${hueFromString(s.name)}">${s.photo
          ? `<img src="${esc(s.photo)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()" />` : ""}<b>${esc(getInitials(s.name))}</b></span>
        <div class="st-main">
          <strong>${esc(s.name || "Unnamed")}${me && (me.uid === s.id || me.id === s.id) ? ' <em class="st-you">You</em>' : ""}</strong>
          <small>${esc(s.email || "No email")} · ${s.lastLogin ? `Last login ${esc(when(s.lastLogin))}` : "Never logged in"}${s.injector ? " · Injector" : ""}${
            s.providerNo ? ` · Provider ${esc(s.providerNo)}` : ""}${esc(exceptions(s))}${esc(leaveNow(s))}</small>
        </div>
        <span class="st-role is-${esc(String(s.role || "").toLowerCase())}">${esc(s.role || "No role")}</span>
        <span class="st-status ${s.active ? "is-on" : "is-off"}">${s.active ? "Active" : "Turned off"}</span>
        <div class="st-acts">
          <button type="button" class="lh-btn" data-edit="${esc(s.id)}">Edit</button>
          <button type="button" class="lh-btn" data-pin="${esc(s.id)}">Reset PIN</button>
          <button type="button" class="lh-btn is-quiet st-pop${s.eodPopup === false ? " is-off" : ""}" data-pop="${esc(s.id)}"
            aria-pressed="${s.eodPopup !== false}" title="Whether End of day pops up by itself before they finish">${
            s.eodPopup === false ? "Pop-up: Off" : "Pop-up: On"}</button>
          <button type="button" class="lh-btn is-quiet st-pop${s.sodOn === false ? " is-off" : ""}" data-sod="${esc(s.id)}"
            aria-pressed="${s.sodOn !== false}" title="Whether they're asked to start their day (and injectors to count their kit)">${
            s.sodOn === false ? "Start of Day: Off" : "Start of Day: On"}</button>
          <button type="button" class="lh-btn ${s.active ? "st-danger" : "is-primary"}" data-toggle="${esc(s.id)}">${s.active ? "Turn off" : "Turn on"}</button>
        </div>
      </div>`).join("")}</div>
      ${!showOff && off ? `<p class="st-note">${off} turned-off staff hidden. Tick “Show turned-off staff” to see them.</p>` : ""}`
      : '<div class="tm-empty">No staff match.</div>';
  }

  /* ---------- Roles & access tab ---------- */
  function renderRoles() {
    if (!catalogue.length) { body.innerHTML = '<div class="tm-empty">Loading…</div>'; return; }
    const inUse = (r) => list.filter((s) => s.role === r).length;
    body.innerHTML = `
      <div class="st-matrix-wrap">
        <table class="st-matrix">
          <thead><tr><th>Access</th>${roleNames.map((r) => /^admin$/i.test(r) ? `<th>${esc(r)}</th>`
            : `<th><span class="st-rolehead">${esc(r)}<button type="button" class="st-delrole" data-delrole="${esc(r)}"
                title="${inUse(r) ? `${inUse(r)} staff have this role` : "Remove this role"}" aria-label="Remove ${esc(r)}">×</button></span></th>`).join("")}</tr></thead>
          <tbody>${groups().map((g) => `
            <tr class="st-mgroup"><td colspan="${roleNames.length + 1}">${esc(g)}</td></tr>
            ${catalogue.filter((p) => p.group === g).map((p) => `
              <tr><td>${esc(p.label)}</td>${roleNames.map((r) => /^admin$/i.test(r)
                ? (isNotify(p.key)
                  ? '<td><small class="muted" title="Set Always allow in an Admin\'s Edit window">Only if set</small></td>'
                  : '<td><input type="checkbox" checked disabled aria-label="Admins always have this" /></td>')
                : `<td><input type="checkbox" data-rrole="${esc(r)}" data-perm="${esc(p.key)}"${roleHas(r, p.key) ? " checked" : ""} aria-label="${esc(r)}: ${esc(p.label)}" /></td>`).join("")}</tr>`).join("")}`).join("")}
          </tbody>
        </table>
      </div>
      <div class="st-matrix-foot">
        <button type="button" class="lh-btn" data-act="add-role">+ Add role</button>
        <small class="muted">Admins always have everything. Exceptions for one person are set in their <strong>Edit</strong> window. Changes reach staff within a minute.</small>
        ${dirty ? '<span class="st-dirty">Unsaved changes</span>' : ""}
        <button type="button" class="lh-btn is-primary" data-act="save-roles">Save role access</button>
      </div>`;
    // Group names stick just under the role names, whatever height the header is
    const wrap = body.querySelector(".st-matrix-wrap");
    const head = wrap && wrap.querySelector("thead");
    if (head) wrap.style.setProperty("--st-head", `${head.offsetHeight}px`);
  }

  // Ticks are remembered as you go, so adding or removing a role doesn't lose them
  body.addEventListener("change", (e) => {
    const cb = e.target.closest("[data-rrole]");
    if (!cb) return;
    const r = cb.dataset.rrole;
    const set = new Set(roleTicks[r] || []);
    if (cb.checked) set.add(cb.dataset.perm); else set.delete(cb.dataset.perm);
    roleTicks[r] = [...set];
    if (!dirty) {
      dirty = true;
      const foot = body.querySelector(".st-matrix-foot");
      const btn = foot && foot.querySelector('[data-act="save-roles"]');
      if (btn && !foot.querySelector(".st-dirty")) btn.insertAdjacentHTML("beforebegin", '<span class="st-dirty">Unsaved changes</span>');
    }
  });

  function fillRoleFilter() {
    const sel = $('[data-role="rolefilter"]');
    const cur = sel.value;
    sel.innerHTML = `<option value="">All roles</option>${roleNames.map((r) => `<option>${esc(r)}</option>`).join("")}`;
    sel.value = roleNames.includes(cur) ? cur : "";
  }

  function addRole() {
    const others = roleNames.filter((r) => !/^admin$/i.test(r));
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Add a role</h3><p>For example Nurse or Practice Manager. You can adjust its access after adding it.</p></div>
        <label class="lh-field"><span class="lh-label">Role name</span><input name="name" maxlength="40" autocomplete="off" /></label>
        <label class="lh-field"><span class="lh-label">Start with the same access as</span>
          <select class="fb-select" name="from"><option value="">Nothing (I'll tick it myself)</option>${others.map((r) =>
            `<option${/^clinician$/i.test(r) ? " selected" : ""}>${esc(r)}</option>`).join("")}</select></label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Add role</button>
        </div>
      </form>`;
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = form.elements.name.value.trim().replace(/\s+/g, " ");
      const fail = (code) => { err.textContent = ERR[code]; err.hidden = false; };
      if (!/^[A-Za-z][A-Za-z0-9 &'-]{0,39}$/.test(name)) return fail("BAD_ROLE_NAME");
      if (roleNames.some((r) => r.toLowerCase() === name.toLowerCase())) return fail("ROLE_EXISTS");
      const from = form.elements.from.value;
      roleNames = [...roleNames, name];
      roleTicks[name] = from ? [...(roleTicks[from] || [])] : [];
      dirty = true;
      dlg.close();
      renderRoles();
      showToast(`${name} added. Check its access, then press Save role access.`);
    });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
    form.elements.name.focus();
  }

  async function removeRole(r) {
    const n = list.filter((s) => s.role === r).length;
    if (n) { showToast(`${n} staff member${n === 1 ? " has" : "s have"} the ${r} role. Change their role first.`); return; }
    const ok = await confirmDialog({
      title: `Remove the ${r} role?`,
      message: "It's removed when you press Save role access.",
      confirmLabel: "Remove role",
      tone: "warning",
    });
    if (!ok) return;
    roleNames = roleNames.filter((x) => x !== r);
    delete roleTicks[r];
    dirty = true;
    renderRoles();
  }

  
  async function saveRoles(btn) {
    const out = {};
    roleNames.filter((r) => !/^admin$/i.test(r)).forEach((r) => { out[r] = [...new Set(roleTicks[r] || [])]; });
    const wrap = body.querySelector(".st-matrix-wrap");
    if (wrap) wrap.classList.add("is-saving");          // no tick changes while it saves
    const done = busy(btn, "Saving…");
    try {
      const res = await api("saveRoles", { roles: out, roleNames });
      roleTicks = res.roles || out;
      if (Array.isArray(res.roleNames)) roleNames = res.roleNames;
      dirty = false;
      savedNames = roleNames;
      savedTicks = JSON.parse(JSON.stringify(roleTicks));
      fillRoleFilter();
      renderRoles();
      showToast("Role access saved. Staff get it within a minute.");
    } catch (ex) {
      done();
      if (wrap) wrap.classList.remove("is-saving");
      showToast(errText(ex));
    }
  }
  
  /* ---------- Activity tab ---------- */
  async function renderAudit() {
    body.innerHTML = '<div class="skeleton" style="height:200px;border-radius:14px"></div>';
    try {
      const res = await api("audit");
      if (!root.isConnected || tab !== "audit") return;
      const entries = res.entries || [];
      body.innerHTML = entries.length ? `<ul class="st-audit">${entries.map((e) => `
        <li><span class="st-a-when">${esc(when(e.at))}</span>
          <span><strong>${esc(e.action)}</strong>${e.targetName ? ` · ${esc(e.targetName)}` : ""}${e.details ? ` <span class="muted">(${esc(e.details)})</span>` : ""}</span>
          <span class="muted">by ${esc(e.by || "—")}</span></li>`).join("")}</ul>`
        : '<div class="tm-empty">No staff changes yet.</div>';
    } catch (err) {
      body.innerHTML = `<div class="tm-empty is-error">${esc(errText(err))}</div>`;
    }
  }

  function render() {
    $('[data-role="tools"]').hidden = tab !== "staff";
    if (tab === "staff") renderStaff();
    else if (tab === "roles") renderRoles();
    else renderAudit();
  }

  async function load() {
    try {
      const [res, rolesRes] = await Promise.all([api("list"), api("roles")]);
      if (!root.isConnected) return;
      list = res.staff || [];
      if (!dirty) {                     // don't throw away a role that hasn't been saved yet
        roleNames = rolesRes.roleNames || res.roles || roleNames;
        roleTicks = rolesRes.roles || {};
        savedNames = roleNames;
      }
      savedTicks = JSON.parse(JSON.stringify(rolesRes.roles || {}));
      catalogue = (rolesRes.perms || []).filter((p) => p.key !== "inventory.kit")
        .map((p) => (p.group === "Inventory tabs" ? { ...p, label: p.label.replace(/\s*\(needs [^)]*\)\s*$/i, "") } : p));
      fillRoleFilter();
      renderLock(res.locked);
      if (tab !== "audit") render();
    } catch (err) {
      console.error("Staff load failed:", err);
      body.innerHTML = `<div class="tm-empty is-error">${esc(errText(err))}</div>`;
    }
  }

    // After a save: only the staff list is fetched again, quietly, behind what's already on screen
  async function refreshList() {
    try {
      const res = await api("list");
      if (!root.isConnected) return;
      list = res.staff || list;
      renderLock(res.locked);
      if (tab === "staff") renderStaff();
    } catch (err) { console.warn("Staff list refresh failed:", err); }
  }

  /* ---------- Windows ---------- */
  function showPin(name, pin, verb) {
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog st-pin-dlg";
    dlg.innerHTML = `
      <div class="lh-form">
        <div class="lh-dialog-head"><h3>${esc(verb)}</h3><p>Give this PIN to <strong>${esc(name)}</strong>. It won't be shown again.</p></div>
        <div class="st-pin" aria-label="PIN">${esc(pin).split("").map((d) => `<span>${d}</span>`).join("")}</div>
        <div class="lh-actions">
          <button type="button" class="lh-btn" data-act="copy">Copy PIN</button>
          <button type="button" class="lh-btn is-primary" data-act="done">Done</button>
        </div>
      </div>`;
    dlg.addEventListener("click", async (e) => {
      const a = e.target.closest("[data-act]");
      if (!a) return;
      if (a.dataset.act === "done") dlg.close();
      if (a.dataset.act === "copy") {
        try { await navigator.clipboard.writeText(pin); showToast("PIN copied"); } catch { showToast("Couldn't copy. Write it down instead."); }
      }
    });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  const pinChoice = (label) => `
    <div class="lh-field"><span class="lh-label">${label}</span>
      <label class="fe-check"><input type="radio" name="pinMode" value="auto" checked /> Make a PIN for me (6 digits)</label>
      <label class="fe-check"><input type="radio" name="pinMode" value="typed" /> I'll type one</label>
      <input name="pin" inputmode="numeric" maxlength="8" placeholder="4 to 8 digits" autocomplete="off" hidden />
    </div>`;
  const wirePinChoice = (form) => form.addEventListener("change", (e) => {
    if (e.target.name === "pinMode") {
      form.elements.pin.hidden = e.target.value !== "typed";
      if (!form.elements.pin.hidden) form.elements.pin.focus();
    }
  });
  const readPin = (form) => (form.querySelector('[name="pinMode"]:checked').value === "typed" ? form.elements.pin.value.trim() : "");

  // Per-person exceptions: Role default / Always allow / Always block, with what they end up with
  function accessHtml(s) {
    const acc = (s && s.access) || { allow: [], deny: [] };
    const val = (k) => (acc.allow || []).includes(k) ? "allow" : (acc.deny || []).includes(k) ? "deny" : "";
    if (!catalogue.length) {
      return '<p class="fe-note">Access settings are still loading. Close this and open it again.</p><p class="fe-note" data-role="adminnote" hidden></p>';
    }
    return `
      <p class="stx-sub">Leave on <strong>Role default</strong> unless this person needs something different from their role.</p>
      <p class="fe-note st-adminnote" data-role="adminnote" hidden></p>
      <div class="st-acc-list">${groups().map((g) => `
        <div class="st-acc-group">${esc(g)}</div>
        ${g === "Inventory tabs" ? '<p class="fe-note">Ticked tabs show even without the access they usually need. What they can do inside still follows their access above. None ticked: every tab their access opens.</p>' : ""}
        ${catalogue.filter((p) => p.group === g).map((p) => `
          <label class="st-acc-row" data-accrow="${esc(p.key)}">
            <span>${esc(p.label)} <small class="muted" data-def="${esc(p.key)}"></small></span>
            <select class="fb-select" data-acc="${esc(p.key)}">
              <option value=""${val(p.key) === "" ? " selected" : ""}>Role default</option>
              <option value="allow"${val(p.key) === "allow" ? " selected" : ""}>Always allow</option>
              <option value="deny"${val(p.key) === "deny" ? " selected" : ""}>Always block</option>
            </select>
            <span class="st-acc-res" data-res="${esc(p.key)}"></span>
          </label>`).join("")}`).join("")}
      </div>
      <button type="button" class="lh-btn is-quiet st-acc-reset" data-act="acc-reset">Reset all to role default</button>`;
  }
  
  
  // new staff start as Clinician (or the first non-Admin role). Unknown roles must be chosen.
  function roleOptions(s) {
    const names = savedNames;
    const find = (v) => names.find((r) => r.toLowerCase() === String(v || "").toLowerCase()) || "";
    const cur = s ? find(s.role) : (find("Clinician") || names.find((r) => !/^admin$/i.test(r)) || names[0]);
    return (cur ? "" : `<option value="" selected disabled>Choose a role${s && s.role ? ` (was ${esc(s.role)})` : ""}</option>`)
      + names.map((r) => `<option${r === cur ? " selected" : ""}>${esc(r)}</option>`).join("");
  }

  function editStaff(s) {
    const isNew = !s;
    const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
    const SECS = [
      ["profile", "Profile", '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'],
      ["day", "Daily routine", '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'],
      ["reg", "Registration", '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="12" r="2"/><path d="M14 10h4M14 14h4"/>'],
      ["sched", "Work schedule", '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'],
      ["logout", "Log-out times", '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/>'],
      ...(isNew ? [["pin", "PIN", '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 9.2-9.2M17 6l3 3"/>']] : []),
      ["access", "Access", '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>'],
    ];
    // Stops password managers putting their icon in these boxes
    const NOFILL = 'autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other"';
    const v = (k) => esc(s ? s[k] || "" : "");
    const toggle = (name, on, title, help) => `
      <label class="stx-sw"><input type="checkbox" name="${name}"${on ? " checked" : ""} />
        <span class="stx-sw-ui" aria-hidden="true"></span>
        <span class="stx-sw-t"><b>${title}</b><small>${help}</small></span></label>`;

    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog st-edit-dlg";
    dlg.innerHTML = `
      <form class="lh-form stx" novalidate autocomplete="off">
        <header class="stx-head">
          <span class="st-avatar stx-hav" data-role="hav"></span>
          <div class="stx-head-t">
            <h3 data-role="htitle">${isNew ? "Add staff" : `Edit ${esc(s.name)}`}</h3>
            <p>${isNew ? "They can log in as soon as you save." : "Changes reach them within a minute."}</p>
          </div>
          <button type="button" class="stx-x" data-act="cancel" aria-label="Close">×</button>
        </header>
        <div class="stx-body">
          <nav class="stx-nav" aria-label="Sections">${SECS.map(([k, label, path]) =>
            `<button type="button" data-jump="${k}">${ic(path)}<span>${label}</span></button>`).join("")}</nav>
          <div class="stx-main" data-role="scroll">
            <section class="stx-sec" data-sec="profile">
              <h4>Profile</h4>
              <div class="stx-grid">
                <label class="lh-field"><span class="lh-label">Name</span>
                  <input name="name" maxlength="120" ${NOFILL} value="${v("name")}" /></label>
                <label class="lh-field"><span class="lh-label">Role</span>
                  <select class="fb-select" name="role">${roleOptions(s)}</select></label>
                <label class="lh-field stx-span"><span class="lh-label">Email (optional)</span>
                  <input type="email" name="email" maxlength="254" ${NOFILL} value="${v("email")}" /></label>
              </div>
              <div class="lh-field stx-photo"><span class="lh-label">Photo (optional)</span>
                <div class="st-photo-pick">
                  <span class="st-avatar st-avatar-lg" data-role="pv"></span>
                  <div class="st-photo-btns">
                    <label class="lh-btn">Upload photo<input type="file" accept="image/*" hidden data-role="photofile" /></label>
                    <button type="button" class="lh-btn is-quiet" data-act="photo-remove">Remove</button>
                    <small class="fe-note" data-role="photonote" role="status"></small>
                  </div>
                </div>
                <input type="hidden" name="photo" value="${v("photo")}" />
              </div>
            </section>

            <section class="stx-sec" data-sec="day">
              <h4>Daily routine</h4>
              ${toggle("injector", !!(s && s.injector), "Injector: carries their own kit (e.g. Xeomin)",
                "Gives them My kit, the kit check, and kit products in treatment records. Works with any role, including Admin.")}
              ${toggle("sodOn", !s || s.sodOn !== false, "Ask them to start their day",
                "Off: no Start of Day window, no Start my day button, and injectors aren't asked for a morning kit count. End my day still works.")}
              ${toggle("eodPopup", !s || s.eodPopup !== false, "Pop up End of day before they finish",
                "Off: End of day doesn't open by itself. They still have the End my day button in the top bar.")}
            </section>

            <section class="stx-sec" data-sec="reg">
              <h4>Registration <small>optional</small></h4>
              <p class="stx-sub">Used to fill in forms automatically. Staff can still change them on a form.</p>
              <div class="st-reg-grid">
                <label class="lh-field"><span class="lh-label">Provider number</span>
                  <input name="providerNo" maxlength="12" placeholder="e.g. 2345671A" autocapitalize="characters" ${NOFILL} value="${v("providerNo")}" /></label>
                <label class="lh-field"><span class="lh-label">Prescriber number</span>
                  <input name="prescriberNo" maxlength="10" inputmode="numeric" placeholder="7 digits" ${NOFILL} value="${v("prescriberNo")}" /></label>
                <label class="lh-field"><span class="lh-label">AHPRA registration</span>
                  <input name="ahpraNo" maxlength="16" placeholder="e.g. MED0001234567" autocapitalize="characters" ${NOFILL} value="${v("ahpraNo")}" /></label>
                <label class="lh-field st-reg-wide"><span class="lh-label">Title and qualifications</span>
                  <input name="quals" maxlength="150" placeholder="e.g. Dr Jane Smith, MBBS FRACGP" ${NOFILL} value="${v("quals")}" /></label>
              </div>
            </section>

            <section class="stx-sec" data-sec="sched">
              <h4>Work schedule <small data-role="schedsum"></small></h4>
              ${schedHtml(s)}
            </section>

            <section class="stx-sec" data-sec="logout">
              <h4>Log-out times</h4>
              <p class="stx-sub">Leave on “Same as everyone” to use the clinic-wide times from Settings → Log-out times.</p>
              <div class="stx-grid">
                <label class="lh-field"><span class="lh-label">Log out after no use for</span>
                  <select class="fb-select" data-lo="idle" disabled><option>Loading…</option></select></label>
                <label class="lh-field"><span class="lh-label">Log out after being logged in for</span>
                  <select class="fb-select" data-lo="hours" disabled><option>Loading…</option></select></label>
              </div>
              <p class="stx-lonote" data-role="lonote">Loading…</p>
            </section>

            ${isNew ? `<section class="stx-sec" data-sec="pin"><h4>PIN</h4>${pinChoice("PIN")}</section>` : ""}

            <section class="stx-sec" data-sec="access">
              <h4>Access <small data-role="acccount"></small></h4>
              ${accessHtml(s)}
            </section>
          </div>
        </div>
        <footer class="stx-foot">
          <p class="lh-error" role="alert" hidden></p>
          <span class="stx-state" data-role="state">${isNew ? "" : "No changes yet"}</span>
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">${isNew ? "Add staff" : "Save"}</button>
        </footer>
      </form>`;

    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    const main = dlg.querySelector('[data-role="scroll"]');
    const state = dlg.querySelector('[data-role="state"]');
    const showErr = (msg) => { err.textContent = msg; err.hidden = false; };

    // Unsaved changes
    let dirty = false;
    const markDirty = () => {
      if (dirty) return;
      dirty = true;
      state.textContent = "Unsaved changes";
      state.classList.add("is-dirty");
    };
    dlg.addEventListener("input", markDirty);
    dlg.addEventListener("change", markDirty);

    // Section links: jump to a section, and show which one you're in
    const navBtns = [...dlg.querySelectorAll("[data-jump]")];
    const secEls = [...dlg.querySelectorAll("[data-sec]")];
    const narrow = window.matchMedia("(max-width: 760px)");
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const setOn = (key) => navBtns.forEach((b) => {
      const on = b.dataset.jump === key;
      b.classList.toggle("is-on", on);
      if (on) b.setAttribute("aria-current", "true"); else b.removeAttribute("aria-current");
      if (on && narrow.matches) b.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    const goTo = (key) => {
      const sec = dlg.querySelector(`[data-sec="${key}"]`);
      if (!sec) return;
      main.scrollTo({ top: Math.max(0, sec.offsetTop - 12), behavior: smooth ? "smooth" : "auto" });
      setOn(key);
    };
    let spy = 0;
    main.addEventListener("scroll", () => {
      if (spy) return;
      spy = requestAnimationFrame(() => {
        spy = 0;
        let cur = secEls[0].dataset.sec;
        for (const el of secEls) if (el.offsetTop <= main.scrollTop + 48) cur = el.dataset.sec;
        if (main.scrollTop + main.clientHeight >= main.scrollHeight - 4) cur = secEls[secEls.length - 1].dataset.sec;
        setOn(cur);
      });
    }, { passive: true });
    dlg.querySelector(".stx-nav").addEventListener("click", (e) => {
      const b = e.target.closest("[data-jump]");
      if (b) goTo(b.dataset.jump);
    });
    setOn("profile");

    // Photo: uploaded straight away, saved with everything else when Save is pressed
    const pv = dlg.querySelector('[data-role="pv"]');
    const hav = dlg.querySelector('[data-role="hav"]');
    const htitle = dlg.querySelector('[data-role="htitle"]');
    const pnote = dlg.querySelector('[data-role="photonote"]');
    let uploading = false;
    const drawPv = () => {
      const url = form.elements.photo.value;
      const nm = form.elements.name.value.trim() || "?";
      const inner = (url ? `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()" />` : "")
        + `<b>${esc(getInitials(nm))}</b>`;
      [pv, hav].forEach((el) => { el.style.setProperty("--h", hueFromString(nm)); el.innerHTML = inner; });
      if (!isNew) htitle.textContent = `Edit ${form.elements.name.value.trim() || s.name}`;
      dlg.querySelector('[data-act="photo-remove"]').hidden = !url;
    };
    drawPv();
    form.elements.name.addEventListener("input", drawPv);
    const photoFolder = s ? s.id : `new_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    dlg.querySelector('[data-role="photofile"]').addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file || uploading) return;
      uploading = true;
      pnote.classList.remove("is-bad");
      pnote.textContent = "Uploading photo…";
      try {
        form.elements.photo.value = await uploadStaffPhoto(photoFolder, file);
        drawPv();
        markDirty();
        pnote.textContent = "New photo ready. Press Save to keep it.";
      } catch (ex) {
        console.error("Staff photo failed:", ex);
        pnote.textContent = photoErrText(ex);
        pnote.classList.add("is-bad");
      } finally { uploading = false; }
    });
    dlg.querySelector('[data-act="photo-remove"]').addEventListener("click", () => {
      form.elements.photo.value = "";
      drawPv();
      markDirty();
      pnote.classList.remove("is-bad");
      pnote.textContent = "Photo removed. Press Save to keep the change.";
    });

    // Keeps every row's role default, result and highlight up to date as the role or a setting changes
    const syncAccess = () => {
      const role = form.elements.role.value;
      const admin = /^admin$/i.test(role);
      const note = dlg.querySelector('[data-role="adminnote"]');
      note.hidden = !admin;
      note.textContent = "Admins can do everything already. The only thing to set for them is which emails they get.";
      dlg.querySelectorAll("[data-accrow]").forEach((row) => {
        row.style.display = admin && !isNotify(row.dataset.accrow) ? "none" : "";
      });
      dlg.querySelectorAll(".st-acc-group").forEach((g) => {
        let el = g.nextElementSibling;
        let any = false;
        while (el && !el.classList.contains("st-acc-group")) { if (el.style.display !== "none") any = true; el = el.nextElementSibling; }
        g.style.display = any ? "" : "none";
      });
      let n = 0;
      dlg.querySelectorAll("[data-acc]").forEach((sel) => {
        const key = sel.dataset.acc;
        if (admin && !isNotify(key)) return;
        const def = role ? savedHas(role, key) : false;
        const val = sel.value;
        const has = val === "allow" ? true : val === "deny" ? false : def;
        const pointless = (val === "allow" && def) || (val === "deny" && !def);
        if (val) n++;
        const row = sel.closest("[data-accrow]");
        row.classList.toggle("is-changed", !!val);
        row.querySelector("[data-def]").textContent = role
          ? `(${role}: ${def ? "yes" : "no"}${pointless ? ", so this changes nothing" : ""})` : "";
        const res = row.querySelector("[data-res]");
        res.textContent = has ? "Has it" : "No";
        res.className = `st-acc-res ${has ? "is-yes" : "is-no"}`;
      });
      const count = dlg.querySelector('[data-role="acccount"]');
      if (count) count.textContent = n ? `${n} exception${n === 1 ? "" : "s"}` : "same as their role";
    };
    syncAccess();
    form.elements.role.addEventListener("change", syncAccess);

    // Work schedule: times only for working days, a summary in the heading, leave rows, copy hours
    const syncSched = () => {
      const on = [];
      dlg.querySelectorAll("[data-day]").forEach((row) => {
        const ticked = row.querySelector('[data-sd="on"]').checked;
        row.classList.toggle("is-off", !ticked);
        row.querySelectorAll('input[type="time"]').forEach((i) => { i.disabled = !ticked; });
        if (ticked) on.push(SCHED_DAYS.find(([k]) => k === row.dataset.day)[1].slice(0, 3));
      });
      dlg.querySelector('[data-role="schedsum"]').textContent = on.length ? on.join(", ") : "not set: uses the clinic finish time";
    };
    syncSched();
    dlg.addEventListener("change", (e) => { if (e.target.matches('[data-sd="on"]')) syncSched(); });
    dlg.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="leave-add"]')) {
        dlg.querySelector('[data-role="leave"]').insertAdjacentHTML("beforeend", leaveRow());
        dlg.querySelector('.st-leave-row:last-child [data-lv="from"]').focus();
        return;
      }
      const rm = e.target.closest('[data-act="leave-rm"]');
      if (rm) { rm.closest(".st-leave-row").remove(); markDirty(); return; }
      if (e.target.closest('[data-act="sched-copy"]')) {
        const rows = [...dlg.querySelectorAll("[data-day]")].filter((r) => r.querySelector('[data-sd="on"]').checked);
        if (!rows.length) { showToast("Tick their working days first."); return; }
        const s0 = rows[0].querySelector('[data-sd="start"]').value;
        const e0 = rows[0].querySelector('[data-sd="end"]').value;
        rows.slice(1).forEach((r) => { r.querySelector('[data-sd="start"]').value = s0; r.querySelector('[data-sd="end"]').value = e0; });
        markDirty();
      }
    });
    dlg.addEventListener("change", (e) => { if (e.target.matches("[data-acc]")) syncAccess(); });
    dlg.addEventListener("click", (e) => {
      if (!e.target.closest('[data-act="acc-reset"]')) return;
      dlg.querySelectorAll("[data-acc]").forEach((sel) => { sel.value = ""; });
      syncAccess();
      markDirty();
    });
    if (isNew) wirePinChoice(form);

    // Log-out times: blank = same as everyone
    const loIdle = dlg.querySelector('[data-lo="idle"]');
    const loHours = dlg.querySelector('[data-lo="hours"]');
    const loNote = dlg.querySelector('[data-role="lonote"]');
    let loGlob = null;
    let loWas = { idle: "", hours: "" };
    const syncLo = () => {
      if (!loGlob) return;
      const idle = loIdle.value === "" ? loGlob.idleMinutes : +loIdle.value;
      const hrs = loHours.value === "" ? loGlob.maxHours : +loHours.value;
      loNote.textContent = (idle === 0
        ? `Never logged out for not using the portal. Logged out after ${hoursText(hrs)} logged in.`
        : `Logged out after ${idleText(idle)} without using the portal, or after ${hoursText(hrs)} logged in.`)
        + " A recording or upload in progress pauses both.";
    };
    loadSessionFor(s ? s.id : "").then((r) => {
      if (!dlg.isConnected) return;
      loGlob = r;
      const idles = [...IDLE_CHOICES];
      if (r.person.idleMinutes != null && !idles.includes(r.person.idleMinutes)) idles.push(r.person.idleMinutes);
      idles.sort((a, b) => a - b);
      loIdle.innerHTML = `<option value="">Same as everyone (${esc(idleText(r.idleMinutes))})</option>`
        + idles.map((m) => `<option value="${m}">${esc(idleText(m))}</option>`).join("");
      loHours.innerHTML = `<option value="">Same as everyone (${esc(hoursText(r.maxHours))})</option>`
        + Array.from({ length: 12 }, (_, i) => i + 1).map((h) => `<option value="${h}">${esc(hoursText(h))}</option>`).join("");
      loWas = {
        idle: r.person.idleMinutes == null ? "" : String(r.person.idleMinutes),
        hours: r.person.maxHours == null ? "" : String(r.person.maxHours),
      };
      loIdle.value = loWas.idle;
      loHours.value = loWas.hours;
      loIdle.disabled = loHours.disabled = false;
      syncLo();
    }).catch((ex) => {
      console.error("Log-out times load failed:", ex);
      loNote.textContent = "The log-out times couldn't be loaded. Close this and open it again.";
      loNote.classList.add("is-bad");
    });
    dlg.addEventListener("change", (e) => { if (e.target.matches("[data-lo]")) syncLo(); });

    // Closing: asks first if something has changed
    let saving = false;
    const tryClose = async () => {
      if (saving) return;
      if (dirty) {
        const ok = await confirmDialog({
          title: "Close without saving?",
          message: "The changes you've made here won't be kept.",
          confirmLabel: "Close without saving",
          tone: "warning",
        });
        if (!ok) return;
      }
      dlg.close();
    };
    dlg.addEventListener("click", (e) => { if (e.target.closest('[data-act="cancel"]')) tryClose(); });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); tryClose(); });

    // Which section each server message belongs to
    const ERR_SEC = { BAD_NAME: "profile", BAD_EMAIL: "profile", BAD_ROLE: "profile", BAD_PHOTO: "profile",
      BAD_PROVIDER: "reg", BAD_PRESCRIBER: "reg", BAD_AHPRA: "reg", BAD_HOURS: "sched", BAD_LEAVE: "sched",
      PIN_TAKEN: "pin", BAD_PIN: "pin" };

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (saving) return;
      err.hidden = true;
      if (uploading) { showErr("Wait for the photo to finish uploading."); goTo("profile"); return; }
      const btn = form.querySelector('[type="submit"]');
      const sr = readSched(dlg);
      if (sr.error) {
        showErr(sr.error);
        goTo("sched");
        if (sr.focus) sr.focus.focus({ preventScroll: true });
        return;
      }
      const access = { allow: [], deny: [] };
      dlg.querySelectorAll("[data-acc]").forEach((sel) => {
        if (sel.value === "allow") access.allow.push(sel.dataset.acc);
        if (sel.value === "deny") access.deny.push(sel.dataset.acc);
      });
      const f = form.elements;
      const payload = {
        id: s ? s.id : "", name: f.name.value, role: f.role.value,
        email: f.email.value, photo: f.photo.value, pin: isNew ? readPin(form) : "", access,
        injector: f.injector.checked, eodPopup: f.eodPopup.checked, sodOn: f.sodOn.checked,
        providerNo: f.providerNo.value, prescriberNo: f.prescriberNo.value,
        ahpraNo: f.ahpraNo.value, quals: f.quals.value, schedule: sr.schedule,
      };
      saving = true;
      const done = busy(btn, isNew ? "Adding…" : "Saving…");
      try {
        const res = await api("save", { staff: payload });
        // Their own log-out times, once the staff member is saved
        const uid = res.id || payload.id;
        let loFailed = false;
        if (loGlob && uid && (loIdle.value !== loWas.idle || loHours.value !== loWas.hours)) {
          try {
            await saveSessionFor(uid, {
              idleMinutes: loIdle.value === "" ? null : +loIdle.value,
              maxHours: loHours.value === "" ? null : +loHours.value,
            }, me);
          } catch (ex) {
            console.error("Log-out times save failed:", ex);
            loFailed = true;
          }
        }
        // Show the change straight away; the full list is fetched again quietly
        const { pin, ...shown } = payload;
        const row = { ...(s || { active: true, lastLogin: "", hasPin: true }), ...shown,
          id: res.id || shown.id, name: shown.name.trim(), email: shown.email.trim() };
        list = s ? list.map((x) => (x.id === s.id ? row : x))
          : [...list, row].sort((a, b) => String(a.name).localeCompare(String(b.name)));
        saving = false;
        dirty = false;
        dlg.close();
        if (tab === "staff") renderStaff();
        if (res.pin) showPin(row.name, res.pin, "Staff member added");
        if (loFailed) showToast(`${row.name} saved, but their log-out times weren't. Open Edit and set them again.`);
        else if (!res.pin) showToast(`${row.name} saved`);
        refreshList();
      } catch (ex) {
        saving = false;
        done();
        showErr(errText(ex));
        if (ex && ERR_SEC[ex.code]) goTo(ERR_SEC[ex.code]);
      }
    });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
    form.elements.name.focus();
  }
  
  function resetPin(s) {
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Reset ${esc(s.name)}'s PIN</h3><p>Their old PIN stops working straight away.</p></div>
        ${pinChoice("New PIN")}
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Reset PIN</button>
        </div>
      </form>`;
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    wirePinChoice(form);
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    let saving = false;
    dlg.addEventListener("cancel", (e) => { if (saving) e.preventDefault(); });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (saving) return;
      err.hidden = true;
      saving = true;
      const done = busy(form.querySelector('[type="submit"]'), "Resetting…");
      try {
        const res = await api("resetPin", { id: s.id, pin: readPin(form) });
        saving = false;
        dlg.close();
        showPin(s.name, res.pin, "PIN reset");
      } catch (ex) {
        saving = false;
        done();
        err.textContent = errText(ex);
        err.hidden = false;
      }
    });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  async function toggle(s, btn) {
    const off = s.active;
    const ok = await confirmDialog({
      title: off ? `Turn off ${s.name}?` : `Turn on ${s.name}?`,
      message: off
        ? "They can't log in, and any session they're in ends. Their records stay as they are. You can turn them back on any time."
        : "They can log in again with their existing PIN.",
      confirmLabel: off ? "Turn off" : "Turn on",
      tone: off ? "danger" : "info",
    });
    if (!ok) return;
    const done = busy(btn, off ? "Turning off…" : "Turning on…");
    try {
      const res = await api("setActive", { id: s.id, active: !off });
      list = list.map((x) => (x.id === s.id ? { ...x, active: !off } : x));
      renderStaff();
      showToast(off
        ? (res.firebase ? `${s.name} turned off` : `${s.name} turned off. Their open pages may keep working for up to an hour.`)
        : `${s.name} turned on`);
      refreshList();
    } catch (ex) {
      done();
      showToast(errText(ex));
    }
  }

  // One click: changes straight away, put back if the save fails
  async function togglePopup(s, btn) {
    if (!s || btn.disabled) return;
    const on = s.eodPopup === false;
    const set = (v) => { list = list.map((x) => (x.id === s.id ? { ...x, eodPopup: v } : x)); renderStaff(); };
    set(on);
    try {
      await api("setEodPopup", { id: s.id, on });
      showToast(`End of day pop-up ${on ? "on" : "off"} for ${s.name}. It applies within about 15 minutes.`);
    } catch (ex) {
      set(!on);
      showToast(errText(ex));
    }
  }
  // Start of Day on or off for one person: changes straight away, put back if the save fails
  async function toggleSod(s, btn) {
    if (!s || btn.disabled) return;
    const on = s.sodOn === false;
    const set = (v) => { list = list.map((x) => (x.id === s.id ? { ...x, sodOn: v } : x)); renderStaff(); };
    set(on);
    try {
      await api("setSod", { id: s.id, on });
      showToast(`Start of Day ${on ? "on" : "off"} for ${s.name}. It applies the next time they open or refresh the portal.`);
    } catch (ex) {
      set(!on);
      showToast(errText(ex));
    }
  }

  /* ---------- Events ---------- */
  root.addEventListener("click", async (e) => {
    const t = e.target;
    const find = (id) => list.find((s) => s.id === id);
    if (t.closest('[data-act="add"]')) { editStaff(null); return; }
    const ed = t.closest("[data-edit]");
    if (ed) { editStaff(find(ed.dataset.edit)); return; }
    const pn = t.closest("[data-pin]");
    if (pn) { resetPin(find(pn.dataset.pin)); return; }
    const pp = t.closest("[data-pop]");
    if (pp) { togglePopup(find(pp.dataset.pop), pp); return; }
    const sd = t.closest("[data-sod]");
    if (sd) { toggleSod(find(sd.dataset.sod), sd); return; }
    const tg = t.closest("[data-toggle]");
    if (tg) { if (!tg.disabled) toggle(find(tg.dataset.toggle), tg); return; }
    if (t.closest('[data-act="add-role"]')) { addRole(); return; }
    const dr = t.closest("[data-delrole]");
    if (dr) { removeRole(dr.dataset.delrole); return; }
    const sr = t.closest('[data-act="save-roles"]');
    if (sr) { saveRoles(sr); return; }
    const tb = t.closest("[data-tab]");
    if (tb) {
      tab = tb.dataset.tab;
      root.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("active", b === tb));
      render();
      return;
    }
    const un = t.closest('[data-act="unlock"]');
    if (un && !un.disabled) {
      const done = busy(un, "Unlocking…");
      try { await api("unlock"); renderLock(false); showToast("Logins unlocked"); }
      catch (ex) { done(); showToast(errText(ex)); }
    }
  });
  $('[data-role="q"]').addEventListener("input", renderStaff);
  $('[data-role="rolefilter"]').addEventListener("change", renderStaff);
  $('[data-role="inactive"]').addEventListener("change", renderStaff);

  load();
}
// session-settings.js — System configuration → Log-out times (Admins only, #/settings/session).
// Saved in session_settings/main. idle-logout.js reads it on every open portal, so changes apply straight away.
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, setDoc, updateDoc, deleteField, FieldPath, collection, getDocs, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { escapeHtml as esc, showToast } from "./utils.js";

const IDLE = [0, 5, 10, 15, 20, 30, 45, 60, 90, 120];   // must match firestore.rules
const HOURS = Array.from({ length: 12 }, (_, i) => i + 1);
const DEF_IDLE = 30, DEF_HOURS = 12;                     // the same as idle-logout.js
const idleText = (m) => (m === 0 ? "Never" : m < 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);
const hoursText = (h) => `${h} hour${h === 1 ? "" : "s"}`;

export async function mountSessionSettings(el, { staff, embedded = false } = {}) {
  injectCss();
  const box = (html) => (embedded ? html : `<section class="page">${html}</section>`);   // inside System configuration: no page of its own
  el.innerHTML = box('<div class="skeleton sm"></div>');
  let d = {};
  try {
    const s = await getDoc(doc(db, "session_settings", "main"));
    d = s.exists() ? s.data() : {};
  } catch (err) {
    console.error("Log-out times not read:", err);
    el.innerHTML = box(`<div class="state error"><strong>Couldn't load the log-out times</strong>
      ${/permission/i.test(String(err && err.message)) ? "You don't have permission to see these." : "Refresh and try again."}</div>`);
    return;
  }
  let people = [], staffErr = "";
  try {
    const snap = await getDocs(collection(db, "staff_access"));
    people = snap.docs.map((x) => {
      const v = x.data() || {};
      return { uid: x.id, name: String(v["Staff Name"] || "").trim() || "(no name)", role: String(v.Role || v["Staff Role"] || v.role || "") };
    }).sort((a, b) => a.name.localeCompare(b.name));
  } catch (err) {
    console.warn("Staff list not read:", err);
    staffErr = "The staff list couldn't be read, so only the setting for everyone can be changed here.";
  }

  const P = d.people && typeof d.people === "object" ? d.people : {};
  const idle = IDLE.includes(d.idleMinutes) ? d.idleMinutes : DEF_IDLE;
  const hours = HOURS.includes(d.maxHours) ? d.maxHours : DEF_HOURS;
  const opt = (list, cur, text) => list.map((v) => `<option value="${v}"${cur === v ? " selected" : ""}>${esc(text(v))}</option>`).join("");
  const saved = d.updatedAt?.toDate ? d.updatedAt.toDate() : null;
  const row = (p) => {
    const o = P[p.uid] || {};
    const pi = IDLE.includes(o.idleMinutes) ? o.idleMinutes : null;
    const ph = HOURS.includes(o.maxHours) ? o.maxHours : null;
    return `<tr data-ss-p="${esc(p.uid)}"><td><b>${esc(p.name)}</b>${p.role ? `<div class="ss-note">${esc(p.role)}</div>` : ""}</td>
      <td><select class="ss-sel" data-ss-pi aria-label="No use for: ${esc(p.name)}"><option value="">Same as everyone</option>${opt(IDLE, pi, idleText)}</select></td>
      <td><select class="ss-sel" data-ss-ph aria-label="Most hours: ${esc(p.name)}"><option value="">Same as everyone</option>${opt(HOURS, ph, hoursText)}</select></td></tr>`;
  };

  el.innerHTML = `<${embedded ? 'div class="ss"' : 'section class="page ss"'}>
    ${embedded ? "" : '<div class="page-head"><h2>Log-out times</h2></div>'}
    <p class="ss-lead">The portal logs out by itself to keep patient information private on shared computers and iPads.
      Changes apply on every open computer within a few seconds.</p>
    <div class="ss-card"><h3>Everyone</h3>
      <label class="ss-row"><span><b>Log out after no use for</b>
        <small>No mouse, keys or taps on any portal tab. A “Still there?” box shows a minute before.
        Never while a consultation is recording or uploading.</small></span>
        <select class="ss-sel" data-ss-idle>${opt(IDLE, idle, (m) => (m === 0 ? "Never (no idle log-out)" : idleText(m)))}</select></label>
      <label class="ss-row"><span><b>Log out after this many hours, whatever happens</b>
        <small>Counted from the PIN login. A warning shows 5 minutes before. If a recording is still uploading, it waits until it's done.</small></span>
        <select class="ss-sel" data-ss-hours>${opt(HOURS, hours, hoursText)}</select></label>
    </div>
    <div class="ss-card"><h3>Different for some people</h3>
      <p class="ss-note">For example a longer time for clinicians, or a shorter one for someone on the front desk.</p>
      ${staffErr ? `<p class="ss-note">${esc(staffErr)}</p>` : `<div class="ss-wrap"><table class="ss-t">
        <thead><tr><th>Staff</th><th>Log out after no use for</th><th>Most hours</th></tr></thead>
        <tbody>${people.map(row).join("")}</tbody></table></div>`}
    </div>
    <div class="ss-bar"><button type="button" class="ss-save" data-ss-save>Save</button>
      <span class="ss-note" data-ss-msg>${saved ? `Last saved by ${esc(d.updatedByName || "an Admin")} · ${esc(saved.toLocaleString("en-AU",
        { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))}` : "Not saved yet: everyone has 30 minutes and 12 hours."}</span></div>
  </${embedded ? "div" : "section"}>`;

  el.querySelector("[data-ss-save]").addEventListener("click", async () => {
    const btn = el.querySelector("[data-ss-save]"), msg = el.querySelector("[data-ss-msg]");
    const listed = new Set(people.map((p) => p.uid));
    const map = {};
    Object.keys(P).forEach((u) => { if (!listed.has(u)) map[u] = P[u]; });   // people not in the list keep theirs
    el.querySelectorAll("[data-ss-p]").forEach((tr) => {
      const o = {};
      const i = tr.querySelector("[data-ss-pi]").value, h = tr.querySelector("[data-ss-ph]").value;
      if (i !== "") o.idleMinutes = Number(i);
      if (h !== "") o.maxHours = Number(h);
      if (Object.keys(o).length) map[tr.dataset.ssP] = o;
    });
    // Only the rows changed on this page are saved, so a change made in Staff → Edit in the meantime stays
    const changed = [];
    el.querySelectorAll("[data-ss-p]").forEach((tr) => {
      const u = tr.dataset.ssP, now = map[u] || null, was = P[u] || {};
      const same = (now ? now.idleMinutes ?? null : null) === (IDLE.includes(was.idleMinutes) ? was.idleMinutes : null)
        && (now ? now.maxHours ?? null : null) === (HOURS.includes(was.maxHours) ? was.maxHours : null);
      if (!same) changed.push([u, now]);
    });
    const base = {
      idleMinutes: Number(el.querySelector("[data-ss-idle]").value),
      maxHours: Number(el.querySelector("[data-ss-hours]").value),
      updatedAt: serverTimestamp(),
      updatedBy: auth.currentUser?.uid || "", updatedByName: String(staff?.name || ""),
    };
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      const ref = doc(db, "session_settings", "main");
      if (!(await getDoc(ref)).exists()) {
        await setDoc(ref, { ...base, people: map });
      } else {
        const args = [];
        Object.entries(base).forEach(([k, v]) => args.push(k, v));
        changed.forEach(([u, v]) => args.push(new FieldPath("people", u), v || deleteField()));
        await updateDoc(ref, ...args);
      }
      changed.forEach(([u, v]) => { if (v) P[u] = v; else delete P[u]; });   // a second Save compares with what's saved now
      msg.textContent = "Saved just now.";
      showToast("Log-out times saved");
    } catch (err) {
      console.error("Log-out times not saved:", err);
      msg.textContent = /permission/i.test(String(err && err.message)) ? "Only Admins can change these." : "Couldn't save. Try again.";
    } finally {
      btn.disabled = false;
      btn.textContent = "Save";
    }
  });
}

const CSS = `
.ss-lead{margin:0 0 14px;color:#475569;font-size:14px;line-height:1.55;max-width:720px}
.ss-card{margin-bottom:14px;padding:16px;border:1px solid #e5e7eb;border-radius:12px;background:#fff}
.ss-card h3{margin:0 0 10px;font-size:15px}
.ss-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:10px 0;border-top:1px solid #f1f5f9}
.ss-row:first-of-type{border-top:0}
.ss-row span{display:flex;flex-direction:column;gap:2px;font-size:14px}
.ss-row small{color:#64748b;font-size:12.5px;line-height:1.45;max-width:560px}
.ss-sel{min-height:38px;padding:0 10px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;font:inherit;font-size:13.5px}
.ss-note{margin:0 0 8px;color:#64748b;font-size:12.5px}
.ss-wrap{overflow:auto}
.ss-t{width:100%;border-collapse:collapse;font-size:13.5px}
.ss-t th{padding:8px;text-align:left;font-size:12px;color:#64748b;border-bottom:1px solid #e5e7eb}
.ss-t td{padding:8px;border-top:1px solid #f1f5f9;vertical-align:middle}
.ss-t .ss-note{margin:0}
.ss-bar{display:flex;align-items:center;gap:12px}
.ss-save{min-height:40px;padding:0 18px;border:0;border-radius:10px;background:#0f766e;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.ss-save:disabled{opacity:.6;cursor:default}
@media (max-width:640px){.ss-row{flex-direction:column;align-items:stretch}}
`;
function injectCss() {
  if (document.getElementById("session-settings-css")) return;
  const s = document.createElement("style");
  s.id = "session-settings-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}
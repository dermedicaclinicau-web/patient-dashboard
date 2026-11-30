// Calendar → Concierge: who to contact to fill the calendar. Worked out by Apps Script (Concierge.gs) each morning
// and on Refresh, and saved in concierge_days/{yyyy-MM-dd}. Admins set who each group is for (concierge_settings/config).
import { db, auth } from "./firebase-config.js";
import {
  collection, query, where, orderBy, limit, getDocs, doc, getDoc, setDoc, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import { escapeHtml as esc, toDateKey, parseDateKey, showToast } from "./utils.js";
import { isAdmin } from "./perms.js";

const TIER = { platinum: "Platinum", gold: "Gold", silver: "Silver" };
const WHY = {
  tooSoon: "Too soon", dnc: "Do not contact", hold: "On hold", noStaff: "Nobody set up to do it",
  booked: "Already booked", noTime: "No free time that fits", snoozed: "Not now",
};
const ICON_REFRESH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>';
const ICON_GEAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';

const dayLabel = (k) => {
  const d = parseDateKey(k);
  return d ? d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }) : k;
};
const lenText = (n) => (n < 60 ? `${n} min` : `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ""}`);
const builtText = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? "" : `Worked out ${d.toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`;
};
const ptHref = (pid) => `#/patient/${encodeURIComponent(pid)}`;

// The worked-out day, for the calendar's "! Check Concierge" badges (null if not worked out)
export async function loadConciergeDay(dateKey) {
  const s = await getDoc(doc(db, "concierge_days", dateKey));
  return s.exists() ? s.data() : null;
}

export function openConcierge({ dateKey = toDateKey(), focus = "" } = {}) {
  const today = toDateKey();
  const dlg = document.createElement("dialog");
  dlg.className = "ccx";
  dlg.setAttribute("aria-label", "Concierge");
  dlg.innerHTML = `
    <div class="ccx-head">
      <div><h3>Concierge</h3><p class="muted" data-role="sub">Who to contact to fill the calendar.</p></div>
      <div class="ccx-head-acts">
        <button type="button" class="btn-ghost sm" data-act="refresh">${ICON_REFRESH}<span>Refresh</span></button>
        ${isAdmin() ? `<button type="button" class="btn-ghost sm icon-only" data-act="settings" aria-label="Concierge settings" title="Settings">${ICON_GEAR}</button>` : ""}
        <button type="button" class="btn-ghost sm icon-only" data-act="close" aria-label="Close">×</button>
      </div>
    </div>
    <nav class="ccx-days" data-role="days" aria-label="Days"></nav>
    <div class="ccx-body" data-role="body"><div class="skeleton" style="height:220px;border-radius:12px"></div></div>`;
  document.body.appendChild(dlg);
  dlg.showModal();

  const body = dlg.querySelector('[data-role="body"]');
  const sub = dlg.querySelector('[data-role="sub"]');
  const refreshBtn = dlg.querySelector('[data-act="refresh"]');
  let days = [];
  let sel = dateKey >= today ? dateKey : today;
  let busy = false;
  let inSettings = false;

  async function loadDays() {
    const snap = await getDocs(query(collection(db, "concierge_days"), where("date", ">=", today), orderBy("date"), limit(10)));
    days = snap.docs.map((d) => d.data());
  }

  /* ---------- Drawing ---------- */
  function drawDays() {
    const tabs = days.map((d) => d.date);
    if (sel && !tabs.includes(sel)) tabs.push(sel);
    tabs.sort();
    dlg.querySelector('[data-role="days"]').innerHTML = tabs.map((k) => {
      const d = days.find((x) => x.date === k);
      const n = d ? (d.coming || []).length + (d.suggestions || []).length : null;
      return `<button type="button" class="ccx-day" data-day="${esc(k)}" aria-current="${k === sel}">${esc(dayLabel(k))}${
        n === null ? "<small>not worked out</small>" : `<small>${n}</small>`}</button>`;
    }).join("");
  }

  /* ---------- Logging calls ---------- */
  let curDay = null;
  const OUT = { no_answer: "No answer", voicemail: "Left voicemail", spoke: "Spoke to them", booked: "Booked", not_now: "Not now" };
  const OUT_DONE = {
    no_answer: "Logged: no answer", voicemail: "Logged. Not suggested again for 3 days.", spoke: "Logged",
    booked: "Marked as booked. Remember to book it in Timely too.", not_now: "Logged. Not suggested again until then.",
  };
  const REASONS = [["Not interested right now", 30], ["Busy, call another time", 7], ["Booked somewhere else", 60],
    ["Doesn't want calls about this", 180], ["Other", 30]];
  const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const plusDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return keyOf(d); };
  const whenText = (iso) => {
    const t = new Date(iso);
    if (isNaN(t)) return "";
    const same = t.toDateString() === new Date().toDateString();
    return t.toLocaleString("en-AU", same ? { hour: "numeric", minute: "2-digit" }
      : { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  };
  function statusHtml(x) {
    const lg = ((curDay && curDay.log) || {})[`${x.pid}|${x.catId}`];
    if (!lg) return "";
    const n = (lg.tries || []).length;
    return `<p class="ccx-status is-${esc(lg.outcome)}">${esc(OUT[lg.outcome] || lg.outcome)}${lg.reason ? `: ${esc(lg.reason)}` : ""}
      · ${esc(whenText(lg.at))}${lg.by ? ` · ${esc(lg.by)}` : ""}${n > 1 ? ` · ${n} tries` : ""}${
      lg.until ? ` · not suggested until ${esc(dayLabel(lg.until))}` : ""}${lg.note ? `<br>${esc(lg.note)}` : ""}</p>`;
  }
  function formHtml(kind) {
    const btns = (k) => `<div class="ccx-fbtns"><button type="button" class="lh-btn is-quiet" data-logcancel>Cancel</button>
      <button type="button" class="btn-primary sm" data-logsave="${k}">Save</button></div>`;
    if (kind === "spoke") {
      return `<label class="lh-field"><span class="lh-label">What did they say? (optional)</span>
        <input type="text" data-f="note" maxlength="300" placeholder="Wants a Saturday, will call back"></label>${btns("spoke")}`;
    }
    return `<label class="lh-field"><span class="lh-label">Why not now</span>
        <select class="fb-select" data-f="reason">${REASONS.map(([r]) => `<option>${esc(r)}</option>`).join("")}</select></label>
      <label class="lh-field"><span class="lh-label">Don't suggest them again until</span>
        <input type="date" data-f="until" min="${plusDays(1)}" value="${plusDays(30)}"></label>
      <label class="lh-field"><span class="lh-label">Note (optional)</span>
        <input type="text" data-f="note" maxlength="300"></label>${btns("not_now")}`;
  }

  function card(x, kind) {
    const dayLong = (k) => { const d = parseDateKey(k); return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : k; };
    const tier = TIER[x.tier] ? `<span class="ccx-tier is-${esc(x.tier)}">${TIER[x.tier]}</span>` : "";
    const f = x.facts || {};
    const ai = x.ai || null;
    const slot = kind === "coming"
      ? `${x.side === "before" ? "Before" : "After"} their visit (${x.visit || ""}): ${x.staff} at ${x.start}`
      : `${x.staff} at ${x.start}${x.gapEnd ? `, free until ${x.gapEnd}` : ""}`;
    const facts = [
      ["Packages", (f.pkgs || []).map((p) => `${p.left} × ${p.svc}${p.paid ? ", paid" : ""}${p.exp ? `, expires ${dayLong(p.exp)}` : ""}`).join(" · ")],
      ["Last visit", f.last ? `${dayLong(f.last.date)}${f.last.staff ? ` with ${f.last.staff}` : ""}, ${f.last.ago}${
        f.every ? ` (usually every ${f.every} months)` : ""}` : `No ${x.cat} visit on file`],
      ["Free time", x.between || ""],
      ["Check", x.check || ""],
      ["Not offered", (f.notOffered || []).join(" · ")],
    ].filter((r) => r[1]);
    const guide = ai ? `<details class="ccx-guide"><summary>What to say</summary>
        <p class="ccx-l">Open with</p><p class="ccx-q">${esc(ai.open)}</p>
        <p class="ccx-l">Then offer</p><p class="ccx-q">${esc(ai.offer)}</p>
        ${(ai.objections || []).length ? `<p class="ccx-l">If they say</p><div class="ccx-ob">${
          ai.objections.map((o) => `<b>${esc(o.heard)}</b><span>${esc(o.reply)}</span>`).join("")}</div>` : ""}
        ${ai.voicemail ? `<p class="ccx-l">If no answer, leave this voicemail</p><p class="ccx-q">${esc(ai.voicemail)}</p>` : ""}
      </details>` : "";
    const chips = [
      ...(x.also || []).map((c) => `<span class="ccx-chip">Also due: ${esc(c)}</span>`),
      ...(x.tags || []).map((t) => `<span class="ccx-chip">${esc(t)}</span>`),
      x.mobile && !x.canText ? '<span class="ccx-chip is-warn">Can\'t text</span>' : "",
    ].join("");
    const tel = String(x.mobile || "").replace(/[^\d+]/g, "");
    return `<article class="ccx-card" data-pid="${esc(x.pid)}" data-cat="${esc(x.catId)}" style="--c:${esc(x.colour || "#94a3b8")}">
      <div class="ccx-top">
        <a class="ccx-name" href="${ptHref(x.pid)}" target="_blank">${esc(x.name || "No name")}</a>${tier}
        <span class="ccx-tx"><i class="ccx-dot"></i>${esc(x.cat)} · ${lenText(Number(x.len) || 30)}</span>
      </div>
      <p class="ccx-slot">${esc(slot)}</p>
      <p class="ccx-say">${ai ? '<span class="ccx-tag-ai">Claude</span>' : ""}${esc(ai ? ai.why : x.say || "")}</p>
      ${facts.length ? `<dl class="ccx-facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : ""}
      ${guide}
      ${chips ? `<div class="ccx-chips">${chips}</div>` : ""}
      ${statusHtml(x)}
      <div class="ccx-acts">
        ${tel ? `<a class="lh-btn" href="tel:${esc(tel)}">Call ${esc(x.mobile)}</a>` : '<span class="muted">No mobile on file</span>'}
        <button type="button" class="lh-btn is-quiet" data-log="no_answer">No answer</button>
        <button type="button" class="lh-btn is-quiet" data-log="voicemail">Left voicemail</button>
        <button type="button" class="lh-btn is-quiet" data-log="spoke">Spoke to them</button>
        <button type="button" class="lh-btn" data-log="booked">Booked</button>
        <button type="button" class="lh-btn is-quiet" data-log="not_now">Not now</button>
      </div>
      <div class="ccx-form" hidden></div>
    </article>`;
  }

  function draw() {
    inSettings = false;
    drawDays();
    const d = days.find((x) => x.date === sel);
    curDay = d || null;
    if (!d) {
      sub.textContent = "Who to contact to fill the calendar.";
      body.innerHTML = `<div class="ccx-empty"><strong>${esc(dayLabel(sel))} hasn't been worked out yet</strong>
        <p class="muted">The next few working days are worked out each morning. This day can be worked out now.</p>
        <button type="button" class="btn-primary" data-act="refresh">Work it out now</button></div>`;
      return;
    }
    sub.textContent = [builtText(d.builtAt),
      d.aiAt ? "Call guides by Claude" : d.aiError ? `Call guides not written: ${d.aiError}` : "Press Refresh for Claude's call guides"]
      .filter(Boolean).join(" · ");
    const coming = d.coming || [];
    const sugg = d.suggestions || [];
    const gaps = d.gaps || [];
    const counts = d.counts || {};

    const notes = (d.notes || []).map((n) => `<p class="ccx-note">${esc(n)}</p>`).join("");

    const comingHtml = `<section class="ccx-sec"><h4>Already coming in${d.comingTo ? ` <small>for ${esc(d.comingTo)}</small>` : ""}</h4>
      <p class="muted">Booked that day, and due for something else they could have straight before or after.</p>
      ${coming.length ? coming.map((x) => card(x, "coming")).join("") : '<p class="muted">Nobody this time.</p>'}</section>`;

    const byGap = new Map();
    sugg.forEach((x) => {
      const k = Number.isInteger(x.gap) ? x.gap : -1;
      if (!byGap.has(k)) byGap.set(k, []);
      byGap.get(k).push(x);
    });
    const groups = [...byGap.entries()].map(([i, list]) => ({ g: gaps[i] || null, list }))
      .sort((a, b) => ((a.g && a.g.startMin) || 0) - ((b.g && b.g.startMin) || 0)
        || String((a.g && a.g.staff) || "").localeCompare(String((b.g && b.g.staff) || "")));
    const gapHtml = `<section class="ccx-sec"><h4>Fill a gap${d.gapTo ? ` <small>for ${esc(d.gapTo)}</small>` : ""}</h4>
      <p class="muted">Free time of ${esc(String(d.minGap || 30))} minutes or more, and who's due for something that fits it.
        Up to three people are suggested for each, so the first one to book gets it.</p>
      ${groups.length ? groups.map(({ g, list }) => `<div class="ccx-gap">
        <h5>${g ? `${esc(g.staff)} · ${esc(g.start)} to ${esc(g.end)}<small>${lenText(Number(g.len) || 0)} free</small>` : "Free time"}</h5>
        ${list.map((x) => card(x, "gap")).join("")}</div>`).join("") : '<p class="muted">No free time could be matched to anyone.</p>'}
      ${d.more ? `<p class="muted">${esc(String(d.more))} more ${d.more === 1 ? "patient is" : "patients are"} due but weren't looked at (the list is full).</p>` : ""}
    </section>`;

    const empty = gaps.filter((g) => !g.offers);
    const freeHtml = empty.length ? `<details class="ccx-free ccx-sec"><summary>Free time with nobody suggested (${empty.length})</summary>
      <ul>${empty.map((g) => `<li>${esc(g.staff)} · ${esc(g.start)} to ${esc(g.end)} (${lenText(Number(g.len) || 0)})</li>`).join("")}</ul></details>` : "";

    const countLine = Object.keys(WHY).filter((k) => counts[k]).map((k) => `${WHY[k]} ${counts[k]}`).join(" · ");
    const skipped = d.skipped || [];
    const skipHtml = countLine || skipped.length ? `<details class="ccx-skip ccx-sec"><summary>Skipped and why</summary>
      ${countLine ? `<p class="muted">${esc(countLine)}</p>` : ""}
      ${skipped.length ? `<ul>${skipped.map((s) => `<li><a href="${ptHref(s.pid)}" target="_blank">${esc(s.name || "No name")}</a>${
        s.cat ? ` · ${esc(s.cat)}` : ""} · ${esc(s.text || WHY[s.why] || "")}</li>`).join("")}</ul>` : ""}</details>` : "";

    const done = d.done || [];
    const doneHtml = done.length ? `<details class="ccx-free ccx-sec"><summary>Already contacted (${done.length})</summary>
      ${done.map((x) => card(x, x.group === "coming" ? "coming" : "gap")).join("")}</details>` : "";
    body.innerHTML = notes + comingHtml + gapHtml + doneHtml + freeHtml + skipHtml;
  }

  /* ---------- Refresh ---------- */
  async function refresh() {
    if (busy || !sel) return;
    busy = true;
    refreshBtn.disabled = true;
    refreshBtn.querySelector("span").textContent = "Working out…";
    if (!days.some((d) => d.date === sel)) body.innerHTML = '<p class="muted">Working it out and writing the call guides. This can take up to two minutes…</p>';
    try {
      const r = await callApi({ action: "concierge", op: "build", date: sel });
      if (r && r.problem) { showToast(r.problem); return; }
      await loadDays();
      if (dlg.open && !inSettings) draw();
      window.dispatchEvent(new CustomEvent("concierge:changed", { detail: { date: sel } }));   // the calendar's badges
      showToast(`${dayLabel(sel)} worked out`);
    } catch (err) {
      console.error("Concierge refresh failed:", err);
      showToast("Couldn't work it out. Try again.");
      if (dlg.open && !inSettings) draw();
    } finally {
      busy = false;
      refreshBtn.disabled = false;
      refreshBtn.querySelector("span").textContent = "Refresh";
    }
  }

  /* ---------- Settings (Admins) ---------- */
  async function openSettings() {
    inSettings = true;
    body.innerHTML = '<div class="skeleton" style="height:220px;border-radius:12px"></div>';
    const [s, st] = await Promise.all([
      getDoc(doc(db, "concierge_settings", "config")).catch(() => null),
      callApi({ action: "staffList" }).catch(() => ({ staff: [] })),
    ]);
    if (!inSettings || !dlg.open) return;
    const c = s && s.exists() ? s.data() : {};
    const staff = (st && Array.isArray(st.staff) ? st.staff : []).filter((p) => p && p.id);
    const people = (cur) => `<option value="">Nobody in particular</option>${staff.map((p) =>
      `<option value="${esc(p.id)}"${p.id === cur ? " selected" : ""}>${esc(p.name)}</option>`).join("")}`;
    const nums = (list, cur, fmt) => list.map((n) => `<option value="${n}"${n === cur ? " selected" : ""}>${fmt(n)}</option>`).join("");
    body.innerHTML = `<form class="ccx-set" novalidate>
      <h4>Concierge settings</h4>
      <label class="lh-field"><span class="lh-label">"Already coming in" is for</span>
        <select class="fb-select" name="comingTo">${people(String(c.comingTo || ""))}</select></label>
      <label class="lh-field"><span class="lh-label">"Fill a gap" is for</span>
        <select class="fb-select" name="gapTo">${people(String(c.gapTo || ""))}</select></label>
      <label class="lh-field"><span class="lh-label">Shortest free time worth filling</span>
        <select class="fb-select" name="minGap">${nums([15, 30, 45, 60, 90], Number(c.minGap) || 30, (n) => `${n} minutes`)}</select></label>
      <label class="lh-field"><span class="lh-label">Working days worked out each morning</span>
        <select class="fb-select" name="days">${nums([3, 5, 7, 10], Number(c.days) || 5, (n) => `${n} days`)}</select></label>
      <p class="muted">Changes show the next time a day is worked out: each morning, or when Refresh is pressed.</p>
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="set-cancel">Cancel</button>
        <button type="submit" class="btn-primary">Save</button>
      </div></form>`;
    const f = body.querySelector("form");
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = f.querySelector('[type="submit"]');
      btn.disabled = true;
      btn.textContent = "Saving…";
      try {
        await setDoc(doc(db, "concierge_settings", "config"), {
          comingTo: f.elements.comingTo.value, gapTo: f.elements.gapTo.value,
          minGap: Number(f.elements.minGap.value) || 30, days: Number(f.elements.days.value) || 5,
          updatedAt: serverTimestamp(), updatedByUid: (auth.currentUser && auth.currentUser.uid) || "",
        });
        showToast("Concierge settings saved");
        draw();
      } catch (err) {
        console.error("Concierge settings not saved:", err);
        const p = f.querySelector(".lh-error");
        p.textContent = err && err.code === "permission-denied"
          ? "Only Admins can change these. Check the concierge_settings Firestore rule is published." : "Couldn't save. Try again.";
        p.hidden = false;
        btn.disabled = false;
        btn.textContent = "Save";
      }
    });
  }

  async function saveLog(card, outcome, extra) {
    const btns = [...card.querySelectorAll("[data-log], [data-logsave]")];
    btns.forEach((b) => { b.disabled = true; });
    try {
      const r = await callApi({ action: "concierge", op: "log", date: sel, pid: card.dataset.pid, catId: card.dataset.cat, outcome, ...extra });
      if (r && r.problem) { showToast(r.problem); return; }
      const d = days.find((x) => x.date === sel);
      if (d && r && r.log) { d.log = d.log || {}; d.log[`${card.dataset.pid}|${card.dataset.cat}`] = r.log; }
      const top = body.scrollTop;
      draw();
      body.scrollTop = top;
      showToast(OUT_DONE[outcome] || "Logged");
      window.dispatchEvent(new CustomEvent("concierge:changed", { detail: { date: sel } }));
    } catch (err) {
      console.error("Concierge log failed:", err);
      showToast("Couldn't save. Try again.");
    } finally {
      btns.forEach((b) => { if (b.isConnected) b.disabled = false; });
    }
  }
  dlg.addEventListener("change", (e) => {
    const sel2 = e.target.closest('[data-f="reason"]');
    if (!sel2) return;
    const r = REASONS.find(([name]) => name === sel2.value);
    const until = sel2.closest(".ccx-form").querySelector('[data-f="until"]');
    if (r && until) until.value = plusDays(r[1]);
  });

  // Opened from a calendar badge: that patient's card, with the call guide open
  function showFocus() {
    if (!focus || sel !== dateKey) return;
    const el = [...body.querySelectorAll(".ccx-card[data-pid]")].find((c) => c.dataset.pid === focus);
    const box = el && el.closest("details.ccx-free");
    if (box) box.open = true;   // already contacted: open that list first
    if (!el) return;
    el.classList.add("is-focus");
    const g = el.querySelector("details.ccx-guide");
    if (g) g.open = true;
    el.scrollIntoView({ block: "center" });
  }

  /* ---------- Events ---------- */
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) { dlg.close(); return; }
    const day = e.target.closest("[data-day]");
    if (day) { sel = day.dataset.day; draw(); return; }
    const lb = e.target.closest("[data-log]");
    if (lb) {
      const card = lb.closest(".ccx-card");
      const out = lb.dataset.log;
      if (out === "spoke" || out === "not_now") {
        const f = card.querySelector(".ccx-form");
        f.innerHTML = formHtml(out);
        f.hidden = false;
        const first = f.querySelector("input, select");
        if (first) first.focus();
      } else {
        saveLog(card, out, {});
      }
      return;
    }
    const ls = e.target.closest("[data-logsave]");
    if (ls) {
      const card = ls.closest(".ccx-card");
      const f = card.querySelector(".ccx-form");
      const val = (n) => { const el = f.querySelector(`[data-f="${n}"]`); return el ? el.value.trim() : ""; };
      if (ls.dataset.logsave === "not_now" && !val("until")) { showToast("Choose when to suggest them again."); return; }
      saveLog(card, ls.dataset.logsave, { note: val("note"), reason: val("reason"), until: val("until") });
      return;
    }
    if (e.target.closest("[data-logcancel]")) {
      const f = e.target.closest(".ccx-form");
      f.hidden = true;
      f.innerHTML = "";
      return;
    }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "close") dlg.close();
    else if (a.dataset.act === "refresh") refresh();
    else if (a.dataset.act === "settings") openSettings();
    else if (a.dataset.act === "set-cancel") draw();
  });
  dlg.addEventListener("close", () => dlg.remove());

  loadDays()
    .then(() => { if (dlg.open) { draw(); showFocus(); } })
    .catch((err) => {
      console.error("Concierge not loaded:", err);
      body.innerHTML = `<div class="ccx-empty"><strong>Couldn't load the concierge</strong><p class="muted">${err && err.code === "permission-denied"
        ? "The concierge_days Firestore rule hasn't been published yet." : "Check your connection and try again."}</p></div>`;
    });
}
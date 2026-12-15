// My dashboard → Start & end of day (Admins only): today at a glance, and the full report at #/home/days
import { listKitDays } from "./inventory-api.js";
import { MOODS } from "./end-of-day-api.js";
import { isAdmin } from "./perms.js";
import { mountDayReport } from "./reports.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const timeOf = (d) => (d ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "");
const face = (v) => { const m = MOODS.find(([n]) => n === Math.round(v)); return m ? m[1] : ""; };
const off = (n) => Math.abs(Number(n) || 0) > 0.001;

/* ---------- The full report page ---------- */

export function mountStaffDays(container) {
  const root = document.createElement("section");
  root.className = "page wide";
  container.replaceChildren(root);
  if (!isAdmin()) {
    root.innerHTML = '<div class="state"><strong>Admins only</strong>Start and End of Day reports are for Admins.</div>';
    return;
  }
  root.innerHTML = `
    <a class="back-link" href="#/home">← My dashboard</a>
    <div class="fb-head">
      <div><h2>Start &amp; end of day</h2>
        <p class="muted">Each person's Start of Day kit count, End of Day count and answers.
          An overnight kit difference opens an investigation automatically.</p></div>
      <div class="fb-head-actions"><a class="btn-ghost" href="#/tasks/end-of-day">Edit End of day questions</a></div>
    </div>
    <div data-role="body"></div>`;
  mountDayReport(root.querySelector('[data-role="body"]'));
}

/* ---------- Today at a glance (a card on My dashboard) ---------- */

const pad = (n) => String(n).padStart(2, "0");
const keyOf = (d) => (d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : "");
const fmt = (n) => String(+Number(n || 0).toFixed(1));
const SEO_REVIEW = (key) => `#/seo/tasks/review/${encodeURIComponent(key)}`;   // the same page as the Admin email's link
const seoAnswer = (e) => (e && Array.isArray(e.answers) ? e.answers.find((a) => a.id === "q_seo" && String(a.text || "").trim()) : null);

export async function renderDayCard(host) {
  if (!host) return;
  if (!isAdmin()) { host.remove(); return; }
  host.innerHTML = `<div class="md-card-head"><h3>Start &amp; end of day</h3><a class="md-link" href="#/home/days">Full report →</a></div>
    <div class="skeleton" style="height:90px;border-radius:10px"></div>`;
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(today.getDate() + 1);
    const days = await listKitDays(today, tomorrow);
    if (!host.isConnected) return;

    const rows = days.map((d) => {
      const s = d.start, e = d.end;
      const items = [...((s && !s.notInjecting && s.items) || []), ...((e && e.items) || [])];
      const overnight = ((s && s.items) || []).some((it) => it.overnight && it.overnight.compared && off(it.overnight.gap));
      const diff = items.some((it) => off(it.variance));
      const unknown = ((s && s.items) || []).some((it) => Array.isArray(it.unknown) && it.unknown.length);
      const moodA = e ? e.answers.find((a) => a.type === "mood" && Number(a.value)) : null;
      const kit = s && s.notInjecting ? ["info", "Not injecting"]
        : overnight ? ["bad", "Overnight difference"]
        : diff || unknown ? ["warn", "Kit difference"]
        : items.length ? ["ok", "Kit matched"] : null;
      return { d, name: d.staffName || "—", start: s ? s.at : null, end: e ? e.at : null, mood: moodA ? Number(moodA.value) : null,
        kit, overnight, seo: !!seoAnswer(e) };
    }).sort((a, b) => Number(b.overnight) - Number(a.overnight) || a.name.localeCompare(b.name, "en-AU"));

    const moods = rows.map((r) => r.mood).filter((m) => m !== null);
    const avg = moods.length ? moods.reduce((a, n) => a + n, 0) / moods.length : null;
    const nOvernight = rows.filter((r) => r.overnight).length;

    host.innerHTML = `
      <div class="md-card-head"><h3>Start &amp; end of day</h3><a class="md-link" href="#/home/days">Full report →</a></div>
      ${rows.length ? `
        <div class="md-stats">
          <div><strong>${rows.filter((r) => r.start).length}</strong><span>Started</span></div>
          <div><strong>${rows.filter((r) => r.end).length}</strong><span>Ended</span></div>
          <div><strong>${avg === null ? "—" : `${face(avg)} ${avg.toFixed(1)}`}</strong><span>How the day went</span></div>
          <div><strong class="${nOvernight ? "rp-neg" : ""}">${nOvernight}</strong><span>Overnight differences</span></div>
        </div>
        <div class="rp-scroll"><table class="inv-table sd-table">
          <thead><tr><th>Staff</th><th>Started</th><th>Ended</th><th>Day</th><th>Kit</th><th></th></tr></thead>
          <tbody>${rows.map((r, i) => `<tr>
            <td><button type="button" class="rc-link" data-day-i="${i}"><strong>${esc(r.name)}</strong></button>
              ${r.seo ? '<span class="inv-flag is-info" title="Answered about their SEO tasks">SEO</span>' : ""}</td>
            <td>${esc(timeOf(r.start) || "—")}</td>
            <td>${r.end ? esc(timeOf(r.end)) : '<span class="muted">Not yet</span>'}</td>
            <td class="rp-mood">${r.mood !== null ? `<span title="${r.mood} of 5">${face(r.mood)}</span>` : ""}</td>
            <td>${r.kit ? `<span class="inv-flag is-${r.kit[0]}">${esc(r.kit[1])}</span>` : "—"}</td>
            <td><button type="button" class="lh-btn is-quiet" data-day-i="${i}">View</button></td></tr>`).join("")}</tbody>
        </table></div>`
        : '<p class="tb-none">Nobody has logged a Start or End of Day yet today.</p>'}`;

    if (!host.dataset.sdBound) {
      host.dataset.sdBound = "1";
      host.addEventListener("click", (ev) => {
        const b = ev.target.closest("[data-day-i]");
        const r = b && host._sdRows ? host._sdRows[Number(b.dataset.dayI)] : null;
        if (r) openDayDetail(r.d);
      });
    }
    host._sdRows = rows;
  } catch (err) {
    console.error("Start & end of day card failed:", err);
    if (host.isConnected) host.innerHTML = `<div class="md-card-head"><h3>Start &amp; end of day</h3></div>
      <p class="tb-none tb-bad">${err && err.code === "permission-denied"
        ? "Blocked. Check the inv_kitdays Firestore rule has been published." : "Couldn't load today's days."}</p>`;
  }
}

/* ---------- One person's whole day ---------- */

function openDayDetail(d) {
  const s = d.start || null, e = d.end || null;
  const when = (e && e.at) || (s && s.at) || new Date();
  const key = d.dateKey || keyOf(when instanceof Date ? when : new Date(when));
  const dateText = (when instanceof Date ? when : new Date(when))
    .toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" });

  // Answers, in full. The SEO tasks answer gets one line per task and a link to the comparison.
  const answers = (e && Array.isArray(e.answers) ? e.answers : []).filter((a) => String(a.text || "").trim());
  const answerHtml = (a) => {
    if (a.id !== "q_seo") return `<dt>${esc(a.label)}</dt><dd style="white-space:pre-wrap">${esc(a.text)}</dd>`;
    const lines = String(a.text).split("\n").map((x) => x.trim()).filter(Boolean);
    return `<dt>${esc(a.label)}</dt><dd><ul class="eod-facts">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
      <a class="md-link" href="${SEO_REVIEW(key)}" data-close>Compare with the SEO board →</a></dd>`;
  };

  // Kit: start count, used in treatment records, end count, difference (one row per product)
  const by = new Map();
  const put = (it, f) => {
    const id = it.productId || it.productName || "?";
    const x = by.get(id) || { name: it.productName || "", unit: it.doseUnit || "", start: null, used: null, end: null, diff: 0, overnight: null };
    if (!x.name && it.productName) x.name = it.productName;
    if (!x.unit && it.doseUnit) x.unit = it.doseUnit;
    if (f === "start") {
      x.start = it.counted;
      if (it.overnight && it.overnight.compared && off(it.overnight.gap)) x.overnight = Number(it.overnight.gap);
    } else {
      x.end = it.counted;
      x.used = it.usedToday;
      if (off(it.variance)) x.diff = Number(it.variance);
    }
    by.set(id, x);
  };
  if (s && !s.notInjecting) (s.items || []).forEach((it) => put(it, "start"));
  if (e) (e.items || []).forEach((it) => put(it, "end"));
  const num = (v, unit) => (v === null || v === undefined || v === "" ? "—" : `${fmt(v)}${unit ? ` ${esc(unit)}` : ""}`);
  const kitRows = [...by.values()];
  const kitHtml = s && s.notInjecting ? '<p class="muted">Not injecting today.</p>'
    : kitRows.length ? `<div class="rp-scroll"><table class="inv-table">
        <thead><tr><th>Product</th><th>Start</th><th>Used</th><th>End</th><th>Difference</th></tr></thead>
        <tbody>${kitRows.map((x) => `<tr><td>${esc(x.name || "Product")}</td>
          <td>${num(x.start, x.unit)}${x.overnight !== null ? ` <span class="inv-flag is-bad" title="Compared with last night's count">Overnight ${x.overnight > 0 ? "+" : ""}${fmt(x.overnight)}</span>` : ""}</td>
          <td>${num(x.used, x.unit)}</td><td>${num(x.end, x.unit)}</td>
          <td>${x.diff ? `<span class="inv-flag is-warn">${x.diff > 0 ? "+" : ""}${fmt(x.diff)}</span>` : x.end !== null ? "✓" : "—"}</td></tr>`).join("")}</tbody>
      </table></div>`
    : "";

  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog th-dialog";
  dlg.innerHTML = `<div class="lh-form">
    <div class="lh-dialog-head"><h3>${esc(d.staffName || "Staff")}</h3>
      <p>${esc(dateText)} · ${s ? `Started ${esc(timeOf(s.at))}` : "No Start of Day"} · ${e ? `Ended ${esc(timeOf(e.at))}` : "Hasn't ended their day yet"}</p></div>
    ${kitHtml ? `<section class="eod-sec"><h4>Kit</h4>${kitHtml}</section>` : ""}
    <section class="eod-sec"><h4>End of Day answers</h4>${answers.length
      ? `<dl class="eod-answers">${answers.map(answerHtml).join("")}</dl>`
      : `<p class="muted">${e ? "No answers given." : "Nothing yet. They haven't ended their day."}</p>`}</section>
    <div class="lh-actions"><button type="button" class="lh-btn" data-close>Close</button></div></div>`;
  dlg.addEventListener("click", (ev) => { if (ev.target.closest("[data-close]")) dlg.close(); });
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
}
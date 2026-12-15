// SEO end of day: what each SEO team member said, next to what the Tasks board shows. Admins only.
// mountSeoEodReview(element, { day }) — put it in SEO → Tasks → Review, or on My dashboard.
import { callApi } from "./appointments.js";
import { escapeHtml, showToast } from "./utils.js";

const esc = (s) => escapeHtml(String(s ?? ""));
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (k, n) => { const [y, m, d] = k.split("-").map(Number); return keyOf(new Date(y, m - 1, d + n)); };
const longDay = (k) => { const [y, m, d] = k.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-AU", { weekday: "long", day: "numeric", month: "long" }); };
const timeOf = (iso) => { const t = Date.parse(iso || "");
  return t ? new Date(t).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : ""; };

export function mountSeoEodReview(container, { day = "" } = {}) {
  const root = document.createElement("div");
  root.className = "sev";
  container.replaceChildren(root);
  let cur = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : keyOf(new Date());
  let data = null;
  let gen = 0;

  const chip = (p) => p.saved ? `<span class="sev-chip is-ok">Ended ${esc(timeOf(p.endedAt || p.at))}</span>`
    : p.endedAt ? `<span class="sev-chip is-warn">Ended ${esc(timeOf(p.endedAt))}, SEO answers didn't arrive</span>`
    : p.startedAt ? '<span class="sev-chip is-warn">Didn\'t end their day</span>' : '<span class="sev-chip">Didn\'t start their day</span>';

  function personHtml(p) {
    const r = p.report || {}, c = r.counts || {};
    const sum = [c.flags ? `<b class="sev-n is-flag">${c.flags} to check</b>` : "", c.warns ? `<b class="sev-n is-warn">${c.warns} to look at</b>` : "",
      `${c.saidDone || 0} said done · ${c.doneToday || 0} marked done on the board`].filter(Boolean).join(" · ");
    const rows = (r.rows || []).map((x) => `<tr class="is-${esc(x.tone)}">
      <td><b>${esc(x.title)}</b><small>${esc(x.when)}</small></td>
      <td>${esc(x.saidText || (p.saved ? "Not answered" : "—"))}${x.note ? `<small>“${esc(x.note)}”</small>` : ""}</td>
      <td>${esc(x.board)}</td><td><span class="sev-v">${esc(x.verdict)}</span></td></tr>`).join("");
    const rev = p.reviewed
      ? `<p class="sev-rev">Reviewed by ${esc(p.reviewed.by)} at ${esc(timeOf(p.reviewed.at))}${p.reviewed.note ? `: “${esc(p.reviewed.note)}”` : ""}
         <button type="button" class="rc-link" data-act="unreview">Undo</button></p>`
      : `<div class="sev-revbox"><input class="fe-input" data-role="note" maxlength="500" placeholder="Note (optional), e.g. spoke to them about the overdue tasks" />
         <button type="button" class="lh-btn is-primary" data-act="review">Mark reviewed</button></div>`;
    return `<section class="sev-card${p.reviewed ? " is-done" : ""}" data-uid="${esc(p.uid)}">
      <header><b>${esc(p.name)}</b>${chip(p)}<span class="sev-sum">${sum}</span></header>
      ${rows ? `<div class="sev-scroll"><table class="sev-tbl"><tr><th>Task</th><th>They said</th><th>On the board today</th><th>Check</th></tr>${rows}</table></div>`
        : '<p class="muted">No SEO tasks were due, and none were worked on.</p>'}
      ${r.extra ? `<p class="sev-extra"><small>Anything else they did on SEO</small>${esc(r.extra)}</p>` : ""}
      ${(r.site || []).length ? `<p class="sev-extra"><small>Website changes</small>${r.site.map((s) => `${esc(timeOf(s.at))} · ${esc(s.what)}`).join("<br>")}</p>` : ""}
      ${rev}</section>`;
  }

  function draw() {
    const people = (data && data.people) || [];
    root.innerHTML = `<div class="sev-head">
        <button type="button" class="lh-btn is-quiet" data-act="prev" aria-label="Day before">‹</button>
        <h3>${esc(longDay(cur))}</h3>
        <button type="button" class="lh-btn is-quiet" data-act="next" aria-label="Day after"${data && cur >= data.today ? " disabled" : ""}>›</button>
        ${data && cur !== data.today ? '<button type="button" class="lh-btn is-quiet" data-act="today">Today</button>' : ""}
      </div>
      ${!data ? '<div class="skeleton" style="height:180px;border-radius:12px"></div>'
        : people.length ? people.map(personHtml).join("") : '<p class="muted">Nobody in the SEO team had tasks or SEO activity this day.</p>'}`;
  }

  async function load() {
    const g = ++gen;
    data = null;
    draw();
    try {
      const r = await callApi({ action: "seoEod", op: "day", day: cur });
      if (g !== gen) return;
      if (r.problem) { root.innerHTML = `<p class="lh-error">${esc(r.problem)}</p>`; return; }
      data = r;
      draw();
    } catch (err) {
      if (g === gen) root.innerHTML = '<p class="lh-error">Couldn\'t load the SEO day. Check your connection and try again.</p>';
    }
  }

  root.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || b.disabled) return;
    const act = b.dataset.act;
    if (act === "prev") { cur = addDays(cur, -1); load(); return; }
    if (act === "next") { cur = addDays(cur, 1); load(); return; }
    if (act === "today") { cur = data.today; load(); return; }
    const card = b.closest("[data-uid]");
    if (!card) return;
    b.disabled = true;
    try {
      const r = await callApi({ action: "seoEod", op: "review", uid: card.dataset.uid, day: cur, clear: act === "unreview",
        note: card.querySelector('[data-role="note"]')?.value || "" });
      if (r.problem) throw new Error(r.problem);
      const p = data.people.find((x) => x.uid === card.dataset.uid);
      if (p) p.reviewed = r.reviewed || null;
      draw();
    } catch (err) {
      showToast(err.message || "Couldn't save. Try again.");
      b.disabled = false;
    }
  });

  load();
}
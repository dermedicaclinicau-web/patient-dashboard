// My dashboard → Treatment records: what was saved on a day, and drafts still waiting to be finished.
// Filter by mine or everyone's, the kind of form, the day, and a search. The filters are kept on this device, per person.
// It updates by itself when a form or draft is saved in another tab.
import { db, auth } from "./firebase-config.js";
import { collection, query, where, getDocs, Timestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { listDrafts, deleteDraft, announceDraft, draftWhen, draftHref, DRAFT_REMIND_DAYS } from "./record-drafts.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const enc = encodeURIComponent;
const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  draft: ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  tick: ic('<polyline points="20 6 9 17 4 12"/>'),
  trash: ic('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
};
const KINDS = [["treatment", "Treatment"], ["consent", "Consent"], ["prescription", "Prescriptions"], ["other", "Other forms"], ["all", "All"]];
const KIND_LABEL = { treatment: "Treatment record", consent: "Consent", prescription: "Prescription", other: "Form" };
const kindOf = (c) => (["treatment", "consent", "prescription"].includes(c) ? c : "other");
const PAGE = 30;
const LOADING = '<div class="mv-loading"><span class="mv-spin" aria-hidden="true"></span>Loading…</div>';
const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const keyDate = (k) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const keyText = (k) => { const d = keyDate(k); return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short" }) : ""; };
const timeText = (d) => (d ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "");
const toDate = (v) => (v && typeof v.toDate === "function" ? v.toDate() : v ? new Date(v) : null);

// The filters, kept per person on this device
const PREF = (uid) => `dm.dash.txrec.${uid || "x"}`;
const DEFAULTS = { tab: "drafts", scope: "mine", kind: "treatment" };
function readPrefs(uid) {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(PREF(uid)) || "{}")) }; } catch { return { ...DEFAULTS }; }
}
function savePrefs(uid, p) { try { localStorage.setItem(PREF(uid), JSON.stringify(p)); } catch { /* private mode */ } }

// Forms saved on one day (by when they were saved), newest first. Deleted ones are left out.
async function savedOn(key) {
  const start = keyDate(key);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const snap = await getDocs(query(collection(db, "form_submissions"),
    where("createdAt", ">=", Timestamp.fromDate(start)), where("createdAt", "<", Timestamp.fromDate(end))));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return {
      id: d.id, templateName: String(x.templateName || "Form"), category: String(x.category || ""),
      patientId: String(x.patientId || ""), patientName: String(x.patientName || ""),
      by: String(x.createdBy || ""), byUid: String(x.createdByUid || ""),
      at: toDate(x.createdAt), recordDate: String(x.recordDate || ""),
      edited: Number(x.editCount) > 0, deleted: x.deleted === true,
    };
  }).filter((s) => !s.deleted).sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0));
}

// onCount(n): my drafts, for the badge on the card's header
export function mountTxRecords(host, { onCount = () => {} } = {}) {
  const me = () => (auth.currentUser && auth.currentUser.uid) || "";
  let prefs = readPrefs(me());
  let day = dayKey(new Date());
  let q = "";
  let shown = PAGE;
  let drafts;   // undefined: loading · null: couldn't load
  let saved;
  let loadedAt = 0, seq = 0, daySeq = 0;

  const isMineDraft = (d) => d.createdByUid === me() || d.updatedByUid === me();
  const isMineSaved = (s) => s.byUid === me();
  const isOld = (d) => !!d.updatedAt && Date.now() - d.updatedAt.getTime() >= DRAFT_REMIND_DAYS * 864e5;
  const scoped = (list, mine) => (prefs.scope === "mine" ? list.filter(mine) : list);
  const ofKind = (list, k = prefs.kind) => (k === "all" ? list : list.filter((x) => kindOf(x.category) === k));
  const hit = (x) => !q.trim() || [x.templateName, x.patientName, x.by, x.createdBy, x.updatedBy]
    .join(" ").toLowerCase().includes(q.trim().toLowerCase());
  const setPrefs = (p) => { prefs = { ...prefs, ...p }; savePrefs(me(), prefs); };

  const todayKey = () => dayKey(new Date());
  const yKey = () => { const d = new Date(); d.setDate(d.getDate() - 1); return dayKey(d); };
  const dayWord = () => (day === todayKey() ? "today" : day === yKey() ? "yesterday" : `on ${keyText(day)}`);
  const ptLink = (x) => (!x.patientName ? "" : x.patientId
    ? `<a href="#/patient/${enc(x.patientId)}">${esc(x.patientName)}</a>` : `<span>${esc(x.patientName)}</span>`);

  function draftRow(d) {
    const days = d.updatedAt ? Math.floor((Date.now() - d.updatedAt.getTime()) / 864e5) : 0;
    const old = isOld(d);
    const p = d.progress && d.progress.need ? d.progress : null;
    const pct = p ? Math.round(Math.min(1, p.done / p.need) * 100) : 0;
    const who = d.updatedBy || d.createdBy;
    return `<li class="tr-row is-draft${old ? " is-old" : ""}">
      <span class="tr-ic" aria-hidden="true">${I.draft}</span>
      <div class="tr-main">
        <div class="tr-top"><strong>${esc(d.templateName)}</strong>${ptLink(d)}</div>
        <div class="tr-meta">
          ${p ? `<span class="tr-prog" title="${p.done} of ${p.need} required answered"><i style="width:${pct}%"></i></span>
            <span>${p.done >= p.need ? "All required answered" : `${p.done} of ${p.need} required`}</span>` : ""}
          ${d.updatedAt ? `<span>Saved ${esc(draftWhen(d.updatedAt))}${who ? ` by ${esc(d.updatedByUid === me() ? "you" : who)}` : ""}</span>` : ""}
          ${old ? `<span class="tr-age">Waiting ${days} days</span>` : ""}
          ${prefs.kind === "all" ? `<span class="tr-tag">${esc(KIND_LABEL[kindOf(d.category)])}</span>` : ""}
        </div>
      </div>
      <div class="tr-acts">
        <a class="lh-btn is-primary" href="${draftHref(d.patientId, d)}" target="_blank" rel="noopener">Continue</a>
        <button type="button" class="lh-btn is-quiet tr-del" data-tr-del="${esc(d.id)}" title="Discard this draft" aria-label="Discard this draft">${I.trash}</button>
      </div></li>`;
  }

  function savedRow(s) {
    return `<li class="tr-row is-done">
      <span class="tr-ic" aria-hidden="true">${I.tick}</span>
      <div class="tr-main">
        <div class="tr-top"><strong>${esc(s.templateName)}</strong>${ptLink(s)}</div>
        <div class="tr-meta">
          <span>${esc(timeText(s.at))}</span>
          ${s.by ? `<span>by ${esc(isMineSaved(s) ? "you" : s.by)}</span>` : ""}
          ${s.recordDate && s.recordDate !== day ? `<span class="tr-tag">Record date ${esc(keyText(s.recordDate))}</span>` : ""}
          ${s.edited ? '<span class="tr-tag">Edited</span>' : ""}
          ${prefs.kind === "all" ? `<span class="tr-tag">${esc(KIND_LABEL[kindOf(s.category)])}</span>` : ""}
        </div>
      </div>
      <div class="tr-acts"><a class="lh-btn" href="#/form-record/${enc(s.id)}" target="_blank" rel="noopener">View</a></div></li>`;
  }

  const rows = (list, fn) => `<ul class="tr-list">${list.slice(0, shown).map(fn).join("")}</ul>${list.length > shown
    ? `<button type="button" class="lh-btn is-quiet md-tmore" data-tr-more>Show ${Math.min(PAGE, list.length - shown)} more</button>` : ""}`;

  function listHtml() {
    if (prefs.tab === "drafts") {
      if (drafts === undefined) return LOADING;
      if (drafts === null) return '<p class="tr-empty tb-bad">Couldn\'t load the drafts. Check the form_drafts Firestore rule has been published, then press Refresh.</p>';
      const list = ofKind(scoped(drafts, isMineDraft)).filter(hit);
      if (!list.length) return `<p class="tr-empty">${q.trim() ? "Nothing matches that search."
        : prefs.scope === "mine" ? "No drafts waiting for you. 👍" : "No drafts waiting. 👍"}</p>`;
      return rows(list, draftRow);
    }
    if (saved === undefined) return LOADING;
    if (saved === null) return '<p class="tr-empty tb-bad">Couldn\'t load the saved records. Press Refresh to try again.</p>';
    const list = ofKind(scoped(saved, isMineSaved)).filter(hit);
    if (!list.length) return `<p class="tr-empty">${q.trim() ? "Nothing matches that search."
      : `Nothing saved ${dayWord()}${prefs.scope === "mine" ? " by you" : ""}.`}</p>`;
    return rows(list, savedRow);
  }

  function draw() {
    onCount(drafts ? drafts.filter(isMineDraft).length : 0);
    const tab = prefs.tab;
    const dBase = drafts ? scoped(drafts, isMineDraft) : [];
    const sBase = saved ? scoped(saved, isMineSaved) : [];
    const dList = ofKind(dBase);
    const oldN = dList.filter(isOld).length;
    const sList = ofKind(sBase);
    const base = tab === "drafts" ? dBase : sBase;
    const stat = (k, cls, n, label, sub, late = false) => `<button type="button" class="tr-stat ${cls}${tab === k ? " is-on" : ""}"
        data-tr-tab="${k}" aria-pressed="${tab === k}">
      <strong>${n}</strong><span>${esc(label)}</span><small${late ? ' class="is-late"' : ""}>${esc(sub)}</small></button>`;
    host.innerHTML = `
      <div class="tr-sum">
        ${stat("drafts", "is-drafts", drafts ? dList.length : "…", dList.length === 1 ? "Draft waiting" : "Drafts waiting",
          !drafts ? "Loading…" : oldN ? `${oldN} waiting ${DRAFT_REMIND_DAYS}+ days` : dList.length ? "Continue to finish them" : "All finished", oldN > 0)}
        ${stat("done", "is-done", saved ? sList.length : "…", `Saved ${dayWord()}`,
          !saved ? "Loading…" : sList.length ? `Last at ${timeText(sList[0].at)}` : "None yet")}
      </div>
      <div class="tr-bar">
        <div class="md-dt-seg" role="group" aria-label="Whose">
          <button type="button" data-tr-scope="mine" aria-pressed="${prefs.scope === "mine"}">Mine</button>
          <button type="button" data-tr-scope="all" aria-pressed="${prefs.scope === "all"}">Everyone</button></div>
        <div class="tr-kinds" role="group" aria-label="Kind of form">${KINDS.map(([k, l]) =>
          `<button type="button" class="tr-chip" data-tr-kind="${k}" aria-pressed="${prefs.kind === k}">${esc(l)}<em>${ofKind(base, k).length}</em></button>`).join("")}</div>
        ${tab === "done" ? `<div class="md-dt-seg" role="group" aria-label="Which day">
            <button type="button" data-tr-day="${todayKey()}" aria-pressed="${day === todayKey()}">Today</button>
            <button type="button" data-tr-day="${yKey()}" aria-pressed="${day === yKey()}">Yesterday</button></div>
          <input type="date" class="fe-input tr-day" data-tr-date value="${day}" max="${todayKey()}" aria-label="Choose a day" />` : ""}
        <input type="search" class="fe-input tr-q" data-tr-q value="${esc(q)}" placeholder="Search a patient, form or staff member" aria-label="Search" />
      </div>
      <div data-role="tr-list">${listHtml()}</div>
      <p class="tr-foot">${tab === "drafts" ? "Longest waiting first." : "Newest first."}${
        loadedAt ? ` Updated ${esc(timeText(new Date(loadedAt)))}.` : ""}
        <button type="button" data-tr-refresh>Refresh</button></p>`;
  }
  // Search and Show more: only the list, so the search box keeps its place
  function drawList() {
    const el = host.querySelector('[data-role="tr-list"]');
    if (el) el.innerHTML = listHtml();
  }

  async function load() {
    const n = ++seq;
    const want = day;
    const [d, s] = await Promise.allSettled([listDrafts(), savedOn(want)]);
    if (n !== seq || !host.isConnected) return;
    drafts = d.status === "fulfilled" ? d.value : null;
    if (want === day) saved = s.status === "fulfilled" ? s.value : null;
    if (d.status === "rejected") console.warn("Drafts not loaded:", d.reason);
    if (s.status === "rejected") console.warn("Saved records not loaded:", s.reason);
    loadedAt = Date.now();
    draw();
  }
  async function loadDay(k) {
    day = k;
    saved = undefined;
    shown = PAGE;
    draw();
    const n = ++daySeq;
    try {
      const list = await savedOn(k);
      if (n === daySeq && day === k && host.isConnected) { saved = list; draw(); }
    } catch (err) {
      console.warn("Saved records not loaded:", err);
      if (n === daySeq && day === k && host.isConnected) { saved = null; draw(); }
    }
  }

  async function discard(btn) {
    const d = (drafts || []).find((x) => x.id === btn.dataset.trDel);
    if (!d) return;
    const ok = await confirmDialog({
      title: "Discard this draft?",
      message: `${d.templateName} for ${d.patientName || "the patient"}: the answers typed so far are removed. `
        + "Nothing was added to the record or taken off stock, so nothing else changes. This can't be undone.",
      confirmLabel: "Discard draft", tone: "danger",
    });
    if (!ok || !host.isConnected) return;
    btn.disabled = true;
    try {
      await deleteDraft(d.id);
      announceDraft(d.patientId, d.id);
      drafts = (drafts || []).filter((x) => x.id !== d.id);
      draw();
      showToast("Draft discarded");
    } catch (err) {
      console.error("Draft not discarded:", err);
      btn.disabled = false;
      showToast(err.code === "permission-denied"
        ? "Couldn't discard it. Check the Firestore rule for form_drafts has been published."
        : "Couldn't discard the draft. Try again.");
    }
  }

  host.addEventListener("click", (e) => {
    const t = e.target;
    const tb = t.closest("[data-tr-tab]");
    if (tb) { setPrefs({ tab: tb.dataset.trTab }); shown = PAGE; draw(); return; }
    const sc = t.closest("[data-tr-scope]");
    if (sc) { setPrefs({ scope: sc.dataset.trScope }); shown = PAGE; draw(); return; }
    const kd = t.closest("[data-tr-kind]");
    if (kd) { setPrefs({ kind: kd.dataset.trKind }); shown = PAGE; draw(); return; }
    const dy = t.closest("[data-tr-day]");
    if (dy) { if (dy.dataset.trDay !== day) loadDay(dy.dataset.trDay); return; }
    if (t.closest("[data-tr-more]")) { shown += PAGE; drawList(); return; }
    if (t.closest("[data-tr-refresh]")) { load(); return; }
    const del = t.closest("[data-tr-del]");
    if (del) discard(del);
  });
  host.addEventListener("change", (e) => {
    const v = e.target.matches("[data-tr-date]") ? e.target.value : "";
    if (v && keyDate(v) && v <= todayKey() && v !== day) loadDay(v);
  });
  host.addEventListener("input", (e) => {
    if (!e.target.matches("[data-tr-q]")) return;
    q = e.target.value;
    shown = PAGE;
    drawList();
  });

  // A form or draft saved in another tab, or coming back to this tab after a while: read again
  let bc = null, timer = 0;
  const soon = () => { clearTimeout(timer); timer = setTimeout(() => { if (host.isConnected) load(); else stop(); }, 800); };
  try {
    bc = new BroadcastChannel("dm-forms");
    bc.onmessage = (e) => {
      if (!host.isConnected) { stop(); return; }
      if (e.data && (e.data.type === "form-saved" || e.data.type === "draft-saved")) soon();
    };
  } catch { bc = null; }
  const onVis = () => {
    if (!host.isConnected) { stop(); return; }
    if (document.visibilityState === "visible" && Date.now() - loadedAt > 60000) load();
  };
  document.addEventListener("visibilitychange", onVis);
  function stop() {
    clearTimeout(timer);
    if (bc) { bc.close(); bc = null; }
    document.removeEventListener("visibilitychange", onVis);
  }

  draw();
  load();
  return {
    reload: () => load(),
    // From Needs you now: my drafts, every kind of form
    show: (tab, scope) => {
      setPrefs({ tab, ...(scope ? { scope } : {}), ...(tab === "drafts" ? { kind: "all" } : {}) });
      shown = PAGE;
      draw();
    },
  };
}
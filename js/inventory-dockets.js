// Inventory → Dockets: delivery dockets the Scan Inbox has kept (any scan kind with "Show in Inventory" on).
// Read only. Sorting happens in the Scan Inbox; the files stay in Google Drive → Other scans → [kind].
// Apps Script: action "scanInbox", ops "dockets", "docketFile" and "docketThumbs" (ScanInbox.gs).
import { callApi } from "./appointments.js";
import { listPos } from "./inventory-api.js";
import { can } from "./perms.js";
import { showToast } from "./utils.js";
import { rankPos, poSupplier, linkDocketPo, deleteDocketScan, restoreDocketScan } from "./scanner-api.js";
import { db } from "./firebase-config.js";
import { collection, getDocs, query, where } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const api = (op, body = {}) => callApi({ action: "scanInbox", op, ...body });
const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const keyDate = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const niceDate = (k) => (KEY_RE.test(k || "") ? keyDate(k).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "");
const monthName = (m) => { const [y, mo] = m.split("-").map(Number); return new Date(y, mo - 1, 1).toLocaleDateString("en-AU", { month: "long", year: "numeric" }); };
const dayOf = (d) => (KEY_RE.test(d.date) ? d.date : d.createdKey || "");   // the date on the docket, else the day it was scanned
const keptText = (d) => (!d.keptBy ? "" : d.keptBy === "Scan Inbox" ? "kept by itself" : `kept by ${d.keptBy}`);
const SEARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
// Delivery dockets saved by the Scanner (Firestore "scans", kind "docket"): every past one, and each new one once it's saved
const SCAN_KIND = { id: "scanner", name: "Scanned in the portal" };
// A scanned docket's status: [label, tone, filter group]. Drive dockets have none.
function docketState(d, poById) {
  if (d.src !== "scan") return null;
  if (d.status === "deleted") return ["Deleted", "muted", "deleted"];
  if (d.status === "received") return ["Received", "ok", "done"];
  if (d.status === "transferred") return ["Moved to the Shelf", "ok", "done"];
  const po = d.poId ? poById.get(d.poId) : null;
  if (po && po.status === "received") return ["Order received", "muted", "done"];
  if (po && po.status === "cancelled") return ["Order cancelled", "muted", "done"];
  if (d.status === "linked") return ["Waiting to be received", "warn", "wait"];
  return ["Waiting: no order linked", "warn", "wait"];
}
async function scanDockets() {
  const snap = await getDocs(query(collection(db, "scans"), where("kind", "==", "docket")));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).map((s) => {
    const moved = s.status === "transferred";
    const lines = (Array.isArray(s.lines) ? s.lines : []).filter((l) => !l.skip).map((l) => ({
      productId: String(l.productId || ""),
      name: String(l.productName || l.text || "Not matched"), qty: Number(l.qty) || 0, unit: String(l.unit || ""),
      batch: String(l.batch || ""), expiry: String(l.expiry || ""), extra: !!l.extra,
    }));
    return {
      id: `scan:${s.id}`, src: "scan", kind: SCAN_KIND.id, kindName: SCAN_KIND.name,
      date: KEY_RE.test(s.docketDate || "") ? s.docketDate : "", createdKey: String(s.dateKey || ""),
      supplier: moved ? "Internal transfer" : String(s.supplierName || s.supplierRead || ""),
      docNo: String(s.docketNumber || ""),
      title: moved ? "JT storage → Shelf" : s.poNumber ? `Order ${s.poNumber}` : "",
      notes: String(s.note || ""), keptBy: "", by: String(s.by || ""), status: String(s.status || ""),
      poId: String(s.poId || ""), poNumber: String(s.poNumber || ""),
      receivedBy: String(s.receivedBy || ""), receivedAt: String(s.receivedAt || ""),
      photo: s.photo && s.photo.url ? s.photo : null, lines,
      deleted: s.status === "deleted", deleteReason: String(s.deleteReason || ""), deletedBy: String(s.deletedBy || ""),
      supplierRead: String(s.supplierRead || s.supplierName || ""), poNumberRead: String(s.poNumberRead || ""),
      events: Array.isArray(s.events) ? s.events : [],
      find: [s.poNumber, s.poNumberRead, s.receivedBy, s.by, ...lines.map((l) => l.name)].filter(Boolean).join(" "),
    };
  });
}
const DOC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/></svg>';

export async function renderDockets(body, { canScanInbox = false } = {}) {
  injectCss();
  const box = document.createElement("div");
  box.className = "dk";
  box.innerHTML = '<div class="skeleton" style="height:280px;border-radius:14px"></div>';
  body.replaceChildren(box);
  const st = { data: null, err: "", q: "", month: "", kind: "", scans: [], scanErr: "", status: "", pos: new Map() };
  const thumbs = new Map();
  let thumbBusy = false;

  async function load() {
    const [drive, scans, pos] = await Promise.all([
      api("dockets").then((res) => ({ res })).catch((err) => ({ err })),
      scanDockets().then((list) => ({ list })).catch((err) => ({ err })),
      listPos().catch((err) => { console.warn("Orders not loaded for docket status:", err); return []; }),
    ]);
    if (!box.isConnected) return;
    st.scans = scans.list || [];
    st.pos = new Map(pos.map((p) => [p.id, p]));
    st.scans.forEach((d) => thumbs.set(d.id, d.photo ? d.photo.url : ""));   // their photo is the picture
    st.scanErr = !scans.err ? ""
      : scans.err.code === "permission-denied" ? "The dockets saved by the Scanner can't be shown: your access doesn't include reading scans."
      : "The dockets saved by the Scanner didn't load. Check your connection.";
    if (scans.err) console.warn("Scanner dockets not loaded:", scans.err);
    if (drive.err) {
      console.error("Dockets not loaded:", drive.err);
      st.err = /FORBIDDEN/.test(String((drive.err && drive.err.message) || drive.err))
        ? "Ask an Admin to check your Inventory access in Staff." : "Couldn't load the Scan Inbox dockets. Check your connection and try again.";
    } else if (drive.res && drive.res.problem) st.err = drive.res.problem;
    else { st.data = drive.res; st.err = ""; }
    draw();
  }
  
  const all = () => [...((st.data && st.data.dockets) || []), ...st.scans]
    .sort((a, b) => dayOf(b).localeCompare(dayOf(a)));
  const kinds = () => [...((st.data && st.data.kinds) || []), ...(st.scans.length ? [SCAN_KIND] : [])];
  const shown = () => {
    const q = st.q.trim().toLowerCase();
    return all().filter((d) => (!st.month || dayOf(d).startsWith(st.month)) && (!st.kind || d.kind === st.kind)
      && (st.status === "deleted" ? d.deleted : !d.deleted)
      && (!st.status || (docketState(d, st.pos) || [])[2] === st.status)
      && (!q || `${d.supplier} ${d.docNo} ${d.title} ${d.notes} ${d.kindName} ${d.find || ""}`.toLowerCase().includes(q)));
  };

  /* ---------- Previous / next in the docket window: the list as it's shown now ---------- */
  const neighbours = (id) => {
    const list = shown();
    const i = list.findIndex((x) => x.id === id);
    return { i, n: list.length, prev: i > 0 ? list[i - 1].id : "", next: i >= 0 && i < list.length - 1 ? list[i + 1].id : "" };
  };
  // Where to go after an action: the next one, or the one before at the end of the list
  const nextAfter = (id) => { const nb = neighbours(id); return nb.next || nb.prev; };
  const posHtml = (id) => { const nb = neighbours(id); return nb.i >= 0 && nb.n > 1 ? `<span class="dk-pos">${nb.i + 1} of ${nb.n}</span>` : ""; };
  const navHtml = (id) => {
    const nb = neighbours(id);
    if (nb.i < 0 || nb.n < 2) return "";
    return `<button type="button" class="dk-nav is-prev" data-dk-nav="${esc(nb.prev)}" aria-label="Previous docket"${nb.prev ? "" : " disabled"}>‹</button>
      <button type="button" class="dk-nav is-next" data-dk-nav="${esc(nb.next)}" aria-label="Next docket"${nb.next ? "" : " disabled"}>›</button>`;
  };
  // Arrows, ← → keys and a swipe on the photo. Not while a panel (link, delete) is open or the photo is zoomed.
  function wireNav(dlg, id, close) {
    const go = (to) => { if (!to) return; close(); openDocket(to); };
    dlg.addEventListener("click", (e) => {
      const b = e.target.closest("[data-dk-nav]");
      if (b && !b.disabled) go(b.dataset.dkNav);
    });
    dlg.addEventListener("keydown", (e) => {
      if (e.target.closest("input, select, textarea") || dlg.classList.contains("is-panel")) return;
      const nb = neighbours(id);
      if (e.key === "ArrowLeft" && nb.prev) { e.preventDefault(); go(nb.prev); }
      else if (e.key === "ArrowRight" && nb.next) { e.preventDefault(); go(nb.next); }
    });
    const view = dlg.querySelector(".dk-view");
    if (!view) return;
    let sx = 0, sy = 0;
    view.addEventListener("touchstart", (e) => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; }, { passive: true });
    view.addEventListener("touchend", (e) => {
      if (view.classList.contains("is-zoom") || dlg.classList.contains("is-panel")) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sx, dy = t.clientY - sy;
      if (Math.abs(dx) < 60 || Math.abs(dy) > 50) return;
      const nb = neighbours(id);
      go(dx < 0 ? nb.next : nb.prev);
    });
  }

  const pill = (d) => {
    const s = docketState(d, st.pos);
    if (!s) return "<span></span>";
    const tip = s[0] === "Order received" ? "Its order was received in full another way. Nothing more to do."
      : s[2] === "wait" ? "Scanned, but no stock has been received from it yet." : "";
    return `<span class="dk-pill is-${s[1]}"${tip ? ` title="${esc(tip)}"` : ""}>${esc(s[0])}</span>`;
  };

  function rowHtml(d) {
    const t = thumbs.get(d.id);
    const sub = [d.docNo && `No. ${d.docNo}`, d.supplier && d.title && d.title !== d.supplier ? d.title : "",
      kinds().length > 1 ? d.kindName : "",
      d.src === "scan" ? (d.by ? `scanned by ${d.by}` : "") : keptText(d)].filter(Boolean);
    return `<button type="button" class="dk-row" data-dk-open="${esc(d.id)}">
      <span class="dk-th" data-dk-thumb="${esc(d.id)}">${t ? `<img alt="" src="${esc(t)}">` : DOC}</span>
      <span class="dk-date">${esc(niceDate(dayOf(d)))}${d.date ? "" : "<small>scanned</small>"}</span>
      <span class="dk-main"><strong>${esc(d.supplier || d.title || d.kindName)}</strong><small>${esc(sub.join(" · "))}</small></span>
      ${pill(d)}<span class="dk-go">View</span></button>`;
  }

  function drawList() {
    const el = box.querySelector('[data-dk-role="list"]');
    if (!el) return;
    const list = shown();
    box.querySelector('[data-dk-role="count"]').textContent =
      `${list.length} of ${st.status === "deleted" ? all().filter((d) => d.deleted).length : all().filter((d) => !d.deleted).length}`;
    el.innerHTML = list.length ? `<div class="dk-list">${list.map(rowHtml).join("")}</div>`
      : `<div class="tm-empty">${all().length ? "No dockets match." : "No dockets kept yet. They show here once the Scan Inbox keeps one."}</div>`;
    loadThumbs();
  }

  function draw() {
    if (!box.isConnected) return;
    if (st.err && !st.data && !st.scans.length) { box.innerHTML = `<div class="tm-empty is-error">${esc(st.err)}</div>`; return; }
    if (!kinds().length) {
      box.innerHTML = `<div class="tm-empty"><strong>No dockets here yet.</strong><br>In the Scan Inbox, keep delivery dockets as their own kind of scan.
        Then an Admin turns on <strong>Show in Inventory → Dockets</strong> for that kind in Scan Inbox → Settings.</div>`;
      return;
    }
    const months = [...new Set(all().map((d) => dayOf(d).slice(0, 7)).filter(Boolean))].sort().reverse();
    const waiting = (st.data && st.data.waiting) || 0;
    const inGroup = (g) => all().filter((d) => (docketState(d, st.pos) || [])[2] === g).length;
    const nWait = inGroup("wait"), nDone = inGroup("done"), nDel = inGroup("deleted");
    box.innerHTML = `
      ${waiting ? `<div class="dk-wait"><span><strong>${waiting}</strong> ${waiting === 1 ? "docket is" : "dockets are"} waiting in the Scan Inbox to be checked.</span>
        ${canScanInbox ? '<a href="#/scan-inbox/all">Open the Scan Inbox</a>' : "<span>They show here once someone keeps them.</span>"}</div>` : ""}
      ${nWait && st.status !== "wait" ? `<div class="dk-wait"><span><strong>${nWait}</strong> scanned docket${nWait === 1 ? " is" : "s are"}
        waiting to be received.</span><button type="button" class="rc-link" data-dk-status="wait">Show ${nWait === 1 ? "it" : "them"}</button></div>` : ""}
      ${st.scanErr ? `<div class="dk-wait"><span>${esc(st.scanErr)}</span></div>` : ""}
      ${st.err && !st.data ? `<div class="dk-wait"><span>${esc(st.err)} Showing the Scanner's dockets only.</span></div>` : ""}
      <div class="inv-tools">
        <label class="ib-search inv-find">${SEARCH}<input type="search" data-dk-f="q" placeholder="Search supplier or docket number" value="${esc(st.q)}" aria-label="Search dockets" /></label>
        <select class="fb-select" data-dk-f="month" aria-label="Month"><option value="">Any month</option>${months.map((m) =>
          `<option value="${m}"${m === st.month ? " selected" : ""}>${esc(monthName(m))}</option>`).join("")}</select>
        ${kinds().length > 1 ? `<select class="fb-select" data-dk-f="kind" aria-label="Kind"><option value="">All kinds</option>${kinds().map((k) =>
          `<option value="${esc(k.id)}"${k.id === st.kind ? " selected" : ""}>${esc(k.name)}</option>`).join("")}</select>` : ""}
        ${st.scans.length ? `<select class="fb-select" data-dk-f="status" aria-label="Status">
          <option value="">Any status</option>
          <option value="wait"${st.status === "wait" ? " selected" : ""}>Waiting to be received (${nWait})</option>
          <option value="done"${st.status === "done" ? " selected" : ""}>Received (${nDone})</option>
          ${nDel || st.status === "deleted" ? `<option value="deleted"${st.status === "deleted" ? " selected" : ""}>Deleted (${nDel})</option>` : ""}</select>` : ""}
        <span class="inv-spacer"></span>
        <span class="muted" data-dk-role="count"></span>
      </div>
      <div data-dk-role="list"></div>`;
    drawList();
  }

  async function loadThumbs() {
    if (thumbBusy || !box.isConnected) return;
    const want = [...box.querySelectorAll("[data-dk-thumb]")].map((e) => e.dataset.dkThumb).filter((id) => !thumbs.has(id)).slice(0, 12);
    if (!want.length) return;
    thumbBusy = true;
    want.forEach((id) => thumbs.set(id, ""));
    try {
      const res = await api("docketThumbs", { ids: want });
      Object.entries((res && res.thumbs) || {}).forEach(([id, u]) => thumbs.set(id, u || ""));
    } catch (err) { console.warn("Docket pictures not loaded:", err); }
    thumbBusy = false;
    box.querySelectorAll("[data-dk-thumb]").forEach((el) => {
      const u = thumbs.get(el.dataset.dkThumb);
      if (u && !el.querySelector("img")) el.innerHTML = `<img alt="" src="${esc(u)}">`;
    });
    loadThumbs();
  }

  // A docket saved by the Scanner: its photo, where the stock went, and the lines read from it.
  // Waiting ones can be linked to an order (or changed) and deleted; deleted ones can be put back.
  function openScanDocket(d) {
    const stt = docketState(d, st.pos) || [];
    const canFix = can("inventory.receive") || can("inventory.order") || can("inventory.manage");
    const waiting = stt[2] === "wait";
    const scanId = d.id.replace(/^scan:/, "");
    const after = nextAfter(d.id);   // shown next once this one is linked, deleted or put back
    const where = d.deleted ? `Deleted${d.deletedBy ? ` by ${d.deletedBy}` : ""}${d.deleteReason ? `: ${d.deleteReason}` : ""}`
      : d.status === "received" ? `Received${d.poNumber ? ` against ${d.poNumber}` : ""}`
      : d.status === "transferred" ? "Moved from JT storage to the Shelf"
      : stt[0] === "Order received" ? `Linked to ${d.poNumber || "an order"}. That order has since been received in full, so nothing more is needed.`
      : stt[0] === "Order cancelled" ? `Linked to ${d.poNumber || "an order"}, which was cancelled.`
      : d.status === "linked" ? `Waiting to be received against ${d.poNumber || "its order"}`
      : "Waiting to be received: no order linked yet";
    const fmt = (v, opts) => { const t = v ? new Date(v) : null; return t && !isNaN(t) ? t.toLocaleString("en-AU", opts) : ""; };
    const atText = fmt(d.receivedAt, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog dk-dlg";
    dlg.setAttribute("aria-label", "Docket");
    dlg.innerHTML = `<div class="dk-dlg-h">
        <div><h3>${esc(d.supplier || "Delivery docket")}</h3>
          <p>${esc([d.docNo && `No. ${d.docNo}`, d.date && `Dated ${niceDate(d.date)}`, d.createdKey && `Scanned ${niceDate(d.createdKey)}`,
            d.by && `by ${d.by}`].filter(Boolean).join(" · "))}</p></div>
        <div class="dk-dlg-acts">
          ${posHtml(d.id)}
          ${waiting && canFix ? `<a class="lh-btn is-primary" href="#/inventory/docket/${encodeURIComponent(scanId)}" data-dk-x>Receive this delivery</a>` : ""}
          ${waiting && canFix ? `<button type="button" class="lh-btn" data-dk-act="link">${d.poId ? "Change order" : "Link to an order"}</button>` : ""}
          ${d.poId && !d.deleted ? `<a class="lh-btn" href="#/inventory/po/${encodeURIComponent(d.poId)}" data-dk-x>Open ${esc(d.poNumber || "the order")}</a>` : ""}
          ${d.photo ? `<a class="lh-btn" href="${esc(d.photo.url)}" target="_blank" rel="noopener">Open photo</a>` : ""}
          ${waiting && canFix ? '<button type="button" class="lh-btn dk-danger" data-dk-act="delete">Delete docket</button>' : ""}
          ${d.deleted && canFix ? '<button type="button" class="lh-btn" data-dk-act="restore">Put it back</button>' : ""}
          <button type="button" class="ib-tool" data-dk-x aria-label="Close" title="Close">×</button></div></div>
      <div class="dk-stage">${navHtml(d.id)}<div class="dk-view" data-dk-role="view">${d.photo
        ? `<img alt="The docket" src="${esc(d.photo.url)}" title="Tap to zoom">`
        : '<p class="dk-msg">No photo was saved with this docket.</p>'}</div></div>
      <div class="dk-scan-info">
        <div data-dk-role="panel"></div>
        <p><strong>${esc(where)}</strong>${d.receivedBy && !d.deleted ? ` · ${d.status === "transferred" ? "moved" : "received"} by ${esc(d.receivedBy)}` : ""}${
          atText && !d.deleted ? `, ${esc(atText)}` : ""}</p>
        ${d.lines.length ? `<table class="dk-lines"><thead><tr><th>Product</th><th>Qty</th><th>Batch</th><th>Expiry</th></tr></thead><tbody>${
          d.lines.map((l) => `<tr><td>${esc(l.name)}${l.extra ? ' <span class="dk-st">Extra</span>' : ""}</td>
            <td>${esc(String(l.qty))}${l.unit ? ` ${esc(l.unit)}` : ""}</td><td>${esc(l.batch || "—")}</td>
            <td>${esc(niceDate(l.expiry) || "—")}</td></tr>`).join("")}</tbody></table>` : ""}
        ${d.notes ? `<p>${esc(d.notes)}</p>` : ""}
        ${d.events.length ? `<ul class="dk-events">${d.events.slice().reverse().map((e) => `<li><span>${esc(fmt(e.at,
          { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))}</span> ${esc(e.by || "Someone")}: ${esc(e.what || "")}${
          e.note && e.what !== "Deleted" ? ` (${esc(e.note)})` : e.note ? `: ${esc(e.note)}` : ""}</li>`).join("")}</ul>` : ""}
      </div>`;
    document.body.appendChild(dlg);
    const panel = dlg.querySelector('[data-dk-role="panel"]');
    const close = () => { if (dlg.open) dlg.close(); dlg.remove(); };
    const fail = (msg) => { const el = panel.querySelector("[data-dk-err]"); if (el) { el.textContent = msg; el.hidden = false; } };
    const errOf = (err) => (err && err.code === "permission-denied"
      ? "The change was refused. Log out and back in, then try again. If it keeps happening, ask an Admin to check the Firestore rules."
      : (err && err.message) || "Something went wrong. Try again.");
    const working = (btn, text) => {
      const html = btn.innerHTML;
      panel.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      btn.textContent = text;
      return () => {
        if (!btn.isConnected) return;
        panel.querySelectorAll("button").forEach((b) => { b.disabled = false; });
        btn.innerHTML = html;
      };
    };
    const openPanel = (html) => { panel.innerHTML = html; dlg.classList.add("is-panel"); panel.scrollIntoView({ block: "nearest" }); };
    const shut = () => { panel.innerHTML = ""; dlg.classList.remove("is-panel"); };

    // Link to an order: open orders, best match first (the PO number on the docket, the supplier, matching products)
    function showLink() {
      const open = [...st.pos.values()].filter((p) => ["sent", "part"].includes(p.status));
      const ranked = rankPos({ poNumber: d.poNumberRead, supplier: d.supplierRead || d.supplier, lines: d.lines }, open).slice(0, 12);
      const why = (r) => (r.numberMatch ? "PO number on the docket"
        : [r.supplierMatch ? "same supplier" : "", r.hits ? `${r.hits} product${r.hits === 1 ? "" : "s"} match` : ""].filter(Boolean).join(", "));
      const pick = d.poId && ranked.some((r) => r.po.id === d.poId) ? d.poId : ranked[0] ? ranked[0].po.id : "";
      openPanel(`<div class="dk-panel"><p class="dk-panel-h">Which order is it for?</p>
        ${ranked.length ? `<div class="dk-pos">${ranked.map((r, i) => `<label class="dk-po">
            <input type="radio" name="dkpo" value="${esc(r.po.id)}"${r.po.id === pick ? " checked" : ""}>
            <span><strong>${esc(r.po.number || "Order")}</strong>${i === 0 && r.score > 0 ? ' <span class="dk-pill is-ok">Best match</span>' : ""}${
              r.po.id === d.poId ? ' <span class="dk-pill is-muted">Linked now</span>' : ""}
              <small>${esc([poSupplier(r.po), r.po.sentDate ? `sent ${niceDate(r.po.sentDate)}` : "",
                r.po.status === "part" ? "part received" : "", why(r)].filter(Boolean).join(" · "))}</small></span></label>`).join("")}</div>`
          : '<p class="muted">No orders are waiting for a delivery. The order needs to be sent first, then it can be linked.</p>'}
        <p class="lh-error" data-dk-err hidden></p>
        <div class="dk-panel-acts">
          ${ranked.length ? `<button type="button" class="lh-btn is-primary" data-dk-act="link-now">Link and receive now</button>
            <button type="button" class="lh-btn" data-dk-act="link-only">Link only</button>` : ""}
          ${d.poId ? '<button type="button" class="lh-btn is-quiet" data-dk-act="unlink">Remove the link</button>' : ""}
          <button type="button" class="lh-btn is-quiet" data-dk-act="panel-x">Cancel</button></div></div>`);
    }

    async function doLink(act, btn) {
      const id = act === "unlink" ? "" : ((panel.querySelector('input[name="dkpo"]:checked') || {}).value || "");
      if (act !== "unlink" && !id) { fail("Choose the order."); return; }
      const po = id ? st.pos.get(id) : null;
      const done = working(btn, "Saving…");
      try { await linkDocketPo(scanId, po); }
      catch (err) { done(); fail(errOf(err)); return; }
      Object.assign(d, {
        poId: po ? po.id : "", poNumber: po ? String(po.number || "") : "", status: po ? "linked" : "unlinked",
        title: po ? `Order ${po.number}` : "", supplier: po ? poSupplier(po) || d.supplier : d.supplierRead || d.supplier,
      });
      close();
      if (act === "link-now") { location.hash = `#/inventory/docket/${encodeURIComponent(scanId)}`; return; }
      draw();
      showToast(po ? `Linked to ${po.number}. It's waiting to be received.` : "Link removed.");
      if (after) openDocket(after);
    }

    function showDelete() {
      openPanel(`<div class="dk-panel"><p class="dk-panel-h">Delete this docket?</p>
        <p class="muted">Stock isn't changed. The docket is kept, marked deleted with your reason, and Reception's reminder stops.
          Choose Deleted in the status filter to see it again.</p>
        <select class="fb-select" data-dk-why aria-label="Why"><option value="">Choose why</option>
          <option>Scanned twice</option><option>Wrong photo or not a docket</option>
          <option>Read wrongly, scanning it again</option><option>Other</option></select>
        <input class="fe-input" data-dk-note maxlength="200" placeholder="Add a note (needed for Other)" aria-label="Note" />
        <p class="lh-error" data-dk-err hidden></p>
        <div class="dk-panel-acts"><button type="button" class="lh-btn dk-danger" data-dk-act="delete-go">Delete docket</button>
          <button type="button" class="lh-btn is-quiet" data-dk-act="panel-x">Cancel</button></div></div>`);
    }

    async function doDelete(btn) {
      const why = panel.querySelector("[data-dk-why]").value;
      const note = panel.querySelector("[data-dk-note]").value.trim();
      if (!why) { fail("Choose why it's being deleted."); return; }
      if (why === "Other" && !note) { fail("Add a note saying why."); return; }
      const reason = note ? `${why}: ${note}` : why;
      const done = working(btn, "Deleting…");
      try { await deleteDocketScan(scanId, reason); }
      catch (err) { done(); fail(errOf(err)); return; }
      Object.assign(d, { status: "deleted", deleted: true, deleteReason: reason });
      close();
      draw();
      showToast("Docket deleted. Choose Deleted in the status filter to see it again.");
      if (after) openDocket(after);
    }

    async function doRestore(btn) {
      btn.disabled = true;
      try { await restoreDocketScan(scanId); }
      catch (err) { btn.disabled = false; showToast(errOf(err)); return; }
      Object.assign(d, { status: d.poId ? "linked" : "unlinked", deleted: false, deleteReason: "", deletedBy: "" });
      close();
      draw();
      showToast("Docket put back. It's waiting to be received.");
      if (after) openDocket(after);
    }

    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    dlg.addEventListener("input", () => { const el = panel.querySelector("[data-dk-err]"); if (el) el.hidden = true; });
    dlg.addEventListener("click", (e) => {
      if (e.target.closest("[data-dk-x]")) { close(); return; }
      const a = e.target.closest("[data-dk-act]");
      if (!a || a.disabled) return;
      const act = a.dataset.dkAct;
      if (act === "link") showLink();
      else if (act === "delete") showDelete();
      else if (act === "panel-x") shut();
      else if (act === "link-now" || act === "link-only" || act === "unlink") doLink(act, a);
      else if (act === "delete-go") doDelete(a);
      else if (act === "restore") doRestore(a);
    });
    const img = dlg.querySelector(".dk-view img");
    if (img) img.addEventListener("click", () => dlg.querySelector(".dk-view").classList.toggle("is-zoom"));
    wireNav(dlg, d.id, close);
    dlg.showModal();
  }

  async function openDocket(id) {
    const d = all().find((x) => x.id === id);
    if (!d) return;
    if (d.src === "scan") { openScanDocket(d); return; }
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog dk-dlg";
    dlg.setAttribute("aria-label", "Docket");
    dlg.innerHTML = `<div class="dk-dlg-h">
        <div><h3>${esc(d.supplier || d.title || d.kindName)}</h3>
          <p>${esc([d.docNo && `No. ${d.docNo}`, d.date && `Dated ${niceDate(d.date)}`, d.createdKey && `Scanned ${niceDate(d.createdKey)}`, keptText(d)]
            .filter(Boolean).join(" · "))}</p></div>
        <div class="dk-dlg-acts">${posHtml(d.id)}${d.link ? `<a class="lh-btn" href="${esc(d.link)}" target="_blank" rel="noopener">Open in Drive</a>` : ""}
          <button type="button" class="ib-tool" data-dk-x aria-label="Close" title="Close">×</button></div></div>
      <div class="dk-stage">${navHtml(d.id)}<div class="dk-view" data-dk-role="view"><span class="dk-spin"></span></div></div>
      ${d.notes ? `<p class="dk-notes">${esc(d.notes)}</p>` : ""}`;
    document.body.appendChild(dlg);
    let url = "";
    const close = () => { if (url) URL.revokeObjectURL(url); if (dlg.open) dlg.close(); dlg.remove(); };
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    dlg.addEventListener("click", (e) => { if (e.target.closest("[data-dk-x]")) close(); });
    wireNav(dlg, d.id, close);
    dlg.showModal();
    const view = dlg.querySelector('[data-dk-role="view"]');
    try {
      const res = await api("docketFile", { fileId: id });
      if (!dlg.isConnected) return;
      if (!res || res.problem || !res.data) { view.innerHTML = `<p class="dk-msg">${esc((res && res.problem) || "The docket couldn't be shown.")}</p>`; return; }
      const bytes = Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: res.mime }));
      view.innerHTML = res.mime === "application/pdf" ? `<iframe title="Docket" src="${url}#view=FitH"></iframe>`
        : /heic|heif/i.test(res.mime) ? '<p class="dk-msg">This photo type can\'t be shown here. Open it in Drive.</p>'
        : `<img alt="The docket" src="${url}" title="Tap to zoom">`;
      const img = view.querySelector("img");
      if (img) img.addEventListener("click", () => view.classList.toggle("is-zoom"));
    } catch (err) {
      console.error("Docket not shown:", err);
      if (dlg.isConnected) view.innerHTML = '<p class="dk-msg">The docket couldn\'t be shown. Check your connection.</p>';
    }
  }

  box.addEventListener("click", (e) => {
    const sw = e.target.closest("[data-dk-status]");
    if (sw) { st.status = sw.dataset.dkStatus; draw(); return; }
    const o = e.target.closest("[data-dk-open]");
    if (o) openDocket(o.dataset.dkOpen);
  });
  box.addEventListener("input", (e) => {
    const k = e.target.dataset.dkF;
    if (!k) return;
    st[k] = e.target.value;
    drawList();
  });

  await load();
}

function injectCss() {
  if (document.getElementById("inv-dockets-css")) return;
  const s = document.createElement("style");
  s.id = "inv-dockets-css";
  s.textContent = `
.dk-wait{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;padding:10px 14px;margin:0 0 12px;border-radius:12px;background:#fffbeb;border:1px solid #fde68a;color:#92400e;font-size:13.5px}
.dk-wait a{color:#0f766e;font-weight:600}
.dk-list{border:1px solid #e5e7eb;border-radius:14px;background:#fff;overflow:hidden}
.dk-row{display:grid;grid-template-columns:48px 110px minmax(0,1fr) auto auto;gap:14px;align-items:center;width:100%;padding:10px 14px;border:0;border-top:1px solid #eef0f3;background:#fff;text-align:left;font:inherit;cursor:pointer}
.dk-row:first-child{border-top:0}
.dk-row:hover{background:#f8fafc}
.dk-row:focus-visible{outline:2px solid #0f766e;outline-offset:-2px}
.dk-th{width:48px;height:60px;border-radius:8px;border:1px solid #e5e7eb;background:#f8fafc;display:grid;place-items:center;color:#94a3b8;overflow:hidden}
.dk-th img{width:100%;height:100%;object-fit:cover}
.dk-th svg{width:20px;height:20px}
.dk-date{display:flex;flex-direction:column;font-size:13px;color:#334155}
.dk-date small{font-size:11.5px;color:#94a3b8}
.dk-main{display:flex;flex-direction:column;gap:2px;min-width:0}
.dk-main strong{font-size:14.5px;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dk-main small{font-size:12.5px;color:#64748b}
.dk-go{font-size:13px;font-weight:600;color:#0f766e}
.lh-dialog.dk-dlg{width:min(980px,calc(100vw - 24px));max-width:none;height:min(860px,calc(100vh - 24px));max-height:none;padding:0;overflow:hidden}
.lh-dialog.dk-dlg[open]{display:flex;flex-direction:column}
.dk-dlg-h{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid #e5e7eb}
.dk-dlg-h h3{margin:0;font-size:18px}
.dk-dlg-h p{margin:2px 0 0;font-size:13px;color:#64748b}
.dk-dlg-acts{display:flex;gap:8px;align-items:center}
.dk-view{flex:1;min-height:0;background:#1e293b;display:grid;place-items:center;overflow:auto}
.dk-view img{max-width:100%;max-height:100%;object-fit:contain;cursor:zoom-in}
.dk-view.is-zoom{place-items:start}
.dk-view.is-zoom img{max-width:none;max-height:none;width:160%;cursor:zoom-out}
.dk-view iframe{width:100%;height:100%;border:0;background:#fff}
.dk-msg{color:#cbd5e1;padding:20px;text-align:center;font-size:14px}
.dk-notes{margin:0;padding:10px 18px;border-top:1px solid #e5e7eb;font-size:13px;color:#475569}
.dk-pill{display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
.dk-pill.is-ok{background:#dcfce7;color:#166534}
.dk-pill.is-warn{background:#fef3c7;color:#92400e}
.dk-pill.is-muted{background:#f1f5f9;color:#64748b}
.dk-scan-info{max-height:38%;overflow:auto;padding:10px 18px;border-top:1px solid #e5e7eb;font-size:13px;color:#334155}
.dk-scan-info p{margin:0 0 8px}
.dk-lines{width:100%;border-collapse:collapse;font-size:12.5px}
.dk-lines th,.dk-lines td{text-align:left;padding:4px 8px;border-top:1px solid #eef0f3}
.dk-lines th{color:#64748b;font-weight:600;border-top:0}
.dk-st{display:inline-block;padding:1px 8px;border-radius:999px;font-size:11px;background:#fef3c7;color:#92400e}
.dk-spin{width:18px;height:18px;border:2px solid #334155;border-top-color:#5eead4;border-radius:50%;animation:dkspin .8s linear infinite}
.dk-dlg-acts{flex-wrap:wrap;justify-content:flex-end}
.lh-btn.dk-danger{color:#b91c1c;border-color:#fecaca}
.lh-btn.dk-danger:hover{background:#fef2f2}
.dk-dlg.is-panel .dk-scan-info{max-height:62%}
.dk-panel{margin:0 0 12px;padding:12px 14px;border:1px solid #e5e7eb;border-radius:12px;background:#f8fafc}
.dk-panel-h{margin:0 0 8px!important;font-weight:600;font-size:14px;color:#0f172a}
.dk-panel .fb-select,.dk-panel .fe-input{width:100%;margin:0 0 8px}
.dk-pos{display:flex;flex-direction:column;gap:6px;margin:0 0 8px}
.dk-po{display:flex;gap:10px;align-items:flex-start;padding:8px 10px;border:1px solid #e5e7eb;border-radius:10px;background:#fff;cursor:pointer}
.dk-po:has(input:checked){border-color:#0f766e;box-shadow:0 0 0 1px #0f766e}
.dk-po input{margin-top:3px}
.dk-po small{display:block;color:#64748b;font-size:12px;margin-top:2px}
.dk-panel-acts{display:flex;gap:8px;flex-wrap:wrap}
.dk-events{list-style:none;margin:8px 0 0;padding:8px 0 0;border-top:1px solid #eef0f3;font-size:12.5px;color:#475569}
.dk-events li{margin:0 0 3px}
.dk-events span{color:#94a3b8;margin-right:4px}
.dk-stage{position:relative;flex:1;min-height:0;display:flex}
.dk-stage .dk-view{flex:1;min-width:0}
.dk-nav{position:absolute;top:50%;transform:translateY(-50%);z-index:2;width:42px;height:42px;border-radius:50%;border:1px solid #cbd5e1;background:rgba(255,255,255,.92);color:#0f172a;font-size:24px;line-height:1;cursor:pointer;display:grid;place-items:center}
.dk-nav:hover:not(:disabled){background:#fff}
.dk-nav:disabled{opacity:.3;cursor:default}
.dk-nav.is-prev{left:12px}
.dk-nav.is-next{right:22px}
.dk-pos{font-size:13px;color:#64748b;margin-right:4px;white-space:nowrap}
@keyframes dkspin{to{transform:rotate(360deg)}}
@media (max-width:640px){.dk-row{grid-template-columns:44px 72px minmax(0,1fr) auto;gap:10px}.dk-go{display:none}
  .lh-dialog.dk-dlg{width:100vw;height:100vh;border-radius:0}}`;
  document.head.appendChild(s);
}
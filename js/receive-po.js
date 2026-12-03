// Phase 4: receive a delivery against a purchase order.
//   #/inventory/receive        → choose which sent order the delivery is for
//   #/inventory/receive/<poId> → docket photo, what arrived, where it went (Shelf | JT storage, batch, expiry)
import {
  LOCATIONS, PO_STATUS, getPo, listPos, listProducts, listReceipts, receivePo, uploadDocket,
  syncReceivedRequests, plural, unitPlural, locLabel, expiryState, batchName, PO_MAX_QTY, getPlaces, orderedPlaces, dayKey,
} from "./inventory-api.js";
import { can } from "./perms.js";
import {
  linkDocketReceipt, linkDocketPo, listWaitingDockets, rankDocketsForPo, docketCountsByPo, docketPrefillFor,
} from "./scanner-api.js";

// Came from the Scanner? The scanned docket for this order (used once)
function takeDocketPrefill(poId) {
  let pre = null;
  try { pre = JSON.parse(sessionStorage.getItem("docketPrefill") || "null"); } catch { pre = null; }
  if (!pre || pre.poId !== poId) return null;
  sessionStorage.removeItem("docketPrefill");
  return pre;
}
// "2027-05" → "2027-05-31" (the date box needs a day)
function fullExpiry(e) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(e || "")) return e;
  const m = /^(\d{4})-(\d{2})$/.exec(e || "");
  return m ? `${m[1]}-${m[2]}-${String(new Date(+m[1], +m[2], 0).getDate()).padStart(2, "0")}` : "";
}

// "vial" / "vials", "box" / "boxes" are the same unit
const unitKey = (x) => String(x || "").trim().toLowerCase();
const sameUnit = (a, b) => {
  const x = unitKey(a), y = unitKey(b);
  return !!x && !!y && (x === y || `${x}s` === y || `${y}s` === x || `${x}es` === y || `${y}es` === x);
};
// A docket line in stock units: counted in single items (e.g. "20 syringes") → as is;
// counted in the order unit ("2 boxes") or no unit read → × pack size
const stockUnitsOf = (d, l) => (l.packSize > 1 && sameUnit(d.unit, l.stockUnit) && !sameUnit(d.unit, l.orderUnit)
  ? d.qty : d.qty * l.packSize);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const niceDate = (d) => (d instanceof Date ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "");
const left = (l) => Math.max(0, (l.qty || 0) - (l.received || 0));
const doseText = (l, n) => (l.dosePer && l.doseUnit ? ` (${+(n * l.dosePer).toFixed(2)} ${l.doseUnit})` : "");
const int = (v) => Math.max(0, parseInt(v, 10) || 0);

// What the delivery screens call an order's status
const DELIVERY_STATUS = { sent: "Waiting for delivery", part: "Partially received" };
export function deliveryStatus(po, docketLinked = false) {
  if (["sent", "part"].includes(po.status) && docketLinked) return "Docket linked: waiting to be received";
  return DELIVERY_STATUS[po.status] || PO_STATUS[po.status] || "";
}

// A scanned docket full screen: tap the photo for its full size, tap outside or press Escape to close
function zoomDocket(url) {
  const z = document.createElement("div");
  z.className = "dkx-zoomview";
  z.setAttribute("role", "dialog");
  z.setAttribute("aria-label", "The docket");
  z.innerHTML = `<img src="${esc(url)}" alt="The docket" /><button type="button" class="dkx-zoom-x" aria-label="Close">×</button>`;
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const close = () => { z.remove(); document.removeEventListener("keydown", onKey); };
  z.addEventListener("click", (e) => { if (e.target.tagName === "IMG") z.classList.toggle("is-full"); else close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(z);
  z.querySelector(".dkx-zoom-x").focus();
}

// Each line's "where it went" is a list of rows: { batch, expiry, q: { shelf: n, jt: n } }
const rowQty = (r) => LOCATIONS.reduce((a, o) => a + int(r.q[o.key]), 0);
const sumOf = (s) => s.rows.reduce((a, r) => a + rowQty(r), 0);
// place: where the Shelf part goes ("" = the Main shelf, or a room or machine)
const newRow = (loc, n, place = "") => ({ batch: "", expiry: "", place, q: Object.fromEntries(LOCATIONS.map((o) => [o.key, o.key === loc ? n : 0])) });
// One row: the storage it was ordered for takes whatever the others don't
function balance(r, keep, need) {
  const others = LOCATIONS.filter((o) => o.key !== keep).reduce((a, o) => a + int(r.q[o.key]), 0);
  if (others > need) { LOCATIONS.forEach((o) => { r.q[o.key] = 0; }); r.q[keep] = need; }
  else r.q[keep] = need - others;
}
// The rows as the splits receivePo expects (empty boxes left out)
const toSplits = (s) => s.rows.flatMap((r) => LOCATIONS.filter((o) => int(r.q[o.key]) > 0)
  .map((o) => ({ loc: o.key, place: o.key === "shelf" ? r.place || "" : "", batch: r.batch, expiry: r.expiry, qty: int(r.q[o.key]) })));

// The ordering team goes back to the purchase order; everyone else back to the list of deliveries
const canOrders = () => can("inventory.order") || can("inventory.manage");

function toast(msg, bad = false) {
  const t = document.createElement("div");
  t.className = `rcv-toast${bad ? " is-bad" : ""}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), bad ? 6000 : 4000);
}

// opts.guided: the Scan app, one item at a time. opts.onDone(res, requestsDone) and opts.onBack() replace leaving the page.
export async function mountReceivePo(root, poId, staff, opts = {}) {
  if (!poId) return mountPicker(root);
  root.innerHTML = `<div class="rcv"><p class="muted">Loading order…</p></div>`;

  let po, products, receipts, dockets;
  try {
    [po, products, receipts, dockets] = await Promise.all([getPo(poId), listProducts(), listReceipts(poId).catch(() => []),
      opts.guided ? Promise.resolve([]) : listWaitingDockets().catch((err) => {
        console.warn("Scanned dockets not loaded:", err);
        return null;
      })]);
  } catch (e) {
    root.innerHTML = `<div class="rcv"><p class="rcv-banner is-bad">${esc(e.message || "Couldn't load this order.")}</p></div>`;
    return;
  }
  if (!po) {
    root.innerHTML = `<div class="rcv"><a class="rcv-back" href="#/inventory/receive">← Pending delivery</a>
      <p class="rcv-banner is-bad">This purchase order doesn't exist.</p></div>`;
    return;
  }

  const back = canOrders() ? `#/inventory/po/${encodeURIComponent(po.id)}` : "#/inventory/receive";
  const open = ["sent", "part"].includes(po.status);
  const prod = new Map(products.map((p) => [p.id, p]));
  // Rooms and machines: Shelf stock can be put straight there (Inventory → Places)
  const places = orderedPlaces((await getPlaces().catch(() => [])).filter((x) => x.active));
  const placeHome = (l) => { const h = (prod.get(l.productId) || {}).homePlace || ""; return places.some((x) => x.id === h) ? h : ""; };
  const placeSel = (r) => `<label class="rcv-place"><span>Shelf stock goes to</span>
    <select data-f="place" aria-label="Where on the Shelf"><option value="">Main shelf</option>${places.map((x) =>
      `<option value="${esc(x.id)}"${x.id === r.place ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>`;
  const tracked = (l) => !!(prod.get(l.productId) || {}).tracked;
  const home = (l) => (LOCATIONS.some((o) => o.key === l.loc) ? l.loc : LOCATIONS[0].key);
  const state = new Map(po.lines.map((l) => [l.key, { arrived: 0, rows: [] }]));
    // Extra items from a scanned docket: not on the order, but still received (counted in stock units)
  const extras = [];
  const allLines = () => po.lines.concat(extras);
  let docketFile = null, docketUrl = "", uploaded = null, busy = false, fromDocket = null;

  /* ---------- Pending delivery: the scanned dockets beside the order ---------- */
  // Not in the Scan app, which has its own steps
  const split = open && !opts.guided;
  const dk = { list: dockets || [], failed: dockets === null, ranked: [], showAll: false };
  dk.ranked = rankDocketsForPo(po, dk.list);
  let edited = false;   // numbers changed since the last fill: asked before another docket replaces them
  let peekEl = null;

  function scannedText(s) {
    const d = s.at && typeof s.at.toDate === "function" ? s.at.toDate() : null;
    return [d && `Scanned ${d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`,
      s.by && `by ${s.by}`].filter(Boolean).join(" ");
  }

  function dkCardHtml(r) {
    const s = r.scan;
    const on = !!fromDocket && fromDocket.scanId === s.id;
    const url = s.photo && s.photo.url;
    const tags = [
      r.linked && ["is-link", "Linked to this order"],
      r.otherPo && ["is-other", `Linked to ${r.otherPo}`],
      r.numberMatch && ["", "PO number on the docket"],
      r.supplierMatch && ["", "Same supplier"],
      r.hits && r.products && ["", `${r.hits} of ${r.products} products on this order`],
    ].filter(Boolean);
    return `<div class="rcv-dk-card${on ? " is-on" : ""}">
      ${url ? `<button type="button" class="rcv-dk-thumb" data-dkzoom="${esc(s.id)}" aria-label="See the docket larger">
          <img src="${esc(url)}" alt="" loading="lazy" /></button>`
        : '<span class="rcv-dk-thumb is-none">No photo</span>'}
      <div class="rcv-dk-main"><strong>${esc(s.supplierName || s.supplierRead || "Supplier not read")}</strong>
        <small>${esc([s.docketNumber && `Docket ${s.docketNumber}`, scannedText(s)].filter(Boolean).join(" · "))}</small>
        ${tags.length ? `<span class="rcv-dk-tags">${tags.map(([c, t]) => `<em class="${c}">${esc(t)}</em>`).join("")}</span>` : ""}</div>
      <button type="button" class="rcv-dk-use" data-dkuse="${esc(s.id)}">${on ? "Don't use this docket" : "Use this docket"}</button>
    </div>`;
  }

  // Best matches first. The others wait behind "Show other waiting dockets", unless one of them is in use.
  function drawDockets() {
    const box = root.querySelector('[data-role="dklist"]');
    if (!box) return;
    const near = dk.ranked.filter((r) => r.likely);
    const rest = dk.ranked.filter((r) => !r.likely);
    const using = fromDocket && fromDocket.scanId;
    const shown = dk.showAll ? dk.ranked : near.concat(rest.filter((r) => r.scan.id === using));
    const count = root.querySelector('[data-role="dkcount"]');
    if (count) count.textContent = near.length ? `${near.length} may match` : "";
    if (dk.failed) {
      box.innerHTML = `<p class="rcv-dk-none">Couldn't load the scanned dockets. Check your connection, or photograph the docket below.</p>`;
      return;
    }
    box.innerHTML = `${shown.length ? `<div class="rcv-dk-list">${shown.map(dkCardHtml).join("")}</div>`
        : `<p class="rcv-dk-none">${dk.ranked.length ? "No scanned docket matches this order yet." : "No scanned dockets are waiting."}</p>`}
      ${rest.length ? `<button type="button" class="rcv-dk-more" data-dkmore>${
        dk.showAll ? "Show fewer" : `Show other waiting dockets (${rest.length})`}</button>` : ""}`;
  }

  function fromTag(l) {
    const card = cardOf(l);
    const el = card && card.querySelector('[data-role="fromdk"]');
    if (el) el.hidden = false;
  }

  // Everything a docket filled in, taken back out
  function clearFill() {
    po.lines.forEach((l) => { if (state.get(l.key).arrived) setArrived(l, 0); });
    extras.forEach((l) => state.delete(l.key));
    extras.length = 0;
    drawExtras();
    root.querySelectorAll('[data-role="fromdk"]').forEach((el) => { el.hidden = true; });
    const note = root.querySelector('[data-role="fillnote"]');
    if (note) note.innerHTML = "";
    if (fromDocket) {
      const dn = root.querySelector('[data-role="docketNo"]');
      if (dn && dn.value === (fromDocket.docketNumber || "")) dn.value = "";
      const nt = root.querySelector('[data-role="note"]');
      if (nt && fromDocket.note && nt.value === fromDocket.note) nt.value = "";
      if (uploaded && uploaded.url === fromDocket.photoUrl) uploaded = null;
    }
    fromDocket = null;
    drawSum();
  }

  function useDocket(id) {
    const r = dk.ranked.find((x) => x.scan.id === id);
    if (!r || busy) return;
    if (r.otherPo && !confirm(`This docket is linked to ${r.otherPo}. Use it for ${po.number || "this order"} instead? `
      + "It moves to this order when the stock is received.")) return;
    if (edited && !confirm("Use this docket? What's been entered so far is replaced with its numbers.")) return;
    clearFill();
    applyPrefill(docketPrefillFor(r.scan, po));
    fromDocket.needsLink = r.scan.poId !== po.id;   // linked to this order when Receive stock is pressed
    edited = false;
    drawDocket();
    drawDockets();
    const note = root.querySelector('[data-role="fillnote"]');
    if (note) note.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function stopDocket() {
    clearFill();
    edited = false;
    drawDocket();
    drawDockets();
  }

  // Hovering a thumbnail: the docket large, over the items (screens with a mouse only)
  function hidePeek() { if (peekEl) { peekEl.remove(); peekEl = null; } }
  function showPeek(btn) {
    const id = btn.dataset.dkzoom;
    if (peekEl && peekEl.dataset.id === id) return;
    const pend = root.querySelector(".rcv-pend");
    const s = dk.list.find((x) => x.id === id);
    if (!pend || !s || !s.photo || !s.photo.url || !window.matchMedia("(hover: hover)").matches) return;
    hidePeek();
    const bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--topbar-h")) || 64;
    peekEl = document.createElement("figure");
    peekEl.className = "rcv-dk-peek";
    peekEl.dataset.id = id;
    peekEl.innerHTML = `<img src="${esc(s.photo.url)}" alt="" /><figcaption>${esc([s.supplierName || s.supplierRead,
      s.docketNumber && `Docket ${s.docketNumber}`].filter(Boolean).join(" · "))}</figcaption>`;
    peekEl.style.top = `${Math.max(0, bar + 12 - pend.getBoundingClientRect().top)}px`;   // stays in view when scrolled
    pend.appendChild(peekEl);
  }
  root.addEventListener("mouseover", (e) => {
    const t = e.target.closest && e.target.closest("[data-dkzoom]");
    if (t) showPeek(t);
  });
  root.addEventListener("mouseout", (e) => {
    const t = e.target.closest && e.target.closest("[data-dkzoom]");
    if (t && !t.contains(e.relatedTarget)) hidePeek();
  });

  const lineHtml = (l) => {
    if (l.extra) return extraHtml(l);
    const s = state.get(l.key);
    const remaining = left(l);
    const ordered = `Ordered ${plural(l.qty, l.orderUnit)}${l.packSize > 1 ? ` of ${plural(l.packSize, l.stockUnit)}` : ""}`;
    const info = [l.supplierCode && `Code ${l.supplierCode}`, ordered, l.received ? `${l.received} already in` : "", `for ${locLabel(l.loc)}`];
    return `<div class="rcv-line${remaining ? "" : " is-done"}" data-key="${esc(l.key)}">
      <div class="rcv-line-head">
        <div class="rcv-line-name"><strong>${esc(l.name)}</strong><em class="rcv-from-dk" data-role="fromdk" hidden>From the docket</em>
          <small>${esc(info.filter(Boolean).join(" · "))}</small></div>
        ${open && remaining ? `<div class="rcv-arrived"><span>${esc(unitPlural(l.orderUnit))} arrived</span>
            <div class="rcv-step"><button type="button" data-act="minus" aria-label="One less">−</button>
              <input data-f="arrived" type="number" min="0" max="${PO_MAX_QTY}" step="1" inputmode="numeric" value="${s.arrived}" aria-label="How many arrived" />
              <button type="button" data-act="plus" aria-label="One more">+</button></div>
            <small>${remaining} still to come</small></div>`
          : `<span class="rcv-chip ${remaining ? "" : "is-done"}">${remaining ? `${remaining} not received` : "All received"}</span>`}
      </div>
      <div data-role="splits">${splitsHtml(l)}</div>
      <div class="rcv-check" data-role="check"></div>
    </div>`;
  };

  // Where it went: Shelf | JT storage side by side (and a batch + expiry per row for tracked products)
  const splitsHtml = (l) => {
    const s = state.get(l.key);
    if (!s.arrived) return "";
    if (!l.productId) return `<p class="rcv-note">Not linked to a product, so no stock changes. It's only ticked off the order.</p>`;
    const tr = tracked(l);
    const bn = tr ? batchName(prod.get(l.productId)) : "";
    const cls = `rcv-pa-row${tr ? " is-tracked" : ""}`;
    return `<div class="rcv-pa">
      <div class="rcv-pa-title">Where it's going <small>(${esc(unitPlural(l.stockUnit))})</small></div>
      <div class="${cls} rcv-pa-head" aria-hidden="true">
        ${tr ? `<span>${esc(bn)}</span><span>Expiry</span>` : ""}
        ${LOCATIONS.map((o) => `<span>${esc(o.label)}${o.key === home(l) ? ` <small>${l.extra ? "usually kept" : "ordered for"}</small>` : ""}</span>`).join("")}
        <span></span>
      </div>
      ${s.rows.map((r, i) => `<div class="${cls}" data-i="${i}">
        ${tr ? `<input data-f="batch" value="${esc(r.batch)}" maxlength="40" autocapitalize="characters" autocomplete="off"
            placeholder="${esc(bn)} #" aria-label="${esc(bn)} number" />
          <input data-f="expiry" type="date" value="${esc(r.expiry)}" aria-label="Expiry date" />` : ""}
        ${LOCATIONS.map((o) => `<input data-f="q" data-loc="${o.key}" class="${o.key === home(l) ? "is-for" : ""}" type="number"
            min="0" step="1" inputmode="numeric" value="${int(r.q[o.key])}" aria-label="${esc(o.label)}" />`).join("")}
        ${s.rows.length > 1 ? `<button type="button" class="rcv-x" data-act="rm" aria-label="Remove this row" title="Remove">×</button>` : "<span></span>"}
        <span class="rcv-exp" data-role="exp"></span>
        ${places.length && l.productId ? placeSel(r) : ""}
      </div>`).join("")}
      ${tr ? `<button type="button" class="rcv-link" data-act="add">+ Another ${esc(bn.toLowerCase())}</button>` : ""}
    </div>`;
  };

    // An extra item: no "ordered" or "still to come", just how many arrived and where they're going
  const extraHtml = (l) => {
    const s = state.get(l.key);
    return `<div class="rcv-line is-extra" data-key="${esc(l.key)}">
      <div class="rcv-line-head">
        <div class="rcv-line-name"><strong>${esc(l.name)}</strong>
          <small>Not on ${esc(po.number || "this order")}${l.text ? ` · docket: ${esc(l.text)}` : ""}</small></div>
        <div class="rcv-arrived"><span>${esc(unitPlural(l.stockUnit))} arrived</span>
          <div class="rcv-step"><button type="button" data-act="minus" aria-label="One less">−</button>
            <input data-f="arrived" type="number" min="0" step="1" inputmode="numeric" value="${s.arrived}" aria-label="How many arrived" />
            <button type="button" data-act="plus" aria-label="One more">+</button></div>
          <button type="button" class="rcv-link" data-act="drop-extra">Don't receive this</button></div>
      </div>
      <div data-role="splits">${splitsHtml(l)}</div>
      <div class="rcv-check" data-role="check"></div>
    </div>`;
  };

  const recHtml = (r) => `<div class="rcv-rec"><div>
      <strong>${esc(niceDate(r.receivedAt ? new Date(r.receivedAt) : r.at))}</strong>${
        (r.receivedBy || (!r.historical && r.by)) ? ` · received by ${esc(r.receivedBy || r.by)}` : ""}${
        r.historical ? (po.historical ? " · before the portal" : " · recorded before the portal, then undone") : ""}${
        r.docketNo ? ` · Docket ${esc(r.docketNo)}` : ""}${r.closed ? " · <em>order closed</em>" : ""}
      <small>${esc((r.lines || []).map((x) => `${x.arrived} × ${x.name}${x.extra ? " (extra)" : ""}`).join(", "))}</small>
      ${r.note ? `<small>${esc(r.note)}</small>` : ""}</div>
    ${r.docket && r.docket.url ? `<a class="rcv-link" href="${esc(r.docket.url)}" target="_blank" rel="noopener">View docket</a>` : ""}</div>`;

  const linkedHere = dk.list.some((d) => d.poId === po.id);
  const subtitle = [po.supplier.name, po.number, deliveryStatus(po, linkedHere), po.sentAt && `sent ${niceDate(po.sentAt)}`]
    .filter(Boolean).join(" · ");

  root.innerHTML = `<div class="rcv">
    <a class="rcv-back" href="${back}">← ${esc(canOrders() ? po.number : "Pending delivery")}</a>
    <div class="rcv-head">
      <div><h1>Receive delivery</h1><p class="muted">${esc(subtitle)}</p></div>
      ${open ? `<button type="button" class="rcv-btn" data-act="all">Everything arrived</button>` : ""}
    </div>
    ${open ? "" : `<p class="rcv-banner">This order is ${esc(PO_STATUS[po.status].toLowerCase())}, so stock can't be received on it.${
      po.status === "draft" ? " Send it (or mark it as sent) first." : ""}</p>`}
    <div class="${split ? "rcv-pend" : `rcv-grid${open ? "" : " is-closed"}`}">
      ${open ? `<aside class="${split ? "rcv-dk" : "rcv-docket"}">
        ${split ? `<h2 class="rcv-dk-h">Scanned dockets <small data-role="dkcount"></small></h2>
          <div data-role="dklist"></div>
          <p class="rcv-dk-alt">No scanned docket? Photograph it here, and it's kept with this order.</p>` : "<h2>Docket</h2>"}
        <div class="rcv-photo" data-role="photo"></div>
        <div class="rcv-photo-btns">
          <label class="rcv-btn">Take photo<input type="file" accept="image/*" capture="environment" hidden data-role="cam" /></label>
          <label class="rcv-btn">Choose file<input type="file" accept="image/*,application/pdf" hidden data-role="file" /></label>
        </div>
        <label class="lh-field"><span class="lh-label">Docket or invoice number</span>
          <input type="text" data-role="docketNo" maxlength="60" autocomplete="off"
            data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" /></label>
      </aside>` : ""}
      <section class="rcv-main">
        <div data-role="fillnote"></div>
        <div data-role="lines">${po.lines.map(lineHtml).join("")}</div>
        <div data-role="extras"></div>
        ${open ? `<div class="rcv-foot">
          <label class="lh-field rcv-date"><span class="lh-label">Date received</span>
            <input type="date" data-role="recdate" value="${dayKey()}" max="${dayKey()}" min="${esc(po.orderDate || "")}" />
            <small class="muted" data-role="rechint">Today. Change it if this was delivered on an earlier day.</small></label>
          <label class="lh-field"><span class="lh-label">Note (optional)</span>
            <textarea data-role="note" rows="2" maxlength="1000" placeholder="e.g. One box damaged, replacement coming"></textarea></label>
          <label class="rcv-close"><input type="checkbox" data-role="close" />
            <span>Nothing more is coming on this order, so close it
            <small>Anything not delivered won't be expected any more. Its requests stay Ordered.</small></span></label>
          <div class="rcv-submit"><span class="muted" data-role="sum">Nothing entered yet</span>
            <button type="button" class="rcv-btn rcv-btn--primary" data-act="save">Receive stock</button></div>
        </div>` : ""}
        ${receipts.length ? `<h2 class="rcv-h2">Deliveries on this order</h2>${receipts.map(recHtml).join("")}` : ""}
      </section>
    </div>
  </div>`;

  const $ = (sel) => root.querySelector(sel);
  const cardOf = (l) => root.querySelector(`.rcv-line[data-key="${CSS.escape(l.key)}"]`);
  const lineOf = (el) => { const c = el.closest(".rcv-line"); return c ? allLines().find((x) => x.key === c.dataset.key) : null; };

  function drawCheck(l) {
    const card = cardOf(l);
    if (!card) return;
    const s = state.get(l.key);
    const box = card.querySelector('[data-role="check"]');
    card.querySelectorAll(".rcv-pa-row[data-i]").forEach((row) => {
      const r = s.rows[+row.dataset.i];
      const ex = r && tracked(l) && rowQty(r) ? expiryState(r.expiry) : "";
      const el = row.querySelector('[data-role="exp"]');
      el.textContent = ex === "expired" ? "Expiry date has passed" : ex === "soon" ? "Expires within 60 days" : "";
      el.className = `rcv-exp${ex ? ` is-${ex}` : ""}`;
    });
    if (!s.arrived || !l.productId) { box.innerHTML = ""; drawSum(); return; }
    const need = s.arrived * l.packSize;
    const put = sumOf(s);
    const over = !l.extra && s.arrived > left(l) ? ` <span class="rcv-warn">More than was still to come</span>` : "";
    box.innerHTML = put === need
      ? `<span class="rcv-ok">✓ ${esc(plural(need, l.stockUnit))}${esc(doseText(l, need))} put away</span>${over}`
      : `<span class="rcv-warn">${put} of ${esc(plural(need, l.stockUnit))} put away</span>${over}`;
    drawSum();
  }

  function drawSplits(l) {
    const card = cardOf(l);
    if (!card) return;
    card.querySelector('[data-role="splits"]').innerHTML = splitsHtml(l);
    drawCheck(l);
  }

  function setArrived(l, n, fromInput = false) {
    const s = state.get(l.key);
    s.arrived = Math.max(0, Math.min(PO_MAX_QTY, n));   // the same limit as ordering
    const need = s.arrived * l.packSize;
    if (!s.arrived) s.rows = [];
    else if (!s.rows.length) s.rows = [newRow(home(l), need, placeHome(l))];
    else if (s.rows.length === 1) balance(s.rows[0], home(l), need);
    const inp = cardOf(l).querySelector('[data-f="arrived"]');
    // Typed over the limit: the box shows the number actually used, so it never disagrees with the check
    if (inp && (!fromInput || int(inp.value) !== s.arrived)) inp.value = s.arrived;
    drawSplits(l);
  }

  function drawSum() {
    const el = $('[data-role="sum"]');
    if (!el) return;
    const got = allLines().filter((l) => state.get(l.key).arrived > 0);
    el.textContent = got.length ? `Receiving ${got.length} line${got.length === 1 ? "" : "s"}` : "Nothing entered yet";
  }
  function drawExtras() {
    const box = $('[data-role="extras"]');
    if (!box) return;
    box.innerHTML = extras.length ? `<h2 class="rcv-h2 rcv-h2-extra">Extra items <small>not on the order</small></h2>
      <p class="muted rcv-extra-hint">These came in the box but weren't ordered. They're added to stock like everything else,
        so choose Shelf or JT storage for each. They're noted on ${esc(po.number || "the order")} without changing what's still to come.</p>
      ${extras.map(lineHtml).join("")}` : "";
    extras.forEach((l) => drawCheck(l));
  }

  function drawDocket() {
    const box = $('[data-role="photo"]');
    if (!box) return;
    if (!docketFile && uploaded && uploaded.url) {   // the scanned docket, already saved
      box.innerHTML = `<img src="${esc(uploaded.url)}" alt="Docket" data-act="zoom" />
        <button type="button" class="rcv-link" data-act="clear-docket">Remove</button>`;
      return;
    }
    if (!docketFile) { box.innerHTML = `<p class="muted">No docket yet. Photograph it so it's kept with this order.</p>`; return; }
    const isPdf = docketFile.type === "application/pdf";
    box.innerHTML = `${isPdf
      ? `<div class="rcv-pdf">PDF · ${esc(docketFile.name)}</div>`
      : `<img src="${docketUrl}" alt="Docket" data-act="zoom" />`}
      <button type="button" class="rcv-link" data-act="clear-docket">Remove</button>`;
  }

  // Date received: an earlier day says what happens to it
  const keyText = (k) => niceDate(new Date(`${k}T12:00:00`));
  const syncRecDate = () => {
    const rd = $('[data-role="recdate"]'), hint = $('[data-role="rechint"]');
    if (!rd || !hint) return;
    const v = rd.value, today = dayKey();
    hint.textContent = !/^\d{4}-\d{2}-\d{2}$/.test(v) ? "Choose the day it was delivered."
      : v > today ? "It can't be in the future."
      : v < today ? `Dated ${keyText(v)}. It's added to stock as received that day, and opening counts done after that day are corrected.`
      : "Today. Change it if this was delivered on an earlier day.";
    hint.classList.toggle("is-late", v < today);
  };
  const recDateEl = $('[data-role="recdate"]');
  if (recDateEl) recDateEl.addEventListener("input", syncRecDate);

  ["cam", "file"].forEach((role) => {
    const inp = $(`[data-role="${role}"]`);
    if (!inp) return;
    inp.addEventListener("change", () => {
      const f = inp.files && inp.files[0];
      inp.value = "";
      if (!f) return;
      if (docketUrl) URL.revokeObjectURL(docketUrl);
      docketFile = f;
      docketUrl = URL.createObjectURL(f);
      uploaded = null;
      drawDocket();
    });
  });

  root.addEventListener("click", (e) => {
    const dz = e.target.closest("[data-dkzoom]");
    if (dz) {
      hidePeek();
      const s = dk.list.find((x) => x.id === dz.dataset.dkzoom);
      if (s && s.photo && s.photo.url) zoomDocket(s.photo.url);
      return;
    }
    const du = e.target.closest("[data-dkuse]");
    if (du) {
      if (fromDocket && fromDocket.scanId === du.dataset.dkuse) stopDocket(); else useDocket(du.dataset.dkuse);
      return;
    }
    if (e.target.closest("[data-dkclear]")) { stopDocket(); return; }
    if (e.target.closest("[data-dkmore]")) { dk.showAll = !dk.showAll; drawDockets(); return; }
    const b = e.target.closest("[data-act]");
    if (!b || !root.contains(b)) return;
    const act = b.dataset.act;
    if (["all", "plus", "minus", "add", "rm", "drop-extra"].includes(act)) edited = true;
    const l = lineOf(b);
    const s = l && state.get(l.key);
    if (act === "all") po.lines.forEach((x) => { if (left(x)) setArrived(x, left(x)); });
    else if (act === "plus") setArrived(l, s.arrived + 1);
    else if (act === "minus") setArrived(l, s.arrived - 1);
    else if (act === "add") {
      s.rows.push(newRow(home(l), Math.max(0, s.arrived * l.packSize - sumOf(s)), placeHome(l)));
      drawSplits(l);
      const rows = cardOf(l).querySelectorAll('[data-f="batch"]');
      if (rows.length) rows[rows.length - 1].focus();
    } else if (act === "rm") {
      s.rows.splice(+b.closest(".rcv-pa-row").dataset.i, 1);
      drawSplits(l);
    } else if (act === "drop-extra") {
      extras.splice(extras.indexOf(l), 1);
      state.delete(l.key);
      drawExtras();
      drawSum();
    } else if (act === "zoom") b.closest(".rcv-photo").classList.toggle("is-zoom");
    else if (act === "clear-docket") {
      if (docketUrl) URL.revokeObjectURL(docketUrl);
      docketFile = null; docketUrl = ""; uploaded = null;
      drawDocket();
    } else if (act === "save") submit();
  });

  root.addEventListener("input", (e) => {
    const t = e.target;
    const f = t.dataset && t.dataset.f;
    if (!f) return;
    const l = lineOf(t);
    if (!l) return;
    edited = true;
    const s = state.get(l.key);
    if (f === "arrived") return setArrived(l, int(t.value), true);
    const rowEl = t.closest(".rcv-pa-row[data-i]");
    const r = rowEl && s.rows[+rowEl.dataset.i];
    if (!r) return;
    if (f === "q") {
      const loc = t.dataset.loc;
      r.q[loc] = int(t.value);
      // One row, two storages: the other box takes the rest
      if (s.rows.length === 1 && LOCATIONS.length === 2 && t.value !== "") {
        const other = LOCATIONS.find((o) => o.key !== loc).key;
        r.q[other] = Math.max(0, s.arrived * l.packSize - r.q[loc]);
        const oi = rowEl.querySelector(`[data-loc="${other}"]`);
        if (oi) oi.value = r.q[other];
      }
    } else r[f] = t.value;
    drawCheck(l);
  });

  // Clicking into a number box selects it, so typing replaces the 0
  root.addEventListener("focusin", (e) => {
    if (e.target.matches('[data-f="q"], [data-f="arrived"]')) e.target.select();
  });

  async function submit() {
    if (busy) return;
    const btn = $('[data-act="save"]');
    const picked = po.lines.map((l) => ({ l, s: state.get(l.key) })).filter((x) => x.s.arrived > 0);
    const extraPicked = extras.map((l) => ({ l, s: state.get(l.key) })).filter((x) => x.s.arrived > 0);
    const close = $('[data-role="close"]').checked;
    if (!picked.length && !extraPicked.length && !close) return toast("Enter what arrived first, or tick “Nothing more is coming”.", true);
    const rd = $('[data-role="recdate"]');
    const receivedDate = rd ? rd.value : dayKey();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedDate) || receivedDate > dayKey()) return toast("Check the date received. It can't be in the future.", true);
    if (po.orderDate && receivedDate < po.orderDate) return toast("The date received can't be before the order date.", true);

    for (const { l, s } of [...picked, ...extraPicked]) {
      if (!l.productId) continue;
      const need = s.arrived * l.packSize, put = sumOf(s);
      if (put !== need) return toast(`${l.name}: ${plural(need, l.stockUnit)} arrived, but ${put} have been put away.`, true);
      if (tracked(l)) {
        const label = batchName(prod.get(l.productId)).toLowerCase();
        const card = cardOf(l);
        const badDate = card && [...card.querySelectorAll('[data-f="expiry"]')].some((i) => i.validity && i.validity.badInput);
        if (badDate) return toast(`${l.name}: an expiry date doesn't exist. Check the day (e.g. September has 30 days).`, true);
        if (s.rows.some((r) => rowQty(r) && !String(r.batch).trim())) return toast(`${l.name}: enter the ${label} number.`, true);
        if (s.rows.some((r) => rowQty(r) && !r.expiry)) return toast(`${l.name}: enter the expiry date.`, true);
      }
    }
    const expired = [...picked, ...extraPicked].filter(({ l, s }) => tracked(l) && s.rows.some((r) => rowQty(r) && expiryState(r.expiry) === "expired"));
    if (expired.length && !confirm(`${expired.map((x) => x.l.name).join(", ")}: an expiry date has already passed. Receive anyway?`)) return;
    const over = picked.filter(({ l, s }) => s.arrived > left(l));
    if (over.length && !confirm(`More arrived than was still to come for ${over.map((x) => x.l.name).join(", ")}. Receive anyway?`)) return;
    if (close && !confirm("Close this order? Anything not delivered won't be expected any more.")) return;
    // Scanned dockets linked to this order that aren't being used
    const unused = dk.list.filter((d) => d.poId === po.id && !(fromDocket && fromDocket.scanId === d.id));
    if (!fromDocket && unused.length && (picked.length || extraPicked.length)
      && !confirm(`A scanned docket is linked to ${po.number || "this order"}, but it isn't being used. Receive without it?\n\n`
        + "To use it, press Cancel, then Use this docket under Scanned dockets.")) return;
    if (!docketFile && !uploaded && !unused.length && (picked.length || extraPicked.length)
      && !confirm("No docket photo has been added. Receive without one?")) return;

    busy = true;
    btn.disabled = true;
    try {
      if (docketFile && !uploaded) {
        btn.textContent = "Uploading docket…";
        uploaded = await uploadDocket(po.id, docketFile);       // kept, so a retry doesn't upload twice
      }
      // A docket chosen here that isn't linked to this order yet: linked first, so it can't be used twice
      if (fromDocket && fromDocket.scanId && fromDocket.needsLink) {
        btn.textContent = "Linking the docket…";
        try {
          await linkDocketPo(fromDocket.scanId, po);
          fromDocket.needsLink = false;
        } catch (err) {
          if (!(err && err.code === "permission-denied")) throw err;   // e.g. it's already been received
          console.warn("Docket not linked to this order:", err);
        }
      }
      btn.textContent = "Saving…";
      const res = await receivePo(po.id, {
        docketNo: $('[data-role="docketNo"]').value,
        note: $('[data-role="note"]').value,
        docket: uploaded,
        close,
        lines: picked.map(({ l, s }) => ({ key: l.key, arrived: s.arrived, splits: toSplits(s) })),
        extras: extraPicked.map(({ l, s }) => ({ productId: l.productId, qty: s.arrived, text: l.text, splits: toSplits(s) })),
        scanId: fromDocket ? fromDocket.scanId : "",
        receivedBy: fromDocket ? fromDocket.receivedBy : "",
        receivedByUid: fromDocket ? fromDocket.receivedByUid : "",
        receivedAt: fromDocket ? fromDocket.receivedAt : "",
        receivedDate,
      }, staff);
      if (fromDocket && fromDocket.scanId) {
        linkDocketReceipt(fromDocket.scanId, res.receiptId).catch((err) => console.warn("Docket scan not linked to the delivery:", err));
      }
      // Fully received: a linked docket that wasn't used would otherwise wait for this order for ever
      if (res.status === "received" && unused.length) {
        const one = unused.length === 1;
        if (confirm(`${res.number} is now fully received. Mark ${one ? "its linked scanned docket" : `its ${unused.length} linked scanned dockets`} `
          + `as received with this delivery?\n\nPress Cancel to leave ${one ? "it" : "them"} in Inventory → Dockets.`)) {
          await Promise.all(unused.map((d) => linkDocketReceipt(d.id, res.receiptId)
            .catch((err) => console.warn("Docket not marked received:", d.id, err))));
        }
      }
      let done = [];
      try { done = await syncReceivedRequests(res.requestIds, staff); } catch (err) { console.warn("Requests not updated", err); }
      const bd = res.backdated || {};
      toast(`${res.status === "received" ? `${res.number} is fully received` : "Delivery received"}${
        res.late ? `, dated ${keyText(res.late)}` : ""}.${
        bd.lines ? ` ${bd.lines} count line${bd.lines === 1 ? "" : "s"} corrected${bd.closed ? `, ${bd.closed} investigation${bd.closed === 1 ? "" : "s"} closed` : ""}.` : ""}${
        done.length ? ` ${done.length} request${done.length === 1 ? "" : "s"} marked Received.` : ""}`);
      if (docketUrl) URL.revokeObjectURL(docketUrl);
      if (opts.onDone) { opts.onDone(res, done); return; }
      location.hash = back;
    } catch (err) {
      console.error(err);
      toast(err.message || "Couldn't receive this delivery.", true);
    } finally {
      busy = false;
      btn.disabled = false;
      btn.textContent = "Receive stock";
    }
  }

  // From the Scanner: what the docket says arrived, its batches and expiries, and where it goes, ready to check
  function applyPrefill(pre) {
    fromDocket = pre;
    const notes = [];   // things to check, shown at the top
    const oldestFirst = (a, b) => (a.expiry || "9999").localeCompare(b.expiry || "9999");

    // The Dermedica form's To Store Rm (Shelf) and To JT, in single items, once per product. A blank one takes the rest.
    const formSplit = (list, total) => {
      if (pre.formType !== "dermedica") return null;   // supplier dockets don't have these columns
      const first = (k) => { const d = list.find((x) => Number.isInteger(x[k]) && x[k] >= 0); return d ? d[k] : null; };
      let shelf = first("toShelf"), jt = first("toJt");
      if (shelf === null && jt === null) {
        // Ticked rather than numbered: all of it goes to the one that's ticked
        const s1 = list.some((x) => x.toShelfTick), j1 = list.some((x) => x.toJtTick);
        if (s1 !== j1) return s1 ? { shelf: total, jt: 0 } : { shelf: 0, jt: total };
        return null;
      }
      if (!shelf && !jt) return null;                  // both blank or 0: nothing written, so it goes where it was ordered for
      if (shelf === null) shelf = Math.max(0, total - jt);
      if (jt === null) jt = Math.max(0, total - shelf);
      return shelf + jt === total ? { shelf, jt } : { bad: true, shelf, jt };
    };

    // Each docket line in single items. A unit read off the docket decides it. Without one (or one that isn't this
    // product's), whichever reading fits what's still to come, and it's flagged to check.
    function stockUnitsFor(list, l, due) {
      const pack = Math.max(1, Number(l.packSize) || 1);
      if (pack === 1) return { units: list.map((d) => d.qty) };
      const known = (d) => sameUnit(d.unit, l.stockUnit) || sameUnit(d.unit, l.orderUnit);
      if (list.every(known)) return { units: list.map((d) => stockUnitsOf(d, l)) };
      const raw = list.reduce((a, d) => a + d.qty, 0);
      const asUnits = raw > due && raw <= due * pack;   // more boxes than are coming, but the right number of single items
      return {
        units: list.map((d) => (known(d) ? stockUnitsOf(d, l) : asUnits ? d.qty : d.qty * pack)),
        guess: `the docket says ${raw} with no unit, so it's read as ${asUnits ? plural(raw, l.stockUnit)
          : `${plural(raw, l.orderUnit)} (${plural(raw * pack, l.stockUnit)})`}. Check the box.`,
      };
    }

    // The next n from the batches, oldest expiry first
    const take = (queue, n) => {
      const out = [];
      while (n > 0 && queue.length) {
        const b = queue[0], k = Math.min(n, b.n);
        out.push({ batch: b.batch, expiry: b.expiry, n: k });
        b.n -= k; n -= k;
        if (!b.n) queue.shift();
      }
      return out;
    };
    // [{ loc, batch, expiry, n }] → rows, one per batch with its Shelf and JT boxes
    const rowsFrom = (parts, tr) => {
      const m = new Map();
      parts.forEach((x) => {
        const k = tr ? `${x.batch}|${x.expiry}` : "-";
        const r = m.get(k) || { ...newRow(x.loc, 0), batch: tr ? x.batch : "", expiry: tr ? x.expiry : "" };
        r.q[x.loc] = int(r.q[x.loc]) + x.n;
        m.set(k, r);
      });
      return [...m.values()];
    };
    const queueOf = (list, units) => list.map((d, i) => ({ batch: String(d.batch || ""), expiry: fullExpiry(d.expiry), n: units[i] }))
      .sort(oldestFirst);
    // The form's split checked against the docket: if it adds up to the docket's number, the docket counts single items
    const unitsAndSplit = (list, l, due, name) => {
      const raw = list.reduce((a, d) => a + d.qty, 0);
      const rawSplit = formSplit(list, raw);
      const u = rawSplit && !rawSplit.bad ? { units: list.map((d) => d.qty) } : stockUnitsFor(list, l, due);
      const total = u.units.reduce((a, n) => a + n, 0);
      const split = rawSplit && !rawSplit.bad ? rawSplit : formSplit(list, total);
      if (u.guess) notes.push(`${name}: ${u.guess}`);
      if (!split && list.some((x) => x.toShelfTick) && list.some((x) => x.toJtTick)) {
        notes.push(`${name}: both the storeroom and Joanna's room are ticked, with no numbers. It's put where it was ordered for: split it below.`);
      }
      if (split && split.bad) {
        notes.push(`${name}: the form says ${split.shelf} to the Shelf and ${split.jt} to JT storage, but ${plural(total, l.stockUnit)} arrived. `
          + "It's put where it was ordered for: check it.");
      }
      return { units: u.units, total, split: split && !split.bad ? split : null };
    };

    // Lines on the order
    const byProduct = new Map();
    (pre.lines || []).forEach((d) => {
      if (d.productId && d.qty > 0) byProduct.set(d.productId, [...(byProduct.get(d.productId) || []), d]);
    });
    let filled = 0;
    byProduct.forEach((list, pid) => {
      const lines = po.lines.filter((x) => x.productId === pid && left(x) > 0);   // can be one for the Shelf and one for JT
      if (!lines.length) return;
      const l0 = lines[0];
      const { units, total, split } = unitsAndSplit(list, l0, lines.reduce((a, x) => a + left(x), 0), l0.name);

      // How many go on each order line, and to which place
      const want = new Map(lines.map((x) => [x.key, { shelf: 0, jt: 0 }]));
      const room = (x) => Math.max(0, left(x) * x.packSize - want.get(x.key).shelf - want.get(x.key).jt);
      if (split) {
        LOCATIONS.forEach(({ key: loc }) => {
          let n = split[loc];
          const order = [...lines.filter((x) => home(x) === loc), ...lines.filter((x) => home(x) !== loc)];
          order.forEach((x, i) => { const k = i === order.length - 1 ? n : Math.min(n, room(x)); want.get(x.key)[loc] += k; n -= k; });
        });
      } else {
        let n = total;
        lines.forEach((x, i) => { const k = i === lines.length - 1 ? n : Math.min(n, room(x)); want.get(x.key)[home(x)] += k; n -= k; });
      }

      // The batches: the Shelf is filled first, so it gets the oldest expiry
      const queue = queueOf(list, units);
      const parts = new Map(lines.map((x) => [x.key, []]));
      LOCATIONS.forEach(({ key: loc }) => lines.forEach((x) => {
        take(queue, want.get(x.key)[loc]).forEach((b) => parts.get(x.key).push({ ...b, loc }));
      }));
      lines.forEach((x) => {
        const n = want.get(x.key).shelf + want.get(x.key).jt;
        if (!n) return;
        // Order units arrived (rounded up). Not a whole number of packs: the "put away" check shows it.
        setArrived(x, Math.max(1, Math.ceil(n / x.packSize)));
        state.get(x.key).rows = rowsFrom(parts.get(x.key), tracked(x));
        drawSplits(x);
        fromTag(x);
        filled++;
      });
    });

    // Extra items (on the docket, not on this order): received in single items, Shelf or JT storage
    const extraBy = new Map();
    (pre.extras || []).forEach((d) => {
      if (prod.get(d.productId) && d.qty > 0) extraBy.set(d.productId, [...(extraBy.get(d.productId) || []), d]);
    });
    extraBy.forEach((list, pid) => {
      const p = prod.get(pid);
      const l = {
        key: `extra_${pid}`, extra: true, productId: pid, name: p.name,
        text: list.map((d) => d.text).filter(Boolean).join(" / "),
        packSize: 1, stockUnit: p.stockUnit, orderUnit: p.stockUnit, loc: p.countWhere === "jt" ? "jt" : "shelf",
        qty: 0, received: 0, dosePer: p.dosePer, doseUnit: p.doseUnit,
      };
      const { units, total, split } = unitsAndSplit(list,
        { packSize: p.packSize, stockUnit: p.stockUnit, orderUnit: p.orderUnit }, 0, `${p.name} (extra)`);
      const where = split || { shelf: 0, jt: 0, [home(l)]: total };
      const queue = queueOf(list, units);
      const parts = [];
      LOCATIONS.forEach(({ key: loc }) => take(queue, where[loc]).forEach((b) => parts.push({ ...b, loc })));
      extras.push(l);
      state.set(l.key, { arrived: total, rows: rowsFrom(parts, p.tracked) });
    });
    drawExtras();
    const dn = $('[data-role="docketNo"]');
    if (dn && pre.docketNumber) dn.value = pre.docketNumber;
    const nt = $('[data-role="note"]');
    if (nt && pre.note) nt.value = pre.note;
    if (pre.photoUrl) uploaded = { path: pre.photoPath || "", url: pre.photoUrl, type: "image" };
    const when = pre.receivedAt ? new Date(pre.receivedAt) : null;
    // Received on the docket on an earlier day: the date follows it
    const rdEl = $('[data-role="recdate"]');
    if (rdEl && when && !isNaN(when) && dayKey(when) < rdEl.value) { rdEl.value = dayKey(when); syncRecDate(); }
    const fill = $('[data-role="fillnote"]');
    if (fill) fill.innerHTML = `<p class="rcv-banner is-info">Filled in from the scanned docket${
      pre.docketNumber ? ` ${esc(pre.docketNumber)}` : ""}${pre.receivedBy ? ` · received by ${esc(pre.receivedBy)}` : ""}${
      when && !isNaN(when) ? ` · ${esc(when.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }))}` : ""}.
      ${filled ? `${filled} line${filled === 1 ? "" : "s"} filled in.` : "None of the docket's products are still to come on this order."}
      ${extras.length ? `${extras.length} extra item${extras.length === 1 ? "" : "s"} not on the order, below.` : ""}
      Check the numbers, then press Receive stock.${split
        ? ` <button type="button" class="rcv-link" data-dkclear>Don't use this docket</button>` : ""}</p>${notes.length
      ? `<p class="rcv-banner is-bad">${notes.map(esc).join("<br>")}</p>` : ""}`;
  }

  // The Scan app: one item at a time, then a short summary with Receive stock
  function guided() {
    const wrap = $(".rcv");
    wrap.classList.add("is-guided");
    let i = 0;
    const photo = uploaded && uploaded.url ? uploaded.url : "";
    const cards = () => [...root.querySelectorAll(".rcv-line")].filter((c) => !c.classList.contains("is-done"));
    wrap.insertAdjacentHTML("afterbegin", `<div class="rcv-gd-top">
        ${photo ? `<button type="button" class="rcv-gd-photo" data-gd="photo" aria-label="See the docket"><img src="${esc(photo)}" alt="" /></button>` : ""}
        <div><strong>${esc(po.supplier.name || "Delivery")}</strong><small>${esc(po.number)}${photo ? " · tap the photo to see the docket" : ""}</small></div></div>
      ${photo ? `<div class="rcv-gd-big" data-role="gdbig" hidden><img src="${esc(photo)}" alt="The docket" data-gd="photo" /></div>` : ""}
      <div class="rcv-gd-steps" data-role="gdsteps"></div>
      <h2 class="rcv-gd-title" data-role="gdtitle"></h2>`);
    const main = $(".rcv-main");
    main.insertAdjacentHTML("afterbegin", '<div data-role="gdsum"></div>');
    main.insertAdjacentHTML("beforeend", `<div class="rcv-gd-nav">
        <button type="button" class="rcv-btn" data-gd="back">Back</button>
        <button type="button" class="rcv-btn rcv-btn--primary" data-gd="next">Next</button></div>`);

    const problem = (l) => {
      const s = state.get(l.key);
      if (!s || !s.arrived || !l.productId) return "";
      const need = s.arrived * l.packSize, put = sumOf(s);
      if (put !== need) return `${plural(need, l.stockUnit)} arrived, but ${put} have been put away. Fix the Shelf and JT storage numbers.`;
      if (tracked(l)) {
        const bn = batchName(prod.get(l.productId)).toLowerCase();
        const card = cardOf(l);
        if (card && [...card.querySelectorAll('[data-f="expiry"]')].some((x) => x.validity && x.validity.badInput)) {
          return "An expiry date doesn't exist. Check the day.";
        }
        if (s.rows.some((r) => rowQty(r) && !String(r.batch).trim())) return `Type the ${bn} number from the box.`;
        if (s.rows.some((r) => rowQty(r) && !r.expiry)) return "Enter the expiry date from the box.";
      }
      return "";
    };
    const summary = () => {
      const got = allLines().filter((l) => (state.get(l.key) || {}).arrived > 0);
      const none = po.lines.filter((l) => left(l) > 0 && !(state.get(l.key) || {}).arrived);
      return `<div class="rcv-gd-sum">${got.map((l) => {
        const s = state.get(l.key);
        const where = LOCATIONS.map((o) => [o.label, s.rows.reduce((a, r) => a + int(r.q[o.key]), 0)])
          .filter(([, q]) => q).map(([lab, q]) => `${lab} ${q}`).join(" · ");
        const b = [...new Set(s.rows.map((r) => r.batch).filter(Boolean))].join(", ");
        return `<div class="rcv-gd-row"><span><strong>${esc(l.name)}</strong>${l.extra ? " <em>extra</em>" : ""}
          <small>${esc([b, where].filter(Boolean).join(" · "))}</small></span><b>${esc(plural(s.arrived * l.packSize, l.stockUnit))}</b></div>`;
      }).join("") || '<p class="muted">Nothing is being received yet. Go back and enter what arrived.</p>'}
        ${none.length ? `<p class="muted">Still to come: ${esc(none.map((l) => l.name).join(", "))}</p>` : ""}</div>`;
    };
    const showStep = () => {
      const list = cards();
      i = Math.max(0, Math.min(i, list.length));
      const sum = i === list.length;
      list.forEach((c, k) => c.classList.toggle("is-cur", k === i));
      wrap.classList.toggle("is-sum", sum);
      $('[data-role="gdsteps"]').innerHTML = [...list, null].map((_, k) => `<i class="${k <= i ? "on" : ""}"></i>`).join("");
      $('[data-role="gdtitle"]').textContent = sum ? "All correct?" : `Check item ${i + 1} of ${list.length}`;
      $('[data-role="gdsum"]').innerHTML = sum ? summary() : "";
      $('[data-gd="next"]').hidden = sum;
      $('[data-gd="back"]').textContent = i === 0 && opts.onBack ? "Back to the camera" : "Back";
      wrap.scrollIntoView({ block: "start" });
    };
    root.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="drop-extra"]')) { showStep(); return; }   // the extras were just drawn again
      const b = e.target.closest("[data-gd]");
      if (!b) return;
      const act = b.dataset.gd;
      if (act === "photo") { const g = $('[data-role="gdbig"]'); if (g) g.hidden = !g.hidden; return; }
      if (act === "back") {
        if (i === 0) { if (opts.onBack) opts.onBack(); return; }
        i--;
        showStep();
        return;
      }
      if (act === "next") {
        const c = cards()[i];
        const l = c && allLines().find((x) => x.key === c.dataset.key);
        const p = l && problem(l);
        if (p) { toast(`${l.name}: ${p}`, true); return; }
        i++;
        showStep();
      }
    });
    showStep();
  }

  const pre = takeDocketPrefill(po.id);
  if (pre && open) applyPrefill(pre);
  drawDocket();
  if (split) drawDockets();
  po.lines.forEach((l) => drawCheck(l));
  if (opts.guided && open) guided();
}

async function mountPicker(root) {
  root.innerHTML = `<div class="rcv">
    ${canOrders() ? '<a class="rcv-back" href="#/inventory/orders">← Purchase orders</a>' : ""}
    <h1>Pending delivery</h1>
    <p class="muted">Choose the order this delivery is for. Its scanned dockets show beside it, so the docket can be matched and the stock received.</p>
    <input class="rcv-search" type="search" placeholder="Search supplier or PO number" data-role="q" />
    <div class="rcv-pick" data-role="list"><p class="muted">Loading…</p></div>
  </div>`;
  const list = root.querySelector('[data-role="list"]');
  let pos, dockets;
  try {
    [pos, dockets] = await Promise.all([
      listPos().then((all) => all.filter((p) => ["sent", "part"].includes(p.status))),
      listWaitingDockets().catch((err) => { console.warn("Scanned dockets not loaded:", err); return []; }),
    ]);
  } catch (e) {
    list.innerHTML = `<p class="rcv-banner is-bad">${esc(e.message || "Couldn't load orders.")}</p>`;
    return;
  }
  const may = docketCountsByPo(pos, dockets);
  const linked = new Map();
  dockets.forEach((d) => { if (d.poId) linked.set(d.poId, (linked.get(d.poId) || 0) + 1); });
  // Orders with a linked docket first, then ones a docket may match, then the rest as they were
  const rank = (p) => (linked.get(p.id) ? 2 : may.get(p.id) ? 1 : 0);
  pos = pos.map((p, i) => ({ p, i })).sort((a, b) => rank(b.p) - rank(a.p) || a.i - b.i).map((x) => x.p);

  const draw = (q = "") => {
    const s = q.trim().toLowerCase();
    const rows = pos.filter((p) => !s || String(p.number || "").toLowerCase().includes(s)
      || String(p.supplier.name || "").toLowerCase().includes(s));
    list.innerHTML = rows.length ? rows.map((p) => {
      const waiting = p.lines.filter((l) => left(l) > 0).length;
      const nLinked = linked.get(p.id) || 0;
      const nMay = Math.max(0, (may.get(p.id) || 0) - nLinked);
      return `<a class="rcv-pick-row" href="#/inventory/receive/${encodeURIComponent(p.id)}">
        <span><strong>${esc(p.supplier.name || "No supplier")}</strong>
          <small>${esc([p.number, p.sentAt && `sent ${niceDate(p.sentAt)}`, p.expectedDate && `expected ${p.expectedDate}`].filter(Boolean).join(" · "))}</small>
          ${nMay ? `<span class="rcv-pick-dk">${nMay === 1 ? "1 scanned docket may match" : `${nMay} scanned dockets may match`}</span>` : ""}</span>
        <span class="muted">${waiting} line${waiting === 1 ? "" : "s"} waiting</span>
        <span class="rcv-chip${nLinked ? " is-dk" : p.status === "part" ? " is-part" : ""}">${esc(deliveryStatus(p, nLinked > 0))}</span></a>`;
    }).join("") : `<p class="muted">${pos.length ? "No order matches that."
      : "No orders are waiting for delivery. An order has to be sent, or marked as sent, before stock can be received on it."}</p>`;
  };
  root.querySelector('[data-role="q"]').addEventListener("input", (e) => draw(e.target.value));
  draw();
}
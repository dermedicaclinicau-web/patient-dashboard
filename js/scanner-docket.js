// Delivery docket result (Scanner → Delivery docket): who sent it, who received it and when, and which open
// purchase order it's for. "Receive this order" saves the docket and opens that order to receive it,
// with the docket's quantities, batches and expiries handed over (sessionStorage "docketPrefill").
// The Dermedica Delivery Docket Form can instead be an internal transfer: JT storage → Shelf, confirmed here.
import { auth } from "./firebase-config.js";
import {
  INV_CATEGORIES, batchName, batchText, plural, unitPlural, listAllLots, findJtLot, transferFromJt, listReleases, locLabel,
} from "./inventory-api.js";
import {
  reviewDocket, rankPos, listOpenPos, poSupplier, staffList, matchStaff, saveDocketScan, markDocketTransferred,
  getScan, updateDocketScan, compareToPo,
} from "./scanner-api.js";
import { listProducts } from "./inventory-api.js";
import { callApi } from "./appointments.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";
import { can } from "./perms.js";
import { deliveryStatus } from "./receive-po.js";
import { settleRescan } from "./scanner-dedupe.js";
import { receivedAtFrom } from "./scanner-rx-auto.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad2 = (n) => String(n).padStart(2, "0");
const localDT = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const niceDate = (key) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(key || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
};
const keyOf = (d) => (d instanceof Date && !isNaN(d) ? `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` : "");
// "today", "yesterday", "12 days ago"
const ago = (key) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  if (!m) return "";
  const now = new Date();
  const days = Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 864e5);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};
// The date box needs a day: "2027-05" → "2027-05-31"
const fullExpiry = (e) => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(e || "")) return e;
  const m = /^(\d{4})-(\d{2})$/.exec(e || "");
  return m ? `${m[1]}-${m[2]}-${pad2(new Date(+m[1], +m[2], 0).getDate())}` : "";
};

const TICK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
// − 4 +: the quantity with a button either side (easier on an iPad than the tiny arrows)
const qtyBox = (i, qty, name) => `<span class="dkx-qty">
    <button type="button" data-dkstep="${i}" data-d="-1" aria-label="One less">−</button>
    <input class="dk-input" type="number" min="0" max="9999" step="1" inputmode="numeric" data-dkq="${i}"
      value="${qty}" aria-label="Quantity of ${esc(name)}" />
    <button type="button" data-dkstep="${i}" data-d="1" aria-label="One more">+</button></span>`;

// app: the Dermedica Scan app (the order first, then the items one at a time on the next screen)
// existing: a docket already saved (from the Scan app), finished here. It's updated rather than saved again.
export function mountDocketResult(el, { photo, photoUrl, result, products, staff, onAgain, onSaved, app = false, existing = null }) {
  const myUid = (auth.currentUser && auth.currentUser.uid) || "";
  const canRecv = can("inventory.receive") || can("inventory.order") || can("inventory.manage");
  const saveLabel = () => (app && !canRecv ? "Save it for the ordering team" : "Save docket only");
  const byId = new Map(products.map((p) => [p.id, p]));
  const review = reviewDocket(result, products);
  const s = { review, pos: [], ranked: [], people: [], poId: "", showAll: false,
    recvUid: myUid, recvAt: localDT(new Date()), fixing: -1, busy: false, posError: "", note: "", big: false,
    // "transfer": the Dermedica form with "Internal transfer from JT store" ticked
    mode: ["transfer", "mixed"].includes(review.transferType) ? "transfer" : "delivery",
    lots: [], lotsError: "", rels: [], scanId: "" };
  // Lines that came from Joanna's room (JT storage) are moved, never received as new stock. The rest are received.
  const anyFromJt = review.lines.some((l) => l.fromJt);
  const setSkips = () => review.lines.forEach((l) => { l.skip = s.mode === "delivery" ? !!l.fromJt : anyFromJt && !l.fromJt; });
  setSkips();
  if (existing) {
    s.saved = { id: existing.id, photoUrl: existing.photoUrl || "", photoPath: existing.photoPath || "" };
    s.scanId = existing.id;
  }

  const selected = () => (s.ranked.find((r) => r.po.id === s.poId) || {}).po || null;
  const idsOn = (po) => new Set(((po && po.lines) || []).map((l) => l.productId).filter(Boolean));
  const rerank = () => { s.ranked = rankPos(s.review, s.pos); };

  async function init() {
    el.innerHTML = '<p class="dk-muted">Reading the docket…</p>';
    const [pos, people, lots, rels] = await Promise.all([
      listOpenPos().catch((err) => {
        console.warn("Open purchase orders didn't load:", err);
        s.posError = err && err.code === "permission-denied"
          ? "You don't have access to purchase orders. Save the docket, and someone on the ordering team can receive it."
          : "Couldn't load the open purchase orders. Check your connection.";
        return [];
      }),
      staffList().catch(() => []),
      listAllLots().catch((err) => {
        console.warn("Stock batches didn't load:", err);
        s.lotsError = "Couldn't load what's in JT storage. Check your connection, then scan again.";
        return [];
      }),
      listReleases(100).then((list) => list.filter((r) => r.status === "pending")).catch(() => []),
    ]);
    s.pos = pos;
    s.people = people;
    s.lots = lots;
    s.rels = rels;
    rerank();
    const top = s.ranked[0];
    // Chosen for them only when it's clear: the PO number is on the docket, or it's that supplier's only open order
    const sameSupplier = s.ranked.filter((r) => r.supplierMatch);
    if (top && (top.numberMatch || (top.supplierMatch && sameSupplier.length === 1))) s.poId = top.po.id;
    const read = matchStaff(s.review.receivedByText, people);
    if (read) s.recvUid = read.id;
    // The handwritten "Received" date, never the printed docket date. Not written: when it was scanned.
    s.recvAt = localDT(receivedAtFrom(s.review, result));
    // A saved docket: what was chosen when it was scanned
    if (existing) {
      if (existing.poId && s.ranked.some((r) => r.po.id === existing.poId)) s.poId = existing.poId;
      if (existing.receivedByUid) s.recvUid = existing.receivedByUid;
      const at = new Date(existing.receivedAt);
      if (!isNaN(at)) s.recvAt = localDT(at);
      s.note = existing.note || "";
    }
    draw();
  }

  const fixHtml = (l, i) => `<select class="fb-select scan-fix" data-dkfixsel="${i}" aria-label="Which product is it?">
      <option value="">Not on the product list</option>
      ${INV_CATEGORIES.map((c) => {
        const g = products.filter((p) => p.category === c.key);
        return g.length ? `<optgroup label="${esc(c.label)}">${g.map((p) =>
          `<option value="${esc(p.id)}"${p.id === l.productId ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</optgroup>` : "";
      }).join("")}
    </select>`;

  /* ---------- New delivery: lines against a purchase order ---------- */

  // The docket against the chosen order, shown once per product (on its first line)
  function vsHtml(l, i) {
    const po = s.mode === "transfer" ? null : selected();
    if (!po || !l.productId || l.skip) return "";
    if (s.review.lines.findIndex((o) => !o.skip && o.productId === l.productId) !== i) return "";
    const x = compareToPo({ lines: s.review.lines.filter((o) => !o.skip) }, po).find((c) => c.productId === l.productId);
    if (!x) return "";
    const [tone, msg] = x.state === "ok" ? ["ok", "Matches the order"]
      : x.state === "short" ? ["warn", `Part delivery: ${x.onDocket} of the ${x.outstanding} still to come. The order stays open for the rest.`]
      : x.state === "over" ? ["warn", `More than ordered: ${x.onDocket} arrived, ${x.outstanding} were still to come`]
      : x.state === "units" ? ["info", `Counted in single items: ${x.onDocket} is ${plural(x.outstanding, x.unit || "pack")} of ${x.packSize}`]
      : x.state === "done" ? ["warn", "Already received in full on this order"] : ["", ""];
    return msg ? `<span class="dkx-vs is-${tone}">${esc(msg)}</span>` : "";
  }

  // extra = on the docket but not on the chosen order (still received, if staff want it)
  const lineHtml = (l, i, extra = false) => {
    const p = byId.get(l.productId);
    const flags = [];
    if (l.skip && l.fromJt) flags.push(["info", "Came from Joanna's room: it's already in stock, so it's moved with Internal transfer, not received here"]);
    else if (extra) {
      if (l.skip) flags.push(["info", "Not being received"]);
      else if (!p) flags.push(["bad", "Choose the product, or tap “Don't receive this”"]);
      else flags.push(["warn", "Extra: not on this order"]);
    } else if (!p) flags.push(["bad", "Not matched to a product"]);
    if (p && !l.skip && !l.fixed && l.conf < 0.6) flags.push(["warn", "Check this is the right product"]);
    if (p && !l.skip && !l.fixed && l.codeClash) {
      flags.push(["warn", `The code ${l.code} belongs to ${(byId.get(l.codeClash) || {}).name || "another product"}: check which it is`]);
    }
    if (!l.skip && l.qtyCheck) flags.push(["warn", `The batch quantities don't add up: ${l.qtyCheck}`]);
    if (!l.skip && !l.qty) flags.push(["warn", "None supplied (back-ordered?)"]);
    if (p && p.tracked && !l.skip && l.qty) {
      if (!String(l.batch || "").trim()) flags.push(["warn", `${batchName(p)} not read: enter it from the docket`]);
      if (l.expiry && !fullExpiry(l.expiry)) flags.push(["warn", `Expiry read as “${l.expiry}”: enter it below`]);
      else if (!l.expiry) flags.push(["warn", "Expiry not read: enter it from the docket"]);
    }
    const bad = flags.some((f) => f[0] === "bad");
    const name = p ? p.name : "this line";
    return `<div class="dk-row${l.skip ? " is-skip" : bad ? " is-bad" : flags.length ? " is-warn" : ""}" data-row="${i}">
      <div class="dk-main">
        <button type="button" class="scan-name" data-dkfix="${i}">${esc(p ? p.name : "Not matched")}<small>change</small></button>
        <small>${esc(l.text)}${l.code ? ` · ${esc(l.code)}` : ""}${l.count > 1 ? ` · ${l.count} lines on the docket` : ""}${
          l.edited ? ' <em class="dk-edited">edited</em>' : ""}</small>
        ${flags.length || extra ? `<div class="dk-tagline">${flags.map(([t, m]) => `<span class="scan-flag is-${t}">${esc(m)}</span>`).join("")}${
          extra ? `<button type="button" class="scan-pat-btn dk-skip" data-dkskip="${i}">${l.skip ? "Receive this after all" : "Don't receive this"}</button>` : ""}</div>` : ""}
        ${extra ? "" : vsHtml(l, i)}
        ${s.fixing === i ? fixHtml(l, i) : ""}
      </div>
      ${l.skip ? "" : `<div class="dk-fields">
        <div class="dk-f dk-f-qty"><span>Qty${l.unit ? ` <small>${esc(l.unit)}</small>` : ""}</span>${qtyBox(i, l.qty, name)}</div>
        ${p && p.tracked ? `
        <label class="dk-f dk-f-batch"><span>${esc(batchName(p))}</span>
          <input class="dk-input" maxlength="40" autocapitalize="characters" autocomplete="off" data-dkb="${i}"
            value="${esc(l.batch)}" placeholder="–" aria-label="${esc(batchName(p))} of ${esc(name)}" /></label>
        <label class="dk-f dk-f-exp"><span>Expiry</span>
          <input class="dk-input" type="date" data-dke="${i}" value="${esc(fullExpiry(l.expiry))}" aria-label="Expiry of ${esc(name)}" /></label>` : ""}
      </div>`}
    </div>`;
  };
  // Which docket lines are on the chosen order, and which are extra
  const splitLines = (po) => {
    const rows = s.review.lines.map((l, i) => ({ l, i }));
    if (!po) return { main: rows, extra: [] };
    const on = idsOn(po);
    const isOn = ({ l }) => !!l.productId && on.has(l.productId);
    return { main: rows.filter(isOn), extra: rows.filter((x) => !isOn(x)) };
  };

  const poHtml = (r, best = false) => {
    const po = r.po;
    const n = (po.lines || []).length;
    const docketProducts = s.review.lines.filter((l) => l.productId).length;
    const tags = [r.numberMatch && "PO number on the docket", r.supplierMatch && "Same supplier",
      r.hits && `${r.hits} of ${docketProducts} docket products on it`].filter(Boolean);
    // Who ordered it and when: whoever receives it often isn't the person who sent it
    const orderKey = po.orderDate || keyOf(po.createdAt);
    const ordered = orderKey ? `Ordered ${niceDate(orderKey)} (${ago(orderKey)})${po.createdBy ? ` by ${po.createdBy}` : ""}` : "";
    const sentKey = po.sentDate || keyOf(po.sentAt);
    const sent = sentKey ? `Sent ${niceDate(sentKey)}${po.sentBy ? ` by ${po.sentBy}` : ""}${po.sentVia ? ` · ${po.sentVia}` : ""}` : "";
    const facts = [po.expectedDate && `Needed by ${niceDate(po.expectedDate) || po.expectedDate}`,
      `${n} line${n === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
    return `<label class="dk-po${po.id === s.poId ? " is-on" : ""}" data-dkcard="${esc(po.id)}">
      <input type="radio" name="dk-po" value="${esc(po.id)}" data-dkpo${po.id === s.poId ? " checked" : ""} />
      <span class="dk-po-txt">
        <span class="dk-po-title"><strong>${esc(po.number || "Purchase order")}</strong><span>${esc(poSupplier(po) || "No supplier")}</span>
          <em class="dk-po-st${po.status === "part" ? " is-part" : ""}">${esc(deliveryStatus(po))}</em>${
          best ? '<em class="dkx-best">Best match</em>' : ""}</span>
        ${ordered ? `<small class="dk-po-who">${esc(ordered)}</small>` : ""}
        ${sent ? `<small class="dk-po-who">${esc(sent)}</small>` : ""}
        <small>${esc(facts)}</small>
        ${tags.length ? `<span class="dk-tags">${tags.map((t) => `<em>${esc(t)}</em>`).join("")}</span>` : ""}
        ${n ? `<button type="button" class="dk-po-see" data-dkpeek="${esc(po.id)}" aria-expanded="false">See items</button>` : ""}
      </span>
    </label>`;
  };

  /* ---------- The items on an order: hover a card, or tap "See items" ---------- */
  let peek = null, peekId = "", peekTimer = 0, peekPinned = false;
  const canHover = () => window.matchMedia("(hover: hover)").matches;

  function peekHtml(po) {
    const onDocket = new Set(s.review.lines.filter((l) => !l.skip && l.productId).map((l) => l.productId));
    const on = idsOn(po);
    const rows = (po.lines || []).map((l) => {
      const p = byId.get(l.productId);
      const name = l.name || l.productName || (p && p.name) || "An item";
      const qty = Number(l.qty) || 0;
      const left = Math.max(0, qty - (Number(l.received) || 0));
      const sub = [l.loc && `For ${locLabel(l.loc)}`, l.supplierCode && `Code ${l.supplierCode}`].filter(Boolean).join(" · ");
      return `<li><span class="dk-peek-name"><b>${esc(name)}</b>${l.productId && onDocket.has(l.productId)
          ? '<em class="dk-peek-on">On the docket</em>' : ""}${sub ? `<small>${esc(sub)}</small>` : ""}</span>
        <span class="dk-peek-n${left ? "" : " is-done"}">${left
          ? esc(`${left} of ${plural(qty, l.orderUnit || "item")} to come`) : "All received"}</span></li>`;
    }).join("");
    const notOn = [...new Set(s.review.lines.filter((l) => !l.skip && l.qty > 0 && !(l.productId && on.has(l.productId)))
      .map((l) => (byId.get(l.productId) || {}).name || l.text).filter(Boolean))];
    return `<div class="dk-peek-h"><strong>${esc(po.number || "Purchase order")}</strong>
        <span>${esc(poSupplier(po) || "No supplier")}</span>
        <em class="dk-po-st${po.status === "part" ? " is-part" : ""}">${esc(deliveryStatus(po))}</em>
        <button type="button" class="dk-peek-x" data-peekx aria-label="Close">×</button></div>
      ${rows ? `<ul class="dk-peek-list">${rows}</ul>` : '<p class="dk-muted">No items on this order.</p>'}
      ${notOn.length ? `<p class="dk-peek-extra"><b>On the docket, not on this order:</b> ${esc(notOn.slice(0, 4).join(", "))}${
        notOn.length > 4 ? ` and ${notOn.length - 4} more` : ""}</p>` : ""}`;
  }

  function hidePeek() {
    clearTimeout(peekTimer);
    if (!peek) return;
    peek.remove();
    peek = null;
    peekId = "";
    peekPinned = false;
    el.querySelectorAll(".dk-po.is-peek").forEach((c) => c.classList.remove("is-peek"));
    el.querySelectorAll("[data-dkpeek]").forEach((b) => b.setAttribute("aria-expanded", "false"));
    document.removeEventListener("pointerdown", peekOutside, true);
    document.removeEventListener("keydown", peekKey);
    window.removeEventListener("scroll", peekScroll, true);
    window.removeEventListener("resize", hidePeek);
  }
  function peekOutside(e) { if (peek && !peek.contains(e.target) && !e.target.closest(".dk-po")) hidePeek(); }
  function peekKey(e) { if (e.key === "Escape") hidePeek(); }
  function peekScroll(e) { if (peek && !peek.contains(e.target)) hidePeek(); }

  // Beside the card's empty right side on wide screens; otherwise beside or under it. Phones: docked at the bottom (CSS).
  function placePeek(card) {
    if (window.innerWidth <= 640) return;
    const r = card.getBoundingClientRect(), w = peek.offsetWidth, h = peek.offsetHeight, m = 12, gap = 10;
    let left, top = r.top + 8;
    if (r.width >= w + 340) left = r.right - w - 10;
    else if (window.innerWidth - r.right >= w + gap + m) left = r.right + gap;
    else if (r.left >= w + gap + m) left = r.left - w - gap;
    else {
      left = Math.min(Math.max(m, r.left), window.innerWidth - w - m);
      top = r.bottom + 6;
      if (top + h > window.innerHeight - m) top = r.top - h - 6;
    }
    top = Math.min(Math.max(m, top), Math.max(m, window.innerHeight - h - m));
    Object.assign(peek.style, { left: `${left}px`, top: `${top}px` });
  }

  function showPeek(id, card, pinned = false) {
    const x = s.ranked.find((r) => r.po.id === id);
    if (!x || !card || !el.isConnected) return;
    if (peek && peekId === id) { if (pinned) peekPinned = true; return; }
    hidePeek();
    peek = document.createElement("div");
    peek.className = "dk-peek";
    peek.setAttribute("role", "dialog");
    peek.setAttribute("aria-label", `Items on ${x.po.number || "this order"}`);
    peek.innerHTML = peekHtml(x.po);
    document.body.appendChild(peek);
    peekId = id;
    peekPinned = pinned;
    card.classList.add("is-peek");
    const btn = card.querySelector("[data-dkpeek]");
    if (btn) btn.setAttribute("aria-expanded", "true");
    placePeek(card);
    peek.addEventListener("click", (e) => { if (e.target.closest("[data-peekx]")) hidePeek(); });
    peek.addEventListener("mouseenter", () => clearTimeout(peekTimer));
    peek.addEventListener("mouseleave", (e) => {
      if (peekPinned || card.contains(e.relatedTarget)) return;
      peekTimer = setTimeout(hidePeek, 150);
    });
    document.addEventListener("pointerdown", peekOutside, true);
    document.addEventListener("keydown", peekKey);
    window.addEventListener("scroll", peekScroll, true);
    window.addEventListener("resize", hidePeek);
  }

  el.addEventListener("mouseover", (e) => {
    if (!canHover()) return;
    const card = e.target.closest && e.target.closest(".dk-po[data-dkcard]");
    if (!card) return;
    clearTimeout(peekTimer);
    if (card.dataset.dkcard === peekId) return;
    peekTimer = setTimeout(() => showPeek(card.dataset.dkcard, card), 200);   // a moment, so it doesn't flicker as the mouse passes
  });
  el.addEventListener("mouseout", (e) => {
    const card = e.target.closest && e.target.closest(".dk-po[data-dkcard]");
    if (!card || card.contains(e.relatedTarget) || (peek && peek.contains(e.relatedTarget))) return;
    clearTimeout(peekTimer);
    if (peekId === card.dataset.dkcard && !peekPinned) peekTimer = setTimeout(hidePeek, 150);
  });
  window.addEventListener("hashchange", hidePeek, { once: true });

  // Two lines on the button: what it does, then which order
  const receiveLabel = (po) => (app
    ? `<span>Next: check the items</span><small>${esc(po ? po.number || "this order" : "Choose the order first")}</small>`
    : `<span>Receive stock</span><small>${esc(po ? po.number || "this order" : "Choose an order")}</small>`);

  // Which order: the best matches first, the rest behind "Show more"
  function posBody(po) {
    if (s.posError) return `<p class="scan-err">${esc(s.posError)}</p>`;
    if (!s.ranked.length) return '<p class="dk-muted">There are no open purchase orders (sent or part received).</p>';
    const near = s.ranked.filter((x) => x.numberMatch || x.supplierMatch || x.hits);
    const base = near.length ? near : s.ranked;
    let list = s.showAll ? s.ranked : base.slice(0, 3);
    const chosen = po && !list.some((x) => x.po.id === po.id) ? s.ranked.find((x) => x.po.id === po.id) : null;
    if (chosen) list = [chosen, ...list];
    const best = s.ranked[0].score > 0 ? s.ranked[0].po.id : "";
    const more = s.ranked.length - list.length;
    const docketIds = new Set(s.review.lines.map((l) => l.productId).filter(Boolean));
    const toCome = po ? (po.lines || []).filter((l) => l.productId && !docketIds.has(l.productId)) : [];
    return `${app ? '<p class="dk-muted dk-hint">The best match is picked for you. Tap another one if it\'s wrong.</p>' : ""}
      <div class="dk-pos">${list.map((x) => poHtml(x, x.po.id === best)).join("")}</div>
      ${more > 0 ? `<button type="button" class="scan-pat-btn dk-more" data-dk="all">Show ${more} more open order${more === 1 ? "" : "s"}</button>`
        : s.showAll && s.ranked.length > 3 ? '<button type="button" class="scan-pat-btn dk-more" data-dk="fewer">Show fewer</button>' : ""}
      ${toCome.length ? `<p class="dk-muted dk-tocome"><strong>Still to come on ${esc(po.number || "this order")}:</strong> ${toCome.map((l) =>
          esc(l.name || l.productName || (byId.get(l.productId) || {}).name || "a product")).join(", ")}</p>` : ""}`;
  }

  // What the docket says: the lines on the order, then anything extra in the box
  function linesBody(po) {
    const r = s.review;
    if (!r.lines.length) return '<p class="scan-err">No product lines were read. Try a closer photo of the docket.</p>';
    const { main, extra } = splitLines(po);
    const tracked = r.lines.some((l) => (byId.get(l.productId) || {}).tracked);
    const html = `${main.length ? `<p class="dk-muted dk-hint">${tracked
          ? "Check the quantities, and the batch and expiry where asked, against the docket. Fix anything misread."
          : "Check the quantities against the docket and fix anything misread."}${po ? "" : " Choose the order to compare them with what was ordered."}</p>
        <div class="dk-list">${main.map(({ l, i }) => lineHtml(l, i)).join("")}</div>`
        : `<p class="dk-muted">None of the docket's items are on ${esc(po.number || "this order")}. Check it's the right order.</p>`}
      ${extra.length ? `
        <h3 class="dk-h dk-h-extra">Extra items <small>${extra.length}</small></h3>
        <p class="dk-muted dk-hint">These aren't on ${esc(po.number || "this order")}, but they came in the box. They're still received
          into stock, and you choose Shelf or JT storage on the next screen. Tap “Don't receive this” for freight, samples
          or anything you don't stock.</p>
        <div class="dk-list dk-list-extra">${extra.map(({ l, i }) => lineHtml(l, i, true)).join("")}</div>` : ""}`;
    if (!app) return html;
    const waiting = po && extra.some(({ l }) => !l.skip && !l.productId && l.qty > 0);
    return `<details class="dk-app-lines"${waiting ? " open" : ""}><summary>${r.lines.length} line${r.lines.length === 1 ? "" : "s"} read from the docket</summary>${html}</details>
      ${canRecv ? '<p class="dk-muted dk-hint">You check each item, its batch and expiry on the next screen.</p>' : ""}`;
  }
  
  /* ---------- Internal transfer: JT storage → Shelf ---------- */

  // Each docket line matched to a JT storage batch. Lines hitting the same batch share what's there.
  // state: "ok" (can move), "bad" (fix before moving) or "skip" (not being moved)
  function transferPlans() {
    const used = new Map();
    return s.review.lines.map((l, i) => {
      const p = byId.get(l.productId) || null;
      if (l.skip) return { i, l, p, state: "skip",
        msg: anyFromJt && !l.fromJt ? "Not from Joanna's room on the form: it's received as a new delivery next" : "" };
      if (!p) return { i, l, p, state: "bad", msg: "Choose the product, or tap “Don't move this”" };
      const f = findJtLot(p, s.lots, l.batch, l.expiry);
      // No batch on the form (it usually has none): the only batch in JT storage is used, and flagged to check
      const noBatch = !String(l.batch || "").trim();
      const auto = !l.jtLot && !f.match && noBatch && p.tracked && f.options.length === 1 ? f.options[0] : null;
      const lot = l.jtLot ? f.options.find((x) => x.id === l.jtLot) || null : f.match || auto;
      if (!l.qty) return { i, l, p, f, lot, state: "skip", msg: "Quantity is 0, so nothing moves" };
      const bn = batchName(p);
      if (!lot) {
        return { i, l, p, f, state: "bad", msg: !f.options.length ? `There's no ${p.name} in JT storage.`
          : f.sameBatch.length ? `${bn} ${l.batch} is in JT storage, but with a different expiry. Choose it below.`
          : noBatch ? `${bn} isn't on the form, and JT storage has ${f.options.length}. Check the box and choose which one was moved.`
          : `${bn} ${l.batch} isn't in JT storage. Choose the one that was moved.` };
      }
      const total = (used.get(lot.id) || 0) + l.qty;
      used.set(lot.id, total);
      if (total > lot.qty) {
        return { i, l, p, f, lot, state: "bad",
          msg: `JT storage only has ${plural(lot.qty, p.stockUnit)}${p.tracked ? ` of ${lot.batch}` : ""}. Check the quantity.` };
      }
      return { i, l, p, f, lot, state: "ok", left: lot.qty - total, picked: !!l.jtLot, auto: !!auto && lot === auto };
    });
  }

  // The Qty column against the batch lines read for it, per product
  function qtyWarnings() {
    const m = new Map();
    s.review.lines.forEach((l) => {
      if (!l.productId || l.skip || l.formQty === null || l.formQty === undefined) return;
      const x = m.get(l.productId) || { form: l.formQty, sum: 0 };
      x.sum += l.qty;
      m.set(l.productId, x);
    });
    return m;
  }

  const tLineHtml = (pl, qw, shown) => {
    const { l, i, p } = pl;
    const flags = [];
    if (pl.state === "bad") flags.push(["bad", pl.msg]);
    else if (pl.state === "skip") flags.push(["info", pl.msg || "Not being moved"]);
    else flags.push(["ok", `JT storage → Shelf · ${pl.left} left in JT storage${p.tracked ? ` (${pl.lot.batch})` : ""}`]);
    if (pl.state === "ok" && pl.picked) flags.push(["warn", `${batchName(p)} chosen by hand`]);
    if (pl.state === "ok" && pl.auto) {
      flags.push(["warn", `${batchName(p)} not on the form: the only one in JT storage (${pl.lot.batch || "no number"}) is used. Check the box`]);
    }
    const w = p && !shown.has(p.id) ? qw.get(p.id) : null;
    if (p) shown.add(p.id);
    if (w && w.form !== w.sum) flags.push(["warn", `The Qty column says ${w.form}, but the ${batchName(p).toLowerCase()} lines add up to ${w.sum}`]);
    if (p && !l.skip && !l.fixed && l.conf < 0.6) flags.push(["warn", "Check this is the right product"]);
    const opts = pl.f ? pl.f.options : [];
    const read = [l.batch && `${p ? batchName(p) : "Batch"} ${l.batch}`, l.expiry && `Exp ${niceDate(fullExpiry(l.expiry)) || l.expiry}`]
      .filter(Boolean).join(" · ");
    const cls = pl.state === "skip" ? " is-skip" : pl.state === "bad" ? " is-bad" : flags.some((f) => f[0] === "warn") ? " is-warn" : "";
    const name = p ? p.name : "this line";
    return `<div class="dk-row${cls}" data-row="${i}">
      <div class="dk-main">
        <button type="button" class="scan-name" data-dkfix="${i}">${esc(p ? p.name : "Not matched")}<small>change</small></button>
        <small>${esc(l.text)}${read ? ` · Read: ${esc(read)}` : ""}${l.edited ? ' <em class="dk-edited">edited</em>' : ""}</small>
        ${flags.map(([t, m]) => `<span class="scan-flag is-${t}">${esc(m)}</span>`).join("")}
        <button type="button" class="scan-pat-btn dk-skip" data-dkskip="${i}">${l.skip ? "Move this after all" : "Don't move this"}</button>
        ${s.fixing === i ? fixHtml(l, i) : ""}
      </div>
      ${l.skip ? "" : `<div class="dk-fields">
        <div class="dk-f dk-f-qty"><span>Qty${p ? ` <small>${esc(unitPlural(p.stockUnit))}</small>` : ""}</span>${qtyBox(i, l.qty, name)}</div>
        ${p && p.tracked && opts.length ? `<label class="dk-f dk-f-jt"><span>${esc(batchName(p))} in JT storage</span>
          <select class="dk-input" data-dkjt="${i}" aria-label="${esc(batchName(p))} in JT storage for ${esc(name)}">
            ${pl.lot ? "" : '<option value="" selected>Choose…</option>'}
            ${opts.map((o) => `<option value="${esc(o.id)}"${pl.lot && pl.lot.id === o.id ? " selected" : ""}>${
              esc(`${o.batch || "No number"} · Exp ${niceDate(o.expiry) || "none"} · ${o.qty} in JT`)}</option>`).join("")}
          </select></label>` : ""}
      </div>`}
    </div>`;
  };

  const canMove = (plans) => plans.some((x) => x.state === "ok") && !plans.some((x) => x.state === "bad");
  const moveLabel = (plans) => {
    const bad = plans.filter((x) => x.state === "bad").length;
    const n = plans.filter((x) => x.state === "ok").reduce((a, x) => a + x.l.qty, 0);
    return `<span>Move to the Shelf</span><small>${bad ? `${bad} line${bad === 1 ? "" : "s"} to fix` : plural(n, "item")}</small>`;
  };

  function transferBody() {
    const r = s.review;
    if (!r.lines.length) return '<p class="scan-err">No product lines were read. Try a closer photo of the form.</p>';
    if (s.lotsError) return `<p class="scan-err">${esc(s.lotsError)}</p>`;
    const plans = transferPlans();
    const qw = qtyWarnings();
    const shown = new Set();
    const pids = new Set(plans.filter((x) => x.state === "ok").map((x) => x.p.id));
    const waiting = s.rels.filter((rl) => pids.has(rl.productId));
    return `<p class="dk-muted dk-hint">Each line is matched to the same batch in JT storage. Check the quantities and batches against the form.
        Nothing moves until you confirm.</p>
      <div class="dk-list">${plans.map((pl) => tLineHtml(pl, qw, shown)).join("")}</div>
      ${waiting.length ? `<p class="dk-muted dk-tocome"><strong>Waiting JT storage requests:</strong> ${waiting.map((w) =>
        esc(`${w.requestedBy}: ${plural(w.qty, w.unit)} ${w.productName}`)).join(", ")}. Any this move fully covers are approved
        when you confirm (oldest first), and the person who asked is emailed.</p>` : ""}`;
  }

  // Typing a quantity: every line's status updates (they can share a batch) without touching the boxes
  function refreshTransfer() {
    const plans = transferPlans();
    const qw = qtyWarnings();
    const shown = new Set();
    plans.forEach((pl) => {
      const rowEl = el.querySelector(`.dk-row[data-row="${pl.i}"]`);
      if (!rowEl) return;
      const tmp = document.createElement("div");
      tmp.innerHTML = tLineHtml(pl, qw, shown);
      const fresh = tmp.firstElementChild;
      rowEl.className = fresh.className;
      rowEl.querySelector(".dk-main").replaceWith(fresh.querySelector(".dk-main"));
    });
    const btn = el.querySelector('[data-dk="move"]');
    if (btn && !s.busy) { btn.innerHTML = moveLabel(plans); btn.disabled = !canMove(plans); }
    refreshBar();
  }

  /* ---------- The screen ---------- */

  // The Dermedica form: a new delivery, or stock moved from JT storage to the Shelf
  const showMode = () => s.review.formType === "dermedica" || s.mode === "transfer";
  const modeBody = () => {
    const r = s.review;
    const ticked = r.transferType === "transfer" ? "every item came from Joanna's room (JT storage)"
      : r.transferType === "mixed" ? "some items came from Joanna's room. They're moved first, then the rest are received here"
      : r.transferType === "delivery" ? "New delivery from Supplier" : "";
    const btn = (m, label, sub) => `<button type="button" class="dk-mode-btn${s.mode === m ? " is-on" : ""}" data-dkmode="${m}"
      aria-pressed="${s.mode === m}"><strong>${label}</strong><small>${sub}</small></button>`;
    return `<div class="dk-mode-btns">${btn("delivery", "New delivery", "From a supplier, against an order")}${
        btn("transfer", "Internal transfer", "JT storage to the Shelf")}</div>
      <p class="dk-muted dkx-modenote">${ticked ? `On the form: ${esc(ticked)}. Change it here if that's wrong.`
        : "Neither box looked ticked on the form. Choose one."}</p>`;
  };

  // One step: a number (a tick once it's done), its title, then what goes in it
  const stepHtml = (n, title, done, body, key = "") => `<section class="dkx-step${done ? " is-done" : ""}"${key ? ` data-step="${key}"` : ""}>
      <header><span class="dkx-num" aria-hidden="true">${done ? TICK : n}</span><h3>${esc(title)}</h3></header>
      ${body}
    </section>`;

  const whoBody = (people, transfer) => `<div class="dk-recv">
        <label class="dk-field"><span class="lh-label">${transfer ? "Moved by" : "Received by"}</span>
          <select class="dk-input" data-dkrecv>${people.map((p) =>
            `<option value="${esc(p.id)}"${p.id === s.recvUid ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select>
          ${s.review.receivedByText ? `<small class="dk-muted">Written on the form: “${esc(s.review.receivedByText)}”</small>` : ""}
        </label>
        <label class="dk-field"><span class="lh-label">Date and time</span>
          <input type="datetime-local" class="dk-input" data-dkat value="${esc(s.recvAt)}" /></label>
      </div>
      <label class="dk-field dk-note"><span class="lh-label">Note (optional)</span>
        <textarea class="dk-input" data-dknote rows="2" maxlength="1000" placeholder="e.g. 1 box damaged">${esc(s.note)}</textarea></label>`;

  // Every line has its product, or has been set aside
  const linesOk = () => s.review.lines.length > 0 && s.review.lines.every((l) => l.skip || !!byId.get(l.productId));

  // The left side of the bottom bar: what will happen
  function barSum(po, plans, transfer) {
    let main, sub, warn = false;
    if (transfer) {
      const go = plans.filter((x) => x.state === "ok");
      const bad = plans.filter((x) => x.state === "bad").length;
      main = go.length ? `${plural(go.reduce((a, x) => a + x.l.qty, 0), "item")} to move to the Shelf` : "Nothing to move yet";
      sub = bad ? `${bad} line${bad === 1 ? "" : "s"} to fix first` : "From JT storage";
      warn = bad > 0;
    } else {
      const got = s.review.lines.filter((l) => !l.skip && l.productId && l.qty > 0);
      const fix = s.review.lines.filter((l) => !l.skip && !l.productId && l.qty > 0).length;
      const forTeam = app && !canRecv;
      main = got.length ? `${plural(got.length, "product")}, ${plural(got.reduce((a, l) => a + l.qty, 0), "item")} on the docket` : "Nothing to receive yet";
      sub = !po ? (forTeam ? "Saved for the ordering team to receive" : "Choose the order first")
        : fix ? `${fix} line${fix === 1 ? "" : "s"} to fix first` : `Against ${po.number || "the chosen order"}`;
      warn = (!po && !forTeam) || fix > 0;
    }
    return `<div class="dkx-bar-sum" data-role="barsum"><strong>${esc(main)}</strong><small${warn ? ' class="is-warn"' : ""}>${esc(sub)}</small></div>`;
  }

  function draw() {
    hidePeek();
    const r = s.review;
    const transfer = s.mode === "transfer";
    const po = transfer ? null : selected();
    const supplier = (po && poSupplier(po)) || r.supplier || "";
    const people = s.people.length ? s.people : [{ id: myUid, name: (staff && staff.name) || "Me" }];
    const plans = transfer ? transferPlans() : null;
    const sub = transfer ? "Stock moved from JT storage to the Shelf"
      : [supplier || "Supplier not read", r.docketNumber && `Docket ${r.docketNumber}`].filter(Boolean).join(" · ");
    // Both dates shown, so staff can see which one the received time came from
    const recvWritten = r.receivedDate && (r.receivedDate !== r.docketDate || (result && result.receivedDateHandwritten === true))
      ? niceDate(r.receivedDate) : "";
    const facts = [["Supplier", r.supplier], ["Docket number", r.docketNumber], ["Printed date", niceDate(r.docketDate)],
      ["Received (written)", recvWritten], ["Their reference", r.poNumber], ["Signed by", r.receivedByText && `“${r.receivedByText}”`]]
      .filter(([k, v]) => v || ["Supplier", "Docket number", "Printed date", "Received (written)"].includes(k));

    let n = 0;
    const steps = [];
    if (showMode()) steps.push(stepHtml(++n, "What is this?", true, modeBody()));
    if (transfer) steps.push(stepHtml(++n, "Check what moves", canMove(plans), transferBody()));
    else {
      steps.push(stepHtml(++n, app ? "Which order is it?" : "Which order is it for?", !!po, posBody(po), "order"));
      steps.push(stepHtml(++n, app ? "What the docket says" : "Check what arrived", !!po && linesOk(), linesBody(po)));
    }
    steps.push(stepHtml(++n, transfer ? "Who moved it?" : "Who received it?", !!s.recvUid, whoBody(people, transfer)));

    el.innerHTML = `<div class="dkx">
      <div class="dkx-head">
        <div><h2>${transfer ? "Internal transfer" : "Receive a delivery"}</h2>
          <p>${esc(sub)}${!transfer && po && r.supplier && r.supplier !== supplier ? ` · read as “${esc(r.supplier)}”` : ""}</p></div>
        ${transfer ? '<span class="scan-chip is-ok">From JT storage</span>'
          : `<span class="scan-chip ${po ? "is-ok" : "is-warn"}">${po ? esc(po.number || "Order linked") : "Choose the order"}</span>`}
      </div>
      <div class="dkx-grid">
        <aside class="dkx-doc">
          ${photoUrl ? `<button type="button" class="dkx-photo" data-dk="big" aria-label="Show the docket larger">
              <img src="${esc(photoUrl)}" alt="" /><span class="dkx-zoom">Tap to zoom</span></button>`
            : '<div class="dkx-photo is-none">No photo saved</div>'}
          <div class="dkx-read"><p class="dkx-doc-h">Read from the docket</p>
            <dl class="dkx-facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd${v ? "" : ' class="is-none"'}>${esc(v || "Not read")}</dd>`).join("")}</dl></div>
        </aside>
        <div class="dkx-steps">${steps.join("")}</div>
      </div>
      <div class="dkx-bar">${barSum(po, plans, transfer)}
        <div class="dkx-bar-acts">
          <button type="button" class="lh-btn is-quiet" data-dk="again">${existing ? "Back to Dockets" : "Scan again"}</button>
          <button type="button" class="lh-btn${app && !canRecv && !transfer ? " is-primary" : ""}" data-dk="save">${saveLabel()}</button>
          ${transfer
            ? `<button type="button" class="lh-btn is-primary dk-receive" data-dk="move"${canMove(plans) ? "" : " disabled"}>${moveLabel(plans)}</button>`
            : app && !canRecv ? ""
            : `<button type="button" class="lh-btn is-primary dk-receive" data-dk="receive">${receiveLabel(po)}</button>`}
        </div>
      </div>
    </div>`;
  }

  // Typing a number: the bottom bar keeps up without redrawing the boxes
  function refreshBar() {
    const b = el.querySelector('[data-role="barsum"]');
    if (!b) return;
    const transfer = s.mode === "transfer";
    b.outerHTML = barSum(transfer ? null : selected(), transfer ? transferPlans() : null, transfer);
  }

  // The docket photo, full screen: tap the photo for its full size, tap outside or press Escape to close
  function openZoom() {
    if (!photoUrl) return;
    const z = document.createElement("div");
    z.className = "dkx-zoomview";
    z.setAttribute("role", "dialog");
    z.setAttribute("aria-label", "The docket");
    z.innerHTML = `<img src="${esc(photoUrl)}" alt="The docket" /><button type="button" class="dkx-zoom-x" aria-label="Close">×</button>`;
    const onKey = (e) => { if (e.key === "Escape") close(); };
    const close = () => { z.remove(); document.removeEventListener("keydown", onKey); };
    z.addEventListener("click", (e) => { if (e.target.tagName === "IMG") z.classList.toggle("is-full"); else close(); });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(z);
    z.querySelector(".dkx-zoom-x").focus();
  }


  /* ---------- Saving ---------- */

  const who = () => s.people.find((p) => p.id === s.recvUid) || null;
  const recvDate = () => { const at = new Date(s.recvAt); return isNaN(at) ? new Date() : at; };

  // The docket's lines as saved on the scan
  function scanLines(po) {
    const on = po ? idsOn(po) : new Set();
    return s.review.lines.map((l) => {
      const p = byId.get(l.productId);
      const tracked = !!(p && p.tracked);   // batch and expiry only for products that track them
      return {
        productId: l.productId, productName: p ? p.name : "",
        text: l.text, code: l.code, qty: l.qty, unit: l.unit,
        batch: tracked ? String(l.batch || "").trim() : "", expiry: tracked ? fullExpiry(l.expiry) : "",
        edited: l.edited === true,
        formQty: l.formQty ?? null, toShelf: l.toShelf ?? null, toJt: l.toJt ?? null,   // Dermedica form columns
        toShelfTick: !!l.toShelfTick, toJtTick: !!l.toJtTick, fromJt: !!l.fromJt,
        extra: !!po && !(l.productId && on.has(l.productId)),   // came in the box, not on the order
        skip: l.skip === true,                                  // staff chose not to receive / move it
      };
    });
  }

  // Saved once: trying again after a problem uses the same scan (and so the same transfer id)
  async function saveScanOnce(po) {
    if (s.doneMsg) throw new Error(s.doneMsg);   // a rescan of a docket that's already been received or moved
    if (existing) {   // already saved: updated with the order and details chosen now
      const w = who();
      await updateDocketScan(existing.id, { review: s.review, lines: scanLines(po), po,
        receivedBy: w ? w.name : (staff && staff.name) || "", receivedByUid: s.recvUid, receivedAt: recvDate(), note: s.note });
      return s.saved;
    }
    if (s.saved) return s.saved;
    const w = who();
    const saved = await saveDocketScan({ photo, result, review: s.review, lines: scanLines(po), po,
      receivedBy: w ? w.name : (staff && staff.name) || "", receivedByUid: s.recvUid, receivedAt: recvDate(), note: s.note }, staff);
    // The same docket scanned before: kept as one docket. This checked copy replaces what was read,
    // unless it was already received or moved.
    const r = await settleRescan("docket", saved.id, { manual: true, staff })
      .catch((err) => { console.warn("Rescan check skipped:", err); return null; });
    s.scanId = r ? r.into : saved.id;
    s.saved = r ? { ...saved, id: r.into, ...(r.photo ? { photoUrl: r.photo.url || "", photoPath: r.photo.path || "" } : {}) } : saved;
    if (r && (r.status === "received" || r.status === "transferred")) {
      s.doneMsg = r.status === "received" ? "This docket was already received. Nothing more to do."
        : "This docket was already moved to the Shelf. Nothing more to do.";
      throw new Error(s.doneMsg);
    }
    return s.saved;
  }

  async function save(receive, btn) {
    if (s.busy) return;
    const po = s.mode === "transfer" ? null : selected();
    if (receive && !po) {   // the button stays on: it says what's missing and takes them there
      showToast("Choose the order first.");
      const st = el.querySelector('[data-step="order"]');
      if (st) {
        st.scrollIntoView({ behavior: "smooth", block: "center" });
        st.classList.remove("is-flash"); void st.offsetWidth; st.classList.add("is-flash");
      }
      return;
    }
    if (!receive && s.scanId && !existing) { showToast("Docket saved."); onAgain(); return; }
    if (receive) {
      const waiting = splitLines(po).extra.filter(({ l }) => !l.skip && !l.productId && l.qty > 0);
      if (waiting.length) {
        showToast(`Choose the product for ${waiting.length === 1 ? "the extra item" : `${waiting.length} extra items`}, or tap “Don't receive this”.`);
        const row = el.querySelector(`.dk-row[data-row="${waiting[0].i}"]`);
        if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
    }
    s.busy = true;
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      const saved = await saveScanOnce(po);
      if (!receive) { showToast("Docket saved."); onAgain(); return; }
      const w = who();
      const lines = scanLines(po);
      sessionStorage.setItem("docketPrefill", JSON.stringify({
        poId: po.id, scanId: saved.id, photoUrl: saved.photoUrl, photoPath: saved.photoPath,
        docketNumber: s.review.docketNumber, supplier: s.review.supplier,
        receivedBy: w ? w.name : "", receivedByUid: s.recvUid, receivedAt: recvDate().toISOString(), note: s.note,
        lines: lines.filter((l) => !l.extra && !l.skip && l.productId && l.qty > 0)
          .map((l) => ({ productId: l.productId, qty: l.qty, unit: l.unit, batch: l.batch, expiry: l.expiry,
            formQty: l.formQty, toShelf: l.toShelf, toJt: l.toJt, toShelfTick: l.toShelfTick, toJtTick: l.toJtTick })),
        formType: s.review.formType,
        // Not on the order, but received too: the receive page shows them with Shelf | JT storage boxes
        extras: lines.filter((l) => l.extra && !l.skip && l.productId && l.qty > 0)
          .map((l) => ({ productId: l.productId, qty: l.qty, unit: l.unit, batch: l.batch, expiry: l.expiry, text: l.text,
            toShelf: l.toShelf, toJt: l.toJt, toShelfTick: l.toShelfTick, toJtTick: l.toJtTick })),
      }));
      // Finished: not offered again as unfinished, and off Ready to check. Waited for (up to 3 seconds),
      // because opening the order next can leave the page before this device has forgotten the scan.
      if (onSaved) await Promise.race([Promise.resolve(onSaved()).catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
      showToast(`Docket saved. Opening ${po.number || "the order"} to receive it.`);
      location.hash = `#/inventory/receive/${encodeURIComponent(po.id)}`;
    } catch (err) {
      console.error("Save docket failed:", err);
      showToast(err && err.message && !err.code ? err.message : "Couldn't save the docket. Try again.");
      btn.disabled = false;
      if (receive) btn.innerHTML = receiveLabel(po); else btn.textContent = saveLabel();
    } finally {
      s.busy = false;
    }
  }

  async function doTransfer(btn) {
    if (s.busy) return;
    const plans = transferPlans();
    const bad = plans.filter((x) => x.state === "bad");
    if (bad.length) {
      showToast(`Fix ${bad.length === 1 ? "the line" : `${bad.length} lines`} marked in red, or tap “Don't move this”.`);
      const row = el.querySelector(`.dk-row[data-row="${bad[0].i}"]`);
      if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const go = plans.filter((x) => x.state === "ok");
    if (!go.length) { showToast("Nothing to move."); return; }
    const pids = new Set(go.map((x) => x.p.id));
    const waiting = s.rels.filter((r) => pids.has(r.productId));
    const ok = await confirmDialog({
      title: "Move these to the Shelf?",
      message: `${go.map((x) => `${plural(x.l.qty, x.p.stockUnit)} of ${x.p.name}${x.p.tracked ? ` (${batchText(x.p, x.lot.batch)})` : ""}`)
        .join(", ")}. They come out of JT storage and go onto the Shelf now.${waiting.length
        ? ` Waiting requests this covers are approved too: ${waiting.map((r) => `${r.requestedBy} (${plural(r.qty, r.unit)} ${r.productName})`).join(", ")}.` : ""}`,
      confirmLabel: "Move to the Shelf",
    });
    if (!ok) return;

    s.busy = true;
    btn.disabled = true;
    btn.textContent = "Moving…";
    try {
      await saveScanOnce(null);
      const w = who();
      const moveLines = go.map((x) => ({ productId: x.p.id, batch: x.lot.batch, expiry: x.lot.expiry, qty: x.l.qty }));
      const moveNote = [w && `Moved by ${w.name}`, s.note].filter(Boolean).join(" · ");

      // First try with the waiting JT requests approved. If this person isn't allowed to approve releases,
      // the whole transaction is rolled back (nothing moved), so it's tried again without approving them.
      let res;
      let notApproved = false;
      try {
        res = await transferFromJt(moveLines, { scanId: s.scanId, note: moveNote, approve: waiting.length > 0 }, staff);
      } catch (err) {
        if (!(err && err.code === "permission-denied" && waiting.length)) throw err;
        console.warn("No access to approve JT releases, moving without approving them:", err);
        res = await transferFromJt(moveLines, { scanId: s.scanId, note: moveNote, approve: false }, staff);
        notApproved = true;
      }

      await markDocketTransferred(s.scanId, res).catch((err) => console.warn("Scan not marked as transferred:", err));
      res.releases.forEach((r) => callApi({ action: "inventory", op: "notifyReleaseUpdate", releaseId: r.id })
        .catch((err) => console.warn("Release email failed:", err)));
      if (onSaved) onSaved();   // finished: not offered again as unfinished
      const n = res.moved.reduce((a, m) => a + m.qty, 0);
      // A mixed form: the rest weren't from Joanna's room, so they're received against an order now (the same scan)
      if (anyFromJt && s.review.lines.some((l) => !l.fromJt && l.qty > 0)) {
        s.mode = "delivery";
        setSkips();
        s.busy = false;
        draw();
        showToast(`${plural(n, "item")} moved to the Shelf. Now choose the order for the rest.`);
        return;
      }
      showToast(`${plural(n, "item")} moved to the Shelf${res.releases.length
        ? ` · ${res.releases.length} JT request${res.releases.length === 1 ? "" : "s"} approved`
        : notApproved ? " · the waiting JT requests are left for a JT approver" : ""}.`);
      onAgain();
    } catch (err) {
      console.error("JT transfer failed:", err);
      showToast(err && err.code === "permission-denied"
        ? "You don't have access to move JT storage stock. Tap “Save docket only” and ask an admin."
        : err && err.message && !err.code ? err.message : "Couldn't move the stock. Try again.");
      s.lots = await listAllLots().catch(() => s.lots);   // stock may have changed: check again
      s.busy = false;
      draw();
    } finally {
      s.busy = false;
    }
  }

  /* ---------- Events ---------- */

  el.addEventListener("click", (e) => {
    const pk = e.target.closest("[data-dkpeek]");
    if (pk) {
      e.preventDefault();   // inside the card's label: don't choose the order
      if (peekId === pk.dataset.dkpeek && peekPinned) hidePeek();
      else showPeek(pk.dataset.dkpeek, pk.closest(".dk-po"), true);
      return;
    }
    const md = e.target.closest("[data-dkmode]");
    if (md) {
      s.mode = md.dataset.dkmode;
      s.fixing = -1;
      setSkips();   // which lines are moved or received depends on the mode
      draw();
      return;
    }
    const stp = e.target.closest("[data-dkstep]");
    if (stp) {
      const i = Number(stp.dataset.dkstep);
      const l = s.review.lines[i];
      if (!l) return;
      l.qty = Math.min(9999, Math.max(0, (Number(l.qty) || 0) + Number(stp.dataset.d)));
      l.edited = true;
      const inp = el.querySelector(`[data-dkq="${i}"]`);
      if (inp) inp.value = l.qty;
      afterQty();
      return;
    }
    const sk = e.target.closest("[data-dkskip]");
    if (sk) { const l = s.review.lines[Number(sk.dataset.dkskip)]; if (l) { l.skip = !l.skip; draw(); } return; }
    const fx = e.target.closest("[data-dkfix]");
    if (fx) { const i = Number(fx.dataset.dkfix); s.fixing = s.fixing === i ? -1 : i; draw(); return; }
    const b = e.target.closest("[data-dk]");
    if (!b) return;
    const act = b.dataset.dk;
    if (act === "big") openZoom();
    else if (act === "all") { s.showAll = true; draw(); }
    else if (act === "fewer") { s.showAll = false; draw(); }
    else if (act === "again") onAgain();
    else if (act === "save") save(false, b);
    else if (act === "receive") save(true, b);
    else if (act === "move") doTransfer(b);
  });

  // Refreshes one docket line's name, notes and flags without touching its boxes (so typing isn't interrupted)
  function refreshLine(i) {
    const rowEl = el.querySelector(`.dk-row[data-row="${i}"]`);
    const l = s.review.lines[i];
    if (!rowEl || !l) return;
    const tmp = document.createElement("div");
    tmp.innerHTML = lineHtml(l, i, !!rowEl.closest(".dk-list-extra"));
    const fresh = tmp.firstElementChild;
    rowEl.className = fresh.className;
    rowEl.querySelector(".dk-main").replaceWith(fresh.querySelector(".dk-main"));
  }

  // A quantity changed: every line's "against the order" note and the bottom bar update
  function afterQty() {
    if (s.mode === "transfer") { refreshTransfer(); return; }
    s.review.lines.forEach((_, k) => refreshLine(k));
    refreshBar();
  }

  el.addEventListener("input", (e) => {
    const t = e.target;
    if (t.dataset.dknote !== undefined) { s.note = t.value; return; }
    const i = t.dataset.dkq ?? t.dataset.dkb ?? t.dataset.dke;
    const l = i !== undefined ? s.review.lines[Number(i)] : null;
    if (!l) return;
    if (t.dataset.dkq !== undefined) l.qty = Math.min(9999, Math.max(0, parseInt(t.value, 10) || 0));
    else if (t.dataset.dkb !== undefined) l.batch = t.value.trim().toUpperCase().slice(0, 40);
    else if (/^\d{4}-\d{2}-\d{2}$/.test(t.value) || t.value === "") l.expiry = t.value;
    l.edited = true;
    if (t.dataset.dkq !== undefined) afterQty();
    else if (s.mode === "transfer") refreshTransfer();
    else refreshLine(Number(i));
  });

  el.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.dkrecv !== undefined) s.recvUid = t.value;
    else if (t.dataset.dkat !== undefined) s.recvAt = t.value;
    else if (t.dataset.dkpo !== undefined) { s.poId = t.value; draw(); }
    else if (t.dataset.dkjt !== undefined) {
      const l = s.review.lines[Number(t.dataset.dkjt)];
      if (!l) return;
      l.jtLot = t.value;
      l.edited = true;
      draw();
    } else if (t.dataset.dkfixsel !== undefined) {
      const l = s.review.lines[Number(t.dataset.dkfixsel)];
      if (!l) return;
      l.productId = t.value;
      l.fixed = true;
      l.jtLot = "";   // a different product: its JT batch is found again
      s.fixing = -1;
      rerank();
      draw();
    }
  });

  init();
}

/* ---------- Inventory → Dockets → Receive this delivery (#/inventory/docket/<scanId>) ---------- */
export async function mountSavedDocket(container, { id, staff }) {
  const root = document.createElement("section");
  root.className = "page wide scan";
  root.innerHTML = `<a class="back-link" href="#/inventory/dockets">← Dockets</a>
    <div data-role="dk"><div class="skeleton" style="height:320px;border-radius:14px"></div></div>`;
  container.replaceChildren(root);
  const box = root.querySelector('[data-role="dk"]');
  const stop = (title, msg) => { box.innerHTML = `<div class="state"><strong>${esc(title)}</strong>${esc(msg)}</div>`; };
  try {
    const [scan, list, pos] = await Promise.all([getScan(id), listProducts(), listOpenPos().catch(() => [])]);
    if (!root.isConnected) return;
    if (!scan || scan.kind !== "docket" || scan.status === "deleted") { stop("Docket not found", "It may have been deleted."); return; }
    if (scan.status === "received" || scan.status === "transferred") {
      stop("Already done", scan.status === "received"
        ? `This delivery was received${scan.poNumber ? ` against ${scan.poNumber}` : ""}. Nothing more to do.`
        : "This was moved from JT storage to the Shelf. Nothing more to do.");
      return;
    }
    let result = null;
    try { result = JSON.parse(scan.raw || "null"); } catch { result = null; }
    if (!result) { stop("Can't open this docket", "What was read from it wasn't kept. Scan it again."); return; }
    const onOrder = new Set(pos.flatMap((po) => (po.lines || []).map((l) => l.productId)).filter(Boolean));
    mountDocketResult(box, {
      photo: null, photoUrl: scan.photo ? scan.photo.url : "", result, staff,
      products: list.filter((p) => p.active || onOrder.has(p.id)),
      existing: {
        id: scan.id, photoUrl: scan.photo ? scan.photo.url : "", photoPath: scan.photo ? scan.photo.path : "",
        poId: scan.poId || "", receivedByUid: scan.receivedByUid || "", receivedAt: scan.receivedAt || "", note: scan.note || "",
      },
      onAgain: () => { location.hash = "#/inventory/dockets"; },
    });
  } catch (err) {
    console.error("Saved docket not opened:", err);
    stop("Couldn't open this docket", err && err.code === "permission-denied"
      ? "Your access doesn't include receiving deliveries." : "Check your connection and try again.");
  }
}
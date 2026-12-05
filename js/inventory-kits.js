// Inventory → Kits: injectables each injector carries (e.g. Xeomin), JT storage releases,
// borrowing between colleagues, and treatment records saved short.
import {
  plural, unitPlural, expiryState, fefo, MOVE_TYPES, myUid, listAllLots, batchName, batchText,
  isKitProduct, kitUnits, listKits, listMyKitMoves, kitTake, kitOpen, kitReturn, kitDiscard, kitBorrow,
  REL_STATUS, listReleases, requestRelease, approveRelease, declineRelease, cancelRelease,
  LOAN_STATUS, listLoans, answerLoan, listShortUsage,
} from "./inventory-api.js";
import { callApi } from "./appointments.js";
import { openKitDays } from "./kit-days.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";
import { loadKitLowLevels, kitLowVials, openKitLowDialog } from "./kit-admin.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const niceDate = (key) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "—";
};
const when = (d) => (d ? d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");
const fmt = (n) => String(+Number(n || 0).toFixed(1));
const errText = (err, fallback) => (err && err.code === "permission-denied"
  ? "You don't have access to do this. Ask an Admin to check your Inventory access in Staff."
  : err && err.message && !err.code ? err.message : fallback);
const DISCARD_REASONS = ["Past its use-by after mixing", "Expired", "Damaged", "Other"];

function openDialog(html) {
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog inv-dlg";
  dlg.innerHTML = html;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
  return dlg;
}

// A small form in a dialog. Resolves true once onSubmit succeeds.
function askDialog({ title, sub = "", inner, submit, onSubmit, onInput }) {
  return new Promise((resolve) => {
    let ok = false;
    const dlg = openDialog(`
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${esc(title)}</h3>${sub ? `<p>${esc(sub)}</p>` : ""}</div>
        ${inner}
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">${esc(submit)}</button>
        </div>
      </form>`);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    const btn = form.querySelector('[type="submit"]');
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => resolve(ok));
    if (onInput) { form.addEventListener("input", () => onInput(form.elements, dlg)); onInput(form.elements, dlg); }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      btn.disabled = true;
      try {
        const msg = await onSubmit(form.elements);
        ok = true;
        dlg.close();
        if (msg) showToast(msg);
      } catch (ex) {
        console.error(ex);
        err.textContent = errText(ex, "Couldn't save. Try again.");
        err.hidden = false;
        btn.disabled = false;
      }
    });
  });
}

/* ---------- Used by the Kits page and by treatment forms ---------- */

export async function takeFromShelfDialog(p, staff, lots = null) {
  let list;
  try { list = (lots || await listAllLots()).filter((l) => l.productId === p.id && l.loc === "shelf" && l.qty > 0).sort(fefo); }
  catch (err) { showToast(errText(err, "Couldn't load the Shelf.")); return false; }
  if (!list.length) { showToast("There's nothing on the Shelf. Use Restock → Ask for a JT storage release."); return false; }
  return askDialog({
    title: `Take ${p.name} from the Shelf`,
    sub: "Unopened vials go into your kit straight away. The oldest expiry is listed first.",
    inner: `${p.tracked ? `<label class="lh-field"><span class="lh-label">${esc(batchName(p))}</span><select class="fb-select" name="lot">${list.map((l, i) =>
        `<option value="${i}">${esc(batchText(p, l.batch))} · Exp ${esc(niceDate(l.expiry))} · ${esc(plural(l.qty, p.stockUnit))}</option>`).join("")}</select></label>` : ""}
        <label class="lh-field"><span class="lh-label">How many ${esc(unitPlural(p.stockUnit))}</span>
        <input name="n" type="number" min="1" step="1" value="1" inputmode="numeric" /></label>
      <p class="inv-hint" data-role="hint"></p>`,
    submit: "Take into my kit",
    onInput: (f, dlg) => {
      const n = Math.max(0, parseInt(f.n.value, 10) || 0);
      dlg.querySelector('[data-role="hint"]').textContent = `= ${fmt(n * p.dosePer)} ${p.doseUnit} into your kit.`;
    },
    onSubmit: async (f) => {
      const n = parseInt(f.n.value, 10);
      if (!(n >= 1)) throw new Error("Enter how many.");
      await kitTake(p, list[p.tracked ? Number(f.lot.value) : 0], n, staff);
      return `${plural(n, p.stockUnit)} added to your kit`;
    },
  });
}

export async function borrowDialog(p, staff) {
  let list;
  try { list = (await listKits()).filter((k) => k.productId === p.id && k.staffUid !== myUid() && k.open > 0); }
  catch (err) { showToast(errText(err, "Couldn't load the kits.")); return false; }
  if (!list.length) { showToast(`Nobody has ${p.name} in an opened vial right now.`); return false; }
  return askDialog({
    title: `Take ${p.name} from a colleague`,
    sub: "The units move into your kit straight away. Your colleague is asked to confirm.",
    inner: `<label class="lh-field"><span class="lh-label">From</span><select class="fb-select" name="k">${list.map((k, i) =>
        `<option value="${i}">${esc(k.staffName)} · ${esc(batchText(p, k.batch) || "No number")} · Exp ${esc(niceDate(k.expiry))} · ${fmt(k.open)} ${esc(k.doseUnit)} left</option>`).join("")}</select></label>
        <label class="lh-field"><span class="lh-label">How many ${esc(p.doseUnit)} you're taking</span>
        <input name="n" type="number" min="0.5" step="0.5" inputmode="decimal" /></label>
      <p class="inv-hint" data-role="hint"></p>`,
    submit: "Take into my kit",
    onInput: (f, dlg) => {
      const k = list[Number(f.k.value)];
      dlg.querySelector('[data-role="hint"]').textContent = k ? `${k.staffName} has ${fmt(k.open)} ${k.doseUnit} left in that vial.` : "";
    },
    onSubmit: async (f) => {
      const k = list[Number(f.k.value)];
      const n = Number(f.n.value);
      if (!(n > 0)) throw new Error("Enter how many units you're taking.");
      if (n > k.open + 0.01) throw new Error(`${k.staffName} only has ${fmt(k.open)} ${k.doseUnit} left.`);
      const id = await kitBorrow(k, n, staff);
      callApi({ action: "inventory", op: "notifyLoan", loanId: id }).catch((e) => console.warn("Loan email failed:", e));
      return `${fmt(n)} ${k.doseUnit} taken from ${k.staffName}`;
    },
  });
}
export const takeFromColleagueDialog = borrowDialog;

// Ask the approvers to release stock from JT storage to the Shelf (Kits page, and Restock on treatment records)
export function jtReleaseDialog(p, staff) {
  const jt = Number(p.stock && p.stock.jt) || 0;
  if (jt <= 0) { showToast(`There's no ${p.name} in JT storage either. Ask the ordering team for more.`); return Promise.resolve(false); }
  return askDialog({
    title: `Ask for ${p.name} from JT storage`,
    sub: "The Shelf is empty. Once it's approved, it's moved to the Shelf for you to take into your kit.",
    inner: `<label class="lh-field"><span class="lh-label">How many ${esc(unitPlural(p.stockUnit))}</span>
        <input name="n" type="number" min="1" max="${Math.min(10, jt)}" step="1" value="1" inputmode="numeric" /></label>
      <label class="lh-field"><span class="lh-label">Note (optional)</span><input name="note" maxlength="500" placeholder="Fully booked Thursday" /></label>`,
    submit: "Send request",
    onSubmit: async (f) => {
      const n = parseInt(f.n.value, 10);
      if (!(n >= 1)) throw new Error("Enter how many.");
      if (n > jt) throw new Error(`There ${jt === 1 ? "is" : "are"} only ${plural(jt, p.stockUnit)} in JT storage.`);
      const id = await requestRelease(p, n, f.note.value, staff);
      callApi({ action: "inventory", op: "notifyRelease", releaseId: id }).catch((e) => console.warn("Release email failed:", e));
      return "Request sent. You'll get an email once it's approved.";
    },
  });
}

/* ---------- The Kits page ---------- */

export async function renderKits(body, { staff, products, lots, canKit, canJt, canManage, reload }) {
  const canApprove = canJt || canManage;
  const box = document.createElement("div");
  box.className = "kit-wrap";
  box.innerHTML = '<div class="skeleton" style="height:240px;border-radius:14px"></div>';
  body.replaceChildren(box);

  let kits = [], rels = [], moves = [], loans = [], shorts = [], levels = null;
  try {
    [kits, rels, moves, loans, shorts, levels] = await Promise.all([
      listKits({ mine: !canApprove }),
      listReleases().catch(() => []),
      canKit ? listMyKitMoves().catch(() => []) : Promise.resolve([]),
      listLoans().catch(() => []),
      canApprove ? listShortUsage().catch(() => []) : Promise.resolve([]),
      canApprove ? loadKitLowLevels().catch(() => null) : Promise.resolve(null),
    ]);
  } catch (err) {
    console.error("Kits load failed:", err);
    if (box.isConnected) box.innerHTML = `<div class="tm-empty is-error">${esc(errText(err, "Couldn't load the kits."))}</div>`;
    return;
  }
  if (!box.isConnected) return;

  const me = myUid();
  const byId = new Map(products.map((p) => [p.id, p]));
  const kitProducts = products.filter((p) => p.active && isKitProduct(p));
  const mine = kits.filter((k) => k.staffUid === me);
  const lotsAt = (pid, loc) => lots.filter((l) => l.productId === pid && l.loc === loc && l.qty > 0).sort(fefo);
  const run = (p) => p.then((ok) => { if (ok) reload(); });
  const expFlag = (key) => {
    const s = expiryState(key);
    return s ? ` <span class="inv-flag is-${s === "expired" ? "bad" : "warn"}">${s === "expired" ? "Expired" : "Soon"}</span>` : "";
  };

  function myCard(p) {
    const ks = mine.filter((k) => k.productId === p.id);
    const total = ks.reduce((a, k) => a + kitUnits(k), 0);
    const pending = rels.find((r) => r.productId === p.id && r.requestedByUid === me && r.status === "pending");
    const unit = p.stockUnit;
    let action;
    if (p.stock.shelf > 0) action = `<button type="button" class="lh-btn is-primary" data-kit="take" data-pid="${esc(p.id)}">Take from Shelf</button>`;
    else if (pending) action = `<span class="inv-flag is-info">Asked JT storage for ${esc(plural(pending.qty, unit))} · waiting</span>`;
    else if (p.stock.jt > 0) action = `<button type="button" class="lh-btn is-primary" data-kit="request" data-pid="${esc(p.id)}">Ask for a JT storage release</button>`;
    else action = `<a class="lh-btn" href="#/tasks/order/${encodeURIComponent(p.id)}">None in stock · request an order</a>`;
    return `
      <article class="kit-card">
        <div class="kit-top">
          <div><h4>${esc(p.name)}</h4><small class="muted">${esc(`${p.dosePer} ${p.doseUnit} per ${p.stockUnit}`)}</small></div>
          <div class="kit-total${total ? "" : " is-empty"}"><strong>${fmt(total)}</strong><span>${esc(p.doseUnit)} in my kit</span></div>
        </div>
        ${ks.length ? `<table class="inv-table kit-table"><thead><tr><th>${esc(batchName(p))}</th><th>Expiry</th><th>Opened</th><th>Unopened</th><th></th></tr></thead><tbody>${
          ks.map((k) => `<tr>
            <td>${esc(k.batch || "—")}</td><td>${esc(niceDate(k.expiry))}${expFlag(k.expiry)}</td>
            <td>${k.open ? `<strong>${fmt(k.open)}</strong> ${esc(k.doseUnit)} left` : "—"}</td>
            <td>${k.sealed ? esc(plural(k.sealed, unit)) : "—"}</td>
            <td class="kit-acts">
              ${k.sealed ? `<button type="button" class="lh-btn" data-kit="open" data-id="${esc(k.id)}">Open a ${esc(unit)}</button>` : ""}
              <button type="button" class="lh-btn" data-kit="discard" data-id="${esc(k.id)}">Discard</button>
              ${k.sealed ? `<button type="button" class="lh-btn is-quiet" data-kit="return" data-id="${esc(k.id)}">Return</button>` : ""}
            </td></tr>`).join("")}</tbody></table>`
          : '<p class="tb-none">Nothing in your kit.</p>'}
        <div class="kit-foot">
          <span class="muted">Shelf: ${esc(plural(p.stock.shelf, unit))} · JT storage: ${esc(plural(p.stock.jt, unit))}</span>
          <span class="kit-acts">${action}<button type="button" class="lh-btn" data-kit="borrow" data-pid="${esc(p.id)}">Take from a colleague</button></span>
        </div>
      </article>`;
  }
  // Everyone's kit per product, against their "Kit running low at" level (the same check as the email)
  const lowRows = (() => {
    if (!canApprove) return [];
    const m = new Map();
    kits.forEach((k) => {
      const p = byId.get(k.productId);
      if (!p || !isKitProduct(p) || !p.dosePer) return;
      const key = `${k.staffUid}__${k.productId}`;
      const g = m.get(key) || { key, uid: k.staffUid, name: k.staffName, p, units: 0 };
      g.units += kitUnits(k);
      m.set(key, g);
    });
    return [...m.values()].map((g) => {
      const vials = kitLowVials(levels, g.uid, g.p.id);
      const lowAt = vials * g.p.dosePer;
      const tone = g.units <= 0 ? "empty" : vials > 0 && g.units < lowAt ? "low" : "ok";
      return { ...g, vials, lowAt, tone, set: !!levels && g.key in levels };
    }).sort((a, b) => a.name.localeCompare(b.name) || a.p.name.localeCompare(b.p.name));
  })();
  const levelsHtml = () => !lowRows.length ? "" : `
    <h4 style="margin:4px 0 8px">Kit running low at</h4>
    ${levels ? "" : '<p class="tb-bad">The low levels couldn\'t be loaded, so everyone shows the usual 1 vial.</p>'}
    <table class="inv-table"><thead><tr><th>Staff</th><th>Product</th><th>In kit</th><th>Running low below</th><th>Status</th>${
      canManage ? "<th></th>" : ""}</tr></thead><tbody>${lowRows.map((g) => `<tr>
      <td>${esc(g.name)}</td><td>${esc(g.p.name)}</td>
      <td><strong>${fmt(g.units)}</strong> ${esc(g.p.doseUnit)}</td>
      <td>${g.vials === 0 ? '<span class="muted">Not watched</span>'
        : `${esc(plural(g.vials, g.p.stockUnit))} <span class="muted">(${fmt(g.lowAt)} ${esc(g.p.doseUnit)})${g.set ? "" : " · usual"}</span>`}</td>
      <td>${g.tone === "empty" ? '<span class="inv-flag is-bad">Empty</span>'
        : g.tone === "low" ? '<span class="inv-flag is-warn">Running low</span>' : '<span class="muted">Good</span>'}</td>
      ${canManage ? `<td><button type="button" class="lh-btn is-quiet" data-kit="low" data-key="${esc(g.key)}">Change</button></td>` : ""}
    </tr>`).join("")}</tbody></table>
    <h4 style="margin:16px 0 8px">By batch</h4>`;
  const myKitHtml = () => !canKit ? "" : `
    <section class="kit-sec"><h3 class="kit-h">My kit <button type="button" class="rc-link" data-kit="days">See my kit days</button></h3>${kitProducts.length
      ? `<div class="kit-cards">${kitProducts.map(myCard).join("")}</div>`
      : '<div class="tm-empty">No products are carried in kits yet. In Products, edit Xeomin and set <strong>How it\'s used</strong> to <strong>Carried in injectors\' kits</strong>.</div>'}</section>`;

  // Borrowed and lent: the lender confirms
  const loanShown = loans
    .filter((l) => l.status === "unconfirmed" || (l.createdAt && Date.now() - l.createdAt.getTime() < 14 * 864e5))
    .filter((l) => canApprove || l.fromUid === me || l.toUid === me)
    .slice(0, 20);
  const loanTone = (s) => (s === "confirmed" ? "approved" : s === "disputed" ? "declined" : "pending");
  const loansHtml = () => !loanShown.length ? "" : `
    <section class="kit-sec"><h3>Taken from colleagues</h3>${loanShown.map((l) => `
      <div class="kit-rel">
        <div><strong>${esc(l.toName)} took ${fmt(l.units)} ${esc(l.doseUnit)} of ${esc(l.productName)}</strong> from ${esc(l.fromName)}'s opened vial
          <small>${esc(when(l.createdAt))} · batch ${esc(l.batch || "—")}${l.respondedBy ? ` · ${esc(l.respondedBy)}` : ""}${l.response ? `: “${esc(l.response)}”` : ""}</small></div>
        <span class="rq-status is-${loanTone(l.status)}">${esc(LOAN_STATUS[l.status])}</span>
        ${l.status === "unconfirmed" && (l.fromUid === me || canManage) ? `<div class="kit-acts">
          <button type="button" class="lh-btn is-primary" data-kit="loan-ok" data-loan="${esc(l.id)}">Confirm</button>
          <button type="button" class="lh-btn" data-kit="loan-no" data-loan="${esc(l.id)}">Dispute</button></div>` : "<span></span>"}
      </div>`).join("")}</section>`;

  const recent = (r) => r.status === "pending" || (r.createdAt && Date.now() - r.createdAt.getTime() < 30 * 864e5);
  const relShown = rels.filter((r) => recent(r) && (canApprove || r.requestedByUid === me)).slice(0, 20);
  const releasesHtml = () => (!relShown.length && !canApprove) ? "" : `
    <section class="kit-sec"><h3>JT storage releases</h3>${relShown.length ? relShown.map((r) => `
      <div class="kit-rel">
        <div><strong>${esc(plural(r.qty, r.unit))} of ${esc(r.productName)}</strong> for ${esc(r.requestedBy)}
          <small>${esc(when(r.createdAt))}${r.note ? ` · “${esc(r.note)}”` : ""}${
            r.status === "approved" ? ` · Moved to the Shelf by ${esc(r.handledBy)}${r.batch ? ` (batch ${esc(r.batch)})` : ""}` : ""}${
            r.status === "declined" ? ` · Declined by ${esc(r.handledBy)}${r.response ? `: ${esc(r.response)}` : ""}` : ""}</small></div>
        <span class="rq-status is-${r.status}">${esc(REL_STATUS[r.status])}</span>
        ${r.status === "pending" ? `<div class="kit-acts">
          ${canApprove ? `<button type="button" class="lh-btn is-primary" data-kit="approve" data-rel="${esc(r.id)}">Approve</button>
            <button type="button" class="lh-btn" data-kit="decline" data-rel="${esc(r.id)}">Decline</button>` : ""}
          ${r.requestedByUid === me ? `<button type="button" class="lh-btn is-quiet" data-kit="cancel" data-rel="${esc(r.id)}">Cancel</button>` : ""}
        </div>` : "<span></span>"}
      </div>`).join("") : '<p class="tb-none">No requests in the last 30 days.</p>'}</section>`;

  const shortHtml = () => !canApprove || !shorts.length ? "" : `
    <section class="kit-sec"><h3>Saved short</h3>
      <p class="muted">Treatment records saved when there wasn't enough stock. Check the kit or Shelf and count it to correct the stock.</p>
      ${shorts.map((u) => `<div class="kit-rel">
        <div><strong>${esc(u.patientName)}</strong> · ${esc(u.formName)}
          <small>${esc(when(u.at))} · ${esc(u.by)} · ${esc(u.lines.filter((l) => l.short > 0).map((l) => `${l.name}: short by ${fmt(l.short)} ${l.unit}`).join(", "))}</small></div>
        <a class="lh-btn" href="#/form-record/${encodeURIComponent(u.submissionId)}">Open record</a><span></span>
      </div>`).join("")}</section>`;

  const allKitsHtml = () => !canApprove ? "" : `
    <section class="kit-sec"><h3 class="kit-h">Everyone's kits <button type="button" class="rc-link" data-kit="days">Kit days</button></h3>${kits.length
      ? `${levelsHtml()}<table class="inv-table"><thead><tr><th>Staff</th><th>Product</th><th>Batch / Lot</th><th>Expiry</th><th>Opened</th><th>Unopened</th><th>Total</th><th>Updated</th></tr></thead><tbody>${
        kits.slice().sort((a, b) => a.staffName.localeCompare(b.staffName) || a.productName.localeCompare(b.productName)).map((k) => `<tr>
          <td>${esc(k.staffName)}</td><td>${esc(k.productName)}</td><td>${esc(k.batch || "—")}</td>
          <td>${esc(niceDate(k.expiry))}${expFlag(k.expiry)}</td>
          <td>${k.open ? `${fmt(k.open)} ${esc(k.doseUnit)}` : "—"}</td><td>${k.sealed || "—"}</td>
          <td><strong>${fmt(kitUnits(k))}</strong> ${esc(k.doseUnit)}</td><td>${esc(when(k.updatedAt))}</td></tr>`).join("")}</tbody></table>`
      : '<p class="tb-none">Nobody is holding kit stock.</p>'}</section>`;

  const activityHtml = () => !canKit || !moves.length ? "" : `
    <section class="kit-sec"><h3>My recent kit activity</h3><ul class="inv-moves">${moves.map((m) => `
      <li><span class="inv-m-when">${esc(when(m.at))}</span>
        <span class="inv-m-main"><strong>${esc(MOVE_TYPES[m.type] || m.type)}</strong> · ${esc(m.productName || "")}
          <small>${esc([m.reason, m.note].filter(Boolean).join(" · "))}</small></span></li>`).join("")}</ul></section>`;

  box.innerHTML = [myKitHtml(), loansHtml(), releasesHtml(), shortHtml(), allKitsHtml(), activityHtml()].join("")
    || '<div class="tm-empty">Kits are for staff who carry injectables. Ask an Admin to give you access in Staff.</div>';

  /* ---------- Dialogs ---------- */
  const requestDialog = (p) => run(jtReleaseDialog(p, staff));

  const discardDialog = (k) => run(askDialog({
    title: `Discard ${k.productName}`,
    sub: `Batch ${k.batch || "—"}. The reason is logged.`,
    inner: `${k.open ? `<label class="lh-field"><span class="lh-label">From the opened vial (${fmt(k.open)} ${esc(k.doseUnit)} left)</span>
        <div class="fe-num"><input class="fe-input" name="units" type="number" min="0" step="0.5" value="${fmt(k.open)}" /><span>${esc(k.doseUnit)}</span></div></label>` : ""}
      ${k.sealed ? `<label class="lh-field"><span class="lh-label">Unopened (${k.sealed} in this batch)</span>
        <div class="fe-num"><input class="fe-input" name="vials" type="number" min="0" max="${k.sealed}" step="1" value="0" /><span>unopened</span></div></label>` : ""}
      <label class="lh-field"><span class="lh-label">Reason</span><select class="fb-select" name="reason">${DISCARD_REASONS.map((r) => `<option>${esc(r)}</option>`).join("")}</select></label>
      <label class="lh-field"><span class="lh-label">Note (optional)</span><input name="note" maxlength="400" /></label>`,
    submit: "Discard",
    onSubmit: async (f) => {
      await kitDiscard(k, { units: f.units ? f.units.value : 0, vials: f.vials ? f.vials.value : 0, reason: f.reason.value, note: f.note.value }, staff);
      return "Discarded and logged";
    },
  }));

  const returnDialog = (k, p) => run(askDialog({
    title: `Return ${k.productName} to the Shelf`,
    sub: "Only unopened vials can go back.",
    inner: `<label class="lh-field"><span class="lh-label">How many (${k.sealed} unopened)</span>
      <input name="n" type="number" min="1" max="${k.sealed}" step="1" value="${k.sealed}" inputmode="numeric" /></label>`,
    submit: "Return to Shelf",
    onSubmit: async (f) => {
      const n = parseInt(f.n.value, 10);
      if (!(n >= 1)) throw new Error("Enter how many.");
      await kitReturn(p, k, n, staff);
      return `${plural(n, p.stockUnit)} returned to the Shelf`;
    },
  }));

  const approveDialog = (r) => {
    const list = lotsAt(r.productId, "jt");
    if (!list.length) { showToast("There's nothing in JT storage for this product."); return; }
    run(askDialog({
      title: `Release ${plural(r.qty, r.unit)} of ${r.productName}`,
      sub: `For ${r.requestedBy}. It moves from JT storage to the Shelf, and they're emailed.`,
      inner: `<label class="lh-field"><span class="lh-label">Batch</span><select class="fb-select" name="lot">${list.map((l, i) =>
        `<option value="${i}">${esc(batchText(byId.get(r.productId), l.batch) || "No number")} · Exp ${esc(niceDate(l.expiry))} · ${esc(plural(l.qty, r.unit))}</option>`).join("")}</select></label>`,
      submit: "Approve and move to Shelf",
      onSubmit: async (f) => {
        await approveRelease(r, list[Number(f.lot.value)], staff);
        callApi({ action: "inventory", op: "notifyReleaseUpdate", releaseId: r.id }).catch((e) => console.warn("Release email failed:", e));
        return `Moved to the Shelf for ${r.requestedBy}`;
      },
    }));
  };

  const declineDialog = (r) => run(askDialog({
    title: `Decline: ${r.productName} for ${r.requestedBy}`,
    inner: `<label class="lh-field"><span class="lh-label">Reason</span><textarea name="reason" rows="2" maxlength="500"></textarea></label>`,
    submit: "Decline",
    onSubmit: async (f) => {
      if (!f.reason.value.trim()) throw new Error("Give a reason.");
      await declineRelease(r, f.reason.value, staff);
      callApi({ action: "inventory", op: "notifyReleaseUpdate", releaseId: r.id }).catch((e) => console.warn("Release email failed:", e));
      return "Request declined";
    },
  }));

  const disputeDialog = (l) => run(askDialog({
    title: "Dispute what was taken?",
    sub: `${l.toName} recorded taking ${fmt(l.units)} ${l.doseUnit} of ${l.productName} from your opened vial.`,
    inner: `<label class="lh-field"><span class="lh-label">What happened?</span><textarea name="note" rows="2" maxlength="500" placeholder="e.g. Only 5 units were taken"></textarea></label>`,
    submit: "Dispute",
    onSubmit: async (f) => {
      if (!f.note.value.trim()) throw new Error("Say what happened, so it can be sorted out.");
      await answerLoan(l, false, f.note.value, staff);
      return "Disputed. An Admin can see it on the Kits page.";
    },
  }));

  box.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-kit]");
    if (!b) return;
    const act = b.dataset.kit;
    const p = b.dataset.pid ? byId.get(b.dataset.pid) : null;
    const k = b.dataset.id ? kits.find((x) => x.id === b.dataset.id) : null;
    const r = b.dataset.rel ? rels.find((x) => x.id === b.dataset.rel) : null;
    const l = b.dataset.loan ? loans.find((x) => x.id === b.dataset.loan) : null;
    if (act === "days") { openKitDays({ staff, canAll: canApprove }); return; }
    if (act === "low") {
      const g = lowRows.find((x) => x.key === b.dataset.key);
      if (g) run(openKitLowDialog({ staff, uid: g.uid, name: g.name, product: g.p, current: levels ? levels[g.key] : null }));
      return;
    }
    if (act === "take" && p) run(takeFromShelfDialog(p, staff, lots));
    else if (act === "borrow" && p) run(borrowDialog(p, staff));
    else if (act === "request" && p) requestDialog(p);
    else if (act === "discard" && k) discardDialog(k);
    else if (act === "return" && k) {
      const kp = byId.get(k.productId);
      if (kp) returnDialog(k, kp); else showToast("This product is no longer on the list.");
    } else if (act === "open" && k) {
      const ok = await confirmDialog({ title: `Open a vial of ${k.productName}?`,
        message: `Batch ${k.batch || "—"}. ${k.dosePer} ${k.doseUnit} become ready to use.`, confirmLabel: "Open vial" });
      if (!ok) return;
      try { await kitOpen(k, staff); showToast("Vial opened"); reload(); }
      catch (err) { console.error(err); showToast(errText(err, "Couldn't save. Try again.")); }
    } else if (act === "approve" && r) approveDialog(r);
    else if (act === "decline" && r) declineDialog(r);
    else if (act === "cancel" && r) {
      const ok = await confirmDialog({ title: "Cancel this request?", message: "Dr Teh won't need to approve it.", confirmLabel: "Cancel request", tone: "warning" });
      if (!ok) return;
      try { await cancelRelease(r); showToast("Request cancelled"); reload(); }
      catch (err) { console.error(err); showToast(errText(err, "Couldn't cancel. Try again.")); }
    } else if (act === "loan-ok" && l) {
      try { await answerLoan(l, true, "", staff); showToast("Confirmed"); reload(); }
      catch (err) { console.error(err); showToast(errText(err, "Couldn't save. Try again.")); }
    } else if (act === "loan-no" && l) disputeDialog(l);
  });
}
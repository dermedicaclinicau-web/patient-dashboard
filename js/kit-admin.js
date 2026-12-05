import { setKitBalance, isKitProduct, batchName, plural, lotId, listAllLots, recordKitFromShelf } from "./inventory-api.js";
import { escapeHtml as esc, showToast } from "./utils.js";
import { db } from "./firebase-config.js";
import { doc, getDoc, setDoc, deleteField } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// Kit running low at: inv_settings/kit_low → { units: { "<uid>__<productId>": units } }.
// An injector's kit is running low when it has fewer units left than this (e.g. 20 units).
// Missing = one full vial's worth (e.g. 100 units), 0 = not watched. Apps Script reads the same document for the email.
const LOW_DOC = () => doc(db, "inv_settings", "kit_low");
const MAX_LOW = 2000;
const uName = (p) => (p && p.doseUnit) || "units";

export async function loadKitLowLevels() {
  const s = await getDoc(LOW_DOC());
  return (s.exists() && s.data().units) || {};
}

// One injector's level for one product, in units
export function kitLowUnits(levels, uid, p) {
  const fallback = Number(p && p.dosePer) || 0;
  const v = levels && p ? levels[`${uid}__${p.id}`] : undefined;
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

// units: a number, or null to go back to the usual one full vial. Only this one level changes.
async function saveKitLowLevel(uid, productId, units, staff) {
  await setDoc(LOW_DOC(), {
    units: { [`${uid}__${productId}`]: units === null ? deleteField() : units },
    updatedAt: new Date().toISOString(),
    updatedBy: (staff && staff.name) || "",
    updatedByUid: (staff && staff.uid) || "",
  }, { merge: true });
}

// The "Kit running low at" box: { v } (null = empty, the usual one full vial) or { error }
function readLowInput(inp, p) {
  if (inp.validity && inp.validity.badInput) return { error: `Kit running low at: enter a number of ${uName(p)}.` };
  const raw = inp.value.trim();
  if (raw === "") return { v: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > MAX_LOW) return { error: `Kit running low at: a number from 0 to ${MAX_LOW} ${uName(p)}.` };
  return { v: Math.round(n * 10) / 10 };
}

function lowHintText(r, p, name) {
  return r.error ? r.error
    : r.v === null ? (p.dosePer ? `Empty: the usual one full ${p.stockUnit} (${p.dosePer} ${uName(p)}).` : "Empty: not watched.")
    : r.v === 0 ? `0: no "Kit running low" email about ${p.name} for ${name}.`
    : `${name} is emailed when their ${p.name} has fewer than ${r.v} ${uName(p)} left.`;
}

// Inventory → Kits → Everyone's kits → Change: only the low level, the kit itself isn't touched. Resolves true once saved.
export function openKitLowDialog({ staff, uid, name, product: p, current = null }) {
  return new Promise((resolve) => {
    let ok = false;
    const cur = current === undefined || current === null || current === "" ? "" : String(current);
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog inv-dlg";
    dlg.innerHTML = `<form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Kit running low at</h3><p>${esc(name)} · ${esc(p.name)}</p></div>
        <label class="lh-field"><span class="lh-label">Email when fewer than</span>
          <span class="fe-num"><input class="fe-input" type="number" min="0" max="${MAX_LOW}" step="1" inputmode="decimal"
            data-f="lowAt" placeholder="${esc(p.dosePer || "")}" value="${esc(cur)}" style="width:6rem" /><span>${esc(uName(p))}</span></span></label>
        <small class="muted" data-role="lowhint" style="display:block"></small>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Save</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const $ = (s) => dlg.querySelector(s);
    const inp = $('[data-f="lowAt"]');
    const err = $(".lh-error");
    const hint = () => {
      const r = readLowInput(inp, p);
      const h = $('[data-role="lowhint"]');
      h.classList.toggle("muted", !r.error);
      h.style.color = r.error ? "#b91c1c" : "";
      h.textContent = lowHintText(r, p, name);
      return r;
    };
    inp.addEventListener("input", () => { err.hidden = true; hint(); });
    $('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => { dlg.remove(); resolve(ok); });
    $("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = hint();
      if (r.error) { inp.focus(); return; }
      const btn = $('[type="submit"]');
      btn.disabled = true;
      try {
        await saveKitLowLevel(uid, p.id, r.v, staff);
        ok = true;
        showToast(`Low level saved: ${name} · ${p.name}.`);
        dlg.close();
      } catch (ex) {
        console.error("Kit low level not saved:", ex);
        err.textContent = ex && ex.code === "permission-denied"
          ? "Couldn't save. This needs Manage inventory access." : "Couldn't save. Try again.";
        err.hidden = false;
        btn.disabled = false;
      }
    });
    hint();
    dlg.showModal();
    inp.focus();
    inp.select();
  });
}
// injectors: [{ uid, name }]  products: listProducts()  kits: listKits() (everyone's)
export function openSetKitDialog({ staff, injectors, products, kits, days = [], uid = "", productId = "", onSaved = () => {} }) {
  const kitProducts = products.filter((p) => p.active && isKitProduct(p));
  if (!kitProducts.length) { showToast("No products are set up as kit products."); return; }
  if (!injectors.length) { showToast("No injectors found yet. They appear once they've counted their kit at Start of Day."); return; }

  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog inv-dlg kit-set-dlg";
  dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head">
        <h3>Set an injector's kit</h3>
        <p>Enter what they have in their kit right now. This replaces what the portal has for them, and it's logged.</p>
      </div>
      <div class="lh-two">
        <label class="lh-field"><span class="lh-label">Injector</span>
          <select class="fb-select" data-f="who">${injectors.map((s) =>
            `<option value="${esc(s.uid)}"${s.uid === uid ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
        <label class="lh-field"><span class="lh-label">Product</span>
          <select class="fb-select" data-f="product">${kitProducts.map((p) =>
            `<option value="${esc(p.id)}"${p.id === productId ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      </div>
      <div data-role="rows"></div>
      <p class="kit-set-total" data-role="total"></p>
      <div class="kit-low" style="border-top:1px solid #e2e8f0;margin:4px 0 8px;padding-top:12px">
        <div style="display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px">
          <label class="lh-field" style="margin:0"><span class="lh-label">Kit running low at</span>
            <span class="fe-num"><input class="fe-input" type="number" min="0" max="2000" step="1" inputmode="decimal"
              data-f="lowAt" style="width:6rem" disabled /><span data-role="lowunit"></span></span></label>
          <button type="button" class="lh-btn is-quiet" data-act="low-save" disabled>Save low level</button>
        </div>
        <small class="muted" data-role="lowhint" style="display:block;margin-top:6px">Loading…</small>
      </div>
      <label class="lh-field"><span class="lh-label">Note</span>
        <input class="fe-input" data-f="note" value="Moved over from the old app" maxlength="300" /></label>
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Save kit</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);

  const $ = (s) => dlg.querySelector(s);
  const err = $(".lh-error");
  const showErr = (m) => { err.textContent = m || ""; err.hidden = !m; };
  const product = () => kitProducts.find((p) => p.id === $('[data-f="product"]').value);
  const who = () => injectors.find((s) => s.uid === $('[data-f="who"]').value);
  let wasUnits = 0;

  // Kit running low at: one level per injector and product. Empty = the usual 1 vial, 0 = no email.
  let levels = {};
  let lowReady = false;
  const lowKey = () => `${who().uid}__${product().id}`;
  const savedLow = () => {
    const v = levels[lowKey()];
    return v === undefined || v === null || v === "" ? null : Number(v);
  };
  const readLow = () => readLowInput($('[data-f="lowAt"]'), product());
  const lowHint = () => {
    const r = readLow();
    const hint = $('[data-role="lowhint"]');
    if (lowReady) {
      hint.classList.toggle("muted", !r.error);
      hint.style.color = r.error ? "#b91c1c" : "";
      hint.textContent = lowHintText(r, product(), who().name);
    }
    $('[data-act="low-save"]').disabled = !lowReady || !!r.error || r.v === savedLow();
  };
  const fillLow = () => {
    const inp = $('[data-f="lowAt"]');
    const v = savedLow();
    inp.value = v === null ? "" : String(v);
    inp.disabled = !lowReady;
    $('[data-role="lowunit"]').textContent = uName(product());
    inp.placeholder = String(product().dosePer || "");
    lowHint();
  };
  const saveLow = async () => {
    const r = readLow();
    if (r.error) throw new Error(r.error);
    if (r.v === savedLow()) return false;
    const key = lowKey();
    await saveKitLowLevel(who().uid, product().id, r.v, staff);
    if (r.v === null) delete levels[key]; else levels[key] = r.v;
    return true;
  };

  const rowHtml = (p, r = {}) => `<tr>
      ${p.tracked ? `<td><input class="fe-input" data-c="batch" value="${esc(r.batch || "")}" style="text-transform:uppercase" /></td>
      <td><input class="fe-input" type="date" data-c="expiry" value="${esc(r.expiry || "")}" /></td>` : ""}
      <td><input class="fe-input" type="number" min="0" step="1" inputmode="numeric" data-c="sealed" value="${r.sealed || ""}" placeholder="0" /></td>
      <td><input class="fe-input" type="number" min="0" step="0.1" inputmode="decimal" data-c="open" value="${r.open || ""}" placeholder="0" /></td>
      <td><button type="button" class="hx-x" data-act="rm" aria-label="Remove">×</button></td>
    </tr>`;

  const niceKey = (k) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k || "");
    return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short" }) : k;
  };
  // Their latest own count of this product (End of Day before Start of Day), newest day first
  const lastCount = (s, p) => {
    for (const d of days) {
      if (d.staffUid !== s.uid) continue;
      for (const [part, label] of [[d.end, "End of Day"], [d.start, "Start of Day"]]) {
        const it = part && (part.items || []).find((x) => x.productId === p.id);
        if (it && (it.rows || []).length) {
          return { label, dateKey: d.dateKey,
            rows: it.rows.map((r) => ({ batch: r.batch, expiry: r.expiry, sealed: r.sealed, open: r.open })) };
        }
      }
    }
    return null;
  };

  const render = () => {
    const p = product();
    const s = who();
    const mine = kits.filter((k) => k.staffUid === s.uid && k.productId === p.id);
    wasUnits = Math.round(mine.reduce((a, k) => a + k.sealed * p.dosePer + k.open, 0) * 10) / 10;
    const last = mine.length ? null : lastCount(s, p);
    const rows = mine.length ? mine : last ? last.rows : [{}];
    $('[data-role="rows"]').innerHTML = `
      ${last ? `<p class="inv-hint">Filled in from ${esc(s.name)}'s ${last.label} count on ${esc(niceKey(last.dateKey))}. Check it against their kit before saving.</p>` : ""}
      <table class="inv-table kit-set-table">
        <thead><tr>
          ${p.tracked ? `<th>${esc(batchName(p))}</th><th>Expiry</th>` : ""}
          <th>Unopened ${esc(p.stockUnit)}s</th><th>Opened ${esc(p.stockUnit)} (${esc(p.doseUnit)} left)</th><th></th>
        </tr></thead>
        <tbody>${rows.map((r) => rowHtml(p, r)).join("")}</tbody>
      </table>
      ${p.tracked ? `<button type="button" class="lh-btn is-quiet" data-act="add">+ Add ${esc(batchName(p).toLowerCase())}</button>` : ""}`;
    total();
    fillLow();
  };

  const readRows = () => [...dlg.querySelectorAll(".kit-set-table tbody tr")].map((tr) => {
    const v = (c) => (tr.querySelector(`[data-c="${c}"]`) || {}).value || "";
    return { batch: v("batch").trim().toUpperCase(), expiry: v("expiry"), sealed: v("sealed"), open: v("open") };
  });

  const total = () => {
    const p = product();
    const now = Math.round(readRows().reduce((a, r) => a + (parseInt(r.sealed, 10) || 0) * p.dosePer + (Number(r.open) || 0), 0) * 10) / 10;
    $('[data-role="total"]').innerHTML = `Total: <strong>${now} ${esc(p.doseUnit)}</strong>
      <span class="muted"> · the portal has ${wasUnits} ${esc(p.doseUnit)} now</span>`;
  };

  dlg.addEventListener("change", (e) => { if (e.target.matches('[data-f="who"], [data-f="product"]')) { showErr(""); render(); } });
  dlg.addEventListener("input", (e) => {
    showErr("");
    if (e.target.dataset.f === "lowAt") lowHint(); else total();
  });
  // Enter in the low level box saves the low level, not the kit
  dlg.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.dataset.f === "lowAt") {
      e.preventDefault();
      const b = $('[data-act="low-save"]');
      if (!b.disabled) b.click();
    }
  });
  dlg.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    if (b.dataset.act === "cancel") dlg.close();
    if (b.dataset.act === "add") { $(".kit-set-table tbody").insertAdjacentHTML("beforeend", rowHtml(product())); total(); }
    if (b.dataset.act === "rm") {
      const body = $(".kit-set-table tbody");
      b.closest("tr").remove();
      if (!body.children.length) body.insertAdjacentHTML("beforeend", rowHtml(product()));
      total();
    }
    if (b.dataset.act === "low-save") {
      b.disabled = true;
      showErr("");
      const label = `${who().name} · ${product().name}`;
      saveLow()
        .then((did) => { if (did) showToast(`Low level saved: ${label}.`); lowHint(); })
        .catch((ex) => {
          console.error("Kit low level not saved:", ex);
          showErr(ex && ex.code === "permission-denied"
            ? "Couldn't save the low level. This needs Manage inventory access."
            : (ex && ex.message) || "Couldn't save the low level. Try again.");
          lowHint();
        });
    }
  });

  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const low = lowReady ? readLow() : { v: null };
    if (low.error) { showErr(low.error); $('[data-f="lowAt"]').focus(); return; }
    const btn = $('[type="submit"]');
    btn.disabled = true;
    btn.textContent = "Saving…";
    showErr("");
    try {
      const s = who();
      const r = await setKitBalance({
        staffUid: s.uid, staffName: s.name, product: product(), rows: readRows(), note: $('[data-f="note"]').value,
      }, staff);
      // A low level typed but not saved yet goes with the kit (only once the levels have loaded)
      let lowNote = "";
      if (lowReady) {
        try { if (await saveLow()) lowNote = " Low level saved."; }
        catch (ex) { console.error("Kit low level not saved:", ex); lowNote = " The low level wasn't saved."; }
      }
      showToast(`${s.name}'s kit: ${r.before} → ${r.after} ${r.unit}.${lowNote}`);
      dlg.close();
      onSaved();
    } catch (ex) {
      console.error("Set kit failed:", ex);
      showErr(ex && ex.code === "permission-denied"
        ? "Couldn't save. The Firestore rules need to let admins write to inv_kits for other staff."
        : (ex && ex.message) || "Couldn't save. Try again.");
      btn.disabled = false;
      btn.textContent = "Save kit";
    }
  });

  dlg.addEventListener("close", () => dlg.remove());
  render();
  dlg.showModal();

  loadKitLowLevels()
    .then((l) => { levels = l; lowReady = true; if (dlg.isConnected) fillLow(); })
    .catch((ex) => {
      console.warn("Kit low levels not loaded:", ex);
      if (dlg.isConnected) $('[data-role="lowhint"]').textContent = "Couldn't load the low levels. Close this and open it again.";
    });
}

// Vials already in an injector's kit (set by hand) that were never taken off the Shelf
export async function openKitFromShelfDialog({ staff, injectors, products, kits, uid = "", productId = "", onSaved = () => {} }) {
  const kitProducts = products.filter((p) => p.active && isKitProduct(p));
  if (!kitProducts.length || !injectors.length) { showToast("No injectors or kit products found."); return; }
  let lots;
  try { lots = await listAllLots(); }
  catch (ex) { console.error("Lots not loaded:", ex); showToast("Couldn't load the Shelf stock. Try again."); return; }

  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog inv-dlg kit-set-dlg";
  dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head">
        <h3>Taken from the Shelf, already in their kit</h3>
        <p>For vials you added to someone's kit by hand that are still showing on the Shelf. The Shelf goes down;
          their kit doesn't change. It's recorded as taken into their kit.</p>
      </div>
      <div class="lh-two">
        <label class="lh-field"><span class="lh-label">Injector</span>
          <select class="fb-select" data-f="who">${injectors.map((s) =>
            `<option value="${esc(s.uid)}"${s.uid === uid ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
        <label class="lh-field"><span class="lh-label">Product</span>
          <select class="fb-select" data-f="product">${kitProducts.map((p) =>
            `<option value="${esc(p.id)}"${p.id === productId ? " selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      </div>
      <div data-role="rows"></div>
      <label class="lh-field"><span class="lh-label">Note</span>
        <input class="fe-input" data-f="note" maxlength="300" placeholder="e.g. Took it from the Shelf on 27 Oct; her kit was set by hand" /></label>
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Take off the Shelf</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);

  const $ = (s) => dlg.querySelector(s);
  const err = $(".lh-error");
  const showErr = (m) => { err.textContent = m || ""; err.hidden = !m; };
  const product = () => kitProducts.find((p) => p.id === $('[data-f="product"]').value);
  const who = () => injectors.find((s) => s.uid === $('[data-f="who"]').value);
  const unitsWord = (p) => (/(s|x|ch|sh)$/i.test(p.stockUnit || "") ? `${p.stockUnit}es` : `${p.stockUnit || "unit"}s`);
  let rows = [];

  const render = () => {
    const p = product();
    const s = who();
    rows = kits.filter((k) => k.staffUid === s.uid && k.productId === p.id).map((k) => ({
      k, lot: lots.find((l) => l.id === lotId(p.id, "shelf", k.batch, k.expiry) && l.qty > 0) || null,
    }));
    $('[data-role="rows"]').innerHTML = rows.length ? `<table class="inv-table kit-shelf-table" style="width:100%;table-layout:auto">
        <thead><tr>
          <th>${esc(batchName(p))}</th><th>In ${esc(s.name)}'s kit</th><th>On the Shelf</th>
          <th style="width:11rem;white-space:nowrap">How many came from it</th>
        </tr></thead>
        <tbody>${rows.map((r, i) => `<tr>
          <td>${esc(r.k.batch || "-")}${r.k.expiry ? ` <span class="muted">exp ${esc(r.k.expiry)}</span>` : ""}</td>
          <td>${r.k.sealed} unopened${r.k.open ? ` + ${r.k.open} ${esc(p.doseUnit)}` : ""}</td>
          <td>${r.lot ? esc(plural(r.lot.qty, p.stockUnit)) : '<span class="muted">None of this batch</span>'}</td>
          <td style="width:11rem;white-space:nowrap">${r.lot ? `
            <span style="display:inline-flex;align-items:center;gap:.5rem">
              <input class="fe-input" type="number" min="0" max="${r.lot.qty}" step="1" inputmode="numeric"
                data-i="${i}" placeholder="0"
                style="width:5.5rem;min-width:5.5rem;height:2.5rem;padding:0 .5rem;text-align:center;font-size:1rem" />
              <span class="muted">${esc(unitsWord(p))}</span>
            </span>` : ""}</td></tr>`).join("")}</tbody></table>`
      : `<p class="inv-hint">${esc(s.name)} has none of this in their kit.</p>`;
    const first = dlg.querySelector("[data-i]");
    if (first) first.focus();
  };

  dlg.addEventListener("change", (e) => { if (e.target.matches('[data-f="who"], [data-f="product"]')) { showErr(""); render(); } });
  dlg.addEventListener("input", () => showErr(""));
  $('[data-act="cancel"]').addEventListener("click", () => dlg.close());

  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const p = product();
    const s = who();
    const work = [...dlg.querySelectorAll("[data-i]")]
      .map((el) => ({ r: rows[+el.dataset.i], n: parseInt(el.value, 10) || 0 }))
      .filter((w) => w.n > 0);
    if (!work.length) { showErr("Enter how many came from the Shelf."); return; }
    const bad = work.find((w) => w.n > w.r.lot.qty);
    if (bad) { showErr(`Only ${plural(bad.r.lot.qty, p.stockUnit)} of ${bad.r.k.batch} on the Shelf.`); return; }
    const note = $('[data-f="note"]').value.trim();
    if (!note) { showErr("Add a note saying what happened."); return; }

    const btn = $('[type="submit"]');
    btn.disabled = true;
    btn.textContent = "Saving…";
    let done = 0;
    try {
      for (const w of work) {
        await recordKitFromShelf({ staffUid: s.uid, staffName: s.name, product: p, lot: w.r.lot, vials: w.n, note }, staff);
        done += w.n;
      }
      showToast(`${plural(done, p.stockUnit)} taken off the Shelf. ${s.name}'s kit didn't change.`);
      dlg.close();
      onSaved();
    } catch (ex) {
      console.error("Kit from Shelf failed:", ex);
      showErr((done ? `${plural(done, p.stockUnit)} done, then: ` : "") + (ex && ex.code === "permission-denied"
        ? "Couldn't save. This needs Manage inventory access."
        : (ex && ex.message) || "Couldn't save. Try again."));
      btn.disabled = false;
      btn.textContent = "Take off the Shelf";
    }
  });

  dlg.addEventListener("close", () => dlg.remove());
  render();
  dlg.showModal();
}
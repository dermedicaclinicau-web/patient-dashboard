// Paper records → "From the scan": the products read off a scanned treatment record (Code.gs op "readProducts").
// Each line is checked against stock the same way as "+ A batch that's no longer in stock", and comes out in the
// same shape (cs.extra), so ticked lines are taken off by the same saveCs as the rest: once per scan, dated the
// treatment day, counts corrected. Nothing in this file changes stock.
import { callApi } from "./appointments.js";
import { isKitProduct, isSharedProduct, isMachineProduct, listOpenContainers, getPlaces, batchName } from "./inventory-api.js";
import { escapeHtml as esc } from "./utils.js";
import { can } from "./perms.js";

const unitKey = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "").replace(/(es|s)$/, "");
const sameUnit = (a, b) => !!unitKey(a) && unitKey(a) === unitKey(b);
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const say = (t) => t.charAt(0).toUpperCase() + t.slice(1);
// A Firestore time, Date or ISO string → "2026-12-17" (Perth, the browser's time)
const dateKeyOf = (d) => {
  const x = d && typeof d.toDate === "function" ? d.toDate() : d instanceof Date ? d : d ? new Date(d) : null;
  if (!x || isNaN(x)) return "";
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
};
const fullDay = (e) => (/^\d{4}-\d{2}-\d{2}$/.test(e || "") ? e : "");
const niceDay = (k) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k || "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : k || "";
};
const TONE = { ready: "ok", check: "warn", done: "muted", wait: "info" };
const LABEL = { ready: "Ready", check: "Check", done: "Already recorded", wait: "Waiting" };

// o: { fileId, staff, auto, h: { batchesEver, kitBatchesEver, whyEmpty, whyNotInKit, countsAfter, normBatch, productsOnce },
//      patientId(), date(), owner(), beforeStock(date), onRead(read), onChange() }
export function createScanRead(o) {
  injectStyles();
  const s = { state: "idle", read: null, lines: [], err: "", seq: 0, rseq: 0, prods: null, ownerUid: null, resolving: false };
  const el = document.createElement("div");
  el.className = "ppr-sr";
  const owner = () => o.owner() || null;
  const ownerUid = () => (owner() || { uid: o.staff.uid }).uid;
  const prodOf = (id) => (s.prods || []).find((p) => p.id === id) || null;
  const changed = () => { if (o.onChange) o.onChange(); };
  // Machine cartridges: what's fitted now, and the machines' names (read once per scan read)
  let openJob = null, placeJob = null;
  const openOnce = () => openJob || (openJob = listOpenContainers().catch((e) => { openJob = null; throw e; }));
  const placesOnce = () => placeJob || (placeJob = getPlaces().catch(() => []));
  const machineName = async (p) => ((await placesOnce()).find((x) => x.id === p.machine) || {}).name || "the machine";
  /* ---------- One line against stock → { status, why, x, tick, qty } ---------- */
  async function resolve(l) {
    if (l.srv === "done") return { status: "done", why: l.srvWhy || "Already recorded for this visit." };
    const p = prodOf(l.pid);
    if (!p) {
      return { status: "check", why: l.pid ? "That product isn't active any more. Choose another."
        : "Not matched to a product. Choose it below, or enter it in Products used above." };
    }
    if (isMachineProduct(p) && p.machine) return resolveMachine(l, p);
    if (l.counterStart != null) {
      return { status: "check", why: `A counter was read (${l.counterStart} → ${l.counterEnd}), but ${p.name} isn't fitted to a machine. Choose the cartridge, or enter it in Products used above.` };
    }
    const kit = isKitProduct(p);
    if (!kit && (p.usage !== "storage" || isSharedProduct(p) || isMachineProduct(p))) {
      return { status: "check", why: `${p.name} is recorded on the form itself. Enter it in Products used above.` };
    }
    const date = o.date();
    if (!date) return { status: "wait", why: "Choose the date of treatment first." };
    const amt = l.qtyEdit !== null ? Number(l.qtyEdit) : Number(l.amount);
    if (!(amt > 0)) return { status: "check", why: "No amount written. Type how much was used." };
    if (o.beforeStock(date)) {
      const qty = kit ? r1(amt) : Math.max(1, Math.round(amt));
      const lot = { id: "", loc: kit ? "kit" : "shelf", batch: l.batch, expiry: l.expiry, qty: 0 };
      return { status: "ready", tick: true, qty, why: "Before the portal's stock started: noted on the record only.",
        x: { p, lot, qty, dose: 0, plan: "before", text: "", kit, kitUid: kit && owner() ? owner().uid : "",
          ref: "", batch: l.batch, expiry: l.expiry } };
    }
    return kit ? resolveKit(l, p, amt, date) : resolveStore(l, p, amt, date);
  }

  async function resolveStore(l, p, amt, date) {
    let qty = Math.round(amt), dose = 0, why = "", sure = true;
    // Written in the dose unit ("2 mL"): worked out in stock units
    if (l.qtyEdit === null && l.unit && !sameUnit(l.unit, p.stockUnit) && p.doseUnit && sameUnit(l.unit, p.doseUnit)) {
      const per = Number(p.dosePer) || 0;
      dose = amt;
      qty = per > 0 ? Math.max(1, Math.ceil(amt / per - 1e-9)) : 1;
      sure = per > 0 && Math.abs(qty * per - amt) < 1e-6;
      why = `Written as ${amt} ${l.unit}, so ${qty} ${p.stockUnit}.${sure ? "" : " Check that's right."}`;
    }
    if (qty < 1) qty = 1;
    const nb = o.h.normBatch(l.batch);
    const exp = l.expiry || "";
    const expOk = (e) => !exp || !e || e.startsWith(exp) || exp.startsWith(e);
    const lots = await o.h.batchesEver(p.id);
    let cand;
    if (nb) cand = lots.filter((x) => o.h.normBatch(x.batch) === nb && expOk(x.expiry));
    else {
      if (p.tracked) return { status: "check", qty, why: "No batch number read off the scan. Enter it in Products used above." };
      cand = lots.filter((x) => x.qty >= qty);   // oldest expiry first
      why = [why, "No batch written: the oldest batch in stock."].filter(Boolean).join(" ");
    }
    cand = cand.slice().sort((a, b) => Number(b.qty >= qty) - Number(a.qty >= qty)
      || (a.loc === "shelf" ? 0 : 1) - (b.loc === "shelf" ? 0 : 1));
    const lot = cand[0] || null;
    if (lot && lot.qty >= qty) {
      const c = (await o.h.countsAfter(date, ownerUid()))[`${p.id}|${lot.loc}`];
      if (c && c.adjusted) {
        return { status: "ready", tick: true, qty, x: { p, lot, qty, dose, plan: "counted", text: "" },
          why: `Counted on ${niceDay(c.adjDate)} and the shortfall accepted, so it's noted on the record only.` };
      }
      return { status: sure ? "ready" : "check", tick: sure, qty, why, x: { p, lot, qty, dose, plan: "ok", text: "" } };
    }
    if (lot && lot.qty > 0) {
      return { status: "check", qty, why: `Only ${lot.qty} ${p.stockUnit} left in that batch. Enter it in Products used above.` };
    }
    const empty = lot || { id: "", loc: "shelf", batch: l.batch, expiry: exp, qty: 0 };
    const w = await o.h.whyEmpty(p, empty, qty, date);
    return { status: w.plan === "short" || !sure ? "check" : "ready", tick: w.plan !== "short" && sure, qty,
      why: [why, w.text].filter(Boolean).join(" "), x: { p, lot: empty, qty, dose, ...w } };
  }

  async function resolveKit(l, p, amt, date) {
    const me = owner();
    if (!me) return { status: "wait", why: "Choose who did the treatment. It comes out of their kit." };
    if (l.qtyEdit === null && l.unit && !sameUnit(l.unit, p.doseUnit)) {
      return { status: "check", qty: amt, why: `Written as ${amt} ${l.unit}. Type how many ${p.doseUnit} were used.` };
    }
    if (me.uid !== o.staff.uid && !can("inventory.manage")) {
      return { status: "check", why: `It comes out of ${me.name}'s kit, which needs Manage inventory access. Ask ${me.name} to enter it.` };
    }
    const qty = r1(amt);
    const nb = o.h.normBatch(l.batch);
    const exp = l.expiry || "";
    const expOk = (e) => !exp || !e || e.startsWith(exp) || exp.startsWith(e);
    if (!nb && p.tracked) return { status: "check", qty, why: "No batch number read off the scan. Enter it in Products used above." };
    const kits = (await o.h.kitBatchesEver(p.id)).filter((k) => k.staffUid === me.uid);
    const k = kits.find((x) => (!nb || (o.h.normBatch(x.batch) === nb && expOk(x.expiry))) && x.units >= qty);
    if (k) {
      const x = { p, lot: { id: k.id, loc: "kit", batch: k.batch, expiry: k.expiry, qty: 0 }, kit: true, kitUid: me.uid,
        ref: k.id, batch: k.batch, expiry: k.expiry, qty, dose: qty, text: "" };
      const c = (await o.h.countsAfter(date, me.uid))[`${p.id}|kit`];
      if (c && c.adjusted) {
        return { status: "ready", tick: true, qty, x: { ...x, plan: "counted" },
          why: `${me.name}'s kit was counted on ${niceDay(c.adjDate)} and the shortfall accepted, so it's noted on the record only.` };
      }
      return { status: "ready", tick: true, qty, x: { ...x, plan: "ok" }, why: nb ? "" : `No batch written: the oldest in ${me.name}'s kit.` };
    }
    if (!nb) return { status: "check", qty, why: `Not enough left in ${me.name}'s kit. Enter it in Products used above.` };
    if (!can("inventory.manage")) {
      return { status: "check", qty, why: `That batch isn't in ${me.name}'s kit now. Someone with Manage inventory needs to enter it.` };
    }
    const w = await o.h.whyNotInKit(p, me, l.batch, fullDay(exp), qty, date);
    if (w.plan === "stop") return { status: "check", qty, why: w.text };
    if (w.plan === "colleague") {
      const ot = w.other;
      return { status: "check", tick: false, qty,
        why: `${ot.batch || "That batch"} is in ${ot.staffName}'s kit (${ot.units} ${p.doseUnit}). Tick it to take it from there, if ${me.name} used that vial.`,
        x: { ...w, p, qty, kitUid: ot.staffUid, ref: ot.id, batch: ot.batch, expiry: ot.expiry,
          lot: { id: ot.id, loc: "kit", batch: ot.batch, expiry: ot.expiry, qty: 0 },
          text: `Taken from ${ot.staffName}'s kit: ${me.name} used a vial from it.` } };
    }
    return { status: w.plan === "short" ? "check" : "ready", tick: w.plan !== "short", qty, why: w.text,
      x: { ...w, p, qty, lot: { id: w.ref || "", loc: "kit", batch: w.batch, expiry: w.expiry, qty: 0 } } };
  }

  // A machine cartridge: the shots come off the one that was on the machine that day.
  // A new one is never fitted for a past treatment.
  async function resolveMachine(l, p) {
    const date = o.date();
    if (!date) return { status: "wait", why: "Choose the date of treatment first." };
    const unit = p.doseUnit || "shots";
    const shots = Math.round(l.qtyEdit !== null ? Number(l.qtyEdit) : Number(l.amount));
    if (!(shots > 0)) return { status: "check", why: `No ${unit} written. Type how many were used.` };
    if (l.qtyEdit === null && l.counterStart == null && l.unit && !sameUnit(l.unit, unit)) {
      return { status: "check", qty: shots, why: `Written as ${l.amount} ${l.unit}. Type how many ${unit} were used.` };
    }
    const mName = await machineName(p);
    const line = (c) => ({
      productId: p.id, name: p.name, kind: "machine", unit, stockUnit: p.stockUnit, doseUnit: unit, dosePer: p.dosePer,
      batchLabel: batchName(p), loc: "shelf", block: false, machine: p.machine, machineName: mName,
      rows: [{ amount: shots, openIds: c ? [c.id] : [], lots: [] }],
    });
    const counter = l.counterStart != null ? `counter ${l.counterStart} → ${l.counterEnd}: ` : "";
    if (o.beforeStock(date)) {
      return { status: "ready", tick: true, qty: shots, why: "Before the portal's stock started: noted on the record only.",
        x: { p, qty: shots, plan: "before", line: line(null) } };
    }
    const leftOf = (c) => r2(Math.max(0, (Number(c.size) || Number(p.dosePer) || 0) - (Number(c.used) || 0)));
    const fitted = (await openOnce()).filter((c) => c.productId === p.id && c.kind === "machine" && c.place === p.machine);
    if (!fitted.length) {
      return { status: "check", qty: shots,
        why: `Nothing is fitted to ${mName} on the portal, so there's nothing to take the ${unit} off. Ask an Admin to check ${mName} in Inventory.` };
    }
    // Only the one that was already on the machine that day
    const then = fitted.filter((c) => { const k = dateKeyOf(c.openedAt); return !k || k <= date; })
      .sort((a, b) => leftOf(b) - leftOf(a));
    if (!then.length) {
      return { status: "ready", tick: true, qty: shots, x: { p, qty: shots, plan: "counted", line: line(null) },
        why: say(`${counter}the ${p.stockUnit} on ${mName} now was fitted on ${niceDay(dateKeyOf(fitted[0].openedAt))}, after this treatment. `
          + "The one used that day is already finished, so it's noted on the record only.") };
    }
    const c = then[0];
    const left = leftOf(c);
    const tag = `${p.stockUnit} on ${mName}${c.batch ? ` (${c.batch})` : ""}`;
    if (left < shots) {
      return { status: "check", tick: false, qty: shots, x: { p, qty: shots, plan: "short", line: line(c) },
        why: say(`${counter}only ${left} ${unit} left on the ${tag} on the portal. Check the counter. Tick it to take what's there; the rest is saved short.`) };
    }
    const end = Number(l.counterEnd);
    const hint = l.counterStart != null && l.counterEnd != null && Number.isFinite(end) && Number(l.counterStart) > end
      ? ` After this, the portal has ${r2(left - shots)} ${unit} left on it. The paper says ${end} were left after this treatment.` : "";
    return { status: "ready", tick: true, qty: shots, x: { p, qty: shots, plan: "ok", line: line(c) },
      why: say(`${counter}${shots} ${unit} off the ${tag}.${hint}`) };
  }

  function applyRes(l, r) {
    Object.assign(l, { status: r.status, why: r.why || "", x: r.x || null, qty: r.qty !== undefined ? r.qty : l.qty });
    l.take = !!l.x && (l.touched ? l.take : !!r.tick);
  }
  const failRes = (e) => { console.warn("Scan line not checked:", e); return { status: "check", why: "Couldn't check the stock for this. Press Read the scan again." }; };

  async function resolveAll() {
    const my = ++s.rseq;
    s.resolving = true;
    draw();
    try { if (!s.prods) s.prods = (await o.h.productsOnce()).filter((p) => p.active); }
    catch { s.resolving = false; s.state = "error"; s.err = "Couldn't load the products. Try again."; draw(); return; }
    const out = await Promise.all(s.lines.map((l) => resolve(l).catch(failRes)));
    if (my !== s.rseq) return;
    s.ownerUid = ownerUid();
    s.lines.forEach((l, i) => applyRes(l, out[i]));
    s.resolving = false;
        draw();
    changed();
  }

  // One line again, after its product or amount is changed
  async function resolveOne(l) {
    l.seq = (l.seq || 0) + 1;
    const my = l.seq;
    l.busy = true;
    draw();
    const r = await resolve(l).catch(failRes);
    if (my !== l.seq) return;
    l.busy = false;
    l.touched = false;
    applyRes(l, r);
    draw();
    changed();
  }

  /* ---------- Reading (the AI only reads a scan once; after that it's the saved read) ---------- */
  async function load(fresh = false) {
    const my = ++s.seq;
    s.state = "loading";
    s.err = "";
    openJob = null;
    draw();
    try {
      const r = await callApi({ action: "paper", op: "readProducts", fileId: o.fileId,
        patientId: o.patientId() || "", recordDate: o.date() || "", fresh });
      if (my !== s.seq) return;
      if (r && r.problem) throw new Error(r.problem);
      if (!r || r.ok !== true) {
        throw new Error(r && r.error === "BAD_REQUEST"
          ? "Reading products needs the latest Code.gs. Deploy it as a new version, then try again."
          : "Couldn't read the scan. Try again.");
      }
      const old = new Map(s.lines.map((l) => [l.key, l]));
      s.read = r.read || {};
      s.lines = (r.lines || []).map((x, i) => {
        const key = `${i}|${x.text}`;
        const was = fresh ? null : old.get(key);   // keeps what staff changed when the patient or date changes
        return {
          key, text: x.text || "", batch: x.batch || "", expiry: x.expiry || "", unit: x.unit || "",
          amount: x.amount, counterStart: x.counterStart, counterEnd: x.counterEnd, sticker: !!x.sticker,
          srv: x.status, srvWhy: x.why || "",
          pid: was && was.learned ? was.pid : x.productId || "", learned: !!(was && was.learned),
          qtyEdit: was ? was.qtyEdit : null, take: was ? was.take : false, touched: !!(was && was.touched),
          status: "wait", why: "", x: null, qty: null,
        };
      });
      s.state = "ready";
      if (o.onRead) o.onRead(s.read);
      await resolveAll();
    } catch (e) {
      if (my !== s.seq) return;
      s.state = "error";
      s.err = (e && e.message) || "Couldn't read the scan. Try again.";
      draw();
    }
  }

  // The patient or date changed: "Already recorded" is worked out again (no new AI read)
  let refreshTimer = 0;
  function refresh() {
    if (s.state !== "ready") return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => load(false), 400);
  }

  // drawProducts redraws the products area, so the list is put back into its new spot each time
  function attach(host) {
    if (!host) return;
    host.appendChild(el);
    if (s.state === "ready" && !s.resolving && s.ownerUid !== null && s.ownerUid !== ownerUid()) resolveAll();
    else draw();
  }

  /* ---------- Drawing ---------- */
  function prodOptions(cur) {
    return `<option value="">${cur ? "Not matched" : "Choose the product…"}</option>` + (s.prods || [])
      .slice().sort((a, b) => String(a.name).localeCompare(String(b.name), "en-AU"))
      .map((p) => `<option value="${esc(p.id)}"${p.id === cur ? " selected" : ""}>${esc(p.name)}${isKitProduct(p) ? " (kit)" : ""}</option>`)
      .join("");
  }

  function row(l, i) {
    const p = prodOf(l.pid);
    const kit = !!p && isKitProduct(p);
    const mc = !!p && isMachineProduct(p);
    const bits = [l.batch && `Batch ${l.batch}`, l.expiry && `Exp ${l.expiry}`,
      l.amount !== null && l.amount !== undefined && `${l.amount}${l.unit ? ` ${l.unit}` : ""}`].filter(Boolean).join(" · ");
    const showQty = !!p && l.status !== "done";
    const qtyVal = l.qtyEdit !== null ? l.qtyEdit : l.qty !== null ? l.qty : l.amount !== null && l.amount !== undefined ? l.amount : "";
    return `<li class="ppr-sr-row is-${TONE[l.status] || "warn"}">
      <input type="checkbox" class="ppr-sr-tick" data-srtake="${i}" aria-label="Take ${esc(p ? p.name : l.text)} off stock"${
        l.take ? " checked" : ""}${l.x && !l.busy ? "" : " disabled"} />
      <div class="ppr-sr-main">
        <div class="ppr-sr-top"><strong>${esc(p ? p.name : l.text || "Unknown product")}</strong>
          <span class="ppr-pill is-${TONE[l.status] || "warn"}">${esc(l.busy ? "Checking…" : LABEL[l.status] || "")}</span></div>
        <small>On the paper: “${esc(l.text)}”${bits ? ` · ${esc(bits)}` : ""}${l.sticker ? " · sticker" : ""}</small>
        ${l.why ? `<small class="ppr-sr-why">${esc(l.why)}</small>` : ""}
        ${l.status !== "done" ? `<div class="ppr-sr-tools">
          ${showQty ? `<label class="ppr-sr-qty"><input type="number" class="fe-input" min="0" step="${kit ? "0.5" : "1"}"
            inputmode="decimal" data-srqty="${i}" value="${esc(qtyVal)}" /> ${esc(kit || mc ? p.doseUnit : p.stockUnit)}</label>` : ""}
          <select class="fb-select" data-srprod="${i}" aria-label="Product">${prodOptions(l.pid)}</select></div>` : ""}
      </div></li>`;
  }

  function draw() {
    if (!el.isConnected) return;   // drawn when it's put back on screen
    const box = (inner) => { el.innerHTML = `<div class="ppr-sr-box"><div class="ppr-cs-head"><strong>From the scan</strong>${inner.head || ""}</div>${inner.body}</div>`; };
    if (s.state === "idle") {
      box({ body: `<p class="fe-note">Read the products written on the paper, and check them against stock.</p>
        <button type="button" class="lh-btn" data-sract="read">Read the products from the scan</button>` });
      return;
    }
    if (s.state === "loading") {
      box({ body: '<p class="bk-none">Reading the scan… about 10 to 20 seconds the first time.</p>' });
      return;
    }
    if (s.state === "error") {
      box({ body: `<p class="lh-error">${esc(s.err)}</p><button type="button" class="lh-btn" data-sract="read">Try again</button>` });
      return;
    }
    const n = (k) => s.lines.filter((l) => l.status === k).length;
    const sum = [n("ready") && `${n("ready")} ready`, n("check") && `${n("check")} to check`,
      n("done") && `${n("done")} already recorded`, n("wait") && `${n("wait")} waiting`].filter(Boolean).join(" · ");
    const rd = s.read || {};
    const info = [rd.form || rd.formRead, rd.date && niceDay(rd.date), rd.clinician || rd.clinicianRead].filter(Boolean).join(" · ");
    box({
      head: `<span class="ppr-sr-sum">${esc(sum || "Nothing written")}</span>
        <button type="button" class="rc-link" data-sract="fresh">Read the scan again</button>`,
      body: `${info ? `<p class="fe-note">On the paper: ${esc(info)}</p>` : ""}
        ${rd.note ? `<p class="fe-note">${esc(rd.note)}</p>` : ""}
        ${s.resolving ? '<p class="bk-none">Checking against stock…</p>' : ""}
        ${s.lines.length ? `<ul class="ppr-sr-list">${s.lines.map(row).join("")}</ul>
          <p class="fe-note">Ticked lines come off stock when you file the scan (or press Save products used), dated the treatment day.
            Don't enter them in Products used above as well.</p>`
          : '<p class="fe-note">No products are written on this record.</p>'}`,
    });
  }

  /* ---------- Taps ---------- */
  el.addEventListener("click", (e) => {
    const a = e.target.closest("[data-sract]");
    if (!a || s.state === "loading") return;
    if (a.dataset.sract === "read") load(false);
    if (a.dataset.sract === "fresh") load(true);
  });
  el.addEventListener("change", (e) => {
    const t = e.target;
    const tk = t.dataset.srtake, pr = t.dataset.srprod, q = t.dataset.srqty;
    if (tk !== undefined) {
      const l = s.lines[Number(tk)];
      if (l) { l.take = t.checked; l.touched = true; changed(); }
      return;
    }
    if (pr !== undefined) {
      const l = s.lines[Number(pr)];
      if (l) { l.pid = t.value; l.learned = !!t.value; l.qtyEdit = null; l.touched = false; resolveOne(l); }
      return;
    }
    if (q !== undefined) {
      const l = s.lines[Number(q)];
      if (l) { l.qtyEdit = t.value === "" ? null : Number(t.value); resolveOne(l); }
    }
  });

  if (o.auto) load(false);   // already read by ScanSnap: no AI, just the saved read and stock checks

  return {
    attach, load, refresh,
    started: () => s.state !== "idle",
    pending: () => s.state === "loading" || s.resolving || s.lines.some((l) => l.busy),
    // Ticked lines, in the same shape as cs.extra
    picks: () => s.lines.filter((l) => l.take && l.x && !l.busy).map((l) => ({ ...l.x, fromScan: true })),
    // Products staff matched by hand: Code.gs remembers them (paperLearn_)
    learn: () => s.lines.filter((l) => l.learned && l.pid && l.text).map((l) => ({ text: l.text, productId: l.pid })),
    // Ticked here and also entered in Products used above
    dupes: (fieldIds) => {
      const set = new Set(fieldIds || []);
      return s.lines.filter((l) => l.take && l.x && set.has(l.x.p.id)).map((l) => l.x.p.name);
    },
  };
}

function injectStyles() {
  if (document.getElementById("ppr-sr-styles")) return;
  const st = document.createElement("style");
  st.id = "ppr-sr-styles";
  st.textContent = `
.ppr-sr-box{margin-top:12px;padding:12px;border:1px solid #99f6e4;border-radius:12px;background:#f0fdfa}
.ppr-sr-sum{margin-left:8px;font-size:13px;color:#0f766e}
.ppr-sr-box .ppr-cs-head .rc-link{margin-left:auto}
.ppr-sr-list{display:flex;flex-direction:column;gap:8px;margin:8px 0;padding:0;list-style:none}
.ppr-sr-row{display:flex;gap:10px;padding:10px;border:1px solid #e2e8f0;border-radius:10px;background:#fff}
.ppr-sr-row.is-warn{border-color:#fcd34d;background:#fffdf5}
.ppr-sr-row.is-muted{opacity:.7}
.ppr-sr-tick{flex:none;width:20px;height:20px;margin-top:2px;accent-color:#0f766e}
.ppr-sr-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.ppr-sr-top{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.ppr-sr-main small{font-size:12.5px;color:#64748b}
.ppr-sr-main small.ppr-sr-why{color:#92400e}
.ppr-sr-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:4px}
.ppr-sr-qty{display:inline-flex;align-items:center;gap:6px;font-size:13px}
.ppr-sr-qty input{width:84px}
.ppr-sr-tools select{max-width:260px}`;
  document.head.appendChild(st);
}
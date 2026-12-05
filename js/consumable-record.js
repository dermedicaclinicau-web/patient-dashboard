// Scanner → Checkout to room or device: what a room or machine used, from one photo of it.
// 1 Where are you? · 2 Take a photo of exactly what you're taking · 3 Is this right? · 4 Saved.
// The AI finds the products; staff check them, then it comes off stock: the room's own first, then the Main shelf,
// then any other room or machine that has it (oldest expiry first). Save always works: anything not found anywhere,
// or a stock write that fails, is saved to "Used, but not in stock" (inv_not_in_stock) for an Admin to sort out.
// A product already on a treatment record today is only logged, unless staff say it's extra.
// A machine consumable (e.g. an Ultraformer cartridge) is fitted when it's saved: one spare comes off stock (the machine's
// own, the Main shelf, then another room), or with none anywhere it's still fitted and left for an Admin. The one on the
// machine is marked finished. Not recognised: the likely products are shown as photos to tap, or a close-up is read again.
// What it learns (label words, what each room takes, how products look) is shared with every device.
import {
  getPlaces, orderedPlaces, listProducts, isKitProduct, isMachineProduct, isSharedProduct,
  recordRoomUse, roomUseContext, getMyLastPlace, setMyLastPlace, plural, unitPlural, catLabel,
  listAllLots, listOpenContainers, openContainer, finishContainer, fitWithoutSpare, expiryState, fefo, batchName, getTopUpLevels,
} from "./inventory-api.js";
import { preparePhoto, readConsumables, uploadUsePhoto } from "./scanner-api.js";
import { showToast } from "./utils.js";
import { db, auth } from "./firebase-config.js";
import { doc, getDoc, setDoc, updateDoc, increment, serverTimestamp, collection, addDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const IC = {
  room: '<path d="M3 21h18"/><path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17"/><path d="M14 12h.01"/>',
  machine: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8"/><path d="M12 16v4"/><path d="M7 8h4"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  photo: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
};
const initials = (s) => String(s || "").replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/).slice(0, 2)
  .map((w) => w[0] || "").join("").toUpperCase() || "?";
// The product photo, or else how it looked when it was scanned here
const thumbOf = (p) => {
  const s = p && p.photos && p.photos[0] ? p.photos[0].thumb : (p && seenOf(p.id)[0] ? seenOf(p.id)[0].url : "");
  return s ? `<img src="${esc(s)}" alt="" loading="lazy" />` : `<span>${esc(initials(p ? p.name : "?"))}</span>`;
};
// For choosing: how it looked when it was scanned here first (the most familiar picture), then the product photo
const scanThumb = (p) => { const s = p && seenOf(p.id)[0]; return s ? `<img src="${esc(s.url)}" alt="" loading="lazy" />` : thumbOf(p); };
const BOXY = /\b(box|boxes|pack|packs|packet|packets|carton|cartons|bag|bags|case)\b/i;
const per = (p) => Math.max(1, parseInt(p && p.packSize, 10) || 1);
const fmt = (n) => String(+Number(n || 0).toFixed(2));
const isMc = (p) => !!p && isMachineProduct(p);

/* ---------- What the scanner has learned, shared by every device (scan_memory/main) ---------- */
// labels: the words read on a label → the product it was (from saved checkouts) · places: what each room usually takes
// seen: photos of products as they were scanned here (the newest 2). A copy is kept on this device, so it loads instantly.
const MEM_KEY = "dm.crMemory2";
const MEM_REF = () => doc(db, "scan_memory", "main");
const STOP = new Set(["the", "and", "for", "with", "box", "boxes", "pack", "packs", "bag", "bags", "of", "pcs",
  "piece", "pieces", "item", "items"]);
const wordsOf = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ")
  .filter((w) => w.length > 1 && !STOP.has(w));
const labelKey = (s) => [...new Set(wordsOf(s))].sort().join("_").slice(0, 120);
const cleanMem = (m) => ({
  labels: m && m.labels && typeof m.labels === "object" ? m.labels : {},
  places: m && m.places && typeof m.places === "object" ? m.places : {},
  seen: m && m.seen && typeof m.seen === "object" ? m.seen : {},
});
let MEM = cleanMem(null);
try { MEM = cleanMem(JSON.parse(localStorage.getItem(MEM_KEY) || "{}")); } catch { /* nothing kept yet */ }
const keepLocal = () => { try { localStorage.setItem(MEM_KEY, JSON.stringify(MEM)); } catch { /* private mode, or full */ } };
let memAt = 0;
// The shared copy, at most every 10 minutes. Never fails: the device copy is used instead.
async function loadMem(force = false) {
  if (!force && Date.now() - memAt < 10 * 60000) return;
  memAt = Date.now();
  try {
    const s = await getDoc(MEM_REF());
    if (s.exists()) { MEM = cleanMem(s.data()); keepLocal(); }
  } catch (err) { console.warn("Scanner memory not loaded:", err); memAt = 0; }
}
const seenOf = (pid) => (Array.isArray(MEM.seen[pid]) ? MEM.seen[pid] : []);
const learnedFor = (text) => { const k = labelKey(text); const x = k && MEM.labels[k]; return x && x.p ? String(x.p) : ""; };
// The labels each product has been read as, most often first: sent with the product list so the AI knows them
function aliasesOf() {
  const by = {};
  Object.values(MEM.labels).filter((x) => x && x.p && x.t)
    .sort((a, b) => (Number(b.n) || 0) - (Number(a.n) || 0))
    .forEach((x) => { const l = by[x.p] || (by[x.p] = []); if (l.length < 3 && !l.includes(x.t)) l.push(x.t); });
  return by;
}
// After a saved checkout: each label is that product, each product went to this place, and a photo of one product
// on its own becomes how it looks here. Runs in the background, so it never holds up a save.
async function teach({ placeId, items, pics }) {
  const uid = auth.currentUser && auth.currentUser.uid;
  if (!uid || (!items.length && !pics.length)) return;
  const now = new Date().toISOString();
  const labels = {}, here = {}, seen = {};
  items.forEach(({ text, productId }) => {
    if (!productId) return;
    const k = labelKey(text);
    if (k) {
      const was = MEM.labels[k];
      const same = !!was && was.p === productId;
      const t = String(text).trim().slice(0, 80);
      labels[k] = { p: productId, t, n: same ? increment(1) : 1, at: now };   // a different answer starts again
      MEM.labels[k] = { p: productId, t, n: (same ? Number(was.n) || 0 : 0) + 1, at: now };
    }
    here[productId] = increment(1);
    const pl = MEM.places[placeId] || (MEM.places[placeId] = {});
    pl[productId] = (Number(pl[productId]) || 0) + 1;
  });
  for (const pic of pics) {
    try {
      const up = pic.uploaded || await uploadUsePhoto((await preparePhoto(pic.blob, 700, 0.75)).blob);
      const list = [{ url: up.url, path: up.path, at: now }, ...seenOf(pic.productId)].slice(0, 2);
      seen[pic.productId] = list;
      MEM.seen[pic.productId] = list;
    } catch (err) { console.warn("Scanned photo not kept:", err); }
  }
  keepLocal();
  await setDoc(MEM_REF(), {
    ...(Object.keys(labels).length ? { labels } : {}),
    ...(Object.keys(here).length ? { places: { [placeId]: here } } : {}),
    ...(Object.keys(seen).length ? { seen } : {}),
    updatedAt: serverTimestamp(), updatedByUid: uid,
  }, { merge: true });
  // Kept to the 500 labels used most
  if (Object.keys(MEM.labels).length > 600) {
    await loadMem(true);
    const top = Object.fromEntries(Object.entries(MEM.labels)
      .sort((a, b) => (Number(b[1].n) || 0) - (Number(a[1].n) || 0)).slice(0, 500));
    MEM.labels = top;
    keepLocal();
    await updateDoc(MEM_REF(), { labels: top, updatedAt: serverTimestamp(), updatedByUid: uid });
  }
}

export function mountConsumableRecord(el, { staff, onExit = null } = {}) {
  if (!el) return;
  injectStyles();
  injectExtraStyles();
  const st = { step: "place", places: [], products: [], place: null, last: "", photo: null, base64: "", photoUrl: "",
    items: [], ctx: new Map(), busy: false, err: "", saved: [], big: false,
    fit: null,          // machine consumables: spares and what's fitted, read when one is in the list
    room: new Set() };  // what the chosen room or device keeps: the first guesses for anything not recognised
  const prodOf = (id) => st.products.find((p) => p.id === id) || null;
  const placeOf = (id) => st.places.find((x) => x.id === id) || null;
  const units = (it, p) => (it.mode === "box" ? it.n * per(p) : it.n);
  /* ---------- Used, but not in stock: saved for the Admins to sort out, so staff are never stuck ---------- */
  const errText = (ex) => String((ex && (ex.code || ex.message)) || "unknown").slice(0, 300);
  async function logNotInStock(p, { qty, kind, reason, error = "", photo = null }) {
    const u = auth.currentUser;
    await addDoc(collection(db, "inv_not_in_stock"), {
      productId: String(p.id), productName: String(p.name || "").slice(0, 150),
      qty: Math.max(0.01, Number(qty) || 1), unit: String(p.stockUnit || "").slice(0, 40),
      place: String(st.place.id), placeName: String(st.place.name || "").slice(0, 120),
      kind, reason, error: String(error || "").slice(0, 300),
      photoUrl: photo && photo.url ? String(photo.url).slice(0, 1000) : "",
      status: "open", by: String((staff && staff.name) || "").slice(0, 120), byUid: u ? u.uid : "", at: serverTimestamp(),
    });
  }

  /* ---------- Machine consumables: fitted when saved (lines are recorded on the treatment record) ---------- */
  const machineName = (p) => (placeOf(p.machine) || {}).name || "the machine";
  // The ones fitted now, what's left on them, and the spares that could be fitted (the machine's own first, never expired)
  function fitInfo(p) {
    const f = st.fit || { lots: [], open: [] };
    const fitted = f.open.filter((c) => c.productId === p.id && c.kind === "machine" && c.place === p.machine);
    const left = Math.round(fitted.reduce((a, c) => a + Math.max(0, (c.size || p.dosePer) - (Number(c.used) || 0)), 0) * 100) / 100;
    const rank = (x) => (x.place === p.machine ? 0 : !x.place ? 1 : 2);
    const lots = f.lots.filter((x) => x.productId === p.id && x.loc === "shelf" && x.qty > 0 && expiryState(x.expiry) !== "expired")
      .map((x) => ({ ...x, where: x.place === p.machine ? machineName(p)
        : x.place ? ((placeOf(x.place) || {}).name || "another room") : "the Main shelf" }))
      .sort((a, b) => rank(a) - rank(b) || fefo(a, b));
    return { fitted, left, lots };
  }
  async function loadFit() {
    try {
      const [lots, open] = await Promise.all([listAllLots(), listOpenContainers()]);
      st.fit = { lots, open };
    } catch (err) {
      console.warn("Machine stock not loaded:", err);
      st.fit = { lots: [], open: [], failed: true };
    }
  }
  const hasMc = () => st.items.some((it) => isMc(prodOf(it.productId)));
  async function ensureFit() { if (hasMc() && (!st.fit || st.fit.failed)) await loadFit(); }

  // Fits one: a spare off stock (the machine's own, the Main shelf, then another room), or with none anywhere it's
  // still fitted and left for an Admin. Then the one that was on it is marked finished.
  async function fitOne(p) {
    await loadFit();   // fresh: a spare may have been used, or one fitted, since the list was shown
    if (st.fit.failed) throw new Error("couldn't check the machine. Try again");
    const f = fitInfo(p);
    const lot = f.lots[0] || null;
    if (lot) await openContainer(p, lot, staff, { anyPlace: true });
    else await fitWithoutSpare(p, staff, `Checked out at ${st.place.name}`);
    let replaced = 0;
    for (const c of f.fitted) {
      const left = Math.max(0, (c.size || p.dosePer) - (Number(c.used) || 0));
      try {
        await finishContainer(c, left > 0.05
          ? { reason: "Other", note: `Replaced with a new one: ${fmt(left)} ${p.doseUnit} were left on it` }
          : { reason: "Empty" }, staff);
        replaced++;
      } catch (ex) { console.warn("The old one wasn't marked finished:", ex); }
    }
    return { lot, replaced };
  }
  // A product found in the photo, or added by hand. Boxes when the photo shows a box; single items otherwise.
  const newItem = (productId, n = 1, text = "", conf = 1, fromPhoto = false) => {
    const p = prodOf(productId);
    return { productId: p ? p.id : "", text, n: Math.max(1, n || 1), conf,
      mode: p && per(p) > 1 && fromPhoto && BOXY.test(text) ? "box" : "each", deduct: null };
  };

  /* ---------- Not recognised: the likely ones to tap ---------- */
  // What this room or device keeps (its own stock, its top-up levels, its machines' cartridges)
  async function loadRoom() {
    const id = st.place.id;
    const [lots, levels] = await Promise.all([listAllLots().catch(() => []), getTopUpLevels().catch(() => ({}))]);
    if (!st.place || st.place.id !== id) return;
    const set = new Set(lots.filter((l) => l.place === id && l.qty > 0).map((l) => l.productId));
    Object.entries(levels).forEach(([pid, m]) => { if (m && m[id]) set.add(pid); });
    st.products.forEach((p) => {
      if (isMc(p) && (p.machine === id || (placeOf(p.machine) && placeOf(p.machine).room === id))) set.add(p.id);
    });
    st.room = set;
    if (st.step === "confirm" && !st.busy && st.items.some((it) => !it.productId)) draw();
  }
  // Most likely first: words on its label (3 each), kept in this room (2), usually taken here (up to 3).
  // Products already on the list for another item are left out.
  function suggestFor(it, n = 4) {
    const w = new Set(wordsOf(it && it.text));
    const here = MEM.places[st.place.id] || {};
    const other = new Set(st.items.filter((x) => x !== it).map((x) => x.productId).filter(Boolean));
    return st.products.filter((p) => !other.has(p.id)).map((p) => {
      let shared = 0;
      if (w.size) { const pw = new Set(wordsOf(`${p.name} ${p.brand}`)); w.forEach((x) => { if (pw.has(x)) shared++; }); }
      return { p, shared, s: shared * 3 + (st.room.has(p.id) ? 2 : 0) + Math.min(3, Number(here[p.id]) || 0) };
    }).filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || b.shared - a.shared || a.p.name.localeCompare(b.p.name, "en-AU"))
      .slice(0, n).map((x) => x.p);
  }
  // The product for an item, chosen by staff or found by a close-up. Its label is remembered for next time.
  async function setProduct(it, id, conf = 1) {
    const p = prodOf(id);
    if (!it || !p || st.items.indexOf(it) < 0) return;

    Object.assign(it, { productId: id, conf, deduct: null, learned: false,
      mode: per(p) > 1 && (BOXY.test(it.text) || it.mode === "box") ? "box" : "each" });
    await ensureCtx();
    if (el.isConnected) draw();
  }
  // A close-up of just this one, read again
  async function closeUp(it, file) {
    if (!it || it.reading) return;
    it.reading = true;
    draw();
    let found = [];
    try {
      const prep = await preparePhoto(file, 1600, 0.8);
      it.closeBlob = prep.blob;   // a photo of just this product: how it looks next time
      found = await readConsumables(prep.base64, st.products, aliasesOf());
    } catch (ex) { console.warn("Close-up not read:", ex); }
    it.reading = false;
    if (!el.isConnected || st.items.indexOf(it) < 0) return;
    const hit = found.find((f) => f.productId);
    if (hit) { await setProduct(it, hit.productId, hit.conf); return; }
    if (found[0] && found[0].text) it.text = found[0].text;   // better words for the guesses
    showToast("Still not sure. Tap the right one, or Something else.");
    draw();
  }

  async function ensureCtx() {
    const need = [...new Set(st.items.map((it) => it.productId)
      .filter((id) => id && !st.ctx.has(id) && !isMc(prodOf(id))))];
    if (need.length) {
      const m = await roomUseContext(st.place.id, need).catch((err) => { console.warn("Room stock not loaded:", err); return new Map(); });
      m.forEach((v, k) => st.ctx.set(k, v));
    }
    st.items.forEach((it) => {
      const p = prodOf(it.productId);
      if (isMc(p)) { Object.assign(it, { n: 1, mode: "each", deduct: true }); return; }   // one fitted at a time
      // Already on a treatment record today: only logged, unless staff say it's extra
      if (it.deduct === null && it.productId) { const c = st.ctx.get(it.productId); it.deduct = !(c && c.treated); }
    });
    await ensureFit();
  }

  /* ---------- Screens ---------- */
  const head = (title, sub = "", back = "") => `<header class="cr-head">
      ${back ? `<button type="button" class="cr-back" data-cr="${back}" aria-label="Back">${ic(IC.back)}</button>` : ""}
      <div><h2>${esc(title)}</h2>${sub ? `<p>${sub}</p>` : ""}</div></header>`;

  function placeHtml() {
    const rooms = st.places.filter((x) => x.kind === "room");
    const machines = st.places.filter((x) => x.kind === "machine");
    const last = placeOf(st.last);
    const tile = (x) => `<button type="button" class="cr-tile is-${x.kind}" data-place="${esc(x.id)}">
        <span class="cr-tile-ic">${ic(IC[x.kind])}</span><strong>${esc(x.name)}</strong>
        ${x.kind === "machine" && x.room && placeOf(x.room) ? `<small>${esc(placeOf(x.room).name)}</small>` : ""}</button>`;
    return `${head("Checkout to room or device", "Which room or device is it for?", onExit ? "exit" : "")}
      ${last ? `<button type="button" class="cr-again" data-place="${esc(last.id)}">
          <span class="cr-tile-ic">${ic(IC[last.kind])}</span>
          <span class="cr-again-t"><small>Same as last time</small><strong>${esc(last.name)}</strong></span>
          <span class="cr-go" aria-hidden="true">›</span></button>` : ""}
      ${rooms.length ? `<h3 class="cr-h">Rooms</h3><div class="cr-tiles">${rooms.map(tile).join("")}</div>` : ""}
      ${machines.length ? `<h3 class="cr-h">Devices</h3><div class="cr-tiles">${machines.map(tile).join("")}</div>` : ""}
      ${st.places.length ? "" : '<div class="cr-empty">No rooms or devices are set up yet. Ask an Admin to add them in Inventory → Places.</div>'}
      <button type="button" class="cr-link is-quiet" data-get-latest>Get latest version</button>`;
  }

  function photoHtml() {
    return `${head("Take a photo", `In <strong>${esc(st.place.name)}</strong>`, "place")}
      <div class="cr-guide">
        <span class="cr-guide-ic">${ic(IC.camera)}</span>
        <ol>
          <li>Put everything you're taking on the bench</li>
          <li>Exactly what you're taking: <b>2 boxes = 2 boxes</b></li>
          <li>Labels facing up, then take one photo</li>
        </ol>
      </div>
      ${st.err ? `<p class="cr-err">${esc(st.err)}</p>` : ""}
      <label class="cr-big is-pri">${ic(IC.camera)}<span>Take photo</span>
        <input type="file" accept="image/*" capture="environment" data-crfile hidden /></label>
      <label class="cr-big">${ic(IC.photo)}<span>Choose a photo</span><input type="file" accept="image/*" data-crfile hidden /></label>
      <button type="button" class="cr-link" data-cr="manual">No photo? Choose the products yourself</button>`;
  }

  function readingHtml() {
    return `${head("Finding the products…", `In <strong>${esc(st.place.name)}</strong>`)}
      <div class="cr-reading">${st.photoUrl ? `<img src="${st.photoUrl}" alt="" />` : ""}<span class="cr-scanline" aria-hidden="true"></span></div>
      <p class="cr-wait"><span class="cr-spin" aria-hidden="true"></span>Reading the labels. This takes a few seconds.</p>`;
  }

  const itemActs = (i) => `<div class="cr-item-acts"><button type="button" class="cr-link" data-pick="${i}">Not this? Change</button>
      <button type="button" class="cr-link is-quiet" data-rm="${i}">Remove</button></div>`;

  // A cartridge: what happens when it's saved
  function machineItemHtml(it, i, p) {
    const f = st.fit && !st.fit.failed ? fitInfo(p) : null;
    const lot = f ? f.lots[0] : null;
    const line = !st.fit ? "Checking the machine…"
      : !f ? "Couldn't check the machine. It's checked again when you save."
      : lot ? `Fitted to ${machineName(p)} when you save · from ${lot.where}${lot.batch ? ` (${batchName(p)} ${lot.batch})` : ""}` : "";
    const old = f && f.left > 0 ? `The one on it now (${fmt(f.left)} ${p.doseUnit} left) is marked finished.` : "";
    return `<div class="cr-item">
      <span class="cr-ph">${thumbOf(p)}</span>
      <div class="cr-item-main">
        <strong>${esc(p.name)}</strong>
        <small>${esc([p.brand, `1 ${p.stockUnit}`].filter(Boolean).join(" · "))}</small>
        ${f && !lot ? `<span class="cr-info">No spare in stock anywhere. It's still fitted to ${esc(machineName(p))} when you save, and an Admin sorts out the stock.</span>`
          : `<small class="cr-eq">${esc(line)}</small>`}
        ${old ? `<small>${esc(old)}</small>` : ""}
        ${itemActs(i)}
      </div></div>`;
  }

  // Not recognised: the likely ones as photos to tap, then Something else / a close-up / Not taking it
  function unknownHtml(it, i) {
    if (it.reading) {
      return `<div class="cr-item is-unknown"><div class="cr-item-main"><strong>Reading the close-up…</strong>
        <p class="cr-wait"><span class="cr-spin" aria-hidden="true"></span>A few seconds</p></div></div>`;
    }
    const sug = suggestFor(it);
    return `<div class="cr-item is-unknown"><div class="cr-item-main">
      <strong>Which one is this?</strong>
      ${it.text ? `<small>The photo shows “${esc(it.text)}”</small>` : ""}
      ${sug.length ? `<div class="cr-sug">${sug.map((s) => `<button type="button" class="cr-sug-b" data-sug="${i}" data-pid="${esc(s.id)}">
          <span class="cr-ph">${scanThumb(s)}</span><span>${esc(s.name)}</span></button>`).join("")}</div>` : ""}
      <div class="cr-item-acts cr-unk-acts">
        <button type="button" class="cr-btn${sug.length ? "" : " is-pri"}" data-pick="${i}">${sug.length ? "Something else" : "Choose the product"}</button>
        <label class="cr-btn">${ic(IC.camera)}<span>Photo of just this one</span>
          <input type="file" accept="image/*" capture="environment" data-closeup="${i}" hidden /></label>
        <button type="button" class="cr-btn is-quiet" data-rm="${i}">Not taking it</button>
      </div></div></div>`;
  }

  function itemHtml(it, i) {
    const p = prodOf(it.productId);
    if (!p) return unknownHtml(it, i);
    if (isMc(p)) return machineItemHtml(it, i, p);
    const c = st.ctx.get(p.id);
    const u = p.stockUnit, ou = p.orderUnit || "box", boxed = per(p) > 1;
    const total = units(it, p);
    const where = c ? `${st.place.name}: ${c.room} · Main shelf: ${c.main}${c.other ? ` · Other rooms: ${c.other}` : ""}` : "";
    const warn = c && c.treated ? `<div class="cr-warn" role="group" aria-label="Already on a treatment record">
        <strong>Already on ${esc(plural(c.treated, "treatment record"))} today${c.treatedHere ? ` in ${esc(st.place.name)}` : ""}</strong>
        <label><input type="radio" name="dd${i}" data-deduct="${i}" value="0"${it.deduct ? "" : " checked"} />
          <span>It's the same: just log it <small>(stock already came off)</small></span></label>
        <label><input type="radio" name="dd${i}" data-deduct="${i}" value="1"${it.deduct ? " checked" : ""} />
          <span>It's extra: take it off stock as well</span></label></div>` : "";
    return `<div class="cr-item${it.conf < 0.6 || it.learned ? " is-check" : ""}">
      <span class="cr-ph">${thumbOf(p)}</span>
      <div class="cr-item-main">
        <strong>${esc(p.name)}</strong>
        <small>${esc([p.brand, where].filter(Boolean).join(" · "))}</small>
        ${it.learned ? '<span class="cr-tag is-mem">Matched from last time: check it</span>'
          : it.conf < 0.6 ? '<span class="cr-tag">Check this is the right one</span>' : ""}
        <div class="cr-qty">
          <span class="cr-step"><button type="button" data-step="${i}" data-d="-1" aria-label="One less"${it.n <= 1 ? " disabled" : ""}>−</button>
            <b>${it.n}</b><button type="button" data-step="${i}" data-d="1" aria-label="One more">+</button></span>
          ${boxed ? `<span class="cr-seg" role="group" aria-label="Counted in">
              <button type="button" data-mode="${i}" data-m="box" class="${it.mode === "box" ? "is-on" : ""}">${esc(unitPlural(ou))}</button>
              <button type="button" data-mode="${i}" data-m="each" class="${it.mode === "each" ? "is-on" : ""}">${esc(unitPlural(u))}</button></span>`
            : `<span class="cr-unit">${esc(it.n === 1 ? u : unitPlural(u))}</span>`}
        </div>
        ${boxed && it.mode === "box" ? `<small class="cr-eq">= ${esc(plural(total, u))}</small>` : ""}
        ${warn}
        ${c && it.deduct !== false && !(Number(c.room) > 0) && !(Number(c.main) > 0) && !(Number(c.other) > 0)
          ? `<span class="cr-info">None in stock in ${esc(st.place.name)}, on the Main shelf or in other rooms. Save anyway: an Admin sorts out the stock.</span>` : ""}
        ${itemActs(i)}
      </div></div>`;
  }

  function confirmHtml() {
    const ready = st.items.filter((it) => prodOf(it.productId) && it.n > 0);
    const open = st.items.filter((it) => !prodOf(it.productId)).length;   // not chosen yet
    const canSave = ready.length && !open && !st.busy;
    return `${head("Is this right?", `In <strong>${esc(st.place.name)}</strong> · check each one, then save`, "photo")}
      ${st.photoUrl ? `<button type="button" class="cr-shot${st.big ? " is-big" : ""}" data-cr="big" aria-label="Show your photo larger">
        <img src="${st.photoUrl}" alt="Your photo" /><span>${st.big ? "Smaller" : "Your photo"}</span></button>` : ""}
      <div class="cr-items">${st.items.map(itemHtml).join("")
        || `<div class="cr-empty">${st.photoUrl ? "Nothing was found in the photo." : "Nothing added yet."} Add what you're taking below.</div>`}</div>
      <button type="button" class="cr-add" data-cr="add">${ic(IC.plus)}<span>${st.items.length ? "Add something it missed" : "Add a product"}</span></button>
      ${st.err ? `<p class="cr-err">${esc(st.err)}</p>` : ""}
      ${open ? `<p class="cr-note">${open === 1 ? "1 item isn't" : `${open} items aren't`} chosen yet. Tap the right one, or Not taking it.</p>` : ""}
      <div class="cr-foot"><button type="button" class="cr-big is-pri" data-cr="save"${canSave ? "" : " disabled"}>
        ${ic(IC.check)}<span>${st.busy ? "Saving…" : ready.length ? `Save ${plural(ready.length, "item")}` : "Nothing to save yet"}</span></button></div>`;
  }

  function doneHtml() {
    return `<div class="cr-done"><span class="cr-done-tick">${ic(IC.check)}</span><h2>Saved</h2>
      <ul class="cr-done-list">${st.saved.map((s) => `<li><span class="cr-ph sm">${thumbOf(s.p)}</span>
        <span><strong>${esc(plural(s.qty, s.unit))} · ${esc(s.p.name)}</strong><small>${esc(s.note)}</small></span></li>`).join("")}</ul>
      <button type="button" class="cr-big is-pri" data-cr="more">${ic(IC.camera)}<span>Check out more to ${esc(st.place.name)}</span></button>
      <button type="button" class="cr-big" data-cr="place">Change room</button>
      ${onExit ? '<button type="button" class="cr-link" data-cr="exit">Back to Scanner</button>' : ""}</div>`;
  }

  function draw() {
    const html = st.step === "place" ? placeHtml() : st.step === "photo" ? photoHtml() : st.step === "reading" ? readingHtml()
      : st.step === "confirm" ? confirmHtml() : doneHtml();
    el.innerHTML = `<div class="cr">${html}</div>`;
  }

  async function load() {
    el.innerHTML = '<div class="cr"><div class="cr-skel"></div><div class="cr-skel"></div></div>';
    try {
      const [places, products, last] = await Promise.all([getPlaces(), listProducts(), getMyLastPlace().catch(() => ""), loadMem()]);
      st.places = orderedPlaces(places.filter((x) => x.active && (x.kind === "room" || x.kind === "machine")));
      // Kits and shared containers have their own records. Machine consumables are fitted when saved.
      st.products = products.filter((p) => p.active && !isKitProduct(p) && !isSharedProduct(p)
        && (!isMachineProduct(p) || p.machine));
      st.last = last;
    } catch (err) {
      console.error("Record usage didn't load:", err);
      el.innerHTML = '<div class="cr"><div class="cr-empty is-bad">Couldn\'t load the rooms and products. Check your connection and try again.</div></div>';
      return;
    }
    draw();
  }

  /* ---------- The photo ---------- */
  async function readPhoto(file) {
    st.err = "";
    try {
      const prep = await preparePhoto(file, 1600, 0.8);
      if (st.photoUrl) URL.revokeObjectURL(st.photoUrl);
      Object.assign(st, { photo: prep.blob, base64: prep.base64, photoUrl: URL.createObjectURL(prep.blob), big: false });
    } catch (ex) {
      st.err = (ex && ex.message) || "That photo couldn't be used. Try again.";
      draw();
      return;
    }
    st.step = "reading";
    draw();
    let found;
    try { found = await readConsumables(st.base64, st.products, aliasesOf()); }
    catch (ex) {
      console.error("Usage photo not read:", ex);
      st.err = (ex && ex.message) || "The photo couldn't be read. Try again, or choose the products yourself.";
      st.step = "photo";
      draw();
      return;
    }
    st.items = found.map((f) => {
      const it = newItem(f.productId, f.count, f.text, f.conf, true);
      // Not recognised (or unsure), but this label was chosen before on this device
      const was = !it.productId || it.conf < 0.6 ? learnedFor(f.text) : "";
      if (was && prodOf(was) && was !== it.productId) Object.assign(it, newItem(was, f.count, f.text, 1, true), { learned: true });
      return it;
    });
    st.foundN = found.length;   // one product in the photo: its picture can be kept
    await ensureCtx();
    st.step = "confirm";
    draw();
  }

  /* ---------- Which product? ---------- */
  // forItem: the item it's for (its most likely products come first)
  function pickProduct(cur = "", forItem = null) {
    return new Promise((resolve) => {
      let picked = null;
      const dlg = document.createElement("dialog");
      dlg.className = "cr-pick";
      dlg.innerHTML = `<div class="cr-pick-head"><strong>Which product?</strong>
          <button type="button" class="cr-x" data-x aria-label="Close">×</button></div>
        <label class="cr-search">${ic(IC.search)}<input type="search" placeholder="Search by name or brand" autocomplete="off" aria-label="Search products" /></label>
        <div class="cr-pick-list" data-list></div>`;
      document.body.appendChild(dlg);
      const input = dlg.querySelector("input");
      const list = dlg.querySelector("[data-list]");
      const row = (p) => `<button type="button" class="cr-pick-row${p.id === cur ? " is-on" : ""}" data-id="${esc(p.id)}">
          <span class="cr-ph sm">${scanThumb(p)}</span>
          <span><strong>${esc(p.name)}</strong><small>${esc([p.brand, catLabel(p.category)].filter(Boolean).join(" · "))}</small></span></button>`;
      const byName = (a, b) => Number(!!(b.photos && b.photos.length)) - Number(!!(a.photos && a.photos.length))
        || a.name.localeCompare(b.name, "en-AU");
      const drawList = () => {
        const q = input.value.trim().toLowerCase();
        if (q) {
          const rows = st.products.filter((p) => `${p.name} ${p.brand}`.toLowerCase().includes(q)).sort(byName).slice(0, 80);
          list.innerHTML = rows.length ? rows.map(row).join("") : '<p class="cr-empty">No products match.</p>';
          return;
        }
        const top = suggestFor(forItem || { text: "" }, 6);
        const ids = new Set(top.map((p) => p.id));
        const rest = st.products.filter((p) => !ids.has(p.id)).sort(byName);
        list.innerHTML = (top.length ? `<p class="cr-pick-sec">Most likely</p>${top.map(row).join("")}<p class="cr-pick-sec">Everything else</p>` : "")
          + rest.map(row).join("");
      };
      drawList();
      input.addEventListener("input", drawList);
      dlg.addEventListener("click", (e) => {
        if (e.target === dlg || e.target.closest("[data-x]")) { dlg.close(); return; }
        const r = e.target.closest("[data-id]");
        if (r) { picked = r.dataset.id; dlg.close(); }
      });
      dlg.addEventListener("close", () => { dlg.remove(); resolve(picked); });
      dlg.showModal();
      // iPads and phones: no keyboard over the list until they tap the search box
      if (!window.matchMedia("(pointer: coarse)").matches) input.focus();
    });
  }

  /* ---------- Saving ---------- */
  async function save() {
    const ready = st.items.filter((it) => prodOf(it.productId) && it.n > 0);
    if (!ready.length || st.busy || st.items.some((it) => !prodOf(it.productId))) return;
    st.busy = true;
    st.err = "";
    draw();
    let photo = null;
    if (st.photo) {
      try { photo = await uploadUsePhoto(st.photo); }
      catch (ex) { console.warn("Usage photo not saved:", ex); }   // the usage is still saved
    }
    const saved = [], failed = [];
    const fail = (p, ex) => failed.push(`${p.name}: ${ex && ex.code === "permission-denied" ? "no access" : (ex && ex.message) || "couldn't save"}`);
    for (const it of ready) {
      const p = prodOf(it.productId);
      if (isMc(p)) {
        try {
          const r = await fitOne(p);
          if (!r.lot) logNotInStock(p, { qty: 1, kind: "machine", reason: "none-in-stock", photo })
            .catch((err) => console.warn("Not-in-stock not saved:", err));
          saved.push({ p, qty: 1, unit: p.stockUnit, note: [`Fitted to ${machineName(p)}`,
            r.lot ? (r.lot.where !== machineName(p) ? `from ${r.lot.where}` : "") : "no spare was in stock, so an Admin will check it",
            r.lot && r.lot.batch ? `${batchName(p)} ${r.lot.batch}` : "", `${fmt(p.dosePer)} ${p.doseUnit} ready`,
            r.replaced ? "the old one is marked finished" : ""].filter(Boolean).join(" · ") });
        } catch (ex) {
          console.error("Not fitted:", p.name, ex);
          try {
            await logNotInStock(p, { qty: 1, kind: "machine", reason: "save-failed", error: errText(ex), photo });
            saved.push({ p, qty: 1, unit: p.stockUnit, note: "Saved · an Admin will finish it on the system" });
          } catch (ex2) { console.error("Not-in-stock not saved:", ex2); fail(p, ex2); }
        }
        continue;
      }
      const c = st.ctx.get(p.id) || {};
      const qty = units(it, p);
      try {
        const r = await recordRoomUse(p, { place: st.place.id, placeName: st.place.name, qty, deduct: it.deduct !== false,
          photo, treated: c.treated || 0 }, staff);
        if (it.deduct !== false && r.short) {
          logNotInStock(p, { qty: r.short, kind: "room", reason: r.taken ? "short" : "none-in-stock", photo })
            .catch((err) => console.warn("Not-in-stock not saved:", err));
        }
        const ownN = r.taken - r.fromMain - (r.fromOther || 0);
        const note = it.deduct === false ? "Logged only: already on a treatment record"
          : r.short && !r.taken ? "Saved · none was in stock, so an Admin will check it"
          : [ownN > 0 ? `Taken from ${st.place.name}` : "",
             r.fromMain ? `${r.fromMain} from the Main shelf` : "",
             r.fromOther ? `${r.fromOther} from ${(r.fromPlaces || []).map((x) => x.name).join(", ")}` : "",
             r.short ? `${r.short} weren't in stock, an Admin will check` : ""].filter(Boolean).join(" · ");
        saved.push({ p, qty, unit: p.stockUnit, note });
      } catch (ex) {
        console.error("Room usage not saved:", p.name, ex);
        try {
          await logNotInStock(p, { qty, kind: "room", reason: "save-failed", error: errText(ex), photo });
          saved.push({ p, qty, unit: p.stockUnit, note: "Saved · not taken off stock yet, an Admin will check it" });
        } catch (ex2) { console.error("Not-in-stock not saved:", ex2); fail(p, ex2); }
      }
    }
    
    st.busy = false;
    setMyLastPlace(st.place.id).catch(() => {});
    st.last = st.place.id;
    // What it learns from this checkout (shared with every device), in the background
    const okIds = new Set(saved.map((s) => s.p.id));
    const taught = ready.filter((it) => okIds.has(it.productId));
    const pics = taught.filter((it) => it.closeBlob).map((it) => ({ productId: it.productId, blob: it.closeBlob }));
    if (!pics.length && st.photo && st.foundN === 1 && taught.length === 1) {   // one product in the photo: its picture
      pics.push({ productId: taught[0].productId, blob: st.photo, uploaded: photo });
    }
    teach({ placeId: st.place.id, items: taught.map((it) => ({ text: it.text, productId: it.productId })), pics })
      .catch((err) => console.warn("Scanner memory not saved:", err));
    if (!saved.length) { st.err = `Nothing was saved. ${failed.join(" · ")}`; draw(); return; }
    if (failed.length) showToast(`Not saved: ${failed.join(" · ")}`);
    st.saved = saved;
    st.step = "done";
    draw();
  }

  const freshPhoto = () => {
    if (st.photoUrl) URL.revokeObjectURL(st.photoUrl);
    Object.assign(st, { photo: null, base64: "", photoUrl: "", items: [], err: "", big: false, fit: null, foundN: 0 });
  };

  /* ---------- Taps ---------- */
  el.addEventListener("click", async (e) => {
    const pl = e.target.closest("[data-place]");
    if (pl) {
      const x = placeOf(pl.dataset.place);
      if (!x) return;
      if (!st.place || st.place.id !== x.id) { st.ctx = new Map(); st.room = new Set(); }
      st.place = x;
      freshPhoto();
      st.step = "photo";
      draw();
      loadRoom();
      return;
    }
    const sg = e.target.closest("[data-sug]");
    if (sg) { await setProduct(st.items[Number(sg.dataset.sug)], sg.dataset.pid); return; }
    const sp = e.target.closest("[data-step]");
    if (sp) {
      const it = st.items[Number(sp.dataset.step)];
      if (it) { it.n = Math.max(1, Math.min(9999, it.n + Number(sp.dataset.d))); draw(); }
      return;
    }
    const md = e.target.closest("[data-mode]");
    if (md) {
      const it = st.items[Number(md.dataset.mode)];
      if (it) { it.mode = md.dataset.m === "box" ? "box" : "each"; draw(); }
      return;
    }
    const rm = e.target.closest("[data-rm]");
    if (rm) { st.items.splice(Number(rm.dataset.rm), 1); draw(); return; }
    const pk = e.target.closest("[data-pick]");
    if (pk) {
      const it = st.items[Number(pk.dataset.pick)];
      if (!it) return;
      const id = await pickProduct(it.productId, it);
      if (!id || !el.isConnected) return;
      await setProduct(it, id);
      return;
    }
    const b = e.target.closest("[data-cr]");
    if (!b) return;
    const act = b.dataset.cr;
    if (act === "exit" && onExit) { freshPhoto(); onExit(); }
    else if (act === "place") { freshPhoto(); st.step = "place"; draw(); }
    else if (act === "photo" || act === "more") { freshPhoto(); st.step = "photo"; draw(); }
    else if (act === "manual") { freshPhoto(); st.step = "confirm"; draw(); }
    else if (act === "big") { st.big = !st.big; draw(); }
    else if (act === "add") {
      const id = await pickProduct();
      if (!id || !el.isConnected) return;
      const have = st.items.find((x) => x.productId === id);
      if (have) have.n += 1; else st.items.push(newItem(id));
      await ensureCtx();
      draw();
    }
    else if (act === "save") save();
  });
  el.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("[data-crfile]")) {
      const f = t.files && t.files[0];
      t.value = "";
      if (f) readPhoto(f);
      return;
    }
    if (t.dataset.closeup !== undefined) {   // a close-up of one item
      const f = t.files && t.files[0];
      const it = st.items[Number(t.dataset.closeup)];
      t.value = "";
      if (f && it) closeUp(it, f);
      return;
    }
    if (t.dataset.deduct !== undefined) {
      const it = st.items[Number(t.dataset.deduct)];
      if (it) it.deduct = t.value === "1";
    }
  });

  load();
}

function injectStyles() {
  if (document.getElementById("cr-styles-2")) return;
  const s = document.createElement("style");
  s.id = "cr-styles-2";
  s.textContent = `
.cr{max-width:720px;margin:0 auto;padding:4px 2px 24px;color:#0f172a}
.cr svg{width:22px;height:22px;flex:none}
.cr-skel{height:96px;margin-bottom:12px;border-radius:16px;background:linear-gradient(90deg,#eef2f6,#f8fafc,#eef2f6);background-size:200% 100%;animation:cr-sh 1.2s infinite}
@keyframes cr-sh{to{background-position:-200% 0}}
.cr-head{display:flex;align-items:center;gap:12px;margin:4px 0 16px}
.cr-head h2{margin:0;font-size:24px}
.cr-head p{margin:2px 0 0;font-size:15px;color:#475569}
.cr-back{display:grid;place-items:center;flex:none;width:44px;height:44px;border:1px solid #e2e8f0;border-radius:12px;background:#fff;color:#0f766e;cursor:pointer}
.cr-h{margin:18px 2px 8px;font-size:13px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#64748b}
.cr-again{display:flex;align-items:center;gap:14px;width:100%;padding:16px 18px;border:0;border-radius:18px;
  background:linear-gradient(135deg,#14b8a6,#0f766e);color:#fff;font:inherit;text-align:left;cursor:pointer;box-shadow:0 8px 20px rgba(15,118,110,.25)}
.cr-again .cr-tile-ic{background:rgba(255,255,255,.2);color:#fff}
.cr-again-t{flex:1;display:flex;flex-direction:column}
.cr-again-t small{font-size:13px;opacity:.9}
.cr-again-t strong{font-size:20px}
.cr-go{font-size:30px;line-height:1}
.cr-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.cr-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:112px;padding:14px 10px;
  border:1.5px solid #e2e8f0;border-radius:16px;background:#fff;font:inherit;text-align:center;cursor:pointer;
  transition:border-color .12s,box-shadow .12s,transform .1s}
.cr-tile:hover{border-color:#14b8a6;box-shadow:0 0 0 3px rgba(20,184,166,.15)}
.cr-tile:active{transform:scale(.98)}
.cr-tile strong{font-size:16px}
.cr-tile small{font-size:12.5px;color:#64748b}
.cr-tile-ic{display:grid;place-items:center;width:46px;height:46px;border-radius:14px;background:#ccfbf1;color:#0f766e}
.cr-tile.is-machine .cr-tile-ic{background:#ede9fe;color:#6d28d9}
.cr-guide{display:flex;gap:16px;align-items:flex-start;margin-bottom:16px;padding:18px;border:1px solid #e2e8f0;border-radius:18px;background:#fff}
.cr-guide-ic{display:grid;place-items:center;flex:none;width:56px;height:56px;border-radius:16px;background:#f0fdfa;color:#0f766e}
.cr-guide-ic svg{width:28px;height:28px}
.cr-guide ol{margin:0;padding-left:20px;font-size:16px;line-height:1.7;color:#334155}
.cr-big{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;min-height:58px;margin-top:10px;padding:0 18px;
  border:1.5px solid #e2e8f0;border-radius:16px;background:#fff;color:#0f172a;font:inherit;font-size:17px;font-weight:700;cursor:pointer;box-sizing:border-box}
.cr-big.is-pri{border-color:#0f766e;background:linear-gradient(135deg,#14b8a6,#0f766e);color:#fff;box-shadow:0 8px 20px rgba(15,118,110,.25)}
.cr-big:disabled{opacity:.5;cursor:default;box-shadow:none}
.cr-link{display:block;margin:14px auto 0;padding:8px;border:0;background:none;color:#0f766e;font:inherit;font-size:15px;font-weight:600;cursor:pointer}
.cr-link.is-quiet{color:#64748b}
.cr-err{margin:0 0 6px;padding:12px 14px;border-radius:12px;background:#fef2f2;color:#991b1b;font-size:14px}
.cr-reading{position:relative;overflow:hidden;border-radius:18px;background:#0b1414}
.cr-reading img{display:block;width:100%;max-height:52vh;object-fit:contain;opacity:.85}
.cr-scanline{position:absolute;left:0;right:0;height:3px;background:#5eead4;box-shadow:0 0 18px #5eead4;animation:cr-scan 1.6s ease-in-out infinite alternate}
@keyframes cr-scan{from{top:4%}to{top:94%}}
.cr-wait{display:flex;align-items:center;justify-content:center;gap:10px;margin:16px 0;font-size:16px;color:#334155}
.cr-spin{width:20px;height:20px;border:3px solid #ccfbf1;border-top-color:#0f766e;border-radius:50%;animation:cr-rot .8s linear infinite}
@keyframes cr-rot{to{transform:rotate(360deg)}}
.cr-shot{position:relative;display:block;width:100%;margin:0 0 12px;padding:0;overflow:hidden;border:1px solid #e2e8f0;border-radius:16px;background:#0b1414;cursor:zoom-in}
.cr-shot img{display:block;width:100%;max-height:150px;object-fit:cover;opacity:.9}
.cr-shot.is-big{cursor:zoom-out}.cr-shot.is-big img{max-height:none;object-fit:contain}
.cr-shot span{position:absolute;left:10px;bottom:10px;padding:3px 10px;border-radius:999px;background:rgba(15,23,42,.7);color:#fff;font-size:12.5px}
.cr-items{display:flex;flex-direction:column;gap:10px}
.cr-item{display:flex;gap:14px;padding:14px;border:1.5px solid #e2e8f0;border-radius:18px;background:#fff}
.cr-item.is-check{border-color:#fcd34d;background:#fffdf5}
.cr-item.is-unknown{border-style:dashed;border-color:#fca5a5;background:#fffafa}
.cr-ph{display:grid;place-items:center;flex:none;width:76px;height:76px;overflow:hidden;border-radius:14px;background:#f1f5f9;color:#475569;font-size:20px;font-weight:700}
.cr-ph img{width:100%;height:100%;object-fit:cover}
.cr-ph.sm{width:48px;height:48px;border-radius:12px;font-size:14px}
.cr-item-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.cr-item-main > strong{font-size:17px}
.cr-item-main > small{font-size:13px;color:#64748b}
.cr-tag{align-self:flex-start;padding:2px 9px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:12px;font-weight:600}
.cr-qty{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:6px}
.cr-step{display:inline-flex;align-items:center;overflow:hidden;border:1.5px solid #cbd5e1;border-radius:14px;background:#fff}
.cr-step button{width:48px;height:48px;border:0;background:none;color:#0f766e;font:inherit;font-size:24px;cursor:pointer}
.cr-step button:disabled{color:#cbd5e1;cursor:default}
.cr-step b{min-width:44px;font-size:22px;text-align:center}
.cr-seg{display:inline-flex;padding:3px;border-radius:12px;background:#f1f5f9}
.cr-seg button{min-height:42px;padding:0 14px;border:0;border-radius:10px;background:none;color:#475569;font:inherit;font-size:15px;font-weight:600;cursor:pointer}
.cr-seg button.is-on{background:#fff;color:#0f766e;box-shadow:0 1px 3px rgba(15,23,42,.15)}
.cr-unit{font-size:16px;font-weight:600;color:#334155}
.cr-eq{font-size:14px!important;color:#0f766e!important;font-weight:600}
.cr-warn{display:flex;flex-direction:column;gap:6px;margin-top:8px;padding:12px;border-radius:12px;background:#fffbeb;border:1px solid #fde68a}
.cr-warn strong{font-size:14px;color:#92400e}
.cr-warn label{display:flex;align-items:flex-start;gap:8px;font-size:14.5px;color:#334155;cursor:pointer}
.cr-warn input{width:20px;height:20px;margin:0;accent-color:#0f766e;flex:none}
.cr-warn small{color:#64748b}
.cr-item-acts{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:4px}
.cr-item-acts .cr-link{margin:0;padding:6px 0}
.cr-btn{min-height:44px;padding:0 16px;border:1.5px solid #e2e8f0;border-radius:12px;background:#fff;font:inherit;font-weight:600;cursor:pointer}
.cr-btn.is-pri{border-color:#0f766e;background:#0f766e;color:#fff}
.cr-add{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:54px;margin-top:10px;border:2px dashed #cbd5e1;
  border-radius:16px;background:#fff;color:#0f766e;font:inherit;font-size:16px;font-weight:600;cursor:pointer}
.cr-add:hover{border-color:#0f766e;background:#f0fdfa}
.cr-foot{position:sticky;bottom:0;margin-top:8px;padding:10px 0 calc(6px + env(safe-area-inset-bottom));background:linear-gradient(transparent,#f1f5f9 30%)}
.cr-empty{padding:22px;border:1px dashed #cbd5e1;border-radius:16px;background:#fff;color:#64748b;text-align:center;font-size:15px}
.cr-empty.is-bad{border-color:#fecaca;color:#991b1b}
.cr-done{max-width:520px;margin:6vh auto 0;text-align:center}
.cr-done-tick{display:grid;place-items:center;width:88px;height:88px;margin:0 auto 10px;border-radius:50%;background:#16a34a;color:#fff;animation:cr-pop .35s cubic-bezier(.2,.9,.3,1.4)}
.cr-done-tick svg{width:44px;height:44px}
@keyframes cr-pop{from{transform:scale(.4);opacity:0}}
.cr-done h2{margin:0 0 12px;font-size:26px}
.cr-done-list{margin:0 0 8px;padding:0;list-style:none;text-align:left}
.cr-done-list li{display:flex;align-items:center;gap:12px;padding:10px 12px;margin-bottom:8px;border:1px solid #e2e8f0;border-radius:14px;background:#fff}
.cr-done-list strong{display:block;font-size:15px}
.cr-done-list small{font-size:13px;color:#64748b}
.cr-pick[open]{position:fixed;inset:auto 0 0 0;width:min(640px,100vw);max-width:100vw;max-height:85dvh;margin:0 auto;padding:0 0 env(safe-area-inset-bottom);
  overflow:auto;border:0;border-radius:22px 22px 0 0;background:#fff}
.cr-pick::backdrop{background:rgba(15,23,42,.5)}
.cr-pick-head{position:sticky;top:0;z-index:1;display:flex;align-items:center;justify-content:space-between;padding:16px 16px 8px;background:#fff;font-size:18px}
.cr-x{width:40px;height:40px;border:0;border-radius:12px;background:#f1f5f9;font-size:22px;cursor:pointer}
.cr-search{position:sticky;top:60px;z-index:1;display:flex;align-items:center;gap:8px;margin:0 16px 8px;padding:0 12px;border:1.5px solid #cbd5e1;border-radius:14px;background:#fff}
.cr-search svg{width:18px;height:18px;color:#94a3b8}
.cr-search input{flex:1;min-height:48px;border:0;outline:none;font:inherit;font-size:16px;background:none}
.cr-pick-list{display:flex;flex-direction:column;padding:0 12px 16px}
.cr-pick-row{display:flex;align-items:center;gap:12px;padding:10px;border:0;border-radius:14px;background:none;font:inherit;text-align:left;cursor:pointer}
.cr-pick-row:hover,.cr-pick-row.is-on{background:#f0fdfa}
.cr-pick-row strong{display:block;font-size:15.5px}
.cr-pick-row small{font-size:13px;color:#64748b}
.cr-fit{margin:0 0 16px;padding:14px;border:1.5px solid #ddd6fe;border-radius:18px;background:#faf5ff}
.cr-fit .cr-h{margin:0 2px 8px}
.cr-fit-row{display:flex;align-items:center;gap:12px;padding:8px 0}
.cr-fit-row + .cr-fit-row{border-top:1px solid #ede9fe}
.cr-fit-t{flex:1;min-width:0;display:flex;flex-direction:column}
.cr-fit-t strong{font-size:16px}
.cr-fit-t small{font-size:13px;color:#64748b}
.cr-fit-t small.is-low{color:#b45309;font-weight:600}
.cr-fit-note{margin:6px 2px 0;font-size:13px;color:#6d28d9}
@media (max-width:520px){.cr-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}.cr-ph{width:64px;height:64px}.cr-head h2{font-size:21px}}
@media (prefers-reduced-motion:reduce){.cr-scanline,.cr-spin,.cr-skel,.cr-done-tick{animation:none}}`;
  document.head.appendChild(s);
}


// The tap-to-choose cards for items that weren't recognised
function injectExtraStyles() {
  if (document.getElementById("cr-styles-x1")) return;
  const s = document.createElement("style");
  s.id = "cr-styles-x1";
  s.textContent = `
.cr-sug{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px;margin:10px 0 4px}
.cr-sug-b{display:flex;flex-direction:column;align-items:center;gap:6px;min-height:120px;padding:10px 8px;border:1.5px solid #e2e8f0;
  border-radius:14px;background:#fff;color:#0f172a;font:inherit;font-size:14px;font-weight:600;line-height:1.25;text-align:center;cursor:pointer}
.cr-sug-b:hover,.cr-sug-b:active{border-color:#0f766e;background:#f0fdfa}
.cr-sug-b .cr-ph{width:72px;height:72px}
.cr-unk-acts{gap:8px}
.cr-unk-acts .cr-btn{display:inline-flex;align-items:center;gap:6px}
.cr-unk-acts .cr-btn svg{width:18px;height:18px}
.cr-btn.is-quiet{border-color:transparent;background:none;color:#64748b}
.cr-tag.is-mem{background:#e0f2fe;color:#075985}
.cr-pick-sec{margin:10px 6px 2px;font-size:12.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#64748b}
.cr-note{margin:10px 2px 0;padding:10px 12px;border-radius:12px;background:#fffbeb;color:#92400e;font-size:14px}
.cr-info{align-self:stretch;margin-top:6px;padding:9px 12px;border-radius:12px;background:#eff6ff;color:#1e3a8a;font-size:13.5px;font-weight:600;line-height:1.35}
@media (max-width:520px){.cr-sug{grid-template-columns:repeat(2,minmax(0,1fr))}}`;
  document.head.appendChild(s);
}
// Inventory: suppliers, products, stock batches and the stock movement log (Firestore).
// Stock is kept as batches ("lots") per storage; each product also keeps a running total per storage.
// Every stock change updates the batch, the total and the activity log together, in one transaction.
import { db, auth } from "./firebase-config.js";
import {
  collection, doc, getDocs, getDoc, addDoc, setDoc, updateDoc, deleteDoc, query, where, orderBy, limit, runTransaction,
  serverTimestamp, arrayUnion, arrayRemove, writeBatch, Timestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

import { getStorage, ref as sRef, uploadBytes, getDownloadURL, deleteObject } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import { pingNotify, queueNotify } from "./notify-api.js";

export const INV_CATEGORIES = [
  { key: "retail", label: "Retail" },
  { key: "general", label: "General consumables" },
  { key: "injectable", label: "Injectables" },
  { key: "treatment", label: "Treatment consumables" },
];
export const LOCATIONS = [
  { key: "shelf", label: "Shelf" },
  { key: "jt", label: "JT storage" },
];
export const WRITEOFF_REASONS = ["Expired", "Damaged", "Lost", "Other"];
export const ADD_REASONS = ["Opening balance", "Found stock", "Returned to stock", "Other"];
export const MOVE_TYPES = {
  add: "Stock added", count: "Stock count", move: "Moved", writeoff: "Written off", receive: "Received", use: "Used",
  "kit-take": "Taken into kit", "kit-open": "Vial opened", "kit-return": "Returned from kit",
  "kit-discard": "Discarded from kit", "kit-use": "Used in treatment", release: "Released from JT storage",
  "kit-borrow": "Borrowed from a colleague", "kit-count": "Kit count adjusted",
  "use-correct": "Usage corrected", "kit-correct": "Kit usage corrected",
  investigation: "Investigation closed",  "shared-open": "Opened for sharing", "shared-finish": "Opened one finished",
  "vial-open": "Vial opened (storage)",
  baseline: "Starting stock set",
  sale: "Sold",
  tracking: "Batch & expiry changed",
  undo: "Undone",
  return: "Returned by a patient",
  "supplier-return": "Returned to supplier",
  "place-move": "Moved between places",
  "machine-fit": "Fitted to a machine",
  "room-use": "Used in a room",
};
export const EXPIRY_SOON_DAYS = 60;

/* ===================== Places on the Shelf: rooms and machines ===================== */
// The Shelf total is everything in the clinic: the Main shelf plus every room and machine. A batch kept in a place has the
// place on the end of its id (…__@room-3), so code that reads batches by id always finds the right one.
export const MAIN_SHELF = "Main shelf";
export const PLACE_KINDS = { room: "Treatment room", machine: "Machine", facility: "Facility", retail: "Retail display" };
const PLACE_ID_RE = /^[a-z0-9-]{1,40}$/;
const placeSlug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 34);
const DEFAULT_PLACES = [
  ...Array.from({ length: 8 }, (_, i) => ({ id: `room-${i + 1}`, name: `Room ${i + 1}`, kind: "room" })),
  { id: "wc-patient", name: "Toilet (Patient)", kind: "facility", count: false },
  { id: "wc-staff", name: "Toilet (Staff)", kind: "facility", count: false },
  { id: "waiting", name: "Waiting Room", kind: "facility", count: false },
  { id: "frontdesk", name: "Frontdesk", kind: "retail", count: false },
  ...["Clear complexion laser Spectra", "Cryo Machine", "DermaGlow/OPL Icon", "Dr Pen Machine (MesoGlow)", "eSkin tight Machine",
    "Firming Device", "Laser Facial- Byonik", "Refresh Microneedling Machine", "Ulthera"]
    .map((name) => ({ id: `m-${placeSlug(name)}`, name, kind: "machine" })),
];
function cleanPlace(x = {}) {
  const kind = PLACE_KINDS[x.kind] ? x.kind : "room";
  return {
    id: String(x.id || ""), name: String(x.name ?? "").trim().slice(0, 60) || "Place", kind,
    room: kind === "machine" && PLACE_ID_RE.test(x.room || "") ? x.room : "",
    active: x.active !== false, count: x.count !== false, sales: kind === "retail" && x.sales === true,
  };
}
// Inventory → Places. Never saved yet: the starting list.
export async function getPlaces() {
  const s = await getDoc(doc(db, "inv_settings", "places"));
  const list = s.exists() && Array.isArray(s.data().list) ? s.data().list : DEFAULT_PLACES;
  return list.map(cleanPlace).filter((p) => PLACE_ID_RE.test(p.id));
}
export async function savePlaces(list, staff) {
  const seen = new Set();
  const clean = (Array.isArray(list) ? list : []).map(cleanPlace)
    .filter((p) => PLACE_ID_RE.test(p.id) && !seen.has(p.id) && seen.add(p.id)).slice(0, 60);
  await setDoc(doc(db, "inv_settings", "places"), { list: clean, ...stamp(staff) });
}
// A new place's id: from its name, never the same as another. Renaming later never changes it.
export function newPlaceId(name, list = []) {
  const base = placeSlug(name) || "place";
  let id = base;
  for (let n = 2; list.some((p) => p.id === id); n++) id = `${base}-${n}`;
  return id;
}
// Rooms and other places in their order, each room followed by its machines
export function orderedPlaces(places) {
  const machines = places.filter((p) => p.kind === "machine");
  const out = [];
  places.filter((p) => p.kind !== "machine").forEach((p) => {
    out.push(p);
    machines.filter((m) => m.room === p.id).forEach((m) => out.push(m));
  });
  return out.concat(machines.filter((m) => !out.includes(m)));
}
export const placeName = (places, id) => (!id ? MAIN_SHELF : ((places || []).find((p) => p.id === id) || { name: "Another place" }).name);
// The place on the end of a batch id, or ""
export const placeOfId = (id) => { const m = /__@([a-z0-9-]{1,40})$/.exec(String(id || "")); return m ? m[1] : ""; };
// Treatment records: where this person last worked ("main", or a room's id). Kept in their own staff_prefs.
export async function getMyLastPlace() {
  const s = await getDoc(doc(db, "staff_prefs", uid()));
  const v = s.exists() ? String(s.data().invPlace || "") : "";
  return v === "main" || PLACE_ID_RE.test(v) ? v : "";
}
export async function setMyLastPlace(id) {
  const v = !id || id === "main" ? "main" : id;
  if (v !== "main" && !PLACE_ID_RE.test(v)) return;
  await setDoc(doc(db, "staff_prefs", uid()), { invPlace: v, invPlaceAt: serverTimestamp() }, { merge: true });
}
// How much of a product is kept in places. An untracked product's Main shelf is the Shelf total less this.
export const placedQty = (lots, productId) => (lots || [])
  .filter((l) => l.productId === productId && l.loc === "shelf" && l.place).reduce((a, l) => a + (Number(l.qty) || 0), 0);

/* ---------- Room top-ups: the level each room or machine keeps, and what Reception moves in from the Main shelf ---------- */
// inv_settings/topups → { levels: { <productId>: { <placeId>: { par, min } } } }
// par: fill up to. min: top up when at or below (left empty: as soon as it's below par).
function cleanLevel(x) {
  const par = parseInt(x && x.par, 10);
  if (!(par >= 1)) return null;
  const m = x && x.min !== "" && x.min !== null && x.min !== undefined ? parseInt(x.min, 10) : NaN;
  return { par: Math.min(par, 9999), min: Number.isInteger(m) && m >= 0 && m < par ? m : par - 1 };
}
export async function getTopUpLevels() {
  const s = await getDoc(doc(db, "inv_settings", "topups"));
  const raw = s.exists() && s.data().levels && typeof s.data().levels === "object" ? s.data().levels : {};
  const out = {};
  Object.entries(raw).forEach(([pid, m]) => {
    const per = {};
    Object.entries(m && typeof m === "object" ? m : {}).forEach(([pl, x]) => {
      const c = PLACE_ID_RE.test(pl) ? cleanLevel(x) : null;
      if (c) per[pl] = c;
    });
    if (Object.keys(per).length) out[pid] = per;
  });
  return out;
}
// One product's levels (the whole set for that product is replaced). Returns what was saved.
export async function saveTopUpLevels(productId, levels, staff) {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(productId || "")) throw new Error("This product can't have levels set.");
  const clean = {};
  Object.entries(levels || {}).forEach(([pl, x]) => { const c = PLACE_ID_RE.test(pl) ? cleanLevel(x) : null; if (c) clean[pl] = c; });
  const ref = doc(db, "inv_settings", "topups");
  try {
    await updateDoc(ref, { [`levels.${productId}`]: clean, ...stamp(staff) });
  } catch (err) {
    if (!err || err.code !== "not-found") throw err;
    await setDoc(ref, { levels: { [productId]: clean }, ...stamp(staff) });
  }
  return clean;
}

// Treatment records in the last few days that found a room empty and took the stock from elsewhere,
// left out once that room has been topped up with that product since. [{ place, productId, n, at }]
export async function topUpFlags(days = 7) {
  const from = new Date(Date.now() - days * 864e5), to = new Date(Date.now() + 60000);
  const [usage, all] = await Promise.all([listUsageBetween(from, to), listMovesBetween(from, to, ["place-move", "room-use", "undo"]).catch(() => [])]);
  // Room usage that was undone doesn't count
  const undone = new Set(all.filter((m) => m.type === "undo").map((m) => String(m.undoOf || "")));
  const moves = all.filter((m) => m.type !== "undo").map((m) => (undone.has(m.id) ? { ...m, undone: true } : m));
  const lastIn = new Map();
  moves.forEach((m) => (m.lines || []).forEach((l) => {
    if (!(Number(l.delta) > 0) || !l.place || !m.at) return;
    const k = `${l.place}|${m.productId}`;
    if (!lastIn.has(k) || m.at > lastIn.get(k)) lastIn.set(k, m.at);
  }));
  const out = [];
  usage.forEach((u) => (u.lines || []).forEach((l) => {
    if (!l.fallback || !l.wantPlace || !u.at) return;
    const k = `${l.wantPlace}|${l.productId}`;
    if (lastIn.has(k) && u.at <= lastIn.get(k)) return;
    const n = (l.rows || []).filter((r) => (r.place || "") !== l.wantPlace).reduce((a, r) => a + (Number(r.taken) || 0), 0);
    if (n > 0) out.push({ place: l.wantPlace, productId: l.productId, n, at: u.at });
  }));
  // Record usage: the room had none, so it came off the Main shelf or another room
  moves.filter((m) => m.type === "room-use" && !m.undone && m.place && m.at
      && (Number(m.fromMain) || 0) + (Number(m.fromOther) || 0) > 0).forEach((m) => {
    const k = `${m.place}|${m.productId}`;
    if (lastIn.has(k) && m.at <= lastIn.get(k)) return;
    out.push({ place: m.place, productId: m.productId, n: (Number(m.fromMain) || 0) + (Number(m.fromOther) || 0), at: m.at });
  });
  return out;
}

/* ---------- Scanner → Record usage: what a room or machine used, from a photo ---------- */
// For each product: how many are in that room, on the Main shelf, and in other rooms and machines (never expired),
// and the treatment records today that used it. An untracked product's Main shelf is the Shelf total less what's in places.
export async function roomUseContext(place, productIds) {
  const ids = [...new Set((productIds || []).filter(Boolean))];
  const [usage, prods, ...lotLists] = await Promise.all([
    listUsageBetween(keyDate(dayKey()), new Date(Date.now() + 60000)).catch(() => []),
    Promise.all(ids.map((id) => getDoc(doc(db, "inv_products", id)).catch(() => null))),
    ...ids.map((id) => listLotsForProduct(id).catch(() => [])),
  ]);
  const sum = (list) => list.reduce((a, l) => a + l.qty, 0);
  const out = new Map();
  ids.forEach((id, i) => {
    const all = lotLists[i];
    const lots = all.filter((l) => l.loc === "shelf" && l.qty > 0 && expiryState(l.expiry) !== "expired");
    const pd = prods[i] && prods[i].exists() ? prods[i].data() : null;
    const recs = usage.filter((u) => (u.lines || []).some((l) => l.productId === id && (Number(l.total) || 0) > 0));
    const here = recs.filter((u) => u.lines.some((l) => l.productId === id
      && (l.wantPlace === place || (l.rows || []).some((r) => (r.place || "") === place))));
    out.set(id, {
      room: sum(lots.filter((l) => l.place === place)),
      main: pd && pd.tracked !== true
        ? Math.max(0, (Number((pd.stock || {}).shelf) || 0) - placedQty(all, id))
        : sum(lots.filter((l) => !l.place)),
      other: sum(lots.filter((l) => l.place && l.place !== place)),
      treated: recs.length, treatedHere: here.length,
    });
  });
  return out;
}

// One product used in a room or machine. deduct: off that room's own stock first, then the Main shelf, then any other
// room or machine that has it (oldest expiry first, never expired stock). Whatever isn't found anywhere is saved as short.
// Otherwise only logged: it's already on a treatment record today. One transaction.
// An untracked product's Main shelf is the Shelf total less what's kept in rooms and machines.
// photo: { path, url }. Returns { id, taken, short, fromMain, fromOther, fromPlaces: [{ place, name, n }], unit }.
export async function recordRoomUse(product, { place, placeName: pname = "", qty, deduct = true, photo = null, treated = 0, note = "" }, staff) {
  const n = parseInt(qty, 10);
  if (!(n >= 1 && n <= 99999)) throw new Error("Enter how many were used.");
  if (!PLACE_ID_RE.test(place || "")) throw new Error("Choose the room or machine.");
  const me = uid();
  const by = who(staff);
  const pRef = doc(db, "inv_products", product.id);
  const tracked = product.tracked === true;
  const all = deduct ? await listLotsForProduct(product.id) : [];
  const ok = (l) => l.loc === "shelf" && l.qty > 0 && expiryState(l.expiry) !== "expired";
  const own = all.filter((l) => ok(l) && l.place === place);
  const main = tracked ? all.filter((l) => ok(l) && !l.place) : [];
  const other = all.filter((l) => ok(l) && l.place && l.place !== place);
  const placed = placedQty(all, product.id);
  const mainRef = doc(db, "inv_lots", lotId(product.id, "shelf", "", ""));
  const names = other.length ? new Map((await getPlaces().catch(() => [])).map((x) => [x.id, x.name])) : new Map();
  const mRef = doc(collection(db, "inv_moves"));
  let out = null;
  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const read = async (list) => { const r = []; for (const l of list) r.push({ l, s: await tx.get(doc(db, "inv_lots", l.id)) }); return r; };
    const ownS = await read(own), mainS = await read(main), otherS = await read(other);
    const mainSnap = deduct && !tracked ? await tx.get(mainRef) : null;

    // ---- Writes ----
    const pd = pSnap.data();
    const unit = String(pd.stockUnit || product.stockUnit || "item");
    const shelf = Number((pd.stock || {}).shelf) || 0;
    let left = deduct ? n : 0;
    const lines = [];
    const take = ({ l, s }) => {
      if (!left || !s.exists()) return;
      const have = Number(s.data().qty) || 0;
      const k = Math.min(have, left);
      if (k <= 0) return;
      tx.update(s.ref, { qty: have - k, updatedAt: serverTimestamp() });
      lines.push({ loc: "shelf", place: l.place || "", batch: l.batch, expiry: l.expiry, delta: -k });
      left -= k;
    };
    ownS.forEach(take);
    if (tracked) mainS.forEach(take);
    else if (left) {
      // Untracked: the Main shelf is the Shelf total less what's in rooms and machines (its own record may be behind)
      const k = Math.min(left, Math.max(0, shelf - placed));
      if (k > 0) {
        const have = mainSnap && mainSnap.exists() ? Number(mainSnap.data().qty) || 0 : 0;
        if (have > 0) tx.update(mainRef, { qty: Math.max(0, have - k), updatedAt: serverTimestamp() });
        lines.push({ loc: "shelf", place: "", batch: "", expiry: "", delta: -k });
        left -= k;
      }
    }
    otherS.forEach(take);
    const taken = deduct ? n - left : 0;
    if (taken) {
      tx.update(pRef, { stock: { shelf: Math.max(0, shelf - taken), jt: Number((pd.stock || {}).jt) || 0 }, stockAt: serverTimestamp() });
    }
    const fromMain = lines.filter((l) => !l.place).reduce((a, l) => a - l.delta, 0);
    const byPlace = new Map();
    lines.filter((l) => l.place && l.place !== place).forEach((l) => byPlace.set(l.place, (byPlace.get(l.place) || 0) - l.delta));
    const fromPlaces = [...byPlace].map(([id, k]) => ({ place: id, name: names.get(id) || "another room", n: k }));
    const fromOther = fromPlaces.reduce((a, x) => a + x.n, 0);
    const room = clip(pname, 60) || "the room";
    tx.set(mRef, {
      type: "room-use", productId: product.id, productName: String(pd.name || product.name), unit, lines,
      place, placeName: clip(pname, 60), qty: n, deducted: !!deduct, short: deduct ? left : 0, fromMain, fromOther, fromPlaces,
      treated: Math.max(0, parseInt(treated, 10) || 0),
      reason: deduct ? "Used in a room" : "Logged only",
      note: clip([room, `${plural(n, unit)} used`,
        !deduct ? `Already on ${plural(treated, "treatment record")} today, so stock wasn't changed` : "",
        fromMain ? `None in ${room}: ${fromMain} from the ${MAIN_SHELF}` : "",
        fromOther ? `${fromOther} from ${fromPlaces.map((x) => x.name).join(", ")}` : "",
        deduct && left ? `${left} weren't in stock` : "", note].filter(Boolean).join(" · "), 500),
      ...(photo && photo.url ? { photo: { path: clip(photo.path, 300), url: String(photo.url).slice(0, 2000) } } : {}),
      ref: "", by, byUid: me, at: serverTimestamp(),
    });
    out = { id: mRef.id, taken, short: deduct ? left : 0, fromMain, fromOther, fromPlaces, unit };
  });
  return out;
}

// Each room or machine that needs stock, and how much to move in from the Main shelf (never expired stock).
// Kit products aren't kept in rooms. A product with no level shows only when a treatment record found the room empty.
export function topUpPlan({ products, lots, places, levels = {}, flags = [] }) {
  const have = (pid, pl) => lots.filter((l) => l.productId === pid && l.loc === "shelf" && l.place === pl).reduce((a, l) => a + l.qty, 0);
  const mainOf = (p) => (p.tracked
    ? lots.filter((l) => l.productId === p.id && l.loc === "shelf" && !l.place && l.qty > 0 && expiryState(l.expiry) !== "expired")
      .reduce((a, l) => a + l.qty, 0)
    : Math.max(0, p.stock.shelf - placedQty(lots, p.id)));
  const live = products.filter((p) => p.active && !isKitProduct(p));
  const flagged = new Map();
  flags.forEach((f) => {
    const k = `${f.place}|${f.productId}`;
    const x = flagged.get(k) || { n: 0, times: 0, at: null };
    x.n += f.n;
    x.times++;
    if (!x.at || f.at > x.at) x.at = f.at;
    flagged.set(k, x);
  });
  return orderedPlaces(places.filter((x) => x.active)).map((pl) => {
    const items = [];
    live.forEach((p) => {
      const level = (levels[p.id] || {})[pl.id] || null;
      const flag = flagged.get(`${pl.id}|${p.id}`) || null;
      const n = have(p.id, pl.id);
      const need = level ? (n <= level.min ? level.par - n : 0) : flag ? Math.max(0, flag.n - n) : 0;
      if (!need) return;
      const main = mainOf(p);
      items.push({ p, have: n, level, flag, need, main, qty: Math.min(need, main) });
    });
    items.sort((a, b) => a.p.name.localeCompare(b.p.name, "en-AU"));
    return { place: pl, items };
  }).filter((g) => g.items.length);
}

// Reception: n from the Main shelf into a room or machine, oldest expiry first (never expired stock). A room move.
// boxes (boxed products): how many of the n are whole boxes. Each comes from one batch that still has a full box,
// the way it's picked up off the shelf; any loose ones come oldest expiry first.
export async function topUpPlace(product, placeId, qty, staff, placeLabel = "", { boxes = 0 } = {}) {
  const n = parseInt(qty, 10);
  if (!(n >= 1)) throw new Error("Enter how many were moved.");
  if (!PLACE_ID_RE.test(placeId || "")) throw new Error("Choose the room.");
  const per = Math.max(1, parseInt(product.packSize, 10) || 1);
  const ou = product.orderUnit || "box";
  const whole = per > 1 ? Math.min(Math.max(0, parseInt(boxes, 10) || 0), Math.floor(n / per)) : 0;
  const ops = [];
  if (product.tracked) {
    const main = (await listLotsForProduct(product.id))   // oldest expiry first
      .filter((l) => l.loc === "shelf" && !l.place && l.qty > 0 && expiryState(l.expiry) !== "expired")
      .map((l) => ({ ...l, take: 0 }));
    for (let b = 0; b < whole; b++) {
      const l = main.find((x) => x.qty - x.take >= per);
      if (!l) {
        throw new Error(`There's no full ${ou} left on the Main shelf${b ? ` after ${plural(b, ou)}` : ""}. `
          + `Move loose ${unitPlural(product.stockUnit)} instead.`);
      }
      l.take += per;
    }
    let left = n - whole * per;
    for (const l of main) {
      if (!left) break;
      const k = Math.min(left, l.qty - l.take);
      if (k > 0) { l.take += k; left -= k; }
    }
    if (left) throw new Error(`Only ${plural(n - left, product.stockUnit)} on the Main shelf that haven't expired.`);
    main.filter((l) => l.take).forEach((l) => ops.push(
      { loc: "shelf", place: "", batch: l.batch, expiry: l.expiry, delta: -l.take },
      { loc: "shelf", place: placeId, batch: l.batch, expiry: l.expiry, delta: l.take }));
  } else {
    ops.push({ loc: "shelf", place: "", delta: -n }, { loc: "shelf", place: placeId, delta: n });
  }
  return applyStock(product, {
    type: "place-move", ops, reason: `${MAIN_SHELF} → ${placeLabel || placeId}`.slice(0, 60),
    note: whole ? `Room top-up · ${plural(whole, ou)}` : "Room top-up",
  }, staff);
}
// Room top-ups → Machines: each machine's fitted consumables, what's left, and whether a spare is ready.
// open: listOpenContainers(). → [{ place, items: [{ p, fitted: [{ c, left }], left, treatments, low, out, spareHere, spareMain }] }]
export function machinePlan({ products, lots, places, open = [] }) {
  const spare = (p, pl) => lots.filter((l) => l.productId === p.id && l.loc === "shelf" && (l.place || "") === pl
    && l.qty > 0 && expiryState(l.expiry) !== "expired").reduce((a, l) => a + l.qty, 0);
  const live = products.filter((p) => p.active && isMachineProduct(p));
  return orderedPlaces(places.filter((x) => x.active && x.kind === "machine")).map((pl) => {
    const items = live.filter((p) => p.machine === pl.id).map((p) => {
      const fitted = open.filter((c) => c.productId === p.id && c.kind === "machine" && c.place === pl.id)
        .map((c) => ({ c, left: Math.max(0, (Number(c.size) || p.dosePer) - (Number(c.used) || 0)) }));
      const m = machineLeft(p, fitted.reduce((a, x) => a + x.left, 0));
      return { p, fitted, ...m, spareHere: spare(p, pl.id), spareMain: spare(p, "") };
    }).sort((a, b) => a.p.name.localeCompare(b.p.name, "en-AU"));
    return { place: pl, items };
  }).filter((g) => g.items.length);
}
// Needs someone now: nothing fitted, used up, or running low with no spare kept with the machine
export const machineAlert = (x) => !x.fitted.length || x.out || (x.low && !x.spareHere);

export const catLabel = (k) => (INV_CATEGORIES.find((c) => c.key === k) || { label: "Other" }).label;
export const locLabel = (k) => (k === "kit" ? "Kit" : (LOCATIONS.find((l) => l.key === k) || { label: k }).label);

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const intOrNull = (v) => {
  if (v === "" || v === null || v === undefined) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const moneyOrNull = (v) => {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
};
const toDate = (v) => {
  if (v && typeof v.toDate === "function") return v.toDate();
  if (typeof v === "string" && v) { const d = new Date(v); return isNaN(d) ? null : d; }
  return null;
};

// One event for Notifications, written in the same transaction as the change that caused it
const outboxDoc = (event, data, byUid) => ({ event, data, status: "new", createdAt: serverTimestamp(), createdByUid: byUid });

function uid() {
  const u = auth.currentUser && auth.currentUser.uid;
  if (!u) throw new Error("Your session has ended. Log in again.");
  return u;
}
function stamp(staff, created = false) {
  const name = String((staff && staff.name) || "").slice(0, 120);
  return {
    ...(created ? { createdAt: serverTimestamp(), createdBy: name, createdByUid: uid() } : {}),
    updatedAt: serverTimestamp(), updatedBy: name, updatedByUid: uid(),
  };
}

// "vials", "boxes". A unit that already ends in s ("units") is left as it is.
export function unitPlural(unit) {
  const u = String(unit || "unit");
  return /s$/i.test(u) ? u : /(x|z|ch|sh)$/i.test(u) ? `${u}es` : `${u}s`;
}
// "1 vial", "3 vials", "2 boxes", "7 units"
export const plural = (n, unit) => {
  const u = String(unit || "item");
  const v = Number(n);
  const num = Number.isFinite(v) ? String(+v.toFixed(2)) : String(n);
  return `${num} ${v === 1 ? u : unitPlural(u)}`;
};

// "" (fine or no expiry), "soon" (within 60 days) or "expired"
export function expiryState(key) {
  if (!KEY_RE.test(key || "")) return "";
  const [y, m, d] = key.split("-").map(Number);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((Date.UTC(y, m - 1, d) - today) / 86400000);
  if (days < 0) return "expired";
  return days <= EXPIRY_SOON_DAYS ? "soon" : "";
}

/* ===================== Suppliers ===================== */

export function cleanSupplier(s = {}) {
  return {
    name: clip(s.name, 120),
    contactName: clip(s.contactName, 120),
    email: clip(s.email, 254),
    ccEmail: clip(s.ccEmail, 254),
    phone: clip(s.phone, 40),
    accountNo: clip(s.accountNo, 60),
    website: clip(s.website, 300),
    address: clip(s.address, 300),
    orderNotes: clip(s.orderNotes, 1000),
    // Purchase order email template (Supplier → Purchase order email). Empty = the standard wording.
    emailSubject: clip(s.emailSubject, 200),
    emailBody: String(s.emailBody ?? "").replace(/\r\n/g, "\n").trim().slice(0, 5000),
    active: s.active !== false,
  };
}
export async function listSuppliers() {
  const snap = await getDocs(collection(db, "inv_suppliers"));
  return snap.docs.map((d) => ({ id: d.id, ...cleanSupplier(d.data()) }))
    .sort((a, b) => a.name.localeCompare(b.name, "en-AU"));
}

export async function saveSupplier(id, data, staff) {
  const clean = cleanSupplier(data);
  if (!clean.name) throw new Error("Give the supplier a name.");
  if (clean.email && !EMAIL_RE.test(clean.email)) throw new Error("Check the order email address.");
  if (clean.ccEmail && !EMAIL_RE.test(clean.ccEmail)) throw new Error("Check the CC email address.");
  if (clean.website && !/^https?:\/\//i.test(clean.website)) clean.website = `https://${clean.website}`;
  if (id) {
    await updateDoc(doc(db, "inv_suppliers", id), { ...clean, ...stamp(staff) });
    return id;
  }
  const ref = await addDoc(collection(db, "inv_suppliers"), { ...clean, ...stamp(staff, true) });
  return ref.id;
}

/* ===================== Products ===================== */

// Dose in each counted item (e.g. 100 units in a vial of Xeomin), or null
const dosePerOf = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

// "3 vials (300 units)"
export function qtyText(p, n) {
  const box = boxText(p, n);
  const dose = p.dosePer && p.doseUnit ? ` (${+(n * p.dosePer).toFixed(2)} ${p.doseUnit})` : "";
  return `${plural(n, p.stockUnit)}${box ? ` (${box})` : dose}`;
}

// How it's ordered: "Ordered by the vial, 100 units each" or "Box of 5 vials, 100 units each"
export function packText(p) {
  const dose = p.dosePer && p.doseUnit ? `, ${p.dosePer} ${p.doseUnit} each` : "";
  const same = p.packSize === 1 && String(p.orderUnit).toLowerCase() === String(p.stockUnit).toLowerCase();
  const pack = same
    ? (/^items?$/i.test(p.stockUnit) ? "bought one at a time" : `Ordered by the ${p.stockUnit}`)
    : `${p.orderUnit} of ${plural(p.packSize, p.stockUnit)}`;
  return pack.charAt(0).toUpperCase() + pack.slice(1) + dose;
}
// A product bought by the box: n stock units as full boxes and loose ones. null when it isn't boxed.
export function boxSplit(p, n) {
  const per = Math.max(1, parseInt(p && p.packSize, 10) || 1);
  if (per < 2) return null;
  const q = Math.max(0, Math.floor(Number(n) || 0));
  return { boxes: Math.floor(q / per), loose: q % per, per };
}
// "3 Boxes + 12 Vials", or "" (not boxed, or less than one full box)
export function boxText(p, n) {
  const s = boxSplit(p, n);
  if (!s || !s.boxes) return "";
  return `${plural(s.boxes, p.orderUnit || "box")}${s.loose ? ` + ${plural(s.loose, p.stockUnit)}` : ""}`;
}
// What the packaging calls a batch: "Batch", "Lot", "LOT"…
export const batchName = (p) => (p && p.batchLabel) || "Batch";
export const batchText = (p, batch) => (batch ? `${batchName(p)} ${batch}` : "");

// Every supplier a product can be ordered from, main first, each with its own code, price and pack
export function productSuppliers(p) {
  if (!p) return [];
  const main = p.supplierId ? [{
    supplierId: p.supplierId, supplierCode: p.supplierCode || "", cost: p.cost ?? null,
    orderUnit: p.orderUnit, packSize: p.packSize, main: true,
  }] : [];
  return main.concat((p.altSuppliers || []).map((a) => ({
    supplierId: a.supplierId, supplierCode: a.supplierCode || "", cost: a.cost ?? null,
    orderUnit: a.orderUnit || p.orderUnit, packSize: a.packSize || p.packSize, main: false,
  })));
}
export const supplierTerms = (p, sid) => productSuppliers(p).find((s) => s.supplierId === sid) || null;
export const suppliesProduct = (p, sid) => !!sid && !!supplierTerms(p, sid);

// Suggested order to bring a storage up to about twice its reorder level, in one supplier's units
export function suggestOrderFor(p, loc, sid) {
  const t = supplierTerms(p, sid);
  const r = Number(p.reorder[loc]) || 0;
  const need = Math.max(1, Math.max(r * 2, r + 1) - (Number(p.stock[loc]) || 0));
  return Math.max(1, Math.ceil(need / Math.max(1, (t && t.packSize) || p.packSize)));
}

// Other suppliers a product can be ordered from. Their own code, price and pack are optional
// (blank = the same as the main supplier). The main supplier is never repeated here.
function cleanAltSuppliers(list, mainId) {
  const seen = new Set([mainId]);
  return (Array.isArray(list) ? list : []).map((a) => {
    const pack = intOrNull(a && a.packSize);
    return {
      supplierId: clip(a && a.supplierId, 60),
      supplierCode: clip(a && a.supplierCode, 60),
      cost: moneyOrNull(a && a.cost),
      orderUnit: clip(a && a.orderUnit, 30),
      packSize: pack && pack >= 1 ? pack : null,
    };
  }).filter((a) => a.supplierId && !seen.has(a.supplierId) && seen.add(a.supplierId)).slice(0, 10);
}

export function cleanProduct(p = {}) {
  const r = p.reorder || {};
  const dosePer = dosePerOf(p.dosePer);
  return {
    name: clip(p.name, 150),
    category: INV_CATEGORIES.some((c) => c.key === p.category) ? p.category : "general",
    brand: clip(p.brand, 80),
    supplierId: clip(p.supplierId, 60),
    supplierCode: clip(p.supplierCode, 60),
    altSuppliers: cleanAltSuppliers(p.altSuppliers, clip(p.supplierId, 60)),
    barcode: clip(p.barcode, 60),
    stockUnit: clip(p.stockUnit, 30) || "item",
    orderUnit: clip(p.orderUnit, 30) || "box",
    dosePer,
    doseUnit: dosePer ? (clip(p.doseUnit, 20) || "units") : "",
    usage: ["kit", "shared", "machine"].includes(p.usage) ? p.usage : "storage",
    perUse: p.usage === "shared" || p.usage === "machine" ? dosePerOf(p.perUse) : null,
    // Machine consumables (e.g. an Ulthera transducer): the machine it's fitted to, and when it's running low
    machine: p.usage === "machine" && /^[a-z0-9-]{1,40}$/.test(p.machine || "") ? p.machine : "",
    warnLeft: p.usage === "machine" ? intOrNull(p.warnLeft) : null,
    // Kit products: how far a kit count can be off and still be fine (e.g. 5 units lost drawing up)
    kitOkShort: p.usage === "kit" ? dosePerOf(p.kitOkShort) : null,
    kitOkOver: p.usage === "kit" ? dosePerOf(p.kitOkOver) : null,
    openDays: p.usage === "shared" && intOrNull(p.openDays) ? Math.min(3650, intOrNull(p.openDays)) : null,    
    packSize: Math.max(1, intOrNull(p.packSize) || 1),
    cost: moneyOrNull(p.cost),
    price: moneyOrNull(p.price),
    tracked: p.tracked === true,
    batchLabel: clip(p.batchLabel, 20) || "Batch",
    countFreq: ["daily", "weekly", "monthly"].includes(p.countFreq) ? p.countFreq : "never",
    countDay: p.countFreq === "weekly" ? Math.min(6, Math.max(0, parseInt(p.countDay, 10) || 0))
      : p.countFreq === "monthly" ? (p.countDay === "last" ? "last" : Math.min(28, Math.max(1, parseInt(p.countDay, 10) || 1)))
      : null,
    countWhere: ["shelf", "jt"].includes(p.countWhere) ? p.countWhere : "both",
    investigate: ["always", "over", "never"].includes(p.investigate) ? p.investigate : "",
    investigateOver: moneyOrNull(p.investigateOver),
    reorder: { shelf: intOrNull(r.shelf), jt: intOrNull(r.jt) },
    notes: clip(p.notes, 1000),
    shelfPos: clip(p.shelfPos, 30),
    jtPos: clip(p.jtPos, 30),
    homePlace: /^[a-z0-9-]{1,40}$/.test(p.homePlace || "") ? p.homePlace : "",
    active: p.active !== false,
  };
}
// Product photos: [{ path, url, thumbPath, thumb, at, by }], the first is the main one.
// Kept out of cleanProduct, so saving a product never touches them; they change only through the functions below.
export const PRODUCT_PHOTO_MAX = 4;
function cleanPhotos(list) {
  return (Array.isArray(list) ? list : []).filter((x) => x && x.url && x.path).slice(0, PRODUCT_PHOTO_MAX).map((x) => ({
    path: String(x.path), url: String(x.url), thumbPath: String(x.thumbPath || ""), thumb: String(x.thumb || x.url),
    at: String(x.at || ""), by: String(x.by || ""),
  }));
}
function normaliseProduct(d) {
  const x = d.data() || {};
  const s = x.stock || {};
  return {
    id: d.id, ...cleanProduct(x),
    photos: cleanPhotos(x.photos),
    stock: { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 },
    updatedAt: toDate(x.updatedAt),
  };
}

export async function listProducts() {
  const snap = await getDocs(collection(db, "inv_products"));
  return snap.docs.map(normaliseProduct).sort((a, b) => a.name.localeCompare(b.name, "en-AU"));
}

// Never changes stock: stock only changes through applyStock (so it's always logged)
export async function saveProduct(id, data, staff) {
  const clean = cleanProduct(data);
  if (!clean.name) throw new Error("Give the product a name.");
  if (clean.usage === "kit" && !clean.dosePer) {
    throw new Error(`Fill in how much is in each ${clean.stockUnit}, e.g. 100 units in each vial. Kit products are used per unit across patients.`);
  }
  if (clean.usage === "shared" && clean.perUse && !clean.dosePer) {
    throw new Error(`Fill in how much is in each ${clean.stockUnit} (e.g. 10 mL), so the amount per use makes sense.`);
  }
  if (clean.usage === "shared" && clean.perUse && clean.dosePer && clean.perUse > clean.dosePer) {
    throw new Error(`The amount per use is more than a whole ${clean.stockUnit} holds.`);
  }
  if (clean.usage === "machine") {
    if (!clean.dosePer) throw new Error(`Fill in how many lines or shots are in each ${clean.stockUnit}, e.g. 2500.`);
    if (!clean.machine) throw new Error("Choose which machine it's fitted to (Inventory → Places sets up the machines).");
    if (clean.perUse && clean.perUse > clean.dosePer) throw new Error(`The typical amount per treatment is more than a whole ${clean.stockUnit} holds.`);
  }
    if (id) {
    await updateDoc(doc(db, "inv_products", id), { ...clean, ...stamp(staff) });
    return id;
  }
  const ref = await addDoc(collection(db, "inv_products"), { ...clean, stock: { shelf: 0, jt: 0 }, ...stamp(staff, true) });
  return ref.id;
}

/* ---------- Product photos (Products → Edit) ---------- */
// A photo at most `max` px on its long side, as JPEG (drawn through an <img>, so phone photos come out the right way up)
async function productJpeg(blob, max, quality) {
  const img = await new Promise((res, rej) => {
    const u = URL.createObjectURL(blob);
    const i = new Image();
    i.onload = () => { URL.revokeObjectURL(u); res(i); };
    i.onerror = () => { URL.revokeObjectURL(u); rej(new Error("That photo couldn't be opened. Try another.")); };
    i.src = u;
  });
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const out = await new Promise((res) => c.toBlob(res, "image/jpeg", quality));
  if (!out) throw new Error("That photo couldn't be prepared. Try again.");
  return out;
}
const dropFile = (path) => (path ? deleteObject(sRef(getStorage(), path)).catch((err) => console.warn("Photo file not deleted:", path, err)) : null);

// Adds one photo (1200 px, plus a 320 px thumbnail). Returns the saved photo.
export async function addProductPhoto(productId, file, staff) {
  if (!file || !/^image\//.test(file.type || "")) throw new Error("Choose a photo (JPG or PNG).");
  if (file.size > 25 * 1024 * 1024) throw new Error("That photo is too big. Take it again with the camera.");
  const [big, small] = await Promise.all([productJpeg(file, 1200, 0.85), productJpeg(file, 320, 0.8)]);
  const t = Date.now();
  const store = getStorage();
  const path = `inv_products/${productId}/${t}.jpg`, thumbPath = `inv_products/${productId}/${t}_t.jpg`;
  const r1 = sRef(store, path), r2 = sRef(store, thumbPath);
  await Promise.all([uploadBytes(r1, big, { contentType: "image/jpeg" }), uploadBytes(r2, small, { contentType: "image/jpeg" })]);
  const [url, thumb] = await Promise.all([getDownloadURL(r1), getDownloadURL(r2)]);
  const photo = { path, url, thumbPath, thumb, at: new Date().toISOString(), by: who(staff) };
  const pRef = doc(db, "inv_products", productId);
  try {
    await runTransaction(db, async (tx) => {
      const s = await tx.get(pRef);
      if (!s.exists()) throw new Error("This product no longer exists.");
      const list = cleanPhotos(s.data().photos);
      if (list.length >= PRODUCT_PHOTO_MAX) throw new Error(`Up to ${PRODUCT_PHOTO_MAX} photos per product. Remove one first.`);
      tx.update(pRef, { photos: [...list, photo], ...stamp(staff) });
    });
  } catch (err) {
    dropFile(path); dropFile(thumbPath);   // not saved on the product: the files go too
    throw err;
  }
  return photo;
}

// Removes one photo (by its path), and its files
export async function removeProductPhoto(productId, path, staff) {
  const pRef = doc(db, "inv_products", productId);
  let gone = null;
  await runTransaction(db, async (tx) => {
    const s = await tx.get(pRef);
    if (!s.exists()) throw new Error("This product no longer exists.");
    const list = cleanPhotos(s.data().photos);
    gone = list.find((x) => x.path === path) || null;
    if (!gone) return;
    tx.update(pRef, { photos: list.filter((x) => x.path !== path), ...stamp(staff) });
  });
  if (gone) { dropFile(gone.path); dropFile(gone.thumbPath); }
}

// Makes one photo the main photo (first in the list)
export async function moveProductPhoto(productId, path, staff) {
  const pRef = doc(db, "inv_products", productId);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(pRef);
    if (!s.exists()) throw new Error("This product no longer exists.");
    const list = cleanPhotos(s.data().photos);
    const ph = list.find((x) => x.path === path);
    if (!ph) throw new Error("That photo isn't on this product any more. Reload and try again.");
    tx.update(pRef, { photos: [ph, ...list.filter((x) => x.path !== path)], ...stamp(staff) });
  });
}

/* ---------- Turning batch & expiry on or off for a product that already has stock ---------- */
// The totals never change. On: the plain amount in each spot (the Main shelf, each room or machine, JT storage)
// becomes the batches typed in for that spot (they must add up). Off: each spot's batches are added together into
// one plain amount, so rooms and machines keep what they had. One transaction, logged in Activity.
// splits (on only): [{ loc, place, batch, expiry, qty }]   (place: a room or machine on the Shelf, "" for the Main shelf)
export async function setTracking(product, on, splits, staff) {
  const by = who(staff);
  const byUid = uid();
  const pRef = doc(db, "inv_products", product.id);
  const label = batchName(product).toLowerCase();
  const plainId = (loc, place = "") => lotId(product.id, loc, "", "", place);
  const spotKey = (loc, place) => (loc === "jt" ? "jt" : place ? `@${place}` : "shelf");
  const [existing, placeList] = await Promise.all([listLotsForProduct(product.id), getPlaces().catch(() => [])]);
  const places = [...new Set(existing.filter((l) => l.loc === "shelf" && l.place).map((l) => l.place))];
  const spotName = (k) => (k === "jt" ? "JT storage" : k === "shelf" ? (places.length ? MAIN_SHELF : "Shelf")
    : placeName(placeList, k.slice(1)));

  const want = new Map();
  if (on) {
    (Array.isArray(splits) ? splits : []).forEach((s) => {
      const loc = s.loc === "jt" ? "jt" : "shelf";
      const place = loc === "shelf" && PLACE_ID_RE.test(s.place || "") ? s.place : "";
      const batch = clip(s.batch, 40);
      const expiry = KEY_RE.test(s.expiry || "") ? s.expiry : "";
      const qty = parseInt(s.qty, 10);
      if (!batch || !expiry) throw new Error(`Each ${label} needs its number and expiry date.`);
      if (!(qty >= 1)) throw new Error(`Each ${label} needs how many (1 or more).`);
      const id = lotId(product.id, loc, batch, expiry, place);
      const w = want.get(id) || { loc, place, batch, expiry, qty: 0 };
      w.qty += qty;
      want.set(id, w);
    });
    if (!want.size) throw new Error(`Enter at least one ${label}.`);
  }
  const plainIds = new Set([plainId("shelf"), plainId("jt"), ...places.map((pl) => plainId("shelf", pl))]);
  const ids = [...new Set([...plainIds, ...existing.map((l) => l.id), ...want.keys()])];

  return runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const snaps = new Map();
    for (const id of ids) snaps.set(id, await tx.get(doc(db, "inv_lots", id)));
    const pd = pSnap.data();
    if ((pd.tracked === true) === on) throw new Error("Someone has just changed this. Reload and try again.");
    const s = pd.stock || {};
    const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
    const unit = String(pd.stockUnit || product.stockUnit || "item");
    const qtyOf = (id) => { const sn = snaps.get(id); return sn && sn.exists() ? Number(sn.data().qty) || 0 : 0; };

    // ---- Writes ----
    const lines = [];
    const put = (id, d, qty) => {
      const sn = snaps.get(id);
      tx.set(doc(db, "inv_lots", id), {
        productId: product.id, loc: d.loc, place: d.place || "", batch: d.batch, expiry: d.expiry, qty,
        updatedAt: serverTimestamp(), ...(sn && sn.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
    };

    if (on) {
      // What's in each spot now: a room or machine from its own record, the Main shelf is the rest of the Shelf
      const have = new Map(places.map((pl) => [`@${pl}`, qtyOf(plainId("shelf", pl))]));
      const inPlaces = [...have.values()].reduce((a, n) => a + n, 0);
      have.set("shelf", Math.max(0, stock.shelf - inPlaces));
      have.set("jt", stock.jt);
      const typed = new Map();
      want.forEach((w) => { const k = spotKey(w.loc, w.place); typed.set(k, (typed.get(k) || 0) + w.qty); });
      new Set([...have.keys(), ...typed.keys()]).forEach((k) => {
        const h = have.get(k) || 0, t = typed.get(k) || 0;
        if (t !== h) {
          throw new Error(`${spotName(k)} has ${plural(h, unit)}, but ${t} ${t === 1 ? "has" : "have"} been entered. They need to add up. ` +
            "If stock has just been used or moved, close this, reload and try again.");
        }
      });
      // The plain amounts come off, the batches go on
      [["shelf", ""], ["jt", ""], ...places.map((pl) => ["shelf", pl])].forEach(([loc, pl]) => {
        const sn = snaps.get(plainId(loc, pl));
        if (sn && sn.exists() && Number(sn.data().qty)) tx.update(sn.ref, { qty: 0, updatedAt: serverTimestamp() });
        const n = have.get(spotKey(loc, pl)) || 0;
        if (n) lines.push({ loc, place: pl, batch: "", expiry: "", delta: -n });
      });
      want.forEach((w, id) => {
        put(id, w, qtyOf(id) + w.qty);
        lines.push({ loc: w.loc, place: w.place, batch: w.batch, expiry: w.expiry, delta: w.qty });
      });
    } else {
      // Every batch comes off. Each room or machine gets its own total back; the Main shelf and JT storage the rest.
      const inPlace = new Map();
      snaps.forEach((sn, id) => {
        if (!sn.exists() || plainIds.has(id)) return;
        const d = sn.data();
        const q = Number(d.qty) || 0;
        if (!q) return;
        const loc = d.loc === "jt" ? "jt" : "shelf";
        const pl = loc === "shelf" ? String(d.place || placeOfId(id)) : "";
        tx.update(sn.ref, { qty: 0, updatedAt: serverTimestamp() });
        lines.push({ loc, place: pl, batch: String(d.batch || ""), expiry: String(d.expiry || ""), delta: -q });
        if (pl) inPlace.set(pl, (inPlace.get(pl) || 0) + q);
      });
      inPlace.forEach((n, pl) => {
        put(plainId("shelf", pl), { loc: "shelf", place: pl, batch: "", expiry: "" }, n);
        lines.push({ loc: "shelf", place: pl, batch: "", expiry: "", delta: n });
      });
      const main = Math.max(0, stock.shelf - [...inPlace.values()].reduce((a, n) => a + n, 0));
      [["shelf", main], ["jt", stock.jt]].forEach(([loc, n]) => {
        const id = plainId(loc);
        if (n || snaps.get(id).exists()) put(id, { loc, place: "", batch: "", expiry: "" }, n);
        if (n) lines.push({ loc, place: "", batch: "", expiry: "", delta: n });
      });
    }

    tx.update(pRef, { tracked: on, updatedAt: serverTimestamp(), updatedBy: by, updatedByUid: byUid });
    tx.set(doc(collection(db, "inv_moves")), {
      type: "tracking", productId: product.id, productName: String(pd.name || product.name), unit,
      lines, reason: on ? "Batch & expiry turned on" : "Batch & expiry turned off", note: "Totals unchanged", ref: "",
      by, byUid, at: serverTimestamp(),
    });
  });
}

// Corrects a batch's number and/or expiry (a typo, a wrong date). The quantity doesn't change.
// both: also correct the same batch in the other place. A batch that already exists with the new details is added to.
export async function correctLot(product, lot, { batch, expiry, both = true }, staff) {
  const nb = clip(batch, 40);
  const ne = KEY_RE.test(expiry || "") ? expiry : "";
  if (!nb) throw new Error(`Enter the ${batchName(product).toLowerCase()} number.`);
  if (!ne) throw new Error("Enter the expiry date.");
  if (nb === lot.batch && ne === lot.expiry) throw new Error("Nothing has changed.");
  const by = who(staff);
  const byUid = uid();
  const pRef = doc(db, "inv_products", product.id);
  // A batch in a room or machine is corrected there (the same batch in the other storage, on its Main shelf / JT storage)
  const pairs = (both ? ["shelf", "jt"] : [lot.loc]).map((loc) => {
    const pl = loc === lot.loc ? lot.place || "" : "";
    return { loc, fromRef: doc(db, "inv_lots", lotId(product.id, loc, lot.batch, lot.expiry, pl)),
      toRef: doc(db, "inv_lots", lotId(product.id, loc, nb, ne, pl)) };
  });

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    if (pSnap.data().tracked !== true) throw new Error("This product doesn't track batch and expiry.");
    for (const x of pairs) {
      x.from = await tx.get(x.fromRef);
      x.to = x.toRef.id === x.fromRef.id ? x.from : await tx.get(x.toRef);
    }

    // ---- Writes ----
    const lines = [];
    pairs.forEach((x) => {
      const q = x.from.exists() ? Number(x.from.data().qty) || 0 : 0;
      if (q <= 0) return;
      if (x.toRef.id === x.fromRef.id) {
        // Only capitals or spacing changed: the same document, new wording
        tx.update(x.fromRef, { batch: nb, expiry: ne, updatedAt: serverTimestamp() });
      } else {
        const have = x.to.exists() ? Number(x.to.data().qty) || 0 : 0;
        tx.set(x.toRef, {
          productId: product.id, loc: x.loc, batch: nb, expiry: ne, qty: have + q,
          updatedAt: serverTimestamp(), ...(x.to.exists() ? {} : { createdAt: serverTimestamp() }),
        }, { merge: true });
        tx.update(x.fromRef, { qty: 0, updatedAt: serverTimestamp() });
      }
      lines.push({ loc: x.loc, batch: lot.batch, expiry: lot.expiry, delta: -q }, { loc: x.loc, batch: nb, expiry: ne, delta: q });
    });
    if (!lines.length) throw new Error("That batch has no stock left. Reload and try again.");
    tx.set(doc(collection(db, "inv_moves")), {
      type: "tracking", productId: product.id, productName: String(pSnap.data().name || product.name),
      unit: String(pSnap.data().stockUnit || product.stockUnit || "item"), lines,
      reason: "Batch details corrected",
      note: `${lot.batch || "-"} (exp ${lot.expiry || "-"}) → ${nb} (exp ${ne}) · totals unchanged`.slice(0, 500),
      ref: "", by, byUid, at: serverTimestamp(),
    });
  });
}

/* ===================== Batches (lots) ===================== */

const slug = (s) => String(s || "").trim().toUpperCase().replace(/[^A-Z0-9-]+/g, "_").slice(0, 40);

// One document per product + storage + batch + expiry (untracked products: one per storage)
// place (Shelf only): a room or machine. The Main shelf keeps the ids it always had.
export function lotId(productId, loc, batch, expiry, place = "") {
  const id = [productId, loc, slug(batch) || "-", KEY_RE.test(expiry || "") ? expiry : "-"].join("__");
  return loc === "shelf" && PLACE_ID_RE.test(place || "") ? `${id}__@${place}` : id;
}

function normaliseLot(d) {
  const x = d.data() || {};
  const loc = String(x.loc || "shelf");
  return {
    id: d.id, productId: String(x.productId || ""), loc,
    place: loc === "shelf" ? String(x.place || placeOfId(d.id)) : "",
    batch: String(x.batch || ""), expiry: String(x.expiry || ""), qty: Number(x.qty) || 0,
  };
}

// Oldest expiry first (no expiry last), then Shelf before JT storage
export const fefo = (a, b) => (a.expiry || "9999").localeCompare(b.expiry || "9999") || a.loc.localeCompare(b.loc);

export async function listAllLots() {
  const snap = await getDocs(collection(db, "inv_lots"));
  return snap.docs.map(normaliseLot).filter((l) => l.qty > 0);
}

/* ===================== Activity ===================== */

export async function listMoves({ productId = "", max = 150 } = {}) {
  const col = collection(db, "inv_moves");
  const snap = await getDocs(productId
    ? query(col, where("productId", "==", productId))
    : query(col, orderBy("at", "desc"), limit(max)));
  const list = snap.docs
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, at: toDate(x.at) }; })
    .sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0));
  // Write-offs that have since been undone are marked, so they show as Undone.
  // One that was edited is marked replaced: its corrected version shows in its place.
  const undone = new Set(list.filter((m) => m.type === "undo").map((m) => String(m.undoOf || "")));
  const edited = new Set(list.filter((m) => m.type === "undo" && m.undoKind === "edit").map((m) => String(m.undoOf || "")));
  return list.map((m) => (undone.has(m.id) ? { ...m, undone: true, ...(edited.has(m.id) ? { replaced: true } : {}) } : m)).slice(0, max);
}

// Every write-off that has been undone (their ids)
export async function undoneWriteoffs() {
  const snap = await getDocs(query(collection(db, "inv_moves"), where("type", "==", "undo")));
  return new Set(snap.docs.map((d) => String(d.data().undoOf || "")).filter(Boolean));
}

// Activity between two dates, optionally only some types (e.g. ["kit-discard", "writeoff"]).
// Asking for write-offs (wastage): ones that were undone are left out.
export async function listMovesBetween(from, to, types = null) {
  const snap = await getDocs(query(collection(db, "inv_moves"), where("at", ">=", from), where("at", "<", to)));
  let list = snap.docs
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at) }; })
    .filter((m) => !types || types.includes(m.type))
    .sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0));
  if (types && types.includes("writeoff")) {
    const undone = await undoneWriteoffs();
    list = list.filter((m) => !(m.type === "writeoff" && undone.has(m.id)));
  }
  return list;
}
/* ===================== Changing stock ===================== */

// ops: [{ loc, batch, expiry, delta }], all applied together.
// type: add | count | move | writeoff (receive and use come in later phases)
// date (write-offs only, YYYY-MM-DD): when it was really written off. Earlier than today: logged as happening that day
// (effectiveDate), and opening counts done since are corrected. Returns { id, backdated }.
export async function applyStock(product, { type, ops, reason = "", note = "", date = "" }, staff) {
  const byUid = uid();
  const today = dayKey();
  // Write-offs and stock added can be dated an earlier day
  const dated = type === "writeoff" || type === "add";
  const when = dated && date ? String(date) : "";
  if (when && (!KEY_RE.test(when) || when > today)) {
    throw new Error(`Choose the date it was ${type === "add" ? "added" : "written off"}. It can't be in the future.`);
  }
  const eff = when && when < today ? when : "";
  const lines = (ops || [])
    .map((o) => ({
      loc: LOCATIONS.some((l) => l.key === o.loc) ? o.loc : "shelf",
      place: o.loc !== "jt" && PLACE_ID_RE.test(o.place || "") ? o.place : "",
      batch: product.tracked ? clip(o.batch, 40) : "",
      expiry: product.tracked && KEY_RE.test(o.expiry || "") ? o.expiry : "",
      delta: Math.round(Number(o.delta)) || 0,
    }))
    .filter((l) => l.delta);
  if (!lines.length) throw new Error("Nothing has changed.");
  if (product.tracked && lines.some((l) => !l.batch || !l.expiry)) {
    throw new Error(`This product needs a ${batchName(product).toLowerCase()} number and an expiry date.`);
  }

  const pRef = doc(db, "inv_products", product.id);
  const refs = lines.map((l) => doc(db, "inv_lots", lotId(product.id, l.loc, l.batch, l.expiry, l.place)));
  const mRef = doc(collection(db, "inv_moves"));

  await runTransaction(db, async (tx) => {
    // All reads first
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const snaps = [];
    for (const r of refs) snaps.push(await tx.get(r));

    // Lines that hit the same batch are combined
    const byLot = new Map();
    lines.forEach((l, i) => {
      const cur = byLot.get(refs[i].id) || { ref: refs[i], snap: snaps[i], line: l, delta: 0 };
      cur.delta += l.delta;
      byLot.set(refs[i].id, cur);
    });

    const s = pSnap.data().stock || {};
    const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
    byLot.forEach(({ ref, snap, line, delta }) => {
      const have = snap.exists() ? Number(snap.data().qty) || 0 : 0;
      const next = have + delta;
      if (next < 0) {
        throw new Error(`Not enough in ${locLabel(line.loc)}${line.batch ? ` (${batchText(product, line.batch)})` : ""}: there ${
          have === 1 ? "is" : "are"} only ${plural(have, product.stockUnit)}.`);
      }
      stock[line.loc] = Math.max(0, stock[line.loc] + delta);
      tx.set(ref, {
        productId: product.id, loc: line.loc, place: line.place, batch: line.batch, expiry: line.expiry, qty: next,
        updatedAt: serverTimestamp(), ...(snap.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
    });

    tx.update(pRef, { stock, stockAt: serverTimestamp() });
    tx.set(mRef, {
      type, productId: product.id, productName: product.name, unit: product.stockUnit,
      lines, reason: clip(reason, 60),
      note: clip([eff && `${type === "add" ? "Added" : "Written off"} ${eff}`, note].filter(Boolean).join(" · "), 500), ref: "",
      ...(eff ? { effectiveDate: eff } : {}),
      by: String((staff && staff.name) || "").slice(0, 120), byUid, at: serverTimestamp(),
    });
  });

  // Written off on an earlier day: opening counts done since then were compared with digital that still had it
  const backdated = eff
    ? await backdateCounts(lines.filter((l) => (type === "add" ? l.delta > 0 : l.delta < 0)).map((l, i) => ({
        saleId: `${mRef.id}:${i}`, productId: product.id, date: eff, loc: l.loc,
        rows: [{ batch: l.batch, expiry: l.expiry, taken: Math.abs(l.delta) }],
      })), staff, { kind: type === "add" ? "added" : "writeoff" })
      .catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; })
    : { lines: 0, closed: 0, skipped: [], failed: 0 };
  return { id: mRef.id, backdated };
}

/* ===================== Order requests ===================== */

export const REQ_STATUS = { open: "Open", ordered: "Ordered", received: "Received", declined: "Declined", cancelled: "Cancelled" };
export const reqNumber = (r) => `R-${String((r && r.id) || "").slice(0, 6).toUpperCase()}`;
export const myUid = () => (auth.currentUser && auth.currentUser.uid) || "";
// Waiting for the order approver (Inventory → Settings). The ordering team can't act on it yet.
export const awaitingApproval = (r) => !!r && r.status === "open" && r.approval === "waiting";

// Low = at or below the reorder level for that storage
export const lowAt = (p, loc) => p.reorder[loc] !== null && p.reorder[loc] !== undefined && p.stock[loc] <= p.reorder[loc];

// Order units to bring a storage up to about twice its reorder level
export function suggestOrder(p, loc) {
  const r = Number(p.reorder[loc]) || 0;
  const need = Math.max(1, Math.max(r * 2, r + 1) - (Number(p.stock[loc]) || 0));
  return Math.max(1, Math.ceil(need / Math.max(1, p.packSize)));
}

function normaliseRequest(d) {
  const x = d.data() || {};
  return {
    id: d.id, ...x,
    // Items typed by hand that were later added to (or found on) the product list: the link is kept in itemLinks,
    // so what was asked for stays as it was typed
    items: (Array.isArray(x.items) ? x.items : []).map((it, i) => {
      const lk = x.itemLinks && typeof x.itemLinks === "object" ? x.itemLinks[i] || x.itemLinks[String(i)] : null;
      if (!it || it.productId || !lk || !lk.productId) return it;
      return { ...it, productId: String(lk.productId), unitKind: lk.unitKind === "stock" ? "stock" : "order",
        unit: String(lk.unit || it.unit || "unit"), askedName: it.name, linked: true };
    }),
    events: Array.isArray(x.events) ? x.events : [],
    poIds: Array.isArray(x.poIds) ? x.poIds : [],
    status: REQ_STATUS[x.status] ? x.status : "open",
    loc: LOCATIONS.some((l) => l.key === x.loc) ? x.loc : "shelf",
    // Older requests have no approval field: they count as approved
    approval: ["waiting", "cancelled"].includes(x.approval) ? x.approval : "approved",
    approvedAt: toDate(x.approvedAt),
    createdAt: toDate(x.createdAt),
    handledAt: toDate(x.handledAt),
  };
}

export async function createRequest({ items, loc, urgency, note }, staff) {
  const clean = (Array.isArray(items) ? items : []).map((it) => ({
    productId: clip(it.productId, 60),
    name: clip(it.name, 150),
    supplierId: clip(it.supplierId, 60),
    qty: Math.min(999, Math.max(1, parseInt(it.qty, 10) || 1)),
    unitKind: it.unitKind === "stock" ? "stock" : "order",
    unit: clip(it.unit, 30) || "unit",
    stockQty: Math.max(0, parseInt(it.stockQty, 10) || 0),
  })).filter((it) => it.name).slice(0, 30);
  if (!clean.length) throw new Error("Add at least one item.");
  const by = String((staff && staff.name) || "").slice(0, 120);
  const ref = await addDoc(collection(db, "inv_requests"), {
    items: clean,
    loc: LOCATIONS.some((l) => l.key === loc) ? loc : "shelf",
    urgency: urgency === "urgent" ? "urgent" : "normal",
    note: clip(note, 1000),
    status: "open",
    approval: "waiting",
    requestedBy: by,
    requestedByUid: uid(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    events: [{ at: new Date().toISOString(), by, action: "Requested", note: "" }],
  });
  return ref.id;
}

// mine: only this person's requests. Otherwise the most recent requests from everyone.
export async function listRequests({ mine = false, max = 300 } = {}) {
  const col = collection(db, "inv_requests");
  const snap = await getDocs(mine
    ? query(col, where("requestedByUid", "==", uid()))
    : query(col, orderBy("createdAt", "desc"), limit(max)));
  return snap.docs.map(normaliseRequest)
    .sort((a, b) => (b.createdAt ? b.createdAt.getTime() : 0) - (a.createdAt ? a.createdAt.getTime() : 0));
}

// The ordering team: "ordered" or "declined"
export async function setRequestStatus(id, status, note, staff) {
  if (!["ordered", "declined"].includes(status)) throw new Error("Unknown status.");
  const by = String((staff && staff.name) || "").slice(0, 120);
  await updateDoc(doc(db, "inv_requests", id), {
    status, response: clip(note, 1000),
    handledBy: by, handledByUid: uid(), handledAt: serverTimestamp(), updatedAt: serverTimestamp(),
    events: arrayUnion({ at: new Date().toISOString(), by, action: REQ_STATUS[status], note: clip(note, 1000) }),
  });
}

// The person who asked, while it's still open
export async function cancelRequest(id, staff) {
  const by = String((staff && staff.name) || "").slice(0, 120);
  await updateDoc(doc(db, "inv_requests", id), {
    status: "cancelled", updatedAt: serverTimestamp(),
    events: arrayUnion({ at: new Date().toISOString(), by, action: "Cancelled", note: "" }),
  });
}

// The ordering team (or the approver): a request that shouldn't be there any more, open or ordered, approved or not.
// It's kept, marked Deleted with the reason, and leaves every list. Purchase orders it's on aren't changed.
export async function deleteRequest(id, reason, staff) {
  const why = clip(reason, 300);
  if (why.length < 3) throw new Error("Choose why it's being deleted.");
  const by = who(staff);
  const ref = doc(db, "inv_requests", id);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error("This request no longer exists.");
    const x = s.data();
    if (x.deleted === true) throw new Error("This request has already been deleted. Reload to see it.");
    const status = REQ_STATUS[x.status] ? x.status : "open";
    if (!["open", "ordered"].includes(status)) {
      throw new Error(`This request is ${REQ_STATUS[status].toLowerCase()}, so there's nothing to delete.`);
    }
    tx.update(ref, {
      status: "cancelled", deleted: true, deleteReason: why, deletedBy: by, deletedByUid: uid(), deletedAt: serverTimestamp(),
      ...(x.approval === "waiting" ? { approval: "cancelled" } : {}),
      updatedAt: serverTimestamp(),
      events: arrayUnion({ at: new Date().toISOString(), by, action: "Deleted", note: why }),
    });
  });
}

// An item typed on an order request ("not on the product list"), linked to a product once it's been added or found.
// unitKind: what the amount asked for means now ("order": boxes, "stock": single items).
export async function linkRequestItem(request, index, product, { unitKind = "order" } = {}, staff) {
  const i = parseInt(index, 10);
  const it = request && request.items[i];
  if (!it) throw new Error("This item isn't on the request any more. Reload and try again.");
  if (it.productId && !it.linked) throw new Error("This item is already a product on the list.");
  if (awaitingApproval(request)) throw new Error("This request is waiting for approval.");
  if (request.status !== "open") throw new Error("This request isn't open any more.");
  const kind = unitKind === "stock" ? "stock" : "order";
  const by = who(staff);
  const at = new Date().toISOString();
  await updateDoc(doc(db, "inv_requests", request.id), {
    [`itemLinks.${i}`]: { productId: product.id, unitKind: kind, unit: kind === "stock" ? product.stockUnit : product.orderUnit,
      by, byUid: uid(), at },
    updatedAt: serverTimestamp(),
    events: arrayUnion({ at, by, action: "Item linked to the product list",
      note: `${it.askedName || it.name} → ${product.name}`.slice(0, 300) }),
  });
}
// Who is emailed about new requests, and who approves them
export async function getRequestSettings() {
  const snap = await getDoc(doc(db, "inv_settings", "requests"));
  const d = snap.exists() ? snap.data() : {};
  return {
    notifyIds: Array.isArray(d.notifyIds) ? d.notifyIds.map(String) : [],
    urgentOnly: d.urgentOnly === true,
    approverId: String(d.approverId || ""),
    approverName: String(d.approverName || ""),
  };
}
// Only the fields given are changed; everything else in the settings stays
export async function saveRequestSettings({ notifyIds, urgentOnly, approverId, approverName }, staff) {
  await setDoc(doc(db, "inv_settings", "requests"), {
    ...(Array.isArray(notifyIds) ? { notifyIds: notifyIds.map(String).slice(0, 30) } : {}),
    ...(typeof urgentOnly === "boolean" ? { urgentOnly } : {}),
    ...(approverId !== undefined ? { approverId: clip(approverId, 128), approverName: clip(approverName, 120) } : {}),
    ...stamp(staff),
  }, { merge: true });
}

/* ===================== Purchase orders ===================== */
export const PO_MAX_QTY = 999999;   // most of one item on a purchase order (in the supplier's order units)
// Sent and part received use the delivery wording shown everywhere else (Pending delivery, Purchase orders)
export const PO_STATUS = { draft: "Draft", sent: "Waiting for delivery", part: "Partially received", received: "Received", cancelled: "Cancelled" };
const PO_LIVE = ["sent", "part", "received"];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function supplierSnapshot(s = {}) {
  return {
    name: clip(s.name, 120), contactName: clip(s.contactName, 120), email: clip(s.email, 254), ccEmail: clip(s.ccEmail, 254),
    phone: clip(s.phone, 40), accountNo: clip(s.accountNo, 60), address: clip(s.address, 300),
  };
}

// One line on a PO. qty is in the supplier's order units. sources = the request items it covers.
export function cleanPoLine(l = {}) {
  return {
    key: clip(l.key, 40) || Math.random().toString(36).slice(2, 10),
    productId: clip(l.productId, 60),
    name: clip(l.name, 150),
    supplierCode: clip(l.supplierCode, 60),
    qty: Math.min(PO_MAX_QTY, Math.max(1, parseInt(l.qty, 10) || 1)),
    orderUnit: clip(l.orderUnit, 30) || "unit",
    packSize: Math.max(1, parseInt(l.packSize, 10) || 1),
    stockUnit: clip(l.stockUnit, 30) || "unit",
    dosePer: dosePerOf(l.dosePer),
    doseUnit: dosePerOf(l.dosePer) ? (clip(l.doseUnit, 20) || "units") : "",
    unitCost: moneyOrNull(l.unitCost),
    loc: LOCATIONS.some((x) => x.key === l.loc) ? l.loc : "shelf",
    received: Math.max(0, parseInt(l.received, 10) || 0),
    sources: (Array.isArray(l.sources) ? l.sources : [])
      .map((s) => ({ r: clip(s && s.r, 40), i: Math.max(0, parseInt(s && s.i, 10) || 0) }))
      .filter((s) => s.r).slice(0, 30),
  };
}

// A PO line for a product, using the chosen supplier's code, price and pack (the main supplier's if none is given)
export function lineFromProduct(p, qty, loc, sources = [], supplierId = "") {
  const t = supplierTerms(p, supplierId || p.supplierId) || {};
  return cleanPoLine({
    productId: p.id, name: p.name, supplierCode: t.supplierCode ?? p.supplierCode, qty,
    orderUnit: t.orderUnit || p.orderUnit, packSize: t.packSize || p.packSize, stockUnit: p.stockUnit,
    dosePer: p.dosePer, doseUnit: p.doseUnit, unitCost: t.cost !== undefined ? t.cost : p.cost, loc, sources,
  });
}

export function poTotals(po) {
  const lines = (po && po.lines) || [];
  const subtotal = round2(lines.reduce((s, l) => s + (l.unitCost || 0) * (l.qty || 0), 0));
  const gst = po && po.gst ? round2(subtotal * 0.1) : 0;
  return { subtotal, gst, total: round2(subtotal + gst), missing: lines.some((l) => l.unitCost === null || l.unitCost === undefined) };
}

function normalisePo(d) {
  const x = d.data() || {};
  return {
    id: d.id,
    number: String(x.number || ""),
    supplierId: String(x.supplierId || ""),
    supplier: supplierSnapshot(x.supplier || {}),
    status: PO_STATUS[x.status] ? x.status : "draft",
    lines: (Array.isArray(x.lines) ? x.lines : []).map(cleanPoLine),
    requestIds: Array.isArray(x.requestIds) ? x.requestIds : [],
    expectedDate: String(x.expectedDate || ""),
    notesToSupplier: String(x.notesToSupplier || ""),
    internalNote: String(x.internalNote || ""),
    gst: x.gst === true,
    createdBy: String(x.createdBy || ""),
    sentBy: String(x.sentBy || ""),
    sentVia: String(x.sentVia || ""),
    sentTo: String(x.sentTo || ""),
    cancelReason: String(x.cancelReason || ""),
    events: Array.isArray(x.events) ? x.events : [],
    createdAt: toDate(x.createdAt),
    sentAt: toDate(x.sentAt),
    updatedAt: toDate(x.updatedAt),
    // The date the order was placed (can be backdated). Older orders: the day they were created.
    orderDate: KEY_RE.test(x.orderDate || "") ? x.orderDate : (toDate(x.createdAt) ? dayKey(toDate(x.createdAt)) : ""),
    backdated: x.backdated === true,
    sentDate: KEY_RE.test(x.sentDate || "") ? x.sentDate : "",   // set when "Mark as sent" was backdated
    historical: x.historical === true,   // received before the portal: recorded only, stock never changed
    receivedDate: KEY_RE.test(x.receivedDate || "") ? x.receivedDate : "",
    extras: Array.isArray(x.extras) ? x.extras : [],   // came in a delivery but weren't ordered
  };
}

export async function listPos() {
  const snap = await getDocs(collection(db, "inv_pos"));
  return snap.docs.map(normalisePo)
    .sort((a, b) => (b.orderDate || "").localeCompare(a.orderDate || "")
      || (b.createdAt ? b.createdAt.getTime() : 0) - (a.createdAt ? a.createdAt.getTime() : 0));
}
export async function getPo(id) {
  const snap = await getDoc(doc(db, "inv_pos", id));
  return snap.exists() ? normalisePo(snap) : null;
}

// The PO (not cancelled; optionally only certain statuses) that covers one item of a request
export function itemOnPo(requestId, index, pos, statuses = null) {
  return (pos || []).find((po) => po.status !== "cancelled" && (!statuses || statuses.includes(po.status))
    && po.lines.some((l) => l.sources.some((s) => s.r === requestId && s.i === index))) || null;
}
// Every item of the request is on a sent (or received) PO
export const requestFullyOrdered = (r, pos) => r.items.length > 0 && r.items.every((_, i) => !!itemOnPo(r.id, i, pos, PO_LIVE));

// "PO-DHL-10142026": the supplier's first 3 letters + the date created (MMDDYYYY)
export function poNumberBase(supplierName, d = new Date()) {
  const code = (String(supplierName || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "SUP").padEnd(3, "X");
  const p2 = (n) => String(n).padStart(2, "0");
  return `PO-${code}-${p2(d.getMonth() + 1)}${p2(d.getDate())}${d.getFullYear()}`;
}
// The next free number for a base: the first is the base itself, then -2, -3…
function nextPoNumber(countersSnap, base) {
  const seq = countersSnap.exists() && countersSnap.data().poSeq ? Number(countersSnap.data().poSeq[base]) || 0 : 0;
  const n = seq + 1;
  return { n, number: n > 1 ? `${base}-${n}` : base };
}

// A new draft PO with the next number. The requests it covers are linked to it.
// orderDate (YYYY-MM-DD, optional): when the order was placed, for orders brought over from the old app.
// Today or earlier; the number is built from it. createdAt always stays the real moment it was entered.
export async function createPo({ supplier, lines = [], orderDate = "" }, staff) {
  if (!supplier || !supplier.id) throw new Error("Choose a supplier.");
  const today = dayKey();
  const dated = orderDate ? String(orderDate) : today;
  if (!KEY_RE.test(dated)) throw new Error("Check the order date.");
  if (dated > today) throw new Error("The order date can't be in the future.");
  const backdated = dated < today;
  const clean = lines.map(cleanPoLine);
  const requestIds = [...new Set(clean.flatMap((l) => l.sources.map((s) => s.r)))].slice(0, 50);
  const by = String((staff && staff.name) || "").slice(0, 120);
  const byUid = uid();
  const at = new Date().toISOString();
  const cRef = doc(db, "inv_settings", "counters");
  const poRef = doc(collection(db, "inv_pos"));
  await runTransaction(db, async (tx) => {
    const c = await tx.get(cRef);
    for (const rid of requestIds) {
      const r = await tx.get(doc(db, "inv_requests", rid));
      if (r.exists() && r.data().approval === "waiting") {
        throw new Error(`${reqNumber({ id: rid })} is waiting for approval, so it can't go on a purchase order yet.`);
      }
    }
    const base = poNumberBase(supplier.name, keyDate(dated));
    const { n, number } = nextPoNumber(c, base);
    tx.set(cRef, { poSeq: { [base]: n } }, { merge: true });
    tx.set(poRef, {
      number, supplierId: supplier.id, supplier: supplierSnapshot(supplier), status: "draft",
      lines: clean, requestIds, expectedDate: "", notesToSupplier: "", internalNote: "", gst: false,
      total: poTotals({ lines: clean }).total, orderDate: dated, backdated,
      createdBy: by, createdByUid: byUid, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: by,
      events: [{ at, by, action: "Created", note: [
        backdated ? `Dated ${dated} (entered ${today})` : "",
        requestIds.length ? `From ${requestIds.length} request${requestIds.length === 1 ? "" : "s"}` : "",
      ].filter(Boolean).join(" · ") }],
    });
    requestIds.forEach((rid) => tx.update(doc(db, "inv_requests", rid), {
      poIds: arrayUnion(poRef.id), poNumbers: arrayUnion(number), updatedAt: serverTimestamp(),
      events: arrayUnion({ at, by, action: "Added to purchase order", note: number }),
    }));
  });
  return poRef.id;
}

// A draft's editable parts (empty rows are dropped). po.orderDate (optional) changes the order date;
// call renumberPo afterwards so the number follows it.
export async function savePo(id, po, staff) {
  const lines = (po.lines || []).filter((l) => l.productId || String(l.name || "").trim()).map(cleanPoLine);
  const data = {
    supplierId: clip(po.supplierId, 60),
    supplier: supplierSnapshot(po.supplier || {}),
    lines,
    expectedDate: KEY_RE.test(po.expectedDate || "") ? po.expectedDate : "",
    notesToSupplier: clip(po.notesToSupplier, 2000),
    internalNote: clip(po.internalNote, 1000),
    gst: po.gst === true,
    total: poTotals({ lines, gst: po.gst === true }).total,
    ...stamp(staff),
  };
  if (po.orderDate !== undefined && po.orderDate !== "") {
    const today = dayKey();
    if (!KEY_RE.test(po.orderDate) || po.orderDate > today) throw new Error("Check the order date: it can't be in the future.");
    // Backdated = earlier than the day it was entered (not just "before today")
    const made = po.createdAt instanceof Date && !isNaN(po.createdAt) ? dayKey(po.createdAt) : today;
    data.orderDate = po.orderDate;
    data.backdated = po.orderDate < made;
  }
  await updateDoc(doc(db, "inv_pos", id), data);
}

// A draft whose supplier changed gets a number for the new supplier (same creation date).
// Sent orders never change number. The requests on it are updated too. Returns the number.
export async function renumberPo(id, staff) {
  const pRef = doc(db, "inv_pos", id);
  const cRef = doc(db, "inv_settings", "counters");
  const by = who(staff);
  let number = "";
  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const s = await tx.get(pRef);
    if (!s.exists()) throw new Error("This purchase order no longer exists.");
    const po = normalisePo(s);
    number = po.number;
    if (po.status !== "draft") return;
    const base = poNumberBase(po.supplier.name, po.orderDate ? keyDate(po.orderDate) : (po.createdAt || new Date()));
    if (po.number === base || po.number.startsWith(`${base}-`)) return;   // already right
    const c = await tx.get(cRef);
    const reqSnaps = [];
    for (const rid of po.requestIds) reqSnaps.push(await tx.get(doc(db, "inv_requests", rid)));

    // ---- Writes ----
    const next = nextPoNumber(c, base);
    const old = po.number;
    number = next.number;
    tx.set(cRef, { poSeq: { [base]: next.n } }, { merge: true });
    tx.update(pRef, {
      number, updatedAt: serverTimestamp(), updatedBy: by,
      events: arrayUnion({ at: new Date().toISOString(), by, action: "Renumbered", note: `${old} → ${number} (supplier or date changed)` }),
    });
    reqSnaps.forEach((r) => {
      if (!r.exists()) return;
      const list = Array.isArray(r.data().poNumbers) ? r.data().poNumbers : [];
      tx.update(r.ref, { poNumbers: list.map((x) => (x === old ? number : x)), updatedAt: serverTimestamp() });
    });
  });
  return number;
}

// Ordered another way (phone, website). Returns the request ids that became "Ordered".
// sentDate (YYYY-MM-DD, optional): when it was really sent, for orders brought over from the old app
export async function markPoSent(po, { via = "", note = "", sentDate = "" }, staff) {
  const by = String((staff && staff.name) || "").slice(0, 120);
  const at = new Date().toISOString();
  const today = dayKey();
  if (sentDate && (!KEY_RE.test(sentDate) || sentDate > today)) throw new Error("Check the date it was sent: it can't be in the future.");
  if (sentDate && po.orderDate && sentDate < po.orderDate) throw new Error("It can't have been sent before its order date.");
  const earlier = !!sentDate && sentDate < today;
  const all = (await listPos()).map((x) => (x.id === po.id ? { ...x, status: "sent" } : x));
  const reqSnaps = await Promise.all(po.requestIds.map((rid) => getDoc(doc(db, "inv_requests", rid))));
  const batch = writeBatch(db);
  batch.update(doc(db, "inv_pos", po.id), {
    status: "sent", sentBy: by, sentVia: clip(via, 40), updatedAt: serverTimestamp(), updatedBy: by,
    // Midday that day, so the date never shifts with time zones
    sentAt: earlier ? Timestamp.fromDate(new Date(`${sentDate}T12:00:00`)) : serverTimestamp(),
    sentDate: earlier ? sentDate : "",
    events: arrayUnion({ at, by, action: "Marked as sent", note: [
      earlier ? `Sent ${sentDate} (recorded ${today})` : "", via, note,
    ].filter(Boolean).join(" · ").slice(0, 300) }),
  });
  const done = [];
  reqSnaps.forEach((s) => {
    if (!s.exists()) return;
    const r = normaliseRequest(s);
    if (r.status !== "open" || !requestFullyOrdered(r, all)) return;
    batch.update(s.ref, {
      status: "ordered", response: `On purchase order ${po.number}`, handledBy: by, handledByUid: uid(),
      handledAt: serverTimestamp(), updatedAt: serverTimestamp(),
      events: arrayUnion({ at, by, action: "Ordered", note: `Purchase order ${po.number}` }),
    });
    done.push(r.id);
  });
  await batch.commit();
  return done;
}

// Changing an order after it was sent (wrong item or quantity). One transaction: the order, its history and its requests.
// Lines with stock received can't be removed, go below what arrived, or change product / pack.
// "received" always comes from the order itself, never from the browser. The number and supplier never change.
export async function amendPo(poId, { lines, expectedDate, notesToSupplier, internalNote, gst, reason }, staff) {
  const why = clip(reason, 300);
  if (!why) throw new Error("Add a reason for the change, e.g. Wrong quantity entered.");
  const by = who(staff);
  const poRef = doc(db, "inv_pos", poId);
  let result = null;

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const s = await tx.get(poRef);
    if (!s.exists()) throw new Error("This purchase order no longer exists.");
    const po = normalisePo(s);
    if (!["sent", "part"].includes(po.status)) {
      throw new Error(`This order is ${PO_STATUS[po.status].toLowerCase()}, so it can't be changed here.`);
    }
    if (po.historical) throw new Error("This order was recorded from before the portal, so it can't be changed.");
    const reqSnaps = [];
    for (const rid of po.requestIds) reqSnaps.push(await tx.get(doc(db, "inv_requests", rid)));

    // ---- Check the new lines against the order ----
    const next = (Array.isArray(lines) ? lines : [])
      .filter((l) => l.productId || String(l.name || "").trim()).map(cleanPoLine);
    if (!next.length) throw new Error("An order needs at least one item. To call it off, cancel the order instead.");
    const keys = new Set();
    next.forEach((l) => { while (keys.has(l.key)) l.key = Math.random().toString(36).slice(2, 10); keys.add(l.key); });
    const oldBy = new Map(po.lines.map((l) => [l.key, l]));
    const amt = (l, n) => plural(n, l.orderUnit);

    po.lines.forEach((o) => {
      if (o.received > 0 && !keys.has(o.key)) {
        throw new Error(`${o.name}: ${amt(o, o.received)} already arrived, so it can't be removed.`);
      }
    });
    next.forEach((l) => {
      const o = oldBy.get(l.key);
      l.received = o ? o.received : 0;
      if (!o || !o.received) return;
      if (l.qty < o.received) throw new Error(`${o.name}: ${amt(o, o.received)} already arrived, so it can't be less than that.`);
      if (l.productId !== o.productId || l.packSize !== o.packSize) {
        throw new Error(`${o.name}: some has already arrived, so its product and pack can't change. Change the quantity, or add a new line.`);
      }
    });

    // ---- What changed (for the history) ----
    const money = (n) => (n === null || n === undefined ? "no price" : `$${Number(n).toFixed(2)}`);
    const changes = [];
    po.lines.forEach((o) => {
      const l = next.find((x) => x.key === o.key);
      if (!l) { changes.push(`Removed ${o.name} (${amt(o, o.qty)})`); return; }
      if (l.productId !== o.productId || l.name !== o.name) changes.push(`${o.name} → ${l.name}`);
      if (l.qty !== o.qty) changes.push(`${l.name}: ${o.qty} → ${l.qty}`);
      if ((l.unitCost ?? null) !== (o.unitCost ?? null)) changes.push(`${l.name}: ${money(o.unitCost)} → ${money(l.unitCost)}`);
      if (l.loc !== o.loc) changes.push(`${l.name}: for ${locLabel(o.loc)} → ${locLabel(l.loc)}`);
    });
    next.forEach((l) => { if (!oldBy.has(l.key)) changes.push(`Added ${l.name} (${amt(l, l.qty)})`); });
    const exp = KEY_RE.test(expectedDate || "") ? expectedDate : "";
    const nts = clip(notesToSupplier, 2000), inn = clip(internalNote, 1000), g = gst === true;
    if (exp !== po.expectedDate) changes.push(`Needed by: ${po.expectedDate || "none"} → ${exp || "none"}`);
    if (nts !== po.notesToSupplier) changes.push("Notes to supplier changed");
    if (inn !== po.internalNote) changes.push("Internal note changed");
    if (g !== po.gst) changes.push(g ? "GST added" : "GST removed");
    if (!changes.length) throw new Error("Nothing has changed.");

    // ---- Requests: items taken off this order ----
    const had = new Set(po.lines.flatMap((l) => l.sources.map((x) => `${x.r}:${x.i}`)));
    const has = new Set(next.flatMap((l) => l.sources.map((x) => `${x.r}:${x.i}`)));
    const lost = new Set([...had].filter((k) => !has.has(k)).map((k) => k.split(":")[0]));
    const stillIds = [...new Set(next.flatMap((l) => l.sources.map((x) => x.r)))];

    const allIn = next.every((l) => l.received >= l.qty);
    const status = allIn ? "received" : po.status;
    const at = new Date().toISOString();

    // ---- Writes ----
    tx.update(poRef, {
      lines: next, status, requestIds: stillIds, expectedDate: exp, notesToSupplier: nts, internalNote: inn, gst: g,
      total: poTotals({ lines: next, gst: g }).total,
      ...(status === "received" ? { receivedAt: serverTimestamp() } : {}),
      amendedAt: serverTimestamp(), amendedBy: by, amendCount: (Number(s.data().amendCount) || 0) + 1,
      updatedAt: serverTimestamp(), updatedBy: by,
      events: arrayUnion({ at, by, action: status === "received" ? "Changed (now fully received)" : "Changed after sending",
        note: `${why} · ${changes.join(" · ")}`.slice(0, 300) }),
    });

    const reopened = [];
    reqSnaps.forEach((r) => {
      if (!r.exists() || !lost.has(r.id)) return;
      const gone = !stillIds.includes(r.id);
      const back = r.data().status === "ordered";
      if (back) reopened.push(r.id);
      tx.update(r.ref, {
        ...(gone ? { poIds: arrayRemove(poId), poNumbers: arrayRemove(po.number) } : {}),
        ...(back ? { status: "open", response: "" } : {}),
        updatedAt: serverTimestamp(),
        events: arrayUnion({ at, by, action: back ? "Back to open: taken off the purchase order" : "Item taken off the purchase order",
          note: `${po.number} · ${why}`.slice(0, 300) }),
      });
    });

    result = { status, changes, number: po.number, requestIds: stillIds, reopened };
  });
  return result;
}

/* ---------- Scanned dockets linked to an order ---------- */
// Dockets still linked to an order (not yet received). Done after the order's own change, so a docket
// can never stop an order being cancelled or recorded. Returns how many were changed.
async function linkedDocketRefs(poId) {
  const snap = await getDocs(query(collection(db, "scans"), where("poId", "==", poId)));
  return snap.docs.filter((d) => d.data().kind === "docket" && d.data().status === "linked").map((d) => d.ref);
}
async function unlinkPoDockets(po, by) {
  const refs = await linkedDocketRefs(po.id);
  const res = await Promise.allSettled(refs.map((r) => updateDoc(r, {
    status: "unlinked", poId: "", poNumber: "", updatedAt: serverTimestamp(),
    events: arrayUnion({ at: new Date().toISOString(), by, action: "Unlinked: order cancelled", note: po.number }),
  })));
  res.forEach((x) => { if (x.status === "rejected") console.warn("Docket not unlinked:", x.reason); });
  return res.filter((x) => x.status === "fulfilled").length;
}
async function receivePoDockets(poId, receiptId) {
  const refs = await linkedDocketRefs(poId);
  const res = await Promise.allSettled(refs.map((r) => updateDoc(r, {
    status: "received", receiptId, linkedAt: serverTimestamp(),
  })));
  res.forEach((x) => { if (x.status === "rejected") console.warn("Docket not marked received:", x.reason); });
  return res.filter((x) => x.status === "fulfilled").length;
}

// Cancel a draft, or a sent order where nothing has arrived. Its requests go back to Open.
// Returns { dockets }: how many linked scanned dockets went back to waiting.
export async function cancelPo(po, reason, staff) {
  if (po.lines.some((l) => l.received > 0)) throw new Error("Stock has already been received on this order, so it can't be cancelled.");
  const by = String((staff && staff.name) || "").slice(0, 120);
  const at = new Date().toISOString();
  const reqSnaps = await Promise.all(po.requestIds.map((rid) => getDoc(doc(db, "inv_requests", rid))));
  const batch = writeBatch(db);
  batch.update(doc(db, "inv_pos", po.id), {
    status: "cancelled", cancelReason: clip(reason, 500), updatedAt: serverTimestamp(), updatedBy: by,
    events: arrayUnion({ at, by, action: "Cancelled", note: clip(reason, 300) }),
  });
  reqSnaps.forEach((s) => {
    if (!s.exists()) return;
    const was = s.data().status;
    batch.update(s.ref, {
      poIds: arrayRemove(po.id), poNumbers: arrayRemove(po.number), updatedAt: serverTimestamp(),
      ...(was === "ordered" ? { status: "open", response: "" } : {}),
      events: arrayUnion({ at, by, action: "Purchase order cancelled", note: po.number }),
    });
  });
  await batch.commit();
  const dockets = await unlinkPoDockets(po, by).catch((err) => { console.warn("Dockets not checked:", err); return 0; });
  return { dockets };
}

// Admin: an order sent and received before the portal, recorded for history only.
// Every line is marked fully received. No stock, activity log or notifications: the stock is already in the counts.
// Drafts need the date they were sent; sent orders keep theirs. Returns { number, requestIds }.
export async function recordPastReceipt(poId, { sentDate = "", receivedDate, receivedBy = "", docketNo = "", note = "" }, staff) {
  const today = dayKey();
  if (!KEY_RE.test(receivedDate || "") || receivedDate > today) throw new Error("Check the date it was received: it can't be in the future.");
  const by = who(staff);
  const byUid = uid();
  const poRef = doc(db, "inv_pos", poId);
  const recRef = doc(collection(db, "inv_receipts"));
  const noon = (k) => Timestamp.fromDate(new Date(`${k}T12:00:00`));   // midday, so the date never shifts with time zones
  let result = null;

  await runTransaction(db, async (tx) => {
    const s = await tx.get(poRef);
    if (!s.exists()) throw new Error("This purchase order no longer exists.");
    const po = normalisePo(s);
    const draft = po.status === "draft";
    if (!draft && po.status !== "sent") throw new Error(`This order is ${PO_STATUS[po.status].toLowerCase()}, so it can't be recorded this way.`);
    if (po.lines.some((l) => l.received > 0)) throw new Error("Stock has already been received on this order. Use Receive stock instead.");
    if (!po.lines.length) throw new Error("Add the items first.");

    const sent = draft ? sentDate : (po.sentDate || (po.sentAt ? dayKey(po.sentAt) : ""));
    if (draft) {
      if (!KEY_RE.test(sent || "") || sent > today) throw new Error("Check the date it was sent.");
      if (po.orderDate && sent < po.orderDate) throw new Error("It can't have been sent before its order date.");
    }
    if (receivedDate < (sent || po.orderDate || "")) throw new Error("It can't have been received before it was sent.");

    const at = new Date().toISOString();
    const lines = po.lines.map((l) => ({ ...l, received: l.qty }));
    tx.update(poRef, {
      lines, status: "received", historical: true, receivedDate,
      receivedAt: noon(receivedDate), lastReceivedAt: noon(receivedDate), receiptIds: arrayUnion(recRef.id),
      ...(draft ? { sentAt: noon(sent), sentDate: sent, sentBy: by, sentVia: "Before the portal" } : {}),
      updatedAt: serverTimestamp(), updatedBy: by,
      events: arrayUnion({ at, by, action: "Recorded as received before the portal", note: [
        draft ? `Sent ${sent}` : "", `Received ${receivedDate}`, clip(receivedBy, 120) && `by ${clip(receivedBy, 120)}`,
        clip(docketNo, 60) && `Docket ${clip(docketNo, 60)}`, "Stock not changed",
      ].filter(Boolean).join(" · ").slice(0, 300) }),
    });
    tx.set(recRef, {
      poId, poNumber: po.number, supplierId: po.supplierId, supplierName: po.supplier.name,
      docketNo: clip(docketNo, 60), note: clip(note, 1000), docket: null, closed: false, historical: true,
      scanId: "", receivedBy: clip(receivedBy, 120), receivedByUid: "", receivedAt: `${receivedDate}T12:00:00`,
      lines: po.lines.map((l) => ({
        key: l.key, productId: l.productId, name: l.name, arrived: l.qty,
        orderUnit: l.orderUnit, packSize: l.packSize, stockUnit: l.stockUnit, splits: [],
      })),
      by, byUid, at: serverTimestamp(),
    });
    result = { number: po.number, requestIds: po.requestIds, receiptId: recRef.id };
  });
  // Its linked scanned docket belongs to this delivery
  result.dockets = await receivePoDockets(poId, recRef.id).catch((err) => { console.warn("Dockets not checked:", err); return 0; });
  return result;
}

// Admin: an order recorded as "received before the portal" that actually arrived after the portal started.
// It goes back to Waiting for delivery (nothing received yet), so it can be received properly, dated the day it arrived.
// The earlier record stays in its history. Stock isn't changed here.
export async function undoPastReceipt(poId, reason, staff) {
  const why = clip(reason, 300);
  if (why.length < 3) throw new Error("Add a reason, e.g. It arrived after the portal started.");
  const by = who(staff);
  const ref = doc(db, "inv_pos", poId);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error("This purchase order no longer exists.");
    const po = normalisePo(s);
    if (!po.historical) throw new Error("This order wasn't recorded as received before the portal. Reload to see it.");
    tx.update(ref, {
      lines: po.lines.map((l) => ({ ...l, received: 0 })), status: "sent", historical: false, receivedDate: "",
      receivedAt: null, lastReceivedAt: null, updatedAt: serverTimestamp(), updatedBy: by,
      events: arrayUnion({ at: new Date().toISOString(), by, action: "“Received before the portal” undone",
        note: `${why} · Back to waiting for delivery, to be received with the date it arrived`.slice(0, 300) }),
    });
  });
}

/* ===================== Receiving deliveries ===================== */

// Shrink a photo before upload (iPad photos are 3–5 MB). PDFs, and anything the browser can't decode, go up as they are.
async function shrinkImage(file, max = 2000, quality = 0.82) {
  if (!/^image\//.test(file.type)) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b || file), "image/jpeg", quality));
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function uploadDocket(poId, file) {
  if (!file) return null;
  if (file.size > 25 * 1024 * 1024) throw new Error("That file is too big. Take a photo instead.");
  const blob = await shrinkImage(file);
  const type = blob.type || file.type || "image/jpeg";
  const isPdf = type === "application/pdf";
  const ext = isPdf ? "pdf" : type === "image/png" ? "png" : "jpg";
  const path = `inv_dockets/${poId}/${Date.now()}.${ext}`;
  const r = sRef(getStorage(), path);
  await uploadBytes(r, blob, { contentType: type });
  return { path, url: await getDownloadURL(r), type: isPdf ? "pdf" : "image" };
}

export async function listReceipts(poId) {
  const snap = await getDocs(query(collection(db, "inv_receipts"), where("poId", "==", poId)));
  return snap.docs
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, at: toDate(x.at) }; })
    .sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0));
}

// receipt = { docketNo, note, docket: {path,url,type} | null, close,
//   lines: [{ key, arrived (supplier's order units), splits: [{ loc, batch, expiry, qty (stock units) }] }],
//   extras: [{ productId, qty (stock units), text, splits }] }   ← on the docket but not on the order
// One transaction: batches, product totals, activity log, PO lines + status, and the delivery record.
export async function receivePo(poId, receipt, staff) {
  const byUid = uid();
  const by = String((staff && staff.name) || "").slice(0, 120);
  const at = new Date().toISOString();
  const poRef = doc(db, "inv_pos", poId);
  const recRef = doc(collection(db, "inv_receipts"));
  const docketNo = clip(receipt.docketNo, 60);
  // Received on an earlier day (a delivery entered late): dated that day, and opening counts done since are corrected
  const today = dayKey();
  const recDay = KEY_RE.test(receipt.receivedDate || "") ? receipt.receivedDate : today;
  if (recDay > today) throw new Error("The date received can't be in the future.");
  const late = recDay < today ? recDay : "";
  const docket = receipt.docket && receipt.docket.url
    ? { path: clip(receipt.docket.path, 300), url: String(receipt.docket.url).slice(0, 2000), type: receipt.docket.type === "pdf" ? "pdf" : "image" }
    : null;
  const cleanSplits = (list, fallback) => (Array.isArray(list) ? list : [])
    .map((s) => ({
      loc: LOCATIONS.some((x) => x.key === s.loc) ? s.loc : fallback,
      place: s.loc === "shelf" && PLACE_ID_RE.test(s.place || "") ? s.place : "",
      batch: clip(s.batch, 40),
      expiry: KEY_RE.test(s.expiry || "") ? s.expiry : "",
      qty: Math.max(0, parseInt(s.qty, 10) || 0),
    }))
    .filter((s) => s.qty);
  // A batch read or typed differently ("AB 123" / "ab123") goes into the batch already saved, not a new one
  const knownBatch = new Map();   // productId → Map(batch without spaces or capitals → batch as saved)
  try {
    const pre = await getDoc(poRef);
    const ids = new Set([
      ...((pre.exists() && Array.isArray(pre.data().lines)) ? pre.data().lines : []).map((l) => String(l.productId || "")),
      ...(Array.isArray(receipt.extras) ? receipt.extras : []).map((x) => clip(x.productId, 60)),
    ].filter(Boolean));
    await Promise.all([...ids].map(async (pid) => {
      const snap = await getDocs(query(collection(db, "inv_lots"), where("productId", "==", pid)));
      const m = new Map();
      snap.docs.forEach((d) => { const b = String(d.data().batch || ""); if (b && !m.has(normBatch(b))) m.set(normBatch(b), b); });
      knownBatch.set(pid, m);
    }));
  } catch (err) { console.warn("Existing batches not read:", err); }
  const sameBatch = (pid, b) => (knownBatch.get(pid) || new Map()).get(normBatch(b)) || b;
  let result = null;

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const poSnap = await tx.get(poRef);
    if (!poSnap.exists()) throw new Error("This purchase order no longer exists.");
    const po = normalisePo(poSnap);
    if (!["sent", "part"].includes(po.status)) {
      throw new Error(`This order is ${PO_STATUS[po.status].toLowerCase()}, so stock can't be received on it.`);
    }
    if (late && po.orderDate && late < po.orderDate) throw new Error("The date received can't be before the order date.");

    const work = [];
    for (const r of receipt.lines || []) {
      const line = po.lines.find((l) => l.key === r.key);
      if (!line) throw new Error("This order has been changed by someone else. Reload and try again.");
      const arrived = Math.min(PO_MAX_QTY, Math.max(0, parseInt(r.arrived, 10) || 0));
      if (!arrived) continue;
      const splits = cleanSplits(r.splits, line.loc);
      if (line.productId) {
        const need = arrived * line.packSize;
        const put = splits.reduce((a, s) => a + s.qty, 0);
        if (put !== need) throw new Error(`${line.name}: ${plural(need, line.stockUnit)} arrived but ${put} have been put away.`);
      }
      work.push({ line, arrived, splits });
    }

    // Extra items: on the docket but not on the order (qty in stock units). They never count towards
    // what's still to come, so the order's own lines, and whether it's complete, aren't changed by them.
    const extraWork = [];
    for (const x of (Array.isArray(receipt.extras) ? receipt.extras : []).slice(0, 40)) {
      const productId = clip(x.productId, 60);
      const qty = Math.min(99999, Math.max(0, parseInt(x.qty, 10) || 0));
      if (!productId || !qty) continue;
      extraWork.push({ productId, qty, text: clip(x.text, 150), splits: cleanSplits(x.splits, "shelf") });
    }
    if (!work.length && !extraWork.length && !receipt.close) throw new Error("Enter what arrived.");

    const pids = [...new Set([
      ...work.filter((w) => w.line.productId).map((w) => w.line.productId),
      ...extraWork.map((x) => x.productId),
    ])];
    const prod = new Map();
    for (const id of pids) {
      const s = await tx.get(doc(db, "inv_products", id));
      if (!s.exists()) throw new Error("A product in this delivery no longer exists.");
      prod.set(id, normaliseProduct(s));
    }
    work.forEach((w) => {
      const p = prod.get(w.line.productId);
      if (!p) { w.splits = []; return; }                       // free-text line: ticked off, no stock
      w.splits = w.splits.map((s) => ({ ...s, batch: p.tracked ? sameBatch(p.id, s.batch) : "", expiry: p.tracked ? s.expiry : "" }));
      if (p.tracked && w.splits.some((s) => !s.batch || !s.expiry)) {
        throw new Error(`${p.name} needs a ${batchName(p).toLowerCase()} number and expiry date.`);
      }
    });
    extraWork.forEach((x) => {
      const p = prod.get(x.productId);
      x.name = p.name;
      x.unit = p.stockUnit;
      x.splits = x.splits.map((s) => ({ ...s, batch: p.tracked ? sameBatch(x.productId, s.batch) : "", expiry: p.tracked ? s.expiry : "" }));
      const put = x.splits.reduce((a, s) => a + s.qty, 0);
      if (put !== x.qty) throw new Error(`${p.name} (extra item): ${plural(x.qty, p.stockUnit)} arrived but ${put} have been put away.`);
      if (p.tracked && x.splits.some((s) => !s.batch || !s.expiry)) {
        throw new Error(`${p.name} (extra item) needs a ${batchName(p).toLowerCase()} number and expiry date.`);
      }
    });

    // Everything being put away: the order's lines and the extras
    const puts = [
      ...work.filter((w) => prod.has(w.line.productId)).map((w) => ({ productId: w.line.productId, splits: w.splits })),
      ...extraWork.map((x) => ({ productId: x.productId, splits: x.splits })),
    ];
    const lots = new Map();
    for (const w of puts) {
      for (const s of w.splits) {
        const id = lotId(w.productId, s.loc, s.batch, s.expiry, s.place);
        if (!lots.has(id)) {
          const ref = doc(db, "inv_lots", id);
          const snap = await tx.get(ref);
          lots.set(id, {
            ref, exists: snap.exists(), have: snap.exists() ? Number(snap.data().qty) || 0 : 0,
            productId: w.productId, loc: s.loc, place: s.place || "", batch: s.batch, expiry: s.expiry, delta: 0,
          });
        }
        lots.get(id).delta += s.qty;
      }
    }

    // ---- Writes ----
    lots.forEach((l) => tx.set(l.ref, {
      productId: l.productId, loc: l.loc, place: l.place, batch: l.batch, expiry: l.expiry, qty: l.have + l.delta,
      updatedAt: serverTimestamp(), ...(l.exists ? {} : { createdAt: serverTimestamp() }),
    }, { merge: true }));

    prod.forEach((p, id) => {
      const stock = { ...p.stock };
      puts.filter((w) => w.productId === id).forEach((w) => w.splits.forEach((s) => { stock[s.loc] += s.qty; }));
      tx.update(doc(db, "inv_products", id), { stock, stockAt: serverTimestamp() });
    });

    work.forEach((w) => {
      const p = prod.get(w.line.productId);
      if (!p || !w.splits.length) return;
      tx.set(doc(collection(db, "inv_moves")), {
        type: "receive", productId: p.id, productName: p.name, unit: p.stockUnit,
        lines: w.splits.map((s) => ({ loc: s.loc, place: s.place || "", batch: s.batch, expiry: s.expiry, delta: s.qty })),
        reason: "Delivery", note: [late && `Received ${late}`, docketNo && `Docket ${docketNo}`].filter(Boolean).join(" · "),
        ref: po.number, poId, ...(late ? { effectiveDate: late } : {}),
        by, byUid, at: serverTimestamp(),
      });
    });
    extraWork.forEach((x) => {
      tx.set(doc(collection(db, "inv_moves")), {
        type: "receive", productId: x.productId, productName: x.name, unit: x.unit,
        lines: x.splits.map((s) => ({ loc: s.loc, place: s.place || "", batch: s.batch, expiry: s.expiry, delta: s.qty })),
        reason: "Delivery: extra, not ordered",
        note: [late && `Received ${late}`, docketNo && `Docket ${docketNo}`, x.text && `Docket line: ${x.text}`].filter(Boolean).join(" · ").slice(0, 500),
        ref: po.number, poId, extra: true, ...(late ? { effectiveDate: late } : {}), by, byUid, at: serverTimestamp(),
      });
    });

    const lines = po.lines.map((l) => {
      const w = work.find((x) => x.line.key === l.key);
      return w ? { ...l, received: l.received + w.arrived } : l;
    });
    const allIn = lines.every((l) => l.received >= l.qty);
    // Only extras arrived: the order's status stays as it was
    const status = allIn || receipt.close ? "received" : work.length ? "part" : po.status;
    const summary = [
      ...work.map((w) => `${w.arrived} × ${w.line.name}`),
      ...extraWork.map((x) => `${x.qty} × ${x.name} (extra)`),
    ].join(", ");
    tx.update(poRef, {
      lines, status, receiptIds: arrayUnion(recRef.id),
      ...(extraWork.length ? { extras: arrayUnion(...extraWork.map((x) => ({
        productId: x.productId, name: x.name, qty: x.qty, unit: x.unit, receiptId: recRef.id, at, by,
      }))) } : {}),
      lastReceivedAt: serverTimestamp(), ...(status === "received" ? { receivedAt: serverTimestamp() } : {}),
      updatedAt: serverTimestamp(), updatedBy: by,
      events: arrayUnion({
        at, by,
        action: !work.length && !receipt.close ? "Extra items received"
          : status === "part" ? "Partially received" : allIn ? "Received" : "Closed short",
        note: [late && `Received ${late}`, docketNo && `Docket ${docketNo}`, summary].filter(Boolean).join(" · ").slice(0, 300),
      }),
    });

    tx.set(recRef, {
      poId, poNumber: po.number, supplierId: po.supplierId, supplierName: po.supplier.name,
      docketNo, note: clip(receipt.note, 1000), docket, closed: !!receipt.close && !allIn,
      scanId: clip(receipt.scanId, 40),
      receivedBy: clip(receipt.receivedBy, 120), receivedByUid: clip(receipt.receivedByUid, 60),
      receivedAt: (() => {
        const at = typeof receipt.receivedAt === "string" ? receipt.receivedAt.slice(0, 30) : "";
        if (!late) return at;
        const d = at ? new Date(at) : null;
        return d && !isNaN(d) && dayKey(d) === late ? at : `${late}T12:00:00`;
      })(),
      receivedDate: recDay,
      lines: [
        ...work.map((w) => ({
          key: w.line.key, productId: w.line.productId, name: w.line.name, arrived: w.arrived,
          orderUnit: w.line.orderUnit, packSize: w.line.packSize, stockUnit: w.line.stockUnit, splits: w.splits,
        })),
        ...extraWork.map((x) => ({
          key: "", productId: x.productId, name: x.name, arrived: x.qty, extra: true, text: x.text,
          orderUnit: x.unit, packSize: 1, stockUnit: x.unit, splits: x.splits,
        })),
      ],
      by, byUid, at: serverTimestamp(),
    });

    tx.set(doc(collection(db, "notify_outbox")), outboxDoc("stock.arrived", { receiptId: recRef.id, poId }, byUid));
    result = { receiptId: recRef.id, status, number: po.number, requestIds: po.requestIds, extras: extraWork.length, late,
      // Received late: each batch put away, for correcting the opening counts done since
      applied: late ? puts.flatMap((w, i) => w.splits.map((sp, k) => ({
        saleId: `${recRef.id}:${i}:${k}`, productId: w.productId, date: late, loc: sp.loc,
        rows: [{ batch: sp.batch, expiry: sp.expiry, place: sp.place || "", taken: sp.qty }],
      }))) : [] };
  });
  pingNotify();
  result.backdated = result.applied.length
    ? await backdateCounts(result.applied, staff, { kind: "received" })
      .catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; })
    : { lines: 0, closed: 0, skipped: [], failed: 0 };
  return result;
}

// After a delivery: requests whose every item has fully arrived become "Received"
export async function syncReceivedRequests(requestIds, staff) {
  const ids = [...new Set(requestIds || [])];
  if (!ids.length) return [];
  const [pos, snaps] = await Promise.all([
    listPos(),
    Promise.all(ids.map((id) => getDoc(doc(db, "inv_requests", id)))),
  ]);
  const arrived = (rid, i) => pos.some((po) => po.status !== "cancelled"
    && po.lines.some((l) => l.received >= l.qty && l.sources.some((s) => s.r === rid && s.i === i)));
  const by = String((staff && staff.name) || "").slice(0, 120);
  const at = new Date().toISOString();
  const batch = writeBatch(db);
  const done = [];
  snaps.forEach((s) => {
    if (!s.exists()) return;
    const r = normaliseRequest(s);
    if (!["open", "ordered"].includes(r.status)) return;
    if (!r.items.length || !r.items.every((_, i) => arrived(r.id, i))) return;
    batch.update(s.ref, {
      status: "received", updatedAt: serverTimestamp(),
      events: arrayUnion({ at, by, action: "Received", note: "Stock has arrived" }),
    });
    done.push(r.id);
  });
  if (done.length) await batch.commit();
  return done;
}

/* ===================== Injector kits (e.g. Xeomin) ===================== */
// The Shelf and JT storage count whole vials. Each injector's kit holds, per batch,
// unopened vials ("sealed") plus the units left in their opened vial ("open").

export const isKitProduct = (p) => !!p && p.usage === "kit" && !!p.dosePer;
export const kitUnits = (k) => (k.sealed || 0) * (k.dosePer || 0) + (k.open || 0);
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const who = (staff) => String((staff && staff.name) || "").slice(0, 120);

export function kitId(staffUid, productId, batch, expiry) {
  return [staffUid, productId, slug(batch) || "-", KEY_RE.test(expiry || "") ? expiry : "-"].join("__");
}

function logMove(tx, staff, data) {
  tx.set(doc(collection(db, "inv_moves")), {
    reason: "", note: "", ref: "", lines: [], ...data, by: who(staff), byUid: uid(), at: serverTimestamp(),
  });
}

function normaliseKit(d) {
  const x = d.data() || {};
  return {
    id: d.id, staffUid: String(x.staffUid || ""), staffName: String(x.staffName || ""),
    productId: String(x.productId || ""), productName: String(x.productName || ""),
    batch: String(x.batch || ""), expiry: String(x.expiry || ""),
    dosePer: Number(x.dosePer) || 0, doseUnit: String(x.doseUnit || "units"),
    sealed: Math.max(0, parseInt(x.sealed, 10) || 0), open: Math.max(0, round1(x.open)),
    updatedAt: toDate(x.updatedAt),
  };
}

// mine: only my kit. Otherwise everyone's (for Admin and JT approvers).
export async function listKits({ mine = false } = {}) {
  const col = collection(db, "inv_kits");
  const snap = await getDocs(mine ? query(col, where("staffUid", "==", uid())) : col);
  return snap.docs.map(normaliseKit)
    .filter((k) => k.sealed > 0 || k.open > 0)
    .sort((a, b) => (a.expiry || "9999").localeCompare(b.expiry || "9999"));
}

export async function listMyKitMoves(max = 30) {
  const me = uid();
  const [a, b] = await Promise.all([
    getDocs(query(collection(db, "inv_moves"), where("byUid", "==", me))),
    getDocs(query(collection(db, "inv_moves"), where("staffUid", "==", me))).catch(() => ({ docs: [] })),
  ]);
  const seen = new Set();
  return [...a.docs, ...b.docs]
    .filter((d) => !seen.has(d.id) && seen.add(d.id))
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, at: toDate(x.at) }; })
    .filter((m) => /^kit-/.test(m.type) || m.type === "release")
    .sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0))
    .slice(0, max);
}

// Unopened vials from one Shelf batch into my kit
export async function kitTake(product, lot, vials, staff) {
  const n = Math.max(1, parseInt(vials, 10) || 0);
  if (!isKitProduct(product)) throw new Error("This product isn't carried in kits.");
  if (!lot || lot.loc !== "shelf") throw new Error("Choose a batch on the Shelf.");
  const me = uid();
  const pRef = doc(db, "inv_products", product.id);
  const lRef = doc(db, "inv_lots", lot.id);
  const kRef = doc(db, "inv_kits", kitId(me, product.id, lot.batch, lot.expiry));
  await runTransaction(db, async (tx) => {
    const pSnap = await tx.get(pRef);
    const lSnap = await tx.get(lRef);
    const kSnap = await tx.get(kRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const have = lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0;
    if (have < n) throw new Error(`There ${have === 1 ? "is" : "are"} only ${plural(have, product.stockUnit)} of that batch on the Shelf.`);
    const s = pSnap.data().stock || {};
    const k = kSnap.exists() ? kSnap.data() : null;
    tx.update(lRef, { qty: have - n, updatedAt: serverTimestamp() });
    tx.update(pRef, { stock: { shelf: Math.max(0, (Number(s.shelf) || 0) - n), jt: Number(s.jt) || 0 }, stockAt: serverTimestamp() });
    tx.set(kRef, {
      staffUid: me, staffName: who(staff), productId: product.id, productName: product.name,
      batch: lot.batch, expiry: lot.expiry, dosePer: product.dosePer, doseUnit: product.doseUnit || "units",
      sealed: (k ? parseInt(k.sealed, 10) || 0 : 0) + n, open: k ? round1(k.open) : 0,
      updatedAt: serverTimestamp(), ...(k ? {} : { createdAt: serverTimestamp() }),
    });
    logMove(tx, staff, {
      type: "kit-take", productId: product.id, productName: product.name, unit: product.stockUnit,
      lines: [{ loc: "shelf", batch: lot.batch, expiry: lot.expiry, delta: -n }, { loc: "kit", batch: lot.batch, expiry: lot.expiry, delta: n }],
      note: `${n * product.dosePer} ${product.doseUnit} into ${who(staff)}'s kit`,
    });
  });
}

// Reconstitute one unopened vial
export async function kitOpen(kit, staff) {
  const kRef = doc(db, "inv_kits", kit.id);
  await runTransaction(db, async (tx) => {
    const kSnap = await tx.get(kRef);
    if (!kSnap.exists()) throw new Error("This kit item no longer exists.");
    const k = kSnap.data();
    const sealed = parseInt(k.sealed, 10) || 0;
    if (sealed < 1) throw new Error("There are no unopened vials left in this batch.");
    tx.update(kRef, { sealed: sealed - 1, open: round1((Number(k.open) || 0) + kit.dosePer), openedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    logMove(tx, staff, {
      type: "kit-open", productId: kit.productId, productName: kit.productName, unit: kit.doseUnit,
      note: `Batch ${kit.batch || "-"}: ${kit.dosePer} ${kit.doseUnit} ready to use`,
    });
  });
}

// Unopened vials back onto the Shelf
export async function kitReturn(product, kit, vials, staff) {
  const n = Math.max(1, parseInt(vials, 10) || 0);
  const kRef = doc(db, "inv_kits", kit.id);
  const pRef = doc(db, "inv_products", product.id);
  const lRef = doc(db, "inv_lots", lotId(product.id, "shelf", kit.batch, kit.expiry));
  await runTransaction(db, async (tx) => {
    const kSnap = await tx.get(kRef);
    const pSnap = await tx.get(pRef);
    const lSnap = await tx.get(lRef);
    if (!kSnap.exists() || !pSnap.exists()) throw new Error("This kit item no longer exists. Reload and try again.");
    const sealed = parseInt(kSnap.data().sealed, 10) || 0;
    if (sealed < n) throw new Error(`There ${sealed === 1 ? "is" : "are"} only ${plural(sealed, product.stockUnit)} unopened in this batch.`);
    const s = pSnap.data().stock || {};
    tx.update(kRef, { sealed: sealed - n, updatedAt: serverTimestamp() });
    tx.set(lRef, {
      productId: product.id, loc: "shelf", batch: kit.batch, expiry: kit.expiry,
      qty: (lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0) + n,
      updatedAt: serverTimestamp(), ...(lSnap.exists() ? {} : { createdAt: serverTimestamp() }),
    }, { merge: true });
    tx.update(pRef, { stock: { shelf: (Number(s.shelf) || 0) + n, jt: Number(s.jt) || 0 }, stockAt: serverTimestamp() });
    logMove(tx, staff, {
      type: "kit-return", productId: product.id, productName: product.name, unit: product.stockUnit,
      lines: [{ loc: "kit", batch: kit.batch, expiry: kit.expiry, delta: -n }, { loc: "shelf", batch: kit.batch, expiry: kit.expiry, delta: n }],
    });
  });
}

// Units from the opened vial and/or unopened vials that can't be used
export async function kitDiscard(kit, { units = 0, vials = 0, reason = "", note = "" }, staff) {
  const u = round1(Math.max(0, Number(units) || 0));
  const v = Math.max(0, parseInt(vials, 10) || 0);
  if (!u && !v) throw new Error("Enter what's being discarded.");
  const kRef = doc(db, "inv_kits", kit.id);
  await runTransaction(db, async (tx) => {
    const kSnap = await tx.get(kRef);
    if (!kSnap.exists()) throw new Error("This kit item no longer exists.");
    const k = kSnap.data();
    const sealed = parseInt(k.sealed, 10) || 0;
    const open = round1(k.open);
    if (v > sealed) throw new Error(`There ${sealed === 1 ? "is" : "are"} only ${sealed} unopened in this batch.`);
    if (u > open + 0.01) throw new Error(`The opened vial only has ${open} ${kit.doseUnit} left.`);
    tx.update(kRef, { sealed: sealed - v, open: Math.max(0, round1(open - u)), updatedAt: serverTimestamp() });
    logMove(tx, staff, {
      type: "kit-discard", productId: kit.productId, productName: kit.productName, unit: kit.doseUnit,
      discardUnits: round1(v * (Number(k.dosePer) || kit.dosePer || 0) + u), // total units lost, for Reporting
      lines: v ? [{ loc: "kit", batch: kit.batch, expiry: kit.expiry, delta: -v }] : [],
      reason: clip(reason, 60),
      note: [u && `${u} ${kit.doseUnit} from the opened vial`, clip(note, 400)].filter(Boolean).join(" · "),
    });
  });
}

// Admin: set an injector's kit to what they physically have (e.g. moving over from the old app).
// rows: [{ batch, expiry, sealed, open }] for one product. Their other batches of that product go to 0.
// Logged as "kit-count" with staffUid and deltaUnits, so Kit reconciliation stays right.
export async function setKitBalance({ staffUid, staffName, product, rows, note = "" }, staff) {
  if (!isKitProduct(product)) throw new Error("This product isn't carried in kits.");
  const target = clip(staffUid, 128);
  if (!target) throw new Error("Choose the injector.");
  const why = clip(note, 300);
  if (!why) throw new Error("Add a note, e.g. Moved over from the old app.");
  const per = Number(product.dosePer) || 0;
  const unit = product.doseUnit || "units";

  const want = new Map();
  (Array.isArray(rows) ? rows : []).forEach((r) => {
    const batch = clip(r.batch, 40);
    const expiry = KEY_RE.test(r.expiry || "") ? r.expiry : "";
    const sealed = Math.max(0, parseInt(r.sealed, 10) || 0);
    const open = round1(Math.max(0, Number(r.open) || 0));
    if (!sealed && !open) return;
    if (product.tracked && (!batch || !expiry)) {
      throw new Error(`Each ${batchName(product).toLowerCase()} needs its number and expiry date.`);
    }
    if (per && open > per) throw new Error(`The opened ${product.stockUnit} can't hold more than ${per} ${unit}.`);
    const id = kitId(target, product.id, batch, expiry);
    const w = want.get(id) || { batch, expiry, sealed: 0, open: 0 };
    w.sealed += sealed;
    w.open = round1(w.open + open);
    want.set(id, w);
  });

  // Their current batches of this product (any not entered go to 0)
  const snap = await getDocs(query(collection(db, "inv_kits"), where("staffUid", "==", target)));
  const ids = [...new Set([
    ...snap.docs.filter((d) => d.data().productId === product.id).map((d) => d.id),
    ...want.keys(),
  ])];

  let result = null;
  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const snaps = new Map();
    for (const id of ids) snaps.set(id, await tx.get(doc(db, "inv_kits", id)));

    // ---- Writes ----
    const lines = [];
    let before = 0, after = 0, changed = false;
    snaps.forEach((s, id) => {
      const old = s.exists() ? normaliseKit(s) : null;
      const w = want.get(id) || { batch: old ? old.batch : "", expiry: old ? old.expiry : "", sealed: 0, open: 0 };
      const oS = old ? old.sealed : 0;
      const oO = old ? old.open : 0;
      before += oS * per + oO;
      after += w.sealed * per + w.open;
      if (oS === w.sealed && Math.abs(oO - w.open) < 0.01) return;
      changed = true;
      tx.set(doc(db, "inv_kits", id), {
        staffUid: target, staffName: clip(staffName, 120) || (old ? old.staffName : ""),
        productId: product.id, productName: product.name, batch: w.batch, expiry: w.expiry,
        dosePer: per, doseUnit: unit, sealed: w.sealed, open: w.open,
        updatedAt: serverTimestamp(), ...(old ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      if (w.sealed !== oS) lines.push({ loc: "kit", batch: w.batch, expiry: w.expiry, delta: w.sealed - oS });
    });
    if (!changed) throw new Error("Nothing has changed.");
    before = round1(before);
    after = round1(after);
    logMove(tx, staff, {
      type: "kit-count", productId: product.id, productName: product.name, unit,
      staffUid: target, deltaUnits: round1(after - before), lines,
      reason: "Kit set by admin",
      note: `${clip(staffName, 120) || "Injector"}'s kit: ${before} → ${after} ${unit} · ${why}`.slice(0, 500),
    });
    result = { before, after, unit };
  });
  return result;
}

// Admin: vials already in an injector's kit (set by hand) that were never taken off the Shelf.
// The Shelf goes down; the kit itself doesn't change. Logged as "Taken into kit", with a matching
// correction to the earlier "Kit set by admin", so Kit reconciliation counts the vial in once.
export async function recordKitFromShelf({ staffUid, staffName, product, lot, vials, note = "" }, staff) {
  if (!isKitProduct(product)) throw new Error("This product isn't carried in kits.");
  const target = clip(staffUid, 128);
  if (!target) throw new Error("Choose the injector.");
  if (!lot || lot.loc !== "shelf") throw new Error("Choose a batch on the Shelf.");
  const n = Math.max(1, parseInt(vials, 10) || 0);
  const why = clip(note, 300);
  if (!why) throw new Error("Add a note, e.g. Took it from the Shelf on 27 Oct; her kit was set by hand.");
  const name = clip(staffName, 120) || "the injector";
  const per = Number(product.dosePer) || 0;
  const unit = product.doseUnit || "units";
  const pRef = doc(db, "inv_products", product.id);
  const lRef = doc(db, "inv_lots", lot.id);
  const kRef = doc(db, "inv_kits", kitId(target, product.id, lot.batch, lot.expiry));

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    const lSnap = await tx.get(lRef);
    const kSnap = await tx.get(kRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    if (!kSnap.exists()) {
      throw new Error(`${name}'s kit doesn't have ${batchText(product, lot.batch) || "this batch"}. Choose the batch that's in their kit.`);
    }
    const have = lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0;
    if (have < n) throw new Error(`There ${have === 1 ? "is" : "are"} only ${plural(have, product.stockUnit)} of that batch on the Shelf.`);

    // ---- Writes: the Shelf only ----
    const s = pSnap.data().stock || {};
    tx.update(lRef, { qty: have - n, updatedAt: serverTimestamp() });
    tx.update(pRef, { stock: { shelf: Math.max(0, (Number(s.shelf) || 0) - n), jt: Number(s.jt) || 0 }, stockAt: serverTimestamp() });

    const kitLine = { loc: "kit", batch: lot.batch, expiry: lot.expiry };
    logMove(tx, staff, {
      type: "kit-take", productId: product.id, productName: product.name, unit: product.stockUnit, staffUid: target,
      lines: [{ loc: "shelf", batch: lot.batch, expiry: lot.expiry, delta: -n }, { ...kitLine, delta: n }],
      reason: "Already in kit",
      note: `${n * per} ${unit} into ${name}'s kit (it was set by hand earlier) · ${why}`.slice(0, 500),
    });
    logMove(tx, staff, {
      type: "kit-count", productId: product.id, productName: product.name, unit, staffUid: target,
      deltaUnits: -round1(n * per), lines: [{ ...kitLine, delta: -n }],
      reason: "Kit set by admin",
      note: (`Correction: ${plural(n, product.stockUnit)} set by hand came from the Shelf (now recorded as taken). `
        + `${name}'s kit itself doesn't change.`).slice(0, 500),
    });
  });
}

// Admin: a vial that went into an injector's kit without being recorded (Kit days: "1 vial not recorded?").
// One transaction: it comes off the Shelf (or JT storage) and is logged as taken into their kit, timed just before the
// count that found it, so Kit days adds up that day. Their kit record isn't topped up again (the count already has it):
// if that count's difference is still waiting in Count differences it's accepted now, and a kit-count line makes the
// kit record's changes add up to what really happened, so Kit reconciliation counts the vial once.
// Opening counts done after that day are corrected, and a Shelf investigation it explains closes by itself.
export async function recordMissedRestock({ staffUid, staffName, product, lot, vials, at = null, dateKey: dk = "", countId = "", note = "" }, staff) {
  if (!isKitProduct(product)) throw new Error("This product isn't carried in kits.");
  const target = clip(staffUid, 128);
  if (!target) throw new Error("Choose the injector.");
  if (!lot || !["shelf", "jt"].includes(lot.loc)) throw new Error("Choose where the vial came from.");
  const n = Math.max(1, parseInt(vials, 10) || 0);
  const why = clip(note, 300);
  if (why.length < 3) throw new Error("Add a note saying what happened.");
  const when = at instanceof Date && !isNaN(at) ? new Date(at.getTime() - 60000)
    : KEY_RE.test(dk) ? new Date(`${dk}T12:00:00`) : null;
  if (!when || when > new Date()) throw new Error("Choose the day it happened.");
  const day = dayKey(when);
  const per = Number(product.dosePer) || 0;
  const unit = product.doseUnit || "units";
  const name = clip(staffName, 120) || "the injector";
  const by = who(staff);
  const me = uid();
  const from = locLabel(lot.loc);
  const pRef = doc(db, "inv_products", product.id);
  const lRef = doc(db, "inv_lots", lot.id);
  const cRef = countId ? doc(db, "inv_counts", clip(countId, 60)) : null;
  const mRef = doc(collection(db, "inv_moves"));
  let accepted = 0, settled = 0;

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    accepted = 0; settled = 0;
    const pSnap = await tx.get(pRef);
    const lSnap = await tx.get(lRef);
    const cSnap = cRef ? await tx.get(cRef) : null;
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const have = lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0;
    if (have < n) throw new Error(`There ${have === 1 ? "is" : "are"} only ${plural(have, product.stockUnit)} of that batch in ${from}.`);
    // That count's lines on their kit for this product that are still waiting in Count differences
    const lines = cSnap && cSnap.exists() ? (Array.isArray(cSnap.data().lines) ? cSnap.data().lines : []).map((l) => ({ ...l })) : [];
    const waiting = lines.map((l, i) => ({ l, i }))
      .filter(({ l }) => l.loc === "kit" && l.staffUid === target && l.productId === product.id && l.status === "open");
    const kitSnaps = [];
    for (const w of waiting) kitSnaps.push(await tx.get(doc(db, "inv_kits", String(w.l.ref || ""))));

    // ---- Writes ----
    const s = pSnap.data().stock || {};
    const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
    stock[lot.loc] = Math.max(0, stock[lot.loc] - n);
    tx.update(lRef, { qty: have - n, updatedAt: serverTimestamp() });
    tx.update(pRef, { stock, stockAt: serverTimestamp() });

    const now = new Date().toISOString();
    waiting.forEach(({ l, i }, k) => {
      const ks = kitSnaps[k];
      if (!ks.exists()) return;
      const d = l.detail || {};
      const kd = ks.data();
      const sealed = (parseInt(kd.sealed, 10) || 0) + (parseInt(d.sealed, 10) || 0) - (parseInt(d.systemSealed, 10) || 0);
      const open = round1((Number(kd.open) || 0) + (Number(d.open) || 0) - (Number(d.systemOpen) || 0));
      if (sealed < 0 || open < 0) return;   // the kit has changed since that count: left in Count differences
      tx.update(ks.ref, { sealed, open, updatedAt: serverTimestamp() });
      accepted = round1(accepted + (Number(l.variance) || 0));
      settled++;
      lines[i] = { ...l, status: "accepted", note: clip(`Missed restock: ${plural(n, product.stockUnit)} from ${from} · ${why}`, 500),
        resolvedBy: by, resolvedByUid: me, resolvedAt: now };
    });
    if (settled) {
      tx.update(cRef, {
        lines, openCount: lines.filter((x) => x.status === "open").length, updatedAt: serverTimestamp(), updatedBy: by,
        events: arrayUnion({ at: now, by, action: "Accepted: missed restock", note: `${name} · ${product.name}`.slice(0, 300) }),
      });
    }

    const pname = String(pSnap.data().name || product.name);
    tx.set(mRef, {
      type: "kit-take", productId: product.id, productName: pname, unit: product.stockUnit, staffUid: target,
      lines: [{ loc: lot.loc, place: lot.place || "", batch: lot.batch || "", expiry: lot.expiry || "", delta: -n },
        { loc: "kit", batch: lot.batch || "", expiry: lot.expiry || "", delta: n }],
      reason: "Missed restock", effectiveDate: day, atFor: Timestamp.fromDate(when), ref: cRef ? cRef.id : "",
      note: `${n * per} ${unit} into ${name}'s kit, not recorded at the time · ${why}`.slice(0, 500),
      by, byUid: me, at: serverTimestamp(),
    });
    // Kit reconciliation: the vial in, plus the kit record's own change (accepted now, earlier, or never), adds up once
    const corr = round1(accepted - n * per);
    if (Math.abs(corr) >= 0.05) {
      logMove(tx, staff, {
        type: "kit-count", productId: product.id, productName: pname, unit, staffUid: target, deltaUnits: corr, lines: [],
        reason: "Missed restock recorded", ref: cRef ? cRef.id : "",
        note: `${name}'s kit record: the vial was already counted, so it isn't added twice`.slice(0, 500),
      });
    }
  });

  // Opening counts done after that day still had the vial on the Shelf (or in JT storage)
  const backdated = day < dayKey()
    ? await backdateCounts([{ saleId: `${mRef.id}:0`, productId: product.id, date: day, loc: lot.loc,
        rows: [{ batch: lot.batch || "", expiry: lot.expiry || "", place: lot.place || "", taken: n }] }], staff, { kind: "kit" })
      .catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; })
    : { lines: 0, closed: 0, skipped: [], failed: 0 };
  return { accepted: settled > 0, backdated };
}

/* ---------- JT storage releases: an injector asks, Dr Teh approves, it moves JT → Shelf ---------- */

export const REL_STATUS = { pending: "Waiting", approved: "On the Shelf", declined: "Declined", cancelled: "Cancelled" };

function normaliseRelease(d) {
  const x = d.data() || {};
  return {
    id: d.id, productId: String(x.productId || ""), productName: String(x.productName || ""), unit: String(x.unit || "unit"),
    qty: Math.max(1, parseInt(x.qty, 10) || 1), note: String(x.note || ""), response: String(x.response || ""),
    status: REL_STATUS[x.status] ? x.status : "pending",
    requestedBy: String(x.requestedBy || ""), requestedByUid: String(x.requestedByUid || ""),
    handledBy: String(x.handledBy || ""), batch: String(x.batch || ""), expiry: String(x.expiry || ""),
    createdAt: toDate(x.createdAt), handledAt: toDate(x.handledAt),
  };
}

export async function listReleases(max = 100) {
  const snap = await getDocs(query(collection(db, "inv_releases"), orderBy("createdAt", "desc"), limit(max)));
  return snap.docs.map(normaliseRelease);
}

export async function requestRelease(product, qty, note, staff) {
  const ref = await addDoc(collection(db, "inv_releases"), {
    productId: product.id, productName: product.name, unit: product.stockUnit,
    qty: Math.min(10, Math.max(1, parseInt(qty, 10) || 1)), note: clip(note, 500), status: "pending",
    requestedBy: who(staff), requestedByUid: uid(), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  return ref.id;
}

// Moves the vials from one JT batch to the Shelf, in one transaction
export async function approveRelease(rel, lot, staff) {
  if (!lot || lot.loc !== "jt") throw new Error("Choose a batch in JT storage.");
  const rRef = doc(db, "inv_releases", rel.id);
  const pRef = doc(db, "inv_products", rel.productId);
  const jtRef = doc(db, "inv_lots", lot.id);
  const shelfRef = doc(db, "inv_lots", lotId(rel.productId, "shelf", lot.batch, lot.expiry));
  await runTransaction(db, async (tx) => {
    const rSnap = await tx.get(rRef);
    const pSnap = await tx.get(pRef);
    const jSnap = await tx.get(jtRef);
    const sSnap = await tx.get(shelfRef);
    if (!rSnap.exists() || rSnap.data().status !== "pending") throw new Error("This request has already been handled.");
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const q = Math.max(1, parseInt(rSnap.data().qty, 10) || 1);
    const have = jSnap.exists() ? Number(jSnap.data().qty) || 0 : 0;
    if (have < q) throw new Error(`That batch only has ${have} in JT storage. Choose another batch.`);
    const p = pSnap.data();
    const s = p.stock || {};
    tx.update(jtRef, { qty: have - q, updatedAt: serverTimestamp() });
    tx.set(shelfRef, {
      productId: rel.productId, loc: "shelf", batch: lot.batch, expiry: lot.expiry,
      qty: (sSnap.exists() ? Number(sSnap.data().qty) || 0 : 0) + q,
      updatedAt: serverTimestamp(), ...(sSnap.exists() ? {} : { createdAt: serverTimestamp() }),
    }, { merge: true });
    tx.update(pRef, { stock: { shelf: (Number(s.shelf) || 0) + q, jt: Math.max(0, (Number(s.jt) || 0) - q) }, stockAt: serverTimestamp() });
    tx.update(rRef, {
      status: "approved", batch: lot.batch, expiry: lot.expiry,
      handledBy: who(staff), handledByUid: uid(), handledAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
    logMove(tx, staff, {
      type: "release", productId: rel.productId, productName: String(p.name || rel.productName), unit: String(p.stockUnit || rel.unit),
      lines: [{ loc: "jt", batch: lot.batch, expiry: lot.expiry, delta: -q }, { loc: "shelf", batch: lot.batch, expiry: lot.expiry, delta: q }],
      reason: `For ${rel.requestedBy}`.slice(0, 60),
    });
  });
}

export async function declineRelease(rel, reason, staff) {
  await updateDoc(doc(db, "inv_releases", rel.id), {
    status: "declined", response: clip(reason, 500),
    handledBy: who(staff), handledByUid: uid(), handledAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
}

export async function cancelRelease(rel) {
  await updateDoc(doc(db, "inv_releases", rel.id), { status: "cancelled", updatedAt: serverTimestamp() });
}

/* ---------- Borrowing units from a colleague's opened vial (happens straight away) ---------- */

export const LOAN_STATUS = { unconfirmed: "Waiting for confirmation", confirmed: "Confirmed", disputed: "Disputed" };

export async function kitBorrow(fromKit, units, staff) {
  const u = round1(units);
  if (!(u > 0)) throw new Error("Enter how many units you're taking.");
  const me = uid();
  if (fromKit.staffUid === me) throw new Error("That's your own kit.");
  const fromRef = doc(db, "inv_kits", fromKit.id);
  const toRef = doc(db, "inv_kits", kitId(me, fromKit.productId, fromKit.batch, fromKit.expiry));
  const loanRef = doc(collection(db, "inv_loans"));
  await runTransaction(db, async (tx) => {
    const fSnap = await tx.get(fromRef);
    const tSnap = await tx.get(toRef);
    if (!fSnap.exists()) throw new Error("That kit item no longer exists.");
    const open = round1(fSnap.data().open);
    if (u > open + 0.01) throw new Error(`${fromKit.staffName} only has ${open} ${fromKit.doseUnit} left in that vial.`);
    const t = tSnap.exists() ? tSnap.data() : null;
    tx.update(fromRef, { open: Math.max(0, round1(open - u)), updatedAt: serverTimestamp() });
    tx.set(toRef, {
      staffUid: me, staffName: who(staff), productId: fromKit.productId, productName: fromKit.productName,
      batch: fromKit.batch, expiry: fromKit.expiry, dosePer: fromKit.dosePer, doseUnit: fromKit.doseUnit,
      sealed: t ? parseInt(t.sealed, 10) || 0 : 0, open: round1((t ? Number(t.open) || 0 : 0) + u),
      updatedAt: serverTimestamp(), ...(t ? {} : { createdAt: serverTimestamp() }),
    });
    tx.set(loanRef, {
      fromUid: fromKit.staffUid, fromName: fromKit.staffName, toUid: me, toName: who(staff),
      productId: fromKit.productId, productName: fromKit.productName, batch: fromKit.batch, expiry: fromKit.expiry,
      units: u, doseUnit: fromKit.doseUnit, status: "unconfirmed", createdAt: serverTimestamp(),
    });
    logMove(tx, staff, {
      type: "kit-borrow", productId: fromKit.productId, productName: fromKit.productName, unit: fromKit.doseUnit,
      note: `${u} ${fromKit.doseUnit} from ${fromKit.staffName}'s opened vial (batch ${fromKit.batch || "-"})`, ref: loanRef.id,
    });
  });
  return loanRef.id;
}

export async function listLoans(max = 100) {
  const snap = await getDocs(query(collection(db, "inv_loans"), orderBy("createdAt", "desc"), limit(max)));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { id: d.id, ...x, units: Number(x.units) || 0, status: LOAN_STATUS[x.status] ? x.status : "unconfirmed",
      createdAt: toDate(x.createdAt), respondedAt: toDate(x.respondedAt) };
  });
}

// The lender (or an Admin) confirms or disputes
export async function answerLoan(loan, ok, note, staff) {
  await updateDoc(doc(db, "inv_loans", loan.id), {
    status: ok ? "confirmed" : "disputed", response: clip(note, 500),
    respondedBy: who(staff), respondedAt: serverTimestamp(),
  });
  if (!ok) queueNotify("loan.disputed", { loanId: loan.id });
}
/* ===================== Products used in treatments ===================== */
// lines: [{ fid, productId, name, kind: "kit"|"storage", unit, loc, block, rows: [{ ref, batch, expiry, amount }] }]
// Runs inside the transaction that saves the treatment record (reads first, then writes).
// Stock never goes below zero: anything missing is saved as "short" so the team can sort it out.
// The record always keeps the amount given to the patient.
// paper: a treatment recorded from paper after the day. The usage and its activity are dated the treatment day
// (effectiveDate), so reports see it then and a count saved today doesn't treat it as moved after counting.
export async function consumeInTx(tx, { submissionId, lines, patientId, patientName, formName, recordDate, staff, paper = false }) {
  const me = uid();
  const uRef = doc(collection(db, "inv_usage"));
  const late = paper && KEY_RE.test(recordDate || "") ? { effectiveDate: recordDate, ref: uRef.id } : {};
  const kitSnaps = new Map(), lotSnaps = new Map(), prodSnaps = new Map(), openSnaps = new Map();
  const getOnce = async (map, col, id) => { if (id && !map.has(id)) map.set(id, await tx.get(doc(db, col, id))); };
  for (const l of lines) {
    for (const r of l.rows) {
      if (l.kind === "kit") await getOnce(kitSnaps, "inv_kits", r.ref);
      else if (l.kind === "shared") { if (r.ref) await getOnce(openSnaps, "inv_open", r.ref); else await getOnce(lotSnaps, "inv_lots", r.lot); }
      else if (l.kind === "vial" || l.kind === "machine") {
        for (const id of r.openIds || []) await getOnce(openSnaps, "inv_open", id);
        for (const id of r.lots || []) await getOnce(lotSnaps, "inv_lots", id);
      }
      else await getOnce(lotSnaps, "inv_lots", r.ref);
    }
    if (l.kind !== "kit") await getOnce(prodSnaps, "inv_products", l.productId);
  }

  const kits = new Map(), lots = new Map(), opens = new Map(), newOpens = [];
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

    // Kit products in JT storage / on the Shelf (e.g. Xeomin): units come out of that place's opened vial.
  // When it runs out, the next vial (oldest expiry first) is opened automatically. Nothing is thrown away.
  function vialLine(l) { return (l.rows || []).flatMap((r0) => vialRow(l, r0 || {})); }
  function vialRow(l, r0) {
    const loc = l.loc === "jt" ? "jt" : "shelf";
    const size = Number(l.dosePer) || 0;
    let left = round1(Math.max(0, Number(r0.amount) || 0));
    const rows = [];
    for (const id of r0.openIds || []) {
      if (left <= 0.001) break;
      const snap = openSnaps.get(id);
      if (!snap || !snap.exists() || snap.data().status !== "open") continue;
      const d = snap.data();
      const cap = Number(d.size) || size;
      const s = opens.get(id) || { uses: parseInt(d.uses, 10) || 0, used: Number(d.used) || 0, finish: false };
      const take = round1(Math.min(left, Math.max(0, cap - s.used)));
      if (take <= 0) { s.finish = true; opens.set(id, s); continue; }
      s.uses += 1;
      s.used = round1(s.used + take);
      if (s.used >= cap - 0.05) s.finish = true;   // used up
      opens.set(id, s);
      rows.push({ openId: id, batch: String(d.batch || ""), expiry: String(d.expiry || ""), amount: take, taken: take,
        from: loc, dose: take, waste: 0, opened: false, finished: s.finish });
      left = round1(left - take);
    }
    for (const id of r0.lots || []) {
      if (left <= 0.001 || !size) break;
      const snap = lotSnaps.get(id);
      if (!snap || !snap.exists()) continue;
      const d = snap.data();
      const s = lots.get(id) || { qty: Number(d.qty) || 0, loc: d.loc === "jt" ? "jt" : "shelf" };
      const batch = String(d.batch || ""), expiry = String(d.expiry || "");
      while (left > 0.001 && s.qty >= 1) {
        s.qty -= 1;
        const take = round1(Math.min(left, size));
        const finish = take >= size - 0.05;
        const ref = doc(collection(db, "inv_open"));
        const mc = l.kind === "machine";
        newOpens.push({ ref, productId: l.productId, name: l.name, batch, expiry, loc: s.loc, dose: take, finish,
          kind: mc ? "machine" : "vial", place: mc ? clip(l.machine || "", 40) : "" });
        rows.push({ openId: ref.id, batch, expiry, amount: take, taken: take, from: s.loc, place: placeOfId(id), dose: take, waste: 0, opened: true, finished: finish });
        left = round1(left - take);
      }
      lots.set(id, s);
    }
    if (left > 0.001) {   // not enough in stock: saved short, like every other product
      rows.push({ openId: "", batch: "", expiry: "", amount: left, taken: 0, from: loc, dose: left, waste: 0, opened: false, finished: false });
    }
    return rows;
  }

  // Shared products: one use of an opened container, or opening a new one from a batch
  function sharedRow(l, r) {
    const dose = r2(Math.max(0, Number(r.dose) || 0));
    const finish = r.finish === true;
    if (r.ref) {
      const snap = openSnaps.get(r.ref);
      if (!snap || !snap.exists() || snap.data().status !== "open") {
        throw new Error(`${l.name}: that opened ${l.unit} has just been marked finished. Choose another, or open a new one.`);
      }
      const d = snap.data();
      const s = opens.get(r.ref) || { uses: parseInt(d.uses, 10) || 0, used: Number(d.used) || 0, finish: false };
      s.uses += 1;
      s.used = r2(s.used + dose);
      s.finish = s.finish || finish;
      opens.set(r.ref, s);
      return { openId: r.ref, batch: String(d.batch || ""), expiry: String(d.expiry || ""), amount: 1, taken: 1,
        from: "open", dose, waste: 0, opened: false, finished: finish };
    }
    const snap = r.lot ? lotSnaps.get(r.lot) : null;
    if (snap && snap.exists()) {
      const d = snap.data();
      const s = lots.get(r.lot) || { qty: Number(d.qty) || 0, loc: d.loc === "jt" ? "jt" : "shelf" };
      if (s.qty >= 1) {
        s.qty -= 1;
        lots.set(r.lot, s);
        const ref = doc(collection(db, "inv_open"));
        const batch = String(d.batch || ""), expiry = String(d.expiry || "");
        newOpens.push({ ref, productId: l.productId, name: l.name, batch, expiry, loc: s.loc, dose, finish });
        return { openId: ref.id, batch, expiry, amount: 1, taken: 1, from: s.loc, dose, waste: 0, opened: true, finished: finish };
      }
    }
    return { openId: "", batch: clip(r.batch, 40), expiry: KEY_RE.test(r.expiry || "") ? r.expiry : "", amount: 1, taken: 0,
      from: l.loc === "jt" ? "jt" : "shelf", dose, waste: 0, opened: false, finished: false };
  }

  const out = lines.map((l) => {
    const rows = l.kind === "vial" || l.kind === "machine" ? vialLine(l) : l.rows.map((r) => {
      if (l.kind === "shared") return sharedRow(l, r);
      const want = l.kind === "kit" ? round1(r.amount) : Math.max(0, Math.round(Number(r.amount) || 0));
      let taken = 0, place = "", from = l.kind === "kit" ? "kit" : (l.loc === "jt" ? "jt" : "shelf");
      if (l.kind === "kit") {
        const snap = r.ref ? kitSnaps.get(r.ref) : null;
        if (snap && snap.exists() && snap.data().staffUid === (l.kitUid || me)) {
          const d = snap.data();
          const s = kits.get(r.ref) || { sealed: parseInt(d.sealed, 10) || 0, open: round1(d.open), dosePer: Number(d.dosePer) || 0, opened: 0 };
          while (want > s.open + 0.001 && s.sealed > 0 && s.dosePer > 0) { s.sealed -= 1; s.open = round1(s.open + s.dosePer); s.opened += 1; }
          taken = round1(Math.min(want, s.open));
          s.open = round1(s.open - taken);
          kits.set(r.ref, s);
        }
      } else {
        const snap = r.ref ? lotSnaps.get(r.ref) : null;
        if (snap && snap.exists()) {
          const d = snap.data();
          const s = lots.get(r.ref) || { qty: Number(d.qty) || 0, loc: d.loc === "jt" ? "jt" : "shelf" };
          taken = Math.min(want, s.qty);
          s.qty -= taken;
          from = s.loc;
          place = placeOfId(r.ref);
          lots.set(r.ref, s);
        }
      }
      const dose = l.kind === "kit" ? want : r2(Math.max(0, Number(r.dose) || 0));
      // One syringe per patient: whatever is left in the syringes opened is wastage
      const per = Number(l.dosePer) || 0;
      const waste = l.kind !== "kit" && per && dose ? Math.max(0, r2(want * per - dose)) : 0;
      return { ref: r.ref || "", batch: clip(r.batch, 40), expiry: KEY_RE.test(r.expiry || "") ? r.expiry : "", amount: want, taken, from, place,
        where: place ? clip(r.where || "", 60) : "", dose, waste };
    });
    const total = round1(rows.reduce((a, r) => a + r.amount, 0));
    const short = round1(rows.reduce((a, r) => a + (r.amount - r.taken), 0));
    // A room or machine was chosen on the form, but some came from somewhere else (it had none): flagged for a top-up
    const wantPlace = l.kind === "storage" && l.loc !== "jt" ? clip(l.wantPlace || "", 40) : "";
    const fallback = !!wantPlace && rows.some((r) => r.taken > 0 && (r.place || "") !== wantPlace);
    return { fid: l.fid, productId: clip(l.productId, 60), name: clip(l.name, 150),
      kind: ["kit", "shared", "vial", "machine"].includes(l.kind) ? l.kind : "storage",
      stockUnit: clip(l.stockUnit || "", 30),
      unit: clip(l.unit, 30), batchLabel: clip(l.batchLabel || "", 20), doseUnit: clip(l.doseUnit || "", 20),
      doseTotal: r2(rows.reduce((a, r) => a + r.dose, 0)), waste: r2(rows.reduce((a, r) => a + r.waste, 0)),
      total, short, rows, block: l.block === true,
      ...(wantPlace ? { wantPlace, wantName: clip(l.wantName || "", 60), fallback } : {}),
      ...(l.kind === "machine" ? { machine: clip(l.machine || "", 40), machineName: clip(l.machineName || "", 60) } : {}),
      kitUid: l.kind === "kit" ? clip(l.kitUid || "", 128) : "" };
  });

  const blocked = out.find((l) => l.block && l.short > 0);
  if (blocked) throw new Error(`${blocked.name}: not enough in stock (short by ${blocked.short} ${blocked.unit}). This form can't be saved until it's restocked.`);

  // ---- Writes ----
  kits.forEach((s, ref) => tx.update(doc(db, "inv_kits", ref), {
    sealed: s.sealed, open: s.open, updatedAt: serverTimestamp(), ...(s.opened ? { openedAt: serverTimestamp() } : {}),
  }));
  lots.forEach((s, ref) => tx.update(doc(db, "inv_lots", ref), { qty: s.qty, updatedAt: serverTimestamp() }));
  prodSnaps.forEach((snap, pid) => {
    if (!snap.exists()) return;
    const st = snap.data().stock || {};
    const stock = { shelf: Number(st.shelf) || 0, jt: Number(st.jt) || 0 };
    let touched = false;
    out.filter((l) => l.kind !== "kit" && l.productId === pid).forEach((l) => l.rows.forEach((r) => {
      const n = l.kind === "shared" || l.kind === "vial" || l.kind === "machine" ? (r.opened ? 1 : 0) : r.taken;   // only a newly opened one leaves stock
      if (!n) return;
      stock[r.from] = Math.max(0, stock[r.from] - n);
      touched = true;
    }));
    if (touched) tx.update(snap.ref, { stock, stockAt: serverTimestamp() });
  });
  opens.forEach((s, id) => tx.update(doc(db, "inv_open", id), {
    uses: s.uses, used: s.used, lastUsedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    ...(s.finish ? finishedFields("Empty", staff) : {}),
  }));
  newOpens.forEach((n) => {
    const snap = prodSnaps.get(n.productId);
    tx.set(n.ref, openDocData(n.productId, snap && snap.exists() ? snap.data() : { name: n.name }, n, staff, {
      uses: 1, used: n.dose, lastUsedAt: serverTimestamp(), ...(n.kind ? { kind: n.kind } : {}), ...(n.place ? { place: n.place } : {}),
      ...(n.finish ? finishedFields("Empty", staff) : {}),
    }));
  });
  out.forEach((l) => {
    if (l.kind === "vial" || l.kind === "machine") {
      const opened = l.rows.filter((r) => r.opened);
      const mc = l.kind === "machine";
      logMove(tx, staff, {
        ...late,
        type: "use", productId: l.productId, productName: l.name, unit: l.stockUnit || "vial",
        lines: opened.map((r) => ({ loc: r.from, place: r.place || "", batch: r.batch, expiry: r.expiry, delta: -1 })),
        reason: "Treatment",
        note: [`${patientName} · ${formName}`,
          mc ? `${l.total} ${l.unit} on ${l.machineName || "the machine"}` : `${l.total} ${l.unit} from the opened ${l.stockUnit || "vial"}`,
          opened.length ? `${opened.length} new ${l.stockUnit || "vial"} ${mc ? "fitted" : "opened"}` : ""].filter(Boolean).join(" · ").slice(0, 500),
      });
      return;
    }
    if (l.kind === "shared") {
      const opened = l.rows.filter((r) => r.opened);
      if (opened.length) {
        logMove(tx, staff, {
          ...late,
          type: "shared-open", productId: l.productId, productName: l.name, unit: l.unit,
          lines: opened.map((r) => ({ loc: r.from, batch: r.batch, expiry: r.expiry, delta: -1 })),
          reason: "Treatment", note: `Opened for ${patientName} · ${formName}`.slice(0, 500),
        });
      }
      return;
    }
    const moved = l.rows.filter((r) => r.taken);
    if (!moved.length) return;
    logMove(tx, staff, {
      ...late,
      ...(l.kitUid && l.kitUid !== me ? { staffUid: l.kitUid } : {}),
      type: l.kind === "kit" ? "kit-use" : "use", productId: l.productId, productName: l.name, unit: l.unit,
      lines: moved.map((r) => ({ loc: r.from, place: r.place || "", batch: r.batch, expiry: r.expiry, delta: -r.taken })),
      reason: "Treatment", note: [`${patientName} · ${formName}`,
        l.fallback ? `None in ${l.wantName || "the room"}: taken from elsewhere` : "",
        l.doseUnit && l.kind !== "kit" ? `${l.doseTotal} ${l.doseUnit} given` : "",
        l.waste ? `${l.waste} ${l.doseUnit} discarded` : ""].filter(Boolean).join(" · ").slice(0, 500),
    });
  });

  // kitUid stays on kit lines: whose kit the units came out of (a colleague's, on a paper record)
  const saved = out.map(({ fid, block, kitUid, ...l }) => ({
    ...l, ...(l.kind === "kit" && kitUid ? { kitUid } : {}), rows: l.rows.map(({ ref, ...r }) => r),
  }));
  const isShort = saved.some((l) => l.short > 0);
  tx.set(uRef, {
    submissionId, patientId: clip(patientId, 150), patientName: clip(patientName, 150), formName: clip(formName, 150),
    recordDate: KEY_RE.test(recordDate || "") ? recordDate : "", lines: saved, short: isShort,
    by: who(staff), byUid: me,
    // Paper: dated midday on the treatment day (like recordPaperUse), with when it was really entered
    ...(late.effectiveDate
      ? { source: "paper", at: Timestamp.fromDate(new Date(`${recordDate}T12:00:00`)), enteredAt: serverTimestamp() }
      : { at: serverTimestamp() }),
  });
  if (isShort) tx.set(doc(collection(db, "notify_outbox")), outboxDoc("usage.short", { usageId: uRef.id }, me));

  const answers = {};
  out.forEach(({ fid }, i) => { (answers[fid] = answers[fid] || { lines: [] }).lines.push(saved[i]); });
  return { answers, usageId: uRef.id, lines: saved };
}


// Treatment records saved without enough stock (last 30 days) that haven't been resolved yet
export async function listShortUsage() {
  const snap = await getDocs(query(collection(db, "inv_usage"), where("short", "==", true)));
  const since = Date.now() - 30 * 864e5;
  return snap.docs
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at) }; })
    .filter((u) => u.at && u.at.getTime() > since && u.resolved !== true)
    .sort((a, b) => b.at - a.at);
}

// My treatment usage (default: the last 31 days), newest first
export async function listMyUsage(days = 31) {
  const snap = await getDocs(query(collection(db, "inv_usage"), where("byUid", "==", uid())));
  const since = Date.now() - days * 864e5;
  return snap.docs
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at) }; })
    .filter((u) => u.at && u.at.getTime() > since && u.deleted !== true)
    .sort((a, b) => b.at - a.at);
}

/* ===================== Opening counts and kit checks ===================== */

export const COUNT_FREQ = { never: "Not counted", daily: "Every day", weekly: "Once a week", monthly: "Once a month" };
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Is this product due to be counted on this day?
export function countDue(p, d = new Date()) {
  if (!p || !p.active) return false;
  if (p.countFreq === "daily") return true;
  if (p.countFreq === "weekly") return d.getDay() === Number(p.countDay);
  if (p.countFreq === "monthly") {
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const want = p.countDay === "last" ? last : Math.min(Number(p.countDay) || 1, last);
    return d.getDate() === want;
  }
  return false;
}
export const countLocs = (p) => (p.countWhere === "shelf" ? ["shelf"] : p.countWhere === "jt" ? ["jt"] : ["shelf", "jt"]);

// When the opening count should be done by (inv_settings/counting)
export const COUNT_DUE_DEFAULT = "10:00";
export async function getCountSettings() {
  const s = await getDoc(doc(db, "inv_settings", "counting"));
  const d = s.exists() ? s.data() : {};
  return { dueBy: /^\d{2}:\d{2}$/.test(d.dueBy || "") ? d.dueBy : COUNT_DUE_DEFAULT };
}
export async function saveCountSettings({ dueBy }, staff) {
  if (!/^\d{2}:\d{2}$/.test(dueBy || "")) throw new Error("Choose a time.");
  await setDoc(doc(db, "inv_settings", "counting"), { dueBy, ...stamp(staff) }, { merge: true });
}

/* ===================== Opening count: walking order and saved progress ===================== */
// The order products sit in on the Shelf and in JT storage, with headings ("Fridge", "Cabinet A – top shelf").
// One order for the whole clinic: inv_settings/count_order → { shelf: [{ s: "Fridge" } | { p: productId }], jt: [...] }
function cleanOrderList(list) {
  const seen = new Set();
  const out = [];
  (Array.isArray(list) ? list : []).forEach((e) => {
    if (e && typeof e.s === "string") { const s = clip(e.s, 60); if (s) out.push({ s }); }
    else if (e && e.p) { const p = clip(e.p, 60); if (p && !seen.has(p)) { seen.add(p); out.push({ p }); } }
  });
  return out.slice(0, 800);
}

// Category orders: cats["shelf__retail"] = [...] (used when that category is picked at the count)
const ORDER_CAT_RE = /^(shelf|jt|@[a-z0-9-]{1,40})__[a-z]+$/;

export async function getCountOrder() {
  const s = await getDoc(doc(db, "inv_settings", "count_order"));
  const d = s.exists() ? s.data() : {};
  const cats = {};
  Object.entries(d.cats && typeof d.cats === "object" ? d.cats : {}).forEach(([k, v]) => {
    if (ORDER_CAT_RE.test(k)) cats[k] = cleanOrderList(v);
  });
  // Rooms and machines: "@room-3": [...]
  const places = {};
  Object.entries(d).forEach(([k, v]) => { if (/^@[a-z0-9-]{1,40}$/.test(k)) places[k] = cleanOrderList(v); });
  return { shelf: cleanOrderList(d.shelf), jt: cleanOrderList(d.jt), ...places, cats, by: String(d.updatedBy || ""), at: toDate(d.updatedAt) };
}

// cat: save it as that category's own order (an empty list goes back to the place's order)
export async function saveCountOrder(loc, list, staff, cat = "") {
  if (!/^(shelf|jt|@[a-z0-9-]{1,40})$/.test(loc)) throw new Error("Choose where this order is for.");
  if (cat && !INV_CATEGORIES.some((c) => c.key === cat)) throw new Error("Unknown category.");
  const data = cat ? { cats: { [`${loc}__${cat}`]: cleanOrderList(list) } } : { [loc]: cleanOrderList(list) };
  await setDoc(doc(db, "inv_settings", "count_order"), { ...data, ...stamp(staff) }, { merge: true });
}
// An opening count in progress ("Save and finish later"): one per day, anyone who counts can carry it on
const draftRef = (key) => doc(db, "inv_count_drafts", `opening__${key}`);

export async function getCountDraft(key = dayKey()) {
  const s = await getDoc(draftRef(key));
  if (!s.exists()) return null;
  const x = s.data() || {};
  return { ...x, savedAt: Number(x.savedAt) || 0, updatedAt: toDate(x.updatedAt) };
}

export async function saveCountDraft(draft, staff, key = dayKey()) {
  if (JSON.stringify(draft).length > 900000) throw new Error("This count is too big to save for later. Press Save count instead.");
  await setDoc(draftRef(key), {
    ...draft, kind: "opening", dateKey: key, by: who(staff), byUid: uid(), savedAt: Date.now(), updatedAt: serverTimestamp(),
  });
}

export async function deleteCountDraft(key = dayKey()) {
  await deleteDoc(draftRef(key));
}

export async function listCountsOn(key = dayKey()) {
  const snap = await getDocs(query(collection(db, "inv_counts"), where("dateKey", "==", key)));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at) };
  });
}



// One counted kit lot: unopened + units left in the opened one, against the system's numbers right now
async function countKitLine(l, ownOnly) {
  const snap = await getDoc(doc(db, "inv_kits", String(l.ref || "")));
  const k = snap.exists() ? normaliseKit(snap) : null;
  if (!k || (ownOnly && k.staffUid !== uid())) return null;
  const sealed = Math.max(0, parseInt(l.sealed, 10) || 0);
  const open = round1(Math.max(0, Number(l.open) || 0));
  const system = round1(kitUnits(k));
  const counted = round1(sealed * k.dosePer + open);
  return {
    productId: k.productId, productName: k.productName, loc: "kit", ref: k.id, batch: k.batch, expiry: k.expiry,
    staffUid: k.staffUid, staffName: k.staffName, unit: k.doseUnit, system, counted, variance: round1(counted - system),
    detail: { sealed, open, systemSealed: k.sealed, systemOpen: k.open },
    status: Math.abs(counted - system) > 0.001 ? "open" : "ok", note: "",
  };
}

// How far a kit count can be off and still be fine (Products → Edit → How it's used). d: counted − expected
export function withinKitRange(p, d) {
  const n = Number(d) || 0;
  if (Math.abs(n) < 0.05) return true;
  const short = Math.max(0, Number(p && p.kitOkShort) || 0);
  const over = Math.max(0, Number(p && p.kitOkOver) || 0);
  return n < 0 ? -n <= short + 0.001 : n <= over + 0.001;
}
// A person's kit product off by no more than its accepted range: its lines are marked "near", not "open".
// Batches that cancel each other out (total 0) stay open: that's a batch mix-up to look at.
function markKitNear(lines, products) {
  const groups = new Map();
  lines.forEach((l) => {
    if (l.loc !== "kit" || l.status !== "open") return;
    const k = `${l.staffUid}|${l.productId}`;
    groups.set(k, [...(groups.get(k) || []), l]);
  });
  groups.forEach((list) => {
    const p = products.get(list[0].productId);
    const total = round1(list.reduce((a, l) => a + (Number(l.variance) || 0), 0));
    if (!p || Math.abs(total) < 0.05 || !withinKitRange(p, total)) return;
    list.forEach((l) => { l.status = "near"; l.note = `Within the accepted range (${total > 0 ? "+" : ""}${total} ${l.unit})`; });
  });
}

// Saves a count. The system's numbers are read fresh at the moment of saving (never shown beforehand).
// Nothing changes stock. Differences either open an investigation (per the product's setting)
// or are saved as "open" for Reporting → Count differences.
// opening: lines [{ productId, loc, batch, expiry, counted }] and/or kit lines [{ kit: true, ref, sealed, open }]
// kit (an injector's own check): lines [{ ref, sealed, open }]
export async function saveCount({ kind, lines, note = "" }, staff) {
  const me = uid();
  const by = who(staff);
  const out = [];
  const isKitCheck = kind === "kit";
  const products = new Map();
  for (const l of lines.filter((x) => isKitCheck || x.kit)) {
    const line = await countKitLine(l, isKitCheck);
    if (line) out.push(line);
  }
  // A person's kit product that's off by no more than its accepted range doesn't need reviewing.
  // Only the counter's own kit: anyone else's difference still goes to Count differences for an admin.
  const mine = out.filter((l) => l.staffUid === me);
  if (mine.length) markKitNear(mine, new Map((await listProducts().catch(() => [])).map((p) => [p.id, p])));
  const shelfLines = isKitCheck ? [] : lines.filter((x) => !x.kit);
  if (shelfLines.length) {
    const [list, lots] = await Promise.all([listProducts(), listAllLots()]);
    list.forEach((p) => products.set(p.id, p));
    const lotById = new Map(lots.map((l) => [l.id, l]));
    const agg = new Map();
    const latest = Date.now() + 60000;
    shelfLines.forEach((l) => {
      const p = products.get(l.productId);
      if (!p) return;
      const loc = l.loc === "jt" ? "jt" : "shelf";
      const place = loc === "shelf" && PLACE_ID_RE.test(l.place || "") ? l.place : "";
      const batch = p.tracked ? clip(l.batch, 40) : "";
      const expiry = p.tracked && KEY_RE.test(l.expiry || "") ? l.expiry : "";
      const ref = lotId(p.id, loc, batch, expiry, place);
      const t = Number(l.countedAt) || 0;
      const a = agg.get(ref) || { p, loc, place, batch, expiry, counted: 0, countedAt: 0, note: "" };
      a.counted += Math.max(0, parseInt(l.counted, 10) || 0);
      a.countedAt = Math.max(a.countedAt, t > 0 && t <= latest ? t : 0);
      if (!a.note && l.note) a.note = clip(l.note, 300);
      agg.set(ref, a);
    });

    // Stock that moved after a line was counted (e.g. a treatment saved while counting) is taken back out,
    // so each line is compared with digital as it was at the moment it was counted
    const times = [...agg.values()].map((a) => a.countedAt).filter(Boolean);
    const moves = times.length
      ? await listMovesBetween(new Date(Math.min(...times) - 1000), new Date(latest)).catch(() => [])
      : [];
    // Invoice sales dated before today were really sold before the count, whenever they were uploaded
    const movedSince = (a) => (!a.countedAt ? 0 : moves
      .filter((m) => m.productId === a.p.id && m.at && m.at.getTime() > a.countedAt
        && !(m.effectiveDate && m.effectiveDate < dayKey()))
      .reduce((s, m) => s + (m.lines || [])
        .filter((x) => x.loc === a.loc && (x.place || "") === a.place
          && (!a.p.tracked || ((x.batch || "") === a.batch && (x.expiry || "") === a.expiry)))
        .reduce((t, x) => t + (Number(x.delta) || 0), 0), 0));

    agg.forEach((a, ref) => {
      // A batch, or a place: its own number. An untracked Main shelf: the Shelf total less what's in the places.
      const now = a.p.tracked || a.place ? ((lotById.get(ref) || {}).qty || 0)
        : Math.max(0, (a.p.stock[a.loc] || 0) - (a.loc === "shelf" ? placedQty(lots, a.p.id) : 0));
      const moved = movedSince(a);
      const system = Math.max(0, now - moved);
      const variance = a.counted - system;
      out.push({
        productId: a.p.id, productName: a.p.name, loc: a.loc, place: a.place, ref, batch: a.batch, expiry: a.expiry,
        batchLabel: a.p.batchLabel || "Batch", unit: a.p.stockUnit, system, counted: a.counted, variance,
        systemNow: now, movedSince: moved, countedAt: a.countedAt ? new Date(a.countedAt).toISOString() : "",
        status: !variance ? "ok" : needsInvestigation(a.p, variance) ? "investigating" : "open", note: "", countNote: a.note,
      });
    });
  }
  
  if (!out.length) throw new Error("Nothing was counted.");

  // One write: the count, an investigation for each difference that needs one, and its notification
  const cRef = doc(collection(db, "inv_counts"));
  const batch = writeBatch(db);
  const at = new Date().toISOString();
  const opened = [];
  out.forEach((l, i) => {
    if (l.status !== "investigating") return;
    const iRef = doc(collection(db, "inv_investigations"));
    l.investigationId = iRef.id;
    opened.push(iRef.id);
    batch.set(iRef, {
      countId: cRef.id, line: i, productId: l.productId, productName: l.productName, loc: l.loc, place: l.place || "", ref: l.ref,
      batch: l.batch, expiry: l.expiry, batchLabel: l.batchLabel || "Batch", unit: l.unit,
      digital: l.system, counted: l.counted, variance: l.variance, countNote: l.countNote || "", dateKey: dayKey(),
      status: "recount", aloneApproved: false,
      openedBy: by, openedByUid: me, openedAt: serverTimestamp(), updatedAt: serverTimestamp(),
      events: [{ at, by, action: "Opened from the opening count", note: `Counted ${l.counted}, digital ${l.system}` }],
    });
  });
  const openCount = out.filter((l) => l.status === "open").length;
  batch.set(cRef, {
    kind: isKitCheck ? "kit" : "opening", dateKey: dayKey(), lines: out, openCount,
    note: clip(note, 500), by, byUid: me, at: serverTimestamp(),
  });
  if (opened.length) {
    batch.set(doc(collection(db, "notify_outbox")), outboxDoc("investigation.opened", { ids: opened.slice(0, 40), countId: cRef.id }, me));
  }
  await batch.commit();
  if (openCount) queueNotify("count.difference", { countId: cRef.id });
  if (opened.length) pingNotify();
  // Within the accepted range: the kit record is set to what was counted, so small losses don't add up day after day
  for (let i = 0; i < out.length; i++) {
    if (out[i].status !== "near") continue;
    await resolveCountLine(cRef.id, i, { action: "accept", note: out[i].note }, staff)
      .catch((err) => console.warn("Kit difference within range not applied:", err));
  }
  return { id: cRef.id, lines: out, openCount, investigations: opened.length };
}

/* ===================== Reporting: count differences ===================== */

export const COUNT_STATUS = { open: "To review", ok: "Matched", accepted: "Accepted", explained: "Explained", investigating: "Investigating",
  baseline: "Starting stock", near: "Within range" };
// Counts with a difference still to review, or every count from a date on (dateKey "YYYY-MM-DD")
export async function listCounts({ from = "", openOnly = false } = {}) {
  const col = collection(db, "inv_counts");
  const snap = await getDocs(openOnly ? query(col, where("openCount", ">", 0)) : query(col, where("dateKey", ">=", from || "0000")));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], openCount: Number(x.openCount) || 0, at: toDate(x.at) };
  }).sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0));
}

// Accept: applies the difference to today's stock (not "set to the counted number": stock may have moved since).
// Explain: a note only. Either way the line is closed once, inside one transaction.
export async function resolveCountLine(countId, index, { action, note = "" }, staff) {
  const accept = action === "accept";
  const text = clip(note, 500);
  if (!accept && !text) throw new Error("Add a note explaining the difference.");
  const by = who(staff);
  const cRef = doc(db, "inv_counts", countId);
  await runTransaction(db, async (tx) => {
    const cSnap = await tx.get(cRef);
    if (!cSnap.exists()) throw new Error("This count no longer exists.");
    const lines = (Array.isArray(cSnap.data().lines) ? cSnap.data().lines : []).map((l) => ({ ...l }));
    const l = lines[index];
    if (!l) throw new Error("This line no longer exists. Reload and try again.");
    if (l.status !== "open" && l.status !== "near") throw new Error("Someone has already reviewed this difference. Reload to see it.");
    const diff = Number(l.variance) || 0;

    if (accept && diff) {
      if (l.loc === "kit") {
        // Kits: unopened and opened-vial differences are applied separately
        const kRef = doc(db, "inv_kits", String(l.ref || ""));
        const kSnap = await tx.get(kRef);
        if (!kSnap.exists()) throw new Error("This kit item no longer exists.");
        const k = kSnap.data();
        const d = l.detail || {};
        const dS = (parseInt(d.sealed, 10) || 0) - (parseInt(d.systemSealed, 10) || 0);
        const dO = round1((Number(d.open) || 0) - (Number(d.systemOpen) || 0));
        const sealed = (parseInt(k.sealed, 10) || 0) + dS;
        const open = round1((Number(k.open) || 0) + dO);
        if (sealed < 0 || open < 0) {
          throw new Error(`${l.staffName || "The injector"}'s kit has changed since this count. Ask them to do a kit check, then review that one instead.`);
        }
        tx.update(kRef, { sealed, open, updatedAt: serverTimestamp() });
        logMove(tx, staff, {
          type: "kit-count", productId: l.productId, productName: l.productName, unit: l.unit,
          staffUid: l.staffUid || "", deltaUnits: diff,   // whose kit, and by how much (for Kit reconciliation)
          lines: dS ? [{ loc: "kit", batch: l.batch || "", expiry: l.expiry || "", delta: dS }] : [],
          reason: l.status === "near" ? "Within the accepted range" : "Count difference accepted", ref: countId,
          note: [`${l.staffName || "Injector"}'s kit`, `${diff > 0 ? "+" : ""}${diff} ${l.unit}`, text].filter(Boolean).join(" · "),
        });
      } else {
        const loc = l.loc === "jt" ? "jt" : "shelf";
        const pRef = doc(db, "inv_products", l.productId);
        const lRef = doc(db, "inv_lots", String(l.ref || ""));
        const pSnap = await tx.get(pRef);
        const lSnap = await tx.get(lRef);
        if (!pSnap.exists()) throw new Error("This product no longer exists.");
        const p = pSnap.data();
        const s = p.stock || {};
        const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
        const lotHave = lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0;
        const have = p.tracked === true || l.place ? lotHave : stock[loc];
        if (have + diff < 0) {
          throw new Error(`Stock has been used since this count: only ${have} left in ${locLabel(loc)}, so ${-diff} can't be removed. Do a fresh count instead.`);
        }
        stock[loc] = Math.max(0, stock[loc] + diff);
        tx.set(lRef, {
          productId: l.productId, loc, batch: l.batch || "", expiry: l.expiry || "", qty: Math.max(0, lotHave + diff),
          updatedAt: serverTimestamp(), ...(lSnap.exists() ? {} : { createdAt: serverTimestamp() }),
        }, { merge: true });
        tx.update(pRef, { stock, stockAt: serverTimestamp() });
        logMove(tx, staff, {
          type: "count", productId: l.productId, productName: l.productName, unit: l.unit,
          lines: [{ loc, place: l.place || "", batch: l.batch || "", expiry: l.expiry || "", delta: diff }],
          reason: "Count difference accepted", note: text, ref: countId,
        });
      }
    }

    const at = new Date().toISOString();
    lines[index] = { ...l, status: accept ? "accepted" : "explained", note: text, resolvedBy: by, resolvedByUid: uid(), resolvedAt: at };
    tx.update(cRef, {
      lines, openCount: lines.filter((x) => x.status === "open").length, updatedAt: serverTimestamp(), updatedBy: by,
      events: arrayUnion({ at, by, action: accept ? "Accepted" : "Explained", note: `${l.productName} · ${locLabel(l.loc)}${text ? ` · ${text}` : ""}`.slice(0, 300) }),
    });
  });
}


/* ===================== Fixing a count difference from the product window ===================== */
// For each counted batch: what was counted, what really happened since (corrections such as counts and starting stock
// are left out, the same rule as Day by day), what should be there now, and digital now. Nothing is changed.
const FIX_MOVE_TYPES = ["count", "baseline", "investigation", "tracking"];
const isFixMove = (m) => FIX_MOVE_TYPES.includes(m.type) || (m.type === "undo" && m.undoKind === "fix");

export async function countFixPlan(productId, countId, loc) {
  const place = loc === "jt" ? "jt" : "shelf";
  const [cSnap, pSnap, lots, moves] = await Promise.all([
    getDoc(doc(db, "inv_counts", countId)),
    getDoc(doc(db, "inv_products", productId)),
    listLotsForProduct(productId),
    listMoves({ productId, max: 2000 }),
  ]);
  if (!cSnap.exists()) throw new Error("That count no longer exists.");
  if (!pSnap.exists()) throw new Error("This product no longer exists.");
  const product = normaliseProduct(pSnap);
  const c = cSnap.data() || {};
  const countAt = toDate(c.at);
  const dateKey = String(c.dateKey || "");
  const base = (Array.isArray(c.lines) ? c.lines : []).map((l, index) => ({ l, index }))
    .filter(({ l }) => l.productId === productId && l.loc === place);
  if (!base.length) throw new Error("That count doesn't include this product any more.");

  const sameLot = (x, l) => (x.place || "") === (l.place || "")
    && (!product.tracked || ((x.batch || "") === (l.batch || "") && (x.expiry || "") === (l.expiry || "")));
  const onPlace = (m, test) => (m.lines || []).filter((x) => x.loc === place && test(x))
    .reduce((a, x) => a + (Number(x.delta) || 0), 0);
  const after = moves.filter((m) => countAt && m.at && m.at > countAt).sort((a, b) => a.at - b.at);
  // Entered after the count but dated before its day: it happened before the count, so the count already shows it
  const real = after.filter((m) => !isFixMove(m)
    && (KEY_RE.test(m.effectiveDate || "") ? m.effectiveDate : dayKey(m.at)) >= dateKey);

  const lines = base.map(({ l, index }) => {
    const since = real.reduce((a, m) => a + onPlace(m, (x) => sameLot(x, l)), 0);
    const counted = Number(l.counted) || 0;
    const lot = lots.find((x) => x.id === l.ref);
    return {
      index, ref: String(l.ref || ""), place: String(l.place || ""), batch: String(l.batch || ""), expiry: String(l.expiry || ""),
      status: String(l.status || ""), investigationId: String(l.investigationId || ""),
      counted, system: Number(l.system) || 0, since, should: Math.max(0, counted + since),
      digital: product.tracked || l.place ? (lot ? lot.qty : 0)
        : Math.max(0, product.stock[place] - (place === "shelf" ? placedQty(lots, productId) : 0)),
    };
  });
  const anyLot = (x) => lines.some((l) => sameLot(x, l));
  const describe = (m) => ({ at: m.at, label: MOVE_TYPES[m.type] || m.type, by: String(m.by || ""),
    note: [m.reason, m.note].filter(Boolean).join(" · "), delta: onPlace(m, anyLot) });
  const sum = (k) => lines.reduce((a, l) => a + l[k], 0);
  return {
    product, countId, dateKey, at: countAt, by: String(c.by || ""), loc: place, lines,
    items: real.map(describe).filter((x) => x.delta),
    fixes: after.filter(isFixMove).map(describe).filter((x) => x.delta),
    counted: sum("counted"), system: sum("system"), sinceTotal: sum("since"), should: sum("should"), digital: sum("digital"),
    investigating: lines.some((l) => l.status === "investigating"),
  };
}

// Count lines dealt with outside an investigation. Only lines still to review change.
export async function closeCountLines(countId, marks, staff) {
  if (!marks || !marks.length) return 0;
  const by = who(staff);
  const me = uid();
  const ref = doc(db, "inv_counts", countId);
  let n = 0;
  await runTransaction(db, async (tx) => {
    n = 0;
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error("This count no longer exists.");
    const lines = (Array.isArray(s.data().lines) ? s.data().lines : []).map((l) => ({ ...l }));
    const at = new Date().toISOString();
    marks.forEach((m) => {
      const l = lines[m.index];
      if (!l || l.status !== "open") return;
      lines[m.index] = { ...l, status: m.status === "accepted" ? "accepted" : "explained", applied: Number(m.applied) || 0,
        note: clip(m.note, 500), resolvedBy: by, resolvedByUid: me, resolvedAt: at };
      n++;
    });
    if (!n) return;
    tx.update(ref, {
      lines, openCount: lines.filter((l) => l.status === "open").length, updatedAt: serverTimestamp(), updatedBy: by,
      events: arrayUnion({ at, by, action: "Fixed from the product window", note: `${n} line${n === 1 ? "" : "s"}` }),
    });
  });
  return n;
}

// action: "set" (digital → what should be there now), "keep" (digital is right: a note is needed),
// or "sorted" (it already matches). The lines still to review are closed either way.
// "set" is logged as a stock count, so it can be undone from Activity.
export async function fixCountDifference(plan, { action, note = "" }, staff) {
  const text = clip(note, 300);
  if (plan.investigating) throw new Error("This difference is being investigated, so it's closed from the investigation.");
  if (action === "keep" && !text) throw new Error("Add a note saying why digital is right.");
  let changed = 0;
  if (action === "set") {
    const targets = plan.lines.filter((l) => l.should !== l.digital)
      .map((l) => ({ loc: plan.loc, place: l.place || "", batch: l.batch, expiry: l.expiry, qty: l.should }));
    if (targets.length) {
      changed = await setStartingStock(plan.product, targets, staff, {
        type: "count", reason: "Count difference fixed",
        note: [`Counted ${plan.counted} on ${plan.dateKey}`,
          plan.sinceTotal ? `${plan.sinceTotal > 0 ? "+" : ""}${plan.sinceTotal} since` : "", text].filter(Boolean).join(" · "),
      });
    }
  }
  const why = action === "set" ? `Fixed: digital set to what should be there (${plan.should})`
    : action === "keep" ? `Digital kept at ${plan.digital}: the count was wrong`
    : "Digital already matched what should be there";
  await closeCountLines(plan.countId, plan.lines.map((l) => ({
    index: l.index, status: action === "set" && l.should !== l.digital ? "accepted" : "explained",
    applied: action === "set" ? l.should - l.digital : 0, note: [why, text].filter(Boolean).join(" · "),
  })), staff);
  return { changed };
}

/* ===================== Starting stock: make digital match a day's opening count ===================== */
// From then on every count difference is a real one. For each product + place + batch the latest count
// that day wins, and its difference is applied to stock now (like Accept: stock may have moved since).
// Kits aren't touched: they keep their own history (Kit reconciliation).
// Safe to run again: each count line has a fixed activity id, so it's never applied twice.

const baselineMoveId = (countId, index) => `baseline__${countId}__${index}`;

export async function getBaseline() {
  const s = await getDoc(doc(db, "inv_settings", "counting"));
  const b = s.exists() ? s.data().baseline : null;
  return b && KEY_RE.test(b.dateKey || "")
    ? { dateKey: b.dateKey, by: String(b.by || ""), at: toDate(b.at), changed: Number(b.changed) || 0,
        manual: b.manual === true, cleared: Number(b.cleared) || 0 } : null;
}

// What setting the starting stock would do. Nothing is changed.
export async function baselinePlan(key = dayKey()) {
  const [today, products, openCounts, openInvs] = await Promise.all([
    listCountsOn(key), listProducts(), listCounts({ openOnly: true }), listInvestigations({ open: true }),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const invById = new Map(openInvs.map((x) => [x.id, x])); // only open ones: a closed one has been dealt with

  // The latest count of each spot today; earlier counts of the same spot are set aside
  const latest = new Map();
  const earlier = [];
  today.filter((c) => c.kind === "opening")
    .sort((a, b) => (a.at ? a.at.getTime() : 0) - (b.at ? b.at.getTime() : 0))
    .forEach((c) => c.lines.forEach((line, index) => {
      if (line.loc === "kit" || !byId.has(line.productId)) return;
      const prev = latest.get(line.ref);
      if (prev) earlier.push(prev);
      latest.set(line.ref, { countId: c.id, index, line, product: byId.get(line.productId) });
    }));

  const items = [...latest.values()].map((x) => {
    const l = x.line;
    const inv = l.status === "investigating" ? invById.get(l.investigationId) || null : null;
    let diff = 0;
    if (l.status === "open" || l.status === "explained") diff = Number(l.variance) || 0;
    else if (inv) diff = Number(inv.recount ? inv.recount.variance : l.variance) || 0; // a recount is fresher
    return {
      ...x, loc: l.loc === "jt" ? "jt" : "shelf", diff, invId: inv ? inv.id : "",
      state: diff ? "change" : l.status === "ok" ? "match" : "done",
    };
  });

  const earlierOpen = earlier.filter((x) => x.line.status === "open"
    || (x.line.status === "investigating" && invById.has(x.line.investigationId)));
  const olderLines = openCounts.filter((c) => (c.dateKey || "") < key)
    .flatMap((c) => c.lines.map((line, index) => ({ countId: c.id, index, line })).filter((x) => x.line.status === "open"));
  const todayInv = new Set([...items, ...earlierOpen].map((x) => x.line.investigationId).filter(Boolean));
  const olderInvs = openInvs.filter((x) => !todayInv.has(x.id) && (x.dateKey || "") < key);
  const counted = new Set(items.map((x) => x.product.id));
  const notCounted = products.filter((p) => p.active && !counted.has(p.id) && (p.stock.shelf > 0 || p.stock.jt > 0));
  return { key, items, earlier: earlierOpen, olderLines, olderInvs, notCounted };
}

// One product's changes in one transaction: batches, the product total and the activity log together
async function baselineProduct(list, key, staff, applied) {
  const p = list[0].product;
  const pRef = doc(db, "inv_products", p.id);
  const by = who(staff);
  const me = uid();
  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) return;
    const reads = [];
    for (const x of list) {
      const mRef = doc(db, "inv_moves", baselineMoveId(x.countId, x.index));
      const lRef = doc(db, "inv_lots", String(x.line.ref || ""));
      reads.push({ x, mRef, lRef, m: await tx.get(mRef), l: await tx.get(lRef) });
    }

    // ---- Writes ----
    const pd = pSnap.data();
    const s = pd.stock || {};
    const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
    let touched = false;
    reads.forEach(({ x, mRef, lRef, m, l }) => {
      const k = `${x.countId}:${x.index}`;
      if (m.exists()) { applied.set(k, Number(m.data().applied) || 0); return; } // done on an earlier run
      const lotHave = l.exists() ? Number(l.data().qty) || 0 : 0;
      const have = pd.tracked === true || x.line.place ? lotHave : stock[x.loc];
      const delta = Math.max(-have, x.diff); // never below zero
      stock[x.loc] = Math.max(0, stock[x.loc] + delta);
      tx.set(lRef, {
        productId: p.id, loc: x.loc, batch: x.line.batch || "", expiry: x.line.expiry || "", qty: Math.max(0, lotHave + delta),
        updatedAt: serverTimestamp(), ...(l.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      tx.set(mRef, {
        type: "baseline", productId: p.id, productName: String(pd.name || p.name), unit: String(pd.stockUnit || p.stockUnit),
        lines: [{ loc: x.loc, place: x.line.place || "", batch: x.line.batch || "", expiry: x.line.expiry || "", delta }],
        reason: "Starting stock set", ref: x.countId, applied: delta,
        note: [`Counted ${x.line.counted} on ${key}`, delta !== x.diff ? `only ${-delta} could be taken off` : ""].filter(Boolean).join(" · "),
        by, byUid: me, at: serverTimestamp(),
      });
      applied.set(k, delta);
      touched = true;
    });
    if (touched) tx.update(pRef, { stock, stockAt: serverTimestamp() });
  });
}

// Runs a plan from baselinePlan. closeOlder: also close differences and investigations from before that day.
export async function setBaseline(plan, { closeOlder = true } = {}, staff, onProgress = () => {}) {
  const by = who(staff);
  const me = uid();
  const at = new Date().toISOString();
  const changes = plan.items.filter((x) => x.state === "change");
  const applied = new Map(); // "countId:index" → what was actually applied

  // 1. Stock: one transaction per product, a few at a time
  const byProduct = new Map();
  changes.forEach((x) => byProduct.set(x.product.id, [...(byProduct.get(x.product.id) || []), x]));
  const groups = [...byProduct.values()];
  for (let i = 0; i < groups.length; i += 4) {
    onProgress(`Updating stock… ${i} of ${groups.length}`);
    await Promise.all(groups.slice(i, i + 4).map((g) => baselineProduct(g, plan.key, staff, applied)));
  }

  // 2. Investigations
  const inv = new Map();
  changes.filter((x) => x.invId).forEach((x) => inv.set(x.invId, {
    applied: applied.get(`${x.countId}:${x.index}`) || 0, note: "Starting stock set from this count.",
  }));
  plan.earlier.forEach((x) => {
    const id = x.line.investigationId;
    if (id && !inv.has(id)) inv.set(id, { applied: 0, note: "A later count that day was used for the starting stock." });
  });
  if (closeOlder) plan.olderInvs.forEach((x) => {
    if (!inv.has(x.id)) inv.set(x.id, { applied: 0, note: "Closed when the starting stock was set. Stock wasn't changed." });
  });
  onProgress("Closing investigations…");
  const invIds = [...inv.keys()];
  for (let i = 0; i < invIds.length; i += 400) {
    const b = writeBatch(db);
    invIds.slice(i, i + 400).forEach((id) => {
      const v = inv.get(id);
      b.update(doc(db, "inv_investigations", id), {
        status: "closed", outcome: "baseline", outcomeNote: v.note, applied: v.applied,
        closedAt: serverTimestamp(), closedBy: by, closedByUid: me, updatedAt: serverTimestamp(),
        events: arrayUnion({ at, by, action: "Closed: starting stock set",
          note: v.applied ? `Adjusted by ${v.applied > 0 ? "+" : ""}${v.applied}` : "Stock not changed" }),
      });
    });
    await b.commit();
  }

  // 3. The count lines
  const marks = new Map(); // countId → Map(index → { applied, note })
  const mark = (x, n, note) => {
    const m = marks.get(x.countId) || new Map();
    m.set(x.index, { applied: n, note });
    marks.set(x.countId, m);
  };
  changes.forEach((x) => mark(x, applied.get(`${x.countId}:${x.index}`) || 0, "Starting stock set"));
  plan.earlier.forEach((x) => mark(x, 0, "A later count that day was used"));
  if (closeOlder) plan.olderLines.forEach((x) => mark(x, 0, "Before the starting stock"));
  onProgress("Updating the counts…");
  const entries = [...marks];
  for (let i = 0; i < entries.length; i += 5) {
    await Promise.all(entries.slice(i, i + 5).map(([countId, m]) => runTransaction(db, async (tx) => {
      const ref = doc(db, "inv_counts", countId);
      const s = await tx.get(ref);
      if (!s.exists()) return;
      const lines = (Array.isArray(s.data().lines) ? s.data().lines : []).map((l) => ({ ...l }));
      m.forEach((v, idx) => {
        const l = lines[idx];
        if (!l || ["ok", "accepted", "baseline"].includes(l.status)) return;
        lines[idx] = { ...l, status: "baseline", applied: v.applied, note: v.note, resolvedBy: by, resolvedByUid: me, resolvedAt: at };
      });
      tx.update(ref, {
        lines, openCount: lines.filter((l) => l.status === "open").length, updatedAt: serverTimestamp(), updatedBy: by,
        events: arrayUnion({ at, by, action: "Starting stock set", note: plan.key }),
      });
    })));
  }

  // 4. The "counting from" date
  await setDoc(doc(db, "inv_settings", "counting"), {
    baseline: { dateKey: plan.key, at: serverTimestamp(), by, byUid: me, changed: changes.length },
  }, { merge: true });

  return { changed: changes.length, investigations: inv.size };
}

/* ---------- Counting from a day, without changing stock ---------- */
// For when digital was set another way (base counts, Update digital count). Differences still to review from
// before that day can be cleared at the same time: they're marked Explained with the note, so stock doesn't change
// and later corrections (late invoices, paper records) leave them alone.
// includeDay: also clear that day's counts (e.g. counted this morning, before digital was reset).
export async function setCountingFrom(dateKey, { clear = true, includeDay = false, note = "" } = {}, staff, onProgress = () => {}) {
  if (!KEY_RE.test(dateKey || "") || dateKey > dayKey()) throw new Error("Choose the day counting starts from. It can't be in the future.");
  const text = clip(note, 300) || `Before counting started on ${dateKey}: the numbers weren't reliable yet.`;
  const by = who(staff);
  const me = uid();
  const at = new Date().toISOString();
  let cleared = 0;
  if (clear) {
    const old = (await listCounts({ openOnly: true }))
      .filter((c) => !c.superseded && (includeDay ? (c.dateKey || "") <= dateKey : (c.dateKey || "") < dateKey));
    for (let i = 0; i < old.length; i += 5) {
      onProgress(`Clearing… ${i} of ${old.length} counts`);
      const done = await Promise.all(old.slice(i, i + 5).map((c) => runTransaction(db, async (tx) => {
        const ref = doc(db, "inv_counts", c.id);
        const s = await tx.get(ref);
        if (!s.exists()) return 0;
        let n = 0;
        const lines = (Array.isArray(s.data().lines) ? s.data().lines : []).map((l) => {
          if (l.status !== "open") return l;
          n++;
          return { ...l, status: "explained", note: text, cleared: true, resolvedBy: by, resolvedByUid: me, resolvedAt: at };
        });
        if (!n) return 0;
        tx.update(ref, {
          lines, openCount: lines.filter((l) => l.status === "open").length, updatedAt: serverTimestamp(), updatedBy: by,
          events: arrayUnion({ at, by, action: "Cleared: before counting started", note: `${n} line${n === 1 ? "" : "s"} · ${dateKey}` }),
        });
        return n;
      })));
      cleared += done.reduce((a, n) => a + n, 0);
    }
  }
  await setDoc(doc(db, "inv_settings", "counting"), {
    baseline: { dateKey, at: serverTimestamp(), by, byUid: me, changed: 0, manual: true, cleared },
  }, { merge: true });
  return { cleared };
}

/* ---------- Starting stock typed in (products not in the opening count) ---------- */
// Sets each place / batch to what's physically there now. targets: [{ loc, batch, expiry, qty }].
// The difference is worked out inside the transaction, so stock that moved a moment ago is respected.
// Logged as "Starting stock set". Returns how many places changed.
export async function setStartingStock(product, targets, staff, { type = "baseline", reason = "Starting stock set", note = "Typed in" } = {}) {
  const byUid = uid();
  const want = new Map();
  (targets || []).forEach((t) => {
    const qty = parseInt(t.qty, 10);
    if (!(qty >= 0)) return;
    const loc = t.loc === "jt" ? "jt" : "shelf";
    const batch = product.tracked ? clip(t.batch, 40) : "";
    const expiry = product.tracked && KEY_RE.test(t.expiry || "") ? t.expiry : "";
    if (product.tracked && (!batch || !expiry)) {
      throw new Error(`${product.name}: each ${batchName(product).toLowerCase()} needs its number and expiry date.`);
    }
    // place given (even ""): that exact spot. Not given: the storage's whole total, with any difference on the Main shelf.
    const exact = t.place !== undefined && t.place !== null;
    const place = exact && loc === "shelf" && PLACE_ID_RE.test(t.place || "") ? t.place : "";
    want.set(lotId(product.id, loc, batch, expiry, place), { loc, batch, expiry, qty, place, exact });
  });
  if (!want.size) return 0;
  const placed = product.tracked ? 0 : placedQty(await listLotsForProduct(product.id), product.id);

  const pRef = doc(db, "inv_products", product.id);
  let changed = 0;
  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error(`${product.name} no longer exists.`);
    const snaps = new Map();
    for (const id of want.keys()) snaps.set(id, await tx.get(doc(db, "inv_lots", id)));

    // ---- Writes ----
    const pd = pSnap.data();
    const s = pd.stock || {};
    const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
    const tracked = pd.tracked === true;
    const lines = [];
    want.forEach((w, id) => {
      const snap = snaps.get(id);
      const lotHave = snap.exists() ? Number(snap.data().qty) || 0 : 0;
      const have = tracked || w.place ? lotHave
        : w.exact ? Math.max(0, stock[w.loc] - (w.loc === "shelf" ? placed : 0)) : stock[w.loc];
      const delta = w.qty - have;
      if (!delta) return;
      if (!tracked && !w.place && lotHave + delta < 0) {
        throw new Error(`${product.name}: some of it is kept in rooms or machines. Count it by place instead.`);
      }
      stock[w.loc] = Math.max(0, stock[w.loc] + delta);
      tx.set(snap.ref, {
        productId: product.id, loc: w.loc, place: w.place, batch: w.batch, expiry: w.expiry,
        qty: tracked || w.place ? w.qty : lotHave + delta,
        updatedAt: serverTimestamp(), ...(snap.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      lines.push({ loc: w.loc, place: w.place, batch: w.batch, expiry: w.expiry, delta });
    });
    changed = lines.length;
    if (!lines.length) return;
    tx.update(pRef, { stock, stockAt: serverTimestamp() });
    tx.set(doc(collection(db, "inv_moves")), {
      type: type === "count" ? "count" : "baseline", productId: product.id, productName: String(pd.name || product.name),
      unit: String(pd.stockUnit || product.stockUnit), lines, reason: clip(reason, 60), note: clip(note, 500), ref: "",
      by: who(staff), byUid, at: serverTimestamp(),
    });
  });
  return changed;
}


/* ===================== Reporting: usage and wastage over a date range ===================== */

// Treatment usage between two dates (from inclusive, to exclusive), newest first
export async function listUsageBetween(from, to) {
  const snap = await getDocs(query(collection(db, "inv_usage"), where("at", ">=", from), where("at", "<", to)));
  return snap.docs
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at) }; })
    .filter((u) => u.deleted !== true)
    .sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0));
}


/* ===================== Reporting: kit reconciliation and saved short ===================== */

export const KIT_MOVE_TYPES = ["kit-take", "kit-return", "kit-discard", "kit-use", "kit-count", "kit-correct"];

// Every kit movement ever (oldest first). Borrowing comes from inv_loans instead.
export async function listKitMoves() {
  const snap = await getDocs(query(collection(db, "inv_moves"), where("type", "in", KIT_MOVE_TYPES)));
  return snap.docs
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at) }; })
    .sort((a, b) => (a.at ? a.at.getTime() : 0) - (b.at ? b.at.getTime() : 0));
}

// Every borrow between injectors
export async function listAllLoans() {
  const snap = await getDocs(collection(db, "inv_loans"));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { id: d.id, ...x, units: Number(x.units) || 0, status: LOAN_STATUS[x.status] ? x.status : "unconfirmed",
      createdAt: toDate(x.createdAt) };
  });
}

// Every treatment record saved short (newest first), resolved or not
export async function listShortAll() {
  const snap = await getDocs(query(collection(db, "inv_usage"), where("short", "==", true)));
  return snap.docs
    .map((d) => { const x = d.data() || {}; return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [],
      at: toDate(x.at), resolvedAt: toDate(x.resolvedAt), resolved: x.resolved === true }; })
    .sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0));
}

// Marks a saved-short record as sorted out, with a note. Only once.
export async function resolveShort(id, note, staff) {
  const text = clip(note, 500);
  if (!text) throw new Error("Add a note saying how it was sorted out.");
  const ref = doc(db, "inv_usage", id);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error("This record no longer exists.");
    if (s.data().resolved === true) throw new Error("Someone has already resolved this. Reload to see it.");
    tx.update(ref, { resolved: true, resolvedNote: text, resolvedBy: who(staff), resolvedByUid: uid(), resolvedAt: serverTimestamp() });
  });
}

/* ===================== Correcting a treatment's usage ===================== */

export async function getUsage(id) {
  const s = await getDoc(doc(db, "inv_usage", id));
  if (!s.exists()) return null;
  const x = s.data() || {};
  return { id: s.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at),
    corrections: Array.isArray(x.corrections) ? x.corrections : [] };
}

// What a correction does to one row. diff = new amount − recorded amount.
// Less used: anything still short is cleared first, the rest goes back to stock.
// More used: all of it comes from stock (what was short stays short).
// Returns move: + taken from stock now, − given back.
export function correctionMove(row, newAmount, kit) {
  const amount = Number(row.amount) || 0;
  const taken = Number(row.taken) || 0;
  const diff = kit ? round1(newAmount - amount) : Math.round(newAmount - amount);
  if (diff >= 0) return { move: diff, clearsShort: 0 };
  const clearsShort = Math.min(Math.max(0, amount - taken), -diff);
  const back = -diff - clearsShort;
  return { move: kit ? -round1(back) : -Math.round(back), clearsShort: kit ? round1(clearsShort) : clearsShort };
}
// An opened vial after its used amount changed: finished when it's empty, back to open when units were put back
function openStatusFields(s, staff) {
  const full = s.size > 0 && s.used >= s.size - 0.05;
  if (full && !s.finished) return finishedFields("Empty", staff);
  if (!full && s.finished && s.reason === "Empty") {
    return { status: "open", finishReason: "", finishNote: "", finishedAt: null, finishedBy: "", finishedByUid: "" };
  }
  return {};
}
// changes: [{ li, ri, amount, dose }] (line and row index on the usage record)
// One transaction: kit / batch / product totals, the activity log, and the usage record (original kept).
export async function correctUsage(id, changes, reason, staff) {
  const why = clip(reason, 300);
  if (!why) throw new Error("Add a reason for the correction.");
  const me = uid();
  const by = who(staff);
  const uRef = doc(db, "inv_usage", id);

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const uSnap = await tx.get(uRef);
    if (!uSnap.exists()) throw new Error("This record no longer exists.");
    const u = uSnap.data();
    const owner = String(u.byUid || "");
    const ownerName = String(u.by || "the injector");
    const lines = (Array.isArray(u.lines) ? u.lines : []).map((l) => ({ ...l, rows: (l.rows || []).map((r) => ({ ...r })) }));

    const work = [];
    for (const c of changes || []) {
      const l = lines[c.li];
      const r = l && l.rows[c.ri];
      if (!r) throw new Error("This record has changed. Reload and try again.");
      if (l.kind === "shared") throw new Error(`${l.name} is shared across patients, so its uses can't be corrected here.`);
      const kit = l.kind === "kit";
      const vial = l.kind === "vial" || l.kind === "machine";      // a kit product used from an opened vial in JT storage / on the Shelf
      const dosey = kit || vial;           // amounts in dose units (e.g. units of Xeomin), one decimal
      const amount = dosey ? round1(Math.max(0, Number(c.amount) || 0)) : Math.max(0, Math.round(Number(c.amount) || 0));
      const dose = dosey ? amount : l.doseUnit ? Math.round(Math.max(0, Number(c.dose) || 0) * 100) / 100 : 0;
      const same = amount === (Number(r.amount) || 0) && (dosey || !l.doseUnit || dose === (Number(r.dose) || 0));
      if (!same) work.push({ l, r, kit, vial, amount, dose, ...correctionMove(r, amount, dosey) });
    }
    if (!work.length) throw new Error("Nothing has changed.");

    const prodSnaps = new Map(), kitSnaps = new Map(), lotSnaps = new Map(), openSnaps = new Map();
    for (const w of work) {
      const pid = w.l.productId;
      if (pid && !prodSnaps.has(pid)) prodSnaps.set(pid, await tx.get(doc(db, "inv_products", pid)));
      if (!w.move) continue;
      if (w.vial) {
        w.ref = String(w.r.openId || "");
        if (!w.ref) throw new Error(`${w.l.name}: this line was saved short, so it isn't in any opened vial yet. Use Batch / stock… to take it out of one.`);
        if (!openSnaps.has(w.ref)) openSnaps.set(w.ref, await tx.get(doc(db, "inv_open", w.ref)));
      } else if (w.kit) {
        w.kitOwner = String(w.l.kitUid || owner);   // a colleague's kit, if it came from theirs
        w.ref = kitId(w.kitOwner, pid, w.r.batch, w.r.expiry);
        if (!kitSnaps.has(w.ref)) kitSnaps.set(w.ref, await tx.get(doc(db, "inv_kits", w.ref)));
      } else {
        w.loc = w.r.from === "jt" ? "jt" : "shelf";
        w.ref = lotId(pid, w.loc, w.r.batch, w.r.expiry, w.r.place || "");
        if (!lotSnaps.has(w.ref)) lotSnaps.set(w.ref, await tx.get(doc(db, "inv_lots", w.ref)));
      }
    }

    // ---- Work out the stock changes ----
    const kits = new Map(), lots = new Map(), opens = new Map(), stockDelta = new Map();
    work.forEach((w) => {
      const pid = w.l.productId;
      const where = w.r.batch ? ` (${w.l.batchLabel || "Batch"} ${w.r.batch})` : "";
      if (w.move && w.vial) {
        // The units come out of (or go back into) the opened vial they were taken from. Vials on the Shelf don't change.
        const snap = openSnaps.get(w.ref);
        if (!snap || !snap.exists()) throw new Error(`${w.l.name}: that opened vial no longer exists.`);
        const d = snap.data();
        const s = opens.get(w.ref) || { size: Number(d.size) || 0, used: round1(d.used), finished: d.status === "finished", reason: String(d.finishReason || "") };
        if (w.move > 0 && s.size && w.move > s.size - s.used + 0.001) {
          throw new Error(`${w.l.name}: that opened vial only has ${round1(s.size - s.used)} ${w.l.unit} left${where}. Record the rest with Batch / stock…`);
        }
        s.used = round1(Math.max(0, s.used + w.move));
        opens.set(w.ref, s);
      } else if (w.move && w.kit) {
        const snap = kitSnaps.get(w.ref);
        if (!snap || !snap.exists()) throw new Error(`${w.l.name}: this batch isn't in ${ownerName}'s kit any more. Do a kit check instead.`);
        const d = snap.data();
        const s = kits.get(w.ref) || { sealed: parseInt(d.sealed, 10) || 0, open: round1(d.open), dosePer: Number(d.dosePer) || 0 };
        if (w.move > 0) {
          while (w.move > s.open + 0.001 && s.sealed > 0 && s.dosePer > 0) { s.sealed -= 1; s.open = round1(s.open + s.dosePer); }
          if (w.move > s.open + 0.001) {
            throw new Error(`${w.l.name}: ${ownerName}'s kit only has ${round1(s.sealed * s.dosePer + s.open)} ${w.l.unit} left${where}. Do a kit check first.`);
          }
        }
        s.open = round1(s.open - w.move); // a negative move puts units back in the opened vial
        kits.set(w.ref, s);
      } else if (w.move) {
        const snap = lotSnaps.get(w.ref);
        const s = lots.get(w.ref) || { qty: snap && snap.exists() ? Number(snap.data().qty) || 0 : 0, exists: !!(snap && snap.exists()),
          productId: pid, loc: w.loc, batch: w.r.batch || "", expiry: w.r.expiry || "" };
        if (w.move > s.qty) {
          throw new Error(`${w.l.name}: only ${plural(s.qty, w.l.unit)} left in ${locLabel(w.loc)}${where}. Do a count first.`);
        }
        s.qty -= w.move;
        lots.set(w.ref, s);
        const sd = stockDelta.get(pid) || { shelf: 0, jt: 0 };
        sd[w.loc] -= w.move;
        stockDelta.set(pid, sd);
      }

      // The row itself
      const p = prodSnaps.get(pid);
      const per = p && p.exists() ? Number(p.data().dosePer) || 0 : 0;
      w.before = { amount: Number(w.r.amount) || 0, dose: Number(w.r.dose) || 0 };
      w.r.amount = w.amount;
      w.r.taken = w.kit || w.vial ? round1((Number(w.r.taken) || 0) + w.move) : (Number(w.r.taken) || 0) + w.move;
      w.r.dose = w.dose;
      w.r.waste = !w.kit && !w.vial && per && w.dose ? Math.max(0, Math.round((w.amount * per - w.dose) * 100) / 100) : 0;
    });

    // Line totals, the same way the treatment form works them out
    new Set(work.map((w) => w.l)).forEach((l) => {
      l.total = round1(l.rows.reduce((a, r) => a + (Number(r.amount) || 0), 0));
      l.short = round1(l.rows.reduce((a, r) => a + Math.max(0, (Number(r.amount) || 0) - (Number(r.taken) || 0)), 0));
      l.doseTotal = Math.round(l.rows.reduce((a, r) => a + (Number(r.dose) || 0), 0) * 100) / 100;
      l.waste = Math.round(l.rows.reduce((a, r) => a + (Number(r.waste) || 0), 0) * 100) / 100;
    });

    // ---- Writes ----
    kits.forEach((s, ref) => tx.update(doc(db, "inv_kits", ref), { sealed: s.sealed, open: s.open, updatedAt: serverTimestamp() }));
    opens.forEach((s, ref) => tx.update(doc(db, "inv_open", ref), { used: s.used, updatedAt: serverTimestamp(), ...openStatusFields(s, staff) }));
    lots.forEach((s, ref) => tx.set(doc(db, "inv_lots", ref), {
      productId: s.productId, loc: s.loc, batch: s.batch, expiry: s.expiry, qty: s.qty,
      updatedAt: serverTimestamp(), ...(s.exists ? {} : { createdAt: serverTimestamp() }),
    }, { merge: true }));
    stockDelta.forEach((sd, pid) => {
      const snap = prodSnaps.get(pid);
      if (!snap || !snap.exists()) return;
      const st = snap.data().stock || {};
      tx.update(snap.ref, {
        stock: { shelf: Math.max(0, (Number(st.shelf) || 0) + sd.shelf), jt: Math.max(0, (Number(st.jt) || 0) + sd.jt) },
        stockAt: serverTimestamp(),
      });
    });

    const amtText = (w, n) => (w.kit || w.vial ? `${n} ${w.l.unit}` : plural(n, w.l.unit));
    const changeText = (w) => [
      w.before.amount !== w.amount ? `${amtText(w, w.before.amount)} → ${amtText(w, w.amount)}` : "",
      !w.kit && w.l.doseUnit && w.before.dose !== w.dose ? `${w.before.dose} → ${w.dose} ${w.l.doseUnit} given` : "",
    ].filter(Boolean).join(", ");

    work.filter((w) => w.move).forEach((w) => logMove(tx, staff, {
      type: w.kit ? "kit-correct" : "use-correct", productId: w.l.productId, productName: w.l.name, unit: w.l.unit,
      ...(w.kit ? { staffUid: w.kitOwner } : {}),
      // The units really used were the corrected amount, on the treatment day
      ...(KEY_RE.test(u.recordDate || "") ? { effectiveDate: u.recordDate } : {}),
      // An opened vial in storage: the units moved inside it, so there's no Shelf / JT line to log
      lines: w.vial ? [] : [{ loc: w.kit ? "kit" : w.loc, batch: w.r.batch || "", expiry: w.r.expiry || "", delta: -w.move }],
      reason: "Usage corrected", ref: id,
      note: [`${u.patientName || ""} · ${u.formName || ""}`, changeText(w), w.kit ? `${ownerName}'s kit`
        : w.vial ? `opened vial ${w.r.batch || ""} in ${locLabel(w.r.from)}` : "", why]
        .filter(Boolean).join(" · ").slice(0, 500),
    }));

    tx.update(uRef, {
      lines,
      short: lines.some((l) => (Number(l.short) || 0) > 0),
      ...(u.original ? {} : { original: u.lines }),
      corrected: true, correctedAt: serverTimestamp(), correctedBy: by, correctedByUid: me,
      corrections: arrayUnion({
        at: new Date().toISOString(), by, byUid: me, reason: why,
        changes: work.map((w) => `${w.l.name}: ${changeText(w)}`),
      }),
    });
  });
}

/* ---------- Admin: the wrong product was recorded, or a usage that shouldn't be there ---------- */

// Every usage record saved with one treatment form (normally one), oldest first
export async function listUsageForSubmission(submissionId) {
  const sid = String(submissionId || "");
  if (!sid) return [];
  const snap = await getDocs(query(collection(db, "inv_usage"), where("submissionId", "==", sid)));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at), deletedAt: toDate(x.deletedAt),
      corrections: Array.isArray(x.corrections) ? x.corrections : [] };
  }).sort((a, b) => (a.at ? a.at.getTime() : 0) - (b.at ? b.at.getTime() : 0));
}

// Where each row of a usage took its stock from, read inside the transaction (reads come before writes).
// Kit units go back into that batch in the clinician's kit; items go back into their batch on the Shelf / in JT storage.
// Shared products and opened vials came from an opened container, so there's nothing to put back on the Shelf.
async function giveBackReads(tx, u, lines) {
  const owner = String(u.byUid || "");
  const items = [];
  const prods = new Map();
  for (const l of lines) {
    for (const r of l.rows || []) {
      const n = l.kind === "kit" ? round1(r.taken) : Math.round(Number(r.taken) || 0);
      if (!(n > 0)) continue;
      if (l.kind === "kit") {
        const kitOwner = String(l.kitUid || owner);
        const ref = doc(db, "inv_kits", kitId(kitOwner, l.productId, r.batch, r.expiry));
        items.push({ l, r, n, ref, snap: await tx.get(ref), kitOwner });
      } else if (l.kind === "storage") {
        const loc = r.from === "jt" ? "jt" : "shelf";
        const ref = doc(db, "inv_lots", lotId(l.productId, loc, r.batch, r.expiry, r.place || ""));
        items.push({ l, r, n, ref, snap: await tx.get(ref), loc });
        if (!prods.has(l.productId)) prods.set(l.productId, await tx.get(doc(db, "inv_products", l.productId)));
      }
    }
  }
  return { items, prods };
}

// ...and puts it back, with one activity line per product. Returns the lines whose stock went back.
function giveBackWrites(tx, u, usageId, g, staff, reason, why) {
  const byLine = new Map();
  const stock = new Map();
  g.items.forEach((it) => {
    const line = { loc: it.loc || "kit", batch: String(it.r.batch || ""), expiry: String(it.r.expiry || ""), delta: it.n };
    if (it.l.kind === "kit") {
      const d = it.snap.exists() ? it.snap.data() : null;
      tx.set(it.ref, {
        staffUid: it.kitOwner, staffName: String(d ? d.staffName || "" : (it.l.kitUid ? "" : u.by || "")),
        productId: it.l.productId, productName: it.l.name, batch: line.batch, expiry: line.expiry,
        dosePer: d ? Number(d.dosePer) || 0 : 0, doseUnit: String(d ? d.doseUnit || "units" : it.l.unit || "units"),
        sealed: d ? parseInt(d.sealed, 10) || 0 : 0, open: round1((d ? Number(d.open) || 0 : 0) + it.n),
        updatedAt: serverTimestamp(), ...(d ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
    } else {
      const have = it.snap.exists() ? Number(it.snap.data().qty) || 0 : 0;
      tx.set(it.ref, {
        productId: it.l.productId, loc: it.loc, batch: line.batch, expiry: line.expiry, qty: have + it.n,
        updatedAt: serverTimestamp(), ...(it.snap.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      const s = stock.get(it.l.productId) || { shelf: 0, jt: 0 };
      s[it.loc] += it.n;
      stock.set(it.l.productId, s);
    }
    if (!byLine.has(it.l)) byLine.set(it.l, { lines: [], kitOwner: it.kitOwner || "" });
    byLine.get(it.l).lines.push(line);
  });
  stock.forEach((s, pid) => {
    const snap = g.prods.get(pid);
    if (!snap || !snap.exists()) return;
    const st = snap.data().stock || {};
    tx.update(snap.ref, {
      stock: { shelf: Math.max(0, (Number(st.shelf) || 0) + s.shelf), jt: Math.max(0, (Number(st.jt) || 0) + s.jt) },
      stockAt: serverTimestamp(),
    });
  });
  byLine.forEach((v, l) => logMove(tx, staff, {
    type: l.kind === "kit" ? "kit-correct" : "use-correct", productId: l.productId, productName: l.name, unit: l.unit,
    ...(l.kind === "kit" ? { staffUid: v.kitOwner } : {}),
    ...(KEY_RE.test(u.recordDate || "") ? { effectiveDate: u.recordDate } : {}),
    lines: v.lines, reason, ref: usageId,
    note: [`${u.patientName || ""} · ${u.formName || ""}`, why].filter(Boolean).join(" · ").slice(0, 500),
  }));
  return new Set(byLine.keys());
}

// Admin: the wrong product was recorded. Its stock goes back where it came from, and the right product comes off
// the batch (or the clinician's kit) chosen. The line keeps what it used to say.
// to: { productId, ref (a lot id, or a kit record id for kit products), amount, dose }
export async function changeUsageProduct(id, li, to, reason, staff) {
  const why = clip(reason, 300);
  if (why.length < 3) throw new Error("Add a reason for the change.");
  const pid = clip(to && to.productId, 60);
  if (!pid) throw new Error("Choose the product that was actually used.");
  const me = uid();
  const by = who(staff);
  const uRef = doc(db, "inv_usage", id);

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const uSnap = await tx.get(uRef);
    if (!uSnap.exists()) throw new Error("This record no longer exists.");
    const u = uSnap.data();
    if (u.deleted === true) throw new Error("This usage has been removed.");
    const lines = (Array.isArray(u.lines) ? u.lines : []).map((l) => ({ ...l, rows: (l.rows || []).map((r) => ({ ...r })) }));
    const l = lines[li];
    if (!l) throw new Error("This record has changed. Reload and try again.");
    if (["shared", "vial", "machine"].includes(l.kind)) throw new Error(`${l.name} came from an opened container, so it can't be swapped here.`);
    if (l.productId === pid) throw new Error("That's the same product. Use Correct amount to change how much was used.");
    if (lines.some((x, i) => i !== li && x.productId === pid)) throw new Error("That product is already on this record. Correct its amount instead.");
    const pSnap = await tx.get(doc(db, "inv_products", pid));
    if (!pSnap.exists()) throw new Error("That product no longer exists.");
    const pd = pSnap.data();
    if (pd.usage === "shared" || pd.usage === "machine") throw new Error(`${pd.name} is used from an opened or fitted container, so it's recorded on a treatment form, not here.`);
    const kit = pd.usage === "kit" && Number(pd.dosePer) > 0;
    const amount = kit ? round1(Math.max(0, Number(to.amount) || 0)) : Math.max(0, Math.round(Number(to.amount) || 0));
    if (!(amount > 0)) throw new Error("Enter how much was used.");
    const srcRef = doc(db, kit ? "inv_kits" : "inv_lots", clip(to.ref, 200) || "-");
    const srcSnap = await tx.get(srcRef);
    if (!srcSnap.exists() || String(srcSnap.data().productId || "") !== pid) {
      throw new Error(kit ? "Choose which batch in the clinician's kit it came from." : "Choose which batch it came from.");
    }
    const src = srcSnap.data();
    const back = await giveBackReads(tx, u, [l]);

    // ---- Writes: the old product back, the right one off ----
    giveBackWrites(tx, u, id, back, staff, "Product changed", `${l.name} → ${pd.name} · ${why}`);
    let taken, from, kitOwner = "";
    if (kit) {
      kitOwner = String(src.staffUid || "");
      let sealed = parseInt(src.sealed, 10) || 0, open = round1(src.open);
      const per = Number(src.dosePer) || Number(pd.dosePer) || 0;
      while (amount > open + 0.001 && sealed > 0 && per > 0) { sealed -= 1; open = round1(open + per); }
      taken = round1(Math.min(amount, open));
      tx.update(srcRef, { sealed, open: round1(open - taken), updatedAt: serverTimestamp() });
      from = "kit";
    } else {
      const have = Number(src.qty) || 0;
      taken = Math.min(amount, have);
      from = src.loc === "jt" ? "jt" : "shelf";
      tx.update(srcRef, { qty: have - taken, updatedAt: serverTimestamp() });
      if (taken) {
        const st = pd.stock || {};
        const stock = { shelf: Number(st.shelf) || 0, jt: Number(st.jt) || 0 };
        stock[from] = Math.max(0, stock[from] - taken);
        tx.update(pSnap.ref, { stock, stockAt: serverTimestamp() });
      }
    }
    const per = Number(pd.dosePer) || 0;
    const dose = kit ? amount : pd.doseUnit ? Math.round(Math.max(0, Number(to.dose) || 0) * 100) / 100 : 0;
    const waste = !kit && per && dose ? Math.max(0, Math.round((amount * per - dose) * 100) / 100) : 0;
    const short = kit ? round1(amount - taken) : amount - taken;
    const row = { batch: String(src.batch || ""), expiry: String(src.expiry || ""), amount, taken, from, dose, waste };
    const unit = kit ? String(pd.doseUnit || "units") : String(pd.stockUnit || "item");
    lines[li] = {
      productId: pid, name: String(pd.name || ""), kind: kit ? "kit" : "storage", stockUnit: String(pd.stockUnit || "item"), unit,
      batchLabel: String(pd.batchLabel || "Batch"), doseUnit: kit || pd.doseUnit ? String(pd.doseUnit || "") : "",
      doseTotal: dose, waste, total: amount, short, rows: [row],
      ...(kit ? { kitUid: kitOwner } : {}), replaced: { productId: l.productId, name: l.name },
    };
    if (taken > 0) {
      logMove(tx, staff, {
        type: kit ? "kit-use" : "use", ...(kit ? { staffUid: kitOwner } : {}), productId: pid, productName: lines[li].name, unit,
        ...(KEY_RE.test(u.recordDate || "") ? { effectiveDate: u.recordDate } : {}),
        lines: [{ loc: from, batch: row.batch, expiry: row.expiry, delta: -taken }],
        reason: "Treatment (product corrected)", ref: id,
        note: `${u.patientName || ""} · ${u.formName || ""} · was ${l.name} · ${why}`.slice(0, 500),
      });
    }
    tx.update(uRef, {
      lines, short: lines.some((x) => (Number(x.short) || 0) > 0),
      ...(u.original ? {} : { original: u.lines }),
      corrected: true, correctedAt: serverTimestamp(), correctedBy: by, correctedByUid: me,
      corrections: arrayUnion({
        at: new Date().toISOString(), by, byUid: me, reason: why,
        changes: [`${l.name} → ${pd.name}: ${kit ? `${amount} ${unit}` : plural(amount, unit)}${short ? ` (short by ${short})` : ""}`],
      }),
    });
  });
}

// Every batch record of one product, including empty ones (for choosing where a usage really came from)
export async function listLotsForProduct(productId) {
  const snap = await getDocs(query(collection(db, "inv_lots"), where("productId", "==", productId)));
  return snap.docs.map(normaliseLot).sort(fefo);
}

// Admin: which batch a line on a usage really came from, chosen after the fact.
// Shelf / JT storage products: a batch in stock. Kit products (Xeomin): a batch in an injector's kit,
// or (when it was used from storage) a different opened vial.
// to: { ref: <lot id, kit record id, or opened vial id> }, or { batch, expiry } typed in (recorded only: stock isn't changed).
//  · Still short (taken < amount): the missing part comes off the chosen batch now, dated the treatment day.
//  · Already taken from a batch: it goes back there and comes off the chosen batch instead.
//  · Taken before the product tracked batches (no batch on the line): the batch is written on the record only.
// Shelf / JT storage: opening counts done since the treatment day are corrected, like a paper record entered late.
export async function setUsageBatch(id, li, ri, to, reason, staff) {
  const why = clip(reason, 300);
  if (why.length < 3) throw new Error("Add a reason.");
  const me = uid();
  const by = who(staff);
  const uRef = doc(db, "inv_usage", id);
  let result = null;

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const uSnap = await tx.get(uRef);
    if (!uSnap.exists()) throw new Error("This record no longer exists.");
    const u = uSnap.data();
    if (u.deleted === true) throw new Error("This usage has been removed.");
    const lines = (Array.isArray(u.lines) ? u.lines : []).map((l) => ({ ...l, rows: (l.rows || []).map((r) => ({ ...r })) }));
    const l = lines[li];
    const r = l && l.rows[ri];
    if (!r) throw new Error("This record has changed. Reload and try again.");
    // Older lines may not carry a kind: a row from a kit is a kit line, anything else a storage line
    const kind = l.kind || (r.from === "kit" ? "kit" : "storage");
    if (kind === "shared") throw new Error(`${l.name} came from an opened container, so its batch can't be changed here.`);
    const kit = kind === "kit";
    const vial = kind === "vial" || kind === "machine";       // a kit product used from an opened vial in JT storage / on the Shelf
    const dosey = kit || vial;          // amounts in dose units, one decimal
    const pSnap = await tx.get(doc(db, "inv_products", l.productId));
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const pd = pSnap.data();
    const tracked = pd.tracked === true;
    const unit = dosey ? String(pd.doseUnit || l.unit || "units") : String(pd.stockUnit || l.unit || "item");
    const num = (v) => (dosey ? round1(Math.max(0, Number(v) || 0)) : Math.max(0, Math.round(Number(v) || 0)));
    const amount = num(r.amount), taken = num(r.taken);
    const oldLoc = kit ? "kit" : (r.from === "jt" ? "jt" : "shelf");
    const oldOwner = kit ? String(l.kitUid || u.byUid || "") : "";
    const oldOpen = vial ? String(r.openId || "") : "";
    const oldBatch = String(r.batch || ""), oldExp = String(r.expiry || "");

    // Where it's going
    const typed = !(to && to.ref);
    let nb, ne, nloc = oldLoc, newOwner = oldOwner, newOwnerName = "", newRef = null, newSnap = null;
    if (typed) {
      nb = clip(to && to.batch, 40);
      ne = KEY_RE.test((to && to.expiry) || "") ? to.expiry : "";
      if (!nb) throw new Error("Enter the batch number.");
    } else {
      newRef = doc(db, kit ? "inv_kits" : vial ? "inv_open" : "inv_lots", clip(to.ref, 200));
      newSnap = await tx.get(newRef);
      if (!newSnap.exists() || String(newSnap.data().productId || "") !== l.productId) {
        throw new Error(kit ? "Choose which batch, in whose kit, it came from." : vial ? "Choose which opened vial it came from." : "Choose which batch it came from.");
      }
      const d = newSnap.data();
      if (vial && (d.status !== "open" || d.kind !== kind)) throw new Error("That vial has been marked finished. Choose another opened vial, or type the batch in.");
      nb = String(d.batch || ""); ne = String(d.expiry || "");
      if (kit) { newOwner = String(d.staffUid || ""); newOwnerName = String(d.staffName || ""); }
      else nloc = (vial ? d.from : d.loc) === "jt" ? "jt" : "shelf";
    }
    const annotate = !dosey && taken > 0 && !oldBatch && tracked;
    // Typed in: the batch is written on the record only, nothing goes back and nothing comes off
    const giveBack = !typed && taken > 0 && !annotate;
    const want = typed ? 0 : (giveBack ? amount : num(amount - taken));
    const same = nb === oldBatch && ne === oldExp && nloc === oldLoc && newOwner === oldOwner && (!vial || typed || newRef.id === oldOpen);
    if (same && (typed || taken >= amount)) throw new Error("Nothing has changed.");
    if (vial && giveBack && !oldOpen) throw new Error(`${l.name}: the record doesn't say which opened vial it came from. Reload and try again.`);
    const oldRef = !giveBack ? null
      : kit ? doc(db, "inv_kits", kitId(oldOwner, l.productId, oldBatch, oldExp))
      : vial ? doc(db, "inv_open", oldOpen)
      : doc(db, "inv_lots", lotId(l.productId, oldLoc, oldBatch, oldExp, r.place || ""));
    const oldSnap = !oldRef ? null : (newRef && oldRef.id === newRef.id) ? newSnap : await tx.get(oldRef);

    // ---- Work it out ----
    let took = 0;
    const stock = { shelf: 0, jt: 0 };
    const lots = new Map();    // Shelf / JT storage batches touched
    const kits = new Map();    // kit records touched
    const opens = new Map();   // opened vials touched
    const lotState = (ref, snap, loc, batch, expiry) => {
      const cur = lots.get(ref.id);
      if (cur) return cur;
      const s = { ref, exists: snap.exists(), qty: snap.exists() ? Number(snap.data().qty) || 0 : 0, loc, batch, expiry };
      lots.set(ref.id, s);
      return s;
    };
    const kitState = (ref, snap, owner, batch, expiry) => {
      const cur = kits.get(ref.id);
      if (cur) return cur;
      const d = snap && snap.exists() ? snap.data() : null;
      const s = { ref, exists: !!d, sealed: d ? parseInt(d.sealed, 10) || 0 : 0, open: d ? round1(d.open) : 0,
        dosePer: d ? Number(d.dosePer) || 0 : Number(pd.dosePer) || 0, staffUid: owner,
        staffName: d ? String(d.staffName || "") : (owner === String(u.byUid || "") ? String(u.by || "") : ""), batch, expiry };
      kits.set(ref.id, s);
      return s;
    };
    const openState = (ref, snap) => {
      const cur = opens.get(ref.id);
      if (cur) return cur;
      const d = snap && snap.exists() ? snap.data() : null;
      if (!d) throw new Error("That opened vial no longer exists.");
      const s = { ref, size: Number(d.size) || Number(pd.dosePer) || 0, used: round1(d.used), uses: parseInt(d.uses, 10) || 0,
        finished: d.status === "finished", reason: String(d.finishReason || "") };
      opens.set(ref.id, s);
      return s;
    };
    if (kit) {
      if (giveBack) { const s = kitState(oldRef, oldSnap, oldOwner, oldBatch, oldExp); s.open = round1(s.open + taken); }
      if (want > 0) {
        const s = kitState(newRef, newSnap, newOwner, nb, ne);
        while (want > s.open + 0.001 && s.sealed > 0 && s.dosePer > 0) { s.sealed -= 1; s.open = round1(s.open + s.dosePer); }
        took = round1(Math.min(want, s.open));
        s.open = round1(s.open - took);
      }
    } else if (vial) {
      if (giveBack) { const s = openState(oldRef, oldSnap); s.used = round1(Math.max(0, s.used - taken)); s.uses = Math.max(0, s.uses - 1); }
      if (want > 0) {
        const s = openState(newRef, newSnap);
        took = round1(Math.min(want, s.size ? Math.max(0, s.size - s.used) : want));
        if (took > 0) { s.used = round1(s.used + took); s.uses += 1; }
      }
    } else {
      if (giveBack) { const s = lotState(oldRef, oldSnap, oldLoc, oldBatch, oldExp); s.qty += taken; stock[oldLoc] += taken; }
      if (want > 0) {
        const s = lotState(newRef, newSnap, nloc, nb, ne);
        took = Math.min(want, s.qty);
        if (took > 0) { s.qty -= took; stock[nloc] -= took; }
      }
    }
    const newTaken = giveBack ? took : num(taken + took);

    // ---- Writes ----
    lots.forEach((s) => tx.set(s.ref, {
      productId: l.productId, loc: s.loc, batch: s.batch, expiry: s.expiry, qty: Math.max(0, s.qty),
      updatedAt: serverTimestamp(), ...(s.exists ? {} : { createdAt: serverTimestamp() }),
    }, { merge: true }));
    kits.forEach((s) => tx.set(s.ref, {
      staffUid: s.staffUid, staffName: s.staffName, productId: l.productId, productName: l.name,
      batch: s.batch, expiry: s.expiry, dosePer: s.dosePer, doseUnit: unit,
      sealed: Math.max(0, s.sealed), open: Math.max(0, round1(s.open)),
      updatedAt: serverTimestamp(), ...(s.exists ? {} : { createdAt: serverTimestamp() }),
    }, { merge: true }));
    opens.forEach((s) => tx.update(s.ref, {
      used: s.used, uses: s.uses, lastUsedAt: serverTimestamp(), updatedAt: serverTimestamp(), ...openStatusFields(s, staff),
    }));
    if (stock.shelf || stock.jt) {
      const st = pd.stock || {};
      tx.update(pSnap.ref, {
        stock: { shelf: Math.max(0, (Number(st.shelf) || 0) + stock.shelf), jt: Math.max(0, (Number(st.jt) || 0) + stock.jt) },
        stockAt: serverTimestamp(),
      });
    }
    const eff = KEY_RE.test(u.recordDate || "") ? { effectiveDate: u.recordDate } : {};
    const who2 = `${u.patientName || ""} · ${u.formName || ""}`;
    const amtText = (n) => (dosey ? `${n} ${unit}` : plural(n, unit));
    const whereNew = kit && newOwner !== oldOwner ? ` (${newOwnerName || "another injector"}'s kit)` : vial ? " (opened vial)" : "";
    if (giveBack) {
      logMove(tx, staff, {
        type: kit ? "kit-correct" : "use-correct", productId: l.productId, productName: l.name, unit, ...eff,
        ...(kit ? { staffUid: oldOwner } : {}),
        // An opened vial: the units move between vials, so there's no Shelf / JT line
        lines: vial ? [] : [{ loc: oldLoc, batch: oldBatch, expiry: oldExp, delta: taken }],
        reason: "Batch corrected", ref: id,
        note: `${who2} · ${oldBatch || "no batch"} → ${nb}${whereNew} · ${why}`.slice(0, 500),
      });
    }
    if (took) {
      logMove(tx, staff, {
        type: kit ? "kit-use" : "use", productId: l.productId, productName: l.name, unit, ...eff,
        ...(kit ? { staffUid: newOwner } : {}),
        lines: vial ? [] : [{ loc: nloc, batch: nb, expiry: ne, delta: -took }],
        reason: giveBack ? "Treatment (batch corrected)" : "Treatment (taken off stock later)", ref: id,
        note: `${who2}${vial ? ` · ${took} ${unit} from the opened vial ${nb} in ${locLabel(nloc)}` : ""} · ${why}`.slice(0, 500),
      });
    }
    Object.assign(r, { batch: nb, expiry: ne, from: nloc, taken: newTaken,
      place: !typed && !kit && !vial ? placeOfId(newRef.id) : r.place || "", ...(vial && !typed ? { openId: newRef.id } : {}) });
    if (kit) { if (newOwner && newOwner !== String(u.byUid || "")) l.kitUid = newOwner; else delete l.kitUid; }
    l.short = num(l.rows.reduce((a, x) => a + Math.max(0, (Number(x.amount) || 0) - (Number(x.taken) || 0)), 0));
    const stillShort = num(amount - newTaken);
    const bl = l.batchLabel || "Batch";
    tx.update(uRef, {
      lines, short: lines.some((x) => (Number(x.short) || 0) > 0),
      ...(u.original ? {} : { original: u.lines }),
      corrected: true, correctedAt: serverTimestamp(), correctedBy: by, correctedByUid: me,
      corrections: arrayUnion({
        at: new Date().toISOString(), by, byUid: me, reason: why,
        changes: [`${l.name}: ${oldBatch ? `${bl} ${oldBatch}` : "no batch"} → ${bl} ${nb}${
          kit && newOwner !== oldOwner ? ` in ${newOwnerName || "another injector"}'s kit` : vial && !typed ? " (opened vial)" : ""}${
          took ? ` (${amtText(took)} ${vial ? "from the vial" : "off stock"})` : " (stock not changed)"}${stillShort > 0 ? `, still short by ${stillShort}` : ""}`],
      }),
    });
    result = { kit, vial, took, gaveBack: giveBack ? taken : 0, stillShort, productId: l.productId, ownerName: newOwnerName,
      date: KEY_RE.test(u.recordDate || "") ? u.recordDate : "", nloc, nb, ne, oldLoc, oldBatch, oldExp };
  });

  // Shelf / JT storage only: opening counts done since the treatment day are corrected.
  // Kits and opened vials aren't in opening counts.
  const x = result;
  let backdated = { lines: 0, closed: 0, skipped: [], failed: 0 };
  if (!x.kit && !x.vial && x.date && x.date < dayKey()) {
    try {
      if (x.took) backdated = await backdateCounts([{ saleId: `${id}:${li}:${ri}:take`, productId: x.productId, date: x.date, loc: x.nloc,
        rows: [{ batch: x.nb, expiry: x.ne, taken: x.took }] }], staff, { kind: "use" });
      if (x.gaveBack) await backdateCounts([{ saleId: `${id}:${li}:${ri}:back`, productId: x.productId, date: x.date, loc: x.oldLoc,
        rows: [{ batch: x.oldBatch, expiry: x.oldExp, taken: x.gaveBack }] }], staff, { kind: "return" });
    } catch (err) { console.warn("Counts not corrected:", err); backdated.failed = 1; }
  }
  return { ...x, backdated };
}

// Admin: a usage that shouldn't be there (the wrong patient, or it never happened). Kit units and Shelf items go
// back where they came from. The record stays, marked removed, and leaves the reports and the Treatment check.
// Returns { skipped }: products used from an opened container, which can't be put back.
export async function deleteUsage(id, reason, staff) {
  const why = clip(reason, 300);
  if (why.length < 3) throw new Error("Add a reason.");
  const me = uid();
  const by = who(staff);
  const uRef = doc(db, "inv_usage", id);
  const skipped = [];
  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    skipped.length = 0;
    const uSnap = await tx.get(uRef);
    if (!uSnap.exists()) throw new Error("This record no longer exists.");
    const u = uSnap.data();
    if (u.deleted === true) throw new Error("This usage has already been removed.");
    const lines = (Array.isArray(u.lines) ? u.lines : []).map((l) => ({ ...l, rows: (l.rows || []).map((r) => ({ ...r })) }));
    const back = await giveBackReads(tx, u, lines);

    // ---- Writes ----
    const done = giveBackWrites(tx, u, id, back, staff, "Usage removed", why);
    lines.forEach((l) => { if (!done.has(l) && l.rows.some((r) => Number(r.taken) > 0)) skipped.push(l.name); });
    const cleared = lines.map((l) => ({
      ...l, total: 0, short: 0, doseTotal: 0, waste: 0,
      rows: l.rows.map((r) => ({ ...r, amount: 0, taken: 0, dose: 0, waste: 0 })),
    }));
    tx.update(uRef, {
      lines: cleared, short: false,
      ...(u.original ? {} : { original: u.lines }),
      corrected: true, correctedAt: serverTimestamp(), correctedBy: by, correctedByUid: me,
      deleted: true, deletedAt: serverTimestamp(), deletedBy: by, deletedByUid: me, deleteReason: why,
      corrections: arrayUnion({
        at: new Date().toISOString(), by, byUid: me, reason: `Removed: ${why}`.slice(0, 300),
        changes: [`Usage removed: nothing used, stock put back${skipped.length ? ` (not ${skipped.join(", ")}: used from an opened container)` : ""}`],
      }),
    });
  });
  return { skipped };
}

/* ===================== Investigations: when a count doesn't match the digital count ===================== */
// Step 1: the portal checks its own records. Step 2: someone else recounts, blind.
// Step 3: an admin reviews and closes it. Only outcomes that need it change digital, and every change is logged.

// What happens to a count difference, by default, for each category (each product can override it)
export const INVESTIGATE_DEFAULT = { injectable: "always", treatment: "over", retail: "over", general: "never" };
export const INVESTIGATE_OVER_DEFAULT = 20;

export function investigateRule(p) {
  const mode = ["always", "over", "never"].includes(p && p.investigate) ? p.investigate : (INVESTIGATE_DEFAULT[p && p.category] || "over");
  const over = p && p.investigateOver !== null && p.investigateOver !== undefined ? Number(p.investigateOver) : INVESTIGATE_OVER_DEFAULT;
  return { mode, over };
}

// "over": the difference is worth more than $X at cost. No cost on file: investigated, to be safe.
export function needsInvestigation(p, variance) {
  if (!variance || !p) return false;
  const { mode, over } = investigateRule(p);
  if (mode === "always") return true;
  if (mode === "never") return false;
  const each = p.cost !== null && p.cost !== undefined ? p.cost / Math.max(1, p.packSize) : null;
  return each === null ? true : Math.abs(variance) * each > over;
}

export const INV_STATUS = { recount: "Waiting for a recount", review: "Waiting for admin review", closed: "Closed" };

// adjust: changes digital by the confirmed difference. sign: only offered for a shortage (−1) or extra (+1).
export const INV_OUTCOMES = {
  "count-error": { label: "Count error", adjust: false,
    help: "The stock is there; it was counted wrong. Nothing changes." },
  found: { label: "Found / misplaced", adjust: false,
    help: "It turned up (e.g. put away in the wrong place). Nothing changes." },
  "fixed-record": { label: "Used: fixed on the treatment record", adjust: false,
    help: "Correct the patient's record first (Reporting → Usage → Correct). That already updates digital." },
  "not-recorded": { label: "Used: no treatment record", adjust: true, sign: -1,
    help: "Used but never checked out, and there's no record to correct. Name the patient or treatment in the note." },
  missing: { label: "Missing / loss", adjust: true, sign: -1,
    help: "Can't be found or explained. Written off." },
  receiving: { label: "Receiving error", adjust: true,
    help: "A delivery was put away or entered wrongly. Name the purchase order in the note." },
  extra: { label: "Extra stock found", adjust: true, sign: 1,
    help: "More is there than digital shows. Added to stock." },
  cleared: { label: "Cleared: before counts were reliable", adjust: false,
    help: "Opened before the portal was being used properly, so the numbers weren't reliable. Stock wasn't changed." },
  matched: { label: "Closed: digital now matches the count", adjust: false,
    help: "The digital count was corrected (a base count or a digital update) and now matches what was counted. Stock wasn't changed." },
  "late-invoice": { label: "Sold before the count", adjust: false, system: true,
    help: "Sold before the count, but its invoice was uploaded after it. Closed automatically when the invoices were uploaded." },
  "late-record": { label: "Used before the count", adjust: false, system: true,
    help: "Used on a patient before the count, but recorded afterwards (from a paper record). Closed automatically when it was recorded." },
  "late-return": { label: "Returned before the count", adjust: false, system: true,
    help: "A patient returned it before the count, but it was recorded afterwards. Closed automatically when it was recorded." },
  "late-writeoff": { label: "Written off before the count", adjust: false, system: true,
    help: "Written off before the count, but recorded afterwards. Closed automatically when it was recorded." },
  "late-add": { label: "Added before the count", adjust: false, system: true,
    help: "Stock added before the count, but recorded afterwards. Closed automatically when it was recorded." },
  "late-receive": { label: "Delivered before the count", adjust: false, system: true,
    help: "Delivered before the count, but received in the portal afterwards. Closed automatically when it was received." },
   baseline: { label: "Starting stock set", adjust: false, system: true,
    help: "Closed when the starting stock was set from an opening count." },
  "late-kit": { label: "Taken into a kit before the count", adjust: false, system: true,
    help: "Taken into an injector's kit before the count, but recorded afterwards (a missed restock). Closed automatically when it was recorded." },
};

function normaliseInvestigation(d) {
  const x = d.data() || {};
  return {
    id: d.id, ...x,
    digital: Number(x.digital) || 0, counted: Number(x.counted) || 0, variance: Number(x.variance) || 0,
    events: Array.isArray(x.events) ? x.events : [],
    openedAt: toDate(x.openedAt), closedAt: toDate(x.closedAt), updatedAt: toDate(x.updatedAt),
  };
}

// open: only the ones still waiting for a recount or a review. Newest first.
export async function listInvestigations({ open = false } = {}) {
  const col = collection(db, "inv_investigations");
  const snap = await getDocs(open ? query(col, where("status", "in", ["recount", "review"])) : col);
  return snap.docs.map(normaliseInvestigation)
    .sort((a, b) => (b.openedAt ? b.openedAt.getTime() : 0) - (a.openedAt ? a.openedAt.getTime() : 0));
}

export async function getInvestigation(id) {
  const s = await getDoc(doc(db, "inv_investigations", id));
  return s.exists() ? normaliseInvestigation(s) : null;
}

// Step 1: everything since the last count where this spot matched digital (or the last 30 days)
export async function investigationEvidence(x) {
  const countAt = x.openedAt instanceof Date ? x.openedAt : new Date();
  const [counts, moves, shorts, pos, rels, pSnap] = await Promise.all([
    listCounts({ from: dayKey(new Date(countAt.getTime() - 120 * 864e5)) }).catch(() => []),
    listMoves({ productId: x.productId, max: 1000 }).catch(() => []),
    listShortAll().catch(() => []),
    listPos().catch(() => []),
    listReleases(200).catch(() => []),
    getDoc(doc(db, "inv_products", x.productId)).catch(() => null),
  ]);
  const sameSpot = (l) => l.productId === x.productId && l.loc === x.loc
    && (!x.batch || (l.batch === x.batch && (l.expiry || "") === (x.expiry || "")));
  const last = counts.filter((c) => c.id !== x.countId && c.at && c.at < countAt)
    .find((c) => c.lines.some((l) => sameSpot(l) && ["ok", "accepted"].includes(l.status)));
  const since = last ? last.at : new Date(countAt.getTime() - 30 * 864e5);
  const inWindow = (d) => !!d && d > since && d <= countAt;

  const ledger = moves.filter((m) => inWindow(m.at)
    && (x.loc !== "kit" || !x.staffUid || m.byUid === x.staffUid || m.staffUid === x.staffUid)).map((m) => ({
    at: m.at, type: m.type, by: m.by || "", ref: m.ref || "",
    delta: (m.lines || []).filter((l) => l.loc === x.loc && (!x.batch || l.batch === x.batch))
      .reduce((a, l) => a + (Number(l.delta) || 0), 0),
    note: [m.reason, m.note].filter(Boolean).join(" · "),
  })).filter((e) => e.delta).sort((a, b) => a.at - b.at);

  // Bookings for this product's services before the count day, with no treatment record using it.
  // Kit products are skipped: what injectors use comes out of their kit, not the Shelf.
  const isKit = !!(pSnap && pSnap.exists() && pSnap.data().usage === "kit");
  const booked = isKit ? { configured: true, items: [], kit: true }
    : await listUnrecordedTreatments({
      fromKey: dayKey(since), toKey: dayKey(new Date(countAt.getTime() - 864e5)), productId: x.productId,
    }).catch((err) => { console.warn("Booking check failed:", err); return { configured: true, items: [], failed: true }; });

  return {
    since, sinceCount: last || null, countAt, ledger, booked,
    digitalAtSince: x.digital - ledger.reduce((a, e) => a + e.delta, 0),
    short: shorts.filter((u) => inWindow(u.at) && u.lines.some((l) => l.productId === x.productId && Number(l.short) > 0)),
    pos: pos.filter((po) => ["sent", "part"].includes(po.status) && po.lines.some((l) => l.productId === x.productId)),
    rels: rels.filter((r) => r.status === "pending" && r.productId === x.productId),
    people: [...new Set(ledger.map((e) => e.by).filter(Boolean))],
  };
}

// Step 2: the blind recount, by someone other than the first counter (unless an admin allowed it),
// and never by someone who has seen the numbers. It's compared with digital at the moment of saving.
// A match closes it as a count error, and the line on the original count is marked resolved.
export async function saveRecount(id, counted, staff) {
  const n = parseInt(counted, 10);
  if (!(n >= 0)) throw new Error("Enter how many you counted (0 if there are none).");
  const me = uid();
  const by = who(staff);
  const iRef = doc(db, "inv_investigations", id);
  let result = null;
  let inv = null;
  // An untracked Main shelf: the Shelf total less what's in the places
  const pre = await getDoc(iRef);
  const prePid = pre.exists() ? String(pre.data().productId || "") : "";
  const placed = prePid ? placedQty(await listLotsForProduct(prePid), prePid) : 0;
  await runTransaction(db, async (tx) => {
    const s = await tx.get(iRef);
    if (!s.exists()) throw new Error("This investigation no longer exists.");
    const x = s.data();
    if (x.loc === "kit") throw new Error("Kit differences don't have a recount. An admin reviews them.");
    if (x.status !== "recount") throw new Error("The recount has already been done. Reload to see it.");
    if (x.openedByUid === me && x.aloneApproved !== true) {
      throw new Error("Someone else needs to do the recount. If you're the only one on site, ask an admin to allow it.");
    }
    if ((Array.isArray(x.peekedByUids) ? x.peekedByUids : []).includes(me)) {
      throw new Error("You've seen the numbers, so someone else needs to do the recount.");
    }
    const pSnap = await tx.get(doc(db, "inv_products", x.productId));
    const lSnap = await tx.get(doc(db, "inv_lots", String(x.ref || "")));
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const p = pSnap.data();
    const digital = p.tracked === true || x.place
      ? (lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0)
      : Math.max(0, (Number((p.stock || {})[x.loc]) || 0) - (x.loc === "shelf" ? placed : 0));
    const diff = n - digital;
    const at = new Date().toISOString();
    const matched = diff === 0;
    tx.update(iRef, {
      status: matched ? "closed" : "review",
      recount: { counted: n, digital, variance: diff, by, byUid: me, at },
      ...(matched ? {
        outcome: "count-error",
        outcomeNote: "The recount matched the digital count, so the first count was wrong. Stock wasn't changed.",
        closedAt: serverTimestamp(), closedBy: by, closedByUid: me,
      } : {}),
      updatedAt: serverTimestamp(),
      events: arrayUnion({ at, by, action: matched ? "Recount matched digital: closed as a count error" : "Recount confirmed the difference",
        note: `Recounted ${n}, digital ${digital}` }),
    });
    if (!matched) tx.set(doc(collection(db, "notify_outbox")), outboxDoc("investigation.confirmed", { id }, me));
    inv = { ...x, id };
    result = { matched, digital, diff };
  });
  if (result.matched) {
    await settleCountLine(inv, "count-error", "The recount matched the portal, so the first count was wrong.", 0, staff)
      .catch((err) => console.warn("Count line not updated:", err));
  } else {
    pingNotify();
  }
  return result;
}

// Only one person on site: an admin lets the first counter do the recount
export async function allowAloneRecount(id, staff) {
  const by = who(staff);
  await updateDoc(doc(db, "inv_investigations", id), {
    aloneApproved: true, aloneApprovedBy: by, aloneApprovedByUid: uid(), updatedAt: serverTimestamp(),
    events: arrayUnion({ at: new Date().toISOString(), by, action: "Allowed the first counter to recount", note: "Only one person on site" }),
  });
}

// Step 3: an admin closes it. Outcomes that adjust apply the confirmed difference to today's stock
// (like Accept: not "set to the counted number", as stock may have moved since).
// The line on the original count is then marked resolved.
export async function closeInvestigation(id, { outcome, note = "", cctvChecked = false, cctvNote = "" }, staff) {
  const o = INV_OUTCOMES[outcome];
  if (!o || o.system) throw new Error("Choose what happened.");
  const text = clip(note, 500);
  if (!text) throw new Error("Add a note saying what you found.");
  const me = uid();
  const by = who(staff);
  const iRef = doc(db, "inv_investigations", id);
  let inv = null;
  let appliedOut = 0;
  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const s = await tx.get(iRef);
    if (!s.exists()) throw new Error("This investigation no longer exists.");
    const x = s.data();
    if (x.status === "closed") throw new Error("This investigation has already been closed. Reload to see it.");
    const diff = Number(x.recount ? x.recount.variance : x.variance) || 0;
    if (o.sign && Math.sign(diff) !== o.sign) throw new Error(`"${o.label}" doesn't fit a difference of ${diff > 0 ? "+" : ""}${diff}.`);
    const loc = x.loc === "jt" ? "jt" : "shelf";
    let pSnap = null;
    let lSnap = null;
    if (o.adjust && diff && x.loc !== "kit") {   // kits are fixed from Count differences, not here
      pSnap = await tx.get(doc(db, "inv_products", x.productId));
      lSnap = await tx.get(doc(db, "inv_lots", String(x.ref || "")));
      if (!pSnap.exists()) throw new Error("This product no longer exists.");
    }

    // ---- Writes ----
    let applied = 0;
    if (pSnap) {
      const p = pSnap.data();
      const st = p.stock || {};
      const stock = { shelf: Number(st.shelf) || 0, jt: Number(st.jt) || 0 };
      const lotHave = lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0;
            const have = p.tracked === true || x.place ? lotHave : stock[loc];
      if (have + diff < 0) {
        throw new Error(`Only ${have} left in ${locLabel(loc)} now, so ${-diff} can't be removed. Do a fresh count, then close this as found or a count error.`);
      }
      stock[loc] = Math.max(0, stock[loc] + diff);
      tx.set(lSnap.ref, {
        productId: x.productId, loc, batch: x.batch || "", expiry: x.expiry || "", qty: Math.max(0, lotHave + diff),
        updatedAt: serverTimestamp(), ...(lSnap.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      tx.update(pSnap.ref, { stock, stockAt: serverTimestamp() });
      logMove(tx, staff, {
        type: "investigation", productId: x.productId, productName: x.productName, unit: x.unit,
        lines: [{ loc, place: x.place || "", batch: x.batch || "", expiry: x.expiry || "", delta: diff }],
        reason: o.label.slice(0, 60), note: text, ref: id,
      });
      applied = diff;
    }
    tx.update(iRef, {
      status: "closed", outcome, outcomeNote: text, applied,
      cctv: { checked: cctvChecked === true, note: clip(cctvNote, 500) },
      closedAt: serverTimestamp(), closedBy: by, closedByUid: me, updatedAt: serverTimestamp(),
      events: arrayUnion({ at: new Date().toISOString(), by, action: `Closed: ${o.label}`,
        note: applied ? `${locLabel(loc)} adjusted by ${applied > 0 ? "+" : ""}${applied}` : "Stock not changed" }),
    });
    inv = { ...x, id };
    appliedOut = applied;
  });
  await settleCountLine(inv, outcome, text, appliedOut, staff)
    .catch((err) => console.warn("Count line not updated:", err));
}

// Open investigations where digital now matches the count (the recount if there was one, otherwise the first count).
// Closed with "matched". Stock isn't changed.
export async function closeMatchedInvestigations(staff) {
  const res = { closed: [], failed: 0 };
  const snap = await getDocs(query(collection(db, "inv_investigations"), where("status", "in", ["recount", "review"])));
  const open = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (!open.length) return res;

  const prods = new Map(), lots = new Map();
  await Promise.all([...new Set(open.map((x) => x.productId).filter(Boolean))].map(async (pid) => {
    const [p, l] = await Promise.all([
      getDoc(doc(db, "inv_products", pid)),
      getDocs(query(collection(db, "inv_lots"), where("productId", "==", pid))),
    ]);
    if (p.exists()) prods.set(pid, p.data());
    lots.set(pid, l.docs.map(normaliseLot));
  }));

  for (const x of open) {
    // Kit investigations (overnight checks) compare a kit with the records, not the Shelf: an admin closes those
    if (x.loc !== "shelf" && x.loc !== "jt") continue;
    const p = prods.get(x.productId);
    if (!p) continue;
    const rc = x.recount && x.recount.counted !== undefined && x.recount.counted !== null ? Number(x.recount.counted) : null;
    const counted = rc !== null && Number.isFinite(rc) ? rc : Number(x.counted);
    if (!Number.isFinite(counted)) continue;
    // The same digital number a recount is compared with: that batch for tracked products, otherwise the place's total
    const digital = p.tracked === true || x.place
      ? ((lots.get(x.productId) || []).find((l) => l.id === String(x.ref || "")) || { qty: 0 }).qty
      : Math.max(0, (Number((p.stock || {})[x.loc]) || 0) - (x.loc === "shelf" ? placedQty(lots.get(x.productId) || [], x.productId) : 0));
    if (digital !== counted) continue;
    try {
      await closeInvestigation(x.id, {
        outcome: "matched",
        note: `Digital now matches the ${rc !== null ? "recount" : "count"} (${counted}). Closed automatically.`,
        cctvChecked: false, cctvNote: "",
      }, staff);
      res.closed.push({ id: x.id, name: x.productName || p.name || "", counted });
    } catch (err) {
      console.warn("Investigation not closed:", x.id, err);
      res.failed++;
    }
  }
  return res;
}

// An admin looks at the numbers before the recount. From then on they can't do the recount themselves.
export async function peekInvestigation(id, staff) {
  await updateDoc(doc(db, "inv_investigations", id), {
    peekedByUids: arrayUnion(uid()), updatedAt: serverTimestamp(),
    events: arrayUnion({ at: new Date().toISOString(), by: who(staff),
      action: "Saw the numbers before the recount", note: "They can't do the recount themselves" }),
  });
}

// When an investigation closes, its line on the original count stops showing as "investigating".
// Accepted when stock was changed, explained otherwise. Kit overnight investigations have no count line.
async function settleCountLine(inv, outcome, note, applied, staff) {
  if (!inv || !inv.countId || !(Number(inv.line) >= 0)) return;
  const ref = doc(db, "inv_counts", inv.countId);
  const o = INV_OUTCOMES[outcome] || {};
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) return;
    const lines = (Array.isArray(s.data().lines) ? s.data().lines : []).map((l) => ({ ...l }));
    const l = lines[inv.line];
    if (!l || l.investigationId !== inv.id || l.status !== "investigating") return;
    lines[inv.line] = {
      ...l, status: o.adjust && applied ? "accepted" : "explained",
      note: clip(`${o.label || "Investigated"}: ${note}`, 500), applied: Number(applied) || 0, investigationOutcome: outcome,
      resolvedBy: who(staff), resolvedByUid: uid(), resolvedAt: new Date().toISOString(),
    };
    tx.update(ref, {
      lines, openCount: lines.filter((q) => q.status === "open").length, updatedAt: serverTimestamp(), updatedBy: who(staff),
    });
  });
}

/* ===================== Services ⇄ products: "booked, but nothing recorded" ===================== */
// Inventory → Service links says which products each appointment service uses (any one of them counts).
// A booking for a linked service is flagged when no treatment record for that patient uses one of those
// products on the day or within 3 days after. Cancelled, no-show and rescheduled bookings are skipped.

const normSvc = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const normPerson = (s) => String(s || "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
const keyDate = (k) => { const [y, m, d] = String(k).split("-").map(Number); return new Date(y, m - 1, d); };
const addDaysKey = (k, n) => { const d = keyDate(k); d.setDate(d.getDate() + n); return dayKey(d); };
const NOT_SEEN_RE = /cancel|no.?show|did not (attend|arrive)|\bdna\b|resched/i;
export const serviceKey = normSvc;

export async function getServiceLinks() {
  const s = await getDoc(doc(db, "inv_settings", "service_links"));
  const list = s.exists() && Array.isArray(s.data().links) ? s.data().links : [];
  return list.map((l) => ({
    service: clip(l && l.service, 150),
    productIds: (Array.isArray(l && l.productIds) ? l.productIds : []).map(String).filter(Boolean).slice(0, 40),
  })).filter((l) => l.service && l.productIds.length);
}

export async function saveServiceLinks(links, staff) {
  const seen = new Set();
  const clean = (Array.isArray(links) ? links : []).map((l) => ({
    service: clip(l && l.service, 150),
    productIds: [...new Set((Array.isArray(l && l.productIds) ? l.productIds : []).map((x) => clip(x, 60)).filter(Boolean))].slice(0, 40),
  })).filter((l) => l.service && l.productIds.length && !seen.has(normSvc(l.service)) && seen.add(normSvc(l.service))).slice(0, 400);
  await setDoc(doc(db, "inv_settings", "service_links"), { links: clean, ...stamp(staff) });
}

// Every appointment between two days (inclusive), each with its dateKey
export async function appointmentsBetween(fromKey, toKey) {
  const snap = await getDocs(query(collection(db, "appts_by_day"), where("date", ">=", fromKey), where("date", "<=", toKey)));
  return snap.docs.flatMap((d) => {
    const x = d.data() || {};
    const k = String(x.date || d.id);
    return (Array.isArray(x.appointments) ? x.appointments : []).map((a) => ({ ...a, dateKey: k }));
  });
}

// Services seen in appointments recently, busiest first (for Inventory → Service links)
export async function listServicesSeen(days = 90) {
  const appts = await appointmentsBetween(dayKey(new Date(Date.now() - days * 864e5)), dayKey());
  const m = new Map();
  appts.forEach((a) => (a.services || []).forEach((s) => {
    const k = normSvc(s);
    if (!k) return;
    const c = m.get(k) || { service: String(s).trim(), n: 0 };
    c.n++;
    m.set(k, c);
  }));
  return [...m.values()].sort((a, b) => b.n - a.n);
}

// Bookings with a linked service but no treatment record using one of its products.
// productId: only bookings whose services use this product. Returns { configured, items }.
export async function listUnrecordedTreatments({ fromKey, toKey, productId = "" } = {}) {
  if (!KEY_RE.test(fromKey || "") || !KEY_RE.test(toKey || "") || toKey < fromKey) return { configured: true, items: [] };
  const links = await getServiceLinks();
  if (!links.length) return { configured: false, items: [] };
  const byService = new Map(links.map((l) => [normSvc(l.service), l]));
  const [appts, usage] = await Promise.all([
    appointmentsBetween(fromKey, toKey),
    listUsageBetween(keyDate(fromKey), keyDate(addDaysKey(toKey, 4))),
  ]);
  const items = [];
  appts.forEach((a) => {
    if (NOT_SEEN_RE.test(String(a.status || ""))) return;
    const linked = [...new Set((a.services || []).map((s) => byService.get(normSvc(s))).filter(Boolean))];
    if (!linked.length) return;
    const pids = new Set(linked.flatMap((l) => l.productIds));
    if (productId && !pids.has(productId)) return;
    const aid = String(a.patientId || "").trim().toLowerCase();
    const an = normPerson(a.patientName);
    const lastKey = addDaysKey(a.dateKey, 3);
    const recorded = usage.some((u) => {
      const same = (aid && String(u.patientId || "").trim().toLowerCase() === aid) || (!!an && normPerson(u.patientName) === an);
      if (!same) return false;
      const uk = KEY_RE.test(u.recordDate || "") ? u.recordDate : u.at ? dayKey(u.at) : "";
      return uk >= a.dateKey && uk <= lastKey && u.lines.some((l) => pids.has(l.productId) && (Number(l.total) || 0) > 0);
    });
    if (!recorded) {
      items.push({
        dateKey: a.dateKey, time: a.time || "", sortMinutes: Number(a.sortMinutes) || 0,
        patientName: a.patientName || "", patientId: a.patientId || "", staff: a.staff || "",
        services: linked.map((l) => l.service), productIds: [...pids],
      });
    }
  });
  items.sort((a, b) => b.dateKey.localeCompare(a.dateKey) || a.sortMinutes - b.sortMinutes);
  return { configured: true, items };
}

/* ===================== Shared products: opened once, used across patients (e.g. numbing cream) ===================== */
// Stock counts sealed containers only. Opening one takes it off stock and starts an open container (inv_open).
// Each treatment record logs a use against it until someone marks it finished.

export const isSharedProduct = (p) => !!p && p.usage === "shared";
// Machine consumables (e.g. an Ulthera transducer): fitted to one machine, used by the line or shot until it runs out
export const isMachineProduct = (p) => !!p && p.usage === "machine" && !!p.dosePer;
// Running low at the product's own setting, otherwise about 2 treatments' worth (10% of one with no typical amount)
export function machineWarnAt(p) {
  const w = p && p.warnLeft !== null && p.warnLeft !== undefined ? Number(p.warnLeft) : NaN;
  if (Number.isFinite(w)) return w;
  const per = Number(p && p.perUse) || 0;
  return per ? per * 2 : Math.round((Number(p && p.dosePer) || 0) * 0.1);
}
// What's left, about how many treatments that is, and whether it's running low
export function machineLeft(p, left) {
  const per = Number(p && p.perUse) || 0;
  const n = Math.max(0, Math.round((Number(left) || 0) * 10) / 10);
  return { left: n, treatments: per ? Math.floor(n / per) : null, low: n <= machineWarnAt(p), out: n <= 0 };
}
export const FINISH_REASONS = ["Empty", "Past its use-by date", "Expired", "Contaminated or dropped", "Missing at the opening count", "Other"];

function normaliseOpen(d) {
  const x = d.data() || {};
  return {
    id: d.id, productId: String(x.productId || ""), productName: String(x.productName || ""), unit: String(x.unit || "item"),
    // "vial": a kit product's opened vial in JT storage / on the Shelf · "machine": fitted to the machine in place
    kind: ["vial", "machine"].includes(x.kind) ? x.kind : "shared",
    place: String(x.place || ""),
    size: Number(x.size) || 0, doseUnit: String(x.doseUnit || ""), perUse: Number(x.perUse) || 0,
    batch: String(x.batch || ""), expiry: String(x.expiry || ""), from: x.from === "jt" ? "jt" : "shelf",
    status: x.status === "finished" ? "finished" : "open",
    uses: Math.max(0, parseInt(x.uses, 10) || 0), used: Number(x.used) || 0,
    useBy: KEY_RE.test(x.useBy || "") ? x.useBy : "",
    openedBy: String(x.openedBy || ""), openedAt: toDate(x.openedAt), lastUsedAt: toDate(x.lastUsedAt),
    finishedBy: String(x.finishedBy || ""), finishedAt: toDate(x.finishedAt), finishReason: String(x.finishReason || ""),
    finishNote: String(x.finishNote || ""),
  };
}

// Open containers, oldest opened first
export async function listOpenContainers({ productId = "" } = {}) {
  const snap = await getDocs(query(collection(db, "inv_open"), where("status", "==", "open")));
  return snap.docs.map(normaliseOpen)
    .filter((c) => !productId || c.productId === productId)
    .sort((a, b) => (a.openedAt ? a.openedAt.getTime() : 0) - (b.openedAt ? b.openedAt.getTime() : 0));
}

// Every container opened in a date range (still open or finished), newest first
export async function listContainersBetween(from, to) {
  const snap = await getDocs(query(collection(db, "inv_open"), where("openedAt", ">=", from), where("openedAt", "<", to)));
  return snap.docs.map(normaliseOpen)
    .sort((a, b) => (b.openedAt ? b.openedAt.getTime() : 0) - (a.openedAt ? a.openedAt.getTime() : 0));
}

// About how many uses a container should give (10 mL ÷ 2 mL = 5), or null
export const expectedUses = (c) => (c && c.size > 0 && c.perUse > 0 ? Math.max(1, Math.round(c.size / c.perUse)) : null);

// "" (fine), "soon" (use-by within 3 days) or "overdue"
export function openState(c) {
  if (!c || !KEY_RE.test(c.useBy || "")) return "";
  const today = dayKey();
  if (c.useBy < today) return "overdue";
  return c.useBy <= addDaysKey(today, 3) ? "soon" : "";
}

function openDocData(productId, pd, { batch = "", expiry = "", loc = "shelf" }, staff, extra = {}) {
  const size = dosePerOf(pd.dosePer) || 0;
  const days = parseInt(pd.openDays, 10) || 0;
  let useBy = days > 0 ? addDaysKey(dayKey(), days) : "";
  if (KEY_RE.test(expiry || "") && (!useBy || expiry < useBy)) useBy = expiry; // never past the batch expiry
  return {
    productId, productName: String(pd.name || ""), unit: String(pd.stockUnit || "item"),
    size, doseUnit: size ? String(pd.doseUnit || "") : "", perUse: dosePerOf(pd.perUse) || 0,
    batch: clip(batch, 40), expiry: KEY_RE.test(expiry || "") ? expiry : "", from: loc === "jt" ? "jt" : "shelf",
    status: "open", uses: 0, used: 0, useBy,
    openedBy: who(staff), openedByUid: uid(), openedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    ...extra,
  };
}

function finishedFields(reason, staff, note = "") {
  return {
    status: "finished", finishReason: clip(reason, 60), finishNote: clip(note, 300),
    finishedAt: serverTimestamp(), finishedBy: who(staff), finishedByUid: uid(), updatedAt: serverTimestamp(),
  };
}

// Open one now (from the product's stock window): 1 comes off that batch
// Shared products: opened to use across patients. Kit products (e.g. Xeomin) in JT storage / on the Shelf:
// Restock opens the next vial, and its units are used until it's empty.
export async function openContainer(product, lot, staff, { anyPlace = false } = {}) {
  const vialKind = isKitProduct(product);
  const machineKind = isMachineProduct(product);
  if (!isSharedProduct(product) && !vialKind && !machineKind) throw new Error("This product isn't set up as shared across patients.");
  if (!lot || !["shelf", "jt"].includes(lot.loc)) throw new Error("Choose which one to open.");
  if (machineKind && (lot.loc !== "shelf" || (lot.place && lot.place !== product.machine && !anyPlace))) {
    throw new Error("Fit it from the machine's own spares or the Main shelf.");
  }
  const pRef = doc(db, "inv_products", product.id);
  const lRef = doc(db, "inv_lots", lot.id);
  const oRef = doc(collection(db, "inv_open"));
  await runTransaction(db, async (tx) => {
    const pSnap = await tx.get(pRef);
    const lSnap = await tx.get(lRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const have = lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0;
    if (have < 1) throw new Error(`There are none of that one left in ${locLabel(lot.loc)}. Reload and try again.`);
    const pd = pSnap.data();
    const s = pd.stock || {};
    const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
    stock[lot.loc] = Math.max(0, stock[lot.loc] - 1);
    tx.update(lRef, { qty: have - 1, updatedAt: serverTimestamp() });
    tx.update(pRef, { stock, stockAt: serverTimestamp() });
    tx.set(oRef, openDocData(product.id, pd, lot, staff,
      vialKind ? { kind: "vial" } : machineKind ? { kind: "machine", place: product.machine } : {}));
    logMove(tx, staff, {
      type: vialKind ? "vial-open" : machineKind ? "machine-fit" : "shared-open",
      productId: product.id, productName: product.name, unit: product.stockUnit,
      lines: [{ loc: lot.loc, place: lot.place || "", batch: lot.batch || "", expiry: lot.expiry || "", delta: -1 }],
      reason: vialKind ? "Vial opened (restock)" : machineKind ? "Fitted to its machine" : "Opened for sharing", ref: oRef.id,
    });
  });
  return oRef.id;
}

// Mark an open container finished (empty, past its use-by…). Stock doesn't change: it left stock when it was opened.
export async function finishContainer(c, { reason = "Empty", note = "" }, staff) {
  const why = FINISH_REASONS.includes(reason) ? reason : "Other";
  const text = clip(note, 300);
  if (why === "Other" && !text) throw new Error("Add a note saying why.");
  const ref = doc(db, "inv_open", c.id);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error("This no longer exists.");
    if (s.data().status !== "open") throw new Error("Someone has already marked this one finished. Reload to see it.");
    const x = normaliseOpen(s);
    const exp = expectedUses(x);
    tx.update(ref, finishedFields(why, staff, text));
    logMove(tx, staff, {
      type: "shared-finish", productId: x.productId, productName: x.productName, unit: x.unit,
      reason: why.slice(0, 60), ref: c.id, uses: x.uses, expectedUses: exp,
      note: [x.batch && `Batch ${x.batch}`, `${x.uses} use${x.uses === 1 ? "" : "s"}${exp ? ` (expected about ${exp})` : ""}`,
        x.used && x.doseUnit ? `${x.used} ${x.doseUnit} recorded` : "", text].filter(Boolean).join(" · ").slice(0, 500),
    });
  });
}

// A machine consumable fitted when no spare is recorded anywhere (staff took one the portal didn't know about).
// Nothing comes off stock: the new one is on the machine so its lines count down, and the gap is left for an Admin.
export async function fitWithoutSpare(product, staff, note = "") {
  if (!isMachineProduct(product) || !product.machine) throw new Error("This product isn't fitted to a machine.");
  const pSnap = await getDoc(doc(db, "inv_products", product.id));
  if (!pSnap.exists()) throw new Error("This product no longer exists.");
  const oRef = doc(collection(db, "inv_open"));
  const b = writeBatch(db);
  b.set(oRef, openDocData(product.id, pSnap.data(), { loc: "shelf" }, staff,
    { kind: "machine", place: product.machine, noStock: true }));
  logMove(b, staff, {
    type: "machine-fit", productId: product.id, productName: String(pSnap.data().name || product.name),
    unit: String(pSnap.data().stockUnit || product.stockUnit || "item"), lines: [],
    reason: "Fitted: no spare in stock", ref: oRef.id,
    note: ["No spare was recorded anywhere, so stock wasn't changed", clip(note, 200)].filter(Boolean).join(" · ").slice(0, 500),
  });
  await b.commit();
  return oRef.id;
}

/* ===================== Kit days: Start of Day (and later End of Day) per injector ===================== */
// One document per injector per day: inv_kitdays/<uid>__<YYYY-MM-DD>.
// start: the vial in use and a blind count of the kit (also saved as a kit check, so differences reach Count differences).
// end: added by End of Day later.

export const kitDayId = (staffUid, key) => `${staffUid}__${key}`;

function normaliseKitDay(d) {
  const x = d.data() || {};
  return {
    id: d.id, staffUid: String(x.staffUid || ""), staffName: String(x.staffName || ""), dateKey: String(x.dateKey || ""),
    start: x.start ? { ...x.start, at: toDate(x.start.at), items: Array.isArray(x.start.items) ? x.start.items : [] } : null,
    end: x.end ? { ...x.end, at: toDate(x.end.at), items: Array.isArray(x.end.items) ? x.end.items : [],
      answers: Array.isArray(x.end.answers) ? x.end.answers : [] } : null,
  };
}
// Today's record for the person logged in, or null
export async function getMyKitDay(key = dayKey()) {
  const s = await getDoc(doc(db, "inv_kitdays", kitDayId(uid(), key)));
  return s.exists() ? normaliseKitDay(s) : null;
}

// Batch numbers compared loosely: "a-123 " and "A123" are the same batch
const normBatch = (s) => String(s || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");

// The latest End of Day with kit counts before today (looks back up to 7 days), or null
async function lastKitEnd(me) {
  for (let i = 1; i <= 7; i++) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const s = await getDoc(doc(db, "inv_kitdays", kitDayId(me, dayKey(d))));
    if (!s.exists()) continue;
    const day = normaliseKitDay(s);
    if (day.end && day.end.at && day.end.items.length) return day;
  }
  return null;
}

// What a kit activity line is called on the investigation page
export const KIT_FLOW_LABELS = {
  "kit-take": "Taken from the Shelf", "kit-return": "Returned to the Shelf", "kit-use": "Used in treatment",
  "kit-discard": "Discarded", "kit-in": "Borrowed from a colleague", "kit-out": "Lent to a colleague",
};

// One line per thing that physically went in (+) or out (−) of an injector's kit, in units, oldest first:
// taken / returned, used on treatment records, discarded, borrowed / lent.
// Admin adjustments (accepted differences, usage corrections) don't move anything physically, so they're left out.
function kitFlowEvents(moves, loans, staffUid, productsById, since, until = null, productId = "") {
  const per = (pid) => Number((productsById.get(pid) || {}).dosePer) || 0;
  const inWin = (d) => !!d && d > since && (!until || d <= until);
  const out = [];
  moves.forEach((m) => {
    // Already in the kit (set by hand), only taken off the Shelf later: nothing physically went into the kit
    if (m.type === "kit-take" && m.reason === "Already in kit") return;
    // A paper record: it physically left the kit on the treatment day, so that's when it counts
    // A missed restock recorded later: its own time (just before the count that found it)
    const at = m.atFor ? toDate(m.atFor) : KEY_RE.test(m.effectiveDate || "") ? keyDate(m.effectiveDate) : m.at;
    if ((m.staffUid || m.byUid) !== staffUid || !inWin(at) || (productId && m.productId !== productId)) return;
    const kitDelta = (m.lines || []).filter((l) => l.loc === "kit").reduce((a, l) => a + (Number(l.delta) || 0), 0);
    let units;
    if (m.type === "kit-take" || m.type === "kit-return") units = kitDelta * per(m.productId);   // vials → units
    else if (m.type === "kit-use" || m.type === "kit-correct") units = kitDelta;                 // already units
    else if (m.type === "kit-discard") {
      const d = Number(m.discardUnits);
      units = -(Number.isFinite(d) ? d : Math.abs(kitDelta) * per(m.productId));
    } else return;
    if (!units) return;
    out.push({ at, type: m.type, productId: m.productId, units: round1(units), by: m.by || "",
      note: [m.reason, m.note].filter(Boolean).join(" · ") });
  });
  loans.forEach((l) => {
    if (!inWin(l.createdAt) || (productId && l.productId !== productId)) return;
    const u = round1(l.units);
    if (!u) return;
    if (l.toUid === staffUid) out.push({ at: l.createdAt, type: "kit-in", productId: l.productId, units: u, by: l.toName || "",
      note: `From ${l.fromName || "a colleague"}'s opened vial`, status: l.status });
    if (l.fromUid === staffUid) out.push({ at: l.createdAt, type: "kit-out", productId: l.productId, units: -u, by: l.toName || "",
      note: `To ${l.toName || "a colleague"}`, status: l.status });
  });
  return out.sort((a, b) => a.at - b.at);
}

// Units in (+) or out (−) of my kit since a moment, per product
async function kitFlowSince(since, productsById) {
  const me = uid();
  const [moves, loans] = await Promise.all([listMyKitMoves(500), listLoans(200).catch(() => [])]);
  const flow = new Map();
  kitFlowEvents(moves, loans, me, productsById, since).forEach((e) => {
    flow.set(e.productId, round1((flow.get(e.productId) || 0) + e.units));
  });
  return flow;
}

// What my kit should hold now, per product: my latest kit count plus everything recorded since (the same sum as Kit days).
// which "start": from the last End of Day. "end": from today's Start of Day, otherwise the last End of Day.
// → Map(productId → units). Products that weren't in that count aren't in the map.
export async function myKitExpected(which = "end") {
  const me = uid();
  let base = null;
  if (which === "end") {
    const today = await getMyKitDay().catch(() => null);
    const s = today && today.start;
    if (s && !s.notInjecting && s.at && (s.items || []).length) base = { at: s.at, items: s.items };
  }
  if (!base) {
    const last = await lastKitEnd(me).catch(() => null);
    if (last) base = { at: last.end.at, items: last.end.items };
  }
  const out = new Map();
  if (!base) return out;
  const products = await listProducts();
  const flow = await kitFlowSince(base.at, new Map(products.map((p) => [p.id, p])));
  base.items.forEach((it) => {
    if (it && it.productId) out.set(it.productId, round1((Number(it.counted) || 0) + (flow.get(it.productId) || 0)));
  });
  return out;
}

// The injector's answer when their count came out about a whole vial more (missed-vial.js). Kept with the count.
const cleanMissed = (list) => (Array.isArray(list) ? list : []).slice(0, 10).map((m) => ({
  productId: clip(m && m.productId, 60), vials: Math.max(0, parseInt(m && m.vials, 10) || 0),
  answer: m && m.answer === "yes" ? "yes" : "no",
  from: ["shelf", "jt", "colleague"].includes(m && m.from) ? m.from : "",
  colleague: clip(m && m.colleague, 80), when: m && m.when === "yesterday" ? "yesterday" : "today",
  n: Math.min(10, Math.max(0, parseInt(m && m.n, 10) || 0)), note: clip(m && m.note, 200), at: new Date().toISOString(),
})).filter((m) => m.productId);

// The investigation page for an overnight kit difference: everything that went in or out of that
// injector's kit for that product between their End of Day count and the Start of Day count that opened it
export async function kitOvernightEvidence(x) {
  const o = x.overnight || {};
  const staffUid = String(x.staffUid || "");
  const countAt = x.openedAt instanceof Date ? x.openedAt : new Date();
  const readDay = (key) => (KEY_RE.test(key || "") && staffUid
    ? getDoc(doc(db, "inv_kitdays", kitDayId(staffUid, key))).then((s) => (s.exists() ? normaliseKitDay(s) : null)).catch(() => null)
    : Promise.resolve(null));
  const [products, moves, loans, endDay, startDay] = await Promise.all([
    listProducts(), listMoves({ productId: x.productId, max: 2000 }), listAllLoans().catch(() => []),
    readDay(o.fromDateKey), readDay(x.dateKey),
  ]);
  const endAt = toDate(o.endAt) || (endDay && endDay.end && endDay.end.at) || null;
  const since = endAt || (KEY_RE.test(o.fromDateKey || "") ? keyDate(o.fromDateKey) : new Date(countAt.getTime() - 864e5));
  const events = kitFlowEvents(moves, loans, staffUid, new Map(products.map((p) => [p.id, p])), since, countAt, x.productId);
  const start = startDay && startDay.start;
  return {
    since, exactSince: !!endAt, countAt, events,
    total: round1(events.reduce((a, e) => a + e.units, 0)),
    endItem: endDay && endDay.end ? endDay.end.items.find((it) => it.productId === x.productId) || null : null,
    startItem: start ? (start.items || []).find((it) => it.productId === x.productId) || null : null,
    correctedAt: start ? toDate(start.correctedAt) : null,
    people: [...new Set([x.staffName, ...events.map((e) => e.by)].filter(Boolean))],
  };
}

// Typed rows (read off the labels) matched to the kit records. A record that wasn't typed counts as 0;
// a typed batch the records don't have is kept as "unknown" (counted, and flagged for an admin).
function matchKitRows(p, rowsIn, lots) {
  const tally = new Map(lots.map((k) => [k.id, { k, sealed: 0, open: 0 }]));
  const unknown = [];
  // A row is either just "units remaining" (Start / End of Day), or unopened + opened (older records)
  const rows = (Array.isArray(rowsIn) ? rowsIn : []).map((r) => {
    const units = r.units !== undefined && r.units !== null ? round1(Math.max(0, Number(r.units) || 0)) : null;
    return {
      batch: clip(r.batch, 40), expiry: KEY_RE.test(r.expiry || "") ? r.expiry : "",
      sealed: units === null ? Math.max(0, parseInt(r.sealed, 10) || 0) : 0,
      open: units === null ? round1(Math.max(0, Number(r.open) || 0)) : units,
      inUse: r.inUse === true, ref: "", expiryMismatch: false,
    };
  });
  rows.forEach((r) => {
    const nb = normBatch(r.batch);
    const same = lots.filter((k) => normBatch(k.batch) === nb);
    const k = same.find((c) => (c.expiry || "") === r.expiry) || same[0] || null;
    if (!k) { unknown.push(r); return; }
    const t = tally.get(k.id);
    t.sealed += r.sealed;
    t.open = round1(t.open + r.open);
    r.ref = k.id;
    r.expiryMismatch = !!r.expiry && !!k.expiry && r.expiry !== k.expiry;
  });
  return { rows, unknown, tally, lines: [...tally.values()].map((t) => ({ ref: t.k.id, sealed: t.sealed, open: t.open })) };
}

// One product's totals once the kit check is saved (byRef: the saved count's lines, by kit record)
function kitCountSummary(p, m, lots, byRef) {
  const unitsOf = (r) => round1(r.sealed * (Number(p.dosePer) || 0) + r.open);
  const lotOut = lots.map((k) => {
    const c = byRef.get(k.id) || {};
    const t = m.tally.get(k.id) || { sealed: 0, open: 0 };
    return { ref: k.id, batch: k.batch, expiry: k.expiry, typed: m.rows.some((r) => r.ref === k.id),
      sealed: t.sealed, open: t.open, counted: round1(c.counted), system: round1(c.system), variance: round1(c.variance) };
  });
  const unknownUnits = round1(m.unknown.reduce((a, r) => a + unitsOf(r), 0));
  const counted = round1(lotOut.reduce((a, l) => a + l.counted, 0) + unknownUnits);
  const system = round1(lotOut.reduce((a, l) => a + l.system, 0));
  return {
    lots: lotOut, counted, system, variance: round1(counted - system),
    rows: m.rows.map(({ batch, expiry, sealed, open, inUse, ref, expiryMismatch }) =>
      ({ batch, expiry, sealed, open, inUse, ref, expiryMismatch, units: unitsOf({ sealed, open }) })),
    unknown: m.unknown.map((r) => ({ batch: r.batch, expiry: r.expiry, units: unitsOf(r) })),
  };
}
// Start of Day: a blind count. The clinician types each batch from the label (nothing is shown to choose from).
// items: [{ productId, rows: [{ batch, expiry, sealed, open, inUse }] }]   (rows: [] = "None in my kit")
// 1. Typed batches are matched to the kit records; any batch in the records that wasn't typed counts as 0.
//    Saved as a kit check, so differences reach Count differences.
// 2. Batches that aren't in the kit records are kept and flagged.
// 3. Overnight: last End of Day + what was recorded since should equal what's counted now. If not, an investigation opens.
// Saving again the same day (before End of Day) corrects it: the start time stays, the earlier count is kept in
// start.previous and its kit check is marked as replaced. An investigation already opened stays with the admin.
export async function saveKitDayStart({ notInjecting = false, items = [], missed = [] }, staff) {
  const me = uid();
  const by = who(staff);
  const key = dayKey();
  const ref = doc(db, "inv_kitdays", kitDayId(me, key));

  const prevSnap = await getDoc(ref);
  const prevDay = prevSnap.exists() ? normaliseKitDay(prevSnap) : null;
  if (prevDay && prevDay.end) throw new Error("You've already ended today, so your start of day can't be changed.");
  const before = prevDay && prevDay.start ? prevDay.start : null;
  const startAt = before && before.at ? before.at : serverTimestamp();
  const editFields = before ? {
    correctedAt: serverTimestamp(),
    previous: [...(Array.isArray(before.previous) ? before.previous : []), {
      replacedAt: new Date().toISOString(), countId: before.countId || "", notInjecting: !!before.notInjecting,
      items: (before.items || []).map((it) => ({
        productId: String(it.productId || ""), productName: String(it.productName || ""),
        counted: Number(it.counted) || 0, inUse: it.inUse && it.inUse.batch ? String(it.inUse.batch) : "",
      })),
    }].slice(-5),
  } : {};
  const earlierInv = (pid) => {
    const it = before && (before.items || []).find((x) => x.productId === pid);
    return (it && it.overnight && it.overnight.investigationId) || "";
  };
  // The earlier kit check leaves Count differences (it stays on record, marked as replaced)
  const retire = async (newCountId) => {
    if (!before || !before.countId) return;
    await updateDoc(doc(db, "inv_counts", before.countId), {
      superseded: true, supersededBy: newCountId || "", supersededAt: serverTimestamp(), openCount: 0,
    }).catch((err) => console.warn("Couldn't mark the earlier kit check as replaced:", err));
  };

  if (notInjecting) {
    await setDoc(ref, {
      staffUid: me, staffName: by, dateKey: key,
      start: { at: startAt, notInjecting: true, items: [], countId: "", differences: 0, overnight: 0, ...editFields },
      updatedAt: serverTimestamp(),
    }, { merge: true });
    await retire("");
    return { notInjecting: true, differences: 0, overnight: 0, unknown: 0, edited: !!before };
  }

  const [products, kits] = await Promise.all([listProducts(), listKits({ mine: true })]);
  const byPid = new Map(products.map((p) => [p.id, p]));
  const lines = [];
  const work = [];
  for (const it of items) {
    const p = byPid.get(it.productId);
    if (!p) continue;
    const lots = kits.filter((k) => k.productId === p.id);
    const m = matchKitRows(p, it.rows, lots);
    lines.push(...m.lines);
    work.push({ p, lots, m });
  }
  if (!work.length) throw new Error("Count your kit, or tick “I'm not injecting today”.");

  // 1. Against the kit records
  const count = lines.length
    ? await saveCount({ kind: "kit", lines, note: before ? "Start of day (corrected)" : "Start of day (blind)" }, staff)
    : null;
  const byRef = new Map(((count && count.lines) || []).map((l) => [l.ref, l]));

  // 3. Overnight: since the last End of Day
  const lastEnd = await lastKitEnd(me).catch(() => null);
  const flow = lastEnd ? await kitFlowSince(lastEnd.end.at, byPid).catch(() => null) : null;

  const at = new Date().toISOString();
  const batch = writeBatch(db);
  const opened = [];
  const out = work.map(({ p, lots, m }) => {
    const s = kitCountSummary(p, m, lots, byRef);
    const use = m.rows.find((r) => r.inUse) || null;
    const e = lastEnd ? lastEnd.end.items.find((x) => x.productId === p.id) : null;
    let overnight = { compared: false,
      reason: !lastEnd ? "No End of Day count in the last 7 days" : !e ? "Not counted at the last End of Day" : !flow ? "Couldn't load kit activity" : "" };
    if (lastEnd && e && flow) {
      const endCounted = round1(e.counted);
      const moved = round1(flow.get(p.id) || 0);
      const expected = round1(endCounted + moved);
      const gap = round1(s.counted - expected);
      overnight = { compared: true, fromDateKey: lastEnd.dateKey, endCounted, moved, expected, gap, investigationId: earlierInv(p.id) };
      // Off by no more than the accepted range (Products → Edit): noted, but no investigation
      overnight.withinRange = Math.abs(gap) >= 0.05 && withinKitRange(p, gap);
      if (Math.abs(gap) >= 0.05 && !overnight.withinRange && !overnight.investigationId) {   // one investigation per product per day
        const iRef = doc(collection(db, "inv_investigations"));
        overnight.investigationId = iRef.id;
        opened.push(iRef.id);
        const u = p.doseUnit || "units";
        batch.set(iRef, {
          kind: "kit-overnight", countId: count ? count.id : "", line: -1,
          productId: p.id, productName: p.name, loc: "kit", ref: "", staffUid: me, staffName: by,
          batch: "", expiry: "", batchLabel: p.batchLabel || "Batch", unit: u,
          digital: expected, counted: s.counted, variance: gap, countNote: "", dateKey: key,
          status: "review", aloneApproved: true,
          overnight: { fromDateKey: lastEnd.dateKey, endCounted, moved, expected, endAt: lastEnd.end.at },
          openedBy: by, openedByUid: me, openedAt: serverTimestamp(), updatedAt: serverTimestamp(),
          events: [{ at, by, action: "Opened: overnight kit difference",
            note: `End of day ${lastEnd.dateKey}: ${endCounted} ${u}. Recorded since: ${moved >= 0 ? "+" : ""}${moved}. `
              + `Expected ${expected}, counted ${s.counted}${before ? " (corrected count)" : " this morning"} (${gap > 0 ? "+" : ""}${gap}).` }],
        });
      }
    }
    return {
      productId: p.id, productName: p.name, doseUnit: p.doseUnit || "units",
      rows: s.rows, inUse: use ? { batch: use.batch, expiry: use.expiry, ref: use.ref } : null,
      lots: s.lots, unknown: s.unknown, counted: s.counted, system: s.system, variance: s.variance, overnight,
    };
  });

  if (opened.length) {
    batch.set(doc(collection(db, "notify_outbox")), outboxDoc("investigation.opened", { ids: opened, countId: count ? count.id : "" }, me));
  }
  const differences = count ? count.lines.filter((l) => l.status === "open").length : 0;
  batch.set(ref, {
    staffUid: me, staffName: by, dateKey: key,
    start: { at: startAt, notInjecting: false, blind: true, items: out, countId: count ? count.id : "",
      differences, overnight: opened.length, missed: cleanMissed(missed), ...editFields },
    updatedAt: serverTimestamp(),
  }, { merge: true });
  await batch.commit();
  await retire(count ? count.id : "");
  if (opened.length) pingNotify();

  return {
    notInjecting: false, differences, overnight: opened.length, edited: !!before,
    unknown: out.reduce((a, o) => a + o.unknown.length, 0),
  };
}

// Start of Day with no kit to count (everyone who isn't counting a kit): just the time they started. Once per day.
export async function saveDayStart(staff) {
  const me = uid();
  const key = dayKey();
  const ref = doc(db, "inv_kitdays", kitDayId(me, key));
  const s = await getDoc(ref);
  if (s.exists() && s.data().start) return false;   // already started today
  await setDoc(ref, {
    staffUid: me, staffName: who(staff), dateKey: key,
    start: { at: serverTimestamp(), kit: false, notInjecting: false, items: [], countId: "", differences: 0, overnight: 0 },
    updatedAt: serverTimestamp(),
  }, { merge: true });
  return true;
}
// End of Day: a blind kit count typed from the labels (injectors) and the answers to the admin's questions. Once per day.
// items: [{ productId, productName, doseUnit, usedToday, rows: [{ batch, expiry, sealed, open }] }]   (rows: [] = "None in my kit")
// answers: [{ id, label, type, value, text }]
export async function saveKitDayEnd({ items = [], answers = [], missed = [] }, staff) {
  const me = uid();
  const by = who(staff);
  const key = dayKey();
  const ref = doc(db, "inv_kitdays", kitDayId(me, key));
  const existing = await getDoc(ref);
  if (existing.exists() && existing.data().end) throw new Error("You've already ended today. Reload to see it.");

  const lines = [];
  const work = [];
  if (items.length) {
    const [products, kits] = await Promise.all([listProducts(), listKits({ mine: true })]);
    const byPid = new Map(products.map((p) => [p.id, p]));
    items.forEach((it) => {
      const p = byPid.get(it.productId);
      if (!p) return;
      const lots = kits.filter((k) => k.productId === p.id);
      const m = matchKitRows(p, it.rows, lots);
      lines.push(...m.lines);
      work.push({ p, it, lots, m });
    });
  }
  const count = lines.length ? await saveCount({ kind: "kit", lines, note: "End of day" }, staff) : null;
  const byRef = new Map(((count && count.lines) || []).map((l) => [l.ref, l]));

  const out = work.map(({ p, it, lots, m }) => {
    const s = kitCountSummary(p, m, lots, byRef);
    return {
      productId: p.id, productName: p.name, doseUnit: p.doseUnit || "units", usedToday: round1(it.usedToday),
      counted: s.counted, system: s.system, variance: s.variance, lots: s.lots, rows: s.rows, unknown: s.unknown,
    };
  });
  const cleanAnswers = (Array.isArray(answers) ? answers : []).slice(0, 40).map((a) => ({
    id: clip(a.id, 40), label: clip(a.label, 200), type: clip(a.type, 20),
    value: typeof a.value === "number" && Number.isFinite(a.value) ? a.value : clip(a.value, 2000),
    text: clip(a.text, 2000),
  }));
  const differences = count ? count.lines.filter((l) => l.status === "open").length : 0;

  await setDoc(ref, {
    staffUid: me, staffName: by, dateKey: key,
    end: { at: serverTimestamp(), items: out, answers: cleanAnswers, countId: count ? count.id : "", differences,
      missed: cleanMissed(missed) },
    updatedAt: serverTimestamp(),
  }, { merge: true });
  return { differences, items: out };
}

// Every kit day between two dates (from inclusive, to exclusive), newest first. Admin / Reporting.
export async function listKitDays(from, to) {
  const snap = await getDocs(query(collection(db, "inv_kitdays"),
    where("dateKey", ">=", dayKey(from)), where("dateKey", "<", dayKey(to))));
  return snap.docs.map(normaliseKitDay).sort((a, b) => b.dateKey.localeCompare(a.dateKey) || a.staffName.localeCompare(b.staffName));
}

/* ===================== Sales: products checked out to patients (the Scanner now, the checkout later) ===================== */
// Every sale comes off the Shelf, oldest expiry first, in one transaction with the activity log and the sale record.
// A sale never fails for lack of stock: whatever the system didn't have is saved as short, to count and sort out.

export async function listSalesOn(key = dayKey()) {
  const snap = await getDocs(query(collection(db, "inv_sales"), where("dateKey", "==", key)));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at) };
  });
}

// sale = { source: "scan" | "pos" | "invoice", scanId, invoiceId, patientName, apptDate, provider, note, lines: [{ productId, qty, fee }] }
// saleId (optional): a fixed record id, so the same sale is never recorded twice. The second time returns { already: true }.
// deduct: false saves the record without changing stock (a billing sheet kept as evidence).
// also(tx, saleId): extra writes in the same transaction (e.g. the scan record). Returns { id, lines, short, already }.
export async function recordSale(sale, staff, { also = null, saleId = "", deduct = true } = {}) {
  const me = uid();
  const by = who(staff);
  const source = ["pos", "invoice", "manual"].includes(sale.source) ? sale.source : "scan";
  const want = new Map();
  (sale.lines || []).forEach((l) => {
    const pid = clip(l.productId, 60);
    const q = Math.min(99, Math.max(0, parseInt(l.qty, 10) || 0));
    if (!pid || !q) return;
    const cur = want.get(pid) || { productId: pid, qty: 0, fee: 0, hasFee: false };
    cur.qty += q;
    if (l.fee !== null && l.fee !== undefined && l.fee !== "" && Number.isFinite(Number(l.fee))) {
      cur.fee = round2(cur.fee + Number(l.fee));
      cur.hasFee = true;
    }
    want.set(pid, cur);
  });
  const items = [...want.values()].slice(0, 40);
  if (!items.length) throw new Error("Nothing to take off the Shelf.");

  // The batches it can be sold from: a display set to "Sales come from here" first, then the Main shelf, oldest expiry first.
  // Rooms and machines are never sold from. Quantities are read again inside the transaction.
  const lotIds = new Map();
  if (deduct) {
    const salePlaces = new Set((await getPlaces().catch(() => [])).filter((p) => p.active && p.sales).map((p) => p.id));
    await Promise.all(items.map(async (it) => {
      const snap = await getDocs(query(collection(db, "inv_lots"), where("productId", "==", it.productId)));
      lotIds.set(it.productId, snap.docs.map(normaliseLot)
        .filter((l) => l.loc === "shelf" && l.qty > 0 && (!l.place || salePlaces.has(l.place)))
        .sort((a, b) => (b.place ? 1 : 0) - (a.place ? 1 : 0) || fefo(a, b)).map((l) => l.id));
    }));
  }

  const saleRef = saleId ? doc(db, "inv_sales", clip(saleId, 140)) : doc(collection(db, "inv_sales"));
  let result = null;
  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    if (saleId) {
      const was = await tx.get(saleRef);
      if (was.exists()) { result = { id: saleRef.id, lines: [], short: false, already: true }; return; }
    }
    const prods = new Map();
    const lots = new Map();
    for (const it of items) {
      const ps = await tx.get(doc(db, "inv_products", it.productId));
      if (!ps.exists()) throw new Error("A product on this sale no longer exists.");
      prods.set(it.productId, ps);
      for (const id of lotIds.get(it.productId) || []) lots.set(id, await tx.get(doc(db, "inv_lots", id)));
    }

    // ---- Writes ----
    const reason = source === "pos" ? "Checkout" : source === "invoice" ? "Timely invoice"
      : source === "manual" ? "Recorded by hand" : "Billing sheet scan";
    // Invoice and hand-recorded sales count as sold on their date, whenever they're entered
    const effective = (source === "invoice" || source === "manual") && KEY_RE.test(sale.apptDate || "") ? sale.apptDate : "";
    const who2 = [sale.invoiceId && `Invoice ${sale.invoiceId}`, sale.patientName, sale.provider,
      source === "manual" && sale.note].filter(Boolean).join(" · ");
    const out = items.map((it) => {
      const ps = prods.get(it.productId);
      const pd = ps.data();
      let left = it.qty;
      const rows = [];
      if (deduct) {
        for (const id of lotIds.get(it.productId) || []) {
          if (!left) break;
          const s = lots.get(id);
          if (!s || !s.exists()) continue;
          const d = s.data();
          const have = Number(d.qty) || 0;
          if (have <= 0) continue;
          const n = Math.min(have, left);
          tx.update(s.ref, { qty: have - n, updatedAt: serverTimestamp() });
          rows.push({ batch: String(d.batch || ""), expiry: String(d.expiry || ""), place: placeOfId(s.id), taken: n });
          left -= n;
        }
      }
      const taken = it.qty - left;
      if (deduct && taken) {
        const st = pd.stock || {};
        tx.update(ps.ref, { stock: { shelf: Math.max(0, (Number(st.shelf) || 0) - taken), jt: Number(st.jt) || 0 }, stockAt: serverTimestamp() });
        logMove(tx, staff, {
          type: "sale", productId: it.productId, productName: String(pd.name || ""), unit: String(pd.stockUnit || "item"),
          lines: rows.map((r) => ({ loc: "shelf", place: r.place || "", batch: r.batch, expiry: r.expiry, delta: -r.taken })),
          reason, note: [effective && `Sold ${effective}`, who2].filter(Boolean).join(" · ").slice(0, 500), ref: saleRef.id,
          effectiveDate: effective,
        });
      }
      return {
        productId: it.productId, name: String(pd.name || ""), unit: String(pd.stockUnit || "item"),
        qty: it.qty, fee: it.hasFee ? it.fee : null, taken: deduct ? taken : 0, short: deduct ? it.qty - taken : 0, rows,
      };
    });
    const short = out.some((l) => l.short > 0);
    tx.set(saleRef, {
      source, scanId: clip(sale.scanId, 40), invoiceId: clip(sale.invoiceId, 60),
      patientName: clip(sale.patientName, 150), apptDate: KEY_RE.test(sale.apptDate || "") ? sale.apptDate : "",
      provider: clip(sale.provider, 80), note: clip(sale.note, 500),
      lines: out, short, deducted: deduct, total: round2(out.reduce((a, l) => a + (l.fee || 0), 0)),
      voided: false, dateKey: dayKey(), by, byUid: me, at: serverTimestamp(),
    });
    if (also) also(tx, saleRef.id, out);
    result = { id: saleRef.id, lines: out, short, already: false };
  });
  return result;
}

// Purchase order email templates (Supplier → Purchase order email). Placeholders → [tag, what it fills in with]
export const PO_EMAIL_TAGS = [
  ["{Contact first name}", "The supplier's contact first name"],
  ["{Contact name}", "The supplier's contact full name"],
  ["{Supplier}", "The supplier's company name"],
  ["{PO number}", "The purchase order number"],
  ["{Order date}", "The date the order was placed"],
  ["{Account number}", "Our account number with them"],
  ["{Item count}", "How many lines are on the order"],
  ["{My name}", "The staff member sending it"],
  ["{Order table}", "Where the order's items go. Without it, they go after the message"],
];
// Finds {Order table} (any spacing or capitals). fillPoTemplate leaves it alone; it's swapped for the table when sending.
export const PO_ORDER_TAG_RE = /\{\s*order\s+table\s*\}/i;
// Fills a subject or message from the supplier's template. Unknown {tags} are left as typed.
export function fillPoTemplate(text, { po, supplier, staff }) {
  const s = supplier || {};
  const contact = String(s.contactName || "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((po && po.orderDate) || "");
  const orderDate = m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" }) : "";
  const n = po && Array.isArray(po.lines) ? po.lines.length : 0;
  const vals = {
    "contact first name": contact.split(/\s+/)[0] || "there",
    "contact name": contact || "there",
    "supplier": s.name || (po && po.supplier && po.supplier.name) || "",
    "po number": (po && po.number) || "",
    "order date": orderDate,
    "account number": s.accountNo || "",
    "item count": `${n} item${n === 1 ? "" : "s"}`,
    "my name": String((staff && staff.name) || "").trim(),
  };
  return String(text || "").replace(/\{\s*([^{}]+?)\s*\}/g, (all, k) => {
    const v = vals[k.toLowerCase().replace(/\s+/g, " ")];
    return v === undefined ? all : v;
  });
}

/* ===================== Timely invoices: what was sold comes off the Shelf ===================== */
// Invoices are the source of truth for retail. Each invoice line whose product name links to a stock product
// comes off the Shelf (oldest expiry first). One record per invoice + product, so uploading the same invoice again,
// or linking a name later and applying again, never takes anything off twice.
// Nothing dated before the start date is applied. No start date = nothing is applied at all.

export const INVOICE_NOT_STOCK = "-";
export const invoiceNameKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export async function getInvoiceSettings() {
  const s = await getDoc(doc(db, "inv_settings", "invoices"));
  const d = s.exists() ? s.data() : {};
  return {
    startDate: KEY_RE.test(d.startDate || "") ? d.startDate : "",
    links: (Array.isArray(d.links) ? d.links : [])
      .map((l) => ({ name: clip(l && l.name, 150), productId: clip(l && l.productId, 60) }))
      .filter((l) => l.name && l.productId),
    by: String(d.updatedBy || ""), at: toDate(d.updatedAt),
  };
}

export async function saveInvoiceSettings({ startDate = "", links = [] }, staff) {
  if (startDate && (!KEY_RE.test(startDate) || startDate > dayKey())) throw new Error("Check the start date: it can't be in the future.");
  const seen = new Set();
  const clean = (Array.isArray(links) ? links : [])
    .map((l) => ({ name: clip(l && l.name, 150), productId: clip(l && l.productId, 60) }))
    .filter((l) => l.name && l.productId && !seen.has(invoiceNameKey(l.name)) && seen.add(invoiceNameKey(l.name)))
    .slice(0, 1000);
  await setDoc(doc(db, "inv_settings", "invoices"), { startDate: startDate || "", links: clean, ...stamp(staff) });
}

// rows: [{ invoiceId, date: "YYYY-MM-DD", patientName, staffName, product, qty }]  (qty optional: 1 when missing)
export async function applyInvoiceSales(rows, staff, onProgress = () => {}) {
  const [cfg, products] = await Promise.all([getInvoiceSettings(), listProducts()]);
  const res = { started: !!cfg.startDate, startDate: cfg.startDate, applied: 0, already: 0, before: 0,
    short: [], unlinked: [], refunds: [], failed: [] };
  if (!cfg.startDate) return res;

  const live = new Map(products.filter((p) => p.active).map((p) => [p.id, p]));
  const link = new Map([...live.values()].map((p) => [invoiceNameKey(p.name), p.id]));   // exact name matches link by themselves
  cfg.links.forEach((l) => link.set(invoiceNameKey(l.name), l.productId));                // saved links win

  const sales = new Map();
  const unlinked = new Map();
  (rows || []).forEach((r) => {
    const invoiceId = clip(r.invoiceId, 60);
    const date = KEY_RE.test(r.date || "") ? r.date : "";
    const name = clip(r.product, 150);
    if (!invoiceId || !date || !name) return;
    if (date < cfg.startDate) { res.before++; return; }
    const key = invoiceNameKey(name);
    const pid = link.get(key);
    if (pid === INVOICE_NOT_STOCK) return;
    const q = r.qty === undefined || r.qty === null || r.qty === "" ? 1 : Number(r.qty);
    if (!Number.isFinite(q) || q === 0) return;
    if (q < 0) {   // refunds are listed for staff, not put back automatically
      res.refunds.push({ invoiceId, date, patientName: clip(r.patientName, 150), product: name, qty: -q });
      return;
    }
    if (!pid || !live.has(pid)) {
      const u = unlinked.get(key) || { name, lines: 0, last: "" };
      u.lines++;
      if (date > u.last) u.last = date;
      unlinked.set(key, u);
      return;
    }
    const id = `invoice__${slug(invoiceId)}__${pid}`;
    const s = sales.get(id) || { id, invoiceId, date, patientName: clip(r.patientName, 150), staffName: clip(r.staffName, 80), productId: pid, qty: 0 };
    s.qty += Math.max(1, Math.round(q));
    sales.set(id, s);
  });
  res.unlinked = [...unlinked.values()].sort((a, b) => b.lines - a.lines);

  const applied = [];   // sold this time: used to correct counts done before the upload
  const queue = [...sales.values()];
  const total = queue.length;
  let done = 0;
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const s = queue.shift();
      try {
        const r = await recordSale({
          source: "invoice", invoiceId: s.invoiceId, patientName: s.patientName, apptDate: s.date, provider: s.staffName,
          lines: [{ productId: s.productId, qty: s.qty }],
        }, staff, { saleId: s.id });
        if (r.already) res.already++;
        else {
          res.applied++;
          const l = r.lines[0];
          if (l) applied.push({ saleId: r.id, productId: s.productId, date: s.date, rows: l.rows || [] });
          if (l && l.short > 0) res.short.push({ invoiceId: s.invoiceId, patientName: s.patientName, name: l.name, short: l.short, unit: l.unit });
        }
      } catch (err) {
        console.error("Invoice sale failed:", s.invoiceId, err);
        res.failed.push({ invoiceId: s.invoiceId, name: (live.get(s.productId) || {}).name || "",
          msg: err && err.code === "permission-denied" ? "No access to Inventory" : (err && err.message) || "Couldn't save" });
      }
      onProgress(++done, total);
    }
  }));
  res.backdated = await backdateCounts(applied, staff)
    .catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; });
  return res;
}

// An opening count done after the day stock left, but before it was entered, compared against digital that still
// included it. Each affected line gets its digital and difference corrected. A difference that becomes 0 is matched;
// an investigation that becomes 0 closes by itself. Accepted, explained or starting-stock lines are never changed
// (stock was already adjusted for them): they're listed instead.
// applied: [{ saleId, productId, date, loc ("shelf" if missing), rows: [{ batch, expiry, taken }] }]
// kind: "sale" (Timely invoices, sales recorded by hand) or "use" (treatments recorded from paper)
// before: only counts saved before this moment (e.g. a write-off that already took the stock off digital)
// until (YYYY-MM-DD, optional): only counts on or before that day
export async function backdateCounts(applied, staff, { kind = "sale", before = null, until = "" } = {}) {
  const out = { lines: 0, closed: 0, skipped: [], failed: 0 };
  const list = applied.filter((a) => (a.rows || []).some((r) => Number(r.taken) > 0));
  if (!list.length) return out;
  const TEXT = {
    use: {
      outcome: "late-record", line: "Used before the count; recorded later",
      inv: "Used on a patient before the count; recorded afterwards. Stock wasn't changed.",
      fixed: "Corrected: used before the count, recorded later", closed: "Closed: used before the count, recorded later",
      what: "used on patients before the count", count: "Corrected for treatments recorded after the count",
    },
    sale: {
      outcome: "late-invoice", line: "Sold before the count; invoice uploaded later",
      inv: "Sold before the count; the invoice was uploaded after it. Stock wasn't changed.",
      fixed: "Corrected: sold before the count, invoice uploaded later", closed: "Closed: sold before the count, invoice uploaded later",
      what: "sold on invoices dated before the count", count: "Corrected for invoices uploaded after the count",
    },
    writeoff: {
      outcome: "late-writeoff", line: "Written off before the count; recorded later",
      inv: "Written off before the count; recorded afterwards. Stock wasn't changed.",
      fixed: "Corrected: written off before the count, recorded later", closed: "Closed: written off before the count, recorded later",
      what: "written off before the count", count: "Corrected for write-offs recorded after the count",
    },
    // A write-off changed afterwards: the old one is taken back out of the counts done after its date
    unwriteoff: {
      outcome: "late-writeoff", add: true, line: "A write-off before the count was changed afterwards",
      inv: "A write-off before the count was changed afterwards. Stock wasn't changed.",
      fixed: "Corrected: a write-off before the count was changed", closed: "Closed: a write-off before the count was changed",
      what: "from a write-off changed after the count", count: "Corrected for a write-off changed after the count",
    },
    // Stock added on an earlier day: counts done since then had it there, so their digital goes up
    added: {
      outcome: "late-add", add: true, line: "Added before the count; recorded later",
      inv: "Stock was added before the count; it was recorded afterwards. Stock wasn't changed.",
      fixed: "Corrected: added before the count, recorded later", closed: "Closed: added before the count, recorded later",
      what: "added before the count", count: "Corrected for stock added after the count",
    },
    // A delivery received in the portal after the count, but on the shelf before it: digital goes up
    received: {
      outcome: "late-receive", add: true, line: "Delivered before the count; received later",
      inv: "It was delivered before the count, but received in the portal afterwards. Stock wasn't changed.",
      fixed: "Corrected: delivered before the count, received later", closed: "Closed: delivered before the count, received later",
      what: "delivered before the count", count: "Corrected for a delivery received after the count",
    },
    // A vial taken into an injector's kit before the count, recorded later (Kit days → Record the missed restock)
    kit: {
      outcome: "late-kit", line: "Taken into a kit before the count; recorded later",
      inv: "Taken into an injector's kit before the count; recorded afterwards. Stock wasn't changed.",
      fixed: "Corrected: taken into a kit before the count, recorded later", closed: "Closed: taken into a kit before the count, recorded later",
      what: "taken into a kit before the count", count: "Corrected for a missed kit restock",
    },
    // Returns put stock back, so the count's digital goes UP instead of down
    return: {
      outcome: "late-return", line: "Returned before the count; recorded later", add: true,
      inv: "A patient returned it before the count; it was recorded afterwards. Stock wasn't changed.",
      fixed: "Corrected: returned before the count, recorded later", closed: "Closed: returned before the count, recorded later",
      what: "returned by patients before the count", count: "Corrected for returns recorded after the count",
    },
  };
  const T = TEXT[kind] || TEXT.sale;
  const from = addDaysKey(list.map((a) => a.date).sort()[0], 1);
  const counts = (await listCounts({ from }))
    .filter((c) => c.kind === "opening" && !c.superseded && (!before || (c.at && c.at < before))
      && (!until || (c.dateKey || "") <= until));
  const by = who(staff);
  const me = uid();

  for (const c of counts) {
    // What each line should also have had taken off
    const adds = new Map();
    c.lines.forEach((l, i) => {
      if (l.loc === "kit") return;
      let n = 0;
      const ids = [];
      list.forEach((a) => {
        if (a.productId !== l.productId || (a.loc || "shelf") !== l.loc) return;
        if (a.date >= c.dateKey) return;                                   // on or after the count day: not affected
        if ((l.lateSaleIds || []).includes(a.saleId)) return;              // already corrected
        const t = a.rows.filter((r) => (r.place || a.place || "") === (l.place || "")
          && (r.batch || "") === (l.batch || "") && (r.expiry || "") === (l.expiry || ""))
          .reduce((s, r) => s + (Number(r.taken) || 0), 0);
        if (t) { n += t; ids.push(a.saleId); }
      });
      if (n) adds.set(i, { n, ids });
    });
    if (!adds.size) continue;

    try {
      let changed = 0, closed = 0;
      const skipped = [];
      await runTransaction(db, async (tx) => {
        changed = 0; closed = 0; skipped.length = 0;
        // ---- Reads ----
        const cRef = doc(db, "inv_counts", c.id);
        const s = await tx.get(cRef);
        if (!s.exists()) return;
        const lines = (Array.isArray(s.data().lines) ? s.data().lines : []).map((l) => ({ ...l }));
        const invs = new Map();
        for (const [i] of adds) {
          const l = lines[i];
          if (l && l.status === "investigating" && l.investigationId && !invs.has(l.investigationId)) {
            invs.set(l.investigationId, await tx.get(doc(db, "inv_investigations", l.investigationId)));
          }
        }

        // ---- Writes ----
        const at = new Date().toISOString();
        adds.forEach(({ n, ids }, i) => {
          const l = lines[i];
          if (!l) return;
          if (["accepted", "explained", "baseline"].includes(l.status)) { skipped.push(`${l.productName} (${c.dateKey})`); return; }
          const d = T.add ? -n : n;                                         // NEW
          l.system = Math.max(0, (Number(l.system) || 0) - d);              // was - n
          l.variance = (Number(l.counted) || 0) - l.system;
          l.lateSales = (Number(l.lateSales) || 0) + n;
          l.lateSaleIds = [...(l.lateSaleIds || []), ...ids].slice(-50);
          changed++;
          if (l.status !== "investigating") { l.status = l.variance ? "open" : "ok"; return; }

          const iSnap = invs.get(l.investigationId);
          if (!iSnap || !iSnap.exists() || iSnap.data().status === "closed") return;
          const x = iSnap.data();
          const digital = Math.max(0, (Number(x.digital) || 0) - d);        // was - n
          const upd = { digital, variance: (Number(x.counted) || 0) - digital, updatedAt: serverTimestamp() };
          if (x.recount) {   // the recount was also before it was entered
            const rd = Math.max(0, (Number(x.recount.digital) || 0) - d);   // was - n
            upd.recount = { ...x.recount, digital: rd, variance: (Number(x.recount.counted) || 0) - rd };
          }
          const left = upd.recount ? upd.recount.variance : upd.variance;
          if (!left) {
            Object.assign(upd, {
              status: "closed", outcome: T.outcome, applied: 0, outcomeNote: T.inv,
              closedAt: serverTimestamp(), closedBy: by, closedByUid: me,
            });
            l.status = "explained";
            l.note = T.line;
            closed++;
          }
          upd.events = arrayUnion({ at, by, action: left ? T.fixed : T.closed,
            note: `${n} ${T.what}. Difference now ${left > 0 ? "+" : ""}${left}` });
          tx.update(iSnap.ref, upd);
        });
        if (!changed) return;
        tx.update(cRef, {
          lines, openCount: lines.filter((l) => l.status === "open").length, updatedAt: serverTimestamp(), updatedBy: by,
          events: arrayUnion({ at, by, action: T.count, note: `${changed} line${changed === 1 ? "" : "s"}` }),
        });
      });
      out.lines += changed;
      out.closed += closed;
      out.skipped.push(...skipped);
    } catch (err) {
      console.warn("Count not corrected:", c.id, err);
      out.failed++;
    }
  }
  return out;
}

/* ---------- A sale recorded by hand (not on a Timely invoice), dated when it happened ---------- */
// E.g. a sample, a staff purchase, or a sale from before invoices started taking stock off.
// Comes off the Shelf (oldest expiry first). Opening counts done after that date are corrected, like a late invoice.
export async function recordManualSale(product, { date, qty, patientName = "", note = "" }, staff) {
  if (!KEY_RE.test(date || "") || date > dayKey()) throw new Error("Choose the date it was sold. It can't be in the future.");
  const n = parseInt(qty, 10);
  if (!(n >= 1 && n <= 99)) throw new Error("Enter how many (1 to 99).");
  const why = clip(note, 300);
  if (!why) throw new Error("Add a note saying why it's recorded here, e.g. Sold before invoices took stock off.");
  const r = await recordSale({
    source: "manual", patientName: clip(patientName, 150), apptDate: date, note: why,
    lines: [{ productId: product.id, qty: n }],
  }, staff);
  const l = r.lines[0];
  const backdated = date < dayKey() && l
    ? await backdateCounts([{ saleId: r.id, productId: product.id, date, rows: l.rows || [] }], staff)
      .catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; })
    : { lines: 0, closed: 0, skipped: [], failed: 0 };
  return { ...r, backdated };
}/* ===================== Undoing a write-off, and treatments recorded from paper ===================== */

// Undoes a write-off, or a "Used on a patient" paper record. Stock goes back into the same batches, the entry
// stays in the activity marked Undone, and a fixed id means it can only ever be undone once.
// A paper record's usage is cleared on the patient's record (the original is kept, with the reason), so it no
// longer counts as usage. Write-offs that were undone are left out of wastage.
export async function undoMove(move, reason, staff) {
  const paper = !!move && move.type === "use" && move.paper === true && !!move.ref;
  const room = !!move && move.type === "room-use";
  if (!move || (move.type !== "writeoff" && !paper && !room)) throw new Error("Only write-offs, paper records and room usage can be undone here.");
  const why = clip(reason, 300);
  if (!why) throw new Error(paper ? "Add a reason, e.g. Recorded on the wrong patient." : "Add a reason, e.g. Written off by mistake.");
  const lines = (move.lines || [])
    .map((l) => ({ loc: l.loc === "jt" ? "jt" : "shelf", place: String(l.place || ""), batch: String(l.batch || ""), expiry: String(l.expiry || ""), delta: -(Number(l.delta) || 0) }))
    .filter((l) => l.delta > 0);
  if (!lines.length && !room) throw new Error("There's nothing to put back.");   // room usage only logged: just marked Undone
  const me = uid();
  const by = who(staff);
  const pRef = doc(db, "inv_products", move.productId);
  const refs = lines.map((l) => doc(db, "inv_lots", lotId(move.productId, l.loc, l.batch, l.expiry, l.place)));
  const undoRef = doc(db, "inv_moves", `undo__${move.id}`);
  const uRef = paper ? doc(db, "inv_usage", String(move.ref)) : null;

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    if ((await tx.get(undoRef)).exists()) throw new Error("This has already been undone. Reload to see it.");
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const uSnap = uRef ? await tx.get(uRef) : null;
    if (uRef && !uSnap.exists()) throw new Error("The patient's usage record for this can't be found.");
    const snaps = [];
    for (const r of refs) snaps.push(await tx.get(r));

    // ---- Writes ----
    const pd = pSnap.data();
    const st = pd.stock || {};
    const stock = { shelf: Number(st.shelf) || 0, jt: Number(st.jt) || 0 };
    lines.forEach((l, i) => {
      const s = snaps[i];
      const have = s.exists() ? Number(s.data().qty) || 0 : 0;
      tx.set(refs[i], {
        productId: move.productId, loc: l.loc, batch: l.batch, expiry: l.expiry, qty: have + l.delta,
        updatedAt: serverTimestamp(), ...(s.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      stock[l.loc] += l.delta;
    });
    tx.update(pRef, { stock, stockAt: serverTimestamp() });

    if (uSnap) {
      // The patient's usage: nothing used now. The first version is kept in "original".
      const u = uSnap.data();
      const cleared = (Array.isArray(u.lines) ? u.lines : []).map((l) => ({
        ...l, total: 0, short: 0, doseTotal: 0, waste: 0,
        rows: (Array.isArray(l.rows) ? l.rows : []).map((r) => ({ ...r, amount: 0, taken: 0, dose: 0, waste: 0 })),
      }));
      tx.update(uRef, {
        lines: cleared, short: false,
        ...(u.original ? {} : { original: u.lines }),
        corrected: true, correctedAt: serverTimestamp(), correctedBy: by, correctedByUid: me,
        corrections: arrayUnion({
          at: new Date().toISOString(), by, byUid: me, reason: `Undone: ${why}`.slice(0, 300),
          changes: ["Paper record undone: nothing used, stock put back"],
        }),
      });
    }

    tx.set(undoRef, {
      type: "undo", undoOf: move.id, productId: move.productId, productName: String(pd.name || move.productName || ""),
      unit: String(pd.stockUnit || move.unit || "item"), lines,
      reason: paper ? "Paper record undone" : room ? "Room usage undone" : "Write-off undone", note: why, ref: paper ? String(move.ref) : "",
      by, byUid: me, at: serverTimestamp(),
    });
  });
}

/* ---------- Correcting a write-off: batch or place, how many, date, reason, note ---------- */
// One transaction: the write-off is undone (dated its own day, so the two cancel out there) and the corrected one is
// logged in its place, so stock only moves by the difference. The corrected one keeps who wrote it off and says who
// edited it. Opening counts done since either date are corrected. Returns { id, backdated }.
export async function editWriteoff(product, move, { loc, batch = "", expiry = "", qty, date, reason = "", note = "" }, staff) {
  if (!move || move.type !== "writeoff" || move.undone) throw new Error("This write-off can't be changed. Reload and try again.");
  const olds = (move.lines || []).filter((l) => Number(l.delta) < 0);
  if (olds.length !== 1) throw new Error("This write-off can't be edited here. Undo it, then write it off again.");
  if (olds[0].place) throw new Error("This write-off was from a room or machine. Undo it, then write it off again.");
  const o = { loc: olds[0].loc === "jt" ? "jt" : "shelf", batch: String(olds[0].batch || ""), expiry: String(olds[0].expiry || ""),
    n: -Number(olds[0].delta) };
  const n = parseInt(qty, 10);
  if (!(n >= 1)) throw new Error("Enter how many (1 or more).");
  const today = dayKey();
  if (!KEY_RE.test(date || "") || date > today) throw new Error("Choose the date it was written off. It can't be in the future.");
  const tracked = product.tracked === true;
  const w = { loc: loc === "jt" ? "jt" : "shelf", batch: tracked ? clip(batch, 40) : "",
    expiry: tracked && KEY_RE.test(expiry || "") ? expiry : "" };
  if (tracked && (!w.batch || !w.expiry)) throw new Error(`Choose which ${batchName(product).toLowerCase()}.`);
  const oldDay = KEY_RE.test(move.effectiveDate || "") ? move.effectiveDate : move.at instanceof Date ? dayKey(move.at) : today;
  const oldNote = String(move.note || "").replace(/^Written off \d{4}-\d{2}-\d{2}\s*(·\s*)?/, "");
  const nr = clip(reason, 60) || String(move.reason || "");
  const nn = clip(note, 400);
  const sameLot = w.loc === o.loc && w.batch === o.batch && w.expiry === o.expiry;
  const stockSame = sameLot && n === o.n && date === oldDay;
  if (stockSame && nr === String(move.reason || "") && nn === oldNote) throw new Error("Nothing has changed.");
  const by = who(staff);
  const me = uid();
  const eff = date < today ? date : "";
  const pRef = doc(db, "inv_products", product.id);
  const oRef = doc(db, "inv_lots", lotId(product.id, o.loc, o.batch, o.expiry));
  const wRef = doc(db, "inv_lots", lotId(product.id, w.loc, w.batch, w.expiry));
  const undoRef = doc(db, "inv_moves", `undo__${move.id}`);
  const mRef = doc(collection(db, "inv_moves"));

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    if ((await tx.get(undoRef)).exists()) throw new Error("This write-off has already been changed or undone. Reload to see it.");
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const oSnap = await tx.get(oRef);
    const wSnap = wRef.id === oRef.id ? oSnap : await tx.get(wRef);

    // ---- Work it out: the old amount goes back, the new one comes off ----
    const pd = pSnap.data();
    const unit = String(pd.stockUnit || product.stockUnit || "item");
    const oQty = (oSnap.exists() ? Number(oSnap.data().qty) || 0 : 0) + o.n;
    const wHave = wRef.id === oRef.id ? oQty : (wSnap.exists() ? Number(wSnap.data().qty) || 0 : 0);
    if (wHave < n) {
      throw new Error(`Only ${plural(wHave, unit)} in ${locLabel(w.loc)}${w.batch ? ` (${batchText(product, w.batch)})` : ""}, counting this write-off.`);
    }
    const st = pd.stock || {};
    const stock = { shelf: Number(st.shelf) || 0, jt: Number(st.jt) || 0 };
    stock[o.loc] += o.n;
    stock[w.loc] = Math.max(0, stock[w.loc] - n);

    // ---- Writes ----
    const putLot = (ref, snap, x, qtyNow) => tx.set(ref, {
      productId: product.id, loc: x.loc, batch: x.batch, expiry: x.expiry, qty: qtyNow,
      updatedAt: serverTimestamp(), ...(snap.exists() ? {} : { createdAt: serverTimestamp() }),
    }, { merge: true });
    if (wRef.id === oRef.id) putLot(oRef, oSnap, o, oQty - n);
    else { putLot(oRef, oSnap, o, oQty); putLot(wRef, wSnap, w, wHave - n); }
    tx.update(pRef, { stock, stockAt: serverTimestamp() });
    tx.set(undoRef, {
      type: "undo", undoOf: move.id, undoKind: "edit", productId: product.id, productName: String(pd.name || product.name), unit,
      lines: [{ loc: o.loc, batch: o.batch, expiry: o.expiry, delta: o.n }],
      reason: "Write-off edited", note: "", ref: mRef.id, effectiveDate: oldDay, by, byUid: me, at: serverTimestamp(),
    });
    tx.set(mRef, {
      type: "writeoff", productId: product.id, productName: String(pd.name || product.name), unit,
      lines: [{ loc: w.loc, batch: w.batch, expiry: w.expiry, delta: -n }],
      reason: nr, note: clip([eff && `Written off ${eff}`, nn].filter(Boolean).join(" · "), 500), ref: "",
      ...(eff ? { effectiveDate: eff } : {}),
      replaces: move.id, writtenOffBy: String(move.writtenOffBy || move.by || ""), editedBy: by, editedAt: new Date().toISOString(),
      by, byUid: me, at: serverTimestamp(),
    });
  });

  // Opening counts: the old write-off comes out of those done after its date, the new one goes into those after its date
  let backdated = { lines: 0, closed: 0, skipped: [], failed: 0 };
  if (!stockSame) {
    const safe = (p) => p.catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; });
    const a = await safe(backdateCounts([{ saleId: `${mRef.id}:back`, productId: product.id, date: oldDay, loc: o.loc,
      rows: [{ batch: o.batch, expiry: o.expiry, taken: o.n }] }], staff, { kind: "unwriteoff" }));
    const b = await safe(backdateCounts([{ saleId: `${mRef.id}:0`, productId: product.id, date, loc: w.loc,
      rows: [{ batch: w.batch, expiry: w.expiry, taken: n }] }], staff, { kind: "writeoff" }));
    backdated = { lines: a.lines + b.lines, closed: a.closed + b.closed,
      skipped: [...new Set([...(a.skipped || []), ...(b.skipped || [])])], failed: a.failed + b.failed };
  }
  return { id: mRef.id, backdated };
}

// Stock used on a patient but recorded on paper (or a form outside the portal), dated when it happened.
// It's saved as that patient's treatment usage on that date: it counts as usage (not waste), clears
// "booked but nothing recorded", and opening counts done since are corrected.
// fromMove: an accidental write-off of that same stock. It's undone instead, so stock doesn't change twice.
export async function recordPaperUse(product, {
  patientId, patientName, date, loc = "shelf", place = "", batch = "", expiry = "", qty = 1, dose = "", note = "", fromMove = null,
}, staff) {
  if (isKitProduct(product) || isSharedProduct(product) || isMachineProduct(product)) {
    throw new Error("Kit, shared and machine products are recorded on a treatment record, so they can't be added this way yet.");
  }
  if (!KEY_RE.test(date || "") || date > dayKey()) throw new Error("Choose the date it was used. It can't be in the future.");
  const pid = clip(patientId, 150);
  const pname = clip(patientName, 150);
  if (!pid || !pname) throw new Error("Choose the patient.");
  const why = clip(note, 300);
  const me = uid();
  const by = who(staff);

  let lines;
  if (fromMove) {
    if (fromMove.type !== "writeoff" || fromMove.productId !== product.id) throw new Error("That isn't a write-off of this product.");
    lines = (fromMove.lines || []).filter((l) => Number(l.delta) < 0).map((l) => ({
      loc: l.loc === "jt" ? "jt" : "shelf", place: String(l.place || ""), batch: String(l.batch || ""), expiry: String(l.expiry || ""), n: -Number(l.delta),
    }));
  } else {
    const n = parseInt(qty, 10);
    if (!(n >= 1 && n <= 99)) throw new Error("Enter how many (1 to 99).");
    if (product.tracked && (!clip(batch, 40) || !KEY_RE.test(expiry || ""))) throw new Error("Choose which batch it came from.");
    lines = [{ loc: loc === "jt" ? "jt" : "shelf", place: loc !== "jt" && PLACE_ID_RE.test(place || "") ? place : "",
      batch: product.tracked ? clip(batch, 40) : "", expiry: product.tracked ? expiry : "", n }];
  }
  if (!lines.length) throw new Error("There's nothing to record.");

  const total = lines.reduce((a, l) => a + l.n, 0);
  const per = Number(product.dosePer) || 0;
  const given = product.doseUnit && dose !== "" && dose !== null ? Math.round(Math.max(0, Number(dose) || 0) * 100) / 100 : 0;
  const r2 = (n) => Math.round(n * 100) / 100;

  const pRef = doc(db, "inv_products", product.id);
  const refs = lines.map((l) => doc(db, "inv_lots", lotId(product.id, l.loc, l.batch, l.expiry, l.place)));
  const undoRef = fromMove ? doc(db, "inv_moves", `undo__${fromMove.id}`) : null;
  const uRef = doc(collection(db, "inv_usage"));

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    if (undoRef && (await tx.get(undoRef)).exists()) throw new Error("This write-off has already been undone. Reload to see it.");
    const snaps = [];
    if (!fromMove) for (const r of refs) snaps.push(await tx.get(r));

    // ---- Writes ----
    const pd = pSnap.data();
    const unit = String(pd.stockUnit || product.stockUnit || "item");
    if (!fromMove) {
      const st = pd.stock || {};
      const stock = { shelf: Number(st.shelf) || 0, jt: Number(st.jt) || 0 };
      lines.forEach((l, i) => {
        const have = snaps[i].exists() ? Number(snaps[i].data().qty) || 0 : 0;
        if (have < l.n) {
          throw new Error(`Only ${plural(have, unit)} in ${locLabel(l.loc)}${l.batch ? ` (${batchText(product, l.batch)})` : ""}.`);
        }
        tx.update(refs[i], { qty: have - l.n, updatedAt: serverTimestamp() });
        stock[l.loc] = Math.max(0, stock[l.loc] - l.n);
      });
      tx.update(pRef, { stock, stockAt: serverTimestamp() });
    } else {
      // The write-off already took it off stock: it's undone, and the same stock becomes this patient's usage
      tx.set(undoRef, {
        type: "undo", undoOf: fromMove.id, productId: product.id, productName: String(pd.name || product.name), unit,
        lines: lines.map((l) => ({ loc: l.loc, batch: l.batch, expiry: l.expiry, delta: l.n })),
        reason: "Write-off undone", note: `Used on ${pname} on ${date} instead${why ? ` · ${why}` : ""}`.slice(0, 500),
        ref: uRef.id, by, byUid: me, at: serverTimestamp(),
      });
    }
    tx.set(doc(collection(db, "inv_moves")), {
      type: "use", productId: product.id, productName: String(pd.name || product.name), unit,
      lines: lines.map((l) => ({ loc: l.loc, place: l.place || "", batch: l.batch, expiry: l.expiry, delta: -l.n })),
      reason: "Treatment (paper record)",
      note: [`${pname} · used ${date}`, given ? `${given} ${product.doseUnit} given` : "", why].filter(Boolean).join(" · ").slice(0, 500),
      ref: uRef.id, effectiveDate: date, paper: true, by, byUid: me, at: serverTimestamp(),
    });

    // The usage record, dated when it was used (like a treatment record saved that day)
    const rows = lines.map((l) => {
      const d = given ? r2(given * (l.n / total)) : 0;
      return { batch: l.batch, expiry: l.expiry, amount: l.n, taken: l.n, from: l.loc, place: l.place || "", dose: d,
        waste: per && d ? Math.max(0, r2(l.n * per - d)) : 0 };
    });
    tx.set(uRef, {
      submissionId: "", source: "paper", patientId: pid, patientName: pname, formName: "Paper record",
      recordDate: date, short: false, note: why, fromWriteoff: fromMove ? fromMove.id : "",
      lines: [{
        productId: product.id, name: String(pd.name || product.name), kind: "storage", stockUnit: unit, unit,
        batchLabel: String(pd.batchLabel || "Batch"), doseUnit: String(pd.doseUnit || ""),
        doseTotal: r2(rows.reduce((a, r) => a + r.dose, 0)), waste: r2(rows.reduce((a, r) => a + r.waste, 0)),
        total, short: 0, rows,
      }],
      by, byUid: me, at: Timestamp.fromDate(new Date(`${date}T12:00:00`)), enteredAt: serverTimestamp(),
    });
  });

  // Opening counts since that day are corrected. A write-off already took it off digital,
  // so only counts done before the write-off need it.
  const backdated = date < dayKey()
    ? await backdateCounts(
      lines.map((l, i) => ({ saleId: `${uRef.id}:${i}`, productId: product.id, date, loc: l.loc,
        rows: [{ batch: l.batch, expiry: l.expiry, taken: l.n }] })),
      staff, { kind: "use", before: fromMove && fromMove.at instanceof Date ? fromMove.at : null,
        // A write-off dated earlier already corrected the counts after its own date
        until: fromMove && KEY_RE.test(fromMove.effectiveDate || "") ? fromMove.effectiveDate : "" },
    ).catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; })
    : { lines: 0, closed: 0, skipped: [], failed: 0 };
  return { usageId: uRef.id, backdated };
}


/* ===================== Purchase order emails: a copy of each one sent ===================== */
// Saved by the portal once Apps Script confirms the email went out. Never edited afterwards.

export async function savePoEmail(poId, { to, cc = "", from = "", subject, html, kind = "sent", sentAt = "", gmailId = "", link = "", sentBy = "" }, staff) {
  const body = String(html || "");
  const tooBig = body.length > 900000;   // Firestore's 1 MB limit: keep the details, drop the body
  const data = {
    poId: clip(poId, 60), to: clip(to, 254), cc: clip(cc, 254), from: clip(from, 254),
    subject: clip(subject, 200), html: tooBig ? "" : body, tooBig,
    kind: ["sent", "again", "amended"].includes(kind) ? kind : "sent",
    gmailId: clip(gmailId, 60), link: /^https:\/\/mail\.google\.com\//.test(link || "") ? String(link).slice(0, 500) : "",
    by: clip(sentBy, 120) || who(staff), byUid: uid(),
    foundBy: gmailId ? who(staff) : "",   // Gmail copies: who brought the copy in (not who sent it)
    sentAt: sentAt && !isNaN(Date.parse(sentAt)) ? new Date(sentAt).toISOString() : new Date().toISOString(),
    at: serverTimestamp(),
  };
  // A Gmail message has a fixed id, so the same one is never kept twice
  if (data.gmailId) await setDoc(doc(db, "inv_po_emails", `gmail__${data.gmailId.replace(/[^\w-]/g, "")}`), data);
  else await addDoc(collection(db, "inv_po_emails"), data);
}
// Every email sent for one purchase order, oldest first
export async function listPoEmails(poId) {
  const snap = await getDocs(query(collection(db, "inv_po_emails"), where("poId", "==", poId)));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    const time = Date.parse(x.sentAt || "") || (toDate(x.at) ? toDate(x.at).getTime() : 0);
    return { id: d.id, ...x, time };
  }).sort((a, b) => a.time - b.time);
}

/* ===================== Internal transfer: JT storage → Shelf (the Dermedica Delivery Docket Form) ===================== */

// The JT storage batch a docket line means. Batch numbers ignore capitals and spacing; an expiry read as
// "2027-03" matches a lot saved as "2027-03-31". → { match, sameBatch, options }
export function findJtLot(product, lots, batch, expiry) {
  const jt = lots.filter((l) => l.productId === product.id && l.loc === "jt" && l.qty > 0).sort(fefo);
  if (!product.tracked) return { match: jt[0] || null, sameBatch: [], options: jt };
  const nb = normBatch(batch);
  const same = nb ? jt.filter((l) => normBatch(l.batch) === nb) : [];
  const month = String(expiry || "").slice(0, 7);
  const match = same.find((l) => !month || String(l.expiry || "").startsWith(month)) || null;
  return { match, sameBatch: same, options: jt };
}

// lines: [{ productId, batch, expiry, qty }], with batch and expiry exactly as the JT lot has them (from findJtLot).
// One transaction for the whole docket: JT storage → Shelf, the activity log, and the JT storage release
// requests for these products that the move fully covers (oldest first) are approved.
// scanId gives each product a fixed activity id, so the same docket can only move once.
// Returns { moved: [{ productId, name, qty, unit }], releases: [{ id, productName, qty, requestedBy }] }
export async function transferFromJt(lines, { scanId = "", note = "", approve = true, label = "Delivery docket form (internal transfer)" } = {}, staff) {
  const me = uid();
  const by = who(staff);
  const want = new Map();
  (lines || []).forEach((l) => {
    const pid = clip(l.productId, 60);
    const qty = parseInt(l.qty, 10);
    if (!pid || !(qty >= 1)) return;
    if (!want.has(pid)) want.set(pid, []);
    want.get(pid).push({ batch: clip(l.batch, 40), expiry: KEY_RE.test(l.expiry || "") ? l.expiry : "", qty });
  });
  if (!want.size) throw new Error("Nothing to move.");
  const tag = slug(scanId) || Date.now().toString(36);

  // Pending release requests for these products (each is checked again inside the transaction)
  // approve: false leaves them for a JT approver (staff without access to approve releases)
  let relIds = [];
  if (approve) {
    try {
      const relSnap = await getDocs(query(collection(db, "inv_releases"), where("status", "==", "pending")));
      relIds = relSnap.docs.filter((d) => want.has(String(d.data().productId || ""))).map((d) => d.id);
    } catch (err) { console.warn("JT release requests not read:", err); }
  }

  return runTransaction(db, async (tx) => {
    // ---- Reads ----
    const prods = new Map(), moves = new Map(), lots = new Map();
    for (const [pid, list] of want) {
      const ps = await tx.get(doc(db, "inv_products", pid));
      if (!ps.exists()) throw new Error("A product on this docket no longer exists.");
      prods.set(pid, ps);
      const mRef = doc(db, "inv_moves", `jtmove__${tag}__${pid}`);
      moves.set(pid, { ref: mRef, snap: await tx.get(mRef) });
      const tracked = ps.data().tracked === true;
      for (const w of list) {
        const b = tracked ? w.batch : "", e = tracked ? w.expiry : "";
        for (const loc of ["jt", "shelf"]) {
          const id = lotId(pid, loc, b, e);
          if (!lots.has(id)) {
            const s = await tx.get(doc(db, "inv_lots", id));
            lots.set(id, { ref: s.ref, exists: s.exists(), qty: s.exists() ? Number(s.data().qty) || 0 : 0,
              productId: pid, loc, batch: b, expiry: e, touched: false });
          }
        }
      }
    }
    const rels = [];
    for (const id of relIds) {
      const s = await tx.get(doc(db, "inv_releases", id));
      if (s.exists() && s.data().status === "pending") rels.push(normaliseRelease(s));
    }
    if ([...moves.values()].some((m) => m.snap.exists())) throw new Error("This docket has already been moved to the Shelf.");

    // ---- Work out, then write ----
    const out = [];
    const firstLot = new Map();   // productId → the first batch moved (shown on an approved request)
    for (const [pid, list] of want) {
      const pd = prods.get(pid).data();
      const tracked = pd.tracked === true;
      const unit = String(pd.stockUnit || "item");
      const s = pd.stock || {};
      const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
      const mLines = [];
      for (const w of list) {
        const b = tracked ? w.batch : "", e = tracked ? w.expiry : "";
        if (tracked && (!b || !e)) throw new Error(`${pd.name}: choose which ${String(pd.batchLabel || "batch").toLowerCase()} in JT storage.`);
        const jt = lots.get(lotId(pid, "jt", b, e));
        const sh = lots.get(lotId(pid, "shelf", b, e));
        if (jt.qty < w.qty) {
          throw new Error(`${pd.name}: JT storage only has ${plural(jt.qty, unit)}${b ? ` of ${b}` : ""}, so ${w.qty} can't be moved.`);
        }
        jt.qty -= w.qty; jt.touched = true;
        sh.qty += w.qty; sh.touched = true;
        stock.jt = Math.max(0, stock.jt - w.qty);
        stock.shelf += w.qty;
        mLines.push({ loc: "jt", batch: b, expiry: e, delta: -w.qty }, { loc: "shelf", batch: b, expiry: e, delta: w.qty });
        if (!firstLot.has(pid)) firstLot.set(pid, { batch: b, expiry: e });
      }
      tx.update(prods.get(pid).ref, { stock, stockAt: serverTimestamp() });
      tx.set(moves.get(pid).ref, {
        type: "move", productId: pid, productName: String(pd.name || ""), unit, lines: mLines,
        reason: "JT storage → Shelf", note: [clip(label, 120), clip(note, 300)].filter(Boolean).join(" · "),
        ref: clip(scanId, 40), by, byUid: me, at: serverTimestamp(),
      });
      out.push({ productId: pid, name: String(pd.name || ""), qty: list.reduce((a, w) => a + w.qty, 0), unit });
    }
    lots.forEach((l) => {
      if (!l.touched) return;
      tx.set(l.ref, { productId: l.productId, loc: l.loc, batch: l.batch, expiry: l.expiry, qty: l.qty,
        updatedAt: serverTimestamp(), ...(l.exists ? {} : { createdAt: serverTimestamp() }) }, { merge: true });
    });

    // Release requests this move covers in full, oldest first
    const left = new Map(out.map((o) => [o.productId, o.qty]));
    const approved = [];
    rels.sort((a, b) => (a.createdAt ? a.createdAt.getTime() : 0) - (b.createdAt ? b.createdAt.getTime() : 0))
      .forEach((r) => {
        const n = left.get(r.productId) || 0;
        if (r.qty > n) return;
        left.set(r.productId, n - r.qty);
        const f = firstLot.get(r.productId) || { batch: "", expiry: "" };
        tx.update(doc(db, "inv_releases", r.id), {
          status: "approved", batch: f.batch, expiry: f.expiry,
          response: "Moved to the Shelf with the delivery docket form", scanId: clip(scanId, 40),
          handledBy: by, handledByUid: me, handledAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        approved.push({ id: r.id, productName: r.productName, qty: r.qty, requestedBy: r.requestedBy });
      });

    return { moved: out, releases: approved };
  });
}

/* ===================== Returns: from a patient, or back to the supplier ===================== */

export const RETURN_REASONS = ["Faulty", "Wrong item sent", "Expired or short-dated", "Recall", "Damaged in delivery", "Other"];
export const RETURN_STATUS = { awaiting: "Waiting for credit", credited: "Credited", none: "No credit" };

// A patient brings a product back. resell: sealed, so it goes back into stock (that place and batch).
// Otherwise it's recorded only: it left stock when it was sold. invoiceId links it to that Timely sale,
// so one sale can't be returned more times than it sold. Opening counts done since its date are corrected.
export async function recordPatientReturn(product, {
  date, qty, resell = true, loc = "shelf", batch = "", expiry = "", invoiceId = "", patientId = "", patientName = "", note = "",
}, staff) {
  if (isKitProduct(product) || isSharedProduct(product) || isMachineProduct(product)) throw new Error("Kit, shared and machine products can't be returned this way.");
  const today = dayKey();
  if (!KEY_RE.test(date || "") || date > today) throw new Error("Choose the date it was returned. It can't be in the future.");
  const n = parseInt(qty, 10);
  if (!(n >= 1 && n <= 99)) throw new Error("Enter how many (1 to 99).");
  const tracked = product.tracked === true;
  const place = loc === "jt" ? "jt" : "shelf";
  const b = resell && tracked ? clip(batch, 40) : "";
  const e = resell && tracked && KEY_RE.test(expiry || "") ? expiry : "";
  if (resell && tracked && (!b || !e)) {
    throw new Error(`Enter its ${batchName(product).toLowerCase()} number and expiry date (they're on the box).`);
  }
  const inv = clip(invoiceId, 60);
  const pname = clip(patientName, 150);
  const pid = pname ? clip(patientId, 150) : "";
  const why = clip(note, 300);
  const me = uid();
  const by = who(staff);

  // Already returned against this sale (checked again against the sale inside the transaction)
  const saleRef = inv ? doc(db, "inv_sales", `invoice__${slug(inv)}__${product.id}`) : null;
  let before = 0;
  if (saleRef) {
    const snap = await getDocs(query(collection(db, "inv_returns"), where("saleId", "==", saleRef.id)));
    before = snap.docs.reduce((a, d) => a + (Number(d.data().qty) || 0), 0);
  }

  const pRef = doc(db, "inv_products", product.id);
  const lRef = resell ? doc(db, "inv_lots", lotId(product.id, place, b, e)) : null;
  const rRef = doc(collection(db, "inv_returns"));

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const sSnap = saleRef ? await tx.get(saleRef) : null;
    const lSnap = lRef ? await tx.get(lRef) : null;
    if (sSnap) {
      if (!sSnap.exists()) throw new Error(`No sale of ${product.name} on invoice ${inv} was found. Check the number, or leave it empty.`);
      const line = (sSnap.data().lines || []).find((l) => l.productId === product.id);
      const sold = line ? Number(line.qty) || 0 : 0;
      if (before + n > sold) {
        throw new Error(`Invoice ${inv} sold ${plural(sold, product.stockUnit)}${
          before ? `, and ${before} ${before === 1 ? "has" : "have"} already been returned` : ""}.`);
      }
    }

    // ---- Writes ----
    const pd = pSnap.data();
    const unit = String(pd.stockUnit || product.stockUnit || "item");
    if (lRef) {
      const have = lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0;
      tx.set(lRef, {
        productId: product.id, loc: place, batch: b, expiry: e, qty: have + n,
        updatedAt: serverTimestamp(), ...(lSnap.exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      const st = pd.stock || {};
      const stock = { shelf: Number(st.shelf) || 0, jt: Number(st.jt) || 0 };
      stock[place] += n;
      tx.update(pRef, { stock, stockAt: serverTimestamp() });
    }
    logMove(tx, staff, {
      type: "return", productId: product.id, productName: String(pd.name || product.name), unit,
      lines: lRef ? [{ loc: place, batch: b, expiry: e, delta: n }] : [],
      reason: resell ? "Back in stock" : "Can't be resold",
      note: [pname, inv && `Invoice ${inv}`, `Returned ${date}`, !resell && `${plural(n, unit)} not put back`, why]
        .filter(Boolean).join(" · ").slice(0, 500),
      ref: rRef.id, effectiveDate: date,
    });
    tx.set(rRef, {
      kind: "patient", productId: product.id, productName: String(pd.name || product.name), unit,
      date, qty: n, resell: !!resell, loc: resell ? place : "", batch: b, expiry: e,
      invoiceId: inv, saleId: saleRef ? saleRef.id : "", patientId: pid, patientName: pname, note: why,
      status: "none", by, byUid: me, at: serverTimestamp(),
    });
  });

  // Back on the shelf before a count that was done before this was entered: that count is corrected
  const backdated = resell && date < today
    ? await backdateCounts([{ saleId: rRef.id, productId: product.id, date, loc: place, rows: [{ batch: b, expiry: e, taken: n }] }],
      staff, { kind: "return" })
      .catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; })
    : { lines: 0, closed: 0, skipped: [], failed: 0 };
  return { id: rRef.id, backdated };
}

// Stock sent back to the supplier. It comes off stock now (not wastage), and waits for its credit.
// lot: { loc, batch, expiry }. poId (optional): the order it came on, which gets a line in its history.
export async function recordSupplierReturn(product, {
  lot, qty, reason, supplierId, supplierName = "", poId = "", raNumber = "", credit = "", noCredit = false, note = "",
}, staff) {
  const n = parseInt(qty, 10);
  if (!(n >= 1 && n <= 9999)) throw new Error("Enter how many are going back.");
  if (!lot) throw new Error("Choose which stock is going back.");
  const why = RETURN_REASONS.includes(reason) ? reason : "Other";
  const text = clip(note, 300);
  if (why === "Other" && !text) throw new Error("Add a note saying why it's going back.");
  const sid = clip(supplierId, 60);
  if (!sid) throw new Error("Choose the supplier.");
  const tracked = product.tracked === true;
  const place = lot.loc === "jt" ? "jt" : "shelf";
  const b = tracked ? clip(lot.batch, 40) : "";
  const e = tracked && KEY_RE.test(lot.expiry || "") ? lot.expiry : "";
  if (tracked && (!b || !e)) throw new Error(`Choose which ${batchName(product).toLowerCase()} is going back.`);
  const amount = noCredit ? null : moneyOrNull(credit);
  const ra = clip(raNumber, 60);
  const me = uid();
  const by = who(staff);

  const pRef = doc(db, "inv_products", product.id);
  const lRef = doc(db, "inv_lots", lotId(product.id, place, b, e, place === "shelf" ? lot.place || "" : ""));
  const rRef = doc(collection(db, "inv_returns"));
  const poRef = poId ? doc(db, "inv_pos", clip(poId, 60)) : null;

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    const pSnap = await tx.get(pRef);
    const lSnap = await tx.get(lRef);
    const poSnap = poRef ? await tx.get(poRef) : null;
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    if (poSnap && !poSnap.exists()) throw new Error("That purchase order no longer exists.");
    const pd = pSnap.data();
    const unit = String(pd.stockUnit || product.stockUnit || "item");
    const have = lSnap.exists() ? Number(lSnap.data().qty) || 0 : 0;
    if (have < n) throw new Error(`Only ${plural(have, unit)} in ${locLabel(place)}${b ? ` (${batchText(product, b)})` : ""}.`);
    const poNumber = poSnap ? String(poSnap.data().number || "") : "";
    const sname = clip(supplierName, 120);

    // ---- Writes ----
    tx.update(lRef, { qty: have - n, updatedAt: serverTimestamp() });
    const st = pd.stock || {};
    const stock = { shelf: Number(st.shelf) || 0, jt: Number(st.jt) || 0 };
    stock[place] = Math.max(0, stock[place] - n);
    tx.update(pRef, { stock, stockAt: serverTimestamp() });
    logMove(tx, staff, {
      type: "supplier-return", productId: product.id, productName: String(pd.name || product.name), unit,
      lines: [{ loc: place, place: place === "shelf" ? lot.place || "" : "", batch: b, expiry: e, delta: -n }],
      reason: why,
      note: [sname && `To ${sname}`, poNumber, ra && `Return no. ${ra}`,
        amount !== null ? `Credit $${amount.toFixed(2)} expected` : noCredit ? "No credit expected" : "", text]
        .filter(Boolean).join(" · ").slice(0, 500),
      ref: rRef.id, poId: poRef ? poRef.id : "",
    });
    tx.set(rRef, {
      kind: "supplier", productId: product.id, productName: String(pd.name || product.name), unit,
      date: dayKey(), qty: n, loc: place, batch: b, expiry: e, reason: why, note: text,
      supplierId: sid, supplierName: sname, poId: poRef ? poRef.id : "", poNumber, raNumber: ra,
      credit: amount, status: noCredit ? "none" : "awaiting",
      by, byUid: me, at: serverTimestamp(),
    });
    if (poRef) {
      tx.update(poRef, {
        returnIds: arrayUnion(rRef.id), updatedAt: serverTimestamp(), updatedBy: by,
        events: arrayUnion({ at: new Date().toISOString(), by, action: "Stock returned to supplier",
          note: [`${plural(n, unit)} × ${pd.name || product.name}`, why, ra && `Return no. ${ra}`].filter(Boolean).join(" · ").slice(0, 300) }),
      });
    }
  });
  return rRef.id;
}

// The supplier's credit note arrived. Only once.
export async function markReturnCredited(id, { amount = "", creditNoteNo = "", note = "" }, staff) {
  const ref = doc(db, "inv_returns", id);
  await runTransaction(db, async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists()) throw new Error("This return no longer exists.");
    if (s.data().status !== "awaiting") throw new Error("Someone has already marked this one. Reload to see it.");
    tx.update(ref, {
      status: "credited", creditReceived: moneyOrNull(amount), creditNoteNo: clip(creditNoteNo, 60), creditNote: clip(note, 300),
      creditedBy: who(staff), creditedByUid: uid(), creditedAt: serverTimestamp(),
    });
  });
}

// Returns for one product (or all), newest first
export async function listReturns({ productId = "" } = {}) {
  const col = collection(db, "inv_returns");
  const snap = await getDocs(productId ? query(col, where("productId", "==", productId)) : col);
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { id: d.id, ...x, qty: Number(x.qty) || 0, credit: x.credit ?? null, creditReceived: x.creditReceived ?? null,
      at: toDate(x.at), creditedAt: toDate(x.creditedAt) };
  }).sort((a, b) => (b.at ? b.at.getTime() : 0) - (a.at ? a.at.getTime() : 0));
}

/* ===================== Kit days: one injector's day, from the start count to the end count ===================== */
// The portal's records for one injector and day: their Start / End of Day counts, and every line that went in or
// out of their kit (restocks, returns, discards, admin adjustments, units taken from or by a colleague), plus every
// treatment record with a kit product, with the patient. units: + into the kit, − out of it.
// Opened vials in JT storage (Dr Teh) are listed with countsInKit: false.
export async function kitDayLedger(staffUid, key) {
  return (await kitDaysLedger(staffUid, key, key)).get(key);
}

// The same for a run of days, read once. → Map(dateKey → { day, events })
// adjust: true = only the portal's record was corrected, nothing physically moved.
export async function kitDaysLedger(staffUid, fromKey, toKey) {
  if (!KEY_RE.test(fromKey || "") || !KEY_RE.test(toKey || "") || toKey < fromKey) throw new Error("Choose the days to show.");
  const keys = [];
  for (let k = fromKey; k <= toKey && keys.length < 62; k = addDaysKey(k, 1)) keys.push(k);
  const out = new Map(keys.map((k) => [k, { day: null, events: [] }]));

  const [daySnaps, byThem, forThem, loans, useSnap, products] = await Promise.all([
    Promise.all(keys.map((k) => getDoc(doc(db, "inv_kitdays", kitDayId(staffUid, k))))),
    getDocs(query(collection(db, "inv_moves"), where("byUid", "==", staffUid))),
    getDocs(query(collection(db, "inv_moves"), where("staffUid", "==", staffUid))).catch(() => ({ docs: [] })),
    listAllLoans().catch(() => []),
    getDocs(query(collection(db, "inv_usage"), where("byUid", "==", staffUid))),
    listProducts(),
  ]);
  daySnaps.forEach((s, i) => { if (s.exists()) out.get(keys[i]).day = normaliseKitDay(s); });
  return kitEventsInto(out, staffUid, [...byThem.docs, ...forThem.docs], loans, useSnap.docs, products);
}

// Puts one person's kit lines into their days. useDocs: only the usage records they saved themselves.
function kitEventsInto(out, staffUid, moveDocs, loans, useDocs, products) {
  const per = new Map(products.map((p) => [p.id, Number(p.dosePer) || 0]));
  const useIds = new Set(useDocs.map((d) => d.id));   // their own records (listed from the usage below)
  const seen = new Set();

  moveDocs.forEach((d) => {
    if (seen.has(d.id)) return;
    seen.add(d.id);
    const m = d.data() || {};
    if (String(m.staffUid || m.byUid || "") !== staffUid) return;   // done by them, but for someone else's kit
    const at = toDate(m.atFor) || toDate(m.at);   // a missed restock: when it really went in
    const slot = out.get(KEY_RE.test(m.effectiveDate || "") ? m.effectiveDate : at ? dayKey(at) : "");
    if (!slot) return;
    const kitLines = (Array.isArray(m.lines) ? m.lines : []).filter((l) => l.loc === "kit");
    const kd = kitLines.reduce((a, l) => a + (Number(l.delta) || 0), 0);
    const each = per.get(m.productId) || 0;
    const otherRecord = m.staffUid === staffUid && !useIds.has(String(m.ref || ""));
    let units = 0, text = "", adjust = false;
    if (m.type === "kit-take") {
      units = kd * each;
      adjust = m.reason === "Already in kit";
      const src = ((m.lines || [])[0] || {}).loc === "jt" ? "JT storage" : "the Shelf";
      text = adjust ? "Taken off the Shelf later (it was already in the kit)"
        : m.reason === "Missed restock" ? `Restock from ${src}, recorded later by ${m.by || "an admin"}`
        : "Restock: taken from the Shelf";
    } else if (m.type === "kit-return") { units = kd * each; text = "Returned to the Shelf"; }
    else if (m.type === "kit-discard") {
      const du = Number(m.discardUnits);
      units = -(Number.isFinite(du) ? du : Math.abs(kd) * each);
      text = `Discarded${m.reason ? `: ${m.reason}` : ""}`;
    } else if (m.type === "kit-count" && m.staffUid === staffUid) {
      units = Number(m.deltaUnits) || 0;
      adjust = true;
      text = m.reason === "Kit set by admin" ? `Kit set by ${m.by || "an admin"}`
        : m.reason === "Within the accepted range" ? "Kit record matched to the count (within the accepted range)"
        : m.reason === "Missed restock recorded" ? "Kit record matched (missed restock recorded)"
        : `Count difference accepted by ${m.by || "an admin"}`;
    } else if (m.type === "kit-correct" && otherRecord) {
      units = kd;
      text = `Usage corrected by ${m.by || "an admin"}`;
    } else if (m.type === "kit-use" && otherRecord) {
      units = kd;
      text = `Used on another clinician's paper record (entered by ${m.by || "an admin"})`;
    } else return;
    if (!units) return;
    slot.events.push({ at, productId: m.productId, units: round1(units), kind: m.type, text, adjust,
      batch: (kitLines[0] || {}).batch || "", note: String(m.note || ""), countsInKit: true });
  });

  loans.forEach((l) => {
    const slot = l.createdAt ? out.get(dayKey(l.createdAt)) : null;
    const u = round1(l.units);
    if (!slot || !u) return;
    const base = { at: l.createdAt, productId: l.productId, status: l.status, batch: l.batch || "", countsInKit: true };
    if (l.toUid === staffUid) slot.events.push({ ...base, units: u, kind: "take-in", text: `Taken from ${l.fromName || "a colleague"}'s opened vial` });
    if (l.fromUid === staffUid) slot.events.push({ ...base, units: -u, kind: "take-out", text: `Taken by ${l.toName || "a colleague"}` });
  });

  useDocs.forEach((d) => {
    const u = d.data() || {};
    const at = toDate(u.at);
    const slot = out.get(KEY_RE.test(u.recordDate || "") ? u.recordDate : at ? dayKey(at) : "");
    if (!slot) return;
    (Array.isArray(u.lines) ? u.lines : []).forEach((l) => {
      if (l.kind !== "kit" && l.kind !== "vial") return;
      const total = round1(l.total);
      if (!total) return;
      slot.events.push({
        at, productId: l.productId, units: -total, kind: "use",
        // From a colleague's kit (paper record): shown, but it came out of their kit, not this one
        countsInKit: l.kind === "kit" && (!l.kitUid || l.kitUid === staffUid),
        fromOtherKit: l.kind === "kit" && !!l.kitUid && l.kitUid !== staffUid,
        from: l.kind === "vial" ? ((l.rows || [])[0] || {}).from || "jt" : "kit",
        patientName: String(u.patientName || ""), patientId: String(u.patientId || ""),
        formName: String(u.formName || ""), submissionId: String(u.submissionId || ""),
        paper: u.source === "paper", short: round1(l.short),
        batch: [...new Set((l.rows || []).map((r) => r.batch).filter(Boolean))].join(", "),
      });
    });
  });

  out.forEach((x) => x.events.sort((a, b) => (a.at ? a.at.getTime() : 0) - (b.at ? b.at.getTime() : 0)));
  return out;
}


/* ===================== Reporting → Kit reconciliation → History ===================== */
// Every treatment record one injector saved (newest and oldest), for the kit ledger
export async function listUsageByStaff(staffUid) {
  const snap = await getDocs(query(collection(db, "inv_usage"), where("byUid", "==", staffUid)));
  return snap.docs.map((d) => {
    const x = d.data() || {};
    return { id: d.id, ...x, lines: Array.isArray(x.lines) ? x.lines : [], at: toDate(x.at) };
  });
}

// Every Start / End of Day one injector has done
export async function listKitDaysFor(staffUid) {
  const snap = await getDocs(query(collection(db, "inv_kitdays"), where("staffUid", "==", staffUid)));
  return snap.docs.map(normaliseKitDay);
}

/* ===================== Rebuild from a count: digital as it should be, from a day you know ===================== */
// Starts from what was counted on that day, then adds everything that really moved since: deliveries, sales,
// treatments, write-offs, returns and moves. Earlier corrections (counts, starting stock, investigations) are left out,
// because the rebuild replaces them. Timely invoice lines since that day that haven't come off stock yet are taken off too.

const REBUILD_SKIP = ["count", "baseline", "investigation", "tracking"];
const REBUILD_USED = ["use", "use-correct", "shared-open", "vial-open", "machine-fit", "kit-take", "kit-return"];

// counted: Map(productId → { shelf: n | null, jt: n | null })   (null = leave that place as it is)
// invoiceRows: [[invoiceId, date, customer, product]] from Apps Script (op "invoiceLines")
export async function rebuildPlan({ fromKey, products, allProducts, counted, pos = [], invoiceRows = [], includePast = true }) {
  if (!KEY_RE.test(fromKey || "") || fromKey > dayKey()) throw new Error("Choose the day it was counted. It can't be in the future.");
  const want = new Set(products.map((p) => p.id));
  const [moves, cfg, salesSnap, recSnap] = await Promise.all([
    listMovesBetween(keyDate(fromKey), new Date(Date.now() + 60000)),
    getInvoiceSettings(),
    getDocs(query(collection(db, "inv_sales"), where("apptDate", ">=", fromKey))),
    includePast ? getDocs(query(collection(db, "inv_receipts"), where("historical", "==", true))) : Promise.resolve({ docs: [] }),
  ]);
  const recorded = new Set(salesSnap.docs.map((d) => d.id));
  const keptSales = salesSnap.docs.map((d) => d.data() || {})
    .filter((x) => x.source === "invoice" && x.deducted === false && (x.apptDate || "") >= fromKey);

  // The same name matching as invoice uploads: exact product names, then the saved Invoice links
  const link = new Map((allProducts || products).filter((p) => p.active !== false).map((p) => [invoiceNameKey(p.name), p.id]));
  cfg.links.forEach((l) => link.set(invoiceNameKey(l.name), l.productId));

  const b = new Map();   // productId|loc → { received, pastIn, sold, unapplied, used, wasted, other }
  const bucket = (pid, loc) => {
    const k = `${pid}|${loc}`;
    if (!b.has(k)) b.set(k, { received: 0, pastIn: 0, sold: 0, unapplied: 0, used: 0, wasted: 0, other: 0,
      digitalSince: 0, fix: 0, early: 0, kept: 0, fixes: [] });
    return b.get(k);
  };

  // 1. What moved in the portal since that day (dated when it happened, e.g. an invoice uploaded the next day)
  // Every change to digital since that day is kept too, so the difference between digital and "should be" can be explained
  moves.forEach((m) => {
    if (!want.has(m.productId)) return;
    const atKey = m.at ? dayKey(m.at) : "";
    const eff = KEY_RE.test(m.effectiveDate || "") ? m.effectiveDate : atKey;
    const fix = REBUILD_SKIP.includes(m.type) || (m.type === "undo" && m.undoKind === "fix");
    const kind = m.type === "receive" ? "received" : m.type === "sale" ? "sold"
      : REBUILD_USED.includes(m.type) ? "used"
      : m.type === "writeoff" || (m.type === "undo" && m.undoKind === "edit") ? "wasted" : "other";
    (m.lines || []).forEach((l) => {
      if (l.loc !== "shelf" && l.loc !== "jt") return;
      const n = Number(l.delta) || 0;
      if (!n) return;
      const x = bucket(m.productId, l.loc);
      x.digitalSince += n;
      if (fix) {
        x.fix += n;
        x.fixes.push({ n, day: atKey, by: String(m.by || ""), label: MOVE_TYPES[m.type] || m.type, reason: String(m.reason || "") });
      } else if (eff < fromKey) x.early += n;   // happened before that day, entered after
      else x[kind] += n;
    });
  });

  // 1b. Invoice sales an earlier rebuild counted (saved without changing stock): still sold since that day
  keptSales.forEach((x) => (Array.isArray(x.lines) ? x.lines : []).forEach((l) => {
    if (!want.has(l.productId)) return;
    const n = Number(l.qty) || 0;
    const x = bucket(l.productId, "shelf");
    x.sold -= n;
    x.kept -= n;
  }));

  // 2. Deliveries recorded as received before the portal (they never changed stock)
  recSnap.docs.forEach((d) => {
    const r = d.data() || {};
    if (String(r.receivedAt || "").slice(0, 10) < fromKey) return;
    const po = pos.find((x) => x.id === r.poId);
    if (po && !po.historical) return;   // undone: it's been received properly since
    (Array.isArray(r.lines) ? r.lines : []).forEach((l) => {
      if (!want.has(l.productId)) return;
      const line = po ? po.lines.find((x) => x.key === l.key) : null;
      bucket(l.productId, line && line.loc === "jt" ? "jt" : "shelf").pastIn += (Number(l.arrived) || 0) * Math.max(1, Number(l.packSize) || 1);
    });
  });

  // 3. Invoice lines since that day that haven't come off stock yet
  const sales = new Map();   // productId → Map(saleId → { saleId, invoiceId, date, patientName, qty })
  const unlinked = new Map();
  invoiceRows.forEach(([invoiceId, date, patientName, name]) => {
    if (!date || date < fromKey) return;
    const key = invoiceNameKey(name);
    const pid = link.get(key);
    if (pid === INVOICE_NOT_STOCK) return;
    if (!pid) { const u = unlinked.get(key) || { name, n: 0 }; u.n++; unlinked.set(key, u); return; }
    if (!want.has(pid)) return;
    const saleId = `invoice__${slug(invoiceId)}__${pid}`;
    if (recorded.has(saleId)) return;   // already taken off: it's in step 1
    const m = sales.get(pid) || new Map();
    const s = m.get(saleId) || { saleId, invoiceId, date, patientName, qty: 0 };
    s.qty++;
    m.set(saleId, s);
    sales.set(pid, m);
  });

  const rows = products.filter((p) => counted.has(p.id)).map((p) => {
    const c = counted.get(p.id);
    const list = [...(sales.get(p.id) || new Map()).values()];
    const unapplied = list.reduce((a, s) => a + s.qty, 0);
    const locs = {};
    LOCATIONS.forEach(({ key }) => {
      if (c[key] === null || c[key] === undefined) return;
      const x = bucket(p.id, key);
      if (key === "shelf") x.unapplied = -unapplied;
      const raw = c[key] + x.received + x.pastIn + x.sold + x.unapplied + x.used + x.wasted + x.other;
      const expected = Math.max(0, Math.round(raw));
      locs[key] = { start: c[key], ...x, raw, expected, now: p.stock[key], change: expected - p.stock[key],
        digitalStart: p.stock[key] - x.digitalSince };
    });
    return { p, locs, sales: list, unapplied, fromKey };
  });
  return { fromKey, rows, unlinked: [...unlinked.values()].sort((a, b2) => b2.n - a.n) };
}

// Sets one product to its rebuilt numbers, and records the invoice sales it included
// (without changing stock), so they're never taken off again by an upload.
export async function applyRebuild(row, staff, fromKey) {
  const p = row.p;
  if (p.tracked) throw new Error(`${p.name} tracks batches: count it by batch instead.`);
  const targets = Object.entries(row.locs).map(([loc, x]) => ({ loc, qty: x.expected }));
  const note = `Counted ${Object.entries(row.locs).map(([loc, x]) => `${locLabel(loc)} ${x.start}`).join(", ")} on ${fromKey}, then everything since`;
  const changed = await setStartingStock(p, targets, staff, { type: "baseline", reason: "Rebuilt from a count", note });
  let marked = 0;
  for (const s of row.sales) {
    const r = await recordSale({
      source: "invoice", invoiceId: s.invoiceId, patientName: s.patientName, apptDate: s.date,
      note: "Included when stock was rebuilt", lines: [{ productId: p.id, qty: s.qty }],
    }, staff, { saleId: s.saleId, deduct: false });
    if (!r.already) marked++;
  }
  return { changed, marked };
}

/* ===================== Base counts: a known starting point per product ===================== */
// inv_baselines/<productId>: what was physically there on one day. Saving one never changes stock;
// "Check digital" works out what should be there now from it (rebuildPlan) and fixes what's ticked.

const countOrNull = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
};

export async function listBaseCounts() {
  const snap = await getDocs(collection(db, "inv_baselines"));
  const m = new Map();
  snap.docs.forEach((d) => {
    const x = d.data() || {};
    if (!KEY_RE.test(x.dateKey || "") || x.removed === true) return;
    const shelf = countOrNull(x.shelf), jt = countOrNull(x.jt);
    m.set(d.id, {
      productId: d.id, dateKey: x.dateKey, shelf: Number.isNaN(shelf) ? null : shelf, jt: Number.isNaN(jt) ? null : jt,
      note: String(x.note || ""), by: String(x.by || ""), at: toDate(x.at),
      history: Array.isArray(x.history) ? x.history : [],
    });
  });
  return m;
}

// shelf / jt: a count, or null to leave that place out. A place left out on the same day keeps what it had.
// The one it replaces is kept in history.
export async function saveBaseCount(product, { dateKey, shelf = null, jt = null, note = "" }, staff) {
  if (!KEY_RE.test(dateKey || "") || dateKey > dayKey()) throw new Error("Choose the day it was counted. It can't be in the future.");
  let s = countOrNull(shelf), j = countOrNull(jt);
  if (Number.isNaN(s) || Number.isNaN(j)) throw new Error(`${product.name}: enter whole numbers of 0 or more.`);
  const ref = doc(db, "inv_baselines", product.id);
  const prev = await getDoc(ref);
  const p = prev.exists() ? prev.data() : null;
  if (p && p.dateKey === dateKey) {
    if (s === null) s = countOrNull(p.shelf);
    if (j === null) j = countOrNull(p.jt);
  }
  if (s === null && j === null) throw new Error(`${product.name}: enter the Shelf or JT storage count.`);
  const by = who(staff);
  await setDoc(ref, {
    productId: product.id, productName: product.name, dateKey, shelf: s, jt: j, note: clip(note, 300), removed: false,
    by, byUid: uid(), at: serverTimestamp(),
    ...(p ? { history: arrayUnion({ dateKey: String(p.dateKey || ""), shelf: p.shelf ?? null, jt: p.jt ?? null,
      by: String(p.by || ""), replacedAt: new Date().toISOString() }) } : {}),
  }, { merge: true });
}

// Every product checked against its own base count (bases can have different dates).
// fetchInvoiceRows(fromKey) returns the invoice lines since the earliest date (Apps Script op "invoiceLines").
export async function planFromBases({ products, allProducts, pos = [], bases, fetchInvoiceRows }) {
  const groups = new Map();
  products.forEach((p) => {
    const b = bases.get(p.id);
    if (!b) return;
    groups.set(b.dateKey, [...(groups.get(b.dateKey) || []), p]);
  });
  if (!groups.size) throw new Error("None of these products have a base count yet.");
  const earliest = [...groups.keys()].sort()[0];
  const invoiceRows = await fetchInvoiceRows(earliest);
  const parts = await Promise.all([...groups].map(([k, list]) => rebuildPlan({
    fromKey: k, products: list, allProducts, pos, invoiceRows,
    counted: new Map(list.map((p) => [p.id, { shelf: bases.get(p.id).shelf, jt: bases.get(p.id).jt }])),
  })));
  const unlinked = new Map();
  parts.forEach((pt) => pt.unlinked.forEach((u) => {
    const k = invoiceNameKey(u.name);
    if (!unlinked.has(k) || unlinked.get(k).n < u.n) unlinked.set(k, u);
  }));
  return {
    fromKey: earliest,
    rows: parts.flatMap((pt) => pt.rows).sort((a, b) => a.p.name.localeCompare(b.p.name, "en-AU")),
    unlinked: [...unlinked.values()].sort((a, b) => b.n - a.n),
  };
}

/* ===================== Day by day: one product, from a starting point to today ===================== */
// Each day: what should have been there (start + deliveries − sales − treatments − write-offs ± moves), what digital
// said at the end of the day, and the opening count against what should have been there when it was counted.
// Corrections (counts, starting stock, investigations) change digital, but not what should have been there.
const LEDGER_FIX = ["count", "baseline", "investigation", "tracking"];
const LEDGER_MOVED = ["move", "release", "place-move"];   // JT storage ⇄ Shelf (a room move nets 0 on the Shelf)
const ledgerKind = (t) => (t === "receive" ? "received" : t === "sale" ? "sold" : REBUILD_USED.includes(t) ? "used"
  : t === "writeoff" ? "wasted" : LEDGER_MOVED.includes(t) ? "moved" : LEDGER_FIX.includes(t) ? "fix" : "other");

// start: { shelf, jt } counted at the start of fromKey (null for a place = start from digital that day)
export async function productLedger({ product, fromKey, start = null, invoiceRows = [], allProducts = [], pos = [], includePast = true }) {
  const today = dayKey();
  if (!KEY_RE.test(fromKey || "") || fromKey > today) throw new Error("Choose a start day. It can't be in the future.");
  if (fromKey < addDaysKey(today, -730)) throw new Error("Choose a start day within the last two years.");
  const pid = product.id;
  const [moves, cfg, salesSnap, salesByDay, recSnap, counts, docketSnap] = await Promise.all([
    listMoves({ productId: pid, max: 20000 }),
    getInvoiceSettings(),
    getDocs(query(collection(db, "inv_sales"), where("apptDate", ">=", fromKey))),
    getDocs(query(collection(db, "inv_sales"), where("dateKey", ">=", fromKey))),   // billing sheet scans have no sale date
    includePast ? getDocs(query(collection(db, "inv_receipts"), where("historical", "==", true))) : Promise.resolve({ docs: [] }),
    listCounts({ from: fromKey }),
    getDocs(query(collection(db, "scans"), where("kind", "==", "docket"))).catch(() => null),
  ]);
  const blank = () => ({ received: 0, moved: 0, sold: 0, unsold: 0, used: 0, wasted: 0, other: 0, fix: 0 });
  const days = new Map();
  const dayOf = (k) => {
    if (!days.has(k)) days.set(k, { real: { shelf: blank(), jt: blank() }, digital: { shelf: 0, jt: 0 }, events: [], counts: {} });
    return days.get(k);
  };
  const onLoc = (l) => l.loc === "shelf" || l.loc === "jt";
  const since = { shelf: 0, jt: 0 };   // every change to digital from fromKey on

  // 1. The activity log
  moves.forEach((m) => {
    if (!m.at) return;
    const lines = (m.lines || []).filter(onLoc)
      .map((l) => ({ loc: l.loc, delta: Number(l.delta) || 0, batch: String(l.batch || "") })).filter((l) => l.delta);
    if (!lines.length) return;
    const atKey = dayKey(m.at);
    const eff = KEY_RE.test(m.effectiveDate || "") ? m.effectiveDate : atKey;
    // An edited write-off: its undo cancels it on its own day, so it counts against written off
    const kind = m.type === "undo" && m.undoKind === "fix" ? "fix"
      : m.type === "undo" && m.undoKind === "edit" ? "wasted" : ledgerKind(m.type);
    if (atKey >= fromKey) lines.forEach((l) => { dayOf(atKey).digital[l.loc] += l.delta; since[l.loc] += l.delta; });
    const on = kind === "fix" ? atKey : eff;   // corrections: the day digital changed. Everything else: the day it happened
    if (on < fromKey) return;
    const d = dayOf(on);
    lines.forEach((l) => { d.real[l.loc][kind] += l.delta; });
    d.events.push({ at: m.at, kind, label: MOVE_TYPES[m.type] || m.type, by: String(m.by || ""), undone: !!m.undone,
      note: [m.reason, m.note].filter(Boolean).join(" · "), lines, entered: eff !== atKey ? atKey : "",
      timed: kind !== "fix" && eff === atKey });   // its time is known, so it can go before or after a count
  });

  // 2. Deliveries recorded as received before the portal (digital was never changed for them)
  recSnap.docs.forEach((s) => {
    const r = s.data() || {};
    const k = String(r.receivedAt || "").slice(0, 10);
    if (!KEY_RE.test(k) || k < fromKey) return;
    const po = pos.find((x) => x.id === r.poId);
    if (po && !po.historical) return;   // undone: it's been received properly since
    (Array.isArray(r.lines) ? r.lines : []).forEach((l) => {
      if (l.productId !== pid) return;
      const line = po ? po.lines.find((x) => x.key === l.key) : null;
      const loc = line && line.loc === "jt" ? "jt" : "shelf";
      const n = (Number(l.arrived) || 0) * Math.max(1, Number(l.packSize) || 1);
      if (!n) return;
      const d = dayOf(k);
      d.real[loc].received += n;
      d.events.push({ at: null, kind: "received", label: "Received before the portal", by: String(r.receivedBy || r.by || ""),
        note: [r.poNumber, r.docketNo && `Docket ${r.docketNo}`, "Recorded only: digital wasn't changed"].filter(Boolean).join(" · "),
        lines: [{ loc, delta: n, batch: "" }], entered: "", timed: false });
    });
  });

  // 3. Sales that sold but never came off digital: the Shelf was short when they sold, they were cleared without
  //    changing stock, or a rebuild counted them. They still sold that day, so what should be there goes down.
  const recorded = new Set();
  const SALE_SRC = { invoice: "invoice", manual: "by hand", scan: "billing sheet", pos: "checkout" };
  const saleDocs = new Map();
  [...salesSnap.docs, ...salesByDay.docs].forEach((s) => saleDocs.set(s.id, s));
  saleDocs.forEach((s) => {
    recorded.add(s.id);
    const x = s.data() || {};
    if (x.voided) return;
    const date = KEY_RE.test(x.apptDate || "") ? x.apptDate : String(x.dateKey || "");
    if (!KEY_RE.test(date) || date < fromKey) return;
    const ls = (Array.isArray(x.lines) ? x.lines : []).filter((l) => l.productId === pid);
    const n = ls.reduce((a, l) => a + Math.max(0, (Number(l.qty) || 0) - (Number(l.taken) || 0)), 0);
    if (!n) return;
    const why = x.deducted === false ? "Counted when stock was rebuilt"
      : ls.some((l) => Number(l.shortCounted) > 0) ? "Cleared without changing stock"
      : "The Shelf showed none, so it never came off digital";
    const d = dayOf(date);
    d.real.shelf.unsold -= n;
    d.events.push({ at: null, kind: "unsold", label: `Sold (${SALE_SRC[x.source] || "sale"})`, by: String(x.provider || x.by || ""),
      note: [x.invoiceId && `Invoice ${x.invoiceId}`, x.patientName, why].filter(Boolean).join(" · "),
      lines: [{ loc: "shelf", delta: -n, batch: "" }], entered: "", timed: false, offStock: true });
  });
  
  const link = new Map((allProducts.length ? allProducts : [product]).filter((x) => x.active !== false).map((x) => [invoiceNameKey(x.name), x.id]));
  cfg.links.forEach((l) => link.set(invoiceNameKey(l.name), l.productId));
  const unsold = new Map();
  invoiceRows.forEach(([invoiceId, date, patientName, name]) => {
    if (!KEY_RE.test(date || "") || date < fromKey || link.get(invoiceNameKey(name)) !== pid) return;
    const id = `invoice__${slug(invoiceId)}__${pid}`;
    if (recorded.has(id)) return;
    const s = unsold.get(id) || { invoiceId, date, patientName, qty: 0 };
    s.qty++;
    unsold.set(id, s);
  });
  unsold.forEach((s) => {
    const d = dayOf(s.date);
    d.real.shelf.unsold -= s.qty;
    d.events.push({ at: null, kind: "unsold", label: "Sold (invoice)", by: "",
      note: [`Invoice ${s.invoiceId}`, s.patientName].filter(Boolean).join(" · "),
      lines: [{ loc: "shelf", delta: -s.qty, batch: "" }], entered: "", timed: false });
  });

  // 4. Opening counts (the latest one each day wins; batches added together)
  counts.filter((c) => c.kind === "opening" && !c.superseded && c.at).sort((a, b) => a.at - b.at).forEach((c) => {
    const per = {};
    c.lines.forEach((l) => {
      if (l.productId !== pid || !onLoc(l)) return;
      const x = per[l.loc] || (per[l.loc] = { counted: 0, system: 0 });
      x.counted += Number(l.counted) || 0;
      x.system += Number(l.system) || 0;
    });
    Object.entries(per).forEach(([loc, x]) => { dayOf(c.dateKey).counts[loc] = { ...x, at: c.at, by: String(c.by || "") }; });
  });

  // 5. Day by day
  const digitalStart = { shelf: product.stock.shelf - since.shelf, jt: product.stock.jt - since.jt };
  const startAt = {}, source = {};
  LOCATIONS.forEach(({ key }) => {
    const v = start && start[key] !== null && start[key] !== undefined ? Number(start[key]) : NaN;
    startAt[key] = Number.isFinite(v) ? v : digitalStart[key];
    source[key] = Number.isFinite(v) ? "counted" : "digital";
  });
  const should = { ...startAt }, dig = { ...digitalStart };
  const out = [];
  for (let k = fromKey; k <= today; k = addDaysKey(k, 1)) {
    const d = days.get(k);
    const events = d ? d.events.sort((a, b) => (a.at ? a.at.getTime() : 9e15) - (b.at ? b.at.getTime() : 9e15)) : [];
    const row = { key: k, quiet: !d, events, locs: {} };
    LOCATIONS.forEach(({ key: loc }) => {
      const r = d ? d.real[loc] : blank();
      const begin = should[loc];
      should[loc] = begin + r.received + r.moved + r.sold + r.unsold + r.used + r.wasted + r.other;
      dig[loc] += d ? d.digital[loc] : 0;
      const c = d && d.counts[loc];
      let count = null;
      if (c) {
        const before = events.filter((e) => e.timed && e.at < c.at)
          .reduce((a, e) => a + e.lines.filter((l) => l.loc === loc).reduce((t, l) => t + l.delta, 0), 0);
        const expected = begin + before;
        count = { counted: c.counted, expected, before, system: c.system, diff: c.counted - expected, by: c.by, at: c.at };
      }
      // Quiet for this place: nothing happened here and it wasn't counted
      const quiet = !count && !events.some((e) => e.lines.some((l) => l.loc === loc));
      row.locs[loc] = { start: begin, ...r, end: should[loc], digital: dig[loc], count, quiet };
    });
    out.push(row);
  }
  // Leads for "Where the difference changed": orders still waiting, and dockets scanned but not received
  const waiting = (pos || []).filter((po) => ["sent", "part"].includes(po.status)).map((po) => {
    const n = po.lines.filter((l) => l.productId === pid)
      .reduce((a, l) => a + Math.max(0, l.qty - l.received) * Math.max(1, l.packSize), 0);
    return n ? { id: po.id, number: po.number, left: plural(n, product.stockUnit) } : null;
  }).filter(Boolean);
  const dockets = !docketSnap ? [] : docketSnap.docs.map((x) => x.data() || {})
    .filter((x) => !["received", "transferred", "deleted"].includes(x.status))
    .map((x) => {
      const ls = (Array.isArray(x.lines) ? x.lines : []).filter((l) => !l.skip && l.productId === pid);
      return ls.length ? {
        date: KEY_RE.test(x.docketDate || "") ? x.docketDate : String(x.dateKey || ""),
        qty: ls.reduce((a, l) => a + (Number(l.qty) || 0), 0), unit: String(ls[0].unit || ""), supplier: String(x.supplierName || ""),
      } : null;
    })
    .filter((x) => x && (!x.date || x.date >= addDaysKey(fromKey, -14)));
  return { fromKey, days: out, startAt, source, digitalStart, waiting, dockets };
}

/* ===================== One product's sales, and the ones that never came off stock ===================== */
// Recorded sales (invoice, billing sheet, checkout, by hand) since a day, plus Timely invoice lines for this product
// that were never recorded (so never came off stock). invoiceRows: [[invoiceId, date, patientName, productName]]
// from Apps Script (op "invoiceLines"). state: taken · short (the Shelf didn't have them all) · counted (recorded
// without changing stock) · pending (never recorded) · voided
export async function productSales({ product, fromKey, invoiceRows = [], allProducts = [] }) {
  if (!KEY_RE.test(fromKey || "")) throw new Error("Choose a start day.");
  const pid = product.id;
  const col = collection(db, "inv_sales");
  const [byAppt, byDay, cfg] = await Promise.all([
    getDocs(query(col, where("apptDate", ">=", fromKey))),
    getDocs(query(col, where("dateKey", ">=", fromKey))),   // billing sheet scans have no sale date of their own
    getInvoiceSettings(),
  ]);
  const docs = new Map();
  [...byAppt.docs, ...byDay.docs].forEach((d) => docs.set(d.id, d));
  const list = [];
  docs.forEach((d) => {
    const x = d.data() || {};
    const l = (Array.isArray(x.lines) ? x.lines : []).find((y) => y.productId === pid);
    if (!l) return;
    const date = KEY_RE.test(x.apptDate || "") ? x.apptDate : String(x.dateKey || "");
    if (date < fromKey) return;
    const qty = Number(l.qty) || 0, taken = Number(l.taken) || 0;
    const left = l.short !== undefined && l.short !== null ? Math.max(0, Number(l.short) || 0) : Math.max(0, qty - taken);
    list.push({
      id: d.id, date, source: String(x.source || "scan"), invoiceId: String(x.invoiceId || ""),
      patientName: String(x.patientName || ""), provider: String(x.provider || ""), qty, taken, left,
      state: x.voided ? "voided" : x.deducted === false ? "counted" : left > 0 ? "short" : taken < qty ? "counted" : "taken",
      batches: [...new Set((l.rows || []).map((r) => r.batch).filter(Boolean))],
    });
  });

  // Invoice lines never recorded: matched to this product the same way as an upload
  const link = new Map((allProducts.length ? allProducts : [product]).filter((p) => p.active !== false)
    .map((p) => [invoiceNameKey(p.name), p.id]));
  cfg.links.forEach((l) => link.set(invoiceNameKey(l.name), l.productId));
  const pending = new Map();
  const sheetN = {};   // how many of this product each invoice has in INVOICE RECORD now
  invoiceRows.forEach(([invoiceId, date, patientName, name]) => {
    if (!KEY_RE.test(date || "") || date < fromKey || link.get(invoiceNameKey(name)) !== pid) return;
    const id = `invoice__${slug(invoiceId)}__${pid}`;
    sheetN[id] = (sheetN[id] || 0) + 1;
    if (docs.has(id)) return;
    const s = pending.get(id) || { id, date, source: "invoice", invoiceId: String(invoiceId || ""),
      patientName: String(patientName || ""), provider: "", qty: 0, taken: 0, left: 0, state: "pending", batches: [] };
    s.qty++;
    pending.set(id, s);
  });

  // Invoice sales taken off stock, whose invoice now has a different quantity (changed or voided in Timely)
  const recorded = list.filter((s) => s.source === "invoice" && /^invoice__/.test(s.id) && ["taken", "short"].includes(s.state));
  const diffs = recorded.filter((s) => (sheetN[s.id] || 0) !== s.qty);
  // Most of them gone from the sheet at once is a name mismatch, not real changes: nothing is flagged
  const gone = diffs.filter((s) => !sheetN[s.id]).length;
  const warn = gone >= 4 && gone >= recorded.length * 0.5;
  if (!warn) {
    diffs.forEach((s) => {
      s.sheetQty = sheetN[s.id] || 0;
      s.diff = s.sheetQty - s.qty;
      s.state = s.diff > 0 ? "more" : "fewer";
    });
  }
  return {
    list: [...list, ...pending.values()].sort((a, b) => b.date.localeCompare(a.date) || a.invoiceId.localeCompare(b.invoiceId)),
    startDate: cfg.startDate,
    warn,
  };
}

// Invoice lines that never came off stock (from productSales). deduct: off the Shelf now, dated the day they sold,
// and opening counts done since are corrected. Otherwise they're recorded as already counted (stock doesn't change),
// e.g. sold before the base count. Either way they're recorded under a fixed id, so an upload never takes them off again.
export async function settlePendingSales(product, items, { deduct = true } = {}, staff) {
  const res = { done: 0, already: 0, short: 0, failed: [], backdated: { lines: 0, closed: 0, skipped: [], failed: 0 } };
  const applied = [];
  for (const s of items || []) {
    try {
      const r = await recordSale({
        source: "invoice", invoiceId: s.invoiceId, patientName: s.patientName, apptDate: s.date,
        note: deduct ? "Taken off from the product's sales list" : "Marked as already counted (sold before the base count)",
        lines: [{ productId: product.id, qty: s.qty }],
      }, staff, { saleId: s.id, deduct });
      if (r.already) { res.already++; continue; }
      res.done++;
      const l = r.lines[0];
      if (l && l.short) res.short += l.short;
      if (deduct && l) applied.push({ saleId: r.id, productId: product.id, date: s.date, rows: l.rows || [] });
    } catch (err) {
      console.error("Sale not settled:", s.invoiceId, err);
      res.failed.push(s.invoiceId || s.id);
    }
  }
  if (applied.length) {
    res.backdated = await backdateCounts(applied, staff)
      .catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; });
  }
  return res;
}

// Sales saved short (the Shelf showed less than was sold). deduct: the rest comes off the Shelf now (oldest expiry first),
// dated the day it sold, and opening counts done since are corrected. Otherwise the short is cleared without changing
// stock (sold from stock the portal didn't know about, e.g. before the base count). Each sale is settled once.
export async function settleShortSales(product, ids, { deduct = true } = {}, staff) {
  const res = { done: 0, taken: 0, short: 0, failed: [], backdated: { lines: 0, closed: 0, skipped: [], failed: 0 } };
  const applied = [];
  const pRef = doc(db, "inv_products", product.id);
  const by = who(staff);
  for (const id of ids || []) {
    try {
      // The Shelf batches, oldest expiry first (their quantities are read again inside the transaction)
      const lotIds = deduct
        ? (await getDocs(query(collection(db, "inv_lots"), where("productId", "==", product.id)))).docs
          .map(normaliseLot).filter((l) => l.loc === "shelf" && !l.place && l.qty > 0).sort(fefo).map((l) => l.id)
        : [];
      const r = await runTransaction(db, async (tx) => {
        // ---- Reads ----
        const sRef = doc(db, "inv_sales", id);
        const s = await tx.get(sRef);
        if (!s.exists()) throw new Error("This sale no longer exists.");
        const x = s.data();
        if (x.voided) throw new Error("This sale was voided.");
        const lines = (Array.isArray(x.lines) ? x.lines : []).map((l) => ({ ...l, rows: (l.rows || []).map((q) => ({ ...q })) }));
        const l = lines.find((y) => y.productId === product.id);
        if (!l) throw new Error("This product isn't on that sale.");
        const date = KEY_RE.test(x.apptDate || "") ? x.apptDate : String(x.dateKey || dayKey());
        const need = l.short !== undefined && l.short !== null ? Math.max(0, Number(l.short) || 0)
          : Math.max(0, (Number(l.qty) || 0) - (Number(l.taken) || 0));
        if (!need) return { took: 0, left: 0, rows: [], date, nothing: true };
        const pSnap = deduct ? await tx.get(pRef) : null;
        const lots = [];
        for (const lid of lotIds) lots.push(await tx.get(doc(db, "inv_lots", lid)));

        // ---- Writes ----
        let left = need;
        const rows = [];
        if (deduct) {
          for (const ls of lots) {
            if (!left) break;
            if (!ls.exists()) continue;
            const have = Number(ls.data().qty) || 0;
            if (have <= 0) continue;
            const n = Math.min(have, left);
            tx.update(ls.ref, { qty: have - n, updatedAt: serverTimestamp() });
            rows.push({ batch: String(ls.data().batch || ""), expiry: String(ls.data().expiry || ""), taken: n });
            left -= n;
          }
        }
        const took = need - left;
        if (took && pSnap && pSnap.exists()) {
          const st = pSnap.data().stock || {};
          tx.update(pRef, { stock: { shelf: Math.max(0, (Number(st.shelf) || 0) - took), jt: Number(st.jt) || 0 }, stockAt: serverTimestamp() });
          logMove(tx, staff, {
            type: "sale", productId: product.id, productName: String(pSnap.data().name || product.name),
            unit: String(pSnap.data().stockUnit || product.stockUnit || "item"),
            lines: rows.map((q) => ({ loc: "shelf", batch: q.batch, expiry: q.expiry, delta: -q.taken })),
            reason: "Sale: taken off later",
            note: [`Sold ${date}`, x.invoiceId && `Invoice ${x.invoiceId}`, x.patientName, "The Shelf was short when it sold"]
              .filter(Boolean).join(" · ").slice(0, 500),
            ref: id, effectiveDate: date,
          });
        }
        l.taken = (Number(l.taken) || 0) + took;
        l.rows = [...(l.rows || []), ...rows];
        l.short = deduct ? left : 0;
        if (!deduct) l.shortCounted = need;   // cleared without changing stock
        tx.update(sRef, {
          lines, short: lines.some((y) => (Number(y.short) || 0) > 0),
          shortSettledAt: serverTimestamp(), shortSettledBy: by, shortSettledByUid: uid(),
        });
        return { took, left: deduct ? left : 0, rows, date };
      });
      if (r.nothing) continue;
      res.done++;
      res.taken += r.took;
      res.short += r.left;
      if (r.took) applied.push({ saleId: `${id}:late`, productId: product.id, date: r.date, rows: r.rows });
    } catch (err) {
      console.error("Short sale not settled:", id, err);
      res.failed.push(id);
      if (!res.error) res.error = err;
    }
  }
  if (applied.length) {
    res.backdated = await backdateCounts(applied, staff)
      .catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0, skipped: [], failed: 1 }; });
  }
  return res;
}

// Invoice sales whose invoice changed in Timely after they came off stock (productSales: state "more" or "fewer").
// items: [{ id, sheetQty }]. stock: the difference comes off the Shelf (more, oldest expiry first) or goes back into the
// batches it came from (fewer), dated the day it sold, and opening counts done since are corrected.
// Otherwise only the sale is corrected to match the invoice, and stock isn't changed.
export async function settleInvoiceFixes(product, items, { stock = true } = {}, staff) {
  const res = { done: 0, off: 0, back: 0, short: 0, failed: [], error: null, backdated: { lines: 0, closed: 0, skipped: [], failed: 0 } };
  const pRef = doc(db, "inv_products", product.id);
  const by = who(staff);
  const takes = [], gives = [];
  for (const it of items || []) {
    try {
      const want = Math.max(0, Math.floor(Number(it.sheetQty) || 0));
      const shelfIds = stock
        ? (await getDocs(query(collection(db, "inv_lots"), where("productId", "==", product.id)))).docs
          .map(normaliseLot).filter((l) => l.loc === "shelf" && !l.place && l.qty > 0).sort(fefo).map((l) => l.id)
        : [];
      const r = await runTransaction(db, async (tx) => {
        // ---- Reads ----
        const sRef = doc(db, "inv_sales", it.id);
        const s = await tx.get(sRef);
        if (!s.exists()) throw new Error("This sale no longer exists.");
        const x = s.data();
        if (x.voided) throw new Error("This sale was voided.");
        const lines = (Array.isArray(x.lines) ? x.lines : []).map((l) => ({ ...l, rows: (l.rows || []).map((q) => ({ ...q })) }));
        const l = lines.find((y) => y.productId === product.id);
        if (!l) throw new Error("This product isn't on that sale.");
        const qty = Number(l.qty) || 0;
        const d = want - qty;
        if (!d) return { nothing: true };
        const date = KEY_RE.test(x.apptDate || "") ? x.apptDate : String(x.dateKey || dayKey());
        const taken0 = Number(l.taken) || 0;
        const short0 = l.short !== undefined && l.short !== null ? Math.max(0, Number(l.short) || 0) : Math.max(0, qty - taken0);
        const pSnap = stock ? await tx.get(pRef) : null;
        const lots = new Map();
        const readLot = async (id) => { if (!lots.has(id)) lots.set(id, await tx.get(doc(db, "inv_lots", id))); return lots.get(id); };
        const rowLot = (q) => lotId(product.id, "shelf", q.batch || "", q.expiry || "", q.place || "");
        if (stock && d > 0) for (const id of shelfIds) await readLot(id);
        if (stock && d < 0) for (const q of l.rows) await readLot(rowLot(q));

        // ---- Writes ----
        const moved = [];   // delta: − off the Shelf, + back onto it
        let took = 0, back = 0;
        if (d > 0) {
          let left = stock ? d : 0;
          for (const id of shelfIds) {
            if (!left) break;
            const ls = lots.get(id);
            if (!ls || !ls.exists()) continue;
            const have = Number(ls.data().qty) || 0;
            if (have <= 0) continue;
            const n = Math.min(have, left);
            const b = String(ls.data().batch || ""), e = String(ls.data().expiry || "");
            tx.update(ls.ref, { qty: have - n, updatedAt: serverTimestamp() });
            moved.push({ batch: b, expiry: e, delta: -n });
            l.rows.push({ batch: b, expiry: e, taken: n });
            left -= n;
            took += n;
          }
          l.short = stock ? short0 + (d - took) : short0;
        } else {
          const n = -d;
          const fromShort = Math.min(short0, n);   // the part that never came off stock goes first
          let left = stock ? n - fromShort : 0;
          for (let i = l.rows.length - 1; i >= 0 && left > 0; i--) {
            const q = l.rows[i];
            const k = Math.min(Number(q.taken) || 0, left);
            if (!k) continue;
            const ls = lots.get(rowLot(q));
            const have = ls && ls.exists() ? Number(ls.data().qty) || 0 : 0;
            tx.set(doc(db, "inv_lots", rowLot(q)), {
              productId: product.id, loc: "shelf", batch: String(q.batch || ""), expiry: String(q.expiry || ""), qty: have + k,
              updatedAt: serverTimestamp(), ...(ls && ls.exists() ? {} : { createdAt: serverTimestamp() }),
            }, { merge: true });
            q.taken = (Number(q.taken) || 0) - k;
            moved.push({ batch: String(q.batch || ""), expiry: String(q.expiry || ""), delta: k });
            left -= k;
            back += k;
          }
          l.rows = l.rows.filter((q) => Number(q.taken) > 0);
          l.short = Math.max(0, short0 - fromShort);
        }
        l.qty = want;
        l.taken = taken0 + took - back;
        if (!stock) l.short = Math.max(0, Math.min(l.short, want - l.taken));

        if (pSnap && pSnap.exists() && (took || back)) {
          const st = pSnap.data().stock || {};
          tx.update(pRef, { stock: { shelf: Math.max(0, (Number(st.shelf) || 0) + back - took), jt: Number(st.jt) || 0 }, stockAt: serverTimestamp() });
        }
        if (moved.length) {
          logMove(tx, staff, {
            type: "sale", productId: product.id, productName: String((pSnap && pSnap.data().name) || product.name),
            unit: String((pSnap && pSnap.data().stockUnit) || product.stockUnit || "item"),
            lines: moved.map((m) => ({ loc: "shelf", batch: m.batch, expiry: m.expiry, delta: m.delta })),
            reason: "Invoice corrected in Timely",
            note: [`Sold ${date}`, x.invoiceId && `Invoice ${x.invoiceId}`, x.patientName, `${qty} → ${want} on the invoice`]
              .filter(Boolean).join(" · ").slice(0, 500),
            ref: it.id, effectiveDate: date,
          });
        }
        tx.update(sRef, {
          lines, short: lines.some((y) => (Number(y.short) || 0) > 0),
          invoiceFixes: arrayUnion({ at: new Date().toISOString(), by, was: qty, now: want, stock: !!stock }),
          fixedAt: serverTimestamp(), fixedBy: by, fixedByUid: uid(),
        });
        return { took, back, left: l.short, date, moved };
      });
      if (r.nothing) continue;
      res.done++;
      res.off += r.took;
      res.back += r.back;
      res.short += Number(r.left) || 0;
      if (r.took) takes.push({ saleId: `${it.id}:fix${Date.now()}`, productId: product.id, date: r.date,
        rows: r.moved.filter((m) => m.delta < 0).map((m) => ({ batch: m.batch, expiry: m.expiry, taken: -m.delta })) });
      if (r.back) gives.push({ saleId: `${it.id}:fixback${Date.now()}`, productId: product.id, date: r.date,
        rows: r.moved.filter((m) => m.delta > 0).map((m) => ({ batch: m.batch, expiry: m.expiry, taken: m.delta })) });
    } catch (err) {
      console.error("Invoice fix not saved:", it.id, err);
      res.failed.push(it.id);
      if (!res.error) res.error = err;
    }
  }
  const add = (b) => { res.backdated.lines += b.lines || 0; res.backdated.closed += b.closed || 0; };
  const safe = (p) => p.catch((err) => { console.warn("Counts not corrected:", err); return { lines: 0, closed: 0 }; });
  if (takes.length) add(await safe(backdateCounts(takes, staff)));
  if (gives.length) add(await safe(backdateCounts(gives, staff, { kind: "return" })));
  return res;
}

// Invoice names that aren't linked yet: the product each one most likely is, ignoring sizes ("30ml", "50 g")
// and capitals. Several equally close products (e.g. 30ml and 50ml of the same cream) are listed to choose from.
const sizeless = (s) => invoiceNameKey(s)
  .replace(/\b\d+(\.\d+)?\s?(ml|mls|g|gm|gr|mg|kg|l|oz|pcs|pc|pack|caps|tabs)\b/g, " ").replace(/\s+/g, " ").trim();

export function suggestInvoiceLinks(unlinked, products) {
  const ps = products.filter((p) => p.active !== false).map((p) => {
    const k = sizeless(p.name);
    return { p, k, words: new Set(k.split(" ").filter((w) => w.length > 1)) };
  });
  return unlinked.map((u) => {
    const k = sizeless(u.name);
    const words = new Set(k.split(" ").filter((w) => w.length > 1));
    const scored = ps.map((x) => {
      let s;
      if (x.k === k) s = 1;
      else if (k && (x.k.startsWith(`${k} `) || k.startsWith(`${x.k} `))) s = 0.9;
      else {
        const same = [...words].filter((w) => x.words.has(w)).length;
        s = same / Math.max(1, words.size, x.words.size);
      }
      return { p: x.p, s };
    }).filter((x) => x.s >= 0.75).sort((a, b) => b.s - a.s);
    const top = scored.length ? scored[0].s : 0;
    const best = scored.filter((x) => x.s === top).map((x) => x.p);
    return { ...u, product: best.length === 1 ? best[0] : null, candidates: best.length > 1 ? best : [] };
  });
}

// Remove a product's base count. Stock doesn't change; the one removed is kept in its history.
export async function removeBaseCount(product, staff) {
  const ref = doc(db, "inv_baselines", product.id);
  const s = await getDoc(ref);
  if (!s.exists()) return;
  const p = s.data();
  await setDoc(ref, {
    removed: true, by: who(staff), byUid: uid(), at: serverTimestamp(),
    history: arrayUnion({ dateKey: String(p.dateKey || ""), shelf: p.shelf ?? null, jt: p.jt ?? null,
      by: String(p.by || ""), replacedAt: new Date().toISOString(), removed: true }),
  }, { merge: true });
}

/* ---------- Undoing a correction: Set digital (rebuild), Set starting stock, a stock count ---------- */
// Only corrections typed in by hand (not ones made from an opening count or an investigation).
// Digital goes back by the same amount in the same batches; anything sold or used since stays. Only once.
export const canUndoCorrection = (m) => !!m && !!m.id && !m.undone && !m.ref
  && (m.type === "baseline" || m.type === "count")
  && (m.lines || []).some((l) => (l.loc === "shelf" || l.loc === "jt") && Number(l.delta));

export async function undoCorrection(move, reason, staff) {
  if (!canUndoCorrection(move)) throw new Error("This can't be undone here.");
  const why = clip(reason, 300);
  if (!why) throw new Error("Add a reason, e.g. Wrong base count date.");
  const lines = (move.lines || []).filter((l) => l.loc === "shelf" || l.loc === "jt")
    .map((l) => ({ loc: l.loc, place: String(l.place || ""), batch: String(l.batch || ""), expiry: String(l.expiry || ""), delta: -(Number(l.delta) || 0) }))
    .filter((l) => l.delta);
  const me = uid();
  const by = who(staff);
  const pRef = doc(db, "inv_products", move.productId);
  const refs = lines.map((l) => doc(db, "inv_lots", lotId(move.productId, l.loc, l.batch, l.expiry, l.place)));
  const undoRef = doc(db, "inv_moves", `undo__${move.id}`);

  await runTransaction(db, async (tx) => {
    // ---- Reads ----
    if ((await tx.get(undoRef)).exists()) throw new Error("This has already been undone. Reload to see it.");
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists()) throw new Error("This product no longer exists.");
    const snaps = [];
    for (const r of refs) snaps.push(await tx.get(r));

    // ---- Writes ----
    const pd = pSnap.data();
    const unit = String(pd.stockUnit || move.unit || "item");
    const s = pd.stock || {};
    const stock = { shelf: Number(s.shelf) || 0, jt: Number(s.jt) || 0 };
    lines.forEach((l, i) => {
      const have = snaps[i].exists() ? Number(snaps[i].data().qty) || 0 : 0;
      if (have + l.delta < 0) {
        throw new Error(`Only ${plural(have, unit)} in ${locLabel(l.loc)}${l.batch ? ` (${l.batch})` : ""} now, so ${-l.delta} can't be taken off. `
          + "Stock has been used since: do a count instead.");
      }
      tx.set(refs[i], {
        productId: move.productId, loc: l.loc, batch: l.batch, expiry: l.expiry, qty: have + l.delta,
        updatedAt: serverTimestamp(), ...(snaps[i].exists() ? {} : { createdAt: serverTimestamp() }),
      }, { merge: true });
      stock[l.loc] = Math.max(0, stock[l.loc] + l.delta);
    });
    tx.update(pRef, { stock, stockAt: serverTimestamp() });
    tx.set(undoRef, {
      type: "undo", undoOf: move.id, undoKind: "fix", productId: move.productId,
      productName: String(pd.name || move.productName || ""), unit, lines,
      reason: `${move.reason || (move.type === "count" ? "Stock count" : "Starting stock set")} undone`.slice(0, 60),
      note: why, ref: "", by, byUid: me, at: serverTimestamp(),
    });
  });
}

/* ===================== Order requests filled from JT storage ===================== */
// Instead of ordering: the stock moves JT storage → Shelf (oldest expiry first), logged like any move.
// picks: [{ i (item index), productId, qty (stock units) }]. complete: every item is now covered, so it's marked Received.
// What each item has had from JT storage is kept in jtFilled, so By supplier only orders what's left.
export async function fillRequestFromJt(request, picks, { complete = false, note = "" } = {}, staff) {
  if (awaitingApproval(request)) throw new Error("This request is waiting for approval. It can be filled once it's approved.");
  const want = (picks || []).map((p) => ({ i: parseInt(p.i, 10), productId: clip(p.productId, 60), qty: parseInt(p.qty, 10) }))
    .filter((p) => p.i >= 0 && p.productId && p.qty >= 1);
  if (!want.length) throw new Error("Enter how many to move.");
  const lines = [];
  for (const w of want) {
    const jt = (await listLotsForProduct(w.productId)).filter((l) => l.loc === "jt" && l.qty > 0);   // oldest expiry first
    let left = w.qty;
    for (const l of jt) {
      if (!left) break;
      const n = Math.min(l.qty, left);
      lines.push({ productId: w.productId, batch: l.batch, expiry: l.expiry, qty: n });
      left -= n;
    }
    if (left) throw new Error("JT storage doesn't have that many any more. Reload and try again.");
  }
  const res = await transferFromJt(lines, {
    scanId: `req-${request.id}-${Date.now()}`, note: `For order request ${reqNumber(request)}`,
    approve: false, label: "Order request filled from JT storage",
  }, staff);

  const by = who(staff);
  const filled = { ...(request.jtFilled || {}) };
  want.forEach((w) => { filled[w.i] = (Number(filled[w.i]) || 0) + w.qty; });
  const text = res.moved.map((m) => `${plural(m.qty, m.unit)} × ${m.name}`).join(", ");
  await updateDoc(doc(db, "inv_requests", request.id), {
    jtFilled: filled, updatedAt: serverTimestamp(),
    ...(complete ? {
      status: "received", response: clip(`Filled from JT storage: ${text}${note ? ` · ${note}` : ""}`, 1000),
      handledBy: by, handledByUid: uid(), handledAt: serverTimestamp(),
    } : {}),
    events: arrayUnion({ at: new Date().toISOString(), by, action: complete ? "Filled from JT storage" : "Part filled from JT storage",
      note: clip([text, note].filter(Boolean).join(" · "), 300) }),
  });
  return { ...res, complete };
}


/* ===================== Kits → Everyone's day ===================== */
// Every injector's kit days, read once for everyone. people: Map(uid → name).
// Read up to now, because a late entry is saved after the day it belongs to.
// → { products, people: Map(uid → { name, days: Map(dateKey → { day, events }) }) }
export async function kitBoardLedger(fromKey, toKey, people) {
  if (!KEY_RE.test(fromKey || "") || !KEY_RE.test(toKey || "") || toKey < fromKey) throw new Error("Choose the day to show.");
  const keys = [];
  for (let k = fromKey; k <= toKey && keys.length < 62; k = addDaysKey(k, 1)) keys.push(k);
  const since = keyDate(fromKey);
  const [kitDays, moveSnap, useSnap, loans, products] = await Promise.all([
    listKitDays(since, keyDate(addDaysKey(toKey, 1))),
    getDocs(query(collection(db, "inv_moves"), where("at", ">=", since))),
    getDocs(query(collection(db, "inv_usage"), where("at", ">=", since))),
    listAllLoans(),
    listProducts(),
  ]);
  const moveDocs = moveSnap.docs.filter((d) => /^kit-/.test(String(d.data().type || "")));

  // Anyone who counted or used a kit, even if they aren't ticked as an injector
  const names = new Map(people);
  kitDays.forEach((d) => {
    if (!names.has(d.staffUid) && [d.start, d.end].some((x) => x && x.items.length)) names.set(d.staffUid, d.staffName || "Unnamed");
  });
  const useBy = new Map();
  useSnap.docs.forEach((d) => {
    const x = d.data() || {};
    const id = String(x.byUid || "");
    if (!id) return;
    useBy.set(id, [...(useBy.get(id) || []), d]);
    const ownKit = (Array.isArray(x.lines) ? x.lines : []).some((l) => l.kind === "kit" && (!l.kitUid || l.kitUid === id) && Number(l.total) > 0);
    if (ownKit && !names.has(id)) names.set(id, String(x.by || "Unnamed"));
  });

  const out = new Map();
  names.forEach((name, id) => {
    const days = new Map(keys.map((k) => [k, { day: null, events: [] }]));
    kitDays.forEach((d) => { if (d.staffUid === id && days.has(d.dateKey)) days.get(d.dateKey).day = d; });
    out.set(id, { name, days: kitEventsInto(days, id, moveDocs, loans, useBy.get(id) || [], products) });
  });
  return { products, people: out };
}
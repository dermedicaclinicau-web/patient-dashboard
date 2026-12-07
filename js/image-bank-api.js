// The Image Bank: pictures in Firebase Storage, their details in Firestore.
// Older Google Drive picture IDs keep working, both before and after moving.
import { db, auth, storage } from "./firebase-config.js";
import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, query, where, limit, serverTimestamp, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { ref as sref, uploadBytes, getBlob, getDownloadURL } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";
import { callApi } from "./appointments.js";
import { photosCountIn } from "./patient-photos-api.js";

const IMAGES = "image_bank";
const FOLDERS = "image_folders";
const TOP = { id: "", name: "Image Bank" };
const FRESH_MS = 30 * 1000;
const driveApi = (op, extra = {}) => callApi({ action: "imageBank", op, ...extra });
const fail = (code, message) => Object.assign(new Error(message || code), { code });
const byName = (a, b) => String(a.name).localeCompare(String(b.name), "en-AU", { numeric: true });
const ms = (v) => (v && typeof v.toMillis === "function" ? v.toMillis() : 0);
const cleanName = (s, max) => String(s || "").replace(/[\\/:*?"<>|\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

async function who() {
  const u = auth.currentUser;
  if (!u) throw fail("UNAUTHORIZED");
  let name = "";
  try { name = String((await u.getIdTokenResult()).claims.staffName || ""); } catch { /* not essential */ }
  return { uid: u.uid, name };
}

/* ---------- Everything in the bank, loaded in one go (it's small) ---------- */

let all = null;      // { at, images: Map, folders: Map }
let loading = null;

function toImage(d) {
  const x = d.data() || {};
  return {
    kind: "image", id: d.id, name: x.name || "Image", folderId: x.folderId || "",
    mime: x.mime || "image/png", size: x.size || 0, width: x.width || 0, height: x.height || 0,
    fullPath: x.fullPath || "", thumbPath: x.thumbPath || "", driveId: x.driveId || "",
    trashed: x.trashed === true, updated: ms(x.updatedAt) || ms(x.createdAt) || 1,
    tags: Array.isArray(x.tags) ? x.tags.filter((t) => typeof t === "string" && t) : [],
    stackOf: typeof x.stackOf === "string" ? x.stackOf : "",
    createdBy: x.createdBy || "", created: ms(x.createdAt), updatedBy: x.updatedBy || "",
    replaced: Array.isArray(x.versions) ? x.versions.length : 0,
  };
}
function toFolder(d) {
  const x = d.data() || {};
  return { kind: "folder", id: d.id, name: x.name || "Folder", parentId: x.parentId || "", driveId: x.driveId || "",
    trashed: x.trashed === true, ...(x.kind === "photos" ? { kind: "photos" } : {}) };
}

async function loadAll(force = false) {
  if (!force && all && Date.now() - all.at < FRESH_MS) return all;
  if (!loading) {
    loading = Promise.all([getDocs(collection(db, IMAGES)), getDocs(collection(db, FOLDERS))])
      .then(([is, fs]) => {
        const images = new Map();
        is.forEach((d) => images.set(d.id, toImage(d)));
        const folders = new Map();
        fs.forEach((d) => folders.set(d.id, toFolder(d)));
        all = { at: Date.now(), images, folders };
        return all;
      })
      .finally(() => { loading = null; });
  }
  return loading;
}

// A folder is usable if neither it nor anything above it was deleted
function folderAlive(id, a) {
  let guard = 0;
  while (id && guard++ < 30) {
    const f = a.folders.get(id);
    if (!f || f.trashed) return false;
    id = f.parentId;
  }
  return true;
}
function pathTo(id, a) {
  const out = [];
  let guard = 0;
  while (id && guard++ < 30) {
    const f = a.folders.get(id);
    if (!f) break;
    out.unshift({ id: f.id, name: f.name });
    id = f.parentId;
  }
  return [TOP, ...out];
}
const pubFolder = (f) => ({ kind: "folder", id: f.id, name: f.name });

// In a patient photos folder: the folder itself, or one it sits in, is set as one
function isPhotos(id, a) {
  let guard = 0;
  while (id && guard++ < 30) {
    const f = a.folders.get(id);
    if (!f) return false;
    if (f.kind === "photos") return true;
    id = f.parentId;
  }
  return false;
}
// A folder for the page. photos: set as a patient photos folder itself. inPhotos: it, or a folder above it, is one.
const tileFolder = (f, a) => ({ ...pubFolder(f), photos: f.kind === "photos", inPhotos: isPhotos(f.id, a) });

/* ---------- Grouped pictures (versions): each version has stackOf = the id of the picture on the front ---------- */

// The picture on the front of a picture's group (itself if it isn't grouped, or its front picture is gone)
function leadIdOf(id, a) {
  const m = a.images.get(id);
  if (!m || !m.stackOf) return id;
  const l = a.images.get(m.stackOf);
  return l && !l.trashed && !l.stackOf && (l.folderId || "") === (m.folderId || "") ? l.id : id;
}
// The folder names down to a folder ("" = the top): ["Image Bank", "Consent", "Lips"]
export async function bankFolderPath(folderId) {
  return pathTo(folderId || "", await loadAll()).map((p) => p.name);
}

/* ---------- Where a picture is used ---------- */

// A whole collection. If the rules only let this person see part of it, the part they can see (partial: true).
async function readCol(name, fallback = null) {
  const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, data: d.data() || {} }));
  try {
    return { docs: docsOf(await getDocs(collection(db, name))), partial: false };
  } catch (err) {
    if (!fallback || !/permission/i.test(String(err && (err.code || err.message)))) throw err;
    return { docs: docsOf(await getDocs(query(collection(db, name), fallback()))), partial: true };
  }
}

// Everywhere an Image Bank picture can be saved. spot: where in it (when it isn't worked out from the questions).
const USE_SOURCES = [
  { kind: "form", label: "Forms", one: "form",
    read: () => readCol("form_templates", () => where("status", "==", "live")),
    name: (d) => d.name || "Untitled form", status: (d) => d.status || "", fields: (d) => d.fields,
    href: () => "#/forms", list: true },   // list: goes to the Form Builder list, not the form itself
  { kind: "block", label: "Form blocks", one: "form block",
    read: async () => ({ docs: (await getDocs(query(collection(db, "form_blocks"), where("status", "==", "active"))))
      .docs.map((d) => ({ id: d.id, data: d.data() || {} })), partial: false }),
    name: (d) => d.name || "Untitled block", fields: (d) => d.fields },
  { kind: "task", label: "Task emails", one: "task email",
    read: () => readCol("task_types", () => where("status", "==", "live")),
    name: (d) => d.name || "Untitled task", status: (d) => d.status || "", spot: "In the message",
    href: (id) => `#/tasks/types/${encodeURIComponent(id)}` },
  { kind: "aftercare", label: "Aftercare", one: "aftercare",
    read: () => readCol("Aftercare-instruction"),
    name: (d) => d["Aftercare Title"] || "Aftercare", spot: "In the instructions" },
  { kind: "ssp", label: "Skin Script", one: "Skin Script email",
    read: async () => {
      const s = await getDoc(doc(db, "form_settings", "ssp"));
      return { docs: s.exists() ? [{ id: "ssp", data: s.data() || {} }] : [], partial: false };
    },
    name: () => "Skin Script email and PDF", spot: "In the email or the PDF" },
  { kind: "mkt", label: "Marketing emails", one: "marketing email",
    read: () => readCol("mkt_templates", () => where("taskOn", "==", true)),
    name: (d) => d.name || "Untitled email", spot: "In the email",
    href: (id) => `#/tasks/marketing/templates/${encodeURIComponent(id)}` },
];

let useCache = null;   // { at, sources: [{ src, docs: [{ id, data, text }], partial, skipped }] }
async function usageSources(force) {
  if (!force && useCache && Date.now() - useCache.at < 60 * 1000) return useCache;
  const sources = await Promise.all(USE_SOURCES.map(async (src) => {
    try {
      const r = await src.read();
      return { src, partial: r.partial, docs: r.docs.map((d) => ({ ...d, text: JSON.stringify(d.data) })) };
    } catch (err) {
      console.warn(`Image Bank: ${src.label} not checked:`, (err && err.code) || err);
      return { src, skipped: true, docs: [] };
    }
  }));
  useCache = { at: Date.now(), sources };
  return useCache;
}

// Everywhere these pictures are used (their new ids and older Google Drive ids). force: read everything again.
// Resolves with { places: [{ kind, label, one, id, name, title, status, spot, href }], skipped: [label], partial: [label] }
export async function bankUsage(items, { force = false } = {}) {
  const list = Array.isArray(items) ? items : [items];
  const ids = [...new Set(list.flatMap((m) => [m && m.id, m && m.driveId]).filter((x) => x && x.length >= 10))];
  const { sources } = await usageSources(force);
  const has = (s) => ids.some((id) => s.includes(id));
  const places = [];
  const skipped = [];
  const partial = [];
  sources.forEach(({ src, docs, skipped: sk, partial: pt }) => {
    if (sk) { skipped.push(src.label); return; }
    if (pt) partial.push(src.label);
    docs.forEach((d) => {
      if (!has(d.text)) return;
      if (src.kind === "form" && d.data.status === "archived") return;   // deleted forms
      let spot = src.spot || "";
      if (src.fields) {
        const qs = (Array.isArray(src.fields(d.data)) ? src.fields(d.data) : []).filter((f) => has(JSON.stringify(f)))
          .map((f) => String((f && f.label) || "").replace(/<[^>]*>/g, "").trim() || "a question with no title");
        spot = qs.length ? `In ${qs.slice(0, 3).map((x) => `“${x}”`).join(", ")}${qs.length > 3 ? ` and ${qs.length - 3} more` : ""}`
          : src.kind === "form" ? "In the form settings" : "";
      }
      const name = src.name(d.data);
      places.push({
        kind: src.kind, label: src.label, one: src.one, id: d.id, name, title: `${name} (${src.one})`,
        status: src.status ? src.status(d.data) : "", spot, href: src.href ? src.href(d.id) : "", list: !!src.list,
      });
    });
  });
  const order = USE_SOURCES.map((s) => s.kind);
  places.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name, "en-AU"));
  return { places, skipped, partial };
}

// Everywhere a picture is used, counting every version in its group
export async function bankGroupUsage(id, opts = {}) {
  const a = await loadAll();
  const lead = leadIdOf(id, a);
  const items = [a.images.get(lead), ...(stackMap(a).get(lead) || [])].filter(Boolean);
  return bankUsage(items.length ? items : [{ id }], opts);
}

// For the grid: every picture's uses in one go.
// Resolves with { map: Map(picture id -> Set of "kind:id" places), complete } (complete: everything could be checked)
let useMapMemo = null;   // { at, out }
export async function bankUsageMap({ force = false } = {}) {
  const [cache, a] = await Promise.all([usageSources(force), loadAll()]);
  if (useMapMemo && useMapMemo.at === cache.at) return withUnused(useMapMemo.out, a);
  const byKey = new Map();   // new id or older Google Drive id -> picture id
  a.images.forEach((m) => { byKey.set(m.id, m.id); if (m.driveId) byKey.set(m.driveId, m.id); });
  const map = new Map();
  let complete = true;
  cache.sources.forEach(({ src, docs, skipped, partial }) => {
    if (skipped || partial) complete = false;
    docs.forEach((d) => {
      if (src.kind === "form" && d.data.status === "archived") return;   // deleted forms
      const found = new Set();
      for (const t of d.text.match(/[A-Za-z0-9_-]{10,60}/g) || []) {
        const id = byKey.get(t);
        if (id) found.add(id);
      }
      found.forEach((id) => {
        if (!map.has(id)) map.set(id, new Set());
        map.get(id).add(`${src.kind}:${d.id}`);
      });
    });
  });
  const out = { map, complete };
  useMapMemo = { at: cache.at, out };
  return withUnused(out, a);
}

// Every group (its front picture and all its versions) that nothing uses
function unusedLeads(a, used) {
  const sm = stackMap(a);
  const out = [];
  for (const m of a.images.values()) {
    if (m.trashed || !folderAlive(m.folderId, a) || leadIdOf(m.id, a) !== m.id) continue;
    if ([m, ...(sm.get(m.id) || [])].some((x) => used.has(x.id))) continue;
    out.push(m);
  }
  return out;
}
// The uses, plus how many pictures nothing uses (worked out fresh, so new uploads and deletions count)
function withUnused(out, a) {
  return { ...out, unusedN: unusedLeads(a, out.map).length };
}

// Front picture id -> its other versions
function stackMap(a) {
  const map = new Map();
  for (const m of a.images.values()) {
    if (m.trashed || !m.stackOf) continue;
    const lead = leadIdOf(m.id, a);
    if (lead === m.id) continue;
    if (!map.has(lead)) map.set(lead, []);
    map.get(lead).push(m);
  }
  return map;
}
// A copy for the page, with how many other versions it has
const withStack = (m, sm) => ({ ...m, stackN: (sm.get(m.id) || []).length, stackIds: (sm.get(m.id) || []).map((x) => x.id) });

function listingFor(folderId, a) {
  if (folderId && !folderAlive(folderId, a)) throw fail("NOT_FOUND");
  const folder = folderId ? a.folders.get(folderId) : TOP;
  const sm = stackMap(a);
  const photos = isPhotos(folderId, a);   // a patient photos folder: its photos are read separately (clinical access only)
  return {
    ok: true,
    folder: { id: folderId, name: folder.name, photos },
    path: pathTo(folderId, a).map((p) => ({ ...p, photos: isPhotos(p.id, a) })),
    folders: [...a.folders.values()].filter((f) => !f.trashed && f.parentId === folderId).sort(byName).map((f) => tileFolder(f, a)),
    // Grouped pictures: only the one on the front shows
    images: photos ? [] : [...a.images.values()].filter((m) => !m.trashed && m.folderId === folderId && leadIdOf(m.id, a) === m.id)
      .sort(byName).map((m) => withStack(m, sm)),
    next: null,
  };
}

/* ---------- Folder listings: show the last one instantly, then refresh ---------- */

const listCache = new Map(); // folderId ("" = the top folder) -> listing

export function cachedList(folderId) {
  return listCache.get(folderId || "") || null;
}
export function rememberList(listing) {
  if (!listing || !listing.folder) return;
  listCache.set(listing.folder.id || "", listing);
}

export async function bankList(folderId = "") {
  const r = listingFor(folderId || "", await loadAll(true));
  rememberList(r);
  return r;
}

// Names and tags. tag: only pictures with that tag (any folder). A match on any version shows its group.
// unused: only groups where no version is used anywhere.
export async function bankSearch(q, tag = "", { unused = false } = {}) {
  const s = String(q || "").trim().toLowerCase();
  const tg = String(tag || "").trim().toLowerCase();
  const a = await loadAll();
  if (s.length < 2 && !tg && !unused) return { ok: true, folders: [], images: [] };
  const used = unused ? (await bankUsageMap()).map : null;
  const hasTag = (m) => !tg || m.tags.some((t) => t.toLowerCase() === tg);
  const textOk = (m) => s.length < 2 || m.name.toLowerCase().includes(s) || m.tags.some((t) => t.toLowerCase().includes(s));
  const sm = stackMap(a);
  const seen = new Set();
  const images = [];
  for (const m of a.images.values()) {
    if (m.trashed || !folderAlive(m.folderId, a) || !hasTag(m) || !textOk(m)) continue;
    const lead = leadIdOf(m.id, a);
    if (seen.has(lead)) continue;
    seen.add(lead);
    if (used && [lead, ...(sm.get(lead) || []).map((x) => x.id)].some((id) => used.has(id))) continue;
    images.push(withStack(a.images.get(lead), sm));
  }
  return {
    ok: true,
    folders: tg || unused || s.length < 2 ? [] : [...a.folders.values()]
      .filter((f) => folderAlive(f.id, a) && f.name.toLowerCase().includes(s)).sort(byName).map((f) => tileFolder(f, a)),
    images: images.sort(byName),
  };
}

export async function bankStats() {
  const a = await loadAll(true);
  const imgs = [...a.images.values()].filter((m) => !m.trashed);
  return { count: imgs.length, fromDrive: imgs.filter((m) => m.driveId).length };
}

/* ---------- Tags, the folder tree, and who can change things ---------- */

const cleanTag = (s) => String(s || "").replace(/[\r\n\t,#]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 30);

// Tidy, no repeats (ignoring capitals), at most 20
export function normTags(list) {
  const seen = new Set();
  const out = [];
  for (const t of list || []) {
    const c = cleanTag(t);
    const k = c.toLowerCase();
    if (c && !seen.has(k)) { seen.add(k); out.push(c); }
  }
  return out.slice(0, 20);
}

// Every tag in use, most used first: [{ tag, n }]
export async function bankAllTags() {
  const a = await loadAll();
  const n = new Map();
  for (const m of a.images.values()) {
    if (m.trashed || !folderAlive(m.folderId, a)) continue;
    for (const t of m.tags) {
      const k = t.toLowerCase();
      const e = n.get(k) || { tag: t, n: 0 };
      e.n++;
      n.set(k, e);
    }
  }
  return [...n.values()].sort((x, y) => y.n - x.n || x.tag.localeCompare(y.tag, "en-AU"));
}

// Every folder in tree order, for "Move to…": [{ id, name, parentId, depth }]
export async function bankFolders() {
  const a = await loadAll();
  const kids = new Map();
  for (const f of a.folders.values()) {
    if (f.trashed) continue;
    const k = f.parentId || "";
    if (!kids.has(k)) kids.set(k, []);
    kids.get(k).push(f);
  }
  const out = [];
  const walk = (pid, depth) => {
    if (depth > 30) return;
    (kids.get(pid) || []).sort(byName).forEach((f) => {
      out.push({ id: f.id, name: f.name, parentId: f.parentId || "", depth, photos: isPhotos(f.id, a) });
      walk(f.id, depth + 1);
    });
  };
  walk("", 0);
  return out;
}

// Admins and staff with Build forms (the same as the Firestore rules)
export async function bankCanEdit() {
  const u = auth.currentUser;
  if (!u) return false;
  try {
    const c = (await u.getIdTokenResult()).claims;
    return /^admin$/i.test(String(c.staffRole || "")) || (Array.isArray(c.perms) && c.perms.includes("forms.build"));
  } catch { return false; }
}

/* ---------- Folders and names ---------- */

export async function bankMkdir(parentId, name, { driveId = "" } = {}) {
  const clean = cleanName(name, 80);
  if (!clean) throw fail("BAD_NAME");
  const me = await who();
  const ref = doc(collection(db, FOLDERS));
  await setDoc(ref, {
    name: clean, parentId: parentId || "", trashed: false, driveId,
    createdAt: serverTimestamp(), createdBy: me.name, createdByUid: me.uid,
    updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid,
  });
  const folder = { kind: "folder", id: ref.id, name: clean, parentId: parentId || "", driveId, trashed: false };
  if (all) all.folders.set(ref.id, folder);
  listCache.clear();
  return { ok: true, folder: pubFolder(folder) };
}

export async function bankRename(id, kind, name) {
  let clean = cleanName(name, kind === "folder" ? 80 : 120);
  if (!clean) throw fail("BAD_NAME");
  const a = await loadAll();
  const item = kind === "folder" ? a.folders.get(id) : a.images.get(id);
  if (!item) throw fail("NOT_FOUND");
  if (kind !== "folder") {
    const ext = (item.name.match(/\.[A-Za-z0-9]{2,5}$/) || [""])[0];
    if (ext && !/\.[A-Za-z0-9]{2,5}$/.test(clean)) clean += ext; // keep the file type
  }
  const me = await who();
  await updateDoc(doc(db, kind === "folder" ? FOLDERS : IMAGES, id), {
    name: clean, updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid,
  });
  item.name = clean;
  item.updated = Date.now();
  listCache.clear();
  return { ok: true, name: clean };
}

// Hidden from the bank; forms and emails already using it keep working
export async function bankTrash(id, kind) {
  const a = await loadAll();
  const item = kind === "folder" ? a.folders.get(id) : a.images.get(id);
  if (!item) throw fail("NOT_FOUND");
  const me = await who();
  await updateDoc(doc(db, kind === "folder" ? FOLDERS : IMAGES, id), {
    trashed: true, updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid,
  });
  item.trashed = true;
  listCache.clear();
  return { ok: true };
}

// Moves pictures (kind "image") or folders (kind "folder") into another folder ("" = the top)
export async function bankMove(ids, kind, toId = "") {
  toId = toId || "";
  const a = await loadAll();
  if (toId && !folderAlive(toId, a)) throw fail("NOT_FOUND");
  const toPhotos = isPhotos(toId, a);
  if (kind === "image" && toPhotos) throw fail("PHOTO_FOLDER");   // patient photos folders hold patient photos only
  const map = kind === "folder" ? a.folders : a.images;
  let items = [...new Set(ids)].map((id) => map.get(id)).filter(Boolean);
  if (!items.length) throw fail("NOT_FOUND");
  if (kind === "image") {
    // A grouped picture moves with all its versions
    const sm = stackMap(a);
    items = [...new Set(items.flatMap((x) => [x, ...(sm.get(x.id) || [])]))];
  }
  if (kind === "folder") {
    // Not into itself, or into a folder inside it
    for (let id = toId, g = 0; id && g++ < 40; id = (a.folders.get(id) || {}).parentId || "") {
      if (items.some((f) => f.id === id)) throw fail("BAD_MOVE");
    }
    // A folder can't move into or out of a patient photos folder (one set as a patient photos folder itself can go anywhere)
    if (items.some((f) => (f.kind === "photos" || toPhotos) !== isPhotos(f.id, a))) throw fail("PHOTO_FOLDER");
  }
  const field = kind === "folder" ? "parentId" : "folderId";
  const toName = toId ? a.folders.get(toId).name : TOP.name;
  const todo = items.filter((x) => (x[field] || "") !== toId);
  if (!todo.length) return { ok: true, moved: 0, toName };
  const me = await who();
  for (let i = 0; i < todo.length; i += 400) {
    const b = writeBatch(db);
    todo.slice(i, i + 400).forEach((x) => b.update(doc(db, kind === "folder" ? FOLDERS : IMAGES, x.id), {
      [field]: toId, updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid,
    }));
    await b.commit();
  }
  todo.forEach((x) => { x[field] = toId; });
  listCache.clear();
  return { ok: true, moved: todo.length, toName };
}

// Makes a folder a patient photos folder (on), or an ordinary one again. Only when nothing in it would be hidden:
// no Image Bank pictures to turn it on, no patient photos to turn it off.
export async function bankSetFolderKind(id, on) {
  const a = await loadAll(true);
  const f = a.folders.get(id);
  if (!f || f.trashed) throw fail("NOT_FOUND");
  const inside = new Set([id]);   // the folder and every folder within it
  for (let grew = true, g = 0; grew && g++ < 40;) {
    grew = false;
    a.folders.forEach((x) => { if (!x.trashed && !inside.has(x.id) && inside.has(x.parentId)) { inside.add(x.id); grew = true; } });
  }
  if (on && [...a.images.values()].some((m) => !m.trashed && inside.has(m.folderId))) throw fail("FOLDER_HAS_PICTURES");
  if (!on && (await photosCountIn([...inside]))) throw fail("FOLDER_HAS_PHOTOS");
  const me = await who();
  await updateDoc(doc(db, FOLDERS, id), { kind: on ? "photos" : "", updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid });
  if (on) f.kind = "photos"; else f.kind = "folder";
  listCache.clear();
  return { ok: true };
}

// Saves group changes ({ item, data }) in batches of 400
async function saveStack(changes) {
  changes = changes.filter((c) => c.item);
  if (!changes.length) return;
  const me = await who();
  for (let i = 0; i < changes.length; i += 400) {
    const b = writeBatch(db);
    changes.slice(i, i + 400).forEach((c) => b.update(doc(db, IMAGES, c.item.id), {
      ...c.data, updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid,
    }));
    await b.commit();
  }
  changes.forEach((c) => Object.assign(c.item, c.data));
  listCache.clear();
}

// Every version in a picture's group: the front picture first, then the rest by name
export async function bankStack(id) {
  const a = await loadAll();
  const lead = leadIdOf(id, a);
  const l = a.images.get(lead);
  if (!l || l.trashed) throw fail("NOT_FOUND");
  return [l, ...(stackMap(a).get(lead) || []).sort(byName)].map((m) => ({ ...m }));
}

// Groups pictures as versions of frontId. Pictures already in a group bring their whole group.
// Every version moves into the front picture's folder.
export async function bankGroup(frontId, ids) {
  const a = await loadAll();
  const front = a.images.get(frontId);
  if (!front || front.trashed) throw fail("NOT_FOUND");
  const sm = stackMap(a);
  const all = new Set();
  [frontId, ...ids].forEach((id) => {
    if (!a.images.has(id)) return;
    const lead = leadIdOf(id, a);
    [id, lead, ...(sm.get(lead) || []).map((x) => x.id)].forEach((x) => all.add(x));
  });
  const changes = [];
  all.forEach((id) => {
    const x = a.images.get(id);
    if (!x || x.trashed) return;
    const data = id === frontId ? { stackOf: "" } : { stackOf: frontId, folderId: front.folderId || "" };
    if (Object.keys(data).some((k) => (x[k] || "") !== data[k])) changes.push({ item: x, data });
  });
  await saveStack(changes);
  return { ok: true, count: all.size };
}

// Takes a picture out of its group. If it was on the front, the next version (by name) takes its place.
export async function bankUngroup(id) {
  const a = await loadAll();
  const lead = leadIdOf(id, a);
  const rest = (stackMap(a).get(lead) || []).sort(byName);
  if (!rest.length) return { ok: true };
  const changes = [];
  if (id === lead) {
    const [next, ...others] = rest;
    changes.push({ item: next, data: { stackOf: "" } });
    others.forEach((x) => changes.push({ item: x, data: { stackOf: next.id } }));
  } else {
    changes.push({ item: a.images.get(id), data: { stackOf: "" } });
  }
  await saveStack(changes);
  return { ok: true };
}

// Puts a version on the front of its group
export async function bankSetCover(id) {
  const a = await loadAll();
  const lead = leadIdOf(id, a);
  if (lead === id) return { ok: true };
  const changes = [{ item: a.images.get(id), data: { stackOf: "" } }];
  [a.images.get(lead), ...(stackMap(a).get(lead) || [])].forEach((x) => {
    if (x && x.id !== id) changes.push({ item: x, data: { stackOf: id } });
  });
  await saveStack(changes);
  return { ok: true };
}

// New tags for pictures: [{ id, tags }]. Only the ones that changed are saved.
export async function bankSetTags(changes) {
  const a = await loadAll();
  const todo = changes
    .map((c) => ({ item: a.images.get(c.id), tags: normTags(c.tags) }))
    .filter((c) => c.item && c.tags.join("\n") !== c.item.tags.join("\n"));
  if (!todo.length) return { ok: true, changed: 0 };
  const me = await who();
  for (let i = 0; i < todo.length; i += 400) {
    const b = writeBatch(db);
    todo.slice(i, i + 400).forEach((c) => b.update(doc(db, IMAGES, c.item.id), {
      tags: c.tags, updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid,
    }));
    await b.commit();
  }
  todo.forEach((c) => { c.item.tags = c.tags; });
  listCache.clear();
  return { ok: true, changed: todo.length };
}

/* ---------- Remembered on this computer (IndexedDB) ---------- */

const DB_NAME = "dermedica-image-bank";
const STORE = "thumbs";
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      if (!("indexedDB" in window)) { resolve(null); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
      setTimeout(() => resolve(null), 3000);   // iPads: the store sometimes never answers
    });
  }
  return dbPromise;
}
async function idbGet(key) {
  const d = await openDb();
  if (!d) return null;
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 1500);   // a stuck store never holds up a picture
    try {
      const r = d.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => { clearTimeout(t); resolve(r.result || null); };
      r.onerror = () => { clearTimeout(t); resolve(null); };
    } catch { clearTimeout(t); resolve(null); }
  });
}
async function idbPut(key, value) {
  const d = await openDb();
  if (!d) return;
  try { d.transaction(STORE, "readwrite").objectStore(STORE).put(value, key); } catch { /* not essential */ }
}

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/* ---------- Thumbnails ---------- */

const thumbCache = new Map(); // "id:updated" -> Promise<data URL>

export function thumbFor(item) {
  const key = `${item.id}:${item.updated || 0}`;
  if (!thumbCache.has(key)) {
    const job = (async () => {
      const saved = await idbGet(key);
      if (saved) return saved;
      const meta = (all && all.images.get(item.id)) || item;
      // The small copy first; if that's missing, the full picture
      let blob = null;
      let lastErr = null;
      for (const path of [meta.thumbPath, meta.fullPath].filter(Boolean)) {
        try { blob = await getBlob(sref(storage, path)); break; }
        catch (err) { lastErr = err; console.warn(`Image Bank: couldn't load ${path}:`, (err && err.code) || err); }
      }
      if (!blob) {
        // Older Google Drive picture (not moved yet)
        if (!meta.fullPath) return bankImage(item.id);
        throw lastErr || new Error("Thumbnail unavailable");
      }
      const url = await blobToDataUrl(blob);
      idbPut(key, url);
      return url;
    })();
    thumbCache.set(key, job);
    job.catch(() => thumbCache.delete(key));
  }
  return thumbCache.get(key);
}
/* ---------- Full-size pictures (by new ID or an older Google Drive ID) ---------- */

// Waits until the login has been restored (a form opened in a new tab can start before Firebase has signed back in)
async function authReady() {
  try { if (auth.authStateReady) await auth.authStateReady(); } catch { /* carry on */ }
}

// A picture from Storage as a data URL. If the usual way fails (a login being refreshed, a busy moment),
// its download link is tried instead, which doesn't depend on the login token.
async function storageDataUrl(path) {
  await authReady();
  try {
    return await blobToDataUrl(await getBlob(sref(storage, path)));
  } catch (err) {
    if (/object-not-found/.test(String(err && err.code))) throw err;   // really gone: no point trying again
    console.warn(`Image Bank: ${path} didn't load (${(err && err.code) || err}). Trying its download link.`);
    const url = await getDownloadURL(sref(storage, path));
    const res = await fetch(url);
    if (!res.ok) throw Object.assign(new Error(`Download failed (${res.status})`), { code: `http-${res.status}` });
    return blobToDataUrl(await res.blob());
  }
}

async function findMeta(id) {
  if (all) {
    const hit = all.images.get(id) || [...all.images.values()].find((m) => m.driveId === id);
    if (hit) return hit;
  }
  const snap = await getDoc(doc(db, IMAGES, id));
  if (snap.exists()) return toImage(snap);
  const q = await getDocs(query(collection(db, IMAGES), where("driveId", "==", id), limit(1)));
  return q.empty ? null : toImage(q.docs[0]);
}

const imageCache = new Map(); // id -> Promise<data URL>
export function bankImage(id) {
  if (!imageCache.has(id)) {
    const job = (async () => {
      await authReady();
      const meta = await findMeta(id);   // a failed lookup is retried, not sent to Google Drive
      if (meta && meta.fullPath) {
        const key = `full:${meta.id}:${meta.fullPath}`; // a replaced picture has a new path, so the old one is never shown
        const saved = await idbGet(key);
        if (saved) return saved;
        const url = await storageDataUrl(meta.fullPath);
        idbPut(key, url);
        return url;
      }
      // Not moved yet: still in Google Drive
      const r = await driveApi("get", { fileId: (meta && meta.driveId) || id });
      return `data:${r.mime};base64,${r.data}`;
    })();
    imageCache.set(id, job);
    job.catch(() => imageCache.delete(id));
  }
  return imageCache.get(id);
}

// A picture that really has been deleted, rather than one that didn't load this time
export const bankGone = (e) => /not.?found|missing|no such|deleted|404/i.test(String((e && (e.code || e.message)) || e || ""));

// The picture, tried five times over about 15 seconds: a weak connection, a busy moment or a login being
// refreshed shouldn't stop staff using it. Offline: it waits (up to 20 seconds) for the connection to come back.
const waitOnline = () => (navigator.onLine ? Promise.resolve() : new Promise((r) => {
  const t = setTimeout(r, 20000);
  window.addEventListener("online", () => { clearTimeout(t); r(); }, { once: true });
}));
export async function bankImageTry(id, tries = 5) {
  const waits = [1000, 2000, 4000, 8000];
  let last;
  for (let i = 0; i < tries; i++) {
    await waitOnline();
    try { return await bankImage(id); } catch (e) {
      last = e;
      if (bankGone(e)) break;
      if (i < tries - 1) await new Promise((r) => setTimeout(r, waits[Math.min(i, waits.length - 1)]));
    }
  }
  throw last;
}

// A short reason for a picture that didn't load, shown small so a screenshot says what went wrong
export const bankErrCode = (e) => String((e && (e.code || e.message)) || "").replace(/\s+/g, " ").trim().slice(0, 60);

// What to show when it still won't load. retry: a Try again button (data-bank-retry)
export function bankFailHtml(err, retry = false) {
  if (bankGone(err)) return '<span class="fe-img-missing">This picture is missing from the Image Bank. Ask an Admin to choose it again in Form Builder.</span>';
  const why = bankErrCode(err);
  return `<span class="fe-img-missing" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">The picture didn't load.${
    why ? ` <small class="muted">(${escAttr(why)})</small>` : ""}${
    retry ? ' <button type="button" class="lh-btn" data-bank-retry>Try again</button>' : " Reload the page to try again."}</span>`;
}

/* ---------- Uploading ---------- */

const OK_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const EXT = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif" };
const MAX_SIDE = 2400;
const MAX_BYTES = 8 * 1024 * 1024;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That image couldn't be opened.")); };
    img.src = url;
  });
}
const toBlob = (canvas, type, q) => new Promise((r) => canvas.toBlob(r, type, q));

// A small copy for the grid (keeps transparency)
async function makeThumb(img) {
  const s = Math.min(1, 400 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.naturalWidth * s));
  c.height = Math.max(1, Math.round(img.naturalHeight * s));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  let b = await toBlob(c, "image/webp", 0.82);
  if (!b || b.type !== "image/webp") b = await toBlob(c, "image/png");
  return b;
}

// Shrinks big photos (longest side 2400 px). GIFs are kept as they are.
async function prepareImage(file) {
  if (!OK_TYPES.includes(file.type)) throw fail("BAD_TYPE");
  if (file.size > 25 * 1024 * 1024) throw new Error("That image is over 25 MB.");
  const img = await loadImage(file);
  let width = img.naturalWidth || 1;
  let height = img.naturalHeight || 1;
  let blob = file;
  let mime = file.type;
  if (file.type !== "image/gif") {
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    if (scale < 1 || file.size > 3 * 1024 * 1024) {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(width * scale));
      c.height = Math.max(1, Math.round(height * scale));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const outMime = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
      const out = await toBlob(c, outMime, 0.88);
      if (out && out.size < file.size) { blob = out; mime = outMime; width = c.width; height = c.height; }
    }
  }
  if (blob.size > MAX_BYTES) throw fail("TOO_LARGE");
  const base = cleanName(file.name.replace(/\.[^.]+$/, ""), 110) || "Image";
  return { blob, mime, name: base + EXT[mime], width, height, thumb: await makeThumb(img) };
}

export async function bankUpload(parentId, file, { driveId = "", tags = [], stackOf = "" } = {}) {
  if (parentId && isPhotos(parentId, await loadAll())) throw fail("PHOTO_FOLDER");
  const p = await prepareImage(file);
  const me = await who();
  const tagList = normTags(tags);
  const ref = doc(collection(db, IMAGES));
  const fullPath = `${IMAGES}/${ref.id}/full`;
  const thumbPath = `${IMAGES}/${ref.id}/thumb`;
  const meta = { cacheControl: "private, max-age=31536000" };
  await uploadBytes(sref(storage, fullPath), p.blob, { ...meta, contentType: p.mime });
  await uploadBytes(sref(storage, thumbPath), p.thumb, { ...meta, contentType: p.thumb.type || "image/png" });
  await setDoc(ref, {
    name: p.name, folderId: parentId || "", size: p.blob.size, mime: p.mime, width: p.width, height: p.height,
    fullPath, thumbPath, driveId, trashed: false, ...(tagList.length ? { tags: tagList } : {}), ...(stackOf ? { stackOf } : {}),
    createdAt: serverTimestamp(), createdBy: me.name, createdByUid: me.uid,
    updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid,
  });
  const image = {
    kind: "image", id: ref.id, name: p.name, folderId: parentId || "", mime: p.mime, size: p.blob.size,
    width: p.width, height: p.height, fullPath, thumbPath, driveId, trashed: false, updated: Date.now(), tags: tagList,
    stackOf: stackOf || "",
    createdBy: me.name, created: Date.now(), updatedBy: me.name, replaced: 0,
  };
  if (all) all.images.set(ref.id, image);
  listCache.clear();
  return { ok: true, image };
}

// A new picture in place of an old one: the same id (so every form and email using it shows the new one), new files.
// The old files stay in Storage, listed in versions.
export async function bankReplace(id, file) {
  const a = await loadAll();
  const item = a.images.get(id) || (await findMeta(id));
  if (!item || !item.fullPath) throw fail("NOT_FOUND");
  const p = await prepareImage(file);
  const me = await who();
  const stamp = Date.now();
  const fullPath = `${IMAGES}/${id}/full-${stamp}`;
  const thumbPath = `${IMAGES}/${id}/thumb-${stamp}`;
  const meta = { cacheControl: "private, max-age=31536000" };
  await uploadBytes(sref(storage, fullPath), p.blob, { ...meta, contentType: p.mime });
  await uploadBytes(sref(storage, thumbPath), p.thumb, { ...meta, contentType: p.thumb.type || "image/png" });
  const snap = await getDoc(doc(db, IMAGES, id));
  const old = snap.exists() ? snap.data() : {};
  const versions = [...(Array.isArray(old.versions) ? old.versions : []), {
    fullPath: old.fullPath || item.fullPath, thumbPath: old.thumbPath || item.thumbPath, mime: old.mime || item.mime,
    width: old.width || 0, height: old.height || 0, replacedAt: new Date().toISOString(), replacedBy: me.name,
  }].slice(-20);
  const name = item.name.replace(/\.[A-Za-z0-9]{2,5}$/, "") + EXT[p.mime];
  const changes = { name, fullPath, thumbPath, size: p.blob.size, mime: p.mime, width: p.width, height: p.height };
  await updateDoc(doc(db, IMAGES, id), { ...changes, versions, updatedAt: serverTimestamp(), updatedBy: me.name, updatedByUid: me.uid });
  Object.assign(item, changes, { updated: Date.now() });
  imageCache.delete(id);
  if (item.driveId) imageCache.delete(item.driveId);
  listCache.clear();
  return { ok: true, image: { ...changes, updated: item.updated } };
}

// Image Bank → Ask AI (Apps Script, ImageBankAi.gs). Resolves with { image: { mime, data } or null, text }.
export async function bankAskAi({ prompt, mime, data, name }) {
  const r = await callApi({ action: "imageAi", prompt, mime, data, name });
  if (!r) throw new Error("No answer from the server. Try again.");
  if (r.ok === false) throw fail(r.error || "SERVER_ERROR");
  if (r.problem) throw new Error(r.problem);
  return { image: r.image && r.image.data ? r.image : null, text: String(r.text || "") };
}

/* ---------- Moving the Google Drive Image Bank across ---------- */

function b64ToBlob(b64, mime) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

// Copies folders and pictures not moved yet. Safe to run again. Nothing is deleted from Drive.
export async function migrateFromDrive(onProgress = () => {}) {
  const a = await loadAll(true);
  const moved = new Set([...a.images.values()].map((m) => m.driveId).filter(Boolean));
  const folderMap = new Map([...a.folders.values()].filter((f) => f.driveId && !f.trashed).map((f) => [f.driveId, f.id]));
  const todo = [];
  let folders = 0;

  onProgress({ stage: "scan" });
  async function walk(driveFolderId, parentId) {
    let offset = 0;
    let first = true;
    while (offset !== null && offset !== undefined) {
      const r = await driveApi("list", { folderId: driveFolderId, offset });
      if (first) {
        for (const f of r.folders || []) {
          let fid = folderMap.get(f.id);
          if (!fid) {
            fid = (await bankMkdir(parentId, f.name, { driveId: f.id })).folder.id;
            folderMap.set(f.id, fid);
            folders++;
          }
          await walk(f.id, fid);
        }
        first = false;
      }
      (r.images || []).forEach((m) => { if (!moved.has(m.id)) todo.push({ id: m.id, name: m.name, parentId }); });
      offset = r.next;
    }
  }
  await walk("", "");

  const total = todo.length;
  let done = 0;
  let failed = 0;
  onProgress({ stage: "copy", done, total, failed });
  const worker = async () => {
    while (todo.length) {
      const m = todo.shift();
      try {
        const r = await driveApi("get", { fileId: m.id });
        await bankUpload(m.parentId, new File([b64ToBlob(r.data, r.mime)], m.name, { type: r.mime }), { driveId: m.id });
      } catch (err) {
        console.warn(`Couldn't move "${m.name}":`, err);
        failed++;
      }
      done++;
      onProgress({ stage: "copy", done, total, failed });
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  await loadAll(true);
  return { moved: done - failed, failed, folders };
}

/* ---------- Messages ---------- */

export function bankError(err) {
  const code = err && err.code;
  switch (code) {
    case "UNAUTHORIZED": return "Your session has expired. Log out and back in, then try again.";
    case "FORBIDDEN":
    case "permission-denied":
    case "storage/unauthorized":
      return "Only Admins and staff with Build forms can change the Image Bank. If you should have access, check the Firestore and Storage rules have been published.";
    case "BAD_MOVE": return "A folder can't go inside itself, or inside a folder within it.";
    case "PHOTO_FOLDER": return "Patient photos folders hold patient photos only, and patient photos stay in them. Choose another folder.";
    case "FOLDER_HAS_PICTURES": return "This folder has Image Bank pictures in it. Move them to another folder first.";
    case "FOLDER_HAS_PHOTOS": return "This folder still has patient photos in it. Move or delete them first.";
    case "NOT_FOUND":
    case "storage/object-not-found":
      return "That item couldn't be found. It may have been deleted.";
    case "BAD_TYPE": return "Only PNG, JPG, WebP or GIF images can be uploaded.";
    case "TOO_LARGE": return "That image is too large (8 MB maximum).";
    case "BAD_NAME": return "Enter a name.";
    case "storage/retry-limit-exceeded":
    case "unavailable":
      return "The connection dropped. Check your internet and try again.";
    case "NO_IMAGE_BANK": return "The Google Drive Image Bank isn't set up, so there's nothing to move.";
    case "INVALID_PIN": return "The server hasn't been updated yet. In Apps Script, deploy a new version.";
    case "SERVER_ERROR": return "Something went wrong in Apps Script. Check Apps Script → Executions for details.";
    default:
      return err && err.message && !code ? err.message
        : `Something went wrong${code ? ` (${code})` : ""}. Check your connection and try again.`;
  }
}

/* ---------- Pictures on forms ---------- */

const escAttr = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Fills in every [data-bank-img] placeholder inside an element with its Image Bank picture
export function hydrateBankImages(root) {
  if (!root) return;
  root.querySelectorAll("[data-bank-img]:not([data-ready])").forEach((el) => {
    el.setAttribute("data-ready", "1");
    const start = () => bankImageTry(el.dataset.bankImg)
      .then((src) => {
        if (el.isConnected) el.innerHTML = `<img src="${escAttr(src)}" alt="${escAttr(el.dataset.alt || "")}" />`;
      })
      .catch((err) => {
        if (!el.isConnected) return;
        console.warn("Picture not loaded:", el.dataset.bankImg, err);
        el.innerHTML = bankFailHtml(err, true);
        const b = el.querySelector("[data-bank-retry]");
        if (b) b.addEventListener("click", () => { el.innerHTML = ""; start(); }, { once: true });
      });
    start();
  });
}


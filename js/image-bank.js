// The Image Bank: browse, upload, organise and choose images.
// Used as its own page (#/image-bank) and as the picker for the Image field.
// Admins and staff with Build forms can upload, rename, move (drag and drop, or the ⋯ menu), tag and delete.
import {
  bankList, cachedList, rememberList, bankSearch, bankMkdir, bankRename, bankTrash,
  bankUpload, bankImage, bankError, thumbFor, bankStats, migrateFromDrive,
  bankMove, bankSetTags, bankAllTags, bankFolders, bankCanEdit, normTags, bankReplace, bankAskAi,
  bankStack, bankGroup, bankUngroup, bankSetCover, bankUsage, bankFolderPath, bankUsageMap, bankGroupUsage, bankSetFolderKind,
} from "./image-bank-api.js";
import { photosInFolder, photoThumb, photoUpload, photoMove, canSeePhotos, photoError } from "./patient-photos-api.js";
import { photoDetailsDialog, openPhoto, photoWhen, photoTitle, baTags, baClass, shownBa } from "./patient-photos.js";
import { openMaskEditor } from "./patient-photo-mask.js";
import { composeBeforeAfter } from "./patient-photo-compose.js";
import { listFormTemplates } from "./form-templates.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  folder: ic('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'),
  image: ic('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>'),
  search: ic('<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>'),
  newFolder: ic('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/>'),
  upload: ic('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>'),
  pencil: ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  trash: ic('<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>'),
  chev: ic('<polyline points="9 18 15 12 9 6"/>'),
  dots: ic('<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>'),
  move: ic('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/><polyline points="12 11 15 14 12 17"/><line x1="8" y1="14" x2="15" y2="14"/>'),
  tag: ic('<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>'),
  check: ic('<polyline points="20 6 9 17 4 12"/>'),
  x: ic('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
  spark: ic('<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
  stack: ic('<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M4 16V6a2 2 0 0 1 2-2h10"/>'),
  info: ic('<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'),
  link: ic('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>'),
  unlink: ic('<path d="M18.84 12.25l1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M5.17 11.75l-1.71 1.71a5 5 0 0 0 7.07 7.07l1.71-1.71"/><line x1="8" y1="2" x2="8" y2="5"/><line x1="2" y1="8" x2="5" y2="8"/><line x1="16" y1="19" x2="16" y2="22"/><line x1="19" y1="16" x2="22" y2="16"/>'),
  gridLg: ic('<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/>'),
  gridMd: ic('<rect x="3" y="3" width="5" height="5" rx="1"/><rect x="9.5" y="3" width="5" height="5" rx="1"/><rect x="16" y="3" width="5" height="5" rx="1"/><rect x="3" y="9.5" width="5" height="5" rx="1"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/><rect x="16" y="9.5" width="5" height="5" rx="1"/><rect x="3" y="16" width="5" height="5" rx="1"/><rect x="9.5" y="16" width="5" height="5" rx="1"/><rect x="16" y="16" width="5" height="5" rx="1"/>'),
  gridSm: ic('<g stroke-width="2.6"><line x1="4" y1="4" x2="4.01" y2="4"/><line x1="9.3" y1="4" x2="9.31" y2="4"/><line x1="14.7" y1="4" x2="14.71" y2="4"/><line x1="20" y1="4" x2="20.01" y2="4"/><line x1="4" y1="9.3" x2="4.01" y2="9.3"/><line x1="9.3" y1="9.3" x2="9.31" y2="9.3"/><line x1="14.7" y1="9.3" x2="14.71" y2="9.3"/><line x1="20" y1="9.3" x2="20.01" y2="9.3"/><line x1="4" y1="14.7" x2="4.01" y2="14.7"/><line x1="9.3" y1="14.7" x2="9.31" y2="14.7"/><line x1="14.7" y1="14.7" x2="14.71" y2="14.7"/><line x1="20" y1="14.7" x2="20.01" y2="14.7"/><line x1="4" y1="20" x2="4.01" y2="20"/><line x1="9.3" y1="20" x2="9.31" y2="20"/><line x1="14.7" y1="20" x2="14.71" y2="20"/><line x1="20" y1="20" x2="20.01" y2="20"/></g>'),
  list: ic('<rect x="3" y="4" width="5" height="4" rx="1"/><rect x="3" y="10" width="5" height="4" rx="1"/><rect x="3" y="16" width="5" height="4" rx="1"/><line x1="11" y1="6" x2="21" y2="6"/><line x1="11" y1="12" x2="21" y2="12"/><line x1="11" y1="18" x2="21" y2="18"/>'),
};
I.camera = ic('<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>');
I.split = ic('<rect x="3" y="4" width="18" height="16" rx="2"/><line x1="12" y1="4" x2="12" y2="20"/>');
const byName = (a, b) => String(a.name).localeCompare(String(b.name), "en-AU", { numeric: true });
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const tagsOf = (m) => (Array.isArray(m.tags) ? m.tags : []);
// How pictures are shown: [key, icon, label]. Remembered on this computer.
const VIEWS = [["lg", I.gridLg, "Large pictures"], ["md", I.gridMd, "Medium pictures"], ["sm", I.gridSm, "Small pictures"], ["list", I.list, "List"]];
const VIEW_KEY = "ib-view";
const savedView = () => {
  try { const v = localStorage.getItem(VIEW_KEY); return VIEWS.some(([k]) => k === v) ? v : "md"; } catch { return "md"; }
};
// The line under a picture's name: [one, many], in this order
const USE_WORDS = {
  form: ["form", "forms"], block: ["form block", "form blocks"], task: ["task email", "task emails"],
  aftercare: ["aftercare", "aftercare"], ssp: ["Skin Script email", "Skin Script email"], mkt: ["marketing email", "marketing emails"],
};

// Ask AI: ideas staff can tap. "change" ideas are added to the request. "keep" ones are switched on or off,
// and go with every request until switched off: [key, chip label, what's sent to the AI].
const AI_IDEAS = {
  change: ["Remove the background", "Use a plain white background", "Make it a clean line drawing",
    "Make the lines bolder and clearer", "Make it brighter", "Remove any text", "Make it square", "Make it look more professional"],
  keep: [
    ["bg", "Keep the background", "Don't change the background"],
    ["colours", "Keep the colours", "Keep the same colours"],
    ["frame", "Keep the size and framing", "Keep the same size, framing and proportions"],
    ["face", "Keep the face and body the same", "Don't change the face, body shape or features"],
    ["style", "Keep the drawing style", "Keep the same drawing style"],
    ["notext", "Don't add text", "Don't add any text or labels"],
  ],
};

// Ask AI step 3: the button wording for each way of keeping the picture
const KEEP_LABEL = { version: "Save as a version", new: "Save as a separate picture", replace: "Replace the original" };

// A copy of a picture for the AI: longest side 1536 px. Photos stay JPEG; anything else becomes PNG (keeps transparency).
const forAi = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => {
    const s = Math.min(1, 1536 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round((img.naturalWidth || 1) * s));
    c.height = Math.max(1, Math.round((img.naturalHeight || 1) * s));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    const jpeg = /^data:image\/jpe?g/i.test(src);
    const url = c.toDataURL(jpeg ? "image/jpeg" : "image/png", 0.9);
    resolve({ mime: jpeg ? "image/jpeg" : "image/png", data: url.split(",")[1] });
  };
  img.onerror = () => reject(new Error("The picture couldn't be read."));
  img.src = src;
});

// The AI's picture as a file, ready to save
async function dataUrlFile(src, name) {
  const blob = await (await fetch(src)).blob();
  const type = blob.type || "image/png";
  return new File([blob], name.replace(/\.[A-Za-z0-9]{2,5}$/, "") + (type === "image/jpeg" ? ".jpg" : ".png"), { type });
}

function promptDialog({ title, label, value = "", confirm = "Save" }) {
  return new Promise((resolve) => {
    let out = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog fe-confirm";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${esc(title)}</h3></div>
        <label class="lh-field"><span class="lh-label">${esc(label)}</span>
          <input type="text" maxlength="120" value="${esc(value)}" />
        </label>
        <p class="lh-error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">${esc(confirm)}</button>
        </div>
      </form>`;
    const input = dlg.querySelector("input");
    const err = dlg.querySelector(".lh-error");
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) { err.textContent = "Enter a name."; err.hidden = false; return; }
      out = v;
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    dlg.showModal();
    input.focus();
    const dot = value.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : value.length); // select the name, not the extension
  });
}

// Choose a folder. Resolves with its id ("" = the top of the Image Bank), or null if cancelled.
function moveDialog({ title, tree, blocked = new Set(), current = null }) {
  return new Promise((resolve) => {
    let out = null;
    let pick = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-dlg";
    const row = (id, name, depth) => {
      const here = id === current;
      const off = here || blocked.has(id);
      return `<button type="button" class="ib-mv-row" data-to="${esc(id)}" data-name="${esc(name.toLowerCase())}"
        style="padding-left:${10 + depth * 18}px"${off ? " disabled" : ""}>${I.folder}<span>${esc(name)}</span>${here ? "<em>here now</em>" : ""}</button>`;
    };
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${esc(title)}</h3></div>
        ${tree.length > 8 ? `<label class="ib-search ib-mv-find">${I.search}<input type="search" placeholder="Find a folder" aria-label="Find a folder" /></label>` : ""}
        <div class="ib-mv-list">${row("", "Image Bank (top level)", 0)}${tree.map((f) => row(f.id, f.name, f.depth + 1)).join("")}</div>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary" disabled>Move here</button>
        </div>
      </form>`;
    const ok = dlg.querySelector('[type="submit"]');
    const list = dlg.querySelector(".ib-mv-list");
    list.addEventListener("click", (e) => {
      const b = e.target.closest("[data-to]");
      if (!b || b.disabled) return;
      list.querySelectorAll(".is-on").forEach((x) => x.classList.remove("is-on"));
      b.classList.add("is-on");
      pick = b.dataset.to;
      ok.disabled = false;
    });
    list.addEventListener("dblclick", (e) => {
      const b = e.target.closest("[data-to]");
      if (b && !b.disabled) { out = b.dataset.to; dlg.close(); }
    });
    const find = dlg.querySelector(".ib-mv-find input");
    if (find) {
      find.addEventListener("input", () => {
        const q = find.value.trim().toLowerCase();
        list.querySelectorAll(".ib-mv-row").forEach((b) => { b.hidden = !!q && !b.dataset.name.includes(q); });
      });
    }
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      if (pick === null) return;
      out = pick;
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    dlg.showModal();
    (find || list.querySelector(".ib-mv-row:not([disabled])"))?.focus();
  });
}

// Tags for one or more pictures. have: [{ tag, n }] (n: how many of them have it).
// Resolves with { add, remove } (remove: lower-case tags) or null if cancelled.
function tagDialog({ title, have, total, all }) {
  return new Promise((resolve) => {
    let out = null;
    const lc = (s) => s.toLowerCase();
    const added = [];
    const removed = new Set();
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-dlg";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>${esc(title)}</h3></div>
        <p class="muted ib-tg-help">Tags help staff find pictures when they search, e.g. <em>lips</em>, <em>consent diagram</em> or <em>face model</em>.${
          total > 1 ? " Changes apply to every selected picture." : ""}</p>
        <div class="ib-tg-box" data-role="chips"></div>
        <label class="lh-field"><span class="lh-label">Add a tag</span>
          <input type="text" maxlength="30" list="ib-tg-list" placeholder="Type a tag, then press Enter" />
        </label>
        <datalist id="ib-tg-list">${all.map((t) => `<option value="${esc(t.tag)}"></option>`).join("")}</datalist>
        <div class="ib-tg-sugg" data-role="sugg"></div>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Save tags</button>
        </div>
      </form>`;
    const input = dlg.querySelector("input");
    const chipsEl = dlg.querySelector('[data-role="chips"]');
    const suggEl = dlg.querySelector('[data-role="sugg"]');
    const onNow = () => new Set([...have.filter((h) => !removed.has(lc(h.tag))).map((h) => lc(h.tag)), ...added.map(lc)]);
    function draw() {
      const chips = have.map((h) => {
        const off = removed.has(lc(h.tag));
        const part = total > 1 && h.n < total ? ` <small>${h.n} of ${total}</small>` : "";
        return `<button type="button" class="ib-tg-chip${off ? " is-off" : ""}" data-tg="${esc(h.tag)}" title="${off ? "Put it back" : "Take it off"}">${
          esc(h.tag)}${part}${off ? "" : I.x}</button>`;
      }).concat(added.map((t) => `<button type="button" class="ib-tg-chip is-new" data-new="${esc(t)}" title="Take it off">${esc(t)}${I.x}</button>`));
      chipsEl.innerHTML = chips.length ? chips.join("") : '<span class="muted">No tags yet.</span>';
      const now = onNow();
      const sugg = all.filter((t) => !now.has(lc(t.tag))).slice(0, 12);
      suggEl.innerHTML = sugg.length ? `<span class="muted">Used before:</span> ${sugg.map((t) =>
        `<button type="button" class="ib-tg-sug" data-add="${esc(t.tag)}">+ ${esc(t.tag)}</button>`).join("")}` : "";
    }
    function addTag(raw) {
      const [t] = normTags([raw]);
      if (!t) return;
      const k = lc(t);
      if (removed.has(k)) removed.delete(k);
      const h = have.find((x) => lc(x.tag) === k);
      // New, or only on some of the selected pictures: add it to all of them
      if (!added.some((a) => lc(a) === k) && (!h || h.n < total)) added.push(h ? h.tag : t);
      draw();
    }
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(input.value); input.value = ""; }
    });
    dlg.addEventListener("click", (e) => {
      const c = e.target.closest("[data-tg]");
      if (c) { const k = lc(c.dataset.tg); if (removed.has(k)) removed.delete(k); else removed.add(k); draw(); return; }
      const n = e.target.closest("[data-new]");
      if (n) { const i = added.indexOf(n.dataset.new); if (i >= 0) added.splice(i, 1); draw(); return; }
      const s = e.target.closest("[data-add]");
      if (s) { addTag(s.dataset.add); input.focus(); }
    });
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      if (input.value.trim()) { addTag(input.value); input.value = ""; }   // a tag typed but not entered still counts
      out = { add: [...added], remove: [...removed] };
      dlg.close();
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    draw();
    dlg.showModal();
    input.focus();
  });
}

// Group pictures as versions of one picture. items: the pictures to choose from; ticked: ids already ticked;
// front: the one shown in the folder. Resolves with { front, ids } (ids includes front) or null if cancelled.
function groupDialog({ items, ticked, front }) {
  return new Promise((resolve) => {
    let out = null;
    const on = new Set(ticked);
    let fr = front;
    const rank = (x) => (x.id === fr ? 0 : on.has(x.id) ? 1 : 2);
    const list = [...items].sort((a, b) => rank(a) - rank(b) || byName(a, b));
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-dlg ib-grp-dlg";
    dlg.innerHTML = `
      <form class="lh-form" novalidate>
        <div class="lh-dialog-head"><h3>Group as versions</h3></div>
        <p class="muted ib-tg-help">Tick the pictures that are versions of the same thing. The folder then shows one picture
          with a version count, and clicking it shows every version. Choose which one shows on the <b>front</b>.</p>
        ${list.length > 8 ? `<label class="ib-search ib-mv-find">${I.search}<input type="search" placeholder="Find a picture" aria-label="Find a picture" /></label>` : ""}
        <div class="ib-grp-list">${list.map((x) => {
          const note = [x.stackN ? `${x.stackN + 1} versions already` : "", x.away ? "In another folder: it moves here" : ""].filter(Boolean).join(" · ");
          return `<div class="ib-grp-row" data-name="${esc(x.name.toLowerCase())}">
            <label class="ib-grp-pick"><input type="checkbox" data-g="${esc(x.id)}"${on.has(x.id) ? " checked" : ""} />
              <span class="ib-grp-th" data-gth="${esc(x.id)}">${I.image}</span>
              <span class="ib-grp-t"><b>${esc(x.name)}</b>${note ? `<small>${note}</small>` : ""}</span></label>
            <button type="button" class="ib-grp-front" data-front="${esc(x.id)}">Front</button></div>`;
        }).join("")}</div>
        <p class="ib-grp-sum" data-role="sum"></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary">Group</button>
        </div>
      </form>`;
    const box = dlg.querySelector(".ib-grp-list");
    const ok = dlg.querySelector('[type="submit"]');
    function update() {
      if (!on.has(fr)) fr = [...on][0] || "";
      box.querySelectorAll("[data-g]").forEach((c) => { c.checked = on.has(c.dataset.g); });
      box.querySelectorAll("[data-front]").forEach((b) => {
        const is = b.dataset.front === fr;
        b.setAttribute("aria-pressed", String(is));
        b.textContent = is ? "On the front" : "Front";
      });
      const f = list.find((x) => x.id === fr);
      dlg.querySelector('[data-role="sum"]').innerHTML = on.size < 2 ? "Tick at least 2 pictures."
        : `${plural(on.size, "picture")} ticked. <b>${esc(f ? f.name : "")}</b> shows on the front.`;
      ok.disabled = on.size < 2;
    }
    box.addEventListener("change", (e) => {
      const c = e.target.closest("[data-g]");
      if (!c) return;
      if (c.checked) on.add(c.dataset.g); else on.delete(c.dataset.g);
      update();
    });
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-front]");
      if (!b) return;
      fr = b.dataset.front;
      on.add(fr);
      update();
    });
    const find = dlg.querySelector(".ib-mv-find input");
    if (find) {
      find.addEventListener("input", () => {
        const q = find.value.trim().toLowerCase();
        box.querySelectorAll(".ib-grp-row").forEach((r) => { r.hidden = !!q && !r.dataset.name.includes(q); });
      });
    }
    // Thumbnails, only for rows on screen
    const loadTh = (el) => {
      const x = list.find((i) => i.id === el.dataset.gth);
      if (x) thumbFor(x).then((u) => { if (el.isConnected) el.innerHTML = `<img src="${esc(u)}" alt="" />`; }).catch(() => { /* keep the icon */ });
    };
    const io = "IntersectionObserver" in window ? new IntersectionObserver((es) => es.forEach((e) => {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      loadTh(e.target);
    }), { root: box, rootMargin: "120px" }) : null;
    box.querySelectorAll("[data-gth]").forEach((el) => (io ? io.observe(el) : loadTh(el)));
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    dlg.querySelector("form").addEventListener("submit", (e) => {
      e.preventDefault();
      if (on.size < 2 || !fr) return;
      out = { front: fr, ids: [...on] };
      dlg.close();
    });
    dlg.addEventListener("close", () => { if (io) io.disconnect(); dlg.remove(); resolve(out); });
    document.body.appendChild(dlg);
    update();
    dlg.showModal();
    (find || ok).focus();
  });
}

/* ===================== The bank itself ===================== */

// mode "manage": click an image to view it. mode "pick": click an image to choose it (onPick).
// canEdit: upload, folders, rename, move, tags and delete.
// showcase: opened from the Patient Photos page, where photos are shown to patients (no editing in the photo window)
function createBank(host, { mode = "manage", canEdit = false, onPick = null, start = "", showcase = false } = {}) {
  const picking = mode === "pick";
  const selectable = canEdit && !picking;   // ticking several pictures
  const dragOk = canEdit;
  const state = { folderId: "", path: [], folders: [], images: [], next: null, q: "", tag: "", unused: false, searching: false, sel: new Set(), tags: [], use: null,
    photos: false, pics: null, picsErr: null, pq: "", pf: { concern: new Set(), area: new Set(), treatment: new Set() }, pfOpen: "", pfFind: "" };   // photos: in a patient photos folder. pics: its photos (null = loading)
  let token = 0;
  let observer = null;
  let view = savedView();
  // Patient photos: only staff with clinical access see (and add) them
  const clinicalP = canSeePhotos();
  let clinical = false;
  clinicalP.then((v) => { clinical = v; });

  host.innerHTML = `
    <div class="ib is-v-${view}${picking ? " is-picking" : ""}${showcase ? " is-showcase" : ""}">
      <div class="ib-bar">
        <nav class="ib-crumbs" data-role="crumbs" aria-label="Folder"></nav>
        <div class="ib-actions">
          <div class="ib-views" role="group" aria-label="How to show pictures">${VIEWS.map(([k, icon, label]) =>
            `<button type="button" class="ib-view" data-view="${k}" aria-pressed="${k === view}" title="${label}">${icon}<span class="sr-only">${label}</span></button>`).join("")}</div>
          <label class="ib-search">${I.search}
            <input type="search" data-role="q" placeholder="Search names and tags" aria-label="Search images by name or tag" />
          </label>
          ${canEdit ? `
            <button type="button" class="ff-btn" data-act="mkdir">${I.newFolder}<span>New folder</span></button>
            <label class="ff-btn is-primary" data-role="upbtn">${I.upload}<span>Upload</span>
              <input type="file" data-role="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden />
            </label>` : ""}
        </div>
      </div>
      <div class="ib-tagrow" data-role="tagrow" hidden></div>
      <div class="ib-photobar" data-role="photobar" hidden></div>
      <div class="ib-selbar" data-role="selbar" hidden></div>
      <div class="ib-uploads" data-role="uploads"></div>
      <div class="ib-area" data-role="area">
        <div class="ib-grid" data-role="grid"></div>
        <div class="ib-more" data-role="more"></div>
        ${canEdit ? '<div class="ib-drop" data-role="drop">Drop images here to upload them</div>' : ""}
      </div>
      ${selectable ? '<p class="ib-hint muted">Drag pictures onto a folder (or a folder name at the top) to move them, or use the ⋯ menu. Tick several to move, tag or delete them together.</p>' : ""}
    </div>`;

  const $ = (s) => host.querySelector(s);
  const root = $(".ib");
  const grid = $('[data-role="grid"]');
  const crumbs = $('[data-role="crumbs"]');
  const more = $('[data-role="more"]');
  const qInput = $('[data-role="q"]');
  const tagRow = $('[data-role="tagrow"]');
  const selBar = $('[data-role="selbar"]');
  const photoBar = $('[data-role="photobar"]');

  /* ---------- Large, medium, small or a list ---------- */
  function setView(v) {
    if (v === view) return;
    closeMenu();
    root.classList.remove(`is-v-${view}`);
    view = v;
    root.classList.add(`is-v-${view}`);
    host.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* not essential */ }
    watchThumbs();   // more tiles may be on screen now
  }

  /* ---------- Drawing ---------- */
  const menuBtn = (kind, x) => canEdit ? `<button type="button" class="ib-menu-btn" data-menu="${esc(x.id)}" data-kind="${kind}"
    title="Options" aria-label="Options for ${esc(x.name)}" aria-haspopup="menu">${I.dots}</button>` : "";

  const folderTile = (f) => `
    <div class="ib-tile is-folder${f.inPhotos ? " is-photos" : ""}" data-tile="folder" data-id="${esc(f.id)}"${
      dragOk ? ` draggable="true" data-drop="${esc(f.id)}"` : ""}${f.inPhotos ? ' data-pf="1"' : ""}>
      <button type="button" class="ib-hit" data-open="${esc(f.id)}" title="${esc(f.name)}${f.inPhotos ? " · patient photos" : ""}">
        <span class="ib-thumb">${I.folder}${f.inPhotos ? `<span class="ib-fcam">${I.camera}</span>` : ""}</span><span class="ib-name">${esc(f.name)}</span>
      </button>${menuBtn("folder", f)}
    </div>`;

  const imageTile = (m) => {
    const on = state.sel.has(m.id);
    const tg = tagsOf(m);
    const n = (m.stackN || 0) + 1;   // versions in its group
    return `
    <div class="ib-tile is-image${on ? " is-sel" : ""}${n > 1 ? " is-stack" : ""}" data-tile="image" data-id="${esc(m.id)}"${dragOk ? ' draggable="true"' : ""}>
      <button type="button" class="ib-hit" data-img="${esc(m.id)}" title="${esc(m.name)}${n > 1 ? ` · ${n} versions` : ""}${tg.length ? " · " + esc(tg.join(", ")) : ""}">
        <span class="ib-thumbwrap">
          <span class="ib-thumb${m.localThumb ? " is-loaded" : ""}" data-thumb="${esc(m.id)}">${
            m.localThumb ? `<img src="${esc(m.localThumb)}" alt="" draggable="false" />` : I.image}</span>
          ${n > 1 ? `<span class="ib-stackn">${I.stack}${n}</span>` : ""}
        </span>
        <span class="ib-name">${esc(m.name)}</span>
      </button>
      <div class="ib-usewrap" data-use="${esc(m.id)}">${useHtml(m)}</div>
      ${tg.length ? `<div class="ib-tags">${tg.slice(0, 3).map((t) => `<span class="ib-tag">${esc(t)}</span>`).join("")}${
        tg.length > 3 ? `<span class="ib-tag is-more">+${tg.length - 3}</span>` : ""}</div>` : ""}
      ${selectable ? `<label class="ib-check" title="Select"><input type="checkbox" data-sel="${esc(m.id)}"${on ? " checked" : ""}
        aria-label="Select ${esc(m.name)}" />${I.check}</label>` : ""}
      ${menuBtn("image", m)}
    </div>`;
  };


  /* ---------- Where each picture is used (the line under its name) ---------- */
  // A grouped picture counts every version; a place using two versions counts once
  function useInfo(m) {
    if (!state.use) return null;
    const keys = new Set();
    [m.id, ...(m.stackIds || [])].forEach((id) => (state.use.map.get(id) || []).forEach((k) => keys.add(k)));
    const kinds = {};
    keys.forEach((k) => { const kind = k.slice(0, k.indexOf(":")); kinds[kind] = (kinds[kind] || 0) + 1; });
    return { n: keys.size, kinds };
  }
  function useHtml(m) {
    const u = useInfo(m);
    if (!u) return "";
    if (!u.n) return `<span class="ib-used is-none"><span>${state.use.complete ? "Not used" : "No uses found"}</span></span>`;
    const parts = Object.keys(USE_WORDS).filter((k) => u.kinds[k])
      .map((k) => `${u.kinds[k]} ${USE_WORDS[k][u.kinds[k] === 1 ? 0 : 1]}`);
    const text = parts.slice(0, 2).join(", ") + (parts.length > 2 ? ` +${parts.length - 2}` : "");
    if (picking) return `<span class="ib-used" title="Used in ${esc(parts.join(", "))}">${I.link}<span>${esc(text)}</span></span>`;
    return `<button type="button" class="ib-used" data-uses="${esc(m.id)}" aria-haspopup="dialog"
      title="Used in ${esc(parts.join(", "))}. Click to go there.">${I.link}<span>${esc(text)}</span></button>`;
  }
  let useTok = 0;
  function loadUse(force = false) {
    const t = ++useTok;
    bankUsageMap({ force })
      .then((u) => {
        if (t !== useTok || !host.isConnected) return;
        state.use = u;
        renderTags();   // the Not used chip and its count
        grid.querySelectorAll("[data-use]").forEach((el) => {
          const m = state.images.find((x) => x.id === el.dataset.use);
          if (m) el.innerHTML = useHtml(m);
        });
      })
      .catch((err) => console.warn("Image Bank: uses not checked:", err));
  }

  function renderCrumbs() {
    if (state.searching) {
      const what = [
        state.unused && (state.use && !state.use.complete ? "with no uses found" : "not used anywhere"),
        state.tag && `tagged “${esc(state.tag)}”`, state.q.length >= 2 && `matching “${esc(state.q)}”`,
      ].filter(Boolean).join(" and ");
      crumbs.innerHTML = `<span class="ib-crumb is-here">Pictures ${what}</span>
        <button type="button" class="ib-clear" data-act="clear">Clear</button>`;
      return;
    }
    crumbs.innerHTML = state.path.map((p, i) => i === state.path.length - 1
      ? `<span class="ib-crumb is-here" aria-current="page">${esc(p.name)}</span>`
      : `<button type="button" class="ib-crumb" data-open="${esc(p.id)}"${dragOk ? ` data-drop="${esc(p.id)}"` : ""}${
        p.photos ? ' data-pf="1"' : ""}>${esc(p.name)}</button>${I.chev}`).join("");
  }

  function renderTags() {
    // A patient photos folder: Concern, Area and Treatment as three drop-downs on one line, with what's on as pills
    if (state.photos && !state.searching) {
      const pics = Array.isArray(state.pics) ? state.pics : [];
      const groups = PF_GROUPS.map(([g, title]) => {
        const vals = new Map();   // lower case -> { label, n }
        pics.forEach((p) => PF[g](p).forEach((v) => { const k = pfKey(v); if (!vals.has(k)) vals.set(k, { label: v, n: 0 }); }));
        [...state.pf[g]].forEach((k) => { if (!vals.has(k)) state.pf[g].delete(k); });   // a value no photo has any more
        return { g, title, vals };
      });
      // How many photos each would show, with the other filters as they are
      groups.forEach(({ g, vals }) => pics.filter((p) => pfHit(p, g))
        .forEach((p) => new Set(PF[g](p).map(pfKey)).forEach((k) => { vals.get(k).n++; })));
      const rows = groups.filter((x) => x.vals.size);
      tagRow.hidden = !rows.length;
      if (!rows.length) { tagRow.innerHTML = ""; state.pfOpen = ""; return; }
      const shown = pics.filter((p) => pfHit(p)).length;
      const find = state.pfFind;
      const sorted = (vals) => [...vals].sort((a, b) => b[1].n - a[1].n || a[1].label.localeCompare(b[1].label, "en-AU"));
      const drop = ({ g, title, vals }) => {
        const n = state.pf[g].size;
        const isOpen = state.pfOpen === g;
        return `<div class="ib-pfd">
          <button type="button" class="ib-pfd-btn${n ? " is-on" : ""}" data-pfdrop="${g}" aria-expanded="${isOpen}" aria-haspopup="true">
            ${title}${n ? ` <em>${n}</em>` : ""}<span class="ib-pfd-car" aria-hidden="true">▾</span></button>
          ${isOpen ? `<div class="ib-pfd-pop" role="group" aria-label="${title}">
            ${vals.size > 8 ? `<input type="search" class="ib-pfd-find" data-pffind value="${esc(find)}"
              placeholder="Find a ${title.toLowerCase()}" aria-label="Find a ${title.toLowerCase()}" />` : ""}
            <div class="ib-pfd-list">${sorted(vals).map(([k, v]) => {
              const on = state.pf[g].has(k);
              const none = !on && !v.n;
              const away = find && !v.label.toLowerCase().includes(find);
              return `<label class="ib-pfd-opt${none ? " is-none" : ""}" data-pfname="${esc(v.label.toLowerCase())}"${away ? " hidden" : ""}>
                <input type="checkbox" data-pfg="${g}" data-pfv="${esc(k)}"${on ? " checked" : ""}${none ? " disabled" : ""} />
                <span>${esc(v.label)}</span><em>${v.n}</em></label>`;
            }).join("")}</div></div>` : ""}
        </div>`;
      };
      const pills = rows.flatMap(({ g, vals }) => [...state.pf[g]].map((k) =>
        `<button type="button" class="ib-pfx" data-pfg="${g}" data-pfv="${esc(k)}" title="Remove this filter">${
          esc((vals.get(k) || {}).label || k)}<span aria-hidden="true">×</span></button>`));
      tagRow.innerHTML = `<div class="ib-pfbar"><span class="ib-pf-h">Filter</span>${rows.map(drop).join("")}${
        pills.length ? `<span class="ib-pf-sep" aria-hidden="true"></span>${pills.join("")}
          <span class="ib-pf-sum">${shown} of ${pics.length}</span>
          <button type="button" class="ib-clear" data-pfclear>Clear</button>` : ""}</div>`;
      return;
    }

    const list = state.tags.slice(0, 30);
    if (state.tag && !list.some((t) => t.tag.toLowerCase() === state.tag.toLowerCase())) list.unshift({ tag: state.tag, n: "" });
    const showUnused = !picking && !!state.use;
    if (!list.length && !showUnused) { tagRow.hidden = true; tagRow.innerHTML = ""; return; }
    tagRow.hidden = false;
    const cur = state.tag.toLowerCase();
    const tags = list.length ? `${I.tag}<button type="button" class="ib-chip${cur ? "" : " is-on"}" data-tagf="">All</button>` +
      list.map((t) => `<button type="button" class="ib-chip${cur && cur === t.tag.toLowerCase() ? " is-on" : ""}" data-tagf="${esc(t.tag)}"
        aria-pressed="${cur === t.tag.toLowerCase()}">${esc(t.tag)}${t.n ? ` <em>${t.n}</em>` : ""}</button>`).join("") : "";
    const unused = showUnused ? `<span class="ib-chip-sep" aria-hidden="true"></span>
      <button type="button" class="ib-chip is-unused${state.unused ? " is-on" : ""}" data-unused aria-pressed="${state.unused}"
        title="Pictures no form, form block, task email, aftercare or marketing email uses, from every folder">${I.unlink}${
        state.use.complete ? "Not used" : "No uses found"} <em>${state.use.unusedN}</em></button>` : "";
    tagRow.innerHTML = tags + unused;
  }

  function renderSel() {
    if (!selectable) return;
    const n = state.sel.size;
    selBar.hidden = !n;
    root.classList.toggle("is-selecting", n > 0);
    if (!n) { selBar.innerHTML = ""; return; }
    const allOn = state.images.length > 0 && state.images.every((m) => state.sel.has(m.id));
    selBar.innerHTML = `<strong>${plural(n, "picture")} selected</strong>
      <button type="button" class="ff-btn" data-sact="move">${I.move}<span>Move to…</span></button>
      <button type="button" class="ff-btn" data-sact="tags">${I.tag}<span>Tags…</span></button>
      ${n >= 2 ? `<button type="button" class="ff-btn" data-sact="group">${I.stack}<span>Group as versions</span></button>` : ""}
      <button type="button" class="ff-btn is-danger" data-sact="trash">${I.trash}<span>Delete</span></button>
      <span class="ib-sp"></span>
      ${allOn ? "" : '<button type="button" class="lh-btn is-quiet" data-sact="all">Select all</button>'}
      <button type="button" class="lh-btn is-quiet" data-sact="none">Clear selection</button>`;
  }

  function render() {
    closeMenu();
    renderCrumbs();
    renderTags();
    renderPhotoBar();
    qInput.placeholder = state.photos && !state.searching ? "Search treatment, area, concern or date" : "Search names and tags";
    // A patient photos folder has its own buttons (Create before and after, Upload before and after)
    const upBtn = $('[data-role="upbtn"]');
    if (upBtn) upBtn.style.display = state.photos && !state.searching ? "none" : "";
    const shown = new Set(state.images.map((m) => m.id));
    [...state.sel].forEach((id) => { if (!shown.has(id)) state.sel.delete(id); });
    const folders = picking ? state.folders.filter((f) => !f.inPhotos) : state.folders;   // the picker never shows patient photos
    if (state.photos && !state.searching) {
      grid.innerHTML = folders.map(folderTile).join("") + photosHtml();
    } else if (!folders.length && !state.images.length) {
      grid.innerHTML = `<div class="ib-empty">${state.searching
        ? state.unused && !state.tag && state.q.length < 2 ? "Every picture is used somewhere. Nothing to tidy up."
          : "No pictures or folders match."
        : canEdit ? "This folder is empty. Upload images, drag pictures in, or create a folder to organise them." : "No images here yet."}</div>`;
    } else {
      grid.innerHTML = folders.map(folderTile).join("") + state.images.map(imageTile).join("");
    }
    more.innerHTML = !state.photos && state.next !== null ? '<button type="button" class="ff-btn" data-act="more">Show more images</button>' : "";
    if (!state.searching && state.path.length) {
      rememberList({ folder: { id: state.folderId, photos: state.photos }, path: state.path, folders: state.folders, images: state.images, next: state.next });
    }
    renderSel();
    watchThumbs();
    if (!state.use) loadUse();
  }

  function renderLoading() {
    grid.innerHTML = Array.from({ length: 8 }, () => '<div class="ib-tile"><div class="skeleton ib-skel"></div></div>').join("");
    more.innerHTML = "";
  }

  function renderError(err) {
    grid.innerHTML = `<div class="ib-empty is-error">${esc(bankError(err))}
      <button type="button" class="ff-btn" data-act="retry">Try again</button></div>`;
  }

  const refreshTags = () => bankAllTags().then((t) => { state.tags = t; renderTags(); }).catch(() => { /* not essential */ });

  /* ---------- Thumbnails: only for tiles on screen ---------- */
  function loadThumb(span) {
    const pid = span.dataset.pthumb;   // a patient photo (kept in memory only)
    const m = pid ? (state.pics || []).find((x) => x.id === pid) : state.images.find((x) => x.id === span.dataset.thumb);
    if (!m) return;
    span.classList.add("is-loading");
    (pid ? photoThumb(m) : thumbFor(m))
      .then((url) => {
        if (!url || !span.isConnected) return;
        span.innerHTML = `<img src="${esc(url)}" alt="" draggable="false" />`;
        span.classList.add("is-loaded");
      })
      .catch(() => { /* leave the picture icon */ })
      .finally(() => span.classList.remove("is-loading"));
  }

  function watchThumbs() {
    if (observer) observer.disconnect();
    const spans = grid.querySelectorAll(".ib-thumb[data-thumb]:not(.is-loaded), .ib-thumb[data-pthumb]:not(.is-loaded)");
    if (!spans.length) return;
    if (!("IntersectionObserver" in window)) { spans.forEach(loadThumb); return; }
    observer = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        observer.unobserve(e.target);
        loadThumb(e.target);
      });
    }, { root: picking ? host : null, rootMargin: "300px" });
    spans.forEach((s) => observer.observe(s));
  }

  /* ---------- Loading ---------- */
  const apply = (r) => Object.assign(state, {
    folderId: r.folder.id, path: r.path, folders: [...r.folders], images: [...r.images], next: r.next, photos: !!r.folder.photos,
  });
  const sig = (r) => JSON.stringify([
    !!r.folder.photos,
    r.folders.map((f) => f.id + f.name + (f.inPhotos ? "*" : "")),
    r.images.map((m) => m.id + m.name + m.updated + tagsOf(m).join(",") + "|" + (m.stackN || 0)),
    r.next,
  ]);

  async function open(folderId) {
    const t = ++token;
    state.searching = false;
    state.q = "";
    state.tag = "";
    state.unused = false;
    state.sel.clear();
    state.pq = "";
    Object.values(state.pf).forEach((s) => s.clear());
    state.pfOpen = "";
    state.pics = null;
    state.picsErr = null;
    qInput.value = "";
    renderTags();
    loadUse();   // uses are re-read at most once a minute; deleting or replacing a picture refreshes them
    const cached = cachedList(folderId);
    if (cached) { apply(cached); render(); } else renderLoading();
    try {
      const r = await bankList(folderId);
      if (t !== token) return;
      if (!cached || sig(cached) !== sig(r)) { apply(r); render(); } // only redraw if something changed
      if (state.photos) loadPics(t);
    } catch (err) {
      if (t !== token) return;
      console.error("Image bank list failed:", err);
      if (cached) showToast(bankError(err)); else renderError(err);
    }
  }

  async function loadMore() {
    const btn = more.querySelector("button");
    if (btn) { btn.disabled = true; btn.textContent = "Loading…"; }
    try {
      const r = await bankList(state.folderId, state.next);
      state.images = state.images.concat(r.images);
      state.next = r.next;
      render();
    } catch (err) {
      showToast(bankError(err));
      if (btn) { btn.disabled = false; btn.textContent = "Show more images"; }
    }
  }

  async function runSearch(q) {
    if (state.photos && !state.searching) { state.pq = q.toLowerCase(); render(); return; }   // a patient photos folder: filter its photos
    state.q = q;
    if (q.length < 2 && !state.tag && !state.unused) {
      if (state.searching) open(state.folderId);
      return;
    }
    const t = ++token;
    state.searching = true;
    state.sel.clear();
    renderCrumbs();
    renderLoading();
    try {
      const r = await bankSearch(q, state.tag, { unused: state.unused });
      if (t !== token) return;
      state.folders = r.folders;
      state.images = r.images;
      state.next = null;
      render();
    } catch (err) {
      if (t !== token) return;
      renderError(err);
    }
  }

  /* ---------- The ⋯ menu ---------- */
  let menuEl = null;
  function outside(e) {
    if (menuEl && !menuEl.contains(e.target) && !(e.target.closest && e.target.closest("[data-menu], [data-uses]"))) closeMenu();
  }
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove();
    menuEl = null;
    document.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("resize", closeMenu);
    window.removeEventListener("scroll", closeMenu, true);
  }
  function openMenu(btn) {
    const kind = btn.dataset.kind;
    const id = btn.dataset.menu;
    if (menuEl && menuEl.dataset.for === id) { closeMenu(); return; }
    closeMenu();
    const items = kind === "image" ? [["info", I.info, "Details…"]] : [];
    items.push(["rename", I.pencil, "Rename"], ["move", I.move, "Move to…"]);
    if (kind === "image") items.push(["tags", I.tag, "Tags…"], ["group", I.stack, "Group with…"], ["ai", I.spark, "Ask AI…"]);
    const fo = kind === "folder" ? findItem("folder", id) : null;
    if (fo && (!fo.inPhotos || fo.photos)) {
      items.push(["photos", I.camera, fo.photos ? "Make it an ordinary folder" : "Make it a patient photos folder"]);
    }
    items.push(["trash", I.trash, "Delete", " is-danger"]);
    const m = document.createElement("div");
    m.className = "ib-menu";
    m.setAttribute("role", "menu");
    m.dataset.for = id;
    m.innerHTML = items.map(([a, icon, label, cls = ""]) =>
      `<button type="button" role="menuitem" class="ib-menu-i${cls}" data-mact="${a}">${icon}<span>${label}</span></button>`).join("");
    (host.closest("dialog") || document.body).appendChild(m);   // inside the picker's dialog, so it shows above it
    const r = btn.getBoundingClientRect();
    m.style.top = `${Math.max(8, Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8))}px`;
    m.style.left = `${Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8))}px`;
    m.addEventListener("click", (e) => {
      const b = e.target.closest("[data-mact]");
      if (!b) return;
      closeMenu();
      const a = b.dataset.mact;
      if (a === "rename") rename(kind, id);
      else if (a === "move") chooseMove(kind, [id]);
      else if (a === "tags") editTags([id]);
      else if (a === "ai") askAi(id);
      else if (a === "group") groupWith([id]);
      else if (a === "info") infoDialog(findItem("image", id));
      else if (a === "photos") setPhotosFolder(id);
      else if (a === "trash") trash(kind, [id]);
    });
    m.addEventListener("keydown", (e) => {
      const list = [...m.querySelectorAll("[data-mact]")];
      const i = list.indexOf(document.activeElement);
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); btn.focus(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    });
    menuEl = m;
    setTimeout(() => {
      document.addEventListener("pointerdown", outside, true);
      window.addEventListener("resize", closeMenu);
      window.addEventListener("scroll", closeMenu, true);
    }, 0);
    m.querySelector("button").focus();
  }

  /* ---------- The "used in" chip: go to where it's used ---------- */
  async function openUses(btn) {
    const id = btn.dataset.uses;
    if (menuEl && menuEl.dataset.for === `use:${id}`) { closeMenu(); return; }
    closeMenu();
    const m = state.images.find((x) => x.id === id);
    if (!m || btn.classList.contains("is-busy")) return;
    btn.classList.add("is-busy");
    let places;
    try { places = (await bankGroupUsage(id)).places; }
    catch (err) { showToast(bankError(err)); return; }
    finally { btn.classList.remove("is-busy"); }
    if (!btn.isConnected) return;
    if (!places.length) { showToast("It isn't used anywhere now."); loadUse(true); return; }
    // One place with its own page: straight there
    if (places.length === 1 && places[0].href && !places[0].list) { location.hash = places[0].href; return; }
    const STATUS = { live: "Live", draft: "Draft", archived: "Archived" };
    const pop = document.createElement("div");
    pop.className = "ib-menu ib-usepop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", `Where “${m.name}” is used`);
    pop.dataset.for = `use:${id}`;
    pop.innerHTML = `
      <div class="ib-usepop-h"><b>Used in ${plural(places.length, "place")}</b>${
        m.stackN ? `<small>Counting all ${m.stackN + 1} versions</small>` : ""}</div>
      <ul>${places.map((p) => {
        const inner = `<span class="ib-usepop-t"><b>${esc(p.name)}</b><small>${esc([p.one, p.spot].filter(Boolean).join(" · "))}</small></span>
          ${p.status ? `<span class="ib-use-st is-${esc(p.status)}">${esc(STATUS[p.status] || p.status)}</span>` : ""}
          ${p.href ? `<span class="ib-usepop-go">${p.list ? "Form Builder" : "Open"}${I.chev}</span>` : ""}`;
        return `<li>${p.href ? `<a class="ib-usepop-i" href="${esc(p.href)}">${inner}</a>` : `<div class="ib-usepop-i">${inner}</div>`}</li>`;
      }).join("")}</ul>
      <button type="button" class="ib-menu-i" data-uact="info">${I.info}<span>Details…</span></button>`;
    (host.closest("dialog") || document.body).appendChild(pop);
    const r = btn.getBoundingClientRect();
    pop.style.top = `${Math.max(8, Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8))}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
    pop.addEventListener("click", (e) => {
      if (e.target.closest("a[href]")) { setTimeout(closeMenu, 0); return; }   // let the link go first
      if (e.target.closest('[data-uact="info"]')) { closeMenu(); infoDialog(m); }
    });
    pop.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); btn.focus(); }
    });
    menuEl = pop;
    setTimeout(() => {
      document.addEventListener("pointerdown", outside, true);
      window.addEventListener("resize", closeMenu);
      window.addEventListener("scroll", closeMenu, true);
    }, 0);
    (pop.querySelector("a[href]") || pop.querySelector("button")).focus();
  }

  /* ---------- Actions ---------- */
  const findItem = (kind, id) => (kind === "folder" ? state.folders : state.images).find((x) => x.id === id);
  const itemsOf = (kind, ids) => (kind === "folder" ? state.folders : state.images).filter((x) => ids.includes(x.id));

  async function makeFolder() {
    const name = await promptDialog({ title: "New folder", label: "Folder name", confirm: "Create folder" });
    if (!name) return;
    try {
      const r = await bankMkdir(state.folderId, name);
      if (!state.searching) { state.folders.push({ ...r.folder, inPhotos: state.photos }); state.folders.sort(byName); render(); }
      showToast(`Folder “${r.folder.name}” created`);
    } catch (err) { showToast(bankError(err)); }
  }

  async function rename(kind, id) {
    const item = findItem(kind, id);
    if (!item) return;
    const name = await promptDialog({ title: `Rename ${kind === "folder" ? "folder" : "image"}`, label: "Name", value: item.name, confirm: "Rename" });
    if (!name || name === item.name) return;
    try {
      const r = await bankRename(id, kind, name);
      item.name = r.name;
      (kind === "folder" ? state.folders : state.images).sort(byName);
      render();
    } catch (err) { showToast(bankError(err)); }
  }

  async function doMove(kind, ids, to) {
    try {
      const r = await bankMove(ids, kind, to);
      if (!r.moved) { showToast(`Already in “${r.toName}”.`); return; }
      if (!state.searching && to !== state.folderId) {
        if (kind === "folder") state.folders = state.folders.filter((x) => !ids.includes(x.id));
        else state.images = state.images.filter((x) => !ids.includes(x.id));
      } else if (kind === "image") {
        state.images.forEach((m) => { if (ids.includes(m.id)) m.folderId = to; });
      }
      ids.forEach((id) => state.sel.delete(id));
      render();
      showToast(`Moved ${ids.length === 1 ? "it" : plural(r.moved, kind === "folder" ? "folder" : "picture")} to “${r.toName}”`);
    } catch (err) { showToast(bankError(err)); }
  }

  async function chooseMove(kind, ids) {
    const items = itemsOf(kind, ids);
    if (!items.length) return;
    let tree;
    try { tree = await bankFolders(); } catch (err) { showToast(bankError(err)); return; }
    const blocked = new Set();
    if (kind === "folder") {
      // A folder can't go inside itself, or inside a folder within it
      const byId = new Map(tree.map((f) => [f.id, f]));
      tree.forEach((f) => {
        for (let id = f.id, g = 0; id && g++ < 40; id = (byId.get(id) || {}).parentId) {
          if (ids.includes(id)) { blocked.add(f.id); break; }
        }
      });
    }
    if (kind === "image") tree.forEach((f) => { if (f.photos) blocked.add(f.id); });   // Image Bank pictures can't go into patient photos folders
    const same = kind === "image" && items.every((m) => (m.folderId || "") === (items[0].folderId || ""));
    const current = !state.searching ? state.folderId : same ? items[0].folderId || "" : null;
    const label = items.length === 1 ? `“${items[0].name}”` : plural(items.length, kind === "folder" ? "folder" : "picture");
    const to = await moveDialog({ title: `Move ${label} to…`, tree, blocked, current });
    if (to === null) return;
    doMove(kind, items.map((x) => x.id), to);
  }

  async function editTags(ids) {
    const items = itemsOf("image", ids);
    if (!items.length) return;
    const cnt = new Map();
    items.forEach((m) => tagsOf(m).forEach((t) => {
      const k = t.toLowerCase();
      const e = cnt.get(k) || { tag: t, n: 0 };
      e.n++;
      cnt.set(k, e);
    }));
    const have = [...cnt.values()].sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag, "en-AU"));
    const res = await tagDialog({
      title: items.length === 1 ? `Tags for “${items[0].name}”` : `Tags for ${plural(items.length, "picture")}`,
      have, total: items.length, all: state.tags,
    });
    if (!res || (!res.add.length && !res.remove.length)) return;
    const rm = new Set(res.remove);
    const changes = items.map((m) => ({ id: m.id, tags: normTags([...tagsOf(m).filter((t) => !rm.has(t.toLowerCase())), ...res.add]) }));
    try {
      const r = await bankSetTags(changes);
      changes.forEach((c) => { const m = items.find((x) => x.id === c.id); if (m) m.tags = c.tags; });
      render();
      refreshTags();
      showToast(!r.changed ? "Nothing changed." : items.length > 1 ? `Tags saved on ${plural(r.changed, "picture")}` : "Tags saved");
    } catch (err) { showToast(bankError(err)); }
  }

  /* ---------- Patient photos folders ---------- */

  // A patient photo: treatment and area, never the patient's name (these are shown to other patients)
  const photoTile = (p) => `
    <div class="ib-tile is-image is-photo" data-tile="photo" data-id="${esc(p.id)}"${dragOk ? ' draggable="true"' : ""}>
      <button type="button" class="ib-hit" data-photo="${esc(p.id)}" title="${esc(photoTitle(p))}">
        <span class="ib-thumbwrap${baClass(p.layout)}">
          <span class="ib-thumb" data-pthumb="${esc(p.id)}">${I.camera}</span>
          ${shownBa(p) ? baTags(p.layout) : ""}
          ${p.marketingOk ? `<span class="ib-mkt${p.maskedPath ? "" : " is-warn"}">${p.maskedPath ? "✓ Consented" : "✓ Consented · not hidden"}</span>` : ""}
          ${p.maskedPath ? '<span class="ib-hid" title="Identifying features hidden">Hidden</span>' : ""}
        </span>
        <span class="ib-name">${esc(photoTitle(p))}</span>
      </button>
      <div class="ib-ph">${p.concern ? `<b>${esc(p.concern)}</b>` : ""}<span>${esc(photoWhen(p))}</span></div>
    </div>`;

  // Patient photos folder filters. Several chips in one row: any of them. Both rows: both must match.
  const PF_GROUPS = [["concern", "Concern"], ["area", "Area"], ["treatment", "Treatment"]];
  const pfKey = (s) => String(s || "").trim().toLowerCase();
  const PF = { concern: (p) => p.concerns || [], area: (p) => p.areas || [], treatment: (p) => p.treatments || [] };
  // skip: leave one row out (to count what its chips would show)
  const pfHit = (p, skip = "") => PF_GROUPS.every(([g]) => g === skip || !state.pf[g].size
    || PF[g](p).some((v) => state.pf[g].has(pfKey(v))));
  const pfOn = () => PF_GROUPS.some(([g]) => state.pf[g].size > 0);

  function photosHtml() {
    if (state.pics === null) return Array.from({ length: 4 }, () => '<div class="ib-tile"><div class="skeleton ib-skel"></div></div>').join("");
    if (!clinical) return '<div class="ib-empty">Patient photos are only shown to staff with clinical access.</div>';
    if (state.picsErr) {
      return `<div class="ib-empty is-error">${esc(photoError(state.picsErr))}
        <button type="button" class="ff-btn" data-act="retry">Try again</button></div>`;
    }
    const q = state.pq;
    // Staff can still search by patient name or ID; the results never show it
    // Every word typed must be somewhere: treatments, areas, concerns, dates, or (for staff) the patient's name or ID
    const words = q.split(/\s+/).filter(Boolean);
    const month = (k) => {
      const d = k ? new Date(`${k}T00:00:00`) : null;
      return d && !isNaN(d) ? d.toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" }) : "";
    };
    const list = state.pics.filter((p) => {
      if (!pfHit(p)) return false;
      if (!words.length) return true;
      const hay = [p.patientName, p.pttId, p.treatment, p.area, p.concern, ...(p.treatments || []), ...(p.areas || []),
        ...(p.concerns || []), photoWhen(p), month(p.apptDate), month(p.takenDate)].join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    if (!list.length) {
      return `<div class="ib-empty">${q || pfOn() ? "No photos match. Try fewer filters." : "No patient photos here yet. Add one: you'll be asked who it's for, the treatment and the date."}</div>`;
    }
    return list.map(photoTile).join("");
  }

  function renderPhotoBar() {
    photoBar.hidden = !state.photos || state.searching || picking || showcase;   // Patient Photos page: adding is in Form Builder → Image Bank
    if (photoBar.hidden) { photoBar.innerHTML = ""; return; }
    const n = Array.isArray(state.pics) ? state.pics.length : 0;
    const open = Array.isArray(state.pics) ? state.pics.filter((p) => p.marketingOk && !p.maskedPath).length : 0;
    photoBar.innerHTML = `${I.camera}<span><b>Patient photos.</b> Only staff with clinical access can see these.${n ? ` ${plural(n, "photo")} here.` : ""}${
      open ? ` <em class="ib-phwarn">${plural(open, "consented photo")} still ${open === 1 ? "shows" : "show"} identifying features.</em>` : ""}</span>
      ${clinical ? `<span class="ib-phacts">
        <button type="button" class="ff-btn" data-act="compose">${I.split}<span>Create before and after</span></button>
        <label class="ff-btn is-primary">${I.upload}<span>Upload before and after</span>
          <input type="file" data-role="pfile" accept="image/jpeg,image/png,image/webp" multiple hidden /></label></span>` : ""}`;
  }

  // The photos in this folder (staff with clinical access only)
  async function loadPics(t = token) {
    const ok = await clinicalP;
    if (t !== token) return;
    if (!ok) { state.pics = []; render(); return; }
    try {
      const list = await photosInFolder(state.folderId);
      if (t !== token) return;
      state.pics = list;
      state.picsErr = null;
    } catch (err) {
      if (t !== token) return;
      console.error("Patient photos failed:", err);
      state.pics = [];
      state.picsErr = err;
    }
    render();
  }

  // Each photo asks who it's for, the treatment and the date. The previous answers are filled in, so a set from one visit is quick.
  let lastPhoto = null;
  async function uploadPhotos(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    if (!(await clinicalP)) { showToast("Only staff with clinical access can add patient photos."); return; }
    const target = state.folderId;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const details = await photoDetailsDialog({ file, last: lastPhoto, count: files.length > 1 ? `Photo ${i + 1} of ${files.length}` : "" });
      if (!details) {
        if (i < files.length - 1) showToast(`${plural(files.length - i, "photo")} not added`);
        break;
      }
      lastPhoto = details;
      const row = uploadRow(file.name);
      try {
        const p = await photoUpload({ file, folderId: target, ...details });
        row.done();
        if (state.folderId === target && state.photos && Array.isArray(state.pics)) { state.pics.unshift(p); render(); }
        if (details.hide && (await openMaskEditor(p))) render();
      } catch (err) {
        console.error("Patient photo upload failed:", err);
        row.fail(photoError(err));
      }
    }
  }

  // Create before and after: two photos put together, then saved as one patient photo.
  // The two separate photos are never uploaded.
  async function createBa() {
    if (!(await clinicalP)) { showToast("Only staff with clinical access can add patient photos."); return; }
    const target = state.folderId;
    const made = await composeBeforeAfter();
    if (!made) return;
    let details = null;
    for (;;) {
      details = await photoDetailsDialog({ file: made.file, last: lastPhoto, layout: made.layout });
      if (details) break;
      const drop = await confirmDialog({
        title: "Discard this before and after?",
        message: "It hasn't been saved, and the two photos aren't kept. Press Cancel to go back and fill in who it's for.",
        confirmLabel: "Discard", tone: "warning",
      });
      if (drop) return;
    }
    lastPhoto = { ...details, layout: "" };   // the next ordinary upload starts on "One photo"
    const row = uploadRow("Before and after");
    try {
      const p = await photoUpload({ file: made.file, folderId: target, ...details });
      row.done();
      if (state.folderId === target && state.photos && Array.isArray(state.pics)) { state.pics.unshift(p); render(); }
      if (details.hide && (await openMaskEditor(p))) render();
    } catch (err) {
      console.error("Before and after upload failed:", err);
      row.fail(photoError(err));
    }
  }

  async function movePhotos(ids, to) {
    if (to === state.folderId) return;
    const list = (state.pics || []).filter((p) => ids.includes(p.id));
    if (!list.length) return;
    try {
      await photoMove(list, to);
      state.pics = state.pics.filter((p) => !ids.includes(p.id));
      render();
      showToast(list.length === 1 ? "Photo moved" : `${list.length} photos moved`);
    } catch (err) { showToast(photoError(err)); }
  }

  // ⋯ → Make it a patient photos folder (or an ordinary one again). Who can see what's inside changes, so it's confirmed first.
  async function setPhotosFolder(id) {
    const f = findItem("folder", id);
    if (!f) return;
    const on = !f.photos;
    const ok = await confirmDialog({
      title: on ? `Make “${f.name}” a patient photos folder?` : `Make “${f.name}” an ordinary folder again?`,
      message: on
        ? "It, and the folders inside it, will hold patient photos only. Each photo is linked to a patient, a treatment and a date, and only staff with clinical access can see them. Ask AI and the Form Builder picker can't use them."
        : "This only works once it has no patient photos in it. Move or delete them first.",
      confirmLabel: on ? "Make it a patient photos folder" : "Make it ordinary",
      tone: on ? "info" : "warning",
    });
    if (!ok) return;
    try {
      await bankSetFolderKind(id, on);
      showToast(on ? `“${f.name}” now holds patient photos` : `“${f.name}” is an ordinary folder again`);
      refreshView();
    } catch (err) { showToast(bankError(err)); }
  }

  /* ---------- Details: what the picture is, and everywhere it's used ---------- */
  function infoDialog(m) {
    if (!m) return;
    const STATUS = { live: "Live", draft: "Draft", archived: "Archived" };
    const day = (t) => (t > 1000 ? new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "");
    const size = m.size >= 1048576 ? `${(m.size / 1048576).toFixed(1)} MB` : m.size ? `${Math.max(1, Math.round(m.size / 1024))} KB` : "";
    const row = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : "");
    const wait = '<p class="ib-use-wait"><span class="ib-ai-spin" aria-hidden="true"></span>Checking forms, form blocks, task emails, aftercare and marketing emails…</p>';
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-info";
    dlg.innerHTML = `
      <div class="ib-prev-head"><strong title="${esc(m.name)}">${I.info}<span>${esc(m.name)}</span></strong>
        <button type="button" class="lh-btn is-quiet" data-act="close">Close</button></div>
      <div class="ib-info-body">
        <div class="ib-info-pic" data-role="pic"><div class="skeleton"></div></div>
        <dl class="ib-info-dl">
          ${row("Type", esc(String(m.mime || "").replace("image/", "").toUpperCase()))}
          ${row("Size", esc([m.width && m.height ? `${m.width} × ${m.height} px` : "", size].filter(Boolean).join(" · ")))}
          <dt>Folder</dt><dd data-role="folder">…</dd>
          ${row("Tags", tagsOf(m).map((t) => `<span class="ib-tag">${esc(t)}</span>`).join(" "))}
          ${row("Added", esc([day(m.created), m.createdBy && `by ${m.createdBy}`].filter(Boolean).join(" ")))}
          ${row("Last changed", esc([day(m.updated), m.updatedBy && `by ${m.updatedBy}`].filter(Boolean).join(" ")))}
          ${row("Versions", m.stackN ? esc(`Grouped with ${plural(m.stackN, "other version")}. Each version has its own Details.`)
            : m.stackOf ? "One of the versions in a group" : "")}
          ${row("Replaced", m.replaced ? esc(`${plural(m.replaced, "time")}. The earlier files are kept.`) : "")}
          ${row("Google Drive", m.driveId ? "Moved from Google Drive. Forms using its old link still work." : "")}
        </dl>
      </div>
      <div class="ib-use">
        <div class="ib-use-head"><h4>Where it's used</h4>
          <button type="button" class="lh-btn is-quiet" data-act="again">Check again</button></div>
        <div data-role="use">${wait}</div>
        <p class="ib-use-foot muted">Completed forms keep the questions they were saved with, so a saved record can still show
          this picture after a form stops using it.</p>
      </div>`;
    const useEl = dlg.querySelector('[data-role="use"]');
    function drawUse(r) {
      const groups = new Map();
      r.places.forEach((p) => { if (!groups.has(p.kind)) groups.set(p.kind, []); groups.get(p.kind).push(p); });
      const notes = [
        r.partial.length ? `Only the published ones were checked for: ${r.partial.join(", ")}.` : "",
        r.skipped.length ? `Not checked (no access): ${r.skipped.join(", ")}.` : "",
      ].filter(Boolean).map((t) => `<p class="ib-use-note">${esc(t)}</p>`).join("");
      useEl.innerHTML = (r.places.length ? [...groups.values()].map((list) => `
        <div class="ib-use-grp"><h5>${esc(list[0].label)} <em>${list.length}</em></h5><ul>${list.map((p) => `
          <li><div class="ib-use-main"><b>${esc(p.name)}</b>${p.status
            ? `<span class="ib-use-st is-${esc(p.status)}">${esc(STATUS[p.status] || p.status)}</span>` : ""}
            ${p.spot ? `<small>${esc(p.spot)}</small>` : ""}</div>
            ${p.href ? `<a class="lh-btn" href="${esc(p.href)}">${p.list ? "Form Builder" : "Open"}</a>` : ""}</li>`).join("")}</ul></div>`).join("")
        : `<p class="ib-use-none">${I.check}<span>Not used by any form, form block, task email, aftercare or marketing email.</span></p>`) + notes;
    }
    const load = (force) => {
      useEl.innerHTML = wait;
      bankUsage([m], { force })
        .then((r) => { if (dlg.isConnected) drawUse(r); })
        .catch((err) => { if (dlg.isConnected) useEl.innerHTML = `<p class="ib-empty is-error">${esc(bankError(err))}</p>`; });
    };
    dlg.addEventListener("click", (e) => {
      if (e.target.closest("a[href^='#']")) { dlg.close(); return; }   // going to that page
      const b = e.target.closest("[data-act]");
      if (!b) return;
      if (b.dataset.act === "close") dlg.close();
      else if (b.dataset.act === "again") load(true);
    });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
    load(false);
    bankImage(m.id)
      .then((src) => { if (dlg.isConnected) dlg.querySelector('[data-role="pic"]').innerHTML = `<img src="${esc(src)}" alt="" />`; })
      .catch(() => { if (dlg.isConnected) dlg.querySelector('[data-role="pic"]').innerHTML = I.image; });
    bankFolderPath(m.folderId)
      .then((names) => { if (dlg.isConnected) dlg.querySelector('[data-role="folder"]').textContent = names.join(" › "); })
      .catch(() => { if (dlg.isConnected) dlg.querySelector('[data-role="folder"]').textContent = "—"; });
  }

  /* ---------- Grouped pictures (versions) ---------- */
  const refreshView = () => (state.searching ? runSearch(state.q) : open(state.folderId));

  // ⋯ → Group with…, or Group as versions with several ticked
  async function groupWith(ids) {
    const picked = itemsOf("image", ids);
    if (!picked.length) return;
    const front = picked[0];
    let items;
    try { items = [...(await bankList(front.folderId || "")).images]; } catch (err) { showToast(bankError(err)); return; }
    const have = new Set(items.map((x) => x.id));
    picked.forEach((x) => { if (!have.has(x.id)) items.push({ ...x, away: true }); });
    const res = await groupDialog({ items, ticked: picked.map((x) => x.id), front: front.id });
    if (!res) return;
    try {
      const r = await bankGroup(res.front, res.ids);
      state.sel.clear();
      showToast(`Grouped ${plural(r.count, "picture")}. Click it to see every version.`);
      refreshView();
    } catch (err) { showToast(bankError(err)); }
  }

  // A grouped picture: every version, one at a time
  function stackView(lead) {
    const pickMode = picking && !!onPick;
    let list = [lead];
    let cur = 0;
    let changed = false;
    let tok = 0;
    const thumbs = new Map();
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-preview ib-stack";
    dlg.innerHTML = `
      <div class="ib-prev-head"><div class="ib-stack-t"><strong data-role="name"></strong><small data-role="count"></small></div>
        <button type="button" class="lh-btn is-quiet" data-sv="close">Close</button></div>
      <div class="ib-stack-body" data-role="big"></div>
      <div class="ib-stack-strip" data-role="strip" aria-label="Versions"></div>
      <div class="ib-stack-acts" data-role="acts"></div>`;
    const $s = (s) => dlg.querySelector(s);

    function drawBig() {
      const x = list[cur];
      const t = ++tok;
      $s('[data-role="name"]').textContent = x.name;
      $s('[data-role="count"]').textContent = `Version ${cur + 1} of ${list.length}${cur === 0 ? " · on the front" : ""}`;
      $s('[data-role="big"]').innerHTML = '<div class="skeleton" style="height:320px;width:100%;border-radius:10px"></div>';
      bankImage(x.id)
        .then((src) => { if (t === tok && dlg.isConnected) $s('[data-role="big"]').innerHTML = `<img src="${esc(src)}" alt="${esc(x.name)}" />`; })
        .catch((err) => { if (t === tok && dlg.isConnected) $s('[data-role="big"]').innerHTML = `<p class="ib-empty is-error">${esc(bankError(err))}</p>`; });
    }
    function drawStrip() {
      $s('[data-role="strip"]').innerHTML = list.map((x, i) => `<button type="button" class="ib-sv${i === cur ? " is-on" : ""}"
          data-sv-i="${i}" aria-pressed="${i === cur}" title="${esc(x.name)}">
          <span class="ib-sv-img" data-svth="${esc(x.id)}">${thumbs.get(x.id) ? `<img src="${esc(thumbs.get(x.id))}" alt="" />` : I.image}</span>
          <b>${esc(x.name)}</b>${i === 0 ? "<em>Front</em>" : ""}</button>`).join("");
      list.forEach((x) => {
        if (thumbs.has(x.id)) return;
        thumbFor(x).then((u) => {
          thumbs.set(x.id, u);
          const el = dlg.querySelector(`[data-svth="${CSS.escape(x.id)}"]`);
          if (el) el.innerHTML = `<img src="${esc(u)}" alt="" />`;
        }).catch(() => { /* keep the icon */ });
      });
    }
    function drawActs() {
      const info = `<button type="button" class="ff-btn" data-sv="info">${I.info}<span>Details</span></button>`;
      $s('[data-role="acts"]').innerHTML = pickMode
        ? `<button type="button" class="ff-btn is-primary" data-sv="use">${I.check}<span>Use this picture</span></button>${info}`
        : !canEdit ? info : `
          <button type="button" class="ff-btn" data-sv="front"${cur === 0 ? " disabled" : ""}>${I.stack}<span>Show this one on the front</span></button>
          <button type="button" class="ff-btn" data-sv="ai">${I.spark}<span>Ask AI…</span></button>
          <button type="button" class="ff-btn" data-sv="out">${I.move}<span>Take out of the group</span></button>
          ${info}
          <span class="ib-sp"></span>
          <button type="button" class="ff-btn is-danger" data-sv="del">${I.trash}<span>Delete this version</span></button>`;
    }
    const draw = () => { drawBig(); drawStrip(); drawActs(); };

    async function reload(leadId) {
      changed = true;
      list = await bankStack(leadId);
      cur = 0;
      if (list.length < 2) { dlg.close(); return; }
      draw();
    }

    async function act(a) {
      const x = list[cur];
      if (a === "close") { dlg.close(); return; }
      if (a === "use") { onPick({ id: x.id, name: x.name }); dlg.close(); return; }
      if (a === "ai") { dlg.close(); askAi(x.id, x); return; }
      if (a === "info") { infoDialog(x); return; }
      try {
        if (a === "front") {
          await bankSetCover(x.id);
          showToast("This version now shows on the front");
          await reload(x.id);
        } else if (a === "out") {
          const stay = cur === 0 ? list[1] : list[0];
          await bankUngroup(x.id);
          showToast("Taken out of the group. It now shows as its own picture.");
          await reload(stay.id);
        } else if (a === "del") {
          const ok = await confirmDialog({
            title: `Delete “${x.name}”?`,
            message: "Only this version is deleted. Forms and emails already using it keep showing it.",
            confirmLabel: "Delete", tone: "danger",
          });
          if (!ok) return;
          const stay = cur === 0 ? list[1] : list[0];
          if (cur === 0) await bankSetCover(stay.id);   // the next version goes on the front first
          await bankTrash(x.id, "image");
          showToast("Version deleted");
          await reload(stay.id);
        }
      } catch (err) { showToast(bankError(err)); }
    }

    dlg.addEventListener("click", (e) => {
      const v = e.target.closest("[data-sv-i]");
      if (v) { cur = Number(v.dataset.svI); draw(); return; }
      const b = e.target.closest("[data-sv]");
      if (b && !b.disabled) act(b.dataset.sv);
    });
    dlg.addEventListener("keydown", (e) => {
      if (list.length < 2 || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
      e.preventDefault();
      cur = (cur + (e.key === "ArrowRight" ? 1 : -1) + list.length) % list.length;
      draw();
    });
    dlg.addEventListener("close", () => { dlg.remove(); if (changed) refreshView(); });
    document.body.appendChild(dlg);
    draw();
    dlg.showModal();
    bankStack(lead.id)
      .then((l) => { if (dlg.isConnected) { list = l; cur = 0; draw(); } })
      .catch((err) => showToast(bankError(err)));
  }

  /* ---------- Ask AI: change a picture by describing it, in three steps ---------- */
  function askAi(id, item = null) {
    const m = item || findItem("image", id);   // item: a version from the versions viewer
    if (!m) return;
    const base = m.name.replace(/\.[A-Za-z0-9]{2,5}$/, "");
    const spin = '<span class="ib-ai-spin" aria-hidden="true"></span>';
    const STEPS = [["Describe", "Say what to change"], ["Check", "Look at the AI's picture"], ["Keep it", "As a version, new picture, or replace"]];
    const THINK_GEN = ["Reading your request…", "Looking closely at the picture…", "Making the changes…", "Adding the finishing touches…", "Nearly there…"];
    const THINK_SAVE = ["Getting the picture ready…", "Uploading to the Image Bank…", "Nearly done…"];
    const results = [];        // { src, mime, data, text }
    let cur = -1;              // the result showing
    let phase = "ask";         // ask → working → review → choose → saving → done
    let keepAs = "";           // "new" or "replace"
    let newName = `${base} (AI)`;
    let used = null;           // forms using the original, looked up when Replace is chosen
    let understood = false;    // ticked "completed forms will show the new picture"
    let orig = null;           // the picture as sent to the AI
    let answer = "";           // the AI's words, when it answered without a picture
    let errMsg = "";
    let saved = false;
    const keeps = new Set();   // "Keep the same" chips switched on
    let askOpen = true;        // the request box; folds away in step 2 until "Change it more"
    // The request as sent to the AI: what was typed, plus the "Keep the same" chips switched on now
    const compose = (p) => {
      const also = AI_IDEAS.keep.filter(([k]) => keeps.has(k)).map(([, , rule]) => rule);
      return also.length ? `${p}\nAlso: ${also.join(". ")}.` : p;
    };
    let think = null;
    let thinkMsg = "";
    let thinkSec = "";
    const busy = () => phase === "working" || phase === "saving";
    let origSrc = "";   // the original as shown, for the Versions panel
    const verName = (i) => (i < 0 ? "the original" : `Version ${i + 1}`);
    const short = (s) => { s = String(s || ""); return s.length > 48 ? `${s.slice(0, 46)}…` : s; };

    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-ai";
        dlg.innerHTML = `
      <div class="ib-ai-head"><h3>${I.spark}<span>Ask AI</span><small>${esc(m.name)}</small></h3>
        <button type="button" class="lh-btn is-quiet" data-ai="close">Close</button></div>
      <ol class="ib-ai-steps" data-role="steps" aria-label="Steps"></ol>
      <div class="ib-ai-next" data-role="next" role="status" aria-live="polite"></div>
      <div class="ib-ai-main">
        <div class="ib-ai-left">
          <div class="ib-ai-panes">
            <figure class="ib-ai-pane"><figcaption>Now</figcaption>
              <div class="ib-ai-img" data-role="orig"><div class="skeleton"></div></div></figure>
            <figure class="ib-ai-pane is-res"><figcaption>AI result <span data-role="rescap"></span></figcaption>
              <div class="ib-ai-img" data-role="res"></div></figure>
          </div>
          <div class="ib-ai-hist" data-role="hist" hidden></div>
        </div>
        <div class="ib-ai-side">
          <p class="ib-ai-note" data-role="note" hidden></p>
          <div class="ib-ai-use" data-role="use" hidden></div>
          <form class="ib-ai-ask" data-role="ask" novalidate>
            <label class="lh-label ib-ai-q" for="ib-ai-q" data-role="asklabel"></label>
            <div class="ib-ai-base" data-role="from" hidden></div>
            <textarea id="ib-ai-q" rows="3" maxlength="3500"
              placeholder="e.g. Remove the background, or make it a clean line drawing with the injection points shown as small dots"></textarea>
            <div class="ib-ai-acts">
              <button type="submit" class="ff-btn is-primary" data-role="go"></button>
              <span class="ib-ai-status" data-role="status" role="status"></span>
            </div>
            <p class="ib-ai-help">Say <b>what</b> to change and <b>where</b>, e.g. “make the lines darker around the lips”.
              One or two changes at a time works best. Nothing is saved until step 3.</p>
            <div class="ib-ai-group"><span class="ib-ai-gl">Ideas to change</span>
              <div class="ib-ai-sugs">${AI_IDEAS.change.map((s) =>
                `<button type="button" class="ib-tg-sug" data-sug="${esc(s)}">+ ${esc(s)}</button>`).join("")}</div></div>
          </form>
          <div class="ib-ai-group ib-ai-keeps" data-role="keeps">
            <span class="ib-ai-gl">Keep the same <small>tap to switch on · goes with every request and with Try again</small></span>
            <div class="ib-ai-sugs">${AI_IDEAS.keep.map(([k, label]) =>
              `<button type="button" class="ib-ai-keep" data-keepchip="${k}" aria-pressed="false">${I.check}<span>${esc(label)}</span></button>`).join("")}</div>
          </div>
          <details class="ib-ai-how">
            <summary>How this works</summary>
            <ol>
              <li><b>Describe</b> what to change. Switch on <em>Keep the same</em> for anything the AI shouldn't touch.</li>
              <li><b>Check</b> the AI's picture next to the original. Try again or change it more as often as you like: every version stays in Versions until you close this window.</li>
              <li><b>Keep it</b> as a new picture, or put it in place of the original. Nothing is saved until you press the button in this step.</li>
            </ol>
          </details>
          <p class="ib-ai-warn muted">The picture and your request are sent to Google's AI. Don't use this on photos of patients.</p>
        </div>
      </div>`;
    const $d = (s) => dlg.querySelector(s);
    const ta = $d("textarea");

    /* --- the "thinking" messages --- */
    function stopThink() { if (think) { clearInterval(think); think = null; } }
    function startThink(msgs) {
      stopThink();
      const t0 = Date.now();
      const tick = () => {
        const s = Math.floor((Date.now() - t0) / 1000);
        thinkMsg = msgs[Math.min(msgs.length - 1, Math.floor(s / 4))];
        thinkSec = `${s} s`;
        const a = dlg.querySelector('[data-role="thinkmsg"]');
        const b = dlg.querySelector('[data-role="thinksec"]');
        if (a) a.textContent = thinkMsg;
        if (b) b.textContent = thinkSec;
      };
      tick();
      think = setInterval(tick, 1000);
    }

    /* --- drawing --- */
    const stepNow = () => (phase === "done" ? 4 : phase === "choose" || phase === "saving" ? 3
      : phase === "working" || results.length ? 2 : 1);

    function drawSteps() {
      const s = stepNow();
      $d('[data-role="steps"]').innerHTML = STEPS.map(([t, sub], i) => {
        const n = i + 1;
        const done = n < s;
        const on = n === s;
        return `<li class="${done ? "is-done" : on ? "is-on" : ""}"${on ? ' aria-current="step"' : ""}>
          <span class="ib-ai-sn">${done ? I.check : n}</span><span><b>${t}</b><small>${sub}</small></span></li>`;
      }).join("");
    }

    function drawNext() {
      let tone = "todo";
      let text;
      if (errMsg && !busy()) { tone = "bad"; text = esc(errMsg); }
      else if (phase === "working") { tone = "wait"; text = "The AI is working on it. This usually takes 10 to 30 seconds."; }
      else if (phase === "saving") { tone = "wait"; text = "Saving… please keep this window open."; }
      else if (phase === "done") { tone = "done"; text = "Saved. All done."; }
      else if (phase === "choose") {
        text = !keepAs ? "<b>Step 3:</b> choose how to keep the new picture."
          : keepAs === "replace" && used === null ? "Checking which forms use the original…"
          : keepAs === "replace" && used.length && !understood ? "Tick the box to confirm, then press <b>Replace the original</b>."
          : `All set. Press <b>${KEEP_LABEL[keepAs]}</b>.`;
      } else if (results.length && cur < 0) {
        text = "You're looking at the original. <b>Tap a version</b> in Versions to keep it, or describe a change to make a new version from the original.";
      } else if (results.length) {
        text = `<b>Step 2:</b> check Version ${cur + 1}. Happy with it? Press <b>Yes, use Version ${cur + 1}</b>. Not quite? Press <b>Try again</b> or <b>Change it more</b>, or tap another version.`;
      } else if (answer) {
        text = "The AI answered instead of making a picture. Change the request below, then press <b>Generate</b>.";
      } else {
        text = "<b>Step 1:</b> type what the AI should change, or tap an idea. Switch on <b>Keep the same</b> for anything it shouldn't touch. Then press <b>Generate</b>.";
      }
      const icon = { todo: I.chev, wait: spin, done: I.check, bad: "⚠" }[tone];
      const el = $d('[data-role="next"]');
      el.className = `ib-ai-next is-${tone}`;
      el.innerHTML = `${icon}<span>${text}</span>`;
    }

    function drawRes() {
      const r = results[cur];
      const over = busy()
        ? `<div class="ib-ai-think"><span class="ib-ai-orb">${I.spark}</span><b data-role="thinkmsg">${esc(thinkMsg)}</b><small data-role="thinksec">${esc(thinkSec)}</small></div>`
        : phase === "done" ? `<div class="ib-ai-think is-done"><span class="ib-ai-orb">${I.check}</span><b>Saved</b></div>` : "";
      const body = r ? `<img src="${r.src}" alt="Version ${cur + 1}" />`
        : results.length ? `<p class="muted">You're working from the original.<br>Describe a change below to make a new version from it.</p>`
        : `<p class="muted">${answer ? "No new picture this time." : "The AI's picture will show here."}</p>`;
      $d('[data-role="res"]').innerHTML = (busy() && !r ? "" : body) + over;   // nothing behind the "thinking" spark
      $d('[data-role="rescap"]').textContent = r ? `Version ${cur + 1} · from ${verName(r.parent)}` : "";
    }

    // Every version so far. Tapping one shows it, makes it the starting point for the next request, and is what gets kept.
    function drawHist() {
      const hist = $d('[data-role="hist"]');
      hist.hidden = !results.length;
      if (!results.length) { hist.innerHTML = ""; return; }
      const dis = busy() ? " disabled" : "";
      const card = (i, src, title, tip) => `<button type="button" class="ib-ai-ver${i === cur ? " is-on" : ""}" data-pick="${i}"
          aria-pressed="${i === cur}" title="${esc(tip)}"${dis}>
          <span class="ib-ai-vimg">${src ? `<img src="${src}" alt="" />` : ""}</span><span class="ib-ai-vt"><b>${title}</b></span></button>`;
      hist.innerHTML = `<div class="ib-ai-vhead"><b>Versions</b><span class="muted">Tap one to look at it, change it more, or keep it.</span></div>
        <div class="ib-ai-vlist">${card(-1, origSrc ? esc(origSrc) : "", "Original", "As it is now")}${results.map((x, i) =>
          card(i, x.src, `Version ${i + 1}`, `“${x.prompt}” (from ${verName(x.parent)})`)).join("")}</div>`;
    }

    // Above the request box: what the next request changes
    function drawBase() {
      const el = $d('[data-role="from"]');
      el.hidden = !results.length;
      if (!results.length) { el.innerHTML = ""; return; }
      const r = results[cur];
      const pic = r ? `<img src="${r.src}" alt="" />` : origSrc ? `<img src="${esc(origSrc)}" alt="" />` : "";
      el.innerHTML = `<span class="ib-ai-vimg is-sm">${pic}</span>
        <span>Your next request changes <b>${cur >= 0 ? `Version ${cur + 1}` : "the original"}</b>.</span>
        ${cur >= 0 ? `<button type="button" class="lh-btn is-quiet" data-pick="-1"${phase === "working" ? " disabled" : ""}>Start from the original instead</button>` : ""}`;
    }
    
    function drawNote() {
      const r = results[cur];
      const note = answer || (r && r.text) || "";
      const el = $d('[data-role="note"]');
      el.hidden = !note || phase === "choose" || phase === "saving" || phase === "done";
      el.textContent = note ? `AI: ${note}` : "";
    }

    function reviewHtml() {
      const dis = busy() ? " disabled" : "";
      if (cur < 0) {
        return `<p class="ib-ai-small muted">You're looking at the original. Tap a version in Versions to keep it,
          or describe a change below to make a new version from the original.</p>`;
      }
      const r = results[cur];
      const v = `Version ${cur + 1}`;
      return `<span class="ib-ai-q"><span class="ib-ai-sn">2</span>Happy with ${v}?</span>
        <p class="ib-ai-made">Made from ${verName(r.parent)}: <em>“${esc(short(r.prompt))}”</em></p>
        <div class="ib-ai-use-row">
          <button type="button" class="ff-btn is-primary${phase === "review" ? " is-next" : ""}" data-ai="use"${dis}>${I.check}<span>Yes, use ${v}</span></button>
          <button type="button" class="ff-btn" data-ai="again" title="Another take of the same request, with the Keep the same chips switched on now"${dis}>↻ Try again</button>
          ${askOpen ? "" : `<button type="button" class="ff-btn" data-ai="more"${dis}>${I.pencil}<span>Change it more</span></button>`}
        </div>
        <ul class="ib-ai-checks">
          <li>Is the change what you asked for?</li>
          <li>Has anything else changed that shouldn't have? Switch on a <em>Keep the same</em> chip below, then press <b>Try again</b>.</li>
          <li>Is any text spelled correctly?</li>
        </ul>`;
    }
    function chooseHtml() {
      const dis = phase !== "choose" ? " disabled" : "";
      const opt = (k, title, sub, extra = "") => `<button type="button" role="radio" aria-checked="${keepAs === k}"
        class="ib-ai-opt${keepAs === k ? " is-on" : ""}${!keepAs && phase === "choose" ? " is-next" : ""}${extra}" data-keep="${k}"${dis}>
        <span class="ib-ai-radio" aria-hidden="true"></span><span><strong>${title}</strong><small>${sub}</small></span></button>`;
      let detail = "";
      if (keepAs === "version" || keepAs === "new") {
        detail = `<label class="lh-field"><span class="lh-label">${keepAs === "version" ? "Name for this version" : "Name for the new picture"}</span>
            <input type="text" data-role="newname" maxlength="110" value="${esc(newName)}"${dis} /></label>
          <p class="muted ib-ai-small">${keepAs === "version"
            ? `Grouped with “${esc(m.name)}”${tagsOf(m).length ? ", with the same tags" : ""}. The folder still shows one picture: click it to see every version.`
            : `Saved in the same folder as its own picture${tagsOf(m).length ? ", with the same tags" : ""}.`}</p>`;
      } else if (keepAs === "replace") {
        const names = used ? used.slice(0, 3).map((t) => t.title).join(", ") + (used.length > 3 ? ` and ${used.length - 3} more` : "") : "";
        detail = `<div class="ib-ai-warnbox">
            ${used === null ? `<p>${spin} Checking which forms use this picture…</p>`
              : used.length ? `<p><b>Used in ${plural(used.length, "place")}:</b> ${esc(names)}.</p>` : "<p>Nothing in the portal uses this picture.</p>"}
            <p>Every form and email using “${esc(m.name)}” will show the new picture from now on, including completed forms when they're opened.
              The original is kept as an earlier version.</p>
            ${used && used.length ? `<label class="ib-ai-ok"><input type="checkbox" data-role="understood"${understood ? " checked" : ""}${dis} />
              I understand completed forms will show the new picture</label>` : ""}
          </div>`;
      }
      const ready = keepAs === "version" || keepAs === "new" || (keepAs === "replace" && used !== null && (!used.length || understood));
      return `<span class="ib-ai-q"><span class="ib-ai-sn">3</span>How should Version ${cur + 1} be kept?</span>
        <div class="ib-ai-choose" role="radiogroup" aria-label="How to keep the new picture">
          ${opt("version", "Save as a version", "Recommended. Grouped with the original: the folder shows one picture, click it to see both.")}
          ${opt("new", "Save as a separate picture", "Shows as its own picture in the folder. The original stays as it is.")}
          ${opt("replace", "Replace the original", "Forms and emails that use it will show the new picture.", " is-warn")}
        </div>
        ${detail ? `<div class="ib-ai-detail">${detail}</div>` : ""}
        <p class="ib-ai-small muted">${keepAs
          ? "After saving, this window closes and the picture shows in the Image Bank straight away."
          : "Not sure? Choose <b>Save as a version</b>. Nothing that uses the original changes, and you can take it out of the group later."}</p>
        <div class="ib-ai-keepacts">
          <button type="button" class="lh-btn is-quiet" data-ai="back"${dis}>← Back to the picture</button>
          ${keepAs ? `<button type="button" class="ff-btn ${keepAs === "replace" ? "ib-ai-danger" : "is-primary"}${ready && phase === "choose" ? " is-next" : ""}"
            data-ai="save"${ready && phase === "choose" ? "" : " disabled"}>${phase === "saving" ? `${spin}Saving…` : KEEP_LABEL[keepAs]}</button>` : ""}
        </div>`;
    }


    function drawUse() {
      const use = $d('[data-role="use"]');
      use.hidden = !results.length;
      use.innerHTML = !results.length ? "" : phase === "choose" || phase === "saving" || phase === "done" ? chooseHtml() : reviewHtml();
    }

    function drawAsk() {
      const stepThree = phase === "choose" || phase === "saving" || phase === "done";
      $d('[data-role="ask"]').hidden = stepThree || !askOpen;
      $d('[data-role="keeps"]').hidden = stepThree;
      const working = phase === "working";
      ta.readOnly = working;
      const go = $d('[data-role="go"]');
      go.disabled = working;
      go.innerHTML = working ? `${spin}<span>Working…</span>` : `${I.spark}<span>${results.length ? "Generate again" : "Generate"}</span>`;
      const typed = ta.value.trim().length >= 3;
      go.classList.toggle("is-next", phase === "ask" && typed);
      ta.classList.toggle("is-next", phase === "ask" && !typed);
      $d('[data-role="asklabel"]').innerHTML = results.length ? "Describe the next change"
        : '<span class="ib-ai-sn">1</span>What should the AI change?';
      dlg.querySelectorAll("[data-sug]").forEach((x) => { x.disabled = working; });
      dlg.querySelectorAll("[data-keepchip]").forEach((x) => {
        const on = keeps.has(x.dataset.keepchip);
        x.disabled = working;
        x.classList.toggle("is-on", on);
        x.setAttribute("aria-pressed", String(on));
      });
      const st = $d('[data-role="status"]');
      st.textContent = phase === "ask" || phase === "review" ? errMsg : "";
      st.classList.toggle("is-bad", !!errMsg);
    }

    function draw() {
      drawSteps();
      drawNext();
      drawRes();
      drawHist();
      drawBase();
      drawNote();
      drawUse();
      drawAsk();
    }

    /* --- doing --- */
    // ask: what's sent to the AI (the request plus any "Keep the same"). prompt: the request as typed, for the Versions panel.
    // parent: the version it starts from (-1 = the original).
    async function run(ask, prompt, parent) {
      if (busy()) return;
      const src = parent >= 0 ? results[parent] : orig;
      if (!src) { errMsg = "The picture is still loading. Try again in a moment."; draw(); return; }
      errMsg = "";
      phase = "working";
      startThink(THINK_GEN);
      draw();
      try {
        const r = await bankAskAi({ prompt: ask, mime: src.mime, data: src.data, name: m.name });
        if (!dlg.isConnected) return;
        if (r.image) {
          results.push({ src: `data:${r.image.mime};base64,${r.image.data}`, mime: r.image.mime, data: r.image.data,
            text: r.text, ask, prompt, parent });
          cur = results.length - 1;
          answer = "";
          askOpen = false;   // step 2: the request box folds away until "Change it more"
        } else {
          answer = r.text || "The AI answered without making a new picture.";
        }
      } catch (err) {
        errMsg = bankError(err);
      } finally {
        stopThink();
        if (dlg.isConnected) {
          phase = results.length ? "review" : "ask";
          draw();
          if (!errMsg) $d(".ib-ai-panes").scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
      }
    }


    async function keep() {
      const r = results[cur];
      if (!r || phase !== "choose" || !keepAs) return;
      errMsg = "";
      phase = "saving";
      startThink(THINK_SAVE);
      draw();
      try {
        if (keepAs === "replace") {
          const file = await dataUrlFile(r.src, m.name);
          const out = await bankReplace(m.id, file);
          Object.assign(m, out.image);
          m.localThumb = URL.createObjectURL(file);
          render();
          showToast("Picture replaced");
        } else {
          const asVer = keepAs === "version";
          const leadId = m.stackOf || m.id;   // a version saved from inside a group joins that group
          const file = await dataUrlFile(r.src, newName.trim() || `${base} (AI)`);
          const out = await bankUpload(m.folderId || "", file, { tags: tagsOf(m), stackOf: asVer ? leadId : "" });
          out.image.localThumb = URL.createObjectURL(file);
          if (asVer) {
            const lead = state.images.find((x) => x.id === leadId);   // its tile's version count goes up by one
            if (lead) { lead.stackN = (lead.stackN || 0) + 1; render(); }
          } else if (!state.searching && state.folderId === (m.folderId || "")) {
            state.images.push(out.image);
            state.images.sort(byName);
            render();
          }
          if (tagsOf(m).length) refreshTags();
          showToast(asVer ? `Saved as a version of “${m.name}”. Click the picture to see both.` : `Saved as “${out.image.name}”`);
        }
        saved = true;
        stopThink();
        phase = "done";
        draw();
        setTimeout(() => { if (dlg.open) dlg.close(); }, 1200);
      } catch (err) {
        stopThink();
        errMsg = bankError(err);
        phase = "choose";
        draw();
      }
    }

    function leaveOk() {
      if (phase === "saving") return false;
      if (phase === "working") return confirm("The AI is still working. Close anyway?");
      return saved || !results.length || confirm("Close without keeping the AI's picture?");
    }

    /* --- events --- */
    dlg.addEventListener("cancel", (e) => { if (!leaveOk()) e.preventDefault(); });
    dlg.addEventListener("close", () => { stopThink(); dlg.remove(); });
    ta.addEventListener("input", () => { if (errMsg) { errMsg = ""; drawNext(); } drawAsk(); });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $d('[data-role="go"]').click(); }
    });
    dlg.addEventListener("input", (e) => { if (e.target.matches('[data-role="newname"]')) newName = e.target.value; });
    dlg.addEventListener("change", (e) => {
      if (e.target.matches('[data-role="understood"]')) { understood = e.target.checked; draw(); }
    });
    dlg.addEventListener("click", (e) => {
      const t = e.target;
      const sug = t.closest("[data-sug]");
      if (sug) {
        if (sug.disabled) return;
        const was = ta.value.trim();
        ta.value = was ? `${was.replace(/[.,;]$/, "")}, ${sug.dataset.sug.toLowerCase()}` : sug.dataset.sug;
        ta.focus();
        drawAsk();
        return;
      }
      const kc = t.closest("[data-keepchip]");
      if (kc) {
        if (kc.disabled) return;
        const k = kc.dataset.keepchip;
        if (keeps.has(k)) keeps.delete(k); else keeps.add(k);
        drawAsk();
        return;
      }
      const pick = t.closest("[data-pick]");
      if (pick) {
        if (pick.disabled) return;
        cur = Number(pick.dataset.pick);
        answer = "";
        errMsg = "";
        if (cur < 0) { askOpen = true; if (phase === "choose") phase = "review"; }   // the original can't be "kept": describe a change instead
        draw();
        return;
      }
      const kp = t.closest("[data-keep]");
      if (kp) {
        if (kp.disabled) return;
        keepAs = kp.dataset.keep;
        errMsg = "";
        if (keepAs === "replace" && used === null) {
          formsUsing([m]).then((u) => { used = u; if (dlg.isConnected) draw(); });
        }
        draw();
        if (keepAs !== "replace") { const inp = $d('[data-role="newname"]'); if (inp) { inp.focus(); inp.select(); } }
        return;
      }
      const b = t.closest("[data-ai]");
      if (!b || b.disabled) return;
      const a = b.dataset.ai;
      if (a === "close") { if (leaveOk()) dlg.close(); }
      else if (a === "again" && results[cur]) { const r = results[cur]; run(compose(r.prompt), r.prompt, r.parent); }
      else if (a === "more") {
        askOpen = true;
        draw();
        ta.focus();
        $d('[data-role="ask"]').scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
      else if (a === "use") { phase = "choose"; errMsg = ""; draw(); $d('[data-role="use"]').scrollIntoView({ block: "nearest", behavior: "smooth" }); }
      else if (a === "back") { phase = "review"; errMsg = ""; draw(); }
      else if (a === "save") keep();
    });
    $d('[data-role="ask"]').addEventListener("submit", (e) => {
      e.preventDefault();
      if (busy()) return;
      const prompt = ta.value.trim();
      if (prompt.length < 3) { errMsg = "Type what you'd like the AI to change first."; draw(); ta.focus(); return; }
      run(compose(prompt), prompt, cur);
    });

    document.body.appendChild(dlg);
    draw();
    dlg.showModal();
    ta.focus();
    bankImage(m.id)
      .then(async (src) => {
        if (!dlg.isConnected) return;
        $d('[data-role="orig"]').innerHTML = `<img src="${esc(src)}" alt="${esc(m.name)}" />`;
        origSrc = src;
        orig = await forAi(src);
      })
      .catch((err) => {
        if (dlg.isConnected) $d('[data-role="orig"]').innerHTML = `<p class="ib-empty is-error">${esc(bankError(err))}</p>`;
      });
  }


  // Everywhere these pictures are used: forms, blocks, task emails, aftercare, Skin Script and marketing emails
  async function formsUsing(items) {
    try {
      return (await bankUsage(items, { force: true })).places;
    } catch (err) {
      console.warn("Couldn't check where these images are used:", err);
      return [];
    }
  }

  async function trash(kind, ids) {
    let items = itemsOf(kind, ids);
    if (!items.length) return;
    const tiles = items.length;
    if (kind === "image" && items.some((x) => x.stackN)) {
      // A grouped picture: every version goes with it
      try { items = (await Promise.all(items.map((x) => (x.stackN ? bankStack(x.id) : [x])))).flat(); }
      catch (err) { showToast(bankError(err)); return; }
    }
    const one = items.length === 1;
    let message = kind === "folder"
      ? `Everything inside ${one ? `“${items[0].name}”` : "these folders"} is removed from the Image Bank too. Forms and emails already using these pictures keep showing them.`
      : `${one ? "It's" : "They're"} removed from the Image Bank. Forms and emails already using ${one ? "it keep showing it" : "them keep showing them"}.`;
    if (kind === "image") {
      const used = await formsUsing(items);
      if (used.length) {
        const names = used.slice(0, 3).map((t) => t.title).join(", ") + (used.length > 3 ? ` and ${used.length - 3} more` : "");
        message = `${one ? "It's" : "Some are"} used in ${plural(used.length, "place")}: ${names}. ${message}`;
      }
    }
    if (items.length > tiles) message = `Every version in the group is deleted (${plural(items.length, "picture")}). ${message}`;
    const title = one ? `Delete “${items[0].name}”?` : `Delete ${plural(items.length, kind === "folder" ? "folder" : "picture")}?`;
    const ok = await confirmDialog({ title, message, confirmLabel: "Delete", tone: "danger" });
    if (!ok) return;
    const gone = new Set();
    let lastErr = null;
    for (const x of items) {
      try { await bankTrash(x.id, kind); gone.add(x.id); } catch (err) { lastErr = err; }
    }
    if (kind === "folder") state.folders = state.folders.filter((x) => !gone.has(x.id));
    else state.images = state.images.filter((x) => !gone.has(x.id));
    gone.forEach((id) => state.sel.delete(id));
    render();
    if (kind === "image") { refreshTags(); loadUse(); }   // the Not used count goes down straight away
    if (lastErr) showToast(`${gone.size ? `${gone.size} deleted. ` : ""}${bankError(lastErr)}`);
    else showToast("Deleted from the Image Bank");
  }

  function preview(m) {
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-preview";
    dlg.innerHTML = `
      <div class="ib-prev-head"><strong title="${esc(m.name)}">${esc(m.name)}</strong>
        <div class="ib-prev-acts">
          <button type="button" class="lh-btn" data-act="info">${I.info}<span>Details</span></button>
          <button type="button" class="lh-btn is-quiet" data-act="close">Close</button>
        </div></div>
      <div class="ib-prev-body"><div class="skeleton" style="height:320px;width:100%;border-radius:10px"></div></div>`;
    dlg.querySelector('[data-act="close"]').addEventListener("click", () => dlg.close());
    dlg.querySelector('[data-act="info"]').addEventListener("click", () => infoDialog(m));
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener("close", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
    bankImage(m.id)
      .then((src) => { dlg.querySelector(".ib-prev-body").innerHTML = `<img src="${esc(src)}" alt="${esc(m.name)}" />`; })
      .catch((err) => { dlg.querySelector(".ib-prev-body").innerHTML = `<p class="ib-empty is-error">${esc(bankError(err))}</p>`; });
  }

  /* ---------- Uploading ---------- */
  function uploadRow(name) {
    const row = document.createElement("div");
    row.className = "ib-up";
    row.innerHTML = `<span class="ib-up-name">${esc(name)}</span><span class="ib-up-st">Uploading…</span>`;
    $('[data-role="uploads"]').appendChild(row);
    const st = row.querySelector(".ib-up-st");
    return {
      done() { row.classList.add("is-done"); st.textContent = "Uploaded"; setTimeout(() => row.remove(), 2500); },
      fail(msg) { row.classList.add("is-failed"); st.textContent = msg; setTimeout(() => row.remove(), 8000); },
    };
  }

  async function uploadFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    if (state.photos && !state.searching) { uploadPhotos(files); return; }   // a patient photos folder: details for each photo
    const target = state.folderId;
    for (const file of files) {
      const row = uploadRow(file.name);
      try {
        const r = await bankUpload(target, file);
        row.done();
        r.image.localThumb = URL.createObjectURL(file); // show it straight away
        if (state.folderId === target && !state.searching) {
          state.images.push(r.image);
          state.images.sort(byName);
          render();
        }
      } catch (err) {
        console.error("Upload failed:", err);
        row.fail(bankError(err));
      }
    }
  }

  /* ---------- Moving by drag and drop ---------- */
  let drag = null;   // { kind, ids }
  const dropAt = (e) => { const t = e.target.closest && e.target.closest("[data-drop]"); return t && host.contains(t) ? t : null; };
  // t: the folder tile or name being dropped on. Photos only go into patient photos folders; pictures never do.
  const canDrop = (t) => !!drag && !(drag.kind === "folder" && drag.ids.includes(t.dataset.drop))
    && (drag.kind === "photo" ? t.dataset.pf === "1" : drag.kind !== "image" || t.dataset.pf !== "1");
  const clearDrop = () => host.querySelectorAll(".is-drop").forEach((x) => x.classList.remove("is-drop"));
  function endDrag() {
    drag = null;
    clearDrop();
    grid.querySelectorAll(".is-dragged").forEach((x) => x.classList.remove("is-dragged"));
  }

  if (dragOk) {
    host.addEventListener("dragstart", (e) => {
      const tile = e.target.closest && e.target.closest("[data-tile][draggable]");
      if (!tile || !e.dataTransfer) return;
      closeMenu();
      const kind = tile.dataset.tile;
      const id = tile.dataset.id;
      const ids = kind === "image" && state.sel.has(id) ? [...state.sel] : [id];
      drag = { kind, ids };
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("application/x-image-bank", ids.join(","));   // Firefox needs some data to drag
      if (ids.length > 1) {
        const ghost = document.createElement("div");
        ghost.className = "ib-ghost";
        ghost.textContent = `Moving ${plural(ids.length, "picture")}`;
        document.body.appendChild(ghost);
        e.dataTransfer.setDragImage(ghost, 16, 16);
        setTimeout(() => ghost.remove(), 0);
      }
      requestAnimationFrame(() => ids.forEach((x) => {
        const el = grid.querySelector(`[data-tile][data-id="${CSS.escape(x)}"]`);
        if (el) el.classList.add("is-dragged");
      }));
    });
    host.addEventListener("dragover", (e) => {
      if (!drag) return;
      const t = dropAt(e);
      if (!t || !canDrop(t)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!t.classList.contains("is-drop")) { clearDrop(); t.classList.add("is-drop"); }
    });
    host.addEventListener("dragleave", (e) => {
      const t = dropAt(e);
      if (t && !t.contains(e.relatedTarget)) t.classList.remove("is-drop");
    });
    host.addEventListener("drop", (e) => {
      if (!drag) return;
      const t = dropAt(e);
      const ok = !!t && canDrop(t);
      const d = drag;
      endDrag();
      if (!ok) return;
      e.preventDefault();
      e.stopPropagation();
      if (d.kind === "photo") movePhotos(d.ids, t.dataset.drop);
      else doMove(d.kind, d.ids, t.dataset.drop);
    });
    host.addEventListener("dragend", endDrag);
  }

  /* ---------- Events ---------- */
  host.addEventListener("click", (e) => {
    const t = e.target;
    const mb = t.closest("[data-menu]");
    if (mb) { openMenu(mb); return; }
    const vb = t.closest("[data-view]");
    if (vb) { setView(vb.dataset.view); return; }
    const ub = t.closest("[data-uses]");
    if (ub) { openUses(ub); return; }
    if (t.closest(".ib-check")) return;   // the tick box looks after itself (change event)
    const openBtn = t.closest("[data-open]");
    if (openBtn) { open(openBtn.dataset.open); return; }
    const phBtn = t.closest("[data-photo]");
    if (phBtn) {
      const p = (state.pics || []).find((x) => x.id === phBtn.dataset.photo);
      if (p) openPhoto(p, { onChange: () => loadPics(), showcase, related: state.pics || [] });
      return;
    }
    const imgBtn = t.closest("[data-img]");
    if (imgBtn) {
      const m = state.images.find((x) => x.id === imgBtn.dataset.img);
      if (!m) return;
      if (selectable && state.sel.size) {   // while selecting, a click ticks or unticks
        if (state.sel.has(m.id)) state.sel.delete(m.id); else state.sel.add(m.id);
        render();
        return;
      }
      if (m.stackN) { stackView(m); return; }   // a grouped picture: see every version
      if (picking && onPick) { onPick({ id: m.id, name: m.name }); return; }
      preview(m);
      return;
    }
    const un = t.closest("[data-unused]");
    if (un) { state.unused = !state.unused; renderTags(); runSearch(qInput.value.trim()); return; }
    const pfd = t.closest("[data-pfdrop]");
    if (pfd) {
      const g = pfd.dataset.pfdrop;
      state.pfOpen = state.pfOpen === g ? "" : g;
      state.pfFind = "";
      renderTags();
      const first = tagRow.querySelector(".ib-pfd-pop [data-pffind], .ib-pfd-pop input:not(:disabled)");
      if (first) first.focus();
      return;
    }
    const pfb = t.closest("[data-pfg]");
    if (pfb) {
      if (pfb.disabled) return;
      const g = pfb.dataset.pfg;
      const k = pfb.dataset.pfv;
      const inPop = !!pfb.closest(".ib-pfd-pop");
      if (state.pf[g].has(k)) state.pf[g].delete(k); else state.pf[g].add(k);
      render();
      if (inPop) {   // the list stays open, with the same tick box still focused
        const again = tagRow.querySelector(`.ib-pfd-pop [data-pfv="${CSS.escape(k)}"]`);
        if (again) again.focus();
      }
      return;
    }
    if (t.closest("[data-pfclear]")) { Object.values(state.pf).forEach((s) => s.clear()); state.pfOpen = ""; render(); return; }
    const tf = t.closest("[data-tagf]");
    if (tf) { state.tag = tf.dataset.tagf; renderTags(); runSearch(qInput.value.trim()); return; }
    const sa = t.closest("[data-sact]");
    if (sa) {
      const ids = [...state.sel];
      const a = sa.dataset.sact;
      if (a === "move") chooseMove("image", ids);
      else if (a === "tags") editTags(ids);
      else if (a === "group") groupWith(ids);
      else if (a === "trash") trash("image", ids);
      else if (a === "all") { state.images.forEach((m) => state.sel.add(m.id)); render(); }
      else if (a === "none") { state.sel.clear(); render(); }
      return;
    }
    const act = t.closest("[data-act]");
    if (!act) return;
    if (act.dataset.act === "mkdir") makeFolder();
    else if (act.dataset.act === "compose") createBa();
    else if (act.dataset.act === "more") loadMore();
    else if (act.dataset.act === "clear" || act.dataset.act === "retry") open(state.folderId);
  });

  host.addEventListener("change", (e) => {
    if (e.target.matches && e.target.matches('[data-role="pfile"]')) { uploadPhotos(e.target.files); e.target.value = ""; return; }
    const cb = e.target.closest && e.target.closest("[data-sel]");
    if (!cb) return;
    if (cb.checked) state.sel.add(cb.dataset.sel); else state.sel.delete(cb.dataset.sel);
    const tile = cb.closest(".ib-tile");
    if (tile) tile.classList.toggle("is-sel", cb.checked);
    renderSel();
  });

  // Filter drop-downs: Find narrows the list; a click anywhere else, or Esc, closes it
  host.addEventListener("input", (e) => {
    if (!e.target.matches || !e.target.matches("[data-pffind]")) return;
    state.pfFind = e.target.value.trim().toLowerCase();
    tagRow.querySelectorAll(".ib-pfd-opt").forEach((o) => { o.hidden = !!state.pfFind && !o.dataset.pfname.includes(state.pfFind); });
  });
  const pfAway = (e) => {
    if (!host.isConnected) { document.removeEventListener("pointerdown", pfAway, true); return; }
    if (state.pfOpen && !(e.target.closest && e.target.closest(".ib-pfd"))) { state.pfOpen = ""; renderTags(); }
  };
  document.addEventListener("pointerdown", pfAway, true);
  tagRow.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !state.pfOpen) return;
    e.preventDefault();
    e.stopPropagation();
    const g = state.pfOpen;
    state.pfOpen = "";
    renderTags();
    const b = tagRow.querySelector(`[data-pfdrop="${g}"]`);
    if (b) b.focus();
  });

  let searchTimer = null;
  qInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => runSearch(qInput.value.trim()), 150);
  });

  if (canEdit) {
    const fileInput = $('[data-role="file"]');
    fileInput.addEventListener("change", () => { uploadFiles(fileInput.files); fileInput.value = ""; });

    const area = $('[data-role="area"]');
    let depth = 0;
    area.addEventListener("dragenter", (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) { depth++; area.classList.add("is-dragging"); }
    });
    area.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) area.classList.remove("is-dragging"); });
    area.addEventListener("dragover", (e) => { if (area.classList.contains("is-dragging")) e.preventDefault(); });
    area.addEventListener("drop", (e) => {
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault();
      depth = 0;
      area.classList.remove("is-dragging");
      uploadFiles(e.dataTransfer.files);
    });
  }

  open(start || "");
  refreshTags();
  return { reload: () => { open(state.folderId); refreshTags(); } };
}

/* ===================== The Image Bank page ===================== */

// Sidebar shortcuts into the Image Bank: #/image-bank/<shortcut>, or #/image-bank/<folder id>.
// match: the start of the folder's name (capitals, spaces and punctuation don't matter)
const SHORTCUTS = {
  "patient-photos": {
    title: "Before/After Gallery", match: "BEFORE and AFTER Photos",
    blurb: "Before and after photos, kept in the Image Bank. Check the consent forms in Timely and Team App before using a photo.",
  },
};
const folderKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();


// Which folder to open first: { id, shortcut, missing }
async function startFolder() {
  const key = decodeURIComponent((String(location.hash || "").replace(/^#\/image-bank\/?/, "").split(/[/?]/)[0]) || "");
  if (!key) return { id: "", shortcut: null, missing: false };
  const sc = SHORTCUTS[key] || null;
  try {
    const tree = await bankFolders();   // every folder, top level first
    if (sc) {
      const want = folderKey(sc.match);
      const hit = tree.filter((f) => folderKey(f.name).startsWith(want)).sort((a, b) => a.depth - b.depth)[0];
      return { id: hit ? hit.id : "", shortcut: sc, missing: !hit };
    }
    const ok = tree.some((f) => f.id === key);
    return { id: ok ? key : "", shortcut: null, missing: !ok };
  } catch (err) {
    console.warn("Image Bank: start folder not found:", err);
    return { id: "", shortcut: sc, missing: true };
  }
}

export async function mountImageBank(container, { isAdmin = false } = {}) {
  const [editOk, start] = await Promise.all([isAdmin ? true : bankCanEdit(), startFolder()]);
  const canEdit = isAdmin || editOk;
  const sc = start.shortcut;
  const root = document.createElement("section");
  root.className = "page wide";
  root.innerHTML = `
    ${sc ? '<a class="back-link" href="#/image-bank">← Image Bank</a>' : '<a class="back-link" href="#/forms">← Form Builder</a>'}
    <div class="fb-head">
      <div>
        <h2>${sc ? esc(sc.title) : "Image Bank"}</h2>
        ${sc ? "" : `<p class="muted">Diagrams and model pictures for your forms and emails, stored securely in the portal.${
          canEdit ? " Drag images onto the page to upload them, and drag pictures onto folders to move them."
            : " Only Admins and staff who build forms can add or change images."}</p>`}
      </div>
    </div>
    <div data-role="move"></div>
    <div data-role="bank"></div>`;
  container.replaceChildren(root);
  // Patient Photos page: a gallery only (no uploading, moving or menus). Everything is still in Form Builder → Image Bank.
  const bank = createBank(root.querySelector('[data-role="bank"]'), { mode: "manage", canEdit: canEdit && !sc, start: start.id, showcase: !!sc });
  if (start.missing) {
    showToast(sc ? `The ${sc.title} folder couldn't be found. It may have been renamed, so the whole Image Bank is showing.`
      : "That folder couldn't be found, so the whole Image Bank is showing.");
  }
  if (isAdmin && !sc) setupMove(root.querySelector('[data-role="move"]'), bank);
}

// Admins: move pictures from the Google Drive Image Bank (safe to run again)
async function setupMove(box, bank) {
  let stats;
  try { stats = await bankStats(); } catch (err) { console.warn("Image Bank stats failed:", err); return; }
  if (!box.isConnected) return;
  box.innerHTML = !stats.fromDrive ? `
    <div class="ib-move">
      <div>
        <strong>Move your pictures from Google Drive</strong>
        <p>Copies every folder and picture from the Google Drive Image Bank into the portal, so it opens instantly.
          Forms and emails that already use them keep working. Nothing is deleted from Google Drive.</p>
      </div>
      <button type="button" class="ff-btn is-primary" data-act="move">Move Image Bank to Firebase</button>
    </div>` : `
    <div class="ib-move is-small">
      <span>${stats.fromDrive} picture${stats.fromDrive === 1 ? "" : "s"} moved from Google Drive.</span>
      <button type="button" class="lh-btn is-quiet" data-act="move">Check Google Drive for pictures not moved yet</button>
    </div>`;

  box.onclick = async (e) => {
    const btn = e.target.closest('[data-act="move"]');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    const card = box.firstElementChild;
    const status = document.createElement("div");
    status.className = "ib-move-status";
    card.appendChild(status);
    const stay = (ev) => { ev.preventDefault(); ev.returnValue = ""; };
    window.addEventListener("beforeunload", stay);
    try {
      const res = await migrateFromDrive((p) => {
        if (!status.isConnected) return;
        status.innerHTML = p.stage === "scan"
          ? "Looking through Google Drive…"
          : `<div class="ib-move-bar"><span style="width:${p.total ? Math.round((p.done / p.total) * 100) : 100}%"></span></div>
             ${p.done} of ${p.total} picture${p.total === 1 ? "" : "s"} copied${p.failed ? ` · ${p.failed} couldn't be copied` : ""}`;
      });
      showToast(res.moved || res.folders
        ? `Moved ${res.moved} picture${res.moved === 1 ? "" : "s"} and ${res.folders} folder${res.folders === 1 ? "" : "s"}${res.failed ? `. ${res.failed} couldn't be copied: try again` : ""}.`
        : res.failed ? `${res.failed} picture${res.failed === 1 ? "" : "s"} couldn't be copied. Try again.` : "Everything is already moved.");
      bank.reload();
      setupMove(box, bank);
    } catch (err) {
      console.error("Move from Google Drive failed:", err);
      status.textContent = bankError(err);
      btn.disabled = false;
    } finally {
      window.removeEventListener("beforeunload", stay);
    }
  };
}

/* ===================== Picker (used by the Image field) ===================== */

// Resolves with { id, name } or null if cancelled
export function openImagePicker({ isAdmin = false } = {}) {
  return new Promise((resolve) => {
    let picked = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-picker";
    dlg.innerHTML = `
      <div class="ib-picker-head"><h3>Choose an image</h3>
        <button type="button" class="lh-btn is-quiet" data-act="close">Cancel</button></div>
      <div class="ib-picker-body"></div>`;
    document.body.appendChild(dlg);
    dlg.querySelector('[data-act="close"]').addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => { dlg.remove(); resolve(picked); });
    dlg.showModal();
    (isAdmin ? Promise.resolve(true) : bankCanEdit()).then((canEdit) => {
      if (!dlg.isConnected) return;
      createBank(dlg.querySelector(".ib-picker-body"), {
        mode: "pick", canEdit, onPick: (img) => { picked = img; dlg.close(); },
      });
    });
  });
}
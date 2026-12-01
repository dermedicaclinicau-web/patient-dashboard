// Treatment groups (Form Builder → Form settings): rename, recolour, reorder, add and remove them.
// Saved once in form_settings/groups (records.js), so the patient's page, Create Consent / Create Tx and online forms
// all follow. Each group keeps its key, so renaming never changes a saved form.
import { esc } from "./form-fields.js";
import { groupSettings, saveGroups, loadGroups, newGroupKey } from "./records.js";

const SWATCHES = ["#f59e0b", "#06b6d4", "#ec4899", "#10b981", "#8b5cf6", "#f97316", "#6366f1", "#ef4444", "#0ea5e9", "#84cc16", "#a855f7", "#64748b"];
const same = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
const nextColor = (list) => {
  const used = new Set(list.filter((g) => !g.removed).map((g) => g.color));
  return SWATCHES.find((c) => !used.has(c)) || SWATCHES[0];
};
const saveErr = (ex) => (ex && ex.code === "permission-denied"
  ? "Not saved. Check the Firestore rule for form_settings/groups has been published."
  : (ex && !ex.code && ex.message) || "Couldn't save. Try again.");

/** "Other… (a new group)": asks what it is. Resolves { newKey, title }, or null if cancelled. */
export async function openNewGroupDialog({ staff } = {}) {
  injectCss();
  await loadGroups();
  let color = nextColor(groupSettings());
  return new Promise((resolve) => {
    let result = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog fg-dlg";
    dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>New treatment group</h3>
        <p>It's added for every form, so it's in the list next time. Saved forms in it are listed under this name on the patient's page.</p></div>
      <label class="lh-field"><span class="lh-label">What is it?</span>
        <input type="text" data-f="name" maxlength="60" placeholder="Hair restoration" /></label>
      <div class="lh-field"><span class="lh-label">Colour</span><div class="fg-sw" data-role="sw"></div></div>
      <label class="lh-field"><span class="lh-label">Words in a form's name that mean this group (optional)</span>
        <input type="text" data-f="words" maxlength="300" placeholder="hair, prp, scalp" />
        <small class="fe-note">Forms set to Automatic whose name has one of these words go in this group.</small></label>
      <p class="lh-error" data-role="err" hidden></p>
      <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-act="no">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Add group</button></div></form>`;
    const sw = dlg.querySelector('[data-role="sw"]');
    const drawSw = () => {
      sw.innerHTML = SWATCHES.map((c) => `<button type="button" data-sw="${c}" class="${c === color ? "is-on" : ""}" style="background:${c}" aria-label="Colour ${c}" aria-pressed="${c === color}"></button>`).join("");
    };
    drawSw();
    sw.addEventListener("click", (e) => { const b = e.target.closest("[data-sw]"); if (b) { color = b.dataset.sw; drawSw(); } });
    const form = dlg.querySelector("form");
    const err = dlg.querySelector('[data-role="err"]');
    const btn = form.querySelector('[type="submit"]');
    form.querySelector('[data-f="name"]').addEventListener("input", () => { err.hidden = true; });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = form.querySelector('[data-f="name"]').value.replace(/\s+/g, " ").trim();
      const list = groupSettings();
      const clash = list.find((g) => same(g.title, title));
      const bad = !title ? "Give the group a name."
        : clash && clash.removed ? "A removed group has that name. Bring it back from Edit groups."
        : clash ? "There's already a group with that name." : "";
      if (bad) { err.textContent = bad; err.hidden = false; return; }
      btn.disabled = true;
      btn.textContent = "Adding…";
      try {
        const key = newGroupKey();
        const at = list.findIndex((g) => g.key === "other");
        list.splice(at < 0 ? list.length : at, 0,
          { key, title, color, words: form.querySelector('[data-f="words"]').value, custom: true, removed: false });
        await saveGroups(list, staff);
        result = { newKey: key, title };
        dlg.close();
      } catch (ex) {
        console.error("Group not saved:", ex);
        err.textContent = saveErr(ex);
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = "Add group";
      }
    });
    dlg.querySelector('[data-act="no"]').addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    document.body.appendChild(dlg);
    dlg.showModal();
    form.querySelector('[data-f="name"]').focus();
  });
}

/** "Edit groups…": names, colours, words, order, add, remove and bring back. Resolves { changed }. */
export async function openGroupsDialog({ staff } = {}) {
  injectCss();
  await loadGroups({ force: true });   // someone else may have changed them
  let list = groupSettings();
  const find = (k) => list.find((g) => g.key === k);
  const active = () => list.filter((g) => !g.removed && g.key !== "other");
  return new Promise((resolve) => {
    let saved = false;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog fg-dlg";
    dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>Treatment groups</h3>
        <p>Renaming a group changes it everywhere straight away: the patient's page, Create Consent and Create Tx, online forms and forms already saved.
          ▲ ▼ set the order on the patient's page.</p></div>
      <div class="fg-rows" data-role="rows"></div>
      <button type="button" class="lh-btn" data-act="add">+ Add a group</button>
      <p class="lh-error" data-role="err" hidden></p>
      <div class="lh-actions"><button type="button" class="lh-btn is-quiet" data-act="no">Cancel</button>
        <button type="submit" class="lh-btn is-primary">Save groups</button></div></form>`;
    const rows = dlg.querySelector('[data-role="rows"]');
    const err = dlg.querySelector('[data-role="err"]');
    const row = (g, i, n) => `<div class="fg-row" data-key="${esc(g.key)}">
        <input type="color" class="fg-col" data-g="color" value="${esc(g.color)}" aria-label="Colour of ${esc(g.title || "the group")}" />
        <div class="fg-main">
          <input type="text" class="fe-input" data-g="title" maxlength="60" value="${esc(g.title)}" placeholder="Group name" aria-label="Group name" />
          ${g.custom ? `<input type="text" class="fe-input fg-words" data-g="words" maxlength="300" value="${esc((Array.isArray(g.words) ? g.words : []).join(", "))}"
              placeholder="Words in a form's name that mean this group (optional)" aria-label="Words that mean this group" />`
            : `<small class="fe-note">${g.key === "other" ? "Forms that don't fit another group. Always last." : "Built in: found by its usual words in a form's name."}</small>`}
        </div>
        ${g.key === "other" ? '<span class="fg-mvsp"></span>' : `<span class="fg-mv">
          <button type="button" class="sc-ar-mv" data-mv="-1" aria-label="Move ${esc(g.title)} up"${i === 0 ? " disabled" : ""}>▲</button>
          <button type="button" class="sc-ar-mv" data-mv="1" aria-label="Move ${esc(g.title)} down"${i === n - 1 ? " disabled" : ""}>▼</button></span>`}
        ${g.custom ? `<button type="button" class="lh-btn is-quiet fg-rm" data-rm title="Remove this group" aria-label="Remove ${esc(g.title || "this group")}">✕</button>`
          : '<span class="fg-rmsp"></span>'}
      </div>`;
    const draw = (focus = "") => {
      const act = active();
      const other = find("other");
      const gone = list.filter((g) => g.removed);
      rows.innerHTML = act.map((g, i) => row(g, i, act.length)).join("") + (other ? row(other, 0, 0) : "")
        + (gone.length ? `<div class="fg-gone"><span class="lh-label">Removed groups</span>${gone.map((g) => `<div class="fg-gone-row">
            <i style="background:${esc(g.color)}"></i><span>${esc(g.title)}</span>
            <button type="button" class="lh-btn is-quiet" data-back="${esc(g.key)}">Bring back</button></div>`).join("")}</div>` : "");
      if (focus) { const f = rows.querySelector(focus); if (f && !f.disabled) f.focus(); }
    };
    draw();

    rows.addEventListener("input", (e) => {
      const r = e.target.closest("[data-key]");
      const g = r && find(r.dataset.key);
      if (!g) return;
      const f = e.target.dataset.g;
      if (f === "title") g.title = e.target.value;
      else if (f === "words") g.words = e.target.value;
      else if (f === "color") g.color = e.target.value;
      err.hidden = true;
    });
    rows.addEventListener("click", (e) => {
      const mv = e.target.closest("[data-mv]");
      if (mv) {
        const k = mv.closest("[data-key]").dataset.key, dir = Number(mv.dataset.mv);
        const act = active();
        const i = act.findIndex((g) => g.key === k), j = i + dir;
        if (i < 0 || j < 0 || j >= act.length) return;
        const a = list.indexOf(act[i]), b = list.indexOf(act[j]);
        [list[a], list[b]] = [list[b], list[a]];
        draw(`[data-key="${CSS.escape(k)}"] [data-mv="${dir}"]`);
        return;
      }
      const rm = e.target.closest("[data-rm]");
      if (rm) {
        const g = find(rm.closest("[data-key]").dataset.key);
        const other = find("other");
        if (g && confirm(`Remove “${g.title || "this group"}”? Forms set to it go back to Automatic, and saved forms in it are listed under ${
          other ? other.title : "Other"} on the patient's page. You can bring it back later.`)) { g.removed = true; draw(); }
        return;
      }
      const bk = e.target.closest("[data-back]");
      if (bk) {
        const g = find(bk.dataset.back);
        if (!g) return;
        g.removed = false;
        list = list.filter((x) => x !== g);
        const at = list.findIndex((x) => x.key === "other");
        list.splice(at < 0 ? list.length : at, 0, g);
        draw(`[data-key="${CSS.escape(g.key)}"] [data-g="title"]`);
      }
    });
    dlg.querySelector('[data-act="add"]').addEventListener("click", () => {
      const g = { key: newGroupKey(), title: "", color: nextColor(list), words: "", custom: true, removed: false };
      const at = list.findIndex((x) => x.key === "other");
      list.splice(at < 0 ? list.length : at, 0, g);
      draw(`[data-key="${CSS.escape(g.key)}"] [data-g="title"]`);
    });

    const form = dlg.querySelector("form");
    const btn = form.querySelector('[type="submit"]');
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const live = list.filter((g) => !g.removed);
      const blank = live.find((g) => !String(g.title || "").trim());
      const dup = live.find((g, i) => live.findIndex((x) => same(x.title, g.title)) !== i);
      if (blank || dup) {
        err.textContent = blank ? "Every group needs a name." : `Two groups are called “${String(dup.title).trim()}”. Give each its own name.`;
        err.hidden = false;
        const f = rows.querySelector(`[data-key="${CSS.escape((blank || dup).key)}"] [data-g="title"]`);
        if (f) f.focus();
        return;
      }
      btn.disabled = true;
      btn.textContent = "Saving…";
      try {
        await saveGroups(list.filter((g) => !(g.custom && g.removed && !String(g.title || "").trim())), staff);
        saved = true;
        dlg.close();
      } catch (ex) {
        console.error("Groups not saved:", ex);
        err.textContent = saveErr(ex);
        err.hidden = false;
        btn.disabled = false;
        btn.textContent = "Save groups";
      }
    });
    dlg.querySelector('[data-act="no"]').addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => { dlg.remove(); resolve({ changed: saved }); });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

function injectCss() {
  if (document.getElementById("fg-css")) return;
  const s = document.createElement("style");
  s.id = "fg-css";
  s.textContent = `
.fg-dlg{width:min(580px,94vw)}
.fg-sw{display:flex;flex-wrap:wrap;gap:6px}
.fg-sw button{width:24px;height:24px;padding:0;border:2px solid #fff;border-radius:50%;box-shadow:0 0 0 1px #cbd5e1;cursor:pointer}
.fg-sw button.is-on{box-shadow:0 0 0 2px #0f172a}
.fg-rows{max-height:55vh;overflow:auto;margin:0 0 10px}
.fg-row{display:flex;align-items:flex-start;gap:8px;padding:8px 0;border-top:1px solid #eef0f3}
.fg-row:first-child{border-top:0}
.fg-col{flex:none;width:28px;height:28px;margin-top:4px;padding:0;border:0;border-radius:50%;background:none;cursor:pointer}
.fg-col::-webkit-color-swatch-wrapper{padding:0}
.fg-col::-webkit-color-swatch{border:0;border-radius:50%}
.fg-col::-moz-color-swatch{border:0;border-radius:50%}
.fg-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.fg-words{font-size:12.5px}
.fg-mv{flex:none;display:flex;gap:2px;margin-top:4px}
.fg-mvsp{flex:none;width:56px}
.fg-rm{flex:none;margin-top:2px}
.fg-rmsp{flex:none;width:36px}
.fg-gone{margin-top:10px;padding-top:8px;border-top:1px dashed #cbd5e1}
.fg-gone-row{display:flex;align-items:center;gap:8px;padding:4px 0;font-size:13px;color:#64748b}
.fg-gone-row i{width:10px;height:10px;border-radius:50%;flex:none}
.fg-gone-row .lh-btn{margin-left:auto}`;
  document.head.appendChild(s);
}
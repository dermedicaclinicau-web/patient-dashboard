// Settings → Services and pricing → Categories and rules (Admins only).
// The clinic's treatment categories: how often each is done, the soonest it can be repeated, how long it takes,
// who does it, any machine it needs, and the waits between treatments. Each appointment service takes its
// category from the appointment book (the same one Recall uses) unless an Admin picks another here.
// Saved in service_settings/categories (service-categories-api.js). Changes save by themselves.
import { db } from "./firebase-config.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { callApi } from "./appointments.js";
import { showToast } from "./utils.js";
import { confirmDialog } from "./dialog.js";
import { isAdmin } from "./perms.js";
import { normRecallSettings } from "./recall-settings.js";
import { loadServicePrices, priceKey } from "./service-prices.js";
import {
  getCategorySettings, saveCategorySettings, seedFromRecall, newCategory, newRule, categoryResolver, ruleText,
  loadBookServices,
} from "./service-categories-api.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const int = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
const EVERY = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 12, 18, 24];
const HOW = {
  picked: "Chosen here",
  words: "Counted as a review or consult (Recall's “Not recalled” words)",
  book: "From the appointment book",
};

export async function mountServiceCategories(container, { staff = null } = {}) {
  const root = document.createElement("div");
  root.className = "tcx";
  container.replaceChildren(root);
  if (!isAdmin()) {
    root.innerHTML = '<div class="rf-empty"><strong>Admins only</strong>Only Admins can change treatment categories and waits.</div>';
    return;
  }
  root.innerHTML = '<div class="skeleton" style="height:320px;border-radius:14px"></div>';

  let set, saved, prices = [], people = [], skipWords = [];
  let book = null;              // [{ service, category, n }] from the appointment book
  let bookState = "loading";    // loading | ok | failed
  try {
    const [mine, rc, st, pl] = await Promise.all([
      getCategorySettings(),
      getDoc(doc(db, "recall_settings", "config")).catch(() => null),
      callApi({ action: "staffList" }).catch(() => ({ staff: [] })),
      loadServicePrices().catch(() => []),
    ]);
    const recall = normRecallSettings(rc && rc.exists() ? rc.data() : {});
    skipWords = recall.skipServices;
    saved = !!mine;
    set = mine || seedFromRecall(recall.categories);
    people = (st && Array.isArray(st.staff) ? st.staff : []).filter((p) => p && p.id);
    prices = Array.isArray(pl) ? pl : [];
  } catch (err) {
    console.error("Treatment categories not loaded:", err);
    root.innerHTML = `<div class="rf-empty"><strong>Couldn't load the categories</strong>${err && err.code === "permission-denied"
      ? "The Firestore rule for service_settings hasn't been published yet." : "Check your connection and try again."}</div>`;
    return;
  }
  if (!root.isConnected) return;

  let sel = set.categories.length ? set.categories[0].id : "unsorted";
  let dirty = false, saving = false, failed = false, denied = false, timer = 0;

  const byId = (id) => set.categories.find((c) => c.id === id) || null;
  const nameOf = (id) => (id === "any" ? "any treatment" : (byId(id) || {}).name || "a removed category");
  const bookCats = () => [...new Set((book || []).map((s) => String(s.category || "").trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "en-AU"));
  const covered = (b) => set.categories.some((x) => x.match.some((m) => priceKey(m) === priceKey(b)));
  const bookOpts = () => bookCats().filter((b) => !covered(b)).map((b) => `<option value="${esc(b)}">`).join("");

  // Every service: from the appointment book, the price list, and any moved by hand. Busiest first.
  function services() {
    const res = categoryResolver(set, { skipWords });
    const m = new Map();
    const add = (name, bookCat, n) => {
      const k = priceKey(name);
      if (!k) return;
      const x = m.get(k);
      if (x) { x.n += n; if (!x.book && bookCat) x.book = bookCat; return; }
      m.set(k, { key: k, name, book: bookCat, n });
    };
    (book || []).forEach((s) => add(String(s.service || ""), String(s.category || "").trim(), Number(s.n) || 0));
    prices.forEach((p) => { if (p.active !== false) add(p.name, "", 0); });
    Object.keys(set.services).forEach((k) => { if (!m.has(k)) m.set(k, { key: k, name: k, book: "", n: 0 }); });
    return [...m.values()].map((s) => ({ ...s, ...res(s.name, s.book) }))
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, "en-AU"));
  }

  /* ---------- Checks and saving ---------- */
  const ruleProblem = (r) => (r.after === "any" && r.before === "any" ? "Choose a treatment on at least one side."
    : !r.min && !r.ideal ? "Enter how long to wait." : "");
  function problem() {
    const names = new Set();
    for (const c of set.categories) {
      const k = c.name.trim().toLowerCase();
      if (!k) return "Give every category a name.";
      if (names.has(k)) return `Two categories are called "${c.name.trim()}".`;
      names.add(k);
    }
    return set.rules.some(ruleProblem) ? "Finish the wait marked in red, or remove it." : "";
  }

  function setState() {
    const el = root.querySelector('[data-role="state"]');
    if (!el) return;
    const p = dirty ? problem() : "";
    el.className = `fe-state is-${saved && !dirty && !saving ? "saved" : "dirty"}`;
    el.textContent = !saved ? "Not saved yet" : saving ? "Saving…" : denied ? "Not saved: no access"
      : p || (failed ? "Couldn't save. Retrying…" : dirty ? "Unsaved changes" : "All changes saved");
  }
  function changed() {
    dirty = true;
    if (saved && !denied) { clearTimeout(timer); timer = setTimeout(save, 1000); }
    setState();
  }
  // false: not saved (a problem to fix, no access, or it tries again by itself)
  async function save() {
    clearTimeout(timer);
    if (saving) { timer = setTimeout(save, 400); return false; }
    if (denied) return false;
    if (problem()) { setState(); return false; }
    if (saved && !dirty) return true;
    saving = true;
    dirty = false;
    failed = false;
    setState();
    try {
      await saveCategorySettings(set, staff);
      saved = true;
      return true;
    } catch (err) {
      console.error("Save treatment categories failed:", err);
      dirty = true;
      if (err && err.code === "permission-denied") {
        denied = true;
        showToast("Only Admins can change categories. Check that the Firestore rule for service_settings is published.");
      } else {
        failed = true;
        timer = setTimeout(save, 4000);
      }
      return false;
    } finally {
      saving = false;
      setState();
    }
  }
  window.addEventListener("beforeunload", (e) => {
    if (root.isConnected && saved && (dirty || saving)) { e.preventDefault(); e.returnValue = ""; }
  });

  /* ---------- Drawing ---------- */
  root.innerHTML = `
    <div data-role="seed"></div>
    <div class="tcx-top">
      <p class="muted">How often each kind of treatment is done, how long it takes, who does it, and how long to wait between
        treatments. The booking checks and the concierge use these. Each service takes its category from the appointment book,
        the same as Recall, unless you choose another.</p>
      <span class="fe-state is-saved" data-role="state"></span>
      <button type="button" class="btn-ghost" data-act="add-cat">+ Add a category</button>
    </div>
    <div class="tcx-grid">
      <nav class="tcx-list" data-role="list" aria-label="Categories"></nav>
      <section class="tcx-edit" data-role="edit"></section>
    </div>`;

  function drawSeed() {
    root.querySelector('[data-role="seed"]').innerHTML = saved ? "" : `<div class="tcx-seed">
      <span>Not saved yet. These start from your Recall categories and intervals, plus Reviews and consults.
        Check them, then save to start using them.</span>
      <button type="button" class="btn-primary" data-act="save-first">Save</button></div>`;
  }

  function drawList(list = services()) {
    const n = new Map();
    let none = 0;
    list.forEach((s) => { if (s.cat) n.set(s.cat.id, (n.get(s.cat.id) || 0) + 1); else none++; });
    root.querySelector('[data-role="list"]').innerHTML = set.categories.map((c) => {
      const k = n.get(c.id) || 0;
      return `<button type="button" class="tcx-item${c.treatment ? "" : " is-off"}" data-sel="${c.id}" aria-current="${c.id === sel}">
        <span class="tcx-dot" style="--c:${c.colour}"></span><span class="tcx-name">${esc(c.name || "Unnamed")}</span>
        <small>${c.treatment ? `${k} service${k === 1 ? "" : "s"}` : "not a treatment"}</small></button>`;
    }).join("") + `<div class="tcx-sep"></div>
      <button type="button" class="tcx-item${none ? " is-warn" : ""}" data-sel="unsorted" aria-current="${sel === "unsorted"}">
        <span class="tcx-dot" style="--c:${none ? "#d97706" : "#cbd5e1"}"></span><span class="tcx-name">No category</span>
        <small>${none} service${none === 1 ? "" : "s"}</small></button>`;
  }

  const sideOpts = (cur) => `<option value="any"${cur === "any" ? " selected" : ""}>Any treatment</option>${set.categories
    .filter((c) => c.treatment).map((c) => `<option value="${c.id}"${c.id === cur ? " selected" : ""}>${esc(c.name || "Unnamed")}</option>`).join("")}`;

  function ruleHtml(r) {
    const w = r.unit === "w";
    const show = (d) => (w ? Math.round(d / 7) : d);
    const p = ruleProblem(r);
    return `<div class="tcx-rule${p ? " is-bad" : ""}" data-rule="${r.id}">
      <div class="tcx-rrow">
        <span>After</span><select class="fb-select" data-r="after" aria-label="After">${sideOpts(r.after)}</select>
        <span>wait at least</span><input class="fe-input tcx-n" type="number" min="0" max="${w ? 104 : 730}" step="1" data-r="min" value="${show(r.min)}" aria-label="At least">
        <span>ideally</span><input class="fe-input tcx-n" type="number" min="0" max="${w ? 104 : 730}" step="1" data-r="ideal" value="${show(r.ideal)}" aria-label="Ideally">
        <select class="fb-select" data-r="unit" aria-label="Weeks or days"><option value="w"${w ? " selected" : ""}>weeks</option><option value="d"${w ? "" : " selected"}>days</option></select>
        <span>before</span><select class="fb-select" data-r="before" aria-label="Before">${sideOpts(r.before)}</select>
        <label class="fe-check"><input type="checkbox" data-r="both"${r.both ? " checked" : ""}> Either way</label>
        <button type="button" class="lh-btn is-quiet" data-act="rule-rm" aria-label="Remove this wait">×</button>
      </div>
      <input class="fe-input tcx-rnote" data-r="note" maxlength="200" value="${esc(r.note)}" placeholder="Why (optional), for example to let swelling settle" aria-label="Why">
      <p class="tcx-say${p ? " is-bad" : ""}" data-role="say">${esc(p || ruleText(r, nameOf))}</p>
    </div>`;
  }

  function svcRow(s) {
    const pick = set.services[s.key] || "";
    const info = [s.n ? `${s.n.toLocaleString("en-AU")} visits` : "", s.book ? `Appointment book: ${s.book}` : "", HOW[s.how] || ""]
      .filter(Boolean).join(" · ");
    return `<div class="tcx-svc"><div><strong>${esc(s.name)}</strong>${info ? `<small>${esc(info)}</small>` : ""}</div>
      <select class="fb-select" data-svc="${esc(s.key)}" aria-label="Category for ${esc(s.name)}">
        <option value="">Automatic</option>${set.categories.map((c) =>
          `<option value="${c.id}"${c.id === pick ? " selected" : ""}>${esc(c.name || "Unnamed")}</option>`).join("")}</select></div>`;
  }

  const bookNote = () => (bookState === "loading" ? '<p class="muted">Reading the appointment book…</p>'
    : bookState === "failed" ? '<p class="tcx-warn">The appointment book couldn\'t be read just now, so only services in Prices are listed. Open this tab again to retry.</p>' : "");

  function svcSecHtml(c, list) {
    const mine = list.filter((s) => s.cat && s.cat.id === c.id);
    return `<h4>Services${mine.length ? ` (${mine.length})` : ""}</h4>${bookNote()}
      ${mine.length ? `<div class="tcx-svcs">${mine.map(svcRow).join("")}</div>` : '<p class="muted">No services in this category yet.</p>'}`;
  }

  function editHtml(c, list) {
    const rules = set.rules.filter((r) => r.after === c.id || r.before === c.id || r.after === "any" || r.before === "any");
    const ticked = new Set(c.staff.map((p) => p.id));
    const who = [...people.map((p) => ({ id: String(p.id), name: String(p.name || "") })),
      ...c.staff.filter((p) => !people.some((x) => String(x.id) === p.id))];
    const devices = [...new Set(set.categories.map((x) => x.device).filter(Boolean))];
    const every = EVERY.includes(c.everyMonths) ? EVERY : [...EVERY, c.everyMonths].sort((a, b) => a - b);
    return `
      <div class="tcx-head">
        <span class="tcx-dot" style="--c:${c.colour}"></span>
        <input class="fe-input" data-c="name" maxlength="60" value="${esc(c.name)}" aria-label="Category name">
        <input type="color" class="tcx-colour" data-c="colour" value="${c.colour}" aria-label="Colour">
      </div>
      <label class="fe-check tcx-row"><input type="checkbox" data-c="treatment"${c.treatment ? " checked" : ""}> A treatment
        <small class="muted">Untick for reviews and consults. They never count as a treatment and have no waits.</small></label>
      ${c.treatment ? `
      <div class="tcx-sec"><h4>Repeat</h4>
        <div class="tcx-row"><span class="tcx-lab">Usually every</span>
          <select class="fb-select" data-c="everyMonths" aria-label="Usually every">${every.map((m) =>
            `<option value="${m}"${m === c.everyMonths ? " selected" : ""}>${m ? `${m} month${m === 1 ? "" : "s"}` : "Not set"}</option>`).join("")}</select>
          <small class="muted">When they're due again, unless their plan or package says otherwise.</small></div>
        <div class="tcx-row"><span class="tcx-lab">At least</span>
          <input class="fe-input tcx-n" type="number" min="0" max="104" step="1" data-c="minWeeks" value="${c.minWeeks}" aria-label="At least"> weeks apart
          <small class="muted">Never suggested sooner, even from a package.</small></div>
      </div>` : ""}
      <div class="tcx-sec"><h4>Booking</h4>
        <div class="tcx-row"><span class="tcx-lab">Usual length</span>
          <input class="fe-input tcx-n" type="number" min="0" max="480" step="5" data-c="lengthMin" value="${c.lengthMin || ""}" placeholder="45" aria-label="Usual length"> minutes</div>
        <div class="tcx-row"><span class="tcx-lab">Who can do it</span>
          <div class="tcx-people">${who.length ? who.map((p) => `<label class="tcx-person">
            <input type="checkbox" class="tcx-cb" data-staff="${esc(p.id)}" data-name="${esc(p.name)}"${ticked.has(p.id) ? " checked" : ""}>${esc(p.name)}</label>`).join("")
            : '<span class="muted">Couldn\'t load the staff list.</span>'}</div></div>
        <div class="tcx-row"><span class="tcx-lab">Uses</span>
          <input class="fe-input tcx-dev" data-c="device" maxlength="60" list="tcx-devices" value="${esc(c.device)}" placeholder="OPL machine" aria-label="Uses">
          <small class="muted">A machine or room only one booking can use at a time. Leave blank if none.</small>
          <datalist id="tcx-devices">${devices.map((d) => `<option value="${esc(d)}">`).join("")}</datalist></div>
      </div>
      ${c.treatment ? `
      <div class="tcx-sec"><h4>Waits between treatments</h4>
        <p class="muted">Never suggested sooner than "at least". Between "at least" and "ideally", it's suggested with
          "Check with the clinician". "Either way" also applies when the other treatment comes second.</p>
        <div data-role="rules">${rules.map(ruleHtml).join("") || '<p class="muted" data-role="norules">No waits yet.</p>'}</div>
        <button type="button" class="lh-btn is-quiet" data-act="rule-add">+ Add a wait</button>
      </div>` : ""}
      <div class="tcx-sec"><h4>Appointment book categories</h4>
        <p class="muted">Services in these appointment book categories belong here.</p>
        <div class="tcx-chips">${c.match.map((m, i) => `<span class="tcx-chip">${esc(m)}<button type="button" data-act="match-rm" data-i="${i}" aria-label="Remove ${esc(m)}">×</button></span>`).join("")
          || '<span class="muted">None</span>'}
          <input class="fe-input tcx-dev" data-role="match-new" list="tcx-book" maxlength="80" placeholder="Add one" aria-label="Add an appointment book category">
          <button type="button" class="lh-btn" data-act="match-add">Add</button>
          <datalist id="tcx-book">${bookOpts()}</datalist></div>
      </div>
      <div class="tcx-sec" data-role="svcsec">${svcSecHtml(c, list)}</div>
      <div class="tcx-foot"><button type="button" class="lh-btn is-quiet" data-act="cat-rm">Delete this category</button></div>`;
  }

  function unsortedHtml(list) {
    const none = list.filter((s) => !s.cat);
    const loose = bookCats().filter((b) => !covered(b));
    return `<div class="tcx-head"><h3 style="margin:0">Services without a category</h3></div>
      <p class="muted">The booking checks and the concierge skip these. Choose a category for each one, or add its appointment book category to a category.</p>
      ${bookNote()}
      ${loose.length ? `<p class="tcx-warn">Appointment book categories not in any category yet: ${esc(loose.join(", "))}</p>` : ""}
      ${none.length ? `<div class="tcx-svcs">${none.map(svcRow).join("")}</div>` : '<p class="muted">Every service has a category.</p>'}`;
  }

  function drawEdit(list = services()) {
    const box = root.querySelector('[data-role="edit"]');
    if (sel === "unsorted") { box.innerHTML = unsortedHtml(list); return; }
    const c = byId(sel);
    box.innerHTML = c ? editHtml(c, list) : '<div class="rf-empty"><strong>No categories yet</strong>Add one to start.</div>';
  }
  function draw() {
    const list = services();
    drawSeed();
    drawList(list);
    drawEdit(list);
    setState();
  }
  // After the appointment book arrives: only the parts that list services, so nothing being typed is lost
  function drawServices() {
    const list = services();
    drawList(list);
    if (sel === "unsorted") { drawEdit(list); return; }
    const c = byId(sel);
    const sec = root.querySelector('[data-role="svcsec"]');
    if (c && sec) sec.innerHTML = svcSecHtml(c, list);
    const dl = root.querySelector("#tcx-book");
    if (dl) dl.innerHTML = bookOpts();
  }

  /* ---------- Changes ---------- */
  function ruleInput(row, t) {
    const r = set.rules.find((x) => x.id === row.dataset.rule);
    if (!r) return;
    const f = t.dataset.r;
    if (f === "min" || f === "ideal") r[f] = int(Math.round(Number(t.value) || 0) * (r.unit === "w" ? 7 : 1), 0, 730);
    else if (f === "after" || f === "before") r[f] = t.value;
    else if (f === "both") r.both = t.checked;
    else if (f === "note") r.note = t.value.slice(0, 200);
    else if (f === "unit") {
      r.unit = t.value === "d" ? "d" : "w";
      if (r.unit === "w") { r.min = Math.round(r.min / 7) * 7; r.ideal = Math.round(r.ideal / 7) * 7; }
    }
    const p = ruleProblem(r);
    const say = row.querySelector('[data-role="say"]');
    say.textContent = p || ruleText(r, nameOf);
    say.classList.toggle("is-bad", !!p);
    row.classList.toggle("is-bad", !!p);
  }

  function addMatch(c) {
    const inp = root.querySelector('[data-role="match-new"]');
    const v = String(inp.value || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!v) { inp.focus(); return; }
    const owner = set.categories.find((x) => x.match.some((m) => priceKey(m) === priceKey(v)));
    if (owner) { showToast(owner === c ? "That's already here." : `"${v}" already belongs to ${owner.name}. Remove it there first.`); return; }
    if (c.match.length >= 10) { showToast("Up to 10 for each category."); return; }
    c.match.push(v);
    changed();
    draw();
  }

  async function removeCat(c) {
    const waits = set.rules.filter((r) => r.after === c.id || r.before === c.id).length;
    const picks = Object.values(set.services).filter((v) => v === c.id).length;
    const ok = await confirmDialog({
      title: `Delete ${c.name || "this category"}?`,
      message: ["Its services go back to their appointment book category, or to No category.",
        waits ? `Its ${waits} wait${waits === 1 ? "" : "s"} will be removed.` : "",
        picks ? `${picks} service${picks === 1 ? "" : "s"} chosen for it go back to Automatic.` : ""].filter(Boolean).join(" "),
      confirmLabel: "Delete", tone: "warning",
    });
    if (!ok) return;
    set.categories = set.categories.filter((x) => x !== c);
    set.rules = set.rules.filter((r) => r.after !== c.id && r.before !== c.id);
    Object.keys(set.services).forEach((k) => { if (set.services[k] === c.id) delete set.services[k]; });
    sel = set.categories.length ? set.categories[0].id : "unsorted";
    changed();
    draw();
  }

  root.addEventListener("input", (e) => {
    const t = e.target;
    const c = byId(sel);
    if (t.dataset.c && c) {
      const f = t.dataset.c;
      if (f === "name") { c.name = t.value.slice(0, 60); drawList(); }
      else if (f === "colour") {
        c.colour = t.value;
        const dot = root.querySelector(".tcx-head .tcx-dot");
        if (dot) dot.style.setProperty("--c", t.value);
        drawList();
      }
      else if (f === "device") c.device = t.value.slice(0, 60);
      else if (f === "minWeeks") c.minWeeks = int(t.value, 0, 104);
      else if (f === "lengthMin") c.lengthMin = int(t.value, 0, 480);
      else return;
      changed();
      return;
    }
    const row = t.closest("[data-rule]");
    if (row && t.dataset.r && t.tagName !== "SELECT" && t.type !== "checkbox") { ruleInput(row, t); changed(); }
  });

  root.addEventListener("change", async (e) => {
    const t = e.target;
    const c = byId(sel);
    if (t.dataset.c === "everyMonths" && c) { c.everyMonths = Number(t.value) || 0; changed(); return; }
    if (t.dataset.c === "treatment" && c) {
      const waits = set.rules.filter((r) => r.after === c.id || r.before === c.id).length;
      if (!t.checked && waits && !(await confirmDialog({
        title: "Not a treatment?", message: `Its ${waits} wait${waits === 1 ? "" : "s"} will be removed. Reviews and consults never have waits.`,
        confirmLabel: "Remove them", tone: "warning",
      }))) { t.checked = true; return; }
      c.treatment = t.checked;
      if (!c.treatment) set.rules = set.rules.filter((r) => r.after !== c.id && r.before !== c.id);
      changed();
      draw();
      return;
    }
    if (t.dataset.staff && c) {
      c.staff = c.staff.filter((p) => p.id !== t.dataset.staff);
      if (t.checked) c.staff.push({ id: t.dataset.staff, name: t.dataset.name || "" });
      changed();
      return;
    }
    if (t.dataset.svc !== undefined) {
      if (t.value) set.services[t.dataset.svc] = t.value; else delete set.services[t.dataset.svc];
      changed();
      draw();
      return;
    }
    const row = t.closest("[data-rule]");
    if (row && t.dataset.r && (t.tagName === "SELECT" || t.type === "checkbox")) {
      ruleInput(row, t);
      changed();
      if (t.dataset.r === "unit") {
        const r = set.rules.find((x) => x.id === row.dataset.rule);
        if (r) row.outerHTML = ruleHtml(r);
      }
    }
  });

  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.dataset.role === "match-new") {
      e.preventDefault();
      const c = byId(sel);
      if (c) addMatch(c);
    }
  });

  root.addEventListener("click", async (e) => {
    const s = e.target.closest("[data-sel]");
    if (s) { sel = s.dataset.sel; draw(); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    const act = a.dataset.act;
    const c = byId(sel);
    if (act === "save-first") {
      a.disabled = true;
      if (await save()) { draw(); showToast("Categories saved"); } else a.disabled = false;
      return;
    }
    if (act === "add-cat") {
      const n = newCategory(set.categories.length);
      set.categories.push(n);
      sel = n.id;
      changed();
      draw();
      const name = root.querySelector('[data-c="name"]');
      if (name) name.select();
      return;
    }
    if (act === "rule-add" && c) {
      const other = set.categories.find((x) => x.treatment && x.id !== c.id);
      const r = newRule({ after: other ? other.id : "any", before: c.id });
      set.rules.push(r);
      const box = root.querySelector('[data-role="rules"]');
      const empty = box.querySelector('[data-role="norules"]');
      if (empty) empty.remove();
      box.insertAdjacentHTML("beforeend", ruleHtml(r));
      changed();
      return;
    }
    if (act === "rule-rm") {
      const row = a.closest("[data-rule]");
      set.rules = set.rules.filter((r) => r.id !== row.dataset.rule);
      row.remove();
      changed();
      return;
    }
    if (act === "match-add" && c) { addMatch(c); return; }
    if (act === "match-rm" && c) { c.match.splice(Number(a.dataset.i), 1); changed(); draw(); return; }
    if (act === "cat-rm" && c) removeCat(c);
  });

  draw();

  // The appointment book can take a few seconds, so the page opens first
  loadBookServices()
    .then((r) => {
      book = r;
      bookState = "ok";
      // Keep a copy of each service's appointment book category with the settings, so the booking checks
      // work for staff who can't read the appointment book. Saved only when it has changed.
      const map = {};
      [...r].sort((a, b) => (Number(b.n) || 0) - (Number(a.n) || 0)).slice(0, 1500).forEach((s) => {
        const k = priceKey(String(s.service || ""));
        const c = String(s.category || "").trim().slice(0, 80);
        if (k && c && !map[k]) map[k] = c;
      });
      const flat = (o) => JSON.stringify(Object.entries(o || {}).sort());
      if (Object.keys(map).length && flat(map) !== flat(set.book)) { set.book = map; changed(); }
    })
    .catch((err) => { console.warn("Appointment book services not read:", err); bookState = "failed"; })
    .finally(() => { if (root.isConnected) drawServices(); });
}
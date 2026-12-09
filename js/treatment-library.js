// Settings → Services and pricing → Treatment information: the library the Before/After Gallery reads.
// Treatments (with the words that link them to Timely service names), and content cards: one answer to one question,
// tagged with the treatments, areas and concerns it's for. Only published cards show in the gallery.
import {
  CARD_QUESTIONS, CARD_CONCERNS, AREA_SUGGESTIONS, listTreatments, saveTreatments, listCards, saveCard,
  cardsForPhoto, cardTextHtml, newTreatmentId, loadTreatmentLinks,
} from "./treatment-cards-api.js";
import { loadBookServices } from "./service-categories-api.js";
import { callApi } from "./appointments.js";   // the same as image-bank-api.js uses for Ask AI

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const Q = Object.fromEntries(CARD_QUESTIONS.map((x) => [x.key, x]));
const qIndex = (k) => CARD_QUESTIONS.findIndex((x) => x.key === k);
const when = (iso) => {
  const t = Date.parse(iso || "");
  return t ? new Date(t).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "";
};
const isGeneral = (c) => !c.areas.length && !c.concerns.length;

function makeDialog(wide) {
  const d = document.createElement("dialog");
  d.className = "tl-dlg" + (wide ? " is-wide" : "");
  d.addEventListener("close", () => d.remove());
  d.addEventListener("submit", (e) => e.preventDefault());   // Enter never closes it
  d.addEventListener("click", (e) => { if (e.target.closest('[data-act="close"]')) d.close(); });
  document.body.appendChild(d);
  return d;
}
const showErr = (d, msg) => {
  const p = d.querySelector('[data-role="err"]');
  if (p) { p.textContent = msg || ""; p.hidden = !msg; }
};
const busy = (d, on) => d.querySelectorAll(".tl-actions button").forEach((b) => { b.disabled = on; });
const pick = (kind, v, label, on) =>
  `<button type="button" class="tl-pick" data-act="tog" data-kind="${kind}" data-v="${esc(v)}" aria-pressed="${on}">${esc(label)}</button>`;

// A searchable multi-select: the chosen ones as chips, a search box, and a list with ticks (↑ ↓ Enter Esc work).
// values is changed in place. allowNew: what's typed can be added when it isn't in the list.
function multiPick(box, { options, values, max = 20, maxLen = 60, placeholder = "Search", allowNew = true, onChange = () => {} }) {
  box.innerHTML = `<div class="tl-ms-field"><span class="tl-ms-chips"></span>
      <input class="tl-ms-in" type="text" autocomplete="off" role="combobox" aria-expanded="false" aria-label="${esc(placeholder)}">
      <span class="tl-ms-caret" aria-hidden="true">▾</span></div>
    <div class="tl-ms-pop" role="listbox" aria-multiselectable="true" hidden></div>`;
  const field = box.querySelector(".tl-ms-field");
  const chips = box.querySelector(".tl-ms-chips");
  const inp = box.querySelector(".tl-ms-in");
  const pop = box.querySelector(".tl-ms-pop");
  const clean = (v) => String(v || "").replace(/,/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
  const has = (v) => values.some((x) => x.toLowerCase() === String(v).toLowerCase());
  let rows = [];
  let at = -1;

  function drawChips() {
    chips.innerHTML = values.map((v, i) =>
      `<span class="tl-tag">${esc(v)}<button type="button" data-ms-drop="${i}" aria-label="Remove ${esc(v)}">×</button></span>`).join("");
    inp.placeholder = values.length ? "Add more…" : placeholder;
  }
  function drawList() {
    const q = clean(inp.value);
    const words = q.toLowerCase().split(" ").filter(Boolean);
    rows = options.filter((o) => words.every((w) => o.toLowerCase().includes(w))).map((v) => ({ v }));
    // Searching: "Select all matching" (or "Clear all matching" when they're all ticked) at the top
    const shown = rows.map((r) => r.v);
    if (q && max > 1 && shown.length >= 2) rows.unshift({ all: true, on: shown.every((v) => has(v)), list: shown });
    if (allowNew && q && !options.some((o) => o.toLowerCase() === q.toLowerCase()) && !has(q)) rows.push({ v: q, add: true });
    if (at >= rows.length) at = rows.length - 1;
    if (q && at < 0) at = rows.findIndex((r) => !r.all);   // Enter picks the first match, never Select all
    pop.innerHTML = (values.length >= max
      ? `<div class="tl-ms-none is-full">That's the most for one box (${max}). Untick some to add others.</div>` : "") + rows.map((r, i) => {
      const on = r.all ? r.on : has(r.v);
      const label = r.all ? `${r.on ? "Clear" : "Select"} all matching (${r.list.length})`
        : r.add ? `Add “${esc(r.v)}”` : esc(r.v);
      return `<div class="tl-ms-opt${r.all ? " is-all" : ""}${i === at ? " is-on" : ""}${on ? " is-picked" : ""}" role="option"
        data-ms-i="${i}" aria-selected="${on}"><span class="tl-ms-tick" aria-hidden="true">${on ? "✓" : ""}</span>${label}</div>`;
    }).join("") || '<div class="tl-ms-none">No matches</div>';
    const on = pop.querySelector(".is-on");   // keep the highlighted one in view
    if (on) {
      if (on.offsetTop < pop.scrollTop) pop.scrollTop = on.offsetTop;
      else if (on.offsetTop + on.offsetHeight > pop.scrollTop + pop.clientHeight) pop.scrollTop = on.offsetTop + on.offsetHeight - pop.clientHeight;
    }
  }
  // The list floats over the window (fixed to the screen): below the box, or above it when there's more room there
  function place() {
    const r = field.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    const above = r.top - 12;
    const up = below < 220 && above > below;
    pop.style.left = `${Math.round(r.left)}px`;
    pop.style.width = `${Math.round(r.width)}px`;
    pop.style.maxHeight = `${Math.round(Math.min(300, Math.max(140, up ? above : below)))}px`;
    pop.style.top = up ? "" : `${Math.round(r.bottom + 4)}px`;
    pop.style.bottom = up ? `${Math.round(window.innerHeight - r.top + 4)}px` : "";
  }
  const onMove = () => { if (!pop.hidden) place(); };
  const open = () => {
    if (pop.hidden) { window.addEventListener("resize", onMove); document.addEventListener("scroll", onMove, true); }
    pop.hidden = false;
    inp.setAttribute("aria-expanded", "true");
    place();
    drawList();
  };
  const close = () => {
    window.removeEventListener("resize", onMove);
    document.removeEventListener("scroll", onMove, true);
    pop.hidden = true;
    inp.setAttribute("aria-expanded", "false");
    at = -1;
  };
  const changed = () => { drawChips(); if (!pop.hidden) { place(); drawList(); } onChange(values); };
  function toggle(v) {
    v = clean(v);
    if (!v) return;
    const i = values.findIndex((x) => x.toLowerCase() === v.toLowerCase());
    if (i >= 0) values.splice(i, 1); else if (values.length < max) values.push(v);
    if (inp.value) { inp.value = ""; at = -1; }
    changed();
  }

  // A row of the list: one to tick or untick, or Select all / Clear all matching (the search stays, to untick any)
  function choose(r) {
    if (!r) return;
    if (!r.all) { toggle(r.v); return; }
    if (r.on) {
      const drop = new Set(r.list.map((v) => v.toLowerCase()));
      for (let i = values.length - 1; i >= 0; i--) if (drop.has(values[i].toLowerCase())) values.splice(i, 1);
    } else {
      r.list.forEach((v) => { if (!has(v) && values.length < max) values.push(v); });
    }
    changed();
  }

  field.addEventListener("mousedown", (e) => { if (e.target !== inp) e.preventDefault(); });   // focus stays in the box
  field.addEventListener("click", (e) => {
    const x = e.target.closest("[data-ms-drop]");
    if (x) { values.splice(Number(x.dataset.msDrop), 1); changed(); return; }
    if (document.activeElement !== inp) inp.focus();
    else if (pop.hidden) open();
    else if (e.target.closest(".tl-ms-caret")) close();
  });
  inp.addEventListener("focus", open);
  inp.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== inp) close(); }, 120));
  inp.addEventListener("input", () => { at = -1; if (pop.hidden) open(); else drawList(); });
  inp.addEventListener("keydown", (e) => {
    const n = rows.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (pop.hidden) { open(); return; }
      if (!n) return;
      const down = e.key === "ArrowDown";
      at = at < 0 ? (down ? 0 : n - 1) : (at + (down ? 1 : -1) + n) % n;
      drawList();
    } else if (e.key === "Enter" || (e.key === "," && allowNew)) {
      e.preventDefault();
      if (e.key === "Enter" && !pop.hidden && rows[at]) choose(rows[at]);
      else if (allowNew && clean(inp.value)) toggle(inp.value);
    } else if (e.key === "Escape" && !pop.hidden) {
      e.preventDefault();   // closes the list, not the window
      e.stopPropagation();
      close();
    } else if (e.key === "Backspace" && !inp.value && values.length) {
      values.pop();
      changed();
    } else if (e.key === "Tab") close();
  });
  pop.addEventListener("mousedown", (e) => e.preventDefault());
  pop.addEventListener("click", (e) => {
    const o = e.target.closest("[data-ms-i]");
    if (o) choose(rows[Number(o.dataset.msI)]);
  });
  drawChips();
  // commit: anything typed but not added yet counts (used when saving)
  return { commit: () => { if (allowNew && clean(inp.value)) toggle(inp.value); close(); } };
}

export function mountTreatmentLibrary(el, { staff } = {}) {
  const S = { tx: [], cards: [], links: null, f: { tx: "", q: "", status: "live", text: "" } };
  el.innerHTML = `
    <div class="tl">
      <p class="muted tl-intro">Short answers the Before/After Gallery shows beside a photo. Each card answers one question and is
        tagged with the treatments, areas and concerns it's for. A photo shows the general answer for its treatment, then any
        cards for its area or concern underneath. Only published cards show.</p>
      <div class="tl-bar">
        <select data-f="tx" aria-label="Treatment"></select>
        <select data-f="q" aria-label="Question"><option value="">All questions</option>${CARD_QUESTIONS.map((q) =>
          `<option value="${q.key}">${esc(q.tab)}</option>`).join("")}</select>
        <select data-f="status" aria-label="Status">
          <option value="live">Published and drafts</option><option value="published">Published</option>
          <option value="draft">Drafts</option><option value="archived">Archived</option></select>
        <input type="search" data-f="text" placeholder="Search the answers" aria-label="Search the answers">
        <span class="tl-spacer"></span>
        <button type="button" class="tl-btn" data-act="treatments">Treatments</button>
        <button type="button" class="tl-btn" data-act="preview">Preview on a photo</button>
        <button type="button" class="tl-btn tl-primary" data-act="new">+ New card</button>
      </div>
      <div data-role="list"><div class="state">Loading…</div></div>
    </div>`;
  const listEl = el.querySelector('[data-role="list"]');
  const txSel = el.querySelector('[data-f="tx"]');
  const txName = (id) => (S.tx.find((t) => t.id === id) || {}).name || "A hidden treatment";
  // "Wrinkle Relaxer category · 3 services"
  const linkText = (t) => {
    const cs = (S.links && S.links.categories) || [];
    const names = t.cats.map((id) => (cs.find((c) => c.id === id) || {}).name).filter(Boolean);
    return [names.length && names.join(", "), t.services.length && `${t.services.length} service${t.services.length === 1 ? "" : "s"}`]
      .filter(Boolean).join(" · ");
  };
  // The suggested areas, plus any already used on a card (no repeats, ignoring capitals)
  const areaOptions = () => {
    const seen = new Map();
    [...AREA_SUGGESTIONS, ...S.cards.flatMap((x) => x.areas)].forEach((a) => {
      const k = String(a).toLowerCase();
      if (a && !seen.has(k)) seen.set(k, a);
    });
    return [...seen.values()];
  };

  async function load(fresh) {
    try {
      const [tx, cards, links] = await Promise.all([listTreatments(fresh), listCards(fresh), loadTreatmentLinks(fresh).catch(() => null)]);
      S.tx = tx;
      S.cards = cards;
      S.links = links;
      const keep = S.f.tx;
      txSel.innerHTML = '<option value="">All treatments</option>' + S.tx.filter((t) => !t.archived)
        .map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("") +
        '<option value="_none">Not tied to a treatment</option>';
      txSel.value = [...txSel.options].some((o) => o.value === keep) ? keep : "";
      S.f.tx = txSel.value;
      el.querySelector('[data-f="status"]').value = S.f.status;
      draw();
    } catch (e) {
      listEl.innerHTML = `<div class="state"><strong>Couldn't load the library</strong>${esc((e && e.message) || e)}</div>`;
    }
  }

  const shown = (c) => {
    const f = S.f;
    if (f.status === "live" ? c.status === "archived" : c.status !== f.status) return false;
    if (f.q && c.q !== f.q) return false;
    return !f.text || c.text.toLowerCase().includes(f.text.toLowerCase());
  };
  const order = (a, b) => qIndex(a.q) - qIndex(b.q) || (isGeneral(b) - isGeneral(a))
    || String(b.updatedAt).localeCompare(String(a.updatedAt));

  function chipsHtml(c) {
    return c.treatments.map((id) => `<span class="tl-chip is-tx">${esc(txName(id))}</span>`).join("")
      + c.areas.map((a) => `<span class="tl-chip is-area">${esc(a)}</span>`).join("")
      + c.concerns.map((k) => `<span class="tl-chip is-concern">${esc(k)}</span>`).join("");
  }
  function cardHtml(c) {
    const st = c.status === "published" ? `Published · checked by ${esc(c.reviewedBy || "?")} ${esc(when(c.reviewedAt))}`
      : c.status === "draft" ? "Draft (not in the gallery)" : "Archived";
    const text = c.text.replace(/\s+/g, " ");
    return `<article class="tl-item is-${c.status}">
      <div class="tl-item-top"><span class="tl-q">${esc((Q[c.q] || {}).tab || c.q)}</span>${chipsHtml(c)}
        <span class="tl-status">${st}</span>
        <button type="button" class="tl-btn" data-act="edit" data-id="${esc(c.id)}">Edit</button></div>
      <div class="tl-item-text">${esc(text.slice(0, 220))}${text.length > 220 ? "…" : ""}</div>
    </article>`;
  }
  function groupHtml({ t, all }) {
    const cards = all.filter(shown).sort(order);
    let cover = "";
    if (t) {
      const done = CARD_QUESTIONS.filter((q) => all.some((c) => c.q === q.key && c.status === "published" && isGeneral(c)));
      const miss = CARD_QUESTIONS.filter((q) => !done.includes(q)).map((q) => q.tab);
      cover = `<span class="tl-cover${miss.length ? "" : " is-full"}">${done.length} of 5 answered${miss.length ? " · missing: " + esc(miss.join(", ")) : ""}</span>`;
    }
    return `<section class="tl-group"><header class="tl-group-head">
        <h3>${t ? esc(t.name) : "Cards for a concern (any treatment)"}</h3>${cover}
        ${t && t.match.length ? `<span class="tl-hint">Matches: ${esc(t.match.join(", "))}</span>` : ""}
        ${t && linkText(t) ? `<span class="tl-hint">Linked: ${esc(linkText(t))}</span>` : ""}
        <span class="tl-spacer"></span>
        ${t ? `<button type="button" class="tl-btn" data-act="edit-tx" data-tx="${esc(t.id)}">Edit treatment</button>
          <button type="button" class="tl-btn" data-act="draft" data-tx="${esc(t.id)}">Draft from website</button>` : ""}
        <button type="button" class="tl-btn" data-act="new" data-tx="${t ? esc(t.id) : ""}">+ Card</button>
      </header><div class="tl-cards">${cards.map(cardHtml).join("") || '<p class="tl-empty">No cards here yet.</p>'}</div></section>`;
  }
  function draw() {
    const f = S.f;
    const active = S.tx.filter((t) => !t.archived);
    if (!active.length && !S.cards.length) {
      listEl.innerHTML = `<div class="state"><strong>No treatments yet</strong>Start by adding the treatments (for example
        Wrinkle Relaxer), with the words that link them to Timely service names.
        <p><button type="button" class="tl-btn tl-primary" data-act="treatments">Add treatments</button></p></div>`;
      return;
    }
    const groups = [];
    if (f.tx !== "_none") {
      active.filter((t) => !f.tx || f.tx === t.id)
        .forEach((t) => groups.push({ t, all: S.cards.filter((c) => c.treatments.includes(t.id)) }));
    }
    if (!f.tx || f.tx === "_none") {
      const all = S.cards.filter((c) => !c.treatments.length);
      if (all.length || f.tx === "_none") groups.push({ t: null, all });
    }
    listEl.innerHTML = groups.map(groupHtml).join("") || '<div class="state">Nothing matches.</div>';
  }

  el.addEventListener("change", (e) => {
    const k = e.target.dataset && e.target.dataset.f;
    if (k && k !== "text") { S.f[k] = e.target.value; draw(); }
  });
  el.addEventListener("input", (e) => {
    if (e.target.dataset && e.target.dataset.f === "text") { S.f.text = e.target.value.trim(); draw(); }
  });
  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || !el.contains(b)) return;
    const a = b.dataset.act;
    if (a === "treatments") openTreatments();
    else if (a === "preview") openPreview();
    else if (a === "new") openCard(null, b.dataset.tx || (S.f.tx && S.f.tx !== "_none" ? S.f.tx : ""));
    else if (a === "edit") { const c = S.cards.find((x) => x.id === b.dataset.id); if (c) openCard(c); }
    else if (a === "draft") openDraft(b.dataset.tx);
    else if (a === "edit-tx") openTreatments(b.dataset.tx);
  });

  /* ---------- A card ---------- */
  function openCard(card, presetTx) {
    const c = card
      ? { ...card, treatments: [...card.treatments], areas: [...card.areas], concerns: [...card.concerns] }
      : { id: "", q: S.f.q || "how", text: "", treatments: presetTx ? [presetTx] : [], areas: [], concerns: [],
          status: "draft", history: [], source: { ai: false, url: "" } };
    const txs = S.tx.filter((t) => !t.archived || c.treatments.includes(t.id));
    const d = makeDialog();
    d.innerHTML = `<form class="tl-form">
      <h3>${card ? "Edit card" : "New card"}</h3>
      <label class="tl-field"><span>Question</span><select data-k="q">${CARD_QUESTIONS.map((q) =>
        `<option value="${q.key}"${q.key === c.q ? " selected" : ""}>${esc(q.tab)}: ${esc(q.q)}</option>`).join("")}</select></label>
      <div class="tl-field"><span>Treatments</span>
        <div class="tl-picks">${txs.map((t) => pick("treatments", t.id, t.name, c.treatments.includes(t.id))).join("")
          || '<span class="tl-hint">No treatments yet. Add them with the Treatments button.</span>'}</div>
        <small>Leave them all unticked only for a card about a concern, for any treatment of it.</small></div>
      <div class="tl-field"><span>Areas <small>optional: leave empty for every area</small></span>
        <div class="tl-ms" data-role="areas"></div></div>
      <div class="tl-field"><span>Concerns <small>optional: tick one only if this answer is just for that concern</small></span>
        <div class="tl-picks">${CARD_CONCERNS.map((k) => pick("concerns", k, k, c.concerns.includes(k))).join("")}</div></div>
      <label class="tl-field"><span>Answer</span><textarea data-k="text" rows="7" maxlength="1500">${esc(c.text)}</textarea>
        <small>A blank line starts a new paragraph. Lines starting with "- " become a list. <span data-role="count"></span></small></label>
      <div class="tl-field"><span>How it looks</span><div class="tl-preview" data-role="look"></div></div>
      ${c.history.length ? `<details class="tl-hist"><summary>History (${c.history.length})</summary><ul>${c.history.slice().reverse()
        .map((h) => `<li>${esc(when(h.at))} · ${esc(h.by)}: ${esc(h.what)}</li>`).join("")}</ul></details>` : ""}
      ${c.source && c.source.ai ? `<p class="tl-hint">First drafted by AI${c.source.url ? " from " + esc(c.source.url) : ""}.</p>` : ""}
      <p class="tl-err" data-role="err" hidden></p>
      <div class="tl-actions">
        ${card && c.status !== "archived" ? '<button type="button" class="tl-btn" data-act="archive">Archive</button>' : ""}
        <span class="tl-spacer"></span>
        <button type="button" class="tl-btn" data-act="close">Cancel</button>
        <button type="button" class="tl-btn" data-act="save-draft">Save as draft</button>
        <button type="button" class="tl-btn tl-primary" data-act="publish">${c.status === "published" ? "Publish changes" : "Publish"}</button>
      </div></form>`;

    const ta = d.querySelector('[data-k="text"]');
    const look = () => {
      c.text = ta.value;
      d.querySelector('[data-role="look"]').innerHTML = cardTextHtml(c.text) || '<span class="tl-hint">Nothing written yet.</span>';
      d.querySelector('[data-role="count"]').textContent = `${ta.value.length} / 1500`;
    };
    const areaPick = multiPick(d.querySelector('[data-role="areas"]'), {
      options: areaOptions(), values: c.areas, max: 20, placeholder: "Search areas, or type a new one",
    });
    ta.addEventListener("input", look);

    d.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const a = b.dataset.act;
      if (a === "tog") {
        const list = c[b.dataset.kind];
        const i = list.indexOf(b.dataset.v);
        if (i >= 0) list.splice(i, 1); else list.push(b.dataset.v);
        b.setAttribute("aria-pressed", String(i < 0));
        return;
      }
      if (!["save-draft", "publish", "archive"].includes(a)) return;
      areaPick.commit();
      c.q = d.querySelector('[data-k="q"]').value;
      c.text = ta.value;
      if (a !== "archive") {
        if (!c.text.trim()) return showErr(d, "Write the answer first.");
        if (!c.treatments.length && !c.concerns.length) {
          return showErr(d, "Tick at least one treatment or concern, so the gallery knows which photos it's for.");
        }
      }
      if (a === "archive" && !confirm("Archive this card? It stops showing in the gallery. You can find it again under Archived.")) return;
      if (a === "save-draft" && card && card.status === "published"
        && !confirm("This takes it out of the gallery until it's published again. Save it as a draft?")) return;
      showErr(d, "");
      busy(d, true);
      try {
        await saveCard(c, staff, a === "save-draft" ? "draft" : a);
        d.close();
        load(true);
      } catch (err) {
        busy(d, false);
        showErr(d, "It didn't save: " + ((err && err.message) || err));
      }
    });
    look();
    d.showModal();
  }

  /* ---------- Treatments ---------- */
  // onlyId: just that treatment (Edit treatment). Empty: all of them (the Treatments button).
  function openTreatments(onlyId = "") {
    const cats = (S.links && S.links.categories) || [];   // [{ id, name }] from Categories and rules
    const catName = (id) => (cats.find((c) => c.id === id) || {}).name || "";
    const catId = (name) => (cats.find((c) => c.name.toLowerCase() === String(name).toLowerCase()) || {}).id || "";
    const svcOpts = [...((S.links && S.links.services) || [])];   // Prices now; the appointment book's are added when they arrive
    const rows = S.tx.map((t) => ({
      ...t, match: [...t.match], services: [...t.services], catNames: t.cats.map(catName).filter(Boolean),
    }));
    const count = (id) => S.cards.filter((c) => c.status !== "archived" && c.treatments.includes(id)).length;
    const d = makeDialog(true);
    let picks = [];
    const read = () => {
      picks.forEach((p) => p.commit());   // anything typed but not added yet counts
      d.querySelectorAll("[data-row]").forEach((r) => {
        const x = rows[Number(r.dataset.row)];
        x.name = r.querySelector('[data-k="name"]').value.replace(/\s+/g, " ").trim();
        x.match = r.querySelector('[data-k="match"]').value.split(",").map((s) => s.trim()).filter(Boolean);
        x.url = r.querySelector('[data-k="url"]').value.trim();
      });
    };
    const render = () => {
      d.innerHTML = `<form class="tl-form">
        <h3>${onlyId ? `Edit ${esc((rows.find((r) => r.id === onlyId) || {}).name || "treatment")}` : "Treatments"}</h3>
        <p class="tl-hint">A photo belongs to a treatment when the service it was booked for is linked here (by itself, or through
          its category in Categories and rules), or its treatment text contains the name or a match word. Linking is the most
          reliable; match words catch older photos with typed treatment names. Hiding a treatment keeps its cards, but stops them showing.</p>
        ${cats.length ? "" : '<p class="tl-hint">Categories and rules isn\'t set up yet (or couldn\'t be read), so only services and match words can be linked.</p>'}
        <div class="tl-txrows">${rows.map((t, i) => onlyId && t.id !== onlyId ? "" : `<div class="tl-txrow${t.archived ? " is-hidden" : ""}" data-row="${i}">
            <input data-k="name" value="${esc(t.name)}" placeholder="Name, e.g. Wrinkle Relaxer" aria-label="Treatment name">
            <input data-k="match" value="${esc(t.match.join(", "))}" placeholder="Match words, e.g. WR, anti wrinkle" aria-label="Match words">
            <input data-k="url" value="${esc(t.url)}" placeholder="Website page (optional)" aria-label="Website page">
            <span class="tl-hint">${count(t.id)} card${count(t.id) === 1 ? "" : "s"}</span>
            <button type="button" class="tl-btn" data-act="hide" data-i="${i}">${t.archived ? "Show again" : "Hide"}</button>
            <div class="tl-txlinks">
              <div class="tl-field"><span>Categories <small>every service in them, including new ones</small></span>
                <div class="tl-ms" data-ms-cat="${i}"></div></div>
              <div class="tl-field"><span>Services <small>one by one</small></span>
                <div class="tl-ms" data-ms-svc="${i}"></div></div>
            </div>
          </div>`).join("") || '<p class="tl-hint">No treatments yet.</p>'}</div>
        ${onlyId ? "" : '<div><button type="button" class="tl-btn" data-act="add">+ Add a treatment</button></div>'}
        <p class="tl-err" data-role="err" hidden></p>
        <div class="tl-actions"><span class="tl-spacer"></span>
          <button type="button" class="tl-btn" data-act="close">Cancel</button>
          <button type="button" class="tl-btn tl-primary" data-act="save">Save</button></div></form>`;
      picks = [];
      rows.forEach((r, i) => {
        if (onlyId && r.id !== onlyId) return;
        picks.push(multiPick(d.querySelector(`[data-ms-cat="${i}"]`), {
          options: cats.map((c) => c.name), values: r.catNames, allowNew: false,
          placeholder: cats.length ? "Search categories" : "No categories yet",
        }));
        picks.push(multiPick(d.querySelector(`[data-ms-svc="${i}"]`), {
          options: svcOpts, values: r.services, max: 500, maxLen: 150, placeholder: "Search services",
        }));
      });
    };
    render();

    // The appointment book's services (a few seconds): added to the Services lists when they arrive
    if (S.links) {
      loadBookServices().then((b) => {
        const have = new Set(svcOpts.map((s) => s.toLowerCase()));
        (b || []).forEach((s) => {
          const n = String((s && s.service) || "").replace(/\s+/g, " ").trim();
          if (n && !have.has(n.toLowerCase())) { have.add(n.toLowerCase()); svcOpts.push(n); }
        });
        svcOpts.sort((x, y) => x.localeCompare(y, "en-AU"));
      }).catch((err) => console.warn("Appointment book services not read:", err));
    }

    d.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const a = b.dataset.act;
      if (a === "add") {
        read();
        rows.push({ id: newTreatmentId(), name: "", match: [], url: "", archived: false, cats: [], services: [], catNames: [] });
        render();
        const last = d.querySelectorAll('[data-k="name"]');
        if (last.length) last[last.length - 1].focus();
      } else if (a === "hide") {
        read();
        rows[Number(b.dataset.i)].archived = !rows[Number(b.dataset.i)].archived;
        render();
      } else if (a === "save") {
        read();
        // Categories couldn't be read: the saved ones are kept as they were
        const keep = rows.filter((r) => r.name || count(r.id))
          .map((r) => ({ ...r, cats: cats.length ? r.catNames.map(catId).filter(Boolean) : r.cats }));
        if (keep.some((r) => !r.name)) return showErr(d, "Each treatment with cards needs a name.");
        const names = keep.map((r) => r.name.toLowerCase());
        if (names.some((n, i) => names.indexOf(n) !== i)) return showErr(d, "Two treatments have the same name.");
        if (keep.some((r) => r.url && !/^https:\/\/\S+$/.test(r.url))) return showErr(d, "Website pages must start with https://");
        busy(d, true);
        try { await saveTreatments(keep, staff); d.close(); load(true); }
        catch (err) { busy(d, false); showErr(d, "It didn't save: " + ((err && err.message) || err)); }
      }
    });
    d.showModal();
  }

  /* ---------- Draft from website (AI) ---------- */
  function openDraft(txId) {
    const t = S.tx.find((x) => x.id === txId);
    if (!t) return;
    const has = (k) => S.cards.some((c) => c.q === k && c.status !== "archived" && c.treatments.includes(t.id) && isGeneral(c));
    const d = makeDialog(true);
    d.innerHTML = `<form class="tl-form">
      <h3>Draft from website: ${esc(t.name)}</h3>
      <p class="tl-hint">AI reads one page of dermedica.com.au and drafts the five answers from what the page says.
        You check and edit them, then add them as draft cards. Nothing shows in the gallery until you publish it.</p>
      <label class="tl-field"><span>Page address</span>
        <input data-k="url" value="${esc(t.url)}" placeholder="https://dermedica.com.au/…"></label>
      <details><summary>Or paste the page's text instead</summary>
        <textarea data-k="text" rows="6" placeholder="Paste the text from the page"></textarea></details>
      <div data-role="out" class="tl-draft-out"></div>
      <p class="tl-err" data-role="err" hidden></p>
      <div class="tl-actions"><span class="tl-spacer"></span>
        <button type="button" class="tl-btn" data-act="close">Cancel</button>
        <button type="button" class="tl-btn tl-primary" data-act="go">Write the draft</button></div></form>`;
    let res = null;
    const drawOut = () => {
      const qs = CARD_QUESTIONS.filter((q) => res.answers[q.key]);
      d.querySelector('[data-role="out"]').innerHTML =
        (res.cautions && res.cautions.length ? `<div class="tl-alert"><strong>Check these first</strong><ul>${res.cautions
          .map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "")
        + (res.missing && res.missing.length ? `<p class="tl-hint">The page doesn't answer: ${esc(res.missing
          .map((k) => (Q[k] || {}).tab || k).join(", "))}. Write those cards yourself.</p>` : "")
        + qs.map((q) => `<div class="tl-draft-q">
            <label><input type="checkbox" data-pick="${q.key}"${has(q.key) ? "" : " checked"}> ${esc(q.tab)}</label>
            ${has(q.key) ? '<span class="tl-hint">This treatment already has a card for this. Ticking it adds a second one.</span>' : ""}
            <textarea data-ans="${q.key}" rows="4" maxlength="1500">${esc(res.answers[q.key])}</textarea></div>`).join("")
        + (qs.length ? '<div><button type="button" class="tl-btn tl-primary" data-act="add">Add the ticked ones as draft cards</button></div>' : "");
    };
    d.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      if (b.dataset.act === "go") {
        const url = d.querySelector('[data-k="url"]').value.trim();
        const text = d.querySelector('[data-k="text"]').value.trim();
        if (!url && !text) return showErr(d, "Add the page address, or paste the page's text.");
        showErr(d, "");
        busy(d, true);
        b.textContent = "Writing… (about 20 seconds)";
        try {
          const r = await callApi({ action: "treatmentInfo", op: "draft", name: t.name, url: text ? "" : url, text });
          if (r && r.ok === false) {
            throw new Error(r.error === "UNAUTHORIZED" ? "Your sign-in has expired. Refresh the page and try again."
              : r.error === "FORBIDDEN" ? "Only Admins and staff who can build forms can draft from the website."
              : "Apps Script didn't accept the request (" + (r.error || "unknown") + "). Check it has been deployed.");
          }
          if (!r || r.problem || !r.answers) throw new Error((r && r.problem) || "No draft came back. Try again.");
          res = { ...r, url: text ? "" : url };
          drawOut();
        } catch (err) { showErr(d, String((err && err.message) || err)); }
        busy(d, false);
        b.textContent = res ? "Write it again" : "Write the draft";
      } else if (b.dataset.act === "add") {
        const picks = [...d.querySelectorAll("[data-pick]:checked")].map((x) => x.dataset.pick);
        if (!picks.length) return showErr(d, "Tick at least one answer to add.");
        b.disabled = true;
        busy(d, true);
        try {
          for (const k of picks) {
            const text = d.querySelector(`[data-ans="${k}"]`).value.trim();
            if (text) {
              await saveCard({ q: k, text, treatments: [t.id], areas: [], concerns: [],
                source: { ai: true, url: res.url }, history: [] }, staff, "draft");
            }
          }
          if (res.url && !t.url) await saveTreatments(S.tx.map((x) => (x.id === t.id ? { ...x, url: res.url } : x)), staff);
          d.close();
          S.f.status = "live";
          load(true);
        } catch (err) {
          b.disabled = false;
          busy(d, false);
          showErr(d, "Not all of them saved: " + ((err && err.message) || err));
        }
      }
    });
    d.showModal();
  }

  /* ---------- Preview on a photo ---------- */
  function openPreview() {
    const d = makeDialog(true);
    const active = S.tx.filter((t) => !t.archived);
    d.innerHTML = `<form class="tl-form">
      <h3>Preview on a photo</h3>
      <p class="tl-hint">Choose what a photo is tagged with to see what the gallery shows beside it. Only published cards are shown.</p>
      <div class="tl-pv-filters">
        <select data-p="tx" aria-label="Treatment"><option value="">No treatment</option>${active.map((t) =>
          `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select>
        <div class="tl-ms" data-role="pv-areas"></div>
        <select data-p="concern" aria-label="Concern"><option value="">No concern</option>${CARD_CONCERNS.map((k) =>
          `<option value="${esc(k)}">${esc(k)}</option>`).join("")}</select>
      </div>
      <div data-role="pv" class="tl-pv-list"></div>
      <div class="tl-actions"><span class="tl-spacer"></span><button type="button" class="tl-btn" data-act="close">Close</button></div></form>`;
    const val = (k) => d.querySelector(`[data-p="${k}"]`).value.trim();
    const pvAreas = [];
    const drawPv = () => {
      const t = active.find((x) => x.id === val("tx"));
      const out = cardsForPhoto(S.tx, S.cards, {
        treatments: t ? [t.name] : [], areas: pvAreas, concerns: val("concern") ? [val("concern")] : [],
      });
      d.querySelector('[data-role="pv"]').innerHTML = CARD_QUESTIONS.map((q) => {
        const tab = out.tabs[q.key];
        if (!tab.main.length && !tab.notes.length) {
          return `<section class="tl-pv is-empty"><h4>${esc(q.tab)}</h4>
            <p class="tl-hint">No published answer, so this tab is greyed out on the photo.</p></section>`;
        }
        return `<section class="tl-pv"><h4>${esc(q.tab)}</h4><p class="tl-pv-q">${esc(q.q)}</p>
          ${tab.main.map((c) => `<div class="tl-pv-main">${cardTextHtml(c.text)}</div>`).join("")}
          ${tab.notes.map((n) => `<div class="tl-pv-note"><strong>${esc(n.label)}</strong>${cardTextHtml(n.card.text)}</div>`).join("")}
        </section>`;
      }).join("");
    };
    multiPick(d.querySelector('[data-role="pv-areas"]'), {
      options: areaOptions(), values: pvAreas, placeholder: "Areas (optional)", onChange: drawPv,
    });
    if (S.f.tx && S.f.tx !== "_none") d.querySelector('[data-p="tx"]').value = S.f.tx;
    d.addEventListener("input", drawPv);
    d.addEventListener("change", drawPv);
    drawPv();
    d.showModal();
  }

  load(false);
}
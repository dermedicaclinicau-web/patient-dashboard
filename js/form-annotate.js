// Drawing and marks on a picture while filling in a form (face charts, injection points).
// A picture can use several marking sets. Each is placed on its own: staff pick a value from any set,
// then tap the picture. Number sets add up; label sets (e.g. SD, PO) are counted.
// Erase removes one mark, dot or line. Undo steps back through every change (including Erase and Clear).
// The markings are kept separately from the picture, so the Image Bank picture never changes.
import { bankImageTry as loadBankImage, bankGone as isGone, bankErrCode } from "./image-bank-api.js";
import { traceShape, valueSvg, valueText, SHAPE_TEXT, textSize, shapeBottom, belowSize, belowColour } from "./marking-sets.js";

const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const I = {
  pen: ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  dot: ic('<line x1="7.5" y1="16.5" x2="17" y2="7"/><polyline points="10 6 18 6 18 14"/><circle cx="6" cy="18" r="2.6" fill="currentColor"/>'),
  line: ic('<line x1="5" y1="19" x2="19" y2="5"/>'),
  mark: ic('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3" fill="currentColor"/>'),
  erase: ic('<path d="M20 20H8l-4.3-4.3a2 2 0 0 1 0-2.8L13.2 3.4a2 2 0 0 1 2.8 0l4.6 4.6a2 2 0 0 1 0 2.8L11 20"/><line x1="7.5" y1="9.5" x2="14.5" y2="16.5"/>'),
  undo: ic('<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>'),
  tag: ic('<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>'),
};
const COLOURS = [["#dc2626", "Red"], ["#2563eb", "Blue"], ["#16a34a", "Green"], ["#111827", "Black"]];
const MAX_W = 1200; // drawing resolution (wide enough for print, small enough to save)
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => String(+Number(n || 0).toFixed(2));
const sum = (list) => Math.round(list.reduce((a, o) => a + Number(o.v || 0), 0) * 100) / 100;
// Distance from a point to a line segment
const segDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const u = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
};

// sets: the marking sets staff can use on this picture (in the order they were ticked).
// marks: the older single-set option, still accepted.
// compact: one toolbar row (values, then Freehand icons), with the total shown in headTotal (the Compact bar)
// tagQ: a question under the picture sets the marks' tag (e.g. "Treatment or touch-up?"), so the tag toggle is hidden
// restore: initial is a saved record's markings being changed. They're where editing starts (Undo doesn't take them off).
export function createAnnotator(box, src, { base = "", sets = null, marks = null, compact = false, headTotal = null,
  initial = null, onInitial = null, tagQ = false, restore = false } = {}) {
  const order = (Array.isArray(sets) ? sets : marks ? [marks] : [])
    .filter((s) => s && Array.isArray(s.values) && s.values.length);
  const marking = order.length > 0;
  // The first number set: its total feeds Calculations and Consumables
  const primary = order.find((s) => s.type !== "label") || null;
  const tagsOf = (s) => (s.type !== "label" && s.tagMarks ? (s.tags || []).filter(Boolean) : []);
  const sel = order.map(() => 0);      // chosen value in each set
  const tagSel = order.map(() => 0);   // chosen tag in each set (Treatment / Touch-up)
  let active = 0;                      // the set the next tap places

  const rowHtml = (s, si) => `<div class="an-setrow${si === active ? " is-active" : ""}" data-setrow="${si}">
      <span class="an-setname">${esc(s.name || (s.type === "label" ? "Labels" : "Values"))}${s.type !== "label" && s.unit ? ` <small>${esc(s.unit)}</small>` : ""}<b class="an-setfig" data-fig="${si}"></b></span>
      <div class="an-vals" role="group" aria-label="${esc(s.name || "Values")}">${s.values.map((x, i) =>
        `<button type="button" class="an-pick${i === 0 ? " is-on" : ""}" data-pick="${si}:${i}" aria-pressed="${i === 0}"
          title="${esc(s.type === "label" ? (x.name ? `${x.code}: ${x.name}` : x.code) : `${fmt(x.v)} ${s.unit || ""}`)}">${
          valueSvg(s, x, compact ? 34 : 40)}${s.type === "label" && x.name ? `<small>${esc(x.name)}</small>` : ""}</button>`).join("")}</div>
      ${tagsOf(s).length && !tagQ ? `<div class="an-seg an-tags" role="group" aria-label="Tag">${tagsOf(s).map((t, i) =>
        `<button type="button" class="an-btn${i === 0 ? " is-on" : ""}" data-tag="${si}:${i}" aria-pressed="${i === 0}">${esc(t)}</button>`).join("")}</div>` : ""}
    </div>`;

  box.classList.add("is-drawing");
  const toolBtns = `${marking ? `<button type="button" class="an-btn is-on" data-tool="mark" aria-pressed="true"${compact ? " hidden" : ""}>${I.mark}<span>Mark</span></button>` : ""}
      <button type="button" class="an-btn${marking ? "" : " is-on"}" data-tool="pen" aria-pressed="${!marking}" title="Draw">${I.pen}<span>Draw</span></button>
      <button type="button" class="an-btn" data-tool="dot" aria-pressed="false" title="Tap where it starts (A), then where it goes (B), for an arrow from A to B">${I.dot}<span>Dot</span></button>
      <button type="button" class="an-btn" data-tool="line" aria-pressed="false" title="Tap where it starts (A), then where it ends (B), for a straight line from A to B">${I.line}<span>Line</span></button>
      <button type="button" class="an-btn" data-tool="erase" aria-pressed="false" title="Tap one mark, dot or line to remove it">${I.erase}<span>Erase</span></button>`;
  const styleBtns = `<div class="an-colours"${marking ? " hidden" : ""}>${COLOURS.map(([c, l], i) =>
      `<button type="button" class="an-swatch${i === 0 ? " is-on" : ""}" data-colour="${c}" style="--c:${c}" aria-label="${l}" aria-pressed="${i === 0}"></button>`).join("")}</div>
    <div class="an-seg" data-role="sizes"${marking ? " hidden" : ""}>
      <button type="button" class="an-btn is-on" data-size="thin" aria-pressed="true">Thin</button>
      <button type="button" class="an-btn" data-size="thick" aria-pressed="false">Thick</button>
    </div>`;
  const anyLbl = order.some((s) => s.labelOn);   // a set shows a label beside each mark
  const editBtns = `<span class="an-spacer"></span>
    ${anyLbl ? `<button type="button" class="an-btn is-on" data-act="labels" aria-pressed="true" title="Show or hide the labels beside the marks">${I.tag}<span>Labels</span></button>` : ""}
    <button type="button" class="an-btn" data-act="undo" disabled>${I.undo}<span>Undo</span></button>
    <button type="button" class="an-btn" data-act="clear" disabled>Clear</button>`;
  const marksHtml = marking ? `<div class="an-marks${order.length === 1 ? " has-one" : ""}${compact ? "" : " is-strip"}" data-role="marks">${order.map(rowHtml).join("")}</div>` : "";
  const stageHtml = `<div class="an-stage"><img alt="" draggable="false" /><canvas aria-label="${marking
    ? "Marking area. Tap to place the chosen value." : "Drawing area. Draw or tap to mark the picture."}"></canvas></div>`;
  const totalHtml = marking ? '<div class="an-avals" data-role="avals" hidden></div>'
    + '<div class="an-total" data-role="total" aria-live="polite"></div>' : "";

  box.innerHTML = compact
    ? `<div class="an-tools is-compact" role="toolbar" aria-label="Marking tools">
        ${marksHtml}
        <div class="an-seg an-free"><span class="an-free-l">Freehand</span>${toolBtns}</div>
        ${styleBtns}${editBtns}
      </div>${totalHtml}${stageHtml}`
    : `<div class="an-tools" role="toolbar" aria-label="Drawing tools">
        <div class="an-seg">${toolBtns}</div>${styleBtns}${editBtns}
      </div>${marksHtml}${totalHtml}${stageHtml}`;

  const img = box.querySelector(".an-stage img");
  const stage = box.querySelector(".an-stage");
  const canvas = box.querySelector("canvas");
  const g = canvas.getContext("2d");
  const undoBtn = box.querySelector('[data-act="undo"]');
  const clearBtn = box.querySelector('[data-act="clear"]');
  const totalEl = box.querySelector('[data-role="total"]');
  const marksRow = box.querySelector('[data-role="marks"]');
  const avalsEl = box.querySelector('[data-role="avals"]');   // values for Dot / Line
  const aval = {};          // per set: { pick: "0.3" | "other" | "", other: typed value }
  let avalWarn = false;     // Other is chosen but no value typed
  let showLabels = true;    // the labels beside the marks (the Labels button)
  let lblEd = null;         // the box for changing one mark's label
  let W = 0, H = 0;
  let tool = marking ? "mark" : "pen", colour = COLOURS[0][0], size = "thin";
  const ops = [];
  // Every change, so Undo can step back through them:
  // { add: op } · { removed: op, at } · { replaced: oldOp, by: newOp } · { cleared: [...ops], base }
  const history = [];
  let current = null;
  let pending = null;   // Dot: point A is placed, waiting for point B
  let hover = null;     // where the mouse is, for the dashed guide line to point B
  // Earlier markings to keep drawing on top of
  let baseImg = null;
  if (base) {
    const b = new Image();
    b.onload = () => { baseImg = b; redraw(); };
    b.src = base;
  }

  const scale = () => (W || 1000) / 1000;
  const penWidth = () => (size === "thick" ? 7 : 3) * scale();
  const dotRadius = () => (size === "thick" ? 12 : 7) * scale();
  const linkWidth = () => (size === "thick" ? 5 : 3) * scale();
  const dotHint = () => {
    if (avalWarn) return "Type the value for Other first, or choose another value.";
    const av = arrowValue();
    const carry = av && av !== "bad" ? ` It's labelled <b>${esc(av.vtext)}</b>, next to point A.` : "";
    return (tool === "line"
      ? (pending ? "Now tap point B, where the line ends."
        : "Tap point A, where it starts, then point B, where it ends. A straight line joins them.")
      : pending ? "Now tap point B, where the arrow goes."
        : "Tap point A, where it starts, then point B, where it goes. An arrow joins them.") + carry;
  };
  // n screen pixels, in drawing pixels (the picture may be shown smaller or bigger than it's drawn)
  const px = (n) => n * W / (canvas.getBoundingClientRect().width || W);
  // Marks are about 13px on screen, whatever size the picture is shown at
  const markRadius = () => Math.max(10, px(13));
  const markOps = () => ops.filter((o) => o.type === "mark");
  const marksOf = (s) => markOps().filter((o) => o.setId === s.id);

  /* ---------- Values on arrows and lines (Dot / Line): presets from the marking set ---------- */
  function arrowOps() { return ops.filter((o) => o.type === "link" && o.b && o.v != null); }
  function arrowsOf(s) { return arrowOps().filter((o) => o.setId === s.id); }
  function countedOf(s) { return marksOf(s).concat(arrowsOf(s)); }   // everything that adds to a set's total
  // The set an arrow's value comes from: the one chosen in the strip, or else the first number set with arrow values
  function arrowSetIdx() {
    const ok = (s) => !!s && s.type !== "label" && ((s.arrowValues || []).length > 0 || s.arrowOther === true);
    return ok(order[active]) ? active : order.findIndex(ok);
  }
  function avalState(si) {
    if (!aval[si]) {
      const s = order[si];
      const d = Number(s.arrowDefault);
      aval[si] = { pick: (s.arrowValues || []).some((v) => Math.abs(v - d) < 1e-9) ? String(d) : "", other: "" };
    }
    return aval[si];
  }
  // The chosen value { si, setId, v, vtext, tag, fs }, null for no value, or "bad" when Other is chosen but empty
  function arrowValue() {
    const si = arrowSetIdx();
    if (si < 0) return null;
    const s = order[si];
    const st = avalState(si);
    if (st.pick === "") return null;
    const v = Math.round(Number(st.pick === "other" ? st.other : st.pick) * 100) / 100;
    if (!(v > 0 && v <= 1000)) return st.pick === "other" ? "bad" : null;
    return { si, setId: s.id, v, vtext: `${fmt(v)}${s.unit ? ` ${s.unit}` : ""}`,
      tag: tagsOf(s).length ? tagSel[si] : 0, fs: Math.max(14, px(15)) };
  }
  // Where the value's label sits: just past point A, away from the arrow, kept inside the picture
  function pillBox(op) {
    const fs = op.fs || 16;
    g.font = `bold ${fs}px Arial, Helvetica, sans-serif`;
    const w = g.measureText(op.vtext).width + fs * 0.9, h = fs * 1.5;
    const [ax, ay] = op.a, [bx, by] = op.b;
    const d = Math.hypot(bx - ax, by - ay) || 1;
    const ux = (ax - bx) / d, uy = (ay - by) / d;
    const reach = Math.abs(ux) * w / 2 + Math.abs(uy) * h / 2 + op.r + fs * 0.3;
    return {
      cx: Math.min(Math.max(ax + ux * reach, w / 2 + 2), W - w / 2 - 2),
      cy: Math.min(Math.max(ay + uy * reach, h / 2 + 2), H - h / 2 - 2), w, h, fs,
    };
  }
  function drawPill(op) {
    const p = pillBox(op);
    g.save();
    g.beginPath();
    if (g.roundRect) g.roundRect(p.cx - p.w / 2, p.cy - p.h / 2, p.w, p.h, p.h / 2);
    else g.rect(p.cx - p.w / 2, p.cy - p.h / 2, p.w, p.h);
    g.fillStyle = "#ffffff";
    g.fill();
    g.lineWidth = Math.max(2, p.fs / 8);
    g.strokeStyle = op.colour;
    g.stroke();
    g.fillStyle = op.colour;
    g.font = `bold ${p.fs}px Arial, Helvetica, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(op.vtext, p.cx, p.cy + p.fs * 0.04);
    g.restore();
  }
  // The value bar, shown while Dot or Line is chosen
  function showAvals() {
    if (!avalsEl) return;
    const si = arrowSetIdx();
    const on = (tool === "dot" || tool === "line") && si >= 0;
    avalsEl.hidden = !on;
    if (!on) { avalsEl.innerHTML = ""; return; }
    const s = order[si];
    const st = avalState(si);
    const u = s.unit ? ` ${esc(s.unit)}` : "";
    const btn = (val, label) => `<button type="button" class="an-btn an-aval${st.pick === val ? " is-on" : ""}" data-aval="${esc(val)}"
      aria-pressed="${st.pick === val}">${label}</button>`;
    avalsEl.dataset.si = String(si);
    avalsEl.innerHTML = `<span class="an-avals-l">${esc(s.name || "Value")} on the ${tool === "line" ? "line" : "arrow"}</span>${
      (s.arrowValues || []).map((v) => btn(String(v), `${esc(fmt(v))}${u}`)).join("")}${
      s.arrowOther ? btn("other", "Other") : ""}${
      s.arrowOther && st.pick === "other" ? `<input class="fe-input an-aother" type="number" min="0" max="1000" step="any" inputmode="decimal"
        placeholder="0.4" value="${esc(st.other)}" aria-label="Other value${s.unit ? ` (${esc(s.unit)})` : ""}" />` : ""}${
      btn("", "No value")}`;
  }
  function focusOther() {
    const i = avalsEl && avalsEl.querySelector(".an-aother");
    if (i) i.focus();
  }
  if (avalsEl) avalsEl.addEventListener("input", (e) => {
    if (!e.target.matches(".an-aother")) return;
    e.stopPropagation();   // typing a value isn't a change to the picture
    avalState(Number(avalsEl.dataset.si)).other = e.target.value;
    avalWarn = false;
    showTotal();
  });


  /* ---------- Labels beside the marks (set in the marking set; one mark's label can be changed) ---------- */
  // "Volume injected", or "Volume injected 0.1 mL" when the set includes the value
  function markLabel(s, x) {
    const t = s.labelText || s.name || "";
    const v = !s.labelValue ? "" : s.type === "label" ? (x.code || "") : `${fmt(x.v)}${s.unit ? ` ${s.unit}` : ""}`;
    return [t, v].filter(Boolean).join(" ").slice(0, 60);
  }
  // Where the label sits: to the right of the mark, or the left when there's no room, kept inside the picture
  function lblBox(op) {
    const fs = op.lfs || 14;
    g.font = `600 ${fs}px Arial, Helvetica, sans-serif`;
    const w = g.measureText(op.lbl).width + fs * 0.9, h = fs * 1.55;
    const gap = op.r * 1.45;
    let cx = op.x + gap + w / 2;
    if (cx + w / 2 > W - 2) cx = op.x - gap - w / 2;
    return {
      cx: Math.min(Math.max(cx, w / 2 + 2), W - w / 2 - 2),
      cy: Math.min(Math.max(op.y, h / 2 + 2), H - h / 2 - 2), w, h, fs,
    };
  }
  function drawLbl(op) {
    const p = lblBox(op);
    g.save();
    g.beginPath();
    if (g.roundRect) g.roundRect(p.cx - p.w / 2, p.cy - p.h / 2, p.w, p.h, p.h / 2);
    else g.rect(p.cx - p.w / 2, p.cy - p.h / 2, p.w, p.h);
    g.fillStyle = "rgba(255,255,255,0.95)";
    g.fill();
    g.lineWidth = Math.max(1.5, p.fs / 9);
    g.strokeStyle = op.colour;   // the mark's colour around it
    g.stroke();
    g.fillStyle = "#0f172a";     // dark text, so it reads whatever the mark's colour
    g.font = `600 ${p.fs}px Arial, Helvetica, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(op.lbl, p.cx, p.cy + p.fs * 0.04);
    g.restore();
  }
  // The mark whose label is under the finger (the top one first), or -1
  function hitLbl(x, y) {
    if (!showLabels) return -1;
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i];
      if (o.type !== "mark" || !o.lbl) continue;
      const p = lblBox(o);
      if (Math.abs(x - p.cx) <= p.w / 2 && Math.abs(y - p.cy) <= p.h / 2) return i;
    }
    return -1;
  }
  function closeLblEd() { if (lblEd) { lblEd.remove(); lblEd = null; } }
  // A small box over the label: a new label for this mark only. Done or Enter saves, Escape cancels, Undo steps back.
  function openLblEd(i) {
    closeLblEd();
    const m = ops[i];
    const p = lblBox(m);
    const k = (canvas.getBoundingClientRect().width || W) / W;
    lblEd = document.createElement("div");
    lblEd.className = "an-lbl-ed";
    lblEd.innerHTML = `<input class="fe-input" maxlength="60" value="${esc(m.lbl)}" aria-label="Label for this mark">
      <button type="button" class="an-btn is-on" data-lbl="ok">Done</button>
      ${m.lblOwn && m.lblDef ? `<button type="button" class="an-btn" data-lbl="reset" title="${esc(m.lblDef)}">Reset</button>` : ""}`;
    stage.appendChild(lblEd);
    const sw = stage.clientWidth, sh = stage.clientHeight;   // kept inside the picture
    const left = Math.min(Math.max(0, (p.cx - p.w / 2) * k), Math.max(0, sw - lblEd.offsetWidth));
    let top = (p.cy - p.h / 2) * k;
    if (top + lblEd.offsetHeight > sh) top = sh - lblEd.offsetHeight;
    lblEd.style.left = `${left}px`;
    lblEd.style.top = `${Math.max(0, top)}px`;
    const inp = lblEd.querySelector("input");
    const save = (reset) => {
      const at = ops.indexOf(m);
      const text = reset ? "" : inp.value.replace(/\s+/g, " ").trim();
      const next = text || m.lblDef || m.lbl;   // left empty: back to the set's label
      closeLblEd();
      if (at < 0 || next === m.lbl) return;
      const by = { ...m, lbl: next, lblOwn: next !== m.lblDef };
      ops[at] = by;
      history.push({ replaced: m, by });
      changed();
    };
    lblEd.addEventListener("input", (e) => e.stopPropagation());   // typing isn't a change to the picture yet
    lblEd.addEventListener("click", (e) => {
      e.stopPropagation();
      const b = e.target.closest("[data-lbl]");
      if (b) save(b.dataset.lbl === "reset");
    });
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); save(false); }
      else if (e.key === "Escape") { e.preventDefault(); closeLblEd(); }
    });
    inp.focus();
    inp.select();
  }

  function setup() {
    const nw = img.naturalWidth || 1000, nh = img.naturalHeight || 750;
    W = Math.min(nw, MAX_W);
    H = Math.round(W * nh / nw);
    canvas.width = W;
    canvas.height = H;
    buildPaper();
    redraw();
    loadInitial();
  }

  // The white (or see-through) background around the drawing doesn't take marks.
  // Only white joined to the picture's edge counts, so white inside the drawing still does.
  let paper = null;   // { gw, gh, out }: out[i] = 1 for background
  function buildPaper() {
    paper = null;
    try {
      const gw = Math.min(240, W), gh = Math.max(1, Math.round(gw * H / W));
      const c = document.createElement("canvas");
      c.width = gw;
      c.height = gh;
      const cg = c.getContext("2d", { willReadFrequently: true });
      cg.drawImage(img, 0, 0, gw, gh);
      const d = cg.getImageData(0, 0, gw, gh).data;   // a picture from another site can't be read: marks go anywhere
      const n = gw * gh;
      const blank = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2], a = d[i * 4 + 3];
        const lo = Math.min(r, gg, b), hi = Math.max(r, gg, b);
        blank[i] = a < 24 || (lo >= 238 && hi - lo <= 18) ? 1 : 0;
      }
      const out = new Uint8Array(n);
      const stack = [];
      const push = (i) => { if (blank[i] && !out[i]) { out[i] = 1; stack.push(i); } };
      for (let x = 0; x < gw; x++) { push(x); push((gh - 1) * gw + x); }
      for (let y = 0; y < gh; y++) { push(y * gw); push(y * gw + gw - 1); }
      while (stack.length) {
        const i = stack.pop(), x = i % gw;
        if (x > 0) push(i - 1);
        if (x < gw - 1) push(i + 1);
        if (i >= gw) push(i - gw);
        if (i < n - gw) push(i + gw);
      }
      let bg = 0;
      for (let i = 0; i < n; i++) bg += out[i];
      if (bg > n * 0.9) return;   // nearly all white (e.g. an outline drawing with gaps): marks go anywhere
      paper = { gw, gh, out };
    } catch (err) {
      console.info("The picture's background couldn't be read, so marks can go anywhere on it:", err);
    }
  }
  // On the background, and not within a couple of pixels of the drawing (so marks right at its edge still work)
  function onBackground(x, y) {
    if (!paper || !W) return false;
    const { gw, gh, out } = paper;
    const cx = Math.floor(x / W * gw), cy = Math.floor(y / H * gh);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const xx = cx + dx, yy = cy + dy;
        if (xx >= 0 && yy >= 0 && xx < gw && yy < gh && !out[yy * gw + xx]) return false;
      }
    }
    return true;
  }
  // A short message in place of the usual hint
  let hintMsg = "", hintTimer = 0;
  function flashHint(msg) {
    hintMsg = msg;
    showTotal();
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { hintMsg = ""; showTotal(); }, 2500);
  }

  const tagKey = (t) => String(t || "").toLowerCase().replace(/[^a-z]/g, "");
  // An arrow or line's value, from the set it was placed with. If that set or value is gone, the line stays without it.
  function valued(op, setId, v, tag, skipped) {
    if (v === null || v === undefined || v === "") return op;
    const si = order.findIndex((s) => s.id && s.id === setId);
    const s = order[si];
    const n = Math.round(Number(v) * 100) / 100;
    if (!s || s.type === "label" || !(n > 0 && n <= 1000)) { skipped.push(`${fmt(v)} on a ${op.plain ? "line" : "arrow"}`); return op; }
    return Object.assign(op, { si, setId: s.id, v: n, vtext: `${fmt(n)}${s.unit ? ` ${s.unit}` : ""}`,
      tag: Math.max(0, tagsOf(s).findIndex((t) => tagKey(t) === tagKey(tag))), fs: Math.max(14, px(15)) });
  }
  // A saved line, dot or arrow (0 to 1 of the picture) back on the picture
  function strokeOp(s, skipped) {
    if (!s || typeof s !== "object") return null;
    const colour = /^#[0-9a-f]{6}$/i.test(s.c || "") ? s.c : COLOURS[0][0];
    const len = (n, dflt) => (Number(n) > 0 ? Number(n) * W : dflt);
    if (s.t === "pen") {
      const p = Array.isArray(s.p) ? s.p.map(Number) : String(s.p || "").split(" ").filter(Boolean).map(Number);
      const points = [];
      for (let i = 0; i + 1 < p.length; i += 2) if (Number.isFinite(p[i]) && Number.isFinite(p[i + 1])) points.push([p[i] * W, p[i + 1] * H]);
      return points.length ? { type: "pen", colour, width: len(s.w, penWidth()), points } : null;
    }
    if (s.t === "dot") {
      return Number.isFinite(Number(s.x)) && Number.isFinite(Number(s.y))
        ? { type: "dot", colour, r: len(s.r, dotRadius()), x: s.x * W, y: s.y * H } : null;
    }
    if (s.t === "arrow" || s.t === "line") {
      const a = Array.isArray(s.a) ? s.a.map(Number) : [];
      const b = Array.isArray(s.b) ? s.b.map(Number) : [];
      if (!(a.length === 2 && a.every(Number.isFinite))) return null;
      const op = { type: "link", plain: s.t === "line", colour, r: len(s.r, dotRadius()), width: len(s.w, linkWidth()),
        a: [a[0] * W, a[1] * H], b: b.length === 2 && b.every(Number.isFinite) ? [b[0] * W, b[1] * H] : null };
      return op.b ? valued(op, s.setId, s.v, s.tag, skipped) : op;
    }
    return null;
  }
  // Older records only saved arrows that had a value (and not their colour or size)
  function arrowOp(a, skipped) {
    if (!a || ![a.ax, a.ay, a.bx, a.by].every((n) => Number.isFinite(Number(n)))) return null;
    return valued({ type: "link", plain: a.line === true, colour: COLOURS[0][0], r: dotRadius(), width: linkWidth(),
      a: [a.ax * W, a.ay * H], b: [a.bx * W, a.by * H] }, a.setId, a.v, a.tag, skipped);
  }

  // Marks copied from an earlier record (a list of { x, y } as 0 to 1 of the picture), or a saved record's markings
  // being changed ({ marks, arrows, strokes }). Each becomes a normal mark from this picture's own marking sets,
  // so it can be moved, changed or removed. Marks with no matching value are left out.
  function loadInitial() {
    if (!initial || !W) return;
    const from = Array.isArray(initial) ? { marks: initial } : initial;
    initial = null;
    const skipped = [];
    const put = (op) => { ops.push(op); if (!restore) history.push({ add: op }); };
    // Lines, dots and arrows first, so the marks sit on top of them
    if (Array.isArray(from.strokes)) from.strokes.forEach((s) => { const op = strokeOp(s, skipped); if (op) put(op); });
    else if (Array.isArray(from.arrows)) from.arrows.forEach((a) => { const op = arrowOp(a, skipped); if (op) put(op); });
    (Array.isArray(from.marks) ? from.marks : []).forEach((m) => {
      if (!m || !(m.x >= 0 && m.x <= 1 && m.y >= 0 && m.y <= 1)) return;
      let si = order.findIndex((s) => s.id && s.id === m.setId);
      if (si < 0 && m.set) si = order.findIndex((s) => String(s.name).toLowerCase() === String(m.set).toLowerCase());
      if (si < 0) si = order.findIndex((s) => (m.code ? s.type === "label" : s.type !== "label"));
      const s = order[si];
      const vi = !s ? -1 : s.type === "label"
        ? s.values.findIndex((x) => x.code === m.code)
        : s.values.findIndex((x) => Math.abs(Number(x.v) - Number(m.v)) < 0.001);
      if (vi < 0) { skipped.push(m.code || `${fmt(m.v)}${primary && primary.unit ? ` ${primary.unit}` : ""}`); return; }
      const keep = [active, sel[si], tagSel[si]];
      active = si;
      sel[si] = vi;
      tagSel[si] = Math.max(0, tagsOf(s).findIndex((t) => tagKey(t) === tagKey(m.tag)));
      const op = makeMark({ x: m.x * W, y: m.y * H, r: markRadius() });
      if (typeof m.label === "string" && m.label.trim()) {   // the label it had on the earlier record
        const t = m.label.trim().slice(0, 60);
        Object.assign(op, { lbl: t, lblOwn: !!op.lblDef && t !== op.lblDef, lfs: op.lfs || Math.max(13, px(14)) });
      }
      [active, sel[si], tagSel[si]] = keep;
      put(op);
    });
    redraw();
    // Copied marks: the form picks up the total (Calculations, products used). Restored ones aren't a change.
    if (!restore) box.dispatchEvent(new Event("input", { bubbles: true }));
    if (onInitial) onInitial(skipped);
  }
  
  img.addEventListener("load", setup);
  img.src = src;

  // A mark from the active set's chosen value, carrying its own look
  function makeMark(at) {
    const s = order[active];
    const x = s.values[sel[active]];
    const label = s.type === "label";
    const lbl = s.labelOn ? markLabel(s, x) : "";
    return {
      ...at, type: "mark", si: active, setId: s.id, label,
      v: label ? null : x.v, code: label ? x.code : "", text: valueText(s, x),
      shape: x.shape || "circle", colour: x.colour, fill: x.fill || "solid", tcolour: x.text, tsize: x.tsize || "m",
      tpos: x.tpos || "in",
      tag: tagsOf(s).length ? tagSel[active] : 0,
      ...(lbl ? { lbl, lblDef: lbl, lfs: Math.max(13, px(14)) } : {}),   // its label, if the set shows one
    };
  }

  function drawMark(op) {
    const shape = op.shape || "circle";
    const see = op.fill === "none";
    const dashed = (op.tag || 0) > 0; // second and later tags (e.g. Touch-up) are dashed
    traceShape(g, shape, op.x, op.y, op.r);
    if (!see) { g.fillStyle = dashed ? "#ffffff" : op.colour; g.fill(); }
    g.lineWidth = see ? Math.max(2.5, op.r / 4.5) : Math.max(2, op.r / 6);
    g.lineJoin = "round";
    g.strokeStyle = see || dashed ? op.colour : "#ffffff";
    if (dashed) g.setLineDash([op.r / 3, op.r / 4]);
    g.stroke();
    g.setLineDash([]);
    if (shape === "target") {   // Circle with dot: a solid centre dot
      g.beginPath();
      g.arc(op.x, op.y, op.r * 0.3, 0, Math.PI * 2);
      g.fillStyle = see || dashed ? op.colour : "#ffffff";
      g.fill();
    }

    const below = op.tpos === "below";
    const fs = Math.round(op.r * (below ? belowSize(op.text, op.tsize) : textSize(op.text, shape, op.tsize)));
    if (!fs || !op.text) return;   // no text: Circle with dot, unless its label shows below
    const ty = below
      ? op.y + op.r * (shapeBottom(shape) + 0.25) + fs / 2
      : op.y + op.r * (SHAPE_TEXT[shape] || SHAPE_TEXT.circle).dy;
    g.font = `bold ${fs}px Arial, Helvetica, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    if (see || below) { // a soft white halo so the text reads on any skin tone
      g.lineWidth = Math.max(2, fs / 4);
      g.strokeStyle = "rgba(255,255,255,0.9)";
      g.strokeText(op.text, op.x, ty);
    }
    g.fillStyle = below ? belowColour(op.tcolour, op.colour)
      : dashed && !see ? op.colour : (op.tcolour || (see ? op.colour : "#ffffff"));
    g.fillText(op.text, op.x, ty);
  }

  function drawOp(op) {
    if (op.type === "mark") { drawMark(op); if (op.lbl && showLabels) drawLbl(op); return; }
    g.fillStyle = g.strokeStyle = op.colour;
    if (op.type === "link") {   // Dot: an arrow from point A (a dot) to point B (the arrowhead)
      const [ax, ay] = op.a;
      const end = op.b || (op === pending ? hover : null);
      if (end && op.plain) {   // Line: straight from A to B, no arrowhead
        const [bx, by] = end;
        g.lineWidth = op.width;
        g.lineCap = "round";
        if (!op.b) g.setLineDash([op.width * 2, op.width * 2]);   // the guide line while choosing point B
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(bx, by);
        g.stroke();
        g.setLineDash([]);
      } else if (end) {
        const [bx, by] = end;
        const dist = Math.hypot(bx - ax, by - ay);
        const ang = Math.atan2(by - ay, bx - ax);
        const len = Math.min(Math.max(op.r * 2.2, op.width * 4), dist * 0.6);   // the arrowhead's length
        const cx = bx - len * Math.cos(ang);                                     // where the line meets it
        const cy = by - len * Math.sin(ang);
        const half = len * 0.55;
        g.lineWidth = op.width;
        g.lineCap = "round";
        if (!op.b) g.setLineDash([op.width * 2, op.width * 2]);   // the guide line while choosing point B
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(cx, cy);
        g.stroke();
        g.setLineDash([]);
        g.beginPath();   // the arrowhead, its tip on point B
        g.moveTo(bx, by);
        g.lineTo(cx + half * Math.sin(ang), cy - half * Math.cos(ang));
        g.lineTo(cx - half * Math.sin(ang), cy + half * Math.cos(ang));
        g.closePath();
        g.lineJoin = "round";
        g.lineWidth = Math.max(1, op.width / 2);
        g.fill();
        g.stroke();
      }
      if (!op.plain || !op.b) {   // point A (a finished Line has none)
        g.beginPath();
        g.arc(ax, ay, op.r, 0, Math.PI * 2);
        g.fill();
      }
      if (op.b && op.v != null) drawPill(op);   // the value, just past point A
      if (op === pending) {   // a faint ring: point A is waiting for point B
        g.save();
        g.globalAlpha = 0.35;
        g.lineWidth = Math.max(2, op.r / 3);
        g.beginPath();
        g.arc(ax, ay, op.r * 2, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }
      return;
    }
    if (op.type === "dot") {
      g.beginPath();
      g.arc(op.x, op.y, op.r, 0, Math.PI * 2);
      g.fill();
      return;
    }
    g.lineWidth = op.width;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.beginPath();
    op.points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    if (op.points.length === 1) g.lineTo(op.points[0][0] + 0.1, op.points[0][1]);
    g.stroke();
  }

  // One set's figures: a number set's total (and tags), or a label set's counts
  function setFigures(s) {
    const mine = marksOf(s);
    if (s.type === "label") {
      return { id: s.id, name: s.name, type: "label", n: mine.length,
        counts: s.values.map((x) => ({ code: x.code, name: x.name || "", n: mine.filter((o) => o.code === x.code).length })).filter((c) => c.n) };
    }
    const tags = tagsOf(s);
    const all = countedOf(s);   // marks, and arrows or lines with a value
    const out = { id: s.id, name: s.name, type: "number", unit: s.unit || "", totalLabel: s.totalLabel || "",
      n: mine.length, arrows: all.length - mine.length, total: sum(all) };
    if (tags.length) {
      out.byTag = {};
      tags.forEach((t, i) => { out.byTag[t] = sum(all.filter((o) => (o.tag || 0) === i)); });
    }
    return out;
  }

  // Beside a set's name: "0.35 mL", "SD 2 · PO 1", or "× 2" for a set with one label ("" before any marks)
  const figText = (s) => {
    const f = setFigures(s);
    if (!f.n && !f.arrows) return "";
    if (f.type === "label") return s.values.length === 1 ? `× ${f.n}` : f.counts.map((c) => `${c.code} ${c.n}`).join(" · ");
    return `${s.totalLabel ? `${s.totalLabel}: ` : ""}${fmt(f.total)}${s.unit ? ` ${s.unit}` : ""}`;
  };
  // What the next tap places: "HA filler: 0.05 mL", "Cannula Entry Pt: Cannula entry point (Touch-up)"
  const placingText = () => {
    const s = order[active];
    const x = s && s.values[sel[active]];
    if (!x) return "";
    const what = s.type === "label" ? (x.name || x.code) : `${fmt(x.v)}${s.unit ? ` ${s.unit}` : ""}`;
    const tags = tagsOf(s);
    return `${s.name ? `${s.name}: ` : ""}${what}${tags.length ? ` (${tags[tagSel[active]]})` : ""}`;
  };

  // Compact bar: "Total: 6 units" (and Treatment / Touch-up when tags are used)
  function showHead() {
    if (!headTotal) return;
    if (!primary) { headTotal.innerHTML = ""; return; }
    const f = setFigures(primary);
    const tags = f.byTag ? Object.entries(f.byTag).filter(([, n]) => n > 0).map(([t, n]) => `${t} ${fmt(n)}`) : [];
    headTotal.innerHTML = `${esc(primary.totalLabel || "Total")}:<b class="${f.total ? "" : "is-zero"}">${esc(fmt(f.total))}</b>${esc(primary.unit || "")}${
      tags.length > 1 ? `<small>${esc(tags.join(" · "))}</small>` : ""}`;
  }

  function showTotal() {
    showHead();
    box.querySelectorAll("[data-fig]").forEach((el) => { el.textContent = figText(order[Number(el.dataset.fig)]); });
    if (!totalEl) return;
    if (hintMsg) { totalEl.innerHTML = `<span><b>${esc(hintMsg)}</b></span>`; return; }
    if (compact) {   // the line under the toolbar: how to use it, plus any other sets' figures
      const others = order.filter((s) => s !== primary).map(setFigures).filter((x) => x.n || x.arrows).map((x) => (x.type === "label"
        ? `${x.name}: ${x.counts.map((c) => `${c.code} × ${c.n}`).join(", ")}`
        : `${x.name}: ${x.totalLabel ? `${x.totalLabel} ` : ""}${fmt(x.total)}${x.unit ? ` ${x.unit}` : ""}`));
      totalEl.innerHTML = `<span>${tool === "erase"
        ? "Tap a mark, dot or line to remove it · Undo brings it back"
        : tool === "dot" || tool === "line" ? dotHint()
        : `Tap the picture to place the chosen value · tap it again to remove it · Erase removes dots and lines${anyLbl && showLabels ? " · Tap a label to change it" : ""}`}</span>${
        others.map((o) => `<span><b>${esc(o)}</b></span>`).join("")}`;
      return;
    }
    // The totals are beside each set's name, so this line just says what a tap does
    totalEl.innerHTML = `<span>${tool === "erase"
      ? "Tap a mark, dot or line to remove it. Undo brings it back."
      : tool === "mark"
        ? `Placing <b>${esc(placingText())}</b>. Tap the picture to add it, or tap a mark again to remove it.${anyLbl && showLabels ? " Tap a label to change it." : ""}`
        : tool === "dot" || tool === "line" ? dotHint()
        : "Draw on the picture. Choose a value above to place marks again."}</span>`;
  }

  function redraw() {
    g.clearRect(0, 0, W, H);
    if (baseImg && W) g.drawImage(baseImg, 0, 0, W, H);
    ops.forEach(drawOp);
    undoBtn.disabled = !history.length;
    clearBtn.disabled = !ops.length && !baseImg;
    showTotal();
  }
  const changed = () => { closeLblEd(); redraw(); box.dispatchEvent(new Event("input", { bubbles: true })); };

  function undo() {
    const h = history.pop();
    if (!h) return;
    if (h.add) {
      const i = ops.indexOf(h.add);
      if (i >= 0) ops.splice(i, 1);
      if (h.add === pending) { pending = null; hover = null; }
    }
    else if (h.joined) {   // point B goes; point A waits again
      h.joined.b = null;
      h.joined.v = null;   // its value goes with point B
      if (ops.includes(h.joined) && tool === (h.joined.plain ? "line" : "dot")) pending = h.joined;
    }
    else if (h.removed) ops.splice(Math.min(h.at, ops.length), 0, h.removed);
    else if (h.replaced) { const i = ops.indexOf(h.by); if (i >= 0) ops[i] = h.replaced; }
    else if (h.cleared) { ops.splice(0, ops.length, ...h.cleared); baseImg = h.base; }
    changed();
  }

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * W / r.width, (e.clientY - r.top) * H / r.height];
  };
  // The active set's mark under the finger (the top one if they overlap), or -1
  const hitMark = (x, y, setId) => {
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i];
      if (o.type === "mark" && o.setId === setId && Math.hypot(o.x - x, o.y - y) <= o.r * 1.2 + px(6)) return i;
    }
    return -1;
  };
  // Anything under the finger (the top one first): a mark, a dot or a pen line. About a fingertip wide.
  const hitAny = (x, y) => {
    const tol = px(10);
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i];
      if (o.type === "mark" && Math.hypot(o.x - x, o.y - y) <= o.r * 1.2 + tol * 0.3) return i;
      if (o.type === "mark" && o.lbl && showLabels) {   // its label
        const p = lblBox(o);
        if (Math.abs(x - p.cx) <= p.w / 2 + tol * 0.3 && Math.abs(y - p.cy) <= p.h / 2 + tol * 0.3) return i;
      }
      if (o.type === "dot" && Math.hypot(o.x - x, o.y - y) <= o.r + tol) return i;
      if (o.type === "link") {   // either dot, or anywhere on the line
        if (Math.hypot(o.a[0] - x, o.a[1] - y) <= o.r + tol) return i;
        if (o.b && segDist(x, y, o.a[0], o.a[1], o.b[0], o.b[1]) <= Math.max(o.r, o.width / 2) + tol) return i;
        if (o.b && o.v != null) {   // its value label
          const p = pillBox(o);
          if (Math.abs(x - p.cx) <= p.w / 2 + tol * 0.3 && Math.abs(y - p.cy) <= p.h / 2 + tol * 0.3) return i;
        }
      }
      if (o.type === "pen") {
        const lim = o.width / 2 + tol;
        const pts = o.points;
        for (let k = 0; k < pts.length; k++) {
          const [ax, ay] = pts[k];
          const [bx, by] = pts[Math.min(k + 1, pts.length - 1)];
          if (segDist(x, y, ax, ay, bx, by) <= lim) return i;
        }
      }
    }
    return -1;
  };

  // Marks, Dot, Line and Erase act on a tap (finger lifted without moving), so a swipe over the picture scrolls the page.
  // Draw starts straight away, as it always has.
  let tap = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (!W) return;
    if (tool !== "pen") { tap = { id: e.pointerId, cx: e.clientX, cy: e.clientY }; return; }
    e.preventDefault();
    closeLblEd();
    const [x, y] = pos(e);
    canvas.setPointerCapture(e.pointerId);
    current = { type: "pen", colour, width: penWidth(), points: [[x, y]] };
    ops.push(current);
    history.push({ add: current });
    redraw();
  });
  function tapAt(x, y) {
    closeLblEd();
    if (tool === "mark") {   // tapping a label: change it for this mark
      const li = hitLbl(x, y);
      if (li >= 0) { openLblEd(li); return; }
    }
    if (tool === "erase") {
      const i = hitAny(x, y);
      if (i >= 0) {
        if (ops[i] === pending) { pending = null; hover = null; }
        history.push({ removed: ops[i], at: i });
        ops.splice(i, 1);
        changed();
      }
      return;
    }
    if (tool === "mark") {
      const r = markRadius();
      // Kept whole inside the picture, so a mark near the edge is easy to see and to tap off
      const next = makeMark({ x: Math.min(Math.max(x, r), W - r), y: Math.min(Math.max(y, r), H - r), r });
      const hit = hitMark(x, y, next.setId);
      if (hit < 0 && onBackground(x, y)) { flashHint("That's outside the picture. Tap on the picture itself to place a mark."); return; }
      if (hit >= 0) {
        const m = ops[hit];
        const same = (m.label ? m.code === next.code : m.v === next.v) && (m.tag || 0) === (next.tag || 0);
        if (same) { history.push({ removed: m, at: hit }); ops.splice(hit, 1); }
        else {   // a changed label on this mark stays
          const by = { ...next, x: m.x, y: m.y, r: m.r, ...(m.lblOwn ? { lbl: m.lbl, lblOwn: true, lfs: m.lfs } : {}) };
          ops[hit] = by;
          history.push({ replaced: m, by });
        }
      } else {
        ops.push(next);
        history.push({ add: next });
      }
      changed();
      return;
    }
    if (tool === "dot" || tool === "line") {
      if (onBackground(x, y)) { flashHint("That's outside the picture. Tap on the picture itself."); return; }
      const av = arrowValue();
      if (av === "bad") { avalWarn = true; showTotal(); focusOther(); return; }
      if (pending && ops.includes(pending)) {   // point B: join it to point A
        pending.b = [x, y];
        if (av) Object.assign(pending, av);   // its value, written next to point A
        history.push({ joined: pending });
        pending = null;
        hover = null;
      } else {                                  // point A
        pending = { type: "link", plain: tool === "line", colour, r: dotRadius(), width: linkWidth(), a: [x, y], b: null };
        ops.push(pending);
        history.push({ add: pending });
      }
      changed();
      return;
    }
  }
  canvas.addEventListener("pointermove", (e) => {
    if (tap && tap.id === e.pointerId && Math.hypot(e.clientX - tap.cx, e.clientY - tap.cy) > 10) tap = null;   // a swipe, not a tap
    if (pending && (tool === "dot" || tool === "line") && e.pointerType === "mouse") { hover = pos(e); redraw(); return; }
    if (!current) return;
    current.points.push(pos(e));
    redraw();
  });
  const finish = () => { if (current) { current = null; changed(); } };
  canvas.addEventListener("pointerup", (e) => {
    finish();
    const t = tap;
    tap = null;
    if (!t || t.id !== e.pointerId || !W || Math.hypot(e.clientX - t.cx, e.clientY - t.cy) > 10) return;
    const [x, y] = pos(e);
    tapAt(x, y);
  });
  canvas.addEventListener("pointercancel", () => { tap = null; finish(); });   // the browser took the touch to scroll
  canvas.addEventListener("pointerleave", () => { if (hover) { hover = null; redraw(); } });

  const pickOne = (list, b) => list.forEach((x) => {
    const on = x === b;
    x.classList.toggle("is-on", on);
    x.setAttribute("aria-pressed", String(on));
  });
  const setActive = (si) => {
    active = si;
    box.querySelectorAll("[data-setrow]").forEach((r) => r.classList.toggle("is-active", Number(r.dataset.setrow) === si));
  };
  const setTool = (t) => {
    const was = tool;
    tool = t;
    pickOne(box.querySelectorAll("[data-tool]"), box.querySelector(`[data-tool="${t}"]`));
    if (t !== was) { pending = null; hover = null; }   // a lone point A stays as a single dot
    closeLblEd();
    const plain = t === "pen" || t === "dot" || t === "line";   // colour and size only matter for drawing
    box.querySelector(".an-colours").hidden = !plain;
    box.querySelector('[data-role="sizes"]').hidden = !plain;
    if (marksRow) marksRow.classList.toggle("is-idle", t !== "mark");
    stage.classList.toggle("is-erasing", t === "erase");
    canvas.style.touchAction = t === "pen" ? "none" : "manipulation";   // Draw keeps the finger; everything else lets the page scroll
    if (t !== "dot" && t !== "line") { pending = null; hover = null; }
    avalWarn = false;
    showAvals();
    redraw();
  };

  box.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || !box.contains(b)) return;
    if (b.dataset.tool) setTool(b.dataset.tool);
    else if (b.dataset.colour) { colour = b.dataset.colour; pickOne(box.querySelectorAll("[data-colour]"), b); }
    else if (b.dataset.size) { size = b.dataset.size; pickOne(box.querySelectorAll("[data-size]"), b); }
    else if (b.dataset.pick !== undefined) {
      const [si, i] = b.dataset.pick.split(":").map(Number);
      sel[si] = i;
      pickOne(b.closest("[data-setrow]").querySelectorAll("[data-pick]"), b);
      setActive(si);
      setTool("mark");
    } else if (b.dataset.tag !== undefined) {
      const [si, i] = b.dataset.tag.split(":").map(Number);
      tagSel[si] = i;
      pickOne(b.closest("[data-setrow]").querySelectorAll("[data-tag]"), b);
      setActive(si);
      setTool("mark");
    } else if (b.dataset.aval !== undefined) {
      const st = avalState(Number(avalsEl.dataset.si));
      st.pick = b.dataset.aval;
      avalWarn = false;
      showAvals();
      showTotal();
      if (st.pick === "other") focusOther();
    } else if (b.dataset.act === "labels") {
      showLabels = !showLabels;
      b.classList.toggle("is-on", showLabels);
      b.setAttribute("aria-pressed", String(showLabels));
      changed();   // the saved picture shows what's on screen
    } else if (b.dataset.act === "undo") undo();
    else if (b.dataset.act === "clear") {
      if (!ops.length && !baseImg) return;
      history.push({ cleared: ops.slice(), base: baseImg });
      ops.length = 0;
      pending = null;
      hover = null;
      baseImg = null;
      changed();
    }
  });
  canvas.style.touchAction = tool === "pen" ? "none" : "manipulation";
  showTotal();
  // A picture already in memory may not fire "load" again: set it up now, once everything above exists
  if (img.complete && img.naturalWidth && !W) setup();

  return {
    isEmpty: () => !ops.length && !baseImg,
    // Anything changed since it opened (a restored record's markings count as the start)
    isChanged: () => history.length > 0,
    // Lines, dots and arrows as 0 to 1 of the picture, saved with the record so they can be changed later.
    // Flat number lists, because Firestore can't store a list inside a list. null if there's too much to keep.
    strokeData: () => {
      if (!W) return [];
      const q = (n) => +Number(n).toFixed(4);
      const out = [];
      let n = 0;
      ops.forEach((o) => {
        if (o.type === "pen") {
          const p = [];
          let lx = 0, ly = 0;
          o.points.forEach(([x, y], i) => {
            if (i && i < o.points.length - 1 && Math.hypot(x - lx, y - ly) < W / 600) return;   // near-duplicate points
            p.push(q(x / W), q(y / H));
            lx = x; ly = y;
          });
          n += p.length;
          out.push({ t: "pen", c: o.colour, w: q(o.width / W), p: p.join(" ") });
        } else if (o.type === "dot") {
          out.push({ t: "dot", c: o.colour, r: q(o.r / W), x: q(o.x / W), y: q(o.y / H) });
        } else if (o.type === "link") {
          const s = o.v != null ? order[o.si] : null;
          out.push({ t: o.plain ? "line" : "arrow", c: o.colour, r: q(o.r / W), w: q(o.width / W),
            a: [q(o.a[0] / W), q(o.a[1] / H)], b: o.b ? [q(o.b[0] / W), q(o.b[1] / H)] : null,
            ...(s ? { v: o.v, setId: o.setId, ...(tagsOf(s).length ? { tag: tagsOf(s)[o.tag || 0] } : {}) } : {}) });
        }
      });
      return n > 20000 ? null : out;
    },
    toDataURL: () => {
      if (!(ops.length || baseImg) || !W) return "";
      const p = pending, h = hover;
      pending = null;   // draw without the waiting ring or the guide line
      hover = null;
      redraw();
      const url = canvas.toDataURL("image/png");
      pending = p;
      hover = h;
      redraw();
      return url;
    },
    // The first number set's total (for Calculations and Consumables)
    total: primary ? () => sum(countedOf(primary)) : null,
    // The question's answer sets the tag: every mark takes it, and so do new marks. Each change can be undone.
    // → true if the answer is one of the tags
    setTag: (name) => {
      const k = (t) => String(t || "").toLowerCase().replace(/[^a-z]/g, "");
      let known = false, n = 0;
      order.forEach((s, si) => {
        const b = tagsOf(s).findIndex((t) => k(t) === k(name));
        if (b < 0) return;
        known = true;
        tagSel[si] = b;
        const btn = box.querySelector(`[data-tag="${si}:${b}"]`);
        if (btn) pickOne(btn.closest("[data-setrow]").querySelectorAll("[data-tag]"), btn);
      });
      if (!known) return false;
      ops.forEach((o, i) => {
        if (o.type !== "mark") return;
        const b = tagsOf(order[o.si]).findIndex((t) => k(t) === k(name));
        if (b < 0 || (o.tag || 0) === b) return;
        const by = { ...o, tag: b };
        ops[i] = by;
        history.push({ replaced: o, by });
        n++;
      });
      if (n) changed(); else redraw();
      return true;
    },
    // Every mark with one tag gets the other (e.g. "treatment" → "touchup", matched by tag name), and new marks follow.
    // Each change can be undone. → how many marks changed
    retag: (from, to) => {
      const k = (t) => String(t || "").toLowerCase().replace(/[^a-z]/g, "");
      const idx = (s, want) => tagsOf(s).findIndex((t) => k(t) === k(want));
      let n = 0;
      ops.forEach((o, i) => {
        if (o.type !== "mark") return;
        const s = order[o.si];
        const a = idx(s, from), b = idx(s, to);
        if (a < 0 || b < 0 || (o.tag || 0) !== a) return;
        const by = { ...o, tag: b };
        ops[i] = by;
        history.push({ replaced: o, by });
        n++;
      });
      order.forEach((s, si) => {
        const a = idx(s, from), b = idx(s, to);
        if (a < 0 || b < 0 || tagSel[si] !== a) return;
        tagSel[si] = b;
        const btn = box.querySelector(`[data-tag="${si}:${b}"]`);
        if (btn) pickOne(btn.closest("[data-setrow]").querySelectorAll("[data-tag]"), btn);
      });
      if (n) changed(); else redraw();
      return n;
    },
    markData: marking ? () => {
      const setsOut = order.map(setFigures);
      const prim = primary ? setsOut.find((x) => x.id === primary.id) : null;
      return {
        marks: markOps().map((o) => {
          const s = order[o.si];
          const tags = tagsOf(s);
          return {
            x: +(o.x / W).toFixed(4), y: +(o.y / H).toFixed(4), set: s.name, setId: o.setId,
            ...(o.label ? { code: o.code } : { v: o.v }),
            ...(o.lbl && showLabels ? { label: o.lbl } : {}),
            ...(tags.length ? { tag: tags[o.tag || 0] } : {}),
          };
        }),
        arrows: arrowOps().map((o) => {
          const s = order[o.si];
          const tags = tagsOf(s);
          return {
            ax: +(o.a[0] / W).toFixed(4), ay: +(o.a[1] / H).toFixed(4), bx: +(o.b[0] / W).toFixed(4), by: +(o.b[1] / H).toFixed(4),
            line: !!o.plain, v: o.v, set: s.name, setId: o.setId, ...(tags.length ? { tag: tags[o.tag || 0] } : {}),
          };
        }),
        sets: setsOut,
        ...(prim ? { total: prim.total, byTag: prim.byTag || {}, unit: prim.unit, setName: prim.name, setId: prim.id,
          totalLabel: prim.totalLabel || "" } : {}),
      };
    } : null,
  };
}


// Sets up drawing (and marks) on every drawable picture on a page. Returns { fieldId: annotator }.
// into: an existing map to fill (the pictures load later, so the caller keeps hold of the same object)
export function attachAnnotators(root, fields, { markSets = [], initial = null, onInitial = null, restore = false, into = null } = {}) {
  const map = into || {};
  (fields || []).forEach((f) => {
    if (f.type !== "image" || !f.annotate || f.source === "staff" || !f.fileId) return;
    const box = root.querySelector(`[data-annot-img="${CSS.escape(f.id)}"]`);
    if (!box) return;
    const wantsMarks = f.markMode === "marks";
    const ids = Array.isArray(f.markSetIds) && f.markSetIds.length ? f.markSetIds : f.markSetId ? [f.markSetId] : [];
    const sets = wantsMarks ? ids.map((id) => (markSets || []).find((s) => s.id === id)).filter(Boolean) : [];
    const start = () => {
      box.innerHTML = '<span class="fe-help">Loading the picture…</span>';
      loadBankImage(f.fileId)
      .then((src) => {
        if (!box.isConnected) return;
        const chart = f.chartLayout === "header";
        const head = chart && box.closest(".fe-chart") ? box.closest(".fe-chart").querySelector("[data-chart-total]") : null;
        // A choose-one question under the picture that has every tag as a choice sets the marks' tag
        const k = (t) => String(t || "").toLowerCase().replace(/[^a-z]/g, "");
        const tagged = sets.find((s) => s.type !== "label" && s.tagMarks && (s.tags || []).filter(Boolean).length);
        const tagQ = !!tagged && (f.questions || []).some((q) => ["radio", "choice", "dropdown", undefined, ""].includes(q && q.type)
          && tagged.tags.filter(Boolean).every((t) => (q.options || []).some((o) => k(o) === k(t))));
        map[f.id] = createAnnotator(box, src, { sets, compact: chart, headTotal: head, tagQ,
          initial: initial && initial[f.id], restore, onInitial: onInitial && ((s) => onInitial(f, s)) });
        if (wantsMarks && sets.length < ids.length) {
          box.insertAdjacentHTML("afterbegin", `<p class="an-warn">${sets.length
            ? "One of this picture's marking sets has been deleted."
            : "This picture's marking sets have been deleted, so only drawing is available."} Choose sets again in Form Builder.</p>`);
        }
      })
      .catch((err) => {
        if (!box.isConnected) return;
        console.warn("Picture not loaded:", f.fileId, err);
        if (isGone(err)) {
          box.innerHTML = '<span class="fe-img-missing">This picture is missing from the Image Bank. Ask an Admin to choose it again in Form Builder.</span>';
          return;
        }
        box.innerHTML = `<span class="fe-img-missing" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
          The picture didn't load. The rest of the form still works.${bankErrCode(err) ? ` <small class="muted">(${esc(bankErrCode(err))})</small>` : ""}
          <button type="button" class="lh-btn" data-annot-retry>Try again</button></span>`;
        box.querySelector("[data-annot-retry]").addEventListener("click", start, { once: true });
        // Lost connection: load it again as soon as it's back
        window.addEventListener("online", () => { if (box.isConnected && !map[f.id]) start(); }, { once: true });
      });
    };
    start();
  });
  return map;
}
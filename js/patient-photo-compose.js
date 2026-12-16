// Create before and after: two photos put together into one picture, side by side or one above the other.
// The two photos are only used inside this window, in memory: they're never uploaded or saved.
// Only the finished picture leaves this window (and is then saved like any other patient photo).
import { confirmDialog } from "./dialog.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SHAPES = { portrait: ["Portrait", 3, 4], square: ["Square", 1, 1], landscape: ["Landscape", 4, 3] };
const HALF = 1500;   // the long side of each half in the finished picture, in pixels
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
const NAMES = { b: "Before", a: "After" };

function loadFile(file) {
  return new Promise((ok, bad) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => ok({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      bad(new Error("That photo can't be opened here. Save it as a JPG or PNG first, then try again."));
    };
    img.src = url;
  });
}

// One photo in its half: it always fills the half ("cover"), zoomed and moved as set. Keeps the move inside the edges.
function drawCell(g, sl, x0, y0, cw, ch) {
  const iw = sl.img.naturalWidth || 1;
  const ih = sl.img.naturalHeight || 1;
  const sc = Math.max(cw / iw, ch / ih) * sl.zoom;
  const dw = iw * sc;
  const dh = ih * sc;
  const mx = (dw - cw) / 2;
  const my = (dh - ch) / 2;
  const ox = clamp(sl.x * cw, -mx, mx);
  const oy = clamp(sl.y * ch, -my, my);
  sl.x = ox / cw;
  sl.y = oy / ch;
  g.save();
  g.beginPath();
  g.rect(x0, y0, cw, ch);
  g.clip();
  g.drawImage(sl.img, x0 + (cw - dw) / 2 + ox, y0 + (ch - dh) / 2 + oy, dw, dh);
  g.restore();
}

// Resolves with { file, layout } (the finished picture, "side" or "stacked"), or null if cancelled
export function composeBeforeAfter() {
  return new Promise((resolve) => {
    const slots = { b: null, a: null };   // { img, url, name, zoom, x, y }
    let layout = "side";
    let shape = "portrait";
    let divider = true;
    let guides = true;
    let out = null;
    let s = 1;
    let drag = null;
    let pickFor = "b";
    let busy = false;
    const chip = (attr, val, label) => `<button type="button" class="pm-chip" ${attr}="${val}">${label}</button>`;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog pc-dlg";
    dlg.innerHTML = `
      <div class="ib-prev-head"><strong>Create before and after</strong>
        <div class="ib-prev-acts"><button type="button" class="lh-btn is-quiet" data-pc="cancel">Cancel</button></div></div>
      <p class="pc-lead">Add the before photo and the after photo. Drag each one to line them up, and zoom so both are the same size.
        Only the finished picture is saved: the two separate photos aren't kept.</p>
      <div class="pc-bar">
        <div class="pc-grp"><small>Layout</small>${chip("data-lay", "side", "Side by side")}${chip("data-lay", "stacked", "One above the other")}</div>
        <div class="pc-grp"><small>Shape</small>${Object.entries(SHAPES).map(([k, [l]]) => chip("data-shape", k, l)).join("")}</div>
        <label class="pc-tog"><input type="checkbox" data-opt="divider" checked /><span>Dividing line</span></label>
        <label class="pc-tog"><input type="checkbox" data-opt="guides" checked /><span>Guide lines</span></label>
      </div>
      <div class="pc-stage" data-role="stage"><canvas class="pc-canvas"></canvas></div>
      <div class="pc-slots" data-role="slots"></div>
      <input type="file" accept="image/*" data-role="file" hidden />
      <p class="lh-error" role="alert" hidden></p>
      <div class="pc-foot"><span class="ib-sp"></span>
        <button type="button" class="lh-btn is-quiet" data-pc="cancel">Cancel</button>
        <button type="button" class="lh-btn is-primary" data-pc="next" disabled>Next: photo details</button></div>`;
    const $ = (q) => dlg.querySelector(q);
    const canvas = $(".pc-canvas");
    const ctx = canvas.getContext("2d");
    const fileIn = $('[data-role="file"]');
    const err = $(".lh-error");
    const fail = (t) => { err.textContent = t; err.hidden = false; };

    function dims() {
      const [, aw, ah] = SHAPES[shape];
      const cw = aw >= ah ? HALF : Math.round((HALF * aw) / ah);
      const ch = aw >= ah ? Math.round((HALF * ah) / aw) : HALF;
      const gap = divider ? Math.max(4, Math.round(Math.max(cw, ch) * 0.008)) : 0;
      const side = layout === "side";
      return {
        cw, ch, W: side ? cw * 2 + gap : cw, H: side ? ch : ch * 2 + gap,
        cells: { b: { x: 0, y: 0 }, a: side ? { x: cw + gap, y: 0 } : { x: 0, y: ch + gap } },
      };
    }
    // The picture. preview: also the empty spaces, the Before / After tags and the guide lines (never saved).
    function paint(g, D, preview) {
      g.fillStyle = "#fff";
      g.fillRect(0, 0, D.W, D.H);
      const px = 14 / s;
      ["b", "a"].forEach((k) => {
        const c = D.cells[k];
        const sl = slots[k];
        if (sl) drawCell(g, sl, c.x, c.y, D.cw, D.ch);
        else if (preview) {
          g.fillStyle = "#e2e8f0";
          g.fillRect(c.x, c.y, D.cw, D.ch);
          g.fillStyle = "#475569";
          g.textAlign = "center";
          g.textBaseline = "middle";
          g.font = `700 ${px * 1.6}px system-ui, sans-serif`;
          g.fillText(`+ ${NAMES[k]} photo`, c.x + D.cw / 2, c.y + D.ch / 2 - px);
          g.font = `400 ${px}px system-ui, sans-serif`;
          g.fillText("Tap here, or drop a photo", c.x + D.cw / 2, c.y + D.ch / 2 + px * 1.2);
        }
        if (preview && sl) {
          g.font = `700 ${px}px system-ui, sans-serif`;
          const w = g.measureText(NAMES[k].toUpperCase()).width + px;
          g.fillStyle = "rgba(15, 23, 42, .7)";
          g.fillRect(c.x + px / 2, c.y + px / 2, w, px * 1.6);
          g.fillStyle = "#fff";
          g.textAlign = "left";
          g.textBaseline = "middle";
          g.fillText(NAMES[k].toUpperCase(), c.x + px, c.y + px / 2 + px * 0.8);
        }
      });
      if (preview && guides && (slots.b || slots.a)) {
        g.save();
        g.strokeStyle = "rgba(56, 189, 248, .9)";
        g.lineWidth = 1.5 / s;
        g.setLineDash([8 / s, 6 / s]);
        g.beginPath();
        if (layout === "side") {
          [1, 2].forEach((i) => { const y = (D.ch * i) / 3; g.moveTo(0, y); g.lineTo(D.W, y); });
        } else {
          [1, 2].forEach((i) => { const x = (D.cw * i) / 3; g.moveTo(x, 0); g.lineTo(x, D.H); });
        }
        g.stroke();
        g.restore();
      }
    }
    function redraw() {
      const D = dims();
      ctx.clearRect(0, 0, D.W, D.H);
      paint(ctx, D, true);
    }
    function fit() {
      const D = dims();
      const stage = $('[data-role="stage"]');
      s = Math.min(Math.max(200, stage.clientWidth - 16) / D.W, Math.max(240, innerHeight * 0.5) / D.H);
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(D.W * s * dpr);
      canvas.height = Math.round(D.H * s * dpr);
      canvas.style.width = `${Math.round(D.W * s)}px`;
      canvas.style.height = `${Math.round(D.H * s)}px`;
      ctx.setTransform(s * dpr, 0, 0, s * dpr, 0, 0);
      redraw();
    }
    function marks() {
      dlg.querySelectorAll("[data-lay]").forEach((b) => b.classList.toggle("is-on", b.dataset.lay === layout));
      dlg.querySelectorAll("[data-shape]").forEach((b) => b.classList.toggle("is-on", b.dataset.shape === shape));
    }
    function drawSlots() {
      $('[data-role="slots"]').innerHTML = ["b", "a"].map((k) => {
        const sl = slots[k];
        return `<div class="pc-slot${sl ? " is-set" : ""}">
          <div class="pc-slot-h"><b>${NAMES[k]}</b><small>${sl ? esc(sl.name) : "No photo yet"}</small></div>
          ${sl ? `<label class="pc-zoom"><small>Zoom</small><input type="range" data-zoom="${k}" min="1" max="5" step="0.01" value="${sl.zoom}" /></label>` : ""}
          <div class="pc-slot-acts">
            <button type="button" class="lh-btn${sl ? " is-quiet" : " is-primary"}" data-choose="${k}">${sl ? "Replace" : `Choose the ${NAMES[k].toLowerCase()} photo`}</button>
            ${sl ? `<button type="button" class="lh-btn is-quiet" data-reset="${k}">Re-centre</button>` : ""}
          </div></div>`;
      }).join(`<button type="button" class="pc-swap" data-pc="swap" title="Swap before and after"${slots.a || slots.b ? "" : " disabled"}>⇄</button>`);
    }
    const sync = () => { $('[data-pc="next"]').disabled = busy || !slots.b || !slots.a; };
    const refresh = () => { fit(); drawSlots(); sync(); };

    async function setSlot(k, file) {
      if (!file) return;
      if (file.size > 40 * 1024 * 1024) { fail("That photo is too large (40 MB maximum)."); return; }
      try {
        const { img, url } = await loadFile(file);
        if (!dlg.isConnected) { URL.revokeObjectURL(url); return; }
        const first = !slots.b && !slots.a;
        if (slots[k]) URL.revokeObjectURL(slots[k].url);
        slots[k] = { img, url, name: file.name, zoom: 1, x: 0, y: 0 };
        if (first) {   // the shape follows the first photo
          const r = (img.naturalWidth || 1) / (img.naturalHeight || 1);
          shape = r < 0.85 ? "portrait" : r > 1.18 ? "landscape" : "square";
          marks();
        }
        err.hidden = true;
        refresh();
      } catch (ex) { fail(ex.message); }
    }
    function choose(k) {
      pickFor = k;
      fileIn.value = "";
      fileIn.click();
    }

    /* --- lining up: drag to move, wheel or slider to zoom --- */
    const at = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s }; };
    const cellAt = (q) => {
      const D = dims();
      return ["b", "a"].find((k) => {
        const c = D.cells[k];
        return q.x >= c.x && q.x <= c.x + D.cw && q.y >= c.y && q.y <= c.y + D.ch;
      });
    };
    canvas.addEventListener("pointerdown", (e) => {
      if (e.button > 0) return;
      const q = at(e);
      const k = cellAt(q);
      if (!k) return;
      if (!slots[k]) { choose(k); return; }
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      drag = { k, id: e.pointerId, lx: q.x, ly: q.y };
      canvas.style.cursor = "grabbing";
    });
    canvas.addEventListener("pointermove", (e) => {
      const q = at(e);
      if (!drag) { const k = cellAt(q); canvas.style.cursor = !k ? "default" : slots[k] ? "grab" : "pointer"; return; }
      if (e.pointerId !== drag.id) return;
      const D = dims();
      const sl = slots[drag.k];
      sl.x += (q.x - drag.lx) / D.cw;
      sl.y += (q.y - drag.ly) / D.ch;
      drag.lx = q.x;
      drag.ly = q.y;
      redraw();
    });
    const endDrag = (e) => { if (drag && e.pointerId === drag.id) { drag = null; canvas.style.cursor = "grab"; } };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
    canvas.addEventListener("wheel", (e) => {
      const k = cellAt(at(e));
      if (!k || !slots[k]) return;
      e.preventDefault();
      slots[k].zoom = clamp(slots[k].zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 1, 5);
      const r = dlg.querySelector(`[data-zoom="${k}"]`);
      if (r) r.value = slots[k].zoom;
      redraw();
    }, { passive: false });

    // Photos dropped on the window: two fill Before then After; one goes where it was dropped
    const stage = $('[data-role="stage"]');
    stage.addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); });
    stage.addEventListener("drop", (e) => {
      const files = [...((e.dataTransfer && e.dataTransfer.files) || [])].filter((f) => /^image\//.test(f.type) || !f.type);
      if (!files.length) return;
      e.preventDefault();
      if (files.length > 1) { setSlot("b", files[0]).then(() => setSlot("a", files[1])); return; }
      setSlot(cellAt(at(e)) || (!slots.b ? "b" : "a"), files[0]);
    });
    fileIn.addEventListener("change", () => setSlot(pickFor, fileIn.files[0]));

    /* --- finishing --- */
    async function next() {
      if (!slots.b || !slots.a || busy) return;
      busy = true;
      sync();
      try {
        const D = dims();
        const c = document.createElement("canvas");
        c.width = D.W;
        c.height = D.H;
        paint(c.getContext("2d"), D, false);
        const blob = await toBlob(c, "image/jpeg", 0.92);
        if (!blob) throw new Error("The picture couldn't be made. Try again.");
        out = { file: new File([blob], "before-and-after.jpg", { type: "image/jpeg", lastModified: Date.now() }), layout };
        dlg.close();
      } catch (ex) {
        busy = false;
        sync();
        fail(ex.message || "The picture couldn't be made. Try again.");
      }
    }
    async function leave() {
      if ((slots.b || slots.a) && !(await confirmDialog({
        title: "Close without making the before and after?",
        message: "Nothing has been saved, and the photos you chose aren't kept.",
        confirmLabel: "Close", tone: "warning",
      }))) return;
      dlg.close();
    }

    dlg.addEventListener("click", (e) => {
      const t = e.target;
      const ly = t.closest("[data-lay]");
      if (ly) { layout = ly.dataset.lay; marks(); fit(); return; }
      const sh = t.closest("[data-shape]");
      if (sh) { shape = sh.dataset.shape; marks(); fit(); return; }
      const ch = t.closest("[data-choose]");
      if (ch) { choose(ch.dataset.choose); return; }
      const rs = t.closest("[data-reset]");
      if (rs) { Object.assign(slots[rs.dataset.reset], { zoom: 1, x: 0, y: 0 }); refresh(); return; }
      const b = t.closest("[data-pc]");
      if (!b || b.disabled) return;
      if (b.dataset.pc === "cancel") leave();
      else if (b.dataset.pc === "next") next();
      else if (b.dataset.pc === "swap") { [slots.b, slots.a] = [slots.a, slots.b]; refresh(); }
    });
    dlg.addEventListener("input", (e) => {
      const k = e.target.dataset && e.target.dataset.zoom;
      if (k && slots[k]) { slots[k].zoom = clamp(Number(e.target.value) || 1, 1, 5); redraw(); }
    });
    dlg.addEventListener("change", (e) => {
      const o = e.target.dataset && e.target.dataset.opt;
      if (o === "divider") { divider = e.target.checked; fit(); }
      else if (o === "guides") { guides = e.target.checked; redraw(); }
    });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); if (!busy) leave(); });
    const onResize = () => fit();
    window.addEventListener("resize", onResize);
    dlg.addEventListener("close", () => {
      window.removeEventListener("resize", onResize);
      // The two photos are let go here: nothing of them is kept
      ["b", "a"].forEach((k) => { if (slots[k]) { URL.revokeObjectURL(slots[k].url); slots[k] = null; } });
      dlg.remove();
      resolve(out);
    });

    document.body.appendChild(dlg);
    dlg.showModal();
    marks();
    refresh();
  });
}
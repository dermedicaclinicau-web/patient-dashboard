// The privacy copy of a patient photo. Identifying features are covered, never changed or made up: eyes, tattoos,
// birthmarks, jewellery, the background. Before and After and a logo can be written on it. The AI models run in
// this browser: the photo is never sent anywhere. The original photo is never changed.
import { db } from "./firebase-config.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { bankImage, bankAskAi, bankError } from "./image-bank-api.js";
import { photoFull, photoSaveMask, photoClearMask, photoError } from "./patient-photos-api.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const EYE = ic('<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>');
const GEM = ic('<path d="M6 3h12l4 6-10 12L2 9z"/><path d="M2 9h20"/><path d="M12 21 8 9l4-6 4 6z"/>');
const MP = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
const SEG_MODEL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite";
// Face mesh points around both eyes and eyebrows (MediaPipe numbering)
const EYES = [33, 133, 159, 145, 160, 144, 158, 153, 70, 63, 105, 66, 107,
  263, 362, 386, 374, 387, 373, 385, 380, 300, 293, 334, 296, 336];
const CHECKS = ["Eyes: Find the eyes", "Rings, bracelets and piercings: Tap to hide",
  "Tattoos, birthmarks and distinctive scars: Tap to hide, the Wand or the Brush",
  "The background: name badges, screens, mirrors, other people"];
const LOOKS = { dark: "Dark", light: "Light", plain: "Text only" };
const FILLS = [["pixel", "Pixelate"], ["blur", "Blur"], ["black", "Black"], ["ai", "Remove (AI)"]];
const BA_LAYOUT = ["side", "stacked"];
const STYLE_KEY = "pm-style";   // the last look and logo chosen (this computer only, never patient data)
const FONT = (px) => `700 ${Math.round(px)}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
const toBlob = (c, type, q) => new Promise((r) => c.toBlob(r, type, q));
const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const clamp = (v, lo, hi) => (hi < lo ? (lo + hi) / 2 : Math.min(Math.max(v, lo), hi));
const loadImg = (src) => new Promise((ok, bad) => {
  const im = new Image();
  im.onload = () => ok(im);
  im.onerror = () => bad(new Error("The picture couldn't be opened."));
  im.src = src;
});
function savedStyle() { try { return JSON.parse(localStorage.getItem(STYLE_KEY)) || {}; } catch { return {}; } }

// The face finder: loaded the first time it's needed, then kept for the rest of the visit
let lmJob = null;
function landmarker() {
  if (!lmJob) {
    lmJob = (async () => {
      const { FilesetResolver, FaceLandmarker } = await import(`${MP}/vision_bundle.mjs`);
      const files = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
      const make = (delegate) => FaceLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: "IMAGE", numFaces: 6,
        minFaceDetectionConfidence: 0.3, minFacePresenceConfidence: 0.3,
      });
      try { return await make("GPU"); } catch { return make("CPU"); }
    })();
    lmJob.catch(() => { lmJob = null; });
  }
  return lmJob;
}

// The background finder: labels every part of the photo (loaded the first time it's needed, kept for the visit).
// Labels: 0 background, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 other (jewellery, accessories)
let segJob = null;
function segmenter() {
  if (!segJob) {
    segJob = (async () => {
      const { FilesetResolver, ImageSegmenter } = await import(`${MP}/vision_bundle.mjs`);
      const files = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
      const make = (delegate) => ImageSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath: SEG_MODEL, delegate }, runningMode: "IMAGE",
        outputCategoryMask: true, outputConfidenceMasks: false,
      });
      try { return await make("GPU"); } catch { return make("CPU"); }
    })();
    segJob.catch(() => { segJob = null; });
  }
  return segJob;
}

// Tap to hide: outlines the one object that was tapped (a ring, a bracelet, a tattoo, a badge)
const TAP_MODEL = "https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite";
let tapJob = null;
function tapper() {
  if (!tapJob) {
    tapJob = (async () => {
      const { FilesetResolver, InteractiveSegmenter } = await import(`${MP}/vision_bundle.mjs`);
      const files = await FilesetResolver.forVisionTasks(`${MP}/wasm`);
      const make = (delegate) => InteractiveSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath: TAP_MODEL, delegate }, outputCategoryMask: false, outputConfidenceMasks: true,
      });
      try { return await make("GPU"); } catch { return make("CPU"); }
    })();
    tapJob.catch(() => { tapJob = null; });
  }
  return tapJob;
}

// The clinic logo: the one on the Form Builder letterhead ("" if there isn't one)
let clinicJob = null;
function clinicLogo() {
  if (!clinicJob) {
    clinicJob = getDoc(doc(db, "form_settings", "letterhead")).then((s) => String((s.exists() && s.data().logo) || ""));
    clinicJob.catch(() => { clinicJob = null; });
  }
  return clinicJob;
}

// "After · 6 weeks", from the treatment date and the photo date ("" when they're the same day)
function afterText(p) {
  const d = Math.round((Date.parse(`${p.takenDate}T00:00:00`) - Date.parse(`${p.apptDate}T00:00:00`)) / 864e5);
  if (!(d > 0)) return "";
  const u = (v, w) => `${v} ${w}${v === 1 ? "" : "s"}`;
  const span = d < 14 ? u(d, "day") : d < 70 ? u(Math.round(d / 7), "week")
    : d < 730 ? u(Math.round(d / 30.44), "month") : u(Math.round(d / 365.25), "year");
  return `After · ${span}`;
}

// One bar over both eyes and eyebrows, turned to follow the face.
// Covers: { x, y } centre (fractions of width and height), { w, h } (fractions of width), r (radians), k (bar or pixel), a (found by AI)
function eyeBar(lm, W, H) {
  const P = (i) => ({ x: lm[i].x * W, y: lm[i].y * H });
  const a = P(33);
  const b = P(263);
  let r = Math.atan2(b.y - a.y, b.x - a.x);
  if (Math.abs(r) > Math.PI / 2) r += r > 0 ? -Math.PI : Math.PI;   // keep it the right way up
  const u = { x: Math.cos(r), y: Math.sin(r) };
  const n = { x: -u.y, y: u.x };
  const pts = EYES.map(P);
  const m = pts.reduce((s, q) => ({ x: s.x + q.x / pts.length, y: s.y + q.y / pts.length }), { x: 0, y: 0 });
  let u0 = Infinity; let u1 = -Infinity; let n0 = Infinity; let n1 = -Infinity;
  pts.forEach((q) => {
    const dx = q.x - m.x;
    const dy = q.y - m.y;
    const pu = dx * u.x + dy * u.y;
    const pn = dx * n.x + dy * n.y;
    u0 = Math.min(u0, pu); u1 = Math.max(u1, pu); n0 = Math.min(n0, pn); n1 = Math.max(n1, pn);
  });
  const w = (u1 - u0) * 1.25;
  const h = Math.max((n1 - n0) * 1.3, w * 0.22);
  const cu = (u0 + u1) / 2;
  const cn = (n0 + n1) / 2;
  return { x: (m.x + u.x * cu + n.x * cn) / W, y: (m.y + u.y * cu + n.y * cn) / H, w: w / W, h: h / W, r, k: "bar", a: true };
}

// One cover, drawn in the photo's own pixels (the caller sets any scaling)
function drawBox(ctx, img, b, W, H) {
  const cx = b.x * W;
  const cy = b.y * H;
  const w = b.w * W;
  const h = b.h * W;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(b.r || 0);
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  if (b.k === "pixel") {
    ctx.clip();
    ctx.rotate(-(b.r || 0));
    const R = Math.hypot(w, h) / 2;   // the turned cover fits inside this square
    const x0 = Math.max(0, cx - R);
    const y0 = Math.max(0, cy - R);
    const x1 = Math.min(W, cx + R);
    const y1 = Math.min(H, cy + R);
    if (x1 > x0 && y1 > y0) {
      const block = Math.max(8, Math.round(Math.max(w, h) / 6));
      const t = document.createElement("canvas");
      t.width = Math.max(1, Math.round((x1 - x0) / block));
      t.height = Math.max(1, Math.round((y1 - y0) / block));
      t.getContext("2d").drawImage(img, x0, y0, x1 - x0, y1 - y0, 0, 0, t.width, t.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(t, x0 - cx, y0 - cy, x1 - x0, y1 - y0);
    }
  } else {
    ctx.fillStyle = "#000";
    ctx.fill();
  }
  ctx.restore();
}

// What painted areas are hidden with, at full size: pixelated, blurred or black
function makeFill(img, W, H, fill) {
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d");
  if (fill === "black") {
    g.fillStyle = "#000";
    g.fillRect(0, 0, W, H);
    return c;
  }
  if (fill === "blur") {
    const t1 = document.createElement("canvas");
    t1.width = Math.max(1, Math.round(W / 32));
    t1.height = Math.max(1, Math.round(H / 32));
    t1.getContext("2d").drawImage(img, 0, 0, t1.width, t1.height);
    const t2 = document.createElement("canvas");
    t2.width = Math.max(1, Math.round(W / 6));
    t2.height = Math.max(1, Math.round(H / 6));
    const g2 = t2.getContext("2d");
    g2.imageSmoothingQuality = "high";
    g2.drawImage(t1, 0, 0, t2.width, t2.height);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(t2, 0, 0, W, H);
    return c;
  }
  const block = Math.max(10, Math.round(Math.min(W, H) / 45));
  const t = document.createElement("canvas");
  t.width = Math.max(1, Math.ceil(W / block));
  t.height = Math.max(1, Math.ceil(H / block));
  t.getContext("2d").drawImage(img, 0, 0, t.width, t.height);
  g.imageSmoothingEnabled = false;
  g.drawImage(t, 0, 0, t.width * block, t.height * block);
  return c;
}

// Everything joined to the tapped spot that's a similar colour (like a magic wand). px: the photo's pixels at w × h.
// Returns the pixel numbers, or null when it spreads over too much of the photo.
function wandSelect(px, w, h, sx, sy, tol) {
  const s0 = sy * w + sx;
  const r0 = px[s0 * 4];
  const g0 = px[s0 * 4 + 1];
  const b0 = px[s0 * 4 + 2];
  const lim = tol * tol * 3;
  const seen = new Uint8Array(w * h);
  const out = [];
  const stack = [s0];
  const max = Math.round(w * h * 0.35);
  seen[s0] = 1;
  while (stack.length) {
    const p = stack.pop();
    const j = p * 4;
    const dr = px[j] - r0;
    const dg = px[j + 1] - g0;
    const db = px[j + 2] - b0;
    if (dr * dr + dg * dg + db * db > lim) continue;
    out.push(p);
    if (out.length > max) return null;
    const x = p % w;
    const y = (p - x) / w;
    if (x > 0 && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
    if (x < w - 1 && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
    if (y > 0 && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w); }
    if (y < h - 1 && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w); }
  }
  return out;
}

function pill(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
// "Before" or "After", centred on (cx, cy)
function drawLabel(ctx, text, cx, cy, px, look) {
  if (!text) return;
  ctx.save();
  ctx.font = FONT(px);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const w = ctx.measureText(text).width + px * 1.2;
  const h = px * 1.7;
  if (look === "plain") {
    ctx.shadowColor = "rgba(0, 0, 0, .65)";
    ctx.shadowBlur = px * 0.35;
    ctx.shadowOffsetY = px * 0.06;
    ctx.fillStyle = "#fff";
  } else {
    pill(ctx, cx - w / 2, cy - h / 2, w, h, h / 2);
    ctx.fillStyle = look === "light" ? "rgba(255, 255, 255, .92)" : "rgba(15, 23, 42, .78)";
    ctx.fill();
    ctx.fillStyle = look === "light" ? "#0f172a" : "#fff";
  }
  ctx.fillText(text, cx, cy + px * 0.04);
  ctx.restore();
}

const tidy = (b) => ({
  x: +b.x.toFixed(5), y: +b.y.toFixed(5), w: +b.w.toFixed(5), h: +b.h.toFixed(5),
  r: +(b.r || 0).toFixed(4), k: b.k === "pixel" ? "pixel" : "bar", a: !!b.a,
});
const pos = (v) => (v && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: +v.x.toFixed(4), y: +v.y.toFixed(4) } : null);

// Resolves true when a privacy copy was saved or removed, false when nothing changed
export function openMaskEditor(p) {
  return new Promise((resolve) => {
    const md = p.maskData && typeof p.maskData === "object" ? p.maskData : {};
    const st = savedStyle();
    let layout = BA_LAYOUT.includes(p.layout) ? p.layout : "single";   // can be changed here too
    const startLayout = layout;
    const aft = afterText(p);
    let boxes = (Array.isArray(md.boxes) ? md.boxes : p.maskBoxes || []).map((b) => ({ ...b }));
    const ls = md.labels || st.labels || {};
    const labels = {
      on: md.labels ? !!ls.on : ls.on !== false,
      before: String((md.labels && md.labels.before) || "Before").slice(0, 30),
      after: String((md.labels && md.labels.after) || "After").slice(0, 30),
      size: num(ls.size, 0.05, 0.02, 0.12),
      look: LOOKS[ls.look] ? ls.look : "dark",
      place: ls.place === "bottom" ? "bottom" : "top",
      b: md.labels ? pos(md.labels.b) : null,   // null: its usual place
      a: md.labels ? pos(md.labels.a) : null,
    };
    const gs = md.logo || st.logo || {};
    const logo = {
      on: !!gs.on, src: gs.src === "bank" ? "bank" : "clinic", id: String(gs.id || ""), name: String(gs.name || ""),
      size: num(gs.size, 0.18, 0.05, 0.5), opacity: num(gs.opacity, 0.85, 0.2, 1), white: !!gs.white,
      x: Number.isFinite(gs.x) ? gs.x : null, y: Number.isFinite(gs.y) ? gs.y : null,   // null: bottom-right corner
    };
    const bs = md.bg || st.bg || {};
    const bg = {
      mode: ["blur", "colour"].includes(bs.mode) ? bs.mode : "off",
      colour: /^#[0-9a-f]{6}$/i.test(bs.colour || "") ? bs.colour.toLowerCase() : "#ffffff",
      hair: !!bs.hair, clothes: !!bs.clothes, acc: !!bs.acc,
    };
    const ps = md.paint && typeof md.paint === "object" ? md.paint : {};
    let paintFill = FILLS.some(([k]) => k === ps.fill) ? ps.fill : "pixel";
    let tool = "box";        // box (covers), brush, wand, erase
    let brush = 0.02;        // brush radius, as a fraction of the photo's shorter side
    let wandTol = 30;
    let hover = null;
    let paintC = null;       // painted areas: a see-through picture at a working size (opaque = hidden)
    let paintG = null;
    let paintHas = false;
    let MW = 0;
    let MH = 0;
    let mk = 1;              // photo pixels → painted-area pixels
    let smallPx = null;      // the photo's pixels at the working size (for the Wand)
    let fillFull = null;
    let fillKey = "";
    let aiLayer = null;      // Remove (AI): Gemini's pictures, kept only inside the marked areas (full size)
    let aiWhat = (md.ai && md.ai.what) || "jewellery";
    let segData = null;      // what each part of the photo is, from the AI (at a working size)
    let bgLayer = null;      // the new background, with what's kept cut out (full size)
    let segBusy = false;
    let segRun = null;
    let bgErr = "";
    let sel = -1;
    let kind = "bar";
    let dirty = false;
    let done = false;
    let busy = false;
    let img = null;
    let W = 0;
    let H = 0;
    let s = 1;
    let drag = null;
    let canvas = null;
    let ctx = null;
    let logoImg = null;
    let logoWhite = null;
    let logoErr = "";
    let logoTok = 0;
    const undo = [];   // earlier covers and painted areas, newest last
    const mctx = document.createElement("canvas").getContext("2d");   // for measuring text
    const had = !!p.maskedPath;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog pm-dlg";
    dlg.innerHTML = `
      <div class="ib-prev-head"><strong>Privacy copy</strong>
        <div class="ib-prev-acts"><button type="button" class="lh-btn is-quiet" data-pm="cancel">Cancel</button></div></div>
      <div class="pm-tools">
        <span class="pm-kinds" role="group" aria-label="Tool">
          <button type="button" class="pm-kind" data-tool="box" title="Drag to draw a cover">Cover</button>
          <button type="button" class="pm-kind" data-tool="tap" title="Tap a ring, bracelet, tattoo or badge: the AI outlines it and hides it">Tap to hide</button>
          <button type="button" class="pm-kind" data-tool="brush" title="Paint over what to hide">Brush</button>
          <button type="button" class="pm-kind" data-tool="wand" title="Tap something to hide everything of that colour joined to it">Wand</button>
          <button type="button" class="pm-kind" data-tool="erase" title="Rub out painted areas">Eraser</button></span>
        <button type="button" class="ff-btn" data-pm="eyes">${EYE}<span>Find the eyes</span></button>
        <button type="button" class="lh-btn is-quiet" data-pm="undo" title="Undo (Ctrl+Z)" disabled>↶ Undo</button>
      </div>
      <div class="pm-tools pm-tools2" data-role="tool2"></div>
      <p class="pm-status" data-role="status" role="status"></p>
      <div class="pm-main">
        <div class="pm-stage" data-role="stage"><div class="skeleton" style="height:320px;width:100%"></div></div>
        <div class="pm-side">
          <div class="pm-sec"><p class="pm-h"><span class="pm-n">1</span>Cover identifying features</p>
            <p class="pm-how"><b>Cover</b>: drag a box (tap one to move, resize or turn it). <b>Tap to hide</b>: tap a ring,
              bracelet, tattoo or badge and the AI outlines it. <b>Brush</b>: paint over something. <b>Wand</b>: hides everything
              of the tapped colour joined to it. <b>Eraser</b>: rub out paint.</p>
            <ul class="pm-list">${CHECKS.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></div>
          <div data-role="side"></div>
          <p class="pm-note">Everything hidden shows as covered: nothing is painted in or made up. The AI runs on this computer:
            the photo isn't sent anywhere. The original photo stays as it is; this saves a separate privacy copy.</p>
          <label class="pm-ok"><input type="checkbox" data-role="ok" /><span>I've checked the whole photo</span></label>
        </div>
      </div>
      <div class="pm-foot">
        ${had ? '<button type="button" class="ff-btn is-danger" data-pm="remove">Remove privacy copy</button>' : ""}
        <span class="ib-sp"></span>
        <button type="button" class="lh-btn is-quiet" data-pm="cancel">Cancel</button>
        <button type="button" class="lh-btn is-primary" data-pm="save" disabled>Save privacy copy</button>
      </div>`;
    const $ = (q) => dlg.querySelector(q);
    const okBox = $('[data-role="ok"]');
    const status = (t, tone = "") => {
      const el = $('[data-role="status"]');
      el.textContent = t;
      el.className = `pm-status${tone ? ` is-${tone}` : ""}`;
    };
    const labelsOn = () => layout !== "single" && labels.on;
    function sync() {
      const set = (q, off) => { const el = $(q); if (el) el.disabled = off; };
      set('[data-pm="del"]', sel < 0);
      set('[data-pm="clear"]', !boxes.length);
      set('[data-pm="clearpaint"]', !paintHas);
      set('[data-pm="undo"]', !undo.length || busy);
      const something = boxes.length || paintHas || labelsOn() || (logo.on && logoImg) || bgLayer;
      set('[data-pm="airun"]', busy || !paintHas);
      set('[data-pm="save"]', busy || segBusy || !img || !something || (logo.on && !logoImg)
        || (bg.mode !== "off" && !bgLayer) || (paintHas && paintFill === "ai" && !aiLayer) || !okBox.checked);
      const mark = (sel2, on) => dlg.querySelectorAll(sel2).forEach((b) => {
        const is = on(b);
        b.classList.toggle("is-on", is);
        b.setAttribute("aria-pressed", String(is));
      });
      mark("[data-kind]", (b) => b.dataset.kind === kind);
      mark("[data-tool]", (b) => b.dataset.tool === tool);
      mark("[data-fill]", (b) => b.dataset.fill === paintFill);
    }

    /* --- undo: covers and painted areas --- */
    function snap() {
      undo.push({ b: JSON.stringify(boxes), m: paintG ? paintG.getImageData(0, 0, MW, MH) : null });
      if (undo.length > 15) undo.shift();
    }
    function undoOne() {
      if (!undo.length || busy) return;
      const u = undo.pop();
      boxes = JSON.parse(u.b);
      if (u.m && paintG) { paintG.putImageData(u.m, 0, 0); checkPaint(); aiLayer = null; }
      sel = -1;
      dirty = true;
      drawTools();
      redraw();
      sync();
    }

    /* --- painted areas: Brush, Wand, Eraser and Hide jewellery --- */
    function checkPaint() {
      if (!paintG) { paintHas = false; return; }
      const d = paintG.getImageData(0, 0, MW, MH).data;
      paintHas = false;
      for (let i = 3; i < d.length; i += 4) if (d[i]) { paintHas = true; break; }
    }
    function stroke(a, b) {
      aiLayer = null;   // the marked areas changed: Remove with AI has to run again
      const r = brush * Math.min(W, H) * mk;
      paintG.save();
      paintG.globalCompositeOperation = tool === "erase" ? "destination-out" : "source-over";
      paintG.strokeStyle = "#000";
      paintG.fillStyle = "#000";
      paintG.lineWidth = r * 2;
      paintG.lineCap = "round";
      paintG.lineJoin = "round";
      paintG.beginPath();
      paintG.moveTo(a.x * mk, a.y * mk);
      paintG.lineTo(b.x * mk, b.y * mk);
      paintG.stroke();
      paintG.beginPath();
      paintG.arc(b.x * mk, b.y * mk, r, 0, Math.PI * 2);
      paintG.fill();
      paintG.restore();
    }
    // Adds pixels (numbers at the working size) to the painted areas, one pixel wider all round to catch the edges
    function addToMask(list) {
      aiLayer = null;
      const id = paintG.getImageData(0, 0, MW, MH);
      const d = id.data;
      for (const q of list) {
        const x = q % MW;
        const y = (q - x) / MW;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= MW || yy >= MH) continue;
            d[(yy * MW + xx) * 4 + 3] = 255;
          }
        }
      }
      paintG.putImageData(id, 0, 0);
      paintHas = true;
    }
    function wandAt(q) {
      if (!smallPx) {
        const c = document.createElement("canvas");
        c.width = MW;
        c.height = MH;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0, MW, MH);
        smallPx = g.getImageData(0, 0, MW, MH).data;
      }
      const sx = clamp(Math.floor(q.x * mk), 0, MW - 1);
      const sy = clamp(Math.floor(q.y * mk), 0, MH - 1);
      const list = wandSelect(smallPx, MW, MH, sx, sy, wandTol);
      if (!list) { status("That spreads over too much of the photo. Move How similar to the left, or use the Brush.", "bad"); return; }
      snap();
      addToMask(list);
      dirty = true;
      drawTools();
      redraw();
      sync();
      status("Hidden. Tap again to add more, or use the Eraser to take some back.", "ok");
    }
    // Tap to hide: the AI outlines what was tapped. Looks closely around the tap first; if the object runs past that, the whole photo.
    async function tapAt(q) {
      if (busy) return;
      busy = true;
      sync();
      status("Finding what you tapped… The first time takes a few seconds.", "wait");
      try {
        const seg = await tapper();
        if (!dlg.isConnected) return;
        let found = tapRegion(seg, q, Math.min(W, H) * 0.45);
        if (found && found.edge) found = tapRegion(seg, q, Math.max(W, H) * 2);
        if (!found || !found.px.length) {
          status("Nothing was picked out there. Tap the middle of it, or use the Brush.");
          return;
        }
        snap();
        addToMask(found.px);
        dirty = true;
        drawTools();
        status(found.big
          ? "That hid a large area. If it's too much, press Undo and tap nearer the middle of what you want hidden."
          : "Hidden. Tap anything else, or use the Eraser to tidy the edges.", found.big ? "" : "ok");
      } catch (err) {
        console.warn("Tap to hide failed:", err);
        status("The AI couldn't load. Check the internet connection, or use the Brush or Wand.", "bad");
      } finally {
        busy = false;
        if (dlg.isConnected) { redraw(); sync(); }
      }
    }
    // Looks at a square around the tap (side: size, in photo pixels). Returns the painted-area pixels picked out,
    // whether the object runs to the edge of the square, and whether it's a large part of what was looked at.
    function tapRegion(seg, q, size) {
      const side = Math.min(size, Math.max(W, H));
      const x0 = clamp(q.x - side / 2, 0, Math.max(0, W - side));
      const y0 = clamp(q.y - side / 2, 0, Math.max(0, H - side));
      const cw = Math.min(side, W - x0);
      const ch = Math.min(side, H - y0);
      const sc = Math.min(1, 768 / Math.max(cw, ch));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(cw * sc));
      c.height = Math.max(1, Math.round(ch * sc));
      c.getContext("2d").drawImage(img, x0, y0, cw, ch, 0, 0, c.width, c.height);
      const res = seg.segment(c, { keypoint: { x: (q.x - x0) / cw, y: (q.y - y0) / ch } });
      const masks = (res && res.confidenceMasks) || [];
      const m = masks[masks.length - 1];
      if (!m) { if (res && typeof res.close === "function") res.close(); return null; }
      const arr = m.getAsFloat32Array();
      const mw = m.width;
      const mh = m.height;
      const px = [];
      let edge = 0;
      let n = 0;
      const mx0 = Math.floor(x0 * mk);
      const my0 = Math.floor(y0 * mk);
      const mx1 = Math.min(MW, Math.ceil((x0 + cw) * mk));
      const my1 = Math.min(MH, Math.ceil((y0 + ch) * mk));
      for (let my = my0; my < my1; my++) {
        const ry = clamp(Math.floor((((my + 0.5) / mk - y0) / ch) * mh), 0, mh - 1);
        for (let mx = mx0; mx < mx1; mx++) {
          const rx = clamp(Math.floor((((mx + 0.5) / mk - x0) / cw) * mw), 0, mw - 1);
          n++;
          if (arr[ry * mw + rx] > 0.5) {
            px.push(my * MW + mx);
            if (my === my0 || my === my1 - 1 || mx === mx0 || mx === mx1 - 1) edge++;
          }
        }
      }
      if (typeof res.close === "function") res.close(); else if (typeof m.close === "function") m.close();
      return { px, edge: edge > 3 && (cw < W || ch < H), big: px.length > n * 0.4 };
    }

    async function hideJewellery() {
      if (!img || busy) return;
      if (!segData) await runSeg();
      if (!segData || !dlg.isConnected) return;
      const { w, h, cats } = segData;
      const list = [];
      for (let y = 0; y < MH; y++) {
        const row = Math.min(h - 1, Math.floor((y * h) / MH)) * w;
        for (let x = 0; x < MW; x++) {
          if (cats[row + Math.min(w - 1, Math.floor((x * w) / MW))] === 5) list.push(y * MW + x);
        }
      }
      if (!list.length) {
        status("No jewellery found. Tap it with the Wand, or paint over it with the Brush.");
        return;
      }
      snap();
      addToMask(list);
      dirty = true;
      drawTools();
      redraw();
      sync();
      status("Jewellery hidden. Check the photo, and use the Brush or Eraser to tidy the edges.", "ok");
    }
    /* --- Remove (AI): Gemini fills in only the marked areas. Everything else stays exactly as photographed. --- */
    // Marked areas still waiting for Remove with AI: shown pink in the preview, never saved
    function markLayer() {
      const t = document.createElement("canvas");
      t.width = MW;
      t.height = MH;
      const g = t.getContext("2d");
      g.fillStyle = "rgba(236, 72, 153, .55)";
      g.fillRect(0, 0, MW, MH);
      g.globalCompositeOperation = "destination-in";
      g.drawImage(paintC, 0, 0);
      return t;
    }
    // Each marked area as a square in photo pixels, with room around it (squares that overlap become one)
    function markedSquares() {
      const d = paintG.getImageData(0, 0, MW, MH).data;
      const seen = new Uint8Array(MW * MH);
      const out = [];
      for (let i = 0; i < MW * MH; i++) {
        if (!d[i * 4 + 3] || seen[i]) continue;
        let x0 = MW;
        let y0 = MH;
        let x1 = 0;
        let y1 = 0;
        const stack = [i];
        seen[i] = 1;
        while (stack.length) {
          const q = stack.pop();
          const x = q % MW;
          const y = (q - x) / MW;
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
          const near = [x > 0 ? q - 1 : -1, x < MW - 1 ? q + 1 : -1, y > 0 ? q - MW : -1, y < MH - 1 ? q + MW : -1];
          for (const n of near) if (n >= 0 && !seen[n] && d[n * 4 + 3]) { seen[n] = 1; stack.push(n); }
        }
        const cx = (x0 + x1 + 1) / 2 / mk;
        const cy = (y0 + y1 + 1) / 2 / mk;
        const side = Math.min(Math.min(W, H), Math.max(((x1 - x0 + 1) / mk) * 1.8, ((y1 - y0 + 1) / mk) * 1.8, Math.min(W, H) * 0.12));
        out.push({ x: clamp(cx - side / 2, 0, W - side), y: clamp(cy - side / 2, 0, H - side), s: side });
      }
      for (let joined = true; joined && out.length > 1;) {
        joined = false;
        for (let i = 0; i < out.length && !joined; i++) {
          for (let j = i + 1; j < out.length && !joined; j++) {
            const a = out[i];
            const b = out[j];
            if (a.x < b.x + b.s && b.x < a.x + a.s && a.y < b.y + b.s && b.y < a.y + a.s) {
              const x0 = Math.min(a.x, b.x);
              const y0 = Math.min(a.y, b.y);
              const side = Math.min(Math.min(W, H), Math.max(Math.max(a.x + a.s, b.x + b.s) - x0, Math.max(a.y + a.s, b.y + b.s) - y0));
              out.splice(j, 1);
              out[i] = { x: clamp(x0, 0, W - side), y: clamp(y0, 0, H - side), s: side };
              joined = true;
            }
          }
        }
      }
      return out;
    }
    // One square: sent to Gemini, its colours matched to the photo, then kept only where it's marked
    async function aiSquare(sq, what) {
      const n = Math.round(clamp(sq.s, 512, 1024));
      const c = document.createElement("canvas");
      c.width = n;
      c.height = n;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, sq.x, sq.y, sq.s, sq.s, 0, 0, n, n);
      const prompt = `Edit this close-up photo. Remove the ${what} completely, as if it was never there. `
        + "Fill where it was with the surrounding skin, clothing or background, matching the colour, texture, lighting and grain exactly. "
        + "Do not change anything else: keep the same framing, size, skin, colours and lighting. Return only the edited photo.";
      const r = await bankAskAi({ prompt, mime: "image/jpeg", data: c.toDataURL("image/jpeg", 0.92).split(",")[1], name: "area.jpg" });
      if (!r || !r.image) throw new Error(r && r.text ? `The AI didn't send a picture back: ${r.text}` : "The AI didn't send a picture back. Try again.");
      const ai = await loadImg(`data:${r.image.mime};base64,${r.image.data}`);
      const a = document.createElement("canvas");
      a.width = n;
      a.height = n;
      const ag = a.getContext("2d", { willReadFrequently: true });
      ag.drawImage(ai, 0, 0, n, n);
      const m = document.createElement("canvas");
      m.width = n;
      m.height = n;
      const mg = m.getContext("2d", { willReadFrequently: true });
      mg.imageSmoothingEnabled = true;
      mg.drawImage(paintC, sq.x * mk, sq.y * mk, sq.s * mk, sq.s * mk, 0, 0, n, n);
      // Match Gemini's colours to the photo, using everything outside the marked area
      const od = g.getImageData(0, 0, n, n).data;
      const aim = ag.getImageData(0, 0, n, n);
      const ad = aim.data;
      const mm = mg.getImageData(0, 0, n, n).data;
      const sum = [0, 0, 0, 0, 0, 0];
      let cnt = 0;
      for (let i = 0; i < n * n; i++) {
        if (mm[i * 4 + 3] > 10) continue;
        const j = i * 4;
        sum[0] += od[j]; sum[1] += od[j + 1]; sum[2] += od[j + 2];
        sum[3] += ad[j]; sum[4] += ad[j + 1]; sum[5] += ad[j + 2];
        cnt++;
      }
      let moved = false;
      if (cnt) {
        const off = [0, 1, 2].map((k) => (sum[k] - sum[k + 3]) / cnt);
        let diff = 0;
        for (let i = 0; i < n * n; i++) {
          const j = i * 4;
          ad[j] += off[0]; ad[j + 1] += off[1]; ad[j + 2] += off[2];
          if (mm[j + 3] <= 10) diff += Math.abs(ad[j] - od[j]) + Math.abs(ad[j + 1] - od[j + 1]) + Math.abs(ad[j + 2] - od[j + 2]);
        }
        ag.putImageData(aim, 0, 0);
        moved = diff / cnt / 3 > 22;   // outside the marked area it should match the photo; if not, Gemini shifted the picture
      }
      ag.globalCompositeOperation = "destination-in";
      ag.drawImage(m, 0, 0);
      return { c: a, moved };
    }
    async function runAiRemove() {
      if (busy || !paintHas) return;
      const what = (aiWhat.trim() || "jewellery").slice(0, 60);
      const squares = markedSquares();
      if (squares.length > 8) { status("There are too many separate marked areas. Mark up to 8 at a time.", "bad"); return; }
      busy = true;
      sync();
      const layer = document.createElement("canvas");
      layer.width = W;
      layer.height = H;
      const lg = layer.getContext("2d");
      let moved = 0;
      try {
        for (let i = 0; i < squares.length; i++) {
          status(`Removing with AI… area ${i + 1} of ${squares.length}. Each one can take up to 30 seconds.`, "wait");
          const sq = squares[i];
          const res = await aiSquare(sq, what);
          if (!dlg.isConnected) return;
          if (res.moved) moved++;
          lg.drawImage(res.c, sq.x, sq.y, sq.s, sq.s);
        }
        aiLayer = layer;
        dirty = true;
        status(moved
          ? "Done, but the AI shifted the picture in some areas, so the edges may not line up. Check closely, or press Remove with AI again."
          : "Done. Only the marked areas were changed. Check them closely before saving.", moved ? "" : "ok");
      } catch (err) {
        console.warn("Remove with AI failed:", err);
        status(err && err.code ? bankError(err) : (err && err.message) || "The AI couldn't do it. Try again.", "bad");
      } finally {
        busy = false;
        if (dlg.isConnected) { redraw(); sync(); }
      }
    }

    function fillFor() {
      if (!fillFull || fillKey !== paintFill) { fillFull = makeFill(img, W, H, paintFill); fillKey = paintFill; }
      return fillFull;
    }
    // The painted areas, hidden: at full size for saving, at the working size for the preview
    function paintedLayer(full) {
      const w = full ? W : MW;
      const h = full ? H : MH;
      const t = document.createElement("canvas");
      t.width = w;
      t.height = h;
      const g = t.getContext("2d");
      g.imageSmoothingEnabled = true;
      g.drawImage(fillFor(), 0, 0, w, h);
      g.globalCompositeOperation = "destination-in";   // keep the fill only where it's painted
      g.drawImage(paintC, 0, 0, w, h);
      return t;
    }

    /* --- where Before, After and the logo sit --- */
    const lblPx = () => Math.max(10, labels.size * Math.min(W, H));
    function lblSize(k) {
      const px = lblPx();
      mctx.font = FONT(px);
      return { w: mctx.measureText(k === "b" ? labels.before : labels.after).width + px * 1.2, h: px * 1.7 };
    }
    // Before on the left (or top) half, After on the right (or bottom) half, at the top or bottom of each half
    function homeOf(k, z) {
      const pad = Math.min(W, H) * 0.03;
      const bottom = labels.place === "bottom";
      if (layout === "stacked") {
        const t0 = k === "b" ? 0 : H / 2;
        const b0 = k === "b" ? H / 2 : H;
        return { x: 0.5, y: (bottom ? b0 - pad - z.h / 2 : t0 + pad + z.h / 2) / H };
      }
      return { x: k === "b" ? 0.25 : 0.75, y: (bottom ? H - pad - z.h / 2 : pad + z.h / 2) / H };
    }
    function lblRect(k) {
      const z = lblSize(k);
      const at0 = labels[k] || homeOf(k, z);
      return { cx: at0.x * W, cy: at0.y * H, w: z.w, h: z.h };
    }
    function logoRect() {
      const w = logo.size * W;
      const h = w * ((logoImg.naturalHeight || 1) / (logoImg.naturalWidth || 1));
      const pad = Math.min(W, H) * 0.03;
      return {
        cx: logo.x == null ? W - pad - w / 2 : logo.x * W,
        cy: logo.y == null ? H - pad - h / 2 : logo.y * H, w, h,
      };
    }
    function logoSrc() {
      if (!logo.white) return logoImg;
      if (!logoWhite) {
        const t = document.createElement("canvas");
        t.width = logoImg.naturalWidth || 1;
        t.height = logoImg.naturalHeight || 1;
        const g = t.getContext("2d");
        g.drawImage(logoImg, 0, 0);
        g.globalCompositeOperation = "source-in";
        g.fillStyle = "#fff";
        g.fillRect(0, 0, t.width, t.height);
        logoWhite = t;
      }
      return logoWhite;
    }

    /* --- the background: the AI finds the skin; everything else is blurred or replaced --- */
    // Each half of a before-and-after is looked at on its own
    async function findBackground() {
      const seg = await segmenter();
      const k = Math.min(1, 768 / Math.max(W, H));
      const sw = Math.max(2, Math.round(W * k));
      const sh = Math.max(2, Math.round(H * k));
      const cats = new Uint8Array(sw * sh);
      const hw = Math.floor(sw / 2);
      const hh = Math.floor(sh / 2);
      const parts = layout === "side" ? [[0, 0, hw, sh], [hw, 0, sw - hw, sh]]
        : layout === "stacked" ? [[0, 0, sw, hh], [0, hh, sw, sh - hh]] : [[0, 0, sw, sh]];
      for (const [rx, ry, rw, rh] of parts) {
        const c = document.createElement("canvas");
        c.width = rw;
        c.height = rh;
        c.getContext("2d").drawImage(img, rx / k, ry / k, rw / k, rh / k, 0, 0, rw, rh);
        const res = seg.segment(c);
        const m = res && res.categoryMask;
        if (!m) throw new Error("No result from the background finder.");
        const arr = m.getAsUint8Array();
        const mw = m.width;
        const mh = m.height;
        for (let y = 0; y < rh; y++) {
          const row = Math.min(mh - 1, Math.floor((y * mh) / rh)) * mw;
          for (let x = 0; x < rw; x++) cats[(ry + y) * sw + rx + x] = arr[row + Math.min(mw - 1, Math.floor((x * mw) / rw))];
        }
        if (typeof res.close === "function") res.close(); else if (typeof m.close === "function") m.close();
      }
      segData = { w: sw, h: sh, cats };
    }
    // What stays as it was (skin, and hair, clothes or jewellery if ticked), as a see-through picture
    function keepCanvas() {
      const { w, h, cats } = segData;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d");
      const id = g.createImageData(w, h);
      for (let i = 0; i < cats.length; i++) {
        const v = cats[i];
        if (v === 2 || v === 3 || (bg.hair && v === 1) || (bg.clothes && v === 4) || (bg.acc && v === 5)) id.data[i * 4 + 3] = 255;
      }
      g.putImageData(id, 0, 0);
      return c;
    }
    function buildBg() {
      bgLayer = null;
      if (bg.mode === "off" || !segData || !img) return;
      const c = bg.mode === "blur" ? makeFill(img, W, H, "blur") : document.createElement("canvas");
      if (bg.mode !== "blur") { c.width = W; c.height = H; }
      const g = c.getContext("2d");
      if (bg.mode !== "blur") { g.fillStyle = bg.colour; g.fillRect(0, 0, W, H); }
      g.imageSmoothingEnabled = true;
      g.globalCompositeOperation = "destination-out";   // what's kept shows through from the photo underneath
      g.drawImage(keepCanvas(), 0, 0, W, H);
      bgLayer = c;
    }
    function runSeg() {
      if (!segRun) {
        segRun = (async () => {
          if (!img) return;
          segBusy = true;
          bgErr = "";
          drawSide();
          sync();
          status("Looking at the photo… The first time takes a few seconds.", "wait");
          try {
            await findBackground();
            if (!dlg.isConnected) return;
            buildBg();
            status(bg.mode !== "off" ? "Background found. Check the edges, and cover anything it missed." : "", bg.mode !== "off" ? "ok" : "");
          } catch (err) {
            console.warn("Background finder failed:", err);
            segData = null;
            bgLayer = null;
            bgErr = "The AI couldn't load. Check the internet connection, or use the Brush and Wand.";
            status(bgErr, "bad");
          } finally {
            segBusy = false;
            if (dlg.isConnected) { drawSide(); redraw(); sync(); }
          }
        })().finally(() => { segRun = null; });
      }
      return segRun;
    }

    /* --- drawing --- */
    // Everything that goes into the privacy copy. full: at full size, for saving.
    function paint(g, full = false) {
      g.drawImage(img, 0, 0, W, H);
      if (bgLayer) g.drawImage(bgLayer, 0, 0, W, H);
      if (paintC && paintHas) {
        if (paintFill !== "ai") g.drawImage(paintedLayer(full), 0, 0, W, H);
        else if (aiLayer) g.drawImage(aiLayer, 0, 0, W, H);
        else if (!full) g.drawImage(markLayer(), 0, 0, W, H);
      }
      boxes.forEach((b) => drawBox(g, img, b, W, H));
      if (labelsOn()) {
        ["b", "a"].forEach((k) => {
          const r = lblRect(k);
          drawLabel(g, (k === "b" ? labels.before : labels.after).trim(), r.cx, r.cy, lblPx(), labels.look);
        });
      }
      if (logo.on && logoImg) {
        const r = logoRect();
        g.save();
        g.globalAlpha = logo.opacity;
        g.drawImage(logoSrc(), r.cx - r.w / 2, r.cy - r.h / 2, r.w, r.h);
        g.restore();
      }
    }
    function redraw() {
      if (!ctx || !img) return;
      ctx.clearRect(0, 0, W, H);
      paint(ctx);
      ctx.save();
      ctx.lineWidth = 2 / s;
      const b = tool === "box" ? boxes[sel] : null;
      if (b) {
        const w = b.w * W;
        const h = b.h * W;
        const hs = 10 / s;
        const ty = -h / 2 - 22 / s;
        ctx.translate(b.x * W, b.y * H);
        ctx.rotate(b.r || 0);
        ctx.strokeStyle = "#38bdf8";
        ctx.setLineDash([6 / s, 4 / s]);
        ctx.strokeRect(-w / 2, -h / 2, w, h);
        ctx.setLineDash([]);
        ctx.strokeStyle = "#0284c7";
        ctx.fillStyle = "#fff";
        ctx.beginPath(); ctx.moveTo(0, -h / 2); ctx.lineTo(0, ty); ctx.stroke();
        ctx.beginPath(); ctx.arc(0, ty, 7 / s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();   // the turn handle
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sy]) => {
          ctx.fillRect((sx * w) / 2 - hs / 2, (sy * h) / 2 - hs / 2, hs, hs);
          ctx.strokeRect((sx * w) / 2 - hs / 2, (sy * h) / 2 - hs / 2, hs, hs);
        });
      } else if (drag && (drag.kind === "logo" || drag.kind === "label")) {
        const r = drag.kind === "logo" ? logoRect() : lblRect(drag.key);
        ctx.strokeStyle = "#38bdf8";
        ctx.setLineDash([6 / s, 4 / s]);
        ctx.strokeRect(r.cx - r.w / 2, r.cy - r.h / 2, r.w, r.h);
      }
      ctx.restore();
      if (hover && (tool === "brush" || tool === "erase")) {   // the brush outline
        ctx.save();
        ctx.lineWidth = 1.5 / s;
        ctx.strokeStyle = tool === "erase" ? "#f97316" : "#38bdf8";
        ctx.beginPath();
        ctx.arc(hover.x, hover.y, brush * Math.min(W, H), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
    function fit() {
      if (!img || !canvas) return;
      const stage = $('[data-role="stage"]');
      s = Math.min(1, Math.max(200, stage.clientWidth - 16) / W, Math.max(260, innerHeight * 0.62) / H);
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(W * s * dpr);
      canvas.height = Math.round(H * s * dpr);
      canvas.style.width = `${Math.round(W * s)}px`;
      canvas.style.height = `${Math.round(H * s)}px`;
      ctx.setTransform(s * dpr, 0, 0, s * dpr, 0, 0);
      redraw();
    }

    /* --- the second toolbar: what the chosen tool needs --- */
    function toolsHtml() {
      const fills = `<small>Hide with</small><span class="pm-kinds" role="group" aria-label="Hide painted areas with">${FILLS.map(([k, l]) =>
        `<button type="button" class="pm-kind" data-fill="${k}">${l}</button>`).join("")}</span>${paintFill === "ai" ? `<span class="pm-sep"></span>
        <input class="pm-aiwhat" data-role="aiwhat" maxlength="60" value="${esc(aiWhat)}" placeholder="What to remove" aria-label="What to remove" />
        <button type="button" class="ff-btn is-primary" data-pm="airun">Remove with AI</button>` : ""}`;
      const clearP = '<button type="button" class="lh-btn is-quiet" data-pm="clearpaint">Clear painted areas</button>';
      if (tool === "box") {
        return `<small>Covers</small><span class="pm-kinds" role="group" aria-label="How to cover">
            <button type="button" class="pm-kind" data-kind="bar">Black bar</button>
            <button type="button" class="pm-kind" data-kind="pixel">Pixelate</button></span>
          <button type="button" class="ff-btn" data-pm="del">Remove selected</button>
          <button type="button" class="lh-btn is-quiet" data-pm="clear">Remove all covers</button>
          ${paintHas ? `<span class="pm-sep"></span>${fills}` : ""}`;
      }
      if (tool === "tap") return `<small>Tap a ring, bracelet, tattoo or badge</small>${fills}${clearP}`;
      if (tool === "wand") {
        return `<small>Tap what to hide</small>
          <label class="pm-rng"><small>How similar</small><input type="range" data-pr="tol" min="8" max="80" step="1" value="${wandTol}" /></label>
          ${fills}${clearP}`;
      }
      return `<small>${tool === "erase" ? "Rub out painted areas" : "Paint over what to hide"}</small>
        <label class="pm-rng"><small>Size</small><input type="range" data-pr="brush" min="0.005" max="0.1" step="0.001" value="${brush}" /></label>
        ${fills}${clearP}`;
    }
    const drawTools = () => { $('[data-role="tool2"]').innerHTML = toolsHtml(); sync(); };

    /* --- the side panel: background, Before and After, and the logo --- */
    function sideHtml() {
      const chip = (attr, val, on, label) =>
        `<button type="button" class="pm-chip${on ? " is-on" : ""}" ${attr}="${val}" aria-pressed="${on}">${label}</button>`;
      const lays = `<div class="pm-row"><small>This photo is</small>${chip("data-lay", "single", layout === "single", "One photo")}${
        chip("data-lay", "side", layout === "side", "Side by side")}${chip("data-lay", "stacked", layout === "stacked", "One above the other")}</div>`;
      const lbl = lays + (layout === "single"
        ? '<p class="pm-tip">If this photo already shows the before and after together, choose <b>Side by side</b> or <b>One above the other</b>.</p>'
        : `<label class="pm-sw"><input type="checkbox" data-pc="lblon"${labels.on ? " checked" : ""} /><span>Write Before and After on the photo</span></label>
          ${labels.on ? `<div class="pm-opts">
            <div class="pm-two">
              <label class="pm-in"><small>${layout === "stacked" ? "Top" : "Left"}</small>
                <input data-pt="before" maxlength="30" value="${esc(labels.before)}" /></label>
              <label class="pm-in"><small>${layout === "stacked" ? "Bottom" : "Right"}</small>
                <input data-pt="after" maxlength="30" value="${esc(labels.after)}" /></label>
            </div>
            ${aft && labels.after !== aft ? `<p class="pm-tip"><button type="button" class="pm-link" data-pc="afttime">Use “${esc(aft)}”</button></p>` : ""}
            <div class="pm-row"><small>Where</small>${chip("data-place", "top", labels.place === "top", "Top")}${
              chip("data-place", "bottom", labels.place === "bottom", "Bottom")}</div>
            <div class="pm-row"><small>Look</small>${Object.entries(LOOKS).map(([k, l]) => chip("data-look", k, labels.look === k, l)).join("")}</div>
            <label class="pm-row"><small>Size</small><input type="range" data-pr="lblsize" min="0.02" max="0.12" step="0.005" value="${labels.size}" /></label>
            <p class="pm-tip">With the Cover tool on, drag Before or After on the photo to move it.${labels.a || labels.b
              ? ' <button type="button" class="pm-link" data-pc="lblhome">Put them back</button>' : ""}</p>
          </div>` : ""}`);
      const fromBank = logo.on && logo.src === "bank";
      const lg = `
        <div class="pm-row">${chip("data-lsrc", "none", !logo.on, "None")}${chip("data-lsrc", "clinic", logo.on && logo.src === "clinic", "Clinic logo")}
          <button type="button" class="pm-chip${fromBank ? " is-on" : ""}" data-pc="pick" title="Choose a logo from the Image Bank">${
            fromBank && logo.name ? esc(logo.name) : "From Image Bank…"}</button></div>
        ${logo.on ? `<div class="pm-opts">
          ${logoErr ? `<p class="pm-note is-bad">${esc(logoErr)}</p>` : !logoImg ? '<p class="pm-note">Loading the logo…</p>' : ""}
          <label class="pm-row"><small>Size</small><input type="range" data-pr="logosize" min="0.05" max="0.5" step="0.01" value="${logo.size}" /></label>
          <label class="pm-row"><small>Strength</small><input type="range" data-pr="logoop" min="0.2" max="1" step="0.05" value="${logo.opacity}" /></label>
          <label class="pm-sw"><input type="checkbox" data-pc="white"${logo.white ? " checked" : ""} /><span>Make it white (for dark photos)</span></label>
          <p class="pm-tip">With the Cover tool on, drag the logo on the photo to move it.${logo.x != null
            ? ' <button type="button" class="pm-link" data-pc="logohome">Back to the corner</button>' : ""}</p>
        </div>` : ""}`;
      const COLS = [["#ffffff", "White"], ["#e5e7eb", "Light grey"], ["#1f2937", "Dark"]];
      const keepBox = (k, label) => `<label class="pm-sw"><input type="checkbox" data-pc="${k}"${bg[k] ? " checked" : ""} /><span>${label}</span></label>`;
      const bgx = `
        <div class="pm-row">${chip("data-bgm", "off", bg.mode === "off", "Keep as is")}${chip("data-bgm", "blur", bg.mode === "blur", "Blur")}${
          chip("data-bgm", "colour", bg.mode === "colour", "Plain colour")}</div>
        ${bg.mode === "off" ? '<p class="pm-tip">The AI finds the skin and hides everything else: the room, clothes and jewellery. It runs on this computer.</p>'
          : `<div class="pm-opts">
          ${segBusy ? '<p class="pm-note">Finding the background…</p>' : bgErr ? `<p class="pm-note is-bad">${esc(bgErr)}</p>` : ""}
          ${bg.mode === "colour" ? `<div class="pm-row"><small>Colour</small>${COLS.map(([c, l]) =>
            `<button type="button" class="pm-swatch${bg.colour === c ? " is-on" : ""}" data-bgc="${c}" title="${l}" style="background:${c}"></button>`).join("")}
            <input type="color" class="pm-col" data-bgcol value="${bg.colour}" title="Any colour" /></div>` : ""}
          <div class="pm-row"><small>Also keep</small>${keepBox("hair", "Hair")}${keepBox("clothes", "Clothes")}${keepBox("acc", "Jewellery")}</div>
          <p class="pm-tip">Skin is always kept. Check the edges, and cover anything it missed.${segData
            ? ' <button type="button" class="pm-link" data-pc="reseg">Look again</button>' : ""}</p>
        </div>`}`;
      return `<div class="pm-sec"><p class="pm-h"><span class="pm-n">2</span>Background</p>${bgx}</div>
        <div class="pm-sec"><p class="pm-h"><span class="pm-n">3</span>Before and After</p>${lbl}</div>
        <div class="pm-sec"><p class="pm-h"><span class="pm-n">4</span>Logo</p>${lg}</div>`;
    }
    const drawSide = () => { $('[data-role="side"]').innerHTML = sideHtml(); };

    async function loadLogo() {
      const t = ++logoTok;
      logoImg = null;
      logoWhite = null;
      logoErr = "";
      drawSide();
      redraw();
      sync();
      if (!logo.on) return;
      try {
        const src = logo.src === "bank" ? (logo.id ? await bankImage(logo.id) : "") : await clinicLogo();
        if (!src) {
          throw new Error(logo.src === "bank" ? "Choose a logo from the Image Bank."
            : "There's no clinic logo on the letterhead yet. Add one in the Form Builder letterhead settings, or choose one from the Image Bank.");
        }
        const im = await loadImg(src);
        if (t !== logoTok || !dlg.isConnected) return;
        logoImg = im;
      } catch (err) {
        if (t !== logoTok || !dlg.isConnected) return;
        logoErr = err.message || "The logo couldn't be loaded.";
      }
      drawSide();
      redraw();
      sync();
    }
    async function pickLogo() {
      let pick = null;
      try {
        const { openImagePicker } = await import("./image-bank.js");
        pick = await openImagePicker();
      } catch (err) { showToast("The Image Bank couldn't be opened."); console.error(err); return; }
      if (!pick || !dlg.isConnected) return;
      Object.assign(logo, { on: true, src: "bank", id: pick.id, name: String(pick.name || "").slice(0, 120) });
      dirty = true;
      loadLogo();
    }

    /* --- the pointer on the photo --- */
    const at = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s }; };
    const local = (b, q) => {
      const dx = q.x - b.x * W;
      const dy = q.y - b.y * H;
      const c = Math.cos(-(b.r || 0));
      const sn = Math.sin(-(b.r || 0));
      return { x: dx * c - dy * sn, y: dx * sn + dy * c };
    };
    const inside = (b, q) => { const l = local(b, q); return Math.abs(l.x) <= (b.w * W) / 2 && Math.abs(l.y) <= (b.h * W) / 2; };
    const onCorner = (b, q) => {
      const l = local(b, q);
      const t = 14 / s;
      return Math.abs(Math.abs(l.x) - (b.w * W) / 2) <= t && Math.abs(Math.abs(l.y) - (b.h * W) / 2) <= t;
    };
    const onTurn = (b, q) => {
      const l = local(b, q);
      return Math.hypot(l.x, l.y - (-(b.h * W) / 2 - 22 / s)) <= 12 / s;
    };
    // The logo or a label under the pointer (they're drawn on top, so they come first)
    function overlayAt(q) {
      const hit = (r) => Math.abs(q.x - r.cx) <= r.w / 2 && Math.abs(q.y - r.cy) <= r.h / 2;
      if (logo.on && logoImg) { const r = logoRect(); if (hit(r)) return { kind: "logo", r }; }
      if (labelsOn()) {
        for (const k of ["a", "b"]) { const r = lblRect(k); if (hit(r)) return { kind: "label", key: k, r }; }
      }
      return null;
    }

    function down(e) {
      if (busy || !img || e.button > 0) return;
      e.preventDefault();
      const q = at(e);
      const id = e.pointerId;
      canvas.setPointerCapture(id);
      if (tool === "wand") { wandAt(q); return; }
      if (tool === "tap") { tapAt(q); return; }
      if (tool === "brush" || tool === "erase") {
        snap();
        if (tool === "brush") paintHas = true;
        drag = { kind: "paint", id, last: q };
        stroke(q, q);
        dirty = true;
        redraw();
        return;
      }
      const cur = boxes[sel];
      if (cur && onTurn(cur, q)) { drag = { kind: "turn", id, snap: true }; return; }
      if (cur && onCorner(cur, q)) { drag = { kind: "size", id, snap: true }; return; }
      const ov = overlayAt(q);
      if (ov) {
        sel = -1;
        drag = { kind: ov.kind, key: ov.key, id, ox: q.x - ov.r.cx, oy: q.y - ov.r.cy };
        redraw();
        sync();
        return;
      }
      for (let i = boxes.length - 1; i >= 0; i--) {
        if (inside(boxes[i], q)) {
          sel = i;
          kind = boxes[i].k === "pixel" ? "pixel" : "bar";   // the buttons show what this cover is
          drag = { kind: "move", id, snap: true, ox: q.x - boxes[i].x * W, oy: q.y - boxes[i].y * H };
          redraw();
          sync();
          return;
        }
      }
      snap();
      boxes.push({ x: q.x / W, y: q.y / H, w: 0, h: 0, r: 0, k: kind, a: false });
      sel = boxes.length - 1;
      drag = { kind: "draw", id, sx: clamp(q.x, 0, W), sy: clamp(q.y, 0, H) };
      redraw();
      sync();
    }
    function move(e) {
      if (!img) return;
      const q = at(e);
      hover = q;
      if (!drag) {
        if (tool !== "box") {
          const point = tool === "wand" || tool === "tap";
          canvas.style.cursor = point ? "copy" : "none";
          if (!point) redraw();
          return;
        }
        const cur = boxes[sel];
        canvas.style.cursor = cur && onTurn(cur, q) ? "grab" : cur && onCorner(cur, q) ? "nwse-resize"
          : overlayAt(q) || boxes.some((b) => inside(b, q)) ? "move" : "crosshair";
        return;
      }
      if (e.pointerId !== drag.id) return;
      if (drag.kind === "paint") {
        stroke(drag.last, q);
        drag.last = q;
        redraw();
        return;
      }
      if (drag.kind === "logo" || drag.kind === "label") {
        const r = drag.kind === "logo" ? logoRect() : lblRect(drag.key);
        const cx = clamp(q.x - drag.ox, r.w / 2, W - r.w / 2);
        const cy = clamp(q.y - drag.oy, r.h / 2, H - r.h / 2);
        if (drag.kind === "logo") { logo.x = cx / W; logo.y = cy / H; } else labels[drag.key] = { x: cx / W, y: cy / H };
        dirty = true;
        redraw();
        return;
      }
      const b = boxes[sel];
      if (!b) return;
      if (drag.snap) { snap(); drag.snap = false; }
      if (drag.kind === "draw") {
        const x = clamp(q.x, 0, W);
        const y = clamp(q.y, 0, H);
        b.x = (drag.sx + x) / 2 / W;
        b.y = (drag.sy + y) / 2 / H;
        b.w = Math.abs(x - drag.sx) / W;
        b.h = Math.abs(y - drag.sy) / W;
      } else if (drag.kind === "move") {
        b.x = clamp(q.x - drag.ox, 0, W) / W;
        b.y = clamp(q.y - drag.oy, 0, H) / H;
      } else if (drag.kind === "size") {
        const l = local(b, q);
        b.w = Math.max(12, 2 * Math.abs(l.x)) / W;
        b.h = Math.max(12, 2 * Math.abs(l.y)) / W;
      } else if (drag.kind === "turn") {
        let r = Math.atan2(q.y - b.y * H, q.x - b.x * W) + Math.PI / 2;
        if (r > Math.PI) r -= 2 * Math.PI;
        b.r = Math.abs(r) < 0.06 ? 0 : r;   // snaps straight when it's nearly straight
      }
      dirty = true;
      redraw();
    }
    function up(e) {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.kind === "paint") {
        drag = null;
        checkPaint();
        drawTools();
        redraw();
        return;
      }
      const b = boxes[sel];
      if (drag.kind === "draw" && b && (b.w * W < 8 || b.h * W < 8)) {   // a tap, not a drag
        boxes.splice(sel, 1);
        sel = -1;
        undo.pop();
      }
      drag = null;
      redraw();
      sync();
    }
    function removeSel() {
      if (sel < 0) return;
      snap();
      boxes.splice(sel, 1);
      sel = -1;
      dirty = true;
      redraw();
      sync();
    }

    /* --- the AI: find the eyes --- */
    async function findEyes() {
      if (!img || busy) return;
      busy = true;
      sync();
      $('[data-pm="eyes"]').disabled = true;
      status("Looking for eyes… The first time takes a few seconds.", "wait");
      try {
        const lm = await landmarker();
        const faces = (lm.detect(img) || {}).faceLandmarks || [];
        if (!dlg.isConnected) return;
        if (faces.length || boxes.some((b) => b.a)) snap();
        boxes = boxes.filter((b) => !b.a);
        faces.forEach((f) => boxes.push(eyeBar(f, W, H)));
        sel = -1;
        if (faces.length) dirty = true;
        status(faces.length
          ? `${faces.length === 1 ? "The eyes are" : `The eyes on ${faces.length} faces are`} covered. Now check the rest of the photo.`
          : "No face found. If the eyes or other features show, cover them.", faces.length ? "ok" : "");
      } catch (err) {
        console.warn("Eye finder failed:", err);
        status("The eye finder couldn't load. Check the internet connection, or cover the eyes by hand.", "bad");
      } finally {
        busy = false;
        if (dlg.isConnected) { $('[data-pm="eyes"]').disabled = false; redraw(); sync(); }
      }
    }

    /* --- saving --- */
    function paintPng() {
      if (!paintHas || !paintC) return "";
      let url = paintC.toDataURL("image/png");
      if (url.length > 700000) {   // keep the photo's record small: a half-size copy is still plenty
        const t = document.createElement("canvas");
        t.width = Math.max(1, Math.round(MW / 2));
        t.height = Math.max(1, Math.round(MH / 2));
        t.getContext("2d").drawImage(paintC, 0, 0, t.width, t.height);
        url = t.toDataURL("image/png");
      }
      return url;
    }
    async function save() {
      if ($('[data-pm="save"]').disabled) return;
      busy = true;
      sync();
      status("Saving the privacy copy…", "wait");
      try {
        const c = document.createElement("canvas");
        c.width = W;
        c.height = H;
        paint(c.getContext("2d"), true);
        const blob = await toBlob(c, "image/jpeg", 0.9);
        const t = Math.min(1, 600 / Math.max(W, H));
        const tc = document.createElement("canvas");
        tc.width = Math.max(1, Math.round(W * t));
        tc.height = Math.max(1, Math.round(H * t));
        tc.getContext("2d").drawImage(c, 0, 0, tc.width, tc.height);
        let thumb = await toBlob(tc, "image/webp", 0.82);
        if (!thumb || thumb.type !== "image/webp") thumb = await toBlob(tc, "image/jpeg", 0.85);
        if (!blob || !thumb) throw new Error("The privacy copy couldn't be made. Try again.");
        const png = paintPng();
        const mask = {
          boxes: boxes.map(tidy),
          paint: png ? { png, fill: paintFill } : null,
          ai: png && paintFill === "ai" && aiLayer ? { what: (aiWhat.trim() || "jewellery").slice(0, 60), at: new Date().toISOString() } : null,
          labels: {
            on: labelsOn(), before: labels.before.trim().slice(0, 30), after: labels.after.trim().slice(0, 30),
            size: +labels.size.toFixed(3), look: labels.look, place: labels.place, b: pos(labels.b), a: pos(labels.a),
          },
          bg: { mode: bgLayer ? bg.mode : "off", colour: bg.colour, hair: bg.hair, clothes: bg.clothes, acc: bg.acc },
          logo: {
            on: !!(logo.on && logoImg), src: logo.src, id: logo.src === "bank" ? logo.id : "", name: logo.src === "bank" ? logo.name : "",
            size: +logo.size.toFixed(3), opacity: +logo.opacity.toFixed(2), white: logo.white,
            x: logo.x == null ? null : +logo.x.toFixed(4), y: logo.y == null ? null : +logo.y.toFixed(4),
          },
        };
        await photoSaveMask(p, { mask, blob, thumb, layout: layout !== startLayout ? layout : "" });
        try {
          localStorage.setItem(STYLE_KEY, JSON.stringify({
            labels: { on: labels.on, size: mask.labels.size, look: labels.look, place: labels.place },
            logo: { ...mask.logo, on: logo.on },
            bg: { mode: bg.mode, colour: bg.colour, hair: bg.hair, clothes: bg.clothes, acc: bg.acc },
          }));
        } catch { /* not essential */ }
        done = true;
        showToast("Privacy copy saved. The original is kept as it was.");
        dlg.close();
      } catch (err) {
        console.error("Privacy copy failed:", err);
        busy = false;
        sync();
        status(photoError(err), "bad");
      }
    }
    async function removeCopy() {
      if (busy) return;
      const ok = await confirmDialog({
        title: "Remove the privacy copy?",
        message: "The photo goes back to showing as taken, with the eyes and other features showing. The original was never changed.",
        confirmLabel: "Remove privacy copy", tone: "warning",
      });
      if (!ok) return;
      busy = true;
      sync();
      try {
        await photoClearMask(p);
        done = true;
        showToast("Privacy copy removed");
        dlg.close();
      } catch (err) {
        busy = false;
        sync();
        status(photoError(err), "bad");
      }
    }
    async function leave() {
      if (busy) return;
      if (dirty && !(await confirmDialog({
        title: "Close without saving?", message: "Your changes to the privacy copy haven't been saved.",
        confirmLabel: "Close without saving", tone: "warning",
      }))) return;
      dlg.close();
    }

    /* --- events --- */
    const changed = (side = true) => { dirty = true; if (side) drawSide(); redraw(); sync(); };
    dlg.addEventListener("click", (e) => {
      const t = e.target;
      const tl = t.closest("[data-tool]");
      if (tl) { tool = tl.dataset.tool; sel = -1; hover = null; drawTools(); redraw(); return; }
      const fl = t.closest("[data-fill]");
      if (fl) { paintFill = fl.dataset.fill; dirty = true; drawTools(); redraw(); return; }
      const k = t.closest("[data-kind]");
      if (k) {
        kind = k.dataset.kind;
        if (sel >= 0 && boxes[sel].k !== kind) { snap(); boxes[sel].k = kind; dirty = true; redraw(); }
        sync();
        return;
      }
      const ly = t.closest("[data-lay]");
      if (ly) {
        layout = ly.dataset.lay;
        labels.a = null;
        labels.b = null;
        if (layout !== "single") labels.on = true;
        segData = null;   // each half is looked at separately, so look again
        bgLayer = null;
        changed();
        if (bg.mode !== "off") runSeg();
        return;
      }
      const bm = t.closest("[data-bgm]");
      if (bm) {
        bg.mode = bm.dataset.bgm;
        if (bg.mode === "off") { bgLayer = null; changed(); }
        else if (segData) { buildBg(); changed(); }
        else { changed(); runSeg(); }
        return;
      }
      const bc = t.closest("[data-bgc]");
      if (bc) { bg.colour = bc.dataset.bgc; buildBg(); changed(); return; }
      const pl = t.closest("[data-place]");
      if (pl) { labels.place = pl.dataset.place; labels.a = null; labels.b = null; changed(); return; }
      const lk = t.closest("[data-look]");
      if (lk) { labels.look = lk.dataset.look; changed(); return; }
      const src = t.closest("[data-lsrc]");
      if (src) {
        if (src.dataset.lsrc === "none") { logo.on = false; changed(); return; }
        Object.assign(logo, { on: true, src: "clinic" });
        dirty = true;
        loadLogo();
        return;
      }
      const pc = t.closest("button[data-pc]");
      if (pc) {
        const a = pc.dataset.pc;
        if (a === "pick") pickLogo();
        else if (a === "afttime") { labels.after = aft; changed(); }
        else if (a === "lblhome") { labels.a = null; labels.b = null; changed(); }
        else if (a === "logohome") { logo.x = null; logo.y = null; changed(); }
        else if (a === "reseg") { segData = null; bgLayer = null; changed(); runSeg(); }
        return;
      }
      const b = t.closest("[data-pm]");
      if (!b || b.disabled) return;
      const a = b.dataset.pm;
      if (a === "cancel") leave();
      else if (a === "eyes") findEyes();
      else if (a === "jewel") hideJewellery();
      else if (a === "airun") runAiRemove();
      else if (a === "del") removeSel();
      else if (a === "undo") undoOne();
      else if (a === "clear") { if (boxes.length) { snap(); boxes = []; sel = -1; changed(false); } }
      else if (a === "clearpaint") {
        if (paintHas) { snap(); paintG.clearRect(0, 0, MW, MH); paintHas = false; aiLayer = null; drawTools(); changed(false); }
      }
      else if (a === "save") save();
      else if (a === "remove") removeCopy();
    });
    dlg.addEventListener("change", (e) => {
      const a = e.target.dataset && e.target.dataset.pc;
      if (a === "lblon") { labels.on = e.target.checked; changed(); }
      else if (a === "white") { logo.white = e.target.checked; logoWhite = null; changed(false); }
      else if (a === "hair" || a === "clothes" || a === "acc") { bg[a] = e.target.checked; buildBg(); changed(false); }
    });
    dlg.addEventListener("input", (e) => {
      const d = e.target.dataset || {};
      if (d.role === "aiwhat") { aiWhat = e.target.value; return; }
      if ("bgcol" in d) { bg.colour = e.target.value.toLowerCase(); buildBg(); changed(false); return; }
      if (d.pt) { labels[d.pt] = e.target.value; changed(false); return; }
      if (d.pr === "brush") { brush = num(e.target.value, 0.02, 0.005, 0.1); return; }
      if (d.pr === "tol") { wandTol = num(e.target.value, 30, 8, 80); return; }
      if (d.pr === "lblsize") labels.size = num(e.target.value, 0.05, 0.02, 0.12);
      else if (d.pr === "logosize") logo.size = num(e.target.value, 0.18, 0.05, 0.5);
      else if (d.pr === "logoop") logo.opacity = num(e.target.value, 0.85, 0.2, 1);
      else return;
      changed(false);
    });
    dlg.addEventListener("keydown", (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if ((e.key === "Delete" || e.key === "Backspace") && sel >= 0) { e.preventDefault(); removeSel(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undoOne(); }
    });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); leave(); });
    okBox.addEventListener("change", sync);
    const onResize = () => fit();
    window.addEventListener("resize", onResize);
    dlg.addEventListener("close", () => { window.removeEventListener("resize", onResize); dlg.remove(); resolve(done); });

    document.body.appendChild(dlg);
    drawSide();
    drawTools();
    dlg.showModal();
    photoFull(p)
      .then(loadImg)
      .then((im) => {
        if (!dlg.isConnected) return;
        img = im;
        W = im.naturalWidth || 1;
        H = im.naturalHeight || 1;
        // Painted areas are kept at a working size (longest side 1024 px)
        const k0 = Math.min(1, 1024 / Math.max(W, H));
        MW = Math.max(1, Math.round(W * k0));
        MH = Math.max(1, Math.round(H * k0));
        mk = MW / W;
        paintC = document.createElement("canvas");
        paintC.width = MW;
        paintC.height = MH;
        paintG = paintC.getContext("2d", { willReadFrequently: true });
        const stage = $('[data-role="stage"]');
        stage.innerHTML = '<canvas class="pm-canvas"></canvas>';
        canvas = stage.querySelector("canvas");
        ctx = canvas.getContext("2d");
        canvas.addEventListener("pointerdown", down);
        canvas.addEventListener("pointermove", move);
        canvas.addEventListener("pointerup", up);
        canvas.addEventListener("pointercancel", up);
        canvas.addEventListener("pointerleave", () => { hover = null; if (tool === "brush" || tool === "erase") redraw(); });
        fit();
        sync();
        if (ps.png) {
          loadImg(ps.png)
            .then((m) => {
              if (!dlg.isConnected) return;
              paintG.drawImage(m, 0, 0, MW, MH);
              checkPaint();
              drawTools();
              redraw();
              if (paintFill === "ai") status("These areas were removed with AI. Press Remove with AI to make them again before saving.");
            })
            .catch(() => { /* the painted areas couldn't be read back: they can be painted again */ });
        }
        if (logo.on) loadLogo();
        if (bg.mode !== "off") runSeg();
        if (!boxes.length && !had) findEyes();
        else status(had ? "Showing the privacy copy as it was saved. Change anything, then save again." : "");
      })
      .catch((err) => {
        if (!dlg.isConnected) return;
        $('[data-role="stage"]').innerHTML = `<p class="ib-empty is-error">${esc(photoError(err))}</p>`;
        status("");
      });
  });
}
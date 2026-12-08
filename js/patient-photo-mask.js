// The privacy copy of a patient photo, made in three steps, the same way as Ask AI:
//   1 Describe what the AI should change (e.g. remove the jewellery)   2 Check its picture, try again or change it more
//   3 Finish: cover the eyes, write Before and After, add the logo, then save.
// "Only keep the parts the AI changed" keeps the AI's pixels only where something really changed; everywhere else stays
// the original photo. The original photo itself is never changed. Every AI change is recorded with the photo.
import { db } from "./firebase-config.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { bankImage, bankAskAi, bankError } from "./image-bank-api.js";
import { photoFull, photoFile, photoSaveMask, photoClearMask, photoError } from "./patient-photos-api.js";
import { confirmDialog } from "./dialog.js";
import { showToast } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const SPARK = ic('<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>');
const CHECK = ic('<polyline points="20 6 9 17 4 12"/>');
const PENCIL = ic('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>');
const CHEV = ic('<polyline points="9 18 15 12 9 6"/>');
const MP = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const MODEL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
// Face mesh points around both eyes and eyebrows (MediaPipe numbering)
const EYES = [33, 133, 159, 145, 160, 144, 158, 153, 70, 63, 105, 66, 107,
  263, 362, 386, 374, 387, 373, 385, 380, 300, 293, 334, 296, 336];
const IDEAS = ["Remove the jewellery", "Remove the rings", "Remove the bracelets and watch", "Remove the tattoo",
  "Remove the name badge", "Use a plain white background", "Blur the background", "Remove the people in the background"];
// Keep the same: [key, chip label, what's sent to the AI]
const KEEPS = [
  ["skin", "Keep the skin exactly the same", "Do not change the skin at all: keep every line, pore, mark, freckle, pigment and colour exactly as it is"],
  ["frame", "Keep the framing", "Keep exactly the same size, framing and position"],
  ["light", "Keep the lighting", "Keep the same lighting, colours and white balance"],
];
const STEPS = [["Describe", "Say what the AI should change"], ["Check", "Look at the AI's picture"], ["Finish", "Eyes, Before and After, logo"]];
const THINK = ["Reading your request…", "Looking closely at the photo…", "Making the changes…", "Nearly there…"];
const MAX_VERSIONS = 6;
const LOOKS = { dark: "Dark", light: "Light", plain: "Text only" };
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
const short = (t) => { t = String(t || ""); return t.length > 60 ? `${t.slice(0, 58)}…` : t; };
function savedStyle() { try { return JSON.parse(localStorage.getItem(STYLE_KEY)) || {}; } catch { return {}; } }
function sizedCanvas(src, w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
  return c;
}
// A copy to show on screen (longest side 1400 px)
function previewSrc(c) {
  const s = Math.min(1, 1400 / Math.max(c.width, c.height));
  return (s < 1 ? sizedCanvas(c, c.width * s, c.height * s) : c).toDataURL("image/jpeg", 0.88);
}
// A copy for the AI (longest side 1536 px), as JPEG data
function forAi(src) {
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  const s = Math.min(1, 1536 / Math.max(w, h));
  return sizedCanvas(src, w * s, h * s).toDataURL("image/jpeg", 0.92).split(",")[1];
}

// Only the parts the AI changed. Compares the AI's picture with what it was given, keeps the AI's pixels only where they
// really differ (e.g. where the ring was), and the photo everywhere else. Returns { canvas, changed (0 to 1) }.
function keepChanged(base, ai, W, H) {
  const k = Math.min(1, 768 / Math.max(W, H));
  const w = Math.max(1, Math.round(W * k));
  const h = Math.max(1, Math.round(H * k));
  const small = (src) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(src, 0, 0, w, h);
    return g.getImageData(0, 0, w, h).data;
  };
  const a = small(base);
  const b = small(ai);
  const n = w * h;
  // The AI often shifts all the colours a little: measured on the parts that clearly didn't change
  const offset = (only) => {
    const sum = [0, 0, 0];
    let cnt = 0;
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      if (only && Math.max(Math.abs(a[j] - b[j] - only[0]), Math.abs(a[j + 1] - b[j + 1] - only[1]), Math.abs(a[j + 2] - b[j + 2] - only[2])) > 40) continue;
      sum[0] += a[j] - b[j]; sum[1] += a[j + 1] - b[j + 1]; sum[2] += a[j + 2] - b[j + 2];
      cnt++;
    }
    return cnt ? sum.map((v) => v / cnt) : [0, 0, 0];
  };
  const off = offset(offset(null));
  const hit = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    const d = Math.max(Math.abs(a[j] - b[j] - off[0]), Math.abs(a[j + 1] - b[j + 1] - off[1]), Math.abs(a[j + 2] - b[j + 2] - off[2]));
    if (d > 30) hit[i] = 1;
  }
  // Tidy: a changed pixel counts only if most of its neighbours changed too, then the areas grow a little to take in soft edges
  const keep = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!hit[i]) continue;
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) c += hit[i + dy * w + dx];
      if (c >= 5) keep[i] = 1;
    }
  }
  const R = 3;
  const grow = new Uint8Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!keep[y * w + x]) continue;
      for (let dy = -R; dy <= R; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -R; dx <= R; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < w) grow[yy * w + xx] = 1;
        }
      }
    }
  }
  const m = document.createElement("canvas");
  m.width = w;
  m.height = h;
  const mg = m.getContext("2d");
  const id = mg.createImageData(w, h);
  let cnt = 0;
  for (let i = 0; i < n; i++) if (grow[i]) { id.data[i * 4 + 3] = 255; cnt++; }
  mg.putImageData(id, 0, 0);
  // Full size: the AI's picture (colours matched to the photo), only inside the changed areas, over the photo
  const t = document.createElement("canvas");
  t.width = W;
  t.height = H;
  const tg = t.getContext("2d", { willReadFrequently: true });
  tg.drawImage(ai, 0, 0, W, H);
  if (off.some((v) => Math.abs(v) > 1)) {
    const im = tg.getImageData(0, 0, W, H);
    const d = im.data;
    for (let j = 0; j < d.length; j += 4) { d[j] += off[0]; d[j + 1] += off[1]; d[j + 2] += off[2]; }
    tg.putImageData(im, 0, 0);
  }
  tg.globalCompositeOperation = "destination-in";
  tg.imageSmoothingEnabled = true;
  tg.drawImage(m, 0, 0, W, H);
  const out = document.createElement("canvas");
  out.width = W;
  out.height = H;
  const og = out.getContext("2d");
  og.drawImage(base, 0, 0, W, H);
  og.drawImage(t, 0, 0);
  return { canvas: out, changed: cnt / n };
}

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
// Covers: { x, y } centre (fractions of width and height), { w, h } (fractions of width), r (radians), k (bar or pixel)
function eyeBar(lm, W, H, k) {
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
  return { x: (m.x + u.x * cu + n.x * cn) / W, y: (m.y + u.y * cu + n.y * cn) / H, w: w / W, h: h / W, r, k, a: true };
}

// One eye cover, drawn in the photo's own pixels (the caller sets any scaling). src: the picture being covered.
function drawBox(ctx, src, b, W, H) {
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
    const R = Math.hypot(w, h) / 2;
    const x0 = Math.max(0, cx - R);
    const y0 = Math.max(0, cy - R);
    const x1 = Math.min(W, cx + R);
    const y1 = Math.min(H, cy + R);
    if (x1 > x0 && y1 > y0) {
      const sw = src.naturalWidth || src.width;
      const sx = sw / W;   // the source may be a different size from the photo
      const block = Math.max(8, Math.round(Math.max(w, h) / 6));
      const t = document.createElement("canvas");
      t.width = Math.max(1, Math.round((x1 - x0) / block));
      t.height = Math.max(1, Math.round((y1 - y0) / block));
      t.getContext("2d").drawImage(src, x0 * sx, y0 * sx, (x1 - x0) * sx, (y1 - y0) * sx, 0, 0, t.width, t.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(t, x0 - cx, y0 - cy, x1 - x0, y1 - y0);
    }
  } else {
    ctx.fillStyle = "#000";
    ctx.fill();
  }
  ctx.restore();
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
  r: +(b.r || 0).toFixed(4), k: b.k === "pixel" ? "pixel" : "bar", a: true,
});
const pos = (v) => (v && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: +v.x.toFixed(4), y: +v.y.toFixed(4) } : null);

// Handles on a selected cover or logo: the 4 corners first, then the middle of each side
const HANDLES = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]];
const ROT_GAP = 30;   // how far above the frame the round turning handle sits (screen pixels)
// A point in a shape's own frame (its centre at 0,0, turned with it), and back. g: { cx, cy, w, h, r }
const local = (g, q) => {
  const dx = q.x - g.cx;
  const dy = q.y - g.cy;
  const c = Math.cos(g.r || 0);
  const sn = Math.sin(g.r || 0);
  return { x: dx * c + dy * sn, y: -dx * sn + dy * c };
};
const world = (g, lx, ly) => {
  const c = Math.cos(g.r || 0);
  const sn = Math.sin(g.r || 0);
  return { x: g.cx + lx * c - ly * sn, y: g.cy + lx * sn + ly * c };
};
const inside = (g, q) => { const l = local(g, q); return Math.abs(l.x) <= g.w / 2 && Math.abs(l.y) <= g.h / 2; };

// Resolves true when a privacy copy was saved or removed, false when nothing changed
export function openMaskEditor(p) {
  return new Promise((resolve) => {
    const md = p.maskData && typeof p.maskData === "object" ? p.maskData : {};
    const st = savedStyle();
    let layout = BA_LAYOUT.includes(p.layout) ? p.layout : "single";   // can be changed in step 3 too
    const startLayout = layout;
    const aft = afterText(p);
    const had = !!p.maskedPath;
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
      size: num(gs.size, 0.18, 0.05, 0.6), opacity: num(gs.opacity, 0.85, 0.2, 1), white: !!gs.white,
      x: Number.isFinite(gs.x) ? gs.x : null, y: Number.isFinite(gs.y) ? gs.y : null,   // null: bottom-right corner
      r: num(gs.r, 0, -Math.PI, Math.PI),   // turned (radians)
    };
    let eyesOn = "eyes" in md ? !!md.eyes : true;
    let kind = md.kind === "pixel" ? "pixel" : "bar";
    let boxes = Array.isArray(md.boxes) && md.boxes.length ? md.boxes.map((b) => ({ ...b })) : null;   // null: not looked for yet
    let eyeMsg = "";
    let eyesBusy = false;
    const results = [];      // AI versions: { canvas (full size), src (to show), prompt, steps, parent, changed, strict, saved }
    let cur = -1;            // the version showing (-1: the original)
    let strict = true;       // only keep the parts the AI changed
    const keeps = new Set(["skin"]);
    let phase = "ai";        // ai (steps 1 and 2) or fin (step 3)
    let working = false;
    let saving = false;
    let answer = "";
    let errMsg = "";
    let askOpen = true;
    let dirty = false;
    let done = false;
    let img = null;
    let origC = null;
    let origSrc = "";
    let W = 0;               // the finished picture (after any crop)
    let H = 0;
    let IW = 0;              // the photo as taken
    let IH = 0;
    let crop = md.crop && md.crop.w > 0 && md.crop.h > 0 ? { ...md.crop } : null;   // fractions of one photo (each half of a before-and-after)
    let cropping = false;    // the crop box is showing
    let cropWas = null;      // the crop before Crop… was pressed (for Cancel)
    let shape = "free";
    let ratio = null;        // the crop shape: width ÷ height, or null (free)
    let covC = null;         // the photo with the eyes covered, as taken
    let outC = null;         // the finished picture without Before, After and the logo
    const fresh = () => { outC = null; covC = null; };
    let canvas = null;
    let ctx = null;
    let s = 1;
    let drag = null;
    let sel = null;            // the eye cover or logo being changed: { kind: "box", i } or { kind: "logo" }
    let boxesEdited = false;   // covers moved, resized, turned, added or removed by hand (Look again asks first)
    let rafId = 0;
    let coarse = false;        // a finger: bigger handles to grab
    let logoImg = null;
    let logoWhite = null;
    let logoErr = "";
    let logoTok = 0;
    let think = null;
    let thinkMsg = "";
    let thinkSec = "";
    const mctx = document.createElement("canvas").getContext("2d");   // for measuring text
    const verName = (i) => (i < 0 ? "the original" : `Version ${i + 1}`);
    const spin = '<span class="ib-ai-spin" aria-hidden="true"></span>';

    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ib-ai pm-studio";
    dlg.innerHTML = `
      <div class="ib-ai-head"><h3>${SPARK}<span>Privacy copy</span><small>${esc(p.treatment)}</small></h3>
        <button type="button" class="lh-btn is-quiet" data-pc="close">Close</button></div>
      <ol class="ib-ai-steps" data-role="steps" aria-label="Steps"></ol>
      <div class="ib-ai-next" data-role="next" role="status" aria-live="polite"></div>
      <div data-role="aibox">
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
            <div class="ib-ai-use" data-role="use" hidden></div>
            <form class="ib-ai-ask" data-role="ask" novalidate>
              <label class="lh-label ib-ai-q" for="pm-ai-q" data-role="asklabel"></label>
              <textarea id="pm-ai-q" rows="3" maxlength="1500" placeholder="e.g. Remove the rings and the bracelets"></textarea>
              <div class="ib-ai-acts">
                <button type="submit" class="ff-btn is-primary" data-role="go"></button>
                <button type="button" class="lh-btn is-quiet" data-pc="skip">No changes: next</button>
              </div>
              <p class="ib-ai-help">Say <b>what</b> to change, e.g. “remove the rings and the bracelet on the left wrist”.
                One or two changes at a time works best. Nothing is saved until step 3.</p>
              <div class="ib-ai-group"><span class="ib-ai-gl">Ideas</span>
                <div class="ib-ai-sugs">${IDEAS.map((t) => `<button type="button" class="ib-tg-sug" data-sug="${esc(t)}">+ ${esc(t)}</button>`).join("")}</div></div>
            </form>
            <div class="ib-ai-group ib-ai-keeps" data-role="keeps">
              <span class="ib-ai-gl">Keep the same <small>tap to switch on or off · goes with every request</small></span>
              <div class="ib-ai-sugs">${KEEPS.map(([k, label]) =>
                `<button type="button" class="ib-ai-keep" data-keepchip="${k}" aria-pressed="false">${CHECK}<span>${esc(label)}</span></button>`).join("")}</div>
              <label class="pm-sw"><input type="checkbox" data-role="strict" checked />
                <span>Only keep the parts the AI changed (recommended: the rest stays the original photo)</span></label>
            </div>
            <p class="ib-ai-warn muted">The photo is sent to Google's Gemini (your paid service, not used to train it).
              AI changes are recorded with the photo, and a copy changed by AI needs checking before it's used in advertising.</p>
          </div>
        </div>
      </div>
      <div data-role="finbox" hidden>
        <div class="pm-main">
          <div class="pm-stage" data-role="stage"><div class="skeleton" style="height:320px;width:100%"></div></div>
          <div class="pm-side" data-role="side"></div>
        </div>
        <div class="pm-foot">
          ${had ? '<button type="button" class="ff-btn is-danger" data-pc="remove">Remove privacy copy</button>' : ""}
          <button type="button" class="lh-btn is-quiet" data-pc="back">← AI changes</button>
          <span class="ib-sp"></span>
          <label class="pm-ok"><input type="checkbox" data-role="ok" /><span>I've checked the whole photo</span></label>
          <button type="button" class="lh-btn is-primary" data-pc="save" disabled>Save privacy copy</button>
        </div>
      </div>`;
    const $ = (q) => dlg.querySelector(q);
    const ta = $("textarea");
    const okBox = $('[data-role="ok"]');
    const labelsOn = () => layout !== "single" && labels.on;
    const base = () => (cur >= 0 ? results[cur].canvas : origC);

    /* --- the "thinking" messages --- */
    function stopThink() { if (think) { clearInterval(think); think = null; } }
    function startThink() {
      stopThink();
      const t0 = Date.now();
      const tick = () => {
        const sec = Math.floor((Date.now() - t0) / 1000);
        thinkMsg = THINK[Math.min(THINK.length - 1, Math.floor(sec / 5))];
        thinkSec = `${sec} s`;
        const a = dlg.querySelector('[data-role="thinkmsg"]');
        const b = dlg.querySelector('[data-role="thinksec"]');
        if (a) a.textContent = thinkMsg;
        if (b) b.textContent = thinkSec;
      };
      tick();
      think = setInterval(tick, 1000);
    }

    /* --- steps 1 and 2: the AI --- */
    const stepNow = () => (phase === "fin" ? 3 : working || results.length ? 2 : 1);
    function drawSteps() {
      const sNow = stepNow();
      $('[data-role="steps"]').innerHTML = STEPS.map(([t, sub], i) => {
        const n = i + 1;
        const isDone = n < sNow;
        const on = n === sNow;
        return `<li class="${isDone ? "is-done" : on ? "is-on" : ""}"${on ? ' aria-current="step"' : ""}>
          <span class="ib-ai-sn">${isDone ? CHECK : n}</span><span><b>${t}</b><small>${sub}</small></span></li>`;
      }).join("");
    }
    function drawNext() {
      let tone = "todo";
      let text;
      if (errMsg && !working && !saving) { tone = "bad"; text = esc(errMsg); }
      else if (working) { tone = "wait"; text = "The AI is working on it. This usually takes 10 to 30 seconds."; }
      else if (saving) { tone = "wait"; text = "Saving… please keep this window open."; }
      else if (phase === "fin" && cropping) {
        text = "<b>Crop:</b> drag the box to move it, or a corner to resize it. Press <b>Done</b> when it's right.";
      } else if (phase === "fin") {
        text = "<b>Step 3:</b> check the eyes are covered, and that Before, After and the logo are where you want them. Drag them to move them; tap a cover or the logo to resize or turn it. Then tick <b>I've checked the whole photo</b> and press <b>Save privacy copy</b>.";
      } else if (results.length && cur < 0) {
        text = "You're looking at the original. <b>Tap a version</b> to use it, or describe a change to make a new one.";
      } else if (results.length) {
        text = `<b>Step 2:</b> check Version ${cur + 1}. Happy with it? Press <b>Yes, use Version ${cur + 1}</b>. Not quite? <b>Try again</b> or <b>Change it more</b>.`;
      } else if (answer) {
        text = "The AI answered instead of making a picture. Change the request, then press <b>Generate</b>.";
      } else {
        text = "<b>Step 1:</b> say what the AI should change, or tap an idea, then press <b>Generate</b>. Nothing to change? Press <b>No changes: next</b>.";
      }
      const icon = { todo: CHEV, wait: spin, done: CHECK, bad: "⚠" }[tone];
      const el = $('[data-role="next"]');
      el.className = `ib-ai-next is-${tone}`;
      el.innerHTML = `${icon}<span>${text}</span>`;
    }
    function drawRes() {
      const r = results[cur];
      const over = working
        ? `<div class="ib-ai-think"><span class="ib-ai-orb">${SPARK}</span><b data-role="thinkmsg">${esc(thinkMsg)}</b><small data-role="thinksec">${esc(thinkSec)}</small></div>`
        : "";
      const body = r ? `<img src="${r.src}" alt="Version ${cur + 1}" />`
        : results.length ? '<p class="muted">You\'re working from the original.<br>Describe a change to make a new version from it.</p>'
        : `<p class="muted">${answer ? `AI: ${esc(answer)}` : "The AI's picture will show here."}</p>`;
      $('[data-role="res"]').innerHTML = (working && !r ? "" : body) + over;
      $('[data-role="rescap"]').textContent = r ? `Version ${cur + 1}${r.parent >= 0 ? ` · from ${verName(r.parent)}` : ""}` : "";
    }
    function drawHist() {
      const hist = $('[data-role="hist"]');
      hist.hidden = !results.length;
      if (!results.length) { hist.innerHTML = ""; return; }
      const dis = working ? " disabled" : "";
      const card = (i, src, title, tip) => `<button type="button" class="ib-ai-ver${i === cur ? " is-on" : ""}" data-pick="${i}"
          aria-pressed="${i === cur}" title="${esc(tip)}"${dis}>
          <span class="ib-ai-vimg">${src ? `<img src="${src}" alt="" />` : ""}</span><span class="ib-ai-vt"><b>${title}</b></span></button>`;
      hist.innerHTML = `<div class="ib-ai-vhead"><b>Versions</b><span class="muted">Tap one to look at it, change it more, or use it.</span></div>
        <div class="ib-ai-vlist">${card(-1, origSrc ? esc(origSrc) : "", "Original", "As it was photographed")}${results.map((x, i) =>
          card(i, x.src, `Version ${i + 1}`, x.steps.join(" · "))).join("")}</div>`;
    }
    function reviewHtml() {
      if (cur < 0) {
        return '<p class="ib-ai-small muted">You\'re looking at the original. Tap a version to use it, or describe a change below.</p>';
      }
      const r = results[cur];
      const v = `Version ${cur + 1}`;
      const dis = working ? " disabled" : "";
      const pct = r.changed == null ? null : Math.round(r.changed * 100);
      const note = !r.strict ? '<p class="ib-ai-small muted">This is the AI\'s whole picture.</p>'
        : pct == null ? ""
        : r.changed < 0.001 ? '<p class="ib-ai-small pm-warnline">The AI didn\'t change anything that could be found. Try asking more clearly, or <b>Try again</b>.</p>'
        : `<p class="ib-ai-small muted">The AI changed about ${pct < 1 ? "less than 1" : pct}% of the picture. Everything else is the original photo.</p>${
          r.changed > 0.45 ? '<p class="ib-ai-small pm-warnline">That\'s a lot of the picture: check the skin hasn\'t changed.</p>' : ""}`;
      return `<span class="ib-ai-q"><span class="ib-ai-sn">2</span>Happy with ${v}?</span>
        <p class="ib-ai-made">${r.parent >= 0 ? `Made from ${verName(r.parent)}: ` : ""}<em>“${esc(short(r.prompt))}”</em></p>
        ${note}
        <div class="ib-ai-use-row">
          <button type="button" class="ff-btn is-primary is-next" data-pc="use"${dis}>${CHECK}<span>Yes, use ${v}</span></button>
          ${r.saved ? "" : `<button type="button" class="ff-btn" data-pc="again"${dis}>↻ Try again</button>`}
          ${askOpen ? "" : `<button type="button" class="ff-btn" data-pc="more"${dis}>${PENCIL}<span>Change it more</span></button>`}
        </div>
        <ul class="ib-ai-checks">
          <li>Is the change what you asked for?</li>
          <li>Has the skin stayed exactly the same?</li>
          <li>Do the edges look natural when you zoom in?</li>
        </ul>`;
    }
    function drawUse() {
      const use = $('[data-role="use"]');
      use.hidden = !results.length;
      use.innerHTML = results.length ? reviewHtml() : "";
    }
    function drawAsk() {
      $('[data-role="ask"]').hidden = !askOpen;
      ta.readOnly = working;
      const go = $('[data-role="go"]');
      go.disabled = working || !img;
      go.innerHTML = working ? `${spin}<span>Working…</span>` : `${SPARK}<span>${results.length ? "Generate again" : "Generate"}</span>`;
      $('[data-pc="skip"]').hidden = results.length > 0;
      $('[data-role="asklabel"]').innerHTML = results.length ? `Describe the next change <small class="muted">(changes ${verName(cur)})</small>`
        : '<span class="ib-ai-sn">1</span>What should the AI change?';
      dlg.querySelectorAll("[data-sug]").forEach((x) => { x.disabled = working; });
      dlg.querySelectorAll("[data-keepchip]").forEach((x) => {
        const on = keeps.has(x.dataset.keepchip);
        x.disabled = working;
        x.classList.toggle("is-on", on);
        x.setAttribute("aria-pressed", String(on));
      });
    }
    function drawAi() { drawSteps(); drawNext(); drawRes(); drawHist(); drawUse(); drawAsk(); }

    const compose = (t) => {
      const also = KEEPS.filter(([k]) => keeps.has(k)).map(([, , rule]) => rule);
      return `${t}\n${also.length ? `Also: ${also.join(". ")}.\n` : ""}`
        + "This is a medical before-and-after photo: change only what is asked, and nothing else. Return the edited photo.";
    };
    async function run(prompt, parent) {
      if (working || !img) return;
      if (results.length >= MAX_VERSIONS) {
        errMsg = `Up to ${MAX_VERSIONS} versions at a time. Use one, or close and open the privacy copy again to start over.`;
        drawAi();
        return;
      }
      const from = parent >= 0 ? results[parent].canvas : origC;
      errMsg = "";
      answer = "";
      working = true;
      startThink();
      drawAi();
      try {
        const r = await bankAskAi({ prompt: compose(prompt), mime: "image/jpeg", data: forAi(from), name: "photo.jpg" });
        if (!dlg.isConnected) return;
        if (r && r.image) {
          const ai = await loadImg(`data:${r.image.mime};base64,${r.image.data}`);
          const made = strict ? keepChanged(from, ai, IW, IH) : { canvas: sizedCanvas(ai, IW, IH), changed: null };
          const steps = (parent >= 0 ? results[parent].steps : []).concat(prompt);
          results.push({ canvas: made.canvas, src: previewSrc(made.canvas), prompt, steps, parent, changed: made.changed, strict });
          cur = results.length - 1;
          askOpen = false;
          dirty = true;
        } else {
          answer = (r && r.text) || "The AI answered without making a new picture.";
        }
      } catch (err) {
        console.warn("Privacy copy AI failed:", err);
        errMsg = err && /^(FORBIDDEN|permission-denied)$/.test(String(err.code))
          ? "The AI isn't open to your login yet. Ask an Admin to give you Build forms access, or to open it to clinical staff."
          : err && err.code ? bankError(err) : (err && err.message) || "The AI couldn't do it. Try again.";
      } finally {
        working = false;
        stopThink();
        if (dlg.isConnected) drawAi();
      }
    }

    /* --- step 3: eyes, Before and After, logo --- */
    const lblPx = () => Math.max(10, labels.size * Math.min(W, H));
    function lblSize(k) {
      const px = lblPx();
      mctx.font = FONT(px);
      return { w: mctx.measureText(k === "b" ? labels.before : labels.after).width + px * 1.2, h: px * 1.7 };
    }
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
        cy: logo.y == null ? H - pad - h / 2 : logo.y * H, w, h, r: logo.r || 0,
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
    /* --- crop: one photo, or both halves of a before-and-after cropped the same way --- */
    // One photo's area in the photo as taken. dx, dy: where the second half starts.
    function cell() {
      if (layout === "side") return { cw: IW / 2, ch: IH, dx: IW / 2, dy: 0 };
      if (layout === "stacked") return { cw: IW, ch: IH / 2, dx: 0, dy: IH / 2 };
      return { cw: IW, ch: IH, dx: 0, dy: 0 };
    }
    function pieces() {
      const c = cell();
      const pw = Math.max(1, Math.round(crop.w * c.cw));
      const ph = Math.max(1, Math.round(crop.h * c.ch));
      return { c, pw, ph, gap: layout === "single" ? 0 : Math.max(2, Math.round(Math.max(pw, ph) * 0.006)) };
    }
    // The finished picture's size
    function sizeOut() {
      if (!crop) { W = IW; H = IH; return; }
      const { pw, ph, gap } = pieces();
      W = layout === "side" ? pw * 2 + gap : pw;
      H = layout === "stacked" ? ph * 2 + gap : ph;
    }
    // The photo as taken ⇄ the finished picture (after the crop, both halves). Eye covers are kept on the photo as taken.
    function outScale() {
      if (!crop) return 1;
      const { c, pw } = pieces();
      return pw / Math.max(1e-6, crop.w * c.cw);
    }
    function toOut(px, py) {
      if (!crop) return { x: px, y: py };
      const { c, pw, ph, gap } = pieces();
      const k = pw / Math.max(1e-6, crop.w * c.cw);
      const second = (layout === "side" && px >= c.dx) || (layout === "stacked" && py >= c.dy);
      const lx = px - (second ? c.dx : 0);
      const ly = py - (second ? c.dy : 0);
      return {
        x: (lx - crop.x * c.cw) * k + (second && layout === "side" ? pw + gap : 0),
        y: (ly - crop.y * c.ch) * k + (second && layout === "stacked" ? ph + gap : 0),
      };
    }
    function toPhoto(ox, oy) {
      if (!crop) return { x: ox, y: oy };
      const { c, pw, ph, gap } = pieces();
      const k = pw / Math.max(1e-6, crop.w * c.cw);
      const second = (layout === "side" && ox >= pw + gap / 2) || (layout === "stacked" && oy >= ph + gap / 2);
      const lx = ox - (second && layout === "side" ? pw + gap : 0);
      const ly = oy - (second && layout === "stacked" ? ph + gap : 0);
      return { x: lx / k + crop.x * c.cw + (second ? c.dx : 0), y: ly / k + crop.y * c.ch + (second ? c.dy : 0) };
    }
    // An eye cover where it shows on the finished picture, and back
    function boxRect(b) {
      const k = outScale();
      const o = toOut(b.x * IW, b.y * IH);
      return { cx: o.x, cy: o.y, w: b.w * IW * k, h: b.h * IW * k, r: b.r || 0 };
    }
    function setBox(b, g) {
      const k = outScale();
      const p0 = toPhoto(clamp(g.cx, 0, W), clamp(g.cy, 0, H));
      Object.assign(b, { x: p0.x / IW, y: p0.y / IH, w: g.w / k / IW, h: g.h / k / IW, r: g.r || 0 });
    }
    // The photo (or AI version) with the eyes covered, as taken
    function covered() {
      if (covC) return covC;
      const b0 = base();
      const c = document.createElement("canvas");
      c.width = IW;
      c.height = IH;
      const g = c.getContext("2d");
      g.drawImage(b0, 0, 0, IW, IH);
      if (eyesOn && boxes) boxes.forEach((b) => drawBox(g, b0, { ...b, k: kind }, IW, IH));
      covC = c;
      return c;
    }
    // The finished picture without Before, After and the logo: cropped, with a thin white line between the halves
    function out() {
      if (outC) return outC;
      const cv = covered();
      if (!crop) { outC = cv; return cv; }
      const { c, pw, ph, gap } = pieces();
      const o = document.createElement("canvas");
      o.width = W;
      o.height = H;
      const g = o.getContext("2d");
      g.fillStyle = "#fff";
      g.fillRect(0, 0, W, H);
      const sx = crop.x * c.cw;
      const sy = crop.y * c.ch;
      const sw = crop.w * c.cw;
      const sh = crop.h * c.ch;
      g.drawImage(cv, sx, sy, sw, sh, 0, 0, pw, ph);
      if (layout === "side") g.drawImage(cv, sx + c.dx, sy, sw, sh, pw + gap, 0, pw, ph);
      if (layout === "stacked") g.drawImage(cv, sx, sy + c.dy, sw, sh, 0, ph + gap, pw, ph);
      outC = o;
      return o;
    }
    // The crop box (and its copy on the other half): dark outside, corners to drag
    function cropRects() {
      const c = cell();
      const r = crop || { x: 0, y: 0, w: 1, h: 1 };
      const a = { x: r.x * c.cw, y: r.y * c.ch, w: r.w * c.cw, h: r.h * c.ch };
      return layout === "single" ? [a] : [a, { ...a, x: a.x + c.dx, y: a.y + c.dy }];
    }
    function drawCropBox() {
      const rs = cropRects();
      ctx.save();
      ctx.fillStyle = "rgba(15, 23, 42, .6)";
      ctx.beginPath();
      ctx.rect(0, 0, IW, IH);
      rs.forEach((r) => ctx.rect(r.x, r.y, r.w, r.h));
      ctx.fill("evenodd");
      rs.forEach((r) => {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 2 / s;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.save();
        ctx.globalAlpha = 0.45;
        ctx.lineWidth = 1 / s;
        ctx.beginPath();
        [1, 2].forEach((i) => {
          ctx.moveTo(r.x + (r.w * i) / 3, r.y); ctx.lineTo(r.x + (r.w * i) / 3, r.y + r.h);
          ctx.moveTo(r.x, r.y + (r.h * i) / 3); ctx.lineTo(r.x + r.w, r.y + (r.h * i) / 3);
        });
        ctx.stroke();
        ctx.restore();
        const hs = 14 / s;
        ctx.fillStyle = "#fff";
        [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]
          .forEach(([x, y]) => ctx.fillRect(x - hs / 2, y - hs / 2, hs, hs));
      });
      ctx.restore();
    }
    function cropDown(e, q) {
      const c = cell();
      const second = (layout === "side" && q.x >= c.dx) || (layout === "stacked" && q.y >= c.dy);
      const dx = second ? c.dx : 0;
      const dy = second ? c.dy : 0;
      const p = { x: q.x - dx, y: q.y - dy };
      const r = crop || { x: 0, y: 0, w: 1, h: 1 };
      const b = { x: r.x * c.cw, y: r.y * c.ch, w: r.w * c.cw, h: r.h * c.ch };
      const t = 18 / s;
      const corners = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]];
      const k = corners.findIndex(([x, y]) => Math.abs(p.x - x) <= t && Math.abs(p.y - y) <= t);
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      if (k >= 0) {
        const [ax, ay] = corners[3 - k];   // the opposite corner stays put
        drag = { kind: "crop", mode: "size", id: e.pointerId, dx, dy, ax, ay };
      } else if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) {
        drag = { kind: "crop", mode: "move", id: e.pointerId, dx, dy, ox: p.x - b.x, oy: p.y - b.y, bw: b.w, bh: b.h };
      } else {
        drag = { kind: "crop", mode: "size", id: e.pointerId, dx, dy, ax: clamp(p.x, 0, c.cw), ay: clamp(p.y, 0, c.ch) };   // a new box
      }
    }
    function cropMove(e, q) {
      if (!drag || drag.kind !== "crop") { canvas.style.cursor = "crosshair"; return; }
      if (e.pointerId !== drag.id) return;
      const c = cell();
      const px = q.x - drag.dx;
      const py = q.y - drag.dy;
      let b;
      if (drag.mode === "move") {
        b = { x: clamp(px - drag.ox, 0, c.cw - drag.bw), y: clamp(py - drag.oy, 0, c.ch - drag.bh), w: drag.bw, h: drag.bh };
      } else {
        const x = clamp(px, 0, c.cw);
        const y = clamp(py, 0, c.ch);
        let w = Math.abs(x - drag.ax);
        let h = Math.abs(y - drag.ay);
        if (ratio) {   // keep the chosen shape, inside the photo
          if (w / Math.max(h, 1) > ratio) h = w / ratio; else w = h * ratio;
          const maxW = x >= drag.ax ? c.cw - drag.ax : drag.ax;
          const maxH = y >= drag.ay ? c.ch - drag.ay : drag.ay;
          const f = Math.min(1, maxW / Math.max(w, 1), maxH / Math.max(h, 1));
          w *= f;
          h *= f;
        }
        w = Math.min(c.cw, Math.max(w, 24 / s));
        h = Math.min(c.ch, Math.max(h, 24 / s));
        b = { x: clamp(x >= drag.ax ? drag.ax : drag.ax - w, 0, c.cw - w), y: clamp(y >= drag.ay ? drag.ay : drag.ay - h, 0, c.ch - h), w, h };
      }
      crop = { x: b.x / c.cw, y: b.y / c.ch, w: Math.min(1, b.w / c.cw), h: Math.min(1, b.h / c.ch) };
      dirty = true;
      redraw();
    }
    // A shape: the biggest box of that shape around the same middle, about the same size as now
    function setShape(k) {
      const c = cell();
      shape = k;
      ratio = { free: null, photo: c.cw / c.ch, square: 1, portrait: 4 / 5, landscape: 4 / 3 }[k] || null;
      if (ratio) {
        const r = crop || { x: 0, y: 0, w: 1, h: 1 };
        const w0 = Math.min(c.cw, c.ch * ratio);
        const h0 = w0 / ratio;
        const f = clamp(Math.sqrt((r.w * c.cw * r.h * c.ch) / (w0 * h0)), 0.2, 1);
        const w = w0 * f;
        const h = h0 * f;
        const x = clamp((r.x + r.w / 2) * c.cw - w / 2, 0, c.cw - w);
        const y = clamp((r.y + r.h / 2) * c.ch - h / 2, 0, c.ch - h);
        crop = { x: x / c.cw, y: y / c.ch, w: w / c.cw, h: h / c.ch };
        dirty = true;
      }
      drawSide();
      redraw();
    }
    function startCrop() {
      cropWas = crop ? { ...crop } : null;
      if (!crop) crop = { x: 0.05, y: 0.05, w: 0.9, h: 0.9 };
      cropping = true;
      drag = null;
      sel = null;
      drawSide();
      drawNext();
      syncSave();
      requestAnimationFrame(fit);
    }
    function endCrop(keep) {
      if (!keep) crop = cropWas;
      else if (crop && crop.w > 0.995 && crop.h > 0.995) crop = null;
      if (keep && JSON.stringify(crop) !== JSON.stringify(cropWas)) { labels.a = null; labels.b = null; dirty = true; }
      cropping = false;
      drag = null;
      outC = null;
      sizeOut();
      drawFin();
      requestAnimationFrame(fit);
    }

    // Everything that goes into the privacy copy
    function paint(g) {
      if (cropping) { g.drawImage(covered(), 0, 0, IW, IH); return; }   // the crop box is drawn over it
      g.drawImage(out(), 0, 0, W, H);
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
        g.translate(r.cx, r.cy);
        g.rotate(r.r);
        g.drawImage(logoSrc(), -r.w / 2, -r.h / 2, r.w, r.h);
        g.restore();
      }
    }
    // The selected cover or logo, where it shows now (null if it's gone, e.g. the logo turned off)
    function selRect() {
      if (!sel) return null;
      if (sel.kind === "logo") return logo.on && logoImg ? logoRect() : null;
      return eyesOn && boxes && boxes[sel.i] ? boxRect(boxes[sel.i]) : null;
    }
    // A frame with handles round a selected cover (sides too) or the logo (corners only)
    function drawFrame(g, sides) {
      const hs = (coarse ? 14 : 10) / s;
      const top = -g.h / 2 - ROT_GAP / s;
      ctx.save();
      ctx.translate(g.cx, g.cy);
      ctx.rotate(g.r || 0);
      ctx.lineWidth = 2 / s;
      ctx.strokeStyle = "#38bdf8";
      ctx.setLineDash([6 / s, 4 / s]);
      ctx.strokeRect(-g.w / 2, -g.h / 2, g.w, g.h);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(0, -g.h / 2);
      ctx.lineTo(0, top);
      ctx.stroke();
      ctx.fillStyle = "#fff";
      HANDLES.slice(0, sides ? 8 : 4).forEach(([sx, sy]) => {
        ctx.fillRect((sx * g.w) / 2 - hs / 2, (sy * g.h) / 2 - hs / 2, hs, hs);
        ctx.strokeRect((sx * g.w) / 2 - hs / 2, (sy * g.h) / 2 - hs / 2, hs, hs);
      });
      ctx.beginPath();
      ctx.arc(0, top, hs * 0.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    function redraw() {
      if (!ctx || !img || phase !== "fin") return;
      ctx.clearRect(0, 0, cropping ? IW : W, cropping ? IH : H);
      paint(ctx);
      if (cropping) { drawCropBox(); return; }
      if (drag && drag.kind === "label") {
        const r = lblRect(drag.key);
        ctx.save();
        ctx.lineWidth = 2 / s;
        ctx.strokeStyle = "#38bdf8";
        ctx.setLineDash([6 / s, 4 / s]);
        ctx.strokeRect(r.cx - r.w / 2, r.cy - r.h / 2, r.w, r.h);
        ctx.restore();
      }
      const g = selRect();
      if (g) drawFrame(g, sel.kind === "box");
      else sel = null;
    }
    // While dragging: at most once a frame
    function soon() { if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; redraw(); }); }
    function fit() {
      if (!img || !canvas || phase !== "fin") return;
      const stage = $('[data-role="stage"]');
      if (!stage.clientWidth) return;
      const vw = cropping ? IW : W;   // while cropping, the whole photo shows
      const vh = cropping ? IH : H;
      s = Math.min(1, Math.max(200, stage.clientWidth - 16) / vw, Math.max(200, stage.clientHeight - 16) / vh);
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(vw * s * dpr);
      canvas.height = Math.round(vh * s * dpr);
      canvas.style.width = `${Math.round(vw * s)}px`;
      canvas.style.height = `${Math.round(vh * s)}px`;
      ctx.setTransform(s * dpr, 0, 0, s * dpr, 0, 0);
      redraw();
    }
    function sideHtml() {
      const chip = (attr, val, on, label) =>
        `<button type="button" class="pm-chip${on ? " is-on" : ""}" ${attr}="${val}" aria-pressed="${on}">${label}</button>`;
      const r = results[cur];
      const aiSum = `<div class="pm-sec"><p class="pm-h"><span class="pm-n">${SPARK}</span>AI changes</p>
        <p class="pm-tip">${r ? `${esc(r.steps.join(" · "))}${r.strict ? "" : " (the AI's whole picture)"}` : "None: the photo as it was taken."}
          <button type="button" class="pm-link" data-pc="back">Change</button></p></div>`;
      const eyes = `<div class="pm-sec"><p class="pm-h"><span class="pm-n">2</span>Cover the eyes</p>
        <label class="pm-sw"><input type="checkbox" data-sc="eyes"${eyesOn ? " checked" : ""} /><span>Cover the eyes</span></label>
        ${eyesOn ? `<div class="pm-row"><small>How</small>${chip("data-kind", "bar", kind === "bar", "Black bar")}${chip("data-kind", "pixel", kind === "pixel", "Pixelate")}
          <button type="button" class="pm-link" data-pc="refind"${eyesBusy ? " disabled" : ""}>Look again</button></div>
          <p class="pm-tip">${eyesBusy ? "Looking for eyes…" : esc(eyeMsg)}</p>
          <div class="pm-row"><button type="button" class="pm-chip" data-pc="addbox">+ Add cover</button>${
            sel && sel.kind === "box" ? '<button type="button" class="pm-chip" data-pc="delbox">Remove this cover</button>' : ""}</div>
          <p class="pm-tip">Tap a cover on the photo to change it: drag it to move it, a corner or side to resize it, the round handle to turn it.</p>` : ""}</div>`;
      const lays = `<div class="pm-row"><small>This photo is</small>${chip("data-lay", "single", layout === "single", "One photo")}${
        chip("data-lay", "side", layout === "side", "Side by side")}${chip("data-lay", "stacked", layout === "stacked", "One above the other")}</div>`;
      const lbl = lays + (layout === "single"
        ? '<p class="pm-tip">If this photo shows the before and after together, choose <b>Side by side</b> or <b>One above the other</b>.</p>'
        : `<label class="pm-sw"><input type="checkbox" data-sc="lblon"${labels.on ? " checked" : ""} /><span>Write Before and After on the photo</span></label>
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
            <p class="pm-tip">Drag Before or After on the photo to move it.${labels.a || labels.b
              ? ' <button type="button" class="pm-link" data-pc="lblhome">Put them back</button>' : ""}</p>
          </div>` : ""}`);
      const fromBank = logo.on && logo.src === "bank";
      const lg = `
        <div class="pm-row">${chip("data-lsrc", "none", !logo.on, "None")}${chip("data-lsrc", "clinic", logo.on && logo.src === "clinic", "Clinic logo")}
          <button type="button" class="pm-chip${fromBank ? " is-on" : ""}" data-pc="pick" title="Choose a logo from the Image Bank">${
            fromBank && logo.name ? esc(logo.name) : "From Image Bank…"}</button></div>
        ${logo.on ? `<div class="pm-opts">
          ${logoErr ? `<p class="pm-note is-bad">${esc(logoErr)}</p>` : !logoImg ? '<p class="pm-note">Loading the logo…</p>' : ""}
          <label class="pm-row"><small>Size</small><input type="range" data-pr="logosize" min="0.05" max="0.6" step="0.01" value="${logo.size}" /></label>
          <label class="pm-row"><small>Strength</small><input type="range" data-pr="logoop" min="0.2" max="1" step="0.05" value="${logo.opacity}" /></label>
          <label class="pm-sw"><input type="checkbox" data-sc="white"${logo.white ? " checked" : ""} /><span>Make it white (for dark photos)</span></label>
          <p class="pm-tip">Tap the logo on the photo, then drag it to move it, a corner to resize it, or the round handle to turn it.${
            logo.x != null || logo.r ? ' <button type="button" class="pm-link" data-pc="logohome">Back to the corner</button>' : ""}</p>
        </div>` : ""}`;
      const SHAPES = [["free", "Free"], ["photo", "As taken"], ["square", "Square"], ["portrait", "Portrait 4:5"], ["landscape", "Landscape 4:3"]];
      const two = layout !== "single";
      const cr = cropping
        ? `<div class="pm-sec is-crop"><p class="pm-h"><span class="pm-n">1</span>Crop</p>
          <div class="pm-row pm-wrap"><small>Shape</small>${SHAPES.map(([k, l]) => chip("data-shape", k, shape === k, l)).join("")}</div>
          <p class="pm-tip">${two ? "Crop the Before half: the After half is cropped the same way, so they stay matched. " : ""}Drag the box to move it,
            drag a corner to resize it, or drag across the photo to draw a new box.</p>
          <div class="pm-row"><button type="button" class="ff-btn is-primary" data-pc="cropdone">Done</button>
            <button type="button" class="lh-btn is-quiet" data-pc="cropcancel">Cancel</button></div></div>`
        : `<div class="pm-sec"><p class="pm-h"><span class="pm-n">1</span>Crop</p>
          <p class="pm-tip">${crop ? `Cropped to ${W} × ${H} px.`
            : `Trim the edges, e.g. to leave out a bracelet at the wrist or the room behind.${two ? " Both halves are cropped the same way." : ""}`}</p>
          <div class="pm-row"><button type="button" class="ff-btn" data-pc="crop">${crop ? "Change crop" : "Crop…"}</button>
            ${crop ? '<button type="button" class="lh-btn is-quiet" data-pc="cropoff">Remove crop</button>' : ""}</div></div>`;
      if (cropping) return aiSum + cr;
      return `${aiSum}${cr}${eyes}
        <div class="pm-sec"><p class="pm-h"><span class="pm-n">3</span>Before and After</p>${lbl}</div>
        <div class="pm-sec"><p class="pm-h"><span class="pm-n">4</span>Logo</p>${lg}</div>`;
    }
    const drawSide = () => { $('[data-role="side"]').innerHTML = sideHtml(); };
    function syncSave() {
      const something = cur >= 0 || crop || (eyesOn && boxes && boxes.length) || labelsOn() || (logo.on && logoImg);
      $('[data-pc="save"]').disabled = saving || cropping || !img || !something || (logo.on && !logoImg) || !okBox.checked;
    }
    function drawFin() { drawSteps(); drawNext(); drawSide(); redraw(); syncSave(); }

    let eyesFor = boxes ? -2 : null;   // the version the eye bars were found on (-2: saved with the copy)
    function goFinish() {
      phase = "fin";
      errMsg = "";
      fresh();      // the version may have changed
      sizeOut();
      $('[data-role="aibox"]').hidden = true;
      $('[data-role="finbox"]').hidden = false;
      drawFin();
      requestAnimationFrame(fit);
      // The AI's whole picture may be framed differently, so the eyes are looked for again on it
      const r = results[cur];
      if (eyesOn && (boxes === null || (r && !r.strict && eyesFor !== cur))) findEyes();
    }
    function goBack() {
      phase = "ai";
      errMsg = "";
      if (cropping) { cropping = false; crop = cropWas; drag = null; }
      $('[data-role="finbox"]').hidden = true;
      $('[data-role="aibox"]').hidden = false;
      drawAi();
    }

    async function findEyes() {
      if (!img || eyesBusy) return;
      eyesBusy = true;
      drawSide();
      try {
        const lm = await landmarker();
        const faces = (lm.detect(base()) || {}).faceLandmarks || [];
        if (!dlg.isConnected) return;
        boxes = faces.map((f) => eyeBar(f, IW, IH, kind));
        boxesEdited = false;
        if (sel && sel.kind === "box") sel = null;
        fresh();
        eyesFor = cur;
        eyeMsg = faces.length ? `${faces.length === 1 ? "1 face" : `${faces.length} faces`} found, eyes covered.`
          : "No face found in this photo, so there's nothing to cover.";
      } catch (err) {
        console.warn("Eye finder failed:", err);
        boxes = boxes || [];
        eyeMsg = "The eye finder couldn't load. Check the internet connection, then press Look again. You can also ask the AI to cover the eyes.";
      } finally {
        eyesBusy = false;
        if (dlg.isConnected) drawFin();
      }
    }
    // Look again: asks first when covers were changed by hand, as they're replaced
    async function refind() {
      if (boxesEdited && boxes && boxes.length && !(await confirmDialog({
        title: "Look for the eyes again?",
        message: "The covers you moved, resized, turned or added are replaced with new ones.",
        confirmLabel: "Look again", tone: "warning",
      }))) return;
      findEyes();
    }
    // + Add cover: a new bar in the middle of the (first) photo, selected so it can be moved straight away
    function addBox() {
      if (!boxes) boxes = [];
      if (boxes.length >= 40) { showToast("That's the most covers one photo can have (40)."); return; }
      const g = layout === "side" ? { cx: W * 0.25, cy: H * 0.4, w: W * 0.15 }
        : layout === "stacked" ? { cx: W / 2, cy: H * 0.2, w: W * 0.3 } : { cx: W / 2, cy: H * 0.4, w: W * 0.3 };
      g.h = g.w * 0.3;
      g.r = 0;
      const b = { x: 0, y: 0, w: 0, h: 0, r: 0, k: kind, a: true };
      setBox(b, g);
      boxes.push(b);
      sel = { kind: "box", i: boxes.length - 1 };
      boxesEdited = true;
      fresh();
      changed();
    }
    function removeBox() {
      if (!sel || sel.kind !== "box" || !boxes || !boxes[sel.i]) return;
      boxes.splice(sel.i, 1);
      sel = null;
      boxesEdited = true;
      fresh();
      changed();
    }

    async function loadLogo() {
      const t = ++logoTok;
      logoImg = null;
      logoWhite = null;
      logoErr = "";
      if (phase === "fin") drawFin();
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
      if (phase === "fin") drawFin();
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

    /* --- on the photo: drag Before and After; select, move, resize and turn the eye covers and the logo --- */
    const at = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s }; };
    // A handle of shape g under the pointer: { type: "rot" } or { type: "size", sx, sy }
    function handleAt(g, q, sides) {
      const t = (coarse ? 22 : 12) / s;
      const l = local(g, q);
      if (Math.hypot(l.x, l.y + g.h / 2 + ROT_GAP / s) <= t) return { type: "rot" };
      for (const [sx, sy] of HANDLES.slice(0, sides ? 8 : 4)) {
        if (Math.abs(l.x - (sx * g.w) / 2) <= t && Math.abs(l.y - (sy * g.h) / 2) <= t) return { type: "size", sx, sy };
      }
      return null;
    }
    // What's under the pointer: the selected item's handles first, then the logo, Before and After, the covers
    function pickAt(q) {
      const sg = selRect();
      if (sg) {
        const h = handleAt(sg, q, sel.kind === "box");
        if (h) return { ...sel, ...h, g: sg };
      }
      if (logo.on && logoImg) { const r = logoRect(); if (inside(r, q)) return { kind: "logo", type: "move", g: r }; }
      if (labelsOn()) {
        for (const k of ["a", "b"]) {
          const r = { ...lblRect(k), r: 0 };
          if (inside(r, q)) return { kind: "label", key: k, type: "move", g: r };
        }
      }
      if (eyesOn && boxes) {
        for (let i = boxes.length - 1; i >= 0; i--) {
          const r = boxRect(boxes[i]);
          if (inside(r, q)) return { kind: "box", i, type: "move", g: r };
        }
      }
      return null;
    }
    // The resize cursor that points the way the handle pulls
    function sizeCursor(h) {
      const a = (((Math.atan2(h.sy, h.sx) + (h.g.r || 0)) * 180) / Math.PI + 360) % 180;
      return a < 22.5 || a >= 157.5 ? "ew-resize" : a < 67.5 ? "nwse-resize" : a < 112.5 ? "ns-resize" : "nesw-resize";
    }
    function down(e) {
      if (saving || !img || e.button > 0) return;
      coarse = e.pointerType === "touch";
      const q = at(e);
      if (cropping) { cropDown(e, q); return; }
      const hit = pickAt(q);
      const was = JSON.stringify(sel);
      sel = !hit || hit.kind === "label" ? null : hit.kind === "box" ? { kind: "box", i: hit.i } : { kind: "logo" };
      if (JSON.stringify(sel) !== was) drawSide();
      if (!hit) { redraw(); return; }
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      canvas.focus({ preventScroll: true });   // so the arrow keys move it
      drag = { kind: hit.kind, key: hit.key, i: hit.i, type: hit.type, sx: hit.sx, sy: hit.sy, id: e.pointerId,
        g: { ...hit.g }, ox: q.x - hit.g.cx, oy: q.y - hit.g.cy };
      redraw();
    }
    function move(e) {
      if (!img) return;
      const q = at(e);
      if (cropping) { cropMove(e, q); return; }
      if (!drag) {
        const hit = pickAt(q);
        canvas.style.cursor = !hit ? "default" : hit.type === "rot" ? "grab" : hit.type === "size" ? sizeCursor(hit) : "move";
        return;
      }
      if (e.pointerId !== drag.id) return;
      const g0 = drag.g;
      const g = { ...g0 };
      if (drag.type === "move") {
        const hw = drag.kind === "label" ? g0.w / 2 : 0;   // Before and After stay fully on the photo
        const hh = drag.kind === "label" ? g0.h / 2 : 0;
        g.cx = clamp(q.x - drag.ox, hw, W - hw);
        g.cy = clamp(q.y - drag.oy, hh, H - hh);
      } else if (drag.type === "rot") {
        let r = Math.atan2(q.y - g0.cy, q.x - g0.cx) + Math.PI / 2;
        r = Math.atan2(Math.sin(r), Math.cos(r));                     // between -180° and 180°
        const level = Math.round(r / (Math.PI / 2)) * (Math.PI / 2);
        if (Math.abs(r - level) < 0.06) r = level;                    // straight, within about 3°
        if (e.shiftKey) r = Math.round(r / (Math.PI / 12)) * (Math.PI / 12);   // Shift: 15° steps
        g.r = r;
      } else {
        // The opposite corner (or side) stays where it is
        const { sx, sy } = drag;
        const a0 = world(g0, (-sx * g0.w) / 2, (-sy * g0.h) / 2);
        const fr = { ...g0, cx: a0.x, cy: a0.y };
        const l = local(fr, q);
        const min = 16 / s;
        let w = sx ? Math.max(min, sx * l.x) : g0.w;
        let h = sy ? Math.max(min, sy * l.y) : g0.h;
        if (drag.kind === "logo") {   // the logo keeps its shape
          const ar = g0.h / Math.max(1e-6, g0.w);
          w = Math.max(min, sx * l.x, (sy * l.y) / ar);
          h = w * ar;
        }
        const c = world(fr, (sx * w) / 2, (sy * h) / 2);
        Object.assign(g, { w, h, cx: c.x, cy: c.y });
      }
      if (drag.kind === "label") labels[drag.key] = { x: g.cx / W, y: g.cy / H };
      else if (drag.kind === "logo") {
        logo.x = clamp(g.cx, 0, W) / W;
        logo.y = clamp(g.cy, 0, H) / H;
        logo.size = clamp(g.w / W, 0.05, 0.6);
        logo.r = g.r || 0;
      } else if (boxes && boxes[drag.i]) {
        setBox(boxes[drag.i], g);
        boxesEdited = true;
        fresh();
      }
      dirty = true;
      soon();
    }
    function up(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const wasCrop = drag.kind === "crop";
      drag = null;
      drawSide();   // e.g. the logo's Size slider follows a resize
      if (!wasCrop) redraw();
      syncSave();
    }


    /* --- saving --- */
    async function save() {
      if ($('[data-pc="save"]').disabled) return;
      saving = true;
      syncSave();
      drawNext();
      try {
        const c = document.createElement("canvas");
        c.width = W;
        c.height = H;
        paint(c.getContext("2d"));
        const blob = await toBlob(c, "image/jpeg", 0.9);
        const t = Math.min(1, 600 / Math.max(W, H));
        const tc = sizedCanvas(c, W * t, H * t);
        let thumb = await toBlob(tc, "image/webp", 0.82);
        if (!thumb || thumb.type !== "image/webp") thumb = await toBlob(tc, "image/jpeg", 0.85);
        if (!blob || !thumb) throw new Error("The privacy copy couldn't be made. Try again.");
        const r = results[cur];
        const aiBase = r && !r.saved ? await toBlob(r.canvas, "image/jpeg", 0.92) : null;
        const mask = {
          boxes: eyesOn && boxes ? boxes.map((b) => tidy({ ...b, k: kind })) : [],
          eyes: eyesOn,
          kind,
          crop: crop ? { x: +crop.x.toFixed(4), y: +crop.y.toFixed(4), w: +crop.w.toFixed(4), h: +crop.h.toFixed(4) } : null,
          labels: {
            on: labelsOn(), before: labels.before.trim().slice(0, 30), after: labels.after.trim().slice(0, 30),
            size: +labels.size.toFixed(3), look: labels.look, place: labels.place, b: pos(labels.b), a: pos(labels.a),
          },
          logo: {
            on: !!(logo.on && logoImg), src: logo.src, id: logo.src === "bank" ? logo.id : "", name: logo.src === "bank" ? logo.name : "",
            size: +logo.size.toFixed(3), opacity: +logo.opacity.toFixed(2), white: logo.white,
            x: logo.x == null ? null : +logo.x.toFixed(4), y: logo.y == null ? null : +logo.y.toFixed(4),
            r: +(logo.r || 0).toFixed(4),
          },
          ai: r ? {
            what: r.steps.join("; ").slice(0, 300), steps: r.steps.slice(-10).map((x) => String(x).slice(0, 300)),
            strict: r.strict, base: r.saved || "", at: new Date().toISOString(),
          } : null,
        };
        await photoSaveMask(p, { mask, blob, thumb, layout: layout !== startLayout ? layout : "", aiBase });
        try {
          localStorage.setItem(STYLE_KEY, JSON.stringify({
            labels: { on: labels.on, size: mask.labels.size, look: labels.look, place: labels.place },
            logo: { ...mask.logo, on: logo.on },
          }));
        } catch { /* not essential */ }
        done = true;
        showToast("Privacy copy saved. The original is kept as it was.");
        dlg.close();
      } catch (err) {
        console.error("Privacy copy failed:", err);
        saving = false;
        errMsg = photoError(err);
        drawNext();
        syncSave();
      }
    }
    async function removeCopy() {
      if (saving) return;
      const ok = await confirmDialog({
        title: "Remove the privacy copy?",
        message: "The photo goes back to showing as taken. The original was never changed.",
        confirmLabel: "Remove privacy copy", tone: "warning",
      });
      if (!ok) return;
      saving = true;
      try {
        await photoClearMask(p);
        done = true;
        showToast("Privacy copy removed");
        dlg.close();
      } catch (err) {
        saving = false;
        errMsg = photoError(err);
        drawNext();
      }
    }
    async function leave() {
      if (working || saving) return;
      if ((dirty || results.some((x) => !x.saved)) && !(await confirmDialog({
        title: "Close without saving?", message: "The AI's pictures and your changes haven't been saved.",
        confirmLabel: "Close without saving", tone: "warning",
      }))) return;
      dlg.close();
    }

    /* --- events --- */
    const changed = (side = true) => { dirty = true; if (side) drawSide(); redraw(); syncSave(); };
    dlg.addEventListener("click", (e) => {
      const t = e.target;
      // Steps 1 and 2
      const sug = t.closest("[data-sug]");
      if (sug) {
        if (sug.disabled) return;
        const was = ta.value.trim();
        ta.value = was ? `${was.replace(/[.,;]$/, "")}, ${sug.dataset.sug.toLowerCase()}` : sug.dataset.sug;
        ta.focus();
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
      const pk = t.closest("[data-pick]");
      if (pk) {
        if (pk.disabled) return;
        cur = Number(pk.dataset.pick);
        answer = "";
        errMsg = "";
        if (cur < 0) askOpen = true;
        drawAi();
        return;
      }
      // Step 3
      const kd = t.closest("[data-kind]");
      if (kd) { kind = kd.dataset.kind; fresh(); changed(); return; }
      const shp = t.closest("[data-shape]");
      if (shp) { setShape(shp.dataset.shape); return; }
      const ly = t.closest("[data-lay]");
      if (ly) {
        layout = ly.dataset.lay;
        labels.a = null;
        labels.b = null;
        if (layout !== "single") labels.on = true;
        outC = null;   // a crop follows the halves
        sizeOut();
        changed();
        requestAnimationFrame(fit);
        return;
      }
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
      const b = t.closest("[data-pc]");
      if (!b || b.disabled) return;
      const a = b.dataset.pc;
      if (a === "close") leave();
      else if (a === "skip") { cur = -1; goFinish(); }
      else if (a === "use") goFinish();
      else if (a === "back") goBack();
      else if (a === "again" && results[cur]) { const r = results[cur]; run(r.prompt, r.parent); }
      else if (a === "more") { askOpen = true; drawAi(); ta.focus(); }
      else if (a === "refind") refind();
      else if (a === "addbox") addBox();
      else if (a === "delbox") removeBox();
      else if (a === "crop") startCrop();
      else if (a === "cropdone") endCrop(true);
      else if (a === "cropcancel") endCrop(false);
      else if (a === "cropoff") {
        crop = null;
        outC = null;
        labels.a = null;
        labels.b = null;
        dirty = true;
        sizeOut();
        drawFin();
        requestAnimationFrame(fit);
      }
      else if (a === "pick") pickLogo();
      else if (a === "afttime") { labels.after = aft; changed(); }
      else if (a === "lblhome") { labels.a = null; labels.b = null; changed(); }
      else if (a === "logohome") { logo.x = null; logo.y = null; logo.r = 0; changed(); }
      else if (a === "save") save();
      else if (a === "remove") removeCopy();
    });
    $('[data-role="ask"]').addEventListener("submit", (e) => {
      e.preventDefault();
      if (working) return;
      const prompt = ta.value.trim();
      if (prompt.length < 3) { errMsg = "Type what the AI should change first."; drawAi(); ta.focus(); return; }
      run(prompt, cur);
    });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('[data-role="go"]').click(); }
    });
    ta.addEventListener("input", () => { if (errMsg) { errMsg = ""; drawNext(); } });
    dlg.addEventListener("change", (e) => {
      const d = e.target.dataset || {};
      if (d.role === "strict") { strict = e.target.checked; return; }
      if (d.role === "ok") { syncSave(); return; }
      if (d.sc === "eyes") { eyesOn = e.target.checked; fresh(); changed(); if (eyesOn && boxes === null) findEyes(); }
      else if (d.sc === "lblon") { labels.on = e.target.checked; changed(); }
      else if (d.sc === "white") { logo.white = e.target.checked; logoWhite = null; changed(false); }
    });
    dlg.addEventListener("input", (e) => {
      const d = e.target.dataset || {};
      if (d.pt) { labels[d.pt] = e.target.value; changed(false); return; }
      if (d.pr === "lblsize") labels.size = num(e.target.value, 0.05, 0.02, 0.12);
      else if (d.pr === "logosize") logo.size = num(e.target.value, 0.18, 0.05, 0.6);
      else if (d.pr === "logoop") logo.opacity = num(e.target.value, 0.85, 0.2, 1);
      else return;
      changed(false);
    });
    // The selected cover or logo: arrows nudge it (Shift: further), Delete removes a cover, Esc lets go of it
    dlg.addEventListener("keydown", (e) => {
      if (phase !== "fin" || cropping || !sel || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      const g = selRect();
      if (!g) return;
      if (e.key === "Escape") { e.preventDefault(); sel = null; drawSide(); redraw(); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && sel.kind === "box") { e.preventDefault(); removeBox(); return; }
      const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!d) return;
      e.preventDefault();
      const step = (e.shiftKey ? 10 : 1) / s;
      const n = { ...g, cx: clamp(g.cx + d[0] * step, 0, W), cy: clamp(g.cy + d[1] * step, 0, H) };
      if (sel.kind === "logo") { logo.x = n.cx / W; logo.y = n.cy / H; }
      else { setBox(boxes[sel.i], n); boxesEdited = true; fresh(); }
      dirty = true;
      soon();
    });
    dlg.addEventListener("cancel", (e) => { e.preventDefault(); leave(); });
    const onResize = () => fit();
    window.addEventListener("resize", onResize);
    dlg.addEventListener("close", () => { stopThink(); window.removeEventListener("resize", onResize); dlg.remove(); resolve(done); });

    document.body.appendChild(dlg);
    drawAi();
    dlg.showModal();
    ta.focus();
    photoFull(p)
      .then(async (src) => {
        const im = await loadImg(src);
        if (!dlg.isConnected) return;
        img = im;
        IW = im.naturalWidth || 1;
        IH = im.naturalHeight || 1;
        W = IW;
        H = IH;
        origC = sizedCanvas(im, IW, IH);
        origSrc = src;
        $('[data-role="orig"]').innerHTML = `<img src="${esc(src)}" alt="The photo as it was taken" />`;
        const stage = $('[data-role="stage"]');
        stage.innerHTML = '<canvas class="pm-canvas"></canvas>';
        canvas = stage.querySelector("canvas");
        canvas.tabIndex = 0;   // so the arrow keys can move a selected cover or the logo
        canvas.setAttribute("aria-label", "The privacy copy. Tap an eye cover or the logo to move, resize or turn it.");
        ctx = canvas.getContext("2d");
        canvas.addEventListener("pointerdown", down);
        canvas.addEventListener("pointermove", move);
        canvas.addEventListener("pointerup", up);
        canvas.addEventListener("pointercancel", up);
        if (logo.on) loadLogo();
        // A saved AI version: ready to use again without asking the AI
        if (md.ai && md.ai.base) {
          try {
            const aiIm = await loadImg(await photoFile(md.ai.base));
            if (!dlg.isConnected) return;
            const c = sizedCanvas(aiIm, IW, IH);
            const steps = Array.isArray(md.ai.steps) && md.ai.steps.length ? md.ai.steps : [md.ai.what || "AI changes"];
            results.push({ canvas: c, src: previewSrc(c), prompt: steps[steps.length - 1], steps, parent: -1,
              changed: null, strict: md.ai.strict !== false, saved: md.ai.base });
            cur = 0;
            askOpen = false;
          } catch (err) {
            console.warn("The saved AI version couldn't be opened:", err);
            errMsg = "The saved AI version couldn't be opened. Ask the AI again, or continue with the original.";
          }
        }
        if (had) goFinish(); else drawAi();
      })
      .catch((err) => {
        if (!dlg.isConnected) return;
        errMsg = photoError(err);
        $('[data-role="orig"]').innerHTML = `<p class="ib-empty is-error">${esc(errMsg)}</p>`;
        drawAi();
      });
  });
}
// ScanSnap → Upload scans: older scans, for example from 2025, uploaded from a computer and read and filed by the same
// AI as ScanSnap scans (ScanUpload.gs). Before anything is sent, each file's fingerprint (MD5, the one Google Drive keeps
// for every file) is checked against every scan already in Drive. Identical files are listed with what happened to them,
// and skipped unless you choose otherwise. Files go up exactly as they are (never shrunk), so the fingerprint stays the same.
import { callApi } from "./appointments.js";
import { escapeHtml as esc, showToast } from "./utils.js";
import { confirmDialog } from "./dialog.js";

const api = (op, body = {}) => callApi({ action: "scanInbox", op, ...body });
const MAX = 25 * 1024 * 1024;
const OK_MIME = /^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/i;
const EXT_MIME = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif" };
const mimeOf = (f) => (OK_MIME.test(f.type || "") ? f.type.toLowerCase() : EXT_MIME[String(f.name).split(".").pop().toLowerCase()] || "");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const sizeText = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const dayText = (ms) => (ms ? new Date(ms).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : "");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
const CHOICE = { skip: "Skip it", adopt: "Read the copy already in Drive", upload: "Upload a copy anyway" };
const toBase64 = (blob) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(",")[1] || "");
  r.onerror = () => rej(new Error("The file couldn't be read."));
  r.readAsDataURL(blob);
});

/* ---------- MD5: the fingerprint Google Drive keeps for every file ---------- */
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0);
function md5(bytes) {
  const n = bytes.length;
  const blocks = ((n + 8) >>> 6) + 1;
  const w = new Uint32Array(blocks * 16);
  for (let i = 0; i < n; i++) w[i >> 2] |= bytes[i] << ((i & 3) << 3);
  w[n >> 2] |= 0x80 << ((n & 3) << 3);
  w[blocks * 16 - 2] = (n * 8) >>> 0;
  w[blocks * 16 - 1] = Math.floor(n / 536870912);   // the length in bits: the high half
  let a0 = 0x67452301, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476;
  for (let o = 0; o < w.length; o += 16) {
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
      else { F = C ^ (B | ~D); g = (7 * i) & 15; }
      const sum = (A + F + K[i] + w[o + g]) | 0;
      const s = S[((i >> 4) << 2) | (i & 3)];
      A = D; D = C; C = B;
      B = (B + ((sum << s) | (sum >>> (32 - s)))) | 0;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  return [a0, b0, c0, d0].map((v) => [0, 8, 16, 24].map((k) => ((v >>> k) & 255).toString(16).padStart(2, "0")).join("")).join("");
}
// Checked once: if this browser gets it wrong, every file is still checked by Apps Script as it uploads
const MD5_OK = (() => {
  try {
    return md5(new Uint8Array(0)) === "d41d8cd98f00b204e9800998ecf8427e"
      && md5(new TextEncoder().encode("abc")) === "900150983cd24fb0d6963f7d28e17f72";
  } catch { return false; }
})();

export function openUploadScans({ onDone = () => {} } = {}) {
  injectCss();
  const items = [];   // { file, mime, key, state, md5, dup, choice, msg, force, retryAdopt }
  const st = { busy: false, checking: false, stop: false, note: "", tone: "" };
  const batch = Date.now().toString(36);
  let changed = false;
  let hashing = false;

  const dlg = document.createElement("dialog");
  dlg.className = "si si-dlg su";
  dlg.setAttribute("aria-label", "Upload scans");
  dlg.innerHTML = `<div class="si-dlg-h"><div><h3>Upload scans</h3>
      <p>Older scans, for example from 2025. They're read and filed the same way as ScanSnap scans.</p></div>
      <button type="button" class="si-icon" data-x aria-label="Close">${X}</button></div>
    <div class="su-b" data-role="body"></div>
    <div class="si-dlg-f su-f" data-role="foot"></div>`;
  document.body.appendChild(dlg);
  const bodyEl = dlg.querySelector('[data-role="body"]');
  const footEl = dlg.querySelector('[data-role="foot"]');

  const n = (s) => items.filter((x) => x.state === s).length;
  const toSend = () => items.filter((x) => x.state === "new" || x.state === "fail" || (x.state === "dup" && x.choice !== "skip"));
  const best = (d) => (d && d.state === "unsorted" ? "adopt" : "skip");

  function choiceHtml(it, i) {
    const opts = [["skip", it.dup.state === "unsorted" ? "Skip it" : "Skip it (recommended)"],
      ...(it.dup.state === "unsorted" ? [["adopt", "Read the copy already in Drive (recommended)"]] : []),
      ["upload", "Upload a copy anyway"]];
    return `<select class="su-sel" data-choice="${i}" aria-label="What to do with ${esc(it.file.name)}">${opts.map(([v, l]) =>
      `<option value="${v}"${it.choice === v ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  }
  function rowHtml(it) {
    const i = items.indexOf(it);
    const lock = st.busy || st.checking;
    const ic = { hashing: '<span class="si-spin"></span>', checking: '<span class="si-spin"></span>', up: '<span class="si-spin"></span>',
      new: "↑", dup: "=", same: "=", done: "✓", fail: "!", bad: "×" }[it.state] || "";
    const meta = [sizeText(it.file.size), it.file.lastModified && `saved ${dayText(it.file.lastModified)}`].filter(Boolean).join(" · ");
    const dup = it.dup && (it.state === "dup" || it.state === "fail") ? `<small class="su-dup">${esc(it.dup.text)} · <a href="${
      esc(it.dup.link)}" target="_blank" rel="noopener">Open it</a></small>` : "";
    const label = { hashing: "Checking…", checking: "Checking…", new: "New", up: "Uploading…", done: "Uploaded", fail: "Didn't upload",
      same: "Picked twice", bad: "Not added", dup: CHOICE[it.choice] || "" }[it.state] || "";
    const right = it.state === "dup" && !lock ? choiceHtml(it, i) : `<span class="su-state">${esc(label)}</span>`;
    const rm = !lock && ["new", "fail", "dup", "bad", "same"].includes(it.state)
      ? `<button type="button" class="si-icon su-x" data-rm="${i}" aria-label="Remove ${esc(it.file.name)}">${X}</button>` : "";
    return `<li class="su-row is-${it.state}"><span class="su-ic">${ic}</span>
      <span class="su-main"><strong>${esc(it.file.name)}</strong><small>${esc(meta)}</small>${dup}${it.msg ? `<small class="su-msg">${esc(it.msg)}</small>` : ""}</span>
      <span class="su-r">${right}${rm}</span></li>`;
  }

  function render() {
    const keep = bodyEl.scrollTop;
    const lock = st.busy || st.checking;
    const sec = (title, list, hint = "", extra = "") => (list.length ? `<section class="su-sec"><h4>${title}<span>${list.length}</span></h4>
      ${hint ? `<p>${hint}</p>` : ""}${extra}<ul class="su-list">${list.map(rowHtml).join("")}</ul></section>` : "");
    const dups = items.filter((x) => x.state === "dup");
    bodyEl.innerHTML = `
      ${lock ? "" : `<label class="su-drop">
        <input type="file" multiple hidden data-role="pick" accept=".pdf,.jpg,.jpeg,.png,.heic,application/pdf,image/*">
        <strong>Drop scans here, or tap to choose</strong>
        <span>PDFs or photos, up to 25 MB each. As many as you like.</span>
        <span class="su-picks"><button type="button" class="si-ghost" data-su="folder">Choose a whole folder</button></span>
      </label>`}
      <input type="file" hidden data-role="folder" webkitdirectory multiple>
      ${st.note ? `<div class="su-note ${st.tone}">${lock ? '<span class="si-spin"></span>' : ""}<span>${esc(st.note)}</span></div>` : ""}
      ${sec("Already in Google Drive", dups, "Exactly the same file is already there. Choose what to do with each one.",
        dups.length > 1 && !lock ? `<div class="su-bulk">For all of these:
          <button type="button" class="si-link" data-all="skip">Skip</button>
          <button type="button" class="si-link" data-all="best">Use the recommended choice</button></div>` : "")}
      ${sec("To upload", items.filter((x) => ["hashing", "checking", "new", "up", "fail"].includes(x.state)))}
      ${sec("Uploaded", items.filter((x) => x.state === "done"))}
      ${sec("Picked twice", items.filter((x) => x.state === "same"), "The same file was chosen more than once, so it's only uploaded once.")}
      ${sec("Not added", items.filter((x) => x.state === "bad"))}`;
    bodyEl.scrollTop = keep;
    const count = toSend().length;
    footEl.innerHTML = `<span class="su-foot-t">Read in the background, about 6 a minute, after the day's ScanSnap scans. Treatment records go to
        Paper records as usual. Billing sheets more than 14 days old don't make follow-ups.</span>
      <button type="button" class="si-ghost" data-x>${n("done") && !st.busy ? "Done" : "Cancel"}</button>
      ${st.busy ? '<button type="button" class="si-ghost" data-su="stop">Stop</button>'
        : `<button type="button" class="si-primary sm" data-su="go" ${lock || !count ? "disabled" : ""}>${
          lock ? "Checking…" : count ? `Upload ${plural(count, "scan")}` : "Upload"}</button>`}`;
  }
  let rT = 0;
  const renderSoon = () => { if (!rT) rT = requestAnimationFrame(() => { rT = 0; if (dlg.isConnected) render(); }); };

  function add(list, fromFolder = false) {
    let other = 0;
    [...list].forEach((file) => {
      if (/^\./.test(file.name) || /^(thumbs\.db|desktop\.ini)$/i.test(file.name)) return;
      const mime = mimeOf(file);
      if (!mime && fromFolder) { other++; return; }
      const key = `${file.name}|${file.size}|${file.lastModified}`;
      if (items.some((x) => x.key === key)) return;
      const it = { file, mime, key, state: "hashing", md5: "", dup: null, choice: "skip", msg: "", force: false, retryAdopt: false };
      if (!mime) Object.assign(it, { state: "bad", msg: "Not a PDF or photo" });
      else if (!file.size) Object.assign(it, { state: "bad", msg: "The file is empty" });
      else if (file.size > MAX) Object.assign(it, { state: "bad", msg: "Over 25 MB" });
      items.push(it);
    });
    if (other) { st.note = `${plural(other, "other file")} in the folder ${other === 1 ? "isn't a" : "aren't"} PDF or photo, so ${other === 1 ? "it was" : "they were"} left out.`; st.tone = ""; }
    render();
    hashAll();
  }

  async function hashAll() {
    if (hashing) return;
    hashing = true;
    try {
      for (;;) {
        const it = items.find((x) => x.state === "hashing");
        if (!it || !dlg.isConnected) break;
        if (MD5_OK) {
          try { it.md5 = md5(new Uint8Array(await it.file.arrayBuffer())); }
          catch (err) { console.warn("Fingerprint not made:", it.file.name, err); it.md5 = ""; }
        }
        const twin = it.md5 && items.find((x) => x !== it && x.md5 === it.md5 && !["same", "bad"].includes(x.state));
        Object.assign(it, twin ? { state: "same", msg: `Same as ${twin.file.name}` } : { state: "checking" });
        renderSoon();
      }
    } finally { hashing = false; }
    check();
  }

  // First time only: Apps Script looks through every scan already in Drive
  async function getReady() {
    for (let i = 0; i < 60 && dlg.isConnected; i++) {
      const r = await api("uploadIndex");
      if (r && r.problem) throw new Error(r.problem);
      if (r && r.done) return;
      st.note = r && r.busy ? "Getting ready: someone else is already looking through Google Drive. Waiting…"
        : `Getting ready (first time only): looking through the scans already in Google Drive…${r && r.count ? ` ${r.count.toLocaleString()} so far` : ""}`;
      st.tone = "";
      render();
      if (r && r.busy) await wait(5000);
    }
    throw new Error("Getting ready took too long");
  }

  async function check() {
    const todo = items.filter((x) => x.state === "checking");
    if (!todo.length || st.checking) return;
    todo.filter((x) => !x.md5).forEach((x) => { x.state = "new"; });   // checked by Apps Script as it uploads
    const withMd5 = todo.filter((x) => x.md5);
    if (!withMd5.length) { render(); return; }
    st.checking = true;
    st.note = "Checking against the scans already in Google Drive…";
    st.tone = "";
    render();
    try {
      for (let i = 0; i < withMd5.length; i += 200) {
        const chunk = withMd5.slice(i, i + 200);
        const ask = () => api("uploadCheck", { files: chunk.map((x) => ({ md5: x.md5, size: x.file.size })) });
        let res = await ask();
        if (res && res.ready === false) { await getReady(); res = await ask(); }
        if (!res || res.problem || res.ready === false) throw new Error((res && res.problem) || "Not ready yet");
        const dups = res.dups || {};
        chunk.forEach((x) => {
          const d = dups[x.md5];
          Object.assign(x, d ? { state: "dup", dup: d, choice: best(d) } : { state: "new" });
        });
        render();
      }
      st.note = "";
    } catch (err) {
      console.error("Upload check failed:", err);
      withMd5.filter((x) => x.state === "checking").forEach((x) => { x.state = "new"; });
      const m = String((err && (err.code || err.message)) || "");
      st.note = /INVALID_PIN|BAD_REQUEST/.test(m)
        ? "The live Apps Script doesn't have Upload scans yet. An Admin needs to deploy a new version."
        : `Couldn't check against Google Drive (${m || "connection"}). Each scan is still checked as it uploads.`;
      st.tone = "is-warn";
    }
    st.checking = false;
    render();
    if (items.some((x) => x.state === "checking")) check();   // more were added meanwhile
  }

  async function one(it) {
    const adopt = (it.state === "dup" && it.choice === "adopt") || (it.state === "fail" && it.retryAdopt);
    const force = (it.state === "dup" && it.choice === "upload") || (it.state === "fail" && it.force);
    Object.assign(it, { state: "up", msg: "" });
    renderSoon();
    try {
      if (adopt) {
        const r = await api("adopt", { fileId: it.dup.fileId, batch });
        if (r && r.problem) throw new Error(r.problem);
        Object.assign(it, { state: "done", msg: "The copy already in Drive will be read" });
      } else {
        const data = await toBase64(it.file);
        const r = await api("upload", { name: it.file.name, mime: it.mime, data, md5: it.md5, force, batch,
          origAt: it.file.lastModified ? new Date(it.file.lastModified).toISOString() : "" });
        if (r && r.problem) throw new Error(r.problem);
        if (r && r.dup) { Object.assign(it, { state: "dup", dup: r.dup, choice: best(r.dup) }); renderSoon(); return "dup"; }
        if (!r || !r.id) throw new Error("It wasn't saved. Try again.");
        it.state = "done";
      }
      changed = true;
    } catch (err) {
      console.error("Scan not uploaded:", it.file.name, err);
      Object.assign(it, { state: "fail", msg: err.message || "Couldn't upload. Try again.", force, retryAdopt: adopt });
    }
    renderSoon();
    return it.state;
  }

  async function go() {
    const queue = toSend();
    if (!queue.length || st.busy || st.checking) return;
    Object.assign(st, { busy: true, stop: false, note: `Uploading ${plural(queue.length, "scan")}… Keep this window open until it's done.`, tone: "" });
    render();
    let next = 0, found = 0;
    const worker = async () => {
      while (!st.stop && next < queue.length && dlg.isConnected) { if ((await one(queue[next++])) === "dup") found++; }
    };
    await Promise.all([worker(), worker()]);
    st.busy = false;
    if (!dlg.isConnected) return;
    const done = n("done"), failed = n("fail");
    if (found || failed || st.stop) {
      st.note = [done && `${plural(done, "scan")} uploaded.`,
        found && `${plural(found, "more")} turned out to be in Google Drive already: choose what to do above.`,
        failed && `${failed} didn't upload: press Upload to try again.`, st.stop && "Stopped."].filter(Boolean).join(" ");
      st.tone = found || failed ? "is-warn" : "";
      render();
      return;
    }
    showToast(`${plural(done, "scan")} uploaded. They're being read now.`);
    close(true);
  }

  async function close(skipAsk = false) {
    if (st.busy && !skipAsk) {
      if (!(await confirmDialog({ title: "Stop uploading?", message: "Scans already uploaded stay, and are read. The rest aren't uploaded.",
        confirmLabel: "Stop", tone: "warning" }))) return;
      st.stop = true;
    }
    if (dlg.open) dlg.close();
    dlg.remove();
    if (changed) onDone();
  }

  dlg.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
  dlg.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.role === "pick") { add(t.files); return; }
    if (t.dataset.role === "folder") { add(t.files, true); return; }
    if (t.dataset.choice !== undefined) { const it = items[Number(t.dataset.choice)]; if (it) { it.choice = t.value; render(); } }
  });
  dlg.addEventListener("click", (e) => {
    const t = e.target;
    if (t.closest("[data-x]")) { close(); return; }
    const rm = t.closest("[data-rm]");
    if (rm) { items.splice(Number(rm.dataset.rm), 1); render(); return; }
    const all = t.closest("[data-all]");
    if (all) { items.filter((x) => x.state === "dup").forEach((x) => { x.choice = all.dataset.all === "skip" ? "skip" : best(x.dup); }); render(); return; }
    const b = t.closest("[data-su]");
    if (!b) return;
    if (b.dataset.su === "folder") { e.preventDefault(); bodyEl.querySelector('[data-role="folder"]').click(); }
    else if (b.dataset.su === "go") go();
    else if (b.dataset.su === "stop") { st.stop = true; b.disabled = true; showToast("Stopping once the ones going up now are done."); }
  });
  dlg.addEventListener("dragover", (e) => { const z = e.target.closest(".su-drop"); if (z) { e.preventDefault(); z.classList.add("is-over"); } });
  dlg.addEventListener("dragleave", (e) => { const z = e.target.closest(".su-drop"); if (z) z.classList.remove("is-over"); });
  dlg.addEventListener("drop", (e) => {
    const z = e.target.closest(".su-drop");
    if (!z) return;
    e.preventDefault();
    z.classList.remove("is-over");
    if (!st.busy && e.dataTransfer) add(e.dataTransfer.files);
  });

  render();
  dlg.showModal();
}

function injectCss() {
  if (document.getElementById("su-styles-1")) return;
  const s = document.createElement("style");
  s.id = "su-styles-1";
  s.textContent = `
.su{width:min(860px,calc(100vw - 24px));height:min(860px,calc(100vh - 24px))}
.su-b{flex:1;min-height:0;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px}
.su-drop{display:flex;flex-direction:column;align-items:center;gap:6px;padding:24px;border:2px dashed #cbd5e1;border-radius:16px;background:#f8fafc;text-align:center;cursor:pointer;color:var(--mut);font-size:13.5px}
.su-drop strong{color:var(--ink);font-size:15px}
.su-drop.is-over,.su-drop:hover{border-color:var(--t2);background:var(--tl)}
.su-picks{margin-top:4px}
.su-note{display:flex;gap:10px;align-items:center;padding:10px 12px;border-radius:12px;background:#f8fafc;font-size:13px;color:#334155}
.su-note.is-warn{background:var(--warnl);color:var(--warn)}
.su-sec h4{margin:0 0 6px;font-size:14px;color:var(--ink);display:flex;gap:8px;align-items:baseline}
.su-sec h4 span{font-size:12px;font-weight:700;color:var(--t);background:var(--tl);border-radius:999px;padding:1px 8px}
.su-sec p{margin:0 0 8px;font-size:12.5px;color:var(--mut)}
.su-bulk{display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-size:12.5px;color:var(--mut);margin-bottom:6px}
.su-list{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:#fff}
.su-row{display:grid;grid-template-columns:26px minmax(0,1fr) auto;gap:10px;align-items:center;padding:9px 12px;border-top:1px solid var(--line)}
.su-row:first-child{border-top:0}
.su-ic{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font-size:12px;font-weight:700;background:#f1f5f9;color:var(--mut)}
.su-ic .si-spin{width:14px;height:14px}
.su-row.is-dup .su-ic{background:var(--warnl);color:var(--warn)}
.su-row.is-done .su-ic{background:var(--okl);color:var(--ok)}
.su-row.is-fail .su-ic,.su-row.is-bad .su-ic{background:#fef2f2;color:#b91c1c}
.su-main{display:flex;flex-direction:column;gap:2px;min-width:0}
.su-main strong{font-size:13.5px;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.su-main small{font-size:12px;color:var(--mut)}
.su-main .su-dup{color:var(--warn)}
.su-main .su-msg{color:#b91c1c}
.su-row.is-done .su-msg{color:var(--ok)}
.su-main a{color:var(--t);font-weight:600}
.su-r{display:flex;align-items:center;gap:6px}
.su-state{font-size:12.5px;color:var(--mut);white-space:nowrap}
.su-sel{min-height:36px;padding:6px 10px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;font-family:inherit;font-size:13px;max-width:240px}
.su-x{width:30px;height:30px}
.su-x svg{width:14px;height:14px}
.su-f{align-items:center}
.su-foot-t{flex:1;font-size:12.5px;color:var(--mut);line-height:1.45}
@media (max-width:640px){.su-row{grid-template-columns:26px minmax(0,1fr)}.su-r{grid-column:2}.su-f{flex-wrap:wrap}.su-foot-t{flex-basis:100%}}`;
  document.head.appendChild(s);
}
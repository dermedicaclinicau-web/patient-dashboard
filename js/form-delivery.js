// Emailing a saved form as a PDF, sending it to the clinic printer,
// the send log, and the printer address setting.
// The PDF is made in the browser so it looks exactly like the preview.
import { callApi } from "./appointments.js";
import { getPatient, formatMedicare, formatMedicareExpiry } from "./patients.js";
import { getPrintSettings, savePrintSettings, getFormTemplate, getFormVersion, getLetterhead } from "./form-templates.js";
import { esc } from "./form-fields.js";
import { buildFormDocument, niceDate } from "./form-document.js";
import { showToast, formatDobLong } from "./utils.js";
import { bankImage } from "./image-bank-api.js";
import { DEFAULT_LETTERHEAD } from "./form-letterhead.js";
import { photoSrc, photoKey } from "./photo-field.js";
import { createRichEditor } from "./rich-editor.js";
import { richText } from "./rich-html.js";
import { emailShell, clinicDetails } from "./task-tokens.js";
import { getSubmission } from "./form-submissions.js";

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const PDF_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
const HTML2PDF_URL = "https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js";

/* ---------- Hand-over from the fill-in page ("Save & email" / "Save & print") ---------- */

let pending = null;
export function queueDelivery(submissionId, kind) { pending = { submissionId, kind }; }
export function takeDelivery(submissionId) {
  if (!pending || pending.submissionId !== submissionId) return null;
  const kind = pending.kind;
  pending = null;
  return kind;
}

/* ---------- Messages ---------- */

export function deliveryError(err) {
  switch (err && err.code) {
    case "UNAUTHORIZED": return "Your session has expired. Log out and back in, then try again.";
    case "NO_PRINTER": return "No printer is set up. Ask an admin to set up PrintNode, or add the printer's email address in Form Builder → Form settings.";
    case "PRINT_FAILED": return (err && err.detail) || "The printer couldn't be reached. Try again, or open the PDF and print it yourself.";
    case "FORBIDDEN": return "You don't have access to do this. Ask an admin to check your access in Staff.";
    case "BAD_EMAIL": return "Check the email address and try again.";
    case "RATE_LIMITED": return "You've sent a lot of emails in the last hour. Try again a little later.";
    case "QUOTA": return "The clinic's email limit for today has been reached. Try again tomorrow.";
    case "PDF_FAILED": return "Couldn't create the PDF. Try again.";
    case "NOT_FOUND": return "This saved form couldn't be found.";
    case "INVALID_PIN":
      return "The server hasn't been updated yet. In Apps Script, deploy a new version (Deploy → Manage deployments → Edit → New version).";
    case "SERVER_ERROR":
      return "The server hit an error while sending. Check Apps Script → Executions for details.";
    default:
      return err && err.message && !err.code
        ? err.message
        : `Couldn't send${err && err.code ? ` (${err.code})` : ""}. Check your connection and try again.`;
  }
}

function when(iso) {
  const d = new Date(iso);
  return isNaN(d) ? "" : d.toLocaleString("en-AU", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

export function deliveriesHtml(list) {
  if (!Array.isArray(list) || !list.length) return "";
  return `<ul class="ff-log">${list.slice().reverse().map((d) => `
    <li>${d.kind === "print"
      ? "Sent to the printer"
      : `Emailed to ${esc(d.to)}${d.cc ? ` (cc ${esc(d.cc)})` : ""}`} by ${esc(d.sentBy || "staff")}, ${esc(when(d.sentAt))}</li>`).join("")}
  </ul>`;
}

/* ---------- Making the PDF in the browser ---------- */

let libPromise = null;
function loadHtml2Pdf() {
  if (window.html2pdf) return Promise.resolve(window.html2pdf);
  if (!libPromise) {
    libPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = HTML2PDF_URL;
      s.async = true;
      s.onload = () => (window.html2pdf ? resolve(window.html2pdf) : reject(new Error("PDF tool didn't load")));
      s.onerror = () => { libPromise = null; reject(new Error("PDF tool didn't load")); };
      document.head.appendChild(s);
    });
  }
  return libPromise;
}

// True if a drawn page is (almost) all white
function isBlankCanvas(canvas) {
  try {
    if (!canvas || !canvas.width || !canvas.height) return true;
    const w = 300;
    const h = Math.min(6000, Math.max(1, Math.round(canvas.height * (w / canvas.width))));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    g.drawImage(canvas, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235) return false;
    }
    return true;
  } catch { return false; } // can't check (e.g. a tainted picture): assume it's fine
}

const waitForImages = (el) => Promise.all([...el.querySelectorAll("img")].map((img) => (img.complete
  ? null
  : new Promise((r) => { img.addEventListener("load", r, { once: true }); img.addEventListener("error", r, { once: true }); setTimeout(r, 5000); }))));

// opts (Skin Script): { margin: mm }. Forms use the defaults.
// The document is handed to the PDF maker as its own piece of HTML (the same way as the treatment plan's patient copy),
// so the portal page behind it can't change the layout or end up in the picture.
const A4_PX = 794;   // A4 width at 96 dpi
// "Fit on one A4 page": shrink evenly to fit one sheet, but never below this size
const FIT_MIN = 0.85;
const PAGE_MM = { w: 210, h: 297 };

async function renderPdf(doc, opts = {}) {
  const html2pdf = await loadHtml2Pdf();
  // Skin Script (has its own margin): the PDF is the full A4 width and the document draws its own side margins,
  // like the preview, so nothing can be pushed off the edge. The PDF tool only adds the top and bottom margins.
  const ownSides = Number(opts.margin) > 0 && Number(opts.width) > 0;
  const margin = Number(opts.margin) || 12;
  const settings = {
    margin: ownSides ? [margin, 0, margin, 0] : [margin, margin, margin, margin],
    filename: doc.fileName,
    image: { type: "jpeg", quality: 0.92 },
    html2canvas: { scale: 2, backgroundColor: "#ffffff", logging: false, scrollX: 0, scrollY: 0 },
    jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
    // A long Text block may split, but only between its paragraphs, list items and headings
    pagebreak: { mode: ["css", "legacy"], avoid: [".q", ".block:not(.is-long)", "tr", ".sig",
      ".block.is-long p", ".block.is-long li", ".block.is-long h1", ".block.is-long h2", ".block.is-long h3"] },
  };
  const body = `<style>${doc.css}</style><div class="${doc.docClass || "pdfdoc"}">${doc.inner}</div>`;
  // The PDF tool centres its page box on the screen, and the scrollbar can make that centring differ
  // between the screen and the copy it takes the picture from. Pinned to the left edge, both match.
  const pin = "<style>.html2pdf__container{left:0 !important;right:auto !important;margin:0 !important;}</style>";
  const source = ownSides
    ? `${pin}<div style="width:${A4_PX}px;margin:0;padding:0;background:#fff;">
        <div style="width:${Math.round(Number(opts.width))}px;margin:0 auto;">${body}</div></div>`
    : body;

  // Draws the document. Tries a second time if the picture comes out blank.
  const draw = async (set) => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const job = html2pdf().set(set).from(source, "string").toCanvas();
      const canvas = await job.get("canvas");
      if (!isBlankCanvas(canvas)) return { job, canvas };
      console.warn(`PDF "${doc.fileName}" came out blank (try ${attempt}, ${canvas && canvas.width}×${canvas && canvas.height})`);
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error("The PDF came out blank");
  };

  const sx = window.scrollX, sy = window.scrollY;
  try {
    if (document.fonts && document.fonts.ready) await document.fonts.ready.catch(() => {});
    window.scrollTo(0, 0); // the PDF tool can draw a blank page when the window is scrolled down

    if (doc.fit && !ownSides) {
      // Drawn as one long strip (no page breaks), then measured against one A4 page
      const { job, canvas } = await draw({ ...settings, pagebreak: { mode: [], avoid: [] } });
      const innerW = PAGE_MM.w - margin * 2;
      const innerH = PAGE_MM.h - margin * 2;
      const pagePx = canvas.width * (innerH / innerW);       // one page's height, in the picture's pixels
      const scale = Math.min(1, pagePx / canvas.height);
      if (scale >= FIT_MIN) {
        const pdf = await job.toPdf().get("pdf");
        // Swap whatever pages the PDF tool made for one clean page
        const made = pdf.internal.getNumberOfPages();
        pdf.addPage();
        for (let i = 0; i < made; i++) pdf.deletePage(1);
        pdf.setPage(1);
        const w = innerW * scale;
        const h = canvas.height * (innerW / canvas.width) * scale;
        pdf.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", margin + (innerW - w) / 2, margin, w, h);
        if (scale < 1) console.info(`"${doc.fileName}" shrunk to ${Math.round(scale * 100)}% to fit one page`);
        return pdf.output("blob");
      }
      console.info(`"${doc.fileName}" is too long for one page even at ${Math.round(FIT_MIN * 100)}%, so it prints on two`);
      // Falls through: drawn again the normal way, with page breaks
    }

    const { job } = await draw(settings);
    return await job.toPdf().output("blob");
  } finally {
    if (window.scrollX !== sx || window.scrollY !== sy) window.scrollTo(sx, sy);
  }
}

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1] || "");
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

// Image Bank pictures and photos used by the form, ready to go into the PDF
async function preloadImages(fields, answers = {}) {
  const ids = [...new Set((fields || [])
    .filter((f) => ((f.type === "image" && f.source !== "staff") || f.type === "text_block") && f.fileId)
    .map((f) => f.fileId))];
  const out = {};
  await Promise.all(ids.map((id) => bankImage(id).then((src) => { out[id] = src; }).catch(() => {})));
  const photos = (fields || [])
    .filter((f) => f.type === "image" && f.source === "staff")
    .flatMap((f) => { const v = answers[f.id]; return v && Array.isArray(v.photos) ? v.photos : []; });
    await Promise.all(photos.flatMap((p) => [
    photoSrc(p).then((src) => { out[photoKey(p)] = src; }).catch(() => {}),
    ...(p.drawingPath ? [photoSrc({ path: p.drawingPath }).then((src) => { out[p.drawingPath] = src; }).catch(() => {})] : []),
  ]));
  return out;
}

// One form's PDF, made once and reused (preview, then send). blank: print empty lines and boxes.
async function formPdf({ sub, ver, letterhead, blank = false }) {
  const images = await preloadImages(ver.fields, sub.answers);
  const doc = buildFormDocument({ sub, ver, letterhead, images, blank });
  let job = null;
  return {
    doc,
    blob() {
      if (!job) job = renderPdf(doc).catch((err) => { job = null; throw err; });
      return job;
    },
  };
}
export const formPrintJob = formPdf;

/* ---------- "Fit on one A4 page": how long a form is (Form Builder page note) ---------- */

const FIT_PAGE_W = 703;    // A4 minus 12 mm margins, at 96 dpi (the same width the PDF is drawn at)
const FIT_PAGE_H = 1032;   // one page's height at that width

// Measures the blank version of a form, laid out exactly as the PDF is.
// Resolves with { pages, scale, fits, shrinks }.
export async function measureFormPages({ ver, letterhead }) {
  const images = await preloadImages(ver.fields, {});
  const sub = { answers: {}, signatures: {}, templateName: ver.name || "", patientName: "",
    recordDate: "", version: ver.version || 0, createdBy: "" };
  const doc = buildFormDocument({ sub, ver, letterhead, images, blank: true });
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${FIT_PAGE_W}px;visibility:hidden;pointer-events:none;`;
  host.innerHTML = `<style>${doc.css}</style><div class="${doc.docClass || "pdfdoc"}">${doc.inner}</div>`;
  document.body.appendChild(host);
  try {
    await waitForImages(host);
    const h = host.lastElementChild.getBoundingClientRect().height || 0;
    const pages = h / FIT_PAGE_H;
    const scale = h ? Math.min(1, FIT_PAGE_H / h) : 1;
    return { pages, scale, fits: scale === 1, shrinks: scale >= FIT_MIN };
  } finally {
    host.remove();
  }
}

// The words for the note beside Draft / Live
export function fitLabel(m, fitOn) {
  if (!m) return "";
  const n = Math.max(1, Math.round(m.pages * 10) / 10);
  if (!fitOn) return n <= 1 ? "1 page" : `About ${n} pages`;
  if (m.fits) return "Fits on 1 page";
  if (m.shrinks) return `Fits on 1 page (at ${Math.floor(m.scale * 100)}%)`;
  return `About ${n} pages, even at the smallest size`;
}

/* ---------- Print here: prints the same PDF as Download and Send to printer ---------- */

export async function printFormHere({ sub, ver, letterhead }) {
  const p = await formPdf({ sub, ver, letterhead });
  // iPad and iPhone can't print a hidden PDF: show it, and print from the window (Open in new tab → Share → Print)
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios) return previewPdf(p);
  let blob;
  try { blob = await p.blob(); }
  catch (err) { console.warn("Print here: PDF failed, showing the preview instead:", err); return previewPdf(p); }
  const url = URL.createObjectURL(blob);
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  await new Promise((resolve) => {
    const done = setTimeout(resolve, 8000);
    // The PDF goes in before the frame joins the page, so the only "loaded" is the PDF (Firefox also reports an empty frame)
    frame.addEventListener("load", () => setTimeout(() => {
      try { frame.contentWindow.focus(); frame.contentWindow.print(); }
      catch (err) { console.warn("Print here: the browser wouldn't print, showing the preview instead:", err); previewPdf(p); }
      clearTimeout(done);
      resolve();
    }, 300), { once: true });
    frame.src = url;
    document.body.appendChild(frame);
  });
  setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60000);
}
// What gets sent to Apps Script: the finished PDF, or (if the browser couldn't
// make one) the document, which the server then turns into a PDF itself
export async function pdfPayload(p) {
  try {
    return { pdf: await blobToBase64(await p.blob()), fileName: p.doc.fileName };
  } catch (err) {
    console.warn("Browser PDF failed; the server will make it instead:", err);
    return { html: p.doc.printHtml, fileName: p.doc.fileName };
  }
}

// A PDF shown in a window on the page (a new tab can stay blank in Chrome and on the iPad),
// with Open in new tab and Download. If the PDF can't be made, the page it's made from is shown instead.
// makeBlob: () => Promise<Blob>
export async function showPdfPreview(makeBlob, { fileName = "document.pdf", fallbackHtml = "" } = {}) {
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog pdf-prev";
  dlg.innerHTML = `
    <div class="pdf-prev-bar">
      <strong>${esc(fileName)}</strong>
      <span class="pdf-prev-acts">
        <a class="lh-btn" data-role="open" target="_blank" rel="noopener" hidden>Open in new tab</a>
        <a class="lh-btn" data-role="dl" hidden>Download</a>
        <button type="button" class="lh-btn is-primary" data-act="close">Close</button>
      </span>
    </div>
    <div class="pdf-prev-body" data-role="body"><p class="pdf-prev-wait">Preparing the PDF…</p></div>`;
  let url = "";
  dlg.addEventListener("close", () => { if (url) URL.revokeObjectURL(url); dlg.remove(); });
  dlg.querySelector('[data-act="close"]').addEventListener("click", () => dlg.close());
  document.body.appendChild(dlg);
  dlg.showModal();
  const box = dlg.querySelector('[data-role="body"]');
  try {
    const raw = await makeBlob();
    if (!dlg.open) return;
    const pdf = raw && raw.type === "application/pdf" ? raw : new Blob([raw], { type: "application/pdf" });
    if (!pdf.size || pdf.size < 800) throw new Error(`The PDF came out empty (${pdf.size} bytes)`);
    url = URL.createObjectURL(pdf);
    box.innerHTML = `<iframe class="pdf-prev-frame" src="${url}#view=FitH" title="${esc(fileName)}"></iframe>`;
    const open = dlg.querySelector('[data-role="open"]');
    const dl = dlg.querySelector('[data-role="dl"]');
    open.href = url;
    dl.href = url;
    dl.download = fileName;
    open.hidden = false;
    dl.hidden = false;
  } catch (err) {
    console.warn("PDF preview failed, showing the page instead:", err);
    if (!dlg.open) return;
    box.innerHTML = `<p class="pdf-prev-note">The PDF couldn't be made on this device, so this is the page it's made from.</p>
      <iframe class="pdf-prev-frame" sandbox title="${esc(fileName)}"></iframe>`;
    box.querySelector("iframe").srcdoc = fallbackHtml || '<p style="font-family:Arial,sans-serif;padding:2rem">Nothing to show.</p>';
  }
}

export function previewPdf(p) {
  return showPdfPreview(() => p.blob(), { fileName: p.doc.fileName, fallbackHtml: p.doc.previewHtml });
}

// Downloads a saved form's PDF. If this device can't make the PDF, the preview window opens instead
// (it shows the page the PDF is made from). Resolves with the file name, or "" if it fell back to the preview.
export async function downloadFormPdf({ sub, ver, letterhead }) {
  const p = await formPdf({ sub, ver, letterhead });
  let blob;
  try { blob = await p.blob(); }
  catch (err) {
    console.warn("PDF download failed, showing the preview instead:", err);
    previewPdf(p);
    return "";
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = p.doc.fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000); // long enough for the browser to save it
  return p.doc.fileName;
}

/* ---------- Send to printer ---------- */

export async function sendToPrinter({ sub, ver, letterhead }) {
  const payload = await pdfPayload(await formPdf({ sub, ver, letterhead }));
  const res = await callApi({ action: "sendFormPdf", submissionId: sub.id, kind: "print", ...payload });
  return res.entry ? { ...res.entry, note: res.note || "" } : res.entry;
}

/* ---------- Email window ---------- */

// Resolves with the send-log entry, or null if cancelled
export async function openEmailComposer({ sub, ver, letterhead, staff }) {
  let patient = null;
  try { patient = await getPatient(sub.patientId); } catch (err) { console.warn("Couldn't load patient email:", err); }
  const onFile = String((patient && patient.email) || "").trim();
  const first = (patient && patient.firstName) || String(sub.patientName || "").split(" ")[0] || "";
  const p = await formPdf({ sub, ver, letterhead });
  p.blob().catch(() => {}); // start making the PDF now, so sending is quick
  const fileName = p.doc.fileName;

  const messageHtml =
    `<p>Hi ${esc(first || "there")},</p>` +
    `<p>Please find attached a copy of your ${esc(sub.templateName)}, completed on ${esc(niceDate(sub.recordDate))}.</p>` +
    "<p>If you have any questions, just reply to this email.</p>" +
    `<p>Kind regards,<br>${esc((staff && staff.name) || "The team")}<br>Dermedica</p>`;

  return new Promise((resolve) => {
    let result = null;
    let sending = false;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog ec-dialog ac-mail";
    dlg.setAttribute("aria-labelledby", "ec-title");
    dlg.innerHTML = `
      <form class="lh-form ec-form" novalidate>
        <div class="lh-dialog-head">
          <h3 id="ec-title">Email this form</h3>
          <p>The completed form is attached as a PDF.</p>
        </div>
        <label class="lh-field"><span class="lh-label">To</span>
          <input type="email" data-k="to" maxlength="254" value="${esc(onFile)}" autocomplete="off" />
        </label>
        <p class="ec-warn" data-role="warn" hidden></p>
        <label class="lh-field"><span class="lh-label">CC (optional)</span>
          <input type="email" data-k="cc" maxlength="254" autocomplete="off" />
        </label>
        <label class="lh-field"><span class="lh-label">Subject</span>
          <input type="text" data-k="subject" maxlength="200" value="${esc(`Your ${sub.templateName} - Dermedica`)}" />
        </label>
        <div class="lh-field"><span class="lh-label">Message</span>
          <div class="tr-canvas" style="background-color:#f1f5f9"><div data-role="editor"></div></div>
        </div>
        <div class="ec-attach">${PDF_ICON}<span title="${esc(fileName)}">${esc(fileName)}</span>
          <button type="button" class="lh-btn is-quiet" data-act="preview">Preview</button>
        </div>
        <p class="lh-error" data-role="error" role="alert" hidden></p>
        <div class="lh-actions">
          <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
          <button type="submit" class="lh-btn is-primary" data-role="send">Send email</button>
        </div>
      </form>`;

    const $ = (s) => dlg.querySelector(s);
    const toEl = $('[data-k="to"]');
    const warn = $('[data-role="warn"]');
    const errEl = $('[data-role="error"]');
    const sendBtn = $('[data-role="send"]');
    const showErr = (m) => { errEl.textContent = m || ""; errEl.hidden = !m; };
    const editor = createRichEditor($('[data-role="editor"]'), { accent: () => "#0f766e" });
    editor.setHtml(messageHtml);

    const checkTo = () => {
      const v = toEl.value.trim().toLowerCase();
      if (!onFile) { warn.textContent = "There's no email address on this patient's record. Type one in."; warn.hidden = false; }
      else { warn.textContent = "This isn't the email address on the patient's record."; warn.hidden = !v || v === onFile.toLowerCase(); }
    };
    toEl.addEventListener("input", checkTo);
    checkTo();

    dlg.addEventListener("click", (e) => {
      if (e.target.closest('[data-act="cancel"]') && !sending) dlg.close();
      if (e.target.closest('[data-act="preview"]')) previewPdf(p);
    });
    dlg.addEventListener("cancel", (e) => { if (sending) e.preventDefault(); });

    $("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const to = toEl.value.trim();
      const cc = $('[data-k="cc"]').value.trim();
      const subject = $('[data-k="subject"]').value.trim();
      const msgHtml = editor.getHtml();
      if (!EMAIL_RE.test(to)) { showErr("Enter a valid email address in To."); toEl.focus(); return; }
      if (cc && !EMAIL_RE.test(cc)) { showErr("Check the CC email address."); return; }
      if (!richText(msgHtml)) { showErr("Add a short message."); return; }

      sending = true;
      sendBtn.disabled = true;
      sendBtn.textContent = "Preparing PDF…";
      showErr("");
      try {
        const payload = await pdfPayload(p);
        sendBtn.textContent = "Sending…";
        const res = await callApi({
          action: "sendFormPdf", submissionId: sub.id, kind: "email",
          to, cc, subject,
          messageHtml: emailShell(msgHtml, {}, { clinic: clinicDetails(letterhead), hasLogo: !!(letterhead && letterhead.logo) }),
          ...payload,
        });
        result = res.entry;
        sending = false;
        dlg.close();
        showToast(`Emailed to ${to}`);
      } catch (err) {
        console.error("Email form failed:", err);
        sending = false;
        showErr(deliveryError(err));
        sendBtn.disabled = false;
        sendBtn.textContent = "Send email";
      }
    });

    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    document.body.appendChild(dlg);
    dlg.showModal();
    (onFile ? $('[data-k="subject"]') : toEl).focus();
  });
}

/* ---------- Printer address (admins, from Form Builder) ---------- */

export async function openPrinterDialog(staff) {
  let current = "";
  try { current = (await getPrintSettings()).printerEmail; } catch (err) { console.warn("Couldn't load printer settings:", err); }

  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog fe-confirm";
  dlg.innerHTML = `
    <form class="lh-form ec-form" novalidate>
      <div class="lh-dialog-head">
        <h3>Printer email address</h3>
        <p>Only used if PrintNode isn't set up, or can't be reached. Use the printer's own email-print address.</p>
      </div>
      <label class="lh-field"><span class="lh-label">Email address</span>
        <input type="email" data-k="printer" maxlength="254" value="${esc(current)}" placeholder="printer@example.com" />
      </label>
      <p class="lh-error" data-role="error" role="alert" hidden></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        <button type="submit" class="lh-btn is-primary" data-role="save">Save</button>
      </div>
    </form>`;
  const input = dlg.querySelector('[data-k="printer"]');
  const errEl = dlg.querySelector('[data-role="error"]');
  const btn = dlg.querySelector('[data-role="save"]');

  dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
  dlg.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (v && !EMAIL_RE.test(v)) { errEl.textContent = "Enter a valid email address."; errEl.hidden = false; return; }
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      await savePrintSettings({ printerEmail: v }, staff);
      dlg.close();
      showToast(v ? "Printer address saved" : "Printer address removed");
    } catch (err) {
      console.error("Save printer address failed:", err);
      errEl.textContent = err.code === "permission-denied"
        ? "Only admins can change this. Check the form_settings rule has been published."
        : "Couldn't save. Try again.";
      errEl.hidden = false;
      btn.disabled = false;
      btn.textContent = "Save";
    }
  });
  dlg.addEventListener("close", () => dlg.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
  input.focus();
}

/* ---------- A patient's details as answers (Printables in Task Manager, To Print) ---------- */

export function patientAnswers(ver, patient) {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const p = patient || {};
  const fills = {
    "patient.name": p.name, "patient.firstName": p.firstName, "patient.lastName": p.lastName,
    "patient.dob": p.dobKey, "patient.email": p.email, "patient.mobile": p.mobile,
    "patient.address": p.address, "today": today,
    "patient.street": p.street, "patient.suburb": p.suburb, "patient.state": p.state, "patient.postcode": p.postcode,
    "patient.medicare": formatMedicare(p.medicareNo), "patient.medicareIrn": p.medicareIrn,
    "patient.medicareExp": formatMedicareExpiry(p.medicareExp),
  };
  const answers = {};
  (ver.fields || []).forEach((f) => {
    if (f.type === "patient") {
      answers[f.id] = { name: p.name || "", dob: formatDobLong(p.dobKey) || p.dob || "", mobile: p.mobile || "",
        email: p.email || "", address: p.address || "", pttId: p.pttId || "",
        street: p.street || "", suburb: p.suburb || "", state: p.state || "", postcode: p.postcode || "",
        medicare: formatMedicare(p.medicareNo), medicareIrn: p.medicareIrn || "",
        medicareExp: formatMedicareExpiry(p.medicareExp) };
    } else if (f.fill && fills[f.fill]) {
      answers[f.id] = fills[f.fill];
    }
  });
  return answers;
}

/* ---------- A published Printable as a PDF, with the patient's details filled in (Task Manager) ---------- */

export async function printablePdf({ templateId, patient }) {
  const tpl = await getFormTemplate(templateId);
  if (!tpl || tpl.status !== "live" || !tpl.version) throw new Error("One of the attachments isn't published any more.");
  const [ver, letterhead] = await Promise.all([
    getFormVersion(templateId, tpl.version),
    getLetterhead().catch(() => DEFAULT_LETTERHEAD),
  ]);
  if (!ver) throw new Error(`Couldn't open the attachment "${tpl.name}".`);
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const p = patient || {};
  const sub = { answers: patientAnswers(ver, p), signatures: {}, templateName: ver.name, patientName: p.name || "",
    recordDate: today, version: ver.version, createdBy: "" };
  const payload = await pdfPayload(await formPdf({ sub, ver, letterhead }));
  return payload.pdf ? { name: payload.fileName, pdf: payload.pdf } : { name: payload.fileName, html: payload.html };
}

/* ---------- A saved form as a PDF (Task Manager: filled in before sending, or a saved copy) ---------- */

export async function savedFormPdf(submissionId) {
  const sub = await getSubmission(submissionId);
  if (!sub) throw new Error("The saved form couldn't be found. Fill it in again.");
  const [ver, letterhead] = await Promise.all([
    getFormVersion(sub.templateId, sub.version),
    getLetterhead().catch(() => DEFAULT_LETTERHEAD),
  ]);
  if (!ver) throw new Error(`Couldn't open "${sub.templateName}". The version it was filled in on is missing.`);
  const payload = await pdfPayload(await formPdf({ sub, ver, letterhead }));
  return payload.pdf ? { name: payload.fileName, pdf: payload.pdf } : { name: payload.fileName, html: payload.html };
}
// Downloads a saved form's PDF (Task Manager attachments)
export async function downloadSavedForm(submissionId) {
  const sub = await getSubmission(submissionId);
  if (!sub) throw new Error("The saved form couldn't be found.");
  const [ver, letterhead] = await Promise.all([
    getFormVersion(sub.templateId, sub.version),
    getLetterhead().catch(() => DEFAULT_LETTERHEAD),
  ]);
  if (!ver) throw new Error(`Couldn't open "${sub.templateName}".`);
  return downloadFormPdf({ sub, ver, letterhead });
}

// Shows a saved form's PDF exactly as it will be attached (Task Manager)
export async function previewSavedForm(submissionId) {
  const sub = await getSubmission(submissionId);
  if (!sub) throw new Error("The saved form couldn't be found.");
  const [ver, letterhead] = await Promise.all([
    getFormVersion(sub.templateId, sub.version),
    getLetterhead().catch(() => DEFAULT_LETTERHEAD),
  ]);
  if (!ver) throw new Error(`Couldn't open "${sub.templateName}".`);
  return previewPdf(await formPdf({ sub, ver, letterhead }));
}

/* ---------- Aftercare on its own, as a PDF (Print aftercare) ---------- */

export async function aftercarePdf({ items, patient }) {
  const letterhead = await getLetterhead().catch(() => DEFAULT_LETTERHEAD);
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const ver = {
    name: "Aftercare instructions",
    version: 0,
    fields: [{ id: "ac", type: "aftercare", label: "", mode: "fixed", items: [] }],
    settings: { showLetterhead: true, showTitle: true, showMeta: true },
  };
  const sub = {
    answers: { ac: { items } },
    signatures: {},
    templateName: "Aftercare instructions",
    patientName: (patient && patient.name) || "",
    recordDate: today,
    version: 0,
    createdBy: "",
  };
  const payload = await pdfPayload(await formPdf({ sub, ver, letterhead }));
  if (!payload.pdf) throw new Error("Couldn't make the PDF. Try again.");
  return payload;
}

/* ---------- Any document as a PDF (Skin Script Protocol) ---------- */

export async function docToPdf(doc) {
  const blob = await renderPdf(doc, doc.margin ? { margin: doc.margin, width: doc.widthPx } : {});
  return { blob, pdf: await blobToBase64(blob), fileName: doc.fileName };
}
// "Completed forms" section on the patient dashboard
import { listSubmissionsForPatient } from "./form-submissions.js";
import { categoryLabel } from "./form-templates.js";
import { patientIds } from "./patients.js";
import { escapeHtml } from "./utils.js";
import { fetchDrafts, draftItemHtml } from "./record-drafts.js";

const OPEN_KEY = "pd-open-sections"; // same layout memory as the rest of the dashboard
const icon = (p, cls = "") =>
  `<svg ${cls ? `class="${cls}" ` : ""}viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;

function startsOpen() {
  try {
    const s = JSON.parse(localStorage.getItem(OPEN_KEY)) || {};
    return "form-records" in s ? s["form-records"] : true;
  } catch { return true; }
}

function niceDate(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key || "");
  if (!m) return key || "";
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

export function formRecordsSectionHtml() {
  return `
    <details class="section-card fr-card" data-key="form-records" ${startsOpen() ? "open" : ""}>
      <summary>
        <span class="pc-head">${icon('<polyline points="6 9 12 15 18 9"/>', "sum-chev")}<span class="pc-title">Other forms</span><span class="hint fr-count">…</span></span>
      </summary>
      <div class="section-body fr-body"><div class="skeleton sm"></div></div>
    </details>`;
}

export async function mountFormRecords(root, patient) {
  const section = root.querySelector('details[data-key="form-records"]');
  if (!section) return;
  const count = section.querySelector(".fr-count");
  const body = section.querySelector(".fr-body");
  const OWN = ["consent", "treatment", "prescription"];   // these show in their own sections

  try {
    const [subs, drafts] = await Promise.all([
      listSubmissionsForPatient([patient.id, ...patientIds(patient)]),
      fetchDrafts(patient).catch((err) => { console.warn("Drafts not loaded:", err); return []; }),
    ]);
    if (!section.isConnected) return;
    const list = subs.filter((s) => !OWN.includes(s.category));
    const dr = drafts.filter((d) => !OWN.includes(d.category));
    count.textContent = [list.length && `${list.length} ${list.length === 1 ? "form" : "forms"}`,
      dr.length && `${dr.length} draft${dr.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ") || "None yet";
    count.classList.toggle("has-draft", dr.length > 0);
    body.innerHTML = (dr.length ? `<div class="fr-drafts">${dr.map((d) => draftItemHtml(d, patient.id)).join("")}</div>` : "")
      + (list.length
        ? `<div class="fr-list">${list.map((s) => `
          <a class="fr-row" href="#/form-record/${encodeURIComponent(s.id)}">
            <span class="fr-main">
              <span class="fr-name">${escapeHtml(s.templateName)}</span>
              <span class="fr-meta">${escapeHtml([categoryLabel(s.category), niceDate(s.recordDate), s.createdBy && `by ${s.createdBy}`].filter(Boolean).join(" · "))}</span>
            </span>
            ${icon('<polyline points="9 18 15 12 9 6"/>')}
          </a>`).join("")}</div>`
        : dr.length ? ""
        : '<p class="empty-note">No other forms yet. Consent forms and treatment records appear under Treatment Records and Consent Records, and prescriptions under Prescriptions and Injectable Prescription Records.</p>');
  } catch (err) {
    if (!section.isConnected) return;
    console.error("Completed forms failed:", err);
    count.textContent = "—";
    body.innerHTML = `<p class="empty-note error">${err.code === "permission-denied"
      ? "Completed forms aren't accessible. Check the Firestore rules."
      : "Couldn't load completed forms."}</p>`;
  }
}
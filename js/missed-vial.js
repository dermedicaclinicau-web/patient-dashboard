// End of Day (and Start of Day): a kit counted about a whole vial more than it should have.
// The injector is asked, kindly and without seeing any numbers, whether they took a vial and forgot to record it.
// They only answer. The answer is saved with their count, and an admin records it in one click
// (Kit days → Record the missed restock, which opens already filled in).
import { myKitExpected, plural } from "./inventory-api.js";
import { vialsOf, tolOf } from "./kit-days.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const fmt = (n) => String(r1(n));
const firstName = (n) => String(n || "").trim().replace(/^(dr|prof)\.?\s+/i, "").split(/\s+/)[0] || "there";
// One counted row in units: "units remaining", or unopened + opened
const rowUnits = (p, r) => (r && r.units !== undefined && r.units !== null && r.units !== ""
  ? Number(r.units) || 0
  : (parseInt(r && r.sealed, 10) || 0) * (Number(p.dosePer) || 0) + (Number(r && r.open) || 0));
const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  vial: '<path d="M9 2h6"/><path d="M10 2v5l-4.5 9.2A2.6 2.6 0 0 0 7.8 20h8.4a2.6 2.6 0 0 0 2.3-3.8L14 7V2"/><path d="M7 14h10"/>',
  shelf: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 12h18"/><path d="M8 8h2"/><path d="M8 16h2"/>',
  jt: '<rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  colleague: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
};
const FROM = [["shelf", "The Shelf"], ["jt", "JT storage"], ["colleague", "A colleague"]];

// which: "end" (End of Day) or "start" (Start of Day). items: [{ productId, rows }] as they'll be saved.
// → { recount: productId } when they want to count again, otherwise { answers: [...] } (empty when there's nothing to ask).
// If the check can't be done (no connection, no earlier count), it never stops them saving.
export async function askMissedVials({ which = "end", items = [], products = [], staff = null } = {}) {
  let expected;
  try { expected = await myKitExpected(which); }
  catch (err) { console.warn("Kit check before saving skipped:", err); return { answers: [] }; }
  const asks = [];
  items.forEach((it) => {
    const p = products.find((x) => x.id === it.productId);
    if (!p || !expected.has(p.id)) return;
    const counted = r1((it.rows || []).reduce((a, r) => a + rowUnits(p, r), 0));
    const n = vialsOf(r1(counted - expected.get(p.id)), tolOf(p));
    if (n > 0) asks.push({ p, n });
  });
  const answers = [];
  for (const a of asks) {
    const r = await askOne(a, staff);
    if (!r) return { recount: a.p.id };
    answers.push(r);
  }
  return { answers };
}

function askOne({ p, n }, staff) {
  injectCss();
  const unit = p.stockUnit || "vial";
  const name = firstName(staff && staff.name);
  const what = n === 1 ? `a ${unit}` : plural(n, unit);
  const st = { step: "ask", from: "", colleague: "", when: "today", qty: n, note: "", err: "" };

  return new Promise((resolve) => {
    let out = null;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog mv";
    document.body.appendChild(dlg);

    function draw() {
      if (st.step === "ask") {
        dlg.innerHTML = `<div class="mv-card">
          <div class="mv-ic">${svg(ICON.vial)}</div>
          <h3>Quick check, ${esc(name)}</h3>
          <p class="mv-lead">Your <b>${esc(p.name)}</b> is about <b>${esc(plural(n, unit))}</b>
            (${esc(fmt(n * (Number(p.dosePer) || 0)))} ${esc(p.doseUnit || "units")}) more than your kit shows.</p>
          <p class="mv-q">Did you take ${esc(what)} and forget to record it?</p>
          <div class="mv-acts">
            <button type="button" class="mv-big is-yes" data-a="yes">✓ Yes, I took ${n === 1 ? "one" : "them"}</button>
            <button type="button" class="mv-big" data-a="recount">↻ Let me count again</button>
            <button type="button" class="mv-big is-no" data-a="no">No, I didn't</button>
          </div>
          <p class="mv-note">No problem either way. An admin sorts it out.</p></div>`;
        setTimeout(() => dlg.querySelector('[data-a="yes"]').focus(), 30);
        return;
      }
      dlg.innerHTML = `<div class="mv-card is-form">
        <button type="button" class="mv-back" data-a="back">‹ Back</button>
        <h3>Thanks, ${esc(name)}. Just a few taps.</h3>
        <div class="mv-sec"><span class="mv-lbl">Where did it come from?</span>
          <div class="mv-tiles">${FROM.map(([v, l]) => `<button type="button" class="mv-tile${st.from === v ? " is-on" : ""}"
            data-from="${v}" aria-pressed="${st.from === v}">${svg(ICON[v])}<span>${l}</span></button>`).join("")}</div>
          ${st.from === "colleague" ? `<input class="mv-in" data-f="colleague" maxlength="80" placeholder="Who? (optional)"
            value="${esc(st.colleague)}" />` : ""}</div>
        <div class="mv-sec"><span class="mv-lbl">When?</span>
          <div class="mv-seg">${[["today", "Today"], ["yesterday", "Yesterday"]].map(([v, l]) =>
            `<button type="button" class="${st.when === v ? "is-on" : ""}" data-when="${v}" aria-pressed="${st.when === v}">${l}</button>`).join("")}</div></div>
        <div class="mv-sec"><span class="mv-lbl">How many ${esc(plural(2, unit).replace(/^2 /, ""))}?</span>
          <div class="mv-step"><button type="button" data-a="minus" aria-label="One less">−</button>
            <b>${st.qty}</b><button type="button" data-a="plus" aria-label="One more">+</button></div></div>
        <div class="mv-sec"><span class="mv-lbl">Anything to add? <em>optional</em></span>
          <input class="mv-in" data-f="note" maxlength="200" placeholder="e.g. Grabbed one at lunch" value="${esc(st.note)}" /></div>
        ${st.err ? `<p class="mv-err" role="alert">${esc(st.err)}</p>` : ""}
        <button type="button" class="mv-save" data-a="save">Save my count</button></div>`;
    }

    dlg.addEventListener("input", (e) => {
      const f = e.target.dataset.f;
      if (f) st[f] = e.target.value;
    });
    dlg.addEventListener("click", (e) => {
      const t = e.target.closest("[data-a], [data-from], [data-when]");
      if (!t) return;
      st.err = "";
      if (t.dataset.from) { st.from = t.dataset.from; draw(); return; }
      if (t.dataset.when) { st.when = t.dataset.when; draw(); return; }
      const a = t.dataset.a;
      if (a === "yes") { st.step = "yes"; draw(); }
      else if (a === "back") { st.step = "ask"; draw(); }
      else if (a === "recount") { out = null; dlg.close(); }
      else if (a === "no") { out = { answer: "no" }; dlg.close(); }
      else if (a === "minus") { st.qty = Math.max(1, st.qty - 1); draw(); }
      else if (a === "plus") { st.qty = Math.min(10, st.qty + 1); draw(); }
      else if (a === "save") {
        if (!st.from) { st.err = "Tap where it came from."; draw(); return; }
        out = { answer: "yes", from: st.from, colleague: st.from === "colleague" ? st.colleague.trim() : "",
          when: st.when, n: st.qty, note: st.note.trim() };
        dlg.close();
      }
    });
    dlg.addEventListener("close", () => {
      dlg.remove();
      resolve(out ? { productId: p.id, vials: n, from: "", colleague: "", when: "today", n: 0, note: "", ...out } : null);
    });
    draw();
    dlg.showModal();
  });
}

function injectCss() {
  if (document.getElementById("mv-css")) return;
  const s = document.createElement("style");
  s.id = "mv-css";
  s.textContent = `
.lh-dialog.mv{width:min(440px,94vw);max-width:none;padding:0;border:0;border-radius:20px;overflow:hidden}
.mv-card{position:relative;padding:26px 22px 20px;text-align:center}
.mv-card.is-form{text-align:left;padding-top:44px}
.mv-ic{display:grid;place-items:center;width:64px;height:64px;margin:0 auto 12px;border-radius:50%;background:#f0fdfa;color:#0f766e}
.mv-ic svg{width:32px;height:32px}
.mv-card h3{margin:0 0 6px;font-size:19px;color:#0f172a}
.mv-lead{margin:0;font-size:15px;line-height:1.45;color:#334155}
.mv-q{margin:12px 0 18px;font-size:17px;font-weight:700;color:#0f172a}
.mv-acts{display:grid;gap:10px}
.mv-big{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;min-height:52px;padding:12px 16px;border-radius:14px;
  border:1.5px solid #e2e8f0;background:#fff;font:inherit;font-size:16px;font-weight:600;color:#0f172a;cursor:pointer}
.mv-big:hover{border-color:#94a3b8}
.mv-big.is-yes{background:#0f766e;border-color:#0f766e;color:#fff}
.mv-big.is-yes:hover{background:#115e59}
.mv-big.is-no{color:#64748b}
.mv-note{margin:14px 0 0;font-size:13px;color:#64748b}
.mv-back{position:absolute;top:12px;left:12px;border:0;background:none;padding:6px 8px;font:inherit;font-size:14px;color:#475569;cursor:pointer}
.mv-sec{margin-top:18px}
.mv-lbl{display:block;margin:0 0 8px;font-size:14.5px;font-weight:700;color:#0f172a}
.mv-lbl em{font-style:normal;font-weight:400;color:#94a3b8}
.mv-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.mv-tile{display:flex;flex-direction:column;align-items:center;gap:6px;padding:14px 6px;border-radius:14px;border:1.5px solid #e2e8f0;
  background:#fff;font:inherit;font-size:13.5px;font-weight:600;color:#334155;cursor:pointer}
.mv-tile svg{width:26px;height:26px;color:#64748b}
.mv-tile.is-on{border-color:#0f766e;background:#f0fdfa;color:#0f766e;box-shadow:0 0 0 1.5px #0f766e}
.mv-tile.is-on svg{color:#0f766e}
.mv-seg{display:grid;grid-template-columns:1fr 1fr;border:1.5px solid #e2e8f0;border-radius:12px;overflow:hidden}
.mv-seg button{min-height:46px;border:0;background:#fff;font:inherit;font-size:15px;font-weight:600;color:#475569;cursor:pointer}
.mv-seg button+button{border-left:1.5px solid #e2e8f0}
.mv-seg button.is-on{background:#0f766e;color:#fff}
.mv-step{display:inline-flex;align-items:center;gap:16px}
.mv-step button{width:46px;height:46px;border-radius:50%;border:1.5px solid #e2e8f0;background:#fff;font-size:22px;line-height:1;cursor:pointer}
.mv-step b{min-width:30px;font-size:24px;text-align:center;color:#0f172a}
.mv-in{display:block;width:100%;box-sizing:border-box;margin-top:8px;padding:12px;border:1.5px solid #e2e8f0;border-radius:12px;font:inherit;font-size:15px}
.mv-err{margin:14px 0 0;color:#b91c1c;font-size:13.5px;font-weight:600}
.mv-save{display:block;width:100%;min-height:52px;margin-top:20px;border:0;border-radius:14px;background:#0f766e;color:#fff;
  font:inherit;font-size:16px;font-weight:700;cursor:pointer}
.mv-save:hover{background:#115e59}
@media (max-width:420px){.mv-tiles{grid-template-columns:1fr}.mv-tile{flex-direction:row;justify-content:flex-start;padding:12px 14px}}`;
  document.head.appendChild(s);
}
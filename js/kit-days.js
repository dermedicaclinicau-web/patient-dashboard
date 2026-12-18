// Inventory → Kits → Kit days: one injector's kit, day by day. Start count + units in − used − other out = should be left,
// checked against the End of Day count and the next Start of Day count. Open a day to see every line, with the balance.
import { listProducts, listKits, isKitProduct, kitDaysLedger, kitBoardLedger, dayKey, listCounts, plural, unitPlural,
  recordMissedRestock, listLotsForProduct, batchText, locLabel } from "./inventory-api.js";
import { callApi } from "./appointments.js";
import { can } from "./perms.js";
import { showToast } from "./utils.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const fmt = (n) => String(r1(n));
const signed = (n) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${fmt(Math.abs(n))}`;
const sum = (list) => r1(list.reduce((a, e) => a + e.units, 0));
const isOff = (n) => n !== null && Math.abs(n) >= 0.05;
// How far a kit count can be off and still be fine (Products → Edit → How it's used), and the size of one vial
export const tolOf = (p) => ({ short: Math.max(0, Number(p && p.kitOkShort) || 0), over: Math.max(0, Number(p && p.kitOkOver) || 0),
  per: Number(p && p.dosePer) || 0, unit: String((p && p.stockUnit) || "vial"), dose: String((p && p.doseUnit) || "units") });
// "" (no difference) · "ok" (within the accepted range) · "off"
const levelOf = (d, tol) => (d === null || d === undefined || !isOff(d) ? ""
  : (d < 0 ? -d <= tol.short + 0.001 : d <= tol.over + 0.001) ? "ok" : "off");
// " · accepted: up to 5 units missing" next to a product's name
const tolNote = (tol, u) => {
  const parts = [tol.short && `${fmt(tol.short)} ${u} missing`, tol.over && `${fmt(tol.over)} ${u} extra`].filter(Boolean);
  return parts.length ? ` <small>· accepted: up to ${esc(parts.join(" or "))}</small>` : "";
};
// A difference that's about a whole number of vials (give or take the accepted range, or 5% of a vial):
// most likely a vial went in or out without being recorded. → how many (+ in, − out), or 0
export function vialsOf(d, tol) {
  if (!isOff(d) || !(tol.per > 0)) return 0;
  const n = Math.round(d / tol.per);
  const rest = r1(d - n * tol.per);
  const slack = Math.max(rest < 0 ? tol.short : tol.over, tol.per * 0.05);
  return n && Math.abs(rest) <= slack + 0.001 ? n : 0;
}
const vialWord = (n, unit) => `${Math.abs(n)} ${unit}${Math.abs(n) === 1 ? "" : "s"}`;
// What a whole-vial difference most likely was
const vialHint = (n, tol) => (!n ? "" : n > 0
  ? `Looks like ${vialWord(n, tol.unit)} (${fmt(n * tol.per)} ${tol.dose}) went into the kit without being recorded: a restock from the Shelf, or one from a colleague.`
  : `Looks like ${vialWord(n, tol.unit)} (${fmt(-n * tol.per)} ${tol.dose}) left the kit without being recorded: returned to the Shelf, discarded or given to a colleague.`);
// What the injector said when their count came out about a whole vial more (End / Start of Day)
const SAID_FROM = { shelf: "the Shelf", jt: "JT storage", colleague: "a colleague" };
export function saidText(s, who = "They", unit = "vial") {
  if (!s) return "";
  if (s.answer !== "yes") return `${who} said they didn't take a ${unit}.`;
  const from = s.from === "colleague" && s.colleague ? s.colleague : SAID_FROM[s.from] || "somewhere";
  return `${who} said they took ${vialWord(Number(s.n) || Number(s.vials) || 1, unit)} from ${from} ${
    s.when === "yesterday" ? "yesterday" : "today"}${s.note ? `: “${s.note}”` : "."}`;
}
const saidShort = (s) => (!s ? "" : s.answer !== "yes" ? "Said: didn't take one"
  : `Said: took ${Number(s.n) || 1} from ${s.from === "colleague" ? s.colleague || "a colleague" : s.from === "jt" ? "JT storage" : "the Shelf"}`);

// The latest opening count of a product's Shelf (batches added together). counts: newest first.
function lastShelfCount(counts, pid) {
  for (const c of counts || []) {
    if (c.kind !== "opening" || c.superseded) continue;
    const ls = (c.lines || []).filter((l) => l.productId === pid && l.loc === "shelf");
    if (!ls.length) continue;
    return {
      counted: ls.reduce((a, l) => a + (Number(l.counted) || 0), 0),
      system: ls.reduce((a, l) => a + (Number(l.system) || 0), 0),
      dateKey: String(c.dateKey || ""), at: c.at, by: String(c.by || ""),
      batchOff: ls.some((l) => (Number(l.counted) || 0) !== (Number(l.system) || 0)),
      open: ls.some((l) => l.status === "open" || l.status === "investigating"),   // still waiting to be sorted out
    };
  }
  return null;
}


const keyDate = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = keyDate(k); d.setDate(d.getDate() + n); return dayKey(d); };
const shortDay = (k) => keyDate(k).toLocaleDateString("en-AU", { day: "numeric", month: "short" });
const rowDay = (k) => (k === dayKey() ? "Today" : keyDate(k).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }));
const timeOf = (d) => (d instanceof Date && !isNaN(d) ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "");
const LOOK_BACK = 7;   // days read before the first one shown, to find the count it carries on from

// Trace (kit-trace.js), loaded the first time it's opened. key: "productId" or "productId|day" (the week around that day)
function openTrace(key, staff) {
  const [pid, day = ""] = String(key || "").split("|");
  const today = dayKey();
  const to = day ? (addDays(day, 2) > today ? today : addDays(day, 2)) : today;
  import("./kit-trace.js")
    .then((m) => m.openKitTrace({ staff, productId: pid, from: day ? addDays(day, -6) : "", to }))
    .catch((err) => { console.error("Trace not opened:", err); showToast("Couldn't open Trace. Try again."); });
}

// A day's numbers in one line, to see what changed after Refresh
const daySig = (r) => [r.start && r.start.value, r.end && r.end.value, r.unitsIn, r.used, r.unitsOut, r.should, r.left].join("|");
// Keys whose numbers are different now, or are gone
function changedKeys(before, after) {
  const out = new Set();
  if (!before) return out;
  after.forEach((v, k) => { if (before.get(k) !== v) out.add(k); });
  before.forEach((v, k) => { if (!after.has(k)) out.add(k); });
  return out;
}
// "Checked 10:42 am · 2 days changed"
function setStamp(el, rechecked, n, noun) {
  if (!el) return;
  el.textContent = `Checked ${timeOf(new Date())}${!rechecked ? "" : n ? ` · ${n} ${noun}${n === 1 ? "" : "s"} changed` : " · nothing changed"}`;
  el.classList.toggle("is-new", rechecked && n > 0);
  el.classList.remove("is-bad");
}
function stampFail(el) {
  if (!el) return;
  el.textContent = "Couldn't check again. The numbers shown are from before. Try again.";
  el.classList.add("is-bad");
  el.classList.remove("is-new");
}

// Does this line change what's physically in the kit?
const inKit = (e) => e.countsInKit !== false && !e.adjust;

const countOf = (part, pid) => {
  const it = part && (part.items || []).find((x) => x.productId === pid);
  return it ? { value: r1(it.counted), at: part.at, countId: String(part.countId || ""),
    batches: [...new Set((it.rows || []).map((r) => r.batch).filter(Boolean))],
    unknown: [...new Set((it.unknown || []).map((u) => u.batch).filter(Boolean))],
    said: ((part && part.missed) || []).find((m) => m && m.productId === pid) || null } : null;
};

// Every day for one product, oldest first, with the balance carried from day to day. Each count resets the balance,
// so a difference shows once, on the count that found it.
export function buildDays(pid, data, tol = { short: 0, over: 0, per: 0, unit: "vial", dose: "units" }) {
  let bal = null;
  return [...data].map(([key, { day, events }]) => {
    const list = events.filter((e) => e.productId === pid);
    const start = countOf(day && day.start, pid);
    const end = countOf(day && day.end, pid);
    const notInjecting = !!(day && day.start && day.start.notInjecting);
    // A time only counts when it's from that day. Paper records have no real time.
    const ms = (d) => (d instanceof Date && !isNaN(d) && dayKey(d) === key ? d.getTime() : null);
    const tOf = (e) => (e.paper ? null : ms(e.at));
    const tS = start ? ms(start.at) : null, tE = end ? ms(end.at) : null;
    const pre = list.filter((e) => tS !== null && tOf(e) !== null && tOf(e) < tS);
    // A treatment saved after the end count was still used before it
    const post = list.filter((e) => !pre.includes(e) && e.kind !== "use" && tE !== null && tOf(e) !== null && tOf(e) > tE);
    const mid = list.filter((e) => !pre.includes(e) && !post.includes(e));
    const seq = [];
    const walk = (l) => l.forEach((e) => {
      if (inKit(e) && bal !== null) bal = r1(bal + e.units);
      seq.push({ e, bal: inKit(e) ? bal : null });
    });

    walk(pre);
    const startExpected = bal;   // what the start count should have been
    const startDiff = start && bal !== null ? r1(start.value - bal) : null;
    const startLvl = levelOf(startDiff, tol);
    const startVials = startLvl === "off" ? vialsOf(startDiff, tol) : 0;
    const startHint = vialHint(startVials, tol);
    if (start) { bal = start.value; seq.push({ count: "Start of day count", which: "start", vials: startVials, c: start, diff: startDiff, lvl: startLvl, hint: startHint, bal }); }
    walk(mid);
    const should = bal;
    const endDiff = end && should !== null ? r1(end.value - should) : null;
    const endLvl = levelOf(endDiff, tol);
    const endVials = endLvl === "off" ? vialsOf(endDiff, tol) : 0;
    const endHint = vialHint(endVials, tol);
    if (end) { bal = end.value; seq.push({ count: "End of day count", which: "end", vials: endVials, c: end, diff: endDiff, lvl: endLvl, hint: endHint, bal }); }
    walk(post);

    const kit = list.filter(inKit);
    const uses = kit.filter((e) => e.kind === "use");
    const moves = kit.filter((e) => e.kind !== "use");
    const past = key < dayKey();
    const noStart = !start && !notInjecting && kit.length > 0;
    const noEnd = past && !end && (!!start || kit.length > 0);
    return {
      key, start, end, startDiff, startExpected, endDiff, should, left: bal, notInjecting, seq, moves, uses, past, noStart, noEnd,
      startLvl, endLvl, startVials, endVials, startHint, endHint, unit: tol.unit,
      used: r1(-sum(uses)), patients: new Set(uses.map((e) => e.patientId || e.patientName)).size,
      offKit: r1(-sum(list.filter((e) => e.kind === "use" && e.countsInKit === false))),
      unitsIn: sum(moves.filter((e) => e.units > 0)), unitsOut: sum(moves.filter((e) => e.units < 0)),
      quiet: !list.length && !start && !end && !notInjecting,
      check: startLvl === "off" || endLvl === "off" || noStart || noEnd || (notInjecting && uses.length > 0),
    };
  });
}

// canAll: choose any injector (Admins and JT approvers). Otherwise only the person logged in.
// openKeys: days to show opened up (otherwise the date given)
export async function openKitDays({ staff, canAll = false, staffUid = "", name = "", date = "", openKeys = [] } = {}) {
  injectCss();
  const today = dayKey();
  const from0 = date && date <= today ? date : "";
  const st = {
    uid: staffUid || staff.uid, name: name || (!staffUid || staffUid === staff.uid ? staff.name || "" : ""),
    range: 14, to: from0 || today, quiet: false, products: null, data: null, seq: 0,
    open: new Set(openKeys.filter((k) => k <= today).length ? openKeys.filter((k) => k <= today) : from0 ? [from0] : []),
    changed: new Set(),
  };
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog kdx";
  dlg.innerHTML = `
    <div class="kdx-head"><div><h3>Kit days</h3><p data-role="who"></p></div>
      <button type="button" class="hx-x" data-act="close" aria-label="Close">×</button></div>
    <div class="kdx-tools">
      ${canAll ? `<select class="fb-select" data-f="who" aria-label="Injector"><option value="${esc(st.uid)}">${esc(st.name || "Loading staff…")}</option></select>` : ""}
      <span class="kdx-seg">${[7, 14, 30].map((n) => `<button type="button" data-range="${n}">${n} days</button>`).join("")}</span>
      <span class="kdx-nav"><button type="button" class="lh-btn is-quiet" data-act="prev" aria-label="Earlier">‹</button>
        <strong data-role="span"></strong>
        <button type="button" class="lh-btn is-quiet" data-act="next" aria-label="Later">›</button></span>
      <label class="fe-check"><input type="checkbox" data-f="quiet" /> Show days with nothing recorded</label>
      <span class="kdx-re"><small class="kdx-stamp" data-role="stamp"></small>
        <button type="button" class="lh-btn" data-act="refresh" title="Read every record again and recheck the numbers">Refresh</button></span>
    </div>
    <div data-role="body"></div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
  const $ = (r) => dlg.querySelector(`[data-role="${r}"]`);
  const firstDay = () => addDays(st.to, -(st.range - 1));
  const canFix = can("inventory.manage");   // Record the missed restock

  function syncTools() {
    $("who").textContent = `${st.name ? `${st.name}: ` : ""}what went in, what was used, and whether it adds up each day.`;
    $("span").textContent = `${shortDay(firstDay())} to ${st.to === today ? "today" : shortDay(st.to)}`;
    dlg.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("is-on", Number(b.dataset.range) === st.range));
    dlg.querySelector('[data-act="next"]').disabled = st.to >= today;
  }

  if (canAll) {
    callApi({ action: "staffList" }).then((r) => {
      const list = (r && Array.isArray(r.staff) ? r.staff : []).filter((s) => s.name);
      const me = list.find((s) => s.id === st.uid);
      if (me) st.name = me.name;
      const opt = (s) => `<option value="${esc(s.id)}"${s.id === st.uid ? " selected" : ""}>${esc(s.name)}</option>`;
      const inj = list.filter((s) => s.injector), rest = list.filter((s) => !s.injector);
      dlg.querySelector('[data-f="who"]').innerHTML = (me ? "" : opt({ id: st.uid, name: st.name || "This person" }))
        + (inj.length ? `<optgroup label="Injectors">${inj.map(opt).join("")}</optgroup>` : "")
        + (rest.length ? `<optgroup label="Everyone else">${rest.map(opt).join("")}</optgroup>` : "");
      syncTools();
    }).catch((err) => console.warn("Staff list not loaded:", err));
  }

  dlg.addEventListener("click", (e) => {
    const tr = e.target.closest("[data-trace]");
    if (tr) { openTrace(tr.dataset.trace, staff); return; }
    const fv = e.target.closest("[data-fixvial]");
    if (fv) { fixVial(fv.dataset.fixvial); return; }
    const rg = e.target.closest("[data-range]");
    if (rg) { st.range = Number(rg.dataset.range); load(); return; }
    const a = e.target.closest("[data-act]");
    if (a) {
      if (a.dataset.act === "close") { dlg.close(); return; }
      if (a.dataset.act === "refresh") { if (!a.disabled) load({ recheck: true }); return; }
      const to = addDays(st.to, a.dataset.act === "prev" ? -st.range : st.range);
      st.to = to > today ? today : to;
      load();
      return;
    }
    if (e.target.closest("a")) return;
    const row = e.target.closest("[data-day]");
    if (!row) return;
    const k = row.dataset.day;
    if (st.open.has(k)) st.open.delete(k); else st.open.add(k);
    draw();
  });
  dlg.addEventListener("change", (e) => {
    if (e.target.dataset.f === "quiet") { st.quiet = e.target.checked; draw(); }
    if (e.target.dataset.f === "who") {
      st.uid = e.target.value;
      st.name = e.target.options[e.target.selectedIndex].text;
      st.open.clear();
      load();
    }
  });

  // recheck (Refresh): products and every record are read again, and the days that changed are marked
  async function load({ recheck = false } = {}) {
    const my = ++st.seq;
    syncTools();
    const box = $("body");
    const btn = dlg.querySelector('[data-act="refresh"]');
    const before = recheck && st.data ? sigs() : null;
    if (recheck) box.classList.add("is-busy");
    else {
      st.data = null;
      st.changed = new Set();
      box.innerHTML = '<div class="skeleton" style="height:260px;border-radius:14px"></div>';
    }
    btn.disabled = true;
    btn.textContent = "Checking…";
    try {
      const [products, data] = await Promise.all([
        !recheck && st.products ? st.products : listProducts(),
        kitDaysLedger(st.uid, addDays(firstDay(), -LOOK_BACK), st.to),
      ]);
      if (my !== st.seq || !dlg.isConnected) return;
      st.products = products;
      st.data = data;
      st.changed = changedKeys(before, sigs());
      draw();
      setStamp($("stamp"), !!before, st.changed.size, "day");
    } catch (err) {
      console.error("Kit days failed:", err);
      if (my !== st.seq || !dlg.isConnected) return;
      if (before) { stampFail($("stamp")); return; }
      box.innerHTML = `<div class="tm-empty is-error">${esc(err && err.code === "permission-denied"
        ? "Your access doesn't include this injector's kit." : "Couldn't load these days. Try again.")}</div>`;
    } finally {
      if (my === st.seq && dlg.isConnected) {
        box.classList.remove("is-busy");
        btn.disabled = false;
        btn.textContent = "Refresh";
      }
    }
  }

  // One line per product per day shown, to see what changed after Refresh
  function sigs() {
    const m = new Map();
    const from = firstDay();
    st.products.filter(isKitProduct).forEach((p) => buildDays(p.id, st.data)
      .forEach((r) => { if (r.key >= from) m.set(`${p.id}|${r.key}`, daySig(r)); }));
    return m;
  }

  function draw() {
    if (!st.data) return;
    const html = st.products.filter(isKitProduct).map(productHtml).join("");
    $("body").innerHTML = html || `<div class="tm-empty">Nothing recorded for ${esc(st.name || "this injector")} on these days.</div>`;
  }

  function productHtml(p) {
    const u = p.doseUnit || "units";
    const tol = tolOf(p);
    const days = buildDays(p.id, st.data, tol).filter((r) => r.key >= firstDay());
    const live = days.filter((r) => !r.quiet);
    if (!live.length) return "";
    const all = (pick) => r1(live.reduce((a, r) => a + pick(r), 0));
    const ofKind = (...k) => all((r) => sum(r.moves.filter((e) => k.includes(e.kind))));
    const used = all((r) => r.used), offKit = all((r) => r.offKit);
    const treatments = live.reduce((a, r) => a + r.uses.length, 0);
    const colleagues = ofKind("take-in", "take-out"), out = ofKind("kit-discard", "kit-return");
    const net = all((r) => (r.startDiff || 0) + (r.endDiff || 0));
    const toCheck = live.filter((r) => r.check).length;
    const left = days[days.length - 1].left;
    const max = Math.max(1, ...live.map((r) => r.used));
    const tile = (label, value, sub = "", tone = "") => `<div class="kdx-tile${tone ? ` is-${tone}` : ""}"><span>${esc(label)}</span>
      <b>${esc(value)}</b><small>${esc(sub)}</small></div>`;
    const shown = (st.quiet ? days : live).slice().reverse();
    const hidden = days.length - live.length;

    return `<section class="kdx-sec"><h4>${esc(p.name)}${tolNote(tol, u)}</h4>
      <div class="kdx-tiles">
        ${tile("Restocked", signed(ofKind("kit-take")), u, "in")}
        ${tile("Used on patients", fmt(used), `${treatments} treatment${treatments === 1 ? "" : "s"}${offKit ? ` · ${fmt(offKit)} more not from this kit` : ""}`)}
        ${colleagues ? tile("Colleagues", signed(colleagues), "taken or given") : ""}
        ${out ? tile("Discarded or returned", signed(out), u) : ""}
        ${tile(st.to === today ? "Should be in the kit now" : "Left at the end", left === null ? "—" : fmt(left), left === null ? "needs a count" : u)}
        ${tile("Not accounted for", net ? signed(net) : "0",
          toCheck ? `${toCheck} day${toCheck === 1 ? "" : "s"} to check`
            : !isOff(net) ? "every day adds up"
            : levelOf(net, tol) === "off" ? "each day is within range, but it adds up" : "within the accepted range",
          toCheck || levelOf(net, tol) === "off" ? "warn" : "ok")}
      </div>
      <div class="kdx-scroll"><table class="kdx-table">
        <thead><tr><th>Day</th><th class="n">Start</th><th class="n">In</th><th>Used on patients</th><th class="n">Other out</th>
          <th class="n">Should be left</th><th class="n">End</th><th>Check</th></tr></thead>
        <tbody>${shown.map((r) => dayHtml(r, u, max, p.id)).join("")}</tbody></table></div>
      ${hidden && !st.quiet ? `<p class="kdx-note">${hidden} day${hidden === 1 ? "" : "s"} with nothing recorded ${hidden === 1 ? "is" : "are"} hidden.</p>` : ""}
    </section>`;
  }


  function dayHtml(r, u, max, pid) {
    const open = st.open.has(r.key);
    const changed = st.changed.has(`${pid}|${r.key}`);
    const n = (v) => (v ? signed(v) : '<span class="kdx-dim">—</span>');
    const c = (x) => (x ? `<b>${fmt(x.value)}</b><small>${esc(timeOf(x.at))}</small>` : '<span class="kdx-dim">—</span>');
    return `<tr class="kdx-day${r.check ? " is-check" : ""}${open ? " is-open" : ""}${changed ? " is-changed" : ""}" data-day="${r.key}">
        <td><button type="button" class="kdx-dbtn" aria-expanded="${open}"><i>${open ? "▾" : "▸"}</i>${esc(rowDay(r.key))}</button></td>
        <td class="n">${c(r.start)}</td><td class="n is-in">${n(r.unitsIn)}</td>
        <td>${r.used ? `<span class="kdx-use"><b>${fmt(r.used)}</b><small>${r.patients} patient${r.patients === 1 ? "" : "s"}</small></span>
          <span class="kdx-bar"><i style="width:${Math.max(3, Math.round((r.used / max) * 100))}%"></i></span>` : '<span class="kdx-dim">—</span>'}</td>
        <td class="n">${n(r.unitsOut)}</td>
        <td class="n">${r.should === null ? '<span class="kdx-dim">—</span>' : fmt(r.should)}</td>
        <td class="n">${c(r.end)}</td><td>${flagsHtml(r)}</td></tr>
      ${open ? `<tr class="kdx-detail"><td colspan="8">${r.seq.length ? r.seq.map((x) => lineHtml(x, u, r, pid)).join("")
        : '<p class="kdx-note">Nothing recorded this day.</p>'}</td></tr>` : ""}`;
  }

  // Kit days → "1 vial not recorded?" → Record the missed restock
  async function fixVial(key) {
    const [pid, day, which] = key.split("|");
    const p = st.products.find((x) => x.id === pid);
    if (!p) return;
    const r = buildDays(pid, st.data, tolOf(p)).find((d) => d.key === day);
    const c = r && (which === "end" ? r.end : r.start);
    const n = r ? (which === "end" ? r.endVials : r.startVials) : 0;
    if (!c || !(n > 0)) return;
    if (await missedRestockDialog({ p, uid: st.uid, name: st.name, count: c, which, day, vials: n, staff })) load({ recheck: true });
  }

  function lineHtml(x, u, r, pid) {
    const balance = `<span class="kdx-bal">${x.bal === null ? "" : `${fmt(x.bal)} left`}</span>`;
    if (x.count) {
      const d = x.diff;
      const note = isOff(d) ? `${fmt(Math.abs(d))} ${esc(u)} ${d < 0 ? "fewer" : "more"} than expected${x.lvl === "ok" ? " (within the accepted range)" : ""}`
        : d === null ? "Nothing earlier to compare it with" : "Matches what was expected";
      const hints = [x.hint, (x.c.unknown || []).length
        ? `${x.c.unknown.length === 1 ? "Batch" : "Batches"} ${x.c.unknown.join(", ")} counted, but not in their kit records.` : ""].filter(Boolean);
      return `<div class="kdx-line is-count${x.lvl === "off" ? " is-off" : ""}"><span class="kdx-time">${esc(timeOf(x.c.at))}</span>
        <span class="kdx-main"><strong>${x.count}: ${fmt(x.c.value)} ${esc(u)}</strong>
          <small>${note}${x.c.batches.length ? ` · Batch ${esc(x.c.batches.join(", "))}` : ""}</small>
          ${hints.map((t) => `<small class="kdx-hint">${esc(t)}</small>`).join("")}
          ${x.c.said ? `<small class="kdx-said">${esc(saidText(x.c.said, st.name || "They", r.unit || "vial"))}</small>` : ""}
          ${canFix && x.vials > 0 ? `<button type="button" class="lh-btn kdx-fix" data-fixvial="${esc(`${pid}|${r.key}|${x.which}`)}">
            Record the missed restock</button>` : ""}
          ${canAll && x.lvl === "off" ? `<button type="button" class="lh-btn is-quiet kdx-fix" data-trace="${esc(`${pid}|${r.key}`)}">
            Trace</button>` : ""}</span><span></span>${balance}</div>`;
    }
    const e = x.e;
    let main = esc(e.text || "");
    if (e.kind === "use") {
      const who = e.patientId ? `<a href="#/patient/${encodeURIComponent(e.patientId)}" target="_blank" rel="noopener">${esc(e.patientName || "a patient")}</a>`
        : `<strong>${esc(e.patientName || "a patient")}</strong>`;
      const link = !e.submissionId ? "" : /^paper_/.test(e.submissionId)
        ? `https://drive.google.com/file/d/${encodeURIComponent(e.submissionId.slice(6))}/view` : `#/form-record/${encodeURIComponent(e.submissionId)}`;
      const form = esc(e.formName || "record");
      main = `${who} · ${link ? `<a href="${link}" target="_blank" rel="noopener">${form}</a>` : form}`;
    }
    // A time only means something when it was saved that day. Entered on another day (a correction, a paper record
    // typed in later): that day's date shows instead, and the tag says when it was really entered
    const ok = e.at instanceof Date && !isNaN(e.at);
    const sameDay = ok && dayKey(e.at) === r.key;
    const endAt = r.end && r.end.at instanceof Date && !isNaN(r.end.at) ? r.end.at : null;
    const when = e.paper || !ok ? "" : sameDay ? timeOf(e.at) : shortDay(dayKey(e.at));
    const tags = [
      e.batch && `Batch ${e.batch}`, e.paper && "Paper",
      !e.paper && ok && !sameDay && `Entered ${shortDay(dayKey(e.at))} at ${timeOf(e.at)}, for this day`,
      e.kind === "use" && sameDay && endAt && e.at > endAt && "Saved after the End of Day count, so it's counted before it",
      e.status && (e.status === "unconfirmed" ? "Waiting for confirmation" : e.status === "disputed" ? "Disputed" : "Confirmed"),
      e.short > 0 && `Saved short by ${fmt(e.short)}`,
      e.adjust && "Portal record corrected, the kit didn't change",
      e.fromOtherKit ? "From a colleague's kit" : e.countsInKit === false && `From the opened vial ${e.from === "shelf" ? "on the Shelf" : "in JT storage"}`,
    ].filter(Boolean).join(" · ");
    return `<div class="kdx-line${inKit(e) ? "" : " is-info"}"><span class="kdx-time">${esc(when)}</span>
      <span class="kdx-main">${main}${tags ? `<small>${esc(tags)}</small>` : ""}</span>
      <span class="kdx-amt ${e.units > 0 ? "is-in" : "is-out"}">${signed(e.units)}</span>${balance}</div>`;
  }

  load();
}
// What to say about one day. waiting: the label for a day still going
function flagsHtml(r, waiting = ["", "In progress"]) {
  const f = [];
  const gap = (label, n, lvl, vials = 0) => f.push(lvl === "ok"
    ? ["near", `${label}: ${fmt(Math.abs(n))} ${n < 0 ? "missing" : "extra"}, within range`]
    : [n < 0 ? "bad" : "warn", `${label}: ${fmt(Math.abs(n))} ${n < 0 ? "missing" : "extra"}${
      vials ? ` · ${vialWord(vials, r.unit || "vial")} not recorded?` : ""}`]);
  if (r.notInjecting) f.push(r.uses.length ? ["warn", "Said not injecting"] : ["", "Not injecting"]);
  if (r.startLvl) gap("Start", r.startDiff, r.startLvl, r.startVials);
  if (r.endLvl) gap("End", r.endDiff, r.endLvl, r.endVials);
  [r.start, r.end].forEach((c) => { if (c && c.said) f.push(["said", saidShort(c.said)]); });
  if (r.noStart) f.push(["warn", "No start count"]);
  if (r.noEnd) f.push(["warn", "No end count"]);
  if (!r.past && !r.end && !r.notInjecting && !r.quiet) f.push(waiting);
  if (!f.length && r.end) f.push(["ok", "✓ Adds up"]);
  return f.map(([t, l]) => `<span class="kdx-flag${t ? ` is-${t}` : ""}">${esc(l)}</span>`).join(" ");
}
// The window for Record the missed restock. Resolves true once it's saved.
const normB = (s) => String(s || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
const expText = (k) => (/^\d{4}-\d{2}-\d{2}$/.test(k || "") ? keyDate(k).toLocaleDateString("en-AU", { month: "short", year: "numeric" }) : "");
export async function missedRestockDialog({ p, uid, name, count, which, day, vials, staff }) {
  injectCss();
  let lots;
  try {
    lots = (await listLotsForProduct(p.id)).filter((l) => l.qty > 0 && !l.place && (l.loc === "shelf" || l.loc === "jt"));
  } catch (err) {
    console.error("Batches not loaded:", err);
    showToast("Couldn't load the Shelf and JT storage. Try again.");
    return false;
  }
  // The batch in their kit first, then the Shelf before JT storage
  // What the injector said, if they were asked: the place they named comes first
  const said = count.said && count.said.answer === "yes" ? count.said : null;
  const first = said && said.from === "jt" ? "jt" : "shelf";
  const want = new Set((count.batches || []).map(normB));
  const byLoc = (a, b) => (a.loc === first ? 0 : 1) - (b.loc === first ? 0 : 1);
  const byBatch = (a, b) => want.has(normB(b.batch)) - want.has(normB(a.batch));
  lots.sort((a, b) => (said ? byLoc(a, b) || byBatch(a, b) : byBatch(a, b) || byLoc(a, b)));
  const u = p.doseUnit || "units";
  const who = name || "This injector";
  const when = `${which === "end" ? "End" : "Start"} of Day count on ${rowDay(day)}${timeOf(count.at) ? ` at ${timeOf(count.at)}` : ""}`;

  return new Promise((resolve) => {
    let saved = false;
    const dlg = document.createElement("dialog");
    dlg.className = "lh-dialog kdx-mr";
    dlg.innerHTML = `<form class="lh-form" novalidate>
      <div class="lh-dialog-head"><h3>Record the missed restock</h3>
        <p>${esc(who)}'s ${esc(when)} was about ${esc(plural(vials, p.stockUnit))} (${fmt(vials * p.dosePer)} ${esc(u)})
          more than the records show.</p></div>
      ${count.said ? `<p class="kdx-said-box">${esc(saidText(count.said, who, p.stockUnit))}${count.said.from === "colleague"
        ? " If so, it didn't come off the Shelf or JT storage: accept both kits' differences in Count differences instead." : ""}</p>` : ""}
      ${lots.length ? `
        <label class="lh-field"><span class="lh-label">Where it came from</span>
          <select class="fb-select" name="lot">${lots.map((l, i) => `<option value="${i}">${esc([locLabel(l.loc),
            batchText(p, l.batch), expText(l.expiry) && `Exp ${expText(l.expiry)}`, `${plural(l.qty, p.stockUnit)} there`]
            .filter(Boolean).join(" · "))}</option>`).join("")}</select></label>
        <label class="lh-field"><span class="lh-label">How many</span>
          <div class="fe-num"><input class="fe-input" name="n" type="number" min="1" max="10" step="1" inputmode="numeric"
            value="${said && Number(said.n) > 0 ? Math.min(10, Number(said.n)) : vials}" />
            <span>${esc(unitPlural(p.stockUnit))}</span></div></label>
        <label class="lh-field"><span class="lh-label">What happened</span>
          <input name="note" maxlength="300" placeholder="e.g. Took one from the Shelf at lunch and forgot to record it"
            value="${esc(said ? saidText(said, who, p.stockUnit).slice(0, 300) : "")}" /></label>
        <p class="inv-hint">It comes off the place chosen and is logged as taken into ${esc(who)}'s kit just before that count,
          so the day adds up. Their kit record isn't topped up again: the count already has the vial. Opening counts done
          since then are corrected, and a Shelf investigation closes by itself once everything adds up.</p>`
        : `<p class="tb-none">There's no ${esc(p.name)} on the Shelf or in JT storage to take it from. Do a count first.</p>`}
      <p class="lh-error" role="alert" hidden></p>
      <div class="lh-actions">
        <button type="button" class="lh-btn is-quiet" data-act="cancel">Cancel</button>
        ${lots.length ? '<button type="submit" class="lh-btn is-primary">Record it</button>' : ""}
      </div></form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector("form");
    const err = dlg.querySelector(".lh-error");
    const fail = (t) => { err.textContent = t; err.hidden = false; };
    dlg.querySelector('[data-act="cancel"]').addEventListener("click", () => dlg.close());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      err.hidden = true;
      const f = form.elements;
      const n = parseInt(f.n.value, 10);
      if (!(n >= 1)) { fail("Enter how many (1 or more)."); return; }
      if (f.note.value.trim().length < 3) { fail("Add a note saying what happened."); f.note.focus(); return; }
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      btn.textContent = "Saving…";
      try {
        const res = await recordMissedRestock({
          staffUid: uid, staffName: name, product: p, lot: lots[Number(f.lot.value)], vials: n,
          at: count.at, dateKey: day, countId: count.countId, note: f.note.value,
        }, staff);
        saved = true;
        dlg.close();
        const bd = res.backdated || {};
        showToast([`Recorded: ${plural(n, p.stockUnit)} into ${who}'s kit.`,
          res.accepted ? "Their count difference was accepted." : "",
          bd.lines ? `${bd.lines} opening count line${bd.lines === 1 ? "" : "s"} corrected${
            bd.closed ? `, ${bd.closed} investigation${bd.closed === 1 ? "" : "s"} closed` : ""}.` : "",
          bd.skipped && bd.skipped.length ? `Already reviewed, so not changed: ${bd.skipped.join(", ")}.` : ""].filter(Boolean).join(" "));
      } catch (ex) {
        console.error("Missed restock not saved:", ex);
        fail(ex && ex.code === "permission-denied" ? "You need Manage inventory to do this."
          : ex && ex.message && !ex.code ? ex.message : "Couldn't save. Try again.");
        btn.disabled = false;
        btn.textContent = "Record it";
      }
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(saved); });
    dlg.showModal();
    const note = form.elements.note;
    if (note) note.focus();
  });
}
// Stock now: the Shelf found short at its last opening count, matched to injectors whose kit count went up by about
// a whole vial since the last opening count where the Shelf matched (a vial taken without being recorded).
// people: Map(uid → name). → Map(productId → { p, short, count, since, matched, leads, found, left })
export async function findMissedRestocks({ products, counts, people }) {
  const today = dayKey();
  const out = new Map();
  const want = [];
  const floor = keyDate(addDays(today, -45));
  products.filter(isKitProduct).forEach((p) => {
    const shelf = (c) => (c.lines || []).filter((l) => l.productId === p.id && l.loc === "shelf");
    const list = (counts || []).filter((c) => c.kind === "opening" && !c.superseded && c.at && shelf(c).length);   // newest first
    if (!list.length) return;
    const c0 = list[0];
    // Only differences still waiting: once one is accepted, explained, fixed or investigated, it's been dealt with
    const waiting = (l) => l.status === "open" || l.status === "investigating";
    const short = shelf(c0).filter(waiting).reduce((a, l) => a + (Number(l.system) || 0) - (Number(l.counted) || 0), 0);
    if (!(short > 0)) return;
    // Look back to the last count with nothing left to sort out
    const prev = list.slice(1).find((c) => shelf(c).every((l) => !waiting(l)));
    let since = prev ? prev.at : keyDate(addDays(today, -30));
    if (since < floor) since = floor;
    want.push({ p, short, c0, since, matched: !!prev, until: keyDate(addDays(c0.dateKey, 1)) });
  });
  if (!want.length) return out;
  const fromKey = addDays(dayKey(new Date(Math.min(...want.map((w) => w.since.getTime())))), -LOOK_BACK);
  const data = await kitBoardLedger(fromKey, today, people);
  want.forEach((w) => {
    const leads = [];
    data.people.forEach((x, uid) => buildDays(w.p.id, x.days, tolOf(w.p)).forEach((r) => {
      [["start", r.start, r.startVials], ["end", r.end, r.endVials]].forEach(([which, c, n]) => {
        if (!c || !(n > 0) || !(c.at instanceof Date) || c.at <= w.since || c.at >= w.until) return;
        leads.push({ uid, name: x.name, day: r.key, which, vials: n, count: c });
      });
    }));
    leads.sort((a, b) => a.count.at - b.count.at);
    const found = leads.reduce((a, l) => a + l.vials, 0);
    out.set(w.p.id, { p: w.p, short: w.short, count: w.c0, since: w.since, matched: w.matched, leads,
      found, left: Math.max(0, w.short - found) });
  });
  return out;
}

// The list under Stock now. Record it (data-lead="productId|index") is for Manage inventory.
export function missedLeadsHtml(m) {
  if (!m) return "";
  injectCss();   // also used on the Kits tab, where Kit days hasn't been opened yet
  const unit = m.p.stockUnit;
  const canFix = can("inventory.manage");
  const since = m.matched ? `since the last count with nothing left to sort out (${shortDay(dayKey(m.since))})` : `in the last ${m.since <= keyDate(addDays(dayKey(), -45)) ? 45 : 30} days`;
  const rows = m.leads.map((l, i) => `<li><span><b>${esc(l.name)}</b> · ${esc(rowDay(l.day))} ${l.which === "end" ? "End" : "Start"} of Day count${
    timeOf(l.count.at) ? ` (${esc(timeOf(l.count.at))})` : ""}: ${esc(plural(l.vials, unit))} not recorded${
    l.count.said ? ` <em class="kdx-said">${esc(saidShort(l.count.said))}</em>` : ""}</span>
    ${canFix ? `<button type="button" class="lh-btn kdx-fix" data-lead="${esc(`${m.p.id}|${i}`)}">Record it</button>` : ""}</li>`).join("");
  return `<div class="kdx-leads">
    <p><strong>Shelf ${esc(plural(m.short, unit))} short</strong> at the opening count ${esc(rowDay(m.count.dateKey) === "Today" ? "today" : `on ${rowDay(m.count.dateKey)}`)}, ${esc(since)}</p>
    ${rows ? `<ul>${rows}</ul>` : ""}
    ${m.left ? `<p class="kdx-leads-left">${esc(plural(m.left, unit))} still not explained${m.leads.length ? "" : ": no kit count went up by a whole vial"}.</p>`
      : `<p class="kdx-leads-ok">These kits explain it all. Record each one and the Shelf adds up.</p>`}
  </div>`;
}
// Inventory → Kits → Everyone's day: every injector's kit on one day, the ones still to count first.
export function openKitBoard({ staff, date = "" } = {}) {
  injectCss();
  const today = dayKey();
  const st = { key: date && date <= today ? date : today, people: null, staffMissing: false, data: null, seq: 0, changed: new Set(),
    counts: null, leads: null };
  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog kdx";
  dlg.innerHTML = `
    <div class="kdx-head"><div><h3>Everyone's day</h3><p>Every injector's kit on one day. Click a name to see each restock and patient.</p></div>
      <button type="button" class="hx-x" data-act="close" aria-label="Close">×</button></div>
    <div class="kdx-tools">
      <span class="kdx-nav"><button type="button" class="lh-btn is-quiet" data-act="prev" aria-label="Day before">‹</button>
        <input type="date" class="fe-input" data-f="date" max="${today}" value="${st.key}" aria-label="Day" />
        <button type="button" class="lh-btn is-quiet" data-act="next" aria-label="Day after">›</button></span>
      <button type="button" class="lh-btn is-quiet" data-act="today">Today</button>
      <span class="kdx-re"><small class="kdx-stamp" data-role="stamp"></small>
        <button type="button" class="lh-btn" data-act="refresh" title="Read every record again and recheck the numbers">Refresh</button></span>
    </div>
    <div data-role="body"></div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
  const body = dlg.querySelector('[data-role="body"]');

  function go(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key || "") || key > today) return;
    st.key = key;
    load();
  }
  dlg.addEventListener("change", (e) => { if (e.target.dataset.f === "date") go(e.target.value); });
  // Stock now → Record it
  async function recordLead(btn) {
    const [pid, i] = btn.dataset.lead.split("|");
    const m = st.leads && st.leads.get(pid);
    const l = m && m.leads[Number(i)];
    if (!l) return;
    btn.disabled = true;
    const saved = await missedRestockDialog({ p: m.p, uid: l.uid, name: l.name, count: l.count, which: l.which,
      day: l.day, vials: l.vials, staff });
    btn.disabled = false;
    if (saved) load({ recheck: true });
  }
  dlg.addEventListener("click", (e) => {
    const tr = e.target.closest("[data-trace]");
    if (tr) { openTrace(tr.dataset.trace, staff); return; }
    const ld = e.target.closest("[data-lead]");
    if (ld) { if (!ld.disabled) recordLead(ld); return; }
    const a = e.target.closest("[data-act]");
    if (a) {
      const act = a.dataset.act;
      if (act === "close") dlg.close();
      else if (act === "refresh") { if (!a.disabled) load({ recheck: true }); }
      else go(act === "today" ? today : addDays(st.key, act === "prev" ? -1 : 1));
      return;
    }
    const row = e.target.closest("[data-uid]");
    if (!row || !st.data) return;
    const x = st.data.people.get(row.dataset.uid);
    // The day shown and the next morning, both opened (a jump at the next Start of Day has its button there)
    openKitDays({ staff, canAll: true, staffUid: row.dataset.uid, name: x ? x.name : "", date: st.next || st.key,
      openKeys: [st.key, st.next].filter(Boolean) });
  });

  // Staff ticked as an injector, and anyone holding a kit
  async function loadPeople() {
    if (st.people) return st.people;
    const [res, kits] = await Promise.all([
      callApi({ action: "staffList" }).catch((err) => { console.warn("Staff list not loaded:", err); return null; }),
      listKits(),
    ]);
    const list = res && Array.isArray(res.staff) ? res.staff : null;
    const m = new Map();
    (list || []).filter((s) => s.name && (s.injector === true || s.carriesKit === true)).forEach((s) => m.set(String(s.id), s.name));
    kits.forEach((k) => { if (k.staffUid && !m.has(k.staffUid)) m.set(k.staffUid, k.staffName || "Unnamed"); });
    st.staffMissing = !list;
    if (list) st.people = m;   // not loaded: asked for again next time
    return m;
  }

  // recheck (Refresh): everything is read again, the staff list included, and the rows that changed are marked
  async function load({ recheck = false } = {}) {
    const my = ++st.seq;
    const key = st.key;
    dlg.querySelector('[data-f="date"]').value = key;
    dlg.querySelector('[data-act="next"]').disabled = key >= today;
    const btn = dlg.querySelector('[data-act="refresh"]');
    const stamp = dlg.querySelector('[data-role="stamp"]');
    const before = recheck && st.data ? boardSigs() : null;
    if (recheck) { st.people = null; body.classList.add("is-busy"); }
    else {
      st.data = null;
      st.changed = new Set();
      body.innerHTML = '<div class="skeleton" style="height:260px;border-radius:14px"></div>';
    }
    btn.disabled = true;
    btn.textContent = "Checking…";
    try {
      const people = await loadPeople();
      const next = key < today ? addDays(key, 1) : "";
      const [data, counts] = await Promise.all([
        kitBoardLedger(addDays(key, -LOOK_BACK), next || key, people),
        listCounts({ from: addDays(today, -60) }).catch((err) => { console.warn("Shelf counts not loaded:", err); return null; }),
      ]);
      // The Shelf shortfall, matched to kits that went up by a whole vial (Stock now)
      const leads = counts ? await findMissedRestocks({ products: data.products, counts, people })
        .catch((err) => { console.warn("Missed restocks not checked:", err); return null; }) : null;
      if (my !== st.seq || !dlg.isConnected) return;
      st.next = next;
      st.data = data;
      st.counts = counts;
      st.leads = leads;
      st.changed = changedKeys(before, boardSigs());
      draw();
      setStamp(stamp, !!before, st.changed.size, "row");
    } catch (err) {
      console.error("Everyone's day failed:", err);
      if (my !== st.seq || !dlg.isConnected) return;
      if (before) { stampFail(stamp); return; }
      body.innerHTML = `<div class="tm-empty is-error">${esc(err && err.code === "permission-denied"
        ? "Your access doesn't include everyone's kits." : "Couldn't load this day. Try again.")}</div>`;
    } finally {
      if (my === st.seq && dlg.isConnected) {
        body.classList.remove("is-busy");
        btn.disabled = false;
        btn.textContent = "Refresh";
      }
    }
  }


  const isWaiting = (r) => !r.end && !r.notInjecting;
  const isProblem = (r) => r.startLvl === "off" || r.endLvl === "off" || r.noStart || (r.notInjecting && r.uses.length > 0);
  const nextOff = (x) => !!(x.nx && x.nx.start && x.nx.startLvl === "off");
  // Still to count first, then anything that doesn't add up (that day or next morning), then the rest
  const rank = (x) => (!x.r.quiet && isWaiting(x.r) ? 0
    : nextOff(x) || (!x.r.quiet && isProblem(x.r)) ? 1 : x.r.quiet || x.r.notInjecting ? 3 : 2);
  // What their next opening count should be: the start expected (it includes anything before that count),
  // otherwise what's left after this day
  const expectOf = (x) => (x.nx && x.nx.start ? x.nx.startExpected : x.r.left);

  // One table per kit product, the people who still need to count first
  function boardGroups() {
    return st.data.products.filter(isKitProduct).map((p) => ({
      p,
      rows: [...st.data.people].map(([uid, x]) => {
        const days = buildDays(p.id, x.days, tolOf(p));
        return { uid, name: x.name, r: days.find((d) => d.key === st.key), nx: st.next ? days.find((d) => d.key === st.next) : null };
      })
        .filter((x) => x.r && (!x.r.quiet || (x.nx && x.nx.start)))
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "en-AU")),
    })).filter((g) => g.rows.length);
  }
  // One line per person per product, to see what changed after Refresh
  const boardSigs = () => new Map([
    ...boardGroups().flatMap((g) => g.rows.map((x) =>
      [`${g.p.id}|${x.uid}`, `${daySig(x.r)}|${x.nx && x.nx.start ? x.nx.start.value : ""}`])),
    // The Shelf and JT storage numbers above each product
    ...st.data.products.filter(isKitProduct).map((p) => {
      const c = lastShelfCount(st.counts, p.id);
      return [`stock|${p.id}`, [p.stock.shelf, p.stock.jt, c ? `${c.dateKey}|${c.counted}` : ""].join("|")];
    }),
  ]);

  function draw() {
    const groups = boardGroups();
    const rows = groups.flatMap((g) => g.rows);
    const who = (test) => new Set(rows.filter(test).map((x) => x.uid));
    const waiting = who((x) => !x.r.quiet && isWaiting(x.r));
    const problem = who((x) => !x.r.quiet && isProblem(x.r));
    const opening = who(nextOff);
    const live = who(() => true);
    const done = [...live].filter((id) => !waiting.has(id) && !problem.has(id) && !opening.has(id)).length;
    const quiet = [...st.data.people].filter(([uid]) => !live.has(uid)).map(([, x]) => x.name)
      .sort((a, b) => a.localeCompare(b, "en-AU"));
    const tile = (n, label, sub, tone) => `<div class="kdx-tile${n && tone ? ` is-${tone}` : ""}"><span>${esc(label)}</span>
      <b>${n}</b><small>${esc(sub)}</small></div>`;

    body.innerHTML = `
      ${st.staffMissing ? '<p class="kdx-note is-warn">The staff list didn\'t load, so someone with nothing recorded may be missing. Press Refresh.</p>' : ""}
      ${rows.length ? `<div class="kdx-tiles">
        ${tile(waiting.size, "No End of Day count", st.key === today ? "still to count" : "never counted", "warn")}
        ${tile(problem.size, "To check", "outside the accepted range, or no start count", "warn")}
        ${tile(opening.size, "Next opening didn't match", st.next ? `${st.next === today ? "this morning's" : "next day's"} count` : "shows tomorrow", "warn")}
        ${tile(done, "All done", "adds up, or not injecting", "ok")}
      </div>
      <p class="kdx-note is-plain"><strong>Expect next opening</strong> is the End of Day count plus anything recorded after it
        (or what the records say is left, if there's no end count). <strong>Next opening</strong> is the Start of Day count compared with it.</p>
      ${groups.map(groupHtml).join("")}`
      : '<div class="tm-empty">No kit activity recorded on this day.</div>'}
      ${quiet.length ? `<p class="kdx-note"><strong>Nothing recorded:</strong> ${esc(quiet.join(", "))}</p>` : ""}`;
  }

  function nextCell(x) {
    if (!st.next) return '<span class="kdx-dim">Tomorrow</span>';
    const nx = x.nx;
    if (!nx || !nx.start) {
      return `<span class="kdx-dim">${nx && nx.notInjecting ? "Not injecting" : st.next === today ? "Not counted yet" : "Not counted"}</span>`;
    }
    const d = nx.startDiff;
    const flag = d === null ? '<span class="kdx-flag">Nothing to compare</span>'
      : nx.startLvl === "ok" ? `<span class="kdx-flag is-near">${fmt(Math.abs(d))} ${d < 0 ? "missing" : "extra"}, within range</span>`
      : isOff(d) ? `<span class="kdx-flag is-${d < 0 ? "bad" : "warn"}"${nx.startHint ? ` title="${esc(nx.startHint)}"` : ""}>${fmt(Math.abs(d))} ${
        d < 0 ? "missing" : "extra"}${nx.startVials ? ` · ${vialWord(nx.startVials, nx.unit || "vial")} not recorded?` : ""}</span>`
      : '<span class="kdx-flag is-ok">✓ Matches</span>';
    return `<b>${fmt(nx.start.value)}</b> ${flag}<small>${esc(timeOf(nx.start.at))}</small>${
      nx.start.said ? `<small class="kdx-said">${esc(saidShort(nx.start.said))}</small>` : ""}`;
  }
  // Stock now, above each product: the last opening count of the Shelf, and the Shelf and JT storage in the portal now
  function stockStrip(p) {
    const per = Number(p.dosePer) || 0;
    const u = p.doseUnit || "units";
    const qty = (n) => `<b>${esc(plural(n, p.stockUnit))}</b>${per ? `<small>${fmt(n * per)} ${esc(u)}</small>` : ""}`;
    const c = lastShelfCount(st.counts, p.id);
    const off = !!c && (c.counted !== c.system || c.batchOff);
    const todo = off && c.open;   // a difference still waiting to be sorted out
    const when = c ? [c.dateKey === today ? "today" : rowDay(c.dateKey), timeOf(c.at) && `at ${timeOf(c.at)}`,
      c.by && `by ${c.by}`].filter(Boolean).join(" ") : "";
    const counted = st.counts === null ? "<b>—</b><small>Couldn't load the counts. Press Refresh.</small>"
      : !c ? "<b>—</b><small>No opening count in the last 60 days</small>"
      : `${qty(c.counted)}<small>Counted ${esc(when)}</small>
        <small class="kdx-sc-flag">${!off ? "✓ Matched digital" : `${c.counted === c.system
          ? "Total matched, but the batches didn't" : `Digital said ${esc(String(c.system))} then`}${todo ? "" : " · sorted since"}`}</small>`;
    const card = (label, inner, tone = "") => `<div class="kdx-sc${tone ? ` is-${tone}` : ""}"><span>${esc(label)}</span>${inner}</div>`;
    return `<div class="kdx-stock${st.changed.has(`stock|${p.id}`) ? " is-changed" : ""}">
      <div class="kdx-stock-top"><span class="kdx-stock-h">Stock now</span>
        <button type="button" class="lh-btn is-quiet kdx-fix" data-trace="${esc(`${p.id}|${st.key}`)}"
          title="Every place it's kept: what's really missing, and what only moved without being recorded">Trace</button></div>
      <div class="kdx-stock-g">
        ${card("Shelf · counted", counted, c ? (todo ? "warn" : "ok") : "")}
        ${card("Shelf · digital", `${qty(p.stock.shelf)}<small>In the portal now</small>`)}
        ${card("JT storage", `${qty(p.stock.jt)}<small>In the portal now</small>`)}
      </div>${missedLeadsHtml(st.leads && st.leads.get(p.id))}</div>`;
  }

  function groupHtml({ p, rows }) {
    const u = p.doseUnit || "units";
    const max = Math.max(1, ...rows.map((x) => x.r.used));
    const all = (pick) => r1(rows.reduce((a, x) => a + (pick(x) || 0), 0));
    const dim = '<span class="kdx-dim">—</span>';
    const n = (v) => (v ? signed(v) : dim);
    const c = (x) => (x ? `<b>${fmt(x.value)}</b><small>${esc(timeOf(x.at))}</small>` : dim);
    const counted = rows.filter((x) => x.nx && x.nx.start);
    const row = (x) => {
      const r = x.r;
      const exp = expectOf(x);
      return `<tr class="kdx-day${rank(x) < 2 ? " is-check" : ""}${st.changed.has(`${p.id}|${x.uid}`) ? " is-changed" : ""}" data-uid="${esc(x.uid)}">
      <td><button type="button" class="kdx-dbtn">${esc(x.name)}</button></td>
      <td class="n">${c(r.start)}</td><td class="n is-in">${n(r.unitsIn)}</td>
      <td>${r.used ? `<span class="kdx-use"><b>${fmt(r.used)}</b><small>${r.patients} patient${r.patients === 1 ? "" : "s"}</small></span>
        <span class="kdx-bar"><i style="width:${Math.max(3, Math.round((r.used / max) * 100))}%"></i></span>` : dim}</td>
      <td class="n">${n(r.unitsOut)}</td><td class="n">${r.should === null ? dim : fmt(r.should)}</td>
      <td class="n">${c(r.end)}</td>
      <td>${r.quiet ? '<span class="kdx-flag">Nothing that day</span>' : flagsHtml(r, ["warn", "Waiting for End of Day"])}</td>
      <td class="n kdx-exp">${exp === null ? dim : `<b>${fmt(exp)}</b><small>${r.end ? "from End of Day" : "from the records"}</small>`}</td>
      <td>${nextCell(x)}</td></tr>`;
    };
    return `<section class="kdx-sec"><h4>${esc(p.name)} <small>(${esc(u)})</small>${tolNote(tolOf(p), u)}</h4>
      ${stockStrip(p)}
      <div class="kdx-scroll"><table class="kdx-table kdx-wide">
        <thead><tr><th>Injector</th><th class="n">Start</th><th class="n">In</th><th>Used on patients</th><th class="n">Other out</th>
          <th class="n">Should be left</th><th class="n">End</th><th>Check</th><th class="n">Expect next opening</th><th>Next opening</th></tr></thead>
        <tbody>${rows.map(row).join("")}</tbody>
        <tfoot><tr><td>Everyone</td><td></td><td class="n">${n(all((x) => x.r.unitsIn))}</td><td>${fmt(all((x) => x.r.used))}</td>
          <td class="n">${n(all((x) => x.r.unitsOut))}</td><td class="n">${fmt(all((x) => x.r.should))}</td><td></td><td></td>
          <td class="n">${fmt(all(expectOf))}</td>
          <td>${counted.length ? `${fmt(counted.reduce((a, x) => a + x.nx.start.value, 0))} counted` : ""}</td></tr></tfoot>
      </table></div></section>`;
  }

  load();
}

function injectCss() {
  if (document.getElementById("kdx-css")) return;
  const s = document.createElement("style");
  s.id = "kdx-css";
  s.textContent = `
.lh-dialog.kdx{width:min(1060px,96vw);max-width:none;max-height:92vh;overflow:auto;padding:20px}
.kdx-head{display:flex;justify-content:space-between;gap:12px;margin-bottom:12px}
.kdx-head h3{margin:0;font-size:18px}.kdx-head p{margin:2px 0 0;font-size:13px;color:#64748b}
.kdx-tools{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin-bottom:14px}
.kdx-seg{display:inline-flex;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden}
.kdx-seg button{border:0;background:#fff;padding:8px 12px;font:inherit;font-size:13px;color:#475569;cursor:pointer}
.kdx-seg button+button{border-left:1px solid #e2e8f0}
.kdx-seg button.is-on{background:#0f766e;color:#fff;font-weight:600}
.kdx-nav{display:inline-flex;align-items:center;gap:8px;font-size:13.5px}
.kdx-sec+.kdx-sec{margin-top:24px}.kdx-sec h4{margin:0 0 10px;font-size:15px}
.kdx-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px}
.kdx-tile{padding:10px 14px;border:1px solid #e5e7eb;border-radius:12px;background:#f8fafc}
.kdx-tile span,.kdx-tile small{display:block;font-size:12px;color:#64748b}
.kdx-tile b{font-size:22px;color:#0f172a}.kdx-tile.is-in b{color:#0f766e}
.kdx-tile.is-ok{background:#f0fdf4;border-color:#bbf7d0}.kdx-tile.is-warn{background:#fffbeb;border-color:#fde68a}
.kdx-scroll{overflow-x:auto;border:1px solid #e5e7eb;border-radius:12px}
.kdx-table{width:100%;min-width:780px;border-collapse:collapse;font-size:13.5px}
.kdx-table th{padding:9px 12px;background:#f8fafc;color:#64748b;font-size:12px;font-weight:600;text-align:left;white-space:nowrap}
.kdx-table td{padding:9px 12px;border-top:1px solid #eef0f3;vertical-align:middle}
.kdx-table .n{text-align:right}.kdx-table td small{display:block;font-size:11.5px;color:#94a3b8}
.kdx-day{cursor:pointer}.kdx-day:hover{background:#f8fafc}.kdx-day.is-check{box-shadow:inset 3px 0 0 #f59e0b}
.kdx-dbtn{border:0;background:none;padding:0;font:inherit;font-weight:600;color:#0f172a;cursor:pointer;white-space:nowrap}
.kdx-dbtn i{display:inline-block;width:16px;font-style:normal;color:#94a3b8}
.kdx-use{display:flex;align-items:baseline;gap:8px}
.kdx-bar{display:block;height:5px;margin-top:4px;border-radius:99px;background:#eef2f6;overflow:hidden}
.kdx-bar i{display:block;height:100%;border-radius:99px;background:#14b8a6}
.kdx-dim{color:#cbd5e1}.is-in{color:#0f766e}.kdx-amt.is-out{color:#b45309}
.kdx-flag{display:inline-block;margin:1px 0;padding:2px 9px;border-radius:99px;background:#f1f5f9;color:#475569;font-size:11.5px;font-weight:600;white-space:nowrap}
.kdx-flag.is-ok{background:#dcfce7;color:#166534}.kdx-flag.is-warn{background:#fef3c7;color:#92400e}.kdx-flag.is-bad{background:#fee2e2;color:#b91c1c}
.kdx-flag.is-near{background:#e0f2fe;color:#075985}
.kdx-table td small.kdx-hint{color:#92400e;font-weight:600;margin-top:2px}
.kdx-detail>td{background:#f8fafc;padding:8px 14px 12px}
.kdx-line{display:grid;grid-template-columns:72px minmax(0,1fr) 70px 80px;gap:10px;align-items:center;padding:7px 0;border-top:1px solid #e9edf2}
.kdx-line:first-child{border-top:0}.kdx-line.is-info{opacity:.65}
.kdx-line.is-count{margin:2px -8px;padding:8px;border-radius:8px;background:#ecfdf5}.kdx-line.is-count.is-off{background:#fef2f2}
.kdx-time,.kdx-bal{font-size:12px;color:#64748b}.kdx-amt{text-align:right;font-weight:700}.kdx-bal{text-align:right}
.kdx-note{margin:8px 0 0;font-size:12.5px;color:#64748b}
.kdx-note.is-warn{margin:0 0 10px;color:#92400e}
.kdx-note.is-plain{margin:0 0 12px}
.kdx-table.kdx-wide{min-width:1040px}
.kdx-exp{background:#f0fdfa}
.kdx-sec h4 small{font-weight:400;color:#64748b}
.kdx-table tfoot td{border-top:2px solid #e2e8f0;background:#f8fafc;font-weight:700}
.kdx-re{margin-left:auto;display:inline-flex;align-items:center;gap:10px}
.kdx-stamp{font-size:12px;color:#64748b}
.kdx-stamp.is-new{color:#b45309;font-weight:600}
.kdx-stamp.is-bad{color:#b91c1c}
.kdx [data-role="body"].is-busy{opacity:.55;pointer-events:none;transition:opacity .15s}
.kdx-day.is-changed>td{background:#fffbeb}
.kdx-day.is-changed>td:first-child::after{content:"Changed";margin-left:8px;padding:1px 7px;border-radius:99px;background:#fde68a;color:#92400e;font-size:11px;font-weight:600}
.kdx-stock{margin:0 0 12px;padding:10px;border:1px solid #e5e7eb;border-radius:12px;background:#fff}
.kdx-stock.is-changed{background:#fffbeb;border-color:#fde68a}
.kdx-stock-h{display:block;margin:0 0 8px;font-size:11.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#64748b}
.kdx-stock-g{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px}
.kdx-sc{padding:8px 12px;border-radius:10px;background:#f8fafc;border:1px solid #eef0f3}
.kdx-sc span,.kdx-sc small{display:block;font-size:12px;color:#64748b}
.kdx-sc b{display:block;font-size:18px;color:#0f172a}
.kdx-sc.is-ok{background:#f0fdf4;border-color:#bbf7d0}
.kdx-sc.is-warn{background:#fffbeb;border-color:#fde68a}
.kdx-sc .kdx-sc-flag{font-weight:600}
.kdx-sc.is-ok .kdx-sc-flag{color:#166534}
.kdx-sc.is-warn .kdx-sc-flag{color:#92400e}
.kdx-fix{margin-top:6px;padding:5px 12px;font-size:12.5px}
.lh-dialog.kdx-mr{width:min(520px,94vw)}
.kdx-leads{margin-top:8px;padding:10px 12px;border-radius:10px;background:#fffbeb;border:1px solid #fde68a;font-size:13px;color:#0f172a}
.kdx-leads p{margin:0}
.kdx-leads ul{list-style:none;margin:8px 0 0;padding:0}
.kdx-leads li{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 0;border-top:1px solid #fde68a}
.kdx-leads li .kdx-fix{margin-top:0;flex:none}
.kdx-leads .kdx-leads-left{margin-top:8px;color:#92400e;font-weight:600}
.kdx-leads .kdx-leads-ok{margin-top:8px;color:#166534;font-weight:600}
.kdx-stock-top{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px}
.kdx-stock-top .kdx-stock-h{margin:0}
.kdx-stock-top .kdx-fix{margin-top:0}
.kdx-fix+.kdx-fix{margin-left:6px}
.kdx-flag.is-said{background:#ede9fe;color:#5b21b6}
.kdx-said,.kdx-table td small.kdx-said{display:block;margin-top:2px;color:#5b21b6;font-size:12px;font-weight:600}
.kdx-leads em.kdx-said{display:inline;font-style:normal}
.kdx-said-box{margin:0 0 10px;padding:10px 12px;border-radius:10px;background:#f5f3ff;border:1px solid #ddd6fe;color:#4c1d95;font-size:13.5px}`;
  document.head.appendChild(s);
}
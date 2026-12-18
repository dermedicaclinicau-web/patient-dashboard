// Inventory → Kits → Trace: one kit product across every place it's kept (the Shelf, JT storage and each injector's kit),
// from one count to the next. Whether anything really left the clinic or only moved without being recorded, where and
// when each difference appeared, the likely causes the portal can check on its own, and each batch's trail.
import { listProducts, listKits, isKitProduct, kitBoardLedger, productLedger, listMoves, listLotsForProduct,
  listAllLoans, listUsageBetween, listUnrecordedTreatments, dayKey, plural, unitPlural } from "./inventory-api.js";
import { callApi } from "./appointments.js";
import { can } from "./perms.js";
import { showToast } from "./utils.js";
import { buildDays, tolOf, missedRestockDialog, saidText } from "./kit-days.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const fmt = (n) => String(r1(n));
const isOff = (n) => n !== null && n !== undefined && Math.abs(n) >= 0.05;
const signed = (n) => (!isOff(n) ? "0" : `${n > 0 ? "+" : "−"}${fmt(Math.abs(n))}`);
const isKey = (k) => /^\d{4}-\d{2}-\d{2}$/.test(k || "");
const keyDate = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = keyDate(k); d.setDate(d.getDate() + n); return dayKey(d); };
const noon = (k) => { const d = keyDate(k); d.setHours(12); return d; };
const dayText = (k) => (k === dayKey() ? "Today" : keyDate(k).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }));
const timeOf = (d) => (d instanceof Date && !isNaN(d) ? d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" }) : "");
const whenText = (at, key) => [dayText(key || dayKey(at)), timeOf(at)].filter(Boolean).join(" ");
const expText = (k) => (isKey(k) ? keyDate(k).toLocaleDateString("en-AU", { month: "short", year: "numeric" }) : "");
const normB = (s) => String(s || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
const spanOf = (from, to) => Math.round((keyDate(to) - keyDate(from)) / 864e5) + 1;
const LOOK_BACK = 7;    // days read before the period, so its first kit count has something to compare with
const MAX_DAYS = 45;    // the longest period (kit records are read day by day)
const KIT_SIDE = /^(Taken into kit|Returned from kit)$/;   // shown once, on the kit's side
const LOAN_TEXT = { unconfirmed: "still waiting for confirmation", disputed: "disputed" };
const where = (pl) => (pl.id === "shelf" ? "the Shelf" : "JT storage");

/* ---------- Working it out (no reads here: everything is passed in) ---------- */

function analyse({ p, ledger, board, moves, lots, kits, loans, usage, booked, from, to }) {
  const tol = tolOf(p);
  const per = Number(p.dosePer) || 0;
  const u = p.doseUnit || "units";
  const slack = r1(per * 0.1 + tol.short + tol.over);   // how close two differences need to be to count as the same stock
  const places = [];
  const timeline = [];
  const push = (t) => timeline.push({ untimed: false, ...t });

  // 1. The Shelf and JT storage, from the opening counts (Day by day's numbers, shown in units)
  [["shelf", "Shelf"], ["jt", "JT storage"]].forEach(([loc, name]) => {
    const counts = ledger.days.filter((x) => x.key >= from && x.key <= to && x.locs[loc].count)
      .map((x) => ({ key: x.key, ...x.locs[loc].count }));
    const steps = counts.slice(1).map((c, i) => {
      const ch = c.diff - counts[i].diff;   // the difference that appeared since the count before
      return { at: c.at, key: c.key, prevAt: counts[i].at, units: r1(ch * per), vials: ch };
    });
    const first = counts[0], last = counts[counts.length - 1], two = counts.length > 1;
    const pl = {
      id: loc, name, kind: "store", counts: counts.length, steps,
      first: first ? { key: first.key, at: first.at, units: r1(first.counted * per) } : null,
      last: two ? { key: last.key, at: last.at, units: r1(last.counted * per) } : null,
      recorded: two ? r1((last.expected - first.expected) * per) : null,
      unexplained: two ? r1((last.diff - first.diff) * per) : null,
    };
    steps.forEach((s) => { s.pl = pl; });
    places.push(pl);
    counts.forEach((c, i) => {
      const s = i ? steps[i - 1] : null;
      push({
        at: c.at, key: c.key, place: name, kind: "count", off: !!s && isOff(s.units),
        text: `Opening count: ${plural(c.counted, p.stockUnit)}${c.by ? ` by ${c.by}` : ""}${!s ? " (where this period starts)"
          : isOff(s.units) ? `, ${plural(Math.abs(s.vials), p.stockUnit)} ${s.vials < 0 ? "fewer" : "more"} than recorded since the count before`
          : ", adds up with the count before"}`,
        amt: !s ? "" : isOff(s.units) ? signed(s.units) : "✓", units: s ? s.units : 0,
      });
    });
    ledger.days.forEach((x) => {
      if (x.key < from || x.key > to) return;
      x.events.forEach((e) => {
        if (e.kind === "fix" || KIT_SIDE.test(e.label)) return;
        const n = e.lines.filter((l) => l.loc === loc).reduce((a, l) => a + l.delta, 0);
        if (!n) return;
        const timed = e.at instanceof Date && e.timed;
        push({ at: timed ? e.at : noon(x.key), untimed: !timed, key: x.key, place: name, kind: "move",
          text: `${[e.label, e.note].filter(Boolean).join(" · ").slice(0, 160)}${e.undone ? " (undone)" : ""}`,
          units: r1(n * per), amt: signed(r1(n * per)) });
      });
    });
  });

  // 2. Each injector's kit, from their Start and End of Day counts (Kit days' numbers)
  const kitPlaces = [];
  board.people.forEach((x, uid) => {
    const days = buildDays(p.id, x.days, tol);
    const inRange = days.filter((r) => r.key >= from && r.key <= to);
    const counts = [];
    inRange.forEach((r) => {
      if (r.start) counts.push({ which: "start", key: r.key, c: r.start, diff: r.startDiff, lvl: r.startLvl, vials: r.startVials, expected: r.startExpected });
      if (r.end) counts.push({ which: "end", key: r.key, c: r.end, diff: r.endDiff, lvl: r.endLvl, vials: r.endVials, expected: r.should });
    });
    if (!counts.length && !inRange.some((r) => r.uses.length || r.moves.length)) return;
    const name = `${x.name}'s kit`;
    const steps = counts.slice(1).map((k, i) => ({ at: k.c.at, key: k.key, prevAt: counts[i].c.at, units: r1(k.diff || 0), k }));
    const two = counts.length > 1;
    const unexplained = two ? r1(steps.reduce((a, s) => a + s.units, 0)) : null;
    const first = counts[0], last = counts[counts.length - 1];
    const pl = {
      id: uid, name, person: x.name, kind: "kit", counts: counts.length, steps,
      first: first ? { key: first.key, at: first.c.at, units: first.c.value } : null,
      last: two ? { key: last.key, at: last.c.at, units: last.c.value } : null,
      recorded: two ? r1(last.c.value - first.c.value - unexplained) : null, unexplained,
      missing: inRange.filter((r) => r.noStart || r.noEnd),
      unknown: counts.flatMap((k) => (k.c.unknown || []).map((b) => ({ batch: b, key: k.key, which: k.which }))),
    };
    steps.forEach((s) => { s.pl = pl; });
    kitPlaces.push(pl);
    counts.forEach((k, i) => {
      const off = i > 0 && isOff(k.diff);
      push({
        at: k.c.at, key: k.key, place: name, kind: "count", off: off && k.lvl === "off", near: off && k.lvl === "ok",
        text: `${k.which === "end" ? "End" : "Start"} of Day count: ${fmt(k.c.value)} ${u}${i === 0 ? " (where this period starts)"
          : k.expected === null ? "" : `, the records said ${fmt(k.expected)}${off && k.lvl === "ok" ? " (within range)" : ""}`}${
          k.c.said ? ` · ${saidText(k.c.said, x.name, p.stockUnit)}` : ""}`,
        amt: i === 0 ? "" : off ? signed(k.diff) : "✓", units: i ? r1(k.diff || 0) : 0,
      });
    });
    inRange.forEach((r) => {
      r.moves.forEach((e) => push({ at: e.at instanceof Date ? e.at : noon(r.key), untimed: !(e.at instanceof Date), key: r.key,
        place: name, kind: "move", text: e.text, units: r1(e.units), amt: signed(e.units) }));
      if (r.uses.length) {
        const at = r.uses.reduce((m, e) => (e.at instanceof Date && (!m || e.at > m) ? e.at : m), null);
        push({ at: at || noon(r.key), untimed: !at, key: r.key, place: name, kind: "use",
          text: `Used on ${plural(r.patients, "patient")} (${plural(r.uses.length, "treatment record")})`,
          units: -r.used, amt: signed(-r.used) });
      }
    });
  });
  kitPlaces.sort((a, b) => a.person.localeCompare(b.person, "en-AU"));
  places.push(...kitPlaces);
  timeline.sort((a, b) => (a.at || 0) - (b.at || 0));

  // 3. Differences that are the same stock seen from two places
  const gaps = places.flatMap((pl) => pl.steps.filter((s) => Math.abs(s.units) >= per * 0.5));
  const taken = new Set();
  const pairs = [];
  const dayEnd = (k) => keyDate(addDays(k, 1));
  gaps.filter((g) => g.pl.kind === "store").sort((a, b) => a.at - b.at).forEach((g) => {
    if (taken.has(g)) return;
    // Anywhere else that went the other way, between this place's count before and the end of this count's day
    const cands = gaps.filter((k) => !taken.has(k) && k.pl !== g.pl && Math.sign(k.units) === -Math.sign(g.units)
      && k.at > g.prevAt && k.at < dayEnd(g.key))
      .sort((a, b) => Math.abs(a.at - g.at) - Math.abs(b.at - g.at));
    const pick = [];
    let sum = 0;
    for (const k of cands) {
      if (Math.abs(g.units + sum) <= slack) break;
      if (Math.abs(sum + k.units) <= Math.abs(g.units) + slack) { pick.push(k); sum += k.units; }
    }
    if (pick.length && Math.abs(g.units + sum) <= slack * pick.length) {
      taken.add(g);
      pick.forEach((k) => taken.add(k));
      pairs.push({ from: g, to: pick });
    }
  });
  // One kit down and another up by about the same, within a day and a half: handed over without being recorded
  gaps.filter((g) => g.pl.kind === "kit" && g.units < 0 && !taken.has(g)).forEach((g) => {
    const k = gaps.find((x) => !taken.has(x) && x.pl.kind === "kit" && x.pl !== g.pl && x.units > 0
      && Math.abs(x.at - g.at) <= 36 * 3600e3 && Math.abs(x.units + g.units) <= slack);
    if (k) { taken.add(g); taken.add(k); pairs.push({ from: g, to: [k], kitKit: true }); }
  });
  pairs.forEach((pr) => {
    const a = pr.from, b = pr.to[0];
    if (pr.kitKit) {
      pr.what = `Handed from ${a.pl.person} to ${b.pl.person} without being recorded`;
      pr.hint = "If that's what happened, accept both differences in Reporting → Count differences, with a note.";
    } else if (b.pl.kind === "store") {
      pr.what = `Moved between ${where(a.pl)} and ${where(b.pl)} without being recorded`;
      pr.hint = "Record the move in the product's window (Move Shelf ⇄ JT).";
    } else if (a.units < 0) {
      pr.what = `Taken from ${where(a.pl)} into ${pr.to.length > 1 ? "these kits" : `${b.pl.person}'s kit`} without being recorded`;
      pr.hint = "";
    } else {
      pr.what = `Put back on ${where(a.pl)} from ${pr.to.length > 1 ? "these kits" : `${b.pl.person}'s kit`} without being recorded`;
      pr.hint = "Ask them to record it as a return from their kit.";
    }
  });

  // 4. The likely causes the portal can check
  const causes = [];
  const add = (ok, title, rows = [], note = "") => causes.push({ ok, title, rows, note });
  add(!pairs.length, pairs.length ? `Stock moved between places without being recorded: ${plural(pairs.length, "match")} found (above)`
    : "Stock moved between places without being recorded: none found");

  if (booked === null) add(null, "Booked treatments with no treatment record: couldn't be checked");
  else if (!booked.configured) {
    add(null, "Booked treatments with no treatment record: can't be checked yet", [],
      `Link the services that use ${p.name} in Inventory → Service links, and Trace checks every booking for them.`);
  } else {
    add(!booked.items.length, booked.items.length
      ? `Booked treatments with no treatment record: ${booked.items.length}` : "Booked treatments with no treatment record: none",
      booked.items.map((b) => ({ text: `${dayText(b.dateKey)}${b.time ? ` ${b.time}` : ""} · ${b.patientName || "A patient"}${
        b.staff ? ` · ${b.staff}` : ""} · ${b.services.join(", ")}`, href: b.patientId ? `#/patient/${encodeURIComponent(b.patientId)}` : "" })),
      booked.items.length ? "Units used on a patient but never recorded make a kit short. Open each patient and check their record." : "");
  }

  const unknown = kitPlaces.flatMap((pl) => pl.unknown.map((x) => ({
    text: `Batch ${x.batch} counted in ${pl.name} at the ${x.which === "end" ? "End" : "Start"} of Day on ${dayText(x.key)}, but it isn't in their kit records` })));
  add(!unknown.length, unknown.length ? `Batches counted in a kit that aren't in its records: ${unknown.length}`
    : "Batches counted in a kit that aren't in its records: none", unknown,
    unknown.length ? "A batch that turns up in a kit without being taken in usually came off the Shelf or from a colleague." : "");

  const mis = [];
  places.forEach((pl) => pl.steps.forEach((s, i) => {
    const n = pl.steps[i + 1];
    if (n && Math.abs(s.units) > slack && Math.abs(s.units + n.units) <= slack) {
      mis.push({ text: `${pl.name}: ${signed(s.units)} ${u} at ${whenText(s.at, s.key)}, then ${signed(n.units)} at ${whenText(n.at, n.key)}` });
    }
  }));
  add(!mis.length, mis.length ? `Counts put right by the next count (a miscount, not a loss): ${mis.length}`
    : "Counts put right by the next count: none", mis);

  if (loans === null) add(null, "Units taken from a colleague: couldn't be checked");
  else {
    const lo = loans.filter((l) => l.productId === p.id && l.createdAt && l.createdAt >= keyDate(from)
      && l.createdAt < keyDate(addDays(to, 1)) && l.status !== "confirmed");
    add(!lo.length, lo.length ? `Units taken from a colleague, not confirmed: ${lo.length}` : "Units taken from a colleague, not confirmed: none",
      lo.map((l) => ({ text: `${l.toName || "Someone"} took ${fmt(l.units)} ${u} from ${l.fromName || "a colleague"}, ${
        whenText(l.createdAt)}: ${LOAN_TEXT[l.status] || l.status}` })));
  }

  if (usage === null) add(null, "Treatment records saved short: couldn't be checked");
  else {
    const sh = [];
    usage.forEach((x) => {
      if (x.resolved === true) return;
      (x.lines || []).forEach((l) => {
        if (l.productId !== p.id || !(Number(l.short) > 0)) return;
        sh.push({ text: `${x.patientName || "A patient"} · ${x.formName || "treatment record"} · ${
          dayText(isKey(x.recordDate) ? x.recordDate : dayKey(x.at))}: saved short by ${fmt(l.short)} ${u}${x.by ? ` (${x.by})` : ""}` });
      });
    });
    add(!sh.length, sh.length ? `Treatment records saved short: ${sh.length}` : "Treatment records saved short: none", sh,
      sh.length ? "The kit didn't have what the record says was given, so the record and the kit don't agree yet." : "");
  }

  const gapsN = kitPlaces.flatMap((pl) => pl.missing.map((r) => ({
    text: `${pl.person}: no ${r.noStart && r.noEnd ? "Start or End" : r.noStart ? "Start" : "End"} of Day count on ${dayText(r.key)}` })));
  add(!gapsN.length, gapsN.length ? `Days without a kit count: ${gapsN.length}` : "Days without a kit count: none", gapsN,
    gapsN.length ? "A missing count joins two days together, so a difference can't be pinned to one of them." : "");

  // 5. Is anything really missing?
  const compared = places.filter((pl) => pl.unexplained !== null);
  const total = r1(compared.reduce((a, pl) => a + pl.unexplained, 0));
  const kitsN = Math.max(1, compared.filter((pl) => pl.kind === "kit").length);
  const fine = total < 0 ? -total <= tol.short * kitsN + per * 0.05 : total <= tol.over * kitsN + per * 0.05;
  const big = compared.filter((pl) => Math.abs(pl.unexplained) >= per * 0.5);
  const vials = per ? Math.round(Math.abs(total) / per) : 0;
  let verdict;
  if (!compared.length) {
    verdict = { tone: "", title: "Not enough counts to compare",
      sub: "Each place needs two counts in this period. Choose a longer period." };
  } else if (compared.every((pl) => !isOff(pl.unexplained))) {
    verdict = { tone: "ok", title: "Everything adds up.", sub: "Every place counted twice matches what was recorded between its counts." };
  } else if (fine && big.length >= 2) {
    verdict = { tone: "warn", title: "Nothing left the clinic.",
      sub: `The clinic total is ${signed(total)} ${u}${isOff(total) ? " (within range)" : ""}, but ${big.map((pl) =>
        `${pl.name} is ${signed(pl.unexplained)}`).join(" and ")}: stock moved between them without being recorded.` };
  } else if (fine) {
    verdict = { tone: "ok", title: "Within the accepted range.",
      sub: `The clinic total is ${signed(total)} ${u}, which is within what's allowed for drawing up.` };
  } else if (total < 0) {
    verdict = { tone: "bad", title: `The clinic is ${fmt(-total)} ${u} short altogether${vials ? ` (about ${plural(vials, p.stockUnit)})` : ""}.`,
      sub: "More is missing than moved between places, so stock left the clinic without being recorded: a treatment that wasn't recorded, a discard, or a loss. The checks below narrow it down." };
  } else {
    verdict = { tone: "warn", title: `The clinic has ${fmt(total)} ${u} more than the records${vials ? ` (about ${plural(vials, p.stockUnit)})` : ""}.`,
      sub: "Something came in or was given back without being recorded, or a count was too high. The checks below narrow it down." };
  }
  const left = places.filter((pl) => pl.unexplained === null).map((pl) => pl.name);
  if (left.length && compared.length) verdict.note = `Not included (fewer than two counts in this period): ${left.join(", ")}.`;

  return { p, tol, per, u, places, timeline, pairs, causes, verdict, total, trail: p.tracked ? batchTrail(p, moves, lots, kits) : null };
}

// Each batch since it first came in: where it came from, where it is now, and where it went
function batchTrail(p, moves, lots, kits) {
  const per = Number(p.dosePer) || 0;
  const rows = new Map();
  const row = (b, e) => {
    const k = normB(b) || "-";
    if (!rows.has(k)) rows.set(k, { batch: String(b || ""), expiry: "", came: 0, fixed: 0, store: 0, kits: 0, used: 0, opened: 0, discarded: 0, out: 0 });
    const x = rows.get(k);
    if (!x.expiry && isKey(e)) x.expiry = e;
    return x;
  };
  let loose = 0, setLoose = 0;
  moves.forEach((m) => {
    if (m.type === "undo" || m.undone) return;
    const lines = Array.isArray(m.lines) ? m.lines : [];
    let kitVials = 0;
    lines.forEach((l) => {
      const d = Number(l.delta) || 0;
      if (!d) return;
      const x = row(l.batch, l.expiry);
      if (l.loc === "shelf" || l.loc === "jt") {
        if (["receive", "add", "return"].includes(m.type)) x.came += d * per;
        else if (["count", "baseline", "investigation", "tracking"].includes(m.type)) x.fixed += d * per;
        else if (["use", "vial-open", "shared-open"].includes(m.type)) x.opened -= d * per;
        else if (["writeoff", "supplier-return"].includes(m.type)) x.out -= d * per;
      } else if (l.loc === "kit") {
        if (m.type === "kit-use" || m.type === "kit-correct") x.used -= d;
        else if (m.type === "kit-discard") { x.discarded -= d * per; kitVials -= d; }
      }
    });
    // Units discarded from an opened vial don't save their batch
    if (m.type === "kit-discard") {
      const du = Number(m.discardUnits);
      if (Number.isFinite(du)) loose += Math.max(0, du - kitVials * per);
    }
    // A kit set by hand (e.g. moved over from the old app): stock that never came in through the portal
    if (m.type === "kit-count" && m.reason === "Kit set by admin") {
      let vials = 0;
      lines.forEach((l) => {
        const d = Number(l.delta) || 0;
        if (l.loc !== "kit" || !d) return;
        row(l.batch, l.expiry).fixed += d * per;
        vials += d;
      });
      const rest = r1((Number(m.deltaUnits) || 0) - vials * per);   // units in an opened vial: no batch saved
      if (isOff(rest)) setLoose = r1(setLoose + rest);
    }
  });
  lots.forEach((l) => { if ((l.loc === "shelf" || l.loc === "jt") && l.qty) row(l.batch, l.expiry).store += l.qty * per; });
  kits.forEach((k) => { if (k.productId === p.id) row(k.batch, k.expiry).kits += k.sealed * (k.dosePer || per) + k.open; });
  const list = [...rows.values()]
    .map((x) => ({ ...x, gone: r1(x.came + x.fixed - x.store - x.kits - x.used - x.opened - x.discarded - x.out) }))
    .filter((x) => [x.came, x.fixed, x.store, x.kits, x.used, x.opened, x.discarded, x.out].some(isOff))
    .sort((a, b) => (a.expiry || "9999").localeCompare(b.expiry || "9999"));
  return { list, loose: r1(loose), setLoose };
}


/* ---------- The window ---------- */

// from, to: the days to trace (default: the last 7 days). Admins and JT approvers.
export function openKitTrace({ staff, productId, from = "", to = "" } = {}) {
  injectCss();
  const today = dayKey();
  const ok = (k) => isKey(k) && k <= today;
  const st = { pid: productId, to: ok(to) ? to : today, from: "", data: null, seq: 0, uses: false, people: null };
  st.from = ok(from) && from <= st.to ? from : addDays(st.to, -6);
  const clamp = () => { if (spanOf(st.from, st.to) > MAX_DAYS) st.from = addDays(st.to, -(MAX_DAYS - 1)); };
  clamp();
  const canFix = can("inventory.manage");

  const dlg = document.createElement("dialog");
  dlg.className = "lh-dialog ktr";
  dlg.innerHTML = `
    <div class="ktr-head"><div><h3 data-role="title">Trace</h3>
      <p>Every place it's kept, from one count to the next: what's really missing, and what only moved without being recorded.</p></div>
      <button type="button" class="hx-x" data-act="close" aria-label="Close">×</button></div>
    <div class="ktr-tools">
      <label>From <input type="date" class="fe-input" data-f="from" max="${today}" /></label>
      <label>To <input type="date" class="fe-input" data-f="to" max="${today}" /></label>
      <span class="ktr-seg">${[7, 14, 30].map((n) => `<button type="button" data-range="${n}">${n} days</button>`).join("")}</span>
      <button type="button" class="lh-btn" data-act="refresh">Refresh</button>
    </div>
    <div data-role="body"></div>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
  const $ = (r) => dlg.querySelector(`[data-role="${r}"]`);
  const body = $("body");

  function syncTools() {
    dlg.querySelector('[data-f="from"]').value = st.from;
    dlg.querySelector('[data-f="to"]').value = st.to;
    const n = spanOf(st.from, st.to);
    dlg.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("is-on", Number(b.dataset.range) === n));
  }

  dlg.addEventListener("click", (e) => {
    const pr = e.target.closest("[data-pair]");
    if (pr) { recordPair(pr); return; }
    const rg = e.target.closest("[data-range]");
    if (rg) { st.from = addDays(st.to, -(Number(rg.dataset.range) - 1)); load(); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "close") dlg.close();
    else if (a.dataset.act === "refresh" && !a.disabled) load();
  });
  dlg.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.f === "uses") { st.uses = t.checked; draw(); return; }
    if (!ok(t.value)) { syncTools(); return; }
    if (t.dataset.f === "from") { st.from = t.value > st.to ? st.to : t.value; clamp(); load(); }
    if (t.dataset.f === "to") { st.to = t.value; if (st.from > st.to) st.from = addDays(st.to, -6); clamp(); load(); }
  });

  // Staff ticked as an injector, and anyone holding a kit (anyone else who counted or used one is added by the ledger)
  async function loadPeople() {
    if (st.people) return st.people;
    const [res, kits] = await Promise.all([callApi({ action: "staffList" }).catch(() => null), listKits()]);
    const m = new Map();
    (res && Array.isArray(res.staff) ? res.staff : [])
      .filter((s) => s.name && (s.injector === true || s.carriesKit === true)).forEach((s) => m.set(String(s.id), s.name));
    kits.forEach((k) => { if (k.staffUid && !m.has(k.staffUid)) m.set(k.staffUid, k.staffName || "Unnamed"); });
    st.people = m;
    return m;
  }

  async function load() {
    const my = ++st.seq;
    syncTools();
    const btn = dlg.querySelector('[data-act="refresh"]');
    btn.disabled = true;
    btn.textContent = "Checking…";
    body.innerHTML = '<div class="skeleton" style="height:300px;border-radius:14px"></div><p class="ktr-note">Reading every place\'s records. It takes a moment.</p>';
    try {
      const products = await listProducts();
      const p = products.find((x) => x.id === st.pid);
      if (!p || !isKitProduct(p)) throw new Error("This product isn't carried in kits.");
      $("title").textContent = `Trace: ${p.name}`;
      const people = await loadPeople();
      const bookTo = st.to < today ? st.to : addDays(today, -1);   // today's treatments may not be recorded yet
      const [ledger, board, moves, lots, kits, loans, usage, booked] = await Promise.all([
        productLedger({ product: p, fromKey: st.from, allProducts: products }),
        kitBoardLedger(addDays(st.from, -LOOK_BACK), st.to, people),
        listMoves({ productId: p.id, max: 20000 }),
        listLotsForProduct(p.id),
        listKits(),
        listAllLoans().catch((err) => { console.warn("Loans not loaded:", err); return null; }),
        listUsageBetween(keyDate(st.from), keyDate(addDays(st.to, 1))).catch((err) => { console.warn("Usage not loaded:", err); return null; }),
        bookTo >= st.from
          ? listUnrecordedTreatments({ fromKey: st.from, toKey: bookTo, productId: p.id })
            .catch((err) => { console.warn("Bookings not checked:", err); return null; })
          : Promise.resolve({ configured: true, items: [] }),
      ]);
      if (my !== st.seq || !dlg.isConnected) return;
      st.data = analyse({ p, ledger, board, moves, lots, kits, loans, usage, booked, from: st.from, to: st.to });
      draw();
    } catch (err) {
      console.error("Trace failed:", err);
      if (my !== st.seq || !dlg.isConnected) return;
      body.innerHTML = `<div class="tm-empty is-error">${esc(err && err.code === "permission-denied"
        ? "Your access doesn't include everyone's kits." : err && err.message && !err.code ? err.message : "Couldn't trace it. Try again.")}</div>`;
    } finally {
      if (my === st.seq && dlg.isConnected) { btn.disabled = false; btn.textContent = "Refresh"; }
    }
  }

  // Record the missed restock, straight from a match
  async function recordPair(btn) {
    if (btn.disabled || !st.data) return;
    const [i, j] = btn.dataset.pair.split("|").map(Number);
    const g = st.data.pairs[i] && st.data.pairs[i].to[j];
    if (!g || !g.k) return;
    btn.disabled = true;
    const saved = await missedRestockDialog({ p: st.data.p, uid: g.pl.id, name: g.pl.person, count: g.k.c,
      which: g.k.which, day: g.k.key, vials: g.k.vials, staff });
    if (btn.isConnected) btn.disabled = false;
    if (saved) { showToast("Recorded. Checking again…"); load(); }
  }

  function draw() {
    const d = st.data;
    if (!d) return;
    body.innerHTML = [verdictHtml(d), placesHtml(d), pairsHtml(d), timelineHtml(d), causesHtml(d), trailHtml(d)].join("");
  }

  const dim = '<span class="ktr-dim">—</span>';
  const gapText = (g, u) => `${g.pl.name} ${signed(g.units)} ${u}, ${g.pl.kind === "store" ? "opening count"
    : `${g.k.which === "end" ? "End" : "Start"} of Day`} ${whenText(g.at, g.key)}`;

  function verdictHtml(d) {
    const v = d.verdict;
    return `<div class="ktr-verdict${v.tone ? ` is-${v.tone}` : ""}"><strong>${esc(v.title)}</strong><p>${esc(v.sub)}</p>${
      v.note ? `<p>${esc(v.note)}</p>` : ""}</div>`;
  }

  function placesHtml(d) {
    const cell = (x) => (x ? `<b>${fmt(x.units)}</b><small>${esc(whenText(x.at, x.key))}</small>` : dim);
    const tone = (pl) => (pl.unexplained === null || !isOff(pl.unexplained) ? ""
      : Math.abs(pl.unexplained) >= d.per * 0.5 ? (pl.unexplained < 0 ? "is-bad" : "is-warn") : "is-near");
    const row = (pl) => `<tr class="${tone(pl)}">
      <td><strong>${esc(pl.name)}</strong><small>${pl.counts < 2 ? (pl.counts ? "Counted once in this period" : "Not counted in this period")
        : esc(plural(pl.counts, "count"))}</small></td>
      <td class="n">${cell(pl.first)}</td>
      <td class="n">${pl.recorded === null ? dim : signed(pl.recorded)}</td>
      <td class="n">${pl.recorded === null ? dim : fmt(pl.first.units + pl.recorded)}</td>
      <td class="n">${cell(pl.last)}</td>
      <td class="n ktr-un">${pl.unexplained === null ? dim : signed(pl.unexplained)}</td></tr>`;
    const c = d.places.filter((pl) => pl.unexplained !== null);
    const sum = (f) => r1(c.reduce((a, pl) => a + f(pl), 0));
    return `<section class="ktr-sec"><h4>Where the difference is <small>(${esc(d.u)})</small></h4>
      <div class="ktr-scroll"><table class="ktr-table">
        <thead><tr><th>Place</th><th class="n">First count</th><th class="n">Recorded in and out</th><th class="n">Should be</th>
          <th class="n">Last count</th><th class="n">Not explained</th></tr></thead>
        <tbody>${d.places.map(row).join("")}</tbody>
        ${c.length ? `<tfoot><tr><td>Clinic total</td><td class="n">${fmt(sum((pl) => pl.first.units))}</td>
          <td class="n">${signed(sum((pl) => pl.recorded))}</td><td class="n">${fmt(sum((pl) => pl.first.units + pl.recorded))}</td>
          <td class="n">${fmt(sum((pl) => pl.last.units))}</td><td class="n">${signed(d.total)}</td></tr></tfoot>` : ""}
      </table></div>
      <p class="ktr-note">Each place from its first count in this period to its last. The Shelf and JT storage are counted in
        ${esc(unitPlural(d.p.stockUnit))}, shown here as ${esc(d.u)} (${fmt(d.per)} each). Corrections to digital aren't counted as recorded.</p></section>`;
  }

  function pairsHtml(d) {
    if (!d.pairs.length) return "";
    return `<section class="ktr-sec"><h4>Stock that moved without being recorded</h4><ul class="ktr-pairs">${d.pairs.map((pr, i) => {
      const fix = canFix && pr.from.pl.kind === "store" && pr.from.units < 0;
      const btns = fix ? pr.to.map((g, j) => (g.pl.kind === "kit" && g.k && g.k.vials > 0
        ? `<button type="button" class="lh-btn is-primary" data-pair="${i}|${j}">Record it${pr.to.length > 1 ? `: ${esc(g.pl.person)}` : ""}</button>` : "")).join("") : "";
      return `<li><span><strong>${esc(pr.what)}</strong>
        <small>${esc([pr.from, ...pr.to].map((g) => gapText(g, d.u)).join(" · "))}</small>${pr.hint ? `<small>${esc(pr.hint)}</small>` : ""}</span>
        ${btns ? `<span class="ktr-acts">${btns}</span>` : ""}</li>`;
    }).join("")}</ul></section>`;
  }

  function timelineHtml(d) {
    const list = d.timeline.filter((t) => st.uses || t.kind !== "use");
    const shown = list.slice(-300);
    let day = "";
    const rows = shown.map((t) => {
      const head = t.key !== day ? `<div class="ktr-tl-day">${esc(dayText(t.key))}</div>` : "";
      day = t.key;
      return `${head}<div class="ktr-tl-row is-${t.kind}${t.off ? " is-off" : t.near ? " is-near" : ""}">
        <span class="ktr-tl-t">${t.untimed ? "—" : esc(timeOf(t.at))}</span><span class="ktr-tl-p">${esc(t.place)}</span>
        <span>${esc(t.text)}</span>
        <span class="ktr-amt${t.kind !== "count" && t.units > 0 ? " is-in" : t.kind !== "count" && t.units < 0 ? " is-out" : ""}">${esc(t.amt)}</span></div>`;
    }).join("");
    const usesN = d.timeline.filter((t) => t.kind === "use").length;
    return `<section class="ktr-sec"><h4>Timeline, every place</h4>
      <label class="fe-check ktr-uses"><input type="checkbox" data-f="uses"${st.uses ? " checked" : ""} /> Show treatments (${usesN} day${usesN === 1 ? "" : "s"})</label>
      ${rows ? `<div class="ktr-tl">${rows}</div>` : '<p class="ktr-note">Nothing recorded in this period.</p>'}
      ${list.length > shown.length ? `<p class="ktr-note">Showing the latest ${shown.length} of ${list.length}. Choose a shorter period to see the rest.</p>` : ""}
      <p class="ktr-note">Red: a count that found stock missing or extra. Blue: within the accepted range. — : entered later, for that day.</p></section>`;
  }

  function causesHtml(d) {
    return `<section class="ktr-sec"><h4>Likely causes the portal checked</h4><div class="ktr-causes">${d.causes.map((c) => `
      <div class="ktr-cause${c.ok === false ? " is-warn" : ""}">
        <strong><span class="ktr-ic${c.ok === true ? " is-ok" : c.ok === false ? " is-warn" : ""}">${c.ok === true ? "✓" : c.ok === false ? "!" : "–"}</span>${esc(c.title)}</strong>
        ${c.rows.length ? `<ul>${c.rows.slice(0, 10).map((r) => `<li>${r.href
          ? `<a href="${esc(r.href)}" target="_blank" rel="noopener">${esc(r.text)}</a>` : esc(r.text)}</li>`).join("")}${
          c.rows.length > 10 ? `<li>${c.rows.length - 10} more</li>` : ""}</ul>` : ""}
        ${c.note ? `<p class="ktr-note">${esc(c.note)}</p>` : ""}</div>`).join("")}</div></section>`;
  }

  function trailHtml(d) {
    if (!d.trail) {
      return `<section class="ktr-sec"><h4>Batch trail</h4><p class="ktr-note">${esc(d.p.name)} doesn't track batches, so there's no batch trail.</p></section>`;
    }
    const t = d.trail;
    const gone = (x) => (!isOff(x.gone) ? "0" : x.gone > 0 ? `${fmt(x.gone)} missing` : `${fmt(-x.gone)} extra`);
    const tone = (x) => (!isOff(x.gone) ? "" : Math.abs(x.gone) >= d.per * 0.5 ? (x.gone > 0 ? "is-bad" : "is-warn") : "is-near");
    return `<section class="ktr-sec"><h4>Batch trail <small>(${esc(d.u)}, since each batch first came in)</small></h4>
      ${t.list.length ? `<div class="ktr-scroll"><table class="ktr-table">
        <thead><tr><th>Batch</th><th class="n">Came in</th><th class="n">Corrected</th><th class="n">Shelf and JT now</th>
          <th class="n">In kits now</th><th class="n">Used on patients</th><th class="n">Discarded or sent back</th><th class="n">Not accounted for</th></tr></thead>
        <tbody>${t.list.map((x) => `<tr class="${tone(x)}"><td><strong>${esc(x.batch || "No batch")}</strong>${
          x.expiry ? `<small>Exp ${esc(expText(x.expiry))}</small>` : ""}</td>
          <td class="n">${fmt(x.came)}</td><td class="n">${signed(x.fixed)}</td><td class="n">${fmt(x.store)}</td><td class="n">${fmt(x.kits)}</td>
          <td class="n">${fmt(x.used + x.opened)}</td><td class="n">${fmt(x.discarded + x.out)}</td><td class="n ktr-un">${esc(gone(x))}</td></tr>`).join("")}</tbody>
      </table></div>` : '<p class="ktr-note">No batches recorded yet.</p>'}
      <p class="ktr-note">Corrected: Shelf and JT storage counts, starting stock, investigations and kits set by hand. Not accounted for
        includes differences accepted at kit counts. Used on patients includes vials opened in storage.${t.loose
          ? ` ${fmt(t.loose)} ${esc(d.u)} were discarded from opened vials without their batch, so they can't be placed in a batch above.` : ""}${t.setLoose
          ? ` ${fmt(Math.abs(t.setLoose))} ${esc(d.u)} in opened vials were set by hand without their batch, so a batch may show a little extra or missing.` : ""}</p></section>`;
  }

  load();
}

function injectCss() {
  if (document.getElementById("ktr-css")) return;
  const s = document.createElement("style");
  s.id = "ktr-css";
  s.textContent = `
.lh-dialog.ktr{width:min(1060px,96vw);max-width:none;max-height:92vh;overflow:auto;padding:20px}
.ktr-head{display:flex;justify-content:space-between;gap:12px;margin-bottom:12px}
.ktr-head h3{margin:0;font-size:18px}.ktr-head p{margin:2px 0 0;font-size:13px;color:#64748b}
.ktr-tools{display:flex;flex-wrap:wrap;align-items:center;gap:10px 14px;margin-bottom:14px}
.ktr-tools label{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:#475569}
.ktr-seg{display:inline-flex;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden}
.ktr-seg button{border:0;background:#fff;padding:8px 12px;font:inherit;font-size:13px;color:#475569;cursor:pointer}
.ktr-seg button+button{border-left:1px solid #e2e8f0}
.ktr-seg button.is-on{background:#0f766e;color:#fff;font-weight:600}
.ktr-verdict{padding:12px 14px;border-radius:12px;border:1px solid #e5e7eb;background:#f8fafc;font-size:14px;color:#0f172a}
.ktr-verdict p{margin:4px 0 0;font-size:13.5px}
.ktr-verdict.is-ok{background:#f0fdf4;border-color:#bbf7d0;color:#166534}
.ktr-verdict.is-warn{background:#fffbeb;border-color:#fde68a;color:#92400e}
.ktr-verdict.is-bad{background:#fef2f2;border-color:#fecaca;color:#991b1b}
.ktr-sec{margin-top:22px}.ktr-sec h4{margin:0 0 8px;font-size:15px}.ktr-sec h4 small{font-weight:400;color:#64748b}
.ktr-scroll{overflow-x:auto;border:1px solid #e5e7eb;border-radius:12px}
.ktr-table{width:100%;min-width:760px;border-collapse:collapse;font-size:13.5px}
.ktr-table th{padding:9px 12px;background:#f8fafc;color:#64748b;font-size:12px;font-weight:600;text-align:left;white-space:nowrap}
.ktr-table td{padding:9px 12px;border-top:1px solid #eef0f3;vertical-align:middle}
.ktr-table .n{text-align:right}.ktr-table td small{display:block;font-size:11.5px;color:#94a3b8}
.ktr-table tr.is-bad .ktr-un{color:#b91c1c;font-weight:700}
.ktr-table tr.is-warn .ktr-un{color:#b45309;font-weight:700}
.ktr-table tr.is-near .ktr-un{color:#075985;font-weight:600}
.ktr-table tfoot td{border-top:2px solid #e2e8f0;background:#f8fafc;font-weight:700}
.ktr-dim{color:#cbd5e1}
.ktr-pairs{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.ktr-pairs li{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 12px;border:1px solid #fde68a;background:#fffbeb;border-radius:10px;font-size:13.5px}
.ktr-pairs small{display:block;margin-top:2px;color:#64748b}
.ktr-acts{display:inline-flex;flex-wrap:wrap;gap:6px;flex:none}
.ktr-uses{margin:0 0 8px}
.ktr-tl{border:1px solid #e5e7eb;border-radius:12px;overflow:hidden}
.ktr-tl-day{padding:6px 12px;background:#f1f5f9;font-size:12px;font-weight:700;color:#475569;border-top:1px solid #e5e7eb}
.ktr-tl-day:first-child{border-top:0}
.ktr-tl-row{display:grid;grid-template-columns:70px 150px minmax(0,1fr) 70px;gap:10px;padding:7px 12px;border-top:1px solid #eef0f3;font-size:13px;align-items:baseline}
.ktr-tl-row.is-count{background:#f8fafc}
.ktr-tl-row.is-off{background:#fef2f2}.ktr-tl-row.is-near{background:#f0f9ff}
.ktr-tl-t{color:#64748b;font-size:12px}.ktr-tl-p{font-weight:600}
.ktr-amt{text-align:right;font-weight:700}.ktr-amt.is-in{color:#0f766e}.ktr-amt.is-out{color:#b45309}
.ktr-tl-row.is-off .ktr-amt{color:#b91c1c}
.ktr-causes{display:grid;gap:8px}
.ktr-cause{padding:10px 12px;border:1px solid #e5e7eb;border-radius:10px;font-size:13.5px}
.ktr-cause.is-warn{background:#fffbeb;border-color:#fde68a}
.ktr-cause ul{margin:6px 0 0;padding-left:30px;color:#334155}
.ktr-cause li{margin:2px 0}
.ktr-ic{display:inline-grid;place-items:center;width:20px;height:20px;margin-right:8px;border-radius:50%;background:#f1f5f9;color:#64748b;font-size:12px}
.ktr-ic.is-ok{background:#dcfce7;color:#166534}.ktr-ic.is-warn{background:#fef3c7;color:#92400e}
.ktr-note{margin:8px 0 0;font-size:12.5px;color:#64748b}
@media (max-width:640px){.ktr-tl-row{grid-template-columns:1fr;gap:2px}.ktr-amt{text-align:left}.ktr-pairs li{flex-direction:column;align-items:flex-start}}`;
  document.head.appendChild(s);
}
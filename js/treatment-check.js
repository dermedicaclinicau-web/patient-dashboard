// Booking checks: is it too soon for this treatment? Goes by Settings → Services and pricing → Categories and rules
// (each category's "at least … apart", and the waits between treatments).
// History: the patient's past and future visits in pcn_results (updated by Run PCN update), plus the other services
// in the same booking. Nothing here stops a booking: it says what to check and why.
// Used by Add booking; the calendar and the concierge will use the same check.
import { fetchPreconsult } from "./appointments.js";
import { loadCategoryLookup } from "./service-categories-api.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateOf = (k) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const daysBetween = (a, b) => Math.round((dateOf(b) - dateOf(a)) / 864e5);   // b − a, in days
const addDays = (k, n) => { const d = dateOf(k); d.setDate(d.getDate() + n); return keyOf(d); };
const nice = (k) => { const d = dateOf(k); return d ? d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" }) : k; };
const len = (d) => (d >= 7 && d % 7 === 0 ? `${d / 7} week${d === 7 ? "" : "s"}` : `${d} day${d === 1 ? "" : "s"}`);
const nk = (s) => String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

// The categories and waits ({ set, resolve, auto }), or null before Categories and rules is first saved. Kept for 5 minutes.
let rulesMemo = null;
export function loadCheckRules(fresh = false) {
  if (!fresh && rulesMemo && Date.now() - rulesMemo.at < 300000) return rulesMemo.p;
  const p = loadCategoryLookup();
  rulesMemo = { at: Date.now(), p };
  p.catch(() => { rulesMemo = null; });
  return p;
}

// "2/9/2026 - Peel (Clinician), [StimPeel] Add on Peel 2 areas (Dr Teh)" → { dateKey, services }. Day first.
function parseVisitLines(value) {
  const out = [];
  String(value || "").split(/\r?\n/).forEach((line) => {
    const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-\s*(.+)$/.exec(line);
    if (!m) return;
    const d = new Date(+m[3], +m[2] - 1, +m[1]);
    if (isNaN(d)) return;
    const parts = m[4].split(/\)\s*,\s*/);   // "), " so names with their own brackets stay whole
    const services = parts.map((raw, i) => (i < parts.length - 1 ? `${raw})` : raw).trim())
      .map((t) => { const w = /^(.*\S)\s+\(([^()]*)\)$/.exec(t); return (w ? w[1] : t).replace(/^\*+/, "").trim(); })
      .filter(Boolean);
    if (services.length) out.push({ dateKey: keyOf(d), services });
  });
  return out;
}

// The patient's visits, past and future: { visits: [{ dateKey, services }], found, updated }
export async function patientVisits(patient) {
  const res = await fetchPreconsult(patient);
  const d = res && res.found ? res.data || {} : null;
  return {
    visits: d ? [...parseVisitLines(d.other), ...parseVisitLines(d.futureVisits)] : [],
    found: !!d,
    updated: (res && res.lastUpdated) || null,
  };
}

// A service's category. "[StimPeel] Add on Peel 2 areas" is tried without its add-on prefix too.
function catOf(look, name) {
  let r = look.resolve(name);
  if (!r.cat) {
    const bare = String(name).replace(/^\[[^\]]*\]\s*add[\s-]*on\s+/i, "");
    if (bare !== name) r = look.resolve(bare);
  }
  return r.cat || null;
}

// booking: { dateKey, services: [names] }. history: [{ dateKey, services }] (the booking's own day may be in it too).
// → { items: [{ service, cat, notes: [{ level: "stop" | "check" | "info", text }] }], unknown, checked, stop, check }
export function checkBooking(look, booking, history = []) {
  const D = booking.dateKey;
  const mine = [...new Set((booking.services || []).map((s) => String(s || "").trim()).filter(Boolean))];
  const mineKeys = new Set(mine.map(nk));

  // Every other treatment: past and future visits, and the other services in this booking (the same day)
  const others = [];
  const seen = new Set();
  const add = (dateKey, service, fromBooking = false) => {
    const cat = catOf(look, service);
    if (!cat || !cat.treatment) return;   // reviews, consults and services with no category aren't checked
    const key = `${dateKey}|${nk(service)}`;
    if (seen.has(key)) return;
    seen.add(key);
    others.push({ dateKey, service, cat, fromBooking });
  };
  history.forEach((v) => v.services.forEach((s) => {
    if (v.dateKey === D && mineKeys.has(nk(s))) return;   // this booking itself, already in Timely
    add(v.dateKey, s);
  }));
  mine.forEach((s) => add(D, s, true));

  const fits = (side, cat) => side === "any" || side === cat.id;
  const items = [];
  const unknown = [];
  let checked = 0;

  mine.forEach((service) => {
    const X = catOf(look, service);
    if (!X) { unknown.push(service); return; }
    if (!X.treatment) return;
    checked++;
    const notes = [];

    others.forEach((o) => {
      if (o.fromBooking && nk(o.service) === nk(service)) return;   // itself
      const diff = daysBetween(o.dateKey, D);                       // > 0: the other one came first
      const gap = Math.abs(diff);
      if (o.cat.id === X.id && gap === 0) return;                   // the same treatment's add-ons on one visit
      const first = diff >= 0;
      const when = gap === 0 ? "the same day" : nice(o.dateKey);

      // The same category: the soonest it can be repeated
      const min = X.minWeeks * 7;
      if (o.cat.id === X.id && min && gap < min) {
        notes.push({ level: "stop", text: first
          ? `${X.name} was ${when} (${o.service}). At least ${len(min)} apart, so not before ${nice(addDays(o.dateKey, min))}.`
          : `${o.service} is booked ${when}. At least ${len(min)} apart, so not after ${nice(addDays(o.dateKey, -min))}.` });
      }

      // The waits between treatments
      look.set.rules.forEach((r) => {
        const fwd = fits(r.after, o.cat) && fits(r.before, X);    // the other one, then this
        const back = fits(r.after, X) && fits(r.before, o.cat);   // this, then the other one
        const applies = r.both ? fwd || back : (diff >= 0 && fwd) || (diff <= 0 && back);
        if (!applies) return;
        const why = r.note ? ` Reason: ${r.note}` : "";
        if (gap < r.min) {
          const text = gap === 0
            ? `Not on the same day as ${o.service}${r.min > 1 ? `: at least ${len(r.min)} apart` : ""}.`
            : first
              ? `Too soon after ${o.service} on ${when}. Wait at least ${len(r.min)}: not before ${nice(addDays(o.dateKey, r.min))}.`
              : `Too close to ${o.service}, booked ${when}. At least ${len(r.min)} apart: not after ${nice(addDays(o.dateKey, -r.min))}.`;
          notes.push({ level: "stop", text: text + why });
        } else if (gap < r.ideal) {
          notes.push({ level: "check", text: `${gap === 0 ? `Same day as ${o.service}` : `${len(gap)} ${first ? "after" : "before"} ${o.service} (${when})`}. `
            + `Ideally ${len(r.ideal)} apart: check with the clinician.${why}` });
        }
      });
    });

    // Not due yet by its usual interval: for information (fine for a course or package)
    if (X.everyMonths) {
      const last = others.filter((o) => o.cat.id === X.id && daysBetween(o.dateKey, D) > 0)
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey))[0];
      if (last) {
        const due = dateOf(last.dateKey);
        due.setMonth(due.getMonth() + X.everyMonths);
        const dueKey = keyOf(due);
        if (dueKey > D) {
          notes.push({ level: "info", text: `Last ${X.name} ${nice(last.dateKey)}. Usually every ${X.everyMonths} month${
            X.everyMonths === 1 ? "" : "s"}, so normally due ${nice(dueKey)}. Fine if it's part of a course or package.` });
        }
      }
    }

    const order = { stop: 0, check: 1, info: 2 };
    const uniq = [...new Map(notes.map((n) => [n.text, n])).values()].sort((a, b) => order[a.level] - order[b.level]).slice(0, 5);
    items.push({ service, cat: X, notes: uniq });
  });

  const all = items.flatMap((i) => i.notes);
  return { items, unknown, checked, stop: all.some((n) => n.level === "stop"), check: all.some((n) => n.level === "check") };
}

// The result as a box. found / updated: from patientVisits.
export function checkResultHtml(res, { found = true, updated = null } = {}) {
  const lines = res.items.flatMap((it) => it.notes.map((n) => ({ ...n, service: it.service })));
  const level = res.stop ? "stop" : res.check ? "check" : "ok";
  const head = res.stop ? "Too soon: check before booking" : res.check ? "Check with the clinician" : "Nothing too soon";
  const d = updated ? new Date(updated) : null;
  const asOf = d && !isNaN(d) ? ` as of ${d.toLocaleDateString("en-AU", { day: "numeric", month: "short" })}` : "";
  return `<div class="bk-check is-${level}" role="status">
    <p class="bk-check-h">${head}</p>
    ${lines.length ? `<ul>${lines.map((l) => `<li class="is-${l.level}"><b>${esc(l.service)}</b>: ${esc(l.text)}</li>`).join("")}</ul>` : ""}
    ${res.unknown.length ? `<small>Not checked, no category yet: ${esc(res.unknown.join(", "))}</small>` : ""}
    <small>${found
      ? `Checked against their visits${asOf} and the waits in Categories and rules. Bookings made since the last PCN update aren't included.`
      : "No visit history found for this patient, so only the services in this booking were checked against each other."}</small>
  </div>`;
}
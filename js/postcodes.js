// Australian suburbs and postcodes: suggestions while typing an address, the postcode filled in from the suburb,
// and a warning when the two don't match. The list (au-postcodes.json, next to this file) is made once from the
// free community list at github.com/matthewproctor/australianpostcodes. It's only loaded when an address is edited.
export const STATES = ["WA", "NSW", "VIC", "QLD", "SA", "TAS", "ACT", "NT"];
export const HOME_STATE = "WA";   // the clinic's state: listed first, and used when no state is chosen
const LIST_URL = new URL("./au-postcodes.json?v=2", import.meta.url);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// "Mt Lawley" and "MOUNT LAWLEY" match; so do "Saint Kilda" and "St Kilda"
const keyOf = (s) => String(s || "").toLowerCase().replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, " ").trim()
  .replace(/\bmt\b/g, "mount").replace(/\bsaint\b/g, "st");
// "MOUNT LAWLEY" -> "Mount Lawley"
export const niceSuburb = (s) => String(s || "").toLowerCase().replace(/(^|[\s\-'’(])([a-z])/g, (m, a, b) => a + b.toUpperCase());

const STATE_NAMES = { "western australia": "WA", "new south wales": "NSW", victoria: "VIC", queensland: "QLD",
  "south australia": "SA", tasmania: "TAS", "australian capital territory": "ACT", "northern territory": "NT" };
const stateCode = (s) => { const t = String(s || "").trim(); return STATE_NAMES[t.toLowerCase()] || t.toUpperCase(); };

let rows = null;   // [{ s: "SCARBOROUGH", st: "WA", pc: "6019", k: "scarborough" }]
let byKey = new Map();   // "scarborough" -> its rows (every state)
let byPc = new Map();    // "6019" -> its rows
let job = null;
export function loadPostcodes() {
  if (!job) {
    job = fetch(LIST_URL)
      .then((r) => { if (!r.ok) throw new Error(`The suburb list wasn't found (${r.status}).`); return r.json(); })
      .then((data) => {
        const out = [];
        Object.entries((data && data.states) || {}).forEach(([st, list]) =>
          list.forEach(([s, pc]) => out.push({ s, st, pc, k: keyOf(s) })));
        const add = (m, k, r) => { const l = m.get(k); if (l) l.push(r); else m.set(k, [r]); };
        byKey = new Map();
        byPc = new Map();
        out.forEach((r) => { add(byKey, r.k, r); add(byPc, r.pc, r); });
        if (!out.length) throw new Error("au-postcodes.json is empty. Rebuild it from the postcode list.");
        rows = out;
        return rows;
      })
      .catch((err) => { job = null; throw err; });
  }
  return job;
}
export const postcodesReady = () => !!rows;

// Suburbs starting with what's typed (or with a word starting with it), the clinic's state first
export function suburbMatches(q, { state = "", n = 10 } = {}) {
  const k = keyOf(q);
  if (!rows || k.length < 2) return [];
  const home = state || HOME_STATE;
  const rank = (r) => (r.k.startsWith(k) ? 0 : 2) + (r.st === home ? 0 : 1);
  return rows.filter((r) => (` ${r.k}`).includes(` ${k}`))
    .sort((a, b) => rank(a) - rank(b) || a.k.length - b.k.length || a.k.localeCompare(b.k))
    .slice(0, n);
}
// Every entry with exactly this suburb name (any state)
export const lookupSuburb = (suburb) => { const k = keyOf(suburb); return k ? byKey.get(k) || [] : []; };
export const suburbsFor = (postcode) => byPc.get(String(postcode || "").trim()) || [];

// The state a postcode belongs to (the list if it's loaded, otherwise Australia Post's number ranges)
export function stateOfPostcode(pc) {
  const p = String(pc || "").trim();
  if (!/^\d{4}$/.test(p)) return "";
  const hit = (byPc.get(p) || [])[0];
  if (hit) return hit.st;
  const n = Number(p);
  if ((n >= 200 && n <= 299) || (n >= 2600 && n <= 2618) || (n >= 2900 && n <= 2920)) return "ACT";
  if (n >= 800 && n <= 999) return "NT";
  if (n >= 1000 && n <= 2999) return "NSW";
  if ((n >= 3000 && n <= 3999) || (n >= 8000 && n <= 8999)) return "VIC";
  if ((n >= 4000 && n <= 4999) || (n >= 9000 && n <= 9999)) return "QLD";
  if (n >= 5000 && n <= 5999) return "SA";
  if (n >= 6000 && n <= 6999) return "WA";
  if (n >= 7000 && n <= 7999) return "TAS";
  return "";
}

// One line ("Unit 4/91 Scarborough Beach Rd, Scarborough WA 6019") -> { street, suburb, state, postcode }
export function splitAddress(text) {
  let t = String(text || "").replace(/\s+/g, " ").trim().replace(/,?\s*australia$/i, "");
  const out = { street: t, suburb: "", state: "", postcode: "" };
  if (!t) return out;
  const pc = /[,\s]+(\d{4})$/.exec(t);
  if (pc) { out.postcode = pc[1]; t = t.slice(0, pc.index); }
  const st = /[,\s]+(WA|NSW|VIC|QLD|SA|TAS|ACT|NT|Western Australia|New South Wales|Victoria|Queensland|South Australia|Tasmania|Northern Territory|Australian Capital Territory)$/i.exec(t);
  if (st) { out.state = stateCode(st[1]); t = t.slice(0, st.index); }
  t = t.trim().replace(/,$/, "");
  const comma = t.lastIndexOf(",");
  if (comma > -1 && !/\d/.test(t.slice(comma + 1))) {
    out.street = t.slice(0, comma).trim();
    out.suburb = t.slice(comma + 1).trim();
  } else if (pc || st) {
    // No comma: the longest run of last words that's a real suburb (for that postcode first), else the last word
    const words = t.split(" ");
    const forPc = new Set(suburbsFor(out.postcode).map((r) => r.k));
    const real = (s) => forPc.has(keyOf(s)) || lookupSuburb(s).length > 0;
    let n = 0;
    for (let i = Math.min(4, words.length - 1); i >= 1 && !n; i--) if (real(words.slice(-i).join(" "))) n = i;
    n = n || (words.length > 1 ? 1 : 0);
    out.street = words.slice(0, words.length - n).join(" ");
    out.suburb = words.slice(words.length - n).join(" ");
  } else {
    out.street = t;
  }
  if (!out.state && out.postcode) out.state = stateOfPostcode(out.postcode);
  return out;
}

// { street, suburb, state, postcode } -> "Unit 4/91 Scarborough Beach Rd, Scarborough WA 6019"
export function joinAddress(p) {
  const v = (k) => String((p && p[k]) || "").trim();
  const tail = [v("suburb"), v("state"), v("postcode")].filter(Boolean).join(" ");
  return [v("street"), tail].filter(Boolean).join(", ");
}

// Wires up the address boxes in a form: suggestions, the postcode from the suburb, and a note when something doesn't match.
// Returns { reset(text, parsed) }: call it each time the boxes are filled in for a patient.
export function wireAddressInputs({ street, suburb, state, postcode, note, list }) {
  const ready = loadPostcodes().catch((err) => { console.warn("Suburb list not loaded:", err); });
  let autoPc = false;    // the postcode box holds what was filled in from the suburb
  let touched = false;   // staff have typed in the address since it was opened
  const say = (html = "", warn = false) => {
    if (!note) return;
    note.innerHTML = html;
    note.hidden = !html;
    note.style.color = warn ? "#b45309" : "";
  };
  const opts = (items) => {
    if (list) list.innerHTML = items.map((r) => `<option value="${esc(niceSuburb(r.s))}" label="${esc(`${r.st} ${r.pc}`)}"></option>`).join("");
  };
  const pick = (r) => `<button type="button" class="addr-pick" data-sub="${esc(niceSuburb(r.s))}" data-st="${esc(r.st)}" data-pc="${esc(r.pc)}">${
    esc(niceSuburb(r.s))} ${esc(r.st)} ${esc(r.pc)}</button>`;

  function check() {
    if (!postcodesReady()) return;
    const v = suburb.value.trim();
    const pc = postcode.value.trim();
    if (!v) {
      if (/^\d{4}$/.test(pc)) {
        const near = suburbsFor(pc).slice(0, 8);
        say(near.length ? `${esc(pc)} is ${near.map(pick).join(" ")}` : `${esc(pc)} isn't a postcode on the list. Check it.`, !near.length);
      } else say();
      return;
    }
    const hits = lookupSuburb(v);
    if (!hits.length) { say(`“${esc(v)}” isn't on the suburb list. Check the spelling, or save it as typed.`, true); return; }
    if (!pc || hits.some((r) => r.pc === pc && (!state.value || r.st === state.value))) { say(); return; }
    const home = hits.filter((r) => r.st === (state.value || HOME_STATE));
    say(`${esc(niceSuburb(hits[0].s))} is ${(home.length ? home : hits).slice(0, 4).map(pick).join(" ")}, not ${
      esc([state.value, pc].filter(Boolean).join(" "))}. Tap to use it, or save it as typed.`, true);
  }

  async function fromSuburb({ keepState = false } = {}) {
    await ready;
    if (!postcodesReady()) return;
    const hits = lookupSuburb(suburb.value);
    if (!hits.length) { check(); return; }
    const mine = hits.filter((r) => r.st === (state.value || HOME_STATE));
    if (keepState && state.value && !mine.length) {
      say(`${esc(niceSuburb(hits[0].s))} isn't in ${esc(state.value)}. It's ${hits.slice(0, 4).map(pick).join(" ")}`, true);
      return;
    }
    const use = mine.length ? mine : hits;
    if (new Set(use.map((r) => r.st)).size > 1) {
      say(`${esc(niceSuburb(hits[0].s))} is in more than one state: ${use.slice(0, 6).map(pick).join(" ")}`);
      return;
    }
    suburb.value = niceSuburb(use[0].s);   // spelt as on the list
    const pcs = [...new Set(use.map((r) => r.pc))];
    if (!postcode.value.trim() || autoPc) {
      if (pcs.length > 1) { say(`${esc(suburb.value)} has more than one postcode: ${use.map(pick).join(" ")}`); return; }
      state.value = use[0].st;
      postcode.value = pcs[0];
      autoPc = true;
    }
    if (!state.value) state.value = use[0].st;
    check();
  }

  [street, suburb, state, postcode].forEach((el) => el && el.addEventListener("input", () => { touched = true; }));
  suburb.addEventListener("input", async (e) => {
    await ready;
    opts(suburbMatches(suburb.value, { state: state.value }));
    if (!e.inputType || e.inputType === "insertReplacementText") fromSuburb();   // chosen from the suggestions
  });
  suburb.addEventListener("change", () => fromSuburb());
  state.addEventListener("change", () => { touched = true; if (autoPc) postcode.value = ""; fromSuburb({ keepState: true }); });
  postcode.addEventListener("input", async () => {
    postcode.value = postcode.value.replace(/\D/g, "").slice(0, 4);
    autoPc = false;
    await ready;
    if (postcode.value.length === 4 && !state.value) state.value = stateOfPostcode(postcode.value);
    if (!suburb.value.trim() && postcode.value.length === 4) opts(suburbsFor(postcode.value));
    check();
  });
  if (note) note.addEventListener("click", (e) => {
    const b = e.target.closest(".addr-pick");
    if (!b) return;
    suburb.value = b.dataset.sub;
    state.value = b.dataset.st;
    postcode.value = b.dataset.pc;
    autoPc = true;
    touched = true;
    say();
  });

  return {
    // text: the saved one-line address. parsed: it was split from one line (not saved in parts), so split it again with the full list
    reset(text = "", parsed = false) {
      autoPc = false;
      touched = false;
      say();
      opts([]);
      ready.then(() => {
        if (parsed && text && !touched) {
          const p = splitAddress(text);
          if (street) street.value = p.street;
          suburb.value = p.suburb;
          state.value = p.state;
          postcode.value = p.postcode;
        }
        check();
      });
    },
  };
}
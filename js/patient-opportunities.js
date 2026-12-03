// Patient page → Opportunities: packages with visits left, and overdue treatments.
// Shown above Pre-Consultation only when there's something to bring up. Read only.
import { callApi } from './appointments.js';

const TZ = 'Australia/Perth';
const CACHE_MS = 10 * 60 * 1000;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const fmtDay = (k, year) => {
  if (!k) return '';
  return new Date(k + 'T12:00:00+08:00').toLocaleDateString('en-AU', {
    timeZone: TZ, day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : { weekday: 'short' }),
  });
};
const money = (n) => (n > 0 ? '$' + Math.round(n).toLocaleString('en-AU') : '');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const ago = (iso) => {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const d = Math.floor((Date.now() - t) / 864e5);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

const cacheKey = (id) => `opps_v1_${id}`;
const hideKey = (id) => `opps_hide_v1_${id}`;
function readCache(id) {
  try {
    const c = JSON.parse(sessionStorage.getItem(cacheKey(id)) || 'null');
    return c && Date.now() - c.t < CACHE_MS ? c.d : null;
  } catch { return null; }
}
function writeCache(id, d) { try { sessionStorage.setItem(cacheKey(id), JSON.stringify({ t: Date.now(), d })); } catch {} }
function hiddenToday(id) {
  try {
    const h = JSON.parse(localStorage.getItem(hideKey(id)) || '{}');
    const t = todayKey();
    return Object.fromEntries(Object.entries(h).filter(([, d]) => d === t));
  } catch { return {}; }
}
function hideToday(id, key) {
  const h = hiddenToday(id);
  h[key] = todayKey();
  try { localStorage.setItem(hideKey(id), JSON.stringify(h)); } catch {}
}

// Friendlier names for the overdue categories (first match wins; anything else shows as it is)
const CAT_NAMES = [
  [/collagen activ/i, 'Collagen Activator'],
  [/firm|ulthera|\best\b/i, 'Firm / Ulthera / eST'],
  [/hydra ?repair|skin ?remod|collagen growth/i, 'Hydra Repair / Skin Remodelling'],
  [/wrinkle|^wr\b/i, 'Wrinkle Relaxer'],
  [/filler|radiesse/i, 'Filler / Radiesse'],
  [/restora|dermaglow|needling/i, 'RestoraGlow / RF / Skin Needling'],
  [/laser|\bopl\b|peel/i, 'Laser / OPL / Peel'],
  [/body|sculpt/i, 'Body Sculpting'],
];
const catName = (c) => { const hit = CAT_NAMES.find(([re]) => re.test(c || '')); return hit ? hit[1] : String(c || ''); };

// "Xmas2026 Texture A: Genesis Plus FaceX2, …" → name "Xmas2026 Texture A", detail the rest
function pkgName(title) {
  const t = String(title || '').trim();
  const i = t.indexOf(':');
  return i > 3 && i < 40 ? { name: t.slice(0, i).trim(), detail: t.slice(i + 1).trim() } : { name: t, detail: '' };
}
// "Thu, 17 Dec" this year, "24 May 2027" another year
const fmtWhen = (k) => (k && k.slice(0, 4) !== todayKey().slice(0, 4) ? fmtDay(k, true) : fmtDay(k));
// "today" / "tomorrow" / "on Thu, 17 Dec"
function onDay(k) {
  const diff = Math.round((Date.parse(`${k}T00:00:00Z`) - Date.parse(`${todayKey()}T00:00:00Z`)) / 864e5);
  return diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : `on ${fmtWhen(k)}`;
}
const joinList = (a) => (a.length < 2 ? a[0] || '' : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

// The next step for staff (act) and the words to say to the patient (words), for this patient's situation
function planFor(it, d) {
  const today = !!d.inToday;
  const next = d.next && d.next.date ? onDay(d.next.date) : '';
  if (it.kind === 'package') {
    const { name } = pkgName(it.title);
    const left = plural(it.left, 'session');
    const by = it.expires ? ` before ${fmtWhen(it.expires)}` : '';
    if (today && it.usableToday) return {
      act: `Take today's treatment off the package`,
      words: `Today's treatment can come out of your ${name} package. ${it.left > 1 ? `You'll still have ${plural(it.left - 1, 'session')} after today.` : `That uses your last session.`}`,
    };
    if (today) return {
      act: `Book the next session before they leave`,
      words: `You've still got ${left} of ${name} to use${by}. Shall we book the next one while you're here?`,
    };
    if (next && it.usableNext) return {
      act: `Use it ${next}`,
      words: `Just a reminder that your appointment ${next} can come out of your ${name} package. You have ${left} left.`,
    };
    if (next) return {
      act: `Add a session ${next}, or book one`,
      words: `You've still got ${left} of ${name} to use${by}. Would you like to add one to your appointment ${next}?`,
    };
    if (d.dnc) return {
      act: `Bring it up next time they're in`,
      words: `You've still got ${left} of ${name} to use${by}. Shall we book one in?`,
    };
    return {
      act: it.soon ? `Call to book${by}` : `Call to book a session`,
      words: `Hi, it's Dermedica. You've still got ${left} of ${name} to use${by}. When would suit you to come in?`,
    };
  }
  const cat = catName(it.category);
  const last = it.lastVisit ? ` Your last one was ${fmtDay(it.lastVisit, true)}.` : '';
  const paid = it.pkgLeft ? ` It's already prepaid in your package.` : '';
  const inPerson = `It's time for your next ${cat}.${last}${paid} Would you like to book it in?`;
  if (today) return { act: `Offer to book before they leave`, words: `It's time for your next ${cat}.${last}${paid} Would you like to book it in while you're here?` };
  if (next) return { act: `Add it to their visit ${next}`, words: `It's time for your next ${cat}.${last}${paid} Would you like to add it to your appointment ${next}?` };
  const r = it.recall;
  if (d.dnc || (r && r.onHold)) return { act: `Bring it up next time they're in`, words: inPerson };
  if (r && r.with) return { act: `Recall is with ${r.with}: check with them first`, words: `Hi, it's Dermedica. ${inPerson}` };
  return { act: r && r.smsStop ? `Call to book (no texts)` : `Call or text to book`, words: `Hi, it's Dermedica. ${inPerson}` };
}

// One line at the top: what to do, given when they're next in
function headlineHtml(d, items) {
  const short = (it) => {
    if (it.kind !== 'package') return `book ${catName(it.category)}${it.pkgLeft ? ' (prepaid)' : ''}`;
    const { name } = pkgName(it.title);
    return d.inToday && it.usableToday ? `use a ${name} session today` : `use ${name} (${plural(it.left, 'session')} left)`;
  };
  const shown = items.slice(0, 3).map((it) => `<b>${esc(short(it))}</b>`);
  if (items.length > 3) shown.push(`${items.length - 3} more`);
  let lead;
  if (d.inToday) lead = `In today${d.inToday.time ? ` at ${esc(d.inToday.time)}` : ''}. Before they leave:`;
  else if (d.next && d.next.date) lead = `Booked ${esc(onDay(d.next.date))}. At that visit:`;
  else if (d.dnc) lead = `Nothing booked, and no marketing contact. Next time they're in:`;
  else lead = `Nothing booked yet. Worth a call to:`;
  return `<p class="oppx-plan">${lead} ${joinList(shown)}.</p>`;
}

function tileHtml(it, d) {
  const p = planFor(it, d);
  const step = `<div class="oppx-next"><span>Next step</span><b>${esc(p.act)}</b></div>
    <details class="oppx-words"><summary>What to say</summary><p>${esc(p.words)}</p></details>`;
  const foot = `<div class="oppx-foot">
      <button type="button" class="oppx-btn" data-opp-copy="${esc(p.words)}">Copy words</button>
      <button type="button" class="oppx-btn oppx-btn--ghost" data-opp-hide="${esc(it.key)}">Hide today</button>
    </div>`;
  if (it.kind === 'package') {
    const { name, detail } = pkgName(it.title);
    const sub = detail || (it.services || []).filter((s) => s && s !== name).join(', ');
    const badge = it.soon
      ? `<span class="oppx-badge oppx-badge--hot">${it.daysLeft <= 0 ? 'Expires today' : `Expires in ${plural(it.daysLeft, 'day')}`}</span>`
      : it.expires ? `<span class="oppx-badge">Expires ${esc(fmtWhen(it.expires))}</span>` : '';
    return `<article class="oppx-card oppx-card--pkg" data-opp="${esc(it.key)}">
      <div class="oppx-top"><span class="oppx-kicker">Package</span>${badge}</div>
      <div class="oppx-name" title="${esc(it.title)}">${esc(name)}</div>
      <div class="oppx-stat"><b>${esc(plural(it.left, 'session'))} left</b>${it.value ? ` · about ${esc(money(it.value))}` : ''}</div>
      ${sub ? `<div class="oppx-sub" title="${esc(sub)}">${esc(sub)}</div>` : ''}
      ${step}${foot}</article>`;
  }
  const r = it.recall;
  const recallLine = !r ? '' : r.onHold
    ? `Recall on hold${r.holdUntil ? ` until ${fmtWhen(r.holdUntil)}` : ''}`
    : `Recall ${r.with ? `with ${r.with}` : 'waiting'}${r.lastContactAt ? ` · contacted ${ago(r.lastContactAt)}` : ''}`;
  return `<article class="oppx-card oppx-card--od${it.late ? ' is-late' : ''}" data-opp="${esc(it.key)}">
    <div class="oppx-top"><span class="oppx-kicker">Overdue</span>
      <span class="oppx-badge ${it.late ? 'oppx-badge--hot' : 'oppx-badge--warn'}">${esc(it.overdueText)}</span></div>
    <div class="oppx-name" title="${esc(it.category)}">${esc(catName(it.category))}</div>
    ${it.lastVisit ? `<div class="oppx-stat">Last visit <b>${esc(fmtDay(it.lastVisit, true))}</b></div>` : ''}
    ${it.pkgLeft ? `<span class="oppx-chip">${esc(plural(it.pkgLeft, 'prepaid session'))} cover this</span>` : ''}
    ${recallLine ? `<div class="oppx-sub">${esc(recallLine)}${r && r.smsStop ? ' · no texts' : ''}</div>` : ''}
    ${step}${foot}</article>`;
}

function sectionHtml(d, items) {
  // Only the packages still showing (hiding one takes its value off)
  const value = items.filter((it) => it.kind === 'package').reduce((n, it) => n + (Number(it.value) || 0), 0);
  const pills = [
    `<span class="oppx-pill">${items.length} to bring up</span>`,
    value > 0 ? `<span class="oppx-pill oppx-pill--money">${esc(money(value))} prepaid, unused</span>` : '',
    d.inToday ? `<span class="oppx-pill oppx-pill--today">In clinic today${d.inToday.time ? ' · ' + esc(d.inToday.time) : ''}</span>` : '',
    d.dnc ? `<span class="oppx-pill oppx-pill--dnc">No marketing contact: in person only</span>` : '',
  ].join('');
  return `<div class="oppx-head">
      <div class="oppx-ico" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>
      </div>
      <h3 class="oppx-title">Opportunities</h3>
      <div class="oppx-pills">${pills}</div>
    </div>
    ${headlineHtml(d, items)}
    <div class="oppx-grid">${items.map((it) => tileHtml(it, d)).join('')}</div>`;
}
/**
 * Mounts the section above [data-key="preconsult"] inside container.
 * Safe to call before the Pre-Consultation section exists: it waits for it.
 * Returns a cleanup function (call it when leaving the patient).
 */
export function mountOpportunities(container, { patientId } = {}) {
  if (!container || !patientId) return () => {};
  let dead = false;
  let el = null;
  let obs = null;
  let data = readCache(patientId);

  function render() {
    if (!el || dead) return;
    const hid = hiddenToday(patientId);
    const items = ((data && data.items) || []).filter((it) => !hid[it.key]);
    if (!items.length) { el.hidden = true; el.innerHTML = ''; return; }
    const appearing = el.hidden;
    el.innerHTML = sectionHtml(data, items);
    el.hidden = false;
    if (appearing) { el.classList.remove('is-in'); void el.offsetWidth; el.classList.add('is-in'); }
  }

  function onClick(e) {
    const hideBtn = e.target.closest('[data-opp-hide]');
    if (hideBtn) {
      const key = hideBtn.dataset.oppHide;
      hideToday(patientId, key);
      const card = hideBtn.closest('.oppx-card');
      if (card) { card.classList.add('is-going'); setTimeout(render, 180); } else render();
      return;
    }
    const copyBtn = e.target.closest('[data-opp-copy]');
    if (copyBtn) {
      navigator.clipboard?.writeText(copyBtn.dataset.oppCopy).then(() => {
        const was = copyBtn.textContent;
        copyBtn.textContent = 'Copied';
        setTimeout(() => { copyBtn.textContent = was; }, 1200);
      }).catch(() => {});
    }
  }

  function place() {
    const anchor = container.querySelector('[data-key="preconsult"]');
    if (!anchor) return false;
    el = document.createElement('section');
    el.className = 'oppx';
    el.dataset.key = 'opps';
    el.hidden = true;
    el.setAttribute('aria-label', 'Opportunities');
    anchor.before(el);
    el.addEventListener('click', onClick);
    render();   // instant from the cache, if there is one
    return true;
  }
  if (!place()) {
    obs = new MutationObserver(() => { if (place()) { obs.disconnect(); obs = null; } });
    obs.observe(container, { childList: true, subtree: true });
  }

  async function load() {
    try {
      const res = await callApi({ action: 'patientOpps', patientId });
      if (dead || !res || !res.ok) return;
      data = res;
      writeCache(patientId, res);
      render();
    } catch (err) {
      console.warn('Opportunities not loaded', err);   // quietly shows nothing
    }
  }
  load();

  // The Pre-Consultation Refresh button reads these again too
  function onRefresh(e) {
    if (e.target.closest("[data-action='refresh-pc']")) load();
  }
  container.addEventListener('click', onRefresh);

  function cleanup() {
    if (dead) return;
    dead = true;
    if (obs) obs.disconnect();
    if (el) { el.removeEventListener('click', onClick); el.remove(); }
    container.removeEventListener('click', onRefresh);
    window.removeEventListener('hashchange', onHash);
  }
  // Left the patient: the page is gone. A hash change that keeps this patient open leaves it alone.
  function onHash() { setTimeout(() => { if (!container.isConnected) cleanup(); }, 0); }
  window.addEventListener('hashchange', onHash);
  // If Pre-Consultation never appears (e.g. patient not found), stop waiting after 20 seconds
  setTimeout(() => { if (obs) { obs.disconnect(); obs = null; } }, 20000);
  return cleanup;
}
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

// What to say, in one line
function sayFor(it, d) {
  const today = !!d.inToday;
  if (it.kind === 'package') {
    const left = plural(it.left, 'session');
    if (today && it.usableToday) return `They can use one of their ${left} today.`;
    if (it.soon) return `Their ${it.title} expires ${fmtDay(it.expires)} with ${left} left${it.value ? ` (about ${money(it.value)})` : ''}.`;
    if (it.usableNext) return `They're booked ${fmtDay(d.next.date)}. Remind them to use their package then.`;
    return `${left} of ${it.title} still to use.`;
  }
  if (it.pkgLeft) return `Due for ${it.category}, and ${plural(it.pkgLeft, 'prepaid session')} cover it.`;
  return today
    ? `Last ${it.category} was ${fmtDay(it.lastVisit, true)}. Offer to book it before they leave.`
    : `Last ${it.category} was ${fmtDay(it.lastVisit, true)}. Offer to book their next one.`;
}

function tileHtml(it, d) {
  const say = sayFor(it, d);
  const foot = `<div class="oppx-foot">
      <button type="button" class="oppx-btn" data-opp-copy="${esc(say)}">Copy</button>
      <button type="button" class="oppx-btn oppx-btn--ghost" data-opp-hide="${esc(it.key)}">Hide today</button>
    </div>`;
  if (it.kind === 'package') {
    const badge = it.soon
      ? `<span class="oppx-badge oppx-badge--hot">${it.daysLeft <= 0 ? 'Expires today' : `Expires in ${plural(it.daysLeft, 'day')}`}</span>`
      : it.expires ? `<span class="oppx-badge">Expires ${esc(fmtDay(it.expires))}</span>` : '';
    return `<article class="oppx-card oppx-card--pkg" data-opp="${esc(it.key)}">
      <div class="oppx-top"><span class="oppx-kicker">Package</span>${badge}</div>
      <div class="oppx-name">${esc(it.title)}</div>
      <div class="oppx-meta"><b>${esc(plural(it.left, 'session'))} left</b>${it.value ? ` · about ${esc(money(it.value))}` : ''}</div>
      ${it.services.length ? `<div class="oppx-meta">${esc(it.services.join(', '))}</div>` : ''}
      <div class="oppx-say">${esc(say)}</div>${foot}</article>`;
  }
  const r = it.recall;
  const recallLine = !r ? '' : r.onHold
    ? `Recall: on hold${r.holdUntil ? ` until ${fmtDay(r.holdUntil)}` : ''}`
    : `Recall: ${r.with ? `with ${r.with}` : 'waiting'}${r.lastContactAt ? ` · contacted ${ago(r.lastContactAt)}` : ''}`;
  return `<article class="oppx-card oppx-card--od${it.late ? ' is-late' : ''}" data-opp="${esc(it.key)}">
    <div class="oppx-top"><span class="oppx-kicker">Overdue</span>
      <span class="oppx-badge ${it.late ? 'oppx-badge--hot' : 'oppx-badge--warn'}">${esc(it.overdueText)}</span></div>
    <div class="oppx-name">${esc(it.category)}</div>
    ${it.lastVisit ? `<div class="oppx-meta">Last visit <b>${esc(fmtDay(it.lastVisit, true))}</b></div>` : ''}
    ${it.pkgLeft ? `<span class="oppx-chip">${esc(plural(it.pkgLeft, 'prepaid session'))} cover this</span>` : ''}
    ${recallLine ? `<div class="oppx-meta">${esc(recallLine)}${r && r.smsStop ? ' · no texts' : ''}</div>` : ''}
    <div class="oppx-say">${esc(say)}</div>${foot}</article>`;
}

function sectionHtml(d, items) {
  const t = d.totals || {};
  const pills = [
    `<span class="oppx-pill">${esc(plural(items.length, 'thing'))} to bring up</span>`,
    t.value > 0 ? `<span class="oppx-pill oppx-pill--money">${esc(money(t.value))} unused</span>` : '',
    d.inToday
      ? `<span class="oppx-pill oppx-pill--today">In clinic today${d.inToday.time ? ' · ' + esc(d.inToday.time) : ''}</span>`
      : d.next ? `<span class="oppx-pill">Next visit ${esc(fmtDay(d.next.date))}</span>` : '',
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
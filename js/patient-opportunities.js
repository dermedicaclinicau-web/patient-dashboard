// Patient page → Opportunities: packages with visits left, and overdue treatments.
// Shown above Pre-Consultation only when there's something to bring up.
// Staff record what the patient said: will book in 1–2 weeks / 1–2 months / 2+ months (the card comes back then,
// with a reminder for whoever recorded it), or not interested (with why). Saved in opp_outcomes, so everyone sees it.
// An outcome only holds while the situation is the same: a new visit for that treatment, or a package session used,
// brings the card back.
import { callApi } from './appointments.js';
import { db, auth } from './firebase-config.js';
import {
  collection, doc, getDocs, query, where, setDoc, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { completeReminder } from './reminders.js';
import { showToast } from './utils.js';

const TZ = 'Australia/Perth';
const CACHE_MS = 10 * 60 * 1000;
const COL = 'opp_outcomes';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const keyOf = (iso) => { const t = Date.parse(iso || ''); return t ? new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(t)) : ''; };
const addDaysKey = (k, n) => { const [y, m, d] = k.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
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

// What the patient said. days: how long the card stays off (and when the reminder is due).
const OUTCOMES = {
  book_2w: { days: 14, chip: '1–2 wks', label: 'Will book in 1–2 weeks', said: 'in 1–2 weeks' },
  book_2m: { days: 60, chip: '1–2 mths', label: 'Will book in 1–2 months', said: 'in 1–2 months' },
  book_later: { days: 90, chip: '2+ mths', label: 'Will book in more than 2 months', said: 'in more than 2 months' },
  not_interested: { days: 0, label: 'Not interested' },
};
const REASONS = [
  { l: 'Cost' },
  { l: 'Happy as they are' },
  { l: "Doesn't want this treatment any more" },
  { l: 'Having it done elsewhere' },
  { l: 'Not a good time (health, pregnancy, travel)' },
  { l: "Didn't like the result last time" },
  { l: 'Wants a refund instead', pkg: true },
  { l: 'Other', other: true },
];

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
const titleOf = (it) => (it.kind === 'package' ? pkgName(it.title).name : catName(it.category));
// The situation an outcome was recorded for: a new visit, or a session used, makes it out of date
const sigOf = (it) => (it.kind === 'package' ? `p|${Number(it.left) || 0}` : `o|${it.lastVisit || ''}`);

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

// What the patient said: one tap for later, a short "why" for not interested
function outcomeRowHtml(it) {
  const k = esc(it.key);
  return `<div class="oppx-out" role="group" aria-label="What the patient said">
      <span class="oppx-out-l">Will book in</span>
      ${['book_2w', 'book_2m', 'book_later'].map((o) =>
        `<button type="button" data-opp-out="${o}" data-opp-key="${k}" title="${esc(OUTCOMES[o].label)}: off Opportunities until then, with a reminder">${OUTCOMES[o].chip}</button>`).join('')}
      <button type="button" class="is-no" data-opp-out="not_interested" data-opp-key="${k}">Not interested</button>
    </div>`;
}

function tileHtml(it, d) {
  const p = planFor(it, d);
  const step = `<div class="oppx-next"><span>Next step</span><b>${esc(p.act)}</b></div>
    <details class="oppx-words"><summary>What to say</summary><p>${esc(p.words)}</p></details>
    ${outcomeRowHtml(it)}`;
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

// Put aside: what was said, who said it, and Undo
function asideHtml(list) {
  if (!list.length) return '';
  return `<details class="oppx-aside"><summary>${list.length} put aside</summary><ul>${list.map(({ it, o }) => {
    const what = o.outcome === 'not_interested'
      ? `Not interested${o.reason ? `: ${o.reason}` : ''}`
      : `${OUTCOMES[o.outcome].label} · back ${fmtWhen(o.until)}`;
    const who = [o.by, o.at ? fmtDay(keyOf(o.at)) : ''].filter(Boolean).join(', ');
    return `<li><b>${esc(titleOf(it))}</b><span>${esc(what)}</span>
      ${o.note ? `<small>“${esc(o.note)}”</small>` : ''}${who ? `<small>${esc(who)}</small>` : ''}
      <button type="button" class="oppx-btn oppx-btn--ghost" data-opp-undo="${esc(it.key)}">Undo</button></li>`;
  }).join('')}</ul></details>`;
}

function sectionHtml(d, items, aside) {
  // Only the packages still showing (hiding one takes its value off)
  const value = items.filter((it) => it.kind === 'package').reduce((n, it) => n + (Number(it.value) || 0), 0);
  const pills = [
    items.length ? `<span class="oppx-pill">${items.length} to bring up</span>` : `<span class="oppx-pill">Nothing to bring up now</span>`,
    value > 0 ? `<span class="oppx-pill oppx-pill--money">${esc(money(value))} prepaid, unused</span>` : '',
    d.inToday ? `<span class="oppx-pill oppx-pill--today">In clinic today${d.inToday.time ? ' · ' + esc(d.inToday.time) : ''}</span>` : '',
    d.dnc && items.length ? `<span class="oppx-pill oppx-pill--dnc">No marketing contact: in person only</span>` : '',
  ].join('');
  return `<div class="oppx-head">
      <div class="oppx-ico" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/></svg>
      </div>
      <h3 class="oppx-title">Opportunities</h3>
      <div class="oppx-pills">${pills}</div>
    </div>
    ${items.length ? `${headlineHtml(d, items)}<div class="oppx-grid">${items.map((it) => tileHtml(it, d)).join('')}</div>` : ''}
    ${asideHtml(aside)}`;
}

// "Not interested": why, and an optional note. → { reason, note } or null (cancelled)
function askWhy(it) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    const reasons = REASONS.filter((r) => !r.pkg || it.kind === 'package');
    const dlg = document.createElement('dialog');
    dlg.className = 'dialog oppx-dlg';
    dlg.innerHTML = `<form class="dialog-body">
        <h2 class="serif">Not interested in ${esc(titleOf(it))}?</h2>
        <p class="muted">It comes off Opportunities for this patient, and comes back by itself if ${it.kind === 'package'
          ? 'they use a session from the package' : 'they have this treatment again'}.</p>
        <div class="oppx-reasons" role="radiogroup" aria-label="Why">
          ${reasons.map((r) => `<label class="oppx-reason"><input type="radio" name="why" value="${esc(r.l)}"${r.other ? ' data-other' : ''} /> ${esc(r.l)}</label>`).join('')}
        </div>
        <label class="field full"><span>Note <small data-role="need">(optional)</small></span>
          <textarea name="note" rows="2" maxlength="300" placeholder="e.g. Moving to Melbourne in March"></textarea></label>
        <p class="form-error" role="alert"></p>
        <div class="dialog-actions">
          <button type="button" class="btn-ghost" data-x>Cancel</button>
          <button type="submit" class="btn-primary">Save</button>
        </div>
      </form>`;
    const form = dlg.querySelector('form');
    const err = dlg.querySelector('.form-error');
    form.addEventListener('change', () => {
      const other = form.querySelector('input[name="why"]:checked[data-other]');
      dlg.querySelector('[data-role="need"]').textContent = other ? '(needed for Other)' : '(optional)';
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const pick = form.querySelector('input[name="why"]:checked');
      const note = form.elements.note.value.trim();
      if (!pick) { err.textContent = 'Choose why.'; return; }
      if (pick.hasAttribute('data-other') && !note) { err.textContent = 'Add a note for Other.'; form.elements.note.focus(); return; }
      finish({ reason: pick.value, note });
      dlg.close();
    });
    dlg.querySelector('[data-x]').addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => { finish(null); dlg.remove(); });
    document.body.appendChild(dlg);
    dlg.showModal();
  });
}

/**
 * Mounts the section above [data-key="preconsult"] inside container.
 * Safe to call before the Pre-Consultation section exists: it waits for it.
 * patientName: a function returning the patient's name (for the follow-up reminder).
 * Fires "opps-reminder" on container when a reminder is added or taken off.
 * Returns a cleanup function (call it when leaving the patient).
 */
export function mountOpportunities(container, { patientId, staff = null, patientName = () => '' } = {}) {
  if (!container || !patientId) return () => {};
  let dead = false;
  let el = null;
  let obs = null;
  let busy = false;
  let data = readCache(patientId);
  let outcomes = {};
  let outcomesLoaded = false;

  const docId = (key) => `${patientId}__${key}`.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 500);
  const me = () => {
    const uid = auth.currentUser && auth.currentUser.uid;
    if (!uid) throw Object.assign(new Error('Not signed in'), { code: 'UNAUTHORIZED' });
    return { uid, name: String((staff && staff.name) || 'Staff').slice(0, 120) };
  };
  const reminderChanged = () => container.dispatchEvent(new CustomEvent('opps-reminder'));

  // The outcome that keeps this card off Opportunities right now, or null
  function asideOf(it) {
    const o = outcomes[it.key];
    if (!o || !OUTCOMES[o.outcome] || o.sig !== sigOf(it)) return null;
    if (o.outcome === 'not_interested') return o;
    return o.until && o.until > todayKey() ? o : null;
  }

  function render() {
    if (!el || dead) return;
    if (!outcomesLoaded) { el.hidden = true; return; }   // nothing shows, then disappears a moment later
    const hid = hiddenToday(patientId);
    const items = [], aside = [];
    ((data && data.items) || []).forEach((it) => {
      if (hid[it.key]) return;
      const o = asideOf(it);
      if (o) aside.push({ it, o }); else items.push(it);
    });
    if (!items.length && !aside.length) { el.hidden = true; el.innerHTML = ''; return; }
    const was = el.querySelector('.oppx-aside');
    const asideOpen = !!(was && was.open);
    const appearing = el.hidden;
    el.innerHTML = sectionHtml(data, items, aside);
    el.classList.toggle('is-quiet', !items.length);
    const now = el.querySelector('.oppx-aside');
    if (now && asideOpen) now.open = true;
    el.hidden = false;
    if (appearing) { el.classList.remove('is-in'); void el.offsetWidth; el.classList.add('is-in'); }
  }

  // Saved first, then the reminder (a reminder that fails doesn't undo the outcome)
  async function saveOutcome(it, outcome, { reason = '', note = '' } = {}) {
    const who = me();
    const def = OUTCOMES[outcome];
    const at = new Date().toISOString();
    const until = def.days ? addDaysKey(todayKey(), def.days) : '';
    const prev = outcomes[it.key];
    const taskRef = def.days ? doc(collection(db, 'staff-task-list')) : null;
    const o = {
      patientId: String(patientId), key: String(it.key), kind: it.kind === 'package' ? 'package' : 'overdue',
      title: titleOf(it).slice(0, 150), sig: sigOf(it),
      outcome, reason: String(reason).slice(0, 80), note: String(note).slice(0, 300), until,
      taskId: taskRef ? taskRef.id : '', by: who.name, byUid: who.uid, at,
      log: [...(prev && Array.isArray(prev.log) ? prev.log : []),
        { outcome, reason: String(reason).slice(0, 80), note: String(note).slice(0, 300), until, by: who.name, at }].slice(-30),
    };
    await setDoc(doc(db, COL, docId(it.key)), o);
    outcomes[it.key] = o;

    let reminded = false;
    if (taskRef) {
      const name = String(patientName() || '').slice(0, 120);
      const what = it.kind === 'package' ? `a ${pkgName(it.title).name} session` : catName(it.category);
      try {
        await setDoc(taskRef, {
          patientId: String(patientId), patientName: name,
          taskText: `Follow up ${name || 'this patient'}: they said they'd book ${what} ${def.said}.`.slice(0, 500),
          dueDate: until, status: 'Open',
          assignedToId: who.uid, assignedToName: who.name,
          createdAt: serverTimestamp(), createdBy: who.name, createdByUid: who.uid,
          notes: [], history: [{ at, by: who.name, what: 'Added from Opportunities' }],
        });
        reminded = true;
        reminderChanged();
      } catch (err) {
        console.warn('Follow-up reminder not added:', err);
      }
    }
    return { o, reminded };
  }

  async function record(key, outcome, btn) {
    const it = ((data && data.items) || []).find((x) => x.key === key);
    const def = OUTCOMES[outcome];
    if (!it || !def || busy) return;
    let extra = {};
    if (outcome === 'not_interested') {
      extra = await askWhy(it);
      if (!extra || dead) return;
    }
    busy = true;
    const card = btn.closest('.oppx-card');
    const btns = card ? [...card.querySelectorAll('[data-opp-out]')] : [btn];
    btns.forEach((b) => { b.disabled = true; });
    try {
      const { o, reminded } = await saveOutcome(it, outcome, extra);
      if (card) { card.classList.add('is-going'); setTimeout(render, 180); } else render();
      showToast(def.days
        ? `Back on Opportunities ${fmtWhen(o.until)}.${reminded ? ' A reminder to follow up is on your list.' : ''}`
        : 'Saved. It\'s off Opportunities for this patient.');
    } catch (err) {
      console.error('Opportunity outcome not saved:', err);
      showToast(err && err.code === 'permission-denied'
        ? "Couldn't save. The opp_outcomes Firestore rule needs publishing."
        : "Couldn't save. Try again.");
      btns.forEach((b) => { b.disabled = false; });
    } finally {
      busy = false;
    }
  }

  async function undo(key, btn) {
    const prev = outcomes[key];
    if (!prev || busy) return;
    busy = true;
    btn.disabled = true;
    try {
      const who = me();
      const at = new Date().toISOString();
      const o = {
        ...prev, outcome: 'cleared', reason: '', note: '', until: '', taskId: '', by: who.name, byUid: who.uid, at,
        log: [...(Array.isArray(prev.log) ? prev.log : []), { outcome: 'cleared', reason: '', note: '', until: '', by: who.name, at }].slice(-30),
      };
      await setDoc(doc(db, COL, docId(key)), o);
      outcomes[key] = o;
      if (prev.taskId) {
        completeReminder(prev.taskId, staff).then(reminderChanged)
          .catch((err) => console.warn('The follow-up reminder was not marked done:', err));
      }
      render();
      showToast('Back on Opportunities.');
    } catch (err) {
      console.error('Undo failed:', err);
      showToast("Couldn't undo. Try again.");
      if (btn.isConnected) btn.disabled = false;
    } finally {
      busy = false;
    }
  }

  function onClick(e) {
    const outBtn = e.target.closest('[data-opp-out]');
    if (outBtn) { record(outBtn.dataset.oppKey, outBtn.dataset.oppOut, outBtn); return; }
    const undoBtn = e.target.closest('[data-opp-undo]');
    if (undoBtn) { undo(undoBtn.dataset.oppUndo, undoBtn); return; }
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
    render();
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
  async function loadOutcomes() {
    try {
      const snap = await getDocs(query(collection(db, COL), where('patientId', '==', String(patientId))));
      const next = {};
      snap.forEach((s) => { const x = s.data(); if (x && x.key) next[x.key] = x; });
      outcomes = next;
    } catch (err) {
      console.warn('Opportunity outcomes not loaded', err);   // the cards still show
    }
    outcomesLoaded = true;
    if (!dead) render();
  }
  load();
  loadOutcomes();

  // The Pre-Consultation Refresh button reads these again too
  function onRefresh(e) {
    if (e.target.closest("[data-action='refresh-pc']")) { load(); loadOutcomes(); }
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
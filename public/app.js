const $ = (s) => document.querySelector(s);
const app = $('#app');
let state = null; // { me, boat, settings, events, crew, availability }
let ctx = null;   // { email, user, boats, app }
let boatSlug = null;

// ---------- helpers ----------
async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    ...opts,
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

const bapi = (path, opts) => api(`/boats/${boatSlug}${path}`, opts);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2500);
}

const fmtDate = (iso, days = 1) => {
  const d = new Date(iso + 'T12:00:00');
  const s = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  if (days <= 1) return s;
  const e = new Date(d); e.setDate(e.getDate() + days - 1);
  return `${s} – ${e.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' })}`;
};
const today = () => new Date().toISOString().slice(0, 10);
const eventLabel = (e) => e.series + (e.race ? ` R${e.race}` : '');
const NEXT = { '': 'in', in: 'maybe', maybe: 'out', out: '' };
const SYMBOL = { in: '✓', maybe: '?', out: '✗', '': '' };

function availMap() {
  const m = new Map();
  for (const a of state.availability) m.set(`${a.user_id}:${a.event_id}`, a);
  return m;
}

// Work out how well crewed a race day is.
function assess(event, amap) {
  const { minCrew, requiredTags = [] } = state.settings;
  const active = state.crew.filter((c) => c.status === 'active');
  const by = { in: [], maybe: [], out: [], none: [] };
  for (const c of active) {
    const a = amap.get(`${c.id}:${event.id}`);
    by[a ? a.status : 'none'].push(c);
  }
  const missing = requiredTags.filter((t) => !by.in.some((c) => c.tags.includes(t)));
  const missingWithMaybe = requiredTags.filter((t) => ![...by.in, ...by.maybe].some((c) => c.tags.includes(t)));
  let level = 'ok';
  if (by.in.length < minCrew || missing.length) {
    level = by.in.length + by.maybe.length >= minCrew && !missingWithMaybe.length ? 'warn' : 'short';
  }
  if (event.status === 'cancelled') level = 'cancelled';
  return { by, missing, level };
}

// ---------- header photo ----------
const focusPos = (f) => `${f?.x ?? 50}% ${f?.y ?? 50}%`;
function applyHero(version, focus) {
  const hero = document.querySelector('.hero');
  hero.style.backgroundImage = version
    ? `url(/api/boats/${boatSlug}/hero?v=${encodeURIComponent(version)}), url(/hero.svg)`
    : '';
  hero.style.backgroundPosition = version ? `${focusPos(focus)}, 75% 55%` : '';
  hero.classList.toggle('photo', !!version);
}

// Resize in the browser so uploads stay small (D1 rows are capped at 2 MB).
async function resizeToJpeg(file, maxW = 2000) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxW / bmp.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.75, 0.65, 0.5]) {
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (blob.size < 1_400_000) return blob;
  }
  throw new Error('Could not make that photo small enough');
}

// ---------- rendering ----------
let view = new URLSearchParams(location.search).get('view') || localStorage.getItem('view') || 'tiles';
const initials = (n) => n.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const hue = (id) => (id * 67) % 360;
// Crew see each other by nickname when one is set; admins also see the full name.
const dn = (c) => c.nickname || c.name;
const fullLabel = (c) => (c.nickname && c.nickname !== c.name ? `${c.nickname} (${c.name})` : c.name);
const avatar = (c, cls = '') => `<span class="av ${cls}" style="--h:${hue(c.id)}" title="${esc(fullLabel(c))}">${esc(initials(dn(c)))}</span>`;

function render() {
  const { me, settings, events, crew } = state;
  $('#title').textContent = state.boat.name;
  document.title = `${state.boat.name} · ${ctx.app.appName || 'Crew planner'}`;
  applyHero(settings.heroVersion, settings.heroFocus);
  $('#club').textContent = [ctx.app.club, ctx.app.appName || 'Crew planner'].filter(Boolean).join(' · ');
  $('#nav').hidden = false;
  $('#btn-admin').hidden = !me.canAdmin;
  renderBoatPicker();
  const pending = crew.filter((c) => c.status === 'pending').length;
  $('#btn-admin').innerHTML = pending ? `Admin <span class="badge">${pending}</span>` : 'Admin';
  $('#btn-admin').classList.toggle('attention', !!pending);
  $('#view-tiles').classList.toggle('on', view === 'tiles');
  $('#view-grid').classList.toggle('on', view === 'grid');

  const amap = availMap();
  const showPast = $('#show-past').checked;
  const visible = events.filter((e) => showPast || e.date >= today());
  const upcoming = events.filter((e) => e.date >= today() && e.status !== 'cancelled');
  const shortSoon = upcoming.slice(0, 6).filter((e) => assess(e, amap).level !== 'ok').length;
  const mineBlank = upcoming.filter((e) => !amap.get(`${me.id}:${e.id}`)).length;
  $('#tagline').textContent = upcoming.length
    ? `Next up: ${fmtDate(upcoming[0].date, upcoming[0].days)}, ${eventLabel(upcoming[0])}. ${shortSoon ? `${shortSoon} of the next 6 race days need more crew.` : 'The next 6 race days are crewed.'}`
    : 'No upcoming race days.';

  const notCrew = !me.onCrew ? `<p class="notice">You're viewing ${esc(state.boat.name)} as a system admin, not as crew.</p>` : '';
  const waiting = me.canAdmin ? state.crew.filter((c) => c.status === 'pending').length : 0;
  const joinBanner = waiting
    ? `<div class="join-alert" role="status"><span>🙋 <b>${waiting} join request${waiting > 1 ? 's' : ''} waiting</b> for your approval.</span><button class="primary" data-review-joins>Review</button></div>` : '';
  const intro = joinBanner + notCrew + `<div class="hello">
      <h2>Hi ${esc(dn(me))}</h2>
      <p>${mineBlank ? `You haven't answered ${mineBlank} upcoming race day${mineBlank > 1 ? 's' : ''} yet.` : "You've answered every upcoming race day. Thanks!"}
      We need ${settings.minCrew} crew${settings.requiredTags?.length ? `, including ${esc(settings.requiredTags.join(' and '))}` : ''}.</p>
    </div>`;

  app.innerHTML = intro + (view === 'tiles' ? renderTiles(visible, amap) : renderGrid(visible, amap));
}

function statusLine(e, by, missing, level) {
  const { minCrew } = state.settings;
  if (level === 'cancelled') return 'Cancelled';
  const bits = [];
  if (by.in.length < minCrew) bits.push(`${minCrew - by.in.length} short`);
  if (missing.length) bits.push(`no ${missing.join(' or ')}`);
  if (!bits.length) return 'Crewed';
  return bits.join(' · ') + (level === 'warn' ? ' (the maybes would cover it)' : '');
}

function renderTiles(visible, amap) {
  const { me, settings } = state;
  if (!visible.length) return '<p class="empty">No race days to show.</p>';
  // One block per series (Earlybird, Spring...), blocks in order of their first date, races in date order.
  const groups = new Map();
  for (const e of visible) {
    if (!groups.has(e.series)) groups.set(e.series, []);
    groups.get(e.series).push(e);
  }
  const short = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const out = [];
  for (const [series, evs] of groups) {
    const first = evs[0].date, last = evs[evs.length - 1].date;
    const racing = evs.filter((e) => e.race).length;
    out.push(`<section class="series"><header class="series-head"><h3>${esc(series)}</h3>
      <span>${first === last ? short(first) : `${short(first)} – ${short(last)}`}${racing > 1 ? ` · ${racing} races` : ''}</span></header><div class="tiles">`);
    for (const e of evs) out.push(tile(e, amap));
    out.push('</div></section>');
  }
  return out.join('');
}

function tile(e, amap) {
  const { me, settings } = state;
  {
    const d = new Date(e.date + 'T12:00:00');
    const { by, missing, level } = assess(e, amap);
    const mine = amap.get(`${me.id}:${e.id}`)?.status || '';
    const total = Math.max(settings.minCrew, by.in.length + by.maybe.length);
    const pct = (n) => `${(100 * n) / total}%`;
    return `<article class="tile ${level}${e.date < today() ? ' past' : ''}">
      <div class="tile-top">
        <div class="date"><span>${d.toLocaleDateString('en-GB', { weekday: 'short' })}</span><b>${d.getDate()}</b><span>${d.toLocaleDateString('en-GB', { month: 'short' })}</span></div>
        <div class="what"><b>${esc(e.race ? `Race ${e.race}` : e.series)}</b>
          <span>${e.days > 1 ? `${e.days} days · ` : ''}${e.start_time ? `First gun ${esc(e.start_time)} · ` : ''}${e.status === 'confirmed' ? 'Confirmed' : esc(e.status[0].toUpperCase() + e.status.slice(1)) + ' date'}</span></div>
        <div class="num"><b>${by.in.length}</b><span>/${settings.minCrew}</span></div>
      </div>
      <div class="bar"><i class="in" style="width:${pct(by.in.length)}"></i><i class="maybe" style="width:${pct(by.maybe.length)}"></i></div>
      <p class="state">${esc(statusLine(e, by, missing, level))}</p>
      ${e.note ? `<p class="note">${esc(e.note)}</p>` : ''}
      <div class="who">${by.in.map((c) => avatar(c, 'in')).join('')}${by.maybe.map((c) => avatar(c, 'maybe')).join('')}${by.out.map((c) => avatar(c, 'out')).join('')}</div>
      <div class="choose" data-event="${e.id}" ${me.onCrew ? '' : 'hidden'}>
        ${['in', 'maybe', 'out'].map((st) => `<button data-set="${st}" class="${st}${mine === st ? ' on' : ''}">${{ in: "I'm in", maybe: 'Maybe', out: "Can't" }[st]}</button>`).join('')}
      </div>
    </article>`;
  }
}

function renderGrid(visible, amap) {
  const { me, settings, crew } = state;
  const people = crew.filter((c) => c.status === 'active').sort((a, b) => (a.id === me.id ? -1 : b.id === me.id ? 1 : 0));
  const head = `<tr><th class="sticky">Race day</th><th>Crew</th>${people
    .map((p) => `<th class="person${p.id === me.id ? ' mine' : ''}" title="${p.id === me.id ? 'Tap to change your name or nickname' : esc(p.tags.join(', '))}">${avatar(p)}<span>${esc(dn(p))}</span>${p.tags.length ? `<small>${esc(p.tags.join(', '))}</small>` : ''}</th>`)
    .join('')}</tr>`;
  const rows = visible.map((e) => {
    const { by, missing, level } = assess(e, amap);
    const cells = people.map((p) => {
      const a = amap.get(`${p.id}:${e.id}`);
      const st = a ? a.status : '';
      const editable = p.id === me.id || me.canAdmin;
      return `<td class="cell ${st}${p.id === me.id ? ' mine' : ''}${editable ? ' editable' : ''}" data-crew="${p.id}" data-event="${e.id}" title="${esc(a?.note || '')}"><span>${SYMBOL[st]}</span></td>`;
    });
    return `<tr class="${level}${e.date < today() ? ' past' : ''}">
      <th class="sticky"><b>${esc(fmtDate(e.date, e.days))}</b><span>${esc(eventLabel(e))}</span></th>
      <td class="count"><span class="chip"><b>${by.in.length}</b>/${settings.minCrew}${by.maybe.length ? ` +${by.maybe.length}?` : ''}</span>${level !== 'ok' ? `<small>${esc(statusLine(e, by, missing, level).replace(/ \(.*\)/, ''))}</small>` : ''}</td>
      ${cells.join('')}</tr>`;
  });
  return `<p class="legend">Tap a cell in your column to cycle <span class="key in">✓ in</span> <span class="key maybe">? maybe</span> <span class="key out">✗ out</span>${me.canAdmin ? '. As an admin you can edit anyone.' : '.'}</p>
    <div class="panel scroll"><table class="board"><thead>${head}</thead><tbody>${rows.join('') || '<tr><td colspan="99">No race days.</td></tr>'}</tbody></table></div>`;
}

async function load() {
  state = await bapi('/board');
  render();
}

function renderBoatPicker() {
  let sel = $('#boat-picker');
  if (ctx.boats.length < 2) { if (sel) sel.hidden = true; return; }
  sel.hidden = false;
  sel.innerHTML = ctx.boats.map((b) => `<option value="${esc(b.slug)}" ${b.slug === boatSlug ? 'selected' : ''}>${esc(b.name)}${b.notCrew ? ' (admin view)' : ''}</option>`).join('');
}
$('#boat-picker').onchange = (ev) => { boatSlug = ev.target.value; localStorage.setItem('boat', boatSlug); load(); };

async function boot() {
  try {
    ctx = await api('/me');
    if (ctx.app?.appName) document.title = ctx.app.appName;
    if (!ctx.boats.length) return renderNotCrew();
    const want = new URLSearchParams(location.search).get('boat') || localStorage.getItem('boat');
    boatSlug = (ctx.boats.find((b) => b.slug === want) || ctx.boats.find((b) => !b.notCrew) || ctx.boats[0]).slug;
    await load();
    if (location.hash === '#admin' && state.me.canAdmin) $('#btn-admin').click();
  } catch (e) {
    if (e.status === 403) return renderNotCrew();
    app.innerHTML = `<div class="card"><p class="error">${esc(e.message)}</p></div>`;
  }
}

function renderNotCrew() {
  const pending = ctx?.pending?.length ? `<p>Your request to join ${esc(ctx.pending.join(', '))} is waiting for a crew admin.</p>` : '';
  app.innerHTML = `<div class="card"><h2>You're not on a crew yet</h2>${pending}
    <p>Signed in as ${esc(ctx?.email || '')}. Ask a skipper to add you, or <a href="/join">send a request to join</a>.</p></div>`;
}

// ---------- interactions ----------
app.addEventListener('click', (ev) => {
  const td = ev.target.closest('td.cell.editable');
  if (!td) return;
  const crewId = Number(td.dataset.crew), eventId = Number(td.dataset.event);
  const cur = state.availability.find((a) => a.user_id === crewId && a.event_id === eventId);
  setMine(crewId, eventId, NEXT[cur ? cur.status : ''] || null);
});

app.addEventListener('click', (ev) => {
  const b = ev.target.closest('.choose button[data-set]');
  if (!b) return;
  // tapping the current answer again clears it
  setMine(state.me.id, Number(b.parentElement.dataset.event), b.classList.contains('on') ? null : b.dataset.set);
});

async function setMine(crewId, eventId, status) {
  const cur = state.availability.find((a) => a.user_id === crewId && a.event_id === eventId);
  state.availability = state.availability.filter((a) => a !== cur);
  if (status) state.availability.push({ user_id: crewId, event_id: eventId, status, note: cur?.note ?? null });
  render();
  try {
    await bapi('/availability', { method: 'PUT', body: { userId: crewId, eventIds: [eventId], status: status || null, note: cur?.note ?? null } });
  } catch (e) { toast(e.message); load(); }
}

$('#view-tiles').onclick = () => { view = 'tiles'; localStorage.setItem('view', view); render(); };
$('#view-grid').onclick = () => { view = 'grid'; localStorage.setItem('view', view); render(); };

$('#show-past').onchange = () => state && render();

// Rename yourself by tapping your own column header
app.addEventListener('click', async (ev) => {
  const th = ev.target.closest('th.person.mine');
  if (!th) return;
  const name = prompt('Your full name:', state.me.name);
  if (!name || !name.trim()) return;
  const nickname = prompt('Nickname the crew will see (leave blank for none):', state.me.nickname || '');
  if (nickname === null) return;
  try {
    await api('/me/name', { method: 'PUT', body: { name, nickname } });
    ctx.user.name = name; ctx.user.nickname = nickname.trim() || null;
    await load();
  } catch (e) { toast(e.message); }
});

// Range dialog
function rangeEvents() {
  const from = $('#range-from').value, to = $('#range-to').value;
  if (!from || !to) return [];
  // include multi-day events that overlap the range
  return state.events.filter((e) => {
    const end = new Date(e.date + 'T12:00:00'); end.setDate(end.getDate() + (e.days || 1) - 1);
    return e.date <= to && end.toISOString().slice(0, 10) >= from;
  });
}
function updateRangeCount() {
  const n = rangeEvents().length;
  $('#range-count').textContent = n ? `${n} race day${n > 1 ? 's' : ''} in this range.` : 'No race days in this range.';
}
$('#range-from').oninput = $('#range-to').oninput = updateRangeCount;
$('#btn-range').onclick = () => {
  const who = $('#range-who');
  $('#range-who-wrap').hidden = !state.me.canAdmin;
  who.innerHTML = state.crew.filter((c) => c.status === 'active')
    .map((c) => `<option value="${c.id}" ${c.id === state.me.id ? 'selected' : ''}>${esc(dn(c))}</option>`).join('');
  $('#range-from').value = $('#range-to').value = '';
  $('#range-count').textContent = '';
  $('#dlg-range').showModal();
};
$('#dlg-range').onclose = async () => {
  if ($('#dlg-range').returnValue !== 'ok') return;
  const ids = rangeEvents().map((e) => e.id);
  if (!ids.length) return toast('No race days in that range');
  try {
    await bapi('/availability', {
      method: 'PUT',
      body: { userId: Number($('#range-who').value || state.me.id), eventIds: ids, status: $('#range-status').value || null, note: $('#range-note').value || null },
    });
    toast(`Updated ${ids.length} race day${ids.length > 1 ? 's' : ''}`);
    load();
  } catch (e) { toast(e.message); }
};

// WhatsApp summary
$('#btn-summary').onclick = async () => {
  const amap = availMap();
  const next = state.events.filter((e) => e.date >= today() && e.status !== 'cancelled').slice(0, 4);
  const lines = [`⛵ ${state.boat.name} crew – next ${next.length} race days (need ${state.settings.minCrew})`, ''];
  for (const e of next) {
    const { by, missing, level } = assess(e, amap);
    const icon = level === 'ok' ? '✅' : level === 'warn' ? '🟠' : '🔴';
    lines.push(`${icon} ${fmtDate(e.date, e.days)} · ${eventLabel(e)}: ${by.in.length} in${by.maybe.length ? `, ${by.maybe.length} maybe` : ''}${missing.length ? ` · no ${missing.join('/')}` : ''}`);
    if (by.none.length) lines.push(`    Not replied: ${by.none.map(dn).join(', ')}`);
  }
  lines.push('', `Update yours: ${location.origin}`);
  const text = lines.join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('Summary copied. Paste it into WhatsApp.');
  } catch {
    prompt('Copy this summary:', text);
  }
};

// ---------- admin ----------
const fmtDay = (ts) => (ts ? new Date(ts.replace(' ', 'T') + 'Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const daysAgo = (ts) => (ts ? (Date.now() - new Date(ts.replace(' ', 'T') + 'Z')) / 864e5 : Infinity);
const ACTIONS = {
  crew_added: 'added', crew_removed: 'removed', crew_readded: 're-added', crew_updated: 'updated',
  join_requested: 'asked to join', join_approved: 'approved', join_rejected: 'rejected',
  crew_admin_granted: 'made crew admin', crew_admin_revoked: 'removed crew admin from',
  system_admin_granted: 'made system admin', system_admin_revoked: 'removed system admin from',
  settings_changed: 'changed crew settings', photo_uploaded: 'uploaded a header photo', boat_created: 'created boat',
  boat_updated: 'updated boat', app_settings_changed: 'changed branding',
};
const stillPending = (email) => state?.crew?.some((c) => c.status === 'pending' && c.email === email);
const auditRow = (a) => `<div class="log"><time>${esc(fmtDay(a.at))}</time> <b>${esc(a.actor_email)}</b> ${esc(ACTIONS[a.action] || a.action)} ${a.target_email && a.target_email !== a.actor_email ? `<b>${esc(a.target_email)}</b>` : ''}${a.boat ? ` <span class="muted">· ${esc(a.boat)}</span>` : ''}${a.action === 'join_requested' && stillPending(a.target_email) ? ' <button class="primary small-btn" data-goto-crew>Review</button>' : ''}</div>`;

let adminTab = 'crew';
function showTab(t) {
  adminTab = t;
  document.querySelectorAll('#admin-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('#dlg-admin .tab').forEach((d) => (d.hidden = d.dataset.tab !== t));
  if (t === 'activity') loadAudit();
  if (t === 'system') loadSystem();
}
$('#dlg-admin').addEventListener('click', (ev) => { if (ev.target.closest('[data-goto-crew]')) showTab('crew'); });
$('#admin-tabs').onclick = (ev) => { const b = ev.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); };
app.addEventListener('click', (ev) => { if (ev.target.closest('[data-review-joins]')) { adminTab = 'crew'; $('#btn-admin').click(); } });
// Always fetch fresh data when Admin opens, so new join requests show up without a page reload.
$('#btn-admin').onclick = async () => {
  try { await load(); } catch (e) { toast(e.message); }
  renderAdmin();
  showTab(state?.crew?.some((c) => c.status === 'pending') ? 'crew' : adminTab);
  $('#dlg-admin').showModal();
};
// Refresh when the tab comes back into view (e.g. after switching apps), unless an edit is open.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state && !document.querySelector('dialog[open]')) load().catch(() => {});
});
function closeAdmin() {
  if (!confirmDiscard()) return;
  if (dirty.size) discardEdits();
  $('#dlg-admin').close();
  if (location.hash === '#admin') history.replaceState(null, '', location.pathname + location.search);
}
$('#admin-close').onclick = closeAdmin;
$('#dlg-admin').addEventListener('cancel', (ev) => { ev.preventDefault(); closeAdmin(); }); // Escape key

function renderAdmin() {
  const { crew, settings, events, me, boat } = state;
  $('#admin-title').textContent = `${boat.name} admin`;
  const waitingN = crew.filter((c) => c.status === 'pending').length;
  $('#admin-tabs [data-tab="crew"]').innerHTML = waitingN ? `Crew <span class="badge">${waitingN}</span>` : 'Crew';
  const invite = `${location.origin}/join?boat=${encodeURIComponent(boat.slug)}`;
  $('#invite-link').href = invite;
  $('#invite-link').textContent = invite.replace(/^https?:\/\//, '');
  $('#tab-system').hidden = !me.isSystemAdmin;

  // New members banner
  const fresh = crew.filter((c) => c.status === 'active' && daysAgo(c.joined_at) <= 30);
  $('#new-banner').innerHTML = fresh.length
    ? `<div class="banner">🎉 <b>New crew in the last 30 days:</b> ${fresh.map((c) => `${esc(fullLabel(c))} <span class="muted">(${esc(fmtDay(c.joined_at))})</span>`).join(', ')}</div>` : '';

  const pending = crew.filter((c) => c.status === 'pending');
  $('#admin-pending').innerHTML = pending.length
    ? `<h3>Waiting for approval</h3>${pending.map((p) => `<div class="row"><span><b>${esc(p.name)}</b> ${esc(p.email)} <span class="muted small">asked ${esc(fmtDay(p.requested_at))}</span>${p.apply_note ? `<em>“${esc(p.apply_note)}”</em>` : ''}</span>
        <span><button data-act="approve" data-id="${p.id}" class="primary">Approve</button> <button data-act="reject" data-id="${p.id}">Reject</button></span></div>`).join('')}`
    : '';

  const members = crew.filter((c) => c.status === 'active').sort((a, b) => (b.joined_at || '').localeCompare(a.joined_at || ''));
  $('#admin-crew').innerHTML = members.map((c) => `
    <div class="row crew-row" data-id="${c.id}">
      <span class="who-cell">${avatar(c)}<span><b>${esc(c.name)}</b> <small class="muted">${esc(c.email)}</small><br>
        <label class="small">Nickname <input type="text" data-nick maxlength="30" size="10" value="${esc(c.nickname || '')}" placeholder="none"></label><br><small class="muted">Joined ${esc(fmtDay(c.joined_at) || 'before records began')}</small></span></span>
      <span class="tags">${settings.tags.map((t) => `<label><input type="checkbox" data-tag="${esc(t)}" ${c.tags.includes(t) ? 'checked' : ''}> ${esc(t)}</label>`).join('')}</span>
      <span><label><input type="checkbox" data-admin ${c.is_admin ? 'checked' : ''} ${c.id === me.id && !me.isSystemAdmin ? 'disabled' : ''}> Crew admin</label>
      ${c.id === me.id ? '' : `<button data-act="remove" data-id="${c.id}">Remove</button>`}</span>
    </div>`).join('') || '<p class="muted">No crew yet.</p>';

  const heroUrl = settings.heroVersion ? `/api/boats/${boatSlug}/hero?v=${settings.heroVersion}` : '';
  $('#hero-preview').style.backgroundImage = heroUrl ? `url(${heroUrl})` : 'url(/hero.svg)';
  $('#hero-preview').hidden = !!heroUrl;
  $('#hero-focus').hidden = $('#hero-focus-help').hidden = !heroUrl;
  if (heroUrl) {
    if (!$('#hero-full').src.endsWith(heroUrl)) $('#hero-full').src = heroUrl;
    for (const p of ['#hero-prev-wide', '#hero-prev-phone']) $(p).style.backgroundImage = `url(${heroUrl})`;
    setFocus(settings.heroFocus || { x: 50, y: 50 }, false);
  }
  $('#hero-remove').hidden = !settings.heroVersion;
  $('#set-name').value = boat.name;
  $('#set-min').value = settings.minCrew;
  $('#set-tags').value = settings.tags.join(', ');
  $('#set-required').innerHTML = settings.tags.map((t) => `<label><input type="checkbox" value="${esc(t)}" ${settings.requiredTags.includes(t) ? 'checked' : ''}> ${esc(t)}</label>`).join('');

  $('#races-help').textContent = me.isSystemAdmin
    ? 'Club calendar dates are shared by every boat. Boat-only dates (e.g. a delivery trip) only show for this crew.'
    : 'Club calendar dates are shared by every boat and managed by system admins. You can add boat-only dates such as deliveries or training.';
  $('#ev-club-wrap').hidden = !me.isSystemAdmin;
  $('#admin-events').innerHTML = `<table class="events"><tr><th>Date</th><th>Days</th><th>Event</th><th>Status</th><th>Note</th><th></th></tr>${events.map((e) => {
    const ro = e.boat_id === null && !me.isSystemAdmin ? 'disabled' : '';
    return `<tr data-id="${e.id}"><td><input type="date" data-f="date" value="${e.date}" ${ro}></td>
    <td><input type="number" data-f="days" min="1" max="7" value="${e.days}" ${ro}></td>
    <td>${esc(eventLabel(e))} ${e.boat_id === null ? '<span class="pill">club</span>' : '<span class="pill ok">boat</span>'}</td>
    <td><select data-f="status" ${ro}>${['estimated', 'provisional', 'confirmed', 'cancelled'].map((st) => `<option ${st === e.status ? 'selected' : ''}>${st}</option>`).join('')}</select></td>
    <td><input type="text" data-f="note" value="${esc(e.note || '')}" maxlength="300" ${ro}></td>
    <td>${ro ? '' : `<button data-act="del-event" data-id="${e.id}">Delete</button>`}</td></tr>`;
  }).join('')}</table>`;
}

async function loadAudit() {
  try {
    const { entries } = await bapi('/audit');
    $('#admin-audit').innerHTML = entries.map(auditRow).join('') || '<p class="muted">Nothing yet.</p>';
  } catch (e) { toast(e.message); }
}

async function loadSystem() {
  try {
    const d = await api('/system');
    $('#sys-boats').innerHTML = `<table class="events"><tr><th>Boat</th><th>Crew</th><th>Waiting</th><th>Crew admins</th><th>Active</th></tr>${d.boats.map((b) => `
      <tr><td><b>${esc(b.name)}</b> <small class="muted">/${esc(b.slug)}</small></td><td>${b.crew}</td><td>${b.pending || ''}</td><td>${esc(b.admins || '—')}</td>
      <td><input type="checkbox" data-boat-active="${b.id}" ${b.active ? 'checked' : ''}></td></tr>`).join('')}</table>`;
    $('#sys-admins').innerHTML = d.systemAdmins.map((u) => `<div class="row"><span><b>${esc(u.name)}</b> <small class="muted">${esc(u.email)}</small></span>
      ${u.id === state.me.id ? '<span class="muted small">you</span>' : `<button data-act="del-sysadmin" data-id="${u.id}">Remove</button>`}</div>`).join('');
    $('#sys-members').innerHTML = `<table class="events"><tr><th>Joined</th><th>Name</th><th>Boat</th><th>Status</th></tr>${d.members.map((m) => `
      <tr class="${daysAgo(m.joined_at) <= 30 ? 'fresh' : ''}"><td>${esc(fmtDay(m.joined_at) || (m.requested_at ? `asked ${fmtDay(m.requested_at)}` : ''))}</td><td>${esc(m.name)} <small class="muted">${esc(m.email)}</small></td>
      <td>${esc(m.boat)}</td><td>${m.status === 'pending'
        ? `<span class="pill warn">waiting</span>${m.apply_note ? ` <em class="small">“${esc(m.apply_note)}”</em>` : ''}
           <button class="primary" data-act="sys-approve" data-id="${m.id}" data-boat="${esc(m.boat_slug)}">Approve</button>
           <button data-act="sys-reject" data-id="${m.id}" data-boat="${esc(m.boat_slug)}">Reject</button>`
        : m.is_admin ? '<span class="pill ok">crew admin</span>' : 'crew'}</td></tr>`).join('')}</table>`;
    $('#app-name').value = d.app.appName || '';
    $('#app-club').value = d.app.club || '';
    $('#app-club-url').value = d.app.clubUrl || '';
    $('#sys-audit').innerHTML = d.audit.map(auditRow).join('');
  } catch (e) { toast(e.message); }
}

async function adminDo(fn, msg) {
  if (dirty.size && !confirm('This will discard your unsaved changes. Carry on?')) return;
  dirty.clear(); updateSaveBar();
  try {
    await fn();
    if (msg) toast(msg);
    await load();
    renderAdmin();
    if (adminTab === 'system') loadSystem();
  } catch (e) { toast(e.message); }
}

$('#dlg-admin').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-act]');
  if (!b) return;
  const id = Number(b.dataset.id);
  const act = b.dataset.act;
  if (act === 'approve') adminDo(() => bapi(`/crew/${id}`, { method: 'PATCH', body: { status: 'active' } }), 'Approved. They can sign in now.');
  if (act === 'reject' || act === 'remove') {
    if (!confirm(act === 'remove' ? 'Remove this person from the crew? They lose access straight away.' : 'Reject this request?')) return;
    adminDo(() => bapi(`/crew/${id}`, { method: 'PATCH', body: { status: 'removed' } }), 'Done');
  }
  if (act === 'sys-approve' || act === 'sys-reject') {
    if (act === 'sys-reject' && !confirm('Reject this request?')) return;
    const status = act === 'sys-approve' ? 'active' : 'removed';
    adminDo(() => api(`/boats/${encodeURIComponent(b.dataset.boat)}/crew/${id}`, { method: 'PATCH', body: { status } }), act === 'sys-approve' ? 'Approved. They can sign in now.' : 'Request rejected');
  }
  if (act === 'del-event') {
    if (!confirm("Delete this race day and everyone's availability for it?")) return;
    adminDo(() => bapi(`/events/${id}`, { method: 'DELETE' }), 'Race day deleted');
  }
  if (act === 'del-sysadmin') {
    if (!confirm('Remove this system admin?')) return;
    adminDo(() => api(`/system/admins/${id}`, { method: 'DELETE' }), 'System admin removed');
  }
});

// ---------- admin edits: nothing is saved until Save; Cancel/Close discard ----------
// Edits to crew rows, race days, boat settings, active boats and branding are collected
// here and sent together. One-off actions (add crew, approve, remove, delete, photo) still act straight away.
const dirty = new Set();
function dirtyKey(t) {
  if (t.closest('form[id^="form-add"]') || t.id === 'hero-file') return null;
  const row = t.closest('.crew-row');
  if (row) return `crew:${row.dataset.id}`;
  const er = t.closest('table.events tr[data-id]');
  if (er && t.dataset.f) return `event:${er.dataset.id}`;
  if (t.dataset.boatActive) return `boat:${t.dataset.boatActive}`;
  if (t.closest('#form-settings')) return 'settings';
  if (t.closest('#form-app')) return 'branding';
  return null;
}
function updateSaveBar() {
  $('#admin-savebar').hidden = !dirty.size;
  $('#admin-savebar-count').textContent = `${dirty.size} unsaved change${dirty.size === 1 ? '' : 's'}`;
}
const markDirty = (ev) => {
  const k = dirtyKey(ev.target);
  if (!k) return;
  dirty.add(k);
  (ev.target.closest('.crew-row, tr[data-id], tr') || ev.target.closest('form'))?.classList.add('dirty');
  updateSaveBar();
};
$('#dlg-admin').addEventListener('input', markDirty);
$('#dlg-admin').addEventListener('change', markDirty);

function discardEdits() {
  dirty.clear();
  updateSaveBar();
  renderAdmin();
  if (adminTab === 'system') loadSystem();
}
const confirmDiscard = () => !dirty.size || confirm('You have unsaved changes. Discard them?');

async function saveEdits() {
  if (!dirty.size) return;
  const jobs = [];
  let adminChanged = false;
  for (const k of dirty) {
    const [kind, id] = k.split(':');
    if (kind === 'crew') {
      const row = $(`#admin-crew .crew-row[data-id="${id}"]`);
      const before = state.crew.find((c) => String(c.id) === id);
      if (!row || !before) continue;
      const body = {};
      const nickname = row.querySelector('input[data-nick]').value.trim();
      if (nickname !== (before.nickname || '')) body.nickname = nickname;
      const tags = [...row.querySelectorAll('input[data-tag]:checked')].map((i) => i.dataset.tag);
      if (tags.join('|') !== before.tags.join('|')) body.tags = tags;
      const isAdmin = row.querySelector('input[data-admin]').checked;
      if (isAdmin !== before.is_admin) { body.isAdmin = isAdmin; adminChanged = true; }
      if (Object.keys(body).length) jobs.push(() => bapi(`/crew/${id}`, { method: 'PATCH', body }));
    }
    if (kind === 'event') {
      const tr = $(`table.events tr[data-id="${id}"]`);
      const before = state.events.find((e) => String(e.id) === id);
      if (!tr || !before) continue;
      for (const inp of tr.querySelectorAll('[data-f]')) {
        const f = inp.dataset.f;
        const v = f === 'days' ? Number(inp.value) : inp.value;
        if (v !== (before[f] ?? (f === 'note' ? '' : before[f]))) jobs.push(() => bapi(`/events/${id}`, { method: 'PATCH', body: { [f]: v } }));
      }
    }
    if (kind === 'boat') {
      const cb = $(`input[data-boat-active="${id}"]`);
      if (cb) jobs.push(() => api(`/system/boats/${id}`, { method: 'PATCH', body: { active: cb.checked } }));
    }
    if (kind === 'settings') {
      const tags = $('#set-tags').value.split(',').map((t) => t.trim()).filter(Boolean);
      const requiredTags = [...$('#set-required').querySelectorAll('input:checked')].map((i) => i.value);
      jobs.push(() => bapi('/settings', { method: 'PUT', body: { name: $('#set-name').value, minCrew: Number($('#set-min').value), tags, requiredTags } }));
    }
    if (kind === 'heroFocus') {
      jobs.push(() => bapi('/settings', { method: 'PUT', body: { heroFocus } }));
    }
    if (kind === 'branding') {
      jobs.push(async () => {
        await api('/system/settings', { method: 'PUT', body: { appName: $('#app-name').value, club: $('#app-club').value, clubUrl: $('#app-club-url').value } });
        ctx = await api('/me');
      });
    }
  }
  const btn = $('#admin-save');
  btn.disabled = true;
  try {
    for (const job of jobs) await job();
    dirty.clear();
    updateSaveBar();
    toast(adminChanged ? 'Saved. System admins have been emailed about the admin change.' : 'Saved');
    await load();
    renderAdmin();
    if (adminTab === 'system') loadSystem();
  } catch (e) {
    toast(`Not everything saved: ${e.message}`);
  } finally { btn.disabled = false; }
}
$('#admin-save').onclick = saveEdits;
// Header photo focus: click or drag on the full photo; saved with the other admin edits.
let heroFocus = { x: 50, y: 50 };
function setFocus(f, markChanged = true) {
  heroFocus = f;
  $('#hero-dot').style.left = `${f.x}%`;
  $('#hero-dot').style.top = `${f.y}%`;
  for (const p of ['#hero-prev-wide', '#hero-prev-phone']) $(p).style.backgroundPosition = focusPos(f);
  if (markChanged) { dirty.add('heroFocus'); $('#hero-focus').classList.add('dirty'); updateSaveBar(); }
  else $('#hero-focus').classList.remove('dirty');
}
{
  const pick = $('.focus-pick');
  let dragging = false;
  const at = (ev) => {
    const r = $('#hero-full').getBoundingClientRect();
    const c = (v) => Math.min(100, Math.max(0, Math.round(v)));
    setFocus({ x: c(((ev.clientX - r.left) / r.width) * 100), y: c(((ev.clientY - r.top) / r.height) * 100) });
  };
  pick.addEventListener('pointerdown', (ev) => { dragging = true; pick.setPointerCapture(ev.pointerId); at(ev); ev.preventDefault(); });
  pick.addEventListener('pointermove', (ev) => dragging && at(ev));
  pick.addEventListener('pointerup', () => { dragging = false; });
}

$('#copy-invite').onclick = async () => {
  const link = $('#invite-link').href;
  try { await navigator.clipboard.writeText(link); toast('Invite link copied'); } catch { prompt('Copy this invite link:', link); }
};
$('#admin-cancel').onclick = discardEdits;

$('#form-add-crew').onsubmit = (ev) => {
  ev.preventDefault();
  adminDo(() => bapi('/crew', { method: 'POST', body: { name: $('#add-name').value, nickname: $('#add-nick').value, email: $('#add-email').value } }), 'Crew added. They can sign in now.').then(() => ev.target.reset());
};
$('#hero-file').onchange = async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) return toast('Choose a photo');
  toast('Uploading photo…');
  adminDo(async () => {
    const blob = await resizeToJpeg(file);
    const res = await fetch(`/api/boats/${boatSlug}/hero`, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Upload failed');
  }, 'Header photo updated');
};
$('#hero-remove').onclick = () => {
  if (!confirm('Remove the photo and go back to the illustration?')) return;
  adminDo(() => bapi('/hero', { method: 'DELETE' }), 'Photo removed');
};
$('#form-settings').onsubmit = (ev) => { ev.preventDefault(); saveEdits(); };
$('#form-add-event').onsubmit = (ev) => {
  ev.preventDefault();
  adminDo(() => bapi('/events', { method: 'POST', body: {
    date: $('#ev-date').value, series: $('#ev-series').value, race: $('#ev-race').value || null,
    days: Number($('#ev-days').value) || 1, status: 'confirmed', clubWide: $('#ev-club').checked,
  } }), 'Race day added').then(() => ev.target.reset());
};
$('#form-add-boat').onsubmit = (ev) => {
  ev.preventDefault();
  adminDo(async () => {
    await api('/system/boats', { method: 'POST', body: { name: $('#boat-name').value, adminName: $('#boat-admin-name').value, adminEmail: $('#boat-admin-email').value } });
    ctx = await api('/me');
  }, 'Boat added').then(() => ev.target.reset());
};
$('#form-add-sysadmin').onsubmit = (ev) => {
  ev.preventDefault();
  adminDo(() => api('/system/admins', { method: 'POST', body: { name: $('#sys-name').value, email: $('#sys-email').value } }), 'System admin added').then(() => ev.target.reset());
};
$('#form-app').onsubmit = (ev) => { ev.preventDefault(); saveEdits(); };

boot();

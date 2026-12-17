const $ = (s) => document.querySelector(s);
const app = $('#app');
let state = null; // { me, settings, events, crew, availability }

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
  for (const a of state.availability) m.set(`${a.crew_id}:${a.event_id}`, a);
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
function applyHero(version) {
  const hero = document.querySelector('.hero');
  hero.style.backgroundImage = version
    ? `url(/api/hero?v=${encodeURIComponent(version)}), url(/hero.svg)`
    : '';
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
const avatar = (c, cls = '') => `<span class="av ${cls}" style="--h:${hue(c.id)}" title="${esc(c.name)}">${esc(initials(c.name))}</span>`;

function render() {
  const { me, settings, events, crew } = state;
  $('#title').textContent = settings.boat || 'Crew planner';
  applyHero(settings.heroVersion);
  $('#club').textContent = `${settings.club || ''} · Crew planner`;
  $('#nav').hidden = false;
  $('#btn-admin').hidden = !me.is_admin;
  const pending = crew.filter((c) => c.status === 'pending').length;
  $('#btn-admin').innerHTML = pending ? `Admin <span class="badge">${pending}</span>` : 'Admin';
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

  const intro = `<div class="hello">
      <h2>Hi ${esc(me.name)}</h2>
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
  let month = '';
  const out = [];
  for (const e of visible) {
    const d = new Date(e.date + 'T12:00:00');
    const m = d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    if (m !== month) { if (month) out.push('</div>'); out.push(`<h3 class="month">${m}</h3><div class="tiles">`); month = m; }
    const { by, missing, level } = assess(e, amap);
    const mine = amap.get(`${me.id}:${e.id}`)?.status || '';
    const total = Math.max(settings.minCrew, by.in.length + by.maybe.length);
    const pct = (n) => `${(100 * n) / total}%`;
    out.push(`<article class="tile ${level}${e.date < today() ? ' past' : ''}">
      <div class="tile-top">
        <div class="date"><span>${d.toLocaleDateString('en-GB', { weekday: 'short' })}</span><b>${d.getDate()}</b><span>${d.toLocaleDateString('en-GB', { month: 'short' })}</span></div>
        <div class="what"><b>${esc(eventLabel(e))}</b>
          <span>${e.days > 1 ? `${e.days} days · ` : ''}${e.start_time ? `First gun ${esc(e.start_time)} · ` : ''}${e.status === 'confirmed' ? 'Confirmed' : esc(e.status[0].toUpperCase() + e.status.slice(1)) + ' date'}</span></div>
        <div class="num"><b>${by.in.length}</b><span>/${settings.minCrew}</span></div>
      </div>
      <div class="bar"><i class="in" style="width:${pct(by.in.length)}"></i><i class="maybe" style="width:${pct(by.maybe.length)}"></i></div>
      <p class="state">${esc(statusLine(e, by, missing, level))}</p>
      ${e.note ? `<p class="note">${esc(e.note)}</p>` : ''}
      <div class="who">${by.in.map((c) => avatar(c, 'in')).join('')}${by.maybe.map((c) => avatar(c, 'maybe')).join('')}${by.out.map((c) => avatar(c, 'out')).join('')}</div>
      ${by.none.length ? `<p class="waiting">Not replied: ${esc(by.none.map((c) => c.name).join(', '))}</p>` : ''}
      <div class="choose" data-event="${e.id}">
        ${['in', 'maybe', 'out'].map((st) => `<button data-set="${st}" class="${st}${mine === st ? ' on' : ''}">${{ in: "I'm in", maybe: 'Maybe', out: "Can't" }[st]}</button>`).join('')}
      </div>
    </article>`);
  }
  out.push('</div>');
  return out.join('');
}

function renderGrid(visible, amap) {
  const { me, settings, crew } = state;
  const people = crew.filter((c) => c.status === 'active').sort((a, b) => (a.id === me.id ? -1 : b.id === me.id ? 1 : 0));
  const head = `<tr><th class="sticky">Race day</th><th>Crew</th>${people
    .map((p) => `<th class="person${p.id === me.id ? ' mine' : ''}" title="${p.id === me.id ? 'Tap to change your name' : esc(p.tags.join(', '))}">${avatar(p)}<span>${esc(p.name)}</span>${p.tags.length ? `<small>${esc(p.tags.join(', '))}</small>` : ''}</th>`)
    .join('')}</tr>`;
  const rows = visible.map((e) => {
    const { by, missing, level } = assess(e, amap);
    const cells = people.map((p) => {
      const a = amap.get(`${p.id}:${e.id}`);
      const st = a ? a.status : '';
      const editable = p.id === me.id || me.is_admin;
      return `<td class="cell ${st}${p.id === me.id ? ' mine' : ''}${editable ? ' editable' : ''}" data-crew="${p.id}" data-event="${e.id}" title="${esc(a?.note || '')}"><span>${SYMBOL[st]}</span></td>`;
    });
    return `<tr class="${level}${e.date < today() ? ' past' : ''}">
      <th class="sticky"><b>${esc(fmtDate(e.date, e.days))}</b><span>${esc(eventLabel(e))}</span></th>
      <td class="count"><span class="chip"><b>${by.in.length}</b>/${settings.minCrew}${by.maybe.length ? ` +${by.maybe.length}?` : ''}</span>${level !== 'ok' ? `<small>${esc(statusLine(e, by, missing, level).replace(/ \(.*\)/, ''))}</small>` : ''}</td>
      ${cells.join('')}</tr>`;
  });
  return `<p class="legend">Tap a cell in your column to cycle <span class="key in">✓ in</span> <span class="key maybe">? maybe</span> <span class="key out">✗ out</span>${me.is_admin ? '. As an admin you can edit anyone.' : '.'}</p>
    <div class="panel scroll"><table class="board"><thead>${head}</thead><tbody>${rows.join('') || '<tr><td colspan="99">No race days.</td></tr>'}</tbody></table></div>`;
}

async function load() {
  state = await api('/board');
  render();
}

async function boot() {
  try {
    const { me, email, boat, heroVersion } = await api('/me');
    if (boat) $('#title').textContent = boat;
    applyHero(heroVersion);
    if (!me || me.status === 'pending' || me.status === 'removed') return renderApply(email, me);
    await load();
  } catch (e) {
    app.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

function renderApply(email, me) {
  if (me?.status === 'pending') {
    app.innerHTML = `<div class="card"><h2>Thanks, ${esc(me.name)}</h2><p>Your request to join is waiting for an admin to approve it. You're signed in as ${esc(email)}.</p></div>`;
    return;
  }
  if (me?.status === 'removed') {
    app.innerHTML = `<div class="card"><p>You're not on the crew list at the moment. Ask the skipper to add you back.</p></div>`;
    return;
  }
  app.innerHTML = `<div class="card"><h2>Ask to join the crew</h2>
    <p>You're signed in as ${esc(email)}, which isn't on the crew list yet. Send a request and an admin will approve it.</p>
    <form id="form-apply"><label>Your name <input id="apply-name" required maxlength="60"></label>
    <label>Message (optional) <input id="apply-note" maxlength="300" placeholder="e.g. Sailed with you in the Frostbite"></label>
    <button class="primary">Request to join</button></form></div>`;
  $('#form-apply').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      await api('/apply', { method: 'POST', body: { name: $('#apply-name').value, note: $('#apply-note').value } });
      boot();
    } catch (e) { toast(e.message); }
  };
}

// ---------- interactions ----------
app.addEventListener('click', (ev) => {
  const td = ev.target.closest('td.cell.editable');
  if (!td) return;
  const crewId = Number(td.dataset.crew), eventId = Number(td.dataset.event);
  const cur = state.availability.find((a) => a.crew_id === crewId && a.event_id === eventId);
  setMine(crewId, eventId, NEXT[cur ? cur.status : ''] || null);
});

app.addEventListener('click', (ev) => {
  const b = ev.target.closest('.choose button[data-set]');
  if (!b) return;
  // tapping the current answer again clears it
  setMine(state.me.id, Number(b.parentElement.dataset.event), b.classList.contains('on') ? null : b.dataset.set);
});

async function setMine(crewId, eventId, status) {
  const cur = state.availability.find((a) => a.crew_id === crewId && a.event_id === eventId);
  state.availability = state.availability.filter((a) => a !== cur);
  if (status) state.availability.push({ crew_id: crewId, event_id: eventId, status, note: cur?.note ?? null });
  render();
  try {
    await api('/availability', { method: 'PUT', body: { crewId, eventIds: [eventId], status: status || null, note: cur?.note ?? null } });
  } catch (e) { toast(e.message); load(); }
}

$('#view-tiles').onclick = () => { view = 'tiles'; localStorage.setItem('view', view); render(); };
$('#view-grid').onclick = () => { view = 'grid'; localStorage.setItem('view', view); render(); };

$('#show-past').onchange = () => state && render();

// Rename yourself by tapping your own column header
app.addEventListener('click', async (ev) => {
  const th = ev.target.closest('th.person.mine');
  if (!th) return;
  const name = prompt('Your name as the crew will see it:', state.me.name);
  if (!name || !name.trim()) return;
  try { await api('/me/name', { method: 'PUT', body: { name } }); await load(); } catch (e) { toast(e.message); }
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
  $('#range-who-wrap').hidden = !state.me.is_admin;
  who.innerHTML = state.crew.filter((c) => c.status === 'active')
    .map((c) => `<option value="${c.id}" ${c.id === state.me.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  $('#range-from').value = $('#range-to').value = '';
  $('#range-count').textContent = '';
  $('#dlg-range').showModal();
};
$('#dlg-range').onclose = async () => {
  if ($('#dlg-range').returnValue !== 'ok') return;
  const ids = rangeEvents().map((e) => e.id);
  if (!ids.length) return toast('No race days in that range');
  try {
    await api('/availability', {
      method: 'PUT',
      body: { crewId: Number($('#range-who').value || state.me.id), eventIds: ids, status: $('#range-status').value || null, note: $('#range-note').value || null },
    });
    toast(`Updated ${ids.length} race day${ids.length > 1 ? 's' : ''}`);
    load();
  } catch (e) { toast(e.message); }
};

// WhatsApp summary
$('#btn-summary').onclick = async () => {
  const amap = availMap();
  const next = state.events.filter((e) => e.date >= today() && e.status !== 'cancelled').slice(0, 4);
  const lines = [`⛵ ${state.settings.boat} crew – next ${next.length} race days (need ${state.settings.minCrew})`, ''];
  for (const e of next) {
    const { by, missing, level } = assess(e, amap);
    const icon = level === 'ok' ? '✅' : level === 'warn' ? '🟠' : '🔴';
    lines.push(`${icon} ${fmtDate(e.date, e.days)} · ${eventLabel(e)}: ${by.in.length} in${by.maybe.length ? `, ${by.maybe.length} maybe` : ''}${missing.length ? ` · no ${missing.join('/')}` : ''}`);
    if (by.none.length) lines.push(`    Not replied: ${by.none.map((c) => c.name).join(', ')}`);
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
$('#btn-admin').onclick = () => { renderAdmin(); $('#dlg-admin').showModal(); };
$('#admin-close').onclick = () => $('#dlg-admin').close();

function renderAdmin() {
  const { crew, settings, events, me } = state;
  const pending = crew.filter((c) => c.status === 'pending');
  $('#admin-pending').innerHTML = pending.length
    ? `<h3>Waiting for approval</h3>${pending.map((p) => `<div class="row"><span><b>${esc(p.name)}</b> ${esc(p.email)}${p.apply_note ? `<em>${esc(p.apply_note)}</em>` : ''}</span>
        <span><button data-act="approve" data-id="${p.id}" class="primary">Approve</button><button data-act="reject" data-id="${p.id}">Reject</button></span></div>`).join('')}`
    : '';

  $('#admin-crew').innerHTML = crew.filter((c) => c.status === 'active').map((c) => `
    <div class="row crew-row" data-id="${c.id}">
      <span><b>${esc(c.name)}</b> <small>${esc(c.email)}</small></span>
      <span class="tags">${settings.tags.map((t) => `<label><input type="checkbox" data-tag="${esc(t)}" ${c.tags.includes(t) ? 'checked' : ''}> ${esc(t)}</label>`).join('')}</span>
      <span><label><input type="checkbox" data-admin ${c.is_admin ? 'checked' : ''} ${c.id === me.id ? 'disabled' : ''}> Admin</label>
      ${c.id === me.id ? '' : `<button data-act="remove" data-id="${c.id}">Remove</button>`}</span>
    </div>`).join('');

  $('#hero-preview').style.backgroundImage = settings.heroVersion ? `url(/api/hero?v=${settings.heroVersion})` : 'url(/hero.svg)';
  $('#hero-remove').hidden = !settings.heroVersion;
  $('#set-min').value = settings.minCrew;
  $('#set-tags').value = settings.tags.join(', ');
  $('#set-required').innerHTML = settings.tags.map((t) => `<label><input type="checkbox" value="${esc(t)}" ${settings.requiredTags.includes(t) ? 'checked' : ''}> ${esc(t)}</label>`).join('');

  $('#admin-events').innerHTML = `<table class="events"><tr><th>Date</th><th>Days</th><th>Event</th><th>Status</th><th>Note</th><th></th></tr>${events.map((e) => `
    <tr data-id="${e.id}"><td><input type="date" data-f="date" value="${e.date}"></td>
    <td><input type="number" data-f="days" min="1" max="7" value="${e.days}"></td>
    <td>${esc(eventLabel(e))}</td>
    <td><select data-f="status">${['estimated', 'provisional', 'confirmed', 'cancelled'].map((s) => `<option ${s === e.status ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
    <td><input type="text" data-f="note" value="${esc(e.note || '')}" maxlength="300"></td>
    <td><button data-act="del-event" data-id="${e.id}">Delete</button></td></tr>`).join('')}</table>`;
}

async function adminDo(fn, msg) {
  try { await fn(); if (msg) toast(msg); await load(); renderAdmin(); } catch (e) { toast(e.message); }
}

$('#dlg-admin').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-act]');
  if (!b) return;
  const id = Number(b.dataset.id);
  const act = b.dataset.act;
  if (act === 'approve') adminDo(() => api(`/crew/${id}`, { method: 'PATCH', body: { status: 'active' } }), 'Approved');
  if (act === 'reject' || act === 'remove') {
    if (!confirm(act === 'remove' ? 'Remove this person from the crew?' : 'Reject this request?')) return;
    adminDo(() => api(`/crew/${id}`, { method: 'PATCH', body: { status: 'removed' } }), 'Done');
  }
  if (act === 'del-event') {
    if (!confirm('Delete this race day and everyone\'s availability for it?')) return;
    adminDo(() => api(`/events/${id}`, { method: 'DELETE' }), 'Race day deleted');
  }
});

$('#dlg-admin').addEventListener('change', (ev) => {
  const row = ev.target.closest('.crew-row');
  if (row) {
    const id = Number(row.dataset.id);
    if (ev.target.dataset.tag !== undefined) {
      const tags = [...row.querySelectorAll('input[data-tag]:checked')].map((i) => i.dataset.tag);
      return adminDo(() => api(`/crew/${id}`, { method: 'PATCH', body: { tags } }), 'Tags saved');
    }
    if (ev.target.hasAttribute('data-admin')) {
      return adminDo(() => api(`/crew/${id}`, { method: 'PATCH', body: { isAdmin: ev.target.checked } }), 'Saved');
    }
  }
  const er = ev.target.closest('table.events tr[data-id]');
  if (er && ev.target.dataset.f) {
    const f = ev.target.dataset.f;
    const key = { date: 'date', days: 'days', status: 'status', note: 'note' }[f];
    adminDo(() => api(`/events/${er.dataset.id}`, { method: 'PATCH', body: { [key]: f === 'days' ? Number(ev.target.value) : ev.target.value } }), 'Race day saved');
  }
});

$('#form-add-crew').onsubmit = (ev) => {
  ev.preventDefault();
  adminDo(() => api('/crew', { method: 'POST', body: { name: $('#add-name').value, email: $('#add-email').value } }), 'Crew added').then(() => ev.target.reset());
};
$('#hero-file').onchange = async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) return toast('Choose a photo');
  toast('Uploading photo…');
  adminDo(async () => {
    const blob = await resizeToJpeg(file);
    const res = await fetch('/api/hero', { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Upload failed');
  }, 'Header photo updated');
};
$('#hero-remove').onclick = () => {
  if (!confirm('Remove the photo and go back to the illustration?')) return;
  adminDo(() => api('/hero', { method: 'DELETE' }), 'Photo removed');
};

$('#form-settings').onsubmit = (ev) => {
  ev.preventDefault();
  const tags = $('#set-tags').value.split(',').map((t) => t.trim()).filter(Boolean);
  const requiredTags = [...$('#set-required').querySelectorAll('input:checked')].map((i) => i.value);
  adminDo(() => api('/settings', { method: 'PUT', body: { minCrew: Number($('#set-min').value), tags, requiredTags } }), 'Settings saved');
};
$('#form-add-event').onsubmit = (ev) => {
  ev.preventDefault();
  adminDo(() => api('/events', { method: 'POST', body: {
    date: $('#ev-date').value, series: $('#ev-series').value, race: $('#ev-race').value || null, days: Number($('#ev-days').value) || 1, status: 'confirmed',
  } }), 'Race day added').then(() => ev.target.reset());
};

boot();

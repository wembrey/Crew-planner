import { authenticatedEmail } from '../../lib/auth.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fail = (status, error) => json({ error }, status);

const STATUSES = new Set(['in', 'out', 'maybe']);
const EVENT_STATUSES = new Set(['estimated', 'provisional', 'confirmed', 'cancelled']);

const parseCrew = (r) => r && { ...r, tags: JSON.parse(r.tags || '[]'), is_admin: !!r.is_admin };

async function getSettings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(results.map((r) => [r.key, JSON.parse(r.value)]));
}

async function body(request) {
  try { return await request.json(); } catch { return {}; }
}

function cleanTags(tags, allowed) {
  if (!Array.isArray(tags)) return [];
  const set = new Set(allowed);
  return [...new Set(tags.filter((t) => typeof t === 'string' && set.has(t)))];
}

export async function onRequest({ request, env, params }) {
  const db = env.DB;
  const path = '/' + (params.path || []).join('/');
  const method = request.method;

  let email;
  try {
    email = await authenticatedEmail(request, env);
  } catch (e) {
    return fail(401, e.message);
  }

  let me = parseCrew(await db.prepare('SELECT * FROM crew WHERE email = ?').bind(email).first());

  // Bootstrap: emails listed in BOOTSTRAP_ADMINS become active admins on first sign-in.
  const bootstrap = (env.BOOTSTRAP_ADMINS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  if (bootstrap.includes(email) && (!me || !me.is_admin || me.status !== 'active')) {
    await db.prepare(
      `INSERT INTO crew (email, name, is_admin, status) VALUES (?, ?, 1, 'active')
       ON CONFLICT(email) DO UPDATE SET is_admin = 1, status = 'active'`
    ).bind(email, email.split('@')[0]).run();
    me = parseCrew(await db.prepare('SELECT * FROM crew WHERE email = ?').bind(email).first());
  }

  // ---- Routes open to anyone signed in (including people not yet on the crew) ----
  if (path === '/me' && method === 'GET') {
    const settings = await getSettings(db);
    return json({ email, me, boat: settings.boat, club: settings.club, heroVersion: settings.heroVersion || null });
  }

  if (path === '/hero' && method === 'GET') {
    const img = await db.prepare("SELECT mime, data FROM images WHERE key = 'hero'").first();
    if (!img) return fail(404, 'No photo');
    return new Response(new Uint8Array(img.data), {
      headers: { 'content-type': img.mime, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
    });
  }

  if (path === '/apply' && method === 'POST') {
    if (me && me.status === 'active') return fail(400, 'Already on the crew');
    if (me && me.status === 'removed') return fail(403, 'Ask an admin to re-add you');
    const b = await body(request);
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) return fail(400, 'Name is required');
    const note = String(b.note || '').trim().slice(0, 300) || null;
    await db.prepare(
      `INSERT INTO crew (email, name, status, apply_note) VALUES (?, ?, 'pending', ?)
       ON CONFLICT(email) DO UPDATE SET name = excluded.name, apply_note = excluded.apply_note`
    ).bind(email, name, note).run();
    return json({ ok: true });
  }

  if (!me || me.status !== 'active') return fail(403, me?.status === 'pending' ? 'Waiting for an admin to approve you' : 'Not on the crew list');

  // ---- Crew routes ----
  if (path === '/board' && method === 'GET') {
    const [settings, events, crew, avail] = await Promise.all([
      getSettings(db),
      db.prepare('SELECT * FROM events ORDER BY date').all(),
      db.prepare("SELECT id, name, email, tags, is_admin, status, apply_note FROM crew WHERE status != 'removed' ORDER BY name COLLATE NOCASE").all(),
      db.prepare('SELECT crew_id, event_id, status, note FROM availability').all(),
    ]);
    let people = crew.results.map(parseCrew);
    if (!me.is_admin) {
      // Non-admins don't see others' emails or pending applications.
      people = people.filter((p) => p.status === 'active').map(({ email: _e, apply_note: _n, ...p }) => p);
    }
    return json({ me, settings, events: events.results, crew: people, availability: avail.results });
  }

  if (path === '/availability' && method === 'PUT') {
    const b = await body(request);
    const crewId = Number(b.crewId ?? me.id);
    if (crewId !== me.id && !me.is_admin) return fail(403, 'Only admins can edit other people');
    const ids = Array.isArray(b.eventIds) ? b.eventIds.map(Number).filter(Number.isInteger) : [];
    if (!ids.length || ids.length > 200) return fail(400, 'eventIds required');
    const status = b.status ?? null;
    if (status !== null && !STATUSES.has(status)) return fail(400, 'Bad status');
    const note = b.note ? String(b.note).slice(0, 200) : null;
    const stmts = ids.map((id) =>
      status === null
        ? db.prepare('DELETE FROM availability WHERE crew_id = ? AND event_id = ?').bind(crewId, id)
        : db.prepare(
            `INSERT INTO availability (crew_id, event_id, status, note, updated_by) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(crew_id, event_id) DO UPDATE SET status = excluded.status, note = excluded.note,
               updated_at = datetime('now'), updated_by = excluded.updated_by`
          ).bind(crewId, id, status, note, me.id)
    );
    await db.batch(stmts);
    return json({ ok: true });
  }

  if (path === '/me/name' && method === 'PUT') {
    const name = String((await body(request)).name || '').trim().slice(0, 60);
    if (!name) return fail(400, 'Name is required');
    await db.prepare('UPDATE crew SET name = ? WHERE id = ?').bind(name, me.id).run();
    return json({ ok: true });
  }

  // ---- Admin routes ----
  if (!me.is_admin) return fail(403, 'Admins only');
  const settings = await getSettings(db);
  let m;

  if (path === '/crew' && method === 'POST') {
    const b = await body(request);
    const em = String(b.email || '').trim().toLowerCase();
    const name = String(b.name || '').trim().slice(0, 60);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em) || !name) return fail(400, 'Name and a valid email are required');
    await db.prepare(
      `INSERT INTO crew (email, name, tags, is_admin, status) VALUES (?, ?, ?, ?, 'active')
       ON CONFLICT(email) DO UPDATE SET name = excluded.name, tags = excluded.tags, is_admin = excluded.is_admin, status = 'active'`
    ).bind(em, name, JSON.stringify(cleanTags(b.tags, settings.tags)), b.isAdmin ? 1 : 0).run();
    return json({ ok: true });
  }

  if ((m = path.match(/^\/crew\/(\d+)$/)) && method === 'PATCH') {
    const id = Number(m[1]);
    const b = await body(request);
    const sets = [], vals = [];
    if (b.name !== undefined) { sets.push('name = ?'); vals.push(String(b.name).trim().slice(0, 60)); }
    if (b.tags !== undefined) { sets.push('tags = ?'); vals.push(JSON.stringify(cleanTags(b.tags, settings.tags))); }
    if (b.isAdmin !== undefined) {
      if (id === me.id && !b.isAdmin) return fail(400, "You can't remove your own admin rights");
      sets.push('is_admin = ?'); vals.push(b.isAdmin ? 1 : 0);
    }
    if (b.status !== undefined) {
      if (!['active', 'removed'].includes(b.status)) return fail(400, 'Bad status');
      if (id === me.id) return fail(400, "You can't change your own status");
      sets.push('status = ?'); vals.push(b.status);
    }
    if (!sets.length) return fail(400, 'Nothing to change');
    await db.prepare(`UPDATE crew SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
    return json({ ok: true });
  }

  if (path === '/settings' && method === 'PUT') {
    const b = await body(request);
    const next = { ...settings };
    if (b.minCrew !== undefined) {
      const n = Number(b.minCrew);
      if (!Number.isInteger(n) || n < 1 || n > 30) return fail(400, 'minCrew must be 1 to 30');
      next.minCrew = n;
    }
    if (b.tags !== undefined) {
      if (!Array.isArray(b.tags)) return fail(400, 'tags must be a list');
      next.tags = [...new Set(b.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean))];
    }
    if (b.requiredTags !== undefined) next.requiredTags = cleanTags(b.requiredTags, next.tags);
    else next.requiredTags = cleanTags(next.requiredTags, next.tags);
    if (b.boat !== undefined) next.boat = String(b.boat).trim().slice(0, 60);
    await db.batch(['minCrew', 'tags', 'requiredTags', 'boat'].map((k) =>
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(k, JSON.stringify(next[k]))));
    return json({ ok: true });
  }

  if (path === '/hero' && method === 'PUT') {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.length > 1_500_000) return fail(413, 'Photo is too big (max 1.5 MB after resizing)');
    // Only accept JPEG or PNG, checked by magic bytes rather than the declared type.
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (!isJpeg && !isPng) return fail(415, 'Photo must be a JPEG or PNG');
    const version = Date.now();
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO images (key, mime, data, updated_at) VALUES ('hero', ?, ?, datetime('now'))").bind(isJpeg ? 'image/jpeg' : 'image/png', buf),
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('heroVersion', ?)").bind(JSON.stringify(version)),
    ]);
    return json({ ok: true, heroVersion: version });
  }

  if (path === '/hero' && method === 'DELETE') {
    await db.batch([
      db.prepare("DELETE FROM images WHERE key = 'hero'"),
      db.prepare("DELETE FROM settings WHERE key = 'heroVersion'"),
    ]);
    return json({ ok: true });
  }

  const eventFields = (b) => {
    const f = {};
    if (b.date !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date)) throw new Error('Bad date'); f.date = b.date; }
    if (b.days !== undefined) f.days = Math.max(1, Math.min(7, Number(b.days) || 1));
    if (b.series !== undefined) f.series = String(b.series).trim().slice(0, 60);
    if (b.race !== undefined) f.race = b.race === null || b.race === '' ? null : Number(b.race);
    if (b.startTime !== undefined) f.start_time = b.startTime ? String(b.startTime).slice(0, 5) : null;
    if (b.status !== undefined) { if (!EVENT_STATUSES.has(b.status)) throw new Error('Bad status'); f.status = b.status; }
    if (b.note !== undefined) f.note = b.note ? String(b.note).slice(0, 300) : null;
    return f;
  };

  if (path === '/events' && method === 'POST') {
    let f;
    try { f = eventFields(await body(request)); } catch (e) { return fail(400, e.message); }
    if (!f.date || !f.series) return fail(400, 'date and series are required');
    const cols = Object.keys(f);
    await db.prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...Object.values(f)).run();
    return json({ ok: true });
  }

  if ((m = path.match(/^\/events\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === 'PATCH') {
      let f;
      try { f = eventFields(await body(request)); } catch (e) { return fail(400, e.message); }
      const cols = Object.keys(f);
      if (!cols.length) return fail(400, 'Nothing to change');
      await db.prepare(`UPDATE events SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(f), id).run();
      return json({ ok: true });
    }
    if (method === 'DELETE') {
      await db.batch([
        db.prepare('DELETE FROM availability WHERE event_id = ?').bind(id),
        db.prepare('DELETE FROM events WHERE id = ?').bind(id),
      ]);
      return json({ ok: true });
    }
  }

  return fail(404, 'Not found');
}

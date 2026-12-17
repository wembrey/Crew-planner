import { authenticatedEmail } from './auth.js';
import { audit } from './audit.js';
import { emailAdmins } from './notify.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fail = (status, error) => json({ error }, status);

const STATUSES = new Set(['in', 'out', 'maybe']);
const EVENT_STATUSES = new Set(['estimated', 'provisional', 'confirmed', 'cancelled']);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const DEFAULT_BOAT_SETTINGS = { minCrew: 6, tags: ['Skipper', 'Helm', 'Foredeck', 'Trim', 'Main', 'Nav', 'First aid'], requiredTags: ['Skipper'] };

async function body(request) {
  try { return await request.json(); } catch { return {}; }
}
function cleanTags(tags, allowed) {
  if (!Array.isArray(tags)) return [];
  const set = new Set(allowed);
  return [...new Set(tags.filter((t) => typeof t === 'string' && set.has(t)))];
}
async function appSettings(db) {
  const { results } = await db.prepare('SELECT key, value FROM settings').all();
  return Object.fromEntries(results.map((r) => [r.key, JSON.parse(r.value)]));
}
const parseBoat = (b) => b && { ...b, settings: { ...DEFAULT_BOAT_SETTINGS, ...JSON.parse(b.settings || '{}') } };

const cleanNickname = (v) => String(v ?? '').trim().slice(0, 30) || null;

async function upsertUser(db, email, name) {
  await db.prepare('INSERT INTO users (email, name) VALUES (?, ?) ON CONFLICT(email) DO NOTHING').bind(email, name || email.split('@')[0]).run();
  return db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
}

export async function handleApi(request, env, path) {
  const db = env.DB;
  const method = request.method;
  const origin = new URL(request.url).origin;

  let email;
  try {
    email = await authenticatedEmail(request, env);
  } catch (e) {
    return fail(401, e.message);
  }

  let user = await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();

  // Bootstrap: emails in BOOTSTRAP_ADMINS become system admins on first sign-in.
  const bootstrap = (env.BOOTSTRAP_ADMINS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  if (bootstrap.includes(email) && !user?.is_system_admin) {
    user = await upsertUser(db, email);
    await db.batch([
      db.prepare('UPDATE users SET is_system_admin = 1 WHERE id = ?').bind(user.id),
      audit(db, { actor: 'bootstrap', action: 'system_admin_granted', target: email }),
    ]);
    user.is_system_admin = 1;
    env.ctx?.waitUntil?.(emailAdmins(env, { systemOnly: true }, 'Admin change: system admin added', `${email} became a system admin (bootstrap).\n\n${origin}/#admin\n`));
  }

  const sys = !!user?.is_system_admin;
  const { results: memberships } = user
    ? await db.prepare(
        `SELECT b.id AS boat_id, b.slug, b.name, m.is_admin, m.status FROM memberships m JOIN boats b ON b.id = m.boat_id
         WHERE m.user_id = ? AND b.active = 1 ORDER BY b.name`
      ).bind(user.id).all()
    : { results: [] };
  const activeBoats = memberships.filter((m) => m.status === 'active');

  if (path === '/me' && method === 'GET') {
    let boats = activeBoats.map((m) => ({ slug: m.slug, name: m.name, isAdmin: !!m.is_admin }));
    if (sys) {
      const { results } = await db.prepare('SELECT slug, name FROM boats WHERE active = 1 ORDER BY name').all();
      const mine = new Map(boats.map((b) => [b.slug, b]));
      boats = results.map((b) => mine.get(b.slug) || { ...b, isAdmin: true, notCrew: true });
    }
    return json({ email, user: user && { id: user.id, name: user.name, nickname: user.nickname || null, isSystemAdmin: sys }, boats, pending: memberships.filter((m) => m.status === 'pending').map((m) => m.name), app: await appSettings(db) });
  }

  if (!user || (!sys && !activeBoats.length)) return fail(403, 'Not on any crew list');
  const actor = user.email;

  if (path === '/me/name' && method === 'PUT') {
    const b = await body(request);
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) return fail(400, 'Name is required');
    const nickname = cleanNickname(b.nickname);
    await db.prepare('UPDATE users SET name = ?, nickname = ? WHERE id = ?').bind(name, nickname, user.id).run();
    return json({ ok: true });
  }

  // ---------------- system admin ----------------
  if (path.startsWith('/system')) {
    if (!sys) return fail(403, 'System admins only');
    return handleSystem(request, env, path.slice(7), { db, user, actor, origin });
  }

  // ---------------- boat-scoped ----------------
  const bm = path.match(/^\/boats\/([a-z0-9-]+)(\/.*)?$/);
  if (!bm) return fail(404, 'Not found');
  const boat = parseBoat(await db.prepare('SELECT * FROM boats WHERE slug = ? AND active = 1').bind(bm[1]).first());
  if (!boat) return fail(404, 'No such boat');
  const membership = activeBoats.find((m) => m.boat_id === boat.id);
  if (!membership && !sys) return fail(403, 'Not on this crew');
  const canAdmin = sys || !!membership?.is_admin;
  const sub = bm[2] || '/';
  const S = boat.settings;
  let m;

  if (sub === '/board' && method === 'GET') {
    const [events, crew, avail] = await Promise.all([
      db.prepare('SELECT * FROM events WHERE boat_id IS NULL OR boat_id = ? ORDER BY date').bind(boat.id).all(),
      db.prepare(
        `SELECT u.id, u.name, u.nickname, u.email, m.tags, m.is_admin, m.status, m.apply_note, m.requested_at, m.joined_at
         FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.boat_id = ? AND m.status != 'removed' ORDER BY u.name COLLATE NOCASE`
      ).bind(boat.id).all(),
      db.prepare('SELECT user_id, event_id, status, note FROM availability WHERE boat_id = ?').bind(boat.id).all(),
    ]);
    let people = crew.results.map((c) => ({ ...c, tags: JSON.parse(c.tags || '[]'), is_admin: !!c.is_admin }));
    if (!canAdmin) people = people.filter((p) => p.status === 'active').map(({ email: _e, apply_note: _n, requested_at: _r, ...p }) => p);
    return json({
      me: { id: user.id, name: user.name, nickname: user.nickname || null, canAdmin, isSystemAdmin: sys, onCrew: !!membership },
      boat: { id: boat.id, slug: boat.slug, name: boat.name }, settings: S,
      events: events.results, crew: people, availability: avail.results,
    });
  }

  if (sub === '/hero' && method === 'GET') {
    const img = await db.prepare('SELECT mime, data FROM images WHERE key = ?').bind(`hero:${boat.id}`).first();
    if (!img) return fail(404, 'No photo');
    return new Response(new Uint8Array(img.data), {
      headers: { 'content-type': img.mime, 'cache-control': 'private, max-age=31536000, immutable' },
    });
  }

  if (sub === '/availability' && method === 'PUT') {
    const b = await body(request);
    const userId = Number(b.userId ?? user.id);
    if (userId !== user.id && !canAdmin) return fail(403, 'Only crew admins can edit other people');
    const target = await db.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND boat_id = ? AND status = 'active'").bind(userId, boat.id).first();
    if (!target) return fail(400, 'That person is not on this crew');
    const ids = Array.isArray(b.eventIds) ? b.eventIds.map(Number).filter(Number.isInteger) : [];
    if (!ids.length || ids.length > 200) return fail(400, 'eventIds required');
    const status = b.status ?? null;
    if (status !== null && !STATUSES.has(status)) return fail(400, 'Bad status');
    const note = b.note ? String(b.note).slice(0, 200) : null;
    await db.batch(ids.map((id) =>
      status === null
        ? db.prepare('DELETE FROM availability WHERE user_id = ? AND boat_id = ? AND event_id = ?').bind(userId, boat.id, id)
        : db.prepare(
            `INSERT INTO availability (user_id, boat_id, event_id, status, note, updated_by)
             SELECT ?, ?, id, ?, ?, ? FROM events WHERE id = ? AND (boat_id IS NULL OR boat_id = ?)
             ON CONFLICT(user_id, boat_id, event_id) DO UPDATE SET status = excluded.status, note = excluded.note,
               updated_at = datetime('now'), updated_by = excluded.updated_by`
          ).bind(userId, boat.id, status, note, user.id, id, boat.id)
    ));
    return json({ ok: true });
  }

  // ---------------- crew admin ----------------
  if (!canAdmin) return fail(403, 'Crew admins only');

  const adminChangeMail = (what) =>
    env.ctx?.waitUntil?.(emailAdmins(env, { systemOnly: true }, `Admin change on ${boat.name}`, `${what}\n\nChanged by ${actor}.\n${origin}/#admin\n`));

  if (sub === '/crew' && method === 'POST') {
    const b = await body(request);
    const em = String(b.email || '').trim().toLowerCase();
    const name = String(b.name || '').trim().slice(0, 60);
    if (!EMAIL_RE.test(em) || !name) return fail(400, 'Name and a valid email are required');
    const u = await upsertUser(db, em, name);
    const nickname = cleanNickname(b.nickname);
    if (nickname) await db.prepare('UPDATE users SET nickname = ? WHERE id = ?').bind(nickname, u.id).run();
    const isAdmin = b.isAdmin ? 1 : 0;
    await db.batch([
      db.prepare(
        `INSERT INTO memberships (user_id, boat_id, tags, is_admin, status, joined_at) VALUES (?, ?, ?, ?, 'active', datetime('now'))
         ON CONFLICT(user_id, boat_id) DO UPDATE SET status = 'active', is_admin = excluded.is_admin, tags = excluded.tags,
           joined_at = COALESCE(memberships.joined_at, datetime('now'))`
      ).bind(u.id, boat.id, JSON.stringify(cleanTags(b.tags, S.tags)), isAdmin),
      audit(db, { boat: boat.id, actor, action: 'crew_added', target: em, detail: { name, isAdmin: !!isAdmin } }),
    ]);
    if (isAdmin) adminChangeMail(`${name} <${em}> was added to ${boat.name} as a crew admin.`);
    return json({ ok: true });
  }

  if ((m = sub.match(/^\/crew\/(\d+)$/)) && method === 'PATCH') {
    const id = Number(m[1]);
    const b = await body(request);
    const before = await db.prepare(
      'SELECT m.*, u.email, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.user_id = ? AND m.boat_id = ?'
    ).bind(id, boat.id).first();
    if (!before) return fail(404, 'No such person on this crew');
    const sets = [], vals = [];
    if (b.nickname !== undefined) {
      const nickname = cleanNickname(b.nickname);
      const stmts = [db.prepare('UPDATE users SET nickname = ? WHERE id = ?').bind(nickname, id)];
      if (Object.keys(b).length === 1) {
        await db.batch([...stmts, audit(db, { boat: boat.id, actor, action: 'nickname_changed', target: before.email, detail: { nickname } })]);
        return json({ ok: true });
      }
      await db.batch(stmts);
    }
    if (b.tags !== undefined) { sets.push('tags = ?'); vals.push(JSON.stringify(cleanTags(b.tags, S.tags))); }
    if (b.isAdmin !== undefined) {
      if (id === user.id && !b.isAdmin && !sys) return fail(400, "You can't remove your own admin rights");
      sets.push('is_admin = ?'); vals.push(b.isAdmin ? 1 : 0);
    }
    if (b.status !== undefined) {
      if (!['active', 'removed'].includes(b.status)) return fail(400, 'Bad status');
      if (id === user.id) return fail(400, "You can't change your own status");
      sets.push('status = ?'); vals.push(b.status);
      if (b.status === 'active') sets.push("joined_at = COALESCE(joined_at, datetime('now'))");
      if (b.status === 'removed') sets.push('is_admin = 0');
    }
    if (!sets.length) return fail(400, 'Nothing to change');
    let action = 'crew_updated';
    if (b.status === 'active' && before.status === 'pending') action = 'join_approved';
    else if (b.status === 'removed' && before.status === 'pending') action = 'join_rejected';
    else if (b.status === 'removed') action = 'crew_removed';
    else if (b.status === 'active' && before.status === 'removed') action = 'crew_readded';
    else if (b.isAdmin !== undefined && !!b.isAdmin !== !!before.is_admin) action = b.isAdmin ? 'crew_admin_granted' : 'crew_admin_revoked';
    await db.batch([
      db.prepare(`UPDATE memberships SET ${sets.join(', ')} WHERE user_id = ? AND boat_id = ?`).bind(...vals, id, boat.id),
      audit(db, { boat: boat.id, actor, action, target: before.email, detail: b }),
    ]);
    if (action === 'crew_admin_granted') adminChangeMail(`${before.name} <${before.email}> is now a crew admin of ${boat.name}.`);
    if (action === 'crew_admin_revoked' || (before.is_admin && b.status === 'removed')) adminChangeMail(`${before.name} <${before.email}> is no longer a crew admin of ${boat.name}.`);
    return json({ ok: true });
  }

  if (sub === '/settings' && method === 'PUT') {
    const b = await body(request);
    const next = { ...S };
    if (b.minCrew !== undefined) {
      const n = Number(b.minCrew);
      if (!Number.isInteger(n) || n < 1 || n > 30) return fail(400, 'Minimum crew must be 1 to 30');
      next.minCrew = n;
    }
    if (b.tags !== undefined) {
      if (!Array.isArray(b.tags)) return fail(400, 'tags must be a list');
      next.tags = [...new Set(b.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean))];
    }
    if (b.heroFocus !== undefined) {
      const clamp = (v) => Math.min(100, Math.max(0, Math.round(Number(v))));
      const x = clamp(b.heroFocus?.x), y = clamp(b.heroFocus?.y);
      if (Number.isNaN(x) || Number.isNaN(y)) return fail(400, 'Bad photo focus');
      next.heroFocus = { x, y };
    }
    next.requiredTags = cleanTags(b.requiredTags !== undefined ? b.requiredTags : next.requiredTags, next.tags);
    const name = b.name !== undefined ? String(b.name).trim().slice(0, 60) || boat.name : boat.name;
    await db.batch([
      db.prepare('UPDATE boats SET settings = ?, name = ? WHERE id = ?').bind(JSON.stringify(next), name, boat.id),
      audit(db, { boat: boat.id, actor, action: 'settings_changed', detail: b }),
    ]);
    return json({ ok: true });
  }

  if (sub === '/hero' && method === 'PUT') {
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.length > 1_500_000) return fail(413, 'Photo is too big (max 1.5 MB after resizing)');
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (!isJpeg && !isPng) return fail(415, 'Photo must be a JPEG or PNG');
    const next = { ...S, heroVersion: Date.now() };
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO images (key, mime, data, updated_at) VALUES (?, ?, ?, datetime('now'))").bind(`hero:${boat.id}`, isJpeg ? 'image/jpeg' : 'image/png', buf),
      db.prepare('UPDATE boats SET settings = ? WHERE id = ?').bind(JSON.stringify(next), boat.id),
      audit(db, { boat: boat.id, actor, action: 'photo_uploaded' }),
    ]);
    return json({ ok: true, heroVersion: next.heroVersion });
  }

  if (sub === '/hero' && method === 'DELETE') {
    const { heroVersion: _h, ...next } = S;
    await db.batch([
      db.prepare('DELETE FROM images WHERE key = ?').bind(`hero:${boat.id}`),
      db.prepare('UPDATE boats SET settings = ? WHERE id = ?').bind(JSON.stringify(next), boat.id),
    ]);
    return json({ ok: true });
  }

  if (sub === '/audit' && method === 'GET') {
    const { results } = await db.prepare(
      'SELECT at, actor_email, action, target_email, detail FROM audit_log WHERE boat_id = ? ORDER BY id DESC LIMIT 100'
    ).bind(boat.id).all();
    return json({ entries: results });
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

  if (sub === '/events' && method === 'POST') {
    const b = await body(request);
    let f;
    try { f = eventFields(b); } catch (e) { return fail(400, e.message); }
    if (!f.date || !f.series) return fail(400, 'date and series are required');
    if (b.clubWide && !sys) return fail(403, 'Only system admins can add to the club calendar');
    f.boat_id = b.clubWide ? null : boat.id;
    const cols = Object.keys(f);
    await db.prepare(`INSERT INTO events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...Object.values(f)).run();
    return json({ ok: true });
  }

  if ((m = sub.match(/^\/events\/(\d+)$/))) {
    const id = Number(m[1]);
    const ev = await db.prepare('SELECT boat_id FROM events WHERE id = ?').bind(id).first();
    if (!ev || (ev.boat_id !== null && ev.boat_id !== boat.id)) return fail(404, 'No such race day');
    if (ev.boat_id === null && !sys) return fail(403, 'Club calendar dates are managed by system admins');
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

// ---------------- system admin routes: /api/system/... ----------------
async function handleSystem(request, env, sub, { db, user, actor, origin }) {
  const method = request.method;
  let m;
  const notify = (subject, text) =>
    env.ctx?.waitUntil?.(emailAdmins(env, { systemOnly: true }, subject, `${text}\n\nChanged by ${actor}.\n${origin}/#admin\n`));

  if (sub === '' && method === 'GET') {
    const [boats, admins, members, log] = await Promise.all([
      db.prepare(
        `SELECT b.id, b.slug, b.name, b.active,
           (SELECT COUNT(*) FROM memberships m WHERE m.boat_id = b.id AND m.status = 'active') AS crew,
           (SELECT COUNT(*) FROM memberships m WHERE m.boat_id = b.id AND m.status = 'pending') AS pending,
           (SELECT group_concat(u.name, ', ') FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.boat_id = b.id AND m.is_admin = 1 AND m.status = 'active') AS admins
         FROM boats b ORDER BY b.name`
      ).all(),
      db.prepare('SELECT id, name, email FROM users WHERE is_system_admin = 1 ORDER BY name').all(),
      db.prepare(
        `SELECT u.id, u.name, u.email, b.name AS boat, b.slug AS boat_slug, m.apply_note, m.status, m.is_admin, m.joined_at, m.requested_at
         FROM memberships m JOIN users u ON u.id = m.user_id JOIN boats b ON b.id = m.boat_id
         WHERE m.status != 'removed' ORDER BY COALESCE(m.joined_at, m.requested_at) DESC`
      ).all(),
      db.prepare(
        `SELECT a.at, a.actor_email, a.action, a.target_email, b.name AS boat FROM audit_log a LEFT JOIN boats b ON b.id = a.boat_id ORDER BY a.id DESC LIMIT 100`
      ).all(),
    ]);
    return json({ app: await appSettings(db), boats: boats.results, systemAdmins: admins.results, members: members.results, audit: log.results });
  }

  if (sub === '/settings' && method === 'PUT') {
    const b = await body(request);
    const stmts = [];
    for (const k of ['appName', 'club', 'clubUrl']) {
      if (b[k] !== undefined) stmts.push(db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').bind(k, JSON.stringify(String(b[k]).trim().slice(0, 120))));
    }
    if (!stmts.length) return fail(400, 'Nothing to change');
    stmts.push(audit(db, { actor, action: 'app_settings_changed', detail: b }));
    await db.batch(stmts);
    return json({ ok: true });
  }

  if (sub === '/boats' && method === 'POST') {
    const b = await body(request);
    const name = String(b.name || '').trim().slice(0, 60);
    const slug = String(b.slug || name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!name || !SLUG_RE.test(slug)) return fail(400, 'A boat name is required');
    if (await db.prepare('SELECT 1 FROM boats WHERE slug = ?').bind(slug).first()) return fail(409, 'A boat with that name already exists');
    const res = await db.prepare('INSERT INTO boats (slug, name, settings) VALUES (?, ?, ?)').bind(slug, name, JSON.stringify(DEFAULT_BOAT_SETTINGS)).run();
    const boatId = res.meta.last_row_id;
    const stmts = [audit(db, { boat: boatId, actor, action: 'boat_created', detail: { name, slug } })];
    const adminEmail = String(b.adminEmail || '').trim().toLowerCase();
    if (adminEmail) {
      if (!EMAIL_RE.test(adminEmail)) return fail(400, 'Crew admin email is not valid');
      const u = await upsertUser(db, adminEmail, b.adminName);
      stmts.push(
        db.prepare("INSERT INTO memberships (user_id, boat_id, is_admin, status, joined_at) VALUES (?, ?, 1, 'active', datetime('now'))").bind(u.id, boatId),
        audit(db, { boat: boatId, actor, action: 'crew_admin_granted', target: adminEmail })
      );
    }
    await db.batch(stmts);
    notify(`New boat: ${name}`, `${name} was added${adminEmail ? ` with ${adminEmail} as crew admin` : ''}.`);
    return json({ ok: true, slug });
  }

  if ((m = sub.match(/^\/boats\/(\d+)$/)) && method === 'PATCH') {
    const b = await body(request);
    const sets = [], vals = [];
    if (b.name !== undefined) { sets.push('name = ?'); vals.push(String(b.name).trim().slice(0, 60)); }
    if (b.active !== undefined) { sets.push('active = ?'); vals.push(b.active ? 1 : 0); }
    if (!sets.length) return fail(400, 'Nothing to change');
    await db.batch([
      db.prepare(`UPDATE boats SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, Number(m[1])),
      audit(db, { boat: Number(m[1]), actor, action: 'boat_updated', detail: b }),
    ]);
    return json({ ok: true });
  }

  if (sub === '/admins' && method === 'POST') {
    const b = await body(request);
    const em = String(b.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(em)) return fail(400, 'A valid email is required');
    const u = await upsertUser(db, em, b.name);
    await db.batch([
      db.prepare('UPDATE users SET is_system_admin = 1 WHERE id = ?').bind(u.id),
      audit(db, { actor, action: 'system_admin_granted', target: em }),
    ]);
    notify('Admin change: system admin added', `${u.name} <${em}> is now a system admin.`);
    return json({ ok: true });
  }

  if ((m = sub.match(/^\/admins\/(\d+)$/)) && method === 'DELETE') {
    const id = Number(m[1]);
    if (id === user.id) return fail(400, "You can't remove yourself as a system admin");
    const u = await db.prepare('SELECT email, name FROM users WHERE id = ?').bind(id).first();
    if (!u) return fail(404, 'No such user');
    await db.batch([
      db.prepare('UPDATE users SET is_system_admin = 0 WHERE id = ?').bind(id),
      audit(db, { actor, action: 'system_admin_revoked', target: u.email }),
    ]);
    notify('Admin change: system admin removed', `${u.name} <${u.email}> is no longer a system admin.`);
    return json({ ok: true });
  }

  return fail(404, 'Not found');
}

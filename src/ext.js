// Public endpoints that sit OUTSIDE Cloudflare Access (Access bypass on /ext/* and /join):
//   GET  /ext/keys      public key Access uses to verify our evaluation answers
//   POST /ext/evaluate  Access External Evaluation: is this signed-in email on the crew?
//   GET  /ext/config    Turnstile site key and boat list for the join page
//   POST /ext/join      join request from the public page (Turnstile + rate limited)
import { verifyAccessJwt } from './auth.js';
import { audit } from './audit.js';
import { emailAdmins } from './notify.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

// ---- signing key for External Evaluation (private JWK held as a Worker secret) ----
let signer = null;
async function getSigner(env) {
  if (signer) return signer;
  if (!env.EXT_EVAL_PRIVATE_JWK) throw new Error('EXT_EVAL_PRIVATE_JWK secret not set');
  const jwk = JSON.parse(env.EXT_EVAL_PRIVATE_JWK);
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const kid = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jwk.n)))).slice(0, 32);
  signer = { key, kid, pub: { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', use: 'sig', kid } };
  return signer;
}

async function signJwt(env, payload) {
  const { key, kid } = await getSigner(env);
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const data = `${enc({ alg: 'RS256', typ: 'JWT', kid })}.${enc(payload)}`;
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(data)));
  return `${data}.${b64url(sig)}`;
}

async function evaluate(request, env) {
  const now = Math.floor(Date.now() / 1000);
  const result = { success: false, iat: now, exp: now + 60 };
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad request' }, 400); }
  try {
    // Access signs the evaluation request with the team's keys; no audience check here.
    const claims = await verifyAccessJwt(body.token, env, { checkAudience: false });
    result.nonce = claims.nonce;
    const email = String(claims.identity?.email || claims.email || '').toLowerCase();
    if (email) {
      // Allowed if a system admin, or on at least one active crew of an active boat.
      const row = await env.DB.prepare(
        `SELECT 1 FROM users u WHERE u.email = ? AND (u.is_system_admin = 1 OR EXISTS (
           SELECT 1 FROM memberships m JOIN boats b ON b.id = m.boat_id
           WHERE m.user_id = u.id AND m.status = 'active' AND b.active = 1))`
      ).bind(email).first();
      // BOOTSTRAP_ADMINS may sign in before they have a users row (it's created on first API call).
      const bootstrap = (env.BOOTSTRAP_ADMINS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
      result.success = !!row || bootstrap.includes(email);
    }
  } catch (e) {
    console.log('evaluate rejected', e.message);
    return json({ error: 'invalid token' }, 403);
  }
  return json({ token: await signJwt(env, result) });
}

// ---- join requests ----
async function sha256Hex(s) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return !!env.DEV_USER_EMAIL; // allowed only in local dev
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token || '');
  if (ip) form.append('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  const out = await res.json().catch(() => ({}));
  return out.success === true;
}

async function join(request, env) {
  const db = env.DB;
  let b;
  try { b = await request.json(); } catch { return json({ error: 'Bad request' }, 400); }
  const name = String(b.name || '').trim().slice(0, 60);
  const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
  const note = String(b.note || '').trim().slice(0, 300) || null;
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Please give your name and a valid email' }, 400);

  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  if (!(await verifyTurnstile(env, b.turnstile, ip))) return json({ error: 'Please complete the check and try again' }, 400);

  // Rate limit: 5 requests per IP per hour, and no more than 20 open requests in total.
  const ipHash = await sha256Hex(`${env.RATE_SALT || 'crew'}:${ip}`);
  const recent = await db.prepare("SELECT COUNT(*) AS n FROM join_attempts WHERE ip_hash = ? AND at > datetime('now', '-1 hour')").bind(ipHash).first();
  if (recent.n >= 5) return json({ error: 'Too many requests. Please try again later.' }, 429);
  const pending = await db.prepare("SELECT COUNT(*) AS n FROM memberships WHERE status = 'pending'").first();
  await db.batch([
    db.prepare('INSERT INTO join_attempts (ip_hash) VALUES (?)').bind(ipHash),
    db.prepare("DELETE FROM join_attempts WHERE at < datetime('now', '-1 day')"),
  ]);
  if (pending.n >= 20) return json({ error: 'The crew list is not taking requests right now.' }, 429);

  const boat = await db.prepare('SELECT id, name FROM boats WHERE slug = ? AND active = 1').bind(String(b.boat || '')).first();
  if (!boat) return json({ error: 'Please choose a boat' }, 400);

  // Same response whatever the outcome, so the form can't be used to find out who's on a crew.
  const ok = json({ ok: true });
  await db.prepare('INSERT INTO users (email, name) VALUES (?, ?) ON CONFLICT(email) DO NOTHING').bind(email, name).run();
  const u = await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  const existing = await db.prepare('SELECT status FROM memberships WHERE user_id = ? AND boat_id = ?').bind(u.id, boat.id).first();
  if (existing) return ok; // already crew, already pending, or previously removed

  await db.batch([
    db.prepare("INSERT INTO memberships (user_id, boat_id, status, apply_note, requested_at) VALUES (?, ?, 'pending', ?, datetime('now'))").bind(u.id, boat.id, note),
    audit(db, { boat: boat.id, actor: email, action: 'join_requested', target: email, detail: { name } }),
  ]);
  const origin = new URL(request.url).origin;
  const send = emailAdmins(env, { boatId: boat.id }, `Crew request for ${boat.name}: ${name}`,
    `${name} <${email}> has asked to join the ${boat.name} crew.\n${note ? `\nTheir message: ${note}\n` : ''}\nApprove or reject: ${origin}/#admin\n`);
  // don't make the requester wait for email delivery
  if (env.ctx?.waitUntil) env.ctx.waitUntil(send); else await send;
  return ok;
}

export async function handleExt(request, env, path) {
  const m = request.method;
  if (path === '/keys' && m === 'GET') return json({ keys: [(await getSigner(env)).pub] });
  if (path === '/evaluate' && m === 'POST') return evaluate(request, env);
  if (path === '/config' && m === 'GET') {
    const { results: boats } = await env.DB.prepare('SELECT slug, name FROM boats WHERE active = 1 ORDER BY name').all();
    const app = await env.DB.prepare("SELECT value FROM settings WHERE key = 'appName'").first();
    return json({ turnstileSiteKey: env.TURNSTILE_SITE_KEY || null, boats, appName: app ? JSON.parse(app.value) : 'Crew planner' });
  }
  if (path === '/join' && m === 'POST') return join(request, env);
  return json({ error: 'Not found' }, 404);
}

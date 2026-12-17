// Email admins via Cloudflare Email Service (send_email binding).
// On the free plan each recipient must be a verified destination address, so a
// failure for one admin is logged and skipped rather than breaking the request.
//   { boatId }      -> that boat's crew admins (falls back to system admins if it has none)
//   { systemOnly }  -> system admins only (used for every admin-role change)
export async function emailAdmins(env, { boatId = null, systemOnly = false }, subject, text) {
  if (!env.EMAIL || !env.MAIL_FROM) {
    console.log('email not configured; would send:', subject);
    return { sent: 0 };
  }
  const db = env.DB;
  let rows = [];
  if (!systemOnly && boatId) {
    ({ results: rows } = await db.prepare(
      "SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.boat_id = ? AND m.is_admin = 1 AND m.status = 'active'"
    ).bind(boatId).all());
  }
  if (!rows.length) ({ results: rows } = await db.prepare('SELECT email FROM users WHERE is_system_admin = 1').all());
  let sent = 0;
  for (const { email } of rows) {
    try {
      await env.EMAIL.send({ from: { email: env.MAIL_FROM, name: 'Crew planner' }, to: email, subject, text });
      sent++;
    } catch (e) {
      console.log('notify failed', email, e.code || e.message);
    }
  }
  return { sent };
}

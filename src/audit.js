// Append-only record of membership, admin and settings changes.
export function audit(db, { boat = null, actor, action, target = null, detail = null }) {
  return db
    .prepare('INSERT INTO audit_log (boat_id, actor_email, action, target_email, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(boat, actor || 'system', action, target, detail ? JSON.stringify(detail) : null);
}

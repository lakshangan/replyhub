// Append-only audit log shared by the whole team.
import { getDb } from './db.mjs';

export const SYSTEM_ACTOR = { id: null, name: 'System', role: 'System' };

export function writeAudit(
  { actor = SYSTEM_ACTOR, action, target = '', account = '—', ip = '' },
  rootDir = process.cwd()
) {
  getDb(rootDir)
    .prepare(
      `INSERT INTO audit_log (user_id, actor_name, actor_role, action, target, x_account, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(actor?.id ?? null, actor?.name || 'System', actor?.role || 'System', action, target, account, ip);
}

function formatTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Newest first, in the shape the frontend's AuditEvent type expects. */
export function listAudit(limit = 200, rootDir = process.cwd()) {
  const rows = getDb(rootDir)
    .prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?')
    .all(Math.min(1000, Math.max(1, Number(limit) || 200)));
  return rows.map((r) => ({
    id: `aud-${r.id}`,
    who: r.actor_name,
    role: r.actor_role,
    action: r.action,
    target: r.target,
    account: r.x_account,
    ip: r.ip,
    time: formatTime(r.at),
  }));
}

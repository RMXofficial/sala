import { getDb, J } from './db.js';
import { emit } from './core.js';

/**
 * Raise an owner/manager alert (IZV-04). `dedupe` makes it idempotent (one alert per key).
 * Alerts appear in the app and on the owner's phone dashboard; nothing is sent automatically.
 */
export function raise(venueId, kind, title, detail = null, { severity = 'warn', dedupe = null } = {}) {
  const r = getDb().prepare('INSERT OR IGNORE INTO alerts (venue_id, ts, kind, severity, title, detail, dedupe) VALUES (?,?,?,?,?,?,?)')
    .run(venueId, Date.now(), kind, severity, title, detail == null ? null : JSON.stringify(detail), dedupe);
  if (!r.changes) return null;
  const id = Number(r.lastInsertRowid);
  emit(venueId, 'alert', { id, kind, severity, title }, (c) => c.kind === 'staff' && ['owner', 'manager'].includes(c.role));
  return id;
}

export function list(venueId, { unseenOnly = false, limit = 100 } = {}) {
  return getDb().prepare(`SELECT a.*, u.name AS seen_by_name FROM alerts a LEFT JOIN users u ON u.id = a.seen_by
    WHERE a.venue_id = ? ${unseenOnly ? 'AND a.seen_at IS NULL' : ''} ORDER BY a.id DESC LIMIT ?`).all(venueId, limit)
    .map((a) => ({ ...a, detail: J(a.detail) }));
}

export function markSeen(venueId, userId, ids) {
  const st = getDb().prepare('UPDATE alerts SET seen_at = ?, seen_by = ? WHERE id = ? AND venue_id = ? AND seen_at IS NULL');
  for (const id of ids) st.run(Date.now(), userId, id, venueId);
}

// ---------- outbox: messages a human reviews and sends with one tap (Viber / WhatsApp / SMS / e-mail) ----------
export function draft(venueId, { kind, toName, toPhone, toEmail, subject, body, refType, refId }) {
  const r = getDb().prepare('INSERT INTO outbox (venue_id, ts, kind, to_name, to_phone, to_email, subject, body, ref_type, ref_id) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(venueId, Date.now(), kind, toName ?? null, toPhone ?? null, toEmail ?? null, subject ?? null, body, refType ?? null, refId ?? null);
  emit(venueId, 'outbox', { id: Number(r.lastInsertRowid), kind }, (c) => c.kind === 'staff' && ['owner', 'manager'].includes(c.role));
  return Number(r.lastInsertRowid);
}
export function sendLinks(msg) {
  const text = encodeURIComponent(msg.body);
  const phone = String(msg.to_phone || '').replace(/[^\d]/g, '').replace(/^0/, '389');
  return {
    viber: phone ? `viber://chat?number=%2B${phone}&draft=${text}` : `viber://forward?text=${text}`,
    whatsapp: phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`,
    sms: phone ? `sms:+${phone}?&body=${text}` : null,
    email: msg.to_email ? `mailto:${encodeURIComponent(msg.to_email)}?subject=${encodeURIComponent(msg.subject || '')}&body=${text}` : null,
  };
}

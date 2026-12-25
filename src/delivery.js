// Wolt / Glovo / own delivery in the same system (module 7).
// Orders arrive either through a webhook (a partner integration or a small bridge script posts the normalised
// payload below) or are typed in on the tablet. Either way they go to the kitchen, deduct stock and land in reports.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { getDb, tx, audit, J, getSettings } from './db.js';
import { HttpError, emit, placeOrder, sessionDetail } from './core.js';
import { makePricer } from './pricing.js';
import * as payments from './payments.js';

const db = () => getDb();

export function channel(venueId, code) {
  const c = getSettings(venueId).channels.find((x) => x.code === code);
  if (!c) throw new HttpError(404, 'unknown_channel');
  return c;
}
function virtualTable(venueId, ch) {
  let t = db().prepare("SELECT * FROM tables WHERE venue_id = ? AND kind = 'delivery' AND label = ?").get(venueId, ch.name);
  if (!t) {
    const id = db().prepare("INSERT INTO tables (venue_id, label, seats, zone, kind, qr_nonce, x, y) VALUES (?,?,0,'Достава','delivery',?, 0, 0)").run(venueId, ch.name, randomBytes(6).toString('base64url')).lastInsertRowid;
    t = db().prepare('SELECT * FROM tables WHERE id = ?').get(id);
  }
  return t;
}

/**
 * Normalised payload: { externalId, lines: [{ itemId | sku, qty, mods?, note? }], note?, customer?: { name } }
 * `sku` matches an item id or its English/Macedonian name, so a bridge can map platform menus easily.
 */
export function ingest(venueId, user, code, payload) {
  const ch = channel(venueId, code);
  const ext = String(payload.externalId || '').trim().slice(0, 40);
  if (!ext) throw new HttpError(400, 'external_id_required');
  const existing = db().prepare("SELECT id FROM table_sessions WHERE venue_id = ? AND channel = ? AND external_ref = ?").get(venueId, code, ext);
  if (existing) return { sessionId: existing.id, duplicate: true };
  const items = db().prepare('SELECT id, name FROM items WHERE venue_id = ? AND active = 1').all(venueId);
  const lines = (payload.lines || []).map((l) => {
    let id = Number(l.itemId);
    if (!id && l.sku != null) {
      const sku = String(l.sku).toLowerCase();
      id = items.find((i) => String(i.id) === sku || Object.values(J(i.name, {})).some((n) => n.toLowerCase() === sku))?.id;
    }
    if (!id) throw new HttpError(400, 'unknown_item', { sku: l.sku });
    return { itemId: id, qty: l.qty, mods: l.mods || [], note: l.note };
  });
  const table = virtualTable(venueId, ch);
  const session = tx(() => {
    const id = db().prepare("INSERT INTO table_sessions (venue_id, table_id, opened_by, opened_at, status, channel, external_ref) VALUES (?,?,?,?, 'open', ?, ?)")
      .run(venueId, table.id, user?.id ?? null, Date.now(), code, ext).lastInsertRowid;
    return db().prepare('SELECT * FROM table_sessions WHERE id = ?').get(id);
  });
  const note = [payload.customer?.name ? `${ch.name}: ${String(payload.customer.name).slice(0, 40)}` : `${ch.name} #${ext}`, payload.note].filter(Boolean).join(' · ');
  try {
    placeOrder({ venueId, table, session, source: 'delivery', user, uuid: `${code}-${ext}`.replace(/[^\w-]/g, '').padEnd(8, '0'), lines, note });
  } catch (e) {
    db().prepare("UPDATE table_sessions SET status = 'merged', closed_at = ? WHERE id = ?").run(Date.now(), session.id); // keep the id for traceability
    throw e;
  }
  audit(venueId, user?.id ?? null, 'delivery.order', 'table_session', session.id, { channel: code, externalId: ext, lines: lines.length });
  emit(venueId, 'delivery', { sessionId: session.id, channel: ch.name });
  return { sessionId: session.id };
}

export function open(venueId) {
  const rows = db().prepare("SELECT id FROM table_sessions WHERE venue_id = ? AND status = 'open' AND channel != 'dine' ORDER BY opened_at").all(venueId);
  return rows.map((r) => {
    const d = sessionDetail(r.id);
    const lines = d.orders.flatMap((o) => o.lines).filter((l) => l.status !== 'void');
    return { ...d, ready: lines.length > 0 && lines.every((l) => ['ready', 'served'].includes(l.status)), pending: lines.filter((l) => !['ready', 'served'].includes(l.status)).length };
  });
}

/** Courier picked it up: the platform already collected the money; we record it and issue the fiscal receipt. */
export async function handover(user, sessionId, fiscalConfirmed) {
  const s = db().prepare("SELECT * FROM table_sessions WHERE id = ? AND venue_id = ? AND status = 'open' AND channel != 'dine'").get(Number(sessionId), user.venue_id);
  if (!s) throw new HttpError(404, 'not_found');
  db().prepare("UPDATE order_lines SET status = 'served', served_at = ? WHERE status IN ('ready','new','accepted','preparing') AND order_id IN (SELECT id FROM orders WHERE session_id = ?)").run(Date.now(), s.id);
  return payments.pay(user, s.id, { method: 'platform', label: s.channel, fiscalConfirmed });
}

/** DOS-02: menu + availability + channel prices for a platform bridge to sync. */
export function menuFeed(venueId, code) {
  channel(venueId, code);
  const price = makePricer(venueId, { channel: code });
  const cats = new Map(db().prepare('SELECT id, name FROM categories WHERE venue_id = ? AND active = 1').all(venueId).map((c) => [c.id, J(c.name, {})]));
  return db().prepare('SELECT * FROM items WHERE venue_id = ? AND active = 1 ORDER BY category_id, sort').all(venueId)
    .filter((i) => cats.has(i.category_id))
    .map((i) => ({ id: i.id, category: cats.get(i.category_id), name: J(i.name, {}), description: J(i.descr, {}), price: price(i).price, available: !!i.available,
      allergens: J(i.allergens, []), image: i.image }));
}

export function checkSecret(venueId, code, given) {
  const ch = channel(venueId, code);
  if (!ch.secret || !given) return false;
  const a = Buffer.from(String(ch.secret)), b = Buffer.from(String(given));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function setChannelPrice(venueId, itemId, code, price) {
  channel(venueId, code);
  if (price === null || price === '' || price === undefined) db().prepare('DELETE FROM item_prices WHERE item_id = ? AND channel = ?').run(itemId, code);
  else db().prepare('INSERT INTO item_prices (item_id, channel, price) VALUES (?,?,?) ON CONFLICT(item_id, channel) DO UPDATE SET price = excluded.price').run(itemId, code, Math.round(Number(price)));
}
export const channelPrices = (venueId) => db().prepare('SELECT p.* FROM item_prices p JOIN items i ON i.id = p.item_id WHERE i.venue_id = ?').all(venueId);

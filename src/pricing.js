// Channel prices (DOS-04) and time-based price rules / happy hour (module 18).
// The final unit price is computed once, when the order is placed, and frozen on the order line (CEN-04).
import { getDb, J } from './db.js';
import { local, toMin } from './time.js';

export function rules(venueId) {
  return getDb().prepare('SELECT * FROM price_rules WHERE venue_id = ? ORDER BY priority DESC, id').all(venueId).map(ruleOut);
}
export function ruleOut(r) {
  return { id: r.id, name: r.name, active: !!r.active, percent: r.percent, amount: r.amount, days: J(r.days, []), start: r.start_time, end: r.end_time,
    dateFrom: r.date_from, dateTo: r.date_to, categoryIds: J(r.category_ids, []), itemIds: J(r.item_ids, []), zones: J(r.zones, []), channels: J(r.channels, []), priority: r.priority };
}

/** Rules in force at `ts` (venue-local day + time window; windows may cross midnight). */
export function activeRules(venueId, ts = Date.now()) {
  const l = local(ts);
  return rules(venueId).filter((r) => {
    if (!r.active) return false;
    if (r.dateFrom && l.date < r.dateFrom) return false;
    if (r.dateTo && l.date > r.dateTo) return false;
    const s = toMin(r.start), e = toMin(r.end);
    if (s <= e) return r.days.includes(l.weekday) && l.minutes >= s && l.minutes < e;
    // e.g. 22:00–02:00: before midnight counts for today, after midnight for yesterday's weekday
    return (r.days.includes(l.weekday) && l.minutes >= s) || (r.days.includes((l.weekday + 6) % 7) && l.minutes < e);
  });
}

const channelPrices = (venueId) => {
  const m = new Map();
  for (const p of getDb().prepare('SELECT p.* FROM item_prices p JOIN items i ON i.id = p.item_id WHERE i.venue_id = ?').all(venueId)) m.set(`${p.item_id}:${p.channel}`, p.price);
  return m;
};

/** Price an item for a channel/zone right now. Returns { list, price, ruleId, ruleName }. */
export function makePricer(venueId, { channel = 'dine', zone = null, ts = Date.now() } = {}) {
  const active = activeRules(venueId, ts);
  const cp = channelPrices(venueId);
  return (item) => {
    const list = cp.get(`${item.id}:${channel}`) ?? item.price;
    let best = { list, price: list, ruleId: null, ruleName: null };
    for (const r of active) {
      if (r.channels.length && !r.channels.includes(channel)) continue;
      if (r.zones.length && (!zone || !r.zones.includes(zone))) continue;
      const hit = (!r.itemIds.length && !r.categoryIds.length) || r.itemIds.includes(item.id) || r.categoryIds.includes(item.categoryId ?? item.category_id);
      if (!hit) continue;
      const p = Math.max(0, Math.round(list * (1 - r.percent / 100) - r.amount));
      if (p < best.price) best = { list, price: p, ruleId: r.id, ruleName: r.name }; // the guest always gets the best applicable deal
    }
    return best;
  };
}

export function saveRule(venueId, body, id = null) {
  const db = getDb();
  const clean = {
    name: String(body.name || '').slice(0, 60) || 'Попуст', active: body.active === false ? 0 : 1,
    percent: Math.max(0, Math.min(100, Number(body.percent) || 0)), amount: Math.max(0, Math.round(Number(body.amount) || 0)),
    days: JSON.stringify((body.days || [0, 1, 2, 3, 4, 5, 6]).map(Number).filter((d) => d >= 0 && d <= 6)),
    start: /^\d\d:\d\d$/.test(body.start) ? body.start : '00:00', end: /^\d\d:\d\d$/.test(body.end) ? body.end : '24:00',
    dateFrom: body.dateFrom || null, dateTo: body.dateTo || null,
    categoryIds: JSON.stringify((body.categoryIds || []).map(Number)), itemIds: JSON.stringify((body.itemIds || []).map(Number)),
    zones: JSON.stringify((body.zones || []).map(String)), channels: JSON.stringify((body.channels || []).map(String)), priority: Number(body.priority) || 0,
  };
  const vals = [clean.name, clean.active, clean.percent, clean.amount, clean.days, clean.start, clean.end, clean.dateFrom, clean.dateTo, clean.categoryIds, clean.itemIds, clean.zones, clean.channels, clean.priority];
  if (id) {
    db.prepare(`UPDATE price_rules SET name=?, active=?, percent=?, amount=?, days=?, start_time=?, end_time=?, date_from=?, date_to=?, category_ids=?, item_ids=?, zones=?, channels=?, priority=? WHERE id = ? AND venue_id = ?`).run(...vals, id, venueId);
    return id;
  }
  return Number(db.prepare(`INSERT INTO price_rules (name, active, percent, amount, days, start_time, end_time, date_from, date_to, category_ids, item_ids, zones, channels, priority, venue_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...vals, venueId).lastInsertRowid);
}

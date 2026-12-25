// Warehouse (10), normatives / food cost (11), waste (12), supplier order suggestions (14).
import { getDb, tx, audit, J, getSettings } from './db.js';
import { HttpError, emit } from './core.js';
import * as alerts from './alerts.js';

const db = () => getDb();
const r2 = (n) => Math.round(n * 100) / 100;
const r3 = (n) => Math.round(n * 1000) / 1000;

export function ensureLocations(venueId) {
  const ins = db().prepare('INSERT OR IGNORE INTO stock_locations (venue_id, code, name) VALUES (?,?,?)');
  ins.run(venueId, 'storage', 'Магацин'); ins.run(venueId, 'bar', 'Шанк'); ins.run(venueId, 'kitchen', 'Кујна');
  const loc = (code) => db().prepare('SELECT id FROM stock_locations WHERE venue_id = ? AND code = ?').get(venueId, code).id;
  // stations without a stock location draw from the location with the same code, else the kitchen
  for (const st of db().prepare('SELECT * FROM stations WHERE venue_id = ? AND location_id IS NULL').all(venueId)) {
    const l = db().prepare('SELECT id FROM stock_locations WHERE venue_id = ? AND code = ?').get(venueId, st.code);
    db().prepare('UPDATE stations SET location_id = ? WHERE id = ?').run(l ? l.id : loc('kitchen'), st.id);
  }
}
export const locations = (venueId) => db().prepare('SELECT * FROM stock_locations WHERE venue_id = ? ORDER BY id').all(venueId);
const locId = (venueId, id) => {
  const l = db().prepare('SELECT id FROM stock_locations WHERE id = ? AND venue_id = ?').get(Number(id), venueId);
  if (!l) throw new HttpError(400, 'bad_location');
  return l.id;
};
export function ingredient(venueId, id) {
  const i = db().prepare('SELECT * FROM ingredients WHERE id = ? AND venue_id = ?').get(Number(id), venueId);
  if (!i) throw new HttpError(404, 'ingredient_not_found');
  return i;
}

// ---------- costs (NOR-01, NOR-02) ----------
export function recipe(ownerType, ownerId) {
  return db().prepare(`SELECT r.*, i.name, i.unit, i.cost, i.prepared, i.yield_qty FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
    WHERE r.owner_type = ? AND r.owner_id = ? ORDER BY r.id`).all(ownerType, ownerId);
}
const gross = (line) => line.qty / (1 - Math.min(90, line.loss_pct || 0) / 100);

/** Unit cost of an ingredient; semi-products are costed from their own recipe per unit of yield. */
export function ingredientCost(ing, depth = 0) {
  if (!ing.prepared || depth > 4) return ing.cost || 0;
  const lines = recipe('ingredient', ing.id);
  if (!lines.length || !ing.yield_qty) return ing.cost || 0;
  return lines.reduce((s, l) => s + gross(l) * ingredientCost(l, depth + 1), 0) / ing.yield_qty;
}
export function itemCost(itemId) {
  const lines = recipe('item', itemId);
  if (!lines.length) return null;
  return r2(lines.reduce((s, l) => s + gross(l) * ingredientCost({ ...l, id: l.ingredient_id }), 0));
}
/** margin on the net (VAT-exclusive) price; cost is VAT-exclusive purchase price */
export function marginOf(price, vat, cost) {
  if (cost == null || !price) return null;
  const net = price / (1 + vat / 100);
  return Math.round(((net - cost) / net) * 1000) / 10;
}
export const suggestedPrice = (cost, vat, targetMargin) => (cost == null ? null : Math.ceil((cost / (1 - targetMargin / 100)) * (1 + vat / 100) / 10) * 10);

export function costing(venueId) {
  const s = getSettings(venueId);
  const items = db().prepare('SELECT id, name, price, vat, category_id FROM items WHERE venue_id = ? AND active = 1 ORDER BY category_id, sort').all(venueId);
  return items.map((i) => {
    const cost = itemCost(i.id);
    const margin = marginOf(i.price, i.vat, cost);
    return { id: i.id, name: J(i.name, {}), price: i.price, vat: i.vat, categoryId: i.category_id, cost, margin,
      suggested: suggestedPrice(cost, i.vat, s.targetMargin), low: margin != null && margin < s.marginAlert };
  });
}

export function setRecipe(user, ownerType, ownerId, lines) {
  if (!['item', 'ingredient'].includes(ownerType)) throw new HttpError(400, 'bad_owner');
  const owner = ownerType === 'item'
    ? db().prepare('SELECT id, name FROM items WHERE id = ? AND venue_id = ?').get(ownerId, user.venue_id)
    : db().prepare('SELECT id, name FROM ingredients WHERE id = ? AND venue_id = ? AND prepared = 1').get(ownerId, user.venue_id);
  if (!owner) throw new HttpError(404, 'not_found');
  tx(() => {
    db().prepare('DELETE FROM recipes WHERE owner_type = ? AND owner_id = ? AND venue_id = ?').run(ownerType, ownerId, user.venue_id);
    const ins = db().prepare('INSERT INTO recipes (venue_id, owner_type, owner_id, ingredient_id, qty, loss_pct) VALUES (?,?,?,?,?,?)');
    for (const l of lines || []) {
      const ing = ingredient(user.venue_id, l.ingredientId);
      if (ownerType === 'ingredient' && ing.id === ownerId) throw new HttpError(400, 'recipe_loop');
      const qty = Number(l.qty);
      if (!(qty > 0)) throw new HttpError(400, 'bad_qty');
      ins.run(user.venue_id, ownerType, ownerId, ing.id, qty, Math.max(0, Math.min(90, Number(l.lossPct) || 0)));
    }
  });
  audit(user.venue_id, user.id, 'recipe.update', ownerType, ownerId, { lines: (lines || []).length });
  return ownerType === 'item' ? itemCost(ownerId) : null;
}

// ---------- stock ----------
export function stockLevels(venueId) {
  const rows = db().prepare(`SELECT ingredient_id, location_id, SUM(qty) AS qty FROM stock_moves WHERE venue_id = ? GROUP BY ingredient_id, location_id`).all(venueId);
  const ings = db().prepare('SELECT * FROM ingredients WHERE venue_id = ? AND active = 1 ORDER BY name').all(venueId);
  const sup = new Map(db().prepare('SELECT id, name FROM suppliers WHERE venue_id = ?').all(venueId).map((s) => [s.id, s.name]));
  return ings.map((i) => {
    const by = Object.fromEntries(rows.filter((r) => r.ingredient_id === i.id).map((r) => [r.location_id, r3(r.qty)]));
    const total = r3(Object.values(by).reduce((a, b) => a + b, 0));
    return { id: i.id, name: i.name, unit: i.unit, packSize: i.pack_size, packName: i.pack_name, supplierId: i.supplier_id, supplier: sup.get(i.supplier_id) || null,
      minStock: i.min_stock, cost: r2(ingredientCost(i)), vat: i.vat, prepared: !!i.prepared, yieldQty: i.yield_qty, byLocation: by, total, low: total < i.min_stock, value: r2(total * ingredientCost(i)) };
  });
}
const stockAt = (ingredientId, locationId) => db().prepare('SELECT COALESCE(SUM(qty),0) AS q FROM stock_moves WHERE ingredient_id = ? AND location_id = ?').get(ingredientId, locationId).q;
function move(venueId, ingredientId, locationId, qty, kind, extra = {}) {
  db().prepare('INSERT INTO stock_moves (venue_id, ingredient_id, location_id, qty, kind, unit_cost, ref_type, ref_id, user_id, ts, note, expires_on) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(venueId, ingredientId, locationId, r3(qty), kind, extra.unitCost ?? null, extra.refType ?? null, extra.refId ?? null, extra.userId ?? null, Date.now(), extra.note ?? null, extra.expiresOn ?? null);
}

/** Deduct stock for sold lines by recipe (MAG-03). Called inside the order transaction. */
export function deductOrder(venueId, orderId) {
  const lines = db().prepare(`SELECT l.id, l.item_id, l.qty, s.location_id FROM order_lines l JOIN stations s ON s.id = l.station_id WHERE l.order_id = ?`).all(orderId);
  const setCost = db().prepare('UPDATE order_lines SET unit_cost = ? WHERE id = ?');
  for (const l of lines) {
    const rec = recipe('item', l.item_id);
    if (!rec.length || !l.location_id) continue;
    for (const r of rec) move(venueId, r.ingredient_id, l.location_id, -gross(r) * l.qty, 'sale', { refType: 'order_line', refId: l.id, unitCost: ingredientCost({ ...r, id: r.ingredient_id }) });
    setCost.run(itemCost(l.item_id), l.id); // cost frozen at sale time, for margin reports
  }
}
/** A void before preparation puts the goods back; after preparation the goods are gone and count as loss. */
export function returnLine(venueId, line) {
  if (!['new', 'accepted'].includes(line.status)) return;
  const moves = db().prepare("SELECT * FROM stock_moves WHERE ref_type = 'order_line' AND ref_id = ? AND kind = 'sale'").all(line.id);
  for (const m of moves) move(venueId, m.ingredient_id, m.location_id, -m.qty, 'void_return', { refType: 'order_line', refId: line.id, unitCost: m.unit_cost });
}

// ---------- goods receipt (MAG-02, MAG-09, NOR-04) ----------
export function receive(user, { supplierId, docType, docNo, docDate, locationId, lines, note }) {
  const venueId = user.venue_id;
  const s = getSettings(venueId);
  const loc = locId(venueId, locationId);
  const sup = supplierId ? db().prepare('SELECT * FROM suppliers WHERE id = ? AND venue_id = ?').get(Number(supplierId), venueId) : null;
  if (supplierId && !sup) throw new HttpError(400, 'bad_supplier');
  if (!Array.isArray(lines) || !lines.length) throw new HttpError(400, 'empty_receipt');
  const jumps = [];
  const touched = new Set();
  const id = tx(() => {
    const r = db().prepare('INSERT INTO receipts (venue_id, supplier_id, doc_type, doc_no, doc_date, location_id, user_id, ts, note) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(venueId, sup?.id ?? null, docType === 'delivery_note' ? 'delivery_note' : 'invoice', String(docNo || '').slice(0, 40), String(docDate || '').slice(0, 10) || null, loc, user.id, Date.now(), note ?? null);
    const rid = Number(r.lastInsertRowid);
    let total = 0, vatTotal = 0;
    for (const l of lines) {
      const ing = ingredient(venueId, l.ingredientId);
      const qty = Number(l.qty), cost = Number(l.unitCost);
      if (!(qty > 0) || !(cost >= 0)) throw new HttpError(400, 'bad_line');
      move(venueId, ing.id, loc, qty, 'receipt', { unitCost: cost, refType: 'receipt', refId: rid, userId: user.id, expiresOn: l.expiresOn || null });
      const prev = db().prepare('SELECT cost FROM cost_history WHERE ingredient_id = ? AND (supplier_id IS ? OR ? IS NULL) ORDER BY id DESC LIMIT 1').get(ing.id, sup?.id ?? null, sup?.id ?? null);
      db().prepare('INSERT INTO cost_history (ingredient_id, supplier_id, cost, ts) VALUES (?,?,?,?)').run(ing.id, sup?.id ?? null, cost, Date.now());
      if (prev && prev.cost > 0 && (cost - prev.cost) / prev.cost * 100 > s.priceJumpAlert) jumps.push({ name: ing.name, from: prev.cost, to: cost, pct: Math.round((cost - prev.cost) / prev.cost * 100) });
      db().prepare('UPDATE ingredients SET cost = ?, supplier_id = COALESCE(supplier_id, ?) WHERE id = ?').run(cost, sup?.id ?? null, ing.id);
      touched.add(ing.id);
      total += qty * cost; vatTotal += qty * cost * ing.vat / 100;
    }
    db().prepare('UPDATE receipts SET total = ?, vat_total = ? WHERE id = ?').run(r2(total), r2(vatTotal), rid);
    return rid;
  });
  audit(venueId, user.id, 'stock.receipt', 'receipt', id, { supplier: sup?.name, docNo, lines: lines.length });
  for (const j of jumps) alerts.raise(venueId, 'price_jump', `Набавната цена на ${j.name} скокна ${j.pct}%`, j, { dedupe: `jump:${id}:${j.name}` });
  if (jumps.length) checkMargins(venueId, touched, `rcpt:${id}`);
  return { id };
}
/** NOR-04: dishes using these ingredients whose margin fell below the alert threshold */
export function checkMargins(venueId, ingredientIds, key) {
  const s = getSettings(venueId);
  const ids = [...ingredientIds];
  if (!ids.length) return [];
  const items = db().prepare(`SELECT DISTINCT i.id, i.name, i.price, i.vat FROM items i JOIN recipes r ON r.owner_type = 'item' AND r.owner_id = i.id
    WHERE i.venue_id = ? AND i.active = 1 AND r.ingredient_id IN (${ids.map(() => '?').join(',')})`).all(venueId, ...ids);
  const low = items.map((i) => ({ ...i, margin: marginOf(i.price, i.vat, itemCost(i.id)) })).filter((i) => i.margin != null && i.margin < s.marginAlert);
  for (const i of low) alerts.raise(venueId, 'low_margin', `Маржата на ${J(i.name).mk} падна на ${i.margin}%`, { itemId: i.id, margin: i.margin }, { dedupe: `margin:${key}:${i.id}` });
  return low;
}

export function transfer(user, { ingredientId, fromId, toId, qty, note }) {
  const venueId = user.venue_id;
  const ing = ingredient(venueId, ingredientId);
  const from = locId(venueId, fromId), to = locId(venueId, toId);
  const q = Number(qty);
  if (!(q > 0) || from === to) throw new HttpError(400, 'bad_transfer');
  tx(() => {
    move(venueId, ing.id, from, -q, 'transfer', { userId: user.id, note, unitCost: ing.cost });
    move(venueId, ing.id, to, q, 'transfer', { userId: user.id, note, unitCost: ing.cost });
  });
  audit(venueId, user.id, 'stock.transfer', 'ingredient', ing.id, { name: ing.name, qty: q, from, to });
}

/** Produce a semi-product batch: consumes its recipe and adds yield (MAG-10). */
export function produce(user, { ingredientId, batches, locationId }) {
  const venueId = user.venue_id;
  const ing = ingredient(venueId, ingredientId);
  if (!ing.prepared || !ing.yield_qty) throw new HttpError(400, 'not_semi_product');
  const n = Number(batches) || 1, loc = locId(venueId, locationId);
  const lines = recipe('ingredient', ing.id);
  tx(() => {
    for (const l of lines) move(venueId, l.ingredient_id, loc, -gross(l) * n, 'consume', { refType: 'produce', refId: ing.id, userId: user.id, unitCost: ingredientCost({ ...l, id: l.ingredient_id }) });
    move(venueId, ing.id, loc, ing.yield_qty * n, 'produce', { userId: user.id, unitCost: ingredientCost(ing) });
  });
  audit(venueId, user.id, 'stock.produce', 'ingredient', ing.id, { name: ing.name, batches: n });
}

// ---------- stock count (MAG-04) ----------
export function startCount(user, locationId) {
  const venueId = user.venue_id;
  const loc = locId(venueId, locationId);
  const open = db().prepare("SELECT id FROM stock_counts WHERE venue_id = ? AND location_id = ? AND status IN ('open','submitted')").get(venueId, loc);
  if (open) return { id: open.id };
  return tx(() => {
    const r = db().prepare("INSERT INTO stock_counts (venue_id, location_id, status, user_id, created_at) VALUES (?,?, 'open', ?, ?)").run(venueId, loc, user.id, Date.now());
    const id = Number(r.lastInsertRowid);
    const ins = db().prepare('INSERT INTO stock_count_lines (count_id, ingredient_id, expected) VALUES (?,?,?)');
    for (const i of db().prepare('SELECT id FROM ingredients WHERE venue_id = ? AND active = 1').all(venueId)) ins.run(id, i.id, r3(stockAt(i.id, loc)));
    return { id };
  });
}
export function countDetail(venueId, id) {
  const c = db().prepare('SELECT c.*, l.name AS location FROM stock_counts c JOIN stock_locations l ON l.id = c.location_id WHERE c.id = ? AND c.venue_id = ?').get(Number(id), venueId);
  if (!c) throw new HttpError(404, 'count_not_found');
  c.lines = db().prepare('SELECT cl.*, i.name, i.unit, i.cost FROM stock_count_lines cl JOIN ingredients i ON i.id = cl.ingredient_id WHERE cl.count_id = ? ORDER BY i.name').all(c.id)
    .map((l) => ({ ...l, diff: l.counted == null ? null : r3(l.counted - l.expected), value: l.counted == null ? null : r2((l.counted - l.expected) * l.cost) }));
  return c;
}
export function saveCount(user, id, lines, submit) {
  const c = countDetail(user.venue_id, id);
  if (c.status !== 'open') throw new HttpError(409, 'count_closed');
  const up = db().prepare('UPDATE stock_count_lines SET counted = ?, reason = ? WHERE count_id = ? AND ingredient_id = ?');
  for (const l of lines || []) up.run(l.counted === '' || l.counted == null ? null : Number(l.counted), l.reason ? String(l.reason).slice(0, 120) : null, c.id, Number(l.ingredientId));
  if (submit) {
    const after = countDetail(user.venue_id, id);
    const missing = after.lines.filter((l) => l.diff && !l.reason);
    if (missing.length) throw new HttpError(400, 'reason_required', { names: missing.map((l) => l.name) });
    db().prepare("UPDATE stock_counts SET status = 'submitted', submitted_at = ? WHERE id = ?").run(Date.now(), c.id);
  }
  return countDetail(user.venue_id, id);
}
/** Manager approval turns differences into stock corrections (and alerts the owner if large). */
export function approveCount(user, id) {
  const c = countDetail(user.venue_id, id);
  if (c.status !== 'submitted') throw new HttpError(409, 'count_not_submitted');
  const diffs = c.lines.filter((l) => l.diff);
  tx(() => {
    // re-base on the stock right now so sales that happened during the count are not double counted
    for (const l of diffs) move(user.venue_id, l.ingredient_id, c.location_id, l.diff, 'count', { refType: 'count', refId: c.id, userId: user.id, note: l.reason, unitCost: l.cost });
    db().prepare("UPDATE stock_counts SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?").run(user.id, Date.now(), c.id);
  });
  const value = r2(diffs.reduce((s, l) => s + l.value, 0));
  audit(user.venue_id, user.id, 'stock.count_approved', 'count', c.id, { location: c.location, lines: diffs.length, value });
  if (Math.abs(value) >= getSettings(user.venue_id).countVarianceAlert) alerts.raise(user.venue_id, 'count_variance', `Попис ${c.location}: разлика ${value} ден.`, { countId: c.id, value }, { dedupe: `count:${c.id}` });
  return { value };
}

// ---------- waste / write-offs (module 12) ----------
export const WASTE_REASONS = { expired: 'Истечен рок', spilled: 'Истурено', broken: 'Скршено', returned: 'Вратено од гостин', tasting: 'Дегустација', staff: 'Персонал', free: 'Бесплатно за гостин', other: 'Друго' };
export function recordWaste(user, { kind, refId, qty, locationId, reason, note, photo }, approver) {
  const venueId = user.venue_id;
  if (!WASTE_REASONS[reason]) throw new HttpError(400, 'bad_reason');
  const q = Number(qty);
  if (!(q > 0)) throw new HttpError(400, 'bad_qty');
  let value, loc = locationId ? locId(venueId, locationId) : null;
  if (kind === 'ingredient') { const ing = ingredient(venueId, refId); value = q * ingredientCost(ing); if (!loc) throw new HttpError(400, 'bad_location'); }
  else if (kind === 'item') {
    const it = db().prepare('SELECT i.*, s.location_id FROM items i JOIN stations s ON s.id = i.station_id WHERE i.id = ? AND i.venue_id = ?').get(Number(refId), venueId);
    if (!it) throw new HttpError(404, 'not_found');
    value = q * (itemCost(it.id) ?? 0); loc ||= it.location_id;
  } else throw new HttpError(400, 'bad_kind');
  const s = getSettings(venueId);
  const isManager = ['owner', 'manager'].includes(user.role);
  const needsApproval = !isManager && !approver && (reason === 'free' || value > s.wasteApprovalValue);
  const r = db().prepare('INSERT INTO waste (venue_id, kind, ref_id, qty, location_id, reason, note, photo, value, user_id, status, approved_by, ts, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(venueId, kind, Number(refId), q, loc, reason, note ? String(note).slice(0, 200) : null, photo || null, r2(value), user.id,
      needsApproval ? 'pending' : 'approved', needsApproval ? null : (approver?.id ?? user.id), Date.now(), needsApproval ? null : Date.now());
  const id = Number(r.lastInsertRowid);
  audit(venueId, user.id, 'waste.create', 'waste', id, { kind, refId, qty: q, reason, value: r2(value), approvedBy: approver?.name });
  if (needsApproval) emit(venueId, 'waste', { id, pending: true }, (c) => c.kind === 'staff' && ['owner', 'manager'].includes(c.role));
  else applyWaste(venueId, id, user.id);
  return { id, status: needsApproval ? 'pending' : 'approved', value: r2(value) };
}
export function decideWaste(user, id, approve) {
  const w = db().prepare("SELECT * FROM waste WHERE id = ? AND venue_id = ? AND status = 'pending'").get(Number(id), user.venue_id);
  if (!w) throw new HttpError(404, 'not_found');
  db().prepare('UPDATE waste SET status = ?, approved_by = ?, decided_at = ? WHERE id = ?').run(approve ? 'approved' : 'rejected', user.id, Date.now(), w.id);
  audit(user.venue_id, user.id, approve ? 'waste.approved' : 'waste.rejected', 'waste', w.id, { value: w.value, reason: w.reason });
  if (approve) applyWaste(user.venue_id, w.id, user.id);
}
function applyWaste(venueId, id, userId) {
  const w = db().prepare('SELECT * FROM waste WHERE id = ?').get(id);
  tx(() => {
    if (w.kind === 'ingredient') move(venueId, w.ref_id, w.location_id, -w.qty, 'waste', { refType: 'waste', refId: id, userId, note: w.reason });
    else for (const r of recipe('item', w.ref_id)) move(venueId, r.ingredient_id, w.location_id, -gross(r) * w.qty, 'waste', { refType: 'waste', refId: id, userId, note: w.reason });
  });
}
export function wasteList(venueId, { from, to, status }) {
  return db().prepare(`SELECT w.*, u.name AS user_name, a.name AS approver_name,
      CASE w.kind WHEN 'ingredient' THEN (SELECT name FROM ingredients WHERE id = w.ref_id) ELSE (SELECT json_extract(name, '$.mk') FROM items WHERE id = w.ref_id) END AS ref_name,
      CASE w.kind WHEN 'ingredient' THEN (SELECT unit FROM ingredients WHERE id = w.ref_id) ELSE 'pc' END AS unit
    FROM waste w LEFT JOIN users u ON u.id = w.user_id LEFT JOIN users a ON a.id = w.approved_by
    WHERE w.venue_id = ? AND w.ts >= ? AND w.ts < ? ${status ? 'AND w.status = ?' : ''} ORDER BY w.id DESC LIMIT 500`)
    .all(...[venueId, from, to, ...(status ? [status] : [])]);
}

// ---------- expected vs actual consumption (MAG-06) ----------
export function consumption(venueId, from, to) {
  const rows = db().prepare(`SELECT ingredient_id, kind, SUM(qty) AS qty, SUM(qty * COALESCE(unit_cost,0)) AS value FROM stock_moves
    WHERE venue_id = ? AND ts >= ? AND ts < ? GROUP BY ingredient_id, kind`).all(venueId, from, to);
  return db().prepare('SELECT id, name, unit, cost FROM ingredients WHERE venue_id = ? AND active = 1 ORDER BY name').all(venueId).map((i) => {
    const k = (kind) => rows.filter((r) => r.ingredient_id === i.id && (Array.isArray(kind) ? kind.includes(r.kind) : r.kind === kind)).reduce((s, r) => s + r.qty, 0);
    const expected = -k(['sale', 'void_return', 'consume']); // by recipe
    const waste = -k('waste');
    const variance = k('count');                              // negative = more missing than the system expected
    const received = k('receipt');
    return { id: i.id, name: i.name, unit: i.unit, received: r3(received), expected: r3(expected), waste: r3(waste), variance: r3(variance),
      actual: r3(expected + waste - variance), varianceValue: r2(variance * i.cost) };
  }).filter((r) => r.received || r.expected || r.waste || r.variance);
}

// ---------- alarms: minimum stock + expiry (MAG-08) ----------
export function stockAlarms(venueId) {
  const low = stockLevels(venueId).filter((i) => i.low && i.minStock > 0);
  const soon = db().prepare(`SELECT m.ingredient_id, i.name, m.expires_on, SUM(m.qty) AS qty FROM stock_moves m JOIN ingredients i ON i.id = m.ingredient_id
    WHERE m.venue_id = ? AND m.kind = 'receipt' AND m.expires_on IS NOT NULL AND m.expires_on <= date('now', '+3 day') AND m.ts > ?
    GROUP BY m.ingredient_id, m.expires_on ORDER BY m.expires_on`).all(venueId, Date.now() - 60 * 86400_000);
  const levels = new Map(stockLevels(venueId).map((x) => [x.id, x.total]));
  return { low, expiring: soon.filter((e) => levels.get(e.ingredient_id) > 0) };
}
// ---------- supplier order suggestion (DOB-01..04) ----------
// Three ways to let reservations change the order (REZ → DOB-03); the owner picks one in settings.
export const FORECAST_MODES = {
  events: 'Само настани и големи групи се додаваат врз просекот',
  extra: 'Резервациите над вообичаените се додаваат врз просекот',
  max: 'Поголемото од: просекот или резервираните гости',
};
/** Reserved guests in the next `days` days (confirmed only) and the usual reserved guests for a window that long. */
function reserved(venueId, days, minGuests) {
  const now = Date.now();
  const q = db().prepare(`SELECT COALESCE(SUM(guests),0) AS all_g, COALESCE(SUM(CASE WHEN event_name IS NOT NULL OR guests >= ? THEN guests ELSE 0 END),0) AS big
    FROM reservations WHERE venue_id = ? AND status IN (SELECT value FROM json_each(?)) AND starts_at >= ? AND starts_at < ?`);
  const next = q.get(minGuests, venueId, '["confirmed"]', now, now + days * 86400_000);
  const past = q.get(minGuests, venueId, '["seated","done"]', now - 28 * 86400_000, now);
  return { all: next.all_g, big: next.big, usual: (past.all_g / 28) * days };
}

export function orderSuggestions(venueId, mode) {
  const s = getSettings(venueId);
  mode = FORECAST_MODES[mode] ? mode : s.forecastMode;
  const since = Date.now() - 28 * 86400_000;
  const use = new Map(db().prepare(`SELECT ingredient_id, -SUM(qty) AS q FROM stock_moves WHERE venue_id = ? AND ts > ? AND kind IN ('sale','void_return','waste','consume') GROUP BY ingredient_id`)
    .all(venueId, since).map((r) => [r.ingredient_id, Math.max(0, r.q)]));
  // consumption per served guest, used to translate reserved guests into ingredients
  const served = db().prepare("SELECT COALESCE(SUM(COALESCE(guests,2)),0) AS g FROM table_sessions WHERE venue_id = ? AND status = 'closed' AND channel = 'dine' AND closed_at > ?").get(venueId, since).g;
  const levels = stockLevels(venueId);
  const sups = db().prepare('SELECT * FROM suppliers WHERE venue_id = ? AND active = 1').all(venueId);
  return sups.map((sup) => {
    const days = (sup.lead_days || 1) + s.coverDays;
    const res = reserved(venueId, days, s.eventMinGuests);
    const lines = levels.filter((i) => i.supplierId === sup.id && !i.prepared).map((i) => {
      const daily = (use.get(i.id) || 0) / 28;
      const perGuest = served ? (use.get(i.id) || 0) / served : 0;
      const usual = daily * days;
      const demand = mode === 'max' ? Math.max(usual, perGuest * res.all)
        : usual + perGuest * (mode === 'extra' ? Math.max(0, res.all - res.usual) : res.big);
      const extra = demand - usual;
      // order when already at the minimum, or when the reserved guests will push it below
      if (!(i.total <= i.minStock || (extra > 0 && i.total - demand < i.minStock))) return null;
      // DOB-03: demand over delivery + cover days, plus safety, minus stock; never below the minimum level
      const need = Math.max(demand * (1 + s.safetyPct / 100) - i.total, i.minStock + extra - i.total);
      const packs = i.packSize ? Math.max(1, Math.ceil(need / i.packSize)) : null;
      const qty = packs ? packs * i.packSize : i.unit === 'pc' ? Math.ceil(need) : Math.ceil(need * 10) / 10;
      return { ingredientId: i.id, name: i.name, unit: i.unit, stock: i.total, minStock: i.minStock, daily: r2(daily), extra: r3(extra), qty: r3(qty), packs, packName: i.packName };
    }).filter((l) => l && l.qty > 0);
    return { supplier: { id: sup.id, name: sup.name, phone: sup.phone, email: sup.email, leadDays: sup.lead_days, cutoff: sup.order_cutoff }, mode, days, reservedGuests: res.all, eventGuests: res.big, lines };
  }).filter((x) => x.lines.length);
}
export function supplierMessage(venueName, s) {
  const fmtQty = (l) => (l.packs ? `${l.packs} ${l.packName || 'пакувања'}` : `${String(l.qty).replace('.', ',')} ${l.unit === 'pc' ? 'ком' : l.unit}`);
  const day = s.supplier.leadDays > 1 ? `за ${s.supplier.leadDays} дена` : 'за утре';
  return `Добар ден, ве молиме за нарачка ${day}:\n${s.lines.map((l) => `- ${l.name}: ${fmtQty(l)}`).join('\n')}\n${s.supplier.cutoff ? `Рок: ${s.supplier.cutoff}.\n` : ''}Благодарам,\n${venueName}`;
}

// HTTP routes for Phase 2/3 modules. Registered from server.js.
import { getDb, audit, J, getSettings, saveSettings, DEFAULT_SETTINGS } from './db.js';
import * as auth from './auth.js';
import * as core from './core.js';
import { HttpError } from './core.js';
import * as inv from './inventory.js';
import * as pay from './payments.js';
import * as res from './reservations.js';
import * as del from './delivery.js';
import * as staff from './staff.js';
import * as rep from './reports.js';
import * as alerts from './alerts.js';
import * as pricing from './pricing.js';
import { fiscalMode } from './fiscal.js';
import { local, at, addDays, mondayOf } from './time.js';

const db = () => getDb();
const int = (v) => { const n = Number(v); if (!Number.isInteger(n)) throw new HttpError(400, 'bad_id'); return n; };
const need = (user, ...perms) => { if (!perms.some((p) => auth.can(user, p))) throw new HttpError(403, 'forbidden'); };
const range = (url, defDays = 30) => {
  const to = Number(url.searchParams.get('to')) || Date.now();
  const from = Number(url.searchParams.get('from')) || to - defDays * 86400_000;
  return { from, to };
};

export function register(route, { findApprover, guestCtx, baseUrl }) {
  // ================= settings =================
  route('GET', '/api/settings', ({ user }) => {
    need(user, 'venue', 'shifts', 'stock', 'delivery');
    const s = getSettings(user.venue_id);
    if (!auth.can(user, 'venue')) s.channels = s.channels.map((c) => ({ ...c, secret: c.secret ? '••••' : '' }));
    return { ...s, fiscalMode: fiscalMode(), onlinePayments: pay.onlineEnabled() };
  });
  route('PUT', '/api/settings', ({ user, body }) => {
    need(user, 'venue');
    const allowed = Object.keys(DEFAULT_SETTINGS);
    const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
    if (patch.channels) patch.channels = patch.channels.map((c) => ({ code: String(c.code).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16), name: String(c.name).slice(0, 30), commission: Number(c.commission) || 0, secret: String(c.secret || '').slice(0, 80) })).filter((c) => c.code);
    const s = saveSettings(user.venue_id, patch);
    audit(user.venue_id, user.id, 'settings.update', 'venue', user.venue_id, { keys: Object.keys(patch) });
    return s;
  });

  // ================= alerts + outbox =================
  route('GET', '/api/alerts', ({ user, url }) => { need(user, 'reports', 'approve'); return alerts.list(user.venue_id, { unseenOnly: url.searchParams.get('unseen') === '1' }); });
  route('POST', '/api/alerts/seen', ({ user, body }) => { need(user, 'reports', 'approve'); alerts.markSeen(user.venue_id, user.id, (body.ids || []).map(int)); return { ok: true }; });
  route('GET', '/api/outbox', ({ user, url }) => {
    need(user, 'outbox');
    const status = url.searchParams.get('status') || 'draft';
    return db().prepare('SELECT * FROM outbox WHERE venue_id = ? AND status = ? ORDER BY id DESC LIMIT 100').all(user.venue_id, status).map((m) => ({ ...m, links: alerts.sendLinks(m) }));
  });
  route('PUT', '/api/outbox/:id', ({ user, params, body }) => {
    need(user, 'outbox');
    const m = db().prepare('SELECT * FROM outbox WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
    if (!m) throw new HttpError(404, 'not_found');
    const status = ['draft', 'sent', 'cancelled'].includes(body.status) ? body.status : m.status;
    db().prepare('UPDATE outbox SET body = ?, to_phone = ?, to_email = ?, status = ?, channel = ?, sent_by = ?, sent_at = ? WHERE id = ?')
      .run(String(body.body ?? m.body).slice(0, 2000), body.toPhone ?? m.to_phone, body.toEmail ?? m.to_email, status, body.channel ?? m.channel,
        status === 'sent' ? user.id : m.sent_by, status === 'sent' ? Date.now() : m.sent_at, m.id);
    if (status === 'sent') audit(user.venue_id, user.id, 'message.sent', 'outbox', m.id, { kind: m.kind, to: m.to_name, channel: body.channel });
    const out = db().prepare('SELECT * FROM outbox WHERE id = ?').get(m.id);
    return { ...out, links: alerts.sendLinks(out) };
  });

  // ================= warehouse (10) =================
  route('GET', '/api/stock', ({ user }) => {
    need(user, 'stock', 'stock.count');
    inv.ensureLocations(user.venue_id);
    const levels = inv.stockLevels(user.venue_id);
    return { locations: inv.locations(user.venue_id), levels, alarms: inv.stockAlarms(user.venue_id),
      suppliers: db().prepare('SELECT * FROM suppliers WHERE venue_id = ? AND active = 1 ORDER BY name').all(user.venue_id) };
  });
  route('POST', '/api/ingredients', ({ user, body }) => { need(user, 'stock'); return { id: saveIngredient(user, body) }; });
  route('PUT', '/api/ingredients/:id', ({ user, params, body }) => { need(user, 'stock'); saveIngredient(user, body, int(params.id)); return { ok: true }; });
  route('GET', '/api/ingredients/:id/history', ({ user, params }) => {
    need(user, 'stock');
    inv.ingredient(user.venue_id, params.id);
    return {
      costs: db().prepare('SELECT h.*, s.name AS supplier FROM cost_history h LEFT JOIN suppliers s ON s.id = h.supplier_id WHERE h.ingredient_id = ? ORDER BY h.ts DESC LIMIT 50').all(int(params.id)),
      moves: db().prepare('SELECT m.*, l.name AS location, u.name AS user_name FROM stock_moves m JOIN stock_locations l ON l.id = m.location_id LEFT JOIN users u ON u.id = m.user_id WHERE m.ingredient_id = ? ORDER BY m.id DESC LIMIT 100').all(int(params.id)),
    };
  });
  route('POST', '/api/suppliers', ({ user, body }) => { need(user, 'suppliers'); return { id: saveSupplier(user, body) }; });
  route('PUT', '/api/suppliers/:id', ({ user, params, body }) => { need(user, 'suppliers'); saveSupplier(user, body, int(params.id)); return { ok: true }; });
  route('POST', '/api/stock/receipts', ({ user, body }) => { need(user, 'stock'); return inv.receive(user, body); });
  route('GET', '/api/stock/receipts', ({ user, url }) => {
    need(user, 'stock');
    const { from, to } = range(url, 60);
    return db().prepare(`SELECT r.*, s.name AS supplier, l.name AS location, u.name AS user_name FROM receipts r LEFT JOIN suppliers s ON s.id = r.supplier_id
      JOIN stock_locations l ON l.id = r.location_id LEFT JOIN users u ON u.id = r.user_id WHERE r.venue_id = ? AND r.ts >= ? AND r.ts < ? ORDER BY r.id DESC`).all(user.venue_id, from, to);
  });
  route('POST', '/api/stock/transfer', ({ user, body }) => { need(user, 'stock'); inv.transfer(user, body); return { ok: true }; });
  route('POST', '/api/stock/produce', ({ user, body }) => { need(user, 'stock'); inv.produce(user, body); return { ok: true }; });
  route('POST', '/api/stock/counts', ({ user, body }) => { need(user, 'stock.count'); inv.ensureLocations(user.venue_id); return inv.startCount(user, body.locationId); });
  route('GET', '/api/stock/counts', ({ user }) => {
    need(user, 'stock.count');
    return db().prepare(`SELECT c.*, l.name AS location, u.name AS user_name FROM stock_counts c JOIN stock_locations l ON l.id = c.location_id LEFT JOIN users u ON u.id = c.user_id
      WHERE c.venue_id = ? ORDER BY c.id DESC LIMIT 30`).all(user.venue_id);
  });
  route('GET', '/api/stock/counts/:id', ({ user, params }) => {
    need(user, 'stock.count');
    const c = inv.countDetail(user.venue_id, params.id);
    if (!auth.can(user, 'stock')) for (const l of c.lines) { delete l.cost; delete l.value; if (c.status === 'open') { delete l.expected; delete l.diff; } } // blind count for bar/kitchen
    return c;
  });
  route('PUT', '/api/stock/counts/:id', ({ user, params, body }) => { need(user, 'stock.count'); inv.saveCount(user, int(params.id), body.lines, !!body.submit); return { ok: true }; });
  route('POST', '/api/stock/counts/:id/approve', ({ user, params }) => { need(user, 'approve'); return inv.approveCount(user, int(params.id)); });
  route('GET', '/api/stock/consumption', ({ user, url }) => { need(user, 'stock'); const { from, to } = range(url, 7); return inv.consumption(user.venue_id, from, to); });

  // ================= normatives / costing (11) — owner only =================
  route('GET', '/api/costing', ({ user }) => { need(user, 'costs'); return { items: inv.costing(user.venue_id), settings: getSettings(user.venue_id) }; });
  route('GET', '/api/recipes/:type/:id', ({ user, params }) => {
    need(user, 'costs', 'stock');
    const lines = inv.recipe(params.type, int(params.id));
    return { lines: lines.map((l) => ({ ingredientId: l.ingredient_id, name: l.name, unit: l.unit, qty: l.qty, lossPct: l.loss_pct, ...(auth.can(user, 'costs') ? { cost: inv.ingredientCost({ ...l, id: l.ingredient_id }) } : {}) })),
      cost: auth.can(user, 'costs') && params.type === 'item' ? inv.itemCost(int(params.id)) : undefined };
  });
  route('PUT', '/api/recipes/:type/:id', ({ user, params, body }) => { need(user, 'costs', 'stock'); return { cost: inv.setRecipe(user, params.type, int(params.id), body.lines) }; });

  // ================= waste (12) =================
  route('POST', '/api/waste', async ({ user, body }) => {
    need(user, 'waste', 'waste.request');
    const approver = body.approverPin ? await findApprover(user.venue_id, body.approverPin, user.id) : null;
    if (body.approverPin && !approver) throw new HttpError(403, 'approval_required');
    return inv.recordWaste(user, body, approver);
  });
  route('GET', '/api/waste', ({ user, url }) => {
    need(user, 'waste', 'approve');
    const { from, to } = range(url, 30);
    const list = inv.wasteList(user.venue_id, { from, to, status: url.searchParams.get('status') });
    const byReason = {}, byUser = {};
    for (const w of list.filter((x) => x.status === 'approved')) { byReason[w.reason] = (byReason[w.reason] || 0) + w.value; byUser[w.user_name] = (byUser[w.user_name] || 0) + w.value; }
    const revenue = db().prepare("SELECT COALESCE(SUM(amount),0) AS r FROM payments WHERE venue_id = ? AND status IN ('paid','refunded') AND paid_at >= ? AND paid_at < ?").get(user.venue_id, from, to).r;
    const total = Object.values(byReason).reduce((a, b) => a + b, 0);
    return { list, byReason, byUser, total, pctOfRevenue: revenue ? Math.round(total / revenue * 1000) / 10 : null, reasons: inv.WASTE_REASONS };
  });
  route('POST', '/api/waste/:id/decide', ({ user, params, body }) => { need(user, 'approve'); inv.decideWaste(user, int(params.id), !!body.approve); return { ok: true }; });

  // ================= supplier orders (14) =================
  route('GET', '/api/supplier-orders', ({ user, url }) => {
    need(user, 'suppliers');
    const v = db().prepare('SELECT name FROM venues WHERE id = ?').get(user.venue_id).name;
    return inv.orderSuggestions(user.venue_id, url.searchParams.get('mode')).map((s) => ({ ...s, message: inv.supplierMessage(v, s) }));
  });
  route('GET', '/api/supplier-orders/modes', ({ user }) => { need(user, 'suppliers'); return { modes: inv.FORECAST_MODES, current: getSettings(user.venue_id).forecastMode }; });
  route('POST', '/api/supplier-orders/draft', ({ user, body }) => {
    need(user, 'suppliers');
    const sup = db().prepare('SELECT * FROM suppliers WHERE id = ? AND venue_id = ?').get(int(body.supplierId), user.venue_id);
    if (!sup) throw new HttpError(404, 'not_found');
    const id = alerts.draft(user.venue_id, { kind: 'supplier_order', toName: sup.name, toPhone: sup.phone, toEmail: sup.email, subject: 'Нарачка', body: String(body.message || '').slice(0, 2000), refType: 'supplier', refId: sup.id });
    audit(user.venue_id, user.id, 'supplier.order_drafted', 'supplier', sup.id);
    const m = db().prepare('SELECT * FROM outbox WHERE id = ?').get(id);
    return { ...m, links: alerts.sendLinks(m) };
  });

  // ================= reservations (9) =================
  route('GET', '/api/reservations', ({ user, url }) => {
    need(user, 'reservations', 'reservations.view');
    const { from, to } = range(url, 0);
    const list = res.list(user.venue_id, Number(url.searchParams.get('from')) || at(local().date), Number(url.searchParams.get('to')) || at(addDays(local().date, 14)));
    if (!auth.can(user, 'reservations')) for (const r of list) { r.phone = null; r.email = null; } // waiters see who and where, not contacts
    return { list, templates: res.templates(user.venue_id), from, to };
  });
  route('POST', '/api/reservations', ({ user, body }) => { need(user, 'reservations'); return res.create(user.venue_id, user, body); });
  route('PUT', '/api/reservations/:id', ({ user, params, body }) => { need(user, 'reservations'); res.update(user.venue_id, user, int(params.id), body); return { ok: true }; });
  route('POST', '/api/reservations/:id/seat', ({ user, params }) => { need(user, 'reservations', 'order'); res.seat(user.venue_id, user, int(params.id)); return { ok: true }; });
  route('POST', '/api/reservations/conflicts', ({ user, body }) => { need(user, 'reservations'); return res.conflicts(user.venue_id, (body.tableIds || []).map(int), Number(body.startsAt), Number(body.endsAt), Number(body.exceptId) || 0); });
  route('POST', '/api/layout-templates', ({ user, body }) => { need(user, 'reservations'); return { id: res.saveTemplate(user.venue_id, body.name, body.tableIds || []) }; });
  // public web form (REZ-05): creates a *request*; staff confirm and assign tables
  const webLimit = new Map();
  route('POST', '/api/public/reservations', ({ req, body }) => {
    const ip = auth.clientIp(req);
    const now = Date.now();
    const hits = (webLimit.get(ip) || []).filter((t) => now - t < 3600_000);
    if (hits.length >= 5) throw new HttpError(429, 'too_many');
    if (body.website) return { ok: true }; // honeypot
    if (!body.consent) throw new HttpError(400, 'consent_required');
    webLimit.set(ip, [...hits, now]);
    const venueId = db().prepare('SELECT id FROM venues ORDER BY id LIMIT 1').get().id;
    res.create(venueId, null, body, 'web');
    return { ok: true };
  }, { public: true });

  // ================= payments (8) =================
  route('GET', '/api/sessions/:id/bill', ({ user, params }) => {
    need(user, 'pay', 'close');
    const s = db().prepare('SELECT id FROM table_sessions WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
    if (!s) throw new HttpError(404, 'not_found');
    return { ...pay.bill(s.id), fiscalMode: fiscalMode() };
  });
  route('POST', '/api/sessions/:id/pay', async ({ user, params, body }) => {
    need(user, 'pay', 'close');
    const s = db().prepare('SELECT * FROM table_sessions WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
    if (!s) throw new HttpError(404, 'not_found');
    if (user.role === 'waiter' && s.waiter_id && s.waiter_id !== user.id) throw new HttpError(403, 'not_your_table');
    return pay.pay(user, s.id, { method: body.method, amount: body.amount, lines: body.lines || [], tip: body.tip, label: body.label, fiscalConfirmed: !!body.fiscalConfirmed });
  });
  route('POST', '/api/payments/:id/fiscal', ({ user, params, body }) => { need(user, 'pay', 'close'); return pay.retryFiscal(user, int(params.id), !!body.fiscalConfirmed); });
  route('POST', '/api/payments/:id/refund', async ({ user, params, body }) => {
    need(user, 'pay', 'refund');
    const approver = auth.can(user, 'refund') ? null : await findApprover(user.venue_id, body.approverPin, user.id);
    if (!auth.can(user, 'refund') && !approver) throw new HttpError(403, 'approval_required');
    return pay.refund(user, int(params.id), body.reason, approver, !!body.fiscalConfirmed);
  });
  route('POST', '/api/sessions/:id/close-empty', ({ user, params }) => { need(user, 'close'); return pay.closeEmpty(user, int(params.id)); });
  // guest: see bill + pay online (PAY-01)
  route('GET', '/api/t/:token/bill', ({ params }) => {
    const { session } = guestCtx(params.token);
    if (!session) throw new HttpError(423, 'table_closed');
    const b = pay.bill(session.id);
    return { total: b.total, paid: b.paid, remaining: b.remaining, online: pay.onlineEnabled(),
      lines: b.lines.map((l) => ({ id: l.id, itemId: l.itemId, name: l.name, qty: l.qty, openQty: l.openQty, unitPrice: l.unitPrice, listPrice: l.listPrice, rule: l.rule })) };
  }, { public: true });
  route('POST', '/api/t/:token/pay', async ({ req, params, body }) => {
    const { table, session } = guestCtx(params.token);
    if (!session) throw new HttpError(423, 'table_closed');
    return pay.startOnline(table.venue_id, session.id, { amount: body.amount, lines: body.lines || [], tip: body.tip }, baseUrl(req));
  }, { public: true });
  route('POST', '/api/pay/:id/demo', async ({ params, body }) => pay.confirmOnline(int(params.id), String(body.k || ''), body.ok !== false), { public: true });

  // ================= delivery (7) =================
  route('GET', '/api/delivery', ({ user }) => { need(user, 'delivery'); return { open: del.open(user.venue_id), channels: getSettings(user.venue_id).channels.map((c) => ({ code: c.code, name: c.name })) }; });
  route('POST', '/api/delivery/manual', ({ user, body }) => { need(user, 'delivery'); return del.ingest(user.venue_id, user, String(body.channel), body); });
  route('POST', '/api/delivery/:id/handover', ({ user, params, body }) => { need(user, 'delivery'); return del.handover(user, int(params.id), !!body.fiscalConfirmed); });
  route('GET', '/api/channel-prices', ({ user }) => { need(user, 'menu.price'); return del.channelPrices(user.venue_id); });
  route('PUT', '/api/channel-prices', ({ user, body }) => {
    need(user, 'menu.price');
    if (!db().prepare('SELECT 1 FROM items WHERE id = ? AND venue_id = ?').get(int(body.itemId), user.venue_id)) throw new HttpError(404, 'not_found');
    del.setChannelPrice(user.venue_id, int(body.itemId), String(body.channel), body.price);
    audit(user.venue_id, user.id, 'item.channel_price', 'item', int(body.itemId), { channel: body.channel, price: body.price });
    return { ok: true };
  });
  // platform bridge (webhook) — authenticated by the channel secret
  route('POST', '/api/hooks/delivery/:code', ({ req, params, body }) => {
    const venueId = db().prepare('SELECT id FROM venues ORDER BY id LIMIT 1').get().id;
    if (!del.checkSecret(venueId, params.code, req.headers['x-sala-secret'])) throw new HttpError(401, 'bad_secret');
    return del.ingest(venueId, null, params.code, body);
  }, { public: true });
  route('GET', '/api/hooks/delivery/:code/menu', ({ req, params }) => {
    const venueId = db().prepare('SELECT id FROM venues ORDER BY id LIMIT 1').get().id;
    if (!del.checkSecret(venueId, params.code, req.headers['x-sala-secret'])) throw new HttpError(401, 'bad_secret');
    return del.menuFeed(venueId, params.code);
  }, { public: true });

  // ================= price rules / happy hour (18) =================
  route('GET', '/api/price-rules', ({ user }) => { need(user, 'pricing', 'menu.price'); return { rules: pricing.rules(user.venue_id), active: pricing.activeRules(user.venue_id).map((r) => r.id) }; });
  route('POST', '/api/price-rules', ({ user, body }) => { need(user, 'pricing'); const id = pricing.saveRule(user.venue_id, body); audit(user.venue_id, user.id, 'price_rule.create', 'price_rule', id, body); core.emit(user.venue_id, 'menu', {}); return { id }; });
  route('PUT', '/api/price-rules/:id', ({ user, params, body }) => { need(user, 'pricing'); pricing.saveRule(user.venue_id, body, int(params.id)); audit(user.venue_id, user.id, 'price_rule.update', 'price_rule', int(params.id), body); core.emit(user.venue_id, 'menu', {}); return { ok: true }; });
  route('GET', '/api/prices/now', ({ user, url }) => {
    const price = pricing.makePricer(user.venue_id, { channel: url.searchParams.get('channel') || 'dine', zone: url.searchParams.get('zone') || null });
    return Object.fromEntries(db().prepare('SELECT id, price, category_id FROM items WHERE venue_id = ? AND active = 1').all(user.venue_id).map((i) => [i.id, price(i)]));
  });

  // ================= shifts (15) =================
  route('GET', '/api/shifts', ({ user, url }) => {
    const monday = mondayOf(url.searchParams.get('week') || local().date);
    const isMgr = auth.can(user, 'shifts');
    staff.ensureTemplates(user.venue_id);
    const shifts = staff.week(user.venue_id, monday).filter((s) => isMgr || s.status === 'published');
    return {
      monday, shifts, templates: staff.templates(user.venue_id), roles: staff.SHIFT_ROLES,
      ...(isMgr ? { needs: staff.needs(user.venue_id), people: staff.staffProfiles(user.venue_id).map((p) => (auth.can(user, 'costs') ? p : { ...p, hourly_rate: undefined })),
        validation: staff.validate(user.venue_id, monday), absences: staff.absences(user.venue_id, monday, addDays(monday, 6)), swaps: staff.swaps(user.venue_id),
        suggestions: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ date: addDays(monday, d), byShift: staff.suggestStaff(user.venue_id, addDays(monday, d)) })) } : {}),
    };
  });
  route('POST', '/api/shifts/generate', ({ user, body }) => { need(user, 'shifts'); return staff.generate(user, body.week); });
  route('POST', '/api/shifts/publish', ({ user, body }) => { need(user, 'shifts'); return staff.publish(user, body.week); });
  route('POST', '/api/shifts', ({ user, body }) => { need(user, 'shifts'); return { id: staff.saveShift(user, body) }; });
  route('PUT', '/api/shifts/:id', ({ user, params, body }) => { need(user, 'shifts'); staff.saveShift(user, body, int(params.id)); return { ok: true }; });
  route('DELETE', '/api/shifts/:id', ({ user, params }) => { need(user, 'shifts'); staff.deleteShift(user, int(params.id)); return { ok: true }; });
  route('POST', '/api/shift-templates', ({ user, body }) => {
    need(user, 'shifts');
    if (!/^\d\d:\d\d$/.test(body.start) || !/^\d\d:\d\d$/.test(body.end)) throw new HttpError(400, 'bad_time');
    if (body.id) db().prepare('UPDATE shift_templates SET name = ?, start_time = ?, end_time = ?, active = ? WHERE id = ? AND venue_id = ?').run(String(body.name).slice(0, 30), body.start, body.end, body.active === false ? 0 : 1, int(body.id), user.venue_id);
    else db().prepare('INSERT INTO shift_templates (venue_id, name, start_time, end_time) VALUES (?,?,?,?)').run(user.venue_id, String(body.name).slice(0, 30), body.start, body.end);
    return { ok: true };
  });
  route('PUT', '/api/staffing-needs', ({ user, body }) => {
    need(user, 'shifts');
    const ins = db().prepare('INSERT INTO staffing_needs (venue_id, weekday, date, template_id, role, count) VALUES (?,?,?,?,?,?)');
    db().exec('BEGIN');
    try {
      if (body.date) db().prepare('DELETE FROM staffing_needs WHERE venue_id = ? AND date = ?').run(user.venue_id, body.date);
      else db().prepare('DELETE FROM staffing_needs WHERE venue_id = ? AND date IS NULL').run(user.venue_id);
      for (const n of body.needs || []) if (Number(n.count) > 0 && staff.SHIFT_ROLES[n.role]) ins.run(user.venue_id, body.date ? null : int(n.weekday), body.date || null, int(n.templateId), n.role, Math.min(30, int(n.count)));
      db().exec('COMMIT');
    } catch (e) { db().exec('ROLLBACK'); throw e; }
    return { ok: true };
  });
  route('PUT', '/api/staff/:id/profile', ({ user, params, body }) => {
    need(user, 'shifts');
    const u = db().prepare('SELECT * FROM users WHERE id = ? AND venue_id = ?').get(int(params.id), user.venue_id);
    if (!u) throw new HttpError(404, 'not_found');
    const skills = (body.skills || []).filter((r) => staff.SHIFT_ROLES[r]);
    db().prepare('UPDATE users SET contract_hours = ?, max_hours = ?, skills = ?, hourly_rate = ? WHERE id = ?')
      .run(Number(body.contractHours) || null, Number(body.maxHours) || null, JSON.stringify(skills), auth.can(user, 'costs') ? (Number(body.hourlyRate) || null) : u.hourly_rate, u.id);
    audit(user.venue_id, user.id, 'user.profile', 'user', u.id, { contract: body.contractHours, max: body.maxHours, skills });
    return { ok: true };
  });
  // self-service (every role)
  route('GET', '/api/me/schedule', ({ user }) => {
    const today = local().date;
    return {
      shifts: staff.myShifts(user, addDays(today, -1), addDays(today, 21)),
      availability: db().prepare('SELECT * FROM availability WHERE user_id = ?').all(user.id),
      absences: db().prepare('SELECT * FROM absences WHERE user_id = ? ORDER BY from_date DESC LIMIT 20').all(user.id),
      swaps: db().prepare(`SELECT r.*, s.date, s.start_ts, s.end_ts, a.name AS from_name, b.name AS to_name FROM swap_requests r JOIN shifts s ON s.id = r.shift_id JOIN users a ON a.id = r.from_user JOIN users b ON b.id = r.to_user
        WHERE (r.from_user = ? OR r.to_user = ?) AND r.status IN ('pending','accepted') ORDER BY r.id DESC`).all(user.id, user.id),
      colleagues: db().prepare("SELECT id, name, role FROM users WHERE venue_id = ? AND active = 1 AND id != ? AND role NOT IN ('owner') ORDER BY name").all(user.venue_id, user.id),
      clock: staff.timesheet(user.venue_id, at(`${today.slice(0, 8)}01`), Date.now() + 1, user.id)[0],
    };
  }, { allowWithout2fa: true });
  route('PUT', '/api/me/availability', ({ user, body }) => { staff.setAvailability(user.id, body.days); return { ok: true }; });
  route('POST', '/api/me/absences', ({ user, body }) => staff.requestAbsence(user, body));
  route('POST', '/api/me/shifts/:id/confirm', ({ user, params }) => { staff.confirmShift(user, int(params.id)); return { ok: true }; });
  route('POST', '/api/me/shifts/:id/swap', ({ user, params, body }) => staff.requestSwap(user, int(params.id), body.toUserId));
  route('POST', '/api/swaps/:id', ({ user, params, body }) => { staff.answerSwap(user, int(params.id), !!body.accept); return { ok: true }; });
  route('POST', '/api/absences/:id/decide', ({ user, params, body }) => { need(user, 'shifts'); staff.decideAbsence(user, int(params.id), !!body.approve); return { ok: true }; });

  // ================= attendance (16) =================
  route('POST', '/api/clock', ({ req, user, body }) => staff.clockByQr(user, body, auth.clientIp(req)));
  route('GET', '/api/attendance', ({ user, url }) => {
    need(user, 'attendance');
    const today = local().date;
    const from = Number(url.searchParams.get('from')) || at(`${today.slice(0, 8)}01`);
    const to = Number(url.searchParams.get('to')) || Date.now() + 1;
    return { now: staff.whoIsIn(user.venue_id), sheet: staff.timesheet(user.venue_id, from, to), from, to, devices: staff.devices(user.venue_id) };
  });
  route('GET', '/api/attendance/:userId/history', ({ user, params, url }) => { need(user, 'attendance'); const { from, to } = range(url, 31); return staff.eventHistory(user.venue_id, params.userId, from, to); });
  route('POST', '/api/attendance/correct', ({ user, body }) => { need(user, 'attendance'); return staff.correct(user, body); });
  route('POST', '/api/devices', ({ user, body }) => { need(user, 'attendance'); return staff.createDevice(user, body.name); });
  route('DELETE', '/api/devices/:id', ({ user, params }) => { need(user, 'attendance'); staff.revokeDevice(user, params.id); return { ok: true }; });
  // kiosk tablet: rotating code + PIN clock (device token, no staff login)
  const kioskDevice = (req) => { const d = staff.deviceByToken(req.headers['x-device']); if (!d) throw new HttpError(401, 'bad_device'); return d; };
  route('GET', '/api/kiosk/code', ({ req }) => {
    const d = kioskDevice(req);
    const v = db().prepare('SELECT name FROM venues WHERE id = ?').get(d.venue_id);
    return { ...staff.kioskCode(d.venue_id), venue: v.name, device: d.name };
  }, { public: true });
  const kioskFails = new Map();
  route('POST', '/api/kiosk/clock', ({ req, body }) => {
    const d = kioskDevice(req);
    const phone = String(body.phone || '').replace(/[^\d+]/g, '');
    const key = `kiosk:${d.id}:${phone}`;
    if (auth.loginLocked(key)) throw new HttpError(429, 'locked');
    const u = db().prepare('SELECT * FROM users WHERE phone = ? AND venue_id = ? AND active = 1').get(phone, d.venue_id);
    if (!u || !auth.validPin(body.pin) || !auth.verifyPin(body.pin, u.pin_hash)) { auth.loginFailed(key); kioskFails.set(key, Date.now()); throw new HttpError(401, 'bad_login'); }
    auth.loginOk(key);
    return staff.clockByKiosk(d.venue_id, u);
  }, { public: true });

  // ================= reports (17) =================
  route('GET', '/api/reports/dashboard', ({ user, url }) => { need(user, 'reports', 'reports.own'); return rep.dashboard(user.venue_id, user, url.searchParams.get('period') || 'today'); });
  route('GET', '/api/reports/export', ({ user, url, res: response }) => {
    need(user, 'reports');
    const type = url.searchParams.get('type');
    const { from, to } = range(url, 31);
    const out = rep.csv(user.venue_id, type, from, to);
    if (out == null) throw new HttpError(400, 'bad_type');
    audit(user.venue_id, user.id, 'report.export', 'report', null, { type, from, to });
    response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="sala-${type}-${local(from).date}_${local(to - 1).date}.csv"` });
    response.end(out);
    return core.STREAM;
  });
  route('POST', '/api/reports/shift-summary', ({ user }) => {
    need(user, 'reports', 'close');
    const id = rep.shiftSummary(user.venue_id, user);
    const m = db().prepare('SELECT * FROM outbox WHERE id = ?').get(id);
    return { ...m, links: alerts.sendLinks(m) };
  });
}

function saveIngredient(user, b, id = null) {
  const unit = ['kg', 'l', 'pc'].includes(b.unit) ? b.unit : 'pc';
  const vals = [String(b.name || '').trim().slice(0, 60), unit, Number(b.packSize) || null, b.packName ? String(b.packName).slice(0, 20) : null,
    b.supplierId ? Number(b.supplierId) : null, Math.max(0, Number(b.minStock) || 0), Number(b.vat ?? 18), b.prepared ? 1 : 0, Number(b.yieldQty) || null];
  if (!vals[0]) throw new HttpError(400, 'name_required');
  if (id) {
    const cur = inv.ingredient(user.venue_id, id);
    db().prepare('UPDATE ingredients SET name=?, unit=?, pack_size=?, pack_name=?, supplier_id=?, min_stock=?, vat=?, prepared=?, yield_qty=?, active=? WHERE id = ?').run(...vals, b.active === false ? 0 : 1, cur.id);
    if (b.cost != null && Number(b.cost) !== cur.cost && auth.can(user, 'stock')) db().prepare('UPDATE ingredients SET cost = ? WHERE id = ?').run(Math.max(0, Number(b.cost)), cur.id);
    audit(user.venue_id, user.id, 'ingredient.update', 'ingredient', cur.id, { name: vals[0] });
    return cur.id;
  }
  const nid = Number(db().prepare('INSERT INTO ingredients (name, unit, pack_size, pack_name, supplier_id, min_stock, vat, prepared, yield_qty, cost, venue_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(...vals, Math.max(0, Number(b.cost) || 0), user.venue_id).lastInsertRowid);
  audit(user.venue_id, user.id, 'ingredient.create', 'ingredient', nid, { name: vals[0] });
  return nid;
}
function saveSupplier(user, b, id = null) {
  const vals = [String(b.name || '').trim().slice(0, 80), b.contact || null, b.phone || null, b.email || null, Math.max(0, Number(b.leadDays) || 1), b.orderCutoff || null, b.note || null];
  if (!vals[0]) throw new HttpError(400, 'name_required');
  if (id) { db().prepare('UPDATE suppliers SET name=?, contact=?, phone=?, email=?, lead_days=?, order_cutoff=?, note=?, active=? WHERE id = ? AND venue_id = ?').run(...vals, b.active === false ? 0 : 1, id, user.venue_id); return id; }
  return Number(db().prepare('INSERT INTO suppliers (name, contact, phone, email, lead_days, order_cutoff, note, venue_id) VALUES (?,?,?,?,?,?,?,?)').run(...vals, user.venue_id).lastInsertRowid);
}

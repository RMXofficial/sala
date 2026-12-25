// Owner reports on the phone (module 17), plus CSV export for the accountant.
import { getDb, J, getSettings } from './db.js';
import { at, addDays, local, dayStart, mondayOf } from './time.js';
import * as alerts from './alerts.js';

const db = () => getDb();
const r1 = (n) => Math.round(n * 10) / 10;

export function periodRange(period, ref = Date.now()) {
  const today = local(ref).date;
  const day = 86400_000;
  switch (period) {
    case 'yesterday': { const d = addDays(today, -1); return { from: at(d), to: at(today), prevFrom: at(addDays(d, -7)), prevTo: at(addDays(today, -7)), label: d }; }
    case 'week': { const m = mondayOf(today); const span = ref - at(m); return { from: at(m), to: ref, prevFrom: at(addDays(m, -7)), prevTo: at(addDays(m, -7)) + span, label: `${m} →` }; }
    case 'month': { const m = `${today.slice(0, 8)}01`; const span = ref - at(m); const pm = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 2, 1)).toISOString().slice(0, 10); return { from: at(m), to: ref, prevFrom: at(pm), prevTo: at(pm) + span, label: today.slice(0, 7) }; }
    default: { const s = dayStart(ref); return { from: s, to: ref, prevFrom: s - 7 * day, prevTo: ref - 7 * day, label: today }; } // today vs same weekday last week
  }
}

function totals(venueId, from, to, waiterId = null) {
  const w = waiterId ? 'AND p.waiter_id = ?' : '';
  const args = [venueId, from, to, ...(waiterId ? [waiterId] : [])];
  const p = db().prepare(`SELECT COALESCE(SUM(p.amount),0) AS revenue, COALESCE(SUM(p.tip),0) AS tips,
      COALESCE(SUM(CASE WHEN p.method='cash' THEN p.amount END),0) AS cash, COALESCE(SUM(CASE WHEN p.method IN ('card','online') THEN p.amount END),0) AS card,
      COALESCE(SUM(CASE WHEN p.method='platform' THEN p.amount END),0) AS platform
    FROM payments p WHERE p.venue_id = ? AND p.status IN ('paid','refunded') AND p.paid_at >= ? AND p.paid_at < ? ${w}`).get(...args);
  const bills = db().prepare(`SELECT COUNT(*) AS n FROM table_sessions s WHERE s.venue_id = ? AND s.status = 'closed' AND s.total > 0 AND s.closed_at >= ? AND s.closed_at < ? ${waiterId ? 'AND s.waiter_id = ?' : ''}`).get(...args).n;
  return { ...p, bills, avg: bills ? Math.round(p.revenue / bills) : 0 };
}

/** IZV-01..03, IZV-07: one call for the phone dashboard; what you see depends on your role. */
export function dashboard(venueId, user, period = 'today') {
  const { from, to, prevFrom, prevTo, label } = periodRange(period);
  const owner = user.role === 'owner';
  const waiterOnly = !['owner', 'manager'].includes(user.role) ? user.id : null;
  const cur = totals(venueId, from, to, waiterOnly), prev = totals(venueId, prevFrom, prevTo, waiterOnly);
  const out = { period, label, from, to, current: cur, previous: prev, change: prev.revenue ? r1((cur.revenue - prev.revenue) / prev.revenue * 100) : null };
  if (waiterOnly) return out;

  const lines = db().prepare(`SELECT l.item_id, l.name, l.qty, l.unit_price, l.unit_cost, l.vat, l.rule_id, l.status, o.created_at, o.source, s.channel, s.waiter_id, u.name AS waiter
    FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN table_sessions s ON s.id = o.session_id LEFT JOIN users u ON u.id = s.waiter_id
    WHERE o.venue_id = ? AND o.created_at >= ? AND o.created_at < ?`).all(venueId, from, to);
  const sold = lines.filter((l) => l.status !== 'void');
  const group = (keyFn) => {
    const m = new Map();
    for (const l of sold) {
      const k = keyFn(l);
      const g = m.get(k) || { key: k, qty: 0, revenue: 0, net: 0, cost: 0, costed: true };
      g.qty += l.qty; g.revenue += l.qty * l.unit_price; g.net += l.qty * l.unit_price / (1 + l.vat / 100);
      if (l.unit_cost == null) g.costed = false; else g.cost += l.qty * l.unit_cost;
      m.set(k, g);
    }
    return [...m.values()];
  };
  const items = group((l) => l.name).map((g) => ({ name: g.key, qty: g.qty, revenue: g.revenue, ...(owner && g.costed ? { cost: Math.round(g.cost), margin: g.net ? r1((g.net - g.cost) / g.net * 100) : null } : {}) }))
    .sort((a, b) => b.revenue - a.revenue);
  const channelName = (l) => (l.channel !== 'dine' ? l.channel : l.source === 'guest' ? 'qr' : 'waiter');
  const tpls = db().prepare('SELECT * FROM shift_templates WHERE venue_id = ? AND active = 1').all(venueId);
  const shiftOf = (ts) => { const m = local(ts).minutes; return tpls.find((t) => { const s = +t.start_time.slice(0, 2) * 60 + +t.start_time.slice(3), e = +t.end_time.slice(0, 2) * 60 + +t.end_time.slice(3); return s < e ? m >= s && m < e : m >= s || m < e; })?.name || '—'; };
  const s = getSettings(venueId);
  const commission = Object.fromEntries(s.channels.map((c) => [c.code, c.commission || 0]));
  Object.assign(out, {
    top: items.slice(0, 10), bottom: items.slice(-5).reverse(),
    byWaiter: group((l) => l.waiter || '—').map((g) => ({ name: g.key, revenue: g.revenue, qty: g.qty })).sort((a, b) => b.revenue - a.revenue),
    byChannel: group(channelName).map((g) => ({ channel: g.key, revenue: g.revenue, commission: Math.round(g.revenue * (commission[g.key] || 0) / 100) })),
    byShift: group((l) => shiftOf(l.created_at)).map((g) => ({ shift: g.key, revenue: g.revenue })),
    voids: { count: lines.filter((l) => l.status === 'void').length, value: lines.filter((l) => l.status === 'void').reduce((a, l) => a + l.qty * l.unit_price, 0) },
    waste: db().prepare("SELECT COUNT(*) AS n, COALESCE(SUM(value),0) AS value, COALESCE(SUM(CASE WHEN reason='free' THEN value END),0) AS free FROM waste WHERE venue_id = ? AND status = 'approved' AND ts >= ? AND ts < ?").get(venueId, from, to),
    tipsByWaiter: db().prepare("SELECT u.name, SUM(p.tip) AS tips FROM payments p LEFT JOIN users u ON u.id = p.waiter_id WHERE p.venue_id = ? AND p.status IN ('paid','refunded') AND p.paid_at >= ? AND p.paid_at < ? GROUP BY p.waiter_id HAVING tips != 0").all(venueId, from, to),
    alerts: alerts.list(venueId, { unseenOnly: true, limit: 20 }),
  });
  out.waste.pctOfRevenue = cur.revenue ? r1(out.waste.value / cur.revenue * 100) : 0;
  if (owner) {
    // CEN-07: happy hour vs normal; RAS-09: labour cost vs revenue
    const hh = sold.filter((l) => l.rule_id), normal = sold.filter((l) => !l.rule_id);
    const sum = (arr) => ({ revenue: arr.reduce((a, l) => a + l.qty * l.unit_price, 0), qty: arr.reduce((a, l) => a + l.qty, 0),
      margin: (() => { const c = arr.filter((l) => l.unit_cost != null); const rev = c.reduce((a, l) => a + l.qty * l.unit_price / (1 + l.vat / 100), 0); return rev ? r1((rev - c.reduce((a, l) => a + l.qty * l.unit_cost, 0)) / rev * 100) : null; })() });
    out.happyHour = { promo: sum(hh), normal: sum(normal) };
    const shifts = db().prepare(`SELECT s.*, u.hourly_rate FROM shifts s JOIN users u ON u.id = s.user_id WHERE s.venue_id = ? AND s.status = 'published' AND s.start_ts >= ? AND s.start_ts < ?`).all(venueId, from, to);
    const labour = shifts.reduce((a, x) => a + ((x.end_ts - x.start_ts) / 3600_000) * (x.hourly_rate || 0), 0);
    out.labour = { cost: Math.round(labour), pctOfRevenue: cur.revenue ? r1(labour / cur.revenue * 100) : null, missingRates: shifts.filter((x) => !x.hourly_rate).length };
  }
  return out;
}

/** IZV-06: CSV for the accountant. Semicolon-separated with BOM so Excel opens Cyrillic correctly. */
export function csv(venueId, type, from, to) {
  const rows = {
    payments: () => db().prepare(`SELECT p.id, datetime(p.paid_at/1000,'unixepoch','localtime') AS paid_at, t.label AS table_label, p.method, p.amount, p.tip, p.fiscal_no, p.fiscal_status, u.name AS waiter, p.label
      FROM payments p JOIN table_sessions s ON s.id = p.session_id JOIN tables t ON t.id = s.table_id LEFT JOIN users u ON u.id = p.waiter_id
      WHERE p.venue_id = ? AND p.paid_at >= ? AND p.paid_at < ? AND p.status IN ('paid','refunded') ORDER BY p.paid_at`).all(venueId, from, to),
    sales: () => db().prepare(`SELECT o.number, datetime(o.created_at/1000,'unixepoch','localtime') AS created_at, t.label AS table_label, s.channel, l.name, l.qty, l.unit_price, l.vat, l.qty*l.unit_price AS amount, l.status, l.rule_name
      FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN table_sessions s ON s.id = o.session_id JOIN tables t ON t.id = s.table_id
      WHERE o.venue_id = ? AND o.created_at >= ? AND o.created_at < ? ORDER BY o.id, l.id`).all(venueId, from, to),
    vat: () => db().prepare(`SELECT l.vat, SUM(l.qty*l.unit_price) AS gross, ROUND(SUM(l.qty*l.unit_price) * l.vat / (100 + l.vat), 2) AS vat_amount
      FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.venue_id = ? AND o.created_at >= ? AND o.created_at < ? AND l.status != 'void' GROUP BY l.vat`).all(venueId, from, to),
    receipts: () => db().prepare(`SELECT r.id, r.doc_type, r.doc_no, r.doc_date, sp.name AS supplier, r.total, r.vat_total FROM receipts r LEFT JOIN suppliers sp ON sp.id = r.supplier_id
      WHERE r.venue_id = ? AND r.ts >= ? AND r.ts < ? ORDER BY r.ts`).all(venueId, from, to),
    waste: () => db().prepare(`SELECT w.id, datetime(w.ts/1000,'unixepoch','localtime') AS ts, w.kind, w.ref_id, w.qty, w.reason, w.value, w.status, u.name AS by_user FROM waste w LEFT JOIN users u ON u.id = w.user_id
      WHERE w.venue_id = ? AND w.ts >= ? AND w.ts < ? ORDER BY w.ts`).all(venueId, from, to),
  }[type];
  if (!rows) return null;
  const data = rows();
  if (!data.length) return '﻿';
  const cols = Object.keys(data[0]);
  const cell = (v) => { let s = v == null ? '' : String(v); if (typeof v === 'string' && /^[=+\-@\t]/.test(s)) s = `'${s}`; return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '﻿' + [cols.join(';'), ...data.map((r) => cols.map((c) => cell(r[c])).join(';'))].join('\r\n');
}

/** IZV-05: end-of-shift summary as a ready-to-send message for the owner. */
export function shiftSummary(venueId, user) {
  const s = getSettings(venueId);
  const d = dashboard(venueId, { role: 'owner', id: 0 }, 'today');
  const v = db().prepare('SELECT name FROM venues WHERE id = ?').get(venueId).name;
  const body = `${v}, ${d.label} (до ${local().time})\nПромет: ${d.current.revenue} ден. (${d.change == null ? '—' : `${d.change > 0 ? '+' : ''}${d.change}%`} нед. порано)\nСметки: ${d.current.bills}, просек ${d.current.avg} ден.\nГотовина ${d.current.cash} / картичка ${d.current.card}${d.current.platform ? ` / достава ${d.current.platform}` : ''}\nСторна: ${d.voids.count} (${d.voids.value} ден.), отпис ${Math.round(d.waste.value)} ден.\nНајпродавано: ${d.top.slice(0, 3).map((t) => `${t.name} ×${t.qty}`).join(', ') || '—'}`;
  return alerts.draft(venueId, { kind: 'shift_summary', toName: 'Сопственик', toPhone: s.ownerPhone || null, body, refType: 'user', refId: user.id });
}

/** IZV-04: sudden revenue drop + voids above threshold. Runs every few minutes. */
export function watchdog(venueId) {
  const s = getSettings(venueId);
  const now = Date.now();
  const l = local(now);
  if (l.minutes > 11 * 60) {
    const today = totals(venueId, dayStart(now), now).revenue;
    const past = [1, 2, 3, 4].map((k) => { const d = addDays(l.date, -7 * k); return totals(venueId, at(d), at(d) + (now - dayStart(now))).revenue; }).filter((x) => x > 0);
    if (past.length >= 3) {
      const avg = past.reduce((a, b) => a + b, 0) / past.length;
      if (avg > 0 && today < avg * 0.5) alerts.raise(venueId, 'revenue_drop', `Прометот денес е ${Math.round(today / avg * 100)}% од вообичаеното за ова време`, { today, avg: Math.round(avg) }, { dedupe: `drop:${l.date}` });
    }
  }
  const voids = db().prepare(`SELECT COALESCE(SUM(l.qty*l.unit_price),0) AS v FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.venue_id = ? AND l.status = 'void' AND o.created_at >= ?`).get(venueId, dayStart(now)).v;
  if (voids >= s.voidAlertValue) alerts.raise(venueId, 'voids', `Сторна денес: ${voids} ден.`, { value: voids }, { dedupe: `voids:${l.date}` });
}

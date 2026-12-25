import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

let db;

export function getDb() { return db; }

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);

    -- one row per venue; multi-venue ready from day one (every table carries venue_id)
    CREATE TABLE IF NOT EXISTS venues (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, slug TEXT UNIQUE,
      info TEXT NOT NULL DEFAULT '{}'  -- address, phone, email, hours, lat/lng, about{mk,sq,en}, instagram
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL REFERENCES venues(id),
      name TEXT NOT NULL, phone TEXT NOT NULL, role TEXT NOT NULL,
      pin_hash TEXT NOT NULL, totp_secret TEXT, active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL, UNIQUE (venue_id, phone)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );

    -- stations: where an item is prepared and where its slip is printed (bar, kitchen, salads...)
    CREATE TABLE IF NOT EXISTS stations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL REFERENCES venues(id),
      code TEXT NOT NULL, name TEXT NOT NULL,
      printer_host TEXT, printer_port INTEGER NOT NULL DEFAULT 9100,
      late_minutes INTEGER NOT NULL DEFAULT 15, UNIQUE (venue_id, code)
    );

    CREATE TABLE IF NOT EXISTS tables (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL REFERENCES venues(id),
      label TEXT NOT NULL, seats INTEGER NOT NULL DEFAULT 4, zone TEXT NOT NULL DEFAULT 'Сала',
      x REAL NOT NULL DEFAULT 20, y REAL NOT NULL DEFAULT 20, w REAL NOT NULL DEFAULT 90, h REAL NOT NULL DEFAULT 90,
      shape TEXT NOT NULL DEFAULT 'rect', qr_nonce TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL REFERENCES venues(id),
      name TEXT NOT NULL,              -- JSON {mk,sq,en}
      sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL REFERENCES venues(id),
      category_id INTEGER NOT NULL REFERENCES categories(id),
      name TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '{}',   -- JSON {mk,sq,en}
      price INTEGER NOT NULL,                                  -- denars, integer
      vat REAL NOT NULL DEFAULT 10,                            -- VAT % (MK: 18 / 10 / 5)
      station_id INTEGER NOT NULL REFERENCES stations(id),
      allergens TEXT NOT NULL DEFAULT '[]', diets TEXT NOT NULL DEFAULT '[]',
      modifiers TEXT NOT NULL DEFAULT '[]',                    -- [{id, name:{mk,sq,en}, price}]
      image TEXT, available INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1,
      prep_minutes INTEGER, sort INTEGER NOT NULL DEFAULT 0, updated_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS price_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id),
      old_price INTEGER, new_price INTEGER NOT NULL, user_id INTEGER, ts INTEGER NOT NULL
    );

    -- a table "visit": opened by a waiter, closed on payment. Orders hang off it.
    CREATE TABLE IF NOT EXISTS table_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, table_id INTEGER NOT NULL REFERENCES tables(id),
      waiter_id INTEGER REFERENCES users(id), opened_by INTEGER REFERENCES users(id),
      guests INTEGER, opened_at INTEGER NOT NULL, closed_at INTEGER, closed_by INTEGER,
      status TEXT NOT NULL DEFAULT 'open',          -- open | closed | merged
      waiter_called INTEGER, bill_requested INTEGER, -- timestamps of guest requests (null = none)
      payment TEXT, total INTEGER, fiscal_status TEXT -- fiscal_status: pending until fiscal device integration (Phase 2)
    );
    CREATE INDEX IF NOT EXISTS ts_open ON table_sessions(venue_id, status);

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL,
      uuid TEXT NOT NULL UNIQUE,                    -- client-generated: offline retries never duplicate
      number INTEGER NOT NULL, day TEXT NOT NULL,
      session_id INTEGER NOT NULL REFERENCES table_sessions(id),
      source TEXT NOT NULL,                         -- guest | waiter
      waiter_id INTEGER REFERENCES users(id), note TEXT, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS orders_session ON orders(session_id);
    CREATE TABLE IF NOT EXISTS order_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES orders(id),
      item_id INTEGER NOT NULL REFERENCES items(id), name TEXT NOT NULL,
      qty INTEGER NOT NULL, unit_price INTEGER NOT NULL, -- price frozen at order time
      vat REAL NOT NULL, mods TEXT NOT NULL DEFAULT '[]', note TEXT,
      station_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'new', -- new|accepted|preparing|ready|served|void
      accepted_at INTEGER, ready_at INTEGER, served_at INTEGER,
      void_reason TEXT, void_by INTEGER, void_approved_by INTEGER
    );
    CREATE INDEX IF NOT EXISTS lines_order ON order_lines(order_id);
    CREATE INDEX IF NOT EXISTS lines_status ON order_lines(station_id, status);

    CREATE TABLE IF NOT EXISTS print_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, order_id INTEGER NOT NULL REFERENCES orders(id),
      station_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', -- pending|printed|failed|no_printer
      attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL, printed_at INTEGER
    );

    -- append-only audit log (ROL-02): who, when, what
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, ts INTEGER NOT NULL,
      user_id INTEGER, action TEXT NOT NULL, entity TEXT, entity_id INTEGER, detail TEXT
    );
    CREATE INDEX IF NOT EXISTS audit_ts ON audit(venue_id, ts);
    CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
  `);
  migratePhase2();
  if (!kvGet('secret')) kvSet('secret', randomBytes(32).toString('hex'));
  return db;
}

function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

function migratePhase2() {
  db.exec(`
    -- ===== warehouse (module 10) =====
    CREATE TABLE IF NOT EXISTS stock_locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, UNIQUE (venue_id, code));
    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT NOT NULL, contact TEXT, phone TEXT, email TEXT,
      lead_days INTEGER NOT NULL DEFAULT 1, order_cutoff TEXT, note TEXT, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS ingredients (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT NOT NULL,
      unit TEXT NOT NULL,                 -- kg | l | pc
      pack_size REAL, pack_name TEXT,     -- e.g. 24 pc per "гајба"
      supplier_id INTEGER REFERENCES suppliers(id), min_stock REAL NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,       -- last purchase price per unit, without VAT
      vat REAL NOT NULL DEFAULT 18,
      prepared INTEGER NOT NULL DEFAULT 0, yield_qty REAL, -- semi-product made in-house from its own recipe (MAG-10)
      active INTEGER NOT NULL DEFAULT 1);
    -- recipe lines (normatives, module 11): owner is a menu item or a semi-product ingredient
    CREATE TABLE IF NOT EXISTS recipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL,
      ingredient_id INTEGER NOT NULL REFERENCES ingredients(id), qty REAL NOT NULL, loss_pct REAL NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS recipes_owner ON recipes(owner_type, owner_id);
    -- every stock change is a signed move; stock = SUM(qty)
    CREATE TABLE IF NOT EXISTS stock_moves (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, ingredient_id INTEGER NOT NULL REFERENCES ingredients(id),
      location_id INTEGER NOT NULL REFERENCES stock_locations(id), qty REAL NOT NULL,
      kind TEXT NOT NULL,   -- receipt | sale | void_return | transfer | count | waste | produce | consume
      unit_cost REAL, ref_type TEXT, ref_id INTEGER, user_id INTEGER, ts INTEGER NOT NULL, note TEXT, expires_on TEXT);
    CREATE INDEX IF NOT EXISTS moves_ing ON stock_moves(ingredient_id, location_id);
    CREATE INDEX IF NOT EXISTS moves_ts ON stock_moves(venue_id, ts);
    CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, supplier_id INTEGER REFERENCES suppliers(id),
      doc_type TEXT NOT NULL DEFAULT 'invoice', doc_no TEXT, doc_date TEXT, location_id INTEGER NOT NULL,
      total REAL NOT NULL DEFAULT 0, vat_total REAL NOT NULL DEFAULT 0, user_id INTEGER, ts INTEGER NOT NULL, note TEXT);
    CREATE TABLE IF NOT EXISTS cost_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ingredient_id INTEGER NOT NULL, supplier_id INTEGER, cost REAL NOT NULL, ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS stock_counts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, location_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open',
      user_id INTEGER, created_at INTEGER NOT NULL, submitted_at INTEGER, approved_by INTEGER, approved_at INTEGER, note TEXT);
    CREATE TABLE IF NOT EXISTS stock_count_lines (
      count_id INTEGER NOT NULL REFERENCES stock_counts(id), ingredient_id INTEGER NOT NULL, expected REAL NOT NULL, counted REAL, reason TEXT,
      PRIMARY KEY (count_id, ingredient_id));

    -- ===== waste & write-offs (module 12) =====
    CREATE TABLE IF NOT EXISTS waste (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, kind TEXT NOT NULL, ref_id INTEGER NOT NULL,
      qty REAL NOT NULL, location_id INTEGER, reason TEXT NOT NULL, note TEXT, photo TEXT, value REAL NOT NULL DEFAULT 0,
      user_id INTEGER, status TEXT NOT NULL DEFAULT 'pending', approved_by INTEGER, ts INTEGER NOT NULL, decided_at INTEGER);

    -- ===== alerts + message outbox (owner phone, suppliers, guests, staff) =====
    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info',
      title TEXT NOT NULL, detail TEXT, dedupe TEXT, seen_at INTEGER, seen_by INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS alerts_dedupe ON alerts(venue_id, dedupe) WHERE dedupe IS NOT NULL;
    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL,
      to_name TEXT, to_phone TEXT, to_email TEXT, subject TEXT, body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft', sent_by INTEGER, sent_at INTEGER, channel TEXT, ref_type TEXT, ref_id INTEGER);

    -- ===== reservations (module 9) =====
    CREATE TABLE IF NOT EXISTS reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT, phone TEXT, email TEXT, event_name TEXT,
      guests INTEGER NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', -- pending | confirmed | seated | done | cancelled | no_show
      deposit INTEGER NOT NULL DEFAULT 0, deposit_paid INTEGER NOT NULL DEFAULT 0, note TEXT, source TEXT NOT NULL DEFAULT 'staff',
      created_by INTEGER, created_at INTEGER NOT NULL, reminded_at INTEGER, anonymized INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS res_time ON reservations(venue_id, starts_at);
    CREATE TABLE IF NOT EXISTS reservation_tables (reservation_id INTEGER NOT NULL REFERENCES reservations(id), table_id INTEGER NOT NULL, PRIMARY KEY (reservation_id, table_id));
    CREATE TABLE IF NOT EXISTS layout_templates (id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT NOT NULL, table_ids TEXT NOT NULL);

    -- ===== payments + fiscal (module 8) =====
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, session_id INTEGER NOT NULL REFERENCES table_sessions(id),
      amount INTEGER NOT NULL, tip INTEGER NOT NULL DEFAULT 0, method TEXT NOT NULL, -- cash | card | online | platform
      status TEXT NOT NULL,        -- pending | paid | refunded | failed
      fiscal_status TEXT NOT NULL DEFAULT 'pending', fiscal_no TEXT, fiscal_error TEXT,
      provider TEXT, provider_ref TEXT, lines TEXT NOT NULL DEFAULT '[]', label TEXT,
      waiter_id INTEGER, created_by INTEGER, ts INTEGER NOT NULL, paid_at INTEGER, refund_of INTEGER, refund_reason TEXT, approved_by INTEGER);
    CREATE INDEX IF NOT EXISTS pay_session ON payments(session_id);
    CREATE INDEX IF NOT EXISTS pay_ts ON payments(venue_id, paid_at);
    CREATE TABLE IF NOT EXISTS fiscal_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, payment_id INTEGER NOT NULL, number TEXT NOT NULL,
      kind TEXT NOT NULL, body TEXT NOT NULL, ts INTEGER NOT NULL);

    -- ===== delivery channels (module 7) + dynamic prices (module 18) =====
    CREATE TABLE IF NOT EXISTS item_prices (item_id INTEGER NOT NULL REFERENCES items(id), channel TEXT NOT NULL, price INTEGER NOT NULL, PRIMARY KEY (item_id, channel));
    CREATE TABLE IF NOT EXISTS price_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
      percent REAL NOT NULL DEFAULT 0, amount INTEGER NOT NULL DEFAULT 0,
      days TEXT NOT NULL DEFAULT '[0,1,2,3,4,5,6]', start_time TEXT NOT NULL DEFAULT '00:00', end_time TEXT NOT NULL DEFAULT '24:00',
      date_from TEXT, date_to TEXT, category_ids TEXT NOT NULL DEFAULT '[]', item_ids TEXT NOT NULL DEFAULT '[]',
      zones TEXT NOT NULL DEFAULT '[]', channels TEXT NOT NULL DEFAULT '[]', priority INTEGER NOT NULL DEFAULT 0);

    -- ===== shifts (module 15) =====
    CREATE TABLE IF NOT EXISTS shift_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS staffing_needs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, weekday INTEGER, date TEXT, -- weekday 0=Mon..6=Sun, or a specific date (events)
      template_id INTEGER NOT NULL REFERENCES shift_templates(id), role TEXT NOT NULL, count INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, user_id INTEGER REFERENCES users(id), date TEXT NOT NULL,
      start_ts INTEGER NOT NULL, end_ts INTEGER NOT NULL, role TEXT NOT NULL, template_id INTEGER,
      status TEXT NOT NULL DEFAULT 'draft', published_at INTEGER, confirmed_at INTEGER, note TEXT);
    CREATE INDEX IF NOT EXISTS shifts_date ON shifts(venue_id, date);
    CREATE TABLE IF NOT EXISTS availability (
      user_id INTEGER NOT NULL REFERENCES users(id), weekday INTEGER NOT NULL, available INTEGER NOT NULL DEFAULT 1,
      from_time TEXT, to_time TEXT, PRIMARY KEY (user_id, weekday));
    CREATE TABLE IF NOT EXISTS absences (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, user_id INTEGER NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL,
      type TEXT NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'pending', decided_by INTEGER, ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS swap_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, shift_id INTEGER NOT NULL REFERENCES shifts(id),
      from_user INTEGER NOT NULL, to_user INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', -- pending | accepted | approved | rejected
      decided_by INTEGER, ts INTEGER NOT NULL);

    -- ===== attendance (module 16) — no photos, no coordinates stored, only "on site yes/no" =====
    CREATE TABLE IF NOT EXISTS clock_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL, ts INTEGER NOT NULL, method TEXT NOT NULL, on_site INTEGER,
      corrects_id INTEGER, reason TEXT, by_user INTEGER, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS clock_user ON clock_events(venue_id, user_id, ts);
    CREATE TRIGGER IF NOT EXISTS clock_no_update BEFORE UPDATE ON clock_events BEGIN SELECT RAISE(ABORT, 'attendance is append-only'); END;
    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE, created_by INTEGER, created_at INTEGER NOT NULL, last_seen INTEGER, active INTEGER NOT NULL DEFAULT 1);
  `);
  addColumn('stations', 'location_id', 'INTEGER');
  addColumn('tables', 'kind', "TEXT NOT NULL DEFAULT 'dine'");
  addColumn('table_sessions', 'channel', "TEXT NOT NULL DEFAULT 'dine'");
  addColumn('table_sessions', 'external_ref', 'TEXT');
  addColumn('table_sessions', 'reservation_id', 'INTEGER');
  addColumn('order_lines', 'list_price', 'INTEGER');
  addColumn('order_lines', 'rule_id', 'INTEGER');
  addColumn('order_lines', 'rule_name', 'TEXT');
  addColumn('order_lines', 'unit_cost', 'REAL');
  addColumn('users', 'contract_hours', 'REAL');
  addColumn('users', 'max_hours', 'REAL');
  addColumn('users', 'hourly_rate', 'REAL');
  addColumn('users', 'skills', "TEXT NOT NULL DEFAULT '[]'");
}

// ---------- per-venue settings (JSON in kv) ----------
export const DEFAULT_SETTINGS = {
  targetMargin: 70,          // % gross margin on net price the owner aims for (NOR-03)
  marginAlert: 60,           // alert when a dish falls below this (NOR-04)
  priceJumpAlert: 10,        // % purchase price jump that raises an alert (MAG-09)
  wasteApprovalValue: 500,   // den. — write-offs above need a manager (OTP-02)
  voidAlertValue: 1000,      // den. per day — voids above alert the owner (IZV-04)
  countVarianceAlert: 1000,  // den. — stock count difference that alerts the owner
  reservationMinutes: 120, reservationHoldMinutes: 60, reservationRetentionDays: 90,
  coverDays: 2, safetyPct: 15, // supplier order suggestion (DOB-03)
  feedbackStyle: 'stars',    // guest rating widget: stars | faces
  forecastMode: 'events', eventMinGuests: 10, // how reservations change the order (see inventory.FORECAST_MODES)
  tablesPerWaiter: 6,
  attendance: { radiusM: 150, allowedIps: [], graceMin: 5, retentionMonths: 36 },
  // Labour-law limits are configurable on purpose: confirm with the current Закон за работни односи before relying on them.
  law: { verified: false, maxWeekHours: 40, maxOvertimeWeek: 8, minDailyRestH: 12, minWeeklyRestH: 24, maxShiftH: 12 },
  channels: [
    { code: 'wolt', name: 'Wolt', commission: 0, secret: '' },
    { code: 'glovo', name: 'Glovo', commission: 0, secret: '' },
  ],
  fiscalForPlatform: true,
  ownerPhone: '',
};
export function getSettings(venueId) {
  const s = J(kvGet(`settings:${venueId}`), {});
  return { ...DEFAULT_SETTINGS, ...s, attendance: { ...DEFAULT_SETTINGS.attendance, ...(s.attendance || {}) }, law: { ...DEFAULT_SETTINGS.law, ...(s.law || {}) } };
}
export function saveSettings(venueId, patch) {
  const cur = getSettings(venueId);
  const next = { ...cur, ...patch, attendance: { ...cur.attendance, ...(patch.attendance || {}) }, law: { ...cur.law, ...(patch.law || {}) } };
  kvSet(`settings:${venueId}`, JSON.stringify(next));
  return next;
}

export function kvGet(k) { return db.prepare('SELECT v FROM kv WHERE k = ?').get(k)?.v ?? null; }
export function kvSet(k, v) { db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, String(v)); }

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export function audit(venueId, userId, action, entity, entityId, detail) {
  db.prepare('INSERT INTO audit (venue_id, ts, user_id, action, entity, entity_id, detail) VALUES (?,?,?,?,?,?,?)')
    .run(venueId, Date.now(), userId ?? null, action, entity ?? null, entityId ?? null, detail == null ? null : JSON.stringify(detail));
}

export const J = (s, d = null) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };

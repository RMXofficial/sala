// Invoice scanning (module 13): photo/PDF → structured lines via Claude → staff review → goods receipt.
// The result is NEVER booked automatically (OCR-02); a person confirms every line and the supplier.
import { randomBytes } from 'node:crypto';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { getDb, audit, J } from './db.js';
import { HttpError, emit } from './core.js';
import * as inv from './inventory.js';

const db = () => getDb();
export const OCR_MODEL = process.env.OCR_MODEL || 'claude-opus-5-5';
const MAX_BYTES = 15 * 1024 * 1024;

export function migrate() {
  db().exec(`
    CREATE TABLE IF NOT EXISTS invoice_scans (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venue_id INTEGER NOT NULL, file TEXT NOT NULL, mime TEXT NOT NULL, file_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending',     -- pending | extracted | failed | confirmed | discarded
      result TEXT, error TEXT, supplier_id INTEGER, receipt_id INTEGER, user_id INTEGER, ts INTEGER NOT NULL, confirmed_at INTEGER, confirmed_by INTEGER);
    -- what staff matched before: supplier + invoice line text → ingredient (+ how many ingredient units one invoice unit holds)
    CREATE TABLE IF NOT EXISTS ocr_mappings (
      venue_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL DEFAULT 0, text_key TEXT NOT NULL, ingredient_id INTEGER NOT NULL,
      factor REAL NOT NULL DEFAULT 1, uses INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL,
      PRIMARY KEY (venue_id, supplier_id, text_key));
  `);
}

// ---------- extraction ----------
const nullable = (t) => ({ anyOf: [{ type: t }, { type: 'null' }] });
const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['legible', 'documentType', 'supplier', 'number', 'date', 'currency', 'lines', 'totals', 'warnings'],
  properties: {
    legible: { type: 'boolean', description: 'false if the image is not a readable printed invoice/delivery note' },
    documentType: { type: 'string', enum: ['invoice', 'delivery_note', 'other'] },
    supplier: { type: 'object', additionalProperties: false, required: ['name', 'taxId', 'address'],
      properties: { name: nullable('string'), taxId: nullable('string'), address: nullable('string') } },
    number: nullable('string'),
    date: { ...nullable('string'), description: 'YYYY-MM-DD' },
    currency: nullable('string'),
    lines: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['description', 'quantity', 'unit', 'unitPriceNet', 'vatRate', 'lineTotalGross'],
      properties: {
        description: { type: 'string', description: 'item text exactly as printed (keep the original script)' },
        quantity: nullable('number'), unit: nullable('string'),
        unitPriceNet: { ...nullable('number'), description: 'price per unit WITHOUT VAT' },
        vatRate: { ...nullable('number'), description: 'VAT percent, e.g. 18, 10, 5' },
        lineTotalGross: { ...nullable('number'), description: 'line total WITH VAT' },
      } } },
    totals: { type: 'object', additionalProperties: false, required: ['net', 'vat', 'gross'],
      properties: { net: nullable('number'), vat: nullable('number'), gross: nullable('number') } },
    warnings: { type: 'array', items: { type: 'string' } },
  },
};
const SYSTEM = `You read supplier invoices and delivery notes ("фактура", "испратница/отпремница", "faturë", "fletëdërgesë") for a restaurant in North Macedonia.
Documents are in Macedonian or Albanian, in Cyrillic or Latin script, sometimes with English. Amounts are in denars (MKD) unless stated.
Extract only what is printed. Never guess a number: if a value is missing or unreadable, return null and add a warning.
Ignore handwriting, signatures and stamps (they are not supported); if handwriting changes a printed quantity or price, add a warning.
Use a dot as the decimal separator in numbers ("1.234,50" means 1234.5). Dates as YYYY-MM-DD.
If unit prices are printed with VAT only, compute the net price from the VAT rate on that line and add a warning that it was computed.
Write every warning in Macedonian (Cyrillic), short and concrete, so restaurant staff can act on it.`;

let clientPromise;
async function client() {
  clientPromise ||= import('@anthropic-ai/sdk').then(({ default: Anthropic }) => new Anthropic()).catch((e) => {
    clientPromise = null;
    throw new HttpError(503, 'ocr_not_configured', { detail: String(e.message) });
  });
  return clientPromise;
}
// a demo never spends money on its own: set OCR_DRIVER=claude to try real reading there
export const ocrMode = () => process.env.OCR_DRIVER || (process.env.DEMO ? 'demo' : 'claude');

async function extractWithClaude(buf, mime) {
  const anthropic = await client();
  const b64 = buf.toString('base64');
  const block = mime === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } }
    : { type: 'image', source: { type: 'base64', media_type: mime, data: b64 } };
  let response;
  try {
    response = await anthropic.beta.messages.create({
      model: OCR_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',               // a policy decline is re-run on a fallback model inside the same call
      system: SYSTEM,
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: [block, { type: 'text', text: 'Extract this document.' }] }],
    });
  } catch (e) {
    const Anthropic = (await import('@anthropic-ai/sdk')).default;
    if (e instanceof Anthropic.AuthenticationError) throw new Error('ocr_not_configured');
    if (e instanceof Anthropic.RateLimitError) throw new Error('ocr_rate_limited');
    if (e instanceof Anthropic.BadRequestError) throw new Error(`ocr_bad_request: ${e.message}`);
    if (e instanceof Anthropic.APIError) throw new Error(`ocr_api_${e.status}`);
    throw e;
  }
  if (response.stop_reason === 'refusal') throw new Error('ocr_refused');
  if (response.stop_reason === 'max_tokens') throw new Error('ocr_too_long');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try { return JSON.parse(text); } catch { throw new Error('ocr_bad_json'); }
}

// deterministic sample so the demo and the tests work without an API key
function demoExtraction() {
  return {
    legible: true, documentType: 'invoice', supplier: { name: 'ДЕМО ЗЕЛЕНЧУК ДООЕЛ', taxId: '4030000000000', address: 'Скопје' },
    number: 'Ф-2026/1187', date: new Date().toISOString().slice(0, 10), currency: 'MKD',
    lines: [
      { description: 'ДОМАТИ КЛАСА I', quantity: 12, unit: 'кг', unitPriceNet: 72, vatRate: 10, lineTotalGross: 950.4 },
      { description: 'КРАСТАВИЦИ', quantity: 6, unit: 'кг', unitPriceNet: 52, vatRate: 10, lineTotalGross: 343.2 },
      { description: 'ЈАЈЦА М 30/1', quantity: 2, unit: 'плато', unitPriceNet: 270, vatRate: 10, lineTotalGross: 594 },
      { description: 'СИРЕЊЕ БЕЛО КРАВЈО', quantity: 4, unit: 'кг', unitPriceNet: 395, vatRate: 10, lineTotalGross: 1738 },
    ],
    totals: { net: 3255, vat: 325.5, gross: 3580.5 }, warnings: ['Демо: примерок без вистински OCR.'],
  };
}

export async function upload(user, { dataUrl, fileName }, dir) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif)|application\/pdf);base64,(.+)$/.exec(String(dataUrl || ''));
  if (!m) throw new HttpError(400, 'bad_file');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_BYTES) throw new HttpError(413, 'too_large');
  await mkdir(dir, { recursive: true });
  const file = `${randomBytes(12).toString('base64url')}.${m[1] === 'application/pdf' ? 'pdf' : m[1].split('/')[1]}`;
  await writeFile(join(dir, file), buf);
  const id = Number(db().prepare('INSERT INTO invoice_scans (venue_id, file, mime, file_name, status, user_id, ts) VALUES (?,?,?,?,?,?,?)')
    .run(user.venue_id, file, m[1], String(fileName || '').slice(0, 100) || null, 'pending', user.id, Date.now()).lastInsertRowid);
  audit(user.venue_id, user.id, 'ocr.upload', 'invoice_scan', id, { fileName });
  setImmediate(() => extract(user.venue_id, id, dir));
  return { id };
}

export async function extract(venueId, id, dir) {
  const s = db().prepare('SELECT * FROM invoice_scans WHERE id = ? AND venue_id = ?').get(id, venueId);
  if (!s) return;
  db().prepare("UPDATE invoice_scans SET status = 'pending', error = NULL WHERE id = ?").run(id);
  try {
    const result = ocrMode() === 'demo' ? demoExtraction() : await extractWithClaude(await readFile(join(dir, s.file)), s.mime);
    db().prepare("UPDATE invoice_scans SET status = 'extracted', result = ? WHERE id = ?").run(JSON.stringify(result), id);
  } catch (e) {
    db().prepare("UPDATE invoice_scans SET status = 'failed', error = ? WHERE id = ?").run(String(e.message || e), id);
  }
  emit(venueId, 'ocr', { id }, (c) => c.kind === 'staff');
}

// ---------- matching (OCR-03) ----------
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
const LAT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ѓ: 'gj', е: 'e', ж: 'zh', з: 'z', ѕ: 'dz', и: 'i', ј: 'j', к: 'k', л: 'l', љ: 'lj', м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ќ: 'kj', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', џ: 'dj', ш: 'sh', ë: 'e', ç: 'c' };
const latin = (s) => norm(s).replace(/./g, (c) => LAT[c] ?? c);
const tokens = (s) => new Set(latin(s).split(' ').filter((w) => w.length > 2));
function similarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const w of A) for (const v of B) if (w === v || (w.length > 3 && v.length > 3 && (w.startsWith(v.slice(0, 4)) || v.startsWith(w.slice(0, 4))))) { hit++; break; }
  return hit / Math.min(A.size, B.size);
}

function matchSupplier(venueId, sup) {
  const list = db().prepare('SELECT * FROM suppliers WHERE venue_id = ? AND active = 1').all(venueId);
  let best = null, score = 0;
  for (const s of list) {
    const sc = similarity(sup?.name, s.name);
    if (sc > score) { best = s; score = sc; }
  }
  return score >= 0.5 ? { id: best.id, name: best.name, score } : null;
}
function matchLine(venueId, supplierId, line, ingredients) {
  const key = latin(line.description);
  const m = db().prepare('SELECT * FROM ocr_mappings WHERE venue_id = ? AND supplier_id IN (?, 0) AND text_key = ? ORDER BY supplier_id DESC LIMIT 1').get(venueId, supplierId || 0, key);
  if (m && ingredients.some((i) => i.id === m.ingredient_id)) return { ingredientId: m.ingredient_id, factor: m.factor, source: 'learned', score: 1 };
  let best = null, score = 0;
  for (const i of ingredients) { const sc = similarity(line.description, i.name); if (sc > score) { best = i; score = sc; } }
  if (!best || score < 0.5) return null;
  // a pack unit on the invoice ("гајба", "плато", "пакување") usually means the ingredient's pack size
  const packWord = /гајб|плат|пак|кут|вреќ|буре|gajb|pako|kut|arka/i.test(String(line.unit || ''));
  return { ingredientId: best.id, factor: packWord && best.pack_size ? best.pack_size : 1, source: 'name', score };
}

export function detail(venueId, id) {
  const s = db().prepare('SELECT * FROM invoice_scans WHERE id = ? AND venue_id = ?').get(Number(id), venueId);
  if (!s) throw new HttpError(404, 'not_found');
  const result = J(s.result);
  const out = { id: s.id, status: s.status, error: s.error, fileName: s.file_name, mime: s.mime, ts: s.ts, receiptId: s.receipt_id, result };
  if (!result) return out;
  const ingredients = db().prepare('SELECT * FROM ingredients WHERE venue_id = ? AND active = 1 AND prepared = 0').all(venueId);
  const supplier = matchSupplier(venueId, result.supplier);
  out.supplierMatch = supplier;
  out.lines = (result.lines || []).map((l, i) => {
    const m = matchLine(venueId, supplier?.id, l, ingredients);
    const ing = m && ingredients.find((x) => x.id === m.ingredientId);
    return { index: i, ...l, match: m, suggested: m ? {
      ingredientId: m.ingredientId, name: ing.name, unit: ing.unit, factor: m.factor,
      qty: l.quantity == null ? null : Math.round(l.quantity * m.factor * 1000) / 1000,
      unitCost: l.unitPriceNet == null ? null : Math.round(l.unitPriceNet / m.factor * 100) / 100, currentCost: ing.cost,
    } : null };
  });
  // OCR-04: compare with a goods receipt already booked from the same supplier (e.g. from the delivery note)
  if (supplier) {
    const day = 86400_000;
    const t = result.date ? Date.parse(result.date) : s.ts;
    const rec = db().prepare('SELECT * FROM receipts WHERE venue_id = ? AND supplier_id = ? AND ts BETWEEN ? AND ? ORDER BY ABS(ts - ?) LIMIT 1').get(venueId, supplier.id, t - 4 * day, t + 4 * day, t);
    if (rec) {
      const moves = db().prepare("SELECT ingredient_id, SUM(qty) AS qty, AVG(unit_cost) AS cost FROM stock_moves WHERE ref_type = 'receipt' AND ref_id = ? GROUP BY ingredient_id").all(rec.id);
      out.comparison = { receiptId: rec.id, docNo: rec.doc_no, docType: rec.doc_type, lines: out.lines.filter((l) => l.suggested).map((l) => {
        const mv = moves.find((x) => x.ingredient_id === l.suggested.ingredientId);
        return { name: l.suggested.name, invoiceQty: l.suggested.qty, receivedQty: mv ? Math.round(mv.qty * 1000) / 1000 : 0, invoiceCost: l.suggested.unitCost, receivedCost: mv?.cost ?? null,
          qtyDiff: mv ? Math.round((l.suggested.qty - mv.qty) * 1000) / 1000 : l.suggested.qty, costDiff: mv && l.suggested.unitCost != null ? Math.round((l.suggested.unitCost - mv.cost) * 100) / 100 : null };
      }) };
    }
  }
  return out;
}

/** Staff confirm: book the receipt (unless it only checks an existing one) and remember the matches. */
export function confirm(user, id, { supplierId, docNo, docDate, locationId, lines, bookReceipt = true }) {
  const s = db().prepare("SELECT * FROM invoice_scans WHERE id = ? AND venue_id = ? AND status = 'extracted'").get(Number(id), user.venue_id);
  if (!s) throw new HttpError(409, 'not_ready');
  const clean = (lines || []).filter((l) => l.ingredientId && Number(l.qty) > 0);
  if (bookReceipt && !clean.length) throw new HttpError(400, 'empty_receipt');
  let receiptId = null;
  // inv.receive runs its own transaction; the mapping + status update follow only if it succeeded
  {
    if (bookReceipt) receiptId = inv.receive(user, { supplierId, docType: 'invoice', docNo, docDate, locationId, note: `OCR #${s.id}`,
      lines: clean.map((l) => ({ ingredientId: Number(l.ingredientId), qty: Number(l.qty), unitCost: Number(l.unitCost), expiresOn: l.expiresOn || null })) }).id;
    const up = db().prepare(`INSERT INTO ocr_mappings (venue_id, supplier_id, text_key, ingredient_id, factor, uses, updated_at) VALUES (?,?,?,?,?,1,?)
      ON CONFLICT(venue_id, supplier_id, text_key) DO UPDATE SET ingredient_id = excluded.ingredient_id, factor = excluded.factor, uses = uses + 1, updated_at = excluded.updated_at`);
    for (const l of clean) if (l.sourceText) up.run(user.venue_id, Number(supplierId) || 0, latin(l.sourceText), Number(l.ingredientId), Number(l.factor) || 1, Date.now());
    db().prepare("UPDATE invoice_scans SET status = 'confirmed', supplier_id = ?, receipt_id = ?, confirmed_at = ?, confirmed_by = ? WHERE id = ?").run(Number(supplierId) || null, receiptId, Date.now(), user.id, s.id);
  }
  audit(user.venue_id, user.id, 'ocr.confirmed', 'invoice_scan', s.id, { receiptId, lines: clean.length, booked: bookReceipt });
  return { receiptId };
}

export const list = (venueId) => db().prepare(`SELECT s.id, s.status, s.file_name, s.ts, s.error, s.receipt_id, json_extract(s.result, '$.supplier.name') AS supplier,
  json_extract(s.result, '$.number') AS number, json_extract(s.result, '$.totals.gross') AS gross, u.name AS user_name
  FROM invoice_scans s LEFT JOIN users u ON u.id = s.user_id WHERE s.venue_id = ? AND s.status != 'discarded' ORDER BY s.id DESC LIMIT 50`).all(venueId);
export function discard(user, id) {
  db().prepare("UPDATE invoice_scans SET status = 'discarded' WHERE id = ? AND venue_id = ? AND status != 'confirmed'").run(Number(id), user.venue_id);
}
export function fileOf(venueId, id) {
  const s = db().prepare('SELECT file, mime FROM invoice_scans WHERE id = ? AND venue_id = ?').get(Number(id), venueId);
  if (!s) throw new HttpError(404, 'not_found');
  return s;
}

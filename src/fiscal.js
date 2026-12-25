// Fiscal receipt drivers (PAY-02: every payment gets a fiscal receipt; a table cannot close without one).
//
//   FISCAL_DRIVER=manual  (default)  the cashier issues the receipt on the venue's existing certified
//                                    cash register and confirms it in the app. Works from day one.
//   FISCAL_DRIVER=http               POST to a fiscal middleware (e.g. a certified "фискален посредник")
//                                    at FISCAL_URL with bearer FISCAL_TOKEN; expects { ok, number }.
//   FISCAL_DRIVER=demo               fake numbers, for demos and tests only.
import { getDb } from './db.js';

const driver = () => process.env.FISCAL_DRIVER || (process.env.DEMO ? 'demo' : 'manual');
export const fiscalMode = driver;

/** items: [{ name, qty, price (gross, per unit), vat }]. Returns { number } or throws. */
export async function issue({ venueId, paymentId, kind, items, method, total, manualConfirmed }) {
  const d = driver();
  let number;
  if (d === 'demo') {
    number = `DEMO-${String(paymentId).padStart(6, '0')}${kind === 'refund' ? '-R' : ''}`;
  } else if (d === 'manual') {
    // the app never pretends a receipt exists: staff must confirm they printed it on the cash register
    if (!manualConfirmed) { const e = new Error('fiscal_confirm_required'); e.code = 'fiscal_confirm_required'; throw e; }
    number = `MANUAL-${paymentId}`;
  } else if (d === 'http') {
    const r = await fetch(process.env.FISCAL_URL, {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.FISCAL_TOKEN || ''}` },
      body: JSON.stringify({ kind, reference: `sala-${venueId}-${paymentId}`, method, total, items }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok || !j.number) throw new Error(j.error || `fiscal_http_${r.status}`);
    number = String(j.number);
  } else throw new Error('fiscal_not_configured');
  getDb().prepare('INSERT INTO fiscal_receipts (venue_id, payment_id, number, kind, body, ts) VALUES (?,?,?,?,?,?)')
    .run(venueId, paymentId, number, kind, JSON.stringify({ items, method, total, driver: d }), Date.now());
  return { number };
}

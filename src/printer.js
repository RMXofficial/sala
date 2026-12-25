import { Socket } from 'node:net';

// Cheap thermal printers rarely agree on a Cyrillic code page, so slips are transliterated to Latin.
const TR = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ѓ: 'gj', е: 'e', ж: 'zh', з: 'z', ѕ: 'dz', и: 'i', ј: 'j', к: 'k', л: 'l', љ: 'lj',
  м: 'm', н: 'n', њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ќ: 'kj', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', џ: 'dj',
  ш: 'sh', ё: 'e', й: 'j', щ: 'sht', ъ: 'a', ы: 'y', ь: '', э: 'e', ю: 'ju', я: 'ja',
  č: 'c', ć: 'c', š: 's', ž: 'z', đ: 'dj', ë: 'e', ç: 'c',
};
export function translit(s) {
  return String(s ?? '').replace(/[^\x00-\x7f]/g, (ch) => {
    const lower = ch.toLowerCase();
    const t = TR[lower];
    if (t == null) return '?';
    return ch === lower ? t : t.charAt(0).toUpperCase() + t.slice(1);
  });
}

const WIDTH = 42; // characters per line on 80 mm paper, font A
const pad = (l, r) => { const gap = WIDTH - l.length - r.length; return gap > 0 ? l + ' '.repeat(gap) + r : `${l} ${r}`; };

/** Plain-text slip; used for ESC/POS and for the browser fallback print. */
export function slipText({ venue, station, table, waiter, number, createdAt, source, lines, note, reprint }) {
  const d = new Date(createdAt);
  const time = d.toLocaleTimeString('mk-MK', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Skopje' });
  const out = [];
  out.push(`${venue} - ${station}`.toUpperCase());
  if (reprint) out.push('*** POVTORNO PECATENJE ***');
  out.push('-'.repeat(WIDTH));
  out.push(`MASA ${table}`);
  out.push(pad(`Naracka #${number}`, time));
  out.push(source === 'delivery' ? 'DOSTAVA' : `${source === 'guest' ? 'QR / gostin' : 'Kelner'}: ${waiter || '-'}`);
  out.push('-'.repeat(WIDTH));
  for (const l of lines) {
    out.push(`${l.qty} x ${l.name}`);
    for (const m of l.mods || []) out.push(`    + ${m}`);
    if (l.note) out.push(`    ! ${l.note}`);
  }
  if (note) { out.push('-'.repeat(WIDTH)); out.push(`ZABELESKA: ${note}`); }
  out.push('-'.repeat(WIDTH));
  return out.map(translit).join('\n');
}

/** Build ESC/POS bytes: init, big header, body, feed, partial cut. */
export function escpos(text) {
  const [first, second, ...rest] = text.split('\n');
  const chunks = [
    Buffer.from([0x1b, 0x40]),                // init
    Buffer.from([0x1b, 0x61, 0x01]),          // center
    Buffer.from([0x1d, 0x21, 0x11]), Buffer.from(first + '\n', 'ascii'), // double size
    Buffer.from([0x1d, 0x21, 0x00]),
    Buffer.from([0x1b, 0x61, 0x00]),          // left
  ];
  const body = [second, ...rest];
  for (const line of body) {
    const big = /^MASA /.test(line) || /^\d+ x /.test(line);
    if (big) chunks.push(Buffer.from([0x1d, 0x21, 0x01, 0x1b, 0x45, 0x01]));
    chunks.push(Buffer.from(line + '\n', 'ascii'));
    if (big) chunks.push(Buffer.from([0x1d, 0x21, 0x00, 0x1b, 0x45, 0x00]));
  }
  chunks.push(Buffer.from('\n\n\n\n', 'ascii'), Buffer.from([0x1d, 0x56, 0x42, 0x00])); // feed + cut
  return Buffer.concat(chunks);
}

/** Send raw bytes to a network printer (port 9100). Rejects on timeout / refusal. */
export function sendToPrinter(host, port, bytes, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const sock = new Socket();
    let done = false;
    const finish = (err) => { if (done) return; done = true; sock.destroy(); err ? reject(err) : resolve(); };
    sock.setTimeout(timeoutMs, () => finish(new Error('printer timeout')));
    sock.once('error', finish);
    sock.connect(port || 9100, host, () => sock.end(bytes, () => finish()));
  });
}

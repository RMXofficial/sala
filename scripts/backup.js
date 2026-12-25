#!/usr/bin/env node
// Consistent copy of the live database (safe while the server runs); keeps the newest 14.
//   node scripts/backup.js [data/sala.db] [backups/]
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, unlinkSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [src = 'data/sala.db', dir = 'backups'] = process.argv.slice(2);
if (!existsSync(src)) { console.error(`No database at ${src}`); process.exit(1); }
mkdirSync(dir, { recursive: true, mode: 0o700 });
const out = join(dir, `sala-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
const db = new DatabaseSync(src);
db.prepare('VACUUM INTO ?').run(out);
db.close();
chmodSync(out, 0o600);
const check = new DatabaseSync(out, { readOnly: true });
const ok = check.prepare('PRAGMA integrity_check').get().integrity_check === 'ok';
check.close();
if (!ok) { console.error(`Backup failed the integrity check: ${out}`); process.exit(1); }
for (const old of readdirSync(dir).filter((f) => /^sala-.*\.db$/.test(f)).sort().slice(0, -14)) unlinkSync(join(dir, old));
console.log(out);

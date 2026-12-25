// Venue-local time helpers. Every venue is in North Macedonia for now; TZ is one constant.
export const TZ = 'Europe/Skopje';
const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short' });
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

/** { date: 'YYYY-MM-DD', weekday: 0=Mon..6=Sun, time: 'HH:MM', minutes } in venue time */
export function local(ts = Date.now()) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  const time = `${p.hour}:${p.minute}`;
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WD[p.weekday], time, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
function offsetMs(ts) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(ts / 1000) * 1000;
}
/** epoch ms of a venue-local date + 'HH:MM' ('24:00' = next midnight) */
export function at(date, time = '00:00') {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const t = guess - offsetMs(guess);
  return guess - offsetMs(t); // second pass handles DST edges
}
export const dayStart = (ts = Date.now()) => at(local(ts).date);
export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const weekdayOf = (date) => (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
export const mondayOf = (date) => addDays(date, -weekdayOf(date));
export const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };

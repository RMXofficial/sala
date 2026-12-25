import { Injectable, computed, signal } from '@angular/core';

export const ERRORS: Record<string, string> = {
  bad_login: 'Погрешен телефон или PIN.', bad_code: 'Погрешен код.', locked: 'Премногу обиди. Почекајте.', forbidden: 'Немате дозвола.',
  not_your_table: 'Масата е на друг келнер.', approval_required: 'Потребен е PIN од менаџер.', item_unavailable: 'Артиклот е потрошен.',
  table_conflict: 'Масата е веќе резервирана.', contact_required: 'Внесете име и телефон.', bad_time: 'Невалидно време.', bad_guests: 'Невалиден број гости.',
  bad_amount: 'Износот е поголем од преостанатото.', fiscal_pending: 'Прво решете ја фискалната сметка.', offline: 'Нема врска со серверот.',
  setup_2fa: 'Прво вклучете двофакторска најава.', fiscal_confirm_required: 'Потврдете дека фискалната сметка е издадена.',
};
export class ApiError extends Error {
  constructor(public code: string, public status: number, public data: any = {}) { super(ERRORS[code] || code); }
}
export async function api<T = any>(path: string, body?: unknown, method?: string): Promise<T> {
  const init: RequestInit = body !== undefined || method
    ? { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) } : {};
  let r: Response;
  try { r = await fetch(path, init); } catch { throw new ApiError('offline', 0); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(j.error || `http_${r.status}`, r.status, j);
  return j as T;
}

export const den = (n: number) => `${Number(n || 0).toLocaleString('mk-MK')} ден.`;
export const hm = (ts: number) => new Date(ts).toLocaleTimeString('mk-MK', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
export const ago = (ts: number) => { const m = Math.max(0, Math.floor((Date.now() - ts) / 60000)); return m < 60 ? `${m} мин` : `${Math.floor(m / 60)}ч ${m % 60}м`; };
export const nm = (o: any) => o?.mk || o?.en || o?.sq || '';

function stored(key: string, fallback: string): string { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
/** Which of several designs of a screen the user picked; remembered per device. */
export function variant(screen: string, fallback = 'a') {
  const s = signal(stored(`variant:${screen}`, fallback));
  return { value: s.asReadonly(), set: (v: string) => { s.set(v); try { localStorage.setItem(`variant:${screen}`, v); } catch {} } };
}

@Injectable({ providedIn: 'root' })
export class Toast {
  items = signal<{ id: number; text: string; kind: string }[]>([]);
  private n = 0;
  show(text: string, kind: 'ok' | 'bad' | '' = '') {
    const id = ++this.n;
    this.items.update((l) => [{ id, text, kind }, ...l].slice(0, 4));
    setTimeout(() => this.drop(id), 6000);
  }
  drop(id: number) { this.items.update((l) => l.filter((x) => x.id !== id)); }
  error(e: unknown) { this.show((e as Error).message, 'bad'); }
}

@Injectable({ providedIn: 'root' })
export class Store {
  me = signal<any>(null);
  boot = signal<any>(null);
  floor = signal<any[]>([]);
  online = signal(true);
  /** bumps on every server event so screens can reload what they show */
  tick = signal(0);
  items = computed<any[]>(() => this.boot()?.menu.items ?? []);
  private es?: EventSource;

  can(p: string) { return !!this.me()?.perms?.includes(p); }
  async load() {
    this.me.set(await api('/api/me'));
    const b = await api('/api/bootstrap');
    this.boot.set(b); this.floor.set(b.floor);
    this.listen();
  }
  async refresh() { this.floor.set(await api('/api/floor')); }
  async logout() { await api('/api/logout', {}); this.es?.close(); this.me.set(null); this.boot.set(null); }
  private listen() {
    this.es?.close();
    this.es = new EventSource('/api/events');
    let timer: any;
    const bump = () => { clearTimeout(timer); timer = setTimeout(async () => { try { await this.refresh(); this.tick.update((n) => n + 1); } catch {} }, 250); };
    this.es.onopen = () => this.online.set(true);
    this.es.onerror = () => this.online.set(false);
    for (const t of ['order', 'lines', 'call', 'session', 'floor', 'payment', 'reservation', 'presence', 'void', 'print']) this.es.addEventListener(t, bump);
    this.es.addEventListener('menu', async () => { try { const b = await api('/api/bootstrap'); this.boot.set(b); bump(); } catch {} });
  }
}

/** Resize in the browser before upload so photos stay small on mobile data. */
export function shrinkImage(file: File, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}
export const readDataUrl = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.onerror = rej; r.readAsDataURL(f); });

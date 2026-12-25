// Delivery, messages, staff and the change log.
import { Component, effect, inject, signal } from '@angular/core';
import { Store, Toast, api, den, hm, nm, variant } from '../core';
import { Variants } from '../variants';

const when = (ts: number) => new Date(ts).toLocaleString('mk-MK', { hourCycle: 'h23', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

@Component({
  selector: 'app-delivery',
  template: `
  <div class="kds">@for (s of open(); track s.id) {
    <div class="tk" [class.warn]="!s.ready"><div class="h"><span>{{ s.table }} #{{ s.externalRef }}</span><span>{{ den(s.total) }}</span></div>
      @for (o of s.orders; track o.id) { @for (l of o.lines; track l.id) { <div class="li"><b>{{ l.qty }}×</b><span class="grow">{{ l.name }}</span><span class="st" [class]="l.status">{{ l.status === 'ready' ? 'Готово' : 'Се прави' }}</span></div> } }
      <div class="f"><button class="btn grow" [class.p]="s.ready" (click)="handover(s)">Предадено на доставувач</button></div></div>
  } @empty { <p class="muted">Нема отворени достави.</p> }</div>
  <h3>Рачна нарачка</h3>
  <form class="card" style="max-width:640px" (submit)="add($event, ch.value, ext.value)">
    <div class="grid2"><label class="f">Канал<select #ch>@for (c of channels(); track c.code) { <option [value]="c.code">{{ c.name }}</option> }</select></label><label class="f">Број од платформата<input #ext required></label></div>
    <div class="row wrap" style="margin-top:8px">@for (i of store.items(); track i.id) { @if (i.active && i.available) { <button type="button" class="btn s" (click)="pick(i.id)">{{ nm(i.name) }}@if (lines()[i.id]) { <b>×{{ lines()[i.id] }}</b> }</button> } }</div>
    <div class="acts" style="margin-top:10px"><button class="btn p" type="submit" [disabled]="!count()">Испрати во кујна ({{ count() }})</button><button class="btn" type="button" (click)="lines.set({})">Исчисти</button></div>
  </form>`,
})
export class Delivery {
  store = inject(Store);
  private toast = inject(Toast);
  open = signal<any[]>([]); channels = signal<any[]>([]); lines = signal<Record<number, number>>({});
  den = den; nm = nm;
  count = () => Object.values(this.lines()).reduce((a, b) => a + b, 0);
  constructor() { effect(() => { this.store.tick(); this.load(); }); }
  private async load() { try { const d = await api('/api/delivery'); this.open.set(d.open); this.channels.set(d.channels); } catch (e) { this.toast.error(e); } }
  pick(id: number) { this.lines.update((l) => ({ ...l, [id]: (l[id] || 0) + 1 })); }
  async add(e: Event, channel: string, externalId: string) {
    e.preventDefault();
    try {
      await api('/api/delivery/manual', { channel, externalId, lines: Object.entries(this.lines()).map(([itemId, qty]) => ({ itemId: +itemId, qty })) });
      this.lines.set({}); (e.target as HTMLFormElement).reset(); await this.load();
    } catch (err) { this.toast.error(err); }
  }
  async handover(s: any) {
    if (this.store.boot()?.fiscalMode === 'manual' && !confirm('Фискалната сметка е издадена на касата?')) return;
    try {
      const r = await api(`/api/delivery/${s.id}/handover`, { fiscalConfirmed: true });
      this.toast.show(r.closed ? 'Предадено' : `Фискална: ${r.error}`, r.closed ? 'ok' : 'bad'); await this.load();
    } catch (e) { this.toast.error(e); }
  }
}

const KIND: Record<string, string> = { reservation_confirm: 'Потврда', reservation_reminder: 'Потсетник', supplier_order: 'Нарачка', schedule: 'Распоред', shift_summary: 'Извештај', waitlist: 'Листа на чекање' };
@Component({
  selector: 'app-messages',
  template: `
  <p class="muted small">Системот ги пишува пораките, вие ги праќате од својот телефон.</p>
  @for (m of list(); track m.id) {
    <div class="card" style="margin-bottom:10px"><div class="row"><span class="chip">{{ kind[m.kind] || m.kind }}</span><b class="grow">{{ m.to_name }}</b><span class="small muted">{{ when(m.ts) }}</span></div>
      <textarea #body rows="4" [value]="m.body" aria-label="Порака" style="margin:8px 0"></textarea>
      <div class="acts">@for (l of linksOf(m); track l[0]) { <a class="btn s" target="_blank" rel="noopener" [href]="l[1]">{{ l[0] }}</a> }
        <button class="btn s p" (click)="set(m, 'sent', body.value)">Испратено</button><button class="btn s d" (click)="set(m, 'cancelled', body.value)">Не праќај</button></div></div>
  } @empty { <p class="muted">Нема пораки што чекаат.</p> }`,
})
export class Messages {
  private toast = inject(Toast);
  list = signal<any[]>([]);
  kind = KIND; when = when;
  linksOf = (m: any) => Object.entries(m.links as Record<string, string>).filter(([, u]) => u);
  constructor() { this.load(); }
  private async load() { try { this.list.set(await api('/api/outbox')); } catch (e) { this.toast.error(e); } }
  async set(m: any, status: string, body: string) { try { await api(`/api/outbox/${m.id}`, { status, body }, 'PUT'); await this.load(); } catch (e) { this.toast.error(e); } }
}

const ROLE: Record<string, string> = { owner: 'Сопственик', manager: 'Менаџер', waiter: 'Келнер', bar: 'Шанк', kitchen: 'Кујна', storekeeper: 'Магационер', worker: 'Работник' };
@Component({
  selector: 'app-staff',
  template: `
  <form class="card" style="margin-bottom:12px" (submit)="add($event, n.value, p.value, r.value, pin.value)">
    <div class="grid2"><label class="f">Име<input #n required></label><label class="f">Телефон<input #p required inputmode="tel"></label><label class="f">Улога<select #r>@for (x of roles(); track x) { <option [value]="x">{{ role[x] }}</option> }</select></label><label class="f">PIN (4–8 цифри)<input #pin required inputmode="numeric" maxlength="8"></label></div>
    <button class="btn p" type="submit" style="margin-top:8px">Додај вработен</button></form>
  <table class="list"><tbody>@for (u of users(); track u.id) { <tr [style.opacity]="u.active ? 1 : .5"><td><b>{{ u.name }}</b><div class="small muted">{{ u.phone }}</div></td><td>{{ role[u.role] }}</td>
    <td class="r">@if (u.id !== store.me().id && roles().includes(u.role)) { <button class="btn s" (click)="newPin(u)">Нов PIN</button> <button class="btn s" [class.d]="u.active" (click)="toggle(u)">{{ u.active ? 'Деактивирај' : 'Активирај' }}</button> }</td></tr> }</tbody></table>`,
})
export class Staff {
  store = inject(Store);
  private toast = inject(Toast);
  users = signal<any[]>([]);
  role = ROLE;
  roles = () => (this.store.me().role === 'owner' ? Object.keys(ROLE) : ['waiter', 'bar', 'kitchen', 'storekeeper', 'worker']);
  constructor() { this.load(); }
  private async load() { try { this.users.set(await api('/api/users')); } catch (e) { this.toast.error(e); } }
  private async run(fn: () => Promise<unknown>) { try { await fn(); await this.load(); this.toast.show('Зачувано', 'ok'); } catch (e) { this.toast.error(e); } }
  add(e: Event, name: string, phone: string, role: string, pin: string) { e.preventDefault(); this.run(async () => { await api('/api/users', { name, phone, role, pin }); (e.target as HTMLFormElement).reset(); }); }
  toggle(u: any) { this.run(() => api(`/api/users/${u.id}`, { active: !u.active }, 'PUT')); }
  newPin(u: any) { const pin = prompt(`Нов PIN за ${u.name} (4–8 цифри):`); if (pin) this.run(() => api(`/api/users/${u.id}`, { pin }, 'PUT')); }
}

const ACTION: Record<string, string> = { 'line.void': 'Сторно', 'table.close': 'Затворена маса', 'table.open': 'Отворена маса', 'item.price': 'Промена на цена', 'waste.create': 'Отпис', payment: 'Наплата', 'payment.refund': 'Поврат', login: 'Најава' };
@Component({
  selector: 'app-audit', imports: [Variants],
  template: `
  <app-variants [options]="[['a','Табела'],['b','Само сомнителното']]" [value]="view.value()" (pick)="view.set($event)" />
  @if (view.value() === 'b') { <p class="muted small">Сторна, поврати, отпис и промени на цени: она што сопственикот најчесто сака да го провери.</p> }
  <table class="list"><tbody>@for (r of shown(); track r.id) { <tr><td class="small">{{ when(r.ts) }}</td><td>{{ r.user_name || 'гостин / систем' }}</td><td><b>{{ action[r.action] || r.action }}</b></td><td class="small muted">{{ detail(r) }}</td></tr> }</tbody></table>`,
})
export class Audit {
  private toast = inject(Toast);
  view = variant('audit');
  rows = signal<any[]>([]);
  action = ACTION; when = when;
  shown = () => (this.view.value() === 'a' ? this.rows() : this.rows().filter((r) => /void|refund|waste|price|count|attendance\.correct/.test(r.action)));
  detail = (r: any) => (r.detail ? Object.entries(r.detail).filter(([, v]) => typeof v !== 'object').map(([k, v]) => `${k}: ${v}`).join(' · ').slice(0, 140) : '');
  constructor() { api('/api/audit').then((x) => this.rows.set(x)).catch((e) => this.toast.error(e)); }
}
export { hm };

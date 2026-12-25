import { Component, computed, effect, inject, signal } from '@angular/core';
import { ApiError, Store, Toast, api, hm, variant } from '../core';
import { Variants } from '../variants';

const ST: Record<string, string> = { pending: 'Барање', confirmed: 'Потврдена', seated: 'Седнати', done: 'Завршена', cancelled: 'Откажана', no_show: 'Не дојдоа' };

@Component({
  selector: 'app-reservations', imports: [Variants],
  template: `
  <app-variants [options]="[['a','Агенда'],['b','Временска линија по маса']]" [value]="view.value()" (pick)="view.set($event)" />
  <div class="row wrap" style="margin-bottom:10px">
    <input type="date" [value]="day()" (change)="day.set($any($event.target).value)" style="width:auto" aria-label="Ден">
    <span class="grow"></span>@if (store.can('reservations')) { <button class="btn p" (click)="form.set(!form())">+ Резервација</button> }
  </div>
  @if (form()) {
    <form class="card" (submit)="create($event, n.value, p.value, time.value, g.value, ev.value)" style="margin-bottom:12px">
      <div class="grid3"><label class="f">Име<input #n required></label><label class="f">Телефон<input #p required inputmode="tel"></label><label class="f">Час<input #time type="time" required value="19:00"></label></div>
      <div class="grid3"><label class="f">Гости<input #g type="number" min="1" value="4" required></label><label class="f">Настан (ако е)<input #ev></label><div></div></div>
      <label class="f">Маси</label><div class="checks">@for (t of store.floor(); track t.id) { <label><input type="checkbox" [checked]="picked().includes(t.id)" (change)="pick(t.id)"> {{ t.label }} ({{ t.seats }})</label> }</div>
      @if (warn()) { <div class="alertbox">{{ warn() }}</div> }
      <button class="btn p" type="submit" style="margin-top:8px">Зачувај</button>
    </form>
  }
  @if (view.value() === 'a') {
    <table class="list"><tbody>@for (r of today(); track r.id) {
      <tr [style.opacity]="['cancelled','no_show','done'].includes(r.status) ? .5 : 1"><td><b>{{ hm(r.starts_at) }}</b></td>
        <td><b>{{ r.event_name || r.name }}</b><div class="small muted">{{ r.guests }} гости{{ r.phone ? ' · ' + r.phone : '' }}</div></td>
        <td>@for (t of r.tables; track t.id) { <span class="chip">{{ t.label }}</span> } @empty { <span class="chip warn">без маса</span> }</td>
        <td><span class="chip">{{ status[r.status] }}</span></td>
        <td class="r">@if (store.can('reservations')) {
          @if (r.status === 'pending') { <button class="btn s p" (click)="set(r, 'confirmed')">Потврди</button> }
          @if (r.status === 'pending' || r.status === 'confirmed') { <button class="btn s" (click)="seat(r)">Седнати</button> <button class="btn s d" (click)="set(r, 'cancelled')">Откажи</button> } }</td></tr>
    } @empty { <tr><td class="muted">Нема резервации за овој ден.</td></tr> }</tbody></table>
  } @else {
    <div class="gantt"><div class="grow-row"><span></span><div class="grow-track">@for (h of hours; track h) { <span class="small muted" style="position:absolute" [style.left.%]="pos(h)">{{ h }}:00</span> }</div></div>
      @for (t of store.floor(); track t.id) { <div class="grow-row"><b>{{ t.label }}</b><div class="grow-track">
        @for (r of forTable(t.id); track r.id) { <div class="grow-bar" [style.left.%]="left(r)" [style.width.%]="width(r)" [title]="r.name + ' ' + r.guests">{{ hm(r.starts_at) }} {{ r.event_name || r.name }} · {{ r.guests }}</div> }
      </div></div> }
    </div>
  }`,
})
export class Reservations {
  store = inject(Store);
  private toast = inject(Toast);
  view = variant('reservations');
  list = signal<any[]>([]);
  day = signal(new Date().toLocaleDateString('sv-SE'));
  form = signal(false); warn = signal(''); picked = signal<number[]>([]);
  status = ST; hm = hm;
  hours = [8, 10, 12, 14, 16, 18, 20, 22];
  private dayStart = computed(() => new Date(`${this.day()}T00:00`).getTime());
  today = computed(() => this.list().filter((r) => new Date(r.starts_at).toLocaleDateString('sv-SE') === this.day()));
  constructor() { effect(() => { this.store.tick(); this.day(); this.load(); }); }
  private async load() {
    try { const from = this.dayStart(); this.list.set((await api(`/api/reservations?from=${from}&to=${from + 86400_000}`)).list); } catch (e) { this.toast.error(e); }
  }
  // the timeline runs 08:00–24:00
  pos = (h: number) => ((h - 8) / 16) * 100;
  left = (r: any) => Math.max(0, this.pos((r.starts_at - this.dayStart()) / 3600_000));
  width = (r: any) => Math.min(100 - this.left(r), ((r.ends_at - r.starts_at) / 3600_000 / 16) * 100);
  forTable = (id: number) => this.today().filter((r) => !['cancelled', 'no_show'].includes(r.status) && r.tables.some((t: any) => t.id === id));
  pick(id: number) { this.picked.update((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id])); this.warn.set(''); }
  async create(e: Event, name: string, phone: string, time: string, guests: string, eventName: string) {
    e.preventDefault();
    try {
      await api('/api/reservations', { name, phone, guests: +guests, eventName, startsAt: new Date(`${this.day()}T${time}`).getTime(), tableIds: this.picked() });
      this.form.set(false); this.picked.set([]); this.warn.set(''); this.toast.show('Зачувано', 'ok'); await this.load();
    } catch (err) {
      const x = err as ApiError;
      if (x.code === 'table_conflict') this.warn.set(x.data.conflicts.map((c: any) => `Маса ${c.label}: ${c.event_name || c.name} во ${hm(c.starts_at)}`).join('; '));
      else this.toast.error(x);
    }
  }
  async set(r: any, status: string) { try { await api(`/api/reservations/${r.id}`, { status }, 'PUT'); await this.load(); } catch (e) { this.toast.error(e); } }
  async seat(r: any) { try { await api(`/api/reservations/${r.id}/seat`, {}); await this.store.refresh(); await this.load(); this.toast.show('Масите се отворени', 'ok'); } catch (e) { this.toast.error(e); } }
}

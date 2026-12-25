import { Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { ApiError, Store, Toast, ago, api, den, hm } from '../core';
import { Pay } from './pay';

const LINE: Record<string, string> = { new: 'Ново', accepted: 'Примено', preparing: 'Се готви', ready: 'Готово', served: 'Послужено', void: 'Сторно' };

@Component({
  selector: 'app-table-panel', imports: [Pay],
  template: `
  <div id="modal"><div class="m-bg" (click)="closed.emit()"></div>
  <div class="m-body" role="dialog" aria-modal="true" [attr.aria-label]="'Маса ' + table()?.label">
    <div class="row"><h2 class="grow">Маса {{ table()?.label }}</h2><button class="btn s" (click)="closed.emit()">Затвори</button></div>
    @if (table(); as t) {
      @if (!t.session) {
        @if (t.reservation) { <div class="alertbox">🔖 {{ t.reservation.event || t.reservation.name }} · {{ t.reservation.guests }} гости · {{ hm(t.reservation.startsAt) }}</div> }
        <label class="f">Број на гости</label>
        <div class="row wrap">@for (n of [1,2,3,4,5,6,8]; track n) { <button class="btn" (click)="open(n)">{{ n }}</button> }</div>
        <div class="acts" style="margin-top:12px"><button class="btn p" (click)="open(null)">Отвори маса</button><button class="btn" (click)="order()">+ Нарачка</button></div>
      } @else if (paying()) {
        <app-pay [sessionId]="t.session.id" (done)="closed.emit()" (back)="paying.set(false)" />
      } @else if (detail(); as d) {
        <div class="muted small">Келнер: <b>{{ d.waiter || '—' }}</b> · {{ ago(d.openedAt) }}</div>
        @if (d.billRequested) { <div class="alertbox">🧾 Гостите бараат сметка <button class="btn s" (click)="ack('bill')">Видено</button></div> }
        @if (d.waiterCalled) { <div class="alertbox">🙋 Повикан келнер <button class="btn s" (click)="ack('waiter')">Видено</button></div> }
        <div class="lines">
          @for (o of d.orders; track o.id) {
            <div class="ohead">#{{ o.number }} · {{ hm(o.createdAt) }} · {{ o.source === 'guest' ? '📱 QR' : o.waiter }}</div>
            @for (l of o.lines; track l.id) {
              <div class="ln" [class.void]="l.status === 'void'"><div class="grow"><b>{{ l.qty }}×</b> {{ l.name }}@if (l.note) { <div class="x">{{ l.note }}</div> }</div>
                <span>{{ den(l.qty * l.unitPrice) }}</span><span class="st" [class]="l.status">{{ lineName[l.status] }}</span>
                @if (l.status !== 'void') { <button class="btn s d" (click)="voiding.set(l)" [attr.aria-label]="'Сторно ' + l.name">✕</button> }</div>
            }
          } @empty { <p class="muted">Нема нарачки.</p> }
        </div>
        @if (voiding(); as l) {
          <form class="card" (submit)="doVoid($event, reason.value, pin.value)">
            <b>Сторно: {{ l.name }}</b><label class="f">Причина</label><input #reason required minlength="3">
            <label class="f">PIN на менаџер (ако е потребен)</label><input #pin type="password" inputmode="numeric" maxlength="8">
            <div class="acts" style="margin-top:8px"><button class="btn d" type="submit">Сторнирај</button><button class="btn" type="button" (click)="voiding.set(null)">Откажи</button></div>
          </form>
        }
        <div class="tot"><span>Вкупно</span><span>{{ den(d.total) }}</span></div>
        <div class="acts"><button class="btn p" (click)="order()">+ Нарачка</button>
          @if (ready().length) { <button class="btn" (click)="served()">Послужено ({{ ready().length }})</button> }
          <button class="btn" (click)="paying.set(true)">Наплати / подели</button></div>
      } @else { <p class="muted">Се вчитува…</p> }
    }
  </div></div>`,
})
export class TablePanel {
  tableId = input.required<number>();
  closed = output<void>();
  store = inject(Store);
  private toast = inject(Toast);
  private router = inject(Router);
  table = computed(() => this.store.floor().find((t) => t.id === this.tableId()));
  detail = signal<any>(null);
  paying = signal(false);
  voiding = signal<any>(null);
  lineName = LINE; den = den; hm = hm; ago = ago;
  ready = computed<number[]>(() => (this.detail()?.orders ?? []).flatMap((o: any) => o.lines).filter((l: any) => l.status === 'ready').map((l: any) => l.id));

  constructor() {
    effect(() => { this.store.tick(); const id = this.table()?.session?.id; if (id) this.load(id); else this.detail.set(null); });
  }
  private async load(id: number) { try { this.detail.set(await api(`/api/sessions/${id}`)); } catch (e) { this.toast.error(e); } }
  private async run(fn: () => Promise<unknown>) {
    try { await fn(); await this.store.refresh(); const id = this.table()?.session?.id; if (id) await this.load(id); } catch (e) { this.toast.error(e as ApiError); }
  }
  open(guests: number | null) { this.run(() => api(`/api/tables/${this.tableId()}/open`, { guests })); }
  order() { this.router.navigate(['/order', this.tableId()]); }
  ack(what: string) { this.run(() => api(`/api/sessions/${this.detail().id}/ack`, { what })); }
  served() { this.run(() => api('/api/lines/status', { lineIds: this.ready(), status: 'served' })); }
  doVoid(e: Event, reason: string, approverPin: string) {
    e.preventDefault();
    this.run(async () => { await api(`/api/lines/${this.voiding().id}/void`, { reason, approverPin: approverPin || undefined }); this.voiding.set(null); });
  }
}

import { Component, computed, inject, input, output, signal } from '@angular/core';
import { Store, Toast, api, den } from '../core';

/** Whole bill, by items, equal parts or an amount. Every part gets its own fiscal receipt on the server. */
@Component({
  selector: 'app-pay',
  template: `
  @if (bill(); as b) {
    <div class="row"><span class="grow">Вкупно <b>{{ den(b.total) }}</b>@if (b.paid) { · платено {{ den(b.paid) }} }</span><span class="tot" style="margin:0">{{ den(b.remaining) }}</span></div>
    <div class="cats" style="margin-top:8px">@for (m of modes; track m[0]) { <button [class.on]="mode() === m[0]" (click)="mode.set(m[0])">{{ m[1] }}</button> }</div>
    @if (mode() === 'items') {
      @for (l of openLines(); track l.id) { <div class="cl"><span class="grow">{{ l.name }} · {{ den(l.unitPrice) }}</span>
        <span class="stepper"><button (click)="step(l, -1)" aria-label="Помалку">−</button><b>{{ picked()[l.id] || 0 }}/{{ l.openQty }}</b><button (click)="step(l, 1)" aria-label="Повеќе">+</button></span></div> }
    }
    @if (mode() === 'equal') { <div class="stepper">Делови <button (click)="parts.set(max(paidParts() + 1, parts() - 1, 2))">−</button><b>{{ parts() }}</b><button (click)="parts.set(min(20, parts() + 1))">+</button><span class="muted">дел {{ paidParts() + 1 }}</span></div> }
    @if (mode() === 'amount') { <label class="f">Износ</label><input type="number" min="1" [max]="b.remaining" (input)="custom.set(+$any($event.target).value)"> }
    <label class="f">Бакшиш (ден.)</label><input type="number" min="0" [value]="tip()" (input)="tip.set(+$any($event.target).value)">
    @if (store.boot()?.fiscalMode === 'manual') { <label class="row small" style="margin-top:8px"><input type="checkbox" (change)="fiscal.set($any($event.target).checked)"> Фискалната сметка е издадена на касата</label> }
    <div class="tot"><span>Сега се наплатува</span><span>{{ den(amount()) }}</span></div>
    <div class="acts"><button class="btn p" [disabled]="busy() || !amount()" (click)="pay('cash')">Готовина</button><button class="btn p" [disabled]="busy() || !amount()" (click)="pay('card')">Картичка</button><button class="btn" (click)="back.emit()">Назад</button></div>
    @for (p of b.payments; track p.id) { <div class="small muted">{{ den(p.amount) }} · {{ p.method }} · {{ p.fiscalNo || 'без фискална!' }}</div> }
  } @else { <p class="muted">Се вчитува…</p> }`,
})
export class Pay {
  sessionId = input.required<number>();
  done = output<void>();
  back = output<void>();
  store = inject(Store);
  private toast = inject(Toast);
  bill = signal<any>(null);
  mode = signal('all'); parts = signal(2); paidParts = signal(0); custom = signal(0); tip = signal(0); fiscal = signal(false); busy = signal(false);
  picked = signal<Record<number, number>>({});
  modes: [string, string][] = [['all', 'Цела'], ['items', 'По ставки'], ['equal', 'Еднакво'], ['amount', 'Износ']];
  den = den; max = Math.max; min = Math.min;
  openLines = computed<any[]>(() => (this.bill()?.lines ?? []).filter((l: any) => l.openQty > 0));
  amount = computed(() => {
    const b = this.bill(); if (!b) return 0;
    const n = this.mode() === 'all' ? b.remaining : this.mode() === 'equal' ? Math.ceil(b.remaining / Math.max(1, this.parts() - this.paidParts()))
      : this.mode() === 'items' ? this.openLines().reduce((s, l) => s + (this.picked()[l.id] || 0) * l.unitPrice, 0) : this.custom();
    return Math.min(b.remaining, Math.max(0, n));
  });
  ngOnInit() { this.load(); }
  private async load() { try { this.bill.set(await api(`/api/sessions/${this.sessionId()}/bill`)); } catch (e) { this.toast.error(e); } }
  step(l: any, d: number) { this.picked.update((p) => ({ ...p, [l.id]: Math.max(0, Math.min(l.openQty, (p[l.id] || 0) + d)) })); }
  async pay(method: 'cash' | 'card') {
    this.busy.set(true);
    const body: any = { method, tip: this.tip(), fiscalConfirmed: this.fiscal() };
    if (this.mode() === 'items') body.lines = Object.entries(this.picked()).filter(([, q]) => q > 0).map(([lineId, qty]) => ({ lineId: +lineId, qty }));
    else body.amount = this.amount();
    try {
      const r = await api(`/api/sessions/${this.sessionId()}/pay`, body);
      if (r.fiscal !== 'ok') this.toast.show(r.error === 'fiscal_confirm_required' ? 'Потврдете ја фискалната сметка.' : `Фискалната не успеа: ${r.error}`, 'bad');
      else if (r.closed) { this.toast.show('Масата е наплатена и затворена.', 'ok'); await this.store.refresh(); this.done.emit(); return; }
      else { if (this.mode() === 'equal') this.paidParts.update((n) => n + 1); this.picked.set({}); this.tip.set(0); }
      await this.load();
    } catch (e) { this.toast.error(e); await this.load(); }
    this.busy.set(false);
  }
}

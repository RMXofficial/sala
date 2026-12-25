import { Component, computed, effect, inject, signal } from '@angular/core';
import { Store, Toast, api, den, variant } from '../core';
import { Variants } from '../variants';

@Component({
  selector: 'app-reports', imports: [Variants],
  template: `
  <app-variants [options]="[['a','Бројки'],['b','Накратко со зборови']]" [value]="view.value()" (pick)="view.set($event)" />
  <div class="cats">@for (p of periods; track p[0]) { <button [class.on]="period() === p[0]" (click)="period.set(p[0])">{{ p[1] }}</button> }</div>
  @if (d(); as d) {
    @if (view.value() === 'a') {
      <div class="cards">
        <div class="card"><div class="muted small">Промет</div><div class="v">{{ den(d.current.revenue) }}</div><div class="small muted">претходно {{ den(d.previous.revenue) }}</div></div>
        <div class="card"><div class="muted small">Сметки</div><div class="v">{{ d.current.bills }}</div><div class="small muted">просек {{ den(d.current.avg) }}</div></div>
        <div class="card"><div class="muted small">Бакшиш</div><div class="v">{{ den(d.current.tips) }}</div></div>
        @if (d.voids) { <div class="card"><div class="muted small">Сторна</div><div class="v">{{ den(d.voids.value) }}</div><div class="small muted">отпис {{ den(d.waste.value) }}</div></div> }
      </div>
      @if (d.top) { <table class="list"><thead><tr><th>Најпродавани</th><th class="r">Кол.</th><th class="r">Промет</th></tr></thead><tbody>
        @for (t of d.top; track t.name) { <tr><td>{{ t.name }}<div style="height:5px;border-radius:3px;background:var(--accent)" [style.width.%]="t.revenue / d.top[0].revenue * 100"></div></td><td class="r">{{ t.qty }}</td><td class="r">{{ den(t.revenue) }}</td></tr> }</tbody></table> }
    } @else {
      <div class="card" style="font-size:18px;max-width:640px">@for (s of story(); track s) { <p>{{ s }}</p> }</div>
    }
  } @else { <p class="muted">Се вчитува…</p> }`,
})
export class Reports {
  store = inject(Store);
  private toast = inject(Toast);
  view = variant('reports');
  period = signal('today');
  d = signal<any>(null);
  periods: [string, string][] = [['today', 'Денес'], ['yesterday', 'Вчера'], ['week', 'Неделава'], ['month', 'Месецов']];
  den = den;
  constructor() { effect(() => { this.store.tick(); const p = this.period(); api(`/api/reports/dashboard?period=${p}`).then((x) => this.d.set(x)).catch((e) => this.toast.error(e)); }); }
  story = computed<string[]>(() => {
    const d = this.d(); if (!d) return [];
    const out = [`Прометот е ${den(d.current.revenue)} од ${d.current.bills} сметки, просечно ${den(d.current.avg)}`];
    if (d.change != null) out.push(d.change >= 0 ? `Тоа е ${d.change}% повеќе од претходниот ист период.` : `Тоа е ${-d.change}% помалку од претходниот ист период.`);
    if (d.top?.length) out.push(`Најмногу носи „${d.top[0].name}“ (${d.top[0].qty} пати).`);
    if (d.voids?.count) out.push(`Има ${d.voids.count} сторна во вредност од ${den(d.voids.value)}. Вреди да се погледнат во дневникот.`);
    if (d.alerts?.length) out.push(`Чекаат ${d.alerts.length} аларми.`);
    return out;
  });
}

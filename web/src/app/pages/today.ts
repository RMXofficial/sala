import { Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Store, Toast, api, hm, variant } from '../core';
import { Variants } from '../variants';

interface Todo { n: number; text: string; detail: string; link?: string; href?: string }

@Component({
  selector: 'app-today', imports: [Variants, RouterLink],
  template: `
  <app-variants [options]="[['a','Листа за прав ден'],['b','Картички']]" [value]="view.value()" (pick)="view.set($event)" />
  @if (d(); as d) {
    @if (view.value() === 'a') {
      <table class="list"><tbody>@for (t of todo(); track t.text) { <tr><td style="font-size:22px;font-weight:800;width:60px">{{ t.n }}</td><td><b>{{ t.text }}</b><div class="small muted">{{ t.detail }}</div></td>
        <td class="r">@if (t.link) { <a class="btn s" [routerLink]="t.link">Отвори</a> } @else { <a class="btn s" [href]="t.href">Отвори ↗</a> }</td></tr> }
        @empty { <tr><td class="muted">Ништо не чека. Добар ден.</td></tr> }</tbody></table>
    } @else {
      <div class="cards">
        <div class="card"><div class="muted small">Резервации денес</div><div class="v">{{ d.reservations.count }}</div><div class="small muted">{{ d.reservations.guests }} гости</div></div>
        <div class="card"><div class="muted small">Сега на работа</div><div class="v">{{ d.onShift.length }}</div><div class="small muted">по распоред {{ d.scheduled }}</div></div>
        <div class="card"><div class="muted small">Под минимум</div><div class="v">{{ d.lowStock.length }}</div><div class="small muted">{{ d.lowStock.join(', ') }}</div></div>
        <div class="card"><div class="muted small">Оцена од гости (30 дена)</div><div class="v">{{ d.feedback.average ?? '—' }}</div><div class="small muted">{{ d.feedback.count }} оцени</div></div>
      </div>
    }
    <h3>Што велат гостите</h3>
    @for (f of d.feedback.list; track f.id) { <div class="card" style="margin-bottom:8px"><b [style.color]="f.rating <= 2 ? 'var(--bad)' : 'inherit'">{{ stars(f.rating) }}</b> <span class="small muted">маса {{ f.table_label }} · {{ hm(f.ts) }}</span><div>{{ f.comment }}</div></div> }
    @empty { <p class="muted">Уште нема оцени. Гостинот оценува од QR менито, по нарачка.</p> }
    @if (store.can('venue')) { <div class="vbar"><span class="lbl">Како гостинот оценува:</span><button [class.on]="d.feedbackStyle === 'stars'" (click)="style('stars')">Ѕвезди</button><button [class.on]="d.feedbackStyle === 'faces'" (click)="style('faces')">Лица</button></div> }
  } @else { <p class="muted">Се вчитува…</p> }`,
})
export class Today {
  store = inject(Store);
  private toast = inject(Toast);
  view = variant('today');
  d = signal<any>(null);
  hm = hm;
  stars = (n: number) => '★'.repeat(n) + '☆'.repeat(5 - n);
  todo = computed<Todo[]>(() => {
    const d = this.d(); if (!d) return [];
    return [
      { n: d.reservations.pending, text: 'Резервации чекаат потврда', detail: `Денес: ${d.reservations.count} резервации, ${d.reservations.guests} гости`, link: '/reservations' },
      { n: d.suppliersToOrder.length, text: 'Нарачки до добавувачи', detail: d.suppliersToOrder.join(', '), link: '/stock' },
      { n: d.lowStock.length, text: 'Суровини под минимум', detail: d.lowStock.join(', '), link: '/stock' },
      { n: d.unfilled, text: 'Непополнети смени денес', detail: `${d.scheduled} распоредени`, href: '/app#shifts' },
      { n: d.wasteToApprove, text: 'Отпис за одобрување', detail: '', href: '/app#stock' },
      { n: d.absencesToApprove, text: 'Барања за отсуство', detail: '', href: '/app#shifts' },
      { n: d.messages, text: 'Пораки за праќање', detail: '', href: '/app#messages' },
      { n: d.alarms, text: 'Непрегледани аларми', detail: '', href: '/app#reports' },
    ].filter((t) => t.n > 0);
  });
  constructor() { effect(() => { this.store.tick(); this.load(); }); }
  private async load() { try { this.d.set(await api('/api/briefing')); } catch (e) { this.toast.error(e); } }
  async style(feedbackStyle: string) { try { await api('/api/settings', { feedbackStyle }, 'PUT'); await this.load(); } catch (e) { this.toast.error(e); } }
}

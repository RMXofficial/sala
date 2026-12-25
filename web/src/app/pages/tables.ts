import { Component, computed, inject, signal } from '@angular/core';
import { Store, ago, den, hm, variant } from '../core';
import { Variants } from '../variants';
import { TablePanel } from './table-panel';
import { Waitlist } from './waitlist';

export const STATUS: Record<string, string> = { free: 'Слободна', occupied: 'Зафатена', waiting: 'Чека нарачка', bill: 'Чека сметка', reserved: 'Резервирана' };

@Component({
  selector: 'app-tables', imports: [Variants, TablePanel, Waitlist],
  template: `
  <app-waitlist />
  <app-variants [options]="[['a','Плочки'],['b','Листа по итност'],['c','План']]" [value]="view.value()" (pick)="view.set($event)" />
  <div class="legend">@for (s of statuses; track s[0]) { <span><i [style.background]="'var(--' + css(s[0]) + ')'" [style.border-color]="'var(--' + css(s[0]) + '-b)'"></i>{{ s[1] }} {{ count(s[0]) }}</span> }</div>

  @switch (view.value()) {
    @case ('a') {
      @for (z of zones(); track z) { <div class="zone"><h3>{{ z }}</h3><div class="tgrid">
        @for (t of inZone(z); track t.id) {
          <button class="t" [class]="t.status" (click)="selected.set(t.id)">
            @if (t.session?.billRequested) { <span class="badge">🧾</span> } @else if (t.session?.waiterCalled) { <span class="badge">🙋</span> } @else if (t.session?.ready) { <span class="badge ok">{{ t.session.ready }}</span> }
            <div class="l">{{ t.label }}</div>
            @if (t.session) { <div class="a">{{ den(t.session.total) }}</div><div class="s">{{ t.session.waiter || '—' }} · {{ ago(t.session.openedAt) }}</div> }
            @else if (t.reservation) { <div class="s">🔖 {{ hm(t.reservation.startsAt) }} · {{ t.reservation.event || t.reservation.name }}</div> }
            @else { <div class="s">{{ t.seats }} места</div> }
          </button>
        }
      </div></div> }
    }
    @case ('b') {
      <table class="list"><tbody>
        @for (t of urgent(); track t.id) {
          <tr (click)="selected.set(t.id)" style="cursor:pointer">
            <td><button class="btn s" (click)="selected.set(t.id)">Маса {{ t.label }}</button></td>
            <td><b>{{ reason(t) }}</b><div class="small muted">{{ t.zone }}</div></td>
            <td class="small">{{ t.session ? (t.session.waiter || '—') + ' · ' + ago(t.session.openedAt) : '' }}</td>
            <td class="r">{{ t.session ? den(t.session.total) : '' }}</td>
          </tr>
        } @empty { <tr><td class="muted">Сите маси се слободни.</td></tr> }
      </tbody></table>
      <p class="muted small">Најитните се први: сметка, повик, готова нарачка, долго чекање.</p>
    }
    @case ('c') {
      <div class="cats">@for (z of zones(); track z) { <button [class.on]="zone() === z" (click)="zonePick.set(z)">{{ z }}</button> }</div>
      <div class="plan"><div style="position:relative;width:700px;height:520px">
        @for (t of inZone(zone()); track t.id) {
          <button class="t" [class]="t.status + ' ' + t.shape" [style.left.px]="t.x" [style.top.px]="t.y" [style.width.px]="t.w" [style.height.px]="t.h" (click)="selected.set(t.id)">
            <div class="l">{{ t.label }}</div><div class="s">{{ t.session ? den(t.session.total) : t.seats + ' места' }}</div></button>
        }
      </div></div>
    }
  }
  @if (selected(); as id) { <app-table-panel [tableId]="id" (closed)="selected.set(0)" /> }`,
})
export class Tables {
  store = inject(Store);
  view = variant('tables');
  selected = signal(0);
  zonePick = signal('');
  statuses = Object.entries(STATUS);
  den = den; hm = hm; ago = ago;
  zones = computed<string[]>(() => [...new Set(this.store.floor().map((t) => t.zone as string))]);
  zone = computed(() => this.zonePick() || this.zones()[0] || '');
  inZone = (z: string) => this.store.floor().filter((t) => t.zone === z);
  css = (s: string) => ({ free: 'free', occupied: 'occ', waiting: 'wait', bill: 'bill', reserved: 'res' })[s]!;
  count = (s: string) => this.store.floor().filter((t) => t.status === s).length;
  private rank = (t: any) => t.session?.billRequested ? 0 : t.session?.waiterCalled ? 1 : t.session?.ready ? 2 : t.status === 'waiting' ? 3 : t.session ? 4 : 5;
  urgent = computed(() => this.store.floor().filter((t) => t.session || t.reservation)
    .sort((a, b) => this.rank(a) - this.rank(b) || (a.session?.openedAt ?? 9e15) - (b.session?.openedAt ?? 9e15)));
  reason = (t: any) => t.session?.billRequested ? '🧾 Бара сметка' : t.session?.waiterCalled ? '🙋 Вика келнер' : t.session?.ready ? `✅ Готово: ${t.session.ready}`
    : t.status === 'waiting' ? '⏳ Чека нарачка' : t.session ? 'Зафатена' : `🔖 Резервирана ${hm(t.reservation.startsAt)}`;
}

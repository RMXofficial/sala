import { Component, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { Store, Toast, api, hm, variant } from '../core';
import { Variants } from '../variants';

@Component({
  selector: 'app-kds', imports: [Variants],
  template: `
  <app-variants [options]="[['a','Билети'],['b','Колони по статус'],['c','Збирно по јадење']]" [value]="view.value()" (pick)="view.set($event)" />
  <div class="cats"><button [class.on]="!station()" (click)="station.set(0)">Сите</button>@for (s of store.boot()?.stations; track s.id) { <button [class.on]="station() === s.id" (click)="station.set(s.id)">{{ s.name }}</button> }</div>
  @switch (view.value()) {
    @case ('a') {
      <div class="kds">@for (t of tickets(); track t.key) {
        <div class="tk" [class.late]="late(t)"><div class="h"><span>Маса {{ t.table }} #{{ t.number }}</span><span class="tm">{{ age(t) }}</span></div>
          @for (l of t.lines; track l.id) { <button class="li" [class.ready]="l.status === 'ready'" (click)="move([l.id], l.status === 'preparing' ? 'ready' : 'preparing')"><b>{{ l.qty }}×</b><span class="grow">{{ l.name }}@if (l.mods.length || l.note) { <div class="x">{{ l.mods.join(', ') }} {{ l.note }}</div> }</span></button> }
          <div class="f">@if (open(t).length) { <button class="btn p grow" (click)="move(open(t), 'ready')">Готово</button> }</div></div>
      } @empty { <p class="muted">Нема активни нарачки.</p> }</div>
    }
    @case ('b') {
      <div class="kanban">@for (c of columns; track c[0]) { <div class="kcol"><b>{{ c[1] }} ({{ byStatus(c[0]).length }})</b>
        @for (x of byStatus(c[0]); track x.id) { <button class="kcard" [class.late]="late(x.t)" (click)="advance(x)" [disabled]="x.status === 'ready'">
          <b>{{ x.qty }}× {{ x.name }}</b><div class="small muted">Маса {{ x.t.table }} · {{ age(x.t) }} {{ x.note }}</div></button> }</div> }</div>
      <p class="muted small">Клик на картичка ја поместува во следната колона.</p>
    }
    @case ('c') {
      <table class="list"><tbody>@for (g of totals(); track g.name) { <tr><td style="font-size:22px;font-weight:800">{{ g.qty }}×</td><td><b>{{ g.name }}</b><div class="small muted">Маси: {{ g.tables }}</div></td>
        <td class="small">најстаро {{ g.oldest }}</td><td class="r"><button class="btn p" (click)="move(g.ids, 'ready')">Сè готово</button></td></tr> } @empty { <tr><td class="muted">Нема што да се подготви.</td></tr> }</tbody></table>
      <p class="muted small">За готвење на повеќе исти порции одеднаш.</p>
    }
  }`,
})
export class Kds {
  store = inject(Store);
  private toast = inject(Toast);
  view = variant('kds');
  station = signal(0);
  tickets = signal<any[]>([]);
  now = signal(Date.now());
  columns: [string, string][] = [['new', 'Ново'], ['preparing', 'Се готви'], ['ready', 'Готово']];
  hm = hm;
  constructor() {
    effect(() => { this.store.tick(); this.station(); this.load(); });
    const t = setInterval(() => this.now.set(Date.now()), 1000);
    inject(DestroyRef).onDestroy(() => clearInterval(t));
  }
  private async load() { try { this.tickets.set(await api(`/api/kds?station=${this.station()}`)); } catch (e) { this.toast.error(e); } }
  lines = computed(() => this.tickets().flatMap((t) => t.lines.map((l: any) => ({ ...l, t }))));
  byStatus = (s: string) => this.lines().filter((l) => (l.status === 'accepted' ? 'new' : l.status) === s);
  totals = computed(() => {
    const m = new Map<string, any>();
    for (const l of this.lines().filter((x) => x.status !== 'ready')) {
      const key = l.name + l.mods.join() + (l.note || '');
      const g = m.get(key) ?? { name: [l.name, ...l.mods, l.note].filter(Boolean).join(' · '), qty: 0, ids: [], tableSet: new Set(), first: l.t.createdAt };
      g.qty += l.qty; g.ids.push(l.id); g.tableSet.add(l.t.table); g.first = Math.min(g.first, l.t.createdAt); m.set(key, g);
    }
    return [...m.values()].sort((a, b) => a.first - b.first).map((g) => ({ ...g, tables: [...g.tableSet].join(', '), oldest: this.clock(g.first) }));
  });
  private clock(from: number) { const s = Math.max(0, Math.floor((this.now() - from) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
  age = (t: any) => this.clock(t.createdAt);
  late = (t: any) => this.now() - t.createdAt > (this.store.boot()?.stations.find((s: any) => s.id === t.stationId)?.late_minutes || 15) * 60000 && this.open(t).length > 0;
  open = (t: any): number[] => t.lines.filter((l: any) => l.status !== 'ready').map((l: any) => l.id);
  advance(x: any) { if (x.status !== 'ready') this.move([x.id], x.status === 'preparing' ? 'ready' : 'preparing'); }
  async move(ids: number[], status: string) { try { await api('/api/lines/status', { lineIds: ids, status }); await this.load(); } catch (e) { this.toast.error(e); } }
}

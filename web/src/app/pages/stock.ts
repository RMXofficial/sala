import { Component, computed, effect, inject, signal } from '@angular/core';
import { Store, Toast, api, den } from '../core';

@Component({
  selector: 'app-stock',
  template: `
  <h3 style="margin-top:0">Предлог-нарачки</h3>
  <p class="muted small">Трите начини резервациите да влијаат на нарачката. Изберете и споредете; „Постави како стандарден“ важи и за класичната апликација.</p>
  <div class="vbar">@for (m of modeList(); track m[0]) { <button [class.on]="mode() === m[0]" (click)="mode.set(m[0])">{{ m[1] }}</button> }
    @if (store.can('venue') && mode() !== saved()) { <button class="btn s p" (click)="makeDefault()">Постави како стандарден</button> }</div>
  @for (s of suggestions(); track s.supplier.id) {
    <div class="card" style="margin-bottom:10px"><div class="row"><b class="grow">{{ s.supplier.name }}</b><span class="muted small">покрива {{ s.days }} дена</span></div>
      @if (s.reservedGuests) { <div class="small" style="color:var(--res-b)">🔖 {{ s.reservedGuests }} резервирани гости ({{ s.eventGuests }} од настани/големи групи)</div> }
      <table class="list" style="margin:8px 0"><tbody>@for (l of s.lines; track l.ingredientId) { <tr><td>{{ l.name }}</td>
        <td class="small muted">залиха {{ l.stock }} · мин {{ l.minStock }} · дневно {{ l.daily }}@if (l.extra > 0) { · <b style="color:var(--res-b)">+{{ l.extra }} за резервации</b> }</td>
        <td class="r"><b>{{ l.packs ? l.packs + ' ' + (l.packName || 'пак.') : l.qty + ' ' + unit(l.unit) }}</b></td></tr> }</tbody></table>
      <textarea #msg [value]="s.message" [rows]="s.lines.length + 4" aria-label="Порака"></textarea>
      <div class="acts" style="margin-top:6px"><button class="btn p" (click)="draft(s.supplier.id, msg.value)">Подготви за праќање</button></div>
    </div>
  } @empty { <div class="card muted">Нема што да се нарача.</div> }
  @for (l of links(); track l[0]) { <a class="btn" style="margin-right:6px" target="_blank" rel="noopener" [href]="l[1]">{{ l[0] }}</a> }
  <h3>Залиха</h3>
  <input placeholder="Барај суровина" (input)="q.set($any($event.target).value.toLowerCase())" style="max-width:260px;margin-bottom:8px">
  <table class="list"><thead><tr><th>Суровина</th><th class="r">Има</th><th class="r">Мин.</th><th class="r">Вредност</th></tr></thead>
    <tbody>@for (i of levels(); track i.id) { <tr [style.background]="i.low ? 'var(--bad-soft)' : null"><td>{{ i.name }}</td><td class="r">{{ i.total }} {{ unit(i.unit) }}</td><td class="r">{{ i.minStock }}</td><td class="r">{{ den(i.value) }}</td></tr> }</tbody></table>`,
})
export class Stock {
  store = inject(Store);
  private toast = inject(Toast);
  modes = signal<Record<string, string>>({});
  modeList = computed(() => Object.entries(this.modes()));
  mode = signal(''); saved = signal(''); q = signal('');
  suggestions = signal<any[]>([]);
  all = signal<any[]>([]);
  links = signal<[string, string][]>([]);
  levels = computed(() => this.all().filter((i) => i.name.toLowerCase().includes(this.q())));
  den = den;
  unit = (u: string) => (u === 'pc' ? 'ком' : u);
  constructor() {
    api('/api/supplier-orders/modes').then((m) => { this.modes.set(m.modes); this.saved.set(m.current); this.mode.set(m.current); }).catch((e) => this.toast.error(e));
    effect(() => { this.store.tick(); const m = this.mode(); if (m) this.load(m); });
  }
  private async load(mode: string) {
    try { this.suggestions.set(await api(`/api/supplier-orders?mode=${mode}`)); this.all.set((await api('/api/stock')).levels); } catch (e) { this.toast.error(e); }
  }
  async draft(supplierId: number, message: string) {
    try {
      const m = await api('/api/supplier-orders/draft', { supplierId, message });
      this.links.set(Object.entries(m.links as Record<string, string>).filter(([, u]) => u));
      this.toast.show('Пораката е подготвена. Изберете како да ја пратите.', 'ok');
    } catch (e) { this.toast.error(e); }
  }
  async makeDefault() { try { await api('/api/settings', { forecastMode: this.mode() }, 'PUT'); this.saved.set(this.mode()); this.toast.show('Зачувано', 'ok'); } catch (e) { this.toast.error(e); } }
}

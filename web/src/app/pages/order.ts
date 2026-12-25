import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { ApiError, Store, Toast, api, den, nm, variant } from '../core';
import { Variants } from '../variants';

interface Line { itemId: number; qty: number; mods: string[]; note: string }

@Component({
  selector: 'app-order', imports: [Variants],
  template: `
  <app-variants [options]="[['a','Плочки'],['b','Листа со бројач'],['c','Брзо барање']]" [value]="view.value()" (pick)="view.set($event)" />
  <div class="row" style="margin-bottom:10px"><button class="btn" (click)="leave()">←</button><h2 class="grow" style="margin:0">Маса {{ table()?.label }}</h2></div>
  <div class="composer"><div>
    @if (view.value() === 'c') {
      <input placeholder="Напишете дел од името… (Enter го додава првиот)" [value]="q()" (input)="q.set($any($event.target).value)" (keydown.enter)="addFirst()" autofocus>
      <table class="list" style="margin-top:8px"><tbody>@for (i of found(); track i.id) { <tr><td>{{ nm(i.name) }}</td><td class="r">{{ den(price(i)) }}</td><td class="r"><button class="btn s p" [disabled]="!i.available" (click)="add(i)">{{ i.available ? '+' : 'нема' }}</button></td></tr> }</tbody></table>
      @if (!q()) { <h3>Најчесто нарачувани</h3><div class="row wrap">@for (i of favourites(); track i.id) { <button class="btn" (click)="add(i)">{{ nm(i.name) }}</button> }</div> }
    } @else {
      <div class="cats">@for (c of categories(); track c.id) { <button [class.on]="cat() === c.id" (click)="catPick.set(c.id)">{{ nm(c.name) }}</button> }</div>
      @if (view.value() === 'a') {
        <div class="igrid">@for (i of inCat(); track i.id) { <button class="ib" [disabled]="!i.available" (click)="add(i)">@if (qty(i.id)) { <span class="q">{{ qty(i.id) }}</span> }<div>{{ nm(i.name) }}</div><div class="p">{{ i.available ? den(price(i)) : 'Потрошено' }}</div></button> }</div>
      } @else {
        @for (i of inCat(); track i.id) { <div class="cl"><span class="grow">{{ nm(i.name) }} <span class="muted small">{{ den(price(i)) }}</span></span>
          <span class="stepper"><button (click)="remove(i.id)" [disabled]="!qty(i.id)" aria-label="Помалку">−</button><b>{{ qty(i.id) }}</b><button (click)="add(i)" [disabled]="!i.available" aria-label="Повеќе">+</button></span></div> }
      }
    }
  </div>
  <div class="cart"><b>Нарачка</b>
    @for (l of lines(); track $index; let n = $index) {
      <div class="cl"><span class="stepper"><button (click)="change(n, -1)">−</button><b>{{ l.qty }}</b><button (click)="change(n, 1)">+</button></span>
        <div class="grow">{{ nm(item(l.itemId)?.name) }}
          <div class="row wrap">@for (m of item(l.itemId)?.modifiers; track m.id) { <button class="btn s" [class.p]="l.mods.includes(m.id)" (click)="toggle(n, m.id)">{{ nm(m.name) }}</button> }</div>
          <input class="small" placeholder="забелешка" [value]="l.note" (change)="note(n, $any($event.target).value)"></div></div>
    } @empty { <p class="muted small">Додадете артикл.</p> }
    <div class="tot" style="font-size:17px"><span>Вкупно</span><span>{{ den(total()) }}</span></div>
    <button class="btn p" style="width:100%" [disabled]="!lines().length || busy()" (click)="send()">Испрати</button>
  </div></div>`,
})
export class Order {
  store = inject(Store);
  private toast = inject(Toast);
  private router = inject(Router);
  private tableId = +inject(ActivatedRoute).snapshot.paramMap.get('table')!;
  view = variant('order');
  lines = signal<Line[]>([]);
  q = signal(''); busy = signal(false); catPick = signal(0);
  prices = signal<Record<number, any>>({});
  nm = nm; den = den;
  /** one id per order attempt: a retry after a lost connection can't create a duplicate */
  private uuid = crypto.randomUUID();
  table = computed(() => this.store.floor().find((t) => t.id === this.tableId));
  categories = computed<any[]>(() => this.store.boot()?.menu.categories.filter((c: any) => c.active) ?? []);
  cat = computed(() => this.catPick() || this.categories()[0]?.id);
  active = computed(() => this.store.items().filter((i) => i.active));
  inCat = computed(() => this.active().filter((i) => i.categoryId === this.cat()));
  found = computed(() => { const q = this.q().trim().toLowerCase(); return q ? this.active().filter((i) => Object.values(i.name).some((n: any) => n.toLowerCase().includes(q))).slice(0, 8) : []; });
  favourites = computed(() => this.active().filter((i) => i.available).slice(0, 8));
  total = computed(() => this.lines().reduce((s, l) => { const i = this.item(l.itemId); return s + l.qty * (this.price(i) + l.mods.reduce((a, m) => a + (i.modifiers.find((x: any) => x.id === m)?.price || 0), 0)); }, 0));
  constructor() { api(`/api/prices/now?zone=${encodeURIComponent(this.table()?.zone || '')}`).then((p) => this.prices.set(p)).catch(() => {}); }
  item = (id: number) => this.store.items().find((i) => i.id === id);
  price = (i: any) => this.prices()[i.id]?.price ?? i.price;
  qty = (id: number) => this.lines().filter((l) => l.itemId === id).reduce((s, l) => s + l.qty, 0);
  add(i: any) {
    this.lines.update((l) => {
      const at = l.findIndex((x) => x.itemId === i.id && !x.mods.length && !x.note);
      return at < 0 ? [...l, { itemId: i.id, qty: 1, mods: [], note: '' }] : l.map((x, n) => (n === at ? { ...x, qty: x.qty + 1 } : x));
    });
  }
  addFirst() { const i = this.found().find((x) => x.available); if (i) { this.add(i); this.q.set(''); } }
  change(n: number, d: number) { this.lines.update((l) => l.map((x, k) => (k === n ? { ...x, qty: x.qty + d } : x)).filter((x) => x.qty > 0)); }
  remove(id: number) { const n = this.lines().map((l) => l.itemId).lastIndexOf(id); if (n >= 0) this.change(n, -1); }
  toggle(n: number, m: string) { this.lines.update((l) => l.map((x, k) => (k === n ? { ...x, mods: x.mods.includes(m) ? x.mods.filter((y) => y !== m) : [...x.mods, m] } : x))); }
  note(n: number, note: string) { this.lines.update((l) => l.map((x, k) => (k === n ? { ...x, note } : x))); }
  leave() { this.router.navigate(['/tables']); }
  async send() {
    this.busy.set(true);
    try {
      const r = await api('/api/orders', { uuid: this.uuid, tableId: this.tableId, lines: this.lines() });
      this.toast.show(`Нарачка #${r.number ?? ''} е испратена`, 'ok');
      await this.store.refresh(); this.leave();
    } catch (e) {
      const x = e as ApiError;
      this.toast.show(x.code === 'offline' ? 'Нема врска: не е испратено. Притиснете повторно кога ќе се врати.' : x.message, 'bad');
      this.busy.set(false);
    }
  }
}

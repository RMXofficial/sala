// Menu, prices / happy hour, food cost and waste.
import { Component, computed, inject, signal } from '@angular/core';
import { Store, Toast, api, den, nm, variant } from '../core';
import { Variants } from '../variants';
import { ItemForm, Recipe } from './catalog';

@Component({
  selector: 'app-menu', imports: [Variants, ItemForm],
  template: `
  <app-variants [options]="[['a','Табела за уредување'],['b','Брзо: потрошено / достапно']]" [value]="view.value()" (pick)="view.set($event)" />
  <div class="row" style="margin-bottom:10px"><input placeholder="Барај артикл" (input)="q.set($any($event.target).value.toLowerCase())" style="max-width:260px"><span class="grow"></span>@if (store.can('menu')) { <button class="btn p" (click)="editing.set({})">+ Артикл</button> }</div>
  @if (editing(); as it) { <app-item-form [item]="it" (closed)="editing.set(null)" /> }
  @if (view.value() === 'b') {
    <div class="igrid">@for (i of items(); track i.id) { <button class="ib" (click)="toggle(i)" [style.opacity]="i.available ? 1 : .5" [attr.aria-pressed]="!i.available">{{ nm(i.name) }}<div class="p">{{ i.available ? 'достапно' : 'ПОТРОШЕНО' }}</div></button> }</div>
  } @else {
    <table class="list"><thead><tr><th>Артикл</th><th>Категорија</th><th class="r">Цена</th><th>Достапно</th><th></th></tr></thead><tbody>
      @for (i of items(); track i.id) { <tr><td><b>{{ nm(i.name) }}</b><div class="small muted">{{ i.name.sq }} · {{ i.name.en }}</div></td><td class="small">{{ category(i) }}</td>
        <td class="r">@if (store.can('menu.price')) { <input type="number" min="0" [value]="i.price" (change)="price(i, $any($event.target))" style="width:100px" [attr.aria-label]="'Цена ' + nm(i.name)"> } @else { {{ den(i.price) }} }</td>
        <td><button class="sw" [class.on]="i.available" (click)="toggle(i)" [attr.aria-label]="'Достапно ' + nm(i.name)" [attr.aria-pressed]="i.available"></button></td><td class="r">@if (store.can('menu')) { <button class="btn s" (click)="editing.set(i)">Уреди</button> }</td></tr> }</tbody></table>
  }`,
})
export class Menu {
  store = inject(Store);
  private toast = inject(Toast);
  view = variant('menu');
  q = signal(''); editing = signal<any>(null);
  nm = nm; den = den;
  items = computed(() => this.store.items().filter((i) => i.active && nm(i.name).toLowerCase().includes(this.q())));
  category = (i: any) => nm(this.store.boot().menu.categories.find((c: any) => c.id === i.categoryId)?.name);
  private async reload() { const b = await api('/api/bootstrap'); this.store.boot.set(b); }
  async toggle(i: any) { try { await api(`/api/items/${i.id}/available`, { available: !i.available }); await this.reload(); } catch (e) { this.toast.error(e); } }
  async price(i: any, el: HTMLInputElement) {
    try { await api(`/api/items/${i.id}`, { price: +el.value }, 'PUT'); await this.reload(); this.toast.show('Цената е зачувана', 'ok'); } catch (e) { el.value = i.price; this.toast.error(e); }
  }
}

const DAYS = ['Пон', 'Вто', 'Сре', 'Чет', 'Пет', 'Саб', 'Нед'];
@Component({
  selector: 'app-prices',
  template: `
  <table class="list"><tbody>@for (r of rules(); track r.id) { <tr [style.opacity]="r.active ? 1 : .5"><td><b>{{ r.name }}</b> @if (now().includes(r.id)) { <span class="chip" style="background:var(--ok);color:#fff">сега важи</span> }
      <div class="small muted">{{ days(r) }} {{ r.start }}–{{ r.end }}</div></td><td>−{{ r.percent ? r.percent + '%' : r.amount + ' ден.' }}</td>
    <td class="r">@if (store.can('pricing')) { <button class="sw" [class.on]="r.active" (click)="toggle(r)" [attr.aria-label]="'Вклучи ' + r.name" [attr.aria-pressed]="r.active"></button> }</td></tr> } @empty { <tr><td class="muted">Нема правила.</td></tr> }</tbody></table>
  @if (store.can('pricing')) {
    <h3>Ново правило</h3><form class="card" (submit)="add($event, n.value, p.value, from.value, to.value, cat.value)">
      <div class="grid3"><label class="f">Име<input #n value="Happy hour" required></label><label class="f">Попуст %<input #p type="number" min="1" max="100" value="20" required></label><label class="f">Категорија<select #cat><option value="">сè</option>@for (c of store.boot()?.menu.categories; track c.id) { <option [value]="c.id">{{ nm(c.name) }}</option> }</select></label></div>
      <div class="grid3"><label class="f">Од<input #from type="time" value="17:00"></label><label class="f">До<input #to type="time" value="19:00"></label><div></div></div>
      <button class="btn p" type="submit" style="margin-top:8px">Додај (секој ден)</button></form> }`,
})
export class Prices {
  store = inject(Store);
  private toast = inject(Toast);
  rules = signal<any[]>([]); now = signal<number[]>([]);
  nm = nm;
  days = (r: any) => (r.days.length === 7 ? 'секој ден' : r.days.map((d: number) => DAYS[d]).join(', '));
  constructor() { this.load(); }
  private async load() { try { const r = await api('/api/price-rules'); this.rules.set(r.rules); this.now.set(r.active); } catch (e) { this.toast.error(e); } }
  async toggle(r: any) { try { await api(`/api/price-rules/${r.id}`, { ...r, active: !r.active }, 'PUT'); await this.load(); } catch (e) { this.toast.error(e); } }
  async add(e: Event, name: string, percent: string, start: string, end: string, cat: string) {
    e.preventDefault();
    try { await api('/api/price-rules', { name, percent: +percent, start, end, categoryIds: cat ? [+cat] : [] }); await this.load(); } catch (err) { this.toast.error(err); }
  }
}

@Component({
  selector: 'app-costing', imports: [Variants, Recipe],
  template: `
  <app-variants [options]="[['a','По маржа'],['b','Што да се смени']]" [value]="view.value()" (pick)="view.set($event)" />
  <table class="list"><thead><tr><th>Артикл</th><th class="r">Цена</th><th class="r">Трошок</th><th class="r">Маржа</th><th class="r">Предлог</th><th></th></tr></thead><tbody>
    @for (i of rows(); track i.id) { <tr [style.background]="i.low ? 'var(--bad-soft)' : null"><td>{{ nm(i.name) }}</td><td class="r">{{ den(i.price) }}</td><td class="r">{{ i.cost === null ? '—' : den(round(i.cost)) }}</td><td class="r"><b>{{ i.margin === null ? '—' : i.margin + '%' }}</b></td><td class="r">{{ i.suggested && i.suggested !== i.price ? den(i.suggested) : '' }}</td><td class="r"><button class="btn s" (click)="editing.set(i)">Норматив</button></td></tr> }
    @empty { <tr><td class="muted">{{ view.value() === 'b' ? 'Сите јадења се над прагот.' : 'Нема нормативи.' }}</td></tr> }</tbody></table>
  @if (editing(); as it) { <app-recipe [itemId]="it.id" [title]="nm(it.name)" (closed)="editing.set(null); load()" /> }`,
})
export class Costing {
  private toast = inject(Toast);
  view = variant('costing');
  all = signal<any[]>([]);
  editing = signal<any>(null);
  nm = nm; den = den; round = Math.round;
  rows = computed(() => {
    const l = this.all().filter((i) => i.margin !== null);
    return this.view.value() === 'b' ? l.filter((i) => i.low).sort((a, b) => a.margin - b.margin) : [...l].sort((a, b) => b.margin - a.margin);
  });
  constructor() { this.load(); }
  load() { api('/api/costing').then((c) => this.all.set(c.items)).catch((e) => this.toast.error(e)); }
}

@Component({
  selector: 'app-waste',
  template: `
  <form class="card" style="max-width:640px" (submit)="add($event, item.value, qty.value, reason.value, pin.value)">
    <div class="grid2"><label class="f">Артикл<select #item>@for (i of store.items(); track i.id) { <option [value]="i.id">{{ nm(i.name) }}</option> }</select></label><label class="f">Количина<input #qty type="number" min="1" value="1" required></label>
      <label class="f">Причина<select #reason>@for (r of reasons; track r[0]) { <option [value]="r[0]">{{ r[1] }}</option> }</select></label><label class="f">PIN на менаџер (ако треба)<input #pin type="password" inputmode="numeric"></label></div>
    <button class="btn p" type="submit" style="margin-top:8px">Евидентирај</button></form>
  @if (list().length) { <h3>Последни 30 дена</h3><table class="list"><tbody>@for (w of list(); track w.id) { <tr><td>{{ w.ref_name }} ×{{ w.qty }}</td><td>{{ label(w.reason) }}</td><td class="r">{{ den(round(w.value)) }}</td><td class="small muted">{{ w.user_name }}</td>
    <td class="r">@if (w.status === 'pending' && store.can('approve')) { <button class="btn s p" (click)="decide(w, true)">Одобри</button> <button class="btn s d" (click)="decide(w, false)">Одбиј</button> } @else { <span class="chip">{{ w.status === 'approved' ? 'одобрено' : w.status === 'pending' ? 'чека' : 'одбиено' }}</span> }</td></tr> }</tbody></table> }`,
})
export class Waste {
  store = inject(Store);
  private toast = inject(Toast);
  list = signal<any[]>([]);
  nm = nm; den = den; round = Math.round;
  reasons: [string, string][] = [['expired', 'Истечен рок'], ['spilled', 'Истурено'], ['broken', 'Скршено'], ['returned', 'Вратено од гостин'], ['tasting', 'Дегустација'], ['staff', 'Персонал'], ['free', 'Бесплатно за гостин'], ['other', 'Друго']];
  label = (k: string) => this.reasons.find((r) => r[0] === k)?.[1] ?? k;
  constructor() { this.load(); }
  private async load() { if (!(this.store.can('waste') || this.store.can('approve'))) return; try { this.list.set((await api('/api/waste')).list); } catch (e) { this.toast.error(e); } }
  async add(e: Event, refId: string, qty: string, reason: string, pin: string) {
    e.preventDefault();
    try {
      const r = await api('/api/waste', { kind: 'item', refId: +refId, qty: +qty, reason, approverPin: pin || undefined });
      this.toast.show(r.status === 'pending' ? 'Испратено на одобрување' : 'Евидентирано', 'ok'); (e.target as HTMLFormElement).reset(); await this.load();
    } catch (err) { this.toast.error(err); }
  }
  async decide(w: any, approve: boolean) { try { await api(`/api/waste/${w.id}/decide`, { approve }); await this.load(); } catch (e) { this.toast.error(e); } }
}

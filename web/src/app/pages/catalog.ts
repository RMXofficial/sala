// Menu item editor, recipes (normatives), ingredients and suppliers.
import { Component, inject, input, output, signal } from '@angular/core';
import { Store, Toast, api, nm, shrinkImage } from '../core';

const LANGS = ['mk', 'sq', 'en'];

@Component({
  selector: 'app-item-form',
  template: `
  <div id="modal"><div class="m-bg" (click)="closed.emit()"></div><form class="m-body" (submit)="save($event)" role="dialog" aria-modal="true" aria-label="Артикл">
    <h2>{{ item().id ? 'Уреди артикл' : 'Нов артикл' }}</h2>
    <div class="grid3">@for (l of langs; track l) { <label class="f">Име {{ l.toUpperCase() }}<input [value]="m.name[l] || ''" (input)="m.name[l] = $any($event.target).value" [required]="l === 'mk'"></label> }</div>
    <div class="grid3">@for (l of langs; track l) { <label class="f">Опис {{ l.toUpperCase() }}<textarea rows="2" [value]="m.descr[l] || ''" (input)="m.descr[l] = $any($event.target).value"></textarea></label> }</div>
    <div class="grid3"><label class="f">Категорија<select (change)="m.categoryId = +$any($event.target).value">@for (c of store.boot().menu.categories; track c.id) { <option [value]="c.id" [selected]="m.categoryId === c.id">{{ nm(c.name) }}</option> }</select></label>
      <label class="f">Станица<select (change)="m.stationId = +$any($event.target).value">@for (s of store.boot().stations; track s.id) { <option [value]="s.id" [selected]="m.stationId === s.id">{{ s.name }}</option> }</select></label>
      <label class="f">ДДВ %<select (change)="m.vat = +$any($event.target).value">@for (v of [18, 10, 5, 0]; track v) { <option [value]="v" [selected]="m.vat === v">{{ v }}</option> }</select></label></div>
    <div class="grid2"><label class="f">Цена (ден.)<input type="number" min="0" required [value]="m.price" (input)="m.price = +$any($event.target).value" [disabled]="!store.can('menu.price')"></label><label class="f">Подготовка (мин)<input type="number" min="0" [value]="m.prepMinutes ?? ''" (input)="m.prepMinutes = +$any($event.target).value"></label></div>
    <label class="f">Алергени</label><div class="checks">@for (a of entries(store.boot().allergens); track a[0]) { <label><input type="checkbox" [checked]="m.allergens.includes(a[0])" (change)="flip(m.allergens, a[0])"> {{ a[1].mk }}</label> }</div>
    <label class="f">Исхрана</label><div class="checks">@for (a of entries(store.boot().diets); track a[0]) { <label><input type="checkbox" [checked]="m.diets.includes(a[0])" (change)="flip(m.diets, a[0])"> {{ a[1].mk }}</label> }</div>
    <label class="f">Модификатори</label>
    @for (x of m.modifiers; track $index; let i = $index) { <div class="row" style="margin-bottom:4px">@for (l of langs; track l) { <input [placeholder]="l.toUpperCase()" [value]="x.name[l] || ''" (input)="x.name[l] = $any($event.target).value"> }<input type="number" placeholder="+ден" style="max-width:90px" [value]="x.price || 0" (input)="x.price = +$any($event.target).value"><button type="button" class="btn s d" (click)="m.modifiers.splice(i, 1)" aria-label="Тргни">✕</button></div> }
    <button type="button" class="btn s" (click)="m.modifiers.push({ name: {}, price: 0 })">+ Модификатор</button>
    <label class="f">Слика<input type="file" accept="image/*" (change)="upload($any($event.target))"></label>@if (m.image) { <img [src]="m.image" alt="" style="width:80px;height:80px;object-fit:cover;border-radius:8px"> <button type="button" class="btn s d" (click)="m.image = null">Отстрани</button> }
    <label class="row small" style="margin-top:8px"><input type="checkbox" [checked]="m.active" (change)="m.active = $any($event.target).checked"> Се прикажува во менито</label>
    <div class="acts" style="margin-top:12px"><button class="btn p" type="submit">Зачувај</button><button class="btn" type="button" (click)="closed.emit()">Откажи</button></div>
  </form></div>`,
})
export class ItemForm {
  item = input.required<any>();
  closed = output<void>();
  store = inject(Store);
  private toast = inject(Toast);
  langs = LANGS; nm = nm; entries = (o: any): [string, any][] => Object.entries(o);
  m: any;
  ngOnInit() {
    const b = this.store.boot();
    this.m = structuredClone({ name: {}, descr: {}, price: 0, vat: 10, categoryId: b.menu.categories[0]?.id, stationId: b.stations[0]?.id, allergens: [], diets: [], modifiers: [], image: null, active: true, prepMinutes: null, ...this.item() });
  }
  flip(list: string[], k: string) { const i = list.indexOf(k); i < 0 ? list.push(k) : list.splice(i, 1); }
  async upload(el: HTMLInputElement) {
    const f = el.files?.[0]; if (!f) return;
    try { this.m.image = (await api('/api/upload', { dataUrl: await shrinkImage(f, 900) })).url; } catch (e) { this.toast.error(e); }
  }
  async save(e: Event) {
    e.preventDefault();
    try {
      await api(this.m.id ? `/api/items/${this.m.id}` : '/api/items', this.m, this.m.id ? 'PUT' : 'POST');
      this.store.boot.set(await api('/api/bootstrap')); this.toast.show('Зачувано', 'ok'); this.closed.emit();
    } catch (err) { this.toast.error(err); }
  }
}

@Component({
  selector: 'app-recipe',
  template: `
  <div id="modal"><div class="m-bg" (click)="closed.emit()"></div><div class="m-body" role="dialog" aria-modal="true" aria-label="Норматив">
    <h2>Норматив: {{ title() }}</h2>
    @for (l of lines(); track l.key; let n = $index) {
      <div class="row" style="margin-bottom:6px"><select aria-label="Суровина" (change)="l.ingredientId = +$any($event.target).value"><option value="0">Суровина…</option>@for (i of ingredients(); track i.id) { <option [value]="i.id" [selected]="l.ingredientId === i.id">{{ i.name }} ({{ i.unit === 'pc' ? 'ком' : i.unit }})</option> }</select>
        <input type="number" step="0.001" min="0" style="max-width:100px" [value]="l.qty || ''" (input)="l.qty = +$any($event.target).value" aria-label="Нето количина" placeholder="нето">
        <input type="number" min="0" max="90" style="max-width:80px" [value]="l.lossPct || 0" (input)="l.lossPct = +$any($event.target).value" aria-label="Загуба %">
        <button class="btn s d" (click)="drop(n)" aria-label="Тргни">✕</button></div>
    }
    <button class="btn s" (click)="add()">+ Суровина</button>
    <p class="muted small">Нето количина во порцијата и загуба при обработка во %.</p>
    <div class="acts"><button class="btn p" (click)="save()">Зачувај</button><button class="btn" (click)="closed.emit()">Откажи</button></div>
  </div></div>`,
})
export class Recipe {
  itemId = input.required<number>();
  title = input('');
  closed = output<void>();
  private toast = inject(Toast);
  lines = signal<any[]>([]); ingredients = signal<any[]>([]);
  private key = 0;
  async ngOnInit() {
    try {
      const [r, st] = await Promise.all([api(`/api/recipes/item/${this.itemId()}`), api('/api/stock')]);
      this.ingredients.set(st.levels);
      this.lines.set(r.lines.map((l: any) => ({ ...l, key: ++this.key })));
    } catch (e) { this.toast.error(e); }
  }
  add() { this.lines.update((l) => [...l, { key: ++this.key, lossPct: 0 }]); }
  drop(n: number) { this.lines.update((l) => l.filter((_, i) => i !== n)); }
  async save() {
    try { await api(`/api/recipes/item/${this.itemId()}`, { lines: this.lines().filter((l) => l.ingredientId && l.qty > 0) }, 'PUT'); this.toast.show('Нормативот е зачуван', 'ok'); this.closed.emit(); }
    catch (e) { this.toast.error(e); }
  }
}

@Component({
  selector: 'app-suppliers',
  template: `
  <h3 style="margin-top:0">Добавувачи</h3>
  <table class="list"><tbody>@for (s of st()?.suppliers; track s.id) { <tr><td><b>{{ s.name }}</b></td><td>{{ s.phone }}</td><td>{{ s.lead_days }} ден</td><td class="r"><button class="btn s" (click)="supplier.set(s)">Уреди</button></td></tr> }</tbody></table>
  <form class="card row wrap" style="margin-top:8px" (submit)="saveSupplier($event, n.value, p.value, d.value, c.value)">
    <b>{{ supplier()?.id ? 'Уреди' : 'Нов' }}</b><input #n placeholder="Име" required [value]="supplier()?.name || ''" style="max-width:200px"><input #p placeholder="Телефон" [value]="supplier()?.phone || ''" style="max-width:150px">
    <input #d type="number" min="0" [value]="supplier()?.lead_days ?? 1" style="max-width:80px" aria-label="Денови до испорака"><input #c placeholder="Рок за нарачка" [value]="supplier()?.order_cutoff || ''" style="max-width:180px"><button class="btn p" type="submit">Зачувај</button>@if (supplier()) { <button type="button" class="btn" (click)="supplier.set(null)">Откажи</button> }</form>
  <h3>Суровини</h3>
  <form class="card" (submit)="saveIngredient($event, name.value, unit.value, min.value, sup.value, cost.value, pack.value, packName.value)">
    <label class="f">Постоечка<select (change)="pick($any($event.target).value)"><option value="">+ нова суровина</option>@for (i of st()?.levels; track i.id) { <option [value]="i.id">{{ i.name }}</option> }</select></label>
    <div class="grid3"><label class="f">Име<input #name required [value]="ing()?.name || ''"></label><label class="f">Единица<select #unit>@for (u of [['kg','кг'],['l','литар'],['pc','парче']]; track u[0]) { <option [value]="u[0]" [selected]="ing()?.unit === u[0]">{{ u[1] }}</option> }</select></label><label class="f">Минимум<input #min type="number" step="0.001" [value]="ing()?.minStock ?? 0"></label></div>
    <div class="grid3"><label class="f">Добавувач<select #sup><option value="">—</option>@for (s of st()?.suppliers; track s.id) { <option [value]="s.id" [selected]="ing()?.supplierId === s.id">{{ s.name }}</option> }</select></label><label class="f">Набавна цена/ед.<input #cost type="number" step="0.01" [value]="ing()?.cost ?? 0"></label>
      <label class="f">Пакување (ед. и назив)<span class="row"><input #pack type="number" step="0.001" [value]="ing()?.packSize ?? ''"><input #packName [value]="ing()?.packName || ''"></span></label></div>
    <button class="btn p" type="submit" style="margin-top:8px">Зачувај суровина</button></form>`,
})
export class Suppliers {
  private toast = inject(Toast);
  st = signal<any>(null); supplier = signal<any>(null); ing = signal<any>(null);
  constructor() { this.load(); }
  private async load() { try { this.st.set(await api('/api/stock')); } catch (e) { this.toast.error(e); } }
  pick(id: string) { this.ing.set(this.st().levels.find((i: any) => i.id === +id) || null); }
  private async run(fn: () => Promise<unknown>) { try { await fn(); await this.load(); this.toast.show('Зачувано', 'ok'); } catch (e) { this.toast.error(e); } }
  saveSupplier(e: Event, name: string, phone: string, leadDays: string, orderCutoff: string) {
    e.preventDefault();
    const s = this.supplier();
    this.run(async () => { await api(s ? `/api/suppliers/${s.id}` : '/api/suppliers', { ...s, name, phone, leadDays: +leadDays, orderCutoff, email: s?.email, contact: s?.contact }, s ? 'PUT' : 'POST'); this.supplier.set(null); (e.target as HTMLFormElement).reset(); });
  }
  saveIngredient(e: Event, name: string, unit: string, minStock: string, supplierId: string, cost: string, packSize: string, packName: string) {
    e.preventDefault();
    const i = this.ing();
    this.run(() => api(i ? `/api/ingredients/${i.id}` : '/api/ingredients', { name, unit, minStock: +minStock, supplierId: supplierId || null, cost: +cost, packSize, packName, vat: i?.vat ?? 18, prepared: i?.prepared, yieldQty: i?.yieldQty }, i ? 'PUT' : 'POST'));
  }
}

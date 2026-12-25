// Goods receipt, stock count, transfer, and invoice scanning.
import { Component, computed, inject, signal } from '@angular/core';
import { ApiError, Store, Toast, api, den, readDataUrl, shrinkImage } from '../core';

const unit = (u: string) => (u === 'pc' ? 'ком' : u);
const today = () => new Date().toLocaleDateString('sv-SE');

@Component({
  selector: 'app-receive',
  template: `
  @if (st(); as st) {
    <form class="card" (submit)="save($event, sup.value, no.value, date.value, loc.value)">
      <div class="grid2"><label class="f">Добавувач<select #sup><option value="">—</option>@for (s of st.suppliers; track s.id) { <option [value]="s.id">{{ s.name }}</option> }</select></label>
        <label class="f">Локација<select #loc>@for (l of st.locations; track l.id) { <option [value]="l.id">{{ l.name }}</option> }</select></label>
        <label class="f">Број на фактура<input #no></label><label class="f">Датум<input #date type="date" [value]="today"></label></div>
      @for (line of lines(); track line.key; let n = $index) {
        <div class="row wrap" style="margin-top:8px"><select style="max-width:260px" aria-label="Суровина" (change)="set(n, 'ingredientId', $any($event.target).value)"><option value="">Суровина…</option>@for (i of st.levels; track i.id) { @if (!i.prepared) { <option [value]="i.id" [selected]="line.ingredientId === i.id">{{ i.name }} ({{ unit(i.unit) }})</option> } }</select>
          <input type="number" step="0.001" min="0" placeholder="Количина" style="max-width:110px" [value]="line.qty || ''" (input)="set(n, 'qty', $any($event.target).value)" aria-label="Количина">
          <input type="number" step="0.01" min="0" placeholder="Цена/ед." style="max-width:110px" [value]="line.unitCost || ''" (input)="set(n, 'unitCost', $any($event.target).value)" aria-label="Цена по единица без ДДВ">
          <input type="date" style="max-width:160px" (input)="set(n, 'expiresOn', $any($event.target).value)" aria-label="Рок на траење">
          <button type="button" class="btn s d" (click)="drop(n)" aria-label="Тргни ставка">✕</button></div>
      }
      <div class="row" style="margin-top:10px"><button type="button" class="btn s" (click)="addLine()">+ Ставка</button><span class="grow"></span><b>Без ДДВ: {{ den(total()) }}</b></div>
      <button class="btn p" type="submit" style="margin-top:10px">Евидентирај прием</button>
    </form>
    <h3>Пренос меѓу локации</h3>
    <form class="card row wrap" (submit)="transfer($event, ti.value, from.value, to.value, tq.value)">
      <select #ti style="max-width:240px" aria-label="Суровина">@for (i of st.levels; track i.id) { <option [value]="i.id">{{ i.name }}</option> }</select>
      <select #from style="width:auto" aria-label="Од">@for (l of st.locations; track l.id) { <option [value]="l.id">од {{ l.name }}</option> }</select>
      <select #to style="width:auto" aria-label="До">@for (l of st.locations; track l.id; let i = $index) { <option [value]="l.id" [selected]="i === 1">до {{ l.name }}</option> }</select>
      <input #tq type="number" step="0.001" min="0.001" placeholder="Количина" required style="max-width:120px"><button class="btn" type="submit">Пренеси</button></form>
  }`,
})
export class Receive {
  private toast = inject(Toast);
  st = signal<any>(null);
  private key = 0;
  lines = signal<any[]>([{ key: 0 }]);
  total = computed(() => Math.round(this.lines().reduce((a, l) => a + (l.qty || 0) * (l.unitCost || 0), 0)));
  unit = unit; den = den; today = today();
  constructor() { this.load(); }
  private async load() { try { this.st.set(await api('/api/stock')); } catch (e) { this.toast.error(e); } }
  addLine() { this.lines.update((l) => [...l, { key: ++this.key }]); }
  drop(n: number) { this.lines.update((l) => (l.length > 1 ? l.filter((_, i) => i !== n) : [{ key: ++this.key }])); }
  set(n: number, k: string, v: string) {
    this.lines.update((l) => l.map((x, i) => {
      if (i !== n) return x;
      const next = { ...x, [k]: k === 'expiresOn' ? v : +v };
      if (k === 'ingredientId' && !x.unitCost) next.unitCost = this.st().levels.find((s: any) => s.id === +v)?.cost || 0;
      return next;
    }));
  }
  async save(e: Event, supplierId: string, docNo: string, docDate: string, locationId: string) {
    e.preventDefault();
    const lines = this.lines().filter((l) => l.ingredientId && l.qty > 0).map((l) => ({ ingredientId: l.ingredientId, qty: l.qty, unitCost: l.unitCost || 0, expiresOn: l.expiresOn || null }));
    if (!lines.length) return this.toast.show('Додадете барем една ставка.', 'bad');
    try {
      await api('/api/stock/receipts', { supplierId: supplierId || null, docNo, docDate, locationId: +locationId, lines });
      this.toast.show('Приемот е евидентиран', 'ok'); this.lines.set([{ key: ++this.key }]); await this.load();
    } catch (err) { this.toast.error(err); }
  }
  async transfer(e: Event, ingredientId: string, fromId: string, toId: string, qty: string) {
    e.preventDefault();
    try { await api('/api/stock/transfer', { ingredientId: +ingredientId, fromId: +fromId, toId: +toId, qty: +qty }); this.toast.show('Пренесено', 'ok'); await this.load(); } catch (err) { this.toast.error(err); }
  }
}

@Component({
  selector: 'app-count',
  template: `
  @if (count(); as c) {
    <div class="row" style="margin-bottom:8px"><b class="grow">Попис: {{ c.location }} · {{ c.status === 'open' ? 'во тек' : 'чека одобрување' }}</b><input placeholder="Барај" (input)="q.set($any($event.target).value.toLowerCase())" style="max-width:200px"></div>
    <table class="list"><thead><tr><th>Суровина</th>@if (!blind()) { <th class="r">Систем</th> }<th>Изброено</th>@if (!blind()) { <th class="r">Разлика</th> }<th>Причина</th></tr></thead><tbody>
      @for (l of c.lines; track l.ingredient_id) { <tr [hidden]="!l.name.toLowerCase().includes(q())"><td>{{ l.name }} <span class="muted small">{{ unit(l.unit) }}</span></td>@if (!blind()) { <td class="r">{{ l.expected }}</td> }
        <td><input type="number" step="0.001" min="0" style="width:110px" [value]="l.counted ?? ''" [disabled]="c.status !== 'open'" (change)="l.counted = $any($event.target).value" [attr.aria-label]="'Изброено ' + l.name"></td>
        @if (!blind()) { <td class="r">{{ l.diff ?? '' }}</td> }<td><input [value]="l.reason || ''" [disabled]="c.status !== 'open'" (change)="l.reason = $any($event.target).value" placeholder="ако има разлика" [attr.aria-label]="'Причина ' + l.name"></td></tr> }</tbody></table>
    <div class="acts" style="margin-top:10px">@if (c.status === 'open') { <button class="btn" (click)="save(false)">Зачувај</button><button class="btn p" (click)="save(true)">Заврши попис</button> }
      @if (c.status === 'submitted' && store.can('approve')) { <button class="btn p" (click)="approve()">Одобри и коригирај залиха</button> }</div>
  } @else {
    <div class="card" style="max-width:520px"><b>Нов попис</b><div class="row" style="margin-top:8px"><select #loc aria-label="Локација">@for (l of locations(); track l.id) { <option [value]="l.id">{{ l.name }}</option> }</select><button class="btn p" (click)="start(loc.value)">Започни</button></div>
      <p class="muted small">Шанк и кујна бројат без да ја гледаат состојбата во системот.</p></div>
  }`,
})
export class Count {
  store = inject(Store);
  private toast = inject(Toast);
  count = signal<any>(null); locations = signal<any[]>([]); q = signal('');
  blind = computed(() => this.count()?.lines[0]?.expected === undefined);
  unit = unit;
  constructor() { this.load(); }
  private async load() {
    try {
      this.locations.set((await api('/api/stock')).locations);
      const open = (await api('/api/stock/counts')).find((c: any) => c.status !== 'approved');
      this.count.set(open ? await api(`/api/stock/counts/${open.id}`) : null);
    } catch (e) { this.toast.error(e); }
  }
  async start(locationId: string) { try { await api('/api/stock/counts', { locationId: +locationId }); await this.load(); } catch (e) { this.toast.error(e); } }
  async save(submit: boolean) {
    const c = this.count();
    try {
      await api(`/api/stock/counts/${c.id}`, { submit, lines: c.lines.map((l: any) => ({ ingredientId: l.ingredient_id, counted: l.counted, reason: l.reason })) }, 'PUT');
      this.toast.show(submit ? 'Испратено на одобрување' : 'Зачувано', 'ok'); await this.load();
    } catch (e) {
      const x = e as ApiError;
      this.toast.show(x.code === 'reason_required' ? `Внесете причина за: ${x.data.names.join(', ')}` : x.message, 'bad');
    }
  }
  async approve() { try { const r = await api(`/api/stock/counts/${this.count().id}/approve`, {}); this.toast.show(`Одобрено, разлика ${Math.round(r.value)} ден.`, 'ok'); await this.load(); } catch (e) { this.toast.error(e); } }
}

@Component({
  selector: 'app-invoices',
  template: `
  <div class="card" style="max-width:720px"><b>Скенирај фактура или отпремница</b>
    <div class="row wrap" style="margin-top:8px"><input type="file" #f accept="image/*,application/pdf" capture="environment" style="max-width:320px"><button class="btn p" [disabled]="busy()" (click)="upload(f)">Испрати на читање</button></div>
    <p class="muted small">Резултатот секогаш го прегледува човек. {{ mode() === 'demo' ? 'Демо режим: се враќа примерок.' : 'Читањето се наплаќа по документ (Claude API).' }}</p></div>
  <table class="list" style="margin-top:10px"><tbody>@for (s of list(); track s.id) { <tr><td>{{ s.supplier || s.file_name }}</td><td>{{ s.number }}</td><td class="small">{{ state[s.status] }} {{ s.error }}</td>
    <td class="r">@if (s.status === 'extracted') { <button class="btn s p" (click)="open(s.id)">Прегледај</button> } @if (s.status !== 'confirmed') { <button class="btn s d" (click)="discard(s.id)" aria-label="Отфрли">✕</button> }</td></tr> } @empty { <tr><td class="muted">Нема скенирани документи.</td></tr> }</tbody></table>
  @if (doc(); as d) {
    <div class="card" style="margin-top:12px"><b>Преглед</b>
      @for (w of d.result.warnings; track w) { <div class="alertbox">{{ w }}</div> }
      <div class="row wrap"><a class="btn s" [href]="'/api/ocr/invoices/' + d.id + '/file'" target="_blank" rel="noopener">Отвори го документот ↗</a></div>
      <div class="grid2"><label class="f">Добавувач<select #sup><option value="">—</option>@for (s of st().suppliers; track s.id) { <option [value]="s.id" [selected]="d.supplierMatch?.id === s.id">{{ s.name }}</option> }</select></label>
        <label class="f">Локација<select #loc>@for (l of st().locations; track l.id) { <option [value]="l.id">{{ l.name }}</option> }</select></label></div>
      @for (l of d.lines; track l.index) {
        <div class="row wrap" style="margin-top:8px"><span class="grow" style="min-width:200px"><b>{{ l.description }}</b><div class="small muted">{{ l.quantity }} {{ l.unit }} × {{ l.unitPriceNet }}</div></span>
          <select style="max-width:220px" aria-label="Суровина" (change)="l.pick = +$any($event.target).value"><option value="0">не е суровина</option>@for (i of st().levels; track i.id) { @if (!i.prepared) { <option [value]="i.id" [selected]="l.pick === i.id">{{ i.name }}</option> } }</select>
          <input type="number" step="0.001" style="max-width:100px" [value]="l.qty ?? ''" (input)="l.qty = +$any($event.target).value" aria-label="Количина">
          <input type="number" step="0.01" style="max-width:100px" [value]="l.cost ?? ''" (input)="l.cost = +$any($event.target).value" aria-label="Цена по единица"></div>
      }
      <div class="acts" style="margin-top:10px"><button class="btn p" (click)="confirm(d, sup.value, loc.value, true)">Потврди и евидентирај</button>@if (d.comparison) { <button class="btn" (click)="confirm(d, sup.value, loc.value, false)">Само спореди</button> }<button class="btn" (click)="doc.set(null)">Затвори</button></div>
      @if (d.comparison) { <table class="list" style="margin-top:10px"><thead><tr><th>Веќе примено</th><th class="r">Фактура</th><th class="r">Примено</th><th class="r">Разлика</th></tr></thead><tbody>@for (c of d.comparison.lines; track c.name) { <tr><td>{{ c.name }}</td><td class="r">{{ c.invoiceQty }}</td><td class="r">{{ c.receivedQty }}</td><td class="r">{{ c.qtyDiff }}</td></tr> }</tbody></table> }
    </div>
  }`,
})
export class Invoices {
  private toast = inject(Toast);
  list = signal<any[]>([]); mode = signal(''); doc = signal<any>(null); st = signal<any>(null); busy = signal(false);
  state: Record<string, string> = { pending: 'се чита…', extracted: 'за преглед', failed: 'неуспешно', confirmed: 'евидентирано' };
  constructor() { this.load(); }
  private async load() {
    try {
      const d = await api('/api/ocr/invoices');
      this.list.set(d.list); this.mode.set(d.mode);
      if (d.list.some((s: any) => s.status === 'pending')) setTimeout(() => this.load(), 2500);
    } catch (e) { this.toast.error(e); }
  }
  async upload(input: HTMLInputElement) {
    const f = input.files?.[0];
    if (!f) return this.toast.show('Изберете слика или PDF.', 'bad');
    this.busy.set(true);
    try {
      await api('/api/ocr/invoices', { dataUrl: f.type === 'application/pdf' ? await readDataUrl(f) : await shrinkImage(f, 2200), fileName: f.name });
      input.value = ''; await this.load();
    } catch (e) { this.toast.error(e); }
    this.busy.set(false);
  }
  async open(id: number) {
    try {
      this.st.set(await api('/api/stock'));
      const d = await api(`/api/ocr/invoices/${id}`);
      for (const l of d.lines) Object.assign(l, { pick: l.suggested?.ingredientId || 0, qty: l.suggested?.qty ?? l.quantity, cost: l.suggested?.unitCost ?? l.unitPriceNet });
      this.doc.set(d);
    } catch (e) { this.toast.error(e); }
  }
  async discard(id: number) { if (!confirm('Да се отфрли скенот?')) return; try { await api(`/api/ocr/invoices/${id}`, {}, 'DELETE'); this.doc.set(null); await this.load(); } catch (e) { this.toast.error(e); } }
  async confirm(d: any, supplierId: string, locationId: string, bookReceipt: boolean) {
    const lines = d.lines.filter((l: any) => l.pick).map((l: any) => ({ ingredientId: l.pick, qty: l.qty, unitCost: l.cost, factor: l.suggested?.factor || 1, sourceText: l.description }));
    try {
      await api(`/api/ocr/invoices/${d.id}/confirm`, { supplierId: +supplierId || null, locationId: +locationId, docNo: d.result.number, docDate: d.result.date, lines, bookReceipt });
      this.toast.show(bookReceipt ? 'Приемот е евидентиран' : 'Зачувано', 'ok'); this.doc.set(null); await this.load();
    } catch (e) { this.toast.error(e); }
  }
}

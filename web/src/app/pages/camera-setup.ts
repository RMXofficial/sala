// Camera configuration: legal switch, cameras, table zones, drink mapping, edge token, bar report and pilot accuracy.
import { Component, computed, inject, signal } from '@angular/core';
import { ApiError, Store, Toast, api, den, hm, nm, shrinkImage, variant } from '../core';
import { Variants } from '../variants';

@Component({
  selector: 'app-camera-setup', imports: [Variants],
  template: `
  <app-variants [options]="[['setup','Поставување'],['bar','Шанк по ден'],['pilot','Пилот и точност']]" [value]="tab.value()" (pick)="tab.set($event)" />
  @if (cfg(); as c) {
    @if (tab.value() === 'setup') {
      <div class="card"><b>Правни услови</b> <span class="chip">{{ c.settings.enabled ? 'вклучено' : 'исклучено' }}</span>
        <div class="checks" style="margin-top:8px">@for (l of legal; track l[0]) { <label><input type="checkbox" [checked]="c.settings.legal[l[0]]" (change)="c.settings.legal[l[0]] = $any($event.target).checked" [disabled]="!owner()"> {{ l[1] }}</label> }</div>
        <div class="grid3">@for (f of limits; track f[0]) { <label class="f">{{ f[1] }}<input type="number" [value]="c.settings[f[0]]" (input)="c.settings[f[0]] = +$any($event.target).value" [disabled]="!owner()"></label> }</div>
        @if (owner()) { <div class="acts" style="margin-top:8px"><button class="btn p" (click)="saveSettings(true)">{{ c.settings.enabled ? 'Зачувај' : 'Зачувај и вклучи' }}</button>@if (c.settings.enabled) { <button class="btn d" (click)="saveSettings(false)">Исклучи</button> }</div> }</div>
      <h3>Камери</h3>
      @for (cam of c.cameras; track cam.id) { <div class="card row wrap" style="margin-bottom:8px"><b class="grow">{{ cam.name }} <span class="chip">{{ kind[cam.kind] }}</span></b><span>{{ cam.online ? '🟢' : '🔴' }} {{ cam.zones.length }} зони</span>
        @if (owner()) { <label class="btn s">Слика<input type="file" accept="image/*" hidden (change)="snapshot(cam, $any($event.target))"></label> } @if (cam.kind !== 'entrance' && cam.snapshot) { <button class="btn s" (click)="editZones(cam)">{{ cam.kind === 'bar' ? 'Зона на пулт' : 'Зони на маси' }}</button> }
        @if (owner()) { <button class="btn s d" (click)="removeCamera(cam)">Отстрани</button> }</div> }
      @if (owner()) { <form class="row wrap" (submit)="addCamera($event, n.value, k.value, u.value)"><input #n placeholder="Име" required style="max-width:160px"><select #k style="width:auto"><option value="floor">Сала</option><option value="bar">Шанк</option><option value="entrance">Влез</option></select><input #u placeholder="rtsp://…" style="max-width:300px"><button class="btn" type="submit">+ Камера</button></form> }
      @if (zoneCam(); as z) {
        <div class="card" style="margin-top:10px"><b>Зони: {{ z.name }}</b>
          <div class="row wrap" style="margin:8px 0"><select style="width:auto" (change)="zoneTable.set(+$any($event.target).value)" aria-label="Вид зона"><option value="0">Изберете…</option>@if (z.kind === 'bar') { <option value="-2">Пулт (тука се бројат чаши)</option> } @else { @for (t of store.floor(); track t.id) { <option [value]="t.id" [selected]="zoneTable() === t.id">Маса {{ t.label }}</option> } }<option value="-1">Не гледај тука (огледало, прозорец, ТВ)</option></select>
            <button class="btn s" [disabled]="points().length < 3 || !zoneTable()" (click)="closeZone()">Затвори зона ({{ points().length }} точки)</button><button class="btn s" (click)="points.set([])">Избриши точки</button></div>
          <div style="position:relative;line-height:0;max-width:900px"><img [src]="z.snapshot" alt="Слика од камерата" style="width:100%">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;cursor:crosshair" (click)="addPoint($event)">
              @for (zn of zones(); track $index) { <polygon [attr.points]="poly(zn.polygon)" fill="#2f9a5f55" stroke="#2f9a5f" stroke-width=".4" /> }
              <polygon [attr.points]="poly(points())" fill="#e07a4a55" stroke="#e07a4a" stroke-width=".4" /></svg></div>
          <div class="row wrap" style="margin-top:6px">@for (zn of zones(); track $index; let i = $index) { <span class="chip">{{ zn.kind === 'ignore' ? 'Не гледај' : zn.kind === 'bar' ? 'Пулт' : 'Маса ' + tableLabel(zn.tableId) }} <button class="btn s" (click)="dropZone(i)" aria-label="Тргни зона">✕</button></span> }</div>
          <div class="acts" style="margin-top:8px"><button class="btn p" (click)="saveZones()">Зачувај зони</button><button class="btn" (click)="zoneCam.set(null)">Откажи</button></div></div>
      }
      <h3>Пијалаци → артикли</h3>
      @for (t of types(); track t[0]) { <div class="card" style="margin-bottom:6px"><b>{{ t[1] }}</b><div class="checks" style="margin-top:6px">@for (i of barItems(); track i.id) { <label><input type="checkbox" [checked]="c.drinkTypes[t[0]].includes(i.id)" (change)="flipDrink(t[0], i.id)"> {{ nm(i.name) }}</label> }</div></div> }
      <button class="btn" (click)="saveDrinks()">Зачувај поврзување</button>
      <h3>Локален компјутер</h3>
      @for (d of c.edgeDevices; track d.id) { <div class="small">{{ d.name }}</div> }
      @if (owner()) { <button class="btn" (click)="newToken()">+ Токен</button> @if (token()) { <div class="alertbox">Се прикажува само сега: <code style="word-break:break-all">{{ token() }}</code><br><code style="word-break:break-all">node edge/agent.js --url {{ origin }} --token {{ token() }} --bar шанк.mp4 --floor сала.mp4</code></div> } }
    }
    @if (tab.value() === 'bar') {
      <input type="date" [value]="day()" (change)="loadBar($any($event.target).value)" style="width:auto;margin-bottom:8px" aria-label="Ден">
      @if (bar(); as r) {
        <table class="list"><thead><tr><th>Тип</th><th class="r">Камера</th><th class="r">Каса</th><th class="r">Разлика</th></tr></thead><tbody>@for (t of r.byType; track t.type) { @if (t.seen || t.ordered) { <tr><td>{{ t.name }}@if (!t.linked) { <span class="chip">не е поврзан</span> }</td><td class="r">{{ t.seen }}</td><td class="r">{{ t.ordered }}</td><td class="r">{{ t.diff }}</td></tr> } }</tbody></table>
        <p class="small muted">{{ r.note }} Влез: {{ r.entrance.visitors }} лица, сметки: {{ r.entrance.bills }}.</p>
        @for (v of r.stockVariance; track v.name) { <div class="small">Попис: {{ v.name }} {{ v.qty }} ({{ den(v.value) }})</div> }
      }
    }
    @if (tab.value() === 'pilot' && acc(); as a) {
      <div class="grid2"><div class="card"><b>Прецизност на алармите</b>@for (f of a.feedback; track f.kind) { <div class="cl"><span class="grow">{{ f.kind }}</span><b>{{ f.precision ?? '—' }}%</b></div> } @empty { <p class="muted">Нема оценети.</p> }</div>
        <div class="card"><b>Точност по тип</b>@for (b of a.byType; track b.type) { <div class="cl"><span class="grow">{{ c.typeNames[b.type] }} ({{ b.samples }} мерења)</span><b>{{ b.accuracy ?? '—' }}%</b></div> } @empty { <p class="muted">Нема мерења.</p> }</div></div>
      <form class="card row wrap" style="margin-top:10px" (submit)="sample($event, st.value, f.value, t.value, n.value)"><select #st style="width:auto">@for (x of types(); track x[0]) { <option [value]="x[0]">{{ x[1] }}</option> }</select><input #f type="time" required style="width:auto" aria-label="Од"><input #t type="time" required style="width:auto" aria-label="До"><input #n type="number" min="0" required placeholder="вистински број" style="max-width:150px"><button class="btn p" type="submit">Зачувај мерење</button></form>
    }
  }`,
})
export class CameraSetup {
  store = inject(Store);
  private toast = inject(Toast);
  tab = variant('camera-tab', 'setup');
  cfg = signal<any>(null); bar = signal<any>(null); acc = signal<any>(null);
  day = signal(new Date().toLocaleDateString('sv-SE'));
  token = signal(''); origin = location.origin;
  zoneCam = signal<any>(null); zones = signal<any[]>([]); points = signal<number[][]>([]); zoneTable = signal(0);
  nm = nm; den = den; hm = hm;
  kind: Record<string, string> = { floor: 'сала', bar: 'шанк', entrance: 'влез' };
  legal: [string, string][] = [['signage', 'Поставена ознака за видео надзор'], ['internalAct', 'Интерен акт и рок на чување'], ['dpia', 'Проценка на влијание и известени вработени']];
  limits: [string, string][] = [['clipRetentionDays', 'Чување исечоци (дена)'], ['occupiedNoOrderMin', 'Гости без нарачка (мин)'], ['openEmptyMin', 'Отворена празна маса (мин)'], ['dispenseWindowMin', 'Прозорец шанк (мин)'], ['dispenseTolerance', 'Толеранција шанк']];
  owner = () => this.store.me().role === 'owner';
  types = computed<[string, string][]>(() => Object.entries(this.cfg()?.typeNames ?? {}));
  barItems = computed(() => this.store.items().filter((i) => i.active && this.store.boot().stations.find((s: any) => s.id === i.stationId)?.code === 'bar'));
  constructor() { this.load(); this.loadBar(this.day()); api('/api/cameras/accuracy').then((a) => this.acc.set(a)).catch(() => {}); }
  private async load() { try { this.cfg.set(await api('/api/cameras')); } catch (e) { this.toast.error(e); } }
  async loadBar(day: string) { this.day.set(day); const from = new Date(`${day}T00:00`).getTime(); try { this.bar.set(await api(`/api/cameras/bar-report?from=${from}&to=${from + 86400_000}`)); } catch (e) { this.toast.error(e); } }
  private async run(fn: () => Promise<unknown>) {
    try { await fn(); await this.load(); this.toast.show('Зачувано', 'ok'); }
    catch (e) { this.toast.show((e as ApiError).code === 'legal_checklist_incomplete' ? 'Потврдете ги трите правни услови.' : (e as Error).message, 'bad'); }
  }
  saveSettings(enabled: boolean) { this.run(() => api('/api/cameras/settings', { ...this.cfg().settings, enabled }, 'PUT')); }
  addCamera(e: Event, name: string, kind: string, streamUrl: string) { e.preventDefault(); this.run(async () => { await api('/api/cameras', { name, kind, streamUrl }); (e.target as HTMLFormElement).reset(); }); }
  removeCamera(c: any) { if (confirm(`Да се отстрани ${c.name}?`)) this.run(() => api(`/api/cameras/${c.id}`, { active: false, kind: c.kind }, 'PUT')); }
  snapshot(c: any, el: HTMLInputElement) {
    const f = el.files?.[0]; if (!f) return;
    this.run(async () => { const { url } = await api('/api/upload', { dataUrl: await shrinkImage(f, 1280) }); await api(`/api/cameras/${c.id}`, { snapshot: url, kind: c.kind }, 'PUT'); });
  }
  editZones(c: any) { this.zoneCam.set(c); this.zones.set(structuredClone(c.zones)); this.points.set([]); this.zoneTable.set(0); }
  addPoint(e: MouseEvent) {
    const r = (e.currentTarget as Element).getBoundingClientRect();
    this.points.update((p) => [...p, [Math.round((e.clientX - r.left) / r.width * 1000) / 1000, Math.round((e.clientY - r.top) / r.height * 1000) / 1000]]);
  }
  poly = (pts: number[][]) => pts.map(([x, y]) => `${x * 100},${y * 100}`).join(' ');
  tableLabel = (id: number) => this.store.floor().find((t) => t.id === id)?.label ?? '?';
  closeZone() {
    const v = this.zoneTable();
    this.zones.update((z) => [...z, { tableId: v > 0 ? v : null, kind: v === -1 ? 'ignore' : v === -2 ? 'bar' : 'table', polygon: this.points() }]);
    this.points.set([]);
  }
  dropZone(i: number) { this.zones.update((z) => z.filter((_, n) => n !== i)); }
  saveZones() { this.run(async () => { await api(`/api/cameras/${this.zoneCam().id}/zones`, { zones: this.zones() }, 'PUT'); this.zoneCam.set(null); }); }
  flipDrink(type: string, id: number) { const l: number[] = this.cfg().drinkTypes[type]; const i = l.indexOf(id); i < 0 ? l.push(id) : l.splice(i, 1); }
  saveDrinks() { this.run(() => api('/api/cameras/drink-types', { map: this.cfg().drinkTypes }, 'PUT')); }
  async newToken() { try { this.token.set((await api('/api/cameras/edge-devices', { name: 'Локален компјутер' })).token); } catch (e) { this.toast.error(e); } }
  async sample(e: Event, type: string, from: string, to: string, actual: string) {
    e.preventDefault();
    try {
      const day = new Date().toLocaleDateString('sv-SE');
      const r = await api('/api/cameras/pilot-samples', { type, from: new Date(`${day}T${from}`).getTime(), to: new Date(`${day}T${to}`).getTime(), actual: +actual });
      this.toast.show(`Камерата избројала ${r.detected}`, 'ok'); this.acc.set(await api('/api/cameras/accuracy'));
    } catch (err) { this.toast.error(err); }
  }
}

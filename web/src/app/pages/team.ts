// Shifts, attendance and camera alarms.
import { Component, computed, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Store, Toast, api, hm, variant } from '../core';
import { Variants } from '../variants';

const add = (date: string, n: number) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const DAY = ['Пон', 'Вто', 'Сре', 'Чет', 'Пет', 'Саб', 'Нед'];

@Component({
  selector: 'app-shifts', imports: [Variants],
  template: `
  <app-variants [options]="[['a','По вработен'],['b','По ден']]" [value]="view.value()" (pick)="view.set($event)" />
  @if (d(); as d) {
    <div class="row wrap" style="margin-bottom:10px"><button class="btn" (click)="week.set(add(d.monday, -7))" aria-label="Претходна недела">←</button><b>{{ day(0) }} – {{ day(6) }}</b><button class="btn" (click)="week.set(add(d.monday, 7))" aria-label="Следна недела">→</button>
      <span class="grow"></span><button class="btn" (click)="generate()">Генерирај</button><button class="btn p" (click)="publish()">Објави</button></div>
    @if (errors().length) { <div class="alertbox">{{ errors().length }} прекршувања: {{ errors()[0].name }} {{ errors()[0].msg }}</div> }
    @if (view.value() === 'a') {
      <div style="overflow-x:auto"><table class="list" style="min-width:820px"><thead><tr><th>Вработен</th>@for (i of [0,1,2,3,4,5,6]; track i) { <th>{{ day(i) }}</th> }</tr></thead><tbody>
        @for (p of d.people; track p.id) { <tr><td><b>{{ p.name }}</b></td>@for (i of [0,1,2,3,4,5,6]; track i) { <td class="small">@for (s of of(p.id, i); track s.id) { <div class="chip" [class.warn]="s.status === 'draft'">{{ hm(s.start_ts) }}–{{ hm(s.end_ts) }}</div> }</td> }</tr> }</tbody></table></div>
    } @else {
      @for (i of [0,1,2,3,4,5,6]; track i) { <div class="card" style="margin-bottom:8px"><b>{{ day(i) }}</b>
        @for (s of onDay(i); track s.id) { <div class="cl"><span style="width:110px">{{ hm(s.start_ts) }}–{{ hm(s.end_ts) }}</span><span class="grow">{{ s.name || '— непополнета —' }}</span><span class="chip">{{ d.roles[s.role] }}</span></div> } @empty { <div class="muted small">нема смени</div> }</div> }
    }
  } @else { <p class="muted">Се вчитува…</p> }`,
})
export class Shifts {
  private toast = inject(Toast);
  view = variant('shifts');
  week = signal(''); d = signal<any>(null);
  add = add; hm = hm;
  errors = computed<any[]>(() => this.d()?.validation?.issues.filter((i: any) => i.level === 'error') ?? []);
  day = (i: number) => { const x = add(this.d().monday, i); return `${DAY[i]} ${x.slice(8)}.${x.slice(5, 7)}`; };
  onDay = (i: number) => this.d().shifts.filter((s: any) => s.date === add(this.d().monday, i));
  of = (uid: number, i: number) => this.onDay(i).filter((s: any) => s.user_id === uid);
  constructor() { effect(() => { this.week(); this.load(); }); }
  private async load() { try { this.d.set(await api(`/api/shifts${this.week() ? `?week=${this.week()}` : ''}`)); } catch (e) { this.toast.error(e); } }
  async generate() {
    if (!confirm('Нацртот за неделата ќе се генерира одново. Продолжи?')) return;
    try { const r = await api('/api/shifts/generate', { week: this.d().monday }); this.toast.show(`Распоредени ${r.assigned}, непополнети ${r.unfilled.length}`, r.unfilled.length ? 'bad' : 'ok'); await this.load(); } catch (e) { this.toast.error(e); }
  }
  async publish() {
    if (this.errors().length && !confirm('Има прекршувања на работното време. Сепак објави?')) return;
    try { const r = await api('/api/shifts/publish', { week: this.d().monday }); this.toast.show(`Објавени ${r.published} смени`, 'ok'); await this.load(); } catch (e) { this.toast.error(e); }
  }
}

@Component({
  selector: 'app-attendance',
  template: `
  @if (d(); as d) {
    <div class="card" style="margin-bottom:12px"><b>Сега на работа ({{ d.now.length }})</b><div class="row wrap" style="margin-top:6px">@for (u of d.now; track u.id) { <span class="chip">{{ u.name }} од {{ hm(u.since) }}</span> } @empty { <span class="muted">никој</span> }</div></div>
    <table class="list"><thead><tr><th>Вработен</th><th class="r">Одработено</th><th class="r">По распоред</th><th>Доцнења</th><th>Отсуства</th></tr></thead><tbody>
      @for (u of worked(); track u.userId) { <tr><td>{{ u.name }}</td><td class="r">{{ time(u.workedMin) }}</td><td class="r">{{ time(u.scheduledMin) }}</td><td>{{ u.late.length || '—' }}</td><td>{{ u.absent.length || '—' }}</td></tr> } @empty { <tr><td class="muted">Нема записи овој месец.</td></tr> }</tbody></table>
    <h3>Исправка на запис</h3>
    <form class="card row wrap" (submit)="correct($event, who.value, kind.value, at.value, why.value)"><select #who style="max-width:220px" aria-label="Вработен">@for (u of d.sheet; track u.userId) { <option [value]="u.userId">{{ u.name }}</option> }</select>
      <select #kind style="width:auto"><option value="in">Влез</option><option value="out">Излез</option></select><input #at type="datetime-local" required style="width:auto" aria-label="Време"><input #why placeholder="Причина (задолжително)" required minlength="3" style="max-width:240px"><button class="btn" type="submit">Додај</button></form>
    <h3>Таблет за влез</h3>
    @for (x of d.devices; track x.id) { <div class="cl"><span class="grow">{{ x.name }}</span>@if (x.active) { <button class="btn s d" (click)="revoke(x)">Одземи</button> } @else { <span class="chip">одземен</span> }</div> }
    <button class="btn" (click)="kiosk()">+ Нов таблет</button>
    @if (link()) { <div class="alertbox">Отворете на таблетот (се прикажува само сега): <a [href]="link()" target="_blank" rel="noopener" style="word-break:break-all">{{ link() }}</a></div> }
  } @else { <p class="muted">Се вчитува…</p> }`,
})
export class Attendance {
  private toast = inject(Toast);
  d = signal<any>(null);
  link = signal('');
  hm = hm;
  time = (m: number) => `${Math.floor(m / 60)}ч ${m % 60}м`;
  worked = computed<any[]>(() => this.d()?.sheet.filter((u: any) => u.workedMin || u.scheduledMin) ?? []);
  constructor() { this.load(); }
  private load() { api('/api/attendance').then((x) => this.d.set(x)).catch((e) => this.toast.error(e)); }
  private async run(fn: () => Promise<unknown>) { try { await fn(); this.load(); } catch (e) { this.toast.error(e); } }
  correct(e: Event, userId: string, kind: string, at: string, reason: string) { e.preventDefault(); this.run(async () => { await api('/api/attendance/correct', { userId: +userId, kind, ts: new Date(at).getTime(), reason }); this.toast.show('Исправката е запишана', 'ok'); (e.target as HTMLFormElement).reset(); }); }
  revoke(x: any) { this.run(() => api(`/api/devices/${x.id}`, {}, 'DELETE')); }
  kiosk() { this.run(async () => { const r = await api('/api/devices', { name: 'Таблет на влез' }); this.link.set(`${location.origin}/kiosk#${r.token}`); }); }
}

const ALARM: Record<string, string> = { occupied_no_order: 'Гости без нарачка', open_but_empty: 'Отворена, а празна маса', dispense_mismatch: 'Шанк: издадено ≠ нарачано', table_estimate: 'Повеќе на маса отколку на сметка (експ.)', camera_offline: 'Камера не се јавува', edge_offline: 'Локалниот компјутер не се јавува' };
@Component({
  selector: 'app-cameras', imports: [RouterLink],
  template: `
  @if (off()) { <div class="banner">Камерите се исклучени. <a routerLink="/camera-setup">Поставување</a></div> }
  <p class="muted small">Алармот е сигнал за проверка, не доказ. <a routerLink="/camera-setup">Поставување, шанк и пилот</a> · <a href="/lab" target="_blank" rel="noopener">AI лабораторија ↗</a></p>
  <table class="list"><tbody>@for (a of list(); track a.id) { <tr><td class="small">{{ hm(a.ts) }}</td><td><b>{{ name[a.kind] || a.kind }}</b>@if (a.table_label) { · маса {{ a.table_label }} }</td>
    <td>@for (c of a.clips; track c.id) { <a class="btn s" [href]="'/api/cameras/clips/' + c.id" target="_blank" rel="noopener">▶ исечок</a> }</td>
    <td class="r">@if (a.status === 'open') { <button class="btn s" (click)="review(a, 'true')">Точно</button> <button class="btn s" (click)="review(a, 'false')">Лажно</button> } @else { <span class="chip">{{ a.status === 'true' ? 'точно' : a.status === 'false' ? 'лажно' : 'отфрлено' }}</span> }</td></tr> }
    @empty { <tr><td class="muted">Нема аларми.</td></tr> }</tbody></table>`,
})
export class Cameras {
  store = inject(Store);
  private toast = inject(Toast);
  list = signal<any[]>([]); off = signal(false);
  name = ALARM; hm = hm;
  constructor() {
    api('/api/cameras').then((c) => this.off.set(!c.settings.enabled)).catch((e) => this.toast.error(e));
    effect(() => { this.store.tick(); this.load(); });
  }
  private async load() { try { this.list.set(await api('/api/cameras/alerts')); } catch (e) { this.toast.error(e); } }
  async review(a: any, status: string) { try { await api(`/api/cameras/alerts/${a.id}/review`, { status }); await this.load(); } catch (e) { this.toast.error(e); } }
}

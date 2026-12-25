import { Component, inject, signal } from '@angular/core';
import * as QRCode from 'qrcode';
import { Store, Toast, api } from '../core';

@Component({
  selector: 'app-settings',
  template: `
  @if (store.can('venue')) {
    <form class="card" (submit)="saveVenue($event)">
      <h3 style="margin-top:0">Објект и веб страна</h3>
      <div class="grid2">@for (f of venueFields; track f[0]) { <label class="f">{{ f[1] }}<input [value]="v[f[0]] ?? ''" (input)="v[f[0]] = $any($event.target).value"></label> }</div>
      <label class="f">Работно време (по ред: ден | време)<textarea rows="3" [value]="hours" (input)="hours = $any($event.target).value"></textarea></label>
      <div class="grid3">@for (l of ['mk','sq','en']; track l) { <label class="f">За нас {{ l.toUpperCase() }}<textarea rows="3" [value]="v.about[l] || ''" (input)="v.about[l] = $any($event.target).value"></textarea></label> }</div>
      <button class="btn p" type="submit" style="margin-top:8px">Зачувај</button></form>
    <h3>Станици и принтери</h3>
    @for (s of stations(); track s.id) {
      <div class="card row wrap" style="margin-bottom:8px"><input #n [value]="s.name" style="max-width:140px" aria-label="Име"><input #h [value]="s.printer_host || ''" placeholder="IP на принтер (празно = екран)" style="max-width:240px" aria-label="IP на принтер">
        <input #port type="number" [value]="s.printer_port" style="max-width:90px" aria-label="Порта"><input #late type="number" [value]="s.late_minutes" style="max-width:80px" aria-label="Доцнење во минути">
        <button class="btn s p" (click)="saveStation(s, n.value, h.value, port.value, late.value)">Зачувај</button><button class="btn s" (click)="test(s)">Тест</button></div>
    }
    @if (s(); as s) {
      <h3>Правила и граници</h3>
      <form class="card" (submit)="saveRules($event)">
        <div class="grid3">@for (f of ruleFields; track f[0]) { <label class="f">{{ f[1] }}<input type="number" [value]="s[f[0]]" (input)="s[f[0]] = +$any($event.target).value"></label> }</div>
        <h3>Работно време (проверете со Законот)</h3>
        <div class="grid3">@for (f of lawFields; track f[0]) { <label class="f">{{ f[1] }}<input type="number" [value]="s.law[f[0]]" (input)="s.law[f[0]] = +$any($event.target).value"></label> }</div>
        <label class="row small" style="margin-top:8px"><input type="checkbox" [checked]="s.law.verified" (change)="s.law.verified = $any($event.target).checked"> Границите се проверени со закон</label>
        <h3>Канали за достава</h3>
        @for (c of s.channels; track $index) { <div class="row" style="margin-bottom:6px"><input [value]="c.name" (input)="c.name = $any($event.target).value" aria-label="Име"><input type="number" [value]="c.commission" (input)="c.commission = +$any($event.target).value" style="max-width:90px" aria-label="Провизија %"><input [value]="c.secret" (input)="c.secret = $any($event.target).value" placeholder="тајна за вебхук" aria-label="Тајна"></div> }
        <p class="muted small">Фискален режим: {{ s.fiscalMode }} · онлајн плаќање: {{ s.onlinePayments ? 'вклучено' : 'исклучено' }}</p>
        <button class="btn p" type="submit">Зачувај правила</button></form>
    }
  }
  <h3>QR кодови по маса</h3>
  <p class="muted small">„Нов код“ ги поништува старите отпечатени. <button class="btn s" (click)="print()">Печати</button></p>
  <div class="qrs">@for (q of qrs(); track q.id) { <div class="q"><img [src]="q.img" [alt]="'QR за маса ' + q.label" style="width:160px;height:160px"><div style="font-size:22px;font-weight:800">Маса {{ q.label }}</div><div style="font-size:12px">Скенирај за мени · Skano · Scan</div>
    <div class="noprint" style="margin-top:6px"><a class="btn s" [href]="q.url" target="_blank" rel="noopener">Отвори</a> <button class="btn s" (click)="reset(q)">Нов код</button></div></div> }</div>`,
})
export class Settings {
  store = inject(Store);
  private toast = inject(Toast);
  venueFields: [string, string][] = [['name', 'Име'], ['phone', 'Телефон'], ['address', 'Адреса'], ['email', 'Е-пошта'], ['instagram', 'Instagram'], ['lat', 'Ширина (lat)'], ['lng', 'Должина (lng)']];
  ruleFields: [string, string][] = [['targetMargin', 'Целна маржа %'], ['marginAlert', 'Аларм за маржа под %'], ['priceJumpAlert', 'Скок на набавна цена %'], ['wasteApprovalValue', 'Отпис над (ден.) бара менаџер'], ['voidAlertValue', 'Аларм за сторна (ден./ден)'], ['eventMinGuests', 'Голема група од (гости)'], ['reservationMinutes', 'Резервација трае (мин)'], ['coverDays', 'Резерва за нарачка (дена)'], ['safetyPct', 'Сигурносна залиха %']];
  lawFields: [string, string][] = [['maxWeekHours', 'Часови неделно'], ['maxOvertimeWeek', 'Прекувремено неделно'], ['maxShiftH', 'Смена најмногу (ч)'], ['minDailyRestH', 'Дневен одмор (ч)'], ['minWeeklyRestH', 'Неделен одмор (ч)']];
  v: any; hours = '';
  s = signal<any>(null); stations = signal<any[]>([]); qrs = signal<any[]>([]);
  constructor() {
    const b = this.store.boot();
    this.v = structuredClone({ ...b.venue.info, name: b.venue.name, about: b.venue.info.about || {} });
    this.hours = (b.venue.info.hours || []).map((h: string[]) => h.join(' | ')).join('\n');
    this.stations.set(b.stations);
    if (this.store.can('venue')) api('/api/settings').then((s) => this.s.set(s)).catch((e) => this.toast.error(e));
    this.loadQrs();
  }
  private async loadQrs() {
    if (!this.store.can('qr')) return;
    try { this.qrs.set(await Promise.all((await api('/api/qr')).map(async (t: any) => ({ ...t, img: await QRCode.toDataURL(t.url, { margin: 1, width: 320 }) })))); } catch (e) { this.toast.error(e); }
  }
  private async run(fn: () => Promise<unknown>, ok = 'Зачувано') { try { await fn(); this.toast.show(ok, 'ok'); } catch (e) { this.toast.error(e); } }
  saveVenue(e: Event) {
    e.preventDefault();
    this.run(async () => {
      await api('/api/venue', { ...this.v, hours: this.hours.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0]) }, 'PUT');
      this.store.boot.set(await api('/api/bootstrap'));
    });
  }
  saveStation(s: any, name: string, printerHost: string, port: string, late: string) { this.run(() => api(`/api/stations/${s.id}`, { name, printerHost, printerPort: +port, lateMinutes: +late }, 'PUT')); }
  async test(s: any) { try { const r = await api(`/api/stations/${s.id}/test`, {}); this.toast.show(r.ok ? 'Принтерот работи' : `Грешка: ${r.error}`, r.ok ? 'ok' : 'bad'); } catch (e) { this.toast.error(e); } }
  saveRules(e: Event) { e.preventDefault(); this.run(() => api('/api/settings', this.s(), 'PUT')); }
  print() { window.print(); }
  reset(q: any) { if (confirm('Стариот код за оваа маса ќе престане да работи. Продолжи?')) this.run(async () => { await api(`/api/tables/${q.id}/qr-reset`, {}); await this.loadQrs(); }, 'Нов код'); }
}

import { Component, inject, signal } from '@angular/core';
import * as QRCode from 'qrcode';
import { Store, Toast, api, hm } from '../core';

const DAYS = ['Пон', 'Вто', 'Сре', 'Чет', 'Пет', 'Саб', 'Нед'];

@Component({
  selector: 'app-profile',
  template: `
  <div class="card" style="max-width:640px"><h3 style="margin-top:0">Мои смени</h3>
    @for (s of d()?.shifts; track s.id) { <div class="cl"><b style="width:100px">{{ s.date.slice(8) }}.{{ s.date.slice(5, 7) }}</b><span class="grow">{{ hm(s.start_ts) }}–{{ hm(s.end_ts) }}</span>
      @if (s.confirmed_at) { <span class="chip">потврдено</span> } @else { <button class="btn s p" (click)="confirmShift(s)">Потврди</button> }
      <select style="width:auto" aria-label="Замена со" (change)="swap(s, $any($event.target))"><option value="">Замена со…</option>@for (u of d().colleagues; track u.id) { <option [value]="u.id">{{ u.name }}</option> }</select></div> }
    @empty { <p class="muted">Нема објавени смени.</p> }
    @for (s of d()?.swaps; track s.id) { <div class="small">{{ s.from_name }} → {{ s.to_name }}: {{ s.date }} @if (s.status === 'pending' && s.to_user === store.me().id) { <button class="btn s p" (click)="answer(s, true)">Прифати</button> <button class="btn s d" (click)="answer(s, false)">Одбиј</button> } @else { (чека) }</div> }
  </div>
  <div class="card" style="max-width:640px;margin-top:12px"><h3 style="margin-top:0">Достапност и отсуство</h3>
    @for (a of avail; track $index; let i = $index) { <div class="row" style="margin-bottom:4px"><label class="row small" style="width:80px"><input type="checkbox" [checked]="a.available" (change)="a.available = $any($event.target).checked"> {{ days[i] }}</label><input type="time" [value]="a.from" (input)="a.from = $any($event.target).value" style="width:auto" aria-label="Од"><input type="time" [value]="a.to" (input)="a.to = $any($event.target).value" style="width:auto" aria-label="До"></div> }
    <button class="btn" (click)="saveAvailability()">Зачувај достапност</button>
    <form class="row wrap" style="margin-top:10px" (submit)="absence($event, type.value, from.value, to.value)"><select #type style="width:auto"><option value="vacation">Одмор</option><option value="sick">Боледување</option><option value="other">Друго</option></select><input #from type="date" required style="width:auto" aria-label="Од датум"><input #to type="date" style="width:auto" aria-label="До датум"><button class="btn" type="submit">Побарај</button></form>
  </div>
  <div class="card" style="max-width:640px;margin-top:12px"><h3 style="margin-top:0">PIN и двофакторска најава</h3>
    <form class="row wrap" (submit)="changePin($event, op.value, np.value)"><input #op type="password" placeholder="Сегашен PIN" required style="max-width:160px" autocomplete="current-password"><input #np type="password" placeholder="Нов PIN" required minlength="4" style="max-width:160px" autocomplete="new-password"><button class="btn" type="submit">Смени PIN</button></form>
    @if (['owner', 'manager'].includes(store.me().role)) {
      @if (store.me().has2fa) { <p>Двофакторската најава е вклучена.</p> }
      @else if (totp(); as t) { <img [src]="t.img" alt="QR за автентикатор" style="width:180px"><div class="small">Или рачно: <code>{{ t.secret }}</code></div><form class="row" (submit)="enable($event, code.value)"><input #code inputmode="numeric" maxlength="6" placeholder="6-цифрен код" required style="max-width:160px"><button class="btn p" type="submit">Потврди</button></form> }
      @else { <button class="btn p" style="margin-top:8px" (click)="setup()">Вклучи двофакторска најава</button> }
    }
  </div>`,
})
export class Profile {
  store = inject(Store);
  private toast = inject(Toast);
  d = signal<any>(null); totp = signal<any>(null);
  days = DAYS; hm = hm;
  avail = DAYS.map(() => ({ available: true, from: '', to: '' }));
  constructor() { this.load(); }
  private async load() {
    try {
      const d = await api('/api/me/schedule');
      for (const a of d.availability) this.avail[a.weekday] = { available: !!a.available, from: a.from_time || '', to: a.to_time || '' };
      this.d.set(d);
    } catch (e) { this.toast.error(e); }
  }
  private async run(fn: () => Promise<unknown>, ok = 'Зачувано') { try { await fn(); this.toast.show(ok, 'ok'); await this.load(); } catch (e) { this.toast.error(e); } }
  confirmShift(s: any) { this.run(() => api(`/api/me/shifts/${s.id}/confirm`, {})); }
  swap(s: any, sel: HTMLSelectElement) { if (sel.value) this.run(() => api(`/api/me/shifts/${s.id}/swap`, { toUserId: +sel.value }), 'Барањето е испратено'); }
  answer(s: any, accept: boolean) { this.run(() => api(`/api/swaps/${s.id}`, { accept })); }
  saveAvailability() { this.run(() => api('/api/me/availability', { days: this.avail.map((a, weekday) => ({ weekday, ...a })) }, 'PUT')); }
  absence(e: Event, type: string, from: string, to: string) { e.preventDefault(); this.run(() => api('/api/me/absences', { type, from, to: to || from }), 'Барањето е испратено'); }
  changePin(e: Event, oldPin: string, newPin: string) { e.preventDefault(); this.run(async () => { await api('/api/me/pin', { oldPin, newPin }); (e.target as HTMLFormElement).reset(); }, 'PIN-от е сменет; другите уреди се одјавени'); }
  async setup() { try { const r = await api('/api/me/totp/setup', {}); this.totp.set({ ...r, img: await QRCode.toDataURL(r.uri) }); } catch (e) { this.toast.error(e); } }
  async enable(e: Event, code: string) { e.preventDefault(); try { await api('/api/me/totp/enable', { code }); this.store.me.set(await api('/api/me')); this.toast.show('Двофакторската најава е вклучена', 'ok'); } catch (err) { this.toast.error(err); } }
}

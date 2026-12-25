import { Component, computed, effect, inject, signal } from '@angular/core';
import { Store, Toast, ago, api, variant } from '../core';

@Component({
  selector: 'app-waitlist',
  template: `
  <details class="card" style="margin-bottom:14px" [open]="list().length > 0">
    <summary><b>Листа на чекање ({{ list().length }})</b></summary>
    <div class="vbar" style="margin-top:8px"><span class="lbl">Проценка:</span><button [class.on]="method.value() === 'average'" (click)="method.set('average')">По просечна посета</button><button [class.on]="method.value() === 'state'" (click)="method.set('state')">По состојба на масите</button></div>
    @for (w of list(); track w.id) {
      <div class="cl"><div class="grow"><b>{{ w.name }}</b> · {{ w.guests }} лица<div class="small muted">чека {{ ago(w.since) }} · {{ w.waitMin === null ? 'нема доволно голема маса' : w.waitMin === 0 ? 'има слободна маса' : 'уште околу ' + w.waitMin + ' мин' }}</div></div>
        <select style="width:auto" [attr.aria-label]="'Седни ' + w.name" (change)="seat(w, $any($event.target))"><option value="">Седни на…</option>@for (t of freeFor(w.guests); track t.id) { <option [value]="t.id">Маса {{ t.label }} ({{ t.seats }})</option> }</select>
        <button class="btn s" (click)="notify(w)">Јави</button><button class="btn s d" (click)="remove(w)" [attr.aria-label]="'Тргни ' + w.name">✕</button></div>
    }
    @if (links().length) { <div class="acts" style="margin-top:6px">@for (l of links(); track l[0]) { <a class="btn s" target="_blank" rel="noopener" [href]="l[1]">{{ l[0] }}</a> }</div> }
    <form class="row wrap" style="margin-top:10px" (submit)="add($event, n, g, p)">
      <input #n placeholder="Име" required style="max-width:180px"><input #g type="number" min="1" value="2" required aria-label="Лица" style="max-width:80px"><input #p placeholder="Телефон" inputmode="tel" style="max-width:160px"><button class="btn p" type="submit">Додај</button></form>
  </details>`,
})
export class Waitlist {
  store = inject(Store);
  private toast = inject(Toast);
  method = variant('waitlist', 'average');
  list = signal<any[]>([]);
  links = signal<[string, string][]>([]);
  ago = ago;
  private free = computed(() => this.store.floor().filter((t) => !t.session));
  freeFor = (guests: number) => this.free().filter((t) => t.seats >= guests);
  constructor() { effect(() => { this.store.tick(); this.load(this.method.value()); }); }
  private async load(m: string) { try { this.list.set((await api(`/api/waitlist?method=${m}`)).list); } catch (e) { this.toast.error(e); } }
  private async run(fn: () => Promise<unknown>) { try { await fn(); await this.store.refresh(); await this.load(this.method.value()); } catch (e) { this.toast.error(e); } }
  add(e: Event, n: HTMLInputElement, g: HTMLInputElement, p: HTMLInputElement) {
    e.preventDefault();
    this.run(async () => { await api('/api/waitlist', { name: n.value, guests: +g.value, phone: p.value }); n.value = ''; p.value = ''; });
  }
  seat(w: any, sel: HTMLSelectElement) { if (sel.value) this.run(() => api(`/api/waitlist/${w.id}/seat`, { tableId: +sel.value })); }
  remove(w: any) { this.run(() => api(`/api/waitlist/${w.id}`, {}, 'DELETE')); }
  async notify(w: any) { try { const r = await api(`/api/waitlist/${w.id}/notify`, {}); this.links.set(Object.entries(r.links as Record<string, string>).filter(([, u]) => u)); } catch (e) { this.toast.error(e); } }
}

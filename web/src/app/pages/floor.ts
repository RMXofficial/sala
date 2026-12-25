import { Component, computed, inject, signal } from '@angular/core';
import { Store, Toast, api } from '../core';

@Component({
  selector: 'app-floor',
  template: `
  <div class="row wrap" style="margin-bottom:8px"><div class="cats">@for (z of zones(); track z) { <button [class.on]="zone() === z" (click)="pickZone.set(z)">{{ z }}</button> }</div><span class="grow"></span>
    <button class="btn" (click)="addTable()">+ Маса</button><button class="btn p" [disabled]="!dirty()" (click)="save()">Зачувај распоред</button></div>
  <div class="floorwrap">
    <div class="plan edit" (pointermove)="move($event)" (pointerup)="drag = null"><div style="position:relative;width:900px;height:640px">
      @for (t of shown(); track t.id) {
        <button class="t free" [class.round]="t.shape === 'round'" [class.sel]="selected() === t.id" [style.left.px]="t.x" [style.top.px]="t.y" [style.width.px]="t.w" [style.height.px]="t.h"
          (pointerdown)="down($event, t, false)" (keydown)="nudge($event, t)"><div class="l">{{ t.label }}</div><div class="s">{{ t.seats }}</div><span class="rs" (pointerdown)="down($event, t, true)"></span></button> }
    </div></div>
    <div class="side">
      @if (current(); as t) {
        <form (submit)="apply($event, t, label.value, seats.value, z.value, shape.value)">
          <label class="f">Ознака<input #label [value]="t.label" required></label><label class="f">Места<input #seats type="number" min="1" max="40" [value]="t.seats"></label>
          <label class="f">Зона<input #z [value]="t.zone"></label><label class="f">Облик<select #shape><option value="rect" [selected]="t.shape === 'rect'">Правоаголна</option><option value="round" [selected]="t.shape === 'round'">Тркалезна</option></select></label>
          <div class="acts" style="margin-top:10px"><button class="btn p" type="submit">Примени</button><button class="btn d" type="button" (click)="remove(t)">Избриши</button></div></form>
      } @else { <p class="muted">Влечете маса или изберете ја. Со стрелките на тастатурата се поместува по 10.</p> }
    </div>
  </div>`,
})
export class Floor {
  store = inject(Store);
  private toast = inject(Toast);
  tables = signal<any[]>([]);
  pickZone = signal(''); selected = signal(0); dirty = signal(false);
  drag: { id: number; sx: number; sy: number; x: number; y: number; w: number; h: number; resize: boolean } | null = null;
  zones = computed<string[]>(() => [...new Set(this.tables().map((t) => t.zone as string))]);
  zone = computed(() => this.pickZone() || this.zones()[0] || '');
  shown = computed(() => this.tables().filter((t) => t.zone === this.zone()));
  current = computed(() => this.tables().find((t) => t.id === this.selected()));
  constructor() { this.reload(); }
  private async reload() { await this.store.refresh(); this.tables.set(this.store.floor().map((t) => ({ ...t }))); this.dirty.set(false); }
  private patch(id: number, p: object) { this.tables.update((l) => l.map((t) => (t.id === id ? { ...t, ...p } : t))); this.dirty.set(true); }
  down(e: PointerEvent, t: any, resize: boolean) {
    e.stopPropagation(); this.selected.set(t.id);
    this.drag = { id: t.id, sx: e.clientX, sy: e.clientY, x: t.x, y: t.y, w: t.w, h: t.h, resize };
  }
  move(e: PointerEvent) {
    const d = this.drag; if (!d) return;
    if (!e.buttons) { this.drag = null; return; }
    const snap = (v: number) => Math.round(v / 10) * 10, dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    this.patch(d.id, d.resize ? { w: Math.max(50, snap(d.w + dx)), h: Math.max(50, snap(d.h + dy)) } : { x: Math.max(0, snap(d.x + dx)), y: Math.max(0, snap(d.y + dy)) });
  }
  nudge(e: KeyboardEvent, t: any) {
    const k = ({ ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] } as any)[e.key];
    if (!k) return;
    e.preventDefault(); this.selected.set(t.id); this.patch(t.id, { x: Math.max(0, t.x + k[0]), y: Math.max(0, t.y + k[1]) });
  }
  private async run(fn: () => Promise<unknown>) { try { if (this.dirty()) await this.saveLayout(); await fn(); await this.reload(); } catch (e) { this.toast.error(e); } }
  private saveLayout() { return api('/api/tables/layout', { tables: this.tables().map(({ id, x, y, w, h }) => ({ id, x, y, w, h })) }); }
  save() { this.run(async () => this.toast.show('Распоредот е зачуван', 'ok')); }
  addTable() {
    const n = this.tables().reduce((m, t) => Math.max(m, parseInt(t.label, 10) || 0), 0) + 1;
    this.run(async () => this.selected.set((await api('/api/tables', { label: String(n), seats: 4, zone: this.zone() || 'Сала', x: 20, y: 20 })).id));
  }
  apply(e: Event, t: any, label: string, seats: string, zone: string, shape: string) { e.preventDefault(); this.run(async () => { await api(`/api/tables/${t.id}`, { label, seats: +seats, zone, shape }, 'PUT'); this.pickZone.set(zone); }); }
  remove(t: any) { if (confirm(`Да се избрише маса ${t.label}?`)) this.run(async () => { await api(`/api/tables/${t.id}`, {}, 'DELETE'); this.selected.set(0); }); }
}

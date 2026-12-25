import { Routes } from '@angular/router';
import { Kds } from './pages/kds';
import { More } from './pages/more';
import { Order } from './pages/order';
import { Reports } from './pages/reports';
import { Reservations } from './pages/reservations';
import { Stock } from './pages/stock';
import { Tables } from './pages/tables';
import { Today } from './pages/today';
import { Costing, Menu, Prices, Waste } from './pages/menu';
import { Audit, Delivery, Messages, Staff } from './pages/office';
import { Attendance, Cameras, Shifts } from './pages/team';
import { CameraSetup } from './pages/camera-setup';
import { Suppliers } from './pages/catalog';
import { Floor } from './pages/floor';
import { Profile } from './pages/profile';
import { Count, Invoices, Receive } from './pages/receiving';
import { Settings } from './pages/settings';

type Entry = { path: string; label: string; short?: string; group: string; perm: string[]; component: any };
const PAGES: Entry[] = [
  { path: 'today', label: 'Денес', short: 'Денес', group: 'Услуга', perm: ['reports'], component: Today },
  { path: 'tables', label: 'Маси', short: 'Маси', group: 'Услуга', perm: ['order'], component: Tables },
  { path: 'kds', label: 'Кујна / Шанк', short: 'Кујна', group: 'Услуга', perm: ['kds'], component: Kds },
  { path: 'floor', label: 'План на сала', group: 'Услуга', perm: ['floor.edit'], component: Floor },
  { path: 'reservations', label: 'Резервации', short: 'Резерв.', group: 'Услуга', perm: ['reservations', 'reservations.view'], component: Reservations },
  { path: 'delivery', label: 'Достава', group: 'Услуга', perm: ['delivery'], component: Delivery },
  { path: 'stock', label: 'Магацин и нарачки', short: 'Магацин', group: 'Залиха и мени', perm: ['stock'], component: Stock },
  { path: 'receive', label: 'Прием и пренос', group: 'Залиха и мени', perm: ['stock'], component: Receive },
  { path: 'invoices', label: 'Фактури (OCR)', group: 'Залиха и мени', perm: ['stock'], component: Invoices },
  { path: 'count', label: 'Попис', group: 'Залиха и мени', perm: ['stock.count'], component: Count },
  { path: 'suppliers', label: 'Суровини и добавувачи', group: 'Залиха и мени', perm: ['suppliers'], component: Suppliers },
  { path: 'waste', label: 'Отпис', group: 'Залиха и мени', perm: ['waste.request', 'waste'], component: Waste },
  { path: 'menu', label: 'Мени', group: 'Залиха и мени', perm: ['menu', 'menu.availability'], component: Menu },
  { path: 'prices', label: 'Happy hour', group: 'Залиха и мени', perm: ['pricing'], component: Prices },
  { path: 'costing', label: 'Маржа', group: 'Залиха и мени', perm: ['costs'], component: Costing },
  { path: 'shifts', label: 'Смени', group: 'Тим', perm: ['shifts'], component: Shifts },
  { path: 'attendance', label: 'Евиденција', group: 'Тим', perm: ['attendance'], component: Attendance },
  { path: 'staff', label: 'Персонал', group: 'Тим', perm: ['users'], component: Staff },
  { path: 'reports', label: 'Извештај', short: 'Извештај', group: 'Увид', perm: ['reports', 'reports.own'], component: Reports },
  { path: 'cameras', label: 'Камери', group: 'Увид', perm: ['audit'], component: Cameras },
  { path: 'messages', label: 'Пораки', group: 'Увид', perm: ['outbox'], component: Messages },
  { path: 'audit', label: 'Дневник', group: 'Увид', perm: ['audit'], component: Audit },
  { path: 'camera-setup', label: 'Камери: поставување', group: 'Систем', perm: ['audit'], component: CameraSetup },
  { path: 'settings', label: 'Поставки и QR', group: 'Систем', perm: ['qr', 'venue'], component: Settings },
  { path: 'profile', label: 'Мој профил', group: 'Систем', perm: [], component: Profile },
];
export const NAV = PAGES.map((p) => ({ path: '/' + p.path, label: p.label, short: p.short || p.label, group: p.group, perm: p.perm }));
export const routes: Routes = [
  ...PAGES.map((p) => ({ path: p.path, component: p.component, title: 'Сала · ' + p.label })),
  { path: 'order/:table', component: Order, title: 'Сала · Нарачка' },
  { path: 'more', component: More, title: 'Сала' },
  { path: '**', redirectTo: 'tables' },
];

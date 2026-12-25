import { Component, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Store, Toast } from './core';
import { Login } from './pages/login';
import { NAV } from './routes';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Login],
  template: `
  @if (!ready()) { <p class="muted" style="padding:40px;text-align:center">Се вчитува…</p> }
  @else if (!store.me()) { <app-login (done)="start()" /> }
  @else {
    <div class="shell">
      <aside class="side-nav">
        <div class="brand"><span class="logo">{{ store.boot()?.venue.name[0] }}</span><div><b>{{ store.boot()?.venue.name }}</b><small>Angular верзија</small></div></div>
        <nav>
          @for (l of links(); track l.path; let i = $index) { @if (i === 0 || links()[i - 1].group !== l.group) { <div class="grp">{{ l.group }}</div> } <a [routerLink]="l.path" routerLinkActive="on">{{ l.label }}</a> }
        </nav>
        <div class="side-foot"><span class="net" [class.off]="!store.online()"></span><span class="grow">{{ store.me().name }}</span><button class="btn s" (click)="store.logout()">Одјава</button></div>
      </aside>
      <div class="content">
        <header class="topbar"><h1>{{ title() }}</h1><span class="grow"></span><span class="net" [class.off]="!store.online()"></span></header>
        <main><router-outlet /></main>
      </div>
      <nav class="dock">
        @for (l of links().slice(0, 4); track l.path) { <a [routerLink]="l.path" routerLinkActive="on"><span>{{ l.short }}</span></a> }
        <a routerLink="/more" routerLinkActive="on"><span>Повеќе</span></a>
      </nav>
    </div>
  }
  <div id="alerts" aria-live="polite">@for (t of toast.items(); track t.id) { <div class="al" [class.ok]="t.kind === 'ok'" [class.bad]="t.kind === 'bad'" (click)="toast.drop(t.id)">{{ t.text }}</div> }</div>`,
})
export class App {
  store = inject(Store);
  toast = inject(Toast);
  private router = inject(Router);
  ready = signal(false);
  title = signal('');
  links = () => NAV.filter((n) => !n.perm.length || n.perm.some((p) => this.store.can(p)));

  constructor() {
    this.router.events.subscribe((e) => {
      if (e instanceof NavigationEnd) this.title.set(NAV.find((n) => e.urlAfterRedirects.startsWith(n.path))?.label || (e.urlAfterRedirects.startsWith('/order') ? 'Нова нарачка' : 'Повеќе'));
    });
    this.start();
  }
  async start() {
    try { await this.store.load(); } catch { this.store.me.set(null); }
    this.ready.set(true);
  }
}

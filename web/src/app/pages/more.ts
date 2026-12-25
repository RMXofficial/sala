import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Store } from '../core';
import { NAV } from '../routes';

@Component({
  selector: 'app-more', imports: [RouterLink],
  template: `<div class="more-grid">@for (l of links(); track l.path) { <a class="card" [routerLink]="l.path">{{ l.label }}</a> }</div>
    <p style="margin-top:16px"><button class="btn d" (click)="store.logout()">Одјава</button></p>`,
})
export class More {
  store = inject(Store);
  links = () => NAV.filter((n) => !n.perm.length || n.perm.some((p) => this.store.can(p)));
}

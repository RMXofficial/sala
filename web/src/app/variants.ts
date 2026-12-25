import { Component, input, output } from '@angular/core';

/** Switcher shown above a screen that exists in more than one design. */
@Component({
  selector: 'app-variants',
  template: `<div class="vbar" role="group" aria-label="Изглед"><span class="lbl">Изглед:</span>
    @for (o of options(); track o[0]) { <button type="button" [class.on]="value() === o[0]" [attr.aria-pressed]="value() === o[0]" (click)="pick.emit(o[0])">{{ o[1] }}</button> }</div>`,
})
export class Variants {
  options = input.required<[string, string][]>();
  value = input.required<string>();
  pick = output<string>();
}

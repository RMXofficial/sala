import { Component, inject, output, signal } from '@angular/core';
import { ApiError, api } from '../core';

@Component({
  selector: 'app-login',
  template: `
  <form class="login" (submit)="submit($event)">
    <h1>Сала</h1><div class="muted">Најава за персонал</div>
    <label class="f" for="ph">Телефон</label><input id="ph" inputmode="tel" autocomplete="username" [value]="phone()" (input)="phone.set(val($event))">
    @if (!need2fa()) {
      <label class="f" for="pin">PIN</label><input id="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="8" [value]="pin()" (input)="pin.set(val($event))">
    } @else {
      <label class="f" for="code">Код од апликацијата за автентикација</label><input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" [value]="code()" (input)="code.set(val($event))">
    }
    <button class="btn p" type="submit" style="width:100%;margin-top:14px" [disabled]="busy()">Најави се</button>
    <div role="alert" style="color:var(--bad);margin-top:10px;min-height:20px">{{ error() }}</div>
  </form>`,
})
export class Login {
  done = output<void>();
  phone = signal(''); pin = signal(''); code = signal(''); error = signal(''); need2fa = signal(false); busy = signal(false);
  val = (e: Event) => (e.target as HTMLInputElement).value;
  async submit(e: Event) {
    e.preventDefault();
    this.busy.set(true); this.error.set('');
    try {
      const r = await api('/api/login', { phone: this.phone(), pin: this.pin(), code: this.need2fa() ? this.code() : undefined });
      if (r.need2fa) this.need2fa.set(true); else this.done.emit();
    } catch (err) {
      const x = err as ApiError;
      this.error.set(x.code === 'locked' ? `${x.message} (${x.data.seconds} s)` : x.message);
    }
    this.busy.set(false);
  }
}

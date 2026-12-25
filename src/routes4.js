// Routes for waitlist, feedback and briefing.
import * as auth from './auth.js';
import { HttpError } from './core.js';
import * as x from './extras.js';

export function register(route, { guestCtx }) {
  x.migrate();
  const need = (user, ...perms) => { if (!perms.some((p) => auth.can(user, p))) throw new HttpError(403, 'forbidden'); };
  route('GET', '/api/waitlist', ({ user, url }) => { need(user, 'order'); return x.waitlist(user.venue_id, url.searchParams.get('method')); });
  route('POST', '/api/waitlist', ({ user, body }) => { need(user, 'order'); return x.addWaiting(user, body); });
  route('POST', '/api/waitlist/:id/seat', ({ user, params, body }) => { need(user, 'order'); x.seatWaiting(user, params.id, body.tableId); return { ok: true }; });
  route('POST', '/api/waitlist/:id/notify', ({ user, params }) => { need(user, 'order'); return x.notifyWaiting(user, params.id); });
  route('DELETE', '/api/waitlist/:id', ({ user, params }) => { need(user, 'order'); x.removeWaiting(user, params.id); return { ok: true }; });
  route('POST', '/api/t/:token/feedback', ({ params, body }) => x.leaveFeedback(guestCtx(params.token).table, body), { public: true });
  route('GET', '/api/briefing', ({ user }) => { need(user, 'reports'); return x.briefing(user.venue_id); });
}

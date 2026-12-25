const token = location.pathname.split('/').pop();
const API = `/api/t/${token}`;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STR = {
  mk: { table: 'Маса', cart: 'Кошничка', send: 'Испрати нарачка', add: 'Додај', note: 'Забелешка (опционално)', total: 'Вкупно', den: 'ден.',
    call: '🙋 Келнер', bill: '🧾 Сметка', called: 'Келнерот е повикан', billAsked: 'Сметката е побарана', sent: 'Нарачката е испратена ✓',
    closed: 'Масата уште не е отворена. Повикајте келнер за да можете да нарачате, а менито можете да го разгледате.',
    soldOut: 'Нема во моментов', remove: 'Отстрани', mine: 'Нарачано на масата', empty: 'Кошничката е празна',
    status: { new: 'Примено', accepted: 'Примено', preparing: 'Се подготвува', ready: 'Готово', served: 'Послужено', void: 'Сторнирано' },
    exclude: 'Без', err: { table_closed: 'Масата не е отворена. Повикајте келнер.', item_unavailable: 'Артиклот штотуку се потроши.', too_many_orders: 'Премногу нарачки, почекајте минута.', bad_qr: 'Невалиден QR код.' },
    closedNow: 'Масата е затворена. Ви благодариме!', items: 'артикли',
    rate: 'Како беше?', rateNote: 'Коментар (опционално)', rateSend: 'Испрати оцена', rateThanks: 'Ви благодариме за оцената!', pay: '💳 Плати', payTitle: 'Плаќање со картичка', payAll: 'Цела сметка', payMine: 'Мои ставки', paySplit: 'Подели', people: 'лица', tip: 'Бакшиш', payNow: 'Продолжи кон плаќање', left: 'Преостанато', none: 'без', paidOk: 'Платено ✓ Ви благодариме!' },
  sq: { table: 'Tavolina', cart: 'Shporta', send: 'Dërgo porosinë', add: 'Shto', note: 'Shënim (opsionale)', total: 'Gjithsej', den: 'den.',
    call: '🙋 Kamerieri', bill: '🧾 Llogaria', called: 'Kamerieri u thirr', billAsked: 'Llogaria u kërkua', sent: 'Porosia u dërgua ✓',
    closed: 'Tavolina nuk është hapur ende. Thirrni kamarierin për të porositur; menynë mund ta shikoni.',
    soldOut: 'Nuk ka për momentin', remove: 'Hiq', mine: 'Porositur në tavolinë', empty: 'Shporta është bosh',
    status: { new: 'Pranuar', accepted: 'Pranuar', preparing: 'Në përgatitje', ready: 'Gati', served: 'Shërbyer', void: 'Anuluar' },
    exclude: 'Pa', err: { table_closed: 'Tavolina nuk është hapur. Thirrni kamarierin.', item_unavailable: 'Artikulli sapo mbaroi.', too_many_orders: 'Shumë porosi, prisni një minutë.', bad_qr: 'Kod QR i pavlefshëm.' },
    closedNow: 'Tavolina u mbyll. Faleminderit!', items: 'artikuj',
    rate: 'Si ishte?', rateNote: 'Koment (opsionale)', rateSend: 'Dërgo vlerësimin', rateThanks: 'Faleminderit për vlerësimin!', pay: '💳 Paguaj', payTitle: 'Pagesë me kartë', payAll: 'E gjithë llogaria', payMine: 'Artikujt e mi', paySplit: 'Ndaj', people: 'persona', tip: 'Bakshish', payNow: 'Vazhdo te pagesa', left: 'Mbetur', none: 'pa', paidOk: 'U pagua ✓ Faleminderit!' },
  en: { table: 'Table', cart: 'Basket', send: 'Send order', add: 'Add', note: 'Note (optional)', total: 'Total', den: 'MKD',
    call: '🙋 Waiter', bill: '🧾 Bill', called: 'Waiter is on the way', billAsked: 'Bill requested', sent: 'Order sent ✓',
    closed: 'This table is not open yet. Call a waiter to order — you can browse the menu meanwhile.',
    soldOut: 'Sold out', remove: 'Remove', mine: 'Ordered at this table', empty: 'Your basket is empty',
    status: { new: 'Received', accepted: 'Received', preparing: 'Preparing', ready: 'Ready', served: 'Served', void: 'Cancelled' },
    exclude: 'No', err: { table_closed: 'Table is not open. Please call a waiter.', item_unavailable: 'That item just sold out.', too_many_orders: 'Too many orders, wait a minute.', bad_qr: 'Invalid QR code.' },
    closedNow: 'Table closed. Thank you!', items: 'items',
    rate: 'How was it?', rateNote: 'Comment (optional)', rateSend: 'Send rating', rateThanks: 'Thanks for your rating!', pay: '💳 Pay', payTitle: 'Pay by card', payAll: 'Whole bill', payMine: 'My items', paySplit: 'Split', people: 'people', tip: 'Tip', payNow: 'Continue to payment', left: 'Left to pay', none: 'none', paidOk: 'Paid ✓ Thank you!' },
};
const LANGS = ['mk', 'sq', 'en'];
function detectLang() {
  try { const saved = localStorage.getItem('lang'); if (LANGS.includes(saved)) return saved; } catch {}
  for (const l of navigator.languages || [navigator.language]) { const c = String(l).slice(0, 2); if (LANGS.includes(c)) return c; }
  return 'en';
}
let lang = detectLang();
const t = () => STR[lang];
const nm = (o) => o?.[lang] || o?.mk || o?.en || '';

let data = null;
let cart = [];
try { cart = JSON.parse(sessionStorage.getItem(`cart:${token}`) || '[]'); } catch {}
const filters = { exclude: new Set(), diets: new Set() };

const saveCart = () => { try { sessionStorage.setItem(`cart:${token}`, JSON.stringify(cart)); } catch {} };
const itemById = (id) => data.menu.items.find((i) => i.id === id);
const priceOf = (it) => data.prices?.[it.id]?.price ?? it.price;
const linePrice = (l) => { const it = itemById(l.itemId); if (!it) return 0; return (priceOf(it) + l.mods.reduce((s, m) => s + (it.modifiers.find((x) => x.id === m)?.price || 0), 0)) * l.qty; };

function toast(msg, ms = 2400) { const el = $('#toast'); el.textContent = msg; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (el.hidden = true), ms); }

async function api(path, body) {
  const r = await fetch(API + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'error'); e.data = j; throw e; }
  return j;
}

async function load() {
  try { data = await api(''); } catch (e) { document.body.innerHTML = `<p style="padding:40px;text-align:center">${esc(t().err[e.message] || e.message)}</p>`; return; }
  cart = cart.filter((l) => itemById(l.itemId)?.available);
  render();
}

function render() {
  document.documentElement.lang = lang;
  document.title = `${data.venue.name} · ${t().table} ${data.table.label}`;
  $('#venue').textContent = data.venue.name;
  $('#tbl').textContent = `${t().table} ${data.table.label}`;
  $('#langs').innerHTML = LANGS.map((l) => `<button data-lang="${l}" class="${l === lang ? 'on' : ''}">${l.toUpperCase()}</button>`).join('');
  $('#banner').innerHTML = data.open ? '' : `<div class="b">${esc(t().closed)}</div>`;
  $('#callBtn').textContent = t().call;
  $('#billBtn').textContent = t().bill;
  $('#billBtn').hidden = !data.open;
  $('#payBtn').textContent = t().pay;
  $('#payBtn').hidden = !(data.open && data.onlinePay && data.session?.total > 0);

  const visible = data.menu.items.filter((i) => !i.allergens.some((a) => filters.exclude.has(a)) && [...filters.diets].every((d) => i.diets.includes(d)));
  const cats = data.menu.categories.filter((c) => visible.some((i) => i.categoryId === c.id));
  $('#cats').innerHTML = cats.map((c) => `<a href="#c${c.id}" data-cat="${c.id}">${esc(nm(c.name))}</a>`).join('');

  const usedAllergens = [...new Set(data.menu.items.flatMap((i) => i.allergens))];
  const usedDiets = [...new Set(data.menu.items.flatMap((i) => i.diets))].filter((d) => d !== 'spicy');
  $('#filters').innerHTML = usedDiets.map((d) => `<button data-diet="${d}" class="${filters.diets.has(d) ? 'on' : ''}">${data.diets[d].icon} ${esc(data.diets[d][lang])}</button>`).join('')
    + usedAllergens.map((a) => `<button data-ex="${a}" class="${filters.exclude.has(a) ? 'on' : ''}">${t().exclude} ${esc(data.allergens[a][lang].toLowerCase())}</button>`).join('');

  const inCart = (id) => cart.filter((l) => l.itemId === id).reduce((s, l) => s + l.qty, 0);
  $('#menu').innerHTML = cats.map((c) => `<h2 id="c${c.id}">${esc(nm(c.name))}</h2>` + visible.filter((i) => i.categoryId === c.id).map((i) => {
    const tags = [...i.diets.map((d) => data.diets[d]?.icon), ...i.allergens.map((a) => data.allergens[a]?.[lang])].filter(Boolean).join(' · ');
    const n = inCart(i.id);
    return `<button class="item${i.available ? '' : ' na'}" data-item="${i.id}" ${i.available ? '' : 'disabled'}>
      ${i.image ? `<img src="${esc(i.image)}" alt="" loading="lazy">` : ''}
      <div><div class="n">${esc(nm(i.name))}</div>${nm(i.descr) ? `<div class="d">${esc(nm(i.descr))}</div>` : ''}
      <div class="meta"><span class="price">${priceOf(i) < i.price ? `<s class="muted" style="font-weight:400">${i.price}</s> <span style="color:var(--ok)">${priceOf(i)} ${t().den}</span> <span class="tag">${esc(data.prices[i.id].ruleName || '')}</span>` : `${i.price} ${t().den}`}</span>${i.available ? '' : `<span class="tag">${t().soldOut}</span>`}${tags ? `<span class="tag">${esc(tags)}</span>` : ''}</div></div>
      ${n ? `<span class="qtyb">${n}</span>` : ''}</button>`;
  }).join('')).join('');

  const count = cart.reduce((s, l) => s + l.qty, 0);
  const total = cart.reduce((s, l) => s + linePrice(l), 0);
  $('#cartBtn').hidden = !count;
  $('#cartBtn').innerHTML = `<span>${t().cart} · ${count}</span><span>${total} ${t().den}</span>`;
  renderMine();
}

function renderMine() {
  const s = data.session;
  if (!s || !s.orders.length) { $('#myorders').innerHTML = ''; return; }
  const lines = s.orders.flatMap((o) => o.lines);
  $('#myorders').innerHTML = `<div class="card"><b>${t().mine}</b>${lines.map((l) => `<div class="line"><div>${l.qty} × ${esc(nm(itemById(l.itemId)?.name) || l.name)}${l.mods.length ? `<div class="x">${esc(l.mods.map((m) => nm(itemById(l.itemId)?.modifiers.find((x) => x.id === m.id)?.name) || m.name).join(', '))}</div>` : ''}</div>
    <span class="st ${l.status}" style="margin-left:auto;align-self:center">${t().status[l.status]}</span></div>`).join('')}
    <div class="total"><span>${t().total}</span><span>${s.total} ${t().den}</span></div>
    <button class="act" id="rateBtn" style="width:100%">⭐ ${t().rate}</button></div>`;
}

// rating sheet; the venue picks stars or faces in settings
function openRate() {
  const faces = data.feedbackStyle === 'faces';
  const labels = faces ? ['😠', '🙁', '😐', '🙂', '😍'] : ['★', '★', '★', '★', '★'];
  let rating = 0, comment = '';
  const body = $('#sheetBody');
  const draw = () => {
    body.innerHTML = `<h3>${t().rate}</h3><div style="display:flex;justify-content:space-between;margin:14px 0">${labels.map((l, i) => `<button data-r="${i + 1}" aria-label="${i + 1}/5" aria-pressed="${rating === i + 1}" style="font-size:38px;background:none;border:0;opacity:${(faces ? rating === i + 1 : i < rating) || !rating ? 1 : 0.3};color:${faces ? 'inherit' : 'var(--accent)'}">${l}</button>`).join('')}</div>
      <textarea id="rc" rows="3" maxlength="300" placeholder="${esc(t().rateNote)}">${esc(comment)}</textarea><button class="primary" id="rateGo" style="margin-top:12px" ${rating ? '' : 'disabled'}>${t().rateSend}</button>`;
  };
  draw();
  body.onchange = null;
  body.onclick = async (e) => {
    const r = e.target.closest('[data-r]');
    if (r) { comment = $('#rc').value; rating = Number(r.dataset.r); return draw(); }
    if (e.target.id !== 'rateGo') return;
    try { await api('/feedback', { rating, comment: $('#rc').value }); closeSheet(); toast(t().rateThanks); }
    catch (err) { toast(t().err[err.message] || err.message); }
  };
  $('#sheet').hidden = false;
}

function openItem(id) {
  const it = itemById(id);
  if (!it?.available) return;
  const state = { qty: 1, mods: new Set(), note: '' };
  const body = $('#sheetBody');
  const draw = () => {
    const unit = priceOf(it) + [...state.mods].reduce((s, m) => s + (it.modifiers.find((x) => x.id === m)?.price || 0), 0);
    body.innerHTML = `${it.image ? `<img class="hero" src="${esc(it.image)}" alt="">` : ''}<h3>${esc(nm(it.name))}</h3>
      ${nm(it.descr) ? `<div class="muted">${esc(nm(it.descr))}</div>` : ''}
      ${it.allergens.length ? `<div class="tag" style="margin-top:8px">⚠️ ${esc(it.allergens.map((a) => data.allergens[a][lang]).join(', '))}</div>` : ''}
      ${it.modifiers.map((m) => `<label class="opt"><input type="checkbox" data-mod="${esc(m.id)}" ${state.mods.has(m.id) ? 'checked' : ''}>${esc(nm(m.name))}${m.price ? `<span class="muted" style="margin-left:auto">+${m.price} ${t().den}</span>` : ''}</label>`).join('')}
      <textarea rows="2" maxlength="140" placeholder="${esc(t().note)}" id="lnote">${esc(state.note)}</textarea>
      <div class="qty"><button data-q="-1">−</button><b>${state.qty}</b><button data-q="1">+</button><span style="margin-left:auto" class="price">${unit * state.qty} ${t().den}</span></div>
      <button class="primary" id="addBtn">${t().add}</button>`;
  };
  draw();
  body.onclick = (e) => {
    const q = e.target.closest('[data-q]');
    if (q) { state.note = $('#lnote').value; state.qty = Math.max(1, Math.min(20, state.qty + Number(q.dataset.q))); draw(); return; }
    if (e.target.id === 'addBtn') {
      const note = $('#lnote').value.trim();
      const mods = [...state.mods].sort();
      const same = cart.find((l) => l.itemId === id && l.note === note && l.mods.join() === mods.join());
      if (same) same.qty += state.qty; else cart.push({ itemId: id, qty: state.qty, mods, note });
      saveCart(); closeSheet(); render();
    }
  };
  body.onchange = (e) => {
    const m = e.target.dataset.mod;
    if (m) { state.note = $('#lnote').value; e.target.checked ? state.mods.add(m) : state.mods.delete(m); draw(); }
  };
  $('#sheet').hidden = false;
}

function openCart() {
  const body = $('#sheetBody');
  const draw = () => {
    if (!cart.length) { closeSheet(); render(); return; }
    const total = cart.reduce((s, l) => s + linePrice(l), 0);
    body.innerHTML = `<h3>${t().cart}</h3>${cart.map((l, i) => {
      const it = itemById(l.itemId);
      const mods = l.mods.map((m) => nm(it.modifiers.find((x) => x.id === m)?.name)).filter(Boolean);
      return `<div class="line"><div><b>${l.qty} ×</b> ${esc(nm(it.name))}${mods.length || l.note ? `<div class="x">${esc([...mods, l.note].filter(Boolean).join(' · '))}</div>` : ''}</div>
        <span style="margin-left:auto">${linePrice(l)}</span><button class="rm" data-rm="${i}">${t().remove}</button></div>`;
    }).join('')}
      <div class="total"><span>${t().total}</span><span>${total} ${t().den}</span></div>
      ${data.open ? '' : `<p class="muted">${esc(t().closed)}</p>`}
      <button class="primary" id="sendBtn" ${data.open ? '' : 'disabled'}>${t().send}</button>`;
  };
  draw();
  body.onchange = null;
  body.onclick = async (e) => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { cart.splice(Number(rm.dataset.rm), 1); saveCart(); draw(); return; }
    if (e.target.id === 'sendBtn') {
      e.target.disabled = true;
      const uuid = cartUuid();
      try {
        await api('/order', { uuid, lines: cart });
        cart = []; saveCart(); sessionStorage.removeItem(`uuid:${token}`);
        closeSheet(); toast(t().sent); await load();
      } catch (err) {
        if (err.message === 'item_unavailable' || err.message === 'too_many_orders') sessionStorage.removeItem(`uuid:${token}`);
        toast(t().err[err.message] || err.message, 3500); e.target.disabled = false;
        if (err.message === 'item_unavailable') { await load(); openCart(); }
      }
    }
  };
  $('#sheet').hidden = false;
}
async function openPay() {
  let b;
  try { b = await api('/bill'); } catch (e) { return toast(t().err[e.message] || e.message); }
  const st = { mode: 'all', n: 2, sel: new Map(), tipPct: 0 };
  const body = $('#sheetBody');
  const amount = () => (st.mode === 'all' ? b.remaining : st.mode === 'split' ? Math.ceil(b.remaining / st.n) : [...st.sel].reduce((a, [id, q]) => a + q * b.lines.find((l) => l.id === id).unitPrice, 0));
  const draw = () => {
    const a = Math.min(amount(), b.remaining), tip = Math.round(a * st.tipPct / 100 / 10) * 10;
    body.innerHTML = `<h3>${t().payTitle}</h3><div class="total" style="margin-top:4px"><span>${t().left}</span><span>${b.remaining} ${t().den}</span></div>
      <div class="filters" style="padding:0">${[['all', t().payAll], ['mine', t().payMine], ['split', t().paySplit]].map(([k, l]) => `<button data-pm="${k}" class="${st.mode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${st.mode === 'mine' ? b.lines.filter((l) => l.openQty > 0).map((l) => `<div class="line"><div class="grow">${esc(nm(itemById(l.itemId)?.name) || l.name)}<div class="x">${l.unitPrice} ${t().den}</div></div>
        <div class="qty" style="margin:0"><button data-pq="${l.id}:-1">−</button><b>${st.sel.get(l.id) || 0}</b><button data-pq="${l.id}:1">+</button></div></div>`).join('') : ''}
      ${st.mode === 'split' ? `<div class="qty"><button data-pn="-1">−</button><b>${st.n}</b><button data-pn="1">+</button><span>${t().people}</span></div>` : ''}
      <div class="filters" style="padding:10px 0 0"><span class="muted" style="align-self:center">${t().tip}:</span>${[0, 5, 10, 15].map((p) => `<button data-tp="${p}" class="${st.tipPct === p ? 'on' : ''}">${p ? `${p}%` : t().none}</button>`).join('')}</div>
      <div class="total"><span>${t().total}</span><span>${a + tip} ${t().den}</span></div>
      <button class="primary" id="payGo" ${a > 0 ? '' : 'disabled'}>${t().payNow}</button>`;
  };
  draw();
  body.onchange = null;
  body.onclick = async (e) => {
    const m = e.target.closest('[data-pm]')?.dataset.pm; if (m) { st.mode = m; return draw(); }
    const q = e.target.closest('[data-pq]')?.dataset.pq;
    if (q) { const [id, d] = q.split(':').map(Number); const l = b.lines.find((x) => x.id === id); st.sel.set(id, Math.max(0, Math.min(l.openQty, (st.sel.get(id) || 0) + d))); return draw(); }
    const n = e.target.closest('[data-pn]')?.dataset.pn; if (n) { st.n = Math.max(2, Math.min(20, st.n + Number(n))); return draw(); }
    const tp = e.target.closest('[data-tp]')?.dataset.tp; if (tp != null) { st.tipPct = Number(tp); return draw(); }
    if (e.target.id === 'payGo') {
      e.target.disabled = true;
      const a = Math.min(amount(), b.remaining);
      const req = { tip: Math.round(a * st.tipPct / 100 / 10) * 10 };
      if (st.mode === 'mine') req.lines = [...st.sel].filter(([, q2]) => q2 > 0).map(([lineId, qty]) => ({ lineId, qty }));
      else req.amount = a;
      try { const r = await api('/pay', req); location.href = r.redirect; }
      catch (err) { toast(t().err[err.message] || err.message); e.target.disabled = false; }
    }
  };
  $('#sheet').hidden = false;
}

// one uuid per basket attempt: a double tap or retry after a network blip can't create two orders
function cartUuid() {
  let u = sessionStorage.getItem(`uuid:${token}`);
  if (!u) { u = crypto.randomUUID(); sessionStorage.setItem(`uuid:${token}`, u); }
  return u;
}
function closeSheet() { $('#sheet').hidden = true; }

document.addEventListener('click', async (e) => {
  const el = e.target;
  if (el.closest('[data-close]')) return closeSheet();
  const l = el.closest('[data-lang]');
  if (l) { lang = l.dataset.lang; try { localStorage.setItem('lang', lang); } catch {} return render(); }
  const it = el.closest('[data-item]');
  if (it) return openItem(Number(it.dataset.item));
  const d = el.closest('[data-diet]');
  if (d) { filters.diets.has(d.dataset.diet) ? filters.diets.delete(d.dataset.diet) : filters.diets.add(d.dataset.diet); return render(); }
  const x = el.closest('[data-ex]');
  if (x) { filters.exclude.has(x.dataset.ex) ? filters.exclude.delete(x.dataset.ex) : filters.exclude.add(x.dataset.ex); return render(); }
  if (el.id === 'cartBtn' || el.closest('#cartBtn')) return openCart();
  if (el.id === 'payBtn') return openPay();
  if (el.id === 'rateBtn') return openRate();
  if (el.id === 'callBtn' || el.id === 'billBtn') {
    const type = el.id === 'billBtn' ? 'bill' : 'waiter';
    el.disabled = true;
    try { await api('/call', { type }); toast(type === 'bill' ? t().billAsked : t().called); }
    catch (err) { toast(t().err[err.message] || err.message); }
    setTimeout(() => (el.disabled = false), 20_000);
  }
});

// live updates: kitchen status, sold-out items, table opened/closed
function listen() {
  const es = new EventSource(`${API}/events`);
  let timer;
  const refresh = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  es.addEventListener('lines', refresh);
  es.addEventListener('order', refresh);
  es.addEventListener('menu', refresh);
  es.addEventListener('opened', () => { es.close(); load().then(listen); });
  es.addEventListener('closed', (e) => {
    const moved = JSON.parse(e.data || '{}').moved;
    if (!moved) toast(t().closedNow, 5000);
    es.close(); load().then(listen);
  });
}
load().then(listen);

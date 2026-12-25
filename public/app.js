// Sala staff app: waiter PWA, floor plan, KDS, menu editor, staff, settings, audit. Vanilla JS, no build step.
import { initOps1 } from './ops1.js';
import { initOps2 } from './ops2.js';
import { initOps3 } from './ops3.js';
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nm = (o) => o?.mk || o?.en || o?.sq || '';
const den = (n) => `${Number(n || 0).toLocaleString('mk-MK', { hourCycle: 'h23' })} ден.`;
const ago = (ts) => { const m = Math.floor((Date.now() - ts) / 60000); return m < 60 ? `${m} мин` : `${Math.floor(m / 60)}ч ${m % 60}м`; };
const clock = (ts) => new Date(ts).toLocaleTimeString('mk-MK', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

const ROLE = { owner: 'Сопственик', manager: 'Менаџер', waiter: 'Келнер', bar: 'Шанк', kitchen: 'Кујна', storekeeper: 'Магационер', worker: 'Работник' };
const STATUS = { new: 'Ново', accepted: 'Примено', preparing: 'Се готви', ready: 'Готово', served: 'Послужено', void: 'Сторно' };
const TSTATUS = { free: 'Слободна', occupied: 'Зафатена', waiting: 'Чека нарачка', bill: 'Чека сметка', reserved: 'Резервирана' };
const ERR = {
  bad_login: 'Погрешен телефон или PIN.', bad_code: 'Погрешен код.', locked: 'Премногу обиди. Почекајте.', forbidden: 'Немате дозвола.',
  not_your_table: 'Масата е на друг келнер.', approval_required: 'Потребен е PIN од менаџер.', reason_required: 'Внесете причина.',
  item_unavailable: 'Артиклот е потрошен.', target_occupied: 'Масата е зафатена.', table_in_use: 'Масата е отворена.', session_not_open: 'Масата не е отворена.',
  phone_taken: 'Телефонот веќе постои.', bad_pin: 'PIN мора да има 4–8 цифри.', setup_2fa: 'Прво вклучете двофакторска најава.', no_printer: 'Нема принтер.',
  role_not_allowed: 'Не можете да доделите таа улога.', payment_required: 'Изберете начин на плаќање.', bad_transition: 'Статусот не може да се смени така.',
  bad_amount: 'Износот е поголем од преостанатото.', fiscal_pending: 'Прво решете ја фискалната сметка.', line_already_paid: 'Ставката е веќе платена.', contact_required: 'Внесете име и телефон.',
  table_conflict: 'Масата е веќе резервирана.', unknown_item: 'Непознат артикл.', external_id_required: 'Внесете број на нарачка.', bad_dates: 'Невалидни датуми.', bad_time: 'Невалидно време.',
  not_semi_product: 'Не е полупроизвод.', count_not_submitted: 'Пописот не е завршен.', ingredient_not_found: 'Непозната суровина.', bad_location: 'Изберете локација.', bad_line: 'Проверете ги количините и цените.',
  online_payments_disabled: 'Онлајн плаќањето не е вклучено.', not_paid: 'Сметката не е платена.',
  cameras_disabled: 'Камерите се исклучени.', legal_checklist_incomplete: 'Потврдете ги правните услови.', bad_file: 'Невалидна датотека (слика или PDF).', not_ready: 'Документот уште не е прочитан.', ocr_not_configured: 'OCR не е поставен (ANTHROPIC_API_KEY).', bad_stream_url: 'Невалидна RTSP адреса.',
};

// ---------- API ----------
async function api(path, body, method) {
  const opts = body !== undefined || method ? { method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) } : {};
  let r;
  try { r = await fetch(path, opts); } catch { const e = new Error('offline'); e.offline = true; throw e; }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { state.me = null; renderLogin(); throw new Error('login_required'); }
  if (!r.ok) { const e = new Error(j.error || `http_${r.status}`); e.data = j; e.status = r.status; throw e; }
  return j;
}
const errMsg = (e) => ERR[e.message] || e.message;

// ---------- state ----------
const state = { me: null, boot: null, view: null, tableId: null, online: true, editPlan: false, zone: null, kdsStation: 0, composer: null };
const can = (p) => state.me?.perms?.includes(p);
const isMobile = () => matchMedia('(max-width: 899px)').matches;

// ---------- alerts (sound + vibration) ----------
let audioCtx;
function beep(kind = 'info') {
  try {
    audioCtx ||= new AudioContext();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = kind === 'bad' ? 330 : kind === 'ok' ? 880 : 660;
    g.gain.setValueAtTime(0.15, audioCtx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.35);
    o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.35);
  } catch {}
}
function alertMsg(text, { kind = 'info', sticky = false, onClick, vibrate = false } = {}) {
  const el = document.createElement('div');
  el.className = `al ${kind}`;
  el.innerHTML = `<span class="grow">${esc(text)}</span><span>✕</span>`;
  el.onclick = () => { el.remove(); onClick?.(); };
  $('#alerts').prepend(el);
  if (!sticky) setTimeout(() => el.remove(), 6000);
  if (vibrate && navigator.vibrate) navigator.vibrate([200, 100, 200]);
  if (vibrate || kind !== 'info') beep(kind);
}

// ---------- modal ----------
function modal(html, onClick) {
  $('#mbody').innerHTML = html;
  $('#modal').hidden = false;
  $('#mbody').onclick = onClick || null;
  return $('#mbody');
}
const closeModal = () => { $('#modal').hidden = true; $('#mbody').innerHTML = ''; };
document.addEventListener('click', (e) => { if (e.target.closest('[data-mclose]')) closeModal(); });

// ---------- boot ----------
async function start() {
  try { state.me = await api('/api/me'); } catch { return renderLogin(); }
  await loadBoot();
  connectEvents();
  window.addEventListener('hashchange', route);
  route();
  flushQueue();
}
async function loadBoot() {
  try {
    state.boot = await api('/api/bootstrap');
    try { localStorage.setItem('boot', JSON.stringify(state.boot)); } catch {}
  } catch (e) {
    if (!e.offline) throw e;
    try { state.boot = JSON.parse(localStorage.getItem('boot')); } catch {}
  }
}
function defaultView() {
  if (can('kds') && !can('order')) return 'kds';
  if (can('floor.edit') && !isMobile()) return 'floor';
  if (can('order')) return 'tables';
  if (can('floor.view')) return 'floor';
  return 'me';
}
function route() {
  const m = /^#clock=([\w-]+)$/.exec(location.hash);
  if (m) { history.replaceState(null, '', '/app#me'); state.view = 'me'; render(); return O2.clockFromHash(m[1]); }
  const v = location.hash.slice(1) || (location.pathname === '/kds' ? 'kds' : defaultView());
  state.view = v;
  render();
}

// ---------- login ----------
function renderLogin(step = { phone: '', pin: '', need2fa: false }) {
  const root = $('#root');
  let { phone, pin } = step;
  try { phone ||= localStorage.getItem('phone') || ''; } catch {}
  const draw = (err = '') => {
    root.innerHTML = `<div class="login"><h1>Сала</h1><div class="muted">Најава за персонал</div>
      <label class="f">Телефон</label><input id="ph" inputmode="tel" autocomplete="username" value="${esc(phone)}" placeholder="07x xxx xxx">
      ${step.need2fa ? `<label class="f">Код од апликација за автентикација</label><input id="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code">` : `
      <div class="dots">${[0, 1, 2, 3].map((i) => `<i class="${i < pin.length ? 'f' : ''}"></i>`).join('')}${pin.length > 4 ? `<span>+${pin.length - 4}</span>` : ''}</div>
      <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9, '⌫', 0, '→'].map((k) => `<button data-k="${k}">${k}</button>`).join('')}</div>`}
      ${step.need2fa ? '<button class="btn p" id="go" style="width:100%;margin-top:14px">Најава</button>' : ''}
      <div style="color:var(--bad);margin-top:10px;min-height:20px">${esc(err)}</div></div>`;
    $('#ph').oninput = (e) => (phone = e.target.value);
    if (step.need2fa) { $('#code').focus(); $('#code').onkeydown = (e) => e.key === 'Enter' && submit(); $('#go').onclick = submit; }
  };
  const submit = async () => {
    try {
      const r = await api('/api/login', { phone, pin, code: step.need2fa ? $('#code').value : undefined });
      try { localStorage.setItem('phone', phone); } catch {}
      if (r.need2fa) return renderLogin({ phone, pin, need2fa: true });
      start();
    } catch (e) {
      pin = ''; step.pin = '';
      draw(e.message === 'locked' ? `${ERR.locked} (${e.data.seconds} s)` : errMsg(e));
    }
  };
  draw();
  root.onclick = (e) => {
    const k = e.target.closest('[data-k]')?.dataset.k;
    if (k == null) return;
    if (k === '⌫') pin = pin.slice(0, -1);
    else if (k === '→') return submit();
    else if (pin.length < 8) pin += k;
    step.pin = pin;
    draw();
  };
  document.onkeydown = (e) => {
    if (state.me || step.need2fa || document.activeElement?.id === 'ph') return;
    if (/^\d$/.test(e.key) && pin.length < 8) { pin += e.key; draw(); }
    else if (e.key === 'Backspace') { pin = pin.slice(0, -1); draw(); }
    else if (e.key === 'Enter') submit();
  };
}

// ---------- shell ----------
// [key, label, visible?, group, icon]
const VIEWS = [
  ['tables', 'Маси', () => can('order'), 'service', 'grid'],
  ['floor', 'План на сала', () => can('floor') || can('floor.view'), 'service', 'map'],
  ['kds', 'Кујна / Шанк', () => can('kds'), 'service', 'flame'],
  ['delivery', 'Достава', () => can('delivery'), 'service', 'bike'],
  ['reservations', 'Резервации', () => can('reservations') || can('reservations.view'), 'service', 'calendar'],
  ['stock', 'Магацин', () => can('stock') || can('stock.count'), 'stock', 'box'],
  ['waste', 'Отпис', () => can('waste.request') && !can('stock') && !can('stock.count'), 'stock', 'trash'],
  ['costing', 'Нормативи', () => can('costs'), 'stock', 'scale'],
  ['menu', 'Мени', () => can('menu') || can('menu.availability'), 'stock', 'book'],
  ['prices', 'Цени и happy hour', () => can('pricing') || can('menu.price'), 'stock', 'tag'],
  ['shifts', 'Смени', () => can('shifts'), 'people', 'clock'],
  ['attendance', 'Евиденција', () => can('attendance'), 'people', 'check'],
  ['staff', 'Персонал', () => can('users'), 'people', 'users'],
  ['reports', 'Извештај', () => can('reports') || can('reports.own'), 'insight', 'chart'],
  ['cameras', 'Камери и AI', () => ['owner', 'manager'].includes(state.me.role), 'insight', 'eye'],
  ['messages', 'Пораки', () => can('outbox'), 'insight', 'send'],
  ['audit', 'Дневник', () => can('audit'), 'insight', 'list'],
  ['settings', 'Поставки', () => can('venue') || can('qr'), 'system', 'cog'],
  ['me', 'Мој профил', () => true, 'system', 'user'],
];
const GROUPS = { service: 'Услуга', stock: 'Залиха и мени', people: 'Тим', insight: 'Увид', system: 'Систем' };
const ICON_PATHS = {
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z', map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15',
  flame: 'M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-3 2-4 2-7 2 1 3 3 3 5', bike: 'M5 17a3 3 0 1 0 0-.01M19 17a3 3 0 1 0 0-.01M5 17l4-8h6l4 8M9 9l3 8M14 5h3',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  scale: 'M12 4v16M5 20h14M5 8h14M5 8l-3 6a3 3 0 0 0 6 0zM19 8l-3 6a3 3 0 0 0 6 0z', book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM19 19v2H6',
  tag: 'M3 12V4h8l10 10-8 8zM7.5 7.5h.01', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2', check: 'M4 12l5 5L20 6',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3', chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', send: 'M22 2L11 13M22 2l-7 20-4-9-9-4z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', cog: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1-3-2 .5-1.5-1.5L17 5l-3-1-1 2h-2l-1-2-3 1 .5 2L6 8.5 4 8l-1 3 2 1v1l-2 1 1 3 2-.5L7.5 17 7 19l3 1 1-2h2l1 2 3-1-.5-2 1.5-1.5 2 .5 1-3-2-1z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0', more: 'M5 12h.01M12 12h.01M19 12h.01', logo: '',
};
const icon = (name, size = 18) => `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICON_PATHS[name] || ''}"/></svg>`;
function render() {
  if (!state.me) return;
  document.onkeydown = null;
  const root = $('#root');
  root.onclick = null;
  const qn = queue().length;
  const visible = VIEWS.filter(([, , ok]) => ok());
  const cur = visible.find(([k]) => k === state.view) || (state.view === 'order' ? ['order', 'Нова нарачка'] : visible[0]);
  const groups = Object.entries(GROUPS).map(([g, gl]) => [gl, visible.filter((v) => v[3] === g)]).filter(([, l]) => l.length);
  const navLink = ([k, label, , , ic]) => `<a href="#${k}" class="${state.view === k ? 'on' : ''}">${icon(ic)}<span>${label}</span></a>`;
  const dock = visible.filter((v) => v[0] !== 'me').slice(0, 4);
  root.innerHTML = `<div class="shell">
    <aside class="side-nav noprint"><div class="brand"><span class="logo">${esc((state.boot?.venue?.name || 'С').trim().charAt(0))}</span><div><b>${esc(state.boot?.venue?.name || 'Сала')}</b><small>Сала · ${ROLE[state.me.role]}</small></div></div>
      <nav>${groups.map(([gl, list]) => `<div class="grp">${gl}</div>${list.map(navLink).join('')}`).join('')}</nav>
      <div class="side-foot"><span class="net ${state.online ? '' : 'off'}"></span><span class="grow">${state.online ? 'Поврзано' : 'Без врска'}${qn ? ` · ⏳ ${qn}` : ''}</span><span>${esc(state.me.name)}</span></div></aside>
    <div class="content"><header class="topbar noprint"><h1>${esc(cur?.[1] || '')}</h1><span class="grow"></span>
      ${qn ? `<span class="chip warn" title="Нарачки што чекаат интернет">⏳ ${qn}</span>` : ''}<span class="net ${state.online ? '' : 'off'}" title="${state.online ? 'Поврзано' : 'Нема врска'}"></span>
      <a class="avatar" href="#me" title="${esc(state.me.name)}">${esc(state.me.name.trim().charAt(0))}</a></header>
      <main id="main"></main></div>
    <nav class="dock noprint">${dock.map(([k, label, , , ic]) => `<a href="#${k}" class="${state.view === k ? 'on' : ''}">${icon(ic)}<span>${label.split(/[ /]/)[0]}</span></a>`).join('')}<a href="#" data-more class="${dock.some(([k]) => k === state.view) ? '' : 'on'}">${icon('more')}<span>Повеќе</span></a></nav></div>`;
  root.querySelector('[data-more]').onclick = (e) => {
    e.preventDefault();
    modal(`<h2>Сите екрани</h2>${groups.map(([gl, list]) => `<div class="grp">${gl}</div><div class="more-grid">${list.map(navLink).join('')}</div>`).join('')}`, (ev) => { if (ev.target.closest('a[href^="#"]')) closeModal(); });
  };
  const main = $('#main');
  if (state.me.must2fa) main.insertAdjacentHTML('afterbegin', `<div class="banner">🔐 За улогата ${ROLE[state.me.role]} е потребна двофакторска најава. <a href="#me">Вклучете ја</a>.</div>`);
  const fn = { tables: viewTables, floor: viewFloor, kds: viewKds, menu: viewMenu, staff: viewStaff, settings: viewSettings, audit: viewAudit, today: viewToday, me: viewMe, order: viewComposer,
    delivery: O1.viewDelivery, reservations: O1.viewReservations, stock: O1.viewStock, waste: O1.viewWaste, costing: O1.viewCosting, prices: O1.viewPrices, messages: O1.viewMessages,
    shifts: O2.viewShifts, attendance: O2.viewAttendance, reports: O2.viewReports, cameras: O3.viewCameras }[state.view];
  (fn || viewTables)(main);
}

// ---------- realtime ----------
let es, refreshTimer;
function scheduleRefresh(ms = 200) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    try { state.boot.floor = await api('/api/floor'); } catch { return; }
    if (['tables', 'floor'].includes(state.view)) rerenderKeepScroll();
    if (state.view === 'kds') loadKds();
  }, ms);
}
function rerenderKeepScroll() { const y = scrollY; const sideY = $('.side')?.scrollTop; render(); scrollTo(0, y); if ($('.side') && sideY) $('.side').scrollTop = sideY; }
const myTable = (d) => d.waiterId == null || d.waiterId === state.me.id;
function connectEvents() {
  es?.close();
  es = new EventSource('/api/events');
  es.onopen = () => { if (!state.online) { state.online = true; render(); flushQueue(); } };
  es.onerror = () => { if (state.online) { state.online = false; render(); } };
  const on = (type, fn) => es.addEventListener(type, (e) => fn(JSON.parse(e.data || '{}')));
  on('order', (d) => {
    scheduleRefresh();
    if (state.view === 'kds') { beep('ok'); }
    if (d.source === 'guest' && can('order')) {
      const t = state.boot.floor.find((x) => x.id === d.tableId);
      if (t && (!t.session?.waiterId || t.session.waiterId === state.me.id)) alertMsg(`📱 Нова QR нарачка — маса ${t.label}`, { vibrate: true, onClick: () => openTable(t.id) });
    }
  });
  on('lines', (d) => {
    scheduleRefresh();
    if (d.status === 'ready' && can('order') && myTable(d)) alertMsg(`✅ Готово за маса ${d.table}`, { kind: 'ok', vibrate: true, sticky: true, onClick: () => openTable(d.tableId) });
  });
  on('call', (d) => {
    scheduleRefresh();
    if (can('order') && myTable(d)) alertMsg(d.type === 'bill' ? `🧾 Маса ${d.table} бара сметка` : `🙋 Маса ${d.table} вика келнер`, { vibrate: true, sticky: true, onClick: () => openTable(d.tableId) });
  });
  on('print', (d) => {
    scheduleRefresh();
    if (!d.ok && (d.waiterId === state.me.id || can('approve'))) alertMsg(`🖨️ Слипчето не е испечатено (${d.station}, маса ${d.table}). Допрете за повторно.`, { kind: 'bad', sticky: true, vibrate: true, onClick: () => printFailures() });
  });
  on('session', (d) => {
    scheduleRefresh();
    if (d.transferredTo === state.me.id) alertMsg(`Ви е префрлена маса од ${d.by}`, { vibrate: true });
  });
  on('void', (d) => { scheduleRefresh(); if (state.view === 'kds') alertMsg(`Сторно: ${d.name} (${d.reason})`, { kind: 'bad' }); });
  on('floor', () => scheduleRefresh());
  on('payment', () => scheduleRefresh());
  on('presence', () => { if (state.view === 'floor') scheduleRefresh(1000); });
  on('ocr', () => { if (state.view === 'stock') render(); });
  on('reservation', () => { if (state.view === 'reservations') render(); scheduleRefresh(); });
  on('alert', (d) => alertMsg(`🔔 ${d.title}`, { kind: d.severity === 'bad' ? 'bad' : 'info', sticky: d.severity === 'bad', onClick: () => (location.hash = 'reports') }));
  on('delivery', (d) => { if (can('delivery')) alertMsg(`🛵 Нова ${d.channel} нарачка`, { vibrate: true, onClick: () => (location.hash = 'delivery') }); if (state.view === 'delivery') render(); });
  on('waste', () => { if (can('approve')) alertMsg('Отпис чека одобрение', { onClick: () => (location.hash = 'stock') }); });
  on('schedule', (d) => alertMsg(`📅 ${d.title}`, { sticky: true, onClick: () => (location.hash = 'me') }));
  on('swap', () => alertMsg('Барање за замена на смена', { onClick: () => (location.hash = can('shifts') ? 'shifts' : 'me') }));
  on('call', (d) => { if (d.type === 'paid' && can('order') && myTable(d)) alertMsg(`💳 Маса ${d.table} плати онлајн ${den(d.amount)}`, { kind: 'ok', vibrate: true }); });
  on('menu', async () => { await loadBoot(); if (['menu', 'order'].includes(state.view)) rerenderKeepScroll(); });
}

// ---------- offline order queue (KEL-03) ----------
const queue = () => { try { return JSON.parse(localStorage.getItem('orderQueue') || '[]'); } catch { return []; } };
const setQueue = (q) => { try { localStorage.setItem('orderQueue', JSON.stringify(q)); } catch {} };
let flushing = false;
async function flushQueue() {
  if (flushing) return;
  flushing = true;
  try {
    for (const o of queue()) {
      try {
        await api('/api/orders', o);
        setQueue(queue().filter((x) => x.uuid !== o.uuid));
        alertMsg(`Нарачката за маса ${o.tableLabel} е испратена.`, { kind: 'ok' });
      } catch (e) {
        if (e.offline) break;
        setQueue(queue().filter((x) => x.uuid !== o.uuid)); // rejected by server: tell the waiter, don't retry forever
        alertMsg(`Нарачката за маса ${o.tableLabel} е одбиена: ${errMsg(e)}`, { kind: 'bad', sticky: true });
      }
    }
  } finally { flushing = false; if (state.me) render(); }
}
setInterval(() => { if (queue().length) flushQueue(); }, 5000);
window.addEventListener('online', flushQueue);

// ---------- tables (waiter grid) ----------
function tableCard(t, pos = '', rs = '') {
  const s = t.session;
  const badge = s?.billRequested ? '<span class="badge">🧾</span>' : s?.waiterCalled ? '<span class="badge">🙋</span>' : s?.printFailed ? '<span class="badge">🖨️</span>' : s?.ready ? `<span class="badge ok">${s.ready}</span>` : '';
  const mine = s?.waiterId === state.me.id;
  return `<button class="t ${t.status} ${t.shape} ${mine ? 'mine' : ''} ${state.tableId === t.id ? 'sel' : ''}" data-table="${t.id}" style="${pos}">
    ${badge}<div class="l">${esc(t.label)}</div>
    ${t.camera ? `<div class="s" title="Камера" style="${t.camera.people && !s ? 'color:var(--bad);font-weight:700' : ''}">📷 ${t.camera.people ? `👥${t.camera.people}` : 'празна'}</div>` : ''}
    ${s ? `<div class="a">${den(s.total)}</div><div class="s">${esc(s.waiter || '—')} · ${ago(s.openedAt)}</div>` : t.reservation ? `<div class="s">🔖 ${clock(t.reservation.startsAt)} · ${esc(t.reservation.event || t.reservation.name)}</div>` : `<div class="s">${t.seats} места</div>`}
    ${rs}</button>`;
}
const LEG = { free: 'free', occupied: 'occ', waiting: 'wait', bill: 'bill', reserved: 'res' };
const legend = () => `<div class="legend">${Object.entries(TSTATUS).map(([k, v]) => `<span><i style="background:var(--${LEG[k]});border-color:var(--${LEG[k]}-b)"></i>${v}</span>`).join('')}</div>`;

function viewTables(main) {
  const floor = state.boot.floor;
  const zones = [...new Set(floor.map((t) => t.zone))];
  const mineOnly = localStorage.getItem('mineOnly') === '1';
  const list = mineOnly ? floor.filter((t) => !t.session || t.session.waiterId === state.me.id || !t.session.waiterId) : floor;
  main.innerHTML = `<div class="row wrap" style="margin-bottom:6px"><label class="row small"><input type="checkbox" id="mine" style="width:auto" ${mineOnly ? 'checked' : ''}> Само мои и слободни</label>
    <span class="grow"></span>${can('approve') ? '<button class="btn s" id="pf">🖨️ Непечатени</button>' : ''}</div>${legend()}
    ${zones.map((z) => `<div class="zone"><h3>${esc(z)}</h3><div class="tgrid">${list.filter((t) => t.zone === z).map((t) => tableCard(t)).join('')}</div></div>`).join('')}`;
  $('#mine').onchange = (e) => { localStorage.setItem('mineOnly', e.target.checked ? '1' : '0'); render(); };
  $('#pf')?.addEventListener('click', printFailures);
  main.onclick = (e) => { const b = e.target.closest('[data-table]'); if (b) openTable(Number(b.dataset.table)); };
}

// ---------- table detail (shared by grid + plan) ----------
async function openTable(tableId) {
  state.tableId = tableId;
  const t = state.boot.floor.find((x) => x.id === tableId);
  if (!t) return;
  if (state.view === 'floor' && !isMobile()) { renderSide(); return; }
  const body = modal('<div class="muted">…</div>');
  await fillTableDetail(body, t);
}
async function renderSide() {
  const side = $('.side');
  if (!side) return;
  const t = state.boot.floor.find((x) => x.id === state.tableId);
  if (!t) { side.innerHTML = '<div class="muted">Изберете маса од планот.</div>'; return; }
  await fillTableDetail(side, t);
}
async function fillTableDetail(el, t) {
  const s = t.session;
  if (!s) {
    el.innerHTML = `<h2>Маса ${esc(t.label)}</h2><div class="muted">${TSTATUS[t.status]} · ${t.seats} места · ${esc(t.zone)}</div>
      ${t.reservation ? `<div class="alertbox" style="border-color:var(--res-b);background:var(--res)">🔖 Резервирана: <b>${esc(t.reservation.event || t.reservation.name)}</b> · ${t.reservation.guests} гости · ${clock(t.reservation.startsAt)}</div>` : ''}
      ${can('order') ? `<label class="f">Број на гости</label><div class="row wrap">${[1, 2, 3, 4, 5, 6, 8].map((n) => `<button class="btn" data-guests="${n}">${n}</button>`).join('')}</div>
      <div class="acts" style="margin-top:14px"><button class="btn p" data-act="open">Отвори маса</button><button class="btn" data-act="orderNew">+ Нарачка</button></div>` : ''}`;
    el.onclick = async (e) => {
      const g = e.target.closest('[data-guests]')?.dataset.guests;
      const act = e.target.closest('[data-act]')?.dataset.act;
      try {
        if (g || act === 'open') { await api(`/api/tables/${t.id}/open`, { guests: Number(g) || null }); await refreshFloor(); reopen(t.id); }
        if (act === 'orderNew') { closeModal(); startComposer(t.id); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
    return;
  }
  const d = await api(`/api/sessions/${s.id}`);
  const lines = d.orders.flatMap((o) => o.lines.map((l) => ({ ...l, order: o })));
  const readyIds = lines.filter((l) => l.status === 'ready').map((l) => l.id);
  const others = state.boot.floor.filter((x) => x.id !== t.id);
  el.innerHTML = `<div class="row"><h2 class="grow">Маса ${esc(t.label)}</h2><span class="chip">${TSTATUS[t.status]}</span></div>
    <div class="muted small">Келнер: <b>${esc(d.waiter || '—')}</b> · отворена ${clock(d.openedAt)} (${ago(d.openedAt)})${d.guests ? ` · ${d.guests} гости` : ''}</div>
    ${d.billRequested ? `<div class="alertbox">🧾 Гостите бараат сметка (${clock(d.billRequested)}) <button class="btn s" data-ack="bill">Видено</button></div>` : ''}
    ${d.waiterCalled ? `<div class="alertbox">🙋 Повикан келнер (${clock(d.waiterCalled)}) <button class="btn s" data-ack="waiter">Видено</button></div>` : ''}
    ${d.printFailures.length ? `<div class="alertbox">🖨️ ${d.printFailures.length} слипче/иња не се испечатени. <button class="btn s" data-act="pf">Реши</button></div>` : ''}
    <div class="lines">${d.orders.map((o) => `<div class="ohead">#${o.number} · ${clock(o.createdAt)} · ${o.source === 'guest' ? '📱 QR' : esc(o.waiter || '')}${o.note ? ` · „${esc(o.note)}“` : ''}</div>
      ${o.lines.map((l) => `<div class="ln ${l.status}"><div class="grow"><b>${l.qty}×</b> ${esc(l.name)}
        ${l.mods.length || l.note ? `<div class="x">${esc([...l.mods.map((m) => m.name), l.note].filter(Boolean).join(' · '))}</div>` : ''}
        ${l.status === 'void' ? `<div class="x">Сторно: ${esc(l.voidReason || '')}</div>` : ''}</div>
        <span class="r">${den(l.qty * l.unitPrice)}</span><span class="st ${l.status}">${STATUS[l.status]}</span>
        ${l.status !== 'void' && can('order') ? `<button class="btn s d" data-void="${l.id}" title="Сторно">✕</button>` : ''}</div>`).join('')}`).join('') || '<div class="muted" style="margin:12px 0">Нема нарачки.</div>'}</div>
    <div class="tot"><span>Вкупно</span><span>${den(d.total)}</span></div>
    ${can('order') ? `<div class="acts">
      <button class="btn p" data-act="order">+ Нарачка</button>
      ${readyIds.length ? `<button class="btn" data-act="served">Послужено (${readyIds.length})</button>` : ''}
      <button class="btn" data-act="bill">Сметка</button>
      <button class="btn" data-act="close">Наплати / подели сметка</button>
    </div>
    <details style="margin-top:10px"><summary class="muted small">Премести · спои · префрли келнер</summary><div class="acts" style="margin-top:8px">
      <select id="moveTo" style="width:auto"><option value="">Премести на…</option>${others.filter((x) => !x.session).map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select>
      <select id="mergeTo" style="width:auto"><option value="">Спои со…</option>${others.filter((x) => x.session).map((x) => `<option value="${x.session.id}">${esc(x.label)}</option>`).join('')}</select>
      <select id="transferTo" style="width:auto"><option value="">Префрли на…</option>${state.boot.staff.filter((u) => ['waiter', 'manager', 'owner'].includes(u.role) && u.id !== d.waiterId).map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select>
    </div></details>` : ''}`;
  el.onclick = async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    const ack = e.target.closest('[data-ack]')?.dataset.ack;
    const vd = e.target.closest('[data-void]')?.dataset.void;
    try {
      if (ack) { await api(`/api/sessions/${s.id}/ack`, { what: ack }); await refreshFloor(); return reopen(t.id); }
      if (vd) return voidDialog(Number(vd), t.id);
      if (act === 'order') { closeModal(); return startComposer(t.id); }
      if (act === 'served') { await api('/api/lines/status', { lineIds: readyIds, status: 'served' }); await refreshFloor(); return reopen(t.id); }
      if (act === 'pf') return printFailures();
      if (act === 'bill') return billDialog(d);
      if (act === 'close') return O1.payDialog(d.id, async () => { state.tableId = null; await refreshFloor(); render(); });
    } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  };
  el.onchange = async (e) => {
    const v = Number(e.target.value);
    if (!v) return;
    try {
      if (e.target.id === 'moveTo') { await api(`/api/sessions/${s.id}/move`, { tableId: v }); await refreshFloor(); return reopen(v); }
      if (e.target.id === 'mergeTo') {
        if (!confirm('Да се спојат сметките? Оваа маса ќе се ослободи.')) { e.target.value = ''; return; }
        await api(`/api/sessions/${s.id}/merge`, { intoSessionId: v }); await refreshFloor();
        return reopen(state.boot.floor.find((x) => x.session?.id === v)?.id);
      }
      if (e.target.id === 'transferTo') { await api(`/api/sessions/${s.id}/transfer`, { waiterId: v }); await refreshFloor(); return reopen(t.id); }
    } catch (err) { e.target.value = ''; alertMsg(errMsg(err), { kind: 'bad' }); }
  };
}
async function refreshFloor() { state.boot.floor = await api('/api/floor'); }
function reopen(tableId) {
  if (!tableId) { closeModal(); return render(); }
  if (state.view === 'floor' && !isMobile()) { render(); state.tableId = tableId; return renderSide(); }
  render();
  openTable(tableId);
}

function billDialog(d) {
  const lines = d.orders.flatMap((o) => o.lines).filter((l) => l.status !== 'void');
  const merged = new Map();
  for (const l of lines) { const k = `${l.name}|${l.unitPrice}|${l.rule || ''}|${l.mods.map((m) => m.name).join()}`; const m = merged.get(k) || { ...l, qty: 0 }; m.qty += l.qty; merged.set(k, m); }
  modal(`<h2>Сметка · маса ${esc(d.table)}</h2><div class="muted small">Информативна сметка. Фискалната сметка се издава при наплата (Фаза 2: фискален уред).</div>
    <table class="list" style="margin-top:10px">${[...merged.values()].map((l) => `<tr><td>${l.qty}×</td><td>${esc(l.name)}${l.mods.length ? `<div class="small muted">${esc(l.mods.map((m) => m.name).join(', '))}</div>` : ''}${l.rule ? `<div class="small muted">${esc(l.rule)} (${den(l.listPrice)} → ${den(l.unitPrice)})</div>` : ''}</td><td class="r">${den(l.unitPrice)}</td><td class="r"><b>${den(l.qty * l.unitPrice)}</b></td></tr>`).join('')}</table>
    <div class="tot"><span>Вкупно</span><span>${den(d.total)}</span></div>
    <div class="acts"><button class="btn" onclick="window.print()">Печати</button><button class="btn" data-mclose>Затвори</button></div>`);
}

function closeDialog(d, t) {
  const pending = d.orders.flatMap((o) => o.lines).filter((l) => ['new', 'accepted', 'preparing'].includes(l.status)).length;
  modal(`<h2>Наплата · маса ${esc(d.table)}</h2><div class="tot"><span>За наплата</span><span>${den(d.total)}</span></div>
    ${pending ? `<div class="alertbox">⚠️ ${pending} ставки уште се подготвуваат.</div>` : ''}
    <div class="muted small">Затворањето се запишува (кој, кога, износ, начин). Фискалната сметка ќе се издава автоматски кога ќе се поврзе фискалниот уред.</div>
    <div class="acts" style="margin-top:14px"><button class="btn p" data-pay="cash">💵 Готовина</button><button class="btn p" data-pay="card">💳 Картичка</button>
    ${d.total === 0 ? '<button class="btn" data-pay="none">Без наплата</button>' : ''}<button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
    const pay = e.target.closest('[data-pay]')?.dataset.pay;
    if (!pay) return;
    try { await api(`/api/sessions/${d.id}/close`, { payment: pay }); closeModal(); state.tableId = null; await refreshFloor(); render(); alertMsg(`Маса ${t.label} затворена · ${den(d.total)}`, { kind: 'ok' }); }
    catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  });
}

function voidDialog(lineId, tableId) {
  const reasons = ['Грешка при внес', 'Гостинот се откажа', 'Нема на залиха', 'Вратено од гостин', 'Предолго чекање'];
  const draw = (needPin, err = '') => modal(`<h2>Сторно</h2><label class="f">Причина (задолжително)</label>
    <div class="checks">${reasons.map((r) => `<label><input type="radio" name="rs" value="${esc(r)}"> ${esc(r)}</label>`).join('')}</div>
    <input id="rsText" placeholder="или напишете причина" style="margin-top:8px">
    ${needPin ? `<label class="f">PIN на менаџер (одобрение)</label><input id="apin" type="password" inputmode="numeric" maxlength="8">` : ''}
    <div style="color:var(--bad);min-height:20px;margin-top:6px">${esc(err)}</div>
    <div class="acts"><button class="btn d" id="doVoid">Сторнирај</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
    if (e.target.id !== 'doVoid') return;
    const reason = $('#rsText').value.trim() || document.querySelector('input[name=rs]:checked')?.value || '';
    try {
      await api(`/api/lines/${lineId}/void`, { reason, approverPin: $('#apin')?.value });
      closeModal(); await refreshFloor(); reopen(tableId);
    } catch (err) {
      if (err.message === 'approval_required') return draw(true, needPin ? ERR.approval_required : '');
      draw(needPin, errMsg(err));
    }
  });
  draw(false);
}

async function printFailures() {
  const jobs = await api('/api/print/failed');
  modal(`<h2>Непечатени слипчиња</h2>${jobs.length ? jobs.map((j) => `<div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)">
    <div class="grow"><b>Маса ${esc(j.table_label)}</b> · #${j.number} · ${esc(j.station)}<div class="small muted">${esc(j.error)} · обиди: ${j.attempts}</div></div>
    <button class="btn s" data-retry="${j.id}">Повторно</button><button class="btn s" data-browser="${j.id}">Од прелистувач</button></div>`).join('') : '<div class="muted">Сè е испечатено ✓</div>'}
    <div class="acts" style="margin-top:12px"><button class="btn" data-mclose>Затвори</button></div>`, async (e) => {
    const r = e.target.closest('[data-retry]')?.dataset.retry;
    const b = e.target.closest('[data-browser]')?.dataset.browser;
    try {
      if (r) { const x = await api(`/api/print/${r}/retry`); alertMsg(x.status === 'printed' ? 'Испечатено ✓' : `Пак не успеа: ${x.error}`, { kind: x.status === 'printed' ? 'ok' : 'bad' }); printFailures(); scheduleRefresh(); }
      if (b) { const x = await api(`/api/print/${b}/browser`, {}); browserPrint(x.text); printFailures(); scheduleRefresh(); }
    } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  });
}
function browserPrint(text) {
  const w = window.open('', '_blank', 'width=380,height=600');
  if (!w) return alertMsg('Дозволете pop-up прозорци за печатење.', { kind: 'bad' });
  w.document.write(`<pre style="font:14px/1.3 monospace;white-space:pre-wrap;width:72mm">${esc(text)}</pre><script>print();setTimeout(()=>close(),500)<\/script>`);
  w.document.close();
}

// ---------- order composer (KEL-01) ----------
async function startComposer(tableId) {
  const zone = state.boot.floor.find((t) => t.id === tableId)?.zone || '';
  let prices = {};
  try { prices = await api(`/api/prices/now?zone=${encodeURIComponent(zone)}`); } catch {}
  state.composer = { tableId, lines: [], note: '', cat: null, q: '', uuid: crypto.randomUUID(), prices };
  location.hash = 'order';
}
function viewComposer(main) {
  const c = state.composer;
  if (!c) { location.hash = 'tables'; return; }
  const t = state.boot.floor.find((x) => x.id === c.tableId);
  const { categories, items } = state.boot.menu;
  const active = items.filter((i) => i.active);
  c.cat ??= categories[0]?.id;
  const shown = c.q ? active.filter((i) => nm(i.name).toLowerCase().includes(c.q.toLowerCase()) || (i.name.en || '').toLowerCase().includes(c.q.toLowerCase())) : active.filter((i) => i.categoryId === c.cat);
  const qtyOf = (id) => c.lines.filter((l) => l.itemId === id).reduce((s, l) => s + l.qty, 0);
  const item = (id) => items.find((i) => i.id === id);
  const priceOf = (i) => c.prices?.[i.id]?.price ?? i.price;
  const unit = (l) => priceOf(item(l.itemId)) + l.mods.reduce((s, m) => s + (item(l.itemId).modifiers.find((x) => x.id === m)?.price || 0), 0);
  const total = c.lines.reduce((s, l) => s + unit(l) * l.qty, 0);
  main.innerHTML = `<div class="row" style="margin-bottom:8px"><button class="btn" id="back">←</button><h2 style="margin:0" class="grow">Маса ${esc(t?.label)}</h2>
    <input id="q" placeholder="Барај…" value="${esc(c.q)}" style="max-width:200px"></div>
    <div class="composer"><div>
      <div class="cats">${categories.filter((k) => k.active).map((k) => `<button data-cat="${k.id}" class="${!c.q && c.cat === k.id ? 'on' : ''}">${esc(nm(k.name))}</button>`).join('')}</div>
      <div class="igrid">${shown.map((i) => `<button class="ib" data-item="${i.id}" ${i.available ? '' : 'disabled'}>${qtyOf(i.id) ? `<span class="q">${qtyOf(i.id)}</span>` : ''}
        <div>${esc(nm(i.name))}</div><div class="p">${!i.available ? 'Потрошено' : priceOf(i) < i.price ? `<s>${i.price}</s> <span style="color:var(--ok)">${den(priceOf(i))}</span>` : den(i.price)}</div></button>`).join('')}</div>
    </div>
    <div class="cart"><b>Нарачка</b>${c.lines.length ? c.lines.map((l, i) => `<div class="cl"><button class="qb" data-dec="${i}">−</button><b>${l.qty}</b><button class="qb" data-inc="${i}">+</button>
      <div class="grow">${esc(nm(item(l.itemId).name))}${l.mods.length || l.note ? `<div class="small muted">${esc([...l.mods.map((m) => nm(item(l.itemId).modifiers.find((x) => x.id === m)?.name)), l.note].filter(Boolean).join(' · '))}</div>` : ''}</div>
      <span class="small">${den(unit(l) * l.qty)}</span></div>`).join('') : '<div class="muted small" style="margin:8px 0">Допрете артикл. Долго допирање = модификатори и забелешка.</div>'}
      <input id="onote" placeholder="Забелешка за целата нарачка" value="${esc(c.note)}" style="margin-top:8px">
      <div class="tot" style="font-size:17px"><span>Вкупно</span><span>${den(total)}</span></div>
      <button class="btn p" id="send" style="width:100%;padding:12px" ${c.lines.length ? '' : 'disabled'}>Испрати ${state.online ? '' : '(без интернет: ќе се испрати подоцна)'}</button></div></div>`;
  $('#back').onclick = () => { state.composer = null; history.back(); };
  $('#q').oninput = (e) => { c.q = e.target.value; const pos = e.target.selectionStart; render(); const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos); };
  $('#onote').oninput = (e) => (c.note = e.target.value);
  let pressTimer, longPressed = false;
  main.onpointerdown = (e) => {
    const b = e.target.closest('[data-item]');
    if (!b) return;
    longPressed = false;
    pressTimer = setTimeout(() => { longPressed = true; itemOptions(Number(b.dataset.item)); }, 450);
  };
  main.onpointerup = main.onpointerleave = () => clearTimeout(pressTimer);
  main.oncontextmenu = (e) => { if (e.target.closest('[data-item]')) e.preventDefault(); };
  main.onclick = async (e) => {
    const cat = e.target.closest('[data-cat]')?.dataset.cat;
    if (cat) { c.cat = Number(cat); c.q = ''; return render(); }
    const it = e.target.closest('[data-item]')?.dataset.item;
    if (it && !longPressed) {
      const i = item(Number(it));
      if (i.modifiers.length && isMobile() === false && e.shiftKey) return itemOptions(i.id);
      const same = c.lines.find((l) => l.itemId === i.id && !l.mods.length && !l.note);
      if (same) same.qty++; else c.lines.push({ itemId: i.id, qty: 1, mods: [], note: '' });
      return render();
    }
    const inc = e.target.closest('[data-inc]')?.dataset.inc, dec = e.target.closest('[data-dec]')?.dataset.dec;
    if (inc != null) { c.lines[inc].qty++; return render(); }
    if (dec != null) { c.lines[dec].qty--; if (!c.lines[dec].qty) c.lines.splice(dec, 1); return render(); }
    if (e.target.id === 'send') sendOrder();
  };
  function itemOptions(id) {
    const i = item(id);
    const sel = new Set();
    modal(`<h2>${esc(nm(i.name))}</h2>${i.modifiers.map((m) => `<label class="row" style="padding:8px 0;border-bottom:1px solid var(--line)"><input type="checkbox" value="${esc(m.id)}" style="width:auto"> ${esc(nm(m.name))}${m.price ? ` <span class="muted">+${m.price}</span>` : ''}</label>`).join('')}
      <label class="f">Забелешка</label><input id="lnote" maxlength="140"><div class="row" style="margin-top:12px"><label class="f" style="margin:0">Количина</label><input id="lqty" type="number" min="1" max="50" value="1" style="width:80px"></div>
      <div class="acts" style="margin-top:12px"><button class="btn p" id="addl">Додај</button><button class="btn" data-mclose>Откажи</button></div>`, (e) => {
      if (e.target.type === 'checkbox') e.target.checked ? sel.add(e.target.value) : sel.delete(e.target.value);
      if (e.target.id === 'addl') { c.lines.push({ itemId: id, qty: Math.max(1, Number($('#lqty').value) || 1), mods: [...sel], note: $('#lnote').value.trim() }); closeModal(); render(); }
    });
  }
  async function sendOrder() {
    const payload = { uuid: c.uuid, tableId: c.tableId, lines: c.lines.map(({ itemId, qty, mods, note }) => ({ itemId, qty, mods, note })), note: c.note };
    $('#send').disabled = true;
    try {
      const r = await api('/api/orders', payload);
      alertMsg(`Нарачка #${r.number} испратена · маса ${t.label}`, { kind: 'ok' });
    } catch (e) {
      if (!e.offline) { $('#send').disabled = false; return alertMsg(errMsg(e), { kind: 'bad', sticky: e.message === 'item_unavailable' }); }
      setQueue([...queue(), { ...payload, tableLabel: t.label }]);
      alertMsg('Нема интернет: нарачката е зачувана и ќе се испрати автоматски.', { kind: 'bad', sticky: true });
    }
    state.composer = null;
    await refreshFloor().catch(() => {});
    location.hash = 'tables';
  }
}

// ---------- floor plan (SAL-01..05) ----------
function viewFloor(main) {
  const floor = state.boot.floor;
  const zones = [...new Set(floor.map((t) => t.zone))];
  if (!zones.includes(state.zone)) state.zone = zones[0];
  const inZone = floor.filter((t) => t.zone === state.zone);
  const W = Math.max(700, ...inZone.map((t) => t.x + t.w + 40)), H = Math.max(420, ...inZone.map((t) => t.y + t.h + 40));
  main.innerHTML = `<div class="row wrap" style="margin-bottom:8px"><div class="cats">${zones.map((z) => `<button data-zone="${esc(z)}" class="${z === state.zone ? 'on' : ''}">${esc(z)}</button>`).join('')}</div>
    <span class="grow"></span>
    ${can('floor.edit') ? (state.editPlan ? `<button class="btn" id="addT">+ Маса</button><button class="btn p" id="saveP">Зачувај план</button><button class="btn" id="cancelP">Откажи</button>` : '<button class="btn" id="editP">✎ Уреди план</button>') : ''}</div>
    ${legend()}
    <div class="floorwrap"><div class="plan ${state.editPlan ? 'edit' : ''}" id="plan"><div style="position:relative;width:${W}px;height:${H}px">${inZone.map((t) => tableCard(t, `left:${t.x}px;top:${t.y}px;width:${t.w}px;height:${t.h}px`, state.editPlan ? '<span class="rs" data-rs></span>' : '')).join('')}</div></div>
    <div class="side" ${isMobile() ? 'hidden' : ''}><div class="muted">Изберете маса од планот.</div></div></div>`;
  main.onclick = async (e) => {
    const z = e.target.closest('[data-zone]')?.dataset.zone;
    if (z) { state.zone = z; return render(); }
    if (e.target.id === 'editP') { state.editPlan = true; return render(); }
    if (e.target.id === 'cancelP') { state.editPlan = false; await refreshFloor(); return render(); }
    if (e.target.id === 'saveP') {
      await api('/api/tables/layout', { tables: floor.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })) });
      state.editPlan = false; await refreshFloor(); render(); return alertMsg('Планот е зачуван', { kind: 'ok' });
    }
    if (e.target.id === 'addT') return tableEditDialog(null);
    const tb = e.target.closest('[data-table]');
    if (tb && !state.editPlan) openTable(Number(tb.dataset.table));
    if (tb && state.editPlan && e.detail === 2) tableEditDialog(floor.find((t) => t.id === Number(tb.dataset.table)));
  };
  if (state.tableId && !isMobile()) renderSide();
  if (!state.editPlan) return;
  // drag + resize, snapped to the 20px grid
  let drag = null;
  $('#plan').onpointerdown = (e) => {
    const tb = e.target.closest('[data-table]');
    if (!tb) return;
    const t = floor.find((x) => x.id === Number(tb.dataset.table));
    drag = { t, el: tb, resize: !!e.target.closest('[data-rs]'), sx: e.clientX, sy: e.clientY, ox: t.x, oy: t.y, ow: t.w, oh: t.h };
    tb.setPointerCapture(e.pointerId);
  };
  $('#plan').onpointermove = (e) => {
    if (!drag) return;
    const snap = (v) => Math.round(v / 10) * 10;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (drag.resize) { drag.t.w = Math.max(50, snap(drag.ow + dx)); drag.t.h = Math.max(50, snap(drag.oh + dy)); }
    else { drag.t.x = Math.max(0, snap(drag.ox + dx)); drag.t.y = Math.max(0, snap(drag.oy + dy)); }
    Object.assign(drag.el.style, { left: `${drag.t.x}px`, top: `${drag.t.y}px`, width: `${drag.t.w}px`, height: `${drag.t.h}px` });
  };
  $('#plan').onpointerup = () => (drag = null);
  alertMsg('Влечете маси; аголот = големина; двоен клик = уреди.');
}
function tableEditDialog(t) {
  const zones = [...new Set(state.boot.floor.map((x) => x.zone))];
  modal(`<h2>${t ? `Маса ${esc(t.label)}` : 'Нова маса'}</h2>
    <div class="grid2"><div><label class="f">Ознака</label><input id="tl" value="${esc(t?.label || '')}"></div><div><label class="f">Места</label><input id="ts" type="number" value="${t?.seats || 4}"></div></div>
    <label class="f">Зона</label><input id="tz" list="zl" value="${esc(t?.zone || state.zone || 'Сала')}"><datalist id="zl">${zones.map((z) => `<option value="${esc(z)}">`).join('')}</datalist>
    <label class="f">Облик</label><select id="tsh"><option value="rect">Правоаголна</option><option value="round" ${t?.shape === 'round' ? 'selected' : ''}>Тркалезна</option></select>
    <div class="acts" style="margin-top:14px"><button class="btn p" id="tsave">Зачувај</button>${t ? '<button class="btn d" id="tdel">Избриши</button>' : ''}<button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
    try {
      const body = { label: $('#tl').value, seats: Number($('#ts').value), zone: $('#tz').value, shape: $('#tsh').value };
      if (e.target.id === 'tsave') { t ? await api(`/api/tables/${t.id}`, body, 'PUT') : await api('/api/tables', { ...body, x: 20, y: 20 }); }
      else if (e.target.id === 'tdel') { if (!confirm('Да се избрише масата?')) return; await api(`/api/tables/${t.id}`, {}, 'DELETE'); }
      else return;
      closeModal(); await refreshFloor(); state.zone = body.zone; render();
    } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  });
}

// ---------- KDS (module 4) ----------
let kdsTimer;
function viewKds(main) {
  const stations = state.boot.stations;
  if (!state.kdsStation) { try { state.kdsStation = Number(localStorage.getItem('kdsStation')) || 0; } catch {} }
  if (!state.kdsStation && state.me.role === 'bar') state.kdsStation = stations.find((s) => s.code === 'bar')?.id || 0;
  if (!state.kdsStation && state.me.role === 'kitchen') state.kdsStation = stations.find((s) => s.code === 'kitchen')?.id || 0;
  main.innerHTML = `<div class="row wrap noprint" style="margin-bottom:10px"><div class="cats">${[[0, 'Сите'], ...stations.map((s) => [s.id, s.name])].map(([id, n]) => `<button data-st="${id}" class="${state.kdsStation === id ? 'on' : ''}">${esc(n)}</button>`).join('')}</div>
    <span class="grow"></span><span class="muted small">Допри ставка = следен статус · „Готово“ = цела нарачка</span></div><div class="kds" id="kds"></div>`;
  main.onclick = async (e) => {
    const st = e.target.closest('[data-st]')?.dataset.st;
    if (st != null) { state.kdsStation = Number(st); try { localStorage.setItem('kdsStation', st); } catch {} return render(); }
    const li = e.target.closest('[data-line]');
    const bump = e.target.closest('[data-bump]');
    const slip = e.target.closest('[data-slip]');
    const sold = e.target.closest('[data-sold]');
    try {
      if (li) {
        const next = { new: 'preparing', accepted: 'preparing', preparing: 'ready', ready: 'preparing' }[li.dataset.status];
        await api('/api/lines/status', { lineIds: [Number(li.dataset.line)], status: next }); loadKds();
      }
      if (bump) {
        const ids = bump.dataset.bump.split(',').map(Number);
        await api('/api/lines/status', { lineIds: ids, status: bump.dataset.to }); loadKds();
      }
      if (slip) { const [orderId, stationId] = slip.dataset.slip.split(':').map(Number); const s = await api(`/api/orders/${orderId}/slips`); const j = s.find((x) => x.stationId === stationId) || s[0]; if (j) browserPrint(j.text); }
      if (sold) { await api(`/api/items/${sold.dataset.sold}/available`, { available: false }); alertMsg('Означено како потрошено. Се крие од менито.', { kind: 'ok' }); }
    } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  };
  loadKds();
  clearInterval(kdsTimer);
  kdsTimer = setInterval(() => { if (state.view === 'kds') tickKds(); else clearInterval(kdsTimer); }, 1000);
}
let kdsData = [];
async function loadKds() {
  try { kdsData = await api(`/api/kds?station=${state.kdsStation || 0}`); } catch { return; }
  const el = $('#kds');
  if (!el) return;
  const stations = state.boot.stations;
  el.innerHTML = kdsData.length ? kdsData.map((t) => {
    const open = t.lines.filter((l) => l.status !== 'ready');
    const done = !open.length;
    const st = stations.find((s) => s.id === t.stationId);
    const limit = Math.max(st?.late_minutes || 15, ...t.lines.map((l) => l.prepMinutes || 0)) * 60000;
    return `<div class="tk ${done ? 'done' : ''}" data-created="${t.createdAt}" data-limit="${limit}" data-done="${done ? 1 : 0}">
      <div class="h"><span>Маса ${esc(t.table)} <span class="small">#${t.number}</span></span><span class="tm">${mmss(Date.now() - t.createdAt)}</span></div>
      <div class="small muted" style="padding:4px 10px">${t.source === 'guest' ? '📱 QR' : esc(t.waiter || '')} · ${esc(st?.name || '')} · ${clock(t.createdAt)}</div>
      ${t.lines.map((l) => `<button class="li ${l.status}" data-line="${l.id}" data-status="${l.status}"><b>${l.qty}×</b><span class="grow">${esc(l.name)}
        ${l.mods.length ? `<div class="x">${esc(l.mods.join(' · '))}</div>` : ''}${l.note ? `<div class="x">! ${esc(l.note)}</div>` : ''}</span><span class="st ${l.status}">${STATUS[l.status]}</span></button>`).join('')}
      ${t.note ? `<div class="x" style="padding:6px 10px;color:var(--warn);font-weight:600">„${esc(t.note)}“</div>` : ''}
      <div class="f">${done ? `<button class="btn s" data-bump="${t.lines.map((l) => l.id)}" data-to="preparing">↩ Врати</button>`
        : `<button class="btn p grow" data-bump="${open.map((l) => l.id)}" data-to="ready">✓ Готово</button>`}
        <button class="btn s" data-slip="${t.orderId}:${t.stationId}" title="Печати од прелистувач">🖨️</button></div></div>`;
  }).join('') : '<div class="muted" style="padding:40px;text-align:center">Нема активни нарачки 🎉</div>';
  tickKds();
}
function tickKds() {
  for (const el of document.querySelectorAll('.tk')) {
    const age = Date.now() - Number(el.dataset.created), limit = Number(el.dataset.limit);
    $('.tm', el).textContent = mmss(age);
    const done = el.dataset.done === '1';
    el.classList.toggle('late', !done && age > limit);
    el.classList.toggle('warn', !done && age > limit * 0.75 && age <= limit);
  }
}

// ---------- menu editor (SAL-04, JAZ) ----------
function viewMenu(main) {
  const { categories, items } = state.boot.menu;
  const full = can('menu');
  const sel = new Set();
  main.innerHTML = `<div class="row wrap" style="margin-bottom:10px"><h2 style="margin:0" class="grow">Мени</h2>
    ${full ? '<button class="btn" id="newCat">+ Категорија</button><button class="btn p" id="newItem">+ Артикл</button>' : ''}
    ${can('menu.price') ? '<button class="btn" id="bulk" disabled>Масовна промена на цена</button>' : ''}
    <a class="btn" href="/" target="_blank">Веб страна ↗</a></div>
    ${categories.map((c) => `<h3 style="margin:18px 0 6px" class="row">${esc(nm(c.name))} ${c.active ? '' : '<span class="chip">скриена</span>'}${full ? `<button class="btn s" data-cat="${c.id}">✎</button>` : ''}</h3>
    <table class="list"><tr>${full ? '<th style="width:30px"></th>' : ''}<th>Артикл</th><th>Станица</th><th>Алергени</th><th class="r">Цена</th><th>Достапно</th>${full ? '<th></th>' : ''}</tr>
    ${items.filter((i) => i.categoryId === c.id).map((i) => `<tr style="${i.active ? '' : 'opacity:.5'}">${full ? `<td><input type="checkbox" data-sel="${i.id}" style="width:auto"></td>` : ''}
      <td><b>${esc(nm(i.name))}</b>${['sq', 'en'].filter((l) => !i.name[l]).length ? ` <span class="chip" title="Недостасува превод">⚠ ${['sq', 'en'].filter((l) => !i.name[l]).join(', ').toUpperCase()}</span>` : ''}
        <div class="small muted">${esc(i.name.sq || '')}${i.name.en ? ` · ${esc(i.name.en)}` : ''}</div></td>
      <td class="small">${esc(state.boot.stations.find((s) => s.id === i.stationId)?.name || '')}</td>
      <td class="small">${i.allergens.map((a) => state.boot.allergens[a]?.mk).join(', ') || '—'}</td>
      <td class="r"><b>${den(i.price)}</b></td>
      <td><button class="sw ${i.available ? 'on' : ''}" data-av="${i.id}" title="Достапно / потрошено"></button></td>
      ${full ? `<td class="r"><button class="btn s" data-hist="${i.id}" title="Историја на цени">₪</button> <button class="btn s" data-edit="${i.id}">Уреди</button></td>` : ''}</tr>`).join('')}</table>`).join('')}`;
  main.onchange = (e) => {
    const id = e.target.dataset.sel;
    if (id) { e.target.checked ? sel.add(Number(id)) : sel.delete(Number(id)); if ($('#bulk')) { $('#bulk').disabled = !sel.size; $('#bulk').textContent = `Масовна промена на цена${sel.size ? ` (${sel.size})` : ''}`; } }
  };
  main.onclick = async (e) => {
    const av = e.target.closest('[data-av]');
    try {
      if (av) { const it = items.find((i) => i.id === Number(av.dataset.av)); await api(`/api/items/${it.id}/available`, { available: !it.available }); it.available = !it.available; av.classList.toggle('on', it.available); return; }
      const ed = e.target.closest('[data-edit]')?.dataset.edit;
      if (ed) return itemDialog(items.find((i) => i.id === Number(ed)));
      if (e.target.id === 'newItem') return itemDialog(null);
      const cat = e.target.closest('[data-cat]')?.dataset.cat;
      if (cat) return categoryDialog(categories.find((c) => c.id === Number(cat)));
      if (e.target.id === 'newCat') return categoryDialog(null);
      const h = e.target.closest('[data-hist]')?.dataset.hist;
      if (h) {
        const rows = await api(`/api/items/${h}/history`);
        return modal(`<h2>Историја на цени</h2><table class="list">${rows.map((r) => `<tr><td>${new Date(r.ts).toLocaleString('mk-MK', { hourCycle: 'h23' })}</td><td>${r.old_price == null ? '—' : den(r.old_price)} → <b>${den(r.new_price)}</b></td><td>${esc(r.user_name || '')}</td></tr>`).join('')}</table><div class="acts" style="margin-top:12px"><button class="btn" data-mclose>Затвори</button></div>`);
      }
      if (e.target.id === 'bulk') return bulkDialog([...sel]);
    } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  };
}
function categoryDialog(c) {
  modal(`<h2>${c ? 'Категорија' : 'Нова категорија'}</h2><div class="grid3">${['mk', 'sq', 'en'].map((l) => `<div><label class="f">Име (${l.toUpperCase()})</label><input id="cn_${l}" value="${esc(c?.name?.[l] || '')}"></div>`).join('')}</div>
    <div class="grid2"><div><label class="f">Редослед</label><input id="cs" type="number" value="${c?.sort ?? 99}"></div><div><label class="f">Видлива</label><select id="ca"><option value="1">Да</option><option value="0" ${c && !c.active ? 'selected' : ''}>Не</option></select></div></div>
    <div class="acts" style="margin-top:14px"><button class="btn p" id="csave">Зачувај</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
    if (e.target.id !== 'csave') return;
    const body = { name: { mk: $('#cn_mk').value, sq: $('#cn_sq').value, en: $('#cn_en').value }, sort: Number($('#cs').value), active: $('#ca').value === '1' };
    try { c ? await api(`/api/categories/${c.id}`, body, 'PUT') : await api('/api/categories', body); closeModal(); await loadBoot(); render(); }
    catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  });
}
function itemDialog(it) {
  const b = state.boot;
  let mods = structuredClone(it?.modifiers || []);
  let image = it?.image || null;
  const drawMods = () => {
    $('#mods').innerHTML = mods.map((m, i) => `<div class="row" style="margin-bottom:6px"><input data-mn="${i}" placeholder="MK" value="${esc(m.name.mk || '')}"><input data-ms="${i}" placeholder="SQ" value="${esc(m.name.sq || '')}">
      <input data-me="${i}" placeholder="EN" value="${esc(m.name.en || '')}"><input data-mp="${i}" type="number" placeholder="+ден" value="${m.price || 0}" style="width:80px"><button class="btn s d" data-mdel="${i}">✕</button></div>`).join('');
  };
  modal(`<h2>${it ? 'Уреди артикл' : 'Нов артикл'}</h2>
    <div class="grid3">${['mk', 'sq', 'en'].map((l) => `<div><label class="f">Име (${l.toUpperCase()})${l === 'mk' ? ' *' : ''}</label><input id="n_${l}" value="${esc(it?.name?.[l] || '')}"></div>`).join('')}</div>
    <div class="grid3">${['mk', 'sq', 'en'].map((l) => `<div><label class="f">Опис (${l.toUpperCase()})</label><textarea id="d_${l}" rows="2">${esc(it?.descr?.[l] || '')}</textarea></div>`).join('')}</div>
    <div class="grid3"><div><label class="f">Категорија</label><select id="cat">${b.menu.categories.map((c) => `<option value="${c.id}" ${it?.categoryId === c.id ? 'selected' : ''}>${esc(nm(c.name))}</option>`).join('')}</select></div>
      <div><label class="f">Станица (каде оди)</label><select id="st">${b.stations.map((s) => `<option value="${s.id}" ${it?.stationId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
      <div><label class="f">ДДВ</label><select id="vat">${[18, 10, 5, 0].map((v) => `<option ${(it?.vat ?? 10) === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
    <div class="grid3"><div><label class="f">Цена (ден.)${can('menu.price') ? '' : ' 🔒'}</label><input id="pr" type="number" min="0" value="${it?.price ?? ''}" ${can('menu.price') ? '' : 'disabled'}></div>
      <div><label class="f">Време на подготовка (мин)</label><input id="pm" type="number" value="${it?.prepMinutes ?? ''}"></div>
      <div><label class="f">Редослед</label><input id="so" type="number" value="${it?.sort ?? 0}"></div></div>
    <label class="f">Алергени (14 од ЕУ)</label><div class="checks">${Object.entries(b.allergens).map(([k, a]) => `<label><input type="checkbox" data-al="${k}" ${it?.allergens.includes(k) ? 'checked' : ''}> ${a.icon} ${esc(a.mk)}</label>`).join('')}</div>
    <label class="f">Исхрана</label><div class="checks">${Object.entries(b.diets).map(([k, a]) => `<label><input type="checkbox" data-di="${k}" ${it?.diets.includes(k) ? 'checked' : ''}> ${a.icon} ${esc(a.mk)}</label>`).join('')}</div>
    <label class="f">Модификатори (без лук, дополнително сирење…)</label><div id="mods"></div><button class="btn s" id="addMod">+ Модификатор</button>
    <label class="f">Слика</label><div class="row"><img id="img" src="${esc(image || '')}" style="width:64px;height:64px;object-fit:cover;border-radius:8px;${image ? '' : 'display:none'}"><input type="file" id="file" accept="image/*">${image ? '<button class="btn s d" id="rmImg">Отстрани</button>' : ''}</div>
    <label class="row small" style="margin-top:10px"><input type="checkbox" id="act" style="width:auto" ${it?.active === false ? '' : 'checked'}> Активен (се прикажува во менито)</label>
    <div class="acts" style="margin-top:14px"><button class="btn p" id="isave">Зачувај</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
    const md = e.target.closest('[data-mdel]')?.dataset.mdel;
    if (md != null) { mods.splice(Number(md), 1); return drawMods(); }
    if (e.target.id === 'addMod') { mods.push({ name: {}, price: 0 }); return drawMods(); }
    if (e.target.id === 'rmImg') { image = null; $('#img').style.display = 'none'; return; }
    if (e.target.id !== 'isave') return;
    const body = {
      name: { mk: $('#n_mk').value, sq: $('#n_sq').value, en: $('#n_en').value }, descr: { mk: $('#d_mk').value, sq: $('#d_sq').value, en: $('#d_en').value },
      categoryId: Number($('#cat').value), stationId: Number($('#st').value), vat: Number($('#vat').value), price: Number($('#pr').value),
      prepMinutes: Number($('#pm').value) || null, sort: Number($('#so').value) || 0, active: $('#act').checked, image,
      allergens: [...document.querySelectorAll('[data-al]:checked')].map((x) => x.dataset.al), diets: [...document.querySelectorAll('[data-di]:checked')].map((x) => x.dataset.di),
      modifiers: mods,
    };
    if (!body.name.mk) return alertMsg('Внесете име на македонски.', { kind: 'bad' });
    try { it ? await api(`/api/items/${it.id}`, body, 'PUT') : await api('/api/items', body); closeModal(); await loadBoot(); render(); alertMsg('Зачувано ✓', { kind: 'ok' }); }
    catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  });
  drawMods();
  $('#mods').oninput = (e) => {
    const d = e.target.dataset;
    for (const [k, l] of [['mn', 'mk'], ['ms', 'sq'], ['me', 'en']]) if (d[k] != null) mods[d[k]].name[l] = e.target.value;
    if (d.mp != null) mods[d.mp].price = Number(e.target.value) || 0;
  };
  $('#file').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    const dataUrl = await shrinkImage(f, 900);
    try { image = (await api('/api/upload', { dataUrl })).url; $('#img').src = image; $('#img').style.display = ''; } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  };
}
// resize in the browser so menus stay fast on mobile data (WEB-03)
function shrinkImage(file, max) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/webp', 0.82).startsWith('data:image/webp') ? c.toDataURL('image/webp', 0.82) : c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}
function bulkDialog(ids) {
  const items = state.boot.menu.items.filter((i) => ids.includes(i.id));
  const preview = () => {
    const pct = Number($('#bp').value) || 0, add = Number($('#ba').value) || 0, round = Number($('#br').value) || 10;
    $('#bprev').innerHTML = items.map((i) => { const np = Math.max(0, Math.round((i.price * (1 + pct / 100) + add) / round) * round); return `<tr><td>${esc(nm(i.name))}</td><td class="r">${den(i.price)}</td><td class="r"><b>${den(np)}</b></td></tr>`; }).join('');
  };
  modal(`<h2>Масовна промена (${ids.length})</h2><div class="grid3"><div><label class="f">Процент %</label><input id="bp" type="number" value="10"></div><div><label class="f">Или износ (ден.)</label><input id="ba" type="number" value="0"></div>
    <div><label class="f">Заокружи на</label><select id="br"><option>10</option><option>5</option><option>1</option></select></div></div>
    <table class="list" style="margin-top:10px"><tbody id="bprev"></tbody></table>
    <div class="acts" style="margin-top:12px"><button class="btn p" id="bgo">Примени</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
    if (e.target.id !== 'bgo') return;
    try { const r = await api('/api/items/bulk-price', { ids, percent: Number($('#bp').value) || 0, amount: Number($('#ba').value) || 0, roundTo: Number($('#br').value) }); closeModal(); await loadBoot(); render(); alertMsg(`Сменети ${r.changes.length} цени`, { kind: 'ok' }); }
    catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  });
  $('#mbody').oninput = preview; $('#mbody').onchange = preview; preview();
}

// ---------- staff ----------
async function viewStaff(main) {
  const users = await api('/api/users');
  const roles = state.me.role === 'owner' ? Object.keys(ROLE) : ['waiter', 'bar', 'kitchen', 'storekeeper', 'worker'];
  main.innerHTML = `<div class="row" style="margin-bottom:10px"><h2 style="margin:0" class="grow">Персонал</h2><button class="btn p" id="nu">+ Вработен</button></div>
    <table class="list"><tr><th>Име</th><th>Телефон</th><th>Улога</th><th>2FA</th><th>Статус</th><th></th></tr>
    ${users.map((u) => `<tr style="${u.active ? '' : 'opacity:.5'}"><td><b>${esc(u.name)}</b></td><td>${esc(u.phone)}</td><td>${ROLE[u.role]}</td><td>${u.has2fa ? '✓' : ['owner', 'manager'].includes(u.role) ? '<span style="color:var(--bad)">✕</span>' : '—'}</td>
      <td>${u.active ? 'Активен' : 'Неактивен'}</td><td class="r">${roles.includes(u.role) && u.id !== state.me.id ? `<button class="btn s" data-u="${u.id}">Уреди</button>` : ''}</td></tr>`).join('')}</table>
    <p class="muted small">Секој вработен се најавува со свој телефон и PIN. Сменетиот PIN или деактивирањето веднаш ги одјавува неговите уреди.</p>`;
  const dialog = (u) => modal(`<h2>${u ? esc(u.name) : 'Нов вработен'}</h2>
    <label class="f">Име</label><input id="un" value="${esc(u?.name || '')}">
    ${u ? '' : '<label class="f">Телефон</label><input id="up" inputmode="tel">'}
    <label class="f">Улога</label><select id="ur">${roles.map((r) => `<option value="${r}" ${u?.role === r ? 'selected' : ''}>${ROLE[r]}</option>`).join('')}</select>
    <label class="f">${u ? 'Нов PIN (празно = без промена)' : 'PIN (4–8 цифри)'}</label><input id="upin" inputmode="numeric" maxlength="8">
    ${u ? `<label class="row small" style="margin-top:10px"><input type="checkbox" id="ua" style="width:auto" ${u.active ? 'checked' : ''}> Активен</label>${u.has2fa ? '<label class="row small"><input type="checkbox" id="u2" style="width:auto"> Ресетирај 2FA</label>' : ''}` : ''}
    <div class="acts" style="margin-top:14px"><button class="btn p" id="usave">Зачувај</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
    if (e.target.id !== 'usave') return;
    try {
      if (u) await api(`/api/users/${u.id}`, { name: $('#un').value, role: $('#ur').value, pin: $('#upin').value || undefined, active: $('#ua').checked, reset2fa: $('#u2')?.checked }, 'PUT');
      else await api('/api/users', { name: $('#un').value, phone: $('#up').value, role: $('#ur').value, pin: $('#upin').value });
      closeModal(); render();
    } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  });
  main.onclick = (e) => {
    if (e.target.id === 'nu') return dialog(null);
    const id = e.target.closest('[data-u]')?.dataset.u;
    if (id) dialog(users.find((u) => u.id === Number(id)));
  };
}

// ---------- settings: venue, printers, QR codes ----------
async function viewSettings(main) {
  const v = state.boot.venue;
  const sts = state.boot.stations;
  main.innerHTML = `${can('venue') ? `<h2>Објект и веб страна</h2><div class="card">
      <div class="grid2"><div><label class="f">Име</label><input id="vn" value="${esc(v.name)}"></div><div><label class="f">Телефон</label><input id="vp" value="${esc(v.info.phone || '')}"></div></div>
      <div class="grid2"><div><label class="f">Адреса</label><input id="va" value="${esc(v.info.address || '')}"></div><div><label class="f">Е-пошта</label><input id="ve" value="${esc(v.info.email || '')}"></div></div>
      <div class="grid3"><div><label class="f">Instagram</label><input id="vi" value="${esc(v.info.instagram || '')}"></div><div><label class="f">Ширина (lat)</label><input id="vlat" value="${v.info.lat ?? ''}"></div><div><label class="f">Должина (lng)</label><input id="vlng" value="${v.info.lng ?? ''}"></div></div>
      <label class="f">Работно време (по ред: ден | време)</label><textarea id="vh" rows="3">${esc((v.info.hours || []).map((h) => h.join(' | ')).join('\n'))}</textarea>
      <div class="grid3">${['mk', 'sq', 'en'].map((l) => `<div><label class="f">За нас (${l.toUpperCase()})</label><textarea id="vab_${l}" rows="3">${esc(v.info.about?.[l] || '')}</textarea></div>`).join('')}</div>
      <div class="acts" style="margin-top:10px"><button class="btn p" id="vsave">Зачувај</button><a class="btn" href="/" target="_blank">Види веб страна ↗</a></div></div>
    <h2 style="margin-top:22px">Станици и принтери</h2><div class="card"><table class="list"><tr><th>Станица</th><th>IP на принтер</th><th>Порта</th><th>Доцнење (мин)</th><th></th></tr>
      ${sts.map((s) => `<tr><td><input data-sn="${s.id}" value="${esc(s.name)}"></td><td><input data-sh="${s.id}" value="${esc(s.printer_host || '')}" placeholder="пр. 192.168.1.50 (празно = само екран)"></td>
        <td><input data-sp="${s.id}" type="number" value="${s.printer_port}" style="width:90px"></td><td><input data-sl="${s.id}" type="number" value="${s.late_minutes}" style="width:80px"></td>
        <td class="r"><button class="btn s" data-ss="${s.id}">Зачувај</button> <button class="btn s" data-stest="${s.id}">Тест</button></td></tr>`).join('')}</table>
      <div class="row" style="margin-top:8px"><input id="nsn" placeholder="Нова станица (пр. Салати)" style="max-width:240px"><button class="btn s" id="nss">+ Додај</button></div>
      <p class="muted small">Мрежен термален принтер (ESC/POS, порта 9100). Ако нема принтер, нарачката се гледа само на екранот за кујна. Ако принтерот не одговори, келнерот добива аларм и копче за повторно печатење.</p></div>` : ''}
    ${can('qr') ? `<h2 style="margin-top:22px" class="noprint">QR кодови по маса</h2><div class="noprint muted small" style="margin-bottom:8px">Секој код е потпишан и важи само за својата маса. Гостин може да нарача само кога келнерот ќе ја отвори масата. „Нов код“ ги поништува старите отпечатени кодови.</div>
      <div class="acts noprint" style="margin-bottom:10px"><button class="btn p" onclick="window.print()">Печати ги сите</button></div><div class="qrs" id="qrs"><div class="muted">…</div></div>` : ''}`;
  main.onclick = async (e) => {
    try {
      if (e.target.id === 'vsave') {
        await api('/api/venue', {
          name: $('#vn').value, phone: $('#vp').value, address: $('#va').value, email: $('#ve').value, instagram: $('#vi').value, lat: $('#vlat').value, lng: $('#vlng').value,
          hours: $('#vh').value.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0]), about: { mk: $('#vab_mk').value, sq: $('#vab_sq').value, en: $('#vab_en').value },
        }, 'PUT');
        await loadBoot(); alertMsg('Зачувано ✓', { kind: 'ok' });
      }
      const ss = e.target.closest('[data-ss]')?.dataset.ss;
      if (ss) { await api(`/api/stations/${ss}`, { name: $(`[data-sn="${ss}"]`).value, printerHost: $(`[data-sh="${ss}"]`).value, printerPort: Number($(`[data-sp="${ss}"]`).value), lateMinutes: Number($(`[data-sl="${ss}"]`).value) }, 'PUT'); await loadBoot(); alertMsg('Зачувано ✓', { kind: 'ok' }); }
      const st = e.target.closest('[data-stest]')?.dataset.stest;
      if (st) { const r = await api(`/api/stations/${st}/test`, {}); alertMsg(r.ok ? 'Принтерот работи ✓' : `Грешка: ${r.error}`, { kind: r.ok ? 'ok' : 'bad' }); }
      if (e.target.id === 'nss') { const n = $('#nsn').value.trim(); if (!n) return; await api('/api/stations', { name: n, code: n.normalize('NFKD').replace(/[^\w]/g, '').toLowerCase() || `st${Date.now() % 10000}` }); await loadBoot(); render(); }
      const qr = e.target.closest('[data-qreset]')?.dataset.qreset;
      if (qr && confirm('Стариот QR код за оваа маса ќе престане да работи. Продолжи?')) { await api(`/api/tables/${qr}/qr-reset`, {}); loadQrs(); }
    } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  };
  if (can('qr')) loadQrs();
  if (can('venue')) { main.insertAdjacentHTML('beforeend', '<div id="sx" class="noprint"></div>'); O2.settingsExtra($('#sx')); }
}
let qrLib;
async function loadQrs() {
  const list = await api('/api/qr');
  if (!qrLib) await loadQrLibOnly().catch(() => null);
  const el = $('#qrs');
  if (!el) return;
  el.innerHTML = list.map((t) => {
    let svg = '';
    if (qrLib) { const q = qrLib(0, 'M'); q.addData(t.url); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
    return `<div class="q">${svg || '<div style="height:160px;display:grid;place-items:center">QR (нема интернет)</div>'}<div style="font-size:22px;font-weight:800">Маса ${esc(t.label)}</div>
      <div style="font-size:12px">Скенирај за мени и нарачка<br>Skano për menynë · Scan for menu</div>
      <div class="noprint" style="margin-top:6px"><a class="btn s" href="${esc(t.url)}" target="_blank">Отвори</a> <button class="btn s" data-qreset="${t.id}">Нов код</button></div></div>`;
  }).join('');
}

// ---------- today + audit ----------
async function viewToday(main) {
  const d = await api('/api/today');
  main.innerHTML = `<h2>Денес</h2><div class="cards">
    <div class="card"><div class="muted small">Наплатено</div><div class="v">${den(d.closed.total)}</div><div class="small muted">${d.closed.n} сметки · просек ${den(d.avg)}</div></div>
    <div class="card"><div class="muted small">Отворени маси</div><div class="v">${den(d.openTotal)}</div></div>
    <div class="card"><div class="muted small">Готовина / картичка</div><div class="v" style="font-size:18px">${den(d.closed.cash)} / ${den(d.closed.card)}</div></div>
    <div class="card"><div class="muted small">Сторна</div><div class="v" style="color:${d.voids.n ? 'var(--bad)' : 'inherit'}">${d.voids.n}</div><div class="small muted">${den(d.voids.total)}</div></div></div>
    <h3>Најпродавани</h3><table class="list">${d.top.map((t) => `<tr><td>${esc(t.name)}</td><td class="r">${t.qty}×</td><td class="r">${den(t.total)}</td></tr>`).join('') || '<tr><td class="muted">Уште нема продажба.</td></tr>'}</table>
    <p class="muted small">Целосните извештаи (по келнер, смена, канал, маржи) доаѓаат во Фаза 2.</p>`;
}
const ACTION = {
  'line.void': 'Сторно', 'table.open': 'Отворена маса', 'table.close': 'Затворена маса', 'table.move': 'Преместена маса', 'table.merge': 'Споени маси', 'table.transfer': 'Префрлена маса',
  'item.price': 'Промена на цена', 'item.bulk_price': 'Масовна цена', 'item.update': 'Уреден артикл', 'item.create': 'Нов артикл', 'item.sold_out': 'Потрошено', 'item.available': 'Пак достапно',
  login: 'Најава', 'user.create': 'Нов вработен', 'user.update': 'Уреден вработен', 'user.pin_changed': 'Сменет PIN', 'user.2fa_enabled': 'Вклучена 2FA',
  'print.retry': 'Повторно печатење', 'print.browser': 'Печатење од прелистувач', 'table.qr_reset': 'Нов QR код',
};
async function viewAudit(main) {
  const filter = state.auditFilter || '';
  const rows = await api(`/api/audit${filter ? `?action=${encodeURIComponent(filter)}` : ''}`);
  main.innerHTML = `<div class="row wrap" style="margin-bottom:10px"><h2 style="margin:0" class="grow">Дневник на промени</h2>
    <select id="af" style="width:auto"><option value="">Сè</option>${[['line.void', 'Сторна'], ['item.', 'Мени и цени'], ['table.', 'Маси'], ['user', 'Персонал'], ['login', 'Најави'], ['print', 'Печатење']].map(([k, v]) => `<option value="${k}" ${filter === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <table class="list"><tr><th>Време</th><th>Кој</th><th>Што</th><th>Детали</th></tr>${rows.map((r) => `<tr><td class="small">${new Date(r.ts).toLocaleString('mk-MK', { hourCycle: 'h23' })}</td><td>${esc(r.user_name || '—')}</td>
      <td><b>${esc(ACTION[r.action] || r.action)}</b></td><td class="small muted">${esc(auditDetail(r))}</td></tr>`).join('')}</table>
    <p class="muted small">Дневникот не може да се менува ни брише (заштитено во базата).</p>`;
  $('#af').onchange = (e) => { state.auditFilter = e.target.value; render(); };
}
function auditDetail(r) {
  const d = r.detail || {};
  if (r.action === 'line.void') return `${d.qty}× ${d.item} (${den(d.amount)}) · причина: ${d.reason} · одобрил: ${d.approvedBy}`;
  if (r.action === 'item.price') return `${d.name}: ${den(d.oldPrice)} → ${den(d.newPrice)}`;
  if (r.action === 'table.close') return `Маса ${d.table} · ${den(d.total)} · ${d.payment === 'cash' ? 'готовина' : d.payment === 'card' ? 'картичка' : d.payment}`;
  if (r.action === 'item.bulk_price') return `${d.percent ? `${d.percent}%` : ''}${d.amount ? ` ${d.amount} ден.` : ''} · ${d.changes?.length} артикли`;
  if (d.name) return typeof d.name === 'string' ? d.name : nm(d.name);
  return r.detail ? JSON.stringify(r.detail).slice(0, 140) : '';
}

// ---------- me: PIN + two-factor ----------
function viewMe(main) {
  main.innerHTML = `<h2>${esc(state.me.name)} <span class="chip">${ROLE[state.me.role]}</span></h2>
    <div class="card" style="max-width:480px"><h3 style="margin-top:0">Смени PIN</h3><input id="op" type="password" inputmode="numeric" placeholder="Сегашен PIN"><input id="np" type="password" inputmode="numeric" placeholder="Нов PIN (4–8 цифри)" style="margin-top:6px">
      <button class="btn" id="cp" style="margin-top:8px">Смени</button></div>
    ${['owner', 'manager'].includes(state.me.role) ? `<div class="card" style="max-width:480px;margin-top:12px"><h3 style="margin-top:0">Двофакторска најава</h3>
      ${state.me.has2fa ? '<div>✓ Вклучена</div>' : `<div class="muted small">Потребна е апликација како Google Authenticator, Microsoft Authenticator или 1Password.</div><button class="btn p" id="t2" style="margin-top:8px">Вклучи</button><div id="t2box"></div>`}</div>` : ''}
    <div id="mysched"></div>
    <div style="margin-top:16px"><button class="btn d" id="lo">Одјава</button></div>`;
  O2.mySchedule($('#mysched'));
  main.onclick = async (e) => {
    if (e.target.closest('#mysched')) return;
    try {
      if (e.target.id === 'cp') { await api('/api/me/pin', { oldPin: $('#op').value, newPin: $('#np').value }); alertMsg('PIN-от е сменет ✓', { kind: 'ok' }); }
      if (e.target.id === 'lo') { await api('/api/logout', {}); location.hash = ''; location.reload(); }
      if (e.target.id === 't2') {
        const r = await api('/api/me/totp/setup', {});
        let svg = '';
        try { if (!qrLib) await loadQrLibOnly(); const q = qrLib(0, 'M'); q.addData(r.uri); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 2 }); } catch {}
        $('#t2box').innerHTML = `<div style="background:#fff;display:inline-block;padding:6px;margin-top:10px">${svg}</div><div class="small">Или внесете рачно: <code>${esc(r.secret)}</code></div>
          <input id="t2c" inputmode="numeric" maxlength="6" placeholder="6-цифрен код" style="margin-top:8px"><button class="btn p" id="t2ok" style="margin-top:6px">Потврди</button>`;
      }
      if (e.target.id === 't2ok') { await api('/api/me/totp/enable', { code: $('#t2c').value }); state.me = await api('/api/me'); render(); alertMsg('Двофакторската најава е вклучена ✓', { kind: 'ok' }); }
    } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
  };
}
async function loadQrLibOnly() {
  qrLib = await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
    s.onload = () => resolve(window.qrcode); s.onerror = reject; document.head.append(s);
  });
}

const H = { $, api, esc, den, modal, closeModal, alertMsg, state, can, render, errMsg, clock, STATUS, shrinkImage, browserPrint };
const O1 = initOps1(H);
H.sendDialog = O1.sendDialog;
const O2 = initOps2(H);
const O3 = initOps3(H);
H.stockOcr = O3.stockOcr;

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
start();

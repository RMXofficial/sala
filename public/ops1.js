// Staff views for Phase 2: payments/split bill, delivery, reservations, warehouse, waste, normatives, prices, messages.
export function initOps1(h) {
  const { $, api, esc, den, modal, closeModal, alertMsg, state, can, render, errMsg, clock } = h;
  const nm = (o) => o?.mk || o?.en || o?.sq || '';
  const fmtDate = (ts) => new Date(ts).toLocaleDateString('mk-MK', { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtDT = (ts) => new Date(ts).toLocaleString('mk-MK', { hourCycle: 'h23', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const toLocalInput = (ts) => { const d = new Date(ts); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
  const qty = (n, unit) => `${Math.round(n * 1000) / 1000} ${unit === 'pc' ? 'ком' : unit}`;
  const subTabs = (tabs, cur, attr = 'sub') => `<div class="cats" style="margin-bottom:10px">${tabs.map(([k, l]) => `<button data-${attr}="${k}" class="${cur === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const fiscalBox = () => (state.boot.fiscalMode === 'manual'
    ? '<label class="row small" style="margin-top:10px"><input type="checkbox" id="fconf" style="width:auto"> Фискалната сметка е издадена на касата</label>' : '');
  const METHOD = { cash: 'Готовина', card: 'Картичка', online: 'Онлајн', platform: 'Платформа' };

  // ================= payment / split bill (module 8) =================
  async function payDialog(sessionId, onDone) {
    const b = await api(`/api/sessions/${sessionId}/bill`);
    let mode = 'all', parts = 2, done = 0, sel = new Map(), tip = 0; // done = equal parts already paid in this dialog
    const share = () => Math.ceil(b.remaining / Math.max(1, parts - done));
    const draw = (err = '') => {
      const itemsAmount = [...sel.entries()].reduce((a, [id, q]) => a + q * (b.lines.find((l) => l.id === id)?.unitPrice || 0), 0);
      const amount = mode === 'all' ? b.remaining : mode === 'equal' ? share() : mode === 'items' ? itemsAmount : Number($('#amt')?.value) || 0;
      modal(`<h2>Наплата · маса ${esc(b.session.table)}</h2>
        <div class="row"><div class="grow">Вкупно <b>${den(b.total)}</b>${b.paid ? ` · платено ${den(b.paid)}` : ''}</div><div class="tot" style="margin:0">${den(b.remaining)}</div></div>
        ${b.fiscalPending.length ? `<div class="alertbox">🧾 Има плаќање без фискална сметка. Решете го прво подолу.</div>` : ''}
        ${b.remaining > 0 ? `${subTabs([['all', 'Цела сметка'], ['items', 'По ставки'], ['equal', 'Еднакво'], ['amount', 'Износ']], mode, 'mode')}
        ${mode === 'items' ? `<table class="list">${b.lines.filter((l) => l.openQty > 0).map((l) => `<tr><td>${esc(l.name)}${l.rule ? ` <span class="chip">${esc(l.rule)}</span>` : ''}</td><td class="r">${den(l.unitPrice)}</td>
            <td style="width:120px"><div class="row"><button class="btn s" data-q="${l.id}:-1">−</button><b>${sel.get(l.id) || 0}</b>/<span class="muted">${l.openQty}</span><button class="btn s" data-q="${l.id}:1">+</button></div></td></tr>`).join('')}</table>` : ''}
        ${mode === 'equal' ? `<div class="row">Делови: <button class="btn s" data-parts="-1">−</button><b>${parts}</b><button class="btn s" data-parts="1">+</button><span class="muted">→ дел ${done + 1} од ${parts}: ${den(share())}</span></div>` : ''}
        ${mode === 'amount' ? `<label class="f">Износ</label><input id="amt" type="number" min="1" max="${b.remaining}" value="${esc($('#amt')?.value || '')}">` : ''}
        <div class="row wrap" style="margin-top:10px"><span class="muted small">Бакшиш:</span>${[0, 20, 50, 100].map((t) => `<button class="btn s ${tip === t ? 'p' : ''}" data-tip="${t}">${t ? `+${t}` : 'без'}</button>`).join('')}<input id="tipx" type="number" placeholder="друго" style="width:90px" value="${[0, 20, 50, 100].includes(tip) ? '' : tip}"></div>
        <div class="tot" style="font-size:17px"><span>Сега се наплатува</span><span>${den(Math.min(amount, b.remaining))}${tip ? ` + ${tip}` : ''}</span></div>
        ${fiscalBox()}
        <div class="acts"><button class="btn p" data-pay="cash">💵 Готовина</button><button class="btn p" data-pay="card">💳 Картичка</button></div>` : '<div class="muted">Сè е платено.</div>'}
        ${b.payments.length ? `<h3 style="margin:16px 0 6px">Плаќања</h3><table class="list">${b.payments.map((p) => `<tr style="${p.status === 'refunded' ? 'opacity:.5' : ''}"><td>${clock(p.ts)}</td><td>${METHOD[p.method] || p.method}${p.label ? ` · ${esc(p.label)}` : ''}</td>
          <td class="r">${den(p.amount)}${p.tip ? ` <span class="muted">+${p.tip}</span>` : ''}</td>
          <td>${p.fiscalStatus === 'ok' ? `🧾 ${esc(p.fiscalNo)}` : p.status === 'pending' ? 'чека…' : `<button class="btn s d" data-fiscal="${p.id}">Фискална!</button>`}</td>
          <td>${p.status === 'paid' && !p.refundOf && p.amount > 0 ? `<button class="btn s" data-refund="${p.id}">Поврат</button>` : p.status === 'refunded' ? 'вратено' : ''}</td></tr>`).join('')}</table>` : ''}
        <div style="color:var(--bad);min-height:20px;margin-top:6px">${esc(err)}</div>
        <div class="acts">${b.remaining === 0 && b.session.status === 'open' && !b.fiscalPending.length ? '<button class="btn p" data-closeempty>Затвори маса</button>' : ''}<button class="btn" data-mclose>Затвори</button></div>`, onClick);
    };
    const reload = async (err) => { const nb = await api(`/api/sessions/${sessionId}/bill`); Object.assign(b, nb); sel = new Map(); draw(err); };
    async function onClick(e) {
      const t = e.target;
      const m = t.closest('[data-mode]')?.dataset.mode;
      if (m) { mode = m; return draw(); }
      const q = t.closest('[data-q]')?.dataset.q;
      if (q) { const [id, d] = q.split(':').map(Number); const l = b.lines.find((x) => x.id === id); sel.set(id, Math.max(0, Math.min(l.openQty, (sel.get(id) || 0) + d))); if (!sel.get(id)) sel.delete(id); return draw(); }
      const p = t.closest('[data-parts]')?.dataset.parts;
      if (p) { parts = Math.max(done + 1, 2, Math.min(20, parts + Number(p))); return draw(); }
      const tp = t.closest('[data-tip]')?.dataset.tip;
      if (tp != null) { tip = Number(tp); return draw(); }
      try {
        const method = t.closest('[data-pay]')?.dataset.pay;
        if (method) {
          tip = Number($('#tipx')?.value) || tip;
          const body = { method, tip, fiscalConfirmed: $('#fconf')?.checked };
          if (mode === 'items') { if (!sel.size) return draw('Изберете ставки.'); body.lines = [...sel.entries()].map(([lineId, qty]) => ({ lineId, qty })); }
          if (mode === 'equal') body.amount = Math.min(b.remaining, share());
          if (mode === 'amount') body.amount = Number($('#amt').value);
          if (mode !== 'items') body.label = mode === 'equal' ? `${done + 1}/${parts}` : undefined;
          const r = await api(`/api/sessions/${sessionId}/pay`, body);
          tip = 0;
          if (r.fiscal !== 'ok') return reload(r.error === 'fiscal_confirm_required' ? 'Потврдете дека фискалната сметка е издадена на касата.' : `Фискалната сметка не успеа: ${r.error}`);
          if (r.closed) { closeModal(); alertMsg(`Маса ${b.session.table} е наплатена и затворена.`, { kind: 'ok' }); return onDone?.(); }
          if (mode === 'equal') done += 1;
          return reload();
        }
        const f = t.closest('[data-fiscal]')?.dataset.fiscal;
        if (f) { const r = await api(`/api/payments/${f}/fiscal`, { fiscalConfirmed: $('#fconf')?.checked }); if (r.closed) { closeModal(); return onDone?.(); } return reload(r.fiscal === 'ok' ? '' : (r.error === 'fiscal_confirm_required' ? 'Штиклирајте „Фискалната сметка е издадена“.' : r.error)); }
        const rf = t.closest('[data-refund]')?.dataset.refund;
        if (rf) {
          const reason = prompt('Причина за поврат:');
          if (!reason) return;
          const pin = can('refund') ? undefined : prompt('PIN на менаџер:');
          await api(`/api/payments/${rf}/refund`, { reason, approverPin: pin, fiscalConfirmed: $('#fconf')?.checked });
          return reload();
        }
        if (t.closest('[data-closeempty]')) { await api(`/api/sessions/${sessionId}/close-empty`, {}); closeModal(); return onDone?.(); }
      } catch (err) { draw(errMsg(err)); }
    }
    draw();
  }

  // ================= delivery (module 7) =================
  async function viewDelivery(main) {
    const d = await api('/api/delivery');
    main.innerHTML = `<div class="row" style="margin-bottom:10px"><h2 style="margin:0" class="grow">Достава</h2><button class="btn p" id="newDel">+ Рачна нарачка</button></div>
      ${d.open.length ? `<div class="kds">${d.open.map((s) => `<div class="tk ${s.ready ? '' : 'warn'}"><div class="h"><span>${esc(s.table)} #${esc(s.externalRef)}</span><span>${den(s.total)}</span></div>
        ${s.orders.flatMap((o) => o.lines).filter((l) => l.status !== 'void').map((l) => `<div class="li"><b>${l.qty}×</b><span class="grow">${esc(l.name)}</span><span class="st ${l.status}">${h.STATUS[l.status]}</span></div>`).join('')}
        <div class="small muted" style="padding:6px 10px">${esc(s.orders[0]?.note || '')} · ${clock(s.openedAt)}</div>
        <div class="f"><button class="btn ${s.ready ? 'p' : ''} grow" data-handover="${s.id}">${s.ready ? '✓ Предадено на доставувач' : `Се подготвува (${s.pending})… предади`}</button></div></div>`).join('')}</div>`
        : '<div class="muted" style="padding:30px;text-align:center">Нема отворени достави.</div>'}
      <p class="muted small">Нарачките од Wolt/Glovo доаѓаат автоматски преку врската (вебхук) кога е поставена во Поставки → Канали; дотогаш внесете ги рачно. Одат во кујна, магацин и извештаи како и сите други.</p>`;
    main.onclick = async (e) => {
      const ho = e.target.closest('[data-handover]')?.dataset.handover;
      try {
        if (ho) {
          const fconf = state.boot.fiscalMode !== 'manual' || confirm('Дали фискалната сметка е издадена на касата?');
          if (!fconf) return;
          const r = await api(`/api/delivery/${ho}/handover`, { fiscalConfirmed: true });
          alertMsg(r.closed ? 'Предадено ✓' : `Фискална: ${r.error || r.fiscal}`, { kind: r.closed ? 'ok' : 'bad' });
          return render();
        }
        if (e.target.id === 'newDel') manualDelivery(d.channels);
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }
  function manualDelivery(channels) {
    const items = state.boot.menu.items.filter((i) => i.active && i.available);
    const lines = new Map();
    const draw = () => modal(`<h2>Рачна нарачка за достава</h2><div class="grid2"><div><label class="f">Канал</label><select id="dch">${channels.map((c) => `<option value="${esc(c.code)}">${esc(c.name)}</option>`).join('')}</select></div>
      <div><label class="f">Број на нарачка (од платформата)</label><input id="dext" value="${esc($('#dext')?.value || '')}"></div></div>
      <label class="f">Артикли</label><div class="igrid" style="max-height:40vh;overflow:auto">${items.map((i) => `<button class="ib" data-add="${i.id}">${lines.get(i.id) ? `<span class="q">${lines.get(i.id)}</span>` : ''}${esc(nm(i.name))}<div class="p">${den(i.price)}</div></button>`).join('')}</div>
      <label class="f">Забелешка</label><input id="dnote" value="${esc($('#dnote')?.value || '')}">
      <div class="acts" style="margin-top:12px"><button class="btn p" id="dsend" ${lines.size ? '' : 'disabled'}>Испрати во кујна (${[...lines.values()].reduce((a, b) => a + b, 0)})</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
      const add = e.target.closest('[data-add]')?.dataset.add;
      if (add) { const keep = { ch: $('#dch').value }; lines.set(Number(add), (lines.get(Number(add)) || 0) + 1); draw(); $('#dch').value = keep.ch; return; }
      if (e.target.id === 'dsend') {
        try {
          await api('/api/delivery/manual', { channel: $('#dch').value, externalId: $('#dext').value || `M${Date.now() % 100000}`, note: $('#dnote').value, lines: [...lines.entries()].map(([itemId, qty]) => ({ itemId, qty })) });
          closeModal(); render();
        } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
      }
    });
    draw();
  }

  // ================= reservations (module 9) =================
  async function viewReservations(main) {
    const r = await api('/api/reservations');
    const days = new Map();
    for (const x of r.list) { const k = new Date(x.starts_at).toDateString(); days.set(k, [...(days.get(k) || []), x]); }
    const ST = { pending: 'Барање', confirmed: 'Потврдена', seated: 'Седнати', done: 'Завршена', cancelled: 'Откажана', no_show: 'Не дојдоа' };
    main.innerHTML = `<div class="row" style="margin-bottom:10px"><h2 style="margin:0" class="grow">Резервации и настани</h2>${can('reservations') ? '<button class="btn p" id="newRes">+ Резервација</button>' : ''}</div>
      ${[...days.entries()].map(([k, list]) => `<h3 style="margin:16px 0 6px">${fmtDate(list[0].starts_at)}</h3><table class="list">${list.map((x) => `<tr style="${['cancelled', 'no_show', 'done'].includes(x.status) ? 'opacity:.5' : ''}">
        <td style="width:110px"><b>${clock(x.starts_at)}</b>–${clock(x.ends_at)}</td>
        <td><b>${esc(x.event_name || x.name)}</b>${x.event_name ? ` <span class="muted">${esc(x.name)}</span>` : ''}<div class="small muted">${x.guests} гости${x.phone ? ` · ${esc(x.phone)}` : ''}${x.deposit ? ` · депозит ${den(x.deposit)} ${x.deposit_paid ? '✓' : '✕'}` : ''}${x.note ? ` · ${esc(x.note)}` : ''}</div></td>
        <td>${x.tables.map((t) => `<span class="chip">${esc(t.label)}</span>`).join(' ') || '<span class="chip" style="color:var(--bad)">без маса</span>'}</td>
        <td><span class="chip">${ST[x.status]}${x.source === 'web' ? ' · веб' : ''}</span></td>
        <td class="r">${can('reservations') ? `${x.status === 'pending' ? `<button class="btn s p" data-st="${x.id}:confirmed">Потврди</button>` : ''}
          ${['pending', 'confirmed'].includes(x.status) ? `<button class="btn s" data-seat="${x.id}">Седнати</button>` : ''}
          <button class="btn s" data-edit="${x.id}">Уреди</button>` : ''}</td></tr>`).join('')}</table>`).join('') || '<div class="muted" style="padding:30px;text-align:center">Нема резервации во следните 14 дена.</div>'}
      <p class="muted small">Резервираните маси се бојат на планот еден час пред почетокот. Потврдите и потсетниците (24 ч пред) чекаат во „Пораки“ за испраќање преку Viber/SMS.</p>`;
    main.onclick = async (e) => {
      try {
        if (e.target.id === 'newRes') return resDialog(null, r.templates);
        const ed = e.target.closest('[data-edit]')?.dataset.edit;
        if (ed) return resDialog(r.list.find((x) => x.id === Number(ed)), r.templates);
        const st = e.target.closest('[data-st]')?.dataset.st;
        if (st) { const [id, status] = st.split(':'); await api(`/api/reservations/${id}`, { status }, 'PUT'); return render(); }
        const seat = e.target.closest('[data-seat]')?.dataset.seat;
        if (seat) { await api(`/api/reservations/${seat}/seat`, {}); alertMsg('Масите се отворени ✓', { kind: 'ok' }); return render(); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }
  function resDialog(x, templates) {
    const tables = state.boot.floor;
    const sel = new Set(x?.tables.map((t) => t.id) || []);
    const start0 = x?.starts_at || Math.ceil((Date.now() + 3600_000) / 1800_000) * 1800_000;
    const draw = (warn = '') => {
      const v = (id, d) => esc($(id)?.value ?? d);
      modal(`<h2>${x ? 'Резервација' : 'Нова резервација'}</h2>
        <div class="grid2"><div><label class="f">Име *</label><input id="rn" value="${v('#rn', x?.name || '')}"></div><div><label class="f">Телефон *</label><input id="rp" inputmode="tel" value="${v('#rp', x?.phone || '')}"></div></div>
        <div class="grid3"><div><label class="f">Почеток</label><input id="rs" type="datetime-local" value="${v('#rs', toLocalInput(start0))}"></div>
          <div><label class="f">Траење (ч)</label><input id="rd" type="number" step="0.5" value="${v('#rd', x ? (x.ends_at - x.starts_at) / 3600_000 : 2)}"></div><div><label class="f">Гости</label><input id="rg" type="number" value="${v('#rg', x?.guests || 2)}"></div></div>
        <div class="grid3"><div><label class="f">Настан (опц.)</label><input id="re" value="${v('#re', x?.event_name || '')}"></div><div><label class="f">Депозит (ден.)</label><input id="rdep" type="number" value="${v('#rdep', x?.deposit || 0)}"></div>
          <div><label class="f">Е-пошта</label><input id="rm" value="${v('#rm', x?.email || '')}"></div></div>
        <label class="f">Маси (${[...sel].reduce((a, id) => a + (tables.find((t) => t.id === id)?.seats || 0), 0)} места)${templates.length ? ` · шаблон: ${templates.map((t) => `<button class="btn s" data-tpl="${t.id}">${esc(t.name)}</button>`).join(' ')}` : ''}</label>
        <div class="checks">${tables.map((t) => `<label><input type="checkbox" data-t="${t.id}" ${sel.has(t.id) ? 'checked' : ''}> ${esc(t.label)} <span class="muted">(${t.seats})</span></label>`).join('')}</div>
        ${warn ? `<div class="alertbox">${warn}</div>` : ''}
        <label class="f">Забелешка</label><input id="rnote" value="${v('#rnote', x?.note || '')}">
        ${x ? `<label class="f">Статус</label><select id="rst">${['pending', 'confirmed', 'seated', 'done', 'cancelled', 'no_show'].map((s) => `<option ${x.status === s ? 'selected' : ''} value="${s}">${s}</option>`).join('')}</select>
          ${x.deposit ? `<label class="row small"><input type="checkbox" id="rdp" style="width:auto" ${x.deposit_paid ? 'checked' : ''}> Депозитот е платен</label>` : ''}` : ''}
        <div class="acts" style="margin-top:12px"><button class="btn p" id="rsave">Зачувај</button>${warn ? '<button class="btn d" id="rforce">Зачувај и покрај конфликтот</button>' : ''}<button class="btn s" id="rtpl">Зачувај маси како шаблон</button><button class="btn" data-mclose>Откажи</button></div>`, onClick);
    };
    const body = (force) => {
      const start = new Date($('#rs').value).getTime();
      return { name: $('#rn').value, phone: $('#rp').value, email: $('#rm').value, eventName: $('#re').value, guests: Number($('#rg').value), startsAt: start,
        endsAt: start + Number($('#rd').value) * 3600_000, deposit: Number($('#rdep').value), note: $('#rnote').value, tableIds: [...sel], status: $('#rst')?.value, depositPaid: $('#rdp')?.checked, force };
    };
    async function onClick(e) {
      const t = e.target.closest('[data-t]')?.dataset.t;
      if (t) { e.target.checked ? sel.add(Number(t)) : sel.delete(Number(t)); return; }
      const tp = e.target.closest('[data-tpl]')?.dataset.tpl;
      if (tp) { sel.clear(); for (const id of templates.find((z) => z.id === Number(tp)).tableIds) sel.add(id); return draw(); }
      if (e.target.id === 'rtpl') { const n = prompt('Име на шаблонот (пр. Свадба 80 гости):'); if (n) { await api('/api/layout-templates', { name: n, tableIds: [...sel] }); alertMsg('Шаблонот е зачуван', { kind: 'ok' }); } return; }
      if (e.target.id !== 'rsave' && e.target.id !== 'rforce') return;
      try {
        x ? await api(`/api/reservations/${x.id}`, body(e.target.id === 'rforce'), 'PUT') : await api('/api/reservations', body(e.target.id === 'rforce'));
        closeModal(); render();
      } catch (err) {
        if (err.message === 'table_conflict') return draw(`⚠️ Конфликт: ${err.data.conflicts.map((c) => `маса ${esc(c.label)} е резервирана за ${esc(c.event_name || c.name)} (${clock(c.starts_at)}–${clock(c.ends_at)})`).join('; ')}`);
        alertMsg(errMsg(err), { kind: 'bad' });
      }
    }
    draw();
  }

  // ================= warehouse (module 10) + waste (12) + suppliers (14) =================
  let stockSub = 'levels';
  async function viewStock(main) {
    const tabs = [['levels', 'Залиха'], ['receive', 'Прием'], ['ocr', 'Фактури (OCR)'], ['transfer', 'Пренос'], ['count', 'Попис'], ['waste', 'Отпис'], ['consumption', 'Потрошувачка'], ['suppliers', 'Добавувачи']]
      .filter(([k]) => can('stock') || ['count', 'waste'].includes(k));
    if (!tabs.some(([k]) => k === stockSub)) stockSub = tabs[0][0];
    main.innerHTML = `<h2 style="margin:0 0 8px">Магацин</h2>${subTabs(tabs, stockSub)}<div id="sub"></div>`;
    main.onclick = (e) => { const s = e.target.closest('[data-sub]')?.dataset.sub; if (s) { stockSub = s; render(); } };
    const el = $('#sub');
    const st = (can('stock') || can('stock.count')) && stockSub !== 'waste' ? await api('/api/stock') : null;
    ({ levels: stockLevels, receive: stockReceive, ocr: (e2, s2) => h.stockOcr(e2, s2), transfer: stockTransfer, count: stockCount, waste: viewWaste, consumption: stockConsumption, suppliers: stockSuppliers })[stockSub](el, st);
  }
  function stockLevels(el, st) {
    const { locations, levels, alarms } = st;
    el.innerHTML = `${alarms.low.length ? `<div class="alertbox">📉 Под минимум: ${alarms.low.map((i) => `<b>${esc(i.name)}</b> (${qty(i.total, i.unit)})`).join(', ')} · <a href="#" data-goto="suppliers">Предлог-нарачка →</a></div>` : ''}
      ${alarms.expiring.length ? `<div class="alertbox">⏰ Рок истекува: ${alarms.expiring.map((e) => `<b>${esc(e.name)}</b> ${esc(e.expires_on)}`).join(', ')}</div>` : ''}
      <div class="row" style="margin-bottom:8px"><input id="sq" placeholder="Барај…" style="max-width:240px"><span class="grow"></span><button class="btn p" id="newIng">+ Суровина</button></div>
      <table class="list" id="lv"><tr><th>Суровина</th>${locations.map((l) => `<th class="r">${esc(l.name)}</th>`).join('')}<th class="r">Вкупно</th><th class="r">Мин.</th><th class="r">Наб. цена</th><th class="r">Вредност</th><th></th></tr>
      ${levels.map((i) => `<tr data-name="${esc(i.name.toLowerCase())}" style="${i.low ? 'background:color-mix(in srgb,var(--bad) 8%,transparent)' : ''}"><td><b>${esc(i.name)}</b>${i.prepared ? ' <span class="chip">полупроизвод</span>' : ''}<div class="small muted">${esc(i.supplier || '')}</div></td>
        ${locations.map((l) => `<td class="r">${i.byLocation[l.id] ? qty(i.byLocation[l.id], i.unit) : '—'}</td>`).join('')}
        <td class="r"><b>${qty(i.total, i.unit)}</b></td><td class="r">${i.minStock || '—'}</td><td class="r">${i.cost}</td><td class="r">${den(Math.round(i.value))}</td>
        <td class="r"><button class="btn s" data-hist="${i.id}">Историја</button> <button class="btn s" data-ing="${i.id}">Уреди</button>${i.prepared ? ` <button class="btn s" data-produce="${i.id}">Произведи</button>` : ''}</td></tr>`).join('')}</table>
      <p class="muted small">Залихата се намалува сама при продажба според нормативот. Вредност по последна набавна цена (без ДДВ): <b>${den(Math.round(levels.reduce((a, i) => a + i.value, 0)))}</b>.</p>`;
    $('#sq').oninput = (e) => { for (const tr of el.querySelectorAll('tr[data-name]')) tr.hidden = !tr.dataset.name.includes(e.target.value.toLowerCase()); };
    el.onclick = async (e) => {
      if (e.target.closest('[data-goto]')) { e.preventDefault(); stockSub = 'suppliers'; return render(); }
      if (e.target.id === 'newIng') return ingredientDialog(null, st);
      const ing = e.target.closest('[data-ing]')?.dataset.ing;
      if (ing) return ingredientDialog(levels.find((i) => i.id === Number(ing)), st);
      const hi = e.target.closest('[data-hist]')?.dataset.hist;
      if (hi) {
        const hh = await api(`/api/ingredients/${hi}/history`);
        const KIND = { receipt: 'Прием', sale: 'Продажба', void_return: 'Сторно', transfer: 'Пренос', count: 'Попис', waste: 'Отпис', produce: 'Производство', consume: 'Во полупроизвод' };
        return modal(`<h2>${esc(levels.find((i) => i.id === Number(hi)).name)}</h2><h3>Набавни цени</h3><table class="list">${hh.costs.map((c) => `<tr><td>${fmtDT(c.ts)}</td><td>${esc(c.supplier || '')}</td><td class="r">${c.cost}</td></tr>`).join('')}</table>
          <h3>Движења</h3><table class="list">${hh.moves.map((m) => `<tr><td class="small">${fmtDT(m.ts)}</td><td>${KIND[m.kind] || m.kind}</td><td>${esc(m.location)}</td><td class="r" style="color:${m.qty < 0 ? 'var(--bad)' : 'var(--ok)'}">${m.qty > 0 ? '+' : ''}${m.qty}</td><td class="small muted">${esc(m.user_name || '')} ${esc(m.note || '')}</td></tr>`).join('')}</table>
          <div class="acts" style="margin-top:10px"><button class="btn" data-mclose>Затвори</button></div>`);
      }
      const pr = e.target.closest('[data-produce]')?.dataset.produce;
      if (pr) {
        const n = Number(prompt('Колку серии (според рецептот на полупроизводот)?', '1'));
        if (!n) return;
        const loc = locations.find((l) => l.code === 'kitchen')?.id || locations[0].id;
        try { await api('/api/stock/produce', { ingredientId: Number(pr), batches: n, locationId: loc }); render(); } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
      }
    };
  }
  function ingredientDialog(i, st) {
    modal(`<h2>${i ? esc(i.name) : 'Нова суровина'}</h2><div class="grid2"><div><label class="f">Име</label><input id="in" value="${esc(i?.name || '')}"></div>
      <div><label class="f">Единица</label><select id="iu">${[['kg', 'кг'], ['l', 'литар'], ['pc', 'парче']].map(([k, l]) => `<option value="${k}" ${i?.unit === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
      <div class="grid3"><div><label class="f">Пакување (единици)</label><input id="ip" type="number" value="${i?.packSize ?? ''}"></div><div><label class="f">Назив на пакување</label><input id="ipn" value="${esc(i?.packName || '')}" placeholder="гајба, буре…"></div>
        <div><label class="f">Минимална залиха</label><input id="im" type="number" value="${i?.minStock ?? 0}"></div></div>
      <div class="grid3"><div><label class="f">Добавувач</label><select id="is"><option value="">—</option>${st.suppliers.map((s) => `<option value="${s.id}" ${i?.supplierId === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
        <div><label class="f">Наб. цена / единица (без ДДВ)</label><input id="ic" type="number" step="0.01" value="${i?.cost ?? 0}"></div><div><label class="f">ДДВ %</label><select id="iv">${[18, 10, 5].map((v) => `<option ${(i?.vat ?? 18) === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
      <label class="row small" style="margin-top:10px"><input type="checkbox" id="ipr" style="width:auto" ${i?.prepared ? 'checked' : ''}> Полупроизвод (сос, тесто…) со свој норматив · принос по серија: <input id="iy" type="number" style="width:90px" value="${i?.yieldQty ?? ''}"></label>
      <div class="acts" style="margin-top:12px"><button class="btn p" id="isave">Зачувај</button>${i?.prepared ? `<button class="btn" id="irec">Норматив на полупроизводот</button>` : ''}<button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
      if (e.target.id === 'irec') return recipeDialog('ingredient', i.id, i.name);
      if (e.target.id !== 'isave') return;
      const body = { name: $('#in').value, unit: $('#iu').value, packSize: $('#ip').value, packName: $('#ipn').value, minStock: $('#im').value, supplierId: $('#is').value || null, cost: $('#ic').value, vat: Number($('#iv').value), prepared: $('#ipr').checked, yieldQty: $('#iy').value };
      try { i ? await api(`/api/ingredients/${i.id}`, body, 'PUT') : await api('/api/ingredients', body); closeModal(); render(); } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
  }
  function stockReceive(el, st) {
    const lines = [{}];
    const draw = () => {
      el.innerHTML = `<div class="card" style="max-width:900px"><div class="grid3"><div><label class="f">Добавувач</label><select id="rsup"><option value="">—</option>${st.suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
        <div><label class="f">Документ</label><select id="rdt"><option value="invoice">Фактура</option><option value="delivery_note">Отпремница</option></select></div><div><label class="f">Број</label><input id="rno"></div></div>
        <div class="grid3"><div><label class="f">Датум</label><input id="rdd" type="date" value="${new Date().toISOString().slice(0, 10)}"></div><div><label class="f">Локација</label><select id="rloc">${st.locations.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></div></div>
        <table class="list" style="margin-top:10px"><tr><th>Суровина</th><th>Количина</th><th>Цена/ед. без ДДВ</th><th>Рок</th><th class="r">Износ</th><th></th></tr>
        ${lines.map((l, i) => { const ing = st.levels.find((x) => x.id === Number(l.ingredientId)); return `<tr><td><select data-f="ingredientId:${i}"><option value="">—</option>${st.levels.filter((x) => !x.prepared).map((x) => `<option value="${x.id}" ${Number(l.ingredientId) === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></td>
          <td><div class="row"><input data-f="qty:${i}" type="number" step="0.001" value="${l.qty ?? ''}" style="width:90px"><span class="small muted">${ing ? (ing.unit === 'pc' ? 'ком' : ing.unit) : ''}${ing?.packSize ? ` (${ing.packName || 'пак.'} = ${ing.packSize})` : ''}</span></div></td>
          <td><input data-f="unitCost:${i}" type="number" step="0.01" value="${l.unitCost ?? ing?.cost ?? ''}" style="width:100px"></td><td><input data-f="expiresOn:${i}" type="date" value="${l.expiresOn || ''}"></td>
          <td class="r">${den(Math.round((Number(l.qty) || 0) * (Number(l.unitCost ?? ing?.cost) || 0)))}</td><td><button class="btn s d" data-rm="${i}">✕</button></td></tr>`; }).join('')}</table>
        <div class="row" style="margin-top:8px"><button class="btn s" id="addl">+ Ставка</button><span class="grow"></span><b>Вкупно без ДДВ: ${den(Math.round(lines.reduce((a, l) => a + (Number(l.qty) || 0) * (Number(l.unitCost ?? st.levels.find((x) => x.id === Number(l.ingredientId))?.cost) || 0), 0)))}</b></div>
        <div class="acts" style="margin-top:12px"><button class="btn p" id="rsave">Евидентирај прием</button></div>
        <p class="muted small">Новата цена станува „последна набавна цена“ за нормативите. Ако цената скокне повеќе од зададениот процент, сопственикот добива аларм.</p></div>`;
    };
    draw();
    el.oninput = el.onchange = (e) => {
      const f = e.target.dataset.f;
      if (!f) return;
      const [k, i] = f.split(':');
      lines[i][k] = e.target.value;
      if (e.type === 'change') { const keep = ['rsup', 'rdt', 'rno', 'rdd', 'rloc'].map((id) => [id, $(`#${id}`).value]); draw(); for (const [id, v] of keep) $(`#${id}`).value = v; }
    };
    el.onclick = async (e) => {
      const keep = () => ['rsup', 'rdt', 'rno', 'rdd', 'rloc'].map((id) => [id, $(`#${id}`).value]);
      const restore = (k) => { for (const [id, v] of k) $(`#${id}`).value = v; };
      if (e.target.id === 'addl') { const k = keep(); lines.push({}); draw(); restore(k); return; }
      const rm = e.target.closest('[data-rm]')?.dataset.rm;
      if (rm != null) { const k = keep(); lines.splice(Number(rm), 1); if (!lines.length) lines.push({}); draw(); restore(k); return; }
      if (e.target.id !== 'rsave') return;
      const clean = lines.filter((l) => l.ingredientId && Number(l.qty) > 0).map((l) => ({ ingredientId: Number(l.ingredientId), qty: Number(l.qty), unitCost: Number(l.unitCost ?? st.levels.find((x) => x.id === Number(l.ingredientId)).cost), expiresOn: l.expiresOn || null }));
      if (!clean.length) return alertMsg('Додадете ставки.', { kind: 'bad' });
      try {
        await api('/api/stock/receipts', { supplierId: $('#rsup').value || null, docType: $('#rdt').value, docNo: $('#rno').value, docDate: $('#rdd').value, locationId: Number($('#rloc').value), lines: clean });
        alertMsg('Приемот е евидентиран ✓', { kind: 'ok' }); stockSub = 'levels'; render();
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }
  function stockTransfer(el, st) {
    el.innerHTML = `<div class="card" style="max-width:560px"><label class="f">Суровина</label><select id="ti">${st.levels.map((x) => `<option value="${x.id}">${esc(x.name)} (${qty(x.total, x.unit)})</option>`).join('')}</select>
      <div class="grid3"><div><label class="f">Од</label><select id="tf">${st.locations.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></div><div><label class="f">До</label><select id="tt">${st.locations.map((l, i) => `<option value="${l.id}" ${i === 1 ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
      <div><label class="f">Количина</label><input id="tq" type="number" step="0.001"></div></div><div class="acts" style="margin-top:12px"><button class="btn p" id="tgo">Пренеси</button></div></div>`;
    el.onclick = async (e) => {
      if (e.target.id !== 'tgo') return;
      try { await api('/api/stock/transfer', { ingredientId: Number($('#ti').value), fromId: Number($('#tf').value), toId: Number($('#tt').value), qty: Number($('#tq').value) }); alertMsg('Пренесено ✓', { kind: 'ok' }); render(); }
      catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }
  async function stockCount(el, st) {
    const counts = await api('/api/stock/counts');
    const open = counts.find((c) => c.status !== 'approved');
    if (!open) {
      el.innerHTML = `<div class="card" style="max-width:560px"><b>Нов попис</b><div class="row" style="margin-top:8px"><select id="cl">${st.locations.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select><button class="btn p" id="cstart">Започни</button></div>
        <p class="muted small">Се брои на телефон, по полиња. Шанкот и кујната бројат „слепо“ (без да ја гледаат состојбата во системот). Секоја разлика бара причина, а менаџерот го одобрува пописот.</p></div>
        <h3>Претходни пописи</h3><table class="list">${counts.map((c) => `<tr><td>${fmtDT(c.created_at)}</td><td>${esc(c.location)}</td><td>${esc(c.user_name || '')}</td><td>${c.status}</td></tr>`).join('')}</table>`;
      el.onclick = async (e) => { if (e.target.id === 'cstart') { await api('/api/stock/counts', { locationId: Number($('#cl').value) }); render(); } };
      return;
    }
    const c = await api(`/api/stock/counts/${open.id}`);
    const blind = c.lines[0] && c.lines[0].expected === undefined;
    el.innerHTML = `<div class="row" style="margin-bottom:8px"><h3 style="margin:0" class="grow">Попис: ${esc(c.location)} · ${c.status === 'open' ? 'во тек' : 'чека одобрение'}</h3><input id="cq" placeholder="Барај…" style="max-width:200px"></div>
      <table class="list"><tr><th>Суровина</th>${blind ? '' : '<th class="r">Систем</th>'}<th>Изброено</th>${blind ? '' : '<th class="r">Разлика</th><th class="r">Вредност</th>'}<th>Причина</th></tr>
      ${c.lines.map((l) => `<tr data-name="${esc(l.name.toLowerCase())}"><td>${esc(l.name)} <span class="muted small">${l.unit === 'pc' ? 'ком' : l.unit}</span></td>${blind ? '' : `<td class="r">${l.expected}</td>`}
        <td><input type="number" step="0.001" data-cnt="${l.ingredient_id}" value="${l.counted ?? ''}" style="width:110px" ${c.status !== 'open' ? 'disabled' : ''}></td>
        ${blind ? '' : `<td class="r" style="color:${l.diff < 0 ? 'var(--bad)' : 'inherit'}">${l.diff ?? ''}</td><td class="r">${l.value ?? ''}</td>`}
        <td><input data-rsn="${l.ingredient_id}" value="${esc(l.reason || '')}" ${c.status !== 'open' ? 'disabled' : ''} placeholder="ако има разлика"></td></tr>`).join('')}</table>
      <div class="acts" style="margin-top:10px">${c.status === 'open' ? '<button class="btn" id="csave">Зачувај</button><button class="btn p" id="csubmit">Заврши и испрати на одобрување</button>' : ''}
        ${c.status === 'submitted' && can('approve') ? '<button class="btn p" id="capprove">Одобри (корекција на залиха)</button>' : ''}</div>`;
    $('#cq').oninput = (e) => { for (const tr of el.querySelectorAll('tr[data-name]')) tr.hidden = !tr.dataset.name.includes(e.target.value.toLowerCase()); };
    const collect = () => c.lines.map((l) => ({ ingredientId: l.ingredient_id, counted: $(`[data-cnt="${l.ingredient_id}"]`).value, reason: $(`[data-rsn="${l.ingredient_id}"]`).value }));
    el.onclick = async (e) => {
      try {
        if (e.target.id === 'csave') { await api(`/api/stock/counts/${c.id}`, { lines: collect() }, 'PUT'); alertMsg('Зачувано', { kind: 'ok' }); render(); }
        if (e.target.id === 'csubmit') { await api(`/api/stock/counts/${c.id}`, { lines: collect(), submit: true }, 'PUT'); render(); }
        if (e.target.id === 'capprove') { const r = await api(`/api/stock/counts/${c.id}/approve`, {}); alertMsg(`Пописот е одобрен · разлика ${den(Math.round(r.value))}`, { kind: 'ok' }); render(); }
      } catch (err) { alertMsg(err.message === 'reason_required' ? `Внесете причина за: ${err.data.names.join(', ')}` : errMsg(err), { kind: 'bad', sticky: true }); }
    };
  }
  async function viewWaste(el) {
    const canList = can('waste') || can('approve');
    const w = canList ? await api('/api/waste') : { list: [], reasons: { expired: 'Истечен рок', spilled: 'Истурено', broken: 'Скршено', returned: 'Вратено од гостин', tasting: 'Дегустација', staff: 'Персонал', free: 'Бесплатно за гостин', other: 'Друго' } };
    const st = can('stock') || can('stock.count') ? await api('/api/stock') : null;
    const items = state.boot.menu.items.filter((i) => i.active);
    el.innerHTML = `<div class="card" style="max-width:700px"><b>Нов отпис</b>
      <div class="grid3"><div><label class="f">Што</label><select id="wk"><option value="item">Јадење/пијалак од мени</option>${st ? '<option value="ingredient">Суровина</option>' : ''}</select></div>
        <div><label class="f">Артикл</label><select id="wr">${items.map((i) => `<option value="${i.id}">${esc(nm(i.name))}</option>`).join('')}</select></div><div><label class="f">Количина</label><input id="wq" type="number" step="0.001" value="1"></div></div>
      <div class="grid3"><div><label class="f">Причина</label><select id="wrs">${Object.entries(w.reasons).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
        <div><label class="f">Забелешка</label><input id="wn"></div><div><label class="f">Фотографија (за поголем отпис)</label><input id="wph" type="file" accept="image/*" capture="environment"></div></div>
      <div class="acts" style="margin-top:10px"><button class="btn p" id="wgo">Евидентирај</button></div>
      <p class="muted small">Бесплатно служење и отпис над зададената вредност бараат одобрение од менаџер.</p></div>
      ${canList ? `${w.list.some((x) => x.status === 'pending') ? `<h3>Чекаат одобрение</h3><table class="list">${w.list.filter((x) => x.status === 'pending').map((x) => `<tr><td>${fmtDT(x.ts)}</td><td><b>${esc(x.ref_name)}</b> ×${x.qty}</td><td>${w.reasons[x.reason]}${x.note ? ` · ${esc(x.note)}` : ''}</td><td class="r">${den(Math.round(x.value))}</td><td>${esc(x.user_name)}</td>
          <td>${x.photo ? `<a href="${esc(x.photo)}" target="_blank">📷</a>` : ''}</td><td class="r">${can('approve') ? `<button class="btn s p" data-wd="${x.id}:1">Одобри</button> <button class="btn s d" data-wd="${x.id}:0">Одбиј</button>` : ''}</td></tr>`).join('')}</table>` : ''}
        <h3>Последни 30 дена · ${den(Math.round(w.total))}${w.pctOfRevenue != null ? ` · ${w.pctOfRevenue}% од прометот` : ''}</h3>
        <div class="cards">${Object.entries(w.byReason).map(([k, v]) => `<div class="card"><div class="muted small">${w.reasons[k]}</div><div class="v" style="font-size:18px">${den(Math.round(v))}</div></div>`).join('')}</div>
        <table class="list">${w.list.filter((x) => x.status !== 'pending').slice(0, 100).map((x) => `<tr style="${x.status === 'rejected' ? 'opacity:.5' : ''}"><td class="small">${fmtDT(x.ts)}</td><td>${esc(x.ref_name)} ×${x.qty}</td><td>${w.reasons[x.reason]}</td><td class="r">${den(Math.round(x.value))}</td><td>${esc(x.user_name || '')}</td><td class="small muted">${x.status === 'approved' ? `✓ ${esc(x.approver_name || '')}` : 'одбиено'}</td></tr>`).join('')}</table>` : ''}`;
    $('#wk').onchange = (e) => {
      $('#wr').innerHTML = e.target.value === 'item' ? items.map((i) => `<option value="${i.id}">${esc(nm(i.name))}</option>`).join('') : st.levels.map((i) => `<option value="${i.id}">${esc(i.name)} (${i.unit})</option>`).join('');
    };
    el.onclick = async (e) => {
      const wd = e.target.closest('[data-wd]')?.dataset.wd;
      try {
        if (wd) { const [id, ok] = wd.split(':'); await api(`/api/waste/${id}/decide`, { approve: ok === '1' }); return render(); }
        if (e.target.id !== 'wgo') return;
        let photo = null;
        const f = $('#wph').files[0];
        if (f) photo = (await api('/api/upload', { dataUrl: await h.shrinkImage(f, 1000) })).url;
        const kind = $('#wk').value;
        const body = { kind, refId: Number($('#wr').value), qty: Number($('#wq').value), reason: $('#wrs').value, note: $('#wn').value, photo };
        if (kind === 'ingredient') body.locationId = st.locations.find((l) => l.code === (state.me.role === 'kitchen' ? 'kitchen' : 'bar'))?.id || st.locations[0].id;
        const r = await api('/api/waste', body);
        alertMsg(r.status === 'pending' ? `Испратено на одобрение (${den(Math.round(r.value))})` : `Отписот е евидентиран (${den(Math.round(r.value))})`, { kind: 'ok' });
        render();
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }
  async function stockConsumption(el) {
    let days = Number(sessionStorage.getItem('consDays') || 7);
    const rows = await api(`/api/stock/consumption?from=${Date.now() - days * 86400_000}`);
    el.innerHTML = `<div class="row" style="margin-bottom:8px"><span class="muted">Период:</span>${[7, 30, 90].map((d) => `<button class="btn s ${d === days ? 'p' : ''}" data-days="${d}">${d} дена</button>`).join('')}</div>
      <table class="list"><tr><th>Суровина</th><th class="r">Примено</th><th class="r">Очекувано (по норматив)</th><th class="r">Отпис</th><th class="r">Разлика од попис</th><th class="r">Стварно</th><th class="r">Вредност на разлика</th></tr>
      ${rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="r">${r.received || '—'}</td><td class="r">${r.expected}</td><td class="r">${r.waste || '—'}</td>
        <td class="r" style="color:${r.variance < 0 ? 'var(--bad)' : 'inherit'}">${r.variance || '—'}</td><td class="r"><b>${r.actual}</b></td><td class="r">${r.varianceValue ? den(Math.round(r.varianceValue)) : '—'}</td></tr>`).join('')}</table>
      <p class="muted small">Негативна разлика од попис = недостасува повеќе отколку што објаснуваат продажбата и отписот. Тоа е сигнал за проверка (неточен норматив, непријавен отпис или кражба), не доказ.</p>`;
    el.onclick = (e) => { const d = e.target.closest('[data-days]')?.dataset.days; if (d) { sessionStorage.setItem('consDays', d); render(); } };
  }
  async function stockSuppliers(el, st) {
    const sug = await api('/api/supplier-orders');
    el.innerHTML = `${sug.length ? `<h3 style="margin-top:0">Предлог-нарачки</h3>${sug.map((s, i) => `<div class="card" style="margin-bottom:10px"><div class="row"><b class="grow">${esc(s.supplier.name)}</b><span class="muted small">испорака за ${s.supplier.leadDays} ден</span></div>
        ${s.reservedGuests ? `<div class="small" style="color:var(--res-b)">🔖 ${s.reservedGuests} резервирани гости во следните ${s.days} дена${s.lines.some((l) => l.extra > 0) ? ' · количините се зголемени' : ''}</div>` : ''}
        <table class="list" style="margin:8px 0">${s.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r small muted">залиха ${l.stock} · мин ${l.minStock} · дневно ${l.daily}</td><td class="r"><b>${l.packs ? `${l.packs} ${esc(l.packName || 'пак.')}` : qty(l.qty, l.unit)}</b></td></tr>`).join('')}</table>
        <textarea id="msg${i}" rows="${s.lines.length + 4}">${esc(s.message)}</textarea>
        <div class="acts" style="margin-top:6px"><button class="btn p" data-draft="${i}">Подготви за испраќање</button></div></div>`).join('')}` : '<div class="muted card">Нема суровини под минимум. 👍</div>'}
      <p class="muted small">Количина = просечна дневна потрошувачка × (денови до испорака + ${'резерва'}) − залиха, заокружено на пакување. Системот не праќа сам; вие ја прегледувате и праќате.</p>
      <div class="row" style="margin:16px 0 8px"><h3 style="margin:0" class="grow">Добавувачи</h3><button class="btn" id="newSup">+ Добавувач</button></div>
      <table class="list">${st.suppliers.map((s) => `<tr><td><b>${esc(s.name)}</b><div class="small muted">${esc(s.contact || '')}</div></td><td>${esc(s.phone || '')}</td><td>${esc(s.email || '')}</td><td>${s.lead_days} ден</td><td class="r"><button class="btn s" data-sup="${s.id}">Уреди</button></td></tr>`).join('')}</table>`;
    el.onclick = async (e) => {
      const dr = e.target.closest('[data-draft]')?.dataset.draft;
      try {
        if (dr != null) { const m = await api('/api/supplier-orders/draft', { supplierId: sug[dr].supplier.id, message: $(`#msg${dr}`).value }); return sendDialog(m); }
        if (e.target.id === 'newSup') return supplierDialog(null);
        const sp = e.target.closest('[data-sup]')?.dataset.sup;
        if (sp) return supplierDialog(st.suppliers.find((s) => s.id === Number(sp)));
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }
  function supplierDialog(s) {
    modal(`<h2>${s ? esc(s.name) : 'Нов добавувач'}</h2><div class="grid2"><div><label class="f">Име</label><input id="sn" value="${esc(s?.name || '')}"></div><div><label class="f">Контакт лице</label><input id="sc" value="${esc(s?.contact || '')}"></div></div>
      <div class="grid3"><div><label class="f">Телефон (Viber)</label><input id="sp" value="${esc(s?.phone || '')}"></div><div><label class="f">Е-пошта</label><input id="se" value="${esc(s?.email || '')}"></div><div><label class="f">Денови до испорака</label><input id="sl" type="number" value="${s?.lead_days ?? 1}"></div></div>
      <label class="f">Рок за нарачка (се додава во пораката)</label><input id="sco" value="${esc(s?.order_cutoff || '')}" placeholder="утре до 10 часот">
      <div class="acts" style="margin-top:12px"><button class="btn p" id="ssave">Зачувај</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
      if (e.target.id !== 'ssave') return;
      const body = { name: $('#sn').value, contact: $('#sc').value, phone: $('#sp').value, email: $('#se').value, leadDays: $('#sl').value, orderCutoff: $('#sco').value };
      try { s ? await api(`/api/suppliers/${s.id}`, body, 'PUT') : await api('/api/suppliers', body); closeModal(); render(); } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
  }

  // ================= message outbox =================
  function sendDialog(m, onDone) {
    const L = m.links;
    modal(`<h2>Испрати: ${esc(m.to_name || '')}</h2><textarea id="ob" rows="8">${esc(m.body)}</textarea>
      <div class="muted small">${esc(m.to_phone || '')} ${esc(m.to_email || '')}</div>
      <div class="acts" style="margin-top:10px">${L.viber ? `<a class="btn p" data-ch="viber" href="${esc(L.viber)}">Viber</a>` : ''}${L.whatsapp ? `<a class="btn" data-ch="whatsapp" target="_blank" href="${esc(L.whatsapp)}">WhatsApp</a>` : ''}
        ${L.sms ? `<a class="btn" data-ch="sms" href="${esc(L.sms)}">SMS</a>` : ''}${L.email ? `<a class="btn" data-ch="email" href="${esc(L.email)}">Е-пошта</a>` : ''}<button class="btn" id="ocopy">Копирај</button></div>
      <div class="acts" style="margin-top:10px"><button class="btn" id="osent">Означи како испратено</button><button class="btn d" id="ocancel">Не праќај</button><button class="btn" data-mclose>Затвори</button></div>`, async (e) => {
      const ch = e.target.closest('[data-ch]')?.dataset.ch;
      try {
        if (ch) { const body = $('#ob').value; if (body !== m.body) { e.preventDefault(); const u = await api(`/api/outbox/${m.id}`, { body }, 'PUT'); location.href = u.links[ch]; } await api(`/api/outbox/${m.id}`, { status: 'sent', channel: ch, body: $('#ob').value }, 'PUT'); onDone?.(); return; }
        if (e.target.id === 'ocopy') { await navigator.clipboard.writeText($('#ob').value); alertMsg('Копирано', { kind: 'ok' }); }
        if (e.target.id === 'osent') { await api(`/api/outbox/${m.id}`, { status: 'sent', body: $('#ob').value }, 'PUT'); closeModal(); onDone?.(); }
        if (e.target.id === 'ocancel') { await api(`/api/outbox/${m.id}`, { status: 'cancelled' }, 'PUT'); closeModal(); onDone?.(); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
  }
  async function viewMessages(main) {
    const list = await api('/api/outbox');
    const KIND = { reservation_confirm: 'Потврда за резервација', reservation_reminder: 'Потсетник', supplier_order: 'Нарачка до добавувач', schedule: 'Распоред', shift_summary: 'Извештај за смена' };
    main.innerHTML = `<h2>Пораки за испраќање</h2><table class="list">${list.map((m) => `<tr><td class="small">${fmtDT(m.ts)}</td><td><span class="chip">${KIND[m.kind] || m.kind}</span></td><td><b>${esc(m.to_name || '')}</b><div class="small muted">${esc(m.body.slice(0, 90))}…</div></td>
      <td class="r"><button class="btn s p" data-send="${m.id}">Испрати</button></td></tr>`).join('') || '<tr><td class="muted">Нема пораки што чекаат.</td></tr>'}</table>
      <p class="muted small">Системот подготвува пораки (потврди, потсетници, распоред, нарачки), а вие ги праќате со еден допир преку Viber/WhatsApp/SMS од својот телефон. Автоматско праќање преку Viber Business или SMS провајдер може да се додаде (се плаќа по порака).</p>`;
    main.onclick = (e) => { const id = e.target.closest('[data-send]')?.dataset.send; if (id) sendDialog(list.find((m) => m.id === Number(id)), () => render()); };
  }

  // ================= normatives / costing (module 11, owner only) =================
  async function viewCosting(main) {
    const c = await api('/api/costing');
    const cats = state.boot.menu.categories;
    main.innerHTML = `<div class="row" style="margin-bottom:6px"><h2 style="margin:0" class="grow">Нормативи и маржа</h2><span class="muted small">целна маржа ${c.settings.targetMargin}% · аларм под ${c.settings.marginAlert}%</span></div>
      <table class="list"><tr><th>Артикл</th><th class="r">Цена</th><th class="r">Трошок</th><th class="r">Маржа</th><th class="r">Предлог цена</th><th></th></tr>
      ${cats.map((cat) => c.items.filter((i) => i.categoryId === cat.id).map((i) => `<tr style="${i.low ? 'background:color-mix(in srgb,var(--bad) 8%,transparent)' : ''}"><td><b>${esc(nm(i.name))}</b></td><td class="r">${den(i.price)}</td>
        <td class="r">${i.cost == null ? '<span class="chip">нема норматив</span>' : den(Math.round(i.cost))}</td><td class="r"><b style="color:${i.low ? 'var(--bad)' : 'inherit'}">${i.margin == null ? '—' : `${i.margin}%`}</b></td>
        <td class="r">${i.suggested && i.suggested !== i.price ? den(i.suggested) : '—'}</td><td class="r"><button class="btn s" data-rec="${i.id}">Норматив</button></td></tr>`).join('')).join('')}</table>
      ${(() => { const ok = c.items.filter((i) => i.margin != null).sort((a, b) => b.margin - a.margin); return ok.length ? `<div class="grid2" style="margin-top:14px"><div class="card"><b>Најпрофитабилни</b>${ok.slice(0, 5).map((i) => `<div class="row"><span class="grow">${esc(nm(i.name))}</span><b>${i.margin}%</b></div>`).join('')}</div>
        <div class="card"><b>Најслаби</b>${ok.slice(-5).reverse().map((i) => `<div class="row"><span class="grow">${esc(nm(i.name))}</span><b style="color:var(--bad)">${i.margin}%</b></div>`).join('')}</div></div>` : ''; })()}
      <p class="muted small">Трошокот се пресметува од последната набавна цена (без ДДВ) и загубата при обработка. Маржата е на цената без ДДВ. Овој преглед го гледа само сопственикот.</p>`;
    main.onclick = (e) => { const r = e.target.closest('[data-rec]')?.dataset.rec; if (r) recipeDialog('item', Number(r), nm(c.items.find((i) => i.id === Number(r)).name)); };
  }
  async function recipeDialog(type, id, title) {
    const [rec, st] = await Promise.all([api(`/api/recipes/${type}/${id}`), api('/api/stock')]);
    const lines = rec.lines.map((l) => ({ ...l }));
    const item = type === 'item' ? state.boot.menu.items.find((i) => i.id === id) : null;
    const draw = () => {
      const cost = lines.reduce((a, l) => { const ing = st.levels.find((x) => x.id === Number(l.ingredientId)); return a + (ing ? (Number(l.qty) || 0) / (1 - (Number(l.lossPct) || 0) / 100) * ing.cost : 0); }, 0);
      const net = item ? item.price / (1 + item.vat / 100) : 0;
      modal(`<h2>Норматив: ${esc(title)}</h2><table class="list"><tr><th>Суровина</th><th>Нето кол.</th><th>Загуба %</th><th class="r">Трошок</th><th></th></tr>
        ${lines.map((l, i) => { const ing = st.levels.find((x) => x.id === Number(l.ingredientId)); return `<tr><td><select data-f="ingredientId:${i}"><option value="">—</option>${st.levels.filter((x) => x.id !== id || type !== 'ingredient').map((x) => `<option value="${x.id}" ${Number(l.ingredientId) === x.id ? 'selected' : ''}>${esc(x.name)} (${x.unit === 'pc' ? 'ком' : x.unit})</option>`).join('')}</select></td>
          <td><input data-f="qty:${i}" type="number" step="0.001" value="${l.qty ?? ''}" style="width:90px"></td><td><input data-f="lossPct:${i}" type="number" value="${l.lossPct ?? 0}" style="width:70px"></td>
          <td class="r">${ing ? (Math.round((Number(l.qty) || 0) / (1 - (Number(l.lossPct) || 0) / 100) * ing.cost * 100) / 100) : ''}</td><td><button class="btn s d" data-rm="${i}">✕</button></td></tr>`; }).join('')}</table>
        <button class="btn s" id="addr" style="margin-top:6px">+ Суровина</button>
        <div class="tot" style="font-size:17px"><span>Трошок</span><span>${Math.round(cost * 100) / 100} ден.${item && net ? ` · маржа ${Math.round((net - cost) / net * 1000) / 10}%` : ''}</span></div>
        <p class="muted small">Внесете нето количина што оди во порцијата; загубата (чистење, лупење, капење) ја зголемува бруто количината што се троши од залиха.</p>
        <div class="acts"><button class="btn p" id="rsave">Зачувај</button><button class="btn" data-mclose>Откажи</button></div>`, onClick);
    };
    const onInput = (e) => { const f = e.target.dataset.f; if (!f) return; const [k, i] = f.split(':'); lines[i][k] = e.target.value; if (e.type === 'change') draw(); };
    $('#mbody').oninput = onInput; $('#mbody').onchange = onInput;
    async function onClick(e) {
      if (e.target.id === 'addr') { lines.push({ lossPct: 0 }); return draw(); }
      const rm = e.target.closest('[data-rm]')?.dataset.rm;
      if (rm != null) { lines.splice(Number(rm), 1); return draw(); }
      if (e.target.id !== 'rsave') return;
      try {
        await api(`/api/recipes/${type}/${id}`, { lines: lines.filter((l) => l.ingredientId && Number(l.qty) > 0).map((l) => ({ ingredientId: Number(l.ingredientId), qty: Number(l.qty), lossPct: Number(l.lossPct) || 0 })) }, 'PUT');
        closeModal(); render(); alertMsg('Нормативот е зачуван ✓', { kind: 'ok' });
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    }
    draw();
  }

  // ================= prices: happy hour + channel prices (modules 18, 7) =================
  async function viewPrices(main) {
    const [r, cp, settings] = await Promise.all([api('/api/price-rules'), api('/api/channel-prices'), can('venue') || can('delivery') ? api('/api/settings').catch(() => null) : null]);
    const { categories, items } = state.boot.menu;
    const zones = [...new Set(state.boot.floor.map((t) => t.zone))];
    const channels = settings?.channels || [];
    const DAYS = ['Пон', 'Вто', 'Сре', 'Чет', 'Пет', 'Саб', 'Нед'];
    main.innerHTML = `<div class="row" style="margin-bottom:8px"><h2 style="margin:0" class="grow">Happy hour и динамички цени</h2>${can('pricing') ? '<button class="btn p" id="newRule">+ Правило</button>' : ''}</div>
      <table class="list"><tr><th>Правило</th><th>Попуст</th><th>Кога</th><th>За</th><th></th></tr>
      ${r.rules.map((x) => `<tr style="${x.active ? '' : 'opacity:.5'}"><td><b>${esc(x.name)}</b> ${r.active.includes(x.id) ? '<span class="chip" style="background:var(--ok);color:#fff">активно сега</span>' : ''}</td>
        <td>${x.percent ? `−${x.percent}%` : ''}${x.amount ? ` −${x.amount} ден.` : ''}</td><td class="small">${x.days.length === 7 ? 'секој ден' : x.days.map((d) => DAYS[d]).join(', ')} ${x.start}–${x.end}${x.dateFrom ? ` · од ${x.dateFrom}` : ''}${x.dateTo ? ` до ${x.dateTo}` : ''}</td>
        <td class="small">${[...x.categoryIds.map((id) => nm(categories.find((c) => c.id === id)?.name)), ...x.itemIds.map((id) => nm(items.find((i) => i.id === id)?.name))].join(', ') || 'сите артикли'}${x.zones.length ? ` · зона: ${x.zones.join(', ')}` : ''}${x.channels.length ? ` · ${x.channels.join(', ')}` : ''}</td>
        <td class="r">${can('pricing') ? `<button class="btn s" data-rule="${x.id}">Уреди</button>` : ''}</td></tr>`).join('') || '<tr><td class="muted">Нема правила.</td></tr>'}</table>
      <p class="muted small">Цената се менува сама на QR менито, кај келнерот, на веб страната и на касата. Веќе испратена нарачка ја задржува цената. На сметката се гледа применетото правило.</p>
      ${channels.length && can('menu.price') ? `<h3 style="margin-top:20px">Цени по канал (Wolt, Glovo…)</h3><table class="list"><tr><th>Артикл</th><th class="r">Сала</th>${channels.map((c) => `<th>${esc(c.name)}</th>`).join('')}</tr>
        ${items.filter((i) => i.active).map((i) => `<tr><td>${esc(nm(i.name))}</td><td class="r">${i.price}</td>${channels.map((c) => `<td><input type="number" data-cp="${i.id}:${esc(c.code)}" value="${cp.find((p) => p.item_id === i.id && p.channel === c.code)?.price ?? ''}" placeholder="${i.price}" style="width:90px"></td>`).join('')}</tr>`).join('')}</table>
        <p class="muted small">Празно = иста цена како во сала.</p>` : ''}`;
    main.onchange = async (e) => {
      const k = e.target.dataset.cp;
      if (!k) return;
      const [itemId, channel] = k.split(':');
      try { await api('/api/channel-prices', { itemId: Number(itemId), channel, price: e.target.value === '' ? null : Number(e.target.value) }, 'PUT'); e.target.style.borderColor = 'var(--ok)'; } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
    main.onclick = (e) => {
      if (e.target.id === 'newRule') return ruleDialog(null);
      const id = e.target.closest('[data-rule]')?.dataset.rule;
      if (id) ruleDialog(r.rules.find((x) => x.id === Number(id)));
    };
    function ruleDialog(x) {
      modal(`<h2>${x ? 'Правило' : 'Ново правило'}</h2><div class="grid3"><div><label class="f">Име</label><input id="pn" value="${esc(x?.name || 'Happy hour')}"></div><div><label class="f">Попуст %</label><input id="pp" type="number" value="${x?.percent ?? 20}"></div><div><label class="f">или износ (ден.)</label><input id="pa" type="number" value="${x?.amount ?? 0}"></div></div>
        <label class="f">Денови</label><div class="checks">${DAYS.map((d, i) => `<label><input type="checkbox" data-day="${i}" ${!x || x.days.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
        <div class="grid3"><div><label class="f">Од час</label><input id="ps" type="time" value="${x?.start || '17:00'}"></div><div><label class="f">До час</label><input id="pe" type="time" value="${x?.end === '24:00' ? '23:59' : (x?.end || '19:00')}"></div><div><label class="f">Приоритет</label><input id="ppr" type="number" value="${x?.priority ?? 0}"></div></div>
        <div class="grid2"><div><label class="f">Од датум (празници, настани)</label><input id="pdf" type="date" value="${x?.dateFrom || ''}"></div><div><label class="f">До датум</label><input id="pdt" type="date" value="${x?.dateTo || ''}"></div></div>
        <label class="f">Категории (празно = сите)</label><div class="checks">${categories.map((c) => `<label><input type="checkbox" data-pc="${c.id}" ${x?.categoryIds.includes(c.id) ? 'checked' : ''}> ${esc(nm(c.name))}</label>`).join('')}</div>
        <label class="f">или поединечни артикли</label><select id="pit" multiple size="5">${items.map((i) => `<option value="${i.id}" ${x?.itemIds.includes(i.id) ? 'selected' : ''}>${esc(nm(i.name))}</option>`).join('')}</select>
        <label class="f">Зони (празно = сите)</label><div class="checks">${zones.map((z) => `<label><input type="checkbox" data-pz="${esc(z)}" ${x?.zones.includes(z) ? 'checked' : ''}> ${esc(z)}</label>`).join('')}</div>
        <label class="f">Канали (празно = сите)</label><div class="checks">${[{ code: 'dine', name: 'Сала' }, ...channels].map((c) => `<label><input type="checkbox" data-pch="${esc(c.code)}" ${x?.channels.includes(c.code) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('')}</div>
        <label class="row small" style="margin-top:10px"><input type="checkbox" id="pac" style="width:auto" ${x?.active === false ? '' : 'checked'}> Активно</label>
        <div class="acts" style="margin-top:12px"><button class="btn p" id="psave">Зачувај</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
        if (e.target.id !== 'psave') return;
        const all = (sel, key) => [...document.querySelectorAll(`[${sel}]:checked`)].map((n) => n.getAttribute(sel)).map((v) => (key === 'num' ? Number(v) : v));
        const end = $('#pe').value === '23:59' ? '24:00' : $('#pe').value;
        const body = { name: $('#pn').value, percent: Number($('#pp').value), amount: Number($('#pa').value), days: all('data-day', 'num'), start: $('#ps').value, end, priority: Number($('#ppr').value),
          dateFrom: $('#pdf').value || null, dateTo: $('#pdt').value || null, categoryIds: all('data-pc', 'num'), itemIds: [...$('#pit').selectedOptions].map((o) => Number(o.value)),
          zones: all('data-pz'), channels: all('data-pch'), active: $('#pac').checked };
        try { x ? await api(`/api/price-rules/${x.id}`, body, 'PUT') : await api('/api/price-rules', body); closeModal(); render(); } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
      });
    }
  }

  return { payDialog, viewDelivery, viewReservations, viewStock, viewWaste: (main) => { main.innerHTML = '<h2>Отпис</h2><div id="sub"></div>'; viewWaste($('#sub')); }, viewMessages, viewCosting, viewPrices, sendDialog, recipeDialog };
}

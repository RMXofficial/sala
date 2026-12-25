// Staff views for Phase 3/4: invoice OCR review (13) and cameras (19, 20, 21).
export function initOps3(h) {
  const { $, api, esc, den, modal, closeModal, alertMsg, state, render, errMsg } = h;
  const nm = (o) => o?.mk || o?.en || o?.sq || '';
  const dt = (ts) => new Date(ts).toLocaleString('mk-MK', { hourCycle: 'h23', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const tm = (ts) => new Date(ts).toLocaleTimeString('mk-MK', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  const readAsDataUrl = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
  const subTabs = (tabs, cur) => `<div class="cats" style="margin-bottom:10px">${tabs.map(([k, l]) => `<button data-sub="${k}" class="${cur === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;

  // ================= OCR (module 13), inside Магацин =================
  async function stockOcr(el, st) {
    const d = await api('/api/ocr/invoices');
    const ST = { pending: '⏳ се чита…', extracted: '✓ прочитано, за преглед', failed: '✕ неуспешно', confirmed: '✓ евидентирано' };
    el.innerHTML = `<div class="card" style="max-width:760px"><b>Скенирај фактура или отпремница</b>
      <div class="row wrap" style="margin-top:8px"><input type="file" id="of" accept="image/*,application/pdf" capture="environment" style="max-width:320px"><button class="btn p" id="oup">Испрати на читање</button></div>
      <p class="muted small">Фотографија или PDF; македонски и албански, кирилица и латиница. Ракопис и печати не се читаат. Резултатот <b>секогаш</b> го прегледува човек пред да влезе во магацин.
      ${d.mode === 'demo' ? ' <b>Демо режим:</b> без ANTHROPIC_API_KEY се враќа примерок.' : ` Модел: ${esc(d.model)}.`}</p></div>
      <table class="list" style="margin-top:12px"><tr><th>Време</th><th>Добавувач</th><th>Број</th><th class="r">Износ</th><th>Статус</th><th></th></tr>
      ${d.list.map((s) => `<tr><td class="small">${dt(s.ts)}</td><td>${esc(s.supplier || s.file_name || '—')}</td><td>${esc(s.number || '')}</td><td class="r">${s.gross != null ? den(Math.round(s.gross)) : ''}</td>
        <td class="small">${ST[s.status] || s.status}${s.error ? ` <span class="muted">${esc(s.error)}</span>` : ''}</td>
        <td class="r">${s.status === 'extracted' ? `<button class="btn s p" data-rev="${s.id}">Прегледај</button>` : s.status === 'failed' ? `<button class="btn s" data-retry="${s.id}">Повторно</button>` : ''}
          ${s.status !== 'confirmed' ? ` <button class="btn s d" data-del="${s.id}">✕</button>` : ''}</td></tr>`).join('') || '<tr><td class="muted">Нема скенирани документи.</td></tr>'}</table>`;
    if (d.list.some((s) => s.status === 'pending')) setTimeout(() => { if (state.view === 'stock' && $('#of')) render(); }, 2500);
    el.onclick = async (e) => {
      try {
        if (e.target.id === 'oup') {
          const f = $('#of').files[0];
          if (!f) return alertMsg('Изберете слика или PDF.', { kind: 'bad' });
          e.target.disabled = true;
          const dataUrl = f.type === 'application/pdf' ? await readAsDataUrl(f) : await h.shrinkImage(f, 2200);
          await api('/api/ocr/invoices', { dataUrl, fileName: f.name });
          return render();
        }
        const rv = e.target.closest('[data-rev]')?.dataset.rev;
        if (rv) return reviewInvoice(Number(rv), st);
        const rt = e.target.closest('[data-retry]')?.dataset.retry;
        if (rt) { e.target.disabled = true; await api(`/api/ocr/invoices/${rt}/retry`, {}); return render(); }
        const del = e.target.closest('[data-del]')?.dataset.del;
        if (del && confirm('Да се отфрли скенот?')) { await api(`/api/ocr/invoices/${del}`, {}, 'DELETE'); render(); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); e.target.disabled = false; }
    };
  }
  async function reviewInvoice(id, st) {
    const d = await api(`/api/ocr/invoices/${id}`);
    const r = d.result;
    const lines = d.lines.map((l) => ({ ...l, use: !!l.suggested, ingredientId: l.suggested?.ingredientId || '', factor: l.suggested?.factor || 1 }));
    const ingOpts = (sel) => `<option value="">— не е суровина —</option>${st.levels.filter((x) => !x.prepared).map((x) => `<option value="${x.id}" ${Number(sel) === x.id ? 'selected' : ''}>${esc(x.name)} (${x.unit === 'pc' ? 'ком' : x.unit})</option>`).join('')}`;
    const calc = (l) => ({ qty: l.quantity == null ? '' : Math.round(l.quantity * l.factor * 1000) / 1000, cost: l.unitPriceNet == null ? '' : Math.round(l.unitPriceNet / l.factor * 100) / 100 });
    modal(`<h2>Преглед на ${r.documentType === 'delivery_note' ? 'отпремница' : 'фактура'}</h2>
      ${!r.legible ? '<div class="alertbox">Документот не е добро читлив. Проверете ја секоја ставка.</div>' : ''}
      ${r.warnings?.length ? `<div class="alertbox">⚠️ ${r.warnings.map(esc).join('<br>')}</div>` : ''}
      <div class="row" style="align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div style="flex:1;min-width:260px;max-width:360px">${d.mime === 'application/pdf' ? `<iframe src="/api/ocr/invoices/${id}/file" style="width:100%;height:420px;border:1px solid var(--line);border-radius:8px"></iframe>`
        : `<a href="/api/ocr/invoices/${id}/file" target="_blank"><img src="/api/ocr/invoices/${id}/file" style="width:100%;border-radius:8px;border:1px solid var(--line)"></a>`}</div>
      <div style="flex:2;min-width:300px">
        <div class="grid2"><div><label class="f">Добавувач (прочитано: ${esc(r.supplier?.name || '—')})</label><select id="osup"><option value="">—</option>${st.suppliers.map((s) => `<option value="${s.id}" ${d.supplierMatch?.id === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
          <div><label class="f">Локација</label><select id="oloc">${st.locations.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></div></div>
        <div class="grid2"><div><label class="f">Број</label><input id="ono" value="${esc(r.number || '')}"></div><div><label class="f">Датум</label><input id="odate" type="date" value="${esc(r.date || '')}"></div></div>
        <div class="small muted" style="margin-top:6px">Вкупно: ${r.totals?.net ?? '—'} без ДДВ · ДДВ ${r.totals?.vat ?? '—'} · <b>${r.totals?.gross ?? '—'}</b> ${esc(r.currency || '')}</div>
      </div></div>
      <table class="list" style="margin-top:10px"><tr><th></th><th>На документот</th><th>Суровина</th><th>× ед. во пак.</th><th>Кол.</th><th>Цена/ед.</th></tr>
      ${lines.map((l, i) => { const c = calc(l); return `<tr><td><input type="checkbox" data-use="${i}" style="width:auto" ${l.use ? 'checked' : ''}></td>
        <td><b>${esc(l.description)}</b><div class="small muted">${l.quantity ?? '?'} ${esc(l.unit || '')} × ${l.unitPriceNet ?? '?'}${l.vatRate != null ? ` · ДДВ ${l.vatRate}%` : ''}${l.match ? ` · ${l.match.source === 'learned' ? '🧠 научено' : 'по име'}` : ''}</div></td>
        <td><select data-ing="${i}">${ingOpts(l.ingredientId)}</select></td><td><input type="number" step="0.001" data-fac="${i}" value="${l.factor}" style="width:70px"></td>
        <td><input type="number" step="0.001" data-qty="${i}" value="${c.qty}" style="width:90px"></td><td><input type="number" step="0.01" data-cost="${i}" value="${c.cost}" style="width:90px">
        ${l.suggested?.currentCost && c.cost && Math.abs(c.cost - l.suggested.currentCost) / l.suggested.currentCost > 0.1 ? `<div class="small" style="color:var(--warn)">досега ${l.suggested.currentCost}</div>` : ''}</td></tr>`; }).join('')}</table>
      ${d.comparison ? `<h3>Споредба со прием #${d.comparison.receiptId} (${esc(d.comparison.docNo || '')})</h3><table class="list"><tr><th>Суровина</th><th class="r">Фактура</th><th class="r">Примено</th><th class="r">Разлика</th><th class="r">Цена ф./пр.</th></tr>
        ${d.comparison.lines.map((c) => `<tr><td>${esc(c.name)}</td><td class="r">${c.invoiceQty}</td><td class="r">${c.receivedQty}</td><td class="r" style="color:${c.qtyDiff ? 'var(--bad)' : 'inherit'}">${c.qtyDiff || '✓'}</td>
          <td class="r">${c.invoiceCost ?? '—'} / ${c.receivedCost != null ? Math.round(c.receivedCost * 100) / 100 : '—'}</td></tr>`).join('')}</table>` : ''}
      <div class="acts" style="margin-top:12px"><button class="btn p" id="oconf">Потврди и евидентирај прием</button>${d.comparison ? '<button class="btn" id="ocheck">Само спореди (приемот веќе е внесен)</button>' : ''}<button class="btn" data-mclose>Затвори</button></div>
      <p class="muted small">Поврзувањата што ќе ги потврдите се паметат за овој добавувач, па следниот пат ставките се пополнуваат сами.</p>`, async (e) => {
      if (e.target.id !== 'oconf' && e.target.id !== 'ocheck') return;
      const out = lines.map((l, i) => ({ use: $(`[data-use="${i}"]`).checked, ingredientId: Number($(`[data-ing="${i}"]`).value) || null, factor: Number($(`[data-fac="${i}"]`).value) || 1,
        qty: Number($(`[data-qty="${i}"]`).value), unitCost: Number($(`[data-cost="${i}"]`).value), sourceText: l.description })).filter((l) => l.use && l.ingredientId);
      if (e.target.id === 'oconf' && !$('#osup').value && !confirm('Нема избран добавувач. Продолжи?')) return;
      try {
        await api(`/api/ocr/invoices/${id}/confirm`, { supplierId: Number($('#osup').value) || null, docNo: $('#ono').value, docDate: $('#odate').value, locationId: Number($('#oloc').value), lines: out, bookReceipt: e.target.id === 'oconf' });
        closeModal(); alertMsg(e.target.id === 'oconf' ? 'Приемот е евидентиран ✓' : 'Споредбата е зачувана ✓', { kind: 'ok' }); render();
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
    // keep qty/cost in sync when the pack factor changes
    $('#mbody').oninput = (e) => {
      const i = e.target.dataset.fac;
      if (i == null) return;
      const l = lines[i]; l.factor = Number(e.target.value) || 1;
      const c = calc(l); $(`[data-qty="${i}"]`).value = c.qty; $(`[data-cost="${i}"]`).value = c.cost;
    };
  }

  // ================= cameras (modules 19–21) =================
  let camSub = 'alerts';
  const KIND = { occupied_no_order: 'Гости без нарачка', open_but_empty: 'Отворена, а празна маса', dispense_mismatch: 'Шанк: издадено ≠ нарачано', table_estimate: 'Маса: повеќе отколку на сметка (експ.)', camera_offline: 'Камера не се јавува', edge_offline: 'Локален компјутер не се јавува' };
  async function viewCameras(main) {
    const tabs = [['alerts', 'Аларми'], ['bar', 'Шанк (смена)'], ['setup', 'Поставување'], ['pilot', 'Пилот и точност']];
    main.innerHTML = `<h2 style="margin:0 0 8px">Камери</h2><div class="row wrap" style="margin-bottom:6px">${subTabs(tabs, camSub)}<span class="grow"></span><a class="btn" href="/lab" target="_blank">AI лабораторија: видео демо ↗</a></div><div id="csub"></div>`;
    main.onclick = (e) => { const s = e.target.closest('[data-sub]')?.dataset.sub; if (s) { camSub = s; render(); } };
    const el = $('#csub');
    const cfg = await api('/api/cameras');
    if (!cfg.settings.enabled && camSub !== 'setup') {
      el.innerHTML = `<div class="banner">Камерите се исклучени. ${state.me.role === 'owner' ? 'Вклучете ги во „Поставување“ откако ќе ја пополните правната листа.' : 'Може да ги вклучи само сопственикот.'}</div>`;
      if (camSub !== 'pilot') return;
    }
    ({ alerts: camAlerts, bar: camBar, setup: camSetup, pilot: camPilot })[camSub](el, cfg);
  }
  async function camAlerts(el) {
    let status = sessionStorage.getItem('camAlertStatus') || 'open';
    const list = await api(`/api/cameras/alerts${status ? `?status=${status}` : ''}`);
    el.innerHTML = `<div class="row" style="margin-bottom:8px"><select id="cas" style="width:auto">${[['open', 'Отворени'], ['true', 'Потврдени'], ['false', 'Лажни'], ['', 'Сите']].map(([k, l]) => `<option value="${k}" ${status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <span class="muted small">Алармот е сигнал за проверка, не доказ. Означете го дали бил точен, за да се мери точноста.</span></div>
      <table class="list">${list.map((a) => `<tr><td class="small" style="width:110px">${dt(a.ts)}</td><td><b>${KIND[a.kind] || a.kind}</b>${a.table_label ? ` · маса ${esc(a.table_label)}` : ''}${a.camera_name ? ` · ${esc(a.camera_name)}` : ''}
        <div class="small muted">${detailText(a)}</div>${a.reviewer ? `<div class="small muted">${a.status === 'true' ? 'точно' : a.status === 'false' ? 'лажно' : 'отфрлено'} · ${esc(a.reviewer)}${a.note ? `: ${esc(a.note)}` : ''}</div>` : ''}</td>
        <td>${a.clips.map((c) => `<button class="btn s" data-clip="${c.id}">▶ ${tm(c.start)} (${c.duration}s)</button>`).join(' ')}</td>
        <td class="r" style="white-space:nowrap">${a.status === 'open' ? `<button class="btn s" data-rv="${a.id}:true">Точно</button> <button class="btn s" data-rv="${a.id}:false">Лажно</button> <button class="btn s" data-rv="${a.id}:dismissed">✕</button>` : ''}</td></tr>`).join('') || '<tr><td class="muted">Нема аларми.</td></tr>'}</table>`;
    $('#cas').onchange = (e) => { sessionStorage.setItem('camAlertStatus', e.target.value); render(); };
    el.onclick = async (e) => {
      const c = e.target.closest('[data-clip]')?.dataset.clip;
      if (c) return modal(`<h2>Исечок</h2><video src="/api/cameras/clips/${c}" controls autoplay style="width:100%;border-radius:8px;background:#000"></video><p class="muted small">Гледањето е запишано (кој и кога).</p><div class="acts"><button class="btn" data-mclose>Затвори</button></div>`);
      const rv = e.target.closest('[data-rv]')?.dataset.rv;
      if (rv) { const [id, st] = rv.split(':'); const note = st === 'false' ? prompt('Зошто е лажно? (опционално, помага за подобрување)') || '' : ''; await api(`/api/cameras/alerts/${id}/review`, { status: st, note }); render(); }
    };
  }
  function detailText(a) {
    const d = a.detail || {};
    if (a.kind === 'dispense_mismatch') return `${d.seen} издадено, ${d.ordered} нарачано, ${tm(d.from)}–${tm(d.to)}`;
    if (a.kind === 'occupied_no_order') return `${d.people} лица од ${tm(d.since)}${d.sessionOpen ? ' (масата е отворена, без нарачка)' : ' (масата не е отворена)'}`;
    if (a.kind === 'open_but_empty') return `празна од ${tm(d.emptySince)}`;
    if (a.kind === 'table_estimate') return `камера: ${d.glasses} чаши, ${d.plates} чинии · сметка: ${d.drinks} пијалаци, ${d.food} јадења · само индикатор`;
    if (d.lastSeen) return `последно ${dt(d.lastSeen)}`;
    return '';
  }
  async function camBar(el) {
    const day = sessionStorage.getItem('camBarDay') || new Date().toLocaleDateString('sv-SE');
    const from = new Date(`${day}T00:00`).getTime();
    const r = await api(`/api/cameras/bar-report?from=${from}&to=${from + 86400_000}`);
    el.innerHTML = `<div class="row" style="margin-bottom:8px"><input type="date" id="cbd" value="${day}" style="width:auto"><span class="muted small">${esc(r.note)}</span></div>
      <table class="list"><tr><th>Тип</th><th class="r">Камера</th><th class="r">Каса</th><th class="r">Разлика</th></tr>
      ${r.byType.filter((t) => t.seen || t.ordered).map((t) => `<tr><td>${esc(t.name)}${t.linked ? '' : ' <span class="chip">не е поврзан со мени</span>'}</td><td class="r">${t.seen}</td><td class="r">${t.ordered}</td>
        <td class="r"><b style="color:${t.diff > 0 ? 'var(--bad)' : 'inherit'}">${t.diff > 0 ? '+' : ''}${t.diff}</b></td></tr>`).join('') || '<tr><td class="muted">Нема податоци од камерата за овој ден.</td></tr>'}</table>
      ${r.windows.length ? `<h3>Кога</h3><table class="list">${r.windows.map((w) => `<tr><td>${tm(w.from)}–${tm(w.to)}</td><td>${w.diffs.map((x) => `${esc(r.byType.find((t) => t.type === x.type).name)}: ${x.seen} / ${x.ordered}`).join(', ')}</td></tr>`).join('')}</table>` : ''}
      <div class="grid2" style="margin-top:12px"><div class="card"><b>Втор доказ: попис на шанк</b>${r.stockVariance.length ? r.stockVariance.map((v) => `<div class="row small"><span class="grow">${esc(v.name)}</span><span style="color:var(--bad)">${Math.round(v.qty * 100) / 100} (${den(Math.round(v.value))})</span></div>`).join('') : '<div class="muted small">Нема разлики во пописот на овој ден.</div>'}</div>
        <div class="card"><b>Бесплатно без одобрение</b>${r.freeUnapproved.length ? r.freeUnapproved.map((w) => `<div class="small">${tm(w.ts)} · ${esc(w.user_name || '')} · ${w.status === 'pending' ? 'чека' : 'одбиено'}</div>`).join('') : '<div class="muted small">Нема.</div>'}
        <div class="small" style="margin-top:8px">Влез (камера): <b>${r.entrance.visitors}</b> лица · сметки: <b>${r.entrance.bills}</b> (${r.entrance.guestsEntered} гости внесени)</div></div></div>`;
    $('#cbd').onchange = (e) => { sessionStorage.setItem('camBarDay', e.target.value); render(); };
  }
  async function camSetup(el, cfg) {
    const s = cfg.settings, owner = state.me.role === 'owner';
    const L = s.legal;
    const items = state.boot.menu.items.filter((i) => i.active);
    const barItems = items.filter((i) => state.boot.stations.find((x) => x.id === i.stationId)?.code === 'bar');
    el.innerHTML = `<div class="card"><b>Правни услови и вклучување</b> ${s.enabled ? '<span class="chip" style="background:var(--ok);color:#fff">вклучено</span>' : '<span class="chip">исклучено</span>'}
      <div class="checks" style="margin-top:8px">${[['signage', 'Поставена е видлива ознака за видео надзор'], ['internalAct', 'Донесен е интерен акт за начинот на вршење видео надзор и рок на чување'], ['dpia', 'Направена е проценка на влијание (DPIA) и вработените се известени']].map(([k, l]) => `<label><input type="checkbox" data-legal="${k}" ${L[k] ? 'checked' : ''} ${owner ? '' : 'disabled'}> ${l}</label>`).join('')}</div>
      <div class="grid3"><div><label class="f">Цел</label><input id="cpur" value="${esc(L.purpose)}" ${owner ? '' : 'disabled'}></div><div><label class="f">Рок на чување исечоци (дена)</label><input id="cret" type="number" value="${s.clipRetentionDays}" ${owner ? '' : 'disabled'}></div>
        <div><label class="f">Гости без нарачка по (мин)</label><input id="cocc" type="number" value="${s.occupiedNoOrderMin}" ${owner ? '' : 'disabled'}></div></div>
      <div class="grid3"><div><label class="f">Отворена празна маса по (мин)</label><input id="cemp" type="number" value="${s.openEmptyMin}" ${owner ? '' : 'disabled'}></div><div><label class="f">Прозорец шанк (мин)</label><input id="cwin" type="number" value="${s.dispenseWindowMin}" ${owner ? '' : 'disabled'}></div>
        <div><label class="f">Толеранција шанк (пијалаци)</label><input id="ctol" type="number" value="${s.dispenseTolerance}" ${owner ? '' : 'disabled'}></div></div>
      ${owner ? `<div class="acts" style="margin-top:10px"><button class="btn p" id="csave">${s.enabled ? 'Зачувај' : 'Зачувај и вклучи'}</button>${s.enabled ? '<button class="btn d" id="coff">Исклучи камери</button>' : ''}</div>` : ''}
      <p class="muted small">Ова не е правен совет. Проверете ги роковите и просториите каде снимањето е забрането (упатство на АЗЛП). Не се снима звук, не се препознаваат лица и не се чува видео, туку само бројки и исечоци за аларм.</p></div>
      <h3>Камери</h3><table class="list">${cfg.cameras.map((c) => `<tr><td><b>${esc(c.name)}</b> <span class="chip">${{ floor: 'сала', bar: 'шанк', entrance: 'влез' }[c.kind]}</span></td><td>${c.online ? '🟢 онлајн' : '🔴 офлајн'}${c.lastSeen ? ` <span class="small muted">${dt(c.lastSeen)}</span>` : ''}</td>
        <td class="small">${c.zones.length} зони</td><td class="r">${owner ? `<button class="btn s" data-cedit="${c.id}">Уреди</button>` : ''} ${c.kind === 'floor' ? `<button class="btn s" data-zones="${c.id}">Зони на маси</button>` : ''}</td></tr>`).join('') || '<tr><td class="muted">Нема камери.</td></tr>'}</table>
      ${owner ? '<button class="btn" id="cadd" style="margin-top:6px">+ Камера</button>' : ''}
      <h3>Типови пијалаци → артикли од менито</h3><p class="muted small">Камерата над шанкот препознава тип (кафе, пиво…). Тука кажете кои артикли од менито се тој тип, за да се спореди со касата.</p>
      <table class="list">${Object.entries(cfg.typeNames).map(([t, n]) => `<tr><td style="width:150px"><b>${esc(n)}</b></td><td><div class="checks">${barItems.map((i) => `<label><input type="checkbox" data-dt="${t}:${i.id}" ${cfg.drinkTypes[t].includes(i.id) ? 'checked' : ''}> ${esc(nm(i.name))}</label>`).join('')}</div></td></tr>`).join('')}</table>
      <button class="btn" id="dtsave" style="margin-top:6px">Зачувај поврзување</button>
      <h3>Локален компјутер (edge)</h3><table class="list">${cfg.edgeDevices.map((d) => `<tr><td>${esc(d.name)}</td><td class="small muted">${d.last_seen ? `последно ${dt(d.last_seen)}` : 'не се поврзал'}</td></tr>`).join('') || '<tr><td class="muted">Нема поврзан уред.</td></tr>'}</table>
      ${owner ? '<button class="btn" id="edgeadd" style="margin-top:6px">+ Токен за локален компјутер</button><div id="edgeout"></div>' : ''}
      <p class="muted small">Видеото се обработува локално. Видете <code>docs/EDGE.md</code> за хардвер, лиценци на моделите и API.</p>`;
    el.onclick = async (e) => {
      try {
        if (e.target.id === 'csave' || e.target.id === 'coff') {
          const legal = { purpose: $('#cpur').value }; for (const c of el.querySelectorAll('[data-legal]')) legal[c.dataset.legal] = c.checked;
          await api('/api/cameras/settings', { enabled: e.target.id === 'csave', legal, clipRetentionDays: Number($('#cret').value), occupiedNoOrderMin: Number($('#cocc').value), openEmptyMin: Number($('#cemp').value), dispenseWindowMin: Number($('#cwin').value), dispenseTolerance: Number($('#ctol').value) }, 'PUT');
          alertMsg('Зачувано ✓', { kind: 'ok' }); return render();
        }
        if (e.target.id === 'cadd') return cameraDialog(null);
        const ce = e.target.closest('[data-cedit]')?.dataset.cedit; if (ce) return cameraDialog(cfg.cameras.find((c) => c.id === Number(ce)));
        const z = e.target.closest('[data-zones]')?.dataset.zones; if (z) return zoneEditor(cfg.cameras.find((c) => c.id === Number(z)));
        if (e.target.id === 'dtsave') {
          const map = Object.fromEntries(Object.keys(cfg.typeNames).map((t) => [t, []]));
          for (const c of el.querySelectorAll('[data-dt]:checked')) { const [t, id] = c.dataset.dt.split(':'); map[t].push(Number(id)); }
          await api('/api/cameras/drink-types', { map }, 'PUT'); return alertMsg('Зачувано ✓', { kind: 'ok' });
        }
        if (e.target.id === 'edgeadd') {
          const r = await api('/api/cameras/edge-devices', { name: prompt('Име на уредот:', 'Локален компјутер') || 'Локален компјутер' });
          $('#edgeout').innerHTML = `<div class="alertbox" style="border-color:var(--ok)">Токен (се прикажува само сега): <code style="word-break:break-all">${esc(r.token)}</code><br>Тест со симулатор:<br><code style="word-break:break-all">node scripts/edge-sim.js --url ${esc(location.origin)} --token ${esc(r.token)}</code></div>`;
        }
      } catch (err) { alertMsg(err.message === 'legal_checklist_incomplete' ? 'Прво потврдете ги сите три правни услови.' : errMsg(err), { kind: 'bad', sticky: true }); }
    };
  }
  function cameraDialog(c) {
    modal(`<h2>${c ? esc(c.name) : 'Нова камера'}</h2><div class="grid2"><div><label class="f">Име</label><input id="cn" value="${esc(c?.name || '')}"></div>
      <div><label class="f">Каде гледа</label><select id="ck">${[['floor', 'Сала (маси)'], ['bar', 'Шанк'], ['entrance', 'Влез']].map(([k, l]) => `<option value="${k}" ${c?.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div></div>
      <label class="f">RTSP адреса (ја користи само локалниот компјутер)</label><input id="cu" value="${esc(c?.streamUrl || '')}" placeholder="rtsp://user:pass@192.168.1.20:554/stream1">
      <label class="f">Слика од камерата (за цртање зони)</label><input type="file" id="csnap" accept="image/*">${c?.snapshot ? `<img src="${esc(c.snapshot)}" style="width:100%;margin-top:6px;border-radius:8px">` : ''}
      <div class="acts" style="margin-top:12px"><button class="btn p" id="csv">Зачувај</button>${c ? '<button class="btn d" id="crm">Отстрани</button>' : ''}<button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
      try {
        if (e.target.id === 'crm') { if (!confirm('Да се отстрани камерата?')) return; await api(`/api/cameras/${c.id}`, { active: false }, 'PUT'); closeModal(); return render(); }
        if (e.target.id !== 'csv') return;
        let snapshot;
        const f = $('#csnap').files[0];
        if (f) snapshot = (await api('/api/upload', { dataUrl: await h.shrinkImage(f, 1280) })).url;
        const body = { name: $('#cn').value, kind: $('#ck').value, streamUrl: $('#cu').value, ...(snapshot ? { snapshot } : {}) };
        c ? await api(`/api/cameras/${c.id}`, body, 'PUT') : await api('/api/cameras', body);
        closeModal(); render();
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
  }
  /** KAM-01: draw a polygon per table on the camera image. */
  function zoneEditor(c) {
    if (!c.snapshot) return alertMsg('Прво прикачете слика од камерата (Уреди → Слика).', { kind: 'bad', sticky: true });
    const zones = c.zones.map((z) => ({ ...z }));
    let cur = [], tableId = '';
    const tables = state.boot.floor;
    const draw = () => {
      const poly = (pts, color, lbl) => `<polygon points="${pts.map(([x, y]) => `${x * 100},${y * 100}`).join(' ')}" fill="${color}" fill-opacity=".25" stroke="${color}" stroke-width=".4"/>${lbl && pts.length ? `<text x="${pts[0][0] * 100}" y="${pts[0][1] * 100}" font-size="3.5" fill="#fff" stroke="#000" stroke-width=".15">${esc(lbl)}</text>` : ''}`;
      modal(`<h2>Зони: ${esc(c.name)}</h2><div class="row wrap" style="margin-bottom:6px"><select id="zt" style="width:auto"><option value="">Изберете маса…</option>${tables.map((t) => `<option value="${t.id}" ${String(t.id) === String(tableId) ? 'selected' : ''}>Маса ${esc(t.label)}</option>`).join('')}</select>
        <button class="btn s" id="zclose" ${cur.length >= 3 && tableId ? '' : 'disabled'}>Затвори зона (${cur.length} точки)</button><button class="btn s" id="zundo">Врати точка</button></div>
        <div style="position:relative;line-height:0"><img src="${esc(c.snapshot)}" style="width:100%;border-radius:8px" id="zimg"><svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;cursor:crosshair" id="zsvg">
          ${zones.map((z) => poly(z.polygon, '#2f9a5f', `M${tables.find((t) => t.id === z.tableId)?.label || '?'}`)).join('')}${cur.length ? poly(cur, '#e07a4a') : ''}${cur.map(([x, y]) => `<circle cx="${x * 100}" cy="${y * 100}" r=".8" fill="#e07a4a"/>`).join('')}</svg></div>
        <div class="small muted" style="margin-top:6px">Изберете маса, кликнете ги аглите на масата и столчињата на сликата, па „Затвори зона“.</div>
        <div class="row wrap" style="margin-top:6px">${zones.map((z, i) => `<span class="chip">Маса ${esc(tables.find((t) => t.id === z.tableId)?.label || '?')} <a href="#" data-zdel="${i}">✕</a></span>`).join(' ')}</div>
        <div class="acts" style="margin-top:10px"><button class="btn p" id="zsave">Зачувај зони</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
        if (e.target.closest('#zsvg')) {
          const r = $('#zsvg').getBoundingClientRect();
          cur.push([Math.round((e.clientX - r.left) / r.width * 1000) / 1000, Math.round((e.clientY - r.top) / r.height * 1000) / 1000]);
          return draw();
        }
        if (e.target.id === 'zundo') { cur.pop(); return draw(); }
        if (e.target.id === 'zclose') { zones.push({ tableId: Number(tableId), kind: 'table', polygon: cur }); cur = []; return draw(); }
        const zd = e.target.closest('[data-zdel]')?.dataset.zdel;
        if (zd != null) { e.preventDefault(); zones.splice(Number(zd), 1); return draw(); }
        if (e.target.id === 'zsave') {
          try { await api(`/api/cameras/${c.id}/zones`, { zones }, 'PUT'); closeModal(); render(); alertMsg('Зоните се зачувани ✓', { kind: 'ok' }); } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
        }
      });
      $('#zt').onchange = (ev) => { tableId = ev.target.value; draw(); };
    };
    draw();
  }
  async function camPilot(el, cfg) {
    const a = await api('/api/cameras/accuracy');
    el.innerHTML = `<div class="banner">Точноста на AI во гужва и при слаба светлина не е позната однапред. Пред продажба се прави пилот (најмалку 4 недели за модул 21). Праговите се поставуваат дури по пилотот.</div>
      <div class="grid2"><div class="card"><b>Прецизност на алармите (од вашите оцени)</b><table class="list" style="margin-top:6px">${a.feedback.map((f) => `<tr><td>${KIND[f.kind] || f.kind}</td><td class="r small">${f.ok} точни · ${f.bad} лажни · ${f.n} вкупно</td><td class="r"><b>${f.precision == null ? '—' : `${f.precision}%`}</b></td></tr>`).join('') || '<tr><td class="muted">Сè уште нема оценети аларми.</td></tr>'}</table></div>
      <div class="card"><b>Точност по тип пијалак (рачно броење)</b><table class="list" style="margin-top:6px">${a.byType.map((b) => `<tr><td>${esc(cfg.typeNames[b.type])}</td><td class="r small">${b.samples} мерења · вистински ${b.actual} · камера ${b.detected}</td><td class="r"><b>${b.accuracy == null ? '—' : `${b.accuracy}%`}</b></td></tr>`).join('') || '<tr><td class="muted">Нема мерења.</td></tr>'}</table></div></div>
      <div class="card" style="margin-top:12px;max-width:640px"><b>Ново мерење</b><p class="muted small">Изберете интервал, рачно избројте колку пијалаци од типот се издадени на шанкот, и внесете. Системот го споредува со камерата.</p>
        <div class="grid3"><div><label class="f">Тип</label><select id="pt">${Object.entries(cfg.typeNames).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('')}</select></div><div><label class="f">Од</label><input id="pf" type="time"></div><div><label class="f">До</label><input id="pto" type="time"></div></div>
        <div class="grid3"><div><label class="f">Вистински број</label><input id="pa" type="number" min="0"></div></div><div class="acts" style="margin-top:8px"><button class="btn p" id="pgo">Зачувај мерење</button></div></div>`;
    el.onclick = async (e) => {
      if (e.target.id !== 'pgo') return;
      const day = new Date().toLocaleDateString('sv-SE');
      try {
        const r = await api('/api/cameras/pilot-samples', { type: $('#pt').value, from: new Date(`${day}T${$('#pf').value}`).getTime(), to: new Date(`${day}T${$('#pto').value}`).getTime(), actual: Number($('#pa').value) });
        alertMsg(`Камерата избројала ${r.detected}`, { kind: 'ok' }); render();
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }

  return { stockOcr, viewCameras };
}

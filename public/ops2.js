// Staff views for Phase 2: shifts, attendance, owner reports, extra settings, "my schedule" + clock-in.
export function initOps2(h) {
  const { $, api, esc, den, modal, closeModal, alertMsg, state, can, render, errMsg, clock } = h;
  const DAYS = ['Пон', 'Вто', 'Сре', 'Чет', 'Пет', 'Саб', 'Нед'];
  const hm = (min) => `${Math.floor(min / 60)}ч ${String(min % 60).padStart(2, '0')}м`;
  const time = (ts) => new Date(ts).toLocaleTimeString('mk-MK', { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  const addDays = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const fmtDay = (date) => `${DAYS[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7]} ${date.slice(8)}.${date.slice(5, 7)}`;
  const ROLE_COLOR = { waiter: 'var(--occ)', bar: 'var(--wait)', kitchen: 'var(--bill)', manager: 'var(--free)', storekeeper: 'var(--res)', worker: 'var(--chip)' };

  // ================= shifts (module 15) =================
  let week = null;
  async function viewShifts(main) {
    const d = await api(`/api/shifts${week ? `?week=${week}` : ''}`);
    week = d.monday;
    const dates = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(d.monday, i));
    const errors = d.validation.issues.filter((i) => i.level === 'error');
    const people = d.people.filter((p) => p.role !== 'owner');
    const hours = (uid) => d.shifts.filter((s) => s.user_id === uid).reduce((a, s) => a + (s.end_ts - s.start_ts) / 3600_000, 0);
    const cell = (s) => `<div class="shift" data-shift="${s.id}" style="background:${ROLE_COLOR[s.role]};border-radius:8px;padding:4px 6px;margin:2px 0;font-size:12px;cursor:pointer;${s.status === 'draft' ? 'border:1px dashed var(--ink)' : ''}">
      <b>${time(s.start_ts)}–${time(s.end_ts)}</b> ${d.roles[s.role]}${s.confirmed_at ? ' ✓' : ''}</div>`;
    main.innerHTML = `<div class="row wrap" style="margin-bottom:8px"><button class="btn" data-week="-7">←</button><h2 style="margin:0">Распоред ${fmtDay(dates[0])} – ${fmtDay(dates[6])}</h2><button class="btn" data-week="7">→</button>
      <span class="grow"></span><button class="btn" id="needs">Потреби</button><button class="btn" id="gen">⚙ Генерирај</button><button class="btn p" id="pub">Објави</button></div>
      ${!d.validation.lawVerified ? '<div class="banner">⚖️ Границите за работно време (часови, одмор) се поставени по претпоставка. Проверете ги со Законот за работни односи и потврдете ги во Поставки → Персонал.</div>' : ''}
      ${errors.length ? `<div class="alertbox"><b>${errors.length} прекршувања:</b> ${errors.slice(0, 6).map((i) => `${esc(i.name || '')} ${esc(i.msg)}`).join(' · ')}${errors.length > 6 ? ' …' : ''}</div>` : ''}
      <div style="overflow-x:auto"><table class="list" style="min-width:900px"><tr><th>Вработен</th>${dates.map((x) => `<th>${fmtDay(x)}</th>`).join('')}<th class="r">Часови</th></tr>
      ${people.map((p) => `<tr><td><b>${esc(p.name)}</b><div class="small muted">${p.skills.map((r) => d.roles[r]).join(', ')}${p.contract_hours ? ` · ${p.contract_hours}ч` : ''}</div><button class="btn s" data-prof="${p.id}">Профил</button></td>
        ${dates.map((x) => { const ab = d.absences.find((a) => a.user_id === p.id && a.from_date <= x && a.to_date >= x && a.status !== 'rejected'); return `<td data-cell="${p.id}:${x}" style="vertical-align:top;min-width:110px;cursor:copy">${ab ? `<span class="chip" style="${ab.status === 'pending' ? 'opacity:.6' : ''}">${ab.type === 'sick' ? '🤒' : '🏖'} ${ab.status === 'pending' ? '?' : ''}</span>` : ''}${d.shifts.filter((s) => s.user_id === p.id && s.date === x).map(cell).join('')}</td>`; }).join('')}
        <td class="r"><b style="color:${hours(p.id) > (p.contract_hours || 40) ? 'var(--warn)' : 'inherit'}">${hours(p.id)}</b></td></tr>`).join('')}
      <tr><td class="muted">Непополнети</td>${dates.map((x) => `<td>${d.shifts.filter((s) => !s.user_id && s.date === x).map(cell).join('')}</td>`).join('')}<td></td></tr>
      <tr><td class="muted small">Предлог келнери<br>(историја + резерв.)</td>${d.suggestions.map((s) => `<td class="small muted">${s.byShift.map((b) => `${esc(b.shift)}: ${b.waiters}`).join('<br>')}</td>`).join('')}<td></td></tr></table></div>
      <p class="muted small">Клик на празно поле = нова смена. Испрекинато = нацрт (не е објавено). ✓ = вработениот потврдил. По објава, секој добива порака со своите смени (во „Пораки“).</p>
      ${d.absences.some((a) => a.status === 'pending') || d.swaps.length ? `<h3>Барања</h3><table class="list">
        ${d.absences.filter((a) => a.status === 'pending').map((a) => `<tr><td>${esc(a.name)}</td><td>${a.type === 'sick' ? 'Боледување' : a.type === 'vacation' ? 'Одмор' : 'Отсуство'} ${a.from_date} – ${a.to_date}${a.note ? ` · ${esc(a.note)}` : ''}</td><td class="r"><button class="btn s p" data-abs="${a.id}:1">Одобри</button> <button class="btn s d" data-abs="${a.id}:0">Одбиј</button></td></tr>`).join('')}
        ${d.swaps.map((s) => `<tr><td>${esc(s.from_name)} → ${esc(s.to_name)}</td><td>Замена: ${fmtDay(s.date)} ${time(s.start_ts)}–${time(s.end_ts)} · ${s.status === 'pending' ? 'чека колегата' : 'колегата прифати'}</td>
          <td class="r">${s.status === 'accepted' ? `<button class="btn s p" data-swap="${s.id}:1">Одобри</button> <button class="btn s d" data-swap="${s.id}:0">Одбиј</button>` : ''}</td></tr>`).join('')}</table>` : ''}
      ${d.validation.issues.filter((i) => i.level === 'warn').length ? `<details><summary class="muted small">Предупредувања (${d.validation.issues.filter((i) => i.level === 'warn').length})</summary><ul class="small">${d.validation.issues.filter((i) => i.level === 'warn').map((i) => `<li>${esc(i.name || '')} ${esc(i.msg)}</li>`).join('')}</ul></details>` : ''}`;
    main.onclick = async (e) => {
      try {
        const wk = e.target.closest('[data-week]')?.dataset.week;
        if (wk) { week = addDays(week, Number(wk)); return render(); }
        if (e.target.id === 'gen') { if (!confirm('Нацртот за неделата ќе се генерира одново (објавените смени остануваат).')) return; const r = await api('/api/shifts/generate', { week }); alertMsg(`Распоредени ${r.assigned} смени${r.unfilled.length ? `, непополнети ${r.unfilled.length}` : ''}`, { kind: r.unfilled.length ? 'bad' : 'ok' }); return render(); }
        if (e.target.id === 'pub') {
          if (errors.length && !confirm(`Распоредот има ${errors.length} прекршувања на работното време. Сепак објави?`)) return;
          const r = await api('/api/shifts/publish', { week }); alertMsg(`Објавени ${r.published} смени. Пораките се во „Пораки“.`, { kind: 'ok' }); return render();
        }
        if (e.target.id === 'needs') return needsDialog(d);
        const sh = e.target.closest('[data-shift]')?.dataset.shift;
        if (sh) return shiftDialog(d, d.shifts.find((s) => s.id === Number(sh)));
        const c = e.target.closest('[data-cell]')?.dataset.cell;
        if (c) { const [uid, date] = c.split(':'); return shiftDialog(d, null, Number(uid), date); }
        const pr = e.target.closest('[data-prof]')?.dataset.prof;
        if (pr) return profileDialog(d, people.find((p) => p.id === Number(pr)));
        const ab = e.target.closest('[data-abs]')?.dataset.abs;
        if (ab) { const [id, ok] = ab.split(':'); await api(`/api/absences/${id}/decide`, { approve: ok === '1' }); return render(); }
        const sw = e.target.closest('[data-swap]')?.dataset.swap;
        if (sw) { const [id, ok] = sw.split(':'); await api(`/api/swaps/${id}`, { accept: ok === '1' }); return render(); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }
  function shiftDialog(d, s, userId, date) {
    const tpl = d.templates[0];
    modal(`<h2>${s ? 'Смена' : 'Нова смена'}</h2><div class="grid2"><div><label class="f">Вработен</label><select id="su"><option value="">— непополнета —</option>${d.people.map((p) => `<option value="${p.id}" ${(s?.user_id ?? userId) === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div><label class="f">Улога</label><select id="sr">${Object.entries(d.roles).map(([k, v]) => `<option value="${k}" ${(s?.role || d.people.find((p) => p.id === userId)?.skills[0]) === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
      <div class="grid3"><div><label class="f">Датум</label><input id="sd" type="date" value="${s?.date || date}"></div><div><label class="f">Од</label><input id="ss" type="time" value="${s ? time(s.start_ts) : tpl?.start_time || '08:00'}"></div><div><label class="f">До</label><input id="se" type="time" value="${s ? time(s.end_ts) : tpl?.end_time || '16:00'}"></div></div>
      <div class="row wrap" style="margin-top:6px">${d.templates.map((t) => `<button class="btn s" data-tpl="${t.start_time}-${t.end_time}">${esc(t.name)} ${t.start_time}–${t.end_time}</button>`).join('')}</div>
      <div class="acts" style="margin-top:12px"><button class="btn p" id="ssave">Зачувај</button>${s ? '<button class="btn d" id="sdel">Избриши</button>' : ''}<button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
      const tp = e.target.closest('[data-tpl]')?.dataset.tpl;
      if (tp) { const [a, b] = tp.split('-'); $('#ss').value = a; $('#se').value = b; return; }
      try {
        const body = { userId: $('#su').value || null, role: $('#sr').value, date: $('#sd').value, start: $('#ss').value, end: $('#se').value };
        if (e.target.id === 'ssave') { s ? await api(`/api/shifts/${s.id}`, body, 'PUT') : await api('/api/shifts', body); closeModal(); render(); }
        if (e.target.id === 'sdel') { await api(`/api/shifts/${s.id}`, {}, 'DELETE'); closeModal(); render(); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
  }
  function needsDialog(d) {
    const get = (wd, tid, role) => d.needs.find((n) => n.weekday === wd && n.template_id === tid && n.role === role && !n.date)?.count || 0;
    const roles = ['waiter', 'bar', 'kitchen', 'manager'];
    modal(`<h2>Потреби по ден и смена</h2><div style="overflow-x:auto"><table class="list"><tr><th>Смена / улога</th>${DAYS.map((x) => `<th>${x}</th>`).join('')}</tr>
      ${d.templates.map((t) => roles.map((r) => `<tr><td><b>${esc(t.name)}</b> ${t.start_time}–${t.end_time}<div class="small muted">${d.roles[r]}</div></td>${DAYS.map((_, wd) => `<td><input type="number" min="0" max="30" style="width:56px" data-need="${wd}:${t.id}:${r}" value="${get(wd, t.id, r) || ''}"></td>`).join('')}</tr>`).join('')).join('')}</table></div>
      <h3>Смени (шаблони)</h3>${d.templates.map((t) => `<div class="row" style="margin-bottom:4px"><input data-tn="${t.id}" value="${esc(t.name)}" style="max-width:140px"><input type="time" data-ts="${t.id}" value="${t.start_time}" style="max-width:120px"><input type="time" data-te="${t.id}" value="${t.end_time}" style="max-width:120px"></div>`).join('')}
      <div class="row"><input id="ntn" placeholder="Нова смена (пр. Средна)" style="max-width:180px"><input type="time" id="nts" value="11:00" style="max-width:120px"><input type="time" id="nte" value="19:00" style="max-width:120px"></div>
      <p class="muted small">За настан (свадба, прослава) поставете поголеми потреби за конкретен датум преку генерирање и рачно додавање смени.</p>
      <div class="acts" style="margin-top:12px"><button class="btn p" id="nsave">Зачувај</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
      if (e.target.id !== 'nsave') return;
      try {
        for (const t of d.templates) await api('/api/shift-templates', { id: t.id, name: $(`[data-tn="${t.id}"]`).value, start: $(`[data-ts="${t.id}"]`).value, end: $(`[data-te="${t.id}"]`).value });
        if ($('#ntn').value.trim()) await api('/api/shift-templates', { name: $('#ntn').value.trim(), start: $('#nts').value, end: $('#nte').value });
        const needs = [...document.querySelectorAll('[data-need]')].filter((i) => Number(i.value) > 0).map((i) => { const [weekday, templateId, role] = i.dataset.need.split(':'); return { weekday: Number(weekday), templateId: Number(templateId), role, count: Number(i.value) }; });
        await api('/api/staffing-needs', { needs }, 'PUT');
        closeModal(); render();
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
  }
  function profileDialog(d, p) {
    modal(`<h2>${esc(p.name)}</h2><div class="grid3"><div><label class="f">Договорени ч/нед</label><input id="pc" type="number" value="${p.contract_hours ?? ''}"></div><div><label class="f">Максимум ч/нед</label><input id="pm" type="number" value="${p.max_hours ?? ''}"></div>
      ${can('costs') ? `<div><label class="f">Цена по час (ден.)</label><input id="ph" type="number" value="${p.hourly_rate ?? ''}"></div>` : ''}</div>
      <label class="f">Може да работи како</label><div class="checks">${Object.entries(d.roles).map(([k, v]) => `<label><input type="checkbox" data-sk="${k}" ${p.skills.includes(k) ? 'checked' : ''}> ${v}</label>`).join('')}</div>
      <label class="f">Достапност (внесува вработениот од телефон)</label><div class="small">${DAYS.map((x, i) => { const a = p.availability.find((z) => z.weekday === i); return `${x}: ${!a ? 'слободно' : !a.available ? '<b style="color:var(--bad)">не</b>' : `${a.from_time || ''}–${a.to_time || ''}`}`; }).join(' · ')}</div>
      <div class="acts" style="margin-top:12px"><button class="btn p" id="psave">Зачувај</button><button class="btn" data-mclose>Откажи</button></div>`, async (e) => {
      if (e.target.id !== 'psave') return;
      try {
        await api(`/api/staff/${p.id}/profile`, { contractHours: $('#pc').value, maxHours: $('#pm').value, hourlyRate: $('#ph')?.value, skills: [...document.querySelectorAll('[data-sk]:checked')].map((x) => x.dataset.sk) }, 'PUT');
        closeModal(); render();
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
  }

  // ================= attendance (module 16) =================
  async function viewAttendance(main) {
    const a = await api('/api/attendance');
    main.innerHTML = `<div class="row" style="margin-bottom:8px"><h2 style="margin:0" class="grow">Евиденција на присуство</h2><button class="btn" id="kiosk">Таблет за влез</button></div>
      <div class="card" style="margin-bottom:12px"><b>Сега на работа (${a.now.length})</b><div class="row wrap" style="margin-top:6px">${a.now.map((u) => `<span class="chip" style="background:var(--free)">${esc(u.name)} · од ${time(u.since)}</span>`).join('') || '<span class="muted">никој</span>'}</div></div>
      <h3>Овој месец</h3><table class="list"><tr><th>Вработен</th><th class="r">Одработено</th><th class="r">Според распоред</th><th class="r">Прекувремено</th><th>Доцнења</th><th>Отсуства</th><th></th></tr>
      ${a.sheet.filter((u) => u.workedMin || u.scheduledMin).map((u) => `<tr><td><b>${esc(u.name)}</b></td><td class="r">${hm(u.workedMin)}</td><td class="r">${hm(u.scheduledMin)}</td><td class="r">${u.overtimeMin ? hm(u.overtimeMin) : '—'}</td>
        <td class="small">${u.late.map((l) => `${l.date.slice(8)}.${l.date.slice(5, 7)} (+${l.minutes}м)`).join(', ') || '—'}</td><td class="small" style="color:var(--bad)">${u.absent.map((x) => `${x.date.slice(8)}.${x.date.slice(5, 7)}`).join(', ') || '—'}</td>
        <td class="r"><button class="btn s" data-hist="${u.userId}">Детали</button></td></tr>`).join('') || '<tr><td class="muted">Нема записи овој месец.</td></tr>'}</table>
      <p class="muted small">Вработените се штиклираат со скенирање на QR кодот од таблетот со својот телефон (кодот се менува на 30 секунди и бара да се биде во објектот), или со телефон и PIN на таблетот. Не се чуваат лица, слики ни координати, туку само „во објект: да“. Исправките остануваат во историјата.</p>`;
    main.onclick = async (e) => {
      if (e.target.id === 'kiosk') return kioskDialog(a.devices);
      const uid = e.target.closest('[data-hist]')?.dataset.hist;
      if (uid) historyDialog(a.sheet.find((u) => u.userId === Number(uid)));
    };
  }
  async function historyDialog(u) {
    const ev = await api(`/api/attendance/${u.userId}/history`);
    const corrected = new Set(ev.filter((x) => x.corrects_id).map((x) => x.corrects_id));
    const M = { qr: 'QR', kiosk: 'таблет', manager: 'исправка' };
    modal(`<h2>${esc(u.name)}</h2><table class="list">${ev.map((x) => `<tr style="${corrected.has(x.id) || x.kind === 'void' ? 'text-decoration:line-through;opacity:.55' : ''}"><td>${new Date(x.ts).toLocaleString('mk-MK', { hourCycle: 'h23' })}</td>
      <td><b>${x.kind === 'in' ? 'Влез' : x.kind === 'out' ? 'Излез' : 'Поништено'}</b></td><td class="small">${M[x.method]}${x.on_site === 1 ? ' · во објект' : ''}${x.reason ? ` · ${esc(x.by_name)}: ${esc(x.reason)}` : ''}</td>
      <td class="r">${!corrected.has(x.id) && x.method !== 'manager' ? `<button class="btn s" data-fix="${x.id}:${x.kind}">Исправи</button>` : ''}</td></tr>`).join('')}</table>
      <h3>Додади запис</h3><div class="grid3"><div><select id="ck"><option value="in">Влез</option><option value="out">Излез</option></select></div><div><input id="ct" type="datetime-local"></div><div><input id="cr" placeholder="Причина (задолжително)"></div></div>
      <div class="acts" style="margin-top:10px"><button class="btn p" id="cadd">Додади</button><button class="btn" data-mclose>Затвори</button></div>`, async (e) => {
      try {
        const fx = e.target.closest('[data-fix]')?.dataset.fix;
        if (fx) {
          const [id, kind] = fx.split(':');
          const when = prompt('Точно време (ЧЧ:ММ), или „поништи“:');
          if (!when) return;
          const reason = prompt('Причина за исправката:');
          if (!reason) return;
          const orig = ev.find((x) => x.id === Number(id));
          let ts = orig.ts, k = kind;
          if (/^поништи/i.test(when)) k = 'void';
          else { const [hh, mm] = when.split(':').map(Number); const d = new Date(orig.ts); d.setHours(hh, mm, 0, 0); ts = d.getTime(); }
          await api('/api/attendance/correct', { userId: u.userId, kind: k, ts, correctsId: Number(id), reason });
          closeModal(); return render();
        }
        if (e.target.id === 'cadd') { await api('/api/attendance/correct', { userId: u.userId, kind: $('#ck').value, ts: new Date($('#ct').value).getTime(), reason: $('#cr').value }); closeModal(); render(); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    });
  }
  function kioskDialog(devices) {
    modal(`<h2>Таблет за влез</h2><p class="small">Поставете таблет на ѕид кај влезот. Тој прикажува QR код што се менува на 30 секунди и тастатура за PIN.</p>
      <table class="list">${devices.map((d) => `<tr style="${d.active ? '' : 'opacity:.5'}"><td>${esc(d.name)}</td><td class="small muted">${d.last_seen ? `последно ${new Date(d.last_seen).toLocaleString('mk-MK', { hourCycle: 'h23' })}` : 'не е поврзан'}</td><td class="r">${d.active ? `<button class="btn s d" data-rev="${d.id}">Одземи</button>` : 'одземен'}</td></tr>`).join('')}</table>
      <div class="row" style="margin-top:10px"><input id="kn" placeholder="Име (пр. Влез сала)"><button class="btn p" id="kadd">Нов таблет</button></div><div id="kout"></div>
      <div class="acts" style="margin-top:10px"><button class="btn" data-mclose>Затвори</button></div>`, async (e) => {
      const rv = e.target.closest('[data-rev]')?.dataset.rev;
      if (rv) { await api(`/api/devices/${rv}`, {}, 'DELETE'); closeModal(); return; }
      if (e.target.id === 'kadd') {
        const r = await api('/api/devices', { name: $('#kn').value || 'Таблет' });
        const url = `${location.origin}/kiosk#${r.token}`;
        $('#kout').innerHTML = `<div class="alertbox" style="border-color:var(--ok)">Отворете ја оваа адреса на таблетот (се прикажува само сега):<br><code style="word-break:break-all">${esc(url)}</code><br><a class="btn s" target="_blank" href="${esc(url)}">Отвори</a></div>`;
      }
    });
  }

  // ================= reports (module 17) =================
  let period = 'today';
  async function viewReports(main) {
    const d = await api(`/api/reports/dashboard?period=${period}`);
    const P = [['today', 'Денес'], ['yesterday', 'Вчера'], ['week', 'Неделава'], ['month', 'Месецов']];
    const chg = (c) => (c == null ? '' : `<span style="color:${c >= 0 ? 'var(--ok)' : 'var(--bad)'};font-weight:700">${c > 0 ? '▲' : c < 0 ? '▼' : ''} ${Math.abs(c)}%</span>`);
    const CH = { waiter: 'Келнер', qr: 'QR', wolt: 'Wolt', glovo: 'Glovo' };
    const bar = (v, max) => `<div style="height:6px;border-radius:3px;background:var(--accent);width:${max ? Math.max(2, v / max * 100) : 0}%"></div>`;
    main.innerHTML = `<div class="row wrap" style="margin-bottom:10px"><div class="cats">${P.map(([k, l]) => `<button data-p="${k}" class="${period === k ? 'on' : ''}">${l}</button>`).join('')}</div><span class="grow"></span>
      ${can('reports') ? '<button class="btn" id="sum">Извештај за смена →</button>' : ''}</div>
      <div class="cards">
        <div class="card"><div class="muted small">Промет${d.top ? '' : ' (мои маси)'}</div><div class="v">${den(d.current.revenue)}</div><div class="small">${chg(d.change)} <span class="muted">vs ${den(d.previous.revenue)}</span></div></div>
        <div class="card"><div class="muted small">Сметки · просек</div><div class="v">${d.current.bills}</div><div class="small muted">${den(d.current.avg)} просечна</div></div>
        <div class="card"><div class="muted small">Готовина / картичка</div><div class="v" style="font-size:18px">${den(d.current.cash)}<br>${den(d.current.card)}</div>${d.current.platform ? `<div class="small muted">достава ${den(d.current.platform)}</div>` : ''}</div>
        <div class="card"><div class="muted small">Бакшиш</div><div class="v">${den(d.current.tips)}</div></div>
        ${d.voids ? `<div class="card"><div class="muted small">Сторна · отпис</div><div class="v" style="font-size:18px;color:${d.voids.value ? 'var(--bad)' : 'inherit'}">${den(d.voids.value)}</div><div class="small muted">отпис ${den(Math.round(d.waste.value))} (${d.waste.pctOfRevenue}%)${d.waste.free ? ` · бесплатно ${den(Math.round(d.waste.free))}` : ''}</div></div>` : ''}
        ${d.labour ? `<div class="card"><div class="muted small">Трошок за персонал</div><div class="v">${d.labour.cost ? `${d.labour.pctOfRevenue}%` : '—'}</div><div class="small muted">${d.labour.cost ? den(d.labour.cost) : 'нема објавени смени'}${d.labour.missingRates ? ` · ${d.labour.missingRates} смени без цена/час` : ''}</div></div>` : ''}
      </div>
      ${d.alerts?.length ? `<h3>Аларми</h3><div>${d.alerts.map((a) => `<div class="alertbox" style="${a.severity === 'info' ? 'border-color:var(--line);background:var(--panel)' : ''}">${esc(a.title)} <span class="muted small">${new Date(a.ts).toLocaleString('mk-MK', { hourCycle: 'h23' })}</span></div>`).join('')}<button class="btn s" id="seen">Означи ги како видени</button></div>` : ''}
      ${d.top ? `<div class="grid2" style="margin-top:12px"><div class="card"><b>Најпродавани</b><table class="list" style="margin-top:6px">${d.top.map((t) => `<tr><td>${esc(t.name)}${bar(t.revenue, d.top[0].revenue)}</td><td class="r">${t.qty}×</td><td class="r">${den(t.revenue)}</td>${t.margin !== undefined ? `<td class="r small">${t.margin == null ? '' : `${t.margin}%`}</td>` : ''}</tr>`).join('')}</table></div>
        <div class="card"><b>Најслаби</b><table class="list" style="margin-top:6px">${d.bottom.map((t) => `<tr><td>${esc(t.name)}</td><td class="r">${t.qty}×</td><td class="r">${den(t.revenue)}</td></tr>`).join('')}</table></div>
        <div class="card"><b>По келнер</b><table class="list" style="margin-top:6px">${d.byWaiter.map((w) => `<tr><td>${esc(w.name)}${bar(w.revenue, d.byWaiter[0]?.revenue)}</td><td class="r">${den(w.revenue)}</td><td class="r small muted">${den(d.tipsByWaiter.find((t) => t.name === w.name)?.tips || 0)} бакшиш</td></tr>`).join('')}</table></div>
        <div class="card"><b>По канал и смена</b><table class="list" style="margin-top:6px">${d.byChannel.map((c) => `<tr><td>${CH[c.channel] || esc(c.channel)}</td><td class="r">${den(c.revenue)}</td><td class="r small muted">${c.commission ? `провизија ${den(c.commission)}` : ''}</td></tr>`).join('')}
          ${d.byShift.map((s) => `<tr><td class="muted">Смена ${esc(s.shift)}</td><td class="r">${den(s.revenue)}</td><td></td></tr>`).join('')}</table></div>
        ${d.happyHour ? `<div class="card"><b>Happy hour vs нормално</b><table class="list" style="margin-top:6px"><tr><td>Со попуст</td><td class="r">${den(d.happyHour.promo.revenue)}</td><td class="r">${d.happyHour.promo.qty}×</td><td class="r">${d.happyHour.promo.margin ?? '—'}%</td></tr>
          <tr><td>Редовна цена</td><td class="r">${den(d.happyHour.normal.revenue)}</td><td class="r">${d.happyHour.normal.qty}×</td><td class="r">${d.happyHour.normal.margin ?? '—'}%</td></tr></table></div>` : ''}
      </div>` : ''}
      ${can('reports') ? `<h3 style="margin-top:16px">Извоз за сметководител (CSV)</h3><div class="row wrap"><input type="date" id="ef" value="${new Date(d.from).toLocaleDateString('sv-SE')}" style="width:auto"><input type="date" id="et" value="${new Date().toLocaleDateString('sv-SE')}" style="width:auto">
        ${[['payments', 'Наплати'], ['sales', 'Продажба'], ['vat', 'ДДВ'], ['receipts', 'Влезни фактури'], ['waste', 'Отпис']].map(([k, l]) => `<button class="btn s" data-csv="${k}">${l}</button>`).join('')}<button class="btn s" onclick="window.print()">PDF (печати)</button></div>` : ''}`;
    main.onclick = async (e) => {
      const p = e.target.closest('[data-p]')?.dataset.p;
      if (p) { period = p; return render(); }
      const c = e.target.closest('[data-csv]')?.dataset.csv;
      if (c) { const from = new Date(`${$('#ef').value}T00:00`).getTime(), to = new Date(`${$('#et').value}T00:00`).getTime() + 86400_000; location.href = `/api/reports/export?type=${c}&from=${from}&to=${to}`; return; }
      try {
        if (e.target.id === 'seen') { await api('/api/alerts/seen', { ids: d.alerts.map((a) => a.id) }); return render(); }
        if (e.target.id === 'sum') { const m = await api('/api/reports/shift-summary', {}); h.sendDialog(m, () => render()); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }

  // ================= extra settings =================
  async function settingsExtra(el) {
    const s = await api('/api/settings');
    el.innerHTML = `<h2 style="margin-top:22px">Правила и граници</h2><div class="card">
      <div class="grid3"><div><label class="f">Целна маржа %</label><input data-k="targetMargin" type="number" value="${s.targetMargin}"></div><div><label class="f">Аларм кога маржата е под %</label><input data-k="marginAlert" type="number" value="${s.marginAlert}"></div><div><label class="f">Аларм за скок на набавна цена %</label><input data-k="priceJumpAlert" type="number" value="${s.priceJumpAlert}"></div></div>
      <div class="grid3"><div><label class="f">Отпис над (ден.) бара менаџер</label><input data-k="wasteApprovalValue" type="number" value="${s.wasteApprovalValue}"></div><div><label class="f">Аларм за сторна над (ден./ден)</label><input data-k="voidAlertValue" type="number" value="${s.voidAlertValue}"></div><div><label class="f">Аларм за разлика во попис (ден.)</label><input data-k="countVarianceAlert" type="number" value="${s.countVarianceAlert}"></div></div>
      <div class="grid3"><div><label class="f">Резервација трае (мин)</label><input data-k="reservationMinutes" type="number" value="${s.reservationMinutes}"></div><div><label class="f">Чувај податоци за гости (дена)</label><input data-k="reservationRetentionDays" type="number" value="${s.reservationRetentionDays}"></div><div><label class="f">Маси по келнер</label><input data-k="tablesPerWaiter" type="number" value="${s.tablesPerWaiter}"></div></div>
      <div class="grid3"><div><label class="f">Резерва за нарачка (дена)</label><input data-k="coverDays" type="number" value="${s.coverDays}"></div><div><label class="f">Сигурносна залиха %</label><input data-k="safetyPct" type="number" value="${s.safetyPct}"></div><div><label class="f">Телефон на сопственикот</label><input data-k="ownerPhone" value="${esc(s.ownerPhone || '')}"></div></div></div>
      <h3>Персонал и работно време</h3><div class="card">
      <div class="alertbox" style="${s.law.verified ? 'border-color:var(--ok)' : ''}">⚖️ ${s.law.verified ? 'Границите се потврдени.' : 'Овие граници се претпоставка. Проверете ги со Законот за работни односи (и со колективниот договор) пред да се потпрете на нив.'}</div>
      <div class="grid3"><div><label class="f">Макс. часови неделно</label><input data-law="maxWeekHours" type="number" value="${s.law.maxWeekHours}"></div><div><label class="f">Макс. прекувремено неделно</label><input data-law="maxOvertimeWeek" type="number" value="${s.law.maxOvertimeWeek}"></div><div><label class="f">Макс. должина на смена (ч)</label><input data-law="maxShiftH" type="number" value="${s.law.maxShiftH}"></div></div>
      <div class="grid3"><div><label class="f">Мин. дневен одмор (ч)</label><input data-law="minDailyRestH" type="number" value="${s.law.minDailyRestH}"></div><div><label class="f">Мин. неделен одмор (ч)</label><input data-law="minWeeklyRestH" type="number" value="${s.law.minWeeklyRestH}"></div>
        <div><label class="row small" style="margin-top:30px"><input type="checkbox" data-law="verified" style="width:auto" ${s.law.verified ? 'checked' : ''}> Проверено со закон</label></div></div>
      <div class="grid3"><div><label class="f">Радиус за штиклирање (м)</label><input data-att="radiusM" type="number" value="${s.attendance.radiusM}"></div><div><label class="f">Толеранција за доцнење (мин)</label><input data-att="graceMin" type="number" value="${s.attendance.graceMin}"></div><div><label class="f">Чувај евиденција (месеци)</label><input data-att="retentionMonths" type="number" value="${s.attendance.retentionMonths}"></div></div>
      <label class="f">Јавни IP адреси на Wi-Fi во објектот (одвоени со запирка; алтернатива на GPS)</label><input data-att="allowedIps" value="${esc(s.attendance.allowedIps.join(', '))}"></div>
      <h3>Канали за достава</h3><div class="card"><table class="list"><tr><th>Код</th><th>Име</th><th>Провизија %</th><th>Тајна за вебхук</th></tr>
      ${s.channels.map((c, i) => `<tr><td><input data-ch="${i}:code" value="${esc(c.code)}" style="width:90px"></td><td><input data-ch="${i}:name" value="${esc(c.name)}"></td><td><input data-ch="${i}:commission" type="number" value="${c.commission}" style="width:80px"></td><td><input data-ch="${i}:secret" value="${esc(c.secret)}"></td></tr>`).join('')}</table>
      <p class="muted small">Вебхук: <code>POST ${location.origin}/api/hooks/delivery/&lt;код&gt;</code> со заглавие <code>X-Sala-Secret</code>; мени за синхронизација: <code>GET …/&lt;код&gt;/menu</code>. Фискален режим: <b>${esc(s.fiscalMode)}</b> · онлајн плаќање: <b>${s.onlinePayments ? 'вклучено' : 'исклучено'}</b>.</p></div>
      <div class="acts" style="margin-top:10px"><button class="btn p" id="ssave2">Зачувај правила</button></div>`;
    el.onclick = async (e) => {
      if (e.target.id !== 'ssave2') return;
      const body = { law: {}, attendance: {}, channels: s.channels.map((c) => ({ ...c })) };
      for (const i of el.querySelectorAll('[data-k]')) body[i.dataset.k] = i.type === 'number' ? Number(i.value) : i.value;
      for (const i of el.querySelectorAll('[data-law]')) body.law[i.dataset.law] = i.type === 'checkbox' ? i.checked : Number(i.value);
      for (const i of el.querySelectorAll('[data-att]')) body.attendance[i.dataset.att] = i.dataset.att === 'allowedIps' ? i.value.split(',').map((x) => x.trim()).filter(Boolean) : Number(i.value);
      for (const i of el.querySelectorAll('[data-ch]')) { const [n, k] = i.dataset.ch.split(':'); body.channels[n][k] = k === 'commission' ? Number(i.value) : i.value; }
      try { await api('/api/settings', body, 'PUT'); alertMsg('Зачувано ✓', { kind: 'ok' }); } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }

  // ================= my schedule + clock (every role) =================
  async function mySchedule(el) {
    const d = await api('/api/me/schedule');
    el.innerHTML = `<div class="card" style="max-width:640px;margin-top:12px"><h3 style="margin-top:0">Мои смени</h3>
      ${d.shifts.map((s) => `<div class="row" style="padding:6px 0;border-bottom:1px solid var(--line)"><b style="width:90px">${fmtDay(s.date)}</b><span class="grow">${time(s.start_ts)}–${time(s.end_ts)}</span>
        ${s.confirmed_at ? '<span class="chip">✓ потврдено</span>' : `<button class="btn s p" data-conf="${s.id}">Потврди</button>`}${s.start_ts > Date.now() ? ` <button class="btn s" data-swap="${s.id}">Замена</button>` : ''}</div>`).join('') || '<div class="muted">Нема објавени смени.</div>'}
      ${d.swaps.length ? `<h4>Барања за замена</h4>${d.swaps.map((s) => `<div class="row small">${esc(s.from_name)} → ${esc(s.to_name)}: ${fmtDay(s.date)} ${time(s.start_ts)} · ${s.status === 'pending' ? 'чека' : 'чека менаџер'}
        ${s.status === 'pending' && s.to_user === state.me.id ? `<button class="btn s p" data-sw="${s.id}:1">Прифати</button><button class="btn s d" data-sw="${s.id}:0">Одбиј</button>` : ''}</div>`).join('')}` : ''}
      ${d.clock ? `<div class="muted small" style="margin-top:8px">Овој месец: одработено ${hm(d.clock.workedMin)} од ${hm(d.clock.scheduledMin)} по распоред${d.clock.late.length ? ` · доцнења: ${d.clock.late.length}` : ''}</div>` : ''}</div>
      <div class="card" style="max-width:640px;margin-top:12px"><h3 style="margin-top:0">Достапност</h3><table class="list">${DAYS.map((x, i) => { const a = d.availability.find((z) => z.weekday === i); return `<tr><td>${x}</td><td><label class="row small"><input type="checkbox" data-av="${i}" style="width:auto" ${!a || a.available ? 'checked' : ''}> можам</label></td>
        <td><input type="time" data-from="${i}" value="${a?.from_time || ''}" style="width:auto"></td><td><input type="time" data-to="${i}" value="${a?.to_time || ''}" style="width:auto"></td></tr>`; }).join('')}</table>
        <button class="btn" id="avsave" style="margin-top:6px">Зачувај достапност</button>
        <h3>Одмор / боледување</h3><div class="grid3"><select id="abt"><option value="vacation">Одмор</option><option value="sick">Боледување</option><option value="other">Друго</option></select><input type="date" id="abf"><input type="date" id="abto"></div>
        <input id="abn" placeholder="Забелешка" style="margin-top:6px"><button class="btn" id="absave" style="margin-top:6px">Испрати барање</button>
        <div class="small muted" style="margin-top:6px">${d.absences.map((a) => `${a.from_date}–${a.to_date}: ${a.status === 'approved' ? '✓ одобрено' : a.status === 'rejected' ? '✕ одбиено' : 'чека'}`).join(' · ')}</div></div>`;
    el.onclick = async (e) => {
      try {
        const c = e.target.closest('[data-conf]')?.dataset.conf;
        if (c) { await api(`/api/me/shifts/${c}/confirm`, {}); return render(); }
        const sw = e.target.closest('[data-swap]')?.dataset.swap;
        if (sw) {
          return modal(`<h2>Замена на смена</h2><label class="f">Со кого?</label><select id="swto">${d.colleagues.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select>
            <p class="muted small">Колегата прво прифаќа, потоа менаџерот одобрува.</p><div class="acts"><button class="btn p" id="swgo">Испрати</button><button class="btn" data-mclose>Откажи</button></div>`, async (ev) => {
            if (ev.target.id !== 'swgo') return;
            await api(`/api/me/shifts/${sw}/swap`, { toUserId: Number($('#swto').value) }); closeModal(); render();
          });
        }
        const ans = e.target.closest('[data-sw]')?.dataset.sw;
        if (ans) { const [id, ok] = ans.split(':'); await api(`/api/swaps/${id}`, { accept: ok === '1' }); return render(); }
        if (e.target.id === 'avsave') {
          await api('/api/me/availability', { days: DAYS.map((_, i) => ({ weekday: i, available: $(`[data-av="${i}"]`).checked, from: $(`[data-from="${i}"]`).value, to: $(`[data-to="${i}"]`).value })) }, 'PUT');
          alertMsg('Зачувано ✓', { kind: 'ok' });
        }
        if (e.target.id === 'absave') { await api('/api/me/absences', { type: $('#abt').value, from: $('#abf').value, to: $('#abto').value || $('#abf').value, note: $('#abn').value }); alertMsg('Барањето е испратено', { kind: 'ok' }); render(); }
      } catch (err) { alertMsg(errMsg(err), { kind: 'bad' }); }
    };
  }
  /** Opened from the kiosk QR: /app#clock=CODE → clock in/out with location. */
  async function clockFromHash(code) {
    modal('<h2>Евиденција…</h2><div class="muted">Се проверува локацијата…</div>');
    const pos = await new Promise((resolve) => {
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition((p) => resolve(p.coords), () => resolve(null), { enableHighAccuracy: true, timeout: 8000 });
    });
    try {
      const r = await api('/api/clock', { code, lat: pos?.latitude, lng: pos?.longitude });
      modal(`<div style="text-align:center;padding:20px"><div style="font-size:56px">${r.kind === 'in' ? '👋' : '🏁'}</div><h2>${r.kind === 'in' ? 'Влез' : 'Излез'} · ${time(r.at)}</h2><div class="muted">${esc(state.me.name)}</div>
        <button class="btn p" data-mclose style="margin-top:14px">Во ред</button></div>`);
    } catch (err) {
      const msg = { code_expired: 'Кодот истече. Скенирајте го повторно.', not_on_site: 'Не сте во објектот (или локацијата е исклучена). Вклучете локација или поврзете се на Wi-Fi на објектот.' }[err.message] || errMsg(err);
      modal(`<h2>Не успеа</h2><p>${esc(msg)}</p><button class="btn" data-mclose>Затвори</button>`);
    }
  }

  return { viewShifts, viewAttendance, viewReports, settingsExtra, mySchedule, clockFromHash };
}

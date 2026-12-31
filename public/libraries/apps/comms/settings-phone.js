/* public/libraries/apps/comms/settings-phone.js
 *
 * Communications' settings, the phone: My phone, Numbers (with the teams that answer them) and Calls. The frame, saving
 * and the controls are settings.js. A number's page is the call itself, top to bottom: what a caller hears, who rings,
 * and what happens when nobody picks up. Until something is changed there it follows the company's defaults, which is
 * what it shows. What is stored has not changed (public/v1/comms/phone/contracts.ts).
 */
(function(root){
  'use strict';
  const S = root.FirstMateCommsSettings;
  if (!S || S.phoneReady) return;
  S.phoneReady = true;
  const { t, esc, clean, object, array, clone, fa, row, group, sw, toggle, seg, input, words, fold, part, button, chip, empty, phoneText, phoneValue, initials, locale } = S.kit;
  const manages = () => { try { return root.Portal.util?.mayUse?.('manage_communications|manage_company_settings') !== false; } catch (_) { return true; } };
  const voice = (ctx) => ctx.can('comms.voice'), hub = (ctx) => ctx.can('apps.comms');
  const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) { return 'America/Los_Angeles'; } };
  const WEEK = () => ({ timezone:zone(), business_hours:[1, 2, 3, 4, 5].map((day) => ({ day, open:'08:00', close:'17:00' })), holidays:[] });

  async function phone(ctx){
    const [data, status] = await Promise.all([ctx.read('phone', () => ctx.phone()), ctx.read('voice', () => ctx.request('voice/status'))]);
    ctx.data.phone = data; ctx.data.voice = status;
    return data;
  }
  S.phone = phone;
  const company = (ctx) => object(ctx.data.voice?.settings);
  const officeHours = (ctx) => { const now = company(ctx); return array(now.business_hours).length ? { timezone:now.timezone, business_hours:now.business_hours, holidays:array(now.holidays) } : WEEK(); };

  S.officeHours = officeHours;

  // ---- My phone ----------------------------------------------------------------------------------------------------------------
  const PERSONAL = { power_dial:{ enabled:false, numbers:[], strategy:'round_robin', daily_limit:100, cooldown_seconds:60, skip_high_risk:true }, voicemail_drop:{ enabled:false, media_id:'', scope:'power_dial' }, schedule:null, voicemail_greeting:'', voicemail_media_id:'', available:true, notifications:{ missed_calls:true, voicemail:true, texts:true, push:true }, revision:0 };
  const personalOf = (data) => { const saved = object(data), out = { ...clone(PERSONAL), ...clone(saved) }; for (const key of ['power_dial', 'voicemail_drop', 'notifications']) out[key] = { ...PERSONAL[key], ...object(saved[key]) }; return Object.fromEntries(Object.keys(PERSONAL).map((key) => [key, out[key]])); };
  const mine = (ctx) => array(ctx.data.phone.lines).filter((line) => line.can_use !== false && line.status === 'active');
  function me(ctx){
    const which = ctx.doc('phone:me', () => ({
      value:personalOf(ctx.data.phone.personal), read:async () => { ctx.fresh('phone'); return personalOf((await phone(ctx)).personal); },
      write:async (value) => { const saved = (await ctx.phone('/personal', value, 'PUT')).personal; ctx.data.phone.personal = saved; return { revision:saved.revision }; },
      valid:(value) => value.voicemail_drop.enabled && !value.voicemail_drop.media_id ? t('set_drop_first', 'Record the message first') : value.power_dial.enabled && !value.power_dial.numbers.length ? t('set_pool_first', 'Choose at least one number') : ''
    }));
    which.shown = () => officeHours(ctx);
    return which;
  }
  S.define({
    id:'me', mine:true, icon:'fa-user', title:() => t('set_me', 'My phone'), find:'voicemail greeting phone setup personal availability notifications',
    allowed:(ctx) => hub(ctx) && (ctx.can('comms.sms') || voice(ctx)), load:phone,
    draw(ctx){
      const which = me(ctx), lines = mine(ctx), calls = voice(ctx), from = clean(ctx.data.phone.default_number), line = lines.find((one) => one.phone_number === from) || lines[0];
      const said = which.get();
      const number = lines.length ? row({ label:calls ? t('set_from', 'Call and text from') : t('set_from_text', 'Text from'), control:lines.length > 1 ? `<button type="button" class="fmst-pick" data-act="from"><span>${esc(line.label === line.phone_number ? phoneText(line.phone_number) : `${line.label}  ${phoneText(line.phone_number)}`)}</span>${fa('fa-chevron-down')}</button>` : `<span class="fmst-value">${esc(phoneText(line.phone_number))}</span>` }) : '';
      const tell = `${calls ? toggle('notifications.missed_calls', t('set_missed', 'Missed calls'), { icon:'fa-phone-slash' }) + toggle('notifications.voicemail', t('set_voicemail', 'Voicemail'), { icon:'fa-voicemail' }) : ''}${ctx.can('comms.sms') ? toggle('notifications.texts', t('set_texts', 'Texts'), { icon:'fa-message' }) : ''}${toggle('notifications.push', t('set_push', 'Also on my phone'), { icon:'fa-mobile-screen-button' })}`;
      const html = `<div data-doc="phone:me">
        ${calls ? group('', `${toggle('available', t('set_available', 'Take calls'))}${fold('available', `<div class="fmst-block"><label class="fmst-label">${esc(t('set_when', 'When'))}</label>${part('hours', 'schedule', { inherit:t('set_office_hours', 'Office hours'), own:t('set_my_hours', 'My hours') })}</div>`)}${number}`) : group('', number || row({ icon:'fa-phone', label:t('set_no_number', 'No number yet') }))}
        ${group(t('set_tell_me', 'Tell me about'), tell)}
        ${calls ? group(t('set_my_greeting', 'My voicemail greeting'), `<div class="fmst-block">${part('greeting', 'voicemail_greeting', { media:'voicemail_media_id', placeholder:t('set_greeting_hint', 'You reached Sam at Ridge Roofing. Leave a message and I will call you back.') })}</div>`, { tip:t('set_my_greeting_tip', 'For a number that is only yours') }) : ''}
        ${calls ? group(t('set_calling_out', 'When I call out'), `${toggle('voicemail_drop.enabled', t('set_drop', 'Leave my recorded message on voicemail'), { icon:'fa-voicemail' })}${fold('voicemail_drop.enabled', `<div class="fmst-block">${part('greeting', 'voicemail_drop.media_id', { media:'voicemail_drop.media_id', only:'recording' })}${seg('voicemail_drop.scope', [['power_dial', t('set_drop_lists', 'Call lists')], ['all_outbound', t('set_drop_all', 'Every call')]], t('set_drop_use', 'Use it on'))}</div>`)}
          ${lines.length > 1 || said.power_dial.enabled ? `${toggle('power_dial.enabled', t('set_pool', 'Take turns between numbers on call lists'), { icon:'fa-shuffle' })}${fold('power_dial.enabled', `<div class="fmst-block"><div class="fmst-ticks">${lines.map((one) => `<label class="fmst-tick"><input type="checkbox" data-pool value="${esc(one.phone_number)}" ${said.power_dial.numbers.includes(one.phone_number) ? 'checked' : ''}><span>${esc(one.label === one.phone_number ? '' : one.label)} ${esc(phoneText(one.phone_number))}</span></label>`).join('')}</div>${input('power_dial.daily_limit', { type:'number', label:t('set_pool_limit', 'Calls a day from each number'), before:t('set_at_most', 'At most'), after:t('set_calls_each', 'calls a day each'), width:'250px', attrs:'min="1" max="1000"' })}</div>`)}` : ''}`) : ''}</div>`;
      return { html, ready:(view) => view.addEventListener('change', (event) => { if (event.target.dataset.pool === undefined) return; event.stopPropagation(); which.set('power_dial.numbers', [...view.querySelectorAll('[data-pool]:checked')].map((box) => box.value)); }) };
    },
    changed(ctx, which, path, view){
      // Turned on with nothing chosen: every number takes its turn.
      if (path === 'power_dial.enabled' && which.get(path) && !which.get('power_dial.numbers').length) { which.set('power_dial.numbers', mine(ctx).map((one) => one.phone_number)); view.querySelectorAll('[data-pool]').forEach((box) => { box.checked = true; }); }
    },
    act(ctx, act, hit){
      if (act !== 'from') return;
      const now = clean(ctx.data.phone.default_number) || mine(ctx)[0]?.phone_number;
      ctx.menu(hit, mine(ctx).map((one) => ({ id:one.phone_number, label:one.label, note:phoneText(one.phone_number), icon:'fa-phone', on:one.phone_number === now })), async (item) => {
        ctx.data.phone.default_number = item.id; hit.querySelector('span').textContent = `${item.label}  ${item.note}`; ctx.say('saving');
        try { await ctx.request('voice/default-number', { phone_number:item.id }, 'PUT'); ctx.say('saved'); } catch (error) { ctx.say('failed', error.message); }
      });
    }
  });

  // ---- Numbers and teams -----------------------------------------------------------------------------------------------------------
  const ROUTING = (ctx) => { const now = company(ctx), after = now.fallback === 'forward' && now.overflow_number ? { kind:'forward', id:'', number:now.overflow_number, message:'' } : { kind:'voicemail', id:'', number:'', message:'' }; return { schedule:null, strategy:now.routing || 'longest_idle', ring_seconds:now.ring_seconds || 25, max_wait_seconds:now.max_wait_seconds || 60, max_queue:20, open:{ kind:'ring', id:'', number:'', message:'' }, closed:after, unanswered:clone(after), greeting:now.greeting || '', voicemail_greeting:now.voicemail_greeting || '', closed_greeting:'', voicemail_media_id:'', closed_media_id:'', menu:[] }; };
  /** An own greeting for when closed is one that says something. */
  const flowView = (value, ctx) => { const routing = { ...ROUTING(ctx), ...object(value.routing) }; return { ...value, routing, asks:routing.open?.kind === 'menu', closed_own:!!(value.closed_own ?? (routing.closed_greeting || routing.closed_media_id)) }; };
  const keepFlow = (ctx) => (draft, path) => { if ((path.startsWith('routing') || path === 'closed_own') && !draft.routing) draft.routing = ROUTING(ctx); };
  const cleanRouting = (value) => { if (!value) return null; const out = { ...value }; if (!clean(out.voicemail_greeting)) out.voicemail_greeting = 'Please leave a message after the tone.'; out.menu = array(out.menu).filter((one) => clean(one.label)); return out; };
  const flowBody = ({ closed_own, ...body }) => { body.routing = cleanRouting(body.routing); if (closed_own === false && body.routing) { body.routing.closed_greeting = ''; body.routing.closed_media_id = ''; } return body; };
  const menuReady = (value) => value.routing?.open?.kind === 'menu' && !array(value.routing.menu).some((one) => clean(one.label)) ? t('set_menu_first', 'Add at least one choice to the menu') : '';
  function lineDoc(ctx, number){
    const line = () => array(ctx.data.phone.lines).find((one) => one.phone_number === number);
    const of = (one) => { const now = object(one?.config); return { label:clean(now.label || one?.label), user_ids:array(now.user_ids), group_id:clean(now.group_id), department_ids:array(now.department_ids), routing:now.routing ? clone(now.routing) : null, messaging:now.messaging || null, tracking:object(now.tracking), revision:Number(now.revision) || 0 }; };
    const which = ctx.doc(`phone:line:${number}`, () => ({
      value:of(line()), view:(value) => flowView(value, ctx), before:keepFlow(ctx), valid:menuReady,
      read:async () => { ctx.fresh('phone'); await phone(ctx); return of(line()); },
      write:async (value) => { const body = flowBody(value); const saved = (await ctx.phone(`/lines/${encodeURIComponent(number)}`, { ...body, label:clean(body.label) || number, routing:body.routing }, 'PUT')).line, row_ = line(); if (row_) { row_.config = saved; row_.label = saved.label; } return { revision:saved.revision }; }
    }));
    which.shown = (path) => path === 'routing.schedule' ? officeHours(ctx) : undefined;
    return which;
  }
  function teamDoc(ctx, id){
    const team = () => array(ctx.data.phone.groups).find((one) => one.id === id);
    const of = (one) => ({ label:clean(one?.label), user_ids:array(one?.user_ids), department_ids:array(one?.department_ids), routing:one?.routing ? clone(one.routing) : ROUTING(ctx), revision:Number(one?.revision) || 0 });
    const which = ctx.doc(`phone:team:${id}`, () => ({
      value:of(team()), view:(value) => flowView(value, ctx), before:keepFlow(ctx),
      valid:(value) => !clean(value.label) ? t('set_team_name_first', 'Give the team a name') : !value.user_ids.length ? t('set_team_people_first', 'Add the people who answer') : menuReady(value),
      read:async () => { ctx.fresh('phone'); await phone(ctx); return of(team()); },
      write:async (value) => { const body = flowBody(value); const saved = (await ctx.phone(`/groups/${encodeURIComponent(id)}`, { ...body, routing:body.routing }, 'PUT')).group, all = ctx.data.phone.groups, at = all.findIndex((one) => one.id === id); if (at >= 0) all[at] = { ...saved, id }; else all.push({ ...saved, id }); return { revision:saved.revision }; }
    }));
    which.shown = (path) => path === 'routing.schedule' ? officeHours(ctx) : undefined;
    return which;
  }
  const step = (icon, label, inner, attrs = '') => `<li class="fmst-step" ${attrs}><span class="fmst-step-icon">${fa(icon)}</span><div><b>${esc(label)}</b><div class="fmst-step-body">${inner}</div></div></li>`;
  /** The call, from hello to voicemail. */
  function callFlow(ctx, { who, not = '' }){
    const kinds = ['voicemail', 'forward', 'announcement', 'group', 'user'];
    return group(t('set_when_calls', 'When someone calls'), `<ol class="fmst-flow">
      ${step('fa-comment-dots', t('set_they_hear', 'They hear'), words('routing.greeting', { label:t('set_they_hear', 'They hear'), placeholder:t('set_nothing_ring', 'Nothing, it just rings') }))}
      ${step('fa-grip', t('set_menu', 'Menu'), `<label class="fmst-inline">${`<span class="fmst-switch"><input type="checkbox" role="switch" data-menu-on aria-label="${esc(t('set_menu', 'Menu'))}"><span></span></span>`}<span>${esc(t('set_menu_say', '“Press 1 for sales”'))}</span></label><div class="fmst-fold" data-when="asks"><div data-menu></div></div>`)}
      <div class="fmst-fold fmst-flow-part" data-when="!asks"><div>${step('fa-bell', t('set_rings', 'Rings'), `${who}<div class="fmst-inline wrap">${seg('routing.strategy', [['simultaneous', t('set_ring_all', 'Everyone at once')], ['longest_idle|round_robin', t('set_ring_turns', 'Take turns')], ['sequential', t('set_ring_order', 'In order')]], t('set_rings', 'Rings'))}${input('routing.max_wait_seconds', { type:'number', label:t('set_ring_for', 'Ring for'), before:t('set_for', 'for'), after:t('set_seconds', 'seconds'), width:'148px', attrs:'min="10" max="600"' })}</div>`)}</div></div>
      ${step('fa-phone-slash', t('set_no_answer', 'No answer'), part('target', 'routing.unanswered', { kinds, not }))}
      ${step('fa-moon', t('set_closed_word', 'Closed'), `${part('hours', 'routing.schedule', { inherit:t('set_office_hours', 'Office hours'), own:t('set_other_hours', 'Its own hours') })}${part('target', 'routing.closed', { kinds, not })}`)}
      ${step('fa-voicemail', t('set_voicemail', 'Voicemail'), `${part('greeting', 'routing.voicemail_greeting', { media:'routing.voicemail_media_id' })}<label class="fmst-inline">${sw('closed_own', t('set_closed_greeting', 'Something else when closed'))}<span>${esc(t('set_closed_greeting', 'Something else when closed'))}</span></label>${fold('closed_own', part('greeting', 'routing.closed_greeting', { media:'routing.closed_media_id' }))}`)}</ol>`, { attrs:'data-flow' });
  }
  /** The choices of the menu: a key, what it is for, and where it goes. */
  function menuRows(ctx, which, view){
    const place = view.querySelector('[data-menu]'), on = view.querySelector('[data-menu-on]');
    if (!place) return;
    on.checked = which.get('asks');
    const list = () => array(which.get('routing.menu'));
    const free = () => ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].find((digit) => !list().some((one) => one.digit === digit));
    const draw = () => {
      place.innerHTML = `${list().map((one, index) => `<div class="fmst-key" data-key="${index}"><kbd>${esc(one.digit)}</kbd><span class="fmst-input"><input value="${esc(one.label)}" maxlength="100" data-key-label aria-label="${esc(t('set_menu_label', 'What {digit} is for', { digit:one.digit }))}" placeholder="${esc(t('set_menu_hint', 'Sales'))}"></span><div class="fmst-part" data-part="target" data-path-of="routing.menu.${index}.target" data-options="${esc(JSON.stringify({ kinds:['ring', 'group', 'user', 'forward', 'voicemail', 'announcement'] }))}"></div><button type="button" class="fmst-x" data-key-off aria-label="${esc(t('set_remove', 'Remove'))}">${fa('fa-xmark')}</button></div>`).join('')}${free() ? `<button type="button" class="fmst-btn quiet" data-key-add>${fa('fa-plus')}${esc(t('set_menu_add', 'Add a choice'))}</button>` : ''}`;
      ctx.wire(place);
    };
    draw();
    on.addEventListener('change', () => { const next = on.checked; if (next && !list().length) { which.set('routing.menu', [{ digit:'1', label:'', target:{ kind:'ring', id:'', number:'', message:'' } }], { soon:true }); draw(); } which.set('routing.open', { ...object(which.get('routing.open')), kind:next ? 'menu' : 'ring', id:'' }, { soon:true }); ctx.fill(view); if (next) requestAnimationFrame(() => place.querySelector('input')?.focus()); });
    place.addEventListener('input', (event) => { if (event.target.dataset.keyLabel === undefined) return; event.stopPropagation(); const at = Number(event.target.closest('[data-key]').dataset.key); which.set(`routing.menu`, list().map((one, index) => index === at ? { ...one, label:event.target.value } : one), { soon:true }); });
    place.addEventListener('change', (event) => { if (event.target.dataset.keyLabel !== undefined) { event.stopPropagation(); void which.flush(); } });
    place.addEventListener('click', (event) => {
      const off = event.target.closest('[data-key-off]'), add = event.target.closest('[data-key-add]');
      if (off) { const at = Number(off.closest('[data-key]').dataset.key), rest = list().filter((_, index) => index !== at); which.set('routing.menu', rest); if (!rest.length) { on.checked = false; which.set('routing.open', { ...object(which.get('routing.open')), kind:'ring', id:'' }); } draw(); ctx.fill(view); }
      if (add) { which.set('routing.menu', [...list(), { digit:free(), label:'', target:{ kind:'ring', id:'', number:'', message:'' } }], { soon:true }); draw(); place.querySelector('[data-key]:last-of-type input')?.focus(); }
    });
  }

  const textsOn = (ctx, number) => array(ctx.data.voice?.sms_numbers).some((one) => one.phone_number === number);
  const PORT = { local_draft:['', () => t('set_port_draft', 'Not started')], draft:['warn', () => t('set_port_details', 'Needs details')], submitted:['', () => t('set_port_sent', 'On its way')], 'in-process':['', () => t('set_port_sent', 'On its way')], ported:['ok', () => t('set_port_done', 'Moved')], cancelled:['', () => t('set_port_canceled', 'Canceled')], canceled:['', () => t('set_port_canceled', 'Canceled')], exception:['bad', () => t('set_port_problem', 'Needs a look')] };
  const portState = (port) => { const [tone, say] = PORT[clean(port.provider_status || port.status)] || PORT[clean(port.status)] || ['', () => clean(port.provider_status || port.status).replace(/[_-]+/g, ' ')]; return chip(say(), tone); };
  const price = (cost) => { const month = Number(object(cost).monthly_cost), first = Number(object(cost).upfront_cost), money = (value) => new Intl.NumberFormat(locale(), { style:'currency', currency:clean(object(cost).currency) || 'USD' }).format(value); return [Number.isFinite(month) ? t('set_month_price', '{price} a month', { price:money(month) }) : '', first ? t('set_once_price', '{price} once', { price:money(first) }) : ''].filter(Boolean).join(' + '); };
  const faces = (ctx, ids) => ids.length ? `<span class="fmst-faces">${ids.slice(0, 3).map((id) => `<span class="fmst-avatar" title="${esc(ctx.personName(id))}">${esc(initials(ctx.personName(id)))}</span>`).join('')}${ids.length > 3 ? `<span class="fmst-avatar">+${ids.length - 3}</span>` : ''}</span>` : '';

  S.define({
    id:'numbers', icon:'fa-phone', title:() => t('set_numbers', 'Numbers'), find:'phone numbers lines routing teams groups ring menu port transfer buy',
    allowed:(ctx) => hub(ctx) && manages() && (ctx.can('comms.sms') || voice(ctx)),
    async load(ctx){ await phone(ctx); ctx.data.ports = manages() ? await ctx.read('ports', () => ctx.phone('/ports')).catch(() => ({})) : {}; },
    draw(ctx, page){
      const [kind, ...rest] = page.split(':'), id = rest.join(':');
      if (kind === 'line') return linePage(ctx, id);
      if (kind === 'team') return teamPage(ctx, id);
      if (kind === 'port') return portPage(ctx, id);
      if (kind === 'new') return newPage(ctx);
      const lines = array(ctx.data.phone.lines), teams = ctx.teams(), ports = array(ctx.data.ports?.ports).filter((one) => !['ported', 'cancelled', 'canceled'].includes(clean(one.provider_status || one.status))), orders = array(ctx.data.ports?.orders).filter((one) => clean(one.status) !== 'active' && !lines.some((line) => line.phone_number === one.phone_number));
      const answered = (line) => { const now = object(line.config); return now.group_id ? ctx.teamName(now.group_id) : array(now.user_ids).length === 1 ? ctx.personName(now.user_ids[0]) : ''; };
      return `${group('', `${lines.map((line) => row({ tag:'button', icon:'fa-phone', label:line.label === line.phone_number ? phoneText(line.phone_number) : line.label, note:line.label === line.phone_number ? '' : phoneText(line.phone_number), attrs:`data-go="numbers|line:${esc(line.phone_number)}"`, chevron:true,
        control:`<span class="fmst-meta">${line.status !== 'active' ? chip(t('set_not_connected', 'Not connected'), 'warn') : ''}${ctx.can('comms.sms') && !textsOn(ctx, line.phone_number) ? chip(t('set_no_texts', 'No texts')) : ''}<em>${esc(answered(line))}</em>${object(line.config).group_id ? '' : faces(ctx, array(object(line.config).user_ids))}</span>` })).join('') || empty('fa-phone', t('set_no_numbers', 'No numbers yet'))}
        ${orders.map((one) => row({ icon:'fa-hourglass-half', label:phoneText(one.phone_number), control:button(t('set_check', 'Check'), `data-act="order" data-id="${esc(one.id)}"`) })).join('')}
        ${ports.map((one) => row({ tag:'button', icon:'fa-right-left', label:phoneText(one.phone_number), note:clean(one.label) === clean(one.phone_number) ? '' : one.label, attrs:`data-go="numbers|port:${esc(one.id)}"`, control:portState(one), chevron:true })).join('')}
        ${row({ tag:'button', icon:'fa-plus', label:t('set_add_number', 'Add a number'), attrs:'data-go="numbers|new:"', chevron:true })}`)}
        ${voice(ctx) ? group(t('set_teams', 'Teams'), `${teams.map((team) => row({ tag:'button', icon:'fa-users', label:team.label, attrs:`data-go="numbers|team:${esc(team.id)}"`, control:`<span class="fmst-meta">${faces(ctx, array(team.user_ids))}</span>`, chevron:true })).join('')}${row({ tag:'button', icon:'fa-plus', label:t('set_new_team', 'New team'), attrs:`data-go="numbers|team:${esc(root.crypto.randomUUID())}"`, chevron:true })}`, { tip:t('set_teams_tip', 'People who answer together, for a number or a menu choice') }) : ''}`;
    },
    async act(ctx, act, hit, view){
      const id = hit.dataset.id;
      const again = (...names) => ctx.again('phone', 'voice', 'ports', ...names);
      hit.disabled = true;
      try {
        if (act === 'order') { await ctx.phone(`/orders/${encodeURIComponent(id)}/refresh`, {}); again(); ctx.refresh(); }
        if (act === 'connect') ctx.confirm(hit, t('set_connect_sure', 'Move its calls here?'), async () => { try { await ctx.request('voice/numbers', { phone_number:id, label:array(ctx.data.phone.lines).find((one) => one.phone_number === id)?.label, confirm_routing_change:true }); again(); ctx.refresh(); } catch (error) { ctx.say('failed', error.message); } });
        if (act === 'texts-on') { ctx.say('saving'); await ctx.phone(`/lines/${encodeURIComponent(id)}/sms`, { profile_id:hit.dataset.profile }); ctx.say('saved'); again(); ctx.refresh(); }
        if (act === 'team-off') ctx.confirm(hit, t('set_delete_sure', 'Delete it?'), async () => { try { await ctx.phone(`/groups/${encodeURIComponent(id)}`, undefined, 'DELETE'); again(); ctx.go('numbers'); } catch (error) { ctx.say('failed', error.message); } });
        if (act === 'find') { const code = clean(view.querySelector('[data-area]').value).replace(/\D/g, ''), place = view.querySelector('[data-found]'); if (code.length !== 3) { ctx.say('wait', t('set_area_wrong', 'Enter a three digit area code.')); return; } place.innerHTML = `<div class="fmst-wait">${fa('fa-circle-notch fa-spin')}</div>`; const found = array((await ctx.phone(`/numbers/search?area_code=${code}`)).numbers); place.innerHTML = found.map((one, index) => row({ label:phoneText(one.phone_number), note:price(one.cost_information), control:button(t('set_get', 'Get'), `data-act="buy" data-index="${index}"`) })).join('') || empty('fa-phone-slash', t('set_none_found', 'Nothing found')); ctx.data.found = found; }
        if (act === 'buy') { const one = ctx.data.found[Number(hit.dataset.index)]; ctx.confirm(hit, t('set_buy_sure', 'Buy it: {price}?', { price:price(one.cost_information) }), async () => { ctx.say('saving'); try { await ctx.phone('/numbers/purchase', { phone_number:one.phone_number, accepted_cost:one.cost_information, operation_id:root.crypto.randomUUID(), label:one.phone_number }); ctx.say('saved'); again(); ctx.go('numbers'); } catch (error) { ctx.say('failed', error.message); } }); }
        if (act === 'bring') { const field = view.querySelector('[data-bring]'), number = phoneValue(field.value); if (!number) { ctx.say('wait', t('set_number_wrong', 'Enter the whole phone number.')); field.focus(); return; } const made = (await ctx.phone('/ports', { phone_number:number, label:number, operation_id:root.crypto.randomUUID() })).port; again(); ctx.go('numbers', `port:${made.id}`); }
        if (['start', 'confirm', 'cancel', 'refresh'].includes(act)) { const run = async () => { ctx.say('saving'); try { await ctx.phone(`/ports/${encodeURIComponent(id)}/${act}`, { confirmed:true }); ctx.say('saved'); again(); ctx.refresh(); } catch (error) { ctx.say('failed', error.message); } }; if (['confirm', 'cancel'].includes(act)) ctx.confirm(hit, act === 'confirm' ? t('set_port_sure', 'Move the number now?') : t('set_port_cancel_sure', 'Cancel the move?'), run); else await run(); }
        if (act === 'port-save') await savePort(ctx, id, view);
      } catch (error) { ctx.say('failed', error.message); if (act === 'find') view.querySelector('[data-found]').innerHTML = ''; } finally { if (hit.isConnected) hit.disabled = false; }
    }
  });

  function linePage(ctx, number){
    const line = array(ctx.data.phone.lines).find((one) => one.phone_number === number);
    if (!line) return empty('fa-phone-slash', t('set_no_line', 'This number is no longer here.'));
    const which = lineDoc(ctx, number), calls = voice(ctx), teams = ctx.teams(), texts = textsOn(ctx, number), ready = array(ctx.data.phone.sms_profiles).find((one) => /active|approved|verified/i.test(`${one.status} ${one.campaign_status}`));
    const who = part('people', 'user_ids', { everyone:t('set_everyone', 'Everyone'), add:t('set_add_person', 'Add person'), ordered:'routing.strategy=sequential' });
    const answer = teams.length ? `<div class="fmst-block"><label class="fmst-label">${esc(t('set_answers', 'Who answers'))}</label><div class="fmst-inline wrap"><span class="fmst-seg" role="radiogroup"><button type="button" role="radio" data-team-on="0" aria-checked="${!which.get('group_id')}">${esc(t('set_people', 'People'))}</button><button type="button" role="radio" data-team-on="1" aria-checked="${!!which.get('group_id')}">${esc(t('set_team', 'A team'))}</button></span><span data-team-pick></span></div>${calls ? '' : fold('!group_id', who)}</div>` : calls ? '' : `<div class="fmst-block"><label class="fmst-label">${esc(t('set_who_uses', 'Who uses it'))}</label>${who}</div>`;
    return {
      title:line.label === number ? phoneText(number) : line.label,
      html:`<div data-doc="phone:line:${esc(number)}">${group('', `${row({ label:t('set_name', 'Name'), control:input('label', { label:t('set_name', 'Name'), width:'min(260px,60%)', attrs:'maxlength="100" data-needed' }) })}${row({ label:t('set_number', 'Number'), control:`<span class="fmst-value">${esc(phoneText(number))}</span>` })}
        ${calls && line.status !== 'active' ? row({ label:t('set_calls', 'Calls'), control:button(t('set_connect', 'Connect'), `data-act="connect" data-id="${esc(number)}"`, { tone:'primary' }) }) : ''}
        ${ctx.can('comms.sms') ? row({ label:t('set_texts', 'Texts'), control:texts ? chip(t('set_on', 'On'), 'ok') : ready && ctx.data.phone.carrier_writes ? button(t('set_turn_on', 'Turn on'), `data-act="texts-on" data-id="${esc(number)}" data-profile="${esc(ready.id)}"`) : button(t('set_set_up', 'Set up'), 'data-go="texts"') }) : ''}${answer}`)}
        ${calls ? `<div class="fmst-fold bare" data-when="!group_id"><div>${callFlow(ctx, { who })}</div></div>` : ''}</div>`,
      ready(view){
        const pick = view.querySelector('[data-team-pick]');
        const team = () => { if (!pick) return; const id = which.get('group_id'); pick.innerHTML = id ? `<button type="button" class="fmst-pick">${fa('fa-users')}<span>${esc(ctx.teamName(id))}</span>${fa('fa-chevron-down')}</button> <button type="button" class="fmst-btn quiet" data-go="numbers|team:${esc(id)}">${esc(t('set_open_team', 'Open'))}</button>` : ''; };
        team();
        view.addEventListener('click', (event) => {
          const on = event.target.closest('[data-team-on]'), open = event.target.closest('[data-team-pick] .fmst-pick');
          if (on) { const next = on.dataset.teamOn === '1' ? which.get('group_id') || teams[0].id : ''; which.set('group_id', next); view.querySelectorAll('[data-team-on]').forEach((one) => one.setAttribute('aria-checked', String((one.dataset.teamOn === '1') === !!next))); team(); ctx.fill(view); }
          if (open) ctx.menu(open, teams.map((one) => ({ id:one.id, label:one.label, icon:'fa-users', on:one.id === which.get('group_id') })), (item) => { which.set('group_id', item.id); team(); });
        });
        menuRows(ctx, which, view);
      }
    };
  }
  function teamPage(ctx, id){
    const which = teamDoc(ctx, id), made = ctx.teams().some((one) => one.id === id);
    return {
      title:which.get('label') || t('set_new_team', 'New team'),
      html:`<div data-doc="phone:team:${esc(id)}">${group('', row({ label:t('set_name', 'Name'), control:input('label', { label:t('set_name', 'Name'), placeholder:t('set_menu_hint', 'Sales'), width:'min(260px,60%)', attrs:`maxlength="100" ${made ? 'data-needed' : 'data-first'}` }) }))}
        ${callFlow(ctx, { not:id, who:part('people', 'user_ids', { add:t('set_add_person', 'Add person'), ordered:'routing.strategy=sequential' }) })}
        ${made ? `<div class="fmst-foot">${button(t('set_delete_team', 'Delete team'), `data-act="team-off" data-id="${esc(id)}"`, { icon:'fa-trash', tone:'quiet danger' })}</div>` : ''}</div>`,
      ready(view){ menuRows(ctx, which, view); if (!made) view.querySelector('[data-first]')?.focus({ preventScroll:true }); }
    };
  }
  function newPage(ctx){
    const writes = ctx.data.phone.carrier_writes === true;
    return { title:t('set_add_number', 'Add a number'), html:`${group(t('set_new_number', 'Get a new number'), `<div class="fmst-block"><div class="fmst-inline"><span class="fmst-input" style="width:150px"><input data-area inputmode="numeric" maxlength="3" placeholder="${esc(t('set_area', 'Area code'))}" aria-label="${esc(t('set_area', 'Area code'))}"></span>${button(t('kit_search', 'Search'), `data-act="find" ${writes ? '' : 'disabled'}`, { icon:'fa-magnifying-glass' })}</div>${writes ? '' : `<p class="fmst-note">${esc(t('set_no_buying', 'Numbers cannot be bought on a test system.'))}</p>`}</div><div data-found></div>`)}
      ${group(t('set_bring', 'Bring a number you have'), `<div class="fmst-block"><div class="fmst-inline"><span class="fmst-input" style="width:190px"><input data-bring type="tel" placeholder="(555) 555-0123" aria-label="${esc(t('set_number', 'Number'))}"></span>${button(t('set_next', 'Next'), 'data-act="bring"')}</div><p class="fmst-note">${esc(t('set_keep_carrier', 'Keep your old phone company until it has moved.'))}</p></div>`)}`,
      ready(view){ view.addEventListener('keydown', (event) => { if (event.key !== 'Enter') return; const to = event.target.dataset.area !== undefined ? 'find' : event.target.dataset.bring !== undefined ? 'bring' : ''; if (to) { event.preventDefault(); view.querySelector(`[data-act=${to}]`).click(); } }); } };
  }

  // ---- Moving a number here -------------------------------------------------------------------------------------------------------------
  const ACCOUNT = () => [['entity_name', t('set_port_name', 'Name on the account')], ['auth_person_name', t('set_port_person', 'Who may approve it')], ['billing_phone_number', t('set_port_billing', 'Billing phone number'), 'tel'], ['account_number', t('set_port_account', 'Account number')], ['pin_passcode', t('set_port_pin', 'Transfer PIN'), 'password']];
  const ADDRESS = () => [['street_address', t('set_port_street', 'Street')], ['locality', t('set_port_city', 'City')], ['administrative_area', t('set_port_state', 'State')], ['postal_code', t('set_port_zip', 'ZIP code')]];
  function portPage(ctx, id){
    const port = array(ctx.data.ports?.ports).find((one) => one.id === id);
    if (!port) return empty('fa-right-left', t('set_no_port', 'This move is no longer here.'));
    const writes = ctx.data.ports?.carrier_writes === true, started = clean(port.status) !== 'local_draft', off = writes ? '' : 'disabled';
    const field = ([name, label, type = 'text']) => `<label class="fmst-field"><span>${esc(label)}</span><span class="fmst-input"><input name="${name}" type="${type}" autocomplete="off" ${started ? off : 'disabled'}></span></label>`;
    return { title:phoneText(port.phone_number), html:`${group('', `${row({ label:t('set_state', 'Status'), control:`${portState(port)}${started ? button(t('set_check', 'Check'), `data-act="refresh" data-id="${esc(id)}" ${off}`) : ''}` })}${started ? '' : row({ label:t('set_port_begin', 'Start the move'), note:writes ? '' : t('set_no_moving', 'Numbers cannot be moved on a test system.'), control:button(t('set_start', 'Start'), `data-act="start" data-id="${esc(id)}" ${off}`, { tone:'primary' }) })}`)}
      ${started ? `${group(t('set_port_old', 'Your account with the old phone company'), `<div class="fmst-block fmst-grid" data-port>${ACCOUNT().map(field).join('')}${ADDRESS().map(field).join('')}</div><div class="fmst-block">${button(t('set_send', 'Send'), `data-act="port-save" data-id="${esc(id)}" ${off}`, { tone:'primary' })}</div>`)}
      ${group(t('set_port_papers', 'Papers'), [['invoice', t('set_port_bill', 'A recent bill')], ['loa', t('set_port_letter', 'Signed letter of authorization')]].map(([kind, label]) => row({ icon:'fa-file-lines', label, control:`<label class="fmst-btn ${writes ? '' : 'off'}">${fa('fa-arrow-up-from-bracket')}${esc(t('set_upload', 'Upload'))}<input type="file" accept=".pdf,image/*" data-paper="${kind}" hidden ${off}></label>` })).join(''))}
      <div class="fmst-foot">${button(t('set_port_move', 'Move the number'), `data-act="confirm" data-id="${esc(id)}" ${off}`, { tone:'primary' })}${button(t('set_port_cancel', 'Cancel the move'), `data-act="cancel" data-id="${esc(id)}" ${off}`, { tone:'quiet danger' })}</div>` : ''}`,
      ready(view){ view.addEventListener('change', async (event) => { const kind = event.target.dataset.paper, file = event.target.files?.[0]; if (!kind || !file) return; event.stopPropagation(); if (file.size > 8 * 1024 * 1024) { ctx.say('failed', t('set_paper_large', 'Choose a file up to 8 MB.')); return; } ctx.say('saving'); try { const data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(file); }); await ctx.phone(`/ports/${encodeURIComponent(id)}/documents`, { kind, filename:file.name, file:data }); ctx.say('saved'); event.target.closest('.fmst-row').querySelector('.fmst-row-icon').innerHTML = fa('fa-circle-check'); } catch (error) { ctx.say('failed', error.message); } }); } };
  }
  async function savePort(ctx, id, view){
    const at = (name) => clean(view.querySelector(`[data-port] [name=${name}]`)?.value), missing = [...ACCOUNT(), ...ADDRESS()].find(([name]) => name !== 'pin_passcode' && !at(name));
    if (missing) { ctx.say('wait', t('set_fill_in', 'Fill in: {field}', { field:missing[1] })); view.querySelector(`[name=${missing[0]}]`).focus(); return; }
    ctx.say('saving');
    await ctx.phone(`/ports/${encodeURIComponent(id)}/details`, { end_user:{ admin:{ ...Object.fromEntries(ACCOUNT().map(([name]) => [name, at(name)])), billing_phone_number:phoneValue(at('billing_phone_number')) || at('billing_phone_number') }, location:{ ...Object.fromEntries(ADDRESS().map(([name]) => [name, at(name)])), extended_address:'', country_code:'US' } }, messaging:{ enable_messaging:true } }, 'PUT');
    ctx.say('saved'); ctx.again('ports'); ctx.refresh();
  }

  // ---- Calls ---------------------------------------------------------------------------------------------------------------------------------
  function callsDoc(ctx){
    const which = ctx.doc('voice:settings', () => ({
      value:clone(company(ctx)),
      // A recording needs the company's word that it checked the rules, and calling needs the address for 911: until then what was switched on waits here.
      view:(value) => ({ ...value, hours:value.hours || { timezone:value.timezone, business_hours:array(value.business_hours), holidays:array(value.holidays) }, records:!!(value.recording_enabled || value.voicemail_transcription_enabled || value.asks_recording), daily_spend_limit:String(Number(value.daily_spend_limit) || 0) }),
      before:(draft, path) => { if (path === 'hours') delete draft.hours; },
      valid:(value) => { if ((value.recording_enabled || value.voicemail_transcription_enabled) && !value.recording_policy_confirmed) return t('set_record_first', 'Tick the box about recording first'); if (value.enabled && !clean(value.service_location)) return t('set_911_first', 'Enter the address for 911 first'); return ''; },
      read:async () => { ctx.fresh('voice'); return clone(object((await ctx.read('voice', () => ctx.request('voice/status'))).settings)); },
      write:async (value) => { const { hours, records, asks_recording, id, ...body } = value; if (hours) Object.assign(body, hours); if (!body.recording_enabled) body.transcription_enabled = false; const saved = (await ctx.request('voice/settings', body, 'PUT')).settings; ctx.data.voice.settings = saved; return { ...(hours || {}), hours:undefined, transcription_enabled:saved.transcription_enabled, revision:saved.revision }; }
    }));
    return which;
  }
  S.define({
    id:'calls', icon:'fa-headset', title:() => t('set_calls', 'Calls'), find:'calling voice business hours recording transcription 911 emergency spending limit', allowed:(ctx) => hub(ctx) && voice(ctx) && manages(), load:phone,
    draw(ctx){
      const which = callsDoc(ctx), on = which.get('enabled'), numbers = array(ctx.data.phone.lines).some((line) => line.status === 'active');
      const address = `<div class="fmst-block"><label class="fmst-label" for="fmst-911">${esc(t('set_911', 'Address for 911'))}</label><span class="fmst-input"><input id="fmst-911" type="text" data-path="service_location" data-as="text" maxlength="1000" autocomplete="street-address" placeholder="${esc(t('set_911_hint', '120 Main St, Dallas, TX 75201'))}"></span><p class="fmst-note">${esc(t('set_911_note', 'Help is sent here when someone calls 911 from FirstMate.'))}</p></div>`;
      return `<div data-doc="voice:settings">
        ${on ? group('', `${toggle('enabled', t('set_calling', 'Calls in FirstMate'))}${fold('enabled', address)}`) : group(t('set_calling', 'Calls in FirstMate'), `${address}<div class="fmst-block">${numbers ? button(t('set_turn_on', 'Turn on'), 'data-act="calling"', { tone:'primary' }) : button(t('set_add_number', 'Add a number'), 'data-go="numbers|new:"', { tone:'primary' })}</div>`)}
        ${group(t('set_office_hours', 'Office hours'), `<div class="fmst-block">${part('hours', 'hours')}</div>`)}
        ${group(t('set_recordings', 'Recordings'), `${toggle('recording_enabled', t('set_record_calls', 'Record calls'), { icon:'fa-circle-dot' })}${fold('recording_enabled', `<div class="fmst-block"><label class="fmst-label">${esc(t('set_ask_first', 'Ask the customer first'))}</label>${words('disclosure', { label:t('set_ask_first', 'Ask the customer first') })}</div>${toggle('transcription_enabled', t('set_write_calls', 'Write out what was said'))}`)}
          ${toggle('voicemail_transcription_enabled', t('set_write_voicemail', 'Write out voicemail'), { icon:'fa-voicemail' })}
          ${fold('records', `<div class="fmst-block"><label class="fmst-tick"><input type="checkbox" data-path="recording_policy_confirmed" data-as="bool"><span>${esc(t('set_record_rules', 'We checked the rules on recording calls where we work'))}</span></label></div>${row({ label:t('set_keep', 'Keep recordings for'), control:input('recording_retention_days', { type:'number', label:t('set_keep', 'Keep recordings for'), after:t('set_days', 'days'), width:'120px', attrs:'min="1" max="365"' }) })}`)}`)}
        ${group(t('set_after_call', 'After a call'), `${toggle('require_disposition', t('set_need_outcome', 'Choose how it went before the next call'))}${row({ label:t('set_breather', 'Time before the next one rings'), control:input('wrap_up_seconds', { type:'number', label:t('set_breather', 'Time before the next one rings'), after:t('set_seconds', 'seconds'), width:'130px', attrs:'min="0" max="300"' }) })}`)}
        ${group(t('set_limits', 'Limits'), `${row({ label:t('set_spend', 'Spend on calls a day'), control:input('daily_spend_limit', { as:'money', label:t('set_spend', 'Spend on calls a day'), before:'$', width:'110px', attrs:'inputmode="decimal"' }) })}${row({ label:t('set_at_once', 'Calls at the same time'), control:input('max_concurrent_calls', { type:'number', label:t('set_at_once', 'Calls at the same time'), width:'80px', attrs:'min="1" max="25"' }) })}${row({ label:t('set_per_day', 'Calls a day'), control:input('daily_call_limit', { type:'number', label:t('set_per_day', 'Calls a day'), width:'100px', attrs:'min="1" max="10000"' }) })}${row({ label:t('set_longest', 'Longest call'), control:input('max_call_minutes', { type:'number', label:t('set_longest', 'Longest call'), after:t('set_minutes', 'minutes'), width:'130px', attrs:'min="1" max="180"' }) })}`)}</div>`;
    },
    changed(ctx, which, path, view){
      if (path === 'recording_enabled' || path === 'voicemail_transcription_enabled') { ctx.fill(view); if (which.get(path) && !which.get('recording_policy_confirmed')) requestAnimationFrame(() => view.querySelector('[data-path=recording_policy_confirmed]').focus({ preventScroll:true })); }
      if (path === 'enabled' && !which.get(path)) ctx.refresh();
    },
    async act(ctx, act, hit, view){
      if (act !== 'calling') return;
      const which = callsDoc(ctx), field = view.querySelector('[data-path=service_location]'), address = clean(field.value);
      if (!address) { ctx.say('wait', t('set_911_first', 'Enter the address for 911 first')); field.focus(); return; }
      hit.disabled = true;
      which.set('service_location', address, { soon:true }); which.set('emergency_policy_confirmed', true, { soon:true }); which.set('enabled', true, { soon:true });
      if (await which.flush()) { ctx.again('voice'); ctx.refresh(); } else { which.set('enabled', false, { soon:true }); if (hit.isConnected) hit.disabled = false; }
    }
  });
})(window);

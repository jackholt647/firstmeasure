/* public/libraries/apps/settings/notifications.js
 *
 * Settings › Notifications, on the settings kit (docs/architecture/settings.md): what a person is told and how, when it is
 * quiet, and, for who runs the company, what new people start with. The assistant in the top bar changes the same things.
 * What is stored: a yes or no per notification and way of telling (preferences), and the person's own rules (rules).
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || root.FirstMateNotificationSettings) return;
  const { esc, clean, object, array, fa, row, group, toggle, input, fold, flips, pick, button, chip, empty, menu } = K;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('settings', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const api = () => root.PlatformAPI.notifications;
  const mine = (ctx) => ctx.data.rules.permissions?.personal !== false && ctx.data.preferences.permissions?.personal !== false;
  const runs = (ctx) => object(ctx.data?.rules?.permissions || ctx.options.rules?.permissions).organization === true;

  // ---- What there is to be told about -------------------------------------------------------------------------------------
  const KINDS = () => [['general', t('nt_general', 'General')], ['messaging', t('nt_messages', 'Messages')], ['workflows', t('nt_work', 'Work')], ['documents', t('m_5d7c7ad6033624', 'Documents')], ['custom', t('nt_mine', 'Added by you')]];
  /** The ways beside the two in the row. In the bell and its count only mean something while it shows in the app. */
  const WAYS = () => [['in_app_bell', t('nt_bell', 'In the bell')], ['in_app_badge', t('nt_badge', 'Counts as unread')], ['email', t('nt_email', 'Email')], ['sms', t('nt_text', 'Text')], ['toast', t('nt_toast', 'Pops up')], ['celebration', t('nt_confetti', 'Confetti')]];
  const SURFACES = ['in_app', 'push', 'email', 'sms', 'celebration', 'toast', 'audio', 'in_app_sound', 'in_app_badge', 'in_app_bell'];
  /** A template's {{project.customer_name}} is "Customer" here: what fills it belongs to each notification. */
  const plain = (value) => clean(value).replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, field) => field.trim().split('.').pop().replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/\bname$/i, '').trim() || 'item').replace(/\s+/g, ' ').trim().replace(/^./, (letter) => letter.toUpperCase());

  function groupsOf(answer){
    const found = new Map(), own = new Set(array(answer.custom_keys)), on = (key) => ['in_app', 'push', 'email', 'sms', 'celebration', 'toast', 'audio'].some((way) => answer.preferences?.[way]?.[key] === true);
    const give = (id, kind, label, one) => { if (!found.has(id)) found.set(id, { id, kind, label, list:[] }); found.get(id).list.push(one); };
    for (const from of array(answer.catalog)) {
      const list = array(from.definitions).filter((one) => !one.personal_removed && !(from.kind === 'app' && one.event && !own.has(one.key) && !on(one.key)));
      for (const raw of list) {
        const one = { ...raw, label:plain(raw.label), description:plain(raw.description), legacy_custom:from.id === 'custom-automations' };
        if (from.kind === 'custom' || one.key.startsWith('event.')) { give(`custom:${one.group_id || 'other'}`, 'custom', one.group_label || t('nt_other', 'Other'), one); continue; }
        const kind = from.id.startsWith('scope.') || from.kind === 'workflow' || ['flows', 'scopes'].includes(one.tab) ? 'workflows' : one.tab || (['messages', 'mentions'].includes(one.key) ? 'messaging' : 'general');
        // An app with one notification of its own name is a row, not a group.
        if (kind !== 'workflows' && list.length === 1) give(`${kind}:rest`, kind, KINDS().find(([id]) => id === kind)?.[1] || from.label, one); else give(`${kind}:${from.id}`, kind, from.label, one);
      }
    }
    return [...found.values()];
  }

  // ---- What was changed waits here until the server has it ------------------------------------------------------------------
  function saver(ctx){
    if (ctx.data.saver) return ctx.data.saver;
    const waiting = Object.fromEntries(SURFACES.map((way) => [way, {}])), any = () => SURFACES.some((way) => Object.keys(waiting[way]).length);
    const me = { error:'', busy:false, flush, any, set(way, key, value){ (ctx.data.preferences.preferences[way] ||= {})[key] = value; waiting[way][key] = value; void flush(); } };
    async function flush(){
      if (me.busy || !any()) return true;
      me.busy = true; me.error = ''; ctx.told(me, 'saving');
      while (any()) {
        const sent = Object.fromEntries(SURFACES.map((way) => [way, { ...waiting[way] }]));
        for (const way of SURFACES) waiting[way] = {};
        try { await api().savePreferences(ctx.org, { ...sent, custom_keys:[...new Set([...Object.keys(sent.in_app), ...Object.keys(sent.push)].filter((key) => key.startsWith('event.')))] }, ctx.branch); }
        catch (error) { for (const way of SURFACES) waiting[way] = { ...sent[way], ...waiting[way] }; me.error = clean(error?.message) || 'x'; break; }
      }
      me.busy = false;
      ctx.told(me, me.error ? 'failed' : 'saved', me.error);
      if (!me.error) root.PlatformNotifications?.load?.(ctx.org, { branchId:ctx.branch, includeDismissed:true, silent:true })?.catch?.(() => {});
      return !me.error;
    }
    return (ctx.data.saver = me);
  }
  async function reread(ctx){
    const [preferences, rules] = await Promise.all([api().preferences(ctx.org, ctx.branch), api().rules(ctx.org)]);
    // What is still on its way stays as it was chosen.
    if (ctx.data.saver?.any() || ctx.data.saver?.busy) return false;
    const same = JSON.stringify([preferences, rules]) === JSON.stringify([ctx.data.preferences, ctx.data.rules]);
    ctx.data.preferences = preferences; ctx.data.rules = rules;
    return !same;
  }

  const app = K.create({ id:'notifications', kept:['defaults'], icon:'fa-bell', title:() => t('m_5a9115e4033cb3', 'Notifications'),
    context(ctx, options){ ctx.data.preferences = options.preferences; ctx.data.rules = options.rules; ctx.data.defaults = options.defaults; ctx.data.kind = 'all'; ctx.data.find = ''; ctx.data.open = new Set(); } });

  // ---- Notifications --------------------------------------------------------------------------------------------------------
  const modeOf = (kept, key) => (!kept.in_app?.[key] ? 'off' : kept.in_app_sound?.[key] === false ? 'silent' : 'loud');
  const LOCKS = () => [['unlocked', t('nt_free', 'Their choice')], ['removal', t('nt_keep', 'Cannot be removed')], ['full', t('nt_locked', 'Locked')]];

  function rowOf(ctx, one){
    const kept = ctx.data.preferences.preferences, key = esc(one.key), mode = modeOf(kept, one.key), fixed = one.editable === false || !mine(ctx), off = fixed ? 'disabled' : '', open = ctx.data.open.has(one.key);
    const rules = array(ctx.data.rules.rules).filter((rule) => rule.id === one.rule_id || (!rule.subscribe && (rule.event === one.event || rule.event === '*') && (!rule.notification_key || rule.notification_key === one.key)));
    const said = one.rule_id || rules.length ? rules.map((rule) => (rule.enabled === false ? `${t('nt_paused', 'Paused')}: ` : '') + rule.intent).join(' · ') || one.description : '';
    const gone = one.removable !== false && mine(ctx) && (one.personal || one.rule_id || one.key.startsWith('event.') || one.legacy_custom);
    return `<div class="nts-row${open ? ' open' : ''}" data-key="${key}">
      <span class="fmst-row-text"${said ? '' : ` data-fm-tooltip="${esc(one.description)}"`}><b>${esc(one.label)}${one.lock_mode && one.lock_mode !== 'unlocked' ? ` <i class="fa-solid fa-lock nts-lock" role="img" aria-label="${esc(LOCKS().find(([id]) => id === one.lock_mode)?.[1])}" data-fm-tooltip="${esc(LOCKS().find(([id]) => id === one.lock_mode)?.[1])}"></i>` : ''}</b>${said ? `<small>${esc(said)}</small>` : ''}</span>
      <span class="fmst-seg is-icons" role="radiogroup" aria-label="${esc(one.label)}: ${esc(t('m_ac1052388993fc', 'In app'))}">${[['off', 'fa-bell-slash', t('nt_off', 'Off')], ['silent', 'fa-bell', t('nt_silent', 'In the app')], ['loud', 'fa-volume-high', t('nt_loud', 'In the app, with sound')]].map(([id, icon, label]) => `<button type="button" role="radio" data-mode="${id}" aria-checked="${mode === id}" aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}" ${off}>${fa(icon)}</button>`).join('')}</span>
      <label class="fmst-switch"><input type="checkbox" role="switch" data-way="push" ${kept.push?.[one.key] ? 'checked' : ''} ${off} aria-label="${esc(one.label)}: ${esc(t('m_beeb4b3fee68a1', 'Push'))}"><span></span></label>
      <button type="button" class="fmst-x nts-more" data-more aria-expanded="${open}" aria-label="${esc(t('nt_more', 'More'))}: ${esc(one.label)}">${fa('fa-chevron-down')}</button>
      <div class="fmst-fold${open ? ' open' : ''}"${open ? '' : ' inert'}><div><div class="nts-ways">
        <span class="fmst-flips">${WAYS().map(([way, label]) => `<button type="button" class="fmst-choice" data-way="${way}" aria-pressed="${!!kept[way]?.[one.key]}" ${off || (way.startsWith('in_app_') && mode === 'off' ? 'disabled' : '')}>${esc(label)}</button>`).join('')}</span>
        ${runs(ctx) ? `<span class="fmst-inline wrap"><span class="fmst-label">${esc(t('nt_for_everyone', 'For everyone'))}</span><span class="fmst-seg" role="radiogroup" aria-label="${esc(t('nt_for_everyone', 'For everyone'))}">${LOCKS().map(([id, label]) => `<button type="button" role="radio" data-lock="${id}" aria-checked="${(one.lock_mode || 'unlocked') === id}">${esc(label)}</button>`).join('')}</span></span>` : ''}
        ${gone ? button(t('nt_remove', 'Remove'), 'data-remove', { icon:'fa-trash', tone:'quiet danger' }) : ''}</div></div></div></div>`;
  }
  function listOf(ctx){
    const say = ctx.data.find.toLowerCase(), kind = ctx.data.kind, order = KINDS().map(([id]) => id);
    const shown = groupsOf(ctx.data.preferences).filter((one) => say || kind === 'all' || one.kind === kind).map((one) => ({ ...one, list:one.list.filter((item) => `${one.label} ${item.label} ${item.description}`.toLowerCase().includes(say)) })).filter((one) => one.list.length).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    if (!shown.length) return say ? empty('fa-magnifying-glass', t('nt_none_found', 'Nothing with that name')) : empty('fa-bell', t('nt_none', 'Nothing here yet'), mine(ctx) ? button(t('nt_add', 'Add notification'), 'data-act="add"', { tone:'primary' }) : '');
    return shown.map((one) => `<section class="fmst-group nts-group" data-group="${esc(one.id)}"><header><h3>${esc(one.label)}</h3><span aria-hidden="true">${esc(t('m_ac1052388993fc', 'In app'))}</span><span aria-hidden="true">${esc(t('m_beeb4b3fee68a1', 'Push'))}</span></header><div class="fmst-card">${one.list.map((item) => rowOf(ctx, item)).join('')}</div></section>`).join('');
  }

  app.define({
    id:'list', icon:'fa-bell', title:() => t('m_5a9115e4033cb3', 'Notifications'), find:'alerts push email text sound bell badge confetti',
    draw(ctx, sub){
      if (sub === 'new') return adding(ctx);
      const has = new Set(groupsOf(ctx.data.preferences).map((one) => one.kind)), kinds = [['all', t('nt_all', 'All')], ...KINDS().filter(([id]) => has.has(id))], phone = root.PlatformPush?.available?.();
      if (!kinds.some(([id]) => id === ctx.data.kind)) ctx.data.kind = 'all';
      return { tools:mine(ctx) ? button(t('nt_add_short', 'Add'), `data-act="add" aria-label="${esc(t('nt_add', 'Add notification'))}"`, { icon:'fa-plus', tone:'primary' }) : '',
        html:`${phone ? group('', row({ icon:'fa-mobile-screen-button', label:t('nt_this_phone', 'Push on this phone'), control:`${button(t('nt_turn_on', 'Turn on'), 'data-act="phone" data-to="enable"')}${button(t('nt_turn_off', 'Turn off'), 'data-act="phone" data-to="disable"', { tone:'quiet' })}` })) : ''}
        <div class="nts-bar"><span class="fmst-seg" role="radiogroup" aria-label="${esc(t('m_17663ddda6cb68', 'Notification groups'))}">${kinds.map(([id, label]) => `<button type="button" role="radio" data-kind="${id}" aria-checked="${ctx.data.kind === id}">${esc(label)}</button>`).join('')}</span>
          <label class="fmst-input nts-find">${fa('fa-magnifying-glass')}<input type="search" data-find value="${esc(ctx.data.find)}" aria-label="${esc(t('nt_find', 'Search notifications'))}" placeholder="${esc(t('nt_find_short', 'Search'))}"></label></div>
        <div data-list>${listOf(ctx)}</div>`,
        ready:(view) => listReady(ctx, view) };
    },
    act(ctx, act, hit){
      if (act === 'add') { ctx.go('list', 'new'); return; }
      if (act === 'create') { void create(ctx, hit); return; }
      if (act === 'phone') void phone(ctx, hit);
    }
  });

  async function phone(ctx, hit){
    hit.disabled = true;
    try { const answer = await root.PlatformPush[hit.dataset.to](); if (hit.dataset.to === 'disable') ctx.say('wait', t('nt_phone_off', 'Push is off on this phone')); else if (answer?.granted) ctx.say('wait', t('nt_phone_on', 'Push is on on this phone')); else ctx.say('wait', answer?.reason || t('nt_phone_settings', 'Allow notifications in your phone settings.')); }
    catch (error) { ctx.say('failed', error?.message); }
    hit.disabled = false;
  }

  function listReady(ctx, view){
    const list = view.querySelector('[data-list]'), keep = saver(ctx), definition = (key) => groupsOf(ctx.data.preferences).flatMap((one) => one.list).find((one) => one.key === key);
    const draw = () => { list.innerHTML = listOf(ctx); };
    /** One row again, with what is open and focused as it was. */
    const again = (at) => { const one = definition(at.dataset.key), had = at.contains(document.activeElement) ? [...at.querySelectorAll('button,input')].indexOf(document.activeElement) : -1; at.outerHTML = rowOf(ctx, one); if (had >= 0) list.querySelector(`[data-key="${CSS.escape(one.key)}"]`)?.querySelectorAll('button,input')[had]?.focus({ preventScroll:true }); };
    const work = async (at, run) => { try { ctx.say('saving'); await run(); await reread(ctx); ctx.say('saved'); draw(); } catch (error) { ctx.say('failed', error?.message); } };
    view.addEventListener('click', (event) => {
      const hit = event.target.closest('button'), at = hit?.closest('[data-key]'), key = at?.dataset.key;
      if (!hit) return;
      if (hit.dataset.kind) { ctx.data.kind = hit.dataset.kind; hit.parentElement.querySelectorAll('button').forEach((one) => one.setAttribute('aria-checked', String(one === hit))); draw(); view.scrollTop = 0; return; }
      if (!at) return;
      if (hit.dataset.more !== undefined) { const open = !ctx.data.open.has(key); if (open) ctx.data.open.add(key); else ctx.data.open.delete(key); at.classList.toggle('open', open); hit.setAttribute('aria-expanded', String(open)); const more = at.querySelector('.fmst-fold'); more.classList.toggle('open', open); more.inert = !open; return; }
      if (hit.dataset.mode) { const mode = hit.dataset.mode; keep.set('in_app', key, mode !== 'off'); if (mode !== 'off') { keep.set('in_app_sound', key, mode === 'loud'); keep.set('audio', key, mode === 'loud'); } again(at); return; }
      if (hit.dataset.way) { keep.set(hit.dataset.way, key, hit.getAttribute('aria-pressed') !== 'true'); again(at); return; }
      const one = definition(key);
      if (hit.dataset.lock) { if (hit.getAttribute('aria-checked') !== 'true') void work(at, () => api().saveLock(ctx.org, { revision:ctx.data.rules.locks_revision || 0, key:one.rule_id ? `rule:${one.rule_id}` : key, mode:hit.dataset.lock }).then(() => { ctx.data.defaults = null; })); return; }
      if (hit.dataset.remove !== undefined) ctx.confirm(hit, t('nt_remove_sure', 'Remove it?'), () => work(at, () => { const rule = array(ctx.data.rules.rules).find((rule) => rule.id === one.rule_id); return rule ? api().deleteRule(ctx.org, rule.id, rule.revision) : api().removeRegistration(ctx.org, key); }));
    });
    view.addEventListener('change', (event) => { const way = event.target.dataset?.way; if (way && event.target.type === 'checkbox') keep.set(way, event.target.closest('[data-key]').dataset.key, event.target.checked); });
    view.querySelector('[data-find]').addEventListener('input', (event) => { ctx.data.find = clean(event.target.value); draw(); });
    // Changed elsewhere: by the assistant, or on another device.
    // Only the rows that differ are drawn again, so the place in the list and an open row stay (incremental-refresh.md).
    const patch = () => {
      const next = document.createElement('div'); next.innerHTML = listOf(ctx);
      const keys = (box) => [...box.querySelectorAll('[data-key]')], now = keys(list), then = keys(next);
      if (now.length !== then.length || now.some((one, at) => one.dataset.key !== then[at].dataset.key)) { draw(); return; }
      now.forEach((one, at) => { if (one.outerHTML !== then[at].outerHTML && !one.contains(document.activeElement)) one.replaceWith(then[at]); });
    };
    const changed = () => { void reread(ctx).then((next) => { if (next && view.isConnected) patch(); }).catch(() => {}); };
    const stop = root.PlatformRealtime?.subscribe?.(ctx.org, 'notifications.settings', changed, { onResync:changed });
    return () => { if (typeof stop === 'function') stop(); };
  }

  // ---- A new one ------------------------------------------------------------------------------------------------------------
  const GROUP_NAMES = () => ({ project_id:t('nt_by_project', 'Project'), 'payload.document_id':t('nt_by_document', 'Document'), 'payload.template_id':t('nt_by_template', 'Document template'), 'payload.workflow_id':t('nt_by_flow', 'Document workflow'), 'payload.scope_template_id':t('nt_by_scope', 'Scope'), 'payload.work_plan_id':t('nt_by_plan', 'Workflow') });
  const METHODS = () => [['in_app', t('m_ac1052388993fc', 'In app')], ['push', t('m_beeb4b3fee68a1', 'Push')], ['email', t('nt_email', 'Email')], ['sms', t('nt_text', 'Text')], ['audio', t('nt_sound', 'Sound')], ['toast', t('nt_toast', 'Pops up')], ['celebration', t('nt_confetti', 'Confetti')]];
  function adding(ctx){
    const all = ctx.data.rules, sources = [...new Map(array(all.events).map((one) => [one.notification.source, one.source_label || one.notification.source.replaceAll('_', ' ')])).entries()].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
    const draft = ctx.data.draft = { id:crypto.randomUUID(), source:sources[0]?.id || '', event:'', scope:'', flow:'', title:'', tags:[], methods:['in_app'], path:'', alert:'every', seconds:300 };
    const events = () => array(all.events).filter((one) => one.notification.source === draft.source).map((one) => ({ id:one.event, label:one.label, note:one.description })), eventNow = () => array(all.events).find((one) => one.event === draft.event);
    const pickEvent = (id) => { draft.event = id; Object.assign(draft, { title:eventNow()?.label || '', scope:'', flow:'', tags:[], path:'' }); };
    pickEvent(events()[0]?.id || '');
    const choose = (key, label, items) => row({ label, control:`<button type="button" class="fmst-pick" data-choose="${key}" aria-label="${esc(label)}"><span>${esc(items.find((one) => one.id === draft[key])?.label || '')}</span>${fa('fa-chevron-down')}</button>` });
    const lists = () => ({ source:sources, event:events(), scope:[{ id:'', label:t('nt_any_scope', 'Any scope') }, ...array(all.scopes)], flow:[{ id:'', label:t('nt_any_flow', 'Any document workflow') }, ...array(all.document_workflows)],
      path:[{ id:'', label:t('nt_separate', 'Keep separate') }, ...[...new Set(array(eventNow()?.group_paths))].map((id) => ({ id, label:GROUP_NAMES()[id] || id.split('.').pop().replaceAll('_', ' ') }))],
      alert:[{ id:'every', label:t('nt_every', 'Every time') }, { id:'first', label:t('nt_first', 'Once per group') }, { id:'digest', label:t('nt_digest', 'When the time is up') }] });
    const html = () => {
      const now = eventNow(), of = lists(), tags = now?.tag_path ? array(all.tags).filter((one) => !one.archived) : [];
      return `${group('', `${choose('source', t('nt_from', 'From'), of.source)}${choose('event', t('nt_when', 'When'), of.event)}${draft.event.startsWith('work.') && of.scope.length > 1 ? choose('scope', t('nt_by_scope', 'Scope'), of.scope) : ''}${draft.event.startsWith('document.') && of.flow.length > 1 ? choose('flow', t('nt_by_flow', 'Document workflow'), of.flow) : ''}
        ${row({ label:t('m_8cf345002184e5', 'Name'), control:`<span class="fmst-input" style="width:260px"><input type="text" data-title maxlength="140" value="${esc(draft.title)}" aria-label="${esc(t('m_8cf345002184e5', 'Name'))}"></span>` })}
        ${tags.length ? row({ label:t('nt_tags', 'Document tags'), control:`<span class="fmst-flips">${tags.map((one) => `<button type="button" class="fmst-choice" data-tag="${esc(one.id)}" aria-pressed="${draft.tags.includes(one.id)}">${esc(one.label)}</button>`).join('')}</span>` }) : ''}`)}
        ${group('', `${row({ label:t('nt_how', 'Tell me by'), control:`<span class="fmst-flips">${METHODS().map(([id, label]) => `<button type="button" class="fmst-choice" data-method="${id}" aria-pressed="${draft.methods.includes(id)}">${esc(label)}</button>`).join('')}</span>` })}
        ${choose('path', t('nt_group_by', 'Group by'), of.path)}
        <div class="fmst-fold${draft.path ? ' open' : ''}"${draft.path ? '' : ' inert'}><div>${choose('alert', t('nt_when_more', 'When more come'), of.alert)}${row({ label:t('nt_window', 'Groups for'), control:`<span class="fmst-input" style="width:130px"><input type="number" data-seconds min="1" max="86400" value="${draft.seconds}" aria-label="${esc(t('nt_window', 'Groups for'))}"><i>${esc(t('nt_seconds', 'seconds'))}</i></span>` })}</div></div>`)}
        <div class="fmst-foot">${button(t('nt_add', 'Add notification'), 'data-act="create"', { tone:'primary', icon:'fa-plus' })}</div>`;
    };
    return { title:t('nt_add', 'Add notification'), html:`<div data-new>${html()}</div>`, ready(view){
      const host = view.querySelector('[data-new]');
      const draw = (focus = '') => { host.innerHTML = html(); if (focus) host.querySelector(focus)?.focus({ preventScroll:true }); };
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('button');
        if (!hit) return;
        const flip = (list, id) => (list.includes(id) ? list.filter((one) => one !== id) : [...list, id]);
        if (hit.dataset.tag) { draft.tags = flip(draft.tags, hit.dataset.tag); hit.setAttribute('aria-pressed', String(draft.tags.includes(hit.dataset.tag))); }
        if (hit.dataset.method) { draft.methods = flip(draft.methods, hit.dataset.method); hit.setAttribute('aria-pressed', String(draft.methods.includes(hit.dataset.method))); }
        const key = hit.dataset.choose;
        if (!key) return;
        menu(hit, lists()[key].map((one) => ({ ...one, on:one.id === draft[key] })), (one) => {
          if (key === 'path') { draft.path = one.id; hit.querySelector('span').textContent = one.label; const more = host.querySelector('.fmst-fold'); more.classList.toggle('open', !!one.id); more.inert = !one.id; return; }
          if (key === 'source') { draft.source = one.id; pickEvent(events()[0]?.id || ''); } else if (key === 'event') pickEvent(one.id); else draft[key] = one.id;
          draw(`[data-choose=${key}]`);
        });
      });
      host.addEventListener('input', (event) => { if (event.target.dataset.title !== undefined) draft.title = event.target.value; if (event.target.dataset.seconds !== undefined) draft.seconds = Number(event.target.value); });
    } };
  }
  async function create(ctx, hit){
    const draft = ctx.data.draft;
    if (!draft.methods.length) { ctx.say('wait', t('nt_need_way', 'Choose at least one way to be told.')); return; }
    if (!clean(draft.title)) { ctx.say('wait', t('nt_need_name', 'Give it a name.')); return; }
    if (draft.path && !(draft.seconds >= 1 && draft.seconds <= 86400)) { ctx.say('wait', t('nt_need_seconds', 'Between 1 second and a day.')); return; }
    hit.disabled = true; ctx.say('saving');
    try {
      await api().addRegistration(ctx.org, { request_id:draft.id, event:draft.event, title:clean(draft.title), tags:draft.tags, methods:draft.methods, group:draft.path ? { path:draft.path, alert:draft.alert, window_seconds:draft.seconds } : undefined, ...(draft.scope ? { scope_template_id:draft.scope } : {}), ...(draft.flow ? { document_workflow_id:draft.flow } : {}) });
      await reread(ctx);
      ctx.data.kind = 'custom'; ctx.data.find = '';
      ctx.say('saved'); ctx.go('list', '');
    } catch (error) { ctx.say('failed', error?.message); if (hit.isConnected) hit.disabled = false; }
  }

  // ---- Quiet hours ------------------------------------------------------------------------------------------------------------
  app.define({
    id:'quiet', icon:'fa-moon', title:() => t('nt_quiet', 'Quiet hours'), find:'do not disturb night pause',
    draw(ctx){
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone, saved = { enabled:false, start:'22:00', end:'08:00', timezone:zone, methods:['push', 'sms', 'audio'], ...object(ctx.data.preferences.quiet_hours) };
      const ways = [['push', t('m_beeb4b3fee68a1', 'Push')], ['sms', t('nt_text', 'Text')], ['email', t('nt_email', 'Email')], ['audio', t('nt_sound', 'Sound')], ['toast', t('nt_toast', 'Pops up')], ['celebration', t('nt_confetti', 'Confetti')], ['in_app', t('m_ac1052388993fc', 'In app')]];
      ctx.doc('quiet', () => ({ value:{ ...saved, on:Object.fromEntries(ways.map(([way]) => [way, saved.methods.includes(way)])) }, write:async ({ enabled, start, end, timezone, on }) => { const next = { enabled, start, end, timezone, methods:ways.map(([way]) => way).filter((way) => on[way]) }; await api().saveQuietHours(ctx.org, next); ctx.data.preferences.quiet_hours = next; return null; } }));
      const zones = [...new Set([saved.timezone, zone, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') || [])])].filter(Boolean).map((id) => ({ id, label:id.replaceAll('_', ' ').replaceAll('/', ' / ') }));
      const changes = array(ctx.data.rules.history), when = (at) => { const day = new Date(at); return Number.isNaN(+day) ? '' : new Intl.DateTimeFormat(K.locale(), { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }).format(day); };
      return { html:`<div data-doc="quiet">${group('', `${toggle('enabled', t('nt_quiet', 'Quiet hours'), { icon:'fa-moon' })}${fold('enabled', `
          ${row({ label:t('nt_between', 'Between'), control:`<span class="fmst-inline">${input('start', { type:'time', label:t('nt_from_time', 'From'), attrs:'data-needed' })}<span class="fmst-value">–</span>${input('end', { type:'time', label:t('nt_until', 'Until'), attrs:'data-needed' })}</span>` })}
          ${row({ label:t('nt_zone', 'Time zone'), control:pick('timezone', zones, { label:t('nt_zone', 'Time zone') }) })}
          ${row({ label:t('nt_holds', 'Holds back'), control:flips(ways.map(([way, label]) => [`on.${way}`, label]), t('nt_holds', 'Holds back')) })}`)}`)}</div>
        ${changes.length ? group(t('nt_changes', 'Recent changes'), changes.slice(0, 20).map((one, index) => `<div class="fmst-row"${index > 4 ? ' hidden' : ''}><span class="fmst-row-text"><b>${esc(one.reason)}</b></span><span class="fmst-value">${esc(when(one.created_at))}</span></div>`).join('') + (changes.length > 5 ? `<button type="button" class="fmst-row" data-all><span class="fmst-row-text"><b>${esc(t('nt_show_more', 'Show more'))}</b></span></button>` : '')) : ''}`,
      ready(view){
        view.querySelector('[data-all]')?.addEventListener('click', (event) => { event.currentTarget.remove(); view.querySelectorAll('.fmst-row[hidden]').forEach((one) => { one.hidden = false; }); });
        if (!mine(ctx)) { view.querySelector('[data-doc]').inert = true; ctx.say('wait', t('nt_managed', 'Your company manages these.')); }
      } };
    }
  });

  // ---- What new people start with ---------------------------------------------------------------------------------------------
  app.define({
    id:'company', icon:'fa-user-plus', title:() => t('nt_new_people', 'New people'), find:'organization defaults locked protected reset', allowed:runs,
    async load(ctx){ ctx.data.defaults ||= await api().defaults(ctx.org); },
    draw(ctx){
      const locks = array(ctx.data.defaults.locks);
      return `${group(t('nt_start_with', 'New people start with'), `${row({ icon:'fa-user-check', label:t('nt_use_mine', 'The same notifications as you'), tip:t('nt_only_new', 'Only people added from now on. Nobody’s own choices change.'), control:button(t('nt_use', 'Use mine'), 'data-act="mine"') })}${row({ icon:'fa-rotate-left', label:t('nt_use_ours', 'What FirstMate starts everyone with'), control:button(t('nt_reset', 'Reset'), 'data-act="reset"') })}`)}
        ${locks.length ? group(t('nt_locked_for_all', 'Locked for everyone'), locks.map((one) => row({ icon:'fa-lock', label:plain(one.label), control:`${chip(LOCKS().find(([id]) => id === one.mode)?.[1] || one.mode)}${button(t('nt_unlock', 'Unlock'), `data-act="unlock" data-key="${esc(one.key)}"`)}` })).join('')) : ''}`;
    },
    act(ctx, act, hit){
      const run = async (work) => { try { ctx.say('saving'); await work(); ctx.data.defaults = null; await reread(ctx); ctx.say('saved'); ctx.refresh(); } catch (error) { ctx.say('failed', error?.message); } }, now = ctx.data.defaults;
      if (act === 'mine') ctx.confirm(hit, t('nt_mine_sure', 'Use for new people?'), () => run(() => api().saveDefaults(ctx.org, now.revision)));
      if (act === 'reset') ctx.confirm(hit, t('nt_reset_sure', 'Reset for new people?'), () => run(() => api().resetDefaults(ctx.org, now.revision)));
      if (act === 'unlock') void run(() => api().saveLock(ctx.org, { revision:now.locks_revision, key:hit.dataset.key, mode:'unlocked' }));
    }
  });

  /** What the pages are drawn from, read before the first one. */
  async function read(orgId, branchId){
    await api().initialize?.(orgId);
    const [preferences, rules] = await Promise.all([api().preferences(orgId, branchId), api().rules(orgId)]);
    return { preferences, rules, defaults:null };
  }
  root.FirstMateNotificationSettings = { app, read };
})(window);

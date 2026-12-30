/* public/libraries/apps/crm/settings-leads.js
 *
 * Views' settings, "Who gets leads" (docs/architecture/crm.md): every rule a line that reads as a sentence, the first
 * that fits wins and Everyone else is last. What is rare is behind the line's own page. Saved as one record
 * (v1/crm/lead-routes.ts) whose lines are kept by id, so two people changing different lines never undo each other.
 */
(function(root){
  'use strict';
  const S = root.FirstMateViewsSettings;
  if (!S || S.leadsReady) return;
  S.leadsReady = true;
  const K = root.FirstMateSettingsKit, C = K.conditions, { esc, clean, object, array, clone, fa, row, group, toggle, seg, input, fold, part, button, menu, initials } = K;
  const { L, term, small, lead, leads, api, listing, keyOf, keyed, keysOf, listed, newId, insert, reorder, patch, sortable, grip, stateName, sourceNames, leadFields, sourceIcon, tree } = S.x;
  const SOURCE = 'lead_source.source_id', CITY = 'place.city', STATE = 'place.state', REST = '*';
  const METHODS = () => [['rotation', L('how_turns', 'taking turns'), 'fa-rotate'], ['balanced', L('how_fewest', 'fewest open first'), 'fa-scale-balanced'], ['weighted', L('how_share', 'by share'), 'fa-chart-pie']];
  const pipelineWord = () => small(term('crm.pipeline', 'Pipeline'));

  // ---- The record -------------------------------------------------------------------------------------------------------------------------
  const shown = (value) => ({ revision:value.revision, ...keyed(value.routes), everyone:clone(value.everyone), limits:clone(value.limits), score:{ enabled:value.score.enabled, ...keyed(value.score.rules) }, custom:value.custom });
  const stored = (value) => ({ revision:value.revision, routes:listed(value).map(({ gone, ...one }) => one), everyone:value.everyone, limits:value.limits, score:{ enabled:value.score.enabled, rules:listed(value.score).map(({ gone, ...one }) => one) } });
  const theDoc = (ctx) => ctx.doc('routes', () => ({
    value:shown(ctx.data.routes),
    write:async (value) => shown((await api().saveLeadRoutes(ctx.org, ctx.branch, stored(value))).lead_routes),
    read:async () => { const all = await api().leadRoutes(ctx.org, ctx.branch); ctx.data.options = all.options; ctx.behind(); return shown(all.lead_routes); }
  }));
  const base = (key) => key === REST ? 'everyone' : `by.${key}`;
  const of = (which, key) => object(which.get(base(key)));
  const pipelines = (ctx) => array(ctx.data.options?.pipelines);
  const values = (one, field) => { const clause = array(one.when).find((clause) => clause.field === field && ['in', 'equals'].includes(clause.operator)); return clause ? (Array.isArray(clause.value) ? clause.value : [clause.value]).map(clean).filter(Boolean) : null; };

  // ---- Words ---------------------------------------------------------------------------------------------------------------------------------
  const goesTo = (ctx, one) => { if (one.entry === 'unscoped') return term('crm.new_leads', 'New leads'); const to = pipelines(ctx).find((line) => line.id === one.template_id); return [to?.name || L('set_gone_pipeline', 'Deleted {pipeline}', { pipeline:pipelineWord() }), one.stage_id ? to?.stages.find((stage) => stage.id === one.stage_id)?.title : ''].filter(Boolean).join(' · '); };
  const peopleWords = (ctx, one) => one.method === 'none' ? L('set_nobody', 'Nobody') : array(one.user_ids).length ? listing(one.user_ids.map(ctx.personName)) : '';
  const toldWords = (ctx, tell) => { const names = [...array(tell?.role_ids).map(ctx.roleName), ...array(tell?.user_ids).map(ctx.personName)]; return names.length ? listing(names) : L('set_no_one', 'No one'); };
  /** A line in words, for a reader and for a page's title. */
  function sentence(ctx, one, key){
    if (key === REST) return L('set_everyone_else', 'Everyone else');
    return clean(one.title) || C.say({ match:one.match, rules:one.when }, leadFields(ctx));
  }

  // ---- A line --------------------------------------------------------------------------------------------------------------------------------------
  const chip = (what, icon, words, { cls = '', title = '', more = true, faces = '' } = {}) => `<button type="button" class="vws-chip ${cls}" data-do="${what}" ${title ? `title="${esc(title)}"` : ''} ${more ? 'aria-haspopup="listbox"' : ''}>${faces || (icon ? fa(icon) : '')}<span>${esc(words)}</span></button>`;
  const faces = (ctx, ids) => `<span class="fmst-faces">${ids.slice(0, 3).map((id) => `<span class="fmst-avatar">${esc(initials(ctx.personName(id)))}</span>`).join('')}</span>`;
  function lineHtml(ctx, which, key, hit){
    const one = of(which, key), rest = of(which, REST), sources = ctx.sources(), say = [], word = (words) => `<i>${esc(words)}</i>`;
    if (key === REST) say.push(`<b>${esc(L('set_everyone_else', 'Everyone else'))}</b>`);
    else {
      const any = one.match === 'any', from = values(one, SOURCE), city = values(one, CITY), state = values(one, STATE), fields = leadFields(ctx);
      const others = array(one.when).filter((clause) => !(from && clause.field === SOURCE) && !(city && clause.field === CITY) && !(state && clause.field === STATE));
      const parts = [];
      if (from) parts.push(['', chip('source', from.length === 1 || sourceNames(sources, from).length === 1 ? sourceIcon(sources.find((source) => source.label === sourceNames(sources, from)[0])) : 'fa-sitemap', listing(sourceNames(sources, from), 'disjunction'))]);
      if (city) parts.push([L('say_in', 'in'), chip('city', '', listing(city, 'disjunction'))]);
      if (state) parts.push([city && !any ? '' : L('say_in', 'in'), chip('state', '', listing(state.map(stateName), 'disjunction'))]);
      // How it arrived reads without its name; the rest say the whole condition.
      for (const clause of others) parts.push(['', chip('detail', '', clause.field === 'lead_source.kind' && ['in', 'equals'].includes(clause.operator) ? listing((Array.isArray(clause.value) ? clause.value : [clause.value]).map(S.x.kindName), 'disjunction') : C.sayRule(clause, fields), { more:false })]);
      parts.forEach(([before, html], index) => say.push(index && any ? word(L('say_or', 'or')) : '', before ? word(before) : '', html));
      say.push(`<button type="button" class="vws-more" data-do="add" title="${esc(L('set_add_condition', 'Only some of them'))}" aria-label="${esc(L('set_add_condition', 'Only some of them'))}" aria-haspopup="listbox">${fa('fa-plus')}</button>`);
    }
    const to = (...what) => `<span class="vws-to"><span class="vws-arrow">${fa('fa-arrow-right')}</span>${what.join('')}</span>`, own = array(one.user_ids), nobody = one.method === 'none', same = !own.length && !nobody && key !== REST;
    const who = own.length ? own : same ? array(rest.user_ids) : [];
    say.push(to(nobody ? chip('people', 'fa-user-slash', L('set_nobody', 'Nobody')) : who.length ? chip('people', '', who.length > 3 ? L('set_and_more', '{names} and {n} more', { names:who.slice(0, 2).map(ctx.personName).join(', '), n:who.length - 2 }) : listing(who.map(ctx.personName)), { faces:faces(ctx, who), cls:same ? 'is-faint' : '', title:same ? L('set_same_people', 'Same as everyone else') : '' }) : chip('people', 'fa-user-plus', L('set_choose_people', 'Choose people'), { cls:'is-need' })));
    if (own.length > 1 && !nobody) say.push(chip('method', '', METHODS().find(([id]) => id === one.method)?.[1] || '', { cls:'is-word' }));
    say.push(to(chip('pipeline', one.entry === 'unscoped' ? 'fa-inbox' : 'fa-diagram-next', goesTo(ctx, one))));
    const tell = one.tell || rest.tell, told = array(tell?.role_ids).length + array(tell?.user_ids).length > 0, name = sentence(ctx, one, key);
    const atOnce = `<button type="button" class="vws-once${told ? ' is-on' : ''}${key !== REST && !one.tell ? ' is-faint' : ''}" data-do="tell" title="${esc(told ? L('set_tells', 'Tells {names}', { names:toldWords(ctx, tell) }) : L('set_tells_no_one', 'Tells no one'))}" aria-haspopup="listbox">${fa(told ? 'fa-bell' : 'fa-bell-slash')}</button>${one.call === null || one.call === undefined ? '' : `<button type="button" class="vws-once${one.call ? ' is-on' : ''}" data-do="call" aria-pressed="${!!one.call}" title="${esc(one.call ? L('set_first_call_on', 'A first call is queued') : L('set_first_call_off', 'No first call'))}">${fa(one.call ? 'fa-phone' : 'fa-phone-slash')}</button>`}`;
    return `<div class="vws-line${one.on === false ? ' is-off' : ''}${hit === key ? ' is-hit' : ''}" role="group" aria-label="${esc(name)}">${key === REST ? '<span class="vws-grip-space"></span>' : grip(name)}<div class="vws-say">${say.join('')}<span class="vws-acts">${one.on === false ? K.chip(L('off', 'Off')) : ''}${atOnce}</span></div><div class="vws-end"><button type="button" class="fmst-x" data-do="detail" aria-label="${esc(L('set_more_about', 'More about {name}', { name }))}">${fa('fa-chevron-right')}</button></div></div>`;
  }

  // ---- Menus -----------------------------------------------------------------------------------------------------------------------------------------
  const setWhen = (which, key, field, picked) => { const one = of(which, key), when = array(one.when), had = when.findIndex((clause) => clause.field === field && ['in', 'equals'].includes(clause.operator)), clause = { field, operator:'in', value:picked }; which.set(`${base(key)}.when`, had < 0 ? [...when, clause] : picked.length ? when.map((old, index) => index === had ? clause : old) : when.filter((_old, index) => index !== had)); };
  /** Several values of one field of a line. A line keeps at least one condition. */
  function valueMenu(ctx, which, key, field, anchor){
    const about = leadFields(ctx).find((one) => one.key === field), now = () => values(of(which, key), field) || [];
    const items = [...about.options, ...now().filter((value) => !about.options.some((one) => one.value === value)).map((value) => ({ value, label:value }))].map((one) => ({ id:one.value, label:one.label, icon:one.icon, depth:one.depth }));
    const mark = () => items.forEach((item) => { item.on = now().includes(item.id); });
    mark();
    menu(anchor, items, (item) => {
      const next = about.toggle ? about.toggle(now(), item.id) : now().includes(item.id) ? now().filter((value) => value !== item.id) : [...now(), item.id];
      if (!next.length && array(of(which, key).when).length < 2) { ctx.say('wait', L('set_keep_one', 'A rule needs something to go by. Everyone else is the last one.')); return false; }
      setWhen(which, key, field, next); mark(); ctx.redraw?.();
      return false;
    }, { label:about.label, search:true, ...(about.free ? { make:(words) => ({ id:words, label:words }) } : {}) });
  }
  function peopleMenu(ctx, which, key, anchor){
    const path = base(key), now = () => of(which, key), items = [...(key === REST ? [] : [{ id:'=', label:L('set_same_people', 'Same as everyone else'), icon:'fa-users' }]), { id:'-', label:L('set_nobody_open', 'Nobody, whoever takes it'), icon:'fa-user-slash' }, { head:L('people', 'People') }, ...ctx.people().map((one) => ({ id:one.id, label:one.name, avatar:true }))];
    const mark = () => items.forEach((item) => { const one = now(); item.on = item.id === '-' ? one.method === 'none' : item.id === '=' ? one.method !== 'none' && !array(one.user_ids).length : one.method !== 'none' && array(one.user_ids).includes(item.id); });
    mark();
    menu(anchor, items, (item) => {
      if (item.id === '-' || item.id === '=') { which.set(`${path}.method`, item.id === '-' ? 'none' : 'rotation', { soon:true }); which.set(`${path}.user_ids`, []); ctx.redraw?.(); return undefined; }
      const ids = array(now().user_ids);
      if (now().method === 'none') which.set(`${path}.method`, 'rotation', { soon:true });
      which.set(`${path}.user_ids`, ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id]);
      mark(); ctx.redraw?.();
      return false;
    }, { label:L('people', 'People'), search:ctx.people().length > 7 });
  }
  const methodMenu = (ctx, which, key, anchor) => menu(anchor, METHODS().map(([id, label, icon]) => ({ id, label, icon, on:of(which, key).method === id })), (item) => { which.set(`${base(key)}.method`, item.id); if (item.id === 'weighted' && !ctx.inDetail) ctx.go('leads', key); else ctx.redraw?.(); }, { label:L('set_how', 'How they share') });
  function pipelineMenu(ctx, which, key, anchor){
    const one = of(which, key), items = [{ id:'', entry:'unscoped', label:term('crm.new_leads', 'New leads'), note:L('set_no_pipeline', 'No {pipeline} yet', { pipeline:pipelineWord() }), icon:'fa-inbox', on:one.entry === 'unscoped' }];
    for (const to of [...pipelines(ctx)].sort((a, b) => Number(b.sales) - Number(a.sales))) {
      const here = one.entry !== 'unscoped' && one.template_id === to.id;
      items.push({ id:to.id, label:to.name, icon:'fa-diagram-next', on:here && !one.stage_id });
      if (here && key !== REST) items.push(...to.stages.map((stage) => ({ id:to.id, stage:stage.id, label:stage.title, depth:2, on:one.stage_id === stage.id })));
    }
    menu(anchor, items, (item) => { const path = base(key); which.set(path, { ...of(which, key), entry:item.entry || 'scope', ...(item.entry ? {} : { template_id:item.id }), stage_id:item.stage || '' }); ctx.redraw?.(); }, { label:term('crm.pipeline', 'Pipeline') });
  }
  function tellMenu(ctx, which, key, anchor){
    const path = `${base(key)}.tell`, now = () => which.get(path), items = [...(key === REST ? [] : [{ id:'=', label:L('set_same_people', 'Same as everyone else'), icon:'fa-users' }]), { id:'-', label:L('set_no_one', 'No one'), icon:'fa-bell-slash' }, { head:L('roles', 'Roles') }, ...ctx.roles().map((one) => ({ id:one.id, role:true, label:one.name, icon:'fa-user-group' })), { head:L('people', 'People') }, ...ctx.people().map((one) => ({ id:one.id, label:one.name, avatar:true }))];
    const list = (item) => array(now()?.[item.role ? 'role_ids' : 'user_ids']), none = () => !!now() && !array(now().role_ids).length && !array(now().user_ids).length;
    const mark = () => items.forEach((item) => { item.on = item.id === '=' ? !now() : item.id === '-' ? none() : list(item).includes(item.id); });
    mark();
    menu(anchor, items, (item) => {
      if (item.id === '=' || item.id === '-') { which.set(path, item.id === '=' ? null : { role_ids:[], user_ids:[] }); ctx.redraw?.(); return undefined; }
      const name = item.role ? 'role_ids' : 'user_ids', ids = list(item);
      which.set(path, { role_ids:[], user_ids:[], ...object(now()), [name]:ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id] });
      mark(); ctx.redraw?.();
      return false;
    }, { label:L('set_who_is_told', 'Who is told'), search:true });
  }
  /** Puts one more condition on a line: which field, then its values at once. */
  function addMenu(ctx, which, key, anchor){
    const taken = array(of(which, key).when).map((clause) => clause.field), items = []; let head = '';
    for (const field of leadFields(ctx).filter((one) => !taken.includes(one.key))) { if (field.group && field.group !== head) items.push({ head:head = field.group }); items.push({ id:field.key, label:field.label, icon:field.icon, field }); }
    menu(anchor, items, (item) => { setTimeout(() => { if ([SOURCE, CITY, STATE].includes(item.id)) { const place = ctx.host.querySelector(`[data-key="${CSS.escape(key)}"] [data-do="add"]`); if (place) valueMenu(ctx, which, key, item.id, place); } else { ctx.data.adding = item.id; ctx.go('leads', key); } }, 0); }, { label:L('set_add_condition', 'Only some of them'), search:false });
  }
  /** A new line: what it goes by is chosen first, and it is added before Everyone else. */
  function newMenu(ctx, which, anchor){
    const options = object(ctx.data.options), sources = tree(array(options.sources)).filter((one) => one.active !== false), cities = array(options.cities).slice(0, 6), items = [];
    if (sources.length) items.push({ head:term('crm.source', 'Source') }, ...sources.map((one) => ({ field:SOURCE, id:one.id, label:one.label, icon:sourceIcon(one), depth:one.depth })));
    if (cities.length) items.push({ head:L('set_city', 'City') }, ...cities.map((one) => ({ field:CITY, id:one, label:one, icon:'fa-city' })));
    items.push({ head:L('set_something_else', 'Something else') }, ...leadFields(ctx).filter((one) => one.key !== SOURCE).map((one) => ({ other:one.key, id:one.key, label:one.label, icon:one.icon })));
    menu(anchor, items, (item) => {
      if (item.other) { ctx.data.adding = item.other; ctx.data.fresh = null; ctx.go('leads', 'new'); return; }
      add(ctx, which, [{ field:item.field, operator:'in', value:item.field === SOURCE ? S.x.toggleSource(array(options.sources), [], item.id) : [item.id] }]);
      ctx.redraw?.();
    }, { label:L('set_new_rule', 'New rule'), search:true, make:(words) => ({ field:CITY, id:words, label:L('say_in_city', 'In {city}', { city:words }), icon:'fa-city' }) });
  }
  function add(ctx, which, when, match = 'all'){
    const rest = of(which, REST), id = newId('route');
    insert(which, '', keyOf(id), { id, on:true, title:'', description:'', match, when, entry:rest.entry, template_id:rest.template_id, stage_id:'', user_ids:[], method:'rotation', weights:{}, tell:null, ...(rest.call === null || rest.call === undefined ? {} : { call:rest.call }) });
    return keyOf(id);
  }

  // ---- Trying it: one line ---------------------------------------------------------------------------------------------------------------------------
  function tryHtml(ctx){
    const now = ctx.data.trying ||= { source_id:'', city:'' }, sources = ctx.sources(), from = sources.find((one) => one.id === now.source_id), got = ctx.data.tried;
    return `<div class="vws-try"><span class="vws-grip-space">${fa('fa-vial')}</span><div class="vws-say"><b>${esc(L('set_try', 'Try'))}</b>${chip('try-source', from ? sourceIcon(from) : 'fa-sitemap', from?.label || L('set_a_lead', 'a {lead}', { lead:lead() }))}<i>${esc(L('say_in', 'in'))}</i>${chip('try-city', '', now.city || L('set_anywhere', 'anywhere'))}${got ? `<span class="vws-to"><span class="vws-arrow">${fa('fa-arrow-right')}</span><span class="vws-got">${got.user_id ? `<span class="fmst-avatar">${esc(initials(ctx.personName(got.user_id)))}</span>` : ''}<b>${esc(got.user_id ? ctx.personName(got.user_id) : L('set_nobody', 'Nobody'))}</b><i>${esc(goesTo(ctx, got))}</i></span></span>` : ''}</div></div>`;
  }
  async function tryIt(ctx, which){
    const now = ctx.data.trying, ticket = ctx.data.tryTicket = (ctx.data.tryTicket || 0) + 1;
    if (!now?.source_id && !now?.city) { ctx.data.tried = null; ctx.redraw?.(); return; }
    await which.flush();
    const got = await api().tryLead(ctx.org, ctx.branch, now).then((all) => all.lead).catch(() => null);
    if (ticket !== ctx.data.tryTicket) return;
    ctx.data.tried = got; ctx.redraw?.();
  }

  // ---- The page -------------------------------------------------------------------------------------------------------------------------------------------
  const spans = (minutes) => !minutes ? L('never', 'Never') : minutes % 1440 === 0 ? L('set_days', '{n} days', { n:minutes / 1440 }) : minutes % 60 === 0 ? L('set_hours', '{n} h', { n:minutes / 60 }) : L('set_minutes', '{n} min', { n:minutes });
  function mainPage(ctx, which){
    const limits = which.get('limits'), score = which.get('score'), custom = object(which.get('custom')), about = [limits.max_open_leads ? L('set_open_each', '{n} open each', { n:limits.max_open_leads }) : '', limits.reassign_after_minutes ? L('set_passed_after', 'passed on after {time}', { time:spans(limits.reassign_after_minutes) }) : ''].filter(Boolean).join(' · '), count = listed(score).length;
    const far = (icon, label, sub, words) => row({ tag:'button', icon, label, attrs:`data-go="leads|${sub}"`, chevron:true, control:words ? `<span class="fmst-value">${esc(words)}</span>` : '' });
    return {
      tools:button(L('set_new_rule', 'New rule'), 'data-act="new" aria-haspopup="listbox"', { icon:'fa-plus' }),
      html:`<div data-doc="routes">${custom.routing ? group('', row({ icon:'fa-code', label:L('set_own_program', 'Your own program picks the person'), control:button(L('set_use_rules', 'Use these rules'), 'data-act="own-off" data-own="routing_source"') })) : ''}<section class="fmst-group"><div class="fmst-card vws-lines" data-lines></div></section>
        ${group('', `${far('fa-gauge-simple-high', L('set_limits', 'Limits'), 'limits', about)}${far('fa-phone-volume', L('set_calls_and_hand', 'Calls and added by hand'), 'calls', '')}${far('fa-star-half-stroke', term('crm.lead_score', 'Lead score'), 'score', score.enabled ? (count === 1 ? L('set_rule_one', '1 rule') : L('set_rules_count', '{n} rules', { n:count })) : L('off', 'Off'))}`)}</div>`,
      ready(view){
        const host = view.querySelector('[data-lines]');
        ctx.inDetail = false;
        ctx.redraw = () => { if (!host.isConnected) return; const hit = ctx.data.tried ? keyOf(ctx.data.tried.route_id || '') || REST : ''; patch(host, [...[...keysOf(which.get()), REST].map((key) => ({ key, html:lineHtml(ctx, which, key, hit) })), { key:'?', html:tryHtml(ctx) }]); };
        ctx.redraw();
        sortable(host, { move(key, before){ reorder(which, '', key, before === REST || before === '?' ? '' : before); ctx.redraw(); if (ctx.data.tried) void tryIt(ctx, which); } });
        host.addEventListener('click', (event) => {
          const hit = event.target.closest('[data-do]'), key = hit?.closest('[data-key]').dataset.key;
          if (!hit) return;
          const what = hit.dataset.do;
          if (what === 'detail') return ctx.go('leads', key);
          if (what === 'source') return valueMenu(ctx, which, key, SOURCE, hit);
          if (what === 'city') return valueMenu(ctx, which, key, CITY, hit);
          if (what === 'state') return valueMenu(ctx, which, key, STATE, hit);
          if (what === 'add') return addMenu(ctx, which, key, hit);
          if (what === 'people') return peopleMenu(ctx, which, key, hit);
          if (what === 'method') return methodMenu(ctx, which, key, hit);
          if (what === 'pipeline') return pipelineMenu(ctx, which, key, hit);
          if (what === 'tell') return tellMenu(ctx, which, key, hit);
          if (what === 'call') { which.set(`${base(key)}.call`, !of(which, key).call); return ctx.redraw(); }
          if (what === 'try-source') { const now = ctx.data.trying; return menu(hit, [{ id:'', label:L('set_any_source', 'Any source'), icon:'fa-inbox', on:!now.source_id }, ...tree(ctx.sources()).map((one) => ({ id:one.id, label:one.label, icon:sourceIcon(one), depth:one.depth, on:one.id === now.source_id }))], (item) => { now.source_id = item.id; void tryIt(ctx, which); }, { label:term('crm.source', 'Source') }); }
          if (what === 'try-city') { const now = ctx.data.trying; return menu(hit, [{ id:'', label:L('set_anywhere', 'anywhere'), icon:'fa-globe', on:!now.city }, ...array(ctx.data.options?.cities).map((one) => ({ id:one, label:one, on:one === now.city }))], (item) => { now.city = item.id; void tryIt(ctx, which); }, { label:L('set_city', 'City'), search:true, make:(words) => ({ id:words, label:words }) }); }
          return undefined;
        });
      }
    };
  }

  // ---- One line's own page ------------------------------------------------------------------------------------------------------------------------------------
  const pick = (what, icon, words) => `<button type="button" class="fmst-pick" data-act="${what}" aria-haspopup="listbox">${icon ? fa(icon) : ''}<span>${esc(words)}</span>${fa('fa-chevron-down')}</button>`;
  function detailPage(ctx, which, key){
    const one = of(which, key), path = base(key), rest = key === REST;
    if (key !== 'new' && !rest && (!one.id || one.gone)) { setTimeout(() => ctx.go('leads', ''), 0); return ''; }
    if (key === 'new') return {
      title:L('set_new_rule', 'New rule'), html:`<div data-doc="routes">${group(L('set_when', 'When'), '<div class="fmst-block"><div data-conditions></div></div>')}</div>`,
      ready(view){ ctx.redraw = null; const adding = ctx.data.adding, edit = C.edit(view.querySelector('[data-conditions]'), { fields:leadFields(ctx), groups:false, value:{}, onChange(value){ if (!value.rules.length) return; const made = ctx.data.fresh; if (made) { which.set(`by.${made}.match`, value.match, { soon:true }); which.set(`by.${made}.when`, value.rules); return; } ctx.data.fresh = add(ctx, which, value.rules, value.match); const more = view.querySelector('[data-rest]'); if (!more) { view.firstElementChild.insertAdjacentHTML('beforeend', `<div data-rest>${restOf(ctx, which, ctx.data.fresh)}</div>`); ctx.wire(view); wireDetail(ctx, which, ctx.data.fresh, view); } } }); if (adding) edit.begin(adding); }
    };
    return {
      title:sentence(ctx, one, key),
      html:`<div data-doc="routes">${rest ? '' : group(L('set_when', 'When'), '<div class="fmst-block"><div data-conditions></div></div>')}<div data-rest>${restOf(ctx, which, key)}</div></div>`,
      ready(view){
        const place = view.querySelector('[data-conditions]');
        if (place) { const edit = C.edit(place, { fields:leadFields(ctx), groups:false, min:1, value:{ match:one.match, rules:one.when }, onChange(value){ if (value.match !== of(which, key).match) which.set(`${path}.match`, value.match, { soon:true }); which.set(`${path}.when`, value.rules); } }); if (ctx.data.adding) edit.begin(ctx.data.adding); }
        wireDetail(ctx, which, key, view);
      }
    };
  }
  const weightsHtml = (ctx, one, path) => array(one.user_ids).map((id) => `<label class="fmst-inline"><span class="fmst-avatar">${esc(initials(ctx.personName(id)))}</span><span class="vws-grow">${esc(ctx.personName(id))}</span>${input(`${path}.weights.${id}`, { type:'number', label:ctx.personName(id), width:'76px', attrs:'min="0" max="100" step="1"' })}</label>`).join('');
  function restOf(ctx, which, key){
    const one = of(which, key), path = base(key), rest = key === REST, stages = pipelines(ctx).find((to) => to.id === one.template_id)?.stages || [], tell = one.tell || of(which, REST).tell;
    return `${group(L('set_goes_to', 'Goes to'), `<div class="fmst-block">${seg(`${path}.method`, [...METHODS().map(([id, label]) => [id, label.replace(/^./, (ch) => ch.toUpperCase())]), ['none', L('set_nobody', 'Nobody')]], L('set_how', 'How they share'))}</div>
        ${fold(`!${path}.method=none`, `<div class="fmst-block">${part('people', `${path}.user_ids`, { add:L('set_add_person', 'Add person'), everyone:rest ? '' : L('set_same_people', 'Same as everyone else') })}</div>`)}
        ${fold(`${path}.method=weighted`, `<div class="fmst-block vws-weights" data-weights>${weightsHtml(ctx, one, path)}</div>`)}
        ${row({ label:term('crm.pipeline', 'Pipeline'), control:pick('pipeline', one.entry === 'unscoped' ? 'fa-inbox' : 'fa-diagram-next', goesTo(ctx, { ...one, stage_id:'' })) })}
        ${rest || one.entry === 'unscoped' || !stages.length ? '' : row({ label:term('work.stage', 'Stage'), control:pick('stage', '', stages.find((stage) => stage.id === one.stage_id)?.title || L('set_first_stage', 'The first')) })}`)}
      ${group(L('set_at_once', 'At once'), `${row({ icon:'fa-bell', label:L('set_who_is_told', 'Who is told'), control:pick('tell', '', !rest && !one.tell ? L('set_same_people', 'Same as everyone else') : toldWords(ctx, tell)) })}${one.call === null || one.call === undefined ? row({ tag:'button', icon:'fa-phone', label:L('set_first_call', 'Queue a first call'), attrs:'data-act="calls-rule"', chevron:true }) : toggle(`${path}.call`, L('set_first_call', 'Queue a first call'), { icon:'fa-phone' })}`)}
      ${rest ? '' : `${group('', `${toggle(`${path}.on`, L('set_on', 'On'))}${row({ label:L('name', 'Name'), control:input(`${path}.title`, { label:L('name', 'Name'), width:'min(320px,100%)', attrs:'maxlength="160"' }) })}${row({ label:L('set_what_for', 'What it is for'), control:input(`${path}.description`, { label:L('set_what_for', 'What it is for'), width:'min(320px,100%)', attrs:'maxlength="600"' }) })}`)}
      <div class="fmst-foot">${button(L('remove', 'Remove'), 'data-act="remove"', { icon:'fa-trash', tone:'danger' })}</div>`}`;
  }
  function wireDetail(ctx, which, key, view){
    ctx.inDetail = true; ctx.data.detail = key; delete ctx.data.adding;
    const host = view.querySelector('[data-rest]');
    let drawn = restOf(ctx, which, key);
    // Only what a menu changed is drawn again; what is being typed in stays.
    ctx.redraw = () => { if (!host.isConnected || (host.contains(root.document.activeElement) && root.document.activeElement.matches('input'))) return; const next = restOf(ctx, which, key); if (next === drawn) return; drawn = next; host.innerHTML = next; ctx.wire(host); };
    const names = () => array(of(which, key).user_ids).join();
    let had = names();
    which.changed = () => { if (!host.isConnected) { which.changed = null; return; } if (names() !== had) { had = names(); const list = host.querySelector('[data-weights]'); if (list) { list.innerHTML = weightsHtml(ctx, of(which, key), base(key)); fillWeights(ctx, which, key, list); } } };
    fillWeights(ctx, which, key, host.querySelector('[data-weights]'));
  }
  /** Everyone's share is 1 until it is changed. */
  function fillWeights(ctx, which, key, list){ if (!list) return; ctx.fill(list); for (const field of list.querySelectorAll('input')) if (field.value === '') field.value = '1'; }

  // ---- Limits, calls and by hand, the score ---------------------------------------------------------------------------------------------------------------------
  const numberPick = (path, words) => `<button type="button" class="fmst-pick" data-act="number" data-number="${path}" aria-haspopup="listbox"><span>${esc(words)}</span>${fa('fa-chevron-down')}</button>`;
  const NUMBERS = {
    max_open_leads:{ all:[0, 5, 10, 15, 20, 30, 50], say:(n) => n ? String(n) : L('no_limit', 'No limit'), read:(words) => /^\d+$/.test(words) ? Number(words) : null },
    max_open_opportunities:{ all:[0, 1, 2, 3, 5], say:(n) => n ? String(n) : L('no_limit', 'No limit'), read:(words) => /^\d+$/.test(words) ? Number(words) : null },
    reassign_limit:{ all:[1, 2, 3, 5], say:(n) => String(n), read:(words) => /^\d+$/.test(words) && Number(words) <= 20 ? Number(words) : null },
    reassign_after_minutes:{ all:[0, 5, 10, 15, 30, 60, 120, 240, 1440], say:spans, read:(words) => { const [, n, unit] = /^(\d+)\s*(h|hour|hours|d|day|days|m|min|minutes)?$/i.exec(words) || []; const minutes = Number(n) * (/^h/i.test(unit || '') ? 60 : /^d/i.test(unit || '') ? 1440 : 1); return n && minutes <= 10080 ? minutes : null; } }
  };
  function limitsPage(ctx, which){
    const limits = which.get('limits');
    return { title:L('set_limits', 'Limits'), html:`<div data-doc="routes">${group(L('set_each_person', 'Each person'), `${row({ label:L('set_max_open', 'Most open {leads}', { leads:leads() }), control:numberPick('max_open_leads', NUMBERS.max_open_leads.say(limits.max_open_leads)) })}${toggle('limits.notify', L('set_notify_owner', 'Tell them when one is theirs'))}`)}
      ${group(L('set_not_touched', 'Not touched'), `${row({ label:L('set_pass_on', 'Pass it on after'), control:numberPick('reassign_after_minutes', spans(limits.reassign_after_minutes)) })}${fold('limits.reassign_after_minutes', row({ label:L('set_times', 'Times at most'), control:numberPick('reassign_limit', String(limits.reassign_limit)) }))}`)}
      ${group(L('set_nobody_can', 'When nobody can take it'), `<div class="fmst-block">${part('people', 'limits.fallback_user_ids', { add:L('set_add_person', 'Add person'), everyone:L('set_nobody', 'Nobody') })}</div>`)}
      ${group(term('crm.contact', 'Contact'), row({ label:L('set_open_sales', 'Most open {leads} of one contact', { leads:leads() }), control:numberPick('max_open_opportunities', NUMBERS.max_open_opportunities.say(limits.max_open_opportunities)) }))}</div>`,
    ready(){ ctx.redraw = null; } };
  }
  function callsPage(ctx, which){
    const limits = which.get('limits'), manual = pipelines(ctx).find((one) => one.id === limits.manual_template_id);
    const answers = [['new_lead', L('set_new_lead', 'New {lead}', { lead:lead() })], ['log', L('set_only_logged', 'Only logged')]];
    return { title:L('set_calls_and_hand', 'Calls and added by hand'), html:`<div data-doc="routes">${group(L('set_missed_call', 'A missed call from'), `${row({ icon:'fa-phone-slash', label:L('set_unknown_number', 'A new number'), control:seg('limits.unknown_numbers', answers, L('set_unknown_number', 'A new number')) })}${row({ icon:'fa-address-book', label:L('set_known_contact', 'Someone you know'), control:seg('limits.known_contacts', answers, L('set_known_contact', 'Someone you know')) })}`)}
      ${group(L('set_by_hand', 'Added by hand'), row({ icon:'fa-user-pen', label:L('set_starts_in', 'Starts in'), control:pick('manual', 'fa-diagram-next', manual?.name || limits.manual_template_id) }))}</div>`, ready(){ ctx.redraw = null; } };
  }
  const scoreFields = (ctx) => array(ctx.data.scoreFields).filter((one) => !['cf.crm.routed_at', 'cf.crm.route_count'].includes(one.key)).map((one) => ({ key:one.key, label:term(one.term, one.label) || one.label, type:one.type === 'contact' ? 'text' : one.type, options:one.options, group:one.group === 'fields' ? L('project_fields', 'Fields') : one.group === 'funnel' ? term('crm.funnel', 'Funnel') : '' })).sort((a, b) => a.group.localeCompare(b.group));
  async function scorePage(ctx, which){
    await ctx.read('score-fields', async () => { const all = await api().query(ctx.org, { collection:'opportunities', definition:{ filter:{ match:'all', rules:[] } }, limit:1 }); ctx.data.scoreFields = array(all.fields); return true; });
    const fields = scoreFields(ctx), own = object(which.get('custom')).scoring;
    return {
      title:term('crm.lead_score', 'Lead score'), tools:button(L('add_rule', 'Add a rule'), 'data-act="score-add" aria-haspopup="listbox"', { icon:'fa-plus' }),
      html:`<div data-doc="routes">${own ? group('', row({ icon:'fa-code', label:L('set_own_score', 'Your own program works out the score'), control:button(L('set_use_rules', 'Use these rules'), 'data-act="own-off" data-own="scoring_source"') })) : ''}${group('', toggle('score.enabled', L('set_score_on', 'Score {leads}', { leads:leads() })))}${fold('score.enabled', '<section class="fmst-group"><div class="fmst-card vws-lines" data-lines></div></section>')}</div>`,
      ready(view){
        const host = view.querySelector('[data-lines]');
        ctx.scoreOpen ||= '';
        ctx.redraw = () => {
          if (!host.isConnected) return;
          const keys = keysOf(which.get('score'));
          patch(host, keys.length ? keys.map((key) => { const one = which.get(`score.by.${key}`), say = C.say(one.conditions, fields); return { key, html:`<div class="vws-score"><div class="vws-line"><div class="vws-say"><button type="button" class="vws-chip is-wide" data-do="score" aria-expanded="false"><span>${esc(clean(one.label) || say || L('every_lead', 'Every lead'))}</span></button></div><div class="vws-end">${input(`score.by.${key}.points`, { type:'number', label:L('points', 'Points'), width:'84px', attrs:'min="-1000" max="1000" step="1"' })}<button type="button" class="fmst-x" data-do="score-drop" aria-label="${esc(L('remove', 'Remove'))}">${fa('fa-xmark')}</button></div></div><div class="fmst-fold"><div><div class="fmst-block"><div data-conditions></div>${input(`score.by.${key}.label`, { label:L('name', 'Name'), placeholder:L('name', 'Name'), width:'min(320px,100%)', attrs:'maxlength="120"' })}</div></div></div></div>` }; }) : [{ key:'none', html:`<div class="fmst-block fmst-note">${esc(L('set_no_rules', 'No rules yet'))}</div>` }]);
          ctx.fill(host);
          if (ctx.scoreOpen) unfold(ctx.scoreOpen, true);
        };
        const unfold = (key, open) => {
          for (const el of host.querySelectorAll('.vws-score')) {
            const on = open && el.dataset.key === key, place = el.querySelector('[data-conditions]'), foldEl = el.querySelector('.fmst-fold');
            if (on && !place.firstElementChild) C.edit(place, { fields, value:which.get(`score.by.${key}.conditions`), onChange(value){ which.set(`score.by.${key}.conditions`, value); const say = el.querySelector('[data-do=score] span'); if (say && !clean(which.get(`score.by.${key}.label`))) say.textContent = C.say(value, fields) || L('every_lead', 'Every lead'); el.drawnAs = null; } });
            foldEl.classList.toggle('open', on); foldEl.inert = !on; el.querySelector('[data-do=score]').setAttribute('aria-expanded', String(on));
          }
          ctx.scoreOpen = open ? key : '';
        };
        for (const one of host.querySelectorAll('.fmst-fold')) one.inert = true;
        ctx.redraw();
        host.addEventListener('click', (event) => {
          const hit = event.target.closest('[data-do]'), key = hit?.closest('[data-key]').dataset.key;
          if (hit?.dataset.do === 'score') unfold(key, ctx.scoreOpen !== key);
          if (hit?.dataset.do === 'score-drop') { which.set(`score.by.${key}.gone`, true); if (ctx.scoreOpen === key) ctx.scoreOpen = ''; ctx.redraw(); }
        });
      }
    };
  }
  S.define({
    id:'leads', icon:'fa-user-check', title:() => L('set_leads', 'Who gets {leads}', { leads:leads() }), search:() => L('set_leads', 'Who gets {leads}', { leads:leads() }),
    find:'lead routing assign owner round robin rotation distribution territory new lead notification first call missed call lead score scoring pass on reassign', allowed:(ctx) => ctx.manage(),
    load:(ctx) => ctx.loadRoutes(),
    draw(ctx, sub){
      const which = theDoc(ctx);
      which.changed = null;
      return !sub ? mainPage(ctx, which) : sub === 'limits' ? limitsPage(ctx, which) : sub === 'calls' ? callsPage(ctx, which) : sub === 'score' ? scorePage(ctx, which) : detailPage(ctx, which, sub);
    },
    act(ctx, name, hit){
      const which = theDoc(ctx), key = ctx.data.detail;
      if (name === 'new') return newMenu(ctx, which, hit);
      if (name === 'pipeline') return pipelineMenu(ctx, which, key, hit);
      if (name === 'tell') return tellMenu(ctx, which, key, hit);
      if (name === 'stage') { const one = of(which, key), stages = pipelines(ctx).find((to) => to.id === one.template_id)?.stages || []; return menu(hit, [{ id:'', label:L('set_first_stage', 'The first'), on:!one.stage_id }, ...stages.map((stage) => ({ id:stage.id, label:stage.title, on:stage.id === one.stage_id }))], (item) => { which.set(`${base(key)}.stage_id`, item.id); ctx.redraw?.(); }, { label:term('work.stage', 'Stage') }); }
      if (name === 'remove') return ctx.confirm(hit, L('set_remove_line', 'Remove this rule'), () => { which.set(`${base(key)}.gone`, true); ctx.go('leads', ''); });
      if (name === 'calls-rule') return root.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'automations' }, { source:'views-settings' });
      if (name === 'number') { const path = hit.dataset.number, about = NUMBERS[path], now = which.get(`limits.${path}`); return menu(hit, [...new Set([...about.all, now])].sort((a, b) => a - b).map((n) => ({ id:String(n), n, label:about.say(n), on:n === now })), (item) => { which.set(`limits.${path}`, item.n); hit.querySelector('span').textContent = about.say(item.n); ctx.fill(ctx.host); }, { search:true, make:(words) => { const n = about.read(words); return n === null ? null : { id:String(n), n, label:about.say(n) }; } }); }
      if (name === 'manual') { const now = which.get('limits.manual_template_id'); return menu(hit, pipelines(ctx).map((one) => ({ id:one.id, label:one.name, on:one.id === now })), (item) => { which.set('limits.manual_template_id', item.id); hit.querySelector('span').textContent = item.label; }, { label:term('crm.pipeline', 'Pipeline') }); }
      if (name === 'own-off') return ctx.confirm(hit, L('set_drop_program', 'Remove the program'), () => ctx.once(async () => { await which.flush(); await api().saveLeadRoutes(ctx.org, ctx.branch, { custom:{ [hit.dataset.own]:'' } }); ctx.again('routes'); ctx.refresh(); }));
      if (name === 'score-add') {
        const fields = scoreFields(ctx), items = []; let head = '';
        for (const field of fields) { if (field.group && field.group !== head) items.push({ head:head = field.group }); items.push({ id:field.key, label:field.label, field }); }
        return menu(hit, items, (item) => {
          const id = newId('points'), key = keyOf(id);
          insert(which, 'score', key, { id, label:'', conditions:{ match:'all', rules:[{ field:item.id, operator:'is_present' }] }, points:10 });
          if (!which.get('score.enabled')) which.set('score.enabled', true);
          ctx.scoreOpen = key; ctx.redraw?.(); ctx.fill(ctx.host);
        }, { label:L('add_rule', 'Add a rule') });
      }
      return undefined;
    }
  });
})(window);

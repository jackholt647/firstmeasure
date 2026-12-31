/* public/libraries/apps/settings/scopes.js
 *
 * Settings › Project Scopes, on the settings kit (docs/architecture/settings.md): the company's scopes, how new projects
 * start, and one scope opened. A scope is a page (`scope:<id>`) and each part of it a page inside (`scope:<id>/<part>`,
 * then `/<what is open there>`). What a scope makes is listed by scope-artifacts.js, what sets it off by scope-events.js.
 *
 * Three records save themselves: a scope with its expected version, the switches with their revision, and how projects
 * start with its own. A change saves the scope for new projects; the projects running it keep the version they started.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || K.app('project_scopes')) return;
  const { esc, clean, object, array, clone, fa, row, group, sw, toggle, seg, input, words, fold, part, button, empty, menu, locale } = K;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('settings-scopes', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const api = () => root.PlatformAPI.scopes;
  const tell = (name, detail) => root.dispatchEvent(new CustomEvent(name, { detail }));

  const color = (value) => /^#[0-9a-f]{6}$/i.test(clean(value)) ? clean(value) : '#667085';
  const icon = (value) => { const name = clean(value).replace(/^fa(-solid|s)?\s+/, ''); return /^fa-[a-z0-9-]+$/i.test(name) ? name : 'fa-layer-group'; };
  const tile = (scope) => `<span class="scs-tile" style="--scs:${esc(color(scope.color))}">${fa(icon(scope.icon))}</span>`;
  const count = (value) => new Intl.NumberFormat(locale()).format(value);

  // ---- What is read --------------------------------------------------------------------------------------------------

  /** A scope as it is saved: its definition with what the list keeps beside it. */
  const definitionOf = (one) => ({ ...object(one.definition), id:one.id, name:one.name, description:one.description || '', details:one.details || '', color:one.color || '', icon:one.icon || '', status:one.status || 'active', sort_order:Number(one.sort_order || 0) });
  const categoriesOf = (one) => array(one.definition?.category_ids ?? one.category_ids).map(String);
  const inUse = (one) => one.enabled !== false;
  const scopeOf = (ctx, id) => array(ctx.data.scopes).find((one) => one.id === id);
  const scopeName = (ctx, id) => clean(scopeOf(ctx, id)?.name) || id;
  const listed = (ctx) => ctx.read('scopes', async () => {
    const [list, flags, routing, categories, departments] = await Promise.all([
      api().list(ctx.org, ctx.branch, { include_disabled:true, includeDisabled:true, include_archived:true, includeArchived:true }),
      api().flags(ctx.org, ctx.branch), api().routing(ctx.org, ctx.branch), api().categories(ctx.org),
      Promise.resolve(root.PlatformAPI.workforce?.departments?.(ctx.org)).catch(() => null)
    ]);
    ctx.data.scopes = array(list?.templates).filter((one) => one.status !== 'archived');
    ctx.data.flags = flags; ctx.data.routing = routing; ctx.data.categories = array(categories?.categories);
    const catalog = object(departments?.catalog);
    ctx.data.departments = array(catalog.departments).filter((one) => one.status !== 'archived');
    ctx.data.departmentsWord = clean(catalog.terminology?.department?.plural) || t('departments', 'Departments');
    return true;
  });
  /** What each part of a scope holds, for the numbers beside its rows. */
  const partsOf = (ctx, id) => ctx.read(`parts:${id}`, () => api().artifacts(ctx.org, ctx.branch, id));
  const people = (ctx) => ctx.read('people', async () => {
    const [users, roles] = await Promise.all([root.PlatformAPI.workforce.users(ctx.org, ctx.branch).catch(() => ({})), root.PlatformAPI.workforce.accessRoles(ctx.org).catch(() => ({}))]);
    ctx.data.roles = array(roles.roles).filter((one) => one.status !== 'archived').map((one) => ({ id:clean(one.id), name:clean(one.name) }));
    ctx.data.everyone = array(users.users || users.items).filter((one) => !['disabled', 'inactive', 'archived'].includes(clean(one.status))).map((one) => ({ id:clean(one.id || one.user_id), name:clean(one.display_name || one.name || [one.first_name, one.last_name].filter(Boolean).join(' ')) || clean(one.email) })).filter((one) => one.id).sort((a, b) => a.name.localeCompare(b.name));
    return true;
  });

  // ---- What is saved -------------------------------------------------------------------------------------------------

  /** A saved scope is what every page shows from now on, and what the rest of the portal hears about. */
  function keep(ctx, saved, more = {}){
    const list = array(ctx.data.scopes), at = list.findIndex((one) => one.id === saved.id);
    if (at < 0) list.push(saved); else list[at] = { ...list[at], ...saved };
    ctx.data.scopes = list;
    tell('fm:scope-templates:updated', { template:saved, ...more });
  }
  const valueOf = (one) => ({ version:Number(one.version || one.current_version || 1), definition:clone(definitionOf(one)), rescheduling:null });
  // What applies to customers' rescheduling until someone sets it (appointments/availability.ts): shown, never saved unasked.
  const RESCHEDULING = { enabled:false, min_notice_minutes:120, booking_horizon_days:45, max_reschedules:3, assignment_mode:'best_available', reschedule_approval:'automatic', reschedule_customer_notification:'none', reschedule_staff_notification:false, reschedule_review_todo:true, reschedule_review_role_ids:[] };
  const scopeDoc = (ctx, id) => ctx.doc(`scope:${id}`, () => ({
    value:valueOf(scopeOf(ctx, id)),
    view:(value) => ({ ...value, rescheduling:{ ...RESCHEDULING, ...object(value.definition?.customer_scheduling), ...object(value.rescheduling) } }),
    before(draft, path){ if (path.startsWith('rescheduling.')) draft.rescheduling = object(draft.rescheduling || draft.definition.customer_scheduling); },
    valid:(value) => clean(value.definition?.name) ? '' : t('name_needed', 'A scope needs a name.'),
    async write(value){
      const definition = value.definition, metadata = definition.work_plan?.metadata;
      if (value.rescheduling) definition.customer_scheduling = { ...object(definition.customer_scheduling), ...value.rescheduling, actions:['reschedule'] };
      if (metadata && !metadata.new_leads_column) delete metadata.new_leads_column;
      const { template } = await api().save(ctx.org, ctx.branch, id, { ...definition, id, expected_version:value.version });
      keep(ctx, template); ctx.fresh(`parts:${id}`);
      return valueOf(template);
    },
    async read(){
      // The whole definition was typed over: putting it on top of someone else's change would undo theirs.
      if (ctx.data.whole === id) throw new Error(t('changed_elsewhere', 'Someone else changed this scope. Open it again to see their version.'));
      const { template } = await api().get(ctx.org, ctx.branch, id);
      keep(ctx, template);
      return valueOf(template);
    }
  }));

  // A path is split at its dots, so a scope whose id has one is named without them here.
  const flagKey = (id) => id.replaceAll('.', '~');
  const flagsDoc = (ctx) => ctx.doc('flags', () => {
    const shape = (from) => { const saved = object(from?.flags || from?.configuration?.flags); return { revision:Number(from?.revision ?? from?.configuration?.revision ?? 0) || 0, saved, on:Object.fromEntries(ctx.data.scopes.map((one) => [flagKey(one.id), one.id in saved ? saved[one.id] !== false : inUse(one)])) }; };
    return {
      value:shape(ctx.data.flags),
      async write(value){
        const flags = { ...value.saved, ...Object.fromEntries(ctx.data.scopes.map((one) => [one.id, value.on[flagKey(one.id)] !== false])) };
        const result = shape(await api().saveFlags(ctx.org, ctx.branch, { expected_revision:value.revision, flags }));
        for (const one of ctx.data.scopes) one.enabled = flags[one.id];
        tell('fm:scope-flags:updated', { revision:result.revision, flags }); tell('fm:scope-templates:updated', { scope_flags:flags });
        return { revision:result.revision, saved:flags };
      },
      read:async () => shape(await api().flags(ctx.org, ctx.branch))
    };
  });

  /** How projects start, as it is edited: `to` is the scope a lead starts in, '' for none yet (it stays a new lead). */
  const startOf = (from) => {
    const it = object(from?.routing || from?.data || from), to = (one) => one.entry === 'unscoped' ? '' : clean(one.template_id);
    return { ...it, revision:Number(it.revision ?? from?.revision ?? 0) || 0, to:it.default_entry === 'unscoped' ? '' : clean(it.default_template_id), split:it.routing_mode === 'formula', limit:Number(it.max_open_opportunities) ? String(it.max_open_opportunities) : '',
      rules:array(it.rules).map((rule) => ({ ...rule, enabled:rule.enabled !== false, to:to(rule), formula:{ match:rule.formula?.match === 'any' ? 'any' : 'all', conditions:array(rule.formula?.conditions).map((one) => one.field === 'lead_source.kind' && one.operator === 'in' && !Array.isArray(one.value) ? { ...one, value:clean(one.value).split(',').map(clean).filter(Boolean) } : one) } })) };
  };
  const startDoc = (ctx) => ctx.doc('start', () => ({
    value:startOf(ctx.data.routing),
    // Another scope has other stages.
    before(draft, path){ const at = /^rules\.(\d+)\.to$/.exec(path); if (at && draft.rules[at[1]]) delete draft.rules[at[1]].stage_id; },
    valid:(value) => !/^\d*$/.test(clean(value.limit)) ? t('limit_wrong', 'Enter a whole number, or nothing for no limit.') : value.rules.some((rule) => !rule.formula.conditions.every((one) => clean(one.field))) ? t('field_needed', 'Choose what to look at.') : '',
    async write({ revision, to, split, limit, rules, updated_at:_at, ...rest }){
      const entry = (id) => id ? { entry:'scope', template_id:id } : { entry:'unscoped', template_id:'' };
      const data = { ...rest, schema_version:3, default_entry:entry(to).entry, default_template_id:to || rest.default_template_id || 'sales_pipeline', routing_mode:split ? 'formula' : 'default', max_open_opportunities:Number(limit) || 0,
        rules:rules.map(({ to:next, ...rule }) => ({ ...rule, ...entry(next), formula:{ ...rule.formula, conditions:rule.formula.conditions.map((one) => ({ ...one, value:Array.isArray(one.value) ? one.value.join(',') : one.value })) } })) };
      const result = await api().saveRouting(ctx.org, ctx.branch, { expected_revision:revision, data });
      ctx.data.routing = result;
      tell('fm:intake-routing:updated', startOf(result));
      return { revision:startOf(result).revision };
    },
    read:async () => startOf(await api().routing(ctx.org, ctx.branch))
  }));

  const categoriesDoc = (ctx) => ctx.doc('categories', () => ({
    value:{ list:clone(ctx.data.categories) },
    valid:(value) => value.list.every((one) => clean(one.label)) ? '' : t('category_needed', 'A category needs a name.'),
    async write(value){
      const saved = await api().saveCategories(ctx.org, { categories:value.list.map((one) => ({ id:one.id, label:clean(one.label), ...(one.enabled === false ? { enabled:false } : {}) })) });
      ctx.data.categories = array(saved?.categories);
    }
  }));

  // ---- Choosing from a list ------------------------------------------------------------------------------------------

  /* options: { items:[{ id, label, note?, icon? }], multi, none (what nothing chosen means), inherit (a choice that takes the value away), not:{ id: the one it cannot be with } } */
  function choose(host, at){
    const { items, multi = false, none = '', inherit = '', not = {}, label = '' } = at.options;
    const chosen = () => multi ? array(at.get()) : [clean(at.get())];
    const draw = () => {
      const names = items.filter((one) => chosen().includes(one.id)).map((one) => one.label), own = !inherit || at.get() !== undefined;
      host.innerHTML = `<button type="button" class="fmst-pick" data-choose aria-label="${esc(label)}"><span>${esc(own ? names.join(', ') || none || (multi ? '' : clean(at.get())) : inherit)}</span>${fa('fa-chevron-down')}</button>`;
    };
    draw();
    at.redraw(draw);
    host.addEventListener('click', (event) => {
      const hit = event.target.closest('[data-choose]');
      if (!hit) return;
      const all = [...(inherit ? [{ id:'\u0000', label:inherit }] : []), ...items], mark = () => all.forEach((one) => { one.on = one.id === '\u0000' ? at.get() === undefined : (!inherit || at.get() !== undefined) && chosen().includes(one.id); });
      mark();
      menu(hit, all, (item) => {
        if (item.id === '\u0000') at.set(undefined);
        else if (!multi) at.set(item.id);
        else at.set(item.on ? chosen().filter((id) => id !== item.id) : [...chosen().filter((id) => id !== not[item.id]), item.id]);
        hit.firstElementChild.textContent = ''; mark();
        const names = items.filter((one) => chosen().includes(one.id)).map((one) => one.label);
        hit.firstElementChild.textContent = inherit && at.get() === undefined ? inherit : names.join(', ') || none;
        return !multi || item.id === '\u0000' ? undefined : false;
      }, { label });
    });
  }
  const pick = (path, options) => part('choose', path, options);
  /** The scopes something can start in: the ones in use, and the one it says now. */
  const startItems = (ctx, now, unscoped = false) => [
    ...(unscoped ? [{ id:'', label:t('no_scope_yet', 'No scope yet: a new lead') }] : []),
    ...ctx.data.scopes.filter((one) => inUse(one) || one.id === now).map((one) => ({ id:one.id, label:inUse(one) ? one.name : t('off_name', '{name} (off)', { name:one.name }) }))
  ];

  // ---- The parts of a scope ------------------------------------------------------------------------------------------

  /** Grouped as someone thinks of a job; the ids are what links call them. */
  const PARTS = () => [
    [t('part_work', 'Work'), [['boards', t('part_boards', 'Stages'), 'fa-table-columns'], ['todos', t('part_todos', 'To-dos'), 'fa-list-check'], ['checklists', t('part_checklists', 'Checklists'), 'fa-clipboard-check'], ['fields', t('part_fields', 'Project fields'), 'fa-sliders'], ['workflows', t('part_workflows', 'Visit steps'), 'fa-route'], ['transitions', t('part_transitions', 'Scopes it starts'), 'fa-code-branch']]],
    [t('part_schedule', 'Schedule'), [['events', t('part_events', 'Calendar events'), 'fa-calendar-days'], ['scheduling', t('part_scheduling', 'Customers can reschedule'), 'fa-calendar-check']]],
    [t('part_money', 'Materials and money'), [['materials', t('part_materials', 'Materials'), 'fa-boxes-stacked'], ['resources', t('part_resources', 'Labor and equipment'), 'fa-helmet-safety'], ['payments', t('part_payments', 'Payments'), 'fa-coins']]],
    [t('part_messages', 'Documents and messages'), [['documents', t('part_documents', 'Documents'), 'fa-file-signature'], ['communications', t('part_communications', 'Emails and texts'), 'fa-comments'], ['notifications', t('part_notifications', 'Notifications'), 'fa-bell'], ['calls', t('part_calls', 'Calls'), 'fa-phone'], ['portal', t('part_portal', 'Customer portal'), 'fa-window-maximize']]],
    [t('part_behind', 'Behind it'), [['automations', t('part_automations', 'Automations'), 'fa-bolt'], ['other', t('part_other', 'Other'), 'fa-cubes'], ['developer', t('part_developer', 'Developer'), 'fa-code']]]
  ];
  const partName = (id) => PARTS().flatMap(([, all]) => all).find(([one]) => one === id)?.[1] || '';
  /** 'scope:roofing/todos/what' -> { id, part, what } */
  const readPage = (page) => { const [id, one = '', ...rest] = clean(page).replace(/^scope:/, '').split('/'); return { id, part:one, what:rest.join('/') }; };

  const ICONS = ['fa-house-chimney', 'fa-house', 'fa-helmet-safety', 'fa-hammer', 'fa-screwdriver-wrench', 'fa-utensils', 'fa-paint-roller', 'fa-faucet', 'fa-bolt', 'fa-solar-panel', 'fa-door-open', 'fa-border-all', 'fa-building', 'fa-tree', 'fa-truck', 'fa-clipboard-check', 'fa-ruler-combined', 'fa-calendar-check', 'fa-handshake', 'fa-file-signature', 'fa-layer-group', 'fa-diagram-project', 'fa-toolbox', 'fa-shield-halved'];
  const COLORS = ['#dc2626', '#ea580c', '#ca8a04', '#65a30d', '#16a34a', '#0f766e', '#0891b2', '#2563eb', '#7c3aed', '#c026d3', '#475467'];

  function stagesOf(definition){
    const roots = array(definition.work_plan?.root_nodes);
    return roots.flatMap((from, rootAt) => array(from.children).map((node, at) => ({ node, path:['work_plan', 'root_nodes', rootAt, 'children', at], first:rootAt === 0 }))).filter(({ node }) => clean(node.terminology_key).endsWith('stage'));
  }
  /** What is on a stage: its own to-do and everything under it that is one, or a step that something else finishes. */
  function workOf({ node, path }){
    const found = [], visit = (one, at, own) => {
      const todo = one.actionable === true || one.show_in_todo_list === true;
      if (todo || (!own && !array(one.children).length)) found.push({ node:one, todo, path:at });
      array(one.children).forEach((child, index) => visit(child, [...at, 'children', index], false));
    };
    visit(node, path, true);
    return found;
  }

  // ---- The scopes ----------------------------------------------------------------------------------------------------

  function drawList(ctx){
    const doc = flagsDoc(ctx), all = [...ctx.data.scopes].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0) || clean(a.name).localeCompare(clean(b.name)));
    const on = (one) => doc.get(`on.${flagKey(one.id)}`) !== false, start = startDoc(ctx).get('to'), used = all.filter(on), off = all.filter((one) => !on(one));
    const line = (one) => `<div class="fmst-row scs-line" data-name="${esc(`${one.name} ${one.description || ''}`.toLowerCase())}"><button type="button" data-go="scopes|scope:${esc(one.id)}">${tile(one)}<span class="fmst-row-text"><b>${esc(one.name || one.id)}</b>${one.description ? `<small>${esc(one.description)}</small>` : ''}</span>${one.id === start ? `<span class="fmst-chip" title="${esc(t('start_here_tip', 'New leads start in this scope'))}">${esc(t('start_here', 'New leads'))}</span>` : ''}<span class="fmst-go">${fa('fa-chevron-right')}</span></button>${sw(`on.${flagKey(one.id)}`, one.name || one.id, `data-scope-on="${esc(one.id)}"`)}</div>`;
    const known = array(ctx.data.categories).filter((one) => one.enabled !== false), placed = new Set();
    const groups = known.map((category) => ({ label:category.label, list:used.filter((one) => !placed.has(one.id) && categoriesOf(one).includes(category.id)).map((one) => { placed.add(one.id); return one; }) }));
    groups.push({ label:groups.some((one) => one.list.length) ? t('other_scopes', 'Other') : '', list:used.filter((one) => !placed.has(one.id)) });
    const shown = groups.filter((one) => one.list.length);
    return {
      title:t('title', 'Project Scopes'),
      tools:button(t('add', 'Add'), 'data-go="scopes|new"', { icon:'fa-plus', tone:'primary' }),
      html:`<div data-doc="flags">${all.length > 12 ? `<label class="fmst-input scs-find">${fa('fa-magnifying-glass')}<input type="search" data-find placeholder="${esc(t('find', 'Find a scope'))}" aria-label="${esc(t('find', 'Find a scope'))}"></label>` : ''}
        ${shown.map((one) => group(one.label, one.list.map(line).join(''))).join('') || (off.length ? '' : empty('fa-layer-group', t('no_scopes', 'No scopes yet')))}
        ${off.length ? `<section class="fmst-group"><div class="fmst-card"><button type="button" class="fmst-row" data-act="off" aria-expanded="${!used.length}"><span class="fmst-row-text"><b>${esc(t('not_used', 'Turned off'))}</b></span><span class="fmst-value">${count(off.length)}</span><span class="fmst-go">${fa('fa-chevron-down')}</span></button><div class="fmst-fold${used.length ? '' : ' open'}"${used.length ? ' inert' : ''}><div>${off.map(line).join('')}</div></div></div></section>` : ''}</div>`,
      ready(view){
        // Where new leads start stays on: something has to be there for them.
        view.addEventListener('change', (event) => {
          const field = event.target;
          if (!field.dataset.scopeOn || field.checked || field.dataset.scopeOn !== startDoc(ctx).get('to')) return;
          event.stopPropagation(); field.checked = true;
          ctx.say('wait', t('start_first', 'New leads start here. Choose another scope for them first, under New projects.'));
        });
        view.addEventListener('input', (event) => {
          if (event.target.dataset.scopeOn) { event.stopPropagation(); return; }
          if (event.target.dataset.find === undefined) return;
          const say = clean(event.target.value).toLowerCase(), folded = view.querySelector('[data-act=off]');
          for (const one of view.querySelectorAll('[data-name]')) one.hidden = !!say && !one.dataset.name.includes(say);
          for (const one of view.querySelectorAll('.fmst-group')) one.hidden = !!say && ![...one.querySelectorAll('[data-name]')].some((each) => !each.hidden);
          if (say && folded?.getAttribute('aria-expanded') === 'false') unfold(folded, true);
        });
      }
    };
  }
  function unfold(hit, open){ hit.setAttribute('aria-expanded', String(open)); hit.nextElementSibling.classList.toggle('open', open); hit.nextElementSibling.inert = !open; }

  // ---- A new one -----------------------------------------------------------------------------------------------------

  const library = (ctx) => ctx.read('library', async () => array((await api().library(ctx.org, ctx.branch))?.templates));
  async function drawLibrary(ctx){
    const all = await library(ctx), line = (one) => row({ tag:'button', attrs:`data-go="scopes|new:${esc(one.id)}"`, icon:tile(one), label:one.name, note:one.description, chevron:true });
    const likely = all.filter((one) => one.suggested), rest = all.filter((one) => !one.suggested);
    return { title:t('add_title', 'Add a scope'), html:`${group('', row({ tag:'button', attrs:'data-go="scopes|new:scratch"', icon:`<span class="scs-tile">${fa('fa-plus')}</span>`, label:t('scratch', 'Start from nothing'), chevron:true }))}
      ${likely.length ? group(t('suggested', 'Suggested'), likely.map(line).join('')) : ''}${rest.length ? group(likely.length ? t('all_templates', 'All') : t('from_template', 'Start from one of these'), rest.map(line).join('')) : ''}` };
  }
  const SCRATCH = () => ({ schema_version:1, id:'new_project_scope', category_ids:['production'], name:'', description:'', details:'', color:'#2563eb', icon:'fa-diagram-project', status:'active', proposal:{ piece_types:['new_project_scope'], selectable:true }, fields:[], work_plan:{ title:'', terminology:{ phase:'Phase', stage:'Stage', task:'To-do', board:'Board' }, metadata:{ board_color:'#2563eb' }, root_nodes:[{ id:'new_project_scope_phase', title:t('new_scope', 'New Project Scope'), terminology_key:'work.phase', completion_mode:'all_children', metadata:{ color:'#2563eb', board_id:'new_project_scope' }, children:[{ id:'newly_sold_stage', title:t('newly_sold', 'Newly sold'), terminology_key:'work.stage', actionable:true, completion_mode:'manual', metadata:{ color:'#2563eb' } }] }] }, metadata:{ preset:false, created_in:'project_scopes', scratch:true } });
  async function drawNew(ctx, from){
    const base = from === 'scratch' ? null : (await library(ctx)).find((one) => one.id === from);
    if (from !== 'scratch' && !base) return { title:t('add_title', 'Add a scope'), html:empty('fa-layer-group', t('template_gone', 'That starting point is no longer there.')) };
    const taken = new Set(ctx.data.scopes.map((one) => clean(one.name).toLowerCase())), kinds = ctx.data.categories.filter((one) => one.enabled !== false);
    let name = base ? clean(base.name) : '';
    if (taken.has(name.toLowerCase())) { let next = 2; while (taken.has(`${name} ${next}`.toLowerCase())) next += 1; name = `${name} ${next}`; }
    ctx.data.draft = { base, name, category:(base ? categoriesOf(base) : ['production']).find((id) => kinds.some((one) => one.id === id)) || kinds.find((one) => !one.builtin)?.id || kinds[0]?.id || '' };
    return {
      title:base ? t('add_from', 'New scope from {name}', { name:base.name }) : t('add_title', 'Add a scope'),
      html:`${group('', `${row({ label:t('name', 'Name'), control:`<span class="fmst-input scs-new"><input type="text" data-new-name value="${esc(name)}" maxlength="300" aria-label="${esc(t('name', 'Name'))}" autocomplete="off"></span>` })}${kinds.length > 1 ? row({ label:t('category', 'Category'), control:`<button type="button" class="fmst-pick" data-act="new-category"><span>${esc(kinds.find((one) => one.id === ctx.data.draft.category)?.label || '')}</span>${fa('fa-chevron-down')}</button>` }) : ''}`)}<div class="fmst-foot scs-foot">${button(t('create', 'Create'), 'data-act="create"', { tone:'primary' })}</div>`,
      ready(view){
        const field = view.querySelector('[data-new-name]');
        field.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); view.querySelector('[data-act=create]').click(); } });
        if (root.matchMedia?.('(hover:hover)').matches) { field.focus({ preventScroll:true }); field.select(); }
      }
    };
  }
  /** The board a template names is itself: the copy's names the copy. */
  const renameBoard = (value, from, to) => Array.isArray(value) ? value.map((one) => renameBoard(one, from, to)) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, key === 'board_id' && one === from ? to : renameBoard(one, from, to)])) : value;
  async function create(ctx, hit, view){
    const { base, category } = ctx.data.draft, name = clean(view.querySelector('[data-new-name]').value);
    if (!name) { ctx.say('wait', t('name_needed', 'A scope needs a name.')); view.querySelector('[data-new-name]').focus(); return; }
    const ids = new Set([...ctx.data.scopes.map((one) => one.id), ...array(await library(ctx).catch(() => [])).map((one) => one.id)]);
    const slug = name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'project_scope';
    let id = slug; for (let next = 2; ids.has(id); next += 1) id = `${slug}_${next}`;
    const { expected_version:_version, ...from } = clone(base ? base.definition : SCRATCH());
    const next = { ...renameBoard(from, base ? base.id : 'new_project_scope', id), id, name, status:'active', category_ids:category ? [category] : [] };
    next.metadata = { ...object(next.metadata), preset:false, created_in:'project_scopes', ...(base ? { based_on_preset:base.id, library_template_id:base.id } : {}) };
    next.work_plan = { ...object(next.work_plan), title:name };
    if (!base) { next.proposal = { ...object(next.proposal), piece_types:[id] }; next.work_plan.root_nodes[0].title = name; }
    hit.disabled = true; ctx.say('saving');
    try {
      const { template } = await api().save(ctx.org, ctx.branch, id, next);
      keep(ctx, { enabled:true, ...template }, { created:true, based_on:base ? base.id : 'scratch' });
      // The switches are read again: they know the new scope now.
      ctx.data.flags = await api().flags(ctx.org, ctx.branch).catch(() => ctx.data.flags);
      ctx.forget('flags'); ctx.fresh('library');
      ctx.say('saved'); ctx.go('scopes', `scope:${id}`);
    } catch (error) { hit.disabled = false; ctx.say('failed', clean(error?.message) || t('not_created', 'The scope could not be created.')); }
  }

  // ---- One scope -----------------------------------------------------------------------------------------------------

  const gone = () => ({ title:t('title', 'Project Scopes'), html:empty('fa-layer-group', t('scope_gone', 'This scope is no longer there.')) });

  function drawScope(ctx, id){
    const doc = scopeDoc(ctx, id), definition = doc.get('definition'), departments = ctx.data.departments;
    flagsDoc(ctx);
    const look = { color:definition.color, icon:definition.icon }, icons = ICONS.includes(icon(look.icon)) ? ICONS : [icon(look.icon), ...ICONS];
    const line = ([one, label, glyph]) => row({ tag:'button', attrs:`data-go="scopes|scope:${esc(id)}/${one}"${one === 'other' ? ' hidden' : ''}`, icon:glyph, label, control:`<span class="fmst-value" data-count="${one}">${one === 'boards' ? count(stagesOf(definition).length) : ''}</span>`, chevron:true });
    return {
      title:clean(definition.name) || id,
      html:`<div data-doc="scope:${esc(id)}">${group('', `<div class="fmst-block fmst-inline scs-name"><button type="button" class="scs-look" data-act="look" aria-expanded="false" aria-label="${esc(t('look', 'Icon and color'))}">${tile(look)}</button>${input('definition.name', { label:t('name', 'Name'), attrs:'data-needed maxlength="300"' })}</div>
          <div class="fmst-fold" data-look inert><div><div class="fmst-block"><div class="scs-colors">${COLORS.map((one) => `<button type="button" data-act="color" data-color="${one}" style="--scs:${one}" aria-label="${esc(one)}" aria-pressed="${color(look.color) === one}"></button>`).join('')}<label class="scs-any" aria-label="${esc(t('any_color', 'Any color'))}">${fa('fa-eye-dropper')}<input type="color" data-any value="${esc(color(look.color))}"></label></div>
            <div class="scs-icons">${icons.map((one) => `<button type="button" data-act="icon" data-icon="${one}" aria-label="${esc(one.replace(/^fa-/, '').replaceAll('-', ' '))}" aria-pressed="${icon(look.icon) === one}">${fa(one)}</button>`).join('')}</div></div></div></div>
          <div class="fmst-block">${input('definition.description', { label:t('description', 'Short description'), placeholder:t('description', 'Short description') })}${words('definition.details', { label:t('notes', 'Instructions and notes'), placeholder:t('notes', 'Instructions and notes'), max:20000 })}</div>
          ${row({ label:t('category', 'Category'), control:pick('definition.category_ids', { multi:true, label:t('category', 'Category'), none:t('no_category', 'None'), not:{ sales:'intake', intake:'sales' }, items:ctx.data.categories.filter((one) => one.enabled !== false || categoriesOf({ definition }).includes(one.id)).map((one) => ({ id:one.id, label:one.label })) }) })}
          ${departments.length > 1 ? row({ label:ctx.data.departmentsWord, control:pick('definition.work_plan.department_ids', { multi:true, label:ctx.data.departmentsWord, none:t('shared_work', 'Everyone'), items:departments.map((one) => ({ id:one.id, label:one.label })) }) }) : ''}`)}</div>
        ${PARTS().map(([title, all]) => group(title, all.map(line).join(''))).join('')}
        <div data-doc="flags">${group('', toggle(`on.${flagKey(id)}`, t('in_use', 'Used for new projects'), { icon:'fa-power-off', attrs:`data-scope-on="${esc(id)}"` }))}</div>`,
      ready(view){
        view.querySelector('[data-any]').addEventListener('input', (event) => { event.stopPropagation(); paint(ctx, view, id, { color:event.target.value }, true); });
        view.addEventListener('change', (event) => {
          if (!event.target.dataset.scopeOn || event.target.checked || id !== startDoc(ctx).get('to')) return;
          event.stopPropagation(); event.target.checked = true;
          ctx.say('wait', t('start_first', 'New leads start here. Choose another scope for them first, under New projects.'));
        });
        const held = (path) => {
          if (path === 'definition.name') ctx.host.querySelector('[data-title]').textContent = doc.get('definition.name');
          // Shared by the scope and the work it makes.
          if (path === 'definition.work_plan.department_ids') doc.set('definition.department_ids', doc.get(path));
        };
        doc.changed = held;
        void Promise.resolve(doc.flush()).then(() => partsOf(ctx, id)).then((found) => { for (const place of view.querySelectorAll('[data-count]')) { const many = object(found.counts)[place.dataset.count]; if (many) { place.textContent = count(many); place.closest('.fmst-row').hidden = false; } } }).catch(() => null);
        return () => { if (doc.changed === held) doc.changed = null; };
      }
    };
  }
  function paint(ctx, view, id, look, soon = false){
    const doc = scopeDoc(ctx, id);
    for (const [key, value] of Object.entries(look)) doc.set(`definition.${key}`, value, { soon });
    const now = doc.get('definition');
    view.querySelector('.scs-look').innerHTML = tile(now);
    for (const one of view.querySelectorAll('[data-color]')) one.setAttribute('aria-pressed', String(one.dataset.color === color(now.color)));
    for (const one of view.querySelectorAll('[data-icon]')) one.setAttribute('aria-pressed', String(one.dataset.icon === icon(now.icon)));
  }

  function drawStages(ctx, id){
    const doc = scopeDoc(ctx, id), definition = doc.get('definition'), departments = ctx.data.departments, stages = stagesOf(definition), canceled = object(definition.work_plan?.metadata?.canceled_column);
    const ground = definition.color || definition.work_plan?.metadata?.board_color, titles = new Map(stages.map(({ node }) => [node.id, node.title || node.id]));
    const step = ({ node, todo, path }) => { const event = array(node.external_triggers).find((one) => one.event)?.event; return row({ tag:'button', attrs:`data-go="scopes|scope:${esc(id)}/${todo ? `todos/todos:${esc(path.join('/'))}` : event ? `automations/${esc(event)}` : 'developer'}"`, icon:todo ? 'fa-list-check' : 'fa-circle-check', label:node.title || node.id, note:todo ? '' : t('milestone', 'Checks itself off'), chevron:true }); };
    const stage = (one) => {
      const work = workOf(one), after = array(one.node.depends_on).map((from) => titles.get(from)).filter(Boolean), more = work.length || departments.length > 1;
      const note = [one.node.description, after.length ? t('after', 'After {names}', { names:after.join(', ') }) : ''].map(clean).filter(Boolean).join(' · ');
      return `${row({ tag:more ? 'button' : 'div', attrs:more ? 'data-act="stage" aria-expanded="false"' : '', icon:`<span class="scs-dot" style="--scs:${esc(color(one.node.color || one.node.metadata?.color || ground))}"></span>`, label:one.node.title || one.node.id, note, control:`${work.length ? `<span class="fmst-value">${count(work.length)}</span>` : ''}${more ? `<span class="fmst-go">${fa('fa-chevron-down')}</span>` : ''}` })}
        ${more ? `<div class="fmst-fold" inert><div class="scs-under">${departments.length > 1 ? row({ icon:'fa-people-group', label:ctx.data.departmentsWord, control:pick(`definition.${one.path.join('.')}.department_ids`, { multi:true, label:ctx.data.departmentsWord, inherit:t('as_the_scope', 'Same as the scope'), none:t('shared_work', 'Everyone'), items:departments.map((each) => ({ id:each.id, label:each.label })) }) }) : ''}${work.map(step).join('')}</div></div>` : ''}`;
    };
    return { html:`<div data-doc="scope:${esc(id)}">${categoriesOf({ definition }).includes('sales') ? group('', toggle('definition.work_plan.metadata.new_leads_column', t('new_leads_column', 'Start the board with new leads'), { note:t('new_leads_note', 'Moving one to a stage starts this scope'), icon:'fa-inbox' })) : ''}
      ${stages.length ? group('', stages.map(stage).join('') + (canceled.id && !stages.some(({ node }) => node.id === canceled.id) ? row({ icon:`<span class="scs-dot" style="--scs:${esc(color(canceled.color))}"></span>`, label:canceled.title || t('canceled', 'Canceled'), note:canceled.description }) : '')) : empty('fa-table-columns', t('no_stages', 'No stages yet'))}</div>` };
  }

  async function drawRescheduling(ctx, id){
    await people(ctx);
    const S = (key) => `rescheduling.${key}`;
    const number = (key, label, after, more) => row({ label, control:input(S(key), { type:'number', width:'128px', label, after, attrs:more }) });
    const on = ctx.can('scheduling.customer_rescheduling');
    return {
      html:`<div data-doc="scope:${esc(id)}">${on ? '' : `<p class="fmst-note scs-note">${esc(t('rescheduling_off', 'Customer rescheduling is off for your company, so this waits until it is on.'))}</p>`}
        ${group('', `${toggle(S('enabled'), t('customers_reschedule', 'Customers can move their appointments'))}${fold(S('enabled'), `
          ${number('min_notice_minutes', t('notice', 'Notice they have to give'), t('minutes', 'min'), 'min="0" step="1"')}
          ${number('booking_horizon_days', t('horizon', 'How far ahead they can book'), t('days', 'days'), 'min="1" max="365"')}
          ${number('max_reschedules', t('most_changes', 'Times they can move it'), '', 'min="0" max="20"')}
          ${row({ label:t('who_comes', 'Who comes'), control:seg(S('assignment_mode'), [['best_available', t('who_best', 'Best available')], ['preserve', t('who_same', 'Same person')], ['customer_choice', t('who_customer', 'They choose')]], t('who_comes', 'Who comes')) })}
          ${row({ label:t('tell_customer', 'Tell the customer'), control:seg(S('reschedule_customer_notification'), [['none', t('tell_portal', 'In the portal')], ['sms', t('tell_text', 'Text')], ['email', t('tell_email', 'Email')], ['both', t('tell_both', 'Both')]], t('tell_customer', 'Tell the customer')) })}
          ${toggle(S('reschedule_staff_notification'), t('tell_team', 'Tell the team about every change'))}`)}`)}
        <div class="fmst-fold" data-when="${S('enabled')}"><div>${group(t('approval', 'Approval'), `${row({ label:t('new_time', 'A new time'), control:seg(S('reschedule_approval'), [['automatic', t('approve_none', 'Applies at once')], ['required', t('approve_first', 'Needs approval')]], t('new_time', 'A new time')) })}${fold(`${S('reschedule_approval')}=required`, `
          ${row({ label:t('who_approves', 'Who approves'), control:pick(S('reschedule_review_role_ids'), { multi:true, label:t('who_approves', 'Who approves'), none:t('any_scheduler', 'Anyone who can'), items:ctx.roles().map((one) => ({ id:one.id, label:one.name })) }) })}
          ${toggle(S('reschedule_review_todo'), t('approval_todo', 'Add a to-do to the project'))}`)}`)}</div></div></div>`
    };
  }

  function drawDeveloper(ctx, id){
    const doc = scopeDoc(ctx, id), definition = doc.value.definition;
    let nodes = 0; const walk = (list) => array(list).forEach((one) => { nodes += 1; walk(one.children); }); walk(definition.work_plan?.root_nodes);
    const facts = [t('fact_id', 'ID {id}', { id }), t('fact_version', 'Version {version}', { version:doc.get('version') }), t('fact_nodes', 'Work items: {count}', { count:nodes }), t('fact_fields', 'Proposal inputs: {count}', { count:array(definition.fields).length }), t('fact_lists', 'Resource lists: {count}', { count:array(definition.resources?.lists || definition.materials?.lists).length })];
    return {
      html:`<div class="scs-code"><p class="fmst-note" data-facts>${facts.map(esc).join(' · ')}</p><textarea class="fmst-words" spellcheck="false" autocapitalize="off" data-json aria-label="${esc(t('definition', 'Scope definition'))}"></textarea><em class="fmst-wrong" data-json-wrong role="alert"></em></div>`,
      ready(view){
        const field = view.querySelector('[data-json]'), wrong = view.querySelector('[data-json-wrong]');
        field.value = JSON.stringify(definition, null, 2);
        field.addEventListener('input', () => {
          let next = null;
          try { next = JSON.parse(field.value); wrong.textContent = next && typeof next === 'object' && !Array.isArray(next) ? '' : t('json_object', 'This has to be one object.'); } catch (error) { wrong.textContent = clean(error?.message); }
          if (wrong.textContent) return;
          ctx.data.whole = id;
          doc.set('definition', { ...next, id }, { soon:true });
        });
        return () => { if (ctx.data.whole === id) void Promise.resolve(doc.flush()).finally(() => { ctx.data.whole = ''; }); };
      }
    };
  }

  /** What a scope makes, and what sets it off: each lists its own (scope-artifacts.js, scope-events.js). */
  async function drawPart(ctx, id, one, what){
    const doc = scopeDoc(ctx, id), place = (to, open = '') => ctx.go('scopes', `scope:${id}/${to}${open ? `/${open}` : ''}`);
    const events = one === 'automations', library = events ? root.FirstMateScopeEvents : root.FirstMateScopeArtifacts;
    if (!library?.mount || (!events && !library.TYPES[one])) return gone();
    if (!await doc.flush()) throw new Error(doc.error || t('not_saved', 'The last change to this scope was not saved.'));
    if (!events) await people(ctx);
    return {
      tools:!events && library.creates(one) ? button(t('add', 'Add'), 'data-act="part-add"', { icon:'fa-plus', tone:'primary' }) : '',
      html:'<div data-part-host></div>',
      ready(view){
        const host = view.firstElementChild;
        let last = null;
        const handle = events
          ? library.mount(host, { orgId:ctx.org, branchId:ctx.branch, templateId:id, event:what.split('/')[0], rule:what.split('/').slice(1).join('/'), onSelect:(open) => ctx.at(`scope:${id}/automations${open ? `/${open}` : ''}`), onArtifact:(artifact) => place(artifact.type, artifact.id) })
          : library.mount(host, { orgId:ctx.org, branchId:ctx.branch, templateId:id, type:one, label:partName(one), selected:what, departments:ctx.data.departments, departmentsLabel:ctx.data.departmentsWord, roles:ctx.roles(), people:ctx.people(), menu,
            onNavigate:(to, focus = {}) => to === 'automations' ? place(to, [focus.event, focus.rule].filter(Boolean).join('/')) : place(to === 'details' ? '' : to, focus.artifact),
            onSelect:(open) => ctx.at(`scope:${id}/${one}${open ? `/${open}` : ''}`),
            onSaving:() => ctx.say('saving'), onSaveError:(error) => { last = { error:true, flush:() => handle?.canLeave() }; ctx.told(last, 'failed', clean(error?.message)); },
            onSaved(template){ if (!template) { ctx.say('saved'); return; } keep(ctx, template); doc.take(valueOf(scopeOf(ctx, id))); ctx.fresh(`parts:${id}`); ctx.say('saved'); } });
        ctx.data.part = handle;
        return () => { void handle?.leave?.(); };
      }
    };
  }

  // ---- How projects start --------------------------------------------------------------------------------------------

  const FIELDS = () => [['lead_source.kind', t('field_kind', 'Where it came from')], ['lead_source.source_path', t('field_source', 'Lead source')], ['lead_source.source_id', t('field_form', 'Form or connection')], ['address', t('field_address', 'Address')], ['title', t('field_title', 'Project name')], ['summary', t('field_summary', 'What they asked for')], ['lead_source.received_local.hour', t('field_hour', 'Hour it arrived')], ['lead_source.received_local.weekday', t('field_day', 'Day it arrived')]];
  const KINDS = () => [['web_form', t('kind_form', 'Website forms')], ['missed_call', t('kind_call', 'Missed calls')], ['manual_lead', t('kind_manual', 'Entered by your team')], ['live_chat', t('kind_chat', 'Website chat')], ['email_lead', t('kind_email', 'Email')], ['connection_lead', t('kind_service', 'Connected lead services')], ['canvassing', t('kind_door', 'Canvassing')], ['publication', t('kind_app', 'Other apps and agents')]];
  const OPERATORS = () => [['equals', t('is', 'is')], ['not_equals', t('is_not', 'is not')], ['in', t('is_any', 'is any of')], ['contains', t('contains', 'contains')], ['is_present', t('has_value', 'has a value')], ['is_missing', t('is_empty', 'is empty')]];
  const named = (list, id) => list.find((one) => one[0] === id)?.[1] || id;
  const valueLine = (one) => { const all = (Array.isArray(one.value) ? one.value : clean(one.value).split(',')).map(clean).filter(Boolean); return all.map((each) => one.field === 'lead_source.kind' ? named(KINDS(), each) : each).join(', '); };
  /** "Where it came from is any of Website forms, Email" */
  function ruleLine(rule){
    const list = rule.formula.conditions.filter((one) => clean(one.field)).map((one) => [named(FIELDS(), one.field), named(OPERATORS(), one.operator || 'equals'), ['is_present', 'is_missing'].includes(one.operator) ? '' : valueLine(one)]);
    for (const [field, value] of list.length ? [] : Object.entries(object(rule.conditions))) list.push([named(FIELDS(), field), named(OPERATORS(), Array.isArray(value) ? 'in' : 'equals'), valueLine({ field, value })]);
    return list.map((one) => one.filter(Boolean).join(' ')).join(rule.formula.match === 'any' ? t('or_line', ' or ') : t('and_line', ' and '));
  }

  function drawStart(ctx){
    const doc = startDoc(ctx), value = doc.get(), names = categoriesDoc(ctx).get('list');
    const ruleRow = (rule) => row({ tag:'button', attrs:`data-go="start|rule:${esc(rule.id)}"`, label:rule.title || ruleLine(rule), note:rule.title ? ruleLine(rule) : '', control:rule.enabled ? `<span class="fmst-value scs-to">${esc(rule.to ? scopeName(ctx, rule.to) : t('no_scope', 'No scope yet'))}</span>` : `<span class="fmst-chip">${esc(t('off', 'Off'))}</span>`, chevron:true });
    const used = (id) => ctx.data.scopes.filter((one) => categoriesOf(one).includes(id)).length;
    // A company with Views decides where leads start and who gets them on one page there (apps/crm/settings-leads.js).
    const inViews = ctx.options.leadsInViews === true;
    const lead = (path, label) => row({ label, control:seg(path, [['new_lead', t('make_lead', 'Make a lead')], ['log', t('only_log', 'Only log it')]], label) });
    return {
      html:`${inViews ? group('', row({ tag:'button', icon:'fa-user-check', label:t('who_gets_leads', 'Who gets leads'), attrs:'data-act="who-gets-leads"', chevron:true })) : `<div data-doc="start">
        ${group(t('start_in', 'Where a project starts'), `${row({ icon:'fa-inbox', label:t('leads_start', 'New leads'), control:pick('to', { label:t('leads_start', 'New leads'), items:startItems(ctx, value.to, true) }) })}
          ${row({ icon:'fa-user-pen', label:t('manual_start', 'Projects you make'), control:pick('manual_template_id', { label:t('manual_start', 'Projects you make'), items:startItems(ctx, value.manual_template_id) }) })}
          ${toggle('split', t('split', 'Some leads start somewhere else'), { icon:'fa-shuffle' })}${fold('split', `${value.rules.map(ruleRow).join('')}<div class="fmst-block">${button(t('add_rule', 'Add a rule'), 'data-act="add-rule"', { icon:'fa-plus' })}</div>`)}`)}
        ${group(t('missed_calls', 'Missed calls and voicemail'), `${lead('call_leads.unknown_numbers', t('unknown_number', 'From a new number'))}${lead('call_leads.known_contacts', t('known_number', 'From someone you know'))}`)}
        ${group(t('opportunities', 'Sales'), row({ label:t('limit', 'Open sales a project can have at once'), control:input('limit', { width:'110px', label:t('limit', 'Open sales a project can have at once'), placeholder:t('no_limit', 'No limit'), attrs:'inputmode="numeric" maxlength="3"' }) }))}
      </div>`}
      <div data-doc="categories">${group(t('categories', 'Categories'), names.map((one, index) => `<div class="fmst-row scs-category">${input(`list.${index}.label`, { label:t('category', 'Category'), attrs:'data-needed maxlength="80"' })}<span class="fmst-value">${used(one.id) ? count(used(one.id)) : ''}</span>${one.builtin ? `<span class="fmst-x" title="${esc(t('built_in', 'FirstMate uses this one, so it stays'))}">${fa('fa-lock')}</span>` : `<button type="button" class="fmst-x" data-act="drop-category" data-id="${esc(one.id)}" aria-label="${esc(t('remove_name', 'Remove {name}', { name:one.label }))}">${fa('fa-xmark')}</button>`}</div>`).join(''), { tools:button(t('add', 'Add'), 'data-act="add-category"', { icon:'fa-plus', tone:'quiet' }), attrs:'data-categories' })}</div>`
    };
  }

  function drawRule(ctx, id){
    const doc = startDoc(ctx), index = doc.get('rules').findIndex((one) => one.id === id), rule = doc.get('rules')[index];
    if (!rule) return { html:empty('fa-shuffle', t('rule_gone', 'This rule is no longer there.')) };
    const at = `rules.${index}`, stages = rule.to && scopeOf(ctx, rule.to) ? stagesOf(definitionOf(scopeOf(ctx, rule.to))) : [], known = FIELDS(), kinds = KINDS();
    const condition = (one, place) => {
      const path = `${at}.formula.conditions.${place}`, own = clean(one.field) && !known.some(([field]) => field === one.field), bare = ['is_present', 'is_missing'].includes(one.operator), many = one.operator === 'in';
      return `<div class="fmst-row scs-when">${pick(`${path}.field`, { label:t('look_at', 'What to look at'), items:[...known.map(([field, label]) => ({ id:field, label })), ...(own ? [{ id:one.field, label:one.field }] : []), { id:'\u0001', label:t('another_field', 'Another field') }] })}${pick(`${path}.operator`, { label:t('comparison', 'Comparison'), items:OPERATORS().map(([value, label]) => ({ id:value, label })) })}
        ${bare ? '' : one.field === 'lead_source.kind' && ['equals', 'not_equals', 'in'].includes(one.operator) ? pick(`${path}.value`, { label:t('value', 'Value'), multi:many, none:t('choose', 'Choose'), items:[...kinds.map(([value, label]) => ({ id:value, label })), ...array(many ? one.value : [one.value]).filter((value) => clean(value) && !kinds.some(([kind]) => kind === value)).map((value) => ({ id:value, label:value }))] }) : input(`${path}.value`, { label:t('value', 'Value'), placeholder:many ? t('several', 'Several, with commas between') : t('value', 'Value') })}
        ${rule.formula.conditions.length > 1 ? `<button type="button" class="fmst-x" data-act="drop-condition" data-place="${place}" aria-label="${esc(t('remove', 'Remove'))}">${fa('fa-xmark')}</button>` : ''}</div>`;
    };
    return {
      title:rule.title || t('rule', 'Rule'),
      html:`<div data-doc="start">${group('', `${row({ label:t('name', 'Name'), control:input(`${at}.title`, { label:t('name', 'Name'), placeholder:t('rule', 'Rule'), width:'min(320px,100%)', attrs:'maxlength="300"' }) })}${toggle(`${at}.enabled`, t('on', 'On'))}`)}
        ${group(t('when', 'When a lead'), `${rule.formula.conditions.map(condition).join('') || row({ label:ruleLine(rule) })}<div class="fmst-block fmst-inline wrap">${button(t('add_condition', 'Add'), 'data-act="add-condition"', { icon:'fa-plus' })}${rule.formula.conditions.length > 1 ? seg(`${at}.formula.match`, [['all', t('match_all', 'All of these')], ['any', t('match_any', 'Any of these')]], t('match', 'Match')) : ''}</div>`)}
        ${group(t('it_starts', 'It starts'), `${row({ label:t('in_scope', 'In'), control:pick(`${at}.to`, { label:t('in_scope', 'In'), items:startItems(ctx, rule.to, true) }) })}${stages.length > 1 ? row({ label:t('at_stage', 'At'), control:pick(`${at}.stage_id`, { label:t('at_stage', 'At'), none:t('first_stage', 'The first stage'), items:[{ id:'', label:t('first_stage', 'The first stage') }, ...stages.map(({ node }) => ({ id:node.id, label:node.title || node.id }))] }) }) : ''}`)}</div>
        <div class="fmst-foot">${button(t('remove_rule', 'Remove rule'), 'data-act="drop-rule"', { icon:'fa-trash', tone:'danger' })}</div>`,
      ready(view){
        const held = (path) => {
          if (path === `${at}.title`) { ctx.host.querySelector('[data-title]').textContent = doc.get(path) || t('rule', 'Rule'); return; }
          const field = /^(rules\.\d+\.formula\.conditions\.\d+)\.(field|operator)$/.exec(path);
          if (field?.[2] === 'field' && doc.get(path) === '\u0001') { typed(field[1]); return; }
          if (field?.[2] === 'field') { const kind = doc.get(path) === 'lead_source.kind'; doc.set(`${field[1]}.operator`, kind ? 'in' : 'equals', { soon:true }); doc.set(`${field[1]}.value`, kind ? ['web_form'] : '', { soon:true }); }
          if (field?.[2] === 'operator') { const now = doc.get(`${field[1]}.value`); if (doc.get(path) === 'in' && doc.get(`${field[1]}.field`) === 'lead_source.kind') { if (!Array.isArray(now)) doc.set(`${field[1]}.value`, now ? [now] : [], { soon:true }); } else if (Array.isArray(now)) doc.set(`${field[1]}.value`, now[0] || '', { soon:true }); }
          if (field || path === `${at}.to`) setTimeout(ctx.refresh);
        };
        /* A field of the project that is not in the list: its path, typed. */
        function typed(path){
          const place = Number(path.split('.').at(-1)), line = view.querySelectorAll('.scs-when')[place];
          doc.value.rules[index].formula.conditions[place].field = '';
          line.innerHTML = `<span class="fmst-input"><input type="text" placeholder="lead_source.page_url" aria-label="${esc(t('look_at', 'What to look at'))}"></span>`;
          const field = line.querySelector('input'), done = () => { if (clean(field.value)) doc.set(`${path}.field`, clean(field.value)); else ctx.refresh(); };
          field.addEventListener('change', done); field.addEventListener('blur', () => { if (!clean(field.value)) { doc.set(`${path}.field`, 'lead_source.kind'); } });
          field.focus();
        }
        doc.changed = held;
        return () => { if (doc.changed === held) doc.changed = null; };
      }
    };
  }

  async function act(ctx, name, hit, view){
    const start = () => startDoc(ctx), index = () => start().get('rules').findIndex((one) => `rule:${one.id}` === ctx.data.page);
    if (name === 'who-gets-leads') return void root.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'views', settingsView:'leads', settingsEntity:'', scopeTemplateView:'' }, { source:'project-scopes-leads', ownedKeys:['sub', 'settingsView', 'settingsEntity', 'scopeTemplateView'] });
    if (name === 'add-rule') { const id = `intake_rule_${Date.now().toString(36)}`; start().set('rules', [...start().get('rules'), { id, title:'', enabled:true, to:start().get('to'), conditions:{}, formula:{ match:'all', conditions:[{ id:'condition_1', field:'lead_source.kind', operator:'in', value:['web_form'] }] } }]); ctx.go('start', `rule:${id}`); }
    if (name === 'drop-rule') ctx.confirm(hit, t('remove_sure', 'Remove it?'), () => { const at = index(); ctx.go('start', ''); start().set('rules', start().get('rules').filter((one, place) => place !== at)); });
    if (name === 'add-condition') { start().set(`rules.${index()}.formula.conditions`, [...start().get('rules')[index()].formula.conditions, { id:`condition_${Date.now().toString(36)}`, field:'lead_source.kind', operator:'in', value:['web_form'] }]); ctx.refresh(); }
    if (name === 'drop-condition') { const at = `rules.${index()}.formula.conditions`; start().set(at, start().get(at).filter((one, place) => place !== Number(hit.dataset.place))); ctx.refresh(); }
    if (name === 'add-category') { const doc = categoriesDoc(ctx); doc.set('list', [...doc.get('list'), { id:`category_${Date.now().toString(36)}`, label:t('new_category', 'New category'), builtin:false }]); await ctx.refresh(); const field = [...ctx.host.querySelectorAll('.scs-category input')].at(-1); field?.focus(); field?.select(); }
    if (name === 'drop-category') { const drop = () => { const doc = categoriesDoc(ctx); doc.set('list', doc.get('list').filter((one) => one.id !== hit.dataset.id)); void ctx.refresh(); }; if (ctx.data.scopes.some((one) => categoriesOf(one).includes(hit.dataset.id))) ctx.say('wait', t('category_used', 'Scopes are in this category. Move them to another one first.')); else drop(); }
    if (name === 'off' || name === 'stage' || name === 'look') { if (name === 'look') { const body = view.querySelector('[data-look]'), open = !body.classList.contains('open'); body.classList.toggle('open', open); body.inert = !open; hit.setAttribute('aria-expanded', String(open)); } else unfold(hit, hit.getAttribute('aria-expanded') !== 'true'); }
    if (name === 'color') paint(ctx, view, readPage(ctx.data.page).id, { color:hit.dataset.color });
    if (name === 'icon') paint(ctx, view, readPage(ctx.data.page).id, { icon:hit.dataset.icon });
    if (name === 'new-category') menu(hit, ctx.data.categories.filter((one) => one.enabled !== false).map((one) => ({ id:one.id, label:one.label, on:one.id === ctx.data.draft.category })), (item) => { ctx.data.draft.category = item.id; hit.firstElementChild.textContent = item.label; });
    if (name === 'part-add') await ctx.data.part?.add?.();
    if (name === 'create') await create(ctx, hit, view);
  }

  // ---- The pages -----------------------------------------------------------------------------------------------------

  const CSS = `
.scs-tile{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:color-mix(in srgb,var(--scs,var(--fmst-muted)) 13%,var(--fmst-surface));color:color-mix(in srgb,var(--scs,var(--fmst-muted)) 86%,var(--fmst-text));font-size:15px}
.fmst-row-icon:has(>.scs-tile){width:auto}
.fmst .scs-line{gap:4px;padding-block:0;padding-left:0}
.fmst .scs-line>button{flex:1;display:flex;align-items:center;gap:12px;min-width:0;min-height:56px;padding:8px 10px 8px 14px;border-radius:11px;transition:background .12s}
@media(hover:hover){.fmst .scs-line>button:hover{background:color-mix(in srgb,var(--fmst-hover) 60%,transparent)}}
.fmst[data-size] .scs-line{flex-wrap:nowrap}
.scs-line small{-webkit-line-clamp:1!important}
.scs-find{display:flex!important;margin-bottom:18px}
.scs-find>i{font-size:12px!important}
.fmst-row[aria-expanded] .fmst-go i{transition:transform .2s var(--fmst-ease)}
.fmst-row[aria-expanded=true] .fmst-go i{transform:rotate(180deg)}
.scs-name{gap:12px!important}
.fmst .scs-name>.fmst-input{flex:1}
.fmst .scs-name>.fmst-input>input{font-size:15px;font-weight:600}
.fmst .scs-look{flex:none;border-radius:11px}
.scs-look .scs-tile{width:38px;height:38px;font-size:17px}
.fmst .scs-colors,.fmst .scs-icons{display:flex;flex-wrap:wrap;gap:7px;width:100%}
.fmst .scs-colors>button,.scs-any{position:relative;width:28px;height:28px;border-radius:50%;background:var(--scs)}
.fmst .scs-colors>button[aria-pressed=true]{box-shadow:0 0 0 2px var(--fmst-surface),0 0 0 4px var(--scs)}
.scs-any{display:grid;place-items:center;border:1px solid var(--fmst-line-2);color:var(--fmst-muted);font-size:12px;cursor:pointer}
.fmst .scs-any input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
.fmst .scs-icons>button{display:grid;place-items:center;width:36px;height:36px;border-radius:9px;color:var(--fmst-muted);font-size:15px;transition:background .14s,color .14s}
.fmst .scs-icons>button:hover{background:var(--fmst-hover);color:var(--fmst-text)}
.fmst .scs-icons>button[aria-pressed=true]{background:var(--fmst-tint);color:var(--fmst-ink)}
.scs-dot{width:11px;height:11px;border-radius:50%;background:var(--scs)}
.scs-under>.fmst-row{padding-left:30px}
.scs-new{width:min(340px,100%)}
.scs-foot{margin-top:-4px}
.scs-note{margin:0 0 14px}
.scs-to{flex:0 1 auto;min-width:0;max-width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmst .scs-category>.fmst-input{flex:1;border-color:transparent;margin-left:-10px;background:none}
.fmst .scs-category>.fmst-input:hover,.fmst .scs-category>.fmst-input:focus-within{border-color:var(--fmst-line-2)}
span.fmst-x{cursor:default}
.fmst[data-size=small] .scs-category{flex-wrap:nowrap}
.scs-when{flex-wrap:wrap;gap:8px}
.scs-when>.fmst-input{flex:1 1 150px}
.scs-when>.fmst-x{margin-left:auto}
.scs-code{display:grid;gap:9px;height:100%;grid-template-rows:auto minmax(0,1fr) auto}
.fmst .scs-code textarea{height:100%!important;min-height:300px;max-height:none;font:12px/1.6 ui-monospace,Consolas,monospace;overflow:auto}
`;
  function look(){ if (document.getElementById('settings-scopes-css')) return; const style = document.createElement('style'); style.id = 'settings-scopes-css'; style.textContent = CSS; document.head.append(style); }

  const S = K.create({ id:'project_scopes', title:() => t('title', 'Project Scopes'), icon:'fa-layer-group', old:{ editor:'scopes', library:'scopes', create:'scopes', advanced:'start' }, parts:{ choose }, context:look });

  S.define({
    id:'scopes', icon:'fa-layer-group', title:() => t('scopes', 'Scopes'), search:() => t('title', 'Project Scopes'),
    find:() => [t('find_words', 'project types, boards, stages, workflow, to-dos'), t('add_title', 'Add a scope')],
    load:listed, act,
    up:(page) => { const { id, part:one } = readPage(page); return page.startsWith('new:') ? 'new' : page.startsWith('scope:') && one ? `scope:${id}` : ''; },
    async draw(ctx, page){
      ctx.data.page = page;
      if (page === 'new') return drawLibrary(ctx);
      if (page.startsWith('new:')) return drawNew(ctx, page.slice(4));
      if (!page.startsWith('scope:')) return drawList(ctx);
      const { id, part:one, what } = readPage(page);
      if (!scopeOf(ctx, id)) return gone();
      if (!one) return drawScope(ctx, id);
      const drawn = one === 'boards' ? drawStages(ctx, id) : one === 'scheduling' ? await drawRescheduling(ctx, id) : one === 'developer' ? drawDeveloper(ctx, id) : await drawPart(ctx, id, one, what);
      return { title:t('scope_part', '{scope} · {part}', { scope:scopeDoc(ctx, id).get('definition.name'), part:partName(one) }), ...drawn };
    }
  });
  S.define({
    id:'start', icon:'fa-inbox', title:() => t('start', 'New projects'),
    find:() => [t('find_start', 'lead routing, call leads, open opportunities, scope categories')],
    load:listed, act,
    async draw(ctx, page){ ctx.data.page = page; return page.startsWith('rule:') ? drawRule(ctx, page.slice(5)) : drawStart(ctx); }
  });
})(window);

/* public/libraries/apps/scheduling/settings.js
 *
 * Scheduling's settings (docs/architecture/settings.md, "Scheduling"), on the settings kit every app uses: the same four
 * pages behind the gear in Scheduling and in Settings › Scheduling. Appointment types, Booking rules, Customer messages,
 * Rescheduling.
 *
 * What is read is one published source and each change goes out through a published action (v1/appointments/settings.ts),
 * the ones the assistant has. A save names only what was changed here, so two people with these pages open keep each
 * other's changes. A message is always written in the one message editor (libraries/message-editor).
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || root.FirstMateSchedulingSettings) return;
  const { esc, clean, object, array, clone, fa, row, group, toggle, seg, input, fold, part, button, chip, empty, menu, initials, locale } = K;
  const doc = root.document;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('scheduling', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  /** Only what differs from `base`, `deep` levels of objects down; what is under that goes whole. */
  function changes(base, next, deep){
    const out = {};
    for (const key of Object.keys(next)) if (!same(object(base)[key], next[key])) out[key] = deep && plain(next[key]) && plain(object(base)[key]) ? changes(base[key], next[key], deep - 1) : next[key];
    return out;
  }
  const only = (value, keys) => Object.fromEntries(keys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]));

  // ---- How long, and when, in words -----------------------------------------------------------------------------------------
  const unit = (count, name, style = 'short') => new Intl.NumberFormat(locale(), { style:'unit', unit:name, unitDisplay:style, maximumFractionDigits:2 }).format(count);
  /** The unit alone, as it is said with that many: 1 hour, 2 hours. */
  const unitWord = (name, count = 2) => new Intl.NumberFormat(locale(), { style:'unit', unit:name, unitDisplay:'long' }).formatToParts(count).filter((one) => one.type === 'unit').map((one) => one.value).join('');
  const lasts = (minutes) => minutes >= 1440 && minutes % 1440 === 0 ? unit(minutes / 1440, 'day') : [[Math.floor(minutes / 60), 'hour'], [minutes % 60, 'minute']].filter(([count]) => count).map(([count, name]) => unit(count, name)).join(' ') || unit(0, 'minute');
  const clock = (value) => { const [hour, minute] = clean(value).split(':').map(Number); return new Intl.DateTimeFormat(locale(), { hour:'numeric', minute:'2-digit', timeZone:'UTC' }).format(new Date(Date.UTC(2024, 0, 1, hour || 0, minute || 0))); };
  const dayName = (day, style = 'short') => new Intl.DateTimeFormat(locale(), { weekday:style, timeZone:'UTC' }).format(new Date(Date.UTC(2024, 8, 1 + Number(day))));
  const WEEK = [1, 2, 3, 4, 5, 6, 0];

  // ---- Reading and saving ----------------------------------------------------------------------------------------------------
  const target = (ctx) => ({ scope:'organization', organizationId:ctx.org });
  async function published(ctx, name){
    const answer = await root.PlatformAPI.publication.read(ctx.org, { provider:'scheduling-settings', export:name, target:target(ctx) }), result = answer?.result ?? answer;
    if (result?.status && result.status !== 'ready') throw new Error(clean(result.message) || t('set_not_loaded', 'These settings could not be loaded.'));
    return object(result?.value ?? result);
  }
  const act = (ctx, action, value) => root.PlatformAPI.publication.invoke(ctx.org, action, target(ctx), value, { idempotencyKey:`${action}:${root.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}` }).then((result) => object(result?.value ?? result?.result ?? result));
  const now = (ctx) => ctx.data.scheduling;
  const read = (ctx) => ctx.read('scheduling', async () => { ctx.data.scheduling = await published(ctx, 'current'); return true; });
  const readMessages = (ctx) => ctx.read('messages', async () => { ctx.data.messages = await published(ctx, 'messages'); return true; });
  const channels = (ctx) => ctx.read('channels', async () => { ctx.data.channels = await act(ctx, 'comms.setup.status', {}).catch(() => ({})); return true; });
  /** Who may be assigned is about permission sets, group types, tags and event types: read once a page needs them. */
  const workforce = (ctx) => ctx.read('workforce', async () => {
    const api = root.PlatformAPI.workforce, [configuration, roles, branch] = await Promise.all([api.configuration(ctx.org, ctx.branch).catch(() => ({})), api.accessRoles(ctx.org).catch(() => ({})), Promise.resolve(root.PlatformScheduling?.loadBranchConfig?.(ctx.org, ctx.branch)).catch(() => null)]);
    const from = object(configuration.configuration || configuration), live = (list) => array(list).filter((one) => one?.status !== 'archived' && clean(one?.id)).map((one) => ({ id:clean(one.id), name:clean(one.name || one.label) || clean(one.id) }));
    ctx.data.kinds = live(from.resource_group_kinds); ctx.data.tags = live(from.assignment_tags); ctx.data.roles = live(roles.roles || roles);
    ctx.data.eventTypes = object(object(branch).event_types); ctx.data.places = branch;
    return true;
  });
  /** The schedule behind these pages, and whoever else keeps a copy, reads it again. */
  let telling = 0;
  function tell(ctx){
    clearTimeout(telling);
    telling = setTimeout(() => {
      void Promise.resolve(root.PlatformScheduling?.refreshBranchConfig?.(ctx.org, ctx.branch)).catch(() => null).then(() => { root.dispatchEvent(new CustomEvent('fm:dashboard:refresh')); root.dispatchEvent(new CustomEvent('fm:calendar:refresh')); });
    }, 400);
  }
  const switches = (ctx) => void Promise.resolve((root.Portal?.capabilities || root.PlatformAPI.capabilities)?.load?.(...(root.Portal?.capabilities ? [] : [ctx.org]), { refresh:true })).catch(() => null);
  /**
   * A record of one of the actions. `keys` are what it may send, `deep` how far into objects a change is told apart, and
   * `settle` puts what the page asks another way (a choice, an on and off) into what is stored.
   */
  function saver(ctx, name, { action, value, keys, deep = 1, settle = (one) => one, view = (one) => one, before, valid, more = () => ({}), take }){
    return ctx.doc(name, () => {
      let base = clone(value);
      return {
        value:clone(value), view:(one) => view(settle(clone(one))), valid,
        before(draft, path){ Object.assign(draft, settle(draft)); before?.(draft, path); },
        async write(next){
          const wanted = changes(only(base, keys), only(settle(next), keys), deep);
          if (!Object.keys(wanted).length) return null;
          const answer = await act(ctx, action, { ...more(next, base), ...wanted });
          base = clone(take(answer, next)); tell(ctx);
          return clone(base);
        }
      };
    });
  }

  // ---- Controls only these pages have ------------------------------------------------------------------------------------------
  const PARTS = {
    /* One of several, from a menu: options.items [[value, label, icon?, label for one?]]; options.count is the path of how many. */
    pick(host, at, ctx){
      const { items = [], label = '' } = at.options, word = (one) => one[3] && Number(at.doc.get(at.options.count)) === 1 ? one[3] : one[1], of = () => items.find(([value]) => same(value, at.get())) || items.find(([value]) => value === '') || items[0];
      const draw = () => { const one = of(); host.innerHTML = `<button type="button" class="fmst-pick" aria-label="${esc(label)}: ${esc(word(one))}">${one[2] ? fa(one[2]) : ''}<span>${esc(word(one))}</span>${fa('fa-chevron-down')}</button>`; };
      draw(); at.redraw(() => { if (!host.contains(doc.activeElement)) draw(); });
      host.addEventListener('click', (event) => { const hit = event.target.closest('button'); if (hit) menu(hit, items.map((one) => ({ id:one[0], label:word(one), icon:one[2], on:same(one[0], of()[0]) })), (item) => { at.set(item.id === '' ? null : item.id); draw(); ctx.fill(host.closest('.fmst-view')); host.firstElementChild.focus({ preventScroll:true }); }, { label }); });
    },
    /* Any of several: options.items [[value, label]], and what is said when the last one is taken off (options.least). */
    several(host, at, ctx){
      const { items = [], least = '', week = false } = at.options;
      host.innerHTML = `<span class="fmst-inline wrap${week ? ' fmss-days' : ''}">${items.map(([value, label], index) => `<button type="button" class="fmst-choice" data-one="${index}">${esc(label)}</button>`).join('')}</span>`;
      const draw = () => host.querySelectorAll('[data-one]').forEach((one) => one.setAttribute('aria-pressed', String(array(at.get()).includes(items[one.dataset.one][0]))));
      draw(); at.redraw(draw);
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('[data-one]');
        if (!hit) return;
        const value = items[hit.dataset.one][0], list = array(at.get()), next = list.includes(value) ? list.filter((one) => one !== value) : [...list, value];
        if (least && !next.length) { ctx.say('wait', least); return; }
        at.set(next); draw();
        ctx.fill(host.closest('.fmst-view')); at.doc.redraws?.forEach((run) => run());
      });
    },
    /* How long, kept in minutes: a number and what it counts. options: units, label, min, max (minutes), before (words after it). */
    span(host, at, ctx){
      const { units = ['minute', 'hour', 'day'], label = '', min = 0, max = 43200, after = '' } = at.options, SIZE = { minute:1, hour:60, day:1440 };
      const fits = (minutes) => [...units].reverse().find((one) => minutes && minutes % SIZE[one] === 0) || (minutes ? units[0] : units.includes('hour') && min === 0 && units.length > 2 ? 'hour' : units[0]);
      let in_ = fits(Number(at.get()) || 0);
      host.classList.add('fmst-inline');
      const count = (field) => Number(field ? field.value : (Number(at.get()) || 0) / SIZE[in_]), said = (field) => unitWord(in_, count(field));
      const draw = () => { host.innerHTML = `<span class="fmst-input" style="width:68px"><input type="number" inputmode="decimal" min="0" step="any" value="${esc((Number(at.get()) || 0) / SIZE[in_])}" aria-label="${esc(label)}"></span>${units.length > 1 ? `<button type="button" class="fmst-pick" aria-label="${esc(label)}: ${esc(said())}"><span data-unit>${esc(said())}</span>${fa('fa-chevron-down')}</button>` : `<span class="fmst-note" data-unit>${esc(said())}</span>`}${after ? `<span class="fmst-note">${esc(after)}</span>` : ''}`; };
      const give = (field, soon) => {
        const minutes = Math.round(Number(field.value) * SIZE[in_]);
        if (field.value === '' || !Number.isFinite(minutes) || minutes < min || minutes > max) { if (!soon) { ctx.say('wait', t('set_from_to', 'From {min} to {max}', { min:lasts(min), max:lasts(max) })); field.value = (Number(at.get()) || 0) / SIZE[in_]; } return; }
        if (minutes !== Number(at.get())) at.set(minutes, { soon }); else if (!soon) void at.doc.flush();
      };
      draw(); at.redraw(() => { if (!host.contains(doc.activeElement)) { in_ = fits(Number(at.get()) || 0); draw(); } });
      const speak = (field) => { host.querySelector('[data-unit]').textContent = said(field); };
      host.addEventListener('input', (event) => { event.stopPropagation(); give(event.target, true); speak(event.target); });
      host.addEventListener('change', (event) => { event.stopPropagation(); give(event.target, false); speak(event.target); });
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('button');
        if (!hit) return;
        menu(hit, units.map((one) => ({ id:one, label:unitWord(one, count(host.querySelector('input'))), on:one === in_ })), (item) => {
          // The number stays and counts something else: 2 hours becomes 2 days.
          const field = host.querySelector('input'), count = Number(field.value) || 0, minutes = Math.round(count * SIZE[item.id]);
          in_ = item.id; at.set(Math.max(min, Math.min(max, minutes))); if (minutes < min || minutes > max) in_ = fits(Number(at.get())); draw(); host.querySelector('button').focus({ preventScroll:true });
        }, { label });
      });
    },
    /* What a number beside it counts, as it is said with that many. */
    counted(host, at){ const draw = () => { host.innerHTML = `<span class="fmst-note">${esc(unitWord(at.options.unit, Number(at.get()) || 0))}</span>`; }; draw(); at.redraw(draw); },
    /* Which appointment types ask the customer to confirm. Each keeps it itself; one that says what the company says follows the company. */
    asks(host, at, ctx){
      const types = array(now(ctx).types), docs = types.map((type) => typeDoc(ctx, type.id)), all = () => String(at.doc.get('default_required')) === 'true';
      const asked = (which) => object(which.value.configuration.customer_texts).confirm ?? all();
      host.innerHTML = `<span class="fmst-inline wrap">${types.map((type, index) => `<button type="button" class="fmst-choice" data-one="${index}">${esc(type.label)}</button>`).join('')}</span>`;
      const draw = () => host.querySelectorAll('[data-one]').forEach((one) => one.setAttribute('aria-pressed', String(asked(docs[one.dataset.one]))));
      draw(); at.redraw(draw);
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('[data-one]');
        if (!hit) return;
        const which = docs[hit.dataset.one], wanted = !asked(which);
        which.set('configuration.customer_texts.confirm', wanted === all() ? null : wanted); draw();
      });
    },
    /* The hours of each day that is open. */
    week(host, at, ctx){
      const time = (day, edge, value, label) => `<input type="time" data-picker-near data-day="${day}" data-edge="${edge}" value="${esc(value)}" aria-label="${esc(label)}">`;
      const draw = () => { const open = array(at.doc.get('days')); host.innerHTML = `<div class="fmst-week">${WEEK.filter((day) => open.includes(day)).map((day) => { const hours = object(object(at.get())[day]); return `<div class="fmss-day"><b>${esc(dayName(day, 'long'))}</b><span class="fmst-span">${time(day, 'start', hours.start, t('set_day_from', '{day} from', { day:dayName(day, 'long') }))}<i>–</i>${time(day, 'end', hours.end, t('set_day_to', '{day} to', { day:dayName(day, 'long') }))}</span></div>`; }).join('')}</div>`; };
      draw(); at.redraw(() => { if (!host.contains(doc.activeElement)) draw(); });
      host.addEventListener('input', (event) => event.stopPropagation());
      host.addEventListener('change', (event) => { const field = event.target; event.stopPropagation(); if (!field.value) { draw(); return; } at.doc.set(`by_day.${field.dataset.day}.${field.dataset.edge}`, field.value.slice(0, 5)); });
    },
    /* People and groups by name, with a menu to add. options: { type: 'organization_user' | 'resource_group' | both, add, keys } */
    names(host, at, ctx){
      const { types = [], add = '', none = '', byKey = false } = at.options, all = () => array(now(ctx).resources).filter((one) => types.includes(one.subject_type)), id = (one) => byKey ? one.key : one.id;
      const face = (one) => one?.subject_type === 'resource_group' ? fa('fa-user-group') : esc(initials(one?.name || '?'));
      const draw = () => { host.innerHTML = `<span class="fmst-people">${array(at.get()).map((key) => { const one = all().find((item) => clean(id(item)).toLowerCase() === clean(key).toLowerCase()), name = one?.name || t('set_gone', 'No longer here'); return `<span class="fmst-tag person"><span class="fmst-avatar">${face(one)}</span>${esc(name)}<button type="button" class="fmst-x" data-off="${esc(key)}" aria-label="${esc(t('set_remove_name', 'Remove {name}', { name }))}">${fa('fa-xmark')}</button></span>`; }).join('') || (none ? `<span class="fmst-tag quiet">${esc(none)}</span>` : '')}<button type="button" class="fmst-btn quiet" data-add>${fa('fa-plus')}${esc(add)}</button></span>`; };
      draw(); at.redraw(draw);
      host.addEventListener('click', (event) => {
        const off = event.target.closest('[data-off]'), more = event.target.closest('[data-add]');
        if (off) { at.set(array(at.get()).filter((key) => key !== off.dataset.off)); draw(); return; }
        if (more) menu(more, people(ctx, types, (one) => array(at.get()).includes(id(one)), id), (item) => { const list = array(at.get()); at.set(item.on ? list.filter((key) => key !== item.id) : [...list, item.id]); draw(); }, { label:add });
      });
    },
    /* Who goes: one line for each need, and all of them have to be met (configuration.requirements). */
    staff(host, at, ctx){
      const departments = () => array(now(ctx).departments).filter((one) => one.status !== 'archived'), groups = () => array(now(ctx).resources).some((one) => one.subject_type === 'resource_group');
      const named = (key) => array(now(ctx).resources).find((one) => one.key.toLowerCase() === clean(key).toLowerCase())?.name || t('set_gone', 'No longer here');
      const KIND = () => ({ any:t('set_anyone', 'Anyone'), organization_user:t('set_a_person', 'A person'), resource_group:t('set_a_group', 'A group') });
      const who = (need) => need.mode === 'specific' ? array(need.subject_keys).map(named).join(', ') || t('set_choose_who', 'Choose who') : need.department_id ? departments().find((one) => one.id === need.department_id)?.label || t('set_gone', 'No longer here') : KIND()[need.subject_type || 'any'];
      const many = (need) => need.mode === 'all' ? t('set_all_of_them', 'All of them') : need.mode === 'percent' ? new Intl.NumberFormat(locale(), { style:'percent' }).format(Number(need.percent) / 100) : new Intl.NumberFormat(locale()).format(Number(need.count) || 1);
      const share = (need) => Number(need.crew_member_percent) === 100 ? t('set_members_all', 'Whole group free') : Number(need.crew_member_percent) ? t('set_members_free', '{share} of the group free', { share:new Intl.NumberFormat(locale(), { style:'percent' }).format(Number(need.crew_member_percent) / 100) }) : t('set_members_any', 'Whole group counts as one');
      const pick = (name, words, icon = '') => `<button type="button" class="fmst-pick" data-pick="${name}">${icon ? fa(icon) : ''}<span>${esc(words)}</span>${fa('fa-chevron-down')}</button>`;
      const fresh = () => ({ subject_type:'any', mode:'count', count:1, percent:100, subject_keys:[], crew_member_percent:0 });
      const list = () => array(at.get());
      const put = (index, next) => { at.set(list().map((one, i) => i === index ? next : one)); draw(); };
      const draw = () => {
        host.innerHTML = `${list().map((need, index) => {
          const chosen = need.mode === 'specific', group = groups() && (need.subject_type === 'resource_group' || (chosen && array(need.subject_keys).some((key) => key.startsWith('resource_group:'))));
          return `<div class="fmss-need" data-index="${index}">${chosen ? '' : pick('many', many(need))}${pick('who', who(need), chosen ? 'fa-user-check' : need.department_id ? 'fa-sitemap' : 'fa-user')}${!chosen && need.department_id && groups() ? pick('kind', { any:t('set_people_groups', 'People or groups'), organization_user:t('set_people', 'People'), resource_group:t('set_groups', 'Groups') }[need.subject_type || 'any']) : ''}${group ? pick('share', share(need)) : ''}<button type="button" class="fmst-x" data-off aria-label="${esc(t('set_remove_name', 'Remove {name}', { name:who(need) }))}">${fa('fa-xmark')}</button></div>`;
        }).join('') || `<span class="fmst-note">${esc(t('set_nobody_goes', 'Nobody has to go'))}</span>`}<button type="button" class="fmst-btn quiet" data-add>${fa('fa-plus')}${esc(t('set_add_who', 'Add who goes'))}</button>`;
      };
      const whoMenu = (anchor, need, done) => {
        const items = [...['any', ...(groups() ? ['organization_user', 'resource_group'] : [])].map((kind) => ({ id:`kind:${kind}`, label:KIND()[kind], icon:kind === 'resource_group' ? 'fa-user-group' : 'fa-user', on:need && need.mode !== 'specific' && !need.department_id && (need.subject_type || 'any') === kind })),
          ...(departments().length ? [{ head:t('set_departments', 'Departments') }, ...departments().map((one) => ({ id:`department:${one.id}`, label:one.label, icon:clean(one.icon).split(' ').pop() || 'fa-sitemap', on:need?.mode !== 'specific' && need?.department_id === one.id }))] : []),
          ...people(ctx, ['organization_user', 'resource_group'], (one) => need?.mode === 'specific' && need.subject_keys.includes(one.key), (one) => one.key)];
        menu(anchor, items, (item) => {
          const [kind, ...rest] = String(item.id).split(':'), base = need || fresh();
          if (kind === 'kind') { const { department_id, ...kept } = base; done({ ...kept, subject_type:rest[0], mode:kept.mode === 'specific' ? 'count' : kept.mode, subject_keys:[] }); return; }
          if (kind === 'department') { done({ ...base, department_id:rest.join(':'), mode:base.mode === 'specific' ? 'count' : base.mode, subject_keys:[] }); return; }
          const keys = base.mode === 'specific' ? base.subject_keys : [], { department_id, ...kept } = base;
          done({ ...kept, subject_type:'any', mode:'specific', subject_keys:keys.includes(item.id) ? keys.filter((key) => key !== item.id) : [...keys, item.id] });
        }, { search:true, label:t('set_who', 'Who can take it') });
      };
      draw(); at.redraw(() => { if (!host.contains(doc.activeElement)) draw(); });
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('button');
        if (!hit) return;
        if (hit.dataset.add !== undefined) { whoMenu(hit, null, (next) => { at.set([...list(), next]); draw(); }); return; }
        const index = Number(hit.closest('[data-index]').dataset.index), need = list()[index];
        // Nobody left by name: the line has nothing to ask for.
        const settle = (next) => { if (next.mode === 'specific' && !next.subject_keys.length) at.set(list().filter((_, i) => i !== index)); else return put(index, next); draw(); };
        if (hit.dataset.off !== undefined) { at.set(list().filter((_, i) => i !== index)); draw(); return; }
        if (hit.dataset.pick === 'who') whoMenu(hit, need, settle);
        if (hit.dataset.pick === 'kind') menu(hit, [['any', t('set_people_groups', 'People or groups')], ['organization_user', t('set_people', 'People')], ['resource_group', t('set_groups', 'Groups')]].map(([id, label]) => ({ id, label, on:(need.subject_type || 'any') === id })), (item) => put(index, { ...need, subject_type:item.id }));
        if (hit.dataset.pick === 'many') menu(hit, [...[1, 2, 3, 4, 5, 6].map((count) => ({ id:`count:${count}`, label:new Intl.NumberFormat(locale()).format(count), on:need.mode === 'count' && need.count === count })), ...[25, 50, 75].map((percent) => ({ id:`percent:${percent}`, label:new Intl.NumberFormat(locale(), { style:'percent' }).format(percent / 100), on:need.mode === 'percent' && need.percent === percent })), { id:'all:1', label:t('set_all_of_them', 'All of them'), on:need.mode === 'all' }], (item) => { const [mode, count] = item.id.split(':'); put(index, { ...need, mode, ...(mode === 'all' ? {} : { [mode]:Number(count) }) }); }, { search:false, label:t('set_how_many', 'How many') });
        if (hit.dataset.pick === 'share') menu(hit, [0, 25, 50, 75, 100].map((percent) => ({ id:percent, label:share({ crew_member_percent:percent }), on:Number(need.crew_member_percent) === percent })), (item) => put(index, { ...need, crew_member_percent:item.id }));
      });
    },
    /* A type's icon and colour, and its name beside them. */
    look(host, at, ctx){
      let open = false;
      const type = () => at.doc.get();
      const draw = () => {
        const { color, icon } = lookOf(ctx, type());
        host.innerHTML = `<div class="fmss-name"><button type="button" class="fmss-tile" data-look style="--c:${esc(color)}" aria-expanded="${open}" aria-label="${esc(t('set_icon_colour', 'Icon and colour'))}">${fa(icon)}</button><span class="fmst-input"><input type="text" maxlength="100" data-path="label" data-as="text" data-needed value="${esc(type().label || '')}" placeholder="${esc(t('set_type_name', 'Name this appointment'))}" aria-label="${esc(t('set_name', 'Name'))}" autocomplete="off"></span></div>
          <div class="fmst-fold${open ? ' open' : ''}" ${open ? '' : 'inert'}><div><div class="fmss-look"><span class="fmss-colours" role="radiogroup" aria-label="${esc(t('set_colour', 'Colour'))}">${COLOURS.map((one) => `<button type="button" role="radio" data-colour="${one}" style="--c:${one}" aria-label="${one}"></button>`).join('')}<label class="fmss-own" title="${esc(t('set_other_colour', 'Another colour'))}">${fa('fa-eye-dropper')}<input type="color" value="${esc(/^#[0-9a-f]{6}$/i.test(color) ? color : '#2563eb')}" aria-label="${esc(t('set_other_colour', 'Another colour'))}"></label></span><span class="fmss-icons" role="radiogroup" aria-label="${esc(t('set_icon', 'Icon'))}">${ICONS.map((one) => `<button type="button" role="radio" data-icon="${one}" aria-label="${esc(one.slice(3).replaceAll('-', ' '))}">${fa(one)}</button>`).join('')}</span></div></div></div>`;
        mark();
      };
      const mark = () => { const { color, icon } = lookOf(ctx, type()), tile = host.querySelector('.fmss-tile'); tile.style.setProperty('--c', color); tile.innerHTML = fa(icon); host.querySelector('.fmss-look').style.setProperty('--c', color); host.querySelectorAll('[data-colour]').forEach((one) => one.setAttribute('aria-checked', String(one.dataset.colour === color.toLowerCase()))); host.querySelectorAll('[data-icon]').forEach((one) => one.setAttribute('aria-checked', String(one.dataset.icon === icon))); };
      draw();
      at.redraw(mark);
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('button');
        if (!hit) return;
        if (hit.dataset.look !== undefined) { open = !open; hit.setAttribute('aria-expanded', String(open)); const more = host.querySelector('.fmst-fold'); more.classList.toggle('open', open); more.inert = !open; return; }
        if (hit.dataset.colour) at.doc.set('color', hit.dataset.colour); else if (hit.dataset.icon) at.doc.set('icon', hit.dataset.icon);
        mark();
      });
      host.addEventListener('change', (event) => { if (event.target.type !== 'color') return; event.stopPropagation(); at.doc.set('color', event.target.value); mark(); });
      host.addEventListener('input', (event) => { if (event.target.type === 'color') event.stopPropagation(); });
    }
  };
  const COLOURS = ['#2563eb', '#0891b2', '#0d9488', '#16a34a', '#65a30d', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#9333ea', '#4f46e5', '#64748b'];
  const ICONS = ['fa-calendar-check', 'fa-handshake', 'fa-magnifying-glass', 'fa-clipboard-check', 'fa-ruler-combined', 'fa-house-chimney', 'fa-helmet-safety', 'fa-hammer', 'fa-screwdriver-wrench', 'fa-toolbox', 'fa-paint-roller', 'fa-truck', 'fa-truck-fast', 'fa-boxes-stacked', 'fa-dumpster', 'fa-phone', 'fa-video', 'fa-comments', 'fa-users', 'fa-file-signature', 'fa-dollar-sign', 'fa-bolt', 'fa-solar-panel', 'fa-camera', 'fa-star', 'fa-flag'];
  /** Its own colour and icon, else those of its department. */
  function lookOf(ctx, type){
    const department = array(now(ctx).departments).find((one) => array(object(type.configuration).department_ids).includes(one.id));
    return { color:clean(type.color || department?.color) || '#64748b', icon:clean(type.icon) || clean(department?.icon).split(' ').pop() || (object(type.configuration).delivery ? 'fa-truck' : 'fa-calendar-check') };
  }
  function people(ctx, types, on, id){
    const all = array(now(ctx).resources), of = (type) => all.filter((one) => one.subject_type === type).map((one) => ({ id:id(one), label:one.name, on:on(one), ...(type === 'resource_group' ? { icon:'fa-user-group' } : { avatar:true }) })), users = types.includes('organization_user') ? of('organization_user') : [], groups = types.includes('resource_group') ? of('resource_group') : [];
    return [...(users.length ? [{ head:t('set_people', 'People') }, ...users] : []), ...(groups.length ? [{ head:t('set_groups', 'Groups') }, ...groups] : [])];
  }
  const text = (ctx) => { const phone = object(object(ctx.data.channels).phone); return phone.texts === true ? clean(object(phone.channels).texts) || 'ready' : 'off'; };
  const mail = (ctx) => object(object(ctx.data.channels).email).on === true;
  const icon = (name, act_, label, tone = 'quiet') => `<button type="button" class="fmst-btn ${tone}" data-act="${act_}" aria-label="${esc(label)}" title="${esc(label)}">${fa(name)}</button>`;

  const S = root.FirstMateSchedulingSettings = K.create({
    id:'scheduling', icon:'fa-calendar-days', title:() => t('settings_title', 'Scheduling'), parts:PARTS,
    // What older links call these pages.
    old:{ presets:'types', appointment_types:'types', availability:'rules', assignment:'rules', capacity:'rules', confirmations:'messages' },
    context(ctx){ ctx.data.channels ||= {}; }
  });
  S.kit = { ...S.kit, t };
  const allowed = () => { try { return root.Portal?.util?.mayUse?.('manage_company_settings') !== false; } catch (_) { return true; } };

  // ---- Appointment types ---------------------------------------------------------------------------------------------------------
  const FRESH = { title:'', department_ids:[], delivery:false, timing_mode:'timed', duration_days:2, location:{ mode:'project', address:'' }, duration_minutes:60, window_minutes:60, slot_minutes:30, requirements:[{ subject_type:'any', mode:'count', count:1, percent:100, subject_keys:[], crew_member_percent:0 }], recurrence:null };
  const typeOf = (ctx, id) => [...array(now(ctx).types), ...array(now(ctx).archived)].find((one) => one.id === id);
  const typeLine = (ctx, type) => {
    const config = { ...FRESH, ...object(type.configuration) }, long = config.timing_mode === 'days' ? unit(config.duration_days, 'day') : lasts(config.duration_minutes);
    return [long, ...array(now(ctx).departments).filter((one) => config.department_ids.includes(one.id)).map((one) => one.label)].join('  ·  ');
  };
  function typeDoc(ctx, id){
    const found = typeOf(ctx, id), value = found ? { ...clone(found), configuration:{ ...clone(FRESH), ...clone(found.configuration) } } : { label:'', configuration:clone(FRESH) };
    let kept = null; // how it repeated before it was switched off, for when it is switched on again
    const settle = (one) => {
      const config = one.configuration, arrival = one.arrival || (config.window_minutes > config.duration_minutes ? 'window' : 'exact'), repeats = one.repeats ?? !!config.recurrence;
      if (arrival === 'exact') config.window_minutes = config.duration_minutes; else if (config.window_minutes <= config.duration_minutes) config.window_minutes = Math.min(1440, Math.max(240, config.duration_minutes + 30));
      if (config.recurrence) kept = clone(config.recurrence);
      config.recurrence = repeats ? config.recurrence || clone(kept) || { frequency:'weekly', interval:1, occurrence_count:8 } : null;
      return { ...one, arrival, repeats };
    };
    const texts = (config) => { const own = object(config.customer_texts); return { confirm:own.confirm ?? (object(ctx.data.messages).default_required === true), reminder:own.reminder ?? true, on_my_way:own.on_my_way ?? true }; };
    const which = saver(ctx, `type:${id || 'new'}`, {
      action:'scheduling.types.save', value, keys:['label', 'color', 'icon', 'configuration'], deep:1, settle,
      view:(one) => { const config = one.configuration, office = object(config.location).mode === 'company_office'; config.customer_texts = texts(config); config.requires_project ??= !office && (['sales_appointment', 'sales_follow_up', 'project_work'].includes(config.event_type_id) || config.department_ids.some((dep) => ['sales', 'production'].includes(dep))); config.visit_timing ??= 'manual'; config.event_type_id ??= ''; return { ...one, saved:!!one.id }; },
      before(draft, path){ if (path === 'configuration.location.mode') draft.configuration.location = { mode:'project', address:'', ...draft.configuration.location }; },
      valid:(one) => !clean(one.label) ? t('set_name_first', 'Give it a name to save it.') : one.configuration.location.mode === 'custom' && !clean(one.configuration.location.address) ? t('set_address_first', 'Enter the address.') : '',
      more:(_next, base) => base.id ? { id:base.id } : {},
      take(answer){ Object.assign(now(ctx), only(answer, ['types', 'archived'])); return { ...answer.type, configuration:{ ...clone(FRESH), ...answer.type.configuration } }; }
    });
    return which;
  }
  S.define({
    id:'types', icon:'fa-calendar-check', title:() => t('set_types', 'Appointment types'), find:'length colour icon staff online booking arrival window delivery repeat', allowed,
    load:(ctx) => Promise.all([read(ctx), readMessages(ctx)]),
    draw(ctx, page){
      if (page) return typePage(ctx, page);
      const types = array(now(ctx).types), away = array(now(ctx).archived), forms = object(now(ctx).forms), unstaffed = array(now(ctx).unstaffed);
      const tile = (type) => { const look = lookOf(ctx, type); return `<span class="fmss-tile small" style="--c:${esc(look.color)}">${fa(look.icon)}</span>`; };
      const line = (type) => `<div class="fmss-type" data-id="${esc(type.id)}"><button type="button" class="fmst-row" data-go="types|${esc(type.id)}">${tile(type)}<span class="fmst-row-text"><b>${esc(type.label)}</b><small>${esc(typeLine(ctx, type))}</small></span>${unstaffed.includes(type.id) ? chip(t('set_nobody_yet', 'Nobody can take it'), 'warn') : ''}${array(forms[type.id]).length ? `<span class="fmst-row-icon" title="${esc(t('set_booked_online', 'Booked online'))}">${fa('fa-globe')}</span>` : ''}<span class="fmst-go">${fa('fa-chevron-right')}</span></button>${types.length > 1 ? `<button type="button" class="fmss-grip" data-grip aria-label="${esc(t('set_move_name', 'Move {name}', { name:type.label }))}">${fa('fa-grip-vertical')}</button>` : ''}</div>`;
      return {
        tools:button(t('set_new', 'New'), 'data-act="new"', { icon:'fa-plus', tone:'primary' }),
        html:`${types.length ? group('', types.map(line).join('')) : empty('fa-calendar-check', t('set_no_types', 'No appointment types yet'))}${away.length ? group(t('set_archived', 'Archived'), away.map((type) => `<div class="fmst-row fmss-away">${tile(type)}<span class="fmst-row-text"><b>${esc(type.label)}</b></span>${button(t('set_restore', 'Bring back'), `data-act="restore" data-id="${esc(type.id)}"`)}</div>`).join('')) : ''}`,
        ready:(view) => sorting(view.querySelector('.fmst-card'), (ids) => arrange(ctx, ids))
      };
    },
    async act(ctx, name, hit){
      if (name === 'new') { ctx.forget('type:new'); ctx.go('types', 'new'); return; }
      const id = hit.dataset.id || ctx.data.at;
      const change = async (action, value, done) => { ctx.say('saving'); try { const answer = await act(ctx, action, value); Object.assign(now(ctx), only(answer, ['types', 'archived'])); tell(ctx); ctx.say('saved'); done?.(answer); } catch (error) { ctx.say('failed', clean(error?.message)); } };
      if (name === 'restore') { await change('scheduling.types.archive', { id, archived:false }, ctx.refresh); return; }
      const which = ctx.docOf(hit) || typeDoc(ctx, id), own = which.get('id') || id;
      if (name === 'copy') { await which.flush(); await change('scheduling.types.save', { copy_of:own }, (answer) => ctx.go('types', answer.type.id)); }
      if (name === 'archive') ctx.confirm(hit, t('set_archive_sure', 'Archive it?'), async () => { await which.flush(); await change('scheduling.types.archive', { id:own, archived:true }, () => { ctx.forget(`type:${own}`); ctx.go('types'); }); });
      if (name === 'form') { ctx.close?.(); root.Portal?.navigation?.navigate?.({ tab:'documents_studio', studioSection:'forms', studioFolder:null, studioDocument:`form:${hit.dataset.id}` }, { source:'scheduling-settings', ownedKeys:['tab', 'studioSection', 'studioFolder', 'studioDocument'] }); }
    }
  });
  function typePage(ctx, page){
    const fresh = page === 'new' || !typeOf(ctx, page);
    ctx.data.at = fresh ? 'new' : page;
    const which = typeDoc(ctx, fresh ? '' : page), name = `type:${fresh ? 'new' : page}`;
    const departments = array(now(ctx).departments).filter((one) => one.status !== 'archived'), forms = array(object(now(ctx).forms)[which.get('id')]), office = clean(now(ctx).company_office), messages = object(ctx.data.messages);
    const C = 'configuration.', event = which.get('configuration.event_type_id');
    const counts = [['', t('set_counts_visit', 'A visit'), 'fa-calendar'], ['sales_appointment', t('set_counts_sales', 'A sales appointment'), 'fa-handshake'], ['sales_follow_up', t('set_counts_follow', 'A sales follow-up'), 'fa-rotate-right'], ['project_work', t('set_counts_work', 'Project work'), 'fa-hammer']];
    if (event && !counts.some(([id]) => id === event)) counts.push([event, event.replaceAll('_', ' ')]);
    const labelOf = t('set_length', 'Length');
    return {
      title:which.get('label') || t('set_new_type', 'New appointment type'),
      tools:`${icon('fa-copy', 'copy', t('set_copy', 'Copy'))}${icon('fa-box-archive', 'archive', t('set_archive', 'Archive'))}`,
      html:`<div data-doc="${esc(name)}">
        ${group('', `<div class="fmst-block">${part('look', '')}</div>`)}
        ${group(t('set_time', 'Time'), `${row({ icon:'fa-calendar-day', label:t('set_books', 'Books'), control:seg(`${C}timing_mode`, [['timed', t('set_books_time', 'A time')], ['days', t('set_books_days', 'Whole days')]], t('set_books', 'Books')) })}
          ${fold(`${C}timing_mode=timed`, `${row({ icon:'fa-stopwatch', label:labelOf, control:part('span', `${C}duration_minutes`, { units:['minute', 'hour'], min:5, max:1440, label:labelOf }) })}${row({ icon:'fa-clock', label:t('set_customer_told', 'The customer is told'), control:seg('arrival', [['exact', t('set_exact', 'The time')], ['window', t('set_window', 'A window')]], t('set_customer_told', 'The customer is told')) })}${fold('arrival=window', row({ label:t('set_window_length', 'Window'), control:part('span', `${C}window_minutes`, { units:['minute', 'hour'], min:5, max:1440, label:t('set_window_length', 'Window') }) }))}${row({ icon:'fa-list-ol', label:t('set_starts_every', 'Start times every'), control:part('pick', `${C}slot_minutes`, { label:t('set_starts_every', 'Start times every'), items:stepItems(which.get('configuration.slot_minutes')) }) })}`)}
          ${fold(`${C}timing_mode=days`, row({ icon:'fa-stopwatch', label:labelOf, control:`<span class="fmst-inline">${input(`${C}duration_days`, { type:'number', label:labelOf, width:'68px', attrs:'min="1" max="31" step="1"' })}${part('counted', `${C}duration_days`, { unit:'day' })}</span>` }))}
          ${toggle('repeats', t('set_repeats', 'Repeats'), { icon:'fa-repeat' })}${fold('repeats', row({ label:t('set_every', 'Every'), control:`<span class="fmst-inline wrap">${input(`${C}recurrence.interval`, { type:'number', label:t('set_every', 'Every'), width:'58px', attrs:'min="1" max="52" step="1"' })}${part('pick', `${C}recurrence.frequency`, { label:t('set_every', 'Every'), count:`${C}recurrence.interval`, items:[['daily', 'day'], ['weekly', 'week'], ['monthly', 'month'], ['quarterly', ''], ['yearly', 'year']].map(([id, one]) => [id, one ? unitWord(one) : t('set_quarters', 'quarters'), '', one ? unitWord(one, 1) : t('set_quarter', 'quarter')]) })}${input(`${C}recurrence.occurrence_count`, { type:'number', label:t('set_visits_in_all', 'visits in all'), after:t('set_visits_in_all', 'visits in all'), width:'138px', attrs:'min="2" max="52" step="1"' })}</span>` }))}`)}
        ${group(t('set_who', 'Who can take it'), `<div class="fmst-block">${part('staff', `${C}requirements`)}</div>${departments.length > 1 ? row({ icon:'fa-sitemap', label:t('set_belongs', 'Belongs to'), control:part('several', `${C}department_ids`, { items:departments.map((one) => [one.id, one.label]) }) }) : ''}`)}
        ${group(t('set_where', 'Where'), `${row({ icon:'fa-location-dot', label:t('set_place', 'Place'), control:part('pick', `${C}location.mode`, { label:t('set_place', 'Place'), items:[['project', t('set_place_project', 'The project’s address'), 'fa-house'], ['company_office', t('set_place_office', 'Our office'), 'fa-building'], ['custom', t('set_place_other', 'Another address'), 'fa-map-pin'], ['none', t('set_place_none', 'No place'), 'fa-phone']] }) })}
          ${fold(`${C}location.mode=custom`, `<div class="fmst-block">${input(`${C}location.address`, { label:t('set_address', 'Address'), placeholder:t('set_address', 'Address'), width:'min(420px,100%)' })}</div>`)}
          ${fold(`${C}location.mode=company_office`, `<div class="fmst-block"><span class="fmst-note">${esc(office || t('set_no_office', 'Your company has no address yet'))}</span></div>`)}
          ${toggle(`${C}requires_project`, t('set_needs_project', 'Has to be for a project'), { icon:'fa-folder' })}
          ${row({ icon:'fa-chart-line', label:t('set_counts_as', 'Counts as'), control:part('pick', `${C}event_type_id`, { label:t('set_counts_as', 'Counts as'), items:counts }) })}
          ${toggle(`${C}delivery`, t('set_delivery', 'It is a delivery'), { icon:'fa-truck' })}
          ${ctx.can('crew.location_tracking') ? row({ icon:'fa-user-clock', label:t('set_timed_by', 'Arriving and leaving is marked by'), control:part('pick', `${C}visit_timing`, { label:t('set_timed_by', 'Arriving and leaving is marked by'), items:[['manual', t('set_timed_person', 'The person'), 'fa-hand-pointer'], ['location', t('set_timed_phone', 'Their phone’s location'), 'fa-location-crosshairs'], ['both', t('set_timed_first', 'Whichever is first'), 'fa-code-merge']] }) }) : ''}`)}
        ${forms.length || ctx.can('lead_forms.appointment_form') ? group(t('set_online', 'Customers can book it on'), forms.map((form) => row({ tag:'button', icon:'fa-globe', label:form.name, attrs:`data-act="form" data-id="${esc(form.id)}"`, chevron:true })).join('') || row({ tag:'button', icon:'fa-globe', label:t('set_no_forms', 'No website form books it yet'), attrs:'data-act="form" data-id=""', chevron:true })) : ''}
        ${group(t('set_customer_gets', 'The customer gets'), `${messages.enabled === true || which.get('configuration.customer_texts.confirm') ? toggle(`${C}customer_texts.confirm`, t('set_msg_confirm', 'Confirmation'), { icon:'fa-circle-check' }) : ''}${toggle(`${C}customer_texts.reminder`, t('set_msg_reminder', 'Reminder'), { icon:'fa-bell' })}${toggle(`${C}customer_texts.on_my_way`, t('set_msg_way', 'On the way'), { icon:'fa-truck-fast' })}${row({ tag:'button', icon:'fa-message', label:t('set_messages', 'Customer messages'), attrs:'data-go="messages"', chevron:true })}`)}</div>`,
      ready(view){
        const tools = ctx.host.querySelector('[data-tools]'), title = ctx.host.querySelector('[data-title]');
        // A new one can be copied or archived once it is there.
        const there = () => { tools.hidden = !which.get('id'); if (clean(which.get('label'))) title.textContent = which.get('label'); };
        there(); which.changed = there;
        const watch = root.setInterval ? new MutationObserver(there) : null, said = ctx.host.querySelector('[data-said]');
        if (fresh) { watch?.observe(said, { attributes:true, attributeFilter:['class'] }); view.querySelector('[data-path=label]')?.focus({ preventScroll:true }); }
        return () => { which.changed = null; watch?.disconnect(); tools.hidden = false; };
      }
    };
  }
  const stepItems = (current) => [...new Set([15, 30, 60, 120, Number(current) || 30])].sort((a, b) => a - b).map((minutes) => [minutes, lasts(minutes)]);
  /** The order they are offered in: shown at once, one save after another, and put back when it could not be saved. */
  async function arrange(ctx, ids){
    const before = now(ctx).types;
    now(ctx).types = ids.map((id) => before.find((one) => one.id === id)).filter(Boolean);
    ctx.say('saving');
    try { const answer = await act(ctx, 'scheduling.types.order', { ids }); if (array(answer.types).length) now(ctx).types = answer.types; tell(ctx); ctx.say('saved'); }
    catch (error) { now(ctx).types = before; ctx.say('failed', clean(error?.message)); ctx.refresh(); }
  }
  /** Drags a line of a card by its grip, with a mouse, a finger or the arrow keys; the others make room. */
  function sorting(card, done){
    if (!card?.querySelector('[data-grip]')) return;
    const lines = () => [...card.querySelectorAll('.fmss-type')], ids = () => lines().map((one) => one.dataset.id);
    card.addEventListener('keydown', (event) => {
      const grip = event.target.closest('[data-grip]'), way = { ArrowUp:-1, ArrowDown:1 }[event.key];
      if (!grip || !way) return;
      event.preventDefault();
      const line = grip.closest('.fmss-type'), all = lines(), to = all[all.indexOf(line) + way];
      if (!to) return;
      if (way < 0) to.before(line); else to.after(line);
      grip.focus({ preventScroll:true }); void done(ids());
    });
    card.addEventListener('pointerdown', (event) => {
      const grip = event.target.closest('[data-grip]');
      if (!grip || event.button) return;
      event.preventDefault();
      const line = grip.closest('.fmss-type'), all = lines(), from = all.indexOf(line), boxes = all.map((one) => one.getBoundingClientRect()), high = boxes[from].height, view = card.closest('.fmst-view'), scrolled = view.scrollTop;
      let to = from, y = event.clientY;
      grip.setPointerCapture(event.pointerId); card.classList.add('is-sorting'); line.classList.add('is-held');
      const move = () => {
        const by = y - event.clientY + view.scrollTop - scrolled, middle = boxes[from].top + high / 2 + by;
        to = boxes.reduce((at, box, index) => index === from ? at : index < from ? (middle < box.top + box.height / 2 ? Math.min(at, index) : at) : middle > box.top + box.height / 2 ? Math.max(at, index) : at, from);
        line.style.transform = `translateY(${by}px)`;
        all.forEach((one, index) => { if (one !== line) one.style.transform = index > from && index <= to ? `translateY(${-high}px)` : index < from && index >= to ? `translateY(${high}px)` : ''; });
      };
      const moved = (next) => { y = next.clientY; const box = view.getBoundingClientRect(); if (y < box.top + 40) view.scrollTop -= 8; else if (y > box.bottom - 40) view.scrollTop += 8; move(); };
      const end = (last) => {
        grip.removeEventListener('pointermove', moved); grip.removeEventListener('pointerup', end); grip.removeEventListener('pointercancel', end);
        if (last.type === 'pointercancel') to = from;
        line.classList.remove('is-held'); line.style.transform = to === from ? '' : `translateY(${boxes[to].top - boxes[from].top + (to > from ? boxes[to].height - high : 0)}px)`;
        setTimeout(() => { card.classList.remove('is-sorting'); all.forEach((one) => { one.style.transform = ''; }); if (to !== from) { if (to > from) all[to].after(line); else all[to].before(line); void done(ids()); } }, ctxStill() ? 0 : 170);
      };
      grip.addEventListener('pointermove', moved); grip.addEventListener('pointerup', end); grip.addEventListener('pointercancel', end);
    });
  }
  const ctxStill = () => { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };

  // ---- Booking rules -------------------------------------------------------------------------------------------------------------
  const RULES = ['days', 'start', 'end', 'by_day', 'different_by_day', 'limits_team', 'buffer_minutes', 'slot_minutes', 'min_notice_minutes', 'horizon_days', 'daily_limit', 'hold_back_count', 'hold_back_percent', 'travel', 'overlap'];
  const rulesDoc = (ctx) => saver(ctx, 'rules', {
    action:'scheduling.rules.save', value:now(ctx).rules, keys:RULES, deep:1,
    settle(one){
      const back = one.back || (one.hold_back_count > 0 ? 'count' : one.hold_back_percent > 0 ? 'percent' : 'none'), limited = one.limited ?? one.daily_limit > 0;
      if (back === 'none') { one.hold_back_count = 0; one.hold_back_percent = 0; }
      if (back === 'count') { one.hold_back_count ||= 1; one.hold_back_percent = 0; }
      if (back === 'percent') { one.hold_back_percent ||= 10; one.hold_back_count = 0; }
      one.daily_limit = limited ? one.daily_limit || 8 : 0;
      return { ...one, back, limited };
    },
    before(draft, path){ if (path === 'different_by_day' && !draft.different_by_day) for (const day of WEEK) draft.by_day[day] = { start:draft.start, end:draft.end }; },
    valid:(one) => (one.different_by_day ? array(one.days).some((day) => object(one.by_day[day]).end <= object(one.by_day[day]).start) : one.end <= one.start) ? t('set_hours_wrong', 'The end has to be after the start.') : '',
    take:(answer) => { now(ctx).rules = answer.rules; if (answer.rules.travel.enabled) switches(ctx); return answer.rules; }
  });
  const OVERLAP = () => [['warn', t('set_overlap_warn', 'Warn')], ['block', t('set_overlap_block', 'Block')], ['allow', t('set_overlap_allow', 'Allow')]];
  const ownLine = (rule) => [rule.bookable === false ? t('set_not_bookable', 'Can’t be booked') : '', rule.buffer_minutes ? t('set_extra_between', '{time} more between', { time:lasts(rule.buffer_minutes) }) : '', rule.travel_enabled === false ? t('set_no_travel', 'No drive time') : '', rule.overlap && rule.overlap !== 'inherit' ? `${t('set_double', 'Double booking')}: ${OVERLAP().find(([id]) => id === rule.overlap)?.[1]}` : ''].filter(Boolean).join('  ·  ');
  S.define({
    id:'rules', icon:'fa-sliders', title:() => t('set_rules', 'Booking rules'), find:'hours availability buffer notice travel drive double booking overlap capacity daily limit assignment', allowed,
    load:(ctx) => Promise.all([read(ctx), workforce(ctx)]),
    draw(ctx, page){
      if (page.startsWith('who:')) return whoPage(ctx, page.slice(4));
      if (page.startsWith('own:')) return ownPage(ctx, page.slice(4));
      rulesDoc(ctx);
      const events = Object.entries(object(ctx.data.eventTypes)).filter(([, type]) => object(type).status !== 'archived'), own = array(now(ctx).assignee_rules);
      const hours = t('set_hours', 'Hours'), between = t('set_between', 'Time between visits'), number = (path, label, attrs, more = {}) => input(path, { type:'number', label, attrs, width:'76px', ...more });
      return `<div data-doc="rules">
        ${group(hours, `<div class="fmst-block">${part('several', 'days', { items:WEEK.map((day) => [day, dayName(day)]), week:true, least:t('set_one_day', 'Keep at least one day open.') })}</div>
          ${fold('!different_by_day', row({ icon:'fa-clock', label:t('set_visits_from', 'Visits are between'), control:`<span class="fmst-span"><input type="time" data-picker-near data-path="start" data-as="text" aria-label="${esc(t('set_from', 'From'))}"><i>–</i><input type="time" data-picker-near data-path="end" data-as="text" aria-label="${esc(t('set_to', 'To'))}"></span>` }))}
          ${toggle('different_by_day', t('set_by_day', 'Different hours on some days'), { icon:'fa-calendar-week' })}${fold('different_by_day', `<div class="fmst-block">${part('week', 'by_day')}</div>`)}
          ${toggle('limits_team', t('set_limits_team', 'Your team’s bookings follow these rules too'), { icon:'fa-user-lock' })}`)}
        ${group(t('set_fit', 'How visits fit'), `${row({ icon:'fa-arrows-left-right', label:between, control:part('span', 'buffer_minutes', { units:['minute', 'hour'], max:240, label:between }) })}
          ${toggle('travel.enabled', t('set_travel', 'Leave time to drive'), { icon:'fa-car' })}${fold('travel.enabled', `${row({ label:t('set_speed', 'Average speed'), control:number('travel.average_speed_mph', t('set_speed', 'Average speed'), 'min="5" max="80" step="1"', { after:t('set_mph', 'mph'), width:'92px' }) })}${row({ label:t('set_road', 'Roads are longer than a straight line'), control:number('travel.multiplier', t('set_road', 'Roads are longer than a straight line'), 'min="1" max="3" step="0.05"', { before:'×' }) })}${row({ label:t('set_drive_least', 'Shortest drive'), control:part('span', 'travel.minimum_minutes', { units:['minute'], max:120, label:t('set_drive_least', 'Shortest drive') }) })}${row({ label:t('set_drive_spare', 'Spare time on each drive'), control:part('span', 'travel.slack_minutes', { units:['minute'], max:360, label:t('set_drive_spare', 'Spare time on each drive') }) })}${row({ label:t('set_drive_unknown', 'When an address is missing'), control:part('span', 'travel.default_minutes', { units:['minute'], max:240, label:t('set_drive_unknown', 'When an address is missing') }) })}`)}
          ${row({ icon:'fa-clone', label:t('set_double', 'Double booking'), control:seg('overlap', OVERLAP(), t('set_double', 'Double booking')) })}`)}
        ${group(t('set_when_customers', 'When customers book'), `${row({ icon:'fa-hourglass-start', label:t('set_soonest', 'No sooner than'), control:part('span', 'min_notice_minutes', { label:t('set_soonest', 'No sooner than'), after:t('set_from_now', 'from now') }) })}
          ${row({ icon:'fa-calendar-plus', label:t('set_furthest', 'Up to'), control:number('horizon_days', t('set_furthest', 'Up to'), 'min="1" max="365" step="1"', { after:t('set_days_ahead', 'days ahead'), width:'136px' }) })}
          ${toggle('limited', t('set_daily', 'Limit visits in a day'), { icon:'fa-gauge' })}${fold('limited', row({ label:t('set_daily_most', 'Most in a day'), control:number('daily_limit', t('set_daily_most', 'Most in a day'), 'min="1" max="50" step="1"') }))}
          ${row({ icon:'fa-shield', label:t('set_back', 'Keep openings back for your team'), control:seg('back', [['none', t('set_back_none', 'None')], ['count', t('set_back_count', 'A number')], ['percent', t('set_back_share', 'A share')]], t('set_back', 'Keep openings back for your team')) })}${fold('back=count', row({ label:t('set_back_each', 'Kept back at each time'), control:number('hold_back_count', t('set_back_each', 'Kept back at each time'), 'min="1" max="20" step="1"') }))}${fold('back=percent', row({ label:t('set_back_each', 'Kept back at each time'), control:number('hold_back_percent', t('set_back_each', 'Kept back at each time'), 'min="1" max="90" step="1"', { after:'%' }) }))}`)}</div>
        ${group(t('set_own_rules', 'People and groups with their own rules'), own.map((rule) => row({ tag:'button', icon:rule.type === 'resource_group' ? 'fa-user-group' : 'fa-user', label:rule.name || t('set_gone', 'No longer here'), note:ownLine(rule), attrs:`data-go="rules|own:${esc(rule.key)}"`, chevron:true })).join('') || `<div class="fmst-block"><span class="fmst-note">${esc(t('set_own_none', 'Everyone follows the rules above'))}</span></div>`, { tools:button(t('set_add', 'Add'), 'data-act="own"', { icon:'fa-plus', tone:'quiet' }) })}
        ${events.length ? group(t('set_who_assigned', 'Who can be assigned'), events.map(([id, type]) => row({ tag:'button', icon:'fa-user-check', label:clean(type.label || type.name) || id.replaceAll('_', ' '), note:whoLine(ctx, policyOf(ctx, id)), attrs:`data-go="rules|who:${esc(id)}"`, chevron:true })).join('')) : ''}`;
    },
    async act(ctx, name, hit){
      if (name === 'own') { const taken = new Set(array(now(ctx).assignee_rules).map((one) => one.key.toLowerCase())), items = people(ctx, ['organization_user', 'resource_group'], () => false, (one) => one.key).filter((one) => one.head || !taken.has(String(one.id).toLowerCase())); menu(hit, items, (item) => { ctx.go('rules', `own:${item.id}`); }, { label:t('set_add', 'Add') }); }
      if (name === 'own-off') { const key = ctx.data.own; ctx.say('saving'); try { const answer = await act(ctx, 'scheduling.assignee-rules.save', { assignee:assigneeOf(key), clear:true }); now(ctx).assignee_rules = answer.assignee_rules; ctx.forget(`own:${key}`); tell(ctx); ctx.say('saved'); ctx.go('rules'); } catch (error) { ctx.say('failed', clean(error?.message)); } }
    }
  });
  const assigneeOf = (key) => ({ type:key.slice(0, key.indexOf(':')), id:key.slice(key.indexOf(':') + 1) });
  function ownPage(ctx, key){
    ctx.data.own = key;
    const found = array(now(ctx).assignee_rules).find((one) => one.key.toLowerCase() === key.toLowerCase()), who = array(now(ctx).resources).find((one) => one.key.toLowerCase() === key.toLowerCase());
    saver(ctx, `own:${key}`, {
      action:'scheduling.assignee-rules.save', keys:['bookable', 'overlap', 'buffer_minutes', 'travel_enabled'], value:found || { key, bookable:true, overlap:'inherit', buffer_minutes:0, travel_enabled:true },
      more:() => ({ assignee:assigneeOf(key) }),
      take(answer, next){ now(ctx).assignee_rules = answer.assignee_rules; return answer.rule || only(next, ['key', 'bookable', 'overlap', 'buffer_minutes', 'travel_enabled']); }
    });
    return {
      title:found?.name || who?.name || t('set_gone', 'No longer here'), tools:found ? button(t('set_own_off', 'Use the company’s'), 'data-act="own-off"') : '',
      html:`<div data-doc="own:${esc(key)}">${group('', `${toggle('bookable', t('set_can_book', 'Can be booked'), { icon:'fa-calendar-check' })}${fold('bookable', `${row({ label:t('set_extra', 'More time between visits'), control:part('span', 'buffer_minutes', { units:['minute', 'hour'], max:240, label:t('set_extra', 'More time between visits') }) })}${ctx.can('scheduling.travel_time') && object(now(ctx).rules).travel?.enabled ? toggle('travel_enabled', t('set_travel', 'Leave time to drive')) : ''}${row({ label:t('set_double', 'Double booking'), control:part('pick', 'overlap', { label:t('set_double', 'Double booking'), items:[['inherit', t('set_as_company', 'Same as company')], ...OVERLAP()] }) })}`)}`)}</div>`
    };
  }
  /** Who may be given one kind of event: what is saved, or what the calendar does while nothing is. */
  function policyOf(ctx, id){ return object(now(ctx).rules).assignment?.[id] || root.PlatformScheduling?.assignmentPolicyForEventType?.(object(ctx.data.eventTypes)[id], id) || { allow_unassigned:true, rules:[] }; }
  /** A permission set by name; the standard ones the calendar uses (sales_appointments) are not in the company's list. */
  const roleName = (ctx, id) => array(ctx.data.roles).find((one) => one.id === id)?.name || root.PlatformScheduling?.labelFor?.(ctx.data.places, 'roles', id) || id.replaceAll('_', ' ');
  const roleItems = (ctx, chosen) => [...new Set([...array(chosen).filter((id) => !array(ctx.data.roles).some((one) => one.id === id)), ...array(ctx.data.roles).map((one) => one.id)])].map((id) => [id, roleName(ctx, id)]);
  const ruleFor = (policy, type) => array(policy.rules).find((one) => array(one.subject_types).includes(type));
  function whoLine(ctx, policy){
    const users = ruleFor(policy, 'organization_user'), groups = ruleFor(policy, 'resource_group'), named = (rule) => [...array(rule?.role_ids).map((id) => roleName(ctx, id)), ...array(rule?.group_kind_ids).map((id) => array(ctx.data.kinds).find((one) => one.id === id)?.name || id.replaceAll('_', ' ')), ...array(rule?.subject_ids).map((id) => array(now(ctx).resources).find((one) => one.id === id)?.name).filter(Boolean)];
    return [users && (named(users).join(', ') || t('set_any_person', 'Anyone')), groups && (named(groups).join(', ') || t('set_any_group', 'Any group')), ruleFor(policy, 'organization_connection') && t('set_companies', 'Outside companies')].filter(Boolean).join('  ·  ') || t('set_nobody', 'Nobody');
  }
  function whoPage(ctx, id){
    const flat = (policy) => { const users = ruleFor(policy, 'organization_user'), groups = ruleFor(policy, 'resource_group'), list = (rule, key) => array(rule?.[key]); return { allow_unassigned:policy.allow_unassigned !== false, users:!!users, user_ids:list(users, 'subject_ids'), role_ids:list(users, 'role_ids'), user_tags:list(users, 'assignment_tag_ids'), groups:!!groups, group_ids:list(groups, 'subject_ids'), kind_ids:list(groups, 'group_kind_ids'), group_tags:list(groups, 'assignment_tag_ids'), companies:!!ruleFor(policy, 'organization_connection') }; };
    const type = object(object(ctx.data.eventTypes)[id]), start = policyOf(ctx, id);
    ctx.doc(`who:${id}`, () => ({
      value:flat(start), valid:(one) => one.allow_unassigned || one.users || one.groups || one.companies ? '' : t('set_someone', 'Let someone be assigned, or let it go unassigned.'),
      async write(one){
        const old = policyOf(ctx, id), rule = (on, name, type_, more) => on ? [{ ...ruleFor(old, type_), id:ruleFor(old, type_)?.id || name, subject_types:[type_], ...more }] : [];
        const policy = { allow_unassigned:one.allow_unassigned, rules:[...rule(one.users, 'users', 'organization_user', { subject_ids:one.user_ids, role_ids:one.role_ids, assignment_tag_ids:one.user_tags }), ...rule(one.groups, 'groups', 'resource_group', { subject_ids:one.group_ids, group_kind_ids:one.kind_ids, assignment_tag_ids:one.group_tags }), ...rule(one.companies, 'connections', 'organization_connection', {})] };
        const answer = await act(ctx, 'scheduling.rules.save', { assignment:{ [id]:policy } });
        now(ctx).rules = answer.rules; tell(ctx);
        return flat(answer.rules.assignment[id]);
      }
    }));
    const some = (list) => array(list).map((one) => [one.id, one.name]), roles = roleItems(ctx, flat(start).role_ids), kinds = some(ctx.data.kinds), tags = some(ctx.data.tags);
    const block = (label, inner) => `<div class="fmst-block"><span class="fmst-label">${esc(label)}</span>${inner}</div>`;
    return { title:clean(type.label || type.name) || id.replaceAll('_', ' '), html:`<div data-doc="who:${esc(id)}">
      ${group('', `${toggle('users', t('set_people', 'People'), { icon:'fa-user' })}${fold('users', `${roles.length ? block(t('set_with_role', 'With one of these permission sets'), part('several', 'role_ids', { items:roles })) : ''}${block(t('set_only_these', 'Only these people'), part('names', 'user_ids', { types:['organization_user'], add:t('set_add', 'Add'), none:t('set_any_match', 'Anyone who matches') }))}${tags.length ? block(t('set_with_tags', 'With these tags'), part('several', 'user_tags', { items:tags })) : ''}`)}
        ${toggle('groups', t('set_groups', 'Groups'), { icon:'fa-user-group' })}${fold('groups', `${kinds.length ? block(t('set_of_kind', 'Of these kinds'), part('several', 'kind_ids', { items:kinds })) : ''}${block(t('set_only_groups', 'Only these groups'), part('names', 'group_ids', { types:['resource_group'], add:t('set_add', 'Add'), none:t('set_any_match_group', 'Any group that matches') }))}${tags.length ? block(t('set_with_tags', 'With these tags'), part('several', 'group_tags', { items:tags })) : ''}`)}
        ${toggle('companies', t('set_companies', 'Outside companies'), { icon:'fa-building' })}
        ${toggle('allow_unassigned', t('set_unassigned', 'Can be left unassigned'), { icon:'fa-user-slash' })}`)}</div>` };
  }

  // ---- Customer messages ---------------------------------------------------------------------------------------------------------
  const messagesDoc = (ctx) => saver(ctx, 'messages', {
    action:'scheduling.messages.save', value:ctx.data.messages, deep:2,
    keys:['enabled', 'default_required', 'channels', 'include_portal_link', 'no_response_action', 'confirmation_deadline_minutes_before', 'response_window_hours', 'schedule', 'reminder', 'messages', 'visibility'],
    // Which types ask is shown while only some do.
    view:(one) => ({ ...one, some_types:one.default_required !== true || array(now(ctx).types).some((type) => object(object(type.configuration).customer_texts).confirm === false) }),
    settle:(one) => ({ ...one, default_required:String(one.default_required) === 'true', wait_minutes:one.wait_minutes ?? one.response_window_hours * 60, response_window_hours:one.wait_minutes === undefined ? one.response_window_hours : Math.max(1, Math.round(one.wait_minutes / 60)) }),
    valid:(one) => (one.enabled && !one.channels.sms && !one.channels.email) || (one.reminder.enabled && !one.reminder.channels.sms && !one.reminder.channels.email) ? t('set_one_way', 'Choose text, email or both.') : '',
    take(answer){ const { settings, revision } = answer, next = settings ? { ...settings, revision } : answer; ctx.data.messages = next; root.PlatformScheduling?.setConfirmationSettings?.(next); return next; }
  });
  const whenLine = (rule) => {
    const at = clock(rule.time_of_day);
    if (rule.mode === 'before_offset') return t('set_when_before', '{time} before', { time:lasts(Number(rule.offset_minutes) || 0) });
    if (rule.mode === 'days_before' && Number(rule.days_before)) return Number(rule.days_before) === 1 ? t('set_when_day_before', 'The day before at {at}', { at }) : t('set_when_days_before', '{time} before at {at}', { time:unit(Number(rule.days_before), 'day', 'long'), at });
    return t('set_when_same_day', 'That day at {at}', { at });
  };
  const ahead = (rule) => rule.mode === 'before_offset' ? Number(rule.offset_minutes) || 0 : rule.mode === 'days_before' ? (Number(rule.days_before) || 0) * 1440 + 60 : 180;
  /** The words of a message that would go out: none written means none sent. */
  const written = (which, way, channel) => channel === 'sms' ? clean(which.get(way === 'confirm' ? 'messages.sms_text' : way === 'reminder' ? 'messages.reminder_sms_text' : 'messages.on_my_way_text')) : clean(which.get(way === 'confirm' ? 'messages.email_body' : 'messages.reminder_email_body'));
  const waysOf = (which, way) => { const from = way === 'confirm' ? which.get('channels') : which.get('reminder.channels'); return ['sms', 'email'].filter((one) => object(from)[one] === true); };
  S.define({
    id:'messages', icon:'fa-message', title:() => t('set_messages', 'Customer messages'), find:'confirmation reminder on the way follow-up text email no reply', allowed,
    load:(ctx) => Promise.all([read(ctx), readMessages(ctx), channels(ctx), workforce(ctx), ctx.read('feedback', async () => { if (!ctx.can('apps.feedback')) return true; ctx.data.feedback = await root.PlatformAPI.request(`${root.PlatformAPI.baseUrl?.().replace(/\/platform\/?$/, '') || '/v1'}/feedback/organizations/${encodeURIComponent(ctx.org)}/branches/${encodeURIComponent(ctx.branch)}/settings`).then((answer) => object(answer.settings)).catch(() => null); return true; })]),
    draw(ctx, page){
      const which = messagesDoc(ctx);
      if (page === 'confirm' || page === 'reminder' || page === 'way') return messagePage(ctx, which, page);
      const texting = text(ctx), emails = mail(ctx);
      const setup = `${texting === 'ready' ? '' : row({ icon:'fa-message', label:texting === 'pending' ? t('set_text_waiting', 'Texting is waiting for approval') : texting === 'attention' ? t('set_text_attention', 'Texting needs a change') : t('set_text_off', 'Texting isn’t set up'), control:texting === 'pending' ? chip(t('set_pending', 'Pending')) : button(t('set_set_up', 'Set up'), 'data-act="texting"', { tone:'primary' }) })}${emails ? '' : row({ icon:'fa-envelope', label:t('set_email_off', 'Email isn’t set up'), control:button(t('set_set_up', 'Set up'), 'data-act="email"', { tone:'primary' }) })}`;
      const step = ({ id, icon:sign, label, when, on, state = '', path = '', attrs = '' }) => `<li class="${on ? 'on' : ''}" data-step="${id}"><span class="fmss-dot">${fa(sign)}</span>${attrs || path ? `<button type="button" class="fmss-step" ${attrs}>` : '<span class="fmss-step">'}<span class="fmst-row-text"><b>${esc(label)}</b>${when ? `<small>${esc(when)}</small>` : ''}</span>${state}${attrs || path ? `<span class="fmst-go">${fa('fa-chevron-right')}</span></button>` : '</span>'}${path ? K.sw(path, label) : '<i></i>'}</li>`;
      const ways = (way) => waysOf(which, way).map((one) => `<i class="fmst-row-icon">${fa(one === 'sms' ? 'fa-message' : 'fa-envelope', 'fa-regular')}</i>`).join('');
      const state = (way, on) => !on ? '' : waysOf(which, way).some((one) => !written(which, way, one)) ? chip(t('set_not_written', 'Not written'), 'warn') : ways(way);
      const confirm = which.get('schedule'), remind = which.get('reminder.schedule'), feedback = ctx.data.feedback;
      const asked = [{ ahead:ahead(confirm), html:step({ id:'confirm', icon:'fa-circle-check', label:t('set_ask_confirm', 'Ask to confirm'), when:whenLine(confirm), on:which.get('enabled'), state:state('confirm', which.get('enabled')), path:'enabled', attrs:'data-go="messages|confirm"' }) }, { ahead:ahead(remind), html:step({ id:'reminder', icon:'fa-bell', label:t('set_msg_reminder', 'Reminder'), when:whenLine(remind), on:which.get('reminder.enabled'), state:state('reminder', which.get('reminder.enabled')), path:'reminder.enabled', attrs:'data-go="messages|reminder"' }) }].sort((a, b) => b.ahead - a.ahead);
      const way = written(which, 'way', 'sms');
      return { html:`${setup ? group('', setup) : ''}<div data-doc="messages"><ol class="fmss-line">
        ${step({ id:'booked', icon:'fa-calendar-plus', label:t('set_booked', 'Booked') })}${asked.map((one) => one.html).join('')}
        ${step({ id:'way', icon:'fa-truck-fast', label:t('set_msg_way', 'On the way'), when:t('set_way_when', 'When someone taps it'), on:!!way, state:way ? `<i class="fmst-row-icon">${fa('fa-message', 'fa-regular')}</i>` : chip(t('set_not_written', 'Not written'), 'warn'), attrs:'data-go="messages|way"' })}
        ${step({ id:'visit', icon:'fa-house', label:t('set_the_visit', 'The visit') })}
        ${ctx.can('apps.feedback') && feedback ? step({ id:'after', icon:'fa-star', label:t('set_follow_up', 'Follow-up'), when:t('set_follow_when', 'Asks how it went'), on:feedback.enabled !== false, state:feedback.enabled === false ? chip(t('set_off', 'Off')) : '', attrs:'data-act="feedback"' }) : ''}</ol></div>` };
    },
    changed(ctx, which, path, view){
      // Asked of nobody would be no message at all: with no type that asks, every visit does.
      if (path === 'enabled' && which.get('enabled') && !which.get('default_required') && !array(now(ctx).types).some((type) => object(object(type.configuration).customer_texts).confirm === true)) which.set('default_required', true);
      if (path.endsWith('enabled') && view.querySelector('.fmss-line')) view.querySelector(`[data-step="${path === 'enabled' ? 'confirm' : 'reminder'}"]`)?.classList.toggle('on', which.get(path));
      if (/channels\.|^enabled$|^reminder\.enabled$/.test(path)) ctx.refresh();
      if (path === 'include_portal_link') ctx.data.editor?.refresh?.();
    },
    async act(ctx, name, hit){
      if (name === 'feedback') { ctx.close?.(); root.Portal?.navigation?.navigate?.({ tab:'feedback', feedbackView:'delivery' }, { source:'scheduling-settings', ownedKeys:['tab', 'feedbackView'] }); return; }
      if (name === 'texting' && text(ctx) !== 'off') { ctx.close?.(); root.Portal?.navigation?.navigate?.({ tab:'company_settings', sub:'comms', settingsView:'texts', settingsEntity:null }, { source:'scheduling-settings', ownedKeys:['tab', 'sub', 'settingsView', 'settingsEntity'] }); return; }
      if (name !== 'texting' && name !== 'email') return;
      hit.disabled = true; ctx.say('saving');
      try {
        const setup = await import('/libraries/guided-experiences/texting-setup.js?v=20261228-gp747');
        await setup.commsAction(ctx.org, 'comms.setup.start', { channel:name === 'email' ? 'email' : 'phone' }); await setup.syncSessions(ctx.org);
        ctx.fresh('channels'); ctx.say('saved'); ctx.refresh();
      } catch (error) { ctx.say('failed', clean(error?.message)); hit.disabled = false; }
    }
  });
  /** When a message goes out: before the visit, that day, or days before. */
  const whenRows = (path) => `${row({ icon:'fa-clock', label:t('set_send', 'Send'), control:seg(`${path}.mode`, [['days_before', t('set_send_days', 'Days before')], ['time_of_day|morning_of', t('set_send_day', 'That day')], ['before_offset', t('set_send_before', 'Just before')]], t('set_send', 'Send')) })}
    ${fold(`${path}.mode=days_before`, row({ label:t('set_send_days', 'Days before'), control:input(`${path}.days_before`, { type:'number', label:t('set_send_days', 'Days before'), width:'76px', attrs:'min="1" max="30" step="1"' }) }))}
    ${fold(`!${path}.mode=before_offset`, row({ label:t('set_at', 'At'), control:`<span class="fmst-span"><input type="time" data-picker-near data-path="${path}.time_of_day" data-as="text" aria-label="${esc(t('set_at', 'At'))}"></span>` }))}
    ${fold(`${path}.mode=before_offset`, row({ label:t('set_how_long', 'How long before'), control:part('span', `${path}.offset_minutes`, { min:5, label:t('set_how_long', 'How long before') }) }))}`;
  function messagePage(ctx, which, page){
    const base = page === 'reminder' ? 'reminder.' : '', on = page === 'way' ? '' : page === 'reminder' ? 'reminder.enabled' : 'enabled';
    const title = { confirm:t('set_ask_confirm', 'Ask to confirm'), reminder:t('set_msg_reminder', 'Reminder'), way:t('set_msg_way', 'On the way') }[page];
    const ways = page === 'way' ? ['sms'] : waysOf(which, page), editor = ways.length ? '<div class="fmst-message fmss-message" data-message></div>' : '';
    const NONE = [['keep_reserved', t('set_none_keep', 'Keep the visit')], ['notify_staff', t('set_none_tell', 'Tell the team')], ['release_to_unscheduled', t('set_none_release', 'Take it off the schedule')], ['cancel', t('set_none_cancel', 'Cancel the visit')]];
    const asks = page !== 'confirm' ? '' : `${group(t('set_no_answer', 'If they don’t answer'), `${row({ icon:'fa-circle-question', label:t('set_then', 'Then'), control:part('pick', 'no_response_action', { label:t('set_then', 'Then'), items:NONE }) })}${fold('!no_response_action=keep_reserved', `${row({ label:t('set_wait_for', 'Give them'), control:part('span', 'wait_minutes', { units:['hour', 'day'], min:60, max:10080, label:t('set_wait_for', 'Give them') }) })}${row({ label:t('set_wait_until', 'But no later than'), control:part('span', 'confirmation_deadline_minutes_before', { label:t('set_wait_until', 'But no later than'), after:t('set_before_visit', 'before the visit') }) })}`)}`)}
      ${group(t('set_who_sees', 'Who sees whether they confirmed'), `<div class="fmst-block">${seg('visibility.mode', [['everyone', t('set_everyone', 'Everyone')], ['permission', t('set_only_some', 'Only some')]], t('set_who_sees', 'Who sees whether they confirmed'))}</div>${fold('visibility.mode=permission', `<div class="fmst-block">${part('several', 'visibility.role_ids', { items:roleItems(ctx, which.get('visibility.role_ids')) })}</div>`)}`)}`;
    const body = `${page === 'way' ? '' : group(t('set_when', 'When'), `${whenRows(`${base}schedule`)}${page === 'confirm' && array(now(ctx).types).length ? row({ icon:'fa-calendar-check', label:t('set_which_visits', 'Which visits'), control:seg('default_required', [['true', t('set_every_visit', 'Every visit')], ['false', t('set_some_types', 'Some types')]], t('set_which_visits', 'Which visits')) }) : ''}${page === 'confirm' && array(now(ctx).types).length ? fold('some_types', `<div class="fmst-block">${part('asks', 'default_required')}</div>`) : ''}`)}
      ${group(t('set_message', 'Message'), `${page === 'way' ? '' : `${toggle(`${base}channels.sms`, t('set_by_text', 'Text'), { icon:'fa-message' })}${toggle(`${base}channels.email`, t('set_by_email', 'Email'), { icon:'fa-envelope' })}`}${editor ? `<div class="fmst-block">${editor}</div>` : ''}${page === 'confirm' && ctx.can('platform.customer_portal') ? toggle('include_portal_link', t('set_portal_link', 'Add the link to their portal'), { icon:'fa-link' }) : ''}`)}${asks}`;
    return {
      title, tools:on ? `<span data-doc="messages">${K.sw(on, title)}</span>` : '',
      html:`<div data-doc="messages">${on ? fold(on, body) : body}</div>`,
      async ready(view){
        ctx.fill(ctx.host.querySelector('[data-tools]'));
        const place = view.querySelector('[data-message]');
        if (!place) return;
        const library = root.FirstMateMessageEditor || await root.FirstMateEmbeddableApps.need('FirstMateMessageEditor');
        if (!place.isConnected) return;
        const KEYS = { confirm:{ sms:{ body:'sms_text' }, email:{ subject:'email_subject', body:'email_body' } }, reminder:{ sms:{ body:'reminder_sms_text' }, email:{ subject:'reminder_email_subject', body:'reminder_email_body' } }, way:{ sms:{ body:'on_my_way_text' } } }[page];
        const about = page === 'confirm' ? library.places.confirmation({ portal:() => which.get('include_portal_link') === true }) : page === 'reminder' ? library.places.visitReminder() : library.places.onMyWay();
        const words = (channel) => Object.fromEntries(Object.entries(KEYS[channel]).map(([field, key]) => [field, String(which.get(`messages.${key}`) || '')]));
        const made = ctx.data.editor = library.mount(place, { ...about, channels:ways, value:ways.length > 1 ? Object.fromEntries(ways.map((one) => [one, words(one)])) : words(ways[0]), placeholder:ways[0] === 'sms' ? { body:t('set_write_text', 'Write your text') } : {},
          onChange(value, { channel, field }){ const next = ways.length > 1 ? object(value)[channel] : value; which.set(`messages.${KEYS[channel][field]}`, String(object(next)[field] ?? ''), { soon:true }); } });
        return () => { ctx.data.editor = null; made.destroy(); };
      }
    };
  }

  // ---- Rescheduling ----------------------------------------------------------------------------------------------------------------
  const RESCHEDULE = ['can_move', 'can_cancel', 'portal', 'replies', 'agent_read', 'agent_write', 'change_notice_minutes', 'max_changes', 'hold_minutes', 'approval', 'tell_customer', 'tell_team', 'review_todo', 'review_role_ids', 'messages'];
  const rescheduleDoc = (ctx) => saver(ctx, 'rescheduling', {
    action:'scheduling.rescheduling.save', value:now(ctx).rescheduling, keys:RESCHEDULE,
    view:(one) => ({ ...one, any:one.can_move || one.can_cancel, reviewed:one.can_move && one.approval === 'required' }),
    take:(answer) => { now(ctx).rescheduling = answer.rescheduling; switches(ctx); return answer.rescheduling; }
  });
  // What each says, when, and whether it goes out as a text or email or is read in the portal.
  const WORDS = () => [['intro', t('set_w_intro', 'When they start to move a visit')], ['slot_prompt', t('set_w_choose', 'With the times to choose from'), 'replies'], ['no_slots', t('set_w_none', 'When nothing is open')], ['success', t('set_w_moved', 'When it has moved'), 'automatic'], ['requested', t('set_w_requested', 'When they have asked'), 'required'], ['approved', t('set_w_approved', 'When you approve'), 'required'], ['declined', t('set_w_declined', 'When you decline'), 'required']];
  S.define({
    id:'rescheduling', icon:'fa-calendar-xmark', title:() => t('set_rescheduling', 'Rescheduling'), find:'move cancel customer change approve portal', allowed,
    load:(ctx) => Promise.all([read(ctx), workforce(ctx), channels(ctx)]),
    draw(ctx, page){
      const which = rescheduleDoc(ctx);
      if (page === 'words') return wordsPage(ctx, which);
      rulesDoc(ctx);
      return `<div data-doc="rescheduling">
        ${group(t('set_customers_can', 'Customers can'), `${toggle('can_move', t('set_can_move', 'Move a visit'), { icon:'fa-calendar-day' })}${toggle('can_cancel', t('set_can_cancel', 'Cancel a visit'), { icon:'fa-calendar-xmark' })}`)}
        <div class="fmst-fold fmss-open" data-when="any"><div>
        ${group(t('set_until', 'Until'), `${row({ icon:'fa-hourglass-end', label:t('set_until_when', 'No later than'), control:part('span', 'change_notice_minutes', { label:t('set_until_when', 'No later than'), after:t('set_before_visit', 'before the visit') }) })}${fold('can_move', `${row({ label:t('set_times', 'Times one visit can move'), control:input('max_changes', { type:'number', label:t('set_times', 'Times one visit can move'), width:'76px', attrs:'min="1" max="20" step="1"' }) })}`)}`)}
        ${group(t('set_how', 'How'), `${toggle('portal', t('set_in_portal', 'In their portal'), { icon:'fa-window-maximize' })}${fold('can_move', `${toggle('replies', t('set_by_reply', 'By answering a text or email'), { icon:'fa-reply' })}${toggle('agent_read', t('set_agent_read', 'AI agents see open times'), { icon:'fa-robot' })}${fold('agent_read', toggle('agent_write', t('set_agent_write', 'AI agents move visits')))}<div data-doc="rules">${row({ icon:'fa-list-ol', label:t('set_offered_every', 'Offer times every'), control:part('pick', 'slot_minutes', { label:t('set_offered_every', 'Offer times every'), items:stepItems(object(now(ctx).rules).slot_minutes) }) })}</div>${row({ icon:'fa-lock', label:t('set_hold', 'Hold a chosen time for'), control:part('span', 'hold_minutes', { units:['minute'], min:1, max:30, label:t('set_hold', 'Hold a chosen time for') }) })}`)}`)}
        ${group(t('set_then_what', 'What happens'), `${toggle('tell_team', t('set_tell_team', 'Tell the team'), { icon:'fa-bell' })}${fold('can_move', row({ icon:'fa-bolt', label:t('set_a_move', 'A move'), control:seg('approval', [['automatic', t('set_at_once', 'Happens at once')], ['required', t('set_waits', 'Waits for your OK')]], t('set_a_move', 'A move')) }))}${fold('reviewed', `${toggle('review_todo', t('set_todo', 'Make a to-do'))}${fold('review_todo', `<div class="fmst-block"><span class="fmst-label">${esc(t('set_todo_for', 'For'))}</span>${part('several', 'review_role_ids', { items:roleItems(ctx, which.get('review_role_ids')) })}</div>`)}${row({ label:t('set_tell_customer', 'Tell the customer by'), control:part('pick', 'tell_customer', { label:t('set_tell_customer', 'Tell the customer by'), items:[['none', t('set_portal_only', 'Portal only')], ['sms', t('set_by_text', 'Text')], ['email', t('set_by_email', 'Email')], ['both', t('set_text_email', 'Text and email')]] }) })}`)}${fold('can_move', row({ tag:'button', icon:'fa-message', label:t('set_words', 'What customers read'), attrs:'data-go="rescheduling|words"', chevron:true }))}`)}
        </div></div></div>`;
    }
  });
  function wordsPage(ctx, which){
    const defaults = object(which.get('message_defaults')), required = which.get('approval') === 'required', shown = WORDS().filter(([, , when]) => !when || (when === 'replies' ? which.get('replies') : when === 'required' ? required : !required));
    return {
      title:t('set_words', 'What customers read'), html:`<div data-doc="rescheduling">${shown.map(([key, label]) => group(label, `<div class="fmst-block"><div class="fmst-message fmss-message" data-message="${key}" data-label="${esc(label)}"></div></div>`)).join('')}</div>`,
      async ready(view){
        const library = root.FirstMateMessageEditor || await root.FirstMateEmbeddableApps.need('FirstMateMessageEditor'), made = [];
        for (const place of view.querySelectorAll('[data-message]')) {
          if (!place.isConnected) return;
          const key = place.dataset.message;
          made.push(library.mount(place, { ...library.places.visitChange(key), channels:['sms'], label:place.dataset.label, value:{ body:String(which.get(`messages.${key}`) || '') }, placeholder:{ body:clean(defaults[key]).replaceAll('{{appointment_time}}', t('set_the_time', 'the new time')) }, onChange:(value) => which.set(`messages.${key}`, value.body, { soon:true }) }));
        }
        return () => made.forEach((one) => one.destroy());
      }
    };
  }

  // Weather's page is weather's own (libraries/platform-weather/settings.js), last in the list for a company that has the forecast.
  root.FirstMateWeather?.settingsPage?.(S);
})(window);

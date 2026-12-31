/* public/libraries/apps/crm/settings-sources.js
 *
 * Views' settings: Lead sources (the catalog as a tree, with what each brought and cost), Forms (the website forms and
 * what becomes of a lead from each) and Cancellations (how long a customer may cancel a sale). See settings.js.
 */
(function(root){
  'use strict';
  const S = root.FirstMateViewsSettings;
  if (!S || S.sourcesReady) return;
  S.sourcesReady = true;
  const K = root.FirstMateSettingsKit, C = K.conditions, { esc, clean, object, array, fa, row, group, toggle, seg, input, fold, button, empty, menu } = K, doc = root.document;
  const { L, term, small, leads, api, listing, keyOf, keyed, keysOf, listed, newId, insert, reorder, patch, sortable, grip, CHANNELS, KINDS, STATES, sourceIcon, kindName, stateName, tree, inside, leadFields } = S.x;
  const money = (cents) => (Number(cents || 0) / 100).toLocaleString(K.locale(), { style:'currency', currency:'USD', minimumFractionDigits:Number(cents) % 100 ? 2 : 0, maximumFractionDigits:2 });
  const amount = (cents) => cents ? (cents / 100).toLocaleString(K.locale(), { minimumFractionDigits:cents % 100 ? 2 : 0, maximumFractionDigits:2 }) : '';
  /** An amount as it is typed anywhere: 1,200.50 or 1 200,50. */
  const centsOf = (words) => { const [, whole, part = ''] = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(String(words).replace(/[^\d.,]/g, '')); return Number(whole.replace(/\D/g, '') || 0) * 100 + Number(part.padEnd(2, '0')); };
  const pick = (what, icon, words, attrs = '') => `<button type="button" class="fmst-pick" data-act="${what}" aria-haspopup="listbox" ${attrs}>${icon ? fa(icon) : ''}<span>${esc(words)}</span>${fa('fa-chevron-down')}</button>`;

  // ---- Lead sources ------------------------------------------------------------------------------------------------------------------------
  const spends = (ctx) => ctx.can('crm.source_spend');
  const monthNow = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`; };
  const monthSpan = (month) => { const [year, one] = month.split('-').map(Number); return [`${month}-01`, `${month}-${String(new Date(year, one, 0).getDate()).padStart(2, '0')}`]; };
  const monthName = (month, style = 'long') => new Date(`${month}-15T12:00`).toLocaleDateString(K.locale(), { month:style, ...(month.slice(0, 4) !== monthNow().slice(0, 4) ? { year:'numeric' } : {}) });
  /** The source's own spend entries over a month: one that is exactly the month can be typed over. */
  function spendIn(ctx, id, month){ const [from, to] = monthSpan(month), all = ctx.data.spend.filter((one) => one.source_id === id && one.period_start <= to && one.period_end >= from); return { all, own:all.find((one) => one.period_start === from && one.period_end >= `${month}-28`), cents:all.reduce((sum, one) => sum + one.amount_cents, 0) }; }
  const loadSources = (ctx) => Promise.all([ctx.read('sources', async () => { const all = await api().sourcesWithLeads(ctx.org); ctx.data.sources = all.sources; ctx.data.arrived = all.arrived; return true; }), spends(ctx) ? ctx.read('spend', async () => { ctx.data.spend = array((await api().spend(ctx.org)).spend); return true; }) : null, ctx.loadForms()]);
  /** Saves something about one source; what comes back is every source, and the rows of Who gets leads may have followed. */
  async function save(ctx, run, { again = false } = {}){
    const out = await ctx.once(run);
    if (!out) { ctx.fresh('sources'); await loadSources(ctx).catch(() => null); ctx.redraw?.(); return null; }
    if (out.sources) { const had = new Map(ctx.data.sources.map((one) => [one.id, one.leads])); ctx.data.sources = out.sources.map((one) => ({ ...one, leads:one.leads ?? had.get(one.id) ?? 0 })); }
    ctx.again('routes');
    if (again) { ctx.fresh('sources', 'spend'); await loadSources(ctx).catch(() => null); }
    ctx.redraw?.();
    return out;
  }
  /** Shown at once, saved behind it. */
  function change(ctx, id, patchOf, more = {}){ ctx.data.sources = ctx.data.sources.map((one) => one.id === id ? { ...one, ...patchOf } : one); ctx.redraw?.(); return save(ctx, () => api().saveSource(ctx.org, { id, ...patchOf, ...more })); }
  const channelMenu = (anchor, now, done) => menu(anchor, Object.entries(CHANNELS).map(([id, [icon, name]]) => ({ id, icon, label:name(), on:id === now })), (item) => done(item.id), { label:L('set_channel', 'Kind') });
  function placeMenu(ctx, anchor, id, done, { top = true, label } = {}){
    const not = [id, ...inside(ctx.data.sources, id)], now = ctx.data.sources.find((one) => one.id === id)?.parent_id || '';
    menu(anchor, [...(top ? [{ id:'', label:L('set_top', 'On its own'), icon:'fa-arrow-turn-up', on:!now }] : []), ...tree(ctx.data.sources).filter((one) => !not.includes(one.id)).map((one) => ({ id:one.id, label:one.label, icon:sourceIcon(one), depth:one.depth, on:top && one.id === now }))], (item) => done(item.id, item.label), { label });
  }
  function moreMenu(ctx, anchor, one, act){
    const children = inside(ctx.data.sources, one.id).length > 0;
    menu(anchor, [{ id:'rename', label:L('rename', 'Rename'), icon:'fa-pen' }, { id:'inside', label:L('set_add_inside', 'Add one inside'), icon:'fa-plus' }, { id:'move', label:L('set_move_into', 'Move into'), icon:'fa-arrow-turn-up' }, { id:'merge', label:L('set_merge_into', 'Merge into'), icon:'fa-code-merge' }, { id:'on', label:one.active ? L('set_turn_off', 'Turn off') : L('set_turn_on', 'Turn on'), icon:one.active ? 'fa-toggle-off' : 'fa-toggle-on' }, ...(!one.leads && !children ? [{ id:'remove', label:L('remove', 'Remove'), icon:'fa-trash' }] : [])], (item) => { setTimeout(() => act(item.id, one, anchor), 0); }, { label:one.label, search:false });
  }
  function sourceHtml(ctx, one){
    const month = ctx.data.month, spent = spends(ctx) ? spendIn(ctx, one.id, month) : null, typed = spent && (!spent.all.length || (spent.all.length === 1 && spent.own));
    const name = ctx.data.naming === one.id ? `<input class="vws-name" data-name value="${esc(one.label)}" maxlength="120" aria-label="${esc(L('name', 'Name'))}">` : `<button type="button" class="vws-title" data-do="rename">${esc(one.label)}</button>`;
    return `<div class="vws-line vws-source${one.active ? '' : ' is-off'}" data-depth="${one.depth}" style="--depth:${one.depth}" role="group" aria-label="${esc(one.label)}">${grip(one.label)}<span class="vws-icon">${fa(sourceIcon(one))}</span><div class="vws-say">${name}${one.active ? '' : K.chip(L('off', 'Off'))}</div>
      <div class="vws-end">${spent ? typed ? `<label class="fmst-input vws-spend"><i>$</i><input inputmode="decimal" data-spend value="${esc(amount(spent.cents))}" placeholder="0" aria-label="${esc(L('set_spent_on', '{name} in {month}', { name:one.label, month:monthName(month) }))}" autocomplete="off"></label>` : `<button type="button" class="fmst-value vws-spend is-sum" data-do="detail">${esc(money(spent.cents))}</button>` : ''}<span class="vws-count" title="${esc(leads().replace(/^./, (ch) => ch.toUpperCase()))}">${Number(one.leads || 0).toLocaleString()}</span><button type="button" class="fmst-x" data-do="more" aria-haspopup="listbox" aria-label="${esc(L('set_more_about', 'More about {name}', { name:one.label }))}">${fa('fa-ellipsis')}</button><button type="button" class="fmst-x" data-do="detail" aria-label="${esc(L('set_open_name', 'Open {name}', { name:one.label }))}">${fa('fa-chevron-right')}</button></div></div>`;
  }
  const newHtml = (ctx) => `<div class="vws-line vws-source is-making" data-depth="${ctx.data.making.depth}" style="--depth:${ctx.data.making.depth}"><span class="vws-grip-space"></span><span class="vws-icon">${fa('fa-plus')}</span><div class="vws-say"><input class="vws-name" data-new maxlength="120" placeholder="${esc(L('name', 'Name'))}" aria-label="${esc(L('name', 'Name'))}"></div></div>`;
  function sourcesPage(ctx){
    ctx.data.month ||= monthNow();
    const arrived = array(ctx.data.arrived).filter((one) => !ctx.data.sources.some((source) => array(object(source.rules).rules).some((rule) => rule.field === 'lead_source.kind' && [].concat(rule.value).includes(one.kind))));
    return {
      tools:button(L('add_source', 'Add a source'), 'data-act="source-new"', { icon:'fa-plus' }),
      html:`<section class="fmst-group vws-tree"><header class="vws-head">${spends(ctx) ? `<button type="button" class="fmst-btn quiet" data-act="month" aria-haspopup="listbox"><span>${esc(L('set_spent_in', 'Spent in {month}', { month:monthName(ctx.data.month) }))}</span>${fa('fa-chevron-down')}</button>` : ''}<span class="vws-head-count">${esc(term('crm.leads', 'Leads'))}</span></header><div class="fmst-card vws-lines" data-lines></div></section>
        ${arrived.length ? `<section class="fmst-group"><header><h3>${esc(L('set_also_arrived', 'Also arriving'))}</h3></header><div class="fmst-inline wrap">${arrived.map((one) => `<button type="button" class="fmst-btn" data-act="arrived" data-kind="${esc(one.kind)}" title="${esc(L('set_add_as_source', 'Add as a source'))}">${fa(KINDS[one.kind]?.[0] || 'fa-inbox')}${esc(kindName(one.kind))}<em class="vws-n">${one.leads}</em>${fa('fa-plus')}</button>`).join('')}</div></section>` : ''}`,
      ready(view){
        const host = view.querySelector('[data-lines]');
        ctx.data.naming = ''; ctx.data.making = null;
        ctx.redraw = () => {
          if (!host.isConnected) return;
          const items = tree(ctx.data.sources).map((one) => ({ key:one.id, html:sourceHtml(ctx, one) })), making = ctx.data.making;
          if (making) { let at = items.findIndex((one) => one.key === making.parent); if (at < 0) at = items.length; else at += 1 + inside(ctx.data.sources, making.parent).length; items.splice(at, 0, { key:'+', html:newHtml(ctx) }); }
          patch(host, items.length ? items : [{ key:'none', html:empty('fa-sitemap', L('set_no_sources', 'No sources yet')) }]);
        };
        const startNew = (parent = '') => { const under = tree(ctx.data.sources).find((one) => one.id === parent); ctx.data.making = { parent, depth:under ? under.depth + 1 : 0 }; ctx.redraw(); const field = host.querySelector('[data-new]'); field.focus(); field.scrollIntoView({ block:'nearest' }); };
        ctx.startNew = startNew;
        const act = (what, one, anchor) => {
          const here = () => host.querySelector(`[data-key="${CSS.escape(one.id)}"] [data-do="more"]`) || anchor;
          if (what === 'rename') { ctx.data.naming = one.id; ctx.redraw(); const field = host.querySelector('[data-name]'); field?.focus(); field?.select(); }
          if (what === 'inside') startNew(one.id);
          if (what === 'move') placeMenu(ctx, here(), one.id, (parent_id) => void change(ctx, one.id, { parent_id }), { label:L('set_move_into', 'Move into') });
          if (what === 'merge') placeMenu(ctx, here(), one.id, (into) => void save(ctx, () => api().mergeSource(ctx.org, one.id, into), { again:true }), { top:false, label:L('set_merge_into', 'Merge into') });
          if (what === 'on') void change(ctx, one.id, { active:!one.active });
          if (what === 'remove') { ctx.data.sources = ctx.data.sources.filter((other) => other.id !== one.id); ctx.redraw(); void save(ctx, () => api().removeSource(ctx.org, one.id)); }
        };
        ctx.redraw();
        sortable(host, { nest:4, move(key, before, depth, parent){
          const one = ctx.data.sources.find((other) => other.id === key), parent_id = parent === null ? one.parent_id : parent, all = tree(ctx.data.sources).filter((other) => other.id !== key);
          // The next one inside the same source is what it goes before; past the last of them it is last.
          let next = null; for (let at = all.findIndex((other) => other.id === before); at >= 0 && at < all.length; at++) { if (all[at].depth < depth) break; if (all[at].depth === depth) { next = all[at].id; break; } }
          const order = all.filter((other) => (other.parent_id || '') === (parent_id || '')).map((other) => other.id), at = next ? order.indexOf(next) : order.length;
          order.splice(at < 0 ? order.length : at, 0, key);
          ctx.data.sources = ctx.data.sources.map((other) => ({ ...other, ...(other.id === key ? { parent_id } : {}), position:order.includes(other.id) ? order.indexOf(other.id) : other.position }));
          ctx.redraw();
          void save(ctx, () => api().saveSource(ctx.org, { id:key, parent_id:parent_id || '', before:next }));
        } });
        host.addEventListener('click', (event) => {
          const hit = event.target.closest('[data-do]'), key = hit?.closest('[data-key]').dataset.key, one = ctx.data.sources.find((other) => other.id === key);
          if (!one) return;
          if (hit.dataset.do === 'more') moreMenu(ctx, hit, one, act); else if (hit.dataset.do === 'detail' || (hit.classList.contains('vws-title') && hit.closest('.fmst').dataset.size === 'small')) ctx.go('sources', key); else act(hit.dataset.do, one, hit);
        });
        const done = (field, keep) => {
          const words = clean(field.value);
          if (field.dataset.new !== undefined) { const making = ctx.data.making; if (!making) return; ctx.data.making = null; if (keep && words) void save(ctx, () => api().saveSource(ctx.org, { label:words, ...(making.parent ? { parent_id:making.parent } : {}) })); else ctx.redraw(); return; }
          const id = ctx.data.naming, one = ctx.data.sources.find((other) => other.id === id);
          if (!id) return;
          ctx.data.naming = '';
          if (keep && words && words !== one.label) void change(ctx, id, { label:words }); else ctx.redraw();
        };
        host.addEventListener('keydown', (event) => { const field = event.target; if (field.dataset.name === undefined && field.dataset.new === undefined) { if (field.dataset.spend !== undefined && event.key === 'Enter') field.blur(); return; } if (event.key === 'Enter') { event.preventDefault(); done(field, true); } if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); done(field, false); } });
        host.addEventListener('focusout', (event) => { if (event.target.dataset.name !== undefined || event.target.dataset.new !== undefined) done(event.target, true); });
        host.addEventListener('focusin', (event) => { if (event.target.dataset.spend !== undefined) event.target.select(); });
        host.addEventListener('change', (event) => { if (event.target.dataset.spend === undefined) return; event.stopPropagation(); void typeSpend(ctx, event.target.closest('[data-key]').dataset.key, ctx.data.month, centsOf(event.target.value)); });
      }
    };
  }
  /** What was spent on a source in a month, typed over what was there. */
  async function typeSpend(ctx, source_id, month, amount_cents){
    const had = spendIn(ctx, source_id, month).own, [period_start, period_end] = monthSpan(month);
    if (!had && !amount_cents) return ctx.redraw?.();
    return putSpend(ctx, amount_cents ? { id:had?.id, source_id, period_start:had?.period_start || period_start, period_end:had?.period_end || period_end, amount_cents, note:had?.note || '' } : { id:had.id, gone:true });
  }
  async function putSpend(ctx, one){
    const { id, gone, ...value } = one;
    const out = await ctx.once(() => gone ? api().deleteSpend(ctx.org, id) : api().saveSpend(ctx.org, id || 'new', value));
    if (out) { const saved = object(out.spend); ctx.data.spend = [...ctx.data.spend.filter((had) => had.id !== (id || saved.id)), ...(gone ? [] : [saved])].sort((a, b) => a.period_start < b.period_start ? 1 : -1); }
    ctx.redraw?.();
    return out;
  }
  const period = (one) => { const month = one.period_start.slice(0, 7), [from, to] = monthSpan(month), day = (value) => new Date(`${value}T12:00`).toLocaleDateString(K.locale(), { month:'short', day:'numeric', ...(value.slice(0, 4) !== monthNow().slice(0, 4) ? { year:'numeric' } : {}) }); return one.period_start === from && (one.period_end === to || one.period_end === `${month}-28`) ? monthName(month) : `${day(one.period_start)} – ${day(one.period_end)}`; };
  function sourcePage(ctx, id){
    const find = () => ctx.data.sources.find((one) => one.id === id), one = find();
    if (!one) { setTimeout(() => ctx.go('sources', ''), 0); return ''; }
    const parent = () => ctx.data.sources.find((other) => other.id === find()?.parent_id);
    const spendHtml = () => `${ctx.data.spend.filter((entry) => entry.source_id === id).map((entry) => `<div class="fmst-row" data-entry="${esc(entry.id)}"><span class="fmst-row-text"><b>${esc(period(entry))}</b></span><label class="fmst-input vws-spend"><i>$</i><input inputmode="decimal" data-entry-amount value="${esc(amount(entry.amount_cents))}" aria-label="${esc(period(entry))}" autocomplete="off"></label><button type="button" class="fmst-x" data-act="spend-off" data-id="${esc(entry.id)}" aria-label="${esc(L('remove', 'Remove'))}">${fa('fa-xmark')}</button></div>`).join('')}<div class="fmst-row vws-add-spend">${pick('spend-month', 'fa-calendar', ctx.data.other ? L('set_other_dates', 'Other dates') : monthName(ctx.data.spendMonth ||= ctx.data.month || monthNow()))}${ctx.data.other ? `<input type="date" class="vws-date" data-from value="${esc(ctx.data.other[0])}" aria-label="${esc(L('from', 'From'))}"><input type="date" class="vws-date" data-to value="${esc(ctx.data.other[1])}" aria-label="${esc(L('to', 'To'))}">` : ''}<label class="fmst-input vws-spend"><i>$</i><input inputmode="decimal" data-add-amount placeholder="0" aria-label="${esc(L('amount', 'Amount'))}" autocomplete="off"></label>${button(L('add', 'Add'), 'data-act="spend-add"')}</div>`;
    const top = () => `<label class="fmst-row"><span class="fmst-row-text"><b>${esc(L('name', 'Name'))}</b></span><span class="fmst-input" style="width:min(320px,100%)"><input type="text" data-label value="${esc(find()?.label || '')}" maxlength="120" aria-label="${esc(L('name', 'Name'))}"></span></label>${row({ label:L('set_channel', 'Kind'), control:pick('channel', CHANNELS[find()?.channel]?.[0], (CHANNELS[find()?.channel] || CHANNELS.other)[1]()) })}${row({ label:L('set_inside_of', 'Inside'), control:pick('parent', parent() ? sourceIcon(parent()) : '', parent()?.label || L('set_top', 'On its own')) })}<label class="fmst-row"><span class="fmst-row-text"><b>${esc(L('set_on', 'On'))}</b></span><span class="fmst-switch"><input type="checkbox" role="switch" data-active ${find()?.active ? 'checked' : ''}><span></span></span></label>`;
    return {
      title:one.label,
      html:`${group('', `<div data-top>${top()}</div>`)}${group(L('set_lead_is_from', 'A {lead} is from here when', { lead:small(term('crm.lead', 'Lead')) }), '<div class="fmst-block"><div data-conditions></div></div>')}${spends(ctx) ? group(L('spend', 'Spend'), `<div data-spend-list>${spendHtml()}</div>`) : ''}<div class="fmst-foot">${button(L('set_merge_into', 'Merge into'), 'data-act="merge" aria-haspopup="listbox"', { icon:'fa-code-merge' })}${!one.leads && !inside(ctx.data.sources, id).length ? button(L('remove', 'Remove'), 'data-act="remove"', { icon:'fa-trash', tone:'danger' }) : ''}</div>`,
      ready(view){
        ctx.data.source = id;
        C.edit(view.querySelector('[data-conditions]'), { fields:leadFields(ctx, { source:false, place:false }), value:one.rules, onChange:(rules) => void change(ctx, id, { rules }) });
        ctx.redraw = () => { if (!view.isConnected || !find()) return; const host = view.querySelector('[data-top]'); if (!host.contains(doc.activeElement) || !doc.activeElement.matches('input[type=text]')) host.innerHTML = top(); const list = view.querySelector('[data-spend-list]'); if (list) list.innerHTML = spendHtml(); };
        view.addEventListener('change', (event) => {
          const field = event.target, data = field.dataset;
          if (data.label !== undefined) { if (clean(field.value)) void change(ctx, id, { label:clean(field.value) }); else field.value = find().label; }
          if (data.active !== undefined) void change(ctx, id, { active:field.checked });
          if (data.from !== undefined) ctx.data.other[0] = field.value;
          if (data.to !== undefined) ctx.data.other[1] = field.value;
          if (data.entryAmount !== undefined) { const { created_at, updated_at, ...entry } = ctx.data.spend.find((had) => had.id === field.closest('[data-entry]').dataset.entry); void putSpend(ctx, { ...entry, amount_cents:centsOf(field.value) }); }
        });
        view.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.dataset.addAmount !== undefined) view.querySelector('[data-act="spend-add"]').click(); });
      }
    };
  }
  S.define({
    id:'sources', icon:'fa-sitemap', title:() => L('set_sources', 'Lead sources'), find:'marketing channel campaign utm google facebook referral where leads come from ad spend cost', allowed:(ctx) => ctx.manage() && ctx.can('crm.sources'),
    load:loadSources,
    draw:(ctx, sub) => sub ? sourcePage(ctx, sub) : sourcesPage(ctx),
    act(ctx, name, hit, view){
      const id = ctx.data.source;
      if (name === 'source-new') return ctx.startNew?.();
      if (name === 'month' || name === 'spend-month') {
        const list = Array.from({ length:18 }, (_one, back) => { const now = new Date(); const at = new Date(now.getFullYear(), now.getMonth() - back, 1); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`; }), key = name === 'month' ? 'month' : 'spendMonth';
        return menu(hit, [...list.map((one) => ({ id:one, label:monthName(one), on:one === ctx.data[key] && !(name !== 'month' && ctx.data.other) })), ...(name === 'month' ? [] : [{ id:'', label:L('set_other_dates', 'Other dates'), icon:'fa-calendar', on:!!ctx.data.other }])], (item) => { if (name === 'month') { ctx.data.month = item.id; hit.querySelector('span').textContent = L('set_spent_in', 'Spent in {month}', { month:monthName(item.id) }); } else { ctx.data.other = item.id ? null : monthSpan(ctx.data.spendMonth); if (item.id) ctx.data.spendMonth = item.id; } ctx.redraw?.(); }, { search:false, label:L('month', 'Month') });
      }
      if (name === 'arrived') { const kind = hit.dataset.kind, channel = { web_form:'web', missed_call:'phone', phone_call:'phone', live_chat:'web', email_lead:'email', canvassing:'canvass', referral:'referral' }[kind] || 'other'; hit.disabled = true; return void save(ctx, () => api().saveSource(ctx.org, { label:kindName(kind), channel, rules:{ match:'all', rules:[{ field:'lead_source.kind', operator:'in', value:[kind] }] } })).then((out) => { if (out) hit.remove(); else hit.disabled = false; }); }
      if (name === 'channel') return channelMenu(hit, ctx.data.sources.find((one) => one.id === id).channel, (channel) => void change(ctx, id, { channel }));
      if (name === 'parent') return placeMenu(ctx, hit, id, (parent_id) => void change(ctx, id, { parent_id }), { label:L('set_inside_of', 'Inside') });
      if (name === 'merge') return placeMenu(ctx, hit, id, (into) => void save(ctx, () => api().mergeSource(ctx.org, id, into), { again:true }).then((out) => { if (out) ctx.go('sources', into); }), { top:false, label:L('set_merge_into', 'Merge into') });
      if (name === 'remove') return ctx.confirm(hit, L('set_remove_source', 'Remove this source'), () => save(ctx, () => api().removeSource(ctx.org, id)).then((out) => { if (out) ctx.go('sources', ''); }));
      if (name === 'spend-off') return void putSpend(ctx, { id:hit.dataset.id, gone:true });
      if (name === 'spend-add') { const field = view.querySelector('[data-add-amount]'), cents = centsOf(field.value), [period_start, period_end] = ctx.data.other || monthSpan(ctx.data.spendMonth); if (!cents) { field.focus(); return undefined; } return void putSpend(ctx, { source_id:id, period_start, period_end, amount_cents:cents }); }
      return undefined;
    }
  });

  // ---- Forms -------------------------------------------------------------------------------------------------------------------------------------
  S.define({
    id:'forms', icon:'fa-clipboard-list', title:() => L('settings_forms', 'Forms'), search:() => L('set_forms_find', 'Website forms'), find:'website form booking estimate embed lead capture', allowed:(ctx) => ctx.manage() && ctx.can('platform.website_embed_import'), wide:true,
    load:(ctx) => ctx.loadRoutes(),
    async mount(view, ctx, page){
      if (!root.FirstMateFormsSettings?.mount) await root.FirstMateEmbeddableApps?.need?.('FirstMateFormsSettings').catch?.(() => null);
      if (!root.FirstMateFormsSettings?.mount) { view.innerHTML = empty('fa-triangle-exclamation', L('forms_not_loaded', 'Forms could not be loaded.')); return null; }
      const routes = await api().formRoutes(ctx.org, ctx.branch, ctx.data.forms.map((one) => one.id)).then((all) => object(all.forms)).catch(() => ({})), pipelines = array(ctx.data.options?.pipelines);
      const css = root.getComputedStyle(doc.documentElement), primary = clean(css.getPropertyValue('--primary-readable')) || clean(css.getPropertyValue('--primary')), host = doc.createElement('div');
      host.className = 'vws-forms'; host.dataset.ownLook = '';
      // A form's editor covers the whole window, its title and pages too.
      ctx.host.dataset.fmsSpace = '';
      view.append(host);
      ctx.redraw = null;
      const handle = root.FirstMateFormsSettings.mount(host, {
        orgId:ctx.org, branchId:ctx.branch, branding:{ primary:/^#[0-9a-f]{6}$/i.test(primary) ? primary : '' }, initialFormId:page,
        /** What becomes of a lead from it: its pipeline, whose it is and who is told. */
        becomes(form){
          const to = routes[form.id] || object(object(ctx.data.routes).everyone), told = array(object(object(form.definition).settings).notify_role_ids);
          return [{ icon:to.template_id ? 'fa-diagram-next' : 'fa-inbox', label:pipelines.find((one) => one.id === to.template_id)?.name || term('crm.new_leads', 'New leads') }, ...(array(to.user_ids).length ? [{ icon:'fa-user', label:listing(to.user_ids.map(ctx.personName)) }] : []), ...(told.length ? [{ icon:'fa-bell', label:listing(told.map(ctx.roleName)) }] : [])];
        },
        showToast:(title, body, ok = true) => root.Portal?.toast?.(title, body, ok) ?? root.PlatformUI?.toast?.([title, body].filter(Boolean).join(' '), ok !== false),
        confirm:(message, options) => root.PlatformUI?.confirm ? root.PlatformUI.confirm(message, options) : Promise.resolve(root.confirm(message)),
        openProject:root.FirstMateProjectWindows?.open ? (projectId) => root.FirstMateProjectWindows.open(projectId) : null,
        onNavigate:(id) => ctx.options.onView?.('forms', id)
      });
      return { destroy(){ delete ctx.host.dataset.fmsSpace; handle?.destroy?.(); ctx.fresh('forms'); } };
    }
  });

  // ---- Cancellations -------------------------------------------------------------------------------------------------------------------------------
  const COUNTS = () => [['business', L('count_business', 'days without Sundays')], ['weekdays', L('count_weekdays', 'weekdays')], ['calendar', L('count_calendar', 'days')]];
  const windowFields = (ctx) => [{ key:'address.state', label:L('state', 'State'), icon:'fa-map', type:'select', options:STATES }, { key:'contact.age', label:L('customer_age', 'Customer’s age'), icon:'fa-cake-candles', type:'number' }, ...leadFields(ctx, { source:false }).filter((one) => one.key === 'lead_source.kind')];
  const shown = (value) => ({ enabled:value.enabled, revision:value.revision, ...keyed(value.rules) });
  const windowsDoc = (ctx) => ctx.doc('windows', () => ({
    value:shown(ctx.data.windows),
    write:async (value) => shown((await api().saveRescission(ctx.org, { enabled:value.enabled, revision:value.revision, rules:listed(value).map(({ gone, ...one }) => one) })).rescission),
    read:async () => { const now = (await api().rescission(ctx.org)).rescission; ctx.behind(); return shown(now); }
  }));
  const placeWords = (ctx, one) => {
    const { match, rules } = C.normal(one.conditions), [first] = rules, list = [].concat(first?.value ?? []);
    if (!rules.length) return ['fa-earth-americas', L('set_everywhere', 'Everywhere')];
    if (rules.length === 1 && first.field === 'address.state' && ['in', 'equals'].includes(first.operator)) return ['fa-map', listing(list.map(stateName))];
    if (rules.length === 1 && first.field === 'contact.age' && first.operator === 'greater_or_equal') return ['fa-cake-candles', L('set_age_or_older', '{n} or older', { n:first.value })];
    return ['fa-filter', C.say({ match, rules }, windowFields(ctx))];
  };
  const lineHtml = (ctx, which, key) => { const one = which.get(`by.${key}`), [icon, words] = placeWords(ctx, one); return `<div class="vws-line" role="group" aria-label="${esc(words)}">${grip(words)}<div class="vws-say"><button type="button" class="vws-chip" data-do="where" title="${esc(one.label)}">${fa(icon)}<span>${esc(words)}</span></button><span class="vws-to"><span class="vws-arrow">${fa('fa-arrow-right')}</span>${input(`by.${key}.days`, { type:'number', label:L('days', 'Days'), width:'48px', attrs:'min="0" max="60" step="1"' })}<button type="button" class="vws-chip is-word" data-do="count" aria-haspopup="listbox"><span>${esc(COUNTS().find(([id]) => id === one.count)[1])}</span></button></span><button type="button" class="vws-chip is-word" data-do="holidays" aria-pressed="${one.holidays !== 'none'}"><span>${esc(one.holidays === 'none' ? L('set_holidays_count', 'holidays count') : L('set_holidays_skip', 'holidays don’t count'))}</span></button></div><div class="vws-end"><button type="button" class="fmst-x" data-do="where" aria-label="${esc(L('set_more_about', 'More about {name}', { name:words }))}">${fa('fa-chevron-right')}</button></div></div>`; };
  const nextCount = (anchor, now, done) => menu(anchor, COUNTS().map(([id, label]) => ({ id, label, on:id === now })), (item) => done(item.id), { label:L('set_how_counted', 'How days are counted') });
  function windowsPage(ctx, which){
    return {
      tools:button(L('add', 'Add'), 'data-act="window-new" aria-haspopup="listbox"', { icon:'fa-plus' }),
      html:`<div data-doc="windows">${group('', toggle('enabled', L('set_may_cancel', 'Customers may cancel a sale'), { icon:'fa-rotate-left' }))}${fold('enabled', '<section class="fmst-group"><div class="fmst-card vws-lines" data-lines></div></section>')}</div>`,
      ready(view){
        const host = view.querySelector('[data-lines]');
        ctx.redraw = () => { if (!host.isConnected) return; const keys = keysOf(which.get()); patch(host, keys.length ? keys.map((key) => ({ key, html:lineHtml(ctx, which, key) })) : [{ key:'none', html:empty('fa-rotate-left', L('set_no_windows', 'Nowhere yet')) }]); ctx.fill(host); };
        ctx.redraw();
        sortable(host, { move(key, before){ reorder(which, '', key, before); ctx.redraw(); } });
        host.addEventListener('click', (event) => {
          const hit = event.target.closest('[data-do]'), key = hit?.closest('[data-key]').dataset.key;
          if (!hit) return;
          if (hit.dataset.do === 'where') ctx.go('cancellations', key);
          if (hit.dataset.do === 'count') nextCount(hit, which.get(`by.${key}.count`), (count) => { which.set(`by.${key}.count`, count); ctx.redraw(); });
          if (hit.dataset.do === 'holidays') { which.set(`by.${key}.holidays`, which.get(`by.${key}.holidays`) === 'none' ? 'us_federal' : 'none'); ctx.redraw(); }
        });
      }
    };
  }
  function windowPage(ctx, which, key){
    const one = which.get(`by.${key}`), path = `by.${key}`;
    if (!one?.id || one.gone) { setTimeout(() => ctx.go('cancellations', ''), 0); return ''; }
    return {
      title:placeWords(ctx, one)[1],
      html:`<div data-doc="windows">${group(L('set_where', 'Where'), '<div class="fmst-block"><div data-conditions></div></div>')}${group(L('set_how_long', 'How long'), `${row({ label:L('days', 'Days'), control:input(`${path}.days`, { type:'number', label:L('days', 'Days'), width:'76px', attrs:'min="0" max="60" step="1"' }) })}<div class="fmst-block">${seg(`${path}.count`, COUNTS().map(([id, name]) => [id, name.replace(/^./, (ch) => ch.toUpperCase())]), L('set_how_counted', 'How days are counted'))}</div>${row({ label:L('set_us_holidays', 'US holidays'), control:seg(`${path}.holidays`, [['us_federal', L('set_dont_count', 'Don’t count')], ['none', L('set_do_count', 'Count')]], L('set_us_holidays', 'US holidays')) })}`)}
        ${group('', `${row({ label:L('name', 'Name'), control:input(`${path}.label`, { label:L('name', 'Name'), width:'min(320px,100%)', attrs:'maxlength="120" data-needed' }) })}${row({ label:L('note', 'Note'), control:input(`${path}.note`, { label:L('note', 'Note'), width:'min(320px,100%)', attrs:'maxlength="500"' }) })}`)}<div class="fmst-foot">${button(L('remove', 'Remove'), 'data-act="window-off"', { icon:'fa-trash', tone:'danger' })}</div></div>`,
      ready(view){ ctx.redraw = null; ctx.data.window = key; C.edit(view.querySelector('[data-conditions]'), { fields:windowFields(ctx), value:one.conditions, onChange(value){ which.set(`${path}.conditions`, value.rules.length ? value : {}); ctx.host.querySelector('[data-title]').textContent = placeWords(ctx, which.get(path))[1]; } }); }
    };
  }
  S.define({
    id:'cancellations', icon:'fa-rotate-left', title:() => L('set_cancellations', 'Cancellations'), find:'rescission cooling off right to cancel three day window state law', allowed:(ctx) => ctx.manage() && ctx.can('crm.rescission'),
    load:(ctx) => ctx.read('windows', async () => { ctx.data.windows = (await api().rescission(ctx.org)).rescission; return true; }),
    draw(ctx, sub){ const which = windowsDoc(ctx); which.changed = null; return sub ? windowPage(ctx, which, sub) : windowsPage(ctx, which); },
    act(ctx, name, hit){
      const which = windowsDoc(ctx);
      if (name === 'window-off') return ctx.confirm(hit, L('set_remove_window', 'Remove this'), () => { which.set(`by.${ctx.data.window}.gone`, true); ctx.go('cancellations', ''); });
      if (name !== 'window-new') return undefined;
      const taken = keysOf(which.get()).flatMap((key) => C.normal(which.get(`by.${key}.conditions`)).rules).filter((rule) => rule.field === 'address.state').flatMap((rule) => rule.value), everywhere = keysOf(which.get()).some((key) => !C.normal(which.get(`by.${key}.conditions`)).rules.length);
      return menu(hit, [...(everywhere ? [] : [{ id:'*', label:L('set_everywhere', 'Everywhere'), icon:'fa-earth-americas' }]), { id:'65', label:L('set_age_or_older', '{n} or older', { n:65 }), icon:'fa-cake-candles' }, ...STATES.filter((one) => !taken.includes(one.value)).map((one) => ({ id:one.value, label:one.label, icon:'fa-map' }))], (item) => {
        const id = newId('window'), all = item.id === '*', keys = keysOf(which.get());
        // The first that fits wins, so what is everywhere stays last.
        const last = keys.findIndex((key) => !C.normal(which.get(`by.${key}.conditions`)).rules.length);
        const rules = all ? null : item.id === '65' ? [{ field:'contact.age', operator:'greater_or_equal', value:65 }] : [{ field:'address.state', operator:'in', value:[item.id] }];
        insert(which, '', keyOf(id), { id, label:item.label, days:3, count:'business', holidays:'us_federal', conditions:rules ? { match:'all', rules } : {}, note:'' }, !all && last >= 0 ? last : undefined);
        if (!which.get('enabled')) { which.set('enabled', true); ctx.fill(ctx.host); }
        ctx.redraw?.();
      }, { search:true, label:L('set_where', 'Where') });
    }
  });
})(window);

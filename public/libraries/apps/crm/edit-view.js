/* public/libraries/apps/crm/edit-view.js
 * Edit view (GP-774, docs/architecture/crm.md "Edit view"): everything one view is, in one panel beside it. What it
 * shows, which rows, its one-tap filters, how it looks, who sees it, and what can be done with it. The view behind the
 * panel follows every change at once, and nothing is kept until Save.
 *
 *   FirstMateCrmEditView.open(stage, app, { section })   the side panel (libraries/side-panel)
 *   FirstMateCrmEditView.of(stage)                        the open one, or null: refresh(), show(section), close()
 *
 * `app` is what crm/app.js gives it (its `editing()`): the draft and one way to change it, `change`. This file reads and
 * writes nothing on the server and knows no kind of view by name.
 */
(function(root){
  'use strict';
  if (root.FirstMateCrmEditView) return;
  const doc = root.document;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const isGroup = (rule) => Array.isArray(rule?.rules);
  const NO_VALUE = ['is_present', 'is_missing'];
  const ICONS = ['fa-list', 'fa-filter', 'fa-bullseye', 'fa-users', 'fa-user-check', 'fa-clock-rotate-left', 'fa-helmet-safety', 'fa-handshake', 'fa-phone-volume', 'fa-calendar-check', 'fa-bullhorn', 'fa-star', 'fa-fire', 'fa-flag', 'fa-house', 'fa-dollar-sign', 'fa-file-signature', 'fa-file-invoice-dollar', 'fa-images', 'fa-map-location-dot', 'fa-list-check', 'fa-chart-line', 'fa-trophy', 'fa-truck'];
  const panels = new WeakMap();

  /** The rules of a filter at a path: '' the whole filter, '2' its third rule, '2.0' the first rule of that group. */
  function nodeAt(filter, path){
    const parts = text(path) === '' ? [] : String(path).split('.').map(Number);
    let node = filter, parent = null, index = -1;
    for (const part of parts) { parent = node; index = part; node = arr(node?.rules)[part]; }
    return { node, parent, index };
  }

  function open(stage, app, options = {}){
    const shown = panels.get(stage);
    if (shown) { shown.show(options.section); return shown; }
    const { L, term } = app;
    const Kit = () => root.FirstMateSettingsKit;
    void Kit()?.styled?.();
    const label = (field) => field ? term(field.term, field.label) : '';
    const i = (name, attrs = '') => `<i class="fas ${esc(name)}" aria-hidden="true" ${attrs}></i>`;
    const icon = (name, action, title, attrs = '') => `<button type="button" class="crm-ev-icon" data-ev="${action}" aria-label="${esc(title)}" title="${esc(title)}" ${attrs}>${i(name)}</button>`;
    // What is open in the panel: one row, and in it the rule or the one-tap filter being changed.
    const ui = { open:'', rule:'', segment:'', icons:'' };
    // What was open stays drawn while it folds away.
    const leaving = {};
    function unfold(name, value){
      const was = ui[name], next = was === value ? '' : value;
      ui[name] = next;
      if (was) { leaving[name] = was; clearTimeout(leaving[`${name}Timer`]); leaving[`${name}Timer`] = setTimeout(() => { leaving[name] = ''; draw(); }, 260); }
      draw();
    }
    const drawn = (name, value) => !!value && (ui[name] === value || leaving[name] === value);
    let panel = null;

    // ---- What it is made of ---------------------------------------------------------------------------------------
    // One line per thing: its name and what it is now. A line that opens a menu is a `pick`; one that holds several
    // things (conditions, quick filters, columns) is a `fold`, and one of those is open at a time.
    const fold = (id, title, value, inner) => {
      const on = ui.open === id;
      return `<section class="crm-ev-sec${on ? ' is-open' : ''}" data-ev-section="${id}"><button type="button" class="crm-ev-pick" data-ev="open" data-id="${id}" aria-expanded="${on}"><span class="crm-ev-k">${esc(title)}</span><span class="crm-ev-v">${esc(value)}</span>${i('fa-chevron-down')}</button><div class="crm-ev-fold${on ? ' is-open' : ''}"><div>${drawn('open', id) ? `<div class="crm-ev-in">${inner()}</div>` : ''}</div></div></section>`;
    };
    const line = (id, inner) => inner ? `<section class="crm-ev-sec" data-ev-section="${id}">${inner}</section>` : '';
    /** A control that opens a menu: what is chosen now, on one line. */
    const pick = (action, name, value, { icon:mark = '', attrs = '', plain = false } = {}) => `<button type="button" class="crm-ev-pick" data-ev="${action}" aria-haspopup="listbox" aria-label="${esc(`${name}: ${value}`)}" ${attrs}>${plain ? '' : `<span class="crm-ev-k">${esc(name)}</span>`}${mark ? i(mark, 'data-mark') : ''}<span class="crm-ev-v">${esc(value)}</span>${i('fa-chevron-down')}</button>`;
    const addButton = (action, title, attrs = '') => `<button type="button" class="crm-ev-add" data-ev="${action}" ${attrs}>${i('fa-plus')}<span>${esc(title)}</span></button>`;

    function valueHtml(rule, path, scope){
      const field = app.field(rule.field), type = field?.type || 'text';
      if (NO_VALUE.includes(rule.operator)) return '';
      const at = `data-path="${esc(path)}" data-scope="${esc(scope)}"`;
      if (type === 'bool') return `<span class="fmst-seg" role="radiogroup" aria-label="${esc(label(field))}">${[['true', L('yes', 'Yes')], ['false', L('no', 'No')]].map(([value, name]) => `<button type="button" role="radio" data-ev="bool" data-value="${value}" ${at} aria-checked="${String(rule.value) === value}">${esc(name)}</button>`).join('')}</span>`;
      if (type === 'date') {
        const relative = app.dates().find(([value]) => value === rule.value);
        return `${pick('date', label(field), relative ? relative[1] : L('a_date', 'A date…'), { plain:true, attrs:at })}${relative ? '' : `<input type="date" class="crm-ev-input" data-ev-value ${at} value="${esc(text(rule.value).slice(0, 10))}" aria-label="${esc(label(field))}">`}`;
      }
      if (['select', 'user', 'multi'].includes(type) && arr(field?.options).length) {
        const values = (Array.isArray(rule.value) ? rule.value : [rule.value]).map(String).filter(Boolean);
        return pick('values', label(field), values.length ? values.map((value) => app.say(field, value)).join(', ') : L('choose', 'Choose…'), { plain:true, attrs:at });
      }
      const money = type === 'money', number = money || type === 'number';
      const value = Array.isArray(rule.value) ? rule.value.join(', ') : money && rule.value !== '' && rule.value != null ? Number(rule.value) / 100 : rule.value;
      return `<label class="crm-ev-input-row">${money ? '<i>$</i>' : ''}<input type="${number ? 'number' : 'text'}" class="crm-ev-input" data-ev-value ${at} ${money ? 'data-money' : ''} value="${esc(value ?? '')}" placeholder="${esc(L('value', 'Value'))}" aria-label="${esc(label(field))}"></label>`;
    }
    function ruleHtml(rule, path, scope){
      if (isGroup(rule)) {
        return `<div class="crm-ev-group" data-key="${esc(`${scope}:${path}`)}">${rulesHtml(rule, path, scope)}${icon('fa-xmark', 'drop', L('remove_group', 'Remove group'), `data-path="${esc(path)}" data-scope="${esc(scope)}"`)}</div>`;
      }
      const field = app.field(rule.field), key = `${scope}:${path}`, on = ui.rule === key;
      const at = `data-path="${esc(path)}" data-scope="${esc(scope)}"`;
      return `<div class="crm-ev-rule${on ? ' is-open' : ''}" data-key="${esc(key)}">
        <div class="crm-ev-rule-line"><button type="button" class="crm-ev-say" data-ev="rule" ${at} aria-expanded="${on}">${app.summary(rule)}</button>${icon('fa-xmark', 'drop', L('remove', 'Remove'), at)}</div>
        <div class="crm-ev-fold${on ? ' is-open' : ''}"><div>${drawn('rule', key) ? `<div class="crm-ev-rule-edit">
          ${pick('field', L('field', 'Field'), label(field) || rule.field, { plain:true, attrs:at })}
          ${pick('operator', L('operator', 'Condition'), app.operators(field).find(([id]) => id === rule.operator)?.[1] || ({ equals:'is', not_equals:'is not' }[rule.operator] || rule.operator), { plain:true, attrs:at })}
          ${valueHtml(rule, path, scope)}</div>` : ''}</div></div>
      </div>`;
    }
    /** One filter's rules, with All or Any once there are two of them. */
    function rulesHtml(filter, prefix, scope){
      const rules = arr(filter?.rules), at = `data-path="${esc(prefix)}" data-scope="${esc(scope)}"`;
      const match = rules.length > 1 ? `<span class="fmst-seg crm-ev-match" role="radiogroup" aria-label="${esc(L('match', 'Match'))}">${[['all', L('ev_all', 'All')], ['any', L('ev_any', 'Any')]].map(([value, name]) => `<button type="button" role="radio" data-ev="match" data-value="${value}" ${at} aria-checked="${(filter?.match === 'any' ? 'any' : 'all') === value}">${esc(name)}</button>`).join('')}</span>` : '';
      return `<div class="crm-ev-rules">${rules.map((rule, index) => ruleHtml(rule, prefix === '' ? String(index) : `${prefix}.${index}`, scope)).join('')}
        <div class="crm-ev-line">${addButton('add', L('ev_add_filter', 'Filter'), at)}${match}</div></div>`;
    }

    // ---- The panel's sections ---------------------------------------------------------------------------------------
    function quickHtml(def){
      const segments = arr(def.segments), quick = app.quick();
      const editing = segments.find((segment) => drawn('segment', segment.id) && (segment.id === ui.segment || !ui.segment));
      return `<div class="crm-ev-tags">
        ${segments.map((segment) => `<span class="crm-ev-tag${segment.id === ui.segment ? ' is-open' : ''}" draggable="true" data-key="s:${esc(segment.id)}" data-order="segments" data-id="${esc(segment.id)}"><button type="button" data-ev="segment" data-id="${esc(segment.id)}" aria-expanded="${segment.id === ui.segment}">${segment.icon ? i(segment.icon) : ''}${esc(segment.name)}</button><button type="button" class="crm-ev-tag-x" data-ev="segment-drop" data-id="${esc(segment.id)}" aria-label="${esc(L('ev_remove_named', 'Remove {name}', { name:segment.name }))}">${i('fa-xmark')}</button></span>`).join('')}
        ${quick.map((field) => `<span class="crm-ev-tag" draggable="true" data-key="q:${esc(field.key)}" data-order="quick" data-id="${esc(field.key)}"><span>${esc(label(field))}${i('fa-chevron-down')}</span><button type="button" class="crm-ev-tag-x" data-ev="quick-drop" data-id="${esc(field.key)}" aria-label="${esc(L('ev_remove_named', 'Remove {name}', { name:label(field) }))}">${i('fa-xmark')}</button></span>`).join('')}
        ${icon('fa-plus', 'quick-add', L('ev_add_quick', 'Add a quick filter'), 'aria-haspopup="listbox"')}</div>
        <div class="crm-ev-fold${editing && ui.segment ? ' is-open' : ''}"><div>${editing ? `<div class="crm-ev-segment"><input type="text" class="crm-ev-input" data-ev-segment-name value="${esc(editing.name)}" maxlength="60" aria-label="${esc(L('nv_name', 'Name'))}">${rulesHtml(editing.filter, '', `segment:${editing.id}`)}</div>` : ''}</div></div>`;
    }
    /** How it is drawn: the ways the view offers, the one on screen marked, and a + for another. */
    function looksHtml(def){
      const all = app.layouts(), offered = all.filter((id) => app.offered().includes(id)), look = app.look();
      if (all.length < 2) return '';
      return `<div class="crm-ev-looks" role="group" aria-label="${esc(L('layout', 'Layout'))}">${offered.map((id) => {
        const now = def.layout === id, [mark, name] = look[id] || ['fa-table-cells', id];
        return `<span class="crm-ev-look${now ? ' is-now' : ''}" data-key="l:${esc(id)}"><button type="button" data-ev="look" data-id="${esc(id)}" aria-pressed="${now}">${i(mark)}<span>${esc(name)}</span></button>${offered.length > 1 ? `<button type="button" class="crm-ev-look-x" data-ev="look-drop" data-id="${esc(id)}" aria-label="${esc(L('ev_remove_named', 'Remove {name}', { name }))}">${i('fa-xmark')}</button>` : ''}</span>`;
      }).join('')}${offered.length < all.length ? `<span class="crm-ev-look is-more" data-key="l:+"><button type="button" data-ev="look-add" aria-haspopup="listbox" aria-label="${esc(L('ev_add_look', 'Add a layout'))}" title="${esc(L('ev_add_look', 'Add a layout'))}">${i('fa-plus')}</button></span>` : ''}</div>`;
    }
    /** A list of fields in order: what a row or a tile shows. Drag to reorder. */
    const fieldTags = (order, keys, add) => `<div class="crm-ev-tags">${keys.map((key) => app.field(key)).filter(Boolean).map((field) => `<span class="crm-ev-tag" draggable="true" data-key="${order}:${esc(field.key)}" data-order="${order}" data-id="${esc(field.key)}"><span>${esc(label(field))}</span><button type="button" class="crm-ev-tag-x" data-ev="field-drop" data-of="${order}" data-id="${esc(field.key)}" aria-label="${esc(L('ev_remove_named', 'Remove {name}', { name:label(field) }))}">${i('fa-xmark')}</button></span>`).join('')}${add ? icon('fa-plus', 'field-add', L('ev_add_field', 'Add a field'), `data-of="${order}" aria-haspopup="listbox"`) : ''}</div>`;
    const names = (fields) => fields.map(label).filter(Boolean).join(', ') || L('tile_text_none', 'None');
    function detailsHtml(def){
      const parts = [], group = app.field(def.group_by), sort = arr(def.sort)[0], by = app.field(sort?.key), many = (keys) => names(keys.map((key) => app.field(key)));
      const rows = ['list', 'board', 'tiles', 'pipeline'].includes(def.layout);
      if (rows) parts.push(line('group', pick('group', L('group_by', 'Group by'), group ? label(group) : L('no_grouping', 'No grouping'))));
      if (rows && def.layout !== 'pipeline') parts.push(line('sort', `<div class="crm-ev-pair">${pick('sort', L('sort_by', 'Sort by'), by ? label(by) : L('default', 'Default'))}${by ? icon(sort.dir === 'desc' ? 'fa-arrow-down-wide-short' : 'fa-arrow-up-short-wide', 'direction', sort.dir === 'desc' ? L('descending', 'Descending') : L('ascending', 'Ascending')) : ''}</div>`));
      if (def.layout === 'list') parts.push(fold('columns', L('columns', 'Columns'), many(app.columns()), () => fieldTags('columns', app.columns(), true)));
      if (def.layout === 'tiles' && app.tiles()) {
        const tiles = app.tiles(), text = app.field(tiles.text);
        if (tiles.images.length > 1) parts.push(line('image', `<div class="crm-ev-pair"><span class="crm-ev-k">${esc(L('tile_picture', 'Picture'))}</span><span class="fmst-seg" role="radiogroup" aria-label="${esc(L('tile_picture', 'Picture'))}">${tiles.images.map(([value, name]) => `<button type="button" role="radio" data-ev="image" data-value="${esc(value)}" aria-checked="${tiles.image === value}">${esc(name)}</button>`).join('')}</span></div>`));
        parts.push(line('text', pick('tile-text', L('tile_text', 'Text'), text ? label(text) : L('tile_text_none', 'None'))));
        parts.push(fold('pills', L('tile_pills', 'Pills'), many(tiles.pills), () => fieldTags('pills', tiles.pills, tiles.pills.length < 4)));
      }
      if (app.sized()) parts.push(line('size', `<div class="crm-ev-pair" data-ev-size><span class="crm-ev-k">${esc(L('ev_size', 'Size'))}</span></div>`));
      return parts.join('');
    }
    /** A filter in a few words: its one condition, or how many. */
    function filterText(filter){
      const rules = arr(filter?.rules);
      if (!rules.length) return L('tile_text_none', 'None');
      if (rules.length > 1 || isGroup(rules[0])) return String(rules.length);
      const node = doc.createElement('span'); node.innerHTML = app.summary(rules[0]); return node.textContent.trim();
    }
    function whoText(who){
      if (who.visibility === 'everyone') return L('everyone', 'Everyone');
      if (who.visibility !== 'roles') return L('only_me', 'Only me');
      const names = who.role_ids.map((id) => app.roles().find((role) => role.id === id)?.label).filter(Boolean);
      return names.join(', ') || L('some_roles', 'People in some roles');
    }
    function footHtml(){
      const can = app.can(), saved = app.saved(), dirty = app.dirty();
      const tools = saved ? `${icon('fa-copy', 'copy', L('duplicate_view', 'Save a copy'))}${can.pin ? icon('fa-thumbtack', 'pin', app.pinned() ? L('unpin_left', 'Take off the left column') : L('pin_left', 'Pin to the left column'), `aria-pressed="${app.pinned()}"`) : ''}${icon(app.listed() ? 'fa-eye-slash' : 'fa-eye', 'hide', app.listed() ? L('hide_view', 'Hide this view') : L('ev_show_view', 'Show in the views menu'))}${can.remove ? icon('fa-trash', 'remove', L('delete_view', 'Delete view'), 'data-danger') : ''}` : '';
      // Saved for more than the person themselves, the button carries the people icon; the words are its name.
      const shared = saved && can.save && who().visibility !== 'private', saveName = !can.save && saved ? L('ev_save_mine', 'Save as mine') : shared ? L('save_for_everyone', 'Save for everyone') : L('save', 'Save');
      const save = dirty || !saved ? `${saved ? `<button type="button" class="crm-btn ghost" data-ev="discard">${esc(L('discard', 'Discard'))}</button>` : ''}<button type="button" class="crm-btn primary" data-ev="${can.save ? 'save' : 'save-as'}" ${shared ? `aria-label="${esc(saveName)}" title="${esc(saveName)}"` : ''}>${shared ? i('fa-user-group') : ''}<span>${esc(shared ? L('save', 'Save') : saveName)}</span></button>` : '';
      return `<div class="crm-ev-tools">${tools}</div><div class="crm-ev-save">${save}</div>`;
    }
    const who = () => app.who();

    function headHtml(){
      const view = app.view();
      return `<div class="crm-ev-name"><button type="button" class="crm-ev-mark" data-ev="icon" aria-expanded="${!!ui.icons}" aria-label="${esc(L('vd_icon', 'Icon'))}" title="${esc(L('vd_icon', 'Icon'))}">${i(view.icon)}</button><input type="text" data-ev-name value="${esc(view.name)}" maxlength="120" autocomplete="off" aria-label="${esc(L('nv_name', 'Name'))}" placeholder="${esc(L('nv_name', 'Name'))}"></div>`;
    }
    function bodyHtml(){
      const def = app.definition(), kind = app.kind(), rowless = kind.rowless, view = app.view(), can = app.can();
      const marks = ICONS.includes(view.icon) ? ICONS : [view.icon, ...ICONS];
      return `<div class="crm-ev-fold crm-ev-icons${ui.icons ? ' is-open' : ''}"><div role="radiogroup" aria-label="${esc(L('vd_icon', 'Icon'))}">${drawn('icons', 'yes') ? marks.map((name) => `<button type="button" role="radio" data-ev="icon-set" data-id="${esc(name)}" aria-checked="${name === view.icon}" aria-label="${esc(name.replace(/^fa-/, '').replace(/-/g, ' '))}">${i(name)}</button>`).join('') : ''}</div></div>
        ${line('shows', pick('kind', L('ev_shows', 'Shows'), term(kind.term, kind.label), { icon:kind.icon }))}
        ${rowless ? '' : line('look', `${looksHtml(def)}${def.layout === 'overview' && app.widgets ? `<div class="crm-ev-line">${addButton('widget-add', L('dash_add_widget', 'Add widget'))}${addButton('widget-edit', L('dash_edit_layout', 'Edit layout')).replace('fa-plus', 'fa-pen-ruler')}</div>` : ''}`)}
        ${rowless ? '' : fold('only', L('ev_add_filter', 'Filter'), filterText(def.filter), () => rulesHtml(def.filter, '', 'filter'))}
        ${rowless ? '' : fold('quick', L('ev_quick', 'Quick filters'), [...arr(def.segments).map((segment) => segment.name), ...app.quick().map(label)].join(', ') || L('tile_text_none', 'None'), () => quickHtml(def))}
        ${rowless ? '' : detailsHtml(def)}
        ${can.share ? line('open', pick('who', L('ev_for', 'For'), whoText(who()), { icon:who().visibility === 'private' ? 'fa-lock' : 'fa-user-group' })) : ''}
        ${app.assistant() ? line('assistant', `<label class="crm-ev-pair crm-ev-switch"><span class="crm-ev-k">${esc(L('ev_with_assistant', 'With the assistant'))}</span><span class="fmst-switch small"><input type="checkbox" role="switch" data-ev-assistant ${def.assistant_open === true ? 'checked' : ''}><span></span></span></label>`) : ''}`;
    }

    const keyed = { key:(node) => node.dataset?.key ?? node.dataset?.evSection ?? null };
    function patch(node, html){ if (node.childElementCount && root.PlatformUI?.patchChildren) root.PlatformUI.patchChildren(node, html, keyed); else node.innerHTML = html; }
    function draw(){
      if (!panel?.isOpen()) return;
      const body = panel.body.querySelector('.crm-ev-body'), foot = panel.body.querySelector('.crm-ev-foot'); if (!body) return;
      const size = body.querySelector('[data-ev-size] .fmvk-size');
      patch(body, bodyHtml()); patch(foot, footHtml());
      const place = body.querySelector('[data-ev-size]');
      if (place && !place.querySelector('.fmvk-size')) place.append(size || app.sizeControl());
      const head = panel.el.querySelector('[data-sp-header]'), view = app.view(), name = head.querySelector('[data-ev-name]');
      if (!name) panel.header(headHtml(), L('edit_view', 'Edit view'));
      else {
        if (doc.activeElement !== name && name.value !== view.name) name.value = view.name;
        const mark = head.querySelector('.crm-ev-mark'); mark.setAttribute('aria-expanded', String(!!ui.icons));
        if (mark.dataset.icon !== view.icon) { mark.dataset.icon = view.icon; mark.innerHTML = i(view.icon); }
      }
      const undo = panel.el.querySelector('[data-ev="undo"]'); if (undo) undo.disabled = !app.canUndo();
    }

    // ---- Changes ----------------------------------------------------------------------------------------------------
    /** Changes the filter a control belongs to: the view's own, or one quick filter's. */
    function changeRules(scope, mutate, settings){
      app.change((def) => {
        if (scope === 'filter') { const filter = clone(def.filter) || { match:'all', rules:[] }; filter.rules = arr(filter.rules); mutate(filter); def.filter = filter; return; }
        const id = scope.slice('segment:'.length);
        def.segments = arr(def.segments).map((segment) => { if (segment.id !== id) return segment; const filter = clone(segment.filter) || { match:'all', rules:[] }; filter.rules = arr(filter.rules); mutate(filter); return { ...segment, filter }; });
      }, settings);
    }
    const ruleNow = (scope, path) => { const def = app.definition(), filter = scope === 'filter' ? def.filter : arr(def.segments).find((segment) => `segment:${segment.id}` === scope)?.filter; return nodeAt(filter, path).node; };
    const setRule = (scope, path, next, settings) => changeRules(scope, (filter) => { const { parent, index } = nodeAt(filter, path); parent.rules[index] = typeof next === 'function' ? next(parent.rules[index]) : next; }, settings);
    /** An empty group left by its last rule goes too. */
    function dropRule(scope, path){
      changeRules(scope, (filter) => {
        const { parent, index } = nodeAt(filter, path); parent.rules.splice(index, 1);
        if (!parent.rules.length && parent !== filter) { const up = nodeAt(filter, path.split('.').slice(0, -1).join('.')); up.parent.rules.splice(up.index, 1); }
      });
      ui.rule = '';
    }
    const menu = (anchor, items, choose, settings) => Kit()?.menu(anchor, items, choose, settings);
    /** The fields to choose from, under their group when there is more than one group. */
    function fieldItems(test = () => true, chosen = new Set()){
      const groups = new Map();
      for (const field of app.fields().filter(test)) { const name = app.groupOf(field); groups.set(name, [...(groups.get(name) || []), field]); }
      return [...groups].flatMap(([name, list]) => [...(groups.size > 1 ? [{ head:name }] : []), ...list.map((field) => ({ id:field.key, label:label(field), on:chosen.has(field.key) }))]);
    }
    const newId = (name, taken) => { const base = text(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'filter'; let id = base, n = 2; while (taken.includes(id)) id = `${base}-${n++}`; return id; };
    function addRule(anchor, scope, path){
      const groupable = path === '';
      menu(anchor, [...(groupable ? [{ id:'__any', label:L('any_of', 'Any of these'), icon:'fa-code-branch' }] : []), ...fieldItems()], (item) => {
        const group = item.id === '__any';
        let at = '';
        changeRules(scope, (filter) => {
          const { node } = nodeAt(filter, path); node.rules = arr(node.rules);
          const first = app.newRule(group ? app.fields()[0] : app.field(item.id));
          node.rules.push(group ? { match:'any', rules:[first] } : first);
          at = `${path === '' ? '' : `${path}.`}${node.rules.length - 1}${group ? '.0' : ''}`;
        }, { query:false });
        ui.rule = `${scope}:${at}`; draw();
        // A choice is asked for at once: the field was the first half of the sentence.
        panel.body.querySelector(`[data-ev="values"][data-path="${at}"][data-scope="${CSS.escape(scope)}"], [data-ev-value][data-path="${at}"][data-scope="${CSS.escape(scope)}"], [data-ev="date"][data-path="${at}"][data-scope="${CSS.escape(scope)}"]`)?.focus();
      }, { search:true, label:L('filter_by', 'Filter by…') });
    }

    const actions = {
      icon(){ unfold('icons', 'yes'); if (ui.icons) panel.body.querySelector('.crm-ev-body').scrollTo({ top:0, behavior:'smooth' }); },
      'icon-set': (b) => { app.rename({ icon:b.dataset.id }); },
      open(b){
        const id = b.dataset.id; ui.rule = ''; ui.segment = ''; unfold('open', id);
        // Nothing filtered yet: the one thing to do there is add a condition, so the fields are there at once.
        if (id === 'only' && ui.open === id && !arr(app.definition().filter?.rules).length) setTimeout(() => { if (ui.open === id) panel.body.querySelector('[data-ev-section="only"] [data-ev="add"]')?.click(); }, 240);
      },
      kind(b){ menu(b, app.kinds().map((kind) => ({ id:kind.id, label:term(kind.term, kind.label), icon:kind.icon, on:kind.id === app.kind().id })), (item) => { ui.rule = ''; ui.segment = ''; void app.setKind(item.id).then(draw); }, { search:false }); },
      rule: (b) => unfold('rule', `${b.dataset.scope}:${b.dataset.path}`),
      add: (b) => addRule(b, b.dataset.scope, b.dataset.path),
      drop: (b) => dropRule(b.dataset.scope, b.dataset.path),
      match: (b) => changeRules(b.dataset.scope, (filter) => { nodeAt(filter, b.dataset.path).node.match = b.dataset.value; }),
      field(b){ const { scope, path } = b.dataset, rule = ruleNow(scope, path); menu(b, fieldItems(undefined, new Set([rule.field])), (item) => { if (item.id !== rule.field) setRule(scope, path, app.newRule(app.field(item.id)), { query:false }); }, { search:true }); },
      operator(b){
        const { scope, path } = b.dataset, rule = ruleNow(scope, path), field = app.field(rule.field);
        menu(b, app.operators(field).map(([id, name]) => ({ id, label:name, on:id === rule.operator })), (item) => setRule(scope, path, (now) => {
          const many = ['in', 'not_in'].includes(item.id), next = { ...now, operator:item.id };
          if (many && !Array.isArray(next.value)) next.value = text(next.value) ? [next.value] : [];
          if (!many && Array.isArray(next.value) && !['user', 'multi'].includes(field?.type)) next.value = next.value[0] ?? '';
          return next;
        }), { search:false });
      },
      bool: (b) => setRule(b.dataset.scope, b.dataset.path, (rule) => ({ ...rule, value:b.dataset.value })),
      date(b){ const { scope, path } = b.dataset, rule = ruleNow(scope, path); menu(b, [...app.dates().map(([id, name]) => ({ id, label:name, on:id === rule.value })), { id:'__date', label:L('a_date', 'A date…'), icon:'fa-calendar' }], (item) => setRule(scope, path, (now) => ({ ...now, value:item.id === '__date' ? app.today() : item.id })), { search:false }); },
      values(b){
        const { scope, path } = b.dataset, rule = ruleNow(scope, path), field = app.field(rule.field);
        const chosen = new Set((Array.isArray(rule.value) ? rule.value : [rule.value]).map(String).filter(Boolean));
        const items = [...(field.type === 'user' ? app.me() : []), ...arr(field.options)].map((option) => ({ id:String(option.value), label:option.label, on:chosen.has(String(option.value)) }));
        menu(b, items, (item) => { item.on = !item.on; item.on ? chosen.add(item.id) : chosen.delete(item.id); setRule(scope, path, (now) => ({ ...now, value:[...chosen] })); return false; });
      },
      segment(b){ ui.rule = ''; unfold('segment', b.dataset.id); },
      'segment-drop': (b) => { app.change((def) => { def.segments = arr(def.segments).filter((segment) => segment.id !== b.dataset.id); }); },
      'quick-drop': (b) => { const keys = app.quick().map((field) => field.key).filter((key) => key !== b.dataset.id); app.change((def) => { def.quick = keys; }, { query:false }); },
      'quick-add'(b){
        const keys = app.quick().map((field) => field.key), chosen = new Set(keys);
        const fits = (field) => ['select', 'user', 'multi', 'bool', 'date'].includes(field.type) && (['bool', 'date'].includes(field.type) || arr(field.options).length > 1);
        const items = [{ id:'__new', label:L('ev_new_quick', 'Named filter'), icon:'fa-pen' }, { head:L('ev_fields', 'Fields') }, ...fieldItems(fits, chosen).filter((item) => !item.head)];
        menu(b, items, (item) => {
          if (item.id === '__new') {
            const taken = arr(app.definition().segments).map((segment) => segment.id), name = L('ev_quick_name', 'New filter'), id = newId(name, taken);
            app.change((def) => { def.segments = [...arr(def.segments), { id, name, filter:{ match:'all', rules:[] } }]; });
            ui.segment = id; draw();
            const input = panel.body.querySelector('[data-ev-segment-name]'); input?.focus(); input?.select(); return true;
          }
          item.on = !item.on; item.on ? chosen.add(item.id) : chosen.delete(item.id);
          app.change((def) => { def.quick = [...keys.filter((key) => chosen.has(key)), ...[...chosen].filter((key) => !keys.includes(key))].slice(0, 8); }, { query:false });
          return false;
        }, { search:true });
      },
      look: (b) => app.setLayout(b.dataset.id),
      'look-add'(b){ const offered = app.offered(), look = app.look(); menu(b, app.layouts().filter((id) => !offered.includes(id)).map((id) => ({ id, label:look[id]?.[1] || id, icon:look[id]?.[0] })), (item) => app.setLayout(item.id), { search:false }); },
      'look-drop': (b) => app.dropLayout(b.dataset.id),
      group(b){ const now = text(app.definition().group_by); menu(b, [{ id:'', label:L('no_grouping', 'No grouping'), on:!now }, ...fieldItems((field) => field.groupable !== false && ['select', 'bool', 'user', 'text'].includes(field.type), new Set([now]))], (item) => app.change((def) => { def.group_by = item.id; })); },
      sort(b){ const now = arr(app.definition().sort)[0]; menu(b, [{ id:'', label:L('default', 'Default'), on:!now?.key }, ...fieldItems(undefined, new Set([text(now?.key)]))], (item) => app.change((def) => { const type = app.field(item.id)?.type; def.sort = item.id ? [{ key:item.id, dir:item.id === now?.key ? now.dir : ['date', 'money', 'number'].includes(type) ? 'desc' : 'asc' }] : []; })); },
      direction: () => app.change((def) => { const [first, ...rest] = arr(def.sort); if (first) def.sort = [{ ...first, dir:first.dir === 'desc' ? 'asc' : 'desc' }, ...rest]; }),
      'field-drop': (b) => setFields(b.dataset.of, fieldsOf(b.dataset.of).filter((key) => key !== b.dataset.id)),
      'field-add'(b){
        const of = b.dataset.of, now = fieldsOf(of), chosen = new Set(now);
        menu(b, fieldItems(of === 'pills' ? (field) => ['select', 'multi'].includes(field.type) : undefined, chosen), (item) => {
          item.on = !item.on; item.on ? chosen.add(item.id) : chosen.delete(item.id);
          const next = [...now.filter((key) => chosen.has(key)), ...[...chosen].filter((key) => !now.includes(key))];
          setFields(of, of === 'pills' ? next.slice(0, 4) : next); return false;
        }, { search:true });
      },
      image: (b) => app.setTiles({ image:b.dataset.value }),
      'tile-text'(b){ const now = text(app.tiles().text); menu(b, [{ id:'', label:L('tile_text_none', 'None'), on:!now }, ...fieldItems(undefined, new Set([now]))], (item) => app.setTiles({ text:item.id })); },
      'widget-add': () => { app.widgets.add(); },
      'widget-edit': () => { panel.close('close'); app.widgets.edit(); },
      async who(b){
        await app.loadRoles();
        const now = who(), roles = new Set(now.visibility === 'roles' ? now.role_ids : []);
        const items = [{ id:'private', label:L('only_me', 'Only me'), icon:'fa-lock', on:now.visibility === 'private' }, { id:'everyone', label:L('everyone', 'Everyone'), icon:'fa-user-group', on:now.visibility === 'everyone' }, ...(app.roles().length ? [{ head:L('ev_roles', 'Roles') }, ...app.roles().map((role) => ({ id:`role:${role.id}`, label:role.label, on:roles.has(role.id) }))] : [])];
        menu(b, items, (item) => {
          if (!item.id.startsWith('role:')) { app.setWho({ visibility:item.id, role_ids:[] }); return true; }
          item.on = !item.on; const id = item.id.slice(5); item.on ? roles.add(id) : roles.delete(id);
          items[0].on = !roles.size; items[1].on = false;
          app.setWho({ visibility:roles.size ? 'roles' : 'private', role_ids:[...roles] }); return false;
        }, { search:false });
      },
      undo: () => app.undo(),
      save: () => void app.save(), 'save-as': (b) => void app.saveAs(b), discard: () => { ui.rule = ''; ui.segment = ''; app.discard(); },
      copy: (b) => void app.saveAs(b, `${app.view().name} ${L('copy', '(copy)')}`),
      pin: () => app.pin(), hide: () => void app.hide(), remove: () => void app.remove()
    };
    const fieldsOf = (of) => of === 'pills' ? arr(app.tiles()?.pills) : app.columns();
    const setFields = (of, keys) => of === 'pills' ? app.setTiles({ pills:keys }) : app.change((def) => { def.columns = keys; }, { query:false });
    const setOrder = (of, id, before) => {
      const move = (keys) => { const rest = keys.filter((key) => key !== id), at = before ? rest.indexOf(before) : -1; rest.splice(at < 0 ? rest.length : at, 0, id); return rest; };
      if (of === 'segments') app.change((def) => { const all = arr(def.segments), order = move(all.map((segment) => segment.id)); def.segments = order.map((key) => all.find((segment) => segment.id === key)); }, { query:false });
      else if (of === 'quick') { const keys = move(app.quick().map((field) => field.key)); app.change((def) => { def.quick = keys; }, { query:false }); }
      else setFields(of, move(fieldsOf(of)));
    };

    // ---- The panel --------------------------------------------------------------------------------------------------
    let typing = 0;
    function mount(body){
      body.innerHTML = '<div class="crm-ev-body fmst"></div><div class="crm-ev-foot"></div>';
      const el = body.closest('.fmsp'); el.classList.add('crm-ev');
      el.addEventListener('click', (event) => {
        const b = event.target.closest('[data-ev]'); if (!b || b.disabled) return;
        event.stopPropagation(); actions[b.dataset.ev]?.(b, event);
      });
      el.addEventListener('input', (event) => {
        const t = event.target;
        event.stopPropagation();
        if (t.matches('[data-ev-name]')) { app.rename({ name:t.value }); return; }
        if (t.matches('[data-ev-segment-name]')) { const id = ui.segment, name = t.value.slice(0, 60); if (text(name)) app.change((def) => { def.segments = arr(def.segments).map((segment) => segment.id === id ? { ...segment, name } : segment); }, { query:false, typing:`segment:${id}` }); return; }
        if (!t.matches('[data-ev-value]')) return;
        const { scope, path } = t.dataset, value = t.type === 'number' ? (t.value === '' ? '' : Number(t.value) * (t.dataset.money !== undefined ? 100 : 1)) : t.value;
        clearTimeout(typing);
        typing = setTimeout(() => setRule(scope, path, (rule) => ({ ...rule, value }), { typing:`${scope}:${path}` }), t.type === 'date' ? 0 : 280);
      });
      el.addEventListener('change', (event) => { event.stopPropagation(); if (event.target.matches('[data-ev-assistant]')) app.setAssistant(event.target.checked); });
      el.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.matches('[data-ev-name], [data-ev-segment-name], [data-ev-value]')) { event.preventDefault(); event.target.blur(); } });
      // Tags in order: drag one to where it belongs, or move the focused one with the arrow keys.
      let dragged = null;
      const tagOf = (node) => node.closest?.('.crm-ev-tag[data-order]');
      el.addEventListener('dragstart', (event) => { dragged = tagOf(event.target); if (!dragged) return; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', dragged.dataset.id); requestAnimationFrame(() => dragged?.classList.add('is-dragged')); });
      el.addEventListener('dragover', (event) => { const over = tagOf(event.target); if (!dragged || over?.dataset.order !== dragged.dataset.order) return; event.preventDefault(); if (over === dragged) return; const box = over.getBoundingClientRect(); over.parentElement.insertBefore(dragged, event.clientX > box.left + box.width / 2 ? over.nextElementSibling : over); });
      el.addEventListener('drop', (event) => { if (dragged) event.preventDefault(); });
      el.addEventListener('dragend', () => { if (!dragged) return; const node = dragged; dragged = null; node.classList.remove('is-dragged'); setOrder(node.dataset.order, node.dataset.id, tagOf(node.nextElementSibling || node.parentElement)?.dataset.id); });
      return { refresh:draw, destroy(){ clearTimeout(typing); Object.keys(leaving).filter((key) => key.endsWith('Timer')).forEach((key) => clearTimeout(leaving[key])); } };
    }
    const handle = {
      refresh: draw,
      show(id){
        if (id && ui.open !== id && panel.body.querySelector(`[data-ev-section="${CSS.escape(id)}"] [data-ev="open"]`)) { ui.rule = ''; unfold('open', id); }
        const node = id && panel.body.querySelector(`[data-ev-section="${CSS.escape(id)}"]`);
        if (!node) return;
        node.scrollIntoView({ block:'nearest' });
        node.classList.remove('is-shown'); void node.offsetWidth; node.classList.add('is-shown');
        (node.querySelector('[data-ev="add"]') || node.querySelector('button'))?.focus({ preventScroll:true });
      },
      close: (reason = 'close') => panel?.close(reason),
      isOpen: () => !!panel?.isOpen()
    };
    panels.set(stage, handle);
    panel = root.FirstMateSidePanel.open(stage, {
      id:'edit-view', label:L('edit_view', 'Edit view'), width:360, header:headHtml(),
      actions:icon('fa-rotate-left', 'undo', L('undo', 'Undo'), 'disabled'), mount,
      onClose(reason){ if (panels.get(stage) === handle) panels.delete(stage); app.closed(reason); }
    });
    draw(); app.opened();
    if (options.section) handle.show(options.section);
    return handle;
  }

  root.FirstMateCrmEditView = { open, of:(stage) => panels.get(stage) || null, ICONS };
})(typeof window === 'object' ? window : globalThis);

/* public/libraries/settings-kit/conditions.js
 *
 * Choosing conditions (docs/architecture/settings.md, "Conditions"): the one condition contract (v1/work/conditions.ts,
 * { match, rules:[{ field, operator, value }] }) as lines of words that are picked. Settings pages use it in place;
 * anything else opens it at a button with `open`.
 *
 *   const C = FirstMateSettingsKit.conditions;
 *   C.edit(host, { fields, value, onChange(value), min, groups, label }) -> { set(value), begin(field) }
 *   C.open(anchor, { fields, value, title, onApply(value) })
 *   C.say(value, fields) -> "City is Austin and Arrived by Missed call"
 *
 * fields: [{ key, label, type: text|number|money|date|select|multi|user|bool, options?:[{ value, label, depth? }],
 *            free?: other values may be typed, toggle?(values, value), names?(values), group? }]
 * What is not finished yet (a field with no value) stays on screen and is not handed on.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || K.conditions) return;
  const { esc, clean, object, array, clone, fa, menu } = K, doc = root.document;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('settings-kit', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const NONE = ['is_present', 'is_missing'], LISTS = ['in', 'not_in'];
  const HAS = () => ['is_present', t('op_present', 'has a value')], EMPTY = () => ['is_missing', t('op_missing', 'is empty')];
  const ANY = () => ['in', t('op_in', 'is')], NOT = () => ['not_in', t('op_not_in', 'is not')];
  const OPERATORS = {
    text:() => [['contains', t('op_contains', 'contains')], ['equals', t('op_equals', 'is')], ['starts_with', t('op_starts', 'starts with')], ['in', t('op_any_of', 'is any of')], ['not_contains', t('op_not_contains', 'does not contain')], ['not_equals', t('op_not_in', 'is not')], HAS(), EMPTY()],
    number:() => [['greater_or_equal', t('op_at_least', 'is at least')], ['less_or_equal', t('op_at_most', 'is at most')], ['equals', t('op_equals', 'is')], ['greater_than', t('op_more', 'is more than')], ['less_than', t('op_less', 'is less than')], HAS(), EMPTY()],
    date:() => [['after', t('op_after', 'is after')], ['before', t('op_before', 'is before')], HAS(), EMPTY()],
    select:() => [ANY(), NOT(), HAS(), EMPTY()],
    multi:() => [['contains', t('op_includes', 'includes')], ['not_contains', t('op_not_includes', 'does not include')], HAS(), EMPTY()],
    user:() => [['contains', t('op_includes', 'includes')], ['in', t('op_any_of', 'is any of')], ['not_contains', t('op_not_includes', 'does not include')], ['is_present', t('op_someone', 'has someone')], ['is_missing', t('op_no_one', 'has no one')]],
    bool:() => [['equals', t('op_equals', 'is')]]
  };
  const DATES = () => [['now-1d', t('date_day', 'a day ago')], ['now-7d', t('date_week', '7 days ago')], ['now-30d', t('date_month', '30 days ago')], ['now-90d', t('date_quarter', '90 days ago')], ['now', t('date_now', 'now')], ['now+1d', t('date_tomorrow', 'a day from now')], ['now+7d', t('date_next_week', '7 days from now')], ['now+30d', t('date_next_month', '30 days from now')]];
  /** The operators of a field, and the one a condition already has even when it is not usual for the field. */
  const operators = (field, now = '') => { const own = (OPERATORS[field?.type === 'money' ? 'number' : field?.type] || OPERATORS.text)(); if (!now || own.some(([id]) => id === now)) return own; const known = Object.values(OPERATORS).flatMap((make) => make()).find(([id]) => id === now); return [...own, known || [now, now.replaceAll('_', ' ')]]; };
  const isGroup = (rule) => Array.isArray(rule?.rules);
  const listOf = (value) => (Array.isArray(value) ? value : [value]).map((one) => clean(one)).filter(Boolean);
  const human = (value) => clean(value).replace(/^.*\./, '').replaceAll('_', ' ').replace(/^./, (ch) => ch.toUpperCase());
  const fieldOf = (fields, key) => fields.find((one) => one.key === key) || { key, label:human(key), type:'text' };
  const choices = (field) => array(field.options).length > 0 || field.free;
  const nameOf = (field, value) => array(field.options).find((one) => String(one.value) === String(value))?.label || (choices(field) && !field.free ? human(value) : clean(value));
  const done = (rule) => isGroup(rule) ? rule.rules.some(done) : NONE.includes(rule.operator) || (Array.isArray(rule.value) ? rule.value.length > 0 : clean(rule.value) !== '');
  /** { match, rules }, whichever way it was stored. */
  function normal(value){
    const at = object(value), rules = array(at.rules || at.conditions);
    if (rules.length) return { match:clean(at.match) === 'any' ? 'any' : 'all', rules:rules.map((rule) => isGroup(rule) || Array.isArray(rule?.conditions) ? normal(rule) : { field:clean(rule.field || rule.path), operator:clean(rule.operator) || 'equals', value:clone(rule.value ?? '') }) };
    return { match:'all', rules:Object.entries(at).filter(([key]) => !['match', 'rules', 'conditions'].includes(key)).map(([field, one]) => ({ field, operator:Array.isArray(one) ? 'in' : clean(one) === '' ? 'is_missing' : 'equals', value:clone(one) })) };
  }
  const finished = (value) => ({ match:value.match, rules:value.rules.filter(done).map((rule) => isGroup(rule) ? finished(rule) : NONE.includes(rule.operator) ? { field:rule.field, operator:rule.operator } : { ...rule }) });

  function sayValue(field, rule){
    if (field.type === 'date') return DATES().find(([id]) => id === rule.value)?.[1] || (clean(rule.value) ? new Date(`${clean(rule.value).slice(0, 10)}T12:00`).toLocaleDateString(K.locale(), { month:'short', day:'numeric', year:'numeric' }) : '');
    if (field.type === 'bool') return String(rule.value) === 'true' ? t('yes', 'Yes') : t('no', 'No');
    if (field.type === 'money') return clean(rule.value) === '' ? '' : (Number(rule.value) / 100).toLocaleString(K.locale(), { style:'currency', currency:'USD', maximumFractionDigits:0 });
    const values = listOf(rule.value);
    return field.names ? field.names(values) : new Intl.ListFormat(K.locale(), { type:'disjunction' }).format(values.map((one) => nameOf(field, one)));
  }
  const sayRule = (rule, fields) => { if (isGroup(rule)) return `(${say(rule, fields)})`; const field = fieldOf(fields, rule.field), how = operators(field, rule.operator).find(([id]) => id === rule.operator)?.[1] || ''; return [field.label, how, NONE.includes(rule.operator) ? '' : sayValue(field, rule)].filter(Boolean).join(' '); };
  function say(value, fields){ const at = normal(value); return at.rules.map((rule) => sayRule(rule, fields)).join(at.match === 'any' ? ` ${t('or', 'or')} ` : ` ${t('and', 'and')} `); }

  function edit(host, { fields, value, onChange = () => {}, min = 0, groups = true, label = '' }){
    let now = normal(value), sent = JSON.stringify(finished(now));
    host.classList.add('fmst-conds');
    const at = (path) => path === '' ? now : path.split('.').reduce((from, index) => from.rules[Number(index)], now);
    const above = (path) => { const parts = path.split('.'), index = Number(parts.pop()); return [at(parts.join('.')), index]; };
    const pick = (what, path, words, { plain = false, icon = '' } = {}) => `<button type="button" class="fmst-pick${plain ? ' plain' : ''}${words ? '' : ' need'}" data-cond="${what}" data-at="${path}" aria-haspopup="listbox">${icon ? fa(icon) : ''}<span>${esc(words || t('choose', 'Choose'))}</span>${plain ? '' : fa('fa-chevron-down')}</button>`;
    function valueHtml(rule, path){
      const field = fieldOf(fields, rule.field);
      if (NONE.includes(rule.operator)) return '';
      if (field.type === 'bool') return `<span class="fmst-seg" role="radiogroup" aria-label="${esc(field.label)}">${[['true', t('yes', 'Yes')], ['false', t('no', 'No')]].map(([one, name]) => `<button type="button" role="radio" data-cond="bool" data-at="${path}" data-is="${one}" aria-checked="${String(rule.value) === one}">${esc(name)}</button>`).join('')}</span>`;
      if (field.type === 'date') { const words = sayValue(field, rule), near = DATES().some(([id]) => id === rule.value); return pick('date', path, words) + (near ? '' : `<label class="fmst-input"><input type="date" data-cond-value="${path}" value="${esc(clean(rule.value).slice(0, 10))}" aria-label="${esc(field.label)}"></label>`); }
      if (choices(field)) return pick('values', path, listOf(rule.value).length ? sayValue(field, rule) : '');
      const money = field.type === 'money', number = money || field.type === 'number', shown = Array.isArray(rule.value) ? rule.value.join(', ') : money && clean(rule.value) !== '' ? Number(rule.value) / 100 : rule.value;
      return `<label class="fmst-input">${money ? '<i>$</i>' : ''}<input type="${number ? 'number' : 'text'}" data-cond-value="${path}" value="${esc(shown ?? '')}" aria-label="${esc(field.label)}" autocomplete="off"></label>`;
    }
    const drop = (path) => `<button type="button" class="fmst-x" data-cond="drop" data-at="${path}" aria-label="${esc(t('set_remove', 'Remove'))}">${fa('fa-xmark')}</button>`;
    const only = () => min > 0 && now.rules.filter(done).length <= min;
    const lines = (from, prefix) => from.rules.map((rule, index) => { const path = prefix === '' ? String(index) : `${prefix}.${index}`; const last = prefix === '' && only() && done(rule); return isGroup(rule) ? `<div class="fmst-cond is-group"><div class="fmst-conds">${lines(rule, path)}${foot(rule, path)}</div>${last ? '' : drop(path)}</div>`
      : `<div class="fmst-cond">${pick('field', path, fieldOf(fields, rule.field).label)}${pick('operator', path, operators(fieldOf(fields, rule.field), rule.operator).find(([id]) => id === rule.operator)?.[1], { plain:true })}${valueHtml(rule, path)}${last ? '' : drop(path)}</div>`; }).join('');
    const foot = (from, path) => `<div class="fmst-cond-foot"><button type="button" class="fmst-btn quiet" data-cond="add" data-at="${path}" aria-haspopup="listbox">${fa('fa-plus')}${esc(label || t('add_condition', 'Condition'))}</button>${from.rules.length > 1 ? `<span class="fmst-seg" role="radiogroup" aria-label="${esc(t('match', 'Match'))}">${[['all', t('match_all', 'All')], ['any', t('match_any', 'Any')]].map(([one, name]) => `<button type="button" role="radio" data-cond="match" data-at="${path}" data-is="${one}" aria-checked="${from.match === one}">${esc(name)}</button>`).join('')}</span>` : ''}</div>`;
    const draw = () => { const typing = host.contains(doc.activeElement) && doc.activeElement.dataset.condValue; host.innerHTML = `${lines(now, '')}${foot(now, '')}`; if (typing) host.querySelector(`[data-cond-value="${CSS.escape(typing)}"]`)?.focus({ preventScroll:true }); };
    const give = () => { const next = finished(now), key = JSON.stringify(next); if (key === sent || next.rules.length < min) return; sent = key; onChange(next); };
    const change = (run) => { run(); draw(); give(); };
    const button = (what, path) => host.querySelector(`[data-cond="${what}"][data-at="${path}"]`);
    function pickField(anchor, on, picked, { group = false } = {}){
      const items = []; let head = '';
      for (const field of fields) { if (field.group && field.group !== head) items.push({ head:head = field.group }); items.push({ id:field.key, label:field.label, icon:field.icon, on:field.key === on }); }
      if (group) items.push({ id:'(', label:t('group', 'A group'), icon:'fa-layer-group' });
      menu(anchor, items, (item) => picked(item.id), { label:t('choose_field', 'What to look at') });
    }
    const fresh = (key) => { const field = fieldOf(fields, key), operator = field.free ? 'in' : operators(field)[0][0]; return { field:key, operator, value:field.type === 'bool' ? 'true' : field.type === 'date' ? 'now-7d' : choices(field) ? [] : '' }; };
    function pickValues(anchor, path){
      const rule = at(path), field = fieldOf(fields, rule.field), one = !LISTS.includes(rule.operator) && !['multi', 'user'].includes(field.type) && !(['equals', 'not_equals'].includes(rule.operator) && !field.free);
      const line = (option) => ({ id:String(option.value), label:option.label, note:option.note, icon:option.icon, depth:option.depth, avatar:field.type === 'user' });
      const items = [...array(field.options), ...listOf(rule.value).filter((value) => !array(field.options).some((option) => String(option.value) === value)).map((value) => ({ value, label:nameOf(field, value) }))].map(line);
      const mark = () => { const values = listOf(at(path).value); for (const item of items) item.on = values.includes(item.id); };
      mark();
      menu(anchor, items, (item) => {
        const values = listOf(at(path).value), next = one ? [item.id] : field.toggle ? field.toggle(values, item.id) : values.includes(item.id) ? values.filter((value) => value !== item.id) : [...values, item.id];
        change(() => { const rule = at(path); if (!one && rule.operator === 'equals') rule.operator = 'in'; if (!one && rule.operator === 'not_equals') rule.operator = 'not_in'; rule.value = one ? next[0] : next; });
        if (one) return undefined;
        mark();
        return false;
      }, { search:!!field.free || items.length > 9, label:field.label, ...(field.free ? { make:(words) => ({ id:words, label:words }) } : {}) });
    }
    /** Adds a condition on a field and opens its values. */
    function begin(key, path = ''){
      const into = at(path);
      change(() => into.rules.push(fresh(key)));
      const made = `${path === '' ? '' : `${path}.`}${into.rules.length - 1}`;
      setTimeout(() => { const values = button('values', made); if (values) pickValues(values, made); else host.querySelector(`[data-cond-value="${made}"]`)?.focus(); }, 0);
    }
    const add = (anchor, path = '') => pickField(anchor, '', (key) => {
      const into = at(path);
      if (key === '(') change(() => into.rules.push({ match:into.match === 'any' ? 'all' : 'any', rules:[fresh(fields[0].key)] })); else begin(key, path);
    }, { group:groups && path === '' });
    host.addEventListener('click', (event) => {
      const hit = event.target.closest('[data-cond]');
      if (!hit || !host.contains(hit)) return;
      const path = hit.dataset.at, what = hit.dataset.cond;
      if (what === 'add') return add(hit, path);
      if (what === 'drop') { const [from, index] = above(path); change(() => from.rules.splice(index, 1)); return undefined; }
      if (what === 'match') return change(() => { at(path).match = hit.dataset.is; });
      if (what === 'bool') return change(() => { at(path).value = hit.dataset.is; });
      if (what === 'field') return pickField(hit, at(path).field, (key) => { if (key === at(path).field) return; const [from, index] = above(path); change(() => { from.rules[index] = fresh(key); }); });
      if (what === 'operator') { const rule = at(path), field = fieldOf(fields, rule.field); return menu(hit, operators(field, rule.operator).map(([id, name]) => ({ id, label:name, on:id === rule.operator })), (item) => change(() => { const list = LISTS.includes(item.id); rule.operator = item.id; if (!NONE.includes(item.id)) rule.value = list ? listOf(rule.value) : choices(field) && ['multi', 'user'].includes(field.type) ? listOf(rule.value) : Array.isArray(rule.value) ? rule.value.join(', ') : rule.value ?? ''; })); }
      if (what === 'values') return pickValues(hit, path);
      if (what === 'date') { const rule = at(path); return menu(hit, [...DATES().map(([id, name]) => ({ id, label:name, on:id === rule.value })), { id:'', label:t('date_exact', 'A date'), icon:'fa-calendar' }], (item) => change(() => { rule.value = item.id || new Date().toISOString().slice(0, 10); })); }
      return undefined;
    });
    const typed = (event) => {
      const path = event.target.dataset?.condValue;
      if (path === undefined) return;
      event.stopPropagation();
      const rule = at(path), field = fieldOf(fields, rule.field), raw = event.target.value;
      rule.value = LISTS.includes(rule.operator) ? raw.split(',').map(clean).filter(Boolean) : raw === '' ? '' : field.type === 'money' ? Math.round(Number(raw) * 100) : field.type === 'number' ? Number(raw) : raw;
      if (event.type === 'change') give();
    };
    host.addEventListener('input', typed);
    host.addEventListener('change', typed);
    draw();
    return { add, begin, get value(){ return finished(now); }, set(value){ const next = normal(value), key = JSON.stringify(finished(next)); if (key === sent) return; now = next; sent = key; draw(); } };
  }

  /** The same, at a button, for a place that has no room for it. What was chosen is handed over as it is chosen. */
  function open(anchor, { fields, value, title = '', onApply = () => {}, min = 0, groups = true }){
    const box = doc.createElement('div');
    box.className = 'fmst-pop'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', title);
    box.innerHTML = `<div class="fmst" data-size="${root.innerWidth < 640 ? 'small' : 'large'}">${title ? `<h3>${esc(title)}</h3>` : ''}<div></div></div>`;
    (anchor.closest('.fm-settings-modal-backdrop,dialog') || doc.body).append(box);
    edit(box.firstElementChild.lastElementChild, { fields, value, min, groups, onChange:onApply });
    const from = anchor.getBoundingClientRect(), below = root.innerHeight - from.bottom - 14, up = below < 260 && from.top > below;
    box.style.left = `${Math.max(8, Math.min(from.left, root.innerWidth - box.offsetWidth - 8))}px`;
    box.style[up ? 'bottom' : 'top'] = `${up ? root.innerHeight - from.top + 5 : from.bottom + 5}px`;
    box.style.maxHeight = `${Math.min(460, up ? from.top - 14 : below)}px`;
    const inside = (node) => box.contains(node) || !!node.closest?.('.fmst-menu') || !node.isConnected;
    const away = (event) => { if (!inside(event.target)) close(); };
    const key = (event) => { if (event.key !== 'Escape' || doc.querySelector('.fmst-menu:not(.is-leaving)')) return; event.preventDefault(); event.stopImmediatePropagation(); close(); };
    function close(){
      doc.removeEventListener('pointerdown', away, true); root.removeEventListener('keydown', key, true);
      box.inert = true; box.classList.add('is-leaving'); setTimeout(() => box.remove(), root.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 140);
    }
    doc.addEventListener('pointerdown', away, true); root.addEventListener('keydown', key, true);
    if (!normal(value).rules.length) box.querySelector('[data-cond=add]').click();
    return { close };
  }

  K.conditions = { edit, open, say, sayRule, normal, isGroup, operators };
})(window);

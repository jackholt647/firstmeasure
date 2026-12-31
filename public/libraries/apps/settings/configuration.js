/* public/libraries/apps/settings/configuration.js
 *
 * Settings › Configuration: the fields a company adds to its projects, contacts, users and itself, what it calls things,
 * how projects are named and opened, and celebrations and insights. On the settings kit (docs/architecture/settings.md).
 *
 * A field is a page (`custom_fields|<entity>:<path>`), one group of words is a page (`terminology|<namespace>`) and so is
 * one quick detail (`projects|quick:<id>`). Fields are saved with FirstMateCustomFields.saveDefinitions, words to the
 * branch module variable_mappings, projects and celebrations to project_configuration, quick details to priority_fields:
 * each save reads what is stored first and puts only its own change on it.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateConfigurationSettings) return;
  const { esc, clean, object, array, clone, fa, group, row, toggle, seg, input, words, pick, fold, button, chip, menu, empty, locale } = K, { t, may, adder, onAdd, grip, sortable, shift } = root.FirstMateAppSettings;
  const F = () => root.FirstMateCustomFields, tell = (name, detail) => root.dispatchEvent(new CustomEvent(name, { detail }));
  const count = (value) => new Intl.NumberFormat(locale()).format(value);
  const company = () => may('manage_company_settings');
  const files = (...list) => root.FirstMateEmbeddableApps.ensureFiles(list);
  const S = K.create({ id:'configuration', title:() => t('conf', 'Configuration'), icon:'fa-sliders', old:{ celebrations:'extras', insights:'extras', misc:'extras' } });

  /** A branch module as it is stored now; {} when there is none yet. */
  const stored = (ctx, id, branch = ctx.branch) => root.PlatformAPI.branchModules.get(ctx.org, branch, id, { refresh:true }).then((found) => clone(object(found?.data || found?.module?.data)), (error) => { if (Number(error?.status || error?.statusCode) === 404) return {}; throw error; });

  // ---- Custom fields ---------------------------------------------------------------------------------------------------------

  const OWNERS = () => [
    ['project', t('conf_projects', 'Projects'), 'fa-house'], ['contact', t('conf_contacts', 'Contacts'), 'fa-address-book'],
    ['user', t('conf_users', 'Users'), 'fa-user'], ['organization', t('conf_company', 'Company'), 'fa-building']
  ];
  const CHOICES = 'select|radio|multiselect', NUMBERS = 'number|integer|currency|percentage|slider', SUMS = `${NUMBERS}|boolean|toggle|formula`, SHAPED = 'object|array|json';
  const is = (list, type) => list.split('|').includes(type);
  const typeOf = (type) => array(F().TYPE_CATALOG).find((one) => one.value === type) || F().TYPE_CATALOG[0];
  const idOf = (field) => `${field.entity || 'project'}:${field.path || field.key}`;
  const fieldsOf = (ctx) => array(ctx.data.fields);
  const loadFields = async (ctx) => { ctx.data.fields = await ctx.read('fields', async () => (await F().load({ orgId:ctx.org, branchId:ctx.branch, force:true })).fields); };
  /** Every field as it is stored now, with one change made to it: change(list) gives the new list. */
  async function putFields(ctx, change){
    const options = { orgId:ctx.org, branchId:ctx.branch }, now = (await F().load({ ...options, force:true })).fields;
    ctx.data.fields = (await F().saveDefinitions(change(now), { ...options, source:'custom_fields_settings' })).fields;
    ctx.fresh('fields');
    return ctx.data.fields;
  }
  const text = (value) => value === null || value === undefined ? '' : String(value);
  const LIMITS = ['min', 'max', 'step', 'min_length', 'max_length'];
  /** A field as it is edited: what is optional as text, and the shape of a dictionary as it is typed. */
  const editing = (field) => ({ ...clone(field), was:idOf(field), kind:field.entity, shape:Object.keys(object(field.schema)).length ? JSON.stringify(field.schema, null, 2) : '', worked:!!field.calculation, scope_names:array(field.scopes).join(', '), ...Object.fromEntries(LIMITS.map((key) => [key, text(field[key])])) });
  const parsed = (value) => { if (!clean(value)) return {}; try { const found = JSON.parse(value); return found && typeof found === 'object' && !Array.isArray(found) ? found : null; } catch (_) { return null; } };
  const numeric = (value) => !clean(value) || Number.isFinite(Number(value));
  const fieldDoc = (ctx, id) => ctx.doc(`field:${id}`, () => ({
    value:editing(fieldsOf(ctx).find((one) => idOf(one) === id)),
    before(draft, path){
      if (path === 'type') { if (draft.type === 'formula') draft.read_only = true; }
      const at = /^options\.(\d+)\.label$/.exec(path);
      // A choice keeps the value answers were saved with; one that was never saved is named by its value.
      if (at && draft.options[at[1]]?.fresh) delete draft.options[at[1]].value;
    },
    valid(value){
      const path = F().normalizePath(value.key, '');
      if (!clean(value.label)) return t('conf_field_name_needed', 'A field needs a name.');
      if (!path) return t('conf_key_needed', 'A field needs a key.');
      if (fieldsOf(ctx).some((one) => idOf(one) !== value.was && idOf(one) === `${value.kind}:${path}`)) return t('conf_key_taken', 'Another field already uses that key.');
      if (!LIMITS.every((key) => numeric(value[key]))) return t('conf_number_wrong', 'Enter a number, or nothing for no limit.');
      if (is(SHAPED, value.type) && !parsed(value.shape)) return t('conf_shape_wrong', 'That is not valid JSON.');
      return '';
    },
    async write(value){
      const { was, kind, shape, worked, scope_names, ...field } = value, path = field.builtin ? field.key : F().normalizePath(field.key), old = was;
      const next = F().normalizeDefinition({
        ...field, key:path, path, entity:kind, schema:is(SHAPED, field.type) ? parsed(shape) : field.schema, scopes:scope_names.split(','), calculation:worked ? field.calculation : null,
        options:array(field.options).filter((one) => clean(one.label)).map((one) => ({ label:clean(one.label), value:clean(one.value) || clean(one.label), color:one.color || '' }))
      });
      await putFields(ctx, (all) => {
        if (!all.some((one) => idOf(one) === old)) throw new Error(t('conf_field_gone', 'Someone else deleted this field.'));
        return all.map((one) => idOf(one) === old ? { ...next, id:one.id } : one);
      });
      const now = idOf(next);
      if (now !== old) ctx.at(now);
      return { was:now, key:path, path };
    }
  }));

  function drawFields(ctx){
    const line = (field) => {
      const type = typeOf(field.type);
      return `<div class="fmst-row fmas-ordered">${grip()}<button type="button" class="fmas-open" data-go="custom_fields|${esc(idOf(field))}"><span class="fmst-row-icon">${fa(type.icon)}</span><span class="fmst-row-text"><b>${esc(field.label)}</b><small>${esc(type.label)}</small></span>${field.enabled === false ? chip(t('conf_off', 'Off')) : ''}<span class="fmst-go">${fa('fa-chevron-right')}</span></button></div>`;
    };
    const of = (owner) => fieldsOf(ctx).filter((one) => (one.entity || 'project') === owner);
    return {
      html:OWNERS().map(([owner, title]) => group(title, `<div data-fields="${owner}">${of(owner).map(line).join('')}</div>${adder(t('conf_new_field', 'New field'))}`, { attrs:`data-owner="${owner}"` })).join(''),
      ready(view){
        for (const list of view.querySelectorAll('[data-fields]')) {
          const owner = list.dataset.fields;
          sortable(list, async (from, to) => {
            const order = shift(of(owner), from, to).map(idOf);
            ctx.say('saving');
            try { await putFields(ctx, (all) => { const mine = all.filter((one) => one.entity === owner).sort((a, b) => order.indexOf(idOf(a)) - order.indexOf(idOf(b))); return all.map((one) => one.entity === owner ? mine.shift() : one).map((one, index) => ({ ...one, order:index })); }); ctx.say('saved'); }
            catch (error) { ctx.say('failed', error?.message); }
            ctx.refresh();
          });
        }
        onAdd(view, async (label, form) => {
          const entity = form.closest('[data-owner]').dataset.owner, base = F().normalizePath(label, 'field');
          let key = base, next = 2;
          ctx.say('saving');
          try {
            await putFields(ctx, (all) => { while (all.some((one) => idOf(one) === `${entity}:${key}`)) key = `${base}_${next++}`; return [...all, F().normalizeDefinition({ entity, label, key, type:'text', show_in_overview:true, order:all.length }, all.length)]; });
            ctx.say('saved'); ctx.go('custom_fields', `${entity}:${key}`);
          } catch (error) { ctx.say('failed', error?.message); }
        });
      }
    };
  }

  function drawField(ctx, id){
    const which = fieldDoc(ctx, id), field = which.get(), locked = !!field.builtin, managed = typeOf(field.type).managed, own = field.kind === 'organization';
    const types = F().TYPE_CATALOG.filter((one) => !one.managed || one.value === field.type).map((one) => ({ id:one.value, label:one.label, icon:one.icon }));
    const fixed = (words, icon = '') => `<span class="fmst-value">${icon ? `${fa(icon)} ` : ''}${esc(words)}</span>`;
    const choice = (one, index) => `<div class="fmst-row fmas-item">${grip()}${input(`options.${index}.label`, { label:t('conf_choice', 'Choice'), attrs:'data-needed maxlength="200"' })}<button type="button" class="fmst-x" data-act="unchoose" data-index="${index}" aria-label="${esc(t('remove', 'Remove'))}">${fa('fa-xmark')}</button></div>`;
    const limit = (path, label, more = {}) => row({ label, control:input(path, { label, placeholder:'–', width:'132px', attrs:'inputmode="decimal" style="text-align:right"', ...more }) });
    const show = { project:t('conf_show_project', 'Show in project details'), contact:t('conf_show_contact', 'Show in contact details'), user:t('conf_show_user', 'Show in user details') };
    return {
      title:field.label,
      html:`<div data-doc="field:${esc(id)}" data-field>
        ${group('', `${row({ label:t('conf_name', 'Name'), control:input('label', { label:t('conf_name', 'Name'), attrs:'data-needed maxlength="160"' }) })}
          ${row({ label:t('conf_type', 'Answer'), control:locked || managed ? fixed(typeOf(field.type).label, typeOf(field.type).icon) : pick('type', types, { label:t('conf_type', 'Answer') }) })}
          ${locked ? '' : row({ label:t('conf_used_on', 'Used on'), control:pick('kind', OWNERS().map(([value, label, icon]) => ({ id:value, label, icon })), { label:t('conf_used_on', 'Used on') }) })}
          ${row({ label:t('conf_hint', 'Hint'), control:input('description', { label:t('conf_hint', 'Hint') }) })}
          ${row({ label:t('conf_example', 'Example answer'), control:input('placeholder', { label:t('conf_example', 'Example answer') }) })}`)}
        ${own ? group(t('conf_value', 'Value'), '<div class="fmst-block fmas-embed" data-value></div>') : ''}
        ${fold(`type=${CHOICES}`, group(t('conf_choices', 'Choices'), `<div data-choices>${array(field.options).map(choice).join('')}</div>${adder(t('conf_new_choice', 'New choice'), { max:200 })}`))}
        ${fold('type=formula', group(t('conf_formula', 'Formula'), `<div class="fmst-block">${words('formula', { label:t('conf_formula', 'Formula'), placeholder:'{{labor_hours}} * {{hourly_rate}}', max:4000 })}${button(t('conf_formula_add', 'Add a field'), 'data-act="operand"', { icon:'fa-plus' })}</div>`))}
        ${fold(`type=${NUMBERS}`, group(t('conf_limits', 'Limits'), `${limit('min', t('conf_min', 'Lowest'))}${limit('max', t('conf_max', 'Highest'))}${limit('step', t('conf_step', 'Step'))}
          ${fold('type=currency', row({ label:t('conf_currency', 'Currency'), control:pick('currency', [...new Set([field.currency || 'USD', 'USD', 'CAD', 'EUR', 'GBP', 'AUD'])].map((one) => ({ id:one, label:one })), { label:t('conf_currency', 'Currency') }) }))}`, { attrs:'data-flat' }))}
        ${fold(`type=${SHAPED}`, group(t('conf_shape', 'Shape'), `<div class="fmst-block">${words('shape', { label:t('conf_shape', 'Shape'), placeholder:'{"properties":{"count":{"type":"integer"}},"required":["count"]}', max:20000 })}</div>`, { tip:t('conf_shape_tip', 'A JSON Schema of what is inside') }))}
        ${managed || locked ? '' : group('', `${toggle('worked', t('conf_worked', 'Filled in from other data'), { icon:'fa-calculator' })}${fold('worked', '<div class="fmst-block fmas-embed" data-sums></div>')}`)}
        ${group(t('conf_behaves', 'How it works'), `${own ? '' : fold('!background_only', toggle('show_in_overview', show[field.kind] || show.project))}
          ${fold('kind=project', toggle('show_in_scope', t('conf_show_scope', 'Show beside the measurements')))}
          ${toggle('required', t('conf_required', 'An answer is needed'))}
          ${fold('!type=formula|platform_phone', toggle('read_only', t('conf_read_only', 'Nobody types in it')))}
          ${fold(`type=${SUMS}`, toggle('formula_available', t('conf_in_sums', 'Can be used in formulas'), { tip:field.formula_key }))}
          ${toggle('background_only', t('conf_background', 'Kept but never shown'))}
          ${locked ? '' : toggle('enabled', t('conf_enabled', 'In use'), { tip:t('conf_enabled_tip', 'Off hides it. What was answered is kept.') })}`, { attrs:'data-flat' })}
        <section class="fmst-group" data-flat><div class="fmst-card"><button type="button" class="fmst-row" data-act="more" aria-expanded="${!!ctx.data.more}"><span class="fmst-row-text"><b>${esc(t('conf_advanced', 'Advanced'))}</b></span><span class="fmst-go">${fa('fa-chevron-down')}</span></button><div class="fmst-fold${ctx.data.more ? ' open' : ''}"${ctx.data.more ? '' : ' inert'}><div>
          ${locked ? row({ label:t('conf_key', 'Key'), control:fixed(field.key) }) : row({ label:t('conf_key', 'Key'), tip:t('conf_key_tip', 'What formulas and connections call it. Answers already given stay under the old one.'), control:`<span class="fmst-input"><input type="text" data-key value="${esc(field.key)}" aria-label="${esc(t('conf_key', 'Key'))}" autocomplete="off" spellcheck="false"></span>` })}
          ${row({ label:t('conf_width', 'Width'), control:seg('layout', [['half', t('conf_half', 'Half')], ['full', t('conf_full', 'Full')]], t('conf_width', 'Width')) })}
          ${fold('kind=project', `${row({ label:t('conf_scopes', 'Project scopes'), control:seg('scope_mode', [['all', t('conf_scopes_all', 'All')], ['selected', t('conf_scopes_some', 'Some')]], t('conf_scopes', 'Project scopes')) })}${fold('scope_mode=selected', row({ label:t('conf_scopes_which', 'Which ones'), control:input('scope_names', { label:t('conf_scopes_which', 'Which ones'), placeholder:'roofing, siding' }) }))}`)}
          ${fold('type=text|multiline|email|phone|url', `${limit('min_length', t('conf_shortest', 'Fewest characters'))}${limit('max_length', t('conf_longest', 'Most characters'))}${row({ label:t('conf_pattern', 'Has to match'), tip:t('conf_pattern_tip', 'A regular expression'), control:input('pattern', { label:t('conf_pattern', 'Has to match'), attrs:'spellcheck="false"' }) })}`)}
          ${toggle('private', t('conf_private', 'Private'), { tip:t('conf_private_tip', 'Only people who may change company settings read it, unless a permission is named below.') })}
          ${row({ label:t('conf_read', 'Permission to read'), control:input('read_permission', { label:t('conf_read', 'Permission to read'), attrs:'spellcheck="false"' }) })}
          ${row({ label:t('conf_write', 'Permission to change'), control:input('write_permission', { label:t('conf_write', 'Permission to change'), attrs:'spellcheck="false"' }) })}
        </div></div></div></section>
        ${group(t('conf_preview', 'Preview'), '<div class="fmst-block fmas-embed" data-look inert></div>')}
        ${locked || managed ? '' : `<div class="fmst-foot">${button(t('conf_delete', 'Delete field'), 'data-act="delete"', { tone:'danger' })}</div>`}</div>`,
      ready(view){
        look(which, view); void sums(ctx, which, view);
        if (own) F().mountOrganizationValues(view.querySelector('[data-value]'), { orgId:ctx.org, branchId:ctx.branch, fieldPath:field.path });
        const choices = view.querySelector('[data-choices]');
        sortable(choices, (from, to) => { which.set('options', shift(array(which.get('options')), from, to)); ctx.refresh(); });
        onAdd(view, (label) => { if (!array(which.get('options')).some((one) => clean(one.label).toLowerCase() === label.toLowerCase())) which.set('options', [...array(which.get('options')), { label, value:label, color:'' }]); ctx.refresh(); });
        // A key is changed once it is whole: every letter would otherwise be a key of its own.
        view.querySelector('[data-key]')?.addEventListener('change', (event) => { const next = F().normalizePath(event.target.value, ''); if (!next) { event.target.value = which.get('key'); return; } event.target.value = next; if (next !== which.get('key')) which.set('key', next); });
      }
    };
  }
  /** The field as people will see it. */
  function look(which, view){
    const place = view.querySelector('[data-look]'), field = which.get();
    if (place) place.innerHTML = `<label class="fmas-look"><b>${esc(field.label)}${field.required ? ' *' : ''}</b>${F().inputHtml({ ...field, schema:parsed(field.shape) || {} }, field.default_value)}</label>`;
  }
  /** What fills the field in: the same editor of declared data the quick details use, read once it is asked for. */
  async function sums(ctx, which, view){
    const place = view.querySelector('[data-sums]');
    if (!place || !which.get('worked') || place.dataset.on) return;
    place.dataset.on = '1'; place.innerHTML = `<span class="fmst-value">${esc(t('conf_loading', 'Loading…'))}</span>`;
    try {
      await files('/libraries/priority-fields/priority-fields.js');
      const kind = which.get('kind'), { entries } = await ctx.read(`declared:${kind}`, () => root.FirstMatePriorityFields.catalog(ctx.org, ctx.branch, kind));
      if (!place.isConnected) return;
      const editor = root.FirstMatePriorityFields.calculationEditor(place, entries, which.get('calculation') || undefined), put = () => which.set('calculation', editor.get(), { soon:true });
      if (!which.get('calculation')) put();
      // Its own buttons add and remove what it is worked out from, after this click.
      for (const type of ['change', 'click']) place.addEventListener(type, (event) => { event.stopPropagation(); if (type === 'change' || event.target.closest('button')) setTimeout(() => { const next = editor.get(); if (JSON.stringify(next) !== JSON.stringify(which.get('calculation'))) put(); }); });
    } catch (error) { delete place.dataset.on; place.innerHTML = `<span class="fmst-value">${esc(clean(error?.message) || t('conf_not_loaded', 'This could not be loaded.'))}</span>`; }
  }
  S.define({
    id:'custom_fields', icon:'fa-table-list', title:() => t('conf_fields', 'Custom fields'), find:'custom fields extra information project contact user company organization dropdown choices formula calculated required',
    allowed:(ctx) => company() && ctx.can('platform.custom_fields'), load:loadFields,
    draw(ctx, page){ return page && fieldsOf(ctx).some((one) => idOf(one) === page) ? drawField(ctx, page) : drawFields(ctx); },
    changed(ctx, which, path, view){
      if (!view.querySelector('[data-field]')) return;
      if (path === 'label') view.closest('.fmst').querySelector('[data-title]').textContent = which.get('label');
      if (path === 'kind') { ctx.fresh('fields'); void which.flush().then(() => ctx.refresh()); return; }
      if (path === 'worked') void sums(ctx, which, view);
      look(which, view);
    },
    act(ctx, act, hit, view){
      const which = ctx.docOf(hit);
      if (act === 'more') { const open = hit.getAttribute('aria-expanded') !== 'true'; ctx.data.more = open; hit.setAttribute('aria-expanded', String(open)); hit.nextElementSibling.classList.toggle('open', open); hit.nextElementSibling.inert = !open; return; }
      if (act === 'unchoose') { which.set('options', array(which.get('options')).filter((one, index) => index !== Number(hit.dataset.index))); ctx.refresh(); return; }
      if (act === 'operand') {
        const me = which.get('was'), all = fieldsOf(ctx).filter((one) => one.entity === which.get('kind') && is(SUMS, one.type) && idOf(one) !== me);
        if (!all.length) { ctx.say('wait', t('conf_no_numbers', 'There are no other number fields yet.')); return; }
        menu(hit, all.map((one) => ({ id:one.path || one.key, label:one.label, icon:typeOf(one.type).icon })), (item) => { const now = clean(which.get('formula')); which.set('formula', `${now}${now ? ' ' : ''}{{${item.id}}}`); ctx.fill(view); });
        return;
      }
      if (act === 'delete') ctx.confirm(hit, t('conf_delete_sure', 'Delete it? Answers are kept, but hidden'), async () => {
        const id = which.get('was');
        ctx.say('saving');
        try { await which.flush(); await putFields(ctx, (all) => all.filter((one) => idOf(one) !== id)); ctx.forget(which.id); ctx.say('saved'); ctx.go('custom_fields', ''); }
        catch (error) { ctx.say('failed', error?.message); }
      });
    }
  });

  // ---- What things are called ------------------------------------------------------------------------------------------------

  const L = () => root.PlatformLanguage, W = () => root.PlatformTerminology;
  const FIRST = ['projects', 'contacts', 'workforce', 'work'];
  const mappingsOf = () => clone(object(W().current().mappings));
  const languageOf = (ctx) => ctx.data.locale ||= L().context().locale;
  /** The words by what they are about, the everyday ones first. A name kept twice is shown where it is kept. */
  function wordGroups(){
    const own = object(mappingsOf().labels), rank = (id) => FIRST.includes(id) ? FIRST.indexOf(id) : FIRST.length;
    return array(W().CATALOG).map((one, index) => {
      const terms = one.terms.filter((term) => !L().canonicalTerm || L().canonicalTerm(`${one.id}.${term.key}`) === `${one.id}.${term.key}`);
      // The names of roles and kinds of event a company added are its own.
      if (['roles', 'event_types'].includes(one.id)) for (const [key, label] of Object.entries(object(own[one.id]))) if (!terms.some((term) => term.key === key)) terms.push({ key, label, kind:'entity' });
      return { ...one, index, terms };
    }).filter((one) => one.terms.length).sort((a, b) => rank(a.id) - rank(b.id) || a.index - b.index);
  }
  const wordsDoc = (ctx) => { const at = languageOf(ctx); return ctx.doc(`words:${at}`, () => {
    let known = object(object(mappingsOf().localized_labels)[at]);
    return {
      value:{ labels:clone(known) },
      async write(value){
        const now = await stored(ctx, 'variable_mappings'), labels = clone(object(object(now.localized_labels)[at]));
        for (const [space, all] of Object.entries(value.labels)) for (const [key, word] of Object.entries(object(all))) {
          const next = clean(word);
          if (next === clean(known[space]?.[key])) continue;
          labels[space] = { ...object(labels[space]), [key]:next };
        }
        await root.PlatformAPI.branchModules.save(ctx.org, ctx.branch, 'variable_mappings', { ...now, schema_version:1, localized_labels:{ ...object(now.localized_labels), [at]:labels } }, { kind:'branch_variable_mappings', source:'company_settings_terminology' });
        known = clone(labels);
        await W().refresh(ctx.org, ctx.branch);
        tell('fm:branch-module:updated', { moduleId:'variable_mappings' }); tell('fm:calendar:refresh');
        ctx.options.onWords?.();
        ctx.data.shown?.();
        return null;
      }
    };
  }); };
  const KIND = () => ({ navigation:t('conf_word_tab', 'Tab'), view:t('conf_word_page', 'Page'), status:t('conf_word_status', 'Status'), action:t('conf_word_button', 'Button') });
  const wordRow = (space, term, where = '') => row({ label:term.label, note:[where, KIND()[term.kind]].filter(Boolean).join(' · '), attrs:`data-word="${esc(`${space}.${term.key}`)}"`, control:input(`labels.${space}.${term.key}`, { label:term.label, attrs:'maxlength="160"' }) });
  function drawWords(ctx, page){
    const all = wordGroups(), at = languageOf(ctx), which = wordsDoc(ctx), one = all.find((each) => each.id === page), packs = array(L().supportedLanguages);
    const mine = (space, term) => clean(object(which.get('labels')[space])[term.key]);
    // What an empty field says is what the word is without it: a phrase follows the words in it.
    const follow = (view) => {
      const now = mappingsOf(); now.localized_labels = { ...object(now.localized_labels), [at]:clone(which.get('labels')) };
      const said = L().previewTerminology(at, now);
      for (const place of view.querySelectorAll('[data-word]')) { const field = place.querySelector('input'), id = place.dataset.word; field.placeholder = said.term(id, place.querySelector('b').textContent); }
    };
    const nouns = one ? one.terms.filter((term) => term.kind === 'entity') : [], rest = one ? one.terms.filter((term) => term.kind !== 'entity') : [];
    const changed = one ? [] : all.flatMap((each) => each.terms.filter((term) => mine(each.id, term)).map((term) => wordRow(each.id, term, each.title)));
    return {
      title:one ? one.title : t('conf_words', 'Terminology'),
      tools:packs.length > 1 ? `<button type="button" class="fmst-pick" data-act="language" aria-label="${esc(t('conf_words_language', 'Language'))}">${fa('fa-globe')}<span>${esc(packs.find((pack) => pack.code === at)?.label || at)}</span>${fa('fa-chevron-down')}</button>` : '',
      html:`<div data-doc="words:${esc(at)}">${one ? `${nouns.length ? group('', nouns.map((term) => wordRow(one.id, term)).join('')) : ''}${rest.length ? group(nouns.length ? t('conf_words_places', 'Tabs, pages and buttons') : '', rest.map((term) => wordRow(one.id, term)).join('')) : ''}`
        : `<label class="fmst-input fmas-find">${fa('fa-magnifying-glass')}<input type="search" data-find placeholder="${esc(t('conf_words_find', 'Find a word'))}" aria-label="${esc(t('conf_words_find', 'Find a word'))}"></label><div data-found hidden></div>
          <div data-all>${changed.length ? group(t('conf_words_changed', 'Changed'), changed.join('')) : ''}${group(changed.length ? t('conf_words_all', 'All words') : '', all.map((each) => row({ tag:'button', attrs:`data-go="terminology|${esc(each.id)}"`, label:each.title, control:`<span class="fmst-value">${count(each.terms.length)}</span>`, chevron:true })).join(''))}</div>`}</div>`,
      ready(view){
        follow(view);
        ctx.data.shown = () => { if (view.isConnected) follow(view); };
        view.addEventListener('input', (event) => {
          if (event.target.dataset.find === undefined) return;
          event.stopPropagation();
          const say = clean(event.target.value).toLowerCase(), found = view.querySelector('[data-found]');
          view.querySelector('[data-all]').hidden = !!say; found.hidden = !say;
          const hits = say ? all.flatMap((each) => each.terms.filter((term) => `${term.label} ${mine(each.id, term)}`.toLowerCase().includes(say)).map((term) => wordRow(each.id, term, each.title))).slice(0, 60) : [];
          found.innerHTML = !say ? '' : hits.length ? group('', hits.join('')) : empty('fa-magnifying-glass', t('conf_words_none', 'No such word'));
          ctx.fill(found); follow(found);
        });
      }
    };
  }
  S.define({
    id:'terminology', icon:'fa-language', title:() => t('conf_words', 'Terminology'), find:'terminology wording rename labels what things are called names translate language project customer crew',
    allowed:(ctx) => company() && ctx.can('platform.terminology_settings'),
    load:(ctx) => ctx.read('words', () => Promise.all([W().load(ctx.org, ctx.branch, { refresh:true }), W().ready?.()])),
    draw:drawWords,
    act(ctx, act, hit){ if (act === 'language') menu(hit, array(L().supportedLanguages).map((pack) => ({ id:pack.code, label:pack.label, on:pack.code === languageOf(ctx) })), (item) => { ctx.data.locale = item.id; ctx.refresh(); }, { search:true }); }
  });

  // ---- Projects --------------------------------------------------------------------------------------------------------------

  const MODES = ['all_contacts', 'customer_name', 'address', 'manual'], PARTY = ['on', 'small_only', 'off'];
  const projectShape = (from) => ({ title_mode:MODES.includes(from.title_mode) ? from.title_mode : 'all_contacts', default_project_tray:String(from.default_project_tray ?? 'notes'), celebrations_mode:PARTY.includes(from.celebrations_mode || from.celebrations?.mode) ? from.celebrations_mode || from.celebrations.mode : 'on' });
  const loadProjects = async (ctx) => { ctx.data.projects = await ctx.read('projects', () => stored(ctx, 'project_configuration')); };
  const projectDoc = (ctx) => ctx.doc('projects', () => {
    let known = projectShape(ctx.data.projects);
    return {
      value:clone(known),
      async write(value){
        const now = await stored(ctx, 'project_configuration'), next = { ...now, ...projectShape(now) };
        for (const key of Object.keys(value)) if (value[key] !== known[key]) next[key] = value[key];
        await root.PlatformAPI.branchModules.save(ctx.org, ctx.branch, 'project_configuration', next, { kind:'branch_project_configuration', source:'project_settings' });
        known = projectShape(next); ctx.data.projects = next;
        root.PlatformCelebrations?.configure?.({ mode:known.celebrations_mode });
        tell('fm:project-config:updated', next);
        return known;
      }
    };
  });
  const quickShared = { get lib(){ return root.FirstMatePriorityFields; } };
  /** The details under a project's name. Nothing is stored until one is changed: until then it is what a project shows. */
  const loadQuick = async (ctx) => {
    await files('/libraries/priority-fields/priority-fields.js');
    const [declared, own] = await Promise.all([ctx.read('declared:project', () => quickShared.lib.catalog(ctx.org, ctx.branch, 'project')), ctx.read('quick', () => stored(ctx, 'priority_fields'))]);
    ctx.data.declared = array(declared.entries);
    const kept = object(own.entities).project, legacy = array(ctx.data.projects?.priority_fields);
    ctx.data.quick = quickShared.lib.normalize({ ...ctx.data.projects, ...(Array.isArray(kept) ? { priority_fields:kept } : legacy.length ? { priority_fields:legacy } : {}) }, array(declared.definitions), 'project');
  };
  const quickDoc = (ctx) => ctx.doc('quick', () => ({
    value:{ list:clone(ctx.data.quick) },
    valid:(value) => value.list.every((one) => clean(one.label)) ? '' : t('conf_quick_needed', 'A detail needs a name.'),
    async write(value){
      const now = await stored(ctx, 'priority_fields');
      await root.PlatformAPI.branchModules.save(ctx.org, ctx.branch, 'priority_fields', { ...now, entities:{ ...object(now.entities), project:value.list } }, { kind:'priority_fields', source:'priority_fields' });
      ctx.fresh('quick');
      tell('fm:priority-fields:updated', { orgId:ctx.org, branchId:ctx.branch, entity:'project' });
      return null;
    }
  }));
  /** How a work order is confirmed (docs/architecture/closeout.md); null where there is nothing to set. */
  const loadConfirming = (ctx) => ctx.can('platform.materials') ? ctx.read('confirming', () => root.PlatformAPI.publication.read(ctx.org, { provider:'labor-completion', export:'settings', target:{ scope:'organization', organizationId:ctx.org } }).then((result) => { ctx.data.confirming = !result?.status || result.status === 'ready' ? object(result?.value ?? result) : null; return true; }).catch(() => { ctx.data.confirming = null; return true; })) : null;
  const confirmingDoc = (ctx) => ctx.doc('confirming', () => ({
    value:{ method:ctx.data.confirming.method, revision:Number(ctx.data.confirming.revision) || 0 },
    write:async (value) => { const done = await root.FirstMateAppSettings.save({ org:ctx.org }, 'labor-completion.settings.save', { method:value.method, expected_revision:value.revision }); return { method:done.method, revision:Number(done.revision) || 0 }; },
    read:async () => { ctx.fresh('confirming'); await loadConfirming(ctx); return { method:ctx.data.confirming.method, revision:Number(ctx.data.confirming.revision) || 0 }; }
  }));

  function drawProjects(ctx){
    projectDoc(ctx);
    const which = quickDoc(ctx), list = array(which.get('list')), trays = [{ id:'off', label:t('conf_tray_none', 'None'), icon:'fa-ban' }, ...array(root.FirstMateProjectTrays?.definitions?.()).map(({ id, label, icon }) => ({ id, label, icon }))];
    const names = [['all_contacts', t('conf_title_all', 'All contacts'), 'fa-user-group'], ['customer_name', t('conf_title_main', 'Main contact'), 'fa-user'], ['address', t('conf_title_address', 'Address'), 'fa-location-dot'], ['manual', t('conf_title_typed', 'Typed by hand'), 'fa-pen']];
    if (ctx.data.confirming?.method) confirmingDoc(ctx);
    return {
      html:`<div data-doc="projects">${group('', `${row({ icon:'fa-heading', label:t('conf_title', 'Named after'), tip:t('conf_title_tip', 'With no contact, a project is named after its address, and the other way around.'), control:pick('title_mode', names.map(([id, label, icon]) => ({ id, label, icon })), { label:t('conf_title', 'Named after') }) })}
          ${row({ icon:'fa-window-maximize', label:t('conf_tray', 'Open beside a project'), control:pick('default_project_tray', trays, { label:t('conf_tray', 'Open beside a project') }) })}`)}</div>
        ${group(t('conf_quick', 'Under the name'), `<div data-quick>${list.map((one) => `<div class="fmst-row fmas-ordered">${grip()}<button type="button" class="fmas-open" data-go="projects|quick:${esc(one.id)}"><span class="fmst-row-icon">${fa(/^fa-[a-z0-9-]+$/.test(one.icon || '') ? one.icon : 'fa-tag')}</span><span class="fmst-row-text"><b>${esc(one.label)}</b></span><span class="fmst-go">${fa('fa-chevron-right')}</span></button></div>`).join('')}</div>${list.length < 32 ? `<div class="fmst-block">${button(t('conf_quick_add', 'Add a detail'), 'data-act="quick"', { icon:'fa-plus' })}</div>` : ''}`)}
        ${ctx.data.confirming?.method ? `<div data-doc="confirming">${group(t('conf_orders', 'Work orders'), row({ icon:'fa-clipboard-check', label:t('conf_confirm', 'Confirmed'), tip:t('conf_confirm_tip', 'What is pressed before the work on it is paid out'), control:seg('method', [['approve', t('conf_confirm_once', 'All at once')], ['select_all', t('conf_confirm_picked', 'Ticked lines')], ['each', t('conf_confirm_each', 'Line by line')]], t('conf_confirm', 'Confirmed')) }))}</div>` : ''}`,
      ready(view){ sortable(view.querySelector('[data-quick]'), (from, to) => { which.set('list', shift(array(which.get('list')), from, to)); ctx.refresh(); }); }
    };
  }
  const declaredOf = (ctx, source) => ctx.data.declared.find((one) => one.source.provider === source?.provider && one.source.export === source?.export && clean(one.source.path) === clean(source?.path));
  function drawQuick(ctx, at){
    const which = quickDoc(ctx), one = which.get('list')[at], path = (key) => `list.${at}.${key}`, from = declaredOf(ctx, one.source);
    const formats = [['text', t('conf_as_text', 'Text')], ['number', t('conf_as_number', 'Number')], ['currency', t('conf_as_money', 'Money')], ['date', t('conf_as_date', 'Date')], ['json', t('conf_as_data', 'Data')]];
    return {
      title:one.label,
      html:`<div data-doc="quick" data-at="${at}">${group('', `${row({ label:t('conf_name', 'Name'), control:input(path('label'), { label:t('conf_name', 'Name'), attrs:'data-needed maxlength="160"' }) })}
          ${row({ label:t('conf_from', 'Shows'), control:`<button type="button" class="fmst-pick" data-act="source" aria-label="${esc(t('conf_from', 'Shows'))}"><span>${esc(from?.label || t('conf_from_other', 'Something else'))}</span>${fa('fa-chevron-down')}</button>` })}
          ${row({ label:t('conf_as', 'Shown as'), control:pick(path('format'), formats.map(([id, label]) => ({ id, label })), { label:t('conf_as', 'Shown as') }) })}
          ${fold(`${path('format')}=currency`, row({ label:t('conf_currency', 'Currency'), control:pick(path('currency'), [...new Set([one.currency || 'USD', 'USD', 'CAD', 'EUR', 'GBP', 'AUD'])].map((each) => ({ id:each, label:each })), { label:t('conf_currency', 'Currency') }) }))}
          ${row({ label:t('conf_when_empty', 'With no value'), control:seg(path('empty'), [['hide', t('conf_hide', 'Hide')], ['show', t('conf_show', 'Show')]], t('conf_when_empty', 'With no value')) })}`, { attrs:'data-flat' })}
        <div class="fmst-foot">${button(t('conf_quick_remove', 'Remove detail'), 'data-act="unquick"', { tone:'danger' })}</div></div>`
    };
  }
  S.define({
    id:'projects', icon:'fa-house', title:() => t('conf_projects', 'Projects'), find:'project title name header details pills tray notes default work order confirm completion priority fields',
    allowed:company, async load(ctx){ await loadProjects(ctx); await Promise.all([loadQuick(ctx), loadConfirming(ctx)]); },
    draw(ctx, page){ const at = page.startsWith('quick:') ? array(quickDoc(ctx).get('list')).findIndex((one) => `quick:${one.id}` === page) : -1; return at >= 0 ? drawQuick(ctx, at) : drawProjects(ctx); },
    changed(ctx, which, path, view){ if (which.id === 'quick' && path.endsWith('.label')) view.closest('.fmst').querySelector('[data-title]').textContent = which.get(path); },
    act(ctx, act, hit){
      const which = quickDoc(ctx), list = array(which.get('list'));
      if (act === 'unquick') { const at = Number(hit.closest('[data-at]').dataset.at); which.set('list', list.filter((one, index) => index !== at)); ctx.go('projects', ''); return; }
      if (act === 'source') {
        const at = Number(hit.closest('[data-at]').dataset.at), now = declaredOf(ctx, list[at].source);
        menu(hit, ctx.data.declared.map((one) => ({ id:one.id, label:one.label, icon:one.icon || 'fa-tag', on:one === now })), (item) => { const one = ctx.data.declared.find((each) => each.id === item.id); which.set(`list.${at}`, { ...list[at], source:clone(one.source), format:one.format || 'text', icon:one.icon || 'fa-tag' }); ctx.refresh(); }, { search:true });
        return;
      }
      menu(hit, ctx.data.declared.filter((one) => !list.some((have) => have.id === one.id)).map((one) => ({ id:one.id, label:one.label, icon:one.icon || 'fa-tag' })), (item) => {
        const one = ctx.data.declared.find((each) => each.id === item.id);
        // Its own name, without the name of the app it is read from.
        which.set('list', [...list, { id:one.id, label:clean(one.label.split(' · ').at(-1)), source:clone(one.source), format:one.format || 'text', currency:one.currency || 'USD', icon:one.icon || 'fa-tag', empty:'hide' }]);
        ctx.refresh();
      }, { search:true });
    }
  });

  // ---- Celebrations and insights ---------------------------------------------------------------------------------------------

  const loadInsights = async (ctx) => { const now = await ctx.read('insights', () => stored(ctx, 'insights_settings')); ctx.data.insights = { enabled:now.enabled !== false, agent_enabled:now.agent_enabled === true }; };
  S.define({
    id:'extras', icon:'fa-wand-magic-sparkles', title:() => t('conf_extras', 'Celebrations and insights'), find:'celebrations sounds confetti ding party insights recommendations tips',
    allowed:company, load:(ctx) => Promise.all([loadProjects(ctx), loadInsights(ctx)]),
    draw(ctx){
      projectDoc(ctx);
      ctx.doc('insights', () => ({ value:clone(ctx.data.insights), write:async (value) => {
        const next = { enabled:value.enabled, agent_enabled:value.enabled && value.agent_enabled };
        if (root.FirstMateInsights?.setSettings) { root.FirstMateInsights.configure?.({ orgId:ctx.org, branchId:ctx.branch, loadPreferences:false }); await root.FirstMateInsights.setSettings(next, { persist:true }); }
        else await root.PlatformAPI.branchModules.save(ctx.org, ctx.branch, 'insights_settings', next, { kind:'branch_insights_settings', source:'insights_settings' });
        return next;
      } }));
      return `<div data-doc="projects">${group(t('conf_party', 'Celebrations'), `${row({ icon:'fa-champagne-glasses', label:t('conf_party_on', 'Sounds and effects'), control:seg('celebrations_mode', [['on', t('conf_party_all', 'All')], ['small_only', t('conf_party_small', 'Small only')], ['off', t('conf_off', 'Off')]], t('conf_party_on', 'Sounds and effects')) })}
          ${fold('celebrations_mode=on|small_only', row({ label:t('conf_party_try', 'Try one'), control:`${button(t('conf_party_try_small', 'Small'), 'data-act="small"')}${fold('celebrations_mode=on', button(t('conf_party_try_large', 'Large'), 'data-act="large"'))}` }))}`)}</div>
        <div data-doc="insights">${group(t('conf_insights', 'Insights'), `${toggle('enabled', t('conf_insights_on', 'Recommendations'), { icon:'fa-lightbulb', tip:t('conf_insights_tip', 'A small mark beside what a recommendation is about') })}${fold('enabled', toggle('agent_enabled', t('conf_insights_ask', 'Questions can be asked in one')))}`)}</div>`;
    },
    act(ctx, act){ root.PlatformCelebrations?.[act]?.({ force:true, text:act === 'large' ? t('conf_party_large_words', 'A large celebration') : t('conf_party_small_words', 'A small celebration') }); }
  });
  root.FirstMateConfigurationSettings = S;
})(window);

/* public/libraries/apps/materials/settings-pages.js
 *
 * Material calculations and resource categories, on the settings kit (libraries/settings-kit, docs/architecture/settings.md):
 * one set of pages for Settings › Material calculations and the gear on a project's Operations tab, which adds the pages of
 * settings-operations.js (price book, suppliers, equipment, crews). materials/settings.js opens that window.
 *
 *   Calculations   what a roof needs, worked out from its measurement report alone, for a project no document has defined yet
 *                  (public/v1/materials/measurement-defaults.ts; Settings › Reports shows this one page too). A material is a
 *                  row that opens into its own page. What this page does not draw (cases, alternatives, a pitch range) is kept
 *                  as it is and changed in the calculations editor (materials/calculations-editor.js).
 *   Categories     the columns of every project's Materials list.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || K.app('materials')) return;
  const { esc, clean, object, array, clone, fa, row, group, toggle, seg, input, fold, button, empty, menu, sw } = K;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('materials', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const perm = (key) => root.Portal?.util?.hasPerm?.(key) === true;
  function flag(key, name, fallback = false){
    const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
    if (!flags?.current?.()) return fallback;
    return flags.has?.(key, name) === true || flags.value?.(key, name, fallback) === true;
  }
  const num = (value) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
  const amount = (value, digits = 2) => new Intl.NumberFormat(K.locale(), { maximumFractionDigits:digits }).format(num(value));
  const percent = (value) => new Intl.NumberFormat(K.locale(), { style:'percent', maximumFractionDigits:1 }).format(num(value) / 100);

  const S = K.create({ id:'materials', title:() => t('set_calculations_title', 'Material calculations'), icon:'fa-calculator',
    old:{ defaults:'calculations', resource_categories:'categories' } });
  /** A row that opens into a page of its own, with controls beside its words. */
  const opens = (to, label, note, controls = '', icon = '') => `<div class="fmst-row">${icon ? `<span class="fmst-row-icon">${icon.startsWith('<') ? icon : fa(icon)}</span>` : ''}<button type="button" class="fmst-row-text" data-go="${esc(to)}"><b>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ''}</button>${controls}<span class="fmst-go" aria-hidden="true">${fa('fa-chevron-right')}</span></div>`;

  // ---- Calculations: the record -----------------------------------------------------------------------------------------
  const path = (ctx) => `/organizations/${encodeURIComponent(ctx.org)}/measurement-defaults`;
  // A work item's id has dots, which a control's path splits on.
  const under = (id) => String(id).replaceAll('.', '~');
  /*
   * The settings as the page works on them: each material by its key, with its own order, so that a change here goes on top
   * of what someone else saved meanwhile without landing on another material.
   */
  // A third of a square is shown as 0.3333 and still saved as a third while nobody changes it.
  const short = (value) => Math.round(num(value) * 1e4) / 1e4;
  const ruleForm = (rule) => ({ ...rule, waste_kind:rule.waste === 'roof' ? 'roof' : 'fixed', waste:rule.waste === 'roof' ? 5 : num(rule.waste), pack_unit:clean(rule.package?.unit), pack_covers:short(rule.package?.coverage), fixed:num(rule.fixed),
    terms:array(rule.terms).map((term) => ({ ...term, op:term.factor < 0 ? 'less' : 'more', times:Math.abs(num(term.factor)) })) });
  function ruleOf({ waste_kind, pack_unit, pack_covers, fixed, terms, ...rule }, keys){
    const { package:was, ...rest } = rule, unit = clean(pack_unit), covers = num(pack_covers) === short(was?.coverage) ? num(was?.coverage) : num(pack_covers);
    return { ...rest, waste:waste_kind === 'roof' ? 'roof' : num(rule.waste), terms:array(terms).map(({ op, times, ...term }) => ({ ...term, factor:num(times) * (op === 'less' ? -1 : 1) })),
      ...(unit || covers > 0 ? { package:{ unit:unit || 'each', coverage:covers > 0 ? covers : 1 } } : {}), ...(fixed > 0 ? { fixed } : {}),
      // Another product that follows a material that was removed has nothing left to follow.
      ...(rule.alternatives ? { alternatives:array(rule.alternatives).filter((one) => keys.has(one.when?.rule)) } : {}) };
  }
  const form = (settings) => {
    const { materials, labor, ...rest } = clone(settings), { rules, ...more } = materials, { items, ...work } = labor;
    return { materials:more, order:array(rules).map((rule) => rule.key), rules:Object.fromEntries(array(rules).map((rule) => [rule.key, ruleForm(rule)])), labor:work, work:Object.fromEntries(array(items).map((item) => [under(item.item), { ...item, enabled:item.enabled !== false }])), workOrder:array(items).map((item) => item.item), rest };
  };
  const settingsOf = (now) => {
    const keys = new Set(now.order.filter((key) => now.rules[key])), items = [...new Set([...array(now.workOrder), ...Object.keys(now.work).map((id) => id.replaceAll('~', '.'))])];
    return { ...now.rest, materials:{ ...now.materials, rules:[...keys].map((key) => ruleOf(now.rules[key], keys)) }, labor:{ ...now.labor, items:items.filter((id) => now.work[under(id)]).map((id) => ({ ...now.work[under(id)], item:id })) } };
  };
  async function products(ctx){
    try { const answer = await root.PlatformAPI.publication.read(ctx.org, { provider:'materials-inputs', export:'products', target:{ scope:'organization', organizationId:ctx.org } }); return array(answer?.value ?? answer?.result?.value); }
    catch (_) { return []; }
  }
  const load = (ctx) => ctx.read('calculations', async () => {
    const [answer, items] = await Promise.all([root.MaterialsAPI.request(path(ctx)), products(ctx)]);
    ctx.data.calculations = { industry:answer.industry, measurements:array(answer.catalog?.measurements), work:array(answer.catalog?.work_items), products:items, revision:num(answer.revision), settings:answer.settings };
  });
  const calculations = (ctx) => ctx.doc('calculations', () => ({
    value:form(ctx.data.calculations.settings),
    valid(now){
      if (num(now.materials.waste.min_percent) > num(now.materials.waste.max_percent)) return t('set_waste_wrong', 'The lowest waste is above the highest.');
      const bare = Object.values(now.rules).find((rule) => rule && !array(rule.terms).length && !(rule.fixed > 0) && !array(rule.cases).length);
      return bare ? t('set_nothing_measured', '{name}: add a measurement or a number for every roof.', { name:bare.label }) : '';
    },
    async read(){ const answer = await root.MaterialsAPI.request(path(ctx)); ctx.data.calculations.revision = num(answer.revision); return form(answer.settings); },
    async write(now){
      const answer = await root.MaterialsAPI.request(path(ctx), { method:'PUT', body:{ settings:settingsOf(now), expected_revision:ctx.data.calculations.revision } });
      ctx.data.calculations.revision = num(answer.revision);
      return form(answer.settings);
    }
  }));

  // ---- Calculations: in words ---------------------------------------------------------------------------------------------
  const measured = (ctx, id) => ctx.data.calculations.measurements.find((one) => one.id === id);
  const unitOf = (ctx, rule) => measured(ctx, rule.terms?.[0]?.measurement)?.unit || t('set_each', 'each');
  function sentence(ctx, rule){
    const parts = array(rule.terms).map((term, index) => `${term.op === 'less' ? '− ' : index ? '+ ' : ''}${term.times !== 1 ? `${amount(term.times)} × ` : ''}${measured(ctx, term.measurement)?.label || term.measurement}`);
    if (rule.fixed) parts.push(`${parts.length ? '+ ' : ''}${t('set_on_every_roof', '{count} on every roof', { count:amount(rule.fixed) })}`);
    const waste = rule.waste_kind === 'roof' ? t('set_plus_roof_waste', 'roof waste') : rule.waste ? t('set_plus_waste', '{percent} waste', { percent:percent(rule.waste) }) : '';
    return [`${parts.join(' ')}${waste ? ` + ${waste}` : ''}`, array(rule.cases).length ? t('set_changes_with_roof', 'changes with the roof') : ''].filter(Boolean).join(' · ');
  }
  const inBook = (ctx, rule) => ctx.data.calculations.products.find((item) => item.id === rule.product_id)?.name || '';
  const productName = (ctx, rule) => {
    const { products:all } = ctx.data.calculations, found = all.find((item) => item.id === rule.product_id);
    return found ? found.name : rule.product_id && all.length ? t('set_product_gone', 'Not in your price book') : rule.product_type ? t('set_any_of_type', 'Any {type}', { type:rule.product_type }) : '';
  };
  const wasteRange = (now) => `${amount(now.materials.waste.min_percent, 1)}–${percent(now.materials.waste.max_percent)}`;

  // ---- Calculations: the pages --------------------------------------------------------------------------------------------
  function overview(ctx){
    const which = calculations(ctx), now = which.get(), groups = new Map();
    for (const key of now.order) { const rule = now.rules[key]; if (rule) { const name = clean(rule.group) || t('set_other', 'Other'); if (!groups.has(name)) groups.set(name, []); groups.get(name).push([key, rule]); } }
    const line = ([key, rule]) => opens(`calculations|${key}`, rule.label, [inBook(ctx, rule), sentence(ctx, rule)].filter(Boolean).join(' · '), sw(`rules.${key}.enabled`, t('set_include_material', 'Include {name}', { name:rule.label })));
    const work = ctx.data.calculations.work.map((item) => `<button type="button" class="fmst-choice" data-act="work" data-item="${esc(item.id)}" aria-pressed="${now.work[under(item.id)]?.enabled === true}"${item.description ? ` title="${esc(item.description)}"` : ''}>${esc(item.label)}</button>`).join('');
    return { html:`<div data-doc="calculations">
      ${group('', `${toggle('materials.enabled', t('set_materials', 'Materials from the roof report'), { icon:'fa-boxes-stacked', attrs:`title="${esc(t('set_materials_tip', 'For a project with no signed document. A signed document always decides its own materials.'))}"` })}${fold('materials.enabled', opens('calculations|roof-waste', t('set_roof_waste', 'Roof waste'), '', `<span class="fmst-value">${esc(wasteRange(now))}</span>`))}`)}
      ${fold('materials.enabled', [...groups].map(([name, rules]) => group(name, rules.map(line).join(''))).join(''))}
      ${group('', `${toggle('labor.enabled', t('set_labor', 'Labor from the roof report'), { icon:'fa-helmet-safety', attrs:`title="${esc(t('set_labor_tip', 'The work each job includes. What it pays is on the pay sheets.'))}"` })}${fold('labor.enabled', `<div class="fmst-block fmst-inline wrap" role="group" aria-label="${esc(t('set_labor', 'Labor from the roof report'))}">${work}</div>`)}`)}
      <div class="fmst-foot">${button(t('set_open_editor', 'Open the calculations editor'), 'data-act="editor"', { icon:'fa-up-right-and-down-left-from-center', tone:'quiet' })}${button(t('set_reset', 'Reset to defaults'), 'data-act="reset"', { icon:'fa-rotate-left', tone:'quiet' })}</div></div>`,
      tools:button(t('set_add_material', 'Add material'), 'data-act="add"', { icon:'fa-plus' }) };
  }
  function waste(ctx){
    calculations(ctx);
    const line = (key, label, max, step, tip = '') => row({ label, tag:'label', attrs:tip ? `title="${esc(tip)}"` : '', control:input(`materials.waste.${key}`, { type:'number', after:'%', width:'96px', label, attrs:`min="0" max="${max}" step="${step}"` }) });
    return { title:t('set_roof_waste', 'Roof waste'), html:`<div data-doc="calculations">${group('', `${line('base_percent', t('set_waste_base', 'Every roof'), 100, 0.5)}${line('per_cut_foot_percent', t('set_waste_cuts', 'Hips and valleys'), 10, 0.1, t('set_waste_cuts_tip', 'Added for each foot of hip and valley per square'))}${line('steep_percent', t('set_waste_steep', 'Steep roofs'), 100, 0.5, t('set_waste_steep_tip', 'Added to a roof that is all over 8/12'))}`)}
      ${group('', `${line('min_percent', t('set_waste_min', 'Never less than'), 100, 0.5)}${line('max_percent', t('set_waste_max', 'Never more than'), 100, 0.5)}`)}</div>` };
  }
  function material(ctx, key){
    const which = calculations(ctx), rule = which.get(`rules.${key}`), at = `rules.${key}`;
    if (!rule) return empty('fa-boxes-stacked', t('set_material_gone', 'This material was removed.'), button(t('set_all_calculations', 'All calculations'), 'data-go="calculations"'));
    const pick = (act, words, attrs = '') => `<button type="button" class="fmst-pick" data-act="${act}" ${attrs}><span>${esc(words)}</span>${fa('fa-chevron-down')}</button>`, only = rule.terms.length === 1 && !rule.fixed;
    const terms = rule.terms.map((term, index) => `<div class="fmst-row">${seg(`${at}.terms.${index}.op`, [['more', '+'], ['less', '−']], t('set_add_or_take', 'Add or take away'))}${input(`${at}.terms.${index}.times`, { type:'number', after:'×', width:'86px', label:t('set_times', 'Times'), attrs:'min="0" max="10" step="any"' })}<span class="fmst-row-text">${pick('measure', measured(ctx, term.measurement)?.label || term.measurement, `data-index="${index}" aria-label="${esc(t('set_measurement', 'Measurement'))}"`)}</span>${only ? '' : `<button type="button" class="fmst-x" data-act="measure-off" data-index="${index}" aria-label="${esc(t('set_remove_measurement', 'Remove this measurement'))}">${fa('fa-xmark')}</button>`}</div>`).join('');
    const unit = unitOf(ctx, rule), cases = array(rule.cases).length;
    return { title:rule.label, html:`<div data-doc="calculations">
      ${group('', `${toggle(`${at}.enabled`, t('set_included', 'Included'))}
        ${row({ label:t('set_name', 'Name'), tag:'label', control:input(`${at}.label`, { label:t('set_name', 'Name'), width:'250px', attrs:'data-needed maxlength="120"' }) })}
        ${row({ label:t('set_product', 'Price book item'), control:pick('product', productName(ctx, rule) || t('set_choose', 'Choose')) })}
        ${fold(`!${at}.product_id`, row({ label:t('set_item_type', 'Item type'), tag:'label', attrs:`title="${esc(t('set_item_type_tip', 'The first price book item of this type is used'))}"`, control:input(`${at}.product_type`, { label:t('set_item_type', 'Item type'), width:'250px', attrs:'maxlength="120"' }) }))}
        ${row({ label:t('set_heading', 'Heading on the list'), tag:'label', control:input(`${at}.group`, { label:t('set_heading', 'Heading on the list'), width:'250px', attrs:'maxlength="80"' }) })}`)}
      ${group(t('set_measured_from', 'Measured from'), `${terms}${row({ label:t('set_every_roof_too', 'Added on every roof'), tag:'label', control:input(`${at}.fixed`, { type:'number', width:'86px', label:t('set_every_roof_too', 'Added on every roof'), attrs:'min="0" max="10000" step="any"' }) })}
        ${cases ? row({ label:t('set_changes_with_roof_row', 'Changes with the roof'), tag:'button', chevron:true, attrs:'data-act="editor"', control:`<span class="fmst-value">${esc(amount(cases))}</span>` }) : ''}`, { tools:`<span class="fmst-tools">${button(t('set_add_measurement', 'Add measurement'), 'data-act="measure-add"', { icon:'fa-plus', tone:'quiet' })}</span>` })}
      ${group(t('set_waste', 'Waste'), `<div class="fmst-block fmst-inline wrap">${seg(`${at}.waste_kind`, [['roof', t('set_roof_waste', 'Roof waste')], ['fixed', t('set_same_everywhere', 'The same on every roof')]], t('set_waste', 'Waste'))}<span data-when="${esc(`${at}.waste_kind=fixed`)}" class="mts-when">${input(`${at}.waste`, { type:'number', after:'%', width:'90px', label:t('set_waste', 'Waste'), attrs:'min="0" max="100" step="any"' })}</span></div>`)}
      ${group(t('set_bought_as', 'Bought as'), `<div class="fmst-block fmst-grid"><label class="fmst-field"><span>${esc(t('set_package', 'Package'))}</span>${input(`${at}.pack_unit`, { placeholder:t('set_package_example', 'bundle'), label:t('set_package', 'Package'), attrs:'maxlength="40"' })}</label><label class="fmst-field"><span>${esc(t('set_package_covers', 'One covers'))}</span>${input(`${at}.pack_covers`, { type:'number', after:unit, label:t('set_package_covers', 'One covers'), attrs:'min="0" step="any"' })}</label></div>`)}
      <div class="fmst-foot">${button(t('set_remove_material', 'Remove material'), 'data-act="remove"', { icon:'fa-trash-can', tone:'danger quiet' })}</div></div>` };
  }
  function openEditor(ctx, focus = 'materials'){
    root.FirstMateEmbeddableApps.ensureFiles(['/libraries/apps/materials/calculations-editor.js']).then(() => root.FirstMateCalculationsEditor.openAnywhere({ orgId:ctx.org, lists:['materials', 'labor', 'equipment'], focus, onClose:async () => { ctx.again('calculations'); ctx.refresh(); } })).catch((error) => ctx.say('failed', clean(error?.message)));
  }
  // A refresh while the calculations editor is open opens it again: it keeps opsConfig in the page's address (GP-305).
  let restoring = false;
  root.Portal?.navigation?.registerHandler?.('ops-configuration-restore-settings', { priority:650, immediate:true, apply(route){
    if (!route?.opsConfig || restoring || root.FirstMateCalculationsEditor?.isOpen?.()) return;
    restoring = true;
    root.FirstMateEmbeddableApps.ensureFiles(['/libraries/apps/materials/calculations-editor.js']).then(() => root.FirstMateCalculationsEditor?.fromRoute?.(route, {})).catch(() => null).finally(() => { restoring = false; });
  } });

  S.define({ id:'calculations', title:() => t('set_calculations', 'Calculations'), icon:'fa-calculator',
    find:() => [t('set_find_waste', 'Roof waste'), t('set_find_defaults', 'Default materials and labor')],
    // The routes ask for manage_company_settings; the page was always for who may change report settings. Settings › Reports
    // shows it by itself, to organizations without the Materials app too.
    allowed:(ctx) => perm('manage_report_settings') && perm('manage_company_settings') && flag('apps', 'firstmeasure') && (!!ctx.options.only || flag('platform', 'materials')),
    load,
    draw(ctx, sub){ ctx.data.at = sub; return sub === 'roof-waste' ? waste(ctx) : sub ? material(ctx, sub) : overview(ctx); },
    changed(ctx, which, at, view){ if (at.endsWith('.label')) { const title = view.closest('.fmst-main')?.querySelector('[data-title]'); if (title) title.textContent = which.get(at); } },
    act(ctx, name, hit){
      const which = calculations(ctx), now = which.get(), key = ctx.data.at, at = `rules.${key}`, all = ctx.data.calculations;
      if (name === 'editor') { void which.flush().then(() => openEditor(ctx)); return; }
      if (name === 'work') { const id = under(hit.dataset.item), on = hit.getAttribute('aria-pressed') !== 'true'; which.set(`work.${id}`, { ...object(now.work[id]), item:hit.dataset.item, enabled:on }); hit.setAttribute('aria-pressed', String(on)); return; }
      if (name === 'reset') { ctx.confirm(hit, t('set_reset_sure', 'Replace everything here?'), () => { const next = form(all.industry); for (const part of Object.keys(next)) which.set(part, next[part], { soon:true }); void which.flush(); ctx.refresh(); }); return; }
      if (name === 'add') {
        let n = now.order.length + 1; while (now.order.includes(`material_${n}`)) n += 1;
        const id = `material_${n}`;
        which.set(`rules.${id}`, ruleForm({ key:id, enabled:true, label:t('set_new_material', 'New material'), group:t('set_materials_group', 'Materials'), terms:[{ measurement:'roof.squares', factor:1 }], waste:0, product_id:'', product_type:'' }), { soon:true });
        which.set('order', [...now.order, id]); ctx.go('calculations', id); return;
      }
      if (name === 'remove') { ctx.confirm(hit, t('set_remove_sure', 'Remove it?'), () => { which.set(at, null, { soon:true }); which.set('order', now.order.filter((one) => one !== key)); ctx.go('calculations', ''); }); return; }
      const rule = now.rules[key];
      if (!rule) return;
      if (name === 'product') {
        const items = [...all.products].sort((a, b) => clean(a.type || 'zz').localeCompare(clean(b.type || 'zz')) || clean(a.name).localeCompare(clean(b.name))), list = [{ id:'', label:t('set_first_of_type', 'The first item of a type'), on:!rule.product_id }];
        let head = null;
        for (const item of items) { const type = clean(item.type) || t('set_other', 'Other'); if (type !== head) list.push({ head:type }); head = type; list.push({ id:item.id, label:item.name, note:type, on:item.id === rule.product_id }); }
        menu(hit, list, (item) => { which.set(`${at}.product_id`, item.id); ctx.refresh(); }, { search:list.length > 9, label:t('set_product', 'Price book item') });
        return;
      }
      if (name === 'measure') {
        const index = Number(hit.dataset.index), unit = measured(ctx, rule.terms[index]?.measurement)?.unit;
        // Feet and squares are never added together: with more than one measurement, only the same unit is offered.
        const choices = all.measurements.filter((one) => rule.terms.length < 2 || one.unit === unit);
        menu(hit, choices.map((one) => ({ id:one.id, label:one.label, note:one.unit, on:one.id === rule.terms[index]?.measurement })), (item) => { which.set(`${at}.terms`, rule.terms.map((term, place) => { if (place !== index) return term; const { pitch, ...rest } = term; return { ...rest, measurement:item.id }; })); ctx.refresh(); }, { label:t('set_measurement', 'Measurement') });
        return;
      }
      if (name === 'measure-off') { which.set(`${at}.terms`, rule.terms.filter((_, index) => index !== Number(hit.dataset.index))); ctx.refresh(); return; }
      if (name === 'measure-add') {
        const unit = measured(ctx, rule.terms[0]?.measurement)?.unit, next = all.measurements.find((one) => (!unit || one.unit === unit) && !rule.terms.some((term) => term.measurement === one.id));
        if (!next) { ctx.say('wait', t('set_no_more_measurements', 'There is nothing more to add in this unit.')); return; }
        which.set(`${at}.terms`, [...rule.terms, { measurement:next.id, op:'more', times:1 }]); ctx.refresh();
      }
    } });

  // ---- Resource categories ------------------------------------------------------------------------------------------------
  const SOURCES = () => [
    { id:'pricebook', label:t('materials_settings_source_pricebook', 'Price Book'), detail:t('materials_settings_source_pricebook_tip', 'Items and variants from the price book') },
    { id:'equipment', label:t('materials_settings_source_equipment', 'Equipment'), detail:t('materials_settings_source_equipment_tip', 'Units and their daily rates from the Equipment app') }
  ];
  const BUILT_IN = new Set(['material', 'labor', 'equipment']);
  /** The organization's own resource types; in a project the Materials tab hands in its writers instead (ctx.options.categories). */
  function organizationCategories(ctx){
    const api = root.MaterialsAPI.resourceTypes, queue = new Map(), known = () => SOURCES().map((source) => source.id);
    let rows = [];
    const find = (id) => rows.find((one) => one.id === id);
    const sourcesOf = (one) => (Array.isArray(one?.line_item_sources) ? one.line_item_sources : ({ material:['pricebook'], equipment:['equipment'] })[one?.id] || []).filter((id) => known().includes(id));
    const save = (one, create = false) => {
      const next = (queue.get(one.id) || Promise.resolve()).catch(() => {}).then(async () => {
        const body = { id:one.id, name:one.name || '', icon:one.icon, color:one.color, ...(Array.isArray(one.line_item_sources) ? { line_item_sources:one.line_item_sources } : {}), ...(typeof one.pricebook_sku_only === 'boolean' ? { pricebook_sku_only:one.pricebook_sku_only } : {}), ...(create ? {} : { expected_revision:one.revision || 0 }) };
        const answer = create ? await api.create(ctx.org, body) : await api.patch(ctx.org, one.id, body);
        one.revision = answer?.resource_type?.revision ?? one.revision;
      });
      queue.set(one.id, next);
      next.catch(() => { if (create) rows = rows.filter((entry) => entry !== one); });
      return next;
    };
    return {
      ready:Promise.resolve(api.list(ctx.org)).then((answer) => { rows = array(answer?.resource_types); }),
      list:() => rows.map((one) => ({ id:one.id, name:one.name || '', icon:one.icon, color:one.color, sources:sourcesOf(one), skuOnly:typeof one.pricebook_sku_only === 'boolean' ? one.pricebook_sku_only : one.id === 'material' })),
      sourceDefs:() => SOURCES().filter((source) => source.id !== 'equipment' || rows.some((one) => one.id === 'equipment')),
      add(name){ const one = { id:`resource_${crypto.randomUUID().replaceAll('-', '')}`, name:clean(name), icon:'fa-layer-group', color:getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#d93025', revision:0 }; rows.push(one); return save(one, true); },
      rename(id, name){ const one = find(id); if (one) { one.name = clean(name); return save(one); } },
      appearance(id, done){ const one = find(id); if (one) pickIcon(one, (icon, color) => { one.icon = icon; one.color = color; done(save(one)); }); },
      toggleSource(id, source){ const one = find(id); if (!one) return; const now = sourcesOf(one); one.line_item_sources = known().filter((key) => key === source ? !now.includes(key) : now.includes(key)); return save(one); },
      setSkuOnly(id, on){ const one = find(id); if (!one) return; one.pricebook_sku_only = !!on; if (!Array.isArray(one.line_item_sources)) one.line_item_sources = sourcesOf(one); return save(one); },
      async remove(id){ await (queue.get(id) || Promise.resolve()).catch(() => {}); await api.archive(ctx.org, id, { expected_revision:find(id)?.revision || 0 }); rows = rows.filter((one) => one.id !== id); }
    };
  }
  /** The icon and color picker (the icon.picker widget) in a window of its own. */
  function pickIcon(one, chosen){
    if (!root.FirstMateWidgets?.mount) return;
    const dialog = document.createElement('dialog'), close = document.createElement('button'), stage = document.createElement('div');
    dialog.className = 'mts-icon-dialog'; close.type = 'button'; close.setAttribute('aria-label', t('materials_settings_close', 'Close')); close.innerHTML = fa('fa-xmark'); close.onclick = () => dialog.close();
    dialog.append(close, stage); document.body.append(dialog);
    const widget = root.FirstMateWidgets.mount(stage, { id:'icon.picker', version:'1', config:{ prompt:t('materials_settings_cat_icon', 'Icon and color'), includeColor:true, value:one.icon, color:one.color } }, { surface:'dashboard', onSelect(selection, detail){ if (!detail?.confirmed) return; dialog.close(); chosen(selection.value, selection.color); } });
    dialog.onclose = () => { try { widget?.destroy?.(); } catch (_) {} dialog.remove(); };
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
    dialog.showModal();
  }
  const STYLE = `.fmst .mts-cat-icon{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:color-mix(in srgb,var(--cat) 14%,var(--fmst-surface));color:var(--cat);font-size:14px;transition:background .14s}
    .fmst .mts-cat-icon:hover{background:color-mix(in srgb,var(--cat) 24%,var(--fmst-surface))}
    .mts-cat .fmst-input{flex:1 1 170px;min-width:0}.mts-cat .fmst-inline{flex:0 1 auto}
    .fmst[data-size=small] .mts-cat .fmst-inline{order:3;flex-basis:100%;padding-left:46px}
    .fmst .mts-when:not(.open){display:none}
    .fmst-row-text>.fmst-pick{justify-self:start}
    .fmst button.fmst-row-text{align-self:stretch;align-content:center}
    .mts-icon-dialog{width:min(440px,calc(100vw - 24px));max-width:none;max-height:calc(100dvh - 24px);box-sizing:border-box;padding:0;border:0;border-radius:12px;background:transparent;overflow:auto}
    .mts-icon-dialog>button{position:absolute;top:8px;right:8px;z-index:1;display:grid;place-items:center;width:34px;height:34px;padding:0;border:0;border-radius:8px;background:none;color:var(--fm-text-3,#667085);font-size:17px;cursor:pointer}`;
  if (!document.getElementById('mts-pages-style')) { const style = document.createElement('style'); style.id = 'mts-pages-style'; style.textContent = STYLE; document.head.append(style); }

  S.define({ id:'categories', title:() => t('materials_settings_tab_categories', 'Resource categories'), icon:'fa-layer-group',
    find:() => [t('set_find_columns', 'Materials list columns')],
    allowed:(ctx) => perm('manage_projects') && flag('platform', 'materials') && flag('materials', 'resource_categories', true) && (!ctx.options.operations || !!ctx.options.categories),
    load:(ctx) => ctx.read('categories', async () => { const api = ctx.options.categories || organizationCategories(ctx); await api.ready; ctx.data.categories = api; }),
    draw(ctx){
      const api = ctx.data.categories, sources = api.sourceDefs();
      const line = (one) => `<div class="fmst-row mts-cat" data-cat="${esc(one.id)}" style="--cat:${esc(one.color || '#667085')}">
        <button type="button" class="mts-cat-icon" data-act="icon" aria-label="${esc(t('materials_settings_cat_icon', 'Icon and color'))}" title="${esc(t('materials_settings_cat_icon', 'Icon and color'))}">${fa(one.icon || 'fa-layer-group')}</button>
        <span class="fmst-input"><input data-name value="${esc(one.name)}" maxlength="120" aria-label="${esc(t('materials_settings_cat_name', 'Category name'))}"></span>
        <span class="fmst-inline wrap" role="group" aria-label="${esc(t('materials_settings_cat_sources', 'Line item sources'))}">${sources.map((source) => { const on = array(one.sources).includes(source.id); return `<button type="button" class="fmst-choice" data-act="source" data-source="${esc(source.id)}" aria-pressed="${on}" title="${esc(source.detail || source.label)}">${esc(source.label)}</button>${source.id === 'pricebook' && on && flag('materials', 'skus') ? `<label class="fmst-tick"><input type="checkbox" data-sku ${one.skuOnly ? 'checked' : ''}><span>${esc(t('set_sku_only', 'Only items with a SKU'))}</span></label>` : ''}`; }).join('')}</span>
        ${BUILT_IN.has(one.id) ? '<span class="fmst-x" aria-hidden="true" style="visibility:hidden"></span>' : `<button type="button" class="fmst-x" data-act="off" aria-label="${esc(t('materials_settings_cat_remove', 'Remove from every project'))}" title="${esc(t('materials_settings_cat_remove', 'Remove from every project'))}">${fa('fa-trash-can')}</button>`}</div>`;
      return { html:group('', `${api.list().map(line).join('')}<form class="fmst-row" data-new><span class="fmst-row-icon">${fa('fa-plus')}</span><span class="fmst-input" style="flex:1"><input name="name" maxlength="120" autocomplete="off" placeholder="${esc(t('materials_settings_cat_new_placeholder', 'New category name'))}" aria-label="${esc(t('materials_settings_cat_new', 'New category'))}"></span><button class="fmst-btn">${esc(t('set_add', 'Add'))}</button></form>`),
        ready(view){
          const id = (el) => el.closest('[data-cat]').dataset.cat;
          view.addEventListener('change', (event) => { if (event.target.matches('[data-name]')) saving(ctx, () => api.rename(id(event.target), event.target.value)); else if (event.target.matches('[data-sku]')) saving(ctx, () => api.setSkuOnly(id(event.target), event.target.checked)); });
          view.querySelector('[data-new]').addEventListener('submit', async (event) => { event.preventDefault(); const field = event.target.elements.name, name = clean(field.value); if (!name) { field.focus(); return; } saving(ctx, () => api.add(name)); await ctx.refresh(); });
        } };
    },
    act(ctx, name, hit){
      const api = ctx.data.categories, id = hit.closest('[data-cat]')?.dataset.cat;
      if (name === 'icon') api.appearance(id, (saved) => { if (saved) saving(ctx, () => saved); ctx.refresh(); });
      if (name === 'source') { saving(ctx, () => api.toggleSource(id, hit.dataset.source)); ctx.refresh(); }
      if (name === 'off') ctx.confirm(hit, t('set_remove_everywhere', 'Remove from every project?'), () => saving(ctx, async () => { await api.remove(id); ctx.refresh(); }));
    } });
  /** The categories have writers of their own (the Materials tab's, in a project): the header says what they did. */
  function saving(ctx, run){
    const mine = { error:'', async flush(){ mine.error = ''; ctx.told(mine, 'saving'); try { await run(); ctx.told(mine, 'saved'); return true; } catch (error) { mine.error = clean(error?.message) || t('materials_settings_cat_save_failed', 'Could not save the category'); ctx.told(mine, 'failed', mine.error); return false; } } };
    return mine.flush();
  }
})(window);

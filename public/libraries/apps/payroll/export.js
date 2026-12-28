/* public/libraries/apps/payroll/export.js
 *
 * Files out of Payroll (GP-743): the pay run you are looking at as Gusto, QuickBooks, a summary or a file of your own,
 * and reports for any dates. One list, one tap per format. Every file is an export template
 * (docs/architecture/pay-rules.md, "Export templates"): any of them can be copied and changed in the editor here, which
 * slides in over the list and previews real rows as you change it.
 *
 *   core.view('export')   { open(ctx, context), mount(host, ctx) }
 *   context               run_key or run_id (a pay run's id, or <schedule id>~<pay date> when it is not drafted); week_from and
 *                         week_through for the dates to start with
 */
(function(){
  'use strict';

  const core = window.FirstMatePayrollCore;
  if (!core) return;
  const { clean, obj, arr, num, t, esc, tip, ui, kindLabel, dateLabel } = core;

  // ---- What a file can be made of --------------------------------------------------------------------------

  // Rows made from dates; the others are made from one pay run.
  const DATED_ROWS = ['earning', 'reimbursement', 'shift'];
  const SECTIONS = [['employees', 'Employees'], ['contractors', 'Contractors'], ['bills', 'Bills']];
  const NUMBERS = [['plain', '1234.56', { decimals:2 }], ['grouped', '1,234.56', { decimals:2, thousands:true }], ['whole', '1235', { decimals:0 }], ['cents', '', { unit:'cents' }]];
  const numberOf = (value) => { const number = obj(value); return number.unit === 'cents' ? 'cents' : number.decimals === 0 ? 'whole' : number.thousands ? 'grouped' : 'plain'; };
  // Which kinds of row a column's source can fill. Older catalogs said only `pay_item` for pay item sources.
  const sourceAllows = (source, rows) => Array.isArray(source?.rows) ? source.rows.includes(rows) : source?.rows === 'pay_item' ? rows === 'pay_item' : !DATED_ROWS.includes(rows) || source?.id === 'fixed';
  const sectionLabel = (id, label) => t(id, label);
  // A date format reads as a date written that way.
  const dateExample = (format) => String(format).replace('YYYY', '2026').replace(/MM?/, (part) => (part === 'M' ? '1' : '01')).replace(/DD?/, '31');

  // ---- The editor ------------------------------------------------------------------------------------------

  /*
   * One file's columns, order and formatting. `options`: { ctx, el (its page), template, duplicate, catalog,
   * previewArgs() (the pay run or dates previewed, or null), leave(savedId) }.
   */
  function editor({ ctx, el, template, duplicate, catalog, previewArgs, leave }){
    const definition = JSON.parse(JSON.stringify(template.definition || {}));
    if (duplicate) definition.name = t('copy_name', '{name} (yours)', { name:template.name });
    const draft = { id:duplicate ? '' : template.id, revision:duplicate ? 0 : num(template.revision), based_on:duplicate ? template.id : clean(template.based_on), definition };
    const sources = arr(catalog.sources), dateFormats = arr(catalog.date_formats).map((value) => ({ value, label:dateExample(value) }));
    const sourceInfo = (id) => sources.find((source) => source.id === id) || {};
    const rowsNow = () => clean(definition.rows) || 'person';
    const firstSource = (rows) => sources.find((source) => source.id !== 'fixed' && sourceAllows(source, rows));
    // The kinds the organization offers, plus any this file already names, so switching a kind off empties no filter unseen.
    const offeredKinds = (chosen) => { const offered = arr(obj(ctx.data.get('vocabulary')).schedule_earning_kinds).filter((kind) => kind !== '*'); return [...offered, ...[...chosen].filter((kind) => !offered.includes(kind))]; };
    let preview = null, error = '', token = 0, timer = 0, dirty = false, gone = false;
    const keys = new WeakMap(); let nextKey = 0;
    const keyOf = (column) => { if (!keys.has(column)) keys.set(column, ++nextKey); return keys.get(column); };

    const choice = (name, label, value, options, tooltip = '') => `<label class="fmp-x-set"><span${tip(tooltip)}>${esc(label)}</span>${ui.select({ value, options, label, attrs:`data-tpl="${name}"` })}</label>`;
    const chips = (attr, label, items) => `<div class="fmp-x-chips" role="group" aria-label="${esc(label)}"><span>${esc(label)}</span><div>${items.map(([id, text, on]) => `<button type="button" class="fmp-chip" ${attr}="${esc(id)}" aria-pressed="${!!on}">${esc(text)}</button>`).join('')}</div></div>`;
    function sourceSelect(index, value){
      const groups = new Map();
      sources.filter((source) => sourceAllows(source, rowsNow())).forEach((source) => groups.set(source.group, [...(groups.get(source.group) || []), source]));
      // A source the organization no longer offers (a kind of pay switched off) stays the column's until it is changed.
      const missing = value && ![...groups.values()].flat().some((source) => source.id === value) ? `<option value="${esc(value)}" selected>${esc(sourceInfo(value).label || obj(catalog.pay_item_labels)[value.replace(/^pay\./, '')] || definition.columns[index].header)}</option>` : '';
      return `<span class="pp-select"><select class="pp-input" data-col-source="${index}" aria-label="${esc(t('column_shows', 'What column {n} shows', { n:index + 1 }))}">${missing}${[...groups.entries()].map(([group, list]) => `<optgroup label="${esc(group)}">${list.map((source) => `<option value="${esc(source.id)}" ${source.id === value ? 'selected' : ''}>${esc(source.label)}</option>`).join('')}</optgroup>`).join('')}</select><i class="fas fa-chevron-down" aria-hidden="true"></i></span>`;
    }
    /* What a column needs besides its source: its text, or which custom field. */
    function columnExtra(index, column){
      if (column.source === 'fixed') return `<input class="pp-input" data-col-value="${index}" value="${esc(column.value || '')}" maxlength="300" aria-label="${esc(t('fixed_text', 'Text'))}" placeholder="${esc(t('fixed_text', 'Text'))}">`;
      if (column.source === 'person.field') return `<input class="pp-input" data-col-field="${index}" value="${esc(column.field || '')}" maxlength="180" aria-label="${esc(t('custom_field_path', 'Custom field'))}" placeholder="employee_number"${tip(t('custom_field_tip', 'The custom field\u2019s name as People stores it, such as employee_number.'))}>`;
      return '';
    }
    /* Money and dates follow the file's own format unless the column says otherwise: [id, label, format]. */
    function formatsOf(column){
      const kind = clean(sourceInfo(column.source).kind);
      if (kind === 'money') return [['', t('usual_format', 'Usual format')], ['cents', t('in_cents_short', 'In cents'), { unit:'cents' }], ['blank', t('blank_zero', 'Blank when zero'), { zero:'blank' }], ['parentheses', t('parentheses', 'Negatives in ( )'), { negative:'parentheses' }]];
      if (kind === 'date') return [['', t('usual_format', 'Usual format')], ...dateFormats.map(({ value }) => [value, dateExample(value), { date:value }])];
      return [];
    }
    function pickFormat(button, index){
      const column = definition.columns[index], now = JSON.stringify(obj(column.format)), formats = formatsOf(column);
      ui.menu(button, { align:'end', items:formats.map(([id, label, format]) => ({ id:id || 'usual', label, chosen:JSON.stringify(obj(format)) === now })), onSelect:(item) => {
        const format = formats.find(([id]) => (id || 'usual') === item.id)?.[2];
        change(() => { if (format) column.format = format; else delete column.format; }, true);
      } });
    }
    function columnsHtml(){
      const columns = arr(definition.columns);
      return columns.map((column, index) => { const extra = columnExtra(index, column); return `<li class="fmp-x-col" data-col="${index}" data-col-key="${keyOf(column)}">
        <input class="pp-input" data-col-header="${index}" value="${esc(column.header)}" maxlength="120" aria-label="${esc(t('column_header', 'Header of column {n}', { n:index + 1 }))}" placeholder="${esc(t('header', 'Header'))}">
        ${sourceSelect(index, column.source)}${extra ? `<span class="fmp-x-extra">${extra}</span>` : ''}
        <span class="fmp-x-move">${formatsOf(column).length ? ui.iconButton({ label:t('column_format', 'Format of column {n}', { n:index + 1 }), icon:'fa-sliders', pressed:!!column.format, attrs:`data-col-format="${index}"` }) : ''}${ui.iconButton({ label:t('move_up', 'Move up'), icon:'fa-arrow-up', attrs:`data-col-up="${index}"${index === 0 ? ' disabled' : ''}` })}${ui.iconButton({ label:t('move_down', 'Move down'), icon:'fa-arrow-down', attrs:`data-col-down="${index}"${index === columns.length - 1 ? ' disabled' : ''}` })}${ui.iconButton({ label:t('remove_column', 'Remove column {n}', { n:index + 1 }), icon:'fa-xmark', attrs:`data-col-remove="${index}"${columns.length === 1 ? ' disabled' : ''}` })}</span>
      </li>`; }).join('');
    }
    function settingsHtml(){
      const rows = rowsNow(), dated = DATED_ROWS.includes(rows), number = obj(definition.number), grouped = clean(definition.group) !== 'none';
      const totals = [{ value:'none', label:t('totals_none', 'No total rows') }, { value:'grand', label:t('totals_grand', 'A total at the end') }, ...(rows === 'person' && grouped ? [{ value:'sections', label:t('totals_sections', 'A total per group and at the end') }] : [])];
      return [
        choice('rows', t('rows', 'Rows'), rows, dated
          ? [{ value:'earning', label:t('row_earning', 'One per earning') }, { value:'reimbursement', label:t('row_reimbursement', 'One per reimbursement') }, { value:'shift', label:t('row_shift', 'One per time clock shift') }]
          : [{ value:'person', label:t('row_person', 'One per person') }, { value:'pay_item', label:t('row_pay_item', 'One per person and pay item') }]),
        rows === 'pay_item' ? choice('pay_items', t('pay_items', 'Pay items'), clean(definition.pay_items) || 'by_kind', [{ value:'by_kind', label:t('items_by_kind', 'Each kind of pay') }, { value:'work_and_reimbursement', label:t('items_work', 'Work and reimbursements') }]) : '',
        rows === 'earning' ? choice('include_projected', t('forecasts', 'Forecasts'), definition.include_projected ? 'yes' : 'no', [{ value:'no', label:t('earned_only', 'Earned only') }, { value:'yes', label:t('with_forecasts', 'With forecasts and held corrections') }]) : '',
        choice('sort', t('order', 'Order'), clean(definition.sort) || (dated ? 'none' : 'name'), [...(dated ? [{ value:'none', label:t('by_date', 'As recorded') }] : []), { value:'name', label:t('by_name', 'By name') }, { value:'last_name', label:t('by_last_name', 'By last name') }]),
        choice('group', t('grouping', 'Grouping'), grouped ? 'section' : 'none', [{ value:'section', label:t('group_section', 'Employees, contractors, bills') }, { value:'none', label:t('group_none', 'Everyone together') }]),
        dated || rows === 'person' ? choice('totals', t('totals', 'Totals'), totals.some((option) => option.value === clean(definition.totals)) ? definition.totals : 'none', totals) : '',
        choice('number', t('amounts', 'Amounts'), numberOf(number), NUMBERS.map(([value, label]) => ({ value, label:label || t('in_cents', '123456 (in cents)') }))),
        choice('negative', t('negatives', 'Negative amounts'), number.negative === 'parentheses' ? 'parentheses' : 'minus', [{ value:'minus', label:'-12.00' }, { value:'parentheses', label:'(12.00)' }]),
        choice('date', t('dates', 'Dates'), clean(definition.date) || 'YYYY-MM-DD', dateFormats),
        choice('delimiter', t('separator', 'Separated by'), clean(obj(definition.file).delimiter) || 'comma', [{ value:'comma', label:t('commas', 'Commas (CSV)') }, { value:'semicolon', label:t('semicolons', 'Semicolons') }, { value:'tab', label:t('tabs', 'Tabs') }])
      ].join('');
    }
    function whoHtml(){
      const people = new Set(arr(definition.people)), kinds = new Set(arr(definition.kinds));
      return chips('data-tpl-people', t('who_in_file', 'Who is in it'), SECTIONS.map(([id, label]) => [id, sectionLabel(id, label), people.has(id)]))
        // Every kind of earning is in it until one is picked.
        + (rowsNow() === 'earning' ? chips('data-tpl-kind', t('kinds_in_report', 'Which earnings'), offeredKinds(kinds).map((id) => [id, kindLabel(id, ctx.data.get('vocabulary')), kinds.has(id)])) : '');
    }
    function previewHtml(){
      if (error) return `<div class="fmp-x-note bad" role="alert">${ui.icon('fa-triangle-exclamation')}${esc(error)}</div>`;
      if (!previewArgs()) return ui.state({ icon:'fa-table', title:t('preview_needs_run', 'Draft a pay run to see rows here') });
      if (!preview) return ui.skeleton(6);
      const money = arr(definition.columns).map((column) => ['money', 'number'].includes(clean(sourceInfo(column.source).kind)));
      const cells = (tag, list) => arr(list).map((cell, index) => `<${tag}${money[index] ? ' class="num"' : ''}>${esc(cell)}</${tag}>`).join('');
      const rows = arr(preview.rows).map((row) => `<tr>${cells('td', row)}</tr>`).join('');
      const empty = DATED_ROWS.includes(rowsNow()) ? t('no_rows_dates', 'Nothing in these dates is in this report.') : t('no_rows', 'Nobody in this pay run is in this file.');
      return `<div class="fmp-x-table"><table><thead><tr>${cells('th', preview.headers)}</tr></thead><tbody>${rows || `<tr><td colspan="${arr(preview.headers).length || 1}">${esc(empty)}</td></tr>`}</tbody></table></div>
        ${num(preview.row_count) ? `<p class="fmp-x-note">${esc(t('preview_count', 'Showing {shown} of {total} rows.', { shown:arr(preview.rows).length, total:num(preview.row_count) }))}</p>` : ''}${arr(preview.warnings).map((warning) => `<p class="fmp-x-note warn">${ui.icon('fa-triangle-exclamation')}${esc(warning)}</p>`).join('')}`;
    }

    el.classList.add('fmp-x-editor');
    el.innerHTML = `<div class="fmp-x-edit" data-template-editor>
      <div class="fmp-x-form">
        <input class="fmp-x-name" data-tpl="name" value="${esc(definition.name)}" maxlength="120" aria-label="${esc(t('file_name', 'Name'))}" placeholder="${esc(t('file_name', 'Name'))}">
        <div data-part="who"></div>
        <h3>${esc(t('columns', 'Columns'))}</h3>
        <ol class="fmp-x-cols" data-part="columns"></ol>
        ${ui.button({ label:t('add_column', 'Add a column'), icon:'fa-plus', tone:'quiet', attrs:'data-col-add' })}
        <h3>${esc(t('rows_and_format', 'Rows and format'))}</h3>
        <div class="fmp-x-settings" data-part="settings"></div>
      </div>
      <div class="fmp-x-preview" data-tpl-preview aria-live="polite"></div>
    </div>`;
    const part = (name) => el.querySelector(`[data-part="${name}"]`);
    const previewHost = el.querySelector('[data-tpl-preview]');
    /* The person's own change: drawn again around the control they are on. Columns that moved are seen to move. */
    function draw(){
      const focus = el.contains(document.activeElement) ? document.activeElement : null;
      const attribute = focus && [...focus.attributes].find(({ name }) => /^data-(tpl|col)/.test(name));
      const list = part('columns'), before = new Map([...list.children].map((row) => [row.dataset.colKey, row.getBoundingClientRect().top]));
      ui.patch(part('who'), whoHtml()); ui.patch(part('settings'), settingsHtml());
      list.innerHTML = columnsHtml();
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      if (before.size && !still) for (const row of list.children) {
        const from = before.get(row.dataset.colKey), to = row.getBoundingClientRect().top;
        if (from === undefined) row.animate?.([{ opacity:0, transform:'translateY(-6px)' }, { opacity:1, transform:'none' }], { duration:220, easing:'ease-out' });
        else if (Math.abs(from - to) > 1) row.animate?.([{ transform:`translateY(${from - to}px)` }, { transform:'none' }], { duration:220, easing:'cubic-bezier(.22,.8,.24,1)' });
      }
      if (attribute && !focus.isConnected) el.querySelector(`[${attribute.name}="${CSS.escape(attribute.value)}"]`)?.focus({ preventScroll:true });
    }
    const drawPreview = () => { previewHost.classList.remove('stale'); ui.patch(previewHost, previewHtml()); };
    function schedule(delay = 350){
      clearTimeout(timer);
      if (preview) previewHost.classList.add('stale');
      timer = setTimeout(async () => {
        const args = previewArgs();
        if (gone || !args) return;
        const mine = ++token;
        try { const result = await window.PayrollAPI.published.invoke(ctx.orgId, 'payroll.exportTemplate.preview', { ...args, definition:{ ...definition, name:clean(definition.name) || t('new_file', 'Your own file') }, limit:DATED_ROWS.includes(rowsNow()) ? 20 : 12 }, '', false); if (gone || mine !== token) return; preview = result; error = ''; }
        catch (failure) { if (gone || mine !== token) return; preview = null; error = clean(failure?.message) || t('preview_failed', 'This file cannot be made as it is.'); }
        drawPreview();
      }, delay);
    }
    function change(edit, redraw = false){ edit(definition); dirty = true; if (redraw) draw(); schedule(); }

    function onInput(event){
      const target = event.target, columns = arr(definition.columns), column = (name) => columns[num(target.dataset[name])];
      if (target.matches('[data-tpl="name"]')) return change((value) => { value.name = target.value; });
      if (target.matches('[data-col-header]')) return change(() => { column('colHeader').header = target.value; });
      if (target.matches('[data-col-value]')) return change(() => { column('colValue').value = target.value; });
      if (target.matches('[data-col-field]')) return change(() => { column('colField').field = target.value.trim(); });
      if (event.type !== 'change') return undefined;
      const picked = target.value;
      if (target.matches('[data-col-source]')) return change(() => {
        const it = column('colSource'), before = sourceInfo(it.source);
        it.source = picked; delete it.format;
        if (picked !== 'fixed') delete it.value;
        if (picked !== 'person.field') delete it.field;
        // The header follows what the column shows until someone names it.
        if (!clean(it.header) || it.header === before.label || it.header === t('new_column', 'New column')) it.header = sourceInfo(picked).label || it.header;
      }, true);
      const settings = {
        rows:(value) => {
          value.rows = picked;
          if (picked === 'pay_item') { value.pay_items = value.pay_items || 'by_kind'; value.totals = 'none'; } else delete value.pay_items;
          if (picked !== 'earning') { delete value.kinds; delete value.include_projected; }
          // Columns that cannot fill this kind of row are dropped; at least one that can is kept.
          value.columns = arr(value.columns).filter((it) => sourceAllows(sourceInfo(it.source), picked));
          if (!value.columns.length) { const first = firstSource(picked); value.columns = [{ header:first?.label || 'Name', source:first?.id || 'person.name' }]; }
        },
        group:(value) => { value.group = picked; if (picked === 'none' && value.totals === 'sections') value.totals = 'grand'; },
        include_projected:(value) => { if (picked === 'yes') value.include_projected = true; else delete value.include_projected; },
        number:(value) => { const negative = obj(value.number).negative; value.number = { ...NUMBERS.find(([id]) => id === picked)?.[2], ...(negative ? { negative } : {}) }; },
        negative:(value) => { value.number = { ...obj(value.number), negative:picked }; if (picked === 'minus') delete value.number.negative; },
        delimiter:(value) => { value.file = { ...obj(value.file), type:'csv', delimiter:picked }; }
      };
      const name = clean(target.dataset.tpl);
      if (settings[name]) return change(settings[name], ['rows', 'group'].includes(name));
      if (['pay_items', 'sort', 'date', 'totals'].includes(name)) return change((value) => { value[name] = picked; });
      return undefined;
    }
    function toggle(list, id, order, keepOne){
      const set = new Set(arr(list));
      if (!set.has(id)) set.add(id); else if (!keepOne || set.size > 1) set.delete(id);
      return order(set).filter((entry) => set.has(entry));
    }
    function onClick(event){
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      const data = button.dataset, columns = arr(definition.columns);
      const move = (from, to) => { change(() => { const [it] = columns.splice(from, 1); columns.splice(to, 0, it); }, true); el.querySelector(`[data-col-${to < from ? 'up' : 'down'}="${to}"]`)?.focus({ preventScroll:true }); };
      if (data.tplPeople) change((value) => { value.people = toggle(value.people, data.tplPeople, () => SECTIONS.map(([id]) => id), true); }, true);
      else if (data.tplKind) change((value) => { value.kinds = toggle(value.kinds, data.tplKind, offeredKinds, false); if (!value.kinds.length) delete value.kinds; }, true);
      else if (data.colFormat) pickFormat(button, num(data.colFormat));
      else if (data.colUp) move(num(data.colUp), num(data.colUp) - 1);
      else if (data.colDown) move(num(data.colDown), num(data.colDown) + 1);
      else if (data.colRemove) change(() => { columns.splice(num(data.colRemove), 1); }, true);
      else if (data.colAdd !== undefined) {
        change(() => { columns.push({ header:t('new_column', 'New column'), source:firstSource(rowsNow())?.id || 'person.name' }); }, true);
        el.querySelector(`[data-col-header="${columns.length - 1}"]`)?.select();
      }
    }
    el.addEventListener('input', onInput); el.addEventListener('change', onInput); el.addEventListener('click', onClick);
    draw(); drawPreview(); schedule(0);
    return {
      title:draft.id ? clean(template.name) : t('new_file', 'Your own file'),
      async save(button){
        if (!clean(definition.name)) { el.querySelector('[data-tpl="name"]').focus(); core.toast(t('file_name_needed', 'Enter a name.'), '', false); return; }
        // Back to the list as soon as it is saved, and only the files read again for it: all of Payroll, which perform
        // reads after any change, can take a while.
        await ctx.perform(async () => {
          const saved = await window.PayrollAPI.published.invoke(ctx.orgId, 'payroll.exportTemplate.save', { ...(draft.id ? { id:draft.id, expected_revision:draft.revision } : {}), ...(draft.based_on ? { based_on:draft.based_on } : {}), definition });
          leave(clean(saved?.id));
          await ctx.data.reload(['templateCatalog']);
        }, { root:button });
      },
      async back(anchor){
        if (dirty && !await discard(anchor)) return;
        leave('');
      },
      unsaved:() => dirty,
      destroy(){ gone = true; clearTimeout(timer); }
    };
  }

  const discard = ui.discard;

  // ---- The list --------------------------------------------------------------------------------------------

  /* `bar(html parts)` draws the title row: the side panel's header, or a row of its own in a widget. */
  function exporter(host, ctx, context, bar){
    const pages = ui.slides(host);
    const today = core.dayKey();
    const state = {
      run:clean(context.run_key || context.run_id || ctx.params.run_id),
      from:clean(context.week_from || context.from || ctx.params.from) || core.addDays(today, -30),
      through:clean(context.week_through || context.through || ctx.params.through) || today,
      saved:false, making:'', made:'', fresh:''
    };
    // The date inputs are drawn once and then left to themselves (the shared date picker adds its own parts to them).
    const starts = { from:state.from, through:state.through };
    // `drafted`: the pay run just made here, until the list of pay runs has it.
    let editing = null, dead = false, madeTimer = 0, drafted = null;
    pages.first.innerHTML = '<div class="fmp-x" data-export-list></div>';
    const list = pages.first.firstElementChild;
    const can = { runs:ctx.can('runs.export'), dated:ctx.can('reports.generate'), edit:ctx.can('templates.edit') };

    const catalog = () => arr(ctx.data.get('catalog'));
    const templates = () => arr(obj(ctx.data.get('templateCatalog')).templates);
    const dated = () => templates().filter((template) => template.scope === 'date_range');
    const ofRun = () => templates().filter((template) => template.scope !== 'date_range');
    const batches = () => arr(ctx.data.get('batches')).filter((batch) => clean(batch.status) !== 'void');
    /* The pay run asked for: drafted ones have files; a coming one says so and can be drafted here. */
    function run(){
      if (!state.run) return null;
      const batch = arr(ctx.data.get('batches')).find((entry) => entry.id === state.run) || (drafted?.id === state.run ? drafted : null);
      if (batch) return { batch, pay_date:batch.pay_date, schedule_id:clean(batch.schedule_id), gone:clean(batch.status) === 'void' };
      const at = state.run.lastIndexOf('~');
      return at > 0 ? { batch:null, schedule_id:state.run.slice(0, at), pay_date:state.run.slice(at + 1) } : null;
    }

    const ICONS = [[/^gusto/, 'fa-g'], [/^quickbooks/, 'fa-q'], [/^timesheets/, 'fa-clock'], [/^commissions/, 'fa-percent'], [/^reimbursements/, 'fa-receipt'], [/^contractor/, 'fa-helmet-safety']];
    const iconOf = (file) => file.own ? 'fa-table-columns' : ICONS.find(([pattern]) => pattern.test(file.id))?.[1] || 'fa-file-lines';
    /* One file: its name and a button per format. `attrs` names it for the click. */
    function row(file, { attr, disabled = '' }){
      const base = file.own ? templates().find((template) => template.id === clean(file.template?.based_on)) : null;
      const formats = arr(file.formats).map((format) => {
        const key = `${file.id}:${format}`, label = t('download_file', 'Download {name} as {format}', { name:file.label, format:format.toUpperCase() });
        const icon = state.making === key ? 'fa-circle-notch fa-spin' : state.made === key ? 'fa-check' : 'fa-download';
        return `<button type="button" class="fmp-btn fmp-x-get${state.made === key ? ' made' : ''}" ${attr}="${esc(file.id)}" data-format="${esc(format)}" aria-label="${esc(label)}"${disabled ? ' disabled' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(format.toUpperCase())}</span></button>`;
      }).join('');
      const menu = can.edit && file.template ? ui.iconButton({ label:t('file_options', 'Options for {name}', { name:file.label }), icon:'fa-ellipsis-vertical', attrs:`data-template-menu="${esc(file.id)}"` }) : '';
      return `<li class="fmp-x-row${file.id === state.fresh ? ' fresh' : ''}" data-key="${esc(file.id)}" data-file="${esc(file.id)}">
        <span class="fmp-x-icon">${ui.icon(iconOf(file))}</span>
        <span class="fmp-x-file"><b${tip(clean(`${file.description || ''} ${file.purpose || ''}`))}>${esc(file.label)}</b>${file.own ? `<small>${esc(base ? t('based_on', 'Your file, from {name}', { name:base.name }) : t('your_file', 'Your file'))}</small>` : ''}</span>
        <span class="fmp-x-formats"${disabled ? tip(disabled) : ''}>${formats}</span>${menu || '<span></span>'}
      </li>`;
    }
    const described = (id) => obj(catalog().find((entry) => entry.type === id));
    const fromTemplate = (template) => ({ id:template.id, label:template.name, own:!template.built_in, template, formats:template.formats, description:described(template.id).description || obj(template.definition).description, purpose:template.built_in ? described(template.id).purpose : '' });
    const fromCatalog = (entry) => ({ id:entry.type, label:entry.label, own:false, template:templates().find((template) => template.id === entry.type), formats:entry.formats, description:entry.description, purpose:entry.purpose });
    const newButton = (scope) => (can.edit && templates().length ? ui.button({ label:t('own_file', 'Make your own file'), icon:'fa-plus', tone:'quiet', attrs:`data-template-new="${scope}"` }) : '');

    function runHtml(){
      const it = run();
      if (!it || !can.runs || it.gone) return '';
      const files = ofRun().length ? ofRun().map(fromTemplate) : catalog().filter((entry) => entry.group === 'pay_run_file').map(fromCatalog);
      const schedule = core.runName({ run_type:it.batch?.run_type, schedule:arr(ctx.data.get('schedules')).find((entry) => entry.id === it.schedule_id) });
      const drafted = !!it.batch;
      return `<section class="fmp-x-part" data-key="run" data-section="run-files">
        <header><h3>${esc(dateLabel(it.pay_date, { weekday:true }))}</h3>${schedule ? `<span class="fmp-muted">${esc(schedule)}</span>` : '<span></span>'}${drafted ? ui.status(core.runStatus(it.batch)) : ctx.can('runs.draft') ? ui.button({ label:t('draft_pay_run', 'Draft pay run'), icon:'fa-plus', tone:'primary', attrs:'data-export-draft' }) : ui.status(core.runStatus(null))}</header>
        <ul>${files.map((file) => row(file, { attr:file.own ? 'data-export-template' : 'data-export', disabled:drafted ? '' : t('draft_first_short', 'Draft this pay run first') })).join('')}</ul>${newButton('pay_run')}
      </section>`;
    }
    function datesHtml(){
      if (!can.dated) return '';
      const reports = catalog().filter((entry) => entry.group !== 'pay_run_file' && entry.scope !== 'payroll_run').map(fromCatalog);
      const own = dated().filter((template) => !template.built_in).map(fromTemplate);
      return `<section class="fmp-x-part" data-key="dates" data-section="reports">
        <header class="fmp-x-dates" data-patch-opaque><input class="pp-input" type="date" data-report-from value="${esc(starts.from)}" aria-label="${esc(t('from', 'From'))}"><span aria-hidden="true">\u2013</span><input class="pp-input" type="date" data-report-through value="${esc(starts.through)}" aria-label="${esc(t('to', 'To'))}"></header>
        <ul>${reports.map((file) => row(file, { attr:'data-report' })).join('')}${own.map((file) => row(file, { attr:'data-report-template' })).join('')}</ul>${dated().length ? newButton('date_range') : ''}
      </section>`;
    }
    function savedHtml(){
      const files = arr(ctx.data.get('artifacts'));
      if (!files.length) return '';
      return `<section class="fmp-x-part" data-key="saved" data-section="saved">
        <button type="button" class="fmp-fold" data-export-saved aria-expanded="${state.saved}">${ui.icon('fa-chevron-right')}<span>${esc(t('saved_files', 'Prepared files'))}</span><b class="fmp-count">${files.length}</b></button>
        <div class="fmp-folded${state.saved ? ' open' : ''}"${state.saved ? '' : ' inert'}><ul>${files.map((file) => { const about = obj(file.metadata), name = clean(about.report_label) || clean(file.report_type); return `<li class="fmp-x-row" data-key="${esc(file.id)}">
          <span class="fmp-x-icon">${ui.icon(clean(about.format) === 'pdf' ? 'fa-file-pdf' : 'fa-file-csv')}</span>
          <span class="fmp-x-file"><b>${esc(name)}</b><small>${esc([clean(about.coverage_label), core.dateTimeLabel(file.created_at)].filter(Boolean).join(' \u00b7 '))}</small></span>
          <span class="fmp-x-formats"><a class="fmp-btn fmp-x-get" href="${esc(window.PayrollAPI.artifacts.downloadUrl(ctx.orgId, file.id))}" download aria-label="${esc(t('download_file', 'Download {name} as {format}', { name, format:clean(about.format).toUpperCase() }))}">${ui.icon('fa-download')}<span>${esc(clean(about.format).toUpperCase() || t('download', 'Download'))}</span></a></span><span></span>
        </li>`; }).join('')}</ul></div>
      </section>`;
    }
    const NAMES = ['catalog', 'templateCatalog', 'artifacts', 'batches', 'schedules', 'vocabulary'];
    function draw(){
      if (dead) return;
      if (!ctx.data.ready(['catalog', 'templateCatalog', ...(state.run ? ['batches', 'schedules'] : [])])) { if (!list.firstElementChild) list.innerHTML = `<div class="fmp-x-part"><header></header>${ui.skeletonRows(5, { lead:true, parts:2 })}</div>`; return; }
      const failed = !catalog().length && !templates().length;
      ui.patch(list, failed ? ui.state({ icon:'fa-file-export', title:ctx.data.error('catalog') || t('no_reports', 'No reports are available.'), retry:!!ctx.data.error('catalog') }) : runHtml() + datesHtml() + savedHtml());
    }
    function drawBar(){
      bar(editing
        ? { title:editing.title, back:true, actions:ui.button({ label:t('save', 'Save'), tone:'primary', attrs:'data-tpl-save' }), wide:true }
        : { title:t('export', 'Export'), back:false, actions:'', wide:false });
    }

    async function get(button, id, what){
      const format = button.dataset.format, key = `${id}:${format}`;
      if (state.making) return;
      state.making = key; draw();
      const result = await ctx.perform(() => window.PayrollAPI.artifacts.create(ctx.orgId, { ...what, format }), { root:list });
      state.making = '';
      if (dead) return;
      if (result) {
        core.download(result.artifact?.download_url || window.PayrollAPI.artifacts.downloadUrl(ctx.orgId, result.artifact?.id));
        state.made = key; clearTimeout(madeTimer); madeTimer = setTimeout(() => { state.made = ''; draw(); }, 1800);
      }
      draw();
    }
    // A pay run file is previewed with the run shown, or the newest one there is; a report with the dates.
    function previewArgs(template){
      if (template.scope === 'date_range') return { from:state.from, through:state.through };
      const batch = run()?.batch || batches()[0];
      return batch ? { batch_id:batch.id } : null;
    }
    function edit(template, duplicate){
      if (editing || !can.edit) return;
      pages.push((el) => {
        editing = editor({ ctx, el, template, duplicate, catalog:obj(ctx.data.get('templateCatalog')), previewArgs:() => previewArgs(template), leave(saved){ editing = null; state.fresh = saved; draw(); pages.back(); drawBar(); } });
        const mine = editing;
        return () => mine.destroy();
      });
      drawBar();
    }
    function menu(anchor, id){
      const template = templates().find((entry) => entry.id === id);
      if (!template) return;
      ui.menu(anchor, { align:'end', items:[
        { id:'duplicate', label:t('duplicate_change', 'Duplicate and change'), icon:'fa-copy' },
        ...(template.built_in ? [] : [{ id:'edit', label:t('change', 'Change'), icon:'fa-pen' }, { separator:true }, { id:'remove', label:t('remove', 'Remove'), icon:'fa-trash', tone:'danger' }])
      ], onSelect:async (item) => {
        // Back from the editor, the focus is on what opened it.
        anchor.focus({ preventScroll:true });
        if (item.id === 'duplicate' || item.id === 'edit') edit(template, item.id === 'duplicate');
        if (item.id === 'remove' && await ui.confirm(anchor, { title:t('remove_file_confirm', 'Remove {name}? Files made from it before stay as they are.', { name:template.name }), confirmLabel:t('remove', 'Remove'), tone:'danger' })) {
          await ctx.perform(async () => {
            await window.PayrollAPI.published.invoke(ctx.orgId, 'payroll.exportTemplate.archive', { expected_revision:num(template.revision) }, template.id);
            await ctx.data.reload(['templateCatalog']);
          }, { root:list });
        }
      } });
    }
    function startFrom(anchor, scope){
      const choices = scope === 'date_range' ? dated() : ofRun();
      ui.menu(anchor, { title:t('start_from', 'Start from'), align:'start', items:choices.map((template) => ({ id:template.id, label:template.name, icon:iconOf(fromTemplate(template)) })), onSelect:(item) => { const template = choices.find((entry) => entry.id === item.id); if (template) { anchor.focus({ preventScroll:true }); edit(template, true); } } });
    }
    async function draftRun(button){
      const it = run();
      const made = await ctx.perform(() => window.PayrollAPI.batches.create(ctx.orgId, { schedule_id:it.schedule_id, pay_date:it.pay_date }), { root:button });
      const id = clean(made?.batch?.id);
      if (id && !dead) { drafted = made.batch; state.run = id; draw(); }
    }

    function onClick(event){
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      const data = button.dataset;
      if (data.exportBack !== undefined) { editing?.back(button); return; }
      if (data.tplSave !== undefined) { editing?.save(button); return; }
      if (editing) return;
      const batch = run()?.batch, dates = { from:state.from, through:state.through };
      if (data.templateMenu) menu(button, data.templateMenu);
      else if (data.templateNew) startFrom(button, data.templateNew);
      else if (data.export && batch) get(button, data.export, { type:data.export, batch_id:batch.id, ...ctx.data.args });
      else if (data.exportTemplate && batch) get(button, data.exportTemplate, { template_id:data.exportTemplate, batch_id:batch.id, ...ctx.data.args });
      else if (data.report) get(button, data.report, { type:data.report, ...dates });
      else if (data.reportTemplate) get(button, data.reportTemplate, { template_id:data.reportTemplate, ...dates });
      else if (data.exportDraft !== undefined) draftRun(button);
      else if (data.exportSaved !== undefined) { state.saved = !state.saved; draw(); }
      else if (data.act === 'retry') ctx.data.reload(NAMES);
    }
    function onChange(event){
      const value = clean(event.target.value), from = event.target.matches('[data-report-from]');
      if (!value || (!from && !event.target.matches('[data-report-through]'))) return;
      state[from ? 'from' : 'through'] = value;
      if (state.from <= state.through) return;
      state.from = state.through = value;
      list.querySelector(from ? '[data-report-through]' : '[data-report-from]').value = value;
    }
    function onKey(event){
      // Escape leaves the editor before it closes what holds it.
      if (event.key === 'Escape' && editing && !event.defaultPrevented && !document.querySelector('.pp-layer')) { event.preventDefault(); editing.back(bar.el.querySelector('[data-export-back]')); }
    }
    bar.el.addEventListener('click', onClick); list.addEventListener('change', onChange); bar.el.addEventListener('keydown', onKey);
    const watch = ctx.data.watch(NAMES, draw);
    drawBar(); draw();
    return {
      unsaved:() => !!editing?.unsaved(),
      refresh:() => ctx.data.reload(NAMES),
      setActive:(on) => watch.pause(!on),
      context:() => ({ suggest:'export', ...(run()?.batch ? { run_id:run().batch.id, pay_date:run().pay_date } : { from:state.from, through:state.through }) }),
      destroy(){ dead = true; clearTimeout(madeTimer); watch.stop(); bar.el.removeEventListener('click', onClick); bar.el.removeEventListener('keydown', onKey); pages.destroy(); }
    };
  }

  const titleHtml = ({ title, back }) => `<span class="fmp-x-title fmp-enter" data-key="${back ? 'edit' : 'list'}">${back ? ui.iconButton({ label:t('back', 'Back'), icon:'fa-arrow-left', attrs:'data-export-back' }) : ''}<strong>${esc(title)}</strong></span>`;
  const LIST_WIDTH = 500, EDITOR_WIDTH = 1120;

  core.defineView('export', {
    open(ctx, context = {}){
      let shown = null;
      return ctx.panel({ id:'payroll-export', label:t('export', 'Export'), width:LIST_WIDTH, header:titleHtml({ title:t('export', 'Export') }),
        canClose(_reason, panel){ if (!shown?.unsaved()) return true; discard(panel.el.querySelector('[data-sp-close]')).then((yes) => { if (yes) panel.close(); }); return false; },
        mount(body, panel){
        const bar = (now) => { panel.header(titleHtml(now)); panel.actions(now.actions); panel.el.style.setProperty('--fmsp-w', `${now.wide ? EDITOR_WIDTH : LIST_WIDTH}px`); };
        bar.el = panel.el;
        body.classList.add('fmp-x-body');
        return shown = exporter(body, ctx, context, bar);
      } });
    },
    mount(host, ctx){
      host.innerHTML = '<div class="fmp-tools" data-export-bar></div><div class="fmp-x-body"></div>';
      const slot = host.querySelector('[data-export-bar]');
      const bar = (now) => ui.patch(slot, `${titleHtml(now)}<span class="fmp-gap"></span>${now.actions}`);
      bar.el = host;
      const handle = exporter(host.querySelector('.fmp-x-body'), ctx, {}, bar);
      return { ...handle, destroy(){ handle.destroy(); host.replaceChildren(); } };
    }
  });
})();

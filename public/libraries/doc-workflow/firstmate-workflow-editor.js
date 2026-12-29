/*
 * libraries/doc-workflow/firstmate-workflow-editor.js
 * A document's workflow and a call script in the one workflow editor (docs/architecture/flows.md, "One editor";
 * libraries/flows/flow-editor.js). Both are kept as pages of lines (workflow-lines.js). This file reads them as the flow
 * the editor works on, writes the flow back, and says what is a document's own: its kinds of question and their settings,
 * who fills a page in, the values its words may name, and the player its Preview uses. It draws no editor of its own.
 *
 *   FMWorkflowEditor.mount(el, { definition, call, workflow, itemKinds, values, head, panels, frame, resolveScope,
 *                                pickImage, onChange })
 *     -> { getDefinition, setDefinition(definition, { source }), selected, getView, setView, openSidePanel, activeStepId,
 *          selectStep, draw, ready, destroy }
 *   FMWorkflowEditor.toFlow(definition) / fromFlow(flow, before)      a document's workflow; a script's are FMWorkflowLines'
 *   FMWorkflowEditor.convertCallFlow(orgId, flowId, { published })    keeps an old `call` flow as a call script
 *
 * Global: FMWorkflowEditor
 */
(function (global) {
  'use strict';
  const HERE = document.currentScript?.src ? new URL(document.currentScript.src) : null;
  const word = (key, text, values) => global.PlatformLanguage?.text?.('doc-workflow', key, text, values) ?? text.replace(/\{(\w+)\}/g, (_all, name) => values?.[name] ?? '');
  const clone = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  const clean = (value) => String(value ?? '').trim();
  const slug = (value, fallback) => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || fallback;

  // ── The files it stands on, loaded beside this one the first time an editor opens ──
  const loading = {};
  function need(path, name) {
    if (global[name]) return Promise.resolve(global[name]);
    return loading[name] ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = HERE ? new URL(`${path}${HERE.search}`, HERE).href : new URL(path, `${location.origin}/libraries/doc-workflow/`).href;
      tag.onload = () => resolve(global[name]);
      tag.onerror = () => { tag.remove(); delete loading[name]; reject(new Error(word('editor_failed', 'The editor could not be loaded.'))); };
      document.head.append(tag);
    });
  }
  const ensure = () => Promise.all([need('workflow-lines.js', 'FMWorkflowLines'), need('workflow-graph.js', 'FMWorkflowGraph'), need('../flows/flow-editor.js', 'FirstMateFlowEditor')]);

  // ── A document's kinds of line ────────────────────────────────────────────
  /** What a kind is called, and what it does in a few words. A kind in none of these is named after its id. */
  const KINDS = {
    measurements: ['fa-ruler-combined', () => word('kind_measurements', 'Measurements'), () => word('kind_measurements_about', "The project's measurements, to check and correct")],
    piece_select: ['fa-layer-group', () => word('kind_piece_select', 'What the job covers'), () => word('kind_piece_select_about', 'Pick the kinds of work')],
    piece_picker: ['fa-layer-group', () => word('kind_piece_select', 'What the job covers'), () => word('kind_piece_select_about', 'Pick the kinds of work')],
    line_items_review: ['fa-clipboard-list', () => word('kind_line_items_review', 'Line items'), () => word('kind_line_items_review_about', 'Priced from the work and the measurements, to check')],
    line_item_editor: ['fa-table-list', () => word('kind_line_item_editor', 'Line items by hand'), () => word('kind_line_item_editor_about', 'Add charges one at a time')],
    choice_group: ['fa-table-cells-large', () => word('kind_choice_group', 'Product options'), () => word('kind_choice_group_about', 'Options with pictures and prices')],
    content_blocks: ['fa-newspaper', () => word('kind_content_blocks', 'Photos and words'), () => word('kind_content_blocks_about', 'Written for this document')],
    payment_schedule: ['fa-calendar-check', () => word('kind_payment_schedule', 'Payment schedule'), () => word('kind_payment_schedule_about', 'What is due and when')],
    media_picker: ['fa-images', () => word('kind_media_picker', 'Photos'), () => word('kind_media_picker_about', 'Pick or take photos')],
    review: ['fa-magnifying-glass', () => word('kind_review', 'Check the answers'), () => word('kind_review_about', 'Everything filled in so far')],
    signature: ['fa-signature', () => word('kind_signature', 'Signature'), () => word('kind_signature_about', 'Signed on the screen')],
    payment: ['fa-credit-card', () => word('kind_payment', 'Payment'), () => word('kind_payment_about', 'Paid on the spot')],
    generate_document: ['fa-file-circle-plus', () => word('kind_generate_document', 'Make the document'), () => word('kind_generate_document_about', 'Made from the answers')],
    divider: ['fa-minus', () => word('kind_divider', 'Line across'), () => '']
  };
  const kindName = (kind) => KINDS[kind]?.[1]() || kind.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  /** What a kind keeps its answer under unless it says otherwise. */
  const WRITES = { measurements: 'params.measurements', piece_select: 'params.scope_pieces', piece_picker: 'params.scope_pieces', line_items_review: 'params.scope_items', line_item_editor: 'params.line_items', content_blocks: 'params.content_blocks',
    payment_schedule: 'params.payment_schedule', media_picker: 'params.photos', choice_group: 'outputs.selections', signature: 'outputs.sig_customer', payment: 'outputs.payment', generate_document: 'outputs.document' };
  const NOTHING = new Set(['review', 'divider']);
  /** The kinds a person types or picks an answer to: they are the editor's own question. The rest are `field`. */
  const WIDTHS = ['half', 'third'];
  const ASKED = new Set(['text', 'number', 'currency', 'percent', 'date', 'select', 'multi_select', 'boolean']);
  const INPUTS = ['text', 'paragraph', 'number', 'money', 'percent', 'date', 'select', 'multi', 'yes_no'];

  // ── A document's workflow as the flow the editor works on, and back ───────
  // A line that is changed keeps everything the editor has no word for (`doc`), and a line nobody touched is written back
  // exactly as it was.
  const keyOf = (path) => clean(path).replace(/^(params|outputs)\./, '').replace(/[^A-Za-z0-9]+/g, '__').slice(0, 80);
  function toFlow(definition) {
    const lines = global.FMWorkflowLines, source = obj(definition), stored = arr(source.steps).map(obj), keys = new Map(), late = [];
    const gate = (holder, target) => { if (Object.keys(obj(holder.conditions)).length) target.when = clone(holder.conditions); else if (clean(holder.when)) late.push([target, clean(holder.when)]); return target; };
    const steps = stored.map((step, index) => {
      const blocks = lines.sections(step).flatMap((section) => {
        const { items, title, when, conditions, ...rest } = section;
        const head = title || when || conditions ? [gate(section, { id: `section:${section.id}`, kind: 'say', label: '', heading: title || '', text: '', section: { ...rest } })] : [];
        return [...head, ...items.map((item) => gate(item, { ...blockOf(item, keys), ...(WIDTHS.includes(clean(item.width)) ? { width: item.width } : {}) }))];
      });
      const { sections: _s, items: _i, design: _d, when: _w, conditions: _c, next: _n, title, description, ...doc } = step;
      return gate(step, { id: clean(step.id) || `page_${index + 1}`, title: clean(title), ...(clean(description) ? { subtitle: description } : {}), audience: arr(step.audience).length ? clone(step.audience) : ['internal'], blocks, next: null, doc: clone(doc) });
    });
    const said = (rule) => { const key = keys.get(rule.path); return key ? { match: 'all', rules: [{ field: `answers.${key}`, operator: rule.operator, ...(rule.value === undefined ? {} : { value: rule.value }) }] } : null; };
    late.forEach(([target, text]) => { const rule = lines.ruleOf(text), when = rule && said(rule); if (when) target.when = when; else target.when_expr = text; });
    const at = (value, index) => value === undefined ? clean(obj(steps[index + 1]).id) || null : steps.some((step) => step.id === clean(value)) ? clean(value) : null;
    stored.forEach((step, index) => {
      const next = step.next, rules = next && typeof next === 'object' ? arr(next.branches).map(obj).map((branch) => { const rule = lines.ruleOf(branch.when); return { when: clone(branch.conditions) || (rule && said(rule)) || { match: 'all', rules: [] }, ...(clean(branch.when) && !(rule && said(rule)) ? { expr: branch.when } : {}), to: at(branch.to, index) || '$finish' }; }) : [];
      steps[index].next = rules.length ? { branches: rules, otherwise: at(next.otherwise, index) } : at(next && typeof next === 'object' ? next.otherwise : next, index);
    });
    if (!steps.length) steps.push({ id: 'page_1', title: '', audience: ['internal'], blocks: [], next: null, doc: {} });
    return { schema_version: 2, kind: 'document', name: clean(source.name), description: clean(source.description), icon: clean(source.icon) || 'fa-diagram-project', audience: 'staff', start: steps.some((step) => step.id === source.start) ? source.start : steps[0].id, steps, outcomes: [], entry: {}, metadata: {},
      style: { id: 'stage', params: { layout: lines.layoutOf(source, false) } } };
  }
  const INPUT_OF = { text: 'text', number: 'number', currency: 'money', percent: 'percent', date: 'date', select: 'select', multi_select: 'multi', boolean: 'yes_no' };
  const KIND_OF = { ...Object.fromEntries(Object.entries(INPUT_OF).map(([kind, input]) => [input, kind])), paragraph: 'text' };
  const lookOf = (item) => clean(obj(item.presentation).style || item.choice_style);
  function blockOf(item, keys) {
    const kind = clean(item.kind), id = clean(item.id), doc = clone(item);
    if (kind === 'say') return { id, kind: 'say', label: '', text: String(item.text ?? ''), ...(clean(item.heading) ? { heading: item.heading } : {}), ...(clean(item.image) ? { image: item.image } : {}), doc };
    if (kind === 'heading') return { id, kind: 'say', label: '', text: '', heading: String(item.text ?? ''), doc };
    if (kind === 'image') return { id, kind: 'say', label: '', text: '', image: clean(item.url), doc };
    if (kind === 'note') return { id, kind: 'note', label: '', text: String(item.text ?? ''), doc };
    const key = clean(item.writes) ? keyOf(item.writes) : '';
    if (key && !keys.has(clean(item.writes))) keys.set(clean(item.writes), key);
    if (kind === 'widget') return { id, kind: 'widget', label: clean(item.label), widget: clean(item.widget), version: clean(item.version) || '1', config: clone(obj(item.config)), ...(key ? { key } : {}), doc };
    if (!ASKED.has(kind)) return { id, kind: 'field', label: String(item.label ?? ''), description: clean(item.description), required: item.required === true, ...(key ? { key } : {}), doc };
    const options = arr(item.options).map((option) => typeof option === 'object' ? obj(option) : { value: String(option), label: String(option), plain: true }), routed = options.some((option) => clean(option.to) || clean(option.outcome));
    const long = obj(item.presentation).multiline === true || lookOf(item) === 'multiline', choice = kind === 'select' && (routed || item.choice === true);
    const shown = options.map((option, n) => ({ id: clean(option.value) || clean(option.id) || `option_${n + 1}`, value: clean(option.value) || clean(option.id) || clean(option.label), label: String(option.label ?? option.value ?? ''), ...(clean(option.description) ? { description: option.description } : {}), ...(clean(option.to) && !clean(option.outcome) ? { to: clean(option.to) } : {}), was: option }));
    return { id, kind: choice ? 'choice' : 'ask', key: key || keyOf(id), label: String(item.label ?? ''), required: item.required === true, placeholder: String(item.placeholder ?? ''), ...(clean(item.description) ? { description: item.description } : {}),
      ...(choice ? {} : { input: kind === 'text' && long ? 'paragraph' : INPUT_OF[kind] }), options: shown, ...(['select', 'multi_select'].includes(kind) && lookOf(item) ? { display: lookOf(item) } : {}), doc };
  }

  /** Who fills a page in: 'internal' (the team), 'customer' or 'both'. `filled_by` is what the settings just said. */
  const whoFills = (step) => clean(obj(step).filled_by) || (arr(obj(step).audience).includes('customer') ? arr(step.audience).some((who) => who !== 'customer') ? 'both' : 'customer' : 'internal');
  function audienceOf(step) {
    const was = arr(step.audience).length ? clone(step.audience) : ['internal'], now = whoFills(step), team = was.filter((who) => who !== 'customer');
    if (!clean(step.filled_by)) return was;
    return now === 'customer' ? ['customer'] : [...(team.length ? team : ['internal']), ...(now === 'both' ? ['customer'] : [])];
  }

  /** An edited flow as the document workflow it is: `before` keeps what a flow does not hold (its contract, its audiences). */
  function fromFlow(flow, before = {}) {
    const lines = global.FMWorkflowLines, source = obj(flow), steps = arr(source.steps).map(obj), paths = new Map(), kept = clone(obj(before));
    for (const block of steps.flatMap((step) => arr(step.blocks))) if (clean(block.key)) paths.set(clean(block.key), pathOf(block));
    const put = (target, holder) => {
      delete target.when; delete target.conditions;
      if (clean(holder.when_expr)) { target.when = clean(holder.when_expr); return target; }
      if (!Object.keys(obj(holder.when)).length) return target;
      const text = said(holder.when);
      if (text) target.when = text; else target.conditions = clone(holder.when);
      return target;
    };
    // A condition is said over the answer's key; it is stored over the path the answer is kept at.
    const said = (when) => { const text = lines.expressionOf(when), key = clean(obj(arr(obj(when).rules)[0]).field).replace(/^answers\./, ''); return text && paths.has(key) ? text.replace(`params.${key}`, paths.get(key)) : text; };
    const known = new Set(steps.map((step) => clean(step.id))), goes = (value) => { const to = clean(value); return to && to !== '$finish' && known.has(to) ? to : null; };
    delete kept.start; delete kept.layout;
    const layout = clean(obj(obj(source.style).params).layout);
    const out = { ...kept, ...(clean(source.name) ? { name: source.name } : {}), ...(clean(source.start) && clean(source.start) !== clean(steps[0]?.id) ? { start: source.start } : {}), ...(layout && layout !== 'pages' ? { layout } : {}),
      steps: steps.map((step, index) => {
        const sections = []; let open = null;
        const begin = (block) => { open = { id: block ? clean(block.id).replace(/^section:/, '') : `${step.id}_1`, title: block ? clean(block.heading) : '', ...clone(obj(block?.section)), items: [] }; if (block) { open.title = clean(block.heading); put(open, block); } sections.push(open); };
        for (const block of arr(step.blocks)) { if (block.section) begin(block); else { if (!open) begin(null); const line = put(itemOf(block), block); if (WIDTHS.includes(clean(block.width))) line.width = block.width; else if (WIDTHS.includes(clean(line.width))) delete line.width; open.items.push(line); } }
        const next = step.next, branched = next && typeof next === 'object', following = clean(obj(steps[index + 1]).id) || null, on = goes(branched ? next.otherwise : next);
        const rules = branched ? arr(next.branches).map(obj).map((branch) => { const when = clean(branch.expr) || said(branch.when); return { ...(when ? { when } : { when: '', conditions: clone(branch.when) }), to: goes(branch.to) || '$finish' }; }) : [];
        return put({ ...clone(obj(step.doc)), id: clean(step.id), title: clean(step.title), ...(clean(step.subtitle) ? { description: step.subtitle } : {}), audience: audienceOf(step), sections, ...(rules.length ? { next: { branches: rules, otherwise: on } } : on !== following ? { next: on } : {}) }, step);
      }) };
    // A workflow that lists its answers lists every question's.
    const contract = obj(out.contract);
    if (Object.keys(obj(contract.params)).length) for (const step of steps) for (const block of arr(step.blocks)) {
      const name = clean(block.key) && pathOf(block).match(/^params\.(\w+)$/)?.[1];
      if (name && !contract.params[name]) contract.params[name] = { type: ['number', 'money', 'percent'].includes(block.input) ? 'number' : block.input === 'yes_no' ? 'boolean' : block.kind === 'field' && obj(block.doc).kind !== 'measurements' ? 'array' : block.kind === 'field' ? 'object' : 'string', label: clean(block.label) || name };
    }
    // The same for what the customer or the workflow itself hands back: a signature, a payment, options picked, a document made.
    if (Object.keys(obj(contract.outputs)).length) for (const step of steps) for (const block of arr(step.blocks)) {
      const name = clean(block.key) && pathOf(block).match(/^outputs\.(\w+)/)?.[1], kind = clean(obj(block.doc).kind);
      if (name && !contract.outputs[name]) contract.outputs[name] = { type: { signature: 'signature', payment: 'payment', choice_group: 'select' }[kind] || 'object', label: clean(block.label) || name };
    }
    return out;
  }
  /** Where a line's answer is kept: where it always was, or for a new or renamed one a name of its own. */
  function pathOf(block) {
    const doc = obj(block.doc), was = clean(doc.writes), key = clean(block.key);
    if (was && keyOf(was) === key) return was;
    return `${/^outputs\./.test(was || WRITES[clean(doc.kind)] || '') ? 'outputs' : 'params'}.${key.replace(/[^A-Za-z0-9_]+/g, '_')}`;
  }
  function itemOf(block) {
    const doc = clone(obj(block.doc)), set = (target, key, value) => { if (value === undefined || value === '' || value === null || value === false) delete target[key]; else target[key] = value; return target; };
    if (block.kind === 'say') {
      const heading = clean(block.heading), image = clean(block.image), text = String(block.text ?? '');
      if (doc.kind === 'heading' && !text.trim() && !image) return { ...doc, id: block.id, text: heading };
      if (doc.kind === 'image' && !text.trim() && !heading) { const same = image === clean(doc.url); if (!same) delete doc.media_id; return { ...doc, id: block.id, url: image }; }
      if (doc.kind !== 'say') return !text.trim() && !image ? { id: block.id, kind: 'heading', text: heading } : !text.trim() && !heading ? { id: block.id, kind: 'image', url: image } : { id: block.id, kind: 'say', text, ...(heading ? { heading } : {}), ...(image ? { image } : {}) };
      return set(set({ ...doc, id: block.id, text }, 'heading', heading), 'image', image);
    }
    if (block.kind === 'note') return { ...doc, id: block.id, kind: 'note', text: String(block.text ?? '') };
    const line = set({ ...doc, id: block.id }, 'label', clean(block.label));
    if (block.kind === 'widget') { Object.assign(line, { kind: 'widget', widget: clean(block.widget), version: clean(block.version) || '1', config: clone(obj(block.config)) }); return set(line, 'writes', clean(block.key) ? pathOf(block) : ''); }
    set(line, 'description', clean(block.description)); set(line, 'required', block.required === true); set(line, 'writes', clean(block.key) ? pathOf(block) : '');
    if (block.kind === 'field') return line;
    const input = block.kind === 'choice' ? 'select' : clean(block.input) || 'text';
    line.kind = KIND_OF[input] || 'text';
    set(line, 'placeholder', clean(block.placeholder)); delete line.choice; if (block.kind === 'choice' && !arr(block.options).some((option) => clean(option.to))) line.choice = true;
    const look = { ...obj(line.presentation) }, long = input === 'paragraph';
    if (long) { if (look.style !== 'multiline') look.multiline = true; } else { delete look.multiline; if (look.style === 'multiline') delete look.style; }
    if (['select', 'multi'].includes(input) && clean(block.display) !== lookOf(obj(block.doc))) { delete line.choice_style; set(look, 'style', clean(block.display)); }
    set(line, 'presentation', Object.keys(look).length ? look : '');
    if (['select', 'multi'].includes(input)) { if (arr(block.options).length || !line.options_from) line.options = arr(block.options).map((option) => { const { to: _to, outcome: _outcome, description: _about, plain, ...was } = obj(option.was); if (plain && option.label === was.value && !clean(option.description) && !clean(option.to)) return was.value; return { ...was, value: clean(option.value) || clean(option.id), label: String(option.label ?? ''), ...(clean(option.description) ? { description: option.description } : {}), ...(clean(option.to) ? { to: option.to } : clean(option.outcome) ? { outcome: option.outcome } : {}) }; }); }
    else delete line.options;
    return line;
  }

  // ── What the editor is told of a document ─────────────────────────────────
  function documentHost(options) {
    const offered = arr(options.itemKinds).map(obj).filter((kind) => clean(kind.id)), has = (id) => !offered.length || offered.some((kind) => kind.id === id), off = (id) => offered.find((kind) => kind.id === id)?.disabled === true;
    const forCustomer = (step) => whoFills(step) !== 'internal';
    const quick = [['say', 'fa-comment', () => word('add_text', 'Text')], ['heading', 'fa-heading', () => word('add_heading', 'Heading')], ['ask', 'fa-circle-question', () => word('add_question', 'Question')], ['choice', 'fa-code-branch', () => word('add_fork', 'Fork')], ['widget', 'fa-puzzle-piece', () => word('add_widget', 'Widget')]];
    const entry = ([kind, icon, label]) => ({ kind, icon, label: label() });
    // What is only for whoever plays it does not go on a page a customer gets.
    const fits = (step) => ([kind]) => !(forCustomer(step) && ['note', 'widget'].includes(kind));
    const field = (kind) => ({ kind: `field:${kind}`, icon: KINDS[kind]?.[0] || 'fa-list-check', label: kindName(kind), disabled: off(kind) });
    const values = (flow) => [...arr(typeof options.values === 'function' ? options.values() : options.values).map((group) => ({ ...group, items: arr(group.items) })),
      { label: word('value_answers', 'Answers'), icon: 'fa-comment-dots', items: arr(flow?.steps).flatMap((step) => arr(step.blocks)).filter((block) => block.kind === 'ask' && ['text', 'number', 'money', 'date'].includes(block.input) && clean(block.label)).map((block) => ({ expr: pathOf(block), title: clean(block.label) })) }];
    return {
      outcomes: false, inputs: INPUTS, values,
      nameOf: (kind) => kind === 'field' ? word('field', 'Field') : kind === 'choice' ? word('add_fork', 'Fork') : '',
      iconOf: (block) => block.kind === 'field' ? KINDS[obj(block.doc).kind]?.[0] || 'fa-list-check' : block.section ? 'fa-heading' : '',
      quick: (step) => quick.filter(fits(step)).map(entry),
      palette: (step) => [[...quick, ['note', 'fa-circle-info', () => word('add_note', 'Note')], ['image', 'fa-image', () => word('add_picture', 'Picture')]].filter(fits(step)).map(entry).concat(field('divider')),
        ['measurements', 'piece_select', 'line_items_review', 'line_item_editor', 'choice_group', 'content_blocks', 'payment_schedule'].filter(has).map(field), ['media_picker', 'signature', 'payment', 'review', 'generate_document'].filter(has).map(field)],
      newBlock(kind, _step, flow, { uniqueId, ids, keys }) {
        const id = uniqueId(kind.replace(/^field:/, ''), ids);
        if (kind === 'heading') return { id, kind: 'say', label: '', text: '', heading: word('new_heading', 'New heading'), doc: { kind: 'heading' } };
        if (!kind.startsWith('field:')) return null;
        const item = kind.slice(6), writes = NOTHING.has(item) ? '' : WRITES[item] || `params.${item}`, base = writes && keyOf(writes), key = !base ? '' : keys.has(base) ? uniqueId(base, keys) : base;
        return { id, kind: 'field', label: item === 'divider' ? '' : kindName(item), description: '', required: false, ...(key ? { key } : {}), doc: { kind: item, ...(writes ? { writes: key === base ? writes : writes.replace(/\w+$/, key) } : {}) } };
      },
      lineOf(block) {
        if (block.section) return { kind: 'heading', text: block.heading };
        if (block.kind !== 'field') return null;
        const kind = clean(obj(block.doc).kind);
        if (kind === 'divider') return { kind: 'divider' };
        return { block, name: kindName(kind), about: clean(block.description) || KINDS[kind]?.[2]() || '' };
      },
      /** Drawn as the player draws it, over sample data. */
      real: (block) => block.kind !== 'field' ? null : { id: block.id, kind: { media_picker: 'media', piece_picker: 'piece_select' }[obj(block.doc).kind] || clean(obj(block.doc).kind), label: block.label, doc: { ...obj(block.doc), label: block.label, description: block.description, required: block.required } },
      context: { audience: 'internal', readonly: true, services: obj(options.services), scope: () => obj(typeof options.resolveScope === 'function' ? options.resolveScope() : options.resolveScope) },
      looks: (block) => block.kind === 'choice' || ['select', 'multi'].includes(block.input) ? [['', word('look_auto', 'Automatic')], ['buttons', word('look_buttons', 'Buttons')], ['cards', word('look_cards', 'Cards')], ['tiles', word('look_tiles', 'Tiles')], ['list', word('look_list', 'List')], ['dropdown', word('look_dropdown', 'Drop-down')]] : null,
      stepForm(step, at, form) {
        return form.select(word('filled_by', 'Filled in by'), `${at}.filled_by`, whoFills(step), [['internal', word('filled_by_team', 'Your team')], ['customer', word('filled_by_customer', 'Customer')], ['both', word('filled_by_both', 'Both')]]);
      },
      askForm: () => '',
      keyField: (block, at, form) => form.input(word('saved_as', 'Saved as'), `${at}.key`, block.key || ''),
      blockForm(block, at, form) {
        if (block.kind !== 'field') return '';
        const kind = clean(obj(block.doc).kind), about = KINDS[kind]?.[2]();
        return kind === 'divider' ? form.whenHtml(block, at) : `${about ? `<p class="fmk-hint">${form.esc(about)}</p>` : ''}${form.input(word('title', 'Title'), `${at}.label`, block.label)}${form.aboutField(block, at)}
          ${NOTHING.has(kind) ? '' : form.check(word('required', 'Required'), `${at}.required`, block.required)}${form.whenHtml(block, at)}${NOTHING.has(kind) ? '' : form.more(form.input(word('saved_as', 'Saved as'), `${at}.key`, block.key || ''))}`;
      },
      preview(el, flow, again) {
        const definition = fromFlow(flow, options.current());
        let player = null, gone = false;
        need('firstmate-doc-workflow.js', 'FMDocWorkflow').then((players) => {
          if (gone) return;
          const { params: _params, outputs: _outputs, ...scope } = clone(obj(typeof options.resolveScope === 'function' ? options.resolveScope() : options.resolveScope)), who = arr(definition.steps).some((step) => arr(step.audience).includes('internal')) ? 'internal' : 'customer';
          player = players.mount(el, { workflow: definition, state: { params: {}, outputs: {} }, scope, audience: who, services: obj(options.services), theme: options.theme, sample: true, continueLabel: undefined, onComplete: () => { global.FirstMateEditorFrame?.toast?.(word('preview_done', 'That is the end. Nothing was saved.'), true); again(); } });
        }).catch((error) => { el.textContent = error.message; });
        return { destroy() { gone = true; try { player?.destroy?.(); } catch { /* it is going anyway */ } } };
      }
    };
  }

  // ── The editor ────────────────────────────────────────────────────────────
  function mount(container, options = {}) {
    const call = options.call === true, about = () => obj(typeof options.workflow === 'function' ? options.workflow() : options.workflow);
    let definition = clone(obj(options.definition)), editor = null, gone = false, waiting = '';
    if (!arr(definition.steps).length) definition.steps = [{ id: 'page_1', title: '', audience: ['internal'], sections: [] }];
    const read = () => call ? global.FMWorkflowLines.toFlow(about(), definition, { editing: true }) : toFlow(definition);
    const write = (flow) => call ? global.FMWorkflowLines.fromFlow(flow, definition) : fromFlow(flow, definition);
    const head = obj(options.head);
    const ready = ensure().then(() => {
      if (gone) return;
      editor = global.FirstMateFlowEditor.mount(container, {
        definition: read(), frame: options.frame, view: options.view, onReady: options.onReady,
        host: { ...head, ...(call ? {} : documentHost({ ...options, current: () => definition })), panels: arr(options.panels), pickImage: options.pickImage },
        onChange(flow) { definition = write(flow); options.onChange?.(clone(definition)); }
      });
      return editor.loaded.then(() => { if (waiting) editor.openPanel(waiting); });
    }).catch((error) => { if (!gone) container.innerHTML = `<div class="fmdx-state" role="alert"><strong></strong></div>`, container.querySelector('strong').textContent = clean(error?.message); });
    return {
      ready,
      get editor() { return editor; },
      getDefinition: () => clone(definition),
      /** `source: 'agent'`: what the assistant changed comes into view, and is one step to undo for each request. */
      setDefinition(next) { if (!arr(obj(next).steps).length) return; definition = clone(next); editor?.take(read()); },
      selected: () => editor?.selected() || {},
      getView: () => editor?.view || 'edit',
      setView: (id) => editor?.setView(id),
      openSidePanel(id) { if (editor) editor.openPanel(id); else waiting = id; },
      activeStepId: () => editor?.stepId || '',
      selectStep: (id) => editor?.select(id),
      draw: () => editor?.draw(),
      destroy() { if (gone) return; gone = true; void editor?.destroy(); }
    };
  }

  /**
   * Keeps a call script that is still a `call` flow as a call script workflow, under its id (a workflow's id is lower
   * case), published as its newest version. Null when it is a workflow already: it stays the flow it is.
   */
  async function convertCallFlow(orgId, flowId, { published = false } = {}) {
    const flows = global.FirstMateFlows, docs = global.DocumentsAPI, at = `/flows/${encodeURIComponent(flowId)}`;
    const flow = (await flows.api(`${at}?latest=1`)).flow, source = obj(flow?.definition);
    // `published`: not when somebody has changes in it they have not published.
    if (!arr(source.steps).length || source.metadata?.call_script_workflow || (published && flow.latest_version !== flow.published_version)) return null;
    const lines = await need('workflow-lines.js', 'FMWorkflowLines'), definition = lines.fromFlow({ ...source, name: source.name || flow.name }, {});
    const id = String(flowId).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 96);
    const made = await docs.workflows.create(orgId, { purpose: 'call_script', id, name: definition.name, description: source.description || '', definition });
    // Published under another id: the old flow stops being offered in calls.
    if (id !== String(flowId)) await flows.api(`${at}/archive`, { method: 'POST', body: { archived: true } }).catch(() => null);
    return obj(made?.workflow);
  }

  global.FMWorkflowEditor = { version: 2, mount, toFlow, fromFlow, ensure, convertCallFlow, kindName };
})(window);

/*
 * What is on a workflow's pages (docs/architecture/flows.md, "One editor"): a page is an ordered list of lines, and the
 * editor, the preview, every player and the server read that list, so what is written is what is played.
 *
 *   step.sections[].items[]   each item is a line with an `id`. A question is an item kind that writes (`text`, `select`,
 *                             `measurements`...). What is only shown writes nothing: `say` (words, with an optional
 *                             `heading` and `image`), `note` (for whoever plays it, never the customer), `heading`,
 *                             `image`, `divider`, `widget` (a platform widget) and `block` (a call script's: any block of
 *                             a flow as it is, such as an action that sends a text).
 *   item.width                'half' or 'third': lines that follow each other share a row where there is room.
 *
 * Pages written between GP-404 and GP-746 also hold a `design` (a drawing the editor laid out freely, which no player ever
 * showed). It is read here into lines, top to bottom; stored definitions are never rewritten.
 *
 * A call script plays as a flow of kind `call`: `toFlow` makes it (publishing, the preview and the editor all use this
 * one), `fromFlow` reads an edited flow back into pages. Nothing is lost either way.
 *
 * Pure: the definition given is never changed. Loads in a page (window.FMWorkflowLines) and in node (the server's
 * documents/workflows/lines.ts).
 */
(function () {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  const text = (value) => String(value ?? '').trim();
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
  const some = (value) => Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== '' && entry !== null && entry !== false));

  /** The item kinds that are only shown: they write nothing and never hold anybody up. */
  const SHOWN = ['say', 'note', 'heading', 'image', 'divider', 'widget', 'block'];
  const isShown = (kind) => SHOWN.includes(text(kind));
  /** The names an empty section was given by the old editor: they say nothing, so they are not shown. */
  const NO_NAME = /^(field )?section( \d+)?$/i;
  const LAYOUTS = ['cards', 'pages', 'long', 'focus'];

  // ── Reading a page ────────────────────────────────────────────────────────
  const FIELD = 'doc.workflow_field';
  const widgetOf = (node) => text(obj(node.props).widget).split('@');
  const nodeWords = (node) => arr(obj(node.props).blocks).map((block) => arr(obj(block).runs).map((run) => String(obj(run).text ?? '')).join('')).filter((line) => line.trim()).join('\n').trim();
  const at = (node, key) => Number(obj(node.frame)[key]) || 0;
  const byPlace = (a, b) => at(a, 'y') - at(b, 'y') || at(a, 'x') - at(b, 'x');
  /** Large words are a heading: the type size (or the style's name) says so, and they are short. */
  function isHeading(node, words) {
    const runs = arr(obj(node.props).blocks).flatMap((block) => arr(obj(block).runs)), named = arr(obj(node.props).blocks).some((block) => /heading|title/i.test(text(obj(block).style_ref)));
    const size = Math.max(0, ...runs.map((run) => Number(obj(obj(run).marks).size || obj(run).size || obj(obj(run).style).size) || 0));
    return words.length <= 120 && !words.includes('\n') && (named || size >= 16);
  }
  /** One element of a drawn page as a line, or null when it holds nothing to read or fill in. */
  function lineOfNode(node) {
    const props = obj(node.props), type = text(node.type);
    if (type === 'text') { const words = nodeWords(node); return words ? { id: text(node.id), kind: isHeading(node, words) ? 'heading' : 'say', text: words } : null; }
    if (type === 'image' || type === 'media') {
      const url = text(props.src || props.url || props.image_url), media = text(props.media_id || props.asset_id);
      return url || media ? { id: text(node.id), kind: 'image', ...some({ url, media_id: media, alt: text(props.alt) }) } : null;
    }
    if (type === 'line' || type === 'divider') return { id: text(node.id), kind: 'divider' };
    if (type !== 'widget') return null;
    const [widget, version] = widgetOf(node), config = obj(props.config);
    if (widget !== FIELD) return widget && !/^doc\./.test(widget) ? { id: text(node.id), kind: 'widget', widget, version: version || '1', config: clone(config) } : null;
    const { layout: _layout, id: _id, ...item } = obj(clone(config.workflow_item));
    const presentation = { ...obj(item.presentation), ...(text(config.choice_style) ? { style: text(config.choice_style) } : {}) };
    delete presentation.transition;
    const line = { ...item, id: text(node.id), kind: text(config.kind) || text(item.kind) || 'text', label: text(config.label) || text(item.label) || text(node.name) };
    for (const key of ['writes', 'description', 'placeholder', 'when']) { const value = text(config[key]) || text(item[key]); if (value) line[key] = value; else delete line[key]; }
    if (config.required === true) line.required = true; else delete line.required;
    if (arr(config.options).length) line.options = clone(config.options); else delete line.options;
    if (Object.keys(presentation).length) line.presentation = presentation; else delete line.presentation;
    return line;
  }
  /** What stands beside something else shares its row. */
  function linesOfNodes(nodes, room) {
    const out = [], rows = [];
    for (const node of [...nodes].sort(byPlace)) {
      const row = rows[rows.length - 1], top = at(node, 'y'), first = row && row[0];
      if (first && row.length < 3 && top < at(first, 'y') + Math.max(at(first, 'h') / 2, 8) && row.every((entry) => at(node, 'x') >= at(entry, 'x') + at(entry, 'w') - 2)) row.push(node); else rows.push([node]);
    }
    for (const row of rows) for (const node of row) {
      const inside = arr(node.children).map(obj);
      const lines = inside.length ? linesOfNodes(inside, at(node, 'w') || room) : [lineOfNode(node)].filter(Boolean);
      if (row.length > 1 && lines.length === 1) lines[0].width = row.length === 2 ? 'half' : 'third';
      out.push(...lines);
    }
    return out;
  }
  const drawn = (step) => { const design = obj(step.design); return text(design.kind) === 'view' && arr(obj(design.root).children).length > 0; };
  function sectionsOfDesign(step) {
    const nodes = arr(obj(obj(step.design).root).children).map(obj).sort(byPlace), sections = [];
    for (const node of nodes) {
      if (text(node.type) !== 'frame') { const line = lineOfNode(node); if (line) sections.push({ id: `sec_${line.id}`, title: '', items: [line] }); continue; }
      const meta = obj(obj(node.props).workflow_section), title = text(meta.title) || text(node.name);
      sections.push({ ...some({ when: text(meta.when) }), id: text(meta.id) || text(node.id), title: NO_NAME.test(title) ? '' : title, items: linesOfNodes(arr(node.children).map(obj), at(node, 'w')) });
    }
    return sections;
  }

  /** The page's sections, each `{ id, title, when?, items }`, whatever form the page is stored in. A copy. */
  function sections(step) {
    const source = obj(step), stepId = text(source.id) || 'page';
    let list;
    if (drawn(source)) list = sectionsOfDesign(source);
    else if (arr(source.sections).length && (arr(source.sections).some((section) => arr(obj(section).items).length) || !arr(source.items).length)) list = arr(source.sections).map((section) => ({ ...clone(obj(section)), items: arr(obj(section).items).map((item) => clone(obj(item))) }));
    else {
      const items = arr(source.items).length ? arr(source.items) : text(source.kind) ? [{ kind: source.kind, ...obj(source.item) }] : [];
      list = [{ id: `${stepId}_1`, title: '', items: items.map((item) => clone(obj(item))) }];
    }
    // Every section and line has an id of its own on the page, the same one each time it is read.
    const taken = new Set(list.flatMap((section) => section.items.map((item) => text(item.id))).filter(Boolean)), seen = new Set();
    const free = (base) => { let id = base, n = 2; while (taken.has(id) || seen.has(id)) id = `${base}_${n++}`; return id; };
    list.forEach((section, s) => {
      section.id = text(section.id) && !seen.has(`#${text(section.id)}`) ? text(section.id) : `${stepId}_${s + 1}`;
      seen.add(`#${section.id}`);
      section.title = text(section.title);
      section.items.forEach((item, i) => {
        const id = text(item.id);
        item.id = id && !seen.has(id) ? id : free(`${stepId}_${s + 1}_${i + 1}`);
        seen.add(item.id);
        delete item.layout;
      });
    });
    return list;
  }
  /** The page's lines in reading order. */
  const lines = (step) => sections(step).flatMap((section) => section.items);
  /** Whether a player must read the page through here: it was drawn, and its own items leave out what was written on it. */
  const isDrawn = (step) => drawn(obj(step));
  /** The page as a list of lines and nothing else. A copy. */
  const page = (step) => settle(clone(obj(step)));
  /** The page itself made a list of lines, for a change to be made in it. */
  function settle(step) {
    const list = sections(step), own = arr(step.items).length || arr(step.sections).length;
    // `kind` with nothing else on the page stands for its one line; otherwise it is the page's own.
    for (const key of ['design', 'items', ...(own ? [] : ['item', 'kind'])]) delete step[key];
    step.sections = list;
    return step;
  }
  /** The definition with every page as a list of lines. A copy. */
  const pages = (definition) => ({ ...clone(obj(definition)), steps: arr(obj(definition).steps).map(page) });
  /** For a player: the definition itself unless one of its pages was drawn. */
  const playable = (definition) => arr(obj(definition).steps).some(isDrawn) ? { ...definition, steps: arr(definition.steps).map((step) => isDrawn(step) ? page(step) : step) } : definition;
  /** The words of a line, for a list, the map and the assistant. */
  function words(item) {
    const line = obj(item), kind = text(line.kind);
    if (kind === 'say') return [text(line.heading), text(line.text)].filter(Boolean).join('\n');
    if (kind === 'note' || kind === 'heading') return text(line.text);
    if (kind === 'image') return text(line.alt) || text(line.label);
    if (kind === 'block') return text(obj(line.block).label) || text(obj(line.block).title);
    return text(line.label);
  }
  /** Which layout a definition is played in: 'cards' for a call script, 'pages' for a document's workflow, unless it says. */
  const layoutOf = (definition, call) => LAYOUTS.includes(text(obj(definition).layout)) ? text(definition.layout) : call ? 'cards' : 'pages';

  // ── A call script as the flow it plays ────────────────────────────────────
  const ID = /[^A-Za-z0-9_.-]+/g;
  const flowId = (value, fallback) => (text(value).replace(ID, '_').replace(/^_+|_+$/g, '').slice(0, 80) || fallback);
  /** The flow input each kind of question asks with; a kind a call cannot ask (a signature, line items) is left out. */
  const INPUTS = { text: 'text', textarea: 'paragraph', number: 'number', currency: 'money', percent: 'percent', date: 'date', select: 'select', choice_group: 'select', multi_select: 'multi', boolean: 'yes_no' };
  const KINDS = { text: 'text', paragraph: 'text', number: 'number', money: 'currency', percent: 'percent', date: 'date', select: 'select', multi: 'multi_select', yes_no: 'boolean', phone: 'text', email: 'text', address: 'text' };
  /** Settings of a question that both sides call the same. */
  const WIDTHS = ['half', 'third'];
  const SHARED = ['saves_to', 'min', 'max', 'unit', 'display'];
  const OPERATORS = { '==': 'equals', '===': 'equals', '!=': 'not_equals', '!==': 'not_equals', '>': 'greater_than', '<': 'less_than' };
  const SIGNS = { equals: '==', not_equals: '!=', greater_than: '>', less_than: '<' };
  /** An expression that is one plain rule about one answer, or null (documents/workflows/routes.ts workflowRule). */
  function ruleOf(expression) {
    const body = text(expression).replace(/^\{\{\s*|\s*\}\}$/g, '').trim(), bare = body.match(/^(!?)\s*((?:params|outputs)\.[\w.]+)$/);
    if (bare) return { path: bare[2], operator: bare[1] ? 'is_missing' : 'is_present' };
    const match = body.match(/^((?:params|outputs)\.[\w.]+)\s*(===?|!==?|>|<)\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|-?[\d.]+|true|false)$/);
    if (!match) return null;
    const raw = match[3];
    return { path: match[1], operator: OPERATORS[match[2]], value: /^['"]/.test(raw) ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw === 'true' || raw === 'false' ? raw === 'true' : Number(raw) };
  }
  const literal = (value) => typeof value === 'number' || typeof value === 'boolean' ? String(value) : `'${String(value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  /** A flow's condition as an expression over `params`, or '' when it says more than one rule about one answer can. */
  function expressionOf(when) {
    const group = obj(when), rules = arr(group.rules), rule = obj(rules[0]), key = text(rule.field).match(/^answers\.([\w-]+)$/);
    if (rules.length !== 1 || !key || Object.keys(group).some((entry) => !['match', 'rules'].includes(entry)) || (rule.value && typeof rule.value === 'object')) return '';
    const path = `params.${key[1]}`;
    if (!/^[\w.]+$/.test(path)) return '';
    if (rule.operator === 'is_present' || rule.operator === 'is_missing') return `{{ ${rule.operator === 'is_missing' ? '!' : ''}${path} }}`;
    return SIGNS[rule.operator] ? `{{ ${path} ${SIGNS[rule.operator]} ${literal(rule.value)} }}` : '';
  }
  const routed = (option) => !!(text(obj(option).to) || text(obj(option).outcome));

  /**
   * The `call` flow a call script plays as. `workflow`: { id, name, description, version }. With `editing` nothing is
   * left out: a question still being written (a list with no answers yet) stays, so the editor can show it. `lines`: a
   * Map given to be filled with the line each block was made from, by `<step id>/<block id>`.
   */
  function toFlow(workflow, definition, options = {}) {
    const source = obj(definition), used = new Set(), pageIds = new Map(), answers = new Map(), stepIds = new Set(), stored = arr(source.steps).map(obj);
    let finished = false;
    const unique = (base) => { let candidate = base, n = 2; while (used.has(candidate)) candidate = `${base}_${n++}`.slice(0, 80); used.add(candidate); return candidate; };
    /** What a line (and the section it is in) is shown on: conditions as they are, and rules waiting for the answers' keys. */
    const gateOf = (...holders) => holders.flatMap((holder) => {
      if (holder.conditions && Object.keys(obj(holder.conditions)).length) return [{ conditions: clone(holder.conditions) }];
      const rule = text(holder.when) ? ruleOf(holder.when) : null;
      return rule ? [{ rule }] : [];
    });
    const waiting = [];
    const steps = stored.map((step, index) => {
      let id = flowId(step.id, `page_${index + 1}`);
      while (stepIds.has(id)) id = `${id}_${index + 1}`.slice(0, 80);
      stepIds.add(id);
      pageIds.set(text(step.id), id);
      let said = 0, asked = 0;
      // A line keeps the id it is stored with; one stored without gets the same one each time.
      const ownIds = new Set((drawn(step) ? [] : arr(step.sections).flatMap((section) => arr(obj(section).items)).concat(arr(step.items))).map((item) => text(obj(item).id)).filter(Boolean));
      const idOf = (item, fallback) => unique(ownIds.has(text(item.id)) ? flowId(item.id, fallback) : fallback);
      // A section named as its page is says nothing the page has not said.
      const blocks = sections(step).flatMap((section) => [...(section.title && section.items.length && section.title.toLowerCase() !== text(step.title).toLowerCase() ? [{ id: `${section.id}_title`, kind: 'heading', text: section.title, section }] : []), ...section.items.map((item) => ({ ...item, section }))]).flatMap(({ section, ...item }) => {
        const kind = text(item.kind), gate = gateOf(item, section);
        const done = (block) => { if (WIDTHS.includes(text(item.width))) block.width = text(item.width); if (gate.length) waiting.push({ block, gate }); options.lines?.set(`${id}/${block.id}`, item); return [block]; };
        if (kind === 'say' || kind === 'heading' || kind === 'image') {
          const words_ = kind === 'say' ? text(item.text) : '', heading = kind === 'heading' ? text(item.text) : text(item.heading), image = kind === 'image' ? text(item.url) : text(item.image);
          if (!words_ && !heading && !image && !options.editing) return [];
          return done({ id: idOf(item, `${id}_say_${++said}`.slice(0, 80)), kind: 'say', label: '', text: words_.slice(0, 4000), ...(heading ? { heading: heading.slice(0, 300) } : {}), ...(image ? { image } : {}) });
        }
        if (kind === 'note') return text(item.text) || options.editing ? done({ id: idOf(item, `${id}_note_${++said}`.slice(0, 80)), kind: 'note', label: '', text: text(item.text).slice(0, 4000) }) : [];
        if (kind === 'block') {
          const block = clone(obj(item.block));
          if (!text(block.kind)) return [];
          block.id = idOf(item, flowId(block.id, `${id}_${text(block.kind)}_${++said}`.slice(0, 80)));
          if (text(block.key)) { block.key = unique(flowId(block.key, block.id)); answers.set(`params.${block.key}`, { key: block.key, choice: block.kind === 'choice' }); }
          return done(block);
        }
        if (kind === 'widget') {
          const key = text(item.writes) ? unique(flowId(text(item.writes).replace(/^(params|outputs)\./, ''), 'answer')) : '';
          return done({ id: idOf(item, `${id}_widget_${++said}`.slice(0, 80)), kind: 'widget', label: text(item.label).slice(0, 200), widget: text(item.widget), version: text(item.version) || '1', config: clone(obj(item.config)), ...(key ? { key, required: item.required === true } : {}) });
        }
        const input = INPUTS[kind];
        if (!input) return [];
        asked += 1;
        const writes = text(item.writes).replace(/^(params|outputs)\./, ''), key = unique(flowId(writes.replace(/[.[\]]+/g, '__'), `q_${asked}`).slice(0, 80));
        const multiline = kind === 'text' && (obj(item.presentation).multiline === true || text(obj(item.presentation).style) === 'multiline');
        const list = ['select', 'multi'].includes(input) ? arr(item.options).map((option) => typeof option === 'object' ? obj(option) : { value: String(option), label: String(option) }) : [];
        const label = (option) => text(option.label || option.value).slice(0, 160);
        const extras = (option) => some({ icon: /^fa-/.test(text(option.icon)) ? text(option.icon) : '', description: text(option.description).slice(0, 300), image: text(option.image) });
        if (['select', 'multi'].includes(input) && !list.some(label) && !options.editing) return [];
        // An answer that says where the call goes makes this a choice, the block that routes. Its answer is the option's id.
        const choice = input === 'select' && (list.some(routed) || item.choice === true);
        if (text(item.writes)) answers.set(text(item.writes), { key, choice });
        const own = ownIds.has(text(item.id)) && flowId(item.id, '') !== key ? unique(flowId(item.id, key)) : key;
        const about = text(item.description) ? { description: text(item.description).slice(0, 1200) } : {};
        const kept = Object.fromEntries(SHARED.filter((name) => item[name] !== undefined && item[name] !== '').map((name) => [name, clone(item[name])]));
        if (choice) return done({ id: own, kind: 'choice', key, label: text(item.label).slice(0, 300), required: item.required === true, ...about, ...(kept.saves_to ? { saves_to: kept.saves_to } : {}), ...(['buttons', 'tiles', 'cards'].includes(kept.display) ? { display: kept.display } : {}),
          options: list.filter(label).slice(0, 20).map((option, n) => ({ id: flowId(text(option.value) || text(option.label), `option_${n + 1}`), label: label(option), ...extras(option),
            ...(text(option.outcome) ? { outcome: flowId(option.outcome, 'outcome') } : text(option.to) ? { to: text(option.to) } : {}) })) });
        return done({ id: own, kind: 'ask', key, label: text(item.label).slice(0, 300), input: text(item.input) && KINDS[text(item.input)] === kind ? text(item.input) : multiline ? 'paragraph' : input,
          options: list.filter(label).slice(0, 60).map((option, n) => ({ id: flowId(text(option.value) || text(option.label), `option_${n + 1}`), label: label(option), ...(text(option.value) ? { value: text(option.value).slice(0, 80) } : {}), ...extras(option) })),
          required: item.required === true, placeholder: text(item.placeholder).slice(0, 200), ...about, ...kept });
      });
      return { id, title: text(step.title).slice(0, 300), blocks, next: null, ...(step.conditions && Object.keys(obj(step.conditions)).length ? { when: clone(step.conditions) } : {}) };
    });
    if (!steps.length) steps.push({ id: 'page_1', title: '', blocks: [], next: null });
    const conditionsOf = (rule) => {
      const answer = answers.get(rule.path);
      if (!answer) return null;
      const value = answer.choice && typeof rule.value === 'string' ? flowId(rule.value, rule.value) : rule.value;
      return { match: 'all', rules: [{ field: `answers.${answer.key}`, operator: rule.operator, ...(value === undefined ? {} : { value }) }] };
    };
    waiting.forEach(({ block, gate }) => {
      const all = gate.map((entry) => entry.conditions || conditionsOf(entry.rule)).filter(Boolean);
      if (all.length) block.when = all.length === 1 ? all[0] : { match: 'all', rules: all };
    });
    stored.forEach((step, index) => { const rule = !steps[index].when && text(step.when) ? ruleOf(step.when) : null, when = rule && conditionsOf(rule); if (when) steps[index].when = when; });
    const goesTo = (value, index) => value === undefined ? (steps[index + 1] ? steps[index + 1].id : null) : pageIds.get(text(value)) ?? null;
    steps.forEach((step, index) => {
      const next = obj(stored[index]).next, branched = obj(next);
      // A rule the condition contract cannot say is left out: the call goes on as it would without it.
      const branches = arr(branched.branches).map(obj).flatMap((branch) => {
        const rule = ruleOf(branch.when), when = branch.conditions ? clone(branch.conditions) : rule && conditionsOf(rule);
        return when ? [{ when, to: goesTo(branch.to, index) ?? '$finish' }] : [];
      });
      step.next = branches.length ? { branches, otherwise: goesTo(branched.otherwise, index) } : goesTo(Array.isArray(branched.branches) ? branched.otherwise : next, index);
      for (const block of step.blocks) if (block.kind === 'choice') for (const option of arr(block.options)) {
        if (!option.to) continue;
        const to = pageIds.get(text(option.to));
        // An answer that ends the call without saying how ends it as done.
        if (to) option.to = to; else { delete option.to; option.outcome = 'done'; finished = true; }
      }
    });
    const outcomes = arr(source.outcomes).map(obj).filter((outcome) => text(outcome.id)).map((outcome) => ({ ...clone(outcome), id: flowId(outcome.id, 'outcome'), label: text(outcome.label).slice(0, 120) }));
    if (finished && !outcomes.some((outcome) => outcome.id === 'done')) outcomes.push({ id: 'done', label: 'Done', color: '#667085', effects: [] });
    const start = pageIds.get(text(source.start)) || steps[0].id, about = obj(workflow), layout = text(source.layout);
    return {
      schema_version: 2, name: text(about.name || source.name).slice(0, 120) || 'Call script', description: text(about.description).slice(0, 1000),
      icon: /^fa-/.test(text(source.icon)) ? text(source.icon) : 'fa-phone-volume', color: /^#[0-9a-f]{6}$/i.test(text(source.color)) ? text(source.color) : '#2563eb', kind: 'call', audience: 'staff', start, steps, outcomes, entry: {},
      ...(Object.keys(obj(source.style)).length ? { style: clone(source.style) } : LAYOUTS.includes(layout) ? { style: { id: 'stage', params: { layout } } } : {}),
      metadata: { call_script_workflow: { id: text(about.id), ...(about.version ? { version: about.version } : {}) } }
    };
  }

  const KNOWN = {
    say: ['text', 'heading', 'image'], note: ['text'], widget: ['widget', 'version', 'config', 'key', 'required'],
    ask: ['key', 'input', 'options', 'required', 'placeholder', 'description', ...SHARED], choice: ['key', 'options', 'required', 'description', 'saves_to', 'display']
  };
  /** One block of a flow as a page's line. A block that says more than a line can is kept whole. */
  function itemOf(block) {
    const source = obj(block), kind = text(source.kind), known = KNOWN[kind], when = { ...(WIDTHS.includes(text(source.width)) ? { width: text(source.width) } : {}), ...(source.when && Object.keys(obj(source.when)).length ? { conditions: clone(source.when) } : {}) };
    const plain = known && Object.keys(source).every((key) => ['id', 'kind', 'label', 'when', 'width'].includes(key) || known.includes(key) || source[key] === undefined);
    if (!plain) { const { when: _when, id: _id, width: _width, ...rest } = source; return { id: text(source.id), kind: 'block', block: clone(rest), ...when }; }
    if (kind === 'say') return { id: text(source.id), kind: 'say', text: String(source.text ?? ''), ...some({ heading: source.heading, image: source.image }), ...when };
    if (kind === 'note') return { id: text(source.id), kind: 'note', text: String(source.text ?? ''), ...when };
    if (kind === 'widget') return { id: text(source.id), kind: 'widget', widget: text(source.widget), version: text(source.version) || '1', config: clone(obj(source.config)), ...some({ label: source.label, writes: text(source.key) && `params.${source.key}`, required: source.required === true }), ...when };
    const choice = kind === 'choice', input = choice ? 'select' : text(source.input) || 'text';
    return {
      id: text(source.id), kind: KINDS[input] || 'text', label: String(source.label ?? ''), writes: `params.${text(source.key)}`, ...(source.required ? { required: true } : {}), ...some({ placeholder: source.placeholder, description: source.description }),
      ...(input === 'paragraph' ? { presentation: { multiline: true } } : {}), ...(['phone', 'email', 'address'].includes(input) ? { input } : {}), ...(choice && !arr(source.options).some(routed) ? { choice: true } : {}),
      ...Object.fromEntries(SHARED.filter((name) => source[name] !== undefined && source[name] !== '').map((name) => [name, clone(source[name])])),
      ...(['select', 'multi'].includes(input) ? { options: arr(source.options).map(obj).map((option) => ({ value: text(option.value) || text(option.id), label: String(option.label ?? ''), ...some({ icon: option.icon, description: option.description, image: option.image, outcome: option.outcome, to: option.outcome ? '' : option.to }) })) } : {}), ...when
    };
  }
  /** What a flow's block says of its line; anything else the line had (how its answers look) is kept beside it. */
  const SAID = new Set(['id', 'kind', 'label', 'text', 'heading', 'image', 'url', 'media_id', 'alt', 'writes', 'required', 'options', 'placeholder', 'description', 'presentation', 'input', 'choice', 'when', 'conditions', 'widget', 'version', 'config', 'block', 'width', ...SHARED]);
  function lineOfBlock(block, was) {
    const line = itemOf(block), old = obj(was);
    if (!old.kind) return line;
    // A heading and a picture play as words: they stay what they were while that is all they say.
    if (line.kind === 'say' && old.kind === 'heading' && !text(line.text) && !text(line.image)) return { ...withRest(old, { id: line.id, kind: 'heading', text: text(line.heading) }), ...some({ width: line.width, conditions: line.conditions }) };
    if (line.kind === 'say' && old.kind === 'image' && !text(line.text) && !text(line.heading)) return { ...withRest(old, { id: line.id, kind: 'image', url: text(line.image), ...some({ alt: old.alt, media_id: text(line.image) === text(old.url) ? old.media_id : '' }) }), ...some({ width: line.width, conditions: line.conditions }) };
    const { multiline: _multiline, ...look } = obj(old.presentation);
    if (look.style === 'multiline') delete look.style;
    if (!isShown(line.kind) && Object.keys(look).length) line.presentation = { ...look, ...obj(line.presentation) };
    return withRest(old, line);
  }
  const withRest = (old, line) => ({ ...Object.fromEntries(Object.entries(old).filter(([key]) => !SAID.has(key))), ...line });
  /** An edited `call` flow as the call script it is: `before` keeps what a flow does not hold (its contract, its audiences). */
  function fromFlow(flow, before = {}) {
    const lineOf = new Map();
    toFlow({}, before, { editing: true, lines: lineOf });
    const source = obj(flow), kept = clone(obj(before)), was = new Map(arr(kept.steps).map((step) => [flowId(obj(step).id, ''), obj(step)])), steps = arr(source.steps).map(obj), ids = new Set(steps.map((step) => text(step.id)));
    const goes = (value) => { const to = text(value); return to && to !== '$finish' && ids.has(to) ? to : null; };
    delete kept.start; delete kept.layout; delete kept.style;
    const style = obj(source.style), layout = text(obj(style.params).layout);
    return declared({
      ...kept, schema_version: 1, name: text(source.name) || text(kept.name) || 'Call script', icon: text(source.icon) || 'fa-phone-volume', ...(text(source.color) ? { color: source.color } : {}), contract: { params: {}, outputs: {}, ...obj(kept.contract) },
      ...(text(source.start) && steps[0] && text(source.start) !== text(steps[0].id) ? { start: source.start } : {}),
      ...(style.id === 'stage' && LAYOUTS.includes(layout) ? { layout } : style.id ? { style: clone(style) } : {}),
      steps: steps.map((step, index) => {
        const old = was.get(text(step.id)) || {}, section = obj(arr(old.sections)[0]), next = step.next, following = steps[index + 1] ? text(steps[index + 1].id) : null;
        const branched = next && typeof next === 'object', on = goes(branched ? next.otherwise : next);
        const said = branched ? arr(next.branches).map(obj).map((branch) => { const when = expressionOf(branch.when); return { when, to: goes(branch.to) || '$finish', ...(when ? {} : { conditions: clone(branch.when) }) }; }) : [];
        const { sections: _sections, items: _items, design: _design, next: _next, when: _when, conditions: _conditions, ...rest } = old;
        return { audience: ['internal'], ...rest, id: text(step.id), title: text(step.title), sections: [{ id: text(section.id) || `${text(step.id)}_1`, title: '', items: arr(step.blocks).map((block) => lineOfBlock(block, lineOf.get(`${text(step.id)}/${text(obj(block).id)}`))) }],
          ...(step.when && Object.keys(obj(step.when)).length ? { conditions: clone(step.when) } : {}), ...(said.length ? { next: { branches: said, otherwise: on } } : on !== following ? { next: on } : {}) };
      }),
      ...(arr(source.outcomes).length ? { outcomes: clone(source.outcomes) } : { outcomes: [] })
    });
  }
  /** A script that lists its answers (its contract) lists every question's, or it could not be saved. */
  function declared(definition) {
    const params = obj(obj(definition.contract).params);
    if (Object.keys(params).length) for (const item of definition.steps.flatMap(lines)) {
      const key = text(item.writes).match(/^params\.(\w+)/)?.[1];
      if (key && !params[key]) params[key] = { type: ['number', 'currency', 'percent'].includes(item.kind) ? 'number' : item.kind === 'boolean' ? 'boolean' : 'string', label: text(item.label) || key };
    }
    return definition;
  }

  const api = { SHOWN, LAYOUTS, INPUTS, isShown, sections, lines, page, pages, playable, isDrawn, settle, words, layoutOf, ruleOf, expressionOf, toFlow, fromFlow, itemOf };
  root.FMWorkflowLines = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

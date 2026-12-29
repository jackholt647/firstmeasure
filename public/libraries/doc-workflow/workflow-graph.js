/*
 * The branches of a workflow (docs/architecture/flows.md, "One editor"): one way to read and change where every page
 * goes, for both kinds of definition the workflow editor opens. The Map view draws what this returns and changes it only
 * through this, so a page strip, a map and a run always agree.
 *
 *   workflow  a document workflow or call script (documents/workflows/schemas.ts): pages play in their order unless
 *             `step.next` says otherwise (absent: the following page, null: the end, an id, or `{ branches: [{ when, to }],
 *             otherwise }` with `when` an expression), or the answer to a choice does (`option.to`, `option.outcome`)
 *   flow      a staff workflow (flows/contracts.ts, schema 2): `next` is always said, `when` is the condition contract
 *
 *   const graph = FMWorkflowGraph.of(definition, { icon, words, newField, syncStep, text })
 *   graph.steps() -> [{ id, title, n, lines, exits: [{ id, kind, label, target, following }] }]    graph.outcomes()
 *   graph.connect(stepId, exitId, { step } | { outcome } | { end: true } | {})    graph.addStep, addBranch, removeStep, ...
 *
 * Every change is made in the definition given. Loads in a page (window.FMWorkflowGraph) and in node (module.exports).
 */
(function () {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  const FINISH = '$finish';
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  /** A filled-in value reads as its name: {{contact.first_name}} is [first name]. */
  const inWords = (value) => String(value).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_all, path) => `[${path.split('.').pop().replace(/_+/g, ' ').trim()}]`);
  const text = (value) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value).trim() : '';
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
  const slug = (value, fallback) => text(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || fallback;
  const unique = (base, taken) => { let id = base, n = 2; while (taken.has(id)) id = `${base}_${n++}`; return id; };
  const OUTCOME_COLORS = ['#16a34a', '#2563eb', '#f59e0b', '#667085', '#dc2626', '#7a271a', '#7c3aed'];
  /** What decides where a page goes: one answer picked from choices that are written in it. */
  const CHOICE_KINDS = new Set(['select', 'choice_group']);
  const CHOICE_BLOCKS = new Set(['choice']);

  // ── A rule in words: { key, op, value } ──────────────────────────────────
  const OPS = ['equals', 'not_equals', 'is_present', 'is_missing', 'greater_than', 'less_than'];
  const needsValue = (op) => op !== 'is_present' && op !== 'is_missing';
  const number = (value) => text(value) !== '' && Number.isFinite(Number(value));
  const literal = (value) => number(value) ? String(Number(value)) : text(value) === 'true' || text(value) === 'false' ? text(value) : `'${text(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const SIGN = { equals: '==', not_equals: '!=', greater_than: '>', less_than: '<' };
  /** An expression a person can read as one rule, or null (a longer one is shown as it is written). */
  function ruleOfExpression(source) {
    const body = text(source).replace(/^\{\{\s*|\s*\}\}$/g, '').trim();
    let match = body.match(/^(!?)\s*((?:params|outputs)\.[\w.]+)$/);
    if (match) return { key: match[2], op: match[1] ? 'is_missing' : 'is_present', value: '' };
    match = body.match(/^((?:params|outputs)\.[\w.]+)\s*(===?|!==?|>|<)\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|-?[\d.]+|true|false)$/);
    if (!match) return null;
    const op = Object.keys(SIGN).find((id) => SIGN[id] === match[2].slice(0, 2).replace('===', '=='));
    return { key: match[1], op, value: /^['"]/.test(match[3]) ? match[3].slice(1, -1).replace(/\\(.)/g, '$1') : match[3] };
  }
  const expressionOf = (rule) => rule.op === 'is_present' ? `{{ ${rule.key} }}` : rule.op === 'is_missing' ? `{{ !${rule.key} }}` : `{{ ${rule.key} ${SIGN[rule.op] || '=='} ${literal(rule.value)} }}`;
  function ruleOfConditions(value) {
    const group = obj(value), list = Array.isArray(group.rules) ? group.rules : group.field ? [group] : [];
    if (list.length !== 1 || list[0].rules || !text(list[0].field)) return null;
    const rule = list[0], op = text(rule.operator) || 'equals';
    return OPS.includes(op) && !(rule.value && typeof rule.value === 'object') ? { key: text(rule.field), op, value: text(rule.value) } : null;
  }
  const plain = (value) => text(value) === 'true' || text(value) === 'false' ? text(value) === 'true' : number(value) ? Number(value) : text(value);
  const conditionsOf = (rule) => ({ match: 'all', rules: [{ field: rule.key, operator: rule.op, ...(needsValue(rule.op) ? { value: plain(rule.value) } : {}) }] });

  // ── The two kinds of definition ──────────────────────────────────────────
  /** How a page's lines are read (workflow-lines.js, loaded beside this file; in node, required). */
  const pageLines = () => root.FMWorkflowLines || (typeof module !== 'undefined' && module.exports && typeof require === 'function' ? require('./workflow-lines.js') : null);
  const SHOWN_ICONS = { say: 'fa-comment', heading: 'fa-heading', note: 'fa-note-sticky', image: 'fa-image', widget: 'fa-puzzle-piece' };
  /**
   * What is on one page, in reading order: its questions `{ kind, label, writes, item, home }`, where `home` is what holds
   * the options, and what is only shown `{ kind, shown: true, label, item }`. `item` is the stored line itself, so a change
   * is made in it; a page still held as a drawing gives copies until it is changed (`settled`).
   */
  function pageParts(step) {
    const reader = pageLines(), stored = arr(step.sections).flatMap((section) => arr(obj(section).items));
    const items = reader?.isDrawn(step) ? reader.lines(step) : stored.length ? stored : arr(step.items);
    return items.map(obj).map((item) => {
      const kind = text(item.kind) || 'text', block = kind === 'block' ? obj(item.block) : null;
      // A call script keeps a question that says more than a line can as the block it is.
      if (block && CHOICE_BLOCKS.has(block.kind)) return { kind: 'select', label: text(block.label), writes: text(block.key) && `params.${text(block.key)}`, item, home: block, block: true };
      if (block || reader?.isShown(kind)) return { kind, shown: true, label: inWords(reader?.words(item) || ''), item };
      return { kind, label: text(item.label), writes: text(item.writes), item, home: item };
    });
  }
  /** A page that is still a drawing becomes its lines, so what is changed on it is stored once. */
  const settled = (step) => { const reader = pageLines(); return reader?.isDrawn(step) ? reader.settle(step) : step; };
  const optionObject = (option) => typeof option === 'string' || typeof option === 'number' ? { value: String(option), label: String(option) } : obj(option);

  function workflowDialect(definition, hooks) {
    const steps = () => arr(definition.steps);
    const fields = (step) => pageParts(step).filter((part) => part.home);
    const choicesOf = (step) => fields(step).filter((part) => CHOICE_KINDS.has(part.kind) && arr(part.home.options).length);
    const declare = (path, label) => {
      const [area, key] = path.split('.'), contract = definition.contract = obj(definition.contract), declared = obj(contract[area]);
      if (Object.keys(declared).length && !declared[key]) contract[area] = { ...declared, [key]: { type: 'string', label } };
    };
    /** A choice only decides something when its answer is kept. */
    const keep = (part) => {
      if (part.writes) return;
      const taken = new Set(steps().flatMap(fields).map((entry) => entry.writes));
      const path = unique(`params.${slug(part.label, 'choice')}`, taken);
      part.home.writes = path;
      declare(path, part.label);
    };
    return {
      kind: 'workflow', scope: 'params',
      steps,
      title: (step, index) => text(step.title) || hooks.text('page_n', 'Page {n}', { n: index + 1 }),
      lines: (step) => pageParts(step).filter((part) => part.kind !== 'divider').map((part) => part.shown
        ? { icon: part.kind === 'block' ? hooks.icon(text(obj(part.item.block).kind), part.item.block) : SHOWN_ICONS[part.kind], text: part.label || hooks.text(`line_${part.kind}`, { say: 'Words', heading: 'Heading', note: 'Note', image: 'Picture', widget: 'Widget', block: 'Action' }[part.kind] || part.kind), shown: part.kind }
        : { icon: hooks.icon(part.kind), text: part.label || part.kind }),
      choices: (step) => choicesOf(step).map((part, index) => ({
        id: String(index), label: part.label, item: part.item, options: () => arr(part.home.options).map(optionObject),
        set: (options) => { const own = choicesOf(settled(step))[index]; own.home.options = clone(options).map((option) => { if (!own.block || text(option.id)) return option; const { value, ...rest } = option; return { id: value, ...rest }; }); keep(own); }
      })),
      optionLabel: (option) => text(option.label) || text(option.value) || text(option.id),
      newOption: (options, label) => ({ value: unique(slug(label, 'option'), new Set(options.map((option) => text(option.value)))), label }),
      answers: () => { const seen = new Map(); steps().flatMap(fields).forEach((part) => { const path = part.writes; if (path && !seen.has(path)) seen.set(path, { key: path, label: part.label || path, options: arr(part.home.options).map(optionObject).map((option) => ({ value: text(option.value) || text(option.id), label: text(option.label) || text(option.value) })) }); }); return [...seen.values()]; },
      following: (index) => text(obj(steps()[index + 1]).id),
      setNext: (step, value) => { if (value === undefined) delete step.next; else step.next = value; },
      // A rule an expression cannot say is a call script's, kept as conditions over its answers.
      ruleOf: (when, branch) => ruleOfExpression(when) || ((rule) => rule && { ...rule, key: rule.key.replace(/^answers\./, 'params.') })(ruleOfConditions(obj(branch).conditions)), whenOf: expressionOf, blankWhen: () => '',
      newStep: (id, title) => ({ id, title, audience: ['internal'], sections: [] }),
      addChoice(step, label, labels) {
        const taken = new Set(steps().flatMap(fields).map((entry) => entry.writes)), writes = unique(`params.${slug(label, 'choice')}`, taken);
        const item = { kind: 'select', label, writes, required: true, options: labels.map((entry, index) => ({ value: `option_${index + 1}`, label: entry })) };
        declare(writes, label);
        if (hooks.newField) hooks.newField(step, item);
        else if (arr(settled(step).sections).length) { const section = step.sections[step.sections.length - 1]; section.items = [...arr(section.items), item]; }
        else step.items = [...arr(step.items), item];
      },
      outcomeRefs: () => [],
      idPrefix: 'page'
    };
  }

  function flowDialect(definition, hooks) {
    const steps = () => arr(definition.steps);
    const blocks = (step) => arr(step.blocks).flatMap((block) => block.kind === 'group' ? arr(block.blocks) : [block]);
    const keys = () => new Set(steps().flatMap(blocks).map((block) => text(block.key)).filter(Boolean));
    return {
      kind: 'flow', scope: 'answers',
      steps,
      title: (step) => text(step.title) || text(step.id),
      lines: (step) => arr(step.blocks).map((block) => ({ icon: hooks.icon(block.kind, block), text: hooks.line ? hooks.line(block) : text(block.label) || text(block.text) || text(block.kind) })),
      choices: (step) => blocks(step).filter((block) => block.kind === 'choice' && arr(block.options).length).map((block) => ({
        id: text(block.id), label: text(block.label), options: () => arr(block.options).map(obj), set: (options) => { block.options = options; }
      })),
      optionLabel: (option) => text(option.label) || text(option.id),
      newOption: (options, label) => ({ id: unique('option_1', new Set(options.map((option) => text(option.id)))).replace(/^option_1_(\d+)$/, 'option_$1'), label }),
      answers: () => { const seen = new Map(); steps().flatMap(blocks).forEach((block) => { const key = text(block.key); if (key && !seen.has(key)) seen.set(key, { key: `answers.${key}`, label: text(block.label) || key, options: arr(block.options).map((option) => ({ value: text(option.value) || text(option.id), label: text(option.label) || text(option.id) })) }); }); return [...seen.values()]; },
      following: () => '',
      setNext: (step, value) => { step.next = value === undefined ? null : value; },
      ruleOf: ruleOfConditions, whenOf: conditionsOf, blankWhen: () => ({ match: 'all', rules: [] }),
      newStep: (id, title) => ({ id, title, blocks: [], next: null }),
      addChoice(step, label, labels) {
        const taken = new Set(arr(step.blocks).map((block) => text(block.id)));
        step.blocks = [...arr(step.blocks), { id: unique('choice_1', taken), kind: 'choice', label, key: unique('choice_1', keys()), required: true, options: labels.map((entry, index) => ({ id: `option_${index + 1}`, label: entry })) }];
      },
      /** A block that ends the run where it stands: an outcome, or the buttons at the end. */
      outcomeRefs: (step) => arr(step.blocks).filter((block) => block.kind === 'outcome' || block.kind === 'buttons'),
      idPrefix: 'step'
    };
  }

  function of(definition, given = {}) {
    const hooks = { icon: () => 'fa-circle-question', text: (_key, fallback, values) => fallback.replace(/\{(\w+)\}/g, (_all, name) => values?.[name] ?? ''), ...given };
    const d = Number(definition.schema_version) === 2 ? flowDialect(definition, hooks) : workflowDialect(definition, hooks);
    const byId = (id) => d.steps().find((step) => text(step.id) === id);
    const indexOf = (id) => d.steps().findIndex((step) => text(step.id) === id);
    const touched = (step) => { if (step) hooks.syncStep?.(step); };
    const start = () => byId(text(definition.start)) ? text(definition.start) : text(obj(d.steps()[0]).id);
    /** Where `next` leads as a target: a step, the end, or the page that follows. */
    const targetOf = (value, index) => {
      if (value === undefined) { const id = d.following(index); return id ? { step: id, following: true } : { end: true, following: true }; }
      return !value || value === FINISH ? { end: true } : { step: value };
    };
    const optionTarget = (option) => text(option.outcome) ? { outcome: text(option.outcome) } : text(option.to) === FINISH ? { end: true } : text(option.to) ? { step: text(option.to) } : null;

    /** Every way out of a page: its choices' options, its rules, then where it goes on to. */
    function exits(step) {
      const index = indexOf(text(step.id)), list = [], next = step.next, branched = !!next && typeof next === 'object';
      for (const choice of d.choices(step)) {
        const options = choice.options();
        // A document's plain question is not a branch until one of its answers goes somewhere.
        if (d.kind === 'workflow' && !options.some(optionTarget)) continue;
        options.forEach((option, at) => list.push({ id: `option:${choice.id}:${at}`, kind: 'option', choice: choice.label, label: d.optionLabel(option), target: optionTarget(option) }));
      }
      if (branched) arr(next.branches).forEach((branch, at) => list.push({ id: `rule:${at}`, kind: 'rule', rule: d.ruleOf(branch.when, branch), when: branch.when, ...(branch.conditions ? { conditions: branch.conditions } : {}), target: targetOf(branch.to) }));
      const ends = d.outcomeRefs(step);
      ends.filter((block) => block.kind === 'outcome').forEach((block) => list.push({ id: `block:${block.id}`, kind: 'block', target: block.outcome ? { outcome: text(block.outcome) } : null }));
      const routed = list.filter((exit) => exit.kind === 'option'), open = !routed.length || routed.some((exit) => !exit.target);
      const goesOn = branched ? targetOf(next.otherwise === undefined ? d.kind === 'workflow' ? undefined : null : next.otherwise, index) : targetOf(next, index);
      // A page whose every answer goes somewhere, or that ends the run, has no "then" unless one is written.
      if (branched || (open && !ends.length) || (next !== undefined && next !== null)) list.push({ id: 'next', kind: 'next', otherwise: branched || routed.length > 0, target: goesOn });
      return list;
    }

    const api = {
      kind: d.kind, definition, FINISH, start,
      step: byId,
      steps: () => d.steps().map((step, index) => ({ id: text(step.id), n: index + 1, title: d.title(step, index), named: !!text(step.title), lines: d.lines(step), exits: exits(step), when: !!text(step.when) || !!text(step.when_expr) || !!Object.keys(obj(step.conditions)).length || !!Object.keys(obj(step.when)).length })),
      exits: (id) => exits(byId(id) || {}),
      outcomes: () => arr(definition.outcomes),
      /** Whether outcomes mean something here: a run of a staff workflow or a call ends with one; a document is finished. */
      hasOutcomes: () => hooks.outcomes === undefined ? d.kind === 'flow' : hooks.outcomes === true,
      answers: d.answers,
      choices: (id) => d.choices(byId(id) || {}).map((choice) => ({ id: choice.id, label: choice.label, routed: choice.options().some(optionTarget), ...(choice.item ? { item: choice.item } : {}) })),
      optionLabel(stepId, exitId) { const [, at, option] = exitId.split(':'), choice = d.choices(byId(stepId) || {}).find((entry) => entry.id === at); return choice ? d.optionLabel(obj(choice.options()[option])) : ''; },
      /** The pages a run can be on, from the start. */
      reached() {
        const seen = new Set(), queue = [start()];
        while (queue.length) {
          const id = queue.shift(), step = byId(id);
          if (!step || seen.has(id)) continue;
          seen.add(id);
          exits(step).forEach((exit) => { if (exit.target?.step) queue.push(exit.target.step); });
        }
        return seen;
      },
      /** Whether going from one page to another would come back around (a document is filled in once, forward). */
      loops(from, to) {
        const seen = new Set(), queue = [to];
        while (queue.length) {
          const id = queue.shift();
          if (id === from) return true;
          if (seen.has(id)) continue;
          seen.add(id);
          const step = byId(id);
          if (step) exits(step).forEach((exit) => { if (exit.target?.step) queue.push(exit.target.step); });
        }
        return false;
      },

      connect(stepId, exitId, target = {}) {
        const step = byId(stepId);
        if (!step) return false;
        const [type, at, option] = exitId.split(':');
        if (type === 'option') {
          const choice = d.choices(step).find((entry) => entry.id === at), options = choice?.options();
          if (!options?.[option]) return false;
          const { to, outcome, ...rest } = options[option];
          options[option] = target.step ? { ...rest, to: target.step } : target.outcome ? { ...rest, outcome: target.outcome } : target.end && d.kind === 'workflow' ? { ...rest, to: FINISH } : rest;
          choice.set(options);
        } else if (type === 'rule') {
          const branch = arr(obj(step.next).branches)[at];
          if (!branch) return false;
          branch.to = target.step || FINISH;
        } else if (type === 'block') {
          const block = d.outcomeRefs(step).find((entry) => entry.id === exitId.slice(6));
          if (!block || !target.outcome) return false;
          block.outcome = target.outcome;
        } else {
          const following = d.following(indexOf(stepId)), value = target.step ? target.step === following ? undefined : target.step : target.end ? following || d.kind === 'flow' ? null : undefined : undefined;
          if (step.next && typeof step.next === 'object') { if (value === undefined && d.kind === 'workflow') delete step.next.otherwise; else step.next.otherwise = value ?? null; }
          else d.setNext(step, value);
        }
        touched(step);
        return true;
      },
      /** A new page after this one. Reached from `exitId` when given; it goes on to where the page went before. */
      addStep(afterId, { title, exitId } = {}) {
        const taken = new Set(d.steps().map((entry) => text(entry.id))), n = d.steps().length + 1;
        const step = d.newStep(unique(`${d.idPrefix}_${n}`, taken), title || hooks.text('page_n', 'Page {n}', { n }));
        hooks.newStep?.(step);
        return api.insertStep(step, afterId, exitId);
      },
      /** The same for a page that is already made (a copy). What it said about where it goes is not kept. */
      insertStep(step, afterId, exitId) {
        delete step.next;
        const from = byId(afterId), at = from ? indexOf(afterId) + 1 : d.steps().length;
        const next = from?.next, on = next && typeof next === 'object' ? next.otherwise : next;
        const wasFollowing = from ? d.following(at - 1) : '';
        d.steps().splice(at, 0, step);
        if (!from) { if (d.kind === 'workflow' && at > 0 && d.steps()[at - 1].next === undefined) d.steps()[at - 1].next = null; }
        else if (!exitId || exitId === 'next') {
          d.setNext(step, on === undefined || on === null && d.kind === 'flow' ? undefined : on);
          if (next && typeof next === 'object') { if (d.kind === 'workflow') delete next.otherwise; else next.otherwise = step.id; }
          else d.setNext(from, d.kind === 'workflow' ? undefined : step.id);
        } else {
          // Off a branch: the page keeps going where it went, and the new page joins it there.
          if (d.kind === 'workflow' && next === undefined) from.next = wasFollowing || null;
          else if (d.kind === 'workflow' && next && typeof next === 'object' && next.otherwise === undefined) next.otherwise = wasFollowing || null;
          d.setNext(step, on === undefined ? undefined : typeof on === 'string' && on !== d.following(at) ? on : on === null ? null : undefined);
          if (d.kind === 'flow') step.next = typeof on === 'string' ? on : null;
          api.connect(afterId, exitId, { step: step.id });
        }
        touched(from);
        return step.id;
      },
      /** Takes a page out; what led to it goes on to where it went. */
      removeStep(id) {
        const index = indexOf(id), step = byId(id);
        if (!step || d.steps().length < 2) return false;
        const next = step.next && typeof step.next === 'object' ? step.next.otherwise : step.next, on = targetOf(next, index), before = d.steps()[index - 1];
        const to = on.step && on.step !== id ? on.step : null, starting = start() === id;
        // The page before went on to this one only by its place: it now goes where this one went.
        if (d.kind === 'workflow' && before && next !== undefined) {
          if (before.next === undefined) before.next = to;
          else if (before.next && typeof before.next === 'object' && before.next.otherwise === undefined) before.next.otherwise = to;
        }
        d.steps().splice(index, 1);
        for (const other of d.steps()) {
          if (other.next === id) other.next = to;
          else if (other.next && typeof other.next === 'object') {
            arr(other.next.branches).forEach((branch) => { if (branch.to === id) branch.to = to || FINISH; });
            if (other.next.otherwise === id) other.next.otherwise = to;
          }
          for (const choice of d.choices(other)) {
            const options = choice.options();
            if (!options.some((option) => option.to === id)) continue;
            choice.set(options.map((option) => { if (option.to !== id) return option; const { to: _gone, ...rest } = option; return to ? { ...rest, to } : d.kind === 'workflow' ? { ...rest, to: FINISH } : rest; }));
            touched(other);
          }
        }
        if (text(definition.start) || d.kind === 'flow') { if (starting) definition.start = to || text(d.steps()[0].id); }
        const places = obj(obj(definition.metadata).map);
        delete places[id];
        api.tidyNext();
        return true;
      },
      rename(id, title) { const step = byId(id); if (!step) return false; step.title = text(title); return true; },
      renameExit(stepId, exitId, label) {
        const step = byId(stepId), [type, at, option] = exitId.split(':'), choice = type === 'option' && step ? d.choices(step).find((entry) => entry.id === at) : null, options = choice?.options();
        if (!options?.[option] || !text(label)) return false;
        options[option] = { ...options[option], label: text(label) };
        choice.set(options);
        touched(step);
        return true;
      },
      setStart(id) {
        if (!byId(id)) return false;
        if (d.kind === 'workflow' && id === text(d.steps()[0].id)) delete definition.start; else definition.start = id;
        return true;
      },
      /** One more way out: an answer of a question on the page (`choiceId`, or a new question). Returns its exit's id. */
      addBranch(stepId, choiceId) {
        const step = byId(stepId);
        if (!step) return '';
        let list = d.choices(step), choice = choiceId === undefined ? null : list.find((entry) => entry.id === choiceId);
        if (!choice) {
          d.addChoice(step, hooks.text('new_choice', 'What happens next?'), [1, 2].map((n) => hooks.text('option_n', 'Option {n}', { n })));
          list = d.choices(step);
          choice = list[list.length - 1];
          touched(step);
          return `option:${choice.id}:0`;
        }
        const options = choice.options();
        // The first branch of a question that decided nothing is its first answer; after that, one more answer.
        if (d.kind === 'workflow' && !options.some(optionTarget)) return `option:${choice.id}:0`;
        choice.set([...options, d.newOption(options, hooks.text('option_n', 'Option {n}', { n: options.length + 1 }))]);
        touched(step);
        return `option:${choice.id}:${options.length}`;
      },
      addRule(stepId, rule) {
        const step = byId(stepId);
        if (!step) return '';
        const index = indexOf(stepId), now = step.next;
        if (!now || typeof now !== 'object') step.next = { branches: [], ...(now === undefined && d.kind === 'workflow' ? {} : { otherwise: now ?? null }) };
        const other = d.steps().find((entry) => entry !== step && text(entry.id) !== d.following(index));
        step.next.branches = [...arr(step.next.branches), { when: rule ? d.whenOf(rule) : d.blankWhen(), to: text(other?.id) || FINISH }];
        return `rule:${step.next.branches.length - 1}`;
      },
      setRule(stepId, exitId, rule) { const branch = arr(obj(byId(stepId)?.next).branches)[exitId.split(':')[1]]; if (!branch) return false; branch.when = typeof rule === 'string' || !rule.op ? rule : d.whenOf(rule); delete branch.conditions; return true; },
      /** Takes a way out away: the answer itself, the rule, or where the page goes on to. */
      removeExit(stepId, exitId) {
        const step = byId(stepId), [type, at, option] = exitId.split(':');
        if (!step) return false;
        if (type === 'option') {
          const choice = d.choices(step).find((entry) => entry.id === at), options = choice?.options();
          if (!options || options.length < 2) return api.connect(stepId, exitId, {});
          options.splice(Number(option), 1);
          choice.set(options);
          touched(step);
          return true;
        }
        if (type === 'rule') {
          step.next.branches.splice(Number(at), 1);
          if (!step.next.branches.length) d.setNext(step, step.next.otherwise);
          return true;
        }
        return type === 'next' ? api.connect(stepId, exitId, { end: true }) : false;
      },
      addOutcome(label) {
        const list = definition.outcomes = arr(definition.outcomes), taken = new Set(list.map((outcome) => outcome.id));
        const outcome = { id: unique('outcome_1', taken).replace(/^outcome_1_(\d+)$/, 'outcome_$1'), label: label || hooks.text('new_outcome', 'New outcome'), color: OUTCOME_COLORS[list.length % OUTCOME_COLORS.length], ...(d.kind === 'flow' ? { effects: [] } : {}) };
        list.push(outcome);
        return outcome.id;
      },
      removeOutcome(id) {
        definition.outcomes = arr(definition.outcomes).filter((outcome) => outcome.id !== id);
        for (const step of d.steps()) {
          if (d.kind === 'flow') step.blocks = arr(step.blocks).filter((block) => !(block.kind === 'outcome' && block.outcome === id));
          for (const choice of d.choices(step)) {
            const options = choice.options();
            if (options.some((option) => option.outcome === id)) { choice.set(options.map((option) => { if (option.outcome !== id) return option; const { outcome: _gone, ...rest } = option; return rest; })); touched(step); }
          }
        }
        delete obj(obj(definition.metadata).map)[`outcome:${id}`];
      },
      /** What a page says about the page right after it is what it would do anyway: said once, by its place. */
      tidyNext() {
        if (d.kind !== 'workflow') return;
        d.steps().forEach((step, index) => {
          const following = d.following(index);
          if (step.next !== undefined && (step.next || '') === following) delete step.next;
        });
      },

      // ── Where the cards are put by hand (`metadata.map`); without it the map lays itself out ──
      place(id) { const at = obj(obj(definition.metadata).map)[id]; return at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: at.x, y: at.y } : null; },
      move(id, at) { definition.metadata = { ...obj(definition.metadata) }; definition.metadata.map = { ...obj(definition.metadata.map), [id]: { x: Math.round(at.x), y: Math.round(at.y) } }; },
      get placed() { return Object.keys(obj(obj(definition.metadata).map)).length > 0; },
      tidy() { if (definition.metadata) delete definition.metadata.map; }
    };
    return api;
  }

  const FMWorkflowGraph = { of, OPS, needsValue, ruleOfExpression, expressionOf, ruleOfConditions, conditionsOf, pageParts, FINISH };
  root.FMWorkflowGraph = FMWorkflowGraph;
  if (typeof module !== 'undefined' && module.exports) module.exports = FMWorkflowGraph;
})();

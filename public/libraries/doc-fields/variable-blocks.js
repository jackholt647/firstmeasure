/* public/libraries/doc-fields/variable-blocks.js
 *
 * Variables inside a template's text (docs/architecture/document-variables.md): put one in, turn words into one, turn
 * one into words, and find every one a template prints. Pure: each function returns new blocks and leaves every other
 * run, and all formatting, as it was. The template editor and the assistant's tools on the server both use this file.
 *
 * A variable is a run with `bind`, or `{{...}}` inside a run's text. Positions count characters in a block, and one
 * variable counts as one character.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMVariableBlocks = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const TOKEN = /\{\{([\s\S]+?)\}\}/g;
  const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const bare = (expr) => { const text = String(expr ?? '').trim(), inner = /^\{\{([\s\S]*)\}\}$/.exec(text); return inner && !inner[1].includes('{{') ? inner[1].trim() : text; };
  const isBound = (run) => typeof run.bind === 'string' && !!run.bind.trim();
  const hasTokens = (run) => !isBound(run) && run.literal !== true && /\{\{[\s\S]+?\}\}/.test(String(run.text ?? ''));

  /** A run's look: everything about it but what it says. */
  function look(run) {
    const { text: _text, bind: _bind, binding: _binding, id: _id, literal: _literal, base: _base, format: _format, ...style } = run || {};
    return style;
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /** A run's characters as [from, to] places in its stored text; a variable is one character. */
  function cells(run) {
    if (isBound(run)) return [[0, 0]];
    const text = String(run.text ?? ''), out = [];
    let at = 0;
    const plain = (to) => { while (at < to) { const size = text.codePointAt(at) > 0xffff ? 2 : 1; for (let part = 0; part < size; part += 1) out.push([at + part, at + part + 1]); at += size; } };
    if (hasTokens(run)) for (const match of text.matchAll(TOKEN)) { plain(match.index); out.push([match.index, match.index + match[0].length]); at = match.index + match[0].length; }
    plain(text.length);
    return out;
  }
  const lengthOf = (block) => (block.runs || []).reduce((total, run) => total + cells(run).length, 0);

  /** The block's runs cut at a position: what is before it, what is after it, and the run it is in. */
  function cut(runs, offset) {
    const before = [], after = [];
    let at = 0, owner = null;
    for (const run of runs) {
      const places = cells(run), end = at + places.length;
      if (end <= offset) { before.push(run); if (places.length || !owner) owner = run; }
      else if (at >= offset) after.push(run);
      else {
        const raw = places[offset - at][0], text = String(run.text);
        before.push({ ...run, text: text.slice(0, raw) });
        const { id: _id, ...rest } = run;
        after.push({ ...rest, text: text.slice(raw) });
        owner = run;
      }
      at = end;
    }
    return { before, after, owner: owner || after[0] || {} };
  }

  function tidy(runs) {
    const out = [];
    for (const run of runs) {
      if (!isBound(run) && String(run.text ?? '') === '') continue;
      const last = out[out.length - 1];
      if (last && !isBound(last) && !isBound(run) && (last.literal === true) === (run.literal === true) && last.format === run.format && same(look(last), look(run))) out[out.length - 1] = { ...last, text: String(last.text ?? '') + String(run.text ?? '') };
      else out.push(run);
    }
    return out.length ? out : [{ ...look(runs[0]), text: '' }];
  }
  const replaceBlock = (blocks, index, runs) => blocks.map((block, at) => at === index ? { ...block, runs } : block);
  const blockAt = (blocks, index) => { const block = blocks[index]; if (!block || !Array.isArray(block.runs)) throw new Error('There is no text there.'); return block; };
  const variable = (style, expr) => ({ ...look(style), text: '', bind: bare(expr) });

  /** Puts a variable at a position, with the look of the text before it. */
  function insert(blocks, place, expr) {
    const block = blockAt(blocks, place.block), { before, after, owner } = cut(block.runs, Math.max(0, Math.min(place.offset, lengthOf(block))));
    const added = variable(owner, expr), runs = tidy([...before, added, ...after]);
    return { blocks: replaceBlock(blocks, place.block, runs), run: [place.block, runs.indexOf(added)] };
  }
  /** Turns the words between two positions into a variable, with the look of their first character. */
  function wrap(blocks, range, expr) {
    const block = blockAt(blocks, range.block), from = Math.max(0, Math.min(range.from, range.to)), to = Math.min(lengthOf(block), Math.max(range.from, range.to));
    if (from === to) return insert(blocks, { block: range.block, offset: from }, expr);
    const head = cut(block.runs, from), words = cut(head.after, to - from);
    const added = variable(words.before.find((run) => cells(run).length) || head.owner, expr), runs = tidy([...head.before, added, ...words.after]);
    return { blocks: replaceBlock(blocks, range.block, runs), run: [range.block, runs.indexOf(added)] };
  }

  const tokenAt = (run, index) => [...String(run.text ?? '').matchAll(TOKEN)][index];
  const swapToken = (run, index, put) => { const match = tokenAt(run, index); if (!match) throw new Error('There is no variable there.'); return { ...run, text: String(run.text).slice(0, match.index) + put + String(run.text).slice(match.index + match[0].length) }; };
  const runAt = (blocks, place) => { const run = blockAt(blocks, place.block).runs[place.run]; if (!run || !(isBound(run) || hasTokens(run))) throw new Error('There is no variable there.'); return run; };
  const replaceRun = (blocks, place, run) => replaceBlock(blocks, place.block, blocks[place.block].runs.map((entry, at) => at === place.run ? run : entry));

  /** Writes another formula where one was. */
  function setExpr(blocks, place, expr) {
    const run = runAt(blocks, place);
    return replaceRun(blocks, place, isBound(run) ? { ...run, bind: bare(expr) } : swapToken(run, place.token || 0, `{{${bare(expr)}}}`));
  }
  /** Turns a variable into words, with its look. The words are the person's: never a sample. */
  function toText(blocks, place, words) {
    const run = runAt(blocks, place), text = String(words ?? '');
    const next = isBound(run) ? { ...look(run), text, ...(text.includes('{{') ? { literal: true } : {}) } : swapToken(run, place.token || 0, text.replace(/\{\{/g, '{ {'));
    const all = replaceRun(blocks, place, next);
    return replaceBlock(all, place.block, tidy(all[place.block].runs));
  }
  /** Every variable in some blocks, in reading order. */
  function runs(blocks) {
    const out = [];
    (blocks || []).forEach((block, at) => (block && Array.isArray(block.runs) ? block.runs : []).forEach((run, index) => {
      if (isBound(run)) out.push({ block: at, run: index, token: null, expr: bare(run.bind) });
      else if (hasTokens(run)) [...String(run.text).matchAll(TOKEN)].forEach((match, token) => out.push({ block: at, run: index, token, expr: match[1].trim() }));
    }));
    return out;
  }
  /** Blocks as a person reads them: each variable shown by `name(expr)`. Positions are the same as above when name gives one character. */
  function plain(blocks, name) {
    return (blocks || []).map((block) => (block.runs || []).map((run) => isBound(run) ? name(bare(run.bind)) : run.literal === true ? String(run.text ?? '') : String(run.text ?? '').replace(TOKEN, (_all, expr) => name(expr.trim()))).join('')).join('\n');
  }

  // ---- The whole template ----

  const nodesOf = (definition) => [...(definition.pages || []).flatMap((page) => (page.children || []).map((node) => ({ node, rows: page.repeat && page.repeat.for ? [{ as: page.repeat.as || 'item', source: bare(page.repeat.for) }] : [] }))), ...(definition.root ? [{ node: definition.root, rows: [] }] : [])];

  /** Walks every node with the repeated lists around it; a component is walked where it is repeated. */
  function walk(definition, visit) {
    const components = definition.components || {}, used = new Set();
    const step = (node, rows, inside) => {
      if (!isObject(node)) return;
      const props = node.props || {}, repeat = node.bind && node.bind.repeat;
      const own = repeat && repeat.for ? [...rows, { as: repeat.as || 'item', source: bare(repeat.for) }] : rows;
      visit(node, { rows: own, around: rows, component: inside });
      (node.children || []).forEach((child) => step(child, own, inside));
      const name = (node.type === 'repeater' || node.type === 'component_ref') && !props.detached ? props.component : '';
      if (name && components[name] && !used.has(name)) {
        used.add(name);
        step(components[name].root, componentRows(definition, node, own), name);
      }
    };
    nodesOf(definition).forEach(({ node, rows }) => step(node, rows, ''));
    for (const [name, component] of Object.entries(components)) if (!used.has(name) && component && component.root) step(component.root, [], name);
  }
  /** What a component's own names stand for where a node repeats or places it. */
  function componentRows(definition, node, rows) {
    const props = node.props || {}, component = (definition.components || {})[props.component] || {}, names = Object.keys(component.params || {});
    if (node.type === 'component_ref') return [...rows, ...names.filter((key) => typeof (props.input || {})[key] === 'string').map((key) => ({ as: key, source: bare(props.input[key]) }))];
    return [...rows, ...[...new Set([props.as || 'row', ...names])].map((as) => ({ as, source: bare(props.source) }))];
  }

  /**
   * What the value's describer needs to know about where it sits. `nodeId` may be a node of the template, of one of its
   * components, or a drawn copy of one (a repeated row).
   */
  function contextFor(definition, nodeId) {
    const id = String(nodeId || ''), base = { params: definition.params || {}, computed: definition.computed || {}, rows: [] };
    const drawn = /^(.+?)__i\d+(?:_|$)/.exec(id), original = drawn ? drawn[1] : id.replace(/__r\d+/g, '');
    let rows = null;
    walk(definition, (node, at) => { if (rows || node.id !== original) return; rows = drawn ? componentRows(definition, node, at.rows) : at.rows; });
    return { ...base, rows: rows || [] };
  }

  /** Every value a template prints or depends on: { expr, node, where: 'text'|'prop'|'list'|'condition', rows }. */
  function uses(definition) {
    const out = [];
    walk(definition, (node, at) => {
      const bind = node.bind || {}, add = (expr, where, rows, more) => out.push({ expr: bare(expr), node: node.id, where, rows, ...more });
      if (typeof bind.if === 'string' && bind.if.trim()) add(bind.if, 'condition', at.around);
      if (bind.repeat && bind.repeat.for) add(bind.repeat.for, 'list', at.around);
      const inText = (blocks, path) => runs(blocks).forEach((run) => add(run.expr, 'text', at.rows, { place: run, ...(path ? { path } : {}) }));
      const seek = (value, path) => {
        if (typeof value === 'string') for (const match of value.matchAll(TOKEN)) add(match[1], path === 'source' ? 'list' : 'prop', at.rows, { path });
        else if (Array.isArray(value)) { if (value.some((entry) => isObject(entry) && Array.isArray(entry.runs))) inText(value, path === 'blocks' ? '' : path); else value.forEach((entry, index) => seek(entry, `${path}.${index}`)); }
        else if (isObject(value)) for (const [key, entry] of Object.entries(value)) seek(entry, path ? `${path}.${key}` : key);
      };
      const props = node.props || {};
      for (const [key, value] of Object.entries(props)) if (key === 'source' && node.type === 'repeater' && typeof value === 'string' && value.trim() && !value.includes('{{')) add(value, 'list', at.rows); else seek(value, key);
      for (const [key, value] of Object.entries(bind.props || {})) if (typeof value === 'string') { if (value.includes('{{')) seek(value, key); else add(value, 'prop', at.rows, { path: key }); }
    });
    return out;
  }

  /** Merges what a change needs of the template beside the value itself (which agreement its money is about). */
  function applyPatch(definition, patch) {
    if (!patch) return definition;
    const next = { ...definition };
    for (const group of ['params', 'computed']) if (isObject(patch[group])) next[group] = { ...(definition[group] || {}), ...patch[group] };
    return next;
  }

  // ---- Search ----

  const words = (text) => String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
  /** The groups with only what matches, best first; every word asked for starts a word of the value's names. */
  function search(groups, query) {
    const asked = words(query);
    if (!asked.length) return groups;
    return groups.map((group, order) => {
      const items = group.items.map((item, index) => {
        const title = words(item.title), more = [...words(group.label), ...words(item.words), ...words(item.hint)];
        let score = 0;
        for (const word of asked) {
          const exact = title.indexOf(word), starts = title.findIndex((entry) => entry.startsWith(word));
          if (exact >= 0) score += 12 - Math.min(exact, 4); else if (starts >= 0) score += 8 - Math.min(starts, 4); else if (more.some((entry) => entry.startsWith(word))) score += 3; else return null;
        }
        return { item, score: score - title.length * 0.4 - index * 0.001 };
      }).filter(Boolean).sort((a, b) => b.score - a.score);
      return { ...group, items: items.map((entry) => entry.item), best: items.length ? items[0].score - order * 0.1 : -Infinity };
    }).filter((group) => group.items.length).sort((a, b) => b.best - a.best).map(({ best: _best, ...group }) => group);
  }

  return { bare, runs, insert, wrap, toText, setExpr, plain, lengthOf, contextFor, uses, walk, applyPatch, search };
});

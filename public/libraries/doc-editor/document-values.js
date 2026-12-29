/* public/libraries/doc-editor/document-values.js
 *
 * One document's own values on the document editor's canvas (docs/architecture/document-as-sent-editing.md). The same
 * controller interface as sample-previews.js, whose place it takes as the editor's `samplePreviews` option: the
 * template it was made from is what is edited, and its data is what shows. Nothing here has a sample in it.
 *
 * What shows comes from the server's traced resolution (POST /documents/:id/resolve { trace: true }): the values, what
 * its widgets drew, and which values are the document's own to type. The page is worked out again here from the same
 * values (FMDocModel.resolveBindings), so a change to its words or its layout shows at once.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMDocDocumentValues = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const arr = (value) => (Array.isArray(value) ? value : []);
  const text = (value) => String(value === undefined || value === null ? '' : value).trim();
  const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const BLANK = '\u200b';
  const TOKEN = /\{\{((?:(?!\}\}).)+)\}\}/g;
  const refOf = (node) => { const match = /^([a-z0-9_.-]+)@(\d+)$/i.exec(text(obj(node.props).widget)); return match ? { id: match[1], version: Number(match[2]) } : { id: '', version: 1 }; };
  const isCustom = (id) => /^(fm|org)\./.test(id);
  const sentence = (words) => { const value = words.replace(/_cents$|_id$/, '').replace(/[_.]+/g, ' ').trim(); return value.charAt(0).toUpperCase() + value.slice(1); };

  /**
   * options: { M (FMDocModel), answer() -> the last traced resolution, params() -> the document's saved params,
   *   paramDefs() -> what its type and template ask for, definitionFor(id, version), about(id) -> a built-in widget's
   *   title, settings and looks, fetchViews(items), label(path) -> words of the host's own for a value,
   *   typed(path) -> { text, parsed }: what was typed over a value and is not saved yet, typing() -> whether anything is }
   */
  function createController(options) {
    const M = options.M, listeners = new Set();
    const emit = (reason) => { for (const fn of [...listeners]) fn(reason); };
    const answer = () => obj(options.answer());

    // ---- what a value is ------------------------------------------------------------------------------------------

    let kindsFrom = null, kinds = new Map();
    /** What the server said about each value the document shows: "input" is the document's own, to be typed over. */
    function kindOf(binding) {
      if (!binding || !binding.path) return binding ? binding.kind : '';
      if (binding.kind !== 'input') return binding.kind;
      const from = answer();
      if (from !== kindsFrom) {
        kindsFrom = from; kinds = new Map();
        const visit = (value) => {
          if (!value || typeof value !== 'object') return;
          if (Array.isArray(value)) { value.forEach(visit); return; }
          const found = obj(value.binding);
          if (found.path && found.kind !== 'pinned' && kinds.get(found.path) !== 'input') kinds.set(found.path, found.kind);
          for (const child of Object.values(value)) if (child && typeof child === 'object') visit(child);
        };
        visit(from.resolved_definition); visit(from.widget_data);
      }
      // A value the server has not drawn yet (just put in the text) is not typed over until it has.
      return kinds.get(binding.path) || 'derived';
    }

    /** What was typed over a value a moment ago, shown while the server works out what follows from it. */
    function typedOver(binding) {
      const typed = binding && binding.kind === 'input' && options.typed ? options.typed(binding.path) : null, format = typed && obj(M.formatters)[binding.format];
      if (!typed) return null;
      let shown = '';
      try { shown = format && text(typed.text) ? String(format(typed.parsed, ...arr(binding.format_args))) : ''; } catch (error) { /* as it was typed */ }
      return { text: shown || typed.text };
    }

    function label(expr, doc) {
      const path = (String(expr).match(/\b[a-z_]+(?:\.[A-Za-z_][A-Za-z0-9_]*)+/) || [''])[0], [space, name] = path.split('.');
      const own = options.label ? text(options.label(path, expr)) : '';
      if (own) return own;
      const asked = obj(obj(obj(options.paramDefs ? options.paramDefs() : {})[name]).label ? options.paramDefs()[name] : obj(obj(doc).params)[name]);
      if (space === 'params' && asked.label) return text(asked.label);
      return sentence(path.split('.').pop() || '') || text(expr);
    }

    // ---- the values -----------------------------------------------------------------------------------------------

    /** The values the server worked the page out with, and over them what was put back here (undo) and not worked out yet. */
    function scope(doc) {
      const given = obj(answer().scope), params = Object.assign({}, obj(given.params)), saved = obj(options.params ? options.params() : {}), mine = obj(doc).data;
      if (mine) for (const key of new Set([...Object.keys(saved), ...Object.keys(mine)])) if (!M.sameValue(saved[key], mine[key])) params[key] = copy(mine[key]);
      return Object.assign({}, given, { params, components: Object.assign({}, given.components, obj(doc).components) });
    }

    /** Every filled-in value of a drawn part, with what may be done with it. */
    function settle(node) {
      for (const block of arr(obj(node.props).blocks)) for (const run of arr(block.runs)) {
        if (!run.binding) continue;
        run.binding.kind = kindOf(run.binding);
        const typed = typedOver(run.binding);
        if (typed) run.text = typed.text;
        // Still there to be pointed at; a paragraph that leaves when it is empty leaves.
        if (!text(run.text) && !block.collapse_empty) { run.binding.blank = true; run.text = BLANK; }
      }
      arr(node.children).forEach(settle);
      return node;
    }

    /**
     * A paragraph of the document's own text: its words as they are, and each value in place of its `{{...}}`, marked
     * with it (sample_token), so the editor keeps the value when the words around it change.
     */
    function showText(node, values, drawn, doc, hidden) {
      arr(obj(node.props).blocks).forEach((block, index) => {
        const bound = arr(obj(arr(obj(obj(drawn).props).blocks)[index]).runs).filter((run) => run.binding && run.binding.kind !== 'pinned');
        const out = [];
        let words = '', nth = 0;
        for (const [from, run] of arr(block.runs).entries()) {
          const source = typeof run.bind === 'string' ? `{{${run.bind}}}` : String(run.text === undefined || run.text === null ? '' : run.text);
          if (run.literal === true || source.indexOf('{{') === -1) { out.push(Object.assign({}, run, { sample_run: from })); words += source; continue; }
          let at = 0;
          const piece = (value, extra) => { const next = Object.assign({}, run, { text: value, sample_run: from }, extra); delete next.bind; out.push(next); };
          for (const match of source.matchAll(TOKEN)) {
            if (match.index > at) { const said = source.slice(at, match.index); piece(said); words += said; }
            const known = bound[nth]; nth += 1;
            let value = known ? known.text : M.interpolate(`{{${match[1]}}}`, values);
            value = value === null || value === undefined || typeof value === 'object' ? '' : String(value);
            const binding = Object.assign({ expr: match[1].trim() }, known ? known.binding : M.bindingTarget(match[1], values));
            binding.kind = kindOf(binding);
            const typed = typedOver(binding);
            if (typed) value = typed.text;
            words += value;
            const said = label(match[1], doc);
            // One of the document's own that is empty says what goes there, for whoever fills it in; nothing else that is empty shows.
            if (!text(value)) { binding.blank = true; value = binding.kind === 'input' && !block.collapse_empty ? said : BLANK; }
            piece(value, { sample_token: match[1], sample_label: said, binding });
            at = match.index + match[0].length;
          }
          if (at < source.length) { const said = source.slice(at); piece(said); words += said; }
        }
        block.runs = out;
        if (block.collapse_empty && !words.trim()) hidden.push({ node: node.id, block: block.id });
      });
    }

    // ---- the page -------------------------------------------------------------------------------------------------

    /** What a widget draws: what the server drew for it. One just put in has nothing until the document is saved. */
    function drawnOf(node) {
      const drawing = answer().widget_data && answer().widget_data[node.id];
      if (!drawing || !drawing.view || !options.typing || !options.typing()) return drawing;
      const view = copy(drawing.view);
      (function visit(entry) {
        for (const block of arr(obj(entry.props).blocks)) for (const run of arr(block.runs)) { const typed = typedOver(run.binding); if (typed) run.text = typed.text; }
        arr(entry.children).forEach(visit);
      })(view);
      return Object.assign({}, drawing, { view });
    }

    /**
     * `display` (a copy of `doc`, as the editor lays it out) with the document's values in it. Its own parts keep their
     * ids; the rows of a list and what a shared section draws belong to the part around them.
     */
    function show(doc, display) {
      const given = scope(doc), resolved = M.resolveBindings(doc, given, { trace: true });
      const full = M.buildScope(Object.assign({}, given, { computed: obj(resolved.computed_values) }));
      const byId = new Map(), byRef = new Map(), data = {}, hidden = [];
      M.walkNodes(resolved, (node) => {
        byId.set(node.id, node);
        if (node.component_ref_id) { if (!byRef.has(node.component_ref_id)) byRef.set(node.component_ref_id, []); byRef.get(node.component_ref_id).push(node); }
      });
      const drawn = (node) => {
        if (node.type === 'widget') data[node.id] = drawnOf(node);
        arr(node.children).forEach(drawn);
        return node;
      };
      const flat = { direction: 'column', gap: 0, padding: [0, 0, 0, 0], align: 'stretch', wrap: false };
      const visit = (nodes, here) => nodes.flatMap((node) => {
        if (!node) return node;
        const bind = obj(node.bind), when = text(bind.if), repeat = obj(bind.repeat);
        let values = here, rows = null;
        if (repeat.for) {
          rows = arr(M.interpolate(`{{${String(repeat.for).replace(/^\{\{|\}\}$/g, '')}}}`, here));
          values = Object.assign({}, here, { [repeat.as || 'item']: rows[0] || {}, [repeat.index_as || 'index']: 0 });
        }
        const mine = byId.get(node.id) || byId.get(`${node.id}__r0`);
        // Not printed in this document: not on its page either.
        if ((rows && !rows.length) || (when && !M.interpolate(when.indexOf('{{') === -1 ? `{{${when}}}` : when, values))) node.visible = false;
        for (const key of Object.keys(obj(bind.props))) M.setPath(node, key, typeof bind.props[key] === 'string' ? M.interpolate(bind.props[key], values) : bind.props[key]);
        if (typeof obj(node.props).media === 'string') node.props.media = node.props.media ? { url: node.props.media } : null;
        const others = [];
        if (rows && rows.length > 1) M.walkNodes(resolved, (entry) => { if (new RegExp(`^${node.id.replace(/[^\w-]/g, '\\$&')}__r[1-9]\\d*$`).test(entry.id)) others.push(settle(drawn(entry))); });
        if (node.type === 'component_ref' && !obj(node.props).detached) {
          const roots = byRef.get(node.id) || [];
          return [Object.assign({}, node, {
            bind: null, props: Object.assign({}, node.props, { detached: true, flow: flat, overflow: 'visible' }),
            children: roots.map((entry) => Object.assign({}, settle(drawn(entry)), { anchor: 'flow', frame: Object.assign({}, entry.frame, { x: 0, y: 0, w: 0, layout: 'flow' }) }))
          })].concat(others);
        }
        if (node.type === 'repeater') return [Object.assign({}, node, { bind: null, children: arr(mine && mine.children).map((entry) => settle(drawn(entry))) })].concat(others);
        if (node.type === 'text') showText(node, values, mine, doc, hidden);
        else if (node.type === 'widget') {
          node.props = Object.assign({}, node.props, { config: copy(obj(obj((mine || node).props).config)) });
          data[node.id] = drawnOf(mine || node) || drawnOf(node);
        } else if (node.type === 'shape' && /\{\{/.test(text(obj(node.props).text))) node.props = Object.assign({}, node.props, { text: String(M.interpolate(node.props.text, values) || '') });
        if (arr(node.children).length) node.children = visit(node.children, values);
        return others.length ? [node].concat(others) : node;
      });
      for (const page of arr(display.pages)) page.children = visit(arr(page.children), full);
      if (display.root) display.root = visit([display.root], full)[0];
      shown = { document: display, data };
      return { document: display, widgetData: data, hidden };
    }
    let shown = { document: null, data: {} };

    /** The document as it prints. */
    function finished(doc) {
      const resolved = M.resolveBindings(doc, scope(doc)), data = {};
      M.walkNodes(resolved, (node) => { if (node.type === 'widget') data[node.id] = drawnOf(node); });
      return { document: resolved, widgetData: data, hidden: [] };
    }

    /** The drawn part with this id, a widget's own parts among them. */
    function part(id) {
      let found = null;
      const visit = (node) => { if (found || !node) return; if (node.id === id) { found = node; return; } arr(node.children).forEach(visit); };
      if (shown.document) { for (const page of arr(shown.document.pages)) arr(page.children).forEach(visit); if (shown.document.root) visit(shown.document.root); }
      for (const drawing of Object.values(obj(shown.data))) if (!found) visit(obj(drawing).view);
      return found;
    }
    /** What a filled-in value on the page is (a [data-binding-kind] element): its binding, or null. */
    function valueAt(element) {
      const span = element && element.closest ? element.closest('[data-binding-kind]') : null, block = span && span.closest('[data-block-id]'), holder = span && span.closest('[data-node-id]');
      if (!holder || !block) return null;
      const id = (holder.getAttribute('data-node-id') || '').replace(/::part\d+$/, ''), node = part(id), stage = holder.closest('.fmdoc-page') ? holder.closest('.fmdoc-page').parentElement : null;
      const said = arr(obj(obj(node).props).blocks).find((entry) => String(entry.id) === block.getAttribute('data-block-id'));
      if (!said || !stage) return null;
      // A page break may cut the paragraph, and a value in it, in two.
      const name = (value) => String(value).replace(/["\\]/g, '\\$&'), found = [];
      for (const piece of stage.querySelectorAll(`[data-node-id="${name(id)}"],[data-node-id^="${name(id)}::part"]`)) for (const entry of piece.querySelectorAll(`[data-block-id="${name(said.id)}"] [data-binding-kind]`)) if (entry.closest('[data-node-id]') === piece) found.push(entry);
      const heads = found.filter((entry) => !entry.hasAttribute('data-fmdoc-token-tail')), at = heads.indexOf(span) !== -1 ? heads.indexOf(span) : heads.indexOf(found.slice(0, found.indexOf(span)).reverse().find((entry) => heads.indexOf(entry) !== -1));
      const run = arr(said.runs).filter((entry) => entry.binding && entry.binding.kind)[at];
      return run ? { binding: run.binding, run, node_id: id, block_id: String(said.id), nth: at } : null;
    }
    /** The same value after the page was drawn again: its element, or null. */
    function elementOf(stage, value) {
      const name = String(value.node_id).replace(/["\\]/g, '\\$&'), found = [];
      for (const piece of stage.querySelectorAll(`[data-node-id="${name}"],[data-node-id^="${name}::part"]`)) for (const entry of piece.querySelectorAll('[data-block-id] [data-binding-kind]')) if (entry.closest('[data-node-id]') === piece && entry.closest('[data-block-id]').getAttribute('data-block-id') === value.block_id && !entry.hasAttribute('data-fmdoc-token-tail')) found.push(entry);
      return found[value.nth] || null;
    }

    // ---- what the settings tray asks --------------------------------------------------------------------------------

    /** A library widget's definition without its samples: what is drawn here is the document's. */
    function definition(id, version) {
      const entry = options.definitionFor ? options.definitionFor(id, version) : null;
      return entry ? Object.assign({}, entry, { definition: Object.assign({}, obj(entry.definition), { samples: [], preview: [] }) }) : null;
    }
    const about = (id) => { const known = options.about ? options.about(id) : null; return known ? Object.assign({}, known, { samples: [], preview: [] }) : null; };
    function configFor(node, doc) {
      const config = obj(obj(node.props).config);
      if (JSON.stringify(config).indexOf('{{') === -1) return copy(config);
      const given = scope(doc), full = M.buildScope(Object.assign({}, given, { computed: obj(M.resolveBindings(doc, given).computed_values) }));
      const fill = (value) => (typeof value === 'string' ? (value.indexOf('{{') === -1 ? value : M.interpolate(value, full)) : Array.isArray(value) ? value.map(fill) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry)])) : value);
      return fill(config);
    }
    /** One widget in another look, with what it reads in this document. */
    async function drawing(node, config) {
      const ref = refOf(node), def = obj(obj(options.definitionFor ? options.definitionFor(ref.id, ref.version) : null).definition);
      if (!options.fetchViews) return null;
      const full = M.buildScope(scope(null)), inputs = {};
      for (const [key, input] of Object.entries(obj(def.inputs))) {
        const source = obj(obj(obj(node.props).inputs)[key] || input.source);
        const value = source.kind === 'document' && text(source.path) ? M.interpolate(`{{${source.path}}}`, full) : undefined;
        if (value !== undefined && value !== null) inputs[key] = copy(value);
      }
      try {
        const found = arr(obj(await options.fetchViews([{ key: '0', ref: text(obj(node.props).widget), inputs, config: obj(config) }])).results)[0];
        if (!found || !found.view) return null;
        const view = copy(found.view);
        (function name(entry) { if (!entry) return; if (entry.id) entry.id = `${node.id}-look--${entry.id}`; arr(entry.children).forEach(name); })(view);
        return view;
      } catch (error) { return null; }
    }
    function tokens(doc) {
      let full = null;
      const values = () => { if (!full) { const given = scope(doc); full = M.buildScope(Object.assign({}, given, { computed: obj(M.resolveBindings(doc, given).computed_values) })); } return full; };
      return {
        label: (expr) => label(expr, doc),
        value(expr) { const value = M.interpolate(`{{${expr}}}`, values()); return value === null || value === undefined || value === '' || typeof value === 'object' ? BLANK : String(value); }
      };
    }

    return {
      /** The document's own values, not a sample's. */
      real: true,
      tokens, configFor, scope, show, finished, drawing, definition, refOf, isCustom, label, valueAt, elementOf,
      bindsToText: root.FMDocSamplePreviews ? root.FMDocSamplePreviews.bindsToText : (doc) => doc,
      outputs: (node) => obj(obj(drawnOf(node)).outputs),
      builtinSample: (node) => ({ data: obj(drawnOf(node)), config: {} }),
      problem: (node) => text(obj(answer().widget_problems)[node.id]),
      samplesFor: () => [], listSamples: () => [], sampleRows: () => [], choice: () => ({}), setChoice() {}, point() {}, warm() {}, setOrg() {},
      listName: (source) => { const match = /\bparams\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)/.exec(text(source)); return match ? match[1] : ''; },
      builtin: about, prefetch: () => Promise.resolve(),
      /** The document's values changed: drawn again. */
      changed() { emit('values'); },
      onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
    };
  }

  return { createController, BLANK };
});

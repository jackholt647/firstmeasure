/* public/libraries/doc-editor/sample-previews.js
 *
 * What a template looks like with a realistic job in it, for the document editor's canvas
 * (docs/architecture/document-widgets.md). A host that wants it passes a controller as the editor's `samplePreviews`
 * option; every other editor is unaffected. The controller makes a display copy and never touches the document being
 * edited: getDocument() has no sample in it, and what is chosen here (which sample, how many lines) lives in this
 * page's session only.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMDocSamplePreviews = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const arr = (value) => (Array.isArray(value) ? value : []);
  const text = (value) => String(value === undefined || value === null ? '' : value).trim();
  const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const TOKEN = /\{\{((?:(?!\}\}).)+)\}\}/g;
  const isCustom = (id) => /^(fm|org)\./.test(id);
  const refOf = (node) => { const match = /^([a-z0-9_.-]+)@(\d+)$/i.exec(text(obj(node.props).widget)); return match ? { id: match[1], version: Number(match[2]) } : { id: '', version: 1 }; };
  const sentence = (words) => { const value = words.replace(/_cents$|_id$/, '').replace(/[_.]+/g, ' ').trim(); return value.charAt(0).toUpperCase() + value.slice(1); };

  /** Words for a value the document fills in: the field's own label, else its name in plain words. */
  function tokenLabel(expr, doc) {
    const paths = (String(expr).match(/\b(?:params|computed|project|customer|org|doc|outputs|[a-z_]+)(?:\.[A-Za-z_][A-Za-z0-9_]*)+/g) || []);
    const path = paths[0] || '';
    const [space, name] = path.split('.');
    if (space === 'params' && obj(obj(obj(doc).params)[name]).label) return text(doc.params[name].label);
    const last = path.split('.').pop();
    if (space === 'customer') return `Customer ${last.replace(/_/g, ' ')}`;
    if (space === 'project') return `Project ${last.replace(/_/g, ' ')}`;
    if (space === 'user') return `Your ${last.replace(/_/g, ' ')}`;
    if (space === 'organization') return `Company ${last.replace(/_/g, ' ')}`;
    if (space === 'contact' && last === 'name') return 'Customer name';
    return last ? sentence(last) : 'Filled in';
  }

  /**
   * A value the document fills in, written as text (`{{...}}`) instead of a separate kind of run. They resolve the
   * same; as text, the editor's positions count it, and editing the words around it keeps it.
   */
  function bindsToText(doc) {
    const visit = (value) => {
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value.runs)) {
        for (const run of value.runs) {
          if (!run || typeof run.bind !== 'string' || run.pinned || /\{\{|\}\}/.test(run.bind) || !run.bind.trim()) continue;
          run.text = `{{${run.bind}}}`;
          delete run.bind;
        }
      }
      for (const key of ['children', 'blocks', 'pages', 'root']) if (value[key]) visit(value[key]);
      if (value.props && value.props.blocks) visit(value.props.blocks);
    };
    visit(doc);
    return doc;
  }

  /** A mark to stand for the company's logo when it has not added one: its name beside a roof line. */
  function sampleLogo(name, color) {
    const words = text(name).slice(0, 26) || 'Your Company';
    const ink = /^#[0-9a-f]{3,8}$/i.test(text(color)) ? color : '#1f3a5f';
    const width = Math.max(150, 64 + words.length * 12.5);
    const safe = words.replace(/[<>&"]/g, '');
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="48" viewBox="0 0 ${width} 48"><path d="M4 28 24 10l20 18" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 30v10h24V30" fill="none" stroke="${ink}" stroke-width="3.5" stroke-linejoin="round"/><text x="56" y="32" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="21" font-weight="750" fill="${ink}">${safe}</text></svg>`);
  }

  /** Rows for a list nothing is known about, from the fields its row asks for, so it never shows empty. */
  function inventRows(component, as, count) {
    const body = JSON.stringify(component || {});
    const fields = new Set((body.match(new RegExp(`\\b${as}\\.([A-Za-z_][A-Za-z0-9_]*)`, 'g')) || []).map((entry) => entry.split('.')[1]));
    for (const key of Object.keys(obj(component).params || {})) fields.add(key);
    const value = (field, at) => {
      if (/_cents$/.test(field)) return [48000, 126500, 32000][at % 3];
      if (/quantity|count|qty|hours/.test(field)) return at + 1;
      if (/^(is|has|show)_|checked|selected|required/.test(field)) return /^show_/.test(field) || at === 0;
      if (/date|_at$|_on$/.test(field)) return new Date(Date.now() + at * 86400000).toISOString().slice(0, 10);
      if (/unit/.test(field)) return 'each';
      if (/media|photo|image|video|gif/.test(field)) return null;
      if (/description|details|body|notes/.test(field)) return 'A line describing this item.';
      if (/badge|variant|layout|kind/.test(field)) return '';
      return /name|title|label/.test(field) ? `Preview item ${at + 1}` : `${sentence(field)}`;
    };
    return Array.from({ length: count }, (_, at) => Object.fromEntries([['id', `preview_${at + 1}`], ...[...fields].map((field) => [field, value(field, at)])]));
  }

  /**
   * options: { M, previews (FMDocWidgetPreviews), definitionFor(id, version), fetchViews(items) -> { results },
   *   org { name, logo_url, color }, remember (a session key),
   *   financing() -> the company's financing for the Financing block ({ on, by_offer } or { on: false, url }),
   *   exact() -> { org, params }: the real values, in place of a sample job. Then what is empty is left out, as printed
   *   (a marketing piece, docs/architecture/marketing-suite.md),
   *   spaces() -> what else its words name: a call's contact, caller, company and answers (a workflow, a call script) }
   */
  function createController(options) {
    const M = options.M, previews = options.previews, exact = options.exact || null;
    const listeners = new Set();
    const views = new Map();          // what was asked -> what it looked like
    const last = new Map();           // node -> its latest drawing, shown while a new one is made
    const asking = new Map();
    const invented = new Map();
    let org = Object.assign({}, options.org);
    let choices = {};
    let queue = [], timer = 0;
    const wanted = new Set();         // what is on the page now and not drawn yet
    let warming = null;
    let worked = {};                  // what the template works out from the job it is shown with
    const remember = options.remember ? `fm.template.samples.${options.remember}` : '';
    try { if (remember && root.sessionStorage) choices = obj(JSON.parse(root.sessionStorage.getItem(remember) || '{}')); } catch (error) { choices = {}; }

    const spaces = () => (options.spaces ? obj(options.spaces()) : undefined);
    /** Every string in a value with what only the spaces know put in: resolving a document knows a job's own names only. */
    function named(value) {
      const given = spaces();
      if (!given) return value;
      const known = M.buildScope({}, given), names = new RegExp(`^\\s*(?:${Object.keys(given).join('|')})\\.`);
      const visit = (entry) => (typeof entry === 'string' ? entry.replace(TOKEN, (all, expr) => {
        if (!names.test(expr)) return all;
        const found = M.interpolate(all, known);
        return found === null || found === undefined || found === '' || typeof found === 'object' ? tokenLabel(expr) : String(found);
      }) : Array.isArray(entry) ? entry.map(visit) : entry && typeof entry === 'object' ? Object.fromEntries(Object.entries(entry).map(([key, child]) => [key, visit(child)])) : entry);
      return visit(value);
    }

    const emit = (reason) => { for (const fn of [...listeners]) fn(reason); };
    const choice = (nodeId) => obj(choices[nodeId]);
    function setChoice(nodeId, next) {
      choices = Object.assign({}, choices, { [nodeId]: Object.assign({}, choice(nodeId), next) });
      try { if (remember && root.sessionStorage) root.sessionStorage.setItem(remember, JSON.stringify(choices)); } catch (error) { /* private mode */ }
      emit('choice');
    }

    // ---- the job in the template ---------------------------------------------------------------------------------

    /** The list a repeated part reads: `scope_rows`, or `billing.lines` inside another field. */
    const listName = (source) => { const match = /\bparams\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)/.exec(text(source)); return match ? match[1] : ''; };
    const LINKED = { scope_rows: 'scope_items', scope_items: 'scope_rows', line_rows: 'line_items', line_items: 'line_rows' };

    /** Every repeated part of a template, with the list it reads. */
    function repeaters(doc) {
      const found = [];
      M.walkNodes(doc, (node) => { if (node.type === 'repeater') found.push(node); });
      return found;
    }

    /** The values a template is shown with: the sample job, with what was chosen for its lists. */
    function scope(doc) {
      if (exact) { const now = exact(); return { org: copy(obj(now.org)), params: copy(obj(now.params)), project: {}, customer: {}, outputs: {}, doc: {}, computed: {}, components: Object.assign({}, options.components, obj(doc).components) }; }
      const base = previews.scope(options.params ? Object.assign({}, doc, { params: options.params() }) : doc, Object.assign({}, org, { logo_url: org.logo_url || sampleLogo(org.name, org.color) }));
      const components = Object.assign({}, options.components, obj(doc).components);
      for (const node of repeaters(doc)) {
        const name = listName(obj(node.props).source), asked = choice(node.id);
        if (!name) continue;
        let rows = arr(M.getPath(base.params, name));
        if (!rows.length && !LINKED[name]) {
          const key = `${node.id}:${name}`;
          if (!invented.has(key)) invented.set(key, inventRows(components[obj(node.props).component], text(obj(node.props).as) || 'row', 3));
          rows = invented.get(key);
        }
        if (asked.sample && previews.listSample) rows = previews.listSample(name, asked.sample) || rows;
        if (Number.isFinite(Number(asked.count)) && asked.count !== null && asked.count !== undefined) rows = previews.countRows(rows, Number(asked.count));
        M.setPath(base.params, name, rows);
        if (LINKED[name] && (asked.sample || asked.count)) base.params[LINKED[name]] = rows;
      }
      // A library widget that shows the document's own lines: the situation chosen for it is the document's, so the
      // totals and payments beside it follow.
      M.walkNodes(doc, (node) => {
        if (node.type !== 'widget' || !isCustom(refOf(node).id)) return;
        const asked = choice(node.id), def = obj(obj(definition(refOf(node).id, refOf(node).version)).definition);
        if (!asked.sample && !asked.controls) return;
        for (const [key, input] of Object.entries(obj(def.inputs))) {
          const name = input.type === 'rows' ? listName(obj(obj(obj(node.props).inputs)[key] || input.source).path) : '';
          if (!LINKED[name]) continue;
          const list = arr(def.samples), picked = list.find((entry) => entry.id === asked.sample) || list[0];
          const rows = sampleRows(node, def, picked, key);
          if (rows.length) { base.params[name] = rows; base.params[LINKED[name]] = rows; }
        }
      });
      base.components = components;
      if (previews.followLines) previews.followLines(doc, base.params);
      return base;
    }

    // ---- widgets ------------------------------------------------------------------------------------------------

    const definition = (id, version) => (options.definitionFor ? options.definitionFor(id, version) : null);
    const OWN = 'template';
    /** A template's own default payments, when the item shows them: they are its first sample. */
    function ownPayments(node) {
      const rows = arr(obj(obj(options.params ? options.params() : {}).payment_schedule).default);
      if (!rows.length) return null;
      const ref = refOf(node), known = isCustom(ref.id) ? null : previews.get(ref.id);
      if (known) return known.document === 'payment_schedule' ? { rows } : null;
      const inputs = obj(obj(obj(definition(ref.id, ref.version)).definition).inputs), mapped = obj(obj(node.props).inputs);
      const name = Object.keys(inputs).find((key) => obj(mapped[key] || inputs[key].source).path === 'params.payment_schedule');
      return name ? { rows, name } : null;
    }
    function samplesFor(node, list) { return ownPayments(node) ? [{ id: OWN, title: options.ownTitle || 'This template’s payments' }].concat(list) : list; }
    /** One list of the sample on screen, with as many rows as its preview control asks for. */
    function sampleRows(node, def, picked, key) {
      const rows = arr(obj(obj(picked).inputs)[key]), control = arr(def.preview).find((entry) => entry.input === key);
      const count = control ? Number(obj(choice(node.id).controls)[control.key]) : NaN;
      return rows.length && count > 0 ? previews.countRows(rows, count) : rows;
    }
    const onOwn = (node) => { const chosen = choice(node.id).sample; return !chosen || chosen === OWN ? ownPayments(node) : null; };
    function builtinSample(node) {
      const asked = choice(node.id), picked = previews.sample(refOf(node).id, asked), own = onOwn(node);
      if (picked && own) picked.data = Object.assign({}, obj(picked.data), { rows: previews.paymentRows(own.rows, worked.total_cents) });
      // The amount due follows the job and the template's own payments, like the lists beside it.
      const total = Number(worked.total_cents), due = picked && obj(picked.data).amount_due_cents;
      if (total > 0 && due > 0 && refOf(node).id === 'doc.pay_now') {
        const rows = arr(obj(obj(options.params ? options.params() : {}).payment_schedule).default), first = previews.paymentRows(rows.length ? rows : [{ label: 'Deposit', percent: 30 }, { label: 'Final', percent: 70 }], total)[0];
        picked.data = Object.assign({}, picked.data, { amount_due_cents: due === previews.TOTAL ? total : Number(obj(first).amount_cents) || due });
      }
      // The Financing block is the company's own (GP-725): what its customers get while financing is on; while it is
      // off, the sample, marked off, whose QR code opens the company's page (which says it offers no financing).
      const financing = picked && refOf(node).id === 'doc.financing' && options.financing ? obj(options.financing()) : null;
      if (financing && financing.on === true && Object.keys(obj(financing.by_offer)).length) picked.data = { by_offer: copy(financing.by_offer), live: true };
      else if (financing && financing.on === false && text(financing.url)) {
        const byOffer = obj(obj(picked.data).by_offer);
        picked.data = { by_offer: Object.fromEntries(Object.entries(byOffer).map(([key, view]) => [key, Object.assign({}, obj(view), { url: text(financing.url) })])), off: true };
      }
      return picked;
    }
    function request(node, config) {
      const asked = choice(node.id), own = onOwn(node);
      const inputs = own && own.name ? { [own.name]: own.rows } : {};
      const known = obj(obj(obj(definition(refOf(node).id, refOf(node).version)).definition).inputs);
      for (const [key, input] of Object.entries(known)) {
        const path = /^computed\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(text(obj(obj(obj(node.props).inputs)[key] || input.source).path));
        if (path && /^(money|number)$/.test(input.type) && Number(worked[path[1]]) > 0) inputs[key] = worked[path[1]];
      }
      // Options to choose from: the chosen one costs what the lines add up to, and the others keep their distance from it.
      for (const [key, input] of Object.entries(known)) {
        if (input.type !== 'rows' || !/\bparams\.scope_packages\b/.test(text(obj(obj(obj(node.props).inputs)[key] || input.source).path))) continue;
        const list = arr(obj(obj(definition(refOf(node).id, refOf(node).version)).definition).samples), picked = list.find((entry) => entry.id === asked.sample) || list[0];
        const rows = arr(obj(obj(picked).inputs)[key]), chosen = rows.find((row) => row.selected), total = Number(worked.total_cents);
        if (!chosen || !(chosen.price_cents > 0) || !(total > 0) || chosen.price_cents === total) continue;
        inputs[key] = rows.map((row) => Object.assign({}, row, { price_cents: row === chosen ? total : Math.round(row.price_cents * total / chosen.price_cents / 5000) * 5000 }));
      }
      const given = Object.keys(inputs).length ? { inputs } : {};
      if (own && own.name) return { ref: text(obj(node.props).widget), ...given, config: obj(config) };
      return { ref: text(obj(node.props).widget), ...given, ...(asked.sample ? { sample: asked.sample } : {}), ...(asked.controls ? { controls: asked.controls } : {}), config: obj(config) };
    }
    const requestKey = (asked) => JSON.stringify([asked.ref, asked.sample || '', asked.controls || {}, asked.config || {}, asked.inputs || {}]);

    async function send(items) {
      const batch = items.map((item, at) => Object.assign({ key: String(at) }, item.asked));
      try {
        const answer = await options.fetchViews(batch);
        for (const result of arr(answer && answer.results)) {
          const item = items[Number(result.key)];
          if (item) views.set(item.key, result.error ? { error: text(result.error) } : result);
        }
      } catch (error) {
        for (const item of items) views.set(item.key, { error: text(error && error.message) || 'It could not be drawn.', retry: true });
      }
      for (const item of items) { const done = asking.get(item.key); asking.delete(item.key); if (done) done.resolve(); }
    }
    /** `ahead`: fetched before anyone needs it, so its arrival draws nothing unless it was asked for meanwhile. */
    function ask(asked, ahead) {
      const key = requestKey(asked);
      if (views.has(key) || !options.fetchViews) return Promise.resolve();
      if (!ahead) wanted.add(key);
      if (asking.has(key)) return asking.get(key).promise;
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      asking.set(key, { promise, resolve });
      queue.push({ key, asked });
      clearTimeout(timer);
      timer = setTimeout(() => {
        const items = queue; queue = [];
        const sends = [];
        // One widget's drawings together: the server makes a dozen of one in the time of one.
        items.sort((a, b) => (wanted.has(b.key) - wanted.has(a.key)) || (a.asked.ref < b.asked.ref ? -1 : a.asked.ref > b.asked.ref ? 1 : 0));
        for (let at = 0; at < items.length; at += 120) sends.push(send(items.slice(at, at + 120)));
        Promise.all(sends).then(() => {
          let due = false;
          for (const item of items) due = wanted.delete(item.key) || due;
          if (due) emit('views');
        });
      }, 12);
      return promise;
    }

    /** One widget's drawing from its sample: what the renderer takes as its data. */
    function widgetData(node, config) {
      const ref = refOf(node);
      if (isCustom(ref.id)) {
        const asked = request(node, config), found = views.get(requestKey(asked));
        if (found && found.view) { last.set(node.id, found); return { view: placed(found.view, node.id), outputs: obj(found.outputs) }; }
        if (!found) void ask(asked);
        const before = last.get(node.id);
        return before ? { view: placed(before.view, node.id), outputs: obj(before.outputs) } : null;
      }
      const picked = builtinSample(node);
      if (!picked) return null;
      return picked.output ? Object.assign({}, obj(picked.data), { sample_output: picked.output }) : picked.data;
    }

    /** A widget's nodes under ids of their own, so two on one page never share one. */
    function placed(view, nodeId) {
      const next = copy(view);
      (function visit(node) { if (!node) return; if (node.id) node.id = `${nodeId}--${node.id}`; arr(node.children).forEach(visit); })(next);
      return next;
    }

    // ---- the display copy ---------------------------------------------------------------------------------------

    function showText(node, values, doc, hidden) {
      for (const block of arr(obj(node.props).blocks)) {
        const out = [];
        let words = '';
        for (const [from, run] of arr(block.runs).entries()) {
          const source = typeof run.bind === 'string' ? `{{${run.bind}}}` : String(run.text === undefined || run.text === null ? '' : run.text);
          if (source.indexOf('{{') === -1) { out.push(Object.assign({}, run, { sample_run: from })); words += source; continue; }
          let at = 0;
          const piece = (value, extra) => { const next = Object.assign({}, run, { text: value, sample_run: from }, extra); delete next.bind; out.push(next); words += value; };
          for (const match of source.matchAll(TOKEN)) {
            if (match.index > at) piece(source.slice(at, match.index));
            let value = M.interpolate(`{{${match[1]}}}`, values);
            value = value === null || value === undefined || typeof value === 'object' ? '' : String(value);
            // Words that only sometimes print (a tax note) do not on this job: nothing to see, and still there to be kept.
            if (!value && !block.collapse_empty) value = /\s\?\s/.test(match[1]) ? '\u200b' : tokenLabel(match[1], doc);
            piece(value, { sample_token: match[1], sample_label: tokenLabel(match[1], doc) });
            at = match.index + match[0].length;
          }
          if (at < source.length) piece(source.slice(at));
        }
        block.runs = out;
        // Left off the page by the renderer; the editor keeps it when the words around it are saved.
        if (block.collapse_empty && !words.trim()) hidden.push({ node: node.id, block: block.id });
      }
    }

    const isLogo = (node) => /logo/i.test(`${text(node.name)} ${text(obj(node.props).alt)} ${JSON.stringify(obj(obj(node.bind).props))}`);
    function showImage(node, values) {
      if (exact) return;
      const bound = obj(obj(node.bind).props)['props.media'];
      let media = typeof bound === 'string' ? M.interpolate(bound, values) : obj(node.props).media;
      if (!media || (typeof media === 'object' && !media.url && !media.media_id)) media = isLogo(node) ? values.org.logo_url : previews.PHOTOS[0];
      node.props = Object.assign({}, node.props, { media: typeof media === 'string' ? { url: media } : media });
    }

    /**
     * `display` (a copy of `doc`, as the editor lays it out) with the sample job in it. Every node keeps its id, so
     * what is clicked is the template's own part; what a repeated part or a shared section draws has no id of the
     * template's and belongs to the part around it.
     */
    function show(doc, display) {
      const values = scope(doc);
      const resolved = M.resolveBindings(doc, values);
      worked = values.computed = obj(resolved.computed_values);
      const full = M.buildScope(Object.assign({}, values, { computed: values.computed }), spaces());
      const byId = new Map(), byRef = new Map(), data = {}, hidden = [];
      M.walkNodes(resolved, (node) => {
        byId.set(node.id, node);
        if (node.component_ref_id) { if (!byRef.has(node.component_ref_id)) byRef.set(node.component_ref_id, []); byRef.get(node.component_ref_id).push(node); }
      });
      const widgetsIn = (node) => {
        if (node.type === 'widget') widget(node, node);
        if (node.type === 'image') showImage(node, full);
        arr(node.children).forEach(widgetsIn);
      };
      const widget = (node, from) => {
        if (exact) { node.props = Object.assign({}, node.props, { config: copy(obj(obj((from || node).props).config)) }); data[node.id] = { url: node.props.config.url }; return; }
        const picked = isCustom(refOf(node).id) ? null : builtinSample(node);
        const config = named(Object.assign({}, obj(obj((from || node).props).config), picked ? picked.config : {}));
        node.props = Object.assign({}, node.props, { config });
        data[node.id] = widgetData(node, config);
      };
      /** With the real values: what a part takes from them, whether it prints, and every row of a part that repeats. */
      const real = (node, here) => {
        const bind = obj(node.bind), when = text(bind.if), repeat = obj(bind.repeat);
        if (when && !M.interpolate(when.indexOf('{{') === -1 ? `{{${when}}}` : when, here)) node.visible = false;
        for (const key of Object.keys(obj(bind.props))) M.setPath(node, key, M.interpolate(String(bind.props[key]), here));
        if (!repeat.for) return [];
        const drawn = [];
        M.walkNodes(resolved, (entry) => { if (String(entry.id).indexOf(`${node.id}__r`) === 0 && /__r[1-9]\d*$/.test(entry.id)) drawn.push(entry); });
        if (!arr(M.interpolate(`{{${String(repeat.for).replace(/^\{\{|\}\}$/g, '')}}}`, here)).length) node.visible = false;
        return drawn;
      };
      const visit = (nodes, here) => nodes.flatMap((node) => {
        if (!node) return node;
        let values2 = here;
        const rest = exact ? real(node, here) : [];
        const repeat = obj(obj(node.bind).repeat);
        if (repeat.for) {
          const rows = arr(M.interpolate(`{{${String(repeat.for).replace(/^\{\{|\}\}$/g, '')}}}`, here));
          values2 = Object.assign({}, here, { [repeat.as || 'item']: rows[0] || {}, [repeat.index_as || 'index']: 0 });
        }
        if (node.type === 'component_ref' && !obj(node.props).detached) {
          const roots = byRef.get(node.id) || [];
          roots.forEach(widgetsIn);
          return Object.assign({}, node, {
            bind: null,
            props: Object.assign({}, node.props, { detached: true, flow: { direction: 'column', gap: 0, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'visible' }),
            children: roots.map((entry) => Object.assign({}, entry, { anchor: 'flow', frame: Object.assign({}, entry.frame, { x: 0, y: 0, w: 0, layout: 'flow' }) }))
          });
        }
        if (node.type === 'repeater') {
          const drawn = byId.get(node.id);
          arr(drawn && drawn.children).forEach(widgetsIn);
          return Object.assign({}, node, { bind: null, children: arr(drawn && drawn.children) });
        }
        // Shown only when something else is missing (the company's name when it has no logo): the sample has that something.
        const when = text(obj(node.bind).if);
        if (/^!\s*not_empty\(/.test(when) && !M.interpolate(`{{${when}}}`, values2)) node.visible = false;
        if (node.type === 'text') showText(node, values2, doc, hidden);
        else if (node.type === 'image') showImage(node, values2);
        else if (node.type === 'widget') widget(node, byId.get(node.id) || byId.get(`${node.id}__r0`) || node);
        else if (node.type === 'shape' && /\{\{/.test(text(obj(node.props).text))) node.props = Object.assign({}, node.props, { text: String(M.interpolate(node.props.text, values2) || '') });
        if (arr(node.children).length) node.children = visit(node.children, values2);
        return rest.length ? [node].concat(rest) : node;
      });
      for (const page of arr(display.pages)) page.children = visit(arr(page.children), full);
      if (display.root) display.root = visit([display.root], full)[0];
      return { document: display, widgetData: data, hidden };
    }

    /** The template as a customer would read it, with the sample job in it and nothing left to fill in. */
    function finished(doc) {
      const values = scope(doc), resolved = M.resolveBindings(named(doc), values), data = {};
      worked = obj(resolved.computed_values);
      const full = M.buildScope(values, spaces());
      M.walkNodes(resolved, (node) => {
        if (node.type === 'image') showImage(node, full);
        if (node.type !== 'widget') return;
        if (exact) { data[node.id] = { url: obj(obj(node.props).config).url }; return; }
        const picked = isCustom(refOf(node).id) ? null : builtinSample(node);
        const config = Object.assign({}, obj(obj(node.props).config), picked ? picked.config : {});
        node.props = Object.assign({}, node.props, { config });
        data[node.id] = widgetData(node, config);
      });
      return { document: resolved, widgetData: data, hidden: [] };
    }

    /** Draws every library widget once before the document shows, so nothing appears a moment late. */
    async function prefetch(doc, wait) {
      const resolved = M.resolveBindings(doc, scope(doc)), asks = [];
      worked = obj(resolved.computed_values);
      M.walkNodes(resolved, (node) => { if (node.type === 'widget' && isCustom(refOf(node).id)) asks.push(ask(request(node, obj(node.props).config))); });
      if (!asks.length) return;
      await Promise.race([Promise.all(asks), new Promise((done) => setTimeout(done, wait || 5000))]);
    }

    /**
     * Fetches what the page looks like at every position of an item's preview controls and in each of its situations,
     * for that item and for everything that follows it (options, payments, totals), so choosing one is drawn here at
     * once and dragging never waits for the server. Nearest positions first; worked out in small pieces while idle.
     */
    function warm(getDoc, node, controls, samples) {
      const here = choice(node.id), key = JSON.stringify([node.id, here.sample || '', obj(obj(node.props).config), controls.map((control) => control.key)]);
      if (warming && warming.key === key) return;
      if (warming) warming.over = true;
      const doc = getDoc(), mine = warming = { key, over: false };
      let custom = false;
      M.walkNodes(doc, (entry) => { if (entry.type === 'widget' && isCustom(refOf(entry).id)) custom = true; });
      if (!custom) return;
      const ways = [];
      for (const control of controls) {
        const at = Number(control.at) || control.min, counts = Array.from({ length: Math.min(200, control.max - control.min + 1) }, (_, index) => control.min + index);
        for (const count of counts.sort((a, b) => Math.abs(a - at) - Math.abs(b - at))) ways.push(control.whole ? { count } : { controls: Object.assign({}, here.controls, { [control.key]: count }) });
      }
      for (const sample of samples) ways.push({ sample: sample.id, controls: undefined, count: undefined });
      const asks = [];
      const step = () => {
        if (mine.over) return;
        const until = Date.now() + 8;
        while (ways.length && Date.now() < until) {
          const before = choices, total = worked;
          choices = Object.assign({}, choices, { [node.id]: Object.assign({}, choice(node.id), ways.shift()) });
          try {
            const resolved = M.resolveBindings(doc, scope(doc));
            worked = obj(resolved.computed_values);
            M.walkNodes(resolved, (entry) => { if (entry.type === 'widget' && isCustom(refOf(entry).id)) asks.push(request(entry, Object.assign({}, obj(obj(entry.props).config)))); });
          } catch (error) { ways.length = 0; } finally { choices = before; worked = total; }
        }
        if (ways.length) { setTimeout(step, 0); return; }
        for (const asked of asks) void ask(asked, true);
      };
      setTimeout(step, 0);
    }

    /** One widget drawn its own way, beside the page: a look's picture in the tray. */
    async function drawing(node, config) {
      const asked = request(node, config);
      await ask(asked);
      const found = views.get(requestKey(asked));
      return found && found.view ? placed(found.view, `${node.id}-look`) : null;
    }
    function problem(node, config) {
      if (!isCustom(refOf(node).id)) return '';
      const found = views.get(requestKey(request(node, config)));
      return found && found.error ? found.error : '';
    }

    /** One value the document fills in: what it is called, and what the sample job has for it. */
    function tokens(doc) {
      let full = null;
      const values = () => { if (!full) { const base = scope(doc); base.computed = obj(M.resolveBindings(doc, base).computed_values); full = M.buildScope(base, spaces()); } return full; };
      return {
        label: (expr) => tokenLabel(expr, doc),
        value(expr) { const value = M.interpolate(`{{${expr}}}`, values()); return value === null || value === undefined || value === '' || typeof value === 'object' ? tokenLabel(expr, doc) : String(value); }
      };
    }
    /** A widget's settings as its drawing gets them. */
    function configFor(node, doc) {
      const config = obj(obj(node.props).config);
      if (JSON.stringify(config).indexOf('{{') === -1) return copy(config);
      const values = scope(doc);
      values.computed = obj(M.resolveBindings(doc, values).computed_values);
      const full = M.buildScope(values);
      const fill = (value) => (typeof value === 'string' ? (value.indexOf('{{') === -1 ? value : M.interpolate(value, full)) : Array.isArray(value) ? value.map(fill) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, fill(entry)])) : value);
      return fill(config);
    }
    function outputs(node, config) { const found = views.get(requestKey(request(node, config))); return obj(found && found.outputs); }

    return {
      tokens, configFor, outputs, builtinSample, samplesFor, label: (path, doc) => tokenLabel(path, doc),
      scope, show, finished, prefetch, warm, sampleRows, drawing, problem, choice, setChoice, definition, refOf, isCustom, listName, bindsToText,
      /** The assistant shows another situation, or another number of rows, of one item. */
      point(node, { sample, count }) {
        const next = sample ? { sample, controls: undefined, count: undefined } : {};
        if (count > 0 && node.type === 'repeater') next.count = count;
        else if (count > 0) {
          const ref = refOf(node), control = arr(isCustom(ref.id) ? obj(obj(definition(ref.id, ref.version)).definition).preview : obj(previews.get(ref.id)).preview)[0];
          if (control) next.controls = { [control.key]: count };
        }
        if (Object.keys(next).length) setChoice(node.id, next);
      },
      /** What the template asks for changed outside the document. */
      changed() { emit('fields'); },
      setOrg(next) { org = Object.assign({}, org, next); emit('org'); },
      onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      builtin: (id) => previews.get(id),
      listSamples: (source) => (previews.listSamples ? previews.listSamples(listName(source)) : [])
    };
  }

  return { createController, bindsToText, tokenLabel, sampleLogo, inventRows };
});

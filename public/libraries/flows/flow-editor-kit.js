/* libraries/flows/flow-editor-kit.js
 * What the staff workflow editor (flow-editor.js) draws a step's settings with, loaded on demand beside it
 * (docs/architecture/flows.md, "The editor"). Nothing here is a fixed list of block kinds or styles: the
 * palette, each kind's settings form and the style picker are drawn from what the server's registries hold
 * (`GET /v1/flows/.../flows` and `/flows/library`: `block_kinds` with each kind's `fields` as JSON Schema, and `styles`
 * with their parameters and what they offer), so a kind or style another session registers shows up by itself.
 *
 *   templates  friendly(text) / templated(text, keys) / pills(text, cls) / words(keys): {{contact.first_name}} is read
 *              and typed as [first name], drawn as a pill; {{answers.<key>}} is [<key>]; any other {{a.b}} is [a.b]
 *   palette    palette(kinds, flow, step): the kinds a step may hold, grouped by family, filtered by the step's audience
 *              (a public flow gets no data or action blocks)
 *   blocks     newBlock(info, step, flow), formHtml(schema, value, at, options), jsonPanelHtml, moreHtml (when, each)
 *   fit        fit(flow, styles, kinds): the style-fit warnings (mirrors v1/flows/fit.ts and service.flowFit)
 *   styles     styleFormHtml(...), stylePreview(el, flow, presentation, stepId): the step in the chosen style
 *   widgets    widgetCatalog(): the platform widget catalog (id, title, configSchema) for the widget block's form
 */
(function(){
  const root = window;
  if (root.FirstMateFlowEditorKit) return;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  const L = (key, fallback, values) => root.PlatformLanguage?.text?.('flows', `kit_${key}`, fallback, values) ?? String(fallback).replace(/\{(\w+)\}/g, (_m, name) => values?.[name] ?? '');
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const here = (() => { try { return new URL(document.currentScript.src); } catch { return null; } })();
  const base = here ? new URL('./', here).href : new URL('/libraries/flows/', location.href).href;

  // ── Templates: [first name] words and {{...}} pills ────────────────────────
  // The words people read and type in place of templates.
  const TOKENS = [['{{project.contacts.0.email}}', "lead's email"], ['{{project.contacts.0.phone}}', "lead's phone"], ['{{contact.first_name}}', 'first name'], ['{{contact.name}}', 'name'],
    ['{{contact.phone}}', 'phone'], ['{{contact.email}}', 'email'], ['{{user.first_name}}', 'your name'], ['{{organization.name}}', 'company name']];
  const TOKEN_WORDS = new Map(TOKENS);
  const PATH = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;
  const wordOf = (path, names) => names?.get(path) || TOKEN_WORDS.get(`{{${path}}}`) || (path.startsWith('answers.') ? path.slice(8) : path);
  /** A path nobody named, as words: customer.company_name → company name. What is worked out is never shown as a formula. */
  const saidOf = (path) => /^[A-Za-z0-9_.-]+$/.test(path) ? path.split('.').filter((part) => !/^\d+$/.test(part)).pop().replace(/_/g, ' ') : L('worked_out', 'worked out');
  /** Templates as words: {{contact.first_name}} → [first name], {{answers.roof_age}} → [roof_age], {{project.address}} → [project.address]. */
  const friendly = (value, names) => String(value ?? '').replace(PATH, (_m, path) => `[${wordOf(path, names)}]`);
  /** Words back to templates: the known words, answer keys, and any [a.b] path. Other [brackets] stay as typed. */
  function templated(value, keys = [], names = null){
    // `names`: what a host may fill in, by its path, in place of a flow's own words.
    const known = names ? [...names].map(([path, word]) => [`{{${path}}}`, word]) : TOKENS, plain = (text) => text.toLowerCase();
    let out = String(value ?? '').replace(/\[([^[\]{}]{1,60})\]/g, (all, said) => known.find(([, word]) => plain(word) === plain(said))?.[0] || all);
    for (const key of keys) if (key) out = out.split(`[${key}]`).join(`{{answers.${key}}}`);
    return out.replace(/\[([a-z][a-z0-9_]*(?:\.[A-Za-z0-9_-]+)+)\]/g, '{{$1}}');
  }
  /** A text as HTML with every template as a pill that cannot be typed into (`cls`: the editor's pill class). */
  const pills = (value, cls = 'fmk-tok', names = null) => String(value ?? '').split(/(\{\{[^{}]+\}\})/).map((part) => {
    const path = part.match(/^\{\{\s*([^{}]+?)\s*\}\}$/)?.[1]; if (!path) return esc(part);
    const answer = /^(answers|params|outputs)\./.test(path), word = wordOf(path, names);
    return `<span class="${cls}${answer ? ' ans' : ''}" contenteditable="false" data-tpl="${esc(`{{${path}}}`)}">${esc(names?.has(path) || TOKEN_WORDS.has(`{{${path}}}`) ? word : saidOf(path))}</span>`;
  }).join('');
  /** What a person may insert: the known words, then the flow's answer keys. */
  const words = (keys = []) => [...TOKENS.map(([, word]) => word), ...keys.filter(Boolean)];

  // ── The palette ─────────────────────────────────────────────────────────
  const ICONS = { say: 'fa-comment', note: 'fa-circle-info', ask: 'fa-circle-question', choice: 'fa-code-branch', contact: 'fa-address-book', project: 'fa-folder-plus', action: 'fa-bolt',
    outcome: 'fa-flag-checkered', buttons: 'fa-hand-pointer', group: 'fa-layer-group', widget: 'fa-puzzle-piece', check: 'fa-clipboard-check', module: 'fa-cube' };
  const icon = (kind) => ICONS[kind] || 'fa-square-plus';
  const FAMILIES = { core: ['kit_family_core', 'Words and questions'], records: ['kit_family_records', 'Records'], actions: ['kit_family_actions', 'Actions'],
    widget: ['kit_family_widget', 'Widgets'], check: ['kit_family_check', 'Checks'], module: ['kit_family_module', 'Modules'],
    documents: ['kit_family_documents', 'Document'] };
  const familyTitle = (family) => FAMILIES[family] ? L(FAMILIES[family][0].slice(4), FAMILIES[family][1]) : clean(family).replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  /** Who plays a step: its own audiences, else the flow's. */
  const audiencesOf = (flow, step) => array(step?.audience).length ? step.audience : [flow?.audience || 'staff'];
  /** A kind may go on a step when it allows every audience the step plays to. */
  const allowed = (info, flow, step) => audiencesOf(flow, step).every((audience) => array(info.audiences).includes(audience));
  /** The palette for one step: `[{ family, title, kinds: [info] }]` in registry order, only kinds the step's audience allows. */
  function palette(kinds, flow, step, options = {}){
    const groups = new Map();
    for (const info of array(kinds)) {
      if (!allowed(info, flow, step) || (options.skip && options.skip.has(info.kind))) continue;
      // Document kinds (phase 4) belong to a flow that produces a document; nothing else offers them.
      if (info.document_only && !flow?.produces) continue;
      if (!groups.has(info.family)) groups.set(info.family, { family: info.family, title: familyTitle(info.family), kinds: [] });
      groups.get(info.family).kinds.push(info);
    }
    return [...groups.values()];
  }

  // ── Blocks from their schema ─────────────────────────────────────────────
  const uniqueId = (base, taken) => { let n = 1; while (taken.has(`${base}_${n}`)) n += 1; return `${base}_${n}`; };
  const keysOf = (flow) => array(flow?.steps).flatMap((step) => array(step.blocks).flatMap((block) => [block, ...array(block.blocks)])).map((block) => block.key).filter(Boolean);
  function emptyOf(schema){
    if (schema && 'default' in schema) return JSON.parse(JSON.stringify(schema.default));
    if (Array.isArray(schema?.enum)) return schema.enum[0];
    switch (Array.isArray(schema?.type) ? schema.type[0] : schema?.type) {
      case 'boolean': return false;
      case 'number': case 'integer': return 0;
      case 'array': return [];
      case 'object': return {};
      default: return '';
    }
  }
  /** A new block of a registered kind: its required fields and defaults, a unique id, and a unique answer key if it collects one. */
  function newBlock(info, step, flow){
    const taken = new Set(array(step?.blocks).map((block) => block.id));
    const block = { id: uniqueId(info.kind, taken), kind: info.kind };
    const fields = object(info.fields), props = object(fields.properties), required = new Set(array(fields.required));
    for (const [key, schema] of Object.entries(props)) if (required.has(key) || 'default' in object(schema)) block[key] = emptyOf(schema);
    if ('key' in props && info.collects && required.has('key')) block.key = uniqueId('answer', new Set(keysOf(flow)));
    return block;
  }

  const LABELS = { label: ['label', 'Shown as'], description: ['description', 'Description'], text: ['text', 'Words'], heading: ['heading', 'Heading'], image: ['image', 'Image'],
    key: ['key', 'Saved as'], required: ['required', 'Required'], widget: ['widget', 'Widget'], version: ['version', 'Version'], config: ['config', 'Its settings'],
    read: ['read', 'Published read'], args: ['args', 'Arguments'], check: ['check', 'Check'], partial: ['partial', 'May select part of it'], layout: ['layout', 'Layout'],
    title: ['title', 'Title'], blocks: ['blocks', 'Blocks inside'], src: ['src', 'Module'], legacy_widget: ['legacy_widget', 'Registered widget'], mode: ['mode', 'Does'],
    from: ['from', 'Takes'], template_id: ['template_id', 'Board or template'], row_key: ['row_key', 'Each row is known by'], path: ['path', 'Rows at'], input: ['input', 'Answer'],
    placeholder: ['placeholder', 'Hint inside the box'], options: ['options', 'Options'], saves_to: ['saves_to', 'Also write it to'] };
  const fieldLabel = (key, schema) => LABELS[key] ? L(`f_${LABELS[key][0]}`, LABELS[key][1]) : clean(schema?.title) || clean(key).replace(/([a-z])([A-Z])/g, (_m, a, b) => `${a} ${b.toLowerCase()}`).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
  const typeOf = (schema) => Array.isArray(schema?.type) ? schema.type.find((type) => type !== 'null') : schema?.type;
  /**
   * A settings form from a JSON Schema: one field per property, named by `data-path="<at>.<key>"` so an editor's own
   * input handling reads it (`data-type`: bool, num, json). Strings with an enum are a select; long strings a textarea
   * (`data-words` where templates may be typed as [words]); objects and arrays a JSON box. `options.skip` leaves keys out.
   */
  function formHtml(schema, value, at, options = {}){
    const props = object(object(schema).properties), required = new Set(array(object(schema).required));
    const dis = options.readOnly ? 'disabled' : '', current = object(value);
    const issue = (path) => options.issueHtml ? options.issueHtml(path) : '';
    const rows = [];
    for (const [key, prop] of Object.entries(props)) {
      if (options.skip?.has?.(key)) continue;
      const path = `${at}.${key}`, v = current[key], name = esc(fieldLabel(key, prop)), type = typeOf(prop);
      if (Array.isArray(prop.enum)) {
        rows.push(`<label class="fmk-f"><span>${name}</span><select data-path="${esc(path)}" ${dis}>${required.has(key) || 'default' in prop ? '' : `<option value=""></option>`}${prop.enum.map((option) => `<option value="${esc(option)}" ${option === v ? 'selected' : ''}>${esc(options.optionLabel?.(key, option) || option)}</option>`).join('')}</select>${issue(path)}</label>`);
      } else if (type === 'boolean') {
        rows.push(`<label class="fmk-check"><input type="checkbox" data-path="${esc(path)}" data-type="bool" ${v ? 'checked' : ''} ${dis}>${name}</label>${issue(path)}`);
      } else if (type === 'number' || type === 'integer') {
        rows.push(`<label class="fmk-f"><span>${name}</span><input type="number" data-path="${esc(path)}" data-type="num" value="${esc(v ?? '')}" ${prop.minimum !== undefined ? `min="${prop.minimum}"` : ''} ${prop.maximum !== undefined ? `max="${prop.maximum}"` : ''} ${dis}>${issue(path)}</label>`);
      } else if (type === 'string' || (!type && typeof v === 'string')) {
        const long = Number(prop.maxLength || 0) >= 1000 && key !== 'description' && key !== 'image';
        rows.push(long ? `<label class="fmk-f"><span>${name}</span><textarea rows="3" data-path="${esc(path)}" data-words ${dis}>${esc(friendly(v ?? ''))}</textarea>${options.chips ? options.chips(path) : ''}${issue(path)}</label>`
          : `<label class="fmk-f"><span>${name}</span><input type="text" data-path="${esc(path)}" value="${esc(v ?? '')}" ${dis}>${issue(path)}</label>`);
      } else {
        rows.push(`<label class="fmk-f"><span>${name}</span><textarea class="code" rows="2" data-path="${esc(path)}" data-type="json" ${dis}>${esc(v === undefined ? '' : JSON.stringify(v, null, 1))}</textarea>${issue(path)}</label>`);
      }
    }
    return rows.join('');
  }
  /** The fallback for a kind with no form (an older editor meeting a newer kind): the whole block as JSON, id and kind kept. */
  function jsonPanelHtml(block, at, options = {}){
    const { id, kind, ...rest } = object(block);
    return `<label class="fmk-f"><span>${esc(L('as_json', 'Its settings (JSON)'))}</span><textarea class="code" rows="4" data-path="${esc(at)}" data-type="json-block" ${options.readOnly ? 'disabled' : ''}>${esc(JSON.stringify(rest, null, 1))}</textarea>${options.issueHtml ? options.issueHtml(at) : ''}</label>`;
  }
  /** "Only when" and "For each row of" for any block (the envelope's `when` and `each`), folded away until used. */
  function moreHtml(block, at, options = {}){
    const dis = options.readOnly ? 'disabled' : '', each = object(block.each), issue = (path) => options.issueHtml ? options.issueHtml(path) : '';
    const open = block.when || block.each ? 'open' : '';
    return `<details class="fmk-more" ${open}><summary>${esc(L('more', 'Only when, for each row'))}</summary>
      ${options.whenHtml ? options.whenHtml(block, at) : `<label class="fmk-f"><span>${esc(L('only_when', 'Only when (conditions)'))}</span><textarea class="code" rows="2" data-path="${esc(at)}.when" data-type="json" ${dis}>${esc(block.when ? JSON.stringify(block.when) : '')}</textarea>${issue(`${at}.when`)}</label>`}
      <div class="fmk-row"><label class="fmk-f"><span>${esc(L('each_read', 'For each row of (provider.export)'))}</span><input type="text" data-path="${esc(at)}.each.read" data-each value="${esc(each.read || '')}" placeholder="work-orders.open" ${dis}>${issue(`${at}.each.read`)}</label>
        <label class="fmk-f"><span>${esc(fieldLabel('row_key'))}</span><input type="text" data-path="${esc(at)}.each.row_key" data-each value="${esc(each.row_key || '')}" placeholder="id" ${dis}>${issue(`${at}.each.row_key`)}</label></div>
      <div class="fmk-row"><label class="fmk-f"><span>${esc(fieldLabel('path'))}</span><input type="text" data-path="${esc(at)}.each.path" data-each value="${esc(each.path || '')}" placeholder="rows" ${dis}></label>
        <label class="fmk-f"><span>${esc(fieldLabel('args'))}</span><input type="text" data-path="${esc(at)}.each.args" data-each data-type="json" value="${esc(each.args && Object.keys(each.args).length ? JSON.stringify(each.args) : '')}" placeholder="{}" ${dis}></label></div>
      ${issue(`${at}.each`)}</details>`;
  }
  /** After an `each` field changed: an `each` with neither a read nor a row key is removed, so a half-typed one is not saved. */
  function tidyEach(block){
    if (!block?.each) return;
    const each = block.each;
    if (each.args === undefined || (typeof each.args === 'object' && !Object.keys(each.args).length)) delete each.args;
    if (!clean(each.path)) delete each.path;
    if (!clean(each.read) && !clean(each.row_key) && !each.path && !each.args) delete block.each;
  }

  // ── Widgets ─────────────────────────────────────────────────────────────
  let catalog = null;
  /** The platform widget catalog (`libraries/platform-widgets/catalog.json`), for the widget block's picker and its settings form. */
  function widgetCatalog(){
    return catalog ||= fetch(new URL('../platform-widgets/catalog.json', base).href, { credentials: 'same-origin' }).then((response) => response.ok ? response.json() : [])
      .then((list) => array(list).map((entry) => ({ id: entry.id, version: clean(entry.version) || '1', title: clean(entry.title) || entry.id, description: clean(entry.description), app: clean(entry.app), configSchema: object(entry.configSchema), selection: entry.selection || null })))
      .catch(() => { catalog = null; return []; });
  }

  // ── Style fit (mirrors v1/flows/fit.ts) ──────────────────────────────────
  /** What each surface plays when nothing else says (v1/flows/styles.ts `SURFACE_DEFAULT_STYLE`). */
  const SURFACE_STYLE = { modal: 'modal', panel: 'panel', call: 'stage', preview: 'panel', page: 'panel' };
  const flatBlocks = (blocks, at) => array(blocks).flatMap((block, index) => [{ block, path: `${at}.${index}` }, ...flatBlocks(block.blocks, `${at}.${index}.blocks`)]);
  /** The styles a flow is checked against: its own style and the defaults of the surfaces it may play on (a call script: the call too). */
  function fitStyleIds(flow){
    const ids = new Set(flow?.style?.id ? [flow.style.id] : []);
    for (const [surface, style] of Object.entries(SURFACE_STYLE)) if (flow?.kind === 'call' || surface !== 'call') ids.add(style);
    return ids;
  }
  /** Warnings, never refusals: `[{ path, style, message }]`, each path naming a block's kind (`steps.<i>.blocks.<j>.kind`) or `style`. */
  function fitOf(flow, style, kinds){
    const issues = [], name = array(style.label)[1] || style.id, offers = object(style.offers);
    const byKind = new Map(array(kinds).map((info) => [info.kind, info]));
    const audiences = new Set(array(flow?.steps).flatMap((step) => audiencesOf(flow, step)));
    for (const audience of audiences) if (!array(offers.audiences).includes(audience))
      issues.push({ path: 'style', style: style.id, message: `${name} is not shown to ${audience === 'public' ? 'the public' : audience === 'customer' ? 'customers' : 'staff'}.` });
    array(flow?.steps).forEach((step, s) => {
      for (const { block, path } of flatBlocks(step.blocks, `steps.${s}.blocks`)) {
        const info = byKind.get(block.kind); if (!info) continue;
        const needs = object(info.needs), at = `${path}.kind`, what = `"${info.title}"`, width = array(offers.width)[1];
        if (needs.width && width && needs.width > width) issues.push({ path: at, style: style.id, message: `${what} needs ${needs.width}px; ${name} is ${width}px wide.` });
        if (needs.fill && !offers.fill) issues.push({ path: at, style: style.id, message: `${what} fills the sheet; ${name} fits its content.` });
        if (needs.agent && !offers.agent) issues.push({ path: at, style: style.id, message: `${what} needs room for the assistant; ${name} has none.` });
        if (needs.deliverable && !offers.preview) issues.push({ path: at, style: style.id, message: `${what} needs the document's preview; ${name} has none.` });
      }
    });
    return issues;
  }
  function fit(flow, styles, kinds){
    const ids = fitStyleIds(flow);
    return array(styles).filter((style) => ids.has(style.id)).flatMap((style) => fitOf(flow, style, kinds));
  }
  /** One line per warning, for beside a block or a field. */
  const fitHtml = (list) => array(list).map((issue) => `<span class="fmk-fit" role="note" data-fit="${esc(issue.path)}" data-fit-style="${esc(issue.style)}"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc(issue.message)}</span>`).join('');

  // ── The style picker ─────────────────────────────────────────────────────
  const styleLabel = (style) => array(style?.label)[1] || style?.id || '';
  /** The flow's default style and its parameters: `{ id, params }`, filled from the style's defaults. */
  function presentationOf(flow, styles){
    const surface = flow?.kind === 'call' ? 'call' : 'panel';
    const id = flow?.style?.id && array(styles).some((style) => style.id === flow.style.id) ? flow.style.id : SURFACE_STYLE[surface];
    const style = array(styles).find((entry) => entry.id === id);
    const params = object(flow?.style?.params);
    return { id, params: Object.fromEntries(array(style?.params).map((param) => [param.key, params[param.key] !== undefined ? params[param.key] : param.default])) };
  }
  /** The picker: the style, then each of its parameters (`data-style-param`), then the warnings for it. */
  function styleFormHtml(flow, styles, kinds, options = {}){
    const chosen = presentationOf(flow, styles), style = array(styles).find((entry) => entry.id === chosen.id), dis = options.readOnly ? 'disabled' : '';
    const label = (param) => esc(array(param.label)[1] || param.key);
    const params = array(style?.params).map((param) => {
      const value = chosen.params[param.key];
      if (param.type === 'choice') return `<label class="fmk-f"><span>${label(param)}</span><select data-style-param="${esc(param.key)}" ${dis}>${array(param.options).map((option) => `<option value="${esc(option.value)}" ${option.value === value ? 'selected' : ''}>${esc(array(option.label)[1] || option.value)}</option>`).join('')}</select></label>`;
      if (param.type === 'boolean') return `<label class="fmk-check"><input type="checkbox" data-style-param="${esc(param.key)}" data-type="bool" ${value ? 'checked' : ''} ${dis}>${label(param)}</label>`;
      if (param.type === 'number') return `<label class="fmk-f"><span>${label(param)}</span><input type="number" data-style-param="${esc(param.key)}" data-type="num" value="${esc(value ?? '')}" ${dis}></label>`;
      return `<label class="fmk-f"><span>${label(param)}</span><input type="color" data-style-param="${esc(param.key)}" value="${esc(value || '#2563eb')}" ${dis}></label>`;
    }).join('');
    const warnings = style ? fitOf(flow, style, kinds) : [];
    return `<label class="fmk-f"><span>${esc(L('style', 'Style'))}</span><select data-style-id ${dis}>${array(styles).map((entry) => `<option value="${esc(entry.id)}" ${entry.id === chosen.id ? 'selected' : ''}>${esc(styleLabel(entry))}</option>`).join('')}</select></label>
      ${style?.description ? `<p class="fmk-hint">${esc(style.description)}</p>` : ''}${params}
      <div class="fmk-fits" data-style-fit>${warnings.length ? fitHtml(warnings) : `<span class="fmk-ok"><i class="fas fa-check" aria-hidden="true"></i>${esc(L('fits', 'Every block fits this style.'))}</span>`}</div>`;
  }
  /** Reads a style picker change into the flow's `style` (`{ id, params }`); a changed style starts from its own defaults. */
  function applyStyleField(flow, styles, field){
    const chosen = presentationOf(flow, styles);
    if (field.matches('[data-style-id]')) {
      const style = array(styles).find((entry) => entry.id === field.value);
      flow.style = { id: field.value, params: Object.fromEntries(array(style?.params).map((param) => [param.key, param.default])) };
      return true;
    }
    const key = field.dataset.styleParam; if (!key) return false;
    const value = field.dataset.type === 'bool' ? field.checked : field.dataset.type === 'num' ? Number(field.value) : field.value;
    flow.style = { id: chosen.id, params: { ...chosen.params, [key]: value } };
    return true;
  }
  /** Widths the preview sheet takes for a style (the modal's size parameter; otherwise the widest the style offers). */
  function sheetWidth(style, params){
    if (style?.id === 'modal') return { s: 480, m: 620, l: 800, full: 960 }[params?.size] || 620;
    return array(style?.offers?.width)[1] || 560;
  }
  /**
   * The step being edited in the chosen style: the flow player's preview (nothing saved, nothing run), mounted in a
   * sheet as wide as the style draws it. Returns `{ destroy }`.
   */
  function stylePreview(el, flow, styles, stepId){
    const chosen = presentationOf(flow, styles), style = array(styles).find((entry) => entry.id === chosen.id);
    el.innerHTML = `<div class="fmk-sheet" data-style="${esc(chosen.id)}" style="--fmk-sheet:${sheetWidth(style, chosen.params)}px"><div class="fmk-sheet-body" data-preview-mount></div></div>`;
    if (!root.FirstMateFlows?.preview) { el.querySelector('[data-preview-mount]').textContent = L('no_player', 'The flow player is not loaded on this page.'); return { destroy(){} }; }
    const definition = JSON.parse(JSON.stringify(flow));
    const player = root.FirstMateFlows.preview(el.querySelector('[data-preview-mount]'), definition, { style: chosen.id, styleParams: chosen.params, stepId, editable: false });
    return { destroy(){ player?.destroy?.(); } };
  }

  const css = `
.fmk-f{display:flex;flex-direction:column;gap:4px;min-width:0}
.fmk-f>span{font-size:11.5px;font-weight:800;color:#667085}
.fmk-row{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap}
.fmk-row>.fmk-f{flex:1 1 120px}
.fmk-check{display:inline-flex;gap:6px;align-items:center;font-weight:700;color:#344054;cursor:pointer}
.fmk-hint{margin:0;color:#667085;font-size:12px;line-height:1.45}
.fmk-more>summary{font-size:11px;font-weight:850;text-transform:uppercase;letter-spacing:.05em;color:#98a2b3;cursor:pointer;margin-top:2px}
.fmk-more[open]{display:flex;flex-direction:column;gap:8px}
.fmk-fit{display:flex;gap:6px;align-items:baseline;color:#b54708;font-weight:700;font-size:11.5px;line-height:1.4}
.fmk-fit i{font-size:10.5px;flex:none}
.fmk-fits{display:flex;flex-direction:column;gap:4px}
.fmk-ok{display:flex;gap:6px;align-items:baseline;color:#067647;font-weight:700;font-size:11.5px}
.fmk-tok{display:inline-block;margin:0 1px;padding:0 6px;border-radius:999px;background:#eef4ff;box-shadow:inset 0 0 0 1px #c7d7fe;color:#3538cd;font-size:.86em;font-weight:800;line-height:1.45;white-space:nowrap}
.fmk-tok.ans{background:#ecfdf3;box-shadow:inset 0 0 0 1px #abefc6;color:#067647}
.fmk-palette{display:flex;flex-direction:column;gap:6px}
.fmk-family{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.fmk-family>span{font-size:10.5px;font-weight:850;color:#98a2b3;text-transform:uppercase;letter-spacing:.05em;flex:0 0 100%}
.fmk-preview{container-type:inline-size;background:repeating-linear-gradient(45deg,#f2f4f7 0 10px,#eef0f3 10px 20px);border:1px solid #eaecf0;border-radius:12px;padding:14px;overflow:auto;min-height:220px;max-height:440px;display:flex;justify-content:center;align-items:flex-start}
.fmk-sheet{width:min(var(--fmk-sheet,560px),100%);background:#fff;border-radius:14px;box-shadow:0 10px 30px rgba(16,24,40,.14);padding:14px 18px 18px}
.fmk-sheet[data-style="call_script"]{border-top:3px solid var(--primary,#2563eb)}
`;
  if (!document.getElementById('fm-flow-editor-kit-css')) { const style = document.createElement('style'); style.id = 'fm-flow-editor-kit-css'; style.textContent = css; document.head.appendChild(style); }

  root.FirstMateFlowEditorKit = { TOKENS, friendly, templated, pills, words, icon, familyTitle, audiencesOf, allowed, palette, newBlock, keysOf, formHtml, fieldLabel, jsonPanelHtml, moreHtml, tidyEach,
    widgetCatalog, fit, fitOf, fitHtml, fitStyleIds, presentationOf, styleFormHtml, applyStyleField, stylePreview, sheetWidth, styleLabel, SURFACE_STYLE };
})();

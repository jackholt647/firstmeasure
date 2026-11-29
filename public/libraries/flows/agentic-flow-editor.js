/* libraries/flows/agentic-flow-editor.js
 *
 * The development editor for an agentic flow (GP-319; docs/architecture/flows.md, "Agentic flows (GP-317)", "Dev
 * mode"), drawn in the dev console's Agentic flows section (dev-console/sections/agentic-flows.js). It edits the
 * definition as data: the agent's header, instructions, default open widget and subject, the opening lines with their
 * suggested replies and widgets, each step's `agent` (instructions, lines, widgets) and the widgets the flow declares,
 * with a picker over the host surface's widgets and the whole platform widget catalog
 * (`libraries/platform-widgets/catalog.json`, the browser copy of `platform/widgets/catalog.ts`). It shows the code
 * behind the flow (the player, its prompt, each widget's module, the domain tools the definition names in
 * `metadata.code_files`) with links; code is changed in a checkout, not here.
 *
 * Nothing is checked here: **Check** sends the definition to the flows API's preview (which parses it with
 * `flowSchemaV2` and its superRefine) and every issue is shown beside the field its path names. **Save for this
 * organization** saves the organization's copy (`PUT /v1/flows/.../flows/:id`, `saveFlow`, published), which wins over
 * the library entry; **Save to the library** writes the `flow_template` entry's definition through the config library
 * (the default for every organization without its own copy).
 *
 *   mountAgenticFlowEditor(root, { api, orgId, flowId, host?, T?, toast?, onBack? }) -> { destroy(), reload() }
 *   host: what the open workspace announced (`fm:agentic-flow:open`): { widgets: [{ id, label?, icon?, files? }] or
 *         { <id>: { label?, files? } }, files?: [{ label, path }], reload?(definition) }
 */

const REPO = 'https://github.com/jackholt647/firstmeasure/blob/codex/consolidated-firstmeasure-20260923/';
const CATALOG = '/libraries/platform-widgets/catalog.json';
// Drawn with the dev console's classes: mounted anywhere else (the agentic workspace's Edit agent, GP-343) it loads the
// console's stylesheet into its own document and wears .fm-dc-scope for the console's colours and form defaults.
const STYLES = '../dev-console/dev-console.css?v=20261129-gp343';
const TABS = [['agent', 'dc_af_tab_agent', 'Agent'], ['steps', 'dc_af_tab_steps', 'Steps'], ['widgets', 'dc_af_tab_widgets', 'Widgets'], ['code', 'dc_af_tab_code', 'Code'], ['json', 'dc_af_tab_json', 'JSON']];
// Files every agentic flow runs on (flows.md, "Agentic flows").
const PLATFORM_FILES = [
  ['dc_af_file_contract', 'The contract (agentSchema, flowSchemaV2 checks)', 'public/v1/flows/contracts.ts'],
  ['dc_af_file_prompt', "What the agent is told (the flow in the assistant's prompt)", 'public/v1/flows/agentic.ts'],
  ['dc_af_file_player', 'The workspace (FirstMateAgenticFlow)', 'public/libraries/flows/agentic.js'],
  ['dc_af_file_style', 'The agentic_workspace style', 'public/v1/flows/styles.ts'],
  ['dc_af_file_editor', 'This editor', 'public/libraries/flows/agentic-flow-editor.js']
];
const CATALOG_FILES = [
  ['dc_af_file_catalog', 'The widget catalog (browser copy)', 'public/libraries/platform-widgets/catalog.json'],
  ['dc_af_file_catalog_server', 'The widget catalog (server: sources, access)', 'public/v1/platform/widgets/catalog.ts'],
  ['dc_af_file_runtime', 'The widget runtime (FirstMateWidgets.mount)', 'public/libraries/platform-widgets/runtime.js']
];

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const array = (value) => Array.isArray(value) ? value : [];
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
const clean = (value) => String(value ?? '').trim();

function styleOutsideConsole(root) {
  if (root.closest?.('.fm-dc')) return;
  root.classList.add('fm-dc-scope');
  const doc = root.ownerDocument || document;
  if (doc.querySelector('link[data-fm-dc-editor]')) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet'; link.setAttribute('data-fm-dc-editor', ''); link.href = new URL(STYLES, import.meta.url).href;
  doc.head.append(link);
}

let catalogRequest = null;
/** The platform widget catalog as the browser reads it (the flow editor kit reads the same file). */
export function widgetCatalog() {
  return catalogRequest ||= fetch(CATALOG, { credentials: 'same-origin' }).then((response) => response.ok ? response.json() : [])
    .then((list) => array(list).map((entry) => ({ id: clean(entry.id), version: clean(entry.version) || '1', title: clean(entry.title) || clean(entry.id), description: clean(entry.description),
      app: clean(entry.app), surfaces: array(entry.surfaces), providers: array(entry.sources).map((source) => clean(source?.provider)).filter(Boolean) })).filter((entry) => entry.id))
    .catch(() => { catalogRequest = null; return []; });
}

/** The host's widgets from an announcement: an array of { id, label?, icon?, files? } or the player's `widgets` map. */
export function hostWidgets(host) {
  const widgets = object(host).widgets;
  const list = Array.isArray(widgets) ? widgets : Object.entries(object(widgets)).map(([id, widget]) => ({ id, ...object(widget) }));
  return list.map((widget) => ({ id: clean(widget.id), label: clean(widget.label), icon: clean(widget.icon), files: array(widget.files).map(clean).filter(Boolean) })).filter((widget) => widget.id);
}

/** A widget id from a catalog id that the flow does not use yet (`scope.measurements` -> `scope_measurements`). */
export function freeWidgetId(flow, base) {
  const taken = new Set(array(flow?.agent?.widgets).map((widget) => widget.id));
  const stem = clean(base).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'widget';
  let id = stem;
  for (let n = 2; taken.has(id); n++) id = `${stem}_${n}`;
  return id;
}

/** Path helpers over the draft: "agent.opening.0.content" and so on. A missing object on the way is made. */
function read(target, path) { return path.split('.').reduce((at, key) => at == null ? undefined : at[key], target); }
function write(target, path, value) {
  const keys = path.split('.');
  let at = target;
  keys.slice(0, -1).forEach((key, i) => {
    if (at[key] == null || typeof at[key] !== 'object') at[key] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    at = at[key];
  });
  const last = keys[keys.length - 1];
  if (value === undefined) { if (Array.isArray(at)) at.splice(Number(last), 1); else delete at[last]; } else at[last] = value;
}

/** Which tab an issue's path is on. */
export function tabOfPath(path) {
  const text = String(path || '');
  if (/^agent\.widgets/.test(text)) return 'widgets';
  if (/^steps\.\d+\.(agent|title)/.test(text)) return 'steps';
  if (/^agent/.test(text)) return 'agent';
  return 'json';
}

/** Where a file opens: the served copy on this host (browser files) and the repository. */
export function fileLinks(path) {
  const file = clean(path).replace(/^\/+/, '');
  const served = /^public\//.test(file) && !/^public\/v1\//.test(file) ? '/' + file.replace(/^public\//, '') : '';
  return { path: file, served, repo: REPO + file.split('/').map(encodeURIComponent).join('/') };
}

/** Removes a widget from the flow and every place that names it (open, opening lines, steps). */
export function removeWidget(flow, id) {
  const agent = flow.agent || {};
  agent.widgets = array(agent.widgets).filter((widget) => widget.id !== id);
  if (agent.open === id) delete agent.open;
  array(agent.opening).forEach((line) => { if (line.widgets) { line.widgets = line.widgets.filter((w) => w !== id); if (!line.widgets.length) delete line.widgets; } });
  array(flow.steps).forEach((step) => { if (step.agent?.widgets) { step.agent.widgets = step.agent.widgets.filter((w) => w !== id); if (!step.agent.widgets.length) delete step.agent.widgets; } });
  return flow;
}

/** Renames a widget everywhere the flow names it. */
export function renameWidget(flow, from, to) {
  const agent = flow.agent || {};
  const swap = (list) => list && list.map((id) => id === from ? to : id);
  array(agent.widgets).forEach((widget) => { if (widget.id === from) widget.id = to; });
  if (agent.open === from) agent.open = to;
  array(agent.opening).forEach((line) => { if (line.widgets) line.widgets = swap(line.widgets); });
  array(flow.steps).forEach((step) => { if (step.agent?.widgets) step.agent.widgets = swap(step.agent.widgets); });
  return flow;
}

/** Declares a picked widget (`host:<id>` or `platform:<catalog id>@<version>`); answers the flow's id for it. */
export function addWidget(flow, pick, { catalog = [], host = [] } = {}) {
  flow.agent ||= {};
  flow.agent.widgets ||= [];
  const [source, rest] = [pick.slice(0, pick.indexOf(':')), pick.slice(pick.indexOf(':') + 1)];
  if (source === 'flow') return rest;
  if (source === 'host') {
    if (flow.agent.widgets.some((widget) => widget.id === rest)) return rest;
    const known = host.find((widget) => widget.id === rest) || {};
    flow.agent.widgets.push({ id: rest, label: known.label || rest, ...(known.icon ? { icon: known.icon } : {}), source: 'host' });
    return rest;
  }
  if (source === 'platform') {
    const [widgetId, version = '1'] = rest.split('@');
    const entry = catalog.find((widget) => widget.id === widgetId && widget.version === version) || { id: widgetId, version, title: widgetId, description: '' };
    const id = freeWidgetId(flow, entry.id);
    flow.agent.widgets.push({ id, label: entry.title.slice(0, 80), source: 'platform', widget: entry.id, version: entry.version, config: {}, ...(entry.description ? { description: entry.description.slice(0, 600) } : {}) });
    return id;
  }
  return '';
}

export function mountAgenticFlowEditor(root, options) {
  const { api, flowId } = options;
  const orgId = () => String(typeof options.orgId === 'function' ? options.orgId() : options.orgId || '');
  const T = options.T || ((_key, fallback) => fallback);
  const toast = options.toast || (() => {});
  const host = () => hostWidgets(options.host);
  const view = { tab: 'agent', flow: null, draft: null, library: null, catalog: [], issues: [], dirty: false, error: '' };
  const flowsPath = (suffix = '') => `/v1/flows/organizations/${encodeURIComponent(orgId())}/flows${suffix}`;
  const libraryPath = `/v1/config-library/entries/flow_template/${encodeURIComponent(flowId)}`;
  styleOutsideConsole(root);

  async function load() {
    view.error = '';
    root.innerHTML = `<p class="fm-dc-empty">${esc(T('dc_af_loading', 'Reading the flow…'))}</p>`;
    try {
      const [found, library, catalog] = await Promise.all([
        api(flowsPath(`/${encodeURIComponent(flowId)}?latest=1`)).then((r) => ({ flow: r.flow }), (error) => ({ error })),
        api(libraryPath).then((r) => r.entry || null, () => null),
        widgetCatalog()
      ]);
      // A library entry that does not play by itself yet (`plays` off) is still edited from the library.
      const flow = found.flow || (found.error?.status === 404 && library?.data?.definition ? { id: flowId, version: 0, definition: library.data.definition } : null);
      if (!flow) throw found.error;
      Object.assign(view, { flow, library, catalog, draft: clone(flow.definition), issues: [], dirty: false });
    } catch (error) { view.error = error.message; }
    render();
  }

  // ── Drawing ─────────────────────────────────────────────────────────────
  const issueAt = (path) => view.issues.filter((issue) => issue.path === path);
  const mark = (path) => issueAt(path).map((issue) => `<small class="fm-dc-af-issue" role="alert">${esc(issue.message)}</small>`).join('');
  const invalid = (path) => issueAt(path).length ? ' aria-invalid="true"' : '';
  const field = (label, path, value, { area = false, rows = 3, placeholder = '', hint = '' } = {}) => `<label class="fm-dc-field">${esc(label)}${area
    ? `<textarea data-af-path="${esc(path)}" rows="${rows}" placeholder="${esc(placeholder)}"${invalid(path)}>${esc(value ?? '')}</textarea>`
    : `<input data-af-path="${esc(path)}" value="${esc(value ?? '')}" placeholder="${esc(placeholder)}"${invalid(path)}>`}${hint ? `<small class="fm-dc-sub">${esc(hint)}</small>` : ''}${mark(path)}</label>`;
  const lines = (label, path, value, hint) => `<label class="fm-dc-field">${esc(label)}<textarea data-af-lines="${esc(path)}" rows="${Math.max(2, array(value).length + 1)}"${invalid(path)}>${esc(array(value).join('\n'))}</textarea>${hint ? `<small class="fm-dc-sub">${esc(hint)}</small>` : ''}${mark(path)}${array(value).map((_v, i) => mark(`${path}.${i}`)).join('')}</label>`;
  const widgets = () => array(view.draft?.agent?.widgets);
  const widgetName = (id) => { const widget = widgets().find((w) => w.id === id); return widget ? widget.label || widget.id : id; };
  /** The widgets a list names, each removable, and a picker of every widget it could add (declared, host, catalog). */
  const widgetChips = (path, value) => `<div class="fm-dc-af-chips" data-af-chips="${esc(path)}">${array(value).map((id, i) => `<span class="fm-dc-badge${issueAt(`${path}.${i}`).length ? ' fm-dc-changed' : ''}">${esc(widgetName(id))} <button type="button" class="fm-dc-af-x" data-af-unlist="${esc(path)}" data-af-id="${esc(id)}" aria-label="${esc(T('dc_af_remove', 'Remove'))}">×</button></span>`).join('')}
    ${picker(`data-af-list="${esc(path)}"`, array(value), true)}</div>${array(value).map((_v, i) => mark(`${path}.${i}`)).join('')}`;
  /** One select over every widget: the flow's own (when `declared`), the host's and the catalog's, grouped by app. */
  function picker(attribute, exclude = [], declared = false) {
    const own = declared ? widgets().filter((w) => !exclude.includes(w.id)) : [];
    const ids = new Set(widgets().map((w) => w.id));
    const hosts = host().filter((w) => !ids.has(w.id));
    const apps = new Map();
    view.catalog.forEach((entry) => { if (!apps.has(entry.app || 'platform')) apps.set(entry.app || 'platform', []); apps.get(entry.app || 'platform').push(entry); });
    return `<select class="fm-dc-input fm-dc-af-pick" ${attribute} aria-label="${esc(T('dc_af_add_widget', 'Add a widget'))}"><option value="">${esc(T('dc_af_add_widget', 'Add a widget…'))}</option>
      ${own.length ? `<optgroup label="${esc(T('dc_af_group_flow', "This flow's widgets"))}">${own.map((w) => `<option value="flow:${esc(w.id)}">${esc(w.label || w.id)} (${esc(w.source === 'platform' ? w.widget : T('dc_af_host', 'host'))})</option>`).join('')}</optgroup>` : ''}
      <optgroup label="${esc(T('dc_af_group_host', "The surface's widgets"))}">${hosts.map((w) => `<option value="host:${esc(w.id)}">${esc(w.label || w.id)}</option>`).join('') || `<option disabled>${esc(T('dc_af_no_host', 'None announced: open the flow on this page'))}</option>`}</optgroup>
      ${[...apps].map(([app, list]) => `<optgroup label="${esc(T('dc_af_group_catalog', 'Widget catalog'))}: ${esc(app)}">${list.map((entry) => `<option value="platform:${esc(entry.id)}@${esc(entry.version)}" title="${esc(entry.description)}">${esc(entry.title)} · ${esc(entry.id)} v${esc(entry.version)}</option>`).join('')}</optgroup>`).join('')}</select>`;
  }

  function agentTab() {
    const agent = object(view.draft.agent);
    const opening = array(agent.opening);
    return `${mark('agent')}<div class="fm-dc-fields">${field(T('dc_af_title', 'Header title'), 'agent.title', agent.title, { placeholder: view.draft.name })}${field(T('dc_af_icon', 'Icon'), 'agent.icon', agent.icon, { placeholder: view.draft.icon || 'fa-wand-magic-sparkles' })}</div>
      ${field(T('dc_af_instructions', 'Instructions (the agent’s prompt in this conversation)'), 'agent.instructions', agent.instructions, { area: true, rows: 12 })}
      <div class="fm-dc-fields"><label class="fm-dc-field">${esc(T('dc_af_open', 'Opens on'))}<select data-af-path="agent.open"${invalid('agent.open')}><option value="">${esc(T('dc_af_open_none', 'Nothing until the first widget'))}</option>${widgets().map((w) => `<option value="${esc(w.id)}" ${w.id === agent.open ? 'selected' : ''}>${esc(w.label || w.id)}</option>`).join('')}${agent.open && !widgets().some((w) => w.id === agent.open) ? `<option selected value="${esc(agent.open)}">${esc(agent.open)}</option>` : ''}</select>${mark('agent.open')}</label>
        <label class="fm-dc-field">${esc(T('dc_af_subject', 'One conversation per'))}<select data-af-path="agent.subject">${[['none', T('dc_af_subject_none', 'person (one only)')], ['document', T('dc_af_subject_document', 'document')], ['project', T('dc_af_subject_project', 'project')]].map(([value, label]) => `<option value="${value}" ${value === (agent.subject || 'none') ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label></div>
      <h3 class="fm-dc-h">${esc(T('dc_af_opening', 'Opening lines'))}</h3>${mark('agent.opening')}
      ${opening.map((line, l) => `<section class="fm-dc-af-card"><div class="fm-dc-af-cardhead"><strong>${esc(T('dc_af_line', 'Line'))} ${l + 1}</strong><button type="button" class="fm-dc-btn fm-dc-danger" data-af-remove="agent.opening.${l}">${esc(T('dc_af_remove', 'Remove'))}</button></div>
        ${field(T('dc_af_content', 'What the agent says'), `agent.opening.${l}.content`, line.content, { area: true, rows: 3 })}
        ${lines(T('dc_af_replies', 'Suggested replies (one per line)'), `agent.opening.${l}.suggested_replies`, line.suggested_replies)}
        ${field(T('dc_af_placeholder', 'Composer placeholder'), `agent.opening.${l}.composer_placeholder`, line.composer_placeholder)}
        <div class="fm-dc-field">${esc(T('dc_af_inline', 'Widgets shown in the message'))}${widgetChips(`agent.opening.${l}.widgets`, line.widgets)}</div></section>`).join('')}
      <div class="fm-dc-actions"><button type="button" class="fm-dc-btn" data-af-add-line ${opening.length >= 4 ? 'disabled' : ''}><i class="fas fa-plus" aria-hidden="true"></i> ${esc(T('dc_af_add_line', 'Add an opening line'))}</button></div>`;
  }

  function stepsTab() {
    const steps = array(view.draft.steps);
    return `<p class="fm-dc-sub">${esc(T('dc_af_steps_intro', 'The agent works through the steps in order; the person never sees them. Blocks, branches and the rest are in JSON.'))}</p>
      ${steps.map((step, s) => `<section class="fm-dc-af-card"><div class="fm-dc-af-cardhead"><strong>${s + 1}. ${esc(step.title || step.id)}</strong><small class="fm-dc-sub">${esc(step.id)}${step.id === view.draft.start ? ' · ' + esc(T('dc_af_start', 'start')) : ''}${array(step.blocks).length ? ' · ' + array(step.blocks).length + ' ' + esc(T('dc_af_blocks', 'blocks')) : ''}</small></div>
        ${field(T('dc_af_step_title', 'Title'), `steps.${s}.title`, step.title)}
        ${field(T('dc_af_step_instructions', 'What the agent is told about this step'), `steps.${s}.agent.instructions`, step.agent?.instructions, { area: true, rows: 5 })}
        ${lines(T('dc_af_step_say', 'Lines it says on entering (one per line)'), `steps.${s}.agent.say`, step.agent?.say)}
        <div class="fm-dc-field">${esc(T('dc_af_step_widgets', 'Widgets for this step'))}${widgetChips(`steps.${s}.agent.widgets`, step.agent?.widgets)}</div></section>`).join('') || `<p class="fm-dc-empty">${esc(T('dc_af_no_steps', 'No steps.'))}</p>`}`;
  }

  function widgetsTab() {
    const catalog = (id, version) => view.catalog.find((entry) => entry.id === id && entry.version === (version || '1'));
    return `<p class="fm-dc-sub">${esc(T('dc_af_widgets_intro', 'Host widgets are drawn by the app that opens the flow; catalog widgets are mounted with FirstMateWidgets.mount. Any catalog widget can be added.'))}</p>
      ${mark('agent.widgets')}
      ${widgets().map((w, i) => { const at = `agent.widgets.${i}`, known = w.source === 'platform' ? catalog(w.widget, w.version) : null; return `<section class="fm-dc-af-card" data-af-widget="${esc(w.id)}"><div class="fm-dc-af-cardhead"><strong>${esc(w.label || w.id)}</strong><span class="fm-dc-badge">${esc(w.source === 'platform' ? T('dc_af_catalog', 'catalog') : T('dc_af_host', 'host'))}</span><button type="button" class="fm-dc-btn fm-dc-danger" data-af-drop="${esc(w.id)}">${esc(T('dc_af_remove', 'Remove'))}</button></div>
        <div class="fm-dc-fields">${field(T('dc_af_widget_id', 'Id'), `${at}.id`, w.id)}${field(T('dc_af_widget_label', 'Label'), `${at}.label`, w.label)}${field(T('dc_af_icon', 'Icon'), `${at}.icon`, w.icon, { placeholder: 'fa-…' })}</div>
        ${w.source === 'platform' ? `<div class="fm-dc-fields">${field(T('dc_af_widget_widget', 'Catalog widget'), `${at}.widget`, w.widget)}${field(T('dc_af_widget_version', 'Version'), `${at}.version`, w.version)}</div>
          ${known ? `<small class="fm-dc-sub">${esc(known.title)} · ${esc(known.app)} · ${esc(known.description)}</small>` : `<small class="fm-dc-af-issue">${esc(T('dc_af_widget_unknown', 'Not in the widget catalog.'))}</small>`}
          <label class="fm-dc-field">${esc(T('dc_af_widget_config', 'Configuration (JSON)'))}<textarea class="fm-dc-code fm-dc-af-json" data-af-json="${esc(at)}.config" rows="3"${invalid(`${at}.config`)}>${esc(JSON.stringify(w.config || {}, null, 2))}</textarea>${mark(`${at}.config`)}</label>` : ''}
        ${field(T('dc_af_widget_description', 'What the agent is told it is for'), `${at}.description`, w.description, { area: true, rows: 2 })}${mark(at)}</section>`; }).join('') || `<p class="fm-dc-empty">${esc(T('dc_af_no_widgets', 'This flow declares no widgets.'))}</p>`}
      <div class="fm-dc-field">${esc(T('dc_af_declare', 'Declare a widget'))}${picker('data-af-declare')}</div>`;
  }

  function codeTab() {
    const fileRow = (label, path) => { const link = fileLinks(path); return `<li class="fm-dc-row"><span>${esc(label)}<small><code>${esc(link.path)}</code></small></span>${link.served ? `<a class="fm-dc-btn" href="${esc(link.served)}" target="_blank" rel="noopener">${esc(T('dc_af_open_served', 'Served'))}</a>` : ''}<a class="fm-dc-btn" href="${esc(link.repo)}" target="_blank" rel="noopener">${esc(T('dc_af_open_repo', 'GitHub'))}</a><button type="button" class="fm-dc-btn" data-af-copy="${esc(link.path)}">${esc(T('dc_af_copy', 'Copy path'))}</button></li>`; };
    const named = array(object(view.draft.metadata).code_files).map((file) => typeof file === 'string' ? { path: file } : object(file)).filter((file) => clean(file.path));
    const announced = array(object(options.host).files).map(object).filter((file) => clean(file.path));
    const hostRows = host().flatMap((widget) => widget.files.map((path) => [`${widget.label || widget.id} (${T('dc_af_host', 'host')})`, path]));
    const platformUsed = widgets().filter((w) => w.source === 'platform');
    return `<p class="fm-dc-sub">${esc(T('dc_af_code_intro', 'The instructions and widgets are data, edited here. What they run is code: change it in a checkout and ship it.'))}</p>
      <h3 class="fm-dc-h">${esc(T('dc_af_code_definition', 'Where this definition lives'))}</h3>
      <ul class="fm-dc-list"><li class="fm-dc-row"><span>${esc(view.flow.version ? T('dc_af_org_copy', "This organization's copy") : T('dc_af_library', 'The library entry'))}<small>${view.flow.version ? `flows ${esc(flowId)} v${Number(view.flow.version)}` : `config library flow_template/${esc(flowId)}${view.library ? ' r' + Number(view.library.revision) : ''}`}</small></span></li></ul>
      ${named.length || announced.length ? `<h3 class="fm-dc-h">${esc(T('dc_af_code_domain', 'Domain tools and modules'))}</h3><ul class="fm-dc-list">${[...announced, ...named].map((file) => fileRow(clean(file.label) || clean(file.path).split('/').pop(), file.path)).join('')}</ul>` : ''}
      ${hostRows.length ? `<h3 class="fm-dc-h">${esc(T('dc_af_code_host', "The surface's widgets"))}</h3><ul class="fm-dc-list">${hostRows.map(([label, path]) => fileRow(label, path)).join('')}</ul>` : ''}
      ${platformUsed.length ? `<h3 class="fm-dc-h">${esc(T('dc_af_code_catalog_used', 'Catalog widgets it uses'))}</h3><ul class="fm-dc-list">${platformUsed.map((w) => { const entry = view.catalog.find((c) => c.id === w.widget) || {}; return `<li class="fm-dc-row"><span>${esc(w.label || w.id)}<small>${esc(w.widget)} v${esc(w.version || '1')} · ${esc(T('dc_af_sources', 'data'))}: ${esc(array(entry.providers).join(', ') || '?')}</small></span></li>`; }).join('')}</ul>` : ''}
      <h3 class="fm-dc-h">${esc(T('dc_af_code_platform', 'Every agentic flow'))}</h3><ul class="fm-dc-list">${[...PLATFORM_FILES, ...CATALOG_FILES].map(([key, label, path]) => fileRow(T(key, label), path)).join('')}</ul>
      <p class="fm-dc-sub">${esc(T('dc_af_code_more', 'A flow names more files in metadata.code_files ([{ label, path }]) in JSON.'))}</p>`;
  }

  function jsonTab() {
    return `<p class="fm-dc-sub">${esc(T('dc_af_json_intro', 'The whole definition. Apply puts it back into the other tabs.'))}</p>
      <textarea class="fm-dc-code" data-af-whole spellcheck="false" rows="24" aria-label="${esc(T('dc_af_tab_json', 'JSON'))}">${esc(JSON.stringify(view.draft, null, 2))}</textarea>
      <div class="fm-dc-actions"><button type="button" class="fm-dc-btn" data-af-apply-json>${esc(T('dc_af_apply', 'Apply'))}</button></div>`;
  }

  function render() {
    if (view.error || !view.flow) {
      root.innerHTML = `${back()}<p class="fm-dc-error">${esc(view.error || T('dc_af_missing', 'This flow could not be read.'))}</p>`;
      return;
    }
    const isLibrary = !view.flow.version;
    root.innerHTML = `${back()}
      <p class="fm-dc-intro"><strong>${esc(view.draft.agent?.title || view.draft.name || flowId)}</strong><span class="fm-dc-sub">${esc(flowId)} · ${isLibrary
        ? esc(T('dc_af_from_library', 'the library default: this organization has no copy yet'))
        : esc(T('dc_af_from_org', "this organization's copy")) + ` v${Number(view.flow.version)}${view.flow.status === 'draft' ? ' (' + esc(T('dc_af_draft', 'draft')) + ')' : ''}`}${view.draft.kind !== 'agentic' ? ' · ' + esc(T('dc_af_not_agentic', 'not an agentic flow')) : ''}</span>
        <span class="fm-dc-badge fm-dc-changed" data-af-dirty ${view.dirty ? '' : 'hidden'}>${esc(T('dc_af_unsaved', 'Unsaved changes'))}</span></p>
      <nav class="fm-dc-tabs">${TABS.map(([id, key, label]) => `<button type="button" data-af-tab="${id}" aria-pressed="${id === view.tab}">${esc(T(key, label))}${view.issues.some((issue) => tabOfPath(issue.path) === id) ? ' •' : ''}</button>`).join('')}</nav>
      <div data-af-pane>${({ agent: agentTab, steps: stepsTab, widgets: widgetsTab, code: codeTab, json: jsonTab })[view.tab]()}</div>
      <div data-af-issues></div>
      <label class="fm-dc-field" style="margin-top:10px">${esc(T('dc_af_note', 'Note (optional)'))}<input data-af-note maxlength="2000"></label>
      <div class="fm-dc-actions fm-dc-af-save">
        <button type="button" class="fm-dc-btn" data-af-check>${esc(T('dc_af_check', 'Check'))}</button>
        <button type="button" class="fm-dc-btn fm-dc-primary" data-af-save-org>${esc(T('dc_af_save_org', 'Save for this organization'))}</button>
        ${view.library ? `<button type="button" class="fm-dc-btn" data-af-save-library>${esc(T('dc_af_save_library', 'Save to the library'))}</button>` : ''}
        <button type="button" class="fm-dc-btn" data-af-discard ${view.dirty ? '' : 'hidden'}>${esc(T('dc_af_discard', 'Discard changes'))}</button></div>
      <p class="fm-dc-sub">${esc(view.library ? (isLibrary
        ? T('dc_af_save_hint_library', 'Saving for this organization makes its own copy, which then wins over the library entry. Saving to the library changes the default for every organization without a copy.')
        : T('dc_af_save_hint_org', 'This organization plays its own copy; a library save does not reach it.'))
        : T('dc_af_save_hint_plain', 'Saved as a new published version of this organization’s flow.'))}</p>`;
    // Every issue is also listed under the tabs, so one on another tab (or on a field no tab draws) is not missed.
    if (view.issues.length) root.querySelector('[data-af-issues]').innerHTML = `<ul class="fm-dc-error fm-dc-af-issues">${view.issues.map((issue) => `<li><button type="button" class="fm-dc-link" data-af-goto="${esc(issue.path)}"><code>${esc(issue.path || T('dc_af_flow', 'flow'))}</code> ${esc(issue.message)}</button></li>`).join('')}</ul>`;
  }
  const back = () => options.onBack ? `<div class="fm-dc-actions" style="margin-top:0"><button type="button" class="fm-dc-btn" data-af-back><i class="fas fa-arrow-left" aria-hidden="true"></i> ${esc(T('dc_af_back', 'Agentic flows'))}</button></div>` : '';

  // ── Editing ─────────────────────────────────────────────────────────────
  // Typing never redraws (the field keeps its focus); adding or removing something does, at the same scroll.
  const changed = (redraw = false) => {
    view.dirty = true;
    if (redraw) { const scroller = root.closest('.fm-dc-body') || root, y = scroller.scrollTop; render(); scroller.scrollTop = y; return; }
    root.querySelectorAll('[data-af-dirty], [data-af-discard]').forEach((node) => { node.hidden = false; });
  };
  const optional = (value) => clean(value) === '' ? undefined : value;
  function onInput(event) {
    const target = event.target;
    if (target.dataset.afPath) {
      const path = target.dataset.afPath;
      // Required text stays as typed (the check names it); an empty optional field is left out.
      const required = /^agent\.instructions$|^agent\.opening\.\d+\.content$|^agent\.widgets\.\d+\.(id|label)$|^steps\.\d+\.title$/.test(path);
      write(view.draft, path, required ? target.value : optional(target.value));
      return changed(target.tagName === 'SELECT');
    }
    if (target.dataset.afLines) {
      const values = target.value.split('\n').map((line) => line.trim()).filter(Boolean);
      // A step's `say` is always a list; suggested replies are left out when empty.
      write(view.draft, target.dataset.afLines, values.length || /\.say$/.test(target.dataset.afLines) ? values : undefined);
      return changed();
    }
    if (target.dataset.afJson) {
      try { write(view.draft, target.dataset.afJson, JSON.parse(target.value || '{}')); target.removeAttribute('aria-invalid'); }
      catch (_) { target.setAttribute('aria-invalid', 'true'); }
      return changed();
    }
  }
  function onChange(event) {
    const target = event.target;
    if (target.dataset.afList !== undefined && target.value) {
      const path = target.dataset.afList;
      const id = addWidget(view.draft, target.value, { catalog: view.catalog, host: host() });
      const list = array(read(view.draft, path));
      if (id && !list.includes(id)) write(view.draft, path, [...list, id]);
      return changed(true);
    }
    // A widget's new id is carried to every place that named the old one.
    if (/^agent\.widgets\.\d+\.id$/.test(target.dataset.afPath || '') && target.defaultValue && target.value.trim() && target.defaultValue !== target.value.trim()) {
      renameWidget(view.draft, target.defaultValue, target.value.trim());
      return changed(true);
    }
    if (target.dataset.afDeclare !== undefined && target.value) {
      addWidget(view.draft, target.value, { catalog: view.catalog, host: host() });
      return changed(true);
    }
  }
  async function onClick(event) {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.matches('[data-af-back]')) return options.onBack?.();
    if (target.dataset.afTab) { view.tab = target.dataset.afTab; return render(); }
    if (target.dataset.afGoto !== undefined) {
      view.tab = tabOfPath(target.dataset.afGoto); render();
      root.querySelector(`[data-af-path="${CSS.escape(target.dataset.afGoto)}"], [data-af-lines="${CSS.escape(target.dataset.afGoto)}"], [data-af-json="${CSS.escape(target.dataset.afGoto)}"]`)?.focus();
      return;
    }
    if (target.dataset.afUnlist) {
      const path = target.dataset.afUnlist, list = array(read(view.draft, path)).filter((id) => id !== target.dataset.afId);
      write(view.draft, path, list.length ? list : undefined);
      return changed(true);
    }
    if (target.dataset.afDrop) { removeWidget(view.draft, target.dataset.afDrop); return changed(true); }
    if (target.dataset.afRemove) { write(view.draft, target.dataset.afRemove, undefined); return changed(true); }
    if (target.matches('[data-af-add-line]')) { view.draft.agent ||= {}; view.draft.agent.opening = [...array(view.draft.agent.opening), { content: '' }]; return changed(true); }
    if (target.dataset.afCopy) { try { await navigator.clipboard.writeText(target.dataset.afCopy); toast(T('dc_af_copied', 'Path copied')); } catch (_) { toast(target.dataset.afCopy); } return; }
    if (target.matches('[data-af-apply-json]')) {
      try { view.draft = JSON.parse(root.querySelector('[data-af-whole]').value); view.issues = []; changed(true); }
      catch (error) { view.issues = [{ path: '', message: `${T('dc_af_bad_json', 'This is not valid JSON:')} ${error.message}` }]; render(); }
      return;
    }
    if (target.matches('[data-af-discard]')) { Object.assign(view, { draft: clone(view.flow.definition), issues: [], dirty: false }); return render(); }
    if (target.matches('[data-af-check]')) return run(check);
    if (target.matches('[data-af-save-org]')) return run(saveOrg);
    if (target.matches('[data-af-save-library]')) return run(saveLibrary);
  }

  // ── The contract's checks and saving ────────────────────────────────────
  /** Issues from a refusal: the flows API's `details.issues` ({ path, message }), the config library's errors. */
  function issuesOf(error) {
    const details = object(error.body?.details);
    const list = array(details.issues).map((issue) => ({ path: clean(issue.path).replace(/^definition\./, ''), message: clean(issue.message) }));
    if (list.length) return list;
    const lines = array(details.errors || error.body?.errors).map((line) => ({ path: '', message: clean(line) }));
    return lines.length ? lines : [{ path: '', message: error.message }];
  }
  async function run(action) {
    const note = root.querySelector('[data-af-note]')?.value || '';
    root.querySelectorAll('.fm-dc-af-save button').forEach((button) => { button.disabled = true; });
    try { await action(note.trim()); }
    catch (error) { view.issues = error.status === 409 ? [{ path: '', message: T('dc_af_conflict', 'Someone saved this flow after you opened it. Discard and reopen it to see their change.') }] : issuesOf(error); }
    render();
    // The note stays for another try after a refusal.
    const input = root.querySelector('[data-af-note]'); if (input && view.issues.length) input.value = note;
  }
  async function check() {
    await api(flowsPath('/preview'), { method: 'POST', body: { definition: view.draft } });
    view.issues = [];
    toast(T('dc_af_check_ok', 'No problems found'));
  }
  async function saveOrg() {
    const { flow } = await api(flowsPath(`/${encodeURIComponent(flowId)}`), { method: 'PUT', body: { definition: view.draft, publish: true, expected_version: Number(view.flow.version) || 0 } });
    Object.assign(view, { flow, draft: clone(flow.definition), issues: [], dirty: false });
    toast(T('dc_af_saved_org', "Saved as this organization's copy") + ` v${Number(flow.version)}`);
    announceSaved(flow.definition, flow.version);
  }
  async function saveLibrary(note) {
    const entry = view.library;
    const result = await api(libraryPath, { method: 'PUT', body: { data: { ...object(entry.data), definition: view.draft }, expected_revision: Number(entry.revision) || 0, ...(note ? { note } : {}) } });
    view.library = result.entry || (await api(libraryPath)).entry;
    view.issues = [];
    if (!view.flow.version) { view.flow = { ...view.flow, definition: clone(view.draft) }; view.dirty = false; announceSaved(view.draft, 0); }
    toast(result.changed === false ? T('dc_af_unchanged', 'Nothing changed') : T('dc_af_saved_library', 'Saved to the library'));
  }
  /** The open workspace reads the flow again (its `reload`), and anything else listening hears of the save. */
  function announceSaved(definition, version) {
    try { options.host?.reload?.(clone(definition)); } catch (_) {}
    window.dispatchEvent(new CustomEvent('fm:agentic-flow:saved', { detail: { orgId: orgId(), flowId, version: Number(version) || 0, definition: clone(definition) } }));
  }

  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);
  root.addEventListener('click', onClick);
  load();
  return {
    reload: load,
    destroy() { root.removeEventListener('input', onInput); root.removeEventListener('change', onChange); root.removeEventListener('click', onClick); root.innerHTML = ''; },
    get state() { return view; }
  };
}

/* Material calculations editor (GP-296): the organization's default material calculations, full screen, with the
 * shared assistant beside them.
 *
 * The calculations are the organization's measurement defaults (public/v1/materials/measurement-defaults.ts): the
 * materials every roof report's materials page and every new default work order buy from the measurements. They are an
 * artifact: lines in collapsible categories (Shingles, Dry-in, ...) in one to three columns by width, each in plain
 * English; clicking a line shows its exact formula under the English as a small math snippet. The assistant edits the
 * lines with its material_calculations_* tools. Each tool edit is one save; while a turn runs this reads the
 * calculations again, and every line that changed is scrolled into a comfortable view and typed out. The server writes
 * the plain English; this file only shows it.
 *
 * On the agentic flow player (GP-374, docs/architecture/flows.md "Agentic flows"): the editor is the agentic flow
 * `ops_configuration` (config library `flow_template/ops_configuration`, its server half materials/ops-configuration-flow.ts)
 * played by libraries/flows/agentic.js, titled "Ops configuration", in the flow's conversation (the organization's).
 * This file gives the player its host widgets and keeps everything the editor did:
 *   - `lists`: the lists side by side (materials, labor, equipment, any combination; the chips above them switch them,
 *     with Collapse all), the conversation on the left (GP-304, GP-305). On a phone it is the one pane.
 *   - `workflow`: the scope-of-work questions and which categories each answer uses (calculations-workflow.js, GP-298).
 *   - `ops_group` (each step's widget names it, `widget: "ops_group"`, its `config: { list, groups?, keys?, exclude? }`
 *     choosing the lines): the setup walks the groups a piece at a time, each drawn in the chat as just that group's
 *     lines, two or more categories side by side (GP-374 on a phone; GP-379 on a desktop too, the player's `inChat`); the
 *     order of the groups is the flow's steps (data). A reply that shows a group folds the earlier ones away (their cards
 *     stay in the conversation, and a tap opens one again). The whole lists show only when asked for (GP-379: no lists or
 *     tabs from the start).
 *   - A reply's `{ type: "ops_configuration_close" }` render (the walk's "Back to my lists") closes the editor once read.
 * The agent's changes are typed out wherever the line is on screen (the group in the chat, or the lists), and its reply
 * waits for that (holdReply, GP-306); its material_calculations_view renders switch the widget or bring categories up.
 *
 *   FirstMateCalculationsEditor.open({ orgId, lists, focus, tab?, launch?, onClose? })   opens it over the whole page
 *     lists: which of 'materials', 'labor', 'equipment' are shown side by side; focus: shown too.
 *     launch ({ lists, tab, groups }, materials/scope-variants-assistant.ts, GP-298): the tab and categories it opens on.
 *   FirstMateCalculationsEditor.openAnywhere(options)   the same, in the top window when this page is a project frame
 *   FirstMateCalculationsEditor.fromRoute(route, options)   opened again where the page's address says it was (GP-305)
 *   FirstMateCalculationsEditor.close()
 *
 * Openers: Settings > Reports > Default materials and labor (settings/measurement-defaults.js) and the Ops tab's
 * Materials header (materials/project.js), for people who can manage company settings.
 */
(function(root){
  'use strict';
  if (root.FirstMateCalculationsEditor?.version) return;
  const VERSION = '20261130-gp379b';
  const FLOW_ID = 'ops_configuration';
  const WORKFLOW_SRC = 'calculations-workflow.js?v=20261126-gp298';
  const PLAYER_SRC = `../../flows/agentic.js?v=${VERSION}`;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('materials', key, value, values) ?? value; };
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  // The player's phone (GP-366): one chat, the lists one pane, the groups drawn in the conversation.
  const isPhone = () => !!root.matchMedia?.('(max-width: 900px)').matches;
  const COLLAPSED_KEY = 'fm.calculations-editor.collapsed';
  const POLL_MS = 700;
  const PARTS = ['label', 'product', 'summary'];
  const SCRIPT_SRC = document.currentScript?.src || '';
  const FILES = [
    { label:'Ops configuration editor (browser)', path:'public/libraries/apps/materials/calculations-editor.js' },
    { label:'Workflow tab (browser)', path:'public/libraries/apps/materials/calculations-workflow.js' },
    { label:'Ops configuration flow: guide, checklist, brand answer (server)', path:'public/v1/materials/ops-configuration-flow.ts' },
    { label:'material_calculations_* tools (server)', path:'public/v1/materials/calculations-assistant.ts' }
  ];

  function csrf(){
    try {
      const name = text(root.__APP?.platformSessionCookieName || 'fm_platform_session');
      const found = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${encodeURIComponent(`${name}_csrf`)}=`));
      return found ? decodeURIComponent(found.split('=').slice(1).join('=')) : '';
    } catch (_) { return ''; }
  }
  async function request(path, options = {}){
    if (root.MaterialsAPI?.request) return root.MaterialsAPI.request(path, options);
    const base = text(root.__APP?.materialsApiBase) || `${location.origin}/v1/materials`;
    const method = text(options.method || 'GET').toUpperCase();
    const response = await fetch(`${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`, { method, credentials:'include', cache:'no-store', headers:{ Accept:'application/json', ...(options.body ? { 'Content-Type':'application/json' } : {}), ...(method !== 'GET' && csrf() ? { 'X-Platform-CSRF':csrf() } : {}) }, ...(options.body ? { body:JSON.stringify(options.body) } : {}) });
    const raw = await response.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) {}
    if (!response.ok || data?.ok === false) { const error = new Error(text(data?.message || data?.error) || `Request failed (${response.status})`); error.status = response.status; error.data = data; throw error; }
    return data;
  }
  const loadScript = (file, ready) => new Promise((resolve, reject) => {
    if (ready()) return resolve();
    const script = document.createElement('script');
    try { script.src = new URL(file, SCRIPT_SRC || `${location.origin}/libraries/apps/materials/calculations-editor.js`).href; } catch (_) { script.src = file; }
    script.onload = () => (ready() ? resolve() : reject(new Error(`Could not load ${file}`)));
    script.onerror = () => reject(new Error(`Could not load ${file}`));
    document.head.appendChild(script);
  });

  function injectStyles(){
    if (document.getElementById('fm-calculations-editor-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-calculations-editor-style';
    // The workspace, header and conversation are the agentic flow player's (.fmaf-*, styled after this editor); these are
    // the lists, the groups and the lines.
    style.textContent = `
      .mce-view{color:#1d2939;font-size:13px}
      .mce-bar{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin:0 6px 14px}
      .mce-tool{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border:0;border-radius:9px;background:transparent;color:#475467;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}
      .mce-tool:hover{background:rgba(15,23,42,.06)}
      .mce-state{padding:60px 20px;text-align:center;color:#667085}
      .mce-cols{columns:340px 3;column-gap:24px}
      .mce-cat{break-inside:avoid;margin:0 0 20px;background:#f9fafb;border-radius:14px;box-shadow:inset 0 0 0 1px rgba(16,24,40,.05)}
      .mce-cat-head{display:flex;align-items:center;gap:8px;width:100%;padding:16px 20px 12px;border:0;background:transparent;font:inherit;font-weight:700;font-size:13.5px;color:#101828;cursor:pointer;text-align:left;border-radius:14px}
      .mce-cat-head i{width:12px;color:#98a2b3;font-size:11px;transition:transform .2s ease}
      .mce-cat-head[aria-expanded="false"] i{transform:rotate(-90deg)}
      .mce-cat-head small{margin-left:auto;font-weight:600;font-size:11.5px;color:#98a2b3}
      /* Opening and closing a category slides its lines (GP-304). */
      .mce-lines{display:grid;grid-template-rows:1fr;transition:grid-template-rows .32s cubic-bezier(.2,.8,.25,1),opacity .24s ease}
      .mce-cat-head[aria-expanded="false"] ~ .mce-lines{grid-template-rows:0fr;opacity:0}
      .mce-lines-in{min-height:0;overflow:hidden;padding:0 14px}
      .mce-lines-in::after{content:'';display:block;height:14px}
      .mce-list.is-entering{animation:mce-list-in .34s cubic-bezier(.2,.8,.25,1) both}
      .mce-list.is-leaving{opacity:0;transform:translateY(6px) scale(.985);transition:opacity .22s ease,transform .22s ease}
      @keyframes mce-list-in{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
      .mce-line{position:relative;padding:12px 14px;border-radius:10px;cursor:pointer;transition:background .25s ease,box-shadow .25s ease}
      .mce-line + .mce-line{margin-top:4px}
      .mce-line:hover{background:#fff}
      .mce-line.is-open{background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.08)}
      .mce-line::before{content:'';position:absolute;left:4px;top:12px;bottom:12px;width:3px;border-radius:2px;background:var(--primary,#d93025);opacity:0;transform:scaleY(.4);transition:opacity .25s ease,transform .25s ease}
      /* The line the agent is changing: lifted onto white with a thin accent, not a coloured fill (GP-306). */
      .mce-line.is-changing{background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.1),inset 0 0 0 1px rgba(16,24,40,.06)}
      .mce-line.is-changing::before{opacity:1;transform:none}
      .mce-line.is-off .mce-name,.mce-line.is-off .mce-plain{color:#98a2b3}
      .mce-line.is-new{animation:mce-in .35s ease}
      .mce-line.is-leaving{opacity:0;transform:translateX(-6px);transition:opacity .3s ease,transform .3s ease}
      @keyframes mce-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
      .mce-line-top{display:flex;align-items:baseline;gap:8px}
      .mce-name{font-weight:650;color:#101828}
      .mce-product{min-width:0;flex:1;font-size:12px;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mce-plain{margin:3px 0 0;line-height:1.45;color:#344054}
      .mce-typing::after{content:'';display:inline-block;width:2px;height:1em;margin-left:1px;vertical-align:-2px;background:#344054}
      .mce-switch{position:relative;flex:none;width:30px;height:18px;border:0;border-radius:9px;background:#d0d5dd;cursor:pointer;transition:background .2s ease;align-self:center}
      .mce-switch::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.2);transition:transform .2s ease}
      .mce-switch[aria-checked="true"]{background:var(--primary,#d93025)}
      .mce-switch[aria-checked="true"]::after{transform:translateX(12px)}
      .mce-detail{margin-top:10px;display:grid;gap:8px}
      .mce-math{padding:9px 12px;border-radius:9px;background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.08);font-family:'Cambria Math','STIX Two Math','Latin Modern Math',Cambria,'Times New Roman',serif;font-size:14.5px;line-height:1.6;color:#1d2939}
      .mce-math-row{display:flex;gap:10px;flex-wrap:wrap}
      .mce-math-when{font-style:italic;color:#667085;white-space:nowrap}
      .mce-math-expr{font-style:italic}
      .mce-actions{display:flex;flex-wrap:wrap;gap:6px}
      .mce-ask{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:0;border-radius:8px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:12px;font-weight:650;cursor:pointer}
      .mce-chips{display:inline-flex;gap:2px;padding:3px;border-radius:10px;background:#f2f4f7}
      .mce-chip{height:28px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:#667085;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}
      .mce-chip[aria-pressed="true"]{background:#fff;color:#101828;box-shadow:0 1px 2px rgba(16,24,40,.12)}
      .mce-lists{display:grid;gap:32px;align-items:start}
      .mce-lists[data-count="2"]{grid-template-columns:repeat(2,minmax(0,1fr))}
      .mce-lists[data-count="3"]{grid-template-columns:repeat(3,minmax(0,1fr))}
      .mce-lists:not([data-count="1"]) .mce-cols{columns:1}
      .mce-list-head{display:flex;align-items:center;gap:10px;margin:2px 6px 14px}
      .mce-list-head h3{margin:0;font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#667085}
      .mce-list-head small{color:#98a2b3;font-size:11.5px}
      .mce-list-head .mce-switch{margin-left:auto}
      .mce-list.is-off .mce-cols{opacity:.55}
      .mce-note{margin:0;color:#667085;font-size:12.5px;line-height:1.45}
      /* A group in the chat on a phone (GP-374): just that group's lines, compact. */
      .mce-group-head{display:flex;align-items:center;gap:8px;margin:2px 4px 8px;font-weight:700;font-size:13.5px;color:#101828}
      .mce-group-head i{color:var(--primary-readable,var(--primary,#d93025));font-size:12px}
      .mce-group-head small{margin-left:auto;font-weight:600;font-size:11.5px;color:#98a2b3}
      .mce-group .mce-line{padding:10px 10px 10px 12px;background:#f9fafb}
      .mce-group .mce-line + .mce-line{margin-top:6px}
      .mce-group .mce-state{padding:18px 8px}
      /* Two or more categories side by side (GP-379: shingles and dry-in), one under the other when narrow. */
      .mce-group-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px 14px;align-items:start}
      .mce-group-col h4{margin:2px 4px 6px;font-size:11.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#667085}
      @media(prefers-reduced-motion:reduce){.mce-lines,.mce-list.is-leaving{transition:none}.mce-list.is-entering{animation:none}}
      @media(max-width:1300px){.mce-lists[data-count="3"]{grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media(max-width:900px){.mce-lists[data-count]{grid-template-columns:minmax(0,1fr)}.mce-chips{display:none}.mce-view[data-mce-view=lists],.mce-view[data-mce-view=workflow]{padding:8px 12px 24px}}
    `;
    document.head.appendChild(style);
  }

  let current = null;

  function readCollapsed(){ try { return new Set(JSON.parse(root.localStorage?.getItem(COLLAPSED_KEY) || '[]')); } catch (_) { return new Set(); } }
  function writeCollapsed(set){ try { root.localStorage?.setItem(COLLAPSED_KEY, JSON.stringify([...set])); } catch (_) {} }

  const LISTS = ['materials', 'labor', 'equipment'];
  const LIST_NAMES = { materials:() => t('calc_editor_list_materials', 'Materials'), labor:() => t('calc_editor_list_labor', 'Labor'), equipment:() => t('calc_editor_list_equipment', 'Equipment') };
  const LIST_PREFIX = { materials:'m', labor:'l', equipment:'e' };
  const list = (value) => (Array.isArray(value) ? value : []).map(text).filter(Boolean);

  function open(options = {}){
    const orgId = text(typeof options.orgId === 'function' ? options.orgId() : options.orgId) || text(root.__APP?.orgId || root.Portal?.state?.orgId);
    if (!orgId) throw new Error('An organization is required.');
    if (current) { current.focus(); return current; }
    // Which lists to show side by side. `launch` (GP-298) can name the lists, tab and categories too.
    const launch = options.launch && typeof options.launch === 'object' ? options.launch : {};
    const asked = [...(Array.isArray(options.lists) ? options.lists : [options.lists || (Array.isArray(launch.lists) ? '' : 'materials')]), ...(Array.isArray(launch.lists) ? launch.lists : []), ...(LISTS.includes(launch.tab) ? [launch.tab] : [])].filter((name) => LISTS.includes(name));
    const shown = new Set(asked.length ? asked : ['materials']);
    const focus = LISTS.includes(options.focus) ? options.focus : [...shown][0];
    shown.add(focus);
    injectStyles();
    const phone = isPhone();
    // The Workflow tab, unless a launch named only lists.
    const workflowOffered = !Array.isArray(launch.lists) || launch.lists.includes('workflow') || !launch.lists.some((name) => LISTS.includes(name));
    const startTab = (launch.tab === 'workflow' || options.tab === 'workflow') && workflowOffered ? 'workflow' : 'lists';
    // `waiting`: lines changed by the agent that have not been typed out yet, with what they show now; `changing`: the
    // line being typed. `views`: the widgets drawn now (the lists, the workflow, groups in the chat), all from `data`.
    const state = { orgId, data:null, error:null, revision:-1, entries:[], collapsed:readCollapsed(), openKey:'', poll:null, queue:Promise.resolve(), saving:false, closed:false, waiting:new Map(), changing:'', reading:null, played:0, shown, views:new Set(), flow:null, started:false };
    let loaded = null;
    const ready = new Promise((resolve) => { loaded = resolve; });
    // The widget the player shows (its header's chips are the editor's tabs): the workflow, or the lists.
    const tabNow = () => (text(state.flow?.current) === 'workflow' ? 'workflow' : 'lists');
    // Where the editor is, kept in the page's address (GP-305): a refresh opens it again on the same lists and tab, in the
    // same conversation (fromRoute below).
    const keepPlace = (open = true) => {
      try { root.Portal?.navigation?.write?.(open ? { opsConfig:focus, opsLists:LISTS.filter((name) => state.shown.has(name)).join(','), opsTab:tabNow() === 'workflow' ? 'workflow' : '' } : { opsConfig:'', opsLists:'', opsTab:'' }, { history:'replace', source:'ops-configuration' }); } catch (_) {}
    };
    const workflowModule = () => loadScript(WORKFLOW_SRC, () => !!root.FirstMateCalculationsWorkflow).then(() => root.FirstMateCalculationsWorkflow, () => null);
    void workflowModule().then(() => { if (!state.closed) draw(); });
    const viewsOf = (kind) => [...state.views].filter((view) => view.kind === kind);

    // ---- The widget shown and the categories brought up (the agent's material_calculations_view renders, a launch).
    const setTab = (tab) => {
      if (LISTS.includes(tab)) {
        const added = !state.shown.has(tab); state.shown.add(tab);
        if (!phone && tabNow() !== 'lists') state.flow?.show('lists');
        if (added) draw();
        return;
      }
      if (tab !== 'workflow' || !workflowOffered || tabNow() === 'workflow') return;
      state.flow?.show('workflow');
      keepPlace();
    };
    // The step widgets that show lines from a list's categories (GP-374), from the flow's data.
    const groupRefs = () => (state.flow?.flow?.agent?.widgets || []).filter((ref) => text(ref?.widget) === 'ops_group');
    const selects = (ref, entry) => {
      const config = ref?.config && typeof ref.config === 'object' ? ref.config : {};
      if (entry.list !== (LISTS.includes(config.list) ? config.list : 'materials')) return false;
      const keys = list(config.keys), groups = list(config.groups).map((name) => name.toLowerCase());
      if (list(config.exclude).includes(entry.key)) return false;
      return (!keys.length && !groups.length) || keys.includes(entry.key) || groups.includes(text(entry.group).toLowerCase());
    };
    // Categories brought up by name: the group widget that shows them, drawn in the chat (GP-379); else, on a desktop, the
    // lists, each category opened, the first scrolled into view, each marked a moment.
    const bringUp = (names) => {
      const wanted = (names || []).map((name) => text(name).toLowerCase()).filter(Boolean);
      if (!wanted.length || !state.data) return;
      const found = LISTS.flatMap(groupsOf).filter((group) => wanted.includes(text(group.name).toLowerCase()));
      if (!found.length) return;
      const ref = groupRefs().find((candidate) => found.some((group) => group.entries.some((entry) => selects(candidate, entry))));
      if (ref) { state.flow?.show(ref.id); return; }
      if (phone) return;
      found.forEach((group) => { state.shown.add(group.id.split(':')[0]); state.collapsed.delete(group.id); });
      writeCollapsed(state.collapsed);
      if (tabNow() !== 'lists') state.flow?.show('lists');
      draw();
      const view = viewsOf('lists')[0];
      if (!view) return;
      const sections = found.map((group) => view.body.querySelector(`[data-mce-cat="${CSS.escape(group.id)}"]`)).filter(Boolean);
      sections.forEach((section) => section.classList.add('is-brought-up'));
      if (sections[0]) void bringIntoView(sections[0]);
      setTimeout(() => sections.forEach((section) => section.classList.remove('is-brought-up')), 2400);
    };

    // Every line of every list as one shape: id `m:<rule key>`, `l:<work item>`, `e:dumpster`.
    const entriesOf = (data) => {
      const described = new Map((data.described || []).map((entry) => [entry.key, entry]));
      const work = data.described_work || { labor:{ enabled:true, items:[] }, equipment:null };
      return [
        // Roofs only for now (GP-305): gutter lines, bought only for a report that measured gutters, are not shown here.
        ...(data.settings?.materials?.rules || []).filter((rule) => rule.only_with !== 'gutters').map((rule) => { const plain = described.get(rule.key) || {}; return { id:`m:${rule.key}`, list:'materials', key:rule.key, group:rule.group || 'Materials', label:rule.label, product:plain.product && plain.product !== rule.label ? plain.product : '', summary:plain.summary || '', formula:plain.formula || [], enabled:rule.enabled !== false, sign:JSON.stringify(rule) }; }),
        // Labor: the standard sizing every organization starts with, or the organization's own formula.
        ...(work.labor.items || []).map((item) => ({ id:`l:${item.item}`, list:'labor', key:item.item, group:item.in_schema === false ? t('calc_editor_group_other_work', 'Other work') : t('calc_editor_group_roofing_work', 'Roofing work'), label:item.label, product:item.standard === false ? t('calc_editor_own_formula', 'your formula · {unit}', { unit:item.unit || '' }) : item.unit || '', summary:item.summary, formula:item.formula || [], detail:item.description, enabled:item.enabled, sign:`${item.enabled}|${item.summary}|${JSON.stringify(item.formula || [])}` })),
        ...(work.equipment ? [{ id:'e:dumpster', list:'equipment', key:'dumpster', group:t('calc_editor_group_disposal', 'Disposal'), label:work.equipment.label, product:'', summary:work.equipment.summary, formula:work.equipment.formula || [], enabled:work.equipment.enabled, sign:`${work.equipment.enabled}|${work.equipment.label}|${work.equipment.summary}` }] : []),
        ...((work.equipment?.items) || []).map((item) => ({ id:`e:${item.key}`, list:'equipment', key:item.key, group:t('calc_editor_group_equipment', 'On site'), label:item.label, product:item.unit || '', summary:item.summary, formula:item.formula || [], enabled:item.enabled, sign:`${item.enabled}|${item.label}|${item.summary}|${JSON.stringify(item.formula || [])}` }))
      ];
    };
    const entryOf = (id) => state.entries.find((entry) => entry.id === id) || null;
    const listOn = (name) => { const s = state.data?.settings; return !s ? true : name === 'materials' ? s.materials.enabled !== false : name === 'labor' ? s.labor.enabled !== false : s.equipment?.enabled !== false; };
    const groupsOf = (name) => {
      const out = [];
      for (const entry of state.entries.filter((row) => row.list === name)) {
        let group = out.find((row) => row.name === entry.group);
        if (!group) out.push(group = { id:`${name}:${entry.group}`, name:entry.group, entries:[] });
        group.entries.push(entry);
      }
      return out;
    };
    const visibleGroups = () => LISTS.filter((name) => state.shown.has(name)).flatMap(groupsOf);
    const lineHtml = (entry) => {
      const opened = state.openKey === entry.id;
      return `<article class="mce-line${entry.enabled ? '' : ' is-off'}${opened ? ' is-open' : ''}" data-mce-line="${esc(entry.id)}" tabindex="0" aria-expanded="${opened}">
        <div class="mce-line-top"><span class="mce-name" data-mce-part="label">${esc(entry.label)}</span><span class="mce-product" data-mce-part="product">${esc(entry.product)}</span>
          <button type="button" class="mce-switch" role="switch" aria-checked="${entry.enabled}" aria-label="${esc(t('calc_editor_include', 'Include {label}', { label:entry.label }))}" data-mce-switch></button></div>
        <p class="mce-plain" data-mce-part="summary">${esc(entry.summary)}</p>
        ${opened ? detailHtml(entry) : ''}
      </article>`;
    };
    const detailHtml = (entry) => `<div class="mce-detail">
        ${entry.formula?.length ? `<div class="mce-math" aria-label="${esc(t('calc_editor_formula', 'Formula'))}">${entry.formula.map((row) => `<div class="mce-math-row">${row.when ? `<span class="mce-math-when">${esc(row.when)}:</span>` : ''}<span class="mce-math-expr">${esc(row.expression)}</span></div>`).join('')}</div>` : ''}
        ${entry.detail ? `<p class="mce-note">${esc(entry.detail)}</p>` : ''}
        <div class="mce-actions"><button type="button" class="mce-ask" data-mce-ask><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(t('calc_editor_ask', 'Change this with the agent'))}</button></div>
      </div>`;
    const catHtml = (group) => {
      const collapsed = state.collapsed.has(group.id);
      return `<section class="mce-cat" data-mce-cat="${esc(group.id)}"><button type="button" class="mce-cat-head" aria-expanded="${!collapsed}" data-mce-cat-toggle><i class="fas fa-chevron-down" aria-hidden="true"></i><span>${esc(group.name)}</span><small>${group.entries.filter((entry) => entry.enabled).length}/${group.entries.length}</small></button>${root.FirstMateCalculationsWorkflow?.categoryTagHtml(state.data.settings, group.name, { t, esc }) || ''}<div class="mce-lines"><div class="mce-lines-in">${group.entries.map(lineHtml).join('')}</div></div></section>`;
    };
    const listHtml = (name) => {
      const groups = groupsOf(name);
      const empty = { materials:t('calc_editor_empty', 'No material lines yet. Tell the agent what you buy for a roof.'), labor:t('calc_editor_empty_labor', 'No labor items.'), equipment:t('calc_editor_empty_equipment', 'No equipment.') }[name];
      return `<section class="mce-list${listOn(name) ? '' : ' is-off'}" data-mce-list="${name}">
        <header class="mce-list-head"><h3>${esc(LIST_NAMES[name]())}</h3>${listOn(name) ? '' : `<small>${esc(t('calc_editor_list_off', 'Off: not on new work orders'))}</small>`}<button type="button" class="mce-switch" role="switch" aria-checked="${listOn(name)}" aria-label="${esc(t('calc_editor_list_on', '{list} on new work orders', { list:LIST_NAMES[name]() }))}" data-mce-list-switch="${name}"></button></header>
        ${groups.length ? `<div class="mce-cols">${groups.map(catHtml).join('')}</div>` : `<div class="mce-state">${esc(empty)}</div>`}
      </section>`;
    };
    const stateHtml = () => `<div class="mce-state">${esc(state.error ? (state.error.status === 403 ? t('calc_editor_forbidden', 'Changing material calculations needs permission to manage company settings.') : (state.error.message || t('calc_editor_load_failed', 'Could not load your calculations.'))) : t('calc_editor_loading', 'Loading your calculations…'))}</div>`;
    // A line the agent changed keeps showing what is on screen until it has been typed out: what it said before, or the
    // text half typed, whatever redraws meanwhile (GP-306).
    const holdWaiting = (element) => {
      for (const [id, shownNow] of state.waiting) {
        for (const line of element.querySelectorAll(`[data-mce-line="${CSS.escape(id)}"]`)) for (const part of PARTS) line.querySelector(`[data-mce-part="${part}"]`).textContent = shownNow?.[part] ?? '';
      }
      if (state.changing) element.querySelectorAll(`[data-mce-line="${CSS.escape(state.changing)}"]`).forEach((line) => line.classList.add('is-changing'));
    };
    const drawLists = (view) => {
      const scroll = view.scroller.scrollTop, lists = LISTS.filter((name) => state.shown.has(name)), body = view.body;
      view.element.querySelectorAll('[data-mce-list-toggle]').forEach((button) => button.setAttribute('aria-pressed', String(state.shown.has(button.dataset.mceListToggle))));
      if (!state.data) { body.innerHTML = stateHtml(); return; }
      // What was on screen, so a category that opens or closes slides and a list that comes in rises (GP-304).
      const wasOpen = new Map([...body.querySelectorAll('[data-mce-cat]')].map((section) => [section.dataset.mceCat, section.querySelector('[data-mce-cat-toggle]')?.getAttribute('aria-expanded')]));
      const hadLists = new Set([...body.querySelectorAll('[data-mce-list]')].map((section) => section.dataset.mceList));
      body.innerHTML = `<div class="mce-lists" data-count="${lists.length}">${lists.map(listHtml).join('')}</div>`;
      if (!reduced()) {
        const moved = [];
        for (const section of body.querySelectorAll('[data-mce-cat]')) {
          const head = section.querySelector('[data-mce-cat-toggle]'), before = wasOpen.get(section.dataset.mceCat);
          if (head && before && before !== head.getAttribute('aria-expanded')) { moved.push([head, head.getAttribute('aria-expanded')]); head.setAttribute('aria-expanded', before); }
        }
        if (moved.length) { void body.offsetHeight; moved.forEach(([head, now]) => head.setAttribute('aria-expanded', now)); }
        if (hadLists.size) body.querySelectorAll('[data-mce-list]').forEach((section) => { if (!hadLists.has(section.dataset.mceList)) section.classList.add('is-entering'); });
      }
      view.scroller.scrollTop = scroll;
      holdWaiting(body);
      const all = view.element.querySelector('[data-mce-all]');
      if (all) all.textContent = visibleGroups().every((group) => state.collapsed.has(group.id)) ? t('calc_editor_expand_all', 'Expand all') : t('calc_editor_collapse_all', 'Collapse all');
    };
    // A group in the chat (GP-374): its lines with how many are on; the categories it names side by side when it names
    // two or more (GP-379: shingles and dry-in), a line chosen by key in the first, an empty category left out.
    const drawGroup = (view) => {
      if (!state.data) { view.element.innerHTML = stateHtml(); return; }
      const entries = state.entries.filter((entry) => selects(view.ref, entry));
      const label = text(view.ref?.label) || t('calc_editor_list_materials', 'Materials');
      const named = list(view.ref?.config?.groups);
      const columns = named.length > 1 ? named.map((name, index) => ({ name, entries:entries.filter((entry) => text(entry.group).toLowerCase() === name.toLowerCase() || (!index && !named.some((other) => other.toLowerCase() === text(entry.group).toLowerCase()))) })).filter((column) => column.entries.length) : [];
      const body = !entries.length ? `<div class="mce-state">${esc(t('calc_editor_group_empty', 'No lines here yet. Tell the agent what you use.'))}</div>`
        : columns.length > 1 ? `<div class="mce-group-cols">${columns.map((column) => `<div class="mce-group-col"><h4>${esc(column.name)}</h4>${column.entries.map(lineHtml).join('')}</div>`).join('')}</div>`
        : entries.map(lineHtml).join('');
      view.element.innerHTML = `<section class="mce-group" data-mce-group="${esc(view.ref?.id)}"><header class="mce-group-head"><i class="fas ${/^fa-[a-z0-9-]+$/.test(text(view.ref?.icon)) ? esc(view.ref.icon) : 'fa-layer-group'}" aria-hidden="true"></i><span>${esc(label)}</span><small>${entries.filter((entry) => entry.enabled).length}/${entries.length}</small></header>${body}</section>`;
      holdWaiting(view.element);
    };
    const drawWorkflow = (view) => {
      const scroll = view.scroller.scrollTop, module = root.FirstMateCalculationsWorkflow;
      if (state.data && module) module.render(view.element, { settings:state.data.settings, save, t, esc }); else view.element.innerHTML = stateHtml();
      view.scroller.scrollTop = scroll;
    };
    const draw = () => {
      if (state.closed) return;
      if (state.started) keepPlace();
      for (const view of state.views) {
        try { (view.kind === 'lists' ? drawLists : view.kind === 'group' ? drawGroup : drawWorkflow)(view); }
        catch (error) { console.warn('[calculations-editor] could not draw', view.kind, error); }
      }
    };
    const accept = (data) => {
      state.data = data;
      state.revision = Number(data.revision || 0);
      state.entries = entriesOf(data);
    };
    const load = async () => {
      const data = await request(`/organizations/${encodeURIComponent(orgId)}/measurement-defaults`);
      if (state.closed) return null;
      return data;
    };

    // ---- The agent's edits, as they land (GP-306): each changed line is scrolled into view, then marked, then what it
    // said is erased back to where the new text differs and the new text typed, and only then does the reply show.
    const selector = (id) => `[data-mce-line="${CSS.escape(id)}"]`;
    const linesOf = (id) => [...state.views].flatMap((view) => [...view.element.querySelectorAll(selector(id))]);
    const onScreen = (element) => !!element?.isConnected && element.getClientRects().length > 0;
    // The lists are what shows: a desktop's lists widget, a phone's pane while it is open over the chat.
    const listsShown = () => tabNow() === 'lists' && (!phone || state.flow?.element?.dataset.view === 'pane') && onScreen(viewsOf('lists')[0]?.element);
    // Where a change is typed out: the newest group in the chat that shows the line (a phone), else the lists.
    const target = (id) => {
      const inChat = viewsOf('group').map((view) => view.element.querySelector(selector(id))).filter(onScreen).at(-1);
      if (inChat) return inChat;
      const inList = viewsOf('lists')[0]?.body.querySelector(selector(id));
      return listsShown() && onScreen(inList) ? inList : null;
    };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, reduced() ? 0 : ms));
    const bringIntoView = (element) => new Promise((resolve) => {
      const view = viewsOf('lists').find((candidate) => candidate.body.contains(element));
      if (!view) {
        // In the chat (a phone): the conversation scrolls it into view if it is not.
        const box = (element.closest('[data-fma="msgs"]') || document.documentElement).getBoundingClientRect(), at = element.getBoundingClientRect();
        if (at.top >= box.top && at.bottom <= box.bottom) return resolve();
        element.scrollIntoView?.({ block:'nearest', behavior:reduced() ? 'auto' : 'smooth' });
        setTimeout(resolve, reduced() ? 0 : 450);
        return;
      }
      const scroller = view.scroller, box = scroller.getBoundingClientRect(), at = element.getBoundingClientRect();
      // Comfortably visible: away from both edges, and brought to about a quarter of the way down, not pinned to the top.
      if (at.top >= box.top + box.height * 0.12 && at.bottom <= box.bottom - box.height * 0.12) return resolve();
      const goal = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + (at.top - box.top) - box.height * 0.28));
      if (reduced() || Math.abs(scroller.scrollTop - goal) < 2) { scroller.scrollTop = goal; return resolve(); }
      // Done when the scroll has come to rest, not after a guess: a long smooth scroll takes most of a second.
      let timer = 0;
      const done = () => { clearTimeout(timer); scroller.removeEventListener('scrollend', done); resolve(); };
      scroller.addEventListener('scrollend', done);
      timer = setTimeout(done, 1500);
      scroller.scrollTo({ top:goal, behavior:'smooth' });
    });
    // One part of a line from what it shows to `to`: erased back to the start of the first word that differs, then typed,
    // timed so a person can follow it (a short label in a third of a second, a long summary in about a second and a half).
    const typePart = (id, part, to) => new Promise((resolve) => {
      const shownNow = state.waiting.get(id), from = String(shownNow?.[part] ?? ''), goal = String(to ?? '');
      if (!shownNow || from === goal) return resolve();
      let keep = 0;
      while (keep < from.length && keep < goal.length && from[keep] === goal[keep]) keep++;
      keep = from.slice(0, keep).search(/\S*$/);
      const nodes = () => linesOf(id).map((line) => line.querySelector(`[data-mce-part="${part}"]`)).filter(Boolean);
      const write = (value) => { shownNow[part] = value; for (const element of nodes()) { element.textContent = value; element.classList.add('mce-typing'); } };
      const finish = () => { write(goal); nodes().forEach((element) => element.classList.remove('mce-typing')); resolve(); };
      if (reduced() || document.hidden) return finish();
      const erase = Math.min(600, Math.max(180, (from.length - keep) * 9)), type = Math.min(1600, Math.max(320, (goal.length - keep) * 24));
      const started = performance.now();
      const frame = (now) => {
        if (state.closed) return resolve();
        if (document.hidden) return finish();
        const elapsed = now - started;
        if (elapsed < erase) write(from.slice(0, from.length - Math.round((from.length - keep) * (elapsed / erase))));
        else if (elapsed < erase + type) write(goal.slice(0, keep + Math.round((goal.length - keep) * ((elapsed - erase) / type))));
        else return finish();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const marked = (id, on, ...names) => linesOf(id).forEach((line) => line.classList[on ? 'add' : 'remove'](...names));
    const animate = async (id) => {
      if (!state.waiting.has(id)) return;
      let entry = entryOf(id);
      if (!entry) { state.waiting.delete(id); return; }
      const inChat = viewsOf('group').some((view) => onScreen(view.element.querySelector(selector(id))));
      if (!inChat) {
        // In the lists: only while they are what shows (a desktop's lists, a phone's open pane).
        if (!listsShown()) { state.waiting.delete(id); draw(); return; }
        // A change to a list or a category not on screen opens it, and waits for it to slide open before measuring.
        const group = `${entry.list}:${entry.group}`;
        if (!state.shown.has(entry.list) || state.collapsed.has(group)) { state.shown.add(entry.list); state.collapsed.delete(group); writeCollapsed(state.collapsed); draw(); await sleep(360); }
      }
      const element = target(id);
      if (!element) { state.waiting.delete(id); draw(); return; }
      await bringIntoView(element);
      if (state.closed) return;
      // Marked first, so the eye lands on it before the text changes; a new line starts empty.
      if (state.waiting.get(id) === null) state.waiting.set(id, { label:'', product:'', summary:'' });
      state.changing = id;
      marked(id, true, 'is-changing');
      await sleep(280);
      // Typed to the latest: the agent may save the same line again while it is being typed.
      state.played++;
      while (!state.closed && state.waiting.has(id) && (entry = entryOf(id)) && PARTS.some((part) => String(state.waiting.get(id)?.[part] ?? '') !== String(entry[part] ?? ''))) {
        for (const part of PARTS) await typePart(id, part, entry[part]);
      }
      state.waiting.delete(id);
      await sleep(700);
      if (state.changing === id) state.changing = '';
      marked(id, false, 'is-changing', 'is-new');
      await sleep(240);
    };
    // Every line whose data or English changed between two reads, in the lists' order, then those that went away.
    const apply = (data) => {
      if (!state.data) { accept(data); draw(); return; }
      const old = new Map(state.entries.map((entry) => [entry.id, entry]));
      // The agent changed the questions: show them as it works (GP-298), beside the conversation.
      const questionsBefore = JSON.stringify(state.data?.settings?.workflow || null);
      accept(data);
      const changed = state.entries.filter((entry) => { const was = old.get(entry.id); return !was || was.sign !== entry.sign || PARTS.some((part) => was[part] !== entry[part]); });
      const gone = [...old.keys()].filter((id) => !entryOf(id));
      // What each changed line shows is kept from now, before anything redraws, until it has been typed out (GP-306).
      for (const entry of changed) if (!state.waiting.has(entry.id)) { const was = old.get(entry.id); state.waiting.set(entry.id, was ? { label:was.label, product:was.product, summary:was.summary } : null); }
      gone.forEach((id) => { state.waiting.delete(id); marked(id, true, 'is-leaving'); });
      if (JSON.stringify(state.data.settings.workflow || null) !== questionsBefore && !phone && tabNow() !== 'workflow') setTab('workflow');
      state.queue = state.queue.then(() => sleep(gone.length ? 300 : 0)).then(async () => {
        if (state.closed) return;
        draw();
        for (const entry of changed) await animate(entry.id);
      }).catch((error) => { console.warn('[calculations-editor] change animation failed', error); state.waiting.clear(); state.changing = ''; if (!state.closed) draw(); });
    };
    // One read at a time; a change it finds is queued to play.
    const refresh = () => state.reading ||= (async () => {
      try {
        const data = await load();
        if (data && Number(data.revision || 0) !== state.revision) apply(data);
      } catch (error) { console.warn('[calculations-editor] reload failed', error); }
    })().finally(() => { state.reading = null; });
    const startPolling = () => { if (state.poll) return; state.poll = setInterval(() => { if (!state.saving) void refresh(); }, POLL_MS); };
    const stopPolling = () => { clearInterval(state.poll); state.poll = null; };
    // Once the agent's turn has ended: one more read (after any read already under way), then every change played.
    const settle = async () => {
      stopPolling();
      await state.reading;
      await refresh();
      await state.queue;
    };

    // ---- Manual changes: lines and whole lists on or off. The rest goes through the agent ("Change this with the agent").
    const save = async (change) => {
      const settings = JSON.parse(JSON.stringify(state.data.settings));
      change(settings);
      state.saving = true;
      try { accept(await request(`/organizations/${encodeURIComponent(orgId)}/measurement-defaults`, { method:'PUT', body:{ settings, expected_revision:state.revision } })); }
      catch (error) {
        (root.Portal?.ui?.showToast || ((message) => console.warn(message)))(error?.status === 409 ? t('calc_editor_conflict', 'These changed meanwhile; showing the latest.') : (error?.message || t('calc_editor_save_failed', 'Could not save.')), 'error');
        const data = await load().catch(() => null); if (data) accept(data);
      } finally { state.saving = false; draw(); }
    };
    const toggleEntry = (entry) => save((settings) => {
      if (entry.list === 'materials') { const rule = settings.materials.rules.find((row) => row.key === entry.key); if (rule) rule.enabled = rule.enabled === false; }
      else if (entry.list === 'labor') { const item = settings.labor.items.find((row) => row.item === entry.key); if (item) item.enabled = item.enabled === false; else settings.labor.items.push({ item:entry.key, enabled:true }); }
      else if (entry.key === 'dumpster') settings.equipment.enabled = settings.equipment.enabled === false;
      else { const item = (settings.equipment.items || []).find((row) => row.key === entry.key); if (item) item.enabled = item.enabled === false; }
    });
    const toggleList = (name) => save((settings) => { const part = name === 'materials' ? settings.materials : name === 'labor' ? settings.labor : settings.equipment; part.enabled = part.enabled === false; });
    // "Change this with the agent": the message box starts with the line's name (on a phone, back from the pane to the chat).
    const askAbout = (entry) => {
      if (phone && state.flow?.element?.dataset.view === 'pane') state.flow.back?.();
      state.flow?.assistant?.setDraft?.(t('calc_editor_ask_draft', '{label}: ', { label:entry.label }));
    };

    // ---- People's clicks in the lists and the groups.
    const onClick = (view) => (event) => {
      if (event.target.closest('[data-mcw]')) return;
      const listToggle = event.target.closest('[data-mce-list-toggle]');
      if (listToggle) {
        const name = listToggle.dataset.mceListToggle;
        if (state.shown.has(name) && state.shown.size > 1) {
          state.shown.delete(name);
          const leaving = view.body?.querySelector(`[data-mce-list="${name}"]`);
          if (leaving && !reduced()) { leaving.classList.add('is-leaving'); listToggle.setAttribute('aria-pressed', 'false'); setTimeout(() => { if (!state.closed) draw(); }, 220); return; }
        } else state.shown.add(name);
        draw(); return;
      }
      const listSwitch = event.target.closest('[data-mce-list-switch]');
      if (listSwitch) { void toggleList(listSwitch.dataset.mceListSwitch); return; }
      if (event.target.closest('[data-mce-all]')) {
        const ids = visibleGroups().map((group) => group.id), collapse = !ids.every((id) => state.collapsed.has(id));
        state.collapsed = new Set(collapse ? ids : []); writeCollapsed(state.collapsed); draw(); return;
      }
      const toggle = event.target.closest('[data-mce-cat-toggle]');
      if (toggle) {
        const id = toggle.closest('[data-mce-cat]').dataset.mceCat;
        if (state.collapsed.has(id)) state.collapsed.delete(id); else state.collapsed.add(id);
        writeCollapsed(state.collapsed); draw(); return;
      }
      const line = event.target.closest('[data-mce-line]');
      if (!line) return;
      const entry = entryOf(line.dataset.mceLine);
      if (!entry) return;
      if (event.target.closest('[data-mce-switch]')) { void toggleEntry(entry); return; }
      if (event.target.closest('[data-mce-ask]')) { askAbout(entry); return; }
      if (event.target.closest('.mce-detail')) return;
      state.openKey = state.openKey === entry.id ? '' : entry.id; draw();
    };
    const onKey = (event) => { if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-mce-line]')) { event.preventDefault(); event.target.click(); } };
    const addView = (view) => {
      view.element.addEventListener('click', onClick(view));
      view.element.addEventListener('keydown', onKey);
      state.views.add(view);
      draw();
      return { refresh(){ draw(); }, destroy(){ state.views.delete(view); } };
    };

    // ---- The flow's host widgets (flows.md "Agentic flows"): the lists, the workflow, and the groups.
    const widgets = {
      // The lists side by side, the list chips and Collapse all over them; on a phone the one pane.
      lists:{ phone:'pane', files:FILES.slice(0, 1), mount(el, ctx){
        el.dataset.mceArtifact = '';
        el.innerHTML = `<div class="mce-view" data-mce-view="lists"><div class="mce-bar"><div class="mce-chips" role="group" aria-label="${esc(t('calc_editor_lists', 'Lists shown'))}">${LISTS.map((name) => `<button type="button" class="mce-chip" data-mce-list-toggle="${name}" aria-pressed="${state.shown.has(name)}">${esc(LIST_NAMES[name]())}</button>`).join('')}</div><button type="button" class="mce-tool" data-mce-all>${esc(t('calc_editor_collapse_all', 'Collapse all'))}</button></div><div data-mce-body></div></div>`;
        const view = { kind:'lists', element:el.firstElementChild, body:el.querySelector('[data-mce-body]'), scroller:el };
        // A desktop has the Workflow tab beside Lists from the start, as the editor always had (GP-298).
        // Right after it is shown (a microtask), so a bring-up that follows keeps its scroll.
        if (!ctx.phone && workflowOffered && !viewsOf('workflow').length) queueMicrotask(() => { if (state.closed) return; ctx.open('workflow'); if (startTab !== 'workflow') ctx.open('lists'); keepPlace(); });
        return addView(view);
      } },
      workflow:{ phone:'pane', files:FILES.slice(1, 2), mount(el){
        el.innerHTML = '<div class="mce-view" data-mce-view="workflow"></div>';
        return addView({ kind:'workflow', element:el.firstElementChild, scroller:el });
      } },
      // A step's group (GP-374): just its lines, in the chat (a desktop too since GP-379, the player's `inChat`); drawn
      // anywhere else, it brings its categories up in the lists.
      ops_group:{ files:FILES.slice(0, 1), mount(el, ctx){
        const ref = ctx.widget;
        if (!ctx.inline) {
          setTimeout(() => {
            if (state.closed) return;
            ctx.done();
            ctx.open('lists');
            void ready.then(() => { if (state.closed) return; const names = [...new Set(state.entries.filter((entry) => selects(ref, entry)).map((entry) => entry.group))]; const name = LISTS.includes(ref?.config?.list) ? ref.config.list : 'materials'; setTab(name); bringUp(names); });
          }, 0);
          return null;
        }
        // The whole lists come up only when asked for (GP-379): no pane behind the header's toggle from the start.
        el.innerHTML = '<div class="mce-view" data-mce-view="group"></div>';
        return addView({ kind:'group', element:el.firstElementChild, ref, done:() => ctx.done() });
      } }
    };

    // ---- The player: the flow's conversation with the editor's widgets.
    const finish = () => {
      if (state.closed) return;
      state.closed = true; stopPolling();
      state.views.clear();
      current = null;
      keepPlace(false);
      try { options.onClose?.(); } catch (_) {}
    };
    loadScript(PLAYER_SRC, () => !!root.FirstMateAgenticFlow?.open).then(() => {
      if (state.closed) return;
      state.flow = root.FirstMateAgenticFlow.open(null, {
        orgId, flowId:FLOW_ID,
        // The groups in the conversation on a desktop too, a piece at a time (GP-379); the lists open beside it when asked.
        inChat:true,
        // One name whichever list it starts on: it works out anything the work order needs (GP-304).
        title:t('calc_editor_title_ops', 'Ops configuration'),
        widgets, files:FILES,
        // The conversation a third of the width, as the editor always had (GP-305); dragging the divider still wins.
        style:{ chat_width:32 },
        // The lists on screen and the line opened, as navigation metadata.
        getContext:() => ({ lists:LISTS.filter((name) => state.shown.has(name)).map((name) => LIST_PREFIX[name]).join(','), ...(state.openKey ? { line:state.openKey.slice(0, 80) } : {}) }),
        // The agent's material_calculations_view renders: the tab it is working on and the categories it means.
        onReply:(message) => {
          const renders = Array.isArray(message?.data?.renders) ? message.data.renders : [];
          // A reply that shows a group folds the earlier ones away (GP-379): their cards stay, and a tap opens one again.
          const shown = new Set(renders.filter((render) => render?.type === 'agentic_widget' && render.open && !render.close && groupRefs().some((ref) => ref.id === text(render.widget))).map((render) => text(render.widget)));
          if (shown.size) for (const view of viewsOf('group')) if (!shown.has(text(view.ref?.id))) { try { view.done?.(); } catch (_) {} }
          // "Back to my lists" (GP-379): the editor closes once the reply has been read, back to where it was opened.
          if (renders.some((render) => render?.type === 'ops_configuration_close')) setTimeout(() => { if (!state.closed) current?.close(); }, reduced() ? 600 : 2200);
          for (const render of renders) {
            if (render?.type !== 'material_calculations_view') continue;
            // Categories it names are brought up unless the turn's changed lines already were (GP-306).
            state.queue = state.queue.then(() => { if (state.closed) return; if (render.groups?.length) { if (!state.played) bringUp(render.groups); } else if (render.tab) setTab(render.tab); });
          }
        },
        // The reply ("Done…") shows once every change of the turn has been typed out, never more than 30 seconds on (GP-306).
        holdReply:() => Promise.race([settle(), new Promise((resolve) => setTimeout(resolve, 30000))]),
        // While the agent works, each of its saves is read as it lands; once it is done, once more.
        onTurn:(phase) => { if (phase === 'sent') { state.played = 0; startPolling(); } else { stopPolling(); void refresh(); } },
        onClose:finish
      });
      state.started = true;
      keepPlace();
      // Opened on the workflow or on named lists (a launch, an address): that widget beside the conversation once the flow
      // is read; otherwise nothing is beside it until the walk or the person asks (GP-379).
      if (startTab === 'workflow' || Array.isArray(launch.lists)) {
        let tries = 0;
        const showStart = () => { if (state.closed) return; if (state.flow?.flow) state.flow.show(startTab); else if (tries++ < 50) setTimeout(showStart, 100); };
        showStart();
      }
      // A person switching between Lists and Workflow in the header: the address follows.
      state.flow.element?.addEventListener('click', (event) => { if (event.target.closest('[data-fmaf-widget]')) setTimeout(() => { if (!state.closed) keepPlace(); }, 0); });
    }).catch((error) => {
      console.warn('[calculations-editor] the agentic flow player could not load', error);
      (root.Portal?.ui?.showToast || ((message) => console.warn(message)))(t('calc_editor_load_failed', 'Could not load your calculations.'), 'error');
      finish();
    });

    load().then((data) => { if (!data) return; accept(data); loaded(); draw(); if (launch.groups?.length) bringUp(launch.groups); })
      .catch((error) => { state.error = error; draw(); });

    current = { close(){ if (state.flow) state.flow.close(); else finish(); }, focus(){ state.flow?.element?.querySelector('.fmaf-close')?.focus(); }, refresh, state };
    return current;
  }

  /**
   * Opens the editor over the whole portal: in the top window when this page is a project window frame (same origin),
   * loading this file there first; else here.
   */
  function openAnywhere(options = {}){
    let top = root;
    try { if (root.top && root.top !== root && root.top.document && root.top.PlatformAssistant) top = root.top; } catch (_) { top = root; }
    if (top === root || top.FirstMateCalculationsEditor?.version) return (top.FirstMateCalculationsEditor || api).open(options);
    const script = top.document.createElement('script');
    script.src = SCRIPT_SRC || `${location.origin}/libraries/apps/materials/calculations-editor.js?v=${VERSION}`;
    script.onload = () => top.FirstMateCalculationsEditor?.open(options);
    script.onerror = () => api.open(options);
    top.document.head.appendChild(script);
    return null;
  }

  /** Opens the editor again where the page's address says it was (keepPlace in open), unless it is open already. */
  function fromRoute(route = {}, options = {}){
    const focus = LISTS.includes(text(route.opsConfig)) ? text(route.opsConfig) : '';
    if (!focus || isOpen()) return null;
    const lists = text(route.opsLists).split(',').filter((name) => LISTS.includes(name));
    try { return openAnywhere({ ...options, focus, lists:lists.length ? lists : [focus], tab:route.opsTab === 'workflow' ? 'workflow' : 'lists' }); } catch (error) { console.warn('[calculations-editor] could not reopen', error); return null; }
  }

  // Open, or still being put on the page (its address is written while it opens).
  function isOpen(){ return !!current; }

  const api = { version:VERSION, open, openAnywhere, fromRoute, isOpen, close(){ current?.close(); } };
  root.FirstMateCalculationsEditor = api;
})(window);

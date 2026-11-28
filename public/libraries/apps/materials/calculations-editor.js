/* Material calculations editor (GP-296): the organization's default material calculations, full screen, with the
 * shared assistant beside them.
 *
 * The calculations are the organization's measurement defaults (public/v1/materials/measurement-defaults.ts): the
 * materials every roof report's materials page and every new default work order buy from the measurements. On the left
 * they are an artifact: lines in collapsible categories (Shingles, Dry-in, ...) in one to three columns by width, each
 * in plain English; clicking a line shows its exact formula under the English as a small math snippet. On the right,
 * with no border between them, is the global assistant in the person's private `material-calculations` conversation
 * (materials/calculations-assistant.ts), which edits the lines with its material_calculations_* tools. Each tool edit is
 * one save; while a turn runs this reads the calculations again, and every line that changed is scrolled into a
 * comfortable view and typed out. The server writes the plain English; this file only shows it.
 *
 * Layout (GP-304, GP-305): titled "Ops configuration" whichever list it starts on. The conversation (left) and the lists
 * (right, full height) are two halves told apart by room, not lines; the assistant shows only this conversation (no
 * conversations list) with its composer under it. Categories slide open and closed; the opening plays in (typing, then
 * each line pops in with a soft sound) and ends on a question whose suggested replies sit just above the composer.
 *
 *   FirstMateCalculationsEditor.open({ orgId, lists, focus })   opens it over the whole page
 *     lists: which of 'materials', 'labor', 'equipment' are shown side by side (any combination; the header switches
 *     them); focus: the one the agent starts on, with its own conversation and opening message.
 *   FirstMateCalculationsEditor.openAnywhere(options)   the same, in the top window when this page is a project frame
 *
 * Tabs (GP-298): Lists (the side by side lists above) and Workflow, the scope-of-work questions and which categories
 * each answer uses (calculations-workflow.js). The agent switches them with its material_calculations_view renders;
 * people click them. `launch` ({ lists, tab, groups, topic, context, opening }, materials/scope-variants-assistant.ts)
 * opens the editor on a tab with categories brought up, and with a `topic`, in its own conversation from `context`.
 *   FirstMateCalculationsEditor.close()
 *
 * Openers: Settings > Reports > Default materials and labor (settings/measurement-defaults.js) and the Ops tab's
 * Materials header (materials/project.js), for people who can manage company settings.
 */
(function(root){
  'use strict';
  if (root.FirstMateCalculationsEditor?.version) return;
  const VERSION = '20261128-gp310';
  const WORKFLOW_SRC = 'calculations-workflow.js?v=20261126-gp298';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('materials', key, value, values) ?? value; };
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const COLLAPSED_KEY = 'fm.calculations-editor.collapsed';
  const POLL_MS = 700;
  const PARTS = ['label', 'product', 'summary'];
  const SCRIPT_SRC = document.currentScript?.src || '';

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

  function injectStyles(){
    if (document.getElementById('fm-calculations-editor-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-calculations-editor-style';
    style.textContent = `
      .mce-overlay{position:fixed;inset:0;z-index:2147483300;display:flex;padding:16px;box-sizing:border-box;background:rgba(15,23,42,.42);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:0;transition:opacity .22s ease}
      .mce-overlay.is-open{opacity:1}.mce-overlay.is-closing{opacity:0}
      .mce{flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;background:#fff;border-radius:16px;box-shadow:0 40px 120px rgba(15,23,42,.32);overflow:hidden;color:#1d2939;font-size:13px;transform:translateY(10px) scale(.98);transition:transform .32s cubic-bezier(.2,.8,.25,1)}
      .mce-overlay.is-open .mce{transform:none}
      .mce-head{display:flex;align-items:center;gap:12px;padding:20px 24px 8px 32px;flex:none}
      .mce-mark{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:15px;flex:none}
      .mce-titles{min-width:0;flex:1}
      .mce-titles h2{margin:0;font-size:17px;font-weight:700;color:#101828;letter-spacing:-.01em}
      .mce-tool{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border:0;border-radius:9px;background:transparent;color:#475467;font-size:12.5px;font-weight:600;cursor:pointer}
      .mce-tool:hover{background:rgba(15,23,42,.06)}
      .mce-close{width:34px;justify-content:center;padding:0;font-size:17px;color:#667085}
      .mce-tabs{display:flex;gap:4px;padding:4px 24px 0 32px;flex:none}
      .mce-tab{height:30px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:#667085;font:inherit;font-size:12.5px;font-weight:650;cursor:pointer}
      .mce-tab:hover{background:rgba(15,23,42,.05)}
      .mce-tab[aria-selected="true"]{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      /* The assistant on the left with its composer under it, the lists on the right at full height (GP-305). */
      .mce-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(360px,32%) minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto;column-gap:32px}
      .mce-agent{grid-column:1;grid-row:1}
      .mce-artifact{grid-column:2;grid-row:1 / span 2;min-height:0;overflow:auto;padding:20px 40px 48px 12px;scroll-behavior:auto}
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
      .mce-agent{min-height:0;display:flex;flex-direction:column;background:#fff;padding:6px 0 0 32px}
      .mce-agent-host{flex:1;min-height:0;display:flex;flex-direction:column}
      .mce-agent-off{padding:24px;color:#667085}
      /* The assistant's composer, under the conversation, no line above it (GP-304, GP-305). */
      .mce-compose{grid-column:1;grid-row:2;display:flex;padding:0 14px 22px 46px;min-width:0}
      .mce-compose:empty{display:none}
      .mce-compose > .fma-composer{width:100%}
      /* The last message's suggested replies (with its upload offer) sit at the bottom of the conversation, just above the
         composer; everything else stays top-aligned (GP-305). An older message's upload offer stays where it is. */
      .mce-agent .fma-msgs > .fma-upload:has(+ .fma-replies),.mce-agent .fma-msgs > .fma-replies:not(.fma-upload + .fma-replies){margin-top:auto}
      /* ... as close to it as they are to each other (GP-310). */
      .mce-agent .fma-msgs{padding-bottom:10px}
      @media(prefers-reduced-motion:reduce){.mce-lines,.mce-list.is-leaving{transition:none}.mce-list.is-entering{animation:none}}
      @media(max-width:1300px){.mce-lists[data-count="3"]{grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media(max-width:900px){.mce-lists[data-count]{grid-template-columns:minmax(0,1fr)}.mce-chips{display:none}.mce-overlay{padding:0}.mce{border-radius:0}.mce-body{grid-template-columns:minmax(0,1fr)}.mce-body{column-gap:0}.mce-agent,.mce-artifact,.mce-compose{grid-column:1}.mce-artifact{grid-row:1}.mce-artifact{padding:12px 16px 32px}.mce-agent{padding:0 8px}.mce-head{padding:14px 14px 6px 18px}.mce-tabs{padding:4px 14px 0 18px}.mce-compose{padding:8px 12px 14px}.mce-body.agent-shown .mce-artifact{display:none}.mce-body:not(.agent-shown) .mce-agent{display:none}}
      @media(min-width:901px){.mce-agent-toggle{display:none}}
    `;
    document.head.appendChild(style);
  }

  let current = null;

  function readCollapsed(){ try { return new Set(JSON.parse(root.localStorage?.getItem(COLLAPSED_KEY) || '[]')); } catch (_) { return new Set(); } }
  function writeCollapsed(set){ try { root.localStorage?.setItem(COLLAPSED_KEY, JSON.stringify([...set])); } catch (_) {} }

  const LISTS = ['materials', 'labor', 'equipment'];
  const LIST_NAMES = { materials:() => t('calc_editor_list_materials', 'Materials'), labor:() => t('calc_editor_list_labor', 'Labor'), equipment:() => t('calc_editor_list_equipment', 'Equipment') };
  const LIST_PREFIX = { materials:'m', labor:'l', equipment:'e' };

  function open(options = {}){
    const orgId = text(typeof options.orgId === 'function' ? options.orgId() : options.orgId) || text(root.__APP?.orgId || root.Portal?.state?.orgId);
    if (!orgId) throw new Error('An organization is required.');
    if (current) { current.focus(); return current; }
    // Which lists to show side by side, and which one the agent starts on (its own conversation and opening message).
    // `launch` (GP-298) can name the lists and tab too.
    const launch = options.launch && typeof options.launch === 'object' ? options.launch : {};
    const asked = [...(Array.isArray(options.lists) ? options.lists : [options.lists || (Array.isArray(launch.lists) ? '' : 'materials')]), ...(Array.isArray(launch.lists) ? launch.lists : []), ...(LISTS.includes(launch.tab) ? [launch.tab] : [])].filter((list) => LISTS.includes(list));
    const shown = new Set(asked.length ? asked : ['materials']);
    const focus = LISTS.includes(options.focus) ? options.focus : [...shown][0];
    shown.add(focus);
    injectStyles();
    const overlay = document.createElement('div');
    overlay.className = 'mce-overlay';
    // One name whichever list it starts on: it works out anything the work order needs (GP-304).
    const title = t('calc_editor_title_ops', 'Ops configuration');
    overlay.innerHTML = `
      <section class="mce" role="dialog" aria-modal="true" aria-labelledby="mceTitle">
        <header class="mce-head">
          <span class="mce-mark" aria-hidden="true"><i class="fas fa-calculator"></i></span>
          <div class="mce-titles"><h2 id="mceTitle">${esc(title)}</h2></div>
          <div class="mce-chips" role="group" aria-label="${esc(t('calc_editor_lists', 'Lists shown'))}">${LISTS.map((list) => `<button type="button" class="mce-chip" data-mce-list-toggle="${list}" aria-pressed="false">${esc(LIST_NAMES[list]())}</button>`).join('')}</div>
          <button type="button" class="mce-tool" data-mce-all>${esc(t('calc_editor_collapse_all', 'Collapse all'))}</button>
          <button type="button" class="mce-tool mce-agent-toggle" data-mce-agent-toggle><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(t('calc_editor_agent', 'Agent'))}</button>
          <button type="button" class="mce-tool mce-close" data-mce-close aria-label="${esc(t('calc_editor_close', 'Close'))}" data-fm-tooltip="${esc(t('calc_editor_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
        </header>
        <nav class="mce-tabs" role="tablist" data-mce-tabs></nav>
        <div class="mce-body">
          <aside class="mce-agent" aria-label="${esc(t('calc_editor_agent', 'Agent'))}"><div class="mce-agent-host" data-mce-agent></div></aside>
          <main class="mce-artifact" data-mce-artifact><div class="mce-state">${esc(t('calc_editor_loading', 'Loading your calculations…'))}</div></main>
          <footer class="mce-compose" data-mce-compose></footer>
        </div>
      </section>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('is-open'));
    const artifact = overlay.querySelector('[data-mce-artifact]');
    // `waiting`: lines changed by the agent that have not been typed out yet, with what they show now; `changing`: the
    // line being typed.
    const state = { orgId, data:null, revision:-1, entries:[], collapsed:readCollapsed(), openKey:'', assistant:null, poll:null, queue:Promise.resolve(), saving:false, closed:false, waiting:new Map(), changing:'', reading:null, played:0, shown };
    // ---- Tabs (GP-298): the lists, and the scope-of-work questions. `launch` says which, and which tab, to open on.
    const TABS = [['lists', t('calc_editor_tab_lists', 'Lists')], ['workflow', t('calc_editor_tab_workflow', 'Workflow')]]
      .filter(([id]) => id !== 'workflow' || !Array.isArray(launch.lists) || launch.lists.includes('workflow') || !launch.lists.some((list) => LISTS.includes(list)));
    state.tab = (launch.tab === 'workflow' || options.tab === 'workflow') && TABS.some(([id]) => id === 'workflow') ? 'workflow' : 'lists';
    // Where the editor is, kept in the page's address (GP-305): a refresh opens it again on the same lists and tab, in the
    // same conversation (fromRoute below). A launched conversation (launch.topic) is not kept: it needs its launch.
    const keepPlace = (open = true) => {
      if (launch.topic) return;
      try { root.Portal?.navigation?.write?.(open ? { opsConfig:focus, opsLists:LISTS.filter((list) => state.shown.has(list)).join(','), opsTab:state.tab === 'workflow' ? 'workflow' : '' } : { opsConfig:'', opsLists:'', opsTab:'' }, { history:'replace', source:'ops-configuration' }); } catch (_) {}
    };
    const workflowModule = () => new Promise((resolve) => {
      if (root.FirstMateCalculationsWorkflow) return resolve(root.FirstMateCalculationsWorkflow);
      const script = document.createElement('script');
      try { script.src = new URL(WORKFLOW_SRC, SCRIPT_SRC || `${location.origin}/libraries/apps/materials/calculations-editor.js`).href; } catch (_) { script.src = `/libraries/apps/materials/${WORKFLOW_SRC}`; }
      script.onload = () => resolve(root.FirstMateCalculationsWorkflow || null);
      script.onerror = () => resolve(null);
      document.head.appendChild(script);
    });
    void workflowModule().then(() => { if (!state.closed) draw(); });
    const drawTabs = () => {
      const nav = overlay.querySelector('[data-mce-tabs]');
      nav.hidden = TABS.length < 2;
      nav.innerHTML = TABS.map(([id, label]) => `<button type="button" class="mce-tab" role="tab" aria-selected="${state.tab === id}" data-mce-tab="${id}">${esc(label)}</button>`).join('');
      overlay.querySelector('[data-mce-all]').style.display = state.tab === 'lists' ? '' : 'none';
      const chips = overlay.querySelector('.mce-chips'); if (chips) chips.style.display = state.tab === 'lists' ? '' : 'none';
    };
    // The agent's or a launch's tab: a list name shows that list on the Lists tab.
    const setTab = (tab) => {
      if (LISTS.includes(tab)) { const added = !state.shown.has(tab); state.shown.add(tab); if (state.tab !== 'lists') { state.tab = 'lists'; artifact.scrollTop = 0; draw(); } else if (added) draw(); return; }
      if (!TABS.some(([id]) => id === tab) || tab === state.tab) return;
      state.tab = tab; artifact.scrollTop = 0; draw();
    };
    // Categories the agent (or a launch) brings up, by name, in any list shown or not: opened, the first scrolled into
    // view, each marked a moment.
    const bringUp = (names) => {
      const wanted = (names || []).map((name) => text(name).toLowerCase()).filter(Boolean);
      if (!wanted.length || !state.data) return;
      const found = LISTS.flatMap(groupsOf).filter((group) => wanted.includes(text(group.name).toLowerCase()));
      if (!found.length) return;
      found.forEach((group) => { state.shown.add(group.id.split(':')[0]); state.collapsed.delete(group.id); });
      writeCollapsed(state.collapsed);
      if (state.tab !== 'lists') state.tab = 'lists';
      draw();
      const sections = found.map((group) => artifact.querySelector(`[data-mce-cat="${CSS.escape(group.id)}"]`)).filter(Boolean);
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
    const listOn = (list) => { const s = state.data?.settings; return !s ? true : list === 'materials' ? s.materials.enabled !== false : list === 'labor' ? s.labor.enabled !== false : s.equipment?.enabled !== false; };
    const groupsOf = (list) => {
      const out = [];
      for (const entry of state.entries.filter((row) => row.list === list)) {
        let group = out.find((row) => row.name === entry.group);
        if (!group) out.push(group = { id:`${list}:${entry.group}`, name:entry.group, entries:[] });
        group.entries.push(entry);
      }
      return out;
    };
    const visibleGroups = () => LISTS.filter((list) => state.shown.has(list)).flatMap(groupsOf);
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
    const listHtml = (list) => {
      const groups = groupsOf(list);
      const empty = { materials:t('calc_editor_empty', 'No material lines yet. Tell the agent what you buy for a roof.'), labor:t('calc_editor_empty_labor', 'No labor items.'), equipment:t('calc_editor_empty_equipment', 'No equipment.') }[list];
      return `<section class="mce-list${listOn(list) ? '' : ' is-off'}" data-mce-list="${list}">
        <header class="mce-list-head"><h3>${esc(LIST_NAMES[list]())}</h3>${listOn(list) ? '' : `<small>${esc(t('calc_editor_list_off', 'Off: not on new work orders'))}</small>`}<button type="button" class="mce-switch" role="switch" aria-checked="${listOn(list)}" aria-label="${esc(t('calc_editor_list_on', '{list} on new work orders', { list:LIST_NAMES[list]() }))}" data-mce-list-switch="${list}"></button></header>
        ${groups.length ? `<div class="mce-cols">${groups.map(catHtml).join('')}</div>` : `<div class="mce-state">${esc(empty)}</div>`}
      </section>`;
    };
    const draw = () => {
      keepPlace();
      if (!state.data) return;
      drawTabs();
      if (state.tab === 'workflow') {
        const scroll = artifact.scrollTop, module = root.FirstMateCalculationsWorkflow;
        if (module) module.render(artifact, { settings:state.data.settings, save, t, esc }); else artifact.innerHTML = `<div class="mce-state">${esc(t('calc_editor_loading', 'Loading your calculations…'))}</div>`;
        artifact.scrollTop = scroll;
        return;
      }
      const scroll = artifact.scrollTop, lists = LISTS.filter((list) => state.shown.has(list));
      // What was on screen, so a category that opens or closes slides and a list that comes in rises (GP-304).
      const wasOpen = new Map([...artifact.querySelectorAll('[data-mce-cat]')].map((section) => [section.dataset.mceCat, section.querySelector('[data-mce-cat-toggle]')?.getAttribute('aria-expanded')]));
      const hadLists = new Set([...artifact.querySelectorAll('[data-mce-list]')].map((section) => section.dataset.mceList));
      artifact.innerHTML = `<div class="mce-lists" data-count="${lists.length}">${lists.map(listHtml).join('')}</div>`;
      if (!reduced()) {
        const moved = [];
        for (const section of artifact.querySelectorAll('[data-mce-cat]')) {
          const head = section.querySelector('[data-mce-cat-toggle]'), before = wasOpen.get(section.dataset.mceCat);
          if (head && before && before !== head.getAttribute('aria-expanded')) { moved.push([head, head.getAttribute('aria-expanded')]); head.setAttribute('aria-expanded', before); }
        }
        if (moved.length) { void artifact.offsetHeight; moved.forEach(([head, now]) => head.setAttribute('aria-expanded', now)); }
        if (hadLists.size) artifact.querySelectorAll('[data-mce-list]').forEach((section) => { if (!hadLists.has(section.dataset.mceList)) section.classList.add('is-entering'); });
      }
      artifact.scrollTop = scroll;
      overlay.querySelectorAll('[data-mce-list-toggle]').forEach((button) => button.setAttribute('aria-pressed', String(state.shown.has(button.dataset.mceListToggle))));
      // A line the agent changed keeps showing what is on screen until it has been typed out: what it said before, or
      // the text half typed, whatever redraws meanwhile (GP-306).
      for (const [id, shown] of state.waiting) {
        const element = artifact.querySelector(`[data-mce-line="${CSS.escape(id)}"]`);
        if (!element) continue;
        for (const part of PARTS) element.querySelector(`[data-mce-part="${part}"]`).textContent = shown?.[part] ?? '';
      }
      if (state.changing) artifact.querySelector(`[data-mce-line="${CSS.escape(state.changing)}"]`)?.classList.add('is-changing');
      const all = overlay.querySelector('[data-mce-all]');
      all.textContent = visibleGroups().every((group) => state.collapsed.has(group.id)) ? t('calc_editor_expand_all', 'Expand all') : t('calc_editor_collapse_all', 'Collapse all');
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
    const card = (id) => artifact.querySelector(`[data-mce-line="${CSS.escape(id)}"]`);
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, reduced() ? 0 : ms));
    const bringIntoView = (element) => new Promise((resolve) => {
      const box = artifact.getBoundingClientRect(), at = element.getBoundingClientRect();
      // Comfortably visible: away from both edges, and brought to about a quarter of the way down, not pinned to the top.
      if (at.top >= box.top + box.height * 0.12 && at.bottom <= box.bottom - box.height * 0.12) return resolve();
      const target = Math.max(0, Math.min(artifact.scrollHeight - artifact.clientHeight, artifact.scrollTop + (at.top - box.top) - box.height * 0.28));
      if (reduced() || Math.abs(artifact.scrollTop - target) < 2) { artifact.scrollTop = target; return resolve(); }
      // Done when the scroll has come to rest, not after a guess: a long smooth scroll takes most of a second.
      let timer = 0;
      const done = () => { clearTimeout(timer); artifact.removeEventListener('scrollend', done); resolve(); };
      artifact.addEventListener('scrollend', done);
      timer = setTimeout(done, 1500);
      artifact.scrollTo({ top:target, behavior:'smooth' });
    });
    // One part of a line from what it shows to `to`: erased back to the start of the first word that differs, then typed,
    // timed so a person can follow it (a short label in a third of a second, a long summary in about a second and a half).
    const typePart = (id, part, to) => new Promise((resolve) => {
      const shown = state.waiting.get(id), from = String(shown?.[part] ?? ''), target = String(to ?? '');
      if (!shown || from === target) return resolve();
      let keep = 0;
      while (keep < from.length && keep < target.length && from[keep] === target[keep]) keep++;
      keep = from.slice(0, keep).search(/\S*$/);
      const node = () => card(id)?.querySelector(`[data-mce-part="${part}"]`);
      const write = (value) => { shown[part] = value; const element = node(); if (element) { element.textContent = value; element.classList.add('mce-typing'); } };
      const finish = () => { write(target); node()?.classList.remove('mce-typing'); resolve(); };
      if (reduced() || document.hidden) return finish();
      const erase = Math.min(600, Math.max(180, (from.length - keep) * 9)), type = Math.min(1600, Math.max(320, (target.length - keep) * 24));
      const started = performance.now();
      const frame = (now) => {
        if (state.closed) return resolve();
        if (document.hidden) return finish();
        const elapsed = now - started;
        if (elapsed < erase) write(from.slice(0, from.length - Math.round((from.length - keep) * (elapsed / erase))));
        else if (elapsed < erase + type) write(target.slice(0, keep + Math.round((target.length - keep) * ((elapsed - erase) / type))));
        else return finish();
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const animate = async (id) => {
      if (!state.waiting.has(id)) return;
      let entry = entryOf(id);
      if (!entry) { state.waiting.delete(id); return; }
      // A change to a list or a category not on screen opens it, and waits for it to slide open before measuring.
      const group = `${entry.list}:${entry.group}`;
      if (state.tab !== 'lists') { state.waiting.delete(id); return; }
      if (!state.shown.has(entry.list) || state.collapsed.has(group)) { state.shown.add(entry.list); state.collapsed.delete(group); writeCollapsed(state.collapsed); draw(); await sleep(360); }
      const element = card(id);
      if (!element) { state.waiting.delete(id); draw(); return; }
      await bringIntoView(element);
      if (state.closed) return;
      // Marked first, so the eye lands on it before the text changes; a new line starts empty.
      if (state.waiting.get(id) === null) state.waiting.set(id, { label:'', product:'', summary:'' });
      state.changing = id;
      card(id)?.classList.add('is-changing');
      await sleep(280);
      // Typed to the latest: the agent may save the same line again while it is being typed.
      state.played++;
      while (!state.closed && state.waiting.has(id) && (entry = entryOf(id)) && PARTS.some((part) => String(state.waiting.get(id)?.[part] ?? '') !== String(entry[part] ?? ''))) {
        for (const part of PARTS) await typePart(id, part, entry[part]);
      }
      state.waiting.delete(id);
      await sleep(700);
      if (state.changing === id) state.changing = '';
      card(id)?.classList.remove('is-changing', 'is-new');
      await sleep(240);
    };
    // Every line whose data or English changed between two reads, in the artifact's order, then those that went away.
    const apply = (data) => {
      if (!state.data) { accept(data); draw(); return; }
      const old = new Map(state.entries.map((entry) => [entry.id, entry]));
      // The agent changed the questions: show them as it works (GP-298).
      const questionsBefore = JSON.stringify(state.data?.settings?.workflow || null);
      accept(data);
      const changed = state.entries.filter((entry) => { const was = old.get(entry.id); return !was || was.sign !== entry.sign || PARTS.some((part) => was[part] !== entry[part]); });
      const gone = [...old.keys()].filter((id) => !entryOf(id));
      // What each changed line shows is kept from now, before anything redraws, until it has been typed out (GP-306).
      for (const entry of changed) if (!state.waiting.has(entry.id)) { const was = old.get(entry.id); state.waiting.set(entry.id, was ? { label:was.label, product:was.product, summary:was.summary } : null); }
      gone.forEach((id) => { state.waiting.delete(id); card(id)?.classList.add('is-leaving'); });
      if (JSON.stringify(state.data.settings.workflow || null) !== questionsBefore && state.tab !== 'workflow') setTab('workflow');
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
    const toggleList = (list) => save((settings) => { const part = list === 'materials' ? settings.materials : list === 'labor' ? settings.labor : settings.equipment; part.enabled = part.enabled === false; });

    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) return close();
      if (event.target.closest('[data-mce-close]')) return close();
      if (event.target.closest('[data-mce-agent-toggle]')) { overlay.querySelector('.mce-body').classList.toggle('agent-shown'); return; }
      const tab = event.target.closest('[data-mce-tab]');
      if (tab) { setTab(tab.dataset.mceTab); return; }
      if (event.target.closest('[data-mcw]')) return;
      const listToggle = event.target.closest('[data-mce-list-toggle]');
      if (listToggle) {
        const list = listToggle.dataset.mceListToggle;
        if (state.shown.has(list) && state.shown.size > 1) {
          state.shown.delete(list);
          const leaving = artifact.querySelector(`[data-mce-list="${list}"]`);
          if (leaving && !reduced()) { leaving.classList.add('is-leaving'); listToggle.setAttribute('aria-pressed', 'false'); setTimeout(() => { if (!state.closed) draw(); }, 220); return; }
        } else state.shown.add(list);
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
      if (event.target.closest('[data-mce-ask]')) {
        overlay.querySelector('.mce-body').classList.add('agent-shown');
        state.assistant?.setDraft?.(t('calc_editor_ask_draft', '{label}: ', { label:entry.label }));
        return;
      }
      if (event.target.closest('.mce-detail')) return;
      state.openKey = state.openKey === entry.id ? '' : entry.id; draw();
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.target.closest('.mce-agent, .mce-compose')) { event.preventDefault(); event.stopPropagation(); close(); return; }
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-mce-line]')) { event.preventDefault(); event.target.click(); }
    }, true);

    // ---- The assistant: the person's private material-calculations conversation.
    const host = overlay.querySelector('[data-mce-agent]');
    const agentOff = (message) => { host.innerHTML = `<p class="mce-agent-off">${esc(message || t('calc_editor_agent_unavailable', 'The agent is unavailable.'))}</p>`; };
    // Opened again by a refresh (fromRoute), the editor can come before the page's assistant and its flags: wait for
    // them a little before saying the agent is unavailable (GP-305).
    const mountAgent = (tries = 0) => {
      if (state.closed) return;
      const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
      const assistantOn = !flags?.current?.() || flags.has?.('apps', 'assistant') === true || flags.value?.('apps', 'assistant', false) === true;
      // Not yet: the assistant library, the organization's flags, or the person's capabilities (the assistant builds
      // nothing while Portal.can('apps.assistant') is false).
      let unknown = typeof root.PlatformAssistant?.mountSurface !== 'function' || !flags?.current?.();
      try { if (root.Portal?.can && root.Portal.capabilities?.can && root.Portal.can('apps.assistant') === false) unknown = true; } catch (_) {}
      if (tries < 60 && assistantOn && unknown) { if (!tries) host.innerHTML = ''; setTimeout(() => mountAgent(tries + 1), 250); return; }
      if (!assistantOn) agentOff(t('calc_editor_agent_off', 'The assistant is off for your company. Turn it on in Settings to change these by asking; switch lines on or off here meanwhile.'));
      else if (typeof root.PlatformAssistant?.mountSurface === 'function') {
        try {
          state.assistant = root.PlatformAssistant.mountSurface(host, {
            orgId,
            // Just this conversation (no conversations list), its composer under the conversation (GP-305), and the opening
            // played in: typing, a pop and its suggested replies (GP-304).
            conversations:false,
            composerHost:overlay.querySelector('[data-mce-compose]'),
            intro:true,
            welcome:{ materials:t('calc_editor_agent_welcome', 'Tell me which shingles and accessories you buy, or attach your material sheet.'), labor:t('calc_editor_agent_welcome_labor', 'Tell me which work your crews do.'), equipment:t('calc_editor_agent_welcome_equipment', 'Tell me which container sizes your hauler offers.') }[focus],
            suggestions:{ materials:[t('calc_editor_ask_1', 'We use GAF Timberline HDZ.'), t('calc_editor_ask_2', 'We use Owens Corning Duration shingles.'), t('calc_editor_ask_3', 'Use 15% waste on every roof.')], labor:[t('calc_editor_ask_labor_1', 'Count edge metal along the eaves only.'), t('calc_editor_ask_labor_2', 'Steep roofs count install 1.25 times.'), t('calc_editor_ask_labor_3', 'Our crews don’t do valleys separately.')], equipment:[t('calc_editor_ask_equipment_1', 'Our hauler has 15, 20 and 30 yard roll-offs.'), t('calc_editor_ask_equipment_2', 'Add a pair of roof jacks for every 2 steep squares.')] }[focus],
            // The lists on screen and the line opened, as navigation metadata: "lists:m,l line:m:shingles".
            getContext:() => ({ surface:'material_calculations', tab:`lists:${LISTS.filter((list) => state.shown.has(list)).map((list) => LIST_PREFIX[list]).join(',')}${state.openKey ? ` line:${state.openKey}` : ''}`.slice(0, 80) }),
            // The agent's material_calculations_view renders: the tab it is working on and the categories it means.
            onReply:(message) => {
              for (const render of Array.isArray(message?.data?.renders) ? message.data.renders : []) {
                if (render?.type !== 'material_calculations_view') continue;
                // Categories it names are brought up unless the turn's changed lines already were (GP-306).
                state.queue = state.queue.then(() => { if (state.closed) return; if (render.groups?.length) { if (!state.played) bringUp(render.groups); } else if (render.tab) setTab(render.tab); });
              }
            },
            // The reply ("Done…") shows once every change of the turn has been typed out, never more than 30 seconds on (GP-306).
            holdReply:() => Promise.race([settle(), new Promise((resolve) => setTimeout(resolve, 30000))]),
            loadContext:async () => {
              const { thread } = await request(`/organizations/${encodeURIComponent(orgId)}/calculations/conversation`, { method:'POST', body:{ focus, ...(Object.keys(launch).length ? { launch } : {}) } });
              return { main_thread:thread, threads:[thread], agents:[], dashboard:[] };
            },
            // While the agent works, each of its saves is read as it lands; once it is done, once more. (onTurn is told when a
            // turn is sent and when it ends; onState only when the composer redraws.)
            onTurn:(phase) => { if (phase === 'sent') { state.played = 0; startPolling(); overlay.querySelector('.mce-body').classList.add('agent-shown'); } else { stopPolling(); void refresh(); } }
          });
          // A boot that fails (no assistant for this person) leaves the pane empty: say why.
          Promise.resolve(state.assistant?.ready).then(() => null, (error) => error).then((error) => { if (!state.closed && (error || !host.textContent.trim())) agentOff(error?.message); });
        } catch (error) { agentOff(error?.message); }
      } else agentOff();
    };
    mountAgent();

    load().then((data) => { if (data) { accept(data); draw(); if (launch.groups?.length) bringUp(launch.groups); } }).catch((error) => { artifact.innerHTML = `<div class="mce-state">${esc(error?.status === 403 ? t('calc_editor_forbidden', 'Changing material calculations needs permission to manage company settings.') : (error?.message || t('calc_editor_load_failed', 'Could not load your calculations.')))}</div>`; });

    function close(){
      if (state.closed) return;
      state.closed = true; stopPolling();
      overlay.classList.add('is-closing'); overlay.classList.remove('is-open');
      setTimeout(() => { try { state.assistant?.destroy?.(); } catch (_) {} overlay.remove(); }, 220);
      current = null;
      keepPlace(false);
      try { options.onClose?.(); } catch (_) {}
    }
    current = { close, focus(){ overlay.querySelector('.mce-close')?.focus(); }, refresh, state };
    setTimeout(() => current?.focus(), 60);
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
    const lists = text(route.opsLists).split(',').filter((list) => LISTS.includes(list));
    try { return openAnywhere({ ...options, focus, lists:lists.length ? lists : [focus], tab:route.opsTab === 'workflow' ? 'workflow' : 'lists' }); } catch (error) { console.warn('[calculations-editor] could not reopen', error); return null; }
  }

  // Open, or still being put on the page (its address is written while it opens).
  function isOpen(){ return !!current || !!document.querySelector('.mce-overlay:not(.is-closing)'); }

  const api = { version:VERSION, open, openAnywhere, fromRoute, isOpen, close(){ current?.close(); } };
  root.FirstMateCalculationsEditor = api;
})(window);

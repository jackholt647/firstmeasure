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
 *   FirstMateCalculationsEditor.open({ orgId, launch })   opens it over the whole page (in the top window when it can)
 *
 * Tabs (GP-298): Materials and Workflow, the scope-of-work questions and which categories each answer uses
 * (calculations-workflow.js). The agent switches them with its material_calculations_view renders; people click them.
 * `launch` ({ lists, tab, groups, topic, context, opening }, materials/scope-variants-assistant.ts) opens the editor on a
 * tab with categories brought up, and with a `topic`, in its own conversation that starts from `context`.
 *   FirstMateCalculationsEditor.close()
 *
 * Openers: Settings > Reports > Default materials and labor (settings/measurement-defaults.js) and the Ops tab's
 * Materials header (materials/project.js), for people who can manage company settings.
 */
(function(root){
  'use strict';
  if (root.FirstMateCalculationsEditor?.version) return;
  const VERSION = '20261126-gp298';
  const WORKFLOW_SRC = 'calculations-workflow.js?v=20261126-gp298';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('materials', key, value, values) ?? value; };
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const COLLAPSED_KEY = 'fm.calculations-editor.collapsed';
  const POLL_MS = 900;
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
      .mce-head{display:flex;align-items:center;gap:12px;padding:14px 18px 6px 22px;flex:none}
      .mce-mark{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:15px;flex:none}
      .mce-titles{min-width:0;flex:1}
      .mce-titles h2{margin:0;font-size:17px;font-weight:700;color:#101828;letter-spacing:-.01em}
      .mce-titles p{margin:2px 0 0;font-size:12.5px;color:#667085}
      .mce-tool{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border:0;border-radius:9px;background:transparent;color:#475467;font-size:12.5px;font-weight:600;cursor:pointer}
      .mce-tool:hover{background:rgba(15,23,42,.06)}
      .mce-close{width:34px;justify-content:center;padding:0;font-size:17px;color:#667085}
      .mce-tabs{display:flex;gap:4px;padding:4px 18px 0 22px;flex:none}
      .mce-tab{height:30px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:#667085;font:inherit;font-size:12.5px;font-weight:650;cursor:pointer}
      .mce-tab:hover{background:rgba(15,23,42,.05)}
      .mce-tab[aria-selected="true"]{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .mce-body{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(340px,30%)}
      .mce-artifact{min-height:0;overflow:auto;padding:8px 18px 40px 22px;scroll-behavior:auto}
      .mce-state{padding:60px 20px;text-align:center;color:#667085}
      .mce-cols{columns:340px 3;column-gap:16px}
      .mce-cat{break-inside:avoid;margin:0 0 16px;background:#f9fafb;border-radius:14px;box-shadow:inset 0 0 0 1px rgba(16,24,40,.05)}
      .mce-cat-head{display:flex;align-items:center;gap:8px;width:100%;padding:12px 14px;border:0;background:transparent;font:inherit;font-weight:700;font-size:13.5px;color:#101828;cursor:pointer;text-align:left;border-radius:14px}
      .mce-cat-head i{width:12px;color:#98a2b3;font-size:11px;transition:transform .2s ease}
      .mce-cat-head[aria-expanded="false"] i{transform:rotate(-90deg)}
      .mce-cat-head small{margin-left:auto;font-weight:600;font-size:11.5px;color:#98a2b3}
      .mce-lines{padding:0 8px 8px}
      .mce-cat-head[aria-expanded="false"] + .mce-lines{display:none}
      .mce-line{position:relative;padding:10px 10px 10px 12px;border-radius:10px;cursor:pointer;transition:background .25s ease,box-shadow .25s ease}
      .mce-line + .mce-line{margin-top:2px}
      .mce-line:hover{background:#fff}
      .mce-line.is-open{background:#fff;box-shadow:inset 0 0 0 1px rgba(16,24,40,.08)}
      .mce-line.is-changing{background:rgba(var(--primary-rgb,217,48,37),.07);box-shadow:inset 0 0 0 1px rgba(var(--primary-rgb,217,48,37),.25)}
      .mce-line.is-off .mce-name,.mce-line.is-off .mce-plain{color:#98a2b3}
      .mce-line.is-new{animation:mce-in .35s ease}
      .mce-line.is-leaving{opacity:0;transform:translateX(-6px);transition:opacity .3s ease,transform .3s ease}
      @keyframes mce-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
      .mce-line-top{display:flex;align-items:baseline;gap:8px}
      .mce-name{font-weight:650;color:#101828}
      .mce-product{min-width:0;flex:1;font-size:12px;color:#667085;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .mce-plain{margin:3px 0 0;line-height:1.45;color:#344054}
      .mce-typing::after{content:'';display:inline-block;width:2px;height:1em;margin-left:1px;vertical-align:-2px;background:var(--primary,#d93025);animation:mce-caret .7s steps(1) infinite}
      @keyframes mce-caret{50%{opacity:0}}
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
      .mce-agent{min-height:0;display:flex;flex-direction:column;background:#fff}
      .mce-agent-host{flex:1;min-height:0;display:flex;flex-direction:column}
      .mce-agent-off{padding:24px;color:#667085}
      @media(max-width:900px){.mce-overlay{padding:0}.mce{border-radius:0}.mce-body{grid-template-columns:minmax(0,1fr)}.mce-body.agent-shown .mce-artifact{display:none}.mce-body:not(.agent-shown) .mce-agent{display:none}.mce-titles p{display:none}}
      @media(min-width:901px){.mce-agent-toggle{display:none}}
    `;
    document.head.appendChild(style);
  }

  let current = null;

  function readCollapsed(){ try { return new Set(JSON.parse(root.localStorage?.getItem(COLLAPSED_KEY) || '[]')); } catch (_) { return new Set(); } }
  function writeCollapsed(set){ try { root.localStorage?.setItem(COLLAPSED_KEY, JSON.stringify([...set])); } catch (_) {} }

  function open(options = {}){
    const orgId = text(typeof options.orgId === 'function' ? options.orgId() : options.orgId) || text(root.__APP?.orgId || root.Portal?.state?.orgId);
    if (!orgId) throw new Error('An organization is required.');
    if (current) { current.focus(); return current; }
    injectStyles();
    const overlay = document.createElement('div');
    overlay.className = 'mce-overlay';
    overlay.innerHTML = `
      <section class="mce" role="dialog" aria-modal="true" aria-labelledby="mceTitle">
        <header class="mce-head">
          <span class="mce-mark" aria-hidden="true"><i class="fas fa-calculator"></i></span>
          <div class="mce-titles"><h2 id="mceTitle">${esc(t('calc_editor_title', 'Material calculations'))}</h2><p>${esc(t('calc_editor_subtitle', 'Your default work order’s materials. Every roof report and new work order buys these from its measurements.'))}</p></div>
          <button type="button" class="mce-tool" data-mce-all>${esc(t('calc_editor_collapse_all', 'Collapse all'))}</button>
          <button type="button" class="mce-tool mce-agent-toggle" data-mce-agent-toggle><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(t('calc_editor_agent', 'Agent'))}</button>
          <button type="button" class="mce-tool mce-close" data-mce-close aria-label="${esc(t('calc_editor_close', 'Close'))}" data-fm-tooltip="${esc(t('calc_editor_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
        </header>
        <nav class="mce-tabs" role="tablist" data-mce-tabs></nav>
        <div class="mce-body">
          <main class="mce-artifact" data-mce-artifact><div class="mce-state">${esc(t('calc_editor_loading', 'Loading your calculations…'))}</div></main>
          <aside class="mce-agent" aria-label="${esc(t('calc_editor_agent', 'Agent'))}"><div class="mce-agent-host" data-mce-agent></div></aside>
        </div>
      </section>`;
    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('is-open'));
    const artifact = overlay.querySelector('[data-mce-artifact]');
    // `waiting`: lines changed by the agent that have not been typed out yet, with what they said before.
    const state = { orgId, data:null, revision:-1, described:new Map(), collapsed:readCollapsed(), openKey:'', assistant:null, poll:null, queue:Promise.resolve(), saving:false, closed:false, waiting:new Map() };
    // ---- Tabs (GP-298): the lists, and the scope-of-work questions. `launch` says which, and which tab, to open on.
    const launch = options.launch && typeof options.launch === 'object' ? options.launch : {};
    const TABS = [['materials', t('calc_editor_tab_materials', 'Materials')], ['workflow', t('calc_editor_tab_workflow', 'Workflow')]]
      .filter(([id], index, all) => !Array.isArray(launch.lists) || launch.lists.includes(id) || !all.some(([other]) => launch.lists.includes(other)));
    state.tab = TABS.some(([id]) => id === launch.tab) ? launch.tab : TABS[0][0];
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
      overlay.querySelector('[data-mce-all]').style.display = state.tab === 'materials' ? '' : 'none';
    };
    const setTab = (tab) => { if (!TABS.some(([id]) => id === tab) || tab === state.tab) return; state.tab = tab; artifact.scrollTop = 0; draw(); };
    // Categories the agent (or a launch) brings up: opened, the first scrolled into view, each marked a moment.
    const bringUp = (names) => {
      const wanted = (names || []).map((name) => text(name).toLowerCase()).filter(Boolean);
      if (!wanted.length || !state.data) return;
      setTab('materials');
      const found = groups().filter((group) => wanted.includes(text(group.name).toLowerCase()));
      found.forEach((group) => state.collapsed.delete(group.name)); writeCollapsed(state.collapsed); draw();
      const sections = found.map((group) => artifact.querySelector(`[data-mce-cat="${CSS.escape(group.name)}"]`)).filter(Boolean);
      sections.forEach((section) => section.classList.add('is-brought-up'));
      if (sections[0]) void bringIntoView(sections[0]);
      setTimeout(() => sections.forEach((section) => section.classList.remove('is-brought-up')), 2400);
    };

    const ruleOf = (key) => state.data?.settings?.materials?.rules?.find((rule) => rule.key === key) || null;
    const groups = () => {
      const out = [];
      for (const rule of state.data?.settings?.materials?.rules || []) {
        let group = out.find((entry) => entry.name === rule.group);
        if (!group) out.push(group = { name:rule.group || 'Materials', rules:[] });
        group.rules.push(rule);
      }
      return out;
    };
    const lineHtml = (rule) => {
      const plain = state.described.get(rule.key) || {};
      const opened = state.openKey === rule.key;
      return `<article class="mce-line${rule.enabled === false ? ' is-off' : ''}${opened ? ' is-open' : ''}" data-mce-line="${esc(rule.key)}" tabindex="0" aria-expanded="${opened}">
        <div class="mce-line-top"><span class="mce-name" data-mce-part="label">${esc(rule.label)}</span><span class="mce-product" data-mce-part="product">${esc(plain.product && plain.product !== rule.label ? plain.product : '')}</span>
          <button type="button" class="mce-switch" role="switch" aria-checked="${rule.enabled !== false}" aria-label="${esc(t('calc_editor_buy', 'Buy {label}', { label:rule.label }))}" data-mce-switch></button></div>
        <p class="mce-plain" data-mce-part="summary">${esc(plain.summary || '')}</p>
        ${opened ? detailHtml(rule, plain) : ''}
      </article>`;
    };
    const detailHtml = (rule, plain) => `<div class="mce-detail">
        <div class="mce-math" aria-label="${esc(t('calc_editor_formula', 'Formula'))}">${(plain.formula || []).map((row) => `<div class="mce-math-row">${row.when ? `<span class="mce-math-when">${esc(row.when)}:</span>` : ''}<span class="mce-math-expr">${esc(row.expression)}</span></div>`).join('')}</div>
        <div class="mce-actions"><button type="button" class="mce-ask" data-mce-ask><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(t('calc_editor_ask', 'Change this with the agent'))}</button></div>
      </div>`;
    const catHtml = (group) => {
      const collapsed = state.collapsed.has(group.name);
      return `<section class="mce-cat" data-mce-cat="${esc(group.name)}"><button type="button" class="mce-cat-head" aria-expanded="${!collapsed}" data-mce-cat-toggle><i class="fas fa-chevron-down" aria-hidden="true"></i><span>${esc(group.name)}</span><small>${group.rules.filter((rule) => rule.enabled !== false).length}/${group.rules.length}</small></button>${root.FirstMateCalculationsWorkflow?.categoryTagHtml(state.data.settings, group.name, { t, esc }) || ''}<div class="mce-lines">${group.rules.map(lineHtml).join('')}</div></section>`;
    };
    const draw = () => {
      if (!state.data) return;
      drawTabs();
      if (state.tab === 'workflow') {
        const scroll = artifact.scrollTop, module = root.FirstMateCalculationsWorkflow;
        if (module) module.render(artifact, { settings:state.data.settings, save, t, esc }); else artifact.innerHTML = `<div class="mce-state">${esc(t('calc_editor_loading', 'Loading your calculations…'))}</div>`;
        artifact.scrollTop = scroll;
        return;
      }
      const scroll = artifact.scrollTop;
      artifact.innerHTML = state.data.settings.materials.rules.length ? `<div class="mce-cols">${groups().map(catHtml).join('')}</div>` : `<div class="mce-state">${esc(t('calc_editor_empty', 'No material lines yet. Tell the agent what you buy for a roof.'))}</div>`;
      artifact.scrollTop = scroll;
      // A line still waiting to be typed out keeps showing what it said.
      for (const [key, before] of state.waiting) {
        const element = artifact.querySelector(`[data-mce-line="${CSS.escape(key)}"]`);
        if (!element) continue;
        element.querySelector('[data-mce-part="label"]').textContent = before?.label ?? '';
        element.querySelector('[data-mce-part="product"]').textContent = before ? (before.product && before.product !== before.label ? before.product : '') : '';
        element.querySelector('[data-mce-part="summary"]').textContent = before?.summary ?? '';
      }
      const all = overlay.querySelector('[data-mce-all]');
      all.textContent = groups().every((group) => state.collapsed.has(group.name)) ? t('calc_editor_expand_all', 'Expand all') : t('calc_editor_collapse_all', 'Collapse all');
    };
    const accept = (data) => {
      state.data = data;
      state.revision = Number(data.revision || 0);
      state.described = new Map((data.described || []).map((entry) => [entry.key, entry]));
    };
    const load = async () => {
      const data = await request(`/organizations/${encodeURIComponent(orgId)}/measurement-defaults`);
      if (state.closed) return null;
      return data;
    };

    // ---- The agent's edits, as they land: scroll each changed line into view and type it out.
    const card = (key) => artifact.querySelector(`[data-mce-line="${CSS.escape(key)}"]`);
    const bringIntoView = (element) => new Promise((resolve) => {
      const box = artifact.getBoundingClientRect(), at = element.getBoundingClientRect();
      // Comfortably visible: below the top quarter and above the bottom edge, not pinned to the top.
      if (at.top >= box.top + box.height * 0.12 && at.bottom <= box.bottom - box.height * 0.12) return resolve();
      const target = artifact.scrollTop + (at.top - box.top) - box.height * 0.28;
      if (reduced()) { artifact.scrollTop = target; return resolve(); }
      artifact.scrollTo({ top:Math.max(0, target), behavior:'smooth' });
      setTimeout(resolve, 380);
    });
    const typeOut = (element, value) => new Promise((resolve) => {
      if (!element) return resolve();
      if (reduced() || !value) { element.textContent = value; return resolve(); }
      const tokens = String(value).match(/\S+\s*|\s+/g) || [];
      const perFrame = Math.max(1, Math.ceil(tokens.length / 40));
      let index = 0;
      element.textContent = '';
      element.classList.add('mce-typing');
      const step = () => {
        if (state.closed || !element.isConnected) return resolve();
        element.textContent += tokens.slice(index, index + perFrame).join('');
        index += perFrame;
        if (index < tokens.length) requestAnimationFrame(step);
        else { element.classList.remove('mce-typing'); resolve(); }
      };
      requestAnimationFrame(step);
    });
    const animate = async (key, before) => {
      let element = card(key);
      if (!element) { state.waiting.delete(key); return; }
      const group = ruleOf(key)?.group;
      if (group && state.collapsed.has(group)) { state.collapsed.delete(group); writeCollapsed(state.collapsed); draw(); element = card(key); }
      const rule = ruleOf(key), plain = state.described.get(key) || {};
      await bringIntoView(element);
      state.waiting.delete(key);
      element.classList.add('is-changing');
      if (!before) element.classList.add('is-new');
      const shown = (value, label) => value && value !== label ? value : '';
      const parts = [['label', rule?.label || '', before?.label], ['product', shown(plain.product, rule?.label), before ? shown(before.product, before.label) : undefined], ['summary', plain.summary || '', before?.summary]];
      for (const [part, value, old] of parts) if (value !== old) await typeOut(element.querySelector(`[data-mce-part="${part}"]`), value);
      setTimeout(() => element.classList.remove('is-changing', 'is-new'), 1400);
    };
    // Every line whose rule or English changed between two reads, in the artifact's order, then those that went away.
    const apply = (data) => {
      const old = new Map((state.data?.settings?.materials?.rules || []).map((rule) => [rule.key, { rule:JSON.stringify(rule), label:rule.label, ...(state.described.get(rule.key) || {}) }]));
      // The agent changed the questions: show them as it works (GP-298).
      const questionsBefore = JSON.stringify(state.data?.settings?.workflow || null);
      accept(data);
      if (JSON.stringify(state.data.settings.workflow || null) !== questionsBefore && state.tab !== 'workflow') setTab('workflow');
      const changed = state.data.settings.materials.rules.filter((rule) => { const was = old.get(rule.key); return !was || was.rule !== JSON.stringify(rule) || was.summary !== state.described.get(rule.key)?.summary; });
      const gone = [...old.keys()].filter((key) => !ruleOf(key));
      gone.forEach((key) => card(key)?.classList.add('is-leaving'));
      state.queue = state.queue.then(() => new Promise((resolve) => setTimeout(resolve, gone.length ? 300 : 0))).then(async () => {
        if (state.closed) return;
        // Draw the new state with the changed lines still showing what they said, then type each one out.
        for (const rule of changed) state.waiting.set(rule.key, old.get(rule.key) || null);
        draw();
        for (const rule of changed) await animate(rule.key, old.get(rule.key) || null);
        state.waiting.clear();
      });
      return state.queue;
    };
    const refresh = async () => {
      try {
        const data = await load();
        if (data && Number(data.revision || 0) !== state.revision) await apply(data);
      } catch (error) { console.warn('[calculations-editor] reload failed', error); }
    };
    const startPolling = () => { if (state.poll) return; state.poll = setInterval(() => { if (!state.saving) void refresh(); }, POLL_MS); };
    const stopPolling = () => { clearInterval(state.poll); state.poll = null; };

    // ---- Manual changes: on/off. The rest goes through the agent ("Change this with the agent").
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

    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) return close();
      if (event.target.closest('[data-mce-close]')) return close();
      if (event.target.closest('[data-mce-agent-toggle]')) { overlay.querySelector('.mce-body').classList.toggle('agent-shown'); return; }
      const tab = event.target.closest('[data-mce-tab]');
      if (tab) { setTab(tab.dataset.mceTab); return; }
      if (event.target.closest('[data-mcw]')) return;
      if (event.target.closest('[data-mce-all]')) {
        const names = groups().map((group) => group.name), collapse = !names.every((name) => state.collapsed.has(name));
        state.collapsed = new Set(collapse ? names : []); writeCollapsed(state.collapsed); draw(); return;
      }
      const toggle = event.target.closest('[data-mce-cat-toggle]');
      if (toggle) {
        const name = toggle.closest('[data-mce-cat]').dataset.mceCat;
        if (state.collapsed.has(name)) state.collapsed.delete(name); else state.collapsed.add(name);
        writeCollapsed(state.collapsed); draw(); return;
      }
      const line = event.target.closest('[data-mce-line]');
      if (!line) return;
      const key = line.dataset.mceLine;
      if (event.target.closest('[data-mce-switch]')) { void save((settings) => { const rule = settings.materials.rules.find((entry) => entry.key === key); if (rule) rule.enabled = rule.enabled === false; }); return; }
      if (event.target.closest('[data-mce-ask]')) {
        overlay.querySelector('.mce-body').classList.add('agent-shown');
        state.assistant?.setDraft?.(t('calc_editor_ask_draft', '{label}: ', { label:ruleOf(key)?.label || key }));
        return;
      }
      if (event.target.closest('.mce-detail')) return;
      state.openKey = state.openKey === key ? '' : key; draw();
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.target.closest('.mce-agent')) { event.preventDefault(); event.stopPropagation(); close(); return; }
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-mce-line]')) { event.preventDefault(); event.target.click(); }
    }, true);

    // ---- The assistant: the person's private material-calculations conversation.
    const host = overlay.querySelector('[data-mce-agent]');
    const agentOff = (message) => { host.innerHTML = `<p class="mce-agent-off">${esc(message || t('calc_editor_agent_unavailable', 'The agent is unavailable.'))}</p>`; };
    const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
    const assistantOn = !flags?.current?.() || flags.has?.('apps', 'assistant') === true || flags.value?.('apps', 'assistant', false) === true;
    if (!assistantOn) agentOff(t('calc_editor_agent_off', 'The assistant is off for your company. Turn it on in Settings to change these by asking; switch lines on or off here meanwhile.'));
    else if (typeof root.PlatformAssistant?.mountSurface === 'function') {
      try {
        state.assistant = root.PlatformAssistant.mountSurface(host, {
          orgId,
          welcome:t('calc_editor_agent_welcome', 'Tell me which shingles and accessories you buy, or attach your material sheet.'),
          suggestions:[t('calc_editor_ask_1', 'We use GAF Timberline HDZ.'), t('calc_editor_ask_2', 'We use Owens Corning Duration shingles.'), t('calc_editor_ask_3', 'Use 15% waste on every roof.')],
          getContext:() => ({ surface:'material_calculations', ...(state.openKey ? { tab:state.openKey.slice(0, 80) } : {}) }),
          // The agent's material_calculations_view renders: the tab it is working on and the categories it means.
          onReply:(message) => {
            for (const render of Array.isArray(message?.data?.renders) ? message.data.renders : []) {
              if (render?.type !== 'material_calculations_view') continue;
              if (render.groups?.length) bringUp(render.groups); else if (render.tab) setTab(render.tab);
            }
          },
          loadContext:async () => {
            const { thread } = await request(`/organizations/${encodeURIComponent(orgId)}/calculations/conversation`, { method:'POST', body:{ ...(Object.keys(launch).length ? { launch } : {}) } });
            return { main_thread:thread, threads:[thread], agents:[], dashboard:[] };
          },
          // While the agent works, each of its saves is read as it lands; once it is done, once more. (onTurn is told when a
          // turn is sent and when it ends; onState only when the composer redraws.)
          onTurn:(phase) => { if (phase === 'sent') startPolling(); else { stopPolling(); void refresh(); } }
        });
        // A boot that fails (no assistant for this person) leaves the pane empty: say why.
        Promise.resolve(state.assistant?.ready).then(() => null, (error) => error).then((error) => { if (!state.closed && (error || !host.textContent.trim())) agentOff(error?.message); });
      } catch (error) { agentOff(error?.message); }
    } else agentOff();

    load().then((data) => { if (data) { accept(data); draw(); if (launch.groups?.length) bringUp(launch.groups); } }).catch((error) => { artifact.innerHTML = `<div class="mce-state">${esc(error?.status === 403 ? t('calc_editor_forbidden', 'Changing material calculations needs permission to manage company settings.') : (error?.message || t('calc_editor_load_failed', 'Could not load your calculations.')))}</div>`; });

    function close(){
      if (state.closed) return;
      state.closed = true; stopPolling();
      overlay.classList.add('is-closing'); overlay.classList.remove('is-open');
      setTimeout(() => { try { state.assistant?.destroy?.(); } catch (_) {} overlay.remove(); }, 220);
      current = null;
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

  const api = { version:VERSION, open, openAnywhere, close(){ current?.close(); } };
  root.FirstMateCalculationsEditor = api;
})(window);

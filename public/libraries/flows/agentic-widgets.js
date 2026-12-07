/* libraries/flows/agentic-widgets.js
 * Questions as widgets in an agentic flow (GP-321; docs/architecture/flows.md, "Agentic flows (GP-317)", "Steps as
 * widgets"). The agent asks a question in the conversation and shows its form on the other side: this file draws the two
 * widget sources that do that, for the agentic player (agentic.js, GP-318), which mounts them like a host's widget:
 *
 *   step        one of the flow's own steps, its blocks drawn by the flow player's renderers (blocks/*.js) against the
 *               conversation's flow run: showing it puts the run there (`/runs/:id/jump`), Done answers it
 *               (`/runs/:id/steps/:step`), checked on the server as in any flow.
 *   setup_step  a setup step ("What kind of company are you?") drawn by its own module, as a setup draws it
 *               (blocks/module.js, the setup-step module contract), saved through its published action on Done.
 *   guided_step a page of a guided setup (GP-327; `config.experience`, `config.step`): the step's own module (FLOW_MODULES,
 *               blocks/module.js) with the setup-step module contract, as the setup draws it. A step repeated per row
 *               (`each`, e.g. one page per kind of appointment) shows its rows one after the other, Next between them.
 *               The answers are the setup's selections, one object per setup in this page, carried from one guided
 *               step widget to the next as the setup carries them from step to step. `config.complete: true`: its Done
 *               finishes the setup (the guided runtime's complete: its completion action with the selections, and the
 *               setup marked done). `config.skip: false` leaves out the page's own second button (its `nav().skip`).
 *   automations a mini Automations hub (GP-337): the organization's boards, where new leads go and the flows that start
 *               them, drawn by the hub itself (apps/automations-hub, mounted embedded) with its setup beside or under the
 *               chart, so any agentic flow can show and build them in place. Done (or the hub's setup finishing) says
 *               what the chart shows now.
 *   project_picker the project a flow that ensures one is for (GP-342): search, recent projects and New project. A pick
 *               goes on about that project in place (ctx.setProject); New project says "It's a new one." so the agent
 *               asks its address.
 *   payments_setup Forward's hosted merchant application (GP-394), embedded as the payment setup window embeds it
 *               (FirstMatePaymentsSetup.embed). Large (`size: 'large'`): to the workspace's edges, a phone's pane. Its
 *               finishing page records Forward's answer and the person says "I submitted the payments application"; an
 *               application already in shows that, and Continue says the same.
 *
 * `show_title: false` leaves the step's title out, so the agent's message is the question. When the answer is saved the
 * person "says" it (ctx.say), so the agent reads it as their next message and goes on.
 *
 *   FirstMateAgenticFlow.registerSource(name, { mount(el, ctx) -> { refresh(), destroy() } })
 *   ctx: { orgId, widget (the ref), conversation (the conversation route's answer: run, setup_steps), say(text), ... }
 *
 * Loaded before agentic.js, it leaves its sources in `window.__fmAgenticSources` for the player to pick up.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticWidgets) return;
  const VERSION = '20261130-gp394';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  /** Setup copy (`{ key, text }` or a key and its fallback), as the setup player reads it. */
  const Lg = (copy, fallback) => root.FirstMateGuides?.L ? root.FirstMateGuides.L(copy, fallback) : (copy && typeof copy === 'object' ? text(copy.text) || text(fallback) : text(fallback ?? copy));
  const Hg = (copy, fallback) => root.FirstMateGuides?.copyHtml ? root.FirstMateGuides.copyHtml(copy, fallback) : esc(Lg(copy, fallback));
  const flowsBase = () => new URL((text(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');
  const runs = (orgId, path, body) => {
    if (!root.PlatformAPI?.request) return Promise.reject(new Error(t('agentic_unavailable', 'This is not available here. Reload the page and try again.')));
    return root.PlatformAPI.request(`${flowsBase()}/organizations/${encodeURIComponent(orgId)}/runs/${path}`, { method:'POST', body });
  };
  const idem = (...parts) => `${parts.join(':')}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  const CSS = `
    .fmafw{display:flex;flex-direction:column;gap:14px;padding:20px 22px;max-width:760px;margin:0 auto;box-sizing:border-box;width:100%}
    .fmafw-head h3{margin:0;font-size:18px;font-weight:700;color:var(--text-primary,#101828)}
    .fmafw-head p{margin:4px 0 0;color:var(--text-secondary,#475467);font-size:13px}
    .fmafw-body{display:flex;flex-direction:column;gap:12px;min-height:0}
    .fmafw-foot{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex-wrap:wrap}
    .fmafw-note{margin-right:auto;font-size:12.5px;color:var(--text-secondary,#667085)}
    .fmafw-note.is-error{color:var(--danger,#d92d20)}
    .fmafw-note.is-done{color:var(--success,#067647)}
    .fmafw-done{border:0;border-radius:8px;padding:9px 18px;font:inherit;font-weight:600;cursor:pointer;background:var(--primary,#1570ef);color:var(--on-primary,#fff)}
    .fmafw-done:disabled{opacity:.5;cursor:default}
    .fmafw-second{background:var(--surface,#fff);color:var(--text-primary,#344054);box-shadow:inset 0 0 0 1px var(--border,#d0d5dd)}
    .fmafw-page-title{margin:0;font-size:16px;font-weight:700;color:var(--text-primary,#101828)}
    .fmafw-state{padding:24px;color:var(--text-secondary,#667085);text-align:center}
    .fmafw [hidden]{display:none!important}
    .fmafw.is-wide{max-width:none;height:100%;min-height:460px;padding:4px 0 0}
    .fmafw.is-wide .fmafw-body{flex:1}
    .fmafw-hub{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
    .fmafw-hub>.fmah{flex:1;min-height:0}
    .fmafw-projects .fmafw-head{display:flex;align-items:flex-start;gap:12px}
    .fmafw-projects .fmafw-head>div{flex:1;min-width:0}
    .fmafw-new{display:inline-flex;align-items:center;gap:7px;flex:none;border:0;border-radius:9px;padding:9px 14px;font:inherit;font-size:13px;font-weight:650;cursor:pointer;background:var(--primary,#1570ef);color:var(--on-primary,#fff)}
    .fmafw-new:hover{filter:brightness(.95)}
    .fmafw-projects .fm-project-selector input{padding:12px 14px;border-radius:10px;font-size:14px}
    .fmafw-projects .fm-project-selector-inline .fm-project-results{display:grid;gap:6px;padding:0;border:0;margin-top:12px}
    .fmafw-projects .fm-project-results [role=status]{padding:2px 2px 4px;font-size:12px;font-weight:650;letter-spacing:.02em;text-transform:uppercase;color:var(--text-secondary,#667085)}
    .fmafw-projects .fm-project-results button{padding:12px 14px;border:1px solid var(--border,#e4e7ec);border-radius:12px;font-weight:600;color:var(--text-primary,#101828)}
    .fmafw-projects .fm-project-results button:hover,.fmafw-projects .fm-project-results button:focus-visible{border-color:var(--primary,#1570ef);background:rgba(var(--primary-rgb,21,112,239),.04)}
    .fmafw-projects .fm-project-results button[data-project-id=""]:not([data-extra-row]){display:none}
    .fmafw-projects .fm-project-results small{margin-top:2px;font-weight:500}
    /* The payments setup (GP-394): Forward's page fills the widget, to the workspace's edges; a state sits in the middle. */
    .fmafw.fmafw-pay{position:relative;max-width:none;height:100%;min-height:460px;padding:0;gap:0}
    .fmafw-pay-frame{position:absolute;inset:0}
    .fmafw-pay-frame>iframe{display:block;width:100%;height:100%;border:0;background:#fff}
    .fmafw-pay-state{position:relative;margin:auto;max-width:420px;display:flex;flex-direction:column;align-items:center;gap:14px;font-size:14px}
    .fmafw-pay-state p{margin:0}
    /* A setup's choice row (.gxs-choices, flows/blocks/core.js, loaded with every setup page below) with four answers
       (Who sells, who does the work) is a 2x2 of square tiles on a desktop (GP-465): four across leave the words three
       lines deep. A phone keeps the shared row, the answers stacked. */
    @media(min-width:641px){
      .fmafw .gxs-choices:is([style*="--gxs-n:4"],[style*="--gxs-n: 4"]){grid-template-columns:repeat(2,minmax(0,220px));justify-content:center;gap:16px;padding:8px 0 4px}
      .fmafw .gxs-choices:is([style*="--gxs-n:4"],[style*="--gxs-n: 4"])>.gxs-choice{aspect-ratio:1;min-height:auto;justify-content:center;gap:12px;padding:20px 18px}
    }
    /* In the conversation on a phone (GP-366, agentic.js .fmaf-live): the card is the frame, the form its width. */
    .fmaf-live .fmafw{padding:0;gap:10px;max-width:none}
    .fmaf-live .fmafw-head h3{font-size:15px}
    .fmaf-live .fmafw.is-wide{height:auto;min-height:0}
    .fmaf-live .fmafw-hub{min-height:420px}
    .fmaf-live .fmafw-foot{gap:8px}
    .fmaf-live .fmafw-done{min-height:40px;padding:9px 20px}
    .fmaf-live .fmafw-projects .fmafw-head{flex-wrap:wrap}
    .fmaf-live .fmafw-projects .fm-project-selector input{font-size:16px}`;
  function injectStyles(){
    if (document.getElementById('fmafw-css')) return;
    const style = document.createElement('style'); style.id = 'fmafw-css'; style.textContent = CSS; document.head.appendChild(style);
  }

  /** The frame both sources draw: the title (unless `show_title: false`), the form, and Done with a note beside it. */
  function frame(el, ref, title, subtitle){
    injectStyles();
    const titled = ref?.show_title !== false && title;
    el.innerHTML = `<section class="fmafw" data-fmafw="${esc(ref?.id)}">${titled ? `<header class="fmafw-head"><h3>${esc(title)}</h3>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</header>` : ''}
      <div class="fmafw-body" data-fmafw-body><div class="fmafw-state">${esc(t('agentic_loading', 'Opening…'))}</div></div>
      <footer class="fmafw-foot"><span class="fmafw-note" data-fmafw-note role="status"></span><button type="button" class="fmafw-done" data-fmafw-done disabled>${esc(t('agentic_widget_done', 'Done'))}</button></footer></section>`;
    const note = el.querySelector('[data-fmafw-note]'), done = el.querySelector('[data-fmafw-done]');
    return {
      body: el.querySelector('[data-fmafw-body]'), done,
      note(message, tone = ''){ note.textContent = message || ''; note.className = `fmafw-note${tone ? ` is-${tone}` : ''}`; },
      unavailable(message){ el.querySelector('[data-fmafw-body]').innerHTML = `<div class="fmafw-state">${esc(message || t('agentic_widget_unavailable', 'This widget is not available here.'))}</div>`; done.hidden = true; }
    };
  }

  // ---- source: step. One of the flow's own steps, on the conversation's run.
  const COLLECTS = new Set(['ask', 'choice', 'widget']);
  const flat = (list) => (list || []).flatMap((block) => [block, ...flat(block.blocks)]);
  const stepSource = {
    mount(el, ctx){
      const ref = object(ctx.widget), stepId = text(ref.step), orgId = text(ctx.orgId);
      const conversation = object(ctx.conversation), run = object(conversation.run);
      const known = (object(ctx.flow).steps || conversation.flow?.steps || []).find((step) => step.id === stepId) || {};
      let ui = frame(el, ref, text(known.title), text(known.subtitle)), mounted = [], alive = true, view = null, busy = false, sole = null;
      const F = root.FirstMateFlows;
      if (!text(run.id)) { ui.unavailable(t('agentic_step_no_run', 'You can’t answer this here. Ask your administrator for project access.')); return { destroy(){} }; }
      if (!F?.prepareStep || !F.blockRenderer) { ui.unavailable(); return { destroy(){} }; }

      const destroyBlocks = () => { for (const entry of mounted) { try { entry.handle?.destroy?.(); } catch (_) {} } mounted = []; };
      const collect = () => {
        const answers = {};
        for (const entry of mounted) { const key = entry.block.key; if (!key || !COLLECTS.has(entry.block.kind)) continue; const value = entry.handle?.value?.(); if (value !== undefined) answers[key] = value; }
        return answers;
      };
      const valid = () => mounted.every((entry) => entry.handle?.valid?.() !== false);
      const update = () => { ui.done.disabled = busy || !valid(); };
      function mountBlock(block, parent, values){
        const renderer = F.blockRenderer(block.kind);
        const box = document.createElement('div');
        box.className = 'fmf-b'; box.dataset.kind = block.kind;
        parent.appendChild(box);
        if (!renderer) return;
        const blockCtx = {
          block, value: values[block.key], answers: values, preview: false, kind: 'agentic', surface: 'agentic', audience: 'staff',
          context: { run: view?.run || null, flow: view?.flow || null, contact: view?.contact || null, project: view?.project || null },
          orgId, L: (key, fallback, vars) => t(key, fallback, vars), esc,
          // The step's only answer is this choice: picking it answers the step, as the player moves on at once.
          soleChoice: block.kind === 'choice' && block === sole,
          change: () => update(), advance: () => submit(), mount: (child, container) => mountBlock(child, container, values), live: () => collect(),
          footerAction: () => {}, run: () => Promise.reject(new Error(t('agentic_step_button', 'This button works in the flow itself.'))),
          prompt: (spec) => Promise.resolve(text(root.prompt?.(`${spec.title}\n\n${spec.body}`) || '')), jump: () => {}, marker: () => '', busy: () => busy
        };
        const entry = { block, handle: null };
        mounted.push(entry);
        try { entry.handle = renderer.mount(box, blockCtx) || null; } catch (error) { console.warn('[agentic-widgets] block failed to draw', block.kind, error); }
      }
      async function draw(){
        // Showing the step puts the run on it (nothing in between runs) and gives its blocks with the answers so far.
        view = await runs(orgId, `${encodeURIComponent(run.id)}/jump`, { step_id: stepId });
        if (!alive) return;
        await F.prepareStep(view.step);
        if (!alive) return;
        const step = object(view.step);
        if (ref.show_title !== false && !known.title && step.title) { el.innerHTML = ''; ui = frame(el, ref, step.title, step.subtitle); bind(); }
        destroyBlocks();
        ui.body.innerHTML = '';
        const values = object(view.run?.answers);
        const collecting = flat(step.blocks).filter((block) => COLLECTS.has(block.kind) && block.key);
        sole = collecting.length === 1 ? collecting[0] : null;
        for (const block of step.blocks || []) mountBlock(block, ui.body, values);
        ui.done.hidden = false;
        update();
      }
      // What the person says when it is saved: their answers in words (a choice's label), as a reply to the question.
      const said = () => mounted.filter((entry) => entry.block.key && COLLECTS.has(entry.block.kind)).map((entry) => text(entry.handle?.summary?.()) || (() => { const value = entry.handle?.value?.(); return Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? '' : text(value); })()).filter(Boolean).join('; ');
      async function submit(){
        if (busy || !valid()) return;
        busy = true; update(); ui.note(t('agentic_widget_saving', 'Saving…'));
        try {
          const answers = collect(), words = said();
          const answer = await runs(orgId, `${encodeURIComponent(run.id)}/steps/${encodeURIComponent(stepId)}`, { answers });
          if (!alive) return;
          view = answer;
          Object.assign(run, { revision: answer?.run?.revision, step_id: answer?.run?.step_id, status: answer?.run?.status });
          run.answered = { ...object(run.answered), [stepId]: answers };
          ui.note(t('agentic_widget_saved', 'Saved'), 'done');
          ctx.say?.(words || t('agentic_widget_answered', 'Done'));
          setTimeout(() => ctx.done?.(), 600);
        } catch (error) { if (alive) ui.note(text(error?.message) || t('agentic_widget_save_failed', 'This couldn’t be saved. Try again.'), 'error'); }
        finally { busy = false; if (alive) update(); }
      }
      const bind = () => ui.done.addEventListener('click', () => submit());
      bind();
      const load = () => draw().catch((error) => { if (alive) ui.unavailable(text(error?.message) || t('agentic_widget_unavailable', 'This widget is not available here.')); });
      load();
      return { refresh: load, destroy(){ alive = false; destroyBlocks(); } };
    }
  };

  /** What a setup page needs loaded: its module, and the choice row its own choices are drawn in (GP-465: without the
   *  `core` family the row has no layout and the answers lie one per line, each as wide as its words). */
  const SETUP_PAGE = { blocks: [{ kind:'module' }, { kind:'choice' }] };

  // ---- source: setup_step. A setup step, drawn by its own module and saved with its published action.
  async function readData(orgId, provider, exportName, extra = {}){
    if (!orgId || !root.PlatformAPI?.publication?.read) throw new Error(t('agentic_unavailable', 'This is not available here. Reload the page and try again.'));
    const result = await root.PlatformAPI.publication.read(orgId, { provider, export: exportName, target: { scope:'organization', organizationId: orgId }, ...object(extra) });
    const value = result?.result ?? result;
    if (value?.status && value.status !== 'ready') throw Object.assign(new Error(text(value.message) || t('agentic_read_failed', 'This couldn’t be loaded. Try again.')), { code: value.code, status: value.status });
    return value?.value;
  }
  const setupStepSource = {
    mount(el, ctx){
      const ref = object(ctx.widget), orgId = text(ctx.orgId), conversation = object(ctx.conversation);
      const step = (conversation.setup_steps || []).find((entry) => entry.id === text(ref.setup_step));
      const ui = frame(el, ref, step ? Lg(step.title) : '', step?.subtitle ? Lg(step.subtitle) : '');
      const F = root.FirstMateFlows;
      if (!step) { ui.unavailable(t('agentic_setup_step_unavailable', 'You don’t answer this for your company.')); return { destroy(){} }; }
      if (text(step.ui?.widget) !== 'module' || !text(step.ui?.module) || !F?.prepareStep) { ui.unavailable(); return { destroy(){} }; }
      let alive = true, handle = null, busy = false, summary = '';
      const answer = {}, ended = new AbortController();
      const update = () => { const ok = !!handle && handle.valid?.() !== false; ui.done.disabled = busy || !ok; if (!busy) ui.note(ok ? '' : text(handle?.hint?.())); };
      async function submit(){
        if (busy || !handle || handle.valid?.() === false) return;
        busy = true; update(); ui.note(t('agentic_widget_saving', 'Saving…'));
        try {
          const given = handle.answer?.() ?? answer;
          if (!root.PlatformAPI?.publication?.invoke) throw new Error(t('agentic_unavailable', 'This is not available here. Reload the page and try again.'));
          await root.PlatformAPI.publication.invoke(orgId, step.writes.action, { scope:'organization', organizationId: orgId }, given, { idempotencyKey: idem('agentic', step.id) });
          if (!alive) return;
          step.answered = true;
          ui.note(t('agentic_widget_saved', 'Saved'), 'done');
          // Their answer in words, never the step's question: the title said as their turn reads as them asking it (GP-350).
          ctx.say?.(text(handle.summary?.()) || summary || t('agentic_widget_answered', 'Done'));
          setTimeout(() => ctx.done?.(), 600);
        } catch (error) { if (alive) ui.note(text(error?.message) || t('agentic_widget_save_failed', 'This couldn’t be saved. Try again.'), 'error'); }
        finally { busy = false; if (alive) { ui.done.disabled = !handle || handle.valid?.() === false; } }
      }
      ui.done.addEventListener('click', () => submit());
      F.prepareStep(SETUP_PAGE).then(() => {
        if (!alive) return;
        const renderer = F.blockRenderer('module');
        if (!renderer) { ui.unavailable(); return; }
        ui.body.innerHTML = '';
        const host = document.createElement('div'); ui.body.append(host);
        handle = renderer.mount(host, {
          block: { id: 'setup_step', kind: 'module', src: step.ui.module },
          step: { id: step.id, title: step.title, ...(step.subtitle ? { subtitle: step.subtitle } : {}), options: object(step.options), setup_step: { id: step.id, version: step.version, writes: step.writes } },
          options: object(step.options), answer, selections: answer, orgId, where: 'agentic', L: Lg, H: Hg, esc,
          // In the conversation on a phone (GP-366): the step draws its short version (company-profile.js: the likely kinds, no search).
          phone: !!ctx.inline,
          read: (provider, exportName, extra) => readData(orgId, provider, exportName, extra),
          actions: null, place: null,
          change(patch, words){ Object.assign(answer, object(patch)); if (words !== undefined) summary = text(words); update(); },
          advance: () => submit(),
          // A setup the step plays from inside it (the leads phone step's Communications setup, GP-334) is drawn in this
          // widget: the workspace covers the page, so a sheet over the page would be behind it.
          runGuide: (id, options = {}) => guides()?.play ? guides().play(id, { replay: true, ...object(options), container: el, signal: ended.signal }) : Promise.resolve({ status: 'unavailable' })
        }) || null;
        ui.done.hidden = false;
        update();
      }).catch((error) => { if (alive) ui.unavailable(text(error?.message)); });
      return { refresh(){}, destroy(){ alive = false; ended.abort(); try { handle?.destroy?.(); } catch (_) {} } };
    }
  };

  // ---- source: guided_step. A page of a guided setup, drawn by its own module with the setup's selections.
  const guides = () => root.FirstMateGuides || (() => { try { return root.top?.FirstMateGuides || null; } catch (_) { return null; } })();
  /** The setup's selections in this page, one object per organization and setup (its modules key their drafts by it). */
  const guidedSelections = new Map();
  const selectionsOf = (orgId, experienceId) => { const key = `${orgId}:${experienceId}`; if (!guidedSelections.has(key)) guidedSelections.set(key, {}); return guidedSelections.get(key); };
  /** The setup as the person gets it (this tab's list, else its preview): its steps, copy and order are config data. */
  async function guidedExperience(experienceId){
    const G = guides();
    const listed = G?.experience?.(experienceId);
    if (Array.isArray(listed?.steps) && listed.steps.length) return listed;
    if (!G?.api?.preview) throw new Error(t('agentic_unavailable', 'This is not available here. Reload the page and try again.'));
    const here = object(G.where?.());
    return object((await G.api.preview(experienceId, text(here.tab), text(here.projectId)))?.experience);
  }
  /** The rows a repeated step is shown for (`each`: a published read, a path into it and the row's key), as the setup reads them. */
  async function eachRows(orgId, each){
    const [provider, exportName] = text(each.read).split('.');
    const value = await readData(orgId, provider, exportName, each.args && typeof each.args === 'object' ? { args: each.args } : {});
    const list = text(each.path) ? text(each.path).split('.').reduce((node, key) => node && typeof node === 'object' ? node[key] : undefined, value) : value;
    const key = text(each.row_key) || 'id';
    const rows = (Array.isArray(list) ? list : []).slice(0, 30);
    return rows.map((row, at) => ({ key: text(row && typeof row === 'object' ? row[key] : '') || String(at), row, at, count: rows.length }));
  }
  const guidedStepSource = {
    mount(el, ctx){
      const ref = object(ctx.widget), config = object(ref.config), orgId = text(ctx.orgId);
      const experienceId = text(config.experience), stepId = text(config.step);
      const ui = frame(el, ref, '', '');
      const F = root.FirstMateFlows;
      if (!experienceId || !stepId || !F?.prepareStep) { ui.unavailable(); return { destroy(){} }; }
      const selections = selectionsOf(orgId, experienceId);
      const foot = ui.done.parentElement;
      const back = document.createElement('button'), skip = document.createElement('button');
      back.type = skip.type = 'button'; back.className = skip.className = 'fmafw-done fmafw-second'; back.hidden = skip.hidden = true;
      back.textContent = t('agentic_widget_back', 'Back');
      foot.insertBefore(back, ui.done); foot.insertBefore(skip, ui.done);
      const heading = document.createElement('h3'); heading.className = 'fmafw-page-title'; heading.hidden = true;
      el.querySelector('.fmafw')?.prepend(heading);
      let alive = true, busy = false, away = false, inCommit = false, handle = null, step = null, items = [null], at = 0, words = '', host = null;
      const nav = () => { try { return object(handle?.nav?.()); } catch (_) { return {}; } };
      const last = () => at >= items.length - 1;
      function update(){
        const ok = !!handle && handle.valid?.() !== false;
        const own = nav();
        // While the page draws pages of its own (the business phone's registration), their buttons are the only ones.
        foot.hidden = away;
        ui.done.disabled = busy || !ok;
        ui.done.textContent = !last() ? t('agentic_widget_next', 'Next') : config.complete === true ? t('agentic_widget_finish', 'Finish setup') : own.next ? Lg(own.next) : t('agentic_widget_done', 'Done');
        back.hidden = at === 0; back.disabled = busy;
        skip.hidden = config.skip === false || !own.skip; skip.disabled = busy;
        if (!skip.hidden) skip.textContent = Lg(own.skip);
        if (!busy) ui.note(ok ? '' : text(handle?.hint?.()));
      }
      const title = (value) => { heading.textContent = text(value); heading.hidden = !text(value); };
      // What the person says when the page is done: each row's label (a kind of appointment) and the page's own words.
      const said = () => {
        const rows = items.filter(Boolean).map((item) => text(object(item.row).label)).filter(Boolean);
        return text(handle?.summary?.()) || words || (rows.length ? rows.join(', ') : t('agentic_widget_answered', 'Done'));
      };
      function draw(){
        try { handle?.destroy?.(); } catch (_) {}
        handle = null; away = false;
        const renderer = F.blockRenderer('module');
        if (!renderer || !alive) { ui.unavailable(); return; }
        ui.body.innerHTML = '';
        host = document.createElement('div'); ui.body.append(host);
        const item = items[at];
        title(item ? text(object(item.row).label) : '');
        const block = { id: 'module', kind: 'module', ...(text(step.widget) === 'module' ? { src: text(step.module) } : { legacy_widget: text(step.widget) }) };
        const here = object(guides()?.where?.());
        handle = renderer.mount(host, {
          block, step, item, options: object(step.options), selections, answer: null, place: null, orgId, where: here, L: Lg, H: Hg, esc, phone: !!ctx.inline,
          read: (provider, exportName, extra) => readData(orgId, provider, exportName, extra), actions: null, legacyWidget: () => null,
          change(patch, said){ Object.assign(selections, object(patch)); if (said !== undefined) words = text(said); update(); },
          setTitle: (value) => title(value), navChanged(){ away = inCommit; update(); }, footer: () => null,
          advance: () => { away = false; finish(); }, complete: () => complete(),
          back(){}, syncBack(){}, canBack: () => false, setWide(){}, bringIntoView(){}, checkpoint(){}, reveal(){}
        }) || null;
        ui.done.hidden = false;
        update();
      }
      // The step's work is done: the person says it and the widget goes.
      function finish(extra = ''){
        ui.note(t('agentic_widget_saved', 'Saved'), 'done');
        // The finish says the setup is done, not only what it was about.
        const what = config.complete === true && last() ? t('agentic_guided_finished', 'Finished the setup: {what}', { what: said() }) : said();
        ctx.say?.([what, extra].filter(Boolean).join(' '));
        setTimeout(() => ctx.done?.(), 600);
      }
      async function complete(){
        const G = guides();
        if (!G?.api?.complete) throw new Error(t('agentic_unavailable', 'This is not available here. Reload the page and try again.'));
        const here = object(G.where?.());
        await G.api.complete(experienceId, { selections, ...(text(here.tab) ? { tab: text(here.tab) } : {}), ...(text(here.projectId) ? { project_id: text(here.projectId) } : {}),
          idempotency_key: idem(experienceId, 'agentic') });
        // Done: a later setup starts from what the server has, not from these answers.
        guidedSelections.delete(`${orgId}:${experienceId}`);
      }
      async function primary(){
        if (busy || !handle || handle.valid?.() === false) return;
        if (!last()) { at += 1; draw(); return; }
        busy = true; update();
        try {
          // The page's own primary first (the business phone offer plays its registration here and goes on by itself).
          inCommit = true;
          let committed;
          try { committed = handle.commit?.(); } finally { inCommit = false; }
          if (committed && typeof committed.then === 'function') committed = await committed;
          if (committed === false) return;
          if (config.complete === true) { ui.note(t('agentic_widget_saving', 'Saving…')); await complete(); }
          if (!alive) return;
          // A page repeated per row that leads to the business phone says so, so the agent offers it next.
          const phone = await textingNext();
          finish(phone);
        } catch (error) { if (alive) ui.note(text(error?.message) || t('agentic_widget_save_failed', 'This couldn’t be saved. Try again.'), 'error'); }
        finally { busy = false; if (alive) update(); }
      }
      /** After the kinds' pages: whether the setup's business phone page applies now (a text was asked for, texting not ready). */
      async function textingNext(){
        const experience = await guidedExperience(experienceId).catch(() => null);
        const phone = (experience?.steps || []).find((entry) => text(entry.widget) === 'appointments-texting');
        if (!phone || text(step.widget) !== 'appointments-kind') return '';
        const applies = await F.blockRenderer('module')?.applies?.({ kind: 'module', legacy_widget: 'appointments-texting' }, { step: phone, selections, orgId, L: Lg }, 1).catch(() => false);
        return applies ? t('agentic_guided_phone_needed', '(Texts need the business phone, which is not set up yet.)') : '';
      }
      ui.done.addEventListener('click', () => primary());
      back.addEventListener('click', () => { if (busy || at === 0) return; at -= 1; draw(); });
      skip.addEventListener('click', async () => {
        if (busy || !handle) return;
        busy = true; update();
        try { const skipped = await handle.skip?.(); if (alive && skipped !== false) { words = Lg(nav().skip) || words; finish(); } }
        catch (error) { if (alive) ui.note(text(error?.message), 'error'); }
        finally { busy = false; if (alive) update(); }
      });
      (async () => {
        const experience = await guidedExperience(experienceId);
        step = (experience.steps || []).find((entry) => text(entry.id) === stepId) || null;
        if (!step) throw new Error(t('agentic_guided_step_missing', 'This part of the setup is not available here.'));
        if (step.each && typeof step.each === 'object') { const rows = await eachRows(orgId, step.each); items = rows.length ? rows : [null]; }
        await F.prepareStep(SETUP_PAGE);
        if (!alive) return;
        // A page that does not apply now (the business phone offer when no text was asked for, or texting is ready) is
        // passed, as the setup passes it: the person says so and the widget goes.
        const applies = await F.blockRenderer('module')?.applies?.(text(step.widget) === 'module' ? { kind: 'module', src: text(step.module) } : { kind: 'module', legacy_widget: text(step.widget) },
          { step, item: items[0], options: object(step.options), selections, orgId, L: Lg }, 1).catch(() => true);
        if (!alive) return;
        if (applies === false) { words = t('agentic_guided_not_needed', 'Nothing to set up here.'); ui.body.innerHTML = `<div class="fmafw-state">${esc(words)}</div>`; finish(); return; }
        // Asked to show it once more after a page of it was done: it starts again at the first row.
        at = 0; draw();
      })().catch((error) => { if (alive) ui.unavailable(text(error?.message)); });
      return { refresh(){}, destroy(){ alive = false; try { handle?.destroy?.(); } catch (_) {} } };
    }
  };

  // ---- source: automations. The Automations hub's chart and setup, embedded (GP-337).
  const list = (value) => Array.isArray(value) ? value : [];
  const automationsSource = {
    mount(el, ctx){
      const ref = object(ctx.widget), orgId = text(ctx.orgId);
      const ui = frame(el, ref, text(ref.label), '');
      const apps = root.FirstMateEmbeddableApps;
      if (!apps?.mount) { ui.unavailable(); return { destroy(){} }; }
      el.querySelector('.fmafw')?.classList.add('is-wide');
      ui.body.innerHTML = '';
      const host = document.createElement('div'); host.className = 'fmafw-hub'; ui.body.append(host);
      let alive = true, instance = null, said = false;
      /** What the chart shows now, in words: where new leads go, the boards and the flows. */
      function words(){
        const view = object(instance?.view?.());
        const boards = list(view.boards).map(object), flows = list(view.flows).map(object);
        const name = (id) => text(boards.find((board) => text(board.id) === text(id))?.name) || text(id);
        const first = list(view.leads).map(object).find((lead) => lead.fallback) || null;
        return [
          first?.to ? t('agentic_automations_leads', 'New leads go onto {board}.', { board: name(first.to) }) : t('agentic_automations_waiting', 'New leads wait in New leads until someone picks a board.'),
          boards.length ? t('agentic_automations_boards', 'Boards: {names}.', { names: boards.map((board) => text(board.name)).filter(Boolean).join(', ') }) : t('agentic_automations_no_boards', 'No boards yet.'),
          flows.length ? t('agentic_automations_flows', 'Flows: {names}.', { names: flows.map((flow) => text(flow.name)).filter(Boolean).join(', ') }) : ''
        ].filter(Boolean).join(' ');
      }
      function finish(lead){
        if (said || !alive) return;
        said = true;
        ui.note(t('agentic_widget_saved', 'Saved'), 'done');
        ctx.say?.([lead, words()].filter(Boolean).join(' '));
        setTimeout(() => ctx.done?.(), 600);
      }
      ui.done.addEventListener('click', () => finish(t('agentic_automations_done', 'My automations are set.')));
      // The hub's own setup finished (its answers are saved): that is the answer.
      host.addEventListener('fmah:setup-finished', (event) => {
        const status = text(event.detail?.status);
        if (status === 'completed') finish(t('agentic_automations_setup_done', 'I set up my flow.'));
      });
      // The hub is the Automations Hub tab's own app (surface portal_tab, its access and visibility), drawn embedded.
      Promise.resolve(apps.mount(host, 'portal.automations_hub', { orgId, surface: 'portal_tab', params: { embedded: true } })).then(async (mounted) => {
        if (!alive) { try { mounted?.destroy?.(); } catch (_) {} return; }
        instance = mounted;
        if (!instance || instance.denied) { ui.unavailable(t('agentic_automations_unavailable', 'You can’t see your automations here.')); return; }
        await instance.ready?.();
        if (!alive) return;
        ui.done.hidden = false; ui.done.disabled = false;
      }).catch((error) => { if (alive) ui.unavailable(text(error?.message)); });
      return { refresh(){}, destroy(){ alive = false; try { instance?.destroy?.(); } catch (_) {} } };
    }
  };

  // ---- source: project_picker (GP-342). The shared project selector (libraries/project-selector) inline: search, the
  // recent projects under it, and New project. A pick is the flow's project at once; New project is said, so the agent asks
  // its address (agentic_flow_new_project).
  const SCRIPT_BASE = document.currentScript?.src || `${location.origin}/libraries/flows/agentic-widgets.js`;
  let selectorLoading = null;
  const loadSelector = () => root.FirstMateProjectSelector?.mount ? Promise.resolve() : (selectorLoading ||= new Promise((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = new URL('../project-selector/project-selector.js?v=20261118-fm556-new-project', SCRIPT_BASE).href;
    tag.onload = () => resolve(); tag.onerror = () => { selectorLoading = null; reject(new Error(t('agentic_projects_unavailable', 'Projects could not load.'))); };
    document.head.append(tag);
  }));
  const projectPickerSource = {
    mount(el, ctx){
      injectStyles();
      const ref = object(ctx.widget), orgId = text(ctx.orgId);
      let alive = true, selector = null, picking = false;
      el.innerHTML = `<section class="fmafw fmafw-projects" data-fmafw="${esc(ref.id)}">
        <header class="fmafw-head"><div><h3>${esc(text(ref.config?.title) || t('agentic_projects_title', 'Which project?'))}</h3><p>${esc(t('agentic_projects_sub', 'Search for it, pick a recent one, or start a new project. You can also just tell me.'))}</p></div>
          <button type="button" class="fmafw-new" data-fmafw-new><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('agentic_projects_new', 'New project'))}</button></header>
        <div class="fmafw-body" data-fmafw-body><div class="fmafw-state">${esc(t('agentic_loading', 'Opening…'))}</div></div>
        <footer class="fmafw-foot"><span class="fmafw-note" data-fmafw-note role="status"></span></footer></section>`;
      const body = el.querySelector('[data-fmafw-body]'), note = el.querySelector('[data-fmafw-note]');
      const say = (message, tone = '') => { note.textContent = message || ''; note.className = `fmafw-note${tone ? ` is-${tone}` : ''}`; };
      el.querySelector('[data-fmafw-new]').addEventListener('click', () => { if (picking) return; ctx.say?.(t('agentic_projects_new_said', 'It’s a new one.')); });
      loadSelector().then(() => {
        if (!alive) return;
        body.innerHTML = '';
        const host = document.createElement('div'); body.append(host);
        selector = root.FirstMateProjectSelector.mount(host, { orgId, inline: true, onSelect: async (id) => {
          id = text(id);
          if (!id || picking || !alive) return;
          picking = true; selector?.setDisabled?.(true); say(t('agentic_projects_opening', 'Opening the project…'));
          const done = await Promise.resolve(ctx.setProject?.(id)).catch(() => false);
          if (!alive) return;
          if (!done) { picking = false; selector?.setDisabled?.(false); say(t('agentic_projects_failed', 'That project could not be opened here. Pick another, or tell me which.'), 'error'); }
        } });
        setTimeout(() => { if (alive) selector?.input?.focus?.({ preventScroll:true }); }, 60);
      }).catch((error) => { if (alive) body.innerHTML = `<div class="fmafw-state">${esc(error?.message || t('agentic_projects_unavailable', 'Projects could not load.'))}</div>`; });
      return { refresh(){ selector?.refresh?.(); }, destroy(){ alive = false; try { selector?.destroy?.(); } catch (_) {} } };
    }
  };

  // ---- source: payments_setup (GP-394). Forward's hosted merchant application, embedded as the payment setup window embeds
  // it (FirstMatePaymentsSetup.embed, payments-setup.js: the application link, Forward's address checked, its finishing
  // page heard). Card and bank details are typed only into Forward's page. Large (`size`): to the workspace's edges on a
  // desktop, a phone's pane. Forward's finishing page asks to go back: the person says they submitted it.
  const loadingFiles = new Map();
  const loadFile = (path, ready) => ready() ? Promise.resolve(true) : (loadingFiles.get(path) || loadingFiles.set(path, new Promise((resolve) => {
    const tag = document.createElement('script');
    tag.src = new URL(path, SCRIPT_BASE).href;
    tag.onload = () => resolve(!!ready()); tag.onerror = () => { loadingFiles.delete(path); resolve(false); };
    document.head.append(tag);
  })).get(path));
  /** The payments API and the shared embed in this window (Forward's finishing page asks its parent for the outcome). */
  const paymentsReady = async () => (await loadFile('../payments-api/payments-api.js?v=20261119-gp69', () => !!root.PaymentsAPI?.merchantBoarding))
    && (await loadFile('../payments-setup/payments-setup.js?v=20261130-gp394', () => !!root.FirstMatePaymentsSetup?.embed));
  const PAYMENTS_SUBMITTED = () => t('agentic_payments_said', 'I submitted the payments application');
  const paymentsSetupSource = {
    size: 'large',
    mount(el, ctx){
      injectStyles();
      const ref = object(ctx.widget), orgId = text(ctx.orgId);
      el.innerHTML = `<section class="fmafw fmafw-pay" data-fmafw="${esc(ref.id)}"><div class="fmafw-pay-frame" data-fmafw-pay-frame></div>
        <div class="fmafw-state fmafw-pay-state" data-fmafw-pay-state role="status"><p data-fmafw-pay-text>${esc(t('agentic_payments_opening', 'Opening the secure application…'))}</p>
          <button type="button" class="fmafw-done" data-fmafw-pay-continue hidden>${esc(t('agentic_payments_continue', 'Continue'))}</button>
          <button type="button" class="fmafw-done fmafw-second" data-fmafw-pay-retry hidden>${esc(t('agentic_payments_retry', 'Try again'))}</button></div></section>`;
      const find = (selector) => el.querySelector(selector);
      const box = find('[data-fmafw-pay-state]'), words = find('[data-fmafw-pay-text]'), cont = find('[data-fmafw-pay-continue]'), retry = find('[data-fmafw-pay-retry]');
      let alive = true, embedded = null, said = false;
      const show = (message, { cont: withContinue = false, retry: withRetry = false } = {}) => {
        box.hidden = !message; words.textContent = message || ''; cont.hidden = !withContinue; retry.hidden = !withRetry;
      };
      const unavailable = () => show(t('agentic_payments_unavailable', 'You can’t set up payments here. Someone who manages your company settings can.'));
      function submitted(){
        if (said || !alive) return;
        said = true;
        ctx.say?.(PAYMENTS_SUBMITTED());
        setTimeout(() => { if (alive) ctx.done?.(); }, 600);
      }
      cont.addEventListener('click', submitted);
      retry.addEventListener('click', () => embedded?.retry());
      paymentsReady().then((ready) => {
        if (!alive) return;
        if (!ready) { unavailable(); return; }
        embedded = root.FirstMatePaymentsSetup.embed(find('[data-fmafw-pay-frame]'), { orgId,
          // Forward's finishing page (payments-setup-complete.html) asks to go back: record what Forward says now, then say it.
          onReturn(){
            if (said) return;
            show(t('agentic_payments_checking', 'Checking your application with Forward…'));
            Promise.resolve(root.FirstMatePaymentsSetup.outcome?.({ orgId })).catch(() => null).finally(submitted);
          },
          onStatus({ state, message, code }){
            if (!alive || said) return;
            if (state === 'open') show('');
            else if (state === 'opening') show(t('agentic_payments_opening', 'Opening the secure application…'));
            // Already in: nothing to fill; Continue tells the agent (never said by itself on mount).
            else if (state === 'submitted') show(t('agentic_payments_submitted', 'Your application is submitted. Forward will review it.'), { cont: true });
            else if (code === 401 || code === 403) unavailable();
            else show(message || t('agentic_payments_failed', 'The application could not open.'), { retry: true });
          } });
      }).catch(() => { if (alive) unavailable(); });
      return { refresh(){}, destroy(){ alive = false; try { embedded?.destroy(); } catch (_) {} } };
    }
  };

  const SOURCES = { step: stepSource, setup_step: setupStepSource, guided_step: guidedStepSource, automations: automationsSource, project_picker: projectPickerSource, payments_setup: paymentsSetupSource };
  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticWidgets = { version: VERSION, sources: SOURCES };
})(window);

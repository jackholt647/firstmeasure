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
  const VERSION = '20261129-gp321';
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
    .fmafw-done{border:0;border-radius:8px;padding:9px 18px;font:inherit;font-weight:600;cursor:pointer;background:var(--primary,#1570ef);color:#fff}
    .fmafw-done:disabled{opacity:.5;cursor:default}
    .fmafw-state{padding:24px;color:var(--text-secondary,#667085);text-align:center}
    .fmafw [hidden]{display:none!important}`;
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
          ctx.say?.(words || text(known.title) || t('agentic_widget_answered', 'Done'));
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
      const answer = {};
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
          ctx.say?.(text(handle.summary?.()) || summary || Lg(step.title));
          setTimeout(() => ctx.done?.(), 600);
        } catch (error) { if (alive) ui.note(text(error?.message) || t('agentic_widget_save_failed', 'This couldn’t be saved. Try again.'), 'error'); }
        finally { busy = false; if (alive) { ui.done.disabled = !handle || handle.valid?.() === false; } }
      }
      ui.done.addEventListener('click', () => submit());
      F.prepareStep({ blocks: [{ kind:'module' }] }).then(() => {
        if (!alive) return;
        const renderer = F.blockRenderer('module');
        if (!renderer) { ui.unavailable(); return; }
        ui.body.innerHTML = '';
        const host = document.createElement('div'); ui.body.append(host);
        handle = renderer.mount(host, {
          block: { id: 'setup_step', kind: 'module', src: step.ui.module },
          step: { id: step.id, title: step.title, ...(step.subtitle ? { subtitle: step.subtitle } : {}), options: object(step.options), setup_step: { id: step.id, version: step.version, writes: step.writes } },
          options: object(step.options), answer, selections: answer, orgId, where: 'agentic', L: Lg, H: Hg, esc,
          read: (provider, exportName, extra) => readData(orgId, provider, exportName, extra),
          actions: null, place: null,
          change(patch, words){ Object.assign(answer, object(patch)); if (words !== undefined) summary = text(words); update(); },
          advance: () => submit()
        }) || null;
        ui.done.hidden = false;
        update();
      }).catch((error) => { if (alive) ui.unavailable(text(error?.message)); });
      return { refresh(){}, destroy(){ alive = false; try { handle?.destroy?.(); } catch (_) {} } };
    }
  };

  const SOURCES = { step: stepSource, setup_step: setupStepSource };
  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticWidgets = { version: VERSION, sources: SOURCES };
})(window);

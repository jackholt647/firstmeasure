/* FirstMate setup-wizard shell: the standardized full-screen onboarding
 * workflow dialog (head + step rail + body + foot) shared by settings
 * wizards such as domain onboarding and, in the future, SMS/10DLC setup.
 *
 * window.FirstMateSetupWizard.open(config) -> controller
 *
 * config:
 *   id            string   Stable identifier; used for route sources and the modal id.
 *   workflowKey   string   Value written to the `workflow` route key while open.
 *   title         string   The dialog's accessible name. The head shows the step on screen as a pill top
 *                 left and an X top right (GP-223); the old title line, subtitle and underline are gone.
 *   subtitle      ignored (GP-223: the step's own pane says what it is about).
 *   icon          string   FontAwesome class for the icon in the step pill (e.g. 'fa-globe').
 *   steps         array|fn(ctx) -> [{ id, label, optional?,
 *                     render(container, ctx),                 required
 *                     renderFooter?(container, ctx),          replaces default Back/Continue
 *                     validate?(ctx) -> issues[],             gates default Continue
 *                     status?(ctx) -> 'done'|'needs-attention'|null|{state,label,icon},
 *                     nextLabel?|fn(ctx) }]
 *   initialStepId string   Step to open on (deep links / reopen).
 *   state         object   Arbitrary mutable state shared with the steps via ctx.state.
 *   autosave      { debounceMs?, save(state)->Promise, flushOnStep? }  Debounced
 *                 persistence; renderers call ctx.touch() after mutating state.
 *                 A step change waits for the save (the target step and the
 *                 pressed button show a spinner meanwhile) unless flushOnStep
 *                 is false: then it starts the save and moves on at once.
 *   locked        bool|fn  Read-only mode (post-submit); disables autosave + submit.
 *   onSubmit      fn(ctx)  Invoked by the default footer's final-step button.
 *   submitLabel   string   Label for that button (default 'Submit').
 *   onClose       fn(info) Called after the wizard closes.
 *   writeRoute    fn(patch, options)  Host route writer (e.g. company settings'
 *                 writeSettingsRoute). Default: Portal.navigation.write.
 *   routeMatch    fn(route) -> bool  Extra route-scope predicate; when it
 *                 returns false the wizard closes even if `workflow` still
 *                 matches (e.g. SMS requires tab=company_settings&sub=sms).
 *   closeRoute    fn()     Host route clearer. Default: Portal.navigation.backOrClose
 *                 over ['workflow','workflow_step'].
 *   canClose      fn(reason) -> bool  Return false to block escape/backdrop close.
 *   closeOnEscape / closeOnBackdrop  bool (default true), forwarded to Portal.modals.
 *   stepNavigable fn(stepId, ctx) -> bool  Whether the rail button is clickable.
 *   railNote      string|fn(ctx) -> html   Bottom-of-rail note (trusted host html).
 *   statusNote    string   Initial footer status text.
 *   onBeforeStep  fn(fromId, toId, ctx)  Runs before any step change (capture drafts).
 *   onStepChange  fn(toId, fromId, ctx)  Runs after any step change, before render.
 *   container     Element  Inline (GP-138): the workflow is more steps of the page that holds it (a guided setup's
 *                 tray) instead of a dialog over the page: drawn into `container` with no head, step rail, modal,
 *                 route or Escape of its own, and the host names the step (`onTitle`). Back on the first step
 *                 leaves it (closes with reason 'back') when `backOut` is set.
 *   onTitle       fn(label, ctx)  Inline: the step on screen (its label), each time a step is drawn.
 *   backOut       bool     Inline: Back on the first step closes the workflow (reason 'back'), back to the host.
 *   footer        Element  Inline (flows phase 2, "Host footer"): the host's footer (a guided setup sheet's): the step's
 *                 buttons (its default Back/Continue or its renderFooter's) are drawn there instead of a footer of
 *                 the wizard's own, with their own listeners; the status note stays under the step. Emptied on close.
 *
 * controller: { id, el, ctx, goTo(stepId), refresh(), close(options),
 *               setLocked(value), getState(), back() -> bool, depth() }
 *   back()  Back one step (inline: from the first step, leaves when `backOut`); false when there was nowhere to go.
 *   depth() How many Backs lead out of the workflow from the step on screen (the host's phone back history).
 */
(function(){
  'use strict';
  if (window.FirstMateSetupWizard) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const clean = (value) => String(value ?? '').trim();
  let cssReady = false;

  function ensureCss(){
    if (cssReady) return;
    cssReady = true;
    const style = document.createElement('style');
    style.id = 'fm-setup-wizard-css';
    style.textContent = `
      .fm-wizard-backdrop{position:fixed;inset:0;z-index:2147483300;display:flex;align-items:stretch;justify-content:center;background:rgba(15,23,42,.46);backdrop-filter:blur(5px);padding:14px}
      .fm-wizard{display:grid;grid-template-rows:auto minmax(0,1fr) auto;grid-template-columns:minmax(0,1fr);width:min(1180px,100%);overflow:hidden;border:1px solid rgba(15,23,42,.12);border-radius:18px;background:var(--fm-surface,#fff);box-shadow:0 28px 90px rgba(15,23,42,.3);color:var(--fm-text,#101828)}
      .fm-wizard *{box-sizing:border-box}
      /* The head is the step as a pill top left and an X top right, like a guided setup's sheet (GP-223). */
      .fm-wizard-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:58px;padding:12px 12px 8px 20px}
      .fm-wizard-badge{display:inline-flex;align-items:center;gap:7px;min-width:0;max-width:100%;border-radius:999px;background:rgba(var(--primary-rgb,217,48,37),.08);padding:5px 11px;color:var(--primary,#d93025);font-size:12px;font-weight:700;line-height:1.5;white-space:nowrap}
      .fm-wizard-badge span{min-width:0;overflow:hidden;text-overflow:ellipsis}
      .fm-wizard-close{display:inline-grid;place-items:center;flex:0 0 36px;width:36px;height:36px;border:0;border-radius:10px;background:transparent;color:var(--fm-text-2,#475467);cursor:pointer;transition:background .15s,color .15s}
      .fm-wizard-close:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text,#101828)}
      .fm-wizard-close:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      .fm-wizard-close span{font-size:24px;line-height:1;font-weight:400}
      .fm-wizard-body{display:grid;grid-template-columns:250px minmax(0,1fr);min-height:0}
      .fm-wizard-rail{display:flex;min-height:0;flex-direction:column;border-right:1px solid var(--fm-border,#eaecf0);background:var(--fm-surface-2,#f8fafc);padding:14px}
      .fm-wizard-steps{display:grid;align-content:start;gap:8px;overflow:auto}
      .fm-wizard-step{display:grid;gap:4px;border:1px solid transparent;border-radius:12px;background:transparent;padding:11px;color:var(--fm-text-2,#344054);text-align:left;cursor:pointer}
      .fm-wizard-step:disabled{cursor:default;opacity:.58}
      .fm-wizard-step-title{display:flex;align-items:center;gap:8px;min-width:0}
      .fm-wizard-step .num{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;flex:0 0 20px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);font-size:9px}
      .fm-wizard-step strong{min-width:0;overflow-wrap:anywhere;font-size:12px;font-weight:1000}
      .fm-wizard-step-status{color:var(--fm-text-3,#667085);font-size:11px;font-weight:800;line-height:1.3}
      .fm-wizard-step.active{border-color:var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);box-shadow:0 8px 18px rgba(15,23,42,.06);color:var(--fm-text,#101828)}
      .fm-wizard-step.active .num{border-color:rgba(var(--primary-rgb,217,48,37),.38);background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
      .fm-wizard-step.done strong{color:var(--fm-success,#166534)}
      .fm-wizard-step.done .num{border-color:var(--fm-success-line,#86efac);background:var(--fm-success-soft,#dcfce7);color:var(--fm-success,#166534)}
      .fm-wizard-step.needs-attention strong{color:var(--fm-warning,#9a3412)}
      .fm-wizard-step.needs-attention .num{border-color:var(--fm-warning-line,#fed7aa);background:var(--fm-warning-soft,#fff7ed);color:var(--fm-warning,#c2410c)}
      .fm-wizard-rail-foot{margin-top:auto;padding:16px 4px 2px;color:var(--fm-text-3,#667085);font-size:9px;line-height:1.5}
      .fm-wizard-main{min-width:0;min-height:0}
      .fm-wizard-pane{height:100%;overflow:auto;padding:18px 22px}
      .fm-wizard-foot{display:flex;align-items:center;justify-content:flex-end;gap:10px;min-height:62px;border-top:1px solid var(--fm-border,#eaecf0);padding:10px 18px;background:var(--fm-surface,#fff)}
      .fm-wizard-foot-note{margin-right:auto;color:var(--fm-text-3,#667085);font-size:11px;font-weight:850}
      .fm-wizard-foot-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}
      .fm-wizard-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:40px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);padding:8px 13px;color:var(--fm-text-2,#344054);font:900 11px/1.2 inherit;cursor:pointer}
      .fm-wizard-btn.primary{border-color:var(--primary-readable,var(--primary,#d93025));background:var(--primary-readable,var(--primary,#d93025));color:#fff}
      .fm-wizard-btn:disabled{opacity:.5;cursor:default}
      .fm-wizard[aria-busy="true"]{cursor:progress}
      .fm-wizard-step.pending{border-color:rgba(var(--primary-rgb,217,48,37),.38);background:rgba(var(--primary-rgb,217,48,37),.06);opacity:1}
      .fm-wizard-step.pending .num{border-color:rgba(var(--primary-rgb,217,48,37),.38);color:var(--primary-readable,var(--primary,#d93025))}
      .fm-wizard .fm-wizard-foot-actions .fm-wizard-pending:disabled{opacity:1;cursor:progress}
      .fm-wizard-issues{display:flex;align-items:flex-start;gap:9px;margin:0 0 16px;border:1px solid var(--fm-danger-line,#fecdca);border-radius:10px;background:var(--fm-danger-soft,#fef3f2);padding:11px 12px;color:var(--fm-danger,#912018);font-size:10px;font-weight:800;line-height:1.5}
      .fm-wizard-issues i{margin-top:2px}
      .fm-wizard-issues ul{margin:4px 0 0;padding-left:16px;display:grid;gap:3px}
      /* Inline (GP-138): more steps of the setup tray that holds it, in its look; the tray scrolls and names the step. */
      .fm-wizard-inline{display:flex;flex-direction:column;flex:1 0 auto;min-width:0}
      .fm-wizard-inline .fm-wizard-host-note{margin:10px 0 0;color:var(--fm-text-3,#667085);font-size:12.5px;min-height:0}
      .fm-wizard-inline .fm-wizard-host-note:empty{display:none}
      .fm-wizard-inline .fm-wizard.fm-wizard-embedded{display:flex;flex-direction:column;flex:1 0 auto;width:auto;overflow:visible;border:0;border-radius:0;background:transparent;box-shadow:none}
      .fm-wizard-inline[data-fm-wizard] .fm-wizard-pane{height:auto;overflow:visible;padding:0 0 4px;background:transparent}
      .fm-wizard-inline[data-fm-wizard] .fm-wizard-foot{flex-wrap:nowrap;gap:8px;min-height:0;margin-top:auto;padding:14px 0 2px;border:0;background:transparent}
      .fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-note:empty{display:none}
      .fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-actions{flex:1 1 auto;flex-wrap:wrap;gap:8px;margin-left:0}
      .fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-actions>button{display:inline-flex;align-items:center;justify-content:center;gap:8px;height:42px;min-height:0;padding:0 18px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);box-shadow:none;font:inherit;font-size:14px;font-weight:650;cursor:pointer}
      .fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-actions>button.primary{margin-left:auto;border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-actions>button:disabled{opacity:.55;cursor:default}
      .fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-actions>button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
      @media(max-width:560px){.fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-actions>button{flex:1 1 0;min-width:0;height:46px;padding:0 12px}.fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-actions>button.primary{flex-grow:2}.fm-wizard-inline[data-fm-wizard] .fm-wizard-foot-actions:has(>button:nth-of-type(3))>button.primary{order:1;flex-basis:100%}}
      @media(max-width:860px){.fm-wizard-backdrop{padding:0}.fm-wizard{border-radius:0}.fm-wizard-body{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.fm-wizard-rail{border-right:0;border-bottom:1px solid var(--fm-border,#eaecf0);padding:8px 10px}.fm-wizard-rail-foot{display:none}.fm-wizard-steps{display:flex;overflow-x:auto}.fm-wizard-step{min-width:150px;padding:8px 10px}.fm-wizard-step-status{display:none}.fm-wizard-head{padding-top:calc(8px + var(--fm-window-safe-top,env(safe-area-inset-top,0px)))}.fm-wizard-foot{height:auto;min-height:62px}}
    `;
    document.head.appendChild(style);
  }

  function open(config = {}){
    ensureCss();
    const id = clean(config.id) || 'setup-wizard';
    const host = config.container instanceof Element ? config.container : null;
    const inline = !!host;
    const hostFooter = inline && config.footer instanceof Element ? config.footer : null;
    // Where the step's buttons go: the host's footer, or the wizard's own.
    const actionsEl = () => hostFooter || overlay.querySelector('[data-fm-actions]');
    const workflowKey = inline ? '' : clean(config.workflowKey);
    const state = config.state && typeof config.state === 'object' ? config.state : {};
    const debounceMs = Number(config.autosave?.debounceMs) > 0 ? Number(config.autosave.debounceMs) : 900;
    let lockedOverride = null;
    let closed = false;
    let statusText = clean(config.statusNote);
    let issues = [];
    let saveTimer = null;
    let savePromise = null;
    let saveDirty = false;
    // A step change waiting for the draft save: { target, trigger } (GP-5).
    let pending = null;

    const isLocked = () => {
      if (lockedOverride !== null) return lockedOverride;
      if (typeof config.locked === 'function') return config.locked() === true;
      return config.locked === true;
    };

    const overlay = document.createElement('div');
    overlay.className = inline ? 'fm-wizard-inline' : 'fm-wizard-backdrop';
    overlay.dataset.fmWizard = id;

    /* ---- autosave ---------------------------------------------------- */
    const renderFootNote = () => {
      const note = overlay.querySelector('[data-fm-note]');
      if (note) note.textContent = statusText;
    };
    const runSave = async () => {
      if (typeof config.autosave?.save !== 'function') return true;
      if (savePromise) {
        const prior = await savePromise;
        if (!prior) return false;
        return runSave();
      }
      statusText = 'Saving draft...';
      renderFootNote();
      saveDirty = false;
      savePromise = (async () => {
        try {
          await config.autosave.save(state);
          statusText = 'Autosaved.';
          return true;
        } catch (error) {
          statusText = clean(error?.message) || 'Could not save the draft.';
          return false;
        } finally {
          renderFootNote();
        }
      })();
      try {
        return await savePromise;
      } finally {
        savePromise = null;
      }
    };
    const scheduleSave = () => {
      if (typeof config.autosave?.save !== 'function' || isLocked()) return;
      saveDirty = true;
      statusText = 'Autosave pending...';
      renderFootNote();
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        runSave();
      }, debounceMs);
    };
    const flushSave = async () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (typeof config.autosave?.save !== 'function' || isLocked()) return true;
      if (!saveDirty) {
        if (savePromise) return savePromise;
        return true;
      }
      return runSave();
    };

    /* ---- routing ----------------------------------------------------- */
    const writeStepRoute = (stepId) => {
      if (!workflowKey) return;
      if (window.Portal?.navigation?.applying) return;
      const patch = { workflow: workflowKey, workflow_step: stepId };
      const options = { history:'push', source:`${id}-step`, ownedKeys:['workflow','workflow_step'] };
      if (typeof config.writeRoute === 'function') config.writeRoute(patch, options);
      else window.Portal?.navigation?.write?.(patch, options);
    };
    const clearRoute = () => {
      if (typeof config.closeRoute === 'function') { config.closeRoute(); return; }
      if (!workflowKey) return;
      if (window.Portal?.navigation?.applying) return;
      window.Portal?.navigation?.backOrClose?.(['workflow','workflow_step'], { workflow:'', workflow_step:'' }, { source:`${id}-close` });
    };

    /* ---- steps ------------------------------------------------------- */
    const stepsList = () => {
      const raw = typeof config.steps === 'function' ? config.steps(ctx) : config.steps;
      return Array.isArray(raw) ? raw.filter((step) => step && clean(step.id)) : [];
    };
    const currentIndex = () => {
      const steps = stepsList();
      const index = steps.findIndex((step) => step.id === currentStepId);
      return index >= 0 ? index : 0;
    };

    /* ---- leaving a step ---------------------------------------------- */
    // Shows at once that a step change is under way: the target step and the
    // pressed button spin and nothing else can be pressed (GP-5). render()
    // repaints it if the host refreshes while the save runs.
    const paintPending = () => {
      if (!pending) return;
      overlay.querySelector('.fm-wizard')?.setAttribute('aria-busy', 'true');
      overlay.querySelectorAll('[data-fm-step]').forEach((button) => {
        button.disabled = true;
        if (button.dataset.fmStep !== pending.target) return;
        button.classList.add('pending');
        const num = button.querySelector('.num');
        if (num) num.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i>';
      });
      const actions = actionsEl();
      actions?.querySelectorAll('button').forEach((button) => { button.disabled = true; });
      const trigger = pending.trigger ? actions?.querySelector(pending.trigger) : null;
      if (trigger) {
        trigger.classList.add('fm-wizard-pending');
        const icon = trigger.querySelector('i.fas, i.fa');
        if (icon) icon.className = 'fas fa-spinner fa-spin';
        else trigger.insertAdjacentHTML('beforeend', ' <i class="fas fa-spinner fa-spin" aria-hidden="true"></i>');
      }
    };
    // The footer button that asked for the step change, as a selector that
    // survives a re-render.
    const triggerSelector = (button) => {
      if (!(button instanceof Element) || !(button.closest('[data-fm-actions]') || (hostFooter && hostFooter.contains(button)))) return '';
      if (button.id) return `#${CSS.escape(button.id)}`;
      if (button.hasAttribute('data-fm-next')) return '[data-fm-next]';
      if (button.hasAttribute('data-fm-back')) return '[data-fm-back]';
      return '';
    };
    // Resolves true when the wizard may leave the current step.
    const leaveStep = async (target, trigger, options = {}) => {
      if (options.flush === false || typeof config.autosave?.save !== 'function' || isLocked()) return true;
      if (config.autosave.flushOnStep === false && !options.wait) {
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
        if (saveDirty) void runSave();
        return true;
      }
      if (!saveDirty && !savePromise) return true;
      pending = { target, trigger: triggerSelector(trigger || document.activeElement) };
      paintPending();
      try {
        return await flushSave();
      } finally {
        pending = null;
      }
    };

    const applyStepChange = (stepId, options = {}) => {
      const previous = currentStepId;
      if (typeof config.onBeforeStep === 'function' && overlay.isConnected) {
        try { config.onBeforeStep(previous, stepId, ctx); } catch (error) { console.warn(`FirstMate setup wizard onBeforeStep failed: ${id}`, error); }
      }
      issues = [];
      currentStepId = stepId;
      if (typeof config.onStepChange === 'function') {
        try { config.onStepChange(stepId, previous, ctx); } catch (error) { console.warn(`FirstMate setup wizard onStepChange failed: ${id}`, error); }
      }
      if (options.route !== false) writeStepRoute(stepId);
      render();
    };

    async function goTo(stepId, options = {}){
      if (closed || pending) return;
      const target = clean(stepId);
      if (!stepsList().some((step) => step.id === target)) return;
      if (target === currentStepId) { render(); return; }
      if (!(await leaveStep(target, options.trigger, options))) { render(); return; }
      if (closed) return;
      applyStepChange(target, options);
    }

    async function continueStep(){
      if (closed || pending) return;
      const steps = stepsList();
      const index = currentIndex();
      const step = steps[index] || {};
      issues = typeof step.validate === 'function' ? (step.validate(ctx) || []) : [];
      if (issues.length) { render(); return; }
      const isLast = index >= steps.length - 1;
      // Submitting always waits for the draft.
      if (!(await leaveStep(isLast ? '' : steps[index + 1].id, overlay.querySelector('[data-fm-next]'), { wait: isLast }))) { render(); return; }
      if (closed) return;
      if (isLast) {
        if (isLocked()) return;
        if (typeof config.onSubmit === 'function') await config.onSubmit(ctx);
        return;
      }
      applyStepChange(steps[index + 1].id);
    }

    async function backStep(){
      if (closed || pending) return;
      const steps = stepsList();
      const index = currentIndex();
      if (index <= 0) {
        if (inline && config.backOut) await doClose({ reason:'back' });
        return;
      }
      if (!(await leaveStep(steps[index - 1].id))) { render(); return; }
      if (closed) return;
      applyStepChange(steps[index - 1].id);
    }

    /* ---- close ------------------------------------------------------- */
    async function doClose(options = {}){
      if (closed) return;
      const reason = clean(options.reason) || 'programmatic';
      if (options.force !== true && typeof config.canClose === 'function' && config.canClose(reason) === false) return;
      closed = true;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (typeof config.autosave?.save === 'function' && !isLocked() && options.skipSave !== true && saveDirty) {
        const saved = await runSave();
        if (!saved && options.force !== true) {
          closed = false;
          // Escape/backdrop closes pop the Portal.modals entry before this
          // save gate runs; re-register so the next escape still reaches us.
          const stillRegistered = (window.Portal?.modals?.snapshot?.() || []).some((modal) => modal?.id === id);
          if (modalHandle && !stillRegistered) registerModal();
          return;
        }
      }
      unregisterRoute();
      try { modalHandle?.unregister?.(); } catch (error) {}
      removeFallbackListeners();
      overlay.remove();
      if (hostFooter) hostFooter.innerHTML = '';
      if (options.fromRoute !== true) clearRoute();
      if (typeof config.onClose === 'function') {
        try { config.onClose({ reason, fromRoute: options.fromRoute === true }); } catch (error) { console.warn(`FirstMate setup wizard onClose failed: ${id}`, error); }
      }
    }

    /* ---- ctx + controller -------------------------------------------- */
    const ctx = {
      state,
      root: overlay,
      get stepId(){ return currentStepId; },
      get locked(){ return isLocked(); },
      get issues(){ return issues.slice(); },
      touch: scheduleSave,
      flushAutosave: flushSave,
      refresh: () => render(),
      goTo: (stepId, options) => goTo(stepId, options),
      next: () => continueStep(),
      back: () => backStep(),
      close: (options) => doClose(options || {}),
      setStatus: (text) => { statusText = clean(text); renderFootNote(); },
      setIssues: (list) => { issues = Array.isArray(list) ? list.filter(Boolean) : []; render(); }
    };

    let currentStepId = clean(config.initialStepId);
    if (!stepsList().some((step) => step.id === currentStepId)) currentStepId = stepsList()[0]?.id || '';

    const controller = {
      id,
      el: overlay,
      ctx,
      goTo: (stepId, options) => goTo(stepId, options),
      refresh: () => render(),
      close: (options) => doClose(options || {}),
      setLocked: (value) => { lockedOverride = value === undefined ? true : value === true; render(); },
      getState: () => state,
      back: () => {
        if (closed) return false;
        if (pending) return true;
        if (currentIndex() <= 0 && !(inline && config.backOut)) return false;
        void backStep();
        return true;
      },
      depth: () => closed ? 0 : currentIndex() + (inline && config.backOut ? 1 : 0)
    };

    /* ---- rendering --------------------------------------------------- */
    const defaultStatusLabel = (stepState, active) => {
      if (active) return 'Current step';
      if (stepState === 'done') return 'Complete';
      if (stepState === 'needs-attention') return 'Needs attention';
      return 'Not started';
    };

    function railHtml(steps, activeIndex){
      return steps.map((step, index) => {
        const active = index === activeIndex;
        let info = null;
        try { info = typeof step.status === 'function' ? step.status(ctx) : null; } catch (error) { console.warn(`FirstMate setup wizard step status failed: ${id}`, error); }
        const normalized = info && typeof info === 'object' ? info : { state: clean(info) };
        const stepState = ['done', 'needs-attention'].includes(clean(normalized.state)) ? clean(normalized.state) : '';
        const cls = [active ? 'active' : '', stepState].filter(Boolean).join(' ');
        const label = clean(normalized.label) || defaultStatusLabel(stepState, active);
        const iconClass = clean(normalized.icon) || (stepState === 'done' ? 'fa-check' : '');
        const icon = iconClass ? `<i class="fas ${esc(iconClass)}"></i>` : String(index + 1);
        let navigable = true;
        try { navigable = typeof config.stepNavigable === 'function' ? config.stepNavigable(step.id, ctx) !== false : true; } catch (error) { navigable = true; }
        const disabled = active || !navigable;
        return `<button class="fm-wizard-step ${cls}" type="button" data-fm-step="${esc(step.id)}" ${disabled ? 'disabled' : ''}><span class="fm-wizard-step-title"><span class="num">${icon}</span><strong>${esc(step.label || step.id)}</strong></span><span class="fm-wizard-step-status">${esc(label)}</span></button>`;
      }).join('');
    }

    function defaultFooterHtml(steps, index, step){
      const isLast = index >= steps.length - 1;
      const rawNext = typeof step.nextLabel === 'function' ? step.nextLabel(ctx) : step.nextLabel;
      const nextLabel = clean(rawNext) || (isLast ? (clean(config.submitLabel) || 'Submit') : 'Continue');
      const back = index > 0 || (inline && config.backOut) ? `<button class="fm-wizard-btn" type="button" data-fm-back>${(globalThis.PlatformLanguage?.htmlText("setup-wizard","m_121372231b5699","Back") ?? "Back")}</button>` : '';
      const disabled = isLast && isLocked() ? 'disabled' : '';
      return `${back}<button class="fm-wizard-btn primary" type="button" data-fm-next ${disabled}>${esc(nextLabel)} <i class="fas fa-arrow-right"></i></button>`;
    }

    function render(){
      if (closed) return;
      const steps = stepsList();
      const index = currentIndex();
      if (!steps.length) return;
      if (steps[index].id !== currentStepId) currentStepId = steps[index].id;
      const step = steps[index];
      let railNote = '';
      try { railNote = String((typeof config.railNote === 'function' ? config.railNote(ctx) : config.railNote) ?? ''); } catch (error) { railNote = ''; }
      if (inline) {
        overlay.innerHTML = `
        <div class="fm-wizard fm-wizard-embedded" role="group" aria-label="${String(esc(config.title || (globalThis.PlatformLanguage?.text("setup-wizard","m_b06faf127e1505","Setup") ?? "Setup")))}">
          <div class="fm-wizard-pane"><div data-fm-alerts>${String(issues.length ? `<div class="fm-wizard-issues" role="alert"><i class="fas fa-circle-exclamation"></i><div><strong>${(globalThis.PlatformLanguage?.htmlText("setup-wizard","m_db664f55e13784","Finish this step:") ?? "Finish this step:")}</strong><ul>${issues.map((issue) => `<li>${esc(issue)}</li>`).join('')}</ul></div></div>` : '')}</div><div data-fm-step-body></div></div>
          ${hostFooter ? `<p class="fm-wizard-foot-note fm-wizard-host-note" data-fm-note>${String(esc(statusText))}</p>` : `<footer class="fm-wizard-foot"><span class="fm-wizard-foot-note" data-fm-note>${String(esc(statusText))}</span><div class="fm-wizard-foot-actions" data-fm-actions></div></footer>`}
        </div>`;
        try { config.onTitle?.(clean(step.label || step.id), ctx); } catch (error) { console.warn(`FirstMate setup wizard onTitle failed: ${id}`, error); }
      } else overlay.innerHTML = `
        <div class="fm-wizard" role="dialog" aria-modal="true" aria-label="${String(esc(config.title || (globalThis.PlatformLanguage?.text("setup-wizard","m_b06faf127e1505","Setup") ?? "Setup")))}">
          <header class="fm-wizard-head">
            <span class="fm-wizard-badge"><i class="fas ${String(esc(clean(config.icon) || 'fa-wand-magic-sparkles'))}" aria-hidden="true"></i><span>${String(esc(step.label || step.id))}</span></span>
            <button class="fm-wizard-close" type="button" data-fm-close aria-label="${(globalThis.PlatformLanguage?.htmlText("setup-wizard","m_3742924668fb10","Close") ?? "Close")}" title="${(globalThis.PlatformLanguage?.htmlText("setup-wizard","m_3742924668fb10","Close") ?? "Close")}"><span aria-hidden="true">&times;</span></button>
          </header>
          <div class="fm-wizard-body">
            <aside class="fm-wizard-rail"><div class="fm-wizard-steps">${String(railHtml(steps, index))}</div>${String(railNote ? `<div class="fm-wizard-rail-foot">${railNote}</div>` : '')}</aside>
            <section class="fm-wizard-main"><div class="fm-wizard-pane"><div data-fm-alerts>${String(issues.length ? `<div class="fm-wizard-issues" role="alert"><i class="fas fa-circle-exclamation"></i><div><strong>${(globalThis.PlatformLanguage?.htmlText("setup-wizard","m_db664f55e13784","Finish this step:") ?? "Finish this step:")}</strong><ul>${issues.map((issue) => `<li>${esc(issue)}</li>`).join('')}</ul></div></div>` : '')}</div><div data-fm-step-body></div></div></section>
          </div>
          <footer class="fm-wizard-foot"><span class="fm-wizard-foot-note" data-fm-note>${String(esc(statusText))}</span><div class="fm-wizard-foot-actions" data-fm-actions></div></footer>
        </div>`;
      const body = overlay.querySelector('[data-fm-step-body]');
      try {
        if (typeof step.render === 'function') step.render(body, ctx);
      } catch (error) {
        console.warn(`FirstMate setup wizard step render failed: ${id}`, error);
        body.innerHTML = `<p style="color:#b42318;font-size:11px;font-weight:800">${esc(error?.message || 'This step could not be displayed.')}</p>`;
      }
      const actions = actionsEl();
      if (hostFooter) actions.innerHTML = '';
      if (typeof step.renderFooter === 'function') {
        try { step.renderFooter(actions, ctx); } catch (error) { console.warn(`FirstMate setup wizard footer render failed: ${id}`, error); }
      } else {
        actions.innerHTML = defaultFooterHtml(steps, index, step);
        actions.querySelector('[data-fm-back]')?.addEventListener('click', () => backStep());
        actions.querySelector('[data-fm-next]')?.addEventListener('click', () => continueStep());
      }
      overlay.querySelector('[data-fm-close]')?.addEventListener('click', () => doClose({ reason:'button' }));
      overlay.querySelectorAll('[data-fm-step]').forEach((button) => button.addEventListener('click', () => {
        const target = clean(button.dataset.fmStep);
        if (target && target !== currentStepId) goTo(target, { trigger: button });
      }));
      // Where the steps are one scrolling row (a phone), the current one is in view.
      const rail = overlay.querySelector('.fm-wizard-steps'), current = rail?.querySelector('.fm-wizard-step.active');
      if (rail && current && rail.scrollWidth > rail.clientWidth) rail.scrollLeft = Math.max(0, current.offsetLeft - rail.offsetLeft - 12);
      paintPending();
    }

    /* ---- modal + route registration ----------------------------------- */
    (host || document.body).appendChild(overlay);
    render();

    let modalHandle = null;
    const registerModal = () => {
      // Inline, the page that holds it owns Escape and closing.
      if (inline) return;
      modalHandle = window.Portal?.modals?.register?.(overlay, {
        id,
        closeOnEscape: config.closeOnEscape !== false,
        closeOnBackdrop: config.closeOnBackdrop !== false,
        closePredicate: (reason) => {
          if (typeof config.canClose === 'function' && config.canClose(reason) === false) return false;
          return true;
        },
        onClose: (reason) => { void doClose({ reason }); }
      }) || null;
    };
    registerModal();

    // Standalone fallback (no Portal.modals): still honor escape + backdrop.
    let fallbackKeydown = null;
    let fallbackBackdrop = null;
    if (!modalHandle && !inline) {
      if (config.closeOnEscape !== false) {
        fallbackKeydown = (event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return;
          event.preventDefault();
          void doClose({ reason:'escape' });
        };
        document.addEventListener('keydown', fallbackKeydown, true);
      }
      if (config.closeOnBackdrop !== false) {
        fallbackBackdrop = (event) => {
          if (event.target === overlay) void doClose({ reason:'backdrop' });
        };
        overlay.addEventListener('click', fallbackBackdrop);
      }
    }
    const removeFallbackListeners = () => {
      if (fallbackKeydown) document.removeEventListener('keydown', fallbackKeydown, true);
      if (fallbackBackdrop) overlay.removeEventListener('click', fallbackBackdrop);
      fallbackKeydown = null;
      fallbackBackdrop = null;
    };

    let unregisterRoute = () => {};
    if (workflowKey && window.Portal?.navigation?.registerHandler) {
      unregisterRoute = window.Portal.navigation.registerHandler(`${id}-workflow`, {
        priority: 500,
        apply: (route) => {
          if (closed) return;
          let scoped = true;
          if (typeof config.routeMatch === 'function') {
            try { scoped = config.routeMatch(route) !== false; } catch (error) { scoped = true; }
          }
          if (clean(route?.workflow) !== workflowKey || !scoped) {
            if (overlay.isConnected) void doClose({ fromRoute:true, reason:'route' });
            return;
          }
          const stepId = clean(route?.workflow_step);
          if (stepId && stepId !== currentStepId && stepsList().some((step) => step.id === stepId)) {
            applyStepChange(stepId, { route:false });
          }
        }
      }) || (() => {});
    }

    writeStepRoute(currentStepId);
    return controller;
  }

  window.FirstMateSetupWizard = { open };
})();

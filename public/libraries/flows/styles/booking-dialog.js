/* libraries/flows/styles/booking-dialog.js
 * The `booking_dialog` style (GP-325, docs/architecture/flows.md "Styles"): the New appointment pop-up. It draws
 * everything around the booking flow's blocks, exactly as the pop-up looked before it was a flow (its look is
 * appointment-booking/booking.css, which the host loads):
 *
 *   - the <dialog> (#fm-booking-dialog), its head (the flow's name, the head actions a block asks for, ×);
 *   - `layout: steps` (phones): the progress (each step whose `presentation.progress` names it; a step with
 *     `presentation.progress_of` counts as that one), one step at a time in the stage with the slide, the status line,
 *     and the footer (Previous, the step's own actions, Next / its submit / Done);
 *   - `layout: page` (wider screens): every step the flow shows on the page (`presentation.page`) at once, each in a
 *     panel headed by its progress name and icon (`presentation.icon`), in two columns: the steps whose
 *     `presentation.column` is `main` on the right (the time), the rest on the left; the footer carries what the
 *     booking is so far (`summary(html)`) beside the primary, and `done(html)` replaces the panels with what was made;
 *   - sheets over the dialog (`sheet()`: the Advanced settings, a new appointment type) with the scrim;
 *   - the phone's back control (Portal.navigation.steps): an open sheet first, then Previous, then closing.
 *
 * Blocks never draw navigation: the host says what the footer shows with `nav(state)`.
 *
 *   frame = style.mount(null, { flow, params: { layout, progress, transition }, handlers: { next, back, jump, close, action } })
 *   frame.add(stepEl, { step })                    // puts a step in the stage (steps) or the form (page), hidden
 *   frame.show(stepEl, { step, direction, focus }) // shows it, with the slide
 *   frame.nav({ prev, actions: [{ id, label, icon }], primary: { kind: 'next'|'submit'|'finish', label, disabled },
 *               progress: { current, states: { <id>: 'done'|'current'|'todo' }, enabled: { <id>: bool } }, done, busy, behind })
 *   frame.status(text)                             // the line above the footer
 *   frame.summary(html)                            // page: the footer's line of what is chosen so far
 *   frame.done(html)                               // page: the panels give way to what was made
 *   frame.headAction({ id, label, icon, controls, onPress }) -> { button, expanded(bool), hidden(bool) }
 *   frame.sheet({ id, title, done | cancel, className, hint, save }) -> { body, status, saveButton, open(), close(), isOpen() }
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerStyle) return;
  const { esc } = F.util;
  const clean = (value) => String(value ?? '').trim();
  const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const PAGE_CSS = `#fm-booking-dialog .fm-booking-footer [hidden]{display:none!important}
#fm-booking-dialog .fm-booking-block{display:contents}`;

  F.registerStyle('booking_dialog', {
    css: PAGE_CSS,
    mount(_host, ctx){
      const flow = ctx.flow || {}, params = ctx.params || {}, handlers = ctx.handlers || {};
      const stepped = params.layout === 'steps';
      const motion = () => params.transition !== 'none' && !reduceMotion();
      const steps = Array.isArray(flow.steps) ? flow.steps : [];
      const presentation = (step) => step?.presentation && typeof step.presentation === 'object' ? step.presentation : {};
      // The progress: steps that name themselves in it, in the flow's order (the host leaves out steps it skips).
      const outline = (ctx.outline || steps.filter((step) => presentation(step).progress).map((step) => step.id))
        .map((id) => steps.find((step) => step.id === id)).filter(Boolean);
      const title = esc(flow.name || '');
      const faIcon = (name, fallback) => /^fa-[a-z0-9-]+$/.test(String(name || '')) ? name : fallback;
      const PAGE_ICONS = { type: 'fa-shapes', project: 'fa-house', when: 'fa-clock' };
      const dialog = document.createElement('dialog');
      dialog.id = 'fm-booking-dialog';
      dialog.setAttribute('aria-labelledby', 'fm-booking-title');
      dialog.dataset.flowStyle = 'booking_dialog';
      if (stepped) dialog.classList.add('fm-booking-steps');
      const footer = `<footer class="fm-booking-footer"><button type="button" class="fm-booking-nav" data-prev aria-label="Previous"${stepped ? '' : ' hidden'}><span class="fm-booking-arrow back" aria-hidden="true"></span><span>Previous</span></button><span data-actions hidden></span><button type="button" class="fm-booking-nav primary" data-next${stepped ? '' : ' hidden'}><span>Next</span><span class="fm-booking-arrow" aria-hidden="true"></span></button><button type="submit" class="fm-booking-nav primary" data-create hidden disabled>Create event</button><button type="button" class="fm-booking-nav primary" data-finish hidden>Done</button></footer>`;
      dialog.innerHTML = stepped
        ? `<div class="fm-booking-head"><h2 id="fm-booking-title">${title}</h2><span data-head-actions></span><button type="button" data-close aria-label="Close appointment booking">×</button></div>
${params.progress === 'hidden' ? '' : `<ol class="fm-booking-progress" aria-label="Steps">${outline.map((step) => `<li data-progress="${esc(step.id)}"><button type="button" data-goto="${esc(step.id)}"><span>${esc(presentation(step).progress)}</span></button></li>`).join('')}</ol>`}
<form class="fm-booking-form" novalidate><div class="fm-booking-stage" data-stage></div><div role="status" data-status></div>${footer}</form>
<div class="fm-booking-scrim" data-sheet-scrim hidden></div>`
        : `<div class="fm-booking-head"><span class="fm-booking-badge" aria-hidden="true"><i class="fas ${faIcon(flow.icon, 'fa-calendar-plus')}"></i></span><h2 id="fm-booking-title">${title}</h2><span data-head-actions></span><button type="button" data-close aria-label="Close appointment booking" title="Close">×</button></div>
<form class="fm-booking-form fm-booking-page" novalidate><div class="fm-booking-columns" data-stage><div class="fm-booking-col side" data-col="side"></div><div class="fm-booking-col main" data-col="main"></div></div><div class="fm-booking-made" data-made hidden></div>${footer.replace('<footer class="fm-booking-footer">', '<footer class="fm-booking-footer"><div class="fm-booking-bar" data-summary-bar></div><div role="status" data-status></div>')}</form>
<div class="fm-booking-scrim" data-sheet-scrim hidden></div>`;
      // The head's actions sit before × as the Advanced button always did (no wrapper box of their own).
      const headActions = dialog.querySelector('[data-head-actions]');
      headActions.style.display = 'contents';
      const $ = (selector) => dialog.querySelector(selector);
      const stage = $('[data-stage]'), statusEl = $('[data-status]'), form = $('form'), scrim = $('[data-sheet-scrim]');
      const summaryBar = $('[data-summary-bar]'), made = $('[data-made]');
      const pageSteps = stepped ? [] : steps.filter((step) => presentation(step).page === true);
      const mainColumn = (step) => presentation(step).column ? presentation(step).column === 'main' : step.id === pageSteps[pageSteps.length - 1]?.id;
      const prev = $('[data-prev]'), next = $('[data-next]'), create = $('[data-create]'), finish = $('[data-finish]'), actionsEl = $('[data-actions]');
      actionsEl.style.display = 'contents';
      const sheets = [];
      let shown = null, openedSheet = null, sheetTimer = 0, last = {}, backHistory = null, closed = false;
      const heads = [];

      document.body.append(dialog);
      dialog.showModal();

      function sectionFor(stepEl, step){
        const box = stepEl.closest('[data-step]');
        if (box) return box;
        const p = presentation(step);
        if (!stepped) {
          const wrap = document.createElement('section');
          wrap.className = 'fm-booking-panel'; wrap.dataset.pageStep = step.id; wrap.dataset.step = step.id;
          const label = clean(p.progress) || clean(step.title);
          const heading = `fm-booking-panel-${step.id}`;
          if (label) { wrap.setAttribute('aria-labelledby', heading); wrap.innerHTML = `<h3 class="fm-booking-panel-head" id="${esc(heading)}" tabindex="-1"><i class="fas ${faIcon(p.icon, PAGE_ICONS[step.id] || 'fa-circle')}" aria-hidden="true"></i><span>${esc(label)}</span></h3>`; }
          wrap.append(stepEl);
          $(`[data-col="${mainColumn(step) ? 'main' : 'side'}"]`).append(wrap);
          return wrap;
        }
        const section = document.createElement('section');
        section.className = `fm-booking-step${p.done ? ' fm-booking-done' : ''}`;
        section.dataset.step = step.id; section.hidden = true;
        const heading = `fm-booking-step-${step.id}`;
        if (!p.done) section.setAttribute('aria-labelledby', heading);
        section.innerHTML = `${p.done ? '<div class="fm-booking-check" aria-hidden="true"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-16"/></svg></div>' : ''}<h3${p.done ? '' : ` id="${esc(heading)}"`} tabindex="-1">${esc(step.title || '')}</h3>${step.subtitle ? `<p class="fm-booking-hint">${esc(step.subtitle)}</p>` : ''}`;
        section.append(stepEl);
        stage.append(section);
        return section;
      }

      function syncBack(){
        if (!dialog.open || closed) return;
        backHistory?.depth((Number(last.behind) || 0) + 1 + (openedSheet ? 1 : 0));
      }
      if (stepped) backHistory = window.Portal?.navigation?.steps?.({ onBack: (count) => {
        for (let n = 0; n < count && dialog.open; n += 1) {
          if (openedSheet) closeSheet(openedSheet);
          else if (last.busy) break;
          else if (last.done || !last.prev?.visible) handlers.close?.();
          else handlers.back?.();
        }
        syncBack();
      } }) || null;

      const onClick = (event) => {
        const goto = event.target.closest('[data-goto]');
        if (goto && dialog.contains(goto) && !goto.disabled) { handlers.jump?.(goto.dataset.goto); return; }
        if (event.target.closest('[data-close]')) { handlers.close?.(); return; }
        if (event.target.closest('[data-prev]')) { handlers.back?.(); return; }
        if (event.target.closest('[data-next]')) { handlers.next?.(); return; }
        if (event.target.closest('[data-finish]')) { handlers.close?.(); return; }
        const action = event.target.closest('[data-action]');
        if (action && actionsEl.contains(action)) handlers.action?.(action.dataset.action);
      };
      dialog.addEventListener('click', onClick);
      form.addEventListener('submit', (event) => { event.preventDefault(); if (!create.hidden && !create.disabled) handlers.next?.(); });
      dialog.addEventListener('cancel', (event) => {
        if (last.busy) event.preventDefault();
        else if (openedSheet) { event.preventDefault(); closeSheet(openedSheet); }
        else if (handlers.closing?.() === false) event.preventDefault();
      });
      scrim?.addEventListener('click', () => { if (openedSheet) closeSheet(openedSheet); });

      function closeSheet(sheet, { focus = true } = {}){
        if (openedSheet !== sheet || sheet.busy) return;
        openedSheet = null;
        scrim.classList.remove('open'); sheet.el.classList.remove('open');
        form.inert = false; $('.fm-booking-head').inert = false;
        heads.forEach((head) => head.controls === sheet.el.id && head.button.setAttribute('aria-expanded', 'false'));
        sheetTimer = setTimeout(() => { scrim.hidden = true; sheet.el.hidden = true; }, motion() ? 280 : 0);
        syncBack();
        sheet.onClose?.({ focus });
      }

      return {
        dialog, surfaceEl: dialog, autofocus: false,
        get stepped(){ return stepped; },
        add(stepEl, info){ sectionFor(stepEl, info.step); },
        /** Puts a step on screen: the one before slides out the way it came (steps); a page shows every step at once. */
        show(stepEl, info){
          const to = sectionFor(stepEl, info.step);
          if (!stepped) { to.hidden = false; shown = to; return; }
          const from = shown;
          shown = to;
          if (from && from !== to) {
            const forward = info.direction !== 'back';
            if (!motion()) from.hidden = true;
            else {
              from.classList.remove('fm-step-in-forward', 'fm-step-in-back');
              from.classList.add('fm-step-leaving', forward ? 'fm-step-out-forward' : 'fm-step-out-back'); from.inert = true;
              setTimeout(() => { from.classList.remove('fm-step-leaving', 'fm-step-out-forward', 'fm-step-out-back'); from.inert = false; if (shown !== from) from.hidden = true; }, 260);
            }
            to.hidden = false; to.inert = false; to.classList.remove('fm-step-leaving', 'fm-step-out-forward', 'fm-step-out-back', 'fm-step-in-forward', 'fm-step-in-back');
            if (motion()) { void to.offsetWidth; to.classList.add(forward ? 'fm-step-in-forward' : 'fm-step-in-back'); }
          } else to.hidden = false;
          stage.scrollTop = 0;
          if (info.focus !== false) to.querySelector('h3')?.focus({ preventScroll: true });
        },
        /** The footer, the progress and the head actions for where the run is. */
        nav(state = {}){
          last = state;
          const busy = !!state.busy, primary = state.primary || {};
          if (stepped) {
            prev.style.visibility = state.prev?.visible && !state.done ? '' : 'hidden';
            prev.disabled = busy;
          }
          const actions = state.done ? [] : (state.actions || []);
          const key = JSON.stringify(actions.map((action) => [action.id, action.label, action.icon]));
          if (actionsEl.dataset.key !== key) {
            actionsEl.dataset.key = key;
            actionsEl.innerHTML = actions.map((action) => `<button type="button" class="fm-booking-nav new" data-action="${esc(action.id)}" data-${esc(action.id)}>${action.icon === 'plus' ? '<span class="fm-booking-plus" aria-hidden="true"></span>' : ''}<span>${esc(action.label)}</span></button>`).join('');
          }
          actionsEl.hidden = !actions.length;
          actionsEl.querySelectorAll('[data-action]').forEach((button) => { button.disabled = busy; });
          next.hidden = !stepped || primary.kind !== 'next';
          next.disabled = busy || !!primary.disabled;
          if (primary.kind === 'next' && primary.label) next.querySelector('span').textContent = primary.label;
          create.hidden = primary.kind !== 'submit';
          create.disabled = busy || !!primary.disabled;
          if (primary.kind === 'submit' && primary.label) create.textContent = primary.label;
          finish.hidden = primary.kind !== 'finish';
          if (primary.kind === 'finish' && primary.label) finish.textContent = primary.label;
          heads.forEach((head) => { head.button.hidden = !!state.done || head.hiddenByBlock; head.button.disabled = busy && head.disableWhenBusy; });
          const progress = $('.fm-booking-progress');
          if (progress) {
            progress.hidden = !!state.done;
            const order = outline.map((step) => step.id), index = order.indexOf(state.progress?.current);
            dialog.style.setProperty('--fm-booking-progress', String(order.length > 1 ? Math.max(0, index) / (order.length - 1) : 1));
            progress.querySelectorAll('[data-progress]').forEach((item) => {
              const id = item.dataset.progress, position = order.indexOf(id);
              item.dataset.state = position < index ? 'done' : position === index ? 'current' : 'todo';
              const button = item.querySelector('button');
              if (position === index) button.setAttribute('aria-current', 'step'); else button.removeAttribute('aria-current');
              button.disabled = busy || position === index || state.progress?.enabled?.[id] !== true;
            });
          }
          syncBack();
        },
        status(text){ statusEl.textContent = text || ''; },
        summary(html){ if (summaryBar && summaryBar.dataset.html !== html) { summaryBar.dataset.html = html; summaryBar.innerHTML = html || ''; } },
        /** Page: what was made in place of the panels, with the check. */
        done(html){
          if (!made) return;
          stage.hidden = true; if (summaryBar) summaryBar.hidden = true;
          made.innerHTML = `<div class="fm-booking-check" aria-hidden="true"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-16"/></svg></div>${html || ''}`;
          made.hidden = false;
        },
        get statusText(){ return statusEl.textContent; },
        /** A button in the head, before ×: a block's own control that is not navigation (Advanced). */
        headAction(spec){
          const button = document.createElement('button');
          button.type = 'button'; button.className = spec.className || 'fm-booking-advanced';
          button.dataset[spec.data || 'headAction'] = spec.id || '';
          if (spec.controls) { button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-controls', spec.controls); button.setAttribute('aria-expanded', 'false'); }
          button.innerHTML = `${spec.icon === 'sliders' ? '<span class="fm-booking-sliders" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}${esc(spec.label)}`;
          headActions.append(button);
          const head = { button, controls: spec.controls || '', hiddenByBlock: false, disableWhenBusy: !!spec.disableWhenBusy };
          heads.push(head);
          button.addEventListener('click', () => spec.onPress?.());
          return { button, hidden(value){ head.hiddenByBlock = !!value; button.hidden = !!value || !!last.done; }, disabled(value){ button.disabled = !!value; } };
        },
        /** A sheet over the dialog: its head (title and Done or Cancel), a body for a block and, with `save`, a footer. */
        sheet(spec){
          const el = document.createElement('section');
          el.className = `fm-booking-sheet${spec.className ? ` ${spec.className}` : ''}`;
          el.id = spec.id; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', `${spec.id}-title`); el.hidden = true;
          const titleId = spec.titleId || `${spec.id}-title`;
          el.setAttribute('aria-labelledby', titleId);
          el.innerHTML = `<div class="fm-booking-sheet-grip" aria-hidden="true"></div><div class="fm-booking-sheet-head"><h3 id="${esc(titleId)}" tabindex="-1">${esc(spec.title)}</h3>${spec.cancel ? `<button type="button" data-type-cancel>${esc(spec.cancel)}</button>` : `<button type="button" data-sheet-done>${esc(spec.done || 'Done')}</button>`}</div><div class="fm-booking-sheet-body">${spec.hint ? `<p class="fm-booking-hint">${esc(spec.hint)}</p>` : ''}<div data-sheet-slot></div></div>${spec.save ? `<footer class="fm-booking-type-foot"><div role="status" data-type-status></div><button type="button" class="fm-booking-nav primary" data-type-save>${esc(spec.save)}</button></footer>` : ''}`;
          dialog.append(el);
          const sheet = { el, busy: false, onClose: spec.onClose };
          sheets.push(sheet);
          el.querySelector('[data-sheet-done],[data-type-cancel]').addEventListener('click', () => closeSheet(sheet));
          if (spec.save) el.querySelector('[data-type-save]').addEventListener('click', () => spec.onSave?.());
          return {
            el, body: el.querySelector('[data-sheet-slot]'), scroller: el.querySelector('.fm-booking-sheet-body'),
            status: el.querySelector('[data-type-status]'), saveButton: el.querySelector('[data-type-save]'),
            isOpen: () => openedSheet === sheet,
            busy(value){ sheet.busy = !!value; },
            open(){
              clearTimeout(sheetTimer);
              sheets.forEach((other) => { if (other !== sheet) { other.el.classList.remove('open'); other.el.hidden = true; } });
              openedSheet = sheet; scrim.hidden = false; el.hidden = false;
              heads.forEach((head) => head.controls && head.button.setAttribute('aria-expanded', String(head.controls === el.id)));
              form.inert = true; $('.fm-booking-head').inert = true;
              requestAnimationFrame(() => { scrim.classList.add('open'); el.classList.add('open'); });
              el.querySelector('.fm-booking-sheet-body').scrollTop = 0;
              el.querySelector('h3')?.focus({ preventScroll: true });
              syncBack();
            },
            close: (options) => closeSheet(sheet, options)
          };
        },
        title(text){ const h = $('#fm-booking-title'); if (h) h.textContent = text; },
        agent(){ return null; },
        close(){ if (dialog.open) dialog.close(); },
        destroy(){
          if (closed) return;
          closed = true; clearTimeout(sheetTimer);
          backHistory?.release(); backHistory = null;
          dialog.removeEventListener('click', onClick);
        }
      };
    }
  });
})();

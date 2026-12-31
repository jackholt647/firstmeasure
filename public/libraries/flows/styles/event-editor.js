/* libraries/flows/styles/event-editor.js
 * The `event_editor` style (docs/architecture/flows.md, "The appointment editor"): the window an appointment opens in
 * on the calendar, the flow `schedule_event`. It draws everything around the editor's blocks (its look is Scheduling's
 * `scheduling.css`, `.dash-event-*` and `.dash-ev-*`):
 *
 *   - the window (`.dash-event-popover`, role dialog); the host places it beside the item, or hands it to the
 *     calendar's bottom tray on a phone;
 *   - its head (`.dash-event-pop-head`): the steps whose `presentation.region` is `head` and ×;
 *   - the other steps under it, one page of rows;
 *   - the parts that say nothing yet, as chips (`more`): one tap brings that part;
 *   - the footer (`.dash-event-pop-actions`): the item's own actions as icons, and Save.
 *
 * Blocks never draw navigation: the host says what the head and footer show with `nav(state)`.
 *
 *   frame = style.mount(null, { flow, label, handlers: { close, next, action, more } })
 *   frame.add(stepEl, { step })    // in the head (presentation.region: head) or the body, in the flow's order
 *   frame.show()                   // every step is on the page
 *   frame.nav({ close: { label }, more: [{ id, label, icon }], actions: [{ id, label, icon, tone }], primary: { label, disabled } | null })
 *   frame.status(text)             // unused: the editor's notices are a block's
 *   frame.destroy()
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerStyle) return;
  const { esc } = F.util;
  const clean = (value) => String(value ?? '').trim();

  F.registerStyle('event_editor', {
    // Each block box stays out of the layout, so the editor's parts are the window's own rows.
    // The head is a grid: the title, ×, then the rest; `order` keeps × beside the title whatever the parts.
    css: '.dash-event-popover .fm-event-part,.dash-event-leaving .fm-event-part{display:contents}'
      + '.dash-event-pop-head>.fm-event-part>*{order:2}.dash-event-pop-head>.fm-event-part>.dash-event-title-input{order:0}.dash-event-pop-head>.dash-event-close{order:1}',
    mount(_container, ctx){
      const handlers = ctx.handlers || {};
      const pop = document.createElement('div');
      pop.className = 'dash-event-popover';
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', clean(ctx.label) || clean(ctx.flow?.name) || 'Event');
      pop.innerHTML = '<div class="dash-event-pop-head"><button type="button" class="dash-event-close" data-event-cancel><i class="fas fa-xmark"></i></button></div><div class="dash-ev-more" data-flow-more hidden></div><div class="dash-event-pop-actions" data-fm-toast-above data-flow-footer><span data-flow-actions></span></div>';
      const head = pop.firstElementChild, close = head.querySelector('[data-event-cancel]');
      const footer = pop.querySelector('[data-flow-footer]'), actions = footer.querySelector('[data-flow-actions]'), more = pop.querySelector('[data-flow-more]');
      close.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); handlers.close?.(); });
      more.addEventListener('click', (event) => { const chip = event.target.closest('[data-flow-part]'); if (chip) handlers.more?.(chip.dataset.flowPart); });
      footer.addEventListener('click', (event) => {
        const button = event.target.closest('button');
        if (!button || button.disabled) return;
        if (button.hasAttribute('data-event-save')) { handlers.next?.(); return; }
        const id = button.dataset.flowAction;
        if (id) handlers.action?.(id, button);
      });
      // The head's first row is the title and ×: × follows the first step put in the head.
      let headFilled = false;
      return {
        dialog: pop, root: pop,
        add(el, { step } = {}){
          el.classList.add('fm-event-part');
          if (step?.id) el.dataset.step = step.id;
          if (step?.presentation?.region === 'head') {
            if (!headFilled) { head.insertBefore(el, close); headFilled = true; }
            else head.append(el);
          } else pop.insertBefore(el, more);
        },
        show(){},
        nav(state = {}){
          if (state.close) { const label = clean(state.close.label); close.setAttribute('aria-label', label); close.title = clean(state.close.title) || label; }
          more.innerHTML = (state.more || []).map((part) => `<button type="button" class="dash-ev-chip-btn" data-flow-part="${esc(clean(part.id))}"><i class="fas ${esc(part.icon)}" aria-hidden="true"></i>${esc(clean(part.label))}</button>`).join('');
          more.hidden = !more.innerHTML;
          // The item's own actions keep their editor attributes (data-event-<id>), which its tests and tours name.
          actions.innerHTML = (state.actions || []).map((action) => {
            const id = clean(action.id), label = esc(clean(action.label));
            return `<button type="button" class="dash-ev-icon-btn${action.tone === 'danger' ? ' is-danger' : ''}" data-flow-action="${esc(id)}" data-event-${esc(id)} aria-label="${label}" title="${label}"><i class="fas ${esc(action.icon)}" aria-hidden="true"></i></button>`;
          }).join('');
          footer.hidden = !actions.innerHTML && !state.primary;
          const primary = state.primary;
          let save = footer.querySelector('[data-event-save]');
          if (!primary) { save?.remove(); return; }
          if (!save) { save = document.createElement('button'); save.type = 'button'; save.className = 'dash-event-save'; save.setAttribute('data-event-save', ''); footer.append(save); }
          save.textContent = clean(primary.label) || 'Save';
          save.disabled = !!primary.disabled;
        },
        status(){},
        destroy(){ pop.remove(); }
      };
    }
  });
})();

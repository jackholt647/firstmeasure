/* libraries/flows/styles/stage.js
 * The `stage` style (docs/architecture/flows.md, "Layouts"): a flow's steps as cards on the stage (../stage.js). What a
 * call plays unless its script says otherwise. Data: the `flow_style` entry `stage`; parameters `layout` (cards, pages,
 * long, focus) and `say_label` (whether a call's lines carry the "Say" mark).
 *
 * The step a run is on is live; the ones it came through read back with what was answered and take a person back when
 * clicked, and the ones ahead show what is coming (`info.trail`, `info.ahead`). In `long` every known step is live
 * (`whole`), and the player leaves them one after another on Finish.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerStyle) return;
  const { esc, L } = F.util;
  const S = () => window.FirstMateStage;
  const fine = () => !!window.matchMedia?.('(hover:hover) and (pointer:fine)').matches;
  F.registerStyle('stage', {
    css: `.fmf[data-style=stage]{gap:0;color:inherit;font-size:15px}
.fmf[data-style=stage] .fmf-blocks{gap:15px}
.fmf[data-style=stage] :is(.fmf-say:empty){display:none}
.fmf[data-style=stage] .fmf-say{background:none;border-left:0;border-radius:0;padding:0;font-size:16px;font-weight:500;line-height:1.55;color:var(--fm-text-2,#344054);overflow-wrap:anywhere}
.fmf[data-style=stage] .fmf-say::before{content:none}
.fmf[data-style=stage][data-kind=call] .fmf-say{font-size:17px;font-weight:600;color:var(--fm-text,#101828);border-left:3px solid var(--primary,#d93025);padding-left:14px}
.fmf[data-style=stage][data-kind=call]:not([data-plain]) .fmf-say::before{content:attr(data-say);display:block;margin:0 0 3px;font-size:10.5px;font-weight:900;letter-spacing:.07em;text-transform:uppercase;color:var(--primary-readable,var(--primary,#d93025))}
.fmf[data-style=stage] .fmf-say-heading{margin:2px 0 0;font-size:16.5px;font-weight:850;line-height:1.35}
.fmf[data-style=stage] .fmf-say-image{display:block;max-height:340px;border-radius:13px;object-fit:cover}
.fmf[data-style=stage] .fmf-note{gap:9px;padding:10px 13px;border-radius:12px;background:var(--fm-surface-2,#f8fafc);font-size:13.5px;font-weight:600;color:var(--fm-text-3,#667085)}
.fmf[data-style=stage] :is(.fmf-field>label,.fmf-field>.fmf-label,.fmf-tiles>.fmf-label,.fmf-group>h4){font-size:14px;font-weight:800;line-height:1.35;color:var(--fm-text-2,#344054)}
.fmf[data-style=stage] .fmf-field{gap:7px}
.fmf[data-style=stage] .fmf-field :is(input,textarea,select){min-height:46px;padding:10px 13px;border:1.5px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;font-size:15px;color:var(--fm-text,#101828);background:var(--fm-surface,#fff)}
.fmf[data-style=stage] .fmf-options,.fmf[data-style=stage] .fmf-choice .fmf-options{display:flex;flex-wrap:wrap;gap:9px}
.fmf[data-style=stage] .fmf-field .fmf-option{min-height:44px;max-width:100%;padding:9px 17px;border:1.5px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font-size:14.5px;font-weight:750;line-height:1.3;text-align:left;overflow-wrap:anywhere;transition:background .16s,border-color .16s,color .16s,transform .12s,box-shadow .16s}
@media (hover:hover){.fmf[data-style=stage] .fmf-field .fmf-option:hover{border-color:var(--primary,#d93025);box-shadow:0 3px 10px rgba(16,24,40,.08)}}
.fmf[data-style=stage] .fmf-field .fmf-option:active{transform:scale(.98)}
.fmf[data-style=stage] .fmf-field .fmf-option[aria-pressed=true]{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmf[data-style=stage] :is(.fmf-option,input,textarea,select):focus-visible{outline:3px solid rgba(var(--primary-rgb,217,48,37),.28);outline-offset:1px;box-shadow:none}
.fms[data-layout=focus] .fmf[data-style=stage] .fmf-say{font-size:23px;line-height:1.42;font-weight:650;color:var(--fm-text,#101828)}
.fms[data-layout=focus] .fmf[data-style=stage] :is(.fmf-field>label,.fmf-field>.fmf-label){font-size:19px;line-height:1.35;color:var(--fm-text,#101828)}
.fms[data-layout=focus] .fmf[data-style=stage] .fmf-field{gap:13px}
.fms[data-layout=focus] .fmf[data-style=stage] .fmf-field :is(input,textarea,.fmf-option){min-height:52px;font-size:16px}
.fmf[data-style=stage].fms-over{align-items:flex-start;gap:12px}.fms-over>.fms-foot{width:100%;margin-top:8px}.fms-over>.fms-foot>.primary{margin-left:auto}
.fms-over p{margin:0;font-size:15px;font-weight:600;color:var(--fm-text-2,#344054);line-height:1.5}
.fms-win{position:fixed;inset:0;z-index:2147483300;display:grid;place-items:center;background:rgba(16,24,40,.45);padding:16px}
.fms-win-shell{width:min(860px,100%);height:min(820px,calc(100dvh - 32px));display:flex;flex-direction:column;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);border-radius:20px;box-shadow:0 24px 60px rgba(16,24,40,.3);overflow:hidden}
.fms-win-top{flex:none;display:flex;align-items:center;gap:11px;padding:12px 12px 12px 18px;border-bottom:1px solid var(--fm-border,#e4e7ec)}
.fms-win-top>i{color:var(--primary-readable,var(--primary,#d93025))}
.fms-win-top strong{flex:1;min-width:0;font-size:15.5px;font-weight:850;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fms-win-top button{width:40px;height:40px;border:0;border-radius:11px;background:transparent;color:var(--fm-text-3,#667085);font-size:16px;cursor:pointer}
.fms-win-top button:hover{background:var(--fm-hover,#f2f4f7)}
.fms-win-body{flex:1;min-height:0;position:relative}
@media (max-width:640px){.fms-win{padding:0;align-items:end}.fms-win-shell{height:94dvh;border-radius:20px 20px 0 0}}`,
    /** The window a flow on the stage plays in: its name, a close button, and the stage filling the rest. */
    window(options){
      const modal = document.createElement('div');
      modal.className = 'fms-win'; modal.dataset.flow = options.flowId;
      modal.innerHTML = `<div class="fms-win-shell" role="dialog" aria-modal="true" aria-label="${esc(options.label)}"><div class="fms-win-top"><i class="fas ${esc(options.icon || 'fa-diagram-project')}" aria-hidden="true"></i><strong data-title>${esc(options.label)}</strong><button type="button" data-close aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div><div class="fms-win-body" data-flow-mount></div></div>`;
      document.body.appendChild(modal);
      const remove = () => { options.onClose?.(); modal.remove(); };
      const handle = window.Portal?.modals?.register?.(modal, { id: `flow-${options.flowId}`, closeOnBackdrop: false, onClose: remove });
      const close = () => (handle?.close ? handle.close('close') : remove());
      modal.querySelector('[data-close]').addEventListener('click', close);
      if (!handle) modal.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
      return { modal, shell: modal.querySelector('.fms-win-shell'), body: modal.querySelector('.fms-win-body'), close };
    },
    /** The stage itself, loaded with the style. */
    needs: ['stage.js'],
    mount(host, ctx){
      const layout = S().LAYOUTS.includes(ctx.params?.layout) ? ctx.params.layout : 'cards', kind = ctx.kind === 'call' ? 'call' : 'workflow';
      const plain = ctx.params?.say_label === false, focus = layout === 'focus', whole = layout === 'long';
      host.replaceChildren();
      const deck = S().deck(host, { layout, kind, onPick: (id) => { if (info?.ahead?.some((step) => step.id === id)) ctx.handlers.next(); else ctx.handlers.jump(id); } });
      deck.root.toggleAttribute('data-plain', plain);
      if (ctx.window?.shell && ctx.flow?.name) { const title = ctx.window.shell.querySelector('[data-title]'); if (title) title.textContent = ctx.flow.name; }
      let info = null, foot = null, state = null, groups = [], at = 0, problem = '', fromEnd = false, first = true, cardsNow = null, shownCards = [];
      const read = new Map();
      /** A step as it reads: kept while its words and answers are the same, so nothing is drawn again for nothing. */
      function readCard(step, done){
        const answers = info.answers || {};
        // A line that waits for an answer is not known yet on a card ahead; on one behind it goes by what was answered.
        const lines = (step.blocks || []).filter((block) => !block.live_when || (done && window.FirstMateConditions?.evaluate(block.live_when, { answers })));
        const html = `${step.title ? `<h3 class="fms-title">${esc(step.title)}</h3>` : ''}<div class="fms-lines" ${lines.some((block) => block.width) ? 'data-rows' : ''}>${lines.map((block) => { const line = S().blockHtml(block, answers[block.key], done); return line && block.width ? `<div data-width="${esc(block.width)}">${line}</div>` : line; }).join('')}</div>`;
        let entry = read.get(step.id);
        if (!entry || entry.html !== html) { const el = document.createElement('div'); el.innerHTML = html; const lines = el.querySelector('.fms-lines'); if (!lines.childElementCount) lines.remove(); entry = { html, el }; read.set(step.id, entry); }
        return entry.el;
      }
      function liveCard(step, stepEl){
        const el = document.createElement('div');
        el.className = 'fmf'; el.dataset.style = 'stage'; el.dataset.kind = ctx.kind; el.dataset.surface = ctx.surface; el.dataset.step = step.id; el.toggleAttribute('data-plain', plain);
        el.innerHTML = `${step.title ? `<h3 class="fms-title">${esc(step.title)}</h3>` : ''}${step.subtitle ? `<p class="fms-say">${esc(step.subtitle)}</p>` : ''}`;
        stepEl.classList.add('fmf-blocks'); el.append(stepEl);
        return el;
      }
      const footEl = () => { const el = document.createElement('div'); el.className = 'fms-foot'; el.addEventListener('click', press); return el; };
      function press(event){
        const button = event.target.closest('button'); if (!button || button.disabled) return;
        if (button.dataset.act === 'next') next();
        else if (button.dataset.act === 'back') back();
        else if (button.dataset.act === 'restart') ctx.handlers.restart();
        else if (button.dataset.act === 'action') state?.actions?.find((action) => String(action.id) === button.dataset.id)?.press?.();
        else if (button.dataset.act === 'end') ctx.handlers.button(button.dataset.button, button.dataset.target);
      }
      /** One question at a time: the lines before a question come with it. */
      function group(){
        if (!focus || !info?.body) return;
        const boxes = [...info.body.children].filter((box) => !box.hidden); groups = []; let current = [];
        for (const box of boxes) { current.push(box); if (!['say', 'note', 'outcome', 'buttons'].includes(box.dataset.kind || 'say')) { groups.push(current); current = []; } }
        if (current.some((box) => box.childElementCount)) groups.push(current);
        at = fromEnd ? Math.max(0, groups.length - 1) : Math.min(at, Math.max(0, groups.length - 1));
        paintGroup();
      }
      function paintGroup(){ groups.forEach((boxes, index) => boxes.forEach((box) => box.toggleAttribute('data-later', index !== at))); }
      function turn(way){
        at += way; problem = ''; paintGroup(); draw();
        if (!window.matchMedia?.('(prefers-reduced-motion:reduce)').matches) info.body.animate?.([{ opacity: 0, transform: `translateX(${way * 34}px)` }, { opacity: 1, transform: 'none' }], { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' });
        if (fine()) groups[at]?.map((box) => box.querySelector('input,textarea')).find(Boolean)?.focus({ preventScroll: true });
      }
      function next(){
        const missing = info?.missing?.() || [];
        if (focus && at < groups.length - 1) {
          if (groups[at].some((box) => missing.includes(box))) { problem = L('st_answer_first', 'Answer this to go on.'); return draw(); }
          return turn(1);
        }
        // What still needs an answer comes into view, on whichever card it is.
        if (missing.length) { problem = L('st_answer_first', 'Answer this to go on.'); draw(); if (!focus) { deck.reveal(missing[0]); missing[0].querySelector('input,textarea,button')?.focus({ preventScroll: true }); } return; }
        problem = ''; ctx.handlers.next();
      }
      function back(){ if (focus && at > 0) return turn(-1); fromEnd = focus; ctx.handlers.back(); }
      function draw(){
        if (!foot || !state) return;
        const wait = info?.sole && !info.answered?.() && !state.end, error = problem || state.error, canBack = state.canBack || (focus && at > 0 && !state.end);
        const button = (act, label, look, extra = '') => `<button type="button" class="fms-btn ${look}" data-act="${act}" ${extra}>${label}</button>`;
        let html = '';
        if (state.previewEnd) {
          const outcome = state.previewEnd.outcome;
          html = `${outcome ? `<span class="fms-flag" style="background:${esc(outcome.color)}"><i class="fas fa-flag-checkered" aria-hidden="true"></i>${esc(outcome.label)}</span>` : `<span class="fms-flag">${esc(L('st_the_end', 'The end'))}</span>`}${button('restart', `<i class="fas fa-rotate-left" aria-hidden="true"></i>${esc(L('start_over', 'Start over'))}`, 'fms-push')}`;
        } else {
          const last = whole ? info?.lastAhead : info?.last;
          html = `${error ? `<p class="fms-err" role="alert">${esc(error)}</p>` : ''}${canBack ? button('back', `<i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('back', 'Back'))}`, 'quiet') : ''}`
            + (state.actions || []).map((action) => button('action', `${action.icon ? `<i class="fas ${esc(action.icon)}" aria-hidden="true"></i>` : ''}${esc(action.label)}`, '', `data-id="${esc(action.id)}" ${action.enabled ? '' : 'disabled'}`)).join('')
            + (state.end ? state.end.map((entry, index) => button('end', esc(entry.label || L(entry.kind, entry.kind)), index ? '' : 'primary fms-push', `data-button="${esc(entry.kind)}" data-target="${esc(entry.target || '')}"`)).join('')
              : state.canNext === false || (wait && !(focus && at < groups.length - 1)) ? '' : button('next', state.busy ? esc(state.nextLabel) : last && !(focus && at < groups.length - 1) ? `${esc(L('finish', 'Finish'))}<i class="fas fa-check" aria-hidden="true"></i>` : `${esc(L('continue', 'Continue'))}<i class="fas ${layout === 'cards' ? 'fa-arrow-down' : 'fa-arrow-right'}" aria-hidden="true"></i>`, 'primary fms-push', state.busy ? 'disabled' : ''));
        }
        if (foot._html !== html) { foot._html = html; foot.innerHTML = html; }
      }
      // One question at a time: picking the only thing asked is the answer, so it moves on.
      const onPickOne = (event) => {
        const option = event.target.closest?.('.fmf-option');
        if (!focus || !option || option.dataset.multi === 'true' || info?.sole || option.getAttribute('aria-pressed') !== 'true' || at >= groups.length - 1 || !groups[at]?.some((box) => box.contains(option))) return;
        const held = at; setTimeout(() => { if (at === held) next(); }, 220);
      };
      host.addEventListener('click', onPickOne);
      const settle = () => { if (!first && fine() && layout !== 'long') info?.body?.querySelector('.fmf-b:not([data-later]) :is(input,textarea)')?.focus({ preventScroll: true }); first = false; };
      return {
        whole, keeps: true, autofocus: false,
        show(stepEl, given){
          const same = info?.step?.id === given.step.id; info = { ...given, body: stepEl }; problem = '';
          if (!same) at = 0;
          foot = footEl(); state = null; groups = [];
          const trail = (given.trail || []).map((step) => ({ id: step.id, title: step.title, state: 'done', pick: true, el: readCard(step, true) }));
          const live = [{ step: given.step, el: stepEl }, ...(whole ? given.live || [] : [])].map(({ step, el }) => ({ id: step.id, title: step.title, state: step.id === given.step.id ? 'now' : 'next', el: liveCard(step, el) }));
          const on = new Set(live.map((card) => card.id));
          const ahead = (given.ahead || []).filter((step) => !on.has(step.id)).map((step, index) => ({ id: step.id, title: step.title, state: 'next', pick: !index && !given.sole, el: readCard(step, false) }));
          info.lastAhead = given.lastAhead;
          live[live.length - 1].el.append(foot);
          // Past a question that decides the way: where its first answer leads, to be seen coming, gone once another is given.
          const likely = (given.likely || []).map((step) => ({ id: step.id, title: step.title, state: 'next', maybe: true, el: readCard(step, false) }));
          cardsNow = () => { const by = given.likelyBy, picked = by && given.answer?.(by.key); return [...trail, ...live, ...ahead, ...(picked && picked !== by.answer ? [] : likely)].map((card, index) => ({ ...card, n: index + 1 })); };
          // A redraw of the same step keeps its place; the questions are mounted into the card right after this.
          queueMicrotask(() => { if (!info || info.body !== stepEl) return; group(); draw(); deck.set(shownCards = cardsNow(), { now: given.step.id, still: same || first, from: given.direction === 'back' ? 'end' : '' }); fromEnd = false; settle(); });
        },
        nav(next){ state = next; draw(); },
        /** Lines came or went with an answer: one question at a time counts again. */
        changed(){
          const next = cardsNow?.(); if (next && info?.body && next.length !== shownCards.length) deck.set(shownCards = next, { now: info.step.id, still: true, hold: true });
          if (focus) { group(); draw(); } else deck.fit();
        },
        done(given){
          info = { ...(info || {}), ...given, body: null }; state = null;
          const steps = [...(given.trail || []), ...(given.step && !(given.trail || []).some((step) => step.id === given.step.id) ? [given.step] : [])], el = document.createElement('div');
          el.className = 'fmf fms-over'; el.dataset.style = 'stage'; el.dataset.done = '';
          el.innerHTML = `${given.outcome ? `<span class="fms-flag" style="background:${esc(given.outcome.color || '#667085')}"><i class="fas fa-flag-checkered" aria-hidden="true"></i>${esc(given.outcome.label)}</span>` : ''}<p>${esc(given.test ? L('test_done', 'Test run finished. Nothing was saved.') : L('done', 'Done. Everything is saved.'))}</p>`;
          foot = footEl(); el.append(foot);
          foot.innerHTML = [given.contact && ['open_contact', L('open_contact', 'Open contact')], given.project && ['open_project', L('open_project', 'Open project')], ['close', L('close', 'Close')]].filter(Boolean).map(([id, label], index, all) => `<button type="button" class="fms-btn ${index === all.length - 1 ? 'primary' : ''}" data-act="end" data-button="${id}">${esc(label)}</button>`).join('');
          deck.set([...steps.map((step, index) => ({ id: step.id, title: step.title, state: 'done', n: index + 1, el: readCard(step, true) })), { id: '__done', title: '', state: 'now', n: steps.length + 1, el }], { now: '__done' });
        },
        title(){}, agent(){ return null; },
        get root(){ return deck.root; },
        destroy(){ host.removeEventListener('click', onPickOne); deck.destroy(); }
      };
    }
  });
})();

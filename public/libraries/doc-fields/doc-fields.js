/* public/libraries/doc-fields/doc-fields.js
 *
 * What a filled-in value in a template is, in plain words, and choosing another (docs/architecture/document-variables.md).
 * Two pieces a host puts in its own tray: mountDetails (where a value comes from, step by step, how it is written, what
 * prints when it is empty) and mountPicker (search everything a template can print). The words come from the server
 * (documents/variables); a formula, key or path is never shown. Each choice is handed back at once; the host keeps undo.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FirstMateDocFields = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const t = (key, fallback, values) => root.PlatformLanguage?.text?.('documents', key, fallback, values) ?? fallback.replace(/\{(\w+)\}/g, (_all, name) => String(values?.[name] ?? ''));
  const ACCENT = 'var(--primary-readable,var(--primary,#175cd3))', MUTED = 'var(--fm-text-3,#667085)', LINE = 'var(--fm-border,#e4e7ec)', EDGE = 'var(--fm-border-strong,#d0d5dd)', CARD = 'var(--fm-surface,#fff)', HOVER = 'var(--fm-hover,rgba(16,24,40,.05))';
  const CSS = `
.fmdf{container:fmdf/inline-size;display:flex;flex-direction:column;gap:16px;min-width:0;color:var(--fm-text,#101828);font-size:13px;line-height:1.4}
.fmdf *{box-sizing:border-box}
.fmdf button,.fmdf input{font:inherit;color:inherit}
.fmdf button:not(:disabled),.fmdf-opt{cursor:pointer}
.fmdf :is(button,input):focus-visible{outline:2px solid ${ACCENT};outline-offset:1px}
.fmdf-body{display:flex;flex-direction:column;gap:18px;min-width:0}
.fmdf.busy .fmdf-body{opacity:.6;pointer-events:none;transition:opacity .16s .12s}
.fmdf-head{display:flex;flex-direction:column;gap:3px;min-width:0}
.fmdf-title{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:0;font-size:16px;font-weight:700;line-height:1.25;overflow-wrap:anywhere}
.fmdf-from{margin:0;color:${MUTED};overflow-wrap:anywhere}
.fmdf-mark{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708);font-size:11px;font-weight:700;line-height:1.5;white-space:nowrap}
.fmdf-sample{align-self:flex-start;max-width:100%;margin-top:7px;padding:7px 11px;border:1px solid ${LINE};border-radius:9px;background:var(--fm-surface-2,#f8fafc);font-weight:600;overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
.fmdf-back{display:inline-flex;align-items:center;gap:7px;align-self:flex-start;max-width:100%;min-height:30px;margin:-4px 0 -8px -8px;padding:0 8px;border:0;border-radius:8px;background:transparent;font-weight:600}
.fmdf .fmdf-back{color:${MUTED}}
.fmdf-back:hover{background:${HOVER}}
.fmdf-steps{display:flex;flex-direction:column;margin:0;padding:0;list-style:none}
.fmdf-step{position:relative;padding-left:18px}
.fmdf-step::before{content:"";position:absolute;left:1px;top:19px;z-index:1;width:9px;height:9px;border:2px solid ${EDGE};border-radius:50%;background:${CARD}}
.fmdf-step:last-child::before{border-color:${ACCENT};background:${ACCENT}}
.fmdf-step:not(:last-child)::after{content:"";position:absolute;left:5px;top:27px;bottom:-19px;width:1px;background:${EDGE}}
.fmdf-row{display:flex;align-items:center;gap:10px;width:100%;min-height:46px;padding:5px 10px;border:0;border-radius:10px;background:transparent;text-align:left}
button.fmdf-row:hover,button.fmdf-row[aria-expanded=true]{background:${HOVER}}
.fmdf-words{display:flex;flex-direction:column;flex:1 1 auto;min-width:0}
.fmdf-label{color:${MUTED};font-size:11.5px;line-height:1.35}
.fmdf-value{font-weight:600;overflow-wrap:anywhere}
.fmdf-go{flex:none;color:var(--fm-text-4,#98a2b3);font-size:11px;transition:transform .16s ease}
[aria-expanded=true]>.fmdf-go{transform:rotate(180deg)}
.fmdf-choices,.fmdf-parts{border:1px solid ${LINE};border-radius:12px;background:${CARD};overflow:hidden}
.fmdf-choices{margin:4px 0 8px}
.fmdf-parts{padding:4px}
.fmdf-filter{padding:8px 8px 4px}
.fmdf-list{max-height:min(340px,52vh);padding:4px;overflow:auto;overscroll-behavior:contain}
.fmdf-opt{display:grid;grid-template-columns:14px minmax(0,1fr) auto;align-items:center;gap:2px 8px;width:100%;min-height:38px;padding:6px 10px 6px 8px;border:0;border-radius:8px;background:transparent;text-align:left}
.fmdf-opt.on,button.fmdf-opt:hover{background:${HOVER}}
.fmdf-opt[aria-selected=true]{font-weight:700}
.fmdf-opt>i{color:${ACCENT};font-size:11px}
.fmdf-opt-name{min-width:0;overflow-wrap:anywhere}
.fmdf-opt-name small{display:block;color:${MUTED};font-size:11.5px;font-weight:400}
.fmdf-opt-sample{max-width:45cqi;overflow:hidden;color:${MUTED};font-weight:400;text-overflow:ellipsis;white-space:nowrap}
.fmdf-h{margin:0 0 7px;color:var(--fm-text-2,#344054);font-size:12px;font-weight:700}
.fmdf-chips{display:flex;flex-wrap:wrap;gap:6px}
.fmdf-chip{max-width:100%;min-height:34px;padding:5px 12px;border:1px solid ${EDGE};border-radius:10px;background:${CARD};font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmdf-chip:hover{border-color:${ACCENT}}
.fmdf .fmdf-chip[aria-pressed=true]{border-color:${ACCENT};background:var(--fm-brand-soft,rgba(23,92,211,.1));color:${ACCENT}}
.fmdf-input{width:100%;min-width:0;height:38px;padding:0 11px;border:1px solid ${EDGE};border-radius:10px;background:${CARD}}
.fmdf-input::placeholder{color:${MUTED};opacity:1}
.fmdf-note{display:block;margin:0 0 6px;color:${MUTED};font-size:12px}
.fmdf-fields{display:flex;flex-direction:column;gap:10px}
.fmdf-fields label{display:flex;flex-direction:column;gap:4px}
.fmdf-foot,.fmdf-ask{display:flex;flex-wrap:wrap;gap:8px}
.fmdf-ask{flex-wrap:nowrap}
.fmdf-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:38px;padding:0 14px;border:1px solid ${EDGE};border-radius:10px;background:${CARD};font-weight:600;white-space:nowrap}
.fmdf-btn:hover{background:var(--fm-surface-2,#f8fafc)}
.fmdf .fmdf-btn.primary{border-color:transparent;background:var(--primary,#175cd3);color:var(--on-primary,#fff)}
.fmdf-btn i{color:${MUTED};font-size:12px}
.fmdf-err{margin:0;padding:9px 11px;border-radius:10px;background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
.fmdf-pick{flex:1 1 auto;gap:0;min-height:0}
.fmdf-search{position:relative;flex:none;padding-bottom:8px}
.fmdf-search i{position:absolute;left:13px;top:13px;color:${MUTED};font-size:13px;pointer-events:none}
.fmdf-search .fmdf-input{height:40px;padding-left:36px}
.fmdf-results{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain}
.fmdf-box{padding:10px;border:1px solid ${LINE};border-radius:12px;background:${CARD}}
.fmdf-box .fmdf-results{max-height:min(440px,56vh)}
.fmdf-group{position:sticky;top:0;z-index:1;margin:0;padding:9px 8px 5px;background:var(--fmdf-ground,${CARD});color:${MUTED};font-size:11.5px;font-weight:700}
.fmdf-pick .fmdf-opt{grid-template-columns:minmax(0,1fr) auto}
.fmdf-empty{margin:0;padding:22px 8px;color:${MUTED};text-align:center}
.fmdf-wait{display:flex;flex-direction:column;gap:10px}
.fmdf-wait span{height:14px;border-radius:6px;background:var(--fm-surface-3,#f2f4f7)}
.fmdf-wait span:first-child{width:55%;height:20px}.fmdf-wait span:last-child{width:75%}
@container fmdf (max-width:250px){.fmdf-opt{grid-template-columns:14px minmax(0,1fr)}.fmdf-pick .fmdf-opt{grid-template-columns:minmax(0,1fr)}.fmdf-opt-sample{grid-column:2;max-width:100%;font-size:12px}.fmdf-pick .fmdf-opt-sample{grid-column:1}.fmdf-foot .fmdf-btn{flex:1 1 100%}.fmdf-ask{flex-wrap:wrap}}
@media (pointer:coarse){.fmdf-opt{min-height:46px}.fmdf-chip,.fmdf-btn,.fmdf-back{min-height:44px}.fmdf-input,.fmdf-search .fmdf-input{height:44px;font-size:16px}.fmdf-search i{top:15px}}
@media (prefers-reduced-motion:reduce){.fmdf *{transition:none!important}}
`;
  function styles() {
    if (document.getElementById('fmdf-css')) return;
    const style = document.createElement('style');
    style.id = 'fmdf-css';
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  const el = (tag, attrs, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat(3)) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  };
  const icon = (name, more) => el('i', { class: `fas fa-${name}${more ? ` ${more}` : ''}`, 'aria-hidden': 'true' });
  const message = (error) => String(error?.message || '') || t('var_failed', 'That did not work. Try again.');

  // ---- The server ----

  const call = (orgId, what, body) => root.DocumentsAPI.templates.variables(orgId, what, body);
  const place = (options) => ({ document_type: options.documentType || 'generic', context: options.context || {} });
  const told = new Map();
  /** What some values are, for tooltips and chips. Asked once per value and place. */
  async function describe(options) {
    const at = JSON.stringify([options.orgId, place(options)]), key = (expr) => `${at}\n${expr}`;
    const missing = [...new Set(options.exprs)].filter((expr) => !told.has(key(expr)));
    for (let from = 0; from < missing.length; from += 200) {
      const exprs = missing.slice(from, from + 200), answer = call(options.orgId, 'describe', { ...place(options), exprs });
      exprs.forEach((expr, index) => told.set(key(expr), answer.then((result) => result.variables[index])));
      answer.catch(() => exprs.forEach((expr) => told.delete(key(expr))));
    }
    const answers = options.exprs.map((expr) => told.get(key(expr)));
    while (told.size > 1200) told.delete(told.keys().next().value);
    return Promise.all(answers);
  }

  const badge = () => el('span', { class: 'fmdf-mark', title: t('var_internal_tip', 'The customer sees this document, and this is for your company only') }, icon('eye-slash'), t('var_internal', 'Company only'));
  const sampleTip = () => t('var_sample_tip', 'What it shows on the sample job');
  const waiting = () => el('div', { class: 'fmdf-wait', 'aria-busy': 'true', 'aria-label': t('var_loading', 'Loading') }, el('span'), el('span'), el('span'));
  const failed = (error, again) => el('div', { class: 'fmdf-fields' }, el('p', { class: 'fmdf-err', role: 'alert' }, message(error)), el('button', { class: 'fmdf-btn', type: 'button', onclick: again }, t('var_again', 'Try again')));
  let serial = 0;
  /** The colour behind the host, for headings that stay in place while their list scrolls under them. */
  const ground = (node) => { for (let at = node; at; at = at.parentElement) { const color = getComputedStyle(at).backgroundColor; if (color && color !== 'transparent' && !/,\s*0\)$/.test(color)) return color; } return ''; };

  // ---- The picker ----

  /** Search everything a template can print here. Arrow keys, Enter and Escape work from the search box. */
  function mountPicker(host, options) {
    styles();
    const id = `fmdf-${++serial}`;
    let settings = { accepts: 'text', ...options }, groups = null, shown = [], active = 0, gone = false, asked = 0;
    const input = el('input', { class: 'fmdf-input', type: 'search', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': `${id}-list`, 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false', placeholder: t('var_search', 'Search'), 'aria-label': t('var_search_label', 'Search what can be filled in') });
    const results = el('div', { class: 'fmdf-results', id: `${id}-list`, role: 'listbox', 'aria-label': t('var_results', 'Values') });
    const box = el('div', { class: 'fmdf fmdf-pick' }, el('div', { class: 'fmdf-search' }, icon('magnifying-glass'), input), results);
    input.value = settings.query || '';
    host.replaceChildren(box);
    const behind = ground(host);
    if (behind) box.style.setProperty('--fmdf-ground', behind);

    const mark = (next, scroll) => {
      const rows = results.querySelectorAll('[role=option]');
      rows[active]?.classList.remove('on');
      active = Math.max(0, Math.min(next, rows.length - 1));
      const row = rows[active];
      if (!row) return input.removeAttribute('aria-activedescendant');
      row.classList.add('on');
      input.setAttribute('aria-activedescendant', row.id);
      if (scroll) { if (active === 0) results.scrollTop = 0; else row.scrollIntoView({ block: 'nearest' }); }
    };
    const choose = (item) => { if (item) settings.onPick?.({ expr: item.expr, definition_patch: item.definition_patch || null, title: item.title }); };
    const draw = () => {
      if (gone || !groups) return;
      const found = root.FMVariableBlocks.search(groups, input.value);
      shown = found.flatMap((group) => group.items);
      let at = 0;
      results.replaceChildren(...(shown.length ? found.map((group) => el('div', { role: 'group', 'aria-label': group.label }, el('p', { class: 'fmdf-group' }, group.label), group.items.map((item) => {
        const index = at++;
        return el('div', { class: 'fmdf-opt', role: 'option', id: `${id}-${index}`, 'aria-selected': 'false', title: item.hint, onclick: () => choose(item), onpointermove: () => { if (index !== active) mark(index); } },
          el('span', { class: 'fmdf-opt-name' }, item.title, item.internal ? [' ', badge()] : null), item.sample ? el('span', { class: 'fmdf-opt-sample', title: sampleTip() }, item.sample) : null);
      }))) : [el('p', { class: 'fmdf-empty' }, t('var_none', 'Nothing found'))]));
      results.scrollTop = 0;
      mark(0);
    };
    const load = async () => {
      const turn = ++asked;
      if (!groups) results.replaceChildren(waiting());
      try {
        const answer = await call(settings.orgId, 'list', { ...place(settings), accepts: settings.accepts });
        if (gone || turn !== asked) return;
        groups = answer.groups;
        draw();
      } catch (error) { if (!gone && turn === asked) results.replaceChildren(failed(error, load)); }
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', (event) => {
      const jump = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[event.key];
      if (jump) { event.preventDefault(); mark(active + jump, true); }
      else if (event.key === 'Enter') { event.preventDefault(); choose(shown[active]); }
      else if (event.key === 'Escape') {
        // The first Escape clears the search, the next one closes.
        event.preventDefault(); event.stopPropagation();
        if (input.value) { input.value = ''; draw(); } else settings.onClose?.();
      }
    });
    const key = () => JSON.stringify([settings.orgId, place(settings), settings.accepts]);
    return {
      ready: load(),
      focus: () => input.focus({ preventScroll: true }),
      update(next) { const before = key(); settings = { ...settings, ...next }; return key() === before ? Promise.resolve() : load(); },
      destroy() { gone = true; box.remove(); }
    };
  }

  // ---- The details ----

  /** One value: what it is, the steps to it, how it is written, what prints when there is nothing. */
  function mountDetails(host, options) {
    styles();
    const id = `fmdf-${++serial}`;
    let settings = { canEdit: true, accepts: 'text', ...options }, whole = null, value = null, trail = [], open = '', asking = '', problem = '', gone = false, turn = 0, picker = null;
    const body = el('div', { class: 'fmdf-body' }), box = el('div', { class: 'fmdf' }, body);
    host.replaceChildren(box);
    // Where the open part is inside the whole value: "" is all of it.
    const at = () => trail.length ? trail[trail.length - 1] : '';
    const inside = (part) => [at(), part].filter(Boolean).join('.');

    const load = async () => {
      const mine = ++turn;
      if (!value) body.replaceChildren(waiting());
      try {
        const answer = await call(settings.orgId, 'describe', { ...place(settings), exprs: [settings.expr], at: at() });
        if (gone || mine !== turn) return;
        value = answer.variables[0];
        if (!trail.length) whole = value;
        problem = '';
        draw();
      } catch (error) {
        if (gone || mine !== turn) return;
        if (value) { problem = message(error); draw(); } else body.replaceChildren(failed(error, load));
      }
    };
    const change = async (what, focus) => {
      const mine = ++turn;
      box.classList.add('busy');
      try {
        const answer = await call(settings.orgId, 'change', { ...place(settings), expr: settings.expr, change: { at: at(), ...what } });
        if (gone || mine !== turn) return;
        const changed = answer.expr !== settings.expr || !!answer.definition_patch;
        settings.expr = answer.expr;
        if (answer.definition_patch) settings.context = root.FMVariableBlocks.applyPatch(settings.context || {}, answer.definition_patch);
        whole = answer.variable;
        // A change to the words inside an open part is described from the part itself.
        if (trail.length && (what.at ?? at()) !== at()) { load(); } else { value = trail.length && answer.part ? answer.part : answer.variable; open = ''; problem = ''; draw(focus); }
        if (changed) settings.onChange?.({ expr: answer.expr, definition_patch: answer.definition_patch || null, title: answer.variable.title });
      } catch (error) {
        if (!gone && mine === turn) { problem = message(error); draw(focus); }
      } finally { if (mine === turn || gone) box.classList.remove('busy'); }
    };
    const replaceWith = ({ expr, definition_patch: patch, title }) => {
      settings.expr = expr; trail = []; value = null; asking = ''; open = '';
      if (patch) settings.context = root.FMVariableBlocks.applyPatch(settings.context || {}, patch);
      settings.onChange?.({ expr, definition_patch: patch || null, title });
      load();
    };
    const toggle = (step) => {
      const was = open;
      open = step;
      draw(`[data-step="${step || was}"]`);
      if (step) body.querySelector(`#${id}-choices [aria-selected=true]`)?.scrollIntoView({ block: 'nearest' });
    };

    const optionList = (step) => {
      const list = el('div', { class: 'fmdf-list', role: 'listbox', 'aria-label': step.label });
      const rows = (query) => {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean), kept = step.choices.filter((choice) => words.every((word) => choice.label.toLowerCase().includes(word))), first = kept.find((choice) => choice.selected) || kept[0];
        list.replaceChildren(...(kept.length ? kept.map((choice) => el('button', { class: 'fmdf-opt', type: 'button', role: 'option', 'data-choice': choice.id, 'aria-selected': String(choice.selected), tabindex: choice === first ? '0' : '-1', onclick: () => choice.selected ? toggle('') : change({ step: step.id, choice: choice.id }, `[data-step="${step.id}"]`) },
          choice.selected ? icon('check') : el('i'), el('span', { class: 'fmdf-opt-name' }, choice.label, choice.internal ? [' ', badge()] : null, choice.hint ? el('small', null, choice.hint) : null), choice.sample ? el('span', { class: 'fmdf-opt-sample', title: sampleTip() }, choice.sample) : null)) : [el('p', { class: 'fmdf-empty' }, t('var_none', 'Nothing found'))]));
      };
      rows('');
      list.addEventListener('keydown', (event) => {
        const move = { ArrowDown: 1, ArrowUp: -1 }[event.key], all = [...list.querySelectorAll('[role=option]')];
        if (!move) return;
        event.preventDefault();
        all[Math.max(0, Math.min(all.length - 1, all.indexOf(document.activeElement) + move))]?.focus();
      });
      const filter = step.choices.length > 9 ? el('div', { class: 'fmdf-filter' }, el('input', { class: 'fmdf-input', type: 'search', placeholder: t('var_search', 'Search'), 'aria-label': t('var_search', 'Search'), oninput: (event) => rows(event.target.value), onkeydown: (event) => { if (event.key === 'ArrowDown') { event.preventDefault(); list.querySelector('[role=option]')?.focus(); } } })) : null;
      return el('div', { class: 'fmdf-choices', id: `${id}-choices`, onkeydown: (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); toggle(''); } } }, filter, list);
    };
    const steps = () => value.steps.length ? el('ol', { class: 'fmdf-steps', 'aria-label': t('var_steps', 'Where it comes from') }, value.steps.map((step) => {
      const can = settings.canEdit && step.choices.length > 1, words = el('span', { class: 'fmdf-words' }, el('span', { class: 'fmdf-label' }, step.label), el('span', { class: 'fmdf-value' }, step.value));
      return el('li', { class: 'fmdf-step' }, can
        ? el('button', { class: 'fmdf-row', type: 'button', 'data-step': step.id, 'aria-expanded': String(open === step.id), title: step.hint, onclick: () => toggle(open === step.id ? '' : step.id) }, words, icon('chevron-down', 'fmdf-go'))
        : el('div', { class: 'fmdf-row', title: step.hint }, words), open === step.id ? optionList(step) : null);
    })) : null;
    const heading = (words, tip) => el('h4', { class: 'fmdf-h', title: tip }, words);
    const formats = () => value.format && settings.canEdit ? el('section', null, heading(t('var_written', 'Written as')), el('div', { class: 'fmdf-chips' }, value.format.choices.map((choice) =>
      el('button', { class: 'fmdf-chip', type: 'button', 'data-format': choice.id, 'aria-pressed': String(choice.selected), title: choice.label, 'aria-label': choice.label, onclick: () => choice.selected || change({ format: choice.id }, `[data-format="${choice.id}"]`) }, choice.sample || choice.label)))) : null;
    const field = (key, start, label, send) => {
      const input = el('input', { class: 'fmdf-input', type: 'text', 'data-field': key, placeholder: t('var_blank', 'Nothing'), 'aria-label': label, disabled: !settings.canEdit, maxlength: '400' });
      input.value = start;
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } });
      input.addEventListener('change', () => send(input.value));
      return input;
    };
    const empty = () => value.empty && !value.hidden ? el('section', null, heading(t('var_empty', 'When empty'), t('var_empty_tip', 'What prints when a job has nothing here')),
      value.empty.instead.length ? el('span', { class: 'fmdf-note' }, t('var_instead', '{first} first, then:', { first: value.empty.instead.join(', ') })) : null,
      field('empty', value.empty.text || '', t('var_empty', 'When empty'), (text) => change({ empty: text }))) : null;
    const texts = () => value.texts.length ? el('section', null, heading(t('var_words', 'Words it prints')), el('div', { class: 'fmdf-fields' }, value.texts.map((text) =>
      el('label', null, text.label === 'Words' ? null : el('span', { class: 'fmdf-label' }, text.label), field(`text-${text.at}`, text.text, text.label, (words) => change({ at: inside(text.at), text: words })))))) : null;
    const parts = () => value.parts.length ? el('section', null, heading(t('var_made_of', 'Made of')), el('div', { class: 'fmdf-parts' }, value.parts.map((part) => {
      const words = [el('span', { class: 'fmdf-words' }, el('span', { class: 'fmdf-value' }, part.title)), part.sample ? el('span', { class: 'fmdf-opt-sample', title: sampleTip() }, part.sample) : null];
      return part.at
        ? el('button', { class: 'fmdf-row', type: 'button', 'data-part': part.at, onclick: () => { trail.push(inside(part.at)); open = ''; asking = ''; load().then(() => body.querySelector('.fmdf-back')?.focus({ preventScroll: true })); } }, words, icon('chevron-right', 'fmdf-go'))
        : el('div', { class: 'fmdf-row' }, words);
    }))) : null;
    const back = () => { trail.pop(); open = ''; if (trail.length) { value = null; load(); } else { value = whole; draw(); } };

    const footer = () => {
      if (!settings.canEdit || trail.length) return null;
      if (asking === 'text') {
        // The person types the words, starting from the value's name: what the sample job shows never becomes template text.
        const input = el('input', { class: 'fmdf-input', type: 'text', 'data-field': 'words', 'aria-label': t('var_words_h', 'Words to print instead'), maxlength: '400' });
        input.value = value.title;
        const use = () => { const text = input.value.trim(); if (text) settings.onText({ text }); else input.focus(); };
        input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); use(); } if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); asking = ''; draw('[data-do=text]'); } });
        return el('section', null, heading(t('var_words_h', 'Words to print instead'), t('var_words_tip', 'Every document made from this template will say these words')), el('div', { class: 'fmdf-ask' }, input, el('button', { class: 'fmdf-btn primary', type: 'button', onclick: use }, t('var_words_use', 'Use'))));
      }
      if (asking === 'replace') return el('section', null, heading(t('var_replace_h', 'Replace with')), el('div', { class: 'fmdf-box', 'data-picker': '' }));
      return el('div', { class: 'fmdf-foot' },
        el('button', { class: 'fmdf-btn', type: 'button', 'data-do': 'replace', title: t('var_replace_tip', 'Fill in something else here'), onclick: () => { if (settings.onReplace) return settings.onReplace(); asking = 'replace'; draw(); } }, icon('right-left'), t('var_replace', 'Replace')),
        settings.accepts === 'text' && settings.onText ? el('button', { class: 'fmdf-btn', type: 'button', 'data-do': 'text', title: t('var_text_tip', 'Print the same words on every document'), onclick: () => { asking = 'text'; draw('[data-field=words]'); } }, icon('font'), t('var_text', 'Plain text')) : null);
    };

    function draw(focus) {
      picker?.destroy(); picker = null;
      const held = body.contains(document.activeElement) ? document.activeElement.dataset : {};
      body.replaceChildren(...[
        trail.length ? el('button', { class: 'fmdf-back', type: 'button', onclick: back }, icon('arrow-left'), trail.length === 1 && whole ? whole.title : t('var_back', 'Back')) : null,
        el('header', { class: 'fmdf-head' }, el('h3', { class: 'fmdf-title' }, value.title, value.internal ? badge() : null), el('p', { class: 'fmdf-from' }, value.summary),
          value.sample && !value.format ? el('div', { class: 'fmdf-sample', title: sampleTip() }, value.sample) : null),
        problem ? el('p', { class: 'fmdf-err', role: 'alert' }, problem) : null,
        formats(), steps(), texts(), parts(), empty(), footer()
      ].filter(Boolean));
      if (asking === 'replace') {
        picker = mountPicker(body.querySelector('[data-picker]'), { ...settings, query: '', onPick: replaceWith, onClose: () => { asking = ''; draw('[data-do=replace]'); } });
        picker.focus();
      }
      const key = ['format', 'step', 'field'].find((name) => held[name] !== undefined);
      const target = focus || key ? body.querySelector(focus || `[data-${key}="${held[key]}"]`) : null;
      if (target) { target.focus({ preventScroll: true }); if (target.dataset.field === 'words') target.select(); }
    }

    const key = () => JSON.stringify([settings.orgId, settings.expr, place(settings), settings.canEdit]);
    return {
      ready: load(),
      update(next) {
        const before = key(), was = settings.expr;
        settings = { ...settings, ...next };
        if (key() === before) return Promise.resolve();
        // Another value starts over; the same one, with a newer template around it, keeps what is open.
        if (settings.expr !== was) { trail = []; open = ''; asking = ''; value = null; }
        return load();
      },
      destroy() { gone = true; picker?.destroy(); box.remove(); }
    };
  }

  return { mountDetails, mountPicker, describe };
});

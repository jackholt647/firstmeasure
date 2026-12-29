/*
 * The Map of a workflow (docs/architecture/flows.md, "One editor"): its pages as cards and a line from every way out of
 * a page to where it leads. The workflow editor shows it as a view beside Edit and Preview, for document workflows,
 * call scripts and staff workflows alike; it knows neither kind, only the graph (workflow-graph.js).
 *
 *   FMWorkflowMap.mount(host, {
 *     graph()            the FMWorkflowGraph of the definition as it is now
 *     change(run)        runs one change of the graph as one step to undo, and saves it (absent: read only)
 *     open(stepId)       shows that page in Edit          openOutcome(id)   shows what an outcome does, where it does anything
 *     current()          the page being edited, marked on the map
 *     narrow             drawn top to bottom (default: worked out from the host's width)
 *   }) -> { refresh(), fit(), select(id), destroy() }
 *
 * By hand: drag from a dot to a card, or into the open for a new page; tap a dot for a list of the same; the plus makes
 * a branch. With the keyboard: Tab to a card or a dot, Enter opens it, Delete takes it out, arrows move a card.
 */
(function () {
  'use strict';
  const root = window;
  if (root.FMWorkflowMap) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const L = (key, text, values) => root.PlatformLanguage?.text?.('doc-workflow', `map_${key}`, text, values) ?? text.replace(/\{(\w+)\}/g, (_all, name) => values?.[name] ?? '');
  const calm = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const EASE = 'cubic-bezier(.2,.8,.25,1)', CARD = 236, GAP_X = 92, GAP_Y = 26, MIN = 0.3, MAX = 1.6;

  const css = `
.fmwm{position:relative;width:100%;height:100%;min-height:0;overflow:hidden;overflow:clip;touch-action:none;color:var(--fm-text,#101828);font-size:13px;outline:none;cursor:grab;user-select:none;-webkit-user-select:none;
background-image:radial-gradient(color-mix(in srgb,var(--fm-app-text,#475467) 17%,transparent) 1px,transparent 1px);background-size:22px 22px}
.fmwm *{box-sizing:border-box}.fmwm.is-panning{cursor:grabbing}
.fmwm-world{position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0}
.fmwm-wires{position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none}
.fmwm-wires path{fill:none;stroke:color-mix(in srgb,var(--fm-app-text,#667085) 52%,transparent);stroke-width:1.8;transition:stroke .15s}
.fmwm-wires path.is-hit{stroke:transparent;stroke-width:16;pointer-events:stroke;cursor:pointer}.fmwm-wires g:hover path:not(.is-hit),.fmwm-wires g.is-on path:not(.is-hit){stroke:var(--primary-readable,#1570ef);stroke-width:2.4}
.fmwm-wires .is-implied path:not(.is-hit){stroke-dasharray:none}.fmwm-wires circle{fill:color-mix(in srgb,var(--fm-app-text,#667085) 60%,transparent)}.fmwm-wires .is-live path{stroke:var(--primary-readable,#1570ef);stroke-width:2.4;stroke-dasharray:6 5}
.fmwm-card{position:absolute;left:0;top:0;width:${CARD}px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 18px rgba(16,24,40,.07);cursor:pointer;transition:border-color .15s,box-shadow .15s,opacity .2s;outline:none}
.fmwm-card:hover{border-color:var(--fm-border-strong,#c4cad4)}.fmwm-card:focus-visible,.fmwm-card.is-selected{border-color:var(--primary-readable,#1570ef);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary,#1570ef) 18%,transparent),0 8px 22px rgba(16,24,40,.12);z-index:3}
.fmwm-card.is-drop{border-color:var(--primary-readable,#1570ef);background:color-mix(in srgb,var(--primary,#1570ef) 7%,var(--fm-surface,#fff))}.fmwm-card.is-lost{border-style:dashed;box-shadow:none}.fmwm-card.is-moving{z-index:5;cursor:grabbing;box-shadow:0 14px 34px rgba(16,24,40,.22)}
.fmwm-head{display:flex;align-items:center;gap:8px;padding:10px 11px 7px;min-width:0}
.fmwm-n{flex:none;min-width:21px;height:21px;padding:0 5px;border-radius:7px;display:grid;place-items:center;background:var(--fm-surface-2,#f2f4f7);color:var(--fm-text-2,#475467);font-size:11px;font-weight:750}.fmwm-card.is-current .fmwm-n{background:var(--primary,#1570ef);color:var(--on-primary,#fff)}
.fmwm-title{flex:1;min-width:0;font:inherit;font-size:13.5px;font-weight:700;line-height:1.25;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:1px solid transparent;border-radius:7px;background:transparent;padding:3px 5px;margin:-4px 0 -4px -6px;outline:none;user-select:text;-webkit-user-select:text}
input.fmwm-title:is(:hover,:focus){border-color:var(--fm-border,#d0d5dd)}.fmwm-mark{flex:none;font-size:11px;color:var(--fm-text-3,#667085)}.fmwm-mark.is-start{color:#12b76a}
.fmwm-lines{list-style:none;margin:0;padding:0 12px 9px;display:flex;flex-direction:column;gap:4px}.fmwm-lines li{display:flex;gap:7px;align-items:baseline;min-width:0;font-size:12px;color:var(--fm-text-2,#475467)}.fmwm-lines i{flex:none;width:13px;text-align:center;font-size:10.5px;color:var(--fm-text-3,#98a2b3)}.fmwm-lines span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmwm-exits{border-top:1px solid var(--fm-border,#eaecf0);padding:4px 0}
.fmwm-exit{position:relative;display:flex;align-items:center;gap:6px;min-height:27px;padding:2px 20px 2px 12px;font-size:12px;color:var(--fm-text-2,#344054)}
.fmwm-exit>i{flex:none;width:13px;text-align:center;font-size:10.5px;color:var(--fm-text-3,#98a2b3)}.fmwm-exit>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fmwm-exit.is-next>span{color:var(--fm-text-3,#667085)}.fmwm-exit.is-end>span::after{content:attr(data-end);margin-left:6px;color:var(--fm-text-3,#98a2b3)}
.fmwm-port{position:absolute;right:-15px;top:50%;width:30px;height:30px;margin-top:-15px;padding:0;border:0;background:transparent;display:grid;place-items:center;cursor:crosshair;touch-action:none;outline:none}
.fmwm-port::before{content:"";width:13px;height:13px;border-radius:50%;border:2.5px solid var(--fm-surface,#fff);background:var(--primary-readable,#1570ef);box-shadow:0 0 0 1.5px var(--primary-readable,#1570ef);transition:transform .16s ${EASE}}.fmwm-port.is-free::before{background:var(--fm-surface,#fff)}
.fmwm-port:is(:hover,:focus-visible,[aria-expanded=true])::before{transform:scale(1.35)}.fmwm-port:focus-visible::before{box-shadow:0 0 0 1.5px var(--primary-readable,#1570ef),0 0 0 5px color-mix(in srgb,var(--primary,#1570ef) 28%,transparent)}
.fmwm.is-readonly .fmwm-port{pointer-events:none}
.fmwm-outcome{border-left:5px solid var(--fmwm-color,#667085)}.fmwm-outcome .fmwm-head{padding:9px 11px}
.fmwm-tools{position:absolute;left:0;top:0;z-index:6;display:flex;gap:2px;padding:3px;border:1px solid var(--fm-border,#d0d5dd);border-radius:12px;background:var(--fm-surface,#fff);box-shadow:0 8px 24px rgba(16,24,40,.18);cursor:default}
.fmwm-tools button,.fmwm-bar button{appearance:none;border:0;min-width:32px;height:32px;padding:0 8px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;gap:6px;background:transparent;color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:650;cursor:pointer;white-space:nowrap}
:is(.fmwm-tools,.fmwm-bar) button:hover:not([disabled]){background:var(--fm-hover,#f2f4f7)}:is(.fmwm-tools,.fmwm-bar) button:focus-visible{outline:2px solid var(--primary-readable,#1570ef);outline-offset:-1px}.fmwm-tools .is-danger:hover{color:var(--fm-danger,#d92d20)!important}
.fmwm-tools input[type=color]{width:32px;height:32px;padding:6px;border:0;background:transparent;cursor:pointer}
.fmwm-bar{position:absolute;left:12px;bottom:12px;z-index:7;display:flex;align-items:center;gap:2px;padding:4px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 20px rgba(16,24,40,.1);cursor:default;max-width:calc(100% - 24px)}.fmwm-bar hr{width:1px;height:20px;margin:0 3px;border:0;background:var(--fm-border,#e4e7ec)}
.fmwm.is-narrow .fmwm-bar span{display:none}.fmwm.is-narrow .fmwm-bar button{min-width:40px;height:40px}
.fmwm-rule{position:absolute;z-index:9;width:292px;max-width:calc(100% - 16px);padding:12px;display:flex;flex-direction:column;gap:9px;border:1px solid var(--fm-border,#d0d5dd);border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 18px 48px rgba(16,24,40,.24);cursor:default}
.fmwm-rule :is(select,input){width:100%;min-width:0;height:36px;padding:0 10px;border:1px solid var(--fm-border,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px}.fmwm-rule :is(select,input):focus{outline:2px solid var(--primary-readable,#1570ef);outline-offset:-1px}
.fmwm-rule-pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}.fmwm-rule-pair[data-single]{grid-template-columns:1fr}.fmwm-rule footer{display:flex;justify-content:flex-end;gap:6px}
.fmwm-rule footer button{height:32px;padding:0 13px;border:1px solid var(--fm-border,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:700;cursor:pointer}.fmwm-rule footer .is-primary{border-color:transparent;background:var(--primary,#1570ef);color:var(--on-primary,#fff)}.fmwm-rule footer button[disabled]{opacity:.45;cursor:default}
@media (pointer:coarse){.fmwm-port{width:44px;height:36px;right:-22px;margin-top:-18px}.fmwm-exit{min-height:34px}}
html[data-fm-theme="dark"] .fmwm [data-node] input[data-title]:not(:hover,:focus){background-color:transparent!important;border-color:transparent!important}
@media (prefers-reduced-motion:reduce){.fmwm *{transition:none!important}}
`;
  function styles() {
    if (document.getElementById('fmwm-styles')) return;
    const style = document.createElement('style');
    style.id = 'fmwm-styles';
    style.textContent = css;
    document.head.append(style);
  }

  /** The words of a rule: "Squares is greater than 30". */
  const opName = (op) => ({ equals: L('op_equals', 'is'), not_equals: L('op_not_equals', 'is not'), is_present: L('op_present', 'is answered'), is_missing: L('op_missing', 'is not answered'), greater_than: L('op_greater', 'is more than'), less_than: L('op_less', 'is less than') }[op] || op);
  function ruleWords(graph, exit) {
    const rule = exit.rule;
    if (!rule) return typeof exit.when === 'string' && exit.when ? exit.when.replace(/^\{\{\s*|\s*\}\}$/g, '') : L('several_rules', 'Several rules');
    const answer = graph.answers().find((entry) => entry.key === rule.key), option = answer?.options.find((entry) => entry.value === rule.value);
    return `${answer?.label || rule.key.split('.').pop().replace(/_/g, ' ')} ${opName(rule.op)}${root.FMWorkflowGraph.needsValue(rule.op) ? ` ${option?.label || (/^true$/i.test(rule.value) ? L('yes', 'Yes') : /^false$/i.test(rule.value) ? L('no', 'No') : rule.value)}` : ''}`;
  }

  /** Where each card goes: by how far it is from the start, in the order the branches leave, pages nothing reaches last. */
  function arrange(graph, sizes, down) {
    const steps = graph.steps(), byId = new Map(steps.map((step) => [step.id, step])), depth = new Map(), order = [];
    // Its longest way from the start, so a page where branches meet again stands after all of them; a way back is not a way.
    const visit = (id, at, on) => {
      const step = byId.get(id);
      if (!step || on.has(id) || (depth.get(id) ?? -1) >= at || at > steps.length) return;
      if (!depth.has(id)) order.push(id);
      depth.set(id, at);
      on.add(id);
      step.exits.forEach((exit) => { if (exit.target?.step) visit(exit.target.step, at + 1, on); });
      on.delete(id);
    };
    visit(graph.start(), 0, new Set());
    const last = Math.max(0, ...depth.values()), lost = steps.filter((step) => !depth.has(step.id)), columns = [];
    order.forEach((id) => { (columns[depth.get(id)] ||= []).push(id); });
    if (graph.outcomes().length) {
      const ends = new Map();
      steps.forEach((step) => step.exits.forEach((exit) => { if (exit.target?.outcome) ends.set(exit.target.outcome, Math.max(ends.get(exit.target.outcome) ?? 0, (depth.get(step.id) ?? last) + 1)); }));
      graph.outcomes().forEach((outcome) => { (columns[ends.get(outcome.id) ?? last + 1] ||= []).push(`outcome:${outcome.id}`); });
    }
    if (lost.length) columns.push(lost.map((step) => step.id));
    const at = new Map(), size = (id) => sizes.get(id) || { w: CARD, h: 120 };
    // Each column in the order of what leads into it, so lines cross as little as they can.
    const from = new Map();
    steps.forEach((step) => step.exits.forEach((exit, index) => { const to = exit.target?.step || (exit.target?.outcome ? `outcome:${exit.target.outcome}` : ''); if (to) (from.get(to) || from.set(to, []).get(to)).push([step.id, index]); }));
    let along = 0;
    const filled = columns.filter((column) => column?.length);
    filled.forEach((column, c) => {
      const wanted = (id) => { const list = (from.get(id) || []).filter(([source]) => at.has(source)); return list.length ? list.reduce((sum, [source, index]) => sum + (down ? at.get(source).x : at.get(source).y) + index * 30, 0) / list.length : Infinity; };
      const sorted = c ? column.map((id, index) => ({ id, index, want: wanted(id) })).sort((a, b) => a.want - b.want || a.index - b.index) : column.map((id) => ({ id, want: 0 }));
      const across = sorted.map(({ id }) => down ? size(id).w : size(id).h), gap = down ? 24 : GAP_Y, total = across.reduce((sum, value) => sum + value, 0) + gap * (sorted.length - 1);
      const wants = sorted.map((entry) => entry.want).filter(Number.isFinite);
      let start = down ? -total / 2 : c === 0 ? 0 : wants.length ? Math.max(0, wants.reduce((sum, value) => sum + value, 0) / wants.length - (sorted.length > 1 ? total / 2 - 60 : 0)) : 0;
      sorted.forEach(({ id }, index) => { at.set(id, down ? { x: start, y: along } : { x: along, y: start }); start += across[index] + gap; });
      along += Math.max(...sorted.map(({ id }) => down ? size(id).h : size(id).w)) + (down ? 54 : GAP_X);
    });
    return at;
  }

  function mount(host, options = {}) {
    // A staff workflow has steps where a document workflow and a call script have pages.
    const W = (key, page, stepKey, step) => options.noun === 'step' ? L(stepKey, step) : L(key, page);
    styles();
    const EF = root.FirstMateEditorFrame, editable = typeof options.change === 'function';
    let selected = '', selectedExit = '', alive = true, places = new Map(), shown = new Map(), frame = 0, hold = null, ruleBox = null, view = { x: 0, y: 0, k: 1 }, fitted = true;
    const el = document.createElement('div');
    el.className = `fmwm${editable ? '' : ' is-readonly'}`;
    el.dataset.workflowMap = '';
    el.innerHTML = `<div class="fmwm-world"><svg class="fmwm-wires" aria-hidden="true"></svg><div data-cards></div></div>
      <div class="fmwm-bar" role="toolbar" aria-label="${esc(L('tools', 'Map'))}">
        ${editable ? `<button type="button" data-map="add" title="${esc(W('add_page', 'Page', 'step_add', 'Step'))}" aria-label="${esc(W('add_page', 'Page', 'step_add', 'Step'))}"><i class="fas fa-plus" aria-hidden="true"></i><span>${esc(W('add_page', 'Page', 'step_add', 'Step'))}</span></button><button type="button" data-map="outcome" title="${esc(L('add_outcome', 'Outcome'))}" aria-label="${esc(L('add_outcome', 'Outcome'))}"><i class="fas fa-flag-checkered" aria-hidden="true"></i><span>${esc(L('add_outcome', 'Outcome'))}</span></button><hr>` : ''}
        <button type="button" data-map="out" title="${esc(L('zoom_out', 'Zoom out'))}" aria-label="${esc(L('zoom_out', 'Zoom out'))}"><i class="fas fa-minus" aria-hidden="true"></i></button><button type="button" data-map="in" title="${esc(L('zoom_in', 'Zoom in'))}" aria-label="${esc(L('zoom_in', 'Zoom in'))}"><i class="fas fa-magnifying-glass-plus" aria-hidden="true"></i></button><button type="button" data-map="fit" title="${esc(L('fit', 'Fit all'))}" aria-label="${esc(L('fit', 'Fit all'))}"><i class="fas fa-expand" aria-hidden="true"></i></button>
        ${editable ? `<button type="button" data-map="tidy" title="${esc(L('tidy', 'Tidy up'))}" aria-label="${esc(L('tidy', 'Tidy up'))}"><i class="fas fa-table-cells-large" aria-hidden="true"></i></button>` : ''}</div>`;
    host.replaceChildren(el);
    const world = el.querySelector('.fmwm-world'), cards = el.querySelector('[data-cards]'), wires = el.querySelector('.fmwm-wires'), bar = el.querySelector('.fmwm-bar');
    const graph = () => options.graph();
    const narrow = () => options.narrow ?? el.clientWidth < 620;
    const cardOf = (id) => cards.querySelector(`[data-node="${CSS.escape(id)}"]`);
    const point = (event) => { const box = el.getBoundingClientRect(); return { x: (event.clientX - box.left - view.x) / view.k, y: (event.clientY - box.top - view.y) / view.k }; };

    function applyView() { world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.k})`; el.style.backgroundPosition = `${view.x}px ${view.y}px`; placeTools(); }
    function zoomTo(k, cx = el.clientWidth / 2, cy = el.clientHeight / 2) { k = clamp(k, MIN, MAX); view = { x: cx - (cx - view.x) * k / view.k, y: cy - (cy - view.y) * k / view.k, k }; fitted = false; applyView(); }
    function bounds(at = places) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      at.forEach((place, id) => { const card = cardOf(id); if (!card) return; left = Math.min(left, place.x); top = Math.min(top, place.y); right = Math.max(right, place.x + card.offsetWidth); bottom = Math.max(bottom, place.y + card.offsetHeight); });
      return Number.isFinite(left) ? { left, top, right, bottom } : null;
    }
    function fit(animated, all) {
      const box = bounds(), w = el.clientWidth, h = el.clientHeight;
      if (!box || !w || !h) return;
      const pad = narrow() ? 22 : 40, foot = 64, width = box.right - box.left, height = box.bottom - box.top;
      // Whole when it can still be read; otherwise its beginning, at a size that can.
      const whole = Math.min((w - pad * 2) / width, (h - pad - foot) / height, 1.1), floor = all ? MIN : narrow() ? 0.72 : 0.6, k = clamp(Math.max(whole, floor), MIN, MAX), down = narrow();
      const start = places.get(graph().start()) || { x: box.left, y: box.top };
      const x = whole >= floor || width * k <= w - pad * 2 ? (w - width * k) / 2 - box.left * k : down ? w / 2 - (start.x + CARD / 2) * k : pad - box.left * k;
      const y = whole >= floor || height * k <= h - pad - foot ? pad + Math.max(0, (h - pad - foot - height * k) / 2) - box.top * k : down ? pad - box.top * k : clamp(h / 2 - (start.y + 60) * k, h - foot - box.bottom * k, pad - box.top * k);
      const from = { ...view }, to = { x, y, k };
      fitted = true;
      if (!animated || calm()) { view = to; applyView(); return; }
      const began = performance.now();
      (function step(now) {
        if (!alive) return;
        const t = clamp((now - began) / 260, 0, 1), e = 1 - (1 - t) ** 3;
        view = { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, k: from.k + (to.k - from.k) * e };
        applyView();
        if (t < 1) requestAnimationFrame(step);
      })(began);
    }

    // ── Drawing ──
    const exitLabel = (g, exit) => exit.kind === 'option' ? exit.label : exit.kind === 'rule' ? ruleWords(g, exit) : exit.kind === 'block' ? L('ends', 'Ends') : exit.otherwise ? L('otherwise', 'Otherwise') : L('then', 'Then');
    function stepCard(g, step, first, reached, current) {
      const lines = step.lines.slice(0, 3), rest = step.lines.length - lines.length;
      const exits = step.exits.map((exit) => {
        const free = !exit.target || !!exit.target.end, label = exitLabel(g, exit);
        return `<div class="fmwm-exit is-${exit.kind}${exit.target?.end ? ' is-end' : ''}" data-exit="${esc(exit.id)}" title="${esc(label)}"><i class="fas ${exit.kind === 'option' ? 'fa-circle-dot' : exit.kind === 'rule' ? 'fa-code-branch' : exit.kind === 'block' ? 'fa-flag-checkered' : 'fa-arrow-right'}" aria-hidden="true"></i><span data-end="${esc(L('end', 'End'))}">${esc(label)}</span>
          ${editable ? `<button type="button" class="fmwm-port${free ? ' is-free' : ''}" data-port="${esc(exit.id)}" aria-haspopup="menu" aria-label="${esc(L('port', '{label}: where it goes', { label }))}"></button>` : ''}</div>`;
      }).join('');
      return `<div class="fmwm-head"><span class="fmwm-n">${step.n}</span>${editable ? `<input class="fmwm-title" data-title value="${esc(step.title)}" maxlength="200" spellcheck="false" aria-label="${esc(W('page_title', 'Name of the page', 'step_title', 'Name of the step'))}">` : `<strong class="fmwm-title">${esc(step.title)}</strong>`}
          ${step.when ? `<i class="fas fa-eye fmwm-mark" title="${esc(L('conditional', 'Shown only when its condition holds'))}"></i>` : ''}${step.id === first ? `<i class="fas fa-play fmwm-mark is-start" title="${esc(L('start', 'Start'))}"></i>` : ''}${reached ? '' : `<i class="fas fa-link-slash fmwm-mark" title="${esc(L('lost', 'Nothing leads here yet'))}"></i>`}</div>
        ${lines.length ? `<ul class="fmwm-lines">${lines.map((line) => `<li><i class="fas ${esc(line.icon)}" aria-hidden="true"></i><span>${esc(line.text)}</span></li>`).join('')}${rest > 0 ? `<li><i class="fas fa-ellipsis" aria-hidden="true"></i><span>${esc(L('more_lines', '{n} more', { n: rest }))}</span></li>` : ''}</ul>` : ''}
        ${exits ? `<div class="fmwm-exits">${exits}</div>` : ''}`;
    }
    const outcomeCard = (outcome) => `<div class="fmwm-head"><i class="fas fa-flag-checkered fmwm-mark" style="color:${esc(outcome.color || '#667085')}" aria-hidden="true"></i>${editable ? `<input class="fmwm-title" data-title value="${esc(outcome.label || '')}" maxlength="120" spellcheck="false" aria-label="${esc(L('outcome_name', 'Name of the outcome'))}">` : `<strong class="fmwm-title">${esc(outcome.label || outcome.id)}</strong>`}${(outcome.effects || []).length ? `<i class="fas fa-bolt fmwm-mark" title="${esc(L('does_things', 'Does something when a run ends here'))}"></i>` : ''}</div>`;

    function draw({ settle = false } = {}) {
      if (!alive) return;
      const g = graph(), steps = g.steps(), reached = g.reached(), first = g.start(), current = options.current?.() || '', typing = document.activeElement?.closest?.('[data-node]') && el.contains(document.activeElement) ? { id: document.activeElement.closest('[data-node]').dataset.node, port: document.activeElement.dataset.port, title: document.activeElement.matches('[data-title]') } : null;
      el.classList.toggle('is-narrow', narrow());
      const outcomeButton = bar.querySelector('[data-map="outcome"]'); if (outcomeButton) outcomeButton.hidden = !g.hasOutcomes(), outcomeButton.style.display = outcomeButton.hidden ? 'none' : '';
      const wanted = [...steps.map((step) => [step.id, stepCard(g, step, first, reached.has(step.id), current), `${step.id === current ? ' is-current' : ''}${reached.has(step.id) ? '' : ' is-lost'}`, step.title]),
        ...g.outcomes().map((outcome) => [`outcome:${outcome.id}`, outcomeCard(outcome), ' fmwm-outcome', outcome.label || outcome.id, outcome.color])];
      const keep = new Set(wanted.map(([id]) => id)), added = new Set();
      [...cards.children].forEach((card) => {
        if (keep.has(card.dataset.node) || card.dataset.leaving) return;
        card.dataset.leaving = '1'; card.removeAttribute('data-node'); places.delete(card.dataset.node);
        if (calm() || !card.animate) card.remove(); else card.animate([{ opacity: 1 }, { opacity: 0, scale: '.94' }], { duration: 170, easing: 'ease-in', fill: 'forwards' }).finished.then(() => card.remove(), () => card.remove());
      });
      wanted.forEach(([id, html, names, label, color]) => {
        let card = cardOf(id);
        if (!card) { card = document.createElement('section'); card.dataset.node = id; card.tabIndex = 0; card.setAttribute('role', 'group'); cards.append(card); added.add(id); }
        card.className = `fmwm-card${names}${id === selected ? ' is-selected' : ''}`;
        card.setAttribute('aria-label', label);
        if (color) card.style.setProperty('--fmwm-color', color);
        // Only a card that differs is drawn again: a name being typed is never taken away.
        if (card._html !== html) { const title = card.querySelector('[data-title]'), live = title && title === document.activeElement ? { value: title.value, at: title.selectionStart } : null; card.innerHTML = html; card._html = html; if (live) { const again = card.querySelector('[data-title]'); again.value = live.value; again.focus({ preventScroll: true }); again.setSelectionRange(live.at, live.at); } }
      });
      if (typing && !el.contains(document.activeElement)) { const card = cardOf(typing.id); (typing.port ? card?.querySelector(`[data-port="${CSS.escape(typing.port)}"]`) : typing.title ? card?.querySelector('[data-title]') : card)?.focus?.({ preventScroll: true }); }
      if (selected && !keep.has(selected)) selected = '';
      layout({ added, settle });
      drawTools();
    }
    function layout({ added = new Set(), settle = false } = {}) {
      const g = graph(), sizes = new Map([...cards.querySelectorAll('[data-node]')].map((card) => [card.dataset.node, { w: card.offsetWidth, h: card.offsetHeight }]));
      const auto = arrange(g, sizes, narrow()), next = new Map();
      // Where a person put a card, it stays; a narrow map always lays itself out, since those places are for a wide one.
      sizes.forEach((_size, id) => next.set(id, (!narrow() && g.place(id)) || auto.get(id) || { x: 0, y: 0 }));
      const from = new Map([...next].map(([id, to]) => [id, places.get(id) || (added.has(id) ? { x: to.x, y: to.y + 14 } : to)]));
      places = next;
      cancelAnimationFrame(frame);
      const still = settle || calm() || [...next].every(([id, to]) => from.get(id).x === to.x && from.get(id).y === to.y);
      if (still) { shown = new Map(next); paint(); return; }
      added.forEach((id) => cardOf(id)?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 200 }));
      const began = performance.now();
      const step = (now) => {
        if (!alive) return;
        const t = clamp((now - began) / 260, 0, 1), e = 1 - (1 - t) ** 3;
        next.forEach((to, id) => { const was = from.get(id); shown.set(id, { x: was.x + (to.x - was.x) * e, y: was.y + (to.y - was.y) * e }); });
        paint();
        if (t < 1) frame = requestAnimationFrame(step);
      };
      step(began);
    }
    /** The cards where they are now, and the lines between them. */
    function paint() {
      const boxes = new Map();
      cards.querySelectorAll('[data-node]').forEach((card) => { const at = shown.get(card.dataset.node) || { x: 0, y: 0 }; card.style.transform = `translate(${at.x}px,${at.y}px)`; boxes.set(card.dataset.node, { ...at, w: card.offsetWidth, h: card.offsetHeight }); });
      const g = graph(), down = narrow(), parts = [];
      for (const step of g.steps()) for (const exit of step.exits) {
        const to = exit.target?.step || (exit.target?.outcome ? `outcome:${exit.target.outcome}` : ''), box = boxes.get(to), own = boxes.get(step.id), row = cardOf(step.id)?.querySelector(`[data-exit="${CSS.escape(exit.id)}"]`);
        if (!to || !box || !own || !row) continue;
        const color = exit.target.outcome ? g.outcomes().find((entry) => entry.id === exit.target.outcome)?.color : '';
        const a = { x: own.x + own.w, y: own.y + row.offsetTop + row.offsetHeight / 2 }, b = down ? { x: box.x + box.w / 2, y: box.y } : { x: box.x, y: box.y + Math.min(21, box.h / 2) };
        const d = curve(a, b, down);
        parts.push(`<g data-wire="${esc(step.id)}" data-wire-exit="${esc(exit.id)}" class="${`${step.id}|${exit.id}` === selectedExit ? 'is-on' : ''}"><path d="${d}"${color ? ` style="stroke:${esc(color)}"` : ''}></path><path class="is-hit" d="${d}"></path><circle cx="${b.x}" cy="${b.y}" r="3.6"${color ? ` style="fill:${esc(color)}"` : ''}></circle></g>`);
      }
      if (hold?.kind === 'wire' && hold.to) parts.push(`<g class="is-live"><path d="${curve(hold.from, hold.to, down)}"></path></g>`);
      wires.innerHTML = parts.join('');
      placeTools();
    }
    const curve = (a, b, down) => {
      if (down) { const reach = Math.max(26, Math.min(90, Math.abs(b.y - a.y) / 2)); return `M${a.x},${a.y} C${a.x + reach},${a.y} ${b.x},${b.y - reach} ${b.x},${b.y}`; }
      const back = b.x <= a.x + 20, reach = back ? 80 : Math.max(30, (b.x - a.x) / 2);
      return back ? `M${a.x},${a.y} C${a.x + reach},${a.y} ${b.x - reach},${b.y - 70} ${b.x},${b.y}` : `M${a.x},${a.y} C${a.x + reach},${a.y} ${b.x - reach},${b.y} ${b.x},${b.y}`;
    };

    // ── The selected card's own buttons ──
    let tools = null;
    function drawTools() {
      const g = graph(), outcome = selected.startsWith('outcome:') ? g.outcomes().find((entry) => `outcome:${entry.id}` === selected) : null, step = !outcome && selected ? g.step(selected) : null;
      if (!editable || hold?.kind === 'move' || (!outcome && !step)) { tools?.remove(); tools = null; return; }
      const button = (id, icon, label, extra = '') => `<button type="button" data-tool="${id}" title="${esc(label)}" aria-label="${esc(label)}" ${extra}><i class="fas ${icon}" aria-hidden="true"></i></button>`;
      const html = outcome ? `<input type="color" data-tool-color value="${esc(/^#[0-9a-f]{6}$/i.test(outcome.color || '') ? outcome.color : '#667085')}" title="${esc(L('color', 'Color'))}" aria-label="${esc(L('color', 'Color'))}">${options.openOutcome ? button('outcome', 'fa-bolt', L('what_it_does', 'What it does')) : ''}${button('remove', 'fa-trash-can', L('remove', 'Remove'), 'class="is-danger"')}`
        : `${options.open ? button('open', 'fa-pen', W('open', 'Edit this page', 'step_open', 'Edit this step')) : ''}${button('branch', 'fa-code-branch', L('add_branch', 'Add a branch'), 'aria-haspopup="menu"')}${g.start() === selected ? '' : button('start', 'fa-play', L('start_here', 'Start here'))}${g.steps().length > 1 ? button('remove', 'fa-trash-can', L('remove', 'Remove'), 'class="is-danger"') : ''}`;
      const fresh = !tools;
      if (!tools) { tools = document.createElement('div'); tools.className = 'fmwm-tools'; tools.setAttribute('role', 'toolbar'); el.append(tools); }
      if (tools._html !== selected + html) { tools.innerHTML = html; tools._html = selected + html; }
      placeTools();
      if (fresh && !calm()) tools.animate?.([{ opacity: 0, translate: '0 5px' }, { opacity: 1, translate: '0 0' }], { duration: 150, easing: EASE });
    }
    function placeTools() {
      const at = tools && shown.get(selected), card = at && cardOf(selected);
      if (!card) return;
      const w = tools.offsetWidth, h = tools.offsetHeight, over = at.y * view.k + view.y - h - 8, under = (at.y + card.offsetHeight) * view.k + view.y + 8;
      tools.style.transform = `translate(${clamp((at.x + card.offsetWidth / 2) * view.k + view.x - w / 2, 6, Math.max(6, el.clientWidth - w - 6))}px,${over >= 4 ? over : Math.min(under, el.clientHeight - h - 6)}px)`;
    }
    function select(id, { focus = false, reveal = false } = {}) {
      closeRule();
      selected = id; selectedExit = '';
      cards.querySelectorAll('[data-node]').forEach((card) => card.classList.toggle('is-selected', card.dataset.node === id));
      drawTools();
      const card = id && cardOf(id), at = id && places.get(id);
      if (focus) card?.focus?.({ preventScroll: true });
      if (reveal && at && card) {
        const left = at.x * view.k + view.x, top = at.y * view.k + view.y, right = left + card.offsetWidth * view.k, bottom = top + card.offsetHeight * view.k;
        const dx = left < 16 ? 16 - left : right > el.clientWidth - 30 ? el.clientWidth - 30 - right : 0, dy = top < 52 ? 52 - top : bottom > el.clientHeight - 70 ? el.clientHeight - 70 - bottom : 0;
        if (dx || dy) { view = { ...view, x: view.x + dx, y: view.y + dy }; fitted = false; applyView(); }
      }
    }

    // ── Changing ──
    const change = (run) => { const made = options.change(run); draw(); return made; };
    /** Its name is typed at once, except where that would bring a keyboard up over the map. */
    const typeName = (id) => { if (root.matchMedia?.('(pointer:coarse)').matches) return; const title = cardOf(id)?.querySelector('[data-title]'); title?.focus({ preventScroll: true }); title?.select(); };
    /** An answer's own words, also while its question decides nothing yet and so has no rows on the card. */
    const optionLabel = (g, stepId, exitId) => g.optionLabel(stepId, exitId);
    function newPage(stepId, exitId, at) {
      const id = change(() => { const g = graph(), answer = exitId?.startsWith('option:') ? optionLabel(g, stepId, exitId) : '', made = stepId ? g.addStep(stepId, { exitId, title: answer }) : g.addStep(''); if (at && !narrow()) g.move(made, at); return made; });
      select(id, { reveal: true });
      typeName(id);
      return id;
    }
    function connect(stepId, exitId, target) {
      const g = graph();
      if (target.step && g.kind === 'workflow' && !g.hasOutcomes() && g.loops(stepId, target.step)) { EF?.toast?.(L('no_loops', 'That page comes earlier: a document is filled in once, from start to end.'), false); return; }
      change(() => graph().connect(stepId, exitId, target));
    }
    function portMenu(button, stepId, exitId) {
      const g = graph(), exit = g.exits(stepId).find((entry) => entry.id === exitId);
      if (!exit) return;
      selectedExit = `${stepId}|${exitId}`; paint();
      const off = (id) => g.kind === 'workflow' && !g.hasOutcomes() && g.loops(stepId, id), ends = exit.kind === 'block';
      const mark = (on, icon) => on ? 'fa-check' : icon;
      EF.menu(button, [
        ...(exit.kind === 'rule' && exit.rule !== null ? [{ label: L('change_rule', 'Change the rule'), icon: 'fa-pen', run: () => ruleForm(stepId, exitId) }, '-'] : []),
        ...(ends ? [] : [{ label: W('new_page', 'New page', 'step_new', 'New step'), icon: 'fa-plus', run: () => newPage(stepId, exitId) }, ...g.steps().filter((step) => step.id !== stepId && !off(step.id)).map((step) => ({ label: `${step.n}. ${step.title}`, icon: mark(exit.target?.step === step.id, 'fa-file-lines'), run: () => connect(stepId, exitId, { step: step.id }) }))]),
        ...(g.hasOutcomes() && (exit.kind === 'option' || ends) ? ['-', ...g.outcomes().map((outcome) => ({ label: outcome.label || outcome.id, icon: mark(exit.target?.outcome === outcome.id, 'fa-flag-checkered'), run: () => connect(stepId, exitId, { outcome: outcome.id }) })), { label: L('new_outcome_menu', 'New outcome'), icon: 'fa-plus', run: () => { const id = change(() => { const made = graph().addOutcome(); graph().connect(stepId, exitId, { outcome: made }); return made; }); editName(`outcome:${id}`); } }] : []),
        ...(ends ? [] : ['-', ...(exit.kind !== 'option' || !g.hasOutcomes() ? [{ label: L('end_here', 'End here'), icon: mark(!!exit.target?.end, 'fa-stop'), run: () => connect(stepId, exitId, { end: true }) }] : []),
          ...(exit.kind === 'option' && exit.target ? [{ label: W('carry_on', 'Carry on with the page', 'step_carry_on', 'Carry on with the step'), icon: 'fa-arrow-right', run: () => connect(stepId, exitId, {}) }] : []),
          ...(exit.kind === 'option' ? [{ label: L('rename_answer', 'Rename'), icon: 'fa-i-cursor', run: () => renameExit(stepId, exitId) }] : []),
          ...(exit.kind !== 'next' ? [{ label: L('remove_branch', 'Remove this branch'), icon: 'fa-trash-can', danger: true, run: () => change(() => graph().removeExit(stepId, exitId)) }] : [])])
      ]);
    }
    function editName(id) { select(id, { reveal: true }); typeName(id); }
    /** An answer's words, typed in its own row. */
    function renameExit(stepId, exitId) {
      const row = cardOf(stepId)?.querySelector(`[data-exit="${CSS.escape(exitId)}"]`), span = row?.querySelector('span');
      if (!span) return;
      const input = document.createElement('input'), was = graph().exits(stepId).find((exit) => exit.id === exitId)?.label || '';
      input.className = 'fmwm-title'; input.value = was; input.maxLength = 160; input.style.margin = '0'; input.setAttribute('aria-label', L('rename_answer', 'Rename'));
      span.replaceWith(input); input.focus({ preventScroll: true }); input.select();
      let done = false;
      const finish = (save) => { if (done) return; done = true; const value = input.value.trim(); cardOf(stepId)._html = ''; if (save && value && value !== was) change(() => graph().renameExit(stepId, exitId, value)); else draw(); };
      input.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Enter') finish(true); if (event.key === 'Escape') finish(false); });
      input.addEventListener('blur', () => finish(true));
    }
    function branchMenu(button) {
      const id = selected, g = graph(), choices = g.choices(id);
      const more = (choiceId) => {
        const exit = change(() => graph().addBranch(id, choiceId));
        // A question that decided nothing until now: its first answer gets a page, and the others can be led elsewhere.
        if (!graph().exits(id).some((entry) => entry.id === exit)) { newPage(id, exit); return; }
        select(id, { reveal: true }); const port = cardOf(id)?.querySelector(`[data-port="${CSS.escape(exit)}"]`); port?.focus({ preventScroll: true }); if (port) portMenu(port, id, exit);
      };
      EF.menu(button, [
        ...choices.map((choice) => ({ label: L('by_answer', 'By “{label}”', { label: choice.label || L('question', 'question') }), icon: 'fa-circle-dot', run: () => more(choice.id) })),
        { label: L('by_new_question', 'By a new question'), icon: 'fa-plus', run: () => more(undefined) },
        { label: L('by_rule', 'By a rule'), icon: 'fa-code-branch', disabled: !g.answers().length, run: () => ruleForm(id, '') }
      ]);
    }
    function closeRule() { const box = ruleBox; ruleBox = null; if (!box) return; if (calm() || !box.animate) box.remove(); else box.animate([{ opacity: 1 }, { opacity: 0, scale: '.97' }], { duration: 120, fill: 'forwards' }).finished.then(() => box.remove(), () => box.remove()); }
    /** One rule about one answer: which, how, and what. */
    function ruleForm(stepId, exitId) {
      closeRule();
      const g = graph(), answers = g.answers(), exit = exitId && g.exits(stepId).find((entry) => entry.id === exitId), rule = { key: answers[0]?.key || '', op: 'equals', value: '', ...(exit?.rule || {}) };
      if (rule.key && !answers.some((answer) => answer.key === rule.key)) answers.push({ key: rule.key, label: rule.key, options: [] });
      const box = ruleBox = document.createElement('form');
      box.className = 'fmwm-rule';
      box.setAttribute('aria-label', L('rule', 'Rule'));
      const needs = root.FMWorkflowGraph.needsValue;
      const form = () => {
        const answer = answers.find((entry) => entry.key === rule.key), options_ = answer?.options.filter((option) => option.value) || [];
        if (needs(rule.op) && options_.length && !options_.some((option) => option.value === rule.value)) rule.value = options_[0].value;
        box.innerHTML = `<select data-rule="key" aria-label="${esc(L('answer', 'Answer'))}">${answers.map((entry) => `<option value="${esc(entry.key)}" ${entry.key === rule.key ? 'selected' : ''}>${esc(entry.label)}</option>`).join('')}</select>
          <div class="fmwm-rule-pair" ${needs(rule.op) ? '' : 'data-single'}><select data-rule="op" aria-label="${esc(L('comparison', 'Comparison'))}">${root.FMWorkflowGraph.OPS.map((op) => `<option value="${op}" ${op === rule.op ? 'selected' : ''}>${esc(opName(op))}</option>`).join('')}</select>
          ${!needs(rule.op) ? '' : options_.length ? `<select data-rule="value" aria-label="${esc(L('value', 'Value'))}">${options_.map((option) => `<option value="${esc(option.value)}" ${option.value === rule.value ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select>` : `<input data-rule="value" value="${esc(rule.value)}" aria-label="${esc(L('value', 'Value'))}">`}</div>
          <footer><button type="button" data-rule-cancel>${esc(L('cancel', 'Cancel'))}</button><button type="submit" class="is-primary" ${rule.key && (!needs(rule.op) || String(rule.value).trim()) ? '' : 'disabled'}>${esc(L('done', 'Done'))}</button></footer>`;
      };
      form();
      el.append(box);
      const card = cardOf(stepId), at = shown.get(stepId) || { x: 0, y: 0 }, left = (at.x + (card?.offsetWidth || CARD)) * view.k + view.x + 14, top = at.y * view.k + view.y;
      box.style.left = `${clamp(left, 8, Math.max(8, el.clientWidth - box.offsetWidth - 8))}px`;
      box.style.top = `${clamp(top, 8, Math.max(8, el.clientHeight - box.offsetHeight - 8))}px`;
      if (!calm()) box.animate?.([{ opacity: 0, scale: '.96' }, { opacity: 1, scale: '1' }], { duration: 170, easing: EASE });
      box.addEventListener('input', (event) => { const field = event.target.closest('[data-rule]'); if (!field) return; rule[field.dataset.rule] = field.value; if (field.dataset.rule === 'value') box.querySelector('[type=submit]').disabled = !field.value.trim(); else { if (field.dataset.rule === 'key') rule.value = ''; form(); box.querySelector(`[data-rule="${field.dataset.rule}"]`)?.focus(); } });
      box.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Escape') { closeRule(); cardOf(stepId)?.focus({ preventScroll: true }); } });
      box.querySelector('[data-rule="key"]').focus({ preventScroll: true });
      box.addEventListener('click', (event) => { if (event.target.closest('[data-rule-cancel]')) closeRule(); });
      box.addEventListener('submit', (event) => {
        event.preventDefault();
        const made = change(() => exitId ? (graph().setRule(stepId, exitId, { ...rule }), '') : graph().addRule(stepId, { ...rule }));
        closeRule();
        if (!made) return;
        const port = cardOf(stepId)?.querySelector(`[data-port="${CSS.escape(made)}"]`);
        port?.focus({ preventScroll: true }); if (port) portMenu(port, stepId, made);
      });
    }
    function remove(id) {
      if (id.startsWith('outcome:')) change(() => graph().removeOutcome(id.slice(8)));
      else if (graph().steps().length > 1) change(() => { graph().removeStep(id); options.removed?.(id); });
      el.focus({ preventScroll: true });
    }

    // ── Hands ──
    const pointers = new Map();
    let pinch = 0;
    function down(event) {
      if (event.target.closest('.fmwm-tools,.fmwm-bar,.fmwm-rule')) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2) { hold = null; el.classList.remove('is-panning'); pinch = spread().d; return; }
      if (event.button > 0 && event.button !== 1) return;
      closeRule();
      const port = event.target.closest('[data-port]'), card = event.target.closest('[data-node]');
      const start = { x: event.clientX, y: event.clientY };
      if (port && editable) {
        const row = port.closest('[data-exit]'), at = shown.get(card.dataset.node);
        hold = { kind: 'wire', id: event.pointerId, start, stepId: card.dataset.node, exitId: port.dataset.port, port, from: { x: at.x + card.offsetWidth, y: at.y + row.offsetTop + row.offsetHeight / 2 } };
      } else if (card && editable && !narrow() && !event.target.closest('input')) hold = { kind: 'move', id: event.pointerId, start, card, node: card.dataset.node, at: { ...shown.get(card.dataset.node) } };
      else if (!event.target.closest('input')) hold = { kind: 'pan', id: event.pointerId, start, view: { ...view }, node: card?.dataset.node || '', wire: event.target.closest('[data-wire]') };
    }
    const spread = () => { const [a, b] = [...pointers.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    function move(event) {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2) { const now = spread(), box = el.getBoundingClientRect(); if (pinch) zoomTo(view.k * now.d / pinch, now.x - box.left, now.y - box.top); pinch = now.d; return; }
      if (!hold || hold.id !== event.pointerId) return;
      const dx = event.clientX - hold.start.x, dy = event.clientY - hold.start.y;
      if (!hold.moved && Math.hypot(dx, dy) < 5) return;
      if (!hold.moved) { hold.moved = true; el.setPointerCapture?.(event.pointerId); if (hold.kind === 'pan') el.classList.add('is-panning'); if (hold.kind === 'move') { cancelAnimationFrame(frame); hold.card.classList.add('is-moving'); drawTools(); } }
      if (hold.kind === 'pan') { view = { ...view, x: hold.view.x + dx, y: hold.view.y + dy }; fitted = false; applyView(); return; }
      if (hold.kind === 'move') { shown.set(hold.node, { x: hold.at.x + dx / view.k, y: hold.at.y + dy / view.k }); paint(); return; }
      hold.to = point(event);
      const over = document.elementsFromPoint(event.clientX, event.clientY).map((node) => node.closest?.('[data-node]')).find((node) => node && el.contains(node) && node.dataset.node !== hold.stepId);
      if (over !== hold.over) { hold.over?.classList.remove('is-drop'); over?.classList.add('is-drop'); hold.over = over; }
      paint();
    }
    function up(event) {
      pointers.delete(event.pointerId);
      if (pointers.size < 2) pinch = 0;
      const held = hold;
      if (!held || held.id !== event.pointerId) return;
      hold = null;
      el.classList.remove('is-panning');
      if (event.type === 'pointercancel') { held.over?.classList.remove('is-drop'); held.card?.classList.remove('is-moving'); draw(); return; }
      if (held.kind === 'move') {
        held.card.classList.remove('is-moving');
        if (!held.moved) { select(held.node); return; }
        const at = shown.get(held.node);
        places.set(held.node, at);
        fitted = false;
        change(() => {
          // The first card put somewhere by hand: the others stay where they stand, too.
          const g = graph();
          if (!g.placed) places.forEach((place, id) => g.move(id, place));
          g.move(held.node, at);
        });
        select(held.node);
        return;
      }
      if (held.kind === 'wire') {
        held.over?.classList.remove('is-drop');
        if (!held.moved) return;       // a tap: the click opens the list
        held.port.dataset.dragged = '1'; setTimeout(() => { delete held.port.dataset.dragged; }, 0);
        const target = held.over?.dataset.node, exit = graph().exits(held.stepId).find((entry) => entry.id === held.exitId);
        const outside = document.elementsFromPoint(event.clientX, event.clientY).some((node) => node.closest?.('.fmwm-bar')) || !el.contains(document.elementFromPoint(event.clientX, event.clientY));
        if (target?.startsWith('outcome:') && (exit?.kind === 'option' || exit?.kind === 'block')) connect(held.stepId, held.exitId, { outcome: target.slice(8) });
        else if (target && !target.startsWith('outcome:') && exit?.kind !== 'block') connect(held.stepId, held.exitId, { step: target });
        else if (!target && !outside && exit?.kind !== 'block' && Math.hypot(held.to.x - held.from.x, held.to.y - held.from.y) > 40) newPage(held.stepId, held.exitId, { x: held.to.x, y: held.to.y - 21 });
        else paint();
        return;
      }
      if (held.moved) return;
      if (held.wire) { const id = held.wire.dataset.wire, exitId = held.wire.dataset.wireExit, port = cardOf(id)?.querySelector(`[data-port="${CSS.escape(exitId)}"]`); if (port && editable) { select(id, { reveal: true }); portMenu(port, id, exitId); return; } }
      select(held.node || '');
    }
    const onWheel = (event) => {
      if (event.target.closest('.fmwm-rule')) return;
      event.preventDefault();
      const box = el.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) zoomTo(view.k * Math.exp(-event.deltaY * 0.0045), event.clientX - box.left, event.clientY - box.top);
      else { view = { ...view, x: view.x - (event.shiftKey ? event.deltaY : event.deltaX), y: view.y - (event.shiftKey ? 0 : event.deltaY) }; fitted = false; applyView(); }
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    ['pointerup', 'pointercancel'].forEach((name) => el.addEventListener(name, up));
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('dblclick', (event) => { const card = event.target.closest('[data-node]'); if (!card || event.target.closest('input,button')) return; if (card.dataset.node.startsWith('outcome:')) options.openOutcome?.(card.dataset.node.slice(8)); else options.open?.(card.dataset.node); });
    el.addEventListener('click', (event) => {
      const port = event.target.closest('[data-port]');
      if (port) { if (!port.dataset.dragged) portMenu(port, port.closest('[data-node]').dataset.node, port.dataset.port); return; }
      const tool = event.target.closest('[data-tool]')?.dataset.tool, id = selected;
      // Only to look at: a tap on a card shows what is on it.
      const seen = !editable && !tool && event.target.closest('[data-node]')?.dataset.node;
      if (seen) { if (!seen.startsWith('outcome:')) options.open?.(seen); else options.openOutcome?.(seen.slice(8)); return; }
      if (tool === 'open') options.open?.(id);
      else if (tool === 'outcome') options.openOutcome?.(id.slice(8));
      else if (tool === 'branch') branchMenu(event.target.closest('[data-tool]'));
      else if (tool === 'start') change(() => graph().setStart(id));
      else if (tool === 'remove') remove(id);
      const what = event.target.closest('[data-map]')?.dataset.map;
      if (what === 'in') zoomTo(view.k * 1.25); else if (what === 'out') zoomTo(view.k / 1.25); else if (what === 'fit') fit(true, true);
      else if (what === 'add') { const steps = graph().steps(), after = selected && !selected.startsWith('outcome:') ? selected : ''; newPage(after || (graph().kind === 'workflow' ? steps[steps.length - 1].id : ''), after || graph().kind === 'workflow' ? 'next' : undefined); }
      else if (what === 'outcome') editName(`outcome:${change(() => graph().addOutcome())}`);
      else if (what === 'tidy') { change(() => graph().tidy()); setTimeout(() => alive && fit(true), calm() ? 0 : 280); }
    });
    el.addEventListener('input', (event) => { if (!event.target.matches('[data-tool-color]')) return; cardOf(selected)?.style.setProperty('--fmwm-color', event.target.value); });
    el.addEventListener('change', (event) => {
      if (event.target.matches('[data-tool-color]')) { const id = selected.slice(8), value = event.target.value; change(() => { graph().outcomes().find((outcome) => outcome.id === id).color = value; }); return; }
      const title = event.target.closest('[data-title]'), id = title?.closest('[data-node]')?.dataset.node;
      if (!id) return;
      const value = title.value.trim();
      if (!value) { cardOf(id)._html = ''; draw(); return; }
      change(() => { const g = graph(); if (id.startsWith('outcome:')) g.outcomes().find((outcome) => outcome.id === id.slice(8)).label = value; else g.rename(id, value); });
    });
    el.addEventListener('focusin', (event) => { const id = event.target.closest?.('[data-node]')?.dataset.node; if (id && id !== selected && event.target.matches(':focus-visible')) select(id, { reveal: true }); });
    el.addEventListener('keydown', (event) => {
      if (event.target.matches('input')) { if (event.key === 'Enter' || event.key === 'Escape') { if (event.key === 'Escape') { event.target.value = event.target.defaultValue; event.stopPropagation(); } event.preventDefault(); event.target.blur(); event.target.closest('[data-node]')?.focus({ preventScroll: true }); } if (event.key !== 'Escape') event.stopPropagation(); return; }
      const id = event.target.closest('[data-node]')?.dataset.node;
      if (event.target !== cardOf(id || '')) return;
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (event.key === 'Enter') { event.preventDefault(); if (id.startsWith('outcome:')) (options.openOutcome ? options.openOutcome(id.slice(8)) : editName(id)); else options.open?.(id); }
      else if ((event.key === 'Delete' || event.key === 'Backspace') && editable) { event.preventDefault(); event.stopPropagation(); remove(id); }
      else if (event.key === 'Escape' && selected) { event.stopPropagation(); select(''); }
      else if (step && editable && !narrow()) { event.preventDefault(); const at = places.get(id), by = event.shiftKey ? 60 : 12; change(() => { const g = graph(); if (!g.placed) places.forEach((place, node) => g.move(node, place)); g.move(id, { x: at.x + step[0] * by, y: at.y + step[1] * by }); }); }
    });
    el.tabIndex = -1;
    let width = 0, wasNarrow = null;
    const watch = root.ResizeObserver ? new ResizeObserver(() => {
      if (!alive || !el.clientWidth || el.clientWidth === width && !fitted) return;
      width = el.clientWidth;
      if (wasNarrow !== narrow()) { wasNarrow = narrow(); draw({ settle: true }); fit(); } else if (fitted) fit(); else applyView();
    }) : null;
    draw({ settle: true });
    wasNarrow = narrow(); width = el.clientWidth;
    fit();
    if (options.current?.()) select(options.current(), {});
    watch?.observe(el);
    return {
      element: el,
      refresh: (how) => draw(how),
      fit: () => fit(true),
      select: (id) => select(id, { reveal: true }),
      get selected() { return selected; },
      destroy() { alive = false; cancelAnimationFrame(frame); watch?.disconnect(); closeRule(); el.remove(); }
    };
  }

  root.FMWorkflowMap = { version: 1, mount, ruleWords, opName };
})();

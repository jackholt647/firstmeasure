/* libraries/flows/workflow-canvas.js
 * Where a workflow is edited by looking at it (docs/architecture/flows.md, "One editor"): its steps as cards in one long
 * scroll, the way they play (stage.js), with the words changed where they stand. One canvas for every kind of workflow:
 * a staff workflow and a call script (flow-editor.js) and a document's (doc-workflow/firstmate-workflow-editor.js). It
 * knows nothing about how a workflow is stored: what is on it and every change go through the host's adapter.
 *
 *   left    every step as a tree, branches under the answer that leads to them; hovering one lights up the ways to it
 *   middle  the way being looked at, card after card. Where it forks, the answers are buttons: pressing one shows that way
 *
 *   const canvas = FirstMateWorkflowCanvas.mount(host, adapter)
 *   canvas.refresh()   canvas.select(stepId, lineId, { still })   canvas.stepId   canvas.lineId   canvas.destroy()
 *
 * The adapter (reads are called on every refresh, writes tell the host, which records the change and calls `refresh`):
 *   readOnly, kind()                        'call' marks lines to say
 *   graph()                                 FMWorkflowGraph.of(...) of the definition as it is now
 *   lines(stepId)                           [{ id, kind, text, label, src, icon, name, note, options, input, bad, badge }]; kinds drawn here:
 *                                           say, note, heading, image, divider, ask, choice, chip; anything else by `draw`
 *   draw(stepId, line, el)                  puts a line's real renderer in `el` (it is not answered here); may return a cleanup
 *   html(text), read(node)                  a text with its filled-in values as pills, and back
 *   ruleWords(exit), bad(stepId)            what a rule says; whether something in a step needs attention
 *   quick(stepId)                           [{ kind, label, icon }] the lines offered under a step
 *   write(stepId, lineId, field, value)     field: title (no line), text, label, option:<n>
 *   add(stepId, kind, index) -> lineId      more(anchor, stepId, index)   the menu with every kind
 *   move(from, lineId, to, index)           menu(anchor, stepId, lineId)  what else can be done to a line, or a step
 *   remove(stepId, lineId)                  addAnswer(stepId, lineId)     addStep(stepId, exitId) -> stepId
 *   target(anchor, stepId, exitId)          picks where a way goes        values(anchor, insert)   picks a value to fill in
 *   onPick(stepId, lineId, { settings })    what is selected changed; `settings` asks for its settings
 *   openOutcome(id)
 */
(function(){
  const root = window;
  if (root.FirstMateWorkflowCanvas) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  const L = (key, fallback, values) => root.PlatformLanguage?.text?.('flows', `wc_${key}`, fallback, values) ?? String(fallback).replace(/\{(\w+)\}/g, (all, name) => values?.[name] ?? all);
  const calm = () => !!root.matchMedia?.('(prefers-reduced-motion:reduce)').matches;

  const css = `
.wfc{container:wfc/inline-size;position:relative;flex:1;min-width:0;min-height:0;height:100%;display:flex;border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;overflow:hidden;background:var(--fm-surface-2,#f8fafc)}
.wfc *{box-sizing:border-box}
.wfc-tree{flex:none;width:232px;min-height:0;overflow:auto;padding:14px 8px 24px;border-right:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);scrollbar-width:thin}
.wfc-node{position:relative;display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:5px 8px;border:0;border-radius:9px;background:transparent;color:var(--fm-text-2,#344054);font:inherit;font-size:13px;font-weight:650;text-align:left;cursor:pointer}
.wfc-node>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wfc-node small{display:block;font-size:11px;font-weight:650;color:var(--fm-text-3,#667085);overflow:hidden;text-overflow:ellipsis}
.wfc-node>.wfc-flag{flex:none;font-size:11px}.wfc-node>b{flex:none;width:7px;height:7px;border-radius:50%;background:var(--fm-border-strong,#d0d5dd);transition:background .2s,transform .2s}
.wfc-node[data-on]>b{background:var(--primary,#d93025)}
.wfc-node:hover{background:var(--fm-hover,#f2f4f7)}
.wfc-node[data-lit]{background:color-mix(in srgb,var(--primary,#d93025) 9%,transparent)}
.wfc-node[aria-current=true]{background:color-mix(in srgb,var(--primary,#d93025) 12%,transparent);color:var(--primary-readable,var(--primary,#d93025))}
.wfc-node[aria-current=true]>b{transform:scale(1.45)}
.wfc-node.is-ref{color:var(--fm-text-3,#667085);font-weight:550}.wfc-node.is-ref>b{background:none;border:1.5px solid var(--fm-border-strong,#d0d5dd)}
.wfc-node.is-end{color:var(--fm-text-3,#667085);font-weight:600}.wfc-node.is-end>b{border-radius:2px;background:var(--wfc-end,#667085)}
.wfc-node i.bad{flex:none;color:var(--fm-warning,#dc6803);font-size:11px}
.wfc-tree h4{margin:16px 8px 6px;font-size:12px;font-weight:700;color:var(--fm-text-3,#667085)}
.wfc-main{position:relative;flex:1;min-width:0;min-height:0}
.wfc .fms{border-radius:0;background:transparent}
.wfc-steps{position:absolute;left:12px;top:12px;z-index:5;display:none;align-items:center;gap:8px;height:36px;padding:0 13px;border:1px solid var(--fm-border,#e4e7ec);border-radius:11px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:700;cursor:pointer;box-shadow:0 2px 8px rgba(16,24,40,.08)}
.wfc .fms-title,.wfc [data-f]{outline:none;border-radius:7px}
.wfc .fmdw-field-label{font-size:14px;font-weight:700;line-height:1.4;letter-spacing:0;text-transform:none;color:inherit}
.wfc:not([data-readonly]) [data-f]{cursor:text;min-width:1ch;transition:box-shadow .12s,background .12s}
.wfc:not([data-readonly]) :is(.fms-title,.wfc-line [data-f]):hover{background:color-mix(in srgb,var(--fm-text,#101828) 4%,transparent)}
.wfc [data-f]:focus{background:color-mix(in srgb,var(--fm-text,#101828) 4%,transparent)}
.wfc [data-f][data-empty]::before{content:attr(data-hint)!important;color:var(--fm-text-4,#98a2b3);font-weight:550;pointer-events:none;position:absolute;text-transform:none;font-size:inherit;letter-spacing:0}
.wfc .fms-way [data-f][data-empty]::before{position:static}
.wfc-tok{display:inline-block;margin:0 1px;padding:0 8px;border-radius:999px;background:color-mix(in srgb,#444ce7 11%,var(--fm-surface,#fff));color:var(--fm-info,#3538cd);font-size:.86em;font-weight:750;line-height:1.5;white-space:nowrap;user-select:all}
.wfc-tok.ans{background:color-mix(in srgb,#17b26a 13%,var(--fm-surface,#fff));color:var(--fm-success,#067647)}
.wfc-line{position:relative;border-radius:10px;scroll-margin:90px}
.wfc-line::before{content:"";position:absolute;inset:-7px -11px;border-radius:13px;border:1.5px solid transparent;pointer-events:none;transition:border-color .12s}
.wfc:not([data-readonly]) .wfc-line:hover::before{border-color:var(--fm-border,#e4e7ec)}
.wfc-line[data-picked]::before{border-color:var(--primary-readable,var(--primary,#d93025))!important}
.wfc-line[data-bad]::before{border-color:var(--fm-warning,#f79009)}
.wfc-line[data-dragging]{opacity:.35}
.wfc-grip{position:absolute;right:calc(100% + 13px);top:-1px;width:24px;height:28px;display:grid;place-items:center;border:0;border-radius:7px;background:transparent;color:var(--fm-text-4,#98a2b3);cursor:grab;opacity:0;touch-action:none;transition:opacity .12s;padding:0}
.wfc-line:is(:hover,[data-picked])>.wfc-grip,.wfc-grip:focus-visible{opacity:1}.wfc-grip:hover{background:var(--fm-hover,#f2f4f7)}
.wfc-tools{position:absolute;right:-6px;bottom:calc(100% + 11px);z-index:4;display:none;gap:2px;padding:3px;border-radius:11px;border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);box-shadow:0 6px 20px rgba(16,24,40,.14)}
.wfc-line[data-picked]>.wfc-tools{display:flex}
.wfc-tools button{height:30px;min-width:30px;padding:0 8px;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:0;border-radius:8px;background:transparent;color:var(--fm-text-2,#475467);font:inherit;font-size:12.5px;font-weight:700;cursor:pointer}
.wfc-tools button:hover{background:var(--fm-hover,#f2f4f7)}
.wfc-real{pointer-events:none;user-select:none;min-width:0}.wfc-real:empty::after{content:"";display:block;height:46px;border-radius:12px;background:var(--fm-surface-2,#f2f4f7)}
.wfc-chip{display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:13px;background:var(--fm-surface-2,#f8fafc);cursor:pointer}
.wfc-chip>i{flex:none;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:color-mix(in srgb,var(--primary,#d93025) 11%,var(--fm-surface,#fff));color:var(--primary-readable,var(--primary,#d93025));font-size:14px}
.wfc-chip>span{min-width:0;font-size:14.5px;font-weight:750;color:var(--fm-text,#101828);line-height:1.35;overflow-wrap:anywhere}
.wfc-chip small{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:1px;font-size:13px;font-weight:550;color:var(--fm-text-3,#667085);white-space:pre-wrap}
.wfc-cond{display:inline-flex;align-items:center;gap:6px;margin-bottom:6px;font-size:12px;font-weight:650;color:var(--fm-text-3,#667085)}
.wfc-box{position:relative;height:46px;display:flex;align-items:center;justify-content:space-between;padding:0 14px;border:1.5px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text-4,#98a2b3);font-size:15px;cursor:pointer}
.wfc-box.is-tall{height:76px;align-items:flex-start;padding-top:12px}
.wfc .fms-way{position:relative}.wfc .fms-way.is-static{cursor:pointer}
.wfc .fms-way [data-f]{white-space:pre-wrap;padding:0 2px}.wfc .fms-way[data-chosen=true] [data-f]:is(:hover,:focus){background:rgba(255,255,255,.17)}
.wfc-way-to{flex:none;margin:-4px -9px -4px 0;width:28px;height:28px;border:0;border-radius:8px;background:transparent;color:inherit;opacity:.55;cursor:pointer;font-size:11px;display:grid;place-items:center}.wfc-way-to:hover{opacity:1;background:rgba(127,127,127,.16)}
.wfc-way-to.bad{color:var(--fm-warning,#dc6803);opacity:1}.fms-way[data-chosen=true] .wfc-way-to.bad{color:inherit}
.wfc-more-way{min-height:44px;width:44px;padding:0;border-style:dashed!important;color:var(--fm-text-3,#667085)!important}
.wfc-line+.wfc-line{margin-top:4px}
.wfc-add{display:flex;flex-wrap:wrap;gap:6px;margin-top:18px}
.wfc-add button{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 11px;border:1px dashed var(--fm-border-strong,#d0d5dd);border-radius:9px;background:transparent;color:var(--fm-text-3,#667085);font:inherit;font-size:12.5px;font-weight:650;cursor:pointer;transition:color .12s,border-color .12s,background .12s}
.wfc-add button:hover{color:var(--primary-readable,var(--primary,#d93025));border-color:currentColor;background:var(--fm-surface,#fff)}
.fms-card:not([data-state=now]) .wfc-add{display:none}
.wfc-ways{margin-top:20px;padding-top:16px;border-top:1px solid var(--fm-border,#e4e7ec);display:flex;flex-direction:column;gap:9px}
.wfc-ways>b{font-size:12.5px;font-weight:700;color:var(--fm-text-3,#667085)}
.wfc-out{display:flex;align-items:center;gap:8px;margin-top:18px;padding-top:14px;border-top:1px solid var(--fm-border,#e4e7ec)}
.wfc-to{display:inline-flex;align-items:center;gap:8px;min-width:0;max-width:100%;min-height:36px;padding:6px 12px;border:1px solid transparent;border-radius:10px;background:transparent;color:var(--fm-text-3,#667085);font:inherit;font-size:13px;font-weight:700;cursor:pointer;text-align:left}
.wfc-to:not(:disabled):hover{border-color:var(--fm-border,#e4e7ec);background:var(--fm-surface-2,#f8fafc)}.wfc-to>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wfc-to:disabled{cursor:default}
.wfc-to .fms-flag{min-height:26px;padding:0 11px;font-size:12.5px;background:var(--wfc-end,#667085)}
.wfc:not([data-readonly]) .fms-title{margin-right:40px}
.wfc-menu{position:absolute;right:16px;top:17px;flex:none;width:34px;height:34px;border:0;border-radius:9px;background:transparent;color:var(--fm-text-3,#667085);cursor:pointer}.wfc-menu:hover{background:var(--fm-hover,#f2f4f7)}
.wfc .fms-gap button{position:relative;z-index:1;width:28px;height:28px;border-radius:50%;border:1px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);cursor:pointer;opacity:0;transform:scale(.8);transition:opacity .14s,transform .14s;font-size:12px}
.wfc .fms-gap:hover button,.wfc .fms-gap button:focus-visible{opacity:1;transform:none}.wfc .fms-gap button:hover{color:var(--on-primary,#fff);background:var(--primary,#d93025);border-color:transparent}
.wfc-drop{position:absolute;z-index:9;height:3px;border-radius:3px;background:var(--primary,#d93025);pointer-events:none}
.wfc :is(button,.wfc-chip,.wfc-box):focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:1px}
.wfc-scrim{display:none}
.wfc .fmdw-vars :is(button,input,select,textarea):disabled{opacity:1}
@container wfc (max-width:900px){
  .wfc-tree{position:absolute;inset:0 auto 0 0;z-index:7;width:min(290px,84%);box-shadow:0 0 40px rgba(16,24,40,.2);transform:translateX(-106%);visibility:hidden;transition:transform .26s cubic-bezier(.2,.8,.25,1),visibility 0s .26s}
  .wfc-tree[data-open]{transform:none;visibility:visible;transition:transform .26s cubic-bezier(.2,.8,.25,1)}
  .wfc-tree[data-open]~.wfc-scrim{display:block;position:absolute;inset:0;z-index:6;background:rgba(16,24,40,.28)}
  .wfc-steps{display:inline-flex}
  .wfc .fms-track{padding-top:60px}
}
@container wfc (max-width:640px){
  .wfc-grip{right:auto;left:-9px;top:auto;bottom:calc(100% + 12px);background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);width:36px;height:36px;display:none}.wfc-line[data-picked]>.wfc-grip{display:grid}
  .wfc-line::before{inset:-6px -8px}
  .wfc-tools button{height:36px;min-width:36px}.wfc-add button{height:38px}
  .wfc .fms-gap button{opacity:1;transform:none}
}
@media (hover:none){.wfc .fms-gap button{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.wfc *{transition:none!important}}
`;
  function ensureStyles(){
    if (document.getElementById('fm-workflow-canvas-css')) return;
    const style = document.createElement('style'); style.id = 'fm-workflow-canvas-css'; style.textContent = css; document.head.appendChild(style);
  }

  function mount(host, adapter){
    ensureStyles();
    const readOnly = !!adapter.readOnly, box = document.createElement('div');
    box.className = 'wfc'; if (readOnly) box.dataset.readonly = '';
    box.innerHTML = `<nav class="wfc-tree" aria-label="${esc(L('steps', 'Steps'))}"></nav><div class="wfc-scrim"></div><div class="wfc-main"><button type="button" class="wfc-steps" data-steps><i class="fas fa-list" aria-hidden="true"></i><span></span></button></div>`;
    host.append(box);
    const tree = box.querySelector('.wfc-tree'), main = box.querySelector('.wfc-main'), stepsButton = box.querySelector('.wfc-steps');
    const chosen = new Map(), cards = new Map();
    let now = '', picked = '', alive = true, settling = 0, graph = null, path = [], drag = null, writing = null;
    const deck = root.FirstMateStage.deck(main, { layout: 'cards', kind: adapter.kind() === 'call' ? 'call' : 'workflow', editing: true, fill: true, onScroll });
    const editable = (field, hint, extra = '') => readOnly ? extra : `contenteditable="true" role="textbox" spellcheck="true" data-f="${esc(field)}" data-hint="${esc(hint)}" ${extra}`;
    const put = (text) => text ? adapter.html(text) : '';

    // ── The way being looked at ──
    const nextOf = (exits) => exits.find((exit) => exit.kind === 'next');
    /** Where a way leads: an answer that goes nowhere of its own carries on where the step does. */
    const leads = (exit, exits) => exit?.target || (exit?.kind === 'option' ? nextOf(exits)?.target : null) || { end: true };
    function wayOf(step, seen){
      const picks = step.exits.filter((exit) => exit.kind !== 'block'), held = picks.find((exit) => exit.id === chosen.get(step.id));
      if (held) return held;
      const forks = picks.filter((exit) => exit.kind !== 'next');
      return forks.find((exit) => { const to = leads(exit, step.exits); return to.step && !seen.has(to.step); }) || forks[0] || nextOf(picks) || step.exits[0] || null;
    }
    function readPath(){
      const ids = [], seen = new Set();
      let at = graph.start();
      while (at && !seen.has(at)) {
        const step = byId.get(at); if (!step) break;
        ids.push(at); seen.add(at);
        const way = wayOf(step, seen); if (way) ways.set(at, way.id);
        at = way ? leads(way, step.exits).step : '';
      }
      return ids;
    }
    let byId = new Map(), ways = new Map();
    /** The way that comes through a step: every fork before it is turned towards it. */
    function turnTo(id){
      if (path.includes(id)) return;
      const from = new Map([[graph.start(), null]]), queue = [graph.start()];
      while (queue.length && !from.has(id)) {
        const at = queue.shift(), step = byId.get(at); if (!step) continue;
        for (const exit of step.exits) { const to = leads(exit, step.exits).step; if (to && !from.has(to)) { from.set(to, { at, exit: exit.id }); queue.push(to); } }
      }
      for (let hop = from.get(id); hop; hop = from.get(hop.at)) chosen.set(hop.at, hop.exit);
    }
    function before(id){
      const found = new Set(), queue = [id], leadsTo = new Map();
      for (const step of byId.values()) for (const exit of step.exits) { const to = leads(exit, step.exits).step; if (to) (leadsTo.get(to) || leadsTo.set(to, new Set()).get(to)).add(step.id); }
      while (queue.length) for (const from of leadsTo.get(queue.shift()) || []) if (!found.has(from)) { found.add(from); queue.push(from); }
      return found;
    }

    // ── The tree ──
    const titleOf = (step) => step.title || L('step_n', 'Step {n}', { n: step.n });
    function drawTree(){
      const seen = new Set(), rows = [], outcome = (id) => graph.outcomes().find((entry) => entry.id === id);
      // What ends a step for good leaves nothing after it.
      const waysOut = (step) => { const ends = step.exits.filter((exit) => exit.kind === 'block'); return ends.length && step.exits.every((exit) => ['block', 'next'].includes(exit.kind)) ? ends.slice(0, 1) : step.exits; };
      // Where a step can only end one way, its own row says so with a flag; an end of a fork is a row of its own.
      const endOf = (step) => { const exits = waysOut(step), places = new Set(exits.map((exit) => JSON.stringify(leads(exit, exits)))); return places.size === 1 ? outcome(leads(exits[0], exits).outcome) : null; };
      const node = (step, depth, by, ref, end = endOf(step)) => `<button type="button" class="wfc-node ${ref ? 'is-ref' : ''}" data-go="${esc(step.id)}" ${path.includes(step.id) && !ref ? 'data-on' : ''} aria-current="${step.id === now && !ref}" style="padding-left:${8 + Math.min(depth, 7) * 15}px" title="${esc(titleOf(step))}"><b aria-hidden="true"></b><span>${by ? `<small>${esc(by)}</small>` : ''}${esc(titleOf(step))}</span>${adapter.bad?.(step.id) && !ref ? '<i class="fas fa-triangle-exclamation bad" aria-hidden="true"></i>' : ''}${end && !ref ? `<i class="fas fa-flag-checkered wfc-flag" style="color:${esc(end.color || '#98a2b3')}" title="${esc(end.label)}" aria-label="${esc(end.label)}"></i>` : ''}</button>`;
      const visit = (id, depth, by = '') => {
        const found = byId.get(id), step = found && { ...found, exits: waysOut(found) }; if (!step) return;
        if (seen.has(id)) { rows.push(node(step, depth, by, true)); return; }
        seen.add(id); rows.push(node(step, depth, by));
        const forks = step.exits.filter((exit) => exit.kind !== 'next'), on = nextOf(step.exits), ends = [];
        const places = new Set(step.exits.map((exit) => JSON.stringify(leads(exit, step.exits)))), split = places.size > 1;
        const named = new Map();
        for (const exit of split ? forks : []) { const to = leads(exit, step.exits), key = JSON.stringify(to); if (!named.has(key)) named.set(key, { to, by: [] }); named.get(key).by.push(exit.kind === 'rule' ? adapter.ruleWords(exit) : exit.label || ''); }
        // Where the answers come back together is the trunk again: it reads on under the fork, not inside its first branch.
        const trunk = leads(on, step.exits).step;
        for (const { to, by: names } of named.values()) {
          if (to.step && to.step === trunk) continue;
          if (to.step) visit(to.step, depth + 1, names.filter(Boolean).join(', '));
          else { const end = to.outcome && outcome(to.outcome); ends.push(''); rows.push(`<button type="button" class="wfc-node is-end" ${end ? `data-outcome="${esc(end.id)}"` : `data-go="${esc(id)}"`} style="padding-left:${8 + Math.min(depth + 1, 7) * 15}px;--wfc-end:${esc(end?.color || '#98a2b3')}"><b aria-hidden="true"></b><span><small>${esc(names.filter(Boolean).join(', '))}</small>${esc(end?.label || L('ends', 'Ends here'))}</span></button>`); }
        }
        const last = !split ? leads(step.exits[0], step.exits) : on ? leads(on, step.exits) : null;
        if (last?.step) visit(last.step, depth);
        else if (last?.outcome && split) { const end = outcome(last.outcome); if (end) rows.push(`<button type="button" class="wfc-node is-end" data-outcome="${esc(end.id)}" style="padding-left:${8 + Math.min(depth, 7) * 15}px;--wfc-end:${esc(end.color || '#98a2b3')}"><b aria-hidden="true"></b><span>${esc(end.label)}</span></button>`); }
      };
      visit(graph.start(), 0);
      const loose = [...byId.values()].filter((step) => !seen.has(step.id));
      if (loose.length) { rows.push(`<h4>${esc(L('not_reached', 'Nothing leads here yet'))}</h4>`); loose.forEach((step) => { if (!seen.has(step.id)) visit(step.id, 0); }); }
      const html = rows.join('');
      if (tree._html !== html) { const at = tree.scrollTop; tree._html = html; tree.innerHTML = html; tree.scrollTop = at; }
      const words = L('step_of', 'Step {n} of {count}', { n: byId.get(now)?.n || 1, count: byId.size }), label = stepsButton.lastElementChild; if (label.textContent !== words) label.textContent = words;
    }
    function markTree(){
      for (const node of tree.querySelectorAll('[data-go]')) node.setAttribute('aria-current', String(node.dataset.go === now && !node.classList.contains('is-ref') && !node.classList.contains('is-end')));
      const words = L('step_of', 'Step {n} of {count}', { n: byId.get(now)?.n || 1, count: byId.size }); stepsButton.lastElementChild.textContent = words;
      const at = tree.querySelector('[aria-current=true]'); if (at && (at.offsetTop < tree.scrollTop || at.offsetTop + at.offsetHeight > tree.scrollTop + tree.clientHeight)) tree.scrollTo({ top: at.offsetTop - tree.clientHeight / 2, behavior: calm() ? 'auto' : 'smooth' });
    }

    // ── A card ──
    const exitsOf = (stepId, lineId) => (byId.get(stepId)?.exits || []).filter((exit) => exit.kind === 'option' && exit.id.startsWith(`option:${lineId}:`));
    function wayHtml(stepId, line, option, index, exit){
      const on = exit ? ways.get(stepId) === exit.id : false, to = exit && leads(exit, byId.get(stepId).exits), step = to?.step && byId.get(to.step), end = to?.outcome && graph.outcomes().find((entry) => entry.id === to.outcome);
      const where = step ? titleOf(step) : end ? end.label : L('ends', 'Ends here');
      return `<span class="fms-way" ${exit ? `data-exit="${esc(exit.id)}" data-chosen="${on}"` : ''}>${option.icon ? `<i class="fas ${esc(option.icon)}" aria-hidden="true"></i>` : ''}<span ${editable(`option:${index}`, L('answer', 'Answer'), option.label ? '' : 'data-empty')}>${esc(option.label)}</span>${exit && !readOnly ? `<button type="button" class="wfc-way-to ${exit.target ? '' : 'is-on'}" data-target="${esc(exit.id)}" title="${esc(L('goes_to', 'Goes to: {step}', { step: where }))}" aria-label="${esc(L('goes_to', 'Goes to: {step}', { step: where }))}"><i class="fas ${end || !step ? 'fa-flag-checkered' : 'fa-arrow-right'}" aria-hidden="true"></i></button>` : ''}</span>`;
    }
    const BOX = { date: 'fa-calendar', address: 'fa-location-dot', phone: 'fa-phone', email: 'fa-at', money: 'fa-dollar-sign', percent: 'fa-percent', number: 'fa-hashtag' };
    function lineHtml(stepId, line){
      const empty = (text) => text ? '' : 'data-empty';
      const cond = line.badge ? `<span class="wfc-cond"><i class="fas fa-eye" aria-hidden="true"></i>${esc(line.badge)}</span>` : '';
      switch (line.kind) {
        case 'heading': return `${cond}<h4 class="fms-h" ${editable('text', L('heading', 'Heading'), empty(line.text))}>${put(line.text)}</h4>`;
        case 'say': return `${cond}${line.heading ? `<h4 class="fms-h" style="margin-bottom:8px" ${editable('heading', L('heading', 'Heading'))}>${put(line.heading)}</h4>` : ''}${line.src ? `<img class="fms-img" style="margin-bottom:12px" src="${esc(line.src)}" alt="">` : ''}<div class="fms-say" data-say="${esc(L('say', 'Say'))}"><div ${editable('text', adapter.kind() === 'call' ? L('say_hint', 'What to say') : L('text_hint', 'Write something'), empty(line.text))}>${put(line.text)}</div></div>`;
        case 'note': return `${cond}<div class="fms-note"><i class="fas fa-circle-info" aria-hidden="true"></i><div style="flex:1;min-width:0" ${editable('text', L('note_hint', 'A tip only the team sees'), empty(line.text))}>${put(line.text)}</div></div>`;
        case 'image': return `${cond}${line.src ? `<img class="fms-img" src="${esc(line.src)}" alt="${esc(line.label || '')}">` : `<div class="wfc-chip"><i class="fas fa-image" aria-hidden="true"></i><span>${esc(L('pick_picture', 'Choose a picture'))}</span></div>`}`;
        case 'divider': return `${cond}<hr class="fms-hr">`;
        case 'choice': case 'ask': {
          const exits = exitsOf(stepId, line.id), list = line.options || [], pick = line.kind === 'choice' || ['select', 'multi'].includes(line.input);
          const answers = line.input === 'yes_no' ? [L('yes', 'Yes'), L('no', 'No')].map((label) => `<span class="fms-way is-static">${esc(label)}</span>`).join('')
            : list.map((option, index) => wayHtml(stepId, line, option, index, exits[index])).join('') + (readOnly ? '' : `<button type="button" class="fms-way wfc-more-way" data-add-answer title="${esc(L('add_answer', 'Add an answer'))}" aria-label="${esc(L('add_answer', 'Add an answer'))}"><i class="fas fa-plus" aria-hidden="true"></i></button>`);
          return `${cond}<div class="fms-q"><b style="position:relative" ${editable('label', L('question', 'Question'), empty(line.label))}>${esc(line.label || '')}</b>${pick || line.input === 'yes_no' ? `<span class="fms-ways"${['cards', 'list'].includes(line.look) ? ` data-look="${line.look}"` : ''}>${answers}</span>` : `<div class="wfc-box ${line.input === 'paragraph' ? 'is-tall' : ''}"><span>${esc(line.note || '')}</span>${BOX[line.input] ? `<i class="fas ${BOX[line.input]}" aria-hidden="true"></i>` : ''}</div>`}</div>`;
        }
        case 'outcome': return `${cond}<span class="fms-flag" style="background:${esc(line.color || '#667085')}"><i class="fas fa-flag-checkered" aria-hidden="true"></i>${esc(line.label || L('pick_outcome', 'Choose how it ends'))}</span>`;
        case 'chip': return `${cond}<div class="wfc-chip"><i class="fas ${esc(line.icon || 'fa-square')}" aria-hidden="true"></i><span>${esc(line.label || line.name || '')}${line.note ? `<small>${esc(line.note)}</small>` : ''}</span></div>`;
        default: return `${cond}<div class="wfc-real" inert></div>`;
      }
    }
    const TEXT = new Set(['say', 'note', 'heading']);
    const tools = (line) => readOnly ? '' : `<span class="wfc-tools" role="toolbar">${TEXT.has(line.kind) && adapter.values ? `<button type="button" data-do="value"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('value', 'Value'))}</button>` : ''}${line.settings === false ? '' : `<button type="button" data-do="settings" title="${esc(L('settings', 'Settings'))}" aria-label="${esc(L('settings', 'Settings'))}"><i class="fas fa-sliders" aria-hidden="true"></i></button>`}<button type="button" data-do="menu" title="${esc(L('more', 'More'))}" aria-label="${esc(L('more', 'More'))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button><button type="button" data-do="remove" title="${esc(L('remove', 'Remove'))}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button></span>`;
    function drawLine(entry, stepId, line){
      const sig = JSON.stringify([line, line.options ? exitsOf(stepId, line.id).map((exit) => [exit.id, exit.target, ways.get(stepId) === exit.id, titleOf(byId.get(exit.target?.step) || { n: 0 })]) : 0]);
      if (entry.sig === sig) return;
      const typing = entry.node.contains(document.activeElement) && document.activeElement.matches('[data-f]') ? document.activeElement : null;
      // Somebody is writing here and what is written is what is stored: only what is around it is drawn again.
      if (typing && writing && writing.line === line.id && writing.step === stepId && entry.kind === line.kind && (entry.options || 0) === (line.options?.length || 0)) { entry.sig = sig; return; }
      entry.sig = sig; entry.kind = line.kind; entry.options = line.options?.length || 0;
      const known = ['heading', 'say', 'note', 'image', 'divider', 'choice', 'ask', 'chip', 'outcome'].includes(line.kind), caret = typing?.dataset.f;
      if (!known && entry.real && entry.node.querySelector('.wfc-real')) { clearTimeout(entry.timer); entry.timer = setTimeout(() => real(entry, stepId, line), 260); return; }
      entry.clean?.(); entry.clean = null;
      entry.node.innerHTML = `${readOnly ? '' : `<button type="button" class="wfc-grip" tabindex="-1" aria-label="${esc(L('drag', 'Drag to move'))}"><i class="fas fa-grip-vertical" aria-hidden="true"></i></button>`}${lineHtml(stepId, line)}${tools(line)}`;
      entry.node.toggleAttribute('data-bad', !!line.bad);
      if (!known) real(entry, stepId, line);
      if (caret) { const again = entry.node.querySelector(`[data-f="${CSS.escape(caret)}"]`); if (again) toEnd(again); }
    }
    function real(entry, stepId, line){
      const slot = entry.node.querySelector('.wfc-real'); if (!alive || !slot) return;
      const next = document.createElement('div'); next.className = 'wfc-real'; next.inert = true; next.style.minHeight = `${slot.offsetHeight}px`;
      entry.clean?.(); entry.real = true; slot.replaceWith(next);
      try { entry.clean = adapter.draw(stepId, line, next) || null; } catch (error) { console.warn('[workflow] a line could not be drawn', line.kind, error); }
      setTimeout(() => { next.style.minHeight = ''; }, 900);
    }
    function card(step){
      let entry = cards.get(step.id);
      if (!entry) {
        const el = document.createElement('div'); el.dataset.step = step.id;
        el.innerHTML = `<h3 class="fms-title" ${editable('title', L('step_name', 'Name this step'))}></h3><div class="fms-lines"></div><div data-more></div>${readOnly ? '' : `<button type="button" class="wfc-menu" data-step-menu title="${esc(L('step_more', 'This step'))}" aria-label="${esc(L('step_more', 'This step'))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>`}`;
        entry = { el, lines: new Map(), more: '' }; cards.set(step.id, entry);
      }
      const title = entry.el.firstElementChild, name = step.named === false ? '' : step.title;
      if (document.activeElement !== title && title.textContent !== name) title.textContent = name;
      title.toggleAttribute('data-empty', !title.textContent);
      const list = adapter.lines(step.id), holder = entry.el.querySelector('.fms-lines'), ids = new Set(list.map((line) => line.id));
      for (const [id, line] of entry.lines) if (!ids.has(id)) { line.clean?.(); clearTimeout(line.timer); line.node.remove(); entry.lines.delete(id); }
      const rows = list.some((line) => line.width); if (holder.hasAttribute('data-rows') !== rows) holder.toggleAttribute('data-rows', rows);
      let at = holder.firstElementChild;
      for (const line of list) {
        let row = entry.lines.get(line.id);
        if (!row) { const node = document.createElement('div'); node.className = 'wfc-line'; node.dataset.line = line.id; row = { node }; entry.lines.set(line.id, row); }
        if (row.node === at) at = at.nextElementSibling; else holder.insertBefore(row.node, at);
        drawLine(row, step.id, line);
        if ((row.node.dataset.width || '') !== (line.width || '')) { if (line.width) row.node.dataset.width = line.width; else delete row.node.dataset.width; }
        const on = step.id === now && line.id === picked; if (row.node.hasAttribute('data-picked') !== on) row.node.toggleAttribute('data-picked', on);
      }
      const exits = step.exits, rules = exits.filter((exit) => exit.kind === 'rule'), on = nextOf(exits), ends = exits.filter((exit) => exit.kind === 'block'), forks = exits.some((exit) => exit.kind === 'option');
      const place = (exit) => { const to = leads(exit, exits), next = to.step && byId.get(to.step), end = to.outcome && graph.outcomes().find((row) => row.id === to.outcome); return { next, html: next ? `<i class="fas fa-arrow-right" aria-hidden="true"></i><span>${esc(titleOf(next))}</span>` : `<span class="fms-flag" ${end ? `style="--wfc-end:${esc(end.color || '#667085')}"` : ''}><i class="fas fa-flag-checkered" aria-hidden="true"></i>${esc(end?.label || L('ends', 'Ends here'))}</span>` }; };
      const quick = readOnly ? '' : `<div class="wfc-add">${adapter.quick(step.id).map((entry_) => `<button type="button" data-add="${esc(entry_.kind)}"><i class="fas ${esc(entry_.icon)}" aria-hidden="true"></i>${esc(entry_.label)}</button>`).join('')}<button type="button" data-add-more aria-haspopup="menu"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('more', 'More'))}</button></div>`;
      const fork = rules.length ? `<div class="wfc-ways"><b>${esc(L('then', 'Then, depending on the answers'))}</b><span class="fms-ways">${[...rules, ...(on ? [on] : [])].map((exit) => `<span class="fms-way is-static" data-exit="${esc(exit.id)}" data-chosen="${ways.get(step.id) === exit.id}">${esc(exit.kind === 'rule' ? adapter.ruleWords(exit) : L('otherwise', 'Otherwise'))}${readOnly ? '' : `<button type="button" class="wfc-way-to" data-target="${esc(exit.id)}" title="${esc(L('goes_to', 'Goes to: {step}', { step: place(exit).next ? titleOf(place(exit).next) : L('ends', 'Ends here') }))}" aria-label="${esc(L('goes_to', 'Goes to: {step}', { step: '' }))}"><i class="fas ${place(exit).next ? 'fa-arrow-right' : 'fa-flag-checkered'}" aria-hidden="true"></i></button>`}</span>`).join('')}</span></div>` : '';
      const out = !rules.length && on && !ends.length ? `<div class="wfc-out"><button type="button" class="wfc-to" data-target="next" ${readOnly ? 'disabled' : ''}>${forks ? `<span>${esc(L('else', 'Any other answer'))}</span>` : ''}${place(on).html}${readOnly ? '' : '<i class="fas fa-chevron-down" aria-hidden="true" style="font-size:10px"></i>'}</button></div>` : '';
      const more = quick + fork + out;
      if (entry.more !== more) { entry.more = more; entry.el.querySelector(':scope>[data-more]').innerHTML = more; }
      return { id: step.id, title: titleOf(step), n: step.n, state: step.id === now ? 'now' : path.indexOf(step.id) < path.indexOf(now) ? 'done' : 'next', el: entry.el };
    }

    // ── Drawing ──
    function refresh({ still = false, hold = true } = {}){
      if (!alive) return;
      graph = adapter.graph(); byId = new Map(graph.steps().map((step) => [step.id, step])); ways = new Map();
      if (!byId.has(now)) { now = path.filter((id) => byId.has(id)).at(-1) || graph.start(); picked = ''; hold = false; }
      path = readPath();
      if (!path.includes(now)) { turnTo(now); ways = new Map(); path = readPath(); }
      const shown = path.includes(now) ? path : [...path, now];
      if (picked && !adapter.lines(now).some((line) => line.id === picked)) picked = '';
      for (const [id, entry] of cards) if (!byId.has(id)) { entry.lines.forEach((line) => { line.clean?.(); clearTimeout(line.timer); }); cards.delete(id); }
      deck.set(shown.map((id) => card(byId.get(id))), { now, still, hold: hold && deck.cards.length > 0 });
      if (!readOnly) for (const id of shown) { const gap = deck.gapOf(id); if (gap && !gap.firstElementChild) gap.innerHTML = `<button type="button" data-insert title="${esc(L('add_step', 'Add a step here'))}" aria-label="${esc(L('add_step', 'Add a step here'))}"><i class="fas fa-plus" aria-hidden="true"></i></button>`; }
      drawTree();
    }
    function mark(){
      for (const [id, entry] of cards) { const node = deck.cardOf(id); if (node) { const state = id === now ? 'now' : path.indexOf(id) < path.indexOf(now) ? 'done' : 'next'; if (node.dataset.state !== state) node.dataset.state = state; } entry.lines.forEach((line, lineId) => line.node.toggleAttribute('data-picked', id === now && lineId === picked)); }
      markTree();
    }
    /** What a person has scrolled to is the step they are on. */
    function onScroll(){
      clearTimeout(settling);
      settling = setTimeout(() => {
        if (!alive || deck.view._glide || drag || box.contains(document.activeElement) && document.activeElement.matches('[data-f]')) return;
        const id = deck.nearest(); if (!id || id === now) return;
        now = id; picked = ''; deck.set(deck.cards.map((entry) => ({ ...entry, state: id === entry.id ? 'now' : path.indexOf(entry.id) < path.indexOf(id) ? 'done' : 'next' })), { now, hold: true }); mark(); adapter.onPick(now, '', {});
      }, 130);
    }
    function select(stepId, lineId = '', { still = false, settings = false, quiet = false } = {}){
      if (!byId.has(stepId)) return;
      const moved = stepId !== now; now = stepId; picked = lineId;
      if (!path.includes(stepId)) refresh({ still, hold: false });
      else { mark(); if (moved) refresh({ still, hold: false }); }
      if (lineId) { const node = cards.get(stepId)?.lines.get(lineId)?.node; if (node && !moved) deck.reveal(node, { still }); else if (node) void deck.go(stepId, { still }).then(() => { if (alive && now === stepId && picked === lineId) deck.reveal(node, { still }); }); }
      if (!quiet) adapter.onPick(now, picked, { settings });
    }

    // ── Writing ──
    function toEnd(node){ node.focus({ preventScroll: true }); const range = document.createRange(); range.selectNodeContents(node); range.collapse(false); const at = getSelection(); at.removeAllRanges(); at.addRange(range); }
    const placeOf = (node) => { const step = node.closest('[data-step]')?.dataset.step || '', line = node.closest('.wfc-line')?.dataset.line || ''; return { step, line }; };
    function onInput(event){
      const field = event.target.closest('[data-f]'); if (!field) return;
      const { step, line } = placeOf(field), name = field.dataset.f, value = name === 'text' || name === 'heading' ? adapter.read(field) : field.textContent.replace(/\s+/g, ' ');
      field.toggleAttribute('data-empty', !field.textContent.trim() && !field.querySelector('.wfc-tok')); if (field.hasAttribute('data-empty') && field.innerHTML && !field.textContent.trim()) field.textContent = '';
      writing = { step, line }; adapter.write(step, line, name, value); writing = null;
      // "{" in its words offers what can be filled in, in its place; typing on leaves it a bracket.
      if (event.data === '{' && name === 'text' && adapter.values) { keepCaret(); if (caret?.startOffset) { caret = caret.cloneRange(); caret.setStart(caret.startContainer, caret.startOffset - 1); insertValue(field, step, line); } }
    }
    function onFocus(event){
      const field = event.target.closest('[data-f]'); if (!field) return;
      const { step, line } = placeOf(field);
      if (step !== now || line !== picked) { const far = step !== now; now = step; picked = line; if (far) refresh({ hold: true }); else mark(); adapter.onPick(now, picked, {}); }
    }
    function onBlur(event){ const field = event.target.closest('[data-f]'); if (!field) return; const { step } = placeOf(field), entry = cards.get(step); entry?.lines.forEach((line) => { if (line.node.contains(field)) line.sig = ''; });
      // The words are drawn again as they are stored (a typed [first name] as its pill), once whatever took the focus away has had its click.
      const settle = () => setTimeout(() => { if (alive && !(box.contains(document.activeElement) && document.activeElement.matches('[data-f]'))) refresh(); }, 0);
      if (pressed) addEventListener('pointerup', () => setTimeout(settle, 0), { once: true, capture: true }); else settle();
    }
    function onPaste(event){ const field = event.target.closest('[data-f]'); if (!field) return; event.preventDefault(); const text = event.clipboardData.getData('text/plain'); document.execCommand('insertText', false, field.dataset.f === 'text' ? text.replace(/\r/g, '') : text.replace(/\s+/g, ' ')); }
    function focusLine(stepId, lineId){ requestAnimationFrame(() => { const node = cards.get(stepId)?.lines.get(lineId)?.node, field = node?.querySelector('[data-f]'); if (field && root.matchMedia?.('(pointer:fine)').matches) { toEnd(field); if (field.textContent) getSelection().selectAllChildren(field); } if (node) deck.reveal(node); }); }
    function addLine(stepId, kind, index, anchor){
      // Some kinds are nothing until it is said which one (a widget): that is asked first, then the line is added.
      if (adapter.first?.(kind, anchor, (which) => addLine(stepId, which, index))) return;
      const id = adapter.add(stepId, kind, index); if (!id) return;
      now = stepId; picked = id; refresh(); mark(); adapter.onPick(now, picked, { added: true }); focusLine(stepId, id);
    }
    const indexAfter = (stepId) => { const at = stepId === now && picked ? adapter.lines(stepId).findIndex((line) => line.id === picked) : -1; return at < 0 ? adapter.lines(stepId).length : at + 1; };
    function addStep(stepId, exitId){
      const id = adapter.addStep(stepId, exitId); if (!id) return;
      if (exitId) chosen.set(stepId, exitId);
      now = id; picked = ''; refresh({ hold: false }); adapter.onPick(now, '', {});
      requestAnimationFrame(() => { const title = cards.get(id)?.el.firstElementChild; if (title && root.matchMedia?.('(pointer:fine)').matches) { title.focus({ preventScroll: true }); getSelection().selectAllChildren(title); } });
    }
    function remove(stepId, lineId){
      const list = adapter.lines(stepId), at = list.findIndex((line) => line.id === lineId); adapter.remove(stepId, lineId);
      const left = adapter.lines(stepId); picked = left[Math.min(at, left.length - 1)]?.id && document.activeElement?.closest?.('.wfc-line') ? left[Math.max(0, at - 1)]?.id || '' : '';
      refresh(); mark(); adapter.onPick(now, picked, {});
    }

    function onClick(event){
      const at = event.target;
      if (at.closest('[data-steps]')) { tree.toggleAttribute('data-open'); return; }
      if (at.closest('.wfc-scrim')) { tree.removeAttribute('data-open'); return; }
      const go = at.closest('[data-go]'); if (go) { tree.removeAttribute('data-open'); document.activeElement?.blur?.(); select(go.dataset.go); return; }
      const out = at.closest('.wfc-tree [data-outcome]'); if (out) { tree.removeAttribute('data-open'); adapter.openOutcome?.(out.dataset.outcome); return; }
      const gap = at.closest('[data-insert]'); if (gap) { const next = gap.closest('.fms-gap').nextElementSibling?.dataset.card, before_ = path[path.indexOf(next) - 1]; if (before_) addStep(before_, ways.get(before_) || 'next'); return; }
      const holder = at.closest('[data-step]'), node = at.closest('.fms-card'); if (!node) return;
      const stepId = holder?.dataset.step || node.dataset.card, line = at.closest('.wfc-line')?.dataset.line || '';
      const target = at.closest('[data-target]'); if (target && !target.disabled) { adapter.target(target, stepId, target.dataset.target); return; }
      const add = at.closest('[data-add]'); if (add) return addLine(stepId, add.dataset.add, indexAfter(stepId), add);
      const more = at.closest('[data-add-more]'); if (more) return adapter.more(more, stepId, indexAfter(stepId), (kind) => addLine(stepId, kind, indexAfter(stepId), more));
      const menu = at.closest('[data-step-menu]'); if (menu) return adapter.menu(menu, stepId, '');
      const doing = at.closest('[data-do]')?.dataset.do;
      if (doing === 'remove') return remove(stepId, line);
      if (doing === 'menu') return adapter.menu(at.closest('[data-do]'), stepId, line);
      if (doing === 'settings') return adapter.onPick(stepId, line, { settings: true });
      if (doing === 'value') return insertValue(at.closest('[data-do]'), stepId, line);
      if (at.closest('[data-add-answer]')) { const index = adapter.addAnswer(stepId, line); refresh(); requestAnimationFrame(() => { const field = cards.get(stepId)?.lines.get(line)?.node.querySelector(`[data-f="option:${index}"]`); if (field) { field.focus({ preventScroll: true }); getSelection().selectAllChildren(field); } }); return; }
      const way = at.closest('[data-exit]');
      if (way && ways.get(stepId) !== way.dataset.exit) { chosen.set(stepId, way.dataset.exit); now = stepId; if (line) picked = line; const typing = document.activeElement?.closest?.('[data-f]')?.dataset.f; refresh(); mark(); adapter.onPick(now, picked, {}); if (typing) { const field = cards.get(stepId)?.lines.get(line)?.node.querySelector(`[data-f="${CSS.escape(typing)}"]`); if (field && document.activeElement !== field) toEnd(field); } return; }
      if (line) { if (stepId !== now || line !== picked) { now === stepId ? (picked = line, mark()) : (now = stepId, picked = line, refresh(), mark()); adapter.onPick(now, picked, {}); } return; }
      if (stepId !== now) select(stepId); else if (picked && !at.closest('[data-f]')) { picked = ''; mark(); adapter.onPick(now, '', {}); }
    }
    let caret = null, pressed = false;
    const press = (event) => { pressed = event.type === 'pointerdown'; };
    const keepCaret = () => { const at = getSelection(); if (at?.rangeCount && box.contains(at.anchorNode) && at.anchorNode.parentElement?.closest('[data-f="text"]')) caret = at.getRangeAt(0).cloneRange(); };
    function insertValue(anchor, stepId, lineId){
      const range = caret;
      adapter.values(anchor, (raw) => {
        const field = cards.get(stepId)?.lines.get(lineId)?.node.querySelector('[data-f="text"]'); if (!field) return;
        const pill = document.createRange().createContextualFragment(`${adapter.html(raw)}\u00a0`), last = pill.lastChild;
        field.focus({ preventScroll: true });
        if (range && field.contains(range.startContainer)) { range.deleteContents(); range.insertNode(pill); } else field.append(pill);
        const after = document.createRange(); after.setStartAfter(last); after.collapse(true); const at = getSelection(); at.removeAllRanges(); at.addRange(after);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    function onKey(event){
      const field = event.target.closest?.('[data-f]'), writes = field || event.target.closest?.('input,textarea,select');
      if (field) {
        const { step, line } = placeOf(field), name = field.dataset.f;
        if (event.key === 'Enter' && (name !== 'text' || event.ctrlKey || event.metaKey)) { event.preventDefault(); if (name === 'text') addLine(step, adapter.kind() === 'call' ? 'say' : 'say', indexAfter(step)); else field.blur(); return; }
        if (event.key === 'Enter') { event.preventDefault(); document.execCommand('insertText', false, '\n'); return; }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); field.blur(); return; }
        if (event.key === 'Backspace' && line && ['text', 'label'].includes(name) && !field.textContent && !field.querySelector('.wfc-tok')) { event.preventDefault(); remove(step, line); if (picked) { const field_ = cards.get(step)?.lines.get(picked)?.node.querySelector('[data-f]'); if (field_) toEnd(field_); } return; }
        return;
      }
      if (writes || !box.contains(event.target)) return;
      if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key) && picked && !readOnly) { event.preventDefault(); const at = adapter.lines(now).findIndex((line) => line.id === picked), to = at + (event.key === 'ArrowUp' ? -1 : 1); if (to >= 0 && to < adapter.lines(now).length) { adapter.move(now, picked, now, to); refresh(); mark(); } return; }
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) { const to = path[path.indexOf(now) + (event.key === 'ArrowDown' ? 1 : -1)]; event.preventDefault(); if (to) select(to); return; }
      if (['Delete', 'Backspace'].includes(event.key) && picked && !readOnly) { event.preventDefault(); remove(now, picked); }
    }

    // ── Moving a line by its handle, within a step or onto another one ──
    function onGrip(event){
      const grip = event.target.closest('.wfc-grip'); if (!grip || readOnly || event.button) return;
      event.preventDefault(); const node = grip.closest('.wfc-line'), from = placeOf(node);
      drag = { node, from, bar: null, to: null, x: event.clientX, y: event.clientY, id: event.pointerId };
      grip.setPointerCapture?.(event.pointerId); document.activeElement?.blur?.();
    }
    function onDrag(event){
      if (!drag || event.pointerId !== drag.id) return;
      if (!drag.bar) { if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return; drag.node.dataset.dragging = ''; drag.bar = document.createElement('div'); drag.bar.className = 'wfc-drop'; main.append(drag.bar); }
      const frame = main.getBoundingClientRect(), view = deck.view; drag.last = event.clientY;
      if (!drag.roll) { const roll = () => { if (!drag) return; const near = drag.last - frame.top, low = frame.bottom - drag.last, by = near < 60 ? -(60 - near) / 5 : low < 60 ? (60 - low) / 5 : 0; if (by) view.scrollTop += by; drag.roll = requestAnimationFrame(roll); }; drag.roll = requestAnimationFrame(roll); }
      let best = null;
      for (const entry of deck.cards) {
        const at = deck.cardOf(entry.id).getBoundingClientRect(); if (event.clientY < at.top - 18 || event.clientY > at.bottom + 18) continue;
        const holder = entry.el.querySelector('.fms-lines'), rows = [...holder.children], area = holder.getBoundingClientRect();
        let index = rows.findIndex((row) => { const r = row.getBoundingClientRect(); return row.dataset.width ? event.clientY < r.top || (event.clientY < r.bottom && event.clientX < r.left + r.width / 2) : event.clientY < r.top + r.height / 2; }); if (index < 0) index = rows.length;
        const y = !rows.length ? area.top : index < rows.length ? rows[index].getBoundingClientRect().top - 9 : rows[rows.length - 1].getBoundingClientRect().bottom + 7;
        best = { step: entry.id, index, y, left: area.left, width: area.width };
      }
      drag.to = best; drag.bar.hidden = !best;
      if (best) Object.assign(drag.bar.style, { top: `${best.y - frame.top}px`, left: `${best.left - frame.left}px`, width: `${best.width}px` });
    }
    function onDrop(event){
      if (!drag || event.pointerId !== drag.id) return;
      const { node, from, to, bar } = drag; cancelAnimationFrame(drag.roll); drag = null; delete node.dataset.dragging; bar?.remove();
      if (!bar) { select(from.step, from.line); return; }
      if (!to || event.type === 'pointercancel') return;
      const was = adapter.lines(from.step).findIndex((line) => line.id === from.line), index = to.step === from.step && to.index > was ? to.index - 1 : to.index;
      if (to.step === from.step && index === was) return;
      const id = adapter.move(from.step, from.line, to.step, index) || from.line; now = to.step; picked = id; refresh(); mark(); adapter.onPick(now, picked, {});
    }
    const lit = (event) => { const go = event.target.closest?.('[data-go]'), on = event.type === 'mouseover' && go ? before(go.dataset.go) : new Set(); for (const node of tree.querySelectorAll('[data-go]')) node.toggleAttribute('data-lit', on.has(node.dataset.go)); };

    box.addEventListener('click', onClick); box.addEventListener('input', onInput); box.addEventListener('focusin', onFocus); box.addEventListener('focusout', onBlur); box.addEventListener('paste', onPaste); box.addEventListener('keydown', onKey);
    box.addEventListener('pointerdown', onGrip); box.addEventListener('pointermove', onDrag); box.addEventListener('pointerup', onDrop); box.addEventListener('pointercancel', onDrop);
    tree.addEventListener('mouseover', lit); tree.addEventListener('mouseleave', lit); document.addEventListener('selectionchange', keepCaret);
    for (const type of ['pointerdown', 'pointerup', 'pointercancel']) addEventListener(type, press, true);
    // A tool pressed while writing must not take the caret away first.
    box.addEventListener('mousedown', (event) => { if (event.target.closest('.wfc-tools,.wfc-way-to')) event.preventDefault(); });

    return {
      root: box, deck, refresh, select, addStep, addLine,
      get stepId(){ return now; }, get lineId(){ return picked; }, get path(){ return path.slice(); },
      /** Shows a way out of a step (a rule or an answer) and what it leads to. */
      choose(stepId, exitId){ chosen.set(stepId, exitId); refresh(); },
      lineNode: (stepId, lineId) => cards.get(stepId)?.lines.get(lineId)?.node || null,
      destroy(){ alive = false; clearTimeout(settling); document.removeEventListener('selectionchange', keepCaret); for (const type of ['pointerdown', 'pointerup', 'pointercancel']) removeEventListener(type, press, true); cards.forEach((entry) => entry.lines.forEach((line) => { clearTimeout(line.timer); line.clean?.(); })); deck.destroy(); box.remove(); }
    };
  }

  // ── How it is laid out, picked from pictures ──
  const bar = (x, y, w, h, tone = 'l', r = 2) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" class="${tone}"/>`;
  const card = (x, y, w, h, on) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" class="${on ? 'c on' : 'c'}"/>`;
  const PICTURES = {
    cards: card(28, -14, 64, 26) + card(28, 20, 64, 40, true) + bar(35, 27, 30, 4, 'd') + bar(35, 35, 48, 3) + bar(35, 40, 40, 3) + bar(35, 48, 18, 7, 'p') + card(28, 68, 64, 30) + bar(35, 75, 26, 3) + bar(17, 26, 7, 7, 'p', 3.5),
    pages: bar(42, 9, 10, 3, 'p') + bar(55, 9, 10, 3, 'p') + bar(68, 9, 10, 3) + card(22, 20, 76, 50, true) + bar(30, 28, 34, 4, 'd') + bar(30, 37, 58, 3) + bar(30, 43, 48, 3) + bar(72, 55, 19, 8, 'p'),
    long: card(28, 6, 64, 90, true) + bar(35, 14, 28, 4, 'd') + bar(35, 22, 48, 3) + bar(35, 28, 40, 3) + bar(35, 37, 50, 1) + bar(35, 43, 24, 4, 'd') + bar(35, 51, 48, 7) + bar(35, 63, 50, 1) + bar(35, 69, 30, 4, 'd') + bar(35, 77, 44, 3),
    focus: bar(42, 9, 10, 3, 'p') + bar(55, 9, 10, 3) + bar(68, 9, 10, 3) + bar(24, 30, 66, 6, 'd') + bar(24, 40, 44, 6, 'd') + bar(24, 54, 22, 10, 'p', 3) + bar(50, 54, 22, 10, 'l', 3),
    wizard: card(10, 8, 100, 68, true) + bar(18, 18, 5, 5, 'p', 2.5) + bar(26, 19, 16, 3, 'd') + bar(18, 30, 5, 5, 'l', 2.5) + bar(26, 31, 16, 3) + bar(18, 42, 5, 5, 'l', 2.5) + bar(26, 43, 16, 3) + bar(49, 8, 1, 68) + bar(57, 18, 32, 4, 'd') + bar(57, 27, 44, 3) + bar(57, 33, 36, 3) + bar(84, 60, 18, 8, 'p'),
    stepper: card(10, 8, 100, 68, true) + bar(20, 17, 6, 6, 'p', 3) + bar(29, 19, 20, 1.5) + bar(52, 17, 6, 6, 'l', 3) + bar(61, 19, 20, 1.5) + bar(84, 17, 6, 6, 'l', 3) + bar(10, 29, 100, 1) + bar(20, 37, 32, 4, 'd') + bar(20, 46, 56, 3) + bar(84, 60, 18, 8, 'p'),
    closeout: card(10, 8, 100, 68, true) + [20, 34, 48].map((y, n) => bar(18, y, 7, 7, n < 2 ? 'g' : 'l', 2) + bar(29, y + 2, 14, 3)).join('') + bar(49, 8, 1, 68) + bar(57, 20, 32, 4, 'd') + bar(57, 30, 44, 8) + bar(57, 42, 44, 8)
  };
  const LAYOUTS = () => ({
    cards: [L('l_cards', 'Scrolling cards'), L('l_cards_is', 'Each step is a card, one flowing into the next. Go back by touching one.')],
    pages: [L('l_pages', 'Page by page'), L('l_pages_is', 'One step on screen at a time.')],
    long: [L('l_long', 'One long page'), L('l_long_is', 'Every step on one sheet, finished once.')],
    focus: [L('l_focus', 'One question at a time'), L('l_focus_is', 'Large and calm. Best on a phone.')],
    wizard: [L('l_wizard', 'Steps at the side'), L('l_wizard_is', 'The list of steps stays in view.')],
    stepper: [L('l_stepper', 'Steps along the top'), L('l_stepper_is', 'A task done in order.')],
    closeout: [L('l_closeout', 'Checklist'), L('l_closeout_is', 'Any step, any time, each ticked off.')]
  });
  const pickerCss = `.wfc-layouts{position:fixed;z-index:2147483500;width:min(520px,calc(100vw - 20px));max-height:calc(100dvh - 24px);overflow:auto;padding:12px;border-radius:18px;border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 20px 56px rgba(16,24,40,.24);display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.wfc-layouts button{display:flex;flex-direction:column;gap:3px;padding:8px 8px 11px;border:1.5px solid transparent;border-radius:13px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .12s,border-color .12s}
.wfc-layouts button:hover{background:var(--fm-hover,#f2f4f7)}.wfc-layouts button[aria-pressed=true]{border-color:var(--primary-readable,var(--primary,#d93025))}
.wfc-layouts button:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:1px}
.wfc-layouts svg{display:block;width:100%;height:auto;border-radius:9px;background:var(--fm-surface-2,#f2f4f7);margin-bottom:7px;overflow:hidden}
.wfc-layouts strong{font-size:13.5px;font-weight:750;padding:0 3px}.wfc-layouts small{font-size:12px;line-height:1.4;font-weight:500;color:var(--fm-text-3,#667085);padding:0 3px}
.wfc-layouts .c{fill:var(--fm-surface,#fff);stroke:var(--fm-border,#e4e7ec)}.wfc-layouts .c:not(.on){opacity:.7}.wfc-layouts .l{fill:var(--fm-border-strong,#d0d5dd)}.wfc-layouts .d{fill:var(--fm-text-2,#475467)}.wfc-layouts .p{fill:var(--primary,#d93025)}.wfc-layouts .g{fill:var(--fm-success,#17b26a)}`;
  let openPicker = null;
  /** `layoutPicker(anchor, { value, ids, onPick(id) })`: the layouts as pictures, under what opened it. */
  function layoutPicker(anchor, { value, ids, onPick }){
    if (openPicker) { const same = openPicker.anchor === anchor; openPicker.close(); if (same) return; }
    if (!document.getElementById('fm-workflow-layouts-css')) { const style = document.createElement('style'); style.id = 'fm-workflow-layouts-css'; style.textContent = pickerCss; document.head.appendChild(style); }
    const pop = document.createElement('div'), words = LAYOUTS(); pop.className = 'wfc-layouts'; pop.setAttribute('role', 'group'); pop.setAttribute('aria-label', L('layout', 'Layout'));
    pop.innerHTML = ids.filter((id) => words[id]).map((id) => `<button type="button" data-layout-id="${id}" aria-pressed="${id === value}"><svg viewBox="0 0 120 84" aria-hidden="true">${PICTURES[id]}</svg><strong>${esc(words[id][0])}</strong><small>${esc(words[id][1])}</small></button>`).join('');
    document.body.append(pop);
    const at = anchor.getBoundingClientRect(), width = pop.offsetWidth, height = pop.offsetHeight;
    pop.style.left = `${Math.round(Math.max(10, Math.min(at.right - width, innerWidth - width - 10)))}px`; pop.style.top = `${Math.round(Math.max(12, Math.min(at.bottom + 8, innerHeight - height - 12)))}px`;
    if (!calm()) pop.animate?.([{ opacity: 0, transform: 'translateY(-6px) scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 170, easing: 'cubic-bezier(.2,.8,.25,1)' });
    const close = () => { pop.remove(); openPicker = null; removeEventListener('pointerdown', away, true); removeEventListener('keydown', key, true); };
    const away = (event) => { if (!pop.contains(event.target) && !anchor.contains(event.target)) close(); };
    const key = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.focus?.(); } };
    pop.addEventListener('click', (event) => { const button = event.target.closest('[data-layout-id]'); if (!button) return; close(); onPick(button.dataset.layoutId); });
    addEventListener('pointerdown', away, true); addEventListener('keydown', key, true); openPicker = { anchor, close };
    pop.querySelector('[aria-pressed=true]')?.focus?.({ preventScroll: true });
  }

  // ── Which widget: a list to search, those a step mostly wants first ──
  const WIDGETS_FIRST = ['contact.summary', 'project.summary', 'appointment.slots', 'reports.roof', 'scope.measurements', 'media.picker', 'project.photos.review', 'todos.list', 'document.picker', 'work.completion', 'schedule.day_availability', 'financials.project'];
  const APP_ICONS = { measurements: 'fa-ruler-combined', materials: 'fa-layer-group', settings: 'fa-gear', checklists: 'fa-list-check', payroll: 'fa-money-check-dollar', financials: 'fa-dollar-sign', photos: 'fa-camera', projects: 'fa-folder-open', scheduling: 'fa-calendar-days', documents: 'fa-file-lines', comms: 'fa-comments', platform: 'fa-puzzle-piece' };
  const ownIcon = { 'contact.summary': 'fa-address-card', 'project.summary': 'fa-house', 'reports.roof': 'fa-cube', 'appointment.slots': 'fa-calendar-check', 'work.completion': 'fa-circle-check', 'document.picker': 'fa-file-lines' };
  const widgetCss = `.wfc-widgets{position:fixed;z-index:2147483500;width:min(560px,calc(100vw - 20px));max-height:min(560px,calc(100dvh - 24px));display:flex;flex-direction:column;border-radius:18px;border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 20px 56px rgba(16,24,40,.24);overflow:hidden}
.wfc-widgets>label{flex:none;display:flex;align-items:center;gap:10px;padding:13px 16px;border-bottom:1px solid var(--fm-border,#e4e7ec);color:var(--fm-text-3,#667085)}
.wfc-widgets input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--fm-text,#101828);font:inherit;font-size:15px}
.wfc-widgets>div{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:6px 12px 14px}
.wfc-widgets h5{margin:12px 6px 7px;font-size:12px;font-weight:700;color:var(--fm-text-3,#667085)}
.wfc-widgets section>div{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:7px}
.wfc-widgets button{display:flex;align-items:center;gap:10px;min-height:48px;padding:8px 11px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:13.5px;font-weight:600;line-height:1.25;text-align:left;cursor:pointer}
.wfc-widgets button:hover{border-color:var(--fm-border-strong,#c4cad4);background:var(--fm-hover,#f9fafb)}
.wfc-widgets button:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:1px}
.wfc-widgets button i{flex:none;width:20px;text-align:center;color:var(--primary-readable,var(--primary,#d93025))}
.wfc-widgets p{margin:18px 6px;color:var(--fm-text-3,#667085)}`;
  /** `widgetPicker(anchor, { list, onPick(entry) })`: the platform's widgets (id, title, app), by app and by name. */
  function widgetPicker(anchor, { list, onPick }){
    if (openPicker) { const same = openPicker.anchor === anchor; openPicker.close(); if (same) return; }
    if (!document.getElementById('fm-workflow-widgets-css')) { const style = document.createElement('style'); style.id = 'fm-workflow-widgets-css'; style.textContent = widgetCss; document.head.appendChild(style); }
    const pop = document.createElement('div'); pop.className = 'wfc-widgets'; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', L('widget_pick', 'Add a widget'));
    pop.innerHTML = `<label><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" autocomplete="off" placeholder="${esc(L('widget_find', 'Find a widget'))}" aria-label="${esc(L('widget_find', 'Find a widget'))}"></label><div></div>`;
    const field = pop.querySelector('input'), body = pop.lastElementChild;
    const tile = (entry) => `<button type="button" data-widget="${esc(entry.id)}"><i class="fas ${ownIcon[entry.id] || APP_ICONS[entry.app] || 'fa-puzzle-piece'}" aria-hidden="true"></i><span>${esc(entry.title)}</span></button>`;
    const draw = () => {
      const words = field.value.trim().toLowerCase(), found = list.filter((entry) => !words || `${entry.title} ${entry.app}`.toLowerCase().includes(words)), groups = [];
      if (!words) { const first = WIDGETS_FIRST.map((id) => list.find((entry) => entry.id === id)).filter(Boolean); if (first.length) groups.push([L('widget_first', 'Most useful in a step'), first]); }
      for (const entry of found) { const name = entry.app ? entry.app[0].toUpperCase() + entry.app.slice(1) : L('widget_other', 'Other'); let group = groups.find(([title]) => title === name); if (!group) groups.push(group = [name, []]); group[1].push(entry); }
      body.innerHTML = groups.map(([title, entries]) => `<section><h5>${esc(title)}</h5><div>${entries.map(tile).join('')}</div></section>`).join('') || `<p>${esc(L('widget_none', 'No widget has that name.'))}</p>`;
    };
    draw(); document.body.append(pop);
    const at = anchor.getBoundingClientRect(), width = pop.offsetWidth, height = pop.offsetHeight, below = innerHeight - at.bottom - 20 >= height || at.top < height;
    pop.style.left = `${Math.round(Math.max(10, Math.min(at.left, innerWidth - width - 10)))}px`; pop.style.top = `${Math.round(Math.max(12, Math.min(below ? at.bottom + 8 : at.top - height - 8, innerHeight - height - 12)))}px`; pop.style.height = `${height}px`;
    if (!calm()) pop.animate?.([{ opacity: 0, transform: 'translateY(-6px) scale(.985)' }, { opacity: 1, transform: 'none' }], { duration: 170, easing: 'cubic-bezier(.2,.8,.25,1)' });
    const close = () => { pop.remove(); openPicker = null; removeEventListener('pointerdown', away, true); removeEventListener('keydown', key, true); };
    const away = (event) => { if (!pop.contains(event.target) && !anchor.contains(event.target)) close(); };
    const key = (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.focus?.(); } };
    pop.addEventListener('click', (event) => { const button = event.target.closest('[data-widget]'); if (!button) return; close(); onPick(list.find((entry) => entry.id === button.dataset.widget)); });
    field.addEventListener('input', draw); field.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); body.querySelector('[data-widget]')?.click(); } });
    addEventListener('pointerdown', away, true); addEventListener('keydown', key, true); openPicker = { anchor, close };
    if (root.matchMedia?.('(pointer:fine)').matches) field.focus({ preventScroll: true });
  }

  root.FirstMateWorkflowCanvas = { mount, ensureStyles, layoutPicker, widgetPicker, layoutName: (id) => LAYOUTS()[id]?.[0] || '' };
})();

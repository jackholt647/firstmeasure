/* public/libraries/apps/crm/overview.js
 * The CRM's Overview layout (docs/architecture/crm-overview.md): a view's widgets in rows (a full widget takes a row,
 * two halves share one), each with a three-dot menu (style, size, move, remove, add). Changing a widget is an ordinary
 * unsaved view change, made through the app's draft. Widgets register with
 * `window.FirstMateCrmOverview.registerWidget(kind, { title, icon, styles, defaultStyle, mount })`; this file registers
 * pipeline, summary, list and automations; overview-schedule.js (the schedule widget) is a CRM bundle loaded beside it.
 * It reads `/query` (the app's own result), `POST /v1/crm/organizations/:orgId/map` and the automations inventory, and
 * writes nothing of its own: a contact board's drag goes through the contacts writer in app.js.
 */
(function(){
  'use strict';
  if (window.FirstMateCrmOverview?.mount) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const MAX_WIDGETS = 12;
  const KINDS = ['pipeline', 'schedule', 'summary', 'list', 'automations'];
  /** The default arrangement (an empty `widgets`); the agent computes the same from the contract. */
  const DEFAULT_WIDGETS = Object.freeze([
    { id: 'w1', kind: 'pipeline', style: 'board', span: 'full' },
    { id: 'w2', kind: 'schedule', style: 'timeline', span: 'full' },
    { id: 'w3', kind: 'summary', style: 'stats', span: 'half' },
    { id: 'w4', kind: 'list', style: 'compact', span: 'half' }
  ]);

  // ---- The registry ----------------------------------------------------------------------------------------------
  const registry = new Map();
  const listeners = new Set();
  function registerWidget(kind, definition = {}){
    const id = text(kind);
    if (!id || typeof definition.mount !== 'function') return;
    registry.set(id, { styles: [], defaultStyle: '', icon: 'fa-square', ...definition, kind: id });
    for (const fn of listeners) { try { fn(id); } catch (_) { /* one overview failing never stops another */ } }
  }
  const styleOf = (widget) => {
    const def = registry.get(widget.kind); if (!def) return text(widget.style);
    const ids = arr(def.styles).map((s) => s.id);
    return ids.includes(text(widget.style)) ? text(widget.style) : (def.defaultStyle || ids[0] || '');
  };
  /** The widgets a definition shows: its own, else the default arrangement; unknown kinds and extras dropped. */
  function widgetsOf(definition){
    const own = arr(obj(obj(definition).overview).widgets).filter((w) => KINDS.includes(text(w?.kind))).slice(0, MAX_WIDGETS);
    const list = own.length ? own : DEFAULT_WIDGETS;
    return list.map((w, i) => ({ id: text(w.id) || `w${i + 1}`, kind: text(w.kind), style: text(w.style), span: w.span === 'half' ? 'half' : 'full', ...(w.options && typeof w.options === 'object' ? { options: w.options } : {}) }));
  }

  // ---- Styles and the schedule widget's file -------------------------------------------------------------------------
  // The styles live in this file, so they are always the version of the code that draws them. The overview follows its
  // panel's own width (container queries), never the screen's: below ~620 px every widget is full width. Colours are
  // the --fm-* tokens with the light colour as fallback; stages use the fm-stage look.
  const STYLES = `
.crm-content.crm-ov-host{border:0;border-radius:0;background:none}
.crm-ov{container-type:inline-size;container-name:crm-ov;position:relative;padding:2px 2px 8px;min-height:100%}
.crm-ov-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:stretch}
.crm-ov-tile{grid-column:1/-1;display:flex;flex-direction:column;min-width:0;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#eaecf0);border-radius:14px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.crm-ov-tile[data-ov-span="half"]{grid-column:auto}
.crm-ov-tile[data-ov-span="half"][data-ov-pair="left"]{grid-column:1}
.crm-ov-tile[data-ov-span="half"][data-ov-pair="right"]{grid-column:2}
@container crm-ov (max-width:620px){
  .crm-ov-grid{grid-template-columns:minmax(0,1fr);gap:12px}
  .crm-ov-tile[data-ov-span="half"],.crm-ov-tile[data-ov-span="half"][data-ov-pair]{grid-column:1/-1}
}
.crm-ov-tile-head{display:flex;align-items:center;gap:8px;padding:8px 8px 4px 14px;min-width:0}
.crm-ov-tile-head h3{flex:1;min-width:0;margin:0;font-size:13px;font-weight:800;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-tile-icon{width:24px;height:24px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:7px;background:var(--fm-surface-muted,#f2f4f7);color:var(--crm-muted,#667085);font-size:11px}
.crm-ov-dots{color:var(--crm-muted,#667085)}
.crm-ov-tile-tools{flex:none;display:flex;align-items:center;gap:6px;min-width:0}
.crm-ov-tile-tools:empty{display:none}
.crm-ov-dots[aria-expanded="true"]{background:var(--crm-hover,#f2f4f7)}
.crm-ov-tile-body{position:relative;flex:1 1 auto;min-height:0;padding:4px 14px 12px}
/* A half widget has its own height and scrolls inside: its neighbour's content never stretches it. */
.crm-ov-tile[data-ov-span="half"] .crm-ov-tile-body{flex:0 0 auto;height:176px;overflow:auto;overscroll-behavior:contain}
@container crm-ov (max-width:620px){.crm-ov-tile[data-ov-span="half"] .crm-ov-tile-body{height:auto;max-height:260px}}
.crm-ov-foot{display:flex;justify-content:center;padding:12px 0 0}
.crm-ov-menu{position:absolute;z-index:45}
.crm-ov-menu .crm-ov-blank{visibility:hidden}
.crm-ov-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:120px;height:100%;text-align:center;color:var(--crm-muted,#667085);font-size:13px}
.crm-ov-empty>i{font-size:20px;color:var(--crm-faint,#98a2b3)}
.crm-ov-empty p{margin:0;max-width:340px}

/* Pipeline: the switcher, the board style and the flowchart style */
.crm-ov-pipeline{display:flex;flex-direction:column;container-type:inline-size;container-name:crm-ov-pipe}
.crm-ov-switch{display:flex;align-items:center;gap:4px;margin:-2px 0 8px;min-width:0}
.crm-ov-switch-name{min-width:0;font-weight:800;font-size:13px;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-switch-n{color:var(--crm-faint,#98a2b3);font-size:12px;font-variant-numeric:tabular-nums;margin-right:2px}
.crm-ov-board-scroll,.crm-ov-flow-scroll{flex:1;overflow-x:auto;overflow-y:hidden;touch-action:pan-x pan-y;scrollbar-width:thin}
.crm-ov-board{position:relative;display:flex;align-items:stretch;gap:22px;height:180px;min-width:min-content;padding:4px 2px 6px}
.crm-ov-col{display:flex;flex-direction:column;gap:10px;flex:1 1 0;min-width:96px}
@container crm-ov-pipe (max-width:760px){
  .crm-ov-board{height:180px;gap:12px}
  .crm-ov-col{min-width:76px;gap:8px}
  .crm-ov-stage.fm-stage-col{padding:9px 8px 8px}
  .crm-ov-stage-count{font-size:20px}
  .crm-ov-stage-title{font-size:11px}
  .crm-ov-exits{flex:0 0 auto;min-width:0;max-width:140px}
  .crm-ov-exit{height:auto;min-height:28px;padding:4px 8px 4px 7px;line-height:1.2;font-size:11px;text-align:left}
}
.crm-ov-stage.fm-stage-col{flex:1 1 0;min-height:0;display:flex;flex-direction:column;align-items:flex-start;gap:4px;width:100%;padding:12px 12px 10px;text-align:left;font:inherit;cursor:pointer;overflow:hidden}
.crm-ov-stage:hover,.crm-ov-stage:focus-visible,.crm-ov-stage[aria-expanded="true"]{border-color:var(--stage-color,#667085);outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 16%,transparent),0 10px 24px rgba(15,23,42,.08)}
.crm-ov-stage-title{max-width:100%;font-size:12px;font-weight:900;color:var(--fm-text,#1f2937);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-stage-count{font-size:26px;line-height:1.05;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
.crm-ov-col.is-crowded .crm-ov-stage-count{font-size:18px}
.crm-ov-stage-meta{display:flex;flex-wrap:wrap;gap:2px 10px;color:var(--crm-muted,#536071);font-size:11px;font-weight:700;font-variant-numeric:tabular-nums}
.crm-ov-stage-meta span{display:inline-flex;align-items:center;gap:4px}
.crm-ov-stage-meta i{font-size:9px;color:var(--crm-faint,#98a2b3)}
.crm-ov-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:auto;padding-top:4px}
.crm-ov-chip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 6px;border-radius:99px;background:color-mix(in srgb,var(--stage-color,#667085) 10%,#fff);color:color-mix(in srgb,var(--stage-color,#667085) 75%,#101828);font-size:10.5px;font-weight:800}
.crm-ov-chip i{font-size:9px}
.crm-ov-entry{flex:0 0 auto;align-self:center;display:flex;flex-direction:column;align-items:center;gap:2px;padding:10px 12px;border:1px dashed var(--crm-line-strong,#d0d5dd);border-radius:12px;color:var(--crm-muted,#667085);font-size:11px;font-weight:700;cursor:pointer;background:var(--fm-surface,#fff)}
.crm-ov-entry b{font-size:18px;color:var(--fm-text,#101828)}
.crm-ov-exits{flex:0 1 auto;display:flex;flex-direction:column;justify-content:center;gap:8px;min-width:96px;max-width:220px}
.crm-ov-exit{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px 0 10px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:0 99px 99px 0;border-left:3px solid #667085;background:var(--fm-surface,#fff);font:inherit;font-size:12px;font-weight:800;color:var(--crm-soft,#344054);cursor:pointer;white-space:nowrap}
.crm-ov-exit.is-won{border-left-color:#079455;color:#067647}
.crm-ov-exit.is-lost{border-left-color:#d92d20;color:#b42318}
.crm-ov-exit:hover,.crm-ov-exit:focus-visible,.crm-ov-exit[aria-expanded="true"]{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-arrows{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.crm-ov-exit-wrap{display:flex;align-items:stretch;min-width:0}
.crm-ov-exit-wrap>.crm-ov-exit{flex:1 1 auto;min-width:0;border-radius:0;border-right:0}
.crm-ov-expand{flex:none;display:inline-grid;place-items:center;width:28px;min-height:30px;padding:0;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:0 99px 99px 0;background:var(--fm-surface,#fff);color:var(--crm-muted,#667085);font-size:11px;cursor:pointer}
.crm-ov-expand:hover,.crm-ov-expand:focus-visible{background:var(--crm-hover,#f2f4f7);color:var(--primary-readable,#b42318);outline:none}
.crm-ov-exit-wrap.is-flow>.crm-ov-node.is-exit{border-radius:99px 0 0 99px;border-right:0;max-width:none;min-width:0}
.crm-ov-exit-wrap.is-flow>.crm-ov-expand{min-height:36px}
/* An exit's label. When space is tight a hand-off drops "Starts" and shows the pipeline's name; only then is the name
   ellipsized (the full label is the pill's aria-label and its hover card). */
.crm-ov-exit-full,.crm-ov-exit-short{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-exit-short{display:none}
:is(.crm-ov-board,.crm-ov-flow).is-open .crm-ov-exit-full:not(.is-only){display:none}
:is(.crm-ov-board,.crm-ov-flow).is-open .crm-ov-exit-short{display:inline}
:is(.crm-ov-board,.crm-ov-flow).is-open .crm-ov-exit-full.is-only{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
@container crm-ov-pipe (max-width:760px){
  .crm-ov-exit-full:not(.is-only){display:none}
  .crm-ov-exit-short{display:inline}
  .crm-ov-exit-full.is-only{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
}
/* The open hand-off's pill: selected, its » turned into the close button. It stays in the list with the others. */
.crm-ov-exit-wrap.is-selected>:is(.crm-ov-exit,.crm-ov-node.is-exit,.crm-ov-expand){border-color:var(--crm-accent-ink,#d93025);background:color-mix(in srgb,var(--crm-accent-ink,#d93025) 7%,var(--fm-surface,#fff));color:var(--crm-accent-ink,#d93025)}
.crm-ov-exit-wrap.is-selected>.crm-ov-expand:hover,.crm-ov-exit-wrap.is-selected>.crm-ov-expand:focus-visible{background:color-mix(in srgb,var(--crm-accent-ink,#d93025) 16%,var(--fm-surface,#fff))}
.crm-ov-exit,.crm-ov-expand,.crm-ov-node.is-exit{transition:transform .16s ease-out,background-color .16s ease-out,border-color .16s ease-out}
/* The seam: a thin divider between the two pipelines, the opened one's name on top of it. */
.crm-ov-board.is-open,.crm-ov-flow.is-open{padding-top:22px}
.crm-ov-seam{position:relative;flex:0 0 1px;align-self:stretch;width:1px;min-width:0;margin:0 6px;background:color-mix(in srgb,var(--crm-accent-ink,#d93025) 45%,transparent)}
.crm-ov-seam-label{position:absolute;bottom:100%;left:0;display:inline-flex;align-items:center;gap:5px;margin-bottom:4px;padding-left:1px;white-space:nowrap;font-size:10.5px;font-weight:800;letter-spacing:.02em;color:var(--crm-accent-ink,#d93025);line-height:1.2}
.crm-ov-seam-label i{font-size:9.5px}
.crm-ov-fcol.is-seam{flex:0 0 1px;min-width:0;width:1px;align-self:stretch;gap:0}
.crm-ov-board.is-open{gap:8px}
.crm-ov-board.is-open .crm-ov-exit{height:auto;min-height:30px;padding:4px 8px 4px 7px;line-height:1.2;font-size:11.5px}
.crm-ov-board.is-open .crm-ov-entry{padding:8px}
/* A stage's name stays readable beside an opened pipeline: whole words on up to two lines. */
.crm-ov-board.is-open .crm-ov-stage-title{font-size:11.5px;line-height:1.2;white-space:normal;hyphens:manual;overflow-wrap:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;min-height:2.4em}
/* Two pipelines share the width: a column is as narrow as its longest word (names wrap, never split). The exits
   column is as wide as its widest pill, so every pill has room for its pipeline's name. */
.crm-ov-board.is-open .crm-ov-col{min-width:min-content}
.crm-ov-board.is-open .crm-ov-exits{flex:0 0 auto;min-width:0;max-width:150px;margin-left:10px}
.crm-ov-board.is-open .crm-ov-stage.fm-stage-col{padding:10px 8px 8px}
.crm-ov-flow.is-open{gap:26px}
.crm-ov-flow.is-open .crm-ov-fcol:not(.is-seam){min-width:76px}
.crm-ov-flow.is-open .crm-ov-fcol.is-exits{flex:0 0 auto;max-width:170px}
.crm-ov-flow.is-open .crm-ov-fcol:not(.is-seam,.is-exits){min-width:min-content}
.crm-ov-flow.is-open .crm-ov-node:not(.is-exit,.is-entry) .crm-ov-node-title{white-space:normal;overflow-wrap:normal;hyphens:manual;line-height:1.2;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.crm-ov-col.is-linked .crm-ov-stage,.crm-ov-fcol.is-linked .crm-ov-node{background:color-mix(in srgb,var(--stage-color,#667085) 4%,var(--fm-surface,#fff))}
@container crm-ov-pipe (max-width:760px){
  .crm-ov-expand{width:24px}
}
.crm-ov-edge{fill:none;stroke-width:1.6}
.crm-ov-edge.is-order{stroke:var(--crm-line-strong,#c4cbd6)}
.crm-ov-edge.is-automatic{stroke:var(--crm-accent-ink,#d93025);stroke-dasharray:5 4;pointer-events:stroke;cursor:pointer}
.crm-ov-edge.is-automatic:hover{stroke-width:3}
.crm-ov-head.is-order{fill:var(--crm-line-strong,#c4cbd6)}
.crm-ov-head.is-automatic{fill:var(--crm-accent-ink,#d93025)}
/* A stage fanning out to its exits: one solid curve and colour for all of them. Only the open hand-off's continuation is
   dashed (automatic). */
.crm-ov-edge.is-fanout{stroke:var(--crm-faint,#98a2b3);pointer-events:stroke;cursor:pointer}
.crm-ov-edge.is-fanout:hover,.crm-ov-edge.is-hot.is-fanout{stroke:var(--crm-muted,#667085);stroke-width:2.2}
.crm-ov-head.is-fanout{fill:var(--crm-faint,#98a2b3)}
.crm-ov-flow{position:relative;display:flex;align-items:center;gap:44px;min-width:min-content;padding:10px 4px}
.crm-ov-fcol{display:flex;flex-direction:column;gap:14px;justify-content:center;flex:0 1 160px;min-width:84px}
.crm-ov-fcol>.crm-ov-node{width:100%}
@container crm-ov-pipe (max-width:760px){
  .crm-ov-flow{gap:22px}
  .crm-ov-fcol{min-width:72px;gap:10px}
  .crm-ov-node{padding:6px 8px 6px 9px;min-height:50px}
  .crm-ov-node b{font-size:15px}
  .crm-ov-node-title{font-size:11px}
  .crm-ov-node.is-exit{padding:4px 10px;white-space:normal;line-height:1.2}
  .crm-ov-node.is-exit .crm-ov-node-title{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .crm-ov-fcol.is-exits{min-width:104px}
}
.crm-ov-node{position:relative;z-index:1;display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:148px;min-height:58px;padding:8px 10px 8px 12px;border:1px solid var(--crm-line-strong,#d0d5dd);border-left:4px solid var(--stage-color,#667085);border-radius:10px;background:var(--fm-surface,#fff);font:inherit;text-align:left;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.05)}
.crm-ov-node b{font-size:17px;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
.crm-ov-node-title{max-width:100%;font-size:12px;font-weight:800;color:var(--crm-soft,#344054);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-node-auto{position:absolute;right:8px;bottom:8px;display:inline-flex;align-items:center;gap:3px;font-size:10.5px;font-weight:800;color:var(--crm-accent-ink,#d93025)}
.crm-ov-node.is-entry{border-left-color:var(--crm-faint,#98a2b3);border-style:dashed;border-left-style:solid;cursor:pointer}
.crm-ov-fcol>.crm-ov-node.is-exit{width:auto;max-width:100%}
.crm-ov-node.is-exit{width:auto;min-height:36px;flex-direction:row;align-items:center;gap:6px;border-radius:99px;border-left-width:1px;padding:0 14px}
.crm-ov-node.is-won{color:#067647;border-color:#75e0a7}
.crm-ov-node.is-lost{color:#b42318;border-color:#fda29b}
.crm-ov-node.is-exit .crm-ov-node-title{color:inherit}
.crm-ov-node:hover,.crm-ov-node:focus-visible,.crm-ov-node[aria-expanded="true"]{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 16%,transparent)}

/* Lost: a thin red-tinted lane along the bottom, open from every stage (an exit, not a step). Its height comes out of
   the stage columns, never added to the widget. Each stage's "lost from here" count sits under its column. */
.crm-ov-board.has-lost{padding-bottom:34px}
/* The flowchart's rail sits in the room under its centred nodes (none is added beside tall exits); the label starts it,
   under the entry, so the exits never cover it. */
.crm-ov-flow.has-lost{min-height:164px}
.crm-ov-flow .crm-ov-lost-label{right:auto;left:-1px;justify-content:flex-start;border-radius:7px 0 0 7px}
.crm-ov-lost{position:absolute;bottom:6px;left:0;width:0;height:22px;border:1px solid color-mix(in srgb,#d92d20 22%,transparent);border-radius:7px;background:color-mix(in srgb,#d92d20 6%,var(--fm-surface,#fff));z-index:1}
.crm-ov-flow .crm-ov-lost{bottom:10px}
.crm-ov-lost-label{position:absolute;top:-1px;right:-1px;bottom:-1px;display:inline-flex;align-items:center;justify-content:flex-end;gap:5px;max-width:100%;padding:0 9px;border:0;border-radius:0 7px 7px 0;background:none;font:inherit;font-size:11px;font-weight:800;color:#b42318;cursor:pointer;white-space:nowrap;overflow:hidden}
.crm-ov-lost-label i{font-size:10px}
.crm-ov-lost-label b{font-variant-numeric:tabular-nums}
.crm-ov-lost-label .is-short{display:none}
:is(.crm-ov-board,.crm-ov-flow).is-open .crm-ov-lost-label .is-full{display:none}
:is(.crm-ov-board,.crm-ov-flow).is-open .crm-ov-lost-label .is-short{display:inline}
.crm-ov-lost-col{position:absolute;top:0;bottom:0;left:0;display:flex;align-items:center;gap:4px;transform:translateX(-50%)}
.crm-ov-lost-n{display:inline-flex;align-items:center;gap:3px;height:16px;padding:0 6px;border:0;border-radius:99px;background:color-mix(in srgb,#d92d20 13%,var(--fm-surface,#fff));font:inherit;font-size:10.5px;font-weight:800;color:#b42318;font-variant-numeric:tabular-nums;cursor:pointer;transition:transform .16s ease-out,background-color .16s ease-out}
.crm-ov-lost-dot{width:6px;height:6px;border-radius:2px;background:var(--stage-color,#667085)}
.crm-ov-lost-label:hover,.crm-ov-lost-label:focus-visible,.crm-ov-lost-label[aria-expanded="true"]{background:color-mix(in srgb,#d92d20 12%,var(--fm-surface,#fff));outline:none}
.crm-ov-lost-n:hover,.crm-ov-lost-n:focus-visible,.crm-ov-lost-n[aria-expanded="true"]{background:color-mix(in srgb,#d92d20 24%,var(--fm-surface,#fff));outline:none;transform:translateY(-1px)}
/* Room for the lane's label under the exits. */
.crm-ov-board.has-lost:not(.is-open) .crm-ov-exits:not(.is-linked){min-width:140px}
.crm-ov-edge.is-drop{stroke:#d92d20;stroke-width:1.2;stroke-dasharray:2 3;opacity:.3}
@container crm-ov-pipe (max-width:760px){
  .crm-ov-lost-label .is-full{display:none}
  .crm-ov-lost-label .is-short{display:inline}
  .crm-ov-board.has-lost:not(.is-open) .crm-ov-exits:not(.is-linked){min-width:72px}
}
.crm-ov-card-reasons{margin:8px 0 0}
.crm-ov-card-reasons h6{margin:0 0 4px;font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:var(--crm-muted,#667085)}
.crm-ov-card-reasons ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:3px}
.crm-ov-card-reasons li{display:flex;justify-content:space-between;gap:10px}
.crm-ov-card-reasons li b{font-variant-numeric:tabular-nums;color:var(--fm-text,#101828)}

/* Motion: quick and quiet, opacity and transform only (150–220 ms, ease-out); nothing with reduced motion. */
.crm-ov-stage.fm-stage-col,.crm-ov-node,.crm-ov-exit,.crm-ov-expand,.crm-ov-entry{transition:transform .16s ease-out}
.crm-ov-stage:hover,.crm-ov-node:hover,.crm-ov-exit:hover,.crm-ov-entry:hover{transform:translateY(-2px)}
.crm-ov-expand:hover{transform:translateX(2px)}
.crm-ov-edge{transition:opacity .16s ease-out}
.crm-ov-arrows.has-hot .crm-ov-edge:not(.is-hot){opacity:.28}
.crm-ov-edge.is-hot.is-automatic{stroke-width:2.4}
/* From the seam's side: moving in from the right would widen the scroller while it runs. */
@keyframes crm-ov-slide-in{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:none}}
@keyframes crm-ov-fade-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@keyframes crm-ov-grow{from{transform:scaleX(0)}to{transform:none}}
@keyframes crm-ov-arrows-in{from{opacity:0}to{opacity:1}}
.is-entering :is(.crm-ov-seam,.is-linked,.crm-ov-exits.is-linked,.crm-ov-fcol.is-exits.is-linked){animation:crm-ov-slide-in .22s ease-out both}
.is-entering .is-linked{animation-delay:.04s}
.is-entering .crm-ov-edge.is-handoff{transform-box:fill-box;transform-origin:left center;animation:crm-ov-grow .22s ease-out both}
.is-leaving :is(.crm-ov-seam,.is-linked){opacity:0;transform:translateX(10px);transition:opacity .14s ease-out,transform .14s ease-out}
.is-leaving .crm-ov-edge.is-handoff{opacity:0}
.is-restyled{animation:crm-ov-fade-in .2s ease-out both}
.is-restyled>.crm-ov-arrows{animation:crm-ov-arrows-in .2s ease-out both}
.crm-ov-card{animation:crm-ov-fade-in .15s ease-out both}
@media (prefers-reduced-motion:reduce){
  .crm-ov-pipeline *,.crm-ov-card{animation:none!important;transition:none!important}
  .crm-ov-stage:hover,.crm-ov-node:hover,.crm-ov-exit:hover,.crm-ov-entry:hover,.crm-ov-expand:hover{transform:none}
}

/* The hover / tap card */
.crm-ov-card{position:absolute;z-index:30;max-height:340px;overflow:auto;padding:10px 12px;background:var(--fm-surface,#fff);border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:12px;box-shadow:0 16px 40px rgba(16,24,40,.18);font-size:12.5px;color:var(--crm-soft,#344054)}
.crm-ov-card-head{display:flex;align-items:center;gap:8px}
.crm-ov-card-head b{flex:1;min-width:0;font-size:13px;color:var(--fm-text,#101828)}
.crm-ov-card-dot{width:10px;height:10px;border-radius:3px;flex:none;background:var(--stage-color,#667085)}
.crm-ov-card-kind{font-size:10.5px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:var(--crm-accent-ink,#d93025)}
.crm-ov-card-stats{display:flex;flex-wrap:wrap;gap:6px 16px;margin:8px 0 4px}
.crm-ov-card-stats div{display:flex;flex-direction:column}
.crm-ov-card-stats dt{font-size:10.5px;color:var(--crm-muted,#667085);font-weight:700}
.crm-ov-card-stats dd{margin:0;font-size:14px;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
.crm-ov-card-dim{margin:6px 0 0;color:var(--crm-muted,#667085);font-size:12px}
.crm-ov-card-autos,.crm-ov-automations ul{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}
.crm-ov-card-autos li,.crm-ov-auto{display:flex;gap:8px;align-items:flex-start}
.crm-ov-card-autos li>i,.crm-ov-auto>i{width:14px;margin-top:2px;text-align:center;color:var(--crm-muted,#667085);font-size:11px}
.crm-ov-card-autos li>span,.crm-ov-auto>span{display:flex;flex-direction:column;min-width:0}
.crm-ov-card-autos small,.crm-ov-auto small{color:var(--crm-muted,#667085);font-size:11.5px;line-height:1.35}
.crm-ov-move{color:var(--crm-accent-ink,#d93025)!important}
.crm-ov-card-foot{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;padding-top:8px;border-top:1px solid var(--crm-line,#eaecf0)}

/* Summary */
.crm-ov-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px}
.crm-ov-stat{display:flex;align-items:center;gap:10px;padding:7px 10px;border:1px solid var(--crm-line,#eaecf0);border-radius:12px;min-width:0}
.crm-ov-stat-icon{width:32px;height:32px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:9px;background:var(--fm-surface-muted,#f2f4f7);color:var(--crm-muted,#667085)}
.crm-ov-stat.is-won .crm-ov-stat-icon{background:#ecfdf3;color:#067647}
.crm-ov-stat.is-lost .crm-ov-stat-icon{background:#fef3f2;color:#b42318}
.crm-ov-stat-text{display:flex;flex-direction:column;min-width:0}
.crm-ov-stat-text b{font-size:18px;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.crm-ov-stat-text small{color:var(--crm-muted,#667085);font-size:11.5px;font-weight:700}

/* List */
.crm-ov-rows{list-style:none;margin:0;padding:0}
.crm-ov-row{display:flex;align-items:center;gap:10px;width:100%;min-height:38px;padding:4px 8px;border:0;border-bottom:1px solid var(--crm-line,#eaecf0);background:none;font:inherit;text-align:left;cursor:pointer;border-radius:0}
.crm-ov-row:hover,.crm-ov-row:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-row-text{flex:1;min-width:0;display:flex;flex-direction:column}
.crm-ov-row-text b{font-size:13px;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-row-text small{color:var(--crm-muted,#667085);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-row .crm-pill{flex:none;max-width:40%}
.crm-ov-row-value{flex:none;font-weight:800;font-size:12px;color:var(--crm-soft,#344054);font-variant-numeric:tabular-nums}
.crm-ov-focus{position:sticky;top:-4px;z-index:1;display:flex;align-items:center;gap:6px;padding:4px 4px 4px 10px;margin-bottom:4px;border-radius:8px;background:var(--crm-hover,#f2f4f7);font-size:12px;font-weight:700}
.crm-ov-focus span{flex:1;min-width:0}
.crm-ov-more{text-align:center}

/* Automations */
.crm-ov-auto-pipe{margin:4px 0 6px;font-size:12px;font-weight:900;color:var(--fm-text,#101828)}
.crm-ov-auto-stage{margin:0 0 10px;padding-left:10px;border-left:3px solid var(--stage-color,#667085)}
.crm-ov-auto-stage h5{margin:0;font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--crm-muted,#667085)}
.crm-ov-auto{width:100%;padding:4px 6px;border:0;border-radius:7px;background:none;font:inherit;text-align:left;cursor:pointer;color:var(--crm-soft,#344054)}
.crm-ov-auto:hover,.crm-ov-auto:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}

@media (prefers-reduced-motion:reduce){.crm-ov *{transition:none!important}}
`;
  function ensureStyles(){
    if (document.getElementById('crm-overview-styles')) return;
    const style = document.createElement('style');
    style.id = 'crm-overview-styles'; style.textContent = STYLES;
    document.head.appendChild(style);
  }
  /**
   * The schedule widget's file is one of the CRM's bundles, so on the portal it is already loaded at its own content
   * version. Elsewhere (a page without the app runtime's file list) it is loaded here, at its own version when known.
   */
  const SCHEDULE_FILE = 'libraries/apps/crm/overview-schedule.js';
  function scheduleUrl(){
    const version = window.__FM_APP_FILES?.versions?.[SCHEDULE_FILE];
    const base = SCRIPT_SRC ? SCRIPT_SRC.replace(/overview\.js(\?.*)?$/, 'overview-schedule.js') : `/${SCHEDULE_FILE}`;
    return version ? `${base}?v=${encodeURIComponent(version)}` : (SCRIPT_SRC ? SCRIPT_SRC.replace(/overview\.js(\?.*)?$/, 'overview-schedule.js$1') : base);
  }
  let schedulePending = null;
  function loadSchedule(){
    if (registry.has('schedule') || schedulePending) return schedulePending || Promise.resolve();
    if (window.FirstMateEmbeddableApps?.ensureFiles && window.__FM_APP_FILES) { schedulePending = Promise.resolve(window.FirstMateEmbeddableApps.ensureFiles([`/${SCHEDULE_FILE}`])).catch(() => {}); return schedulePending; }
    schedulePending = new Promise((resolve) => {
      const tag = document.createElement('script'); tag.src = scheduleUrl();
      tag.onload = () => resolve(); tag.onerror = () => resolve();
      document.head.appendChild(tag);
    });
    return schedulePending;
  }

  // ---- Data: the map (pipelines) ---------------------------------------------------------------------------------------
  const apiUrl = (path) => `${location.origin}/v1${path}`;
  const request = (path, init) => window.PlatformAPI?.request ? window.PlatformAPI.request(apiUrl(path), init) : Promise.reject(new Error('offline'));
  /** The /map result, or null while the route is not there (a 404, or anything else: the widget falls back). */
  async function readMap(orgId, body){
    try {
      const api = window.PlatformAPI?.crm;
      const result = typeof api?.map === 'function' ? await api.map(orgId, body) : await request(`/crm/organizations/${encodeURIComponent(orgId)}/map`, { method: 'POST', body });
      return result && Array.isArray(result.pipelines) ? result : null;
    } catch (_) { return null; }
  }
  const inventoryCache = new Map();
  /** The inventory entries of one pipeline (or every one for ''), cached for a minute. Only when automations_visible. */
  function readInventory(orgId, templateId){
    const key = `${orgId}|${templateId}`;
    const hit = inventoryCache.get(key);
    if (hit && Date.now() - hit.at < 60_000) return hit.promise;
    const query = templateId ? `?template_id=${encodeURIComponent(templateId)}` : '';
    const promise = request(`/automations/organizations/${encodeURIComponent(orgId)}/inventory${query}`).then((r) => arr(r?.entries || r?.inventory || r?.items), () => []);
    inventoryCache.set(key, { at: Date.now(), promise });
    return promise;
  }

  /**
   * A pipeline whose template declares no order between its stages: each stage follows the one before it (the
   * contract's rule), so columns run left to right and order edges join each column to the next.
   */
  function withOrder(p){
    const stages = arr(p.stages);
    let next = stages;
    if (stages.length > 1 && new Set(stages.map((s) => Number(s.column) || 0)).size === 1 && !stages.some((s) => arr(s.depends_on).length)) next = stages.map((s, i) => ({ ...s, column: i }));
    if (arr(p.edges).some((e) => e.kind === 'order')) return next === stages ? p : { ...p, stages: next };
    const byColumn = new Map();
    for (const s of next) { const c = Number(s.column) || 0; byColumn.set(c, [...(byColumn.get(c) || []), s]); }
    const columns = [...byColumn.keys()].sort((a, b) => a - b);
    const order = columns.slice(1).flatMap((c, i) => byColumn.get(columns[i]).flatMap((a) => byColumn.get(c).map((b) => ({ from: a.id, to: b.id, kind: 'order', refs: [], label: '' }))));
    return { ...p, stages: next, edges: [...order, ...arr(p.edges)] };
  }

  /**
   * Pipelines to draw. From the map when there is one; otherwise from the /query result's stage groups (no automations).
   * Contacts: only when the view groups by a select field.
   */
  function pipelinesOf(ctx){
    const map = ctx.map, result = obj(ctx.result), view = obj(ctx.view);
    if (map) return arr(map.pipelines).filter((p) => arr(p.stages).length).map(withOrder);
    const fields = arr(result.fields), def = obj(view.definition);
    const groupKey = text(def.group_by) || (view.collection === 'opportunities' ? 'stage_id' : '');
    const field = fields.find((f) => f.key === groupKey);
    const groups = arr(result.groups);
    const rows = arr(result.rows);
    const value = (r) => { const v = r[groupKey]; return Array.isArray(v) ? text(v[0]) : text(v); };
    const avgDays = (stageValue) => {
      const days = rows.filter((r) => value(r) === stageValue && r.days_in_stage != null).map((r) => Number(r.days_in_stage)).filter(Number.isFinite);
      return days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null;
    };
    if (groupKey === 'stage_id' && view.collection === 'opportunities') {
      const scopeLabels = new Map(arr(fields.find((f) => f.key === 'scope_template_id')?.options).map((o) => [o.value, o.label]));
      const stageOptions = arr(field?.options);
      const templates = [...new Set(rows.map((r) => text(r.scope_template_id)).filter(Boolean))];
      const newLeads = groups.find((g) => !g.value);
      return templates.map((tpl) => {
        const options = stageOptions.filter((o) => text(o.value).startsWith(`${tpl}:`));
        const stages = options.map((o, i) => {
          const g = groups.find((x) => x.value === o.value) || {};
          return { id: o.value, title: o.label, color: o.color || g.color || '', column: i, count: Number(g.count) || 0, value_cents: Number(g.value_cents) || 0, avg_days_in_stage: avgDays(o.value), automations: { total: 0, by_topic: {} }, depends_on: i ? [options[i - 1].value] : [] };
        });
        const edges = stages.slice(1).map((s, i) => ({ from: stages[i].id, to: s.id, kind: 'order', refs: [], label: '' }));
        return { id: `pipeline:${tpl}`, kind: 'scope', label: scopeLabels.get(tpl) || tpl, template_id: tpl, stages, edges, exits: [], entry: newLeads?.count ? { count: newLeads.count, automations: 0, label: '' } : undefined };
      }).filter((p) => p.stages.length);
    }
    if (field && field.type === 'select' && text(def.group_by)) {
      const options = arr(field.options);
      const stages = options.map((o, i) => {
        const g = groups.find((x) => x.value === o.value) || {};
        return { id: o.value, title: o.label, color: o.color || g.color || '', column: i, count: Number(g.count) || 0, value_cents: Number(g.value_cents) || 0, avg_days_in_stage: avgDays(o.value), automations: { total: 0, by_topic: {} }, depends_on: [] };
      });
      return stages.length ? [{ id: `field:${view.collection}:${groupKey}`, kind: 'field', label: field.label, field_key: groupKey, stages, edges: stages.slice(1).map((s, i) => ({ from: stages[i].id, to: s.id, kind: 'order', refs: [], label: '' })), exits: [] }] : [];
    }
    return [];
  }

  // ---- Shared bits -------------------------------------------------------------------------------------------------
  const money = (cents) => Number(cents) ? (Number(cents) / 100).toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }) : '';
  const shortMoney = (cents) => {
    const n = Number(cents) / 100; if (!n) return '';
    if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
    if (Math.abs(n) >= 1e4) return `$${Math.round(n / 1e3)}k`;
    return money(cents);
  };
  const safeColor = (c) => /^#[0-9a-f]{3,8}$/i.test(text(c)) ? text(c) : '#667085';
  const TOPIC_ICONS = { messages: 'fa-comment', tasks: 'fa-list-check', pipeline: 'fa-diagram-next', notifications: 'fa-bell', payments: 'fa-credit-card', documents: 'fa-file-lines', feedback: 'fa-star', other: 'fa-bolt' };
  /** An inventory entry in one line of plain English. */
  function entryLine(entry){
    const words = obj(entry.words), then = arr(words.then).map(text).filter(Boolean);
    const sentence = text(words.when) && then.length ? `${text(words.when)}: ${then.join('; ')}` : text(words.summary) || text(words.when) || then.join('; ');
    return { title: text(entry.title) || sentence || text(entry.ref), detail: text(entry.title) ? (text(entry.description) || sentence) : text(entry.description) };
  }
  const plainStage = (templateId, stageId) => templateId && text(stageId).startsWith(`${templateId}:`) ? text(stageId).slice(templateId.length + 1) : text(stageId);
  const isTransition = (entry) => arr(entry.moves).length > 0;

  // ---- The hover card (stages and edges) ----------------------------------------------------------------------------
  function cardController(root, ctxRef){
    let card = null, anchorEl = null, hideTimer = 0, ticket = 0;
    const L = () => ctxRef().L;
    function close(){ clearTimeout(hideTimer); card?.remove(); card = null; anchorEl?.removeAttribute('aria-expanded'); anchorEl = null; }
    function place(){
      if (!card || !anchorEl) return;
      const host = root.getBoundingClientRect(), a = anchorEl.getBoundingClientRect();
      const width = Math.min(300, host.width - 16);
      card.style.width = `${width}px`;
      // An exit's card opens to its left, level with it, so it never covers the exits (and their expand buttons)
      // below; anything else, or an exit with no room to its left, opens below.
      const beside = anchorEl.matches('[data-ov-exit]') && a.left - host.left >= width + 16;
      let left = beside ? a.left - host.left - width - 8 : a.left - host.left + a.width / 2 - width / 2;
      left = Math.max(8, Math.min(left, host.width - width - 8));
      card.style.left = `${left}px`;
      card.style.top = `${beside ? a.top - host.top : a.bottom - host.top + 6}px`;
    }
    async function open(anchor, model){
      if (anchorEl === anchor && card) return;
      close();
      anchorEl = anchor; anchor.setAttribute('aria-expanded', 'true');
      card = document.createElement('div');
      card.className = 'crm-ov-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', model.title);
      card.addEventListener('mouseenter', () => clearTimeout(hideTimer));
      card.addEventListener('mouseleave', () => soon());
      root.appendChild(card);
      const mine = ++ticket;
      draw(model, null);
      place();
      if (model.loadEntries) {
        const entries = await model.loadEntries();
        if (mine === ticket && card) { draw(model, entries); place(); }
      }
    }
    function draw(model, entries){
      const l = L(), esc = escHtml;
      const stats = arr(model.stats).filter((s) => s[1] !== '' && s[1] != null);
      const listed = entries == null ? null : [...entries].sort((a, b) => (isTransition(b) ? 1 : 0) - (isTransition(a) ? 1 : 0));
      const autos = model.loadEntries ? (listed == null
        ? `<p class="crm-ov-card-dim"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${esc(l('ov_loading_automations', 'Loading automations'))}</p>`
        : listed.length ? `<ul class="crm-ov-card-autos">${listed.slice(0, 8).map((e) => { const line = entryLine(e); return `<li title="${esc(e.ref)}"><i class="fas ${isTransition(e) ? 'fa-right-long crm-ov-move' : esc(TOPIC_ICONS[e.topic] || 'fa-bolt')}" aria-hidden="true"></i><span><b>${esc(line.title)}</b>${line.detail ? `<small>${esc(line.detail)}</small>` : ''}</span></li>`; }).join('')}${listed.length > 8 ? `<li class="crm-ov-card-dim">${esc(l('ov_more_automations', '{n} more', { n: listed.length - 8 }))}</li>` : ''}</ul>`
        : model.automationCount ? `<p class="crm-ov-card-dim">${esc(l('ov_automation_count', '{n} automations', { n: model.automationCount }))}</p>` : `<p class="crm-ov-card-dim">${esc(l('ov_no_automations', 'No automations here'))}</p>`) : (model.automationCount ? `<p class="crm-ov-card-dim">${esc(l('ov_automation_count', '{n} automations', { n: model.automationCount }))}</p>` : '');
      card.innerHTML = `<div class="crm-ov-card-head"><span class="crm-ov-card-dot" style="--stage-color:${esc(safeColor(model.color))}"></span><b>${esc(model.title)}</b>${model.kindLabel ? `<span class="crm-ov-card-kind">${esc(model.kindLabel)}</span>` : ''}</div>
        ${stats.length ? `<dl class="crm-ov-card-stats">${stats.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>` : ''}
        ${arr(model.reasons).length ? `<div class="crm-ov-card-reasons"><h6>${esc(l('ov_lost_reasons', 'Top reasons'))}</h6><ul>${arr(model.reasons).slice(0, 4).map((r) => `<li><span>${esc(r.label)}</span><b>${esc(Number(r.count || 0).toLocaleString())}</b></li>`).join('')}</ul></div>` : ''}
        ${autos}
        <div class="crm-ov-card-foot">${model.openAutomations ? `<button type="button" class="crm-btn small" data-ov-card-automations><i class="fas fa-bolt" aria-hidden="true"></i>${esc(l('ov_open_automations', 'Open in Automations'))}</button>` : ''}${model.showRows ? `<button type="button" class="crm-btn small" data-ov-card-rows><i class="fas fa-list" aria-hidden="true"></i>${esc(l('ov_show_rows', 'Show these rows'))}</button>` : ''}</div>`;
      card.querySelector('[data-ov-card-automations]')?.addEventListener('click', () => { close(); model.openAutomations(); });
      card.querySelector('[data-ov-card-rows]')?.addEventListener('click', () => { close(); model.showRows(); });
      if (!card.querySelector('.crm-ov-card-foot button')) card.querySelector('.crm-ov-card-foot')?.remove();
    }
    function soon(){ clearTimeout(hideTimer); hideTimer = setTimeout(close, 220); }
    return { open, close, soon, keep: () => clearTimeout(hideTimer), get anchor(){ return anchorEl; }, place };
  }

  // ---- Pipeline widget ---------------------------------------------------------------------------------------------
  /**
   * board (default): stage columns styled like board columns, stacked where they run together; automatic edges as thin
   * arrows over the gaps, exits as end caps. flowchart: equal nodes joined by arrows.
   */
  function mountPipeline(host, initial){
    // `open`: the hand-off (an exit to another pipeline) drawn open after this one. A view-time toggle, never saved.
    let ctx = initial, index = 0, raf = 0, open = '', reveal = false;
    const ctxRef = () => ctx;
    host.classList.add('crm-ov-pipeline');
    const card = cardController(host, ctxRef);
    const pipelines = () => pipelinesOf(ctx);
    const current = () => { const list = pipelines(); if (index >= list.length) index = 0; return list[index] || null; };
    const stageById = (p, id) => arr(p?.stages).find((s) => s.id === id) || null;
    /** The pipeline an exit hands off to, when the map has it (`linked`, or another of the view's pipelines). */
    function targetOf(p, x){
      if (x.kind !== 'pipeline') return null;
      const id = x.key.slice('pipeline:'.length);
      return id ? [...arr(ctx.map?.linked), ...arr(ctx.map?.pipelines)].find((q) => q !== p && text(q.template_id) === id && arr(q.stages).length) || null : null;
    }
    /** The open hand-off of the shown pipeline: its exit and the pipeline drawn after it. */
    function opened(p){
      if (!open || !p) return null;
      const x = exitsOf(p).find((e) => e.key === open);
      const q = x && targetOf(p, x);
      return q ? { x, q } : null;
    }
    /** Which pipeline a stage belongs to: the shown one or the one opened after it. */
    const ownerOf = (id) => { const p = current(); if (stageById(p, id)) return p; const o = opened(p); return o && stageById(o.q, id) ? o.q : null; };

    function stageModel(p, s){
      const L = ctx.L;
      const templateId = text(p.template_id);
      const canSee = !!ctx.map?.automations_visible;
      return {
        title: s.title, color: s.color,
        stats: [[L('ov_count', 'Rows'), Number(s.count || 0).toLocaleString()], [L('ov_value', 'Value'), money(s.value_cents)], [L('ov_avg_days', 'Avg. days here'), s.avg_days_in_stage == null ? '' : L('ov_days', '{n} days', { n: s.avg_days_in_stage })]],
        automationCount: Number(obj(s.automations).total) || 0,
        loadEntries: canSee && templateId ? () => readInventory(ctx.orgId, templateId).then((entries) => entries.filter((e) => text(obj(e.group).stage_id) === plainStage(templateId, s.id)))
          // A field pipeline (contacts): the automations that move rows into or out of this stage, by their refs.
          : canSee && p.kind === 'field' ? () => { const refs = new Set([...arr(p.edges), ...arr(p.exits)].filter((e) => e.from === s.id || e.to === s.id).flatMap((e) => arr(e.refs))); return refs.size ? readInventory(ctx.orgId, '').then((entries) => entries.filter((e) => refs.has(e.ref))) : Promise.resolve([]); } : null,
        openAutomations: templateId ? () => ctx.openAutomations({ template_id: templateId, stage_id: s.id }) : p.kind === 'field' ? () => ctx.openAutomations({}) : null,
        showRows: () => ctx.showRows({ field: p.kind === 'field' ? p.field_key : 'stage_id', value: s.id, label: s.title })
      };
    }
    function edgeModel(p, edge, exit){
      const L = ctx.L;
      const refs = new Set(arr(edge.refs));
      const templateId = text(p.template_id);
      const from = stageById(p, edge.from)?.title || text(p.entry?.label) || ctx.L('not_set', 'Not set');
      const to = exit ? text(obj(edge.to).label) : stageById(p, edge.to)?.title || '';
      return {
        title: text(edge.label) || L('ov_edge_title', '{from} → {to}', { from, to }), color: stageById(p, edge.from)?.color,
        kindLabel: L('ov_automatic', 'Automatic'),
        stats: [[L('ov_automations', 'Automations'), refs.size || '']],
        loadEntries: ctx.map?.automations_visible && refs.size ? () => readInventory(ctx.orgId, templateId).then((entries) => entries.filter((e) => refs.has(e.ref))) : null,
        openAutomations: templateId ? () => ctx.openAutomations({ template_id: templateId, stage_id: edge.from }) : p.kind === 'field' ? () => ctx.openAutomations({}) : null
      };
    }

    function chips(s){
      const by = obj(obj(s.automations).by_topic);
      const keys = Object.keys(by).filter((k) => Number(by[k]) > 0);
      if (!keys.length) return '';
      return `<div class="crm-ov-chips">${keys.slice(0, 4).map((k) => `<span class="crm-ov-chip" title="${escHtml(ctx.L('ov_topic_count', '{n} {topic}', { n: by[k], topic: k }))}"><i class="fas ${escHtml(TOPIC_ICONS[k] || 'fa-bolt')}" aria-hidden="true"></i>${Number(by[k])}</span>`).join('')}</div>`;
    }
    function columnsOf(p){
      const cols = new Map();
      for (const s of arr(p.stages)) { const c = Number.isFinite(Number(s.column)) ? Number(s.column) : 0; cols.set(c, [...(cols.get(c) || []), s]); }
      return [...cols.entries()].sort((a, b) => a[0] - b[0]).map(([, stages]) => stages);
    }
    /** The entry box (new leads before any stage; a field's "not set"): shown when it has rows, automations or an edge out. */
    const hasEntry = (p) => !!p.entry && (Number(p.entry.count) > 0 || Number(p.entry.automations) > 0 || arr(p.edges).some((e) => !text(e.from)));
    const entryChip = (p) => Number(p.entry?.automations) ? `<span class="crm-ov-chip" title="${escHtml(ctx.L('ov_automation_count', '{n} automations', { n: p.entry.automations }))}"><i class="fas fa-bolt" aria-hidden="true"></i>${Number(p.entry.automations)}</span>` : '';
    const exitIcon = (kind) => ({ won: 'fa-trophy', lost: 'fa-circle-xmark', pipeline: 'fa-diagram-next', new_leads: 'fa-inbox', field: 'fa-tag' }[kind] || 'fa-arrow-right');
    /** The pipeline's Lost lane (sales pipelines, from /map), or null. */
    const lostOf = (p) => p && p.lost && typeof p.lost === 'object' ? p.lost : null;
    function exitsOf(p){
      const seen = new Map();
      for (const x of arr(p.exits)) {
        const to = obj(x.to), key = `${to.kind}:${text(to.id)}`;
        // With a Lost lane, automated "lost" exits are the lane (their automations are in its card), not pills.
        if (text(to.kind) === 'lost' && lostOf(p)) continue;
        if (!seen.has(key)) seen.set(key, { key, kind: text(to.kind), label: text(to.label), edges: [] });
        seen.get(key).edges.push(x);
      }
      return [...seen.values()];
    }

    function switcherHtml(list){
      const L = ctx.L, p = list[index];
      if (list.length < 2) return '';
      return `<div class="crm-ov-switch" role="group" aria-label="${escHtml(L('ov_pipelines', 'Pipelines'))}"><button type="button" class="crm-btn icon ghost small" data-ov-prev aria-label="${escHtml(L('ov_prev_pipeline', 'Previous pipeline'))}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button><span class="crm-ov-switch-name">${escHtml(p.label)}</span><span class="crm-ov-switch-n">${index + 1}/${list.length}</span><button type="button" class="crm-btn icon ghost small" data-ov-next aria-label="${escHtml(L('ov_next_pipeline', 'Next pipeline'))}"><i class="fas fa-chevron-right" aria-hidden="true"></i></button></div>`;
    }
    function emptyHtml(){
      const L = ctx.L;
      const contacts = obj(ctx.view).collection === 'contacts';
      return `<div class="crm-ov-empty"><i class="fas fa-diagram-next" aria-hidden="true"></i><p>${escHtml(contacts ? L('ov_group_for_pipeline', 'Group by a field to see a pipeline') : L('ov_no_pipeline', 'No pipeline for these rows yet'))}</p></div>`;
    }

    /**
     * An exit pill. Every exit is drawn the same way, open or not. One that hands off to a pipeline the map has carries
     * that pipeline's name as its short label (shown when space is tight: "Starts" goes first, then the name is
     * ellipsized; the full label stays in the aria-label and the hover card) and a » that opens it after this one. The
     * open one is selected, and its » closes it.
     */
    function exitHtml(p, x, flow, prefix = '', selected = false){
      const L = ctx.L, esc = escHtml;
      const target = prefix ? null : targetOf(p, x);
      const title = target ? `<span class="crm-ov-exit-full">${esc(x.label)}</span><span class="crm-ov-exit-short">${esc(target.label)}</span>` : `<span class="crm-ov-exit-full is-only">${esc(x.label)}</span>`;
      const inner = flow
        ? `<button type="button" class="crm-ov-node is-exit is-${esc(x.kind)}" data-ov-exit="${esc(prefix + x.key)}" aria-haspopup="dialog" aria-label="${esc(x.label)}"><i class="fas ${exitIcon(x.kind)}" aria-hidden="true"></i><span class="crm-ov-node-title">${title}</span></button>`
        : `<button type="button" class="crm-ov-exit is-${esc(x.kind)}" data-ov-exit="${esc(prefix + x.key)}" aria-haspopup="dialog" aria-label="${esc(x.label)}"><i class="fas ${exitIcon(x.kind)}" aria-hidden="true"></i>${title}</button>`;
      if (!target) return inner;
      const label = selected ? L('ov_collapse_pipeline', 'Close {name}', { name: target.label }) : L('ov_expand_pipeline', 'Show {name} after this', { name: target.label });
      return `<span class="crm-ov-exit-wrap${flow ? ' is-flow' : ''}${selected ? ' is-selected' : ''}">${inner}<button type="button" class="crm-ov-expand" data-ov-expand="${esc(x.key)}" aria-expanded="${selected}" aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"><i class="fas ${selected ? 'fa-xmark' : 'fa-angles-right'}" aria-hidden="true"></i></button></span>`;
    }
    /** The seam between a pipeline and the one it hands off to: a thin divider, with the opened pipeline's name on top. */
    function seamHtml(o, flow){
      const L = ctx.L, esc = escHtml;
      return `<div class="crm-ov-seam${flow ? ' crm-ov-fcol is-seam' : ''}" data-ov-seam><span class="crm-ov-seam-label"><i class="fas fa-diagram-next" aria-hidden="true"></i>${esc(L('ov_seam_pipeline', '{name} pipeline', { name: o.q.label }))}</span></div>`;
    }
    /**
     * The Lost lane of a pipeline: its label (the total) and, under each stage column, that stage's "lost from here"
     * count (nothing where it is 0). Placed under the columns by drawArrows. `prefix` is "~" for the opened pipeline.
     */
    function laneHtml(p, prefix){
      const lost = lostOf(p); if (!lost) return '';
      const L = ctx.L, esc = escHtml;
      const counts = new Map(arr(lost.by_stage).map((b) => [text(b.stage_id), Number(b.count) || 0]));
      const days = Number(lost.window_days) || 30;
      const full = L('ov_lost_lane', 'Lost · last {n} days', { n: days });
      const n = (s) => counts.get(s.id) || 0;
      const groups = columnsOf(p).map((stages, i) => {
        const shown = stages.filter((s) => n(s) > 0);
        return shown.length ? `<span class="crm-ov-lost-col" data-ov-lost-col="${prefix}${i}">${shown.map((s) => `<button type="button" class="crm-ov-lost-n" data-ov-lost-stage="${esc(prefix + s.id)}" style="--stage-color:${esc(safeColor(s.color))}" aria-haspopup="dialog" aria-label="${esc(L('ov_lost_from_n', '{n} lost from {stage}', { n: n(s), stage: s.title }))}">${shown.length > 1 ? '<span class="crm-ov-lost-dot" aria-hidden="true"></span>' : ''}−${esc(n(s).toLocaleString())}</button>`).join('')}</span>` : '';
      }).join('');
      return `<div class="crm-ov-lost${prefix ? ' is-linked' : ''}" data-ov-lane="${prefix}">${groups}<button type="button" class="crm-ov-lost-label" data-ov-lost="${prefix}" aria-haspopup="dialog" aria-label="${esc(`${full}: ${Number(lost.total || 0).toLocaleString()}`)}"><i class="fas fa-circle-xmark" aria-hidden="true"></i><span class="is-full">${esc(full)}</span><span class="is-short">${esc(L('ov_lost_short', 'Lost'))}</span><b>${esc(Number(lost.total || 0).toLocaleString())}</b></button></div>`;
    }
    function boardStages(p, linked){
      const L = ctx.L, esc = escHtml;
      return columnsOf(p).map((stages, i) => `<div class="crm-ov-col${stages.length > 2 ? ' is-crowded' : ''}${linked ? ' is-linked' : ''}" data-ov-col="${linked ? '~' : ''}${i}">${stages.map((s) => `
        <button type="button" class="crm-ov-stage fm-stage-col" data-ov-stage="${esc(s.id)}" style="--stage-color:${esc(safeColor(s.color))}" aria-haspopup="dialog">
          <span class="crm-ov-stage-title">${esc(s.title)}</span>
          <span class="crm-ov-stage-count">${linked && !Number(s.count) ? '' : esc(Number(s.count || 0).toLocaleString())}</span>
          <span class="crm-ov-stage-meta">${s.value_cents ? `<span>${esc(shortMoney(s.value_cents))}</span>` : ''}${s.avg_days_in_stage != null ? `<span><i class="fas fa-hourglass-half" aria-hidden="true"></i>${esc(L('ov_days_short', '{n}d', { n: s.avg_days_in_stage }))}</span>` : ''}</span>
          ${chips(s)}
        </button>`).join('')}</div>`).join('');
    }
    function boardHtml(p){
      const L = ctx.L, esc = escHtml;
      const entry = hasEntry(p) ? `<div class="crm-ov-entry" data-ov-entry tabindex="0"><i class="fas fa-inbox" aria-hidden="true"></i><b>${esc(Number(p.entry.count || 0).toLocaleString())}</b><span>${esc(text(p.entry.label) || L('ov_new_leads', 'New leads'))}</span>${entryChip(p)}</div>` : '';
      const o = opened(p);
      const exits = exitsOf(p);
      // A pipeline with a Lost lane always has an exits column: the lane's label sits under it.
      const caps = exits.length || lostOf(p) ? `<div class="crm-ov-exits">${exits.map((x) => exitHtml(p, x, false, '', x.key === o?.x.key)).join('')}</div>` : '';
      const after = o ? `${seamHtml(o, false)}${boardStages(o.q, true)}${exitsOf(o.q).length || lostOf(o.q) ? `<div class="crm-ov-exits is-linked">${exitsOf(o.q).map((x) => exitHtml(o.q, x, false, '~')).join('')}</div>` : ''}` : '';
      const lanes = `${laneHtml(p, '')}${o ? laneHtml(o.q, '~') : ''}`;
      return `<div class="crm-ov-board-scroll"><div class="crm-ov-board${o ? ' is-open' : ''}${lanes ? ' has-lost' : ''}">${entry}${boardStages(p, false)}${caps}${after}${lanes}<svg class="crm-ov-arrows" aria-hidden="true"></svg></div></div>`;
    }

    function flowStages(p, linked){
      const esc = escHtml;
      return columnsOf(p).map((stages, i) => `<div class="crm-ov-fcol${linked ? ' is-linked' : ''}" data-ov-col="${linked ? '~' : ''}${i}">${stages.map((s) => `<button type="button" class="crm-ov-node" data-ov-stage="${esc(s.id)}" style="--stage-color:${esc(safeColor(s.color))}" aria-haspopup="dialog"><span class="crm-ov-node-title">${esc(s.title)}</span><b>${linked && !Number(s.count) ? '' : esc(Number(s.count || 0).toLocaleString())}</b>${obj(s.automations).total ? `<span class="crm-ov-node-auto"><i class="fas fa-bolt" aria-hidden="true"></i>${Number(s.automations.total)}</span>` : ''}</button>`).join('')}</div>`).join('');
    }
    function flowHtml(p){
      const L = ctx.L, esc = escHtml;
      const o = opened(p);
      const exits = exitsOf(p);
      const entry = hasEntry(p) ? `<div class="crm-ov-fcol"><div class="crm-ov-node is-entry" data-ov-entry tabindex="0"><span class="crm-ov-node-title">${esc(text(p.entry.label) || L('ov_new_leads', 'New leads'))}</span><b>${esc(Number(p.entry.count || 0).toLocaleString())}</b>${Number(p.entry.automations) ? `<span class="crm-ov-node-auto"><i class="fas fa-bolt" aria-hidden="true"></i>${Number(p.entry.automations)}</span>` : ''}</div></div>` : '';
      const caps = exits.length || lostOf(p) ? `<div class="crm-ov-fcol is-exits">${exits.map((x) => exitHtml(p, x, true, '', x.key === o?.x.key)).join('')}</div>` : '';
      const after = o ? `${seamHtml(o, true)}${flowStages(o.q, true)}${exitsOf(o.q).length || lostOf(o.q) ? `<div class="crm-ov-fcol is-exits is-linked">${exitsOf(o.q).map((x) => exitHtml(o.q, x, true, '~')).join('')}</div>` : ''}` : '';
      const lanes = `${laneHtml(p, '')}${o ? laneHtml(o.q, '~') : ''}`;
      return `<div class="crm-ov-flow-scroll"><div class="crm-ov-flow${o ? ' is-open' : ''}${lanes ? ' has-lost' : ''}">${entry}${flowStages(p, false)}${caps}${after}${lanes}<svg class="crm-ov-arrows" aria-hidden="true"></svg></div></div>`;
    }

    /** Arrows between stages, measured once the columns are laid out (read, then write). */
    function drawArrows(){
      raf = 0;
      const p = current(); const surface = host.querySelector('.crm-ov-board, .crm-ov-flow'); const svg = surface?.querySelector('.crm-ov-arrows');
      if (!p || !svg) return;
      const flow = ctx.style === 'flowchart';
      svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
      const base = surface.getBoundingClientRect();
      // Layout positions (offsets), not the drawn ones: a stage lifted on hover or a pipeline sliding in is measured
      // where it lands.
      const boxOf = (sel) => {
        const el = surface.querySelector(sel); if (!el) return null;
        let l = 0, t = 0, node = el;
        while (node && node !== surface) { l += node.offsetLeft; t += node.offsetTop; node = node.offsetParent; }
        if (node !== surface) { const r = el.getBoundingClientRect(); l = r.left - base.left; t = r.top - base.top; }
        const w = el.offsetWidth, h = el.offsetHeight;
        return { l, r: l + w, t, b: t + h, cy: t + h / 2, cx: l + w / 2 };
      };
      const stageSel = (id) => `[data-ov-stage="${CSS.escape(id)}"]`;
      const paths = [];
      // Each path names its ends (`data-from`, `data-to`: a stage id, "entry", "seam" or "exit:<key>"), so hovering
      // one of them brings its arrows forward.
      const ends = (from, to) => ` data-from="${escHtml(from)}" data-to="${escHtml(to)}"`;
      const line = (a, b, kind, key, from = '', to = '') => {
        if (!a || !b) return;
        let d;
        if (b.l >= a.r - 1) { const x1 = a.r, y1 = flow ? a.cy : Math.min(Math.max(a.cy, b.t + 14), b.b - 14), x2 = b.l, y2 = flow ? b.cy : Math.min(Math.max(b.cy, a.t + 14), a.b - 14); const mx = (x1 + x2) / 2; d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}`; }
        else { const x1 = a.cx, y1 = a.t, x2 = b.cx, y2 = b.t, top = Math.max(4, Math.min(y1, y2) - 16); d = `M${x1},${y1} C${x1},${top} ${x2},${top} ${x2},${y2 - 2}`; }
        paths.push(`<path class="crm-ov-edge is-${kind}" d="${d}" marker-end="url(#crm-ov-head-${kind})"${key ? ` data-ov-edge="${escHtml(key)}"` : ''}${ends(from, to)}/>`);
      };
      const o = opened(p);
      // A stage fanning out to its exit pills: one curve and colour for every exit, from the stage's middle to each
      // pill's middle, the head landing on the pill's edge.
      const fan = (a, b, key, from, to) => {
        if (!a || !b) return;
        const x1 = a.r, y1 = a.cy, x2 = b.l - 1, y2 = b.cy, mx = x1 + Math.max(8, (x2 - x1) / 2);
        paths.push(`<path class="crm-ov-edge is-fanout" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" marker-end="url(#crm-ov-head-fanout)" data-ov-edge="${escHtml(key)}"${ends(from, to)}/>`);
      };
      // The selected pill carrying on, dashed, across the divider into the first stages of the pipeline it opened.
      const carry = (a, b, key, from, to) => {
        if (!a || !b) return;
        const x1 = a.r, y1 = a.cy, x2 = b.l, y2 = flow ? b.cy : Math.min(Math.max(a.cy, b.t + 14), b.b - 14), mx = (x1 + x2) / 2;
        paths.push(`<path class="crm-ov-edge is-automatic is-handoff" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}" marker-end="url(#crm-ov-head-automatic)" data-ov-edge="${escHtml(key)}"${ends(from, to)}/>`);
      };
      const edgesOf = (q, prefix) => arr(q.edges).forEach((e, i) => {
        if (e.kind === 'order' && !flow) return;
        // An edge from "" starts before any stage (a field pipeline's "not set"): it leaves the entry.
        const from = text(e.from) ? boxOf(stageSel(e.from)) : prefix ? null : boxOf('[data-ov-entry]');
        line(from, boxOf(stageSel(e.to)), e.kind === 'automatic' ? 'automatic' : 'order', e.kind === 'automatic' ? `${prefix}e${i}` : '', text(e.from) || 'entry', e.to);
      });
      const exitsTo = (q, prefix) => exitsOf(q).forEach((x) => x.edges.forEach((edge) => {
        const index = arr(q.exits).indexOf(edge);
        fan(boxOf(stageSel(edge.from)), boxOf(`[data-ov-exit="${CSS.escape(prefix + x.key)}"]`), `${prefix}x${index}`, edge.from, `exit:${prefix + x.key}`);
      }));
      edgesOf(p, '');
      if (hasEntry(p)) { const first = columnsOf(p)[0] || []; if (flow) first.forEach((s) => line(boxOf('[data-ov-entry]'), boxOf(stageSel(s.id)), 'order', '', 'entry', s.id)); }
      exitsTo(p, '');
      if (o) {
        edgesOf(o.q, '~');
        exitsTo(o.q, '~');
        // From the selected pill (its close button is its right end) into the stages the opened pipeline starts with.
        const pill = boxOf(`.crm-ov-exit-wrap.is-selected`), index = arr(p.exits).indexOf(o.x.edges[0]);
        (columnsOf(o.q)[0] || []).forEach((s) => carry(pill, boxOf(stageSel(s.id)), `x${index}`, `exit:${o.x.key}`, s.id));
      }
      // Lost lanes: under the stage columns of their pipeline, from the first column to the end of its exits column;
      // each count under its column. Measured here (read), written below with the arrows (write), only when changed.
      const lanes = [];
      for (const lane of surface.querySelectorAll('[data-ov-lane]')) {
        const prefix = lane.dataset.ovLane, q = prefix ? o?.q : p;
        if (!q) continue;
        const cols = [...surface.querySelectorAll('[data-ov-col]')].filter((c) => c.dataset.ovCol.startsWith('~') === !!prefix);
        const firstCol = cols.length ? boxOf(`[data-ov-col="${prefix}0"]`) : null;
        const lastCol = cols.length ? boxOf(`[data-ov-col="${prefix}${cols.length - 1}"]`) : null;
        const caps = boxOf(flow ? `.crm-ov-fcol.is-exits${prefix ? '.is-linked' : ':not(.is-linked)'}` : `.crm-ov-exits${prefix ? '.is-linked' : ':not(.is-linked)'}`);
        if (!firstCol || !lastCol) continue;
        // Board: from the first stage column to the end of the exits (the label under them). Flowchart: from the entry
        // (the label under it) to the last stage column, clear of the exits.
        const entry = flow && !prefix ? surface.querySelector('[data-ov-entry]')?.parentElement : null;
        const start = entry ? { l: entry.offsetLeft, r: entry.offsetLeft + entry.offsetWidth } : null;
        const left = start ? start.l : firstCol.l, right = flow ? lastCol.r : caps ? caps.r : lastCol.r;
        const labelWidth = flow ? (start ? start.r - start.l : 0) : caps ? caps.r - caps.l : 0;
        const groups = [...lane.querySelectorAll('[data-ov-lost-col]')].map((g) => ({ g, box: boxOf(`[data-ov-col="${g.dataset.ovLostCol}"]`) }));
        lanes.push({ lane, left, width: right - left, label: labelWidth, groups });
        if (flow) {
          const counts = new Map(arr(lostOf(q)?.by_stage).map((b) => [text(b.stage_id), Number(b.count) || 0]));
          const top = lane.offsetTop;
          for (const s of arr(q.stages)) {
            if (!(counts.get(s.id) > 0)) continue;
            const b = boxOf(stageSel(s.id)); if (!b) continue;
            paths.push(`<path class="crm-ov-edge is-drop" d="M${b.cx},${b.b} L${b.cx},${top}" data-from="${escHtml(s.id)}" data-to="lost"/>`);
          }
        }
      }
      const setStyle = (el, prop, value) => { if (el.style[prop] !== value) el.style[prop] = value; };
      for (const { lane, left, width, label, groups } of lanes) {
        setStyle(lane, 'left', `${left}px`); setStyle(lane, 'width', `${Math.max(0, width)}px`);
        const tag = lane.querySelector('.crm-ov-lost-label'); if (tag) setStyle(tag, 'minWidth', label ? `${label}px` : '');
        for (const { g, box } of groups) if (box) setStyle(g, 'left', `${box.cx - left}px`);
      }
      // From the children's layout boxes, not scrollWidth: a stage still sliding in (a transform) would count there.
      let wide = surface.clientWidth, tall = surface.clientHeight;
      for (const child of surface.children) {
        if (child === svg) continue;
        wide = Math.max(wide, child.offsetLeft + child.offsetWidth); tall = Math.max(tall, child.offsetTop + child.offsetHeight);
      }
      svg.setAttribute('width', String(wide)); svg.setAttribute('height', String(tall));
      svg.innerHTML = `<defs>${['order', 'automatic', 'fanout'].map((k) => `<marker id="crm-ov-head-${k}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" class="crm-ov-head is-${k}"/></marker>`).join('')}</defs>${paths.join('')}`;
      // A hand-off just opened is scrolled into view when the two pipelines are wider than the widget.
      if (reveal) {
        reveal = false;
        // From the exits: the selected pill, its line across the divider and the opened pipeline's first stages.
        const scroller = surface.parentElement, from = surface.querySelector('.crm-ov-exit-wrap.is-selected')?.parentElement;
        if (from && scroller && scroller.scrollWidth > scroller.clientWidth + 1) scroller.scrollLeft = Math.max(0, from.offsetLeft - 24);
      }
    }
    const scheduleArrows = () => { if (!raf) raf = requestAnimationFrame(drawArrows); };

    const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    let drawnStyle = '', leaving = 0;
    /**
     * `motion`: 'enter' when a hand-off just opened (its pipeline slides in and its line grows across); a change of
     * style cross-fades. Opacity and transform only (CSS, "Motion"), none with reduced motion.
     */
    function render(motion = ''){
      const list = pipelines();
      card.close();
      if (!list.length) { host.innerHTML = emptyHtml(); drawnStyle = ''; return; }
      const p = current();
      const style = ctx.style === 'flowchart' ? 'flowchart' : 'board';
      host.innerHTML = `${switcherHtml(list)}${style === 'flowchart' ? flowHtml(p) : boardHtml(p)}`;
      host.dataset.ovStyle = style;
      const surface = host.querySelector('.crm-ov-board, .crm-ov-flow');
      if (surface && !still()) {
        const cls = motion === 'enter' ? 'is-entering' : drawnStyle && drawnStyle !== style ? 'is-restyled' : '';
        // Once played, so a later redraw of the arrows (a resize) does not play it again.
        if (cls) { surface.classList.add(cls); setTimeout(() => surface.classList.remove(cls), 320); }
      }
      drawnStyle = style;
      scheduleArrows();
    }
    /** Closes the open hand-off: its pipeline fades out, then the widget redraws (at once with reduced motion). */
    function leave(then){
      const surface = host.querySelector('.crm-ov-board.is-open, .crm-ov-flow.is-open');
      clearTimeout(leaving);
      if (!surface || still()) { then(); return; }
      surface.classList.remove('is-entering');
      surface.classList.add('is-leaving');
      leaving = setTimeout(then, 150);
    }
    /** Hovering a stage, exit, edge or the entry brings the arrows that touch it forward; the others dim. */
    function emphasize(el){
      const svg = host.querySelector('.crm-ov-arrows'); if (!svg) return;
      const ids = !el ? [] : el.dataset.ovLostStage ? [el.dataset.ovLostStage.replace(/^~/, '')] : el.dataset.ovLost !== undefined ? ['lost'] : el.dataset.ovStage ? [el.dataset.ovStage] : el.dataset.ovExit ? [`exit:${el.dataset.ovExit}`] : el.dataset.ovEntry !== undefined ? ['entry'] : [];
      let any = false;
      for (const path of svg.querySelectorAll('.crm-ov-edge')) {
        const hot = el?.dataset.ovEdge ? path === el : ids.some((id) => path.dataset.from === id || path.dataset.to === id);
        if (hot !== path.classList.contains('is-hot')) path.classList.toggle('is-hot', hot);
        any ||= hot;
      }
      if (any !== svg.classList.contains('has-hot')) svg.classList.toggle('has-hot', any);
    }
    function modelFor(el){
      const p = current(); if (!p) return null;
      const o = opened(p);
      if (el.dataset.ovStage) { const owner = ownerOf(el.dataset.ovStage); const s = owner && stageById(owner, el.dataset.ovStage); return s ? stageModel(owner, s) : null; }
      if (el.dataset.ovExit) {
        const linked = el.dataset.ovExit.startsWith('~'), q = linked ? o?.q : p, key = linked ? el.dataset.ovExit.slice(1) : el.dataset.ovExit;
        const x = q && exitsOf(q).find((e) => e.key === key);
        return x ? { ...edgeModel(q, { ...x.edges[0], refs: x.edges.flatMap((e) => arr(e.refs)) }, true), title: x.label, kindLabel: ctx.L('ov_exit', 'Leaves the pipeline') } : null;
      }
      if (el.dataset.ovEdge) {
        const linked = el.dataset.ovEdge.startsWith('~'), q = linked ? o?.q : p, key = linked ? el.dataset.ovEdge.slice(1) : el.dataset.ovEdge;
        const edge = q && (key.startsWith('x') ? arr(q.exits)[Number(key.slice(1))] : arr(q.edges)[Number(key.slice(1))]);
        return edge ? edgeModel(q, edge, key.startsWith('x')) : null;
      }
      if (el.dataset.ovLost !== undefined || el.dataset.ovLostStage) {
        const raw = el.dataset.ovLostStage || '', linked = (el.dataset.ovLost ?? raw).startsWith('~'), q = linked ? o?.q : p;
        const lost = lostOf(q); if (!lost) return null;
        const L = ctx.L, stageId = linked ? raw.slice(1) : raw, s = stageId ? stageById(q, stageId) : null;
        const by = s ? arr(lost.by_stage).find((b) => text(b.stage_id) === s.id) || {} : null;
        // The automations that mark leads lost: the lane's refs and those of the automated "lost" exits it replaces.
        const refs = new Set([...arr(lost.refs), ...arr(q.exits).filter((x) => text(obj(x.to).kind) === 'lost').flatMap((x) => arr(x.refs))]);
        const templateId = text(q.template_id);
        return {
          title: s ? L('ov_lost_from', 'Lost from {stage}', { stage: s.title }) : L('ov_lost_lane', 'Lost · last {n} days', { n: Number(lost.window_days) || 30 }),
          color: s ? s.color : '#d92d20', kindLabel: L('ov_lost_kind', 'Lost'),
          stats: [[L('ov_lost_count', 'Leads lost'), Number(s ? by.count : lost.total || 0).toLocaleString()], [L('ov_lost_value', 'Value lost'), money(s ? by.value_cents : lost.value_cents)]],
          reasons: s ? arr(by.reasons) : arr(lost.reasons),
          automationCount: refs.size,
          loadEntries: ctx.map?.automations_visible && refs.size ? () => readInventory(ctx.orgId, templateId).then((entries) => entries.filter((e) => refs.has(e.ref))) : null,
          openAutomations: refs.size ? () => ctx.openAutomations(templateId ? { template_id: templateId } : {}) : null,
          showRows: () => ctx.showLost()
        };
      }
      if (el.dataset.ovEntry !== undefined) return { title: text(p.entry?.label) || ctx.L('ov_new_leads', 'New leads'), stats: [[ctx.L('ov_count', 'Rows'), Number(p.entry?.count || 0).toLocaleString()]],
        automationCount: Number(p.entry?.automations) || 0,
        loadEntries: ctx.map?.automations_visible && Number(p.entry?.automations) && p.kind === 'scope' ? () => readInventory(ctx.orgId, '').then((entries) => entries.filter((e) => text(obj(e.group).kind) === 'new_leads')) : null,
        openAutomations: p.kind === 'scope' ? () => ctx.openAutomations({}) : null,
        showRows: () => ctx.showRows({ field: 'stage_id', value: '', label: text(p.entry?.label) || ctx.L('ov_new_leads', 'New leads') }) };
      return null;
    }
    const hit = (event) => event.target.closest?.('[data-ov-stage], [data-ov-exit], [data-ov-edge], [data-ov-entry], [data-ov-lost], [data-ov-lost-stage]');
    const hoverable = () => window.matchMedia?.('(hover: hover)').matches !== false;
    function onOver(event){ const el = hit(event); if (!el || !hoverable()) return; emphasize(el); card.keep(); const m = modelFor(el); if (m) card.open(el, m); }
    function onOut(event){ const el = hit(event); if (el && !el.contains(event.relatedTarget)) { if (!hit({ target: event.relatedTarget || host })) emphasize(null); card.soon(); } }
    function onFocus(event){ const el = hit(event); if (!el) return; emphasize(el); const m = modelFor(el); if (m) card.open(el, m); }
    function onClick(event){
      if (event.target.closest('[data-ov-prev]')) { const n = pipelines().length; index = (index - 1 + n) % n; open = ''; render(); return; }
      if (event.target.closest('[data-ov-next]')) { index = (index + 1) % pipelines().length; open = ''; render(); return; }
      const expand = event.target.closest('[data-ov-expand]');
      // One hand-off open at a time: another one replaces it; the open one's button closes it.
      if (expand) {
        const next = open === expand.dataset.ovExpand ? '' : expand.dataset.ovExpand;
        // Another hand-off: the open one fades out first, then the new one slides in.
        const show = () => { open = next; reveal = !!open; render(open ? 'enter' : ''); };
        if (open) leave(show); else show();
        return;
      }
      if (event.target.closest('[data-ov-collapse]')) { leave(() => { open = ''; render(); host.querySelector('[data-ov-expand]')?.focus({ preventScroll: true }); }); return; }
      if (event.target.closest('.crm-ov-card')) return;
      const el = hit(event);
      if (!el) { card.close(); return; }
      // A tap opens the card (touch has no hover); a second tap on the same stage closes it.
      if (card.anchor === el && !hoverable()) { card.close(); return; }
      const m = modelFor(el); if (m) card.open(el, m);
    }
    function onKey(event){ if (event.key === 'Escape' && card.anchor) { const a = card.anchor; card.close(); a.focus?.(); } }
    host.addEventListener('mouseover', onOver);
    host.addEventListener('mouseout', onOut);
    host.addEventListener('focusin', onFocus);
    host.addEventListener('click', onClick);
    host.addEventListener('keydown', onKey);
    const outside = (event) => { if (!host.contains(event.target)) card.close(); };
    document.addEventListener('pointerdown', outside, true);
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleArrows) : null;
    resize?.observe(host);
    render();
    let last = '';
    return {
      update(next){
        const key = JSON.stringify([next.style, [...arr(next.map?.pipelines), ...arr(next.map?.linked)].map((p) => [p.id, p.stages.map((s) => [s.id, s.count, s.value_cents, s.avg_days_in_stage, s.column, s.automations]), p.edges, p.exits, p.entry, p.lost]), pipelinesOf(next).map((p) => [p.id, p.stages.map((s) => [s.id, s.count, s.value_cents])])]);
        ctx = next;
        if (key === last) { scheduleArrows(); return; }
        last = key; render();
      },
      destroy(){ card.close(); clearTimeout(leaving); resize?.disconnect(); if (raf) cancelAnimationFrame(raf); document.removeEventListener('pointerdown', outside, true); host.innerHTML = ''; }
    };
  }

  // ---- Summary widget --------------------------------------------------------------------------------------------------
  function mountSummary(host, initial){
    let ctx = initial, last = '';
    host.classList.add('crm-ov-summary');
    function stats(){
      const L = ctx.L, result = obj(ctx.result), rows = arr(result.rows), collection = obj(ctx.view).collection;
      const since = Date.now() - 30 * 86400000;
      const recent = (key) => rows.filter((r) => Date.parse(text(r[key])) >= since).length;
      const value = arr(result.groups).length ? arr(result.groups).reduce((n, g) => n + (Number(g.value_cents) || 0), 0) : rows.reduce((n, r) => n + (Number(r.value_cents) || 0), 0);
      const days = rows.map((r) => r.days_in_stage).filter((d) => d != null && Number.isFinite(Number(d))).map(Number);
      const autos = ctx.map ? arr(ctx.map.pipelines).reduce((n, p) => n + arr(p.stages).reduce((m, s) => m + (Number(obj(s.automations).total) || 0), 0) + (Number(obj(p.entry).automations) || 0), 0) : null;
      const out = [
        { icon: 'fa-list', label: L('ov_stat_rows', 'In this view'), value: Number(result.total ?? rows.length).toLocaleString() },
        ...(value ? [{ icon: 'fa-dollar-sign', label: L('ov_stat_value', 'Value'), value: money(value) }] : []),
        { icon: 'fa-seedling', label: L('ov_stat_new', 'New in 30 days'), value: recent('created_at').toLocaleString() }
      ];
      if (collection === 'opportunities') {
        out.push({ icon: 'fa-trophy', label: L('ov_stat_won', 'Won in 30 days'), value: recent('won_at').toLocaleString(), tone: 'won' });
        out.push({ icon: 'fa-circle-xmark', label: L('ov_stat_lost', 'Lost in 30 days'), value: recent('lost_at').toLocaleString(), tone: 'lost' });
      }
      if (days.length) out.push({ icon: 'fa-hourglass-half', label: L('ov_stat_days', 'Avg. days in stage'), value: L('ov_days', '{n} days', { n: Math.round(days.reduce((a, b) => a + b, 0) / days.length) }) });
      if (autos != null) out.push({ icon: 'fa-bolt', label: L('ov_stat_automations', 'Automations'), value: autos.toLocaleString() });
      return out;
    }
    function render(){
      const list = stats();
      const key = JSON.stringify(list); if (key === last) return; last = key;
      host.innerHTML = `<div class="crm-ov-stats">${list.map((s) => `<div class="crm-ov-stat${s.tone ? ` is-${s.tone}` : ''}"><span class="crm-ov-stat-icon"><i class="fas ${s.icon}" aria-hidden="true"></i></span><span class="crm-ov-stat-text"><b>${escHtml(s.value)}</b><small>${escHtml(s.label)}</small></span></div>`).join('')}</div>`;
    }
    render();
    return { update(next){ ctx = next; render(); }, destroy(){ host.innerHTML = ''; } };
  }

  // ---- List widget ---------------------------------------------------------------------------------------------------
  function mountList(host, initial){
    let ctx = initial, last = '';
    host.classList.add('crm-ov-list');
    const rowsOf = () => {
      const rows = arr(obj(ctx.result).rows), focus = ctx.focus;
      if (!focus) return rows;
      return rows.filter((r) => { const v = r[focus.field]; return (Array.isArray(v) ? text(v[0]) : text(v)) === text(focus.value); });
    };
    function primary(r){
      const c = obj(ctx.view).collection;
      const title = c === 'contacts' ? r.name : (r.contact_name || r.title);
      const sub = c === 'contacts' ? (r.phone || r.email) : [r.title !== r.contact_name ? r.title : '', r.address].map(text).find((v) => v && v !== text(title)) || '';
      return { title: text(title) || ctx.L('untitled', 'Untitled'), sub: text(sub) };
    }
    function pill(r){
      const def = obj(obj(ctx.view).definition);
      const key = text(def.group_by) || (obj(ctx.view).collection === 'opportunities' ? 'stage_id' : 'state');
      const field = arr(obj(ctx.result).fields).find((f) => f.key === key);
      const v = r[key]; const value = Array.isArray(v) ? text(v[0]) : text(v);
      const opt = arr(field?.options).find((o) => o.value === value);
      return opt ? `<span class="crm-pill" style="color:${escHtml(safeColor(opt.color))};background:${escHtml(safeColor(opt.color))}14"><span class="dot"></span>${escHtml(opt.label)}</span>` : '';
    }
    function render(){
      const L = ctx.L, rows = rowsOf();
      const key = JSON.stringify([ctx.focus, rows.slice(0, 200).map((r) => [r.id, r.revision, r.updated_at, r.title, r.name, r.stage_id, r.value_cents])]);
      if (key === last) return; last = key;
      const focus = ctx.focus ? `<div class="crm-ov-focus"><span>${escHtml(L('ov_showing', 'Showing {name}', { name: ctx.focus.label }))}</span><button type="button" class="crm-btn icon ghost small" data-ov-clear-focus aria-label="${escHtml(L('ov_show_all', 'Show all rows'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>` : '';
      host.innerHTML = `${focus}${rows.length ? `<ul class="crm-ov-rows">${rows.slice(0, 200).map((r) => { const p = primary(r); return `<li><button type="button" class="crm-ov-row" data-ov-row="${escHtml(r.id)}"><span class="crm-ov-row-text"><b>${escHtml(p.title)}</b>${p.sub ? `<small>${escHtml(p.sub)}</small>` : ''}</span>${pill(r)}${r.value_cents ? `<span class="crm-ov-row-value">${escHtml(shortMoney(r.value_cents))}</span>` : ''}</button></li>`; }).join('')}</ul>${rows.length > 200 ? `<p class="crm-ov-card-dim crm-ov-more">${escHtml(L('ov_more_rows', '{n} more in the list', { n: rows.length - 200 }))}</p>` : ''}` : `<div class="crm-ov-empty"><p>${escHtml(L('nothing_here', 'Nothing here yet'))}</p></div>`}`;
    }
    host.addEventListener('click', (event) => {
      const row = event.target.closest('[data-ov-row]'); if (row) { ctx.openDrawer(row.dataset.ovRow); return; }
      if (event.target.closest('[data-ov-clear-focus]')) ctx.clearFocus?.();
    });
    render();
    return { update(next){ ctx = next; render(); }, destroy(){ host.innerHTML = ''; } };
  }

  // ---- Automations widget ------------------------------------------------------------------------------------------
  function mountAutomations(host, initial){
    let ctx = initial, last = '', ticket = 0;
    host.classList.add('crm-ov-automations');
    async function render(){
      const L = ctx.L, list = pipelinesOf(ctx);
      const key = JSON.stringify([ctx.map?.automations_visible, list.map((p) => [p.id, p.template_id, p.stages.map((s) => s.id)])]);
      if (key === last) return; last = key;
      if (!ctx.map?.automations_visible) { host.innerHTML = `<div class="crm-ov-empty"><i class="fas fa-bolt" aria-hidden="true"></i><p>${escHtml(ctx.map ? L('ov_automations_hidden', 'You can see how many automations run here, not what they do.') : L('ov_automations_none', 'No automations to show for these rows.'))}</p></div>`; return; }
      const mine = ++ticket;
      host.innerHTML = `<p class="crm-ov-card-dim"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> ${escHtml(L('ov_loading_automations', 'Loading automations'))}</p>`;
      const sections = await Promise.all(list.filter((p) => p.template_id).map(async (p) => ({ p, entries: await readInventory(ctx.orgId, p.template_id) })));
      if (mine !== ticket) return;
      const html = sections.map(({ p, entries }) => {
        const byStage = p.stages.map((s) => ({ s, entries: entries.filter((e) => text(obj(e.group).stage_id) === plainStage(p.template_id, s.id)) })).filter((x) => x.entries.length);
        const general = entries.filter((e) => !text(obj(e.group).stage_id));
        const block = (title, color, stageId, items) => `<section class="crm-ov-auto-stage" style="--stage-color:${escHtml(safeColor(color))}"><h5>${escHtml(title)}</h5><ul>${[...items].sort((a, b) => (isTransition(b) ? 1 : 0) - (isTransition(a) ? 1 : 0)).map((e) => { const line = entryLine(e); return `<li><button type="button" class="crm-ov-auto" data-ov-auto-template="${escHtml(p.template_id)}" data-ov-auto-stage="${escHtml(stageId)}" title="${escHtml(e.ref)}"><i class="fas ${isTransition(e) ? 'fa-right-long crm-ov-move' : escHtml(TOPIC_ICONS[e.topic] || 'fa-bolt')}" aria-hidden="true"></i><span><b>${escHtml(line.title)}</b>${line.detail ? `<small>${escHtml(line.detail)}</small>` : ''}</span></button></li>`; }).join('')}</ul></section>`;
        return `${sections.length > 1 ? `<h4 class="crm-ov-auto-pipe">${escHtml(p.label)}</h4>` : ''}${general.length ? block(L('ov_every_stage', 'Every stage'), '', '', general) : ''}${byStage.map((x) => block(x.s.title, x.s.color, x.s.id, x.entries)).join('')}`;
      }).join('');
      host.innerHTML = html || `<div class="crm-ov-empty"><i class="fas fa-bolt" aria-hidden="true"></i><p>${escHtml(L('ov_automations_none', 'No automations to show for these rows.'))}</p></div>`;
    }
    host.addEventListener('click', (event) => {
      const b = event.target.closest('[data-ov-auto-template]'); if (!b) return;
      ctx.openAutomations({ template_id: b.dataset.ovAutoTemplate, stage_id: b.dataset.ovAutoStage });
    });
    render();
    return { update(next){ ctx = next; render(); }, destroy(){ ticket++; host.innerHTML = ''; } };
  }

  const T = (key, fallback) => (L) => L(key, fallback);
  registerWidget('pipeline', { title: T('ov_w_pipeline', 'Pipeline'), icon: 'fa-diagram-next', styles: [{ id: 'board', label: T('ov_style_board', 'Board') }, { id: 'flowchart', label: T('ov_style_flowchart', 'Flowchart') }], defaultStyle: 'board', mount: mountPipeline });
  registerWidget('summary', { title: T('ov_w_summary', 'Summary'), icon: 'fa-gauge-high', styles: [{ id: 'stats', label: T('ov_style_stats', 'Numbers') }], defaultStyle: 'stats', mount: mountSummary });
  registerWidget('list', { title: T('ov_w_list', 'List'), icon: 'fa-list', styles: [{ id: 'compact', label: T('ov_style_compact', 'Compact') }], defaultStyle: 'compact', mount: mountList });
  registerWidget('automations', { title: T('ov_w_automations', 'Automations'), icon: 'fa-bolt', styles: [{ id: 'words', label: T('ov_style_words', 'In words') }], defaultStyle: 'words', mount: mountAutomations });

  // ---- The overview: rows of widgets with their menus ------------------------------------------------------------------
  /**
   * mount(host, options) → { update(), destroy() }. options: { orgId, L, view() (the draft), result(), change(widgets),
   * openDrawer(id), openAutomations(scope), listActions, showRows(patch), refresh() }.
   */
  function mount(host, options){
    ensureStyles();
    loadSchedule();
    const L = options.L, esc = escHtml;
    const instances = new Map(); // id -> { kind, style, handle, body, tile }
    let map = null, mapKey = '', mapTicket = 0, focus = null, menu = null;
    const root = document.createElement('div');
    root.className = 'crm-ov';
    root.innerHTML = `<div class="crm-ov-grid"></div><div class="crm-ov-foot"><button type="button" class="crm-btn small ghost" data-ov-add-bottom><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('ov_add_widget', 'Add widget'))}</button></div>`;
    host.replaceChildren(root);
    const grid = root.querySelector('.crm-ov-grid');
    const view = () => obj(options.view());
    const widgets = () => widgetsOf(view().definition);
    const titleOf = (kind) => { const def = registry.get(kind); return def ? (typeof def.title === 'function' ? def.title(L) : text(def.title) || kind) : kind; };
    const labelOf = (style) => typeof style.label === 'function' ? style.label(L) : text(style.label) || style.id;

    function ctxFor(w, body){
      const r = body?.getBoundingClientRect?.() || { width: 0, height: 0 };
      return {
        orgId: options.orgId, view: view(), result: options.result(), map, style: styleOf(w), span: w.span, options: obj(w.options), size: { width: Math.round(r.width), height: Math.round(r.height) },
        api: window.PlatformAPI, L, esc, focus,
        // The widget's own controls in its header row, before the ⋯ menu (which stays last).
        head: body?.closest?.('.crm-ov-tile')?.querySelector('[data-ov-head]') || null,
        openDrawer: (id) => options.openDrawer(id), openAutomations: (scope) => options.openAutomations(scope),
        listActions: window.FirstMateListActions || null,
        showRows: (patch) => showRows(patch),
        // The leads lost lately: the "Lost in the last 30 days" view, or the same filter on this one.
        showLost: () => options.showLost ? options.showLost() : showRows(null),
        clearFocus: () => { focus = null; updateAll(); },
        refresh: () => options.refresh?.()
      };
    }
    /** Show these rows: the list widget narrows to them; with no list widget the view's list does. */
    function showRows(patch){
      if (widgets().some((w) => w.kind === 'list')) {
        focus = patch && text(patch.field) ? { field: text(patch.field), value: text(patch.value), label: text(patch.label) } : null;
        updateAll();
        const list = [...instances.values()].find((i) => i.kind === 'list');
        list?.tile.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      options.showRows?.(patch);
    }
    function change(next){ closeMenu(); options.change(next.map((w) => ({ id: w.id, kind: w.kind, style: w.style || '', span: w.span, ...(w.options ? { options: w.options } : {}) }))); }

    function tileHtml(w){
      const def = registry.get(w.kind);
      return `<header class="crm-ov-tile-head"><span class="crm-ov-tile-icon"><i class="fas ${esc(def?.icon || 'fa-square')}" aria-hidden="true"></i></span><h3>${esc(titleOf(w.kind))}</h3><div class="crm-ov-tile-tools" data-ov-head></div><button type="button" class="crm-btn icon ghost small crm-ov-dots" data-ov-menu="${esc(w.id)}" aria-haspopup="menu" aria-label="${esc(L('ov_widget_menu', '{name} options', { name: titleOf(w.kind) }))}" title="${esc(L('ov_widget_options', 'Widget options'))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button></header><div class="crm-ov-tile-body"></div>`;
    }
    function render(){
      const list = widgets();
      const seen = new Set();
      // Tiles keep their nodes (and the widget its state) while their kind and style stay; order follows the list.
      list.forEach((w, i) => {
        seen.add(w.id);
        let inst = instances.get(w.id);
        if (inst && inst.kind !== w.kind) { destroyInstance(w.id); inst = null; }
        if (!inst) {
          const tile = document.createElement('section');
          tile.className = 'crm-ov-tile'; tile.dataset.ovWidget = w.id; tile.innerHTML = tileHtml(w);
          inst = { kind: w.kind, style: null, handle: null, tile, body: tile.querySelector('.crm-ov-tile-body') };
          instances.set(w.id, inst);
        }
        inst.tile.dataset.ovKind = w.kind; inst.tile.dataset.ovSpan = w.span;
        if (grid.children[i] !== inst.tile) grid.insertBefore(inst.tile, grid.children[i] || null);
        const style = styleOf(w);
        inst.tile.dataset.ovStyle = style;
        // A tile drawn before its widget's file registered gets its title and icon once it has.
        if (registry.has(w.kind) && !inst.titled) { inst.titled = true; const head = inst.tile.querySelector('.crm-ov-tile-head'); const fresh = document.createElement('div'); fresh.innerHTML = tileHtml(w); head.replaceWith(fresh.firstElementChild); }
        if (!registry.has(w.kind)) { if (!inst.waiting) { inst.body.innerHTML = `<div class="crm-ov-empty"><p>${esc(L('ov_widget_loading', 'Loading…'))}</p></div>`; inst.waiting = true; } return; }
        inst.waiting = false;
        if (inst.handle && inst.style !== style) { try { inst.handle.destroy?.(); } catch (_) {} inst.handle = null; inst.body.innerHTML = ''; inst.body.className = 'crm-ov-tile-body'; }
        inst.style = style;
        const ctx = ctxFor(w, inst.body);
        try {
          if (!inst.handle) inst.handle = registry.get(w.kind).mount(inst.body, ctx) || {};
          else inst.handle.update?.(ctx);
        } catch (error) { inst.body.innerHTML = `<div class="crm-ov-empty"><p>${esc(L('ov_widget_failed', 'This widget could not be shown.'))}</p></div>`; console.warn('[crm overview]', w.kind, error); }
      });
      for (const id of [...instances.keys()]) if (!seen.has(id)) destroyInstance(id);
      // Halves pair left to right in order; a full widget breaks the pairing.
      let open = false;
      for (const w of list) { const t = instances.get(w.id)?.tile; if (!t) continue; if (w.span === 'half') { t.dataset.ovPair = open ? 'right' : 'left'; open = !open; } else { delete t.dataset.ovPair; open = false; } }
      root.querySelector('[data-ov-add-bottom]').hidden = list.length >= MAX_WIDGETS;
    }
    function destroyInstance(id){ const inst = instances.get(id); if (!inst) return; try { inst.handle?.destroy?.(); } catch (_) {} inst.tile.remove(); instances.delete(id); }
    function updateAll(){ render(); }

    // The map is read again only when what it depends on changes (collection, filter, grouping, search).
    function readMapIfNeeded(){
      const v = view(); if (!v.collection) return;
      const def = obj(v.definition);
      const body = { collection: v.collection, definition: { filter: def.filter || { match: 'all', rules: [] }, sort: arr(def.sort), group_by: text(def.group_by), layout: 'list', columns: arr(def.columns) }, search: text(options.search?.()) };
      const key = JSON.stringify([body, obj(options.result()).total]);
      if (key === mapKey) return; mapKey = key;
      const mine = ++mapTicket;
      readMap(options.orgId, { ...body, ...(v.id ? { view_id: v.id } : {}) }).then((result) => { if (mine !== mapTicket) return; map = result; render(); });
    }

    // ---- The three-dot menu ----
    function closeMenu(){ if (!menu) return; menu.el.remove(); menu.button?.setAttribute('aria-expanded', 'false'); menu = null; }
    function openMenu(button, widgetId){
      closeMenu();
      const list = widgets(); const i = list.findIndex((w) => w.id === widgetId); const w = list[i];
      const def = w ? registry.get(w.kind) : null;
      const el = document.createElement('div');
      el.className = 'crm-pop crm-ov-menu'; el.setAttribute('role', 'menu');
      const item = (attrs, icon, label, extra = '') => `<button type="button" class="crm-pop-item" role="menuitem" ${attrs}><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(label)}</span>${extra}</button>`;
      const addItems = KINDS.map((k) => item(`data-ov-add="${k}"`, registry.get(k)?.icon || 'fa-square', titleOf(k))).join('');
      if (w) {
        const styles = arr(def?.styles);
        const current = styleOf(w);
        el.innerHTML = `${styles.length > 1 ? `<h5>${esc(L('ov_style', 'Style'))}</h5>${styles.map((s) => item(`data-ov-style="${esc(s.id)}" role="menuitemradio" aria-checked="${s.id === current}"`, s.id === current ? 'fa-check' : 'fa-circle crm-ov-blank', labelOf(s))).join('')}` : ''}
          <h5>${esc(L('ov_size', 'Size'))}</h5>
          ${item(`data-ov-span="full" role="menuitemradio" aria-checked="${w.span === 'full'}"`, w.span === 'full' ? 'fa-check' : 'fa-circle crm-ov-blank', L('ov_full_width', 'Full width'))}
          ${item(`data-ov-span="half" role="menuitemradio" aria-checked="${w.span === 'half'}"`, w.span === 'half' ? 'fa-check' : 'fa-circle crm-ov-blank', L('ov_half_width', 'Half width'))}
          <h5>${esc(L('ov_arrange', 'Arrange'))}</h5>
          ${i > 0 ? item('data-ov-move="-1"', 'fa-arrow-up', L('ov_move_up', 'Move up')) : ''}
          ${i < list.length - 1 ? item('data-ov-move="1"', 'fa-arrow-down', L('ov_move_down', 'Move down')) : ''}
          ${list.length > 1 ? item('data-ov-remove', 'fa-trash-can', L('ov_remove', 'Remove')) : ''}
          ${list.length < MAX_WIDGETS ? `<h5>${esc(L('ov_add_widget', 'Add widget'))}</h5>${addItems}` : ''}`;
      } else el.innerHTML = `<h5>${esc(L('ov_add_widget', 'Add widget'))}</h5>${addItems}`;
      root.appendChild(el);
      const host = root.getBoundingClientRect(), a = button.getBoundingClientRect();
      const width = Math.min(240, host.width - 16);
      el.style.width = `${width}px`;
      el.style.left = `${Math.max(8, Math.min(a.right - host.left - width, host.width - width - 8))}px`;
      el.style.top = `${a.bottom - host.top + 4}px`;
      button.setAttribute('aria-expanded', 'true');
      menu = { el, button, widgetId };
      setTimeout(() => el.querySelector('[aria-checked="true"], .crm-pop-item')?.focus({ preventScroll: true }), 0);
      el.addEventListener('click', (event) => {
        const b = event.target.closest('.crm-pop-item'); if (!b) return;
        const d = b.dataset, next = widgets();
        const at = next.findIndex((x) => x.id === widgetId);
        if (d.ovStyle) { next[at] = { ...next[at], style: d.ovStyle }; return change(next); }
        if (d.ovSpan) { next[at] = { ...next[at], span: d.ovSpan }; return change(next); }
        if (d.ovMove) { const to = at + Number(d.ovMove); const [x] = next.splice(at, 1); next.splice(to, 0, x); return change(next); }
        if (d.ovRemove !== undefined) { next.splice(at, 1); return change(next); }
        if (d.ovAdd) {
          const ids = new Set(next.map((x) => x.id)); let n = next.length + 1; while (ids.has(`w${n}`)) n++;
          const added = { id: `w${n}`, kind: d.ovAdd, style: registry.get(d.ovAdd)?.defaultStyle || '', span: d.ovAdd === 'pipeline' || d.ovAdd === 'schedule' ? 'full' : 'half' };
          if (at >= 0) next.splice(at + 1, 0, added); else next.push(added);
          return change(next);
        }
      });
      el.addEventListener('keydown', (event) => {
        const items = [...el.querySelectorAll('.crm-pop-item')]; const k = items.indexOf(document.activeElement);
        if (event.key === 'ArrowDown') { event.preventDefault(); items[(k + 1) % items.length]?.focus(); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); items[(k - 1 + items.length) % items.length]?.focus(); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); const b = menu?.button; closeMenu(); b?.focus(); }
      });
    }
    root.addEventListener('click', (event) => {
      const dots = event.target.closest('[data-ov-menu]');
      if (dots) { if (menu?.widgetId === dots.dataset.ovMenu) closeMenu(); else openMenu(dots, dots.dataset.ovMenu); return; }
      const add = event.target.closest('[data-ov-add-bottom]');
      if (add) { if (menu && !menu.widgetId) closeMenu(); else openMenu(add, ''); }
    });
    const outside = (event) => { if (menu && !menu.el.contains(event.target) && !event.target.closest?.('[data-ov-menu], [data-ov-add-bottom]')) closeMenu(); };
    document.addEventListener('pointerdown', outside, true);
    const onRegistered = () => render();
    listeners.add(onRegistered);
    render(); readMapIfNeeded();
    return {
      update(){ readMapIfNeeded(); render(); },
      /** The map is stale (a card moved, an automation changed). */
      invalidate(){ mapKey = ''; readMapIfNeeded(); },
      destroy(){ closeMenu(); listeners.delete(onRegistered); document.removeEventListener('pointerdown', outside, true); for (const id of [...instances.keys()]) destroyInstance(id); root.remove(); }
    };
  }

  window.FirstMateCrmOverview = Object.assign(window.FirstMateCrmOverview || {}, {
    registerWidget, mount, widgetsOf, defaultWidgets: () => DEFAULT_WIDGETS.map((w) => ({ ...w })), kinds: () => KINDS.slice(),
    /** For widget files: the pipelines the view's rows move through (the map's, else from the stage groups). */
    pipelines: pipelinesOf, readInventory
  });
})();

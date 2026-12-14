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
    return list.map((w, i) => ({ id: text(w.id) || `w${i + 1}`, kind: text(w.kind), style: text(w.style), span: w.span === 'half' ? 'half' : 'full', ...(w.minimized === true ? { minimized: true } : {}), ...(w.options && typeof w.options === 'object' ? { options: w.options } : {}) }));
  }

  // ---- Styles and the schedule widget's file -------------------------------------------------------------------------
  // The styles live in this file, so they are always the version of the code that draws them. The overview follows its
  // panel's own width (container queries), never the screen's: below ~620 px every widget is full width. Colours are
  // the --fm-* tokens with the light colour as fallback; stages use the fm-stage look.
  const STYLES = `
.crm-content.crm-ov-host{border:0;border-radius:0;background:none}
.crm-ov{container-type:inline-size;container-name:crm-ov;position:relative;padding:2px 2px 8px;min-height:100%}
/* Filling the height (set by the layout pass when the content area is tall enough): the rows share it by what each
   widget kind declares (natural, or grow with a weight above a minimum); the page never scrolls. */
.crm-ov.is-fill{display:flex;flex-direction:column;min-height:0}
.crm-ov.is-fill>.crm-ov-grid{flex:1 1 0;min-height:0;align-content:start}
.crm-ov.is-fill>.crm-ov-foot{padding-top:6px}
.crm-ov.is-fill .crm-ov-tile{min-height:0;overflow:hidden}
.crm-ov.is-fill .crm-ov-tile[data-ov-span="half"] .crm-ov-tile-body{flex:1 1 0;height:auto;min-height:0}
.crm-ov.is-fill .crm-ov-tile[data-ov-kind="pipeline"] .crm-ov-tile-body{display:flex;flex-direction:column}
.crm-ov.is-fill .crm-ov-scroll{max-height:none;flex:1 1 0;min-height:0}
.crm-ov.is-fill .crm-ov-scroll:not(.is-down){scrollbar-gutter:stable}
/* Minimized: the header bar only, with the widget's key number and a restore chevron. */
.crm-ov-tile.is-min{align-self:start}
.crm-ov-tile.is-min>.crm-ov-tile-body,.crm-ov-tile.is-min [data-ov-head]{display:none}
.crm-ov-tile.is-min .crm-ov-tile-head{padding-bottom:8px}
.crm-ov-tile-key{display:none;flex:none;font-size:12px;font-weight:700;color:var(--crm-muted,#667085);font-variant-numeric:tabular-nums;white-space:nowrap}
.crm-ov-tile.is-min .crm-ov-tile-key{display:inline}
.crm-ov-restore{display:none}
.crm-ov-tile.is-min .crm-ov-restore{display:inline-flex}
.crm-ov-tile.is-min h3{flex:0 1 auto}
.crm-ov-tile.is-min .crm-ov-tile-key{margin-right:auto}
.crm-ov-tile.is-collapsing>.crm-ov-tile-body{opacity:0;transform:translateY(-4px);transition:opacity .14s ease-out,transform .14s ease-out}
.crm-ov-tile.is-expanding>.crm-ov-tile-body{animation:crm-ov-fade-in .2s ease-out both}
@media (prefers-reduced-motion:reduce){.crm-ov-tile.is-collapsing>.crm-ov-tile-body,.crm-ov-tile.is-expanding>.crm-ov-tile-body{animation:none;transition:none}}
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

/* Pipeline: the switcher, the board style and the flowchart style. Laid out from the widget's own width:
   over 900 px the levels sit side by side with room; 560-900 px the gutters tighten and exits show icon and pipeline
   name; an opened level that does not fit wraps below its parent (a horizontal seam); at 560 px or less, or whenever a
   pipeline does not fit across, its stages run down the widget and its exits fold into one menu (drawArrows decides,
   "is-vertical"). Tiles never draw anything over their count: title, count and footer are in normal flow, and a tile
   too small for its footer drops it ("is-short", measured). Sideways scrolling is the last resort. */
.crm-ov-pipeline{position:relative;display:flex;flex-direction:column;container-type:inline-size;container-name:crm-ov-pipe}
.crm-ov-switch{display:flex;align-items:center;gap:4px;margin:-2px 0 8px;min-width:0}
.crm-ov-switch-name{min-width:0;font-weight:800;font-size:13px;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-switch-n{color:var(--crm-faint,#98a2b3);font-size:12px;font-variant-numeric:tabular-nums;margin-right:2px}
/* Two open levels fit; a third scrolls inside the widget, never the page. */
.crm-ov-scroll{flex:1;max-height:460px;overflow:auto;overscroll-behavior:contain;touch-action:pan-x pan-y;scrollbar-width:thin}
/* Down the widget it grows with its rows (the page scrolls, never a box inside it). */
.crm-ov:not(.is-fill) .crm-ov-scroll.is-down{max-height:none;overflow-y:hidden}
.crm-ov-surface{--ov-gap:22px;--ov-col:96px;--ov-row:180px;position:relative;display:flex;flex-wrap:wrap;align-items:flex-start;column-gap:calc(var(--ov-gap) + 8px);row-gap:42px;padding:4px 2px 6px}
.crm-ov-surface.is-open{padding-top:24px;--ov-gap:12px;--ov-col:72px}
.crm-ov-surface.is-stacked{--ov-row:150px}
.crm-ov-surface.is-stacked .crm-ov-exits{gap:4px}
.crm-ov-surface.is-stacked .crm-ov-exit,.crm-ov-surface.is-stacked .crm-ov-expand{min-height:26px}
@container crm-ov-pipe (max-width:900px){
  .crm-ov-surface{--ov-gap:12px;--ov-col:80px}
  .crm-ov-surface.is-open{--ov-col:72px}
}
/* A level starts at its narrowest (so two share a row whenever both fit) and grows into the room left. */
.crm-ov-seg{position:relative;display:flex;align-items:stretch;gap:var(--ov-gap);flex:1 1 auto;width:min-content;min-width:min-content}
.crm-ov-board .crm-ov-seg{height:var(--ov-fill,var(--ov-row))}
.crm-ov-board .crm-ov-seg.has-lost{padding-bottom:34px}
.crm-ov-flow .crm-ov-seg{align-items:center;gap:calc(var(--ov-gap) * 2);padding:6px 2px}
.crm-ov-flow .crm-ov-seg{min-height:var(--ov-fill,0px)}
.crm-ov-flow .crm-ov-seg.has-lost{min-height:max(164px,var(--ov-fill,0px));padding-bottom:34px}
.crm-ov-col{display:flex;flex-direction:column;gap:10px;flex:1 1 0}
.crm-ov-stage.fm-stage-col{flex:1 1 0;min-height:0;min-width:var(--ov-col);display:flex;flex-direction:column;align-items:flex-start;gap:3px;width:100%;padding:10px 10px 8px;text-align:left;font:inherit;cursor:pointer;overflow:hidden}
.crm-ov-stage:hover,.crm-ov-stage:focus-visible,.crm-ov-stage[aria-expanded="true"]{border-color:var(--stage-color,#667085);outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 16%,transparent),0 10px 24px rgba(15,23,42,.08)}
/* A stage's name: whole words on up to two lines (a column is never narrower than its longest word). */
.crm-ov-stage-title{max-width:100%;font-size:12px;font-weight:900;line-height:1.2;color:var(--fm-text,#1f2937);overflow:hidden;overflow-wrap:normal;hyphens:manual;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.crm-ov-stage-count{font-size:26px;line-height:1.05;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums;white-space:nowrap}
.crm-ov-stage-count .is-abbr,.crm-ov-node b .is-abbr{display:none}
.crm-ov-col.is-crowded .crm-ov-stage-count{font-size:18px}
.crm-ov-stage-foot{display:flex;flex-wrap:wrap;align-items:center;gap:3px 8px;margin-top:auto;padding-top:2px;color:var(--crm-muted,#536071);font-size:11px;font-weight:700;font-variant-numeric:tabular-nums}
.crm-ov-stage-foot>span{display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.crm-ov-stage-foot i{font-size:9px;color:var(--crm-faint,#98a2b3)}
.crm-ov-bolt{height:18px;padding:0 6px;border-radius:99px;background:color-mix(in srgb,var(--stage-color,#667085) 10%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--stage-color,#667085) 75%,#101828)}
.crm-ov-stage-foot .crm-ov-bolt i{color:inherit}
/* Measured (drawArrows): a narrow tile abbreviates its count; a low one drops its footer; a tiny one is one line. */
.crm-ov-stage.is-narrow .crm-ov-stage-count{font-size:20px}
:is(.crm-ov-stage,.crm-ov-node).is-narrow .is-full{display:none}
:is(.crm-ov-stage,.crm-ov-node).is-narrow .is-abbr{display:inline}
.crm-ov-stage:is(.is-low,.is-tiny) .crm-ov-stage-foot{display:none}
.crm-ov-stage.is-low .crm-ov-stage-count{font-size:20px}
.crm-ov-stage.is-tiny{flex-direction:row;align-items:center;justify-content:space-between;gap:6px;padding:4px 8px}
.crm-ov-stage.is-tiny .crm-ov-stage-title{-webkit-line-clamp:1}
.crm-ov-stage.is-tiny .crm-ov-stage-count{font-size:15px}
.crm-ov-entry{flex:0 0 auto;align-self:center;display:flex;flex-direction:column;align-items:center;gap:2px;padding:8px 10px;border:1px dashed var(--crm-line-strong,#d0d5dd);border-radius:12px;color:var(--crm-muted,#667085);font-size:11px;font-weight:700;cursor:pointer;background:var(--fm-surface,#fff)}
.crm-ov-entry b{font-size:18px;color:var(--fm-text,#101828)}
.crm-ov-chip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 6px;border-radius:99px;background:color-mix(in srgb,var(--stage-color,#667085) 10%,#fff);color:color-mix(in srgb,var(--stage-color,#667085) 75%,#101828);font-size:10.5px;font-weight:800}
.crm-ov-chip i{font-size:9px}
.crm-ov-col.is-linked .crm-ov-stage,.crm-ov-fcol.is-linked .crm-ov-node{background:color-mix(in srgb,var(--stage-color,#667085) 4%,var(--fm-surface,#fff))}

/* Exits: a column of pills, or (down the widget) one pill that opens a menu of them. */
.crm-ov-exits{flex:0 1 auto;display:flex;flex-direction:column;justify-content:center;gap:8px;min-width:96px;max-width:220px}
.crm-ov-surface.is-open .crm-ov-exits{flex:0 0 auto;min-width:0;max-width:150px}
@container crm-ov-pipe (max-width:900px){.crm-ov-exits{flex:0 0 auto;min-width:0;max-width:150px}}
.crm-ov-exit{display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:4px 12px 4px 10px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:0 99px 99px 0;border-left:3px solid #667085;background:var(--fm-surface,#fff);font:inherit;font-size:12px;font-weight:800;line-height:1.2;color:var(--crm-soft,#344054);cursor:pointer;white-space:nowrap;text-align:left}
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
.crm-ov-surface.is-open .crm-ov-exit-full:not(.is-only){display:none}
.crm-ov-surface.is-open .crm-ov-exit-short{display:inline}
.crm-ov-surface.is-open .crm-ov-exit-full.is-only{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
@container crm-ov-pipe (max-width:900px){
  .crm-ov-exit-full:not(.is-only){display:none}
  .crm-ov-exit-short{display:inline}
  .crm-ov-exit-full.is-only{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  .crm-ov-exit{font-size:11.5px;padding:4px 8px 4px 7px}
  .crm-ov-expand{width:24px}
}
/* An open hand-off's pill: selected, its » turned into the close button. It stays in the list with the others. */
.crm-ov-exit-wrap.is-selected>:is(.crm-ov-exit,.crm-ov-node.is-exit,.crm-ov-expand),.crm-ov-xpill.is-selected{border-color:var(--crm-accent-ink,#d93025);background:color-mix(in srgb,var(--crm-accent-ink,#d93025) 7%,var(--fm-surface,#fff));color:var(--crm-accent-ink,#d93025)}
.crm-ov-exit-wrap.is-selected>.crm-ov-expand:hover,.crm-ov-exit-wrap.is-selected>.crm-ov-expand:focus-visible{background:color-mix(in srgb,var(--crm-accent-ink,#d93025) 16%,var(--fm-surface,#fff))}
.crm-ov-exit,.crm-ov-expand,.crm-ov-node.is-exit,.crm-ov-xpill{transition:transform .16s ease-out,background-color .16s ease-out,border-color .16s ease-out}
.crm-ov-xpill{display:none;align-items:center;gap:7px;min-height:32px;max-width:100%;padding:4px 12px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:99px;background:var(--fm-surface,#fff);font:inherit;font-size:12px;font-weight:800;color:var(--crm-soft,#344054);cursor:pointer}
.crm-ov-xpill>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-xpill .fa-chevron-down{font-size:10px;color:var(--crm-muted,#667085)}
.crm-ov-xpill:hover,.crm-ov-xpill:focus-visible,.crm-ov-xpill[aria-expanded="true"]{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-xmenu{position:absolute;z-index:40;min-width:200px;max-width:min(300px,calc(100% - 16px));padding:4px;background:var(--fm-surface,#fff);border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:12px;box-shadow:0 16px 40px rgba(16,24,40,.18);animation:crm-ov-fade-in .15s ease-out both}
.crm-ov-xmenu button{display:flex;align-items:center;gap:9px;width:100%;padding:8px 10px;border:0;border-radius:8px;background:none;font:inherit;font-size:12.5px;font-weight:700;color:var(--crm-soft,#344054);text-align:left;cursor:pointer}
.crm-ov-xmenu button>span{flex:1;min-width:0}
.crm-ov-xmenu button:hover,.crm-ov-xmenu button:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-xmenu button[aria-checked="true"]{color:var(--crm-accent-ink,#d93025)}
.crm-ov-xmenu .is-won{color:#067647}
.crm-ov-xmenu .is-lost{color:#b42318}

/* The seam before an opened level: a thin divider with "<name> pipeline" on it, beside its parent or (wrapped, or down
   the widget) across the top of its own row. Absolutely placed, so it never changes what fits. */
.crm-ov-seam{position:absolute;top:0;bottom:0;left:calc((var(--ov-gap) + 8px) / -2);width:1px;background:color-mix(in srgb,var(--crm-accent-ink,#d93025) 45%,transparent)}
.crm-ov-seam-label{position:absolute;bottom:100%;left:0;display:inline-flex;align-items:center;gap:5px;margin-bottom:5px;white-space:nowrap;font-size:10.5px;font-weight:800;letter-spacing:.02em;color:var(--crm-accent-ink,#d93025);line-height:1.2}
.crm-ov-seam-label i{font-size:9.5px}
.crm-ov-seg.is-wrapped>.crm-ov-seam,.is-vertical .crm-ov-seam{top:-16px;bottom:auto;left:0;right:0;width:auto;height:1px}
.is-vertical .crm-ov-seam-label{left:auto;right:0}

/* Down the widget: each level a list, stage rows with name, footer and count; exits one pill at the end. */
.crm-ov-surface.is-vertical{flex-direction:column;flex-wrap:nowrap;align-items:stretch;row-gap:42px;padding-left:16px;padding-right:10px}
.is-vertical .crm-ov-seg{flex-direction:column;align-items:stretch;height:auto;width:auto;min-width:0;gap:6px;padding:0}
.crm-ov-flow.is-vertical .crm-ov-seg{gap:16px}
.is-vertical .crm-ov-seg.has-lost{padding:0 72px 0 0;min-height:0}
.is-vertical :is(.crm-ov-col,.crm-ov-fcol){flex-direction:row;flex:none;gap:6px;width:100%;min-width:0}
.is-vertical .crm-ov-stage.fm-stage-col{flex:1 1 0;min-width:0;min-height:42px;flex-direction:row;align-items:center;gap:8px;padding:7px 10px}
.is-vertical .crm-ov-stage-title{flex:1 1 auto;min-width:0}
.is-vertical .crm-ov-stage-foot{flex:none;flex-wrap:nowrap;margin:0;padding:0}
.is-vertical .crm-ov-stage-count{flex:none;font-size:18px}
.is-vertical .crm-ov-stage.is-narrow .crm-ov-stage-foot>:not(.crm-ov-bolt){display:none}
.is-vertical .crm-ov-entry{align-self:stretch;flex-direction:row;gap:8px;padding:6px 10px}
.is-vertical .crm-ov-entry b{font-size:15px}
.is-vertical :is(.crm-ov-exits,.crm-ov-fcol.is-exits){flex-direction:row;flex-wrap:wrap;justify-content:flex-start;align-items:center;width:100%;min-width:0;max-width:none}
.is-vertical [data-ov-exits]>:not(.crm-ov-xpill){display:none}
.is-vertical .crm-ov-xpill{display:inline-flex}
.is-vertical .crm-ov-fcol>.crm-ov-node{flex:1 1 0;width:auto;min-width:0;min-height:40px;flex-direction:row;align-items:center;gap:8px}
.is-vertical .crm-ov-node .crm-ov-node-title{flex:1 1 auto}
.is-vertical .crm-ov-node .crm-ov-node-row{width:auto}

.crm-ov-edge{fill:none;stroke-width:1.6}
.crm-ov-edge.is-order{stroke:var(--crm-line-strong,#c4cbd6)}
.crm-ov-edge.is-automatic{stroke:var(--crm-accent-ink,#d93025);stroke-dasharray:5 4;pointer-events:stroke;cursor:pointer}
.crm-ov-edge.is-automatic:hover{stroke-width:3}
.crm-ov-head.is-order{fill:var(--crm-line-strong,#c4cbd6)}
.crm-ov-head.is-automatic{fill:var(--crm-accent-ink,#d93025)}
/* A stage fanning out to its exits: one solid curve and colour for all of them. Only an open hand-off's continuation is
   dashed (automatic). */
.crm-ov-edge.is-fanout{stroke:var(--crm-faint,#98a2b3);pointer-events:stroke;cursor:pointer}
.crm-ov-edge.is-fanout:hover,.crm-ov-edge.is-hot.is-fanout{stroke:var(--crm-muted,#667085);stroke-width:2.2}
.crm-ov-head.is-fanout{fill:var(--crm-faint,#98a2b3)}

/* Flowchart nodes: title, then the count with its automations badge beside it (never over it). */
/* A column is never narrower than its node, nor a node than its longest word. */
.crm-ov-fcol{display:flex;flex-direction:column;gap:14px;justify-content:center;flex:0 1 160px}
.crm-ov-fcol>.crm-ov-node{width:100%;min-width:84px}
@container crm-ov-pipe (max-width:900px){
  .crm-ov-fcol{gap:10px}
  .crm-ov-fcol>.crm-ov-node{min-width:72px}
  .crm-ov-node{padding:6px 8px 6px 9px;min-height:50px}
  .crm-ov-node b{font-size:15px}
  .crm-ov-node-title{font-size:11px}
  .crm-ov-node.is-exit{padding:4px 10px;white-space:normal;line-height:1.2}
  .crm-ov-fcol.is-exits{flex:0 0 auto;min-width:0;max-width:150px}
}
.crm-ov-surface.is-open .crm-ov-fcol.is-exits{flex:0 0 auto;max-width:160px}
.crm-ov-node{position:relative;z-index:1;display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:148px;min-width:72px;min-height:58px;padding:8px 10px 8px 12px;border:1px solid var(--crm-line-strong,#d0d5dd);border-left:4px solid var(--stage-color,#667085);border-radius:10px;background:var(--fm-surface,#fff);font:inherit;text-align:left;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.05)}
.crm-ov-node b{font-size:17px;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums;white-space:nowrap}
.crm-ov-node-title{max-width:100%;font-size:12px;font-weight:800;line-height:1.2;color:var(--crm-soft,#344054);overflow:hidden;overflow-wrap:normal;hyphens:manual;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.crm-ov-node-row{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;width:100%}
.crm-ov-node-auto{display:inline-flex;align-items:center;gap:3px;margin-left:auto;font-size:10.5px;font-weight:800;color:var(--crm-accent-ink,#d93025);white-space:nowrap}
.crm-ov-node.is-entry{border-left-color:var(--crm-faint,#98a2b3);border-style:dashed;border-left-style:solid;cursor:pointer}
.crm-ov-fcol>.crm-ov-node.is-exit{width:auto;max-width:100%}
.crm-ov-node.is-exit{width:auto;min-height:36px;flex-direction:row;align-items:center;gap:6px;border-radius:99px;border-left-width:1px;padding:0 14px}
/* An exit's name wraps to two lines rather than being cut. */
.crm-ov-node.is-exit{padding-top:4px;padding-bottom:4px;line-height:1.2}
.crm-ov-node.is-exit :is(.crm-ov-exit-full,.crm-ov-exit-short){white-space:normal}
.crm-ov-node.is-won{color:#067647;border-color:#75e0a7}
.crm-ov-node.is-lost{color:#b42318;border-color:#fda29b}
.crm-ov-node.is-exit .crm-ov-node-title{color:inherit}
.crm-ov-node:hover,.crm-ov-node:focus-visible,.crm-ov-node[aria-expanded="true"]{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 16%,transparent)}

/* Lost: a thin red-tinted lane along the bottom of a level, open from every stage (an exit, not a step). Its height
   comes out of the stage columns, never added to the widget. Each stage's "lost from here" count sits under its column;
   down the widget the lane runs beside the stage rows instead. */
.crm-ov-flow .crm-ov-lost-label{right:auto;left:-1px;justify-content:flex-start;border-radius:7px 0 0 7px}
.crm-ov-lost{position:absolute;bottom:4px;left:0;width:0;height:22px;border:1px solid color-mix(in srgb,#d92d20 22%,transparent);border-radius:7px;background:color-mix(in srgb,#d92d20 6%,var(--fm-surface,#fff));z-index:1}
.crm-ov-flow .crm-ov-lost{bottom:6px}
.crm-ov-lost-label{position:absolute;top:-1px;right:-1px;bottom:-1px;display:inline-flex;align-items:center;justify-content:flex-end;gap:5px;max-width:100%;padding:0 9px;border:0;border-radius:0 7px 7px 0;background:none;font:inherit;font-size:11px;font-weight:800;color:#b42318;cursor:pointer;white-space:nowrap;overflow:hidden}
.crm-ov-lost-label i{font-size:10px}
.crm-ov-lost-label b{font-variant-numeric:tabular-nums}
.crm-ov-lost-label .is-short{display:none}
.crm-ov-surface.is-open .crm-ov-lost-label .is-full{display:none}
.crm-ov-surface.is-open .crm-ov-lost-label .is-short{display:inline}
.crm-ov-lost-col{position:absolute;top:0;bottom:0;left:0;display:flex;align-items:center;gap:4px;transform:translateX(-50%)}
.crm-ov-lost-n{display:inline-flex;align-items:center;gap:3px;height:16px;padding:0 6px;border:0;border-radius:99px;background:color-mix(in srgb,#d92d20 13%,var(--fm-surface,#fff));font:inherit;font-size:10.5px;font-weight:800;color:#b42318;font-variant-numeric:tabular-nums;cursor:pointer;transition:transform .16s ease-out,background-color .16s ease-out}
.crm-ov-lost-n i{font-size:8.5px;opacity:.85}
.crm-ov-lost-dot{width:6px;height:6px;border-radius:2px;background:var(--stage-color,#667085)}
.crm-ov-lost-label:hover,.crm-ov-lost-label:focus-visible,.crm-ov-lost-label[aria-expanded="true"]{background:color-mix(in srgb,#d92d20 12%,var(--fm-surface,#fff));outline:none}
.crm-ov-lost-n:hover,.crm-ov-lost-n:focus-visible,.crm-ov-lost-n[aria-expanded="true"]{background:color-mix(in srgb,#d92d20 24%,var(--fm-surface,#fff));outline:none;transform:translateY(-1px)}
/* Room for the lane's label under the exits. */
.crm-ov-board:not(.is-open) .crm-ov-seg.has-lost>.crm-ov-exits{min-width:140px}
.crm-ov-edge.is-drop{stroke:#d92d20;stroke-width:1.2;stroke-dasharray:2 3;opacity:.3}
@container crm-ov-pipe (max-width:900px){
  .crm-ov-lost-label .is-full{display:none}
  .crm-ov-lost-label .is-short{display:inline}
  .crm-ov-board:not(.is-open) .crm-ov-seg.has-lost>.crm-ov-exits{min-width:72px}
}
.is-vertical .crm-ov-lost{left:auto;right:0;bottom:auto;width:64px;height:0}
.is-vertical .crm-ov-lost-col{left:50%;top:0;bottom:auto;transform:translate(-50%,-50%)}
.is-vertical .crm-ov-lost-label{top:auto;bottom:-1px;left:-1px;right:-1px;height:24px;justify-content:center;padding:0 4px;border-radius:0 0 7px 7px}
.is-vertical .crm-ov-lost-label .is-full{display:none}
.is-vertical .crm-ov-lost-label .is-short{display:inline}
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
@keyframes crm-ov-fade-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@keyframes crm-ov-grow{from{transform:scaleX(0)}to{transform:none}}
@keyframes crm-ov-arrows-in{from{opacity:0}to{opacity:1}}
/* A level just opened rises into place (beside or below its parent alike) and its line grows; one closing fades. */
.crm-ov-seg.is-new{animation:crm-ov-fade-in .22s ease-out both}
.is-entering .crm-ov-edge.is-handoff{transform-box:fill-box;transform-origin:left center;animation:crm-ov-grow .22s ease-out both}
.crm-ov-seg.is-leaving{opacity:0;transform:translateY(4px);transition:opacity .14s ease-out,transform .14s ease-out}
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
.crm-ov-summary{container-type:inline-size;container-name:crm-ov-sum}
.crm-ov-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;align-content:start}
.crm-ov-stat{display:flex;align-items:center;gap:10px;padding:7px 10px;border:1px solid var(--crm-line,#eaecf0);border-radius:12px;min-width:0}
.crm-ov-stat-icon{width:32px;height:32px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:9px;background:var(--fm-surface-muted,#f2f4f7);color:var(--crm-muted,#667085)}
.crm-ov-stat.is-won .crm-ov-stat-icon{background:#ecfdf3;color:#067647}
.crm-ov-stat.is-lost .crm-ov-stat-icon{background:#fef3f2;color:#b42318}
.crm-ov-stat-text{display:flex;flex-direction:column;min-width:0}
.crm-ov-stat-text b{font-size:18px;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.crm-ov-stat-text small{color:var(--crm-muted,#667085);font-size:11.5px;font-weight:700;line-height:1.25}
/* Compact (chosen by the widget when the tiles do not fit its height): number over label, no icon box. */
.crm-ov-stats.is-compact{grid-template-columns:repeat(var(--cols,6),minmax(0,1fr));gap:6px}
.crm-ov-stats.is-compact .crm-ov-stat{padding:5px 8px;gap:0}
.crm-ov-stats.is-compact .crm-ov-stat-icon{display:none}
.crm-ov-stats.is-compact .crm-ov-stat-text b{font-size:16px;line-height:1.2}
.crm-ov-stats.is-compact .crm-ov-stat-text small{font-size:11px;line-height:1.2;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:2.4em;hyphens:auto;overflow-wrap:anywhere}
.crm-ov-stat-text .is-short,.crm-ov-stats.is-compact .crm-ov-stat-text .is-full{display:none}
.crm-ov-stats.is-compact .crm-ov-stat-text .is-short{display:inline}
/* A narrow summary: smaller tiles, no icon, so a label stays on its line. */
@container crm-ov-sum (max-width:420px){
  .crm-ov-stats{grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:6px}
  .crm-ov-stat{padding:6px 9px;gap:0}
  .crm-ov-stat-icon{display:none}
  .crm-ov-stat-text b{font-size:16px}
  .crm-ov-stat-text small{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
}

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
    // `chain`: the hand-offs drawn open after the shown pipeline, one exit key per level (level k's exit opens level
    // k + 1). One choice per level; a view-time toggle, never saved. `down`: the stages run down the widget (narrow, or
    // a level wider than the widget), decided from the widget's own width in drawArrows; `downAt` is the width at which
    // a level last did not fit across: it stays down at that width or less, and tries across again once wider (or
    // after the levels change).
    let ctx = initial, index = 0, raf = 0, chain = [], reveal = -1, down = false, downAt = 0;
    const NARROW = 560;
    const ctxRef = () => ctx;
    host.classList.add('crm-ov-pipeline');
    const card = cardController(host, ctxRef);
    const pipelines = () => pipelinesOf(ctx);
    const current = () => { const list = pipelines(); if (index >= list.length) index = 0; return list[index] || null; };
    const stageById = (p, id) => arr(p?.stages).find((s) => s.id === id) || null;
    /** Level k's prefix on ids drawn in the widget ("" for the shown pipeline, "~k~" after it). */
    const PRE = (k) => k ? `~${k}~` : '';
    const parse = (v) => { const m = /^~(\d+)~([\s\S]*)$/.exec(String(v ?? '')); return m ? { level: Number(m[1]), rest: m[2] } : { level: 0, rest: String(v ?? '') }; };
    /**
     * The pipeline an exit hands off to, when the map has it (`linked`, or another of the view's pipelines) and it is
     * not already in the chain (`seen`: template ids), so a cycle ends in a plain pill.
     */
    function targetOf(p, x, seen){
      if (x.kind !== 'pipeline') return null;
      const id = x.key.slice('pipeline:'.length);
      if (!id || seen?.has(id)) return null;
      return [...arr(ctx.map?.linked), ...arr(ctx.map?.pipelines)].find((q) => q !== p && text(q.template_id) === id && arr(q.stages).length) || null;
    }
    /** The levels drawn: the shown pipeline, then each opened hand-off ({ p, x: the exit that opened it, prefix }). */
    function levels(){
      const p = current(); if (!p) return [];
      const out = [{ p, x: null, prefix: '' }];
      const seen = new Set([text(p.template_id)].filter(Boolean));
      for (let k = 0; k < chain.length; k++) {
        const from = out[k].p, x = exitsOf(from).find((e) => e.key === chain[k]);
        const q = x && targetOf(from, x, seen);
        if (!q) break;
        seen.add(text(q.template_id));
        out.push({ p: q, x, prefix: PRE(k + 1) });
      }
      return out;
    }
    /** The template ids of levels 0..k: an exit at level k to one of these has no expand. */
    const seenUpTo = (lv, k) => new Set(lv.slice(0, k + 1).map((l) => text(l.p.template_id)).filter(Boolean));
    /** Which pipeline a stage belongs to. */
    const ownerOf = (id) => levels().find((l) => stageById(l.p, id))?.p || null;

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
    const exitModel = (q, x) => ({ ...edgeModel(q, { ...x.edges[0], refs: x.edges.flatMap((e) => arr(e.refs)) }, true), title: x.label, kindLabel: ctx.L('ov_exit', 'Leaves the pipeline') });

    /** A count, with its abbreviation ("1.2k") for a tile too narrow for it. */
    const abbr = (n) => n < 1000 ? n.toLocaleString() : n < 1e4 ? `${(Math.floor(n / 100) / 10).toString()}k` : n < 1e6 ? `${Math.floor(n / 1000)}k` : `${(Math.floor(n / 1e5) / 10).toString()}M`;
    const countHtml = (value, blankZero) => { const n = Number(value) || 0; if (blankZero && !n) return ''; return `<span class="is-full">${escHtml(n.toLocaleString())}</span><span class="is-abbr" aria-hidden="true">${escHtml(abbr(n))}</span>`; };
    const bolt = (n, cls = 'crm-ov-bolt') => Number(n) ? `<span class="${cls}" title="${escHtml(ctx.L('ov_automation_count', '{n} automations', { n: Number(n) }))}"><i class="fas fa-bolt" aria-hidden="true"></i>${Number(n)}</span>` : '';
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
      for (const x of arr(p?.exits)) {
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
     * An exit pill. Every exit is drawn the same way, open or not. One that hands off to a pipeline the map has (and
     * that is not already in the chain) carries that pipeline's name as its short label (shown when space is tight; the
     * full label stays in the aria-label and the hover card) and a » that opens it after this level. The open one is
     * selected, and its » closes it.
     */
    function exitHtml(p, x, flow, k, selected, seen){
      const L = ctx.L, esc = escHtml, prefix = PRE(k);
      const target = targetOf(p, x, seen);
      const title = target ? `<span class="crm-ov-exit-full">${esc(x.label)}</span><span class="crm-ov-exit-short">${esc(target.label)}</span>` : `<span class="crm-ov-exit-full is-only">${esc(x.label)}</span>`;
      const inner = flow
        ? `<button type="button" class="crm-ov-node is-exit is-${esc(x.kind)}" data-ov-exit="${esc(prefix + x.key)}" aria-haspopup="dialog" aria-label="${esc(x.label)}"><i class="fas ${exitIcon(x.kind)}" aria-hidden="true"></i><span class="crm-ov-node-title">${title}</span></button>`
        : `<button type="button" class="crm-ov-exit is-${esc(x.kind)}" data-ov-exit="${esc(prefix + x.key)}" aria-haspopup="dialog" aria-label="${esc(x.label)}"><i class="fas ${exitIcon(x.kind)}" aria-hidden="true"></i>${title}</button>`;
      if (!target) return inner;
      const label = selected ? L('ov_collapse_pipeline', 'Close {name}', { name: target.label }) : L('ov_expand_pipeline', 'Show {name} after this', { name: target.label });
      return `<span class="crm-ov-exit-wrap${flow ? ' is-flow' : ''}${selected ? ' is-selected' : ''}">${inner}<button type="button" class="crm-ov-expand" data-ov-expand="${esc(`${k}|${x.key}`)}" aria-expanded="${selected}" aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"><i class="fas ${selected ? 'fa-xmark' : 'fa-angles-right'}" aria-hidden="true"></i></button></span>`;
    }
    /** A level's exits: its pills, and the one pill that stands for them all when the stages run down the widget. */
    function exitsHtml(lv, k, flow){
      const { p } = lv[k], exits = exitsOf(p);
      // A pipeline with a Lost lane always has an exits column: the lane's label sits under it.
      if (!exits.length && !lostOf(p)) return '';
      const L = ctx.L, esc = escHtml, seen = seenUpTo(lv, k), sel = lv[k + 1] ? chain[k] : '';
      const pills = exits.map((x) => exitHtml(p, x, flow, k, x.key === sel, seen)).join('');
      const label = exits.every((x) => x.kind === 'pipeline') ? L('ov_handoffs_n', '{n} hand-offs', { n: exits.length }) : L('ov_exits_n', '{n} exits', { n: exits.length });
      const menu = exits.length ? `<button type="button" class="crm-ov-xpill${sel ? ' is-selected' : ''}" data-ov-xmenu="${k}" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(label)}"><i class="fas fa-diagram-next" aria-hidden="true"></i><span>${esc(label)}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button>` : '';
      return `<div class="${flow ? 'crm-ov-fcol is-exits' : 'crm-ov-exits'}${k ? ' is-linked' : ''}" data-ov-exits="${PRE(k)}">${pills}${menu}</div>`;
    }
    /** The seam before an opened level: a thin divider with "<name> pipeline" on it. */
    function seamHtml(q){
      const L = ctx.L, esc = escHtml;
      return `<div class="crm-ov-seam" data-ov-seam><span class="crm-ov-seam-label"><i class="fas fa-diagram-next" aria-hidden="true"></i>${esc(L('ov_seam_pipeline', '{name} pipeline', { name: q.label }))}</span></div>`;
    }
    /**
     * The Lost lane of a level: its label (the total) and, under each stage column (beside each row, down the widget),
     * that stage's "lost from here" count (nothing where it is 0). Placed by drawArrows.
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
        return shown.length ? `<span class="crm-ov-lost-col" data-ov-lost-col="${prefix}${i}">${shown.map((s) => `<button type="button" class="crm-ov-lost-n" data-ov-lost-stage="${esc(prefix + s.id)}" style="--stage-color:${esc(safeColor(s.color))}" aria-haspopup="dialog" aria-label="${esc(L('ov_lost_from_n', '{n} lost from {stage}', { n: n(s), stage: s.title }))}">${shown.length > 1 ? '<span class="crm-ov-lost-dot" aria-hidden="true"></span>' : ''}<i class="fas fa-xmark" aria-hidden="true"></i>${esc(n(s).toLocaleString())}</button>`).join('')}</span>` : '';
      }).join('');
      return `<div class="crm-ov-lost${prefix ? ' is-linked' : ''}" data-ov-lane="${prefix}">${groups}<button type="button" class="crm-ov-lost-label" data-ov-lost="${prefix}" aria-haspopup="dialog" aria-label="${esc(`${full}: ${Number(lost.total || 0).toLocaleString()}`)}"><i class="fas fa-circle-xmark" aria-hidden="true"></i><span class="is-full">${esc(full)}</span><span class="is-short">${esc(L('ov_lost_short', 'Lost'))}</span><b>${esc(Number(lost.total || 0).toLocaleString())}</b></button></div>`;
    }
    /** A board tile: title, count, then a footer (value, days, one ⚡ badge) that wraps. Nothing is drawn over another. */
    function boardStages(p, k){
      const L = ctx.L, esc = escHtml, prefix = PRE(k);
      return columnsOf(p).map((stages, i) => `<div class="crm-ov-col${stages.length > 2 ? ' is-crowded' : ''}${k ? ' is-linked' : ''}" data-ov-col="${prefix}${i}">${stages.map((s) => `
        <button type="button" class="crm-ov-stage fm-stage-col" data-ov-stage="${esc(s.id)}" style="--stage-color:${esc(safeColor(s.color))}" aria-haspopup="dialog">
          <span class="crm-ov-stage-title">${esc(s.title)}</span>
          <span class="crm-ov-stage-count">${countHtml(s.count, k > 0)}</span>
          <span class="crm-ov-stage-foot">${s.value_cents ? `<span>${esc(shortMoney(s.value_cents))}</span>` : ''}${s.avg_days_in_stage != null ? `<span><i class="fas fa-hourglass-half" aria-hidden="true"></i>${esc(L('ov_days_short', '{n}d', { n: s.avg_days_in_stage }))}</span>` : ''}${bolt(obj(s.automations).total)}</span>
        </button>`).join('')}</div>`).join('');
    }
    function flowStages(p, k){
      const esc = escHtml, prefix = PRE(k);
      return columnsOf(p).map((stages, i) => `<div class="crm-ov-fcol${k ? ' is-linked' : ''}" data-ov-col="${prefix}${i}">${stages.map((s) => `<button type="button" class="crm-ov-node" data-ov-stage="${esc(s.id)}" style="--stage-color:${esc(safeColor(s.color))}" aria-haspopup="dialog"><span class="crm-ov-node-title">${esc(s.title)}</span><span class="crm-ov-node-row"><b>${countHtml(s.count, k > 0)}</b>${bolt(obj(s.automations).total, 'crm-ov-node-auto')}</span></button>`).join('')}</div>`).join('');
    }
    function entryHtml(p, flow){
      if (!hasEntry(p)) return '';
      const L = ctx.L, esc = escHtml, label = text(p.entry.label) || L('ov_new_leads', 'New leads');
      return flow
        ? `<div class="crm-ov-fcol is-entry-col"><div class="crm-ov-node is-entry" data-ov-entry tabindex="0"><span class="crm-ov-node-title">${esc(label)}</span><span class="crm-ov-node-row"><b>${countHtml(p.entry.count)}</b>${bolt(p.entry.automations, 'crm-ov-node-auto')}</span></div></div>`
        : `<div class="crm-ov-entry" data-ov-entry tabindex="0"><i class="fas fa-inbox" aria-hidden="true"></i><b>${esc(Number(p.entry.count || 0).toLocaleString())}</b><span>${esc(label)}</span>${entryChip(p)}</div>`;
    }
    /** Every level is a segment: (seam,) (entry,) stages, exits and its Lost lane. Segments wrap below one another. */
    function surfaceHtml(flow, fresh){
      const lv = levels();
      const segs = lv.map((l, k) => `<div class="crm-ov-seg${lostOf(l.p) ? ' has-lost' : ''}${k === fresh ? ' is-new' : ''}" data-ov-level="${k}">${k ? seamHtml(l.p) : ''}${k ? '' : entryHtml(l.p, flow)}${flow ? flowStages(l.p, k) : boardStages(l.p, k)}${exitsHtml(lv, k, flow)}${laneHtml(l.p, l.prefix)}</div>`).join('');
      const kind = flow ? 'flow' : 'board';
      return `<div class="crm-ov-scroll crm-ov-${kind}-scroll"><div class="crm-ov-surface crm-ov-${kind}${lv.length > 1 ? ' is-open' : ''}${down ? ' is-vertical' : ''}${lv.some((l) => lostOf(l.p)) ? ' has-lost' : ''}">${segs}<svg class="crm-ov-arrows" aria-hidden="true"></svg></div></div>`;
    }

    const toggle = (el, cls, on) => { if (el && el.classList.contains(cls) !== on) el.classList.toggle(cls, on); };
    const lows = new WeakMap();
    /**
     * Fits the widget to its width (reads, then writes only what changed): across or down; which levels wrapped below
     * their parent; and each tile's size class (a narrow tile abbreviates its count, a low one drops its footer, a tiny
     * one is a single line). A change here is followed by the arrows' own read of the settled layout.
     */
    /** The height a level's exits column needs (its pills and gaps, and the level's padding). */
    function exitsNeed(s){
      return [...s.querySelectorAll(':scope .crm-ov-exits')].reduce((m, e) => { const shown = [...e.children].filter((k) => k.offsetHeight > 0), cs = getComputedStyle(s); return Math.max(m, shown.reduce((h, k) => h + k.offsetHeight, 0) + Math.max(0, shown.length - 1) * (parseFloat(getComputedStyle(e).rowGap) || 0) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)); }, 0);
    }
    let wanted = 0;
    function fit(surface){
      const segs = [...surface.children].filter((c) => c.classList.contains('crm-ov-seg'));
      const width = host.clientWidth;
      let nextDown = width <= NARROW;
      // Down because a level did not fit: stay down until the widget is wider than it was then.
      if (!nextDown && down && downAt && width <= downAt) nextDown = true;
      if (!nextDown && surface.classList.contains('is-vertical')) surface.classList.remove('is-vertical');
      if (!nextDown) {
        // A level wider than the widget even on a row of its own: the stages run down instead of scrolling sideways.
        // From its laid-out children (the lane and seam are placed, not laid out): an exits column at its natural width
        // can hold a level wider than its min-content.
        const room = surface.clientWidth - 4, widest = Math.max(0, ...segs.map((s) => Math.max(s.offsetWidth, ...[...s.children].filter((k) => !k.matches('.crm-ov-lost, .crm-ov-seam')).map((k) => k.offsetLeft + k.offsetWidth))));
        if (widest > room) { nextDown = true; downAt = width; }
      }
      down = nextDown;
      toggle(surface, 'is-vertical', down);
      toggle(surface.parentElement, 'is-down', down);
      let stacked = false;
      segs.forEach((s, i) => { const wrapped = !down && i > 0 && s.offsetTop > segs[i - 1].offsetTop + 2; toggle(s, 'is-wrapped', wrapped); stacked ||= wrapped; });
      toggle(surface, 'is-stacked', stacked);
      // Filling the overview's height: the rows share the scroller's height (never below a readable row).
      const scroller = surface.parentElement, filling = !down && !!host.closest('.crm-ov.is-fill');
      let fill = '';
      if (filling) {
        const tops = new Set(segs.map((s) => s.offsetTop)), rows = tops.size || 1;
        const pad = parseFloat(getComputedStyle(surface).paddingTop) + parseFloat(getComputedStyle(surface).paddingBottom);
        const each = (scroller.clientHeight - pad - (rows - 1) * 42) / rows;
        // Never shorter than the exits need (they would be cut): the scroller scrolls on a short screen instead.
        const exits = Math.max(0, ...segs.map(exitsNeed));
        fill = `${Math.round(Math.min(420, Math.max(rows > 1 ? 120 : 130, exits + 4, each)))}px`;
      }
      // What the levels can use at their natural row height (the overview caps the widget's growth at it). Measured so
      // that it never depends on the height the widget was given or on its own scrollbars, or the two would chase each
      // other: rows from the levels' natural heights (the flowchart measured without the height it was given), the
      // body's padding and other children, and a sideways scrollbar only when the levels are wider than the scroller
      // (its width does not change with height: the scroller keeps a stable gutter).
      let want = 0;
      if (!down) {
        const cs = getComputedStyle(surface), base = parseFloat(cs.getPropertyValue('--ov-row')) || 180, flowing = surface.classList.contains('crm-ov-flow');
        const given = flowing ? surface.style.getPropertyValue('--ov-fill') : '';
        if (given) surface.style.removeProperty('--ov-fill');
        const byRow = new Map();
        for (const s of segs) {
          const h = flowing ? Math.max(s.offsetHeight, s.classList.contains('has-lost') ? 164 : 0) : Math.max(base, exitsNeed(s) + 4);
          byRow.set(s.offsetTop, Math.max(byRow.get(s.offsetTop) || 0, h));
        }
        if (given) surface.style.setProperty('--ov-fill', given);
        const hs = getComputedStyle(host), others = [...host.children].filter((k) => k !== scroller && !/^(absolute|fixed)$/.test(getComputedStyle(k).position)).reduce((n, k) => n + k.offsetHeight, 0); // in-flow only: never the hover card
        const sideways = scroller.scrollWidth > scroller.clientWidth + 1 ? scroller.offsetHeight - scroller.clientHeight - (parseFloat(getComputedStyle(scroller).borderTopWidth) || 0) - (parseFloat(getComputedStyle(scroller).borderBottomWidth) || 0) : 0;
        want = Math.ceil([...byRow.values()].reduce((n, h) => n + h, 0) + (byRow.size - 1) * 42 + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(hs.paddingTop) + parseFloat(hs.paddingBottom) + others + sideways);
      }
      if (want !== wanted) { wanted = want; ctx.relayout?.(); }
      if (surface.style.getPropertyValue('--ov-fill') !== fill) { if (fill) surface.style.setProperty('--ov-fill', fill); else surface.style.removeProperty('--ov-fill'); }
      for (const el of surface.querySelectorAll('.crm-ov-stage, .crm-ov-node:not(.is-exit)')) {
        const node = el.classList.contains('crm-ov-node');
        const chars = (el.querySelector('.is-full')?.textContent || '').length;
        const w = el.clientWidth, h = el.clientHeight;
        toggle(el, 'is-narrow', down ? !node && w < 230 : chars > 3 && w < chars * (node ? 11 : 16) + 24);
        if (node) continue;
        const tiny = !down && h < 50;
        toggle(el, 'is-tiny', tiny);
        const foot = el.querySelector('.crm-ov-stage-foot');
        let low = false;
        if (!down && !tiny && foot?.childElementCount) {
          if (el.classList.contains('is-low')) low = h < (lows.get(el) || 0);
          else { const r = el.getBoundingClientRect(), fb = foot.getBoundingClientRect(); low = fb.bottom > r.bottom - (el.offsetHeight - el.clientHeight) / 2 + 0.5; if (low) lows.set(el, fb.bottom - r.top + 10); }
        }
        toggle(el, 'is-low', low);
      }
    }

    /** Arrows between stages, measured once the levels are laid out (read, then write). */
    function drawArrows(){
      raf = 0;
      const lv = levels(); const surface = host.querySelector('.crm-ov-surface'); const svg = surface?.querySelector('.crm-ov-arrows');
      if (!lv.length || !svg || !host.clientWidth) return;
      const flow = ctx.style === 'flowchart';
      if (svg.getAttribute('width') !== '0') { svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); }
      fit(surface);
      const base = surface.getBoundingClientRect();
      // Layout positions (offsets), not the drawn ones: a stage lifted on hover or a level sliding in is measured where
      // it lands.
      const boxEl = (el) => {
        if (!el) return null;
        let l = 0, t = 0, node = el;
        while (node && node !== surface) { l += node.offsetLeft; t += node.offsetTop; node = node.offsetParent; }
        if (node !== surface) { const r = el.getBoundingClientRect(); l = r.left - base.left; t = r.top - base.top; }
        const w = el.offsetWidth, h = el.offsetHeight;
        if (!w && !h) return null;
        return { l, r: l + w, t, b: t + h, cy: t + h / 2, cx: l + w / 2 };
      };
      const boxOf = (sel) => boxEl(surface.querySelector(sel));
      const stageSel = (id) => `[data-ov-stage="${CSS.escape(id)}"]`;
      const paths = [];
      // Each path names its ends (`data-from`, `data-to`: a stage id, "entry" or "exit:<prefixed key>"), so hovering
      // one of them brings its arrows forward.
      const ends = (from, to) => ` data-from="${escHtml(from)}" data-to="${escHtml(to)}"`;
      const line = (a, b, kind, key, from = '', to = '') => {
        if (!a || !b) return;
        let d;
        if (b.l >= a.r - 1) { const x1 = a.r, y1 = flow ? a.cy : Math.min(Math.max(a.cy, b.t + 14), b.b - 14), x2 = b.l, y2 = flow ? b.cy : Math.min(Math.max(b.cy, a.t + 14), a.b - 14); const mx = (x1 + x2) / 2; d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}`; }
        // Down the widget: the next row straight down; anything further round the left side.
        else if (down && b.t >= a.b - 1 && b.t - a.b < 40) { const my = (a.b + b.t) / 2; d = `M${a.cx},${a.b} C${a.cx},${my} ${b.cx},${my} ${b.cx},${b.t - 2}`; }
        else if (down) { const x = Math.min(a.l, b.l) - 12; d = `M${a.l},${a.cy} C${x},${a.cy} ${x},${b.cy} ${b.l - 2},${b.cy}`; }
        else { const x1 = a.cx, y1 = a.t, x2 = b.cx, y2 = b.t, top = Math.max(4, Math.min(y1, y2) - 16); d = `M${x1},${y1} C${x1},${top} ${x2},${top} ${x2},${y2 - 2}`; }
        paths.push(`<path class="crm-ov-edge is-${kind}" d="${d}" marker-end="url(#crm-ov-head-${kind})"${key ? ` data-ov-edge="${escHtml(key)}"` : ''}${ends(from, to)}/>`);
      };
      // A stage fanning out to its exit pills: one curve and colour for every exit, from the stage's middle to each
      // pill's middle, the head landing on the pill's edge.
      const fan = (a, b, key, from, to) => {
        if (!a || !b) return;
        const x1 = a.r, y1 = a.cy, x2 = b.l - 1, y2 = b.cy, mx = x1 + Math.max(8, (x2 - x1) / 2);
        paths.push(`<path class="crm-ov-edge is-fanout" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}" marker-end="url(#crm-ov-head-fanout)" data-ov-edge="${escHtml(key)}"${ends(from, to)}/>`);
      };
      // The selected pill carrying on, dashed, into the first stages of the level it opened: across the seam beside it;
      // from its right end round and down to a level wrapped below; straight down when the stages run down.
      const carry = (a, b, key, from, to) => {
        if (!a || !b) return;
        let d;
        if (b.l >= a.r - 1) { const x1 = a.r, y1 = a.cy, x2 = b.l, y2 = flow ? b.cy : Math.min(Math.max(a.cy, b.t + 14), b.b - 14), mx = (x1 + x2) / 2; d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}`; }
        // Down the widget: straight down from the pill into the stage below it (the seam's name is on the right).
        else if (down) { const x = Math.min(Math.max(a.cx, b.l + 12), b.r - 12); d = `M${x},${a.b} V${b.t - 2}`; }
        else {
          const x = Math.min(a.r + 14, surface.clientWidth - 3), y = b.t - 8, r = 6;
          d = `M${a.r},${a.cy} H${x - r} Q${x},${a.cy} ${x},${a.cy + r} V${y - r} Q${x},${y} ${x - r},${y} H${b.cx + r} Q${b.cx},${y} ${b.cx},${y + r} V${b.t - 2}`;
        }
        paths.push(`<path class="crm-ov-edge is-automatic is-handoff" d="${d}" marker-end="url(#crm-ov-head-automatic)" data-ov-edge="${escHtml(key)}"${ends(from, to)}/>`);
      };
      // A line that skips a column (or a fan from a stage before the last column) runs under the tiles it passes, never
      // across them: down from its stage, along under the level, then up into its stage or round into its pill.
      const under = (a, b, y, pill) => pill
        ? `M${a.cx},${a.b} C${a.cx},${y} ${a.cx},${y} ${a.cx + 12},${y} H${b.l - 28} C${b.l - 8},${y} ${b.l - 12},${b.cy} ${b.l - 1},${b.cy}`
        : `M${a.cx},${a.b} C${a.cx},${y} ${a.cx},${y} ${a.cx + 12},${y} H${b.cx - 12} C${b.cx},${y} ${b.cx},${y} ${b.cx},${b.b + 2}`;
      lv.forEach(({ p, prefix }, k) => {
        const cols = columnsOf(p), colOf = new Map(cols.flatMap((stages, i) => stages.map((s) => [s.id, i])));
        const floor = Math.max(0, ...arr(p.stages).map((s) => boxOf(stageSel(s.id))?.b || 0)) + 5;
        const skips = (from, to) => !down && colOf.has(from) && colOf.has(to) && colOf.get(to) - colOf.get(from) > 1;
        arr(p.edges).forEach((e, i) => {
          if (e.kind === 'order' && !flow) return;
          // An edge from "" starts before any stage (a field pipeline's "not set"): it leaves the entry.
          const from = text(e.from) ? boxOf(stageSel(e.from)) : k ? null : boxOf('[data-ov-entry]');
          const kind = e.kind === 'automatic' ? 'automatic' : 'order', to = boxOf(stageSel(e.to));
          if (from && to && skips(text(e.from), e.to)) paths.push(`<path class="crm-ov-edge is-${kind}" d="${under(from, to, floor)}" marker-end="url(#crm-ov-head-${kind})"${kind === 'automatic' ? ` data-ov-edge="${escHtml(`${prefix}e${i}`)}"` : ''}${ends(text(e.from), e.to)}/>`);
          else line(from, to, kind, kind === 'automatic' ? `${prefix}e${i}` : '', text(e.from) || 'entry', e.to);
        });
        if (!k && flow && hasEntry(p)) (columnsOf(p)[0] || []).forEach((s) => line(boxOf('[data-ov-entry]'), boxOf(stageSel(s.id)), 'order', '', 'entry', s.id));
        // Down the widget the exits are one pill: no fan.
        if (!down) exitsOf(p).forEach((x) => x.edges.forEach((edge) => {
          const a = boxOf(stageSel(edge.from)), b = boxOf(`[data-ov-exit="${CSS.escape(prefix + x.key)}"]`), key = `${prefix}x${arr(p.exits).indexOf(edge)}`;
          if (a && b && colOf.get(edge.from) < cols.length - 1) paths.push(`<path class="crm-ov-edge is-fanout" d="${under(a, b, floor, true)}" marker-end="url(#crm-ov-head-fanout)" data-ov-edge="${escHtml(key)}"${ends(edge.from, `exit:${prefix + x.key}`)}/>`);
          else fan(a, b, key, edge.from, `exit:${prefix + x.key}`);
        }));
        if (k) {
          const before = lv[k - 1], exits = `[data-ov-exits="${CSS.escape(before.prefix)}"]`;
          const pill = boxOf(down ? `${exits} .crm-ov-xpill` : `${exits} .crm-ov-exit-wrap.is-selected`), index = arr(before.p.exits).indexOf(lv[k].x.edges[0]);
          (columnsOf(p)[0] || []).forEach((s) => carry(pill, boxOf(stageSel(s.id)), `${before.prefix}x${index}`, `exit:${before.prefix}${lv[k].x.key}`, s.id));
        }
      });
      // Lost lanes, in their level's coordinates: under the stage columns (board: from the first column to the end of
      // the exits, the label under them; flowchart: from the entry, the label under it, to the last stage column), or
      // down the widget a strip beside the rows with each count level with its row. Written only when changed.
      const setStyle = (el, prop, value) => { if (el.style[prop] !== value) el.style[prop] = value; };
      const placed = [];
      for (const lane of surface.querySelectorAll('[data-ov-lane]')) {
        const k = parse(lane.dataset.ovLane).level, q = lv[k]?.p, seg = lane.parentElement, sb = boxEl(seg);
        if (!q || !sb) continue;
        const n = columnsOf(q).length, prefix = PRE(k);
        const first = boxOf(`[data-ov-col="${CSS.escape(`${prefix}0`)}"]`), last = boxOf(`[data-ov-col="${CSS.escape(`${prefix}${n - 1}`)}"]`);
        if (!first || !last) continue;
        const groups = [...lane.querySelectorAll('[data-ov-lost-col]')].map((g) => ({ g, box: boxOf(`[data-ov-col="${CSS.escape(g.dataset.ovLostCol)}"]`) }));
        if (down) { placed.push({ lane, top: first.t - sb.t, height: last.b - first.t + 30, groups: groups.map(({ g, box }) => ({ g, top: box ? box.cy - first.t : null })) }); continue; }
        const caps = boxEl(seg.querySelector(':scope > [data-ov-exits]'));
        const entry = flow && !k ? boxEl(seg.querySelector(':scope > .is-entry-col')) : null;
        const left = entry ? entry.l : first.l, right = flow ? last.r : caps ? caps.r : last.r;
        const label = flow ? (entry ? entry.r - entry.l : 0) : caps ? caps.r - caps.l : 0;
        placed.push({ lane, left: left - sb.l, width: right - left, label, groups: groups.map(({ g, box }) => ({ g, left: box ? box.cx - left : null })) });
        if (flow) {
          const counts = new Map(arr(lostOf(q)?.by_stage).map((b) => [text(b.stage_id), Number(b.count) || 0]));
          const top = sb.t + lane.offsetTop;
          for (const s of arr(q.stages)) {
            if (!(counts.get(s.id) > 0)) continue;
            const b = boxOf(stageSel(s.id)); if (!b) continue;
            paths.push(`<path class="crm-ov-edge is-drop" d="M${b.cx},${b.b} L${b.cx},${top}" data-from="${escHtml(s.id)}" data-to="lost"/>`);
          }
        }
      }
      // From the children's layout boxes, not scrollWidth: a level still sliding in (a transform) would count there.
      let wide = surface.clientWidth, tall = surface.clientHeight;
      for (const child of surface.children) {
        if (child === svg) continue;
        wide = Math.max(wide, child.offsetLeft + child.offsetWidth); tall = Math.max(tall, child.offsetTop + child.offsetHeight);
      }
      for (const { lane, left, width, top, height, label, groups } of placed) {
        setStyle(lane, 'left', down ? '' : `${left}px`); setStyle(lane, 'width', down ? '' : `${Math.max(0, width)}px`);
        setStyle(lane, 'top', down ? `${top}px` : ''); setStyle(lane, 'height', down ? `${Math.max(0, height)}px` : '');
        const tag = lane.querySelector('.crm-ov-lost-label'); if (tag) setStyle(tag, 'minWidth', !down && label ? `${label}px` : '');
        for (const g of groups) { setStyle(g.g, 'left', down || g.left == null ? '' : `${g.left}px`); setStyle(g.g, 'top', down && g.top != null ? `${g.top}px` : ''); }
      }
      svg.setAttribute('width', String(wide)); svg.setAttribute('height', String(tall));
      svg.innerHTML = `<defs>${['order', 'automatic', 'fanout'].map((k) => `<marker id="crm-ov-head-${k}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" class="crm-ov-head is-${k}"/></marker>`).join('')}</defs>${paths.join('')}`;
      // A level just opened is scrolled into view when the widget scrolls (it is taller than its cap, or wider).
      if (reveal >= 0) {
        const scroller = surface.parentElement, seg = surface.querySelector(`.crm-ov-seg[data-ov-level="${reveal}"]`);
        reveal = -1;
        if (seg && scroller) {
          // Down the widget the page scrolls to it; otherwise the widget does, when it is taller than its cap.
          if (down) seg.scrollIntoView({ block: 'nearest', behavior: still() ? 'auto' : 'smooth' });
          else if (scroller.scrollHeight > scroller.clientHeight + 1 && (seg.offsetTop < scroller.scrollTop || seg.offsetTop + Math.min(seg.offsetHeight, scroller.clientHeight) > scroller.scrollTop + scroller.clientHeight)) scroller.scrollTop = Math.max(0, seg.offsetTop - 34);
          const from = surface.querySelector(`.crm-ov-seg[data-ov-level="${seg.dataset.ovLevel - 1}"] > [data-ov-exits]`);
          if (from && scroller.scrollWidth > scroller.clientWidth + 1) scroller.scrollLeft = Math.max(0, from.offsetLeft + from.parentElement.offsetLeft - 24);
        }
      }
    }
    const scheduleArrows = () => { if (!raf) raf = requestAnimationFrame(drawArrows); };

    // ---- The exits menu (down the widget, a level's exits are one pill) ----------------------------------------------
    let menu = null, menuFor = null;
    function closeMenu(focus = false){
      if (!menu) return;
      menu.remove(); menu = null;
      const btn = menuFor; menuFor = null;
      btn?.setAttribute('aria-expanded', 'false');
      if (focus) btn?.focus({ preventScroll: true });
    }
    function openMenu(btn){
      const k = Number(btn.dataset.ovXmenu), lv = levels(), q = lv[k]?.p; if (!q) return;
      if (menuFor === btn) { closeMenu(); return; }
      closeMenu(); card.close();
      const seen = seenUpTo(lv, k), sel = lv[k + 1] ? chain[k] : '', esc = escHtml, L = ctx.L;
      menu = document.createElement('div');
      menu.className = 'crm-ov-xmenu'; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', btn.getAttribute('aria-label') || '');
      menu.innerHTML = exitsOf(q).map((x) => {
        const target = targetOf(q, x, seen), on = target && x.key === sel;
        const role = target ? `role="menuitemcheckbox" aria-checked="${!!on}"` : 'role="menuitem"';
        const hint = target ? (on ? L('ov_collapse_pipeline', 'Close {name}', { name: target.label }) : L('ov_expand_pipeline', 'Show {name} after this', { name: target.label })) : '';
        return `<button type="button" ${role} data-ov-xitem="${esc(`${k}|${x.key}`)}" class="is-${esc(x.kind)}"${hint ? ` title="${esc(hint)}"` : ''}><i class="fas ${exitIcon(x.kind)}" aria-hidden="true"></i><span>${esc(x.label)}</span>${target ? `<i class="fas ${on ? 'fa-xmark' : 'fa-angles-down'}" aria-hidden="true"></i>` : ''}</button>`;
      }).join('');
      host.appendChild(menu);
      menuFor = btn; btn.setAttribute('aria-expanded', 'true');
      const h = host.getBoundingClientRect(), a = btn.getBoundingClientRect();
      menu.style.left = `${Math.max(8, Math.min(a.left - h.left, h.width - menu.offsetWidth - 8))}px`;
      menu.style.top = `${a.bottom - h.top + 4}px`;
      menu.querySelector('button')?.focus({ preventScroll: true });
    }
    function onMenuKey(event){
      const items = [...menu.querySelectorAll('button')], at = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus(); }
      else if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); closeMenu(event.key === 'Escape'); }
    }

    const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    let drawnStyle = '', leaving = 0;
    /**
     * `fresh`: the level that just opened (it rises into place and its line grows); a change of style cross-fades.
     * Opacity and transform only (CSS, "Motion"), none with reduced motion.
     */
    function render(fresh = -1){
      const list = pipelines();
      card.close(); closeMenu();
      downAt = 0; // new levels: measure across again
      if (!list.length) { host.innerHTML = emptyHtml(); drawnStyle = ''; return; }
      const style = ctx.style === 'flowchart' ? 'flowchart' : 'board';
      const motion = !still();
      host.innerHTML = `${switcherHtml(list)}${surfaceHtml(style === 'flowchart', motion ? fresh : -1)}`;
      host.dataset.ovStyle = style;
      const surface = host.querySelector('.crm-ov-surface');
      if (surface && motion) {
        const cls = fresh >= 0 ? 'is-entering' : drawnStyle && drawnStyle !== style ? 'is-restyled' : '';
        // Once played, so a later redraw of the arrows (a resize) does not play it again.
        if (cls || fresh >= 0) setTimeout(() => { surface.classList.remove('is-entering', 'is-restyled'); surface.querySelector('.crm-ov-seg.is-new')?.classList.remove('is-new'); }, 320);
        if (cls) surface.classList.add(cls);
      }
      drawnStyle = style;
      scheduleArrows();
    }
    /** Levels from `k` on fade out, then the widget redraws (at once with reduced motion). */
    function leave(k, then){
      const segs = [...host.querySelectorAll('.crm-ov-seg')].filter((s) => Number(s.dataset.ovLevel) >= k);
      clearTimeout(leaving);
      if (!segs.length || still()) { then(); return; }
      host.querySelector('.crm-ov-surface')?.classList.remove('is-entering');
      for (const s of segs) { s.classList.remove('is-new'); s.classList.add('is-leaving'); }
      for (const path of host.querySelectorAll('.crm-ov-edge.is-handoff')) {
        const from = parse(String(path.dataset.from || '').replace(/^exit:/, '')).level;
        if (from >= k - 1) path.style.opacity = '0';
      }
      leaving = setTimeout(then, 150);
    }
    /** Opens (or, the open one, closes) the hand-off `key` at level `k`: one choice per level, later levels close. */
    function choose(k, key){
      const closing = chain[k] === key && levels().length > k + 1;
      const next = closing ? chain.slice(0, k) : [...chain.slice(0, k), key];
      const show = () => { chain = next; reveal = closing ? -1 : k + 1; render(closing ? -1 : k + 1); };
      if (levels().length > k + 1) leave(k + 1, () => { show(); if (closing) host.querySelector(`[data-ov-expand="${CSS.escape(`${k}|${key}`)}"], [data-ov-xmenu="${k}"]`)?.focus({ preventScroll: true }); });
      else show();
    }
    /** Hovering a stage, exit, edge or the entry brings the arrows that touch it forward; the others dim. */
    function emphasize(el){
      const svg = host.querySelector('.crm-ov-arrows'); if (!svg) return;
      const ids = !el ? [] : el.dataset.ovLostStage ? [parse(el.dataset.ovLostStage).rest] : el.dataset.ovLost !== undefined ? ['lost'] : el.dataset.ovStage ? [el.dataset.ovStage] : el.dataset.ovExit ? [`exit:${el.dataset.ovExit}`] : el.dataset.ovEntry !== undefined ? ['entry'] : [];
      let any = false;
      for (const path of svg.querySelectorAll('.crm-ov-edge')) {
        const hot = el?.dataset.ovEdge ? path === el : ids.some((id) => path.dataset.from === id || path.dataset.to === id);
        if (hot !== path.classList.contains('is-hot')) path.classList.toggle('is-hot', hot);
        any ||= hot;
      }
      if (any !== svg.classList.contains('has-hot')) svg.classList.toggle('has-hot', any);
    }
    function modelFor(el){
      const lv = levels(), p = lv[0]?.p; if (!p) return null;
      if (el.dataset.ovStage) { const owner = ownerOf(el.dataset.ovStage); const s = owner && stageById(owner, el.dataset.ovStage); return s ? stageModel(owner, s) : null; }
      if (el.dataset.ovExit) {
        const { level, rest } = parse(el.dataset.ovExit), q = lv[level]?.p;
        const x = q && exitsOf(q).find((e) => e.key === rest);
        return x ? exitModel(q, x) : null;
      }
      if (el.dataset.ovEdge) {
        const { level, rest: key } = parse(el.dataset.ovEdge), q = lv[level]?.p;
        const edge = q && (key.startsWith('x') ? arr(q.exits)[Number(key.slice(1))] : arr(q.edges)[Number(key.slice(1))]);
        return edge ? edgeModel(q, edge, key.startsWith('x')) : null;
      }
      if (el.dataset.ovLost !== undefined || el.dataset.ovLostStage) {
        const { level, rest: stageId } = parse(el.dataset.ovLostStage ?? el.dataset.ovLost), q = lv[level]?.p;
        const lost = lostOf(q); if (!lost) return null;
        const L = ctx.L, s = stageId ? stageById(q, stageId) : null;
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
    function onOver(event){ if (menu) return; const el = hit(event); if (!el || !hoverable()) return; emphasize(el); card.keep(); const m = modelFor(el); if (m) card.open(el, m); }
    function onOut(event){ const el = hit(event); if (el && !el.contains(event.relatedTarget)) { if (!hit({ target: event.relatedTarget || host })) emphasize(null); card.soon(); } }
    function onFocus(event){ if (event.target.closest('.crm-ov-xmenu')) return; const el = hit(event); if (!el) return; emphasize(el); const m = modelFor(el); if (m) card.open(el, m); }
    function onClick(event){
      if (event.target.closest('[data-ov-prev]')) { const n = pipelines().length; index = (index - 1 + n) % n; chain = []; render(); return; }
      if (event.target.closest('[data-ov-next]')) { index = (index + 1) % pipelines().length; chain = []; render(); return; }
      const item = event.target.closest('[data-ov-xitem]');
      if (item) {
        const [k, ...rest] = item.dataset.ovXitem.split('|'), key = rest.join('|'), level = Number(k);
        const q = levels()[level]?.p, x = q && exitsOf(q).find((e) => e.key === key), anchor = menuFor;
        closeMenu();
        if (!x) return;
        if (item.getAttribute('role') === 'menuitemcheckbox') choose(level, key);
        else if (anchor) card.open(anchor, exitModel(q, x));
        return;
      }
      const xmenu = event.target.closest('[data-ov-xmenu]');
      if (xmenu) { openMenu(xmenu); return; }
      if (menu && !event.target.closest('.crm-ov-xmenu')) closeMenu();
      const expand = event.target.closest('[data-ov-expand]');
      if (expand) { const [k, ...rest] = expand.dataset.ovExpand.split('|'); choose(Number(k), rest.join('|')); return; }
      if (event.target.closest('.crm-ov-card')) return;
      const el = hit(event);
      if (!el) { card.close(); return; }
      // A tap opens the card (touch has no hover); a second tap on the same stage closes it.
      if (card.anchor === el && !hoverable()) { card.close(); return; }
      const m = modelFor(el); if (m) card.open(el, m);
    }
    function onKey(event){
      if (menu && menu.contains(event.target)) { onMenuKey(event); return; }
      if (event.key === 'Escape' && card.anchor) { const a = card.anchor; card.close(); a.focus?.(); }
    }
    host.addEventListener('mouseover', onOver);
    host.addEventListener('mouseout', onOut);
    host.addEventListener('focusin', onFocus);
    host.addEventListener('click', onClick);
    host.addEventListener('keydown', onKey);
    const outside = (event) => { if (!host.contains(event.target)) { card.close(); closeMenu(); } };
    document.addEventListener('pointerdown', outside, true);
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleArrows) : null;
    resize?.observe(host);
    render();
    let last = '';
    return {
      /** The body height the levels can use (0 until measured, or running down the widget). */
      preferredHeight: () => wanted,
      update(next){
        const key = JSON.stringify([next.style, [...arr(next.map?.pipelines), ...arr(next.map?.linked)].map((p) => [p.id, p.stages.map((s) => [s.id, s.count, s.value_cents, s.avg_days_in_stage, s.column, s.automations]), p.edges, p.exits, p.entry, p.lost]), pipelinesOf(next).map((p) => [p.id, p.stages.map((s) => [s.id, s.count, s.value_cents])])]);
        ctx = next;
        if (key === last) { scheduleArrows(); return; }
        last = key; render();
      },
      destroy(){
        card.close(); closeMenu(); clearTimeout(leaving); resize?.disconnect(); if (raf) cancelAnimationFrame(raf); document.removeEventListener('pointerdown', outside, true);
        // The host may be mounted again (another style): this widget's listeners leave with it.
        for (const [type, fn] of [['mouseover', onOver], ['mouseout', onOut], ['focusin', onFocus], ['click', onClick], ['keydown', onKey]]) host.removeEventListener(type, fn);
        host.innerHTML = '';
      }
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
        ...(value ? [{ icon: 'fa-dollar-sign', label: L('ov_stat_value', 'Value'), value: money(value), short: shortMoney(value) }] : []),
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
      host.innerHTML = `<div class="crm-ov-stats">${list.map((s) => `<div class="crm-ov-stat${s.tone ? ` is-${s.tone}` : ''}"><span class="crm-ov-stat-icon"><i class="fas ${s.icon}" aria-hidden="true"></i></span><span class="crm-ov-stat-text"><b>${s.short ? `<span class="is-full">${escHtml(s.value)}</span><span class="is-short">${escHtml(s.short)}</span>` : escHtml(s.value)}</b><small>${escHtml(s.label)}</small></span></div>`).join('')}</div>`;
      sig = ''; arrange();
    }
    // Every number is shown at the height the widget gets, by reflowing, never by scrolling inside: the tiles with
    // icons when they fit, otherwise compact stats (number over label) in as few rows as the width allows.
    const COMPACT_MIN = 76, COMPACT_GAP = 6;
    let sig = '', compactTile = 44, minWanted = 0;
    const pad = () => { const cs = getComputedStyle(host); return { x: parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), y: parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) }; };
    const compactCols = (width, n) => Math.max(1, Math.min(n, Math.floor((width + COMPACT_GAP) / (COMPACT_MIN + COMPACT_GAP))));
    function arrange(){
      const grid = host.querySelector('.crm-ov-stats'); if (!grid || !host.clientWidth) return;
      const n = grid.children.length, p = pad(), width = host.clientWidth - p.x, height = host.clientHeight - p.y;
      const key = [n, Math.round(width), Math.round(height)].join(); if (key === sig) return; sig = key;
      // Try the tiles with icons; compact when they do not fit the height.
      if (grid.classList.contains('is-compact')) { grid.classList.remove('is-compact'); grid.style.removeProperty('--cols'); }
      let compact = grid.scrollHeight > height + 1;
      const cols = compactCols(width, n);
      if (compact) { grid.classList.add('is-compact'); grid.style.setProperty('--cols', String(cols)); compactTile = grid.firstElementChild?.offsetHeight || compactTile; }
      // The least height the compact layout needs at this width: the overview's minimum for this widget.
      const rows = Math.ceil(n / compactCols(width, n));
      const want = Math.ceil(p.y + rows * compactTile + (rows - 1) * COMPACT_GAP);
      if (want !== minWanted) { minWanted = want; ctx.relayout?.(); }
    }
    const sizer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => arrange()) : null;
    sizer?.observe(host);
    render();
    return { minHeight: () => minWanted, update(next){ ctx = next; render(); arrange(); }, destroy(){ sizer?.disconnect(); host.innerHTML = ''; } };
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
  // height: how a widget shares the overview's height: { grow: weight, min: px } or { fixed: true } (its natural height).
  // key(ctx): the number shown in its header bar when minimized.
  const rowsKey = (ctx) => { const r = obj(ctx.result); return Number(r.total ?? arr(r.rows).length); };
  registerWidget('pipeline', { title: T('ov_w_pipeline', 'Pipeline'), icon: 'fa-diagram-next', height: { grow: 2, min: 195 }, key: (ctx) => ctx.L('ov_key_in_pipeline', '{n} in the pipeline', { n: rowsKey(ctx).toLocaleString() }), styles: [{ id: 'board', label: T('ov_style_board', 'Board') }, { id: 'flowchart', label: T('ov_style_flowchart', 'Flowchart') }], defaultStyle: 'board', mount: mountPipeline });
  registerWidget('summary', { title: T('ov_w_summary', 'Summary'), icon: 'fa-gauge-high', height: { grow: 1, min: 110 }, key: (ctx) => ctx.L('ov_key_in_view', '{n} in this view', { n: rowsKey(ctx).toLocaleString() }), styles: [{ id: 'stats', label: T('ov_style_stats', 'Numbers') }], defaultStyle: 'stats', mount: mountSummary });
  registerWidget('list', { title: T('ov_w_list', 'List'), icon: 'fa-list', height: { grow: 1, min: 110 }, key: (ctx) => ctx.L('ov_key_rows', '{n} rows', { n: rowsKey(ctx).toLocaleString() }), styles: [{ id: 'compact', label: T('ov_style_compact', 'Compact') }], defaultStyle: 'compact', mount: mountList });
  registerWidget('automations', { title: T('ov_w_automations', 'Automations'), icon: 'fa-bolt', height: { grow: 1, min: 120 }, styles: [{ id: 'words', label: T('ov_style_words', 'In words') }], defaultStyle: 'words', mount: mountAutomations });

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
        // The widget's wanted heights changed (preferredHeight / minHeight on its handle): share the height again.
        relayout: () => scheduleRows('widget'),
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
    function change(next){ closeMenu(); options.change(next.map((w) => ({ id: w.id, kind: w.kind, style: w.style || '', span: w.span, ...(w.minimized ? { minimized: true } : {}), ...(w.options ? { options: w.options } : {}) }))); }
    /** Minimize or restore a widget: an ordinary view change; the body fades first (not with reduced motion). */
    function setMinimized(id, on){
      const next = widgets(), at = next.findIndex((x) => x.id === id); if (at < 0) return;
      next[at] = { ...next[at], minimized: on };
      if (!on) next[at] = Object.fromEntries(Object.entries(next[at]).filter(([k]) => k !== 'minimized'));
      const tile = instances.get(id)?.tile;
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
      if (on && tile && !still) { tile.classList.add('is-collapsing'); setTimeout(() => { tile.classList.remove('is-collapsing'); change(next); }, 140); return; }
      if (!on && tile && !still) { expanding.add(id); }
      change(next);
    }
    const expanding = new Set();

    function tileHtml(w){
      const def = registry.get(w.kind);
      return `<header class="crm-ov-tile-head"><span class="crm-ov-tile-icon"><i class="fas ${esc(def?.icon || 'fa-square')}" aria-hidden="true"></i></span><h3>${esc(titleOf(w.kind))}</h3><span class="crm-ov-tile-key" data-ov-key></span><div class="crm-ov-tile-tools" data-ov-head></div><button type="button" class="crm-btn icon ghost small crm-ov-restore" data-ov-restore="${esc(w.id)}" aria-label="${esc(L('ov_restore_name', 'Restore {name}', { name: titleOf(w.kind) }))}" title="${esc(L('ov_restore', 'Restore'))}"><i class="fas fa-chevron-down" aria-hidden="true"></i></button><button type="button" class="crm-btn icon ghost small crm-ov-dots" data-ov-menu="${esc(w.id)}" aria-haspopup="menu" aria-label="${esc(L('ov_widget_menu', '{name} options', { name: titleOf(w.kind) }))}" title="${esc(L('ov_widget_options', 'Widget options'))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button></header><div class="crm-ov-tile-body"></div>`;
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
        if (inst.tile.classList.contains('is-min') !== !!w.minimized) inst.tile.classList.toggle('is-min', !!w.minimized);
        if (expanding.delete(w.id)) { inst.tile.classList.add('is-expanding'); setTimeout(() => inst.tile.classList.remove('is-expanding'), 220); }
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
        const keyEl = inst.tile.querySelector('[data-ov-key]'), key = w.minimized && registry.get(w.kind).key ? text(registry.get(w.kind).key(ctx)) : '';
        if (keyEl && keyEl.textContent !== key) keyEl.textContent = key;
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
      scheduleRows();
    }

    // ---- Sharing the height ----
    // Rows follow the pairing above (a full widget, or two halves). Each row's track comes from what its widgets'
    // kinds declare: a minimized row or a fixed widget keeps its natural height; a growing one gets
    // minmax(min, weight fr). Below the room the minimums need, or in a narrow panel (halves stack), the overview falls
    // back to natural heights and the page scrolls. Written only when it changes.
    // What may ask for a pass: the content area's size (the observer), the widgets drawn again (render), or a widget
    // whose wanted heights changed (relayout). A pass that would undo the one before it (A→B→A) is kept and the overview
    // stops listening to widgets until the content area's size or the widgets change: it never flickers.
    let rowsRaf = 0, rowsSig = '', recent = [], frozen = false, widgetsKey = '', onlyWidgets = true;
    const scheduleRows = (reason = 'render') => {
      if (reason === 'frame') frozen = false;
      if (reason === 'render') { const key = JSON.stringify(widgets().map((w) => [w.id, w.kind, w.span, !!w.minimized])); if (key !== widgetsKey) { widgetsKey = key; frozen = false; } }
      if (reason === 'widget' && frozen) return;
      if (reason !== 'widget') onlyWidgets = false;
      if (!rowsRaf) rowsRaf = requestAnimationFrame(layoutRows);
    };
    function layoutRows(){
      rowsRaf = 0;
      // Only passes widgets alone asked for are judged: a resize or a widget drawn again may change the layout back.
      if (!onlyWidgets) recent = [];
      onlyWidgets = true;
      const list = widgets(), rows = [];
      let open = false;
      for (const w of list) { if (w.span === 'half' && open) { rows[rows.length - 1].push(w); open = false; } else { rows.push([w]); open = w.span === 'half'; } }
      const gap = 12, foot = root.querySelector('.crm-ov-foot');
      // The height is the scrolling content area's (the mount node itself is as tall as what it holds).
      const box = frame(), style = getComputedStyle(root), avail = box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - (foot?.hidden ? 0 : foot.offsetHeight + 8);
      const narrow = grid.clientWidth <= 620;
      // Each growing row: its minimum (the kind's, or more when the widget says its compact layout needs more), its
      // weight, and its cap (what its content can use, when the widget says; the rest goes to the other rows).
      let fixed = (rows.length - 1) * gap;
      const spec = rows.map((row) => {
        const live = row.filter((w) => !w.minimized && Number(obj(registry.get(w.kind)?.height).grow) > 0);
        if (!live.length) { fixed += Math.max(0, ...row.map((w) => instances.get(w.id)?.tile.offsetHeight || 0)); return null; }
        let min = 0, cap = 0, weight = 0;
        for (const w of live) {
          const h = obj(registry.get(w.kind).height), inst = instances.get(w.id);
          const over = inst ? inst.tile.offsetHeight - inst.body.offsetHeight : 0;
          const wantMin = Number(inst?.handle?.minHeight?.()) || 0, wantMax = Number(inst?.handle?.preferredHeight?.()) || 0;
          min = Math.max(min, Number(h.min) || 120, wantMin ? Math.ceil(over + wantMin) : 0);
          cap = Math.max(cap, wantMax ? Math.ceil(over + wantMax) : Infinity);
          weight = Math.max(weight, Number(h.grow));
        }
        return { min, cap: Math.max(cap, min), weight, h: min, done: false };
      });
      const grows = spec.filter(Boolean), free = avail - fixed;
      const fill = !narrow && grows.length > 0 && free >= grows.reduce((n, s) => n + s.min, 0);
      if (fill) {
        // Every row starts at its minimum. A row whose content says how much it can use (the pipeline) gets that first,
        // as far as the others' minimums allow; the rest is shared by weight among the rows that can use any height.
        let left = free - grows.reduce((n, s) => n + s.min, 0);
        for (const s of grows) if (Number.isFinite(s.cap)) { const more = Math.max(0, Math.min(s.cap - s.min, left)); s.h = s.min + more; left -= more; }
        const open = grows.filter((s) => !Number.isFinite(s.cap)), share = open.length ? open : grows;
        const weights = share.reduce((n, s) => n + s.weight, 0);
        // Nothing open: what is left still goes to the rows (by weight), never to an empty band.
        if (left > 1) for (const s of share) s.h += left * s.weight / weights;
        let used = 0; grows.forEach((s, i) => { s.h = i === grows.length - 1 ? Math.floor(free - used) : Math.floor(s.h); used += s.h; });
      }
      const tracks = spec.map((s) => s ? `${s.h}px` : 'auto');
      const next = fill ? JSON.stringify([tracks, Math.floor(avail)]) : '';
      if (next === rowsSig) return;
      const now = performance.now();
      recent = recent.filter((r) => now - r.at < 1500);
      if (recent.length >= 2 && recent[recent.length - 2].sig === next) { frozen = true; recent = []; root.dataset.ovHeld = '1'; console.warn('[crm overview] layout held: two passes undid each other'); }
      recent.push({ sig: next, at: now });
      rowsSig = next;
      root.classList.toggle('is-fill', fill);
      root.style.height = fill ? `${box.clientHeight}px` : '';
      grid.style.gridTemplateRows = fill ? tracks.join(' ') : '';
    }
    // Only the content area's own size: widgets' sizes (which this pass sets) never start one.
    let frameSize = '';
    const sizer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { const b = frame(), size = `${b.clientWidth}x${b.clientHeight}`; if (size === frameSize) return; frameSize = size; scheduleRows('frame'); }) : null;
    const frame = () => host.closest('.crm-content') || host;
    sizer?.observe(frame());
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
          ${w.minimized ? item('data-ov-minimize="0"', 'fa-chevron-down', L('ov_restore', 'Restore')) : item('data-ov-minimize="1"', 'fa-chevron-up', L('ov_minimize', 'Minimize'))}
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
        if (d.ovMinimize) { closeMenu(); return setMinimized(widgetId, d.ovMinimize === '1'); }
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
      const restore = event.target.closest('[data-ov-restore]');
      if (restore) { setMinimized(restore.dataset.ovRestore, false); return; }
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
      destroy(){ closeMenu(); sizer?.disconnect(); if (rowsRaf) cancelAnimationFrame(rowsRaf); listeners.delete(onRegistered); document.removeEventListener('pointerdown', outside, true); for (const id of [...instances.keys()]) destroyInstance(id); root.remove(); }
    };
  }

  window.FirstMateCrmOverview = Object.assign(window.FirstMateCrmOverview || {}, {
    registerWidget, mount, widgetsOf, defaultWidgets: () => DEFAULT_WIDGETS.map((w) => ({ ...w })), kinds: () => KINDS.slice(),
    /** For widget files: the pipelines the view's rows move through (the map's, else from the stage groups). */
    pipelines: pipelinesOf, readInventory
  });
})();

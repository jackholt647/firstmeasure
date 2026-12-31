/* public/libraries/apps/crm/overview.js
 * The CRM's Overview (docs/architecture/crm-overview.md): a view's widgets on the shared dashboard
 * (docs/architecture/dashboards.md), which draws the grid, the menus and edit mode. Changing a widget is an ordinary
 * unsaved view change, made through the app's draft. Widgets register with
 * `window.FirstMateCrmOverview.registerWidget(kind, { title, icon, styles, defaultStyle, height, key, settings, mount })`;
 * this file registers pipeline, summary, list and automations; overview-schedule.js (the schedule widget) is a CRM
 * bundle loaded beside it. It reads `/query` (the app's own result), `POST /v1/crm/organizations/:orgId/map` and the
 * automations inventory, and writes nothing of its own: a contact board's drag goes through the contacts writer in app.js.
 */
(function(){
  'use strict';
  if (window.FirstMateCrmOverview?.mount) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  /** A label read in the person's language when drawn. */
  const T = (key, fallback) => (L) => L(key, fallback);
  const MAX_WIDGETS = 12;
  // map: the CRM map in a tile (GP-700), registered by crm/layouts.js.
  const KINDS = ['pipeline', 'schedule', 'summary', 'list', 'automations', 'map', 'tiles', 'board'];
  /** The default arrangement (an empty `widgets`); the agent computes the same from the contract. */
  const DEFAULT_WIDGETS = Object.freeze([
    { id: 'w1', kind: 'pipeline', style: 'board', span: 12 },
    { id: 'w2', kind: 'schedule', style: 'timeline', span: 12 },
    { id: 'w3', kind: 'summary', style: 'stats', span: 6 },
    { id: 'w4', kind: 'list', style: 'compact', span: 6 }
  ]);
  /** A widget's width in columns (1..12); views saved before columns say "full" (12) or "half" (6). */
  /** The narrowest any stage, outcome or pipeline board is drawn (px). Narrower than that, the next pipeline wraps
   * below, then the widget falls back to compact tiles; a board is never squeezed. A source's mini board may be
   * narrower (SOURCE_MIN). */
  const BOARD_MIN = 150, SOURCE_MIN = 108, SEAM = 22;
  /** Below this widget width (a phone: not even a source, one stage column and its outcomes at their minimum, with
   * gutters) the pipeline draws the compact tiles; anything wider gets the boards and scrolls sideways inside itself. */
  const TILES_BELOW = 480;
  /** Under Auto, an opened hand-off stacks below only when the widget is tall enough for every board body to keep at
   * least STACK_BODY (px); STACK_HYST is the margin for the layout those levels already stood in, so a size near the line
   * never flips it back and forth. OPEN_PAD is what the surface adds above and below once a level is open (CSS, is-open). */
  const STACK_BODY = 240, STACK_HYST = 24, ACROSS_GAP = 44, OPEN_PAD = 26;
  /** The room an opened hand-off's line takes when it runs under the boards to its right. */
  const UNDER_LANE = 8;
  /** The mini map under a board area that scrolls sideways: a row of levels in it, and its least height with its margin. */
  const MINI_ROW = 19, MINI_PAD = 4, MINI_LEAST = 34, MINI_GAP = 8;
  const spanOf = (v) => { if (v === 'half') return 6; if (v === 'full') return 12; const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(12, n) : 12; };

  // ---- The CRM's kinds in the shared pool (docs/architecture/dashboards.md, "The pool and scope") ---------------------
  // Each CRM kind registers once in FirstMateDashboard.pool and so can sit on any dashboard. It takes the CRM view
  // (scope crm_view) from the dashboard, or carries its own in options.view_id. On the CRM overview showing that view
  // it draws the overview's own data; anywhere else (another dashboard, or a widget naming another view) it reads the
  // view, its rows and its map itself (viewSource).
  const crmL = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('crm', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const SPAN_DEFAULT = { pipeline: 12, schedule: 12 };
  const pool = () => window.FirstMateDashboard?.pool || null;
  const pending = [];
  function registerWidget(kind, definition = {}){
    const id = text(kind);
    if (!id || typeof definition.mount !== 'function') return;
    // The schedule widget's file says no more than its title and styles: its card gets a drawing and a line here.
    const def = { span: SPAN_DEFAULT[id] || 6, ...(id === 'schedule' ? { minSpan: 6, thumbnail: () => THUMBS.timeline, description: T('ov_d_schedule', 'What is scheduled for these rows this week') } : {}), L: crmL, ...definition };
    const pooled = { ...def, settings: withViewSetting(def.settings), mount: crmMount(def.mount) };
    if (pool()) pool().register(id, pooled); else pending.push([id, pooled]);
  }
  /** Registered before the dashboard library arrived (another load order): into the pool once it is here. */
  function flushPending(){ if (!pool()) return; while (pending.length) { const [id, d] = pending.shift(); pool().register(id, d); } }
  const known = (kind) => pool() ? pool().known(text(kind)) : KINDS.includes(text(kind));
  /** The widgets a definition shows: its own, else the default arrangement. Any kind of the pool may sit here; fields
   *  this file does not know (another family's: a stats metric) are kept. */
  function widgetsOf(definition){
    const own = arr(obj(obj(definition).overview).widgets).filter((w) => known(w?.kind)).slice(0, MAX_WIDGETS);
    const list = own.length ? own : DEFAULT_WIDGETS;
    return list.map((w, i) => {
      const { minimized, options, ...rest } = obj(w);
      return { ...rest, id: text(w.id) || `w${i + 1}`, kind: text(w.kind), style: text(w.style), span: spanOf(w.span), ...(minimized === true ? { minimized: true } : {}), ...(options && typeof options === 'object' ? { options } : {}) };
    });
  }

  // ---- A CRM view read for a widget away from its overview ---------------------------------------------------------
  const sources = new Map();
  /** One read per organization and view, shared by every widget showing it: the view, its rows and its map. */
  function viewSource(orgId, viewId){
    const key = `${orgId}|${viewId}`;
    let src = sources.get(key);
    if (src) return src;
    const api = () => window.PlatformAPI?.crm;
    src = {
      data: null, promise: null,
      load(){
        if (this.promise) return this.promise;
        this.promise = (async () => {
          try {
            const listed = await api().views(orgId);
            const view = arr(listed?.views || listed).find((v) => text(v?.id) === viewId);
            if (!view) return { missing: true };
            const def = obj(view.definition);
            const definition = { filter: def.filter || { match: 'all', rules: [] }, ...(arr(def.segments).length ? { segments: def.segments, segment: text(def.segment) } : {}), sort: arr(def.sort), group_by: text(def.group_by), layout: 'list', columns: arr(def.columns) };
            const [result, map] = await Promise.all([
              api().query(orgId, { collection: view.collection, definition, limit: 200 }).catch(() => ({ rows: [], total: 0 })),
              readMap(orgId, { collection: view.collection, definition, search: '', view_id: view.id })
            ]);
            return { view, result: obj(result), map };
          } catch (_) { return { failed: true }; }
        })().then((data) => { this.data = data; return data; });
        return this.promise;
      },
      reload(){ this.promise = null; return this.load(); }
    };
    sources.set(key, src);
    return src;
  }
  let viewList = null, viewListOrg = '';
  /** The organization's saved views, for the "CRM view" setting (read once; the panel draws again when they arrive). */
  function viewChoices(orgId){
    if (orgId && (viewListOrg !== orgId || !viewList)) {
      viewListOrg = orgId; viewList = [];
      Promise.resolve(window.PlatformAPI?.crm?.views?.(orgId)).then((r) => { if (viewListOrg === orgId) { viewList = arr(r?.views || r).map((v) => ({ value: text(v.id), label: text(v.name) || text(v.id) })); pool()?._emit?.('crm'); } }).catch(() => {});
    }
    return viewList || [];
  }
  /** Every CRM kind can show another view than its dashboard's: a "CRM view" setting before its own. */
  function withViewSetting(settings){
    if (settings && typeof settings === 'object' && typeof settings.render === 'function') return settings;
    return (widget, ctx) => {
      const own = typeof settings === 'function' ? settings(widget, ctx) : settings;
      const fields = Array.isArray(own) ? own : arr(obj(own).fields);
      const hasHost = !!text(obj(ctx?.hostScope).crm_view);
      // On its own overview, showing the overview's view, a widget needs no view setting (the assistant can still
      // point it at another); elsewhere, or once it names another view, the setting is there.
      if (hasHost && !text(obj(widget?.options).view_id)) return fields;
      const field = { key: 'options.view_id', type: 'select', label: T('ov_set_view_source', 'CRM view'), options: [{ value: '', label: hasHost ? T('ov_set_view_this', 'This view') : '—' }, ...viewChoices(text(obj(ctx?.scope).organization) || text(ctx?.orgId))] };
      return [field, ...fields];
    };
  }
  /** A CRM kind's mount, wherever it sits: the overview's own data for the overview's view, else the view it names. */
  function crmMount(mountKind){
    return (host, first) => {
      let mode = '', inner = null, src = null, last = first, waiting = false, destroyed = false;
      const elsewhere = (c) => !c.view || (c.scopeFrom?.crm_view === 'own' && text(obj(c.scope).crm_view) !== text(obj(c.hostScope).crm_view));
      const clearInner = () => { try { inner?.destroy?.(); } catch (_) {} inner = null; host.innerHTML = ''; };
      const sync = (c) => {
        if (destroyed) return;
        last = c;
        const m = elsewhere(c) ? `view:${text(obj(c.scope).crm_view)}` : 'host';
        if (m !== mode) { clearInner(); mode = m; src = m === 'host' ? null : viewSource(text(obj(c.scope).organization) || text(c.orgId), text(obj(c.scope).crm_view)); waiting = false; }
        if (!src) { if (!inner) inner = mountKind(host, c) || {}; else inner.update?.(c); return; }
        const data = src.data;
        if (!data) {
          if (!waiting) { waiting = true; c.placeholder?.({ icon: 'fa-hourglass', text: c.L('dash_widget_loading', 'Loading…') }); src.load().then(() => { waiting = false; sync(last); c.relayout?.(); }); }
          return;
        }
        if (data.missing || data.failed) { inner = null; c.placeholder?.({ icon: 'fa-link-slash', text: data.missing ? c.L('ov_view_missing', 'That CRM view is not there any more, or you cannot open it.') : c.L('ov_widget_failed', 'This widget could not be shown.') }); return; }
        const orgId = text(obj(c.scope).organization) || text(c.orgId);
        const cc = { ...c, orgId, view: data.view, result: data.result, map: data.map, focus: null, api: window.PlatformAPI,
          listActions: window.FirstMateListActions || null,
          openDrawer: () => {}, showRows: () => {}, showLost: () => {}, stageMenu: () => null, clearFocus: () => {},
          openAutomations: (scope) => window.FirstMateCrmAutomations?.open?.(scope),
          reloadMap: () => src.reload().then(() => sync(last)), refresh: () => src.reload().then(() => sync(last)) };
        if (!inner) { host.innerHTML = ''; inner = mountKind(host, cc) || {}; } else inner.update?.(cc);
      };
      sync(first);
      return {
        update: sync,
        resize: (size) => inner?.resize?.(size),
        preferredHeight: () => inner?.preferredHeight?.(),
        minHeight: () => inner?.minHeight?.(),
        destroy(){ destroyed = true; clearInner(); }
      };
    };
  }

  // ---- Styles and the schedule widget's file -------------------------------------------------------------------------
  // The styles live in this file, so they are always the version of the code that draws them. The overview follows its
  // panel's own width (container queries), never the screen's: below ~620 px every widget is full width. Colours are
  // the --fm-* tokens with the light colour as fallback; stages use the fm-stage look.
  const STYLES = `
.crm-content.crm-ov-host{border:0;border-radius:0;background:none}
/* The grid, tiles, minimize, menus and edit mode are the dashboard library's (docs/architecture/dashboards.md); the root
   is ".fmd.crm-ov" and each tile ".fmd-tile[data-kind]". What is here is how the CRM's own widgets sit in a tile. */
.crm-ov.is-fill .fmd-tile[data-kind="pipeline"]>.fmd-body{display:flex;flex-direction:column;overflow:hidden}
.crm-ov.is-fill .crm-ov-scroll{max-height:none;flex:1 1 0;min-height:0}
.crm-ov.is-fill .crm-ov-scroll:not(.is-down){scrollbar-gutter:stable}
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
.crm-ov-surface.is-stacked .crm-ov-exit{min-height:26px}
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
.crm-ov-bolt{height:18px;padding:0 6px;border-radius:99px;background:color-mix(in srgb,var(--stage-color,#667085) 10%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--stage-color,#667085) 75%,var(--fm-text,#101828))}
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
.crm-ov-chip{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 6px;border-radius:99px;background:color-mix(in srgb,var(--stage-color,#667085) 10%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--stage-color,#667085) 75%,var(--fm-text,#101828));font-size:10.5px;font-weight:800}
.crm-ov-chip i{font-size:9px}
.crm-ov-col.is-linked .crm-ov-stage,.crm-ov-fcol.is-linked .crm-ov-node{background:color-mix(in srgb,var(--stage-color,#667085) 4%,var(--fm-surface,#fff))}

/* Exits: a column of pills, or (down the widget) one pill that opens a menu of them. */
.crm-ov-exits{flex:0 1 auto;display:flex;flex-direction:column;justify-content:center;gap:8px;min-width:96px;max-width:220px}
.crm-ov-surface.is-open .crm-ov-exits{flex:0 0 auto;min-width:0;max-width:150px}
@container crm-ov-pipe (max-width:900px){.crm-ov-exits{flex:0 0 auto;min-width:0;max-width:150px}}
.crm-ov-exit{display:inline-flex;align-items:center;gap:6px;min-height:30px;padding:4px 12px 4px 10px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:0 99px 99px 0;border-left:3px solid var(--fm-text-3,#667085);background:var(--fm-surface,#fff);font:inherit;font-size:12px;font-weight:800;line-height:1.2;color:var(--crm-soft,#344054);cursor:pointer;white-space:nowrap;text-align:left}
.crm-ov-exit.is-won{border-left-color:var(--fm-success,#079455);color:var(--fm-success,#067647)}
.crm-ov-exit.is-lost{border-left-color:var(--fm-danger,#d92d20);color:var(--fm-danger,#b42318)}
.crm-ov-exit:hover,.crm-ov-exit:focus-visible,.crm-ov-exit[aria-expanded="true"]{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-arrows{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.crm-ov-exit-wrap{display:flex;align-items:stretch;min-width:0}
.crm-ov-exit-wrap>:is(.crm-ov-exit,.crm-ov-node.is-exit){flex:1 1 auto;min-width:0;max-width:none}
/* A hand-off is one button: its label, then » (× when open) at the right; the whole pill opens or closes the pipeline. */
.crm-ov-exit-go{flex:none;margin-left:auto;padding-left:2px;font-size:10px;color:var(--crm-muted,#667085)}
:is(.crm-ov-exit,.crm-ov-node.is-exit):is(:hover,:focus-visible) .crm-ov-exit-go{color:var(--primary-readable,#b42318)}
/* An exit's label. When space is tight a hand-off drops "Starts" and shows the pipeline's name; only then is the name
   ellipsized (the full label is the pill's aria-label and its title). */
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
}
/* An open hand-off's pill: selected, its » turned into the close button. It stays in the list with the others. */
.crm-ov-exit-wrap.is-selected>:is(.crm-ov-exit,.crm-ov-node.is-exit),.crm-ov-xpill.is-selected{border-color:var(--crm-accent-ink,#d93025);background:color-mix(in srgb,var(--crm-accent-ink,#d93025) 7%,var(--fm-surface,#fff));color:var(--crm-accent-ink,#d93025)}
.crm-ov-exit-wrap.is-selected .crm-ov-exit-go{color:inherit}
.crm-ov-exit-wrap.is-selected>:is(.crm-ov-exit,.crm-ov-node.is-exit):is(:hover,:focus-visible){background:color-mix(in srgb,var(--crm-accent-ink,#d93025) 16%,var(--fm-surface,#fff))}
.crm-ov-exit,.crm-ov-node.is-exit,.crm-ov-xpill{transition:transform .16s ease-out,background-color .16s ease-out,border-color .16s ease-out}
.crm-ov-xpill{display:none;align-items:center;gap:7px;min-height:32px;max-width:100%;padding:4px 12px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:99px;background:var(--fm-surface,#fff);font:inherit;font-size:12px;font-weight:800;color:var(--crm-soft,#344054);cursor:pointer}
.crm-ov-xpill>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-xpill .fa-chevron-down{font-size:10px;color:var(--crm-muted,#667085)}
.crm-ov-xpill:hover,.crm-ov-xpill:focus-visible,.crm-ov-xpill[aria-expanded="true"]{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-xmenu{position:absolute;z-index:40;min-width:200px;max-width:min(300px,calc(100% - 16px));padding:4px;background:var(--fm-surface,#fff);border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:12px;box-shadow:0 16px 40px rgba(16,24,40,.18);animation:crm-ov-fade-in .15s ease-out both}
.crm-ov-xmenu button{display:flex;align-items:center;gap:9px;width:100%;padding:8px 10px;border:0;border-radius:8px;background:none;font:inherit;font-size:12.5px;font-weight:700;color:var(--crm-soft,#344054);text-align:left;cursor:pointer}
.crm-ov-xmenu button>span{flex:1;min-width:0}
.crm-ov-xmenu button:hover,.crm-ov-xmenu button:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-xmenu button[aria-checked="true"]{color:var(--crm-accent-ink,#d93025)}
.crm-ov-xmenu .is-won{color:var(--fm-success,#067647)}
.crm-ov-xmenu .is-lost{color:var(--fm-danger,#b42318)}

/* The seam before an opened level: a thin divider with "<name> pipeline" on it, beside its parent or (wrapped, or down
   the widget) across the top of its own row. Absolutely placed, so it never changes what fits. */
.crm-ov-seam{position:absolute;top:0;bottom:0;left:calc((var(--ov-gap) + 8px) / -2);width:1px;background:color-mix(in srgb,var(--seam-color,var(--crm-accent-ink,#d93025)) 45%,transparent)}
.crm-ov-seam-label{position:absolute;bottom:100%;left:0;display:inline-flex;align-items:center;gap:5px;margin-bottom:5px;white-space:nowrap;font-size:10.5px;font-weight:800;letter-spacing:.02em;color:var(--seam-color,var(--crm-accent-ink,#d93025));line-height:1.2}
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
.crm-ov-node.is-won{color:var(--fm-success,#067647);border-color:var(--fm-success-line,#75e0a7)}
.crm-ov-node.is-lost{color:var(--fm-danger,#b42318);border-color:var(--fm-danger-line,#fda29b)}
.crm-ov-node.is-exit .crm-ov-node-title{color:inherit}
.crm-ov-node:hover,.crm-ov-node:focus-visible,.crm-ov-node[aria-expanded="true"]{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 16%,transparent)}

/* Lost: a thin red-tinted lane along the bottom of a level, open from every stage (an exit, not a step). Its height
   comes out of the stage columns, never added to the widget. Each stage's "lost from here" count sits under its column;
   down the widget the lane runs beside the stage rows instead. */
.crm-ov-flow .crm-ov-lost-label{right:auto;left:-1px;justify-content:flex-start;border-radius:7px 0 0 7px}
.crm-ov-lost{position:absolute;bottom:4px;left:0;width:0;height:22px;border:1px solid color-mix(in srgb,var(--fm-danger,#d92d20) 22%,transparent);border-radius:7px;background:color-mix(in srgb,var(--fm-danger,#d92d20) 6%,var(--fm-surface,#fff));z-index:1}
.crm-ov-flow .crm-ov-lost{bottom:6px}
.crm-ov-lost-label{position:absolute;top:-1px;right:-1px;bottom:-1px;display:inline-flex;align-items:center;justify-content:flex-end;gap:5px;max-width:100%;padding:0 9px;border:0;border-radius:0 7px 7px 0;background:none;font:inherit;font-size:11px;font-weight:800;color:var(--fm-danger,#b42318);cursor:pointer;white-space:nowrap;overflow:hidden}
.crm-ov-lost-label i{font-size:10px}
.crm-ov-lost-label b{font-variant-numeric:tabular-nums}
.crm-ov-lost-label .is-short{display:none}
.crm-ov-surface.is-open .crm-ov-lost-label .is-full{display:none}
.crm-ov-surface.is-open .crm-ov-lost-label .is-short{display:inline}
.crm-ov-lost-col{position:absolute;top:0;bottom:0;left:0;display:flex;align-items:center;gap:4px;transform:translateX(-50%)}
.crm-ov-lost-n{display:inline-flex;align-items:center;gap:3px;height:16px;padding:0 6px;border:0;border-radius:99px;background:color-mix(in srgb,var(--fm-danger,#d92d20) 13%,var(--fm-surface,#fff));font:inherit;font-size:10.5px;font-weight:800;color:var(--fm-danger,#b42318);font-variant-numeric:tabular-nums;cursor:pointer;transition:transform .16s ease-out,background-color .16s ease-out}
.crm-ov-lost-n i{font-size:8.5px;opacity:.85}
.crm-ov-lost-dot{width:6px;height:6px;border-radius:2px;background:var(--stage-color,#667085)}
.crm-ov-lost-label:hover,.crm-ov-lost-label:focus-visible,.crm-ov-lost-label[aria-expanded="true"]{background:color-mix(in srgb,#d92d20 12%,var(--fm-surface,#fff));outline:none}
.crm-ov-lost-n:hover,.crm-ov-lost-n:focus-visible,.crm-ov-lost-n[aria-expanded="true"]{background:color-mix(in srgb,#d92d20 24%,var(--fm-surface,#fff));outline:none;transform:translateY(-1px)}
/* Room for the lane's label under the exits. */
.crm-ov-board:not(.is-open) .crm-ov-seg.has-lost>.crm-ov-exits{min-width:140px}
.crm-ov-edge.is-drop{stroke:var(--fm-danger,#d92d20);stroke-width:1.2;stroke-dasharray:2 3;opacity:.3}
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

/* Motion: quick and quiet, opacity and transform only (150–220 ms, ease-out); nothing with reduced motion. */
.crm-ov-stage.fm-stage-col,.crm-ov-node,.crm-ov-exit,.crm-ov-entry{transition:transform .16s ease-out}
.crm-ov-stage:hover,.crm-ov-node:hover,.crm-ov-exit:hover,.crm-ov-entry:hover{transform:translateY(-2px)}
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
@media (prefers-reduced-motion:reduce){
  .crm-ov-pipeline *{animation:none!important;transition:none!important}
  .crm-ov-stage:hover,.crm-ov-node:hover,.crm-ov-exit:hover,.crm-ov-entry:hover{transform:none}
}

/* Pipeline boards (the board style when they fit; docs/architecture/crm-overview.md "Pipeline boards"): dashed source
   mini boards, a full-height board per stage listing its automations by phase, then the outcomes stacked in a column
   with gutters, so every column is full height. A board is never narrower than BOARD_MIN (--bd-col); the gutters and
   the channel under the stages (--bd-ch) are the flow router's. A board's list scrolls inside it, never sideways. */
.crm-ov-surface.crm-ov-boards,.crm-ov-surface.crm-ov-boards.is-open{--ov-gap:36px;column-gap:44px;row-gap:44px;align-items:stretch;padding:4px 2px}
.crm-ov-surface.crm-ov-boards.is-open{padding-top:22px}
.crm-ov-bseg{gap:0;flex:1 1 var(--bd-min);min-width:var(--bd-min);width:auto;box-sizing:border-box;height:calc(var(--bd-fillh,var(--bd-h)) + var(--bd-ch));min-height:calc(var(--bd-minh,0px) + var(--bd-ch));padding-bottom:var(--bd-ch);align-items:stretch}
.crm-ov-bseg.is-wrapped>.crm-ov-seam{top:-22px}
.crm-ov-bcol{display:flex;flex-direction:column;gap:8px;flex:1 1 0;min-width:var(--bd-col,150px);min-height:0}
.crm-ov-bcol.is-sources{flex:0 1 auto;min-width:var(--bd-src,108px);max-width:168px;justify-content:center;justify-content:safe center}
.crm-ov-bcol.is-outcomes{flex:.8 1 0}
.crm-ov-bd{position:relative;z-index:1;flex:1 1 0;min-height:0;display:flex;flex-direction:column;border:1px solid var(--crm-line-strong,#d0d5dd);border-top:3px solid var(--stage-color,#667085);border-radius:12px;background:var(--fm-surface,#fff);overflow:hidden;transition:box-shadow .16s ease-out}
.crm-ov-bd:hover,.crm-ov-bd:focus-within{box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 16%,transparent),0 10px 24px rgba(15,23,42,.08)}
.crm-ov-bd.is-linked{background:color-mix(in srgb,var(--stage-color,#667085) 3%,var(--fm-surface,#fff))}
.crm-ov-bd-head{flex:none;display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;padding:8px 10px 6px;border:0;background:none;font:inherit;text-align:left;color:inherit;cursor:pointer}
.crm-ov-bd-head:focus-visible{outline:2px solid var(--stage-color,#667085);outline-offset:-2px;border-radius:10px}
.crm-ov-bd-title{display:flex;align-items:center;gap:6px;max-width:100%;min-width:0;font-size:12px;font-weight:900;line-height:1.2;color:var(--fm-text,#1f2937)}
.crm-ov-bd-title>span{min-width:0;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.crm-ov-bd-title i{font-size:11px;color:var(--stage-color,#667085)}
.crm-ov-bd-title .crm-ov-exit-go{margin-left:auto;color:var(--crm-muted,#667085)}
.crm-ov-bd-stats{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;width:100%;color:var(--crm-muted,#536071);font-size:11px;font-weight:700;font-variant-numeric:tabular-nums}
.crm-ov-bd-stats>b{margin-right:auto;font-size:20px;line-height:1.1;font-weight:900;color:var(--fm-text,#101828);white-space:nowrap}
.crm-ov-bd-stats>b .is-abbr,.crm-ov-bd .fm-stage-count .is-abbr{display:none}
.crm-ov-bd-stats>span{display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.crm-ov-bd-stats i{font-size:9px;color:var(--crm-faint,#98a2b3)}
.crm-ov-bd-stats .crm-ov-bolt i{color:inherit}
.crm-ov-bd-list{flex:1 1 auto;min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:auto contain;scrollbar-width:thin;padding:0 4px 6px;border-top:1px solid var(--crm-line,#eaecf0)}
.crm-ov-bd-phase h6{margin:7px 6px 2px;font-size:9.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--crm-faint,#98a2b3)}
.crm-ov-bd-row{display:flex;align-items:center;gap:6px;width:100%;min-height:31px;padding:2px 4px;border:0;border-radius:7px;background:none;font:inherit;text-align:left;color:var(--crm-soft,#344054);cursor:pointer}
.crm-ov-bd-row:hover,.crm-ov-bd-row:focus-visible,.crm-ov-bd-row[aria-expanded="true"]{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-bd-row.is-off{opacity:.55}
.crm-ov-bd-row-text{display:flex;flex-direction:column;flex:1;min-width:0;line-height:1.25}
.crm-ov-bd-row-text>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-bd-row-text small{font-size:10.5px;color:var(--crm-muted,#667085)}
.crm-ov-bd-row-text b{font-size:11.5px;font-weight:700}
.crm-ov-bd-row-text em{margin-left:4px;font-style:normal;font-weight:800;color:var(--crm-muted,#667085)}
.crm-ov-bd-none{display:flex;align-items:center;gap:5px;margin:8px 6px;font-size:11.5px;color:var(--crm-muted,#667085)}
.crm-ov-bd-none i{font-size:10px}
.crm-ov-bd-none.is-empty{color:var(--crm-faint,#98a2b3)}
/* Outcomes: tinted, a side stripe for the top one, a compact head; an open hand-off is selected. */
.crm-ov-bd.is-outcome{flex:1 1 0;min-height:54px;border-top-width:1px;border-left:4px solid var(--stage-color);background:color-mix(in srgb,var(--stage-color) 6%,var(--fm-surface,#fff))}
.crm-ov-bd.is-won{--stage-color:#12b76a}
.crm-ov-bd.is-lost{--stage-color:var(--fm-danger,#d92d20)}
.crm-ov-bd.is-cancelled{--stage-color:#f79009}
.crm-ov-bd.is-pipeline{--stage-color:#4f46e5}
.crm-ov-bd.is-field{--stage-color:var(--fm-text-3,#667085)}
.crm-ov-bd.is-outcome .crm-ov-bd-stats>b{font-size:17px}
.crm-ov-bd.is-outcome{flex-shrink:1}
/* To the right (default) the levels keep one row and the widget scrolls sideways; below, each level has a row. */
.crm-ov-surface.crm-ov-boards.is-across{flex-wrap:nowrap}
.crm-ov-surface.crm-ov-boards.is-below>.crm-ov-bseg{flex:1 0 100%}
.crm-ov-boards-scroll{overflow-x:auto}
/* Beside: a column per run of levels, left to right; in a column the levels stand on top of each other. */
.crm-ov-surface.crm-ov-boards.is-beside{flex-wrap:nowrap}
.crm-ov-bstack{position:static;display:flex;flex-direction:column;row-gap:44px;flex:1 1 var(--bd-min);min-width:var(--bd-min)}
.crm-ov-bstack>.crm-ov-bseg{flex:0 0 auto;width:100%}
/* The mini map: the levels where they stand, and the part in view. It stands in for the scrollbar. */
.crm-ov-boards-scroll.has-mini{scrollbar-width:none}
.crm-ov-boards-scroll.has-mini::-webkit-scrollbar{display:none}
.crm-ov-mini{position:relative;flex:none;align-self:center;box-sizing:border-box;width:min(620px,100%);margin:8px auto 0;overflow:hidden;border-radius:8px;background:var(--fm-surface-2,#f2f4f7);cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none}
.crm-ov-mini[hidden]{display:none}
.crm-ov-mini:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.crm-ov-mini-lv{position:absolute;box-sizing:border-box;display:flex;align-items:center;gap:5px;padding:0 7px 3px;overflow:hidden;border-radius:5px;background:color-mix(in srgb,var(--seam-color,#667085) 14%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--seam-color,#667085) 80%,var(--fm-text,#101828));font-size:10.5px;font-weight:800;line-height:1;white-space:nowrap;pointer-events:none}
.crm-ov-mini-lv>i{font-size:9px}
.crm-ov-mini-lv>span{min-width:0;overflow:hidden;text-overflow:ellipsis;line-height:1.25}
.crm-ov-mini-lv>b{position:absolute;bottom:0;height:3px;background:var(--c,#667085)}
.crm-ov-mini-view{position:absolute;top:0;bottom:0;left:0;box-sizing:border-box;border:2px solid var(--fm-text,#344054);border-radius:7px;box-shadow:0 0 0 999px color-mix(in srgb,var(--fm-surface,#fff) 55%,transparent);cursor:grab}
.crm-ov-mini.is-dragging,.crm-ov-mini.is-dragging .crm-ov-mini-view{cursor:grabbing}
.crm-ov-boards-scroll.has-more-r{-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)}
.crm-ov-boards-scroll.has-more-l{-webkit-mask-image:linear-gradient(to right,transparent,#000 28px);mask-image:linear-gradient(to right,transparent,#000 28px)}
.crm-ov-boards-scroll.has-more-l.has-more-r{-webkit-mask-image:linear-gradient(to right,transparent,#000 28px,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to right,transparent,#000 28px,#000 calc(100% - 28px),transparent)}
/* The won stage (Signed) stands over Lost: a stage board in the won tint; the outcomes under it keep their size. */
.crm-ov-bd.is-won{border-left:4px solid var(--stage-color);background:color-mix(in srgb,var(--stage-color) 6%,var(--fm-surface,#fff))}
.crm-ov-bcol.has-won>.crm-ov-bd.is-outcome{flex:0 1 auto}
/* A hand-off or field move is its name, count and » / ×: only as tall as that. */
.crm-ov-bd.is-outcome.is-pipeline:not(.has-list),.crm-ov-bd.is-outcome.is-field:not(.has-list){flex:0 1 auto}
.crm-ov-bd-won{display:inline-flex;align-items:center;gap:4px;color:var(--stage-color)}
.crm-ov-bseg.is-slim .crm-ov-bcol.has-won>.crm-ov-bd.is-outcome{flex:0 1 34px}
/* Slim outcomes: when levels share a short widget, each outcome is one line (icon, name, count); its card has the rest. */
.crm-ov-bseg.is-slim .crm-ov-bd.is-outcome{min-height:34px;flex:1 1 34px;justify-content:center}
.crm-ov-bseg.is-slim .crm-ov-bd.is-outcome>.crm-ov-bd-list,.crm-ov-bseg.is-slim .crm-ov-bd.is-outcome .crm-ov-bd-stats>span{display:none}
.crm-ov-bseg.is-slim .crm-ov-bd.is-outcome>.crm-ov-bd-head{flex-direction:row;align-items:center;justify-content:space-between;gap:8px;padding:5px 10px}
.crm-ov-bseg.is-slim .crm-ov-bd.is-outcome .crm-ov-bd-title>span{-webkit-line-clamp:1}
.crm-ov-bseg.is-slim .crm-ov-bd.is-outcome .crm-ov-bd-stats{width:auto;flex:none}
.crm-ov-bseg.is-slim .crm-ov-bd.is-outcome .crm-ov-bd-stats>b{font-size:14px}
.crm-ov-bd.is-outcome .crm-ov-bd-list{min-height:0;border-top-color:color-mix(in srgb,var(--stage-color) 18%,transparent)}
.crm-ov-bd.is-outcome.is-selected{box-shadow:0 0 0 2px var(--stage-color)}
/* An opened pipeline's outcome that a hovered exit above stands for (and the other way round). */
.crm-ov-bd.is-echo{box-shadow:0 0 0 2px var(--stage-color),0 0 0 5px color-mix(in srgb,var(--stage-color) 22%,transparent)}
/* The end of the line: a board no arrow leaves closes on a thick right edge in its colour. */
.crm-ov-bd.is-end{border-right:4px solid var(--stage-color,#667085)}
.crm-ov-bd-cont{display:flex;align-items:center;gap:4px;margin-top:1px;font-size:11px;font-weight:600;color:var(--fm-text-muted,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.crm-ov-bd-cont i{color:var(--stage-color,#667085);font-size:10px}
.crm-ov-bd.is-outcome.is-selected .crm-ov-exit-go{color:var(--stage-color)}
/* Sources: dashed mini boards (they may be narrower than a board). */
.crm-ov-src{position:relative;z-index:1;display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;padding:6px 8px;border:1px dashed var(--crm-line-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);font:inherit;text-align:left;color:var(--crm-soft,#344054);cursor:pointer}
.crm-ov-src:hover,.crm-ov-src:focus-visible,.crm-ov-src[aria-expanded="true"]{border-color:var(--crm-muted,#667085);background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-src-title{display:flex;align-items:center;gap:5px;max-width:100%;min-width:0;font-size:11px;font-weight:800;line-height:1.2}
.crm-ov-src-title>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-src-title i{font-size:10px;color:var(--crm-muted,#667085)}
.crm-ov-src-row{display:flex;align-items:center;gap:6px;width:100%}
.crm-ov-src-row b{margin-right:auto;font-size:16px;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums}
.crm-ov-src-row b .is-abbr{display:none}
.crm-ov-src-to{font-size:10.5px;color:var(--crm-muted,#667085)}
/* An overflow row ("+3 more"): muted, dotted, a stacked icon; the lead total stays on the right. */
.crm-ov-src.is-group,.crm-ov-src.is-more{border-style:dotted;background:var(--fm-surface-2,#f9fafb)}
.crm-ov-src.is-group .crm-ov-src-title,.crm-ov-src.is-more .crm-ov-src-title{color:var(--crm-muted,#667085);font-weight:600}
.crm-ov-bseg.is-slim-src .crm-ov-src{flex-direction:row;align-items:center;gap:6px;min-height:28px;padding:3px 8px}
.crm-ov-bseg.is-slim-src .crm-ov-src-title{flex:1 1 auto}
.crm-ov-bseg.is-slim-src .crm-ov-src-row{width:auto;flex:none}
.crm-ov-bseg.is-slim-src .crm-ov-src-row b{font-size:13px;margin-right:0}
.crm-ov-bseg.is-slim-src .crm-ov-src-row .crm-ov-bolt,.crm-ov-bseg.is-slim-src .crm-ov-src-to{display:none}
/* The routed arrows: a colour per destination, by hand dashed and lighter; hovering a board brings its own forward. */
.crm-ov-bedge{fill:none;stroke-width:1.6;transition:opacity .16s ease-out}
.crm-ov-bedge.is-order{opacity:.7}
.crm-ov-bedge.is-manual{stroke-dasharray:3 3;opacity:.5}
.crm-ov-bedge.is-carry{stroke-dasharray:5 4}
/* An arrow's wide, invisible twin: a click on it opens what makes the arrow (docs/architecture/crm-overview.md, "Arrows"). */
.crm-ov-bhit{fill:none;stroke:transparent;stroke-width:18;pointer-events:stroke;cursor:pointer}
.crm-ov-arrows.has-arrow>.crm-ov-bedge,.crm-ov-arrows.has-arrow>.crm-ov-bhead{opacity:.18}
.crm-ov-pin{position:absolute;width:1px;height:1px;pointer-events:none}
.crm-ov-arrowpop{padding:6px;border-radius:12px;background:var(--fm-surface,#fff);box-shadow:0 12px 32px rgba(16,24,40,.18),0 0 0 1px var(--fm-border,#eaecf0);transform-origin:top center;animation:crm-ov-drop .18s cubic-bezier(.2,.8,.2,1)}
.crm-ov-arrowpop h4{display:flex;align-items:center;gap:6px;margin:4px 6px 6px;font-size:12px;font-weight:600;color:var(--crm-soft,#475467)}
.crm-ov-arrowpop h4 i{color:var(--stage-color,#667085)}
.crm-ov-arrowpop ul{list-style:none;margin:0;padding:0;display:grid;gap:2px}
.crm-ov-arrowpop li>button,.crm-ov-arrowpop li>span{display:flex;align-items:flex-start;gap:8px;width:100%;padding:6px;border:0;border-radius:8px;background:none;font:inherit;font-size:13px;text-align:left;color:var(--fm-text,#101828)}
.crm-ov-arrowpop li>button{cursor:pointer}
.crm-ov-arrowpop li>button:hover,.crm-ov-arrowpop li>button:focus-visible{background:var(--fm-surface-2,#f2f4f7);outline:none}
.crm-ov-arrowpop li small{display:block;color:var(--crm-faint,#667085);font-size:12px}
.crm-ov-arrowpop li{opacity:0;animation:crm-ov-drop-item .2s ease-out forwards;animation-delay:calc(var(--i,0) * 30ms + 40ms)}
.crm-ov-arrowpop .crm-ov-arrow-step>i{margin-top:3px;color:var(--crm-faint,#667085)}
@keyframes crm-ov-drop{from{opacity:0;transform:translateY(-6px) scale(.97)}to{opacity:1;transform:none}}
@keyframes crm-ov-drop-item{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}
/* What an opened arrow stands for, lit on its boards. */
.crm-ov-bd-row.is-lit,.crm-ov-outs>li.is-lit{background:color-mix(in srgb,var(--stage-color,#d93025) 14%,transparent);box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--stage-color,#d93025) 55%,transparent);animation:crm-ov-lit .9s ease-out}
@keyframes crm-ov-lit{0%{box-shadow:inset 0 0 0 1.5px var(--stage-color,#d93025),0 0 0 6px color-mix(in srgb,var(--stage-color,#d93025) 25%,transparent)}100%{box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--stage-color,#d93025) 55%,transparent),0 0 0 0 transparent}}
.crm-ov-bd-outn{display:inline-flex;align-items:center;gap:3px;margin-left:auto;padding:0 5px;border-radius:9px;background:var(--fm-surface-2,#f2f4f7);font-size:11px;color:var(--crm-faint,#667085)}
.crm-ov-outs{list-style:none;margin:-2px 0 4px 22px;padding:0;display:grid;gap:1px}
.crm-ov-outs>li{display:flex;align-items:flex-start;gap:6px;padding:3px 6px;border-radius:7px;font-size:12px;color:var(--crm-soft,#344054)}
.crm-ov-outs>li>i{margin-top:3px;font-size:10px;color:var(--crm-faint,#98a2b3)}
.crm-ov-outs small{display:block;color:var(--crm-faint,#667085)}
@media (prefers-reduced-motion:reduce){.crm-ov-arrowpop,.crm-ov-arrowpop li,.crm-ov-bd-row.is-lit,.crm-ov-outs>li.is-lit{animation:none;opacity:1}}
.crm-ov-bhead{transition:opacity .16s ease-out}
.crm-ov-arrows.has-hot>:not(.is-hot){opacity:.12}
.crm-ov-hot>.crm-ov-bedge{opacity:1;stroke-width:2.2}
.crm-ov-hot>.crm-ov-bedge.is-manual{opacity:.9}
.crm-ov-boards.is-moving>.crm-ov-arrows{visibility:hidden}
/* The legend (the widget's ⋯ menu). Drawn in the popover layer: no ancestor styles. */
.crm-ov-legend{padding:12px 14px;background:var(--fm-surface,#fff);border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:12px;box-shadow:0 16px 40px rgba(16,24,40,.18);font-size:12px;color:var(--fm-text,#344054)}
.crm-ov-legend h5{margin:0 0 10px;font-size:13px;font-weight:900;color:var(--fm-text,#101828)}
.crm-ov-legend-lines{margin-top:12px}
.crm-ov-legend-lines h6{margin:0 0 6px;font-size:11px;font-weight:800;color:var(--crm-muted,#667085);text-transform:uppercase;letter-spacing:.03em}
.crm-ov-legend-lines ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:5px}
.crm-ov-legend-lines li{display:flex;align-items:center;gap:8px}
@media (prefers-reduced-motion:reduce){.crm-ov-bd,.crm-ov-bedge,.crm-ov-bhead{transition:none}}
/* The phone layout (widget narrower than 560 px): one column down the page, arrows top to bottom. */
.crm-ov-phone{position:relative;display:flex;flex-direction:column;gap:28px;padding:2px 12px 8px}
.crm-ov-plevel{display:flex;flex-direction:column;gap:28px;position:relative;z-index:1}
.crm-ov-prow{display:grid;grid-template-columns:repeat(var(--n,1),minmax(0,1fr));gap:8px;align-items:start;position:relative}
/* Edit mode on a phone: no hover, so the +s are always shown, at the row's edges clear of the arrows (which leave
   from the boards' middles). Insert sits in the gap above a stage row at the right; parallel under a stage at its left. */
.crm-ov-pins,.crm-ov-ppar{position:absolute;z-index:3;width:28px;height:28px;display:flex;align-items:center;justify-content:center;border:0;padding:0;background:none;cursor:copy;--ov-accent:var(--primary-readable,var(--primary,#d93025))}
.crm-ov-pins{top:-14px;right:2px;transform:translateY(-50%)}
.crm-ov-ppar{bottom:-14px;transform:translateY(50%)}
.crm-ov-pins>span,.crm-ov-ppar>span{width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border-radius:99px;background:var(--ov-accent);color:var(--on-primary,#fff);font-size:10px;box-shadow:0 0 0 2px var(--fm-surface,#fff),0 0 0 3px rgba(16,24,40,.1)}
.crm-ov-ppar>span{background:var(--fm-surface,#fff);color:var(--ov-accent);box-shadow:0 0 0 1.5px var(--ov-accent)}
.crm-ov-phone .crm-ov-bd{flex:none;min-height:0;min-width:0}
.crm-ov-phone .crm-ov-bd.is-thin .crm-ov-bd-list{display:none}
.crm-ov-phone .crm-ov-bd.is-thin .crm-ov-bd-head,.crm-ov-phone .crm-ov-bd.is-outcome .crm-ov-bd-head{padding:6px 8px}
.crm-ov-phone .crm-ov-bd-title{white-space:normal;overflow-wrap:break-word}
.crm-ov-phone .crm-ov-prow[style*="--n:3"] .crm-ov-bd.is-outcome .crm-ov-bd-head{padding:6px 5px 6px 7px}
.crm-ov-phone .crm-ov-prow[style*="--n:3"] .crm-ov-bd.is-outcome .crm-ov-bd-title{font-size:11px;gap:4px}
.crm-ov-phone .crm-ov-bd-title>span{display:block;-webkit-line-clamp:unset;line-clamp:unset;overflow:visible;max-height:none}
.crm-ov-phone>.crm-ov-arrows{position:absolute;left:0;top:0;pointer-events:none;overflow:visible;z-index:0}
.crm-ov-pline{fill:none;stroke-width:1.6;stroke-linecap:round}
.crm-ov-pline.is-manual,.crm-ov-pline.is-carry{stroke-dasharray:4 4}
/* The seam between two levels: a line across the page (never down it), its label above it at the left, over the lines.
   10 px more room on each side than between rows, so the divide between two pipelines reads as one (GP-672). */
.crm-ov-phone>.crm-ov-seam{position:relative;z-index:1;top:auto;bottom:auto;left:auto;right:auto;width:auto;height:1px;margin:10px 0}
.crm-ov-phone>.crm-ov-seam .crm-ov-seam-label{padding-right:6px;background:var(--fm-surface,#fff)}
/* A lead source placed in a stage's row: a source board (dashed all round), as tall as a thin board. */
.crm-ov-phone .crm-ov-prow>.crm-ov-src{min-height:58px;justify-content:center;padding:6px 8px}
.crm-ov-phone .crm-ov-prow>.crm-ov-src .crm-ov-src-title{font-size:12.5px}
.crm-ov-phone .crm-ov-prow>.crm-ov-src .crm-ov-src-title>span{white-space:normal;overflow-wrap:break-word}
.crm-ov-psrc{border:1px dashed var(--crm-line-strong,#d0d5dd);border-radius:12px;padding:8px 10px;background:var(--fm-surface,#fff)}
.crm-ov-psrc b .is-abbr{display:none}
.crm-ov-psrc ul{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:2px 14px}
/* A bundle sharing its row (beside a stage or another bundle): one column, names may wrap. */
.crm-ov-psrc.is-narrow{padding:6px 8px;min-width:0}
.crm-ov-psrc.is-narrow ul{grid-template-columns:minmax(0,1fr)}
.crm-ov-psrc.is-narrow li button{font-size:12.5px;gap:5px}
.crm-ov-psrc li button{display:flex;align-items:center;gap:6px;width:100%;border:0;background:none;font:inherit;font-size:13px;padding:4px 0;color:var(--fm-text,#101828);cursor:pointer;text-align:left;min-height:32px}
.crm-ov-psrc li button>i{color:var(--crm-muted,#667085);font-size:11px;width:14px}
.crm-ov-psrc li button>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ov-psrc li button>b{font-variant-numeric:tabular-nums}
/* Edit mode (docs/architecture/crm-overview.md "Editing a pipeline"): the dashboard's insertion look, on the boards. */
.crm-ov-boards.is-editing .crm-ov-bcol{position:relative}
.crm-ov-gap{position:absolute;top:0;bottom:0;right:100%;width:var(--gap-w,44px);z-index:3;display:flex;align-items:center;justify-content:center;border:0;padding:0;background:none;cursor:copy;--ov-accent:var(--primary-readable,var(--primary,#d93025))}
.crm-ov-gap::before{content:"";position:absolute;width:3px;top:6px;bottom:6px;left:calc(50% - 1.5px);border-radius:3px;background:var(--ov-accent);opacity:0;transform:scaleY(.2);transition:opacity .14s ease-out,transform .18s cubic-bezier(.2,.8,.2,1)}
.crm-ov-gap>span,.crm-ov-par>button>span{position:relative;z-index:1;width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;border-radius:99px;background:var(--ov-accent);color:var(--on-primary,#fff);font-size:11px;box-shadow:0 0 0 2px var(--fm-surface,#fff),0 0 0 3px rgba(16,24,40,.1);opacity:0;transform:scale(.6);transition:opacity .14s ease-out,transform .18s cubic-bezier(.2,.8,.2,1)}
.crm-ov-gap:hover::before,.crm-ov-gap:focus-visible::before{opacity:1;transform:none}
.crm-ov-gap:hover>span,.crm-ov-gap:focus-visible>span{opacity:1;transform:none}
.crm-ov-gap:focus-visible,.crm-ov-par>button:focus-visible{outline:none}
.crm-ov-par{flex:none;height:0;margin-top:-8px;position:relative;z-index:3;--ov-accent:var(--primary-readable,var(--primary,#d93025))}
.crm-ov-par>button{position:absolute;left:8px;right:8px;top:-4px;height:16px;display:flex;align-items:center;justify-content:center;border:0;padding:0;background:none;cursor:copy}
.crm-ov-par>button::before{content:"";position:absolute;height:3px;left:0;right:0;top:calc(50% - 1.5px);border-radius:3px;background:var(--ov-accent);opacity:0;transform:scaleX(.2);transition:opacity .14s ease-out,transform .18s cubic-bezier(.2,.8,.2,1)}
.crm-ov-bcol:hover>.crm-ov-par>button>span{opacity:.55;transform:scale(.85)}
.crm-ov-par>button:hover::before,.crm-ov-par>button:focus-visible::before{opacity:1;transform:none}
.crm-ov-par>button:hover>span,.crm-ov-par>button:focus-visible>span{opacity:1;transform:none}
/* A stage's header is the shared stage board header (FirstMateStageBoard.headHtml): the board's own tint shows through it. */
.crm-ov-bd>.crm-ov-bd-head.fm-stage-head{display:block;width:auto;cursor:default;background:none}
.crm-ov-bd>.fm-stage-head .crm-ov-bd-stats{margin-top:2px}
.crm-ov-bd>.fm-stage-head .crm-ov-bd-name{width:100%;font-size:12px}
.crm-ov-phone .crm-ov-bd>.fm-stage-head .fm-stage-name>span{white-space:normal;overflow-wrap:anywhere}
.crm-ov-bd-name{flex:1;min-width:0;font:inherit;font-weight:900;color:inherit;border:1px solid transparent;border-radius:6px;padding:1px 4px;margin:-2px -5px;background:none}
.crm-ov-bd-name:focus{outline:none;border-color:var(--primary-readable,var(--primary,#d93025));background:var(--fm-surface,#fff)}
/* Add an automation (GP-736): a faint line with a + under a stage's automations, for whoever may edit the pipeline, edit
   mode or not. Hover and focus bring it forward and name it; in a board's popover (a tray on a phone) it is always named. */
.crm-ov-bd-list .crm-ov-addauto{display:flex;align-items:center;gap:7px;width:100%;min-height:24px;margin:2px 0 0;padding:2px 6px;border:0;border-radius:7px;background:none;font:inherit;font-size:11px;font-weight:700;color:var(--crm-faint,#98a2b3);cursor:pointer}
.crm-ov-addauto::before,.crm-ov-addauto::after{content:"";flex:1;height:1px;background:var(--crm-line-strong,#d0d5dd);opacity:.7}
.crm-ov-addauto i{font-size:10px}
.crm-ov-addauto span{display:none;white-space:nowrap}
.crm-ov-addauto:hover span,.crm-ov-addauto:focus-visible span,.crm-ov-pop .crm-ov-addauto span{display:inline}
.crm-ov-addauto:hover,.crm-ov-addauto:focus-visible{background:var(--crm-hover,#f2f4f7);color:var(--primary-readable,var(--primary,#d93025));outline:none}
.crm-ov-addauto:hover::before,.crm-ov-addauto:hover::after,.crm-ov-addauto:focus-visible::before,.crm-ov-addauto:focus-visible::after{background:currentColor;opacity:.45}
.crm-ov-phone .crm-ov-addauto,.crm-ov-pop .crm-ov-addauto{min-height:34px}
/* The placeholder board and a board's edit state (Jack, 2026-12-15): dashed in the pipeline's colour, the name typed on
   it; the question, saving and an error sit under the name, never in a dialog. */
.crm-ov-bd.is-draft{border-style:dashed;border-top-style:solid;border-color:var(--stage-color,#667085);background:color-mix(in srgb,var(--stage-color,#667085) 5%,var(--fm-surface,#fff));flex:0 0 auto}
.crm-ov-bd.is-draft .crm-ov-bd-name::placeholder{color:var(--crm-faint,#98a2b3);font-weight:700}
.crm-ov-bd.is-pending{opacity:.72;transition:opacity .16s ease-out}
.crm-ov-bd.is-pending .crm-ov-bd-name{pointer-events:none}
.crm-ov-swatches{display:flex;gap:5px;margin-top:6px}
.crm-ov-swatch{width:14px;height:14px;padding:0;border-radius:99px;border:0;background:var(--sw,#667085);cursor:pointer;box-shadow:0 0 0 1px rgba(16,24,40,.12)}
.crm-ov-swatch.is-on{box-shadow:0 0 0 2px var(--fm-surface,#fff),0 0 0 3.5px var(--sw,#667085)}
.crm-ov-swatch:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:2px}
.crm-ov-bd-state{display:flex;flex-direction:column;gap:6px;padding:0 10px 10px;font-size:12px;color:var(--crm-muted,#667085)}
.crm-ov-bd-state.is-pending{flex-direction:row;align-items:center;gap:6px}
.crm-ov-bd-state p{margin:0;line-height:1.35}
.crm-ov-bd-state.is-ask p{color:var(--fm-text,#101828);font-weight:700}
.crm-ov-bd-state.is-error p{color:var(--fm-danger,#d92d20);font-weight:700}
.crm-ov-bd-state>div{display:flex;flex-wrap:wrap;gap:6px}
.crm-ov-bd-state button{font:inherit;font-size:11.5px;font-weight:700;padding:4px 9px;border-radius:7px;border:1px solid var(--crm-line-strong,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text,#101828);cursor:pointer}
.crm-ov-bd-state button.is-primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.crm-ov-bd-state button:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:1px}
.crm-ov-pipeline .crm-ov-bd.is-pending{transition:none}
.crm-ov-ask{position:absolute;z-index:30;display:flex;flex-direction:column;gap:10px;padding:12px;font-size:12.5px;color:var(--fm-text,#101828);background:var(--fm-surface,#fff);border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:12px;box-shadow:0 16px 40px rgba(16,24,40,.18);animation:crm-ov-fade-in .15s ease-out both}
.crm-ov-ask h4{margin:0;font-size:13px;font-weight:800}
.crm-ov-boards.is-editing .crm-ov-bd-head,.crm-ov-boards.is-editing .fm-stage-head,.crm-ov-boards.is-editing .crm-ov-src{touch-action:pan-y}
.crm-ov-ghost{box-shadow:0 18px 40px rgba(16,24,40,.25);transform-origin:center;opacity:.96;cursor:grabbing;transition:none}
.crm-ov-bd.is-drag-src,.crm-ov-src.is-drag-src{opacity:.35;outline:2px dashed var(--stage-color,var(--primary,#d93025));outline-offset:2px}
.is-dragging-board,.is-dragging-board *{cursor:grabbing!important;user-select:none}
.crm-ov-hist{max-height:min(460px,62vh);overflow:auto;margin:0 -4px;padding:0 4px}
.crm-ov-hist ol{margin:0;padding:0;list-style:none;display:flex;flex-direction:column}
.crm-ov-hist-row{padding:8px 2px;border-top:1px solid var(--crm-line,#eaecf0)}
.crm-ov-hist-row:first-child{border-top:0}
.crm-ov-hist-head{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px}
.crm-ov-hist-head b{font-weight:800}
.crm-ov-hist-head span{color:var(--crm-muted,#667085);font-size:11.5px}
.crm-ov-hist-head em,.crm-ov-hist-head button{margin-left:auto}
.crm-ov-hist-head em{font-style:normal;font-size:11px;font-weight:800;padding:1px 7px;border-radius:999px;color:var(--on-primary,#fff);background:var(--primary,#d93025)}
.crm-ov-hist-head button,.crm-ov-hist-older{height:26px;padding:0 9px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:7px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:12px;font-weight:700;cursor:pointer}
.crm-ov-hist-head button:hover,.crm-ov-hist-older:hover{background:var(--crm-hover,#f2f4f7)}
.crm-ov-hist .crm-ov-hist-row ul{margin:4px 0 0;padding-left:16px;color:var(--crm-muted,#536071);font-size:12px;max-height:none}
.crm-ov-hist-older{margin:8px auto 2px;display:block}
.crm-ov-hist-tabs{display:flex;flex-wrap:wrap;gap:4px}
.crm-ov-hist-tabs button{height:26px;padding:0 9px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:999px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:12px;font-weight:700;cursor:pointer}
.crm-ov-hist-tabs button[aria-selected="true"]{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025))}
.crm-ov-ask [data-ov-rm-body]{display:flex;flex-direction:column;gap:8px;max-height:min(440px,60vh);overflow:auto}
.crm-ov-rm-sec{margin:0;padding:8px 10px;border:1px solid var(--crm-line,#eaecf0);border-left:3px solid var(--fm-warning,#f79009);border-radius:9px;display:flex;flex-direction:column;gap:4px}
.crm-ov-rm-sec.is-done{border-left-color:var(--fm-success,#12b76a)}
.crm-ov-rm-sec legend{padding:0 4px;margin-left:-4px;font-weight:800;font-size:12px;color:var(--fm-text,#101828)}
.crm-ov-rm-opt{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:2px 0;cursor:pointer}
.crm-ov-rm-opt select,.crm-ov-rm-pick select,.crm-ov-rm-opt input[type=text]{flex:1 1 140px;min-width:0;height:28px;font:inherit;font-size:12px;padding:0 6px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:7px;background:var(--fm-surface,#fff);color:inherit}
.crm-ov-rm-names,.crm-ov-rm-note{margin:0;font-size:11.5px;color:var(--crm-muted,#667085)}
.crm-ov-rm-picks{flex-basis:100%;display:flex;flex-direction:column;gap:4px;padding-left:22px}
.crm-ov-rm-pick{display:flex;align-items:center;gap:6px;font-weight:700}
.crm-ov-rm-pick span{font-weight:500;color:var(--crm-muted,#667085)}
.crm-ov-rm-warn{padding:8px 10px;border-radius:9px;background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning-text,#93370d);display:flex;flex-direction:column;gap:4px}
.crm-ov-rm-warn p{margin:0;color:inherit}
.crm-ov-rm-warn i{margin-right:6px}
.crm-ov-toast{position:fixed;z-index:2147483000;left:50%;bottom:24px;transform:translateX(-50%);display:flex;align-items:center;gap:12px;max-width:min(520px,calc(100vw - 24px));padding:9px 10px 9px 14px;font-size:13px;font-weight:600;color:var(--fm-surface,#fff);background:var(--fm-text,#101828);border-radius:10px;box-shadow:0 12px 32px rgba(16,24,40,.28);animation:crm-ov-toast-in .15s ease-out both}
@keyframes crm-ov-toast-in{from{opacity:0}to{opacity:1}}
@media (prefers-reduced-motion:reduce){.crm-ov-toast{animation:none}}
.crm-ov-toast button{flex:none;height:28px;padding:0 10px;border:0;border-radius:7px;font:inherit;font-weight:800;color:inherit;background:rgba(255,255,255,.16);cursor:pointer}
.crm-ov-toast button:hover,.crm-ov-toast button:focus-visible{background:rgba(255,255,255,.26);outline:none}
/* A board's popover (a click on a stage, outcome or source board). */
.crm-ov-pop{display:flex;flex-direction:column;max-height:min(560px,80vh);font-size:12.5px;color:var(--fm-text,#101828);background:var(--fm-surface,#fff);border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:12px;box-shadow:0 16px 40px rgba(16,24,40,.18);overflow:hidden;animation:crm-ov-fade-in .15s ease-out both}
.crm-ov-pop-head{flex:none;display:flex;align-items:flex-start;gap:9px;padding:11px 12px 9px;border-top:3px solid var(--stage-color,#667085);border-bottom:1px solid var(--crm-line,#eaecf0)}
.crm-ov-pop-head>i{margin-top:2px;font-size:13px;color:var(--stage-color,#667085)}
.crm-ov-pop-head h4{margin:0;font-size:13.5px;font-weight:900;line-height:1.25}
.crm-ov-pop-head p{margin:2px 0 0;color:var(--crm-muted,#667085);font-size:11.5px;font-weight:700}
.crm-ov-pop-body{flex:1 1 auto;min-height:0;overflow:auto;padding:8px 10px 10px;display:flex;flex-direction:column;gap:6px}
.crm-ov-pop-body.crm-ov-bd-list{max-height:none}
.crm-ov-pop-body h6{margin:4px 2px 0;font-size:10px;font-weight:900;letter-spacing:.04em;text-transform:uppercase;color:var(--crm-faint,#98a2b3)}
.crm-ov-pop-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px}
.crm-ov-pop-list li{display:flex;align-items:center;gap:7px;padding:4px 2px;font-weight:700}
.crm-ov-pop-list li small{margin-left:auto;color:var(--crm-muted,#667085);font-weight:600}
.crm-ov-pop-list li>i{font-size:10px;color:var(--crm-faint,#98a2b3)}
.crm-ov-pop-member{display:flex;align-items:center;gap:7px;width:100%;margin:-4px -2px;padding:4px 6px;border:0;border-radius:6px;background:none;font:inherit;color:inherit;text-align:left;cursor:pointer}
.crm-ov-pop-member:hover,.crm-ov-pop-member:focus-visible{background:var(--fm-surface-2,#f2f4f7)}
.crm-ov-pop-member small{margin-left:auto;color:var(--crm-muted,#667085);font-weight:600}
.crm-ov-pop-member i{font-size:10px;color:var(--crm-faint,#98a2b3)}
.crm-ov-pop-back{display:inline-flex;align-items:center;gap:6px;margin:0 0 6px;padding:2px 0;border:0;background:none;font:inherit;font-weight:700;color:var(--primary-readable,#1570ef);cursor:pointer}
.crm-ov-pop-dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--stage-color,#667085)}
.crm-ov-pop-note{margin:2px;color:var(--crm-muted,#536071);line-height:1.4}
.crm-ov-pop-note>i{margin-right:5px;font-size:10px}
.crm-ov-pop-foot{flex:none;display:flex;flex-wrap:wrap;gap:6px;padding:8px 10px;border-top:1px solid var(--crm-line,#eaecf0)}
.crm-ov-pop-foot button{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-weight:700;cursor:pointer}
.crm-ov-pop-foot button:hover,.crm-ov-pop-foot button:focus-visible{background:var(--crm-hover,#f2f4f7);outline:none}
.crm-ov-pop-foot i{font-size:11px;color:var(--primary-readable,var(--primary,#d93025))}
.crm-ov-pop.fmd-tray{max-height:80vh;border-radius:14px 14px 0 0}
.crm-ov-bd.is-open,.crm-ov-src.is-open{box-shadow:0 0 0 2px var(--stage-color,var(--primary,#d93025))}
.crm-ov-bd[data-ov-stage],.crm-ov-bd[data-ov-outcome]{cursor:pointer}
.crm-ov-ask p{margin:0;color:var(--crm-muted,#667085);line-height:1.4}
.crm-ov-ask ul{margin:0;padding-left:16px;color:var(--crm-muted,#667085);max-height:120px;overflow:auto}
.crm-ov-ask input{font:inherit;padding:6px 8px;border:1px solid var(--crm-line-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:inherit}
.crm-ov-ask input:focus{outline:none;border-color:var(--primary-readable,var(--primary,#d93025))}
.crm-ov-ask label{display:flex;gap:8px;align-items:flex-start;cursor:pointer}
.crm-ov-ask-actions{display:flex;justify-content:flex-end;gap:8px}
.crm-ov-ask-actions button{font:inherit;font-weight:700;padding:6px 12px;border-radius:8px;border:1px solid var(--crm-line-strong,#d0d5dd);background:var(--fm-surface,#fff);color:inherit;cursor:pointer}
.crm-ov-ask-actions button.is-primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.crm-ov-ask-actions button.is-danger{background:var(--fm-danger,#d92d20);border-color:var(--fm-danger,#d92d20);color:#fff}
.crm-ov-ask-err{color:var(--fm-danger,#d92d20)!important}
@media (prefers-reduced-motion:reduce){.crm-ov-gap::before,.crm-ov-gap>span,.crm-ov-par>button::before,.crm-ov-par>button>span{transition:none}}

/* The hover / tap card */
.crm-ov-card-dim{margin:6px 0 0;color:var(--crm-muted,#667085);font-size:12px}
.crm-ov-automations ul{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}
.crm-ov-auto{display:flex;gap:8px;align-items:flex-start}
.crm-ov-auto>i{width:14px;margin-top:2px;text-align:center;color:var(--crm-muted,#667085);font-size:11px}
.crm-ov-auto>span{display:flex;flex-direction:column;min-width:0}
.crm-ov-auto small{color:var(--crm-muted,#667085);font-size:11.5px;line-height:1.35}
.crm-ov-move{color:var(--crm-accent-ink,#d93025)!important}

/* Summary */
.crm-ov-summary{container-type:inline-size;container-name:crm-ov-sum}
/* Given more height than they need, the tiles grow (to 120 px each) and the rest is shared above and below them, never
   left empty under them. */
.crm-ov-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));grid-auto-rows:minmax(auto,120px);gap:8px;align-content:safe center;height:100%}
.crm-ov-stat{display:flex;align-items:center;gap:10px;padding:7px 10px;border:1px solid var(--crm-line,#eaecf0);border-radius:12px;min-width:0}
.crm-ov-stat-icon{width:32px;height:32px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:9px;background:var(--fm-surface-muted,#f2f4f7);color:var(--crm-muted,#667085)}
.crm-ov-stat.is-won .crm-ov-stat-icon{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}
.crm-ov-stat.is-lost .crm-ov-stat-icon{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
.crm-ov-stat-text{display:flex;flex-direction:column;min-width:0}
.crm-ov-stat-text b{font-size:18px;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.crm-ov-stat-text small{color:var(--crm-muted,#667085);font-size:11.5px;font-weight:700;line-height:1.25}
/* Compact (chosen by the widget when the tiles do not fit its height): number over label, no icon box. */
.crm-ov-stats.is-compact{grid-template-columns:repeat(var(--cols,6),minmax(0,1fr));gap:6px}
.crm-ov-stats.is-compact .crm-ov-stat{padding:5px 8px;gap:0}
.crm-ov-stats.is-compact .crm-ov-stat-icon{display:none}
.crm-ov-stats.is-compact .crm-ov-stat-text b{font-size:16px;line-height:1.2}
.crm-ov-stats.is-compact .crm-ov-stat-text small{font-size:11px;line-height:1.2;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:2.4em;hyphens:auto;overflow-wrap:break-word}
.crm-ov-stat-text .is-short,.crm-ov-stats.is-compact .crm-ov-stat-text .is-full{display:none}
.crm-ov-stats.is-compact .crm-ov-stat-text .is-short{display:inline}
.fmd-tile:not(.is-grow) .crm-ov-stats,.fmd:not(.is-fill) .crm-ov-stats{height:auto;grid-auto-rows:auto}
/* Up to five numbers across the page stay on one line. */
@container crm-ov-sum (min-width:480px){.fmd-tile:not(.is-grow) .crm-ov-stats:not(:has(>:nth-child(6))){grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}}
@container crm-ov-sum (max-width:719px){.fmd-tile:not(.is-grow) .crm-ov-stats .crm-ov-stat-icon{display:none}}
@container crm-ov-sum (max-width:420px){.crm-ov-stats:not(.is-compact)>.crm-ov-stat:last-child:nth-child(odd){grid-column:1/-1}}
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
    if (pool()?.has('schedule') || schedulePending) return schedulePending || Promise.resolve();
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
  /**
   * A change to a pipeline's stages (`{op: insert_after|insert_before|add_parallel|rename|remove, stage_id,
   * expected_revision, title?, apply_to_instances: none|open}`; docs/architecture/crm-overview.md "Editing stages from
   * the map"). stageLeads: the leads already running it (`open`), for "Also apply to the N leads…".
   */
  const pipelinePath = (orgId, templateId) => `/crm/organizations/${encodeURIComponent(orgId)}/pipelines/${encodeURIComponent(templateId)}`;
  function stageWrite(orgId, templateId, body){ return request(`${pipelinePath(orgId, templateId)}/stages`, { method: 'POST', body }); }
  function stageLeads(orgId, templateId){ return request(`${pipelinePath(orgId, templateId)}/instances?count_only=1`); }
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
   * contract's rule), so columns run left to right. Only the layout: an arrow is drawn only where the map says
   * something moves a lead (docs/architecture/crm-overview.md, "Arrows come from what moves a lead").
   */
  function withOrder(p){
    const stages = arr(p.stages);
    if (stages.length > 1 && new Set(stages.map((s) => Number(s.column) || 0)).size === 1 && !stages.some((s) => arr(s.depends_on).length)) return { ...p, stages: stages.map((s, i) => ({ ...s, column: i })) };
    return p;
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
  /** "1 automation", "3 automations". */
  function autoCount(L, n){ return Number(n) === 1 ? L('ov_automation_one', '1 automation') : L('ov_automation_count', '{n} automations', { n: Number(n) }); }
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

  // ---- Popover bounds -----------------------------------------------------------------------------------------------
  /** Where a card or menu may be drawn: the CRM's content (below its header), then the same columns up to the top of
   * its main column (over the header). Never the portal's side bar, a docked assistant (drawn over the main column's
   * left, the content inset beside it), the CRM's rail or its record drawer. The window when the overview is hosted
   * elsewhere. */
  const boundsOf = (el) => {
    const content = el.closest('.crm-content'), main = content?.closest('.crm-main');
    if (!content || !main) return [];
    return [content, () => { const c = content.getBoundingClientRect(), m = main.getBoundingClientRect(); return { left: c.left, right: c.right, top: m.top, bottom: c.bottom }; }];
  };


  /** The pipeline boards' legend (its ⋯ menu): the automation marks, then what the arrows mean. */
  let legendPop = null;
  function openLegend(anchor, ctx){
    legendPop?.close();
    const L = ctx?.L || ((_k, f) => f), esc = escHtml, el = document.createElement('div');
    el.className = 'crm-ov-legend'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', L('ov_legend', 'Legend'));
    const line = (dash, color, label) => `<li><svg width="36" height="10" aria-hidden="true"><path d="M1,5 H28" style="fill:none;stroke:${color};stroke-width:1.6${dash ? ';stroke-dasharray:3 3' : ''}"/><path d="M28,1 L35,5 L28,9 Z" style="fill:${color}"/></svg><span>${esc(label)}</span></li>`;
    window.FirstMateAutomationMarks?.ensureStyles();
    el.innerHTML = `<h5>${esc(L('ov_legend', 'Legend'))}</h5>${window.FirstMateAutomationMarks?.legendHtml(L) || ''}<section class="crm-ov-legend-lines"><h6>${esc(L('ov_legend_arrows', 'Arrows'))}</h6><ul>${line(false, '#475467', L('ov_legend_auto', 'An automation moves leads'))}${line(true, '#98a2b3', L('ov_legend_manual', 'Moved by hand'))}${line(false, '#12b76a', L('ov_legend_color', 'Coloured by where it goes'))}</ul></section>`;
    const opened = legendPop = window.FirstMateDashboard.popover(anchor, el, { width: 380, placement: 'below', align: 'end', bounds: boundsOf(anchor), onClose: () => { if (legendPop === opened) legendPop = null; } });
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
    host.classList.add('crm-ov-pipeline');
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
      const p0 = current(); if (!p0) return [];
      const p = withDraft(p0, 0);
      const out = [{ p, x: null, prefix: '' }];
      const seen = new Set([text(p.template_id)].filter(Boolean));
      for (let k = 0; k < chain.length; k++) {
        const from = out[k].p, x = exitsOf(from).find((e) => e.key === chain[k]);
        const q = x && targetOf(from, x, seen);
        if (!q) break;
        seen.add(text(q.template_id));
        out.push({ p: withDraft(q, k + 1), x, prefix: PRE(k + 1) });
      }
      return out;
    }
    /** The template ids of levels 0..k: an exit at level k to one of these has no expand. */
    const seenUpTo = (lv, k) => new Set(lv.slice(0, k + 1).map((l) => text(l.p.template_id)).filter(Boolean));
    /** Which pipeline a stage belongs to. */
    const ownerOf = (id) => levels().find((l) => stageById(l.p, id))?.p || null;


    /** A count, with its abbreviation ("1.2k") for a tile too narrow for it. */
    const abbr = (n) => n < 1000 ? n.toLocaleString() : n < 1e4 ? `${(Math.floor(n / 100) / 10).toString()}k` : n < 1e6 ? `${Math.floor(n / 1000)}k` : `${(Math.floor(n / 1e5) / 10).toString()}M`;
    const countHtml = (value, blankZero) => { const n = Number(value) || 0; if (blankZero && !n) return ''; return `<span class="is-full">${escHtml(n.toLocaleString())}</span><span class="is-abbr" aria-hidden="true">${escHtml(abbr(n))}</span>`; };
    const bolt = (n, cls = 'crm-ov-bolt') => Number(n) ? `<span class="${cls}" title="${escHtml(autoCount(ctx.L, Number(n)))}"><i class="fas fa-bolt" aria-hidden="true"></i>${Number(n)}</span>` : '';
    function columnsOf(p){
      const cols = new Map();
      for (const s of arr(p.stages)) { const c = Number.isFinite(Number(s.column)) ? Number(s.column) : 0; cols.set(c, [...(cols.get(c) || []), s]); }
      // In a column, the stages of one parallel_group (same column, same predecessors) stay together, in the map's order.
      const together = (stages) => { const first = new Map(); stages.forEach((s, i) => { const g = text(s.parallel_group) || `#${i}`; if (!first.has(g)) first.set(g, i); }); return stages.map((s, i) => [first.get(text(s.parallel_group) || `#${i}`), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]); };
      return [...cols.entries()].sort((a, b) => a[0] - b[0]).map(([, stages]) => together(stages));
    }
    /** The entry box (new leads before any stage; a field's "not set"): shown when it has rows, automations or an edge out. */
    const hasEntry = (p) => !!p.entry && (Number(p.entry.count) > 0 || Number(p.entry.automations) > 0 || arr(p.edges).some((e) => !text(e.from)));
    const entryChip = (p) => Number(p.entry?.automations) ? `<span class="crm-ov-chip" title="${escHtml(autoCount(ctx.L, p.entry.automations))}"><i class="fas fa-bolt" aria-hidden="true"></i>${Number(p.entry.automations)}</span>` : '';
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
     * full label stays in its title) and a » at its right; the whole pill opens that pipeline after this level. No
     * icon, so the pills stay narrow. The open one is selected, and its » turns to × and the pill closes it.
     */
    function exitHtml(p, x, flow, k, selected, seen){
      const L = ctx.L, esc = escHtml, prefix = PRE(k);
      const target = targetOf(p, x, seen);
      const title = target ? `<span class="crm-ov-exit-full">${esc(x.label)}</span><span class="crm-ov-exit-short">${esc(target.label)}</span>` : `<span class="crm-ov-exit-full is-only">${esc(x.label)}</span>`;
      const go = target ? `<i class="fas ${selected ? 'fa-xmark' : 'fa-angles-right'} crm-ov-exit-go" aria-hidden="true"></i>` : '';
      const label = !target ? x.label : selected ? L('ov_collapse_pipeline', 'Close {name}', { name: target.label }) : L('ov_expand_pipeline', 'Show {name} after this', { name: target.label });
      const act = target ? `data-ov-expand="${esc(`${k}|${x.key}`)}" aria-expanded="${selected}"` : '';
      const inner = flow
        ? `<button type="button" class="crm-ov-node is-exit is-${esc(x.kind)}" data-ov-exit="${esc(prefix + x.key)}" ${act} aria-label="${esc(label)}"><span class="crm-ov-node-title">${title}</span>${go}</button>`
        : `<button type="button" class="crm-ov-exit is-${esc(x.kind)}" data-ov-exit="${esc(prefix + x.key)}" ${act} aria-label="${esc(label)}">${title}${go}</button>`;
      return target ? `<span class="crm-ov-exit-wrap${flow ? ' is-flow' : ''}${selected ? ' is-selected' : ''}">${inner}</span>` : inner;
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
      return `<div class="crm-ov-seam" data-ov-seam style="--seam-color:${esc(pipelineColor(q.template_id))}"><span class="crm-ov-seam-label"><i class="fas ${esc(pipelineIcon(q.template_id))}" aria-hidden="true"></i>${esc(L('ov_seam_pipeline', '{name} pipeline', { name: q.label }))}</span></div>`;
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
        return shown.length ? `<span class="crm-ov-lost-col" data-ov-lost-col="${prefix}${i}">${shown.map((s) => `<button type="button" class="crm-ov-lost-n" data-ov-lost-stage="${esc(prefix + s.id)}" style="--stage-color:${esc(safeColor(s.color))}" aria-label="${esc(L('ov_lost_from_n', '{n} lost from {stage}', { n: n(s), stage: s.title }))}">${shown.length > 1 ? '<span class="crm-ov-lost-dot" aria-hidden="true"></span>' : ''}<i class="fas fa-xmark" aria-hidden="true"></i>${esc(n(s).toLocaleString())}</button>`).join('')}</span>` : '';
      }).join('');
      return `<div class="crm-ov-lost${prefix ? ' is-linked' : ''}" data-ov-lane="${prefix}">${groups}<button type="button" class="crm-ov-lost-label" data-ov-lost="${prefix}" aria-label="${esc(`${full}: ${Number(lost.total || 0).toLocaleString()}`)}"><i class="fas fa-circle-xmark" aria-hidden="true"></i><span class="is-full">${esc(full)}</span><span class="is-short">${esc(L('ov_lost_short', 'Lost'))}</span><b>${esc(Number(lost.total || 0).toLocaleString())}</b></button></div>`;
    }
    /** A board tile: title, count, then a footer (value, days, one ⚡ badge) that wraps. Nothing is drawn over another. */
    function boardStages(p, k){
      const L = ctx.L, esc = escHtml, prefix = PRE(k);
      return columnsOf(p).map((stages, i) => `<div class="crm-ov-col${stages.length > 2 ? ' is-crowded' : ''}${k ? ' is-linked' : ''}" data-ov-col="${prefix}${i}">${stages.map((s) => `
        <button type="button" class="crm-ov-stage fm-stage-col" data-ov-stage="${esc(s.id)}" style="--stage-color:${esc(safeColor(s.color))}">
          <span class="crm-ov-stage-title">${esc(s.title)}</span>
          <span class="crm-ov-stage-count">${countHtml(s.count, k > 0)}</span>
          <span class="crm-ov-stage-foot">${s.value_cents ? `<span>${esc(shortMoney(s.value_cents))}</span>` : ''}${s.avg_days_in_stage != null ? `<span><i class="fas fa-hourglass-half" aria-hidden="true"></i>${esc(L('ov_days_short', '{n}d', { n: s.avg_days_in_stage }))}</span>` : ''}${bolt(obj(s.automations).total)}</span>
        </button>`).join('')}</div>`).join('');
    }
    function flowStages(p, k){
      const esc = escHtml, prefix = PRE(k);
      return columnsOf(p).map((stages, i) => `<div class="crm-ov-fcol${k ? ' is-linked' : ''}" data-ov-col="${prefix}${i}">${stages.map((s) => `<button type="button" class="crm-ov-node" data-ov-stage="${esc(s.id)}" style="--stage-color:${esc(safeColor(s.color))}"><span class="crm-ov-node-title">${esc(s.title)}</span><span class="crm-ov-node-row"><b>${countHtml(s.count, k > 0)}</b>${bolt(obj(s.automations).total, 'crm-ov-node-auto')}</span></button>`).join('')}</div>`).join('');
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

    // ---- Boards (the board style, when they fit) ------------------------------------------------------------------
    // Each level is a flowchart of full-height boards (docs/architecture/crm-overview.md, "Pipeline boards"): its lead
    // sources as dashed mini boards on the left, a board per stage listing its automations by phase, then its outcomes
    // stacked in a column. The arrows come from the flow router (crm/flow-router.js), routed again only when the layout
    // or the data changes. When a level's boards do not fit at BOARD_MIN on a row of their own, the widget draws the
    // compact tiles instead (fit, drawArrows).
    const Marks = () => window.FirstMateAutomationMarks || null;
    const Router = () => window.FirstMateFlowRouter || null;
    const ICON_OK = /^fa-[a-z0-9-]+$/;
    const OUTCOME_COLORS = { won: '#12b76a', lost: '#d92d20', cancelled: '#f79009', field: '#667085' };
    const HEX = /^#[0-9a-f]{3,8}$/i;
    /** Distinct colours for a pipeline /map gives none (no red or green: those are Lost and won). */
    const PALETTE = ['#4f46e5', '#0891b2', '#d97706', '#7c3aed', '#db2777', '#0d9488', '#2563eb', '#9333ea', '#ea580c', '#0284c7'];
    const allPipelines = () => [...arr(ctx.map?.pipelines), ...arr(ctx.map?.linked)];
    const pipelineById = (id) => allPipelines().find((x) => text(x.template_id) === text(id));
    /** A pipeline's colour: its own (/map's `color`), else PALETTE by its place in the map, so none repeat. */
    function pipelineColor(id){
      const q = pipelineById(id); if (HEX.test(text(q?.color))) return text(q.color);
      const ids = [...new Set(allPipelines().map((x) => text(x.template_id)).filter(Boolean))], at = ids.indexOf(text(id));
      return PALETTE[(at >= 0 ? at : [...text(id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0)) % PALETTE.length];
    }
    /** A Font Awesome class from /map ("fa-house-chimney", "fas fa-water"), else the fallback. */
    const faIcon = (v, fallback) => { const s = text(v).trim(); return /^fa[a-z-]*( fa[a-z0-9-]*)*$/.test(s) && /fa-[a-z0-9]/.test(s) ? s : fallback; };
    const pipelineIcon = (id) => faIcon(pipelineById(id)?.icon, 'fa-diagram-next');
    /** A hand-off's colour is its pipeline's (/map sends it on the outcome too). */
    const handoffColor = (id) => pipelineColor(id);
    /** Won, lost and cancelled are always the overview's own colours (/map sends their names); others their own. */
    const outcomeColor = (o) => !isEnd(o) && HEX.test(text(o.color)) ? text(o.color) : o.kind === 'pipeline' ? pipelineColor(o.pipeline_id) : OUTCOME_COLORS[o.kind] || '#667085';
    const CHANNEL_ICONS = { phone: 'fa-phone', call: 'fa-phone', web: 'fa-globe', website: 'fa-globe', form: 'fa-globe', email: 'fa-envelope', sms: 'fa-comment-sms', text: 'fa-comment-sms', referral: 'fa-handshake', partner: 'fa-handshake', paid: 'fa-bullhorn', ads: 'fa-bullhorn', marketplace: 'fa-store', walk_in: 'fa-door-open', import: 'fa-file-import', api: 'fa-plug' };
    const GLIDE = { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' };
    let boardMode = false, autoRows = [], plans = [], drawnArrows = '', moving = false, least = 0;
    // Each edge's own whole line (the router's `edges`, and the open hand-off's carries): what a highlight draws.
    let hotRoutes = [], hotId = '', hotLinks = [];
    /** Why each drawn arrow is there, by "from>to" board keys (graphOf): its refs and the to-dos that finish a stage. */
    const arrowReasons = new Map();
    // The phone layout: below PHONE_BELOW px of the widget's own width the boards run down the page (never the screen's
    // width: a narrow panel on a desktop gets it too). 16 px of hysteresis so a width on the line never flips it.
    let phoneMode = false;
    const PHONE_BELOW = 560;
    const isPhone = () => {
      if (ctx.style === 'flowchart' || !Router()) return false;
      const w = host.clientWidth; if (w <= 0) return phoneMode;
      return w < PHONE_BELOW + (phoneMode ? 16 : 0);
    };
    const outcomeKey = (o) => o.kind === 'pipeline' ? `pipeline:${text(o.pipeline_id)}` : o.kind === 'field' ? `field:${text(o.field_key)}` : `${o.kind}:`;
    /** A level's outcomes: the map's, and any exit they lack (no map: every exit), then the Lost lane. */
    function outcomesOf(p){
      const known = arr(p.outcomes), have = new Set(known.map(outcomeKey));
      // A won stage (Signed) is the win: no Won board beside it, even for a "won" exit the map lists.
      const out = [...known.filter((o) => !(o.kind === 'won' && wonStageOf(p))), ...exitsOf(p).filter((x) => !have.has(x.key)).filter((x) => x.kind !== 'new_leads' && !(x.kind === 'won' && wonStageOf(p))).map((x) => { const from = [...new Set(x.edges.map((e) => text(e.from)).filter(Boolean))]; return { id: x.key, kind: x.kind, label: x.label, count: null, value_cents: 0, from, auto_from: from, from_refs: Object.fromEntries(from.map((f) => [f, x.edges.filter((e) => text(e.from) === f).flatMap((e) => arr(e.refs))])), refs: x.edges.flatMap((e) => arr(e.refs)), automation_list: [], ...(x.kind === 'pipeline' ? { pipeline_id: x.key.slice('pipeline:'.length) } : {}), ...(x.kind === 'field' ? { field_key: x.key.slice('field:'.length) } : {}) }; })];
      const lost = lostOf(p);
      // Leads were lost but nothing declares how (no rule or automation moves to Lost): the board shows them, with no
      // arrows, since an arrow is drawn only from what moves a lead.
      if (lost && Number(lost.total) > 0 && !out.some((o) => o.kind === 'lost')) out.push({ id: 'lost', kind: 'lost', label: 'Lost', count: Number(lost.total) || 0, value_cents: Number(lost.value_cents) || 0, from: [], auto_from: [], from_refs: {}, refs: arr(lost.refs), automation_list: [], window_days: lost.window_days });
      return out;
    }
    /** The first level's entry boards: its sources, and New leads when it has rows and nothing else stands for it. */
    /**
     * The one order of sources, in every form (full, one line, grouped): most leads first, ties by label. "Other" and
     * "No source" sort by their count like any other; only "+N more" (shownSources) is always last.
     */
    const bySourceCount = (a, b) => (Number(b.count) || 0) - (Number(a.count) || 0) || text(a.label).localeCompare(text(b.label));
    function sourcesOf(p, k){
      if (k) return [];
      const list = arr(p.sources).map((s) => ({ ...s, key: `sr:${text(s.id)}` }));
      if (hasEntry(p) && (!list.length || list.some((s) => obj(s.to).kind === 'new_leads'))) list.push({ key: 'entry', entry: true, label: text(p.entry.label) || ctx.L('ov_new_leads', 'New leads'), count: Number(p.entry.count) || 0, automations: Number(p.entry.automations) || 0, automation_list: [] });
      // A source that lands past the first stage goes last, so its line leaves the column below the others (Jack, 2026-12-15).
      const first = text(arr(p.stages).filter((s) => !s.draft).sort((a, b) => (Number(a.column) || 0) - (Number(b.column) || 0))[0]?.id);
      const deep = (s) => obj(s.to).kind === 'stage' && text(obj(s.to).id) !== first ? 1 : 0;
      return list.sort((a, b) => deep(a) - deep(b) || bySourceCount(a, b));
    }
    /** How many rows the first level's source column has room for (Infinity: every source; fitBoards sets it). */
    // srcRows: the rows the source column holds; slotRows: each placed slot's (a source, or a route's group, that the
    // person placed by hand elsewhere: its sources follow it there and fold in their own room, never in the column's).
    let srcRows = Infinity, slotRows = new Map();
    // climbs: per place, the steps up that turned out not to fit (fitRows).
    const climbs = new Map();
    /**
     * The rows a place `avail` px high holds, of the `n` it has (Infinity: all): the most that fit, never fewer, never
     * more (GP-741). Read from what is laid out now and nothing remembered, so one size always gives one answer. The
     * one exception: boards may wrap with the rows shown, and a step up that then did not fit is not tried again from
     * the same state (`sig`, the rows shown, the room), so a size never flips back and forth.
     */
    function fitRows(id, sig, avail, pitch, least, cur, n){
      let c = climbs.get(id);
      if (!c || c.sig !== sig) climbs.set(id, (c = { sig, failed: new Set(), last: null }));
      const shown = Math.min(cur, n), fits = Math.min(n, Math.max(least, Math.floor((avail + 8) / pitch))), last = c.last;
      let next = fits;
      c.last = null;
      if (fits < shown) { if (last?.to === shown) c.failed.add(last.step); }
      else if (fits > shown) {
        const step = (to) => `${shown}>${to}@${avail}`;
        while (next > shown && c.failed.has(step(next))) next--;
        if (next > shown) c.last = { to: next, step: step(next) };
      }
      return next >= n ? Infinity : next;
    }
    // Grouped by where they go (routed or by default alike): a group says one place.
    const routeOf = (s) => { const to = obj(s.to); return `${text(to.kind)}|${text(to.id)}`; };
    /**
     * The source rows drawn: every source while they fit; else the largest first, one per row, and the rest grouped by
     * where they go (one row and one arrow per route, at the bottom); else as many as fit and "+N more". The counts on
     * the rows always add up to the sources'.
     */
    /** An overflow row's label: always "+N more" first, never a source's name; "→ <where>" when they all go one place. */
    function moreLabel(p, members, to){
      const n = members.length, t = obj(to);
      const where = !to ? '' : text(t.kind === 'stage' ? stageById(p, text(t.id))?.title : t.kind === 'pipeline' ? pipelineName(t.id) : ctx.L('ov_new_leads', 'New leads'));
      return where ? ctx.L('ov_sources_more_to', '+{n} more → {where}', { n, where }) : ctx.L('ov_sources_more', '+{n} more', { n });
    }
    /** Where a source was placed by hand: its own key, else its route's group key ("sg:<route>"); '' in the column. */
    function slotOf(p, s){
      if (s.entry) return '';
      const lay = layoutOf(text(p.template_id)), placed = (key) => { const v = lay[key]; return v && Number.isInteger(Number(v.c)) ? key : ''; };
      return placed(s.key) || placed(`sg:${routeOf(s)}`);
    }
    /** The sources in the column (not placed elsewhere): what its own budget counts. */
    const homeSources = (p, k) => sourcesOf(p, k).filter((s) => !slotOf(p, s));
    function shownSources(p, k){
      const every = sourcesOf(p, k), home = every.filter((s) => !slotOf(p, s)), slots = new Map();
      for (const s of every) { const at = slotOf(p, s); if (at) slots.set(at, [...(slots.get(at) || []), s]); }
      return [...foldSources(p, home, srcRows, 2), ...[...slots].flatMap(([at, xs]) => foldSources(p, xs, slotRows.get(at) ?? Infinity, 1))];
    }
    /** One place's sources in `rows` rows: all while they fit; else the largest single and the rest grouped by route,
     * else as many as fit and "+N more" (`least` rows at the least). */
    function foldSources(p, all, rows, least){
      if (!Number.isFinite(rows) || all.length <= rows) return all;
      // Rows that stay single keep sourcesOf's order (New leads is never folded); groups follow, "+N more" is last.
      const entry = all.filter((s) => s.entry), list = all.filter((s) => !s.entry);
      const single = (xs) => all.filter((s) => s.entry || xs.includes(s));
      const room = Math.max(least, rows - entry.length), sum = (xs) => xs.reduce((n, s) => n + (Number(s.count) || 0), 0);
      const group = (members, r) => ({ key: `sg:${r}`, group: true, members, label: moreLabel(p, members, members[0].to), count: sum(members), to: members[0].to, routed: members.every((m) => m.routed), channel: '', automation_list: [] });
      for (let keep = Math.min(list.length, room); keep >= 0; keep--) {
        const rest = list.slice(keep), routes = [...new Set(rest.map(routeOf))];
        if (keep + routes.length > room) continue;
        const parts = routes.map((r) => rest.filter((s) => routeOf(s) === r)), alone = parts.filter((m) => m.length === 1).map((m) => m[0]);
        return [...single([...list.slice(0, keep), ...alone]), ...parts.filter((m) => m.length > 1).map((m) => group(m, routeOf(m[0])))];
      }
      const keep = room - 1, rest = list.slice(keep);
      return [...single(list.slice(0, keep)), { key: 'sm:more', more: true, members: rest, label: moreLabel(p, rest, null), count: sum(rest), channel: '', automation_list: [] }];
    }
    /** A sales pipeline's won stage (Signed, /map's `won_stage_id`): it stands with the outcomes, over Lost. */
    const wonStageOf = (p) => { const id = text(p?.won_stage_id); return id ? stageById(p, id) : null; };
    const isEnd = (o) => o.kind === 'won' || o.kind === 'lost' || o.kind === 'cancelled';
    /** A board a column holds: a source, a stage or an outcome. */
    const item = (kind, it) => ({ kind, it });
    /**
     * A level's boards in columns and the edges between them, coloured by where they go. With a won stage: the stages
     * before it, then a column with the won stage over Won/Cancelled/Lost, then the hand-offs and field moves. Without
     * one: every outcome in one column after the stages, those reached only from the last column (straight lines)
     * first and those reached by the bus under them, so a riser never crosses a straight line.
     */
    function graphOf(p, k){
      const prefix = PRE(k), stageKey = (id) => `st:${prefix}${id}`, outKey = (o) => `oc:${prefix}${o.id}`;
      const won = wonStageOf(p), sources = shownSources(p, k), nSrc = homeSources(p, k).length;
      const cols = columnsOf(p).map((c) => c.filter((s) => s !== won)).filter((c) => c.length), first = cols[0] || (won ? [won] : []);
      const all = outcomesOf(p);
      let outcomes, groups;
      if (won) {
        const ends = all.filter(isEnd), hands = all.filter((o) => !isEnd(o));
        outcomes = [...ends, ...hands];
        groups = [[item('stage', won), ...ends.map((o) => item('outcome', o))], ...(hands.length ? [hands.map((o) => item('outcome', o))] : [])];
      } else {
        const last = new Set((cols[cols.length - 1] || []).map((s) => s.id)), direct = (o) => arr(o.from).every((f) => last.has(f));
        outcomes = [...all.filter(direct), ...all.filter((o) => !direct(o))];
        groups = outcomes.length ? [outcomes.map((o) => item('outcome', o))] : [];
      }
      groups = [...(sources.length ? [sources.map((s) => item('source', s))] : []), ...cols.map((c) => c.map((s) => item('stage', s))), ...groups];
      const keyOf = (x) => x.kind === 'source' ? x.it.key : x.kind === 'stage' ? stageKey(x.it.id) : outKey(x.it);
      // Boards the person placed by hand ("Placing boards by hand").
      groups = placedGroups(groups, text(p.template_id), keyOf);
      const columns = groups.map((c) => c.map(keyOf));
      const color = new Map(arr(p.stages).map((s) => [stageKey(s.id), safeColor(s.color)]));
      if (won) color.set(stageKey(won.id), OUTCOME_COLORS.won);
      for (const o of outcomes) color.set(outKey(o), outcomeColor(o));
      const edges = [], seen = new Map(), reasons = new Map();
      // What makes each arrow (its refs, and the to-dos that finish a stage), for a click on it.
      const add = (from, to, weight, why) => {
        if (!from || !to || from === to) return;
        if (why && (arr(why.refs).length || arr(why.steps).length)) {
          const had = reasons.get(`${from}>${to}`), refs = new Set([...arr(had?.refs), ...arr(why.refs)]), steps = [...arr(had?.steps)];
          for (const step of arr(why.steps)) if (!steps.some((x) => x.node_id === step.node_id)) steps.push(step);
          reasons.set(`${from}>${to}`, { refs: [...refs], steps, template_id: text(p.template_id) });
        }
        const had = seen.get(`${from}>${to}`);
        if (had) { if (weight === 'auto') had.weight = 'auto'; return; }
        const e = { from, to, weight, color: color.get(to) || '#667085' }; seen.set(`${from}>${to}`, e); edges.push(e);
      };
      const entry = sources.some((s) => s.entry);
      // A row of several sources ("+N more") goes to each of their destinations; the router merges them as usual.
      for (const s of sources) for (const t of s.more ? s.members : [s]) {
        const to = obj(t.to);
        if (s.entry) first.forEach((st) => add('entry', stageKey(st.id), 'order'));
        else if (to.kind === 'stage' && stageById(p, text(to.id))) add(s.key, stageKey(text(to.id)), t.routed ? 'auto' : 'order', { refs: t.refs });
        else if (to.kind === 'new_leads') { if (entry) add(s.key, 'entry', 'order'); else first.forEach((st) => add(s.key, stageKey(st.id), 'order')); }
      }
      // A movement rule's arrow or one people make by finishing a stage's to-dos is dashed; anything automatic is solid.
      for (const e of arr(p.edges)) if (stageById(p, e.to)) add(text(e.from) ? stageKey(e.from) : entry ? 'entry' : '', stageKey(e.to), e.kind === 'automatic' ? 'auto' : e.kind === 'order' ? 'order' : 'manual', { refs: e.refs, steps: e.steps });
      for (const o of outcomes) { const auto = new Set(arr(o.auto_from)); for (const f of arr(o.from)) if (stageById(p, f)) add(stageKey(f), outKey(o), auto.has(f) ? 'auto' : 'manual', { refs: obj(o.from_refs)[f] }); }
      // Where a hand-off's pipeline ends on this map (`exits`: Lost, another hand-off, a stage), in the destination's colour.
      for (const o of outcomes) for (const x of arr(o.exits)) {
        const to = obj(x.to), id = text(to.id);
        const dest = to.kind === 'stage' ? (stageById(p, id) ? stageKey(id) : '') : (() => { const t = outcomes.find((y) => y.id === id); return t ? outKey(t) : ''; })();
        if (dest) add(outKey(o), dest, x.via === 'lost' ? 'manual' : 'order');
      }
      for (const e of edges) { const key = `${e.from}>${e.to}`; if (reasons.has(key)) arrowReasons.set(key, reasons.get(key)); else arrowReasons.delete(key); }
      return { columns, groups, edges, sources, outcomes, cols, won, nSrc };
    }
    /** The narrowest a level can be drawn: every board at its minimum and every gutter the router asks for. */
    function levelMin(g, plan){
      return Math.ceil(4 + g.columns.reduce((w, c, i) => w + (i ? plan.gutter(i) : 0) + (i === 0 && g.sources.length ? SOURCE_MIN : BOARD_MIN), 0));
    }
    /** The height a level's boards want (from the data alone, never from the height they were given). */
    const levelHeight = (g) => Math.round(Math.min(Math.max(230, levelContent(g)), 560));
    /** The height a level's tallest column would take with everything on it shown. */
    function levelContent(g){
      const visible = !!ctx.map?.automations_visible;
      const listH = (list) => visible && list.length ? 8 + new Set(list.map((a) => a.phase)).size * 19 + list.length * 33 : 30;
      const each = (x) => x.kind === 'source' ? 62 : x.kind === 'stage' ? 62 + listH(arr(x.it.automation_list)) : isEnd(x.it) ? 58 + Math.min(arr(x.it.automation_list).length, 3) * 33 : 46;
      // The source column wants every source at full size, whatever rows are drawn now (they follow from the height).
      const col = (c) => c[0]?.kind === 'source' ? g.nSrc * 62 + (g.nSrc - 1) * 8 : c.reduce((h, x) => h + each(x), 0) + (c.length - 1) * 8;
      return Math.max(0, ...g.groups.map(col));
    }
    /** The least height a level's columns need: every stacked board at its minimum (an outcome down to its header, its
     * automations scrolling inside it; a stage with its header and a row), so a stack is never cut or spilled when
     * levels share the overview's height, and the boards shrink before the page has to scroll. */
    function levelMinHeight(g){
      const each = (x) => x.kind === 'stage' ? 96 : 34;
      // Sources fold into groups and "+N more": three one-line rows at the least.
      const col = (c) => c[0]?.kind === 'source' ? Math.min(g.nSrc, 3) * 28 + (Math.min(g.nSrc, 3) - 1) * 8 : c.reduce((h, x) => h + each(x), 0) + (c.length - 1) * 8;
      return Math.ceil(Math.max(110, ...g.groups.map(col)));
    }
    /** Boards, unless the widget is phone-narrow (TILES_BELOW): wider chains scroll sideways inside the widget. */
    function boardsFit(){
      if (ctx.style === 'flowchart' || !Router()) return false;
      const room = host.clientWidth;
      if (room <= 0) return boardMode;
      return room >= TILES_BELOW;
    }
    /** The setting: Auto (the default), always to the right, always below. */
    const openSetting = () => { const v = obj(ctx.options).open; return v === 'right' || v === 'below' ? v : 'auto'; };
    /**
     * How the opened levels stand: columns left to right, each a run of levels top to bottom. One column is 'below', a
     * level per column is 'right', anything between is 'beside' (the first pipeline at full height with the ones it
     * opened stacked to its right, say). `mode` is that name; decide() picks the columns.
     */
    const rowOf = (n) => Array.from({ length: n }, (_, k) => [k]);
    const nameOf = (c) => c.length === 1 && c[0].length > 1 ? 'below' : c.some((x) => x.length > 1) ? 'beside' : 'right';
    const signOf = (c) => c.map((x) => x.join('.')).join('|');
    let cols = rowOf(1), mode = 'right', sized = null;
    const setCols = (next) => { cols = next; mode = next.flat().length < 2 && openSetting() === 'below' ? 'below' : nameOf(next); };
    const openBelow = () => mode === 'below';
    /** The levels k and k + 1 stand in one column (the line between them goes round and down). */
    const stackedNext = (k) => cols.some((c) => c.includes(k) && c.includes(k + 1));
    // Edit mode: on by default for whoever /map says may edit a pipeline (`editable`); the ⋯ menu turns it off and on.
    // Edit mode is off until the person turns it on (the widget's ⋯ menu, Edit pipeline).
    let editing = false, glideNext = false, edit = null;
    const canEdit = (p) => editing && !!p?.editable;
    const anyEditable = () => levels().some((l) => !!l.p?.editable);
    /** Each level's sizes from its data alone: the narrowest it can be drawn, its least height, the height it needs to
     * be read in a stack (its boards' own, up to STACK_BODY: stages with nothing on them need little) and its channel. */
    function levelSizes(){
      if (sized) return sized;
      return (sized = levels().map((l, k) => { const g = graphOf(l.p, k), plan = Router().plan(g), minh = levelMinHeight(g); return { min: levelMin(g, plan), minh, body: Math.max(minh, Math.min(STACK_BODY, levelContent(g))), ch: plan.channel }; }));
    }
    /** What Auto compares, from the widget's own size (never the window's): the width of one row, and a column's height. */
    function stackNeed(surface){
      const lv = levelSizes(), cs = surface ? getComputedStyle(surface) : null;
      // The surface on screen may still be the one from before a level opened, with less above it: never read for that.
      const pad = lv.length > 1 ? OPEN_PAD : cs ? parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) : 0, gap = (cs && parseFloat(cs.rowGap)) || ACROSS_GAP;
      const tall = (c) => Math.ceil(pad + c.reduce((n, k) => n + lv[k].body + lv[k].ch, 0) + (c.length - 1) * gap);
      // What to ask the dashboard for: two levels, both in one column; more, the lowest way to stand in two columns (one
      // column of them all would ask for more than a page has).
      const need = lv.length < 3 ? tall(lv.map((_, k) => k)) : Math.min(...cuts(lv.length, 2).map((c) => Math.max(...c.map(tall)) + miniHeight(c) + MINI_GAP));
      return { lv, tall, across: lv.reduce((n, x) => n + x.min, 0) + (lv.length - 1) * ACROSS_GAP + 4, need };
    }
    /** Every way to cut n levels, in order, into `count` columns. */
    function cuts(n, count, from = 0){
      if (count === 1) return [[Array.from({ length: n - from }, (_, i) => from + i)]];
      const out = [];
      for (let end = from + 1; end <= n - count + 1; end++) for (const rest of cuts(n, count - 1, end)) out.push([Array.from({ length: end - from }, (_, i) => from + i), ...rest]);
      return out;
    }
    /** How tall the mini map is with these columns. */
    const miniHeight = (c) => Math.max(MINI_LEAST, Math.max(...c.map((x) => x.length)) * MINI_ROW + 2 * MINI_PAD);
    /**
     * Auto: side by side when the levels fit with nothing to scroll; otherwise as few columns as keep every level tall
     * enough to read: all in one column when the widget is that tall, else the first pipeline at full height and the ones
     * opened from it stacked to its right, else more columns, at the last one level each. A forced setting is itself.
     * The margin goes to how these same levels last stood (`stood`), never to how a longer or shorter chain stands now:
     * closing the third pipeline puts the two that stay back as they were before it opened (GP-773). A closed level is
     * forgotten, so opening it again decides from the size alone.
     */
    const stood = new Map();
    function decide(){
      const n = levels().length, row = rowOf(Math.max(1, n)), set = openSetting(), key = levels().map((l) => text(l.p?.id)).join('>');
      for (const k of stood.keys()) if (!`${key}>`.startsWith(`${k}>`)) stood.delete(k);
      if (n < 2 || set === 'right') return row;
      if (set === 'below') return [row.flat()];
      const sc = host.querySelector('.crm-ov-boards-scroll'), surface = sc?.firstElementChild;
      if (!sc || !surface) return signOf(cols.flat().map((k) => [k])) === signOf(row) ? cols : row;
      if (!host.closest('.crm-ov.is-fill')) return row;
      const { lv, across, tall } = stackNeed(surface), was = stood.get(key);
      const keep = (c) => { stood.set(key, signOf(c)); return c; };
      if (across <= sc.clientWidth - (!was || was === signOf(row) ? 0 : STACK_HYST)) return keep(row);
      // The board area's height with no mini map under it; a layout that scrolls gives the map its part.
      const room = sc.offsetHeight + miniRoom(sc);
      const wide = (c) => c.reduce((w, x) => w + Math.max(...x.map((k) => lv[k].min)), 0) + (c.length - 1) * ACROSS_GAP + 4;
      const fits = (c) => {
        const have = room - (c.length > 1 && wide(c) > sc.clientWidth ? miniHeight(c) + MINI_GAP : 0) + (!was ? 0 : signOf(c) === was ? STACK_HYST : -STACK_HYST);
        return c.every((x) => x.length < 2 || tall(x) <= have);
      };
      for (let count = 1; count < n; count++) {
        // The first pipeline has the most on it, so it is the one that gets a column (and the full height) to itself.
        const good = cuts(n, count).filter(fits).sort((a, b) => a[0].length - b[0].length || wide(a) - wide(b));
        if (good.length) return keep(good[0]);
      }
      return keep(row);
    }
    const PHASES = () => ({ enter: ctx.L('ov_phase_enter', 'On entering'), during: ctx.L('ov_phase_during', 'While here'), exit: ctx.L('ov_phase_exit', 'On leaving') });
    /** A board's automations by phase: two marks (when, then), the "when" and a short "then". Counts only when hidden. */
    function rowsHtml(list, total, owner, flat = false, nested = false){
      const L = ctx.L, esc = escHtml, M = Marks(), PH = PHASES();
      // A + line under them opens the automation editor for a new automation on this stage. It needs the right to edit the
      // pipeline, not edit mode (GP-736).
      const addLabel = esc(L('ov_add_automation', 'Add an automation'));
      const add = owner?.stageId && owner.p?.editable && text(owner.p.template_id) ? `<button type="button" class="crm-ov-addauto" data-ov-add-auto="${esc([text(owner.p.template_id), owner.stageId, ''].join('|'))}" aria-label="${addLabel}"><i class="fas fa-plus" aria-hidden="true"></i><span>${esc(L('ov_add_automation_short', 'Automation'))}</span></button>` : '';
      if (!list.length) return (total ? `<p class="crm-ov-bd-none"><i class="fas fa-bolt" aria-hidden="true"></i>${esc(autoCount(L, total))}</p>` : `<p class="crm-ov-bd-none is-empty">${esc(L('ov_no_automations', 'No automations here'))}</p>`) + add;
      return ['enter', 'during', 'exit'].map((ph) => {
        const items = list.filter((a) => (PH[a.phase] ? a.phase : 'during') === ph);
        if (!items.length) return '';
        return `<div class="crm-ov-bd-phase">${flat ? '' : `<h6>${esc(PH[ph])}</h6>`}${items.map((a) => {
          const n = autoRows.push({ a, ...owner }) - 1, then = arr(a.then).map(text).filter(Boolean);
          // One line: the trigger and action marks (each with its own tooltip), then only what it is, by its name.
          const when = text(a.when) || text(obj(a.trigger).label), short = (M?.name ? M.name(a) : '') || then[0] || text(a.title) || when;
          const full = M?.sentence ? M.sentence(a, L) : [when, then.join(', ')].filter(Boolean).join(': ');
          // The refs it stands for: its own, and a call's script outcomes (an arrow they make lights this row).
          const outs = arr(a.outcomes), refs = [text(a.ref), ...outs.map((o) => text(o.ref))].filter(Boolean).join(' ');
          const branch = outs.length ? `<span class="crm-ov-bd-outn" title="${esc(L('ov_outcomes_n', '{n} call outcomes', { n: outs.length }))}"><i class="fas fa-code-branch" aria-hidden="true"></i>${outs.length}</span>` : '';
          const row = `<button type="button" class="crm-ov-bd-row${a.enabled === false ? ' is-off' : ''}${text(a.source) === 'movement_rule' ? ' is-rule' : ''}" data-ov-auto="${n}" data-ov-refs="${esc(refs)}" data-fm-fulltext="${esc(full)}" aria-label="${esc(full)}" aria-haspopup="dialog">${M ? M.html(a, L, { tips: true }) : ''}<span class="crm-ov-bd-row-text"><b>${esc(short)}${then.length > 1 ? `<em>+${then.length - 1}</em>` : ''}</b></span>${branch}</button>`;
          // In a board's popover a call lists its script's outcomes under it: each one, and where it takes the lead.
          if (!nested || !outs.length) return row;
          return `${row}<ul class="crm-ov-outs">${outs.map((o) => `<li data-ov-refs="${esc(text(o.ref))}"><i class="fas fa-turn-up fa-rotate-90" aria-hidden="true"></i><span><b>${esc(text(o.title) || text(o.when))}</b>${arr(o.then).length ? `<small>${esc(arr(o.then).map(text).join(' · '))}</small>` : ''}</span></li>`).join('')}</ul>`;
        }).join('')}</div>`;
      }).join('') + add;
    }
    function stageBoardHtml(p, s, k, end){
      if (s.draft && edit) return draftBoardHtml(p, s, k);
      const L = ctx.L, esc = escHtml, total = Number(obj(s.automations).total) || 0, won = s === wonStageOf(p), w = obj(s.won), ed = canEdit(p);
      const re = edit && edit.op === 'rename' && edit.k === k && edit.stageId === s.id ? edit : null, busy = re && re.phase !== 'error' && re.phase !== 'name';
      // The header is the one stage board header (FirstMateStageBoard: name, count, the stage menu top right); the stats
      // go under it. Renaming (from the stage menu) turns the name into a field in place.
      const SB = window.FirstMateStageBoard, icon = faIcon(s.icon, "");
      const stats = `<span class="crm-ov-bd-stats">${s.avg_days_in_stage != null ? `<span><i class="fas fa-hourglass-half" aria-hidden="true"></i>${esc(L("ov_days_short", "{n}d", { n: s.avg_days_in_stage }))}</span>` : ""}${won && w.count_30d != null ? `<span class="crm-ov-bd-won" title="${esc(L("ov_won_30d", "{n} won in the last 30 days", { n: Number(w.count_30d) || 0 }))}"><i class="fas fa-trophy" aria-hidden="true"></i>${esc(L("ov_won_30d_short", "{n} in 30 days", { n: Number(w.count_30d) || 0 }))}</span>` : ""}${bolt(total)}</span>`;
      const named = re ? re.title : s.title, naming = re && re.phase === "name";
      let head = SB?.headHtml ? SB.headHtml({ name: named, icon: ICON_OK.test(icon) ? icon : "", countHtml: countHtml(s.count, k > 0), below: stats, classes: { head: "crm-ov-bd-head" }, tag: "div" })
        : `<div class="crm-ov-bd-head fm-stage-head"><div class="fm-stage-title-row"><div class="fm-stage-title"><span class="fm-stage-name"><span data-stage-title>${esc(named)}</span></span><b class="fm-stage-count">${countHtml(s.count, k > 0)}</b></div><span class="fm-stage-menu"></span></div><div class="fm-stage-below">${stats}</div></div>`;
      if (naming) head = head.replace(/<span data-stage-title>[\s\S]*?<\/span>/, `<input class="crm-ov-bd-name" data-ov-rename="${esc(`${k}|${s.id}`)}" value="${esc(re.title)}" data-ov-was="${esc(s.title)}" aria-label="${esc(L("ov_stage_name", "Stage name"))}" spellcheck="false">`);
      return `<div class="crm-ov-bd${k ? " is-linked" : ""}${won ? " is-won" : ""}${busy ? " is-pending" : ""}${endClass(end)}"${endTitle(end)} data-ov-stage="${esc(s.id)}" data-ov-col="${esc(stageKey(p, s))}" data-ov-k="${k}" data-ov-board="st:${esc(PRE(k) + s.id)}" style="--stage-color:${esc(won ? OUTCOME_COLORS.won : safeColor(s.color))}">${head}${re && !naming ? editStateHtml(s, k) : ""}<div class="crm-ov-bd-list">${rowsHtml(arr(s.automation_list), total, { p, stageId: s.id, color: s.color })}</div></div>`;
    }
    /** The stage's id as the board groups by it (its column's data-col): "<template>:<stage>" for a scope, the option
     * value for a field. The CRM's Overview ↔ Board transition matches boards to columns by it (GP-698). */
    function stageKey(p, s){ const tpl = text(p?.template_id), id = text(s?.id); return tpl && !id.startsWith(`${tpl}:`) ? `${tpl}:${id}` : id; }
    function pipelineName(id){ return [...arr(ctx.map?.pipelines), ...arr(ctx.map?.linked)].find((q) => text(q.template_id) === text(id))?.label || ''; }
    function sourceHtml(s){
      const L = ctx.L, esc = escHtml, n = arr(s.automation_list).length || Number(s.automations) || 0;
      const to = obj(s.to), away = !s.entry && to.kind === 'pipeline' ? pipelineName(to.id) : '';
      const icon = s.entry ? 'fa-inbox' : s.more || s.group ? 'fa-layer-group' : s.kind === 'none' ? 'fa-circle-question' : CHANNEL_ICONS[text(s.channel)] || 'fa-arrow-right-to-bracket';
      const attr = s.entry ? 'data-ov-entry' : `data-ov-source="${esc(s.key)}"`;
      return `<button type="button" class="crm-ov-src${s.entry ? ' is-entry' : ''}${s.group ? ' is-group' : ''}${s.more ? ' is-more' : ''}" ${attr} data-ov-board="${esc(s.key)}" data-ov-count="${Number(s.count) || 0}"><span class="crm-ov-src-title"><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(s.label)}</span></span><span class="crm-ov-src-row"><b>${countHtml(s.count)}</b>${bolt(n)}</span>${away ? `<span class="crm-ov-src-to">${esc(L('ov_source_to', 'To {name}', { name: away }))}</span>` : ''}</button>`;
    }
    const outcomeIcon = (o) => o.kind === 'cancelled' ? 'fa-ban' : isEnd(o) ? exitIcon(o.kind) : faIcon(o.icon, o.kind === 'pipeline' ? pipelineIcon(o.pipeline_id) : exitIcon(o.kind));
    function outcomeLabel(p, o){
      const L = ctx.L;
      if (o.kind === 'won') return L('ov_won', 'Won');
      if (o.kind === 'lost') return L('ov_lost_kind', 'Lost');
      if (o.kind === 'cancelled') return L('ov_cancelled', 'Cancelled');
      return text(o.label) || exitsOf(p).find((x) => x.key === outcomeKey(o))?.label || '';
    }
    function outcomeHtml(lv, k, o, end){
      const L = ctx.L, esc = escHtml, p = lv[k].p, prefix = PRE(k), key = outcomeKey(o);
      const x = exitsOf(p).find((e) => e.key === key), target = x && targetOf(p, x, seenUpTo(lv, k));
      const selected = !!target && !!lv[k + 1] && chain[k] === key, label = outcomeLabel(p, o), list = [...arr(o.automation_list)];
      const act = target ? `data-ov-expand="${esc(`${k}|${key}`)}" aria-expanded="${selected}" aria-label="${esc(selected ? L('ov_collapse_pipeline', 'Close {name}', { name: target.label }) : L('ov_expand_pipeline', 'Show {name} after this', { name: target.label }))}"` : '';
      const days = Number(o.window_days) || (o.kind === 'lost' || o.kind === 'won' ? Number(lostOf(p)?.window_days) || 0 : 0);
      // A hand-off's move is its arrow, not an automation row: the board is its name, count and » / ×.
      if (!isEnd(o)) list.length = 0;
      return `<div class="crm-ov-bd is-outcome is-${esc(o.kind)}${list.length ? ' has-list' : ''}${selected ? ' is-selected' : ''}${endClass(end)}"${endTitle(end)}${o.kind === 'pipeline' ? ` style="--stage-color:${esc(outcomeColor(o))}"` : ''} data-ov-outcome="${esc(prefix + o.id)}" data-ov-board="oc:${esc(prefix + o.id)}"><button type="button" class="crm-ov-bd-head" data-ov-outcome="${esc(prefix + o.id)}" ${act}><span class="crm-ov-bd-title"><i class="fas ${esc(outcomeIcon(o))}" aria-hidden="true"></i><span>${esc(label)}</span>${target ? `<i class="fas ${selected ? 'fa-xmark' : 'fa-angles-right'} crm-ov-exit-go" aria-hidden="true"></i>` : ''}</span><span class="crm-ov-bd-stats">${o.count != null ? `<b>${countHtml(o.count)}</b>` : ''}${o.value_cents ? `<span>${esc(shortMoney(o.value_cents))}</span>` : ''}${days ? `<span>${esc(L('ov_days_window', '{n} days', { n: days }))}</span>` : ''}</span>${contHtml(end)}</button>${list.length ? `<div class="crm-ov-bd-list">${rowsHtml(list, list.length, { p, stageId: '', color: outcomeColor(o) }, true)}</div>` : ''}</div>`;
    }
    /** Where the line ends ("The end of the line"): a stage or outcome board the map draws no arrow out of. A hand-off
     * whose pipeline finishes there (`closes`) is an end too; one whose ends land on nothing shown carries a "Continues
     * in <pipeline>" cue instead, and the opened one carries on into the next level. Read from the drawn edges, so it
     * holds for any pipeline. */
    function endsOf(lv, k, g){
      const p = lv[k].p, from = new Set(g.edges.map((e) => e.from)), out = new Map();
      for (const c of g.groups) for (const x of c) {
        if (x.kind === 'source' || x.it.draft) continue;
        const key = x.kind === 'stage' ? `st:${PRE(k)}${x.it.id}` : `oc:${PRE(k)}${x.it.id}`;
        if (from.has(key)) continue;
        if (x.kind === 'outcome' && x.it.kind === 'pipeline') {
          if (lv[k + 1] && chain[k] === outcomeKey(x.it)) continue;
          if (!x.it.closes) {
            const ex = exitsOf(p).find((e) => e.key === outcomeKey(x.it)), t = ex && targetOf(p, ex, seenUpTo(lv, k));
            out.set(key, { cont: text(t?.label) || pipelineName(x.it.pipeline_id) || outcomeLabel(p, x.it) });
            continue;
          }
        }
        out.set(key, { end: true });
      }
      return out;
    }
    const endClass = (end) => end?.end ? ' is-end' : end?.cont ? ' is-cont' : '';
    const endTitle = (end) => end?.end ? ` title="${escHtml(ctx.L('ov_end_of_line', 'End of the line'))}"` : '';
    const contHtml = (end) => end?.cont ? `<span class="crm-ov-bd-cont"><i class="fas fa-arrow-right-long" aria-hidden="true"></i>${escHtml(ctx.L('ov_continues_in', 'Continues in {name}', { name: end.cont }))}</span>` : '';
    /** Every level is a segment: (seam,) sources, stage columns, outcomes; the gutters are the router's. */
    function boardsHtml(){
      const lv = levels(), mins = []; autoRows = []; plans = [];
      const segs = lv.map((l, k) => {
        const g = graphOf(l.p, k), plan = Router().plan(g); plans[k] = plan;
        // To a level under it, the line runs down the right edge in an edge lane: the level moves inward by it. To one
        // in the next column from a hand-off with boards to its right, it runs under them: the channel has a lane more.
        const inset = lv[k + 1] && stackedNext(k) ? Router().edgeInset(1) : 0, open = lv[k + 1] && !stackedNext(k) ? g.groups.findIndex((c) => c.some((x) => x.kind === 'outcome' && outcomeKey(x.it) === chain[k])) : -1;
        const lane = open >= 0 && open < g.groups.length - 1 ? (plan.channel ? UNDER_LANE : UNDER_LANE + 8) : 0, min = levelMin(g, plan) + inset; mins.push(min);
        const ends = endsOf(lv, k, g), keyOf = (x) => x.kind === 'stage' ? `st:${PRE(k)}${x.it.id}` : `oc:${PRE(k)}${x.it.id}`;
        const html = (x) => x.kind === 'source' ? sourceHtml(x.it) : x.kind === 'stage' ? stageBoardHtml(l.p, x.it, k, ends.get(keyOf(x))) : outcomeHtml(lv, k, x.it, ends.get(keyOf(x)));
        const ed = canEdit(l.p), firstStage = (c) => c?.find((x) => x.kind === 'stage' && !x.it.draft)?.it;
        const parts = g.groups.map((c, i) => {
          const cls = c[0].kind === 'source' ? ' is-sources' : c.some((x) => x.kind === 'outcome') ? ` is-outcomes${c.some((x) => x.kind === 'stage') ? ' has-won' : ''}` : '';
          // Edit mode: a + in the gap before a stage column (or after the last one) inserts a stage there; a + under a
          // stage adds one beside it (a parallel stage, in the same column).
          const after = firstStage(g.groups[i - 1]), before = firstStage(c);
          const gap = ed && i && (after || before) ? `<button type="button" class="crm-ov-gap" style="--gap-w:${plan.gutter(i)}px" data-ov-insert="${escHtml([k, text(after?.id), text(before?.id)].join('|'))}" aria-label="${escHtml(ctx.L('ov_insert_stage', 'Add a stage here'))}" title="${escHtml(ctx.L('ov_insert_stage', 'Add a stage here'))}"><span><i class="fas fa-plus" aria-hidden="true"></i></span></button>` : '';
          const item = (x) => html(x) + (ed && x.kind === 'stage' && x.it !== g.won && !x.it.draft ? `<div class="crm-ov-par"><button type="button" data-ov-parallel="${escHtml(`${k}|${x.it.id}`)}" aria-label="${escHtml(ctx.L('ov_parallel_stage', 'Add a stage beside {name}', { name: x.it.title }))}" title="${escHtml(ctx.L('ov_parallel_stage', 'Add a stage beside {name}', { name: x.it.title }))}"><span><i class="fas fa-plus" aria-hidden="true"></i></span></button></div>` : '');
          return `<div class="crm-ov-bcol${cls}"${i ? ` style="margin-left:${plan.gutter(i)}px"` : ''}>${gap}${c.map(item).join('')}</div>`;
        });
        return `<div class="crm-ov-seg crm-ov-bseg" data-ov-level="${k}" data-ov-seg="${escHtml(`${k}|${text(l.p.template_id) || l.p.id}`)}" style="--bd-min:${min}px;--bd-h:${Math.max(levelHeight(g), levelMinHeight(g))}px;--bd-minh:${levelMinHeight(g)}px;--bd-ch:${plan.channel + lane}px${inset ? `;padding-right:${inset}px` : ''}">${k ? seamHtml(l.p) : ''}${parts.join('')}</div>`;
      });
      // More than one column: the columns keep one row and the widget scrolls sideways once they are wider than it.
      const least = cols.map((c) => Math.max(...c.map((k) => mins[k]))), width = least.reduce((n, m) => n + m, 0) + (cols.length - 1) * ACROSS_GAP;
      const body = mode === 'beside' ? cols.map((c, i) => `<div class="crm-ov-bstack" style="--bd-min:${least[i]}px">${c.map((k) => segs[k]).join('')}</div>`).join('') : segs.join('');
      return `<div class="crm-ov-scroll crm-ov-boards-scroll"><div class="crm-ov-surface crm-ov-boards ${mode === 'below' ? 'is-below' : mode === 'beside' ? 'is-beside' : 'is-across'}${lv.length > 1 ? ' is-open' : ''}${lv.some((l) => canEdit(l.p)) ? ' is-editing' : ''}" style="--bd-col:${BOARD_MIN}px;--bd-src:${SOURCE_MIN}px;min-width:${width + 4}px">${body}<svg class="crm-ov-arrows" aria-hidden="true"></svg></div></div>${lv.length > 1 ? miniHtml(lv) : ''}`;
    }
    // ---- Mini map -----------------------------------------------------------------------------------------------------
    // Under boards that scroll sideways (never otherwise): every level where it stands, named, with its stages' colours,
    // and a frame round the part in view. Drag the frame, press anywhere on it, or use the arrow keys; it takes the place
    // of the scrollbar.
    function miniHtml(lv){
      const esc = escHtml;
      return `<div class="crm-ov-mini" role="scrollbar" aria-orientation="horizontal" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" tabindex="0" aria-label="${esc(ctx.L('ov_mini_map', 'Where you are in the open pipelines'))}" hidden>${lv.map((l, k) => { const icon = faIcon(pipelineById(l.p.template_id)?.icon, ''); return `<div class="crm-ov-mini-lv" data-ov-mini="${k}" style="--seam-color:${esc(pipelineColor(l.p.template_id))}">${icon ? `<i class="fas ${esc(icon)}" aria-hidden="true"></i>` : ''}<span>${esc(l.p.label)}</span></div>`; }).join('')}<div class="crm-ov-mini-view"></div></div>`;
    }
    const miniOf = (scroller) => { const el = scroller?.nextElementSibling; return el?.classList.contains('crm-ov-mini') ? el : null; };
    /** The height the mini map takes under the boards now. */
    const miniRoom = (scroller) => { const el = miniOf(scroller); return el && !el.hidden ? el.offsetHeight + MINI_GAP : 0; };
    /** Shown while the boards are wider than the widget and it has the height to spare: with the map the boards keep
     * `low` and STACK_BODY, else the ordinary scrollbar stays. Before their heights are shared: it takes part of them. */
    function miniShow(surface, low){
      const scroller = surface.parentElement, el = miniOf(scroller); if (!el) return;
      const need = miniHeight(cols), h = `${need}px`, room = scroller.offsetHeight + miniRoom(scroller);
      const on = surface.offsetWidth > scroller.clientWidth + 1 && room - need - MINI_GAP >= Math.max(low, STACK_BODY);
      if (el.hidden === on) el.hidden = !on;
      if (on && el.style.height !== h) el.style.height = h;
      toggle(scroller, 'has-mini', on);
    }
    let mini = null, miniDrag = null;
    /** Places the levels and their stages on the map, from where the boards are (read, then written when changed). */
    function miniPlace(surface, segs){
      const scroller = surface.parentElement, el = miniOf(scroller);
      if (!el || el.hidden) { mini = null; return; }
      const w = el.clientWidth, h = el.clientHeight, full = surface.offsetWidth, pc = (v, of) => `${Math.round(v / of * 1e4) / 100}%`;
      const spots = segs.map((s, k) => {
        const c = cols.find((x) => x.includes(k)) || [k], each = (h - 2 * MINI_PAD - (c.length - 1) * 2) / c.length;
        const bars = [...s.querySelectorAll(':scope > .crm-ov-bcol')].map((col) => { const b = col.querySelector(':scope > [data-ov-stage]'); return b ? `<b style="left:${pc(col.offsetLeft, s.offsetWidth)};width:${pc(col.offsetWidth, s.offsetWidth)};--c:${escHtml(b.style.getPropertyValue('--stage-color'))}"></b>` : ''; }).join('');
        return { css: `left:${pc(s.offsetLeft, full)};width:${pc(s.offsetWidth, full)};top:${Math.round((MINI_PAD + c.indexOf(k) * (each + 2)) * 10) / 10}px;height:${Math.round(each * 10) / 10}px`, bars };
      });
      const sign = JSON.stringify([w, h, full, scroller.clientWidth, spots]);
      if (el.dataset.ovSign !== sign) {
        el.dataset.ovSign = sign;
        spots.forEach((x, k) => { const lv = el.querySelector(`[data-ov-mini="${k}"]`); if (!lv) return; const color = lv.style.getPropertyValue('--seam-color'); lv.style.cssText = `--seam-color:${color};${x.css}`; lv.querySelectorAll('b').forEach((b) => b.remove()); lv.insertAdjacentHTML('beforeend', x.bars); });
      }
      mini = { el, scroller, view: el.querySelector('.crm-ov-mini-view'), scale: w / full, max: Math.max(1, scroller.scrollWidth - scroller.clientWidth) };
      const vw = `${Math.round(scroller.clientWidth * mini.scale)}px`;
      if (mini.view.style.width !== vw) mini.view.style.width = vw;
      miniMove();
    }
    /** The frame follows the boards (a transform only: this runs while they scroll). */
    function miniMove(){
      if (!mini?.el.isConnected) return;
      const x = mini.scroller.scrollLeft, at = `translateX(${Math.round(x * mini.scale * 10) / 10}px)`, now = String(Math.round(x / mini.max * 100));
      if (mini.view.style.transform !== at) mini.view.style.transform = at;
      if (mini.el.getAttribute('aria-valuenow') !== now) mini.el.setAttribute('aria-valuenow', now);
    }
    const miniTo = (left, smooth) => mini?.scroller.scrollTo({ left, behavior: smooth && !still() ? 'smooth' : 'auto' });
    function onMiniDown(event){
      const el = event.target.closest?.('.crm-ov-mini'); if (!el || event.button !== 0 || !mini || mini.el !== el) return;
      const box = el.getBoundingClientRect(), held = event.target === mini.view, width = mini.scroller.clientWidth * mini.scale;
      // Pressed beside the frame: the frame comes to the pointer, and a drag carries on from there.
      miniDrag = { id: event.pointerId, left: box.left, grab: held ? event.clientX - mini.view.getBoundingClientRect().left : width / 2, x: event.clientX };
      el.setPointerCapture?.(event.pointerId); el.classList.add('is-dragging');
      if (!held) miniTo((event.clientX - box.left - width / 2) / mini.scale, true);
    }
    function onMiniMove(event){
      if (!miniDrag || event.pointerId !== miniDrag.id || !mini || Math.abs(event.clientX - miniDrag.x) < 3 && !miniDrag.on) return;
      miniDrag.on = true; miniTo((event.clientX - miniDrag.left - miniDrag.grab) / mini.scale, false);
    }
    function onMiniUp(event){ if (!miniDrag || event.pointerId !== miniDrag.id) return; miniDrag = null; host.querySelector('.crm-ov-mini.is-dragging')?.classList.remove('is-dragging'); }
    function onMiniKey(event){
      if (!event.target.classList?.contains('crm-ov-mini') || !mini) return;
      const sc = mini.scroller, step = { ArrowLeft: -BOARD_MIN, ArrowRight: BOARD_MIN, PageUp: -sc.clientWidth * .8, PageDown: sc.clientWidth * .8 }[event.key];
      const to = event.key === 'Home' ? 0 : event.key === 'End' ? mini.max : step ? sc.scrollLeft + step : null; if (to == null) return;
      event.preventDefault(); event.stopPropagation(); miniTo(to, true);
    }
    // ---- Phone layout -------------------------------------------------------------------------------------------------
    /** Row sizes for n boards side by side: at most three a row, as few rows as can be, as even as can be (7: 3, 2, 2). */
    function tileRows(n){
      const rows = Math.ceil(n / 3), base = Math.floor(n / rows), extra = n % rows;
      return Array.from({ length: rows }, (_, i) => base + (i < extra ? 1 : 0));
    }
    /**
     * A bundle of lead sources that all go to one place (GP-673): one block, a list of the sources (two columns when it
     * has the row to itself), its own board and its own arrow. No "To <stage>" title: the arrow says where it goes.
     */
    function phoneSourcesHtml(b, narrow){
      const L = ctx.L, esc = escHtml;
      return `<div class="crm-ov-psrc${narrow ? ' is-narrow' : ''}" data-ov-board="${esc(b.key)}" data-ov-psrc="${esc(b.route)}" aria-label="${esc(L('ov_sources', 'Lead sources'))}"><ul>${b.members.map((s) => `<li><button type="button" data-ov-source="${esc(s.key)}" data-ov-count="${Number(s.count) || 0}"><i class="fas ${s.kind === 'none' ? 'fa-circle-question' : CHANNEL_ICONS[text(s.channel)] || 'fa-arrow-right-to-bracket'}" aria-hidden="true"></i><span>${esc(s.label)}</span><b>${countHtml(s.count)}</b></button></li>`).join('')}</ul></div>`;
    }
    /**
     * The lead sources bundled by where they go (GP-673): one block per destination, every source that goes there in it,
     * wherever each was drawn. A block stands where one of its sources was placed by hand (desktop "Placing boards by
     * hand"); else, when it feeds a stage past the first column, in the column just before that stage (in line with
     * what else feeds it); else in the sources row at the top. Returns the blocks and where each goes.
     */
    function phoneSourceBundles(p, k, g, lead, keyOf){
      const list = sourcesOf(p, k).filter((s) => !s.entry), by = new Map();
      for (const s of list) { const r = routeOf(s); if (!by.has(r)) by.set(r, { key: `ps:${k}:${r}`, route: r, members: [] }); by.get(r).members.push(s); }
      const colOf = (key) => g.groups.findIndex((c) => c.some((x) => keyOf(x) === key));
      for (const b of by.values()) {
        const placed = b.members.find((s) => { const i = colOf(s.key); return i >= 0 && g.groups[i] !== lead; });
        if (placed) { b.col = colOf(placed.key); b.anchor = placed.key; continue; }
        const to = obj(b.members[0].to), di = to.kind === 'stage' ? colOf(`st:${PRE(k)}${text(to.id)}`) : -1;
        b.col = di > 0 && g.groups[di - 1] !== lead ? di - 1 : -1;
      }
      return [...by.values()];
    }
    /**
     * Every level down the page: the sources panel, then each stage column as a row (parallel stages side by side,
     * tiled), the won stage beside the ends, the hand-offs; an opened hand-off's level after its seam. Boards without
     * automations are thin, so two or three fit across a phone.
     */
    function phoneHtml(){
      const lv = levels(); autoRows = []; plans = []; phoneRows = [];
      const parts = lv.map((l, k) => {
        const p = l.p, g = graphOf(p, k), rows = [], ends = endsOf(lv, k, g);
        // The sources, bundled by where they go: a block per destination, in the sources row or in a stage's column.
        const lead = g.groups[0]?.[0]?.kind === 'source' ? g.groups[0] : [];
        const keyOf = (x) => x.kind === 'bundle' ? x.it.key : x.kind === 'source' ? x.it.key : x.kind === 'stage' ? `st:${PRE(k)}${x.it.id}` : `oc:${PRE(k)}${x.it.id}`;
        const bundles = phoneSourceBundles(p, k, g, lead, keyOf);
        const top = bundles.filter((b) => b.col < 0);
        let at0 = 0;
        for (const n of tileRows(top.length)) {
          const items = top.slice(at0, at0 + n); at0 += n;
          rows.push({ cont: at0 > n, keys: items.map((b) => b.key), html: `<div class="crm-ov-prow is-sources" style="--n:${n}">${items.map((b) => phoneSourcesHtml(b, n > 1)).join('')}</div>` });
        }
        let narrow = false;
        const boardOf = (x) => {
          if (x.kind === 'bundle') return phoneSourcesHtml(x.it, narrow);
          if (x.kind === 'source') return sourceHtml(x.it);
          if (x.kind === 'stage') {
            const s = x.it, thin = !(Number(obj(s.automations).total) || arr(s.automation_list).length) && !canEdit(p);
            const html = stageBoardHtml(p, s, k, ends.get(`st:${PRE(k)}${s.id}`));
            return thin ? html.replace('class="crm-ov-bd', 'class="crm-ov-bd is-thin') : html;
          }
          return outcomeHtml(lv, k, x.it, ends.get(`oc:${PRE(k)}${x.it.id}`)).replace('class="crm-ov-bd', 'class="crm-ov-bd is-thin');
        };
        const ed = canEdit(p), firstStage = (c) => c?.find((x) => x.kind === 'stage' && !x.it.draft)?.it;
        const plus = '<span><i class="fas fa-plus" aria-hidden="true"></i></span>';
        g.groups.forEach((all, i) => {
          // Each source stands in its bundle: the bundle where its anchor was placed, those in line with a later stage after.
          const c = [];
          for (const x of all) {
            if (x.kind !== 'source') { c.push(x); continue; }
            const b = bundles.find((y) => y.anchor && y.anchor === x.it.key);
            if (b) c.push(item('bundle', b));
          }
          for (const b of bundles) if (b.col === i && !b.anchor) c.push(item('bundle', b));
          if (!c.length) return;
          // Edit mode: the + above a stage column's first row inserts a stage before it (as the desktop gap does).
          const after = firstStage(g.groups[i - 1]), before = firstStage(c), insLabel = escHtml(ctx.L('ov_insert_stage', 'Add a stage here'));
          const ins = ed && i && (after || before) ? `<button type="button" class="crm-ov-pins" data-ov-insert="${escHtml([k, text(after?.id), text(before?.id)].join('|'))}" aria-label="${insLabel}" title="${insLabel}">${plus}</button>` : '';
          let at = 0, sub = 0;
          for (const n of tileRows(c.length)) {
            const items = c.slice(at, at + n); at += n;
            // ... and the + under each stage adds one beside it.
            const par = ed ? items.map((x, j) => {
              if (x.kind !== 'stage' || x.it === g.won || x.it.draft) return '';
              const label = escHtml(ctx.L('ov_parallel_stage', 'Add a stage beside {name}', { name: x.it.title }));
              return `<button type="button" class="crm-ov-ppar" style="left:calc(${(100 / n).toFixed(3)}% * ${j} + 2px)" data-ov-parallel="${escHtml(`${k}|${x.it.id}`)}" aria-label="${label}" title="${label}">${plus}</button>`;
            }).join('') : '';
            narrow = n > 1;
            rows.push({ cont: sub++ > 0, keys: items.map(keyOf), html: `<div class="crm-ov-prow" style="--n:${n}">${sub === 1 ? ins : ''}${items.map(boardOf).join('')}${par}</div>` });
          }
        });
        // The arrows: the graph's edges, a source's as its bundle's (New leads' as the bundle that goes there).
        const bundleOf = new Map(bundles.flatMap((b) => b.members.map((s) => [s.key, b.key])));
        const fromOf = (f) => bundleOf.get(f) || (f === 'entry' ? bundles.find((b) => b.route.startsWith('new_leads|'))?.key || bundles.find((b) => b.col < 0)?.key || f : f.startsWith('sg:') ? bundles.find((b) => `sg:${b.route}` === f)?.key || f : f);
        const edges = g.edges.map((e) => ({ ...e, from: fromOf(e.from) }));
        phoneRows.push({ k, rows: rows.map((r) => r.keys), cont: rows.map((r) => !!r.cont), edges });
        return `${k ? seamHtml(p) : ''}<div class="crm-ov-plevel" data-ov-level="${k}" data-ov-seg="${escHtml(`${k}|${text(p.template_id) || p.id}`)}">${rows.map((r) => r.html).join('')}</div>`;
      });
      return `<div class="crm-ov-phone${lv.some((l) => canEdit(l.p)) ? ' is-editing' : ''}">${parts.join('')}<svg class="crm-ov-arrows" aria-hidden="true"></svg></div>`;
    }
    let phoneRows = [], phoneDrawn = '';
    /**
     * Top to bottom: between two rows, each board a line leaves goes down to a shared line (a merge), which goes down
     * to each board it reaches (a split), the arrowhead in the destination's colour. An opened hand-off carries on,
     * dashed, into the level below. Reads, then writes only when something changed.
     */
    function drawPhone(){
      const surface = host.querySelector('.crm-ov-phone'), svg = surface?.querySelector(':scope > .crm-ov-arrows');
      if (!surface || !svg) return;
      if (!isPhone()) { render(); return; }
      const boxes = new Map();
      for (const el of surface.querySelectorAll('[data-ov-board]')) { const b = offsetBox(el, surface); if (b) boxes.set(el.dataset.ovBoard, b); }
      const out = [], R = 6, line = (d, color, cls = '') => out.push(`<path class="crm-ov-pline${cls}" d="${d}" stroke="${color}"/>`);
      const head = (x, y, color) => out.push(`<path class="crm-ov-phead" d="M${x - 4.5} ${y - 6}L${x} ${y}L${x + 4.5} ${y - 6}Z" fill="${color}"/>`);
      const lv = levels();
      const xOf = (key) => { const bx = boxes.get(key); return Math.round((bx.l + bx.r) / 2); };
      const grey = 'var(--crm-line-strong,#98a2b3)', SPINE = 5;
      phoneRows.forEach(({ k, rows, cont, edges }) => {
        const gapAbove = (r) => Math.round((Math.max(...rows[r - 1].map((x) => boxes.get(x)?.b || 0)) + Math.min(...rows[r].map((x) => boxes.get(x)?.t ?? Infinity))) / 2);
        const into = (r, y, here, fromX) => {
          const tos = [...new Set(here.filter((e) => rows[r].includes(e.to)).map((e) => e.to))];
          if (!tos.length) return;
          const xs = [...(Number.isFinite(fromX) ? [fromX] : []), ...tos.map(xOf)];
          if (Math.max(...xs) - Math.min(...xs) > 1) line(`M${Math.min(...xs)} ${y}H${Math.max(...xs)}`, grey);
          for (const t of tos) {
            const e = here.find((x) => x.to === t), color = escHtml(e.color || '#667085'), dashed = here.filter((x) => x.to === t).every((x) => x.weight === 'manual');
            line(`M${xOf(t)} ${y}V${boxes.get(t).t - 1}`, color, dashed ? ' is-manual' : '');
            head(xOf(t), boxes.get(t).t - 1, color);
          }
        };
        for (let i = 0; i + 1 < rows.length; i++) {
          // The rows a line from row i reaches: the next, and the rows its boards were tiled on to (cont).
          const reach = [i + 1]; for (let j = i + 2; j < rows.length && cont[j]; j++) reach.push(j);
          const a = new Set(rows[i]), b = new Set(reach.flatMap((r) => rows[r]));
          const here = edges.filter((e) => a.has(e.from) && b.has(e.to) && boxes.has(e.from) && boxes.has(e.to));
          if (!here.length) continue;
          const y = gapAbove(i + 1), froms = [...new Set(here.map((e) => e.from))];
          const later = reach.slice(1).filter((r) => here.some((e) => rows[r].includes(e.to)));
          for (const f of froms) line(`M${xOf(f)} ${boxes.get(f).b}V${y}`, grey);
          const fx = froms.map(xOf);
          into(i + 1, y, here, later.length ? SPINE : Math.min(...fx));
          if (Math.max(...fx) - Math.min(...fx) > 1) line(`M${Math.min(...fx)} ${y}H${Math.max(...fx)}`, grey);
          // Further rows of the same boards: a spine down the left margin, a branch into each.
          if (later.length) {
            line(`M${SPINE} ${y}H${Math.min(...fx)}`, grey);
            const yl = gapAbove(later[later.length - 1]);
            line(`M${SPINE} ${y}V${yl}`, grey);
            for (const r of later) into(r, gapAbove(r), here, SPINE);
          }
        }
        // The opened hand-off: from its board down the seam into the next level's first row. When rows of this level lie
        // below its board, it never crosses them: it drops just under its own row, runs to the right-hand gutter (the
        // phone's right padding; the left one holds the spine), down the edge and back in above the next level (GP-669).
        const next = phoneRows.find((r) => r.k === k + 1), key = chain[k];
        if (next && key && lv[k + 1]) {
          const from = [...boxes.keys()].find((x) => x.startsWith(`oc:${PRE(k)}`) && surface.querySelector(`[data-ov-board="${CSS.escape(x)}"].is-selected`));
          const firstRow = next.rows.find((r) => !r[0].startsWith('ps:')) || next.rows[0];
          if (from && firstRow) {
            const f = boxes.get(from), color = escHtml(pipelineColor(lv[k + 1].p.template_id)), fx = Math.round((f.l + f.r) / 2);
            const tops = firstRow.map((x) => boxes.get(x)).filter(Boolean), y = Math.round(Math.min(...tops.map((t) => t.t)) - 10);
            const at = rows.findIndex((r) => r.includes(from)), below = rows.slice(at + 1).some((r) => r.some((x) => boxes.has(x)));
            let down = fx;
            if (at >= 0 && below) {
              const rowB = Math.max(...rows[at].map((x) => boxes.get(x)?.b || 0)), y1 = Math.round(rowB + 7);
              down = Math.round(Math.max(...[...boxes.values()].map((b) => b.r)) + 6);
              line(`M${fx} ${f.b}V${y1}H${down}V${y}`, color, ' is-carry');
            } else line(`M${fx} ${f.b}V${y}`, color, ' is-carry');
            const xs = [down, ...tops.map((t) => Math.round((t.l + t.r) / 2))];
            if (Math.max(...xs) - Math.min(...xs) > 1) line(`M${Math.min(...xs)} ${y}H${Math.max(...xs)}`, color, ' is-carry');
            for (const t of tops) { const x = Math.round((t.l + t.r) / 2); line(`M${x} ${y}V${t.t - 1}`, color, ' is-carry'); head(x, t.t - 1, color); }
          }
        }
      });
      const w = surface.scrollWidth, h = surface.scrollHeight, html = out.join('');
      if (svg.getAttribute('width') !== String(w)) svg.setAttribute('width', w);
      if (svg.getAttribute('height') !== String(h)) svg.setAttribute('height', h);
      if (html !== phoneDrawn) { phoneDrawn = html; svg.innerHTML = html; }
      // The widget asks for all of its height: on a phone the page scrolls, never the widget.
      const hs = getComputedStyle(host), want = Math.ceil(surface.offsetHeight + [...host.children].filter((c) => c !== surface).reduce((n, c) => n + c.offsetHeight, 0) + parseFloat(hs.paddingTop) + parseFloat(hs.paddingBottom));
      if (want !== wanted || want !== least) { wanted = want; least = want; ctx.relayout?.(); }
    }
    /** A box in the surface's coordinates, from layout offsets (a board mid-glide is measured where it lands). */
    function offsetBox(el, surface){
      let l = 0, t = 0, node = el;
      while (node && node !== surface) { l += node.offsetLeft; t += node.offsetTop; node = node.offsetParent; }
      if (node !== surface) return null;
      const w = el.offsetWidth, h = el.offsetHeight;
      return w || h ? { l, t, r: l + w, b: t + h } : null;
    }
    /** Fits the boards to the widget (reads, then writes only what changed): which levels wrapped, the rows' heights
     * when the overview fills its height, and the height the widget wants. */
    function fitBoards(surface){
      let resources = false;
      const segs = [...surface.querySelectorAll('.crm-ov-bseg:not(.is-gone)')];
      // The row each level is in: one for all of them side by side, else its place in its column.
      const tops = segs.map((_, k) => { if (mode === 'right') return '0:0'; const c = Math.max(0, cols.findIndex((x) => x.includes(k))); return `${c}:${Math.max(0, cols[c].indexOf(k))}`; });
      segs.forEach((s, i) => toggle(s, 'is-wrapped', !tops[i].endsWith(':0')));
      const rows = new Map(), mins = new Map(), needs = new Map(), sizes = levelSizes();
      segs.forEach((s, i) => { const cs = getComputedStyle(s), at = tops[i], ch = parseFloat(cs.getPropertyValue('--bd-ch')) || 0, minh = parseFloat(cs.getPropertyValue('--bd-minh')) || 120, put = (map, v) => map.set(at, Math.max(map.get(at) || 0, v + ch)); put(rows, parseFloat(cs.getPropertyValue('--bd-h')) || 230); put(mins, minh); put(needs, Math.max(minh, sizes[i]?.body || 0)); });
      const scroller = surface.parentElement, cs = getComputedStyle(surface), hs = getComputedStyle(host);
      const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom), gap = parseFloat(cs.rowGap) || 44;
      // Each column's rows, and the tallest column by a height of its rows.
      const stacks = [...new Set([...rows.keys()].map((at) => at.split(':')[0]))].map((c) => [...rows.keys()].filter((at) => at.split(':')[0] === c));
      const sum = (map, keys) => keys.reduce((n, at) => n + map.get(at), 0), gaps = (keys) => (keys.length - 1) * gap;
      const tallest = (map) => Math.max(0, ...stacks.map((keys) => sum(map, keys) + gaps(keys)));
      const map = miniOf(scroller), mapped = map && surface.offsetWidth > scroller.clientWidth + 1 ? miniHeight(cols) + MINI_GAP : 0;
      miniShow(surface, tallest(mins) + pad);
      const others = [...host.children].filter((k) => k !== scroller && k !== map && !/^(absolute|fixed)$/.test(getComputedStyle(k).position)).reduce((n, k) => n + k.offsetHeight, 0);
      const around = pad + parseFloat(hs.paddingTop) + parseFloat(hs.paddingBottom) + others;
      let plain = Math.ceil(tallest(rows) + around), want = plain + mapped;
      // Auto with an opened level that does not fit beside its parent asks for the height stacking needs (the same in
      // either mode, so what it asks never depends on what it was given; stackNeed's `need`); whether it gets it decides the mode.
      if (openSetting() === 'auto') { const st = stackNeed(surface); if (st.lv.length > 1 && st.across > scroller.clientWidth) { const ask = Math.ceil(st.need + STACK_HYST + around - pad); want = Math.max(want, ask); plain = Math.max(plain, ask); } }
      // The least the boards need (every stack whole): the row never gives them less; the page scrolls instead. The mini
      // map is no part of it: it shows only where there is height to spare.
      const floor = Math.ceil(plain - tallest(rows) + tallest(mins) + 4);
      if (want !== wanted || floor !== least) { wanted = want; least = floor; ctx.relayout?.(); }
      // The rows of a column share the height the widget got: filling, each row an equal part; otherwise each row at what
      // it wants, and when that is more than there is, every row gives up the same share of what it has above its least,
      // so every level stays in view and the boards shrink before anything scrolls.
      const filling = !!host.closest('.crm-ov.is-fill'), share = new Map(), squeezed = new Map();
      for (const keys of stacks) {
        const room = scroller.clientHeight - pad - gaps(keys), sumPref = sum(rows, keys), sumMin = sum(mins, keys);
        const squeeze = !filling && room > 0 && sumPref > room + 1 ? Math.max(0, Math.min(1, (room - sumMin) / Math.max(1, sumPref - sumMin))) : null;
        for (const at of keys) squeezed.set(at, squeeze);
        if (!filling) continue;
        // Filling: equal parts, but a row never below what it needs to be read (below its least, where they do not all
        // have that much); the others share what is left.
        const low = sum(needs, keys) <= room ? needs : mins;
        let left = [...keys], rest = room;
        for (let changed = true; changed && left.length;) {
          changed = false; const each = rest / left.length;
          for (const at of [...left]) if ((low.get(at) || 0) > each) { share.set(at, low.get(at)); rest -= low.get(at); left = left.filter((x) => x !== at); changed = true; }
        }
        for (const at of left) share.set(at, rest / left.length);
      }
      for (const [i, s] of segs.entries()) {
        const sc = getComputedStyle(s), ch = parseFloat(sc.getPropertyValue('--bd-ch')) || 0, least = parseFloat(sc.getPropertyValue('--bd-minh')) || 110;
        const rowMin = mins.get(tops[i]) || 0, rowPref = rows.get(tops[i]) || 0, squeeze = squeezed.get(tops[i]);
        const given = filling ? Math.max(least, (share.get(tops[i]) || 0) - ch) : squeeze != null ? Math.max(least, rowMin + (rowPref - rowMin) * squeeze - ch) : 0;
        const value = given ? `${Math.floor(given)}px` : '';
        // Outcomes go slim when full ones (54 px each, a won stage above them 140) would not fit the height this level gets.
        const full = Math.max(0, ...[...s.querySelectorAll(':scope > .is-outcomes')].map((c) => { const n = c.childElementCount, won = c.querySelector(':scope > .is-won') ? 1 : 0; return (n - won) * 54 + won * 140 + Math.max(0, n - 1) * 8; }));
        toggle(s, 'is-slim', full > 0 && (given || parseFloat(sc.getPropertyValue('--bd-h')) || 0) < full);
        // Sources go slim (label and count on one line) the same way, when full ones (62 px each) would not fit.
        const nSrc = s.querySelector(':scope > .is-sources')?.childElementCount || 0;
        toggle(s, 'is-slim-src', nSrc > 0 && (given || parseFloat(sc.getPropertyValue('--bd-h')) || 0) < nSrc * 62 + (nSrc - 1) * 8);
        if (s.style.getPropertyValue('--bd-fillh') !== value) { if (value) s.style.setProperty('--bd-fillh', value); else s.style.removeProperty('--bd-fillh'); }
      }
      // Measured only once every level has its height: the levels beside the first are part of its row band, and read
      // before theirs was set they gave another answer than the next pass, which drew the pipeline over and over.
      for (const [i, s] of segs.entries()) {
        const nSrc = s.querySelector(':scope > .is-sources')?.childElementCount || 0;
        // The source column: as many one-line rows (28 px and a gap) as its height holds (fitRows).
        if (s.dataset.ovLevel === '0') {
          // The row band: from the level's top to the lowest board or stack drawn in this row (any level in it, a stack
          // such as a form under First call included), never only the estimate for this level. Sources themselves are
          // left out: they are what is being fitted. Layout offsets, never drawn rects: the dashboard scales a tile that
          // changes size and boards glide, and a rect read then is not the room there is.
          const p0 = levels()[0]?.p || {}, every = sourcesOf(p0, 0), shownNow = shownSources(p0, 0);
          let bottom = 0;
          for (const [j, o] of segs.entries()) if (tops[j] === tops[i]) for (const c of o.querySelectorAll(':scope > .crm-ov-bcol:not(.is-sources)')) for (const b of c.children) if (!b.classList.contains('crm-ov-src')) bottom = Math.max(bottom, offsetBox(b, surface)?.b || 0);
          const sig = `${surface.clientWidth}|${s.offsetHeight}|${[...surface.querySelectorAll('.crm-ov-bseg:not(.is-gone) [data-ov-board]:not(.crm-ov-src)')].map((b) => b.dataset.ovBoard).join()}`;
          // The column: as many one-line rows (28 px and a gap) as its height holds, counting only the sources in it.
          const col = s.querySelector(':scope > .is-sources');
          if (col && nSrc) {
            const top = offsetBox(col, surface)?.t || 0, all = every.filter((x) => !slotOf(p0, x)).length;
            const pitch = s.classList.contains('is-slim-src') ? Math.max(36, col.querySelector(':scope > .crm-ov-src').offsetHeight + 8) : 36;
            const next = fitRows('', sig, Math.max(col.offsetHeight, bottom - top), pitch, 2, srcRows, all);
            if (next !== srcRows) { srcRows = next; resources = true; }
          }
          // A placed slot (sources the person put under a stage): it grows down into the free space to the band's bottom,
          // less the boards stacked under it, in its own rows (as tall as its boards are drawn).
          const slotOfEl = (el) => { const key = el.dataset.ovBoard, x = every.find((y) => y.key === key) || shownNow.find((y) => y.key === key)?.members?.[0]; return x ? slotOf(p0, x) : ''; };
          const seen = new Set();
          for (const c of s.querySelectorAll(':scope > .crm-ov-bcol:not(.is-sources)')) {
            const kids = [...c.children], first = kids.findIndex((el) => el.classList.contains('crm-ov-src'));
            if (first < 0) continue;
            const at = slotOfEl(kids[first]); if (!at || seen.has(at)) continue; seen.add(at);
            const top = offsetBox(kids[first], surface)?.t || 0, under = kids.slice(first).filter((el) => !el.classList.contains('crm-ov-src')).reduce((n, el) => n + el.offsetHeight + 8, 0);
            const n = every.filter((x) => slotOf(p0, x) === at).length, pitch = Math.max(36, kids[first].offsetHeight + 8);
            const next = fitRows(at, sig, Math.max(bottom - top - under, pitch - 8), pitch, 1, slotRows.get(at) ?? Infinity, n);
            if (next !== (slotRows.get(at) ?? Infinity)) { if (Number.isFinite(next)) slotRows.set(at, next); else slotRows.delete(at); resources = true; }
          }
        }
      }
      return resources;
    }
    /** The arrows: each level routed by the flow router from where its boards are; an opened hand-off carries on, dashed,
     * from its outcome board into the next level's first stages. Written only when they changed. */
    function drawBoards(){
      const surface = host.querySelector('.crm-ov-surface.crm-ov-boards'), svg = surface?.querySelector(':scope > .crm-ov-arrows');
      if (!surface || !svg || !host.clientWidth || moving) return;
      if (!boardsFit() || isPhone()) { render(); return; }
      // Auto re-decides on a change of size or layout only (this runs on nothing else); a change glides.
      const m = decide();
      if (signOf(m) !== signOf(cols)) { glide(() => { setCols(m); render(-1, true); }); return; }
      // A different number of source rows is a different column: drawn again (a change of size, never a hover).
      if (fitBoards(surface)) { render(-1, true); return; }
      const esc = escHtml, R = Router(), out = [], heads = [], routes = [];
      const segs = [...surface.querySelectorAll('.crm-ov-bseg:not(.is-gone)')];
      const boxesOf = (seg) => { const boxes = {}; for (const el of seg.querySelectorAll('[data-ov-board]')) { const b = offsetBox(el, surface); if (b) boxes[el.dataset.ovBoard] = b; } return boxes; };
      const all = segs.map(boxesOf);
      segs.forEach((seg, k) => {
        const plan = plans[k]; if (!plan) return;
        const boxes = all[k], floor = Math.max(0, ...Object.entries(boxes).filter(([id]) => id.startsWith('st:')).map(([, b]) => b.b));
        const r = R.route(plan, { boxes, floor });
        routes.push(...(r.edges || []));
        for (const p of r.paths) out.push(`<path class="crm-ov-bedge is-${p.weight || 'order'} is-${p.role}" d="${p.d}" style="stroke:${p.color}" data-from="${esc(p.from)}" data-to="${esc(p.to)}"/>`);
        // A wide, invisible twin under each arrow that says why it is there: a click opens what makes it.
        for (const e of r.edges || []) if (e.d && arrowReasons.has(`${e.from}>${e.to}`)) out.push(`<path class="crm-ov-bhit" d="${e.d}" data-from="${esc(e.from)}" data-to="${esc(e.to)}"/>`);
        for (const h of r.heads) heads.push(`<path class="crm-ov-bhead" d="${R.headPath(h)}" style="fill:${h.color}" data-to="${esc(h.to)}"/>`);
      });
      // The open hand-off: from its outcome board across the seam (or round and down to a level wrapped below) into
      // the next level's first stages.
      const lv = levels();
      for (let k = 1; k < lv.length && k < segs.length; k++) {
        const o = outcomesOf(lv[k - 1].p).find((x) => outcomeKey(x) === chain[k - 1]), from = o && all[k - 1][`oc:${PRE(k - 1)}${o.id}`];
        if (!from) continue;
        for (const s of columnsOf(lv[k].p)[0] || []) {
          const id = `st:${PRE(k)}${s.id}`, b = all[k][id]; if (!b) continue;
          const fy = (from.t + from.b) / 2; let d, h;
          if (!stackedNext(k - 1)) {
            // To the next column: straight across the seam, or, where boards stand to the hand-off's right, under them.
            const c = R.across({ from, to: b, boards: Object.values(all[k - 1]), floor: segs[k - 1].offsetTop + segs[k - 1].offsetHeight - UNDER_LANE / 2 });
            d = c.d; h = c.head;
          } else {
            // Round the right edge in its edge lane (reserved by the level's inset), straight down across the seam, then
            // along its own lane under the seam into the level below.
            const c = R.carry({ from, to: b, index: 0, under: 10 });
            d = c.d; h = c.head;
          }
          const hc = handoffColor(lv[k].p.template_id);
          out.push(`<path class="crm-ov-bedge is-auto is-carry" d="${d}" style="stroke:${hc}" data-from="oc:${esc(PRE(k - 1) + o.id)}" data-to="${esc(id)}"/>`);
          heads.push(`<path class="crm-ov-bhead" d="${R.headPath(h)}" style="fill:${hc}" data-to="${esc(id)}"/>`);
          routes.push({ from: `oc:${PRE(k - 1)}${o.id}`, to: id, color: hc, weight: 'auto', carry: true, d, head: h });
        }
      }
      let wide = surface.clientWidth, tall = surface.clientHeight;
      for (const child of surface.children) if (child !== svg) { wide = Math.max(wide, child.offsetLeft + child.offsetWidth); tall = Math.max(tall, child.offsetTop + child.offsetHeight); }
      if (svg.getAttribute('width') !== String(wide)) svg.setAttribute('width', String(wide));
      if (svg.getAttribute('height') !== String(tall)) svg.setAttribute('height', String(tall));
      const html = out.join('') + heads.join('');
      hotRoutes = routes;
      // An opened pipeline's own outcomes and the exits of its hand-off board above are the same ends (/map `exits`: `via`
      // and `to`, never names): each exit edge above paired with the outcome board below that it stands for.
      const links = [];
      for (let k = 0; k + 1 < lv.length && k + 1 < segs.length; k++) {
        const up = lv[k].p, down = lv[k + 1].p, o = outcomesOf(up).find((x) => outcomeKey(x) === chain[k]); if (!o) continue;
        const from = `oc:${PRE(k)}${o.id}`, below = outcomesOf(down), won = wonStageOf(down);
        for (const x of arr(o.exits)) {
          const to = obj(x.to), id = text(to.id), target = to.kind === 'stage' ? null : outcomesOf(up).find((y) => y.id === id);
          const dest = to.kind === 'stage' ? (stageById(up, id) ? `st:${PRE(k)}${id}` : '') : target ? `oc:${PRE(k)}${target.id}` : '';
          if (!dest) continue;
          const pipe = to.kind === 'stage' ? text(up.template_id) : target?.kind === 'pipeline' ? text(target.pipeline_id) : '';
          const match = x.via === 'lost' ? below.filter((b) => b.kind === 'lost' || b.kind === 'cancelled')
            : x.via === 'won' ? below.filter((b) => b.kind === 'won')
            : below.filter((b) => b.kind === 'pipeline' && pipe && text(b.pipeline_id) === pipe);
          const keys = match.map((b) => `oc:${PRE(k + 1)}${b.id}`);
          if (x.via === 'won' && won) keys.push(`st:${PRE(k + 1)}${won.id}`);
          for (const lower of keys) links.push({ from, to: dest, lower });
        }
      }
      hotLinks = links;
      // Each outcome below names the exit lines above it stands for (`data-ov-echo`, "from>to" …), written only when changed.
      const echoes = new Map(); for (const l of links) echoes.set(l.lower, [...(echoes.get(l.lower) || []), `${l.from}>${l.to}`]);
      for (const el of surface.querySelectorAll('[data-ov-board]')) {
        const want = (echoes.get(el.dataset.ovBoard) || []).join(' ');
        if ((el.getAttribute('data-ov-echo') || '') !== want) { if (want) el.setAttribute('data-ov-echo', want); else el.removeAttribute('data-ov-echo'); }
      }
      if (html !== drawnArrows || svg.querySelectorAll(':scope > path').length !== out.length + heads.length) {
        svg.innerHTML = html; drawnArrows = html;
        // The highlight follows a redraw (its lines are drawn again from the new routes).
        const was = hotId; hotId = ''; if (was) emphasizeId(was);
      }
      if (reveal >= 0) {
        const scroller = surface.parentElement, seg = surface.querySelector(`.crm-ov-seg[data-ov-level="${reveal}"]`);
        reveal = -1;
        if (seg && scroller && !openBelow()) { const x = revealLeft(scroller, seg); if (Math.abs(scroller.scrollLeft - x) > 1) scroller.scrollTo({ left: x, behavior: still() ? 'auto' : 'smooth' }); }
        else if (seg && scroller && scroller.scrollHeight > scroller.clientHeight + 1 && (seg.offsetTop < scroller.scrollTop || seg.offsetTop + Math.min(seg.offsetHeight, scroller.clientHeight) > scroller.scrollTop + scroller.clientHeight)) scroller.scrollTop = Math.max(0, seg.offsetTop - 30);
      }
      miniPlace(surface, segs);
      fades(surface.parentElement);
    }
    /** Where the widget scrolls to show an opened level: all of it, and as much as fits to its left (its seam, the
     * last stage before it), else its start with the seam. */
    function revealLeft(scroller, seg){
      const max = scroller.scrollWidth - scroller.clientWidth; if (max <= 0) return 0;
      const left = seg.offsetLeft - 60, right = seg.offsetLeft + seg.offsetWidth + 4;
      return Math.round(Math.max(0, Math.min(max, Math.min(left, Math.max(0, right - scroller.clientWidth)))));
    }
    /** A soft fade at an edge that has more to scroll to (classes, written only when they change). */
    function fades(scroller){
      if (!scroller?.classList.contains('crm-ov-boards-scroll')) return;
      // From where the boards are, not scrollWidth - clientWidth: the scroller's stable gutter makes those disagree.
      const s = scroller.getBoundingClientRect(), c = scroller.firstElementChild?.getBoundingClientRect();
      toggle(scroller, 'has-more-l', !!c && c.left < s.left - 1);
      toggle(scroller, 'has-more-r', !!c && c.right > s.right + 1);
    }
    let fading = 0;
    const onScroll = (event) => { const t = event.target; if (!t?.classList?.contains('crm-ov-boards-scroll') || fading) return; fading = requestAnimationFrame(() => { fading = 0; fades(t); miniMove(); }); };
    let leftBefore = [];
    // ---- An arrow's reasons -----------------------------------------------------------------------------------------
    // Jack, 2026-12-21: every arrow is there because something moves leads along it (an automation, a call script's
    // outcome, a movement rule, or the to-dos people finish in a stage). A click on it drops down what those are, and
    // lights them on their boards; a reason opens in the automation editor.
    let arrowPop = null, arrowPin = null;
    function automationsOnScreen(){
      const byRef = new Map(), put = (a) => { if (text(a?.ref) && !byRef.has(text(a.ref))) byRef.set(text(a.ref), a); for (const o of arr(a?.outcomes)) put(o); };
      for (const l of levels()) {
        if (!l?.p) continue;
        for (const s of arr(l.p.stages)) arr(s.automation_list).forEach(put);
        for (const o of outcomesOf(l.p)) arr(o.automation_list).forEach(put);
        arr(l.p.automation_list).forEach(put);
      }
      return byRef;
    }
    /** The arrows a click stands for: the one under it and every arrow into the same board sharing that stretch. */
    function arrowHits(path, event){
      // Arrows into one board share their last stretch: a click there stands for every arrow under the pointer.
      const under = (document.elementsFromPoint?.(event.clientX, event.clientY) || []).filter((el) => el.classList?.contains('crm-ov-bhit') && host.contains(el));
      // Only those into the same board as the one clicked: lines to other boards running close by are not this arrow.
      return [path, ...under.filter((el) => el !== path && el.dataset.to === path.dataset.to)].filter((el, i, all) => all.findIndex((x) => x.dataset.from === el.dataset.from && x.dataset.to === el.dataset.to) === i);
    }
    const arrowKeyOf = (hits) => hits.map((el) => `${el.dataset.from}>${el.dataset.to}`).sort().join(' ');
    // GP-712: a second click on the arrow whose drop-down is open closes it. The popover is anchored to a pin, so the
    // press on the arrow closes it as "outside"; that press is noted here (before the popover's own listener runs) and
    // the click that follows it opens nothing.
    let arrowKey = '', arrowAgain = null;
    const onArrowDown = (event) => {
      const path = event.target?.closest?.('.crm-ov-bhit');
      arrowAgain = path && host.contains(path) && arrowKey && arrowKeyOf(arrowHits(path, event)) === arrowKey ? { key: arrowKey, at: event.timeStamp } : null;
    };
    function closeArrow(){
      document.removeEventListener('pointerdown', onArrowDown, true); arrowKey = '';
      const p = arrowPop; arrowPop = null; p?.close?.();
      arrowPin?.remove(); arrowPin = null;
      for (const el of host.querySelectorAll('.is-lit')) el.classList.remove('is-lit');
      const svg = host.querySelector('.crm-ov-boards > .crm-ov-arrows');
      svg?.querySelector(':scope > .crm-ov-hot.is-arrow')?.remove(); svg?.classList.remove('has-arrow');
    }
    function openArrow(path, event){
      const hits = arrowHits(path, event), key = arrowKeyOf(hits), again = arrowAgain; arrowAgain = null;
      if (arrowPop?.open && arrowKey === key) { closeArrow(); return; }
      closeArrow(); closeBoardPop?.();
      if (again?.key === key && event.timeStamp - again.at < 1500) return;
      const whys = hits.map((el) => arrowReasons.get(`${el.dataset.from}>${el.dataset.to}`)).filter(Boolean); if (!whys.length) return;
      const from = path.dataset.from, to = path.dataset.to, froms = [...new Set(hits.map((el) => el.dataset.from))];
      const why = { templates: [...new Set(whys.map((w) => text(w.template_id)).filter(Boolean))], refs: [...new Set(whys.flatMap((w) => arr(w.refs)))], steps: whys.flatMap((w) => arr(w.steps)).filter((st, i, all) => all.findIndex((x) => x.node_id === st.node_id) === i) };
      const L = ctx.L, esc = escHtml, M = window.FirstMateAutomationMarks, known = automationsOnScreen();
      // With several stages behind it, each reason says which one it moves leads from.
      const fromOf = new Map();
      if (froms.length > 1) for (const el of hits) for (const ref of arr(arrowReasons.get(`${el.dataset.from}>${el.dataset.to}`)?.refs)) fromOf.set(ref, [...(fromOf.get(ref) || []), el.dataset.from]);
      // One on no board drawn here (a route, another pipeline) is read from the inventory (cached), and its row fills
      // in when that answers.
      const refs = arr(why.refs), missing = refs.filter((ref) => !known.has(ref));
      const itemOf = (ref) => known.get(ref) || { ref, pending: true };
      const surface = host.querySelector('.crm-ov-surface.crm-ov-boards'); if (!surface) return;
      // The arrow alone forward, drawn again in its own layer; the rest fade.
      const svg = surface.querySelector(':scope > .crm-ov-arrows'), R = Router();
      const lines = hotRoutes.filter((r) => hits.some((el) => el.dataset.from === r.from && el.dataset.to === r.to)), e = lines[0];
      if (svg && lines.length && R) {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g'); g.setAttribute('class', 'crm-ov-hot is-hot is-arrow');
        g.innerHTML = lines.map((r) => `<path class="crm-ov-bedge is-${r.weight || 'order'}" d="${r.d}" style="stroke:${r.color}"/>`).join('') + lines.map((r) => `<path class="crm-ov-bhead" d="${R.headPath(r.head)}" style="fill:${r.color}"/>`).join('');
        svg.appendChild(g); svg.classList.add('has-arrow');
      }
      // What it stands for, lit where it is listed (a call lights for its script's outcomes too).
      const want = new Set(refs);
      for (const el of host.querySelectorAll('[data-ov-refs]')) if (el.dataset.ovRefs.split(' ').some((r) => want.has(r))) el.classList.add('is-lit');
      const rect = surface.getBoundingClientRect();
      arrowPin = document.createElement('span'); arrowPin.className = 'crm-ov-pin';
      arrowPin.style.left = `${event.clientX - rect.left}px`; arrowPin.style.top = `${event.clientY - rect.top}px`;
      surface.appendChild(arrowPin);
      const name = (key) => { const b = host.querySelector(`[data-ov-board="${CSS.escape(key)}"]`); return text((b?.querySelector('[data-stage-title], .crm-ov-bd-name, .crm-ov-src-title, .crm-ov-bd-title > span') || b?.querySelector('.crm-ov-bd-title'))?.textContent); };
      const head = [froms.length > 1 ? L('ov_arrow_from_n', '{n} stages', { n: froms.length }) : name(from), name(to)].filter(Boolean).join(' → ');
      const rowsHtml = () => {
        let i = 0;
        return refs.map(itemOf).map((a) => a.pending
          ? `<li style="--i:${i++}" class="is-pending"><span><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i><span><b>${esc(L('ov_arrow_reading', 'Reading…'))}</b></span></span></li>`
          : `<li style="--i:${i++}"><button type="button" data-ov-arrow-ref="${esc(text(a.ref))}">${M && a.trigger ? M.html(a, L, { tips: false }) : '<i class="fas fa-bolt" aria-hidden="true"></i>'}<span><b>${esc(text(a.title) || text(a.when) || text(a.ref))}</b>${(() => { const where = (fromOf.get(text(a.ref)) || []).map(name).filter(Boolean); const cond = text(a.only_if), when = [text(a.title) ? text(a.when) : '', cond && (text(a.title) ? L('ov_arrow_if', 'if {condition}', { condition: cond }) : L('ov_arrow_only_if', 'If {condition}', { condition: cond }))].filter(Boolean).join(', '); const parts = [when, ...arr(a.then).map(text), ...(where.length ? [L('ov_arrow_from', 'From {name}', { name: where.join(', ') })] : [])]; return parts.length ? `<small>${esc(parts.join(' · '))}</small>` : ''; })()}</span></button></li>`)
          .concat(arr(why.steps).map((st) => `<li style="--i:${i++}" class="crm-ov-arrow-step"><span><i class="fas fa-square-check" aria-hidden="true"></i><span><b>${esc(text(st.title))}</b><small>${esc(L('ov_arrow_step', 'When people finish it'))}</small></span></span></li>`)).join('');
      };
      const el = document.createElement('div'); el.className = 'crm-ov-arrowpop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', head || L('ov_arrow_title', 'What moves leads here'));
      el.style.setProperty('--stage-color', e?.color || '#667085');
      el.innerHTML = `<h4><i class="fas fa-arrow-right-long" aria-hidden="true"></i>${esc(head || L('ov_arrow_title', 'What moves leads here'))}</h4><ul>${rowsHtml()}</ul>`;
      el.addEventListener('click', (ev) => {
        const b = ev.target.closest('[data-ov-arrow-ref]'); if (!b) return;
        const ref = b.dataset.ovArrowRef, a = known.get(ref); closeArrow(); openEditor({ ref }, a);
      });
      document.addEventListener('pointerdown', onArrowDown, true); arrowKey = key;
      arrowPop = window.FirstMateDashboard?.popover?.(arrowPin, el, { tray: () => phoneMode, width: 320, from: host, placement: 'below', align: 'center', bounds: boundsOf(host), point: { x: event.clientX, y: event.clientY }, onClose: () => { if (arrowPop) { arrowPop = null; closeArrow(); } } });
      if (!arrowPop) { closeArrow(); return; }
      el.querySelector('button')?.focus({ preventScroll: true });
      if (!missing.length || !ctx.map?.automations_visible) return;
      const mine = arrowPop, entryItem = (e) => ({ ref: text(e.ref), title: text(e.title), when: text(obj(e.words).when), only_if: text(obj(e.words).only_if), then: arr(obj(e.words).then), trigger: obj(e.trigger), topic: text(e.topic), source: text(e.source), edit: obj(e.edit) });
      const fill = (entries) => { for (const e of entries) if (missing.includes(text(e.ref)) && !known.has(text(e.ref))) known.set(text(e.ref), entryItem(e)); };
      Promise.all(why.templates.map((t) => readInventory(ctx.orgId, t))).then((lists) => {
        lists.forEach(fill);
        // A route or another group's entry is not in the pipeline's own list: every entry, once.
        return missing.some((ref) => !known.has(ref)) ? readInventory(ctx.orgId, '').then(fill) : null;
      }).then(() => {
        if (arrowPop !== mine) return;
        for (const ref of missing) if (!known.has(ref)) known.set(ref, { ref, title: ref });
        const list = el.querySelector('ul'); if (!list) return;
        const had = document.activeElement && el.contains(document.activeElement);
        list.innerHTML = rowsHtml();
        if (had) el.querySelector('button')?.focus({ preventScroll: true });
        mine.place?.();
      });
    }
    /** Hovering a board or a row brings its arrows forward; the others dim. */
    function emphasizeBoard(el){ emphasizeId(el?.closest?.('[data-ov-board]')?.dataset.ovBoard || ''); }
    /** A board's lines forward: every edge into or out of it drawn again whole, head and all, in a layer above every other
     * line (the shared trunks and spines are never recoloured in place, so nothing else lights and nothing is cut off
     * under another line); the rest dims. */
    function emphasizeId(id){
      const svg = host.querySelector('.crm-ov-boards > .crm-ov-arrows'); if (!svg) return;
      if (id === hotId) return; hotId = id;
      svg.querySelector(':scope > .crm-ov-hot')?.remove();
      // Its own edges; an opened pipeline's outcome also lights the exit line above it stands for, and an exit's line or
      // its ends above mark the outcome below ("echo").
      const R = Router(), up = new Set(hotLinks.filter((l) => l.lower === id).map((l) => `${l.from}>${l.to}`));
      const mine = id ? hotRoutes.filter((e) => e.from === id || e.to === id || up.has(`${e.from}>${e.to}`)) : [];
      const echo = new Set(id ? hotLinks.filter((l) => l.from === id || l.to === id || l.lower === id).map((l) => l.lower).filter((k) => k !== id) : []);
      for (const el of host.querySelectorAll('.crm-ov-bd.is-echo')) if (!echo.has(el.dataset.ovBoard)) el.classList.remove('is-echo');
      for (const key of echo) host.querySelector(`.crm-ov-boards [data-ov-board="${CSS.escape(key)}"]`)?.classList.add('is-echo');
      if (mine.length && R) {
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g'); g.setAttribute('class', 'crm-ov-hot is-hot');
        g.innerHTML = mine.map((e) => `<path class="crm-ov-bedge is-${e.weight || 'order'}${e.carry ? ' is-carry' : ''}" d="${e.d}" style="stroke:${e.color}" data-from="${escHtml(e.from)}" data-to="${escHtml(e.to)}"/>`).join('') + mine.map((e) => `<path class="crm-ov-bhead" d="${R.headPath(e.head)}" style="fill:${e.head.color || e.color}" data-to="${escHtml(e.to)}"/>`).join('');
        svg.appendChild(g);
      }
      if (!!mine.length !== svg.classList.contains('has-hot')) svg.classList.toggle('has-hot', !!mine.length);
    }
    /**
     * Opening, closing or swapping a hand-off: what stays glides to its new place (FLIP, transforms only) while the
     * level that opens slides out from behind its seam and the one that closes slides back behind it. Arrows are drawn
     * again when it settles. Nothing runs afterwards; nothing moves with reduced motion.
     */
    function glide(apply){
      const surface0 = host.querySelector('.crm-ov-surface.crm-ov-boards');
      if (!surface0 || still() || typeof Element.prototype.animate !== 'function') { apply(); return; }
      const keyOf = (el) => el.dataset.ovBoard || `seam:${el.closest('[data-ov-seg]')?.dataset.ovSeg}`;
      const before = new Map([...surface0.querySelectorAll('[data-ov-board], .crm-ov-seam')].map((el) => [keyOf(el), el.getBoundingClientRect()]));
      const oldSegs = new Map([...surface0.querySelectorAll('.crm-ov-bseg:not(.is-gone)')].map((s) => [s.dataset.ovSeg, { el: s, rect: s.getBoundingClientRect(), wrapped: s.classList.contains('is-wrapped') }]));
      const n0 = oldSegs.size, left0 = surface0.parentElement.scrollLeft;
      apply();
      let surface = host.querySelector('.crm-ov-surface.crm-ov-boards');
      if (!surface) return;
      if (fitBoards(surface)) { render(-1, true); surface = host.querySelector('.crm-ov-surface.crm-ov-boards'); if (!surface) return; }
      // Sideways, the widget scrolls as part of the glide: to the opened level, or back to where it was before it
      // opened. Set before the boards are measured, so the scroll is in the motion, never a jump.
      const scroller = surface.parentElement, segs1 = surface.querySelectorAll('.crm-ov-bseg');
      if (!openBelow() && scroller) {
        if (segs1.length > n0) { leftBefore[segs1.length - 1] = left0; scroller.scrollLeft = revealLeft(scroller, segs1[segs1.length - 1]); reveal = -1; settleTo = segs1.length - 1; }
        else scroller.scrollLeft = segs1.length < n0 ? leftBefore[n0 - 1] ?? 0 : revealLeft(scroller, segs1[segs1.length - 1]);
        fades(scroller);
      }
      // The map already shows the new levels, and its frame where the boards are going.
      miniPlace(surface, [...segs1]);
      moving = true; surface.classList.add('is-moving');
      const anims = [], base = surface.getBoundingClientRect(), segs = [...surface.querySelectorAll('.crm-ov-bseg')];
      for (const seg of segs) {
        if (oldSegs.has(seg.dataset.ovSeg)) {
          for (const el of seg.querySelectorAll('[data-ov-board], .crm-ov-seam')) {
            const a = before.get(keyOf(el));
            if (!a) { if (el.classList.contains('is-draft')) anims.push(el.animate([{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], GLIDE)); continue; }
            const b = el.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
            if (Math.abs(dx) + Math.abs(dy) >= 1) anims.push(el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], GLIDE));
          }
          continue;
        }
        const r = seg.getBoundingClientRect(), wrapped = seg.classList.contains('is-wrapped');
        const from = wrapped ? { transform: `translateY(${-r.height}px)`, clipPath: `inset(${r.height}px 0 0 0)` } : { transform: `translateX(${-r.width}px)`, clipPath: `inset(0 0 0 ${r.width}px)` };
        anims.push(seg.animate([from, { transform: 'none', clipPath: 'inset(0 0 0 0)' }], GLIDE));
      }
      for (const [key, old] of oldSegs) {
        if (segs.some((s) => s.dataset.ovSeg === key)) continue;
        const el = old.el, r = old.rect;
        el.setAttribute('aria-hidden', 'true'); el.inert = true; el.classList.add('is-gone');
        Object.assign(el.style, { position: 'absolute', left: `${r.left - base.left}px`, top: `${r.top - base.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', pointerEvents: 'none' });
        surface.insertBefore(el, surface.firstChild);
        const to = old.wrapped ? { transform: `translateY(${-r.height}px)`, clipPath: `inset(${r.height}px 0 0 0)` } : { transform: `translateX(${-r.width}px)`, clipPath: `inset(0 0 0 ${r.width}px)` };
        anims.push(el.animate([{ transform: 'none', clipPath: 'inset(0 0 0 0)' }, to], { ...GLIDE, fill: 'forwards' }));
      }
      Promise.allSettled(anims.map((a) => a.finished)).then(() => {
        for (const a of anims) a.cancel();
        surface.querySelectorAll(':scope > .is-gone').forEach((el) => el.remove());
        moving = false; surface.classList.remove('is-moving'); drawnArrows = '';
        // The settled layout may differ by a few pixels from the one measured mid-glide: finish the reveal from it.
        if (settleTo >= 0) { reveal = settleTo; settleTo = -1; }
        scheduleArrows();
      });
    }
    let settleTo = -1;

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
      // Filling the overview's height: the rows share all of the scroller's height (never below a readable row), so the
      // Lost lane sits at the widget's bottom however tall the widget is.
      const scroller = surface.parentElement, filling = !down && !!host.closest('.crm-ov.is-fill');
      let fill = '';
      if (filling) {
        const tops = new Set(segs.map((s) => s.offsetTop)), rows = tops.size || 1;
        const pad = parseFloat(getComputedStyle(surface).paddingTop) + parseFloat(getComputedStyle(surface).paddingBottom);
        const each = (scroller.clientHeight - pad - (rows - 1) * 42) / rows;
        // Never shorter than the exits need (they would be cut): the scroller scrolls on a short screen instead.
        const exits = Math.max(0, ...segs.map(exitsNeed));
        fill = `${Math.round(Math.max(rows > 1 ? 120 : 130, exits + 4, each))}px`;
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
      if (phoneMode) { drawPhone(); return; }
      if (boardMode) { drawBoards(); return; }
      if (ctx.style !== 'flowchart' && isPhone()) { render(); return; }
      if (ctx.style !== 'flowchart' && boardsFit()) { render(); return; }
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
    // Drawn in the dashboard's popover layer, above every tile; its clicks and keys come back to this widget's handlers.
    let menu = null, menuFor = null, menuPop = null;
    function closeMenu(focus = false){
      if (!menu) return;
      const btn = menuFor;
      menuPop?.close();
      if (focus) btn?.focus({ preventScroll: true });
    }
    function openMenu(btn){
      const k = Number(btn.dataset.ovXmenu), lv = levels(), q = lv[k]?.p; if (!q) return;
      if (menuFor === btn) { closeMenu(); return; }
      closeMenu();
      const seen = seenUpTo(lv, k), sel = lv[k + 1] ? chain[k] : '', esc = escHtml, L = ctx.L;
      menu = document.createElement('div');
      menu.className = 'crm-ov-xmenu'; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', btn.getAttribute('aria-label') || '');
      menu.innerHTML = exitsOf(q).map((x) => {
        const target = targetOf(q, x, seen), on = target && x.key === sel;
        const role = target ? `role="menuitemcheckbox" aria-checked="${!!on}"` : 'role="menuitem"';
        const hint = target ? (on ? L('ov_collapse_pipeline', 'Close {name}', { name: target.label }) : L('ov_expand_pipeline', 'Show {name} after this', { name: target.label })) : '';
        return `<button type="button" ${role} data-ov-xitem="${esc(`${k}|${x.key}`)}" class="is-${esc(x.kind)}"${hint ? ` title="${esc(hint)}"` : ''}><i class="fas ${exitIcon(x.kind)}" aria-hidden="true"></i><span>${esc(x.label)}</span>${target ? `<i class="fas ${on ? 'fa-xmark' : 'fa-angles-down'}" aria-hidden="true"></i>` : ''}</button>`;
      }).join('');
      menu.addEventListener('click', onClick);
      menu.addEventListener('keydown', onMenuKey);
      menuFor = btn; btn.setAttribute('aria-expanded', 'true');
      const opened = menuPop = window.FirstMateDashboard.popover(btn, menu, { from: host, align: 'start', bounds: boundsOf(host), onClose: (reason) => {
        if (menuPop !== opened) return;
        const b = menuFor; b?.setAttribute('aria-expanded', 'false');
        menu = null; menuFor = null; menuPop = null;
        if (reason === 'escape' && b?.isConnected) b.focus({ preventScroll: true });
      } });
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
    // A redraw that replaced the board a popover belongs to closes the popover (it would point at nothing).
    function render(fresh = -1, keepMode = false){ draw(fresh, keepMode); wireMenus(); markDrag(); if (boardPop && !popEl?.isConnected) closeBoardPop(); }
    function draw(fresh = -1, keepMode = false){
      const list = pipelines();
      sized = null;
      placedAs = JSON.stringify(layouts());
      // Kept, unless the levels are not the ones it was decided for.
      if (!keepMode || cols.flat().length !== Math.max(1, levels().length)) setCols(decide());
      closeMenu();
      downAt = 0; // new levels: measure across again
      if (!list.length) { host.innerHTML = emptyHtml(); drawnStyle = ''; return; }
      const style = ctx.style === 'flowchart' ? 'flowchart' : 'board';
      const motion = !still();
      phoneMode = style === 'board' && isPhone();
      boardMode = !phoneMode && style === 'board' && boardsFit();
      if (phoneMode) { srcRows = Infinity; slotRows.clear(); }
      if (boardMode) { Marks()?.ensureStyles(); fresh = -1; }
      const kept = host.querySelector('.crm-ov-boards-scroll'), keepLeft = kept?.scrollLeft || 0, keepTop = kept?.scrollTop || 0;
      host.innerHTML = `${switcherHtml(list)}${phoneMode ? phoneHtml() : boardMode ? boardsHtml() : surfaceHtml(style === 'flowchart', motion ? fresh : -1)}`;
      if (boardMode) { const sc = host.querySelector('.crm-ov-boards-scroll'); if (sc) { sc.scrollLeft = keepLeft; sc.scrollTop = keepTop; } }
      host.dataset.ovStyle = style;
      if (host.dataset.ovOpen !== mode) host.dataset.ovOpen = mode;
      const editable = anyEditable() ? (editing ? 'on' : 'off') : '';
      if ((host.dataset.ovEdit || '') !== editable) { if (editable) host.dataset.ovEdit = editable; else delete host.dataset.ovEdit; }
      toggle(host, 'is-phone', phoneMode);
      if (phoneMode) { Marks()?.ensureStyles(); host.dataset.ovStyle = 'phone'; drawnArrows = ''; drawPhone(); drawnStyle = style; return; }
      drawnArrows = '';
      const surface = host.querySelector('.crm-ov-surface');
      if (boardMode && surface && fitBoards(surface)) { render(fresh, true); return; }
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
      if (boardMode) { glide(show); if (closing) host.querySelector(`[data-ov-expand="${CSS.escape(`${k}|${key}`)}"]`)?.focus({ preventScroll: true }); return; }
      if (levels().length > k + 1) leave(k + 1, () => { show(); if (closing) host.querySelector(`[data-ov-expand="${CSS.escape(`${k}|${key}`)}"], [data-ov-xmenu="${k}"]`)?.focus({ preventScroll: true }); });
      else show();
    }
    /** Hovering a stage, exit, edge or the entry brings the arrows that touch it forward; the others dim. */
    function emphasize(el){
      if (boardMode) { emphasizeBoard(el); return; }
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
    const hit = (event) => event.target.closest?.('[data-ov-auto], [data-ov-outcome], [data-ov-source], [data-ov-stage], [data-ov-exit], [data-ov-edge], [data-ov-entry], [data-ov-lost], [data-ov-lost-stage]');
    const hoverable = () => window.matchMedia?.('(hover: hover)').matches !== false;
    let tapped = null;
    // Hover and focus emphasize a board and its lines; nothing pops up (Jack, 2026-12-15: the cards only repeated the board).
    function onOver(event){ if (menu) return; const el = hit(event); if (!el || !hoverable()) return; emphasize(el); }
    // With a board's popover open, its board and lines stay forward.
    function onOut(event){ const el = hit(event); if (el && !el.contains(event.relatedTarget)) { if (!hit({ target: event.relatedTarget || host })) emphasize(boardPop?.open && popEl?.isConnected ? popEl : null); } }
    function onFocus(event){ if (event.target.closest('.crm-ov-xmenu, [data-ov-rename], [data-ov-remove], [data-ov-insert], [data-ov-parallel], [data-ov-add-auto], .crm-ov-bd.is-draft, .crm-ov-bd-state')) return; const el = hit(event); if (!el) return; emphasize(el); }
    function onClick(event){
      if (onEditClick(event)) return;
      if (event.target.closest('[data-ov-prev]')) { const n = pipelines().length; index = (index - 1 + n) % n; chain = []; render(); return; }
      if (event.target.closest('[data-ov-next]')) { index = (index + 1) % pipelines().length; chain = []; render(); return; }
      const item = event.target.closest('[data-ov-xitem]');
      if (item) {
        const [k, ...rest] = item.dataset.ovXitem.split('|'), key = rest.join('|'), level = Number(k);
        const q = levels()[level]?.p, x = q && exitsOf(q).find((e) => e.key === key), anchor = menuFor;
        closeMenu();
        if (!x) return;
        if (item.getAttribute('role') === 'menuitemcheckbox') choose(level, key);
        return;
      }
      const xmenu = event.target.closest('[data-ov-xmenu]');
      if (xmenu) { openMenu(xmenu); return; }
      const arrow = event.target.closest?.('.crm-ov-bhit');
      if (arrow) { openArrow(arrow, event); return; }
      if (menu && !event.target.closest('.crm-ov-xmenu')) closeMenu();
      const expand = event.target.closest('[data-ov-expand]');
      if (expand) { const [k, ...rest] = expand.dataset.ovExpand.split('|'); choose(Number(k), rest.join('|')); return; }
      // An automation row opens it in the automation editor (read only without edit rights).
      const row = event.target.closest('[data-ov-auto]'), rec = row && autoRows[Number(row.dataset.ovAuto)];
      if (rec && text(rec.a?.ref)) { openEditor({ ref: text(rec.a.ref) }, rec.a); return; }
      if (event.target.closest('.fm-stage-menu')) return;
      // A board opens its popover (a stage, an outcome or hand-off, a lead source).
      const board = boardOf(event);
      if (board) { openBoard(board, event); return; }
      // The flowchart style's stage tiles show their rows in the list widget.
      const tile = event.target.closest('.crm-ov-stage[data-ov-stage]'), owner = tile && ownerOf(tile.dataset.ovStage), sx = owner && stageById(owner, tile.dataset.ovStage);
      if (sx) ctx.showRows?.({ field: owner.kind === 'field' ? owner.field_key : 'stage_id', value: sx.id, label: sx.title });
    }
    // ---- A board's popover ------------------------------------------------------------------------------------------
    // Jack, 2026-12-15: a click on a board (a stage, an outcome or hand-off, a lead source), anywhere but a button or
    // field on it, opens a popover beside it, on the side with more room, inside the CRM's content (never under the side
    // bar); a tray on a phone. Clicking outside or Escape closes it; one at a time; its board's lines stay forward.
    let boardPop = null, popFor = '', popForm = null, popEl = null;
    const CONTROLS = 'button:not(.crm-ov-src):not(.crm-ov-bd-head), input, select, textarea, a, [data-ov-auto], [data-ov-expand], .fm-stage-menu, [data-ov-insert], [data-ov-parallel], [data-ov-add-auto], [data-ov-apply], [data-ov-retry], [data-ov-draft-cancel], [data-ov-draft-color]';
    /** The board a click opens: a stage, outcome or source board, never through one of its controls or while editing it. */
    function boardOf(event){
      const t = event.target, el = t.closest?.('.crm-ov-bd[data-ov-stage], .crm-ov-bd[data-ov-outcome], .crm-ov-src[data-ov-source], .crm-ov-src[data-ov-entry], .crm-ov-psrc [data-ov-source]');
      if (!el || !host.contains(el) || el.classList.contains('is-draft') || el.querySelector('[data-ov-rename]')) return null;
      const control = t.closest(CONTROLS);
      return control && el.contains(control) && control !== el ? null : el;
    }
    const levelOfKey = (key) => { const m = /^~(\d+)~/.exec(text(key)); return m ? Number(m[1]) : 0; };
    const unprefixed = (key) => text(key).replace(/^~\d+~/, '');
    function closeBoardPop(){ const p = boardPop; boardPop = null; p?.close?.(); }
    function openBoard(el, event){
      const id = el.dataset.ovBoard || '';
      if (boardPop?.open && popFor === id) { closeBoardPop(); return; }
      closeBoardPop();
      const body = document.createElement('div');
      body.className = 'crm-ov-pop'; body.setAttribute('role', 'dialog');
      const rows = [], filled = popHtml(el, rows);
      if (!filled) return;
      body.innerHTML = filled.html; body.setAttribute('aria-label', filled.label);
      const r = el.getBoundingClientRect(), area = boundsOf(host)[0]?.getBoundingClientRect?.() || { left: 0, right: window.innerWidth };
      const placement = area.right - r.right >= r.left - area.left ? 'right' : 'left';
      el.classList.add('is-open'); emphasize(el); popFor = id; popEl = el;
      // A source holds the routing form (rules and their conditions): it gets more width.
      const wide = el.matches('.crm-ov-src');
      let grow = null, again = 0;
      const opened = boardPop = window.FirstMateDashboard?.popover?.(el, body, { tray: () => phoneMode, width: wide ? 460 : 340, from: host, placement, align: 'start', bounds: boundsOf(host), point: { y: event?.clientY }, onClose: () => {
        grow?.disconnect(); if (again) cancelAnimationFrame(again);
        el.classList.remove('is-open');
        popForm?.destroy?.(); popForm = null;
        if (boardPop === opened) { boardPop = null; popFor = ''; popEl = null; emphasize(null); }
      } }) || null;
      if (!opened) { el.classList.remove('is-open'); return; }
      body.addEventListener('click', (e) => {
        const row = e.target.closest('[data-ov-pop-auto]'), rec = row && rows[Number(row.dataset.ovPopAuto)];
        if (rec && text(rec.a?.ref)) { closeBoardPop(); openEditor({ ref: text(rec.a.ref) }, rec.a); return; }
        const add = e.target.closest('[data-ov-add-auto]');
        if (add) { closeBoardPop(); addAutomation(add); return; }
        const show = e.target.closest('[data-ov-pop-rows]');
        if (show) { const [field, value, label] = JSON.parse(show.dataset.ovPopRows); closeBoardPop(); ctx.showRows?.({ field, value, label }); return; }
        if (e.target.closest('[data-ov-pop-lost]')) { closeBoardPop(); ctx.showLost?.(); return; }
        const go = e.target.closest('[data-ov-pop-open]');
        if (go) { const [k, ...rest] = go.dataset.ovPopOpen.split('|'); closeBoardPop(); choose(Number(k), rest.join('|')); }
      });
      filled.mount?.(body);
      opened.place?.();
      // A part that loads after it opened (the routing form) changes its height: placed again, so it stays beside the
      // board and inside the window, scrolling inside when it is taller than the room.
      if (typeof ResizeObserver === 'function') {
        let seen = body.offsetHeight;
        grow = new ResizeObserver(() => { if (again || !opened.open) return; again = requestAnimationFrame(() => { again = 0; const h = body.scrollHeight; if (Math.abs(h - seen) < 2) return; seen = h; opened.place?.(); }); });
        grow.observe(body); for (const c of body.children) grow.observe(c);
      }
    }
    /** What a board's popover says: { html, label, mount? } (mount: a live part, the lead routing form). */
    function popHtml(el, rows){
      const L = ctx.L, esc = escHtml;
      const head = (icon, color, title, sub) => `<header class="crm-ov-pop-head" style="--stage-color:${esc(color)}"><i class="fas ${esc(icon)}" aria-hidden="true"></i><div><h4>${esc(title)}</h4>${sub ? `<p>${esc(sub)}</p>` : ''}</div></header>`;
      const autos = (list, total, owner) => {
        const start = autoRows.length, html = rowsHtml(list, total, owner, false, true), mine = autoRows.splice(start);
        mine.forEach((rec) => rows.push(rec));
        let n = -1;
        return html.replace(/data-ov-auto="\d+"/g, () => `data-ov-pop-auto="${++n}"`);
      };
      const leadsWord = (n) => L('ov_pop_leads', '{n} leads', { n: Number(n) || 0 });
      if (el.dataset.ovStage) {
        const p = ownerOf(el.dataset.ovStage), s = p && stageById(p, el.dataset.ovStage); if (!s) return null;
        const total = Number(obj(s.automations).total) || 0, field = p.kind === 'field' ? p.field_key : 'stage_id';
        const sub = [leadsWord(s.count), s.avg_days_in_stage != null ? L('ov_pop_days', '{n} days on average', { n: s.avg_days_in_stage }) : ''].filter(Boolean).join(' · ');
        return { label: s.title, html: `${head(faIcon(s.icon, 'fa-flag'), safeColor(s.color), s.title, sub)}<div class="crm-ov-pop-body crm-ov-bd-list">${autos(arr(s.automation_list), total, { p, stageId: s.id, color: s.color })}</div><footer class="crm-ov-pop-foot"><button type="button" data-ov-pop-rows="${esc(JSON.stringify([field, s.id, s.title]))}"><i class="fas fa-table-list" aria-hidden="true"></i>${esc(L('ov_show_rows', 'Show these rows'))}</button></footer>` };
      }
      if (el.dataset.ovOutcome) {
        const k = levelOfKey(el.dataset.ovOutcome), lv = levels(), p = lv[k]?.p, o = p && outcomesOf(p).find((x) => x.id === unprefixed(el.dataset.ovOutcome)); if (!o) return null;
        const label = outcomeLabel(p, o), auto = new Set(arr(o.auto_from));
        const from = arr(o.from).map((f) => stageById(p, f)).filter(Boolean).map((s) => `<li><span class="crm-ov-pop-dot" style="--stage-color:${esc(safeColor(s.color))}"></span>${esc(s.title)}<small>${esc(auto.has(s.id) ? L('ov_pop_auto', 'automatically') : L('ov_pop_by_rule', 'by a rule'))}</small></li>`);
        const nameOf = (to) => to.kind === 'stage' ? stageById(p, text(to.id))?.title : (() => { const t = outcomesOf(p).find((x) => x.id === text(to.id)); return t ? outcomeLabel(p, t) : ''; })();
        const exits = arr(o.exits).map((x) => ({ x, name: nameOf(obj(x.to)) })).filter((e) => e.name).map(({ x, name }) => `<li><i class="fas fa-arrow-right" aria-hidden="true"></i>${esc(text(x.label) ? `${text(x.label)}: ${name}` : name)}</li>`);
        const x = exitsOf(p).find((e) => e.key === outcomeKey(o)), target = x && targetOf(p, x, seenUpTo(lv, k));
        const autosIn = target ? arr(target.stages).reduce((n, s) => n + (Number(obj(s.automations).total) || 0), 0) : 0;
        const sub = o.kind === 'pipeline' ? leadsWord(o.count) : L('ov_pop_window', '{n} in the last {days} days', { n: Number(o.count) || 0, days: Number(o.window_days) || 30 });
        const then = o.kind !== 'pipeline' ? '' : o.closes ? `<p class="crm-ov-pop-note">${esc(L('ov_pop_closes', 'That pipeline finishes there.'))}</p>` : exits.length ? `<h6>${esc(L('ov_pop_then', 'Then'))}</h6><ul class="crm-ov-pop-list">${exits.join('')}</ul>` : '';
        const foot = [target ? `<button type="button" data-ov-pop-open="${esc(`${k}|${outcomeKey(o)}`)}"><i class="fas fa-diagram-next" aria-hidden="true"></i>${esc(L('ov_pop_open_pipeline', 'Open {name}', { name: target.label }))}</button>` : '', o.kind === 'lost' && ctx.showLost ? `<button type="button" data-ov-pop-lost><i class="fas fa-table-list" aria-hidden="true"></i>${esc(L('ov_show_rows', 'Show these rows'))}</button>` : ''].join('');
        return { label, html: `${head(outcomeIcon(o), outcomeColor(o), label, sub)}<div class="crm-ov-pop-body">${from.length ? `<h6>${esc(L('ov_pop_from', 'Leads come here from'))}</h6><ul class="crm-ov-pop-list">${from.join('')}</ul>` : ''}${then}${target ? `<p class="crm-ov-pop-note"><i class="fas fa-bolt" aria-hidden="true"></i>${esc(autoCount(L, autosIn))} ${esc(L('ov_pop_in_pipeline', 'in {name}', { name: target.label }))}</p>` : ''}</div>${foot ? `<footer class="crm-ov-pop-foot">${foot}</footer>` : ''}` };
      }
      // A lead source: where its leads go, as one automation (the automation editor's lead routing form, compact).
      const p = levels()[0]?.p; if (!p) return null;
      const key = el.dataset.ovSource, s = el.dataset.ovEntry !== undefined ? sourcesOf(p, 0).find((x) => x.entry) : sourcesOf(p, 0).find((x) => x.key === key) || shownSources(p, 0).find((x) => x.key === key);
      if (!s) return null;
      const to = obj(s.to), where = to.kind === 'stage' ? `${p.label} › ${text(stageById(p, text(to.id))?.title)}` : to.kind === 'pipeline' ? pipelineName(to.id) : L('ov_new_leads', 'New leads');
      // The "+N more" board: its folded sources, each opening its own routing here when it has one.
      const members = arr(s.members), refOf = (m) => text(obj(m.routing_ref).source_id);
      const memberHtml = (m, i) => refOf(m) && window.FirstMateAutomationEditor?.mount
        ? `<li><button type="button" class="crm-ov-pop-member" data-ov-pop-member="${i}">${esc(m.label)}<small>${esc(String(Number(m.count) || 0))}</small><i class="fas fa-chevron-right" aria-hidden="true"></i></button></li>`
        : `<li>${esc(m.label)}<small>${esc(String(Number(m.count) || 0))}</small></li>`;
      const english = members.length ? `<ul class="crm-ov-pop-list">${members.map(memberHtml).join('')}</ul><p class="crm-ov-pop-note">${esc(L('ov_pop_go_to', 'Their leads go to {where}.', { where }))}</p>`
        : `<p class="crm-ov-pop-note">${esc(s.entry ? L('ov_pop_entry', 'Every lead that no routing rule sends elsewhere starts here.') : s.routed ? L('ov_pop_routed_to', 'A routing rule sends its leads to {where}.', { where }) : L('ov_pop_default_to', 'Its leads go to {where}, as every lead does by default.', { where }))}</p>`;
      const ref = obj(s.routing_ref), AE = window.FirstMateAutomationEditor, live = !!text(ref.source_id) && !!AE?.mount;
      const formFor = (at, sourceId) => { try { popForm = AE.mount(at, { compact: true, agent: false, target: { source_id: sourceId }, organizationId: ctx.orgId, onSaved: () => ctx.reloadMap?.() }); return true; } catch (error) { console.warn('[crm overview] lead routing form', error); return false; } };
      // A folded source: its routing in place of the list, with a way back to the list.
      const folded = !live && members.some(refOf) && !!AE?.mount ? (body) => {
        const area = body.querySelector('.crm-ov-pop-body'); if (!area) return;
        area.addEventListener('click', (event) => {
          const back = event.target.closest('[data-ov-pop-back]');
          if (back) { popForm?.destroy?.(); popForm = null; area.innerHTML = english; return; }
          const pick = event.target.closest('[data-ov-pop-member]'), m = pick && members[Number(pick.dataset.ovPopMember)];
          if (!m || !refOf(m)) return;
          area.innerHTML = `<button type="button" class="crm-ov-pop-back" data-ov-pop-back><i class="fas fa-chevron-left" aria-hidden="true"></i>${esc(L('ov_pop_back_sources', 'All {n} sources', { n: members.length }))}</button><h6>${esc(m.label)}</h6><div class="crm-ov-pop-form" data-ov-pop-form></div>`;
          if (!formFor(area.querySelector('[data-ov-pop-form]'), refOf(m))) area.innerHTML = english;
        });
      } : null;
      return {
        label: s.label,
        html: `${head(s.entry ? 'fa-inbox' : CHANNEL_ICONS[text(s.channel)] || 'fa-arrow-right-to-bracket', safeColor(pipelineColor(p.template_id)), s.label, leadsWord(s.count))}<div class="crm-ov-pop-body">${live ? '<div class="crm-ov-pop-form" data-ov-pop-form></div>' : english}</div>`,
        mount: live ? (body) => {
          const at = body.querySelector('[data-ov-pop-form]');
          if (!formFor(at, text(ref.source_id))) at.outerHTML = english;
        } : folded
      };
    }
    function onKey(event){
      const name = event.target.closest?.('[data-ov-rename]');
      if (name && event.key === 'Enter') { event.preventDefault(); name.blur(); return; }
      if (name && event.key === 'Escape') { name.value = name.defaultValue; name.blur(); return; }
      const draft = event.target.closest?.('[data-ov-draft-name]');
      if (draft && event.key === 'Enter') { event.preventDefault(); if (!draft.value.trim()) cancelEdit(); else if (edit?.phase === 'name') { edit.title = draft.value.trim(); submit(); } return; }
      if (event.key === 'Escape' && edit && edit.phase !== 'saving') { event.preventDefault(); cancelEdit(); return; }
    }
    // ---- Edit mode ---------------------------------------------------------------------------------------------------
    /** Edit mode's clicks; true when one was handled. */
    function onEditClick(event){
      const t = event.target;
      if (t.closest('[data-ov-rename], [data-ov-draft-name]')) return true;
      const ins = t.closest('[data-ov-insert]');
      if (ins) { const [k, after, before] = ins.dataset.ovInsert.split('|'); startDraft(Number(k), after ? 'insert_after' : 'insert_before', after || before); return true; }
      const par = t.closest('[data-ov-parallel]');
      if (par) { const [k, id] = par.dataset.ovParallel.split('|'); startDraft(Number(k), 'add_parallel', id); return true; }
      const swatch = t.closest('[data-ov-draft-color]');
      if (swatch && edit) { edit.color = swatch.dataset.ovDraftColor; paintDraft(); return true; }
      const apply = t.closest('[data-ov-apply]');
      if (apply && edit?.phase === 'confirm') { save(apply.dataset.ovApply === 'yes'); return true; }
      if (t.closest('[data-ov-retry]') && edit?.phase === 'error') { submit(); return true; }
      if (t.closest('[data-ov-draft-cancel]') && edit) { cancelEdit(); return true; }
      const add = t.closest('[data-ov-add-auto]');
      if (add) { addAutomation(add); return true; }
      if (t.closest('.crm-ov-bd.is-draft, .crm-ov-bd-state')) return true;
      return false;
    }
    // ---- Editing a stage on its board -------------------------------------------------------------------------------
    // Jack, 2026-12-15: "+" puts a placeholder board where the stage will be, its name typed on the board; Enter (or
    // leaving the field) saves, asking "Also apply to the N leads…" on the board when there are any; while saving the
    // board shows it; an error stays on the board with Try again. Rename works the same on the stage's own board.
    // `edit`: { k, template, op, stageId (where the new stage goes, or the stage renamed), title, color,
    //   phase: name | checking | confirm | saving | error, error, apply, savedId }.
    function startDraft(k, op, stageId){
      const p = levels()[k]?.p; if (!p || !canEdit(p)) return;
      edit = { k, template: text(p.template_id), op, stageId, title: '', color: safeColor(pipelineColor(p.template_id)), phase: 'name', error: '', apply: false, savedId: '' };
      leadCount(edit.template); // counted while the name is typed
      glide(() => render(-1, true));
      focusDraft();
    }
    function focusDraft(){ const input = host.querySelector('[data-ov-draft-name]'); if (input && document.activeElement !== input) { input.focus(); const n = input.value.length; input.setSelectionRange?.(n, n); } }
    function cancelEdit(){
      const was = edit; edit = null;
      if (!was) return;
      if (was.op === 'rename') { render(-1, true); return; }
      glide(() => render(-1, true));
    }
    /** Redraws for a change of phase, the boards gliding to the board's new height. */
    function paintDraft(){ glide(() => render(-1, true)); if (edit?.phase === 'name') focusDraft(); }
    function onDraftInput(event){ const input = event.target.closest?.('[data-ov-draft-name]'); if (input && edit) edit.title = input.value; }
    function onRename(event){
      const draft = event.target.closest?.('[data-ov-draft-name]');
      if (draft) {
        // Leaving the name for one of the board's own controls (a colour) keeps it open.
        if (event.relatedTarget && draft.closest('.crm-ov-bd')?.contains(event.relatedTarget)) return;
        if (!edit || edit.phase !== 'name') return;
        if (!draft.value.trim()) { cancelEdit(); return; }
        edit.title = draft.value.trim(); submit(); return;
      }
      const input = event.target.closest?.('[data-ov-rename]'); if (!input || edit?.op !== 'rename' || edit.phase !== 'name') return;
      const title = input.value.trim();
      // Empty or unchanged: back to the name as it was.
      if (!title || title === input.dataset.ovWas) { cancelEdit(); return; }
      edit.title = title; submit();
    }
    /** Rename stage, from the stage menu: the name becomes a field in place; Enter or leaving it saves, Escape keeps it. */
    function startRename(k, id){
      const p = levels()[k]?.p, s = p && stageById(p, id); if (!s || !canEdit(p)) return;
      edit = { k, template: text(p.template_id), op: 'rename', stageId: id, title: s.title, color: '', phase: 'name', error: '', apply: false, savedId: '' };
      leadCount(edit.template);
      render(-1, true);
      const input = host.querySelector('[data-ov-rename]');
      if (input) { input.focus(); input.select(); }
    }
    /**
     * The stage menu on every stage board (FirstMateStageBoard.menu, list-actions.md "The stage menu"): bulk actions and
     * lists over the stage's rows, and Rename / Remove stage while the pipeline is editable and in edit mode. Called
     * after each draw; for the same stage the library only passes the new count.
     */
    function wireMenus(){
      const SB = window.FirstMateStageBoard; if (!SB?.menu) return;
      for (const el of host.querySelectorAll('.crm-ov-bd[data-ov-stage][data-ov-k]')) {
        const k = Number(el.dataset.ovK), id = el.dataset.ovStage, p = levels()[k]?.p, s = p && stageById(p, id);
        if (!s || s.draft) continue;
        const template = text(p.template_id), bare = id.startsWith(template + ':') ? id.slice(template.length + 1) : id;
        const rows = ctx.stageMenu?.(id);
        if (!rows) { SB.menu(el, null); continue; }
        SB.menu(el, {
          surface: 'crm.stage', orgId: ctx.orgId, name: s.title, count: Number(s.count) || 0,
          scope: { kind: 'stage', template_id: template, stage_id: bare },
          subjects: rows.subjects || (async () => []), subjectTypes: rows.subjectTypes, context: rows.context, onDone: rows.onDone,
          edit: {
            editable: () => canEdit(p), editing: () => editing,
            rename: () => startRename(k, id),
            remove: ({ anchor } = {}) => askRemove(anchor || el.querySelector('.fm-stage-menu') || el, k, id)
          }
        });
      }
    }
    /** The leads running a pipeline (`open`), asked once a minute at most: the server works out each one's changes. */
    const counts = new Map();
    function leadCount(template){
      const had = counts.get(template);
      if (had && Date.now() - had.at < 60000) return had.n;
      // The map's open_count when it has one (editors get it); else the one indexed count. Read again after a minute.
      const inMap = allPipelines().find((x) => text(x.template_id) === template)?.open_count;
      const n = had || !Number.isFinite(Number(inMap)) ? stageLeads(ctx.orgId, template).then((r) => Number(r?.open) || 0, () => 0) : Promise.resolve(Number(inMap));
      counts.set(template, { at: Date.now(), n });
      return n;
    }
    /** Named: ask about the running leads when there are any, then save. */
    async function submit(){
      const mine = edit; if (!mine) return;
      mine.phase = 'checking'; mine.error = ''; paintDraft();
      const n = await leadCount(mine.template);
      if (edit !== mine) return;
      if (n > 0) { mine.n = n; mine.phase = 'confirm'; paintDraft(); host.querySelector('[data-ov-apply="no"]')?.focus(); return; }
      save(false);
    }
    async function save(apply){
      const mine = edit; if (!mine) return;
      const p = levels()[mine.k]?.p; if (!p) { cancelEdit(); return; }
      mine.apply = !!apply; mine.phase = 'saving'; paintDraft();
      const body = { op: mine.op, stage_id: mine.stageId, ...(mine.op === 'rename' ? { title: mine.title } : { title: mine.title, color: mine.color }), expected_revision: Number(p.revision) || 0, apply_to_instances: mine.apply ? 'open' : 'none' };
      let result;
      try { result = await stageWrite(ctx.orgId, mine.template, body); }
      catch (error) {
        if (edit !== mine) return;
        mine.phase = 'error'; mine.error = editError(error); paintDraft();
        // Someone else changed it: read it again, so Try again uses their revision.
        if (text(error?.data?.code) === 'pipeline_changed') ctx.reloadMap?.();
        return;
      }
      if (edit !== mine) return;
      remember(mine.template, Number(p.revision) || 0, Number(result?.revision) || 0, mine.op === 'rename' ? ctx.L('ov_did_rename_to', 'Renamed {old} to {name}', { old: text(stageById(p, mine.stageId)?.title), name: mine.title }) : ctx.L('ov_did_add', 'Added {name}', { name: mine.title }), mine.apply ? 'open' : 'none');
      // The new board takes the placeholder's place: its key changes to the saved stage's before the map is read, so
      // the glide matches it to itself (no flash, no jump); the placeholder is dropped once the map has the stage.
      if (mine.op !== 'rename') {
        mine.savedId = text(result?.stage_id);
        const el = host.querySelector('.crm-ov-bd.is-draft');
        if (el && mine.savedId) el.dataset.ovBoard = `st:${PRE(mine.k)}${mine.savedId}`;
      }
      await reread();
      if (edit === mine) { edit = null; render(-1, true); }
    }
    /** Plain words for a failed stage edit, by the server's `code`; the detail goes to the console. */
    function editError(error){
      const L = ctx.L, code = text(error?.data?.code), status = Number(error?.status) || 0;
      console.warn('[crm overview] stage edit not saved', status, code, error?.data || error);
      if (code === 'pipeline_changed') return L('ov_err_changed', 'Someone else changed this pipeline. Reload to see their change.');
      if (status === 403) return L('ov_err_forbidden', 'You can’t edit this pipeline.');
      if (code === 'pipeline_stage_in_use') return L('ov_err_in_use', 'Something else in this pipeline uses this stage, so it can’t be removed yet.');
      if (code === 'pipeline_stage_last') return L('ov_err_last', 'A pipeline needs at least one stage.');
      if (code === 'pipeline_stage_not_found') return L('ov_err_gone', 'That stage is no longer in this pipeline.');
      return L('ov_err_generic', 'That didn’t save. Try again.');
    }
    /**
     * The placeholder in a level's data, so every layout (boards, phone, router) draws it like any stage: after a stage
     * (a column of its own just after), before one, or beside one (its column), with the arrows it will have.
     */
    const drafted = new WeakMap();
    function withDraft(p, k){
      const d = edit;
      if (!d || d.op === 'rename' || d.k !== k || d.template !== text(p.template_id)) return p;
      if (d.savedId && stageById(p, d.savedId)) return p;
      const at = stageById(p, d.stageId); if (!at) return p;
      const memo = drafted.get(p);
      if (memo && memo.d === d && memo.title === d.title && memo.color === d.color && memo.phase === d.phase) return memo.q;
      const id = '__draft', col = Number(at.column) || 0, edges = arr(p.edges);
      const s = { id, title: d.title, color: d.color, icon: at.icon, column: d.op === 'insert_after' ? col + 0.5 : d.op === 'insert_before' ? col - 0.5 : col, count: 0, value_cents: 0, avg_days_in_stage: null, automations: { total: 0, by_topic: {} }, automation_list: [], draft: true };
      let next;
      if (d.op === 'insert_after') next = [...edges.filter((e) => e.from !== at.id), { from: at.id, to: id, kind: 'order' }, ...edges.filter((e) => e.from === at.id).map((e) => ({ ...e, from: id }))];
      else if (d.op === 'insert_before') next = [...edges.filter((e) => e.to !== at.id), ...edges.filter((e) => e.to === at.id).map((e) => ({ ...e, to: id })), { from: id, to: at.id, kind: 'order' }];
      else next = [...edges, ...edges.filter((e) => e.to === at.id).map((e) => ({ ...e, to: id })), ...edges.filter((e) => e.from === at.id).map((e) => ({ ...e, from: id }))];
      const stages = [...arr(p.stages)]; stages.splice(stages.indexOf(at) + (d.op === 'insert_before' ? 0 : 1), 0, s);
      const q = { ...p, stages, edges: next };
      drafted.set(p, { d, title: d.title, color: d.color, phase: d.phase, q });
      return q;
    }
    /** What a stage's board shows below its name while it is edited: checking, the question, saving, or the error. */
    function editStateHtml(s, k){
      const d = edit; if (!d || d.k !== k || !(s.draft || (d.op === 'rename' && d.stageId === s.id))) return '';
      const L = ctx.L, esc = escHtml;
      if (d.phase === 'checking' || d.phase === 'saving') return `<div class="crm-ov-bd-state is-pending" role="status"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>${esc(d.phase === 'saving' ? L('ov_saving', 'Saving…') : L('ov_apply_counting', 'Checking the leads in this pipeline…'))}</div>`;
      if (d.phase === 'confirm') return `<div class="crm-ov-bd-state is-ask"><p>${esc(L('ov_apply_title', 'Also apply to the {n} leads already in this pipeline?', { n: d.n }))}</p><div><button type="button" class="is-primary" data-ov-apply="no">${esc(L('ov_apply_no', 'No, new leads only'))}</button><button type="button" data-ov-apply="yes">${esc(L('ov_apply_yes', 'Yes, all {n}', { n: d.n }))}</button></div></div>`;
      if (d.phase === 'error') return `<div class="crm-ov-bd-state is-error" role="alert"><p>${esc(d.error)}</p><div><button type="button" class="is-primary" data-ov-retry>${esc(L('ov_retry', 'Try again'))}</button><button type="button" data-ov-draft-cancel>${esc(L('ov_cancel', 'Cancel'))}</button></div></div>`;
      return '';
    }
    const DRAFT_COLORS = ['#2563eb', '#7c3aed', '#0891b2', '#059669', '#d97706', '#dc2626'];
    /** The placeholder board: dashed, in the pipeline's colour, its name typed on it, colours as small swatches. */
    function draftBoardHtml(p, s, k){
      const L = ctx.L, esc = escHtml, d = edit, busy = d.phase !== 'name' && d.phase !== 'error';
      const swatches = [...new Set([safeColor(pipelineColor(p.template_id)), ...DRAFT_COLORS])].slice(0, 6).map((c) => `<button type="button" class="crm-ov-swatch${c === d.color ? ' is-on' : ''}" data-ov-draft-color="${esc(c)}" style="--sw:${esc(safeColor(c))}" aria-label="${esc(L('ov_stage_color', 'Colour {c}', { c }))}"${busy ? ' disabled' : ''}></button>`).join('');
      return `<div class="crm-ov-bd is-draft${busy ? ' is-pending' : ''}" data-ov-stage="__draft" data-ov-board="st:${esc(PRE(k))}__draft" style="--stage-color:${esc(safeColor(d.color))}"><div class="crm-ov-bd-head is-edit"><span class="crm-ov-bd-title"><input class="crm-ov-bd-name" data-ov-draft-name value="${esc(d.title)}" placeholder="${esc(L('ov_stage_name', 'Stage name'))}" aria-label="${esc(L('ov_stage_name', 'Stage name'))}" spellcheck="false"${busy ? ' readonly' : ''}></span>${d.phase === 'name' ? `<span class="crm-ov-swatches">${swatches}</span>` : ''}</div>${editStateHtml(s, k)}</div>`;
    }
    /** The automation editor (automation-editor.js), for a stage or one automation; the map is read again after a save. */
    function openEditor(target, entry){
      const AE = window.FirstMateAutomationEditor;
      if (!AE?.open) { ctx.openAutomations?.(target.ref ? {} : { template_id: target.scope_template_id, stage_id: target.stage_id }); return; }
      // Whether this person may change it is the editor's own server reads (manage_company_settings), never edit mode.
      // A save that changed a pipeline on screen joins the undo stack (its revision before and after).
      const before = new Map(allPipelines().map((x) => [text(x.template_id), Number(x.revision) || 0]));
      AE.open({ organizationId: ctx.orgId, target, ...(entry ? { entry } : {}), onSaved: () => reread().then(() => {
        for (const x of allPipelines()) { const was = before.get(text(x.template_id)); if (was && Number(x.revision) > was) remember(text(x.template_id), was, Number(x.revision), ctx.L('ov_did_automation', 'Changed automations')); }
      }) });
    }
    /** A new automation on the stage whose + line was clicked (on its board or in its popover). */
    function addAutomation(el){ const [template, stage, phase] = el.dataset.ovAddAuto.split('|'); openEditor({ scope_template_id: template, stage_id: stage, ...(phase ? { phase } : {}) }); }
    function reread(){ glideNext = true; return Promise.resolve(ctx.reloadMap?.()); }
    /** A small panel by the control: the dashboard's popover (a tray on a phone, through the same layer). */
    function ask(anchor, html, wire, width = 300){
      const el = document.createElement('div'); el.className = 'crm-ov-ask'; el.innerHTML = html;
      return new Promise((resolve) => {
        let done = false;
        const finish = (v) => { if (done) return; done = true; pop?.close?.(); resolve(v); };
        const pop = window.FirstMateDashboard?.popover?.(anchor, el, { tray: () => phoneMode, width, from: host, placement: 'below', align: 'center', bounds: boundsOf(host), onClose: () => finish(null) });
        if (!pop) { resolve(null); return; }
        wire(el, finish);
      });
    }
    /**
     * Removing a stage (Jack, 2026-12-15; docs/architecture/crm-overview.md "Removing a stage"): the panel by the menu
     * reads what the stage holds (`GET …/stages/:id/impact`) and asks only what it needs: where its leads go (another
     * stage, stay where they are, or lost), what happens to its automations (move or delete), what else sends leads to it
     * (point it elsewhere or delete), and what the stages after it follow (as before it, or picked). Other places that
     * name it are warnings (a view of the person's own can be updated). Remove stays off until every needed choice is
     * made. With nothing affected it is the plain confirmation. The leads question ("also apply to the N leads already
     * in this pipeline") is the same as for every edit.
     */
    function askRemove(anchor, k, id){
      const L = ctx.L, esc = escHtml, p = levels()[k]?.p, s = stageById(p || {}, id), template = text(p?.template_id); if (!s || !template) return;
      const n = leadCount(template), bareId = text(id).startsWith(`${template}:`) ? text(id).slice(template.length + 1) : text(id);
      const others = arr(p.stages).filter((x) => x.id !== s.id && !x.draft);
      const bareOf = (sid) => text(sid).startsWith(`${template}:`) ? text(sid).slice(template.length + 1) : text(sid);
      const stageOptions = (pick) => others.map((x) => `<option value="${esc(bareOf(x.id))}"${bareOf(x.id) === pick ? ' selected' : ''}>${esc(x.title)}</option>`).join('');
      const actions = `<div class="crm-ov-ask-actions"><button type="button" data-ov-ask-no>${esc(L('ov_cancel', 'Cancel'))}</button><button type="button" class="is-danger" data-ov-ask-yes>${esc(L('ov_remove', 'Remove'))}</button></div>`;
      ask(anchor, `<h4>${esc(L('ov_remove_title', 'Remove {name}?', { name: s.title }))}</h4><div data-ov-rm-body><p class="crm-ov-ask-wait"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i> ${esc(L('ov_rm_reading', 'Checking what this stage holds…'))}</p></div><div data-ov-ask-leads></div>${actions}`, (el, finish) => {
        const yes = el.querySelector('[data-ov-ask-yes]'), body = el.querySelector('[data-ov-rm-body]'), leads = el.querySelector('[data-ov-ask-leads]');
        let impact = null;
        yes.disabled = true;
        const prev = arr(p.edges).find((e) => e.to === s.id)?.from, next = arr(p.edges).find((e) => e.from === s.id && stageById(p, e.to))?.to;
        const fallback = bareOf(prev || next || others[0]?.id || '');
        const radio = (group, value, label, extra = '') => `<label class="crm-ov-rm-opt"><input type="radio" name="ov-rm-${group}" value="${value}"><span>${esc(label)}</span>${extra}</label>`;
        const section = (key, title, inner) => `<fieldset class="crm-ov-rm-sec" data-ov-rm="${key}"><legend>${esc(title)}</legend>${inner}</fieldset>`;
        const draw = (im) => {
          impact = im; const parts = [], needs = arr(im.needs_choices);
          if (im.last_stage) { body.innerHTML = `<p class="crm-ov-ask-err" role="alert">${esc(L('ov_err_last', 'A pipeline needs at least one stage.'))}</p>`; return; }
          const lc = Number(obj(im.leads).count) || 0, ac = Number(obj(im.automations).count) || 0, ic = Number(obj(im.inbound).count) || 0;
          if (needs.includes('leads') || lc) {
            const opts = arr(obj(im.leads).options);
            parts.push(section('leads', (lc === 1 ? L('ov_rm_leads_one', '1 lead is in this stage') : L('ov_rm_leads', '{n} leads are in this stage', { n: lc })),
              (opts.includes('move') ? radio('leads', 'move', L('ov_rm_leads_move', 'Move them to'), `<select data-ov-rm-to="leads">${stageOptions(fallback)}</select>`) : '')
              + (opts.includes('leave') ? radio('leads', 'leave', L('ov_rm_leads_leave', 'Leave them where they are')) : '')
              + (opts.includes('lost') ? radio('leads', 'lost', L('ov_rm_leads_lost', 'Mark them lost'), `<input type="text" data-ov-rm-reason placeholder="${esc(L('ov_rm_reason', 'Reason'))}" maxlength="500">`) : '')));
          }
          if (needs.includes('automations') || ac) {
            const names = arr(obj(im.automations).items).slice(0, 4).map((a) => text(a.title)).filter(Boolean);
            parts.push(section('automations', (ac === 1 ? L('ov_rm_autos_one', '1 automation acts in this stage') : L('ov_rm_autos', '{n} automations act in this stage', { n: ac })),
              (names.length ? `<p class="crm-ov-rm-names">${esc(names.join(' · '))}${ac > names.length ? ' …' : ''}</p>` : '')
              + radio('automations', 'move', L('ov_rm_autos_move', 'Move them to'), `<select data-ov-rm-to="automations">${stageOptions(fallback)}</select>`)
              + radio('automations', 'delete', L('ov_rm_autos_delete', 'Delete them'))));
          }
          if (needs.includes('inbound') || ic) {
            const names = arr(obj(im.inbound).items).slice(0, 4).map((x) => text(x.template_name) ? `${text(x.title)} (${text(x.template_name)})` : text(x.title)).filter(Boolean);
            parts.push(section('inbound', (ic === 1 ? L('ov_rm_inbound_one', '1 other thing sends leads to this stage') : L('ov_rm_inbound', '{n} other things send leads to this stage', { n: ic })),
              (names.length ? `<p class="crm-ov-rm-names">${esc(names.join(' · '))}${ic > names.length ? ' …' : ''}</p>` : '')
              + radio('inbound', 'retarget', L('ov_rm_inbound_retarget', 'Send them to'), `<select data-ov-rm-to="inbound">${stageOptions(fallback)}</select>`)
              + radio('inbound', 'delete', L('ov_rm_inbound_delete', 'Delete them'))));
          }
          const out = arr(obj(im.arrows).out), reconnect = arr(obj(im.arrows).reconnect);
          if (out.length) {
            const follows = (deps) => deps.length ? deps.map((d) => text(stageById(p, d)?.title || stageById(p, `${template}:${d}`)?.title || others.find((x) => bareOf(x.id) === d)?.title) || d).join(', ') : L('ov_rm_start', 'the start of the pipeline');
            const picks = out.map((o) => { const now = arr(reconnect.find((r) => r.stage_id === o.stage_id)?.depends_on)[0] || ''; return `<label class="crm-ov-rm-pick">${esc(o.title)} <span>${esc(L('ov_rm_follows', 'follows'))}</span><select data-ov-rm-dep="${esc(o.stage_id)}"><option value="">${esc(L('ov_rm_start', 'the start of the pipeline'))}</option>${others.filter((x) => bareOf(x.id) !== o.stage_id).map((x) => `<option value="${esc(bareOf(x.id))}"${bareOf(x.id) === now ? ' selected' : ''}>${esc(x.title)}</option>`).join('')}</select></label>`; }).join('');
            parts.push(section('arrows', L('ov_rm_arrows', 'The stages after it'),
              radio('arrows', 'reconnect', out.map((o) => L('ov_rm_reconnect', '{name} follows {prev}', { name: o.title, prev: follows(arr(reconnect.find((r) => r.stage_id === o.stage_id)?.depends_on)) })).join('; '))
              + radio('arrows', 'pick', L('ov_rm_pick', 'Choose what they follow'), `<div class="crm-ov-rm-picks">${picks}</div>`)));
          }
          const refs = arr(obj(im.references).items), fixable = refs.filter((r) => r.fixable);
          if (refs.length) parts.push(`<div class="crm-ov-rm-warn" role="note"><p><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${esc(L('ov_rm_refs', 'Also named in: {names}', { names: refs.slice(0, 5).map((r) => text(r.name) || text(r.id)).join(', ') + (refs.length > 5 ? ' …' : '') }))}</p>${fixable.length ? `<label><input type="checkbox" data-ov-rm-fix><span>${esc(L('ov_rm_fix', 'Update my views to the stage the leads go to'))}</span></label>` : ''}</div>`);
          const sibs = arr(im.parallel_siblings);
          if (sibs.length) parts.push(`<p class="crm-ov-rm-note">${esc(L('ov_rm_siblings', '{names} stays; it no longer runs beside this stage.', { names: sibs.map((x) => text(x.title)).join(', ') }))}</p>`);
          body.innerHTML = parts.length ? parts.join('') : `<p>${esc(L('ov_remove_body_empty', 'Nothing is in this stage. It leaves the pipeline.'))}</p>`;
          // Defaults: the arrows reconnect as before; everything else is the person's choice.
          const re = body.querySelector('input[name="ov-rm-arrows"][value="reconnect"]'); if (re) re.checked = true;
          check();
        };
        const val = (group) => body.querySelector(`input[name="ov-rm-${group}"]:checked`)?.value || '';
        const to = (group) => text(body.querySelector(`[data-ov-rm-to="${group}"]`)?.value);
        // Every choice the stage needs is made (and lost has a reason, a move a stage).
        function check(){
          if (!impact || impact.last_stage) { yes.disabled = true; return; }
          const needs = arr(impact.needs_choices), ok = needs.every((key) => {
            const v = val(key); if (!v) return false;
            if (v === 'move' || (key === 'inbound' && v === 'retarget')) return !!to(key);
            if (v === 'lost') return !!text(body.querySelector('[data-ov-rm-reason]')?.value);
            return true;
          });
          yes.disabled = !ok;
          body.querySelectorAll('.crm-ov-rm-sec').forEach((sec) => sec.classList.toggle('is-done', !!val(sec.dataset.ovRm)));
        }
        function choices(){
          const c = {};
          const lv = val('leads'); if (lv) c.leads = lv === 'move' ? { action: 'move', to_stage_id: to('leads') } : lv === 'lost' ? { action: 'lost', reason: text(body.querySelector('[data-ov-rm-reason]')?.value) } : { action: 'leave' };
          const av = val('automations'); if (av) c.automations = av === 'move' ? { action: 'move', to_stage_id: to('automations') } : { action: 'delete' };
          const iv = val('inbound'); if (iv) c.inbound = iv === 'retarget' ? { action: 'retarget', to_stage_id: to('inbound') } : { action: 'delete' };
          if (val('arrows') === 'pick') { const depends_on = {}; body.querySelectorAll('[data-ov-rm-dep]').forEach((sel) => { depends_on[sel.dataset.ovRmDep] = sel.value ? [sel.value] : []; }); c.arrows = { action: 'pick', depends_on }; }
          else c.arrows = { action: 'reconnect' };
          if (body.querySelector('[data-ov-rm-fix]')?.checked) c.references = { fix: true, ...(to('leads') && lv === 'move' ? { to_stage_id: to('leads') } : to('inbound') ? { to_stage_id: to('inbound') } : {}) };
          return c;
        }
        body.addEventListener('change', check); body.addEventListener('input', check);
        // Choosing a stage in a select chooses its option.
        body.addEventListener('focusin', (e) => { const opt = e.target.closest('.crm-ov-rm-opt'); const r = opt && e.target !== opt.querySelector('input[type=radio]') && opt.querySelector('input[type=radio]'); if (r && !r.checked) { r.checked = true; check(); } });
        const showError = (msg) => { el.querySelector('.crm-ov-ask-err')?.remove(); el.querySelector('.crm-ov-ask-actions').insertAdjacentHTML('beforebegin', `<p class="crm-ov-ask-err" role="alert">${esc(msg)}</p>`); };
        request(`${pipelinePath(ctx.orgId, template)}/stages/${encodeURIComponent(bareId)}/impact`).then((r) => draw(obj(r?.impact)), (error) => {
          console.warn('[crm overview] stage impact', error?.status, error?.data || error);
          body.innerHTML = `<p>${esc(L('ov_remove_body', 'The stage leaves this pipeline, with the automations that act in it.'))}</p>`;
          impact = { needs_choices: [] }; yes.disabled = false;
        });
        Promise.resolve(n).then((count) => { leads.innerHTML = count ? `<label><input type="checkbox" data-ov-ask-apply><span>${esc(L('ov_apply_existing', 'Apply to the {n} leads already here', { n: count }))}</span></label>` : ''; });
        yes.addEventListener('click', async () => {
          yes.disabled = true;
          const apply = el.querySelector('[data-ov-ask-apply]')?.checked ? 'open' : 'none', revision = Number(impact?.revision) || Number(p.revision) || 0;
          try { const done = await stageWrite(ctx.orgId, template, { op: 'remove', stage_id: bareId, expected_revision: revision, apply_to_instances: apply, choices: choices() }); remember(template, revision, Number(done?.revision) || 0, L('ov_did_remove', 'Removed {name}', { name: s.title }), apply); }
          catch (error) {
            const code = text(error?.data?.code);
            if (code === 'choices_required' && error?.data?.impact) { draw(obj(error.data.impact)); showError(L('ov_rm_choose', 'Choose what happens to what this stage holds.')); return; }
            showError(code === 'choices_lost_not_sales' ? L('ov_rm_lost_not_sales', 'Only leads in a sales pipeline can be marked lost.') : editError(error));
            if (code === 'pipeline_changed') ctx.reloadMap?.();
            check(); return;
          }
          finish(true); reread();
        });
        el.querySelector('[data-ov-ask-no]').addEventListener('click', () => finish(false));
        setTimeout(() => el.querySelector('[data-ov-ask-no]').focus(), 0);
      }, 380);
    }
    // ---- Undo and redo ----------------------------------------------------------------------------------------------
    // Jack, 2026-12-15: Ctrl+Z / Ctrl+Shift+Z (Cmd on a Mac) undo and redo the person's own pipeline edits made here, one
    // stack per pipeline kept for the tab (sessionStorage). An edit is the pipeline's version before and after it; undo
    // restores the version before (POST …/restore with the current revision, so someone else's change in between is a
    // plain refusal, never overwritten) and redo the one after. The leads question is not asked again: the edit's answer
    // is reused. Never while a field has focus. docs/architecture/crm-overview.md "Undo and redo".
    const UNDO_MAX = 30;
    const undoKey = (template) => `crm-ov-undo:${text(ctx.orgId)}:${template}`;
    function undoStack(template){
      try { const v = JSON.parse(sessionStorage.getItem(undoKey(template)) || 'null'); if (v && Array.isArray(v.undo) && Array.isArray(v.redo)) return v; } catch {}
      return { undo: [], redo: [] };
    }
    function keepStack(template, v){ try { sessionStorage.setItem(undoKey(template), JSON.stringify(v)); } catch {} }
    /** One edit made here: `before` and `after` are the pipeline's revisions; `what` says it in words. */
    function remember(template, before, after, what, apply = 'none'){
      if (!template || !(Number(before) > 0) || !(Number(after) > Number(before))) return;
      const v = undoStack(template);
      v.undo.push({ before: Number(before), after: Number(after), what: text(what), apply: apply === 'open' ? 'open' : 'none', t: Date.now() });
      if (v.undo.length > UNDO_MAX) v.undo.splice(0, v.undo.length - UNDO_MAX);
      v.redo = []; keepStack(template, v);
    }
    /** A placement (or Reset layout): the widget's layout before and after; undo sets it back, no server. */
    function rememberLayout(template, before, after, what){
      const v = undoStack(template);
      v.undo.push({ kind: 'layout', before: before || null, after: after || null, what: text(what), t: Date.now() });
      if (v.undo.length > UNDO_MAX) v.undo.splice(0, v.undo.length - UNDO_MAX);
      v.redo = []; keepStack(template, v);
    }
    const revisionOf = (template) => Number(allPipelines().find((x) => text(x.template_id) === template)?.revision) || 0;
    function restoreTo(template, version, apply){
      // The edit's answer about running leads goes with it ("none" is the route's default, so it is left out).
      return request(`${pipelinePath(ctx.orgId, template)}/restore`, { method: 'POST', body: { version, expected_revision: revisionOf(template), ...(apply === 'open' ? { apply_to_instances: 'open' } : {}) } });
    }
    let undoing = false;
    async function undoRedo(redo){
      if (undoing) return;
      // The newest edit among the pipelines on screen.
      const shown = [...new Set(levels().map((l) => text(l?.p?.template_id)).filter(Boolean))];
      let pick = null;
      for (const template of shown) {
        const v = undoStack(template), list = redo ? v.redo : v.undo, last = list[list.length - 1];
        if (last && (!pick || last.t > pick.entry.t)) pick = { template, v, entry: last };
      }
      if (!pick) return;
      const { template, v, entry } = pick, L = ctx.L;
      if (entry.kind === 'layout') {
        (redo ? v.redo : v.undo).pop(); (redo ? v.undo : v.redo).push({ ...entry, t: Date.now() }); keepStack(template, v);
        glide(() => { setLayout(template, redo ? entry.after : entry.before); render(-1, true); });
        toast(redo ? L('ov_redone', 'Redone: {what}', { what: entry.what }) : L('ov_undone', 'Undone: {what}', { what: entry.what }), redo ? L('ov_undo', 'Undo') : L('ov_redo', 'Redo'), () => undoRedo(!redo));
        return;
      }
      undoing = true;
      try {
        await restoreTo(template, redo ? entry.after : entry.before, entry.apply);
        (redo ? v.redo : v.undo).pop();
        // The other side now restores from where this restore left the pipeline (a restore is a new version).
        await reread();
        const now = revisionOf(template), moved = { ...entry, t: Date.now() };
        if (redo) { moved.after = now; v.undo.push(moved); } else { moved.before = now; v.redo.push(moved); }
        keepStack(template, v);
        toast(redo ? L('ov_redone', 'Redone: {what}', { what: entry.what }) : L('ov_undone', 'Undone: {what}', { what: entry.what }), redo ? L('ov_undo', 'Undo') : L('ov_redo', 'Redo'), () => undoRedo(!redo));
      } catch (error) {
        const code = text(error?.data?.code);
        console.warn('[crm overview] undo', error?.status, code, error?.data || error);
        if (code === 'pipeline_changed') { (redo ? v.redo : v.undo).length = 0; keepStack(template, v); ctx.reloadMap?.(); }
        toast(code === 'pipeline_changed' ? L('ov_undo_changed', 'This pipeline changed since, so that can’t be undone here.') : Number(error?.status) === 403 ? L('ov_err_forbidden', 'You can’t edit this pipeline.') : L('ov_undo_failed', 'That couldn’t be undone. Try again.'));
      } finally { undoing = false; }
    }
    // A small message at the bottom, with one action (Redo or Undo); it stays a few seconds.
    let toastEl = null, toastTimer = 0;
    function toast(message, actionLabel, action){
      toastEl?.remove(); clearTimeout(toastTimer);
      const el = toastEl = document.createElement('div');
      el.className = 'crm-ov-toast'; el.setAttribute('role', 'status');
      el.innerHTML = `<span>${escHtml(message)}</span>${action ? `<button type="button">${escHtml(actionLabel)}</button>` : ''}`;
      el.querySelector('button')?.addEventListener('click', () => { el.remove(); action(); });
      document.body.appendChild(el);
      toastTimer = setTimeout(() => el.remove(), action ? 6000 : 4000);
    }
    function onUndoKey(event){
      if (!(event.ctrlKey || event.metaKey) || event.altKey || String(event.key).toLowerCase() !== 'z' && String(event.key).toLowerCase() !== 'y') return;
      if (!host.isConnected || !host.getClientRects().length) return;
      // Only for the page itself or the overview: never in a field, and never inside another app or dialog.
      const t = event.target;
      if (t?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
      if (t && t !== document.body && t !== document.documentElement && !host.contains(t)) return;
      const redo = String(event.key).toLowerCase() === 'y' || event.shiftKey;
      event.preventDefault();
      undoRedo(redo);
    }
    document.addEventListener('keydown', onUndoKey);
    // ---- History ----------------------------------------------------------------------------------------------------
    // Jack, 2026-12-15: in edit mode the ⋯ menu has History…: the pipeline's versions, newest first, with who, when and
    // what changed in words (`GET …/versions`), and Restore this version on each older one (`POST …/restore`, a new
    // version: history only grows). The boards glide to the restored pipeline; the restore joins the undo stack.
    // With hand-offs open, a row of names picks which pipeline's history.
    let historyShown = 30;
    function openHistory(anchor, template){
      const L = ctx.L, esc = escHtml;
      const shown = levels().map((l) => l?.p).filter((p) => p && canEdit(p) && text(p.template_id));
      const p = shown.find((x) => text(x.template_id) === template) || shown[0]; if (!p) return;
      const tid = text(p.template_id);
      const when = (at) => { const d = new Date(at); return Number.isNaN(+d) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
      const tabs = shown.length > 1 ? `<div class="crm-ov-hist-tabs" role="tablist">${shown.map((x) => `<button type="button" role="tab" aria-selected="${text(x.template_id) === tid}" data-ov-hist-tab="${esc(text(x.template_id))}">${esc(pipelineName(x.template_id) || x.label)}</button>`).join('')}</div>` : '';
      ask(anchor, `<h4>${esc(L('ov_hist_title', 'History of {name}', { name: pipelineName(tid) || p.label }))}</h4>${tabs}<div class="crm-ov-hist" data-ov-hist><p class="crm-ov-ask-wait"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i> ${esc(L('ov_hist_reading', 'Reading its versions…'))}</p></div><div class="crm-ov-ask-actions"><button type="button" data-ov-ask-no>${esc(L('ov_close', 'Close'))}</button></div>`, (el, finish) => {
        const list = el.querySelector('[data-ov-hist]');
        let data = null;
        const draw = () => {
          const versions = arr(data?.versions), current = Number(data?.current) || 0;
          if (!versions.length) { list.innerHTML = `<p>${esc(L('ov_hist_none', 'No versions yet.'))}</p>`; return; }
          list.innerHTML = `<ol>${versions.slice(0, historyShown).map((v) => {
            const now = Number(v.version) === current, who = text(v.author_name) || (v.by === 'system' ? L('ov_hist_system', 'FirstMate') : L('ov_hist_someone', 'Someone'));
            const changes = arr(v.changes).slice(0, 6).map((c) => `<li>${esc(c)}</li>`).join('') + (arr(v.changes).length > 6 ? `<li>${esc(L('ov_hist_more', 'and {n} more', { n: arr(v.changes).length - 6 }))}</li>` : '');
            return `<li class="crm-ov-hist-row${now ? ' is-now' : ''}" data-ov-hist-version="${Number(v.version)}"><div class="crm-ov-hist-head"><b>${esc(L('ov_hist_version', 'Version {n}', { n: Number(v.version) }))}</b><span>${esc(who)} · ${esc(when(v.at))}</span>${now ? `<em>${esc(L('ov_hist_now', 'Now'))}</em>` : `<button type="button" data-ov-hist-restore="${Number(v.version)}">${esc(L('ov_hist_restore', 'Restore this version'))}</button>`}</div><ul>${changes}</ul></li>`;
          }).join('')}</ol>${versions.length > historyShown ? `<button type="button" class="crm-ov-hist-older" data-ov-hist-older>${esc(L('ov_hist_older', 'Show older versions'))}</button>` : ''}`;
        };
        request(`${pipelinePath(ctx.orgId, tid)}/versions`).then((r) => { data = r; draw(); }, (error) => {
          console.warn('[crm overview] versions', error?.status, error?.data || error);
          list.innerHTML = `<p class="crm-ov-ask-err" role="alert">${esc(Number(error?.status) === 403 ? L('ov_err_forbidden', 'You can’t edit this pipeline.') : L('ov_hist_failed', 'Its history couldn’t be read. Try again.'))}</p>`;
        });
        el.addEventListener('click', async (e) => {
          const tab = e.target.closest('[data-ov-hist-tab]');
          if (tab && tab.dataset.ovHistTab !== tid) { finish(false); openHistory(anchor, tab.dataset.ovHistTab); return; }
          if (e.target.closest('[data-ov-hist-older]')) { historyShown += 30; draw(); return; }
          const go = e.target.closest('[data-ov-hist-restore]'); if (!go) return;
          const version = Number(go.dataset.ovHistRestore), before = Number(data?.current) || revisionOf(tid);
          go.disabled = true; go.innerHTML = `<i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>`;
          try {
            const done = await request(`${pipelinePath(ctx.orgId, tid)}/restore`, { method: 'POST', body: { version, expected_revision: before } });
            const what = L('ov_did_restore', 'Restored version {n}', { n: version });
            remember(tid, before, Number(done?.revision) || 0, what);
            finish(true); await reread();
            toast(what, L('ov_undo', 'Undo'), () => undoRedo(false));
          } catch (error) {
            const code = text(error?.data?.code);
            el.querySelector('.crm-ov-ask-err')?.remove();
            el.querySelector('.crm-ov-ask-actions').insertAdjacentHTML('beforebegin', `<p class="crm-ov-ask-err" role="alert">${esc(code === 'pipeline_changed' ? L('ov_err_changed', 'Someone else changed this pipeline. Reload to see their change.') : editError(error))}</p>`);
            if (code === 'pipeline_changed') { ctx.reloadMap?.(); request(`${pipelinePath(ctx.orgId, tid)}/versions`).then((r) => { data = r; draw(); }, () => {}); }
            else { go.disabled = false; go.textContent = L('ov_hist_restore', 'Restore this version'); }
          }
        });
        el.querySelector('[data-ov-ask-no]').addEventListener('click', () => finish(false));
      }, 400);
    }
    function onHistory(event){ openHistory(event.detail?.anchor || host, ''); }
    // ---- Placing boards by hand -------------------------------------------------------------------------------------
    // Jack, 2026-12-15: in edit mode a board's header pressed and held (about 200 ms, or moved a few px with a mouse)
    // lifts the board; the others glide aside and the arrows re-route live as it passes (the level is drawn with the
    // board in the slot under the pointer, marked as the drop place). It drops above or below a board in a column,
    // between two columns (a new column) or after the last; sources may go in any column. Escape puts it back. The
    // result is the Pipeline widget's `options.layout[template_id]`: { boardKey: { c, o } } (column and order, keys
    // without the level prefix), saved with the view like any widget option; boards it does not name stay where the
    // map puts them. Reset layout (⋯) forgets it; Ctrl+Z undoes a placement.
    const baseKey = (key) => text(key).replace(/^(st:|oc:)~\d+~/, '$1');
    const layouts = () => obj(obj(ctx.options).layout);
    // The placements on screen: another view of the same pipeline has its own, and that alone draws it again (update).
    let placedAs = '{}';
    function layoutOf(template){ return drag && drag.template === template && drag.layout ? drag.layout : obj(layouts()[template]); }
    /** The level's groups with the person's placements applied: placed boards to their column and order, the rest kept. */
    function placedGroups(groups, template, keyOf){
      const lay = layoutOf(template); if (!Object.keys(lay).length) return groups;
      // A source with no place of its own goes where its route's group was placed (it unfolds there, slotOf).
      const want = (x) => { const v = lay[baseKey(keyOf(x))] || (x.kind === 'source' && !x.it.group && !x.it.more && !x.it.entry ? lay[`sg:${routeOf(x.it)}`] : null); return v && Number.isInteger(Number(v.c)) && Number(v.c) >= 0 && Number(v.c) < 40 ? v : null; };
      const n = Math.max(groups.length, ...groups.flat().map((x) => (Number(want(x)?.c) || 0) + 1));
      const cols = Array.from({ length: n }, () => []);
      groups.forEach((c, ci) => c.forEach((x, ri) => { const v = want(x); cols[v ? Number(v.c) : ci].push({ x, o: v && Number.isFinite(Number(v.o)) ? Number(v.o) : ri + 0.5, ri }); }));
      return cols.map((c) => c.sort((a, b) => a.o - b.o || a.ri - b.ri).map((e) => e.x)).filter((c) => c.length);
    }
    function setLayout(template, value){
      const next = { ...layouts() };
      if (value && Object.keys(value).length) next[template] = value; else delete next[template];
      const options = { ...obj(ctx.options) };
      if (Object.keys(next).length) options.layout = next; else delete options.layout;
      placedAs = JSON.stringify(next); // who calls this draws it, with its glide
      ctx.change?.({ options });
    }
    let drag = null, press = null, swallowClick = false;
    const DRAG_HOLD = 200, DRAG_MOVE = 5;
    function onDragDown(event){
      if (event.button !== 0 || !editing || !boardMode || phoneMode || drag) return;
      const t = event.target, head = t.closest?.('.crm-ov-bd-head, .fm-stage-head, .crm-ov-src');
      const el = head?.closest('[data-ov-board]'), seg = el?.closest('.crm-ov-bseg[data-ov-level]');
      if (!el || !seg || !host.contains(el) || el.classList.contains('is-draft') || t.closest('.fm-stage-menu, input, select, textarea, [data-ov-rename]')) return;
      const k = Number(seg.dataset.ovLevel), p = levels()[k]?.p; if (!p || !canEdit(p)) return;
      press = { el, k, p, x: event.clientX, y: event.clientY, id: event.pointerId, touch: event.pointerType === 'touch', timer: setTimeout(() => press && startDrag(press.x, press.y), DRAG_HOLD) };
      window.addEventListener('pointermove', onDragMove, true);
      window.addEventListener('pointerup', onDragUp, true);
      window.addEventListener('pointercancel', onDragCancel, true);
    }
    function startDrag(x, y){
      const pr = press; press = null; clearTimeout(pr?.timer);
      if (!pr || !pr.el.isConnected) return;
      closeBoardPop(); closeMenu();
      const r = pr.el.getBoundingClientRect(), template = text(pr.p.template_id);
      const ghost = pr.el.cloneNode(true);
      ghost.classList.add('crm-ov-ghost'); ghost.removeAttribute('data-ov-board'); ghost.querySelectorAll('[data-ov-board]').forEach((n) => n.removeAttribute('data-ov-board'));
      Object.assign(ghost.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', zIndex: '2147482000', pointerEvents: 'none' });
      document.body.appendChild(ghost);
      drag = { k: pr.k, template, full: pr.el.dataset.ovBoard, key: baseKey(pr.el.dataset.ovBoard), ghost, dx: x - r.left, dy: y - r.top, before: layouts()[template] ? structuredClone(layouts()[template]) : null, layout: null, sig: '', at: null };
      host.classList.add('is-dragging-board');
      markDrag();
      moveDrag(x, y);
    }
    function markDrag(){ if (!drag) return; host.querySelector(`.crm-ov-bseg[data-ov-level="${drag.k}"] [data-ov-board="${CSS.escape(drag.full)}"]`)?.classList.add('is-drag-src'); }
    function onDragMove(event){
      if (press && !drag) {
        const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
        // A mouse starts on a small move; a finger that moves before the hold is scrolling.
        if (moved > DRAG_MOVE) { if (press.touch) cancelPress(); else startDrag(event.clientX, event.clientY); }
        return;
      }
      if (!drag) return;
      event.preventDefault();
      moveDrag(event.clientX, event.clientY);
    }
    /** The ghost follows the pointer; the slot under it is drawn (others glide, arrows re-route) when it changes. */
    function moveDrag(x, y){
      drag.ghost.style.transform = `translate(${x - drag.dx - parseFloat(drag.ghost.style.left)}px,${y - drag.dy - parseFloat(drag.ghost.style.top)}px)`;
      // After a redraw that moved the columns, wait for the pointer to travel a little before choosing again.
      if (drag.at && Math.hypot(x - drag.at.x, y - drag.at.y) < 18) return;
      const seg = host.querySelector(`.crm-ov-bseg[data-ov-level="${drag.k}"]`); if (!seg) return;
      const cols = [...seg.querySelectorAll('.crm-ov-bcol')].filter((c) => c.closest('.crm-ov-bseg') === seg);
      const keysIn = (c) => [...c.querySelectorAll('[data-ov-board]')].filter((b) => b.parentElement === c && b.dataset.ovBoard !== drag.full);
      const groups = cols.map((c) => keysIn(c).map((b) => ({ key: baseKey(b.dataset.ovBoard), rect: b.getBoundingClientRect() })));
      const rects = cols.map((c) => c.getBoundingClientRect());
      let ci = rects.findIndex((r) => x >= r.left && x <= r.right), fresh = false;
      if (ci < 0) { const after = rects.findIndex((r) => x < r.left); ci = after < 0 ? rects.length : after; fresh = true; }
      const list = groups.map((g) => g.map((b) => b.key));
      if (fresh) list.splice(ci, 0, [drag.key]);
      else list[ci].splice(groups[ci].filter((b) => (b.rect.top + b.rect.bottom) / 2 < y).length, 0, drag.key);
      const layout = {};
      list.filter((c) => c.length).forEach((c, i) => c.forEach((key, o) => { layout[key] = { c: i, o }; }));
      const sig = JSON.stringify(layout);
      if (sig === drag.sig) return;
      drag.sig = sig; drag.layout = layout; drag.at = { x, y };
      glide(() => { render(-1, true); markDrag(); });
    }
    function cancelPress(){ if (press) clearTimeout(press.timer); press = null; if (!drag) unlisten(); }
    function unlisten(){
      window.removeEventListener('pointermove', onDragMove, true);
      window.removeEventListener('pointerup', onDragUp, true);
      window.removeEventListener('pointercancel', onDragCancel, true);
    }
    function endDrag(keep){
      const d = drag; drag = null; unlisten();
      if (!d) return;
      d.ghost.remove(); host.classList.remove('is-dragging-board');
      swallowClick = true; setTimeout(() => { swallowClick = false; }, 0);
      const changed = keep && d.layout && JSON.stringify(d.layout) !== JSON.stringify(d.before || {});
      if (changed) {
        rememberLayout(d.template, d.before, d.layout, ctx.L('ov_did_place', 'Moved {name}', { name: boardName(d.full) }));
        setLayout(d.template, d.layout);
      }
      glide(() => render(-1, true));
    }
    function onDragUp(){ if (drag) endDrag(true); else cancelPress(); }
    function onDragCancel(){ if (drag) endDrag(false); else cancelPress(); }
    function onDragKey(event){ if (drag && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); endDrag(false); } }
    function onClickCapture(event){ if (swallowClick) { swallowClick = false; event.preventDefault(); event.stopPropagation(); } }
    const boardName = (full) => text(host.querySelector(`[data-ov-board="${CSS.escape(full)}"] [data-stage-title], [data-ov-board="${CSS.escape(full)}"] .crm-ov-src-title, [data-ov-board="${CSS.escape(full)}"] .crm-ov-bd-title`)?.textContent) || ctx.L('ov_board', 'the board');
    /** Reset layout (⋯): every pipeline on screen goes back to where the map puts its boards. */
    function onResetLayout(){
      for (const l of levels()) {
        const template = text(l?.p?.template_id), was = layouts()[template];
        if (template && was) { rememberLayout(template, structuredClone(was), null, ctx.L('ov_did_reset_layout', 'Reset the layout')); setLayout(template, null); }
      }
      glideNext = true;
    }
    /** Edit mode from the ⋯ menu. */
    function onEditToggle(){ editing = !editing; if (!editing && edit?.phase !== 'saving') edit = null; glide(() => render(-1, true)); }
    host.addEventListener('mouseover', onOver);
    host.addEventListener('mouseout', onOut);
    host.addEventListener('focusin', onFocus);
    host.addEventListener('click', onClick);
    host.addEventListener('keydown', onKey);
    host.addEventListener('focusout', onRename);
    host.addEventListener('input', onDraftInput);
    host.addEventListener('ov:edit-toggle', onEditToggle);
    host.addEventListener('ov:history', onHistory);
    host.addEventListener('ov:reset-layout', onResetLayout);
    host.addEventListener('pointerdown', onDragDown);
    host.addEventListener('click', onClickCapture, true);
    document.addEventListener('keydown', onDragKey, true);
    host.addEventListener('scroll', onScroll, { capture: true, passive: true });
    const MINI = [['pointerdown', onMiniDown], ['pointermove', onMiniMove], ['pointerup', onMiniUp], ['pointercancel', onMiniUp], ['keydown', onMiniKey]];
    for (const [type, fn] of MINI) host.addEventListener(type, fn);
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleArrows) : null;
    resize?.observe(host);
    render();
    let last = '';
    return {
      /** The body height the levels can use (0 until measured, or running down the widget). */
      preferredHeight: () => wanted,
      /** Boards: the least their stacks need (tiles: nothing beyond the kind's minimum). */
      minHeight: () => boardMode || phoneMode ? least : 0,
      update(next){
        const key = JSON.stringify([next.style, [...arr(next.map?.pipelines), ...arr(next.map?.linked)].map((p) => [p.id, p.editable, p.stages.map((s) => [s.id, s.title, s.color, s.icon, s.count, s.value_cents, s.avg_days_in_stage, s.column, s.automations, s.automation_list]), p.edges, p.exits, p.entry, p.lost, p.sources, p.outcomes, p.won_stage_id, arr(p.stages).map((s) => s.won)]), next.map?.automations_visible, obj(next.options).open, pipelinesOf(next).map((p) => [p.id, p.stages.map((s) => [s.id, s.count, s.value_cents])])]);
        const was = openSetting();
        ctx = next;
        if (key === last && placedAs === JSON.stringify(layouts())) { scheduleArrows(); return; }
        last = key;
        // A new setting glides into its layout, like Auto does; so does the map read again after an edit.
        const slide = glideNext && boardMode; glideNext = false;
        if ((was !== openSetting() || slide) && boardMode) glide(() => render()); else render();
      },
      destroy(){
        closeMenu(); clearTimeout(leaving); moving = false; resize?.disconnect(); if (raf) cancelAnimationFrame(raf); if (fading) cancelAnimationFrame(fading);
        host.removeEventListener('scroll', onScroll, { capture: true }); mini = null; miniDrag = null;
        for (const [type, fn] of MINI) host.removeEventListener(type, fn);
        document.removeEventListener('keydown', onUndoKey); toastEl?.remove(); closeBoardPop(); closeArrow();
        if (drag) endDrag(false); cancelPress(); host.removeEventListener('click', onClickCapture, true); document.removeEventListener('keydown', onDragKey, true);
        // The host may be mounted again (another style): this widget's listeners leave with it.
        for (const [type, fn] of [['mouseover', onOver], ['mouseout', onOut], ['focusin', onFocus], ['click', onClick], ['keydown', onKey], ['focusout', onRename], ['ov:edit-toggle', onEditToggle], ['ov:history', onHistory], ['ov:reset-layout', onResetLayout], ['pointerdown', onDragDown]]) host.removeEventListener(type, fn);
        host.innerHTML = '';
      }
    };
  }

  // ---- Summary widget --------------------------------------------------------------------------------------------------
  /** The summary's numbers, in the order shown unless the widget's options.stats chooses and orders them. */
  const SUMMARY_STATS = [
    { id: 'rows', label: T('ov_stat_rows', 'In this view') }, { id: 'value', label: T('ov_stat_value', 'Value') },
    { id: 'new', label: T('ov_stat_new', 'New in 30 days') }, { id: 'won', label: T('ov_stat_won', 'Won in 30 days') },
    { id: 'lost', label: T('ov_stat_lost', 'Lost in 30 days') }, { id: 'days', label: T('ov_stat_days', 'Avg. days in stage') },
    { id: 'automations', label: T('ov_stat_automations', 'Automations') }
  ];
  /** What a list row shows besides its name, unless the widget's options.parts chooses. */
  const LIST_PARTS = [{ id: 'sub', label: T('ov_part_sub', 'Address or phone') }, { id: 'stage', label: T('ov_part_stage', 'Stage') }, { id: 'value', label: T('ov_part_value', 'Value') }];
  function mountSummary(host, initial){
    let ctx = initial, last = '';
    host.classList.add('crm-ov-summary');
    function stats(){
      const L = ctx.L, result = obj(ctx.result), rows = arr(result.rows), collection = obj(ctx.view).collection;
      const since = Date.now() - 30 * 86400000;
      const recent = (key) => rows.filter((r) => Date.parse(text(r[key])) >= since).length;
      // Won and lost read what the pipeline's outcome boards show (the map's records for its window), so the two never
      // disagree; the view's rows hold only open leads once a filter hides the closed ones. No map: the rows.
      // A pipeline with a won stage (Signed) has no Won outcome: its stage's `won.count_30d` is the count.
      const wonStage = (q) => arr(q.stages).find((s) => text(s.id) === text(q.won_stage_id) && s.won);
      const ended = (kind) => {
        const ps = arr(ctx.map?.pipelines).filter((q) => arr(q.outcomes).length || (kind === 'lost' && q.lost) || (kind === 'won' && wonStage(q)));
        if (!ps.length) return null;
        return ps.reduce((n, q) => {
          const s = kind === 'won' && wonStage(q); if (s) return n + (Number(s.won.count_30d) || 0);
          const o = arr(q.outcomes).find((x) => x.kind === kind); return n + (Number(o ? o.count : kind === 'lost' ? obj(q.lost).total : 0) || 0);
        }, 0);
      };
      // Over every row of the view, however many were sent (GP-772); an older answer has only its rows.
      const all = obj(result.summary);
      const value = arr(result.groups).length ? arr(result.groups).reduce((n, g) => n + (Number(g.value_cents) || 0), 0) : rows.reduce((n, r) => n + (Number(r.value_cents) || 0), 0);
      const days = rows.map((r) => r.days_in_stage).filter((d) => d != null && Number.isFinite(Number(d))).map(Number);
      const autos = ctx.map ? arr(ctx.map.pipelines).reduce((n, p) => n + arr(p.stages).reduce((m, s) => m + (Number(obj(s.automations).total) || 0), 0) + (Number(obj(p.entry).automations) || 0), 0) : null;
      const out = [
        { id: 'rows', icon: 'fa-list', label: L('ov_stat_rows', 'In this view'), value: Number(result.total ?? rows.length).toLocaleString() },
        ...(value ? [{ id: 'value', icon: 'fa-dollar-sign', label: L('ov_stat_value', 'Value'), value: money(value), short: shortMoney(value) }] : []),
        { id: 'new', icon: 'fa-seedling', label: L('ov_stat_new', 'New in 30 days'), value: Number(all.created_30d ?? recent('created_at')).toLocaleString() }
      ];
      if (collection === 'opportunities') {
        out.push({ id: 'won', icon: 'fa-trophy', label: L('ov_stat_won', 'Won in 30 days'), value: (ended('won') ?? all.won_30d ?? recent('won_at')).toLocaleString(), tone: 'won' });
        out.push({ id: 'lost', icon: 'fa-circle-xmark', label: L('ov_stat_lost', 'Lost in 30 days'), value: (ended('lost') ?? all.lost_30d ?? recent('lost_at')).toLocaleString(), tone: 'lost' });
      }
      const avgDays = result.summary ? all.avg_days_in_stage : days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null;
      if (avgDays != null) out.push({ id: 'days', icon: 'fa-hourglass-half', label: L('ov_stat_days', 'Avg. days in stage'), value: L('ov_days', '{n} days', { n: avgDays }) });
      if (autos != null) out.push({ id: 'automations', icon: 'fa-bolt', label: L('ov_stat_automations', 'Automations'), value: autos.toLocaleString() });
      // Chosen in the widget's settings: only these, in this order (a number this view cannot show is left out).
      const chosen = Array.isArray(obj(ctx.options).stats) ? obj(ctx.options).stats.map(text) : null;
      return chosen ? chosen.map((id) => out.find((s) => s.id === id)).filter(Boolean) : out;
    }
    function render(){
      const list = stats();
      const key = JSON.stringify(list); if (key === last) return; last = key;
      host.innerHTML = `<div class="crm-ov-stats">${list.map((s) => `<div class="crm-ov-stat${s.tone ? ` is-${s.tone}` : ''}"><span class="crm-ov-stat-icon"><i class="fas ${s.icon}" aria-hidden="true"></i></span><span class="crm-ov-stat-text"><b>${s.short ? `<span class="is-full">${escHtml(s.value)}</span><span class="is-short">${escHtml(s.short)}</span>` : escHtml(s.value)}</b><small>${escHtml(s.label)}</small></span></div>`).join('')}</div>`;
      sig = ''; arrange();
    }
    // Every number is shown at the height the widget gets, by reflowing, never by scrolling inside: the tiles with
    // icons when they fit, otherwise compact stats (number over label) in as few rows as the width allows.
    const COMPACT_MIN = 88, COMPACT_GAP = 6; // room for a long one-word label such as "Automations" without breaking it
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
    // Across the page its numbers are one line: as tall as they are, and the height goes to what is under it.
    const height = () => host.clientWidth >= 480 ? { grow: 0 } : {};
    return { minHeight: () => minWanted, height, update(next){ ctx = next; render(); arrange(); }, destroy(){ sizer?.disconnect(); host.innerHTML = ''; } };
  }

  // ---- List widget ---------------------------------------------------------------------------------------------------
  function mountList(host, initial){
    let ctx = initial, last = '', own = null;
    host.classList.add('crm-ov-list');
    const LIST_MOST = 200;
    /** How many rows the list is about: the whole view, or the stage it is narrowed to. */
    const countOf = (focus) => { const r = obj(ctx.result); return Number((focus ? arr(r.groups).find((g) => text(g.value) === text(focus.value))?.count : r.total) ?? 0) || 0; };
    const rowsOf = () => {
      const rows = arr(obj(ctx.result).rows), focus = ctx.focus;
      // The view is sent as the first rows of each stage, so the list asks for its own: the first of the whole view, or
      // of the stage it is narrowed to.
      const key = focus ? `${focus.field}|${focus.value}` : '';
      if (own?.key === key && own.result === ctx.result && own.rows) return own.rows;
      const here = loadedOf(rows, focus);
      if (here.length < Math.min(LIST_MOST, countOf(focus)) && ctx.stageRows && !(own?.key === key && own.result === ctx.result)) {
        const mine = own = { key, result: ctx.result, rows: null };
        Promise.resolve(ctx.stageRows(focus)).then((found) => { if (own !== mine || !found) return; mine.rows = found; render(); }, () => {});
      }
      return here;
    };
    const loadedOf = (rows, focus) => {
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
    const shows = (part) => { const parts = obj(ctx.options).parts; return !Array.isArray(parts) || parts.includes(part); };
    function render(){
      const L = ctx.L, rows = rowsOf();
      const key = JSON.stringify([ctx.focus, obj(ctx.options).parts, countOf(ctx.focus), rows.slice(0, LIST_MOST).map((r) => [r.id, r.revision, r.updated_at, r.title, r.name, r.stage_id, r.value_cents])]);
      if (key === last) return; last = key;
      const focus = ctx.focus ? `<div class="crm-ov-focus"><span>${escHtml(L('ov_showing', 'Showing {name}', { name: ctx.focus.label }))}</span><button type="button" class="crm-btn icon ghost small" data-ov-clear-focus aria-label="${escHtml(L('ov_show_all', 'Show all rows'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>` : '';
      host.innerHTML = `${focus}${rows.length ? `<ul class="crm-ov-rows">${rows.slice(0, LIST_MOST).map((r) => { const p = primary(r); return `<li><button type="button" class="crm-ov-row" data-ov-row="${escHtml(r.id)}"><span class="crm-ov-row-text"><b>${escHtml(p.title)}</b>${p.sub && shows('sub') ? `<small>${escHtml(p.sub)}</small>` : ''}</span>${shows('stage') ? pill(r) : ''}${r.value_cents && shows('value') ? `<span class="crm-ov-row-value">${escHtml(shortMoney(r.value_cents))}</span>` : ''}</button></li>`; }).join('')}</ul>${Math.max(countOf(ctx.focus), rows.length) > Math.min(rows.length, LIST_MOST) ? `<p class="crm-ov-card-dim crm-ov-more">${escHtml(L('ov_more_rows', '{n} more in the list', { n: (Math.max(countOf(ctx.focus), rows.length) - Math.min(rows.length, LIST_MOST)).toLocaleString() }))}</p>` : ''}` : `<div class="crm-ov-empty"><p>${escHtml(L('nothing_here', 'Nothing here yet'))}</p></div>`}`;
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

  // height: how a widget shares the overview's height: { grow: weight, min: px } or { fixed: true } (its natural height).
  // key(ctx): the number shown in its header bar when minimized.
  const rowsKey = (ctx) => { const r = obj(ctx.result); return Number(r.total ?? arr(r.rows).length); };
  // Library cards: a small drawing of each kind, in the brand colour (currentColor) on the card's grey.
  const svg = (body) => `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true">${body}</svg>`;
  const box = (x, y, w, h, o = 1) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="currentColor" opacity="${o}"/>`;
  const THUMBS = {
    board: svg(`${box(12, 20, 30, 44, .9)}${box(50, 20, 30, 44, .6)}${box(88, 20, 30, 44, .4)}${box(126, 20, 22, 44, .25)}`),
    flowchart: svg(`${box(10, 32, 26, 20, .9)}<path d="M36 42h16M80 42h16M124 42h12" stroke="currentColor" stroke-width="2.5" opacity=".5"/>${box(52, 32, 28, 20, .6)}${box(96, 32, 28, 20, .4)}<circle cx="142" cy="42" r="7" fill="currentColor" opacity=".25"/>`),
    timeline: svg(`<path d="M12 62h136" stroke="currentColor" stroke-width="2" opacity=".3"/>${[0, 1, 2, 3, 4, 5, 6].map((i) => `<path d="M${16 + i * 21} 18v40" stroke="currentColor" stroke-width="1" opacity=".18"/>`).join('')}${box(20, 24, 34, 10, .8)}${box(62, 38, 40, 10, .5)}${box(98, 26, 30, 10, .35)}`),
    stats: svg(`${[0, 1, 2].map((i) => `${box(12 + i * 48, 20, 40, 44, .14)}${box(20 + i * 48, 30, 22, 9, .85 - i * .2)}${box(20 + i * 48, 46, 16, 5, .35)}`).join('')}`),
    compact: svg(`${[0, 1, 2, 3].map((i) => `${box(14, 14 + i * 15, 70, 7, .7 - i * .1)}${box(118, 14 + i * 15, 28, 7, .3)}`).join('')}`),
    words: svg(`${[0, 1, 2].map((i) => `<path d="M14 ${20 + i * 22}h4" stroke="currentColor" stroke-width="4" opacity=".7"/>${box(26, 16 + i * 22, 100 - i * 18, 8, .45)}`).join('')}`)
  };
  const thumb = (fallback) => (style) => THUMBS[style] || THUMBS[fallback];
  registerWidget('pipeline', { title: T('ov_w_pipeline', 'Pipeline'), description: T('ov_d_pipeline', 'Where the rows are, stage by stage, and where they go next'), icon: 'fa-diagram-next', span: 12, minSpan: 6, thumbnail: thumb('board'), height: { grow: 2, min: 195 }, key: (ctx) => ctx.L('ov_key_in_pipeline', '{n} in the pipeline', { n: rowsKey(ctx).toLocaleString() }), styles: [{ id: 'board', label: T('ov_style_board', 'Board') }, { id: 'flowchart', label: T('ov_style_flowchart', 'Flowchart') }], defaultStyle: 'board', mount: mountPipeline,
    // Open hand-offs is a section of the ⋯ menu, like Style and Size; Auto says what it is doing now, read from the
    // drawn widget.
    choices: (w, c) => {
      const now = c?.head?.closest('.fmd-tile')?.querySelector('[data-ov-open]')?.dataset.ovOpen;
      const hint = now ? (L) => L('ov_open_now_hint', 'now: {mode}', { mode: now === 'below' ? L('ov_open_now_below', 'below') : now === 'beside' ? L('ov_open_now_beside', 'to the right, stacked') : L('ov_open_now_right', 'to the right') }) : '';
      // On a phone hand-offs always open below: nothing to choose.
      if (c?.head?.closest('.fmd-tile')?.querySelector('.is-phone')) return [];
      return w.style === 'flowchart' ? [] : [{ key: 'options.open', label: T('ov_set_open', 'Open hand-offs'), default: 'auto', options: [{ value: 'auto', label: T('ov_open_auto', 'Auto'), hint }, { value: 'right', label: T('ov_open_right', 'To the right') }, { value: 'below', label: T('ov_open_below', 'Below') }] }];
    }, menu: (w, c) => {
      if (w.style === 'flowchart') return [];
      // Edit mode, for whoever may edit one of the drawn pipelines (the widget marks it: data-ov-edit on/off).
      const drawn = c?.head?.closest('.fmd-tile')?.querySelector('[data-ov-edit]'), edit = drawn?.dataset.ovEdit;
      return [...(edit ? [{ icon: edit === 'on' ? 'fa-check' : 'fa-pen', label: edit === 'on' ? T('ov_edit_done', 'Done editing') : T('ov_edit_pipeline', 'Edit pipeline'), run: () => drawn.dispatchEvent(new CustomEvent('ov:edit-toggle')) }] : []), ...(edit === 'on' && Object.keys(obj(w.options?.layout)).length ? [{ icon: 'fa-table-columns', label: T('ov_reset_layout', 'Reset layout'), run: () => drawn.dispatchEvent(new CustomEvent('ov:reset-layout')) }] : []), ...(edit === 'on' ? [{ icon: 'fa-clock-rotate-left', label: T('ov_history', 'History…'), run: () => drawn.dispatchEvent(new CustomEvent('ov:history', { detail: { anchor: drawn.closest('.fmd-tile')?.querySelector('[data-fmd-menu]') || c?.head } })) }] : []), { icon: 'fa-shapes', label: T('ov_legend', 'Legend'), run: openLegend }];
    } });
  registerWidget('summary', { title: T('ov_w_summary', 'Summary'), description: T('ov_d_summary', 'The numbers for this view'), icon: 'fa-gauge-high', span: 6, minSpan: 3, thumbnail: thumb('stats'), height: { grow: 1, min: 110 }, key: (ctx) => ctx.L('ov_key_in_view', '{n} in this view', { n: rowsKey(ctx).toLocaleString() }), styles: [{ id: 'stats', label: T('ov_style_stats', 'Numbers') }], defaultStyle: 'stats',
    settings: { fields: [{ key: 'options.stats', type: 'list', label: T('ov_set_stats', 'Numbers to show'), choices: SUMMARY_STATS.map((s) => ({ value: s.id, label: s.label })) }] }, mount: mountSummary });
  registerWidget('list', { title: T('ov_w_list', 'List'), description: T('ov_d_list', 'The rows themselves; a stage you pick narrows it'), icon: 'fa-list', span: 6, minSpan: 3, thumbnail: thumb('compact'), height: { grow: 1, min: 110 }, key: (ctx) => ctx.L('ov_key_rows', '{n} rows', { n: rowsKey(ctx).toLocaleString() }), styles: [{ id: 'compact', label: T('ov_style_compact', 'Compact') }], defaultStyle: 'compact',
    settings: { fields: [{ key: 'options.parts', type: 'list', label: T('ov_set_parts', 'Each row shows'), choices: LIST_PARTS.map((s) => ({ value: s.id, label: s.label })) }] }, mount: mountList });
  registerWidget('automations', { title: T('ov_w_automations', 'Automations'), description: T('ov_d_automations', 'What runs on these rows, in words'), icon: 'fa-bolt', span: 6, minSpan: 4, thumbnail: thumb('words'), height: { grow: 1, min: 120 }, styles: [{ id: 'words', label: T('ov_style_words', 'In words') }], defaultStyle: 'words', mount: mountAutomations });

  // ---- The overview: rows of widgets with their menus ------------------------------------------------------------------
  /**
   * mount(host, options) → { update(), destroy() }. options: { orgId, L, view() (the draft), result(), change(widgets),
   * openDrawer(id), openAutomations(scope), listActions, showRows(patch), stageMenu(stageId) -> { subjects, subjectTypes, context, onDone }, refresh() }.
   */
  /**
   * The overview is a dashboard (docs/architecture/dashboards.md): the library draws the grid, shares the height and
   * owns the menus and edit mode; this supplies the CRM's kinds and their data, and hands changes to the app's draft.
   */
  /** A widget as it is saved: span as columns; the fields of another family's kind (a stats metric) are kept. */
  const saved = (w) => {
    const { minimized, options, title, ...rest } = obj(w);
    return { ...rest, id: w.id, kind: w.kind, style: text(w.style), span: spanOf(w.span), ...(text(title) ? { title: text(title) } : {}), ...(minimized ? { minimized: true } : {}), ...(options && typeof options === 'object' && Object.keys(options).length ? { options } : {}) };
  };

  let lastMap = null;
  /** The pipeline layout's one widget (GP-717): the pipeline widget over the whole view, with the view's own `pipeline`
   *  style and options (definition.pipeline), apart from any pipeline widget on its overview. */
  function pipelineWidget(definition){
    const own = obj(obj(definition).pipeline);
    return { id: 'pipeline', kind: 'pipeline', style: text(own.style) || 'board', span: 12, ...(own.options && typeof own.options === 'object' && Object.keys(own.options).length ? { options: own.options } : {}) };
  }
  function mount(host, options){
    ensureStyles();
    loadSchedule();
    flushPending();
    const L = options.L;
    // options.only === 'pipeline': the full-screen pipeline layout, one widget that is the whole view. A change to it
    // (style, Open hand-offs, its board layout) is handed back as { style, options } through options.changePipeline.
    const only = options.only === 'pipeline';
    let map = null, mapOf = '', mapKey = '', mapTicket = 0, focus = null, reading = Promise.resolve();
    const view = () => obj(options.view());
    const widgets = () => only ? [pipelineWidget(view().definition)] : widgetsOf(view().definition);
    // The map last read for this body (GP-698): drawn at once when the overview is shown again (Board → Overview), and
    // read again behind it, redrawn only if it changed.
    const cached = lastMap && lastMap.org === options.orgId && lastMap.key === mapBody().key ? lastMap : null;
    if (cached) { map = cached.map; mapOf = text(view().collection); }
    if (!window.FirstMateDashboard?.mount) { host.innerHTML = `<div class="crm-ov-empty"><p>${escHtml(L('ov_widget_failed', 'This widget could not be shown.'))}</p></div>`; return { update(){}, invalidate(){}, edit(){}, destroy(){ host.innerHTML = ''; } }; }
    const dash = window.FirstMateDashboard.mount(host, {
      widgets, L, className: only ? 'crm-ov crm-ov-full' : 'crm-ov', max: MAX_WIDGETS, single: only, sharedLayout: !only,
      // The overview provides its organization and its view: the picker offers what takes a CRM view.
      host: 'crm', scope: () => ({ organization: options.orgId, crm_view: text(view().id) || 'draft' }),
      frame: () => host.closest('.crm-content'),
      onChange: (next) => {
        if (!only) return options.change(next.map(saved));
        const w = saved(next[0] || pipelineWidget(view().definition));
        options.changePipeline?.({ style: text(w.style), ...(w.options ? { options: w.options } : {}) });
      },
      onEdit: (on) => options.onEdit?.(on),
      context: () => ({
        orgId: options.orgId, view: view(), result: options.result(), map, api: window.PlatformAPI, focus,
        // The view as it is read right now: its filter with what is tapped over it, and the search.
        filter: options.filter?.() || null, search: text(options.search?.()),
        // A record from outside the loaded rows, and some records as a list of their own (crm/insight-widgets.js).
        openRecord: options.openRecord || null, openRows: options.openRows || null,
        openDrawer: (id) => options.openDrawer(id), openAutomations: (scope) => options.openAutomations(scope),
        listActions: window.FirstMateListActions || null,
        showRows: (patch) => showRows(patch), stageRows: options.stageRows || null,
        stageMenu: (stageId) => options.stageMenu?.(stageId) || null,
        // The leads lost lately: the "Lost in the last 30 days" view, or the same filter on this one.
        showLost: () => options.showLost ? options.showLost() : showRows(null),
        clearFocus: () => { focus = null; dash.update(); },
        // After an edit (a stage, an automation): the map again, whatever the key says.
        reloadMap: () => { mapKey = ''; return readMapIfNeeded(); },
        refresh: () => options.refresh?.()
      })
    });
    /** Show these rows: the list widget narrows to them; with no list widget the view's list does. */
    function showRows(patch){
      const list = widgets().find((w) => w.kind === 'list');
      if (list) {
        focus = patch && text(patch.field) ? { field: text(patch.field), value: text(patch.value), label: text(patch.label) } : null;
        dash.update();
        dash.tile(list.id)?.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      options.showRows?.(patch);
    }
    function mapBody(){
      const v = view(), def = obj(v.definition);
      // The filter the view is read with now: its own and what is tapped over it (crm/kinds.js).
      const body = { collection: v.collection, definition: { filter: options.filter?.() || def.filter || { match: 'all', rules: [] }, sort: arr(def.sort), group_by: text(def.group_by), layout: 'list', columns: arr(def.columns) }, search: text(options.search?.()) };
      return { v, body, key: JSON.stringify([body, obj(options.result()).total]) };
    }
    // The map is read again only when what it depends on changes (collection, filter, grouping, search).
    function readMapIfNeeded(){
      const { v, body, key } = mapBody(); if (!v.collection) return Promise.resolve();
      if (key === mapKey) return reading; mapKey = key;
      // Another filter keeps the pipeline drawn until its own is read; another kind of thing has nothing to do with it.
      if (mapOf !== text(v.collection)) { map = null; mapOf = text(v.collection); }
      const mine = ++mapTicket;
      return (reading = readMap(options.orgId, { ...body, ...(v.id ? { view_id: v.id } : {}) }).then((result) => {
        if (mine !== mapTicket) return;
        const same = map && result && lastMap?.key === key && lastMap.map === map && JSON.stringify(result) === JSON.stringify(map);
        if (result) lastMap = { org: options.orgId, key, map: result };
        if (same) return;
        map = result; dash.update();
      }));
    }
    readMapIfNeeded();
    return {
      update(){ readMapIfNeeded(); dash.update(); },
      /** The map is stale (a card moved, an automation changed). */
      invalidate(){ mapKey = ''; readMapIfNeeded(); },
      /** Edit mode (View › Edit layout): move, resize, add and remove widgets. */
      edit: (on) => dash.edit(on), editing: () => dash.editing(), openLibrary: () => dash.openLibrary(),
      /** Resolves once the map being read has arrived and been drawn (the Overview ↔ Board transition waits for it). */
      ready: () => map ? Promise.resolve() : reading,
      // A map still on its way is dropped with it.
      destroy(){ mapTicket++; dash.destroy(); }
    };
  }

  window.FirstMateCrmOverview = Object.assign(window.FirstMateCrmOverview || {}, {
    registerWidget, withViewSetting, L: crmL, mount, widgetsOf, pipelineWidget, defaultWidgets: () => DEFAULT_WIDGETS.map((w) => ({ ...w })), kinds: () => KINDS.slice(),
    /** For widget files: the pipelines the view's rows move through (the map's, else from the stage groups). */
    pipelines: pipelinesOf, readInventory
  });
})();

/* public/libraries/apps/crm/map-widget.js
 * The CRM map (GP-700): a view's projects (or leads) on the portal's Google map, coloured by stage, with a collapsible
 * list beside it under a header per stage. A prototype of the map that will replace My Projects' (projects/map-view.js,
 * which this started as a copy of and which is left as it is until this one is ready). It is one component with two
 * places to be, and it knows which it is in:
 *
 *  - `full`: the CRM view's whole content area (layout "map"). The CRM's header floats over the map's top, translucent,
 *    and sets --cmap-top to the height it covers, so the list, the controls and the camera framing start below it.
 *  - `widget`: a tile on a dashboard (the CRM overview's "map" widget kind). No header over it; a smaller list beside
 *    the map, collapsible like the full one, that becomes a sheet when the tile is narrow.
 *
 * FirstMateCrmMap.create(container, { mode }) → { update(model), destroy() }. The model is what to draw:
 * { items: [{ id, title, line1, line2, address, point, color, groupId, groupTitle }], groups: [{ id, title, color }],
 *   scopeKey, empty: '' | 'none' | 'filtered', open(project, item), noun: { one, many } }.
 * The host owns filtering and opening a record; this file only draws what it is given. Locations come from the rows
 * (lat/lng, crm/records.ts projectPoint); a row with only an address is geocoded in this browser, a few at a time, and
 * cached in localStorage (the same cache as My Projects' map). Collapsed stage headers are kept on this device per view.
 */
(function(){
  if (window.FirstMateCrmMap) return;

  const GEOCODE_STORAGE_KEY = 'fm_projects_map_geocode_v1';
  const TRAY_STORAGE_KEY = 'fm_crm_map_tray_v1';
  const MAP_TYPE_STORAGE_KEY = 'fm_projects_map_type_v1';
  const COLLAPSED_STORAGE_KEY = 'fm_crm_map_collapsed_v1';
  /** Narrower than this (px) the list is a sheet from the bottom instead of a column on the left. */
  const SHEET_BELOW = { full: 700, widget: 460 };
  const COLLAPSED_SCOPE_LIMIT = 50;
  const COLLAPSED_NAME_LIMIT = 200;
  const COLLAPSED_PREFERENCE = 'projects_map_collapsed';
  const COLLAPSED_TEXT_MAX = 160;
  const GEOCODE_CACHE_LIMIT = 2000;
  const GEOCODE_FAILURE_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
  const GEOCODE_SESSION_LIMIT = 250;
  const GEOCODE_CONCURRENCY = 8;
  const GEOCODE_RETRY_MS = 2000;
  const CLUSTER_CELL_PX = 54;
  const CLUSTER_MAX_ZOOM = 14;
  const FOCUS_ZOOM = 16;
  const DEFAULT_CENTER = { lat: 39.8283, lng: -98.5795 };
  const FALLBACK_COLOR = '#667085';

  const escapeHtml = window.Portal?.util?.escapeHtml || ((value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])));
  const reducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (error) { return false; } };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const safeColor = (value) => /^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%]+\)$|^hsla?\([\d\s.,%deg]+\)$/i.test(String(value || '').trim()) ? String(value).trim() : FALLBACK_COLOR;

  function readStorage(key, fallback){
    try { const raw = localStorage.getItem(key); return raw == null ? fallback : JSON.parse(raw); }
    catch (error) { return fallback; }
  }
  function writeStorage(key, value){
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (error) {}
  }

  const STYLES = `
    .cmap-root{--cmap-tray-w:340px;--cmap-glass:color-mix(in srgb,var(--fm-surface-3,#f2f4f7) 88%,transparent);position:relative;height:100%;min-height:320px;box-sizing:border-box;border:1px solid var(--fm-border,#eaecf0);border-radius:13px;overflow:hidden;background:var(--fm-surface-3,#e9edf1);box-shadow:0 1px 2px rgba(16,24,40,.04);container:cmap/inline-size;isolation:isolate}
    .cmap-root.is-full{border:0;border-radius:0;box-shadow:none;min-height:0}
    .cmap-root.is-widget{--cmap-tray-w:260px;min-height:0;border:0;border-radius:inherit;box-shadow:none}
    .cmap-root.is-widget .cmap-tray{top:10px;left:10px;bottom:10px;border-radius:13px}
    .cmap-root.is-widget .cmap-reopen{top:10px;left:10px}
    .cmap-root.is-widget .cmap-controls{top:10px;right:10px}
    .cmap-root.is-widget .cmap-tray-head{padding:9px 8px 8px 12px}
    .cmap-root.is-widget .cmap-tray-title strong{font-size:13px}
    .cmap-canvas{position:absolute;inset:0}
    .cmap-canvas .gm-style{font-family:inherit}
    .cmap-status{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:1}
    .cmap-status[hidden]{display:none}
    .cmap-status-card{max-width:300px;margin:0 16px;padding:14px 16px;border-radius:12px;background:var(--fm-surface,#fff);box-shadow:0 12px 30px rgba(15,23,42,.14);color:var(--fm-text-2,#475467);font-size:12px;font-weight:900;line-height:1.4;text-align:center}
    .cmap-status-card i{display:block;margin-bottom:8px;color:var(--fm-text-4,#98a2b3);font-size:18px}

    .cmap-layer{position:absolute;left:0;top:0;width:0;height:0}
    .cmap-marker{position:absolute;left:0;top:0;width:0;height:0;z-index:1}
    .cmap-marker.is-hot,.cmap-marker.is-selected{z-index:5}
    .cmap-pin{position:absolute;left:-14px;top:-36px;width:28px;height:36px;padding:0;margin:0;border:0;background:transparent;cursor:pointer;transform-origin:50% 100%;transition:transform .22s cubic-bezier(.2,.9,.3,1.3),opacity .22s ease,filter .2s ease;outline:none}
    .cmap-pin::before{content:'';position:absolute;left:2px;top:2px;width:24px;height:24px;box-sizing:border-box;border-radius:50% 50% 50% 0;transform:rotate(-45deg);background:var(--pin-color,${FALLBACK_COLOR});border:2.5px solid #fff;box-shadow:0 3px 8px rgba(15,23,42,.32)}
    .cmap-pin::after{content:'';position:absolute;left:10px;top:10px;width:8px;height:8px;border-radius:50%;background:#fff;opacity:.95}
    .cmap-pulse{position:absolute;left:-14px;top:-8px;width:28px;height:16px;border-radius:50%;background:var(--pin-color,${FALLBACK_COLOR});opacity:0;transform:scale(.4);pointer-events:none}
    .cmap-marker:hover .cmap-pin,.cmap-marker.is-hot .cmap-pin{transform:scale(1.18);filter:drop-shadow(0 6px 10px rgba(15,23,42,.22))}
    .cmap-marker.is-selected .cmap-pin{transform:scale(1.32)}
    .cmap-marker.is-selected .cmap-pulse,.cmap-marker.is-hot .cmap-pulse{animation:cmap-pulse 1.6s ease-out infinite}
    .cmap-pin:focus-visible::before{box-shadow:0 0 0 4px color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 35%,transparent),0 3px 8px rgba(15,23,42,.32)}
    .cmap-marker.is-entering .cmap-pin{opacity:0;transform:translateY(-14px) scale(.5)}
    .cmap-marker.is-leaving .cmap-pin,.cmap-marker.is-clustered .cmap-pin{opacity:0;transform:scale(.35);pointer-events:none}
    .cmap-marker.is-clustered .cmap-pulse{animation:none}
    @keyframes cmap-pulse{0%{opacity:.5;transform:scale(.4)}100%{opacity:0;transform:scale(2.6)}}

    .cmap-cluster{position:absolute;left:0;top:0;width:0;height:0;z-index:2}
    .cmap-cluster-btn{position:absolute;left:calc(var(--size) / -2);top:calc(var(--size) / -2);width:var(--size);height:var(--size);padding:3px;box-sizing:border-box;border:0;border-radius:50%;background:var(--ring);box-shadow:0 4px 14px rgba(15,23,42,.28);cursor:pointer;transition:transform .24s cubic-bezier(.2,.9,.3,1.3),opacity .2s ease;outline:none}
    .cmap-cluster-btn span{display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:50%;background:var(--fm-surface,#fff);color:var(--fm-text,#17212b);font:1000 12px/1 inherit;letter-spacing:-.2px}
    .cmap-cluster-btn:hover,.cmap-cluster.is-hot .cmap-cluster-btn{transform:scale(1.12)}
    .cmap-cluster-btn:focus-visible{box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.28),0 4px 14px rgba(15,23,42,.28)}
    .cmap-cluster.is-entering .cmap-cluster-btn,.cmap-cluster.is-leaving .cmap-cluster-btn{opacity:0;transform:scale(.4)}

    .cmap-preview{position:absolute;left:0;top:0;width:0;height:0;z-index:10}
    .cmap-preview-card{position:absolute;left:-130px;bottom:52px;width:260px;box-sizing:border-box;border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 18px 44px rgba(15,23,42,.24),0 0 0 1px rgba(15,23,42,.06);overflow:hidden;transform-origin:50% 100%;animation:cmap-pop .24s cubic-bezier(.2,.9,.3,1.2);cursor:default}
    .cmap-preview-card::after{content:'';position:absolute;left:50%;bottom:-6px;width:12px;height:12px;margin-left:-6px;background:var(--fm-surface,#fff);transform:rotate(45deg);box-shadow:3px 3px 6px rgba(15,23,42,.06)}
    .cmap-preview-stripe{height:4px;background:var(--pin-color,${FALLBACK_COLOR})}
    .cmap-preview-cover{position:relative;z-index:1;height:128px;background:var(--fm-surface-3,#eef1f4);overflow:hidden}
    .cmap-preview-cover img{display:block;width:100%;height:100%;object-fit:cover}
    .cmap-preview-body{position:relative;z-index:1;padding:11px 12px 12px;background:var(--fm-surface,#fff)}
    .cmap-preview-close{position:absolute;right:6px;top:7px;width:26px;height:26px;border:0;border-radius:8px;background:transparent;color:var(--fm-text-4,#98a2b3);cursor:pointer;font-size:12px}
    .cmap-preview-close:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#344054)}
    .cmap-preview-title{padding-right:26px;color:var(--fm-text,#18222d);font-size:14px;font-weight:1000;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .cmap-preview-addr{margin-top:3px;color:var(--fm-text-2,#425466);font-size:12px;font-weight:900;line-height:1.3}
    .cmap-preview-addr span{display:block;color:var(--fm-text-3,#768293);font-size:11px;font-weight:850}
    .cmap-preview-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px}
    .cmap-stage-pill{display:block;flex:0 1 auto;min-width:0;max-width:100%;box-sizing:border-box;padding:5px 10px;border-radius:999px;background:color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 11%,var(--fm-surface,#fff));border:1px solid color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 28%,#e3e7ec);color:color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 78%,#17212b);font-size:10px;font-weight:1000;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .cmap-preview-foot .cmap-open{flex:none}
    .cmap-preview-actions{flex:none;display:inline-flex;align-items:center;gap:6px}
    .cmap-camera{display:none}
    .cmap-open{display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border:0;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:900 12px/1 inherit;cursor:pointer;white-space:nowrap;transition:transform .16s ease,box-shadow .16s ease}
    .cmap-open:hover{transform:translateY(-1px);box-shadow:0 8px 18px rgba(var(--primary-rgb,217,48,37),.28)}
    /* GP-535: hovering a pin shows its name and address in a small tip; a click opens the full preview. */
    .cmap-tip{position:absolute;left:0;bottom:46px;max-width:240px;box-sizing:border-box;padding:6px 10px 7px;border-radius:9px;background:var(--fm-surface,#fff);box-shadow:0 8px 22px rgba(15,23,42,.2),0 0 0 1px rgba(15,23,42,.06);transform:translateX(-50%);pointer-events:none;white-space:nowrap;animation:cmap-tip-in .14s ease both}
    .cmap-tip::after{content:'';position:absolute;left:50%;bottom:-4px;width:8px;height:8px;margin-left:-4px;background:var(--fm-surface,#fff);transform:rotate(45deg)}
    .cmap-tip-title{color:var(--fm-text,#18222d);font-size:12px;font-weight:1000;line-height:1.25;overflow:hidden;text-overflow:ellipsis}
    .cmap-tip-addr{margin-top:1px;color:var(--fm-text-3,#768293);font-size:11px;font-weight:850;line-height:1.25;overflow:hidden;text-overflow:ellipsis}
    .cmap-marker.is-selected .cmap-tip,.cmap-marker.is-clustered .cmap-tip,.cmap-marker.is-leaving .cmap-tip{display:none}
    @keyframes cmap-tip-in{from{opacity:0;transform:translate(-50%,4px)}to{opacity:1;transform:translateX(-50%)}}
    @keyframes cmap-pop{from{opacity:0;transform:translateY(8px) scale(.92)}to{opacity:1;transform:none}}

    .cmap-controls{position:absolute;right:calc(12px + var(--fma-dock-inset-right,0px));transition:right .34s cubic-bezier(.22,1,.36,1);top:calc(var(--cmap-top,0px) + 12px);z-index:3;display:flex;flex-direction:column;gap:8px}
    .cmap-ctl-group{display:flex;flex-direction:column;border-radius:12px;background:var(--cmap-glass);-webkit-backdrop-filter:blur(14px) saturate(1.3);backdrop-filter:blur(14px) saturate(1.3);box-shadow:0 8px 22px rgba(15,23,42,.16),0 0 0 1px rgba(15,23,42,.07);overflow:hidden}
    .cmap-ctl{width:38px;height:38px;border:0;background:transparent;color:var(--fm-text-2,#475467);font-size:13px;cursor:pointer;transition:background .16s ease,color .16s ease}
    .cmap-ctl+.cmap-ctl{border-top:1px solid var(--fm-border,#eaecf0)}
    .cmap-ctl:hover{background:var(--fm-hover,rgba(16,24,40,.05));color:var(--primary-readable,var(--primary,#d93025))}
    .cmap-ctl[aria-pressed="true"]{color:var(--primary-readable,var(--primary,#d93025));background:rgba(var(--primary-rgb,217,48,37),.08)}
    .cmap-ctl:focus-visible{outline:2px solid rgba(var(--primary-rgb,217,48,37),.45);outline-offset:-2px}

    .cmap-tray{position:absolute;left:calc(12px + var(--fma-dock-inset-left,0px));top:calc(var(--cmap-top,0px) + 12px);bottom:12px;z-index:4;width:var(--cmap-tray-w);max-width:calc(100% - 90px - var(--fma-dock-inset-left,0px) - var(--fma-dock-inset-right,0px));box-sizing:border-box;display:flex;flex-direction:column;border-radius:16px;background:var(--cmap-glass);-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);box-shadow:0 18px 44px rgba(15,23,42,.18),0 0 0 1px rgba(15,23,42,.07);overflow:hidden;transition:transform .34s cubic-bezier(.2,.8,.2,1),opacity .26s ease,left .34s cubic-bezier(.22,1,.36,1)}
    .cmap-root:not(.is-tray-open) .cmap-tray{transform:translateX(calc(-100% - 20px));opacity:0;pointer-events:none}
    .cmap-tray-head{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:12px 10px 10px 14px;border-bottom:1px solid var(--fm-border,#eaecf0);cursor:default}
    .cmap-tray-grip{display:none}
    .cmap-tray-title{flex:1 1 auto;min-width:0}
    .cmap-tray-title strong{display:block;color:var(--fm-text,#101828);font-size:14px;font-weight:1000;line-height:1.2}
    .cmap-tray-sub{display:flex;align-items:center;gap:6px;margin-top:2px;color:var(--fm-text-3,#667085);font-size:11px;font-weight:850;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .cmap-tray-sub i{font-size:10px}
    .cmap-tray-toggle{flex:0 0 auto;width:32px;height:32px;border:1px solid var(--fm-border,#e4e7ec);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);cursor:pointer;transition:background .16s ease,color .16s ease,transform .3s ease}
    .cmap-tray-toggle:hover{background:var(--fm-surface-2,#f8fafc);color:var(--fm-text-2,#344054)}
    .cmap-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px;-webkit-overflow-scrolling:touch;scrollbar-width:thin}
    .cmap-group+.cmap-group{margin-top:4px}
    .cmap-group-head{position:sticky;top:-6px;z-index:1;width:100%;display:flex;align-items:center;gap:8px;margin:0 0 2px;padding:7px 10px;box-sizing:border-box;border:0;border-radius:9px;background:color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 7%,var(--fm-surface-3,#eceff3));color:var(--fm-text-2,#344054);font-family:inherit;font-size:11px;font-weight:1000;line-height:1.2;text-align:left;cursor:pointer;transition:background .16s ease,color .16s ease}
    .cmap-group-head:hover{background:color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 12%,var(--fm-surface-3,#e4e7ec))}
    .cmap-group-head:focus-visible{outline:2px solid rgba(var(--primary-rgb,217,48,37),.45);outline-offset:-2px}
    .cmap-group-dot{width:9px;height:9px;flex:0 0 auto;border-radius:50%;background:var(--pin-color,${FALLBACK_COLOR});box-shadow:0 0 0 2px color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 18%,transparent);transition:transform .18s ease,background .18s ease}
    .cmap-group-title{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .cmap-group-count{flex:0 0 auto;padding:1px 7px;border-radius:999px;background:color-mix(in srgb,var(--fm-surface,#fff) 85%,transparent);color:var(--fm-text-3,#667085);font-size:10px}
    .cmap-group-caret{flex:0 0 auto;width:12px;color:var(--fm-text-4,#98a2b3);font-size:10px;text-align:center;transition:transform .2s ease}
    .cmap-group-head[aria-expanded="false"]{background:color-mix(in srgb,var(--fm-surface-3,#eaecf0) 92%,transparent);color:var(--fm-text-4,#98a2b3)}
    .cmap-group-head[aria-expanded="false"] .cmap-group-dot{background:#d0d5dd;box-shadow:none;transform:scale(.8)}
    .cmap-group-head[aria-expanded="false"] .cmap-group-caret{transform:rotate(-90deg)}
    .cmap-row{position:relative;width:100%;display:grid;grid-template-columns:10px minmax(0,1fr) auto;align-items:center;gap:10px;padding:8px 10px;border:0;border-radius:9px;background:transparent;text-align:left;font-family:inherit;cursor:pointer;transition:background .18s ease,box-shadow .18s ease}
    .cmap-row+.cmap-row{margin-top:2px}
    .cmap-row::before{content:'';position:absolute;left:0;top:8px;bottom:8px;width:3px;border-radius:3px;background:var(--pin-color,${FALLBACK_COLOR});opacity:0;transform:scaleY(.3);transition:opacity .2s ease,transform .2s ease}
    .cmap-row:hover,.cmap-row.is-hot{background:color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 8%,var(--fm-surface,#fff))}
    .cmap-row.is-selected{background:color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 13%,var(--fm-surface,#fff));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 30%,transparent)}
    .cmap-row.is-hot::before,.cmap-row.is-selected::before{opacity:1;transform:none}
    .cmap-row:focus-visible{outline:2px solid rgba(var(--primary-rgb,217,48,37),.45);outline-offset:-2px}
    .cmap-row-dot{width:10px;height:10px;border-radius:50%;background:var(--pin-color,${FALLBACK_COLOR});box-shadow:0 0 0 3px color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 16%,transparent)}
    .cmap-row.is-unlocated .cmap-row-dot{background:var(--fm-surface,#fff);border:2px dashed color-mix(in srgb,var(--pin-color,${FALLBACK_COLOR}) 60%,#98a2b3);box-shadow:none;width:6px;height:6px}
    .cmap-row-main{min-width:0}
    .cmap-row-title{color:var(--fm-text,#18222d);font-size:12px;font-weight:1000;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .cmap-row-addr{margin-top:2px;color:var(--fm-text-3,#768293);font-size:11px;font-weight:850;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .cmap-row-side{display:flex;align-items:center;gap:6px;color:var(--fm-text-4,#98a2b3);font-size:10px;font-weight:950;white-space:nowrap}
    .cmap-row-flag{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-3,#667085)}
    .cmap-row-open{width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;border-radius:7px;color:var(--fm-text-4,#98a2b3);opacity:0;transform:translateX(-4px);transition:opacity .16s ease,transform .16s ease,background .16s ease,color .16s ease}
    .cmap-row:hover .cmap-row-open,.cmap-row.is-selected .cmap-row-open,.cmap-row:focus-visible .cmap-row-open{opacity:1;transform:none}
    .cmap-row-open:hover{background:var(--fm-surface,#fff);color:var(--primary-readable,var(--primary,#d93025))}
    .cmap-row.is-new{animation:cmap-row-in .32s ease both}
    @keyframes cmap-row-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
    .cmap-empty{padding:26px 14px;color:var(--fm-text-4,#98a2b3);font-size:12px;font-weight:900;text-align:center;line-height:1.4}
    .cmap-empty > i{display:block;margin-bottom:8px;color:#c7ced8;font-size:18px}
    .cmap-empty.is-view{padding:34px 18px;animation:cmap-row-in .32s ease both}
    .cmap-empty.is-view > i{width:44px;height:44px;margin:0 auto 12px;display:flex;align-items:center;justify-content:center;border-radius:14px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-4,#98a2b3);font-size:18px}
    .cmap-empty strong{display:block;margin-bottom:4px;color:var(--fm-text-2,#344054);font-size:13px;font-weight:1000}
    .cmap-empty span{display:block;color:var(--fm-text-4,#98a2b3);font-size:11px;font-weight:850}
    .cmap-empty-create{display:inline-flex;align-items:center;gap:7px;margin-top:10px;padding:8px 14px;border:0;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:12px;font-weight:950;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.12);transition:filter .16s ease,transform .16s ease}
    .cmap-empty-create:hover{filter:brightness(1.06)}
    .cmap-empty-create:active{transform:translateY(1px)}
    .cmap-empty-create i{display:inline;width:auto;height:auto;margin:0;font-size:11px;color:inherit}

    .cmap-reopen{position:absolute;left:calc(12px + var(--fma-dock-inset-left,0px));top:calc(var(--cmap-top,0px) + 12px);z-index:3;display:inline-flex;align-items:center;gap:8px;height:38px;padding:0 13px;border:0;border-radius:12px;background:var(--cmap-glass);-webkit-backdrop-filter:blur(14px) saturate(1.3);backdrop-filter:blur(14px) saturate(1.3);box-shadow:0 8px 22px rgba(15,23,42,.16),0 0 0 1px rgba(15,23,42,.07);color:var(--fm-text-2,#344054);font:900 12px/1 inherit;cursor:pointer;transition:transform .3s cubic-bezier(.2,.8,.2,1),opacity .24s ease,left .34s cubic-bezier(.22,1,.36,1)}
    .cmap-reopen:hover{color:var(--primary-readable,var(--primary,#d93025))}
    .cmap-reopen-count{padding:3px 7px;border-radius:999px;background:rgba(255,255,255,.8);color:var(--fm-text-3,#667085);font-size:10px}
    .cmap-root.is-tray-open .cmap-reopen{opacity:0;transform:translateX(-12px);pointer-events:none}

    /* A sheet (narrower than SHEET_BELOW for its mode; the component sets is-sheet from its own width). */

    /* The sheet is as tall as its list, up to its cap; a longer list scrolls inside it. With no projects it is
       only as tall as the empty state. */
    .cmap-root.is-sheet .cmap-tray{left:8px;right:8px;top:auto;bottom:8px;width:auto;max-width:none;height:auto;max-height:min(56%,440px,calc(100% - var(--cmap-top,0px) - 20px));border-radius:18px;transform:none}
    .cmap-root.is-sheet .cmap-empty.is-view{padding:16px 18px 18px}
    .cmap-root.is-sheet .cmap-empty.is-view > i{margin-bottom:8px}
    .cmap-root.is-sheet:not(.is-tray-open) .cmap-tray{transform:translateY(calc(100% - 62px));opacity:1;pointer-events:auto}
    .cmap-root.is-sheet:not(.is-tray-open) .cmap-list{visibility:hidden;transition:visibility 0s linear .34s}
    .cmap-root.is-sheet .cmap-tray-head{position:relative;padding-top:16px;cursor:pointer;touch-action:none}
    .cmap-root.is-sheet .cmap-tray-grip{display:block;position:absolute;left:50%;top:6px;width:36px;height:4px;margin-left:-18px;border-radius:4px;background:var(--fm-border-strong,#d0d5dd)}
    .cmap-root.is-sheet .cmap-tray-toggle{transform:rotate(-90deg)}
    .cmap-root.is-sheet:not(.is-tray-open) .cmap-tray-toggle{transform:rotate(90deg)}
    .cmap-root.is-sheet .cmap-reopen{display:none}
    .cmap-root.is-sheet .cmap-controls{right:10px;top:calc(var(--cmap-top,0px) + 10px)}
    /* The preview is as wide as the phone allows, so a project's name fits; it is
       kept on screen near the edges (positionPreview sets --cmap-shift). */
    .cmap-root.is-sheet .cmap-preview-card{--cmap-card-w:min(340px,calc(100cqw - 24px));width:var(--cmap-card-w);left:calc(var(--cmap-card-w) / -2);margin-left:var(--cmap-shift,0px)}
    .cmap-root.is-sheet .cmap-preview-card::after{left:calc(50% - var(--cmap-shift,0px))}
    .cmap-root.is-sheet .cmap-preview-body{padding:12px 12px 12px 14px}
    .cmap-root.is-sheet .cmap-preview-close{right:4px;top:4px;width:40px;height:40px;border-radius:10px;font-size:15px}
    .cmap-root.is-sheet .cmap-preview-title{padding-right:38px;font-size:15px;line-height:1.25;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
    .cmap-root.is-sheet .cmap-preview-addr{padding-right:6px}
    /* A phone: Open project is an icon, and the camera takes photos for the project. */
    @media (max-width: 820px){
      .cmap-preview-foot .cmap-open{width:40px;height:40px;padding:0;justify-content:center;border-radius:10px}
      .cmap-open-label{display:none}
      .cmap-camera{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;box-sizing:border-box;border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);font-size:14px;cursor:pointer;transition:transform .14s ease,background .14s ease,color .14s ease}
      .cmap-camera:active{transform:scale(.9);background:var(--fm-surface-3,#f2f4f7)}
      .cmap-open:active{transform:scale(.94)}
    }
    @media (prefers-reduced-motion: reduce){
      .cmap-root *,.cmap-root *::before,.cmap-root *::after{animation:none!important;transition:none!important}
    }
  `;


  function ensureStyles(){
    if (document.getElementById('crm-map-widget-css')) return;
    const style = document.createElement('style'); style.id = 'crm-map-widget-css'; style.textContent = STYLES; document.head.appendChild(style);
  }

  /** One map in `container`; `mode` is "full" (behind the CRM header) or "widget" (a dashboard tile). */
  function create(container, options = {}){
    const mode = options.mode === 'widget' ? 'widget' : 'full';
    const state = {
      root: null,
      map: null,
      layer: null,
      LayerClass: null,
      mapsFailed: false,
      mapsPromise: null,
      model: null,
      items: new Map(),
      order: [],
      // Stages (or boards) whose header is collapsed: their projects leave the list and the map.
      collapsedGroups: new Set(),
      collapsedKey: '',
      collapsedNamesKey: '',
      collapsedSaved: null,
      scopeKey: null,
      selectedId: '',
      hotId: '',
      // Open beside the map; on a phone, keep the first-project action visible until the person collapses it.
      trayOpen: null,
      trayPreferenceKey: '',
      mapType: readStorage(MAP_TYPE_STORAGE_KEY, 'roadmap') === 'hybrid' ? 'hybrid' : 'roadmap',
      markers: new Map(),
      clusters: new Map(),
      previewEl: null,
      tipEl: null,
      fitSignature: '',
      userMovedSinceFit: false,
      programmaticMove: 0,
      flightToken: 0,
      seenRowIds: new Set(),
      geocodeCache: null,
      geocodeQueue: [],
      geocodePending: new Set(),
      geocodeRunning: false,
      geocodeInFlight: 0,
      geocodeCount: 0,
      geocoder: null,
      refreshTimer: 0
    };

    /* ---------- Google Maps ---------- */
    function mapsReady(){ return !!(window.google?.maps?.Map && window.google?.maps?.OverlayView && window.google?.maps?.LatLngBounds); }
    function ensureMaps(){
      if (mapsReady()) return Promise.resolve(true);
      if (state.mapsPromise) return state.mapsPromise;
      state.mapsPromise = (async () => {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
          if (mapsReady()) return true;
          if (typeof window.google?.maps?.importLibrary === 'function') {
            try {
              await window.google.maps.importLibrary('maps');
              await window.google.maps.importLibrary('geocoding').catch(() => null);
              if (mapsReady()) return true;
            } catch (error) {}
          }
          await wait(250);
        }
        return mapsReady();
      })().finally(() => { state.mapsPromise = null; });
      return state.mapsPromise;
    }

    const MAP_STYLES = [
      { featureType:'poi', stylers:[{ visibility:'off' }] },
      { featureType:'transit', stylers:[{ visibility:'off' }] },
      { featureType:'road', elementType:'labels.icon', stylers:[{ visibility:'off' }] },
      { featureType:'landscape', stylers:[{ saturation:-60 }, { lightness:12 }] },
      { featureType:'road', stylers:[{ saturation:-80 }] },
      { featureType:'road.highway', elementType:'geometry', stylers:[{ lightness:28 }] },
      { featureType:'water', stylers:[{ saturation:-35 }, { lightness:8 }] },
      { featureType:'administrative', elementType:'labels.text.fill', stylers:[{ color:'#5b6573' }] }
    ];

    function createLayerClass(){
      return class ProjectPinLayer extends window.google.maps.OverlayView {
        constructor(){
          super();
          this.div = document.createElement('div');
          this.div.className = 'cmap-layer';
        }
        onAdd(){
          this.getPanes().overlayMouseTarget.appendChild(this.div);
          // Pins and clusters keep their clicks off the map, but the wheel and drags
          // over them still zoom and pan it (GP-472). The preview card keeps all of its own.
          window.google.maps.OverlayView.preventMapHitsFrom?.(this.div);
          // A drag that starts on a pin pans the map; releasing it there is not a click on the pin.
          let down = null;
          this.div.addEventListener('pointerdown', (event) => { down = { x:event.clientX, y:event.clientY }; }, true);
          this.div.addEventListener('click', (event) => {
            const moved = down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 6;
            down = null;
            if (moved && !event.target.closest?.('.cmap-preview')) { event.stopPropagation(); event.preventDefault(); }
          }, true);
        }
        onRemove(){ this.div.remove(); }
        draw(){ layoutMarkers(); }
      };
    }

    function buildMap(){
      const canvas = state.root.querySelector('.cmap-canvas');
      state.map = new window.google.maps.Map(canvas, {
        center: DEFAULT_CENTER,
        zoom: 4,
        minZoom: 3,
        maxZoom: 20,
        mapTypeId: state.mapType,
        disableDefaultUI: true,
        zoomControl: !isSheet(),
        zoomControlOptions: { position: window.google.maps.ControlPosition?.RIGHT_BOTTOM },
        clickableIcons: false,
        gestureHandling: 'greedy',
        keyboardShortcuts: true,
        styles: MAP_STYLES,
        backgroundColor: '#e9edf1',
        // The camera tween moves zoom continuously; whole-level zoom would step.
        isFractionalZoomEnabled: true
      });
      state.LayerClass = state.LayerClass || createLayerClass();
      state.layer = new state.LayerClass();
      state.layer.setMap(state.map);
      state.map.addListener('click', () => select('', { pan:false }));
      const markMoved = () => { if (!state.programmaticMove && !state.cameraAnimating) state.userMovedSinceFit = true; };
      state.map.addListener('dragstart', () => { cancelCamera(); markMoved(); hideTip(); });
      state.map.addListener('zoom_changed', () => { markMoved(); hideTip(); });
      syncMapTypeButton();
    }

    /* ---------- Locations ---------- */
    function finite(value){ const n = Number(value); return Number.isFinite(n) ? n : null; }
    function validPoint(point){
      if (!point) return null;
      const lat = finite(point.lat), lng = finite(point.lng);
      if (lat == null || lng == null || (lat === 0 && lng === 0) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
      return { lat, lng };
    }
    function addressKey(address){ return String(address || '').trim().toLowerCase().replace(/\s+/g, ' '); }
    function geocodeCache(){
      if (!state.geocodeCache) {
        const stored = readStorage(GEOCODE_STORAGE_KEY, {});
        state.geocodeCache = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
      }
      return state.geocodeCache;
    }
    function cachedPoint(address){
      const entry = geocodeCache()[addressKey(address)];
      if (Array.isArray(entry)) return validPoint({ lat:entry[0], lng:entry[1] });
      return null;
    }
    function cachedFailure(address){
      const entry = geocodeCache()[addressKey(address)];
      return !!(entry && !Array.isArray(entry) && Number(entry.failed_at) > Date.now() - GEOCODE_FAILURE_RETRY_MS);
    }
    function rememberGeocode(address, point){
      const cache = geocodeCache();
      const key = addressKey(address);
      delete cache[key];
      cache[key] = point ? [Math.round(point.lat * 1e6) / 1e6, Math.round(point.lng * 1e6) / 1e6] : { failed_at: Date.now() };
      const keys = Object.keys(cache);
      for (let i = 0; i < keys.length - GEOCODE_CACHE_LIMIT; i++) delete cache[keys[i]];
      writeStorage(GEOCODE_STORAGE_KEY, cache);
    }
    function enqueueGeocoding(){
      for (const id of state.order) {
        const item = state.items.get(id);
        if (!item || item.point || !item.address) continue;
        const key = addressKey(item.address);
        if (state.geocodePending.has(key) || cachedFailure(item.address)) continue;
        state.geocodePending.add(key);
        state.geocodeQueue.push(item.address);
      }
      runGeocoder();
    }
    // A few lookups at a time: one after another, a few hundred addresses took most of a minute.
    // Projects the server has already placed never get here (public/v1/projects/location.ts).
    async function runGeocoder(){
      if (state.geocodeRunning || !state.geocodeQueue.length) return;
      if (!window.google?.maps?.Geocoder) return;
      state.geocodeRunning = true;
      state.geocodeInFlight = 0;
      renderTrayHead();
      state.geocoder = state.geocoder || new window.google.maps.Geocoder();
      const lane = async () => {
        while (state.geocodeQueue.length && state.geocodeCount < GEOCODE_SESSION_LIMIT && state.root?.isConnected) {
          const address = state.geocodeQueue.shift();
          state.geocodeCount += 1;
          state.geocodeInFlight += 1;
          let point = null;
          let retry = false;
          try {
            const response = await state.geocoder.geocode({ address });
            const location = response?.results?.[0]?.geometry?.location;
            point = location ? validPoint({ lat:location.lat(), lng:location.lng() }) : null;
          } catch (error) {
            const code = String(error?.code || error?.message || '');
            retry = /OVER_QUERY_LIMIT|UNKNOWN_ERROR/i.test(code);
          } finally {
            state.geocodeInFlight -= 1;
          }
          if (retry) { state.geocodeQueue.push(address); await wait(GEOCODE_RETRY_MS); continue; }
          rememberGeocode(address, point);
          state.geocodePending.delete(addressKey(address));
          if (point) applyGeocode(address, point);
          else scheduleRefresh();
        }
      };
      try {
        await Promise.all(Array.from({ length: GEOCODE_CONCURRENCY }, lane));
      } finally {
        state.geocodeRunning = false;
        state.geocodeInFlight = 0;
        if (!state.geocodeQueue.length || state.geocodeCount >= GEOCODE_SESSION_LIMIT) {
          state.geocodeQueue.forEach((address) => state.geocodePending.delete(addressKey(address)));
          state.geocodeQueue = [];
        }
        scheduleRefresh();
      }
    }
    function applyGeocode(address, point){
      const key = addressKey(address);
      for (const item of state.items.values()) {
        if (!item.point && addressKey(item.address) === key) { item.point = point; item.geocoded = true; }
      }
      scheduleRefresh();
    }
    // Throttled, so pins appear steadily while addresses are located; the camera
    // follows them until the person moves the map themselves.
    function scheduleRefresh(){
      if (state.refreshTimer) return;
      state.refreshTimer = setTimeout(() => {
        state.refreshTimer = 0;
        if (!state.root?.isConnected) return;
        renderTray();
        syncMarkers();
        if (!state.userMovedSinceFit) fitAll({ animate:true });
      }, 400);
    }

    /* ---------- Model ---------- */
    function visibleItems(){
      return state.order.map((id) => state.items.get(id)).filter((item) => item && !state.collapsedGroups.has(item.groupId));
    }
    function locatedItems(){ return visibleItems().filter((item) => item.point); }

    // Remembered per person and organization, for each board (or the stage view) separately: in the person's
    // preferences (GP-527); this browser's localStorage is only read until the first save there.
    const plainObject = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : null;
    // Kept on this device only while this is a prototype; My Projects' map keeps its own in the person's preferences.
    function savedCollapsed(){ return null; }
    function storedCollapsed(){
      const saved = savedCollapsed();
      return { ...(saved ? plainObject(saved.scopes) : plainObject(readStorage(state.collapsedKey, {}))) || {} };
    }
    function rememberCollapsed(){
      const stored = storedCollapsed();
      delete stored[state.scopeKey];
      if (state.collapsedGroups.size) stored[state.scopeKey] = [...state.collapsedGroups];
      const keys = Object.keys(stored);
      for (let i = 0; i < keys.length - COLLAPSED_SCOPE_LIMIT; i++) delete stored[keys[i]];
      writeStorage(state.collapsedKey, stored);
      return stored;
    }
    // The same header can come with another id: the stages drawn before the boards load
    // (or when shared projects are shown) are not the board's columns. Its name, as the
    // person last left it, decides; ids remembered for the board are the fallback.
    const groupName = (title) => String(title || '').trim().toLowerCase();
    function storedCollapsedNames(){
      const saved = savedCollapsed();
      return { ...(saved ? plainObject(saved.names) : plainObject(readStorage(state.collapsedNamesKey, {}))) || {} };
    }
    function applyCollapsedNames(names = storedCollapsedNames()){
      for (const group of Array.isArray(state.model?.groups) ? state.model.groups : []) {
        const collapsed = names[groupName(group.title)];
        if (collapsed === true) state.collapsedGroups.add(String(group.id));
        else if (collapsed === false) state.collapsedGroups.delete(String(group.id));
      }
    }
    function rememberCollapsedName(id, collapsed){
      const names = storedCollapsedNames();
      const group = (Array.isArray(state.model?.groups) ? state.model.groups : []).find((item) => String(item.id) === id);
      const name = groupName(group?.title);
      if (!name) return names;
      delete names[name];
      names[name] = collapsed;
      const keys = Object.keys(names);
      for (let i = 0; i < keys.length - COLLAPSED_NAME_LIMIT; i++) delete names[keys[i]];
      writeStorage(state.collapsedNamesKey, names);
      return names;
    }
    function saveCollapsed(){ /* this device only (savedCollapsed) */ }
    function toggleGroup(id){
      if (state.collapsedGroups.has(id)) state.collapsedGroups.delete(id);
      else state.collapsedGroups.add(id);
      const names = rememberCollapsedName(id, state.collapsedGroups.has(id));
      applyCollapsedNames(names);
      saveCollapsed(names, rememberCollapsed());
      const selected = state.items.get(state.selectedId);
      if (selected && state.collapsedGroups.has(selected.groupId)) select('', { pan:false });
      state.userMovedSinceFit = false;
      renderTray();
      syncMarkers();
      maybeFit();
      // The list was redrawn: keep the keyboard on the header that was pressed.
      state.root?.querySelector(`.cmap-group-head[data-group="${CSS.escape(id)}"]`)?.focus({ preventScroll:true });
    }

    function update(container, model){
      if (!container) return;
      // A collapse in another organization must not hide a new organization's first-project action.
      const person = `${window.__APP?.userOrgId || 'default'}:${window.__APP?.userId || 'default'}`;
      const trayPreferenceKey = `${TRAY_STORAGE_KEY}:${mode}:${person}`;
      if (state.trayPreferenceKey !== trayPreferenceKey) {
        state.trayPreferenceKey = trayPreferenceKey;
        const stored = readStorage(trayPreferenceKey, null);
        state.trayOpen = typeof stored === 'boolean' ? stored : null;
        state.trayRemembered = typeof stored === 'boolean';
      }
      ensureStyles();
      if (!state.root) createRoot();
      if (state.root.parentNode !== container) {
        container.innerHTML = '';
        container.appendChild(state.root);
        // Re-attached after another view: the map needs its size again.
        if (state.map) setTimeout(() => { window.google?.maps?.event?.trigger?.(state.map, 'resize'); state.layer?.draw?.(); }, 0);
      }
      syncSheet();
      if (state.trayOpen == null) setTrayOpen(model?.empty === 'none' || !isSheet(), { remember:false });
      state.model = model || {};
      const scopeKey = String(model?.scopeKey || '');
      const collapsedKey = `${COLLAPSED_STORAGE_KEY}:${person}`;
      // Read again when the person's preferences arrive (or change) after the map was first drawn.
      const saved = savedCollapsed();
      if (scopeKey !== state.scopeKey || collapsedKey !== state.collapsedKey || saved !== state.collapsedSaved) {
        state.scopeKey = scopeKey;
        state.collapsedKey = collapsedKey;
        state.collapsedSaved = saved;
        const stored = storedCollapsed()[scopeKey];
        state.collapsedGroups = new Set(Array.isArray(stored) ? stored.map(String) : []);
      }
      state.collapsedNamesKey = `${COLLAPSED_STORAGE_KEY}:names:${person}`;
      applyCollapsedNames();
      const previous = state.items;
      state.items = new Map();
      state.order = [];
      for (const raw of Array.isArray(model?.items) ? model.items : []) {
        const id = String(raw?.id || '');
        if (!id || state.items.has(id)) continue;
        const known = validPoint(raw.point);
        const prior = previous.get(id);
        const point = known || (raw.address ? cachedPoint(raw.address) : null) || (prior?.geocoded && addressKey(prior.address) === addressKey(raw.address) ? prior.point : null);
        state.items.set(id, { ...raw, id, color: safeColor(raw.color), point, geocoded: !known && !!point });
        state.order.push(id);
      }
      if (state.selectedId && !state.items.has(state.selectedId)) state.selectedId = '';
      if (state.hotId && !state.items.has(state.hotId)) state.hotId = '';
      renderTray();
      ensureMaps().then((ok) => {
        if (!state.root?.isConnected) return;
        if (!ok) { state.mapsFailed = true; renderStatus(); return; }
        state.mapsFailed = false;
        if (!state.map) buildMap();
        syncMarkers();
        maybeFit();
        enqueueGeocoding();
      });
    }

    function maybeFit(){
      const signature = [state.scopeKey, [...state.collapsedGroups].sort().join(','), visibleItems().map((item) => item.id).sort().join(',')].join('|');
      if (signature === state.fitSignature) return;
      const first = !state.fitSignature;
      state.fitSignature = signature;
      fitAll({ animate: !first });
    }

    /* ---------- DOM ---------- */
    function createRoot(){
      const root = document.createElement('div');
      root.className = `cmap-root is-${mode}` + (state.trayOpen ? ' is-tray-open' : '');
      // The docked assistant floats over the map as a panel like the tray, beside it (GP-348); it sets
      // --fma-dock-inset-left/right on the root so the tray and the controls move over.
      root.dataset.fmaDockEdge = 'float';
      root.innerHTML = `
        <div class="cmap-canvas" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_ac497e7c719b1a","Projects map") ?? "Projects map")}"></div>
        <div class="cmap-status" hidden><div class="cmap-status-card"></div></div>
        <button type="button" class="cmap-reopen" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_3beab267cf4dfb","Show project list") ?? "Show project list")}"><i class="fas fa-list-ul" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("projects","m_19156e80fc8a6e","Projects") ?? "Projects")}</span><span class="cmap-reopen-count">0</span></button>
        <div class="cmap-controls">
          <div class="cmap-ctl-group">
            <button type="button" class="cmap-ctl" data-cmap-fit aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_3afa35f5e4fa87","Show all projects") ?? "Show all projects")}" title="${(globalThis.PlatformLanguage?.htmlText("projects","m_3afa35f5e4fa87","Show all projects") ?? "Show all projects")}"><i class="fas fa-expand" aria-hidden="true"></i></button>
            <button type="button" class="cmap-ctl" data-cmap-satellite aria-pressed="false" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_ec6e882a073b75","Satellite view") ?? "Satellite view")}" title="${(globalThis.PlatformLanguage?.htmlText("projects","m_ec6e882a073b75","Satellite view") ?? "Satellite view")}"><i class="fas fa-satellite" aria-hidden="true"></i></button>
          </div>
        </div>
        <section class="cmap-tray" data-fma-dock-match aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_860325016c9c17","Projects on the map") ?? "Projects on the map")}">
          <div class="cmap-tray-head">
            <span class="cmap-tray-grip" aria-hidden="true"></span>
            <div class="cmap-tray-title"><strong></strong><div class="cmap-tray-sub"></div></div>
            <button type="button" class="cmap-tray-toggle" aria-expanded="true" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_fd21d140e2f496","Hide project list") ?? "Hide project list")}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>
          </div>
          <div class="cmap-list"></div>
        </section>`;
      state.root = root;
      if (typeof ResizeObserver === 'function') { state.resize = new ResizeObserver(() => syncSheet()); state.resize.observe(root); }
      root.querySelector('.cmap-reopen').addEventListener('click', () => setTrayOpen(true));
      root.querySelector('.cmap-tray-toggle').addEventListener('click', (event) => { event.stopPropagation(); setTrayOpen(!state.trayOpen); });
      root.querySelector('.cmap-tray-head').addEventListener('click', (event) => {
        if (event.target.closest('button')) return;
        if (isSheet()) setTrayOpen(!state.trayOpen);
      });
      bindSheetDrag(root.querySelector('.cmap-tray-head'));
      root.querySelector('[data-cmap-fit]').addEventListener('click', () => { state.userMovedSinceFit = false; fitAll({ animate:true }); });
      root.querySelector('[data-cmap-satellite]').addEventListener('click', () => {
        state.mapType = state.mapType === 'hybrid' ? 'roadmap' : 'hybrid';
        writeStorage(MAP_TYPE_STORAGE_KEY, state.mapType);
        state.map?.setMapTypeId(state.mapType);
        syncMapTypeButton();
      });
      const list = root.querySelector('.cmap-list');
      list.addEventListener('click', (event) => {
        if (event.target.closest('[data-cmap-new-project]')) { state.model?.create?.(); return; }
        const head = event.target.closest('.cmap-group-head');
        if (head) { toggleGroup(head.dataset.group); return; }
        const row = event.target.closest('.cmap-row');
        if (!row) return;
        const item = state.items.get(row.dataset.id);
        if (!item) return;
        if (event.target.closest('.cmap-row-open') || !item.point) { openItem(item); return; }
        select(item.id, { pan:true, from:'list' });
      });
      list.addEventListener('mouseover', (event) => {
        const row = event.target.closest('.cmap-row');
        if (row) setHot(row.dataset.id, 'list');
      });
      list.addEventListener('mouseleave', () => setHot('', 'list'));
      list.addEventListener('focusin', (event) => {
        const row = event.target.closest('.cmap-row');
        if (row) setHot(row.dataset.id, 'list');
      });
      root.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && state.selectedId) { select('', { pan:false }); event.stopPropagation(); }
      });
    }

    function isSheet(){ return !!state.root && state.root.classList.contains('is-sheet'); }
    // The list is a sheet when the map is narrow for its mode; measured here, not by the screen, so a widget is a sheet on a wide page.
    function syncSheet(){
      if (!state.root?.isConnected) return;
      const width = state.root.getBoundingClientRect().width;
      if (!width) return;
      const sheet = width <= (SHEET_BELOW[mode] || SHEET_BELOW.full);
      if (sheet === state.root.classList.contains('is-sheet')) return;
      state.root.classList.toggle('is-sheet', sheet);
      if (state.map) state.map.setOptions({ zoomControl: !sheet });
      // A tile measures narrow while its dashboard lays out: until the person opens or closes the list, it follows the width.
      if (!state.trayRemembered && state.trayOpen != null) setTrayOpen(!sheet, { remember:false });
    }
    function setTrayOpen(open, options = {}){
      const changed = state.trayOpen != null && state.trayOpen !== !!open;
      state.trayOpen = !!open;
      if (options.remember !== false && changed) { writeStorage(state.trayPreferenceKey, state.trayOpen); state.trayRemembered = true; }
      state.root?.classList.toggle('is-tray-open', state.trayOpen);
      const toggle = state.root?.querySelector('.cmap-tray-toggle');
      if (toggle) {
        toggle.setAttribute('aria-expanded', String(state.trayOpen));
        if (state.trayOpen) toggle.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("projects","m_fd21d140e2f496","Hide project list") ?? "Hide project list"));
        else toggle.setAttribute('aria-label', (globalThis.PlatformLanguage?.text("projects","m_3beab267cf4dfb","Show project list") ?? "Show project list"));
      }
    }
    function bindSheetDrag(handle){
      let startY = null;
      handle.addEventListener('pointerdown', (event) => { if (isSheet() && !event.target.closest('button')) startY = event.clientY; });
      window.addEventListener('pointerup', state.onPointerUp = (event) => {
        if (startY == null) return;
        const delta = event.clientY - startY;
        startY = null;
        if (delta > 30 && state.trayOpen) setTrayOpen(false);
        else if (delta < -30 && !state.trayOpen) setTrayOpen(true);
      });
    }
    function syncMapTypeButton(){
      const button = state.root?.querySelector('[data-cmap-satellite]');
      if (button) button.setAttribute('aria-pressed', String(state.mapType === 'hybrid'));
    }

    function renderStatus(){
      const status = state.root?.querySelector('.cmap-status');
      if (!status) return;
      const card = status.querySelector('.cmap-status-card');
      // FM-392: projects without a location say so on their own rows and in the tray, so the map gets no card for it.
      if (state.mapsFailed) {
        status.hidden = false;
        card.innerHTML = `<i class="fas fa-map" aria-hidden="true"></i><span>${(globalThis.PlatformLanguage?.htmlText("projects","m_af2632c7a0ecb8","The map could not be loaded. The list still shows every project.") ?? "The map could not be loaded. The list still shows every project.")}</span>`;
        return;
      }
      status.hidden = true;
    }

    function renderTrayHead(){
      if (!state.root) return;
      // The title counts every project in the list, collapsed stages included; the line under it is about the expanded ones.
      const total = state.order.length;
      const visible = visibleItems();
      const located = visible.filter((item) => item.point).length;
      const missing = visible.length - located;
      const title = state.root.querySelector('.cmap-tray-title strong');
      const sub = state.root.querySelector('.cmap-tray-sub');
      if (!state.order.length && state.model?.empty) {
        title.textContent = (globalThis.PlatformLanguage?.text("projects","m_19156e80fc8a6e","Projects") ?? "Projects");
        sub.textContent = '';
        state.root.querySelector('.cmap-reopen-count').textContent = '0';
        return;
      }
      // The host names its rows ("12 leads"); projects by default.
      if (typeof state.model?.countLabel === 'function') title.textContent = state.model.countLabel(total);
      else if (total === 1) title.textContent = (globalThis.PlatformLanguage?.text("projects","m_a5aed43e7f4a23","1 project") ?? "1 project");
      else title.textContent = ((v0) => globalThis.PlatformLanguage?.text("projects","m_79e82d0b1623d6",`${v0} projects`,{v0}) ?? `${v0} projects`)(total);
      const locating = state.geocodeRunning || state.geocodeQueue.length;
      sub.innerHTML = `${locating ? '<i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>' : ''}<span></span>`;
      const subText = sub.querySelector('span');
      if (locating) subText.textContent = ((v0) => globalThis.PlatformLanguage?.text("projects","m_657063d3eb6d4c",`Locating ${v0} addresses…`,{v0}) ?? `Locating ${v0} addresses…`)(state.geocodeQueue.length + Math.max(1, state.geocodeInFlight));
      else if (!visible.length) subText.textContent = '';
      else if (missing) subText.textContent = ((v0,v1) => globalThis.PlatformLanguage?.text("projects","m_bb6033be5beecd",`${v0} on the map · ${v1} without a location`,{v0,v1}) ?? `${v0} on the map · ${v1} without a location`)(located,missing);
      else subText.textContent = (globalThis.PlatformLanguage?.text("projects","m_fd6f1fb0ffdb94","All on the map") ?? "All on the map");
      state.root.querySelector('.cmap-reopen-count').textContent = String(total);
    }

    // A project still named by its address shows the address once: line 1 as the title, line 2 beneath.
    function addressKeyText(value){ return String(value || '').toLowerCase().replace(/,?\s*(usa|united states)\s*$/, '').replace(/[^a-z0-9]/g, ''); }
    function titleIsAddress(item){
      const title = addressKeyText(item.title);
      if (!title) return true;
      const line1 = addressKeyText(item.line1), full = addressKeyText([item.line1, item.line2].filter(Boolean).join(' '));
      return title === line1 || title === full || (full && full.startsWith(title)) || (title.startsWith(line1) && line1.length > 0 && full.startsWith(title.slice(0, full.length)));
    }
    function displayLines(item){
      if (titleIsAddress(item)) return { title:item.line1 || item.title || '', lines:[item.line2].filter(Boolean) };
      return { title:item.title, lines:[item.line1, item.line2].filter(Boolean) };
    }

    function rowHtml(item, isNew){
      const classes = ['cmap-row'];
      if (!item.point) classes.push('is-unlocated');
      if (item.id === state.selectedId) classes.push('is-selected');
      if (item.id === state.hotId) classes.push('is-hot');
      if (isNew) classes.push('is-new');
      const locating = !item.point && item.address && state.geocodePending.has(addressKey(item.address));
      const flag = item.point ? '' : (locating
        ? `<span class="cmap-row-flag"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_68601f4e03fe5a","Locating") ?? "Locating")}</span>`
        : `<span class="cmap-row-flag" title="${(globalThis.PlatformLanguage?.htmlText("projects","m_44a65246c745c8","This project has no location to show on the map") ?? "This project has no location to show on the map")}"><i class="fas fa-location-crosshairs" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_dd869d1ad0872f","No location") ?? "No location")}</span>`);
      const shown = displayLines(item);
      const addr = shown.lines.join(', ');
      return `<button type="button" class="${classes.join(' ')}" data-id="${escapeHtml(item.id)}" style="--pin-color:${item.color}"><span class="cmap-row-dot" aria-hidden="true"></span><span class="cmap-row-main"><span class="cmap-row-title" style="display:block">${escapeHtml(shown.title)}</span><span class="cmap-row-addr" style="display:block">${escapeHtml(addr || item.groupTitle || '')}</span></span><span class="cmap-row-side">${flag}<span class="cmap-row-open" title="${(globalThis.PlatformLanguage?.htmlText("projects","m_27136d1254783a","Open project") ?? "Open project")}"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i></span></span></button>`;
    }

    function renderList(){
      const list = state.root.querySelector('.cmap-list');
      if (!state.order.length && state.model?.empty) {
        // The viewer has nothing to draw: the map stays a map and this says why.
        const filtered = state.model.empty === 'filtered';
        const title = filtered
          ? (globalThis.PlatformLanguage?.htmlText("projects","projects_map_empty_filtered_title","Nothing matches these filters") ?? "Nothing matches these filters")
          : (globalThis.PlatformLanguage?.htmlText("projects","projects_map_empty_none_title","No projects yet") ?? "No projects yet");
        const detail = filtered
          ? (globalThis.PlatformLanguage?.htmlText("projects","projects_map_empty_filtered_detail","Clear the filters or search for something else.") ?? "Clear the filters or search for something else.")
          : (globalThis.PlatformLanguage?.htmlText("projects","projects_map_empty_none_detail","New projects appear here and on the map.") ?? "New projects appear here and on the map.");
        // With no projects yet, the way to start one sits right under the message.
        const create = !filtered && typeof state.model.create === 'function'
          ? `<button type="button" class="cmap-empty-create" data-cmap-new-project><i class="fas fa-plus" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("projects","projects_map_empty_new_project","New project") ?? "New project")}</button>`
          : '';
        const html = `<div class="cmap-empty is-view" role="status"><i class="fas ${filtered ? 'fa-filter' : 'fa-map-location-dot'}" aria-hidden="true"></i><strong>${title}</strong>${create || `<span>${detail}</span>`}</div>`;
        // Unchanged on a redraw, so the entrance plays once.
        if (list.__emptyHtml !== html) { list.innerHTML = html; list.__emptyHtml = html; }
        state.seenRowIds = new Set();
        return;
      }
      if (!state.order.length) {
        list.__emptyHtml = '';
        list.innerHTML = `<div class="cmap-empty"><i class="fas fa-map-location-dot" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("projects","m_eebd895a6b0138","No projects match this view.") ?? "No projects match this view.")}</div>`;
        return;
      }
      list.__emptyHtml = '';
      const scroll = list.scrollTop;
      // One header per stage (or board), in the viewer's stage order; a project with no location comes last in its stage.
      const groups = new Map();
      for (const group of Array.isArray(state.model?.groups) ? state.model.groups : []) groups.set(String(group.id), { id:String(group.id), title:group.title || '', color:safeColor(group.color), items:[] });
      for (const id of state.order) {
        const item = state.items.get(id);
        if (!groups.has(item.groupId)) groups.set(item.groupId, { id:item.groupId, title:item.groupTitle || '', color:item.color, items:[] });
        groups.get(item.groupId).items.push(item);
      }
      const seen = state.seenRowIds;
      const firstRender = !seen.size;
      const shown = [];
      let html = '';
      for (const group of groups.values()) {
        if (!group.items.length) continue;
        const open = !state.collapsedGroups.has(group.id);
        const rows = open ? [...group.items.filter((item) => item.point), ...group.items.filter((item) => !item.point)] : [];
        shown.push(...rows);
        html += `<div class="cmap-group" role="group" aria-label="${escapeHtml(group.title)}"><button type="button" class="cmap-group-head" data-group="${escapeHtml(group.id)}" aria-expanded="${open}" style="--pin-color:${group.color}"><span class="cmap-group-dot" aria-hidden="true"></span><span class="cmap-group-title">${escapeHtml(group.title)}</span><span class="cmap-group-count">${group.items.length}</span><i class="fas fa-chevron-down cmap-group-caret" aria-hidden="true"></i></button>${rows.map((item) => rowHtml(item, !firstRender && !seen.has(item.id))).join('')}</div>`;
      }
      // GP-398 GP-403: the viewer's poll redraws the map; the list is patched by row id, so its scroll, the focused row
      // and hover survive and only new or changed rows are touched. docs/architecture/incremental-refresh.md
      if (window.PlatformUI?.patchChildren) {
        window.PlatformUI.patchChildren(list, html, { key:(node) => node.dataset?.id ? `row:${node.dataset.id}` : node.classList?.contains('cmap-group') ? `group:${node.querySelector(':scope > .cmap-group-head')?.dataset.group || ''}` : null });
      } else {
        list.innerHTML = html;
        list.scrollTop = scroll;
      }
      state.seenRowIds = new Set(shown.map((item) => item.id));
    }

    function renderTray(){
      if (!state.root) return;
      renderTrayHead();
      renderList();
      renderStatus();
      setTrayOpen(state.trayOpen, { remember:false });
    }

    /* ---------- Markers ---------- */
    function markerFor(item){
      let entry = state.markers.get(item.id);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'cmap-marker is-entering';
        el.dataset.id = item.id;
        el.innerHTML = `<span class="cmap-pulse" aria-hidden="true"></span><button type="button" class="cmap-pin"></button>`;
        const pin = el.querySelector('.cmap-pin');
        pin.addEventListener('mouseenter', () => { setHot(item.id, 'pin'); showTip(item.id); });
        pin.addEventListener('mouseleave', () => { setHot('', 'pin'); hideTip(); });
        pin.addEventListener('focus', () => { setHot(item.id, 'pin'); if (pin.matches(':focus-visible')) showTip(item.id); });
        pin.addEventListener('blur', () => { setHot('', 'pin'); hideTip(); });
        pin.addEventListener('click', (event) => { event.stopPropagation(); select(item.id, { pan:true, from:'pin' }); });
        entry = { el, item };
        state.markers.set(item.id, entry);
        state.layer.div.appendChild(el);
        const delay = reducedMotion() ? 0 : Math.min(320, state.markers.size * 8);
        setTimeout(() => requestAnimationFrame(() => el.classList.remove('is-entering')), delay);
      }
      entry.item = item;
      entry.el.style.setProperty('--pin-color', item.color);
      entry.el.querySelector('.cmap-pin').setAttribute('aria-label', [item.title, item.line1, item.groupTitle].filter(Boolean).join(', '));
      entry.el.classList.remove('is-leaving');
      entry.el.classList.toggle('is-selected', item.id === state.selectedId);
      entry.el.classList.toggle('is-hot', item.id === state.hotId);
      return entry;
    }

    function removeLater(el){
      el.classList.add('is-leaving');
      setTimeout(() => { if (el.classList.contains('is-leaving')) el.remove(); }, reducedMotion() ? 0 : 260);
    }

    function syncMarkers(){
      if (!state.map || !state.layer?.div) return;
      const wanted = new Set();
      for (const item of locatedItems()) { wanted.add(item.id); markerFor(item); }
      for (const [id, entry] of state.markers) {
        if (wanted.has(id)) continue;
        state.markers.delete(id);
        removeLater(entry.el);
      }
      renderStatus();
      layoutMarkers();
    }

    function layoutMarkers(){
      const projection = state.layer?.getProjection?.();
      const mapProjection = state.map?.getProjection?.();
      if (!projection || !state.map) return;
      // Clusters use the whole zoom level, so a camera tween does not rebuild them every frame.
      const zoom = Math.round(state.map.getZoom() || 4);
      const scale = Math.pow(2, zoom);
      const cells = new Map();
      const positions = new Map();
      for (const [id, entry] of state.markers) {
        const latLng = new window.google.maps.LatLng(entry.item.point.lat, entry.item.point.lng);
        const px = projection.fromLatLngToDivPixel(latLng);
        if (!px) continue;
        positions.set(id, px);
        entry.el.style.transform = `translate(${px.x}px, ${px.y}px)`;
        if (zoom > CLUSTER_MAX_ZOOM || !mapProjection) continue;
        const world = mapProjection.fromLatLngToPoint(latLng);
        const key = `${Math.floor(world.x * scale / CLUSTER_CELL_PX)}:${Math.floor(world.y * scale / CLUSTER_CELL_PX)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(id);
      }
      const clustered = new Set();
      const nextClusters = new Map();
      for (const [key, ids] of cells) {
        if (ids.length < 2) continue;
        ids.forEach((id) => clustered.add(id));
        nextClusters.set(`${zoom}:${key}`, ids);
      }
      for (const [id, entry] of state.markers) entry.el.classList.toggle('is-clustered', clustered.has(id));
      for (const [key, cluster] of state.clusters) {
        if (nextClusters.has(key)) continue;
        state.clusters.delete(key);
        removeLater(cluster.el);
      }
      for (const [key, ids] of nextClusters) {
        let cluster = state.clusters.get(key);
        if (!cluster) {
          const el = document.createElement('div');
          el.className = 'cmap-cluster is-entering';
          el.innerHTML = '<button type="button" class="cmap-cluster-btn"><span></span></button>';
          el.querySelector('button').addEventListener('click', (event) => { event.stopPropagation(); zoomToIds(state.clusters.get(key)?.ids || []); });
          state.layer.div.appendChild(el);
          requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('is-entering')));
          cluster = { el, ids };
          state.clusters.set(key, cluster);
        }
        cluster.ids = ids;
        let x = 0, y = 0;
        const colors = new Map();
        for (const id of ids) {
          const px = positions.get(id); x += px.x; y += px.y;
          const color = state.markers.get(id)?.item.color || FALLBACK_COLOR;
          colors.set(color, (colors.get(color) || 0) + 1);
        }
        x /= ids.length; y /= ids.length;
        let angle = 0;
        const stops = [...colors].map(([color, count]) => { const from = angle; angle += count / ids.length * 360; return `${color} ${from}deg ${angle}deg`; });
        const size = Math.round(Math.min(58, 34 + Math.log2(ids.length) * 5));
        cluster.el.style.transform = `translate(${x}px, ${y}px)`;
        cluster.el.style.setProperty('--size', `${size}px`);
        cluster.el.style.setProperty('--ring', `conic-gradient(${stops.join(',')})`);
        cluster.el.querySelector('span').textContent = String(ids.length);
        cluster.el.querySelector('button').setAttribute('aria-label', ((v0) => globalThis.PlatformLanguage?.text("projects","m_93d53b62f82de9",`${v0} projects here. Zoom in.`,{v0}) ?? `${v0} projects here. Zoom in.`)(ids.length));
        cluster.el.classList.toggle('is-hot', ids.includes(state.hotId) || ids.includes(state.selectedId));
      }
      positionPreview(positions);
    }

    function clusterContaining(id){
      for (const cluster of state.clusters.values()) if (cluster.ids.includes(id)) return cluster;
      return null;
    }

    /* ---------- Highlight and selection ---------- */
    function setHot(id, from){
      id = String(id || '');
      if (state.hotId === id) return;
      const previous = state.hotId;
      state.hotId = id;
      for (const target of [previous, id]) {
        if (!target) continue;
        state.markers.get(target)?.el.classList.toggle('is-hot', target === id);
        state.root?.querySelector(`.cmap-row[data-id="${CSS.escape(target)}"]`)?.classList.toggle('is-hot', target === id);
      }
      for (const cluster of state.clusters.values()) cluster.el.classList.toggle('is-hot', cluster.ids.includes(id) || cluster.ids.includes(state.selectedId));
    }
    // GP-535: hovering a pin no longer scrolls the list; it shows a tip with the name and address inside the marker,
    // so it moves with it. Mouse only: a phone's tap opens the preview. One tip element, moved to the hovered pin.
    function showTip(id){
      const entry = state.markers.get(id);
      if (!entry || id === state.selectedId || isSheet() || !window.matchMedia?.('(hover: hover)').matches) { hideTip(); return; }
      const shown = displayLines(entry.item);
      if (!shown.title && !shown.lines.length) { hideTip(); return; }
      const tip = state.tipEl || (state.tipEl = document.createElement('div'));
      tip.className = 'cmap-tip';
      tip.setAttribute('aria-hidden', 'true');
      tip.innerHTML = `${shown.title ? `<div class="cmap-tip-title">${escapeHtml(shown.title)}</div>` : ''}${shown.lines[0] ? `<div class="cmap-tip-addr">${escapeHtml(shown.lines[0])}</div>` : ''}`;
      if (tip.parentNode !== entry.el) entry.el.appendChild(tip);
    }
    function hideTip(){ state.tipEl?.remove(); }
    function revealRow(id){
      if (!state.trayOpen) return;
      const row = state.root?.querySelector(`.cmap-row[data-id="${CSS.escape(id)}"]`);
      const list = row?.closest('.cmap-list');
      if (!row || !list) return;
      // GP-489: the row's sticky stage header covers the top of the list, so the row must land
      // below it (scrollIntoView only keeps it inside the list, where a stage's only row hides).
      const head = row.parentElement?.querySelector(':scope > .cmap-group-head');
      // A stuck header sits at the list's padding edge plus its own `top`.
      const covered = head ? Math.max(0, (parseFloat(getComputedStyle(list).paddingTop) || 0) + (parseFloat(getComputedStyle(head).top) || 0) + head.offsetHeight) : 0;
      const listTop = list.getBoundingClientRect().top + list.clientTop;
      const box = row.getBoundingClientRect();
      const top = listTop + covered + 4;
      const bottom = listTop + list.clientHeight - 4;
      const delta = box.top < top ? box.top - top : box.bottom > bottom ? Math.min(box.bottom - bottom, box.top - top) : 0;
      if (Math.abs(delta) >= 1) list.scrollTo({ top:list.scrollTop + delta, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }

    function select(id, options = {}){
      id = String(id || '');
      const previous = state.selectedId;
      state.selectedId = id;
      for (const target of [previous, id]) {
        if (!target) continue;
        state.markers.get(target)?.el.classList.toggle('is-selected', target === id);
        state.root?.querySelector(`.cmap-row[data-id="${CSS.escape(target)}"]`)?.classList.toggle('is-selected', target === id);
      }
      if (id) hideTip();
      renderPreview();
      if (!id) { layoutMarkers(); return; }
      const item = state.items.get(id);
      if (options.from === 'pin') revealRow(id);
      if (item?.point && options.pan) {
        const current = state.map?.getZoom() || 0;
        const needsZoom = !!clusterContaining(id) || current < (options.from === 'list' ? FOCUS_ZOOM : 0);
        // Close the sheet first so the camera aims at the area that will be visible.
        if (isSheet() && options.from === 'list') setTrayOpen(false);
        // A chosen project is where the person wants to be: nothing re-fits after this.
        state.userMovedSinceFit = true;
        flyTo(item.point, needsZoom ? Math.max(FOCUS_ZOOM, current) : (current || FOCUS_ZOOM));
      }
      layoutMarkers();
    }

    function renderPreview(){
      state.previewEl?.remove();
      state.previewEl = null;
      const item = state.items.get(state.selectedId);
      if (!item?.point || !state.layer?.div) return;
      const el = document.createElement('div');
      el.className = 'cmap-preview';
      const shown = displayLines(item);
      el.style.setProperty('--pin-color', item.color);
      const openLabel = (globalThis.PlatformLanguage?.htmlText("projects","m_27136d1254783a","Open project") ?? "Open project");
      // The viewer offers the camera only where it is loaded; the CSS shows it on a phone.
      const cameraLabel = (globalThis.PlatformLanguage?.htmlText("projects","projects_camera_take_photos","Take photos") ?? "Take photos");
      // The project's chosen cover sits between the stripe and the details; a picture that will not load is removed.
      const cover = item.cover ? `<div class="cmap-preview-cover"><img src="${escapeHtml(item.cover)}" alt="" loading="lazy" decoding="async"></div>` : '';
      const camera = typeof state.model?.camera === 'function' ?`<button type="button" class="cmap-camera" aria-label="${cameraLabel}" data-fm-tooltip="${cameraLabel}"><i class="fas fa-camera" aria-hidden="true"></i></button>` : '';
      el.innerHTML = `<div class="cmap-preview-card" role="dialog" aria-label="${escapeHtml(item.title || item.line1 || '')}"><div class="cmap-preview-stripe"></div>${cover}<div class="cmap-preview-body"><button type="button" class="cmap-preview-close" aria-label="${(globalThis.PlatformLanguage?.htmlText("projects","m_20f1b0df4fe241","Close preview") ?? "Close preview")}"><i class="fas fa-xmark" aria-hidden="true"></i></button><div class="cmap-preview-title">${escapeHtml(shown.title)}</div>${shown.lines.length ? `<div class="cmap-preview-addr">${shown.lines.length > 1 ? `${escapeHtml(shown.lines[0])}<span>${escapeHtml(shown.lines[1])}</span>` : `<span>${escapeHtml(shown.lines[0])}</span>`}</div>` : ''}<div class="cmap-preview-foot"><span class="cmap-stage-pill">${escapeHtml(item.groupTitle || '')}</span><span class="cmap-preview-actions">${camera}<button type="button" class="cmap-open" aria-label="${openLabel}"><span class="cmap-open-label">${openLabel}</span><i class="fas fa-arrow-right" aria-hidden="true"></i></button></span></div></div></div>`;
      el.querySelector('.cmap-preview-cover img')?.addEventListener('error', () => el.querySelector('.cmap-preview-cover')?.remove(), { once:true });
      el.querySelector('.cmap-preview-close').addEventListener('click', (event) => { event.stopPropagation(); select('', { pan:false }); });
      el.querySelector('.cmap-open').addEventListener('click', (event) => { event.stopPropagation(); openItem(item); });
      el.querySelector('.cmap-camera')?.addEventListener('click', (event) => {
        event.stopPropagation();
        try { state.model?.camera?.(item.project, item); } catch (error) { console.warn('The camera could not be opened from the map', error); }
      });
      el.addEventListener('click', (event) => event.stopPropagation());
      window.google.maps.OverlayView.preventMapHitsAndGesturesFrom?.(el);
      state.layer.div.appendChild(el);
      state.previewEl = el;
    }
    function positionPreview(positions){
      if (!state.previewEl) return;
      const px = positions.get(state.selectedId);
      if (!px || clusterContaining(state.selectedId)) { state.previewEl.style.visibility = 'hidden'; return; }
      state.previewEl.style.visibility = '';
      state.previewEl.style.transform = `translate(${px.x}px, ${px.y}px)`;
      // On a phone the wide preview slides sideways to stay on screen; its arrow keeps pointing at the pin.
      const card = state.previewEl.firstElementChild;
      if (!card || !isSheet()) { card?.style.removeProperty('--cmap-shift'); return; }
      const root = state.root.getBoundingClientRect();
      const pinX = state.previewEl.getBoundingClientRect().left - root.left;
      const half = card.offsetWidth / 2;
      const reach = Math.max(0, half - 22);
      const want = Math.min(Math.max(pinX, 10 + half), root.width - 10 - half) - pinX;
      const shift = Math.round(Math.max(-reach, Math.min(reach, want)));
      card.style.setProperty('--cmap-shift', `${shift}px`);
    }

    function openItem(item){
      try { state.model?.open?.(item.project, item); } catch (error) { console.warn('Project could not be opened from the map', error); }
    }

    /* ---------- Camera ---------- */
    // How much of the map's top the viewer's floating header covers.
    function headerInset(){
      if (!state.root) return 0;
      const value = parseFloat(getComputedStyle(state.root).getPropertyValue('--cmap-top'));
      return Number.isFinite(value) && value > 0 ? value : 0;
    }
    function trayInsets(){
      // The docked assistant floating over the map (GP-348) covers a side too.
      const dock = (side) => (state.root && parseFloat(getComputedStyle(state.root).getPropertyValue(`--fma-dock-inset-${side}`))) || 0;
      const insets = { top:56 + headerInset(), right:64 + dock('right'), bottom:56, left:56 + dock('left') };
      if (!state.trayOpen || !state.root) return insets;
      const tray = state.root.querySelector('.cmap-tray');
      const rootRect = state.root.getBoundingClientRect();
      const rect = tray?.getBoundingClientRect();
      if (!rect || !rect.width) return insets;
      if (isSheet()) insets.bottom = Math.min(rootRect.height * 0.6, rect.height + 24);
      else insets.left = Math.min(rootRect.width * 0.7, rect.right - rootRect.left + 24);
      return insets;
    }

    function withProgrammaticMove(fn){
      state.programmaticMove += 1;
      try { fn(); } finally { setTimeout(() => { state.programmaticMove = Math.max(0, state.programmaticMove - 1); }, 700); }
    }

    function fitAll(options = {}){
      if (!state.map) return;
      const located = locatedItems();
      state.userMovedSinceFit = false;
      if (!located.length) return;
      if (located.length === 1) { flyTo(located[0].point, 15, { instant: !options.animate }); return; }
      fitPoints(located.map((item) => item.point), { instant: !options.animate });
    }

    function zoomToIds(ids){
      const points = ids.map((id) => state.items.get(id)?.point).filter(Boolean);
      if (!points.length || !state.map) return;
      state.userMovedSinceFit = true;
      fitPoints(points, { maxZoom: 18 });
    }

    // Frames the points in the area the tray leaves visible, with the same camera tween.
    function fitPoints(points, options = {}){
      const map = state.map;
      const projection = map?.getProjection?.();
      const canvas = state.root?.querySelector('.cmap-canvas');
      if (!projection || !canvas?.clientWidth) {
        const bounds = new window.google.maps.LatLngBounds();
        points.forEach((point) => bounds.extend(point));
        withProgrammaticMove(() => map?.fitBounds(bounds, trayInsets()));
        return;
      }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const point of points) {
        const world = projection.fromLatLngToPoint(new window.google.maps.LatLng(point.lat, point.lng));
        minX = Math.min(minX, world.x); maxX = Math.max(maxX, world.x);
        minY = Math.min(minY, world.y); maxY = Math.max(maxY, world.y);
      }
      const insets = trayInsets();
      const visibleW = Math.max(80, canvas.clientWidth - insets.left - insets.right);
      const visibleH = Math.max(80, canvas.clientHeight - insets.top - insets.bottom);
      const spanZoom = Math.log2(Math.min(visibleW / Math.max(maxX - minX, 1e-9), visibleH / Math.max(maxY - minY, 1e-9)));
      const zoom = Math.max(3, Math.min(options.maxZoom || 17, spanZoom));
      const middle = projection.fromPointToLatLng(new window.google.maps.Point((minX + maxX) / 2, (minY + maxY) / 2));
      flyTo({ lat: middle.lat(), lng: middle.lng() }, zoom, options);
    }

    // The map centre that puts a point in the middle of the area the tray leaves
    // visible at the given zoom, so the tray offset is part of the one move.
    function cameraCenter(point, zoom){
      const projection = state.map.getProjection();
      const latLng = new window.google.maps.LatLng(point.lat, point.lng);
      if (!projection) return latLng;
      const insets = trayInsets();
      const scale = Math.pow(2, zoom);
      const world = projection.fromLatLngToPoint(latLng);
      return projection.fromPointToLatLng(new window.google.maps.Point(
        world.x - (insets.left - insets.right) / 2 / scale,
        world.y + (insets.bottom - insets.top) / 2 / scale
      ));
    }

    function flyTo(point, zoom, options = {}){
      if (!state.map || !point) return;
      if (!state.map.getProjection()) {
        // The map is still starting: aim once it can place points.
        const token = ++state.flightToken;
        window.google.maps.event.addListenerOnce(state.map, 'projection_changed', () => { if (token === state.flightToken) flyTo(point, zoom, options); });
        return;
      }
      animateCamera(cameraCenter(point, zoom), zoom, options);
    }

    function cancelCamera(){
      state.flightToken += 1;
      state.cameraAnimating = false;
    }

    // Van Wijk and Nuij's smooth zoom-and-pan path (as in d3.interpolateZoom) over
    // world coordinates: centre and view width move together, and the view widens
    // part of the way only when the target is far from what is on screen.
    const RHO = Math.SQRT2;
    function zoomPath(from, to){
      const [ux0, uy0, w0] = from, [ux1, uy1, w1] = to;
      const dx = ux1 - ux0, dy = uy1 - uy0, d2 = dx * dx + dy * dy;
      // A target already on screen needs no widening: move straight there and
      // change zoom evenly (in log scale), so neither ever turns back.
      if (Math.sqrt(d2) < Math.min(w0, w1) * 0.75) {
        const S = Math.max(Math.sqrt(d2) / Math.min(w0, w1), Math.abs(Math.log(w1 / w0)) / RHO);
        return { S, at: (t) => [ux0 + t * dx, uy0 + t * dy, w0 * Math.pow(w1 / w0, t)] };
      }
      const d1 = Math.sqrt(d2), rho2 = RHO * RHO, rho4 = rho2 * rho2;
      const b0 = (w1 * w1 - w0 * w0 + rho4 * d2) / (2 * w0 * rho2 * d1);
      const b1 = (w1 * w1 - w0 * w0 - rho4 * d2) / (2 * w1 * rho2 * d1);
      const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0);
      const r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
      const S = (r1 - r0) / RHO;
      const coshr0 = Math.cosh(r0), sinhr0 = Math.sinh(r0);
      return {
        S,
        at: (t) => {
          const s = t * S;
          const u = w0 / (rho2 * d1) * (coshr0 * Math.tanh(RHO * s + r0) - sinhr0);
          return [ux0 + u * dx, uy0 + u * dy, w0 * coshr0 / Math.cosh(RHO * s + r0)];
        }
      };
    }
    const easeInOut = (t) => (1 - Math.cos(Math.PI * t)) / 2;

    // One requestAnimationFrame tween of centre and zoom together, starting on the
    // next frame. A new move starts from wherever the camera is at that moment.
    function animateCamera(center, zoom, options = {}){
      const map = state.map;
      const token = ++state.flightToken;
      const projection = map.getProjection?.();
      const startCenter = map.getCenter?.();
      const startZoom = map.getZoom?.();
      const width = Math.max(256, state.root?.querySelector('.cmap-canvas')?.clientWidth || 0);
      if (options.instant || reducedMotion() || !projection || !startCenter || startZoom == null) {
        state.cameraAnimating = false;
        state.programmaticMove += 1;
        try { map.moveCamera({ center, zoom }); } finally { state.programmaticMove -= 1; }
        return;
      }
      const p0 = projection.fromLatLngToPoint(startCenter);
      const p1 = projection.fromLatLngToPoint(center);
      let x1 = p1.x;
      if (x1 - p0.x > 128) x1 -= 256; else if (p0.x - x1 > 128) x1 += 256;
      const path = zoomPath([p0.x, p0.y, width / Math.pow(2, startZoom)], [x1, p1.y, width / Math.pow(2, zoom)]);
      if (!(path.S > 1e-4)) {
        state.cameraAnimating = false;
        return;
      }
      const duration = Math.min(700, Math.max(450, 430 + path.S * 45));
      state.cameraAnimating = true;
      let started = 0;
      const frame = (now) => {
        if (token !== state.flightToken) return;
        if (!started) started = now;
        const t = Math.min(1, (now - started) / duration);
        if (t >= 1) {
          map.moveCamera({ center, zoom });
          state.cameraAnimating = false;
          return;
        }
        const [x, y, w] = path.at(easeInOut(t));
        const wrapped = ((x % 256) + 256) % 256;
        map.moveCamera({ center: projection.fromPointToLatLng(new window.google.maps.Point(wrapped, y)), zoom: Math.log2(width / w) });
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }

    return {
      update(model){ update(container, model); },
      /** The host changed size (a tile resized, the header grew): measure again and redraw the pins. */
      resize(){
        syncSheet();
        if (state.map) { window.google?.maps?.event?.trigger?.(state.map, 'resize'); state.layer?.draw?.(); }
      },
      destroy(){
        cancelCamera();
        clearTimeout(state.refreshTimer); state.refreshTimer = 0;
        state.resize?.disconnect();
        if (state.onPointerUp) window.removeEventListener('pointerup', state.onPointerUp);
        state.geocodeQueue = [];
        try { state.layer?.setMap?.(null); } catch (_) { /* the map is going anyway */ }
        state.root?.remove();
        state.root = null; state.map = null; state.layer = null; state.markers.clear(); state.clusters.clear();
      }
    };
  }

  window.FirstMateCrmMap = { create };
})();

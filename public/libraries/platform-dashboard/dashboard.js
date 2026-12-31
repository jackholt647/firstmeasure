/* public/libraries/platform-dashboard/dashboard.js
 * The one dashboard renderer (docs/architecture/dashboards.md): a definition's widgets drawn on a 12-column grid, rows
 * sharing the available height, minimize, a ⋯ menu per widget (style, size, minimize, settings, move, remove), edit
 * mode (move by drag, insert at gaps, resize the width with the row's neighbours, remove, Done) and the widget library.
 * Hosts (the CRM overview, Stats) supply the kinds and own the data and the saving: every change goes to
 * `onChange(nextWidgets)`. Nothing here reads or writes the server.
 *
 *   const kinds = FirstMateDashboard.registry();
 *   kinds.register('summary', { title, icon, description, thumbnail, styles, defaultStyle, span, minSpan, height,
 *                               key, settings, unbound, mount });
 *   const dash = FirstMateDashboard.mount(element, { kinds, widgets: () => list, onChange, context, frame, L });
 *   dash.update(); dash.edit(true); dash.openLibrary(); dash.destroy();
 */
(function(){
  'use strict';
  if (window.FirstMateDashboard?.mount) return;

  const COLS = 12;
  const STOPS = [3, 4, 6, 8, 9, 12];
  const STACK_AT = 620, MID_AT = 900, GAP = 12;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const plainL = (key, fallback, vars) => String(fallback ?? key).replace(/\{(\w+)\}/g, (_, k) => vars?.[k] ?? '');

  /** A widget's width in columns: 1..12; "full" is 12 and "half" is 6 (views saved before columns). */
  function span(value){
    if (value === 'full') return COLS;
    if (value === 'half') return 6;
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= 1 ? Math.min(COLS, n) : COLS;
  }
  const bandOf = (width) => width <= STACK_AT ? 'stack' : width <= MID_AT ? 'mid' : 'wide';
  /** The width a widget is drawn at in a band: everything full width when stacked; nothing under half when mid. */
  const effective = (s, band) => band === 'stack' ? COLS : band === 'mid' && s < 6 ? 6 : s;

  /**
   * Rows from the order and the spans: widgets join a row while its spans fit in 12. Each row is drawn filling the
   * width (auto-fit): a row whose spans add up to less is stretched in proportion, so a removed or minimized
   * neighbour's room goes to the others. Returns [{ items: [{ widget, index, start, cols }] }].
   */
  function pack(list, band){
    const rows = [];
    let row = null, sum = 0;
    list.forEach((widget, index) => {
      const s = effective(span(widget.span), band);
      if (!row || sum + s > COLS) { row = { items: [] }; rows.push(row); sum = 0; }
      row.items.push({ widget, index, want: s }); sum += s;
    });
    for (const r of rows) {
      const total = r.items.reduce((n, it) => n + it.want, 0);
      const exact = r.items.map((it) => it.want * COLS / total);
      const cols = exact.map(Math.floor);
      let left = COLS - cols.reduce((n, c) => n + c, 0);
      exact.map((e, i) => [e - Math.floor(e), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { cols[i]++; left--; } });
      let start = 1;
      r.items.forEach((it, i) => { it.cols = cols[i]; it.start = start; start += cols[i]; });
    }
    return rows;
  }

  /** Set a widget's span; its right neighbour on the row (else its left one) gives or takes the difference. */
  function resizeIn(list, id, next, kinds){
    const out = list.map((w) => ({ ...w }));
    const at = out.findIndex((w) => w.id === id); if (at < 0) return out;
    const minOf = (w) => Math.max(1, Math.min(COLS, Number(kinds?.get?.(w.kind)?.minSpan) || 2));
    next = Math.max(minOf(out[at]), Math.min(COLS, Math.round(next)));
    const row = pack(out, 'wide').find((r) => r.items.some((it) => it.widget.id === id));
    const items = row ? row.items : [];
    const me = items.findIndex((it) => it.widget.id === id);
    const old = span(out[at].span);
    const neighbour = items[me + 1] || items[me - 1];
    if (neighbour && items.length > 1) {
      const n = out[neighbour.index], room = span(n.span) + old - next;
      const clamped = Math.max(minOf(n), Math.min(COLS, room));
      next = old + span(n.span) - clamped;
      next = Math.max(minOf(out[at]), Math.min(COLS, next));
      out[neighbour.index] = { ...n, span: clamped };
    }
    out[at] = { ...out[at], span: next };
    return out;
  }

  // ---- Styles ------------------------------------------------------------------------------------------------------
  const STYLES = `
.fmd,.fmd-pop,.fmd-lib{--fmd-accent:var(--primary-readable,var(--primary,#d93025))}
.fmd{container-type:inline-size;container-name:fmd;position:relative;padding:2px 2px 8px;min-height:100%;box-sizing:border-box}
.fmd *,.fmd *::before,.fmd *::after{box-sizing:border-box}
.fmd-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:${GAP}px;align-items:stretch}
.fmd.is-fill{display:flex;flex-direction:column;min-height:0}
.fmd.is-fill>.fmd-grid{flex:1 1 0;min-height:0;align-content:start}
.fmd-tile{position:relative;display:flex;flex-direction:column;min-width:0;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;box-shadow:var(--fm-shadow-sm,0 1px 2px rgba(16,24,40,.06))}
.fmd.is-fill .fmd-tile{min-height:0;overflow:hidden}
.fmd-head{display:flex;align-items:center;gap:8px;padding:8px 8px 4px 14px;min-width:0}
.fmd-head h3{flex:1;min-width:0;margin:0;font-size:13px;font-weight:800;color:var(--fm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmd-icon{width:24px;height:24px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:7px;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-3,#667085);font-size:11px}
.fmd-tools{flex:none;display:flex;align-items:center;gap:6px;min-width:0}
.fmd-tools:empty{display:none}
.fmd-ib{flex:none;width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:8px;background:none;color:var(--fm-text-3,#667085);cursor:pointer;font:inherit;font-size:13px;transition:background-color .14s ease-out,color .14s ease-out}
.fmd-ib:hover,.fmd-ib:focus-visible,.fmd-ib[aria-expanded="true"]{background:var(--fm-hover,rgba(16,24,40,.05));color:var(--fm-text,#101828);outline:none}
.fmd-body{position:relative;flex:1 1 auto;min-height:0;padding:4px 14px 12px}
.fmd.is-fill .fmd-tile.is-grow>.fmd-body{flex:1 1 0;height:auto;min-height:0;overflow:auto;overscroll-behavior:contain}
/* Not filling: a widget that shares its row keeps a height of its own and scrolls inside, so a neighbour never
   stretches it; stacked, a part-width widget is capped. */
.fmd:not(.is-fill) .fmd-tile.is-shared.is-grow>.fmd-body{flex:0 0 auto;height:var(--fmd-h,176px);overflow:auto;overscroll-behavior:contain}
.fmd.is-stack:not(.is-fill) .fmd-tile.is-part.is-grow>.fmd-body{height:auto;max-height:260px;overflow:auto}
/* Minimized: the header bar only, with the widget's key number and a restore chevron. */
.fmd-tile.is-min{align-self:start}
.fmd-tile.is-min>.fmd-body,.fmd-tile.is-min .fmd-tools{display:none}
.fmd-tile.is-min .fmd-head{padding-bottom:8px}
/* One widget as the whole page (options.single, GP-717: the CRM's full-screen pipeline): no card around it, no title
   (the page has one), only its tools and its menu at the right. */
.fmd.is-single{padding:0}
.fmd.is-single .fmd-tile{background:none;border:0;border-radius:0;box-shadow:none}
.fmd.is-single .fmd-head{justify-content:flex-end;padding:0 0 6px}
.fmd.is-single .fmd-head>.fmd-icon,.fmd.is-single .fmd-head>h3{display:none}
.fmd.is-single .fmd-body{padding:0}
.fmd-key{display:none;flex:none;font-size:12px;font-weight:700;color:var(--fm-text-3,#667085);font-variant-numeric:tabular-nums;white-space:nowrap}
.fmd-tile.is-min .fmd-key{display:inline;margin-right:auto}
.fmd-tile.is-min h3{flex:0 1 auto}
.fmd-restore,.fmd-grip,.fmd-x{display:none}
.fmd-tile.is-min .fmd-restore{display:inline-flex}
.fmd-tile.is-collapsing>.fmd-body{opacity:0;transform:translateY(-4px);transition:opacity .14s ease-out,transform .14s ease-out}
.fmd-tile.is-expanding>.fmd-body{animation:fmd-in .2s ease-out both}
@keyframes fmd-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
/* The standard empty / not set up state. */
.fmd-placeholder{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:110px;height:100%;padding:10px;text-align:center;color:var(--fm-text-3,#667085);font-size:13px}
.fmd-placeholder>i{font-size:20px;color:var(--fm-text-4,#98a2b3)}
.fmd-placeholder b{color:var(--fm-text-2,#344054);font-size:13px}
.fmd-placeholder p{margin:0;max-width:340px}
.fmd-btn{height:32px;display:inline-flex;align-items:center;justify-content:center;gap:7px;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:13px;font-weight:700;cursor:pointer;white-space:nowrap;transition:background-color .14s ease-out,transform .14s ease-out}
.fmd-btn:hover{background:var(--fm-surface-2,#f8fafc)}
.fmd-btn.is-primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmd-btn.is-primary:hover{filter:brightness(.95)}
.fmd-btn.is-primary:disabled{opacity:.5;cursor:default;filter:none}
.fmd-btn.is-ghost{border-color:transparent;background:none}
.fmd-btn.is-ghost:hover{background:var(--fm-hover,rgba(16,24,40,.05))}
.fmd-btn.is-small{height:28px;padding:0 10px;font-size:12px}
/* Menus and the settings panel */
.fmd-pop{position:absolute;z-index:45;min-width:220px;max-width:min(360px,calc(100% - 16px));background:var(--fm-elevated,#fff);border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;box-shadow:var(--fm-shadow-lg,0 18px 50px rgba(16,24,40,.18));padding:6px;animation:fmd-pop .14s ease-out both}
/* The popover layer: every menu, drop-down and hover card a widget opens is drawn here, above every tile. */
.fmd-layer{position:fixed;top:0;left:0;width:0;height:0;z-index:2147482985;font-size:13px;line-height:1.45;color:var(--fm-text,#101828)}
.fmd-layer *,.fmd-layer *::before,.fmd-layer *::after{box-sizing:border-box}
.fmd-layer button{font:inherit;color:inherit}
@keyframes fmd-pop{from{opacity:0;transform:translateY(-4px) scale(.98)}to{opacity:1;transform:none}}
.fmd-pop h5{margin:6px 8px 2px;font-size:10.5px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--fm-text-4,#98a2b3)}
.fmd-item{display:flex;align-items:center;gap:10px;width:100%;min-height:32px;padding:5px 9px;border:0;border-radius:8px;background:none;color:var(--fm-text-2,#344054);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.fmd-item>i{width:14px;text-align:center;color:var(--fm-text-3,#667085)}
.fmd-item:hover,.fmd-item:focus-visible{background:var(--fm-hover,rgba(16,24,40,.05));outline:none}
.fmd-item.is-danger{color:var(--fm-danger,#b42318)}.fmd-item.is-danger>i{color:inherit}
.fmd-blank{visibility:hidden}
/* A popover as a bottom tray (narrow containers: phones). */
.fmd-tray{left:0!important;right:0!important;top:auto!important;bottom:0!important;width:auto!important;max-width:none!important;max-height:75vh!important;overflow:auto!important;border-radius:16px 16px 0 0!important;box-shadow:0 -12px 40px rgba(16,24,40,.22)!important;padding-bottom:calc(12px + env(safe-area-inset-bottom,0px))!important;animation:fmd-tray-in .2s cubic-bezier(.2,.8,.2,1) both}
@keyframes fmd-tray-in{from{transform:translateY(32px);opacity:0}}
.fmd-pop.is-leaving{animation:fmd-pop-out .14s ease-in both!important;pointer-events:none}
.fmd-tray.is-leaving{animation:fmd-tray-out .14s ease-in both!important}
@keyframes fmd-pop-out{to{opacity:0;transform:translateY(-4px) scale(.98)}}
@keyframes fmd-tray-out{to{opacity:0;transform:translateY(32px)}}
@media (prefers-reduced-motion:reduce){.fmd-tray{animation:none}}
.fmd-item>.fmd-hint{margin-left:auto;padding-left:8px;font-size:11.5px;color:var(--fm-text-4,#98a2b3);white-space:nowrap}
.fmd-settings{width:320px;padding:12px}
.fmd-settings>header{display:flex;align-items:center;gap:8px;margin:0 0 8px}
.fmd-settings>header b{flex:1;font-size:13px;color:var(--fm-text,#101828)}
.fmd-field{display:flex;flex-direction:column;gap:4px;margin:0 0 10px;font-size:12px;font-weight:700;color:var(--fm-text-2,#344054)}
.fmd-field input[type=text],.fmd-field input[type=number],.fmd-field select{height:32px;padding:0 9px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px;font-weight:500}
.fmd-field.is-toggle{flex-direction:row;align-items:center;gap:8px;font-weight:600}
.fmd-choices{display:flex;flex-direction:column;gap:2px;border:1px solid var(--fm-border,#e4e7ec);border-radius:9px;padding:4px}
.fmd-choice{display:flex;align-items:center;gap:8px;min-height:30px;padding:2px 4px 2px 8px;border-radius:7px;font-weight:600;transition:background-color .14s ease-out}
.fmd-choice:hover{background:var(--fm-surface-2,#f8fafc)}
.fmd-choice span{flex:1;min-width:0}
.fmd-choice.is-off span{color:var(--fm-text-4,#98a2b3)}
.fmd-choice .fmd-ib{width:24px;height:24px;font-size:11px}
/* Edit mode */
.fmd-editbar{display:none;align-items:center;gap:8px;margin:0 0 10px;padding:6px 8px 6px 14px;border:1px dashed color-mix(in srgb,var(--fmd-accent) 45%,transparent);border-radius:12px;background:color-mix(in srgb,var(--fmd-accent) 5%,var(--fm-surface,#fff));font-size:12.5px;color:var(--fm-text-2,#344054)}
.fmd-editbar b{flex:1;font-weight:700}
.fmd.is-editing>.fmd-editbar{display:flex}
.fmd.is-editing{padding:2px 14px 16px}
.fmd.is-editing .fmd-tile{outline:1.5px dashed color-mix(in srgb,var(--fmd-accent) 38%,transparent);outline-offset:3px}
.fmd.is-editing .fmd-grip,.fmd.is-editing .fmd-x{display:inline-flex}
.fmd-grip{cursor:grab;touch-action:none;margin-left:-8px}
.fmd-grip:active{cursor:grabbing}
.fmd-x:hover{color:var(--fm-danger,#b42318);background:var(--fm-danger-soft,#fef3f2)}
.fmd-size{display:none;position:absolute;right:8px;bottom:8px;z-index:3;padding:2px 8px;border-radius:99px;background:var(--fm-text,#101828);color:var(--fm-surface,#fff);font-size:11px;font-weight:800;font-variant-numeric:tabular-nums}
.fmd-tile.is-resizing .fmd-size{display:block}
.fmd-resize{display:none;position:absolute;top:10px;bottom:10px;right:-4px;width:9px;z-index:4;cursor:ew-resize;touch-action:none;border:0;padding:0;background:none}
.fmd-resize::after{content:"";position:absolute;left:3px;top:50%;width:3px;height:34px;transform:translateY(-50%);border-radius:3px;background:var(--fm-border-strong,#d0d5dd);transition:background-color .14s ease-out,height .14s ease-out}
.fmd-resize:hover::after,.fmd-resize:focus-visible::after,.fmd-tile.is-resizing .fmd-resize::after{background:var(--fmd-accent);height:56px}
.fmd-resize:focus-visible{outline:none}
.fmd.is-editing:not(.is-stack) .fmd-resize{display:block}
.fmd-tile.is-dragging{z-index:20;box-shadow:var(--fm-shadow-lg,0 18px 50px rgba(16,24,40,.18));cursor:grabbing;transition:box-shadow .14s ease-out}
.fmd-tile.is-settling{transition:transform .2s cubic-bezier(.2,.8,.2,1)}
.fmd-tile.is-flip{transition:transform .2s cubic-bezier(.2,.8,.2,1)}
.fmd-tile.is-morph{transform-origin:0 0;overflow:hidden;z-index:2}
.fmd-tile.is-morph>*{transform-origin:0 0}
.fmd-drop{position:absolute;z-index:1;border:2px dashed color-mix(in srgb,var(--fmd-accent) 55%,transparent);border-radius:14px;background:color-mix(in srgb,var(--fmd-accent) 5%,transparent);pointer-events:none;transition:left .16s ease-out,top .16s ease-out,width .16s ease-out,height .16s ease-out}
.fmd-tile.is-entering{animation:fmd-enter .26s cubic-bezier(.2,.8,.2,1) both}
@keyframes fmd-enter{from{opacity:0;transform:scale(.94)}to{opacity:1;transform:none}}
.fmd-tile.is-leaving{opacity:0;transform:scale(.95);transition:opacity .16s ease-out,transform .16s ease-out}
/* Insertion points between and beside widgets */
.fmd-gaps{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:6}
.fmd-gap{position:absolute;pointer-events:auto;display:flex;align-items:center;justify-content:center;border:0;padding:0;background:none;cursor:copy}
.fmd-gap::before{content:"";position:absolute;z-index:0;pointer-events:none;translate:var(--fmd-dx,0px) var(--fmd-dy,0px);border-radius:3px;background:var(--fmd-accent);opacity:0;transition:opacity .14s ease-out,transform .18s cubic-bezier(.2,.8,.2,1)}
.fmd-gap.is-v::before{width:3px;top:6px;bottom:6px;left:calc(50% - 1.5px);transform:scaleY(.2)}
.fmd-gap.is-h::before{height:3px;left:6px;right:6px;top:calc(50% - 1.5px);transform:scaleX(.2)}
/* The + sits on its line, centred and drawn above it (a ring parts the two); at an outer edge both move inward together. */
.fmd-gap>span{position:relative;z-index:1;pointer-events:none;translate:var(--fmd-dx,0px) var(--fmd-dy,0px);width:24px;height:24px;display:inline-flex;align-items:center;justify-content:center;border-radius:99px;background:var(--fmd-accent);color:var(--on-primary,#fff);font-size:11px;box-shadow:0 0 0 2px var(--fm-surface,#fff),0 0 0 3px rgba(16,24,40,.1);opacity:0;transform:scale(.6);transition:opacity .14s ease-out,transform .18s cubic-bezier(.2,.8,.2,1)}
.fmd-gap:hover::before,.fmd-gap:focus-visible::before,.fmd-gap.is-on::before{opacity:1;transform:none}
.fmd-gap:hover>span,.fmd-gap:focus-visible>span,.fmd-gap.is-on>span{opacity:1;transform:none;pointer-events:auto}
/* Hidden, a + moved in from an edge lies over the widget (its resize edge): it takes the pointer only while shown. */
.fmd-gap:focus-visible{outline:none}
.fmd.is-busy .fmd-gaps{display:none}
/* The widget library */
.fmd-scrim{position:fixed;inset:0;z-index:2147482990;background:transparent}
.fmd-lib{position:fixed;z-index:2147482991;display:flex;flex-direction:column;max-height:calc(100vh - 32px);background:var(--fm-elevated,#fff);border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:16px;box-shadow:var(--fm-shadow-lg,0 18px 50px rgba(16,24,40,.18));animation:fmd-lib .2s cubic-bezier(.2,.8,.2,1) both;font-size:13px;color:var(--fm-text,#101828)}
@keyframes fmd-lib{from{opacity:0;transform:translateY(10px) scale(.98)}to{opacity:1;transform:none}}
.fmd-lib.is-closing{animation:fmd-lib-out .14s ease-in both}
@keyframes fmd-lib-out{to{opacity:0;transform:translateY(6px) scale(.98)}}
.fmd-lib>header{display:flex;align-items:center;gap:8px;padding:12px 12px 8px 16px}
.fmd-lib>header b{flex:1;font-size:14px}
.fmd-lib-body{flex:1 1 auto;min-height:0;overflow:auto}
.fmd-lib-body>.fmd-cards{overflow:visible;padding-bottom:6px}
.fmd-group{margin:0;padding:8px 16px 4px;font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--fm-text-3,#667085)}
.fmd-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px;padding:4px 16px 12px;overflow:auto}
.fmd-card{position:relative;display:flex;flex-direction:column;gap:6px;padding:8px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);text-align:left;font:inherit;color:inherit;cursor:pointer;transition:border-color .14s ease-out,transform .14s ease-out,box-shadow .14s ease-out}
.fmd-card:hover,.fmd-card:focus-visible{border-color:var(--fm-border-strong,#d0d5dd);transform:translateY(-1px);box-shadow:var(--fm-shadow-sm,0 1px 2px rgba(16,24,40,.06));outline:none}
.fmd-card.is-picked{border-color:var(--fmd-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--fmd-accent) 14%,transparent)}
.fmd-thumb{height:84px;display:flex;align-items:center;justify-content:center;border-radius:8px;background:var(--fm-surface-2,#f8fafc);overflow:hidden;color:var(--fmd-accent)}
.fmd-thumb svg{width:100%;height:100%}
.fmd-card b{font-size:13px}
.fmd-card small{color:var(--fm-text-3,#667085);font-size:11.5px;line-height:1.35}
.fmd-check{position:absolute;top:8px;right:8px;width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;border-radius:99px;background:var(--fmd-accent);color:var(--on-primary,#fff);font-size:10px;opacity:0;transform:scale(.6);transition:opacity .14s ease-out,transform .16s cubic-bezier(.2,.8,.2,1)}
.fmd-card.is-picked .fmd-check{opacity:1;transform:none}
.fmd-styles{display:flex;gap:4px;flex-wrap:wrap}
.fmd-style{height:22px;padding:0 8px;border:1px solid var(--fm-border,#e4e7ec);border-radius:99px;background:none;font:inherit;font-size:11px;font-weight:700;color:var(--fm-text-3,#667085);cursor:pointer}
.fmd-style[aria-pressed="true"]{border-color:var(--fmd-accent);color:var(--fmd-accent);background:color-mix(in srgb,var(--fmd-accent) 7%,transparent)}
.fmd-lib>footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:10px 16px 14px;border-top:1px solid var(--fm-border,#e4e7ec)}
.fmd-lib>footer span{flex:1;color:var(--fm-text-3,#667085);font-size:12px}
@media (prefers-reduced-motion:reduce){.fmd *,.fmd-lib,.fmd-pop{animation:none!important;transition:none!important}}
`;
  function ensureStyles(){
    if (document.getElementById('fmd-styles')) return;
    const style = document.createElement('style');
    style.id = 'fmd-styles'; style.textContent = STYLES;
    document.head.appendChild(style);
  }

  // ---- The kind registry ------------------------------------------------------------------------------------------
  /** A host's kinds. register(kind, def); get(kind); list(); onChange(fn) (a kind registered later, e.g. a lazy file). */
  function registry(){
    const kinds = new Map(), listeners = new Set();
    return {
      register(kind, def = {}){
        const id = text(kind); if (!id || typeof def.mount !== 'function') return;
        kinds.set(id, { styles: [], defaultStyle: '', icon: 'fa-square', ...def, kind: id });
        for (const fn of listeners) { try { fn(id); } catch (_) { /* one host failing never stops another */ } }
      },
      get: (kind) => kinds.get(text(kind)) || null,
      has: (kind) => kinds.has(text(kind)),
      list: () => [...kinds.values()],
      onChange(fn){ listeners.add(fn); return () => listeners.delete(fn); },
      _emit(id){ for (const fn of listeners) { try { fn(id); } catch (_) {} } }
    };
  }

  // ---- The shared pool and scope (docs/architecture/dashboards.md, "The pool and scope") ---------------------------
  // Every kind registers once, here, and is available to every dashboard. pool.json declares each kind's files (loaded
  // when a dashboard needs the kind), its picker group and its scope: what it takes from the dashboard (takes), what it
  // cannot draw without (needs) and where a widget carries its own value (own). A kind registered without a pool.json
  // entry may declare the same as `scope: { takes, needs, own }` and `group` on its definition.
  const SCRIPT_SRC = document.currentScript?.src || '';
  /** The scope vocabulary; extend it only by adding to it (pool.json "scopes" is the source). */
  const SCOPES = ['organization', 'branch', 'period', 'project', 'contact', 'assignee', 'crm_view'];
  const ALWAYS = 'organization';
  const present = (v) => v !== undefined && v !== null && !(typeof v === 'string' && !v.trim()) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);
  /** A kind's scope declaration from pool.json, else its own definition's `scope`. */
  function declOf(kind, def, manifest){
    const entry = obj(obj(manifest?.kinds)[text(kind)]), own = obj(def?.scope);
    const src = Object.keys(entry).length ? entry : own;
    return { takes: arr(src.takes).map(text).filter(Boolean), needs: arr(src.needs).map(text).filter(Boolean), own: obj(src.own), group: text(entry.group || def?.group), hosts: arr(src.hosts).map(text).filter(Boolean) };
  }
  /**
   * The scope a widget draws with: the host's values for what the kind takes (organization always), then the widget's
   * own values (its options win). → { scope, from: { <scope>: 'host' | 'own' }, missing: [needed scopes with no value] }
   */
  function resolveScope(decl, widget, host){
    const h = obj(host), d = obj(decl), scope = {}, from = {};
    if (present(h[ALWAYS])) { scope[ALWAYS] = h[ALWAYS]; from[ALWAYS] = 'host'; }
    for (const s of arr(d.takes)) if (present(h[s])) { scope[s] = h[s]; from[s] = 'host'; }
    for (const [s, path] of Object.entries(obj(d.own))) { const v = getPath(obj(widget), path); if (present(v)) { scope[s] = v; from[s] = 'own'; } }
    return { scope, from, missing: arr(d.needs).filter((s) => !present(scope[s])) };
  }
  /** The picker's rule: the kind takes at least one scope the host provides (organization does not count) and needs
   *  nothing the host lacks. Tags (groups) never decide it. */
  function offers(decl, provides, host){
    const p = new Set(arr(provides)), hosts = arr(decl?.hosts);
    // A kind that lists hosts draws only with what those hosts give it (beyond scope): only their pickers offer it.
    if (hosts.length && !hosts.includes(text(host))) return false;
    // Those offer it whether or not they give what it can take: what is about the whole company belongs there without.
    return (hosts.length > 0 || arr(decl?.takes).some((s) => s !== ALWAYS && p.has(s))) && arr(decl?.needs).every((s) => p.has(s));
  }

  const pool = (() => {
    const base = registry();
    let manifest = window.__FM_DASHBOARD_POOL && typeof window.__FM_DASHBOARD_POOL === 'object' ? window.__FM_DASHBOARD_POOL : null;
    const loads = new Map();
    const poolUrl = () => { try { return new URL('pool.json', SCRIPT_SRC || document.baseURI).href; } catch (_) { return 'pool.json'; } };
    const ready = manifest ? Promise.resolve(manifest) : (typeof fetch === 'function'
      ? fetch(poolUrl(), { cache: 'no-cache', credentials: 'same-origin' }).then((r) => r.ok ? r.json() : null).catch(() => null)
      : Promise.resolve(null)).then((m) => { if (m && !manifest) { manifest = m; base._emit('*'); } return manifest; });
    /** The address of a public file (libraries/...): through the apps runtime on the portal (its content version, its
     *  language namespace), else beside this file. */
    const fileUrl = (path) => { try { return new URL(`../../${path}`, SCRIPT_SRC || document.baseURI).href; } catch (_) { return path; } };
    function loadScript(path){
      const url = fileUrl(path), bare = url.split('?')[0];
      if ([...document.scripts].some((s) => s.src && s.src.split('?')[0] === bare)) return Promise.resolve();
      return new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = url; s.async = false; s.onload = () => resolve(); s.onerror = () => { s.remove(); reject(new Error(`Could not load ${path}`)); }; document.head.appendChild(s); });
    }
    async function loadFamily(name){
      const fam = obj(obj(manifest?.families)[name]);
      const files = arr(fam.files);
      if (!files.length) return;
      const runtime = window.FirstMateEmbeddableApps;
      if (typeof runtime?.ensureFiles === 'function') { await runtime.ensureFiles(files.map((f) => `/${f}`)); return; }
      for (const f of files) await loadScript(f);
    }
    return {
      ...base,
      register(kind, def = {}){ base.register(kind, def); },
      /** Every kind pool.json declares and every kind registered, loaded or not. */
      known: (kind) => base.has(kind) || !!obj(manifest?.kinds)[text(kind)],
      ids: () => [...new Set([...Object.keys(obj(manifest?.kinds)), ...base.list().map((d) => d.kind)])],
      /** A kind's scope declaration: { takes, needs, own, group }. */
      declaration: (kind) => declOf(kind, base.get(kind), manifest),
      manifest: () => manifest,
      ready,
      /** Loads the files of these kinds (once); resolves when they are registered or their files failed. */
      load(kinds){
        return ready.then(() => Promise.all([].concat(kinds).map(text).filter((k) => k && !base.has(k)).map((k) => {
          const fam = text(obj(obj(manifest?.kinds)[k]).family);
          if (!fam) return null;
          if (!loads.has(fam)) loads.set(fam, loadFamily(fam).catch((error) => { loads.delete(fam); console.warn('[dashboard] kind files', fam, error); }));
          return loads.get(fam);
        }))).then(() => undefined);
      },
      /** The kinds a host's picker offers for the scopes it provides (registered or declared). */
      offered: (provides, host) => [...new Set([...Object.keys(obj(manifest?.kinds)), ...base.list().map((d) => d.kind)])].filter((k) => offers(declOf(k, base.get(k), manifest), provides, host)),
      groupLabel: (id, L) => (L || plainL)(`dash_group_${id}`, text(obj(obj(manifest?.groups)[id]).label) || id),
      scopeLabel: (id, L) => (L || plainL)(`dash_scope_${id}`, text(obj(obj(manifest?.scopes)[id]).label) || id)
    };
  })();

  /** A kind's title may be a function of the language and the widget (a platform_widget is titled by its entry). */
  const labelText = (value, L, widget) => typeof value === 'function' ? text(value(L, widget)) : text(value);
  /** A kind's icon for one widget: its iconFor(widget), else its icon. */
  const iconOf = (def, widget) => text(widget && typeof def?.iconFor === 'function' ? def.iconFor(widget) : '') || def?.icon || 'fa-square';
  /** A kind's own labels go through its L (its language namespace) when it has one; the library's own (dash_*) stay the host's. */
  const kindL = (def, L) => typeof def?.L === 'function' ? (key, fallback, vars) => (/^dash_/.test(String(key)) ? L : def.L)(key, fallback, vars) : L;
  const styleIds = (def) => arr(def?.styles).map((s) => s.id);
  function styleOf(def, widget){
    if (!def) return text(widget.style);
    const ids = styleIds(def);
    return ids.includes(text(widget.style)) ? text(widget.style) : (def.defaultStyle || ids[0] || '');
  }
  const thumbnailOf = (def, style, L) => typeof def?.thumbnail === 'function' ? String(def.thumbnail(style, L) || '') : String(def?.thumbnail || '');
  /** Read and write a field path such as "title" or "options.stats" on a copy of a widget (unknown fields kept). */
  const getPath = (o, path) => text(path).split('.').reduce((v, k) => (v == null ? v : v[k]), o);
  function setPath(o, path, value){
    const keys = text(path).split('.'), out = { ...o };
    let at = out;
    keys.forEach((k, i) => {
      if (i === keys.length - 1) { if (value === undefined) delete at[k]; else at[k] = value; return; }
      at[k] = { ...obj(at[k]) }; at = at[k];
    });
    return out;
  }

  // ---- The standard empty / not-set-up state ------------------------------------------------------------------------
  /** placeholder(el, { icon, title, text, action: { label, icon, run } }): draws the shared empty state into el. */
  function placeholder(el, spec = {}){
    const action = spec.action && typeof spec.action.run === 'function' ? spec.action : null;
    el.innerHTML = `<div class="fmd-placeholder"><i class="fas ${esc(spec.icon || 'fa-wand-magic-sparkles')}" aria-hidden="true"></i>${spec.title ? `<b>${esc(spec.title)}</b>` : ''}${spec.text ? `<p>${esc(spec.text)}</p>` : ''}${action ? `<button type="button" class="fmd-btn is-small" data-fmd-placeholder-action>${action.icon ? `<i class="fas ${esc(action.icon)}" aria-hidden="true"></i>` : ''}${esc(action.label)}</button>` : ''}</div>`;
    if (action) el.querySelector('[data-fmd-placeholder-action]').addEventListener('click', () => action.run());
  }

  // ---- One tile's chrome -----------------------------------------------------------------------------------------
  function headHtml(def, widget, L, { menu = true, edit = true } = {}){
    const title = text(widget.title) || labelText(def?.title, L, widget) || widget.kind;
    return `<header class="fmd-head">${edit ? `<button type="button" class="fmd-ib fmd-grip" data-fmd-grip aria-label="${esc(L('dash_move_name', 'Move {name}', { name: title }))}" title="${esc(L('dash_drag_to_move', 'Drag to move'))}"><i class="fas fa-grip-vertical" aria-hidden="true"></i></button>` : ''}<span class="fmd-icon"><i class="fas ${esc(iconOf(def, widget))}" aria-hidden="true"></i></span><h3>${esc(title)}</h3><span class="fmd-key" data-fmd-key></span><div class="fmd-tools" data-fmd-head></div>${menu ? `<button type="button" class="fmd-ib fmd-restore" data-fmd-restore aria-label="${esc(L('dash_restore_name', 'Restore {name}', { name: title }))}" title="${esc(L('dash_restore', 'Restore'))}"><i class="fas fa-chevron-down" aria-hidden="true"></i></button><button type="button" class="fmd-ib fmd-dots" data-fmd-menu aria-haspopup="menu" aria-expanded="false" aria-label="${esc(L('dash_widget_menu', '{name} options', { name: title }))}" title="${esc(L('dash_widget_options', 'Widget options'))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>` : ''}${edit ? `<button type="button" class="fmd-ib fmd-x" data-fmd-remove aria-label="${esc(L('dash_remove_name', 'Remove {name}', { name: title }))}" title="${esc(L('dash_remove', 'Remove'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}</header><div class="fmd-body"></div>${edit ? `<button type="button" class="fmd-resize" data-fmd-resize aria-label="${esc(L('dash_resize_name', 'Width of {name}', { name: title }))}" title="${esc(L('dash_drag_to_resize', 'Drag to change the width'))}"></button><span class="fmd-size" aria-hidden="true"></span>` : ''}`;
  }

  /** Whether a widget has settings now: a kind's settings function may return none for a widget (an empty list). */
  function hasSettings(def, widget, ctx){
    const spec = def?.settings;
    if (!spec) return false;
    if (typeof spec === 'function') { try { return arr(spec(widget, ctx)).length > 0; } catch (_) { return false; } }
    if (typeof spec.fields === 'function') { try { return arr(spec.fields(widget, ctx)).length > 0; } catch (_) { return false; } }
    return true;
  }

  /** The standard state of a widget that needs a scope neither its dashboard nor its own options give: what it needs, and
   *  its settings (where it can carry its own) when it has any. */
  function missingScope(def, ctx){
    const missing = arr(ctx?.scopeMissing); if (!missing.length) return null;
    const L = ctx.L || plainL;
    const what = missing.map((s) => pool.scopeLabel(s, L).toLowerCase()).join(', ');
    const canSet = typeof ctx.openSettings === 'function' && hasSettings(def, ctx.widget, ctx);
    return { icon: 'fa-link-slash', title: L('dash_scope_missing_title', 'Not connected yet'), text: L('dash_scope_missing_text', 'This widget needs a {what}.', { what }),
      action: canSet ? { label: L('dash_scope_missing_action', 'Choose one'), icon: 'fa-sliders', run: () => ctx.openSettings() } : undefined };
  }

  /**
   * Draws a widget's body: the kind's mount, or its not-set-up state. Shared by the dashboard and a standalone tile.
   * Returns { sync(ctx) } which mounts, updates or swaps to the placeholder as the widget changes.
   */
  function bodyController(body, def){
    let handle = null, mode = '', style = null;
    return {
      get handle(){ return handle; },
      sync(ctx){
        const unbound = (typeof def?.unbound === 'function' ? def.unbound(ctx.widget, ctx) : null) || missingScope(def, ctx);
        if (unbound) {
          if (handle) { try { handle.destroy?.(); } catch (_) {} handle = null; }
          const key = JSON.stringify([unbound.icon, unbound.title, unbound.text, unbound.action?.label]);
          if (mode !== key) { mode = key; placeholder(body, unbound); }
          return;
        }
        if (mode && mode !== 'mounted') { body.innerHTML = ''; }
        if (handle && style !== ctx.style) { try { handle.destroy?.(); } catch (_) {} handle = null; body.innerHTML = ''; body.className = 'fmd-body'; }
        mode = 'mounted'; style = ctx.style;
        try {
          if (!handle) handle = def.mount(body, ctx) || {};
          else handle.update?.(ctx);
        } catch (error) {
          handle = null; mode = 'failed';
          placeholder(body, { icon: 'fa-triangle-exclamation', text: ctx.L('dash_widget_failed', 'This widget could not be shown.') });
          console.warn('[dashboard]', ctx.widget?.kind, error);
        }
      },
      resize(size){ try { handle?.resize?.(size); } catch (_) {} },
      destroy(){ try { handle?.destroy?.(); } catch (_) {} handle = null; }
    };
  }

  /**
   * tile(element, { kind, widget, context, L }): one widget with the dashboard's chrome, outside a dashboard (a chat
   * message), with no menu or edit controls. Returns { update(widget, context), destroy() }.
   */
  function tile(element, options = {}){
    ensureStyles();
    const L = options.L || plainL;
    let widget = { ...obj(options.widget) }, context = obj(options.context);
    const def = options.kind;
    const wrap = document.createElement('div');
    wrap.className = 'fmd fmd-standalone';
    const section = document.createElement('section');
    section.className = 'fmd-tile'; section.dataset.kind = widget.kind || '';
    section.innerHTML = headHtml(def, widget, kindL(def, L), { menu: false, edit: false });
    wrap.appendChild(section); element.replaceChildren(wrap);
    const body = section.querySelector('.fmd-body'), ctl = bodyController(body, def);
    const ctx = () => {
      const r = body.getBoundingClientRect(), host = obj(typeof options.scope === 'function' ? options.scope() : options.scope);
      const resolved = resolveScope(def?.kind && pool.get(def.kind) === def ? pool.declaration(def.kind) : declOf(widget.kind, def, pool.manifest()), widget, host);
      return { ...context, hostContext: context, hostId: text(options.host), widget, id: widget.id, kind: widget.kind, style: styleOf(def, widget), span: span(widget.span), options: obj(widget.options), size: { width: Math.round(r.width), height: Math.round(r.height) }, width: Math.round(r.width), scope: resolved.scope, scopeFrom: resolved.from, scopeMissing: resolved.missing, hostScope: host, head: section.querySelector('[data-fmd-head]'), L: kindL(def, L), esc, editing: false, relayout(){}, change(){}, placeholder: (spec) => placeholder(body, spec) };
    };
    ctl.sync(ctx());
    let lastWidth = 0;
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { const w = Math.round(body.clientWidth); if (w === lastWidth) return; lastWidth = w; ctl.resize({ width: w, height: Math.round(body.clientHeight) }); }) : null;
    ro?.observe(body);
    return {
      update(nextWidget, nextContext){ if (nextWidget) widget = { ...obj(nextWidget) }; if (nextContext) context = obj(nextContext); ctl.sync(ctx()); },
      destroy(){ ro?.disconnect(); ctl.destroy(); wrap.remove(); }
    };
  }

  // ---- The dashboard ---------------------------------------------------------------------------------------------
  /**
   * mount(element, options) → { update(), edit(on), editing(), openLibrary(at), relayout(), tile(id), destroy() }
   * options: kinds (a registry), widgets() (the current list), onChange(nextWidgets, { action }), context(widget)
   * (host fields merged into each widget's ctx), frame() (the scrolling area whose height the rows share; none: natural
   * heights), L(key, fallback, vars), readOnly, single (one widget as the whole page), max (widgets, default 24), newId(list), className, onEdit(on),
   * library (kind ids offered; default: the pool's kinds that fit), scope() (the scope values it provides), provides
   * (scope ids, default the keys of scope() with values), host (its id: kinds and catalog entries that list hosts are
   * offered only on those).
   */
  function mount(element, options = {}){
    ensureStyles();
    const kinds = options.kinds || pool;
    const hostL = typeof options.L === 'function' ? options.L : plainL, L = hostL;
    /** The scope this dashboard provides (values), and which scopes it provides (the picker's filter). */
    const hostScope = () => obj(typeof options.scope === 'function' ? options.scope() : options.scope);
    const provides = () => { const p = typeof options.provides === 'function' ? options.provides() : options.provides; return Array.isArray(p) ? p.map(text) : Object.keys(hostScope()).filter((k) => present(hostScope()[k])); };
    const declFor = (kind) => typeof kinds.declaration === 'function' ? kinds.declaration(kind) : declOf(kind, kinds.get(kind), pool.manifest());
    const asked = new Set();
    const max = Number(options.max) || 24;
    const readOnly = options.readOnly === true;
    // One widget that is the whole page (GP-717): no card, no size, minimize, move, remove or edit mode; its menu keeps
    // the style, the kind's own choices and items, and Settings.
    const single = options.single === true;
    const instances = new Map(); // id -> { kind, tile, body, ctl, titled }
    let editing = false, menu = null, preview = null, band = 'wide', lastRects = new Map();
    const root = document.createElement('div');
    root.className = `fmd${single ? ' is-single' : ''}${options.className ? ` ${options.className}` : ''}`;
    root.innerHTML = `<div class="fmd-editbar" role="toolbar" aria-label="${esc(L('dash_editing', 'Editing the layout'))}"><i class="fas fa-pen-ruler" aria-hidden="true"></i><b>${esc(L('dash_editing_hint', 'Drag to move, drag an edge to resize, or add widgets between them.'))}</b><button type="button" class="fmd-btn is-small" data-fmd-add><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('dash_add_widget', 'Add widget'))}</button><button type="button" class="fmd-btn is-small is-primary" data-fmd-done>${esc(L('dash_done', 'Done'))}</button></div><div class="fmd-grid"></div><div class="fmd-gaps"></div>`;
    element.replaceChildren(root);
    const grid = root.querySelector('.fmd-grid'), gapsLayer = root.querySelector('.fmd-gaps');
    const saved = () => arr(typeof options.widgets === 'function' ? options.widgets() : options.widgets).map((w) => ({ ...w }));
    // options.sharedLayout: one arrangement many people open. A kind with nothing for this person (`available()` is false:
    // money they may not see) draws no tile there. It stays in what is saved, in its place, so arranging the rest never
    // takes it from the others.
    const theirs = (w) => { const def = kinds.get(w.kind); return options.sharedLayout !== true || typeof def?.available !== 'function' || def.available() !== false; };
    const current = () => saved().filter(theirs);
    const withKept = (next) => {
      const list = [...next]; let before = '';
      for (const w of saved()) { if (!theirs(w)) list.splice(before ? list.findIndex((x) => x.id === before) + 1 : 0, 0, w); if (list.some((x) => x.id === w.id)) before = w.id; }
      return list;
    };
    const listNow = () => preview || current();
    const defOf = (kind) => kinds.get(kind);
    /** A widget's height spec: its kind's, with what its handle gives for this widget (handle.height() → { grow, min }). */
    const heightOf = (w) => { const own = instances.get(w.id)?.ctl?.handle?.height?.(); return own && typeof own === 'object' ? { ...obj(defOf(w.kind)?.height), ...own } : obj(defOf(w.kind)?.height); };
    const titleOf = (w) => text(w.title) || labelText(defOf(w.kind)?.title, kindL(defOf(w.kind), L), w) || w.kind;
    const change = (next, action) => { if (!menu?.settings) closeMenu(); if (/^(add|remove|minimize|restore)$/.test(action)) flipNext = true; options.onChange?.(withKept(next).map((w) => ({ ...w })), { action }); };
    const newId = (list) => {
      if (typeof options.newId === 'function') return options.newId(list);
      const ids = new Set([...saved(), ...list].map((w) => w.id)); let n = list.length + 1; while (ids.has(`w${n}`)) n++; return `w${n}`;
    };

    function ctxFor(w, inst){
      const r = inst.body.getBoundingClientRect();
      const def = defOf(w.kind);
      const host = hostScope(), resolved = resolveScope(declFor(w.kind), w, host);
      const hostContext = obj(typeof options.context === 'function' ? options.context(w) : options.context);
      return {
        ...hostContext,
        /** The host's own context as it gave it (kinds that pass it on, like platform_widget), and its id (options.host). */
        hostContext, hostId: text(options.host),
        widget: w, id: w.id, kind: w.kind, style: styleOf(def, w), span: span(w.span), options: obj(w.options),
        size: { width: Math.round(r.width), height: Math.round(r.height) }, width: Math.round(r.width),
        /** The widget's scope (host values for what the kind takes, its own options over them), where each came from,
         *  what it needs and has not got, and the host's whole scope. */
        scope: resolved.scope, scopeFrom: resolved.from, scopeMissing: resolved.missing, hostScope: host,
        openSettings: () => { if (readOnly) return; const t = inst.tile; openSettings(t.querySelector('[data-fmd-menu]') || t, w.id); },
        head: inst.tile.querySelector('[data-fmd-head]'), L: kindL(def, L), esc, editing,
        relayout: () => scheduleRows('widget'),
        /** A widget changes its own fields (merged; unknown fields kept). */
        change: (patch) => { const list = current(), at = list.findIndex((x) => x.id === w.id); if (at < 0) return; list[at] = { ...list[at], ...obj(patch) }; change(list, 'widget'); },
        placeholder: (spec) => placeholder(inst.body, spec)
      };
    }

    // ---- Drawing ----
    // A destroyed dashboard draws nothing again: a host's late answer (a fetch that lands after the person left) calling
    // update() would otherwise mount every widget once more into the removed grid, observers and listeners included,
    // and nothing would ever destroy them.
    let destroyed = false;
    function render(){
      if (destroyed) return;
      const list = listNow();
      const seen = new Set(), syncs = [];
      list.forEach((w, i) => {
        seen.add(w.id);
        let inst = instances.get(w.id);
        if (inst && inst.kind !== w.kind) { destroyInstance(w.id); inst = null; }
        const def = defOf(w.kind);
        if (!inst) {
          const tileEl = document.createElement('section');
          tileEl.className = 'fmd-tile'; tileEl.dataset.fmdWidget = w.id;
          tileEl.innerHTML = headHtml(def, w, kindL(def, L), { menu: !readOnly, edit: !readOnly && !single });
          inst = { kind: w.kind, tile: tileEl, body: tileEl.querySelector('.fmd-body'), ctl: null, titled: !!def, title: titleOf(w) };
          instances.set(w.id, inst);
          if (entering.delete(w.id) && !still()) { tileEl.classList.add('is-entering'); setTimeout(() => tileEl.classList.remove('is-entering'), 300); }
        }
        const t = inst.tile;
        if (t.dataset.kind !== w.kind) t.dataset.kind = w.kind;
        const style = styleOf(def, w);
        if (t.dataset.style !== style) t.dataset.style = style;
        const s = String(span(w.span)); if (t.dataset.span !== s) t.dataset.span = s;
        if (t.classList.contains('is-min') !== !!w.minimized) t.classList.toggle('is-min', !!w.minimized);
        if (expanding.delete(w.id)) { t.classList.add('is-expanding'); setTimeout(() => t.classList.remove('is-expanding'), 220); }
        if (grid.children[i] !== t) grid.insertBefore(t, grid.children[i] || null);
        // A tile drawn before its kind registered, or retitled, gets its chrome once (the body is kept).
        const title = titleOf(w);
        if ((def && !inst.titled) || inst.title !== title) {
          inst.titled = !!def; inst.title = title;
          const fresh = document.createElement('div'); fresh.innerHTML = headHtml(def, w, kindL(def, L), { menu: !readOnly, edit: !readOnly && !single });
          t.querySelector('.fmd-head').replaceWith(fresh.querySelector('.fmd-head'));
        }
        // A kind not registered yet loads its files (pool.json) once; its tile shows Loading… until it registers.
        if (!def && !asked.has(w.kind) && typeof kinds.load === 'function') { asked.add(w.kind); kinds.load(w.kind); }
        if (!def) { if (!inst.waiting) { placeholder(inst.body, { icon: 'fa-hourglass', text: L('dash_widget_loading', 'Loading…') }); inst.waiting = true; } return; }
        if (inst.waiting) { inst.waiting = false; inst.body.innerHTML = ''; }
        syncs.push(() => {
          if (!inst.ctl) inst.ctl = bodyController(inst.body, def);
          const ctx = ctxFor(w, inst);
          const keyEl = t.querySelector('[data-fmd-key]'), key = w.minimized && typeof def.key === 'function' ? text(def.key(ctx)) : '';
          if (keyEl && keyEl.textContent !== key) keyEl.textContent = key;
          inst.ctl.sync(ctx);
        });
      });
      for (const id of [...instances.keys()]) if (!seen.has(id)) destroyInstance(id);
      // Tiles are placed (grid column, band) before any widget draws, so a kind mounts at its tile's real width: drawn
      // in a one-column tile first, a wide widget took its phone layout for a frame or two (GP-723). Placed again after,
      // with the heights the widgets' handles now give.
      place(list);
      for (const sync of syncs) sync();
      place(list);
      scheduleRows('render');
    }
    function destroyInstance(id){ const inst = instances.get(id); if (!inst) return; inst.ctl?.destroy(); bodies.unobserve?.(inst.body); inst.tile.remove(); instances.delete(id); }

    /** Grid positions from the packing (written only when they change); bands from the dashboard's own width. */
    function place(list){
      const width = root.clientWidth || element.clientWidth || 0;
      const nextBand = width ? bandOf(width) : band;
      if (nextBand !== band || !root.classList.contains(`is-${band}`)) {
        root.classList.remove('is-stack', 'is-mid', 'is-wide'); band = nextBand; root.classList.add(`is-${band}`);
      }
      pack(list, band).forEach((row, r) => {
        for (const it of row.items) {
          const t = instances.get(it.widget.id)?.tile; if (!t) continue;
          const col = `${it.start} / span ${it.cols}`, rowPos = String(r + 1);
          if (t.style.gridColumn !== col) t.style.gridColumn = col;
          if (t.style.gridRow !== rowPos) t.style.gridRow = rowPos;
          const shared = row.items.length > 1, part = span(it.widget.span) < COLS;
          if (t.classList.contains('is-shared') !== shared) t.classList.toggle('is-shared', shared);
          if (t.classList.contains('is-part') !== part) t.classList.toggle('is-part', part);
          // Read here, after the widgets have drawn: a handle's own height() can say it takes none of the rest.
          const grows = Number(heightOf(it.widget).grow) > 0;
          if (t.classList.contains('is-grow') !== grows) t.classList.toggle('is-grow', grows);
          const h = `${Math.max(176, Number(heightOf(it.widget).min) || 0)}px`;
          if (t.style.getPropertyValue('--fmd-h') !== h) t.style.setProperty('--fmd-h', h);
        }
      });
    }

    // ---- FLIP: the others ease to their new places ----
    // Where tiles are drawn now (animations included) and where the layout puts them (offsets: no transforms).
    function rects(){ const out = new Map(); for (const [id, inst] of instances) out.set(id, inst.tile.getBoundingClientRect()); return out; }
    function slot(t){ const base = root.getBoundingClientRect(); const left = base.left + t.offsetLeft, top = base.top + t.offsetTop; return { left, top, right: left + t.offsetWidth, bottom: top + t.offsetHeight, width: t.offsetWidth, height: t.offsetHeight }; }
    function flip(before, skip){
      if (still()) return;
      for (const [id, inst] of instances) {
        if (id === skip) continue;
        const a = before.get(id); if (!a) continue;
        const b = slot(inst.tile);
        // Already easing to this very box (an update while it runs: the host's data arriving): let it finish.
        const to = inst.tile._morphTo;
        if (inst.tile._morph && to && Math.abs(to.left - b.left) < 1 && Math.abs(to.top - b.top) < 1 && Math.abs(to.width - b.width) < 1 && Math.abs(to.height - b.height) < 1) continue;
        const dx = a.left - b.left, dy = a.top - b.top;
        if (a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && (Math.abs(a.width - b.width) >= 1 || Math.abs(a.height - b.height) >= 1)) { inst.tile._morphTo = b; morph(inst.tile, dx, dy, a.width / b.width, a.height / b.height); continue; }
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        const t = inst.tile;
        t.classList.remove('is-flip');
        t.style.transform = `translate(${dx}px, ${dy}px)`;
        t.getBoundingClientRect();
        t.classList.add('is-flip'); t.style.transform = '';
        clearTimeout(t._flip); t._flip = setTimeout(() => t.classList.remove('is-flip'), 220);
      }
    }
    /**
     * A tile that changed size as well as place: drawn at once at its new size (its widget lays out once, for the size
     * it keeps), and eased there from the old box. The tile is scaled from its old box to its new one and its contents
     * scaled back by exactly the inverse each step, so text never stretches; 220 ms ease-out, then nothing is left
     * running (finite Web Animations, no fill).
     */
    function morph(t, dx, dy, sx, sy){
      t._morph?.forEach((x) => x.cancel());
      t.classList.remove('is-flip'); t.style.transform = '';
      const steps = 10, ease = (p) => 1 - Math.pow(1 - p, 3), box = [], back = [];
      for (let i = 0; i <= steps; i++) {
        const e = ease(i / steps), x = sx + (1 - sx) * e, y = sy + (1 - sy) * e;
        box.push({ transform: `translate(${dx * (1 - e)}px, ${dy * (1 - e)}px) scale(${x}, ${y})` });
        back.push({ transform: `scale(${1 / x}, ${1 / y})` });
      }
      const timing = { duration: 220, easing: 'linear' };
      t.classList.add('is-morph');
      const anims = [t.animate(box, timing), ...[...t.children].map((k) => k.animate(back, timing))];
      t._morph = anims;
      anims[0].finished.catch(() => {}).then(() => { if (t._morph === anims) { t._morph = null; t.classList.remove('is-morph'); } });
    }
    /** Draw a provisional order or set of widths (a drag in progress), easing the others into place. */
    function showPreview(next, skip){
      const before = rects();
      preview = next;
      render(); layoutRows(true);
      flip(before, skip);
    }

    // ---- Sharing the height (docs/architecture/dashboards.md, "Height") ----
    // Rows follow the packing. A growing row's widget gets at least its minimum (the kind's, or what its compact layout
    // needs: handle.minHeight()), at most what its content can use (handle.preferredHeight()) first, and the rest of
    // the height is shared by weight. Natural heights (the page scrolls) when the minimums do not fit or the panel is
    // stacked. What a widget reports must not depend on the height it was given or its own scrollbars, or the two would
    // chase each other; passes asked for by widgets alone that undo each other (A→B→A) are held (data-fmd-held).
    let rowsRaf = 0, rowsSig = '', recent = [], frozen = false, widgetsKey = '', onlyWidgets = true;
    const scheduleRows = (reason = 'render') => {
      if (destroyed) return;
      if (reason === 'frame') frozen = false;
      if (reason === 'render') { const key = JSON.stringify(listNow().map((w) => [w.id, w.kind, span(w.span), !!w.minimized])); if (key !== widgetsKey) { widgetsKey = key; frozen = false; } }
      if (reason === 'widget' && frozen) return;
      if (reason !== 'widget') onlyWidgets = false;
      if (!rowsRaf) rowsRaf = requestAnimationFrame(() => layoutRows());
    };
    const frame = () => typeof options.frame === 'function' ? options.frame() : null;
    /**
     * A widget's own height whatever its row gives it now (a tile is stretched to its row, or squeezed while the
     * rows are being shared): its chrome plus its body's content, read from where the content ends.
     */
    function naturalHeight(inst){
      if (!inst) return 0;
      const t = inst.tile, body = inst.body;
      if (t.classList.contains('is-min') || body.offsetParent === null) return t.offsetHeight;
      return Math.ceil(t.offsetHeight - body.offsetHeight + contentHeight(body));
    }
    /** Where an element's content ends (its in-flow children, its padding, its min-height); the shared placeholder fills
     *  whatever it is given, so its own content is read instead. */
    function contentHeight(el){
      const cs = getComputedStyle(el);
      let end = 0;
      for (const k of el.children) {
        const ks = getComputedStyle(k);
        if (ks.position === 'absolute' || ks.position === 'fixed' || ks.display === 'none') continue;
        const h = k.classList.contains('fmd-placeholder') ? contentHeight(k) : k.offsetHeight;
        end = Math.max(end, (k.offsetParent === el ? k.offsetTop : k.offsetTop - el.offsetTop) + h + (parseFloat(ks.marginBottom) || 0));
      }
      if (el.classList.contains('fmd-placeholder')) {
        // A flex column: its children's heights, the gaps and the padding.
        const kids = [...el.children].filter((k) => getComputedStyle(k).display !== 'none');
        end = kids.reduce((n, k) => n + k.offsetHeight, 0) + Math.max(0, kids.length - 1) * (parseFloat(cs.rowGap) || 0) + (parseFloat(cs.paddingTop) || 0);
      }
      return Math.max(end + (parseFloat(cs.paddingBottom) || 0), parseFloat(cs.minHeight) || 0);
    }
    function layoutRows(now){
      if (rowsRaf) { cancelAnimationFrame(rowsRaf); rowsRaf = 0; }
      // While a drag or resize is in progress the rows keep their heights, so what is under the pointer stays put;
      // they are shared again once it ends.
      if (drag || sizing) return;
      if (!onlyWidgets || now) recent = [];
      onlyWidgets = true;
      const list = listNow(), box = frame();
      const rows = pack(list, band);
      let fill = false, tracks = [];
      if (box && band !== 'stack') {
        const style = getComputedStyle(root), bar = root.querySelector('.fmd-editbar');
        const avail = box.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - (editing && bar ? bar.offsetHeight + 10 : 0);
        let fixed = (rows.length - 1) * GAP;
        const spec = rows.map((row) => {
          const live = row.items.map((it) => it.widget).filter((w) => !w.minimized && Number(heightOf(w).grow) > 0);
          if (!live.length) { const h = Math.max(0, ...row.items.map((it) => naturalHeight(instances.get(it.widget.id)))); fixed += h; return { natural: h }; }
          let min = 0, cap = 0, weight = 0;
          for (const w of live) {
            const h = heightOf(w), inst = instances.get(w.id), handle = inst?.ctl?.handle;
            const over = inst ? inst.tile.offsetHeight - inst.body.offsetHeight : 0;
            const wantMin = Number(handle?.minHeight?.()) || 0, wantMax = Number(handle?.preferredHeight?.()) || 0;
            min = Math.max(min, Number(h.min) || 120, wantMin ? Math.ceil(over + wantMin) : 0);
            cap = Math.max(cap, wantMax ? Math.ceil(over + wantMax) : Infinity);
            weight = Math.max(weight, Number(h.grow));
          }
          return { min, cap: Math.max(cap, min), weight, h: min };
        });
        const grows = spec.filter((s) => !s.natural), free = avail - fixed;
        fill = grows.length > 0 && free >= grows.reduce((n, s) => n + s.min, 0);
        if (fill) {
          // Every row starts at its minimum; a row that says what it can use gets that first, as far as the others'
          // minimums allow; the rest is shared by weight among the rows that can use any height.
          let left = free - grows.reduce((n, s) => n + s.min, 0);
          for (const s of grows) if (Number.isFinite(s.cap)) { const more = Math.max(0, Math.min(s.cap - s.min, left)); s.h = s.min + more; left -= more; }
          const open = grows.filter((s) => !Number.isFinite(s.cap)), share = open.length ? open : grows;
          const weights = share.reduce((n, s) => n + s.weight, 0);
          if (left > 1) for (const s of share) s.h += left * s.weight / weights;
          let used = 0; grows.forEach((s, i) => { s.h = i === grows.length - 1 ? Math.floor(free - used) : Math.floor(s.h); used += s.h; });
          tracks = spec.map((s) => `${s.natural ?? s.h}px`);
        }
        var height = box.clientHeight;
      }
      const next = fill ? JSON.stringify([tracks, height]) : '';
      if (next !== rowsSig) {
        const at = performance.now();
        recent = recent.filter((r) => at - r.at < 1500);
        if (recent.length >= 2 && recent[recent.length - 2].sig === next) { frozen = true; recent = []; root.dataset.fmdHeld = '1'; console.warn('[dashboard] layout held: two passes undid each other'); }
        recent.push({ sig: next, at });
        rowsSig = next;
        root.classList.toggle('is-fill', fill);
        root.style.height = fill ? `${height}px` : '';
        grid.style.gridTemplateRows = fill ? tracks.join(' ') : '';
      }
      if (editing) drawGaps();
    }

    // ---- Edit mode: insertion points ----
    function drawGaps(){
      if (!editing || readOnly || preview) { gapsLayer.replaceChildren(); return; }
      const base = root.getBoundingClientRect(), list = current();
      if (list.length >= max) { gapsLayer.replaceChildren(); return; }
      const rows = pack(list, band), out = [];
      const pad = 14;
      // Where the layout puts the tiles: their exact boxes, or while one eases to its place, its layout offsets (whole
      // pixels), never where the animation draws it this frame.
      const boxes = rows.map((row) => row.items.map((it) => { const t = instances.get(it.widget.id)?.tile; return { it, r: t && (t._morph ? slot(t) : t.getBoundingClientRect()) }; }).filter((x) => x.r));
      const gridBox = grid.getBoundingClientRect();
      boxes.forEach((row, ri) => {
        if (!row.length) return;
        const top = Math.min(...row.map((x) => x.r.top)), bottom = Math.max(...row.map((x) => x.r.bottom));
        // Above the row (a new row), across the whole width.
        const above = ri === 0 ? top - base.top - pad : (top - base.top) - GAP;
        out.push({ cls: 'is-h', left: gridBox.left - base.left, top: above, width: gridBox.width, height: ri === 0 ? pad : GAP, at: row[0].it.index, mode: 'row', label: L('dash_insert_row', 'Add a row here') });
        // Beside: before each widget and after the last (when the panel lets widgets sit side by side).
        if (band !== 'stack') {
          row.forEach((x, i) => {
            const left = i === 0 ? gridBox.left - base.left - pad : x.r.left - base.left - GAP;
            out.push({ cls: 'is-v', left, top: top - base.top, width: i === 0 ? pad : GAP, height: bottom - top, at: x.it.index, mode: 'beside', row: ri, label: L('dash_insert_beside', 'Add a widget here') });
          });
          const last = row[row.length - 1];
          out.push({ cls: 'is-v', left: last.r.right - base.left, top: top - base.top, width: pad, height: bottom - top, at: last.it.index + 1, mode: 'beside', row: ri, label: L('dash_insert_beside', 'Add a widget here') });
        }
        if (ri === boxes.length - 1) out.push({ cls: 'is-h', left: gridBox.left - base.left, top: bottom - base.top, width: gridBox.width, height: pad, at: list.length, mode: 'row', label: L('dash_insert_row', 'Add a row here') });
      });
      // The + is centred on its gap, moved in just enough that all of it is inside the dashboard: at an outer edge the
      // gap is narrower than the button, and the dashboard (and the scroller around it) would cut it off.
      const W = root.clientWidth, H = root.clientHeight, R = 15; // the circle, its ring and hairline
      const into = (c, size) => size > 2 * R ? Math.min(Math.max(c, R), size - R) - c : 0;
      for (const g of out) { g.dx = Math.round(into(g.left + g.width / 2, W)); g.dy = Math.round(into(g.top + g.height / 2, H)); }
      const html = out.map((g) => `<button type="button" class="fmd-gap ${g.cls}" style="left:${Math.round(g.left)}px;top:${Math.round(g.top)}px;width:${Math.round(g.width)}px;height:${Math.round(g.height)}px${g.dx ? `;--fmd-dx:${g.dx}px` : ''}${g.dy ? `;--fmd-dy:${g.dy}px` : ''}" data-fmd-gap="${g.at}" data-fmd-gap-mode="${g.mode}" data-fmd-gap-row="${g.row ?? ''}" aria-label="${esc(g.label)}" title="${esc(g.label)}"><span><i class="fas fa-plus" aria-hidden="true"></i></span></button>`).join('');
      if (gapsLayer.innerHTML !== html) gapsLayer.innerHTML = html;
    }

    /** Insert picked widgets at a place: a new row (each shares it), or beside widgets (the row's widths make room). */
    function insertAt(picked, at){
      const list = current();
      const room = Math.max(0, max - list.length);
      const adds = picked.slice(0, room).map((p) => {
        const def = defOf(p.kind);
        const w = { id: '', kind: p.kind, span: span(def?.span ?? COLS), ...(p.style ? { style: p.style } : {}), ...obj(typeof def?.create === 'function' ? def.create(p) : null), ...obj(p.made) };
        return w;
      });
      if (!adds.length) return;
      for (const w of adds) { w.id = newId([...list, ...adds.filter((x) => x.id)]); entering.add(w.id); }
      const index = Math.max(0, Math.min(list.length, Number(at?.index ?? list.length)));
      if (at?.mode === 'beside') {
        const rows = pack(list, 'wide');
        const row = rows[Number(at.row)] || rows.find((r) => r.items.some((it) => it.index === index || it.index === index - 1));
        const members = row ? row.items.map((it) => it.widget) : [];
        const total = members.length + adds.length;
        if (members.length && total <= 4) {
          // Everyone on the row shares its 12 columns: the new ones an equal share, the others in proportion.
          const each = Math.max(2, Math.round(COLS / total));
          const rest = COLS - each * adds.length;
          const sum = members.reduce((n, w) => n + span(w.span), 0) || 1;
          let given = 0;
          members.forEach((w, i) => {
            const s = i === members.length - 1 ? rest - given : Math.max(2, Math.round(span(w.span) * rest / sum));
            given += s;
            const at2 = list.findIndex((x) => x.id === w.id); list[at2] = { ...list[at2], span: Math.max(2, s) };
          });
          adds.forEach((w) => { w.span = each; });
        }
      } else if (adds.length > 1) {
        const each = Math.max(2, Math.floor(COLS / Math.min(adds.length, 4)));
        adds.forEach((w) => { w.span = each; });
      } else adds[0].span = COLS;
      list.splice(index, 0, ...adds);
      change(list, 'add');
    }

    // ---- Edit mode: drag to move ----
    let drag = null;
    function startDrag(event, id){
      const inst = instances.get(id); if (!inst || event.button > 0) return;
      event.preventDefault();
      closeMenu();
      const r = slot(inst.tile);
      drag = { id, x: event.clientX, y: event.clientY, slot: { left: r.left, top: r.top }, order: current(), moved: false, pointer: event.pointerId, el: event.currentTarget };
      try { drag.el.setPointerCapture(event.pointerId); } catch (_) {}
      inst.tile.classList.add('is-dragging'); root.classList.add('is-busy');
      gapsLayer.replaceChildren();
      drop = document.createElement('div'); drop.className = 'fmd-drop'; root.appendChild(drop);
      placeDrop();
    }
    let drop = null;
    function placeDrop(){
      if (!drag || !drop) return;
      const base = root.getBoundingClientRect(), r = slot(instances.get(drag.id).tile);
      Object.assign(drop.style, { left: `${r.left - base.left}px`, top: `${r.top - base.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      drag.slotNow = { left: r.left, top: r.top };
    }
    function moveDrag(event){
      if (!drag) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      // Where would it land: before or after the tile under the pointer (by x in a row, by y across rows).
      const list = preview || drag.order;
      let target = null;
      for (const [id, inst] of instances) {
        if (id === drag.id) continue;
        const r = slot(inst.tile);
        if (event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom) { target = { id, r }; break; }
      }
      if (target) {
        // Before or after the tile under the pointer: by x when it is on the dragged tile's row, else by y. The middle
        // half of a tile decides nothing, and a move that would undo the last one waits until the pointer has gone
        // 32 px further: a preview reflows the rows, so without these the order would flip back and forth.
        const sameRow = Math.abs(target.r.top - (drag.slotNow?.top ?? drag.slot.top)) < 4 && band !== 'stack';
        const f = sameRow ? (event.clientX - target.r.left) / target.r.width : (event.clientY - target.r.top) / target.r.height;
        if (f < 0.25 || f > 0.75) {
          const next = list.filter((w) => w.id !== drag.id), me = list.find((w) => w.id === drag.id);
          next.splice(next.findIndex((w) => w.id === target.id) + (f > 0.75 ? 1 : 0), 0, me);
          const key = next.map((w) => w.id).join(), now = list.map((w) => w.id).join();
          const undo = drag.prev === key && Math.hypot(event.clientX - drag.lastX, event.clientY - drag.lastY) < 32;
          if (key !== now && !undo) {
            drag.prev = now; drag.lastX = event.clientX; drag.lastY = event.clientY;
            showPreview(next, drag.id); placeDrop();
          }
        }
      }
      const t = instances.get(drag.id).tile, place0 = drag.slotNow || drag.slot;
      t.style.transform = `translate(${event.clientX - drag.x - (place0.left - drag.slot.left)}px, ${event.clientY - drag.y - (place0.top - drag.slot.top)}px)`;
    }
    function endDrag(cancel){
      if (!drag) return;
      const d = drag; drag = null;
      try { d.el.releasePointerCapture(d.pointer); } catch (_) {}
      const inst = instances.get(d.id);
      const next = preview; preview = null;
      drop?.remove(); drop = null;
      root.classList.remove('is-busy');
      if (inst) {
        const t = inst.tile;
        t.classList.remove('is-dragging');
        if (!still()) { t.classList.add('is-settling'); setTimeout(() => t.classList.remove('is-settling'), 220); }
        t.style.transform = '';
      }
      if (!cancel && next && next.map((w) => w.id).join() !== d.order.map((w) => w.id).join()) change(next, 'move');
      else render();
    }

    // ---- Edit mode: drag an edge to resize ----
    let sizing = null;
    function startResize(event, id){
      const inst = instances.get(id); if (!inst || event.button > 0 || band === 'stack') return;
      event.preventDefault(); closeMenu();
      const gridWidth = grid.clientWidth, col = (gridWidth - GAP * (COLS - 1)) / COLS + GAP;
      const list = current(), w = list.find((x) => x.id === id);
      sizing = { id, x: event.clientX, col, start: span(w.span), base: list, last: span(w.span), el: event.currentTarget, pointer: event.pointerId };
      try { sizing.el.setPointerCapture(event.pointerId); } catch (_) {}
      inst.tile.classList.add('is-resizing'); root.classList.add('is-busy'); gapsLayer.replaceChildren();
      badge(inst, sizing.start);
    }
    const badge = (inst, n) => { const b = inst.tile.querySelector('.fmd-size'); if (b) b.textContent = `${n} / ${COLS}`; };
    function snap(n){
      const near = STOPS.find((s) => Math.abs(s - n) <= 0.35);
      return near ?? Math.round(n);
    }
    function moveResize(event){
      if (!sizing) return;
      const raw = sizing.start + (event.clientX - sizing.x) / sizing.col;
      const n = Math.max(1, Math.min(COLS, snap(raw)));
      if (n === sizing.last) return;
      const next = resizeIn(sizing.base, sizing.id, n, kinds);
      const mine = span(next.find((x) => x.id === sizing.id)?.span);
      if (mine === sizing.last) return;
      sizing.last = mine;
      showPreview(next, null);
      const inst = instances.get(sizing.id); if (inst) badge(inst, mine);
    }
    function endResize(cancel){
      if (!sizing) return;
      const s = sizing; sizing = null;
      try { s.el.releasePointerCapture(s.pointer); } catch (_) {}
      instances.get(s.id)?.tile.classList.remove('is-resizing'); root.classList.remove('is-busy');
      const next = preview; preview = null;
      if (!cancel && next && s.last !== s.start) change(next, 'resize'); else render();
    }
    root.addEventListener('pointermove', (event) => { if (drag) moveDrag(event); else if (sizing) moveResize(event); });
    root.addEventListener('pointerup', () => { if (drag) endDrag(false); else if (sizing) endResize(false); });
    root.addEventListener('pointercancel', () => { if (drag) endDrag(true); else if (sizing) endResize(true); });
    root.addEventListener('pointerdown', (event) => {
      if (!editing || readOnly) return;
      const tileEl = event.target.closest('.fmd-tile'); if (!tileEl) return;
      if (event.target.closest('[data-fmd-grip]')) startDrag(event, tileEl.dataset.fmdWidget);
      else if (event.target.closest('[data-fmd-resize]')) startResize(event, tileEl.dataset.fmdWidget);
    });
    // Keyboard: the grip moves with the arrow keys, the edge resizes with left and right.
    root.addEventListener('keydown', (event) => {
      if (!editing) return;
      const tileEl = event.target.closest('.fmd-tile'); if (!tileEl) return;
      const id = tileEl.dataset.fmdWidget, list = current(), at = list.findIndex((w) => w.id === id);
      if (event.target.closest('[data-fmd-grip]') && /^Arrow/.test(event.key)) {
        event.preventDefault();
        const to = at + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1);
        if (to < 0 || to >= list.length) return;
        const [w] = list.splice(at, 1); list.splice(to, 0, w); change(list, 'move');
        requestAnimationFrame(() => instances.get(id)?.tile.querySelector('[data-fmd-grip]')?.focus());
      } else if (event.target.closest('[data-fmd-resize]') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const cur = span(list[at].span), stopsDown = STOPS.filter((s) => s < cur), stopsUp = STOPS.filter((s) => s > cur);
        const n = event.key === 'ArrowLeft' ? (stopsDown[stopsDown.length - 1] ?? cur) : (stopsUp[0] ?? cur);
        if (n !== cur) { change(resizeIn(list, id, n, kinds), 'resize'); requestAnimationFrame(() => instances.get(id)?.tile.querySelector('[data-fmd-resize]')?.focus()); }
      }
    });

    // ---- Minimize, remove ----
    const expanding = new Set(), entering = new Set();
    function setMinimized(id, on){
      const list = current(), at = list.findIndex((x) => x.id === id); if (at < 0) return;
      const next = { ...list[at] }; if (on) next.minimized = true; else delete next.minimized;
      list[at] = next;
      const t = instances.get(id)?.tile;
      if (on && t && !still()) { t.classList.add('is-collapsing'); setTimeout(() => { t.classList.remove('is-collapsing'); change(list, 'minimize'); }, 140); return; }
      if (!on && t && !still()) expanding.add(id);
      change(list, on ? 'minimize' : 'restore');
    }
    function remove(id){
      const list = current().filter((x) => x.id !== id);
      const t = instances.get(id)?.tile;
      if (t && !still()) { t.classList.add('is-leaving'); setTimeout(() => change(list, 'remove'), 160); return; }
      change(list, 'remove');
    }
    /** Changes made by the host land with the others easing into place (edit mode or a size change). */
    let flipNext = false;

    // ---- The ⋯ menu and the settings panel ----
    function closeMenu(){ menu?.pop?.close(); }
    /** Menus and the settings panel are drawn in the popover layer, so a tile never cuts them off. */
    function popAt(el, anchor, width, scroll = 'close'){
      // A narrow dashboard (a phone) shows its menus and panels as trays.
      const pop = popover(anchor, el, { width, align: 'end', from: root, scroll, tray: () => root.clientWidth > 0 && root.clientWidth < 480, onClose: (reason) => {
        if (menu?.pop !== pop) return;
        const b = menu.button; b?.setAttribute('aria-expanded', 'false'); menu = null;
        if (reason === 'escape' && b?.isConnected) b.focus({ preventScroll: true });
      } });
      return pop;
    }
    const SIZES = () => [[12, L('dash_size_full', 'Full width')], [9, L('dash_size_three_quarters', 'Three quarters')], [8, L('dash_size_two_thirds', 'Two thirds')], [6, L('dash_size_half', 'Half')], [4, L('dash_size_third', 'A third')], [3, L('dash_size_quarter', 'A quarter')]];
    function openMenu(button, id){
      closeMenu();
      const list = current(), i = list.findIndex((w) => w.id === id), w = list[i]; if (!w) return;
      const def = defOf(w.kind), L = kindL(def, hostL);
      const el = document.createElement('div');
      el.className = 'fmd-pop fmd-menu'; el.setAttribute('role', 'menu');
      const item = (attrs, icon, label, cls = '', hint = '') => `<button type="button" class="fmd-item${cls}" role="menuitem" ${attrs}><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(label)}</span>${hint ? `<small class="fmd-hint">${esc(hint)}</small>` : ''}</button>`;
      const styles = arr(def?.styles), cur = styleOf(def, w), s = span(w.span);
      // The kind's own items ({ icon, label, run(anchor, ctx) }), after the library's: a legend, an export.
      const inst = instances.get(id), own = arr(typeof def?.menu === 'function' ? def.menu(w, inst ? ctxFor(w, inst) : {}) : def?.menu).filter((x) => x && typeof x.run === 'function');
      // The kind's own choices ({ key, label, default, options: [{ value, label, hint }] }), each a section like Style:
      // picking one writes the widget's field at once (an unsaved change, like any other).
      const picks = arr(typeof def?.choices === 'function' ? def.choices(w, inst ? ctxFor(w, inst) : {}) : def?.choices).filter((c) => c?.key && arr(c.options).length);
      const picksHtml = picks.map((c, ci) => { const value = String(getPath(w, c.key) ?? c.default ?? ''); return `<h5>${esc(labelText(c.label, L))}</h5>${arr(c.options).map((o, oi) => { const on = String(o.value) === value; return item(`data-fmd-pick="${ci}|${oi}" role="menuitemradio" aria-checked="${on}"`, on ? 'fa-check' : 'fa-circle fmd-blank', labelText(o.label, L), '', labelText(o.hint, L)); }).join('')}`; }).join('');
      el.innerHTML = `${styles.length > 1 ? `<h5>${esc(L('dash_style', 'Style'))}</h5>${styles.map((st) => item(`data-fmd-style="${esc(st.id)}" role="menuitemradio" aria-checked="${st.id === cur}"`, st.id === cur ? 'fa-check' : 'fa-circle fmd-blank', labelText(st.label, L) || st.id)).join('')}` : ''}
        ${band !== 'stack' && !single ? `<h5>${esc(L('dash_size', 'Size'))}</h5>${SIZES().filter(([n]) => n >= (Number(def?.minSpan) || 1)).map(([n, label]) => item(`data-fmd-span="${n}" role="menuitemradio" aria-checked="${n === s}"`, n === s ? 'fa-check' : 'fa-circle fmd-blank', label)).join('')}` : ''}
        ${picksHtml}
        ${single ? '' : `<h5>${esc(L('dash_widget', 'Widget'))}</h5>`}
        ${single ? '' : w.minimized ? item('data-fmd-minimize="0"', 'fa-chevron-down', L('dash_restore', 'Restore')) : item('data-fmd-minimize="1"', 'fa-chevron-up', L('dash_minimize', 'Minimize'))}
        ${hasSettings(def, w, inst ? ctxFor(w, inst) : {}) ? item('data-fmd-settings', 'fa-sliders', L('dash_settings', 'Settings…')) : ''}
        ${own.map((x, k) => item(`data-fmd-own="${k}"`, x.icon || 'fa-circle-info', labelText(x.label, L))).join('')}
        ${i > 0 && !single ? item('data-fmd-move="-1"', 'fa-arrow-up', L('dash_move_up', 'Move up')) : ''}
        ${i < list.length - 1 && !single ? item('data-fmd-move="1"', 'fa-arrow-down', L('dash_move_down', 'Move down')) : ''}
        ${editing || single ? '' : item('data-fmd-edit', 'fa-pen-ruler', L('dash_edit_layout', 'Edit layout'))}
        ${list.length > 1 ? item('data-fmd-remove-item', 'fa-trash-can', L('dash_remove', 'Remove'), ' is-danger') : ''}`;
      const pop = popAt(el, button, 240);
      button.setAttribute('aria-expanded', 'true');
      menu = { el, button, id, pop };
      setTimeout(() => el.querySelector('[aria-checked="true"], .fmd-item')?.focus({ preventScroll: true }), 0);
      el.addEventListener('click', (event) => {
        const b = event.target.closest('.fmd-item'); if (!b) return;
        const d = b.dataset, next = current(), at = next.findIndex((x) => x.id === id);
        if (d.fmdStyle) { next[at] = { ...next[at], style: d.fmdStyle }; return change(next, 'style'); }
        if (d.fmdSpan) { flipNext = true; return change(resizeIn(next, id, Number(d.fmdSpan), kinds), 'resize'); }
        if (d.fmdPick) { const [ci, oi] = d.fmdPick.split('|').map(Number), c = picks[ci], o = arr(c?.options)[oi]; if (!o) return; next[at] = setPath(next[at], c.key, o.value); return change(next, 'settings'); }
        if (d.fmdMinimize) { closeMenu(); return setMinimized(id, d.fmdMinimize === '1'); }
        if (d.fmdSettings !== undefined) { const anchor = menu.button; closeMenu(); return openSettings(anchor, id); }
        if (d.fmdOwn !== undefined) { const anchor = menu.button, x = own[Number(d.fmdOwn)]; closeMenu(); const now = instances.get(id); return x?.run(anchor, now ? ctxFor(w, now) : {}); }
        if (d.fmdMove) { flipNext = true; const to = at + Number(d.fmdMove); const [x] = next.splice(at, 1); next.splice(to, 0, x); return change(next, 'move'); }
        if (d.fmdEdit !== undefined) { closeMenu(); return setEditing(true); }
        if (d.fmdRemoveItem !== undefined) { closeMenu(); return remove(id); }
      });
      el.addEventListener('keydown', (event) => {
        const items = [...el.querySelectorAll('.fmd-item')]; const k = items.indexOf(document.activeElement);
        if (event.key === 'ArrowDown') { event.preventDefault(); items[(k + 1) % items.length]?.focus(); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); items[(k - 1 + items.length) % items.length]?.focus(); }
        else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); const b = menu?.button; closeMenu(); b?.focus(); }
      });
    }

    /**
     * Settings: the kind's fields ({ key, type: text|number|select|toggle|list, label, options|choices, placeholder })
     * or settings(widget, ctx) returning them, drawn here; each change goes to onChange at once (the host's unsaved
     * bar or save takes it from there). A kind may draw its own form instead: settings.render(el, widget, apply).
     */
    function openSettings(anchor, id){
      closeMenu();
      const list = current(), w = list.find((x) => x.id === id); if (!w) return;
      const def = defOf(w.kind), inst = instances.get(id), L = kindL(def, hostL);
      const el = document.createElement('div');
      el.className = 'fmd-pop fmd-settings'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', L('dash_settings_name', '{name} settings', { name: titleOf(w) }));
      el.dataset.fmdSettingsFor = id;
      const apply = (patchFn) => { const now = current(), at = now.findIndex((x) => x.id === id); if (at < 0) return; now[at] = patchFn(now[at]); change(now, 'settings'); };
      const spec = def?.settings;
      el.innerHTML = `<header><b>${esc(L('dash_settings_name', '{name} settings', { name: titleOf(w) }))}</b><button type="button" class="fmd-ib" data-fmd-close aria-label="${esc(L('dash_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header><div class="fmd-settings-body"></div>`;
      const bodyEl = el.querySelector('.fmd-settings-body');
      const draw = () => {
        const now = current().find((x) => x.id === id) || w;
        if (typeof spec?.render === 'function') { spec.render(bodyEl, now, (next) => apply(() => ({ ...next, id }))); return; }
        const fields = arr(typeof spec === 'function' ? spec(now, inst ? ctxFor(now, inst) : {}) : typeof spec?.fields === 'function' ? spec.fields(now, inst ? ctxFor(now, inst) : {}) : spec?.fields || spec);
        bodyEl.innerHTML = fields.map((f, fi) => {
          const value = getPath(now, f.key), label = esc(labelText(f.label, L));
          if (f.type === 'toggle') return `<label class="fmd-field is-toggle"><input type="checkbox" data-fmd-field="${fi}" ${value === true || (value === undefined && f.default === true) ? 'checked' : ''}>${label}</label>`;
          if (f.type === 'select') return `<label class="fmd-field">${label}<select data-fmd-field="${fi}">${arr(f.options).map((o) => `<option value="${esc(o.value)}" ${String(value ?? f.default ?? '') === String(o.value) ? 'selected' : ''}>${esc(labelText(o.label, L))}</option>`).join('')}</select></label>`;
          if (f.type === 'list') {
            const choices = arr(f.choices), on = Array.isArray(value) ? value.filter((v) => choices.some((c) => c.value === v)) : choices.filter((c) => c.default !== false).map((c) => c.value);
            const order = [...on, ...choices.map((c) => c.value).filter((v) => !on.includes(v))];
            return `<div class="fmd-field">${label}<div class="fmd-choices" data-fmd-list="${fi}">${order.map((v, k) => { const c = choices.find((x) => x.value === v); const isOn = on.includes(v); return `<div class="fmd-choice${isOn ? '' : ' is-off'}" data-value="${esc(v)}"><input type="checkbox" ${isOn ? 'checked' : ''} aria-label="${esc(labelText(c.label, L))}"><span>${esc(labelText(c.label, L))}</span><button type="button" class="fmd-ib" data-fmd-up ${k === 0 || !isOn ? 'disabled' : ''} aria-label="${esc(L('dash_move_up', 'Move up'))}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button><button type="button" class="fmd-ib" data-fmd-down ${k >= on.length - 1 || !isOn ? 'disabled' : ''} aria-label="${esc(L('dash_move_down', 'Move down'))}"><i class="fas fa-arrow-down" aria-hidden="true"></i></button></div>`; }).join('')}</div></div>`;
          }
          return `<label class="fmd-field">${label}<input type="${f.type === 'number' ? 'number' : 'text'}" data-fmd-field="${fi}" value="${esc(value ?? '')}" placeholder="${esc(labelText(f.placeholder, L))}"></label>`;
        }).join('') || `<p class="fmd-placeholder">${esc(L('dash_no_settings', 'Nothing to set here.'))}</p>`;
        el._fields = fields;
      };
      draw();
      el.addEventListener('change', (event) => {
        const input = event.target.closest('[data-fmd-field]');
        if (input) {
          const f = el._fields[Number(input.dataset.fmdField)];
          const value = f.type === 'toggle' ? input.checked : f.type === 'number' ? (input.value === '' ? undefined : Number(input.value)) : input.value === '' && f.type !== 'select' ? undefined : input.value;
          apply((x) => setPath(x, f.key, value));
          return;
        }
        const listEl = event.target.closest('[data-fmd-list]');
        if (listEl) { const f = el._fields[Number(listEl.dataset.fmdList)]; apply((x) => setPath(x, f.key, readList(listEl))); requestAnimationFrame(draw); }
      });
      el.addEventListener('click', (event) => {
        if (event.target.closest('[data-fmd-close]')) { closeMenu(); anchor?.focus?.(); return; }
        const b = event.target.closest('[data-fmd-up], [data-fmd-down]'); if (!b) return;
        const row = b.closest('.fmd-choice'), listEl = b.closest('[data-fmd-list]');
        if (b.dataset.fmdUp !== undefined && row.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
        else if (b.dataset.fmdDown !== undefined && row.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
        const f = el._fields[Number(listEl.dataset.fmdList)]; apply((x) => setPath(x, f.key, readList(listEl))); requestAnimationFrame(draw);
      });
      el.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(); anchor?.focus?.(); } });
      // The panel stays open while the person changes things, so it follows its widget when the page scrolls.
      const pop = popAt(el, anchor && root.contains(anchor) ? anchor : inst?.tile.querySelector('[data-fmd-menu]') || root, 320, 'follow');
      menu = { el, button: anchor, id, settings: true, pop };
      setTimeout(() => el.querySelector('input, select, button')?.focus({ preventScroll: true }), 0);
    }
    const readList = (listEl) => [...listEl.querySelectorAll('.fmd-choice')].filter((c) => c.querySelector('input').checked).map((c) => c.dataset.value);

    // ---- The widget library ----
    let lib = null;
    /** The kinds the picker offers: the host's own list when it gives one, else (the pool) every kind that takes a scope
     *  this dashboard provides and needs nothing it lacks; a private registry offers all its kinds. */
    function offeredIds(){
      const own = arr(typeof options.library === 'function' ? options.library() : options.library);
      if (own.length) return own.map(text);
      if (typeof kinds.offered === 'function') return kinds.offered(provides(), text(options.host));
      return kinds.list().map((d) => d.kind);
    }
    function openLibrary(at){
      const ids = offeredIds(), waiting = ids.filter((k) => !defOf(k));
      // The library's own widgets are cards here too: read once, and never waited on for long.
      if (ids.includes('platform_widget') && !platformEntries().length && platformCatalog && !at?.read) { Promise.race([platformCatalog, new Promise((go) => setTimeout(go, 1500))]).then(() => { if (!destroyed) openLibrary({ ...at, read: true }); }); return; }
      if (waiting.length && typeof kinds.load === 'function') { kinds.load(waiting).then(() => { if (!destroyed) drawLibrary(at, ids); }); return; }
      drawLibrary(at, ids);
    }
    /** Entries of the widget catalog that ask for a card of their own (`dashboard: { group, span? }`) and fit here. */
    function ownCards(def, ids){
      const scope = hostScope(), here = new Set([ALWAYS, ...provides()]);
      // A dashboard with a kind of that name of its own offers that one.
      const names = new Set(ids.map(defOf).filter(Boolean).map((one) => labelText(one.title, kindL(one, hostL))));
      return platformEntries().filter((entry) => obj(entry.dashboard).group && !names.has(entry.title) && platformFits(entry, scope, here, options.host))
        .map((entry) => ({ kind: def.kind, card: `platform_widget:${entry.id}`, title: entry.title, icon: entry.icon || def.icon, group: text(entry.dashboard.group), made: { options: { widget: `${entry.id}@${entry.version}` }, ...(entry.dashboard.span ? { span: span(entry.dashboard.span) } : {}) } }));
    }
    function drawLibrary(at, ids){
      closeLibrary(true); closeMenu();
      // A kind may say it has nothing to show this person (`available()`): its app is off, or not theirs.
      const offered = ids.map(defOf).filter((def) => def && (typeof def.available !== 'function' || def.available() !== false)).flatMap((def) => (def.kind === 'platform_widget' ? [...ownCards(def, ids), def] : [def]));
      const cards = new Map(offered.map((def) => [text(def.card || def.kind), def]));
      // Grouped by the pool's groups (Sales, Charts…) when there are several; the order within a group is the offer's.
      const groupOf = (def) => def.group || declFor(def.kind).group;
      const groups = [...new Set(offered.map(groupOf))];
      const picked = new Map(); // kind -> style
      const scrim = document.createElement('div'); scrim.className = 'fmd-scrim';
      const el = document.createElement('div');
      el.className = 'fmd-lib'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', L('dash_library', 'Add widgets'));
      const r = element.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
      const width = Math.min(760, Math.max(300, Math.min(r.width, vw) - 32));
      const left = Math.max(16, Math.min(vw - width - 16, Math.max(r.left, 0) + (Math.min(r.right, vw) - Math.max(r.left, 0) - width) / 2));
      // Opened below the top of the screen, it may only be as tall as the room under it: the footer's Add stays in view.
      const top = Math.max(16, Math.min(Math.max(r.top, 0) + 16, vh / 4));
      Object.assign(el.style, { width: `${width}px`, left: `${left}px`, top: `${top}px`, maxHeight: `${Math.round(vh - top - 16)}px` });
      const card = (def) => {
        const L = kindL(def, hostL);
        const styles = arr(def.styles), title = labelText(def.title, L), desc = labelText(def.description, L);
        const style = def.defaultStyle || styles[0]?.id || '';
        return `<div class="fmd-card" role="button" tabindex="0" aria-pressed="false" data-fmd-kind="${esc(def.card || def.kind)}" data-fmd-pick-style="${esc(style)}"><span class="fmd-check"><i class="fas fa-check" aria-hidden="true"></i></span><span class="fmd-thumb" data-fmd-thumb>${thumbnailOf(def, style, L) || `<i class="fas ${esc(def.icon || 'fa-square')}" style="font-size:26px" aria-hidden="true"></i>`}</span><b>${esc(title)}</b>${desc ? `<small>${esc(desc)}</small>` : ''}${styles.length > 1 ? `<span class="fmd-styles" role="group" aria-label="${esc(L('dash_style', 'Style'))}">${styles.map((s) => `<button type="button" class="fmd-style" data-fmd-card-style="${esc(s.id)}" aria-pressed="${s.id === style}">${esc(labelText(s.label, L) || s.id)}</button>`).join('')}</span>` : ''}</div>`;
      };
      el.innerHTML = `<header><b>${esc(L('dash_library', 'Add widgets'))}</b><button type="button" class="fmd-ib" data-fmd-lib-close aria-label="${esc(L('dash_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>${groups.length > 1 ? '<div class="fmd-lib-body">' + groups.map((g) => `<h4 class="fmd-group">${esc(g ? pool.groupLabel(g, L) : L('dash_group_other', 'More'))}</h4><div class="fmd-cards">${offered.filter((d) => groupOf(d) === g).map(card).join('')}</div>`).join('') + '</div>' : `<div class="fmd-cards">${offered.map(card).join('')}</div>`}<footer><span data-fmd-lib-count></span><button type="button" class="fmd-btn is-ghost" data-fmd-lib-close>${esc(L('dash_cancel', 'Cancel'))}</button><button type="button" class="fmd-btn is-primary" data-fmd-lib-add disabled>${esc(L('dash_add', 'Add'))}</button></footer>`;
      document.body.append(scrim, el);
      const sync = () => {
        const n = picked.size, room = Math.max(0, max - current().length);
        el.querySelector('[data-fmd-lib-count]').textContent = n > room ? L('dash_room_for', 'Room for {n} more', { n: room }) : n ? L('dash_n_picked', '{n} picked', { n }) : L('dash_pick_some', 'Pick one or more');
        const add = el.querySelector('[data-fmd-lib-add]');
        add.disabled = !n || !room;
        add.textContent = n > 1 ? L('dash_add_n', 'Add {n} widgets', { n: Math.min(n, room) }) : L('dash_add_widget', 'Add widget');
      };
      sync();
      const toggle = (c) => {
        const kind = c.dataset.fmdKind;
        if (picked.has(kind)) picked.delete(kind); else picked.set(kind, c.dataset.fmdPickStyle);
        c.classList.toggle('is-picked', picked.has(kind)); c.setAttribute('aria-pressed', String(picked.has(kind)));
        sync();
      };
      el.addEventListener('click', (event) => {
        if (event.target.closest('[data-fmd-lib-close]')) return closeLibrary();
        const st = event.target.closest('[data-fmd-card-style]');
        if (st) {
          const c = st.closest('.fmd-card'), def = cards.get(c.dataset.fmdKind);
          c.dataset.fmdPickStyle = st.dataset.fmdCardStyle;
          c.querySelectorAll('[data-fmd-card-style]').forEach((b) => b.setAttribute('aria-pressed', String(b === st)));
          const th = thumbnailOf(def, st.dataset.fmdCardStyle, L); if (th) c.querySelector('[data-fmd-thumb]').innerHTML = th;
          if (picked.has(c.dataset.fmdKind)) picked.set(c.dataset.fmdKind, st.dataset.fmdCardStyle); else toggle(c);
          return;
        }
        const c = event.target.closest('.fmd-card'); if (c) return toggle(c);
        if (event.target.closest('[data-fmd-lib-add]')) {
          const chosen = [...picked].map(([id, style]) => { const def = cards.get(id); return { kind: def.kind, style, ...(def.made ? { made: def.made } : {}) }; });
          closeLibrary();
          insertAt(chosen, at);
        }
      });
      el.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeLibrary(); }
        else if ((event.key === 'Enter' || event.key === ' ') && event.target.classList?.contains('fmd-card')) { event.preventDefault(); toggle(event.target); }
      });
      scrim.addEventListener('pointerdown', () => closeLibrary());
      lib = { el, scrim, back: document.activeElement };
      gapsLayer.querySelectorAll('.fmd-gap').forEach((g) => g.classList.toggle('is-on', String(g.dataset.fmdGap) === String(at?.index) && g.dataset.fmdGapMode === at?.mode && String(g.dataset.fmdGapRow) === String(at?.row ?? '')));
      setTimeout(() => el.querySelector('.fmd-card')?.focus({ preventScroll: true }), 0);
    }
    function closeLibrary(now){
      if (!lib) return;
      const l = lib; lib = null;
      gapsLayer.querySelectorAll('.fmd-gap.is-on').forEach((g) => g.classList.remove('is-on'));
      l.scrim.remove();
      if (now || still()) l.el.remove(); else { l.el.classList.add('is-closing'); setTimeout(() => l.el.remove(), 140); }
      if (l.back && document.contains(l.back)) l.back.focus?.({ preventScroll: true });
    }

    // ---- Edit mode on and off ----
    function setEditing(on){
      on = !!on && !readOnly && !single;
      if (on === editing) return;
      const before = rects();
      editing = on;
      root.classList.toggle('is-editing', on);
      closeMenu();
      if (!on) { gapsLayer.replaceChildren(); closeLibrary(true); }
      render(); layoutRows(true);
      flip(before);
      options.onEdit?.(on);
      if (on) setTimeout(() => root.querySelector('[data-fmd-done]')?.focus({ preventScroll: true }), 0);
    }

    // ---- Events ----
    root.addEventListener('click', (event) => {
      const tileEl = event.target.closest('.fmd-tile'), id = tileEl?.dataset.fmdWidget;
      const dots = event.target.closest('[data-fmd-menu]');
      if (dots && id) { if (menu?.id === id && !menu.settings) closeMenu(); else openMenu(dots, id); return; }
      if (event.target.closest('[data-fmd-restore]') && id) { setMinimized(id, false); return; }
      if (event.target.closest('[data-fmd-remove]') && id) { remove(id); return; }
      const gap = event.target.closest('[data-fmd-gap]');
      if (gap) { openLibrary({ index: Number(gap.dataset.fmdGap), mode: gap.dataset.fmdGapMode, row: gap.dataset.fmdGapRow === '' ? undefined : Number(gap.dataset.fmdGapRow) }); return; }
      if (event.target.closest('[data-fmd-add]')) { openLibrary({ index: current().length, mode: 'row' }); return; }
      if (event.target.closest('[data-fmd-done]')) { setEditing(false); }
    });
    const onKey = (event) => { if (event.key === 'Escape' && editing && !menu && !lib && !drag && !sizing && root.contains(document.activeElement)) setEditing(false); };
    document.addEventListener('keydown', onKey);

    // Sizes: the frame's (rows share its height) and the dashboard's own width (bands); bodies' widths for kinds that
    // draw at a pixel width (resize(size) on their handle). A widget's own size, which this sets, never starts a pass.
    let frameSize = '', rootWidth = 0;
    const sizer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
      const b = frame(), size = b ? `${b.clientWidth}x${b.clientHeight}` : '';
      const w = Math.round(root.clientWidth);
      if (size === frameSize && w === rootWidth) return;
      const widthChanged = w !== rootWidth;
      frameSize = size; rootWidth = w;
      if (widthChanged) { const before = rects(); place(listNow()); if (editing) flip(before); }
      scheduleRows('frame');
    }) : null;
    sizer?.observe(root);
    const observedFrame = frame(); if (observedFrame) sizer?.observe(observedFrame);
    const widths = new WeakMap();
    const bodies = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
      for (const entry of entries) {
        const body = entry.target, w = Math.round(body.clientWidth);
        if (widths.get(body) === w) continue; widths.set(body, w);
        for (const inst of instances.values()) if (inst.body === body) inst.ctl?.resize({ width: w, height: Math.round(body.clientHeight) });
      }
    }) : { observe(){}, unobserve(){}, disconnect(){} };
    const observeBodies = () => { for (const inst of instances.values()) if (!inst.observed) { inst.observed = true; bodies.observe(inst.body); } };
    const unregister = kinds.onChange?.(() => update());

    function update(){
      if (destroyed) return;
      const before = flipNext || editing ? rects() : null;
      flipNext = false;
      render(); observeBodies();
      if (before) { layoutRows(true); flip(before); }
      if (menu?.settings) menu.pop.place();
    }
    update();
    return {
      update,
      edit: (on) => { if (!destroyed) setEditing(on); },
      editing: () => editing,
      openLibrary: (at) => destroyed ? undefined : openLibrary(at || { index: current().length, mode: 'row' }),
      openSettings: (id) => { if (destroyed) return; const t = instances.get(id)?.tile; if (t) openSettings(t.querySelector('[data-fmd-menu]') || t, id); },
      relayout: () => scheduleRows('widget'),
      tile: (id) => { const inst = instances.get(id); return inst ? { el: inst.tile, body: inst.body, handle: inst.ctl?.handle || null } : null; },
      band: () => band,
      destroyed: () => destroyed,
      destroy(){
        if (destroyed) return;
        destroyed = true;
        closeMenu(); closeLibrary(true); sizer?.disconnect(); bodies.disconnect(); unregister?.();
        if (rowsRaf) cancelAnimationFrame(rowsRaf);
        closeMenu(); document.removeEventListener('keydown', onKey);
        for (const id of [...instances.keys()]) destroyInstance(id);
        root.remove();
      }
    };
  }

  // ---- The popover layer ----------------------------------------------------------------------------------------
  /**
   * popover(anchor, el, options): draws `el` in one fixed layer on the page, above every tile, next to `anchor`, so a
   * widget's menu, drop-down or hover card is never cut off by its tile (tiles clip what they hold). Every kind and host
   * opens its menus through this; never position one inside a tile.
   *   placement: 'below' (default) | 'above' | 'left' | 'right': the side it prefers. It goes on the first side where
   *              all of it fits: the preferred one, its opposite, then the two across (below, above, right, left for a
   *              popover that prefers below). When none fits it keeps a preferred left or right that is wide enough
   *              (as tall as the area, scrolling inside); otherwise it takes the side with the most room and scrolls inside
   *              (max-height), and failing that it is clamped into the area (8 px margin) and scrolls: it is always
   *              wholly visible.
   *   bounds:    an element, or a list of them, whose box (cut to the window) is the area it is drawn in, never past it
   *              on any side (default the window). An entry may instead be a function returning a box ({ left, top,
   *              right, bottom } in the window), for an area no one element has. With a list, each is tried in turn and it goes in the first where it
   *              fits whole; the last is the one it is clamped into when none does. A host gives its content area (below
   *              its header) and then its whole box: the card covers the header only when nothing else fits, and never
   *              the page's side bar or a docked panel beside the host.
   *   point:     { x, y } (a pointer): for an anchor taller than half the area, the popover is placed against that
   *              height of it rather than its whole box (without one, against its top), so a hover card on a tall tile
   *              opens next to the pointer instead of off the window.
   *   align:     'start' (default) | 'center' | 'end': along the anchor (left edges, centres, right edges; for left and
   *              right, top edges).
   *   width:     px (at most the viewport less 16 px); otherwise the element's own width.
   *   gap:       px between the anchor and the popover (default 4).
   *   from:      the element whose custom properties (colours, tokens) it takes with it (default the anchor).
   *   dismiss:   false to close it only through the handle (default: a press outside it and its anchor, Escape, a
   *              scroll outside it or a window resize close it).
   *   scroll:    'close' (default) or 'follow': a panel the person works in (settings) moves with its anchor instead.
   *   tray:      true (or a function answering it when placed) to dock it at the bottom of the window as a tray, the
   *              way a phone shows a sheet; decide it from the container's width, never the screen's.
   *   hover:     true for a hover card: opening a menu or panel closes it, and it does not open over one (unless its
   *              anchor is inside that one); it then closes at once with reason 'suppressed'.
   *   onClose(reason): after it closes: 'outside' | 'escape' | 'scroll' | 'resize' | 'close' | 'suppressed'.
   * Returns { el, place(), close(), get open }. place() puts it next to its anchor again (after its content changed).
   */
  let layer = null;
  const openPopovers = [];
  function layerEl(){
    if (layer?.isConnected) return layer;
    ensureStyles();
    layer = document.createElement('div'); layer.className = 'fmd-layer';
    document.body.appendChild(layer);
    return layer;
  }
  /** The custom properties set between the page and `from` (the host's tokens), copied onto the popover. */
  function carryVars(from, el){
    if (!from?.isConnected) return;
    const mine = getComputedStyle(from), page = getComputedStyle(document.body);
    for (let i = 0; i < mine.length; i++) {
      const name = mine[i]; if (!name.startsWith('--')) continue;
      const value = mine.getPropertyValue(name);
      if (value !== page.getPropertyValue(name)) el.style.setProperty(name, value);
    }
  }
  function popover(anchor, el, opts = {}){
    const M = 8, gap = Number.isFinite(opts.gap) ? opts.gap : 4;
    let open = true;
    carryVars(opts.from || anchor, el);
    el.style.position = 'fixed'; el.style.zIndex = '1';
    layerEl().appendChild(el);
    const SIDES = { below: ['below', 'above', 'right', 'left'], above: ['above', 'below', 'right', 'left'], right: ['right', 'left', 'below', 'above'], left: ['left', 'right', 'below', 'above'] };
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
    /** The areas it may be drawn in, in the window's coordinates: each bound's box cut to the window. */
    function areas(){
      const vw = window.innerWidth, vh = window.innerHeight, win = { left: 0, top: 0, right: vw, bottom: vh };
      const list = (Array.isArray(opts.bounds) ? opts.bounds : [opts.bounds]).filter((b) => typeof b === 'function' || b?.isConnected).map((b) => {
        const r = typeof b === 'function' ? b() : b.getBoundingClientRect();
        return { left: Math.max(r.left, 0), top: Math.max(r.top, 0), right: Math.min(r.right, vw), bottom: Math.min(r.bottom, vh) };
      }).filter((r) => Number.isFinite(r.left + r.top + r.right + r.bottom) && r.right - r.left > 2 * M + 40 && r.bottom - r.top > 2 * M + 40);
      return list.length ? list : [win];
    }
    /** Where it goes inside area B: { side, left, top, cap }, or null when it fits whole nowhere there (unless last). */
    function placeIn(B, w, h, box, last){
      const align = opts.align || 'start', bw = B.right - B.left, bh = B.bottom - B.top;
      // What it is placed against: the anchor's box, or for an anchor taller than half the area (a stage tile that
      // fills the widget) the height of the pointer, or its top, seen in the area.
      let a = box;
      if (box.height > bh / 2) {
        const y = clamp(Number.isFinite(opts.point?.y) ? opts.point.y : Math.max(box.top, B.top) + 24, Math.max(box.top, B.top + M), Math.min(box.bottom, B.bottom - M));
        a = { left: box.left, right: box.right, width: box.width, top: y - 12, bottom: y + 12, height: 24 };
      }
      const room = { below: B.bottom - a.bottom - gap - M, above: a.top - gap - M - B.top, right: B.right - a.right - gap - M, left: a.left - gap - M - B.left };
      const fits = (side) => side === 'below' || side === 'above' ? h <= room[side] && w <= bw - 2 * M : w <= room[side] && h <= bh - 2 * M;
      const order = SIDES[opts.placement] || SIDES.below;
      let side = order.find(fits), cap = 0;
      if (!side) {
        if (!last) return null;
        // Nothing fits whole: the side with the most room that can still show a useful part, scrolling inside; across
        // (it then covers none of the anchor) when below and above are both short.
        const up = room.above > room.below ? 'above' : 'below', across = room.right >= room.left ? 'right' : 'left';
        const want = opts.placement === 'left' || opts.placement === 'right' ? opts.placement : '';
        // One that asked for a side keeps it when it is wide enough there: beside the anchor, as tall as the area.
        if (want && w <= room[want]) { side = want; cap = bh - 2 * M; }
        else if (room[up] >= 160) { side = up; cap = room[up]; }
        else if (w <= room[across]) { side = across; cap = bh - 2 * M; }
        else side = 'clamp';
      }
      let left, top;
      if (side === 'below' || side === 'above') {
        const tall = cap ? Math.min(h, cap) : h;
        left = align === 'center' ? a.left + a.width / 2 - w / 2 : align === 'end' ? a.right - w : a.left;
        top = side === 'below' ? a.bottom + gap : a.top - gap - tall;
      } else if (side === 'left' || side === 'right') {
        left = side === 'left' ? a.left - gap - w : a.right + gap;
        top = align === 'center' ? a.top + a.height / 2 - h / 2 : align === 'end' ? a.bottom - h : a.top;
      } else {
        // Clamped into the area: over the anchor's lower part when it can, so its top (its label) stays in view.
        cap = bh - 2 * M; left = a.left; top = a.bottom + gap;
      }
      return { side, left, top, cap };
    }
    function place(){
      if (!open || !anchor?.isConnected) return;
      // A tray is docked, not placed: its CSS puts it along the bottom of the window.
      const tray = typeof opts.tray === 'function' ? !!opts.tray() : !!opts.tray;
      el.classList.toggle('fmd-tray', tray);
      if (tray) { el.style.left = ''; el.style.top = ''; el.dataset.fmdPlaced = 'tray'; return; }
      const list = areas(), widest = Math.max(...list.map((B) => B.right - B.left)), box = anchor.getBoundingClientRect();
      if (opts.width) el.style.width = `${Math.min(opts.width, widest - 2 * M)}px`;
      el.style.maxHeight = ''; el.style.overflow = '';
      const h = el.offsetHeight;
      let B = null, at = null;
      for (let k = 0; k < list.length && !at; k++) {
        B = list[k];
        const w = Math.min(el.offsetWidth, B.right - B.left - 2 * M);
        at = placeIn(B, w, h, box, k === list.length - 1);
      }
      const bw = B.right - B.left, bh = B.bottom - B.top;
      if (el.offsetWidth > bw - 2 * M) el.style.width = `${bw - 2 * M}px`;
      const w = el.offsetWidth, { side, left, top } = at;
      const { cap } = at;
      if (cap && h > cap) { el.style.maxHeight = `${cap}px`; el.style.overflow = 'auto'; }
      const drawn = Math.min(h, cap || h, bh - 2 * M);
      if (drawn < h && !cap) { el.style.maxHeight = `${drawn}px`; el.style.overflow = 'auto'; }
      el.style.left = `${clamp(left, B.left + M, B.right - w - M)}px`;
      el.style.top = `${clamp(top, B.top + M, B.bottom - drawn - M)}px`;
      el.dataset.fmdPlaced = side;
    }
    const onDown = (event) => { if (!el.contains(event.target) && !anchor?.contains?.(event.target)) close('outside'); };
    const onKey = (event) => { if (event.key === 'Escape' && openPopovers[openPopovers.length - 1] === handle) { event.preventDefault(); event.stopPropagation(); close('escape'); } };
    let follow = 0;
    const onScroll = (event) => {
      if (event.target instanceof Node && el.contains(event.target)) return;
      if (opts.scroll !== 'follow') { close('scroll'); return; }
      if (!follow) follow = requestAnimationFrame(() => { follow = 0; place(); });
    };
    const onResize = () => { if (opts.scroll === 'follow') place(); else close('resize'); };
    function close(reason = 'close'){
      if (!open) return;
      open = false;
      const at = openPopovers.indexOf(handle); if (at >= 0) openPopovers.splice(at, 1);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      if (follow) cancelAnimationFrame(follow);
      // options.leave: it goes the way it came (its own animation, backwards) before it is taken out.
      const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (opts.leave && !calm && el.isConnected) { el.inert = true; el.classList.add('is-leaving'); setTimeout(() => el.remove(), 140); } else el.remove();
      try { opts.onClose?.(reason); } catch (error) { console.error(error); }
    }
    const handle = { el, place, close: () => close('close'), get open(){ return open; }, hover: !!opts.hover };
    // One thing at a time: a menu or panel closes the hover cards (unless it opened inside one), and a hover card does
    // not open over a menu or panel unless it belongs to it.
    const inside = (h) => !!anchor && h.el.contains(anchor);
    if (opts.hover && openPopovers.some((h) => !h.hover && !inside(h))) { open = false; el.remove(); queueMicrotask(() => { try { opts.onClose?.('suppressed'); } catch (error) { console.error(error); } }); return handle; }
    if (!opts.hover) for (const h of [...openPopovers]) if (h.hover && !inside(h)) h.close();
    openPopovers.push(handle);
    if (opts.dismiss !== false) {
      document.addEventListener('pointerdown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onResize);
    }
    place();
    return handle;
  }

  // ---- platform_widget: a platform widget (platform-widgets.md) on a dashboard ----------------------------------------
  // options.widget is "id@version" of a catalog entry that lists the dashboard surface and the targets it can show;
  // the target is the widget's scope (its project when it has one and the entry takes a project, else the organization).
  let platformCatalog = null, platformList = [];
  function platformEntries(){
    if (!platformCatalog && window.FirstMateWidgets?.list) platformCatalog = window.FirstMateWidgets.list().then((list) => { platformList = arr(list).filter((d) => arr(d.surfaces).includes('dashboard') && arr(d.targets).length); pool._emit('platform_widget'); return platformList; }).catch(() => { platformCatalog = null; return []; });
    return platformList;
  }
  /** The days of a period preset (this_month, last_12_months, …: the server's own rules, stats/metrics.ts resolveTimeRange),
   *  both inclusive, by the page's calendar. One that is still running ends today. null for all_time and unknown ones. */
  function presetDays(preset, now = new Date()){
    const y = now.getFullYear(), m = now.getMonth(), d = now.getDate(), pad = (n) => String(n).padStart(2, '0');
    const key = (...at) => { const day = new Date(...at, 12); return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`; };
    // The first day of the unit n units from now, moved by `off` days.
    const start = (unit, n, off = 0) => ({ day: () => key(y, m, d + n + off), week: () => key(y, m, d - (now.getDay() + 6) % 7 + 7 * n + off), month: () => key(y, m + n, 1 + off),
      quarter: () => key(y, Math.floor(m / 3) * 3 + 3 * n, 1 + off), year: () => key(y + n, 0, 1 + off) })[unit]();
    const today = start('day', 0), name = ({ today: 'this_day', yesterday: 'last_day', tomorrow: 'next_day' })[preset] || text(preset).replace(/^(week|month|quarter|year)_to_date$/, 'this_$1');
    const one = name.match(/^(this|last|next)_(day|week|month|quarter|year)$/), many = name.match(/^(last|next)_(\d{1,4})_(day|week|month|quarter|year)s$/);
    if (one) return one[1] === 'this' ? { from: start(one[2], 0), through: today } : one[1] === 'last' ? { from: start(one[2], -1), through: start(one[2], 0, -1) } : { from: start(one[2], 1), through: start(one[2], 2, -1) };
    if (!many) return null;
    const count = Number(many[2]), days = many[3] === 'day';
    return many[1] === 'last' ? { from: start(many[3], days ? -count : 1 - count), through: today } : { from: today, through: days ? start('day', count) : start(many[3], count + 1, -1) };
  }
  /** A catalog entry's scopeConfig fills config keys from the dashboard's scope: "<scope>", or "period.day" (only
   *  when the period is one day), "period.from", "period.through". A path that ends in "?" is used when the dashboard has
   *  it and is never missing. → { config, missing: [paths with no value] } */
  function scopeValue(scope, path){
    const [name, part] = text(path).split('.');
    let value = obj(scope)[name];
    if (!present(value)) return undefined;
    if (!part) return value;
    // A month has a first day, but on the 1st it is still a month: only a preset that names a day is a day.
    if (name === 'period' && typeof value === 'string' && (part !== 'day' || /^(today|yesterday|tomorrow)$/.test(value))) value = presetDays(value);
    if (name !== 'period' || !value || typeof value !== 'object') return undefined;
    const from = text(value.from), through = text(value.through || value.to);
    if (part === 'from') return from || undefined;
    if (part === 'through') return through || undefined;
    if (part === 'day') return from && from === through ? from : undefined;
    return undefined;
  }
  function scopeConfigOf(entry, scope){
    const config = {}, missing = [];
    for (const [key, path] of Object.entries(obj(entry?.scopeConfig))) { const optional = text(path).endsWith('?'), v = scopeValue(scope, text(path).replace(/\?$/, '')); if (v !== undefined) config[key] = v; else if (!optional) missing.push(text(path)); }
    return { config, missing };
  }
  /** Whether a catalog entry can draw on this dashboard: a target it takes, every scopeConfig value, and its hosts. */
  const platformFits = (entry, scope, provided, host) => arr(entry.targets).some((t) => provided.has(t))
    && !scopeConfigOf(entry, scope).missing.length && (!arr(entry.hosts).length || arr(entry.hosts).includes(text(host)));
  const platformTarget = (entry, scope) => {
    const targets = arr(entry?.targets), org = text(scope.organization), project = text(scope.project);
    if (project && (!entry || targets.includes('project'))) return { scope: 'project', organizationId: org, projectId: project };
    return { scope: 'organization', organizationId: org };
  };
  /** The catalog entry a platform_widget shows (options.widget "id@version"), once the catalog has loaded. */
  const platformEntryOf = (widget) => { const [id, version = '1'] = text(obj(widget?.options).widget).split('@'); return platformEntries().find((d) => d.id === id && String(d.version) === version) || null; };
  /** The mounted widgets by dashboard and widget id, for their menu items. */
  const platformMounted = new Map();
  const platformMountKey = (ctx, widget) => `${text(ctx?.hostId)}|${text(widget?.id || ctx?.id)}`;
  /** A value the host's context names by path ("day.statChoices"): called when it is a function. */
  const fromHost = (context, path) => {
    const parts = text(path).split('.'), name = parts.pop(), owner = parts.length ? getPath(obj(context), parts.join('.')) : obj(context), v = owner?.[name];
    return typeof v === 'function' ? v.call(owner) : v;
  };
  pool.register('platform_widget', {
    title: (L, widget) => text(platformEntryOf(widget)?.title) || L('dash_pw_title', 'Widget'), icon: 'fa-puzzle-piece',
    iconFor: (widget) => text(platformEntryOf(widget)?.icon),
    description: (L) => L('dash_pw_description', 'A form, a to-do list or another widget from the library'),
    span: 6, minSpan: 4, height: { grow: 1, min: 200 },
    settings: (widget, ctx) => {
      const provided = new Set([ALWAYS, ...Object.keys(obj(ctx?.hostScope)).filter((k) => present(obj(ctx?.hostScope)[k])), ...(present(obj(widget?.options).project_id) ? ['project'] : [])]);
      const scope = { ...obj(ctx?.hostScope), ...obj(ctx?.scope) };
      const entries = platformEntries().filter((d) => platformFits(d, scope, provided, ctx?.hostId));
      const L = ctx?.L || plainL;
      // The entry's own settings fill its config: a field's choices come from the host's context (choicesFrom names a
      // value there, [{ value | id, label }]), the entry's own `choices`, or the configSchema's enum.
      const entry = platformEntryOf(widget), schema = obj(obj(entry?.configSchema).properties);
      const own = arr(entry?.settings).filter((f) => f?.key).map((f) => {
        const enumOf = arr(obj(schema[f.key]).enum).length ? arr(obj(schema[f.key]).enum) : arr(obj(obj(schema[f.key]).items).enum);
        const choices = (f.choicesFrom ? arr(fromHost(ctx?.hostContext, f.choicesFrom)) : arr(f.choices).length ? arr(f.choices) : enumOf).map((c) => (c && typeof c === 'object' ? { value: c.value ?? c.id, label: c.label || c.title || String(c.value ?? c.id) } : { value: c, label: String(c) }));
        const label = f.labelKey ? L(f.labelKey, f.label || f.key) : (f.label || f.key);
        const key = `options.config.${f.key}`;
        return f.type === 'multi' || f.type === 'list' ? { key, type: 'list', label, choices } : f.type === 'select' ? { key, type: 'select', label, options: [{ value: '', label: '—' }, ...choices] } : { key, type: 'text', label };
      });
      return [{ key: 'title', type: 'text', label: L('dash_title', 'Title') },
        { key: 'options.widget', type: 'select', label: L('dash_pw_pick', 'Widget'), options: [{ value: '', label: '—' }, ...entries.map((d) => ({ value: `${d.id}@${d.version}`, label: d.title }))] }, ...own];
    },
    // The entry's menu items are data ({ id, label, labelKey?, icon }); running one asks the widget (its renderer's action).
    menu: (widget, ctx) => arr(platformEntryOf(widget)?.menu).filter((m) => m?.id).map((m) => ({
      icon: m.icon || 'fa-circle', label: m.labelKey ? (ctx?.L || plainL)(m.labelKey, m.label || m.id) : (m.label || m.id),
      run: (anchor) => platformMounted.get(platformMountKey(ctx, widget))?.()?.action?.(m.id, { anchor })
    })),
    unbound: (widget, ctx) => text(obj(widget?.options).widget) ? null : { icon: 'fa-puzzle-piece', title: (ctx?.L || plainL)('dash_pw_unbound_title', 'Choose a widget'), text: (ctx?.L || plainL)('dash_pw_unbound_text', 'Pick what this shows in its settings.'), action: typeof ctx?.openSettings === 'function' ? { label: (ctx?.L || plainL)('dash_scope_missing_action', 'Choose one'), icon: 'fa-sliders', run: () => ctx.openSettings() } : undefined },
    mount(host, ctx){
      let handle = null, key = '', sameRef = '', last = ctx, gone = false, size = null, entryNow = null;
      // A widget that says what its content can use and needs ({ preferred, min }, from its content alone) is sized by
      // that; one that never says keeps the kind's height.
      const onSize = (next) => {
        const value = { preferred: Math.max(0, Number(next?.preferred) || 0), min: Math.max(0, Number(next?.min) || 0) };
        if (size && size.preferred === value.preferred && size.min === value.min) return;
        size = value; last?.relayout?.();
      };
      const mountKey = platformMountKey(ctx, ctx.widget);
      platformMounted.set(mountKey, () => handle);
      const draw = (c) => {
        last = c;
        platformEntries();
        const [id, version = '1'] = text(obj(c.options).widget).split('@');
        const entry = entryNow = platformList.find((d) => d.id === id && String(d.version) === version) || null;
        // Its entry says what the scope fills in: wait for the catalog rather than mount it without (once).
        if (!entry && platformCatalog && !platformList.length) {
          if (key !== 'waiting') { key = 'waiting'; host.innerHTML = ''; placeholder(host, { icon: 'fa-hourglass', text: c.L('dash_widget_loading', 'Loading…') }); platformCatalog.then(() => { if (!gone && key === 'waiting') draw(last); }); }
          return;
        }
        const target = platformTarget(entry, obj(c.scope));
        // The scope fills what the entry maps (a day as its date); the widget's own config wins.
        const filled = scopeConfigOf(entry, { ...obj(c.hostScope), ...obj(c.scope) }), config = { ...filled.config, ...obj(obj(c.options).config) };
        const gaps = filled.missing.filter((path) => !present(config[Object.keys(obj(entry?.scopeConfig)).find((k) => obj(entry.scopeConfig)[k] === path)]));
        const widgetContext = { ...obj(c.hostContext), surface: 'dashboard', target, onSize };
        const same = JSON.stringify([id, version, target]), k = JSON.stringify([id, version, target, config, gaps]); if (k === key) return;
        // Only its configuration changed (the window moved to another day): the runtime updates it in place.
        if (handle && !gaps.length && key && sameRef === same && typeof handle.configure === 'function') {
          key = k;
          Promise.resolve(handle.configure({ ...config }, { inPlace: true, context: widgetContext })).catch(() => {});
          return;
        }
        key = k; sameRef = same; size = null;
        try { handle?.destroy?.(); } catch (_) {}
        handle = null; host.innerHTML = '';
        if (gaps.length) {
          const what = gaps.map((path) => path === 'period.day' ? c.L('dash_scope_day', 'day') : pool.scopeLabel(path.split('.')[0], c.L)).join(', ');
          placeholder(host, { icon: 'fa-link-slash', title: c.L('dash_scope_missing_title', 'Not connected yet'), text: c.L('dash_scope_missing_text', 'This widget needs a {what}.', { what }) });
          return;
        }
        if (!window.FirstMateWidgets?.mount) { placeholder(host, { icon: 'fa-triangle-exclamation', text: c.L('dash_widget_failed', 'This widget could not be shown.') }); return; }
        const el = document.createElement('div'); el.style.cssText = 'height:100%;min-height:0'; host.appendChild(el);
        // The host's own context goes with it (what the host has loaded, e.g. the schedule's day), under the dashboard's.
        handle = window.FirstMateWidgets.mount(el, { id, version, target, config: { ...config } }, widgetContext);
      };
      draw(ctx);
      return {
        update: draw,
        // A widget its entry sizes by content (sizing.mode "content") is a natural row; one that reports its size may be
        // as small as it says.
        height: () => (obj(entryNow?.sizing).mode === 'content' ? { grow: 0 } : size ? { min: 80 } : null),
        preferredHeight: () => size?.preferred || 0,
        minHeight: () => size?.min || 0,
        destroy(){ gone = true; if (platformMounted.get(mountKey)?.() === handle) platformMounted.delete(mountKey); try { handle?.destroy?.(); } catch (_) {} handle = null; host.innerHTML = ''; }
      };
    }
  });

  window.FirstMateDashboard = Object.freeze({ mount, tile, registry, pool, SCOPES: Object.freeze(SCOPES.slice()), resolveScope, scopeValue, presetDays, offers, placeholder, span, pack, resizeIn, bandOf, popover, COLS, STOPS, BANDS: Object.freeze({ stack: STACK_AT, mid: MID_AT }) });
})();

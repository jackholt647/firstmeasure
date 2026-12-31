/**
 * FMPresentationEditor — the visual editor set up for slideshows.
 *
 * A presentation is an ordinary paged DocModel (FMDocPresent's header says
 * what a slide adds: page.transition, page.steps, props.action, assemblies).
 * This is a thin host over FMVisualEditor, the same editor documents and
 * websites use. It contributes only what is specific to slides:
 *
 *   - one slide on the canvas, the others in the strip (drag to reorder),
 *     with each slide's steps as chips that preview the slide after that step;
 *   - an Animate tab beside Design: the selected element's animations, or the
 *     slide's transition, and the ordered steps;
 *   - what its Library tab offers beside widgets and visualizations: FMDocParts assemblies by preset, buttons and
 *     ready slides (the picker itself is the visual editor's, libraries/visuals/picker.js);
 *   - Design additions: slide background and size, a widget's data source,
 *     and "When clicked" for any element;
 *   - pop-ups (pages that are not slides), what a tap does, and tabs and cards
 *     that turn: FMPresentationTaps (presentation-taps.js);
 *   - present(): FMDocPresent full screen from the current slide.
 *
 * Every edit goes through the editor's command bus (page.set, node.set,
 * doc.set, node.insert), so undo and redo cover all of it.
 *
 *   const editor = FMPresentationEditor.mount(container, {
 *     document, theme, themeContext, media, catalog,
 *     scope,                    // binding data for the canvas and Present ({ org, customer, ... })
 *     sampleState, priceSample, // live state for assemblies (FMDocParts shape) and how to reprice it
 *     shell(extra),             // the editor frame's head (FirstMateEditorFrame.head().shell): name, saving, Present
 *     palette,                  // where the palette sits (FirstMateEditorFrame.palette)
 *     pickMedia,                // ({ accept, mediaKind, multiple }) => a media ref, several, or null (else media.pick)
 *     agent,                    // null, or { ask(task) }: the assistant beside the slides
 *     onChange(document)
 *   });
 *   editor.getDocument() / present() / showSlide(id) / selected() / previewStep(n) / destroy()
 */
(function (global) {
  'use strict';

  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();
  const clone = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const attr = (value) => String(value ?? '').replace(/["\\]/g, '\\$&');

  const EFFECT_GROUPS = [
    { kind: 'enter', label: 'Enter', hint: 'Hidden until its step' },
    { kind: 'exit', label: 'Exit', hint: 'Leaves on its step' },
    { kind: 'emphasis', label: 'Emphasis', hint: 'Draws the eye, stays put' }
  ];
  const EFFECT_ICONS = {
    fade_in: 'fa-circle-half-stroke', rise: 'fa-arrow-up', slide_in: 'fa-arrow-right-to-bracket', zoom_in: 'fa-expand', wipe: 'fa-bars-staggered', draw: 'fa-pen',
    fade_out: 'fa-circle-half-stroke', slide_out: 'fa-arrow-right-from-bracket', zoom_out: 'fa-compress', pulse: 'fa-heart-pulse',
    highlight: 'fa-sun', unhighlight: 'fa-sun', dim: 'fa-moon', undim: 'fa-moon'
  };
  const TRANSITION_ICONS = { none: 'fa-ban', fade: 'fa-circle-half-stroke', slide: 'fa-arrow-right', push: 'fa-angles-right', zoom: 'fa-expand', morph: 'fa-shuffle' };
  const DIRECTION_ICONS = { left: 'fa-arrow-left', right: 'fa-arrow-right', up: 'fa-arrow-up', down: 'fa-arrow-down' };
  const NODE_ICONS = { text: 'fa-font', image: 'fa-image', shape: 'fa-shapes', frame: 'fa-object-group', widget: 'fa-puzzle-piece', table: 'fa-table' };
  const PART = '#7a5af8';

  const STYLE_ID = 'fmpe-styles';
  const CSS = `
.fmpe{position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:transparent}
.fmpe .fmde-insp-panel{padding:0}
/* one slide, whole and in the middle */
.fmpe .fmde-shell-open.fmde-single-page .fmde-stage{padding:12px}.fmpe .fmde-shell-open.fmde-single-page.fmde-open-small .fmde-stage{padding:4px}.fmpe .fmde-shell-open .fmde-canvas{scrollbar-gutter:auto}
.fmpe .fmde-stage [data-part-empty]{visibility:visible!important;opacity:.35}
.fmpe .fmde-stage [data-fmpe-ghost]{opacity:.14!important;filter:grayscale(.5)}
.fmpe .fmde-stage [data-fmpe-dim]{opacity:.22!important}
.fmpe .fmde-stage [data-fmpe-hl]{filter:drop-shadow(0 0 10px var(--fm-primary,#2563eb)) drop-shadow(0 0 2px var(--fm-primary,#2563eb))}
/* strip */
.fmpe .fmwe-ch-pagecard{width:124px}
.fmpe .fmwe-ch-pagecard .label{display:flex;align-items:baseline;justify-content:center;gap:5px;padding:0 2px}
.fmpe .fmwe-ch-pagecard .label b{flex:none;font-weight:900;color:var(--fm-text-4,#98a2b3);font-variant-numeric:tabular-nums}
.fmpe .fmwe-ch-pagecard.active .label b{color:inherit}
.fmpe .fmwe-ch-pagecard .label span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.fmpe-chips{flex:none;display:flex;align-items:center;justify-content:center;gap:3px;height:18px}
.fmpe .fmpe-chip{flex:none;min-width:18px;height:16px;padding:0 4px;border:1px solid var(--fm-border,#d5dae2);border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);font:inherit;font-size:9px;font-weight:800;line-height:1;display:inline-grid;place-items:center;cursor:pointer;font-variant-numeric:tabular-nums}
.fmpe .fmpe-chip:hover{border-color:var(--fmwe-primary);color:var(--primary-readable,var(--fmwe-primary))}
.fmpe .fmpe-chip.on{border-color:var(--fmwe-primary);background:var(--fmwe-primary);color:#fff}
.fmpe .fmpe-chip.auto{border-style:dashed}
.fmpe-chip i{font-size:7px}
.fmpe-chips .dot{flex:none;width:5px;height:5px;border-radius:50%;background:var(--fm-border-strong,#d0d5dd)}
.fmpe-chips .more{font:inherit;font-size:8.5px;font-weight:800;line-height:1;color:var(--fm-text-4,#98a2b3)}
.fmpe-tmark{position:absolute;left:-13px;top:26px;z-index:3;display:grid;place-items:center;width:17px;height:17px;border:1px solid var(--fm-border,#d5dae2);border-radius:50%;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);font-size:7.5px;box-shadow:0 1px 3px rgba(16,24,40,.1)}
/* step preview banner */
.fmpe-banner{position:absolute;left:50%;top:10px;transform:translateX(-50%);z-index:30;display:flex;align-items:center;gap:10px;height:32px;padding:0 6px 0 12px;border-radius:16px;background:#101828;color:#fff;font:600 12px/1 Inter,ui-sans-serif,system-ui,sans-serif;box-shadow:0 8px 24px rgba(16,24,40,.22);white-space:nowrap}
.fmpe-banner[hidden]{display:none}
.fmpe-banner small{color:#98a2b3;font-size:11px;font-weight:600}
.fmpe-banner button{height:22px;padding:0 10px;border:0;border-radius:11px;background:rgba(255,255,255,.16);color:#fff;font:inherit;font-size:11px;font-weight:700;line-height:1;cursor:pointer}
.fmpe-banner button:hover{background:rgba(255,255,255,.26)}
/* spotlight (hovering a row, or a widget piece on the slide) */
.fmpe-spot{position:fixed;z-index:2147483160;pointer-events:none;border:1.5px solid var(--fmde-accent,#2563eb);border-radius:3px;box-shadow:0 0 0 3px color-mix(in srgb,var(--fmde-accent,#2563eb) 18%,transparent)}
.fmpe-spot[hidden]{display:none}
.fmpe-spot.part{border:1.5px dashed ${PART};box-shadow:none}
.fmpe-spot span{position:absolute;left:-1.5px;top:100%;margin-top:4px;display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 7px;border-radius:5px;background:${PART};color:#fff;font:700 10px/1 Inter,ui-sans-serif,system-ui,sans-serif;white-space:nowrap}
.fmpe-spot span:empty{display:none}
.fmpe-spot span i{font-size:8px}
.fmpe-play{position:fixed;z-index:2147483155;overflow:hidden;border-radius:4px;box-shadow:0 0 0 2px var(--fmde-accent,#2563eb)}
.fmpe-play .fmdp{min-height:0}
.fmpe-present{position:fixed;inset:0;z-index:2147483250;background:#0b0d12}
.fmpe-present-on{position:absolute;inset:0}
.fmpe-present[data-phone] .fmpe-present-on{inset:auto;left:50%;top:50%;width:min(390px,100%);height:min(844px,calc(100% - 32px));translate:-50% -50%;border-radius:34px;overflow:hidden;box-shadow:0 0 0 9px #1d222c,0 0 0 10px #3a414f}
.fmpe-present-phone{position:absolute;right:14px;top:14px;z-index:60;width:42px;height:42px;border:0;border-radius:12px;background:rgba(29,34,44,.86);color:#e7eaf0;font-size:16px;cursor:pointer;opacity:.4;transition:opacity .15s}
[data-covered]~.fmpe-present-phone{opacity:0!important;pointer-events:none}
.fmpe-present-phone:hover,.fmpe-present-phone:focus-visible,.fmpe-present[data-phone] .fmpe-present-phone{opacity:1}
@media (max-width:820px),(max-height:560px){.fmpe-present-phone{display:none}}
.fmpe-present-phone:focus-visible{outline:2.5px solid #fff;outline-offset:2px}
.fmwe-ch-pagecard[data-fmpe-kept] .stage{opacity:.35}
.fmpe .fmwe-ch-pagecard:not(.new){scroll-margin:0 62px 0 6px}
.fmpe .fmwe-ch-pagecard.new{position:sticky;right:0;z-index:5;width:58px;padding-left:14px;box-sizing:border-box;background:linear-gradient(to right,transparent,var(--fm-bg,#f0f2f5) 14px)}
.fmpe .fmwe-ch-pagecard.new .thumb{width:44px;aspect-ratio:auto}
.fmpe .fmwe-ch-pagecard.new .label{display:none}
.fmpe .fmwe-ch-pagecard{scroll-margin-inline:14px 72px}
/* In a narrower window the settings stand beside the slide, never over it: it is drawn smaller. */
.fmpe .fmde-shell-open.fmde-open-mid:not(.fmde-open-small,.fmde-insp-collapsed,.fmde-mode-preview) .fmde-canvas{margin-right:348px}
.fmpe-marks{position:absolute;left:5px;top:5px;z-index:3;display:flex;gap:3px;pointer-events:auto}
.fmpe-marks span{display:grid;place-items:center;width:19px;height:19px;border-radius:6px;background:rgba(17,24,39,.78);color:#fff;font-size:9px}
.fmpe-section{position:absolute;left:5px;bottom:5px;z-index:3;max-width:calc(100% - 10px);box-sizing:border-box;padding:0 6px;border-radius:6px;background:rgba(17,24,39,.78);font-size:10px;font-weight:700;line-height:17px;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fmpe-ask{position:fixed;z-index:2147483200;width:248px;padding:12px;border-radius:12px;border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 14px 40px rgba(16,24,40,.2);animation:fmpe-stage .16s ease both}
.fmpe-ask.is-leaving{animation:fmpe-stage-out .14s ease both}
.fmpe .fmde-field-label{white-space:normal;overflow:visible;line-height:1.25}
.fmpe-ask label{display:grid;gap:6px;font-size:12px;font-weight:700;padding-right:44px}
.fmpe-ask button{position:absolute;right:12px;top:32px;width:36px;height:36px;border:0;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);cursor:pointer}
.fmpe-ask button:focus-visible{outline:2px solid var(--primary-readable,#2563eb);outline-offset:2px}
.fmpe-ask input{width:100%;height:36px;box-sizing:border-box;padding:0 10px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);color:inherit;font:inherit;font-size:13px;font-weight:500}
.fmpe-ask input:focus{outline:2px solid var(--primary-readable,#2563eb);outline-offset:0}
.fmpe-ask p{margin:8px 0 0;font-size:11.5px;color:var(--fm-text-3,#667085)}
/* shared panel vocabulary (Animate, Interactive, Layers) */
.fmpe-pane{display:flex;flex-direction:column;gap:14px;padding:12px;color:var(--fm-text,#111827);font-size:12.5px}
.fmpe-pane h4{margin:0;display:flex;align-items:center;gap:6px;font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--fm-text-3,#6b7280)}
.fmpe-pane h4 em{margin-left:auto;font-style:normal;font-weight:700;letter-spacing:0;text-transform:none;color:var(--fm-text-4,#98a2b3)}
.fmpe-block{display:flex;flex-direction:column;gap:8px}
.fmpe-target{display:flex;align-items:center;gap:8px;min-height:36px;padding:0 10px;border-radius:9px;background:var(--fm-surface-3,#f4f5f8);font-weight:700}
.fmpe-target i{color:var(--primary-readable,var(--fmde-accent));font-size:12px}
.fmpe-target span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmpe-target small{flex:none;color:var(--fm-text-3,#6b7280);font-weight:600;font-size:11px}
.fmpe-hint{margin:0;color:var(--fm-text-3,#6b7280);font-size:11.5px;line-height:1.45}
.fmpe-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
.fmpe .fmpe-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;min-height:56px;padding:8px 4px 7px;border:1px solid var(--fm-border,rgba(17,24,39,.1));border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#374151);font:inherit;font-size:11px;font-weight:600;line-height:1.15;text-align:center;cursor:pointer;transition:border-color .12s ease,color .12s ease,background .12s ease}
.fmpe-tile i{font-size:14px;color:var(--fm-text-3,#6b7280)}
.fmpe .fmpe-tile:hover{border-color:var(--fmde-accent);color:var(--primary-readable,var(--fmde-accent))}
.fmpe .fmpe-tile:hover i,.fmpe .fmpe-tile.on i{color:var(--primary-readable,var(--fmde-accent))}
.fmpe .fmpe-tile.on{border-color:var(--fmde-accent);background:var(--fmde-accent-soft);color:var(--primary-readable,var(--fmde-accent));box-shadow:0 0 0 1px var(--fmde-accent)}
.fmpe .fmpe-tile[data-kind=exit] i{transform:scaleX(-1)}
.fmpe-seg{display:flex;padding:2px;border-radius:8px;background:var(--fm-surface-3,#eef0f3)}
.fmpe-seg button{flex:1;min-width:0;height:26px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--fm-text-2,#4b5563);font:inherit;font-size:11.5px;font-weight:600;line-height:1;cursor:pointer;white-space:nowrap}
.fmpe-seg button.on{background:var(--fm-surface,#fff);color:var(--fm-text,#111827);box-shadow:0 1px 2px rgba(16,24,40,.14)}
.fmpe-seg button:disabled{opacity:.45;cursor:default}
.fmpe-row{display:flex;align-items:center;gap:8px;min-height:28px}
.fmpe-row>label{flex:0 0 78px;color:var(--fm-text-3,#6b7280);font-weight:600;font-size:12px}
.fmpe-row>.fmpe-seg,.fmpe-row>select,.fmpe-row>.fmpe-num{flex:1;min-width:0}
.fmpe-pane select,.fmpe-pane input[type=text],.fmpe-pane input[type=number]{width:100%;height:28px;padding:0 8px;border:1px solid var(--fm-border,rgba(17,24,39,.12));border-radius:6px;background:var(--fm-surface,#fff);color:var(--fm-text,#111827);font:inherit;font-size:12.5px}
.fmpe-pane select:focus,.fmpe-pane input:focus{outline:none;border-color:var(--fmde-accent);box-shadow:0 0 0 2px var(--fmde-accent-soft)}
.fmpe-num{position:relative;display:flex}
.fmpe-num input{padding-right:26px!important}
.fmpe-num::after{content:attr(data-unit);position:absolute;right:8px;top:50%;transform:translateY(-50%);color:var(--fm-text-4,#98a2b3);font-size:11px;pointer-events:none}
.fmpe-pair{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.fmpe-pair>div{display:flex;flex-direction:column;gap:4px}
.fmpe-pair label{color:var(--fm-text-3,#6b7280);font-weight:600;font-size:11px}
.fmpe-ibtn{flex:none;display:grid;place-items:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--fm-text-3,#6b7280);font-size:11px;cursor:pointer}
.fmpe-ibtn:hover{background:var(--fm-hover,rgba(17,24,39,.06));color:var(--fm-text,#111827)}
.fmpe-ibtn.danger:hover{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
.fmpe-ibtn.play{color:var(--primary-readable,var(--fmde-accent))}
.fmpe-ibtn.play:hover{background:var(--fmde-accent-soft);color:var(--primary-readable,var(--fmde-accent))}
.fmpe-card{display:flex;flex-direction:column;gap:8px;padding:9px;border:1px solid var(--fm-border,rgba(17,24,39,.1));border-radius:10px;background:var(--fm-surface,#fff)}
.fmpe-card.mine{border-color:color-mix(in srgb,var(--fmde-accent) 45%,transparent)}
.fmpe-card.dragover{box-shadow:0 -2px 0 var(--fmde-accent)}
.fmpe-card.on{border-color:var(--fmde-accent);box-shadow:0 0 0 1px var(--fmde-accent)}
.fmpe-card-head{display:flex;align-items:center;gap:6px}
.fmpe-card-head .grip{flex:none;width:12px;color:var(--fm-text-4,#c0c6cf);font-size:10px;cursor:grab;text-align:center}
.fmpe-card-head .num{flex:none;display:grid;place-items:center;min-width:20px;height:20px;padding:0 5px;border:0;border-radius:10px;background:var(--fm-surface-3,#eef0f3);color:var(--fm-text-2,#374151);font:inherit;font-size:10.5px;font-weight:800;line-height:1;cursor:pointer;font-variant-numeric:tabular-nums}
.fmpe-card.on .num{background:var(--fmde-accent);color:var(--fmde-on-accent,#fff)}
.fmpe-card-head input[type=text]{flex:1;min-width:0;height:26px;border-color:transparent;background:transparent;padding:0 6px;font-weight:700}
.fmpe-card-head input[type=text]:hover{border-color:var(--fm-border,rgba(17,24,39,.12))}
.fmpe-card-head strong{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px}
.fmpe-acts{display:flex;flex-direction:column;gap:1px;margin:0 -3px}
.fmpe-act{display:flex;align-items:center;gap:7px;min-height:26px;padding:0 3px 0 6px;border-radius:6px;cursor:pointer}
.fmpe-act:hover{background:var(--fm-hover,rgba(17,24,39,.05))}
.fmpe-act.sel{background:var(--fmde-accent-soft)}
.fmpe-act>i{flex:none;width:12px;text-align:center;color:var(--fm-text-4,#98a2b3);font-size:10px}
.fmpe-act span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.fmpe-act small{flex:none;color:var(--fm-text-3,#6b7280);font-size:11px}
.fmpe-act .fmpe-ibtn{width:22px;height:22px;visibility:hidden}
.fmpe-act:hover .fmpe-ibtn{visibility:visible}
.fmpe-check{display:flex;align-items:center;gap:8px;color:var(--fm-text-2,#4b5563);font-size:12px;font-weight:600;cursor:pointer}
.fmpe-switch{flex:none;position:relative;width:30px;height:17px;padding:0;border:0;border-radius:9px;background:var(--fm-border-strong,rgba(17,24,39,.2));cursor:pointer;transition:background .15s ease}
.fmpe-switch::after{content:'';position:absolute;left:2px;top:2px;width:13px;height:13px;border-radius:50%;background:var(--fm-surface,#fff);box-shadow:0 1px 2px rgba(15,23,42,.3);transition:left .15s ease}
.fmpe-switch.on{background:var(--fmde-accent)}
.fmpe-switch.on::after{left:15px}
.fmpe-empty{padding:14px 12px;border:1px dashed var(--fm-border-strong,rgba(17,24,39,.16));border-radius:10px;color:var(--fm-text-3,#6b7280);font-size:12px;line-height:1.45;text-align:center}
.fmpe .fmpe-link{align-self:flex-start;padding:0;border:0;background:transparent;color:var(--primary-readable,var(--fmde-accent));font:inherit;font-size:12px;font-weight:700;line-height:1.3;cursor:pointer}
.fmpe .fmpe-link:hover{text-decoration:underline}
.fmpe-rule{height:1px;margin:0 -12px;background:var(--fm-hover,rgba(17,24,39,.07))}
/* Design additions */
.fmpe-widgetbox{display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid color-mix(in srgb,${PART} 32%,transparent);border-radius:10px;background:color-mix(in srgb,${PART} 5%,var(--fm-surface,#fff))}
.fmpe-widgetbox-head{display:flex;align-items:center;gap:8px;font-weight:800;font-size:13px}
.fmpe-widgetbox-head i{color:var(--fmpe-part,${PART})}
.fmpe-widgetbox-head>span:not(.fmpe-badge){flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmpe-badge{flex:none;display:inline-flex;align-items:center;gap:4px;height:18px;padding:0 7px;border-radius:9px;background:${PART};color:#fff;font:inherit;font-size:10px;font-weight:700;line-height:1;white-space:nowrap}
.fmpe-badge.soft{background:color-mix(in srgb,${PART} 14%,var(--fm-surface,#fff));color:var(--fmpe-part,${PART})}
.fmpe-badge.warn{background:var(--fm-warning-soft,#fef0c7);color:var(--fm-warning,#93370d)}
.fmpe-badge i{font-size:8px}
.fmpe-widgetbox p{margin:0;color:var(--fm-text-2,#4b5563);font-size:11.5px;line-height:1.45}
.fmpe-sizeseg{display:flex;gap:6px;flex:1}
.fmpe-sizeseg button{flex:1;display:flex;flex-direction:column;align-items:center;gap:5px;padding:8px 4px 6px;border:1px solid var(--fm-border,rgba(17,24,39,.12));border-radius:8px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#4b5563);font:inherit;font-size:11px;font-weight:600;line-height:1;cursor:pointer}
.fmpe-sizeseg button i{display:block;height:18px;border:1.5px solid currentColor;border-radius:2px}
.fmpe-sizeseg button.on{border-color:var(--fmde-accent);color:var(--primary-readable,var(--fmde-accent));background:var(--fmde-accent-soft)}
.fmpe-rail{display:flex;flex-direction:column;gap:16px}
.fmpe-btnsample{display:inline-grid;place-items:center;height:30px;padding:0 20px;border-radius:15px;font:700 11.5px/1 Inter,ui-sans-serif,system-ui,sans-serif}
.fmpe-btnsample.primary{background:var(--fm-primary,var(--fmde-accent,#2563eb));color:#fff;box-shadow:0 6px 14px rgba(16,24,40,.16)}
.fmpe-btnsample.plain{background:#fff;color:#101828;border:1px solid #e4e7ec}
/* Layers rail tab */
.fmpe-layers{display:flex;flex-direction:column;gap:1px}
.fmpe .fmpe-layer{display:flex;align-items:center;gap:8px;min-height:30px;padding:0 6px 0 8px;border:0;border-radius:7px;background:transparent;color:var(--fm-text-2,#344054);font:inherit;font-size:12px;font-weight:600;line-height:1;text-align:left;cursor:pointer}
.fmpe .fmpe-layer:hover{background:var(--fm-surface-3,#f4f5f8)}
.fmpe .fmpe-layer.sel{background:var(--fmwe-tint);color:var(--primary-readable,var(--fmwe-primary))}
.fmpe-layer>i{flex:none;width:14px;text-align:center;color:var(--fm-text-4,#98a2b3);font-size:11px}
.fmpe .fmpe-layer.sel>i{color:inherit}
.fmpe-layer>span:not(.fmpe-badge):not(.mark){flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmpe .fmpe-layer.off>span:not(.fmpe-badge):not(.mark){opacity:.45;text-decoration:line-through}
.fmpe-layer .mark{flex:none;color:var(--fm-text-4,#98a2b3);font-size:9.5px}
html[data-fm-theme="dark"] .fmpe{--fmpe-part:#b8a7ff}
.fmpe :is(.fmpe-tile,.fmpe-chip,.fmpe-ibtn,.fmpe-layer,.fmpe-seg button,.fmpe-sizeseg button):focus-visible{outline:2px solid var(--primary-readable,var(--fmde-accent,#2563eb));outline-offset:1px}
.fmpe-banner:not([hidden]){animation:fmpe-in .2s cubic-bezier(.2,.8,.25,1)}@keyframes fmpe-in{from{opacity:0;transform:translate(-50%,-6px)}}
.fmpe-present{animation:fmpe-stage .24s ease both}.fmpe-present.is-leaving{animation:fmpe-stage-out .18s ease both}@keyframes fmpe-stage{from{opacity:0;transform:scale(.985)}}@keyframes fmpe-stage-out{to{opacity:0;transform:scale(.985)}}
@media (prefers-reduced-motion:reduce){.fmpe-banner:not([hidden]),.fmpe-present,.fmpe-present.is-leaving,.fmpe-ask,.fmpe-ask.is-leaving{animation:none}.fmpe *{transition:none!important}}
`;
  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  /** A blank deck: one 16:9 slide with a white background. */
  function blankDocument() {
    const M = global.FMDocModel;
    const doc = M.createDocument({ kind: 'document' });
    doc.settings.paper = { size: 'slide' };
    doc.metadata = Object.assign({}, doc.metadata, { presentation: { version: 1 } });
    doc.assemblies = {};
    doc.pages = [blankSlide(doc, 'Slide 1')];
    return doc;
  }
  function backgroundNode(doc, color, size) {
    const M = global.FMDocModel;
    const paper = size ? { w_pt: size.w, h_pt: size.h } : M.paperDimensions(doc);
    return M.createNode('shape', { name: 'Background', frame: { x: 0, y: 0, w: paper.w_pt, h: paper.h_pt, layout: 'absolute', z: 0 }, style: { fill: { type: 'solid', color } }, props: { shape: 'rect', corner_radius: 0 }, locks: { move: true, rotate: true } });
  }
  function blankSlide(doc, name) {
    return global.FMDocModel.createPage('custom', { name, children: [backgroundNode(doc, '#ffffff')] });
  }
  /** The name a person gave a slide; "Slide 3" is only where it once stood. */
  const ownName = (page) => (/^Slide \d+$/.test(text(obj(page).name)) ? '' : text(obj(page).name));
  /** Words that would be lost on a new background change with it: { type: 'node.set' } for each. Words on a card or a picture stay as they are. */
  function inkCommands(doc, page, before, after) {
    const M = global.FMDocModel, dark = (color) => M.readableOn(color) === '#ffffff';
    if (!/^(#|rgb)/i.test(text(after)) || dark(after) === dark(text(before) || '#ffffff')) return [];
    const ground = slideBackground(doc, page), out = [], box = (node) => obj(node.frame), kids = arr(page.children);
    const filled = kids.filter((node) => node !== ground && (node.type === 'image' || node.type === 'widget' || obj(obj(node.style).fill).color || obj(obj(node.style).fill).type === 'image'));
    const covered = (node) => { const f = box(node), x = (Number(f.x) || 0) + (Number(f.w) || 0) / 2, y = (Number(f.y) || 0) + Math.min(20, (Number(f.h) || 0) / 2); return filled.some((other) => { const b = box(other); return x >= b.x && x <= b.x + (Number(b.w) || 0) && y >= b.y && y <= b.y + (Number(b.h) || 0); }); };
    // Quiet words stay quieter than the others.
    const turn = (color, base) => { const now = text(color) || base; if (now && !/^(#|rgb|var\(--fm-(text|color-text|muted))/i.test(now)) return null; if (/^(#|rgb)/i.test(now) && dark(now) !== dark(after)) return null; const quiet = /muted/.test(now) || (/^#/.test(now) && !/^#(0|1|2|f)/i.test(now)); return dark(after) ? (quiet ? '#c9d1dc' : '#ffffff') : (quiet ? '#475467' : '#111827'); };
    kids.filter((node) => node.type === 'text' && !covered(node)).forEach((node) => {
      const base = text(obj(obj(node.style).font).color), own = turn(base, dark(after) ? '#111827' : '#ffffff');
      if (own) out.push({ type: 'node.set', node_id: node.id, prop: 'style.font', value: { ...obj(obj(node.style).font), color: own } });
      let changed = false; const blocks = arr(obj(node.props).blocks).map((block) => ({ ...block, ...(arr(block.runs).length ? { runs: block.runs.map((run) => { const next = text(run.color) && turn(run.color); if (!next) return run; changed = true; return { ...run, color: next }; }) } : {}) }));
      if (changed) out.push({ type: 'node.set', node_id: node.id, prop: 'props.blocks', value: blocks });
    });
    return out;
  }
  /** A slide's background is a full-bleed rectangle named "Background", first on the page. */
  function slideBackground(doc, page) {
    const paper = global.FMDocModel.pagePaper(doc, page);
    return arr(obj(page).children).find((node) => node.type === 'shape' && node.name === 'Background' && Number(obj(node.frame).w) >= paper.w_pt - 1) || null;
  }
  /** Backgrounds stay put: a drag on the empty part of a slide must not slide its background away. */
  function pinBackgrounds(doc) {
    arr(doc.pages).forEach((page) => {
      const node = slideBackground(doc, page);
      if (node && !obj(node.locks).move) node.locks = Object.assign({}, obj(node.locks), { move: true, rotate: true });
    });
    return doc;
  }
  /** A rounded button with a label and a click action, like the ones a deck template uses. */
  function buttonNode(label, action, primary, frame) {
    const M = global.FMDocModel;
    const w = frame.w, h = 40;
    return M.createNode('frame', {
      name: label + ' button', frame: { x: frame.x, y: frame.y, w, h, layout: 'absolute', z: frame.z || 1 },
      style: Object.assign({ fill: { type: 'solid', color: primary ? 'var(--fm-primary)' : '#ffffff' }, corner_radius: 20 }, primary ? { shadow: { x: 0, y: 6, blur: 16, color: 'rgba(16,24,40,.18)' } } : { stroke: { color: '#e4e7ec', width_pt: 1 } }),
      props: { background: null, clip: false, overflow: 'visible', fmde_group: true, action },
      children: [M.createNode('text', { name: 'Label', frame: { x: 0, y: 12, w, h: 18, layout: 'absolute' }, props: { valign: 'top', line_height: 1.3, blocks: [{ id: M.generateId('blk'), type: 'paragraph', align: 'center', runs: [{ text: label, size_pt: 11.5, weight: 700, color: primary ? '#ffffff' : '#101828' }] }] } })]
    });
  }

  /**
   * A stand-in live state for a deck's widgets when the host has none: three
   * options for every selection the deck names, three add-ons, and totals.
   */
  function sampleState(doc) {
    const groups = new Set();
    Object.values(obj(obj(doc).assemblies)).forEach((entry) => {
      const source = obj(entry).config ? obj(entry).config.source : null;
      if (obj(source).kind === 'group' && text(source.id)) groups.add(text(source.id));
      if (typeof source === 'string' && source.startsWith('group:') && source.slice(6)) groups.add(source.slice(6));
    });
    const title = (id) => { const words = id.split(':').pop().replace(/[_-]+/g, ' ').trim(); return words.charAt(0).toUpperCase() + words.slice(1); };
    const option = (id, name, cents, shade, selected) => ({ id, title: name, description: 'A short description of this option.', swatch: `linear-gradient(135deg,${shade[0]},${shade[1]})`, price_cents: cents, selected: !!selected });
    const shades = [['#cfd6de', '#9aa7b5'], ['#aab8c7', '#6f8094'], ['#7d8b9a', '#465a75']];
    return priceSample({
      groups: Array.from(groups).map((id) => ({ id, title: title(id), options: ['A', 'B', 'C'].map((letter, index) => option(`${id}_${letter.toLowerCase()}`, `Option ${letter}`, 240000 + index * 60000, shades[index], index === 1)) })),
      addons: ['A', 'B', 'C'].map((letter, index) => option(`addon_${letter.toLowerCase()}`, `Add-on ${letter}`, 60000 + index * 30000, shades[index], false)),
      base_cents: 400000, totals: {}
    });
  }
  /** Totals for a sample state from what is chosen in it. */
  function priceSample(state) {
    const chosen = arr(obj(state).groups).reduce((sum, group) => sum + (Number(obj(arr(group.options).find((entry) => entry.selected)).price_cents) || 0), 0);
    const extras = arr(obj(state).addons).filter((entry) => entry.selected).reduce((sum, entry) => sum + (Number(entry.price_cents) || 0), 0);
    const total = (Number(obj(state).base_cents) || 0) + chosen + extras;
    const deposit = Math.round(total * 0.3 / 100) * 100;
    state.totals = { subtotal_cents: total, tax_cents: 0, total_cents: total, deposit_cents: deposit, balance_cents: total - deposit };
    return state;
  }

  function mount(container, options) {
    if (!container) throw new Error('FMPresentationEditor.mount: container required');
    const M = global.FMDocModel;
    const Present = global.FMDocPresent;
    const Parts = () => global.FMDocParts || null;
    if (!M || !Present || !global.FMVisualEditor) throw new Error('FMPresentationEditor needs FMDocModel, FMDocPresent and FMVisualEditor');
    ensureStyles();
    const opts = obj(options);
    const roofing = opts.sampleState ? null : (global.FMRoofingPresentation || null);
    const sample = opts.sampleState ? clone(opts.sampleState) : (roofing ? roofing.priceSample(roofing.sampleState(text(obj(obj(obj(opts.document).metadata).presentation).deck))) : sampleState(opts.document));
    const price = typeof opts.priceSample === 'function' ? opts.priceSample : (roofing ? roofing.priceSample : (opts.sampleState ? null : priceSample));

    const root = document.createElement('div');
    root.className = 'fmpe';
    container.appendChild(root);
    const spot = document.createElement('div');
    spot.className = 'fmpe-spot';
    spot.hidden = true;
    spot.innerHTML = '<span></span>';
    root.appendChild(spot);

    let visual = null;
    let destroyed = false;
    let stepPreview = null;      // number of steps played in the canvas preview, or null for "everything"
    let addTo = 'new';           // where a new animation goes: 'new' | 'last'
    const sampleOn = true;        // widgets on the canvas show the sample state, as they will when presenting
    let animHost = null;
    let railHost = null;         // { kind: 'layers', host }
    let playing = null;
    let player = null;
    let canvasParts = null;
    let queued = false;
    let banner = null;
    let ask = null;              // what the banner says while something is being pointed at: { words, label, run }

    // ------------------------------------------------------------ document
    const getDoc = () => (visual ? visual.getDocument() : clone(obj(opts.document)));
    const pagesOf = (doc) => arr(obj(doc).pages);
    const currentId = () => (visual && visual.currentPage ? visual.currentPage() : '') || text(obj(pagesOf(opts.document)[0]).id);
    const currentPage = (doc) => pagesOf(doc).find((page) => page.id === currentId()) || pagesOf(doc)[0] || null;
    /** The slides in order; pop-ups are pages too, and never counted. */
    const slidesOf = (doc) => global.FMPresentActions.slides(doc);
    const pageIndex = (doc, id) => Math.max(0, slidesOf(doc).findIndex((page) => page.id === (id || taps.slideId(doc))));
    const nodeName = (node) => {
      if (text(obj(node).name)) return text(node.name);
      if (obj(node).type === 'text') {
        const value = arr(obj(arr(obj(node.props).blocks)[0]).runs).map((run) => run.text || '').join('').trim();
        if (value) return value.slice(0, 28);
      }
      return { text: 'Text', image: 'Image', shape: 'Shape', frame: 'Group', widget: 'Widget' }[obj(node).type] || 'Element';
    };
    const findNode = (doc, id) => obj(M.findNode(doc, id)).node || null;
    const toast = (message, ok) => {
      if (typeof obj(opts.chrome).toast === 'function') obj(opts.chrome).toast(message, ok !== false);
      else if (global.Portal && global.Portal.ui && global.Portal.ui.showToast) global.Portal.ui.showToast('Presentation', message, ok !== false);
    };
    const resolved = (doc) => {
      if (!opts.scope) return doc;
      try { const out = M.resolveBindings(doc, opts.scope); return out.document || out; } catch (e) { return doc; }
    };
    const apply = (commands, label) => {
      const list = arr(commands).filter(Boolean);
      if (!list.length || !visual) return { ok: true };
      const result = list.length === 1 ? visual.apply(list[0]) : visual.applyBatch(list, label || 'presentation');
      if (obj(result).ok === false && /^locked:slide/.test(text(result.reason))) toast('That slide is locked. Unlock it first.', false);
      return result;
    };
    const icon = (name) => `<i class="fas ${esc(name)}" aria-hidden="true"></i>`;
    const taps = global.FMPresentationTaps.create({
      M, opts, holder: root, visual: () => visual, current: () => currentId(), page: () => pageEl(), getDoc, getDocCached: () => getDocCached(), apply, toast, esc, icon, nodeName, findNode, inkCommands, slideBackground,
      background: backgroundNode, copyOf: (doc, page) => copyOf(doc, page), frame: () => global.FirstMateEditorFrame,
      pickMedia: async (what) => { const pick = opts.pickMedia || obj(opts.media).pick; if (typeof pick !== 'function') { toast('There is no media library here.', false); return null; } try { return await pick(what); } catch (e) { return null; } },
      banner(words, label, run) { ask = words ? { words, label, run } : null; drawBanner(); }
    });

    // --------------------------------------------------------------- steps
    /** The slide's steps as the player reads them, safe to edit and write back. */
    const stepsOf = (page) => clone(Present.pageSteps(page));
    const writeSteps = (page, steps) => apply([{ type: 'page.set', page_id: page.id, prop: 'steps', value: steps.filter((step) => arr(step.actions).length) }]);
    const effect = (id) => Present.EFFECTS.find((entry) => entry.id === id) || null;
    const effectGroup = (entry) => (entry.kind === 'state' ? 'emphasis' : entry.kind);
    const stepLabel = (step, index) => text(step.name) || `Step ${index + 1}`;

    function setStepPreview(count) {
      stepPreview = count === null || count === undefined || count === stepPreview ? null : Number(count);
      decorateCanvas();
      syncChips();
      renderAnimate();
    }

    // ------------------------------------------------------------- canvas
    const stageEl = () => (visual ? visual.root.querySelector('.fmde-stage') : null);
    const pageEl = () => { const stage = stageEl(); return stage ? stage.querySelector('.fmdoc-page[data-fmde-current]') : null; };
    const nodeEl = (id) => { const host = pageEl(); return host ? host.querySelector(`[data-node-id="${attr(id)}"]`) : null; };

    function drawBanner(page, steps) {
      if (!banner) return;
      banner.hidden = !ask && stepPreview === null;
      if (ask) banner.innerHTML = `<span>${esc(ask.words)}</span><button type="button" data-fmpe-banner-done>${esc(ask.label)}</button>`;
      else if (stepPreview !== null) {
        const list = steps || Present.pageSteps(page || currentPage(getDoc()));
        const label = stepPreview === 0 ? 'Before any step' : `After step ${stepPreview}${text(obj(list[stepPreview - 1]).name) ? ' \u00b7 ' + esc(list[stepPreview - 1].name) : ''}`;
        banner.innerHTML = `<span>${label}</span><button type="button" data-fmpe-preview-off>Show everything</button>`;
      }
    }
    /** What sticks out of the slide ends at its edge, as it does when shown. An element that is selected is seen whole. */
    function trimEdges() {
      const host = pageEl(), doc = getDoc(), page = host && !destroyed && currentPage(doc); if (!page) return;
      const chosen = visual.selection(), size = M.pagePaper(doc, page);
      for (const node of arr(page.children)) {
        const el = host.querySelector(`[data-node-id="${attr(node.id)}"]`), box = obj(node.frame), out = [-box.y, box.x + box.w - size.w_pt, box.y + box.h - size.h_pt, -box.x]; if (!el) continue;
        const cut = out.some((far) => far > .5) && !chosen.includes(node.id) && !box.rotation && !obj(node.props).rotation ? `inset(${out.map((far, side) => (far > .5 ? `${(far / (side % 2 ? box.w : box.h) * 100).toFixed(2)}%` : '-400px')).join(' ')})` : '';
        if (el.style.clipPath !== cut) el.style.clipPath = cut;
      }
    }
    /** After every canvas render: sample data in the widgets, then the step preview's ghosts. */
    function decorateCanvas() {
      const host = pageEl();
      if (!host || destroyed) return;
      const doc = getDoc();
      if (canvasParts) { try { canvasParts.destroy(); } catch (e) { /* gone with its DOM */ } canvasParts = null; }
      if (sampleOn && sample && Parts() && Object.keys(obj(doc.assemblies)).length) {
        try { canvasParts = Parts().attach(host, { document: doc, state: sample, readonly: true }); } catch (e) { canvasParts = null; }
      }
      host.querySelectorAll('[data-fmpe-ghost],[data-fmpe-dim],[data-fmpe-hl]').forEach((el) => { el.removeAttribute('data-fmpe-ghost'); el.removeAttribute('data-fmpe-dim'); el.removeAttribute('data-fmpe-hl'); });
      const page = currentPage(doc);
      const steps = page ? Present.pageSteps(page) : [];
      if (stepPreview !== null && stepPreview > steps.length) stepPreview = null;
      drawBanner(page, steps);
      taps.decorate(); trimEdges();
      if (stepPreview === null || !page) return;
      for (const [id, value] of Object.entries(Present.stateAtStep(page, stepPreview))) {
        const el = host.querySelector(`[data-node-id="${attr(id)}"]`);
        if (!el) continue;
        el.toggleAttribute('data-fmpe-ghost', !value.visible);
        el.toggleAttribute('data-fmpe-dim', value.visible && value.dim);
        el.toggleAttribute('data-fmpe-hl', value.visible && value.highlight);
      }
    }

    function spotlight(el, label, part) {
      const rect = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || !rect.width) { spot.hidden = true; return; }
      spot.hidden = false;
      spot.classList.toggle('part', !!part);
      spot.style.left = rect.left + 'px'; spot.style.top = rect.top + 'px';
      spot.style.width = rect.width + 'px'; spot.style.height = rect.height + 'px';
      spot.firstChild.innerHTML = label || '';
    }
    const partLabel = (doc, node) => {
      const part = M.nodePart(node);
      if (!part) return null;
      const entry = obj(obj(doc.assemblies)[part.assembly]);
      const type = Parts() && Parts().get ? Parts().get(entry.type) : null;
      return { part, entry, type, label: text(obj(obj(type).roles)[part.role]) || part.role.replace(/[._]+/g, ' '), required: !!M.partRemovalBlock(doc, [node.id]) };
    };
    /** Pieces of a widget announce themselves under the pointer, before they are selected. */
    let hoverFrame = 0;
    let hoverDoc = null;
    function onCanvasMove(event) {
      if (event.buttons || hoverFrame) return;
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        const host = pageEl();
        if (!host || playing) { spot.hidden = true; return; }
        const el = document.elementsFromPoint(event.clientX, event.clientY).find((entry) => host.contains(entry) && entry.closest('[data-part-assembly]'));
        const partEl = el ? el.closest('[data-part-assembly]') : null;
        const id = partEl ? partEl.getAttribute('data-node-id') : '';
        if (!id || visual.selection().includes(id)) { spot.hidden = true; return; }
        hoverDoc = hoverDoc || getDoc();
        const info = partLabel(hoverDoc, findNode(hoverDoc, id) || {});
        if (!info) { spot.hidden = true; return; }
        spotlight(partEl, (info.required ? icon('fa-lock') : '') + esc(info.label + (info.required ? ' \u00b7 required' : '')), true);
      });
    }

    // ---------------------------------------------------------- playback
    function stopPlaying() {
      if (!playing) return;
      clearTimeout(playing.timer);
      try { playing.player.destroy(); } catch (e) { /* already gone */ }
      playing.layer.remove();
      playing = null;
    }
    /** Play something in place, over the slide: the real player on a cut-down copy of the deck. */
    function playInPlace(build) {
      stopPlaying();
      const host = pageEl();
      if (!host) return;
      const rect = host.getBoundingClientRect();
      const doc = getDoc();
      const plan = build(doc);
      if (!plan) return;
      const layer = document.createElement('div');
      layer.className = 'fmpe-play';
      layer.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
      root.appendChild(layer);
      spot.hidden = true;
      const deck = Object.assign({}, doc, { pages: plan.pages });
      const instance = Present.mount(layer, {
        orgId: orgId(),
        document: resolved(deck), theme: opts.theme, themeContext: opts.themeContext, mediaUrl: obj(opts.media).url,
        controls: false, autofocus: false, start: plan.start, live: sample ? { state: clone(sample), readonly: true } : undefined
      });
      playing = { layer, player: instance, timer: 0 };
      const mine = playing;
      Promise.resolve(instance.ready()).then(() => {
        if (playing !== mine) return;
        mine.timer = setTimeout(() => {
          if (playing !== mine) return;
          instance.next();
          mine.timer = setTimeout(() => { if (playing === mine) stopPlaying(); }, plan.ms + 700);
        }, 160);
      });
    }
    const manual = (steps) => steps.map((step) => Object.assign({}, step, { auto: false }));
    function playStep(index) {
      playInPlace((doc) => {
        const page = currentPage(doc);
        const steps = page ? stepsOf(page) : [];
        if (!steps[index]) return null;
        const ms = Math.max(0, ...steps[index].actions.map((action) => (Number(action.duration_ms) || 500) + (Number(action.delay_ms) || 0)));
        return { pages: [Object.assign({}, page, { steps: manual(steps.slice(0, index + 1)), transition: null })], start: { page: 0, step: index }, ms };
      });
    }
    function playTransition() {
      playInPlace((doc) => {
        const page = currentPage(doc);
        const index = pageIndex(doc);
        if (!page || taps.isPopup(page)) return null;
        if (index === 0) { toast('The first slide has nothing to arrive from. Its transition plays when you loop back to it.', true); return null; }
        const before = slidesOf(doc)[index - 1];
        const steps = manual(stepsOf(before));
        return { pages: [Object.assign({}, before, { steps }), Object.assign({}, page, { steps: [] })], start: { page: 0, step: steps.length }, ms: Present.pageTransition(page).duration_ms };
      });
    }

    const orgId = () => text(obj(opts.chrome).orgId) || text(global.Portal?.cfg?.userOrgId) || text(global.__APP?.userOrgId);
    function present() {
      if (player) return;
      stopPlaying(); taps.stopPicking(); taps.stopEditing(true);
      const doc = getDoc(), inPopup = taps.isPopup(currentPage(doc)) ? currentId() : '';
      const overlay = document.createElement('div');
      overlay.className = 'fmpe-present';
      overlay.setAttribute('data-fmpe-present', '');
      document.body.appendChild(overlay);
      // The same slides on a phone: the player lays them out by the room it is given (GP-808).
      const place = document.createElement('div');
      place.className = 'fmpe-present-on';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'fmpe-present-phone';
      const onPhone = (on) => {
        overlay.toggleAttribute('data-phone', on);
        toggle.setAttribute('aria-pressed', String(on));
        toggle.title = on ? 'Show it full screen' : 'Show it on a phone';
        toggle.setAttribute('aria-label', toggle.title);
        toggle.innerHTML = icon(on ? 'fa-desktop' : 'fa-mobile-screen-button');
      };
      onPhone(false);
      toggle.addEventListener('click', () => {
        onPhone(!overlay.hasAttribute('data-phone'));
        if (!global.matchMedia?.('(prefers-reduced-motion: reduce)').matches) place.animate?.([{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
        player?.instance.element.focus({ preventScroll: true });
      });
      overlay.append(place, toggle);
      let wentFull = false, put = 0;
      // Some browsers send the page the same Esc that leaves the full screen: what it put away was its use.
      overlay.addEventListener('keydown', (event) => { if (event.key === 'Escape' && player?.instance.over()) put = Date.now(); }, true);
      const close = () => {
        if (!player) return;
        const at = player.instance.position();
        document.removeEventListener('fullscreenchange', onFull);
        try { player.instance.destroy(); } catch (e) { /* already gone */ }
        if (document.fullscreenElement === overlay) document.exitFullscreen?.().catch(() => {});
        overlay.classList.add('is-leaving');
        setTimeout(() => overlay.remove(), 180);
        player = null;
        // Back in the editor on the slide that was showing.
        const page = at.page_id && M.findPage(getDoc(), at.page_id) ? { id: at.page_id } : null, here = inPopup && inPopup === currentId() ? global.FMPresentActions.owners(getDoc()).get(inPopup) : currentId();
        if (page && page.id !== here) visual.showPage(page.id);
        visual.root.querySelector('.fmde-root')?.focus({ preventScroll: true });
      };
      // Esc leaves the full screen: with a pop-up open it only puts that away. A video's own full screen is not ours to close.
      const onFull = () => {
        if (document.fullscreenElement === overlay) { wentFull = true; return; }
        if (!wentFull || document.fullscreenElement) return;
        if (Date.now() - put < 700 || instance.dismiss()) wentFull = false; else close();
      };
      const instance = Present.mount(place, {
        orgId: orgId(), // what a widget needs to read its own data: nobody filled these slides on the server
        document: resolved(doc), theme: opts.theme, themeContext: opts.themeContext, mediaUrl: obj(opts.media).url,
        start: { page: taps.slideId(doc), step: 0 },
        presenter: true, fullscreenEl: overlay, openPresentation: opts.openPresentation,
        live: sample ? { state: clone(sample), onInput: () => (price ? price(clone(instance.state())) : undefined) } : undefined,
        // Nobody signs a presentation that is only being tried: the button says what it does.
        onAction: (name) => { if (typeof opts.onAction === 'function') opts.onAction(name); else instance.say(name === 'sign' ? 'With a customer, the agreement opens here to sign' : name === 'send' ? 'With a customer, the estimate is sent to them here' : 'This works when it is shown to a customer'); },
        onExit: close
      });
      player = { instance, overlay, close };
      // From a pop-up: its slide, with the pop-up open over it.
      if (inPopup) Promise.resolve(instance.ready()).then(() => { if (player && player.instance === instance) instance.open(inPopup); });
      document.addEventListener('fullscreenchange', onFull);
      try { overlay.requestFullscreen?.().catch(() => {}); } catch (e) { /* stays a full-window overlay */ }
    }

    // -------------------------------------------------------------- slides
    /** Where a new slide goes: after this one and the pop-ups that hang under it. */
    function indexAfter(doc, id) {
      const slide = text(id) || taps.slideId(doc), last = [slide, ...global.FMPresentActions.popupsOf(doc, slide).map((page) => page.id)].map((entry) => M.findPage(doc, entry)).filter(Boolean).reduce((at, found) => Math.max(at, found.index), -1);
      return last < 0 ? undefined : last + 1;
    }
    function addBlank(afterId) {
      const doc = getDoc();
      const page = blankSlide(doc, '');
      const result = apply([{ type: 'page.insert', page, index: indexAfter(doc, afterId) }]);
      if (result && result.ok === false) { toast('Could not add a slide here.', false); return; }
      visual.showPage(page.id);
    }
    /** A copy with its own node ids: steps follow their nodes, and its widgets become widgets of their own. */
    function copyOf(doc, source) {
      const page = clone(source);
      page.id = M.generateId('pg');
      page.name = `${text(source.name) || 'Slide'} copy`;
      page.children = M.reassignIds(arr(source.children));
      const ids = new Map();
      const pair = (before, after) => arr(before).forEach((node, index) => { const twin = after[index]; if (!twin) return; ids.set(node.id, twin.id); pair(node.children, arr(twin.children)); });
      pair(source.children, page.children);
      // A copy is an ordinary slide: it can be changed, and starts no section of its own.
      delete page.locked; delete page.section;
      page.steps = arr(page.steps).map((step) => Object.assign({}, step, { id: M.generateId('step'), actions: arr(step.actions).map((action) => Object.assign({}, action, { node: ids.get(action.node) || action.node })) }));
      const assemblies = Object.assign({}, obj(doc.assemblies));
      const renamed = new Map();
      (function visit(nodes) {
        arr(nodes).forEach((node) => {
          const part = M.nodePart(node);
          if (part && assemblies[part.assembly]) {
            if (!renamed.has(part.assembly)) { renamed.set(part.assembly, M.generateId('asm')); assemblies[renamed.get(part.assembly)] = clone(assemblies[part.assembly]); }
            node.props.part = Object.assign({}, node.props.part, { assembly: renamed.get(part.assembly) });
          }
          visit(node.children);
        });
      })(page.children);
      return { page, assemblies: renamed.size ? assemblies : null };
    }
    function insertCopy(afterId, source) {
      const doc = getDoc(), at = indexAfter(doc, afterId);
      const copy = copyOf(doc, source);
      // The slide's pop-ups come along, and the copy's taps lead to the copies.
      const hung = taps.copyHung(copy.assemblies ? Object.assign({}, doc, { assemblies: copy.assemblies }) : doc, source.id, copy.page), assemblies = hung.assemblies || copy.assemblies;
      const result = apply([assemblies ? { type: 'doc.set', prop: 'assemblies', value: assemblies } : null, ...[copy.page, ...hung.pages].map((page, index) => ({ type: 'page.insert', page, index: at === undefined ? undefined : at + index }))], 'duplicate-slide');
      if (result && result.ok === false) { toast('Could not duplicate this slide.', false); return; }
      visual.showPage(copy.page.id);
    }

    // ------------------------------------------------ what a slide is, beside what is on it (GP-808)
    // Kept back for everybody, kept as it is, where a section starts, and when it is shown. The fields are the page's own
    // (docs/architecture/presentation-visuals.md, "Slides kept back").
    const setSlide = (id, prop, value) => { const result = apply([{ type: 'page.set', page_id: id, prop, value }]); if (result && result.ok === false && !/^locked:slide/.test(text(result.reason))) toast('That could not be changed.', false); };
    const slideRule = (page) => { const when = obj(page.when), words = global.FMPresentActions.ruleWords(when); return !Object.keys(when).length ? null : words === null ? { words: '', own: true } : { words }; };
    let asking = null;
    /** One field in a small panel at the slide's card. Empty takes it away. */
    function askFor(id, { label, value, hint, note, save }) {
      asking?.close();
      const card = Array.from(visual.root.querySelectorAll('[data-ch-page-card]')).find((entry) => entry.dataset.chPageCard === id) || visual.root;
      const box = document.createElement('form');
      box.className = 'fmpe-ask';
      box.innerHTML = `<label>${esc(label)}<input type="text" maxlength="80" value="${esc(value)}" placeholder="${esc(hint)}"></label><button type="submit" aria-label="Save">${icon('fa-check')}</button>${note ? `<p>${esc(note)}</p>` : ''}`;
      document.body.appendChild(box);
      const at = card.getBoundingClientRect(), input = box.querySelector('input');
      box.style.left = `${Math.max(12, Math.min(global.innerWidth - box.offsetWidth - 12, at.left))}px`;
      box.style.top = `${Math.max(12, at.top - box.offsetHeight - 8 > 12 ? at.top - box.offsetHeight - 8 : Math.min(at.bottom + 8, global.innerHeight - box.offsetHeight - 12))}px`;
      const outside = (event) => { if (!box.contains(event.target)) close(true); };
      const close = (keep) => {
        if (asking?.box !== box) return;
        asking = null;
        document.removeEventListener('pointerdown', outside, true);
        box.classList.add('is-leaving');
        setTimeout(() => box.remove(), 140);
        if (keep && text(input.value) !== text(value)) save(text(input.value));
      };
      asking = { box, close };
      box.addEventListener('submit', (event) => { event.preventDefault(); close(true); });
      box.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Escape') close(false); });
      setTimeout(() => { if (asking?.box === box) document.addEventListener('pointerdown', outside, true); }, 0);
      input.focus(); input.select();
    }
    function slideItems(id) {
      const page = obj(obj(M.findPage(getDoc(), id)).page), rule = slideRule(page), hidden = page.hidden === true, locked = page.locked === true;
      return [
        { id: 'hidden', icon: hidden ? 'fa-eye' : 'fa-eye-slash', label: hidden ? 'Show slide' : 'Hide slide', disabled: locked, run: () => setSlide(id, 'hidden', hidden ? undefined : true) },
        { id: 'locked', icon: locked ? 'fa-lock-open' : 'fa-lock', label: locked ? 'Unlock slide' : 'Lock slide', run: () => setSlide(id, 'locked', locked ? undefined : true) },
        { id: 'section', icon: 'fa-bookmark', label: page.section ? 'Rename section' : 'Start a section', run: () => askFor(id, { label: 'Section', value: text(page.section), hint: 'Why us', save: (value) => setSlide(id, 'section', value || undefined) }) },
        { id: 'when', icon: 'fa-filter', label: rule ? 'Shown only when\u2026 (on)' : 'Shown only when\u2026', disabled: locked, run: () => askFor(id, { label: 'Show it when the estimate has', value: obj(rule).words, hint: 'gutters, or over $10,000', note: obj(rule).own ? 'This slide has a rule of its own. Words here replace it.' : '', save: (value) => setSlide(id, 'when', global.FMPresentActions.ruleOf(value)) }) }
      ];
    }

    const pages = {
      items: slideItems,
      canRemove: (id) => obj(obj(M.findPage(getDoc(), id)).page).locked !== true,
      list() {
        const doc = getDoc();
        return slidesOf(doc).map((page, index) => ({ id: text(page.id) || String(index), title: ownName(page) || `Slide ${index + 1}`, definition: Object.assign({}, doc, { pages: [page] }) }));
      },
      current: currentId,
      select(id) { if (visual && id !== currentId()) visual.showPage(id); },
      add(afterId, context) {
        const anchor = obj(context).anchor;
        if (!anchor) { addBlank(afterId); return; }
        global.FirstMateEditorFrame.menu(anchor, [
          { icon: 'fa-plus', label: 'Blank slide', run: () => addBlank() },
          { icon: 'fa-clone', label: 'Duplicate this slide', run: () => pages.duplicate(taps.slideId(getDoc())) },
          { icon: 'fa-window-restore', label: 'Pop-up under this slide', run: () => taps.newPopup() }
        ]);
      },
      rename(id, title) { if (text(title)) apply([{ type: 'page.set', page_id: id, prop: 'name', value: text(title) }]); },
      copy(id) { const found = M.findPage(getDoc(), id); return found ? clone(found.page) : null; },
      paste(afterId, copied) { if (copied) insertCopy(afterId, copied); },
      duplicate(id) { const found = M.findPage(getDoc(), id); if (found) insertCopy(id, found.page); },
      remove(id) {
        const doc = getDoc();
        const found = M.findPage(doc, id);
        if (!found) return;
        const list = slidesOf(doc), at = list.findIndex((page) => page.id === id);
        if (list.length < 2) { toast('A presentation needs at least one slide.', false); return; }
        const next = list[at + 1] || list[at - 1], hung = taps.goesWith(doc, id), gone = [id, ...hung];
        // Widgets that only lived on this slide go with it, and so do its pop-ups and the taps that led here.
        const left = M.pruneAssemblies(Object.assign({}, clone(doc), { pages: pagesOf(doc).filter((page) => !gone.includes(page.id)) })).assemblies;
        const pruned = Object.keys(obj(left)).length !== Object.keys(obj(doc.assemblies)).length;
        if (gone.includes(currentId())) visual.showPage(next.id);
        apply([...taps.forget(doc, gone), ...gone.map((page_id) => ({ type: 'page.remove', page_id })), pruned ? { type: 'doc.set', prop: 'assemblies', value: left } : null], 'delete-slide');
      },
      move(id, targetId, after) {
        apply(taps.moveCommands(getDoc(), id, targetId, after), 'move-slide');
      },
      /** The strip card: slide number, its transition, and its steps as chips. */
      decorate(card, entry) {
        const page = obj(pagesOf(entry.definition)[0]);
        const doc = entry.definition;
        const index = pageIndex(getDocCached(), entry.id);
        const label = card.querySelector('.label');
        if (label) label.innerHTML = `<b>${index + 1}</b>${/^Slide \d+$/.test(entry.title) ? '' : `<span>${esc(entry.title)}</span>`}`;
        card.toggleAttribute('data-fmpe-kept', page.hidden === true);
        const marks = [page.hidden === true && ['fa-eye-slash', 'Hidden'], page.locked === true && ['fa-lock', 'Locked'], slideRule(page) && ['fa-filter', slideRule(page).words ? `Only when the estimate has ${slideRule(page).words}` : 'Shown by a rule']].filter(Boolean);
        if (marks.length) { const row = document.createElement('span'); row.className = 'fmpe-marks'; row.innerHTML = marks.map(([name, title]) => `<span title="${esc(title)}">${icon(name)}</span>`).join(''); card.appendChild(row); }
        if (text(page.section)) { const part = document.createElement('span'); part.className = 'fmpe-section'; part.textContent = page.section; part.title = page.section; (card.querySelector('.thumb') || card).appendChild(part); }
        const transition = Present.pageTransition(page);
        if (transition.type !== 'none' && index > 0) {
          const mark = document.createElement('span');
          mark.className = 'fmpe-tmark';
          mark.title = (Present.TRANSITIONS.find((item) => item.id === transition.type) || {}).label || '';
          mark.innerHTML = icon(TRANSITION_ICONS[transition.type] || 'fa-wand-magic-sparkles');
          card.appendChild(mark);
        }
        const steps = Present.pageSteps(page);
        const row = document.createElement('div');
        row.className = 'fmpe-chips';
        row.setAttribute('data-fmpe-chips', entry.id);
        if (entry.id === currentId()) requestAnimationFrame(() => { if (card.isConnected) card.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
        if (entry.id === currentId() && steps.length) {
          const shown = steps.slice(0, 5);
          row.innerHTML = `<button type="button" class="fmpe-chip" data-fmpe-step="0" title="Before any step">${icon('fa-play')}</button>`
            + shown.map((step, at) => `<button type="button" class="fmpe-chip${step.auto ? ' auto' : ''}" data-fmpe-step="${at + 1}" title="${esc(stepLabel(step, at) + (step.auto ? ' \u00b7 plays automatically' : ''))}">${at + 1}</button>`).join('')
            + (steps.length > shown.length ? `<span class="more">+${steps.length - shown.length}</span>` : '');
          row.addEventListener('click', (event) => {
            const chip = event.target.closest('[data-fmpe-step]');
            if (!chip) return;
            event.stopPropagation();
            setStepPreview(Number(chip.dataset.fmpeStep));
          });
        } else {
          row.innerHTML = steps.slice(0, 8).map(() => '<span class="dot"></span>').join('');
          if (steps.length) row.title = `${steps.length} step${steps.length === 1 ? '' : 's'}`;
        }
        card.appendChild(row);
        taps.strip(card, entry);
        // Thumbnails show the same sample data as the slide.
        if (sampleOn && sample && Parts() && Object.keys(obj(doc.assemblies)).length) {
          const stage = card.querySelector('.stage');
          // The strip draws its pictures when it gets to them: the sample goes in once a page is there.
          const fill = () => { if (!stage.querySelector('.fmdoc-page')) return false; try { Parts().attach(stage, { document: doc, state: sample, readonly: true }); } catch (e) { /* thumbnail only */ } return true; };
          if (stage && !fill()) { const drawn = new MutationObserver(() => { if (stage.querySelector('.fmdoc-page')) { drawn.disconnect(); fill(); } }); drawn.observe(stage, { childList: true, subtree: true }); }
        }
        syncChips();
      }
    };
    // One strip render decorates every card; they share one document read.
    let cachedDoc = null;
    function getDocCached() {
      if (!cachedDoc) { cachedDoc = getDoc(); Promise.resolve().then(() => { cachedDoc = null; }); }
      return cachedDoc;
    }
    function syncChips() {
      if (!visual) return;
      visual.root.querySelectorAll('.fmpe-chip').forEach((chip) => chip.classList.toggle('on', stepPreview !== null && Number(chip.dataset.fmpeStep) === stepPreview));
    }

    // ------------------------------------------------------ Animate panel
    function tiles(items, active, dataKey, iconFor) {
      return `<div class="fmpe-tiles">${items.map((item) => `<button type="button" class="fmpe-tile${item.id === active ? ' on' : ''}" data-${dataKey}="${esc(item.id)}" data-kind="${esc(item.kind || '')}"${item.id === 'morph' ? ' title="Elements with the same name on the slide before glide to their new place. Duplicate a slide, then move things."' : ''}>${icon(iconFor(item))}<span>${esc(item.label)}</span></button>`).join('')}</div>`;
    }
    const directions = (value, dataKey) => `<div class="fmpe-seg" role="group" aria-label="Direction">${Present.DIRECTIONS.map((dir) => `<button type="button" class="${dir === value ? 'on' : ''}" data-${dataKey}="${dir}" title="From the ${dir === 'up' ? 'bottom' : dir === 'down' ? 'top' : dir === 'left' ? 'right' : 'left'}, moving ${dir}">${icon(DIRECTION_ICONS[dir])}</button>`).join('')}</div>`;
    const number = (key, value, placeholder, unit) => `<span class="fmpe-num" data-unit="${unit}"><input type="number" min="0" max="10000" step="50" data-fmpe-key="${esc(key)}" value="${value === undefined || value === null ? '' : esc(value)}" placeholder="${esc(placeholder)}"></span>`;

    function renderAnimate() {
      if (!animHost || destroyed || !visual) return;
      const focusKey = animHost.contains(document.activeElement) ? document.activeElement.getAttribute('data-fmpe-key') : '';
      const doc = getDoc();
      const page = currentPage(doc);
      if (!page) { animHost.innerHTML = ''; return; }
      const steps = Present.pageSteps(page);
      const selection = visual.selection();
      const node = selection.length === 1 ? findNode(doc, selection[0]) : null;
      const names = new Map();
      M.walkNodes(Object.assign({}, doc, { pages: [page] }), (entry) => { names.set(entry.id, nodeName(entry)); });
      let html = '';

      if (node) {
        const mine = [];
        steps.forEach((step, s) => step.actions.forEach((action, a) => { if (action.node === node.id) mine.push({ step, s, a, action }); }));
        html += `<div class="fmpe-block"><h4>Animate</h4><div class="fmpe-target">${icon(NODE_ICONS[node.type] || 'fa-square')}<span>${esc(nodeName(node))}</span><small>${mine.length ? `${mine.length} animation${mine.length === 1 ? '' : 's'}` : 'Not animated'}</small></div>`;
        html += mine.map((entry) => {
          const def = effect(entry.action.effect) || {};
          const key = `${entry.s}:${entry.a}`;
          return `<div class="fmpe-card mine" data-fmpe-mine="${key}">
            <div class="fmpe-card-head">${icon(EFFECT_ICONS[def.id] || 'fa-wand-magic-sparkles')}<strong>${esc(def.label || entry.action.effect)}</strong><button type="button" class="fmpe-ibtn play" data-fmpe-play="${entry.s}" title="Play this step">${icon('fa-play')}</button><button type="button" class="fmpe-ibtn danger" data-fmpe-remove="${key}" title="Remove animation">${icon('fa-trash')}</button></div>
            <div class="fmpe-row"><label>Effect</label><select data-fmpe-effect="${key}" data-fmpe-key="effect:${key}">${EFFECT_GROUPS.map((group) => `<optgroup label="${group.label}">${Present.EFFECTS.filter((item) => effectGroup(item) === group.kind).map((item) => `<option value="${esc(item.id)}"${item.id === def.id ? ' selected' : ''}>${esc(item.label)}</option>`).join('')}</optgroup>`).join('')}</select></div>
            <div class="fmpe-row"><label>Plays on</label><select data-fmpe-move="${key}" data-fmpe-key="move:${key}">${steps.map((step, at) => `<option value="${at}"${at === entry.s ? ' selected' : ''}>${esc(`${at + 1} \u00b7 ${stepLabel(step, at)}`)}</option>`).join('')}<option value="new">A new step</option></select></div>
            ${def.directional ? `<div class="fmpe-row"><label>Direction</label>${directions(entry.action.direction || (def.id === 'wipe' ? 'right' : 'left'), `fmpe-dir="${key}" data-dir`)}</div>` : ''}
            <div class="fmpe-pair"><div><label>Duration</label>${number(`duration:${key}`, entry.action.duration_ms, '500', 'ms')}</div><div><label>Delay</label>${number(`delay:${key}`, entry.action.delay_ms, '0', 'ms')}</div></div>
          </div>`;
        }).join('');
        html += `</div><div class="fmpe-block"><h4>Add animation</h4>
          <div class="fmpe-seg" role="group" aria-label="Which step"><button type="button" class="${addTo === 'new' || !steps.length ? 'on' : ''}" data-fmpe-addto="new">New step</button><button type="button" class="${addTo === 'last' && steps.length ? 'on' : ''}" data-fmpe-addto="last" ${steps.length ? '' : 'disabled'}>With previous step</button></div>
          ${EFFECT_GROUPS.map((group) => `<h4 title="${group.hint}">${group.label}</h4>${tiles(Present.EFFECTS.filter((item) => effectGroup(item) === group.kind), '', 'fmpe-add', (item) => EFFECT_ICONS[item.id] || 'fa-wand-magic-sparkles')}`).join('')}
        </div>`;
      } else if (!taps.isPopup(page)) {
        const transition = Present.pageTransition(page);
        const def = Present.TRANSITIONS.find((item) => item.id === transition.type) || {};
        html += `<div class="fmpe-block"><h4 title="How this slide arrives">Transition</h4>
          ${tiles(Present.TRANSITIONS, transition.type, 'fmpe-transition', (item) => TRANSITION_ICONS[item.id] || 'fa-wand-magic-sparkles')}
          ${def.directional ? `<div class="fmpe-row"><label>Direction</label>${directions(transition.direction, 'fmpe-tdir')}</div>` : ''}
          ${transition.type !== 'none' ? `<div class="fmpe-row"><label>Duration</label>${number('tduration', obj(page.transition).duration_ms, String(transition.duration_ms), 'ms')}<button type="button" class="fmpe-ibtn play" data-fmpe-play-transition title="Play the transition">${icon('fa-play')}</button></div>` : ''}
        </div>`;
      }

      html += `<div class="fmpe-rule"></div><div class="fmpe-block"><h4 title="One click each, in order">Steps</h4>`;
      html += steps.length ? steps.map((step, s) => `<div class="fmpe-card${stepPreview === s + 1 ? ' on' : ''}" data-fmpe-stepcard="${s}" draggable="true">
          <div class="fmpe-card-head"><span class="grip" title="Drag to reorder">${icon('fa-grip-vertical')}</span><button type="button" class="num" data-fmpe-preview="${s + 1}" title="Show the slide after this step">${s + 1}</button><input type="text" data-fmpe-name="${s}" data-fmpe-key="name:${s}" value="${esc(step.name)}" placeholder="Step ${s + 1}" aria-label="Step name"><button type="button" class="fmpe-ibtn play" data-fmpe-play="${s}" title="Play this step">${icon('fa-play')}</button><button type="button" class="fmpe-ibtn danger" data-fmpe-delstep="${s}" title="Delete step">${icon('fa-trash')}</button></div>
          <div class="fmpe-acts">${step.actions.map((action, a) => `<div class="fmpe-act${node && action.node === node.id ? ' sel' : ''}" data-fmpe-act="${esc(action.node)}">${icon(EFFECT_ICONS[action.effect] || 'fa-wand-magic-sparkles')}<span>${esc(names.get(action.node) || 'Missing element')}</span><small>${esc((effect(action.effect) || {}).label || action.effect)}</small><button type="button" class="fmpe-ibtn danger" data-fmpe-remove="${s}:${a}" title="Remove">${icon('fa-xmark')}</button></div>`).join('')}</div>
          <label class="fmpe-check"><button type="button" class="fmpe-switch${step.auto ? ' on' : ''}" role="switch" aria-checked="${step.auto ? 'true' : 'false'}" data-fmpe-auto="${s}"></button><span>Plays automatically</span></label>
        </div>`).join('')
        : `<div class="fmpe-empty">${node ? 'No steps yet. Pick an effect above.' : 'No steps yet. Select an element to animate it.'}</div>`;
      html += '</div>';
      animHost.innerHTML = `<div class="fmpe-pane" data-fmpe-animate>${html}</div>`;
      if (focusKey) animHost.querySelector(`[data-fmpe-key="${attr(focusKey)}"]`)?.focus({ preventScroll: true });
    }

    function wireAnimate(host) {
      const context = () => { const doc = getDoc(); const page = currentPage(doc); return { doc, page, steps: page ? stepsOf(page) : [] }; };
      const at = (key) => String(key).split(':').map(Number);
      const edit = (fn) => { const ctx = context(); if (!ctx.page) return; if (fn(ctx.steps, ctx) !== false) writeSteps(ctx.page, ctx.steps); };
      const setTransition = (patch) => {
        const ctx = context();
        if (!ctx.page) return;
        const next = Object.assign({}, obj(ctx.page.transition), patch);
        if (next.duration_ms === null) delete next.duration_ms;
        apply([{ type: 'page.set', page_id: ctx.page.id, prop: 'transition', value: next.type && next.type !== 'none' ? next : null }]);
      };
      host.addEventListener('click', (event) => {
        const hit = (name) => event.target.closest(`[data-fmpe-${name}]`);
        let el;
        if ((el = hit('addto'))) { addTo = el.dataset.fmpeAddto; renderAnimate(); }
        else if ((el = hit('add'))) {
          const id = visual.selection()[0];
          const def = effect(el.dataset.fmpeAdd);
          if (!id || !def) return;
          stepPreview = null;
          edit((steps) => {
            const action = Object.assign({ node: id, effect: def.id }, def.directional ? { direction: def.id === 'wipe' ? 'right' : 'left' } : {});
            if (addTo === 'last' && steps.length) steps[steps.length - 1].actions.push(action);
            else steps.push({ id: M.generateId('step'), name: '', auto: false, actions: [action] });
          });
        }
        else if ((el = hit('remove'))) { const [s, a] = at(el.dataset.fmpeRemove); event.stopPropagation(); edit((steps) => { if (steps[s]) steps[s].actions.splice(a, 1); }); }
        else if ((el = hit('dir'))) { const [s, a] = at(el.dataset.fmpeDir); edit((steps) => { if (steps[s] && steps[s].actions[a]) steps[s].actions[a].direction = el.dataset.dir; }); }
        else if ((el = hit('play-transition'))) playTransition();
        else if ((el = hit('play'))) playStep(Number(el.dataset.fmpePlay));
        else if ((el = hit('preview'))) setStepPreview(Number(el.dataset.fmpePreview));
        else if ((el = hit('delstep'))) edit((steps) => { steps.splice(Number(el.dataset.fmpeDelstep), 1); });
        else if ((el = hit('auto'))) edit((steps) => { const step = steps[Number(el.dataset.fmpeAuto)]; if (step) step.auto = !step.auto; });
        else if ((el = hit('transition'))) setTransition({ type: el.dataset.fmpeTransition });
        else if ((el = hit('tdir'))) setTransition({ direction: el.dataset.fmpeTdir });
        else if ((el = hit('act'))) visual.select([el.dataset.fmpeAct]);
      });
      host.addEventListener('change', (event) => {
        const el = event.target;
        const key = text(el.getAttribute('data-fmpe-key'));
        const value = el.value;
        const ms = () => (value === '' ? undefined : Math.max(0, Math.min(10000, Number(value) || 0)));
        if (el.dataset.fmpeEffect) { const [s, a] = at(el.dataset.fmpeEffect); edit((steps) => { const action = steps[s] && steps[s].actions[a]; if (!action) return false; action.effect = value; if (!obj(effect(value)).directional) delete action.direction; return true; }); }
        else if (el.dataset.fmpeMove) {
          const [s, a] = at(el.dataset.fmpeMove);
          edit((steps) => {
            const action = steps[s] && steps[s].actions.splice(a, 1)[0];
            if (!action) return false;
            if (value === 'new') steps.push({ id: M.generateId('step'), name: '', auto: false, actions: [action] });
            else steps[Number(value)].actions.push(action);
            return true;
          });
        }
        else if (el.dataset.fmpeName !== undefined) edit((steps) => { const step = steps[Number(el.dataset.fmpeName)]; if (step) step.name = text(value); });
        else if (key === 'tduration') setTransition({ duration_ms: ms() === undefined ? null : ms() });
        else if (key.startsWith('duration:') || key.startsWith('delay:')) {
          const [s, a] = at(key.slice(key.indexOf(':') + 1));
          const prop = key.startsWith('duration:') ? 'duration_ms' : 'delay_ms';
          edit((steps) => { const action = steps[s] && steps[s].actions[a]; if (!action) return false; if (ms() === undefined) delete action[prop]; else action[prop] = ms(); return true; });
        }
      });
      // Keys typed in a field are the field's, not the canvas's shortcuts.
      host.addEventListener('keydown', (event) => { if (event.target.closest('input,select')) { event.stopPropagation(); if (event.key === 'Enter') event.target.blur(); } });
      host.addEventListener('pointerover', (event) => {
        const row = event.target.closest('[data-fmpe-act]');
        if (row) spotlight(nodeEl(row.dataset.fmpeAct), '', false);
      });
      host.addEventListener('pointerout', (event) => { if (event.target.closest('[data-fmpe-act]')) spot.hidden = true; });
      let dragStep = null;
      host.addEventListener('dragstart', (event) => {
        const card = event.target.closest?.('[data-fmpe-stepcard]');
        if (!card || event.target.closest('input')) { event.preventDefault(); return; }
        dragStep = Number(card.dataset.fmpeStepcard);
        try { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(dragStep)); } catch (e) { /* noop */ }
      });
      host.addEventListener('dragover', (event) => {
        const card = event.target.closest?.('[data-fmpe-stepcard]');
        if (dragStep === null || !card) return;
        event.preventDefault();
        host.querySelectorAll('.fmpe-card.dragover').forEach((el) => el.classList.remove('dragover'));
        if (Number(card.dataset.fmpeStepcard) !== dragStep) card.classList.add('dragover');
      });
      host.addEventListener('dragend', () => { dragStep = null; host.querySelectorAll('.fmpe-card.dragover').forEach((el) => el.classList.remove('dragover')); });
      host.addEventListener('drop', (event) => {
        const card = event.target.closest?.('[data-fmpe-stepcard]');
        if (dragStep === null || !card) return;
        event.preventDefault();
        const from = dragStep, to = Number(card.dataset.fmpeStepcard);
        dragStep = null;
        if (from === to) return;
        stepPreview = null;
        edit((steps) => { steps.splice(to, 0, steps.splice(from, 1)[0]); });
      });
    }

    // --------------------------------------------------- Design additions
    /** The widget a node belongs to: as one of its pieces, or as the group that holds them. */
    function assemblyOf(doc, node) {
      const part = M.nodePart(node);
      if (part) return part.assembly;
      const found = new Set();
      (function visit(nodes) { arr(nodes).forEach((entry) => { const inner = M.nodePart(entry); if (inner) found.add(inner.assembly); visit(entry.children); }); })(node.children);
      return found.size === 1 ? Array.from(found)[0] : '';
    }
    /** The smallest group that holds every piece of a widget, else the pieces themselves. */
    function wholeWidget(doc, assemblyId) {
      const parts = M.assemblyParts(doc, assemblyId, []);
      const chain = (id) => { const out = []; for (let found = M.findNode(doc, id); found && found.parent; found = M.findNode(doc, found.parent.id)) out.push(found.parent.id); return out; };
      let common = null;
      parts.forEach((part) => { const up = chain(part.node.id); common = common === null ? up : common.filter((id) => up.includes(id)); });
      return common && common.length ? [common[0]] : parts.map((part) => part.node.id);
    }
    function sourceOptions(type, config) {
      const groups = arr(obj(sample).groups).map((group) => ({ id: text(group.id), title: text(group.title) || text(group.id) }));
      if (type === 'choice_selection') {
        const source = obj(config.source);
        const value = source.kind === 'addons' ? 'addons' : 'group:' + text(source.id);
        const list = [['addons', 'Add-ons (pick any)']].concat(groups.map((group) => ['group:' + group.id, group.title]));
        if (!list.some((entry) => entry[0] === value)) list.push([value, text(source.id) ? `Group \u201c${source.id}\u201d` : 'Choose a selection\u2026']);
        return { label: 'Shows', value, list, write: (next) => (next === 'addons' ? { kind: 'addons' } : { kind: 'group', id: next.slice(6) }), groupId: source.kind === 'addons' ? null : text(source.id) };
      }
      if (type === 'option_compare') {
        const source = obj(config.source);
        const list = groups.map((group) => ['group:' + group.id, group.title]);
        const value = 'group:' + text(source.id);
        if (!list.some((entry) => entry[0] === value)) list.push([value, text(source.id) ? `Group “${source.id}”` : 'Choose a selection…']);
        return { label: 'Compares', value, list, write: (next) => ({ kind: 'group', id: next.slice(6) }), groupId: text(source.id) };
      }
      if (type === 'price_display') {
        const value = text(config.source) || 'total';
        const list = [['total', 'Total'], ['subtotal', 'Subtotal'], ['deposit', 'Deposit (due at signing)'], ['balance', 'Balance']].concat(groups.map((group) => ['group:' + group.id, `Price of: ${group.title}`]));
        if (!list.some((entry) => entry[0] === value)) list.push([value, value]);
        return { label: 'Amount', value, list, write: (next) => next };
      }
      return null;
    }

    function inspectorSections(ctx) {
      const ui = ctx.ui;
      const doc = getDoc();
      const section = (title, key) => ui.sectionBox(title, { persistKey: 'fmpe:' + key });
      if (ctx.kind === 'document' || ctx.kind === 'page') {
        // Nothing selected: the slide itself.
        const page = currentPage(doc);
        if (!page) return;
        ctx.target.innerHTML = '';
        if (taps.isPopup(page)) { taps.popupPanel(ctx, page); return; }
        const head = ui.sectionBox(null);
        head.body.appendChild(ui.el('div', { class: 'fmde-inspector-head' }, ui.el('span', { class: 'fmde-inspector-type', html: icon('fa-desktop') }), ui.el('span', { text: `Slide ${pageIndex(doc) + 1} of ${slidesOf(doc).length}` })));
        head.body.appendChild(ui.fieldRow('Name', ui.textInputField(ownName(page), (value) => { ctx.apply({ type: 'page.set', page_id: page.id, prop: 'name', value: text(value) }, 'slide-name'); }, { placeholder: `Slide ${pageIndex(doc) + 1}` })));
        ctx.target.appendChild(head.root);
        const slide = section('Slide', 'slide');
        const background = slideBackground(doc, page);
        const fill = obj(obj(obj(background).style).fill);
        slide.body.appendChild(ui.fieldRow('Background', ui.colorField(typeof fill.color === 'string' ? fill.color : '', (value) => {
          if (!text(value)) return;
          const now = slideBackground(getDoc(), currentPage(getDoc()));
          ctx.apply([...inkCommands(getDoc(), currentPage(getDoc()), obj(obj(obj(now).style).fill).color, value), now ? { type: 'node.set', node_id: now.id, prop: 'style.fill', value: { type: 'solid', color: value } }
            : { type: 'node.insert', node: backgroundNode(doc, value), page_id: page.id, index: 0 }], 'slide-background');
        })));
        const steps = Present.pageSteps(page).length;
        const transition = Present.TRANSITIONS.find((item) => item.id === Present.pageTransition(page).type) || {};
        const motion = ui.el('button', { type: 'button', class: 'fmpe-link', text: [transition.id && transition.id !== 'none' ? transition.label : '', steps ? `${steps} step${steps === 1 ? '' : 's'}` : ''].filter(Boolean).join(' \u00b7 ') || 'Add' });
        motion.addEventListener('click', () => visual.openSidePanel('animate'));
        slide.body.appendChild(ui.fieldRow('Motion', motion));
        ctx.target.appendChild(slide.root);

        const deck = section('Presentation', 'deck');
        const size = text(obj(obj(doc.settings).paper).size) === 'slide_4_3' ? 'slide_4_3' : 'slide';
        const seg = ui.el('div', { class: 'fmpe-sizeseg' });
        [['slide', '16:9', 32], ['slide_4_3', '4:3', 24]].forEach(([id, label, width]) => {
          const button = ui.el('button', { type: 'button', class: id === size ? 'on' : '', 'data-fmpe-size': id, html: `<i style="width:${width}px"></i><span>${label}</span>` });
          button.addEventListener('click', () => {
            if (id === size) return;
            const from = M.paperDimensions(doc);
            const to = M.PAPER_SIZES[id];
            const commands = [{ type: 'doc.set', prop: 'settings.paper.size', value: id }];
            // Full-bleed backgrounds follow the slide.
            slidesOf(doc).forEach((entry) => { const node = slideBackground(doc, entry); if (node && Math.abs(Number(node.frame.h) - from.h_pt) < 1) commands.push({ type: 'node.set', node_id: node.id, prop: 'frame', value: Object.assign({}, node.frame, { w: to.w_pt, h: to.h_pt }) }); });
            ctx.apply(commands, 'slide-size');
            visual.zoom('fit-width');
            ctx.refresh();
          });
          seg.appendChild(button);
        });
        deck.body.appendChild(ui.fieldRow('Slide size', seg));
        ctx.target.appendChild(deck.root);
        return;
      }
      if (ctx.kind !== 'node' || !ctx.node) return;
      const node = ctx.node;
      const anchor = ctx.target.querySelector('.fmde-inspector-head')?.closest('.fmde-section') || null;
      const place = (el) => ctx.target.insertBefore(el, anchor ? anchor.nextSibling : ctx.target.firstChild);

      const visualNode = text(obj(node.props).widget).split('@')[0] === 'doc.visual';
      // A tap on a visualization is for what is in it: its own settings say what each layer and part does.
      if (!visualNode || text(obj(obj(node.props).action).type)) place(taps.clickSection(ctx, node));
      const parts = taps.partsSection(ctx, node);
      if (parts) place(parts);
      if (visualNode) { place(visualSettings(ctx, node)); return; }

      // A piece of a widget, or the widget itself.
      const assemblyId = assemblyOf(doc, node);
      const entry = obj(obj(doc.assemblies)[assemblyId]);
      if (!assemblyId || !entry.type) return;
      const type = Parts() && Parts().get ? obj(Parts().get(entry.type)) : {};
      const info = ctx.part;
      const box = ui.el('div', { class: 'fmpe-widgetbox', 'data-fmpe-widget': assemblyId });
      box.appendChild(ui.el('div', { class: 'fmpe-widgetbox-head', html: `${icon(type.icon || 'fa-puzzle-piece')}<span>${esc(text(entry.name) || type.title || 'Widget')}</span>${info ? `<span class="fmpe-badge${info.required ? '' : ' soft'}" data-fmpe-required="${info.required ? 'yes' : 'no'}" title="${info.required ? 'The widget needs this piece: deleting it deletes the widget' : 'It can be deleted on its own'}">${info.required ? icon('fa-lock') + 'Required' : 'Optional'}</span>` : ''}` }));
      if (info) box.appendChild(ui.el('p', { text: info.label }));
      else if (type.description) box.firstChild.title = type.description;
      const missing = M.assemblyMissingParts(entry, M.assemblyParts(doc, assemblyId, []));
      if (missing.length) box.appendChild(ui.el('p', { html: `<span class="fmpe-badge warn">${icon('fa-triangle-exclamation')}Missing pieces</span> ${esc(missing.map((item) => text(obj(type.roles)[item.role]) || item.role).join(', '))}` }));
      const source = sourceOptions(entry.type, obj(entry.config));
      const setConfig = (key, value) => { ctx.apply({ type: 'doc.set', prop: `assemblies.${assemblyId}.config.${key}`, value }, 'widget-source'); ctx.refresh(); };
      if (source) {
        const pick = ui.selectField(source.value, source.list, (value) => setConfig('source', source.write(value)));
        pick.setAttribute('data-fmpe-source', '');
        box.appendChild(ui.fieldRow(source.label, pick));
        if (source.groupId !== undefined && source.groupId !== null) {
          const idField = ui.textInputField(source.groupId, (value) => setConfig('source', { kind: 'group', id: text(value) }), { placeholder: 'shingle_profile' });
          idField.setAttribute('data-fmpe-source-id', '');
          box.appendChild(ui.fieldRow('Group id', idField));
        }
      }
      if (entry.type === 'choice_selection') box.appendChild(ui.fieldRow('Prices', ui.selectField(text(obj(entry.config).price) || 'option', [['option', 'Each option\u2019s price'], ['difference', 'Difference from the choice']], (value) => setConfig('price', value))));
      if (info) {
        const whole = ui.el('button', { type: 'button', class: 'fmpe-link', text: 'Select the whole widget' });
        whole.addEventListener('click', () => visual.select(wholeWidget(getDoc(), assemblyId)));
        box.appendChild(whole);
      }
      const wrap = ui.sectionBox(null, { className: 'fmpe-widget-section' });
      wrap.body.appendChild(box);
      place(wrap.root);
    }

    // -------------------------------------------------- a visualization's settings
    /** One panel for the visualization that is selected: it keeps its live picture while the Design panel is redrawn. */
    let visualPanel = null;
    function visualSettings(ctx, node) {
      // The widget has no fields of its own to list: everything is set on the picture.
      ctx.target.querySelector('.fmde-empty')?.closest('.fmde-section')?.remove();
      if (visualPanel?.id !== node.id) {
        visualPanel?.handle.destroy();
        const orgId = text(obj(opts.chrome).orgId);
        const save = (config) => apply([{ type: 'node.set', node_id: node.id, prop: 'props.config', value: config }], 'visual-settings');
        const configNow = () => obj(obj(obj(findNode(getDoc(), node.id)).props).config);
        const handle = global.FMVisualSettings.mount({
          orgId, config: obj(node.props.config), groups: estimate(), onChange: save, actionField: (value, commit, info) => taps.actionField(value, commit, { ...info, nodeId: node.id }),
          onBuild: !global.FMSetBuilder ? null : async (id) => {
            const made = await global.FMSetBuilder.open({ orgId, id, from: nodeEl(node.id), theme: opts.theme });
            if (destroyed || !made) return;
            // The company's own copy takes the place of what it was copied from, set up as it was.
            global.FMVisuals?.refresh?.(made.id);
            save(Object.assign({}, configNow(), { set: made.id }));
            handle.update({ config: configNow() }); handle.reload();
          }
        });
        visualPanel = { id: node.id, handle };
      } else visualPanel.handle.update({ config: obj(node.props.config), groups: estimate() });
      const wrap = ctx.ui.sectionBox(null, { className: 'fmpe-visual-section' });
      wrap.body.appendChild(visualPanel.handle.element);
      return wrap.root;
    }

    // ---------------------------------------------- what the Library tab offers
    function centered(doc, w, h) {
      const paper = M.pagePaper(doc, currentPage(doc));
      const fit = Math.min(1, (paper.w_pt - 96) / w, (paper.h_pt - 96) / h);
      const size = { w: Math.round(w * fit), h: Math.round(h * fit) };
      return freeSpot(doc, size, paper) || Object.assign(size, { x: Math.round((paper.w_pt - size.w) / 2), y: Math.round((paper.h_pt - size.h) / 2) });
    }
    /** Room for something new: nearest the middle, not over what is there, a little smaller if that is what it takes. */
    function freeSpot(doc, size, paper) {
      const edge = 28, there = arr(obj(currentPage(doc)).children).filter((node) => node.visible !== false && typeof obj(node.frame).w === 'number').map((node) => ({ x: Number(node.frame.x) || 0, y: Number(node.frame.y) || 0, w: node.frame.w, h: Number(node.frame.h) || 24 }))
        .filter((box) => box.w * box.h < paper.w_pt * paper.h_pt * 0.8);
      if (!there.length) return null;
      for (const scale of [1, 0.85, 0.7, 0.55]) {
        const w = Math.round(size.w * scale), h = Math.round(size.h * scale);
        let best = null;
        for (let y = edge; y <= paper.h_pt - edge - h; y += 12) for (let x = edge; x <= paper.w_pt - edge - w; x += 12) {
          if (there.some((box) => x < box.x + box.w + 8 && box.x < x + w + 8 && y < box.y + box.h + 8 && box.y < y + h + 8)) continue;
          const off = Math.hypot(x + w / 2 - paper.w_pt / 2, y + h / 2 - paper.h_pt / 2);
          if (!best || off < best.off) best = { x, y, w, h, off };
        }
        if (best) return { x: best.x, y: best.y, w, h };
      }
      return null;
    }
    const topZ = (page) => arr(obj(page).children).reduce((z, node) => Math.max(z, Number(obj(node.frame).z) || 0), 0);
    const estimate = () => arr(obj(sample).groups);
    const defaultConfig = (type) => (['choice_selection', 'option_compare', 'option_detail'].includes(type) && text(obj(estimate()[0]).id) ? { source: { kind: 'group', id: text(estimate()[0].id) } } : {});
    /** Where something lands: under the pointer it was dropped at, kept on the slide, or in the middle. */
    function placedAt(doc, size, point) {
      const box = centered(doc, size.w, size.h), host = point && pageEl();
      if (!host) return box;
      const rect = host.getBoundingClientRect(), paper = M.pagePaper(doc, currentPage(doc)), per = rect.width / paper.w_pt;
      const keep = (value, room) => Math.round(Math.max(0, Math.min(value, Math.max(0, room))));
      return Object.assign(box, { x: keep((point.clientX - rect.left) / per - box.w / 2, paper.w_pt - box.w), y: keep((point.clientY - rect.top) / per - box.h / 2, paper.h_pt - box.h) });
    }

    function insertAssembly(type, presetId, point) {
      const doc = getDoc();
      const page = currentPage(doc);
      const def = Parts() ? Parts().get(type) : null;
      const preset = def ? arr(def.presets).find((entry) => entry.id === presetId) || arr(def.presets)[0] : null;
      if (!page || !preset) return null;
      const built = Parts().build(type, preset.id, Object.assign(placedAt(doc, preset.size, point), { config: defaultConfig(type) }));
      built.node.frame = Object.assign({}, built.node.frame, { z: topZ(page) + 1 });
      const result = apply([
        { type: 'doc.set', prop: 'assemblies', value: Object.assign({}, obj(doc.assemblies), { [built.id]: built.entry }) },
        { type: 'node.insert', node: built.node, page_id: page.id }
      ], 'insert-widget');
      if (result && result.ok === false) { toast('Could not add that here.', false); return null; }
      visual.select([built.node.id]);
      return built.id;
    }
    // A web page on a slide: the site is asked once whether it may be shown there; one that says no stays a link.
    const sites = new Map();
    let siteTimer = 0;
    function askSites(doc) {
      const orgId = text(obj(opts.chrome).orgId);
      if (!orgId && !opts.embed) return;
      clearTimeout(siteTimer);
      siteTimer = setTimeout(() => {
        if (destroyed) return;
        const found = [];
        M.walkNodes(doc, (node) => { const config = obj(obj(node.props).config), url = text(config.url); if (text(obj(node.props).widget).startsWith('doc.web_page') && /[^.\s]\.[^.\s]/.test(url) && url !== config.embed_url) found.push({ id: node.id, url }); });
        found.forEach(({ id, url }) => {
          if (!sites.has(url)) sites.set(url, opts.embed ? Promise.resolve(opts.embed(url)) : (global.PlatformAPI?.fetch || global.fetch)(`/v1/visuals/organizations/${encodeURIComponent(orgId)}/embed?url=${encodeURIComponent(url)}`, { credentials: 'same-origin' }).then((answer) => (answer.ok ? answer.json() : null)));
          sites.get(url).then((answer) => {
            const node = !destroyed && answer ? findNode(getDoc(), id) : null, config = obj(obj(obj(node).props).config);
            if (!node || text(config.url) !== url) return;
            const address = /^https:\/\//i.test(url) ? url : answer.url;
            apply([{ type: 'node.set', node_id: id, prop: 'props.config', value: { ...config, url: address, embed: answer.embed, embed_url: address } }]);
          }, () => sites.delete(url));
        });
      }, 700);
    }
    /** Something from FMSlideWidgets.starters (a gallery, tabs, a calculator), where it was dropped or in the middle of the slide. */
    function insertStarter(id, point) {
      const starter = arr(obj(global.FMSlideWidgets).starters).find((entry) => entry.id === id), doc = getDoc(), page = currentPage(doc);
      if (!starter || !page) return null;
      const node = starter.build(M, placedAt(doc, starter.size, point));
      node.frame = Object.assign({}, node.frame, { z: topZ(page) + 1 });
      // What it holds is written in light words on a dark slide, as the widgets do for themselves.
      if (pageEl() && global.FMSlideWidgets.onDark(pageEl())) (function light(entry) { if (text(obj(obj(entry.style).fill).color)) return; arr(obj(entry.props).blocks).forEach((block) => arr(block.runs).forEach((run) => { run.color = '#ffffff'; })); arr(entry.children).forEach(light); })(node);
      const result = apply([{ type: 'node.insert', node, page_id: page.id }]);
      if (result && result.ok === false) { toast('Could not add that here.', false); return null; }
      visual.select([node.id]);
      return node.id;
    }
    function insertButton(kind, point) {
      const doc = getDoc();
      const page = currentPage(doc);
      if (!page) return null;
      const paper = M.pagePaper(doc, page);
      const next = kind === 'next', w = next ? 110 : 92;
      const at = point ? placedAt(doc, { w, h: 40 }, point) : { x: next ? paper.w_pt - 72 - 110 : 72, y: paper.h_pt - 62 };
      const node = buttonNode(next ? 'Next' : 'Back', { type: next ? 'next' : 'back' }, next, { x: at.x, y: at.y, w, z: topZ(page) + 1 });
      const result = apply([{ type: 'node.insert', node, page_id: page.id }]);
      if (result && result.ok === false) return null;
      visual.select([node.id]);
      return node.id;
    }
    /** A slide from another presentation: after this one, its widgets with it, its elements as they were. */
    function insertSlide(source) {
      const doc = getDoc();
      const from = Object.assign({}, source.document, { pages: [source.page].concat(pagesOf(source.document).filter((page) => taps.isPopup(page))), assemblies: Object.assign({}, obj(source.document.assemblies), obj(doc.assemblies)) });
      const copy = copyOf(from, source.page);
      copy.page.name = text(source.page.name) || copy.page.name;
      // The pop-ups it opens come along; its links to slides that are not here lead nowhere: they become "next".
      const hung = taps.copyHung(copy.assemblies ? Object.assign({}, from, { assemblies: copy.assemblies }) : from, source.page.id, copy.page), added = [copy.page, ...hung.pages], assemblies = hung.assemblies || copy.assemblies;
      added.forEach((page) => (function visit(nodes) { arr(nodes).forEach((node) => { const props = global.FMPresentActions.rewrite(node, (action) => (action.type === 'goto' && !M.findPage(doc, action.page) ? { type: 'next' } : action)); if (props) node.props = props; visit(node.children); }); })(page.children));
      const kept = M.pruneAssemblies(Object.assign({}, clone(doc), { assemblies: assemblies || obj(doc.assemblies), pages: arr(doc.pages).concat(added) })).assemblies, at = indexAfter(doc, currentId());
      const result = apply([assemblies ? { type: 'doc.set', prop: 'assemblies', value: kept } : null, ...added.map((page, index) => ({ type: 'page.insert', page, index: at === undefined ? undefined : at + index }))], 'insert-slide');
      if (result && result.ok === false) { toast('Could not add that slide.', false); return null; }
      visual.showPage(copy.page.id);
      return copy.page.id;
    }

    /** Ready slides: every slide of the library's decks, read once when the tab is first opened. */
    let decks = null, deckRows = [];
    const readDecks = () => (decks ||= (global.PlatformAPI?.fetch || global.fetch)('/v1/config-library/read/presentation_deck', { credentials: 'same-origin' }).then((response) => (response.ok ? response.json() : null)).then((answer) => { deckRows = arr(obj(answer).entries); }).catch(() => { decks = null; }));
    const showLive = (holder, doc, focus) => { if (sample && Parts()) Parts().attach(holder, { document: doc, state: sample, readonly: true, focus }); };
    /** What each thing of FMFind's list does here: its size, its picture and how it lands on the slide. */
    function pickerItems(helpers) {
      const word = (key, fallback) => global.PlatformLanguage?.text('visuals', key, fallback) ?? fallback;
      const ready = arr(obj(global.FMSlideWidgets).starters);
      return global.FMFind.things({ starters: ready, parts: Parts() ? Parts().list() : [], decks: deckRows, buttons: { next: word('picker_next', 'Next button'), back: word('picker_back', 'Back button') } }).map((item) => {
        if (item.kind === 'choice') {
          const preset = arr(Parts().get(item.part).presets).find((entry) => entry.id === item.preset);
          return Object.assign(item, { size: () => preset.size, insert: (point) => insertAssembly(item.part, item.preset, point), paint: (stage) => paintPreset(stage, item.part, preset) });
        }
        if (item.kind === 'slide') {
          const document_ = deckRows.find((deck) => deck.id === item.deck).data.layout, page = pagesOf(document_).find((entry) => entry.id === item.page), paper = M.paperDimensions(document_);
          return Object.assign(item, {
            size: () => ({ w: paper.w_pt * .3, h: paper.h_pt * .3 }), insert: () => insertSlide({ document: document_, page }),
            paint: (stage) => global.FMPicker.paintNodes(stage, { page: true, document: resolved(Object.assign({}, document_, { pages: [page] })), w: paper.w_pt, h: paper.h_pt, theme: opts.theme, themeContext: opts.themeContext, orgId: obj(opts.chrome).orgId, after: (holder, doc) => showLive(holder, doc) })
          });
        }
        if (item.starter) {
          const starter = ready.find((entry) => entry.id === item.starter), size = starter.size;
          return Object.assign(item, { size: () => size, insert: (point) => insertStarter(item.starter, point), paint: (stage) => helpers.paint(stage, { build: () => starter.build(M, { x: 0, y: 0, w: size.w, h: size.h }) }) });
        }
        const next = item.button === 'next';
        return Object.assign(item, {
          size: () => ({ w: next ? 110 : 92, h: 40 }), insert: (point) => insertButton(item.button, point),
          paint(stage) { stage.innerHTML = `<span class="fmpe-btnsample ${next ? 'primary' : 'plain'}">${next ? 'Next' : 'Back'}</span>`; }
        });
      });
    }
    /** A preset as it would be inserted, with this presentation's sample choices; details are shown open. */
    function paintPreset(stage, type, preset) {
      const built = Parts().build(type, preset.id, { x: 0, y: 0, config: defaultConfig(type) }), first = obj(estimate()[0]);
      const chosen = obj(arr(first.options).find((option) => option.selected) || arr(first.options)[0]);
      return global.FMPicker.paintNodes(stage, { nodes: [built.node], w: preset.size.w, h: preset.size.h, assemblies: { [built.id]: built.entry }, theme: opts.theme, themeContext: opts.themeContext, after: (holder, doc) => showLive(holder, doc, type === 'option_detail' ? { group: text(first.id), option: text(chosen.id) } : undefined) });
    }
    const picker = {
      label: 'Library', icon: 'fa-cube', recentKey: 'presentation', fitsName: 'Fits this slide',
      groups: [{ id: 'three_d', name: '3D and layers', kinds: ['visual_set'] }, { id: 'choices', name: 'Choices and prices', kinds: ['choice'] }, { id: 'slides', name: 'Ready slides', kinds: ['slide'] }, { id: 'widgets', name: 'Widgets', kinds: ['widget'] }, { id: 'buttons', name: 'Buttons', kinds: ['button'] }],
      items: pickerItems, ready: readDecks,
      slide: () => ({ estimate: estimate().map((group) => text(group.title)) }),
      /** A visualization follows the estimate from the moment it is placed (visual-settings.js corrects it). */
      visual: (row) => { const links = obj(global.FMVisualLibrary?.linksOf?.(row, estimate())); return Object.keys(links).length ? { links } : {}; }
    };

    // ---------------------------------------------------------- rail: Layers
    function renderLayers(host) {
      const doc = getDoc();
      const page = currentPage(doc);
      const selection = new Set(visual ? visual.selection() : []);
      const animated = new Set();
      Present.pageSteps(page).forEach((step) => step.actions.forEach((action) => animated.add(action.node)));
      const rows = [];
      (function level(nodes, depth) {
        arr(nodes).slice().sort((a, b) => (Number(obj(b.frame).z) || 0) - (Number(obj(a.frame).z) || 0) || nodes.indexOf(b) - nodes.indexOf(a)).forEach((node) => {
          const info = partLabel(doc, node);
          rows.push(`<button type="button" class="fmpe-layer${selection.has(node.id) ? ' sel' : ''}${node.visible === false ? ' off' : ''}" style="padding-left:${8 + depth * 14}px" data-fmpe-layer="${esc(node.id)}">
            ${icon(NODE_ICONS[node.type] || 'fa-square')}<span>${esc(nodeName(node))}</span>
            ${animated.has(node.id) ? `<span class="mark" title="Animated">${icon('fa-bolt')}</span>` : ''}
            ${text(obj(obj(node.props).action).type) ? `<span class="mark" title="Does something when clicked">${icon('fa-arrow-pointer')}</span>` : ''}
            ${info ? `<span class="fmpe-badge${info.required ? '' : ' soft'}" data-fmpe-layer-part="${info.required ? 'required' : 'optional'}" title="${esc(info.label + (info.required ? ' \u00b7 required by ' : ' \u00b7 optional piece of ') + (text(info.entry.name) || 'the widget'))}">${info.required ? icon('fa-lock') : ''}${esc(info.label)}</span>` : ''}
          </button>`);
          if (node.type === 'frame') level(arr(node.children), depth + 1);
        });
      })(arr(obj(page).children), 0);
      host.innerHTML = `<div class="fmpe-rail"><div class="fmpe-layers">${rows.join('') || '<div class="fmpe-empty">Nothing on this slide yet.</div>'}</div></div>`;
      host.querySelector('.fmpe-layer.sel')?.scrollIntoView({ block: 'nearest' });
      if (host.dataset.fmpeWired) return;
      host.dataset.fmpeWired = '1';
      host.addEventListener('click', (event) => { const row = event.target.closest('[data-fmpe-layer]'); if (row) visual.select([row.dataset.fmpeLayer]); });
      host.addEventListener('pointerover', (event) => { const row = event.target.closest('[data-fmpe-layer]'); if (row) spotlight(nodeEl(row.dataset.fmpeLayer), '', false); });
      host.addEventListener('pointerout', (event) => { if (event.target.closest('[data-fmpe-layer]')) spot.hidden = true; });
    }

    const railTab = (kind, label, iconName, order, render) => ({
      id: kind, label, icon: iconName, order,
      render(host) { railHost = { kind, host }; render(host); }
    });

    // ----------------------------------------------------------------- mount
    /** Panels follow the document: one refresh per frame, whatever changed. */
    function refresh() {
      if (queued || destroyed) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (destroyed || !visual) return;
        hoverDoc = null;
        renderAnimate();
        if (railHost && railHost.host.isConnected && railHost.kind === 'layers' && visual.getChromeTab() === 'layers') renderLayers(railHost.host);
      });
    }

    visual = global.FMVisualEditor.mount(root, {
      document: opts.document ? pinBackgrounds(clone(opts.document)) : blankDocument(),
      profile: 'designer', mode: 'visual', allowedModes: ['visual'],
      theme: opts.theme, themeContext: opts.themeContext, media: opts.media, catalog: opts.catalog,
      resolveScope: opts.scope || undefined, dataPreview: !!opts.scope,
      singlePage: true, keepSidePanelOnSelect: true, inspectTabLabel: 'Design',
      sidePanels: [{ id: 'animate', label: 'Animate', render(host) { animHost = host; wireAnimate(host); renderAnimate(); } }],
      initialSidePanel: opts.initialSidePanel || 'inspect',
      inspectorSections, fieldKinds: { action: taps.actionField }, nodeShown: taps.onCanvas,
      shell: opts.shell({ panel: 'closed' }),
      agentEnabled: !!opts.agent,
      ...(opts.agent ? { documentActions: { agent: ({ task } = {}) => opts.agent.ask(text(task)) } } : {}),
      onChange(doc, meta) { if (typeof opts.onChange === 'function') opts.onChange(doc, meta); askSites(doc); },
      chrome: Object.assign({}, obj(opts.chrome), {
        contentKind: 'document', palette: opts.palette,
        tabs: ['widgets', 'elements', 'media', 'text', 'brand', 'layers'], picker,
        customTabs: [railTab('layers', 'Layers', 'fa-layer-group', 75, renderLayers)],
        collection: { singular: 'Slide', plural: 'Slides' },
        pages, markup: null, qr: null
      })
    });

    const column = visual.root.querySelector('.fmwe-ch-canvas-column');
    if (column) {
      banner = document.createElement('div');
      banner.className = 'fmpe-banner';
      banner.hidden = true;
      banner.addEventListener('click', (event) => { if (event.target.closest('[data-fmpe-preview-off]')) setStepPreview(null); else if (event.target.closest('[data-fmpe-banner-done]') && ask) ask.run(); });
      column.appendChild(banner);
    }
    const canvas = visual.root.querySelector('.fmde-canvas');
    if (canvas) taps.wire(canvas);
    canvas?.addEventListener('pointermove', onCanvasMove);
    canvas?.addEventListener('pointerleave', () => { spot.hidden = true; });
    canvas?.addEventListener('pointerdown', () => { spot.hidden = true; stopPlaying(); }, true);
    canvas?.addEventListener('scroll', () => { spot.hidden = true; }, { passive: true });
    visual.on('render', () => { spot.hidden = true; decorateCanvas(); refresh(); });
    visual.on('selection', () => { spot.hidden = true; taps.decorate(); trimEdges(); refresh(); });
    visual.on('page', (id) => { stepPreview = null; visual.refreshPicker?.(); stopPlaying(); taps.stopPicking(); taps.stopEditing(true); taps.settlePopup(id); decorateCanvas(); visual.refreshPages(); refresh(); });
    // PageUp / PageDown walk the deck when nothing is being typed.
    const onKey = (event) => {
      if (player || event.defaultPrevented || !['PageDown', 'PageUp'].includes(event.key) || event.target.closest('input,textarea,select,[contenteditable="true"]')) return;
      const doc = getDoc(), next = slidesOf(doc)[pageIndex(doc) + (event.key === 'PageDown' ? 1 : -1)];
      if (next) { event.preventDefault(); visual.showPage(next.id); }
    };
    root.addEventListener('keydown', onKey);
    // Undo works right after something was placed or removed too, when nothing on the page has the focus.
    const onUndo = (event) => {
      const key = String(event.key).toLowerCase();
      if (player || event.defaultPrevented || event.altKey || !(event.ctrlKey || event.metaKey) || !['z', 'y'].includes(key) || !root.isConnected) return;
      const from = event.target; if (from !== document.body && !root.contains(from) || from.closest?.('input,textarea,select,[contenteditable="true"],.fmde-root')) return;
      event.preventDefault(); if (key === 'y' || event.shiftKey) visual.redo(); else visual.undo();
    };
    document.addEventListener('keydown', onUndo);
    requestAnimationFrame(() => { if (!destroyed) { visual.refreshPages(); decorateCanvas(); } });

    return {
      root,
      editor: visual,
      getDocument: getDoc,
      setDocument(next, setOptions) { stepPreview = null; visual.setDocument(next, setOptions); refresh(); },
      apply: (command) => visual.apply(command),
      undo: () => visual.undo(),
      redo: () => visual.redo(),
      select: (ids) => visual.select(ids),
      selection: () => visual.selection(),
      /** What is selected, as a person would call it: { id, kind, name }, or null. */
      selected() {
        const ids = visual.selection(), node = ids.length ? findNode(getDoc(), ids[0]) : null;
        return node ? { id: ids.join(','), kind: node.type, name: (text(nodeEl(ids[0])?.innerText).replace(/\s+/g, ' ') || nodeName(node)).slice(0, 80) } : null;
      },
      currentSlide: currentId,
      showSlide: (id) => visual.showPage(id),
      /** Preview the current slide after `count` steps (null shows everything). */
      previewStep(count) { stepPreview = count === null || count === undefined ? null : Number(count); decorateCanvas(); syncChips(); renderAnimate(); return stepPreview; },
      openAnimate: () => visual.openSidePanel('animate'),
      insertWidget: insertAssembly,
      insertButton, insertStarter,
      /** A new pop-up under this slide and the canvas on it: { style, template, name }; `opener`: the element that opens it. */
      newPopup: (options) => { const opener = text(obj(options).opener); return taps.newPopup(options, opener ? (action) => [{ type: 'node.set', node_id: opener, prop: 'props.action', value: action }] : null); },
      setPopup: taps.setPopup, renamePopup: taps.renamePopup, copyPopup: taps.copyPopup, removePopup: taps.removePopup, fillPopup: taps.fillPopup,
      /** A file that never arrived: whatever shows it is empty again. */
      dropMedia(id) {
        const commands = [], doc = getDoc(), without = (value) => (Array.isArray(value) ? value.map(without).filter((entry) => entry !== null) : value && typeof value === 'object' ? (value.media_id === id ? null : Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, without(entry)]))) : value);
        M.walkNodes(doc, (node) => { ['props', 'style'].forEach((key) => { if (JSON.stringify(obj(node[key])).includes(`"${id}"`)) commands.push({ type: 'node.set', node_id: node.id, prop: key, value: without(node[key]) }); }); });
        return apply(commands, 'media');
      },
      /** Bring one of several (a tab, the back of a card) onto the canvas. */
      openPart: taps.openPart,
      present,
      /** The running player while presenting, else null. */
      player: () => (player ? player.instance : null),
      closePresent() { if (player) player.close(); },
      destroy() {
        if (destroyed) return;
        if (player) player.close();
        destroyed = true;
        clearTimeout(siteTimer);
        stopPlaying();
        taps.destroy();
        cancelAnimationFrame(hoverFrame);
        root.removeEventListener('keydown', onKey); document.removeEventListener('keydown', onUndo);
        if (canvasParts) { try { canvasParts.destroy(); } catch (e) { /* gone */ } }
        visualPanel?.handle.destroy();
        try { visual.destroy(); } catch (e) { /* already gone */ }
        root.remove();
      }
    };
  }

  global.FMPresentationEditor = { version: 1, mount, blankDocument, sampleState, priceSample };
})(typeof window !== 'undefined' ? window : globalThis);

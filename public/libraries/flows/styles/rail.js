/* libraries/flows/styles/rail.js
 * The `rail` style (docs/architecture/flows.md, "The styles"): a large window with the steps in a rail on the left,
 * which becomes a strip of markers when the window is narrow. Data: the `flow_style` library entry `rail`.
 *
 * Presets (`preset`; every other parameter is `preset` unless set, so each part can differ from its preset):
 *   closeout  "Checklist" (labels are by look; ids stay as first stored): lettered markers with a status icon, a header with the flow's icon, title and subtitle over a divider,
 *             "Step C of G" above the step's title, a tinted footer with a status note, 1080 wide, any step any time.
 *             Exactly today's closeout dialog (apps/materials/closeout.js; inventory B2).
 *   wizard    "Sheet", the guided setups' look (setup_sheet, inventory A1): numbered markers with a status line, a sheet with a
 *             badge of the flow's icon and name in its header and the step's title large under it (no title line,
 *             GP-223), a bottom sheet on a phone, the setups' footer (roomy buttons in the brand colour, Back as text,
 *             no status note), 1180 wide, Back and Next.
 *   stepper   "Stepper": numbered steps along the top, a window with a title bar, "Step x of y", roomy buttons and
 *             no note, 1080 wide, Back and Next: a staff task done in order.
 *
 * Each part can differ from its preset: markers (letters, numbers, none), where the steps sit (left, top, bottom, hidden), the step status
 * (icon, a line under the name, none), the frame (window, sheet), the header (title, badge), "Step x of y", the footer
 * (tint, sheet), its note, the size (1080 or 1180 wide, or a custom width and height in px or % of the window with
 * a minimum and maximum, GP-332) and how to move between steps. They are data attributes on the shell, so a change
 * in edit mode redraws in place.
 *
 * Breakpoints follow the window's own width (container queries on the sheet), never the screen. The sheet is
 * min(1080px, 100vw - 28px) wide, so a sheet at most 732px wide is today's 760px screen and 592px is its 620px one. The
 * small reason dialog follows the window it opens in (the dialog element, `fmfrwin`).
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerStyle) return;
  const PRESETS = {
    closeout: { markers: 'letters', step_list: 'left', status: 'icon', frame: 'window', head: 'title', eyebrow: 'on', footer: 'tint', foot_note: 'shown', size: 'wide_1080', navigation: 'free' },
    wizard: { markers: 'numbers', step_list: 'left', status: 'line', frame: 'sheet', head: 'badge', eyebrow: 'off', footer: 'sheet', foot_note: 'hidden', size: 'wide_1180', navigation: 'history' },
    stepper: { markers: 'numbers', step_list: 'top', status: 'icon', frame: 'window', head: 'title', eyebrow: 'on', footer: 'sheet', foot_note: 'hidden', size: 'wide_1080', navigation: 'history' }
  };
  const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
  const STATE_ICON = { ok: 'fa-check', warning: 'fa-triangle-exclamation', unavailable: 'fa-minus' };
  const effective = (params = {}) => {
    const preset = PRESETS[params.preset] || PRESETS.closeout;
    return Object.fromEntries(Object.entries(preset).map(([key, value]) => [key, params[key] && params[key] !== 'preset' ? params[key] : value]));
  };
  /** A step's marker in the rail ('' with no markers). "Step x of y" counts in numbers when there are none. */
  const marker = (settings, index) => settings.markers === 'none' ? '' : settings.markers === 'numbers' ? String(index + 1) : (LETTERS[index] || String(index + 1));
  const counted = (settings, index) => marker(settings, index) || String(index + 1);
  /** The settings as attributes on the shell: everything a parameter changes is drawn from them. */
  const SIZE_VARS = { width: '--fmfr-w', height: '--fmfr-h', min_width: '--fmfr-min-w', max_width: '--fmfr-max-w', min_height: '--fmfr-min-h', max_height: '--fmfr-max-h' };
  /** A custom size (GP-332: `{ width: '960px', max_height: '80%', ... }`) as CSS variables; a percentage is of the window. */
  const applySize = (shell, size) => {
    const custom = !!size && typeof size === 'object';
    for (const [part, name] of Object.entries(SIZE_VARS)) {
      const value = custom ? String(size[part] || '') : '';
      if (value) shell.style.setProperty(name, value.endsWith('%') ? `${parseFloat(value)}${part.includes('width') ? 'vw' : 'vh'}` : value);
      else shell.style.removeProperty(name);
    }
    return custom ? 'custom' : size;
  };
  const apply = (shell, settings) => {
    Object.assign(shell.dataset, { size: applySize(shell, settings.size), markers: settings.markers, steps: settings.step_list, status: settings.status, frame: settings.frame, head: settings.head, eyebrow: settings.eyebrow, footer: settings.footer, note: settings.foot_note });
    shell.closest('dialog')?.setAttribute('data-frame', settings.frame);
  };

  const css = `
dialog.fmfr-dialog{border:0!important;padding:0!important;background:transparent!important;overflow:visible;max-width:none!important;max-height:none!important}
dialog.fmfr-dialog[open]{inset:0!important;width:100vw!important;height:100vh!important;margin:0!important;display:grid;place-items:center;container-type:inline-size;container-name:fmfrwin}
dialog.fmfr-dialog::backdrop{background:rgba(15,23,42,.48);backdrop-filter:blur(5px)}
.fmfr-backdrop-hit{position:absolute;inset:0;z-index:0}
.fmfr-shell{position:relative;z-index:1;background:#fff;border:1px solid rgba(15,23,42,.1);border-radius:16px;box-shadow:0 30px 90px rgba(15,23,42,.3);overflow:hidden;container-type:inline-size;container-name:fmfr;
  width:min(1080px,calc(100vw - 28px));height:min(760px,calc(100vh - 28px));display:grid;grid-template-rows:auto minmax(0,1fr) auto;font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#101828}
.fmfr-shell[data-size="wide_1180"]{width:min(1180px,calc(100vw - 28px))}
.fmfr-shell[data-size="custom"]:not(.is-small){width:min(var(--fmfr-w,1080px),calc(100vw - 28px));height:min(var(--fmfr-h,760px),calc(100vh - 28px));min-width:min(var(--fmfr-min-w,0px),calc(100vw - 28px));max-width:min(var(--fmfr-max-w,100vw),calc(100vw - 28px));min-height:min(var(--fmfr-min-h,0px),calc(100vh - 28px));max-height:min(var(--fmfr-max-h,100vh),calc(100vh - 28px))}
.fmfr-shell.is-inline{width:100%!important;height:min(720px,100%)!important;min-width:0;max-width:none;box-shadow:0 1px 3px rgba(16,24,40,.08),0 12px 34px rgba(16,24,40,.12)!important}
.fmfr-shell.is-small{width:min(460px,calc(100vw - 28px));height:auto;container-type:normal;container-name:none}
.fmfr-head{min-height:62px;padding:13px 16px;border-bottom:1px solid #eaecf0;display:flex;align-items:center;justify-content:space-between;gap:14px}
.fmfr-title{display:flex;align-items:center;gap:10px;min-width:0}
.fmfr-title i{width:34px;height:34px;border-radius:10px;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025));display:grid;place-items:center}
.fmfr-title strong{display:block;font-size:15px;font-weight:1000;color:#101828}
.fmfr-title span{display:block;margin-top:2px;font-size:10px;font-weight:850;color:#667085}
.fmfr-close{width:34px;height:34px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#475467;cursor:pointer}
.fmfr-foot{padding:12px 16px;border-top:1px solid #eaecf0;display:flex;align-items:center;justify-content:space-between;gap:10px;background:#f8fafc}
.fmfr-body{min-height:0;overflow:auto;padding:0}
.fmfr-shell.is-small .fmfr-body{padding:16px}
.fmfr-loading{padding:20px;margin:0;font-size:11px;color:#667085;line-height:1.5}
.fmfr-foot-info{display:flex;align-items:center;gap:10px;min-width:0;font-size:11px;color:#475467}
.fmfr-foot-info .fmf-b{display:contents}
.fmfr-foot-info .fmf-field{display:contents}
.fmfr-foot-info .fmf-field>label{display:none}
.fmfr-foot-info .fmf-field input{width:min(320px,40vw);height:34px;border:1px solid #d0d5dd;border-radius:8px;padding:0 10px;font:inherit;font-size:12px;color:#101828;background:#fff;box-shadow:none;outline:revert;min-width:0}
.fmfr-foot-info .fmf-field input:focus{border-color:#d0d5dd;box-shadow:none;outline:revert}
.fmfr-actions{display:flex;align-items:center;gap:8px}
.fmfr-btn{height:34px;padding:0 14px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:7px;white-space:nowrap}
.fmfr-btn:hover:not(:disabled){background:#f2f4f7}.fmfr-btn:disabled{opacity:.45;cursor:not-allowed}
.fmfr-btn.is-primary{border-color:#079455;background:#079455;color:#fff}.fmfr-btn.is-primary:hover:not(:disabled){background:#067647}
.fmfr-btn.is-danger{border-color:#fda29b;color:#b42318}
.fmfr-error{color:#b42318;font-size:11px;font-weight:650}
.fmfr-layout{display:grid;grid-template-columns:230px minmax(0,1fr);min-height:0;height:100%}
.fmfr-rail{border-right:1px solid #eaecf0;background:#f8fafc;padding:10px;overflow:auto;display:flex;flex-direction:column;gap:3px}
.fmfr-rail button{display:grid;grid-template-columns:22px minmax(0,1fr) 16px;align-items:center;gap:8px;width:100%;padding:8px;border:0;border-radius:9px;background:transparent;color:#344054;font:inherit;font-size:12px;font-weight:700;text-align:left;cursor:pointer}
.fmfr-rail button:hover{background:#eef1f5}.fmfr-rail button[aria-current=step]{background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.08),inset 0 0 0 1px #e4e7ec;color:#101828}
.fmfr-rail button:disabled{cursor:default}
.fmfr-rail .fmfr-letter{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;font-size:10px;font-weight:900;background:#eaecf0;color:#475467;text-transform:uppercase}
.fmfr-rail [data-status=ok] .fmfr-letter{background:#dcfae6;color:#067647}.fmfr-rail [data-status=warning] .fmfr-letter{background:#fef0c7;color:#b54708}.fmfr-rail [data-status=unavailable] .fmfr-letter{background:#f2f4f7;color:#98a2b3}
.fmfr-rail .fmfr-state{font-size:11px}.fmfr-rail [data-status=ok] .fmfr-state{color:#079455}.fmfr-rail [data-status=warning] .fmfr-state{color:#dc6803}.fmfr-rail [data-status=unavailable] .fmfr-state{color:#98a2b3}
.fmfr-rail span.fmfr-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmfr-shell[data-status="none"] .fmfr-state{display:none}
.fmfr-main{min-height:0;overflow:auto;padding:18px 20px;display:flex;flex-direction:column;gap:12px}
.fmfr-step-head{display:flex;align-items:flex-start;gap:12px}.fmfr-step-head>i{flex:none;width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025))}
.fmfr-step-head small{display:block;font-size:10px;font-weight:850;color:#667085;text-transform:uppercase;letter-spacing:.04em}.fmfr-step-head h3{margin:2px 0 0;font-size:16px;font-weight:900}
.fmfr-shell[data-eyebrow="off"] .fmfr-step-head small{display:none}
.fmfr-blocks{display:contents}
.fmfr-main .fmf-b{display:contents}
.fmfr-main .fmf-say{margin:0;padding:0;border:0;background:none;border-radius:0;font-size:11px;font-weight:400;color:#667085;line-height:1.5;white-space:normal}
.fmfr-main .fmf-say::before{content:none}
.fmfr-main .fmf-split{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,.8fr);gap:14px;align-items:start}
.fmfr-main .fmf-split>div{display:flex;flex-direction:column;gap:12px;min-width:0}
.fmfr-main .fmf-row{border:1px solid #eaecf0;border-radius:12px;padding:12px;background:#fff}
.fmfr-main .fmf-widget{display:block}.fmfr-main .fmf-widget-host{min-height:0}
.fmfr-reason{display:grid;gap:8px;padding:16px}.fmfr-reason p{margin:0;font-size:12px;color:#475467;line-height:1.5}.fmfr-reason textarea{min-height:84px;border:1px solid #d0d5dd;border-radius:9px;padding:9px;font:inherit;font-size:12px;resize:vertical}
/* Parameters away from the closeout preset. Markers: none. */
.fmfr-shell[data-markers="none"] .fmfr-letter{display:none}
.fmfr-shell[data-markers="none"] .fmfr-rail button{grid-template-columns:minmax(0,1fr) 16px}
/* Step status: a line under the name, or none (the markers lose their colours too). */
.fmfr-shell:is([data-status="line"],[data-status="none"]) .fmfr-state{display:none}
.fmfr-shell:is([data-status="line"],[data-status="none"]) .fmfr-rail button{grid-template-columns:22px minmax(0,1fr)}
.fmfr-shell:is([data-status="line"],[data-status="none"])[data-markers="none"] .fmfr-rail button{grid-template-columns:minmax(0,1fr)}
.fmfr-shell[data-status="line"] .fmfr-rail span.fmfr-name{padding-bottom:4px;box-shadow:inset 0 -2px 0 #d0d5dd}
.fmfr-shell[data-status="line"] .fmfr-rail [data-status=ok] span.fmfr-name{box-shadow:inset 0 -2px 0 #17b26a}
.fmfr-shell[data-status="line"] .fmfr-rail [data-status=warning] span.fmfr-name{box-shadow:inset 0 -2px 0 #f79009}
.fmfr-shell[data-status="line"] .fmfr-rail [data-status=unavailable] span.fmfr-name{box-shadow:inset 0 -2px 0 #eaecf0}
.fmfr-shell[data-status="none"] .fmfr-rail [data-status] .fmfr-letter{background:#eaecf0;color:#475467}
/* The step list hidden: the step takes the whole window, at every width. */
.fmfr-shell[data-steps="hidden"] .fmfr-rail{display:none}
.fmfr-shell[data-steps="hidden"] .fmfr-layout{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
/* The footer note hidden. */
.fmfr-shell[data-note="hidden"] [data-fmfr-status]{display:none}
/* Frame: a sheet, as guided setups (setup_sheet): rounder, no title line, a soft top, a bottom sheet on a phone. */
dialog.fmfr-dialog[data-frame="sheet"]::backdrop{background:rgba(16,24,40,.55);backdrop-filter:blur(3px)}
.fmfr-shell[data-frame="sheet"]{border:0;border-radius:20px;box-shadow:0 40px 100px rgba(16,24,40,.45);background:linear-gradient(180deg,#fcfcfd,#fff 180px)}
.fmfr-shell[data-frame="sheet"] .fmfr-head{border-bottom:0;min-height:0;padding:16px 20px 8px}
.fmfr-shell[data-frame="sheet"] .fmfr-close{border:0;background:transparent;color:#667085;font-size:16px}
.fmfr-shell[data-frame="sheet"] .fmfr-close:hover{background:#f2f4f7;color:#101828}
.fmfr-shell[data-frame="sheet"] .fmfr-rail{background:transparent;border-right-color:#f2f4f7;padding:8px 10px 10px 20px}
.fmfr-shell[data-frame="sheet"] .fmfr-main{padding:8px 28px 24px}
/* Header: a badge with the flow's icon and name (the setups' "Set up ..."), the step's title large under it. */
.fmfr-shell[data-head="badge"] .fmfr-title{gap:7px;padding:5px 11px;border-radius:999px;background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary,#d93025);min-width:0}
.fmfr-shell[data-head="badge"] .fmfr-title i{width:auto;height:auto;border-radius:0;background:none;color:inherit;font-size:12px;display:inline-block}
.fmfr-shell[data-head="badge"] .fmfr-title strong{font-size:12px;font-weight:700;color:inherit;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fmfr-shell[data-head="badge"] .fmfr-title span{display:none!important}
.fmfr-shell[data-head="badge"] .fmfr-step-head>i{display:none}
.fmfr-shell[data-head="badge"] .fmfr-step-head h3{margin:4px 0 0;font-size:clamp(18px,2vw,22px);line-height:1.2;letter-spacing:-.02em;font-weight:780}
/* Footer: the setups' (white, roomy buttons, the primary in the brand colour, Back as text). */
.fmfr-shell[data-footer="sheet"] .fmfr-foot{background:#fff;border-top-color:#f2f4f7;padding:14px 20px}
.fmfr-shell[data-footer="sheet"] .fmfr-foot-info{font-size:12.5px;color:#667085}
.fmfr-shell[data-footer="sheet"] .fmfr-actions{gap:10px}
.fmfr-shell[data-footer="sheet"] .fmfr-btn{height:40px;padding:0 16px;border-radius:11px;font-size:14px;font-weight:650}
.fmfr-shell[data-footer="sheet"] .fmfr-btn:hover:not(:disabled){background:#f9fafb}
.fmfr-shell[data-footer="sheet"] .fmfr-btn.is-primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff);box-shadow:0 6px 16px rgba(var(--primary-rgb,217,48,37),.25)}
.fmfr-shell[data-footer="sheet"] .fmfr-btn.is-primary:hover:not(:disabled){background:var(--primary,#d93025);filter:brightness(1.05)}
.fmfr-shell[data-footer="sheet"] .fmfr-btn[data-fmfr-nav="back"]{border-color:transparent;background:transparent;color:#667085}
.fmfr-shell[data-footer="sheet"] .fmfr-btn[data-fmfr-nav="back"] i{display:none}
/* The steps along the top or the bottom: a strip across the window, each step a pill with its marker, name and
   status; the step under it takes the whole width. On a narrow window the strip shows the markers only, as the rail's. */
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-layout{grid-template-columns:minmax(0,1fr)}
.fmfr-shell[data-steps="top"] .fmfr-layout{grid-template-rows:auto minmax(0,1fr)}
.fmfr-shell[data-steps="bottom"] .fmfr-layout{grid-template-rows:minmax(0,1fr) auto}
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail{flex-direction:row;align-items:center;gap:4px;padding:8px 16px;border-right:0;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin}
.fmfr-shell[data-steps="top"] .fmfr-rail{border-bottom:1px solid #eaecf0}
.fmfr-shell[data-steps="bottom"] .fmfr-rail{order:2;border-top:1px solid #eaecf0;border-bottom:0}
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail button{display:inline-flex;align-items:center;gap:7px;width:auto;flex:0 1 auto;min-width:0;padding:7px 10px 7px 7px}
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail button[aria-current=step]{flex-shrink:0}
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"])[data-markers="none"] .fmfr-rail button{padding-left:12px}
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail span.fmfr-name{min-width:0}
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail .fmfr-state{flex:none}
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail .fmfr-letter{flex:none}
.fmfr-shell:is([data-steps="top"],[data-steps="bottom"])[data-markers="none"] .fmfr-rail button{flex:none}
.fmfr-shell[data-frame="sheet"]:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail{padding:6px 20px 8px;border-color:#f2f4f7}
@container fmfr (max-width:732px){.fmfr-main .fmf-split{grid-template-columns:1fr}.fmfr-layout{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr)}.fmfr-rail{flex-direction:row;overflow-x:auto;border-right:0;border-bottom:1px solid #eaecf0}.fmfr-rail button{width:auto;grid-template-columns:22px auto}.fmfr-rail .fmfr-state{display:none}.fmfr-foot-info .fmf-field input{width:40vw}}
@container fmfr (max-width:592px){.fmfr-foot{align-items:stretch;flex-direction:column-reverse}}
@container fmfrwin (max-width:620px){.fmfr-shell.is-small .fmfr-foot{align-items:stretch;flex-direction:column-reverse}}
@container fmfr (max-width:732px){.fmfr-shell:is([data-status="line"],[data-status="none"]) .fmfr-rail button{grid-template-columns:22px}.fmfr-shell:is([data-status="line"],[data-status="none"]) .fmfr-rail span.fmfr-name{display:none}.fmfr-shell:is([data-status="line"],[data-status="none"])[data-markers="none"] .fmfr-rail span.fmfr-name{display:block}.fmfr-shell[data-markers="none"] .fmfr-rail button,.fmfr-shell:is([data-status="line"],[data-status="none"])[data-markers="none"] .fmfr-rail button{grid-template-columns:auto;flex:none}.fmfr-shell[data-markers="none"] .fmfr-rail span.fmfr-name{overflow:visible}.fmfr-shell[data-frame="sheet"] .fmfr-rail{padding:8px 12px;border-bottom-color:#f2f4f7}.fmfr-shell[data-frame="sheet"] .fmfr-main{padding:8px 16px 20px}.fmfr-shell[data-footer="sheet"] .fmfr-foot{padding:10px 12px}}
@container fmfr (max-width:732px){.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail{padding:10px}.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]):not([data-markers="none"]) .fmfr-rail span.fmfr-name{display:none}.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]):not([data-markers="none"]) .fmfr-rail button{padding:8px}.fmfr-shell:is([data-steps="top"],[data-steps="bottom"]) .fmfr-rail .fmfr-state{display:none}}
@container fmfrwin (max-width:560px){dialog.fmfr-dialog[open][data-frame="sheet"]{place-items:end center}.fmfr-shell[data-frame="sheet"]:not(.is-small){width:100vw;height:calc(100vh - 40px);min-width:0;max-width:none;min-height:0;max-height:none;border-radius:20px 20px 0 0}}
`;

  /** The window itself: its header, the steps and the footer. */
  const shellHtml = ({ icon, small, esc, L }) => `<div class="fmfr-shell${small ? ' is-small' : ''}" role="document"><div class="fmfr-head"><div class="fmfr-title"><i class="fas ${esc(icon)}" aria-hidden="true"></i><div><strong></strong><span></span></div></div><button type="button" class="fmfr-close" data-fmfr-close aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div><div class="fmfr-body" data-fmfr-body></div><div class="fmfr-foot" data-fmfr-foot></div></div>`;
  /** The same window drawn in a page instead of over it: an editor's preview shows all of it, its footer too. */
  function inline(host, settings, { flow, esc, L }){
    host.innerHTML = shellHtml({ icon: flow?.icon || 'fa-diagram-project', small: false, esc, L });
    const shell = host.firstElementChild; shell.classList.add('is-inline'); apply(shell, settings);
    shell.querySelector('[data-fmfr-close]').inert = true;
    return { shell, body: shell.querySelector('[data-fmfr-body]'), foot: shell.querySelector('[data-fmfr-foot]'), title(text, sub){ shell.querySelector('.fmfr-title strong').textContent = text || ''; const span = shell.querySelector('.fmfr-title span'); span.textContent = sub || ''; span.style.display = sub ? '' : 'none'; } };
  }

  /** A dialog of the rail's look: `{ node, shell, body, foot, title(text, subtitle), close }`. Escape and the X close it. */
  function dialog({ title = '', subtitle = '', icon = 'fa-diagram-project', small = false, settings = PRESETS.closeout, onClose, esc, L }){
    const node = document.createElement('dialog');
    node.className = 'fmfr-dialog';
    node.innerHTML = `<div class="fmfr-backdrop-hit" data-fmfr-close aria-hidden="true"></div>${shellHtml({ icon, small, esc, L })}`;
    const shell = node.querySelector('.fmfr-shell');
    const set = (text, sub) => { shell.querySelector('.fmfr-title strong').textContent = text || ''; const span = shell.querySelector('.fmfr-title span'); span.textContent = sub || ''; span.style.display = sub ? '' : 'none'; };
    set(title, subtitle);
    (document.querySelector('[data-fm-flow-portal]') || document.body).append(node);
    if (!small) apply(shell, settings);
    let closed = false;
    const close = () => { if (closed) return; closed = true; onClose?.(); node.close?.(); node.remove(); };
    node.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    node.querySelectorAll('[data-fmfr-close]').forEach((button) => button.addEventListener('click', close));
    if (node.showModal) node.showModal(); else node.setAttribute('open', '');
    return { node, modal: node, shell, body: node.querySelector('[data-fmfr-body]'), foot: node.querySelector('[data-fmfr-foot]'), title: set, close };
  }

  F.registerStyle('rail', {
    css,
    /** What each preset sets (edit mode shows every parameter's resolved value, and picking a preset sets them all). */
    presets: PRESETS,
    /** The window a rail flow plays in (FirstMateFlows.open with `style: 'rail'`). */
    window(options){
      const win = dialog({ title: options.label, subtitle: options.subtitle || '', icon: options.icon || 'fa-diagram-project', settings: effective(options.params), onClose: options.onClose, esc: options.esc, L: options.L });
      win.body.innerHTML = `<div class="fmfr-loading">${options.esc(options.L('rail_loading', 'Checking the project…'))}</div>`;
      return win;
    },
    mount(host, ctx){
      const { esc } = F.util;
      const L = F.util.L;
      const settings = effective(ctx.params);
      const win = ctx.window || (ctx.preview && !host.closest('.fmfr-shell') ? inline(host, settings, { flow: ctx.flow, esc, L }) : null);
      if (win && !ctx.window) host = win.body;
      const shell = win?.shell || host.closest('.fmfr-shell');
      const foot = win?.foot || null;
      let rootEl = null, outline = [], current = '', footInfo = null;
      if (shell) apply(shell, settings);
      const free = settings.navigation === 'free';
      const onClick = (event) => {
        const step = event.target.closest('[data-fmfr-step]');
        if (step && rootEl?.contains(step) && free) return ctx.handlers.jump?.(step.dataset.fmfrStep);
        const button = event.target.closest('[data-fmfr-nav]');
        if (!button || !(rootEl?.contains(button) || foot?.contains(button))) return;
        if (button.dataset.fmfrNav === 'back') return ctx.handlers.back();
        if (button.dataset.fmfrNav === 'next') return ctx.handlers.next();
        if (button.dataset.fmfrNav === 'restart') return ctx.handlers.restart();
        const action = (lastNav?.actions || []).find((entry) => entry.id === button.dataset.fmfrNav);
        action?.press();
      };
      host.addEventListener('click', onClick);
      foot?.addEventListener('click', onClick);
      let lastNav = null;
      const markerOf = (id) => { const index = outline.findIndex((entry) => entry.id === id); return index < 0 ? '' : marker(settings, index); };
      const rail = () => `<nav class="fmfr-rail" aria-label="${esc(L('rail_steps', 'Steps'))}">${outline.map((entry, index) => `<button type="button" data-fmfr-step="${esc(entry.id)}" data-status="${esc(entry.status || 'unavailable')}" ${entry.id === current ? 'aria-current="step"' : ''}${free ? '' : ' disabled'}><span class="fmfr-letter">${esc(marker(settings, index))}</span><span class="fmfr-name">${esc(entry.title)}</span><i class="fas ${STATE_ICON[entry.status] || 'fa-minus'} fmfr-state" aria-hidden="true"></i></button>`).join('')}</nav>`;
      return {
        surfaceEl: shell || host,
        /** No first field is focused when a step shows: the window opens as today's did, with nothing focused in it. */
        autofocus: false,
        marker: markerOf,
        show(stepEl, info){
          outline = Array.isArray(info.outline) && info.outline.length ? info.outline : [{ id: info.step.id, title: info.title }];
          current = info.step.id;
          if (win) win.title(ctx.flow?.name || info.title, info.who || '');
          const index = Math.max(0, outline.findIndex((entry) => entry.id === current));
          const last = outline.length - 1;
          host.innerHTML = `<div class="fmfr-layout" data-step="${esc(current)}">${rail()}<div class="fmfr-main"><div class="fmfr-step-head"><i class="fas ${esc(info.step.icon || 'fa-circle')}" aria-hidden="true"></i><div><small>${esc(L('rail_step_of', 'Step {x} of {y}', { x: counted(settings, index).toUpperCase(), y: counted(settings, last).toUpperCase() }).replace('{x}', counted(settings, index).toUpperCase()).replace('{y}', counted(settings, last).toUpperCase()))}</small><h3>${esc(info.title)}</h3></div></div><div class="fmfr-blocks"></div></div></div>`;
          rootEl = host.firstElementChild;
          rootEl.querySelector('.fmfr-blocks').replaceWith(stepEl);
          stepEl.classList.add('fmfr-blocks');
          // A strip of steps wider than the window (a phone with no markers) scrolls to the step on screen.
          const strip = rootEl.querySelector('.fmfr-rail'), here = strip?.querySelector('[aria-current=step]');
          if ((settings.markers === 'none' || settings.step_list === 'top' || settings.step_list === 'bottom') && strip && here && strip.scrollWidth > strip.clientWidth + 1) strip.scrollLeft = Math.max(0, here.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft - (strip.clientWidth - here.offsetWidth) / 2);
          if (foot) { foot.innerHTML = '<div class="fmfr-foot-info"></div><div class="fmfr-actions"></div>'; footInfo = foot.querySelector('.fmfr-foot-info'); }
        },
        /** Where blocks placed in the footer go (the note on the last step). */
        footerSlot(){ return footInfo; },
        /**
         * Back, the step's button actions, Next. `state`: { canBack, canNext, busy, error, status, actions: [{ id, label,
         * icon, tone, enabled, busy, press }] }. With a primary action on the step, Next is not primary.
         */
        nav(state){
          lastNav = state;
          if (!foot) return;
          if (state.previewEnd) {
            const outcome = state.previewEnd.outcome;
            foot.innerHTML = `<div class="fmfr-foot-info">${outcome ? `<span class="fmf-outcome" style="background:${esc(outcome.color)}">${esc(outcome.label)}</span>` : esc(L('preview_end', 'The flow ends here.'))}</div><div class="fmfr-actions"><button type="button" class="fmfr-btn is-primary" data-fmfr-nav="restart">${esc(L('start_over', 'Start over'))}</button></div>`;
            return;
          }
          const info = foot.querySelector('.fmfr-foot-info'), actions = foot.querySelector('.fmfr-actions');
          if (!info || !actions) return;
          // The status note shows unless a block was placed in the footer (it takes the note's place).
          const placed = [...info.querySelectorAll('.fmf-b')].some((box) => box.childElementCount > 0);
          info.querySelector('[data-fmfr-status]')?.remove();
          if (!placed && state.status) info.insertAdjacentHTML('beforeend', `<span data-fmfr-status>${esc(state.status)}</span>`);
          const primary = (state.actions || []).some((action) => action.tone === 'primary');
          const button = (action) => `<button type="button" class="fmfr-btn${action.tone === 'primary' ? ' is-primary' : action.tone === 'danger' ? ' is-danger' : ''}" data-fmfr-nav="${esc(action.id)}" ${action.enabled && !state.busy ? '' : 'disabled'}>${action.icon ? `<i class="fas ${esc(action.icon)}" aria-hidden="true"></i>` : ''}<span>${esc(action.label)}</span></button>`;
          actions.innerHTML = `<span class="fmfr-error" role="alert">${esc(state.error || '')}</span>${state.canBack ? `<button type="button" class="fmfr-btn" data-fmfr-nav="back"><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('back', 'Back'))}</button>` : ''}${(state.actions || []).map(button).join('')}${state.canNext ? `<button type="button" class="fmfr-btn${primary ? '' : ' is-primary'}" data-fmfr-nav="next" ${state.busy ? 'disabled' : ''}>${esc(L('next', 'Next'))}<i class="fas fa-arrow-right" aria-hidden="true"></i></button>` : ''}`;
        },
        /** A reason asked before an action (Reopen…, Cancel the rest…): resolves to the reason, or '' when cancelled. */
        prompt(spec){
          return new Promise((resolve) => {
            const view = dialog({ title: spec.title, icon: 'fa-unlock', small: true, esc, L, onClose: () => finish('') });
            view.body.innerHTML = `<div class="fmfr-reason"><p>${esc(spec.body)}</p><textarea data-fmfr-reason placeholder="${esc(spec.placeholder || '')}" aria-label="${esc(L('reason', 'Reason'))}"></textarea><span class="fmfr-error" data-fmfr-error></span></div>`;
            view.foot.innerHTML = `<span></span><div class="fmfr-actions"><button type="button" class="fmfr-btn" data-fmfr-cancel>${esc(L('cancel', 'Cancel'))}</button><button type="button" class="fmfr-btn is-danger" data-fmfr-ok>${esc(spec.confirm || L('confirm', 'Confirm'))}</button></div>`;
            const input = view.node.querySelector('[data-fmfr-reason]');
            let done = false;
            function finish(value){ if (done) return; done = true; view.close(); resolve(value); }
            view.node.querySelector('[data-fmfr-cancel]').onclick = () => finish('');
            view.node.querySelector('[data-fmfr-ok]').onclick = () => { const reason = input.value.trim(); if (reason.length < 3) { view.node.querySelector('[data-fmfr-error]').textContent = spec.error || L('reason_needed', 'Say why, so it is recorded with a reason.'); return; } finish(reason); };
            setTimeout(() => input.focus(), 30);
          });
        },
        done(info){ host.innerHTML = `<div class="fmfr-loading">${esc(info?.test ? L('test_done', 'Test run finished. Nothing was saved.') : L('done', 'Done. Everything is saved.'))}</div>`; if (foot) foot.innerHTML = ''; },
        title(text){ const h = rootEl?.querySelector('.fmfr-step-head h3'); if (h) h.textContent = text; },
        agent(){ return null; },
        get root(){ return rootEl; },
        destroy(){ host.removeEventListener('click', onClick); foot?.removeEventListener('click', onClick); }
      };
    }
  });
})();

/* libraries/apps/app-studio/styles.js
 * App Studio's styles (docs/architecture/app-studio.md, "The Studio"). Layout follows the space each pane has
 * (container queries), never the screen.
 */
(function () {
  'use strict';
  if (document.getElementById('fmAppStudioStyles')) return;
  const style = document.createElement('style');
  style.id = 'fmAppStudioStyles';
  style.textContent = `
  .aps{--aps-line:#e4e7ec;--aps-soft:#f8fafc;--aps-ink:#101828;--aps-ink-2:#344054;--aps-mute:#667085;--aps-faint:#98a2b3;display:flex;flex-direction:column;height:100%;min-height:0;background:var(--bg,#f0f2f5);color:var(--aps-ink);font-size:13px;line-height:1.45}
  .aps *{box-sizing:border-box}
  .aps button{font-family:inherit}
  .aps-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;padding:7px 12px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:var(--aps-ink-2);font-size:12px;font-weight:600;line-height:1.2;white-space:nowrap;cursor:pointer;transition:background .14s,border-color .14s,color .14s}
  .aps-btn:hover{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025))}
  .aps-btn[disabled]{opacity:.55;cursor:not-allowed;pointer-events:none}
  .aps-btn[hidden]{display:none}
  .aps-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff);box-shadow:0 6px 16px rgba(var(--primary-rgb,217,48,37),.2)}
  .aps-btn.primary:hover{background:var(--primary-dark,#b0261e);border-color:var(--primary-dark,#b0261e);color:var(--on-primary,#fff)}
  .aps-btn.ghost{border-color:transparent;background:transparent;color:var(--aps-mute)}
  .aps-btn.ghost:hover{background:rgba(16,24,40,.06);color:var(--aps-ink)}
  .aps-btn.danger{color:#b42318;border-color:#fda29b}
  .aps-btn.danger:hover{background:#fef3f2;color:#b42318;border-color:#f97066}
  .aps-btn.small{min-height:28px;padding:4px 9px;font-size:11px}
  .aps-btn.icon{width:34px;padding:0}.aps-btn.small.icon{width:28px}
  .aps-input,.aps-select,.aps-textarea{width:100%;min-width:0;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:var(--aps-ink);font:inherit;font-size:13px;outline:none;transition:border-color .14s,box-shadow .14s}
  .aps-input,.aps-select{height:36px;padding:0 10px}
  .aps-textarea{padding:9px 10px;min-height:84px;line-height:1.45;resize:vertical}
  .aps-input:focus,.aps-select:focus,.aps-textarea:focus{border-color:rgba(var(--primary-rgb,217,48,37),.42);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.09)}
  .aps-label{display:block;margin-bottom:6px;color:var(--aps-mute);font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
  .aps-hint{color:var(--aps-mute);font-size:12px;line-height:1.45}
  .aps-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;background:#f2f4f7;color:var(--aps-ink-2);font-size:11px;font-weight:700;line-height:1.5;white-space:nowrap}
  .aps-pill.live{background:#ecfdf3;color:#067647}.aps-pill.draft{background:#fffaeb;color:#b54708}.aps-pill.off{background:#f2f4f7;color:#667085}.aps-pill.bad{background:#fef3f2;color:#b42318}.aps-pill.info{background:#eff8ff;color:#175cd3}
  .aps-spin{display:inline-block;width:16px;height:16px;border-radius:50%;border:2px solid rgba(16,24,40,.14);border-top-color:var(--primary,#d93025);animation:aps-spin .8s linear infinite;flex:none}
  @keyframes aps-spin{to{transform:rotate(360deg)}}
  .aps-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;flex:1 1 auto;padding:36px 20px;text-align:center;color:var(--aps-mute)}
  .aps-empty>i{display:grid;place-items:center;width:48px;height:48px;border-radius:14px;background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025));font-size:20px}
  .aps-empty strong{color:var(--aps-ink);font-size:15px}
  .aps-empty p{margin:0;max-width:48ch}
  .aps-notice{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid #b2ddff;border-radius:10px;background:#eff8ff;color:#1849a9;line-height:1.4}
  .aps-notice.warn{border-color:#fedf89;background:#fffaeb;color:#93370d}.aps-notice.bad{border-color:#fecdca;background:#fef3f2;color:#b42318}.aps-notice.good{border-color:#abefc6;background:#ecfdf3;color:#067647}
  .aps-notice>i{margin-top:2px}

  /* --- Home: the organization's apps */
  .aps-home{flex:1 1 auto;min-height:0;overflow:auto;padding:0 22px 22px;container-type:inline-size}
  .aps-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(280px,100%),1fr));gap:16px}
  .aps-card{position:relative;display:flex;flex-direction:column;gap:10px;padding:16px;border:1px solid var(--aps-line);border-radius:16px;background:#fff;text-align:left;cursor:pointer;transition:border-color .14s,box-shadow .14s,transform .14s;min-width:0}
  .aps-card:hover{border-color:rgba(var(--primary-rgb,217,48,37),.45);box-shadow:0 10px 30px rgba(0,0,0,.07);transform:translateY(-1px)}
  .aps-card:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#d93025));outline-offset:2px}
  .aps-card-top{display:flex;align-items:center;gap:12px;min-width:0}
  .aps-app-icon{display:grid;place-items:center;flex:none;width:42px;height:42px;border-radius:12px;background:var(--aps-app,#4f46e5);color:#fff;font-size:18px}
  .aps-app-icon.small{width:28px;height:28px;border-radius:8px;font-size:13px}
  .aps-card-title{font-size:15px;font-weight:700;color:var(--aps-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .aps-card-text{color:var(--aps-mute);font-size:12px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:35px}
  .aps-card-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--aps-faint);font-size:11px}
  .aps-card.new{align-items:center;justify-content:center;border-style:dashed;background:transparent;color:var(--aps-mute);min-height:150px;gap:8px}
  .aps-card.new i{font-size:20px;color:var(--primary-readable,var(--primary,#d93025))}
  .aps-card.new strong{color:var(--aps-ink);font-size:14px}

  /* --- Dialogs */
  .aps-overlay,.aps-overlay *{box-sizing:border-box}
  .aps-overlay{--aps-line:#e4e7ec;--aps-soft:#f8fafc;--aps-ink:#101828;--aps-ink-2:#344054;--aps-mute:#667085;--aps-faint:#98a2b3;color:#101828;font-size:13px;line-height:1.45}
  .aps-overlay button{font-family:inherit}
  .aps-overlay{position:fixed;inset:0;z-index:2147483300;display:grid;place-items:center;padding:20px;background:rgba(16,24,40,.5);animation:aps-fade .16s ease}
  .aps-dialog{display:flex;flex-direction:column;width:min(760px,100%);max-height:min(88vh,100%);border-radius:18px;background:#fff;box-shadow:0 30px 80px rgba(16,24,40,.32);overflow:hidden;animation:aps-rise .18s ease}
  .aps-dialog.narrow{width:min(520px,100%)}
  .aps-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--aps-line)}
  .aps-dialog-head h2{margin:0;font-size:17px;font-weight:700}
  .aps-dialog-body{display:flex;flex-direction:column;gap:16px;padding:20px;overflow:auto}
  .aps-dialog-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 20px;border-top:1px solid var(--aps-line);background:#fbfcfe}
  .aps-steps{display:flex;gap:6px;align-items:center;color:var(--aps-faint);font-size:11px;font-weight:700}
  .aps-steps i{width:22px;height:4px;border-radius:2px;background:#e4e7ec}.aps-steps i.on{background:var(--primary,#d93025)}
  @keyframes aps-fade{from{opacity:0}}@keyframes aps-rise{from{opacity:0;transform:translateY(8px)}}
  .aps-row{display:flex;gap:12px;align-items:flex-start;min-width:0}
  .aps-row>.grow{flex:1 1 0;min-width:0}
  .aps-icons{display:grid;grid-template-columns:repeat(auto-fill,minmax(36px,1fr));gap:6px}
  .aps-icons button{display:grid;place-items:center;height:36px;border:1px solid var(--aps-line);border-radius:9px;background:#fff;color:var(--aps-ink-2);cursor:pointer}
  .aps-icons button:hover{border-color:#98a2b3}
  .aps-icons button[aria-pressed=true]{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary-readable,var(--primary,#d93025))}
  .aps-swatches{display:flex;gap:8px;flex-wrap:wrap}
  .aps-swatches button{width:28px;height:28px;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 1px #d0d5dd;cursor:pointer;padding:0}
  .aps-swatches button[aria-pressed=true]{box-shadow:0 0 0 2px var(--aps-ink)}

  /* --- Where the app appears: four small moving pictures of FirstMate */
  .aps-places{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:12px}
  .aps-place{display:flex;flex-direction:column;gap:10px;padding:12px;border:1.5px solid var(--aps-line);border-radius:14px;background:#fff;text-align:left;cursor:pointer;transition:border-color .14s,box-shadow .14s}
  .aps-place:hover{border-color:#98a2b3}
  .aps-place[aria-pressed=true]{border-color:var(--primary,#d93025);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.09)}
  .aps-place strong{display:flex;align-items:center;gap:8px;font-size:14px;color:var(--aps-ink)}
  .aps-place strong i.fa-circle-check{margin-left:auto;color:var(--primary-readable,var(--primary,#d93025));opacity:0}
  .aps-place[aria-pressed=true] strong i.fa-circle-check{opacity:1}
  .aps-place span.text{color:var(--aps-mute);font-size:12px;line-height:1.45}
  .aps-mock{position:relative;height:118px;border-radius:10px;background:#eef1f5;overflow:hidden;border:1px solid #e4e7ec}
  .aps-mock b{position:absolute;display:block;border-radius:3px;background:#d5dae2}
  .aps-mock .bar{left:0;right:0;top:0;height:14px;border-radius:0;background:#fff;border-bottom:1px solid #e4e7ec}
  .aps-mock .side{left:0;top:14px;bottom:0;width:22%;border-radius:0;background:#fff;border-right:1px solid #e4e7ec}
  .aps-mock .nav{left:5%;width:12%;height:5px}
  .aps-mock .hot{background:var(--primary,#d93025);animation:aps-pulse 1.8s ease-in-out infinite}
  .aps-mock .page{left:26%;right:4%;top:22px;bottom:8px;background:#fff;border:1px solid #e4e7ec;border-radius:6px}
  .aps-mock .win{left:14%;right:14%;top:20px;bottom:6px;background:#fff;border:1px solid #d0d5dd;border-radius:7px;box-shadow:0 8px 18px rgba(16,24,40,.12)}
  .aps-mock .tab{top:30px;height:6px;width:11%}
  .aps-mock .pane{left:18%;right:18%;top:42px;bottom:12px;background:rgba(var(--primary-rgb,217,48,37),.12);border:1px dashed rgba(var(--primary-rgb,217,48,37),.6);animation:aps-glow 1.8s ease-in-out infinite}
  .aps-mock .tray{right:0;top:14px;bottom:0;width:30%;border-radius:0;background:#fff;border-left:1px solid #d0d5dd;box-shadow:-8px 0 18px rgba(16,24,40,.1);animation:aps-slide 3.2s ease-in-out infinite}
  .aps-mock .dot{top:4px;width:6px;height:6px;border-radius:50%}
  .aps-mock .line{height:4px;background:#e4e7ec}
  .aps-mock .fill{background:rgba(var(--primary-rgb,217,48,37),.12);border:1px dashed rgba(var(--primary-rgb,217,48,37),.6);animation:aps-glow 1.8s ease-in-out infinite}
  @keyframes aps-pulse{0%,100%{opacity:1}50%{opacity:.45}}
  @keyframes aps-glow{0%,100%{background:rgba(var(--primary-rgb,217,48,37),.08)}50%{background:rgba(var(--primary-rgb,217,48,37),.2)}}
  @keyframes aps-slide{0%,12%{transform:translateX(100%)}26%,82%{transform:none}96%,100%{transform:translateX(100%)}}
  @media (prefers-reduced-motion:reduce){.aps-mock .hot,.aps-mock .pane,.aps-mock .fill,.aps-mock .tray{animation:none}.aps-spin{animation-duration:2.4s}}
  .aps-terms{max-height:260px;overflow:auto;padding:14px 16px;border:1px solid var(--aps-line);border-radius:12px;background:var(--aps-soft);color:var(--aps-ink-2);font-size:13px;line-height:1.55}
  .aps-terms p{margin:0 0 10px}.aps-terms p:last-child{margin:0}
  .aps-check{display:flex;gap:9px;align-items:flex-start;color:var(--aps-ink-2);cursor:pointer}
  .aps-check input{margin:3px 0 0;width:16px;height:16px;accent-color:var(--primary,#d93025);flex:none}

  /* --- The workspace: conversations, the conversation, and what you are building */
  .aps-top{flex:none;display:flex;align-items:center;gap:10px;min-height:52px;padding:8px 14px;border-bottom:1px solid var(--aps-line);background:#fff}
  .aps-top h1{margin:0;font-size:15px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .aps-top .spacer{flex:1 1 auto}
  .aps-work{flex:1 1 auto;min-height:0;display:flex;background:#fff;position:relative;overflow:hidden}
  /* Narrower than three panes: the conversations list is a drawer over the conversation, opened from its header. */
  .aps-threads-tools{display:flex;gap:2px}
  .aps-chat-head{display:none;flex:none;align-items:center;gap:6px;min-width:0;padding:6px 10px;border-bottom:1px solid var(--aps-line)}
  .aps-chat-head .aps-btn:first-child{min-width:0;flex:0 1 auto;color:var(--aps-ink-2);font-size:12px}
  .aps-chat-head .t{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .aps-chat-head .spacer{flex:1 1 auto}
  .aps:not([data-mode=three]) .aps-chat-head{display:flex}
  .aps:not([data-mode=three]) .aps-threads{position:absolute;left:0;top:0;bottom:0;z-index:6;width:min(300px,88%);border-right:1px solid var(--aps-line);transform:translateX(-106%);visibility:hidden;transition:transform .18s ease,visibility 0s .18s}
  .aps:not([data-mode=three]) .aps-work[data-threads=open] .aps-threads{transform:none;visibility:visible;box-shadow:14px 0 40px rgba(16,24,40,.16);transition:transform .18s ease}
  .aps:not([data-mode=three]) .aps-threads+.aps-divider{display:none}
  .aps-scrim{display:none;position:absolute;inset:0;z-index:5;background:rgba(16,24,40,.28)}
  .aps:not([data-mode=three]) .aps-work[data-threads=open] .aps-scrim{display:block}
  /* Room for one pane only: the switch in the top bar chooses between the assistant and the app. */
  .aps-switch{display:none;flex:none;padding:2px;border:1px solid var(--aps-line);border-radius:9px;background:var(--aps-soft)}
  .aps-switch button{display:inline-flex;align-items:center;gap:6px;min-height:28px;padding:4px 10px;border:0;border-radius:7px;background:transparent;color:var(--aps-mute);font-size:12px;font-weight:600;cursor:pointer}
  .aps-switch button[aria-selected=true]{background:#fff;color:var(--aps-ink);box-shadow:0 1px 3px rgba(16,24,40,.12)}
  .aps[data-mode=stack] .aps-switch{display:inline-flex}
  .aps[data-mode=stack] .aps-chat+.aps-divider{display:none}
  .aps[data-mode=stack] .aps-side{flex:1 1 auto;border-left:0}
  .aps[data-mode=stack][data-pane=chat] .aps-side,.aps[data-mode=stack][data-pane=app] .aps-chat{display:none}
  .aps[data-mode=stack] .aps-top .aps-pill,.aps[data-mode=stack] .aps-top .aps-btn.primary span{display:none}
  .aps[data-mode=stack] .aps-top .aps-btn.primary{width:34px;padding:0}
  @media (prefers-reduced-motion:reduce){.aps-threads{transition:none!important}}
  .aps-threads{flex:none;display:flex;flex-direction:column;min-width:0;border-right:1px solid var(--aps-line);background:var(--aps-soft)}
  .aps-threads-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 10px 8px 14px;color:var(--aps-mute);font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
  .aps-thread-list{flex:1 1 auto;min-height:0;overflow:auto;padding:0 8px 10px;display:flex;flex-direction:column;gap:2px}
  .aps-thread{display:flex;align-items:center;gap:8px;width:100%;padding:8px 9px;border:0;border-radius:8px;background:transparent;color:var(--aps-ink-2);font-size:13px;text-align:left;cursor:pointer;min-width:0}
  .aps-thread:hover{background:rgba(16,24,40,.05)}
  .aps-thread[aria-current=true]{background:#fff;color:var(--aps-ink);box-shadow:0 0 0 1px var(--aps-line)}
  .aps-thread span.t{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .aps-thread span.w{color:var(--aps-faint);font-size:11px;flex:none}
  .aps-thread .more{opacity:0;border:0;background:transparent;color:var(--aps-mute);padding:2px 4px;border-radius:5px;cursor:pointer;flex:none}
  .aps-thread:hover .more,.aps-thread .more:focus-visible{opacity:1}
  .aps-thread .more:hover{background:rgba(16,24,40,.08);color:var(--aps-ink)}
  .aps-divider{flex:none;width:5px;margin:0 -2px;cursor:col-resize;background:transparent;position:relative;z-index:2}
  .aps-divider:hover,.aps-divider.dragging,.aps-divider:focus-visible{background:rgba(var(--primary-rgb,217,48,37),.35);outline:none}
  .aps-chat{flex:1 1 0;min-width:0;display:flex;flex-direction:column;container-type:inline-size}
  .aps-scroll{flex:1 1 auto;min-height:0;overflow:auto;padding:18px 0 8px;scroll-behavior:smooth}
  .aps-feed{width:min(760px,100% - 36px);margin:0 auto;display:flex;flex-direction:column;gap:18px}
  .aps-user{align-self:flex-end;max-width:86%;padding:10px 13px;border-radius:14px 14px 4px 14px;background:#f2f4f7;color:var(--aps-ink);white-space:pre-wrap;overflow-wrap:anywhere}
  .aps-turn{display:flex;flex-direction:column;gap:8px;min-width:0}
  .aps-worklog{display:flex;flex-direction:column;border:1px solid var(--aps-line);border-radius:12px;background:#fff;overflow:hidden}
  .aps-worklog>button{display:flex;align-items:center;gap:8px;width:100%;padding:8px 11px;border:0;background:var(--aps-soft);color:var(--aps-mute);font-size:12px;font-weight:600;text-align:left;cursor:pointer}
  .aps-worklog>button i.c{margin-left:auto;transition:transform .16s}
  .aps-worklog[data-open=true]>button i.c{transform:rotate(90deg)}
  .aps-worklog ol{list-style:none;margin:0;padding:6px 0;display:none}
  .aps-worklog[data-open=true] ol{display:block}
  .aps-step{display:flex;align-items:flex-start;gap:9px;padding:4px 12px;color:var(--aps-ink-2);font-size:12.5px;line-height:1.45;min-width:0}
  .aps-step>i{width:15px;margin-top:3px;text-align:center;color:var(--aps-faint);font-size:11px;flex:none}
  .aps-step.ok>i{color:#12b76a}.aps-step.bad>i{color:#d92d20}
  .aps-step .l{min-width:0;overflow-wrap:anywhere}
  .aps-step .d{color:var(--aps-faint);margin-left:6px}
  .aps-step button.link{border:0;background:transparent;padding:0;color:inherit;font:inherit;text-align:left;cursor:pointer;text-decoration:underline;text-decoration-color:rgba(16,24,40,.25);text-underline-offset:2px}
  .aps-step button.link:hover{color:var(--primary-readable,var(--primary,#d93025))}
  .aps-step.say{color:var(--aps-mute);font-style:normal}
  .aps-step img{display:block;margin-top:6px;width:min(280px,100%);border:1px solid var(--aps-line);border-radius:8px;cursor:zoom-in}
  .aps-answer{color:var(--aps-ink);font-size:14px;line-height:1.6;overflow-wrap:anywhere;min-width:0}
  .aps-answer>:first-child{margin-top:0}.aps-answer>:last-child{margin-bottom:0}
  .aps-answer p{margin:0 0 10px}.aps-answer ul,.aps-answer ol{margin:0 0 10px;padding-left:22px}.aps-answer li{margin:2px 0}
  .aps-answer h1,.aps-answer h2,.aps-answer h3{margin:14px 0 6px;font-size:15px;font-weight:700}
  .aps-answer code{padding:1px 5px;border-radius:5px;background:#f2f4f7;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
  .aps-answer pre{margin:0 0 10px;padding:10px 12px;border:1px solid var(--aps-line);border-radius:10px;background:#f8fafc;color:#1f2937;overflow:auto}
  .aps-answer pre code{padding:0;background:transparent;color:inherit}
  .aps-answer a{color:var(--primary-readable,var(--primary,#d93025))}
  .aps-changes{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .aps-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border:1px solid var(--aps-line);border-radius:999px;background:#fff;color:var(--aps-ink-2);font-size:11.5px;font-weight:600;cursor:pointer;max-width:100%}
  .aps-chip:hover{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025))}
  .aps-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .aps-chip .add{color:#067647}.aps-chip .del{color:#b42318}
  .aps-status{display:flex;align-items:center;gap:8px;color:var(--aps-mute);font-size:12.5px}
  .aps-welcome{display:flex;flex-direction:column;align-items:center;gap:10px;padding:8vh 0 0;text-align:center;color:var(--aps-mute)}
  .aps-welcome h2{margin:0;color:var(--aps-ink);font-size:20px;font-weight:700}
  .aps-suggest{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:6px}
  .aps-suggest button{padding:7px 12px;border:1px solid var(--aps-line);border-radius:999px;background:#fff;color:var(--aps-ink-2);font-size:12.5px;cursor:pointer}
  .aps-suggest button:hover{border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025))}
  .aps-composer{flex:none;width:min(760px,100% - 36px);margin:0 auto 14px;border:1px solid #d0d5dd;border-radius:16px;background:#fff;box-shadow:0 6px 20px rgba(16,24,40,.06);transition:border-color .14s,box-shadow .14s}
  .aps-composer:focus-within{border-color:rgba(var(--primary-rgb,217,48,37),.5);box-shadow:0 0 0 4px rgba(var(--primary-rgb,217,48,37),.08),0 6px 20px rgba(16,24,40,.06)}
  .aps-composer textarea{display:block;width:100%;max-height:220px;min-height:46px;padding:13px 14px 4px;border:0;border-radius:16px;background:transparent;color:var(--aps-ink);font:inherit;font-size:14px;line-height:1.5;resize:none;outline:none}
  .aps-composer-bar{display:flex;align-items:center;gap:8px;padding:6px 8px 8px 10px}
  .aps-model{height:30px;max-width:190px;padding:0 26px 0 9px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--aps-mute);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
  .aps-model:hover,.aps-model:focus{border-color:#d0d5dd;color:var(--aps-ink);outline:none}
  .aps-composer-bar .spacer{flex:1 1 auto}
  .aps-send{display:grid;place-items:center;width:34px;height:34px;border:0;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);cursor:pointer}
  .aps-send[disabled]{background:#e4e7ec;color:#98a2b3;cursor:not-allowed}
  .aps-send.stop{background:#fff;color:#b42318;box-shadow:inset 0 0 0 1.5px #fda29b}

  /* --- The side: preview, files, history, console, publish, access, settings */
  .aps-side{flex:none;display:flex;flex-direction:column;min-width:0;border-left:1px solid var(--aps-line);background:#fff;container-type:inline-size}
  .aps-tabs{flex:none;display:flex;align-items:stretch;gap:2px;padding:6px 8px 0;border-bottom:1px solid var(--aps-line);overflow-x:auto;scrollbar-width:none}
  .aps-tabs::-webkit-scrollbar{display:none}
  .aps-tabs button{display:inline-flex;align-items:center;gap:6px;padding:8px 10px 9px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--aps-mute);font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer}
  .aps-tabs button:hover{color:var(--aps-ink)}
  .aps-tabs button[aria-selected=true]{color:var(--primary-readable,var(--primary,#d93025));border-bottom-color:var(--primary,#d93025)}
  .aps-tabs button b{min-width:16px;padding:0 4px;border-radius:999px;background:#fef3f2;color:#b42318;font-size:10px;line-height:16px;text-align:center}
  @container (max-width:660px){.aps-tabs button span{display:none}.aps-tabs button{padding:9px 12px 10px;font-size:13px}}
  .aps-panel{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow:hidden}
  .aps-panel[hidden]{display:none}
  .aps-panel-scroll{flex:1 1 auto;min-height:0;overflow:auto;padding:16px;display:flex;flex-direction:column;gap:16px}
  .aps-toolbar{flex:none;display:flex;align-items:center;gap:6px;min-height:42px;padding:6px 10px;border-bottom:1px solid var(--aps-line);background:var(--aps-soft);flex-wrap:wrap}
  .aps-toolbar .spacer{flex:1 1 auto}
  .aps-seg{align-self:flex-start;display:inline-flex;padding:2px;border:1px solid var(--aps-line);border-radius:8px;background:#fff}
  .aps-seg button{display:inline-flex;align-items:center;gap:6px;min-height:26px;padding:3px 9px;border:0;border-radius:6px;background:transparent;color:var(--aps-mute);font-size:11.5px;font-weight:600;cursor:pointer;white-space:nowrap}
  .aps-seg button[aria-pressed=true]{background:rgba(var(--primary-rgb,217,48,37),.09);color:var(--primary-readable,var(--primary,#d93025))}
  .aps-stage{flex:1 1 auto;min-height:0;display:flex;justify-content:center;background:repeating-conic-gradient(#f4f5f7 0 25%,#eceef1 0 50%) 0 0/16px 16px;overflow:auto}
  .aps-stage-frame{display:flex;flex:1 1 auto;min-width:0;min-height:0;background:#fff}
  .aps-stage[data-device=phone]{padding:14px}
  .aps-stage[data-device=phone] .aps-stage-frame{flex:none;width:390px;max-width:100%;height:min(780px,100%);border-radius:22px;box-shadow:0 0 0 8px #1d2939,0 20px 50px rgba(16,24,40,.25);overflow:hidden;align-self:center}
  .aps-stage[data-place=tray] .aps-stage-frame{flex:none;width:var(--aps-tray,380px);max-width:100%;box-shadow:-8px 0 24px rgba(16,24,40,.1)}
  .aps-stage[data-place=tray]{justify-content:flex-end}
  .aps-section{display:flex;flex-direction:column;gap:10px;min-width:0}
  .aps-section>h3{margin:0;font-size:14px;font-weight:700;color:var(--aps-ink)}
  .aps-section>p{margin:0;color:var(--aps-mute);line-height:1.5}
  .aps-box{border:1px solid var(--aps-line);border-radius:12px;background:#fff;overflow:hidden}
  .aps-line{display:flex;align-items:center;gap:10px;padding:9px 12px;border-bottom:1px solid #f2f4f7;min-width:0}
  .aps-line:last-child{border-bottom:0}
  .aps-line .grow{flex:1 1 0;min-width:0}
  .aps-line .t{display:block;color:var(--aps-ink);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .aps-line .s{display:block;color:var(--aps-mute);font-size:12px;overflow-wrap:anywhere}
  .aps-line>i.lead{width:16px;text-align:center;color:var(--aps-faint);flex:none}
  .aps-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}

  /* Files */
  .aps-files{flex:1 1 auto;min-height:0;display:flex}
  .aps-tree{flex:none;width:200px;max-width:42%;overflow:auto;padding:8px 6px;border-right:1px solid var(--aps-line);background:var(--aps-soft)}
  @container (max-width:520px){.aps-tree{width:150px}}
  .aps-tree button{display:flex;align-items:center;gap:7px;width:100%;padding:5px 8px;border:0;border-radius:6px;background:transparent;color:var(--aps-ink-2);font-size:12.5px;text-align:left;cursor:pointer;min-width:0}
  .aps-tree button:hover{background:rgba(16,24,40,.06)}
  .aps-tree button[aria-current=true]{background:#fff;box-shadow:0 0 0 1px var(--aps-line);color:var(--aps-ink);font-weight:600}
  .aps-tree button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .aps-tree-tools{display:flex;align-items:center;justify-content:space-between;gap:4px;padding:0 0 6px;margin-bottom:4px;border-bottom:1px solid var(--aps-line)}
  .aps-tree .aps-tree-tools button{width:auto}
  .aps-tree .folder{padding:8px 8px 3px;color:var(--aps-faint);font-size:11px;font-weight:700;letter-spacing:.03em}
  .aps-tree button i{width:14px;text-align:center;color:var(--aps-faint);font-size:11px;flex:none}
  .aps-code{flex:1 1 0;min-width:0;display:flex;flex-direction:column}
  .aps-code-body{flex:1 1 auto;min-height:0;overflow:auto;background:#fff}
  .aps-code pre{margin:0;padding:10px 0;min-width:max-content;font:12.5px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#1f2937;counter-reset:line;tab-size:2}
  .aps-code pre>span{display:block;padding:0 14px 0 0;white-space:pre}
  .aps-code pre>span::before{counter-increment:line;content:counter(line);display:inline-block;width:44px;margin-right:12px;padding-right:8px;text-align:right;color:#b0b7c3;border-right:1px solid #f2f4f7;user-select:none}
  .aps-code pre>span.mark{background:#fffaeb}
  .aps-code .k{color:#7c3aed}.aps-code .s{color:#0f766e}.aps-code .c{color:#98a2b3;font-style:italic}.aps-code .n{color:#b45309}.aps-code .p{color:#1d4ed8}
  .aps-code textarea{flex:1 1 auto;min-height:0;width:100%;padding:10px 14px;border:0;outline:none;resize:none;font:12.5px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#1f2937;tab-size:2;white-space:pre;overflow:auto}
  .aps-code img{max-width:100%;max-height:100%;margin:auto;display:block;padding:16px}

  /* Diffs and history */
  .aps-diff{border:1px solid var(--aps-line);border-radius:10px;overflow:hidden;background:#fff}
  .aps-diff>header{display:flex;align-items:center;gap:8px;padding:7px 10px;background:var(--aps-soft);border-bottom:1px solid var(--aps-line);font-size:12px;font-weight:600;color:var(--aps-ink-2);min-width:0}
  .aps-diff>header span.p{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
  .aps-diff>header .add{color:#067647;margin-left:auto}.aps-diff>header .del{color:#b42318}
  .aps-diff pre{margin:0;overflow:auto;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
  .aps-diff pre span{display:block;padding:0 10px;white-space:pre;min-width:max-content}
  .aps-diff pre span.h{background:#f2f4f7;color:var(--aps-mute)}
  .aps-diff pre span.a{background:#ecfdf3;color:#05603a}.aps-diff pre span.r{background:#fef3f2;color:#912018}
  .aps-commit{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-bottom:1px solid #f2f4f7;min-width:0}
  .aps-commit:last-child{border-bottom:0}
  .aps-commit>i{width:26px;height:26px;border-radius:50%;display:grid;place-items:center;background:#f2f4f7;color:var(--aps-mute);font-size:11px;flex:none}
  .aps-commit.assistant>i{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025))}
  .aps-commit.remote_agent>i{background:#eef4ff;color:#3538cd}
  .aps-commit .grow{flex:1 1 0;min-width:0}
  .aps-commit .m{font-weight:600;color:var(--aps-ink);overflow-wrap:anywhere}
  .aps-commit .w{color:var(--aps-mute);font-size:12px}
  .aps-console{flex:1 1 auto;min-height:0;overflow:auto;padding:8px 0;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
  .aps-console div{display:flex;gap:9px;padding:3px 12px;border-bottom:1px solid #f7f8fa;white-space:pre-wrap;overflow-wrap:anywhere}
  .aps-console div.error{background:#fffbfa;color:#912018}.aps-console div.warning{background:#fffcf5;color:#93370d}
  .aps-console time{color:var(--aps-faint);flex:none}
  .aps-key{display:flex;gap:8px;align-items:center;padding:10px 12px;border:1px solid #fedf89;border-radius:10px;background:#fffaeb}
  .aps-key code{flex:1 1 0;min-width:0;overflow-wrap:anywhere;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#7a2e0e}
  .aps-snippet{margin:0;padding:10px 12px;border:1px solid var(--aps-line);border-radius:10px;background:#f8fafc;color:#1f2937;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow:auto;white-space:pre}
  .aps-shot{position:fixed;inset:0;z-index:2147483310;display:grid;place-items:center;padding:24px;background:rgba(16,24,40,.72);cursor:zoom-out}
  .aps-shot img{max-width:100%;max-height:100%;border-radius:10px;box-shadow:0 30px 80px rgba(0,0,0,.5);background:#fff}
  `;
  document.head.append(style);
})();

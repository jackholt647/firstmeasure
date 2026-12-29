/* libraries/flows/styles/setup-sheet.js
 * The setup styles (docs/architecture/flows.md, "The styles"; style inventory A1 and A2): how a modal or agentic guided
 * setup is presented. Moved here from guided-setup.js with no visible change; guided-setup.js keeps the run (guided
 * experiences' steps, progress and events) and the setup surface (the welcome, the finish, the assistant).
 *
 * - `setup_sheet` (A1): no step count, the badge and the step's title, an X that asks before skipping, Back, Skip
 *   step and the primary on the right, a sheet as tall as its step (`--gxs-fit`, up to 760px, 960px wide) that is a
 *   bottom sheet on a phone (never under two-thirds of the screen), steps that move vertically (rise and lift, one
 *   owner per step change), the page held still under it (`holdPage`) and the phone's back as the sheet's Back
 *   (`Portal.navigation.steps()`).
 * - `setup_agentic` (A2): the same with the agent's column beside it (360px, the sheet 1120px wide), full screen on a
 *   phone with the agent folded behind its handle, and the conversation flying into the project's agent tray at the
 *   finish (`flyToTray`).
 *
 * The frame: `mount(container, ctx)` with ctx `{ params, kind, title, ariaLabel, labels, embedded, continues, handlers }`
 * where handlers are `{ click(action, event), back(count) }`. It returns the sheet's parts and what the run calls:
 * `pane()`/`enter()` (a step on screen with its transition), `nav()` (the footer), `fitTo()`/`refit()`,
 * `bringIntoView()`, `title()`, `hot()`, `ask()`/`keepGoing()`, `agent()`, `setKind()`, `syncBack()` and `close()`.
 */
(function(){
  const root = window, F = root.FirstMateFlows;
  if (!F?.registerStyle) return;
  const document = root.document;
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, reduced() ? 0 : ms));
  const css = `
    .gxs,.gxs *,.gxs *::before,.gxs *::after{box-sizing:border-box}
    .gxs [hidden],.gxs[hidden]{display:none!important}
    .gxs-settled .gxs-card,.gxs-settled .gxs-rule{animation:none}
    .gxs{position:fixed;inset:0;z-index:2147483250;display:grid;place-items:center;font:14px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#101828}
    /* One scroller (FirstMateGuides.holdPage): the page under the sheet is held still, the sheet is the visible screen
       (--gx-vh, which a phone's keyboard shrinks), and a step at the end of its scroll never hands the drag on. Only the
       sheet and its steps contain: anything inside that clips or is a field (a line item, an input) is a scroll container
       too, and containing it there would swallow the wheel over it (FM-605); it passes the wheel on to the step. */
    .gxs,.gxs-sheet,.gxs-step{overscroll-behavior:contain}
    .gxs-scrim{position:absolute;inset:0;background:rgba(16,24,40,.55);backdrop-filter:blur(3px);animation:gxsFade .35s ease both}
    /* The sheet is a landscape rectangle as tall as the step on screen needs (--gxs-fit, measured by the player), up to
       the cap; a step that fills (logos, supplier columns, a workflow) has no fit and takes the full height. */
    .gxs-sheet{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 360px;width:min(1120px,calc(100vw - 32px));height:min(var(--gxs-fit,760px),calc(var(--gx-vh,100vh) - 32px));background:#fff;border-radius:20px;box-shadow:0 40px 100px rgba(16,24,40,.45);overflow:hidden;animation:gxsRise .5s cubic-bezier(.22,1,.36,1) both}
    .gxs[data-kind=modal] .gxs-sheet{grid-template-columns:minmax(0,1fr);width:min(960px,calc(100vw - 32px))}
    /* The conversation beside the steps needs room of its own, however short the step. */
    .gxs[data-kind=agentic] .gxs-sheet{min-height:min(600px,calc(var(--gx-vh,100vh) - 32px))}
    .gxs.gxs-fit-now .gxs-sheet{transition:none}
    /* The price book after the finish needs room for its list and an item side by side: the sheet widens to show it. */
    .gxs-sheet{transition:width .45s cubic-bezier(.22,1,.36,1),height .45s cubic-bezier(.22,1,.36,1)}
    .gxs.gxs-wide .gxs-sheet{width:min(1480px,calc(100vw - 32px));height:min(880px,calc(var(--gx-vh,100vh) - 32px))}
    .gxs[data-kind=modal] .gxs-chat{display:none}
    @keyframes gxsFade{from{opacity:0}to{opacity:1}}
    @keyframes gxsRise{from{opacity:0;transform:translateY(24px) scale(.98)}to{opacity:1;transform:none}}
    .gxs-widget{display:flex;flex-direction:column;min-width:0;min-height:0;background:linear-gradient(180deg,#fcfcfd,#fff 180px)}
    .gxs-head{display:flex;align-items:center;gap:12px;padding:16px 20px 8px}
    .gxs-badge{display:inline-flex;align-items:center;gap:7px;font-size:12px;font-weight:700;color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.08);border-radius:999px;padding:5px 11px;white-space:nowrap}
    .gxs-head-title{display:none;align-items:center;gap:6px;flex:1;min-width:0;margin:0;font-size:17px;line-height:1.2;letter-spacing:-.015em;font-weight:780;color:#101828}
    .gxs-head-text{min-width:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
    .gxs-icon{width:34px;height:34px;border:0;border-radius:10px;background:transparent;color:#667085;cursor:pointer;font-size:18px;display:inline-grid;place-items:center}
    .gxs-icon:hover{background:#f2f4f7;color:#101828}
    .gxs-stage{position:relative;flex:1;min-height:0;overflow:hidden}
    .gxs-step{position:absolute;inset:0;overflow:auto;padding:8px 28px 24px;display:flex;flex-direction:column;transition:transform .55s cubic-bezier(.22,1,.36,1),opacity .4s ease}
    .gxs-body{flex:0 0 auto}
    .gxs-step[data-fill]{overflow:hidden}
    .gxs-step[data-fill] .gxs-body{flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
    .gxs-step.gxs-more-below{-webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 48px),transparent);mask-image:linear-gradient(to bottom,#000 calc(100% - 48px),transparent)}
    .gxs-titlebar{display:flex;align-items:center;gap:10px;margin:4px 0 12px;padding-right:44px;flex:none}
    .gxs[data-kind=agentic] .gxs-titlebar{padding-right:0}
    .gxs-titlebar h2{margin:0!important;padding-right:0!important;flex:1;min-width:0}
    .gxs-title-actions{display:flex;align-items:center;gap:8px;flex:none}
    .gxs-intro{margin:-4px 0 14px;font-size:14px;line-height:1.45;color:#475467;flex:none}
    /* A setup's welcome (GP-54): what the tab is for, before any question. */
    .gxs-welcome{display:flex;flex-direction:column;gap:14px;padding-bottom:6px}
    .gxs-welcome p{margin:0;font-size:14.5px;line-height:1.5;color:#475467}
    .gxs-welcome ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}
    .gxs-welcome li{display:flex;align-items:flex-start;gap:10px;font-size:14px;line-height:1.45;font-weight:600;color:#101828}
    .gxs-welcome li svg{flex:none;width:14px;height:14px;padding:4px;box-sizing:content-box;border-radius:50%;background:rgba(var(--primary-rgb,217,48,37),.1);stroke:var(--primary,#d93025);stroke-width:3;fill:none}
    .gxs-welcome .gxs-welcome-note{font-size:13px;color:#667085}
    .gxs-title-actions:empty{display:none}
    .gxs-next-wrap{display:inline-flex}
    .gxs-step.gxs-below{transform:translateY(48px);opacity:0}
    .gxs-step.gxs-above{transform:translateY(-48px);opacity:0;pointer-events:none}
    .gxs-step h2{display:flex;align-items:center;gap:8px;margin:4px 0 12px;padding-right:44px;font-size:clamp(18px,2vw,22px);line-height:1.2;letter-spacing:-.02em;font-weight:780}
    /* The tip opens over the step under it: above a step's own layers (the document setup's style cards are 10, their
       arrows 12, GP-29) and below the sheet's "close?" ask (20). */
    .gxs-info{position:relative;flex:none;width:20px;height:20px;border-radius:50%;border:1px solid #d0d5dd;background:#fff;color:#667085;font:italic 700 11px/1 Georgia,serif;cursor:help;display:inline-grid;place-items:center;padding:0}
    .gxs-info-tip{position:absolute;left:50%;top:calc(100% + 8px);transform:translate(-50%,4px);width:max-content;max-width:min(320px,70vw);background:#101828;color:#fff;font:400 12.5px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;letter-spacing:0;text-align:left;border-radius:9px;padding:8px 10px;white-space:pre-line;opacity:0;pointer-events:none;transition:opacity .15s,transform .15s;z-index:15}
    .gxs-info:hover .gxs-info-tip,.gxs-info:focus-visible .gxs-info-tip,.gxs-info:focus-within .gxs-info-tip{opacity:1;transform:translate(-50%,0)}
    .gxs-info:focus-within .gxs-info-tip{pointer-events:auto;cursor:text}
    .gxs-step>p.gxs-sub{margin:0 0 18px;color:#667085;max-width:60ch}
    .gxs-module-loading{display:grid;place-items:center;min-height:160px;color:var(--primary,#d93025)}
    /* A workflow drawn as more pages of a step (carrier registration, GP-138) fills it, its buttons along the bottom. */
    .gxs-step:has(>.gxs-body>.fm-wizard-inline){justify-content:flex-start}
    .gxs-body:has(>.fm-wizard-inline){display:flex;flex-direction:column;flex:1 0 auto}
    .gxs-module-error{margin:24px 0;color:#b42318}
    .gxs-foot{display:flex;align-items:center;gap:10px;padding:14px 20px;border-top:1px solid #f2f4f7;background:#fff}
    /* A step that marks itself data-float-foot (the document setup's styles, FM-608) has Back and Continue float over its
       bottom edge, with no bar or divider, so it gets the full height; it keeps that corner clear itself. */
    .gxs.gxs-float-foot .gxs-widget{position:relative}
    .gxs.gxs-float-foot .gxs-foot{position:absolute;left:0;right:0;bottom:0;z-index:6;border-top:0;background:transparent;pointer-events:none}
    .gxs.gxs-float-foot .gxs-foot>*{pointer-events:auto}
    .gxs-foot .gxs-status{margin-right:auto;color:#667085;font-size:12.5px;min-height:18px}
    .gxs-foot .gxs-status.err{color:#b42318}
    /* A page's own footer (a step's code that draws more than Back and Continue, or a workflow drawn in the step): its
       buttons take the places of Back, Skip and the primary, with the sheet's look (flows phase 2, "Host footer"). */
    .gxs-foot-own{display:none}
    .gxs-foot[data-own]>[data-gxs],.gxs-foot[data-own]>.gxs-next-wrap{display:none}
    .gxs-foot[data-own]>.gxs-foot-own{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex:1 1 auto;min-width:0;flex-wrap:wrap}
    .gxs-foot-own>button,.gxs-foot-own>a,.gxs-foot-own>.fmdw-foot-deliver>button{height:40px;padding:0 16px;border-radius:11px;border:1px solid #d0d5dd;background:#fff;color:#344054;font:inherit;font-weight:650;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;text-decoration:none;box-shadow:none;transition:transform .12s,background .15s,opacity .2s}
    .gxs-foot-own>button:hover,.gxs-foot-own>.fmdw-foot-deliver>button:hover{background:#f9fafb}.gxs-foot-own>button:active{transform:scale(.98)}
    .gxs-foot-own>button.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff);box-shadow:0 6px 16px rgba(var(--primary-rgb,217,48,37),.25)}
    .gxs-foot-own>button.primary:hover{filter:brightness(1.05)}
    .gxs-foot-own>button:is([data-uploads-back],[data-fmdw-back],[data-fm-back],[data-back],[data-gxc-back],[data-gxt-back],[data-gxa-back],[data-sms-dev-back],#smsPrev){border-color:transparent;color:#667085;background:transparent}
    .gxs-foot-own>button:disabled{opacity:.45;cursor:default;transform:none}
    .gxs-foot-own>button:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .gxs-foot-own>button>i.fa-arrow-left{display:none}
    .gxs-foot-own>[hidden],.gxs-foot-own>.fmdw-foot-deliver>[hidden]{display:none!important}
    /* A document workflow's bar (doc-workflow footer: Element): its note on the left, its deliverables beside the primary. */
    .gxs-foot-own>.fmdw-foot-note{margin-right:auto;color:#b42318;font-size:12.5px;font-weight:650;min-width:0}
    .gxs-foot-own>.fmdw-foot-note:empty{display:none}
    .gxs-foot-own>.fmdw-foot-deliver{display:inline-flex;gap:10px}
    .gxs-foot-own>.fmdw-foot-deliver:empty{display:none}
    /* A page's own words beside its button (Operations' "Or skip it and go straight to your materials list."). */
    .gxs-foot-own>.ops-foot-note{margin-right:auto;color:#667085;font-size:13px;min-width:0}
    .gxs-btn{height:40px;padding:0 16px;border-radius:11px;border:1px solid #d0d5dd;background:#fff;color:#344054;font:inherit;font-weight:650;cursor:pointer;display:inline-flex;align-items:center;gap:8px;transition:transform .12s,background .15s,opacity .2s}
    .gxs-btn:hover{background:#f9fafb}.gxs-btn:active{transform:scale(.98)}
    .gxs-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff);box-shadow:0 6px 16px rgba(var(--primary-rgb,217,48,37),.25)}
    .gxs-btn.primary:hover{filter:brightness(1.05)}
    .gxs-btn.ghost{border-color:transparent;color:#667085}
    .gxs-btn:disabled{opacity:.45;cursor:default;transform:none}
    .gxs-btn:focus-visible,.gxs-icon:focus-visible,.gxs-card:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .gxs-spin{width:14px;height:14px;border-radius:50%;border:2px solid currentColor;border-right-color:transparent;animation:gxsSpin .7s linear infinite}
    @keyframes gxsSpin{to{transform:rotate(360deg)}}
    .gxs-ask{position:absolute;inset:0;z-index:20;display:grid;place-items:center;padding:16px;border-radius:inherit}
    .gxs-ask-scrim{position:absolute;inset:0;background:rgba(16,24,40,.38);border-radius:inherit;animation:gxsAskFade .16s ease-out both}
    .gxs-ask-box{position:relative;width:min(380px,100%);background:#fff;border-radius:16px;padding:20px 20px 16px;box-shadow:0 24px 60px rgba(16,24,40,.28);animation:gxsAskIn .2s cubic-bezier(.22,1,.36,1) both}
    .gxs-ask-box h3{margin:0 0 6px;font-size:16px;font-weight:750;color:#101828}
    .gxs-ask-box p{margin:0 0 16px;font-size:13px;line-height:1.45;color:#475467}
    .gxs-ask-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
    .gxs-ask.gxs-ask-out .gxs-ask-scrim{animation:gxsAskFade .12s ease-in reverse both}
    .gxs-ask.gxs-ask-out .gxs-ask-box{animation:gxsAskIn .12s ease-in reverse both}
    @keyframes gxsAskFade{from{opacity:0}to{opacity:1}}
    @keyframes gxsAskIn{from{opacity:0;transform:translateY(6px) scale(.96)}to{opacity:1;transform:none}}
    /* Chat */
    .gxs-chat{position:relative;display:flex;flex-direction:column;min-height:0;min-width:0;background:#fff;border-left:1px solid #eaecf0}
    .gxs-assistant{flex:1;min-height:0;display:flex;flex-direction:column}
    .gxs-assistant>.fma-drawer{flex:1;min-height:0}
    .gxs-chat .fma-head{padding-right:52px}
    .gxs-chat-handle{display:none}
    .gxs-close{position:absolute;top:10px;right:10px;z-index:5;width:36px;height:36px;border:0;border-radius:10px;background:rgba(255,255,255,.9);color:#475467;cursor:pointer;display:inline-grid;place-items:center;font-size:18px;transition:background .15s,color .15s}
    .gxs-close:hover{background:#f2f4f7;color:#101828}
    /* Editing a setup live (development): an agent is changing it; the step redraws in place when the change is ready. */
    .gxs-hot{position:absolute;top:14px;right:52px;z-index:5;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 8px;border-radius:999px;background:#101828;color:#fff;font:600 12px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 4px 14px rgba(16,24,40,.22);pointer-events:auto;animation:gxsHotIn .2s ease-out both}
    .gxs-hot .gxs-spin{width:13px;height:13px;border-width:2px;border-color:rgba(255,255,255,.35);border-top-color:#fff}
    .gxs-hot.gxs-hot-done{background:#067647}
    .gxs-hot.gxs-hot-done .gxs-spin{display:none}
    .gxs-hot.gxs-hot-done::before{content:"\\2713";font-size:12px}
    @keyframes gxsHotIn{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
    .gxs-close:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .gxs-close .gxs-x{font-size:24px;line-height:1;font-weight:400}
    @keyframes gxsMsg{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
    /* Widgets */
    .gxs-wordmark{display:flex;align-items:center;min-height:64px;font-weight:900;font-size:clamp(20px,2.2vw,27px);line-height:1.05;letter-spacing:-.03em;color:var(--brand,#101828);padding-right:26px}
    .gxs-tick{position:absolute;top:12px;right:12px;width:24px;height:24px;border-radius:50%;border:1.5px solid #d0d5dd;display:grid;place-items:center;color:#fff;font-size:12px;transition:background .2s,border-color .2s,transform .25s cubic-bezier(.34,1.56,.64,1)}
    .gxs-chip{height:30px;padding:0 12px;border-radius:999px;border:1px solid #d0d5dd;background:#fff;font:inherit;font-size:12.5px;font-weight:650;color:#344054;cursor:pointer}
    .gxs-chip[aria-pressed=true]{background:#101828;border-color:#101828;color:#fff}
    .gxs-seg{display:inline-flex;flex-wrap:wrap;gap:6px;margin-top:6px}
    .gxs-done-step{justify-content:center}
    .gxs-done{display:grid;place-items:center;text-align:center;padding:24px 10px;gap:10px;margin:auto 0}
    .gxs-done p{margin:0;color:#475467;max-width:44ch}
    .gxs-done svg{width:84px;height:84px}
    .gxs-done circle{stroke:var(--primary,#d93025);stroke-width:4;fill:none;stroke-dasharray:240;stroke-dashoffset:240;animation:gxsDraw .7s ease forwards}
    .gxs-done path{stroke:var(--primary,#d93025);stroke-width:5;fill:none;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:60;stroke-dashoffset:60;animation:gxsDraw .45s .55s ease forwards}
    @keyframes gxsDraw{to{stroke-dashoffset:0}}
    /* The price book, shown in the sheet after the finish. */
    .gxs-book-step .gxs-body{display:flex}
    .gxs-book{flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
    .gxs-book.pb-embed>.pb-win{flex:1 1 auto;min-height:0;height:100%;border:1px solid #eaecf0;border-radius:14px;overflow:hidden;box-shadow:none}
    .gxs-book .pb-top{display:none}
    .gxs-book .pb-body{grid-template-columns:minmax(340px,44%) minmax(0,1fr)}
    .gxs-book-count{font-size:12px;font-weight:650;color:#475467;background:#f2f4f7;border-radius:999px;padding:4px 10px;white-space:nowrap}
    .gxs-book-loading,.gxs-book-missing{margin:auto;display:flex;align-items:center;gap:8px;color:#667085}
    .gxs-flying{position:fixed!important;overflow:hidden;background:#fff;box-shadow:0 30px 80px rgba(16,24,40,.35);display:flex;flex-direction:column}
    .gxs.gxs-leaving .gxs-scrim{opacity:0;transition:opacity .45s}
    .gxs.gxs-leaving .gxs-widget{opacity:0;transform:translateX(-30px);transition:opacity .35s,transform .45s}
    .gxs.gxs-leaving[data-kind=modal] .gxs-sheet{opacity:0;transform:scale(.97);transition:opacity .3s,transform .3s}
    @media(max-width:760px){
      .gxs-sheet,.gxs.gxs-wide .gxs-sheet{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto;width:100vw;height:var(--gx-vh,100dvh);border-radius:0}
      /* On a phone a modal setup is a sheet from the bottom edge, as tall as its step but never under two-thirds of the
         screen, so a short step (two choices) doesn't leave a sliver; the step sits in the middle of the extra room. The
         agentic one keeps the screen. */
      .gxs[data-kind=modal]{place-items:end center}
      .gxs[data-kind=modal] .gxs-sheet{width:100vw;height:min(var(--gxs-fit,100dvh),calc(var(--gx-vh,100dvh) - 12px));min-height:calc(var(--gx-vh,100dvh) * 2 / 3);border-radius:18px 18px 0 0}
      .gxs[data-kind=modal] .gxs-step:not([data-fill]){justify-content:flex-start;justify-content:safe center}
      .gxs[data-kind=agentic] .gxs-sheet{min-height:0}
      .gxs-chat{border-left:0;border-top:1px solid #eaecf0;max-height:48px;overflow:hidden;transition:max-height .35s cubic-bezier(.22,1,.36,1)}
      .gxs-chat[data-open=true]{max-height:calc(var(--gx-vh,100dvh) * .58)}
      .gxs-chat-handle{display:flex;align-items:center;gap:8px;flex:none;height:48px;padding:0 16px;border:0;background:#fff;font:inherit;font-weight:700;color:#101828;cursor:pointer;text-align:left}
      .gxs-chat-handle .gxs-chevron{margin-left:auto;transition:transform .3s}
      .gxs-chat[data-open=true] .gxs-chat-handle .gxs-chevron{transform:rotate(180deg)}
      .gxs-close{top:8px;right:6px}
      .gxs-step{padding:6px 16px 20px}
      /* The (i) tip hangs from the title, not centred on the icon: centred, it ran past the step's right edge (FM-485)
         and the step scrolled sideways even while the tip was hidden. */
      .gxs-step h2{position:relative}
      .gxs-info{position:static}
      .gxs-info-tip{left:0;max-width:100%;transform:translateY(4px)}
      .gxs-info:hover .gxs-info-tip,.gxs-info:focus-visible .gxs-info-tip,.gxs-info:focus-within .gxs-info-tip{transform:none}
      .gxs-badge span{display:none}
      .gxs-foot{padding:10px 12px}
      /* A page's own second button beside Back and the primary (Not now, Set up crews): the two side by side, the primary
         under them across the sheet, as the pages' own rows were (their 3-button rule). */
      .gxs-foot[data-own-skip]{flex-wrap:wrap}
      .gxs-foot[data-own-skip]>.gxs-status:empty{display:none}
      .gxs-foot[data-own-skip]>.gxs-btn{flex:1 1 0;min-width:0;justify-content:center;white-space:nowrap}
      .gxs-foot[data-own-skip]>.gxs-next-wrap{order:1;flex:1 0 100%}
      .gxs-foot[data-own-skip]>.gxs-next-wrap>.gxs-btn{width:100%;justify-content:center}
      .gxs-foot[data-own]{flex-wrap:wrap}
      .gxs-foot[data-own]>.gxs-status:empty{display:none}
      .gxs-foot-own>button{flex:1 1 0;min-width:0;padding:0 12px}
      .gxs-foot-own>.fmdw-foot-note{flex:1 0 100%;order:-1}
      .gxs-foot-own>.ops-foot-note{flex:1 0 100%;order:-1;margin:0}
      /* A workflow's last step: Previous and its deliverables (Send, Present) share a row, its finish across the sheet under them. */
      .gxs-foot-own>.fmdw-foot-deliver{flex:2 1 0;min-width:0;order:0}
      .gxs-foot-own>.fmdw-foot-deliver>button{flex:1 1 0;min-width:0}
      .gxs-foot-own:has(>.fmdw-foot-deliver:not(:empty))>button.primary{order:2;flex-basis:100%}
      .gxs-foot-own>button.primary{flex-grow:2}
      .gxs-foot-own:has(>button:nth-of-type(3))>button.primary{order:1;flex-basis:100%}
      /* One title, in the top bar between the agent and the X: the step's own (or one the step published with
         setTitle, such as a workflow's current step). The step keeps only its title actions. */
      .gxs-head{min-height:52px;padding:8px 52px 8px 10px;gap:10px}
      .gxs-head-title{display:flex;position:relative}
      .gxs-step .gxs-titlebar h2{display:none}
      .gxs-titlebar{justify-content:flex-end;margin:0 0 10px}
      .gxs-titlebar:has(>.gxs-title-actions:empty){display:none}
    }
    /* Embedded (GP-78): played with a container (Operations settings' sub-tab), the sheet is that container's content:
       no scrim, no shadow, as large as the container, on a phone too. The container is positioned. */
    .gxs.gxs-embedded{position:absolute;inset:0;z-index:5;display:block}
    .gxs.gxs-embedded[data-kind] .gxs-sheet,.gxs.gxs-embedded.gxs-wide .gxs-sheet{width:100%;height:100%;min-height:0;border-radius:0;box-shadow:none;animation:gxsFade .25s ease both}
    /* A setup opened from a step of another (GP-173) carries on in that one's sheet: no second scrim fading in and no
       rise; its sheet starts at the other's size and moves to its own. */
    .gxs.gxs-continued .gxs-scrim,.gxs.gxs-continued .gxs-sheet{animation:none}
    @media(prefers-reduced-motion:reduce){.gxs *,.gxs{animation:none!important;transition:none!important}}
  `;

  function mount(container, ctx){
    const kindOf = () => ctx.kind === 'agentic' ? 'agentic' : 'modal';
    const embedded = ctx.embedded?.nodeType === 1 ? ctx.embedded : null;
    const continues = ctx.continues || null;
    const labels = ctx.labels || {};
    const host = document.createElement('div');
    host.className = embedded ? 'gxs gxs-embedded' : 'gxs'; host.dataset.kind = kindOf(); host.setAttribute('data-fmr-ignore', ''); host.setAttribute('data-gx-setup', ctx.experienceId || '');
    host.dataset.flowStyle = ctx.style || '';
    host.innerHTML = `${embedded ? '' : '<div class="gxs-scrim"></div>'}
        <section class="gxs-sheet" ${embedded ? 'role="region"' : 'role="dialog" aria-modal="true"'} aria-label="${labels.aria || ''}">
          <span class="gxs-hot" data-gxs-hot hidden role="status"><span class="gxs-spin" aria-hidden="true"></span><span class="gxs-hot-text"></span></span>
          <button type="button" class="gxs-close" data-gxs="close" aria-label="${labels.closeAttr || ''}" title="${labels.closeAttr || ''}"><span class="gxs-x" aria-hidden="true">&times;</span></button>
          <div class="gxs-widget">
            <header class="gxs-head"><span class="gxs-badge"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><span>${labels.badge || ''}</span></span><div class="gxs-head-title" role="heading" aria-level="2"></div></header>
            <div class="gxs-stage"></div>
            <footer class="gxs-foot"><span class="gxs-status" role="status"></span>
              <button type="button" class="gxs-btn ghost" data-gxs="back">${labels.back || ''}</button>
              <button type="button" class="gxs-btn ghost" data-gxs="skip">${labels.skip || ''}</button>
              <span class="gxs-next-wrap"><button type="button" class="gxs-btn primary" data-gxs="next"></button></span></footer>
          </div>
          <aside class="gxs-chat" aria-label="${labels.agentAttr || ''}">
            <button type="button" class="gxs-chat-handle" data-gxs="toggleChat" aria-expanded="false"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${labels.agent || ''}<i class="fas fa-chevron-up gxs-chevron" aria-hidden="true"></i></button>
            <div class="gxs-assistant"></div>
          </aside>
        </section>`;
    // Opened from a step of a setup on screen (runGuide, GP-173), it is that setup's next step, not a second modal:
    // it starts where that sheet stands and takes its place once drawn (`take`), and hands it back as it goes (`give`).
    if (continues) {
      host.classList.add('gxs-continued');
      const from = host.querySelector('.gxs-sheet');
      if (continues.width > 0 && continues.height > 0) Object.assign(from.style, { width: `${continues.width}px`, height: `${continues.height}px` });
    }
    (embedded || document.body).appendChild(host);
    // On the page's modal stack (GP-580), above whatever is open. The sheet closes itself: the stack never does. It
    // draws its own scrim, so the window library's backdrop leaves it alone, as before it joined the stack.
    if (!embedded) host.dataset.fmWindowBackdrop = 'off';
    const modal = embedded ? null : root.Portal?.modals?.register?.(host, { id: `setup-${ctx.experienceId || 'sheet'}`, closeOnEscape: false, closePredicate: () => false }) || null;
    if (continues) { try { continues.take?.(); } catch (_) {} }
    const releasePage = !embedded && root.FirstMateGuides?.holdPage ? root.FirstMateGuides.holdPage(host) : () => {};
    // The phone's back control is the sheet's Back (FM-554): one history entry per step behind the one on screen, and
    // one more that leaves the first step. The run says how deep it is (`syncBack(depth)`).
    const backHistory = root.Portal?.navigation?.steps?.({ onBack: (count) => ctx.handlers?.back?.(count) }) || null;
    const $ = (selector) => host.querySelector(selector);
    const stage = $('.gxs-stage'), status = $('.gxs-status'), chat = $('.gxs-chat'), sheet = $('.gxs-sheet'), foot = $('.gxs-foot');
    let closed = false;

    /**
     * The sheet's height follows the step on screen (--gxs-fit; the CSS caps it and the step scrolls past the cap). The
     * pane is measured let go of the stage's bottom edge, so it is the content's own height and not the space it was
     * given; a pane that fills (data-fill) has no fit and the sheet takes its full height. Measured again whenever the
     * step's content changes size or it starts or stops filling. The first fit is not animated.
     */
    let fitFrame = 0, fitted = false, currentPane = null; const afterFit = [];
    function fit(){
      fitFrame = 0;
      const pane = currentPane;
      if (closed || !pane?.isConnected) return;
      const floating = pane.hasAttribute('data-float-foot');
      host.classList.toggle('gxs-float-foot', floating);
      if (pane.hasAttribute('data-fill')) sheet.style.removeProperty('--gxs-fit');
      else {
        // Let go of its bottom, the pane has nothing to scroll for a moment and its scroll is clamped to the top: it
        // is put back, so a step whose content grows or shrinks stays where it was scrolled (GP-179). It is measured
        // as wide as it is with a scrollbar (the portal's take 12px, on a phone too): measured without one, a line
        // that wraps only beside the bar was left out, and the sheet scrolled by that line for good (GP-226).
        const bottom = pane.style.bottom, overflow = pane.style.overflowY, scrolled = pane.scrollTop;
        pane.style.bottom = 'auto'; pane.style.overflowY = 'scroll';
        const natural = pane.offsetHeight; pane.style.bottom = bottom; pane.style.overflowY = overflow;
        if (scrolled) pane.scrollTop = scrolled;
        const chrome = $('.gxs-head').offsetHeight + (foot.hidden || floating ? 0 : foot.offsetHeight);
        sheet.style.setProperty('--gxs-fit', `${Math.ceil(natural + chrome + 1)}px`);
      }
      // A setup carrying on from another (GP-173) moves from that sheet's size to its own instead.
      if (!fitted && continues) { fitted = true; sheet.style.removeProperty('width'); sheet.style.removeProperty('height'); }
      if (!fitted) { fitted = true; host.classList.add('gxs-fit-now'); requestAnimationFrame(() => requestAnimationFrame(() => host.classList.remove('gxs-fit-now'))); }
      const waiting = afterFit.splice(0); waiting.forEach((run) => run());
    }
    const refit = () => { if (!fitFrame) fitFrame = requestAnimationFrame(fit); };
    /**
     * Brings what a step just opened (a menu, a form, a section) into view in the step's pane (ctx.bringIntoView, GP-179): the
     * least scroll that shows it whole, its top first when it is taller than the pane, clear of the pane's scroll
     * padding (a pinned bar), smoothly unless reduced motion. It waits for the step to be measured again (fit) and the
     * sheet to finish growing to it, so it scrolls only what is still out of view. Only the pane scrolls: never the
     * page, and never a carousel sideways.
     */
    function bringIntoView(pane, node){
      const run = async () => {
        const growing = sheet?.getAnimations?.().filter((animation) => animation.transitionProperty === 'height') || [];
        if (growing.length) await Promise.all(growing.map((animation) => animation.finished.catch(() => {})));
        if (closed || currentPane !== pane || !node?.isConnected || !pane.contains(node)) return;
        const box = pane.getBoundingClientRect(), rect = node.getBoundingClientRect(), style = getComputedStyle(pane);
        const top = box.top + (parseFloat(style.scrollPaddingTop) || 0), bottom = box.bottom - (parseFloat(style.scrollPaddingBottom) || 0);
        let by = rect.bottom > bottom ? rect.bottom - bottom : 0;
        if (rect.top - by < top) by = rect.top - top;
        if (Math.abs(by) >= 1) pane.scrollTo({ top: pane.scrollTop + by, behavior: reduced() ? 'auto' : 'smooth' });
      };
      // The new content's size is seen after the next frame's layout; a measure it asked for runs the frame after.
      requestAnimationFrame(() => setTimeout(() => { if (fitFrame) afterFit.push(run); else run(); }, 0));
    }
    /** Shown again after a setup that carried on in its place (GP-173): from that one's size back to its own. */
    function resumeFrom(rect){
      if (!sheet || reduced() || !(rect?.width > 0 && rect?.height > 0)) return;
      const own = sheet.getBoundingClientRect();
      if (Math.abs(own.width - rect.width) < 2 && Math.abs(own.height - rect.height) < 2) return;
      sheet.style.transition = 'none';
      Object.assign(sheet.style, { width: `${rect.width}px`, height: `${rect.height}px` });
      void sheet.offsetWidth;
      sheet.style.removeProperty('transition'); sheet.style.removeProperty('width'); sheet.style.removeProperty('height');
    }
    // The sheet changing width (a wide step left behind) reflows the step after it was measured: measure again then.
    sheet?.addEventListener('transitionend', (event) => { if (event.target === sheet && event.propertyName === 'width') refit(); });
    const fitSize = root.ResizeObserver ? new root.ResizeObserver(refit) : null;
    const fitFill = root.MutationObserver ? new root.MutationObserver(refit) : null;
    function fitTo(pane){
      fitSize?.disconnect(); fitFill?.disconnect();
      [...pane.children].forEach((child) => fitSize?.observe(child));
      fitFill?.observe(pane, { attributes: true, attributeFilter: ['data-fill', 'data-float-foot'] });
      fit();
    }
    function watchFade(pane){
      const update = () => pane.classList.toggle('gxs-more-below', !pane.hasAttribute('data-fill') && pane.scrollHeight - pane.scrollTop - pane.clientHeight > 4);
      pane.addEventListener('scroll', update, { passive: true });
      const observer = root.ResizeObserver ? new root.ResizeObserver(update) : null;
      requestAnimationFrame(() => { const body = pane.querySelector('.gxs-body'); if (body) observer?.observe(body); observer?.observe(pane); update(); });
    }

    /**
     * The title in the top bar (shown on a phone, where it replaces the step's own title row): the step's title and its
     * explanation, or a title the step published (`setTitle`, e.g. the workflow step it is on); empty on the finish.
     */
    const headTitle = $('.gxs-head-title');
    function title(html, info = ''){ headTitle.innerHTML = html ? `<span class="gxs-head-text">${html}</span>${info}` : ''; refit(); }

    /**
     * One owner for step changes: each change takes a new generation, removes every pane but the one on screen at
     * once, and its animation callbacks do nothing once a newer change has started. Fast clicks never stack panes.
     * `pane()` puts the new step's pane in the stage (the old one stays until `enter()` moves it away); the run mounts
     * the step's blocks into `body` in between.
     */
    let paneGeneration = 0, leaving = null;
    function pane({ id, titleHtml = '', infoHtml = '', introHtml = '', fill = false, direction = 1, hot = false, className = '' }){
      const generation = ++paneGeneration;
      stage.querySelectorAll('.gxs-step').forEach((entry) => { if (entry !== currentPane) entry.remove(); });
      let old = currentPane && currentPane.isConnected ? currentPane : null;
      const scrolled = hot && old ? old.scrollTop : 0;
      if (hot && old) { old.remove(); old = null; }
      const el = document.createElement('div');
      el.className = 'gxs-step' + (className ? ` ${className}` : '') + (old && !reduced() ? (direction > 0 ? ' gxs-below' : ' gxs-above') : ''); el.dataset.gxStep = id;
      el.innerHTML = `<div class="gxs-titlebar"><h2>${titleHtml}${infoHtml}</h2><div class="gxs-title-actions"></div></div>${introHtml}<div class="gxs-body"></div>`;
      stage.appendChild(el);
      title(titleHtml, infoHtml);
      currentPane = el;
      // A step that fills (logos, supplier columns) gets its height; others scroll, with a fade at the bottom while
      // there is more below.
      if (fill) el.dataset.fill = '';
      watchFade(el);
      leaving = { generation, old, direction, scrolled };
      return { el, body: el.querySelector('.gxs-body'), actions: el.querySelector('.gxs-title-actions'), generation, scrolled };
    }
    /** Moves the old step away and the new one in (vertical: the new one comes from below going forward). */
    function enter(el){
      const { generation, old, direction } = leaving || {};
      leaving = null;
      if (old) {
        old.classList.remove('gxs-below', 'gxs-above');
        old.classList.add(direction > 0 ? 'gxs-above' : 'gxs-below');
        old.setAttribute('aria-hidden', 'true'); old.inert = true;
        if (reduced()) old.remove();
        else {
          requestAnimationFrame(() => requestAnimationFrame(() => { if (generation === paneGeneration) el.classList.remove('gxs-below', 'gxs-above'); }));
          setTimeout(() => { if (old !== currentPane) old.remove(); }, 560);
        }
      }
    }
    /** A screen of the surface's own (the welcome, the finish): it replaces whatever is on screen at once. */
    function screen(el, { clear = false } = {}){
      if (clear) stage.querySelectorAll('.gxs-step').forEach((entry) => entry.remove());
      stage.appendChild(el);
      currentPane = el;
      return el;
    }

    /**
     * The footer (`footer: right`): status on the left, then Back, Skip step and the primary. `nav()` sets what shows;
     * a step whose code draws its own navigation hides it. A disabled primary shows no tooltip of its own, so its
     * wrapper says why.
     */
    function nav(state = {}){
      if ('hidden' in state) foot.hidden = !!state.hidden;
      const back = $('[data-gxs=back]'), skip = $('[data-gxs=skip]'), next = $('[data-gxs=next]');
      if ('canBack' in state) back.hidden = !state.canBack;
      if (state.backHtml !== undefined) back.innerHTML = state.backHtml;
      if ('canSkip' in state) skip.hidden = !state.canSkip;
      if ('ownSkip' in state) foot.toggleAttribute('data-own-skip', !!state.ownSkip);
      if (state.skipHtml !== undefined) skip.innerHTML = state.skipHtml;
      if (state.nextHtml !== undefined) next.innerHTML = state.nextHtml;
      if ('disabled' in state) next.disabled = !!state.disabled;
      if ('hint' in state) {
        const wrap = next.parentElement;
        if (wrap?.classList.contains('gxs-next-wrap')) { if (state.hint) wrap.title = state.hint; else wrap.removeAttribute('title'); }
      }
    }
    function setStatus(text, error = false){ status.textContent = text || ''; status.classList.toggle('err', !!error); }
    /**
     * A page's own footer (flows phase 2, "Host footer"): `ownFooter(true)` hands the step an element in the footer, in
     * place of Back, Skip and the primary, to draw its own buttons into (a workflow drawn in the step draws its buttons
     * there); `ownFooter(false)` gives the places back. The footer is measured again as its buttons change.
     */
    let own = null;
    const ownWatch = root.MutationObserver ? new root.MutationObserver(() => { refit(); ctx.handlers?.ownChanged?.(); }) : null;
    function ownFooter(on){
      if (!on) { if (own) { ownWatch?.disconnect(); own.remove(); own = null; foot.removeAttribute('data-own'); refit(); } return null; }
      if (!own) { own = document.createElement('div'); own.className = 'gxs-foot-own'; own.setAttribute('data-gxs-own', ''); foot.appendChild(own); foot.setAttribute('data-own', ''); ownWatch?.observe(own, { childList: true, subtree: true, attributes: true }); }
      return own;
    }

    // The working spinner beside the X while an agent edits this setup live; "Updated" for a moment after each change.
    const hotBadge = $('[data-gxs-hot]');
    let hotWorking = null, hotTimer = 0;
    function hotFlash(text){
      if (hotWorking || closed) return;
      clearTimeout(hotTimer);
      hotBadge.hidden = false; hotBadge.classList.add('gxs-hot-done');
      hotBadge.querySelector('.gxs-hot-text').textContent = text;
      hotTimer = setTimeout(() => { if (!hotWorking) { hotBadge.hidden = true; hotBadge.classList.remove('gxs-hot-done'); } }, 1600);
    }
    /** `signal` while an agent works (`{ text, title }`), null when it is done; returns whether one was working. */
    function hotSignal(signal){
      const was = hotWorking;
      hotWorking = signal;
      clearTimeout(hotTimer);
      if (signal) {
        hotBadge.hidden = false; hotBadge.classList.remove('gxs-hot-done');
        hotBadge.querySelector('.gxs-hot-text').textContent = signal.text;
        hotBadge.title = signal.title;
        return was;
      }
      hotBadge.hidden = true; hotBadge.removeAttribute('title');
      return was;
    }

    /**
     * The X asks in a small dialog over the setup (`close: x-confirm`, inside the sheet, where the person is looking):
     * Keep going is focused; Escape and a click on the dim choose it.
     */
    const asking = () => !!host.querySelector('.gxs-ask');
    function ask({ titleHtml, textHtml, keepHtml, dismissHtml }){
      if (closed || asking()) return;
      const box = document.createElement('div'); box.className = 'gxs-ask';
      box.innerHTML = `<div class="gxs-ask-scrim" data-gxs="keep"></div><div class="gxs-ask-box" role="alertdialog" aria-modal="true" aria-labelledby="gxs-ask-title" aria-describedby="gxs-ask-text">
          <h3 id="gxs-ask-title">${titleHtml}</h3>
          <p id="gxs-ask-text">${textHtml}</p>
          <div class="gxs-ask-actions"><button type="button" class="gxs-btn" data-gxs="keep">${keepHtml}</button><button type="button" class="gxs-btn primary" data-gxs="dismiss">${dismissHtml}</button></div></div>`;
      sheet.appendChild(box);
      $('.gxs-widget').inert = true; chat.inert = true;
      box.querySelector('.gxs-ask-box [data-gxs=keep]').focus();
      // Tab stays between the two buttons.
      box.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab') return;
        const buttons = [...box.querySelectorAll('button')], at = buttons.indexOf(document.activeElement);
        event.preventDefault();
        buttons[(at + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
      });
    }
    function keepGoing(){
      const box = host.querySelector('.gxs-ask'); if (!box || box.classList.contains('gxs-ask-out')) return;
      $('.gxs-widget').inert = false; chat.inert = false;
      const done = () => { box.remove(); (stage.querySelector('.gxs-step:not(.gxs-above) button, .gxs-step:not(.gxs-above) input') || $('[data-gxs=next]'))?.focus?.({ preventScroll: true }); };
      if (reduced()) return done();
      box.classList.add('gxs-ask-out');
      setTimeout(done, 120);
    }

    // The agent's room: the column beside the steps, folded behind its handle on a phone.
    $('[data-gxs=toggleChat]').addEventListener('click', () => { const open = chat.dataset.open !== 'true'; chat.dataset.open = String(open); $('[data-gxs=toggleChat]').setAttribute('aria-expanded', String(open)); });
    const setKind = (kind) => { host.dataset.kind = kind === 'agentic' ? 'agentic' : 'modal'; refit(); };
    host.addEventListener('click', (event) => {
      const action = event.target.closest?.('[data-gxs]')?.dataset.gxs;
      if (action && action !== 'toggleChat') ctx.handlers?.click?.(action, event);
    });

    /**
     * The hand-off, one choreographed transition on a single timeline (one duration, one easing, started on the same
     * frame): the sheet shrinks onto the agent and fades, the backdrop fades, the agent card moves and resizes into
     * the tray's place, and the project window opens the tray's space with the same duration and easing. The card
     * is laid out once at its final size and then only transformed and clipped (no layout per frame); the real tray,
     * on the same conversation, is underneath when the card fades out at identical bounds.
     */
    async function flyToTray(){
      const D = 520, EASE = 'cubic-bezier(.65,0,.35,1)';
      const scrim = $('.gxs-scrim');
      const from = chat.getBoundingClientRect(), box = sheet.getBoundingClientRect();
      const content = document.querySelector('#rOverlay .fm-project-content') || document.querySelector('.fm-project-content');
      const area = content?.getBoundingClientRect();
      const width = area ? Math.min(380, root.innerWidth <= 700 ? area.width : area.width * 0.45) : Math.min(380, root.innerWidth);
      const to = area ? { left: area.right - width, top: area.top, width, height: area.height } : { left: root.innerWidth - width, top: 0, width, height: root.innerHeight };
      const tab = document.querySelector('#rOverlay .fm-project-tray-tabs [data-tray="agent"]') || document.querySelector('.fm-project-tray-tabs [data-tray="agent"]');
      const openTray = () => { if (tab && tab.getAttribute('aria-selected') !== 'true') tab.click(); };
      host.dataset.handoff = 'true';
      if (reduced() || typeof chat.animate !== 'function') { openTray(); return; }
      const timing = `${D}ms ${EASE}`;
      const tray = content?.querySelector(':scope > .fm-project-tray');
      const restore = [[content, content?.style.transition], [tray, tray?.style.transition]];
      // The card: the agent column at its final size, placed and clipped to where it is now.
      // The card is laid out once at the tray's size. It starts aligned to the column's bottom right edge, clipped at
      // the top only, so the composer and right-aligned bubbles stay in view; nothing is clipped at the sides.
      const W = to.width, Hh = to.height;
      document.body.appendChild(chat);
      chat.classList.add('gxs-flying');
      Object.assign(chat.style, { position: 'fixed', left: `${to.left}px`, top: `${to.top}px`, width: `${W}px`, height: `${Hh}px`, maxHeight: 'none', margin: '0', zIndex: '2147483260', transformOrigin: '0 0', willChange: 'transform, clip-path', borderRadius: '0', transition: 'none' });
      const startX = from.right - W - to.left, startY = from.bottom - Hh - to.top;
      const clip = (rect) => rect === from ? `inset(${Math.max(0, Hh - from.height)}px 0px 0px 0px round 20px)` : 'inset(0px 0px 0px 0px round 0px)';
      // Placed where it is now before the first frame paints, so nothing jumps while the timeline starts.
      chat.style.transform = `translate(${startX}px, ${startY}px)`;
      chat.style.clipPath = clip(from);
      const frames = await new Promise((resolve) => requestAnimationFrame(() => {
        // Everything starts on this frame.
        if (content) content.style.transition = `grid-template-columns ${timing}`;
        if (tray) tray.style.transition = `opacity ${timing}, transform ${timing}`;
        openTray();
        const options = { duration: D, easing: EASE, fill: 'forwards' };
        resolve([
          chat.animate([{ transform: `translate(${startX}px, ${startY}px)`, clipPath: clip(from) }, { transform: 'translate(0px, 0px)', clipPath: clip(to) }], options),
          sheet.animate([{ clipPath: 'inset(0px round 20px)', opacity: 1 }, { clipPath: `inset(${from.top - box.top}px ${box.right - from.right}px ${box.bottom - from.bottom}px ${from.left - box.left}px round 20px)`, opacity: 0 }], options),
          scrim?.animate([{ opacity: getComputedStyle(scrim).opacity }, { opacity: 0 }], options)
        ].filter(Boolean));
      }));
      await Promise.all(frames.map((animation) => animation.finished.catch(() => null)));
      // The real tray is underneath at the same bounds: wait until it shows the conversation, then fade the card.
      const started = Date.now();
      while (Date.now() - started < 1500) {
        const drawer = tray?.querySelector('.fma-drawer');
        if (!tray || (drawer && drawer.getBoundingClientRect().width > 0 && drawer.querySelector('.fma-msg'))) break;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await chat.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'linear', fill: 'forwards' }).finished.catch(() => null);
      chat.remove();
      restore.forEach(([node, value]) => { if (node) node.style.transition = value || ''; });
    }

    /**
     * Closes the sheet: `handoff` flies the conversation to the project's agent tray, `continues` hands the sheet back
     * to the setup this one carried on from (GP-173), otherwise it leaves (fades, a modal shrinks a little). `before`
     * runs once the leaving is over, just before the sheet goes (the assistant's instance goes with it).
     */
    async function close(mode, { before, back = false } = {}){
      closed = true;
      // The sheet's history entries come off first, so whatever opens next adds its own after the page's.
      const unwound = backHistory?.release() || Promise.resolve();
      fitSize?.disconnect(); fitFill?.disconnect(); clearTimeout(hotTimer);
      if (mode === 'handoff') await flyToTray();
      else if (continues) { try { continues.give?.(sheet.getBoundingClientRect(), { back }); } catch (_) {} }
      else if (!reduced()) { host.classList.add('gxs-leaving'); await wait(320); }
      try { before?.(); } catch (_) {}
      modal?.unregister?.();
      host.remove();
      releasePage();
      // The history entries come off in the background: the caller awaits `unwound` when it is ready to.
      return { unwound };
    }

    return {
      host, sheet, stage, chat, foot, status,
      get pane(){ return currentPane; },
      get closed(){ return closed; },
      newPane: pane, enter, screen, nav, setStatus, ownFooter, title, fitTo, refit, bringIntoView, resumeFrom,
      hotFlash, hotSignal, ask, keepGoing, asking, setKind,
      agent: () => $('.gxs-assistant'),
      openAgent(){ chat.dataset.open = 'true'; },
      syncBack: (depth) => backHistory?.depth(depth),
      close, destroy(){ if (!closed) close('plain'); }
    };
  }

  // `blocks`: the families every step may use beside its own: setup modules draw the shared choice row (core's tiles).
  F.registerStyle('setup_sheet', { css, blocks: ['core', 'module'], mount });
  F.registerStyle('setup_agentic', { blocks: ['core', 'module'], mount: (container, ctx) => mount(container, { ...ctx, kind: ctx.kind || 'agentic' }) });
})();

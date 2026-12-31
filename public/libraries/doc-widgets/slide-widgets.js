/**
 * FMSlideWidgets: what can be tapped, swiped, played and worked out on a slide
 * (docs/architecture/presentation-visuals.md, "Click widgets").
 *
 * Every widget here is an ordinary document widget (FMDocWidgets.register), so a document may hold one too: on paper it
 * is a still. In a presentation it talks to the player with the taps' own events: `fmdp:action` to open, show or go
 * somewhere, `fmdp:activity` to say what was done, `fmdp:command` to be told. A definition also says what it is for
 * (`about`, `trades`, `tags`, `terms`), which the search over things to add reads.
 *
 * On the canvas nothing plays or opens. What can be changed where it stands is marked instead: `data-fmsw-text` (words),
 * `data-fmsw-media` (a picture) and `data-fmsw-handle` (something to drag), each naming its setting; the presentation
 * editor does the rest.
 *
 *   FMSlideWidgets.starters    ready-made things to add: { id, name, icon, about, tags, terms, size, build(M, frame) -> node }
 *   FMSlideWidgets.popups      ready-made pop-ups: { id, name, icon, style, build(M, size) -> children }
 *   FMSlideWidgets.panes(M, holder) / setPanes(M, holder, items)   tabs, lists that open and cards that turn
 *   FMSlideWidgets.evaluate(formula, values)   the calculator's sums (no code)
 *   FMSlideWidgets.videoSource(config, ctx) / openViewer(items, index, from)
 */
(function (root, factory) {
  const widgets = root && root.FMDocWidgets ? root.FMDocWidgets : typeof require === 'function' ? require('./firstmate-doc-widgets.js') : null;
  const api = factory(root, widgets);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FMSlideWidgets = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : null, function (root, Widgets) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();
  const num = (value, fallback) => (value === '' || value === null || value === undefined || !Number.isFinite(Number(value)) ? fallback : Number(value));
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const T = (key, words) => globalThis.PlatformLanguage?.text('doc-widgets', key, words) ?? words;
  const calm = () => !!root?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const EASE = 'cubic-bezier(.2,.8,.25,1)';

  // ------------------------------------------------------------------ pictures of things
  const stroke = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const solid = (d) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    play: solid('<path d="M8 5.2v13.6c0 .8.9 1.3 1.6.9l10.4-6.8a1 1 0 0 0 0-1.7L9.6 4.3C8.900 3.900 8 4.400 8 5.200z"/>'), pause: solid('<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>'),
    left: stroke('<path d="m15 5-7 7 7 7"/>'), right: stroke('<path d="m9 5 7 7-7 7"/>'), down: stroke('<path d="m5 9 7 7 7-7"/>'), close: stroke('<path d="M6 6l12 12M18 6 6 18"/>'),
    expand: stroke('<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>'), flip: stroke('<path d="M4 12a8 8 0 0 1 14-5.300L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.300L4 15M4 20v-5h5"/>'),
    sound: stroke('<path d="M11 5 6 9H3v6h3l5 4zM15.500 8.500a5 5 0 0 1 0 7M18.500 5.500a9 9 0 0 1 0 13"/>'), muted: stroke('<path d="M11 5 6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6"/>'),
    list: stroke('<path d="M8 6h13M8 12h13M8 18h13M3.500 6h.01M3.500 12h.01M3.500 18h.01"/>'), captions: stroke('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 10.500a2 2 0 1 0 0 3M17 10.500a2 2 0 1 0 0 3"/>'),
    plus: stroke('<path d="M12 5v14M5 12h14"/>'), link: stroke('<path d="M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/>'), sides: stroke('<path d="m9 7-5 5 5 5M15 7l5 5-5 5"/>'),
    check: stroke('<path d="m5 12.500 4.500 4.500L19 7.500"/>'), cross: stroke('<path d="M7 7l10 10M17 7 7 17"/>'), star: solid('<path d="m12 3 2.700 5.700 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.8z"/>'), quote: solid('<path d="M10 6C6.500 6.800 4 9.600 4 13.500V18h6.500v-6.500H7.300C7.500 9.700 8.600 8.500 10.500 8zM20 6c-3.500.8-6 3.600-6 7.500V18h6.500v-6.500h-3.200c.2-1.800 1.300-3 3.200-3.500z"/>'),
    info: stroke('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'), home: stroke('<path d="M3 11 12 4l9 7M5.500 9.500V20h13V9.500M10 20v-6h4v6"/>'), roof: stroke('<path d="M2 14 12 5l10 9M6 10.500V19M18 10.500V19"/>'), shield: stroke('<path d="M12 3 5 6v5c0 4.600 3 8.200 7 10 4-1.800 7-5.400 7-10V6zM9 12l2.200 2.200L15.500 10"/>'),
    drop: stroke('<path d="M12 3s6.500 6.600 6.500 11a6.500 6.500 0 0 1-13 0C5.500 9.600 12 3 12 3z"/>'), sun: stroke('<circle cx="12" cy="12" r="4"/><path d="M12 2v2.500M12 19.500V22M2 12h2.500M19.500 12H22M5 5l1.700 1.700M17.300 17.300 19 19M19 5l-1.700 1.700M6.700 17.300 5 19"/>'), wind: stroke('<path d="M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7"/>'),
    snow: stroke('<path d="M12 3v18M4.200 7.500l15.600 9M19.800 7.500l-15.600 9"/>'), bolt: stroke('<path d="M13 3 5 14h6l-1 7 8-11h-6z"/>'), tool: stroke('<path d="M14.500 6.500a4 4 0 0 1 5-3l-2.500 2.600 1 2 2 .9 2-2.500a4 4 0 0 1-5.600 5L8 20a2 2 0 0 1-3-3l8.500-8.500z"/>'), leaf: stroke('<path d="M5 19C4 10 10 4 20 4c0 10-5 16-13 14M5 21c1-5 4-8 8-10"/>'),
    money: stroke('<circle cx="12" cy="12" r="9"/><path d="M15 9c-.5-1-1.600-1.500-3-1.500-1.700 0-3 .8-3 2.200 0 3.200 6 1.600 6 4.700 0 1.400-1.300 2.200-3 2.200-1.500 0-2.600-.6-3-1.700M12 6v12"/>'), clock: stroke('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.500 2"/>'), date: stroke('<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>'),
    phone: stroke('<path d="M5 4h4l1.500 5-2.500 1.500a12 12 0 0 0 5.500 5.500L15 13.500l5 1.500v4a1.500 1.500 0 0 1-1.600 1.500C10.800 20 4 13.200 3.500 5.600A1.500 1.500 0 0 1 5 4z"/>'), chat: stroke('<path d="M4 5h16v11H9l-5 4z"/>'), heart: stroke('<path d="M12 20S4 15 4 9.500A4.300 4.300 0 0 1 12 7.300 4.300 4.300 0 0 1 20 9.500C20 15 12 20 12 20z"/>'),
    eye: stroke('<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3"/>'), lock: stroke('<rect x="5" y="10.500" width="14" height="10" rx="2"/><path d="M8 10.500V8a4 4 0 0 1 8 0v2.500"/>'), truck: stroke('<path d="M2.500 6h11v11h-11zM13.500 10h4l4 3.500V17h-8z"/><circle cx="7" cy="18" r="2"/><circle cx="17.500" cy="18" r="2"/>'), camera: stroke('<path d="M4 7h4l1.500-2.500h5L16 7h4v12H4z"/><circle cx="12" cy="13" r="3.500"/>'), pin: stroke('<path d="M12 21s7-6.300 7-11.500a7 7 0 0 0-14 0C5 14.700 12 21 12 21z"/><circle cx="12" cy="9.500" r="2.500"/>')
  };
  /** Small pictures a person can choose for a point, a step, a tab. */
  const CHOICES = ['info', 'check', 'star', 'shield', 'home', 'roof', 'drop', 'sun', 'wind', 'snow', 'bolt', 'tool', 'leaf', 'money', 'clock', 'date', 'phone', 'chat', 'heart', 'eye', 'lock', 'truck', 'camera', 'pin'];
  const iconChoices = () => [{ value: '', label: T('sw_none', 'None') }, ...CHOICES.map((id) => ({ value: id, label: T(`sw_icon_${id}`, id[0].toUpperCase() + id.slice(1)) }))];

  // ------------------------------------------------------------------ style
  const STYLES = `
.fmsw{--sw-accent:var(--fm-primary,#1f6feb);--sw-line:color-mix(in srgb,currentColor 14%,transparent);--sw-soft:color-mix(in srgb,currentColor 5%,transparent);--sw-quiet:color-mix(in srgb,currentColor 64%,transparent);position:relative;box-sizing:border-box;width:100%;height:100%;min-width:0;min-height:0;font-size:var(--sw-size,12pt);line-height:1.35;color:var(--sw-ink,var(--fm-text,#101828));font-family:inherit;-webkit-tap-highlight-color:transparent}
.fmsw *{box-sizing:border-box}.fmsw p,.fmsw h4{margin:0;font:inherit}.fmsw img,.fmsw video{display:block}
.fmsw button,.fmswv button{appearance:none;margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:inherit;cursor:pointer;touch-action:manipulation}
.fmsw svg,.fmswv svg{display:block;width:1em;height:1em;flex:none}
.fmsw button:focus-visible,.fmsw [tabindex]:focus-visible,.fmsw input:focus-visible,.fmswv button:focus-visible{outline:2px solid var(--sw-accent,#1f6feb);outline-offset:2px}
.fmsw [hidden]{display:none!important}
.fmsw-fill{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.fmsw-clip{position:absolute;inset:0;overflow:hidden;border-radius:var(--sw-round,10px);background:var(--sw-soft)}
.fmsw-empty{position:absolute;inset:0;display:grid;place-items:center;border-radius:var(--sw-round,10px);background:color-mix(in srgb,currentColor 6%,transparent);color:var(--sw-quiet);pointer-events:none}
.fmsw-empty>span{display:flex;flex-direction:column;align-items:center;gap:.5em;font-size:10pt;font-weight:600;text-align:center;padding:8pt}.fmsw-empty svg{width:20pt;height:20pt}
.fmsw-tag{position:absolute;padding:.28em .7em;border-radius:99px;background:rgba(16,24,40,.72);color:#fff;font-size:.82em;font-weight:700;line-height:1.3;white-space:nowrap;pointer-events:none}
.fmsw-round{display:grid!important;place-items:center;flex:none;width:2.7em;height:2.7em;border-radius:50%;background:rgba(255,255,255,.94)!important;color:#101828!important;box-shadow:0 2px 10px rgba(16,24,40,.22);transition:transform .15s ease,opacity .15s ease}
.fmsw-round:hover{transform:scale(1.06)}.fmsw-round:active{transform:scale(.96)}.fmsw-round svg{width:1.25em;height:1.25em}
.fmsw-btn{display:inline-flex!important;align-items:center;justify-content:center;gap:.5em;min-height:2.8em;padding:.5em 1.2em!important;border-radius:99px;background:var(--sw-accent)!important;color:#fff!important;font-weight:700;line-height:1.2}
.fmsw-btn.quiet{background:var(--sw-soft)!important;color:inherit!important}
/* hotspots */
.fmsw-point{position:absolute;z-index:2;display:flex!important;align-items:center;transform:translate(-50%,-50%)}
.fmsw-point .dot{position:relative;display:grid;place-items:center;width:2.2em;height:2.2em;border-radius:50%;background:var(--sw-accent);color:#fff;font-weight:800;box-shadow:0 0 0 3px #fff,0 4px 14px rgba(16,24,40,.34);transition:transform .18s ${EASE}}
.fmsw-point:hover .dot,.fmsw-point[aria-expanded=true] .dot{transform:scale(1.14)}
.fmsw[data-live] .fmsw-point .dot::after{content:"";position:absolute;inset:-3px;border-radius:50%;border:2px solid #fff;opacity:0;animation:fmsw-pulse 2.6s ease-out infinite}
.fmsw[data-live].is-used .fmsw-point .dot::after{animation:none}
@keyframes fmsw-pulse{0%{opacity:.85;transform:scale(1)}70%,100%{opacity:0;transform:scale(1.9)}}
.fmsw-point .words{padding:.34em .8em;border-radius:99px;background:#fff;color:#101828;font-weight:700;font-size:.9em;white-space:nowrap;box-shadow:0 3px 12px rgba(16,24,40,.22)}
.fmsw-point .dot+.words{margin-left:.5em}.fmsw-point.left{flex-direction:row-reverse}.fmsw-point.left .dot+.words{margin:0 .5em 0 0}
.fmsw-card{position:absolute;z-index:4;width:min(18em,72%);max-height:88%;overflow:auto;border-radius:12px;background:#fff;color:#101828;box-shadow:0 14px 44px rgba(16,24,40,.3);touch-action:pan-y}
.fmsw-card img{width:100%;aspect-ratio:16/9;object-fit:cover}.fmsw-card div{padding:.8em 1em 1em}.fmsw-card strong{display:block;font-size:1.08em;font-weight:800;padding-right:1.4em}.fmsw-card p{margin-top:.35em;color:#475467;white-space:pre-line}
.fmsw-card>button{position:absolute!important;right:.4em;top:.4em;display:grid!important;place-items:center;width:2em;height:2em;border-radius:50%;background:rgba(255,255,255,.9)!important;color:#475467!important}
/* before and after */
.fmsw-ba{cursor:ew-resize;touch-action:pan-y;user-select:none}.fmsw-ba.down{cursor:ns-resize;touch-action:pan-x}
.fmsw-ba img{pointer-events:none}
.fmsw-bar{position:absolute;z-index:2;top:0;bottom:0;width:3px;margin-left:-1.5px;background:#fff;box-shadow:0 0 10px rgba(16,24,40,.4)}
.fmsw-ba.down .fmsw-bar{left:0;right:0;top:auto;bottom:auto;width:auto;height:3px;margin:-1.5px 0 0}
.fmsw-bar .fmsw-round{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);cursor:inherit}.fmsw-ba.down .fmsw-bar svg{transform:rotate(90deg)}
.fmsw-two{position:absolute;inset:0;display:grid;grid-template-columns:1fr 1fr;gap:8pt}.fmsw-two.down{grid-template-columns:none;grid-template-rows:1fr 1fr}.fmsw-two>div{position:relative;overflow:hidden;border-radius:var(--sw-round,10px);background:var(--sw-soft)}
.fmsw-pick{position:absolute;z-index:3;left:50%;bottom:.8em;transform:translateX(-50%);display:flex;padding:3px;border-radius:99px;background:rgba(16,24,40,.62);color:#fff}
.fmsw-pick button{padding:.42em 1.1em;border-radius:99px;font-weight:700;font-size:.9em;white-space:nowrap;transition:background .2s ease,color .2s ease}.fmsw-pick button[aria-pressed=true]{background:#fff;color:#101828}
/* tabs, lists that open */
.fmsw-tabs{display:flex;align-items:stretch;gap:.25em;height:100%;overflow-x:auto;scrollbar-width:none}.fmsw-tabs::-webkit-scrollbar{display:none}
.fmsw-tabs button{flex:0 0 auto;display:flex;align-items:center;justify-content:center;gap:.5em;min-width:0;padding:0 1.1em;font-weight:700;color:var(--sw-quiet);white-space:nowrap;transition:color .18s ease,background .18s ease,box-shadow .18s ease}
.fmsw-tabs button[data-on]{color:var(--sw-accent)}
.fmsw[data-look=line] .fmsw-tabs{box-shadow:inset 0 -1px 0 var(--sw-line)}.fmsw[data-look=line] .fmsw-tabs button[data-on]{box-shadow:inset 0 -3px 0 var(--sw-accent)}
.fmsw[data-look=pills] .fmsw-tabs button{border-radius:99px;background:var(--sw-soft)}.fmsw[data-look=pills] .fmsw-tabs button[data-on]{background:var(--sw-accent);color:#fff}
.fmsw[data-look=even] .fmsw-tabs{gap:0;padding:3px;border-radius:12px;background:color-mix(in srgb,currentColor 8%,transparent)}.fmsw[data-look=even] .fmsw-tabs button{flex:1 1 0;border-radius:9px}.fmsw[data-look=even] .fmsw-tabs button[data-on]{background:#fff;color:#101828;box-shadow:0 1px 5px rgba(16,24,40,.18)}
.fmsw[data-look=side] .fmsw-tabs{flex-direction:column;overflow:hidden auto}.fmsw[data-look=side] .fmsw-tabs button{flex:0 0 3.2em;justify-content:flex-start;border-radius:9px;white-space:normal;text-align:left;line-height:1.2}.fmsw[data-look=side] .fmsw-tabs button[data-on]{background:color-mix(in srgb,var(--sw-accent) 11%,transparent)}
.fmsw-heads{position:absolute;inset:0}
.fmsw-heads button{position:absolute;left:0;right:0;width:100%;display:flex;align-items:center;gap:.6em;padding:0 .9em;font-weight:700;transition:top .26s ${EASE},background .18s ease}
.fmsw-heads button>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fmsw-heads button>svg:last-child{transition:transform .26s ${EASE};color:var(--sw-quiet)}.fmsw-heads button[data-on]>svg:last-child{transform:rotate(180deg)}
.fmsw[data-look=lines] .fmsw-heads button{border-bottom:1px solid var(--sw-line);padding:0 .2em}.fmsw[data-look=lines] .fmsw-heads button[data-on]{color:var(--sw-accent);border-color:transparent}
.fmsw[data-look=cards] .fmsw-heads button{border-radius:10px;background:var(--sw-soft)}.fmsw[data-look=cards] .fmsw-heads button[data-on]{background:var(--sw-accent);color:#fff}.fmsw[data-look=cards] .fmsw-heads button[data-on]>svg{color:#fff}
/* steps */
.fmsw-steps{display:flex;height:100%;gap:0}
.fmsw-step{position:relative;display:flex!important;min-width:0}
.fmsw-step .no{position:relative;z-index:1;display:grid;place-items:center;flex:none;width:2.5em;height:2.5em;border-radius:50%;background:color-mix(in srgb,var(--sw-accent) 13%,#fff);color:var(--sw-accent);font-weight:800;transition:background .25s ease,color .25s ease}
.fmsw-step.done .no{background:var(--sw-accent);color:#fff}
.fmsw-step strong{display:block;font-weight:800;line-height:1.25}.fmsw-step p{margin-top:.25em;color:var(--sw-quiet);white-space:pre-line}
.fmsw[data-look=path]{display:flex;flex-direction:column}.fmsw[data-look=path] .fmsw-steps{flex:none;height:auto}
.fmsw[data-look=path] .fmsw-step{flex:1 1 0;flex-direction:column;align-items:center;gap:.6em;text-align:center;padding:0 .4em}
.fmsw-step .bar{position:absolute;background:var(--sw-line);overflow:hidden}.fmsw-step .bar::after{content:"";position:absolute;inset:0;background:var(--sw-accent);transform:scaleX(0);transform-origin:left;transition:transform .35s ease}.fmsw-step.past .bar::after{transform:none}
.fmsw[data-look=path] .bar{left:calc(50% + 1.5em);right:calc(-50% + 1.5em);top:1.2em;height:2px}
.fmsw[data-look=timeline] .fmsw-steps{flex-direction:column}.fmsw[data-look=timeline] .fmsw-step{flex:1 1 0;gap:1em;align-items:flex-start}
.fmsw[data-look=timeline] .bar{left:1.2em;top:2.8em;bottom:.3em;width:2px}.fmsw[data-look=timeline] .bar::after{transform:scaleY(0);transform-origin:top}.fmsw[data-look=timeline] .past .bar::after{transform:none}
.fmsw[data-look=cards] .fmsw-steps{gap:10pt}.fmsw[data-look=cards] .fmsw-step{flex:1 1 0;flex-direction:column;gap:.7em;padding:1em;border-radius:12px;background:var(--sw-soft);overflow:hidden}.fmsw[data-look=cards] .fmsw-step img{width:calc(100% + 2em);max-width:none;margin:-1em -1em 0;height:42%;object-fit:cover}
.fmsw-detail{position:relative;flex:1;min-height:0;margin-top:1em;display:flex;gap:1.2em;padding:1em;border-radius:12px;background:var(--sw-soft);overflow:auto}.fmsw-detail img{flex:none;width:38%;border-radius:8px;object-fit:cover}.fmsw-detail p{white-space:pre-line}
/* pictures */
.fmsw-track{position:absolute;inset:0;display:flex;gap:var(--gap,0px);touch-action:pan-y;will-change:transform}
.fmsw-slide{position:relative;flex:0 0 var(--w,100%);height:100%;overflow:hidden;border-radius:var(--sw-round,10px)}
.fmsw-slide img{width:100%;height:100%;pointer-events:none}
.fmsw-cap{position:absolute;left:0;right:0;bottom:0;padding:2.2em 1.1em .8em;background:linear-gradient(transparent,rgba(16,24,40,.72));color:#fff;font-weight:600;pointer-events:none}
.fmsw-pic{position:absolute;inset:0;display:flex;flex-direction:column;gap:8pt}.fmsw-stage{position:relative;flex:1;min-height:0;overflow:hidden;border-radius:var(--sw-round,10px)}
.fmsw-nav{position:absolute;z-index:3;top:50%;transform:translateY(-50%)}.fmsw-nav.prev{left:.8em}.fmsw-nav.next{right:.8em}.fmsw-nav:hover{transform:translateY(-50%) scale(1.06)}
.fmsw-more{position:absolute;z-index:3;right:.8em;top:.8em}
.fmsw-dots{position:absolute;z-index:3;left:50%;bottom:.7em;transform:translateX(-50%);display:flex;gap:2px}.fmsw-dots button{padding:.45em .25em}.fmsw-dots i{display:block;width:.55em;height:.55em;border-radius:9px;background:rgba(255,255,255,.55);box-shadow:0 0 3px rgba(16,24,40,.4);transition:width .2s ease,background .2s ease}.fmsw-dots [aria-current=true] i{width:1.4em;background:#fff}
.fmsw-thumbs{flex:none;display:flex;gap:6pt;height:3.9em;overflow-x:auto;scrollbar-width:none;touch-action:pan-x}.fmsw-thumbs button{flex:none;height:100%;aspect-ratio:4/3;border-radius:7px;overflow:hidden;opacity:.62;transition:opacity .18s ease,box-shadow .18s ease}.fmsw-thumbs img{width:100%;height:100%;object-fit:cover}.fmsw-thumbs [aria-current=true]{opacity:1;box-shadow:inset 0 0 0 2.5px var(--sw-accent)}.fmsw-thumbs [aria-current=true] img{transform:scale(.88);border-radius:4px}
.fmsw-grid{position:absolute;inset:0;display:grid;gap:7pt}.fmsw-grid>button,.fmsw-grid>div{position:relative;min-width:0;min-height:0;overflow:hidden;border-radius:var(--sw-round,10px);background:var(--sw-soft)}.fmsw-grid img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:transform .35s ${EASE}}.fmsw-grid>button:hover img{transform:scale(1.04)}
.fmsw-grid .rest{position:absolute;inset:0;display:grid;place-items:center;background:rgba(16,24,40,.56);color:#fff;font-size:1.7em;font-weight:800}
/* full screen */
.fmswv{position:fixed;inset:0;z-index:2147483400;color:#fff;font:500 15px/1.4 Inter,ui-sans-serif,system-ui,sans-serif;touch-action:none;user-select:none}
.fmswv-back{position:absolute;inset:0;background:rgba(9,11,16,.94)}.fmswv-row{position:absolute;inset:0;display:flex}.fmswv-row>div{flex:0 0 100%;height:100%;padding:52px 14px 62px;display:grid;place-items:center;min-width:0;min-height:0}.fmswv-row img,.fmswv-row video{max-width:100%;max-height:100%;object-fit:contain;border-radius:6px;min-width:0;min-height:0}
.fmswv iframe{width:min(100%,1280px);aspect-ratio:16/9;max-height:100%;border:0;border-radius:8px;background:#000}
.fmswv-x{position:absolute!important;right:calc(12px + env(safe-area-inset-right,0px));top:calc(10px + env(safe-area-inset-top,0px));z-index:3;width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.14)!important;display:grid!important;place-items:center;font-size:20px!important}
.fmswv-side{position:absolute!important;top:50%;z-index:3;width:48px;height:48px;margin-top:-24px;border-radius:50%;background:rgba(255,255,255,.14)!important;display:grid!important;place-items:center;font-size:22px!important}.fmswv-side.prev{left:14px}.fmswv-side.next{right:14px}@media(pointer:coarse){.fmswv-side{display:none!important}}
.fmswv-foot{position:absolute;left:0;right:0;bottom:calc(16px + env(safe-area-inset-bottom,0px));padding:0 20px;text-align:center;pointer-events:none}.fmswv-foot small{display:block;opacity:.6;font-size:12px}
/* video */
.fmsw-video{position:absolute;inset:0;overflow:hidden;border-radius:var(--sw-round,10px);background:#0b0d12;color:#fff}
.fmsw-video[data-clear]{background:transparent}
.fmsw-video video,.fmsw-video iframe,.fmsw-video>img{position:absolute;inset:0;width:100%;height:100%;border:0;object-fit:contain}.fmsw-video[data-fit=cover] video,.fmsw-video[data-fit=cover]>img{object-fit:cover}
.fmsw-video>button.big{position:absolute;z-index:2;inset:0;display:grid;place-items:center;width:100%;cursor:pointer}.fmsw-video .big span{display:grid;place-items:center;width:4.8em;height:4.8em;border-radius:50%;background:rgba(255,255,255,.94);color:#101828;box-shadow:0 8px 30px rgba(0,0,0,.4);transition:transform .2s ${EASE}}.fmsw-video .big:hover span{transform:scale(1.07)}.fmsw-video .big svg{width:2em;height:2em;margin-left:.15em}
.fmsw-vbar{position:absolute;z-index:3;left:0;right:0;bottom:0;display:flex;align-items:center;gap:.2em;padding:1.9em .6em .45em;background:linear-gradient(transparent,rgba(0,0,0,.74));font-size:max(11pt,var(--sw-size,12pt));transition:opacity .2s ease}
.fmsw-video.is-quiet .fmsw-vbar{opacity:0;pointer-events:none}.fmsw-video.is-quiet{cursor:none}
.fmsw-vbar button{display:grid;place-items:center;flex:none;width:2.5em;height:2.5em;border-radius:8px}.fmsw-vbar button:hover{background:rgba(255,255,255,.16)}.fmsw-vbar svg{width:1.4em;height:1.4em}.fmsw-vbar [aria-pressed=true]{color:#fff;background:rgba(255,255,255,.2)}
.fmsw-vbar time{flex:none;padding:0 .5em;font-size:.82em;font-weight:600;font-variant-numeric:tabular-nums}
.fmsw-line{position:relative;flex:1;min-width:2em;height:2.5em;cursor:pointer;touch-action:none}.fmsw-line::before,.fmsw-line i{content:"";position:absolute;left:0;top:50%;height:4px;margin-top:-2px;border-radius:4px}.fmsw-line::before{right:0;background:rgba(255,255,255,.32)}.fmsw-line i{width:0;background:#fff}
.fmsw-line b{position:absolute;top:50%;width:4px;height:10px;margin:-5px 0 0 -2px;border-radius:2px;background:#fff;box-shadow:0 0 0 1.5px rgba(0,0,0,.45)}.fmsw-line u{position:absolute;top:50%;width:13px;height:13px;margin:-6.5px;border-radius:50%;background:#fff;box-shadow:0 1px 5px rgba(0,0,0,.4)}
.fmsw-chapters{position:absolute;z-index:4;right:.6em;bottom:3.4em;max-width:80%;max-height:66%;overflow:auto;padding:.35em;border-radius:12px;background:rgba(20,23,31,.95);box-shadow:0 10px 36px rgba(0,0,0,.45);transform-origin:100% 100%}.fmsw-chapters button{display:flex;gap:.9em;width:100%;padding:.62em .8em;border-radius:8px;font-weight:600}.fmsw-chapters button:hover,.fmsw-chapters [data-on]{background:rgba(255,255,255,.13)}.fmsw-chapters time{opacity:.65;font-variant-numeric:tabular-nums}
.fmsw-hear{position:absolute!important;z-index:3;left:.8em;top:.8em;display:flex!important;align-items:center;gap:.5em;padding:.55em 1em!important;border-radius:99px;background:rgba(16,24,40,.72)!important;font-weight:700}
.fmsw-video ::cue{background:rgba(0,0,0,.7);font-family:inherit}
.fmsw-scrub{cursor:ew-resize;touch-action:pan-y}.fmsw-scrub canvas{position:absolute;inset:0;width:100%;height:100%}
.fmsw-hint{position:absolute;z-index:2;left:50%;bottom:1em;transform:translateX(-50%);display:flex;align-items:center;gap:.5em;padding:.5em 1em;border-radius:99px;background:rgba(16,24,40,.68);color:#fff;font-weight:700;font-size:.92em;white-space:nowrap;pointer-events:none;transition:opacity .3s ease}.is-used>.fmsw-hint{opacity:0}
.fmsw-meter{position:absolute;z-index:2;left:8%;right:8%;bottom:.45em;height:3px;border-radius:3px;background:rgba(255,255,255,.4);overflow:hidden}.fmsw-meter i{display:block;height:100%;width:0;background:#fff}
/* sound */
.fmsw-audio{display:flex;align-items:center;gap:.8em;height:100%;padding:0 .9em 0 .5em;border-radius:99px;background:var(--sw-soft)}.fmsw[data-look=card] .fmsw-audio{border-radius:14px;padding:0 1.1em;background:#fff;color:#101828;box-shadow:0 2px 14px rgba(16,24,40,.12)}
.fmsw-audio>button{display:grid;place-items:center;flex:none;width:2.7em;height:2.7em;border-radius:50%;background:var(--sw-accent);color:#fff}.fmsw-audio>div{flex:1;min-width:0}.fmsw-audio strong{display:block;font-size:.92em;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.fmsw-audio time{flex:none;font-size:.82em;color:var(--sw-quiet);font-variant-numeric:tabular-nums}
.fmsw-audio .fmsw-line{height:1.3em}.fmsw-audio .fmsw-line::before{background:var(--sw-line)}.fmsw-audio .fmsw-line i,.fmsw-audio .fmsw-line u{background:var(--sw-accent)}
/* tables, sums, questions */
.fmsw-table{position:absolute;inset:0;display:grid;overflow:hidden}
.fmsw-table>div{display:flex;align-items:center;min-width:0;padding:.3em .8em;line-height:1.25}.fmsw-table .val{justify-content:center;text-align:center;font-weight:600}.fmsw-table .val svg{width:1.6em;height:1.6em;padding:.25em;border-radius:50%}.fmsw-table .yes svg{background:color-mix(in srgb,var(--sw-accent) 15%,transparent);color:var(--sw-accent)}.fmsw-table .no svg{color:color-mix(in srgb,currentColor 38%,transparent)}
.fmsw-table .head{flex-direction:column;justify-content:center;gap:.2em;text-align:center;font-weight:800;font-size:1.06em}.fmsw-table .head img{height:3em;max-width:100%;object-fit:contain}.fmsw-table .head small{font-size:.8em;font-weight:600;color:var(--sw-quiet)}.fmsw-table .best .chip{padding:.15em .8em;border-radius:99px;background:var(--sw-accent);color:#fff;font-size:.72em;font-weight:800}
.fmsw[data-look=lines] .fmsw-table .cell{border-top:1px solid var(--sw-line)}.fmsw[data-look=lines] .fmsw-table .best{background:color-mix(in srgb,var(--sw-accent) 8%,transparent)}
.fmsw[data-look=bold] .fmsw-table .head,.fmsw[data-look=bold] .fmsw-table .corner{background:var(--sw-accent);color:#fff}.fmsw[data-look=bold] .fmsw-table .head small{color:inherit;opacity:.8}.fmsw[data-look=bold] .fmsw-table .best .chip{background:#fff;color:var(--sw-accent)}.fmsw[data-look=bold] .fmsw-table .odd{background:var(--sw-soft)}.fmsw[data-look=bold] .fmsw-table{border-radius:12px}
.fmsw[data-look=columns] .fmsw-table{column-gap:8pt}.fmsw[data-look=columns] .fmsw-table .val,.fmsw[data-look=columns] .fmsw-table .head{background:var(--sw-soft)}.fmsw[data-look=columns] .fmsw-table .head{border-radius:12px 12px 0 0}.fmsw[data-look=columns] .fmsw-table .last{border-radius:0 0 12px 12px}.fmsw[data-look=columns] .fmsw-table .best{background:var(--sw-accent);color:#fff}.fmsw[data-look=columns] .fmsw-table .best svg{background:rgba(255,255,255,.2)!important;color:#fff!important}.fmsw[data-look=columns] .fmsw-table .best small{color:inherit;opacity:.85}.fmsw[data-look=columns] .fmsw-table .best .chip{background:#fff;color:var(--sw-accent)}
.fmsw-calc{position:absolute;inset:0;display:flex;gap:1.6em}.fmsw[data-look=stack] .fmsw-calc{flex-direction:column;gap:1em}
.fmsw-asks{flex:1.3;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:1.15em}.fmsw-ask{display:block}.fmsw-ask>span{display:flex;align-items:baseline;gap:.8em;font-weight:600}.fmsw-ask>span b{margin-left:auto;font-weight:800;font-size:1.12em;font-variant-numeric:tabular-nums;white-space:nowrap}
.fmsw-ask input[type=range]{appearance:none;display:block;width:100%;height:1.9em;margin:.1em 0 0;background:none;cursor:pointer;touch-action:none}.fmsw-ask input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:6px;background:linear-gradient(90deg,var(--sw-accent) var(--at,50%),var(--sw-line) var(--at,50%))}.fmsw-ask input[type=range]::-moz-range-track{height:6px;border-radius:6px;background:linear-gradient(90deg,var(--sw-accent) var(--at,50%),var(--sw-line) var(--at,50%))}
.fmsw-ask input[type=range]::-webkit-slider-thumb{appearance:none;width:1.6em;height:1.6em;margin-top:calc(3px - .8em);border-radius:50%;background:#fff;border:0;box-shadow:0 1px 6px rgba(16,24,40,.36),inset 0 0 0 .32em var(--sw-accent)}.fmsw-ask input[type=range]::-moz-range-thumb{width:1.6em;height:1.6em;border-radius:50%;background:#fff;border:0;box-shadow:0 1px 6px rgba(16,24,40,.36),inset 0 0 0 .32em var(--sw-accent)}
.fmsw-ask input[type=text]{width:8em;margin-left:auto;padding:.42em .7em;border:1px solid var(--sw-line);border-radius:9px;background:#fff;color:#101828;font:inherit;font-weight:700;text-align:right}
.fmsw-seg{display:flex;gap:4px;margin-top:.45em}.fmsw-seg button{flex:1;padding:.55em .4em;border-radius:9px;background:var(--sw-soft);font-weight:700;text-align:center}.fmsw-seg button[aria-pressed=true]{background:var(--sw-accent);color:#fff}
.fmsw-sum{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:.8em;padding:1.4em;border-radius:16px;background:var(--sw-soft)}.fmsw[data-look=bold] .fmsw-sum{background:var(--sw-accent);color:#fff}.fmsw[data-look=stack] .fmsw-sum{flex:none;flex-flow:row wrap;align-items:baseline;gap:.6em 2em;padding:1em 1.3em}
/* a slide as one column on a phone (doc-renderer): what a widget holds is as tall as it needs, numbers over what comes out of them */
.fmdoc-page[data-phone] .fmsw{min-height:inherit}.fmdoc-page[data-phone] :is(.fmsw-table,.fmsw-calc){position:relative;inset:auto;min-height:inherit}.fmdoc-page[data-phone] .fmsw-table .cell{min-height:3.4em}.fmdoc-page[data-phone] .fmsw-calc{flex-direction:column}.fmdoc-page[data-phone] .fmsw-sum{flex:none}
.fmdoc-page[data-phone] .fmsw-tabs{min-height:46px}.fmdoc-page[data-phone] [data-list-in-column],.fmdoc-page[data-phone] [data-list-in-column] :is(.fmsw,.fmsw-heads){display:contents!important}.fmdoc-page[data-phone] .fmsw-heads button{position:relative;top:auto!important;height:auto!important;min-height:3.4em;margin-bottom:8px;grid-column:1}
.fmsw-out b{display:block;font-weight:800;font-size:1.3em;line-height:1.15;font-variant-numeric:tabular-nums}.fmsw-out.main b{font-size:2.7em;letter-spacing:-.02em}.fmsw-out span{font-weight:600;opacity:.75}.fmsw-fine{font-size:.78em;opacity:.7}
.fmsw-quiz{position:absolute;inset:0;display:flex;flex-direction:column;gap:1.1em}.fmsw-quiz h4{font-size:1.65em;font-weight:800;line-height:1.2;letter-spacing:-.01em}.fmsw-quiz .way{display:flex;gap:5px}.fmsw-quiz .way i{flex:1;height:4px;border-radius:4px;background:var(--sw-line);transition:background .25s ease}.fmsw-quiz .way i.on{background:var(--sw-accent)}
.fmsw-answers{flex:1;min-height:0;display:grid;gap:.7em;align-content:stretch}.fmsw-answers button{position:relative;display:flex;align-items:center;gap:.9em;min-width:0;padding:.8em 1.1em;border-radius:14px;background:var(--sw-soft);font-weight:700;font-size:1.08em;box-shadow:inset 0 0 0 1.5px transparent;transition:box-shadow .15s ease,transform .15s ease,background .15s ease}.fmsw-answers button:hover{box-shadow:inset 0 0 0 1.5px var(--sw-accent)}.fmsw-answers button[aria-pressed=true]{background:color-mix(in srgb,var(--sw-accent) 13%,transparent);box-shadow:inset 0 0 0 2px var(--sw-accent)}.fmsw-answers svg{width:1.6em;height:1.6em;color:var(--sw-accent)}
.fmsw[data-look=cards] .fmsw-answers button{flex-direction:column;justify-content:center;text-align:center}.fmsw-answers button.pic{padding:0 0 .8em;overflow:hidden}.fmsw-answers button.pic img{flex:1;min-height:0;width:100%;object-fit:cover}.fmsw[data-look=list] .fmsw-answers button.pic{padding:0 1.1em 0 0}.fmsw[data-look=list] .fmsw-answers button.pic img{flex:none;width:6em;height:100%}
.fmsw-back{align-self:flex-start;display:flex!important;align-items:center;gap:.4em;font-weight:700;color:var(--sw-quiet)!important;padding:.3em 0!important}
.fmsw-found{flex:1;display:flex;flex-direction:column;align-items:flex-start;justify-content:center;gap:.8em}.fmsw-found strong{font-size:2em;font-weight:800;line-height:1.15}.fmsw-found p{font-size:1.1em;color:var(--sw-quiet);white-space:pre-line}
/* reviews, numbers, the rest */
.fmsw-stars{display:flex;gap:.1em;color:#f5a623}.fmsw-stars svg.off{color:var(--sw-line)}
.fmsw-review{display:flex;flex-direction:column;gap:.7em;min-width:0;min-height:0}.fmsw-review p{overflow:hidden;white-space:pre-line}.fmsw-review b{font-weight:800}.fmsw-review small{font-size:.86em;color:var(--sw-quiet)}
.fmsw[data-look=wall] .fmsw-wall{position:absolute;inset:0;display:grid;gap:10pt}.fmsw[data-look=wall] .fmsw-review{padding:1.1em;border-radius:14px;background:var(--sw-soft)}.fmsw[data-look=wall] .fmsw-review p{flex:1;font-size:.95em}
.fmsw[data-look=one] .fmsw-review{position:absolute;inset:0;align-items:center;justify-content:center;text-align:center;padding:0 3.4em 1.4em}.fmsw[data-look=one] .fmsw-review p{font-size:1.5em;font-weight:600;line-height:1.4}.fmsw[data-look=one] .fmsw-dots i{background:var(--sw-line);box-shadow:none}.fmsw[data-look=one] .fmsw-dots [aria-current=true] i{background:var(--sw-accent)}
.fmsw-score{position:absolute;inset:0;display:flex;align-items:center;gap:1em}.fmsw-score>b{font-size:3.1em;font-weight:800;letter-spacing:-.03em;line-height:1}.fmsw-score .fmsw-stars{font-size:1.35em}
.fmsw-number{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;gap:.35em}.fmsw-number b{font-size:var(--big,44pt);font-weight:800;line-height:1;letter-spacing:-.03em;font-variant-numeric:tabular-nums;white-space:nowrap}.fmsw-number span{font-weight:600;color:var(--sw-quiet)}.fmsw-number.mid{align-items:center;text-align:center}.fmsw-number.end{align-items:flex-end;text-align:right}
.fmsw-number .track{width:100%;height:.7em;border-radius:9px;background:var(--sw-line);overflow:hidden}.fmsw-number .track i{display:block;height:100%;width:0;border-radius:9px;background:var(--sw-accent)}
.fmsw-ring{container-type:size;position:relative;flex:1;min-height:0;align-self:stretch;display:grid;place-items:center}.fmsw-ring b{font-size:min(var(--big),30cqmin)!important}.fmsw-ring svg{position:absolute;inset:0;width:100%;height:100%}.fmsw-ring circle{fill:none;stroke-width:9;stroke:var(--sw-line)}.fmsw-ring circle+circle{stroke:var(--sw-accent);stroke-linecap:round;transform:rotate(-90deg);transform-origin:50% 50%}
.fmsw-clock{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:.8em}.fmsw-clock div{display:flex;flex-direction:column;align-items:center;gap:.4em;min-width:0}.fmsw-clock b{font-size:var(--big,34pt);font-weight:800;line-height:1;font-variant-numeric:tabular-nums}.fmsw-clock span{font-size:.86em;font-weight:600;color:var(--sw-quiet)}.fmsw[data-look=tiles] .fmsw-clock div{flex:1;height:100%;justify-content:center;border-radius:14px;background:var(--sw-soft)}
.fmsw-pages{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:4px;overflow:hidden;border-radius:var(--sw-round,10px);background:var(--sw-soft)}.fmsw-pages canvas{display:block;max-width:100%;max-height:100%;background:#fff;box-shadow:0 3px 18px rgba(16,24,40,.18)}.fmsw[data-look=scroll] .fmsw-pages{flex-direction:column;justify-content:flex-start;gap:10px;padding:10px;overflow-y:auto;touch-action:pan-y}.fmsw[data-look=scroll] .fmsw-pages canvas{max-height:none;flex:none}
.fmsw-count{position:absolute;z-index:3;left:50%;bottom:.7em;transform:translateX(-50%);padding:.3em .9em;border-radius:99px;background:rgba(16,24,40,.7);color:#fff;font-size:.86em;font-weight:700;font-variant-numeric:tabular-nums}
.fmsw-web{position:absolute;inset:0;overflow:hidden;border-radius:var(--sw-round,10px);background:#fff;box-shadow:inset 0 0 0 1px var(--sw-line)}.fmsw-web iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0;background:#fff}
.fmsw-linkcard{position:absolute;inset:0;display:flex;align-items:center;gap:1em;width:100%;padding:0 1.3em!important;border-radius:14px;background:var(--sw-soft)!important;font-weight:700}.fmsw-linkcard svg{width:1.7em;height:1.7em;color:var(--sw-accent)}.fmsw-linkcard span{min-width:0}.fmsw-linkcard small{display:block;font-weight:500;color:var(--sw-quiet);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmsw-map{position:absolute;inset:0;overflow:hidden;border-radius:var(--sw-round,10px);background:color-mix(in srgb,var(--sw-accent) 7%,#fff)}.fmsw-map svg.ground{position:absolute;inset:0;width:100%;height:100%}.fmsw-map .pin{position:absolute;transform:translate(-50%,-100%);color:var(--sw-accent);font-size:2.1em}.fmsw-map .pin svg{fill:#fff}.fmsw-map .pin img{width:1.55em;height:1.55em;border-radius:50%;object-fit:cover;border:3px solid #fff;box-shadow:0 3px 12px rgba(16,24,40,.35)}.fmsw-map .mark{display:grid;place-items:center;width:1.55em;height:1.55em;border-radius:50%;background:var(--sw-accent);color:#fff;border:3px solid #fff;box-shadow:0 3px 12px rgba(16,24,40,.35)}.fmsw-map .mark svg{fill:none;font-size:.55em}.fmsw-map .here{position:absolute;transform:translate(-50%,-50%);display:grid;place-items:center;width:2.6em;height:2.6em;border-radius:50%;background:#101828;color:#fff;box-shadow:0 0 0 4px #fff,0 4px 16px rgba(16,24,40,.35)}
.fmsw-jobs{position:absolute;inset:0;display:grid;gap:10pt;overflow:hidden}.fmsw-jobs .fmsw-nopic{position:absolute;left:1em;right:1em;bottom:.8em;font-weight:700}.fmsw-jobs>div>svg{position:absolute;left:50%;top:38%;transform:translate(-50%,-50%);font-size:2em;color:var(--sw-accent)}.fmsw-jobs>div{position:relative;overflow:hidden;border-radius:12px;background:var(--sw-soft)}
@media(prefers-reduced-motion:reduce){.fmsw *,.fmsw *::after{animation:none!important;transition:none!important}}
`;
  const h = (tag, cls, words) => { const node = document.createElement(tag); if (cls) node.className = cls; if (words !== undefined && words !== null) node.textContent = words; return node; };
  const button = (cls, label, icon) => { const node = h('button', cls); node.type = 'button'; if (icon) node.innerHTML = ICONS[icon] || ''; if (label) node.setAttribute('aria-label', label); return node; };
  const svg = (name) => { const holder = document.createElement('template'); holder.innerHTML = ICONS[name] || ''; return holder.content.firstChild || document.createTextNode(''); };
  function style(doc) {
    if (!doc || doc.getElementById('fmsw-styles')) return;
    const node = doc.createElement('style');
    node.id = 'fmsw-styles'; node.textContent = STYLES;
    (doc.head || doc.documentElement).appendChild(node);
  }

  // ------------------------------------------------------------------ talking to the player
  const send = (el, name, detail) => el.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
  const act = (el, action) => { if (text(obj(action).type)) send(el, 'fmdp:action', action); };
  /** `what` and `value` are ids and numbers, never what someone typed. */
  const say = (el, type, data) => send(el, 'fmdp:activity', Object.assign({ type }, data));
  const media = (ctx, value, variant) => {
    const ref = obj(value).media && !obj(value).media_id && !obj(value).url ? value.media : value;
    return text(typeof ref === 'string' ? ref : obj(ref).url) || (ref ? Widgets._internal.mediaUrlFor(ctx, ref, variant || obj(ref).variant) : '');
  };

  /**
   * Whether it can be seen now: its slide or pop-up is up and nothing around it waits for a tap. Outside a presentation
   * (a document online) it is seen while it is on the screen. Returns the function that stops watching.
   */
  function whenSeen(el, change) {
    let seen = false, stopped = false, tries = 0, off = () => {};
    const set = (next) => { if (stopped || next === seen) return; seen = next; change(next); };
    const start = () => {
      if (stopped) return;
      const page = el.closest('.fmdoc-page');
      if (!el.isConnected || !page) { if (tries++ < 60) requestAnimationFrame(start); return; }
      if (!el.closest('.fmdp')) {
        if (typeof IntersectionObserver !== 'function') { set(true); return; }
        const eye = new IntersectionObserver((entries) => set(entries[entries.length - 1].isIntersecting), { threshold: .4 });
        eye.observe(el); off = () => eye.disconnect();
        return;
      }
      const around = [], popup = !!el.closest('.fmdp-box');
      for (let at = el; at && at !== page; at = at.parentElement) if (at.hasAttribute('data-node-id')) around.push(at);
      let gone = false;
      const look = () => set(!gone && (popup || page.hasAttribute('data-fmdp-on')) && !around.some((node) => node.hasAttribute('data-fmdp-hidden')));
      const watch = new MutationObserver(look);
      watch.observe(page, { attributes: true, attributeFilter: ['data-fmdp-on'] });
      around.forEach((node) => watch.observe(node, { attributes: true, attributeFilter: ['data-fmdp-hidden'] }));
      const hidden = () => { gone = true; look(); }, shown = () => { gone = false; look(); };
      page.addEventListener('fmdp:hidden', hidden); page.addEventListener('fmdp:shown', shown);
      off = () => { watch.disconnect(); page.removeEventListener('fmdp:hidden', hidden); page.removeEventListener('fmdp:shown', shown); };
      look();
    };
    start();
    return () => { stopped = true; off(); };
  }
  /** Follows a finger or a mouse on `el`. `move` gets how far it went from where it began, as a share of the element. */
  function drag(el, on) {
    let from = null;
    const down = (event) => {
      if (event.button || from) return;
      const box = el.getBoundingClientRect();
      from = { x: event.clientX, y: event.clientY, box, id: event.pointerId, moved: false, t: event.timeStamp };
      if (on.start?.(event, from) === false) { from = null; return; }
      if (event.pointerType === 'mouse') event.preventDefault();
    };
    const move = (event) => {
      if (!from || event.pointerId !== from.id) return;
      const dx = event.clientX - from.x, dy = event.clientY - from.y;
      if (!from.moved && Math.hypot(dx, dy) < 5) return;
      if (!from.moved) { from.moved = true; try { el.setPointerCapture(event.pointerId); } catch (e) { /* the pointer is gone */ } }
      on.move?.({ dx: dx / from.box.width, dy: dy / from.box.height, x: (event.clientX - from.box.left) / from.box.width, y: (event.clientY - from.box.top) / from.box.height, ms: event.timeStamp - from.t }, event);
    };
    const up = (event) => { if (!from || event.pointerId !== from.id) return; const last = from; from = null; on.end?.({ dx: (event.clientX - last.x) / last.box.width, dy: (event.clientY - last.y) / last.box.height, ms: event.timeStamp - last.t, moved: last.moved, cancelled: event.type === 'pointercancel' }, event); };
    // The click at the end of a drag presses nothing.
    let dragged = 0;
    const click = (event) => { if (event.timeStamp - dragged < 60) { event.stopPropagation(); event.preventDefault(); } };
    const released = (event) => { if (from?.moved) dragged = event.timeStamp; up(event); };
    el.setAttribute('data-fmdp-no-swipe', '');
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', released); el.addEventListener('pointercancel', up); el.addEventListener('click', click, true);
  }
  const motion = (el, frames, ms, options) => (el?.animate && !calm() && ms ? el.animate(frames, Object.assign({ duration: ms, easing: EASE }, options)) : null);
  const leave = (el, frames, ms, then) => { const last = motion(el, frames, ms, { fill: 'forwards' }); if (last) last.finished.then(then, then); else then(); };

  // ------------------------------------------------------------------ drawing one
  const LOOKS = (list) => ({ key: 'look', label: T('sw_look', 'Look'), kind: 'select', options: list, group: 'Display' });
  const COLOURS = [
    { key: 'accent', label: T('sw_accent', 'Color'), kind: 'color', group: 'Display' }, { key: 'ink', label: T('sw_ink', 'Text color'), kind: 'color', group: 'Display' },
    { key: 'size', label: T('sw_size', 'Text size'), kind: 'number', min: 6, max: 60, group: 'Display' }
  ];
  const ROUND = { key: 'round', label: T('sw_round', 'Corners'), kind: 'number', min: 0, max: 80, group: 'Display' };
  const ACTION = { key: 'action', label: T('sw_action', 'When tapped'), kind: 'action' };
  const PHOTO = (key, label) => ({ key, label, kind: 'media', accept: 'image/*', mediaKind: 'image' });
  const defs = [];
  /** How light what is painted there is (0 to 1), or null when it cannot be told (nothing there, a photo by itself). */
  const lightOf = (el) => {
    const look = root.getComputedStyle(el), painted = look.backgroundImage !== 'none' ? look.backgroundImage : look.backgroundColor;
    const tones = (words) => { const found = [...words.matchAll(/rgba?\(([^)]+)\)/g)].map((hit) => hit[1].split(/[\s,/]+/).map(Number)).filter((part) => (part[3] ?? 1) > .35); return found.length ? found.reduce((sum, [r, g, b]) => sum + (.299 * r + .587 * g + .114 * b) / 255, 0) / found.length : null; };
    const own = tones(painted);
    if (own !== null) return own;
    // A shape is drawn, not filled in: its paint, or the shade laid over its picture.
    const shape = [...(el.querySelector(':scope>svg')?.children || [])].find((node) => node.tagName !== 'defs'), shade = el.querySelector(':scope>svg [data-fmdoc-fill-overlay]');
    for (const node of [shape, shade]) if (node) { const ink = root.getComputedStyle(node); if (Number(ink.fillOpacity) > .35) { const light = tones(ink.fill); if (light !== null) return light; } }
    return null;
  };
  /** Whether something stands on a dark ground: the nearest fill behind it, an element's or the slide's. */
  function onDark(el) {
    if (!el?.isConnected || !root?.getComputedStyle) return false;
    const page = el.closest('.fmdoc-page'), box = (el.closest('[data-node-id]') || el).getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2, order = (node) => Number(root.getComputedStyle(node).zIndex) || 0;
    const covers = (node) => { const r = node.getBoundingClientRect(); return r.width >= box.width * .8 && r.left <= x && r.right >= x && r.top <= y && r.bottom >= y; };
    /** The fills of these elements under `z`, the nearest first. */
    const among = (list, z) => { for (const node of [...list].filter((other) => other.hasAttribute('data-node-id') && order(other) <= z && covers(other)).sort((a, b) => order(a) - order(b)).reverse()) { const light = lightOf(node); if (light !== null) return light; } return null; };
    let light = el === page ? among(page.children, 0) : null;
    for (let at = el === page ? page : el.closest('[data-node-id]'), first = true; light === null && at; at = at.parentElement, first = false) {
      if (!first || at === page) light = lightOf(at);
      if (light !== null || at === page) break;
      const before = [...(at.parentElement?.children || [])]; light = at.hasAttribute('data-node-id') ? among(before.filter((other) => other !== at && (order(other) < order(at) || before.indexOf(other) < before.indexOf(at))), order(at)) : null;
    }
    return light !== null && light < .45;
  }
  /** draw(box, config, on): `on` is { ctx, still, live, edit, tidy(fn), words(el, setting, value), picture(el, setting) }. */
  /**
   * What goes in `config`, for whoever fills a widget in without its panel (the assistant). A picture, video or file
   * is { media_id } or { url }; an `action` is one of FMPresentActions.ACTIONS.
   */
  const GUIDES = {
    'doc.hotspots': 'media: the picture. points: [{ x: 0.3, y: 0.4 (share of the picture from its top left), title, text, media?, icon?, action? }]. A point with an action does that instead of showing its words.',
    'doc.before_after': 'before and after: two pictures of the same place. start: 50 (where the line is, %). down: true for a line that moves up and down.',
    'doc.photo_carousel': 'media: [{ media: { media_id }, caption: "New ridge, Elm Street" }]. autoplay: true with interval_ms: 5000.',
    'doc.photo_grid': 'media: [{ media: { media_id }, caption }]. columns: 3.',
    'doc.media_popup': 'media: a picture, or video_url: an address. caption. It opens over the slide on a tap. For anything more use a pop-up.',
    'doc.tabs': 'items: [{ label: "Warranty", pane: "<element id>" }], open: the first pane. Each pane is an element of its own on the slide, a frame as a rule, all with the same group and all but the first hidden; the tabs show one of them.',
    'doc.accordion': 'items: [{ label: "How long does it take?", pane: "<element id>" }], open: the first pane. Panes as for doc.tabs: elements with the same group, all but the first hidden, below the headings.',
    'doc.steps': 'items: [{ title: "Inspection", text: "We measure the roof", icon?: "eye", media?, action? }], in order.',
    'doc.video': 'media: an uploaded video, or url: YouTube, Vimeo, Loom, Wistia or a file address. start, end: "0:12". autoplay: true starts it without sound; loop: true. chapters: [{ at: "0:40", title: "The ridge", action? }] (an action runs when the video gets there).',
    'doc.video_swipe': 'media: an uploaded video, or url: a file address (not YouTube). start, end: "0:12". turns: 1 (how many swipes across go through it). loop: true for a walk all the way round.',
    'doc.audio': 'media: a recording, or url: a file address. title.',
    'doc.photo_360': 'media: one equirectangular photo (twice as wide as high). yaw, pitch, zoom: where it starts, in degrees. points: [{ title, yaw, pitch, action? }].',
    'doc.compare_table': 'columns: [{ title: "Architectural", note?, best?: true, action? }], two to five. rows: [{ label: "Warranty", a: "30 years", b: "50 years", c: "yes" }]: a is the first column, b the second; yes and no become marks.',
    'doc.calculator': 'inputs: [{ key: "months", label, kind: "slider" | "number" | "choice", unit: "" | "money" | "percent", value, min, max, step, from?: "total" (starts at the estimate\'s total) }]; a choice has choices: "10, 15, 20". results: [{ label, formula: "pay(rate, months, amount)", unit, main?: true }]. A formula has + - * / ( ), min, max, round, if(test, then, else) and pay. It is an example for the customer, never the estimate\'s price. note: small print.',
    'doc.quiz': 'questions: [{ title, several?: true, answers: [{ text, icon?, points_to?: "metal", action? }] }]. results: [{ id: "metal", title, text, button?, action? }]: the one most answers point to is shown at the end. Without results it says thanks.',
    'doc.reviews': 'source: "collected" shows the company\'s own ratings; limit: 3. source: "typed" with items: [{ text, author, rating: 5, where? }] only for reviews the person gave you word for word; never write one.',
    'doc.nearby_jobs': 'radius_miles: 10, limit: 8. The company\'s finished jobs that are marked to show; nothing to type.',
    'doc.number': 'value: "1,240", before: "$", after: "+", label: "roofs finished". With look ring or bar, most: 100 is the full ring. Only a number the company gave.',
    'doc.countdown': 'to: "2027-03-01T17:00:00-05:00", done: what it says afterwards. Only a deadline that is real.',
    'doc.pdf_pages': 'media: an uploaded PDF. first: 1 (the page it opens at).',
    'doc.web_page': 'url: "https://…", title: words for the link where the site does not allow being shown inside another.'
  };

  const guideOf = (spec) => { const looks = arr(arr(spec.configPanel).find((field) => field.key === 'look')?.options).map((option) => option.value); return [GUIDES[spec.id], looks.length > 1 ? `look: ${looks.join(', ')}.` : '', /\bicon\?/.test(GUIDES[spec.id]) ? `icon: ${CHOICES.join(', ')}.` : '', 'Any of them: accent, ink (colors), size (text, pt).'].filter(Boolean).join(' '); };
  function define(spec) {
    const { draw: _draw, name, about, ...rest } = spec;
    const paint = (el, ctx, still) => {
      while (el.firstChild) el.removeChild(el.firstChild);
      style(el.ownerDocument);
      const config = Object.assign({}, obj(spec.defaults).config, obj(ctx.config)), box = h('div', `fmsw fmsw-w-${spec.id.replace(/^doc\./, '')}`);
      const look = arr(arr(spec.configPanel).find((field) => field.key === 'look')?.options).map((option) => option.value);
      if (look.length) box.dataset.look = look.includes(config.look) ? config.look : look[0];
      if (text(config.accent)) box.style.setProperty('--sw-accent', config.accent);
      // Words are light on a dark slide unless a colour was chosen. The page is put together first.
      if (text(config.ink)) box.style.setProperty('--sw-ink', config.ink); else { const ground = () => { if (onDark(box)) box.style.setProperty('--sw-ink', '#fff'); }; queueMicrotask(() => (box.isConnected ? ground() : root?.requestAnimationFrame?.(ground))); }
      if (num(config.size, 0)) box.style.setProperty('--sw-size', `${num(config.size, 12)}pt`);
      if (config.round !== undefined && config.round !== null && config.round !== '') box.style.setProperty('--sw-round', `${num(config.round, 10)}pt`);
      el.appendChild(box);
      const undo = [], edit = !still && ctx.authoring === true, live = !still && !edit && ctx.showing !== true;
      if (live) box.setAttribute('data-live', '');
      const on = {
        ctx, still, edit, live, look: box.dataset.look || '', tidy: (fn) => { undo.push(fn); return fn; }, frame: obj(obj(ctx.node).frame),
        words(node, setting, value, empty) { node.textContent = text(value) || (edit && empty ? empty : ''); if (edit) { node.setAttribute('data-fmsw-text', setting); if (!text(value) && empty) node.style.opacity = '.45'; } return node; },
        picture(node, setting) { if (edit) node.setAttribute('data-fmsw-media', setting); return node; },
        // What is still to be filled in is for whoever makes the slide: a customer sees nothing there.
        empty(icon, words) { if (live) return; box.appendChild(h('div', 'fmsw-empty')).innerHTML = `<span>${ICONS[icon] || ''}</span>`; if (edit) box.lastChild.firstChild.append(words); }
      };
      const wait = spec.draw(box, config, on);
      return { destroy: () => undo.splice(0).forEach((fn) => { try { fn(); } catch (e) { /* gone with the page */ } }), wait };
    };
    const def = { category: 'interactive', trades: [], tags: [], terms: [], version: 1, title: name, about, configPanel: [], ...rest, guide: guideOf(spec),
      renderStatic(el, ctx) { const drawn = paint(el, ctx, true); return drawn.wait?.then ? drawn.wait.then(() => null, () => null) : null; },
      renderInteractive(el, ctx) { return paint(el, ctx, false); } };
    defs.push(def);
    Widgets?.register(def);
    return def;
  }
  const img = (src, alt, cls) => { const node = h('img', cls); node.src = src; node.alt = alt || ''; node.draggable = false; node.decoding = 'async'; return node; };

  // ------------------------------------------------------------------ pictures, full screen
  /** One picture or video over everything, swiped sideways; it grows out of what was tapped and goes back into it. */
  function openViewer(list, index, from, ctx) {
    const items = arr(list).filter((item) => item.src || item.video);
    if (!items.length) return null;
    const doc = from?.ownerDocument || document;
    style(doc);
    const overlay = h('div', 'fmswv'), back = h('div', 'fmswv-back'), row = h('div', 'fmswv-row'), foot = h('div', 'fmswv-foot'), x = button('fmswv-x', T('sw_close', 'Close'), 'close');
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-label', T('sw_full', 'Full screen')); overlay.setAttribute('data-fmdp-no-swipe', '');
    let at = clamp(index || 0, 0, items.length - 1), closed = false;
    const plays = [];
    items.forEach((item, i) => { const cell = h('div'); if (item.video) plays[i] = { cell, item }; else cell.appendChild(img(item.src, item.caption)); row.appendChild(cell); });
    overlay.append(back, row, foot, x);
    const side = (cls, label, icon, step) => { const node = button(`fmswv-side ${cls}`, label, icon); node.addEventListener('click', () => go(at + step)); overlay.appendChild(node); return node; };
    const prev = side('prev', T('sw_prev', 'Back'), 'left', -1), next = side('next', T('sw_next', 'Next'), 'right', 1);
    function go(to, quick) {
      at = clamp(to, 0, items.length - 1);
      row.style.transition = quick || calm() ? 'none' : `transform .28s ${EASE}`;
      row.style.transform = `translateX(${-100 * at}%)`;
      foot.textContent = ''; if (items[at].caption) foot.append(h('div', '', items[at].caption)); if (items.length > 1) foot.append(h('small', '', `${at + 1} / ${items.length}`));
      prev.hidden = at === 0; next.hidden = at === items.length - 1;
      plays.forEach((play, i) => { if (i === at && !play.stop) play.stop = drawPlayer(play.cell, play.item); else if (i !== at && play.stop) { play.stop(); play.stop = null; play.cell.textContent = ''; } });
    }
    function drawPlayer(cell, item) {
      const source = videoSource({ url: item.video }, ctx || {});
      if (source.embed) { const frame = h('iframe'); frame.src = source.embed({ play: true }); frame.allow = 'autoplay; fullscreen; picture-in-picture'; frame.allowFullscreen = true; cell.appendChild(frame); return () => frame.remove(); }
      const video = h('video'); video.src = source.src; video.controls = true; video.playsInline = true; video.autoplay = true; cell.appendChild(video);
      return () => { video.pause(); video.removeAttribute('src'); video.load(); };
    }
    const key = (event) => {
      if (!['Escape', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(event.key)) return;
      event.stopPropagation(); event.preventDefault();
      if (event.key === 'Escape') close(); else if (event.key === 'Tab') x.focus(); else go(at + (event.key === 'ArrowLeft' ? -1 : 1));
    };
    /** Where the tapped picture stands, for the way in and the way back. */
    const place = () => { const a = from?.isConnected ? from.getBoundingClientRect() : null, b = overlay.getBoundingClientRect(); return a && a.width ? `translate(${a.left + a.width / 2 - b.left - b.width / 2}px,${a.top + a.height / 2 - b.top - b.height / 2}px) scale(${clamp(a.width / b.width, .08, 1)})` : 'scale(.92)'; };
    function close() {
      if (closed) return;
      closed = true;
      doc.removeEventListener('keydown', key, true);
      plays.forEach((play) => play.stop?.());
      overlay.style.pointerEvents = 'none';
      leave(row.children[at].firstChild || row, [{ transform: 'none', opacity: 1 }, { transform: place(), opacity: 0 }], 220, () => {});
      motion(foot, [{ opacity: 1 }, { opacity: 0 }], 160, { fill: 'forwards' }); motion(x, [{ opacity: 1 }, { opacity: 0 }], 160, { fill: 'forwards' });
      leave(back, [{ opacity: 1 }, { opacity: 0 }], 230, () => overlay.remove());
      from?.focus?.({ preventScroll: true });
    }
    let pull = 0;
    drag(row, { move(d) { pull = Math.abs(d.dy) > Math.abs(d.dx) * 1.2 ? d.dy : 0; row.style.transition = 'none'; row.style.transform = pull ? `translate(${-100 * at}%,${pull * 100}%)` : `translateX(${-100 * at + d.dx * 100 * ((at === 0 && d.dx > 0) || (at === items.length - 1 && d.dx < 0) ? .3 : 1)}%)`; back.style.opacity = String(1 - Math.min(.7, Math.abs(pull) * 1.6)); },
      end(d) { back.style.opacity = ''; if (pull && Math.abs(pull) > .14) { row.style.transform = `translateX(${-100 * at}%)`; close(); return; } pull = 0; if (d.moved) go(at + (Math.abs(d.dx) > .18 || (Math.abs(d.dx) > .05 && d.ms < 260) ? (d.dx < 0 ? 1 : -1) : 0)); } });
    x.addEventListener('click', close);
    row.addEventListener('click', (event) => { if (event.target === row || event.target.parentElement === row) close(); });
    doc.addEventListener('keydown', key, true);
    (doc.fullscreenElement || from?.closest?.('.fmdp') || doc.body).appendChild(overlay);
    go(at, true);
    motion(back, [{ opacity: 0 }, { opacity: 1 }], 240); motion(row.children[at].firstChild, [{ transform: place(), opacity: .2 }, { transform: 'none', opacity: 1 }], 280);
    x.focus({ preventScroll: true });
    return { element: overlay, close };
  }
  const pictures = (list, ctx) => arr(list).map((entry) => ({ src: media(ctx, entry), small: media(ctx, entry, 'thumb_640') || media(ctx, entry), caption: text(obj(entry).caption || obj(entry).label), video: /^video\//.test(text(obj(obj(entry).media || entry).content_type)) ? media(ctx, entry) : '' })).filter((entry) => entry.src);

  // ================================================================== pictures you tap
  /** Where a picture lies inside its box, in shares of the box, so a point stays on what it points at. */
  function pictureBox(boxRatio, ratio, fit) {
    const wide = ratio > boxRatio, whole = fit === 'contain' ? wide : !wide;
    return whole ? { x: 0, w: 1, h: boxRatio / ratio, y: (1 - boxRatio / ratio) / 2 } : { y: 0, h: 1, w: ratio / boxRatio, x: (1 - ratio / boxRatio) / 2 };
  }
  define({
    id: 'doc.hotspots', name: T('sw_hotspots', 'Points on a picture'), icon: 'fa-location-crosshairs', about: 'Points on a photo or a drawing. Tap one to read about it, see a picture of it or open a pop-up.',
    tags: ['photo', 'explain', 'tap'], terms: ['hotspot', 'hotspots', 'marker', 'annotate', 'callout', 'anatomy', 'diagram', 'points'],
    defaults: { config: { look: 'dots', media: null, fit: 'cover', points: [{ x: .32, y: .4, title: '', text: '' }, { x: .66, y: .58, title: '', text: '' }] }, frame: { w: 520, h: 320 } },
    configPanel: [PHOTO('media', T('sw_picture', 'Picture')), LOOKS([{ value: 'dots', label: T('sw_dots', 'Dots') }, { value: 'numbers', label: T('sw_numbers', 'Numbers') }, { value: 'labels', label: T('sw_labels', 'Names') }]),
      { key: 'points', label: T('sw_points', 'Points'), kind: 'list', itemLabel: T('sw_point', 'Point'), itemNew: { x: .5, y: .5 }, itemFields: [{ key: 'title', label: T('sw_title', 'Title'), kind: 'text' }, { key: 'text', label: T('sw_text', 'Text'), kind: 'textarea' }, PHOTO('media', T('sw_picture', 'Picture')), { key: 'icon', label: T('sw_icon', 'Icon'), kind: 'select', options: iconChoices() }, ACTION] },
      { key: 'fit', label: T('sw_fit', 'Fit'), kind: 'select', group: 'Display', options: [{ value: 'cover', label: T('sw_fill', 'Fill') }, { value: 'contain', label: T('sw_whole', 'Whole picture') }] }, ROUND, ...COLOURS],
    draw(box, config, on) {
      const src = media(on.ctx, config.media), clip = h('div', 'fmsw-clip'), layer = h('div');
      box.append(clip, layer);
      layer.style.position = 'absolute';
      on.picture(clip, 'media');
      let lie = { x: 0, y: 0, w: 1, h: 1 };
      const lay = () => { Object.assign(layer.style, { left: `${lie.x * 100}%`, top: `${lie.y * 100}%`, width: `${lie.w * 100}%`, height: `${lie.h * 100}%` }); };
      lay();
      let wait = null;
      if (src) {
        const picture = img(src, text(config.alt), 'fmsw-fill');
        picture.style.objectFit = config.fit === 'contain' ? 'contain' : 'cover';
        clip.appendChild(picture);
        const settle = () => { const w = on.frame.w || box.clientWidth, height = on.frame.h || box.clientHeight; if (picture.naturalWidth && w && height) { lie = pictureBox(w / height, picture.naturalWidth / picture.naturalHeight, config.fit); lay(); } };
        if (picture.complete) settle();
        wait = new Promise((done) => { picture.addEventListener('load', () => { settle(); done(); }); picture.addEventListener('error', done); setTimeout(done, 6000); });
      } else on.empty('camera', T('sw_add_picture', 'Add a picture'));
      let open = null;
      const shut = () => { if (!open) return; const { card, spot } = open; open = null; spot.setAttribute('aria-expanded', 'false'); card.style.pointerEvents = 'none'; leave(card, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.9)' }], 140, () => card.remove()); };
      arr(config.points).forEach((point, index) => {
        const named = text(point.title), pressable = on.live && (named || text(point.text) || point.media || text(obj(point.action).type));
        const spot = h(pressable ? 'button' : 'div', `fmsw-point${num(point.x, .5) > .72 ? ' left' : ''}`);
        spot.style.left = `${clamp(num(point.x, .5), 0, 1) * 100}%`; spot.style.top = `${clamp(num(point.y, .5), 0, 1) * 100}%`;
        const showName = named && (on.look === 'labels' || on.still);
        if (on.look !== 'labels' || !named) { const dot = h('span', 'dot'); if (on.look === 'numbers' || (on.still && !point.icon)) dot.textContent = String(index + 1); else dot.appendChild(svg(ICONS[point.icon] ? point.icon : 'plus')); spot.appendChild(dot); }
        if (showName) spot.appendChild(on.words(h('span', 'words'), `points.${index}.title`, named));
        if (on.edit) { spot.setAttribute('data-fmsw-handle', `points.${index}`); spot.style.cursor = 'grab'; }
        layer.appendChild(spot);
        if (!pressable) return;
        spot.type = 'button'; if (named) spot.setAttribute('aria-label', named);
        spot.addEventListener('click', () => {
          box.classList.add('is-used');
          if (text(obj(point.action).type)) { shut(); act(spot, point.action); return; }
          if (open?.spot === spot) { shut(); return; }
          shut();
          say(box, 'action', { what: 'hotspot', value: index + 1 });
          const card = h('div', 'fmsw-card'), words = h('div'), x = button('', T('sw_close', 'Close'), 'close');
          const picture = media(on.ctx, point.media); if (picture) card.appendChild(img(picture, named));
          if (named) words.append(h('strong', '', named)); if (text(point.text)) words.append(h('p', '', text(point.text)));
          if (words.childNodes.length) card.appendChild(words);
          card.appendChild(x); x.addEventListener('click', shut);
          card.setAttribute('data-fmdp-no-swipe', '');
          box.appendChild(card);
          const px = lie.x + num(point.x, .5) * lie.w, py = lie.y + num(point.y, .5) * lie.h, w = card.offsetWidth / box.offsetWidth, height = card.offsetHeight / box.offsetHeight, gap = 20 / box.offsetWidth;
          const left = clamp(px + gap + w <= 1 ? px + gap : px - gap - w, 0, Math.max(0, 1 - w)), top = clamp(py - height / 2, .02, Math.max(.02, .98 - height));
          card.style.left = `${left * 100}%`; card.style.top = `${top * 100}%`; card.style.transformOrigin = `${(px - left) / w * 100}% ${(py - top) / height * 100}%`;
          motion(card, [{ opacity: 0, transform: 'scale(.86)' }, { opacity: 1, transform: 'none' }], 200);
          spot.setAttribute('aria-expanded', 'true'); open = { card, spot };
        });
      });
      if (on.live) clip.addEventListener('click', shut);
      on.tidy(() => { open?.card.remove(); open = null; });
      return wait;
    }
  });

  define({
    id: 'doc.before_after', name: T('sw_before_after', 'Before and after'), icon: 'fa-circle-half-stroke', about: 'Two photos of the same place. Drag across, tap to change, or see them side by side.',
    tags: ['photo', 'proof', 'compare'], terms: ['before after', 'slider', 'transformation', 'reveal', 'old new', 'juxtapose'],
    defaults: { config: { look: 'slider', before: null, after: null, before_label: T('sw_before', 'Before'), after_label: T('sw_after', 'After'), start: 50, down: false }, frame: { w: 480, h: 300 } },
    configPanel: [PHOTO('before', T('sw_before', 'Before')), PHOTO('after', T('sw_after', 'After')), LOOKS([{ value: 'slider', label: T('sw_slider', 'Drag across') }, { value: 'fade', label: T('sw_fade', 'Tap to change') }, { value: 'two', label: T('sw_two', 'Side by side') }]),
      { key: 'before_label', label: T('sw_before_label', 'Name of the first'), kind: 'text' }, { key: 'after_label', label: T('sw_after_label', 'Name of the second'), kind: 'text' },
      { key: 'start', label: T('sw_start_at', 'Starts at (%)'), kind: 'number', min: 0, max: 100, when: { key: 'look', equals: 'slider' }, group: 'Display' }, { key: 'down', label: T('sw_down', 'Top to bottom'), kind: 'toggle', group: 'Display' }, ROUND, ...COLOURS],
    draw(box, config, on) {
      const before = media(on.ctx, config.before), after = media(on.ctx, config.after), names = [text(config.before_label), text(config.after_label)], down = config.down === true;
      const tag = (words, setting, at) => { const node = on.words(h('span', 'fmsw-tag'), setting, words); Object.assign(node.style, at); node.hidden = !words && !on.edit; return node; };
      if (!before && !after) { const clip = box.appendChild(h('div', 'fmsw-clip')); on.picture(clip, 'before'); on.empty('sides', T('sw_add_two', 'Add two pictures')); return null; }
      if (on.look === 'two') {
        const two = box.appendChild(h('div', `fmsw-two${down ? ' down' : ''}`));
        [[before, 'before', 0], [after, 'after', 1]].forEach(([src, key, i]) => { const half = two.appendChild(h('div')); on.picture(half, key); if (src) half.appendChild(img(src, names[i], 'fmsw-fill')); half.appendChild(tag(names[i], `${key}_label`, { left: '.7em', bottom: '.7em' })); if (on.live && src) { half.style.cursor = 'zoom-in'; half.addEventListener('click', () => openViewer([{ src: before, caption: names[0] }, { src: after, caption: names[1] }], i, half)); } });
        return null;
      }
      const clip = box.appendChild(h('div', `fmsw-clip fmsw-ba${down ? ' down' : ''}`)), under = img(after || before, names[1], 'fmsw-fill'), over = img(before || after, names[0], 'fmsw-fill');
      clip.append(under, over);
      if (on.edit) { on.picture(under, 'after'); on.picture(over, 'before'); }
      if (on.look === 'fade') {
        const pick = box.appendChild(h('div', 'fmsw-pick'));
        clip.style.cursor = on.live ? 'pointer' : '';
        let second = on.still;
        const set = (next, quick) => { second = next; over.style.transition = quick || calm() ? 'none' : 'opacity .45s ease'; over.style.opacity = second ? '0' : '1'; [...pick.children].forEach((node, i) => node.setAttribute('aria-pressed', String((i === 1) === second))); };
        names.forEach((name, i) => { const node = on.words(button(''), i ? 'after_label' : 'before_label', name || (i ? T('sw_after', 'After') : T('sw_before', 'Before'))); if (on.live) node.addEventListener('click', () => { if ((i === 1) !== second) { set(i === 1); say(box, 'action', { what: 'before_after', value: i ? 'after' : 'before' }); } }); pick.appendChild(node); });
        if (on.live) clip.addEventListener('click', () => set(!second));
        set(second, true);
        return null;
      }
      const bar = clip.appendChild(h('div', 'fmsw-bar')), grip = h('span', 'fmsw-round');
      grip.innerHTML = ICONS.sides; bar.appendChild(grip);
      const first = tag(names[0], 'before_label', { left: '.8em', top: '.8em' }), last = tag(names[1], 'after_label', down ? { left: '.8em', bottom: '.8em' } : { right: '.8em', top: '.8em' });
      clip.append(first, last);
      let at = clamp(num(config.start, 50), 0, 100);
      const set = (next) => {
        at = clamp(next, 0, 100);
        over.style.clipPath = down ? `inset(0 0 ${100 - at}% 0)` : `inset(0 ${100 - at}% 0 0)`;
        bar.style[down ? 'top' : 'left'] = `${at}%`;
        first.style.opacity = at < 14 ? '0' : '1'; last.style.opacity = at > 86 ? '0' : '1';
        clip.setAttribute('aria-valuenow', String(Math.round(at)));
      };
      set(at);
      if (on.edit) { bar.setAttribute('data-fmsw-handle', 'start'); bar.setAttribute('data-fmsw-axis', down ? 'y' : 'x'); bar.addEventListener('fmsw:moved', (event) => set((down ? event.detail.y : event.detail.x) * 100)); }
      if (!on.live) return null;
      clip.tabIndex = 0; clip.setAttribute('role', 'slider'); clip.setAttribute('aria-label', `${names[0]} / ${names[1]}`); clip.setAttribute('aria-valuemin', '0'); clip.setAttribute('aria-valuemax', '100');
      let used = false;
      const using = () => { if (!used) { used = true; say(box, 'action', { what: 'before_after' }); } };
      clip.style.touchAction = 'none';
      drag(clip, { start(event, from) { set(100 * (down ? (event.clientY - from.box.top) / from.box.height : (event.clientX - from.box.left) / from.box.width)); using(); }, move: (d) => set(100 * (down ? d.y : d.x)) });
      clip.addEventListener('keydown', (event) => { const step = { ArrowLeft: -4, ArrowUp: -4, ArrowRight: 4, ArrowDown: 4 }[event.key]; if (step) { event.preventDefault(); event.stopPropagation(); set(at + step); using(); } });
      return null;
    }
  });

  /** Slides that follow the finger: shared by pictures, reviews. Returns { go, index }. */
  function track(stage, cells, on, options) {
    const line = stage.appendChild(h('div', 'fmsw-track')), share = options.share || 1, gap = options.gap || 0;
    stage.style.setProperty('--w', `${share * 100}%`); stage.style.setProperty('--gap', `${gap}pt`);
    cells.forEach((cell) => line.appendChild(cell));
    let at = 0;
    const shift = (extra) => `translateX(calc(${(1 - share) / 2 * 100 + (extra || 0)}% - ${at} * (${share * 100}% + ${gap}pt)))`;
    const go = (to, quick) => { const last = at; at = options.loop && cells.length > 2 ? (to + cells.length) % cells.length : clamp(to, 0, cells.length - 1); line.style.transition = quick || calm() ? 'none' : `transform .38s ${EASE}`; line.style.transform = shift(); options.change?.(at, last); };
    if (on.live && cells.length > 1) drag(stage, { move(d) { if (Math.abs(d.dy) * box(stage) > Math.abs(d.dx)) return; line.style.transition = 'none'; line.style.transform = shift(d.dx * 100 * ((at === 0 && d.dx > 0) || (at === cells.length - 1 && d.dx < 0) ? .3 : 1)); }, end(d) { if (d.moved) { go(at + (Math.abs(d.dx) > .2 || (Math.abs(d.dx) > .04 && d.ms < 260) ? (d.dx < 0 ? 1 : -1) : 0)); options.used?.(); } } });
    go(0, true);
    return { go, get index() { return at; } };
  }
  const box = (el) => (el.offsetWidth ? el.offsetHeight / el.offsetWidth : 1);
  function dots(count, label, pick) { const row = h('div', 'fmsw-dots'); for (let i = 0; i < count; i += 1) { const dot = button('', `${label} ${i + 1}`); dot.appendChild(h('i')); dot.addEventListener('click', () => pick(i)); row.appendChild(dot); } return { row, set: (at) => [...row.children].forEach((dot, i) => dot.setAttribute('aria-current', String(i === at))) }; }
  const PICTURES = { key: 'media', label: T('sw_pictures', 'Pictures'), kind: 'list', itemLabel: T('sw_picture', 'Picture'), addPicks: 'media', itemFields: [{ key: 'media', label: T('sw_picture', 'Picture'), kind: 'media', accept: 'image/*,video/*' }, { key: 'caption', label: T('sw_caption', 'Words under it'), kind: 'text' }] };

  define({
    id: 'doc.photo_carousel', name: T('sw_gallery', 'Gallery'), icon: 'fa-images', about: 'Photos to swipe through, each with words under it, and full screen on a tap.',
    tags: ['photo', 'gallery', 'proof'], terms: ['carousel', 'slideshow', 'gallery', 'album', 'swipe', 'portfolio', 'past work'],
    defaults: { config: { look: 'slides', media: [], captions: true, autoplay: false, interval_ms: 5000, fit: 'cover' }, frame: { w: 540, h: 320 } },
    configPanel: [PICTURES, LOOKS([{ value: 'slides', label: T('sw_slides', 'One at a time') }, { value: 'thumbs', label: T('sw_thumbs', 'With small pictures') }, { value: 'peek', label: T('sw_peek', 'Next one showing') }]),
      { key: 'captions', label: T('sw_captions_show', 'Words under pictures'), kind: 'toggle', group: 'Display' }, { key: 'autoplay', label: T('sw_moves', 'Moves by itself'), kind: 'toggle', group: 'Display' }, { key: 'interval_ms', label: T('sw_every', 'Every (ms)'), kind: 'number', min: 1500, max: 30000, step: 500, when: { key: 'autoplay', equals: true }, group: 'Display' },
      { key: 'fit', label: T('sw_fit', 'Fit'), kind: 'select', group: 'Display', options: [{ value: 'cover', label: T('sw_fill', 'Fill') }, { value: 'contain', label: T('sw_whole', 'Whole picture') }] }, ROUND, ...COLOURS],
    draw(root, config, on) {
      const items = pictures(arr(config.media).length ? config.media : obj(on.ctx.data).media, on.ctx);
      if (!items.length) { root.appendChild(h('div', 'fmsw-clip')); on.empty('camera', T('sw_add_pictures', 'Add pictures')); return null; }
      const whole = root.appendChild(h('div', 'fmsw-pic')), stage = whole.appendChild(h('div', 'fmsw-stage')), marks = [];
      const cells = (on.still ? items.slice(0, on.look === 'peek' ? 2 : 1) : items).map((item, i) => { const cell = h('div', 'fmsw-slide'), picture = img(item.src, item.caption); picture.style.objectFit = config.fit === 'contain' ? 'contain' : 'cover'; if (i > 1) picture.loading = 'lazy'; cell.appendChild(picture); if (config.captions !== false && (item.caption || on.edit)) { const cap = on.words(h('div', 'fmsw-cap'), `media.${i}.caption`, item.caption); if (item.caption) cell.appendChild(cap); } return cell; });
      let timer = 0, seen = false;
      const later = () => { clearTimeout(timer); if (seen && config.autoplay === true && items.length > 1) timer = setTimeout(() => { line.go(line.index === items.length - 1 ? 0 : line.index + 1); later(); }, clamp(num(config.interval_ms, 5000), 1500, 30000)); };
      const used = () => { say(root, 'action', { what: 'gallery', value: line.index + 1 }); later(); };
      const line = track(stage, cells, on, { share: on.look === 'peek' ? .82 : 1, gap: on.look === 'peek' ? 8 : 0, change: (at) => { marks.forEach((mark) => mark(at)); if (on.look === 'peek') cells.forEach((cell, i) => { cell.style.transition = 'opacity .25s ease'; cell.style.opacity = i === at || on.still ? '1' : '.55'; }); }, used });
      if (items.length > 1 && on.look === 'thumbs') {
        const row = whole.appendChild(h('div', 'fmsw-thumbs')); row.setAttribute('data-fmdp-no-swipe', '');
        items.forEach((item, i) => { const small = button('', `${T('sw_picture', 'Picture')} ${i + 1}`); small.appendChild(img(item.small, '')); small.addEventListener('click', () => { line.go(i); used(); }); row.appendChild(small); });
        marks.push((at) => [...row.children].forEach((small, i) => { small.setAttribute('aria-current', String(i === at)); if (i === at && on.live && row.scrollWidth > row.clientWidth) row.scrollTo({ left: small.offsetLeft - row.clientWidth / 2 + small.offsetWidth / 2, behavior: calm() ? 'auto' : 'smooth' }); }));
      }
      if (items.length > 1 && !on.still) {
        const prev = button('fmsw-round fmsw-nav prev', T('sw_prev', 'Back'), 'left'), next = button('fmsw-round fmsw-nav next', T('sw_next', 'Next'), 'right');
        prev.addEventListener('click', () => { line.go(line.index - 1); used(); }); next.addEventListener('click', () => { line.go(line.index + 1); used(); });
        stage.append(prev, next); marks.push((at) => { prev.hidden = at === 0; next.hidden = at === items.length - 1; });
        if (on.look !== 'thumbs' && items.length < 13) { const row = dots(items.length, T('sw_picture', 'Picture'), (i) => { line.go(i); used(); }); stage.appendChild(row.row); marks.push(row.set); }
      }
      line.go(0, true);
      if (on.live) {
        cells.forEach((cell, i) => { cell.style.cursor = 'zoom-in'; cell.addEventListener('click', () => { say(root, 'open', { what: 'gallery', value: i + 1 }); openViewer(items, i, cell, on.ctx); }); });
        on.tidy(whenSeen(root, (next) => { seen = next; later(); }));
        on.tidy(() => clearTimeout(timer));
      }
      return null;
    }
  });
  define({
    id: 'doc.photo_grid', name: T('sw_grid', 'Photo grid'), icon: 'fa-table-cells', about: 'Several photos at once. Tap one for full screen.', category: 'media',
    tags: ['photo', 'gallery'], terms: ['grid', 'mosaic', 'collage', 'wall', 'photos'],
    defaults: { config: { look: 'even', media: [], columns: 3, captions: true }, frame: { w: 540, h: 260 } },
    configPanel: [PICTURES, LOOKS([{ value: 'even', label: T('sw_even', 'Even') }, { value: 'first', label: T('sw_first_big', 'First one big') }]), { key: 'columns', label: T('sw_columns', 'Columns'), kind: 'number', min: 1, max: 6, group: 'Display' }, { key: 'captions', label: T('sw_captions_show', 'Words under pictures'), kind: 'toggle', group: 'Display' }, ROUND, ...COLOURS],
    draw(root, config, on) {
      const items = pictures(arr(config.media).length ? config.media : obj(on.ctx.data).media, on.ctx), columns = clamp(Math.round(num(config.columns, 3)), 1, 6), big = on.look === 'first' && items.length > 2;
      if (!items.length) { root.appendChild(h('div', 'fmsw-clip')); on.empty('camera', T('sw_add_pictures', 'Add pictures')); return null; }
      const cols = big ? Math.max(3, columns) : columns, room = big ? items.length + 3 : items.length, shape = on.frame.w && on.frame.h ? on.frame.w / on.frame.h : 2, rows = Math.max(big ? 2 : 1, Math.ceil(room / cols)), most = Math.max(big ? 2 : 1, Math.round(cols / shape * 1.6)), used = Math.min(rows, most), fits = used * cols - (big ? 3 : 0);
      const grid = root.appendChild(h('div', 'fmsw-grid'));
      grid.style.gridTemplate = `repeat(${used},minmax(0,1fr)) / repeat(${cols},minmax(0,1fr))`;
      items.slice(0, fits).forEach((item, i) => {
        const cell = h(on.live ? 'button' : 'div'); if (on.live) { cell.type = 'button'; cell.style.cursor = 'zoom-in'; cell.addEventListener('click', () => { say(root, 'open', { what: 'gallery', value: i + 1 }); openViewer(items, i, cell, on.ctx); }); }
        if (big && !i) cell.style.gridArea = 'span 2 / span 2';
        cell.appendChild(img(item.small, item.caption));
        if (config.captions !== false && item.caption) cell.appendChild(on.words(h('div', 'fmsw-cap'), `media.${i}.caption`, item.caption));
        if (i === fits - 1 && items.length > fits) cell.appendChild(h('span', 'rest', `+${items.length - fits}`));
        grid.appendChild(cell);
      });
      return null;
    }
  });
  define({
    id: 'doc.media_popup', name: T('sw_media_popup', 'Small picture that opens'), icon: 'fa-magnifying-glass-plus', category: 'media', about: 'A small picture that opens a photo or a video full screen.', tags: ['photo', 'video'], terms: ['lightbox', 'zoom', 'thumbnail'],
    defaults: { config: { look: 'picture', media: null, video_url: '', caption: '' }, frame: { w: 120, h: 90 } },
    configPanel: [PHOTO('media', T('sw_picture', 'Picture')), { key: 'video_url', label: T('sw_video_address', 'Video address'), kind: 'text' }, { key: 'caption', label: T('sw_caption', 'Words under it'), kind: 'text' }, LOOKS([{ value: 'picture', label: T('sw_picture', 'Picture') }, { value: 'button', label: T('sw_button', 'Button') }]), ROUND, ...COLOURS],
    draw(root, config, on) {
      const video = text(obj(config.video).url) || text(config.video) || text(config.video_url) || text(obj(obj(on.ctx.data).video).url), src = media(on.ctx, config.media || obj(on.ctx.data).media), source = video ? videoSource({ url: video }, on.ctx) : null, small = src || text(source?.poster);
      if (!small && !video) { root.appendChild(h('div', 'fmsw-clip')); on.empty('camera', T('sw_add_picture', 'Add a picture')); return null; }
      const tap = h(on.live ? 'button' : 'div', on.look === 'button' ? 'fmsw-btn' : 'fmsw-clip');
      if (on.look === 'button') { tap.append(svg(video ? 'play' : 'expand'), on.words(h('span'), 'caption', config.caption, T('sw_see_it', 'See it'))); tap.style.cssText += 'position:absolute;inset:0;width:100%;height:100%;border-radius:min(var(--sw-round,2em),50%)'; }
      else { if (small) tap.appendChild(img(small, text(config.caption), 'fmsw-fill')); const glyph = h('span', 'fmsw-round'); glyph.innerHTML = ICONS[video ? 'play' : 'expand']; glyph.style.cssText = 'position:absolute;right:.4em;bottom:.4em;font-size:.8em'; tap.appendChild(glyph); }
      root.appendChild(tap); on.picture(tap, 'media');
      if (on.live) { tap.type = 'button'; tap.setAttribute('aria-label', text(config.caption) || T('sw_full', 'Full screen')); tap.addEventListener('click', () => { say(root, 'open', { what: video ? 'video' : 'picture' }); openViewer([{ src: src || small, video, caption: text(config.caption) }], 0, tap, on.ctx); }); }
      return null;
    }
  });

  // ================================================================== tabs and lists that open
  const HEADS = {
    /** Where the open part of a tab or a list stands in its holder, for each look (shares of the holder). */
    tabs: (look, index, count, holder) => { const bar = look === 'side' ? .27 : Math.min(.3, 38 / holder.h); return look === 'side' ? { x: bar + .02, y: 0, w: .98 - bar, h: 1, bar: { x: 0, y: 0, w: bar, h: 1 } } : { x: 0, y: bar + .02, w: 1, h: .98 - bar, bar: { x: 0, y: 0, w: 1, h: bar } }; },
    accordion: (look, index, count, holder) => { const head = Math.min(.8 / count, 38 / holder.h); return { x: 0, y: head * (index + 1) + .01, w: 1, h: 1 - head * count - .02, bar: { x: 0, y: 0, w: 1, h: 1 } }; }
  };
  function heads(id, name, icon, about, terms, looks, draw) {
    return define({ id, name, icon, about, tags: ['organize'], terms, hidden: true, defaults: { config: { look: looks[0].value, items: [], open: '' }, frame: { w: 520, h: 34 } },
      configPanel: [LOOKS(looks), ...COLOURS], draw });
  }
  function headRow(root, config, on, host, place) {
    const items = arr(config.items);
    let open = text(config.open) || text(obj(items[0]).pane);
    const nodes = items.map((item, i) => {
      const node = h(on.live ? 'button' : 'div'); if (on.live) node.type = 'button'; else node.setAttribute('role', 'tab');
      node.setAttribute('data-fmsw-pane', text(item.pane));
      if (ICONS[item.icon]) node.appendChild(svg(item.icon));
      node.appendChild(on.words(h('span'), `items.${i}.label`, item.label, `${i + 1}`));
      host.appendChild(node);
      return node;
    });
    // On the canvas and on paper these are ordinary blocks that look like the buttons they become.
    if (!on.live) nodes.forEach((node) => { const twin = h('button'); twin.type = 'button'; twin.tabIndex = -1; twin.append(...node.childNodes); [...node.attributes].forEach((a) => twin.setAttribute(a.name, a.value)); node.replaceWith(twin); nodes[nodes.indexOf(node)] = twin; });
    const show = (pane) => { open = pane; nodes.forEach((node, i) => { const mine = text(items[i].pane) === open; node.toggleAttribute('data-on', mine); node.setAttribute('aria-selected', String(mine)); }); place?.(nodes, items.findIndex((item) => text(item.pane) === open)); };
    show(open);
    root.addEventListener('fmsw:open', (event) => show(text(event.detail)));
    if (on.live) {
      nodes.forEach((node, i) => node.addEventListener('click', () => {
        const pane = text(items[i].pane), again = pane === open;
        if (again && !place) return;
        act(root, again ? { type: 'show', nodes: [pane], mode: 'hide' } : { type: 'show', nodes: [pane], mode: 'only' });
        show(again ? '' : pane);
        if (host.scrollWidth > host.clientWidth) node.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
      }));
      // Another element may have shown one of them.
      on.tidy(whenSeen(root, (seen) => { if (!seen) return; const page = root.closest('.fmdoc-page'), up = items.find((item) => { const pane = page?.querySelector(`[data-node-id="${CSS.escape(text(item.pane))}"]`); return pane && !pane.hasAttribute('data-fmdp-hidden'); }); if (up) show(text(up.pane)); }));
    }
    return nodes;
  }
  heads('doc.tabs', T('sw_tabs', 'Tabs'), 'fa-folder', 'Several things in one place, one at a time. Each tab holds anything: words, pictures, video, a 3D view.', ['tab', 'sections', 'switch', 'categories'],
    [{ value: 'line', label: T('sw_line', 'Underlined') }, { value: 'pills', label: T('sw_pills', 'Pills') }, { value: 'even', label: T('sw_even_tabs', 'One bar') }, { value: 'side', label: T('sw_side', 'Down the side') }],
    (root, config, on) => { const row = root.appendChild(h('div', 'fmsw-tabs')); row.setAttribute('role', 'tablist'); headRow(root, config, on, row); return null; });
  heads('doc.accordion', T('sw_accordion', 'List that opens'), 'fa-bars-staggered', 'Headings that open one at a time, like questions and answers. Each holds anything.', ['accordion', 'faq', 'questions', 'expand', 'collapse', 'dropdown'],
    [{ value: 'cards', label: T('sw_cards', 'Cards') }, { value: 'lines', label: T('sw_lines', 'Lines') }],
    (root, config, on) => {
      const list = root.appendChild(h('div', 'fmsw-heads')), items = arr(config.items), height = on.frame.h || 300, share = Math.min(.8 / Math.max(1, items.length), 38 / height), gap = on.look === 'cards' ? .012 : 0;
      const nodes = headRow(root, config, on, list, (rows, open) => rows.forEach((row, i) => { row.style.height = `${(share - gap) * 100}%`; row.style.top = `${(open >= 0 && i > open ? 1 - share * (items.length - i) : share * i) * 100}%`; }));
      nodes.forEach((node) => node.appendChild(svg('down')));
      return null;
    });

  const block = (M, words, look) => ({ id: M.generateId('blk'), type: 'paragraph', align: obj(look).align || 'left', runs: [{ text: words, size_pt: obj(look).size || 13, weight: obj(look).weight || 400, color: obj(look).color || '#101828' }] });
  const words = (M, value, frame, look) => M.createNode('text', { name: value.slice(0, 24), frame: { layout: 'absolute', ...frame }, props: { valign: obj(look).valign || 'top', line_height: 1.4, blocks: [block(M, value, look)] } });
  const frameNode = (M, name, frame, props, children, look) => M.createNode('frame', { name, frame: { layout: 'absolute', ...frame }, style: obj(look), props: { background: null, clip: false, overflow: 'visible', ...props }, children });
  const widgetNode = (M, id, frame, config, name) => { const def = Widgets.get(id); return M.createNode('widget', { name: name || def.title, frame: { layout: 'absolute', ...frame }, props: { widget: `${id}@1`, config: Object.assign(JSON.parse(JSON.stringify(obj(def.defaults).config || {})), config || {}) } }); };
  const round = (value) => Math.round(value * 100) / 100;
  const scaled = (share, holder) => ({ x: round(share.x * holder.w), y: round(share.y * holder.h), w: round(share.w * holder.w), h: round(share.h * holder.h) });

  /**
   * The parts of tabs, a list that opens or a card that turns: { kind, holder, head, items: [{ pane, label, icon }] }, or
   * null when `node` is not one. Such a thing is a group of ordinary elements: a row of heads and one frame per part.
   */
  function panes(node) {
    if (!node || node.type !== 'frame') return null;
    const children = arr(node.children), head = children.find((child) => /^doc\.(tabs|accordion)@/.test(text(obj(child.props).widget)));
    if (head) return { kind: head.props.widget.split('@')[0].slice(4), holder: node, head, items: arr(obj(head.props.config).items).map((item) => ({ ...item })) };
    const groups = [...new Set(children.map((child) => text(obj(child.props).group)).filter(Boolean))], parts = children.filter((child) => text(obj(child.props).group) === groups[0]);
    return groups.length === 1 && parts.length > 1 && text(obj(node.props).turns) ? { kind: 'flip', holder: node, head: null, items: parts.map((child) => ({ pane: child.id, label: child.name })) } : null;
  }
  /**
   * The holder with these parts instead (added, taken away, renamed, in another order) or another look: a new node to
   * put in its place. A part that is new gets a frame of its own.
   */
  function setPanes(M, node, items, look) {
    const now = panes(node);
    if (!now?.head || !items.length) return node;
    const next = JSON.parse(JSON.stringify(node)), head = next.children.find((child) => child.id === now.head.id), holder = { w: Number(node.frame.w), h: Number(node.frame.h) }, group = text(obj(next.children.find((child) => text(obj(child.props).group))?.props).group) || M.generateId('grp'), config = head.props.config;
    if (look) config.look = look;
    const keep = [], color = next.children.flatMap((child) => arr(child.children)).map((child) => arr(obj(arr(obj(child.props).blocks)[0]).runs)[0]?.color).find(Boolean);
    const list = items.map((item, index) => {
      const at = scaled(HEADS[now.kind](config.look, index, items.length, holder), holder), old = next.children.find((child) => child.id === item.pane), label = text(item.label) || `${index + 1}`;
      const pane = old || frameNode(M, label, at, { group, fmde_group: false }, [words(M, T('sw_write_here', 'Write here'), { x: 0, y: 0, w: at.w, h: 40 }, { color })]);
      if (old) { const wide = at.w / Number(old.frame.w), tall = at.h / Number(old.frame.h); if (Math.abs(wide - 1) > .01 || Math.abs(tall - 1) > .01) pane.children = arr(pane.children).map((child) => ({ ...child, frame: { ...child.frame, x: round(child.frame.x * wide), w: round(child.frame.w * wide), y: round(child.frame.y * tall), h: round(child.frame.h * tall) } })); }
      pane.name = label; pane.frame = { ...pane.frame, ...at, z: 2 };
      pane.props = { ...pane.props, group, hidden: index > 0 };
      keep.push(pane);
      return { ...item, label, pane: pane.id };
    });
    config.items = list; config.open = list[0].pane;
    head.frame = { ...head.frame, ...scaled(HEADS[now.kind](config.look, 0, items.length, holder).bar, holder), z: 1 };
    next.children = [head, ...next.children.filter((child) => child.id !== head.id && text(obj(child.props).group) !== group), ...keep];
    return next;
  }
  function headed(M, kind, frame, labels, look) {
    const head = widgetNode(M, `doc.${kind}`, { x: 0, y: 0, w: frame.w, h: 34 }, look ? { look } : {});
    const node = frameNode(M, kind === 'tabs' ? T('sw_tabs', 'Tabs') : T('sw_accordion', 'List that opens'), frame, { fmde_group: true }, [head]);
    return setPanes(M, node, labels.map((label) => ({ label })));
  }
  function flipCard(M, frame) {
    const group = M.generateId('grp'), at = { x: 0, y: 0, w: frame.w, h: frame.h }, pad = 22, white = '#ffffff';
    const side = (name, hidden, fill, children) => frameNode(M, name, { ...at, z: 1 }, { group, hidden, clip: true, overflow: 'hidden' }, children, { fill: { type: 'solid', color: fill }, corner_radius: 14 });
    const front = side(T('sw_front', 'Front'), false, 'var(--fm-primary)', [words(M, T('sw_front_words', 'A question'), { x: pad, y: frame.h / 2 - 20, w: frame.w - pad * 2, h: 40 }, { size: 20, weight: 800, color: white, align: 'center' })]);
    const behind = side(T('sw_back_side', 'Back'), true, '#f2f4f7', [words(M, T('sw_back_words', 'The answer'), { x: pad, y: pad, w: frame.w - pad * 2, h: frame.h - pad * 2 }, { size: 14 })]);
    front.props.action = { type: 'show', nodes: [behind.id], mode: 'only', effect: 'flip' }; behind.props.action = { type: 'show', nodes: [front.id], mode: 'only', effect: 'flip' };
    return frameNode(M, T('sw_flip', 'Card that turns'), frame, { fmde_group: true, turns: 'flip' }, [front, behind]);
  }

  define({
    id: 'doc.steps', name: T('sw_steps', 'Steps'), icon: 'fa-list-ol', about: 'What happens, in order: a path of numbers, a line with dates, or cards. Tap a step for more.', tags: ['process', 'organize'],
    terms: ['steps', 'timeline', 'process', 'roadmap', 'schedule', 'what happens next', 'how it works'],
    defaults: { config: { look: 'path', items: [{ title: T('sw_step_1', 'Inspection') }, { title: T('sw_step_2', 'Agreement') }, { title: T('sw_step_3', 'Installation') }] }, frame: { w: 640, h: 220 } },
    configPanel: [{ key: 'items', label: T('sw_steps', 'Steps'), kind: 'list', itemLabel: T('sw_step', 'Step'), itemFields: [{ key: 'title', label: T('sw_title', 'Title'), kind: 'text' }, { key: 'text', label: T('sw_text', 'Text'), kind: 'textarea' }, PHOTO('media', T('sw_picture', 'Picture')), { key: 'icon', label: T('sw_icon', 'Icon'), kind: 'select', options: iconChoices() }, ACTION] },
      LOOKS([{ value: 'path', label: T('sw_path', 'Path') }, { value: 'timeline', label: T('sw_timeline', 'Down a line') }, { value: 'cards', label: T('sw_cards', 'Cards') }]), ...COLOURS],
    draw(root, config, on) {
      const items = arr(config.items).map(obj), row = root.appendChild(h('div', 'fmsw-steps')), detailed = on.look === 'path' && items.some((item) => text(item.text) || item.media);
      const detail = detailed ? root.appendChild(h('div', 'fmsw-detail')) : null;
      if (detail) detail.setAttribute('data-fmdp-no-swipe', '');
      let at = -1;
      const nodes = items.map((item, i) => {
        const press = on.live && (detailed || on.look !== 'path' || text(obj(item.action).type)), node = h(press ? 'button' : 'div', 'fmsw-step'), no = h('span', 'no'), about = h('div'), src = media(on.ctx, item.media);
        if (press) node.type = 'button';
        if (ICONS[item.icon]) no.appendChild(svg(item.icon)); else no.textContent = String(i + 1);
        if (on.look === 'cards' && src) node.appendChild(img(src, text(item.title)));
        node.appendChild(no);
        about.appendChild(on.words(h('strong'), `items.${i}.title`, item.title, T('sw_step', 'Step')));
        if (!detailed && (text(item.text) || (on.edit && on.look !== 'path'))) about.appendChild(on.words(h('p'), `items.${i}.text`, item.text, T('sw_text', 'Text')));
        node.appendChild(about);
        if (i < items.length - 1 && on.look !== 'cards') node.appendChild(h('span', 'bar'));
        row.appendChild(node);
        return node;
      });
      const go = (to, tapped) => {
        const changed = to !== at; at = to;
        nodes.forEach((node, i) => { node.classList.toggle('done', i <= at); node.classList.toggle('past', i < at); });
        if (detail && changed) {
          const item = items[at], src = media(on.ctx, item.media);
          detail.textContent = ''; if (src) detail.appendChild(img(src, text(item.title)));
          detail.appendChild(on.words(h('p'), `items.${at}.text`, item.text, T('sw_text', 'Text')));
          if (tapped) motion(detail, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], 200);
        }
      };
      go(on.live ? 0 : on.edit || detailed ? 0 : items.length - 1);
      if (on.live) nodes.forEach((node, i) => node.addEventListener('click', () => { go(i, true); say(root, 'action', { what: 'step', value: i + 1 }); act(node, items[i].action); }));
      return null;
    }
  });

  // ================================================================== video
  const WHERE = [
    { id: 'youtube', name: 'YouTube', find: /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/ },
    { id: 'vimeo', name: 'Vimeo', find: /vimeo\.com\/(?:video\/|channels\/[\w-]+\/|manage\/videos\/)?(\d+)(?:\/([0-9a-f]{6,}))?/ },
    { id: 'loom', name: 'Loom', find: /loom\.com\/(?:share|embed)\/([0-9a-f]{16,})/ },
    { id: 'wistia', name: 'Wistia', find: /(?:wistia\.(?:com|net)|wi\.st)\/(?:medias|embed(?:\/iframe)?|embed\/medias)\/([a-z0-9]{8,})/i }
  ];
  /** Seconds from 75, "1:15" or "1m15s"; null when nothing is given. */
  function seconds(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    const given = text(value);
    if (!given) return null;
    if (/^\d+(\.\d+)?s?$/.test(given)) return parseFloat(given);
    if (/^\d+(:\d{1,2}){1,2}(\.\d+)?$/.test(given)) return given.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    const parts = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(given);
    return parts ? (Number(parts[1]) || 0) * 3600 + (Number(parts[2]) || 0) * 60 + (Number(parts[3]) || 0) : null;
  }
  const clockWords = (value) => { const s = Math.max(0, Math.floor(value || 0)); return `${s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  /**
   * What plays: { where, id, src } for a file, { where, id, embed(options) -> address, poster } for a video that lives
   * somewhere else. `embed` takes { play, muted, loop, controls, start, end }.
   */
  function videoSource(config, ctx) {
    const file = media(ctx, obj(config).media || obj(obj(ctx).data).media), url = file || text(obj(config).url || obj(obj(ctx).data).url);
    if (!url) return { where: '', src: '' };
    const on = file ? null : WHERE.find((entry) => entry.find.test(url));
    if (!on) return { where: 'file', id: text(obj(obj(config).media).media_id) || 'file', src: /^(https?:|blob:|data:video\/|\/)/i.test(url) ? url : '', poster: obj(config.media).still ? media(ctx, config.media, 'thumb_640') : '' };
    const found = on.find.exec(url), id = found[1], flag = (value) => (value ? '1' : '0'), here = typeof location === 'undefined' ? '' : location.origin;
    const embed = (options) => {
      const o = obj(options), start = Math.floor(num(o.start, 0)), end = num(o.end, 0);
      if (on.id === 'youtube') return `https://www.youtube-nocookie.com/embed/${id}?${new URLSearchParams({ enablejsapi: '1', playsinline: '1', rel: '0', autoplay: flag(o.play), mute: flag(o.muted), controls: flag(o.controls !== false), ...(start ? { start: String(start) } : {}), ...(end ? { end: String(Math.ceil(end)) } : {}), ...(o.loop ? { loop: '1', playlist: id } : {}), ...(/^https?:/.test(here) ? { origin: here } : {}) })}`;
      if (on.id === 'vimeo') return `https://player.vimeo.com/video/${id}?${new URLSearchParams({ ...(found[2] ? { h: found[2] } : {}), playsinline: '1', dnt: '1', autoplay: flag(o.play), muted: flag(o.muted), loop: flag(o.loop), controls: flag(o.controls !== false) })}${start ? `#t=${start}s` : ''}`;
      if (on.id === 'loom') return `https://www.loom.com/embed/${id}?${new URLSearchParams({ hide_owner: 'true', hide_share: 'true', hide_title: 'true', hideEmbedTopBar: 'true', autoplay: String(!!o.play), muted: String(!!o.muted), ...(start ? { t: `${start}s` } : {}) })}`;
      return `https://fast.wistia.net/embed/iframe/${id}?${new URLSearchParams({ autoPlay: String(!!o.play), muted: String(!!o.muted), playbar: String(o.controls !== false), controlsVisibleOnLoad: String(o.controls !== false), endVideoBehavior: o.loop ? 'loop' : 'default', ...(start ? { time: String(start) } : {}) })}`;
    };
    return { where: on.id, name: on.name, id, embed, poster: on.id === 'youtube' ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : '' };
  }
  /** One way to talk to a video, wherever it lives. `on(name)` is called with 'time', 'play', 'pause', 'end', 'ready'. */
  function talk(frame, source, tell) {
    const player = { time: 0, length: 0, playing: false }, origin = { youtube: /^https:\/\/www\.youtube(-nocookie)?\.com$/, vimeo: /^https:\/\/player\.vimeo\.com$/, wistia: /^https:\/\/fast\.wistia\.(net|com)$/, loom: /^https:\/\/www\.loom\.com$/ }[source.where];
    const post = (message) => { try { frame.contentWindow?.postMessage(typeof message === 'string' ? message : JSON.stringify(message), '*'); } catch (e) { /* not there yet */ } };
    const tube = (func, ...args) => post({ event: 'command', func, args });
    const state = (playing) => { if (playing !== player.playing) { player.playing = playing; tell(playing ? 'play' : 'pause'); } };
    const heard = (event) => {
      if (event.source !== frame.contentWindow || !origin.test(event.origin)) return;
      let data = event.data; if (typeof data === 'string') try { data = JSON.parse(data); } catch (e) { return; }
      data = obj(data);
      if (source.where === 'youtube') { const info = obj(data.info); if (data.event === 'onReady' || data.event === 'initialDelivery') tell('ready'); if (Number.isFinite(info.duration) && info.duration) player.length = info.duration; if (Number.isFinite(info.currentTime)) { player.time = info.currentTime; tell('time'); } if (Number.isFinite(info.playerState)) { if (info.playerState === 1) state(true); else if (info.playerState === 2) state(false); else if (info.playerState === 0) { state(false); tell('end'); } } }
      else if (source.where === 'vimeo') { if (data.event === 'ready') { ['timeupdate', 'play', 'pause', 'ended'].forEach((value) => post({ method: 'addEventListener', value })); tell('ready'); } if (data.event === 'timeupdate') { const at = obj(data.data); player.time = num(at.seconds, 0); player.length = num(at.duration, 0); tell('time'); } if (data.event === 'play') state(true); if (data.event === 'pause') state(false); if (data.event === 'ended') { state(false); tell('end'); } }
    };
    const win = frame.ownerDocument.defaultView;
    win.addEventListener('message', heard);
    // YouTube says what happens only to a page that says it listens.
    let asked = 0;
    const hello = source.where === 'youtube' ? win.setInterval(() => { post({ event: 'listening', id: source.id, channel: 'widget' }); if (asked++ > 20 || player.length) win.clearInterval(hello); }, 250) : 0;
    /** Only these two answer; the others are taken away to stop them. */
    player.answers = source.where === 'youtube' || source.where === 'vimeo';
    player.play = () => (source.where === 'youtube' ? tube('playVideo') : post({ method: 'play' }));
    player.pause = () => (source.where === 'youtube' ? tube('pauseVideo') : post({ method: 'pause' }));
    player.seek = (at) => { player.time = at; if (source.where === 'youtube') tube('seekTo', at, true); else post({ method: 'setCurrentTime', value: at }); };
    player.loud = () => { if (source.where === 'youtube') tube('unMute'); else post({ method: 'setVolume', value: 1 }); };
    player.stop = () => { win.removeEventListener('message', heard); win.clearInterval(hello); frame.remove(); };
    return player;
  }
  /** Captions as the browser reads them (WebVTT); a SubRip file is turned into one. */
  async function captionTrack(entry, ctx) {
    const src = media(ctx, entry.media) || text(entry.url);
    if (!src) return null;
    try { const answer = await fetch(src), body = await answer.text(); if (!answer.ok) return null; const vtt = /^\uFEFF?WEBVTT/.test(body) ? body : `WEBVTT\n\n${body.replace(/^\uFEFF/, '').replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d{3})/g, '$1.$2')}`; return URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' })); } catch (e) { return null; }
  }
  define({
    id: 'doc.video', name: T('sw_video', 'Video'), icon: 'fa-circle-play', category: 'media', about: 'Your own video, or one from YouTube, Vimeo, Loom or Wistia. It can start by itself, have chapters and open a pop-up at a moment.',
    tags: ['video'], terms: ['video', 'youtube', 'vimeo', 'loom', 'wistia', 'movie', 'clip', 'testimonial', 'drone', 'chapters'],
    defaults: { config: { look: 'player', media: null, url: '', poster: null, start: '', end: '', autoplay: false, loop: false, controls: true, fit: 'contain', chapters: [], captions: [], caption: '' }, frame: { w: 480, h: 270 } },
    configPanel: [{ key: 'media', label: T('sw_video', 'Video'), kind: 'media', accept: 'video/*', mediaKind: 'video' }, { key: 'url', label: T('sw_or_address', 'Or an address'), kind: 'text', placeholder: 'YouTube, Vimeo, Loom, Wistia\u2026' }, PHOTO('poster', T('sw_poster', 'Picture before it plays')),
      { key: 'autoplay', label: T('sw_autoplay', 'Starts by itself (no sound)'), kind: 'toggle' }, { key: 'loop', label: T('sw_loop', 'Repeat'), kind: 'toggle' },
      { key: 'start', label: T('sw_from', 'From'), kind: 'text', placeholder: '0:00', group: 'Settings' }, { key: 'end', label: T('sw_to', 'Until'), kind: 'text', placeholder: '1:30', group: 'Settings' },
      { key: 'chapters', label: T('sw_chapters', 'Chapters'), kind: 'list', itemLabel: T('sw_chapter', 'Chapter'), group: 'Settings', itemFields: [{ key: 'at', label: T('sw_at', 'At'), kind: 'text', placeholder: '0:45' }, { key: 'title', label: T('sw_title', 'Title'), kind: 'text' }, { ...ACTION, label: T('sw_when_there', 'When it gets there') }] },
      { key: 'captions', label: T('sw_subtitles', 'Captions'), kind: 'list', itemLabel: T('sw_language', 'Language'), group: 'Settings', itemFields: [{ key: 'label', label: T('sw_language', 'Language'), kind: 'text', placeholder: 'English' }, { key: 'lang', label: T('sw_code', 'Code'), kind: 'text', placeholder: 'en' }, { key: 'media', label: T('sw_file', 'File'), kind: 'media', accept: '.vtt,.srt,text/vtt', mediaKind: 'file' }] },
      LOOKS([{ value: 'player', label: T('sw_player', 'Player') }, { value: 'plain', label: T('sw_plain', 'Only the picture') }]), { key: 'fit', label: T('sw_fit', 'Fit'), kind: 'select', group: 'Display', options: [{ value: 'contain', label: T('sw_whole_video', 'Whole video') }, { value: 'cover', label: T('sw_fill', 'Fill') }] }, { key: 'controls', label: T('sw_controls', 'Buttons'), kind: 'toggle', when: { key: 'look', equals: 'player' }, group: 'Display' }, { key: 'caption', label: T('sw_caption', 'Words under it'), kind: 'text', group: 'Display' }, ROUND, ...COLOURS],
    draw(root, config, on) {
      const source = videoSource(config, on.ctx), poster = media(on.ctx, config.poster || obj(on.ctx.data).poster) || text(source.poster), from = seconds(config.start) || 0, until = seconds(config.end) || 0;
      const under = text(config.caption), place = under ? root.appendChild(h('div', 'fmsw-pic')) : root, wrap = under ? place.appendChild(h('div', 'fmsw-stage')) : root, view = wrap.appendChild(h('div', 'fmsw-video'));
      view.dataset.fit = config.fit === 'cover' ? 'cover' : 'contain';
      if (under) place.appendChild(on.words(h('div'), 'caption', under));
      on.picture(view, 'media');
      if (!source.src && !source.embed) { view.setAttribute('data-clear', ''); on.empty('play', source.where === 'file' ? T('sw_bad_address', 'This address cannot be played') : T('sw_add_video', 'Add a video')); return null; }
      const bar = config.controls !== false && on.look !== 'plain', chapters = arr(config.chapters).map((entry) => ({ ...obj(entry), at: seconds(obj(entry).at) })).filter((entry) => entry.at !== null).sort((a, b) => a.at - b.at);
      const glyph = () => { const big = button('big', T('sw_play', 'Play')); big.innerHTML = `<span>${ICONS.play}</span>`; return big; };
      if (!on.live) {
        // A still: the picture chosen for it, or the frame it starts at.
        let wait = null;
        if (poster) view.appendChild(img(poster, under));
        else if (source.src) { const still = h('video'); still.muted = true; still.playsInline = true; still.preload = 'metadata'; still.src = `${source.src.split('#')[0]}#t=${from || .1}`; view.appendChild(still); wait = new Promise((done) => { still.addEventListener('loadeddata', () => setTimeout(done, 60)); still.addEventListener('error', done); setTimeout(done, 5000); }); }
        if (on.look !== 'plain') { const big = glyph(); big.tabIndex = -1; view.appendChild(big); }
        return wait;
      }
      view.setAttribute('data-fmdp-commands', ''); view.setAttribute('data-fmdp-no-swipe', '');
      const loud = { on: config.autoplay !== true };
      let player = null, seen = false, wanted = config.autoplay === true, watched = 0, far = 0, lastAt = null, passed = from, clear = 0, big = null, hear = null, shutList = null;
      const length = () => Math.max(0, (until || player?.length || 0) - from);
      const report = () => { if (watched < .8) return; say(root, 'video', { what: `${source.where}:${source.id}`.slice(0, 160), value: Math.round(clamp(length() ? far / length() : 0, 0, 1) * 100), ms: Math.round(watched * 1000) }); watched = 0; };
      const ui = bar && source.src ? controls() : null;
      const quiet = () => { clearTimeout(clear); view.classList.remove('is-quiet'); if (player?.playing && !shutList) clear = setTimeout(() => view.classList.add('is-quiet'), 2600); };
      function heard(name) {
        if (name === 'time') {
          const at = player.time, step = lastAt === null ? 0 : at - lastAt; lastAt = at;
          if (player.playing && step > 0 && step < 1.6) { watched += step; far = Math.max(far, at - from); const hit = chapters.find((entry) => entry.at > passed && entry.at <= at && text(obj(entry.action).type)); passed = at; if (hit) { player.pause(); act(root, hit.action); } }
          else if (step) passed = at;
          if (until && at >= until - .05) { if (config.loop === true) player.seek(from); else if (player.playing) { player.pause(); far = length(); report(); } }
        } else if (name === 'end') { far = length() || far; report(); if (config.loop === true && player.answers) { player.seek(from); player.play(); } else if (source.src) showBig(true); }
        else if (name === 'play') { showBig(false); quiet(); }
        else if (name === 'pause') { report(); quiet(); if (source.src && !bar) showBig(true); }
        ui?.set();
      }
      function showBig(next) { if (next === !!big) return; if (big) { const old = big; big = null; leave(old, [{ opacity: 1 }, { opacity: 0 }], 160, () => old.remove()); return; } big = glyph(); big.addEventListener('click', () => start(true)); view.appendChild(big); }
      function start(tapped) {
        wanted = true;
        if (tapped) loud.on = true;
        if (!player) build(); else if (player.answers) { if (tapped) player.loud?.(); if (until && player.time >= until - .1) player.seek(from); player.play(); }
        showBig(false); sound();
      }
      /** Plays without sound until someone asks for it. */
      function sound() { const need = !loud.on && !!player; if (need && !hear) { hear = button('fmsw-hear', T('sw_sound_on', 'Sound on')); hear.append(svg('muted'), h('span', '', T('sw_sound_on', 'Sound on'))); hear.addEventListener('click', () => { loud.on = true; player?.loud?.(); if (!player?.answers) { player?.stop(); player = null; build(); } sound(); ui?.set(); }); view.appendChild(hear); } else if (!need && hear) { const old = hear; hear = null; leave(old, [{ opacity: 1 }, { opacity: 0 }], 150, () => old.remove()); } }
      function build() {
        if (source.embed) {
          const frame = h('iframe');
          frame.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media'; frame.allowFullscreen = true; frame.title = under || source.name; frame.referrerPolicy = 'strict-origin-when-cross-origin';
          frame.src = source.embed({ play: true, muted: !loud.on, loop: config.loop === true, controls: bar, start: from, end: until });
          view.insertBefore(frame, view.firstChild);
          player = talk(frame, source, heard);
          view.querySelector(':scope>img')?.remove();
          if (!player.answers) { player.playing = true; lastAt = null; const began = Date.now(), stop = player.stop; player.stop = () => { watched += (Date.now() - began) / 1000; report(); stop(); }; }
          return;
        }
        const video = view.querySelector('video');
        video.muted = !loud.on;
        player = { answers: true, get time() { return video.currentTime; }, get length() { return Number.isFinite(video.duration) ? video.duration : 0; }, get playing() { return !video.paused && !video.ended; }, video,
          play: () => { const going = video.play(); going?.catch(() => { if (!video.muted) { video.muted = true; loud.on = false; video.play().then(sound, () => showBig(true)); } else showBig(true); }); }, pause: () => video.pause(), seek: (at) => { video.currentTime = at; }, loud: () => { video.muted = false; }, stop() { video.pause(); } };
        ['play', 'pause'].forEach((name) => video.addEventListener(name, () => heard(name)));
        video.addEventListener('timeupdate', () => heard('time')); video.addEventListener('ended', () => heard('end'));
        if (from && video.currentTime < from) player.seek(from);
        player.play();
      }
      function controls() {
        const line = h('div', 'fmsw-vbar'), play = button('', T('sw_play', 'Play'), 'play'), time = h('time'), rail = h('div', 'fmsw-line'), fill = h('i'), knob = h('u'), mute = button('', T('sw_sound', 'Sound'), 'sound'), whole = button('', T('sw_full', 'Full screen'), 'expand');
        rail.append(fill, knob); rail.tabIndex = 0; rail.setAttribute('role', 'slider'); rail.setAttribute('aria-label', T('sw_where', 'Where it is'));
        const video = () => view.querySelector('video'), at = () => clamp(((video()?.currentTime || 0) - from) / (span() || 1), 0, 1), span = () => (until || (Number.isFinite(video()?.duration) ? video().duration : 0)) - from;
        const jump = (share) => { const v = video(); if (!player) start(true); if (span()) v.currentTime = from + clamp(share, 0, .999) * span(); passed = v.currentTime; set(); };
        play.addEventListener('click', () => (player?.playing ? player.pause() : start(true)));
        mute.addEventListener('click', () => { const v = video(); v.muted = !v.muted; loud.on = !v.muted; sound(); set(); });
        whole.addEventListener('click', () => { const doc = view.ownerDocument; if (doc.fullscreenElement === view) { doc.exitFullscreen(); return; } const go = view.requestFullscreen || view.webkitRequestFullscreen; if (go) Promise.resolve(go.call(view)).catch(() => {}); else video()?.webkitEnterFullscreen?.(); });
        let held = false;
        const slide = (event) => { const b = rail.getBoundingClientRect(); jump((event.clientX - b.left) / b.width); };
        rail.addEventListener('pointerdown', (event) => { held = true; rail.setPointerCapture(event.pointerId); slide(event); }); rail.addEventListener('pointermove', (event) => { if (held) slide(event); }); ['pointerup', 'pointercancel'].forEach((name) => rail.addEventListener(name, () => { held = false; }));
        rail.addEventListener('keydown', (event) => { const step = { ArrowLeft: -5, ArrowRight: 5 }[event.key]; if (step && span()) { event.preventDefault(); event.stopPropagation(); jump(at() + step / span()); } });
        line.append(play, rail, time);
        const tracks = arr(config.captions).filter((entry) => entry.media || text(entry.url));
        if (chapters.length) { const list = button('', T('sw_chapters', 'Chapters'), 'list'); list.addEventListener('click', () => menu(list, chapters.map((entry) => ({ words: text(entry.title) || clockWords(entry.at), time: clockWords(entry.at - from), on: false, run: () => { const v = video(); start(true); v.currentTime = entry.at + .01; passed = v.currentTime; } })))); line.append(list); }
        if (tracks.length) {
          const cc = button('', T('sw_subtitles', 'Captions'), 'captions'); line.append(cc);
          const pick = (index) => { [...video().textTracks].forEach((track, i) => { track.mode = i === index ? 'showing' : 'disabled'; }); cc.setAttribute('aria-pressed', String(index >= 0)); };
          cc.addEventListener('click', () => { const list = [...video().textTracks], now = list.findIndex((track) => track.mode === 'showing'); if (list.length < 2) pick(now >= 0 ? -1 : 0); else menu(cc, [{ words: T('sw_off', 'Off'), on: now < 0, run: () => pick(-1) }, ...list.map((track, i) => ({ words: track.label, on: i === now, run: () => pick(i) }))]); });
        }
        line.append(mute); if (view.requestFullscreen || view.webkitRequestFullscreen || 'webkitEnterFullscreen' in HTMLVideoElement.prototype) line.append(whole);
        const set = () => { const v = video(), share = at(); fill.style.width = `${share * 100}%`; knob.style.left = `${share * 100}%`; time.textContent = span() > 0 ? `${clockWords((v?.currentTime || from) - from)} / ${clockWords(span())}` : ''; const going = player?.playing; if (play.dataset.on !== String(going)) { play.dataset.on = String(going); play.innerHTML = ICONS[going ? 'pause' : 'play']; play.setAttribute('aria-label', going ? T('sw_pause', 'Pause') : T('sw_play', 'Play')); } const off = !!v?.muted; if (mute.dataset.off !== String(off)) { mute.dataset.off = String(off); mute.innerHTML = ICONS[off ? 'muted' : 'sound']; } rail.setAttribute('aria-valuenow', String(Math.round(share * 100))); };
        const marks = () => { rail.querySelectorAll('b').forEach((node) => node.remove()); if (span() > 0) chapters.forEach((entry) => { const share = (entry.at - from) / span(); if (share > 0 && share < 1) { const mark = h('b'); mark.style.left = `${share * 100}%`; rail.insertBefore(mark, knob); } }); set(); };
        return { line, set, marks };
      }
      function menu(by, rows) {
        if (shutList) { shutList(); return; }
        const list = view.appendChild(h('div', 'fmsw-chapters'));
        rows.forEach((row) => { const node = button(''); if (row.time) node.append(h('time', '', row.time)); node.append(h('span', '', row.words)); node.toggleAttribute('data-on', !!row.on); node.addEventListener('click', () => { shutList?.(); row.run(); }); list.appendChild(node); });
        motion(list, [{ opacity: 0, transform: 'scale(.94) translateY(6px)' }, { opacity: 1, transform: 'none' }], 160);
        const away = (event) => { if (!list.contains(event.target) && !by.contains(event.target)) shutList?.(); };
        shutList = () => { shutList = null; document.removeEventListener('pointerdown', away, true); leave(list, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94) translateY(6px)' }], 130, () => list.remove()); quiet(); };
        document.addEventListener('pointerdown', away, true); quiet();
      }
      if (source.src) {
        const video = h('video');
        video.playsInline = true; video.setAttribute('playsinline', ''); video.preload = 'metadata'; video.muted = !loud.on; if (poster) video.poster = poster; video.loop = config.loop === true && !until && !from;
        video.src = `${source.src.split('#')[0]}${poster && !from ? '' : `#t=${from || .1}`}`;
        view.appendChild(video);
        video.addEventListener('loadedmetadata', () => ui?.marks()); video.addEventListener('error', () => { if (on.edit || !video.error) return; showBig(false); view.appendChild(h('div', 'fmsw-empty')).innerHTML = `<span>${ICONS.play}</span>`; view.lastChild.firstChild.append(T('sw_cannot', 'This video cannot be played here')); });
        arr(config.captions).forEach((entry, i) => void captionTrack(obj(entry), on.ctx).then((src) => { if (!src || !video.isConnected) return; const track = h('track'); track.kind = 'subtitles'; track.label = text(entry.label) || text(entry.lang) || `${i + 1}`; track.srclang = text(entry.lang) || 'en'; track.src = src; video.appendChild(track); on.tidy(() => URL.revokeObjectURL(src)); }));
        if (ui) view.appendChild(ui.line);
        video.addEventListener('click', () => (player?.playing ? player.pause() : start(true)));
        ['pointermove', 'pointerdown', 'focusin'].forEach((name) => view.addEventListener(name, quiet));
      } else if (poster) { const picture = img(poster, under); view.appendChild(picture); }
      if (config.autoplay !== true) showBig(true);
      view.addEventListener('fmdp:command', (event) => { const told = obj(event.detail); if (told.do !== 'play') return; if (Number.isFinite(told.at)) { start(true); setTimeout(() => { player?.seek?.(told.at); passed = told.at; }, player?.length ? 0 : 400); } else if (player?.playing) { if (player.answers) player.pause(); else { player.stop(); player = null; showBig(true); } } else start(true); });
      on.tidy(whenSeen(root, (next) => {
        seen = next;
        if (seen && wanted) { if (player?.answers) { if (config.autoplay === true) player.play(); else showBig(true); } else start(false); }
        else if (!seen && player) { if (view.ownerDocument.fullscreenElement === view) view.ownerDocument.exitFullscreen?.(); if (source.src) { player.pause(); if (config.autoplay !== true) wanted = false; } else { report(); player.stop(); player = null; if (poster) view.insertBefore(img(poster, under), view.firstChild); if (config.autoplay !== true) { wanted = false; showBig(true); } if (hear) { hear.remove(); hear = null; } } shutList?.(); }
      }));
      on.tidy(() => { clearTimeout(clear); if (player) { report(); player.stop(); player = null; } const video = view.querySelector('video'); if (video) { video.removeAttribute('src'); video.load(); } });
      return null;
    }
  });

  define({
    id: 'doc.video_swipe', name: T('sw_scrub', 'Video you swipe through'), icon: 'fa-hand-pointer', about: 'A video that moves with the finger, picture by picture: a walk around the house, a roof going on.', tags: ['video', 'photo'],
    terms: ['scrub', 'frame by frame', 'walkaround', 'spin', 'scrollmotion', 'turn', 'time lapse', 'swipe'],
    defaults: { config: { look: 'whole', media: null, url: '', start: '', end: '', frames: 48, turns: 1, loop: false, back: false }, frame: { w: 480, h: 270 } },
    configPanel: [{ key: 'media', label: T('sw_video', 'Video'), kind: 'media', accept: 'video/*', mediaKind: 'video' }, { key: 'url', label: T('sw_file_address', 'Or the address of a file'), kind: 'text' }, { key: 'start', label: T('sw_from', 'From'), kind: 'text', placeholder: '0:00' }, { key: 'end', label: T('sw_to', 'Until'), kind: 'text', placeholder: '0:12' },
      LOOKS([{ value: 'whole', label: T('sw_plain', 'Only the picture') }, { value: 'meter', label: T('sw_meter', 'With a line') }]), { key: 'loop', label: T('sw_round_again', 'Goes round'), kind: 'toggle', group: 'Display' }, { key: 'back', label: T('sw_other_way', 'The other way'), kind: 'toggle', group: 'Display' }, { key: 'turns', label: T('sw_swipes', 'Swipes for all of it'), kind: 'number', min: .25, max: 5, step: .25, group: 'Display' }, ROUND, ...COLOURS],
    draw(root, config, on) {
      const source = videoSource(config, on.ctx), view = root.appendChild(h('div', 'fmsw-video fmsw-scrub'));
      view.dataset.fit = 'cover'; on.picture(view, 'media');
      if (!source.src) { view.setAttribute('data-clear', ''); on.empty('play', source.embed ? T('sw_file_only', 'Needs a video file, not a page') : T('sw_add_video', 'Add a video')); return null; }
      const video = h('video'), from = seconds(config.start) || 0;
      video.muted = true; video.playsInline = true; video.preload = on.live ? 'auto' : 'metadata'; video.src = `${source.src.split('#')[0]}#t=${from || .1}`;
      view.appendChild(video);
      if (!on.live) { view.appendChild(h('div', 'fmsw-hint')).append(svg('sides')); return new Promise((done) => { video.addEventListener('loadeddata', () => setTimeout(done, 60)); video.addEventListener('error', done); setTimeout(done, 5000); }); }
      const hint = root.appendChild(h('div', 'fmsw-hint')); hint.append(svg('sides'), h('span', '', T('sw_swipe', 'Swipe')));
      const meter = on.look === 'meter' ? view.appendChild(h('div', 'fmsw-meter')) : null; meter?.appendChild(h('i'));
      const canvas = h('canvas'), pen = canvas.getContext('2d'), count = clamp(Math.round(num(config.frames, 48)), 8, 120), shots = [];
      let at = 0, base = 0, seen = false, stopped = false, ready = false, speed = 0, spin = 0;
      const span = () => Math.max(.1, (seconds(config.end) || video.duration || 1) - from), turns = clamp(num(config.turns, 1), .25, 5);
      const keep = (value) => (config.loop === true ? ((value % 1) + 1) % 1 : clamp(value, 0, .9999));
      const show = () => {
        if (meter) meter.firstChild.style.width = `${at * 100}%`;
        view.setAttribute('aria-valuenow', String(Math.round(at * 100)));
        const shot = shots[Math.min(count - 1, Math.floor(at * count))] || (ready ? null : nearest(Math.floor(at * count)));
        if (shot) { if (!canvas.isConnected) view.insertBefore(canvas, video.nextSibling); if (canvas.width !== shot.width) { canvas.width = shot.width; canvas.height = shot.height; } pen.drawImage(shot, 0, 0); }
        else if (!loading) video.currentTime = from + at * span();
      };
      const nearest = (index) => { for (let step = 0; step < count; step += 1) { if (shots[index - step]) return shots[index - step]; if (shots[index + step]) return shots[index + step]; } return null; };
      let loading = false;
      const jump = (time) => new Promise((done) => { const end = () => { video.removeEventListener('seeked', end); clearTimeout(late); done(); }; const late = setTimeout(end, 1500); video.addEventListener('seeked', end); video.currentTime = time; });
      /** Taken out of the video once, coarse first, so the finger never waits for the video to find its place. */
      async function load() {
        if (loading || ready || stopped) return;
        loading = true;
        if (!(video.readyState >= 1)) await new Promise((done) => { video.addEventListener('loadedmetadata', done, { once: true }); video.addEventListener('error', done, { once: true }); });
        if (!video.videoWidth) { loading = false; return; }
        const w = Math.min(video.videoWidth, Math.round(view.clientWidth * Math.min(2, devicePixelRatio || 1) * 1.1) || 960), height = Math.round(w * video.videoHeight / video.videoWidth);
        const order = []; for (const step of [8, 4, 2, 1]) for (let i = 0; i < count; i += step) if (!order.includes(i)) order.push(i);
        for (const index of order) {
          if (stopped || !seen) break;
          await jump(from + (index + .5) / count * span());
          if (stopped) break;
          const shot = h('canvas'); shot.width = w; shot.height = height;
          try { shot.getContext('2d').drawImage(video, 0, 0, w, height); shots[index] = shot; } catch (e) { break; }
          if (index === Math.floor(at * count) || shots.length === 1) show();
        }
        loading = false; ready = shots.filter(Boolean).length === count; if (ready) show();
      }
      view.tabIndex = 0; view.setAttribute('role', 'slider'); view.setAttribute('aria-label', T('sw_scrub', 'Video you swipe through')); view.setAttribute('aria-valuemin', '0'); view.setAttribute('aria-valuemax', '100');
      const way = config.back === true ? -1 : 1;
      let last = 0;
      const using = () => { if (!root.classList.contains('is-used')) { root.classList.add('is-used'); say(root, 'video', { what: `swipe:${source.id}`.slice(0, 160) }); } };
      const coast = () => { if (Math.abs(speed) < .0004 || stopped) return; at = keep(at + speed); speed *= .93; show(); spin = requestAnimationFrame(coast); };
      drag(view, { start() { base = at; last = 0; speed = 0; cancelAnimationFrame(spin); }, move(d) { using(); speed = clamp((d.dx - last) * way / turns, -.03, .03); last = d.dx; at = keep(base + d.dx * way / turns); show(); }, end() { if (!calm()) coast(); } });
      view.addEventListener('keydown', (event) => { const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]; if (step) { event.preventDefault(); event.stopPropagation(); using(); at = keep(at + step / count); show(); } });
      on.tidy(whenSeen(root, (next) => { seen = next; if (seen) void load(); }));
      on.tidy(() => { stopped = true; cancelAnimationFrame(spin); shots.length = 0; video.removeAttribute('src'); video.load(); });
      return null;
    }
  });

  define({
    id: 'doc.audio', name: T('sw_audio', 'Sound'), icon: 'fa-volume-high', category: 'media', about: 'A recording to play: a message, a story, music.', tags: ['sound'], terms: ['audio', 'voice', 'podcast', 'music', 'recording', 'narration'],
    defaults: { config: { look: 'pill', media: null, url: '', title: T('sw_audio', 'Sound'), autoplay: false }, frame: { w: 340, h: 54 } },
    configPanel: [{ key: 'media', label: T('sw_audio', 'Sound'), kind: 'media', accept: 'audio/*', mediaKind: 'audio' }, { key: 'url', label: T('sw_or_address', 'Or an address'), kind: 'text' }, { key: 'title', label: T('sw_title', 'Title'), kind: 'text' }, { key: 'autoplay', label: T('sw_audio_auto', 'Starts with the slide'), kind: 'toggle' }, LOOKS([{ value: 'pill', label: T('sw_pill', 'Pill') }, { value: 'card', label: T('sw_card', 'Card') }]), ...COLOURS],
    draw(root, config, on) {
      const src = media(on.ctx, config.media || obj(on.ctx.data).media) || text(config.url), line = root.appendChild(h('div', 'fmsw-audio')), play = button('', T('sw_play', 'Play'), 'play'), about = h('div'), rail = h('div', 'fmsw-line'), fill = h('i'), knob = h('u'), time = h('time');
      if (text(config.title) || on.edit) about.appendChild(on.words(h('strong'), 'title', config.title, T('sw_title', 'Title')));
      rail.append(fill, knob); if (!on.still) about.appendChild(rail); line.append(play, about, time);
      if (!on.live || !src) { play.tabIndex = -1; return null; }
      const audio = h('audio'); audio.preload = 'metadata'; audio.src = src; audio.hidden = true; line.appendChild(audio); line.setAttribute('data-fmdp-commands', '');
      const set = () => { const share = audio.duration ? audio.currentTime / audio.duration : 0; fill.style.width = knob.style.left = `${share * 100}%`; time.textContent = Number.isFinite(audio.duration) ? clockWords(audio.paused && !audio.currentTime ? audio.duration : audio.duration - audio.currentTime) : ''; play.innerHTML = ICONS[audio.paused ? 'play' : 'pause']; play.setAttribute('aria-label', audio.paused ? T('sw_play', 'Play') : T('sw_pause', 'Pause')); };
      const toggle = () => (audio.paused ? audio.play().catch(() => {}) : audio.pause());
      play.addEventListener('click', toggle); ['timeupdate', 'loadedmetadata', 'play', 'pause', 'ended'].forEach((name) => audio.addEventListener(name, set));
      audio.addEventListener('play', () => say(root, 'action', { what: 'sound' }), { once: true });
      const slide = (event) => { const b = rail.getBoundingClientRect(); if (audio.duration) audio.currentTime = clamp((event.clientX - b.left) / b.width, 0, 1) * audio.duration; };
      rail.setAttribute('data-fmdp-no-swipe', ''); rail.addEventListener('pointerdown', (event) => { rail.setPointerCapture(event.pointerId); slide(event); }); rail.addEventListener('pointermove', (event) => { if (event.buttons) slide(event); });
      line.addEventListener('fmdp:command', (event) => { const told = obj(event.detail); if (told.do !== 'play') return; if (Number.isFinite(told.at)) { audio.currentTime = told.at; void audio.play().catch(() => {}); } else toggle(); });
      on.tidy(whenSeen(root, (seen) => { if (!seen) audio.pause(); else if (config.autoplay === true) audio.play().catch(() => {}); }));
      on.tidy(() => { audio.pause(); audio.removeAttribute('src'); });
      set();
      return null;
    }
  });

  // ================================================================== a photo of everything around
  const AROUND = { vertex: 'attribute vec2 p;varying vec2 v;void main(){v=p;gl_Position=vec4(p,0.,1.);}', fragment: 'precision highp float;varying vec2 v;uniform sampler2D t;uniform float yaw,pitch,zoom,shape;void main(){vec3 d=normalize(vec3(v.x*shape*zoom,v.y*zoom,-1.));float c=cos(pitch),s=sin(pitch);d=vec3(d.x,c*d.y-s*d.z,s*d.y+c*d.z);c=cos(yaw);s=sin(yaw);d=vec3(c*d.x-s*d.z,d.y,s*d.x+c*d.z);gl_FragColor=texture2D(t,vec2(atan(d.x,-d.z)/6.2831853+.5,.5-asin(clamp(d.y,-1.,1.))/3.14159265));}' };
  define({
    id: 'doc.photo_360', name: T('sw_360', '360° photo'), icon: 'fa-street-view', about: 'A photo of everything around. Look around with the finger; points in it can open things.', tags: ['photo', 'room'], terms: ['360', 'panorama', 'sphere', 'virtual tour', 'vr', 'look around', 'equirectangular'],
    defaults: { config: { look: 'around', media: null, yaw: 0, pitch: 0, zoom: 75, turn: true, points: [] }, frame: { w: 520, h: 300 } },
    configPanel: [PHOTO('media', T('sw_360_photo', '360° photo')), LOOKS([{ value: 'around', label: T('sw_frame', 'In a frame') }, { value: 'round', label: T('sw_circle', 'In a circle') }]), { key: 'yaw', label: T('sw_looks', 'Looks toward (°)'), kind: 'number', min: -180, max: 180, group: 'Display' }, { key: 'pitch', label: T('sw_up', 'Up or down (°)'), kind: 'number', min: -80, max: 80, group: 'Display' }, { key: 'zoom', label: T('sw_wide', 'How wide (°)'), kind: 'number', min: 30, max: 110, group: 'Display' }, { key: 'turn', label: T('sw_turns', 'Turns slowly by itself'), kind: 'toggle', group: 'Display' },
      { key: 'points', label: T('sw_points', 'Points'), kind: 'list', itemLabel: T('sw_point', 'Point'), itemFields: [{ key: 'title', label: T('sw_title', 'Title'), kind: 'text' }, { key: 'yaw', label: T('sw_where_side', 'Around (°)'), kind: 'number', min: -180, max: 180 }, { key: 'pitch', label: T('sw_up', 'Up or down (°)'), kind: 'number', min: -80, max: 80 }, ACTION] }, ROUND, ...COLOURS],
    draw(root, config, on) {
      const src = media(on.ctx, config.media), clip = root.appendChild(h('div', 'fmsw-clip')), canvas = h('canvas', 'fmsw-fill');
      if (on.look === 'round') { const w = on.frame.w || 1, hgt = on.frame.h || 1, side = Math.min(w, hgt); clip.style.cssText += `;inset:0;margin:auto;width:${side / w * 100}%;height:${side / hgt * 100}%;border-radius:50%`; }
      on.picture(clip, 'media');
      if (!src) { on.empty('camera', T('sw_add_360', 'Add a 360° photo')); return null; }
      const rad = Math.PI / 180, view = { yaw: num(config.yaw, 0) * rad, pitch: num(config.pitch, 0) * rad, zoom: clamp(num(config.zoom, 75), 30, 110) };
      const picture = new Image(); if (/^https?:/.test(src) && new URL(src, location.href).origin !== location.origin) picture.crossOrigin = 'anonymous';
      let gl = null, where = {}, stopped = false, frame = 0, seen = false, held = false, touched = false;
      const pins = arr(config.points).map((point) => { const spot = h(on.live ? 'button' : 'div', 'fmsw-point'), dot = h('span', 'dot'); dot.appendChild(svg('plus')); spot.appendChild(dot); if (text(point.title)) spot.appendChild(h('span', 'words', text(point.title))); if (on.live) { spot.type = 'button'; spot.addEventListener('click', () => { say(root, 'action', { what: 'hotspot' }); act(spot, point.action); }); } spot.hidden = true; clip.appendChild(spot); return { spot, yaw: num(point.yaw, 0) * rad, pitch: num(point.pitch, 0) * rad }; });
      const draw = () => {
        frame = 0;
        if (!gl || stopped) return;
        const scale = Math.min(2, devicePixelRatio || 1), box = canvas.getBoundingClientRect(), w = Math.max(2, Math.round((box.width || on.frame.w) * scale)), height = Math.max(2, Math.round((box.height || on.frame.h) * scale));
        if (canvas.width !== w || canvas.height !== height) { canvas.width = w; canvas.height = height; gl.viewport(0, 0, w, height); }
        const zoom = Math.tan(view.zoom * rad / 2), shape = w / height;
        gl.uniform1f(where.yaw, view.yaw); gl.uniform1f(where.pitch, view.pitch); gl.uniform1f(where.zoom, zoom); gl.uniform1f(where.shape, shape);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        pins.forEach((pin) => { // The same turn the picture makes, the other way round.
          const x = Math.sin(pin.yaw) * Math.cos(pin.pitch), y = Math.sin(pin.pitch), z = -Math.cos(pin.yaw) * Math.cos(pin.pitch), cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), x1 = cy * x + sy * z, z1 = -sy * x + cy * z, cp = Math.cos(view.pitch), sp = Math.sin(view.pitch), y2 = cp * y + sp * z1, z2 = -sp * y + cp * z1, px = -x1 / z2 / shape / zoom, py = -y2 / z2 / zoom;
          pin.spot.hidden = z2 > -.05 || Math.abs(px) > 1.1 || Math.abs(py) > 1.1; pin.spot.style.left = `${(px + 1) * 50}%`; pin.spot.style.top = `${(1 - py) * 50}%`; });
        if (on.live && seen && !held && !touched && config.turn !== false && !calm()) { view.yaw += .0016; ask(); }
      };
      const ask = () => { if (!frame && !stopped) frame = requestAnimationFrame(draw); };
      const flat = () => { clip.insertBefore(img(src, text(config.alt), 'fmsw-fill'), clip.firstChild); };
      const start = () => {
        gl = canvas.getContext('webgl', { antialias: false, preserveDrawingBuffer: !on.live });
        if (!gl) { flat(); return; }
        const make = (type, code) => { const part = gl.createShader(type); gl.shaderSource(part, code); gl.compileShader(part); return part; }, program = gl.createProgram();
        gl.attachShader(program, make(gl.VERTEX_SHADER, AROUND.vertex)); gl.attachShader(program, make(gl.FRAGMENT_SHADER, AROUND.fragment)); gl.linkProgram(program); gl.useProgram(program);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); const p = gl.getAttribLocation(program, 'p'); gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
        ['yaw', 'pitch', 'zoom', 'shape'].forEach((name) => { where[name] = gl.getUniformLocation(program, name); });
        const most = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 4096), sheet = h('canvas'); sheet.width = Math.min(most, picture.naturalWidth); sheet.height = Math.round(sheet.width / 2); sheet.getContext('2d').drawImage(picture, 0, 0, sheet.width, sheet.height);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]].forEach(([key, value]) => gl.texParameteri(gl.TEXTURE_2D, key, value));
        try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, sheet); } catch (e) { gl = null; flat(); return; }
        clip.insertBefore(canvas, clip.firstChild); draw();
      };
      const ready = new Promise((done) => { picture.onload = () => { if (!stopped) start(); done(); }; picture.onerror = () => { if (!stopped) flat(); done(); }; });
      picture.src = src;
      if (on.live) {
        clip.style.cursor = 'grab'; clip.style.touchAction = 'none'; clip.tabIndex = 0; clip.setAttribute('role', 'img'); clip.setAttribute('aria-label', T('sw_360', '360° photo'));
        const hint = root.appendChild(h('div', 'fmsw-hint')); hint.append(svg('sides'), h('span', '', T('sw_look_around', 'Look around')));
        const use = () => { touched = true; if (!root.classList.contains('is-used')) { root.classList.add('is-used'); say(root, 'action', { what: 'photo_360' }); } };
        const fingers = new Map(); let wide = 0, base = { yaw: 0, pitch: 0 };
        drag(clip, { start() { held = true; base = { yaw: view.yaw, pitch: view.pitch }; }, move(d) { if (fingers.size > 1) return; use(); const zoom = view.zoom * rad; view.yaw = base.yaw - d.dx * zoom * (on.frame.w / on.frame.h || 1.7); view.pitch = clamp(base.pitch + d.dy * zoom, -1.45, 1.45); ask(); }, end() { held = false; ask(); } });
        const apart = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
        clip.addEventListener('pointerdown', (event) => { fingers.set(event.pointerId, { x: event.clientX, y: event.clientY }); if (fingers.size === 2) wide = apart() * view.zoom; });
        clip.addEventListener('pointermove', (event) => { if (!fingers.has(event.pointerId)) return; fingers.set(event.pointerId, { x: event.clientX, y: event.clientY }); if (fingers.size === 2 && wide) { view.zoom = clamp(wide / apart(), 30, 110); use(); ask(); } });
        ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => clip.addEventListener(name, (event) => fingers.delete(event.pointerId)));
        clip.addEventListener('wheel', (event) => { event.preventDefault(); view.zoom = clamp(view.zoom + event.deltaY * .04, 30, 110); use(); ask(); }, { passive: false });
        clip.addEventListener('keydown', (event) => { const by = { ArrowLeft: [-.12, 0], ArrowRight: [.12, 0], ArrowUp: [0, .1], ArrowDown: [0, -.1] }[event.key]; if (by) { event.preventDefault(); event.stopPropagation(); view.yaw += by[0]; view.pitch = clamp(view.pitch + by[1], -1.45, 1.45); use(); ask(); } });
        on.tidy(whenSeen(root, (next) => { seen = next; if (seen) ask(); }));
      }
      on.tidy(() => { stopped = true; cancelAnimationFrame(frame); gl?.getExtension('WEBGL_lose_context')?.loseContext(); });
      return ready;
    }
  });

  // ================================================================== tables, sums, questions
  const YES = /^(yes|y|true|included|✓|✔|x)$/i, NO = /^(no|n|false|-|–|—|✗|✕)$/i;
  define({
    id: 'doc.compare_table', name: T('sw_table', 'Comparison table'), icon: 'fa-table-columns', about: 'Two to five choices side by side, line by line, with the one you recommend marked.', tags: ['compare', 'price'],
    terms: ['good better best', 'versus', 'vs', 'features', 'packages', 'matrix', 'compare'],
    defaults: { config: { look: 'columns', columns: [{ title: T('sw_choice_a', 'Good') }, { title: T('sw_choice_b', 'Better'), best: true }, { title: T('sw_choice_c', 'Best') }], rows: [{ label: '', a: '', b: '', c: '' }, { label: '', a: '', b: '', c: '' }, { label: '', a: '', b: '', c: '' }], best_label: T('sw_our_pick', 'Our pick') }, frame: { w: 620, h: 320 } },
    configPanel: [{ key: 'columns', label: T('sw_choices', 'Choices'), kind: 'list', itemLabel: T('sw_choice', 'Choice'), max: 5, itemFields: [{ key: 'title', label: T('sw_title', 'Title'), kind: 'text' }, { key: 'note', label: T('sw_note', 'Under the title'), kind: 'text' }, PHOTO('media', T('sw_picture', 'Picture')), { key: 'best', label: T('sw_best', 'Recommended'), kind: 'toggle' }, ACTION] },
      { key: 'rows', label: T('sw_rows', 'Lines'), kind: 'list', itemLabel: T('sw_row', 'Line'), itemFields: [{ key: 'label', label: T('sw_what', 'What'), kind: 'text' }, ...['a', 'b', 'c', 'd', 'e'].map((key, i) => ({ key, label: `${T('sw_choice', 'Choice')} ${i + 1}`, kind: 'text', placeholder: T('sw_yes_no', 'yes, no or words'), upTo: 'columns', at: i }))] },
      LOOKS([{ value: 'columns', label: T('sw_as_columns', 'Columns') }, { value: 'lines', label: T('sw_lines', 'Lines') }, { value: 'bold', label: T('sw_bold', 'Bold') }]), { key: 'best_label', label: T('sw_best_words', 'On the recommended one'), kind: 'text', group: 'Display' }, ...COLOURS],
    draw(root, config, on) {
      const columns = arr(config.columns).slice(0, 5).map(obj), rows = arr(config.rows).map(obj), table = root.appendChild(h('div', 'fmsw-table')), named = on.edit || rows.some((row) => text(row.label)), keys = ['a', 'b', 'c', 'd', 'e'];
      table.setAttribute('role', 'table');
      table.style.gridTemplateColumns = `${named ? 'minmax(0,1.35fr) ' : ''}repeat(${Math.max(1, columns.length)},minmax(0,1fr))`; table.style.gridTemplateRows = `minmax(min-content,1.5fr) repeat(${rows.length},minmax(min-content,1fr))`;
      const mark = (node, column) => { if (columns[column]?.best === true) node.classList.add('best'); return node; };
      if (named) table.appendChild(h('div', 'corner'));
      columns.forEach((column, i) => {
        const head = mark(h('div', 'head'), i), src = media(on.ctx, column.media);
        if (column.best === true && (text(config.best_label) || on.edit)) head.appendChild(on.words(h('span', 'chip'), 'best_label', config.best_label));
        if (src) head.appendChild(img(src, text(column.title)));
        head.appendChild(on.words(h('span'), `columns.${i}.title`, column.title, T('sw_title', 'Title')));
        if (text(column.note)) head.appendChild(on.words(h('small'), `columns.${i}.note`, column.note));
        if (on.live && text(obj(column.action).type)) { head.tabIndex = 0; head.setAttribute('role', 'button'); head.style.cursor = 'pointer'; const go = () => { say(root, 'action', { what: 'choice', value: i + 1 }); act(head, column.action); }; head.addEventListener('click', go); head.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); go(); } }); }
        table.appendChild(head);
      });
      rows.forEach((row, r) => {
        const last = r === rows.length - 1 ? ' last' : '', odd = r % 2 ? '' : ' odd';
        if (named) table.appendChild(on.words(h('div', `cell${odd}`), `rows.${r}.label`, row.label, T('sw_what', 'What')));
        columns.forEach((column, i) => { const value = text(row[keys[i]]), yes = YES.test(value), no = NO.test(value), cell = mark(h('div', `cell val${odd}${last}${yes ? ' yes' : no ? ' no' : ''}`), i); if (yes || no) { cell.appendChild(svg(yes ? 'check' : 'cross')); cell.setAttribute('aria-label', yes ? T('sw_yes', 'Yes') : T('sw_no', 'No')); if (on.edit) cell.setAttribute('data-fmsw-text', `rows.${r}.${keys[i]}`); } else on.words(cell, `rows.${r}.${keys[i]}`, value, '\u00b7'); table.appendChild(cell); });
      });
      return null;
    }
  });

  /**
   * Works a formula out over named values: + - * / % ^ ( ), numbers, names and min, max, round, floor, ceil, abs,
   * if(test, then, else), and pay(rate % a year, months, amount): a loan's monthly payment. Null when it cannot be.
   */
  function evaluate(formula, values) {
    const given = String(formula || ''), marks = given.match(/\d+(?:\.\d+)?|[a-z_][\w]*|<=|>=|!=|==|[-+*/%^(),<>=]|\S/gi) || [], known = obj(values);
    let at = 0;
    const FN = { min: Math.min, max: Math.max, round: (value, places) => { const by = 10 ** (places || 0); return Math.round(value * by) / by; }, floor: Math.floor, ceil: Math.ceil, abs: Math.abs, if: (test, yes, no) => (test ? yes : no),
      pay: (rate, months, amount) => { const monthly = rate / 1200; return monthly ? amount * monthly / (1 - (1 + monthly) ** -months) : amount / months; } };
    const take = (mark) => (marks[at] === mark ? (at += 1, true) : false), need = (mark) => { if (!take(mark)) throw new Error(mark); };
    const one = () => {
      const mark = marks[at];
      if (mark === undefined) throw new Error('end');
      at += 1;
      if (mark === '(') { const value = test(); need(')'); return value; }
      if (mark === '-') return -power();
      if (/^\d/.test(mark)) return Number(mark);
      if (/^[a-z_]/i.test(mark)) {
        const name = mark.toLowerCase();
        if (Object.hasOwn(FN, name) && take('(')) { const list = []; if (!take(')')) { do list.push(test()); while (take(',')); need(')'); } return FN[name](...list); }
        const key = Object.keys(known).find((entry) => entry.toLowerCase() === name);
        if (key === undefined || !Number.isFinite(Number(known[key]))) throw new Error(mark);
        return Number(known[key]);
      }
      throw new Error(mark);
    };
    const power = () => { const value = one(); return take('^') ? value ** power() : value; };
    const times = () => { let value = power(); for (;;) { if (take('*')) value *= power(); else if (take('/')) value /= power(); else if (take('%')) value %= power(); else return value; } };
    const plus = () => { let value = times(); for (;;) { if (take('+')) value += times(); else if (take('-')) value -= times(); else return value; } };
    const test = () => { const value = plus(); for (const [mark, run] of [['<=', (a, b) => a <= b], ['>=', (a, b) => a >= b], ['==', (a, b) => a === b], ['=', (a, b) => a === b], ['!=', (a, b) => a !== b], ['<', (a, b) => a < b], ['>', (a, b) => a > b]]) if (take(mark)) return Number(run(value, plus())); return value; };
    try { const value = test(); return at === marks.length && Number.isFinite(value) ? value : null; } catch (e) { return null; }
  }
  const shown = (value, kind, places) => { if (value === null || !Number.isFinite(value)) return '\u2014'; const digits = places === undefined ? (kind === 'money' ? (Math.abs(value) < 100 && value % 1 ? 2 : 0) : value % 1 ? 1 : 0) : places, plain = Math.abs(value).toLocaleString(globalThis.PlatformLanguage?.formatLocale?.('en-US') || 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }); return `${value < 0 ? '\u2212' : ''}${kind === 'money' ? currency() : ''}${plain}${kind === 'percent' ? '%' : ''}`; };
  /** The sign of the money the company works in, as the estimate writes it. */
  const currency = () => { const written = String(Widgets?._internal.money(100) || '$1'); return written.replace(/[\d.,\s\u00a0]/g, '') || '$'; };
  const SUMS = {
    monthly: { inputs: [{ key: 'amount', label: T('sw_amount', 'Amount'), kind: 'slider', unit: 'money', min: 1000, max: 50000, step: 500, value: 15000, from: 'total' }, { key: 'months', label: T('sw_months', 'Months'), kind: 'slider', unit: '', min: 12, max: 180, step: 12, value: 120 }, { key: 'rate', label: T('sw_rate', 'Rate a year'), kind: 'slider', unit: 'percent', min: 0, max: 20, step: .25, value: 9 }],
      results: [{ label: T('sw_a_month', 'a month'), formula: 'pay(rate, months, amount)', unit: 'money', main: true }, { label: T('sw_in_total', 'in total'), formula: 'pay(rate, months, amount) * months', unit: 'money' }], note: T('sw_monthly_note', 'An example to compare with, not an offer of credit.') },
    savings: { inputs: [{ key: 'bill', label: T('sw_bill', 'Energy bill a month'), kind: 'slider', unit: 'money', min: 50, max: 800, step: 10, value: 220 }, { key: 'less', label: T('sw_less', 'You expect to use less by'), kind: 'slider', unit: 'percent', min: 0, max: 50, step: 1, value: 15 }, { key: 'years', label: T('sw_years', 'Years'), kind: 'slider', unit: '', min: 1, max: 30, step: 1, value: 10 }],
      results: [{ label: T('sw_saved', 'less spent'), formula: 'bill * less / 100 * 12 * years', unit: 'money', main: true }, { label: T('sw_a_year', 'a year'), formula: 'bill * less / 100 * 12', unit: 'money' }], note: T('sw_savings_note', 'Worked out from the numbers above.') }
  };
  const UNITS = [{ value: '', label: T('sw_plain_number', 'Number') }, { value: 'money', label: T('sw_money', 'Money') }, { value: 'percent', label: T('sw_percent', 'Percent') }];
  define({
    id: 'doc.calculator', name: T('sw_calculator', 'Calculator'), icon: 'fa-calculator', about: 'Numbers the customer moves and what comes out: a monthly payment, savings, or your own sum. It never changes the estimate.', tags: ['price', 'money'],
    terms: ['calculator', 'monthly payment', 'financing', 'savings', 'roi', 'payback', 'formula', 'loan', 'energy'],
    defaults: { config: { look: 'split', ...SUMS.monthly }, frame: { w: 640, h: 280 } },
    configPanel: [{ key: 'inputs', label: T('sw_numbers', 'Numbers'), kind: 'list', itemLabel: T('sw_number', 'Number'), itemNew: { kind: 'slider', min: 0, max: 100, step: 1, value: 50 }, itemFields: [{ key: 'label', label: T('sw_label', 'Label'), kind: 'text' }, { key: 'key', label: T('sw_formula_name', 'Name in the sum'), kind: 'text', placeholder: 'area' }, { key: 'kind', label: T('sw_kind', 'Kind'), kind: 'select', options: [{ value: 'slider', label: T('sw_slide', 'Slider') }, { value: 'number', label: T('sw_typed', 'Typed') }, { value: 'choice', label: T('sw_buttons', 'Buttons') }] }, { key: 'unit', label: T('sw_unit', 'Shown as'), kind: 'select', options: UNITS }, { key: 'value', label: T('sw_starts', 'Starts at'), kind: 'number' }, { key: 'min', label: T('sw_least', 'Least'), kind: 'number' }, { key: 'max', label: T('sw_most', 'Most'), kind: 'number' }, { key: 'step', label: T('sw_step_size', 'Step'), kind: 'number' }, { key: 'choices', label: T('sw_buttons_list', 'Buttons (12, 24, 36)'), kind: 'text' }, { key: 'from', label: T('sw_starts_with', 'Starts with'), kind: 'select', options: [{ value: '', label: T('sw_that_number', 'That number') }, { value: 'total', label: T('sw_total', 'The estimate\u2019s total') }] }] },
      { key: 'results', label: T('sw_results', 'What comes out'), kind: 'list', itemLabel: T('sw_result', 'Result'), itemFields: [{ key: 'label', label: T('sw_label', 'Label'), kind: 'text' }, { key: 'formula', label: T('sw_sum', 'Sum'), kind: 'text', placeholder: 'area * 1.2' }, { key: 'unit', label: T('sw_unit', 'Shown as'), kind: 'select', options: UNITS }, { key: 'main', label: T('sw_big', 'Big'), kind: 'toggle' }] },
      { key: 'note', label: T('sw_small_print', 'Small print'), kind: 'text' }, LOOKS([{ value: 'split', label: T('sw_beside', 'Side by side') }, { value: 'bold', label: T('sw_bold', 'Bold') }, { value: 'stack', label: T('sw_below', 'One under the other') }]), ...COLOURS],
    draw(root, config, on) {
      const line = root.appendChild(h('div', 'fmsw-calc')), asks = line.appendChild(h('div', 'fmsw-asks')), sum = line.appendChild(h('div', 'fmsw-sum')), values = {}, sets = [], outs = [], moved = new Set();
      asks.setAttribute('data-fmdp-no-swipe', '');
      const inputs = arr(config.inputs).map((raw, i) => { const input = { ...obj(raw) }; input.key = text(input.key) || `n${i + 1}`; return input; });
      const work = () => outs.forEach(({ node, result }) => { node.textContent = shown(evaluate(result.formula, values), result.unit); if (on.edit && evaluate(result.formula, values) === null) node.textContent = T('sw_check_sum', 'Check the sum'); });
      const used = (input) => { if (!moved.has(input.key)) { moved.add(input.key); say(root, 'action', { what: 'calculator' }); } };
      inputs.forEach((input, i) => {
        const low = num(input.min, 0), high = Math.max(low + 1, num(input.max, 100)), ask = asks.appendChild(h(input.kind === 'choice' ? 'div' : 'label', 'fmsw-ask')), top = ask.appendChild(h('span')), name = top.appendChild(on.words(h('span'), `inputs.${i}.label`, input.label, T('sw_label', 'Label')));
        values[input.key] = num(input.value, low);
        if (input.kind === 'choice') {
          const row = ask.appendChild(h('div', 'fmsw-seg')), choices = String(input.choices || '').split(/[,;]\s*/).map(Number).filter(Number.isFinite), set = (value) => { values[input.key] = value; [...row.children].forEach((node, at) => node.setAttribute('aria-pressed', String(choices[at] === value))); };
          choices.forEach((value) => { const node = button(''); node.textContent = shown(value, input.unit); if (on.live) node.addEventListener('click', () => { set(value); used(input); work(); }); else node.tabIndex = -1; row.appendChild(node); });
          if (!choices.includes(values[input.key]) && choices.length) values[input.key] = choices[0]; set(values[input.key]); return;
        }
        if (input.kind === 'number') { const field = h('input'); field.type = 'text'; field.inputMode = 'decimal'; field.disabled = !on.live; field.setAttribute('aria-label', text(input.label)); const set = (value) => { values[input.key] = value; field.value = shown(value, input.unit); }; field.addEventListener('focus', () => { field.value = String(values[input.key]); field.select(); }); field.addEventListener('input', () => { const value = Number(field.value.replace(/[^\d.-]/g, '')); if (Number.isFinite(value)) { values[input.key] = value; used(input); work(); } }); field.addEventListener('blur', () => set(clamp(values[input.key], num(input.min, -Infinity), num(input.max, Infinity)))); field.addEventListener('keydown', (event) => event.stopPropagation()); top.appendChild(field); set(values[input.key]); sets.push({ input, set }); return; }
        const value = top.appendChild(h('b')), field = h('input'); field.type = 'range'; field.min = low; field.max = high; field.step = num(input.step, 1); field.disabled = on.still; field.tabIndex = on.live ? 0 : -1;
        const set = (next) => { const top2 = Math.max(high, next); field.max = top2; field.value = next; values[input.key] = Number(next); value.textContent = shown(Number(next), input.unit); field.style.setProperty('--at', `${(next - low) / (top2 - low) * 100}%`); };
        field.addEventListener('input', () => { set(Number(field.value)); used(input); work(); });
        ask.appendChild(field); name.style.minWidth = '0'; set(values[input.key]); sets.push({ input, set });
      });
      arr(config.results).map(obj).forEach((result, i) => { const out = sum.appendChild(h('div', `fmsw-out${result.main === true ? ' main' : ''}`)), node = out.appendChild(h('b')); out.appendChild(on.words(h('span'), `results.${i}.label`, result.label, T('sw_label', 'Label'))); outs.push({ node, result }); });
      if (text(config.note)) sum.appendChild(on.words(h('div', 'fmsw-fine'), 'note', config.note));
      work();
      // The estimate's total is where it starts, and follows the choices until someone moves it.
      root.setAttribute('data-fmdp-commands', '');
      root.addEventListener('fmdp:state', (event) => { const cents = Number(obj(obj(event.detail).totals).total_cents); if (cents > 0) { sets.forEach(({ input, set }) => { if (input.from === 'total' && !moved.has(input.key)) set(Math.round(cents / 100)); }); work(); } });
      return null;
    }
  });

  define({
    id: 'doc.quiz', name: T('sw_quiz', 'Questions'), icon: 'fa-circle-question', about: 'A few questions to tap. The answers can open a slide or a pop-up, or lead to what you suggest.', tags: ['needs', 'organize'],
    terms: ['quiz', 'survey', 'needs assessment', 'poll', 'discovery', 'recommendation', 'questionnaire'],
    defaults: { config: { look: 'list', questions: [{ title: T('sw_q1', 'What matters most to you?'), answers: [{ text: T('sw_q1a', 'How long it lasts'), icon: 'shield' }, { text: T('sw_q1b', 'What it costs'), icon: 'money' }, { text: T('sw_q1c', 'How it looks'), icon: 'home' }] }], results: [], thanks: T('sw_thanks', 'Thank you') }, frame: { w: 560, h: 320 } },
    configPanel: [{ key: 'questions', label: T('sw_quiz', 'Questions'), kind: 'list', itemLabel: T('sw_question', 'Question'), itemFields: [{ key: 'title', label: T('sw_question', 'Question'), kind: 'text' }, { key: 'several', label: T('sw_several', 'Several answers'), kind: 'toggle' }, { key: 'answers', label: T('sw_answers', 'Answers'), kind: 'list', itemLabel: T('sw_answer', 'Answer'), itemFields: [{ key: 'text', label: T('sw_answer', 'Answer'), kind: 'text' }, { key: 'icon', label: T('sw_icon', 'Icon'), kind: 'select', options: iconChoices() }, PHOTO('media', T('sw_picture', 'Picture')), { key: 'points_to', label: T('sw_speaks_for', 'Speaks for'), kind: 'text', placeholder: 'A' }, ACTION] }] },
      { key: 'results', label: T('sw_suggest', 'What you suggest'), kind: 'list', itemLabel: T('sw_suggestion', 'Suggestion'), itemFields: [{ key: 'id', label: T('sw_speaks_for', 'Speaks for'), kind: 'text', placeholder: 'A' }, { key: 'title', label: T('sw_title', 'Title'), kind: 'text' }, { key: 'text', label: T('sw_text', 'Text'), kind: 'textarea' }, { key: 'button', label: T('sw_button', 'Button'), kind: 'text' }, ACTION] },
      { key: 'thanks', label: T('sw_at_end', 'At the end'), kind: 'text' }, LOOKS([{ value: 'list', label: T('sw_list', 'List') }, { value: 'cards', label: T('sw_cards', 'Cards') }]), ...COLOURS],
    draw(root, config, on) {
      const questions = arr(config.questions).map(obj), results = arr(config.results).map(obj), view = root.appendChild(h('div', 'fmsw-quiz')), given = [];
      let at = 0;
      const step = (way) => { const next = view.lastChild, fresh = page(); if (!on.live) return; next?.remove(); view.appendChild(fresh); motion(fresh, [{ opacity: 0, transform: `translateX(${way * 26}px)` }, { opacity: 1, transform: 'none' }], 240); };
      const page = () => {
        const sheet = h('div', 'fmsw-quiz');
        if (questions.length > 1) { const way = sheet.appendChild(h('div', 'way')); questions.forEach((_, i) => { const mark = way.appendChild(h('i')); if (i < at || at >= questions.length) mark.className = 'on'; }); }
        if (at > 0 && on.live) { const back = button('fmsw-back', T('sw_prev', 'Back'), 'left'); back.append(T('sw_prev', 'Back')); back.addEventListener('click', () => { at -= 1; step(-1); }); sheet.appendChild(back); }
        if (at >= questions.length) {
          const votes = {}; given.flat().forEach((answer) => { const key = text(obj(answer).points_to).toLowerCase(); if (key) votes[key] = (votes[key] || 0) + 1; });
          const best = results.length ? results.reduce((top, result) => ((votes[text(result.id).toLowerCase()] || 0) > (votes[text(top.id).toLowerCase()] || 0) ? result : top)) : null, found = sheet.appendChild(h('div', 'fmsw-found'));
          found.appendChild(h('strong', '', best ? text(best.title) : text(config.thanks)));
          if (best && text(best.text)) found.appendChild(h('p', '', text(best.text)));
          if (best && text(obj(best.action).type)) { const go = button('fmsw-btn', ''); go.textContent = text(best.button) || T('sw_show_me', 'Show me'); go.addEventListener('click', () => act(root, best.action)); found.appendChild(go); }
          if (best && !said) { said = true; say(root, 'answer', { what: 'result', value: text(best.id).slice(0, 80) || text(best.title).slice(0, 80) }); }
          return sheet;
        }
        const question = obj(questions[at]), answers = arr(question.answers).map(obj), list = h('div', 'fmsw-answers'), picked = new Set(arr(given[at]).map((answer) => answers.indexOf(answer)));
        sheet.append(on.words(h('h4'), `questions.${at}.title`, question.title, T('sw_question', 'Question')), list);
        const shape = on.frame.w && on.frame.h ? on.frame.w / on.frame.h : 1.6, columns = on.look === 'cards' ? (answers.length <= 4 && shape > 1.3 ? answers.length : Math.ceil(Math.sqrt(answers.length))) : answers.length > 4 && shape > 1.2 ? 2 : 1;
        list.style.gridTemplateColumns = `repeat(${Math.max(1, columns)},minmax(0,1fr))`;
        const done = () => { given[at] = [...picked].map((i) => answers[i]); say(root, 'answer', { what: String(at + 1), value: [...picked].map((i) => i + 1).join(',') }); const action = given[at].map((answer) => obj(answer.action)).find((value) => text(value.type)); at += 1; if (at < questions.length || results.length || text(config.thanks)) step(1); if (action) act(root, action); };
        answers.forEach((answer, i) => {
          const src = media(on.ctx, answer.media), node = button(src ? 'pic' : ''); if (src) node.appendChild(img(src, '')); else if (ICONS[answer.icon]) node.appendChild(svg(answer.icon));
          node.appendChild(on.words(h('span'), `questions.${at}.answers.${i}.text`, answer.text, T('sw_answer', 'Answer'))); node.setAttribute('aria-pressed', String(picked.has(i)));
          if (on.live) node.addEventListener('click', () => { if (question.several === true) { if (picked.has(i)) picked.delete(i); else picked.add(i); node.setAttribute('aria-pressed', String(picked.has(i))); next.hidden = !picked.size; return; } picked.clear(); picked.add(i); [...list.children].forEach((other, k) => other.setAttribute('aria-pressed', String(k === i))); setTimeout(done, calm() ? 0 : 190); }); else node.tabIndex = -1;
          list.appendChild(node);
        });
        const next = button('fmsw-btn', ''); next.textContent = T('sw_next', 'Next'); next.style.alignSelf = 'flex-start'; next.hidden = question.several !== true || !picked.size; next.addEventListener('click', done); if (question.several === true) sheet.appendChild(next);
        return sheet;
      };
      let said = false;
      view.appendChild(page());
      return null;
    }
  });

  // ================================================================== the company's own
  // Until a presentation is somebody's, the editor asks what the company has (the server fills it in from then on).
  const asked = new Map();
  function companyData(on, id, config, root, redraw) {
    const orgId = text(obj(on.ctx.api).orgId);
    if (on.still || on.ctx.data || !orgId) return;
    const query = new URLSearchParams(); ['limit', 'radius_miles'].forEach((key) => { if (num(config[key], 0) > 0) query.set(key, String(config[key])); });
    const path = `/v1/document-modules/organizations/${encodeURIComponent(orgId)}/presentation-widgets/${id}?${query}`;
    if (!asked.has(path)) asked.set(path, (globalThis.PlatformAPI?.fetch || fetch)(path, { credentials: 'same-origin' }).then((answer) => (answer.ok ? answer.json() : {})).then((answer) => obj(answer.data), () => { asked.delete(path); return {}; }));
    let gone = false; on.tidy(() => { gone = true; });
    void asked.get(path).then((data) => { if (!gone && Object.keys(data).length) { on.ctx.data = data; root.replaceChildren(); redraw(); } });
  }
  const stars = (value) => { const row = h('div', 'fmsw-stars'); for (let i = 1; i <= 5; i += 1) { const star = svg('star'); if (i > Math.round(value)) star.setAttribute('class', 'off'); row.appendChild(star); } row.setAttribute('role', 'img'); row.setAttribute('aria-label', `${value} / 5`); return row; };
  define({
    id: 'doc.reviews', name: T('sw_reviews', 'Reviews'), icon: 'fa-star', about: 'What your customers said: from the ratings you collected, or ones you type in as they were written.', tags: ['proof', 'company'], terms: ['testimonial', 'testimonials', 'rating', 'google reviews', 'stars', 'feedback', 'quotes'],
    defaults: { config: { look: 'wall', source: 'collected', items: [], limit: 3 }, frame: { w: 620, h: 210 } },
    configPanel: [{ key: 'source', label: T('sw_from_where', 'From'), kind: 'select', options: [{ value: 'collected', label: T('sw_collected', 'Your collected ratings') }, { value: 'typed', label: T('sw_typed_in', 'Typed in') }] }, { key: 'items', label: T('sw_reviews', 'Reviews'), kind: 'list', itemLabel: T('sw_review', 'Review'), when: { key: 'source', equals: 'typed' }, itemNew: { rating: 5 }, itemFields: [{ key: 'text', label: T('sw_words_said', 'What they wrote'), kind: 'textarea' }, { key: 'author', label: T('sw_who', 'Who'), kind: 'text' }, { key: 'rating', label: T('sw_star_count', 'Stars'), kind: 'number', min: 1, max: 5 }, { key: 'where', label: T('sw_written_on', 'Written on'), kind: 'text', placeholder: 'Google' }] },
      { key: 'limit', label: T('sw_how_many', 'How many'), kind: 'number', min: 1, max: 12, group: 'Display' }, LOOKS([{ value: 'wall', label: T('sw_side_by_side', 'Next to each other') }, { value: 'one', label: T('sw_slides', 'One at a time') }, { value: 'score', label: T('sw_score', 'Only the score') }]), ...COLOURS],
    draw(root, config, on) {
      if (config.source !== 'typed') companyData(on, 'doc.reviews', config, root, () => this.draw(root, config, on));
      const typed = config.source === 'typed', data = obj(on.ctx.data), list = (typed ? arr(config.items).map((item, i) => ({ words: text(item.text), who: text(item.author), stars: num(item.rating, 0), where: text(item.where), at: i })) : arr(data.reviews).map((item) => ({ words: text(item.comment), who: text(item.author), stars: num(item.rating, 0), where: '' }))).filter((item) => item.words || on.edit), limit = clamp(Math.round(num(config.limit, 3)), 1, 12);
      const rated = list.filter((item) => item.stars), average = typed ? rated.reduce((sum, item) => sum + item.stars, 0) / (rated.length || 1) : num(data.average_rating, 0), count = typed ? rated.length : num(data.rating_count, 0);
      if (on.look === 'score' ? !count : !list.length) { if (on.edit) on.empty('star', typed ? T('sw_add_review', 'Add a review') : T('sw_no_reviews', 'Your ratings show here once you have some')); return null; }
      if (on.look === 'score') { const row = root.appendChild(h('div', 'fmsw-score')), about = h('div'); about.append(stars(average), h('small', '', `${count} ${count === 1 ? T('sw_review_one', 'review') : T('sw_review_many', 'reviews')}`)); row.append(h('b', '', average.toFixed(1)), about); return null; }
      const card = (item) => { const node = h('div', 'fmsw-review'), who = h('div'); if (item.stars) node.appendChild(stars(item.stars)); node.appendChild(typed ? on.words(h('p'), `items.${item.at}.text`, item.words, T('sw_words_said', 'What they wrote')) : h('p', '', item.words)); who.appendChild(typed ? on.words(h('b'), `items.${item.at}.author`, item.who, T('sw_who', 'Who')) : h('b', '', item.who)); if (item.where) who.append(' ', h('small', '', item.where)); node.appendChild(who); return node; };
      if (on.look === 'wall') { const wall = root.appendChild(h('div', 'fmsw-wall')), some = list.slice(0, limit), shape = on.frame.w && on.frame.h ? on.frame.w / on.frame.h : 2, columns = clamp(Math.round(Math.sqrt(some.length * shape / 1.3)), 1, some.length); wall.style.gridTemplateColumns = `repeat(${columns},minmax(0,1fr))`; wall.style.gridAutoRows = 'minmax(0,1fr)'; some.forEach((item) => wall.appendChild(card(item))); return null; }
      const some = list.slice(0, on.still ? 1 : limit), stage = root.appendChild(h('div', 'fmsw-stage')); stage.style.cssText = 'position:absolute;inset:0';
      let row = null;
      const line = track(stage, some.map((item) => { const slide = h('div', 'fmsw-slide'); slide.appendChild(card(item)); return slide; }), on, { change: (at) => row?.set(at) });
      if (some.length > 1) { row = dots(some.length, T('sw_review', 'Review'), (i) => line.go(i)); stage.appendChild(row.row); row.set(0); }
      return null;
    }
  });
  define({
    id: 'doc.nearby_jobs', name: T('sw_nearby', 'Jobs nearby'), icon: 'fa-map-location-dot', about: 'Your finished jobs around this customer, roughly placed. Only jobs you marked to show.', tags: ['proof', 'company', 'map'], terms: ['map', 'neighborhood', 'near me', 'neighbors', 'past work', 'jobs', 'projects'],
    defaults: { config: { look: 'map', radius_miles: 10, limit: 8 }, frame: { w: 520, h: 320 } },
    configPanel: [{ key: 'radius_miles', label: T('sw_radius', 'Within (miles)'), kind: 'number', min: .5, max: 100, step: .5 }, { key: 'limit', label: T('sw_how_many', 'How many'), kind: 'number', min: 1, max: 30 }, LOOKS([{ value: 'map', label: T('sw_map', 'Map') }, { value: 'cards', label: T('sw_cards', 'Cards') }]), ROUND, ...COLOURS],
    draw(root, config, on) {
      companyData(on, 'doc.nearby_jobs', config, root, () => this.draw(root, config, on));
      const data = obj(on.ctx.data), jobs = arr(data.jobs).map(obj);
      if (!jobs.length) { if (on.edit) on.empty('pin', T('sw_no_jobs', 'Finished jobs near the customer show here')); return null; }
      if (on.look === 'cards') { const grid = root.appendChild(h('div', 'fmsw-jobs')), shape = on.frame.w / on.frame.h || 1.6, columns = clamp(Math.round(Math.sqrt(jobs.length * shape)), 1, jobs.length); grid.style.gridTemplateColumns = `repeat(${columns},minmax(0,1fr))`; grid.style.gridAutoRows = 'minmax(0,1fr)'; jobs.forEach((job) => { const cell = grid.appendChild(h('div')); const cap = text(job.thumbnail_url) ? 'fmsw-cap' : 'fmsw-nopic'; if (cap === 'fmsw-cap') cell.appendChild(img(job.thumbnail_url, text(job.label), 'fmsw-fill')); else cell.appendChild(svg('home')); cell.appendChild(h('div', cap, [text(job.label), text(job.neighborhood)].filter(Boolean).join(' \u00b7 '))); }); return null; }
      const map = root.appendChild(h('div', 'fmsw-map')), radius = Math.max(.5, ...jobs.map((job) => num(job.distance_miles, 0))) * 1.12, shape = on.frame.w / on.frame.h || 1.6;
      // Rings of distance around the customer; the pins are only roughly placed, as the data is.
      const ground = document.createElement('template'); ground.innerHTML = `<svg class="ground" viewBox="${-100 * shape} -100 ${200 * shape} 200" fill="none" stroke="currentColor" stroke-opacity=".16" aria-hidden="true">${[1, 2, 3].map((ring) => `<circle r="${ring * 30}" stroke-dasharray="${ring === 3 ? '0' : '3 5'}"/>`).join('')}</svg>`;
      map.appendChild(ground.content.firstChild);
      const middle = obj(data.center), cards = [];
      jobs.forEach((job) => {
        const east = (num(job.lng, 0) - num(middle.lng, 0)) * 69.17 * Math.cos(num(middle.lat, 0) * Math.PI / 180), north = (num(job.lat, 0) - num(middle.lat, 0)) * 69, pin = h(on.live ? 'button' : 'div', 'pin');
        pin.style.left = `${clamp(50 + east / radius * 45 / shape, 4, 96)}%`; pin.style.top = `${clamp(50 - north / radius * 45, 10, 98)}%`;
        if (text(job.thumbnail_url)) pin.appendChild(img(job.thumbnail_url, text(job.label))); else { const mark = pin.appendChild(h('span', 'mark')); mark.appendChild(svg('home')); }
        if (on.live) { pin.type = 'button'; pin.setAttribute('aria-label', text(job.label)); pin.addEventListener('click', () => { say(root, 'action', { what: 'nearby_job' }); cards.splice(0).forEach((old) => old.remove()); const card = h('div', 'fmsw-card'), words = h('div'); card.style.cssText = 'left:.8em;bottom:.8em'; if (text(job.thumbnail_url)) card.appendChild(img(job.thumbnail_url, '')); words.append(h('strong', '', text(job.label)), h('p', '', [text(job.neighborhood), `${num(job.distance_miles, 0)} mi`].filter(Boolean).join(' \u00b7 '))); const x = button('', T('sw_close', 'Close'), 'close'); x.addEventListener('click', () => { cards.length = 0; leave(card, [{ opacity: 1 }, { opacity: 0, transform: 'translateY(8px)' }], 150, () => card.remove()); }); card.append(words, x); map.appendChild(card); cards.push(card); motion(card, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], 200); }); }
        map.appendChild(pin);
      });
      const here = map.appendChild(h('div', 'here')); here.style.left = here.style.top = '50%'; here.appendChild(svg('home'));
      return null;
    }
  });

  // ================================================================== numbers and time
  define({
    id: 'doc.number', name: T('sw_counter', 'Number that counts up'), icon: 'fa-arrow-up-9-1', about: 'A number that counts up when it is seen, alone, on a ring or on a bar.', tags: ['proof', 'number'], terms: ['counter', 'stat', 'statistics', 'count up', 'percent', 'ring', 'years in business'],
    defaults: { config: { look: 'plain', value: '25', before: '', after: '', label: '', most: 100, ms: 1400, big: 48, align: 'mid' }, frame: { w: 200, h: 120 } },
    configPanel: [{ key: 'value', label: T('sw_number', 'Number'), kind: 'text' }, { key: 'before', label: T('sw_in_front', 'In front'), kind: 'text', placeholder: '$' }, { key: 'after', label: T('sw_behind', 'Behind'), kind: 'text', placeholder: '+' }, { key: 'label', label: T('sw_label', 'Label'), kind: 'text' }, LOOKS([{ value: 'plain', label: T('sw_plain_look', 'Plain') }, { value: 'ring', label: T('sw_ring', 'Ring') }, { value: 'bar', label: T('sw_bar', 'Bar') }]), { key: 'most', label: T('sw_highest', 'Highest value'), kind: 'number', group: 'Display' }, { key: 'big', label: T('sw_number_size', 'Size of the number'), kind: 'number', min: 10, max: 200, group: 'Display' }, { key: 'align', label: T('sw_align', 'Align'), kind: 'select', group: 'Display', options: [{ value: 'start', label: T('sw_left', 'Left') }, { value: 'mid', label: T('sw_middle', 'Middle') }, { value: 'end', label: T('sw_right', 'Right') }] }, { key: 'ms', label: T('sw_takes', 'Takes (ms)'), kind: 'number', min: 0, max: 8000, step: 100, group: 'Display' }, ...COLOURS],
    draw(root, config, on) {
      const given = text(config.value).replace(/,/g, ''), goal = Number(given), numeric = given !== '' && Number.isFinite(goal), places = (given.split('.')[1] || '').length, whole = root.appendChild(h('div', `fmsw-number ${config.align === 'start' ? '' : config.align === 'end' ? 'end' : 'mid'}`)), big = h('b'), most = num(config.most, 100) || 100;
      root.style.setProperty('--big', `${num(config.big, 48)}pt`);
      const label = text(config.label) || on.edit ? on.words(h('span'), 'label', config.label, T('sw_label', 'Label')) : null;
      let fill = null;
      if (on.look === 'ring') { const ring = whole.appendChild(h('div', 'fmsw-ring')); ring.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="45"/><circle cx="50" cy="50" r="45" pathLength="100" stroke-dasharray="0 100"/></svg>'; ring.appendChild(big); fill = (share) => ring.querySelector('circle+circle').setAttribute('stroke-dasharray', `${share * 100} 100`); } else whole.appendChild(big);
      if (on.look === 'bar') { const track = whole.appendChild(h('div', 'track')), i = track.appendChild(h('i')); fill = (share) => { i.style.width = `${share * 100}%`; }; }
      if (label) whole.appendChild(label);
      if (on.edit) big.setAttribute('data-fmsw-text', 'value');
      const set = (value) => { big.textContent = `${text(config.before)}${numeric ? value.toLocaleString(globalThis.PlatformLanguage?.formatLocale?.('en-US') || 'en-US', { minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: goal >= 10000 || /,/.test(text(config.value)) || !/^(19|20)\d\d$/.test(given) }) : text(config.value)}${text(config.after)}`; fill?.(clamp(value / most, 0, 1)); };
      set(numeric ? goal : 0);
      const ms = num(config.ms, 1400);
      if (!on.live || !numeric || calm() || !ms) return null;
      let frame = 0;
      set(0);
      on.tidy(whenSeen(root, (seen) => { cancelAnimationFrame(frame); if (!seen) { set(0); return; } const began = performance.now(), tick = (now) => { const at = clamp((now - began) / ms, 0, 1); set(at === 1 ? goal : Number((goal * (1 - (1 - at) ** 4)).toFixed(places))); if (at < 1) frame = requestAnimationFrame(tick); }; frame = requestAnimationFrame(tick); }));
      on.tidy(() => cancelAnimationFrame(frame));
      return null;
    }
  });
  define({
    id: 'doc.countdown', name: T('sw_countdown', 'Countdown'), icon: 'fa-hourglass-half', about: 'Days, hours and minutes to a day that is fixed: when a price ends, when the crew comes.', tags: ['number', 'time'], terms: ['timer', 'countdown', 'deadline', 'expires', 'days left', 'clock'],
    defaults: { config: { look: 'tiles', to: '', done: '', seconds: true, big: 34 }, frame: { w: 420, h: 110 } },
    configPanel: [{ key: 'to', label: T('sw_until_when', 'Until'), kind: 'datetime' }, { key: 'done', label: T('sw_when_over', 'When it is over'), kind: 'text' }, { key: 'seconds', label: T('sw_seconds', 'Seconds'), kind: 'toggle', group: 'Display' }, { key: 'big', label: T('sw_number_size', 'Size of the number'), kind: 'number', min: 10, max: 120, group: 'Display' }, LOOKS([{ value: 'tiles', label: T('sw_tiles', 'Tiles') }, { value: 'plain', label: T('sw_plain_look', 'Plain') }]), ...COLOURS],
    draw(root, config, on) {
      const end = Date.parse(text(config.to)), row = root.appendChild(h('div', 'fmsw-clock'));
      root.style.setProperty('--big', `${num(config.big, 34)}pt`);
      if (!Number.isFinite(end)) { on.empty('clock', T('sw_choose_day', 'Choose the day')); return null; }
      if (on.still) { row.appendChild(h('b', '', new Date(end).toLocaleString(globalThis.PlatformLanguage?.formatLocale?.('en-US') || 'en-US', { dateStyle: 'long', timeStyle: 'short' }))).style.fontSize = '1.6em'; return null; }
      const parts = [[86400, T('sw_days', 'days')], [3600, T('sw_hours', 'hours')], [60, T('sw_minutes', 'minutes')], ...(config.seconds !== false ? [[1, T('sw_seconds_word', 'seconds')]] : [])].map(([size, name]) => { const cell = row.appendChild(h('div')), value = cell.appendChild(h('b')); cell.appendChild(h('span', '', name)); return { size, value }; });
      const tick = () => { let left = Math.max(0, Math.floor((end - Date.now()) / 1000)); if (!left && text(config.done)) { row.textContent = ''; row.appendChild(on.words(h('b'), 'done', config.done)).style.fontSize = '1.8em'; return false; } parts.forEach((part) => { const value = String(Math.floor(left / part.size)); left %= part.size; if (part.value.textContent !== value) part.value.textContent = value; }); return end > Date.now(); };
      tick();
      if (!on.live) return null;
      let timer = 0;
      const run = () => { if (tick()) timer = setTimeout(run, 1000 - Date.now() % 1000 + 5); };
      on.tidy(whenSeen(root, (seen) => { clearTimeout(timer); if (seen) run(); }));
      on.tidy(() => clearTimeout(timer));
      return null;
    }
  });

  // ================================================================== pages from elsewhere
  let pdf = null;
  /** The reader FirstMate's own PDF viewer uses (libraries/pdf-viewer), loaded when a page is first drawn. */
  const pdfReader = () => { if (!pdf) pdf = new Promise((done, fail) => { const at = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/', use = () => { const lib = root.pdfjsLib; if (!lib) { fail(new Error('pdf')); return; } if (!lib.GlobalWorkerOptions.workerSrc) lib.GlobalWorkerOptions.workerSrc = `${at}pdf.worker.min.js`; done(lib); }; if (root.pdfjsLib) { use(); return; } const script = h('script'); script.src = `${at}pdf.min.js`; script.onload = use; script.onerror = () => { pdf = null; fail(new Error('pdf')); }; document.head.appendChild(script); }); return pdf; };
  define({
    id: 'doc.pdf_pages', name: T('sw_pdf', 'PDF pages'), icon: 'fa-file-pdf', about: 'A brochure, a warranty or a certificate, page by page.', tags: ['file'], terms: ['pdf', 'brochure', 'catalog', 'warranty', 'certificate', 'data sheet', 'document', 'flipbook'],
    defaults: { config: { look: 'page', media: null, url: '', first: 1 }, frame: { w: 420, h: 480 } },
    configPanel: [{ key: 'media', label: T('sw_file', 'File'), kind: 'media', accept: 'application/pdf', mediaKind: 'file' }, { key: 'first', label: T('sw_first_page', 'Starts on page'), kind: 'number', min: 1, max: 999 }, LOOKS([{ value: 'page', label: T('sw_one_page', 'One page') }, { value: 'book', label: T('sw_book', 'Two, like a book') }, { value: 'scroll', label: T('sw_scroll', 'All, one under the other') }]), ROUND, ...COLOURS],
    draw(root, config, on) {
      const src = media(on.ctx, config.media) || text(config.url), view = root.appendChild(h('div', 'fmsw-pages'));
      on.picture(view, 'media');
      if (!src) { on.empty('list', T('sw_add_pdf', 'Add a PDF')); return null; }
      let file = null, at = Math.max(1, Math.round(num(config.first, 1))), stopped = false, turn = 0, seen = !on.live;
      const pair = on.look === 'book', count = h('div', 'fmsw-count');
      const sheet = async (number, room) => { const page = await file.getPage(number), natural = page.getViewport({ scale: 1 }), fit = Math.min(room.w / natural.width, room.h / natural.height), sharp = fit * (on.still ? 2 : Math.min(2.5, (devicePixelRatio || 1) * Math.max(1, root.getBoundingClientRect().width / (root.offsetWidth || 1)))), port = page.getViewport({ scale: sharp }), canvas = h('canvas'); canvas.width = port.width; canvas.height = port.height; canvas.style.width = `${natural.width * fit}px`; canvas.style.height = `${natural.height * fit}px`; await page.render({ canvasContext: canvas.getContext('2d'), viewport: port }).promise; return canvas; };
      const show = async (way) => {
        const mine = ++turn, w = root.offsetWidth || on.frame.w * 4 / 3, height = root.offsetHeight || on.frame.h * 4 / 3, wanted = pair && at > 1 ? [at, at + 1].filter((n) => n <= file.numPages) : [at];
        const sheets = await Promise.all(wanted.map((number) => sheet(number, { w: pair ? w / 2 - 4 : w, h: height })));
        if (mine !== turn || stopped) return;
        view.replaceChildren(...sheets); count.textContent = `${at}${wanted.length > 1 ? `\u2013${at + 1}` : ''} / ${file.numPages}`; prev.hidden = at <= 1; next.hidden = wanted[wanted.length - 1] >= file.numPages; count.hidden = file.numPages < 2;
        if (way) sheets.forEach((one) => motion(one, [{ opacity: 0, transform: `translateX(${way * 24}px)` }, { opacity: 1, transform: 'none' }], 200));
      };
      const go = (way) => { if (!file) return; const by = pair ? (way > 0 ? (at === 1 ? 1 : 2) : at <= 2 ? 1 : 2) : 1, to = clamp(at + way * by, 1, file.numPages); if (to !== at) { at = to; void show(way); say(root, 'action', { what: 'page', value: at }); } };
      const prev = button('fmsw-round fmsw-nav prev', T('sw_prev', 'Back'), 'left'), next = button('fmsw-round fmsw-nav next', T('sw_next', 'Next'), 'right');
      prev.hidden = next.hidden = count.hidden = true; prev.addEventListener('click', () => go(-1)); next.addEventListener('click', () => go(1));
      if (!on.still && on.look !== 'scroll') root.append(prev, next, count);
      const load = async () => {
        if (file || stopped) return;
        try {
          const lib = await pdfReader(); file = await lib.getDocument({ url: src, isEvalSupported: false }).promise;
          if (stopped) { file.destroy(); return; }
          at = Math.min(at, file.numPages);
          if (on.look !== 'scroll' || on.still) { await show(0); return; }
          for (let number = 1; number <= Math.min(file.numPages, 80) && !stopped; number += 1) view.appendChild(await sheet(number, { w: root.offsetWidth - 20, h: 1e6 }));
        } catch (e) { if (!stopped && !view.childElementCount) { file = null; const card = h(on.live ? 'button' : 'div', 'fmsw-linkcard'); card.append(svg('list'), h('span', '', text(obj(config.media).file_name || obj(config.media).name) || T('sw_open_file', 'Open the file'))); if (on.live) { card.type = 'button'; card.addEventListener('click', () => act(root, { type: 'link', url: new URL(src, location.href).href })); } root.appendChild(card); } }
      };
      if (on.live) {
        if (on.look === 'scroll') view.setAttribute('data-fmdp-no-swipe', ''); else drag(view, { end(d) { if (d.moved && Math.abs(d.dx) > .06) go(d.dx < 0 ? 1 : -1); } });
        on.tidy(whenSeen(root, (value) => { seen = value; if (seen) void load(); }));
      }
      on.tidy(() => { stopped = true; file?.destroy?.(); });
      return on.live ? null : load();
    }
  });
  define({
    id: 'doc.web_page', name: T('sw_web', 'Web page'), icon: 'fa-globe', about: 'A web page inside the slide, for sites that allow it; a link for the ones that do not.', tags: ['link'], terms: ['iframe', 'embed', 'website', 'web', 'url', 'matterport', 'google maps', 'visualizer'],
    defaults: { config: { look: 'page', url: '', title: '', width: 1100, embed: '' }, frame: { w: 560, h: 340 } },
    configPanel: [{ key: 'url', label: T('sw_address', 'Address'), kind: 'text', placeholder: 'https://' }, { key: 'title', label: T('sw_title', 'Title'), kind: 'text' }, LOOKS([{ value: 'page', label: T('sw_the_page', 'The page') }, { value: 'link', label: T('sw_a_link', 'A link to it') }]), { key: 'width', label: T('sw_seen_as', 'Drawn as wide as (px)'), kind: 'number', min: 320, max: 1920, step: 20, group: 'Display' }, ROUND, ...COLOURS],
    draw(root, config, on) {
      const url = /^https:\/\//i.test(text(config.url)) ? text(config.url) : '', site = url ? new URL(url).hostname.replace(/^www\./, '') : '';
      if (!url) { root.appendChild(h('div', 'fmsw-clip')); on.empty('link', T('sw_add_address', 'Add an address (https://)')); return null; }
      // A site that says no to being shown inside another page stays a link; the editor asks the site once.
      const own = typeof location !== 'undefined' && new URL(url).origin === location.origin;
      if (on.look === 'link' || on.still || (config.embed === 'no' && config.embed_url === url) || own) { const card = h(on.live ? 'button' : 'div', 'fmsw-linkcard'), about = h('span'); about.append(on.words(h('span'), 'title', config.title, site) , h('small', '', site)); if (!text(config.title)) about.firstChild.textContent = site, about.lastChild.remove(); card.append(svg('link'), about); if (on.live) { card.type = 'button'; card.addEventListener('click', () => act(root, { type: 'link', url })); } root.appendChild(card); return null; }
      const view = root.appendChild(h('div', 'fmsw-web')), wide = clamp(num(config.width, 1100), 320, 1920), w = (on.frame.w || 560) * 4 / 3, height = (on.frame.h || 340) * 4 / 3, scale = Math.min(1, w / wide);
      view.setAttribute('data-fmdp-no-swipe', '');
      let frame = null;
      const start = () => { if (frame) return; frame = h('iframe'); frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups'); frame.referrerPolicy = 'no-referrer'; frame.loading = 'lazy'; frame.allow = 'fullscreen; xr-spatial-tracking; gyroscope; accelerometer'; frame.title = text(config.title) || site; Object.assign(frame.style, { width: `${w / scale}px`, height: `${height / scale}px`, transform: `scale(${scale})` }); frame.src = url; view.appendChild(frame); };
      if (on.edit) { start(); frame.style.pointerEvents = 'none'; return null; }
      if (!on.live) return null;
      const away = root.appendChild(button('fmsw-round fmsw-more', T('sw_open_page', 'Open the page'), 'link')); away.style.fontSize = '.8em'; away.addEventListener('click', () => act(root, { type: 'link', url }));
      on.tidy(whenSeen(root, (seen) => { if (seen) start(); else if (frame) { frame.remove(); frame = null; } }));
      return null;
    }
  });

  // ================================================================== ready-made things to add
  const of = (id, config, size, more) => { const def = defs.find((entry) => entry.id === id); return { id: id.slice(4), widget: id, name: def.title, icon: def.icon, about: def.about, tags: def.tags, terms: def.terms, size: size || { ...def.defaults.frame }, build: (M, frame) => widgetNode(M, id, frame, config), ...more }; };
  const starters = [
    of('doc.video'), of('doc.video_swipe'), of('doc.photo_carousel'), of('doc.photo_grid'), of('doc.before_after'), of('doc.hotspots'), of('doc.photo_360'),
    { id: 'tabs', name: T('sw_tabs', 'Tabs'), icon: 'fa-folder', about: defs.find((def) => def.id === 'doc.tabs').about, tags: ['organize'], terms: ['tab', 'sections', 'switch'], size: { w: 560, h: 320 }, build: (M, frame) => headed(M, 'tabs', frame, [`${T('sw_tab', 'Tab')} 1`, `${T('sw_tab', 'Tab')} 2`, `${T('sw_tab', 'Tab')} 3`]) },
    { id: 'accordion', name: T('sw_accordion', 'List that opens'), icon: 'fa-bars-staggered', about: defs.find((def) => def.id === 'doc.accordion').about, tags: ['organize'], terms: ['accordion', 'faq', 'questions', 'collapse'], size: { w: 460, h: 320 }, build: (M, frame) => headed(M, 'accordion', frame, [`${T('sw_question', 'Question')} 1`, `${T('sw_question', 'Question')} 2`, `${T('sw_question', 'Question')} 3`]) },
    { id: 'flip', name: T('sw_flip', 'Card that turns'), icon: 'fa-repeat', about: T('sw_flip_about', 'A card with a back. Tap it and it turns over; each side holds anything.'), tags: ['organize'], terms: ['flip card', 'flipcard', 'flashcard', 'turn over', 'front back'], size: { w: 240, h: 280 }, build: flipCard },
    of('doc.steps'), of('doc.compare_table'), of('doc.calculator'),
    of('doc.calculator', { look: 'split', ...SUMS.savings }, null, { id: 'calculator_savings', name: T('sw_savings', 'Savings calculator'), terms: ['savings', 'energy', 'payback', 'roi'] }),
    of('doc.quiz'), of('doc.reviews'), of('doc.nearby_jobs'), of('doc.number'), of('doc.countdown'), of('doc.pdf_pages'), of('doc.web_page'), of('doc.audio'), of('doc.media_popup')
  ];
  const title = (M, value, size) => words(M, value, { x: 32, y: 26, w: size.w - 96, h: 34 }, { size: 22, weight: 800 });
  const under = (size) => ({ x: 32, y: 76, w: size.w - 64, h: size.h - 108 });
  const popups = [
    { id: 'blank', name: T('sw_pop_blank', 'Empty'), icon: 'fa-square', style: 'window', build: () => [] },
    { id: 'words', name: T('sw_pop_words', 'Picture and words'), icon: 'fa-address-card', style: 'window', build: (M, size) => [widgetNode(M, 'doc.media_popup', { x: 0, y: 0, w: round(size.w * .46), h: size.h }, { round: 0 }), words(M, T('sw_title', 'Title'), { x: round(size.w * .46) + 28, y: 44, w: round(size.w * .54) - 56, h: 36 }, { size: 22, weight: 800 }), words(M, T('sw_write_here', 'Write here'), { x: round(size.w * .46) + 28, y: 96, w: round(size.w * .54) - 56, h: size.h - 130 }, { size: 13, color: '#475467' })] },
    { id: 'video', name: T('sw_video', 'Video'), icon: 'fa-circle-play', style: 'window', build: (M, size) => [widgetNode(M, 'doc.video', { x: 0, y: 0, w: size.w, h: size.h }, { round: 0 })] },
    { id: 'gallery', name: T('sw_gallery', 'Gallery'), icon: 'fa-images', style: 'window', build: (M, size) => [title(M, T('sw_gallery', 'Gallery'), size), widgetNode(M, 'doc.photo_carousel', under(size))] },
    { id: 'before_after', name: T('sw_before_after', 'Before and after'), icon: 'fa-circle-half-stroke', style: 'window', build: (M, size) => [title(M, T('sw_before_after', 'Before and after'), size), widgetNode(M, 'doc.before_after', under(size))] },
    { id: 'questions', name: T('sw_accordion', 'List that opens'), icon: 'fa-bars-staggered', style: 'side', build: (M, size) => [title(M, T('sw_questions_title', 'Questions'), size), headed(M, 'accordion', under(size), [`${T('sw_question', 'Question')} 1`, `${T('sw_question', 'Question')} 2`, `${T('sw_question', 'Question')} 3`])] },
    { id: 'file', name: T('sw_pdf', 'PDF pages'), icon: 'fa-file-pdf', style: 'full', build: (M, size) => [widgetNode(M, 'doc.pdf_pages', { x: 0, y: 0, w: size.w, h: size.h }, { round: 0 })] },
    { id: 'monthly', name: T('sw_calculator', 'Calculator'), icon: 'fa-calculator', style: 'window', build: (M, size) => [title(M, T('sw_monthly', 'What it is a month'), size), widgetNode(M, 'doc.calculator', under(size))] }
  ];
  return { ICONS, CHOICES, definitions: defs, starters, popups, panes, setPanes, evaluate, videoSource, seconds, openViewer, whenSeen, pictureBox, onDark };
});

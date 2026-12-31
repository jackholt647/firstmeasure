/**
 * FMDocPresent — plays a paged DocModel as a slideshow.
 *
 * A presentation is an ordinary paged document (usually a 16:9 paper size)
 * whose pages carry two optional, additive fields:
 *
 *   page.transition = { type, duration_ms?, easing?, direction? }
 *     How this slide arrives. Types: FMDocPresent.TRANSITIONS.
 *     "morph" moves nodes that also exist on the previous slide (same
 *     props.morph_key, else same name) from where they were to where they
 *     are, and fades the rest — so "the diagram slides left" is two slides
 *     with the diagram in two places, not a hand-built animation.
 *
 *   page.steps = [{ id, name?, auto?, actions: [{ node, effect, duration_ms?, delay_ms?, easing?, direction? }] }]
 *     What happens on each advance before the slide changes. All actions of
 *     one step play together. Effects: FMDocPresent.EFFECTS. A node whose
 *     first action is an entrance starts the slide hidden. An `auto` step
 *     plays by itself after the one before it (or after the slide arrives).
 *
 *   node.props.action = { type: "next" | "back" | "first" | "goto" | "custom", page?, name? }
 *     Makes any node a button while presenting. "custom" is handed to the
 *     host (opts.onAction) — sign, send to the customer, and so on.
 *
 * With opts.live = { state, onInput } the slides' assemblies (FMDocParts —
 * selections, prices, the review) are wired to that state.
 *
 * Nothing here is specific to a kind of presentation: widgets on the slides
 * (prices, selections, signature) are ordinary document widgets and keep
 * working because the pages are rendered by FMDocRenderer in interactive mode.
 *
 *   const player = FMDocPresent.mount(container, {
 *     document, theme, themeContext, widgetData, widgetContext, mediaUrl, orgId,
 *     start: { page, step }, controls: true, onNavigate, onExit
 *   });
 *   player.next() / back() / goTo(pageIndex, stepIndex) / position()
 *   player.open(popupId) / close() / run(action)
 *
 * A page with `popup` ({ style, w_pt?, h_pt?, scrim?, close? }) is not a slide: a tap opens it over the slide
 * (`props.action = { type: 'open', page }`). What a tap can do is one list, firstmate-present-actions.js. An element with
 * `props.hidden` waits for a tap to show it, and elements with the same `props.group` can take each other's place (tabs).
 * Widgets talk to the player with events on their element: they send `fmdp:action`, `fmdp:activity` and `fmdp:input`, and
 * an element inside them marked `data-fmdp-commands` hears `fmdp:command` and `fmdp:state`. Their page hears `fmdp:shown`
 * and `fmdp:hidden`. docs/architecture/presentation-visuals.md.
 *   player.update({ widgetData, widgetContext })   // re-render in place; only the slides that changed
 *   player.sync(presentation)                      // the server's answer: slides that came or went, and the live state
 *   player.fullscreen() / destroy()
 *
 * On a phone, and on anything held upright, a slide is one column as wide as the screen: the renderer makes it from the
 * slide itself (`layoutSlides`), it is never saved, and turned sideways it is the slide again. Steps play by themselves
 * there, as what they show comes into view.
 *
 * Each slide is drawn on its own: the one that is shown first, then its neighbours, then the rest when there is time.
 * `ready()` answers when all of them are there, `first()` when the first can be seen.
 *
 *   page.hidden = true        nobody is shown this slide      page.section = 'Why us'   a section starts here
 *   opts.keptBack = [ids]     slides not shown this time (for this customer, or a rule that does not hold)
 *   opts.presenter            one of ours presents: { onKeepBack, onSaveDrawing, send, onClose ... } adds the tools
 *   opts.kiosk                { idle_s, slide_s }: plays round and round, and nobody can leave it
 *   opts.openPresentation     (id) => mount options, for the action `presentation`
 *   opts.layout               'slide' or 'column' to have one of the two whatever the screen (default: by its shape)
 * The presenter's tools and the slide menu are firstmate-present-tools.js, loaded when they are first needed.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMDocPresent = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const TRANSITIONS = [
    { id: 'none', label: 'None' },
    { id: 'fade', label: 'Fade' },
    { id: 'slide', label: 'Slide', directional: true },
    { id: 'push', label: 'Push', directional: true },
    { id: 'zoom', label: 'Zoom' },
    { id: 'morph', label: 'Match & move' }
  ];
  // kind: enter (hidden before), exit (hidden after), emphasis (plays and
  // returns), state (stays until its opposite), command (`action.command`,
  // the last one so far holds).
  const EFFECTS = [
    { id: 'fade_in', label: 'Fade in', kind: 'enter' },
    { id: 'rise', label: 'Rise', kind: 'enter' },
    { id: 'slide_in', label: 'Slide in', kind: 'enter', directional: true },
    { id: 'zoom_in', label: 'Zoom in', kind: 'enter' },
    { id: 'wipe', label: 'Wipe', kind: 'enter', directional: true },
    { id: 'draw', label: 'Draw line', kind: 'enter' },
    { id: 'fade_out', label: 'Fade out', kind: 'exit' },
    { id: 'slide_out', label: 'Slide out', kind: 'exit', directional: true },
    { id: 'zoom_out', label: 'Zoom out', kind: 'exit' },
    { id: 'pulse', label: 'Pulse', kind: 'emphasis' },
    { id: 'highlight', label: 'Highlight', kind: 'state', flag: 'highlight', value: true },
    { id: 'unhighlight', label: 'Remove highlight', kind: 'state', flag: 'highlight', value: false },
    { id: 'dim', label: 'Dim', kind: 'state', flag: 'dim', value: true },
    { id: 'undim', label: 'Restore', kind: 'state', flag: 'dim', value: false },
    // Asks a visualization for something (`action.command`): a roof that is built layer by layer, a view it turns to.
    { id: 'visual', label: 'Move the 3D view', kind: 'command' }
  ];
  const EFFECT = Object.fromEntries(EFFECTS.map((effect) => [effect.id, effect]));
  const DIRECTIONS = ['left', 'right', 'up', 'down'];
  const DEFAULT_MS = 500;
  const EASING = 'cubic-bezier(.22,.8,.26,1)';

  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const ms = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.min(Number(value), 10000) : fallback);

  /** A page's steps with unknown effects and empty steps dropped. */
  function pageSteps(page) {
    return arr(obj(page).steps).map((step) => ({
      id: String(obj(step).id || ''),
      name: String(obj(step).name || ''),
      auto: obj(step).auto === true,
      actions: arr(obj(step).actions).filter((action) => obj(action).node && EFFECT[obj(action).effect])
    })).filter((step) => step.actions.length);
  }

  function pageTransition(page) {
    const transition = obj(obj(page).transition);
    const type = TRANSITIONS.some((entry) => entry.id === transition.type) ? transition.type : 'none';
    return {
      type,
      duration_ms: ms(transition.duration_ms, type === 'morph' ? 700 : DEFAULT_MS),
      easing: typeof transition.easing === 'string' && transition.easing ? transition.easing : EASING,
      direction: DIRECTIONS.includes(transition.direction) ? transition.direction : 'left'
    };
  }

  /**
   * What each animated node looks like after `stepCount` steps of a page:
   * { [nodeId]: { visible, highlight, dim, command? } }. Pure — the editor uses it to
   * preview a step and the player to jump to one without playing the rest.
   */
  function stateAtStep(page, stepCount) {
    const steps = pageSteps(page);
    const state = {};
    const entry = (id) => (state[id] || (state[id] = { visible: true, highlight: false, dim: false, seen: false }));
    for (const step of steps) for (const action of step.actions) {
      const node = entry(action.node);
      if (!node.seen) { node.seen = true; if (EFFECT[action.effect].kind === 'enter') node.visible = false; }
    }
    steps.slice(0, clamp(stepCount, 0, steps.length)).forEach((step) => step.actions.forEach((action) => {
      const effect = EFFECT[action.effect];
      const node = entry(action.node);
      if (effect.kind === 'enter') node.visible = true;
      else if (effect.kind === 'exit') node.visible = false;
      else if (effect.kind === 'state') node[effect.flag] = effect.value;
      else if (effect.kind === 'command') node.command = obj(action.command);
    }));
    for (const id of Object.keys(state)) delete state[id].seen;
    return state;
  }

  const STYLE_ID = 'fmdp-styles';
  const CSS = `
.fmdp{position:relative;width:100%;height:100%;min-height:200px;background:#0b0d12;transition:background-color .45s ease;-webkit-tap-highlight-color:transparent;overflow:hidden;user-select:none;-webkit-user-select:none;touch-action:pan-y;outline:none;font-family:var(--fm-body-font,Inter,system-ui,sans-serif)}
/* A slide is paper: the page's dark colors stay off it, unless its own theme sets them. */
.fmdp .fmdoc-root{color-scheme:light;--fm-bg:#f0f2f5;--fm-surface:#fff;--fm-surface-2:#f8fafc;--fm-surface-3:#f2f4f7;--fm-elevated:#fff;--fm-text:#101828;--fm-text-2:#344054;--fm-text-3:#667085;--fm-text-4:#98a2b3;--fm-border:#e4e7ec;--fm-border-strong:#d0d5dd;--fm-hover:rgba(16,24,40,.05);--fm-pressed:rgba(16,24,40,.08);--fm-success:#067647;--fm-success-soft:#ecfdf3;--fm-success-line:#abefc6;--fm-warning:#b54708;--fm-warning-soft:#fffaeb;--fm-warning-line:#fedf89;--fm-danger:#b42318;--fm-danger-soft:#fef3f2;--fm-danger-line:#fecdca;--fm-info:#175cd3;--fm-info-soft:#eff8ff;--fm-info-line:#b2ddff}
.fmdp-stage{position:absolute;left:0;top:0;overflow:hidden;transform-origin:0 0}
.fmdp-slide{position:absolute;inset:0;overflow:hidden;contain:layout paint style;touch-action:pan-y}
.fmdp[data-zoomed],.fmdp[data-zoomed] .fmdp-slide{touch-action:none}
.fmdp-slide:not([data-on]){visibility:hidden;pointer-events:none}
.fmdp-slide[data-far]{content-visibility:hidden}
.fmdp[data-column] .fmdp-slide{overflow:hidden auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;scrollbar-width:none}
.fmdp[data-column] .fmdp-slide::-webkit-scrollbar{display:none}
.fmdp-stage .fmdoc-root{position:absolute;left:0;top:0}
.fmdp[data-column] .fmdp-stage .fmdoc-root,.fmdp[data-column] .fmdp-stage .fmdoc-page,.fmdp-box[data-column] .fmdoc-root,.fmdp-box[data-column] .fmdoc-page{position:relative!important}
.fmdp[data-column] .fmdoc-page [data-part-empty],.fmdp[data-column] .fmdoc-page [data-part-bare],.fmdp[data-column] .fmdoc-page [data-fmdp-off],.fmdp-box[data-column] [data-fmdp-hidden]{display:none!important}
:is(.fmdp,.fmdp-box)[data-column] [data-bare-card]{height:calc(var(--bare-of) - var(--bare))!important}
:is(.fmdp,.fmdp-box)[data-column] [data-bare-card]>*{margin-top:calc(-1*var(--bare))!important}
.fmdp [data-fmdp-wait]{opacity:0}
.fmdp [data-fmdp-cue]{transition:opacity .3s ease}
.fmdp [data-fmdp-cue=later]{opacity:.32}
.fmdp-stage .fmdoc-scale{position:relative}
.fmdp-stage .fmdoc-page{position:absolute!important;left:0;top:0;margin:0!important;box-shadow:none!important}
.fmdp-stage [data-fmdp-hidden]:not([data-fmdp-going]),.fmdp-box [data-fmdp-hidden]{visibility:hidden!important;pointer-events:none!important}
.fmdp-stage [data-fmdp-dim]{opacity:.22;transition:opacity .45s ease}
.fmdp-stage [data-fmdp-highlight]{filter:drop-shadow(0 0 10px var(--fm-primary,#2563eb)) drop-shadow(0 0 2px var(--fm-primary,#2563eb));transition:filter .45s ease}
.fmdp-top{position:absolute;left:50%;top:0;transform:translate(-50%,-110%);display:flex;align-items:center;gap:2px;padding:5px 7px;border-radius:0 0 14px 14px;background:rgba(17,20,28,.92);color:#fff;z-index:30;transition:transform .22s ease,visibility 0s .22s;visibility:hidden}
.fmdp[data-controls=on] .fmdp-top{transform:translate(-50%,0);visibility:visible;transition:transform .22s ease;box-shadow:0 8px 30px rgba(0,0,0,.35)}
.fmdp-edge{position:absolute;left:0;right:0;top:0;height:14px;z-index:19}
.fmdp-btn{border:0;background:transparent;color:#e7eaf0;min-width:38px;height:38px;padding:0 9px;border-radius:10px;font:inherit;font-size:12.5px;font-weight:600;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap}
.fmdp-btn:hover,.fmdp-btn[aria-expanded=true]{background:rgba(255,255,255,.14);color:#fff}
.fmdp-btn[aria-pressed=true]{background:#fff;color:#10131a}
.fmdp-btn:disabled{opacity:.35;cursor:default;background:transparent}
.fmdp-btn:focus-visible,.fmdp-seg:focus-visible,.fmdp-x:focus-visible{outline:2.5px solid #fff;outline-offset:-2px}
.fmdp-btn svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.fmdp-count{color:#c3c9d5;min-width:64px;font-variant-numeric:tabular-nums}
.fmdp-sep{width:1px;height:18px;background:rgba(255,255,255,.16);margin:0 3px}
.fmdp-bottom{position:absolute;left:0;right:0;bottom:0;display:flex;gap:4px;padding:14px 18px 10px;z-index:18;opacity:0;transition:opacity .2s ease;background:linear-gradient(to top,rgba(0,0,0,.5),transparent);pointer-events:none}
.fmdp-bottom>*{pointer-events:auto}
.fmdp[data-near-bottom] .fmdp-bottom,.fmdp[data-controls=on] .fmdp-bottom,.fmdp-bottom:focus-within{opacity:1}
.fmdp-seg{position:relative;flex:1 1 0;min-width:6px;height:18px;display:flex;align-items:center;gap:2px;border:0;padding:0;background:transparent;cursor:pointer}
.fmdp-seg i{flex:1 1 0;height:4px;border-radius:3px;background:rgba(255,255,255,.38);transition:background .2s ease,height .15s ease}
.fmdp-seg:hover i{height:7px}
.fmdp-seg i[data-done]{background:rgba(255,255,255,.8)}
.fmdp-seg i[data-now]{background:var(--fm-primary,#fff);height:7px}
.fmdp-tip{position:absolute;bottom:22px;left:50%;transform:translateX(-50%);white-space:nowrap;background:rgba(17,20,28,.92);color:#fff;font-size:11.5px;font-weight:600;line-height:1;padding:6px 8px;border-radius:7px;pointer-events:none;opacity:0;transition:opacity .12s ease}
.fmdp-seg:hover .fmdp-tip,.fmdp-seg:focus-visible .fmdp-tip{opacity:1}
.fmdp-seg:first-child .fmdp-tip{left:0;transform:none}
.fmdp-seg:last-child .fmdp-tip{left:auto;right:0;transform:none}
/* held upright: Next is where the thumb is */
.fmdp-thumb{position:absolute;left:0;right:0;bottom:0;z-index:30;display:none;align-items:center;gap:6px;padding:8px 12px calc(8px + env(safe-area-inset-bottom,0px));background:rgba(17,20,28,.94);color:#fff}
.fmdp[data-column] .fmdp-thumb{display:flex}
.fmdp[data-column] .fmdp-bottom,.fmdp[data-column] .fmdp-edge,.fmdp[data-column] .fmdp-top,.fmdp[data-kiosk] .fmdp-edge,.fmdp[data-kiosk] .fmdp-top{display:none}
.fmdp-thumb .fmdp-btn{height:48px;min-width:48px;font-size:14px}
.fmdp-thumb .fmdp-go{flex:0 1 46%;min-width:128px;margin-left:auto;background:var(--fm-primary,#2563eb);color:var(--on-primary,#fff);font-size:15.5px;font-weight:700;border-radius:13px}
.fmdp-thumb .fmdp-go:hover{background:var(--fm-primary,#2563eb);filter:brightness(1.08)}
.fmdp-thumb .fmdp-go[disabled]{visibility:hidden}
.fmdp-line{position:absolute;left:0;top:0;height:3px;background:var(--fm-primary,#fff);transition:width .3s ease;border-radius:0 2px 2px 0}
/* a showroom: large, and nothing that leads out */
.fmdp-way{position:absolute;bottom:26px;z-index:22;width:74px;height:74px;display:none;place-items:center;border:0;border-radius:50%;background:rgba(17,20,28,.62);color:#fff;cursor:pointer;transition:opacity .2s,transform .15s}
.fmdp[data-kiosk]:not([data-column]) .fmdp-way{display:grid}
.fmdp-way:active{transform:scale(.94)}
.fmdp-way[data-fmdp=back]{left:26px}.fmdp-way[data-fmdp=next]{right:26px}
.fmdp-way[disabled]{opacity:0;pointer-events:none}
.fmdp-way svg{width:32px;height:32px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.fmdp-asof{position:absolute;left:14px;top:14px;z-index:21;padding:8px 12px;border-radius:999px;background:#fff7e6;color:#7a4b00;font-size:12px;font-weight:700;line-height:1;box-shadow:0 3px 12px rgba(0,0,0,.18)}
.fmdp-asof[hidden]{display:none}
.fmdp-live{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.fmdp-linked{position:absolute;inset:0;z-index:60;background:#0b0d12}
/* pop-ups: pages of their own size, over the slide */
.fmdp-pop{position:absolute;inset:0;z-index:24}
.fmdp-scrim{position:absolute;inset:0;background:rgba(8,10,15,.55)}
.fmdp-box{position:absolute;overflow:hidden;background:#fff;box-shadow:0 24px 80px rgba(0,0,0,.42);will-change:transform,opacity}
.fmdp-scroll{position:absolute;inset:0;overflow:hidden}
.fmdp-box[data-column] .fmdp-scroll{overflow:hidden auto;overscroll-behavior:contain}
.fmdp-box .fmdoc-root{position:absolute;left:0;top:0}
.fmdp-box .fmdoc-scale{position:relative}
.fmdp-box .fmdoc-page{position:absolute!important;left:0;top:0;margin:0!important;box-shadow:none!important}
.fmdp-x{position:absolute;right:10px;top:10px;z-index:3;width:44px;height:44px;display:grid;place-items:center;border:0;border-radius:50%;background:rgba(17,20,28,.62);color:#fff;cursor:pointer}
.fmdp-x:hover{background:rgba(17,20,28,.85)}
.fmdp-x svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:2.4;stroke-linecap:round}
@media (prefers-reduced-motion:reduce){.fmdp-top,.fmdp-bottom,.fmdp-seg i,.fmdp,.fmdp-line{transition:none}}
`;
  function ensureStyles() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  const ICON = {
    back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
    full: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
    draw: '<svg viewBox="0 0 24 24"><path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z"/><path d="M14 7l3 3"/></svg>',
    more: '<svg viewBox="0 0 24 24"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.4"/></svg>',
    restart: '<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 3-6.2"/><path d="M4 4v5h5"/></svg>',
    close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };

  const offset = (direction, distance) => ({
    left: [distance, 0], right: [-distance, 0], up: [0, distance], down: [0, -distance]
  }[DIRECTIONS.includes(direction) ? direction : 'left']);

  const t = (key, fallback, vars) => {
    let value = root.PlatformLanguage?.text?.('doc-present', key, fallback, vars) ?? fallback;
    for (const [name, replacement] of Object.entries(vars || {})) value = String(value).split(`{${name}}`).join(String(replacement));
    return value;
  };
  /** The presenter's tools and the slide menu, when they are first needed. */
  const script = typeof document !== 'undefined' ? document.currentScript?.src || '' : '';
  let toolsFile = null;
  function loadTools() {
    if (root.FMPresentTools) return Promise.resolve(root.FMPresentTools);
    if (!toolsFile) toolsFile = new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      const at = script ? new URL(script) : null;
      tag.src = at ? new URL('firstmate-present-tools.js' + at.search, at).href : '/libraries/doc-present/firstmate-present-tools.js';
      tag.onload = () => (root.FMPresentTools ? resolve(root.FMPresentTools) : reject(new Error('tools')));
      tag.onerror = () => { toolsFile = null; tag.remove(); reject(new Error('tools')); };
      document.head.appendChild(tag);
    });
    return toolsFile;
  }

  function mount(container, options) {
    if (typeof document === 'undefined') throw new Error('FMDocPresent.mount requires a DOM');
    const renderer = root.FMDocRenderer;
    const model = root.FMDocModel;
    if (!renderer || !model) throw new Error('FMDocPresent needs FMDocModel and FMDocRenderer');
    ensureStyles();
    let opts = Object.assign({}, options || {});
    const taps = root.FMPresentActions || null;
    /**
     * The slides that are shown: pop-ups are pages too, drawn only when something opens them, and a slide can be kept
     * back (`page.hidden`, `opts.keptBack`). With nothing left to show, everything is.
     */
    let listed = null;
    let keptBack = new Set(arr(opts.keptBack).map(String));
    const every = () => { const full = obj(opts.document); return taps ? taps.slides(full) : arr(full.pages); };
    function pages() {
      const full = obj(opts.document);
      if (listed && listed.full === full && listed.kept === keptBack) return listed.pages;
      const all = every(), open = all.filter((page) => page.hidden !== true && !keptBack.has(String(page.id)));
      listed = { full, kept: keptBack, pages: open.length ? open : all };
      return listed.pages;
    }
    const doc = () => obj(opts.document);
    const reduced = () => opts.reducedMotion === true || (opts.reducedMotion !== false && !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    const time = (value, fallback) => (reduced() ? 0 : ms(value, fallback));

    const el = document.createElement('div');
    el.className = 'fmdp';
    el.tabIndex = 0;
    el.dataset.fmEscape = ''; // Esc is the player's: the window it is in does not close
    el.setAttribute('role', 'region');
    el.setAttribute('aria-roledescription', t('region', 'presentation'));
    const stage = document.createElement('div');
    stage.className = 'fmdp-stage';
    /** Says which slide came up, for whoever cannot see it. */
    const spoken = document.createElement('div');
    spoken.className = 'fmdp-live';
    spoken.setAttribute('aria-live', 'polite');
    el.append(stage, spoken);
    container.appendChild(el);

    const kiosk = opts.kiosk ? Object.assign({ idle_s: 60, slide_s: 9 }, obj(opts.kiosk)) : null;
    const presenter = opts.presenter && !kiosk ? obj(opts.presenter === true ? {} : opts.presenter) : null;
    if (kiosk) el.setAttribute('data-kiosk', '');

    let destroyed = false;
    const asked = obj(opts.start).page;
    let pageIndex = clamp(typeof asked === 'string' ? Math.max(0, pages().findIndex((page) => page.id === asked)) : Number(asked) || 0, 0, Math.max(0, pages().length - 1));
    let stepIndex = Math.max(0, Number(obj(opts.start).step) || 0);
    let running = [];
    let hideControls = null;
    let autoTimer = null;
    let liveState = obj(obj(opts.live).state);
    let actions = new Map();
    let popup = null;
    let tools = null;
    let linked = null;
    /** What was shown or hidden by a tap, until the slide is left: node id -> visible. */
    let tapped = new Map();
    /** Elements that wait for a tap (`props.hidden`). */
    let waiting = new Set();

    // ------------------------------------------------------------- layout
    const paperPx = () => {
      const paper = model.paperDimensions(doc());
      return { w: paper.w_pt * renderer.PT_TO_PX, h: paper.h_pt * renderer.PT_TO_PX };
    };
    /**
     * How slides are laid out here: as they were made, as large as they fit, or (held upright) as one column as wide as
     * the screen. A tablet's column is a phone's, drawn larger: it is read from further away.
     */
    function layoutNow() {
      const W = el.clientWidth, H = el.clientHeight, paper = paperPx();
      const upright = opts.layout === 'column' || (opts.layout !== 'slide' && paper.w > paper.h && H > W * 1.05 && W <= 1100);
      if (upright && typeof renderer.render === 'function' && model.slidePhonePlan) {
        const width = W <= 600 ? W : clamp(W / 1.55, 440, 640), zoom = W / width;
        return { column: true, key: `c${W}x${H}`, width, zoom, minHeight: Math.max(120, (H - thumbHeight()) / zoom), w: W, h: H - thumbHeight(), left: 0, top: 0 };
      }
      const scale = Math.max(0.05, Math.min(W / paper.w, H / paper.h));
      return { column: false, key: `s${scale.toFixed(5)}`, scale, w: paper.w * scale, h: paper.h * scale, left: (W - paper.w * scale) / 2, top: (H - paper.h * scale) / 2 };
    }
    const thumbHeight = () => (controls ? thumb.offsetHeight || 64 : 0);
    let layout = { column: false, key: '', scale: 1, w: 0, h: 0 };
    const column = () => layout.column;
    function fit() {
      if (destroyed || !el.clientWidth) return;
      const before = layout.column;
      const upright = opts.layout === 'column' || (opts.layout !== 'slide' && el.clientHeight > el.clientWidth * 1.05 && el.clientWidth <= 1100);
      el.toggleAttribute('data-column', upright && paperPx().w > paperPx().h);
      layout.column = el.hasAttribute('data-column');
      buildControls();
      layout = layoutNow();
      el.toggleAttribute('data-column', layout.column);
      Object.assign(stage.style, { width: `${layout.w}px`, height: `${layout.h}px`, left: `${layout.left}px`, top: `${layout.top}px` });
      if (before !== layout.column) {
        // Turned: everything on the slide was there in the column, so it is there on the slide.
        stop();
        stepIndex = layout.column ? 0 : (before ? pageSteps(pages()[pageIndex]).length : stepIndex);
        slides.forEach((slide) => { slide.seen = true; applyState(slide, slide === slideOf(pageIndex) ? stepIndex : 0); });
        renderControls();
      }
      arrange();
      placePopup();
      tools?.moved();
    }
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit()) : null;
    resize?.observe(el);

    // ------------------------------------------------------------- slides
    /** One entry a slide that has been drawn: { id, page, sig, host, handle, parts, placed, done, laid }. */
    const slides = new Map();
    const slideOf = (index) => slides.get(String(obj(pages()[index]).id)) || null;
    const nodeEl = (host, id) => host?.querySelector(`[data-node-id="${CSS_ESCAPE(id)}"]`) || null;
    const pageElOf = (slide) => slide?.host.querySelector('.fmdoc-page') || null;

    /** What a slide is drawn from: it is drawn again only when some of it is different. */
    function signature(page) {
      const full = doc(), own = {};
      model.walkNodes({ pages: [page] }, (node) => { const data = obj(opts.widgetData)[node.id]; if (data !== undefined) own[node.id] = data; });
      return JSON.stringify([page.children, page.style, page.layout, page.master_ref, page.role, page.popup, full.styles, full.settings, full.assemblies, own]);
    }
    const renderOptions = () => ({
        document: doc(), theme: opts.theme, themeContext: opts.themeContext, widgetData: opts.widgetData,
        widgetContext: opts.widgetContext, widgetRegistry: opts.widgetRegistry, mediaUrl: opts.mediaUrl, orgId: opts.orgId,
        capabilities: opts.capabilities, mode: 'interactive', scale: 1
    });
    let drawn = 0; // a new theme or a new set of options draws everything again
    function draw(page) {
      const id = String(page.id), had = slides.get(id), sig = drawn + signature(page);
      if (had && had.sig === sig) { had.page = page; return had; }
      const host = document.createElement('div');
      host.className = 'fmdp-slide';
      host.dataset.slide = id;
      host.setAttribute('role', 'group');
      host.setAttribute('aria-roledescription', t('slide', 'slide'));
      host.setAttribute('aria-label', String(page.name || ''));
      stage.appendChild(host);
      const slide = { id, page, sig, host, handle: null, parts: null, placed: false, done: null, laid: '', seen: false, asked: new Map() };
      slide.up = new Promise((resolve) => {
        const own = Object.assign({}, doc(), { pages: [page] });
        slide.handle = renderer.render(host, Object.assign(renderOptions(), { document: own, pageAt: { index: Math.max(0, pages().indexOf(page)), total: pages().length }, onPlaced: () => {
          if (destroyed || slide.gone) { resolve(slide); return; }
          slide.placed = true;
          wireSlide(slide);
          // The one it replaces goes only now, so nothing blinks.
          if (had) { if (had.host.hasAttribute('data-on')) { host.setAttribute('data-on', ''); pageElOf(slide)?.setAttribute('data-fmdp-on', ''); host.scrollTop = had.host.scrollTop; if (shown === had) shown = slide; } drop(had); }
          resolve(slide);
        } }));
      });
      slide.done = Promise.resolve(slide.handle.ready?.()).then(() => slide.up).then(() => {
        if (slide.gone || destroyed) return slide;
        // Pictures and fonts are in: what is measured from them is measured again.
        if (slide.laid) { slide.laid = ''; if (slide === shown || leaving.has(slide)) lay(slide); else void layAhead(); }
        return slide;
      });
      slides.set(id, slide);
      if (had) had.replaced = true;
      return slide;
    }
    function drop(slide) {
      if (slide.gone) return;
      slide.gone = true;
      slide.parts?.destroy();
      try { slide.handle?.destroy(); } catch (e) { /* renderer already gone */ }
      slide.host.remove();
      if (slides.get(slide.id) === slide) slides.delete(slide.id);
    }
    /** Lays a drawn slide out for this screen, once per size. It has to be on the page (not far) to be measured. */
    function lay(slide, ahead = false) {
      if (!slide.placed || slide.gone || !layout.key) return;
      if (slide.laid !== layout.key) {
        measure(slide);
        slide.dressed = false;
        if (ahead) return; // its live parts come in a turn of their own
      }
      if (slide.dressed) return;
      slide.dressed = true;
      if (slide.parts) slide.parts.update({});
      else if (root.FMDocParts && opts.live) slide.parts = attachParts(slide.host, doc(), slide);
      closeGaps(slide);
      slide.host.querySelectorAll('[data-fmdp-commands]').forEach((node) => node.dispatchEvent(new CustomEvent('fmdp:state', { detail: liveState })));
      tools?.laid(slide);
    }
    /** In a column, a choice without a photo has no room kept for one: its card is that much shorter. */
    function closeGaps(slide) {
      const px = (value) => parseFloat(value) * (/pt$/.test(value) ? 96 / 72 : 1) || 0;
      slide.host.querySelectorAll('[data-bare-card]').forEach((card) => card.removeAttribute('data-bare-card'));
      if (layout.column) slide.host.querySelectorAll('[data-part-bare]').forEach((photo) => {
        const card = photo.parentElement, tall = px(photo.style.height), whole = px(card.style.height);
        if (px(photo.style.top) > 2 || px(photo.style.width) < px(card.style.width) * 0.9 || whole <= tall) return; // beside the words, or not on top
        card.style.setProperty('--bare', `${tall}px`);
        card.style.setProperty('--bare-of', `${whole}px`);
        card.setAttribute('data-bare-card', '');
      });
    }
    function measure(slide) {
      const wasColumn = slide.column;
      slide.laid = layout.key;
      slide.column = !!layout.column;
      if (layout.column) { slide.handle.setScale(1); slide.handle.layoutSlides?.({ width: layout.width, minHeight: layout.minHeight, zoom: layout.zoom, stay: storyOf(slide).stay }); }
      else {
        if (wasColumn) slide.handle.layoutSlides?.(null);
        slide.handle.setScale(layout.scale);
        const rootEl = slide.host.querySelector('.fmdoc-root');
        if (rootEl) { rootEl.style.width = `${layout.w}px`; rootEl.style.height = `${layout.h}px`; }
        slide.host.scrollTop = 0;
      }
    }
    const whenIdle = () => new Promise((resolve) => { if (root.requestIdleCallback) root.requestIdleCallback(resolve, { timeout: 400 }); else setTimeout(resolve, 16); });
    /** Laid out while nothing else goes on and nothing moves, one slide at a time: a turn never waits for it. */
    let laying = false;
    async function layAhead() {
      if (laying) return;
      laying = true;
      const next = () => {
        const beside = [pageIndex, neighbor(pageIndex, 1), neighbor(pageIndex, -1)].map(slideOf);
        return [...beside, ...pages().map((page, index) => slideOf(index))].find((slide) => slide?.placed && !slide.gone && (slide.laid !== layout.key || !slide.dressed || (beside.includes(slide) && slide.host.hasAttribute('data-far'))));
      };
      try {
        while (!destroyed && layout.key && next()) {
          await whenIdle();
          if (running.length || leaving.size) { await new Promise((resolve) => setTimeout(resolve, 120)); continue; }
          const slide = next();
          if (destroyed || !slide) return;
          if (slide.laid !== layout.key || !slide.dressed) { lay(slide, true); if (slide.dressed) around(slide); }
          else slide.host.removeAttribute('data-far');
        }
      } finally { laying = false; }
    }
    /** The slide that is shown and the ones beside it are ready to be drawn; the rest cost nothing. */
    const leaving = new Set();
    function arrange() {
      const near = new Set([pageIndex, neighbor(pageIndex, 1), neighbor(pageIndex, -1)].map(slideOf).filter(Boolean));
      leaving.forEach((slide) => near.add(slide));
      slides.forEach((slide) => {
        const on = slide === shown;
        // One that comes near is made ready by layAhead, when nothing moves; the finger and a turn do not wait for it.
        const far = slide.host.hasAttribute('data-far');
        if (on || leaving.has(slide)) { if (far) slide.host.removeAttribute('data-far'); }
        else if (!far && (!near.has(slide) || !slide.laid)) slide.host.setAttribute('data-far', '');
        if (on || leaving.has(slide)) lay(slide);
        if (slide.host.inert === on) slide.host.inert = !on;
      });
      void layAhead();
    }
    /** Draws the slide to show, then the ones beside it, then the others when nothing else is going on. */
    let round = 0;
    function drawAll() {
      const mine = ++round;
      const list = pages(), first = list[pageIndex];
      if (!first) return Promise.resolve();
      const wanted = new Set(list.map((page) => String(page.id)));
      slides.forEach((slide) => { if (!wanted.has(slide.id)) drop(slide); });
      const now = draw(first);
      const order = [neighbor(pageIndex, 1), neighbor(pageIndex, -1), ...list.keys()].filter((index, at, all) => index !== pageIndex && list[index] && all.indexOf(index) === at);
      firstUp = now.up.then(() => {
        if (mine !== round || destroyed) return;
        // The player's own buttons are in the color the slides are drawn with.
        const themed = now.host.querySelector('.fmdoc-root'), brand = themed && getComputedStyle(themed).getPropertyValue('--fm-primary').trim();
        if (brand) {
          el.style.setProperty('--fm-primary', brand);
          el.style.setProperty('--on-primary', model.readableOn?.(brand) || '#ffffff');
        }
        fit();
        applyState(now, stepIndex);
        if (!shown || shown.gone || shown !== now) show(pageIndex);
        arrange();
        renderControls();
      });
      return firstUp.then(async () => {
        const rest = [now.done];
        for (const index of order) {
          if (mine !== round || destroyed) return;
          const page = list[index];
          if (!slides.has(String(page.id)) || slides.get(String(page.id)).sig !== drawn + signature(page)) { await whenIdle(); if (mine !== round || destroyed) return; }
          const slide = draw(page);
          rest.push(slide.done);
          await slide.up;
          if (mine !== round || destroyed) return;
          applyState(slide, 0);
          arrange();
        }
        await Promise.all(rest);
      });
    }
    let firstUp = Promise.resolve();

    function stop() {
      clearTimeout(autoTimer);
      running.forEach((animation) => { try { animation.finish(); } catch (e) { /* already done */ } });
      running = [];
    }
    function play(target, keyframes, timing) {
      if (!target?.animate || !timing.duration) return null;
      const animation = target.animate(keyframes, { easing: EASING, fill: 'backwards', ...timing });
      running.push(animation);
      animation.finished.catch(() => {}).then(() => { running = running.filter((entry) => entry !== animation); });
      return animation;
    }

    /** Put one slide's nodes in the state they have after `count` steps. In a column everything it ends with is there. */
    function applyState(slide, count) {
      if (!slide?.placed) return;
      const host = slide.host, whole = column();
      const state = stateAtStep(slide.page, whole ? Infinity : count);
      const told = whole && storyOf(slide).steps.length ? stateAtStep(slide.page, slide.reached || 1) : state;
      host.querySelectorAll('[data-fmdp-hidden],[data-fmdp-off],[data-fmdp-dim],[data-fmdp-highlight],[data-fmdp-wait]').forEach((node) => {
        ['data-fmdp-hidden', 'data-fmdp-off', 'data-fmdp-dim', 'data-fmdp-highlight', 'data-fmdp-wait'].forEach((name) => node.removeAttribute(name));
      });
      for (const [id, value] of Object.entries(state)) {
        const node = nodeEl(host, id);
        if (!node) continue;
        node.toggleAttribute('data-fmdp-hidden', !value.visible);
        node.toggleAttribute('data-fmdp-off', whole && !value.visible);
        node.toggleAttribute('data-fmdp-dim', !whole && value.dim);
        node.toggleAttribute('data-fmdp-highlight', !whole && value.highlight);
        // Going back over the first command puts it as it was.
        order(slide, node, id, obj(told[id]).command);
      }
      // What waits for a tap takes no room until it is asked for.
      const hide = (node, on) => { node?.toggleAttribute('data-fmdp-hidden', on); node?.toggleAttribute('data-fmdp-off', on); };
      waiting.forEach((id) => { if (!tapped.has(id)) hide(nodeEl(host, id), true); });
      tapped.forEach((visible, id) => hide(nodeEl(host, id), !visible));
    }
    function order(slide, node, id, command) {
      const ask = command || (slide.asked.has(id) ? { do: 'reset' } : null), key = JSON.stringify(command || null);
      if (!ask || slide.asked.get(id) === key) return;
      command ? slide.asked.set(id, key) : slide.asked.delete(id);
      (node.querySelector('[data-fmdp-commands]') || node).dispatchEvent(new CustomEvent('fmdp:command', { detail: ask }));
    }
    /**
     * A slide that tells its 3D view something at each step (a roof opened layer by layer). In a column the view stays at
     * the top (`stay`) while the words pass under it, and each step's words tell it when they are reached.
     */
    function storyOf(slide) {
      if (slide.story) return slide.story;
      const steps = pageSteps(slide.page), told = steps.filter((step) => step.actions.some((action) => action.effect === 'visual'));
      const stay = Array.from(new Set(told.flatMap((step) => step.actions.filter((action) => action.effect === 'visual').map((action) => action.node))));
      const cues = steps.map((step) => step.actions.find((action) => EFFECT[action.effect].kind === 'enter')?.node || '');
      return (slide.story = told.length > 1 && stay.length === 1 && cues.filter(Boolean).length > 1 ? { steps, stay, cues } : { steps: [], stay: [], cues: [] });
    }
    let unfollow = null;
    function follow(slide) {
      unfollow?.(); unfollow = null;
      const { steps, stay, cues } = storyOf(slide), host = slide.host;
      if (!steps.length) return;
      if (!column()) { host.querySelectorAll('[data-fmdp-cue]').forEach((node) => node.removeAttribute('data-fmdp-cue')); return; }
      const view = nodeEl(host, stay[0]), nodes = cues.map((id) => (id ? nodeEl(host, id) : null));
      if (!view) return;
      const reach = (count) => {
        nodes.forEach((node, index) => { const say = index < count ? 'now' : 'later'; if (node && node.getAttribute('data-fmdp-cue') !== say) node.setAttribute('data-fmdp-cue', say); });
        if (slide.reached === count) return;
        slide.reached = count;
        order(slide, view, stay[0], obj(stateAtStep(slide.page, count)[stay[0]]).command);
      };
      let frame = 0, timer = 0;
      const look = () => {
        frame = 0;
        const room = host.scrollHeight - host.clientHeight, box = host.getBoundingClientRect(), under = Math.max(box.top, Math.min(box.bottom, view.getBoundingClientRect().bottom));
        // The line that is being read moves down with the slide, so the last words are reached at its end.
        const line = under + (box.bottom - under) * (0.3 + 0.7 * clamp(host.scrollTop / Math.max(1, room), 0, 1));
        let count = 1;
        nodes.forEach((node, index) => { if (node && node.getBoundingClientRect().top <= line) count = Math.max(count, index + 1); });
        reach(host.scrollTop >= room - 2 ? steps.length : count);
      };
      const start = () => {
        if (host.scrollHeight - host.clientHeight > 24) { look(); host.addEventListener('scroll', later, { passive: true }); return; }
        // It all fits: the steps go by themselves.
        reach(slide.reached || 1);
        const go = () => { if (slide.reached < steps.length) { reach(slide.reached + 1); timer = setTimeout(go, 1800); } };
        timer = setTimeout(go, 1800);
      };
      const later = () => { frame ||= requestAnimationFrame(look); };
      frame = requestAnimationFrame(() => { frame = 0; start(); });
      unfollow = () => { cancelAnimationFrame(frame); clearTimeout(timer); host.removeEventListener('scroll', later); };
    }
    /** In a column, what steps would bring in comes in as it is reached. */
    let reveals = null;
    function reveal(slide) {
      reveals?.disconnect(); reveals = null;
      if (!column() || slide.seen || reduced() || typeof IntersectionObserver !== 'function') { slide.seen = true; return; }
      slide.seen = true;
      const nodes = Array.from(new Set(pageSteps(slide.page).flatMap((step) => step.actions).filter((action) => EFFECT[action.effect].kind === 'enter' && !storyOf(slide).cues.includes(action.node)).map((action) => nodeEl(slide.host, action.node)))).filter((node) => node && !node.hasAttribute('data-fmdp-hidden'));
      if (!nodes.length) return;
      nodes.forEach((node) => node.setAttribute('data-fmdp-wait', ''));
      reveals = new IntersectionObserver((entries) => {
        entries.filter((entry) => entry.isIntersecting).forEach(({ target }, index) => {
          reveals?.unobserve(target);
          target.removeAttribute('data-fmdp-wait');
          play(target, [{ opacity: 0, translate: '0 18px' }, { opacity: 1, translate: '0 0' }], { duration: 420, delay: 120 + index * 90 });
        });
      }, { root: slide.host, rootMargin: '0px 0px -6% 0px' });
      nodes.forEach((node) => reveals.observe(node));
    }
    /** Tells what is on a page that it can be seen now, or no longer: a 3D view draws, a video stops. */
    const tell = (host, name) => host?.dispatchEvent(new CustomEvent(name));
    /** What happened, for the host to time and record (documents/modules/presentation-activity.ts). */
    const note = (type, data) => { try { opts.onActivity?.(Object.assign({ type, slide: obj(pages()[pageIndex]).id || '' }, data || {})); } catch (e) { /* host callback */ } };
    let shown = null;
    /** Where the screen is not the slide's shape, what is beside it is the slide's own color. */
    function surround(slide) {
      const page = slide.page, paper = model.paperDimensions(doc());
      const back = arr(page.children).find((node) => { const f = obj(node.frame); return (Number(f.x) || 0) <= 2 && (Number(f.y) || 0) <= 2 && Number(f.w) >= paper.w_pt - 4 && Number(f.h) >= paper.h_pt - 4 && ['shape', 'frame', 'image'].includes(node.type); });
      const target = back ? nodeEl(slide.host, back.id) : pageElOf(slide);
      if (!target) return '';
      const drawing = target.querySelector('svg path,svg rect,svg polygon'), style = getComputedStyle(target);
      const candidates = [drawing ? getComputedStyle(drawing).fill : '', style.backgroundColor, (/rgba?\([^)]*\)/.exec(style.backgroundImage) || [''])[0]];
      return candidates.find((color) => /^rgb/.test(color) && !/,\s*0\)$/.test(color)) || '';
    }
    /** Reading a colour makes the browser work out styles, so it is read once, when the slide is laid out. */
    const around = (slide) => (slide.around ||= surround(slide) || '#0b0d12');
    function show(index) {
      const slide = slideOf(index);
      if (!slide?.placed) return;
      if (shown !== slide) {
        // The keys stay with the player when what was touched goes with its slide.
        if (shown && !linked && shown.host.contains(document.activeElement)) el.focus({ preventScroll: true });
        if (shown && !shown.gone) { tell(pageElOf(shown), 'fmdp:hidden'); shown.host.removeAttribute('data-on'); pageElOf(shown)?.removeAttribute('data-fmdp-on'); }
        shown = slide;
        slide.host.removeAttribute('data-far');
        lay(slide);
        tell(pageElOf(slide), 'fmdp:shown');
      }
      slide.host.setAttribute('data-on', '');
      pageElOf(slide)?.setAttribute('data-fmdp-on', '');
      el.style.backgroundColor = around(slide);
      arrange();
      reveal(slide);
      follow(slide);
    }

    // ---------------------------------------------------------- animation
    function playAction(host, action) {
      const node = nodeEl(host, action.node);
      if (!node) return;
      const duration = time(action.duration_ms, DEFAULT_MS);
      const timing = { duration, delay: time(action.delay_ms, 0), ...(action.easing ? { easing: action.easing } : {}) };
      const distance = Math.max(40, Math.min(node.offsetWidth || 120, 220));
      const [dx, dy] = offset(action.direction, distance);
      const from = (transform) => [{ opacity: 0, transform }, { opacity: 1, transform: 'none' }];
      const to = (transform) => [{ opacity: 1, transform: 'none' }, { opacity: 0, transform }];
      const hideAfter = (animation) => {
        // The node stays visible while its exit plays, then hides.
        node.removeAttribute('data-fmdp-hidden');
        const done = () => node.setAttribute('data-fmdp-hidden', '');
        if (animation) animation.finished.then(done, done); else done();
      };
      switch (action.effect) {
        case 'fade_in': play(node, [{ opacity: 0 }, { opacity: 1 }], timing); break;
        case 'rise': play(node, from('translateY(26px)'), timing); break;
        case 'slide_in': play(node, from(`translate(${dx}px,${dy}px)`), timing); break;
        case 'zoom_in': play(node, from('scale(.86)'), timing); break;
        case 'wipe': {
          const inset = { left: 'inset(0 0 0 100%)', right: 'inset(0 100% 0 0)', up: 'inset(100% 0 0 0)', down: 'inset(0 0 100% 0)' }[DIRECTIONS.includes(action.direction) ? action.direction : 'right'];
          play(node, [{ clipPath: inset }, { clipPath: 'inset(0 0 0 0)' }], timing);
          break;
        }
        case 'draw': {
          // Lines and outlines draw along their path; anything else wipes in.
          const strokes = Array.from(node.querySelectorAll('svg path, svg line, svg polyline, svg polygon, svg rect, svg ellipse, svg circle')).filter((shape) => typeof shape.getTotalLength === 'function');
          if (!strokes.length) { play(node, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], timing); break; }
          strokes.forEach((shape) => {
            let length = 0;
            try { length = shape.getTotalLength(); } catch (e) { length = 0; }
            if (length) play(shape, [{ strokeDasharray: length, strokeDashoffset: length }, { strokeDasharray: length, strokeDashoffset: 0 }], timing);
          });
          play(node, [{ opacity: 0 }, { opacity: 1 }], { ...timing, duration: Math.min(120, duration) });
          break;
        }
        case 'fade_out': hideAfter(play(node, [{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: 'both' })); break;
        case 'slide_out': hideAfter(play(node, to(`translate(${-dx}px,${-dy}px)`), { ...timing, fill: 'both' })); break;
        case 'zoom_out': hideAfter(play(node, to('scale(.86)'), { ...timing, fill: 'both' })); break;
        case 'pulse': play(node, [{ transform: 'none' }, { transform: 'scale(1.06)' }, { transform: 'none' }], timing); break;
        default: break; // state effects are attributes with their own CSS transition
      }
    }

    const matchKey = (node) => String(obj(obj(node).props).morph_key || obj(node).name || '');
    /** Top-level nodes of a slide by match key (first wins). */
    function matchable(page) {
      const map = new Map();
      arr(obj(page).children).forEach((node) => {
        const key = matchKey(node);
        if (key && !map.has(key)) map.set(key, node.id);
      });
      return map;
    }

    function transitionTo(from, to, backwards) {
      const outgoing = shown, incoming = slideOf(to);
      if (!incoming) return;
      // Going back plays the slide we are leaving in reverse. In a column slides go by as pages under a thumb do.
      const own = pageTransition(backwards ? outgoing?.page : incoming.page);
      const transition = column() ? { type: 'push', duration_ms: 320, easing: EASING, direction: 'left' } : own;
      const duration = time(transition.duration_ms, DEFAULT_MS);
      if (!outgoing || outgoing.gone || outgoing === incoming || transition.type === 'none' || !duration) { show(to); return; }
      leaving.add(outgoing);
      show(to);
      const a = outgoing.host, b = incoming.host;
      a.setAttribute('data-on', ''); pageElOf(outgoing)?.setAttribute('data-fmdp-on', '');
      const done = () => {
        leaving.delete(outgoing);
        if (shown !== outgoing) { a.removeAttribute('data-on'); pageElOf(outgoing)?.removeAttribute('data-fmdp-on'); }
        a.style.zIndex = ''; b.style.zIndex = '';
        if (!destroyed) arrange();
      };
      const timing = { duration, easing: transition.easing, fill: 'both' };
      const finish = (animation) => { if (animation) animation.finished.then(() => { animation.cancel(); done(); }, done); else done(); };
      const passing = (animation) => animation?.finished.then(() => animation.cancel(), () => {});
      b.style.zIndex = '2';
      a.style.zIndex = '1';
      const [ux, uy] = offset(transition.direction, 1).map((value) => (backwards ? -value : value));
      if (transition.type === 'fade') {
        finish(play(b, [{ opacity: 0 }, { opacity: 1 }], timing));
      } else if (transition.type === 'zoom') {
        passing(play(a, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `scale(${backwards ? 0.92 : 1.08})` }], timing));
        finish(play(b, [{ opacity: 0, transform: `scale(${backwards ? 1.08 : 0.92})` }, { opacity: 1, transform: 'none' }], timing));
      } else if (transition.type === 'slide' || transition.type === 'push') {
        // Going back over a `slide`, the one that slid in slides out again, off the one that stayed under it.
        if (transition.type === 'slide' && backwards) { a.style.zIndex = '3'; finish(play(a, [{ transform: 'none' }, { transform: `translate(${-ux * 100}%,${-uy * 100}%)` }], timing)); return; }
        if (transition.type === 'push') passing(play(a, [{ transform: 'none' }, { transform: `translate(${-ux * 100}%,${-uy * 100}%)` }], timing));
        finish(play(b, [{ transform: `translate(${ux * 100}%,${uy * 100}%)` }, { transform: 'none' }], timing));
      } else if (transition.type === 'morph') {
        const before = matchable(outgoing.page);
        const after = matchable(incoming.page);
        const moved = new Set();
        let last = null;
        // Read every place first, then write: a slide of forty pieces is measured once.
        const pairs = [];
        after.forEach((id, key) => {
          const target = nodeEl(b, id);
          const source = before.has(key) ? nodeEl(a, before.get(key)) : null;
          if (!target || !source || target.hasAttribute('data-fmdp-hidden') || source.hasAttribute('data-fmdp-hidden')) return;
          const from = source.getBoundingClientRect(), to = target.getBoundingClientRect();
          if (!to.width || !to.height) return;
          pairs.push({ id, target, source, from, to, was: Number(getComputedStyle(source).opacity), is: Number(getComputedStyle(target).opacity) });
        });
        const scale = view.k || 1;
        pairs.forEach(({ id, target, source, from, to, was, is }) => {
          moved.add(id);
          source.style.visibility = 'hidden';
          const size = (layout.scale || 1) * scale;
          const animation = play(target, [
            { transformOrigin: '0 0', transform: `translate(${(from.left - to.left) / size}px,${(from.top - to.top) / size}px) scale(${from.width / to.width},${from.height / to.height})`, opacity: was },
            { transformOrigin: '0 0', transform: 'none', opacity: is }
          ], timing);
          const back = () => { source.style.visibility = ''; };
          if (animation) animation.finished.then(() => { animation.cancel(); back(); }, back); else back();
          last = animation || last;
        });
        // Whatever has no partner fades; the slide backgrounds cross-fade under it.
        arr(obj(incoming.page).children).forEach((node) => {
          if (moved.has(node.id)) return;
          passing(play(nodeEl(b, node.id), [{ opacity: 0 }, { opacity: 1 }], { ...timing, delay: duration * 0.25, duration: duration * 0.75 }));
        });
        const fade = play(a, [{ opacity: 1 }, { opacity: 0 }], { ...timing, duration: duration * 0.6 });
        passing(fade);
        finish(last || fade);
      }
    }

    // --------------------------------------------------------- navigation
    /** The steps to go through on a slide. In a column there are none: they play as they are reached. */
    const stepsOf = (index) => (column() ? [] : pageSteps(pages()[index]));
    const stepCount = (index) => stepsOf(index).length;
    function position() {
      return { page: pageIndex, step: stepIndex, pages: pages().length, steps: stepCount(pageIndex), page_id: obj(pages()[pageIndex]).id || '' };
    }
    function announce() {
      renderControls();
      try { opts.onNavigate?.(position()); } catch (e) { /* host callback */ }
      tools?.navigated();
    }
    /** Where the slide rests at or after `count` steps: auto steps never wait for an advance. */
    function rest(index, count) {
      const steps = stepsOf(index);
      let at = clamp(count, 0, steps.length);
      while (at < steps.length && steps[at].auto) at += 1;
      return at;
    }
    function playStep() {
      const steps = stepsOf(pageIndex);
      const step = steps[stepIndex], slide = slideOf(pageIndex);
      if (!step) return;
      stepIndex += 1;
      applyState(slide, stepIndex);
      if (slide) step.actions.forEach((action) => playAction(slide.host, action));
      announce();
      if (steps[stepIndex] && steps[stepIndex].auto) {
        const wait = Math.max(0, ...step.actions.map((action) => time(action.duration_ms, DEFAULT_MS) * 0.6 + time(action.delay_ms, 0)));
        autoTimer = setTimeout(playStep, wait);
      }
    }
    function goTo(page, step, { animate = true } = {}) {
      if (destroyed || !pages().length) return;
      const target = clamp(Number(page) || 0, 0, pages().length - 1);
      const steps = stepsOf(target);
      const wanted = clamp(step === 'end' ? steps.length : (Number(step) || 0), 0, steps.length);
      stop();
      const from = pageIndex;
      if (target !== from) {
        // Details opened on one slide do not follow to the next.
        slideOf(from)?.parts?.closeDetails();
        tapped = new Map();
        closePopup({ animate: false });
        resetView();
      }
      // Arriving at the start of a slide plays its opening auto steps; landing
      // anywhere else, or without animation, goes straight to the resting state.
      const opening = animate && wanted === 0 && steps[0] && steps[0].auto && !reduced();
      pageIndex = target;
      stepIndex = opening ? 0 : rest(target, wanted);
      const arrive = () => {
        const slide = slideOf(target);
        slide.host.removeAttribute('data-far');
        applyState(slide, stepIndex);
        if (from !== target && target > from) slide.host.scrollTop = 0;
        if (animate && shown !== slide) transitionTo(from, target, target < from);
        else show(target);
      };
      const slide = draw(pages()[target]);
      // Nearly always it is there already; when it is not, this slide stays until it is.
      if (slide.placed) arrive(); else slide.up.then(() => { if (!destroyed && pageIndex === target && slideOf(target)?.placed) arrive(); });
      announce();
      if (from !== target) { note('slide'); speak(); }
      if (opening) autoTimer = setTimeout(playStep, from !== target ? pageTransition(pages()[target]).duration_ms * 0.7 : 0);
    }
    function speak() { spoken.textContent = t('spoken', 'Slide {n} of {of}: {name}', { n: pageIndex + 1, of: pages().length, name: String(obj(pages()[pageIndex]).name || '') }).replace(/: $/, ''); }
    /** The next press changes the slide (it is not a step on this one). */
    const turnsNext = () => stepIndex >= stepsOf(pageIndex).length;
    function next() {
      if (destroyed) return;
      const steps = stepsOf(pageIndex);
      stop();
      // An advance during auto steps finishes them first.
      if (stepIndex < steps.length && steps[stepIndex].auto && stepIndex > 0) { stepIndex = rest(pageIndex, stepIndex); applyState(slideOf(pageIndex), stepIndex); }
      if (stepIndex < steps.length) playStep();
      else if (pageIndex < pages().length - 1) goTo(neighbor(pageIndex, 1), 0);
      else if (kiosk) goTo(0, 0);
    }
    function back() {
      if (destroyed) return;
      const steps = stepsOf(pageIndex);
      stop();
      if (stepIndex > rest(pageIndex, 0)) {
        let at = stepIndex - 1;
        while (at > 0 && steps[at].auto) at -= 1;
        const slide = slideOf(pageIndex), undone = steps[at];
        stepIndex = rest(pageIndex, at);
        applyState(slide, stepIndex);
        // A step goes the way it came: what it brought in leaves, before it is hidden.
        if (slide && undone && !reduced()) undone.actions.forEach((action) => {
          const node = EFFECT[action.effect].kind === 'enter' ? nodeEl(slide.host, action.node) : null;
          if (!node?.hasAttribute('data-fmdp-hidden')) return;
          node.setAttribute('data-fmdp-going', '');
          const animation = play(node, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'both' });
          const hide = () => node.removeAttribute('data-fmdp-going');
          if (animation) animation.finished.then(() => { animation.cancel(); hide(); }, hide); else hide();
        });
        announce();
      } else if (pageIndex > 0) goTo(neighbor(pageIndex, -1), 'end');
    }
    /** A slide whose only purpose is a selection with nothing to offer is passed over. */
    let empties = { of: null, state: null, known: new Map() }; // worked out once per state: a turn asks many times
    const skipped = (index) => {
      const page = pages()[index], of = doc();
      if (!page || !root.FMDocParts?.pageIsEmpty) return false;
      if (empties.of !== of || empties.state !== liveState) empties = { of, state: liveState, known: new Map() };
      if (!empties.known.has(page)) empties.known.set(page, !!root.FMDocParts.pageIsEmpty(of, page.id, liveState));
      return empties.known.get(page);
    };
    function neighbor(from, direction) {
      let index = from + direction;
      while (index > 0 && index < pages().length - 1 && skipped(index)) index += direction;
      return index;
    }
    /** Jump to the slide holding a selection ({ group } | { addons }) or a page id. A slide kept back leads to the next one that is shown. */
    function navigate(target) {
      let id = typeof target === 'string' ? target : (root.FMDocParts?.pageForTarget(doc(), target) || '');
      id = String(obj(obj(doc().metadata).slides_instead)[id] || id);
      let index = pages().findIndex((page) => page.id === id);
      if (index < 0) { const all = every(), at = all.findIndex((page) => page.id === id); if (at >= 0) index = pages().findIndex((page) => all.indexOf(page) > at); }
      if (index >= 0) goTo(index, 'end');
    }
    /** `from`: the element that was tapped, where a pop-up grows out of and beside which one is placed. */
    function runAction(action, from) {
      const type = String(obj(action).type || '');
      if (type && type !== 'open') note('action', { what: type, ...(from?.getAttribute?.('data-node-id') ? { node: from.getAttribute('data-node-id') } : {}) });
      if (type === 'open') openPopup(String(action.page || ''), from);
      else if (type === 'close') closePopup();
      else if (type === 'visual' || type === 'play') command(action.node, type === 'play' ? { do: 'play', ...(Number.isFinite(action.at) ? { at: action.at } : {}) } : obj(action.command));
      else if (type === 'show') showNodes(arr(action.nodes), action.mode, action.effect);
      else if (type === 'link' || type === 'file') {
        const url = type === 'file' ? String(opts.mediaUrl?.(action.file) || obj(action.file).url || '') : taps?.safeLink(action.url);
        // A showroom screen has nowhere to go back from.
        if (url && !kiosk) { if (/^(tel|sms|mailto):/i.test(url)) root.location.href = url; else root.open(url, '_blank', 'noopener,noreferrer'); }
      }
      else if (type === 'next') next();
      else if (type === 'back') back();
      else if (type === 'first') goTo(0, 0);
      else if (type === 'goto') navigate(String(action.page || ''));
      else if (type === 'presentation') openLinked(String(action.module || action.presentation || ''), from);
      else if (type === 'custom') { try { opts.onAction?.(String(action.name || ''), position(), action); } catch (e) { /* host action */ } }
    }
    /** Another presentation, over this one; leaving it comes back to this slide. */
    async function openLinked(id, from) {
      if (!id || linked || !opts.openPresentation) return;
      const layer = document.createElement('div');
      layer.className = 'fmdp-linked';
      linked = { layer, player: null };
      let made = null;
      try { made = await opts.openPresentation(id); } catch (error) { linked = null; try { obj(opts.live).onError?.(error); } catch (e) { /* host callback */ } return; }
      if (destroyed || !made) { linked = null; return; }
      tell(pageElOf(shown), 'fmdp:hidden');
      el.appendChild(layer);
      const base = el.getBoundingClientRect(), box = from?.isConnected ? from.getBoundingClientRect() : base;
      const origin = `${box.left - base.left + box.width / 2}px ${box.top - base.top + box.height / 2}px`;
      const motion = [{ opacity: 0, transform: 'scale(.9)', transformOrigin: origin }, { opacity: 1, transform: 'none', transformOrigin: origin }];
      const close = () => {
        const open = linked;
        if (!open || open.closing) return;
        open.closing = true;
        const last = play(layer, motion.slice().reverse(), { duration: time(240, 240), fill: 'both' });
        const done = () => { open.player?.destroy(); layer.remove(); linked = null; if (!destroyed) { tell(pageElOf(shown), 'fmdp:shown'); el.focus({ preventScroll: true }); } };
        if (last) last.finished.then(done, done); else done();
      };
      linked.close = close;
      linked.player = mount(layer, Object.assign({ mediaUrl: opts.mediaUrl, orgId: opts.orgId, theme: opts.theme, themeContext: opts.themeContext, reducedMotion: opts.reducedMotion, openPresentation: opts.openPresentation, layout: opts.layout }, made, { inside: true, onExit: close }));
      play(layer, motion, { duration: time(300, 300) });
    }

    /** Tells an element's widget to do something: turn, open a layer, play. It answers `fmdp:command` on its element. */
    function command(node, detail) {
      [...arr(node), node].filter((id) => typeof id === 'string').forEach((id) => {
        const target = nodeEl(popup?.box, id) || nodeEl(slideOf(pageIndex)?.host, id);
        (target?.querySelector('[data-fmdp-commands]') || target)?.dispatchEvent(new CustomEvent('fmdp:command', { detail }));
      });
    }
    /** Shows or hides elements where they are; `only` hides the rest of the same group (tabs). `flip` turns a card over. */
    function showNodes(ids, mode, effect) {
      const flip = effect === 'flip', turned = (deg) => ({ transform: `perspective(1200px) rotateY(${deg}deg)` });
      const host = popup?.box || slideOf(pageIndex)?.host;
      if (!host) return;
      const set = (id, visible) => {
        const node = nodeEl(host, id);
        if (!node || !node.hasAttribute('data-fmdp-hidden') === visible) return;
        tapped.set(id, visible);
        if (visible) { node.removeAttribute('data-fmdp-hidden'); node.removeAttribute('data-fmdp-off'); play(node, flip ? [turned(-90), { ...turned(-90), offset: .5 }, turned(0)] : [{ opacity: 0, ...(effect === 'fade' ? {} : { transform: 'translateY(8px)' }) }, { opacity: 1, transform: 'none' }], { duration: time(flip ? 460 : 220, flip ? 460 : 220) }); return; }
        const animation = play(node, flip ? [turned(0), turned(90)] : [{ opacity: 1 }, { opacity: 0 }], { duration: time(flip ? 230 : 140, 140) });
        const done = () => { if (tapped.get(id) === false) { node.setAttribute('data-fmdp-hidden', ''); node.setAttribute('data-fmdp-off', ''); } };
        if (animation) animation.finished.then(done, done); else done();
      };
      ids.forEach((id) => set(id, mode === 'show' || mode === 'only' ? true : mode === 'hide' ? false : !!nodeEl(host, id)?.hasAttribute('data-fmdp-hidden')));
      if (mode === 'only') {
        const siblings = new Set(ids.flatMap((id) => { const group = nodeEl(host, id)?.getAttribute('data-fmdp-group'); return group ? Array.from(host.querySelectorAll(`[data-fmdp-group="${CSS_ESCAPE(group)}"]`)).map((node) => node.getAttribute('data-node-id')) : []; }));
        siblings.forEach((id) => { if (!ids.includes(id)) set(id, false); });
      }
    }

    // ------------------------------------------------------------ pop-ups
    /** Where a pop-up sits, in the player's own pixels. On a phone it is a column too, as tall as what is in it. */
    function popupPlace() {
      const paper = model.paperDimensions(doc()), size = taps.popupSize(popup.page, paper), pt = renderer.PT_TO_PX;
      const W = el.clientWidth, H = el.clientHeight, at = { l: stage.offsetLeft, t: stage.offsetTop, w: stage.offsetWidth, h: stage.offsetHeight };
      if (column()) {
        const zoom = layout.zoom, whole = size.style === 'full' || size.style === 'bottom', gap = whole ? 0 : 12;
        const w = size.style === 'side' ? Math.min(W * 0.92, 520 * zoom) : Math.min(W - gap * 2, (whole ? W : 560 * zoom));
        const room = size.style === 'full' || size.style === 'side' ? H : H * 0.88, tall = size.style === 'full' || size.style === 'side' ? H : Math.min(room, popup.tall || room * 0.5);
        const place = { side: [W - w, 0], full: [0, 0], bottom: [0, H - tall] }[size.style] || [(W - w) / 2, (H - tall) / 2];
        return { style: size.style, column: { width: w / zoom, zoom, minHeight: size.style === 'full' || size.style === 'side' ? H / zoom : 80 }, scale: 1, l: place[0], t: place[1], w, h: tall, edge: 0 };
      }
      const w = size.w * pt, h = size.h * pt, small = at.w < 720;
      const frame = small ? { l: 0, t: 0, w: W, h: H } : at;
      const most = Math.min(frame.w * (size.style === 'window' || size.style === 'beside' ? .94 : 1) / w, frame.h * (size.style === 'full' || size.style === 'side' ? 1 : .92) / h);
      const scale = small ? Math.min(most, 1.25) : Math.min(most, at.w / (paper.w_pt * pt));
      const bw = w * scale, bh = h * scale;
      const place = { side: [frame.l + frame.w - bw, frame.t + (frame.h - bh) / 2], bottom: [frame.l + (frame.w - bw) / 2, frame.t + frame.h - bh] }[size.style] || [frame.l + (frame.w - bw) / 2, frame.t + (frame.h - bh) / 2];
      if (size.style === 'beside' && popup.from?.isConnected && !small) {
        const base = el.getBoundingClientRect(), from = popup.from.getBoundingClientRect(), gap = 12;
        const right = from.right - base.left + gap, left = from.left - base.left - gap - bw;
        place[0] = right + bw <= frame.l + frame.w - 8 ? right : left >= frame.l + 8 ? left : clamp(from.left - base.left + from.width / 2 - bw / 2, frame.l + 8, frame.l + frame.w - bw - 8);
        place[1] = clamp(from.top - base.top + from.height / 2 - bh / 2, frame.t + 8, Math.max(frame.t + 8, frame.t + frame.h - bh - 8));
      }
      return { style: size.style, scale, l: place[0], t: place[1], w: bw, h: bh, edge: small ? 0 : 1 };
    }
    function placePopup() {
      if (!popup) return;
      let at = popupPlace();
      popup.box.toggleAttribute('data-column', !!at.column);
      if (at.column) {
        const key = `${at.column.width}|${at.column.zoom}`;
        if (popup.handle && popup.up && popup.laid !== key) {
          popup.laid = key;
          popup.handle.setScale(1);
          popup.handle.layoutSlides?.(at.column);
          // As laid out, not as seen: it is still growing out of what was tapped. Words that come in later make it taller.
          const all = popup.box.querySelector('.fmdoc-root'), mine = popup;
          popup.tall = all?.offsetHeight || 0;
          if (all && !popup.grows && typeof ResizeObserver === 'function') { popup.grows = new ResizeObserver(() => { if (popup !== mine) { mine.grows.disconnect(); return; } if (column() && Math.abs(all.offsetHeight - mine.tall) > 1) { mine.tall = all.offsetHeight; placePopup(); } }); popup.grows.observe(all); }
          at = popupPlace();
        }
      } else if (popup.laid) { popup.laid = ''; popup.handle?.layoutSlides?.(null); }
      const corner = { window: 18, beside: 14, full: 0, side: 0, bottom: 0 }[at.style];
      Object.assign(popup.box.style, { left: `${at.l}px`, top: `${at.t}px`, width: `${at.w}px`, height: `${at.h}px`, borderRadius: at.style === 'bottom' && (at.column || at.w < el.clientWidth - 2) ? '18px 18px 0 0' : `${corner}px` });
      popup.at = at;
      if (!at.column) popup.handle?.setScale(at.scale);
    }
    /** How it comes and goes: a window grows out of what was tapped, panels slide from their edge. Closing is the same way back. */
    function popupMotion() {
      const { style, l, t: top, w, h } = popup.at;
      if (style === 'side') return [{ transform: 'translateX(100%)' }, { transform: 'none' }];
      if (style === 'bottom') return [{ transform: 'translateY(100%)' }, { transform: 'none' }];
      if (style === 'full') return [{ opacity: 0 }, { opacity: 1 }];
      const from = popup.from?.isConnected ? popup.from.getBoundingClientRect() : null, base = el.getBoundingClientRect();
      const origin = from ? `${from.left - base.left + from.width / 2 - l}px ${from.top - base.top + from.height / 2 - top}px` : `${w / 2}px ${h / 2}px`;
      return [{ opacity: 0, transform: `scale(${style === 'beside' ? .7 : .84})`, transformOrigin: origin }, { opacity: 1, transform: 'none', transformOrigin: origin }];
    }
    function openPopup(pageId, from) {
      const page = taps?.popups(opts.document).find((entry) => entry.id === pageId);
      if (!page || destroyed) return false;
      if (popup?.page.id === pageId) { closePopup(); return true; }
      closePopup({ animate: false });
      const layer = document.createElement('div'), scrim = document.createElement('div'), box = document.createElement('div'), scroll = document.createElement('div');
      layer.className = 'fmdp-pop'; scrim.className = 'fmdp-scrim'; box.className = 'fmdp-box'; scroll.className = 'fmdp-scroll';
      box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', String(page.name || t('popup', 'Pop-up'))); box.tabIndex = -1;
      if (obj(page.popup).scrim === false || obj(page.popup).style === 'beside') scrim.style.background = 'transparent';
      box.append(scroll);
      layer.append(scrim, box);
      el.insertBefore(layer, controls ? edge : null);
      const size = taps.popupSize(page, model.paperDimensions(doc())), full = doc();
      const own = Object.assign({}, full, { pages: [page], settings: Object.assign({}, full.settings, { paper: { size: { w_pt: size.w, h_pt: size.h }, orientation: 'portrait' } }) });
      popup = { page, layer, scrim, box, from: from || null, back: document.activeElement, opened: Date.now(), laid: '', up: false };
      const mine = popup, timing = { duration: time(260, 260) };
      placePopup();
      const appear = () => { if (popup !== mine || mine.shown) return; mine.shown = true; placePopup(); layer.style.visibility = ''; play(box, popupMotion(), timing); play(scrim, [{ opacity: 0 }, { opacity: 1 }], timing); };
      if (column()) layer.style.visibility = 'hidden';
      popup.handle = renderer.render(scroll, Object.assign(renderOptions(), { document: own, scale: popup.at.scale, onPlaced: () => { mine.up = true; if (popup === mine) appear(); } }));
      Promise.resolve(mine.handle.ready?.()).then(() => { if (popup !== mine) return; mine.up = true; mine.laid = ''; placePopup(); wirePopup(); mine.parts = attachParts(box, own, null); tell(box.querySelector('.fmdoc-page'), 'fmdp:shown'); });
      if (obj(page.popup).close !== false) {
        const x = document.createElement('button');
        x.type = 'button'; x.className = 'fmdp-x'; x.setAttribute('aria-label', t('close', 'Close')); x.dataset.fmdp = 'close-popup'; x.innerHTML = ICON.close;
        box.appendChild(x);
      }
      if (!column()) appear();
      if (shown) shown.host.inert = true;
      box.focus({ preventScroll: true });
      note('open', { what: pageId, ...(from?.getAttribute?.('data-node-id') ? { node: from.getAttribute('data-node-id') } : {}) });
      return true;
    }
    function closePopup({ animate = true } = {}) {
      if (!popup) return false;
      const { layer, scrim, box, handle: own, parts: live, page, back: focus, opened } = popup;
      const motion = animate ? popupMotion().reverse() : null;
      popup = null;
      if (shown) shown.host.inert = false;
      tell(box.querySelector('.fmdoc-page'), 'fmdp:hidden');
      note('close', { what: page.id, ms: Date.now() - opened });
      const done = () => { live?.destroy(); try { own?.destroy(); } catch (e) { /* renderer already gone */ } layer.remove(); };
      layer.style.pointerEvents = 'none';
      const timing = { duration: time(200, 200), fill: 'both' };
      const last = motion && play(box, motion, timing);
      if (motion) play(scrim, [{ opacity: 1 }, { opacity: 0 }], timing);
      if (last) last.finished.then(done, done); else done();
      (focus?.isConnected ? focus : el).focus?.({ preventScroll: true });
      return true;
    }
    /** Tab stays inside whatever is open over the slide. */
    function keepFocus(event, box) {
      const stops = Array.from(box.querySelectorAll('button,a[href],input,select,textarea,video[controls],[tabindex]:not([tabindex="-1"])')).filter((node) => !node.disabled && node.offsetParent !== null);
      if (!stops.length) { event.preventDefault(); return; }
      const first = stops[0], last = stops[stops.length - 1], now = document.activeElement;
      if (event.shiftKey ? now === first || now === box : now === last) { event.preventDefault(); (event.shiftKey ? last : first).focus(); }
    }

    // ----------------------------------------------------------- controls
    const controls = opts.controls !== false;
    const make = (cls, tag = 'div') => { const node = document.createElement(tag); node.className = cls; return node; };
    const edge = make('fmdp-edge'), top = make('fmdp-top'), bottom = make('fmdp-bottom'), thumb = make('fmdp-thumb'), asOf = make('fmdp-asof');
    const ways = ['back', 'next'].map((id) => { const way = make('fmdp-way', 'button'); way.type = 'button'; way.dataset.fmdp = id; way.setAttribute('aria-label', id === 'back' ? t('back', 'Back') : t('next', 'Next')); way.innerHTML = ICON[id]; return way; });
    asOf.hidden = true;
    asOf.setAttribute('role', 'status');
    if (controls) el.append(edge, top, bottom, thumb, asOf, ...(kiosk ? ways : []));

    function revealControls(hold) {
      el.setAttribute('data-controls', 'on');
      clearTimeout(hideControls);
      needTools();
      if (!hold) hideControls = setTimeout(hideNow, 2600);
    }
    function hideNow() { if (top.matches(':hover') || top.contains(document.activeElement) && top.matches(':focus-within:has(:focus-visible)') || tools?.busy()) { hideControls = setTimeout(hideNow, 1200); return; } el.removeAttribute('data-controls'); }
    const canLeave = () => !kiosk && (!!opts.onExit && opts.leave !== false);
    /** Buttons are written once and then only changed: the one under the finger stays the one under the finger. */
    function buildControls() {
      if (!controls) return;
      const was = column() ? top : thumb, bar = column() ? thumb : top;
      if (bar.childElementCount) return;
      was.replaceChildren();
      const more = presenter || arr(opts.actions).length;
      if (!column()) bar.innerHTML = `
        <button type="button" class="fmdp-btn" data-fmdp="back" title="${escapeHtml(t('back_key', 'Back (←)'))}" aria-label="${escapeHtml(t('back', 'Back'))}">${ICON.back}</button>
        <button type="button" class="fmdp-btn fmdp-count" data-fmdp="menu" title="${escapeHtml(t('slides', 'Slides'))}" aria-haspopup="dialog"></button>
        <button type="button" class="fmdp-btn" data-fmdp="next" title="${escapeHtml(t('next_key', 'Next (→)'))}" aria-label="${escapeHtml(t('next', 'Next'))}">${ICON.next}</button>
        <span class="fmdp-sep"></span>
        ${presenter ? `<button type="button" class="fmdp-btn" data-fmdp="draw" title="${escapeHtml(t('draw', 'Draw'))}" aria-label="${escapeHtml(t('draw', 'Draw'))}">${ICON.draw}</button>` : ''}
        ${more ? `<button type="button" class="fmdp-btn" data-fmdp="more" title="${escapeHtml(t('more', 'More'))}" aria-label="${escapeHtml(t('more', 'More'))}" aria-haspopup="menu">${ICON.more}</button>` : `<button type="button" class="fmdp-btn" data-fmdp="full" title="${escapeHtml(t('full', 'Full screen'))}" aria-label="${escapeHtml(t('full', 'Full screen'))}">${ICON.full}</button>`}
        ${canLeave() ? `<button type="button" class="fmdp-btn" data-fmdp="close" title="${escapeHtml(t('close_key', 'Close (Esc)'))}" aria-label="${escapeHtml(t('close', 'Close'))}">${ICON.close}</button>` : ''}`;
      else bar.innerHTML = `<span class="fmdp-line"></span>
        <button type="button" class="fmdp-btn" data-fmdp="back" aria-label="${escapeHtml(t('back', 'Back'))}">${ICON.back}</button>
        <button type="button" class="fmdp-btn fmdp-count" data-fmdp="menu" aria-haspopup="dialog"></button>
        ${more ? `<button type="button" class="fmdp-btn" data-fmdp="more" aria-label="${escapeHtml(t('more', 'More'))}" aria-haspopup="menu">${ICON.more}</button>` : opts.inside ? `<button type="button" class="fmdp-btn" data-fmdp="close" aria-label="${escapeHtml(t('close', 'Close'))}">${ICON.close}</button>` : ''}
        <button type="button" class="fmdp-btn fmdp-go" data-fmdp="next">${escapeHtml(t('next', 'Next'))}${ICON.next}</button>`;
    }
    function renderControls() {
      if (!controls) return;
      const at = position();
      const first = at.page === 0 && at.step === 0;
      const last = at.page === at.pages - 1 && at.step === at.steps;
      const name = `${at.page + 1} / ${at.pages}`;
      buildControls();
      el.querySelectorAll(':scope > .fmdp-top [data-fmdp],:scope > .fmdp-thumb [data-fmdp],:scope > .fmdp-way').forEach((button) => {
        if (button.dataset.fmdp === 'back') button.disabled = first;
        else if (button.dataset.fmdp === 'next') button.disabled = last && !kiosk;
        else if (button.dataset.fmdp === 'menu' && button.textContent !== name) { button.textContent = name; button.setAttribute('aria-label', t('slides_at', 'Slides, now {n} of {of}', { n: at.page + 1, of: at.pages })); }
      });
      if (column()) thumb.firstElementChild.style.width = `${(at.page + 1) / Math.max(1, at.pages) * 100}%`;
      renderPrices();
      if (column() || kiosk) return;
      const marks = pages().map((page, index) => {
        if (skipped(index)) return '';
        // Steps that play by themselves are not places to stop.
        const stops = Array.from(new Set(Array.from({ length: stepCount(index) + 1 }, (_, step) => rest(index, step))));
        const here = index === at.page ? rest(index, at.step) : -1;
        const bars = stops.map((step) => {
          const done = index < at.page || (index === at.page && step < here);
          return `<i data-fmdp-step="${step}" ${step === here ? 'data-now' : (done ? 'data-done' : '')}></i>`;
        }).join('');
        const label = escapeHtml(obj(page).name || t('slide_n', 'Slide {n}', { n: index + 1 }));
        return `<button type="button" class="fmdp-seg" tabindex="${index === at.page ? 0 : -1}" data-fmdp-page="${index}" aria-label="${label}" ${index === at.page ? 'aria-current="step"' : ''}>${bars}<span class="fmdp-tip">${label}</span></button>`;
      }).join('');
      if (bottom.__marks !== marks) { bottom.__marks = marks; bottom.innerHTML = marks; }
    }
    /** Without a connection the prices are the last ones there were, and say so. */
    function renderPrices() {
      const waits = liveState.prices_waiting === true;
      asOf.hidden = !waits;
      if (!waits) return;
      asOf.textContent = t('prices_last', 'Last known prices');
      asOf.title = t('prices_last_why', 'No connection. Choices are kept, and prices are worked out again when it is back.');
    }
    // ------------------------------------------------- tools, when needed
    let toolsWanted = null;
    function needTools() {
      if (tools || toolsWanted || destroyed) return toolsWanted || Promise.resolve(tools);
      toolsWanted = loadTools().then((library) => { if (!destroyed && !tools) tools = library.attach(inner); return tools; }).catch(() => { toolsWanted = null; return null; });
      return toolsWanted;
    }
    const withTools = (run) => needTools().then((ready) => { if (ready && !destroyed) run(ready); });
    /** What the tools work with (firstmate-present-tools.js). */
    const inner = {
      el, stage, thumb, top, options: () => opts, presenter, kiosk, t, ICON, escapeHtml, play, time, reduced, note, model, renderer,
      column, layout: () => layout, position, next, back, goTo, fullscreen: () => fullscreen(), exit: () => exit(), canLeave, keepFocus,
      pages, every, keptBack: () => keptBack, sections: () => { let section = ''; return new Map(every().map((page) => { if (page.section !== undefined) section = String(page.section || ''); return [page.id, section]; })); },
      slideOf, slide: (id) => slides.get(String(id)) || null, draw: (page) => draw(page), current: () => slideOf(pageIndex), nodeEl,
      lay: (slide) => { const far = slide.host.hasAttribute('data-far'); if (far) slide.host.removeAttribute('data-far'); lay(slide); if (far) slide.host.setAttribute('data-far', ''); }, endState: (page) => stateAtStep(page, Infinity),
      keep: (ids) => keep(ids), reveal: revealControls, view: () => view, liveState: () => liveState,
      popupOpen: () => !!popup, skipped, showPage: (id) => { const index = pages().findIndex((page) => page.id === id); if (index >= 0) goTo(index, 0); }
    };

    function onClick(event) {
      if (linked && linked.layer.contains(event.target)) return;
      if (suppressClick) { suppressClick = false; event.preventDefault(); event.stopPropagation(); return; }
      if (event.target.closest?.('[data-fmdp-tool]')) return; // a tool's own
      const button = event.target.closest?.('[data-fmdp],[data-fmdp-page]');
      if (!button) {
        // A node with props.action is a button on the slide.
        for (let node = event.target.closest?.('[data-node-id]'); node && el.contains(node); node = node.parentElement?.closest('[data-node-id]')) {
          const action = actions.get(node.getAttribute('data-node-id'));
          if (action) { event.preventDefault(); runAction(action, node); return; }
        }
        if (popup && event.target === popup.scrim) { closePopup(); return; }
        // A finger has no top edge to go to: a tap where nothing is brings the controls, and puts them away.
        if (lastTouch && !column() && !kiosk && !popup && !event.target.closest?.('button,a,input,textarea,select,video,audio,canvas,label,[role=button],[data-part-assembly],[data-fmdp-no-swipe]')) {
          if (el.getAttribute('data-controls') === 'on') el.removeAttribute('data-controls'); else revealControls();
        }
        return;
      }
      if (!el.contains(button)) return;
      if (button.dataset.fmdpPage != null) {
        const bar = event.target.closest('[data-fmdp-step]');
        goTo(Number(button.dataset.fmdpPage), bar ? Number(bar.dataset.fmdpStep) : 0, { animate: !bar });
        return;
      }
      ({ back, next, 'close-popup': () => closePopup(), restart: () => goTo(0, 0), full: fullscreen, close: exit,
        menu: () => withTools((ready) => ready.menu(button)), more: () => withTools((ready) => ready.more(button)), draw: () => withTools((ready) => ready.draw()) }[button.dataset.fmdp] || (() => {}))();
    }
    let typed = { text: '', at: 0 }; // a slide's number, then Enter
    const jump = () => { goTo(clamp(Number(typed.text) - 1, 0, pages().length - 1), 0); typed = { text: '', at: 0 }; };
    /** The number was typed after a card was pressed: Enter is the slide's then, not the card's again. */
    function onEnter(event) { if (event.key === 'Enter' && !linked && !kiosk && !popup && typed.text && Date.now() - typed.at < 2500 && !event.target.closest?.('input,textarea,select,[contenteditable="true"]')) { event.preventDefault(); event.stopPropagation(); jump(); } }
    /** What was pressed is gone with its menu: the keys go on working. */
    let inside = opts.autofocus !== false;
    function onLost(event) { if (event.relatedTarget || !inside || opts.autofocus === false) return; setTimeout(() => { if (!destroyed && document.hasFocus() && (!document.activeElement || document.activeElement === document.body)) el.focus({ preventScroll: true }); }, 0); }
    function onKey(event) {
      if (linked) return; // it has the keys
      if (event.defaultPrevented) return;
      if (tools?.key(event)) return;
      if (event.key === 'Tab' && popup) { keepFocus(event, popup.box); return; }
      if (event.target.closest?.('input,textarea,select,[contenteditable="true"]')) return;
      const key = event.key;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      // A pop-up is put away first; the slides move on with the next press.
      if (popup && ['Escape', 'ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', 'Home', 'End'].includes(key)) { event.preventDefault(); closePopup(); return; }
      if ((key === 'Enter' || key === ' ') && event.target !== el && event.target.closest?.('[data-part-action],[data-part-assembly],button,a')) {
        if (event.target.matches?.('[data-part-action]')) { event.preventDefault(); event.target.click(); }
        return;
      }
      const host = column() ? slideOf(pageIndex)?.host : null;
      if (host && ['ArrowDown', 'ArrowUp'].includes(key)) { event.preventDefault(); host.scrollBy({ top: (key === 'ArrowDown' ? 1 : -1) * 120, behavior: reduced() ? 'auto' : 'smooth' }); return; }
      if (key === 'Enter' && !kiosk && typed.text && Date.now() - typed.at < 2500) { event.preventDefault(); jump(); return; }
      if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(key)) { if (key !== 'Enter' || event.target === el) { event.preventDefault(); next(); } }
      else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(key)) { event.preventDefault(); back(); }
      else if (key === 'Home') { event.preventDefault(); goTo(0, 0); }
      else if (key === 'End') { event.preventDefault(); goTo(pages().length - 1, 'end'); }
      else if (kiosk) return;
      else if (key === 'f' || key === 'F') fullscreen();
      else if (key === 'g' || key === 'G') { event.preventDefault(); withTools((ready) => ready.menu(null)); }
      else if (presenter && (key === 'b' || key === 'B' || key === '.')) { event.preventDefault(); withTools((ready) => ready.black()); }
      else if (presenter && (key === 'd' || key === 'D')) { event.preventDefault(); withTools((ready) => ready.draw()); }
      else if (/^[0-9]$/.test(key)) { typed = { text: (Date.now() - typed.at < 2500 ? typed.text : '') + key, at: Date.now() }; }
      else if (presenter && (key === 'n' || key === 'N')) { event.preventDefault(); withTools((ready) => ready.notes()); }
      else if (presenter && (key === 'l' || key === 'L')) { event.preventDefault(); withTools((ready) => ready.pointer()); }
      else if (key === 'Escape' && dismiss()) event.preventDefault();
      // Its use is over with leaving: a project window under the slides does not close with it.
      else if (key === 'Escape' && !document.fullscreenElement) { event.preventDefault(); event.stopPropagation(); event.fmEscapeTaken = true; exit(); }
    }
    /** Whether something is over the slide, or it is zoomed: what Esc would put away. */
    const over = () => (linked ? !!linked.player?.over() : !!(tools?.over() || popup || view.k > 1 || slideOf(pageIndex)?.parts?.detailsOpen?.()));
    /** Esc puts away one thing at a time, what is on top first. False: there was nothing over the slide. */
    function dismiss() {
      if (linked) return !!linked.player?.dismiss();
      if (tools?.dismiss()) return true;
      if (closePopup()) return true;
      if (slideOf(pageIndex)?.parts?.closeDetails()) return true;
      if (view.k > 1) { resetView(true); return true; }
      return false;
    }

    // ------------------------------------------------- fingers and the mouse
    // Sideways is "the next thing", a step or a slide, and a slide follows the finger. Two fingers zoom into the slide;
    // then one moves it about. Down from the top edge shows the controls.
    let swipe = null;
    let pinch = null;
    const fingers = new Map();
    let lastTouch = false;
    // The click that ends a mouse drag must not also press what is under it.
    let suppressClick = false;
    /** The part of the slide that is looked at: `k` times as large, moved by x, y. */
    let view = { k: 1, x: 0, y: 0 };
    function setView(nextView, animate) {
      const W = stage.offsetWidth, H = stage.offsetHeight, k = clamp(nextView.k, 1, 5);
      const room = (size, stageSize, at, start) => { // the edges of the slide stay at the edges of the screen
        const big = stageSize * k;
        return big <= size ? (size - big) / 2 - start : clamp(at, size - start - big, -start);
      };
      const x = k === 1 ? 0 : room(el.clientWidth, W, nextView.x, layout.left || 0), y = k === 1 ? 0 : room(el.clientHeight, H, nextView.y, layout.top || 0);
      const before = stage.style.transform || 'none';
      view = { k, x, y };
      stage.style.transform = k === 1 ? '' : `translate(${x}px,${y}px) scale(${k})`;
      el.toggleAttribute('data-zoomed', k !== 1);
      if (animate) play(stage, [{ transform: before }, { transform: stage.style.transform || 'none' }], { duration: time(220, 220) });
      tools?.moved();
    }
    function resetView(animate) { if (view.k !== 1) setView({ k: 1, x: 0, y: 0 }, animate); }
    function zoomAt(k, cx, cy, from = view) {
      const base = el.getBoundingClientRect(), px = cx - base.left - (layout.left || 0), py = cy - base.top - (layout.top || 0), next = clamp(k, 1, 5);
      setView({ k: next, x: px - (px - from.x) * next / from.k, y: py - (py - from.y) * next / from.k });
    }
    const two = () => { const [a, b] = Array.from(fingers.values()); return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    /** What has a use of its own for a finger that moves. */
    const TAKES_DRAG = 'input,textarea,select,video,audio,canvas,[data-fmdp-no-swipe],.fmdp-top,.fmdp-bottom,.fmdp-thumb,[data-fmdp-tool]';
    let quiet = null; // the last tap, for two taps on a zoomed slide
    function onPointerDown(event) {
      awake();
      if (linked && linked.layer.contains(event.target)) return;
      suppressClick = false;
      lastTouch = event.pointerType !== 'mouse';
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (tools?.down(event)) return;
      if (popup || event.target.closest?.('[data-fmdp-tool]')) return;
      const own = !!event.target.closest?.(TAKES_DRAG);
      if (event.pointerType !== 'mouse' && !own) {
        fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (fingers.size === 2) { settle(false); swipe = null; pinch = Object.assign({ from: Object.assign({}, view) }, two()); suppressClick = true; return; }
      }
      const interactive = own || (event.pointerType === 'mouse' && !!event.target.closest?.('button,a,[role=button],[role=radio],[role=checkbox]'));
      swipe = { id: event.pointerId, own, x: event.clientX, y: event.clientY, at: Date.now(), view: Object.assign({}, view), top: event.clientY - el.getBoundingClientRect().top < 48, touch: event.pointerType !== 'mouse', interactive };
    }
    function onPointerMove(event) {
      if (event.pointerType === 'mouse' && !column()) el.toggleAttribute('data-near-bottom', event.clientY > el.getBoundingClientRect().bottom - 56);
      if (tools?.move(event)) return;
      if (fingers.has(event.pointerId)) fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch && fingers.size === 2) {
        const now = two(), k = clamp(pinch.from.k * now.d / pinch.d, 1, 5), base = el.getBoundingClientRect(), px = pinch.x - base.left - (layout.left || 0), py = pinch.y - base.top - (layout.top || 0);
        setView({ k, x: px - (px - pinch.from.x) * k / pinch.from.k + (now.x - pinch.x), y: py - (py - pinch.from.y) * k / pinch.from.k + (now.y - pinch.y) });
        return;
      }
      // A slide that is zoomed in moves with the mouse wherever it is held, a card included.
      if (!swipe || swipe.id !== event.pointerId || (swipe.interactive && (swipe.own || view.k <= 1))) return;
      const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y;
      if (view.k > 1) { if (Math.hypot(dx, dy) > 4) { suppressClick = !swipe.touch; setView({ k: view.k, x: swipe.view.x + dx, y: swipe.view.y + dy }); } return; }
      if (!swipe.touch || reduced()) return;
      if (!swipe.turn) {
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
        const forward = dx < 0;
        if (forward ? !turnsNext() : stepIndex > rest(pageIndex, 0)) return; // a step, not a slide: it plays when the finger lifts
        stop();
        const index = neighbor(pageIndex, forward ? 1 : -1), page = pages()[index], other = page ? slideOf(index) : null;
        swipe.turn = { forward, index: other?.placed ? index : -1, other: other?.placed ? other : null, from: slideOf(pageIndex) };
        if (swipe.turn.other) {
          other.host.removeAttribute('data-far'); lay(other);
          applyState(other, forward ? 0 : pageSteps(page).length);
          if (forward) other.host.scrollTop = 0;
          other.host.setAttribute('data-on', ''); pageElOf(other)?.setAttribute('data-fmdp-on', '');
        }
        try { el.setPointerCapture(event.pointerId); } catch (e) { /* the pointer is already gone */ }
      }
      drag(swipe.turn, dx);
    }
    function drag(turn, dx) {
      const W = stage.offsetWidth, x = turn.other && (turn.forward ? dx < 0 : dx > 0) ? dx : dx * 0.22;
      turn.x = x;
      turn.from.host.style.transform = `translateX(${x}px)`;
      if (turn.other) turn.other.host.style.transform = `translateX(${x + (turn.forward ? W : -W)}px)`;
    }
    /** The slide under the finger goes on to the next, or back to its place. */
    function settle(go) {
      const turn = swipe?.turn;
      if (!turn) return;
      const W = stage.offsetWidth, { from, other, forward } = turn, end = go ? (forward ? -W : W) : 0;
      const place = (slide, x) => { const animation = play(slide.host, [{ transform: slide.host.style.transform || 'none' }, { transform: x ? `translateX(${x}px)` : 'none' }], { duration: time(go ? 240 : 200, 200), easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'both' }); slide.host.style.transform = ''; return animation; };
      const tidy = () => { leaving.delete(from); if (other) leaving.delete(other); [from, other].forEach((slide) => { if (slide && slide !== shown) { slide.host.removeAttribute('data-on'); pageElOf(slide)?.removeAttribute('data-fmdp-on'); } }); if (!destroyed) arrange(); };
      leaving.add(from); if (other) leaving.add(other);
      if (go && other) {
        stop();
        goTo(turn.index, forward ? 0 : 'end', { animate: false });
        from.host.setAttribute('data-on', ''); from.host.removeAttribute('data-far'); pageElOf(from)?.setAttribute('data-fmdp-on', '');
      }
      const animations = [place(from, end), other && place(other, end + (forward ? W : -W))].filter(Boolean);
      Promise.allSettled(animations.map((animation) => animation.finished)).then(() => { animations.forEach((animation) => animation.cancel()); tidy(); });
      if (!animations.length) tidy();
    }
    function onPointerUp(event) {
      fingers.delete(event.pointerId);
      if (tools?.up(event)) { swipe = null; return; }
      if (pinch) { if (fingers.size < 2) { pinch = null; if (view.k < 1.06) resetView(); } swipe = null; return; }
      const start = swipe;
      if (!start || start.id !== event.pointerId) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (start.turn) {
        const speed = Math.abs(dx) / Math.max(1, Date.now() - start.at), right = start.turn.forward ? dx < 0 : dx > 0;
        const go = event.type !== 'pointercancel' && right && (Math.abs(dx) > stage.offsetWidth * 0.26 || (speed > 0.45 && Math.abs(dx) > 28));
        settle(go && !!start.turn.other);
        if (go && !start.turn.other) { if (start.turn.forward) next(); else back(); } // not drawn yet: it comes when it is
        swipe = null;
        suppressClick = Math.abs(dx) > 10;
        return;
      }
      swipe = null;
      if (event.type === 'pointercancel') return;
      if (view.k > 1) {
        if (Math.hypot(dx, dy) < 8 && start.touch) { if (quiet && Date.now() - quiet.at < 320 && Math.hypot(quiet.x - event.clientX, quiet.y - event.clientY) < 30) { resetView(true); quiet = null; } else quiet = { at: Date.now(), x: event.clientX, y: event.clientY }; }
        return;
      }
      if (start.touch && start.top && dy > 36 && Math.abs(dy) > Math.abs(dx)) { revealControls(); return; }
      // A mouse drag has to be more deliberate than a finger.
      if (start.interactive || Math.abs(dx) < (start.touch ? 56 : 90) || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      suppressClick = !start.touch;
      if (dx < 0) next(); else back();
    }
    function onWheel(event) {
      if (!event.ctrlKey || popup || linked) return; // two fingers on a trackpad
      event.preventDefault();
      zoomAt(view.k * Math.exp(-event.deltaY * 0.01), event.clientX, event.clientY);
    }
    function fullscreen() {
      const target = opts.fullscreenEl || el;
      if (document.fullscreenElement) document.exitFullscreen?.();
      else target.requestFullscreen?.().catch(() => {});
    }
    function exit() {
      if (!canLeave()) return;
      if (document.fullscreenElement) document.exitFullscreen?.();
      try { opts.onExit?.(position()); } catch (e) { /* host callback */ }
    }

    // ---------------------------------------------------- a showroom screen
    // Left alone it starts over and goes round by itself; a touch and it is the visitor's.
    let idle = null;
    let looping = false;
    function awake() {
      if (!kiosk || destroyed) return;
      looping = false;
      clearTimeout(idle);
      idle = setTimeout(attract, Math.max(5, Number(kiosk.idle_s) || 60) * 1000);
    }
    function attract() {
      if (destroyed) return;
      if (!looping) { looping = true; tools?.closeAll(); linked?.close?.(); closePopup(); try { kiosk.onReset?.(); } catch (e) { /* host callback */ } goTo(0, 0); }
      else next();
      clearTimeout(idle);
      idle = setTimeout(attract, turnsNext() ? Math.max(2, Number(kiosk.slide_s) || 9) * 1000 : 1800);
    }
    /** The screen stays on while someone is being shown something. */
    let lock = null;
    const keepOn = async () => { if ((!presenter && !kiosk) || document.visibilityState !== 'visible') return; try { const got = await navigator.wakeLock?.request('screen'); if (destroyed) got?.release(); else lock = got; } catch (e) { /* not here, or not allowed */ } };
    document.addEventListener('visibilitychange', keepOn);
    keepOn();

    // A widget runs an action, or says what was done in it, for something inside itself.
    el.addEventListener('fmdp:action', (event) => { if (!linked) runAction(obj(event.detail), event.target.closest?.('[data-node-id]') || event.target); });
    el.addEventListener('fmdp:activity', (event) => { if (linked) return; const { type, ...data } = obj(event.detail); if (type) note(String(type), { node: event.target.closest?.('[data-node-id]')?.getAttribute('data-node-id') || '', ...data }); });
    // A choice made in a 3D view is the same choice a card on the slide makes.
    let picked = 0;
    el.addEventListener('fmdp:input', async (event) => {
      if (linked || !opts.live || obj(opts.live).readonly === true) return;
      const input = obj(event.detail);
      note('choice', { what: String(input.group || input.addon || ''), value: String(input.option ?? input.selected ?? '') });
      // It shows on the cards and in the prices at once, as a tapped card does; the answer replaces it.
      const before = liveState, ticket = ++picked;
      if (root.FMDocParts?.applyInput) { liveState = root.FMDocParts.applyInput(JSON.parse(JSON.stringify(liveState)), input); share(null); }
      let after = before;
      try { const result = await obj(opts.live).onInput?.(input, position()); if (result && typeof result === 'object') after = result; } catch (error) { try { obj(opts.live).onError?.(error); } catch (e) { /* host callback */ } }
      if (ticket === picked) { liveState = after; share(null); }
    });
    const whereDown = (event) => { inside = el.contains(event.target); };
    el.addEventListener('click', onClick, true);
    el.addEventListener('keydown', onEnter, true);
    el.addEventListener('keydown', onKey);
    el.addEventListener('focusout', onLost);
    document.addEventListener('pointerdown', whereDown, true);
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('wheel', onWheel, { passive: false });
    if (kiosk) el.addEventListener('contextmenu', (event) => event.preventDefault());
    edge.addEventListener('pointerenter', (event) => { if (event.pointerType === 'mouse') revealControls(); });
    top.addEventListener('pointerenter', () => revealControls(true));
    top.addEventListener('pointerleave', () => revealControls());

    // ------------------------------------------------------------- render
    /** Finds everything a tap does something on: on a slide, and in the open pop-up. */
    function wireIn(host, page) {
      model.walkNodes({ pages: [page] }, (node) => {
        const props = obj(node.props), action = obj(props.action);
        if (!action.type && !props.group && props.hidden !== true) return;
        const target = nodeEl(host, node.id);
        if (props.group) target?.setAttribute('data-fmdp-group', String(props.group));
        if (props.hidden === true) { waiting.add(node.id); if (!tapped.has(node.id)) { target?.setAttribute('data-fmdp-hidden', ''); target?.setAttribute('data-fmdp-off', ''); } }
        if (!action.type) return;
        actions.set(node.id, action);
        if (!target) return;
        target.setAttribute('data-part-action', String(action.type)); target.setAttribute('role', 'button'); target.tabIndex = 0;
      });
    }
    const wireSlide = (slide) => wireIn(slide.host, slide.page);
    const wirePopup = () => { if (popup) wireIn(popup.box, popup.page); };
    /** Selections, prices and the review are assemblies wired to the live state. */
    function attachParts(host, document, slide) {
      if (!root.FMDocParts || !opts.live) return null;
      const attached = root.FMDocParts.attach(host, {
        document, state: liveState, readonly: obj(opts.live).readonly === true, navigate,
        onInput: async (input) => {
          note('choice', { what: String(input.group || input.addon || ''), value: String(input.option ?? input.selected ?? '') });
          // What was pressed shows everywhere at once; the answer replaces it.
          const before = liveState;
          liveState = attached.state();
          share(host);
          try {
            const result = await obj(opts.live).onInput?.(input, position());
            liveState = result && typeof result === 'object' ? result : before;
            return result;
          } catch (error) { liveState = before; throw error; }
          finally { share(host); renderPrices(); }
        },
        onError: obj(opts.live).onError
      });
      return attached;
    }
    /** A choice made in one place shows everywhere: the other slides, the open pop-up and the 3D views. */
    function share(except) {
      slides.forEach((slide) => { if (slide.host !== except) slide.parts?.update({ state: liveState }); });
      if (popup && except !== popup.box) popup.parts?.update({ state: liveState });
      el.querySelectorAll('[data-fmdp-commands]').forEach((node) => node.dispatchEvent(new CustomEvent('fmdp:state', { detail: liveState })));
      renderPrices();
      tools?.state?.();
    }
    /** Which slides are kept back changed: the place stays, on the same slide or the next one there is. */
    function keep(ids) {
      const at = obj(pages()[pageIndex]).id, all = every(), from = all.findIndex((page) => page.id === at);
      keptBack = new Set(arr(ids).map(String));
      moveTo(at, all, from);
    }
    function moveTo(id, all, from) {
      let index = pages().findIndex((page) => page.id === id);
      if (index < 0) { index = pages().findIndex((page) => all.findIndex((entry) => entry.id === page.id) > from); if (index < 0) index = pages().length - 1; stepIndex = 0; }
      pageIndex = Math.max(0, index);
      stepIndex = clamp(stepIndex, 0, stepCount(pageIndex));
      ready = drawAll().then(() => announce());
    }
    fit();
    let ready = drawAll().then(() => {});
    const started = firstUp.then(() => {
      if (destroyed) return;
      announce();
      speak();
      note('slide');
      awake();
      const steps = stepsOf(pageIndex);
      if (stepIndex === 0 && steps[0] && steps[0].auto) {
        if (reduced()) { stepIndex = rest(pageIndex, 0); applyState(slideOf(pageIndex), stepIndex); announce(); }
        else autoTimer = setTimeout(playStep, 350);
      }
    });
    if (controls && !opts.inside) setTimeout(() => { if (!destroyed) (root.requestIdleCallback || setTimeout)(() => needTools(), { timeout: 3000 }); }, 1200);
    if (opts.autofocus !== false) setTimeout(() => { if (!destroyed) el.focus({ preventScroll: true }); }, 0);

    return {
      element: el,
      ready: () => Promise.all([ready, started]).then(() => {}),
      /** The slide to start on can be seen; the others are still being drawn. */
      first: () => started,
      next, back, goTo, position, fullscreen,
      navigate,
      /** The live state as the slides currently show it. */
      state: () => slideOf(pageIndex)?.parts?.state() || liveState,
      /** New live state from outside (no re-render), e.g. another device changed a choice. */
      setState(state) { liveState = obj(state); share(null); },
      /** Open or close a pop-up; run any action (firstmate-present-actions.js). */
      open: (pageId) => openPopup(String(pageId || ''), null), close: () => closePopup(), dismiss, over, run: (action) => runAction(action, null),
      /** One of the presenter's tools: 'menu', 'draw', 'pointer', 'black', 'notes', 'send'. */
      say: (message) => { withTools((ready) => ready.toast(String(message))); },
      tool: (name) => new Promise((resolve) => withTools((ready) => { ready[name]?.(null); resolve(); })),
      zoom: (k) => { const box = el.getBoundingClientRect(); zoomAt(Number(k) || 1, box.left + box.width / 2, box.top + box.height / 2); },
      keptBack: () => Array.from(keptBack), keep,
      /** Re-render with a new document or data without losing the place. */
      update(nextOptions) {
        const at = obj(pages()[pageIndex]).id, all = every(), from = all.findIndex((page) => page.id === at);
        const given = obj(nextOptions);
        opts = Object.assign({}, opts, given);
        if (given.keptBack) keptBack = new Set(arr(given.keptBack).map(String));
        if (['theme', 'themeContext', 'widgetContext', 'widgetRegistry', 'mediaUrl', 'capabilities'].some((name) => name in given)) drawn += 1;
        if (given.live && obj(given.live).state) { liveState = obj(given.live.state); share(null); }
        listed = null;
        stop();
        closePopup({ animate: false });
        actions = new Map(); waiting = new Set();
        slides.forEach((slide) => { const page = pages().find((entry) => String(entry.id) === slide.id); if (page) wireIn(slide.host, page); });
        moveTo(at, all, from);
        return ready;
      },
      /**
       * What the server says now (a presentation as /v1/document-modules answers it). A choice can bring a slide or take
       * one away (its rule); only those are drawn, and the one that is shown stays where it is.
       */
      sync(presentation) {
        const p = obj(presentation), kept = arr(p.kept_back).map((entry) => String(obj(entry).id || entry));
        const ids = (document) => arr(obj(document).pages).map((page) => page.id).join('|');
        const other = p.layout && ids(p.layout) !== ids(opts.document), moved = kept.slice().sort().join('|') !== Array.from(keptBack).sort().join('|');
        if (other) this.update({ document: p.layout, widgetData: obj(p.widgetData), keptBack: kept });
        else if (moved) keep(kept);
      },
      destroy() {
        if (destroyed) return;
        closePopup({ animate: false });
        linked?.player?.destroy();
        tell(pageElOf(shown), 'fmdp:hidden');
        destroyed = true;
        stop();
        clearTimeout(hideControls); clearTimeout(idle);
        reveals?.disconnect(); unfollow?.();
        tools?.destroy();
        document.removeEventListener('visibilitychange', keepOn);
        try { lock?.release(); } catch (e) { /* already released */ }
        resize?.disconnect(); document.removeEventListener('pointerdown', whereDown, true);
        slides.forEach(drop);
        el.remove();
      }
    };
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function CSS_ESCAPE(value) {
    return String(value ?? '').replace(/["\\]/g, '\\$&');
  }

  return { mount, loadTools, pageSteps, pageTransition, stateAtStep, TRANSITIONS, EFFECTS, DIRECTIONS };
});

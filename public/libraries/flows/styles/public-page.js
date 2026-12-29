/* libraries/flows/styles/public-page.js
 * The `public_page` style (docs/architecture/flows.md, "Styles" and "Forms are public flows"; flows-build-plan.md,
 * phase 3): a website form, embedded on any site, a FirstMate site or its share link, played as a public flow.
 *
 *   FirstMatePublicPage.play({ flow, wrap, mount, transport, emit, track })   // the forms embed hands a live form here
 *
 * Its params are a form's presentation (v1/flows/decode/form-v1.ts `formStyleParams`): the header (plain, a color band,
 * centered), the brand's colors and font, corners, progress (bar, dots, none), one step at a time or every step on a
 * page, the button labels, the fine print and the success screen. The style owns all of that; the blocks
 * (libraries/flows/blocks/public.js) draw only themselves.
 *
 * A public run is kept here, in the visitor's browser: nothing about a visitor is stored before they submit. The page
 * walks the flow from its start, an answer counting only while its block shows (`when`, the one condition contract,
 * libraries/conditions/conditions.js), a step with nothing shown skipped; Submit sends the answers and the path, and
 * the server replays that path against the published flow before it saves anything (v1/flows/runs.ts `replayPath`).
 * What is drawn, and every request, is what the forms embed drew and sent, so a form looks and behaves the same.
 *
 * Keep this file ASCII-only (use \u escapes): it is served to pages of any character encoding.
 */
(function(){
  const root = window;
  if (root.FirstMatePublicPage) return;
  const FONT_URLS = {
    Montserrat: 'Montserrat:wght@400;500;600;700;800',
    Inter: 'Inter:wght@400;500;600;700',
    Roboto: 'Roboto:wght@400;500;700',
    'Open Sans': 'Open+Sans:wght@400;600;700',
    Lato: 'Lato:wght@400;700;900',
    Poppins: 'Poppins:wght@400;500;600;700',
    'Source Sans 3': 'Source+Sans+3:wght@400;600;700'
  };
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  // The visitor's own time zone: a company that has not set one books and shows times in it, not in UTC.
  const visitorZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
  const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const SCRIPT_SRC = document.currentScript?.src || '';

  function ensureFont(font){
    // Company fonts are not limited to the built-in list; anything else is requested by family name.
    const spec = FONT_URLS[font] || (/^[A-Za-z0-9 ]{1,80}$/.test(font) ? `${font.replace(/ /g, '+')}:wght@400;500;600;700;800` : '');
    if (!spec || document.querySelector(`link[data-fm-form-font="${CSS.escape(font)}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?family=${spec}&display=swap`;
    link.dataset.fmFormFont = font;
    document.head.appendChild(link);
  }
  function readableOn(hex){
    const match = /^#([0-9a-f]{6})$/i.exec(clean(hex));
    if (!match) return '#ffffff';
    const [r, g, b] = [0, 2, 4].map((index) => parseInt(match[1].slice(index, index + 2), 16) / 255).map((channel) => channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.55 ? '#111827' : '#ffffff';
  }
  let pickerLoading = null;
  function ensurePicker(){
    if (root.FirstMateTimePicker) return Promise.resolve();
    return pickerLoading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      try { script.src = new URL('../../appointment-booking/availability.js', SCRIPT_SRC || new URL('/libraries/flows/styles/public-page.js', location.href)).href; } catch { script.src = '/libraries/appointment-booking/availability.js'; }
      script.onload = resolve;
      script.onerror = () => { pickerLoading = null; script.remove(); reject(new Error('Could not load the calendar.')); };
      document.head.append(script);
    });
  }

  /** The frame's CSS (the blocks' is in public.js): the card, header, progress, buttons and the success screen. */
  const FRAME_CSS = `
:host{display:block;max-width:100%}
*{box-sizing:border-box}
.ff{--ff-primary:#2563eb;--ff-on-primary:#fff;--ff-text:#111827;--ff-bg:#fff;--ff-radius:16px;--ff-field-radius:10px;
  --ff-muted:color-mix(in srgb,var(--ff-text) 60%,var(--ff-bg));--ff-line:color-mix(in srgb,var(--ff-text) 16%,var(--ff-bg));--ff-soft:color-mix(in srgb,var(--ff-primary) 7%,var(--ff-bg));
  --ff-ring:color-mix(in srgb,var(--ff-primary) 18%,transparent);--ff-pad:32px;
  container-type:inline-size;max-width:720px;margin:0 auto;background:var(--ff-bg);color:var(--ff-text);border:1px solid color-mix(in srgb,var(--ff-text) 9%,var(--ff-bg));border-radius:var(--ff-radius);
  box-shadow:0 1px 3px rgba(16,24,40,.05),0 20px 48px -16px rgba(16,24,40,.18);overflow:hidden;font-size:15px;line-height:1.55;text-align:left;
  -webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
.ff.wide{max-width:920px}
.ff[data-corners=square]{--ff-radius:0px;--ff-field-radius:0px}
.ff[data-corners=round]{--ff-radius:24px;--ff-field-radius:14px}
.ff[data-header=band] .ff-head{margin:calc(-1 * var(--ff-pad)) calc(-1 * var(--ff-pad)) 26px;padding:28px var(--ff-pad);background:var(--ff-primary);color:var(--ff-on-primary);border-bottom:0}
.ff[data-header=band] .ff-head h2,.ff[data-header=band] .ff-head .ff-sub{color:inherit}
.ff[data-header=band] .ff-head .ff-sub{opacity:.88}
.ff[data-header=band] .ff-logo{background:#fff;border-radius:10px;padding:8px 10px;box-sizing:content-box}
.ff[data-header=centered] .ff-head{align-items:center;text-align:center}
.ff[data-header=centered] .ff-logo{align-self:center}
.ff-step{animation:ff-in .24s ease}
@keyframes ff-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.ff-progress-row{display:flex;align-items:center;gap:14px;padding:24px var(--ff-pad) 0}
.ff-progress{flex:1;height:6px;border-radius:99px;background:color-mix(in srgb,var(--ff-primary) 13%,var(--ff-bg));overflow:hidden}
.ff-progress i{display:block;height:100%;border-radius:inherit;background:var(--ff-primary);transition:width .35s cubic-bezier(.2,.8,.2,1)}
.ff-count{flex:0 0 auto;font-size:12.5px;font-weight:600;color:var(--ff-muted);font-variant-numeric:tabular-nums}
.ff-dots{display:flex;gap:6px;justify-content:center;padding:22px 24px 0}
.ff-dots button,.ff-dots span{width:8px;height:8px;border-radius:99px;border:0;padding:0;background:var(--ff-line);transition:width .25s ease,background .25s ease}
.ff-dots .on{background:var(--ff-primary);width:22px}
.ff-dots button{cursor:pointer}
.ff-body{padding:28px var(--ff-pad) 4px}
.ff-head{display:flex;flex-direction:column;gap:8px;margin-bottom:26px;padding-bottom:24px;border-bottom:1px solid color-mix(in srgb,var(--ff-text) 9%,var(--ff-bg))}
.ff-logo{display:block;height:auto;max-height:48px;max-width:200px;object-fit:contain;align-self:flex-start;margin-bottom:10px}
.ff h2{margin:0;font-size:27px;line-height:1.2;font-weight:700;letter-spacing:-.02em}
.ff h3{margin:0;font-size:19px;line-height:1.3;font-weight:700;letter-spacing:-.01em}
.ff h3:focus{outline:none}
.ff p{margin:0}
.ff-sub{color:var(--ff-muted);font-size:15px;line-height:1.55}
.ff-step{display:grid;gap:22px}
.ff-step+.ff-step{margin-top:30px;padding-top:30px;border-top:1px solid var(--ff-line)}
.ff-step-head{display:grid;gap:5px}
.ff-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:24px var(--ff-pad) 28px}
.ff-btn{font:inherit;font-weight:700;font-size:15px;line-height:1.2;min-height:48px;border-radius:var(--ff-field-radius);padding:13px 24px;border:1px solid transparent;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:filter .15s,opacity .15s,box-shadow .15s,transform .15s,background .15s,border-color .15s}
.ff-btn.primary{background:var(--ff-primary);color:var(--ff-on-primary);margin-left:auto;min-width:140px;box-shadow:0 1px 2px rgba(16,24,40,.1),0 4px 12px -4px color-mix(in srgb,var(--ff-primary) 55%,transparent)}
.ff-btn.primary:hover:not([disabled]){filter:brightness(1.07);box-shadow:0 1px 2px rgba(16,24,40,.1),0 8px 18px -6px color-mix(in srgb,var(--ff-primary) 65%,transparent)}
.ff-btn.primary:active:not([disabled]){transform:translateY(1px)}
.ff-btn.ghost{background:transparent;color:var(--ff-text);border-color:var(--ff-line);padding:13px 20px}
.ff-btn.ghost:hover:not([disabled]){background:color-mix(in srgb,var(--ff-text) 4%,var(--ff-bg))}
.ff-btn[disabled]{opacity:.55;cursor:not-allowed}
.ff-btn:focus-visible{outline:3px solid color-mix(in srgb,var(--ff-primary) 35%,transparent);outline-offset:2px}
.ff-fine{padding:0 var(--ff-pad) 26px;font-size:12px;color:var(--ff-muted);line-height:1.5}
.ff-banner{margin:4px var(--ff-pad) 0;padding:12px 14px;border-radius:var(--ff-field-radius);background:#fef2f2;border:1px solid #fecaca;color:#b42318;font-size:13.5px;font-weight:600}
.ff-hp{position:absolute!important;left:-9999px!important;width:1px;height:1px;overflow:hidden}
.ff-done{min-height:var(--ff-done-min,0px);padding:52px var(--ff-pad) 48px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center;animation:ff-in .3s ease}
.ff-done>*{max-width:100%}
.ff-done h2{margin-top:6px}
.ff-done>p{max-width:46ch;color:var(--ff-muted)}
.ff-check{width:64px;height:64px;flex:0 0 auto;border-radius:99px;background:var(--ff-primary);color:var(--ff-on-primary);display:grid;place-items:center;box-shadow:0 0 0 8px color-mix(in srgb,var(--ff-primary) 13%,var(--ff-bg))}
.ff-check svg{width:30px;height:30px}
.ff-when{display:flex;align-items:center;gap:14px;width:min(100%,460px);margin-top:8px;padding:16px 18px;text-align:left;border:1px solid color-mix(in srgb,var(--ff-primary) 22%,var(--ff-bg));border-radius:calc(var(--ff-field-radius) + 2px);background:var(--ff-soft)}
.ff-when-icon{flex:0 0 auto;width:44px;height:44px;border-radius:10px;display:grid;place-items:center;background:var(--ff-primary);color:var(--ff-on-primary)}
.ff-when-icon svg{width:22px;height:22px}
.ff-when-text{display:grid;gap:2px;min-width:0}
.ff-when-text small{font-size:11.5px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--ff-primary)}
.ff-when-text strong{font-size:16px;line-height:1.35;font-weight:700}
.ff-when-text span{font-size:13px;color:var(--ff-muted)}
.ff-range{font-size:36px;line-height:1.1;font-weight:800;color:var(--ff-primary);letter-spacing:-.02em}
.ff-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;width:100%;margin-top:6px;text-align:left}
.ff-option{padding:18px;border:1px solid var(--ff-line);border-radius:var(--ff-field-radius);background:#fff;color:#111827}
.ff-option b{display:block;font-size:14.5px;font-weight:700;color:#344054}
.ff-option strong{display:block;margin-top:6px;font-size:19px;line-height:1.3;color:var(--ff-primary)}
.ff-option small{display:block;margin-top:6px;font-size:12.5px;color:#6b7280;line-height:1.45}
.ff-done .ff-note{max-width:52ch}
.ff-cta{display:inline-flex;text-decoration:none;margin:6px 0 0!important}
.ff-preview-tag{display:inline-block;padding:3px 9px;border-radius:99px;background:#fef3c7;color:#92400e;font-size:11.5px;font-weight:700}
.ff-state{padding:40px 28px;text-align:center;color:var(--ff-muted);font-weight:600}
@container (max-width:560px){
  .ff{--ff-pad:20px}
  .ff-body{padding-top:22px}.ff-progress-row{padding-top:20px}.ff-foot{padding:20px var(--ff-pad) 22px}.ff-fine{padding-bottom:22px}
  .ff-head{margin-bottom:22px;padding-bottom:20px}.ff-logo{max-height:40px}
  .ff h2{font-size:23px}.ff h3{font-size:18px}.ff-range{font-size:30px}
  .ff-btn.primary{flex:1}
  .ff-done{padding:40px var(--ff-pad) 36px}
}
@media (prefers-reduced-motion:reduce){.ff *,.ff{transition:none!important;animation:none!important}}
`;

  /** The style's params as a form's presentation, the shape the frame draws from. */
  function presentationOf(params = {}){
    const pick = (keys) => Object.fromEntries(keys.filter((key) => params[key] !== undefined).map((key) => [key, params[key]]));
    return {
      ...pick(['headline', 'subheadline', 'start_label', 'next_label', 'back_label', 'submit_label', 'fine_print', 'layout', 'progress']),
      style: pick(['header', 'corners', 'use_company_colors', 'primary_color', 'text_color', 'background_color', 'use_company_font', 'font_family', 'logo_enabled', 'logo_url']),
      success: isObject(params.success) ? params.success : {}
    };
  }

  /**
   * Plays a public flow into `wrap` (the embed's `.ff` element in its shadow root). `transport` is the embed's:
   * availability, measure, submit and activity, against the form's public routes (or the staff routes). Returns the
   * same controller the embed returns.
   *
   * `preview` and `edit` are the form editor's (apps/settings/form-editor.js); a visitor's page never passes them. With
   * `edit` ({ painted(wrap), measurement(item) }) every step and block is drawn whatever its conditions say, nothing is
   * measured or focused, and `draw(flow, { step, result })` shows one page of a draft, or its thank-you page.
   */
  function play(options){
    const Blocks = root.FirstMatePublicBlocks;
    const Conditions = root.FirstMateConditions;
    const { wrap, mount, transport } = options;
    let flow = options.flow;
    const emit = options.emit || (() => {});
    const track = options.track || (() => {});
    const preview = options.preview === true;
    const edit = preview && options.edit || null;
    let presentation = presentationOf(flow.style?.params);
    // The frame's CSS and the blocks', in the shadow root the embed made.
    const sheet = wrap.getRootNode()?.querySelector?.('style');
    if (sheet) sheet.textContent = FRAME_CSS + Blocks.css;

    const state = { answers: {}, measurements: {}, errors: {}, step: 0, busy: false, banner: '', result: null, submissionId: '' };
    let picker = null;
    let advance = 0;
    let pickerClosing = false;
    let destroyed = false;
    const closePicker = () => { pickerClosing = true; try { picker?.destroy(); } finally { pickerClosing = false; picker = null; } };
    // Address suggestions on the fields on screen; a repaint draws new fields.
    let suggestions = [];
    const closeSuggestions = () => { for (const entry of suggestions) entry.destroy(); suggestions = []; };

    let stepById = new Map(flow.steps.map((step) => [step.id, step]));
    const allBlocks = () => flow.steps.flatMap((step) => step.blocks || []);
    const itemOf = new Map();
    const item = (block) => { if (!itemOf.has(block)) itemOf.set(block, Blocks.item(block)); return itemOf.get(block); };
    const holds = (when, answers) => when === undefined || when === null || Conditions.evaluate(when, { answers });
    /** Where a step goes on (a form's steps go on in order; branches use the one condition contract). */
    function nextOf(step, answers){
      const next = step.next;
      if (!next) return null;
      if (typeof next === 'string') return next;
      for (const branch of next.branches || []) if (holds(branch.when, answers)) return branch.to === '$finish' ? null : branch.to;
      return next.otherwise === '$finish' ? null : next.otherwise || null;
    }
    /**
     * What is on screen, decided exactly as the server replays it: the flow is walked from its start, blocks in order,
     * and an answer only counts while its block is shown. A step with nothing shown is skipped.
     */
    function shown(){
      if (edit) return flow.steps.map((step) => ({ step, items: step.blocks || [] }));
      const answers = {};
      for (const block of allBlocks()) if (block.kind === 'property_measurement' && block.key && state.answers[block.key] !== undefined) answers[block.key] = state.answers[block.key];
      const steps = [];
      const seen = new Set();
      let at = flow.start;
      for (let guard = 0; at && guard < 80 && !seen.has(at); guard++) {
        seen.add(at);
        const step = stepById.get(at);
        if (!step) break;
        if (holds(step.when, answers)) {
          const items = [];
          for (const block of step.blocks || []) {
            if (!holds(block.when, answers)) continue;
            items.push(block);
            if (block.key && block.kind !== 'property_measurement' && state.answers[block.key] !== undefined) answers[block.key] = state.answers[block.key];
          }
          if (items.length) steps.push({ step, items });
        }
        at = nextOf(step, answers);
      }
      return steps;
    }
    const visibleSteps = () => shown().map((entry) => entry.step);
    const visibleItems = (step) => shown().find((entry) => entry.step === step)?.items || [];
    const paged = () => presentation.layout !== 'page';
    const addressFor = (entry) => {
      const param = entry.address_param || allBlocks().find((block) => block.kind === 'ask' && block.input === 'address')?.key;
      return clean(param ? state.answers[param] : '');
    };
    const view = () => edit ? { answers: {}, errors: {}, measurements: Object.fromEntries(allBlocks().filter((block) => block.kind === 'property_measurement').map((block) => [block.id, edit.measurement(block.id)])), addressFor: (entry) => edit.measurement(entry.id).address }
      : { answers: state.answers, errors: state.errors, measurements: state.measurements, addressFor };

    function applyTheme(){
      const style = presentation.style || {};
      const primary = /^#[0-9a-f]{6}$/i.test(clean(style.primary_color)) ? style.primary_color : '#2563eb';
      wrap.style.setProperty('--ff-primary', primary);
      wrap.style.setProperty('--ff-on-primary', readableOn(primary));
      if (/^#[0-9a-f]{6}$/i.test(clean(style.text_color))) wrap.style.setProperty('--ff-text', style.text_color);
      if (/^#[0-9a-f]{6}$/i.test(clean(style.background_color))) wrap.style.setProperty('--ff-bg', style.background_color);
      wrap.dataset.corners = style.corners || 'soft';
      wrap.dataset.header = style.header || 'plain';
      const font = clean(style.font_family) || 'Montserrat';
      ensureFont(font);
      wrap.style.fontFamily = `${JSON.stringify(font)},system-ui,-apple-system,"Segoe UI",Arial,sans-serif`;
      wrap.classList.toggle('wide', allBlocks().some((block) => block.kind === 'appointment'));
    }

    function validateStep(step){
      let first = null;
      for (const block of visibleItems(step)) {
        const message = Blocks.validate(block, state.answers[block.key]);
        if (message) { state.errors[block.id] = message; first ||= block; }
        else delete state.errors[block.id];
      }
      return first;
    }
    const onScreen = (block) => wrap.querySelector(`[data-item="${CSS.escape(block.id)}"]`);
    const measuring = (step) => visibleItems(step).some((block) => block.kind === 'property_measurement' && addressFor(item(block)) && (!state.measurements[block.id] || state.measurements[block.id].loading || state.measurements[block.id].address !== addressFor(item(block))));
    const waiting = () => !edit && (paged() ? [visibleSteps()[state.step]] : visibleSteps()).some((step) => step && measuring(step));
    function refreshMeasurement(block){
      const el = onScreen(block);
      if (!el) return;
      el.outerHTML = Blocks.markup(block, view());
      const button = wrap.querySelector('button[type=submit]');
      if (button) button.disabled = state.busy || waiting();
    }

    function stepMarkup(step, index, showHead){
      const head = showHead && (step.title || step.subtitle)
        ? `<div class="ff-step-head">${step.title ? `<h3 tabindex="-1" data-step-title>${esc(step.title)}</h3>` : ''}${step.subtitle ? `<p class="ff-sub">${esc(step.subtitle)}</p>` : ''}</div>` : '';
      return `<section class="ff-step" data-step="${esc(step.id)}" data-index="${index}">${head}${visibleItems(step).map((block) => Blocks.markup(block, view())).join('')}</section>`;
    }
    function paint(focusTitle = false){
      if (destroyed) return;
      closePicker();
      closeSuggestions();
      if (state.result) return paintResult();
      const steps = visibleSteps();
      painted = signature();
      if (!steps.length) { wrap.innerHTML = '<div class="ff-state">This form has no questions yet.</div>'; return; }
      state.step = Math.max(0, Math.min(steps.length - 1, state.step));
      const isPaged = paged();
      const last = !isPaged || state.step === steps.length - 1;
      const logo = presentation.style?.logo_enabled !== false ? Blocks.safeUrl(presentation.style?.logo_url) : '';
      const intro = (!isPaged || state.step === 0) && (logo || presentation.headline || presentation.subheadline)
        ? `<div class="ff-head">${logo ? `<img class="ff-logo" src="${esc(logo)}" alt="">` : ''}${presentation.headline ? `<h2>${esc(presentation.headline)}</h2>` : ''}${presentation.subheadline ? `<p class="ff-sub">${esc(presentation.subheadline)}</p>` : ''}</div>` : '';
      const progress = !isPaged || steps.length < 2 || presentation.progress === 'none' ? ''
        : presentation.progress === 'dots'
          ? `<div class="ff-dots" aria-hidden="${preview ? 'false' : 'true'}">${steps.map((_, index) => `<span class="${index === state.step ? 'on' : ''}"></span>`).join('')}</div>`
          : `<div class="ff-progress-row"><div class="ff-progress" role="progressbar" aria-valuemin="1" aria-valuemax="${steps.length}" aria-valuenow="${state.step + 1}" aria-label="Step ${state.step + 1} of ${steps.length}"><i style="width:${Math.round(((state.step + 1) / steps.length) * 100)}%"></i></div><span class="ff-count" aria-hidden="true">${state.step + 1} / ${steps.length}</span></div>`;
      const busyHere = waiting();
      wrap.innerHTML = `
        ${progress}
        <form novalidate>
          <div class="ff-body">${intro}${isPaged ? stepMarkup(steps[state.step], state.step, true) : steps.map((step, index) => stepMarkup(step, index, steps.length > 1)).join('')}</div>
          <div class="ff-hp" aria-hidden="true"><label>Website<input type="text" name="website_url" tabindex="-1" autocomplete="off"></label></div>
          ${state.banner ? `<div class="ff-banner" role="alert">${esc(state.banner)}</div>` : ''}
          <div class="ff-foot">
            ${isPaged && state.step > 0 ? `<button type="button" class="ff-btn ghost" data-back ${state.busy ? 'disabled' : ''}>${esc(presentation.back_label || 'Back')}</button>` : ''}
            <button type="submit" class="ff-btn primary" ${state.busy || busyHere ? 'disabled' : ''}>${esc(state.busy ? 'Sending\u2026' : last ? (presentation.submit_label || 'Submit') : (state.step === 0 && presentation.start_label) || presentation.next_label || 'Next')}</button>
          </div>
          ${last && presentation.fine_print ? `<div class="ff-fine">${esc(presentation.fine_print)}</div>` : ''}
        </form>`;
      bind(steps);
      if (edit) { edit.painted(wrap); return; }
      for (const step of isPaged ? [steps[state.step]] : steps) track('step', step.id);
      if (focusTitle) wrap.querySelector('[data-step-title]')?.focus({ preventScroll: true });
    }

    function setAnswer(block, value){
      track('start');
      if (value === undefined || value === '' || (Array.isArray(value) && !value.length)) delete state.answers[block.key];
      else state.answers[block.key] = value;
      // An error goes as soon as the answer is right (not before: a half-typed phone number keeps its message).
      if (state.errors[block.id] && !Blocks.validate(block, state.answers[block.key])) {
        delete state.errors[block.id];
        const el = onScreen(block);
        el?.querySelector('.ff-error')?.remove();
        el?.querySelectorAll('[aria-invalid]').forEach((input) => input.removeAttribute('aria-invalid'));
        return true;
      }
      return false;
    }
    const signature = () => visibleSteps().map((step) => `${step.id}:${visibleItems(step).map((block) => block.id).join(',')}`).join('|');
    let painted = '';

    function bind(steps){
      const form = wrap.querySelector('form');
      const byId = new Map(allBlocks().map((block) => [block.id, block]));
      for (const el of wrap.querySelectorAll('[data-item]')) {
        const block = byId.get(el.dataset.item);
        if (!block) continue;
        const kind = item(block).kind;
        const refresh = (before, hadError) => { if (hadError || before !== signature()) paint(); };
        if (kind === 'contact') {
          el.querySelectorAll('[data-contact]').forEach((input) => input.addEventListener('input', (event) => {
            // A phone number is laid out as it is typed (not while deleting, so a bracket or dash can be removed).
            if (input.dataset.contact === 'phone' && !String(event.inputType || '').startsWith('delete')) formatPhoneField(input);
            const next = { ...(isObject(state.answers[block.key]) ? state.answers[block.key] : {}) };
            if (clean(input.value)) next[input.dataset.contact] = clean(input.value); else delete next[input.dataset.contact];
            setAnswer(block, Object.keys(next).length ? next : undefined);
          }));
        } else if (kind === 'select' && item(block).style !== 'dropdown' || kind === 'multi_select') {
          // Arrow keys also fire "change" while a keyboard user is still moving through the choices.
          let pointer = false;
          el.addEventListener('pointerdown', () => { pointer = true; });
          el.addEventListener('keydown', () => { pointer = false; });
          el.querySelectorAll('[data-choice]').forEach((input) => input.addEventListener('change', () => {
            const before = signature();
            const hadError = setAnswer(block, kind === 'select' ? input.value : [...el.querySelectorAll('[data-choice]:checked')].map((entry) => entry.value));
            // A lone single-choice question answers itself: move on without an extra click.
            const step = steps[state.step];
            if (pointer && kind === 'select' && paged() && state.step < steps.length - 1 && visibleItems(step).length === 1) {
              clearTimeout(advance);
              advance = setTimeout(() => { advance = 0; go(1); }, 160);
              return;
            }
            refresh(before, hadError);
          }));
        } else if (kind === 'boolean') {
          el.querySelectorAll('[data-bool]').forEach((input) => input.addEventListener('change', () => {
            const before = signature();
            refresh(before, setAnswer(block, input.value === 'true'));
          }));
        } else if (kind === 'consent') {
          el.querySelector('[data-check]')?.addEventListener('change', (event) => { if (setAnswer(block, event.target.checked ? true : undefined)) paint(); });
        } else if (kind === 'appointment') {
          mountPicker(block, el.querySelector('[data-picker]'));
        } else if (kind === 'property_measurement') {
          if (!edit) measure(block);
        } else {
          const input = el.querySelector('[data-value]');
          if (kind === 'address' && input) {
            const places = Blocks.placesAutocomplete(input, { key: options.mapsKey, onPlace: () => { input.dispatchEvent(new Event('input')); input.dispatchEvent(new Event('change')); } });
            suggestions.push(places);
            input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && places.open) event.preventDefault(); });
          }
          input?.addEventListener('input', () => { setAnswer(block, kind === 'number' ? (input.value === '' ? undefined : Number(input.value)) : input.value); });
          input?.addEventListener('change', () => { setAnswer(block, kind === 'number' ? (input.value === '' ? undefined : Number(input.value)) : clean(input.value));
            if (painted !== signature()) return paint();
            // A measurement on the same screen follows the address without repainting the form under the visitor.
            if (kind === 'address') for (const entry of allBlocks()) if (entry.kind === 'property_measurement' && onScreen(entry)) measure(entry);
          });
        }
      }
      wrap.querySelector('[data-back]')?.addEventListener('click', () => go(-1, false));
      wrap.querySelector('[data-contact=phone]')?.addEventListener('blur', (event) => formatPhoneField(event.target));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (state.busy) return;
        if (paged() && state.step < steps.length - 1) return go(1);
        submit(form);
      });
    }

    function formatPhoneField(input){
      const value = input.value;
      const formatted = Blocks.formatPhone(value);
      if (formatted === value) return;
      // The caret stays after the same digit it followed.
      const at = input.selectionStart ?? value.length;
      const digits = value.slice(0, at).replace(/\D/g, '').length;
      input.value = formatted;
      let caret = formatted.length;
      if (at < value.length) for (let index = 0, seen = 0; index < formatted.length; index++) { if (/\d/.test(formatted[index]) && ++seen === digits) { caret = index + 1; break; } }
      try { input.setSelectionRange(caret, caret); } catch {}
    }
    /** While a submission is on its way: every control is off and the button says so, without redrawing the form. */
    function lock(form){
      form.setAttribute('aria-busy', 'true');
      for (const control of form.querySelectorAll('input,select,textarea,button')) control.disabled = true;
      const button = form.querySelector('button[type=submit]');
      if (button) button.innerHTML = `<span class="ff-spin" aria-hidden="true"></span>${esc('Sending\u2026')}`;
    }

    function focusFirstError(block){
      paint();
      const el = wrap.querySelector(`[data-item="${CSS.escape(block.id)}"]`);
      el?.querySelector('input,textarea,select,button')?.focus();
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    function go(delta, validate = true){
      clearTimeout(advance);
      advance = 0;
      const steps = visibleSteps();
      if (delta > 0 && validate) {
        const failed = validateStep(steps[state.step]);
        if (failed) return focusFirstError(failed);
      }
      state.banner = '';
      state.step = Math.max(0, Math.min(visibleSteps().length - 1, state.step + delta));
      paint(true);
      emit('step', { index: state.step, id: visibleSteps()[state.step]?.id });
      const top = mount.getBoundingClientRect().top;
      if (top < 0 || top > root.innerHeight * 0.4) mount.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async function mountPicker(block, host){
      if (!host) return;
      try { await ensurePicker(); } catch (error) { host.innerHTML = `<div class="ff-note">${esc(error.message)}</div>`; return; }
      if (destroyed || !host.isConnected) return;
      host.innerHTML = root.FirstMateTimePicker.markup();
      // Inline so it outranks the picker's own default accent.
      host.style.setProperty('--fmle-primary', 'var(--ff-primary)');
      host.style.setProperty('--fmle-text', 'var(--ff-text)');
      const selected = state.answers[block.key];
      picker = root.FirstMateTimePicker.mount(host, {
        date: selected?.start_at ? `${new Date(selected.start_at).getFullYear()}-${String(new Date(selected.start_at).getMonth() + 1).padStart(2, '0')}-${String(new Date(selected.start_at).getDate()).padStart(2, '0')}` : undefined,
        loadAvailability: (date) => transport.availability(item(block), date, addressFor(item(block))),
        onChange: (slot) => {
          if (!slot) { if (!pickerClosing) { delete state.answers[block.key]; host.parentElement.querySelector('.ff-picked')?.remove(); } return; }
          const start = slot.start_at || slot.start;
          // The day and time text come from the picker and server, which speak the business's timezone.
          state.answers[block.key] = { start_at: start, label: [clean(host.querySelector('[data-selected-day]')?.textContent), clean(slot.label)].filter(Boolean).join(' \u00b7 ') };
          delete state.errors[block.id];
          host.parentElement.querySelector('.ff-error')?.remove();
          let picked = host.parentElement.querySelector('.ff-picked');
          if (!picked) { picked = document.createElement('div'); picked.className = 'ff-picked'; host.insertAdjacentElement('afterend', picked); }
          picked.textContent = `Selected: ${state.answers[block.key].label}`;
        }
      });
    }

    async function measure(block){
      const address = addressFor(item(block));
      const current = state.measurements[block.id];
      if (!address || (current && current.address === address)) return;
      const before = signature();
      state.measurements[block.id] = { address, loading: true };
      delete state.answers[block.key];
      if (!paged()) refreshMeasurement(block);
      let result;
      try { result = await transport.measure(item(block), address); }
      catch (error) { result = { measured: false, message: error.status === 429 ? error.message : '', facts: [], token: '' }; }
      if (destroyed || state.measurements[block.id]?.address !== address) return;
      state.measurements[block.id] = { ...result, address, loading: false };
      // Display-only copy so later questions can react to the measurement; the server prices its signed values.
      if (isObject(result.values)) state.answers[block.key] = result.values;
      if (paged() || before !== signature()) paint(); else refreshMeasurement(block);
    }

    async function submit(form){
      for (const [index, step] of visibleSteps().entries()) {
        const failed = validateStep(step);
        if (failed) { state.step = index; return focusFirstError(failed); }
      }
      state.busy = true;
      state.banner = '';
      const honeypot = clean(form.querySelector('[name=website_url]')?.value);
      wrap.querySelector('.ff-banner')?.remove();
      lock(form);
      const answers = {};
      const measurements = {};
      const path = [];
      for (const step of visibleSteps()) {
        path.push(step.id);
        for (const block of visibleItems(step)) {
          if (!block.key) continue;
          if (block.kind === 'property_measurement') { if (state.measurements[block.id]?.token) measurements[block.id] = state.measurements[block.id].token; continue; }
          if (state.answers[block.key] === undefined) continue;
          answers[block.key] = block.kind === 'appointment' ? { start_at: state.answers[block.key].start_at } : state.answers[block.key];
        }
      }
      state.submissionId ||= (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
      try {
        // The way the visitor went goes with the answers: the server replays it before it saves anything.
        const result = await transport.submit({ answers, measurements, path, submission_id: state.submissionId, ...(visitorZone() ? { time_zone: visitorZone() } : {}), page_url: location.href.slice(0, 2000), referrer: document.referrer.slice(0, 2000), ...(honeypot ? { website_url: honeypot } : {}) });
        state.result = result;
        state.busy = false;
        paint();
        emit('submitted', { estimate: result.estimate || null, appointment: result.appointment || null, preview, ...(result.project_id ? { project_id: result.project_id } : {}) });
        mount.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch (error) {
        state.busy = false;
        // The id is kept: if the first attempt did reach the server, the retry must resolve to it, not repeat it.
        const byKey = new Map(allBlocks().filter((block) => block.key).map((block) => [block.key, block]));
        const flagged = (error.issues || []).map((issue) => ({ block: byKey.get(issue.param) || allBlocks().find((block) => block.id === issue.item_id), message: issue.message })).filter((entry) => entry.block);
        if (flagged.length) {
          for (const entry of flagged) state.errors[entry.block.id] = entry.message;
          if (error.code === 'form_slot_unavailable') delete state.answers[flagged[0].block.key];
          const index = visibleSteps().findIndex((step) => visibleItems(step).includes(flagged[0].block));
          if (index >= 0) {
            state.step = index;
            return focusFirstError(flagged[0].block);
          }
          state.banner = flagged[0].message;
          return paint();
        }
        state.banner = error.message || 'Something went wrong. Please try again.';
        paint();
      }
    }

    function paintResult(){
      const result = state.result;
      const success = result.success || presentation.success || {};
      const estimate = isObject(result.estimate) ? result.estimate : null;
      const money = (value) => {
        try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: clean(estimate?.currency) || 'USD', maximumFractionDigits: 0 }).format(Number(value) || 0); }
        catch { return `$${Math.round(Number(value) || 0).toLocaleString()}`; }
      };
      const range = (low, high) => Number(low) === Number(high) ? money(low) : `${money(low)} \u2013 ${money(high)}`;
      const options = Array.isArray(estimate?.options) ? estimate.options : [];
      const quantity = isObject(estimate?.quantity) && Number(estimate.quantity.value) ? estimate.quantity : null;
      const appointment = isObject(result.appointment) ? result.appointment : null;
      const cta = clean(success.cta_label) && /^https:\/\//i.test(clean(success.cta_url)) ? success : null;
      const booked = appointment?.status === 'booked';
      // The thank-you keeps the height of the step it replaces (up to a point), centred, so the card does not collapse
      // to a strip inside the website's own box.
      const before = wrap.getBoundingClientRect().height;
      wrap.innerHTML = `<div class="ff-done" role="status"${before > 0 ? ` style="--ff-done-min:${Math.round(Math.min(before, 600))}px"` : ''}>
        ${result.preview && !edit ? '<span class="ff-preview-tag">Preview \u2014 nothing was submitted</span>' : ''}
        <div class="ff-check" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
        <h2 tabindex="-1">${esc(success.title || 'Thanks \u2014 we got it')}</h2>
        ${appointment ? `<div class="ff-when"><span class="ff-when-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg></span><span class="ff-when-text"><small>${booked ? 'Your appointment' : 'Requested time'}</small><strong>${esc(appointment.label)}</strong>${booked ? '' : '<span>We will confirm this time with you shortly.</span>'}</span></div>` : ''}
        ${estimate ? (options.length > 1
          ? `<div class="ff-options">${options.map((option) => `<div class="ff-option"><b>${esc(option.label)}</b><strong>${esc(range(option.low, option.high))}</strong>${option.description ? `<small>${esc(option.description)}</small>` : ''}</div>`).join('')}</div>`
          : `<div class="ff-range">${esc(range(estimate.low, estimate.high))}</div>`) : ''}
        ${!estimate && result.estimate_unavailable ? '<p class="ff-sub">We could not work out an instant estimate from these answers. We will follow up with pricing.</p>' : ''}
        ${quantity ? `<p class="ff-sub">${esc(quantity.label || 'Quantity')}: ${esc(Number(quantity.value).toLocaleString())} ${esc(quantity.unit || '')}${quantity.source === 'fallback' ? ' (a typical size \u2014 we will confirm yours)' : ''}</p>` : ''}
        ${success.body ? `<p>${esc(success.body)}</p>` : ''}
        ${cta ? `<a class="ff-btn primary ff-cta" href="${esc(cta.cta_url)}" target="_top" rel="noopener">${esc(cta.cta_label)}</a>` : ''}
        ${estimate?.disclaimer ? `<p class="ff-note">${esc(estimate.disclaimer)}</p>` : ''}
      </div>`;
      if (edit) { edit.painted(wrap); return; }
      wrap.querySelector('h2')?.focus({ preventScroll: true });
    }
    /** Another draft of the flow, in the same place. */
    function use(next){
      flow = next;
      presentation = presentationOf(flow.style?.params);
      stepById = new Map(flow.steps.map((step) => [step.id, step]));
      itemOf.clear();
      applyTheme();
    }

    applyTheme();
    if (!edit) paint();
    return {
      mount,
      flow: () => flow,
      /** Preview: swap in an edited draft, keeping the visitor's place and answers. */
      update(next){
        if (!preview || !next) return;
        const stepId = visibleSteps()[state.step]?.id;
        use(next);
        Object.assign(state, { errors: {}, result: null });
        const index = visibleSteps().findIndex((step) => step.id === stepId);
        if (index >= 0) state.step = index;
        paint();
      },
      /** Edit: this draft, at this step, or its thank-you page with `result`. */
      draw(next, { step = '', result = null } = {}){
        if (!edit) return;
        use(next);
        state.result = result;
        state.step = Math.max(0, flow.steps.findIndex((entry) => entry.id === step));
        paint();
      },
      goToStep(stepId){
        const hadResult = !!state.result;
        state.result = null;
        const index = visibleSteps().findIndex((step) => step.id === stepId);
        if (index >= 0 && index !== state.step) { state.step = index; paint(); }
        else if (hadResult) paint();
        if (!paged()) wrap.querySelector(`[data-step="${CSS.escape(stepId)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      },
      reset(){
        Object.assign(state, { answers: {}, measurements: {}, errors: {}, step: 0, busy: false, banner: '', result: null, submissionId: '' });
        paint();
      },
      destroy(){ destroyed = true; closePicker(); closeSuggestions(); }
    };
  }

  root.FirstMatePublicPage = Object.freeze({ play, presentationOf, css: FRAME_CSS });

  // In the platform's flow player (the editor's style picker and previews), `public_page` is a style like the others:
  // the flow's steps in a card, played by the player; the website's own page is `play` above.
  const F = root.FirstMateFlows;
  if (F?.registerStyle && F.frames?.card) F.registerStyle('public_page', { mount(host, ctx){ return F.frames.card(host, ctx); } });
})();

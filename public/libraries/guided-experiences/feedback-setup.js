// The feedback setup's pages (guided experience `feedback.setup`, GP-517, docs/architecture/guided-experiences.md,
// "Feedback setup"). It replaces the Feedback System's old form workflow: three questions, each one page of tiles, the
// part named by the step's `options.part`:
//   when     when a customer is asked: when the job is done, after the final payment, when the crew closes out, or
//            only when someone asks from the project. Each timing is an organization rule (feedback/setup.ts).
//   how      how the request reaches them: text, email, the customer portal (any of them).
//   reviews  whether customers who rate high are sent on to a public review, and the review link; or keep it private.
// Each page's answer is the run's selections (`timing`, `channels`, `reviews`, `review_url`); the experience's
// completion action, feedback.setup.apply, writes them. It reads what is set up already through the publication layer
// (feedback-setup.status) to start from it, and writes nothing itself. Messages and the rest stay in Settings › Feedback.
const array = (value) => Array.isArray(value) ? value : [];
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const clean = (value) => String(value ?? '').trim();

const css = `
.gxf{display:flex;flex-direction:column;gap:14px;min-width:0;padding-bottom:6px;color:#101828}
.gxf-choice{position:relative;display:flex;align-items:flex-start;gap:12px;min-height:76px;padding:14px 42px 14px 14px;border:1px solid #e4e7ec;border-radius:14px;background:#fff;font:inherit;text-align:left;color:#101828;cursor:pointer;transition:border-color .15s,background .15s,box-shadow .2s,transform .15s;animation:gxfIn .3s cubic-bezier(.22,1,.36,1) both}
.gxf-choice:hover{border-color:#c4c9d2;transform:translateY(-1px)}
.gxf-choice:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.gxf-choice>span:not(.gxf-icon):not(.gxf-tick){display:flex;flex-direction:column;gap:3px;min-width:0}
.gxf-choice strong{font-size:14.5px;font-weight:700;line-height:1.25}
.gxf-choice small{font-size:12.5px;color:#667085;line-height:1.4}
.gxf-choice[aria-checked=true]{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.05);box-shadow:0 0 0 1px var(--primary,#d93025)}
.gxf-icon{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary,#d93025);font-size:17px}
.gxf-tick{position:absolute;top:10px;right:10px;width:22px;height:22px;border-radius:50%;border:1.5px solid #d0d5dd;display:grid;place-items:center;transition:background .15s,border-color .15s}
.gxf-tick svg{width:12px;height:12px;stroke:#fff;fill:none;stroke-width:3;opacity:0;transition:opacity .15s}
[aria-checked=true]>.gxf-tick{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
[aria-checked=true]>.gxf-tick svg{opacity:1}
.gxf-link{display:flex;flex-direction:column;gap:6px;animation:gxfIn .25s ease both}
.gxf-link[hidden]{display:none}
.gxf-link label{font-size:13px;font-weight:650;color:#344054}
.gxf-link input{height:44px;border:1px solid #d0d5dd;border-radius:11px;background:#fff;padding:0 12px;font:inherit;font-size:14px;color:#101828;outline:none;transition:border-color .15s,box-shadow .15s}
.gxf-link input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.14)}
.gxf-link input[aria-invalid=true]{border-color:#d92d20}
.gxf-link small{font-size:12.5px;color:#667085}
.gxf-loading{display:grid;place-items:center;min-height:160px}
@keyframes gxfIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.gxf *{animation:none!important;transition:none!important}}
`;
const tick = '<span class="gxf-tick gxs-choice-tick" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12 4 4 10-10"/></svg></span>';
function installStyle(){
  if (document.getElementById('gxf-css')) return;
  const style = document.createElement('style'); style.id = 'gxf-css'; style.textContent = css; document.head.append(style);
}

// Each part's choices: [id, icon, label key, label, hint key, hint]. The tiles and what the person says they picked
// (summary(), their reply in the agentic setup) both read these.
const CHOICES = {
  when: [
    ['project_completed', 'fa-flag-checkered', 'when_done', 'When the job is done', 'when_done_hint', 'The work on the project is finished.'],
    ['final_payment', 'fa-money-bill-wave', 'when_paid', 'After the final payment', 'when_paid_hint', 'Once you’re paid in full.'],
    ['crew_completed', 'fa-clipboard-check', 'when_crew', 'When the crew closes out', 'when_crew_hint', 'The crew finishes its closeout checklist.'],
    ['manual', 'fa-hand-pointer', 'when_manual', 'Only when I ask', 'when_manual_hint', 'Send it yourself from a project.']
  ],
  how: [
    ['sms', 'fa-comment-sms', 'how_sms', 'Text message', 'how_sms_hint', 'A short link to their phone.'],
    ['email', 'fa-envelope', 'how_email', 'Email', 'how_email_hint', 'A request in their inbox.'],
    ['portal', 'fa-house-user', 'how_portal', 'Customer portal', 'how_portal_hint', 'A card in their project portal.']
  ],
  reviews: [
    ['threshold', 'fa-star', 'reviews_yes', 'Ask happy customers for a review', 'reviews_yes_hint', 'Customers who rate you 4 or 5 stars get your review link.'],
    ['never', 'fa-lock', 'reviews_no', 'Keep all feedback private', 'reviews_no_hint', 'Ratings and comments come only to you.']
  ]
};
const KEYS = { when: 'timing', how: 'channels', reviews: 'reviews' };
const isUrl = (value) => { try { const url = new URL(clean(value)); return url.protocol === 'https:' || url.protocol === 'http:'; } catch (_) { return false; } };

export function mount(el, ctx){
  installStyle();
  const L = ctx.L, esc = ctx.esc;
  const T = (key, fallback) => esc(L(`gx_fbs_${key}`, fallback));
  const part = CHOICES[clean(object(ctx.options).part)] ? clean(object(ctx.options).part) : 'when';
  ctx.place?.keep?.(() => ({ page: part }));
  const selections = object(ctx.selections);
  let alive = true;
  // What is chosen on this page: what the run has, else what feedback is set up with now, else the step's default.
  const state = { timing: clean(selections.timing), channels: array(selections.channels).map(clean).filter(Boolean), reviews: clean(selections.reviews), review_url: clean(selections.review_url), ready: false };

  const named = (ids) => array(ids).map((id) => CHOICES[part].find((entry) => entry[0] === id)).filter(Boolean).map((entry) => L(`gx_fbs_${entry[2]}`, entry[3]));
  function summary(){
    if (part === 'when') return named([state.timing]).join('');
    if (part === 'how') return named(state.channels).join(', ');
    if (state.reviews === 'threshold' && state.review_url) return `${named([state.reviews]).join('')}: ${state.review_url}`;
    return named([state.reviews]).join('');
  }
  function patch(){
    if (part === 'when') return { timing: state.timing };
    if (part === 'how') return { channels: [...state.channels] };
    return { reviews: state.reviews, review_url: state.reviews === 'threshold' ? state.review_url : '' };
  }
  const report = () => ctx.change?.(patch(), summary());

  function tiles(){
    const multi = part === 'how';
    const picked = (id) => multi ? state.channels.includes(id) : state[KEYS[part]] === id;
    return `<div class="gxs-choices" style="--gxs-n:${CHOICES[part].length}" role="${multi ? 'group' : 'radiogroup'}">${CHOICES[part].map(([id, icon, key, label, hintKey, hint]) =>
      `<button type="button" class="gxf-choice gxs-choice" role="${multi ? 'checkbox' : 'radio'}" data-pick="${esc(id)}" aria-checked="${picked(id)}"><span class="gxf-icon gxs-choice-icon" aria-hidden="true"><i class="fas ${icon}"></i></span><span class="gxs-choice-text"><strong>${T(key, label)}</strong><small>${T(hintKey, hint)}</small></span>${tick}</button>`).join('')}</div>`;
  }
  function draw(){
    if (!alive) return;
    const link = part === 'reviews' ? `<div class="gxf-link" data-link ${state.reviews === 'threshold' ? '' : 'hidden'}>
      <label for="gxf-review-url">${T('reviews_link', 'Your review link')}</label>
      <input id="gxf-review-url" type="url" inputmode="url" autocomplete="url" maxlength="1000" placeholder="${T('reviews_link_placeholder', 'https://g.page/r/…/review')}" value="${esc(state.review_url)}" aria-invalid="${!!state.review_url && !isUrl(state.review_url)}">
      <small>${T('reviews_link_hint', 'Google, Facebook or any page. You can add more in Settings › Feedback.')}</small></div>` : '';
    el.innerHTML = `<div class="gxf">${tiles()}${link}</div>`;
    el.querySelectorAll('[data-pick]').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset.pick;
      if (part === 'how') state.channels = state.channels.includes(id) ? state.channels.filter((entry) => entry !== id) : [...state.channels, id];
      else state[KEYS[part]] = id;
      el.querySelectorAll('[data-pick]').forEach((tile) => tile.setAttribute('aria-checked', String(part === 'how' ? state.channels.includes(tile.dataset.pick) : state[KEYS[part]] === tile.dataset.pick)));
      const box = el.querySelector('[data-link]');
      if (box) { box.hidden = state.reviews !== 'threshold'; if (!box.hidden) { box.querySelector('input')?.focus({ preventScroll: true }); ctx.bringIntoView?.(box); } }
      report();
    }));
    el.querySelector('#gxf-review-url')?.addEventListener('input', (event) => {
      state.review_url = clean(event.target.value);
      event.target.setAttribute('aria-invalid', String(!!state.review_url && !isUrl(state.review_url)));
      report();
    });
  }

  el.innerHTML = '<div class="gxf gxf-loading"><span class="gxs-spin" aria-hidden="true"></span></div>';
  // Start from what feedback is set up with (a replay, or someone who set it up in Settings first). Without the read
  // (it failed, or the provider is not there yet) the step's own defaults are the start.
  const defaults = object(object(ctx.options).defaults);
  Promise.resolve(ctx.read ? ctx.read('feedback-setup', 'status').catch(() => null) : null).then((value) => {
    if (!alive) return;
    const current = object(value), set = object(current.answered).applied === true;
    if (!state.timing) state.timing = set && current.timing !== 'workflow' ? clean(current.timing) : clean(defaults.timing) || 'project_completed';
    if (!state.channels.length) state.channels = set && array(current.channels).length ? array(current.channels).map(clean) : array(defaults.channels).length ? array(defaults.channels).map(clean) : ['sms', 'email'];
    if (!state.reviews) state.reviews = set ? (clean(current.reviews) === 'never' ? 'never' : 'threshold') : clean(defaults.reviews) || 'threshold';
    if (!state.review_url && set) state.review_url = clean(current.review_url);
    state.ready = true;
    draw();
    report();
  });

  return {
    valid(){
      if (!state.ready) return false;
      if (part === 'when') return !!state.timing;
      if (part === 'how') return state.channels.length > 0;
      return !!state.reviews && (state.reviews === 'never' || !state.review_url || isUrl(state.review_url));
    },
    hint(){
      if (part === 'how' && state.ready && !state.channels.length) return L('gx_fbs_how_pick_one', 'Pick at least one.');
      if (part === 'reviews' && state.reviews === 'threshold' && state.review_url && !isUrl(state.review_url)) return L('gx_fbs_reviews_link_invalid', 'That doesn’t look like a link. It starts with https://');
      return '';
    },
    summary,
    destroy(){ alive = false; }
  };
}

// The Communications setup (guided experience `comms.setup`, docs/architecture/guided-experiences.md, FM-491, FM-510).
// One step that keeps its own pages, as few as it can: the start (texts, calls and email in a row, each explained in its
// tooltip, and where to start), then one done page. Choosing the business phone (texts and calls, one registration, GP-138)
// says what carrier registration (10DLC) is (GP-189: every way into it, from any page or an Overview button), then turns
// them on and goes into registration: the same workflow as Phone Settings (settings/sms-registration.js), simulated on
// development, as more pages of this step: Back on its first page returns to that explanation, Back there to the page it
// was started from, and the phone's back walks its pages first.
// Choosing email asks how it starts (FM-513, FM-590): FirstMate Mail, on at once (the default), the company's own domain,
// or one bought through FirstMate (the Domains workflow, settings/domains.js). GP-207: that workflow is drawn in this
// step as more of its pages, like registration: Back on its first page returns to the three choices, and the done page
// a choice led to goes Back to them too. An address wraps before its @, and only where it must. The done page says
// where each channel stands and offers the other one there; the
// texting plan is platform billing's own quote and checkout (FirstMatePlatformBilling.review). Every write is a published
// action run as the person (comms.setup.start). Copy is gx_ keys with English fallbacks; the library entry's options
// may replace the title (`headline`) and the line under it (`subtitle`), and say which channel a place starts with (`first`).
// Texts and calls are set up by texting-setup.js, shared with the appointment setup (FM-515), so both work the same.
// GP-27: an entry may set up email alone (`only: 'email'`, the document Send dialog's first use): it opens on the email
// page, offers nothing else, finishes as soon as FirstMate Mail is on, and its last button says `finish`.
// GP-147: the Call center has its own setup (`only: 'phone'`, guided experience comms.call_center_setup): nothing to choose,
// so its start is that explanation (texting-setup.js drawRegistrationIntro), with one button into the same registration,
// also when the Call center asked for the phone (GP-189); it finishes once registration is submitted. Where the
// business phone is already set up (there, in Phone Settings or another setup) and email is not, Communications opens on
// "Your phones are already set up": set up email, or skip it and use Communications with texts and calls.
import { commsAction, drawRegistrationIntro, isRegistered, loadScript, registrationOf, setUpTexting, syncSessions, workflowHere } from './texting-setup.js?v=20261128-footer';
const array = (value) => Array.isArray(value) ? value : [];
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const clean = (value) => String(value ?? '').trim();
const DOMAINS_SRCS = ['/libraries/domains-api/domains-api.js?v=20261118-fm590', '/libraries/apps/settings/domains.js?v=20261128-footer'];

const css = `
.gxc{display:flex;flex-direction:column;gap:18px;min-width:0;padding:2px 0 8px;color:#101828}
.gxc p{margin:0;color:#475467;line-height:1.5}
.gxc-lead{font-size:15px}
.gxc-ways{position:relative;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.gxc-way{position:relative;display:flex;flex-direction:column;align-items:center;gap:8px;padding:16px 8px 14px;border:1px solid #e4e7ec;border-radius:16px;background:#fff;font:inherit;color:#101828;cursor:help;animation:gxcFade .3s ease both}
.gxc-way:hover{border-color:#d0d5dd}
.gxc-way:hover,.gxc-way:focus-visible{z-index:2}
.gxc-way:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.gxc-way strong{font-size:14px;line-height:1.2}
.gxc-way .gxc-icon{width:44px;height:44px;font-size:19px}
.gxc-way-name{display:inline-flex;align-items:center;gap:6px}
.gxc-i{width:16px;height:16px;border-radius:50%;border:1px solid #d0d5dd;color:#667085;font:italic 700 10px/14px Georgia,serif;text-align:center;flex:none}
.gxc-way-on{font-size:11px;font-weight:750;line-height:1.3;color:#067647;text-align:center}
.gxc-way-on i{margin-right:4px}
.gxc-way-on[data-state=wait]{color:#b54708}
.gxc-way-on[data-state=todo]{color:#b42318}
.gxc-tip{position:absolute;bottom:calc(100% + 9px);left:50%;z-index:3;box-sizing:border-box;width:max-content;max-width:min(280px,calc(100vw - 32px));background:#101828;color:#fff;font-size:13px;font-weight:400;line-height:1.45;text-align:left;border-radius:10px;padding:8px 12px;opacity:0;pointer-events:none;margin-left:var(--gxc-tip-x,0px);transform:translate(-50%,4px);transition:opacity .15s,transform .15s;box-shadow:0 12px 30px rgba(16,24,40,.25)}
.gxc-tip::after{content:"";position:absolute;top:100%;left:calc(50% - var(--gxc-tip-x,0px));margin-left:-6px;border:6px solid transparent;border-top-color:#101828}
.gxc-tip[data-below]{bottom:auto;top:calc(100% + 9px);transform:translate(-50%,-4px)}
.gxc-tip[data-below]::after{top:auto;bottom:100%;border-top-color:transparent;border-bottom-color:#101828}
/* One tip at a time (FM-598): a clicked card keeps focus, so a tip shows on hover or keyboard focus only, and the card under the pointer wins. */
.gxc-way:hover .gxc-tip,.gxc-way:focus-visible .gxc-tip{opacity:1;transform:translate(-50%,0)}
.gxc-ways:hover .gxc-way:not(:hover) .gxc-tip{opacity:0;transform:translate(-50%,4px)}
.gxc-ways:hover .gxc-way:not(:hover) .gxc-tip[data-below]{transform:translate(-50%,-4px)}
.gxc-icon{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:rgba(var(--primary-rgb,217,48,37),.08);color:var(--primary,#d93025);font-size:17px;flex:none}
.gxc-choose{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.gxc-choose.gxc-one{grid-template-columns:minmax(0,1fr)}
.gxc-choice{display:flex;align-items:center;gap:14px;min-height:72px;padding:14px 16px;border:1px solid #d0d5dd;border-radius:16px;background:#fff;font:inherit;text-align:left;color:#101828;cursor:pointer;transition:border-color .15s,box-shadow .2s,transform .15s}
.gxc-choice:hover{border-color:var(--primary,#d93025);transform:translateY(-1px)}
.gxc-choice:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.gxc-choice:disabled{opacity:.6;cursor:default;transform:none}
.gxc-choice strong{display:block;font-size:15px}.gxc-choice small{display:block;font-size:13px;color:#667085;margin-top:2px}
.gxc-choice>span:last-child{flex:1;min-width:0}
.gxc-choice[data-first]{border-color:var(--primary,#d93025);box-shadow:0 0 0 1px var(--primary,#d93025)}
/* Free/Paid pill on the email cards: its own row under the icon (order -1; read after the name), so all three line up (GP-186). Not .gxc-tag: company-profile's chips own that class. */
.gxc-price{order:-1;display:inline-flex;align-items:center;height:22px;padding:0 10px;border-radius:999px;background:#ecfdf3;color:#067647;font-size:11px;font-weight:750;letter-spacing:.02em;line-height:1}
.gxc-price[data-paid]{background:#f2f4f7;color:#475467}
/* The way email is on now, when the person comes back to change it (GP-186). */
.gxc-choice[aria-current]{position:relative}
/* An address wraps before its @ and only where it must (GP-207); a part longer than the row still breaks inside. */
.gxc-addr>span{display:inline-block;max-width:100%;overflow-wrap:anywhere}
.gxc-current{position:absolute;border-radius:50%;display:grid;place-items:center;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:12px}
.gxc-label{font-size:13px;font-weight:750;color:#344054}
.gxc-rows{display:grid;gap:10px}
.gxc-row{display:flex;align-items:center;gap:12px;padding:14px 16px;border:1px solid #e4e7ec;border-radius:16px;background:#fff}
.gxc-row>div{flex:1;min-width:0}
.gxc-row strong{display:block;font-size:15px}.gxc-row p{font-size:13px}
.gxc-row[data-state=done]{background:#f6fef9;border-color:#d1fadf}
.gxc-row[data-state=wait]{background:#fffcf5;border-color:#fedf89}
.gxc-congrats{display:flex;align-items:center;gap:12px;margin-bottom:12px;padding:16px;border:1px solid #abefc6;border-radius:16px;background:#ecfdf3}
.gxc-congrats>div{flex:1;min-width:0}.gxc-congrats strong{display:block;font-size:16px;color:#05603a}.gxc-congrats p{margin:2px 0 0;font-size:13px;color:#067647}
.gxc-row[data-state=offer]{border-style:dashed;border-color:#d0d5dd}
.gxc-mark{flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font-size:13px;color:#fff;background:#12b76a}
.gxc-row[data-state=wait] .gxc-mark{background:#f79009}
.gxc-row[data-state=todo] .gxc-mark{background:#f04438}
.gxc-row[data-state=offer] .gxc-mark{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary,#d93025)}
.gxc-address{font:600 14px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#101828}
.gxc-plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.gxc-plan{display:flex;flex-direction:column;gap:8px;padding:16px;border:1px solid #e4e7ec;border-radius:16px;background:#fff}
.gxc-plan h4{margin:0;font-size:15px}.gxc-plan b{font-size:18px}.gxc-plan p{font-size:13px}
.gxc-on{font-size:11px;font-weight:750;color:#067647;background:#ecfdf3;border-radius:999px;padding:2px 8px;align-self:flex-start}
.gxc-pay{display:flex;gap:10px;align-items:center;font-size:13px;color:#475467}
.gxc-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:4px}
.gxc-actions .gxc-spacer{flex:1}
.gxc-btn{height:40px;padding:0 16px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-size:14px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;flex:none;white-space:nowrap}
.gxc-btn:hover{background:#f9fafb}.gxc-btn:disabled{opacity:.55;cursor:default}
.gxc-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.gxc-btn.primary:hover{filter:brightness(.95)}
.gxc-btn.small{height:34px;padding:0 12px;font-size:13px}
.gxc-busy{display:flex;align-items:center;gap:12px;padding:18px 16px;border-radius:16px;background:#f9fafb;color:#475467}
.gxc-error{color:#b42318;font-size:13px;min-height:1em}
.gxc-note{font-size:12.5px;color:#667085}
@media(max-width:640px){.gxc-choose{grid-template-columns:minmax(0,1fr)}.gxc-tip{max-width:calc(100vw - 32px)}.gxc-ways{gap:8px}.gxc-way{padding:14px 4px 12px}.gxc-way strong{font-size:13px}.gxc-row{flex-wrap:wrap}.gxc-row>div{flex-basis:calc(100% - 40px)}.gxc-row .gxc-btn{margin-left:40px}.gxc-actions .gxc-btn{flex:1 1 auto}.gxc-actions .gxc-spacer{display:none}.gxc-plans{gap:10px}.gxc-plan{gap:6px;padding:14px}.gxc-plan b{font-size:16px}}
/* Each channel's tooltip sits over its own card (under it where the step has no room above), kept inside the row: place(). */
@keyframes gxcFade{from{opacity:0}to{opacity:1}}
@media(prefers-reduced-motion:reduce){.gxc *{animation:none!important;transition:none!important}}
`;

function installStyle(){
  if (document.getElementById('gxc-css')) return;
  const style = document.createElement('style');
  style.id = 'gxc-css';
  style.textContent = css;
  document.head.appendChild(style);
}
// The domain workflow is drawn in this step (GP-207), so it loads in this window; an older copy without `inline` is replaced.
const domainsHere = () => workflowHere(DOMAINS_SRCS, (win) => !!(win.DomainsAPI && win.FirstMateDomainsSettings?.inline));
// An email address as two pieces that each keep together: the name, and the @ with the domain.
const addressHtml = (value, esc) => { const text = clean(value), at = text.lastIndexOf('@'); return at > 0 ? `<span class="gxc-addr"><span>${esc(text.slice(0, at))}</span><span>${esc(text.slice(at))}</span></span>` : esc(text); };
// Played as the widget `comms-hub` (flows phase 2, "Host footer"): its pages are choices, not a sequence, so they stay one
// step, and every page's own row of buttons, the business phone's explanation and registration, and the email domain
// workflow draw their buttons in the setup sheet's footer (ctx.footer). The older widget `comms-setup` keeps its rows.
export function mountWidget(id, el, ctx){ return mount(el, ctx, id === 'comms-hub'); }
export function mount(el, ctx, hosted = false){
  installStyle();
  const { esc } = ctx;
  // The sheet's footer slot, while the step has one (hosted).
  const slot = () => hosted ? ctx.footer?.() || null : null;
  /** Hosted: the page's own row moves into the footer (its buttons keep their listeners); no row, an empty footer. */
  function liftRow(){
    const own = slot(); if (!own) return;
    own.innerHTML = '';
    const row = el.querySelector(':scope > .gxc > .gxc-actions');
    if (row) { [...row.querySelectorAll('button')].forEach((button) => own.appendChild(button)); row.remove(); }
    ctx.navChanged?.();
  }
  const L = (key, fallback, values) => { let text = ctx.L(key, fallback); for (const [name, value] of Object.entries(values || {})) text = text.split(`{${name}}`).join(String(value)); return text; };
  const text = (copy, fallback = '') => { const value = object(copy); return value.key ? ctx.L(value.key, clean(value.text) || fallback) : clean(copy) || fallback; };
  const orgId = String(window.__APP?.userOrgId || window.Portal?.currentUser?.orgId || ctx.orgId || '');
  const options = object(ctx.options);
  const only = ['email', 'phone'].includes(options.only) ? options.only : '';
  const first = only || (options.first === 'email' ? 'email' : 'phone');
  const finishLabel = () => text(options.finish, L('gx_comms_go', 'Go to Communications'));
  // `domainFlow`: the email domain workflow's controller while it shows here (GP-207). `backTo`: where the done page's
  // Back goes when an email choice led to it (the choices).
  let alive = true, busy = false, watcher = null, page = 'intro', status = { phone: {}, email: {}, done: {} }, billing = null, domains = null, phoneFlow = null, domainFlow = null, backTo = '', openedReady = false, planAdded = false;
  // Where this setup is, for a live redraw, a reload and an issue filed from it (guided-setup.js ctx.place). The domain
  // workflow comes back to the email choices on a redraw. The business phone's flow (its
  // explanation, then carrier registration) is drawn here: the place names which, so a reload reopens on it (GP-203)
  // instead of the start, and Back still returns to the page that opened it.
  ctx.place?.keep?.(() => ({ page: domainFlow ? `${page}:domain` : phoneFlow ? `${page}:phone` : page, ...(phoneFlow ? { phone: phoneFlow.at?.() || 'explain' } : {}), openedReady, ...(planAdded ? { planAdded } : {}) }));
  const was = object(ctx.place?.restored);
  const PAGES = ['intro', 'email', 'billing', 'phones', 'done'];

  const invoke = (action, input = {}) => commsAction(orgId, action, input);
  const icon = (name, more = '') => `<span class="gxc-icon${more ? ` ${more}` : ''}" aria-hidden="true"><i class="fas ${name}"></i></span>`;
  const mark = (name) => `<span class="gxc-mark" aria-hidden="true"><i class="fas ${name}"></i></span>`;
  const errorLine = '<p class="gxc-error" role="alert" data-gxc-error></p>';
  const fail = (error) => { const node = el.querySelector('[data-gxc-error],[data-gxt-error]'); if (node) node.textContent = clean(error?.message) || L('gx_comms_error', 'That didn’t work. Try again.'); };
  const registration = () => registrationOf(status);
  const registered = () => isRegistered(status);
  // The business phone is set up and email is not: Communications opens offering email next (GP-147).
  const phonesReady = () => !only && object(status.done).phone && registered() && !object(status.done).email;

  // One title per page: the step's heading on a wide screen and the top bar on a phone (setTitle) name the page.
  const heading = el.closest('.gxs-step')?.querySelector('.gxs-titlebar h2'), stepHeading = heading?.innerHTML || '';
  function title(value){
    ctx.setTitle?.(value);
    if (heading) heading.innerHTML = value ? esc(value) : stepHeading;
  }
  // The texting plan opens from the done page and returns to it, so that page's own Back is kept across it (GP-219).
  function show(next, back = ''){ page = next; backTo = next === 'done' ? back : next === 'billing' ? backTo : ''; draw(); el.closest('.gxs-step')?.scrollTo?.({ top: 0 }); }

  // The Call center's start (GP-147): the one thing to do is register the business with the carriers, so it opens on the
  // page that says what that is and how it goes (the same page every phone route starts with, GP-189), and its button
  // starts it (or picks up a draft, or fixes what the carriers turned down) without showing that page again.
  function drawRegister(){
    drawRegistrationIntro(el, { L, esc, status, setTitle: title, footer: slot(), headline: text(options.headline), lead: text(options.subtitle || options.body),
      onStart: (button) => { void startPhone(button, { explained: true }); } });
  }

  // The Call center's done page with the business already registered: the explanation is passed going back (it only
  // leads to registering, which is done), so Back leaves for the setup's step before, and shows only when there is one.
  const passExplanation = () => only === 'phone' && !backTo && registered();

  function drawIntro(){
    if (only === 'phone') return drawRegister();
    title(text(options.headline));
    const done = object(status.done);
    // Texts and calls are on only once carrier registration is approved (FM-586); until then the card says where it stands.
    const state = registration();
    const phoneState = !done.phone ? null
      : state === 'approved' ? ['done', 'fa-check', L('gx_comms_on', 'On')]
        : state === 'submitted' ? ['wait', 'fa-clock', L('gx_comms_awaiting_approval', 'Awaiting approval')]
          : state === 'attention' ? ['todo', 'fa-circle-exclamation', L('gx_comms_needs_attention', 'Needs attention')]
            : ['wait', 'fa-pen', L('gx_comms_needs_review', 'Needs review')];
    const emailState = done.email ? ['done', 'fa-check', L('gx_comms_on', 'On')] : null;
    const ways = [
      ['texts', 'fa-comment-sms', L('gx_comms_way_texts', 'Texts'), L('gx_comms_way_texts_tip', 'Text customers from their project. Replies come back to the same project.'), phoneState],
      ['calls', 'fa-phone', L('gx_comms_way_calls', 'Calls'), L('gx_comms_way_calls_tip', 'Call with the customer’s details beside you. Notes, outcomes and recordings are saved.'), phoneState],
      ['email', 'fa-envelope', L('gx_comms_way_email', 'Email'), L('gx_comms_way_email_tip', 'A company inbox. Every email with a customer lands on their project.'), emailState]
    ];
    const chosen = { phone: phoneState, email: emailState };
    const choices = {
      phone: [L('gx_comms_choice_business_phone', 'Business phone'), L('gx_comms_choice_business_phone_body', 'Texts and calls on your number'), 'fa-phone'],
      email: [L('gx_comms_choice_email_title', 'Email'), L('gx_comms_choice_email', 'Your company inbox'), 'fa-envelope-open-text']
    };
    const choice = (id) => { const [name, body, iconName] = choices[id]; return `<button type="button" class="gxc-choice" data-gxc-start="${id}" ${id === first && !done[id] ? 'data-first' : ''}>${icon(iconName)}<span><strong>${esc(name)}</strong><small>${esc(!chosen[id] ? body : chosen[id][0] === 'done' ? L('gx_comms_choice_on', 'On · review') : chosen[id][2])}</small></span></button>`; };
    el.innerHTML = `<div class="gxc">
      <p class="gxc-lead">${esc(text(options.subtitle || options.body, L('gx_comms_subtitle', 'Every conversation with your customers in one place.')))}</p>
      <div class="gxc-ways">${ways.map(([id, iconName, name, tip, on], index) => `<button type="button" class="gxc-way" data-gxc-way="${id}" aria-describedby="gxc-tip-${id}" style="animation-delay:${index * 50}ms">${icon(iconName)}<span class="gxc-way-name"><strong>${esc(name)}</strong><span class="gxc-i" aria-hidden="true">i</span></span>${on ? `<span class="gxc-way-on" data-state="${on[0]}"><i class="fas ${on[1]}" aria-hidden="true"></i>${esc(on[2])}</span>` : ''}<span class="gxc-tip" role="tooltip" id="gxc-tip-${id}">${esc(tip)}</span></button>`).join('')}</div>
      <span class="gxc-label">${esc(L('gx_comms_where_start', 'Where do you want to start?'))}</span>
      <div class="gxc-choose">${(first === 'email' ? ['email', 'phone'] : ['phone', 'email']).map(choice).join('')}</div>
      ${done.phone && done.email ? `<div class="gxc-actions"><span class="gxc-spacer"></span><button type="button" class="gxc-btn primary" data-gxc-finish>${esc(L('gx_comms_go', 'Go to Communications'))}</button></div>` : ''}
      ${errorLine}
    </div>`;
    el.querySelectorAll('.gxc-way').forEach((way) => { const tip = () => place(way); way.addEventListener('pointerenter', tip); way.addEventListener('focus', tip); });
    // Hidden tips are placed too, so none reaches past the row (and widens the step) before it is shown.
    const row = el.querySelector('.gxc-ways'), placeAll = () => row.querySelectorAll('.gxc-way').forEach(place);
    placeAll();
    watcher?.disconnect(); watcher = typeof ResizeObserver === 'function' ? new ResizeObserver(placeAll) : null; watcher?.observe(row);
    el.querySelectorAll('[data-gxc-start]').forEach((button) => button.addEventListener('click', () => {
      const id = button.dataset.gxcStart;
      if (object(status.done)[id] && (id === 'email' || registered())) return show('done');
      if (id === 'email') return show('email');
      void startPhone(button);
    }));
    liftRow();
  }

  // A channel's tooltip goes over its card, or under it where the step's scroll area has no room above, and moves
  // sideways (its arrow staying on the card) so it stays inside the row of channels.
  function place(way){
    const tip = way.querySelector('.gxc-tip'), row = way.closest('.gxc-ways');
    if (!tip || !row) return;
    tip.style.setProperty('--gxc-tip-x', '0px');
    const card = way.getBoundingClientRect(), box = tip.getBoundingClientRect(), bounds = row.getBoundingClientRect();
    const scroller = way.closest('.gxs-step')?.getBoundingClientRect(), top = Math.max(scroller ? scroller.top : 0, 0);
    tip.toggleAttribute('data-below', card.top - top < box.height + 10);
    const left = card.left + card.width / 2 - box.width / 2;
    const shift = Math.min(Math.max(left, bounds.left), Math.max(bounds.left, bounds.right - box.width)) - left;
    tip.style.setProperty('--gxc-tip-x', `${Math.round(shift)}px`);
  }

  // GP-147: the business phone is set up (registered, or with the carriers) and email is not: email next, or skip it and
  // use Communications with texts and calls (the setup finishes, and its tour follows).
  function drawPhones(){
    title(L('gx_comms_phones_ready_title', 'Your phones are already set up'));
    const state = registration() === 'approved' ? ['done', 'fa-check', L('gx_comms_on', 'On')] : ['wait', 'fa-clock', L('gx_comms_awaiting_approval', 'Awaiting approval')];
    const way = (id, iconName, name) => `<div class="gxc-way" data-gxc-way="${id}" style="cursor:default">${icon(iconName)}<span class="gxc-way-name"><strong>${esc(name)}</strong></span><span class="gxc-way-on" data-state="${state[0]}"><i class="fas ${state[1]}" aria-hidden="true"></i>${esc(state[2])}</span></div>`;
    el.innerHTML = `<div class="gxc" data-gxc-phones-ready>
      <p class="gxc-lead">${esc(L('gx_comms_phones_ready_body', 'Let’s set up your email next, or skip it and use Communications with texts and calls.'))}</p>
      <div class="gxc-ways" style="grid-template-columns:repeat(2,minmax(0,1fr))">${way('texts', 'fa-comment-sms', L('gx_comms_way_texts', 'Texts'))}${way('calls', 'fa-phone', L('gx_comms_way_calls', 'Calls'))}</div>
      <div class="gxc-choose gxc-one"><button type="button" class="gxc-choice" data-gxc-start="email" data-first>${icon('fa-envelope-open-text')}<span><strong>${esc(L('gx_comms_phones_ready_email', 'Set up your email'))}</strong><small>${esc(L('gx_comms_choice_email', 'Your company inbox'))}</small></span></button></div>
      ${errorLine}
      <div class="gxc-actions"><span class="gxc-spacer"></span><button type="button" class="gxc-btn" data-gxc-skip-email>${esc(L('gx_comms_phones_ready_skip', 'Skip, use texts and calls'))}</button></div>
    </div>`;
    el.querySelector('[data-gxc-start="email"]').addEventListener('click', () => show('email'));
    el.querySelector('[data-gxc-skip-email]').addEventListener('click', () => finish());
    liftRow();
  }

  function drawBusy(message){
    el.innerHTML = `<div class="gxc"><div class="gxc-busy" role="status"><span class="gxs-spin" aria-hidden="true"></span><span>${esc(message)}</span></div>${errorLine}</div>`;
    liftRow();
  }

  // Where each channel stands, and the other one offered right here.
  function drawDone(){
    const phone = object(status.phone), email = object(status.email), done = object(status.done), state = registration();
    const number = array(phone.numbers)[0] || array(phone.texting_numbers)[0] || '';
    title(done.phone && !registered() ? L('gx_comms_done_title_register', 'Finish registering your business') : L('gx_comms_done_title', 'You’re set up'));
    const row = (rowState, markIcon, name, body, action = '', extra = '') => `<div class="gxc-row" data-state="${rowState}">${mark(markIcon)}<div><strong>${esc(name)}</strong>${body ? `<p>${esc(body)}</p>` : ''}${extra}</div>${action}</div>`;
    const button = (attr, label, primary = false) => `<button type="button" class="gxc-btn small ${primary ? 'primary' : ''}" ${attr}>${esc(label)}</button>`;
    const phoneName = L('gx_comms_business_phone_name', 'Business phone');
    const phoneRow = !done.phone
      ? row('offer', 'fa-plus', L('gx_comms_offer_business_phone', 'Add a business phone'), L('gx_comms_offer_business_phone_body', 'One number, registered once, for texting and calling customers.'), button('data-gxc-phone', L('gx_comms_set_up', 'Set up'), true))
      : state === 'approved'
        ? row('done', 'fa-check', phoneName, number ? L('gx_comms_phone_ready_number', 'Ready on {number}.', { number }) : L('gx_comms_phone_ready', 'Ready to text and call.'))
        : state === 'submitted'
          ? row('wait', 'fa-clock', phoneName, L('gx_comms_phone_review', 'Carriers are reviewing your business, usually for a few days. Texts start once it’s approved.'))
          : row('todo', 'fa-exclamation', phoneName, state === 'attention' ? L('gx_comms_phone_attention', 'Your registration needs changes before you can text.') : L('gx_comms_phone_register', 'Register your business with the carriers to start texting.'), button('data-gxc-phone', state === 'attention' ? L('gx_comms_fix', 'Fix it') : L('gx_comms_continue_registration', 'Continue'), true));
    // Email on a domain whose email records are not set up yet still sends from FirstMate Mail: the row says so.
    const domain = object(email.domain), domainWaits = !!domain.address && domain.state !== 'ready';
    const address = (value) => `<p class="gxc-address" data-gxc-address>${addressHtml(value, esc)}</p>`;
    const emailRow = done.email
      ? domainWaits
        ? row('wait', 'fa-clock', L('gx_comms_email_name', 'Email'), email.address ? L('gx_comms_email_domain_wait', 'Sends from {address} until its email records are set up.', { address: email.address }) : '', button('data-gxc-email', L('gx_comms_change', 'Change')), address(domain.address))
        : row('done', 'fa-check', L('gx_comms_email_name', 'Email'), '', button('data-gxc-email', L('gx_comms_change', 'Change')), address(domain.state === 'ready' ? domain.address : email.address))
      : row('offer', 'fa-plus', L('gx_comms_offer_email', 'Add email'), '', button('data-gxc-email', L('gx_comms_set_up', 'Set up'), !done.phone || registered()));
    // The texting plan was just bought (GP-253): the done page says so first.
    const plan = planAdded ? currentPlan() : null;
    const added = plan ? `<div class="gxc-congrats" role="status">${mark('fa-check')}<div><strong>${esc(L('gx_comms_plan_added_title', 'You’re all set'))}</strong><p>${esc(L('gx_comms_plan_added_body', 'Your {plan} plan is active. Payment complete.', { plan: clean(plan.price?.name) || L('gx_comms_plan_row', 'Texting plan') }))}</p></div></div>` : '';
    el.innerHTML = `<div class="gxc">
      ${added}<div class="gxc-rows">${(only === 'email' ? [emailRow] : only === 'phone' ? [phoneRow] : done.phone || !done.email ? [phoneRow, emailRow] : [emailRow, phoneRow]).join('')}<div data-gxc-plan-row hidden></div></div>
      ${errorLine}
      <div class="gxc-actions">
        ${(only === 'email' && done.email) || (passExplanation() && !ctx.canBack?.()) ? '' : `<button type="button" class="gxc-btn" data-gxc-back><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('gx_ui_back', 'Back'))}</button>`}
        <span class="gxc-spacer"></span>
        <button type="button" class="gxc-btn primary" data-gxc-finish>${esc(finishLabel())}</button>
      </div>
    </div>`;
    el.querySelector('[data-gxc-back]')?.addEventListener('click', () => { if (passExplanation()) ctx.back?.(); else show(backTo || (only === 'email' ? 'email' : 'intro')); });
    el.querySelector('[data-gxc-phone]')?.addEventListener('click', (event) => startPhone(event.currentTarget));
    el.querySelector('[data-gxc-email]')?.addEventListener('click', () => show('email'));
    // The texting plan, where platform billing sells one and the organization has none yet.
    if (done.phone && only !== 'email') void billingAvailable().then((available) => {
      const slot = el.querySelector('[data-gxc-plan-row]');
      if (!available || !slot || !alive || page !== 'done' || currentPlan()) return;
      slot.outerHTML = row('offer', 'fa-credit-card', L('gx_comms_plan_row', 'Texting plan'), L('gx_comms_plan_row_body', 'Pick a monthly plan now, or later in Settings › Billing.'), button('data-gxc-plans', L('gx_comms_plan_choose', 'Choose a plan')));
      el.querySelector('[data-gxc-plans]')?.addEventListener('click', () => show('billing'));
    });
    liftRow();
  }

  // How email starts (FM-590): FirstMate Mail, the default, on at once; the company's own domain; or a domain bought
  // through FirstMate (the Domains workflow's search, cart and checkout). The first two are free; buying is billed yearly.
  // Nothing is turned on until one is picked.
  async function domainsOffered(){
    if (domains) return domains;
    domains = { buy: false };
    try {
      const win = await domainsHere(); const config = object(await win.DomainsAPI.config());
      domains = { buy: config.configured === true && config.encryption_configured === true && config.billing_enabled === true };
    }
    catch { domains = { buy: false }; }
    return domains;
  }
  function drawEmail(){
    title(L('gx_comms_email_title', 'Your email address'));
    const domain = object(object(status.email).domain), started = domain.name && !domain.address, on = !!object(status.done).email;
    // Email already on (GP-186): the way it is on now is marked, and picking it again goes back; any other way switches.
    const current = !on ? '' : domain.address ? 'existing' : 'firstmate';
    const price = (paid) => `<span class="gxc-price"${paid ? ' data-paid' : ''}>${esc(paid ? L('gx_comms_paid', 'Paid') : L('gx_comms_free', 'Free'))}</span>`;
    const card = (id, iconName, name, body, paid, { disabled = false, first = false } = {}) => `<button type="button" class="gxc-choice gxs-choice" data-gxc-email-way="${id}" ${(current ? id === current : first) ? 'data-first' : ''} ${id === current ? 'aria-current="true"' : ''} ${disabled ? 'disabled' : ''}>${icon(iconName, 'gxs-choice-icon')}<span class="gxs-choice-text"><strong>${esc(name)}</strong><small>${addressHtml(body, esc)}</small>${disabled ? '' : price(paid)}</span>${id === current ? `<span class="gxc-current gxs-choice-tick" title="${esc(L('gx_comms_email_current', 'In use now'))}"><i class="fas fa-check" aria-hidden="true"></i></span>` : ''}</button>`;
    const buy = domains?.buy !== false;
    el.innerHTML = `<div class="gxc">
      <div class="gxs-choices" style="--gxs-n:3">
        ${card('firstmate', 'fa-paper-plane', L('gx_comms_email_firstmate', 'FirstMate Mail'), current === 'firstmate' && status.email.address ? status.email.address : L('gx_comms_email_firstmate_body', 'Ready now, on firstmatemail.com'), false, { first: !domain.name })}
        ${card('existing', 'fa-globe', L('gx_comms_email_yours', 'Use your own domain'), domain.address || (started ? L('gx_comms_email_own_resume', 'Finish connecting {domain}', { domain: domain.name }) : L('gx_comms_email_own_body', 'you@yourcompany.com')), false, { first: !!domain.name })}
        ${card('register', 'fa-cart-shopping', L('gx_comms_email_buy_us', 'Buy a domain through FirstMate'), buy ? L('gx_comms_email_buy_us_body', 'Search for a name and see its yearly price') : L('gx_comms_email_buy_soon', 'Not available yet'), true, { disabled: !buy })}
      </div>
      ${errorLine}
      ${only === 'email' && !on ? '' : `<div class="gxc-actions">
        <button type="button" class="gxc-btn" data-gxc-back><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('gx_ui_back', 'Back'))}</button>
      </div>`}
    </div>`;
    el.querySelector('[data-gxc-back]')?.addEventListener('click', () => show(openedReady && phonesReady() ? 'phones' : object(status.done).phone || on ? 'done' : 'intro'));
    el.querySelectorAll('[data-gxc-email-way]').forEach((button) => button.addEventListener('click', () => {
      const way = button.dataset.gxcEmailWay;
      if (way === current) return show('done', 'email');
      // A domain that already has its address (connected in Settings › Domains) only needs email turned on.
      void (way === 'firstmate' || (way === 'existing' && domain.address) ? startEmail(button) : startDomain(way, button));
    }));
    if (!domains) void domainsOffered().then(() => { if (alive && page === 'email' && !busy) drawEmail(); });
    liftRow();
  }
  // The domain workflow, drawn here as more pages of this step (GP-207): Back on its first page returns to the choices.
  // When it closes, email turns on once the domain has its address (mail sends from FirstMate Mail until the domain's
  // email records are set up), and the done page's Back returns to the choices; else back to the choices.
  async function startDomain(path, button){
    if (busy) return; busy = true; if (button) button.disabled = true;
    try {
      const win = await domainsHere();
      if (!alive) return;
      el.innerHTML = '<div class="gxs-module-loading" data-gxc-loading><span class="gxs-spin" aria-hidden="true"></span></div>';
      liftRow();
      const onStep = () => { ctx.syncBack?.(); el.closest('.gxs-step')?.scrollTo?.({ top: 0 }); };
      // "Use my domain" picks up a domain already started; "Buy a domain" always starts a new one.
      try {
        await win.FirstMateDomainsSettings.openForEmail({ orgId, path, domain: path === 'existing' ? object(object(status.email).domain).name || '' : '',
          container: el, setTitle: title, onStep, ...(slot() ? { footer: slot() } : {}),
          onOpen: (controller) => { domainFlow = controller; el.querySelector('[data-gxc-loading]')?.remove(); if (!alive) void controller.close?.({ reason: 'host', force: true }); else onStep(); } });
      } finally { domainFlow = null; ctx.syncBack?.(); }
      if (!alive) return;
      el.innerHTML = '<div class="gxs-module-loading"><span class="gxs-spin" aria-hidden="true"></span></div>';
      status = await invoke('comms.setup.status');
      if (object(object(status.email).domain).address) { await turnOn('email'); if (alive) show('done', 'email'); }
      else if (alive) show('email');
    } catch (error) { if (alive) { show('email'); fail(error); } }
    finally { busy = false; if (button?.isConnected) button.disabled = false; }
  }

  // The texting plan: platform billing's SMS prices. Where billing is not offered (or nothing is for sale), no row.
  async function billingAvailable(){
    if (billing) return billing.plans.length > 0;
    billing = { plans: [], data: null };
    try {
      if (!window.FirstMatePlatformBilling) await loadScript('/libraries/apps/settings/platform-billing.js?v=20261125-gp253');
      if (!window.FirstMatePlatformBilling?.isEnabled?.()) return false;
      const base = window.PlatformAPI.baseUrl().replace(/\/platform\/?$/, '/platform-billing');
      const data = await window.PlatformAPI.request(`${base}/organizations/${encodeURIComponent(orgId)}`);
      const latest = new Map();
      for (const price of array(data.prices)) {
        if (!price.published || price.capability_key !== 'comms.sms' || price.placeholder) continue;
        const key = `${price.product_id}:${price.plan_key || 'default'}`;
        if (!latest.has(key) || latest.get(key).version < price.version) latest.set(key, price);
      }
      billing = { data, plans: [...latest.values()].sort((a, b) => a.monthly_cents - b.monthly_cents) };
    } catch { billing = { plans: [], data: null }; }
    return billing.plans.length > 0;
  }
  function currentPlan(){
    const now = new Date().toISOString();
    return array(object(billing?.data).subscriptions).find((sub) => sub.product_id === 'sms' && (!sub.ends_at || sub.ends_at > now));
  }
  // The setup this step is playing in, for Stripe's checkout to come back to (GP-253).
  const setupId = () => el.closest('[data-gx-setup]')?.dataset.gxSetup || (only === 'phone' ? 'comms.call_center_setup' : 'comms.setup');
  // Back from Stripe's checkout for the texting plan (GP-253: this page reopened the setup): paid, the done page says so;
  // not, the plans again with what happened. Resolves false when this page is no such return.
  async function checkoutReturned(){
    let search = '';
    try { search = window.top.location.search; } catch { search = window.location.search; }
    if (only === 'email' || !new URLSearchParams(search).get('billing_checkout') || !await billingAvailable()) return false;
    const back = await Promise.resolve(window.FirstMatePlatformBilling.returned?.(orgId)).catch(() => null);
    if (!back || !alive) return false;
    billing = null; await billingAvailable();
    if (!alive) return true;
    if (back.paid || currentPlan()) { planAdded = !!back.paid; show('done'); return true; }
    show('billing');
    const note = el.querySelector('[data-gxc-error]');
    if (note) note.textContent = back.cancelled ? L('gx_comms_billing_cancelled', 'Checkout closed, so no plan was added. Pick one to try again.') : L('gx_comms_billing_unpaid', 'The payment didn’t finish, so no plan was added yet. Pick one to try again.');
    return true;
  }
  function drawBilling(){
    title(L('gx_comms_billing_title', 'Add a texting plan'));
    // Reopened on this page (a reload, a live redraw: ctx.place), the plans are not loaded yet: load them first, and where
    // none are for sale go back to the done page (GP-252: it showed no plans and "Ask whoever manages billing").
    if (!billing) {
      el.innerHTML = '<div class="gxs-module-loading"><span class="gxs-spin" aria-hidden="true"></span></div>';
      void billingAvailable().then((available) => { if (alive && page === 'billing') { if (available) drawBilling(); else show('done', backTo); } });
      return;
    }
    const data = object(billing?.data), current = currentPlan();
    const card = object(data.payment_details).has_payment_method === true;
    const money = (plan) => new Intl.NumberFormat(undefined, { style: 'currency', currency: plan.currency || 'USD' }).format(Number(plan.monthly_cents || 0) / 10 ** (plan.minor_digits ?? 2));
    el.innerHTML = `<div class="gxc">
      <div class="gxc-plans">${array(billing?.plans).map((plan) => { const mine = current && (current.price?.id === plan.id || current.price_id === plan.id); return `<div class="gxc-plan"><h4>${esc(plan.name)}</h4><b>${esc(L('gx_comms_billing_price', '{price} / month', { price: money(plan) }))}</b><p>${esc(plan.description || '')}</p>${data.can_manage && !mine ? `<button type="button" class="gxc-btn primary" data-gxc-plan="${esc(plan.id)}">${esc(current ? L('gx_comms_billing_change', 'Switch to this plan') : L('gx_comms_billing_add', 'Add this plan'))}</button>` : mine ? `<span class="gxc-on">${esc(L('gx_comms_billing_yours', 'Your plan'))}</span>` : ''}</div>`; }).join('')}</div>
      <p class="gxc-pay">${icon(card ? 'fa-credit-card' : 'fa-lock')}<span>${esc(card ? L('gx_comms_billing_card', 'We’ll charge the card you already have on file.') : L('gx_comms_billing_stripe', 'You’ll add a card securely with Stripe.'))}</span></p>
      ${data.can_manage ? '' : `<p class="gxc-note">${esc(L('gx_comms_billing_ask', 'Ask whoever manages billing to add a texting plan.'))}</p>`}
      ${errorLine}
      <div class="gxc-actions">
        <button type="button" class="gxc-btn" data-gxc-back><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('gx_ui_back', 'Back'))}</button>
        <span class="gxc-spacer"></span>
        <button type="button" class="gxc-btn ${current ? 'primary' : ''}" data-gxc-continue>${esc(current ? L('gx_ui_continue', 'Continue') : L('gx_comms_billing_later', 'Not now'))}</button>
      </div>
    </div>`;
    el.querySelector('[data-gxc-back]').addEventListener('click', () => show('done', backTo));
    el.querySelector('[data-gxc-continue]').addEventListener('click', () => show('done', backTo));
    liftRow();
    el.querySelectorAll('[data-gxc-plan]').forEach((button) => button.addEventListener('click', async () => {
      if (busy) return; busy = true; button.disabled = true;
      try {
        // Stripe's checkout comes back to this setup (GP-253): to this page, which reopens it (checkoutReturned), or, in
        // the phone app, to the app, where this review sees the person come back paid.
        const paid = await window.FirstMatePlatformBilling.review({ orgId, priceId: button.dataset.gxcPlan, returnSetup: setupId() });
        if (paid && alive) { billing = null; await billingAvailable(); planAdded = true; if (alive) show('done', backTo); }
      } catch (error) { fail(error); } finally { busy = false; if (button.isConnected) button.disabled = false; }
    }));
  }

  function report(channel){ ctx.change({ comms_setup: ['phone', 'email'].filter((id) => object(status.done)[id]) }, channel === 'email' ? L('gx_comms_email_name', 'Email') : L('gx_comms_business_phone_name', 'Business phone')); }
  async function turnOn(channel){
    status = await invoke('comms.setup.start', { channel });
    report(channel);
    await syncSessions(orgId);
  }
  // FirstMate Mail: on at once, then the done page (with its address and texts and calls offered).
  async function startEmail(button){
    if (busy) return; busy = true; if (button) button.disabled = true;
    try { await turnOn('email'); if (alive) show('done', 'email'); }
    catch (error) { fail(error); }
    finally { busy = false; if (button?.isConnected) button.disabled = false; }
    // Email alone: FirstMate Mail is ready at once, so there is nothing more to say here; back to what asked.
    if (alive && only === 'email' && object(status.done).email) await finish();
  }
  // The business phone: what registration is (GP-189), then on, then carrier registration, drawn here as more pages (GP-138). When it
  // is left having just been submitted (GP-7), the setup goes on to what is left: email when it is not on yet, else it
  // is finished and closes, and Communications shows texts and calls pending approval. Back out of its first page
  // returns to the page it was started from; left any other way without submitting, the done page. The Call center's
  // setup (phone only) is finished once registration is submitted.
  // Registration starts on its explanation (GP-189), unless the page that started it was that explanation (`explained`).
  async function startPhone(button, { explained = false, resume = '' } = {}){
    if (busy) return; busy = true; if (button) button.disabled = true;
    const wasRegistered = registered(), from = page;
    let next = '';
    try {
      const result = await setUpTexting({ orgId, status, host: el, setTitle: title, alive: () => alive, explain: !explained, resume, L, esc, footer: slot(),
        onStep: () => { ctx.syncBack?.(); el.closest('.gxs-step')?.scrollTo?.({ top: 0 }); },
        onStatus: (value) => { status = value; report('phone'); },
        onRegistering: (handle) => {
          phoneFlow = handle || null;
          if (!handle && alive) { title(L('gx_comms_registering_title', 'Register your business')); drawBusy(L('gx_comms_registering', 'Registering your business with the carriers…')); }
        } });
      status = result.status;
      next = result.left === 'back' ? from : !wasRegistered && registered() ? object(status.done).email || only === 'phone' ? 'finish' : 'email' : 'done';
      if (alive && next !== 'finish') show(next);
    } catch (error) {
      phoneFlow = null;
      if (alive) { show(object(status.done).phone ? 'done' : 'intro'); fail(error); }
    } finally { busy = false; if (button?.isConnected) button.disabled = false; ctx.syncBack?.(); }
    if (alive && next === 'finish') { show('done'); await finish(); }
  }
  async function finish(){
    if (busy) return; busy = true;
    try { await ctx.complete?.(); } catch (error) { fail(error); } finally { busy = false; }
  }

  function draw(){
    if (!alive) return;
    watcher?.disconnect(); watcher = null;
    if (page === 'done') drawDone();
    else if (page === 'email') drawEmail();
    else if (page === 'billing') drawBilling();
    else if (page === 'phones') drawPhones();
    else drawIntro();
    (el.querySelector('[data-gxc-finish]') || slot()?.querySelector('[data-gxc-finish]'))?.addEventListener('click', () => finish());
  }

  el.innerHTML = '<div class="gxs-module-loading"><span class="gxs-spin" aria-hidden="true"></span></div>';
  if (hosted) liftRow();
  // Where the setup was asked for a channel (an Overview button), it starts that channel at once.
  const top = (() => { try { return window.top.__fmCommsSetupStart !== undefined ? window.top : window; } catch { return window; } })();
  const asked = (only === 'email' ? only : '') || window.__fmCommsSetupStart || top.__fmCommsSetupStart;
  const start = ['phone', 'email'].includes(asked) ? asked : '';
  window.__fmCommsSetupStart = ''; try { top.__fmCommsSetupStart = ''; } catch {}
  invoke('comms.setup.status').then(async (value) => {
    status = value; draw();
    if (await checkoutReturned()) return;
    const back = clean(was.page).split(':')[0];
    if (PAGES.includes(back)) {
      openedReady = was.openedReady === true; planAdded = was.planAdded === true; show(back);
      // It was in the business phone's flow (GP-203): back into it, on the explanation or in registration.
      if (['explain', 'registration'].includes(was.phone)) void startPhone(null, { explained: only === 'phone', resume: was.phone });
    }
    else if (start === 'email') show(object(status.done).email ? 'done' : 'email');
    // The Call center opens on its explanation already, so a phone start there is just its start (GP-189).
    else if (start === 'phone' && only !== 'phone') void (object(status.done).phone && registered() ? show('done') : startPhone());
    else if (phonesReady()) { openedReady = true; show('phones'); }
    // The Call center's setup where the business phone is already set up: it says so, and Go to the Call center.
    else if (only === 'phone' && object(status.done).phone && registered()) show('done');
  }).catch((error) => { draw(); fail(error); });
  // While registration or the domain workflow shows, Back and the phone's back walk its pages, and its first page's Back
  // returns here.
  const flow = () => domainFlow || phoneFlow;
  return { valid: () => true, back: () => flow()?.back?.() === true, backDepth: () => flow() ? Number(flow().depth?.()) || 0 : 0,
    destroy(){ alive = false; watcher?.disconnect(); phoneFlow?.close?.(); void domainFlow?.close?.({ reason: 'host', force: true }); } };
}
export default mount;

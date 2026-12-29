// The business phone (texts and calls, one carrier registration), set up the same way wherever a setup offers it
// (FM-515): the Communications setup (comms-setup.js) and the appointment setup (appointments-setup.js) both call
// setUpTexting. It turns texts and calls on (comms.setup.start { channel: phone }, a published action run as the person),
// then runs carrier registration (10DLC), the same workflow as Phone Settings (settings/sms-registration.js, simulated on
// development), as more steps of the setup that asked (GP-138): drawn in its step, named in its title, with Back on the
// first one returning to the page it came from. It reads where registration stands once it is left.
// GP-189: every way into registration starts on the one page that says what it is (10DLC), its steps and how long it
// takes (drawRegistrationIntro): Back there returns to the page it came from, and Back on registration's first step
// returns to it. The Call center's setup opens on that page itself. It is the only page drawn here. GP-207: the email
// domain workflow is drawn in the Communications setup's step the same way (workflowHere loads it there).
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const clean = (value) => String(value ?? '').trim();
const REGISTRATION_SRC = '/libraries/apps/settings/sms-registration.js?v=20261228-gp747';
// What goes to the carriers and the box that agrees to it, on both Reviews.
const AGREEMENT_SRC = '/libraries/flows/sms-agreement.js?v=20261228-gp747';
const LAUNCH_POINT = 'comms.texting.setup';
const WIZARD_SRC = '/libraries/setup-wizard/setup-wizard.js?v=20261128-footer';
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

const CSS = `
.gxt{display:flex;flex-direction:column;gap:18px;min-width:0;padding:2px 0 8px;color:#101828}
.gxt p{margin:0;color:#475467;line-height:1.5}
.gxt-lead{font-size:15px}
.gxt-notice{padding:12px 14px;border-radius:12px;background:#fef3f2;color:#b42318!important;font-size:13px;line-height:1.45}
.gxt-steps{list-style:none;margin:0;padding:0;display:grid;gap:10px;counter-reset:gxt-step}
.gxt-steps li{display:flex;gap:14px;align-items:flex-start;padding:14px 16px;border:1px solid #e4e7ec;border-radius:16px;background:#fff;counter-increment:gxt-step}
.gxt-steps li::before{content:counter(gxt-step);flex:none;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font-size:13px;font-weight:750;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary,#d93025)}
.gxt-steps strong{display:block;font-size:15px;line-height:28px}.gxt-steps p{font-size:13px}
.gxt-error{color:#b42318!important;font-size:13px;min-height:1em}
.gxt-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:4px}
.gxt-spacer{flex:1}
.gxt-btn{height:40px;padding:0 16px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;color:#344054;font:inherit;font-size:14px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:8px;flex:none;white-space:nowrap}
.gxt-btn:hover{background:#f9fafb}.gxt-btn:disabled{opacity:.55;cursor:default}
.gxt-btn:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.gxt-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.gxt-btn.primary:hover{filter:brightness(.95)}
@media(max-width:640px){.gxt-actions .gxt-btn{flex:1 1 auto;height:46px;border-radius:12px}.gxt-actions .gxt-spacer{display:none}}
`;
function installStyle(){
  if (document.getElementById('gxt-css')) return;
  const style = document.createElement('style');
  style.id = 'gxt-css';
  style.textContent = CSS;
  document.head.appendChild(style);
}

export function loadScript(src, win = window){
  return new Promise((resolve, reject) => { const doc = win.document, script = doc.createElement('script'); script.src = src; script.onload = resolve; script.onerror = () => { script.remove(); reject(new Error('load failed')); }; doc.head.append(script); });
}
// A workflow drawn in the setup's own step (registration, the email domain, GP-207) loads in this window (a project
// window's too): the setup wizard, then each of `sources` until `ready(window)`.
export async function workflowHere(sources, ready){
  if (!window.FirstMateSetupWizard?.open) await loadScript(WIZARD_SRC);
  for (const src of sources) if (!ready(window)) await loadScript(src);
  if (!window.FirstMateSetupWizard?.open || !ready(window)) throw new Error('This could not load. Close the setup and try again.');
  return window;
}
const registrationHere = () => workflowHere([AGREEMENT_SRC, REGISTRATION_SRC], (win) => !!win.FirstMateSmsRegistration?.open && !!win.FirstMateSmsAgreement);

// The switches just turned on reach the page and the portal: capabilities, app flags and the session are read again,
// and the project Comms tab and the Communications page redraw their channels (Texts, Email).
export async function syncSessions(orgId){
  const wins = new Set([window]);
  try { if (window.top.location.origin === location.origin) wins.add(window.top); } catch {}
  await Promise.all([...wins].map(async (win) => {
    await Promise.all([win.PlatformAPI?.capabilities?.load?.(orgId, { refresh: true }), win.PlatformAPI?.appFlags?.load?.(orgId, { refresh: true })].map((p) => Promise.resolve(p).catch(() => null)));
    await Promise.resolve(win.Portal?.auth?.syncPlatformSession?.()).catch(() => null);
    win.dispatchEvent(new CustomEvent('fm:comms:setup-changed'));
  }));
}

/** A Communications setup action, run as the person in their organization. Starting a channel carries an idempotency key. */
export async function commsAction(orgId, action, input = {}){
  const key = action === 'comms.setup.start' ? `comms.setup.start:${orgId}:${input.channel}:${Date.now()}` : undefined;
  const result = await window.PlatformAPI.publication.invoke(orgId, action, { scope: 'organization', organizationId: orgId }, input, key ? { idempotencyKey: key } : {});
  return object(result.value ?? result.result ?? result);
}
/** Where carrier registration stands in a comms.setup.status answer: none, draft, submitted, approved or attention. */
export const registrationOf = (status) => clean(object(object(status).phone).registration) || 'none';
export const isRegistered = (status) => ['submitted', 'approved'].includes(registrationOf(status));
/** Texts are ready to send, or on their way: on, and the business registered (or under review). */
export const textingReady = (status) => !!object(object(status).done).phone && isRegistered(status);

/** The assistant is off for the company: only the step by step registration can set texting up. */
export function assistantOn(){
  try {
    const flags = window.Portal?.appFlags || window.PlatformAPI?.appFlags;
    if (flags?.current?.() && flags.has?.('apps', 'assistant') !== true && flags.value?.('apps', 'assistant', false) !== true) return false;
  } catch {}
  return true;
}
/**
 * GP-676: who registers the business. Asks the launch point `comms.texting.setup` (flows/launch.js): the agent that sets
 * texting up with the person (flow_template/sms_setup, the platform's default) opens over the page and this resolves
 * 'closed' once they close it, the pages around having read their switches again; 'step' is the caller's own step by step
 * registration (picked, or the agent is not there); 'cancelled' is the development selector closed.
 */
export async function textingAgent({ orgId, title = 'Set up your business phone' } = {}){
  if (!orgId || !assistantOn()) return 'step';
  try {
    if (!window.FirstMateFlowLaunch?.choose) await loadScript('/libraries/flows/launch.js');
    const guided = { id: 'guided', kind: 'guided_setup', experience_id: 'comms.call_center_setup', label: title, icon: 'fa-list-check' };
    const pick = await window.FirstMateFlowLaunch.choose(LAUNCH_POINT, { orgId, candidates: [guided], context: { title } });
    if (!pick) return 'cancelled';
    if (clean(pick.kind) !== 'agentic' || !clean(pick.flow_id)) return 'step';
    if (!window.FirstMateAgenticFlow?.open) await loadScript('/libraries/flows/agentic.js');
    // Its widgets, here even when this page has an older flow player that does not know them yet.
    if (!window.FirstMateSmsAgreement) await loadScript(AGREEMENT_SRC).catch(() => null);
    if (!window.FirstMateAgenticSmsWidgets) await loadScript('/libraries/flows/agentic-sms-widgets.js').catch(() => null);
    await new Promise((resolve, reject) => {
      const handle = window.FirstMateAgenticFlow.open(null, { orgId, flowId: pick.flow_id, subject: {}, onClose: resolve, onError: reject });
      if (!handle) reject(new Error('The setup could not open.'));
    });
    await syncSessions(orgId);
    return 'closed';
  } catch (error) { console.warn('[texting setup] the agent could not open; going step by step', error); return 'step'; }
}

/**
 * Carrier registration explained (GP-147, GP-189): what 10DLC is, its three steps and how long they take, and one button
 * into it (or on with a draft, or to fix what the carriers turned down). Drawn in `host`, named with `setTitle`; `L(key,
 * fallback)` and `esc` are the setup's. `headline` and `lead` replace the title and the line under it (a library entry's
 * options); `onBack`, when given, adds a Back. The error line (`[data-gxt-error]`) is the setup's to fill.
 */
export function drawRegistrationIntro(host, { L = (key, fallback) => fallback, esc = escapeHtml, status = {}, setTitle, headline = '', lead = '', onStart, onBack, footer = null } = {}){
  installStyle();
  setTitle?.(clean(headline) || L('gx_comms_register_title', 'Register your business for texting'));
  const state = object(object(status).done).phone ? registrationOf(status) : 'none';
  const step = (name, body) => `<li><div><strong>${esc(name)}</strong><p>${esc(body)}</p></div></li>`;
  const label = state === 'attention' ? L('gx_comms_register_fix', 'Fix your registration') : state === 'draft' ? L('gx_comms_register_continue', 'Continue registration') : L('gx_comms_register_start', 'Register for texting');
  host.innerHTML = `<div class="gxt" data-gxt-register>
      <p class="gxt-lead">${esc(clean(lead) || L('gx_comms_register_lead', 'Phone carriers require every business that texts customers to register first. This is called 10DLC registration. You do it once, and it keeps your texts from being blocked as spam.'))}</p>
      ${state === 'attention' ? `<p class="gxt-notice" role="status">${esc(L('gx_comms_phone_attention', 'Your registration needs changes before you can text.'))}</p>` : ''}
      <ol class="gxt-steps">
        ${step(L('gx_comms_register_step_business', 'Tell us about your business'), L('gx_comms_register_step_business_body', 'Your legal business name, EIN, a contact and your business number. About 5 minutes.'))}
        ${step(L('gx_comms_register_step_review', 'Carriers review it'), L('gx_comms_register_step_review_body', 'This usually takes a few days. There’s nothing else to do while you wait.'))}
        ${step(L('gx_comms_register_step_ready', 'Text and call customers'), L('gx_comms_register_step_ready_body', 'From your business number, with every text and call saved on the customer’s project.'))}
      </ol>
      <p class="gxt-error" role="alert" data-gxt-error></p>
      <div class="gxt-actions">${onBack ? `<button type="button" class="gxt-btn" data-gxt-back><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(L('gx_ui_back', 'Back'))}</button>` : ''}<span class="gxt-spacer"></span><button type="button" class="gxt-btn primary" data-gxt-start>${esc(label)}</button></div>
    </div>`;
  // A host footer (flows phase 2): the buttons go there, in place of the page's own row.
  if (footer instanceof Element) { const row = host.querySelector('.gxt-actions'); footer.innerHTML = ''; [...row.querySelectorAll('button')].forEach((button) => footer.appendChild(button)); row.remove(); }
  const scope = footer instanceof Element ? footer : host;
  scope.querySelector('[data-gxt-start]').addEventListener('click', (event) => onStart?.(event.currentTarget));
  scope.querySelector('[data-gxt-back]')?.addEventListener('click', () => onBack?.());
}

/**
 * Sets up texts and calls. Where registration is not yet submitted, its explanation first (drawRegistrationIntro, in
 * `host`; Back there leaves, `left` 'back', with nothing turned on; `explain: false` where the setup has just shown it),
 * then on (when they are not yet), then carrier registration drawn in `host` (the setup's step) as more of its steps
 * (Back on its first step returns to the explanation), then on again, which reads where registration stands (on development
 * it connects the shared test line once submitted). `setTitle(text)` names each registration step in the setup's title;
 * `onStep()` follows each step change (the setup's phone back history, scroll to the top). `onStatus(status)` follows
 * every answer; `onRegistering(handle | false)` brackets the registration, `handle.back()` stepping back through it
 * (from its first step out of it) and `handle.depth()` saying how many steps that is. Returns
 * `footer` (an element, flows phase 2 "Host footer"): the explanation's buttons and registration's are drawn there, the
 * setup sheet's footer, instead of rows of their own; it is emptied when they are done.
 * `{ status, left }`: `left` is 'back' when the person went Back out of registration (nothing more was read), else how it
 * ended ('submitted', 'done', 'host', ...). Throws what failed. `resume: 'registration'` (a setup reopened where it was,
 * GP-203) goes straight into registration the first time round; its Back still returns to the explanation. The handle's
 * `at()` says which of the two is on screen.
 * GP-676: before the explanation it asks who does it (textingAgent): with the agent nothing is drawn here, and closing it
 * is `left` 'submitted' once registered, else 'back'. Not asked where the setup showed the explanation itself
 * (`explain: false`: it asked before it opened) nor back into registration.
 */
export async function setUpTexting({ orgId, status = {}, host = null, setTitle, onStep, alive = () => true, onStatus, onRegistering, explain = true, resume = '', L, esc, footer = null }){
  let current = status;
  const turnOn = async () => { current = await commsAction(orgId, 'comms.setup.start', { channel: 'phone' }); await onStatus?.(current); await syncSessions(orgId); };
  // Registered already, or nowhere to draw: on, and nothing more to ask.
  if (isRegistered(current) || !host) { if (!object(current.done).phone) await turnOn(); return { status: current, left: '' }; }
  if (!alive()) return { status: current, left: '' };
  explain = explain !== false;
  if (explain && !resume) {
    const how = await textingAgent({ orgId });
    if (how === 'cancelled') return { status: current, left: 'back' };
    if (how === 'closed') {
      current = await commsAction(orgId, 'comms.setup.status'); await onStatus?.(current);
      return { status: current, left: isRegistered(current) ? 'submitted' : 'back' };
    }
    if (!alive()) return { status: current, left: '' };
  }
  // `intro` is the explanation on screen (its back() and close() settle it), `workflow` registration's controller.
  let intro = null, workflow = null, left = '', ran = false, skipIntro = explain && resume === 'registration';
  const handle = {
    back: () => intro ? intro.back() : workflow?.back?.() === true,
    depth: () => intro ? 1 : (explain ? 1 : 0) + Math.max(0, Number(workflow?.depth?.()) || 0),
    at: () => intro ? 'explain' : 'registration',
    close: () => { intro?.close(); void workflow?.close?.({ reason: 'host', force: true }); },
  };
  const ask = () => new Promise((resolve) => {
    const settle = (how) => { if (intro) { intro = null; resolve(how); } return true; };
    intro = { back: () => settle('back'), close: () => settle('host') };
    drawRegistrationIntro(host, { L, esc, status: current, setTitle, footer, onStart: () => settle('start'), onBack: () => settle('back') });
    onStep?.();
  });
  onRegistering?.(handle);
  try {
    for (;;) {
      if (explain && !skipIntro) {
        const answer = await ask();
        if (answer !== 'start' || !alive()) { left = answer === 'start' ? '' : answer; break; }
        (footer || host).querySelector('[data-gxt-start]')?.setAttribute('disabled', '');
      }
      skipIntro = false;
      if (!object(current.done).phone) await turnOn();
      if (isRegistered(current) || !alive()) break;
      await registrationHere();
      if (!alive()) break;
      host.innerHTML = '<div class="gxs-module-loading" data-texting-loading><span class="gxs-spin" aria-hidden="true"></span></div>';
      ran = true;
      if (footer) footer.innerHTML = '';
      const ended = await window.FirstMateSmsRegistration.open({ orgId, container: host, setTitle, onStep, ...(footer ? { footer } : {}),
        onOpen: (controller) => { workflow = controller; if (!alive()) { void controller?.close?.({ reason: 'host', force: true }); return; } host.querySelector('[data-texting-loading]')?.remove(); onStep?.(); } });
      workflow = null;
      left = clean(object(ended).reason);
      // Back on registration's first step is back on the explanation (where there is one); from there Back leaves.
      if (left !== 'back' || !explain || !alive()) break;
      left = '';
    }
  } finally { intro = null; workflow = null; if (footer) footer.innerHTML = ''; onRegistering?.(false); }
  if (!ran || left === 'back' || !alive()) return { status: current, left };
  await turnOn();
  return { status: current, left };
}

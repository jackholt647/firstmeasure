/* libraries/flows/agentic-sms-widgets.js
 * The agentic SMS setup's widgets (GP-676; flow_template/sms_setup, docs/architecture/guided-experiences.md, "Texting
 * setup"): the widget source `sms` for the agentic player (agentic.js loads this file before the conversation draws).
 * Carrier registration (10DLC) in pieces small enough to answer one at a time. `config.section`:
 *
 *   kind      the kind of business, one tap                                  business its legal name and tax ID (EIN)
 *   brand     the name customers know, its website                           contact  who the carriers and customers reach
 *   address   the business address                                           program  what they text customers about
 *   consent   how customers agree to be texted                               wording  the example texts and consent wording
 *   number    look for a texting number by area code and reserve it          plan     the texting plan, paid for here
 *   review    everything on one page, the person's agreement, and submit     code     the one person business's identity code
 *   status    the carriers' review: where it is, and what to do when they turned it down
 *
 * Answers are read and saved through comms.sms_setup.status and .save, the same as the agent's tools
 * (comms/sms-assistant.ts), which push a render: every open widget reads again. The tax ID, agreeing, submitting, reserving
 * a number, the code and paying are only ever the person's tap here, through the registration's own routes
 * (messaging/api.ts, the ones Phone Settings' wizard uses) and platform billing's own checkout. A tax ID is never said in
 * the conversation.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticSmsWidgets) return;
  const VERSION = '20261228-gp747';
  const SCRIPT_SRC = String(document.currentScript?.src || '');
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const digits = (value) => text(value).replace(/\D/g, '');
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', `agentic_sms_${key}`, value, values) ?? value; };
  const phoneText = (value) => { const d = digits(value).replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : text(value); };
  const andList = (items) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${t('and', 'and')} ${items.at(-1)}`;

  const TYPES = () => [
    ['company', 'fa-building', t('type_company', 'Company'), t('type_company_body', 'An LLC, corporation or partnership with a tax ID. Most are this.')],
    ['sole_proprietor', 'fa-user', t('type_sole', 'Just me'), t('type_sole_body', 'One person with no tax ID (EIN).')],
    ['nonprofit', 'fa-hand-holding-heart', t('type_nonprofit', 'Nonprofit'), t('type_nonprofit_body', 'A 501(c) organization.')],
    ['government', 'fa-landmark', t('type_government', 'Government'), t('type_government_body', 'A city, county or agency.')],
    ['public_company', 'fa-chart-line', t('type_public', 'Publicly traded'), t('type_public_body', 'Its stock trades on an exchange.')]
  ];
  const PURPOSES = () => [
    ['conversations', 'fa-comments', t('purpose_conversations', 'Talk with customers'), t('purpose_conversations_body', 'Texts back and forth with leads and customers.')],
    ['updates', 'fa-calendar-check', t('purpose_updates', 'Job updates'), t('purpose_updates_body', 'Appointment reminders, project updates, estimates and billing.')],
    ['marketing', 'fa-bullhorn', t('purpose_marketing', 'Offers and reviews'), t('purpose_marketing_body', 'Promotions, review and referral requests. Customers agree to these separately.')]
  ];
  const METHODS = () => [
    ['in_person', 'fa-handshake', t('method_in_person', 'In person or by phone'), t('method_in_person_body', 'You ask, and they say yes.')],
    ['paper_form', 'fa-file-signature', t('method_paper', 'On a contract or form'), t('method_paper_body', 'A box they check or a line they sign.')],
    ['website_form', 'fa-window-maximize', t('method_website', 'On your website'), t('method_website_body', 'A form with a box to agree to texts.')],
    ['keyword', 'fa-key', t('method_keyword', 'They text you a word'), t('method_keyword_body', 'Like JOIN, shown on a sign or page.')]
  ];
  const STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA PR RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
  const WIDGET_OF = { business:'sms_business', brand:'sms_brand', contact:'sms_contact', address:'sms_address', program:'sms_program', consent:'sms_consent', number:'sms_number', review:'sms_review' };

  function injectStyles(){
    if (document.getElementById('fmasms-css')) return;
    const style = document.createElement('style'); style.id = 'fmasms-css';
    style.textContent = `
.fmasms{--line:var(--fm-border,#e4e7ec);--line-2:var(--fm-border-strong,#d0d5dd);--ink:var(--fm-text,#101828);--ink-2:var(--fm-text-2,#344054);--ink-3:var(--fm-text-3,#667085);--face:var(--fm-surface,#fff);--soft:var(--fm-surface-3,#f2f4f7);--tint:rgba(var(--primary-rgb,217,48,37),.07);display:flex;flex-direction:column;gap:16px;padding:4px 2px 12px;color:var(--ink);font-size:14px;min-width:0;max-width:640px;width:100%;margin:0 auto;box-sizing:border-box}
.fmasms *{box-sizing:border-box}
.fmasms h3{margin:0;font-size:18px;font-weight:750;letter-spacing:-.01em}
.fmasms h4{margin:0;font-size:13px;font-weight:700;color:var(--ink-2)}
.fmasms p{margin:0;color:var(--ink-3);line-height:1.5}
.fmasms-head{display:flex;flex-direction:column;gap:4px}
.fmasms-state{display:flex;align-items:center;gap:10px;min-height:160px;justify-content:center;color:var(--ink-3);text-align:center}
.fmasms-spin{display:inline-block;width:16px;height:16px;border-radius:50%;border:2px solid currentColor;border-top-color:transparent;animation:fmasmsSpin .8s linear infinite;flex:none;opacity:.8}
@keyframes fmasmsSpin{to{transform:rotate(360deg)}}
.fmasms-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.fmasms-tile{position:relative;display:flex;align-items:flex-start;gap:12px;padding:13px 14px;border:1px solid var(--line);border-radius:14px;background:var(--face);font:inherit;color:inherit;text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
.fmasms-tile:hover:not(:disabled){border-color:var(--fm-text-4,#98a2b3)}
.fmasms-tile>i{flex:none;width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:var(--soft);color:var(--ink-2);font-size:14px}
.fmasms-tile span{min-width:0;display:block}.fmasms-tile strong{display:block;font-size:14px;font-weight:700;line-height:1.35}.fmasms-tile small{display:block;margin-top:2px;color:var(--ink-3);font-size:12.5px;line-height:1.4}
.fmasms-tile[aria-pressed=true]{border-color:var(--primary,#d93025);background:var(--tint);box-shadow:0 0 0 1px var(--primary,#d93025)}
.fmasms-tile[aria-pressed=true]>i{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmasms-tile:disabled{cursor:default}
.fmasms-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 12px}
.fmasms-field{display:flex;flex-direction:column;gap:6px;min-width:0}.fmasms-field.wide{grid-column:1/-1}
.fmasms-field>span{font-size:13px;font-weight:650;color:var(--ink-2)}.fmasms-field>small{font-size:12.5px;color:var(--ink-3);line-height:1.4}
.fmasms :is(input:not([type=checkbox]),select,textarea){width:100%;min-width:0;height:44px;border:1px solid var(--line-2);border-radius:11px;padding:0 13px;background:var(--face);color:var(--ink);font:inherit;font-size:15px;outline:none;margin:0}
.fmasms.fmasms textarea{height:auto;min-height:84px;padding:11px 13px;line-height:1.45;resize:vertical;font-size:14px}
.fmasms :is(input,select,textarea):focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.14)}
.fmasms :is(input,select,textarea):disabled{background:var(--soft);color:var(--ink-3)}
.fmasms-note{display:flex;gap:10px;align-items:flex-start;padding:11px 13px;border-radius:12px;background:var(--soft);color:var(--ink-2);font-size:13px;line-height:1.45}
.fmasms-note i{margin-top:2px;color:var(--ink-3)}
.fmasms-note.warn{background:var(--fm-warning-soft,#fffaeb);color:var(--fm-warning,#b54708)}.fmasms-note.warn i{color:inherit}
.fmasms-note.good{background:var(--fm-success-soft,#ecfdf3);color:var(--fm-success,#067647)}.fmasms-note.good i{color:inherit}
.fmasms-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.fmasms-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:0 18px;border:1px solid var(--line-2);border-radius:11px;background:var(--face);color:var(--ink-2);font:inherit;font-size:14px;font-weight:700;cursor:pointer}
.fmasms-btn:hover:not(:disabled){background:var(--fm-surface-2,#f9fafb)}
.fmasms-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}.fmasms-btn.primary:hover:not(:disabled){background:var(--primary,#d93025);filter:brightness(.95)}
.fmasms-btn:disabled{opacity:.55;cursor:default}
.fmasms-link{align-self:flex-start;border:0;background:none;padding:4px 0;font:inherit;font-size:13.5px;font-weight:650;color:var(--primary-readable,var(--primary,#d93025));cursor:pointer;text-align:left;text-decoration:none}
.fmasms-link:hover{text-decoration:underline}
.fmasms :is(button,a,summary):focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.fmasms-error{color:var(--fm-danger,#b42318)!important;font-size:13px}.fmasms-error:empty{display:none}
.fmasms-bubbles{display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:16px;background:var(--soft)}
.fmasms-bubble{display:flex;flex-direction:column;gap:4px}.fmasms.fmasms .fmasms-bubble textarea{background:var(--face);border-color:transparent;border-radius:16px 16px 16px 5px;min-height:72px}
.fmasms-bubble small{padding-left:6px;font-size:12px;color:var(--ink-3)}
.fmasms details{border:1px solid var(--line);border-radius:14px;padding:0 14px}.fmasms summary{padding:13px 0;font-weight:700;font-size:13.5px;color:var(--ink-2);cursor:pointer}.fmasms details[open]{padding-bottom:14px}.fmasms details>.fmasms-field+.fmasms-field{margin-top:12px}
.fmasms-search{display:flex;gap:8px}.fmasms-search input{max-width:170px;font-size:17px;letter-spacing:.06em}
.fmasms-numbers{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px}
.fmasms-number{display:flex;flex-direction:column;gap:1px;padding:11px 13px;border:1px solid var(--line);border-radius:12px;background:var(--face);font:inherit;color:inherit;text-align:left;cursor:pointer}
.fmasms-number strong{font-size:15px;font-variant-numeric:tabular-nums}.fmasms-number small{color:var(--ink-3);font-size:12.5px}
.fmasms-number:hover:not(:disabled){border-color:var(--fm-text-4,#98a2b3)}.fmasms-number[aria-pressed=true]{border-color:var(--primary,#d93025);box-shadow:0 0 0 1px var(--primary,#d93025);background:var(--tint)}
.fmasms-rows{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:14px;background:var(--face);overflow:hidden}
.fmasms-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;align-items:center;padding:12px 14px;border:0;border-top:1px solid var(--line);background:none;width:100%;font:inherit;color:inherit;text-align:left}
.fmasms-row:first-child{border-top:0}button.fmasms-row{cursor:pointer}button.fmasms-row:hover{background:var(--fm-hover,rgba(16,24,40,.04))}
.fmasms-row small{display:block;font-size:12px;font-weight:650;color:var(--ink-3)}.fmasms-row strong{display:block;font-size:14px;font-weight:650;overflow-wrap:anywhere;line-height:1.4}
.fmasms-row em{font-style:normal;font-size:12.5px;font-weight:650;color:var(--ink-3)}.fmasms-row em.warn{color:var(--fm-warning,#b54708)}.fmasms-row em.good{color:var(--fm-success,#067647)}
.fmasms-sent{display:grid;gap:8px;min-width:0}.fmasms-sent-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.fmasms .fmasms-sent-head h4{font-size:15px}
.fmasms-agree{display:grid;grid-template-columns:22px minmax(0,1fr);gap:12px;align-items:start;padding:14px;border:1px solid var(--line-2);border-radius:14px;cursor:pointer;line-height:1.45;color:var(--ink-2);font-size:13.5px}
.fmasms-agree input{width:20px;height:20px;margin:1px 0 0;accent-color:var(--primary,#d93025)}
.fmasms-plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
.fmasms-plan{display:flex;flex-direction:column;gap:8px;padding:16px;border:1px solid var(--line);border-radius:16px;background:var(--face)}.fmasms-plan[data-mine=true]{border-color:var(--primary,#d93025);box-shadow:0 0 0 1px var(--primary,#d93025)}
.fmasms-plan b{font-size:22px;letter-spacing:-.02em}.fmasms-plan b small{font-size:13px;font-weight:600;color:var(--ink-3);letter-spacing:0}.fmasms-plan ul{margin:0;padding:0;list-style:none;display:grid;gap:6px;font-size:13px;color:var(--ink-2)}.fmasms-plan li i{color:var(--fm-success,#067647);margin-right:8px}.fmasms-plan .fmasms-btn{margin-top:auto}
.fmasms-track{display:flex;flex-direction:column;margin:0;padding:0;list-style:none}
.fmasms-track li{position:relative;display:grid;grid-template-columns:30px minmax(0,1fr);gap:12px;padding-bottom:18px}.fmasms-track li:last-child{padding-bottom:0}
.fmasms-track li:not(:last-child)::before{content:"";position:absolute;left:14px;top:30px;bottom:0;width:2px;background:var(--line)}
.fmasms-track i{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font-size:12px;background:var(--soft);color:var(--ink-3)}
.fmasms-track li[data-state=done] i{background:var(--fm-success,#067647);color:var(--face)}.fmasms-track li[data-state=pending] i{background:var(--tint);color:var(--primary-readable,var(--primary,#d93025))}.fmasms-track li[data-state=attention] i{background:var(--fm-danger-soft,#fef3f2);color:var(--fm-danger,#b42318)}
.fmasms-track strong{display:block;line-height:30px;font-size:14px}.fmasms-track small{display:block;margin-top:-3px;color:var(--ink-3);font-size:12.5px;line-height:1.45}
.fmasms-code input{max-width:210px;font-size:22px;letter-spacing:.3em;font-variant-numeric:tabular-nums}
.fmasms-changed{animation:fmasmsFlash 1.1s ease}@keyframes fmasmsFlash{0%{background:rgba(var(--primary-rgb,217,48,37),.09)}100%{background:transparent}}
@media(max-width:560px){.fmasms-tiles{grid-template-columns:1fr}.fmasms-fields>.fmasms-field:not(.half){grid-column:1/-1}.fmasms-foot .fmasms-btn.primary{flex:1 1 100%;min-height:48px}.fmasms :is(input:not([type=checkbox]),select,textarea){font-size:16px}}
@media(prefers-reduced-motion:reduce){.fmasms *{animation:none!important}}`;
    document.head.append(style);
  }

  // ---- The platform as the portal has it: the two published actions, and the registration's own routes.
  const api = () => root.PlatformAPI || root.parent?.PlatformAPI || null;
  async function invoke(orgId, action, input = {}, write = false){
    const P = api();
    if (!P?.publication?.invoke) throw new Error(t('unavailable', 'Texting can’t be set up here.'));
    const result = await P.publication.invoke(orgId, action, { scope:'organization', organizationId:orgId }, input, write ? { idempotencyKey:`${action}:${Date.now()}:${Math.random().toString(36).slice(2)}` } : {});
    return object(result?.value ?? result?.result ?? result);
  }
  const read = (orgId) => invoke(orgId, 'comms.sms_setup.status');
  const messagingBase = () => new URL((text(api()?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/messaging'), location.href).href.replace(/\/$/, '');
  function route(orgId, registration, path, options = {}){
    const P = api();
    if (!P?.request) throw new Error(t('unavailable', 'Texting can’t be set up here.'));
    return P.request(`${messagingBase()}/organizations/${encodeURIComponent(orgId)}/sms/compliance-profiles/${encodeURIComponent(registration)}${path}`, options);
  }
  const post = (orgId, registration, path, body = {}) => route(orgId, registration, path, { method:'POST', body });
  /** Texts just turned on, or the registration went in: the pages around read their switches again (texting-setup.js). */
  async function sync(orgId){
    try {
      const wins = new Set([root]); try { if (root.top.location.origin === location.origin) wins.add(root.top); } catch (_) {}
      await Promise.all([...wins].map((win) => Promise.resolve(win.Portal?.CustomerPhone?.refreshStatus?.()).catch(() => null)));
      const module = await import(new URL('../guided-experiences/texting-setup.js', SCRIPT_SRC || `${location.origin}/libraries/flows/`).href);
      await module.syncSessions(orgId);
    } catch (_) {}
  }
  let billingLoading = null;
  function billing(){
    if (root.FirstMatePlatformBilling?.review) return Promise.resolve(root.FirstMatePlatformBilling);
    billingLoading ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = new URL(`../apps/settings/platform-billing.js?v=${VERSION}`, SCRIPT_SRC || `${location.origin}/libraries/flows/`).href;
      tag.onload = () => (root.FirstMatePlatformBilling?.review ? resolve(root.FirstMatePlatformBilling) : reject(new Error(t('plan_failed', 'The plans couldn’t load. Try again.'))));
      tag.onerror = () => { billingLoading = null; reject(new Error(t('plan_failed', 'The plans couldn’t load. Try again.'))); };
      document.head.append(tag);
    });
    return billingLoading;
  }
  // Back from Stripe's checkout (the page reopened the setup): asked once for the page, by whichever widget draws first.
  let checkoutBack = null;
  function checkoutReturned(orgId){
    return checkoutBack ||= (async () => {
      let search = ''; try { search = root.top.location.search; } catch (_) { search = location.search; }
      if (!new URLSearchParams(search).get('billing_checkout')) return null;
      return (await billing()).returned(orgId);
    })().catch(() => null);
  }

  // ---- Small pieces of markup.
  const head = (title, lead = '') => `<div class="fmasms-head"><h3>${esc(title)}</h3>${lead ? `<p>${esc(lead)}</p>` : ''}</div>`;
  const note = (icon, body, kind = '') => `<div class="fmasms-note ${kind}"><i class="fas ${icon}" aria-hidden="true"></i><span>${esc(body)}</span></div>`;
  const row = (label, value, mark = '', widget = '') => `<${widget ? `button type="button" data-do="open" data-widget="${esc(widget)}"` : 'div'} class="fmasms-row"><span><small>${esc(label)}</small><strong>${esc(value)}</strong></span>${mark}</${widget ? 'button' : 'div'}>`;

  /**
   * One section: reads the setup, draws itself with `html(status, ui)`, and keeps what the person is typing while it is
   * read again (the agent saved something, the carriers answered). `ui.value(name)` is what they typed, else what is saved.
   */
  const DRAWN = new Set();
  /** What one section reads or saves, the others on the page show too: nothing open is left behind. */
  const share = (orgId, next, from) => { for (const other of DRAWN) if (other !== from && other.orgId === orgId) other.take(next); };
  function mountSection(el, ctx, def){
    injectStyles();
    const orgId = text(ctx.orgId);
    let gone = false, status = null, typed = {}, busy = '', error = '', flash = false, failed = '', ticket = 0;
    const ui = {
      orgId, ctx, state:{},
      get status(){ return status; }, get busy(){ return busy; }, get locked(){ return ['submitted', 'approved'].includes(status?.state); },
      value:(name) => name in typed ? typed[name] : status?.values?.[name] ?? '',
      set(name, value){ typed[name] = value; }, typed:() => ({ ...typed }),
      has:(name, item) => array(ui.value(name)).includes(item),
      piece:(id) => array(status?.pieces).find((entry) => entry.id === id) || { state:'missing', missing:[] },
      field(name, label, { type = 'text', hint = '', wide = false, half = false, value, placeholder = '', mode = '', max = 100, auto = 'off', rows = 0, open = false } = {}){
        const now = value ?? ui.value(name);
        const common = `data-f="${esc(name)}" maxlength="${max}" placeholder="${esc(placeholder)}" autocomplete="${auto}" ${mode ? `inputmode="${mode}"` : ''} ${(ui.locked && !open) || busy ? 'disabled' : ''}`;
        return `<label class="fmasms-field ${wide ? 'wide' : ''} ${half ? 'half' : ''}"><span>${esc(label)}</span>${rows ? `<textarea ${common} rows="${rows}">${esc(now)}</textarea>` : `<input type="${type}" ${common} value="${esc(now)}">`}${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
      },
      tiles:(name, options, many) => `<div class="fmasms-tiles" role="group">${options.map(([id, icon, label, body]) => `<button type="button" class="fmasms-tile" data-do="${many ? 'toggle' : 'pick'}" data-name="${name}" data-value="${id}" aria-pressed="${many ? ui.has(name, id) : ui.value(name) === id}" ${ui.locked || busy ? 'disabled' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span><strong>${esc(label)}</strong><small>${esc(body)}</small></span></button>`).join('')}</div>`,
      button:(action, label, { primary = true, icon = '', disabled = false } = {}) => `<button type="button" class="fmasms-btn ${primary ? 'primary' : ''}" data-do="${action}" ${disabled || busy ? 'disabled' : ''}>${busy === action ? '<span class="fmasms-spin" aria-hidden="true"></span>' : icon ? `<i class="fas ${icon}" aria-hidden="true"></i>` : ''}${esc(label)}</button>`,
      foot:(inner) => `<p class="fmasms-error" role="alert">${esc(error)}</p><div class="fmasms-foot">${inner}</div>`,
      /** The save button of a form: nothing once the carriers have it. */
      save:(piece) => ui.locked ? note('fa-lock', t('locked', 'The carriers have your registration, so this can’t be changed now.'))
        : ui.foot(ui.button('save', ui.piece(piece).state === 'missing' || Object.keys(typed).length ? t('save', 'Save') : t('looks_right', 'Looks right'), { icon:'fa-check' })),
      draw, fail:(message) => { error = text(message); draw(); },
      /** Runs one thing at a time; what fails says so under the form. */
      async run(name, work){
        if (busy || gone) return false;
        busy = name; error = ''; draw();
        try { await work(); return true; }
        catch (failure) { error = text(failure?.message) || t('failed', 'That didn’t work. Try again.'); return false; }
        finally { busy = ''; draw(); }
      },
      /** Saves answers as the agent would; the first one turns texts on, which the pages around need to know. */
      async saveAnswers(answers){
        const wasOn = status?.on === true;
        status = await invoke(orgId, 'comms.sms_setup.save', answers, true); typed = {}; share(orgId, status, me);
        if (!wasOn && status.on) void sync(orgId);
        return status;
      },
      /** A registration to act on (a number, the tax ID): made with the first answer, or here. */
      async registration(){ if (!status?.registration_id || !status.on) await ui.saveAnswers({ policy_pages:status?.values?.policy_pages || 'firstmate' }); return status.registration_id; },
      async reload(){ status = await read(orgId); share(orgId, status, me); return status; },
      // What a widget says is answered at once with the next question (comms/sms-questions.ts): it names the piece and itself.
      say:(message, context) => ctx.say?.(message, context?.sms_piece ? { ...context, sms_said:text(message).replace(/\s+/g, ' ').slice(0, 200) } : context)
    };
    function collect(){ for (const input of el.querySelectorAll('[data-f]')) if (document.activeElement === input || input.dataset.f in typed) typed[input.dataset.f] = input.value; }
    function draw(){
      if (gone) return;
      if (failed) { el.innerHTML = `<div class="fmasms"><div class="fmasms-state"><span>${esc(failed)}<br><br><button type="button" class="fmasms-btn" data-do="again">${esc(t('try_again', 'Try again'))}</button></span></div></div>`; return; }
      if (!status) { el.innerHTML = `<div class="fmasms"><div class="fmasms-state" role="status"><span class="fmasms-spin" aria-hidden="true"></span>${esc(t('loading', 'Loading your texting setup…'))}</div></div>`; return; }
      // The field being typed in keeps its caret, and an opened "more" stays open.
      const active = el.contains(document.activeElement) ? document.activeElement : null, name = active?.dataset?.f || '', at = active?.selectionStart ?? null, open = !!el.querySelector('details[open]');
      el.innerHTML = `<div class="fmasms ${flash ? 'fmasms-changed' : ''}" data-section="${esc(def.id)}">${def.html(status, ui)}</div>`;
      flash = false;
      if (open) el.querySelector('details')?.setAttribute('open', '');
      if (name) { const field = el.querySelector(`[data-f="${name}"]`); if (field && !field.disabled) { field.focus({ preventScroll:true }); try { if (at !== null) field.setSelectionRange(at, at); } catch (_) {} } }
    }
    const me = { orgId, take(next){
      if (gone || busy || !status || JSON.stringify(status) === JSON.stringify(next)) return;
      collect(); forget(next); status = next; draw();
    } };
    DRAWN.add(me);
    // What was just saved elsewhere (by the agent, or another widget) replaces what is typed in those fields only.
    function forget(next){ for (const name of Object.keys(typed)) if (JSON.stringify(status?.values?.[name]) !== JSON.stringify(next.values?.[name])) delete typed[name]; }
    async function load(render = null){
      const mine = ++ticket;
      try {
        const before = status, next = await read(orgId);
        if (gone || mine !== ticket) return;
        collect();
        if (before) forget(next);
        share(orgId, next, me);
        if (before && JSON.stringify(before) === JSON.stringify(next) && !render) return;
        status = next; failed = ''; flash = !!before && !!render;
        draw(); def.opened?.(ui, render, !before);
      } catch (failure) { if (!gone && mine === ticket) { if (!status) failed = text(failure?.message) || t('read_failed', 'Your texting setup couldn’t be loaded.'); draw(); } }
    }
    const actions = {
      again:() => { failed = ''; draw(); void load(); },
      open:(target) => { if (target.dataset.widget) ctx.open?.(target.dataset.widget); },
      pick:(target) => { collect(); typed[target.dataset.name] = target.dataset.value; error = ''; draw(); },
      toggle(target){ collect(); const { name, value } = target.dataset, now = array(ui.value(name)); typed[name] = now.includes(value) ? now.filter((item) => item !== value) : [...now, value]; error = ''; draw(); },
      ...def.actions
    };
    const onClick = (event) => { const target = event.target.closest('[data-do]'); if (!target || target.disabled || !el.contains(target)) return; collect(); void actions[target.dataset.do]?.(target, ui); };
    const onInput = (event) => { const name = event.target?.dataset?.f; if (!name) return; typed[name] = event.target.value; def.typed?.(name, event.target, ui); };
    const onKey = (event) => { if (event.key === 'Enter' && event.target.matches?.('input[data-f]')) { event.preventDefault(); el.querySelector('.fmasms-btn.primary:not(:disabled)')?.click(); } };
    el.addEventListener('click', onClick); el.addEventListener('input', onInput); el.addEventListener('keydown', onKey);
    draw(); void load();
    void checkoutReturned(orgId).then((back) => { if (back && !gone) def.paid?.(back, ui, load); });
    const stop = def.watch?.(ui, load);
    return { refresh:(render) => load(render || {}), destroy(){ gone = true; DRAWN.delete(me); stop?.(); el.removeEventListener('click', onClick); el.removeEventListener('input', onInput); el.removeEventListener('keydown', onKey); } };
  }

  /** A form: what it asks, what is required of it, and what the person says once it is saved. */
  function form(id, piece, { html, names, required = () => [], said, after }){
    return { id, html, names, paid:paidElsewhere, actions:{ save:(_target, ui) => ui.run('save', async () => {
      const missing = required(ui).filter(([name]) => { const value = ui.value(name); return Array.isArray(value) ? !value.length : !text(value); }).map(([, label]) => label);
      if (missing.length) throw new Error(t('add', 'Add {what}.', { what:andList(missing) }));
      const kept = ui.typed(), answers = {};
      // Everything on the form, not only what was typed: what came from company settings is confirmed by saving it.
      for (const name of names(ui)) { const value = ui.value(name); if (Array.isArray(value) ? value.length : text(value) || name in kept) answers[name] = Array.isArray(value) ? value : text(value); }
      await ui.saveAnswers(answers);
      await after?.(ui, kept);
      ui.say(said(ui.status.values, ui), { sms_piece:piece });
    }) } };
  }
  /** Back from paying while another widget is the first one drawn: the plan widget says how it went. */
  function paidElsewhere(back, ui){ ui.ctx.open?.('sms_plan'); }

  // ---- The pieces of the registration.
  const SOLE = (ui) => ui.value('business_type') === 'sole_proprietor';
  const PUBLIC = (ui) => ui.value('business_type') === 'public_company';
  const FORMS = {
    // One tap answers it: the rest of the setup depends on it.
    kind:{ id:'kind', paid:paidElsewhere, html:(status, ui) => `${head(t('kind_title', 'What kind of business is it?'), t('kind_lead', 'It decides what the carriers check.'))}
        <div class="fmasms-tiles" role="group">${TYPES().map(([id, icon, label, body]) => `<button type="button" class="fmasms-tile" data-do="kind" data-value="${id}" aria-pressed="${status.state !== 'none' && ui.value('business_type') === id}" ${ui.locked || ui.busy ? 'disabled' : ''}><i class="fas ${icon}" aria-hidden="true"></i><span><strong>${esc(label)}</strong><small>${esc(body)}</small></span></button>`).join('')}</div>
        ${ui.locked ? note('fa-lock', t('locked', 'The carriers have your registration, so this can’t be changed now.')) : ui.foot('')}`,
      actions:{ kind:(target, ui) => { const kind = target.dataset.value; ui.set('business_type', kind); return ui.run('kind', async () => {
        await ui.saveAnswers({ business_type:kind });
        ui.say({ company:t('say_kind_company', 'It’s a company.'), sole_proprietor:t('say_kind_sole', 'It’s just me, with no tax ID.'), nonprofit:t('say_kind_nonprofit', 'It’s a nonprofit.'), government:t('say_kind_government', 'It’s a government agency.'), public_company:t('say_kind_public', 'It’s a publicly traded company.') }[kind], { sms_piece:'business' });
      }); } } },
    business:form('business', 'business', {
      names:(ui) => ['business_type', ...(SOLE(ui) ? [] : ['legal_name']), ...(PUBLIC(ui) ? ['stock_symbol', 'stock_exchange', 'investor_email'] : [])],
      required:(ui) => SOLE(ui) ? [] : [['legal_name', t('need_legal_name', 'the legal business name')], ...(PUBLIC(ui) ? [['stock_symbol', t('need_symbol', 'the stock symbol')], ['stock_exchange', t('need_exchange', 'the stock exchange')], ['investor_email', t('need_investor', 'a contact email on the company’s domain')]] : [])],
      html:(status, ui) => `${head(SOLE(ui) ? t('business_title_sole', 'It’s just you') : t('business_title', 'What’s the legal name and tax ID?'), SOLE(ui) ? '' : t('business_lead', 'The carriers check these against the IRS record, so they have to match exactly.'))}
        ${SOLE(ui) ? note('fa-mobile-screen-button', t('business_sole', 'No tax ID needed. The carriers will text a code to your mobile to check it’s you.')) : `<div class="fmasms-fields">
          ${ui.field('legal_name', t('legal_name', 'Legal business name'), { wide:true, hint:t('legal_name_hint', 'Exactly as on your IRS letter, with LLC or Inc.'), auto:'organization' })}
          ${ui.field('ein', t('ein', 'Tax ID (EIN)'), { wide:true, value:'ein' in ui.typed() ? ui.typed().ein : '', placeholder:status.values.tax_id_last4 ? t('ein_on_file', 'On file, ending in {last4}', { last4:status.values.tax_id_last4 }) : '12-3456789', mode:'numeric', max:12, hint:t('ein_hint', 'Only the carriers see it. It’s never shown in this conversation.') })}
          ${PUBLIC(ui) ? `${ui.field('stock_symbol', t('stock_symbol', 'Stock symbol'), { max:20, half:true })}${ui.field('stock_exchange', t('stock_exchange', 'Exchange'), { max:20, placeholder:'NASDAQ', half:true })}${ui.field('investor_email', t('investor_email', 'Contact email on the company’s domain'), { wide:true, type:'email' })}` : ''}</div>`}
        ${ui.save('business')}${ui.locked ? '' : `<button type="button" class="fmasms-link" data-do="open" data-widget="sms_kind">${esc(t('business_kind', '{kind}. Not right?', { kind:TYPES().find(([id]) => id === ui.value('business_type'))?.[2] || '' }))}</button>`}`,
      after:async (ui, kept) => {
        if (SOLE(ui)) return;
        const ein = digits(kept.ein);
        if (!ein) { if (!ui.status.values.tax_id_last4) throw new Error(t('ein_missing', 'Add your tax ID (EIN). It’s 9 digits.')); return; }
        // Saved but for this: what they typed stays in the field so it can be fixed.
        if (ein.length !== 9) { ui.set('ein', kept.ein); throw new Error(t('ein_length', 'A tax ID (EIN) is 9 digits.')); }
        await route(ui.orgId, ui.status.registration_id, '', { method:'PATCH', body:{ brand:{ ein } } });
        await ui.reload();
      },
      said:(values) => values.business_type === 'sole_proprietor' ? t('say_kind_sole', 'It’s just me, with no tax ID.') : t('say_business', 'The business is {name}. I added the tax ID.', { name:values.legal_name })
    }),
    brand:form('brand', 'brand', {
      names:(ui) => ['brand_name', 'website', 'policy_pages', ...(ui.value('policy_pages') === 'own' ? ['privacy_url', 'terms_url'] : [])],
      required:(ui) => [['brand_name', t('need_brand', 'the name customers know')], ['website', t('need_website', 'your website')], ...(ui.value('policy_pages') === 'own' ? [['privacy_url', t('need_privacy', 'your privacy policy page')], ['terms_url', t('need_terms', 'your texting terms page')]] : [])],
      html:(status, ui) => `${head(t('brand_title', 'What do customers call you?'), t('brand_lead', 'Every text starts with this name, and the carriers look at your website.'))}
        <div class="fmasms-fields">${ui.field('brand_name', t('brand_name', 'Name customers know'), { wide:true, auto:'organization' })}${ui.field('website', t('website', 'Website'), { wide:true, mode:'url', placeholder:'www.yourcompany.com', auto:'url', max:500 })}</div>
        <p>${esc(ui.value('policy_pages') === 'own' ? t('policy_own_note', 'The carriers also read your privacy policy and texting terms.') : t('policy_note', 'FirstMate makes the privacy policy and texting terms pages the carriers require.'))} ${ui.locked ? '' : `<button type="button" class="fmasms-link" data-do="pick" data-name="policy_pages" data-value="${ui.value('policy_pages') === 'own' ? 'firstmate' : 'own'}">${esc(ui.value('policy_pages') === 'own' ? t('policy_use_ours', 'Make them for me') : t('policy_use_own', 'I have my own'))}</button>`}</p>
        ${ui.value('policy_pages') === 'own' ? `<div class="fmasms-fields">${ui.field('privacy_url', t('privacy_url', 'Privacy policy page'), { wide:true, mode:'url', max:500, placeholder:'https://' })}${ui.field('terms_url', t('terms_url', 'Texting terms page'), { wide:true, mode:'url', max:500, placeholder:'https://' })}</div>`
          : status.values.privacy_url && status.values.policy_pages === 'firstmate' ? `<p>${esc(t('policy_see', 'See them:'))} <a class="fmasms-link" href="${esc(status.values.privacy_url)}" target="_blank" rel="noopener">${esc(t('privacy_policy', 'privacy policy'))}</a> ${esc(t('and', 'and'))} <a class="fmasms-link" href="${esc(status.values.terms_url)}" target="_blank" rel="noopener">${esc(t('texting_terms', 'texting terms'))}</a></p>` : ''}
        ${ui.save('brand')}`,
      said:(values) => t('say_brand', 'Customers know us as {name}, and the website is {site}.', { name:values.brand_name, site:values.website.replace(/^https?:\/\//, '') })
    }),
    contact:form('contact', 'contact', {
      names:(ui) => ['first_name', 'last_name', 'email', 'phone', ...(SOLE(ui) ? ['mobile_phone'] : [])],
      required:(ui) => [['first_name', t('need_first', 'a first name')], ['last_name', t('need_last', 'a last name')], ['email', t('need_email', 'an email')], ['phone', t('need_phone', 'the business phone')], ...(SOLE(ui) ? [['mobile_phone', t('need_mobile', 'your mobile number')]] : [])],
      html:(status, ui) => `${head(t('contact_title', 'Who should the carriers contact?'), t('contact_lead', 'They rarely do. Customers who text HELP get this email too.'))}
        <div class="fmasms-fields">${ui.field('first_name', t('first_name', 'First name'), { half:true, auto:'given-name' })}${ui.field('last_name', t('last_name', 'Last name'), { half:true, auto:'family-name' })}
          ${ui.field('email', t('email', 'Support email'), { type:'email', auto:'email' })}${ui.field('phone', t('phone', 'Business phone'), { type:'tel', auto:'tel', max:40, value:phoneText(ui.value('phone')) })}
          ${SOLE(ui) ? ui.field('mobile_phone', t('mobile_phone', 'Your mobile'), { wide:true, type:'tel', max:40, value:phoneText(ui.value('mobile_phone')), hint:t('mobile_hint', 'The carriers text a code here to check it’s you.') }) : ''}</div>
        ${ui.save('contact')}`,
      said:(values) => t('say_contact', 'The contact is {name}, {email}, {phone}.', { name:`${values.first_name} ${values.last_name}`, email:values.email, phone:phoneText(values.phone) })
    }),
    address:form('address', 'address', {
      names:() => ['street', 'address2', 'city', 'state', 'postal_code'],
      required:() => [['street', t('need_street', 'the street')], ['city', t('need_city', 'the city')], ['state', t('need_state', 'the state')], ['postal_code', t('need_zip', 'the ZIP code')]],
      html:(status, ui) => `${head(t('address_title', 'What’s the business address?'), t('address_lead', 'Use the one on your tax records if you can.'))}
        <div class="fmasms-fields">${ui.field('street', t('street', 'Street'), { wide:true, auto:'address-line1' })}${ui.field('address2', t('address2', 'Suite or unit (optional)'), { wide:true, auto:'address-line2' })}${ui.field('city', t('city', 'City'), { wide:true, auto:'address-level2' })}
          <label class="fmasms-field half"><span>${esc(t('state', 'State'))}</span><select data-f="state" ${ui.locked || ui.busy ? 'disabled' : ''}><option value=""></option>${STATES.map((code) => `<option ${ui.value('state') === code ? 'selected' : ''}>${code}</option>`).join('')}</select></label>
          ${ui.field('postal_code', t('zip', 'ZIP code'), { half:true, mode:'numeric', max:10, auto:'postal-code' })}</div>
        ${ui.save('address')}`,
      said:(values) => t('say_address', 'The address is {address}.', { address:`${[values.street, values.address2, values.city].filter(Boolean).join(', ')}, ${values.state} ${values.postal_code}` })
    }),
    program:form('program', 'program', {
      names:() => ['purposes'],
      required:() => [['purposes', t('need_purpose', 'what you’ll text about')]],
      html:(status, ui) => `${head(t('program_title', 'What will you text about?'), t('program_lead', 'Pick everything that fits. Texts about anything else can be blocked.'))}
        ${ui.tiles('purposes', PURPOSES(), true)}
        ${ui.save('program')}`,
      said:(values) => t('say_program', 'We’ll text about: {purposes}.', { purposes:namesOf(PURPOSES(), values.purposes) })
    }),
    consent:form('consent', 'consent', {
      names:(ui) => ['opt_in_methods', ...(ui.has('opt_in_methods', 'website_form') ? ['opt_in_url'] : []), ...(ui.has('opt_in_methods', 'keyword') ? ['keyword_url'] : [])],
      required:(ui) => [['opt_in_methods', t('need_method', 'how customers agree')], ...(ui.has('opt_in_methods', 'website_form') ? [['opt_in_url', t('need_form_page', 'the page with your form')]] : []), ...(ui.has('opt_in_methods', 'keyword') ? [['keyword_url', t('need_keyword_page', 'the page that shows your word')]] : [])],
      html:(status, ui) => `${head(t('consent_title', 'How do customers agree to get texts?'), t('consent_lead', 'They have to say yes before you text them. Pick only what you really do.'))}
        ${ui.tiles('opt_in_methods', METHODS(), true)}
        ${ui.has('opt_in_methods', 'website_form') || ui.has('opt_in_methods', 'keyword') ? `<div class="fmasms-fields">${ui.has('opt_in_methods', 'website_form') ? ui.field('opt_in_url', t('opt_in_url', 'Page with the form'), { wide:true, mode:'url', max:500, placeholder:'https://' }) : ''}${ui.has('opt_in_methods', 'keyword') ? ui.field('keyword_url', t('keyword_url', 'Page that shows the word'), { wide:true, mode:'url', max:500, placeholder:'https://' }) : ''}</div>` : ''}
        ${note('fa-pen-nib', t('consent_note', 'From this, FirstMate writes the example texts and consent wording the carriers read.'))}
        ${ui.save('consent')}${ui.locked || ui.piece('consent').state === 'missing' ? '' : `<button type="button" class="fmasms-link" data-do="open" data-widget="sms_wording">${esc(t('see_wording', 'See the wording'))}</button>`}`,
      said:(values) => t('say_consent', 'Customers agree: {methods}.', { methods:namesOf(METHODS(), values.opt_in_methods) })
    }),
    wording:{ id:'wording', paid:paidElsewhere, html:(status, ui) => { const samples = status.values.samples;
      return `${head(t('wording_title', 'What the carriers will read'), t('wording_lead', 'Written from your answers. Change any line and it stays the way you wrote it.'))}
        <h4>${esc(t('samples_title', 'Example texts'))}</h4>
        <div class="fmasms-bubbles">${samples.map((sample, index) => `<div class="fmasms-bubble"><textarea data-f="sample_${index}" maxlength="255" rows="3" aria-label="${esc(t('sample_label', 'Example text {n}', { n:index + 1 }))}" ${ui.locked || ui.busy ? 'disabled' : ''}>${esc(`sample_${index}` in ui.typed() ? ui.typed()[`sample_${index}`] : sample)}</textarea></div>`).join('')}</div>
        <div class="fmasms-fields">${ui.field('disclosure', t('disclosure', 'What customers see or hear when they agree'), { wide:true, rows:5, max:600 })}</div>
        <details><summary>${esc(t('more_wording', 'The two descriptions for the carriers'))}</summary>${ui.field('description', t('description', 'What the texts are for'), { wide:true, rows:4, max:600 })}${ui.field('message_flow', t('message_flow', 'How customers agree'), { wide:true, rows:4, max:600 })}</details>
        ${ui.locked ? note('fa-lock', t('locked', 'The carriers have your registration, so this can’t be changed now.')) : ui.foot(`${ui.button('save', t('save_wording', 'Use this wording'), { icon:'fa-check' })}${status.values.standard_wording ? '' : ui.button('reset', t('reset_wording', 'Put FirstMate’s wording back'), { primary:false })}`)}`; },
      actions:{
        save:(_target, ui) => ui.run('save', async () => {
          const typed = ui.typed(), answers = {}, samples = ui.status.values.samples.map((sample, index) => `sample_${index}` in typed ? text(typed[`sample_${index}`]) : sample);
          for (const name of ['disclosure', 'description', 'message_flow']) if (name in typed && text(typed[name]) !== ui.status.values[name]) answers[name] = text(typed[name]);
          if (JSON.stringify(samples) !== JSON.stringify(ui.status.values.samples)) answers.samples = samples;
          if (Object.keys(answers).length) await ui.saveAnswers(answers);
          ui.say(Object.keys(answers).length ? t('say_wording_changed', 'I changed the wording. Use it like this.') : t('say_wording', 'The wording looks good.'), { sms_piece:'wording' });
        }),
        reset:(_target, ui) => ui.run('reset', () => ui.saveAnswers({ standard_wording:true }))
      } }
  };
  const capital = (value) => value.charAt(0).toUpperCase() + value.slice(1);
  const namesOf = (options, ids) => options.filter(([id]) => array(ids).includes(id)).map(([, , label]) => label.toLowerCase()).join(', ');

  // ---- The number: look by area code, pick one, reserve it.
  const number = {
    id:'number', paid:paidElsewhere,
    html(status, ui){
      const s = ui.state, primary = status.number.primary, changing = s.changing || !primary?.reserved, extra = !!s.adding, searching = changing || extra;
      const stateWords = { active:t('number_active', 'Ready'), waiting:t('number_waiting', 'Waiting for approval'), ordering:t('number_ordering', 'Being set up'), failed:t('number_failed', 'Couldn’t be set up') };
      const mine = primary?.reserved ? `<div class="fmasms-rows">${row(t('number_yours', 'Your number'), phoneText(primary.number), `<em class="good">${esc(primary.place || t('number_reserved', 'Reserved'))}</em>`)}${status.number.additional.map((entry) => row(t('number_extra', 'Additional number'), phoneText(entry.number), `<em class="${entry.state === 'failed' ? 'warn' : entry.state === 'active' ? 'good' : ''}">${esc(stateWords[entry.state] || '')}</em>`)).join('')}</div>` : '';
      const sent = ui.locked || status.review.steps.some((step) => step.id === 'carriers' && step.state !== 'todo');
      return `${head(primary?.reserved && !searching ? t('number_title_have', 'This is your business number') : extra ? t('number_title_extra', 'Pick another number') : t('number_title', 'Pick your business number'), primary?.reserved && !searching ? t('number_lead_have', 'Customers get your texts and calls from it.') : t('number_lead', 'Customers see it when you text or call. A local area code gets more answers.'))}
        ${mine}
        ${searching ? `<div class="fmasms-field"><span>${esc(t('area_code', 'Area code'))}</span><div class="fmasms-search"><input data-f="area_code" inputmode="numeric" maxlength="3" placeholder="512" autocomplete="off" aria-label="${esc(t('area_code', 'Area code'))}" value="${esc(ui.typed().area_code ?? s.area ?? '')}">${s.loading ? `<span class="fmasms-spin" style="align-self:center" role="status" aria-label="${esc(t('number_searching', 'Looking for numbers'))}"></span>` : ''}</div></div>
          ${s.found ? s.found.length ? `<div class="fmasms-numbers" role="group">${s.found.map((entry) => `<button type="button" class="fmasms-number" data-do="choose" data-number="${esc(entry.phone_number)}" aria-pressed="${s.choice?.phone_number === entry.phone_number}" ${ui.busy ? 'disabled' : ''}><strong>${esc(phoneText(entry.phone_number))}</strong><small>${esc([entry.locality, entry.region].filter(Boolean).join(', ') || t('number_local', 'US local number'))}</small></button>`).join('')}</div>` : note('fa-magnifying-glass', t('number_none', 'No numbers there right now. Try a nearby area code.')) : ''}
          ${ui.foot(`${ui.button('reserve', s.choice ? t('number_reserve', 'Reserve {number}', { number:phoneText(s.choice.phone_number) }) : t('number_reserve_none', 'Reserve'), { disabled:!s.choice, icon:'fa-check' })}${primary?.reserved ? ui.button('cancel', t('cancel', 'Cancel'), { primary:false }) : ''}`)}`
          : ui.foot(`${sent ? '' : ui.button('keep', t('number_keep', 'Keep this number'), { icon:'fa-check' })}${status.number.can_add ? ui.button('add', t('number_add', 'Add another number'), { primary:false, icon:'fa-plus' }) : ''}${sent ? '' : ui.button('change', t('number_change', 'Choose a different one'), { primary:false })}`)}`;
    },
    opened(ui, render, first){
      const s = ui.state, wanted = digits(object(render?.set ? render : ui.ctx.render).set?.area_code).slice(0, 3);
      if (wanted.length === 3 && (render?.set?.area_code || first)) { if (ui.status.number.primary?.reserved && !s.changing) { if (ui.status.number.can_add) s.adding = true; else s.changing = !ui.locked; } ui.set('area_code', wanted); return void search(ui, wanted); }
      // Their own area code first: the business phone's.
      if (first && !ui.status.number.primary?.reserved) { const own = digits(ui.status.values.phone).replace(/^1(?=\d{10}$)/, '').slice(0, 3); if (own.length === 3) void search(ui, own); }
    },
    typed(name, input, ui){ if (name !== 'area_code') return; const clean = digits(input.value).slice(0, 3); if (clean !== input.value) input.value = clean; ui.set('area_code', clean); if (clean.length === 3 && clean !== ui.state.area) void search(ui, clean); },
    actions:{
      choose(target, ui){ ui.state.choice = array(ui.state.found).find((entry) => entry.phone_number === target.dataset.number) || null; ui.draw(); },
      add(_target, ui){ Object.assign(ui.state, { adding:true, choice:null }); ui.draw(); },
      change(_target, ui){ Object.assign(ui.state, { changing:true, choice:null }); ui.draw(); },
      cancel(_target, ui){ Object.assign(ui.state, { adding:false, changing:false, choice:null }); ui.draw(); },
      keep(_target, ui){ ui.say(t('say_number_keep', 'Keep {number}.', { number:phoneText(ui.status.number.primary.number) }), { sms_piece:'number' }); },
      reserve:(_target, ui) => ui.run('reserve', async () => {
        const choice = ui.state.choice; if (!choice) return;
        const adding = !!ui.state.adding, replacing = !adding && !!ui.status.number.primary?.reserved, registration = await ui.registration();
        await post(ui.orgId, registration, adding ? '/add-number' : '/select-number', { phone_number:choice.phone_number, replace_number:replacing, display_number:phoneText(choice.phone_number), area_code:digits(choice.phone_number).replace(/^1/, '').slice(0, 3),
          locality:text(choice.locality), region:text(choice.region), features:['sms', 'mms'], monthly_cost:text(choice.monthly_cost), setup_cost:text(choice.setup_cost), currency:text(choice.currency) || 'USD' });
        Object.assign(ui.state, { adding:false, changing:false, choice:null, found:null });
        await ui.reload();
        ui.say(adding ? t('say_number_added', 'I added {number}.', { number:phoneText(choice.phone_number) }) : t('say_number', 'I reserved {number}.', { number:phoneText(choice.phone_number) }), { sms_piece:'number' });
      })
    }
  };
  async function search(ui, area){
    const s = ui.state, mine = s.ticket = (s.ticket || 0) + 1;
    Object.assign(s, { area, loading:true, choice:null }); ui.draw();
    try {
      const registration = ui.status.registration_id && ui.status.on ? ui.status.registration_id : await ui.registration();
      const answer = await route(ui.orgId, registration, `/available-numbers?area_code=${encodeURIComponent(area)}`);
      if (s.ticket !== mine) return;
      const taken = [ui.status.number.primary?.reserved ? ui.status.number.primary.number : '', ...ui.status.number.additional.map((entry) => entry.number)];
      s.found = array(answer.numbers).filter((entry) => !taken.includes(entry.phone_number)).slice(0, 12); s.loading = false; ui.draw();
    } catch (failure) { if (s.ticket === mine) { s.loading = false; s.found = null; ui.fail(failure?.message || t('number_search_failed', 'The numbers couldn’t be looked up. Try again.')); } }
  }

  // ---- The plan: what it costs, paid in platform billing's own checkout.
  const plan = {
    id:'plan',
    html(status, ui){
      const p = status.plan;
      if (!p) return `${head(t('plan_title_none', 'Nothing to pay for'))}${note('fa-circle-check', t('plan_none', 'Texting is already part of your FirstMate plan.'), 'good')}`;
      const back = ui.state.back;
      return `${head(p.current ? t('plan_title_have', 'Your texting plan') : t('plan_title', 'Pick a texting plan'), p.current ? '' : t('plan_lead', 'Billed monthly to your company. Change or cancel any time in Billing.'))}
        ${back ? note(back.paid ? 'fa-circle-check' : 'fa-circle-info', back.paid ? t('plan_paid', 'Payment received. Your plan is on.') : back.cancelled ? t('plan_cancelled', 'Checkout closed, so no plan was added. Pick one to try again.') : t('plan_unpaid', 'The payment didn’t finish, so no plan was added yet. Pick one to try again.'), back.paid ? 'good' : 'warn') : ''}
        <div class="fmasms-plans">${p.plans.map((entry) => { const mine = p.current?.id === entry.id; return `<div class="fmasms-plan" data-mine="${mine}"><h4>${esc(entry.name)}</h4><b>${esc(entry.price)} <small>${esc(t('plan_month', 'a month'))}</small></b>${entry.description ? `<p>${esc(entry.description)}</p>` : ''}${entry.highlights.length ? `<ul>${entry.highlights.map((line) => `<li><i class="fas fa-check" aria-hidden="true"></i>${esc(line)}</li>`).join('')}</ul>` : ''}${mine ? `<em class="fmasms-link" style="cursor:default;text-decoration:none">${esc(t('plan_yours', 'Your plan'))}</em>` : p.can_manage ? `<button type="button" class="fmasms-btn primary" data-do="buy" data-plan="${esc(entry.id)}" ${ui.busy ? 'disabled' : ''}>${esc(p.current ? t('plan_switch', 'Switch to this') : t('plan_choose', 'Choose this plan'))}</button>` : ''}</div>`; }).join('')}</div>
        ${p.can_manage ? `<p>${esc(p.card_on_file ? t('plan_card', 'You’ll see the total first, then we charge the card on file.') : t('plan_stripe', 'You’ll see the total first, then add a card securely with Stripe.'))}</p>` : note('fa-user-lock', t('plan_ask', 'Someone who manages billing has to pick the plan.'))}
        ${ui.foot(p.current ? ui.button('done', t('continue', 'Continue')) : ui.button('later', t('plan_later', 'Decide later'), { primary:false }))}`;
    },
    paid(back, ui, load){ ui.state.back = back; void load({}).then(() => { if (back.paid) ui.say(t('say_plan_paid', 'I paid for the texting plan.'), { sms_piece:'plan' }); }); },
    actions:{
      buy:(target, ui) => { const chosen = ui.status.plan.plans.find((entry) => entry.id === target.dataset.plan); return ui.run('buy', async () => {
        const paid = await (await billing()).review({ orgId:ui.orgId, priceId:chosen.id, returnSetup:'comms.call_center_setup' });
        if (!paid) return;
        ui.state.back = { paid:true }; await ui.reload(); void sync(ui.orgId);
        ui.say(t('say_plan', 'I picked the {plan} plan.', { plan:chosen.name }), { sms_piece:'plan' });
      }); },
      done:(_target, ui) => ui.say(t('say_plan_done', 'The plan is set.'), { sms_piece:'plan' }),
      later:(_target, ui) => ui.say(t('say_plan_later', 'I’ll decide on a plan later.'), { sms_piece:'plan' })
    }
  };

  // ---- Submitting. The same sequence as Phone Settings' wizard: the business first, then the texting program once the
  // business is verified (the carriers' side sends it on its own when that takes longer).
  const step = (status, id) => status.review.steps.find((entry) => entry.id === id)?.state;
  async function submit(ui, { replace = false } = {}){
    const id = ui.status.registration_id;
    // Agreeing is to exactly what was on the page when the box was ticked: anything saved since has to be read again.
    try { await root.FirstMateSmsAgreement.agree({ request:(path, options) => route(ui.orgId, id, path, options), agreement:{ hash:ui.state.agreed } }); }
    catch (failure) { ui.state.agreed = ''; await ui.reload(); throw failure; }
    await route(ui.orgId, id, '', { method:'PATCH', body:{ campaign:{ messageFlowConfirmed:true, ...(replace ? {} : { autoSubmitCampaign:true }) } } });
    if (!replace && ['todo', 'attention'].includes(step(ui.status, 'business'))) await post(ui.orgId, id, '/submit-brand', { submit:true });
    await goOn(ui, replace);
  }
  async function goOn(ui, replace = false){
    const id = ui.status.registration_id;
    const refreshed = await post(ui.orgId, id, '/refresh-status').catch(() => null);
    await ui.reload();
    const brand = text(object(refreshed?.profile).brand_status).toLowerCase(), verified = ['verified', 'vetted_verified', 'ok', 'approved'].includes(brand) || step(ui.status, 'business') === 'done';
    if (verified && (replace || ['todo', 'attention'].includes(step(ui.status, 'carriers')))) await post(ui.orgId, id, '/submit-campaign', { submit:true, ...(replace ? { replace_rejected_campaign:true } : {}) });
    // Reads where the registration stands, and on development connects the shared test line.
    await invoke(ui.orgId, 'comms.setup.start', { channel:'phone' }, true).catch(() => null);
    await ui.reload(); void sync(ui.orgId);
  }
  /** Everything the registration sends that was filled in for them, and the one box that agrees to it (sms-agreement.js). */
  const agreed = (ui) => !!ui.status.agreement?.hash && ui.state.agreed === ui.status.agreement.hash;
  const agreement = (ui, also = '') => root.FirstMateSmsAgreement?.html(ui.status.agreement, { checked:agreed(ui), locked:ui.locked && !also, disabled:!!ui.busy, attrs:'data-agree', also }) || note('fa-triangle-exclamation', t('agreement_missing', 'What goes to the carriers couldn’t be shown. Close this and open it again.'), 'warn');
  const review = {
    id:'review', paid:paidElsewhere,
    html(status, ui){
      const v = status.values, mark = (piece) => { const state = ui.piece(piece).state; return state === 'missing' ? `<em class="warn">${esc(t('missing', 'Missing'))}</em>` : state === 'confirm' ? `<em class="warn">${esc(t('check', 'Check this'))}</em>` : `<em>${esc(ui.locked ? '' : t('edit', 'Edit'))}</em>`; };
      const open = status.pieces.filter((entry) => entry.id !== 'review' && entry.state === 'missing');
      const typeName = TYPES().find(([id]) => id === v.business_type)?.[2] || '';
      const line = (piece, value) => { const entry = ui.piece(piece); return row(entry.label, entry.state === 'missing' ? t('needs', 'Needs {what}', { what:andList(entry.missing.slice(0, 3)) }) : value, mark(piece), WIDGET_OF[piece]); };
      return `${head(ui.locked ? t('review_title_sent', 'What the carriers have') : t('review_title', 'Check it over'), ui.locked ? '' : t('review_lead', 'Tap anything to change it. Then it goes to the carriers.'))}
        <div class="fmasms-rows">
          ${line('business', v.business_type === 'sole_proprietor' ? typeName : [v.legal_name, v.tax_id_last4 ? t('review_ein', 'EIN ending {last4}', { last4:v.tax_id_last4 }) : ''].filter(Boolean).join(' · '))}
          ${line('brand', [v.brand_name, v.website.replace(/^https?:\/\//, '')].filter(Boolean).join(' · '))}
          ${line('contact', [`${v.first_name} ${v.last_name}`.trim(), v.email, phoneText(v.phone)].filter(Boolean).join(' · '))}
          ${line('address', `${[v.street, v.address2, v.city].filter(Boolean).join(', ')}, ${v.state} ${v.postal_code}`)}
          ${line('program', capital(namesOf(PURPOSES(), v.purposes)))}
          ${line('consent', capital(namesOf(METHODS(), v.opt_in_methods)))}
          ${line('number', status.number.primary ? phoneText(status.number.primary.number) : '')}
        </div>
        ${open.length ? '' : `<div class="fmasms-sent"><div class="fmasms-sent-head"><h4>${esc(t('review_sent_title', 'What goes to the carriers'))}</h4>${ui.locked ? '' : `<button type="button" class="fmasms-link" data-do="open" data-widget="sms_wording">${esc(t('review_wording_change', 'Change wording'))}</button>`}</div>${agreement(ui)}</div>`}
        ${ui.locked ? note('fa-clock', status.state === 'approved' ? t('review_approved', 'Approved by the carriers.') : t('review_sent', 'Sent to the carriers. They usually take a few days.'), 'good')
          : open.length ? note('fa-circle-info', t('review_open', 'Finish {what} first.', { what:andList(open.map((entry) => entry.label.toLowerCase())) }), 'warn')
            : `<p>${esc(t('review_cost', 'Submitting registers {name} with the US phone carriers.', { name:v.brand_name || v.legal_name }))}</p>`}
        ${ui.locked ? '' : ui.foot(open.length ? '' : ui.button('submit', ui.busy === 'submit' ? t('submitting', 'Sending to the carriers…') : t('submit', 'Agree and submit'), { icon:'fa-paper-plane', disabled:!agreed(ui) }))}`;
    },
    actions:{ submit:(_target, ui) => ui.run('submit', async () => {
      if (!agreed(ui)) return;
      // Filled in from the company and never changed: checking it over and agreeing is saying it is right.
      const filled = Object.fromEntries(ui.status.pieces.filter((entry) => entry.state === 'confirm' && FORMS[entry.id]?.names).flatMap((entry) => FORMS[entry.id].names(ui)).map((name) => [name, ui.value(name)]).filter(([, value]) => Array.isArray(value) ? value.length : text(value)));
      if (Object.keys(filled).length) await ui.saveAnswers(filled);
      await submit(ui);
      ui.say(t('say_submitted', 'I submitted the registration.'), { sms_piece:'review' });
      ui.ctx.open?.(ui.status.review.code.needed ? 'sms_code' : 'sms_status');
    }) },
    watch(ui){
      const change = (event) => { if (event.target.matches?.('[data-agree]')) { ui.state.agreed = event.target.checked ? text(ui.status.agreement?.hash) : ''; ui.draw(); } };
      ui.ctx.element?.addEventListener('change', change);
      return () => ui.ctx.element?.removeEventListener('change', change);
    }
  };

  // ---- The identity code of a business that is one person.
  const code = {
    id:'code', paid:paidElsewhere,
    html(status, ui){
      const c = status.review.code;
      if (!c.needed) return `${head(t('code_title', 'Check it’s you'))}${status.review.steps[0]?.state === 'done' ? note('fa-circle-check', t('code_done', 'You’re verified. Nothing else to do here.'), 'good') : note('fa-circle-info', t('code_not_needed', 'There’s no code to enter right now.'))}`;
      return `${head(t('code_title', 'Check it’s you'), t('code_lead', 'The carriers text a code to {phone}.', { phone:phoneText(c.phone) }))}
        ${c.requested ? `<div class="fmasms-fields fmasms-code">${ui.field('otp', t('code_label', 'Code from the text'), { wide:true, mode:'numeric', max:10, open:true, auto:'one-time-code', value:ui.typed().otp || '', hint:status.simulated ? t('code_simulated', 'This is a test company, so no text is sent: any 6 digits work.') : '' })}</div>` : ''}
        ${ui.foot(c.requested ? `${ui.button('verify', t('code_verify', 'Verify'), { icon:'fa-check' })}${ui.button('send', t('code_again', 'Send it again'), { primary:false })}` : ui.button('send', t('code_send', 'Text me the code'), { icon:'fa-message' }))}`;
    },
    actions:{
      send:(_target, ui) => ui.run('send', async () => { await post(ui.orgId, ui.status.registration_id, '/sole-proprietor/otp/request'); await ui.reload(); }),
      verify:(_target, ui) => ui.run('verify', async () => {
        const pin = digits(ui.typed().otp);
        if (pin.length < 4) throw new Error(t('code_short', 'Enter the code from the text.'));
        await post(ui.orgId, ui.status.registration_id, '/sole-proprietor/otp/verify', { otp_pin:pin });
        await goOn(ui);
        ui.say(t('say_code', 'I entered the code.'), { sms_piece:'code' });
        ui.ctx.open?.('sms_status');
      })
    }
  };

  // ---- The carriers' review.
  const statusView = {
    id:'status', paid:paidElsewhere,
    html(status, ui){
      const r = status.review, trouble = r.trouble?.kind, icons = { done:'fa-check', pending:'fa-hourglass-half', attention:'fa-exclamation', todo:'fa-circle' };
      const words = { business:{ done:t('track_business_done', 'Your business matches its records.'), pending:t('track_business_pending', 'Usually a few minutes, sometimes a day.'), attention:t('track_business_bad', 'It didn’t match the IRS record.'), todo:'' },
        carriers:{ done:t('track_carriers_done', 'The carriers approved your texts.'), pending:t('track_carriers_pending', 'Usually a few days. Nothing to do while you wait.'), attention:t('track_carriers_bad', 'The carriers turned it down.'), todo:t('track_carriers_todo', 'Starts by itself after the business check.') },
        number:{ done:status.number.primary ? t('track_number_done', '{number} is ready to text.', { number:phoneText(status.number.primary.number) }) : '', todo:t('track_number_todo', 'Turns on as soon as you’re approved.'), pending:'', attention:'' } };
      const fixes = {
        business:[t('fix_business', 'Most often the legal name or tax ID doesn’t match the IRS letter. Fix it, then submit again.'), `<button type="button" class="fmasms-btn primary" data-do="open" data-widget="sms_business">${esc(t('fix_business_button', 'Check the business'))}</button>${ui.button('open_review', t('fix_review', 'Submit again'), { primary:false })}`],
        retry:[t('fix_retry', 'Sending it didn’t finish. Check it over and submit again.'), ui.button('open_review', t('fix_review', 'Submit again'))],
        suspended:[t('fix_suspended', 'The carriers paused your texting. Check again after you’ve heard from them.'), ui.button('check', t('check_now', 'Check now'))],
        appeal:[t('fix_appeal', 'You can ask for another review, free. Say what you corrected (for example, your website’s privacy policy).'), ''],
        replace:[t('fix_replace', 'A corrected registration can be sent. The carriers charge a new registration fee for it, and your number moves over once it’s approved.'), '']
      };
      const title = status.state === 'approved' ? t('status_title_ok', 'You’re approved to text') : trouble ? t('status_title_bad', 'The carriers need a fix') : status.state === 'submitted' ? t('status_title_sent', 'With the carriers') : t('status_title_none', 'Not submitted yet');
      const missing = !['submitted', 'approved'].includes(status.state) && !trouble;
      return `${head(title, r.submitted_at ? t('status_sent_on', 'Submitted {date}', { date:new Date(r.submitted_at).toLocaleDateString(undefined, { month:'long', day:'numeric' }) }) : '')}
        ${missing ? `${note('fa-circle-info', t('status_open', 'Finish the registration and submit it first.'))}${ui.foot(`<button type="button" class="fmasms-btn primary" data-do="open" data-widget="${esc(WIDGET_OF[status.next] || 'sms_review')}">${esc(t('status_continue', 'Continue'))}</button>`)}` : `
        <ol class="fmasms-track">${r.steps.map((entry) => `<li data-state="${entry.state}"><i class="fas ${icons[entry.state]}" aria-hidden="true"></i><span><strong>${esc({ business:t('track_business', 'Business check'), carriers:t('track_carriers', 'Carrier review'), number:t('track_number', 'Number ready') }[entry.id] || entry.label)}</strong><small>${esc(words[entry.id]?.[entry.state] || '')}</small></span></li>`).join('')}</ol>
        ${r.code.needed ? `${note('fa-mobile-screen-button', t('status_code', 'The carriers need to check it’s you first.'), 'warn')}<div class="fmasms-foot"><button type="button" class="fmasms-btn primary" data-do="open" data-widget="sms_code">${esc(t('status_code_button', 'Enter the code'))}</button></div>` : ''}
        ${trouble ? `${note('fa-triangle-exclamation', fixes[trouble][0], 'warn')}
          ${trouble === 'appeal' ? `<div class="fmasms-fields">${ui.field('reason', t('appeal_label', 'What did you correct?'), { wide:true, rows:3, max:600, value:ui.typed().reason || '' })}</div>` : ''}
          ${trouble === 'replace' ? `${agreement(ui, t('replace_agree', 'I also agree to the carriers’ fee for a new registration.'))}<button type="button" class="fmasms-link" data-do="open" data-widget="sms_program">${esc(t('replace_edit', 'Change what you text about first'))}</button>` : ''}
          ${ui.foot(trouble === 'appeal' ? ui.button('appeal', t('appeal_button', 'Ask for another review')) : trouble === 'replace' ? ui.button('replace', t('replace_button', 'Send a corrected one'), { disabled:!agreed(ui) }) : fixes[trouble][1])}` : ''}
        ${status.number.primary ? `<div class="fmasms-rows">${row(t('number_yours', 'Your number'), phoneText(status.number.primary.number), status.number.can_add ? `<em>${esc(t('number_manage', 'Add another'))}</em>` : '', 'sms_number')}${status.plan ? row(t('plan_label', 'Texting plan'), status.plan.current?.name || t('plan_not_picked', 'Not picked yet'), `<em class="${status.plan.current ? '' : 'warn'}">${esc(status.plan.current ? '' : t('plan_pick', 'Pick one'))}</em>`, 'sms_plan') : ''}${row(t('status_details', 'What you sent'), t('status_details_body', 'See everything the carriers have'), '', 'sms_review')}</div>` : ''}
        ${trouble ? '' : ui.foot(status.state === 'submitted' ? ui.button('check', t('check_now', 'Check now'), { primary:false, icon:'fa-rotate' }) : '')}`}`;
    },
    actions:{
      open_review:(_target, ui) => ui.ctx.open?.('sms_review'),
      check:(_target, ui) => ui.run('check', async () => { await post(ui.orgId, ui.status.registration_id, '/refresh-status'); await ui.reload(); }),
      appeal:(_target, ui) => ui.run('appeal', async () => {
        const reason = text(ui.typed().reason);
        if (reason.length < 20) throw new Error(t('appeal_short', 'Say what you corrected in a sentence or two.'));
        await post(ui.orgId, ui.status.registration_id, '/appeal-campaign', { appeal_reason:reason }); await ui.reload();
        ui.say(t('say_appeal', 'I asked the carriers for another review.'), { sms_piece:'review' });
      }),
      replace:(_target, ui) => ui.run('replace', async () => { if (!agreed(ui)) return; await submit(ui, { replace:true }); ui.say(t('say_submitted', 'I submitted the registration.'), { sms_piece:'review' }); })
    },
    watch(ui, load){
      const off = review.watch(ui);
      // The carriers answer while this is open: asked of them now and then, and drawn only when something changed.
      const stop = root.PlatformAttention?.every?.(30000, async () => {
        const status = ui.status;
        if (status?.state !== 'submitted' || status.simulated || ui.busy) return;
        await post(ui.orgId, status.registration_id, '/refresh-status').catch(() => null);
        await load();
      });
      return () => { off(); if (typeof stop === 'function') stop(); else stop?.stop?.(); };
    }
  };

  const SECTIONS = { ...FORMS, number, plan, review, code, status:statusView };
  const sectionOf = (ref) => { const section = text(object(ref?.config).section); return SECTIONS[section] ? section : 'kind'; };
  const handles = new Set();
  const SOURCES = {
    sms:{
      mount(element, ctx){
        const handle = mountSection(element, { ...ctx, element }, SECTIONS[sectionOf(ctx?.widget)]);
        const entry = { ...handle, section:sectionOf(ctx?.widget), destroy(){ handles.delete(entry); handle.destroy(); } };
        handles.add(entry);
        return entry;
      },
      // The agent saved something (comms/sms-assistant.ts pushes a render): every open widget reads again, the one it
      // names getting what it was told (an area code to look in).
      apply(render, ctx){ for (const entry of handles) void entry.refresh(entry.section === sectionOf(ctx?.widget) ? render : {}); }
    }
  };

  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticSmsWidgets = { version:VERSION, sources:SOURCES };
})(window);

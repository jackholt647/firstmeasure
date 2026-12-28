// The leads setup's steps (docs/architecture/flows.md, "The leads setup"). One setup-step module, one part per step
// (`options.part`): sources, contact, no_answer, questions, script, new_menu. The player mounts it in the standard step
// frame and saves `answer()` with `leads.setup.save` on Continue. It reads through the publication layer only
// (`lead-setup.status`) and writes nothing itself. It asks how the company handles a new lead, never how to configure
// anything; the script step shows the flow those answers make, plays it, and lets the person change its words.
const array = (value) => Array.isArray(value) ? value : [];
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const clean = (value) => String(value ?? '').trim();
const fold = (value) => clean(value).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

const css = `
.gxl{display:flex;flex-direction:column;gap:12px;min-width:0;padding-bottom:6px;color:#101828;font-size:13.5px}
.gxl-lead{margin:0;color:#475467;line-height:1.5}
.gxl-choices{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));padding:4px 0}
.gxl-choice{display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-start;gap:6px;width:100%;min-height:156px;padding:20px 18px;border:1.5px solid #eaecf0;border-radius:16px;background:#fff;font:inherit;text-align:left;cursor:pointer}
.gxl-choice[aria-pressed="true"]{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.12)}
.gxl-choice>i{width:40px;height:40px;margin-bottom:8px;border-radius:12px;display:grid;place-items:center;background:#f2f4f7;color:#475467;font-size:16px}
.gxl-choice[aria-pressed="true"]>i{background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary,#d93025)}
.gxl-choice strong{font-size:15px;font-weight:900;line-height:1.3}
.gxl-choice span{color:#667085;font-size:13px;font-weight:650;line-height:1.45}
@media(max-width:620px){.gxl-choice{min-height:0;flex-direction:row;flex-wrap:wrap;column-gap:12px;padding:14px 16px}.gxl-choice>i{margin-bottom:0}.gxl-choice span{flex-basis:100%}}
.gxl-list{display:flex;flex-direction:column;gap:8px}
.gxl-row{display:flex;align-items:center;gap:10px;padding:9px 12px;border:1px solid #e4e7ec;border-radius:12px;background:#fff}
.gxl-row[data-on="false"]{opacity:.6}
.gxl-row input[type=checkbox]{width:18px;height:18px;accent-color:var(--primary,#d93025)}
.gxl-row label{flex:1;min-width:0;font-weight:750}
.gxl-row .gxl-meta{color:#667085;font-size:12px;font-weight:650}
.gxl-icon{width:28px;height:28px;border:0;border-radius:8px;background:#f2f4f7;color:#475467;cursor:pointer}
.gxl-icon[disabled]{opacity:.35;cursor:default}
.gxl-add{display:flex;gap:8px}
.gxl-add input{flex:1;min-width:0;height:40px;border:1px solid #d0d5dd;border-radius:11px;padding:0 12px;font:inherit}
.gxl-add button,.gxl-btn{height:40px;padding:0 14px;border:1px solid #d0d5dd;border-radius:11px;background:#fff;font:inherit;font-weight:750;color:#344054;cursor:pointer}
.gxl-tip{display:flex;gap:8px;align-items:flex-start;padding:10px 12px;border-radius:12px;background:#f9fafb;color:#475467;font-weight:650;line-height:1.45}
.gxl-tip code{font-weight:800}
.gxl-map{display:flex;flex-direction:column;gap:10px}
.gxl-step{border:1px solid #e4e7ec;border-radius:14px;padding:12px 14px;background:#fff;display:flex;flex-direction:column;gap:8px}
.gxl-step h4{margin:0;font-size:13.5px;font-weight:900;display:flex;gap:8px;align-items:center}
.gxl-step h4 span{color:#98a2b3;font-weight:800;font-size:11px;text-transform:uppercase;letter-spacing:.05em}
.gxl-line{display:flex;gap:8px;align-items:flex-start}
.gxl-line>i{color:#98a2b3;margin-top:9px;width:14px;text-align:center}
.gxl-line textarea{flex:1;min-width:0;border:1px solid #e4e7ec;border-radius:10px;padding:8px 10px;font:inherit;font-size:13px;line-height:1.45;resize:vertical;min-height:40px}
.gxl-line .gxl-q{flex:1;padding:6px 0;font-weight:700}
.gxl-goes{display:flex;flex-wrap:wrap;gap:6px}
.gxl-goes span{font-size:12px;font-weight:750;padding:3px 9px;border-radius:999px;background:#f2f4f7;color:#344054}
.gxl-goes span.out{color:#fff}
.gxl-pages{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px}
.gxl-page{border:1px solid #e4e7ec;border-radius:14px;padding:14px;background:#fff;display:flex;flex-direction:column;gap:8px}
.gxl-page h4{margin:0 0 2px;font-size:14px;font-weight:900;display:flex;align-items:center;gap:8px}
.gxl-page h4 span{width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:#f2f4f7;color:#475467;font-size:11px}
.gxl-q{display:flex;flex-direction:column;gap:1px;font-weight:700;color:#344054;line-height:1.35}
.gxl-q small{color:#98a2b3;font-weight:650;font-size:11.5px}
.gxs:has(>*>*>*>.gxl-preview-step) [data-gxs=skip]{display:none!important}
.gxl-try{border:1px dashed #d0d5dd;border-radius:14px;padding:14px}
.gxl-menu{display:grid;grid-template-columns:minmax(0,1fr) 210px;gap:16px;align-items:start}
.gxl-mock{border-radius:14px;background:#f8fafc;border:1px solid #e4e7ec;padding:12px;display:flex;flex-direction:column;gap:8px}
.gxl-mock-btn{display:flex;align-items:center;gap:8px;justify-content:center;height:38px;border-radius:10px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-weight:850}
.gxl-mock-pop{background:#fff;border:1px solid #e4e7ec;border-radius:12px;box-shadow:0 8px 24px rgba(16,24,40,.1);padding:6px;display:flex;flex-direction:column}
.gxl-mock-pop div{display:flex;gap:10px;align-items:center;padding:8px 10px;border-radius:8px;font-weight:700;color:#344054}
.gxl-mock-pop div:first-child{background:#f2f4f7}
.gxl-mock-pop i{width:16px;color:#667085;text-align:center}
@media(max-width:620px){.gxl-menu{grid-template-columns:minmax(0,1fr)}}
`;
function installStyle(){
  if (document.getElementById('gx-leads-setup-style')) return;
  const style = document.createElement('style'); style.id = 'gx-leads-setup-style'; style.textContent = css; document.head.append(style);
}

const MENU = {
  lead: ['fa-user-plus', 'menu_lead', 'Lead', 'menu_lead_hint', 'Enter a call-in or walk-in lead in a few questions'],
  project: ['fa-folder-plus', 'menu_project', 'Project', 'menu_project_hint', 'Straight onto your board'],
  contact: ['fa-address-book', 'menu_contact', 'Contact', 'menu_contact_hint', 'A person or company, no job yet'],
  report: ['fa-file-lines', 'menu_report', 'Report', 'menu_report_hint', 'Order measurements'],
  document: ['fa-file-medical', 'menu_document', 'Document', 'menu_document_hint', 'A proposal, invoice or contract'],
  payment: ['fa-money-check-dollar', 'menu_payment', 'Payment', 'menu_payment_hint', 'Take a payment'],
  appointment: ['fa-calendar-plus', 'menu_appointment', 'Appointment', 'menu_appointment_hint', 'Book a visit']
};
// What a person reads and types in place of templates: [first name] stands for {{contact.first_name}}.
const TOKENS = [['{{contact.first_name}}', 'first name'], ['{{contact.name}}', 'name'], ['{{contact.phone}}', 'phone'], ['{{contact.email}}', 'email'], ['{{user.first_name}}', 'your name'], ['{{organization.name}}', 'company name']];
export const friendly = (value) => TOKENS.reduce((out, [template, word]) => out.split(template).join(`[${word}]`), String(value ?? ''));
export const templated = (value) => TOKENS.reduce((out, [template, word]) => out.split(`[${word}]`).join(template), String(value ?? ''));
const BLOCK_ICONS = { say: 'fa-quote-left', note: 'fa-circle-info', ask: 'fa-circle-question', choice: 'fa-code-branch', action: 'fa-bolt', contact: 'fa-address-book', project: 'fa-folder-plus', outcome: 'fa-flag-checkered', buttons: 'fa-arrow-pointer' };

// Each part's choices: [id, icon, label key, label, hint key, hint]. The cards and what the person says they picked
// (summary(), the agentic setup's reply in their words, GP-350) both read these.
const CHOICES = {
  sources: [
    ['phone', 'fa-phone', 'src_phone', 'Phone calls', 'src_phone_people', 'People who call you.'],
    ['website', 'fa-globe', 'src_website', 'Website forms', 'src_website_short', 'A form on your site sends you leads.'],
    ['email', 'fa-envelope-open-text', 'src_email', 'Lead emails', 'src_email_short', 'Your site or a lead service emails you leads.'],
    ['services', 'fa-plug', 'src_services', 'Lead services', 'src_services_names', 'Angi, Google, Facebook and others.']
  ],
  contact: [
    ['call', 'fa-phone-volume', 'contact_call', 'We call them', 'contact_call_hint', 'Most companies call a new lead first.'],
    ['text', 'fa-comment-sms', 'contact_text', 'We text them', 'contact_text_hint', 'A text first, then a call when they reply.'],
    ['email', 'fa-envelope', 'contact_email', 'We email them', 'contact_email_hint', 'An email first.'],
    ['none', 'fa-folder-open', 'contact_board', 'Straight onto our board', 'contact_board_hint', 'No script. New leads go on your board with your other jobs.']
  ],
  answering: [
    ['me', 'fa-user', 'who_me', 'Just me', 'who_me_hint', 'I take the calls myself, between everything else.'],
    ['team', 'fa-users', 'who_team', 'A few of us', 'who_team_hint', 'Whoever is free picks up.'],
    ['office', 'fa-headset', 'who_office', 'Office or call center staff', 'who_office_hint', 'People whose job is answering and calling leads.']
  ],
  approach: [
    ['script', 'fa-scroll', 'style_script', 'We follow a script', 'style_script_hint', 'What to say, what to ask and in what order, the same way every time. Good when several people make the calls.'],
    ['form', 'fa-clipboard-list', 'style_form_v2', 'We just get the info we need', 'style_form_hint_v2', 'No script: talk to them your way and fill in a few questions as you go.']
  ],
  no_answer: [
    ['text', 'fa-comment-sms', 'na_text', 'Send them a text', 'na_text_hint', '“We tried calling. When’s a good time to talk?”'],
    ['retry', 'fa-clock-rotate-left', 'na_retry', 'Try them again later', 'na_retry_hint', 'A to-do to call again in a few hours.'],
    ['email', 'fa-envelope', 'na_email', 'Send them an email', 'na_email_hint', 'A short note that you tried to reach them.']
  ]
};

export function mount(el, ctx){
  installStyle();
  const L = ctx.L, esc = ctx.esc;
  const T = (key, fallback) => esc(L(`gx_leads_${key}`, fallback));
  const part = clean(object(ctx.options).part) || 'contact';
  ctx.place?.keep?.(() => ({ page: part }));
  // The working state is this step's own copy: the frame writes each change() into ctx.answer, which holds answer()'s
  // shape (ids, not rows), so it is only read back here to start from what was answered before (going Back).
  const given = object(ctx.answer);
  let alive = true, status = null, player = null;
  const state = {};
  // GP-446: the form preview has no Skip. Its step's pane says it shows (.gxl-preview-step) for the sheet's rule, found at
  // .gxs > .gxs-sheet > .gxs-widget > .gxs-stage > .gxs-step; every page here is drawn by replacing el's children.
  const stepPane = el.closest('.gxs-step');
  if (stepPane) new MutationObserver(() => stepPane.classList.toggle('gxl-preview-step', !!el.querySelector('.gxl-form-preview'))).observe(el, { childList: true });
  el.innerHTML = '<div class="gxl"><span class="gxs-spin" aria-hidden="true"></span></div>';

  const report = () => ctx.change(answer(), summary());
  function answer(){
    if (part === 'sources') return { part, sources: array(state.sources) };
    if (part === 'contact') return { part, method: clean(state.method) };
    if (part === 'answering') return { part, who: clean(state.who) };
    if (part === 'approach') return { part, style: clean(state.style) };
    if (part === 'phone') return { part, choice: clean(state.choice) || 'later' };
    if (part === 'no_answer') return { part, actions: array(state.actions) };
    if (part === 'questions') return { part, questions: array(state.questions).filter((entry) => entry.on !== false).map(({ on: _on, ...entry }) => entry) };
    if (part === 'script') return { part, definition: state.definition };
    return { part, items: array(state.items).filter((entry) => entry.on).map((entry) => entry.id) };
  }

  /**
   * What the person picked, in their words (the agentic setup says it as their reply). Never the question: a part with
   * nothing to name says nothing, and the widget says a plain "Done".
   */
  function summary(){
    const named = (list, ids) => array(ids).map((id) => list.find((entry) => entry[0] === id)).filter(Boolean).map((entry) => L(`gx_leads_${entry[2]}`, entry[3]));
    if (part === 'sources') return named(CHOICES.sources, state.sources).join(', ');
    if (part === 'contact') return named(CHOICES.contact, [clean(state.method)]).join('');
    if (part === 'answering') return named(CHOICES.answering, [clean(state.who)]).join('');
    if (part === 'approach') return named(CHOICES.approach, [clean(state.style)]).join('');
    if (part === 'no_answer') return named(CHOICES.no_answer, state.actions).join(', ');
    if (part === 'phone') return clean(state.choice) === 'now' ? L('gx_leads_phone_now', 'Set it up now') : clean(state.choice) === 'later' ? L('gx_leads_phone_later', 'Later') : '';
    if (part === 'questions') return array(state.questions).filter((entry) => entry.on !== false).map((entry) => clean(entry.label)).filter(Boolean).join(', ');
    if (part === 'new_menu') return array(state.items).filter((entry) => entry.on && MENU[entry.id]).map((entry) => L(`gx_leads_${MENU[entry.id][1]}`, MENU[entry.id][2])).join(', ');
    return '';
  }

  function choices(name, options, picked, multi){
    return `<div class="gxl-choices" role="${multi ? 'group' : 'radiogroup'}">${options.map(([id, icon, key, label, hintKey, hint]) => {
      const on = multi ? array(picked).includes(id) : picked === id;
      return `<button type="button" class="gxl-choice" data-${name}="${esc(id)}" ${multi ? '' : 'role="radio"'} aria-pressed="${on}" ${multi ? '' : `aria-checked="${on}"`}><i class="fas ${icon}" aria-hidden="true"></i><strong>${T(key, label)}</strong><span>${T(hintKey, hint)}</span></button>`;
    }).join('')}</div>`;
  }

  function draw(){
    if (!alive || !status) return;
    const answers = object(status.answers);
    if (part === 'sources') {
      // Each card says what the source is, never where to set it up: this setup connects what is picked. Connecting more
      // later is a line in the step's tooltip (its subtitle), not a section here.
      el.innerHTML = `<div class="gxl"><p class="gxl-lead">${T('sources_lead', 'Pick everything you use. We’ll turn each one on so its leads land in your new leads.')}</p>
        ${choices('source', CHOICES.sources, state.sources, true)}</div>`;
    } else if (part === 'contact') {
      el.innerHTML = `<div class="gxl">${choices('method', CHOICES.contact, state.method)}</div>`;
    } else if (part === 'answering') {
      el.innerHTML = `<div class="gxl">${choices('who', CHOICES.answering, state.who)}</div>`;
    } else if (part === 'approach') {
      el.innerHTML = `<div class="gxl">${choices('style', CHOICES.approach, state.style)}</div>`;
    } else if (part === 'no_answer') {
      el.innerHTML = `<div class="gxl">${choices('action', CHOICES.no_answer, state.actions, true)}</div>`;
    } else if (part === 'questions') {
      el.innerHTML = `<div class="gxl"><div class="gxl-list" data-list>${array(state.questions).map((entry, index) => `<div class="gxl-row" data-on="${entry.on !== false}"><input type="checkbox" id="gxlq_${index}" data-question="${index}" ${entry.on !== false ? 'checked' : ''}><label for="gxlq_${index}">${esc(entry.label)}</label>
          <button type="button" class="gxl-icon" data-move="${index}:-1" aria-label="${T('move_up', 'Move up')}" ${index === 0 ? 'disabled' : ''}><i class="fas fa-arrow-up"></i></button><button type="button" class="gxl-icon" data-move="${index}:1" aria-label="${T('move_down', 'Move down')}" ${index === state.questions.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-down"></i></button></div>`).join('')}</div>
        <div class="gxl-add"><input type="text" data-new placeholder="${T('question_placeholder', 'Your own question, e.g. How old is the roof?')}" maxlength="200"><button type="button" data-add>${T('add', 'Add')}</button></div></div>`;
    } else if (part === 'phone') {
      const phone = object(status.phone), ready = phone.texts && phone.registration === 'approved';
      const where = ready ? T('phone_ready', 'Texts and calls are set up.') : phone.registration === 'submitted' ? T('phone_pending', 'Your texting registration is with the carriers. Texts work once they approve it.') : phone.texts ? T('phone_started', 'Texts and calls are on; carrier registration isn’t finished yet.') : '';
      el.innerHTML = `<div class="gxl"><p class="gxl-lead">${T('phone_lead', 'Your script calls and texts leads. Set up your business phone so you can do both from FirstMate, with every call and text on the lead.')}</p>
        ${where ? `<div class="gxl-tip"><i class="fas fa-circle-info" aria-hidden="true"></i><span>${where}</span></div>` : ''}
        ${choices('phone', [
          ['now', 'fa-phone', 'phone_now', ready ? 'Review my phone setup' : 'Set it up now', 'phone_now_hint', 'A number for texts and calls, and carrier registration (10DLC) so your texts are delivered.'],
          ['later', 'fa-clock', 'phone_later', 'Later', 'phone_later_hint', 'Call and text from your own phone for now. Set it up any time in Communications.']
        ], state.choice)}</div>`;
    } else if (part === 'script') {
      // The editors may not be on this page (a setup can play outside the portal page): load them first.
      if (!window.FirstMateFlowScriptEditor && !state.loadingEditors) {
        state.loadingEditors = true;
        el.innerHTML = '<div class="gxl"><span class="gxs-spin" aria-hidden="true"></span></div>';
        flowLibraries().catch((error) => console.warn('The flow editors did not load; showing the simple list.', error)).finally(() => { if (alive) drawScript(); });
        return;
      }
      drawScript();
    }
    else drawMenu();
  }

  /** The new-lead flow as a map of its steps: what you say (editable), what you ask, what's sent (editable), where it goes. */
  /**
   * The new-lead flow as a saved draft (a new version, not published): the editor and the assistant then work on the
   * same saved copy, and Continue publishes what is there.
   */
  async function draftId(){
    const flows = window.FirstMateFlows;
    if (!flows?.api || !status?.flow_id) throw new Error('No flow store on this page.');
    const id = status.flow_id;
    const current = await flows.api(`/flows/${encodeURIComponent(id)}?latest=1`).catch(() => null);
    const body = { definition: state.definition, publish: false, ...(current?.flow ? { expected_version: current.flow.version } : {}) };
    if (current?.flow && JSON.stringify(current.flow.definition) === JSON.stringify(state.definition)) return id;
    await (current?.flow ? flows.api(`/flows/${encodeURIComponent(id)}`, { method: 'PUT', body }) : flows.api('/flows', { method: 'POST', body: { ...body, id } }));
    return id;
  }
  /** The flow player and both editors, from the same /libraries/ this module came from, each once per page. */
  function flowLibraries(){
    const base = new URL('../flows/', import.meta.url).href.replace(/[?#].*$/, '');
    const version = new URL(import.meta.url).search;
    const load = (file, global) => window[global] ? Promise.resolve() : (window.__fmFlowLoads ||= {})[file] ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script'); tag.src = `${base}${file}${version}`; tag.onload = resolve; tag.onerror = () => reject(new Error(`${file} did not load`)); document.head.appendChild(tag);
    });
    // On the portal page the editors wait until one opens (docs/architecture/lazy-apps.md): the loader brings them first.
    const apps = window.FirstMateEmbeddableApps;
    const needed = typeof apps?.need === 'function' ? Promise.all([apps.need('FirstMateFlowEditor'), apps.need('FirstMateFlowScriptEditor')]).catch(() => null) : Promise.resolve();
    return needed.then(() => load('flow-player.js', 'FirstMateFlows')).then(() => Promise.all([load('flow-editor.js', 'FirstMateFlowEditor'), load('flow-script-editor.js', 'FirstMateFlowScriptEditor')]));
  }
  /**
   * No script: the questions are already saved for them, so this is only a look at them, page by page. Nothing to
   * edit here (they can in CRM settings › Flows), no tutorial, no skip.
   */
  function drawFormPreview(flow){
    const heading = el.closest('.gxs-step')?.querySelector('.gxs-titlebar h2');
    const copy = heading?.querySelector('.gx-copy');
    if (copy) { copy.removeAttribute('data-gx-copy'); copy.textContent = L('gx_leads_questions_title', 'New lead questions'); }
    const kinds = { text: 'Short answer', paragraph: 'Longer answer', number: 'Number', money: 'Amount', select: 'Pick one', multi: 'Pick any', yes_no: 'Yes or no', date: 'Date', phone: 'Phone', email: 'Email', address: 'Address' };
    const pages = array(flow.steps).filter((step) => array(step.blocks).some((block) => block.kind === 'ask'));
    const last = array(flow.steps).find((step) => array(step.blocks).some((block) => block.kind === 'choice'));
    el.innerHTML = `<div class="gxl gxl-form-preview"><p class="gxl-lead">${T('form_preview_lead', 'Here’s what you’ll fill in for each new lead. Change it any time in CRM settings › Flows.')}</p>
      <div class="gxl-pages">${pages.map((step, index) => `<div class="gxl-page"><h4><span>${index + 1}</span>${esc(step.title)}</h4>${array(step.blocks).filter((block) => block.kind === 'ask').map((block) => `<div class="gxl-q">${esc(block.label)}<small>${esc(L(`gx_leads_kind_${block.input}`, kinds[block.input] || block.input))}</small></div>`).join('')}</div>`).join('')}
      ${last ? `<div class="gxl-page"><h4><span>${pages.length + 1}</span>${esc(last.title)}</h4><div class="gxl-goes">${array(array(last.blocks).find((block) => block.kind === 'choice')?.options).map((option) => `<span>${esc(option.label)}</span>`).join('')}</div></div>` : ''}</div></div>`;
  }
  function drawScript(){
    const flow = object(state.definition);
    if (flow.steps && flow.kind !== 'call' && object(flow.metadata).style === 'form') return drawFormPreview(flow);
    if (!flow.steps) { el.innerHTML = `<div class="gxl"><p class="gxl-lead">${T('script_none', 'You treat new leads like any project, so there’s no script to set up.')}</p></div>`; return; }
    // The script editor (a prototype beside the map editor): the flow as the script itself, in the wide sheet. What the
    // step is about is its title's tooltip, so nothing above the editor takes height.
    const onChange = (definition) => { state.definition = definition; report(); };
    if (window.FirstMateFlowScriptEditor?.mount && !state.map) {
      // The editor is the whole step: it fills the sheet, its controls sit in the step's title row, Back and Continue
      // float over it. The script is kept as a saved draft (unpublished until Continue) so the assistant can edit it too.
      ctx.setWide?.(true);
      // The form version is named for what it is: the step's own title, not only the bar's.
      if (object(state.definition).kind !== 'call') {
        const heading = el.closest('.gxs-step')?.querySelector('.gxs-titlebar h2');
        const copy = heading?.querySelector('.gx-copy');
        const words = copy || [...(heading?.childNodes || [])].find((node) => node.nodeType === 3 && node.textContent.trim());
        if (copy) copy.removeAttribute('data-gx-copy');
        if (words) words.textContent = L('gx_leads_questions_title', 'New lead questions');
      }
      const pane = el.closest('.gxs-step');
      pane?.setAttribute('data-fill', ''); pane?.setAttribute('data-float-foot', '');
      el.style.cssText = 'flex:1 1 auto;min-height:0;display:flex;flex-direction:column';
      el.innerHTML = '<div data-editor style="flex:1 1 auto;min-height:0"></div>';
      const mountEditor = (flowId) => {
        if (!alive) return;
        // One editor per step: a second mount (the step drawn again) replaces the first, timers and all.
        player?.destroy?.(); player = null;
        player = window.FirstMateFlowScriptEditor.mount(el.querySelector('[data-editor]'), { definition: flowId ? undefined : flow, flowId, embedded: true, autosaveDraft: !!flowId,
          toolbarHost: ctx.actions || null, onChange,
          onSwitchToMap: window.FirstMateFlowEditor?.mount ? (definition) => { state.definition = definition; state.map = true; player?.destroy?.(); drawScript(); } : undefined });
      };
      const onGuideAction = (event) => {
        if (event.detail?.event !== 'flows.skip_script' || !alive) return;
        el.closest('.gxs')?.querySelector('[data-gxs=skip]:not([hidden])')?.click();
      };
      window.addEventListener('fm:guide-action', onGuideAction);
      state.offGuideAction = () => window.removeEventListener('fm:guide-action', onGuideAction);
      draftId().then(mountEditor, (error) => { console.warn('The script could not be saved as a draft; the assistant is off.', error); mountEditor(null); });
      return;
    }

    if (window.FirstMateFlowEditor?.mount) {
      ctx.setWide?.(true);
      el.innerHTML = `<div class="gxl">${window.FirstMateFlowScriptEditor ? `<button type="button" class="gxl-btn" data-script-view style="align-self:flex-start"><i class="fas fa-align-left"></i> ${T('script_view', 'Script view')}</button>` : ''}<div data-editor></div></div>`;
      player = window.FirstMateFlowEditor.mount(el.querySelector('[data-editor]'), { definition: flow, embedded: true, onChange });
      el.querySelector('[data-script-view]')?.addEventListener('click', () => { player?.destroy?.(); state.map = false; drawScript(); });
      return;
    }
    const outcomes = new Map(array(flow.outcomes).map((entry) => [entry.id, entry]));
    const steps = new Map(array(flow.steps).map((entry) => [entry.id, entry]));
    const order = new Map(array(flow.steps).map((entry, index) => [entry.id, index + 1]));
    const goes = (step) => {
      const out = [];
      for (const block of array(step.blocks)) {
        if (block.kind === 'choice') for (const option of array(block.options)) {
          const target = option.outcome ? outcomes.get(option.outcome) : steps.get(option.to);
          if (!target) continue;
          // A choice that goes to a step names its number; an ending names the ending when it says more than the choice.
          const where = option.outcome ? (clean(target.label).toLowerCase() === clean(option.label).toLowerCase() ? '' : ` → ${esc(target.label)}`) : ` → ${L('gx_leads_step_n', 'step')} ${order.get(option.to)}`;
          out.push(`<span class="${option.outcome ? 'out' : ''}" ${option.outcome ? `style="background:${esc(target.color || '#667085')}"` : ''}>${esc(option.label)}${where}</span>`);
        }
        if (block.kind === 'outcome' && outcomes.get(block.outcome)) out.push(`<span class="out" style="background:${esc(outcomes.get(block.outcome).color)}">${esc(outcomes.get(block.outcome).label)}</span>`);
      }
      if (typeof step.next === 'string' && steps.get(step.next)) out.push(`<span>→ ${L('gx_leads_step_n', 'step')} ${order.get(step.next)}: ${esc(steps.get(step.next).title)}</span>`);
      return out.length ? `<div class="gxl-goes">${out.join('')}</div>` : '';
    };
    const line = (step, block) => {
      const icon = `<i class="fas ${BLOCK_ICONS[block.kind] || 'fa-circle'}" aria-hidden="true"></i>`;
      if (block.kind === 'say' || block.kind === 'note') return `<div class="gxl-line">${icon}<textarea data-edit="${esc(step.id)}|${esc(block.id)}|text" rows="2">${esc(friendly(block.text))}</textarea></div>`;
      if (block.kind === 'action' && object(block.input).text !== undefined) return `<div class="gxl-line">${icon}<textarea data-edit="${esc(step.id)}|${esc(block.id)}|copy" rows="3" aria-label="${esc(block.label)}" ${block.automation === 'communications.sendSms.v1' ? `placeholder="${T('text_unwritten', 'Write your text. Nothing is sent until you do.')}"` : ''}>${esc(friendly(object(block.input).text))}</textarea></div>`;
      if (block.kind === 'action') return `<div class="gxl-line">${icon}<span class="gxl-q">${esc(block.preview || block.label)}</span></div>`;
      if (block.kind === 'ask' || block.kind === 'choice') return `<div class="gxl-line">${icon}<span class="gxl-q">${esc(block.label)}</span></div>`;
      return '';
    };
    el.innerHTML = `<div class="gxl"><p class="gxl-lead">${T('script_lead', 'This is your new lead call script, made from your answers. Change the words; try it below.')}</p>
      <div class="gxl-map">${array(flow.steps).map((step, index) => `<div class="gxl-step"><h4><span>${index + 1}</span>${esc(step.title)}</h4>${array(step.blocks).map((block) => line(step, block)).join('')}${goes(step)}</div>`).join('')}</div>
      <div class="gxl-try"><div data-try></div></div>${tip()}</div>`;
    try_();
  }
  const tip = () => `<div class="gxl-tip"><i class="fas fa-pen-to-square" aria-hidden="true"></i><span>${T('script_words', 'Words in [brackets] are filled in for each lead: [first name], [your name], [company name].')} ${T('script_later', 'To edit your scripts later, go to CRM settings › Flows or call center settings.')}</span></div>`;
  function try_(){
    const target = el.querySelector('[data-try]');
    if (!target || !window.FirstMateFlows?.preview) return;
    player?.destroy?.();
    player = window.FirstMateFlows.preview(target, state.definition, { hideHead: false });
  }

  /** The New menu as it will look, beside the list to change it. */
  function drawMenu(){
    const items = array(state.items);
    const shown = items.filter((entry) => entry.on);
    el.innerHTML = `<div class="gxl"><p class="gxl-lead">${T('menu_lead', 'This is the New button on the left. Choose what it offers and in what order. New › Lead plays your lead questions; New › Project goes straight onto your board.')}</p>
      <div class="gxl-menu"><div class="gxl-list">${items.map((entry, index) => { const [icon, key, label, hintKey, hint] = MENU[entry.id]; return `<div class="gxl-row" data-on="${entry.on}"><input type="checkbox" id="gxlm_${entry.id}" data-item="${esc(entry.id)}" ${entry.on ? 'checked' : ''}><i class="fas ${icon}" aria-hidden="true" style="color:#667085"></i><label for="gxlm_${entry.id}">${T(key, label)} <span class="gxl-meta">${T(hintKey, hint)}</span></label>
        <button type="button" class="gxl-icon" data-move="${index}:-1" aria-label="${T('move_up', 'Move up')}" ${index === 0 ? 'disabled' : ''}><i class="fas fa-arrow-up"></i></button><button type="button" class="gxl-icon" data-move="${index}:1" aria-label="${T('move_down', 'Move down')}" ${index === items.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-down"></i></button></div>`; }).join('')}</div>
      <div class="gxl-mock" aria-hidden="true"><div class="gxl-mock-btn"><i class="fas fa-plus-circle"></i>${T('menu_new', 'New')}</div><div class="gxl-mock-pop">${shown.map((entry) => `<div><i class="fas ${MENU[entry.id][0]}"></i>${T(MENU[entry.id][1], MENU[entry.id][2])}</div>`).join('') || `<div>${T('menu_empty', 'Nothing yet')}</div>`}</div></div></div></div>`;
  }

  function start(){
    const answers = object(status.answers);
    if (part === 'sources') state.sources = Array.isArray(given.sources) ? given.sources : array(answers.sources).length ? answers.sources : ['phone', 'website'];
    if (part === 'contact') state.method = clean(given.method) || clean(answers.contact) || 'call';
    if (part === 'answering') state.who = clean(given.who) || clean(answers.answering) || '';
    // A sole proprietor is pointed at the form; anyone with people on the phone at the script.
    if (part === 'approach') state.style = clean(given.style) || clean(answers.approach) || (clean(answers.answering) === 'me' ? 'form' : clean(answers.answering) ? 'script' : '');
    if (part === 'phone') state.choice = clean(given.choice) || clean(answers.phone_choice) || '';
    if (part === 'no_answer') state.actions = Array.isArray(given.actions) ? given.actions : Array.isArray(answers.no_answer) ? answers.no_answer : ['text', 'retry'];
    if (part === 'questions') {
      const chosen = Array.isArray(given.questions) ? given.questions : Array.isArray(answers.questions) ? answers.questions : null;
      const suggested = array(status.suggested_questions);
      state.questions = (chosen ? [...chosen.map((entry) => ({ ...entry, on: true })), ...suggested.filter((entry) => !chosen.some((have) => have.key === entry.key)).map((entry) => ({ ...entry, on: false }))]
        : suggested.map((entry) => ({ ...entry, on: true })));
    }
    if (part === 'script') state.definition = given.definition || status.flow;
    if (part === 'new_menu') {
      const saved = Array.isArray(given.items) ? given.items : Array.isArray(answers.new_menu) ? answers.new_menu : null;
      const order = saved || ['lead', 'project', 'contact', 'report', 'appointment'];
      state.items = [...order.filter((id) => MENU[id]).map((id) => ({ id, on: true })), ...Object.keys(MENU).filter((id) => !order.includes(id)).map((id) => ({ id, on: false }))];
    }
    draw(); report();
  }

  const onClick = (event) => {
    const one = event.target.closest('[data-who],[data-style]');
    if (one) {
      const key = one.dataset.who ? 'who' : 'style';
      state[key] = one.dataset[key];
      el.querySelectorAll(`[data-${key}]`).forEach((button) => { const on = button === one; button.setAttribute('aria-pressed', String(on)); button.setAttribute('aria-checked', String(on)); });
      return report();
    }
    const phonePick = event.target.closest('[data-phone]');
    if (phonePick) {
      state.choice = phonePick.dataset.phone;
      el.querySelectorAll('[data-phone]').forEach((button) => { const on = button === phonePick; button.setAttribute('aria-pressed', String(on)); button.setAttribute('aria-checked', String(on)); });
      report();
      // Now: the Communications setup (texts, calls, carrier registration) plays inside this one, then this step
      // shows where it got to.
      if (state.choice === 'now' && ctx.runGuide && !state.running) {
        state.running = true;
        Promise.resolve(ctx.runGuide('comms.setup')).catch(() => null).then(() => ctx.read('lead-setup', 'status')).then((value) => { state.running = false; if (!alive) return; status = object(value); draw(); report(); }).catch(() => { state.running = false; });
      }
      return;
    }
    const pick = event.target.closest('[data-source],[data-method],[data-action]');
    if (pick) {
      if (pick.dataset.method) { state.method = pick.dataset.method; el.querySelectorAll('[data-method]').forEach((button) => { const on = button === pick; button.setAttribute('aria-pressed', String(on)); button.setAttribute('aria-checked', String(on)); }); }
      else {
        const key = pick.dataset.source ? 'sources' : 'actions', id = pick.dataset.source || pick.dataset.action;
        const list = new Set(array(state[key])); if (list.has(id)) list.delete(id); else list.add(id);
        state[key] = [...list]; pick.setAttribute('aria-pressed', String(list.has(id)));
      }
      return report();
    }
    const move = event.target.closest('[data-move]');
    if (move) {
      const [index, by] = move.dataset.move.split(':').map(Number), key = part === 'questions' ? 'questions' : 'items';
      const list = [...state[key]], to = index + by;
      if (to < 0 || to >= list.length) return;
      [list[index], list[to]] = [list[to], list[index]]; state[key] = list; draw(); return report();
    }
    if (event.target.closest('[data-add]')) add();
  };
  const onChange = (event) => {
    if (event.target.matches('[data-question]')) { state.questions[Number(event.target.dataset.question)].on = event.target.checked; event.target.closest('.gxl-row').dataset.on = String(event.target.checked); return report(); }
    if (event.target.matches('[data-item]')) { state.items.find((entry) => entry.id === event.target.dataset.item).on = event.target.checked; drawMenu(); return report(); }
    if (event.target.matches('[data-edit]')) {
      const [stepId, blockId, field] = event.target.dataset.edit.split('|');
      const flow = JSON.parse(JSON.stringify(state.definition));
      const block = array(array(flow.steps).find((step) => step.id === stepId)?.blocks).find((entry) => entry.id === blockId);
      if (!block) return;
      const value = templated(event.target.value);
      if (field === 'copy') { block.input = { ...object(block.input), text: value }; block.preview = value; } else block.text = value;
      state.definition = flow; report(); try_();
    }
  };
  const onKey = (event) => { if (event.target.matches('[data-new]') && event.key === 'Enter') { event.preventDefault(); add(); } };
  function add(){
    const input = el.querySelector('[data-new]'), label = clean(input?.value).replace(/[<>]/g, '').slice(0, 200), key = fold(label);
    if (!label || !key) return;
    if (!state.questions.some((entry) => entry.key === key)) state.questions.push({ key, label, input: 'text', options: [], on: true });
    draw(); report(); el.querySelector('[data-new]')?.focus();
  }

  ctx.read('lead-setup', 'status').then((value) => {
    if (!alive) return;
    status = object(value);
    start();
    el.addEventListener('click', onClick); el.addEventListener('change', onChange); el.addEventListener('keydown', onKey);
  }).catch((error) => { if (alive) el.innerHTML = `<p class="gxs-module-error" role="alert">${esc(error?.message || L('gx_ui_step_load_failed', 'This step didn’t load. Close the setup and try again.'))}</p>`; });

  return {
    summary,
    valid: () => {
      if (part === 'contact') return !!clean(state.method);
      if (part === 'answering') return !!clean(state.who);
      if (part === 'approach') return !!clean(state.style);
      if (part === 'phone') return !!clean(state.choice);
      if (part === 'new_menu') return array(state.items).some((entry) => entry.on);
      return true;
    },
    hint: () => part === 'new_menu' ? L('gx_leads_menu_hint', 'Keep at least one thing in the New menu.') : L('gx_leads_pick_hint', 'Pick one to continue.'),
    answer,
    escape: () => false,
    destroy(){
      alive = false; player?.destroy?.(); el.removeEventListener('click', onClick); el.removeEventListener('change', onChange); el.removeEventListener('keydown', onKey);
      // What this step saved changes the page around it: the New menu reads its items and flows again.
      if (part === 'script') { state.offGuideAction?.(); ctx.setWide?.(false); const pane = el.closest('.gxs-step'); pane?.removeAttribute('data-fill'); pane?.removeAttribute('data-float-foot'); }
      if (part === 'new_menu' || part === 'script') { window.dispatchEvent(new CustomEvent('fm:flows:changed')); window.Portal?.appFlags?.load?.({ refresh: true }); }
    }
  };
}
export default mount;

/* libraries/flows/flow-editor.js
 * The editor of staff workflows (docs/architecture/flows.md, "One editor"), in the frame every visual editor has. Three
 * views of one definition, as documents' workflows and call scripts have (doc-workflow/firstmate-workflow-editor.js):
 *
 *   Edit     the steps as cards in one scroll, the way they play, words changed where they stand (workflow-canvas.js, the
 *            canvas every kind of workflow is edited on); what words cannot say is set in the panel beside it.
 *   Map      every step, branch and outcome (doc-workflow/workflow-map.js, the one map there is).
 *   Preview  the workflow played from its start; nothing is saved.
 *
 * A call script and a document's workflow are edited here too: doc-workflow/firstmate-workflow-editor.js reads them as a flow,
 * writes the flow back, and says what is its own in `host` (its name and buttons, its kinds and their settings, its preview).
 *
 *   FirstMateFlowEditor.mount(el, { flowId | definition, readOnly, testDraft, embedded, host, onSave, onChange })  -> { save, publish, destroy, definition, dirty }
 *   FirstMateFlowEditor.workspace(host, { flowId, back })   the same with the shared assistant beside it, where it has one
 *   FirstMateFlowEditor.open(flowId, { readOnly, onSave, onClose })                  the workspace in a window of its own
 *   FirstMateFlowEditor.edit(flowId, ...)   whichever editor a flow has: a compiled call script opens its script
 *
 * Every change is saved a moment later as a version nobody plays yet; Publish makes the newest one the one that plays.
 * The server's validation issues carry a path (`steps.2.blocks.1.options.0.to`) and are drawn at what they name.
 */
(function(){
  const root = window;
  if (root.FirstMateFlowEditor) return;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  const L = (key, fallback, values) => root.PlatformLanguage?.text?.('flows', key, fallback, values) ?? String(fallback).replace(/\{(\w+)\}/g, (_m, name) => values?.[name] ?? '');
  const orgId = () => clean(root.__APP?.userOrgId || root.__APP?.orgId);
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
  /** One picture from this computer, uploaded to the organization's files: its address. */
  function choosePicture(){
    return new Promise((resolve, reject) => {
      const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/*';
      input.addEventListener('cancel', () => resolve('')); input.addEventListener('change', async () => {
        const file = input.files?.[0]; if (!file) return resolve('');
        try { const made = await root.PlatformAPI.media.upload(orgId(), file, { resize: true }), id = made?.id || made?.media?.id; resolve(clean(root.PlatformAPI.media.fileUrl?.(orgId(), id) || made?.url || '')); } catch (error) { reject(error); }
      });
      input.click();
    });
  }
  const toast = (message, kind = 'success') => root.Portal?.ui?.showToast?.(message, kind);
  /** `/v1/flows`, beside the platform API's base (`/v1/platform`), absolute so PlatformAPI does not prefix it. */
  const flowsBase = () => new URL((clean(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');
  // The settings forms (flow-editor-kit.js), the editor frame and the map load beside this file when an editor opens.
  const here = (() => { try { return new URL(document.currentScript.src); } catch { return null; } })();
  const loading = {};
  function need(file, global){
    if (root[global]) return Promise.resolve(root[global]);
    return loading[global] ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = here ? new URL(`${file}${here.search}`, here).href : new URL(file, `${location.origin}/libraries/flows/`).href;
      tag.async = true;
      tag.onload = () => resolve(root[global]); tag.onerror = () => { tag.remove(); delete loading[global]; reject(new Error(L('load_failed', 'This workflow could not be loaded.'))); };
      document.head.appendChild(tag);
    });
  }
  const ensureKit = () => need('flow-editor-kit.js', 'FirstMateFlowEditorKit');
  const ensureFrame = () => need('../editor-frame/editor-frame.js', 'FirstMateEditorFrame');
  const ensurePlayer = () => need('flow-player.js', 'FirstMateFlows');
  const ensureCanvas = () => need('stage.js', 'FirstMateStage').then(() => need('workflow-canvas.js', 'FirstMateWorkflowCanvas'));
  const calm = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const EASE = 'cubic-bezier(.2,.8,.25,1)';
  const api = (path, options = {}) => {
    if (!root.PlatformAPI?.request) return Promise.reject(new Error(L('unavailable', 'Flows are not available here.')));
    return root.PlatformAPI.request(`${flowsBase()}/organizations/${encodeURIComponent(orgId())}${path}`, options);
  };

  // What the contract allows (public/v1/flows/contracts.ts). Kept here as the editor's choices.
  const ASK_INPUTS = ['text', 'paragraph', 'number', 'money', 'percent', 'select', 'multi', 'yes_no', 'date', 'phone', 'email', 'address'];
  const BUTTONS = ['open_project', 'open_contact', 'go_to', 'restart', 'start_flow', 'close'];
  const SAVES_TO = ['contact.name', 'contact.first_name', 'contact.last_name', 'contact.email', 'contact.phone', 'contact.address', 'project.address', 'project.title', 'project.summary', 'project.notes'];
  const BLOCK_KINDS = ['say', 'note', 'ask', 'choice', 'contact', 'project', 'action', 'outcome', 'buttons'];
  const BLOCK_ICONS = { say: 'fa-comment', note: 'fa-circle-info', ask: 'fa-circle-question', choice: 'fa-code-branch', contact: 'fa-address-book', project: 'fa-folder-plus', action: 'fa-bolt', outcome: 'fa-flag-checkered', buttons: 'fa-hand-pointer' };
  const ACTION_ICONS = { 'communications.sendSms.v1': 'fa-comment-sms', 'communications.sendEmail.v1': 'fa-envelope', 'work.createTodo.v1': 'fa-list-check', 'scopes.activateTemplate.v1': 'fa-table-columns', 'sales.markLost.v1': 'fa-circle-xmark' };
  const OUTCOME_COLORS = ['#16a34a', '#2563eb', '#f59e0b', '#667085', '#dc2626', '#7a271a', '#7c3aed'];
  const blockName = (kind, flowKind) => ({
    say: flowKind === 'call' ? L('block_say', 'Say') : L('block_text', 'Text'), note: L('block_note', 'Note'), ask: L('block_ask', 'Question'),
    choice: L('block_choice', 'Choice'), contact: L('block_contact', 'Contact'), project: L('block_project', 'Lead or project'), action: L('block_action', 'Action'),
    outcome: L('block_outcome', 'End with an outcome'), buttons: L('block_buttons', 'End buttons')
  }[kind]);
  const inputName = (input) => ({ text: L('in_text', 'Short answer'), paragraph: L('in_paragraph', 'Paragraph'), number: L('in_number', 'Number'), money: L('in_money', 'Money'), select: L('in_select', 'Pick one'),
    multi: L('in_multi', 'Pick any'), yes_no: L('in_yes_no', 'Yes or no'), date: L('in_date', 'Date'), phone: L('in_phone', 'Phone'), email: L('in_email', 'Email'), address: L('in_address', 'Address') }[input] || input);
  const buttonName = (kind) => ({ open_project: L('btn_open_project', 'Open the project'), open_contact: L('btn_open_contact', 'Open the contact'), go_to: L('btn_go_to', 'Go to a page'),
    restart: L('btn_restart', 'Start again'), start_flow: L('btn_start_flow', 'Start another flow'), close: L('btn_close', 'Close') }[kind] || kind);

  const css = `
.fme{--fme-line:var(--fm-border,#e4e7ec);container-type:inline-size;position:relative;display:flex;flex-direction:column;gap:10px;min-height:0;min-width:0;height:100%;color:var(--fm-text,#101828);font-size:13px}
.fme *,.fme-window *{box-sizing:border-box}.fme [hidden]{display:none!important}
.fme[data-embedded] .efr-wrap{display:none}
.fme-body{position:relative;flex:1;min-height:0;display:flex;gap:12px}
.fme-stage{position:relative;flex:1;min-width:0;min-height:0;display:flex}
.fme-view{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column}
.fme-view.is-edit{display:flex;flex-direction:row}
.fme-one>.fme-block{border:0;border-radius:0;padding:0}.fme-one .fme-block-head{display:none}
.fme-play{flex:1;min-height:0;border:1px solid var(--fme-line);border-radius:16px;overflow:hidden;background:var(--fm-surface-2,#f8fafc)}
.fme-play.is-window{display:grid;grid-template-columns:minmax(0,1080px);justify-content:center;align-content:center;padding:clamp(8px,3cqw,28px);border-color:transparent;background:transparent}.fme-play.is-window>div{height:min(720px,100%)!important}
.fme-map{border:1px solid var(--fme-line);border-radius:16px;overflow:hidden;background:var(--fm-surface-2,#f9fafb)}
.fme .fmf-preview-tag{display:none}
.fme-stage{container-type:size}.fme-canvas{position:relative;flex:1;min-height:0;overflow:auto;display:flex;padding:8px 14px 20px;scrollbar-gutter:stable}
.fme-paper{position:relative;margin:clamp(4px,5cqh,44px) auto auto;width:min(var(--fme-paper,560px),100%);transition:width .25s ${EASE}}
/* The page is paper: what people get when it plays is light, whatever the editor's colours are. */
.fme-screen{border-radius:16px;background:#fff;color:#101828;color-scheme:light;box-shadow:0 1px 3px rgba(16,24,40,.08),0 12px 34px rgba(16,24,40,.12);padding:18px 20px 20px}
.fme-screen[data-drawing]{position:absolute;inset:0;visibility:hidden}
.fme-panel{flex:none;width:352px;min-height:0;display:flex;flex-direction:column;border:1px solid var(--fme-line);border-radius:16px;background:var(--fm-surface,#fff);box-shadow:0 1px 2px rgba(16,24,40,.06),0 6px 20px rgba(16,24,40,.08);overflow:hidden}
.fme-panel-head{flex:none;display:flex;align-items:center;gap:4px;padding:9px 9px 9px 12px;border-bottom:1px solid var(--fme-line)}
.fme-panel-head strong{flex:1;min-width:0;font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fme .fme-panel-head input.fme-title{flex:1;border-color:transparent;font-size:14px;font-weight:700;padding:5px 7px;margin-left:-4px}.fme .fme-panel-head input.fme-title:is(:hover,:focus){border-color:var(--fme-line)}
.fme-panel-body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:12px;display:flex;flex-direction:column;gap:10px}
.fme-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:34px;padding:0 12px;border:1px solid var(--fme-line);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:12.5px;font-weight:700;cursor:pointer;white-space:nowrap}
.fme-btn.ghost{border-color:transparent;background:transparent}.fme-btn.small{height:30px;padding:0 10px;font-size:12px}.fme-btn.icon{width:30px;height:30px;padding:0;flex:none}.fme-btn.dash{flex:none;border-style:dashed;width:100%;color:var(--primary-readable,#2563eb)}
.fme-btn[disabled]{opacity:.4;cursor:default}.fme-btn:not([disabled]):hover{background:var(--fm-hover,#f2f4f7)}.fme-btn.bad:hover{color:var(--fm-danger,#d92d20)}
.fme :is(button,summary,.fme-line):focus-visible{outline:2px solid var(--primary-readable,#2563eb);outline-offset:1px}
.fme-banner{flex:none;padding:9px 12px;border-radius:12px;background:color-mix(in srgb,var(--fm-danger,#d92d20) 10%,var(--fm-surface,#fff));color:var(--fm-danger,#b42318);font-weight:650;display:flex;gap:10px;align-items:baseline}.fme-banner ul{margin:4px 0 0;padding-left:18px}
.fme-line{width:100%;min-height:40px;display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--fme-line);border-radius:11px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;font-size:13px;text-align:left;cursor:pointer;flex-wrap:wrap}
.fme-line:hover{border-color:var(--fm-border-strong,#c4cad4)}.fme-line>i{flex:none;width:16px;text-align:center;color:var(--fm-text-3,#667085)}.fme-line>span.t{flex:1;min-width:0;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.35}
.fme-block{border:1.5px solid var(--primary-readable,#2563eb);border-radius:12px;padding:9px 11px 12px;display:flex;flex-direction:column;gap:10px}
.fme-block.inner{border:1px solid var(--fme-line)}.has-error{border-color:var(--fm-danger,#d92d20)!important}
.fme-block-head{display:flex;align-items:center;gap:4px}.fme-block-head i.k{color:var(--primary-readable,#2563eb);width:18px;text-align:center}.fme-block-head strong{flex:1;font-size:13px;font-weight:700;padding-left:4px}
.fme-f,.fme .fmk-f{display:flex;flex-direction:column;gap:5px;min-width:0}.fme-f>span:first-child,.fme .fmk-f>span:first-child{font-size:12px;font-weight:600;color:var(--fm-text-3,#667085)}
.fme-row{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap}.fme-row>.fme-f{flex:1 1 120px}
.fme-panel :is(input[type=text],input[type=number],textarea,select){font:inherit;font-size:13px;min-height:36px;border:1px solid var(--fm-border,#d0d5dd);border-radius:9px;padding:7px 9px;color:var(--fm-text,#101828);background:var(--fm-surface,#fff);min-width:0;width:100%}
.fme-panel textarea{resize:vertical;min-height:58px;max-height:320px;line-height:1.45;field-sizing:content}.fme-panel textarea.code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.fme-panel :is(input,textarea,select):focus{outline:none;border-color:var(--primary-readable,#2563eb);box-shadow:0 0 0 3px color-mix(in srgb,var(--primary,#2563eb) 14%,transparent)}
.fme-panel input[type=color]{width:38px;height:36px;padding:3px;border:1px solid var(--fm-border,#d0d5dd);border-radius:9px;background:var(--fm-surface,#fff);flex:none}
.fme-check,.fme .fmk-check{display:inline-flex;gap:8px;align-items:center;font-weight:600;color:var(--fm-text-2,#344054);cursor:pointer}
.fme-insert{align-self:flex-start;height:26px;padding:0 9px;color:var(--primary-readable,#2563eb)}
.fme-opt{display:grid;grid-template-columns:1fr minmax(0,1fr) auto;gap:6px;align-items:center}.fme-opt.two{grid-template-columns:1fr auto}
.fme-issue{flex:1 0 100%;color:var(--fm-danger,#b42318);font-weight:650;font-size:12px;line-height:1.35}
.fme-more>summary{list-style:none;display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:600;color:var(--fm-text-3,#667085);cursor:pointer}.fme-more>summary::-webkit-details-marker{display:none}.fme-more>summary::before{content:"\\f054";font-family:"Font Awesome 6 Free";font-weight:900;font-size:9px;transition:transform .16s}.fme-more[open]>summary::before{transform:rotate(90deg)}.fme-more[open]>summary{margin-bottom:10px}.fme-more>:not(summary)+*{margin-top:10px}
.fme-goes{display:flex;flex-direction:column;gap:8px;padding-top:10px;border-top:1px solid var(--fme-line)}.fme-goes .fme-rule{display:flex;align-items:center;gap:7px;color:var(--fm-text-2,#475467);font-size:12.5px}
.fme-sub{font-size:12px;font-weight:600;color:var(--fm-text-3,#667085)}.fme-icon-pick{display:flex;gap:8px;align-items:center}.fme-icon-pick .fme-btn i{font-size:15px}
.fme-generic{display:contents}.fme .fmk-hint{color:var(--fm-text-3,#667085)}
.fme-loading{display:grid;place-items:center;min-height:200px;height:100%}
.fme[data-readonly] [data-edit-only]{display:none!important}
.fme[data-readonly] .fme-panel :is(input,textarea,select){border-color:transparent;background:transparent;opacity:1;-webkit-text-fill-color:currentColor;resize:none;padding-left:0;appearance:none}
.fme-window{position:fixed;inset:0;z-index:2147483300;display:flex;background:var(--fm-bg,#f2f4f7);color:var(--fm-text,#101828)}.fme-window>div{flex:1;min-width:0;min-height:0;height:100%}
.efr-pop,.fme-icons{z-index:2147483500!important}
.fme-icons{border:0;border-radius:16px;padding:16px;width:min(560px,calc(100vw - 32px));max-height:80vh;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 24px 60px rgba(16,24,40,.3)}
/* The dark theme colours every input it finds: not the names, which are text until they are touched, nor the paper's. */
html[data-fm-theme="dark"] .fme .fme-panel-head input.fme-title:not(:hover,:focus){background-color:transparent!important;border-color:transparent!important}
html[data-fm-theme="dark"] .fme-screen :is(input:not([type=checkbox],[type=radio],[type=range]),textarea,select){background-color:#fff!important;color:#101828!important;border-color:#d0d5dd!important}
/* Less room: the page keeps it, and what is being changed comes up from below. */
.fme-panel.is-wide{width:min(440px,46%)}
.fme.is-narrow .fme-panel{position:absolute;left:0;right:0;bottom:0;z-index:8;width:auto;max-height:min(74%,560px);border-radius:18px 18px 12px 12px;box-shadow:0 -12px 40px rgba(16,24,40,.22)}
.fme.is-narrow .fme-canvas{padding:4px 4px 14px}.fme.is-narrow .fme-screen{padding:14px 14px 16px}
@media (pointer:coarse){.fme-btn.icon{width:36px;height:36px}.fme-panel :is(input[type=text],input[type=number],textarea,select){font-size:16px}}
@media (prefers-reduced-motion:reduce){.fme *,.fme-window{transition:none!important;animation:none!important}}
`;
  function ensureStyles(){
    if (document.getElementById('fm-flow-editor-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-flow-editor-css';
    style.textContent = css;
    document.head.appendChild(style);
  }

  // ── The model ───────────────────────────────────────────────────────────────

  function blankFlow(kind = 'workflow'){
    return { name: kind === 'call' ? L('new_call_script', 'New call script') : L('new_flow', 'New workflow'), description: '', icon: kind === 'call' ? 'fa-phone-volume' : 'fa-diagram-project', color: '#2563eb',
      kind, audience: 'staff', start: 'step_1', steps: [{ id: 'step_1', title: L('first_step', 'First step'), blocks: [{ id: 'say_1', kind: 'say', label: '', text: '' }], next: null }],
      outcomes: [], entry: {}, metadata: {} };
  }
  /** What a new workflow is presented in (decision 20; `NEW_FLOW_STYLE` in v1/flows/styles.ts, which tests check this matches). */
  const NEW_FLOW_STYLE = { id: 'rail', params: { preset: 'wizard' } };
  /** New flow: a blank flow, a workflow in the default presentation. */
  function newFlow(kind = 'workflow'){ return kind === 'call' ? blankFlow(kind) : { ...blankFlow(kind), style: { id: NEW_FLOW_STYLE.id, params: { ...NEW_FLOW_STYLE.params } } }; }
  /** Fills what the contract defaults, so every field the editor draws has a value. */
  function normalize(value){
    const flow = { ...blankFlow(), ...clone(value || {}), schema_version: 2 };
    flow.steps = Array.isArray(flow.steps) && flow.steps.length ? flow.steps : blankFlow().steps;
    flow.outcomes = Array.isArray(flow.outcomes) ? flow.outcomes : [];
    flow.entry = flow.entry && typeof flow.entry === 'object' ? flow.entry : {};
    flow.metadata = flow.metadata && typeof flow.metadata === 'object' ? flow.metadata : {};
    for (const step of flow.steps) {
      step.title ??= ''; step.blocks = Array.isArray(step.blocks) ? step.blocks : []; if (step.next === undefined) step.next = null;
      for (const block of step.blocks) {
        block.label ??= '';
        if (block.kind === 'ask') { block.input ||= 'text'; block.options ||= []; block.required = !!block.required; block.placeholder ??= ''; }
        if (block.kind === 'choice') { block.options ||= []; if (block.required === undefined) block.required = true; }
        if (block.kind === 'contact' || block.kind === 'project') block.from ||= {};
        if (block.kind === 'action') { block.input ||= {}; block.preview ??= ''; block.explainer ??= ''; }
        if (block.kind === 'buttons') block.buttons ||= [];
      }
    }
    for (const outcome of flow.outcomes) { outcome.effects ||= []; outcome.color ||= '#667085'; }
    return flow;
  }
  const uniqueId = (base, taken) => { let n = 1; while (taken.has(`${base}_${n}`)) n += 1; return `${base}_${n}`; };
  const slug = (value, fallback) => clean(value).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || fallback;
  function allBlockIds(step){ return new Set(step.blocks.map((block) => block.id)); }
  function allKeys(flow){ return new Set(flow.steps.flatMap((step) => step.blocks.flatMap((block) => [block, ...(Array.isArray(block.blocks) ? block.blocks : [])])).map((block) => block.key).filter(Boolean)); }

  function newBlock(kind, step, flow){
    const id = uniqueId(kind, allBlockIds(step));
    const key = () => uniqueId(kind === 'choice' ? 'choice' : 'answer', allKeys(flow));
    switch (kind) {
      case 'say': case 'note': return { id, kind, label: '', text: '' };
      case 'ask': return { id, kind, label: L('new_question', 'New question'), key: key(), input: 'text', options: [], required: false, placeholder: '' };
      case 'choice': return { id, kind, label: L('new_choice', 'What happened?'), key: key(), required: true, options: [{ id: 'option_1', label: L('option_n', 'Option {n}', { n: 1 }) }, { id: 'option_2', label: L('option_n', 'Option {n}', { n: 2 }) }] };
      case 'contact': return { id, kind, label: '', mode: 'find_or_create', from: { name: 'answers.name', phone: 'answers.phone', email: 'answers.email' } };
      case 'project': return { id, kind, label: '', mode: 'create_lead', from: { address: 'answers.address' } };
      case 'action': return { id, kind, label: L('text_them', 'Text them'), automation: 'communications.sendSms.v1', input: { to: '{{project.contacts.0.phone}}', text: '' }, preview: '', explainer: '' };
      case 'outcome': return { id, kind, label: '', outcome: flow.outcomes[0]?.id || '' };
      case 'buttons': return { id, kind, label: '', buttons: [{ kind: 'close', label: L('btn_close', 'Close'), target: '' }] };
      // Any other registered kind is made from its registry entry (its required fields and defaults), in the editor.
      default: return null;
    }
  }

  /** Where an issue path points: the nearest field drawn with that path, or its step's card. */
  function issueList(error){
    const raw = error?.data?.details?.issues || error?.data?.issues || [];
    return raw.map((issue) => ({ path: Array.isArray(issue.path) ? issue.path.join('.') : clean(issue.path), message: clean(issue.message) })).filter((issue) => issue.message);
  }

  // ── The component ───────────────────────────────────────────────────────────

  let shared = { org: '', at: 0, pending: null, data: null };
  /** The organization's flows, templates and the actions blocks may name (one request, shared by every editor). */
  function library(fresh = false){
    const org = orgId();
    if (!fresh && shared.org === org && shared.data && Date.now() - shared.at < 60_000) return Promise.resolve(shared.data);
    if (!fresh && shared.org === org && shared.pending) return shared.pending;
    shared = { org, at: 0, data: null, pending: api('/flows').then((data) => { shared = { org, at: Date.now(), pending: null, data }; return data; }).catch((error) => { shared = { org, at: 0, pending: null, data: null }; throw error; }) };
    return shared.pending;
  }

  function mount(el, options = {}){
    ensureStyles();
    /** What another kind of workflow brings of its own (firstmate-workflow-editor.js); {} for a flow. */
    const H = options.host || {};
    const readOnly = !!options.readOnly, embedded = !!options.embedded, dis = readOnly ? 'disabled' : '';
    // What is saved: a flow, or (a setup's draft that says so) the first change of a new one. A bare definition is its host's.
    const keeps = () => !readOnly && (!!flowId || !options.definition || options.autosaveDraft === true);
    let flowId = clean(options.flowId), version = 0, published = 0, flow = null, alive = true, EF = null, K = null;
    let stepId = '', picked = '', moreOpen = false, aside = '', sheetOpen = false, view = readOnly ? 'map' : 'edit', narrow = false;
    let issues = [], actions = [], flows = [], kinds = [], styles = [], widgets = null, serverFit = null, publishing = false;
    let last = '', undone = [], redone = [], typing = { path: '', at: 0 };
    let told = { turn: '', after: '' };
    let head = null, saver = null, map = null, player = null, canvas = null, watch = null, shown = null;
    // Whether what is selected has its settings open beside it. They stay open from one line to the next, until closed.
    let settingsOpen = false;
    const listeners = new Set();
    const tell = () => { listeners.forEach((fn) => fn()); drawHistory(); };

    el.innerHTML = '<div class="fme"><div class="fme-loading"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div></div>';
    const box = el.firstElementChild;
    if (readOnly) box.dataset.readonly = '';
    if (embedded) box.dataset.embedded = '';

    const kindInfo = (kind) => kinds.find((entry) => entry.kind === kind) || null;
    const nameOf = (kind) => H.nameOf?.(kind) || blockName(kind, flow?.kind) || kindInfo(kind)?.title || kind;
    const iconOf = (block) => H.iconOf?.(block) || (block.kind === 'action' ? ACTION_ICONS[block.automation] || BLOCK_ICONS.action : BLOCK_ICONS[block.kind] || K?.icon(block.kind) || 'fa-square');
    /** Where a block needs more than the style offers: the server's word from the last save, otherwise worked out here the same way. */
    const fitList = () => !K || !styles.length || options.host ? [] : serverFit || K.fit(flow, styles, kinds);
    const fitAt = (path) => fitList().filter((issue) => issue.path === path);
    const stepIndex = (id) => flow.steps.findIndex((step) => step.id === id);
    const stepOf = (id) => flow.steps.find((step) => step.id === id);
    const outcomeOf = (id) => flow.outcomes.find((outcome) => outcome.id === id);
    const issueAt = (path) => issues.filter((issue) => issue.path === path);
    const issuesUnder = (prefix) => issues.filter((issue) => issue.path === prefix || issue.path.startsWith(`${prefix}.`));
    const issueHtml = (path) => issueAt(path).map((issue) => `<span class="fme-issue" role="alert" data-issue="${esc(path)}">${esc(issue.message)}</span>`).join('');
    const graph = () => root.FMWorkflowGraph.of(flow, { text: (key, words, values) => key === 'page_n' ? L('step_n', 'Step {n}', values) : L(`map_${key}`, words, values), icon: (kind, block) => iconOf(block || { kind }), line: summaryLine, ...(H.outcomes === false ? { outcomes: false } : {}) });
    const inPlayer = () => K && styles.length ? K.presentationOf(flow, styles) : { id: flow.style?.id, params: flow.style?.params || {} };

    // ── Loading ──
    const registries = (data) => { kinds = Array.isArray(data?.block_kinds) ? data.block_kinds : kinds; styles = Array.isArray(data?.styles) ? data.styles : styles; };
    const readLatest = async () => {
      try { return (await api(`/flows/${encodeURIComponent(flowId)}${readOnly ? '' : '?latest=1'}`)).flow; }
      catch (error) { if (readOnly && error?.data?.error === 'flow_not_published') return (await api(`/flows/${encodeURIComponent(flowId)}?latest=1`)).flow; throw error; }
    };
    const adopt = (found) => { version = Number(found.latest_version || found.version || 0); published = Number(found.published_version || 0); };
    async function load(){
      try {
        const [frame, kit, , , data, found] = await Promise.all([ensureFrame(), ensureKit().catch(() => null), need('../doc-workflow/workflow-graph.js', 'FMWorkflowGraph'), need('../doc-workflow/workflow-map.js', 'FMWorkflowMap'),
          (readOnly ? api('/flows/library') : library()).catch(() => null), flowId ? readLatest() : null, ensurePlayer().catch(() => null), ensureCanvas()]);
        if (!alive) return;
        EF = frame; K = kit; registries(data);
        actions = Array.isArray(data?.actions) ? data.actions : []; flows = Array.isArray(data?.flows) ? data.flows : [];
        if (found) adopt(found);
        flow = normalize(found ? found.definition : options.definition || newFlow(options.kind));
        last = JSON.stringify(flow);
        stepId = stepOf(options.stepId) ? options.stepId : stepOf(flow.start) ? flow.start : flow.steps[0].id;
        if (options.view && !readOnly) view = options.view;
        saver = EF.saver({ after: 1500, save: store, onState: (id, error) => { if (id === 'error') showIssues(error, false); tell(); } });
        build();
        options.onReady?.();
      } catch (error) {
        if (alive) box.innerHTML = `<p class="fme-issue" role="alert" style="padding:16px">${esc(error?.message || L('load_failed', 'This workflow could not be loaded.'))}</p>`;
      }
    }

    // ── Saving ──
    async function store(publish = false){
      if (!keeps() && !publish) return null;
      // testDraft: a workflow in the person's test draft (the assistant's large view) saves unpublished, into that draft.
      const sent = JSON.stringify(flow);
      const body = { definition: JSON.parse(sent), publish: publish === true, ...(flowId ? { expected_version: version } : {}), ...(options.testDraft ? { test_draft: true } : {}) };
      const made = !flowId, result = (await api(flowId ? `/flows/${encodeURIComponent(flowId)}` : '/flows', { method: flowId ? 'PUT' : 'POST', body })).flow;
      flowId = result.id; adopt(result);
      const again = issues.length > 0;
      issues = [];
      serverFit = sent === JSON.stringify(flow) && Array.isArray(result.fit) ? result.fit : null;
      shared.at = 0;
      if (made || publish) root.dispatchEvent(new CustomEvent('fm:flows:changed', { detail: { flow_id: flowId, by: el } }));
      if (again && alive) { renderPanel(); canvas?.refresh(); }
      options.onSaved?.(result);
      return result;
    }
    /** Saves what is waiting now. `publish` makes the newest version the one that plays. Resolves to the saved flow, or null. */
    async function save({ publish = !options.testDraft && !options.autosaveDraft } = {}){
      if (readOnly || !flow || publishing) return null;
      if (!keeps()) return null;
      publishing = publish; tell();
      let result = null;
      try {
        await saver.flush();
        if (saver.state === 'conflict') return null;
        // The last word is this save's: what could not be saved before says why, beside what it is about.
        result = await store(publish);
        if (saver.dirty) await saver.settle(false);
        if (publish) { EF.toast(L('published', 'Published'), true); options.onSave?.(result); root.FirstMateFlows?.reloadFlow?.(flowId); }
      } catch (error) {
        if (error?.status === 409) { saver.touch(); await saver.flush(); } else { showIssues(error, true); if (!issues.length) EF.toast(clean(error?.message) || L('save_failed', 'Not saved.'), false); }
      } finally { publishing = false; tell(); }
      return result;
    }
    const state = () => {
      if (!flow || !saver) return { id: 'loading' };
      if (readOnly) return { id: published ? 'published' : 'draft', version: published };
      if (saver.state === 'error') return { id: 'error', text: issues.length ? L('fix_marked', 'Fix what is marked') : clean(saver.error?.message) };
      if (saver.state !== 'saved' || !keeps()) return { id: saver.state };
      return !flowId ? { id: 'draft' } : { id: published && published === version ? 'published' : 'draft', version: published };
    };
    const source = {
      get name(){ return flow?.name || ''; },
      ...(readOnly ? {} : { rename: async (name) => { flow.name = name; changed(); } }),
      state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      retry: () => saver.retry(),
      async settle(mine){
        const found = await readLatest().catch((error) => { EF.toast(clean(error?.message), false); return null; });
        if (!found) return;
        adopt(found);
        if (!mine) { take(found.definition); }
        await saver.settle(mine);
      }
    };

    // ── What changed, and taking it back ──
    /** After every change. Words typed into one field in a row are one step to undo. */
    function changed(path = ''){
      const now = JSON.stringify(flow);
      if (now === last) return;
      const at = Date.now();
      if (!(path && path === typing.path && at - typing.at < 1500)) { undone.push({ was: last, stepId }); if (undone.length > 100) undone.shift(); }
      typing = { path, at }; redone = []; last = now; serverFit = null;
      afterChange();
    }
    function afterChange(){
      options.onChange?.(clone(flow));
      if (keeps()) saver.touch(); else tell();
      const mark = H.icon ? null : head?.element.querySelector('.efr-icon'); if (mark) { mark.className = `fas ${flow.icon || 'fa-diagram-project'} efr-icon`; }
      canvas?.refresh();
    }
    function restore(json){
      flow = normalize(JSON.parse(json)); last = json; typing = { path: '', at: 0 }; serverFit = null; issues = [];
      if (!stepOf(stepId)) stepId = stepOf(flow.start) ? flow.start : flow.steps[0].id;
      if (picked && !stepOf(stepId).blocks.some((block) => block.id === picked)) picked = '';
      if (aside.startsWith('outcome:') && !outcomeOf(aside.slice(8))) aside = '';
      map?.refresh(); afterChange(); canvas?.select(stepId, picked, { quiet: true }); renderPanel();
    }
    function step(from, to){ const entry = from.pop(); if (!entry) return; to.push({ was: last, stepId }); if (flow.steps && JSON.parse(entry.was).steps.some((row) => row.id === entry.stepId)) stepId = entry.stepId; restore(entry.was); }
    const undo = () => step(undone, redone), redo = () => step(redone, undone);
    /** Someone else's version (the assistant's, or a colleague's): one step to undo, and what it changed comes into view. */
    function take(definition){
      // A definition comes back from the server with its keys in another order: only what it says counts.
      const said = (value) => JSON.stringify(value, (_key, entry) => entry && typeof entry === 'object' && !Array.isArray(entry) ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]])) : entry);
      const next = normalize(definition), json = JSON.stringify(next);
      if (json === last || said(next) === said(JSON.parse(last))) return;
      const before = JSON.parse(last), was = new Map(before.steps.map((row) => [row.id, row]));
      // A step it made is what there is to see, before the one that now leads to it.
      const touched = next.steps.find((row) => !was.has(row.id)) || next.steps.find((row) => said(row) !== said(was.get(row.id)));
      const block = touched?.blocks.find((entry) => said(entry) !== said(was.get(touched.id)?.blocks?.find((old) => old.id === entry.id)));
      // All the assistant saves for one request is one step to undo.
      const turn = EF.turn?.() || '';
      if (!(turn && told.turn === turn && told.after === last)) undone.push({ was: last, stepId });
      redone = []; told = { turn, after: json };
      if (touched) { stepId = touched.id; picked = block?.id || ''; }
      flow = next; last = json; typing = { path: '', at: 0 }; serverFit = null; issues = [];
      if (!stepOf(stepId)) stepId = flow.steps[0].id;
      map?.refresh(); if (touched) map?.select(touched.id);
      canvas?.refresh(); canvas?.select(stepId, picked, { quiet: true }); renderPanel(); tell();
    }

    // ── Drawing ──
    const button = (id, icon, label, attrs = '') => `<button type="button" class="efr-btn is-icon" ${attrs} title="${esc(label)}" aria-label="${esc(label)}"><i class="fas ${icon}" aria-hidden="true"></i></button>`;
    function build(){
      box.innerHTML = `<div data-row></div><div data-banner></div><div class="fme-body efr-under"><div class="fme-stage"></div><aside class="fme-panel" hidden aria-label="${esc(L('settings_of', 'What is selected'))}"></aside></div>`;
      const MODES = [...(readOnly ? [] : [{ id: 'edit', label: L('view_edit', 'Edit'), icon: 'fa-pen' }]), { id: 'map', label: L('view_map', 'Map'), icon: 'fa-diagram-project' }, { id: 'preview', label: L('view_preview', 'Preview'), icon: 'fa-play' }];
      const own = !embedded && !options.testDraft && !readOnly;
      head = EF.head({
        source: H.source || source, icon: H.icon || flow.icon || 'fa-diagram-project', start: options.frame?.start, title: options.frame?.title, onHead: options.frame?.onHead, untitled: H.untitled || L('new_flow', 'New workflow'), nameLabel: L('flow_name', 'Workflow name'),
        actions: H.actions || (() => own ? [{ id: 'publish', label: publishing ? L('publishing', 'Publishing…') : L('publish', 'Publish'), icon: 'fa-upload', primary: true, busy: publishing, disabled: publishing || (!!published && published === version && !saver.dirty && saver.state === 'saved'), run: () => void save({ publish: true }) }] : []),
        ...(readOnly ? {} : { menu: H.menu ? () => H.menu(showAside) : () => [{ label: L('flow_settings', 'Settings'), icon: 'fa-sliders', run: () => showAside('settings') }, ...(styles.length ? [{ label: L('style', 'Style'), icon: 'fa-palette', run: () => showAside('style') }] : [])] })
      });
      const row = options.toolbarHost || box.querySelector('[data-row]');
      const bar = head.row(row, { modes: MODES, mode: () => view, onMode: (id) => setView(id),
        tools: readOnly ? undefined : (host) => host.insertAdjacentHTML('beforeend', `<button type="button" class="efr-btn is-icon" data-fme-layout aria-haspopup="true" title="${esc(L('layout', 'Layout'))}" aria-label="${esc(L('layout', 'Layout'))}"><i class="fas fa-table-columns" aria-hidden="true"></i></button>${button('undo', 'fa-rotate-left', L('undo', 'Undo'), 'data-fme-undo disabled')}${button('redo', 'fa-rotate-right', L('redo', 'Redo'), 'data-fme-redo disabled')}`) });
      bar.classList.add('fme-toolbar'); if (embedded) bar.dataset.embedded = '';
      bar.addEventListener('click', (event) => { const layouts = event.target.closest('[data-fme-layout]'); if (layouts) root.FirstMateWorkflowCanvas.layoutPicker(layouts, { value: layoutId(), ids: ['cards', 'pages', 'long', 'focus', ...(flow.kind === 'workflow' ? ['wizard', 'stepper', 'closeout'] : [])], onPick: setLayout }); else if (event.target.closest('[data-fme-undo]')) undo(); else if (event.target.closest('[data-fme-redo]')) redo(); });
      const wide = () => { const now = box.clientWidth > 0 && box.clientWidth < 760; if (now === narrow) return; narrow = now; box.classList.toggle('is-narrow', narrow); sheetOpen = false; settingsOpen = false; renderPanel({ still: true }); };
      watch = root.ResizeObserver ? new ResizeObserver(wide) : null;
      watch?.observe(box); wide();
      showView();
      renderPanel({ still: true });
      drawHistory();
    }
    function drawHistory(){
      const bar = (options.toolbarHost || box).querySelector?.('.fme-toolbar'); if (!bar) return;
      const back = bar.querySelector('[data-fme-undo]'), forth = bar.querySelector('[data-fme-redo]');
      if (back) back.disabled = !undone.length; if (forth) forth.disabled = !redone.length;
    }

    // ── How it is laid out: the stage's layouts, and the rail's three looks ──
    function layoutId(){ const { id, params } = inPlayer(); return id === 'stage' ? params.layout || 'cards' : id === 'rail' ? params.preset || 'closeout' : ''; }
    function setLayout(id){
      const rail = ['wizard', 'stepper', 'closeout'].includes(id);
      flow.style = rail ? { id: 'rail', params: { preset: id } } : { id: 'stage', params: { ...(flow.style?.id === 'stage' ? flow.style.params || {} : {}), layout: id } };
      changed(); if (aside === 'style') renderPanel(); if (view !== 'preview') setView('preview'); else playAll();
    }

    // ── The three views ──
    function setView(id){
      if (!alive || id === view) return;
      view = id; aside = ''; sheetOpen = false; settingsOpen = false; picked = '';
      showView(); renderPanel(); head?.drawModes?.();
    }
    function showView(){
      const stage = box.querySelector('.fme-stage'), before = shown;
      map?.destroy(); map = null; player?.destroy?.(); player = null; canvas?.destroy(); canvas = null;
      const el_ = document.createElement('div');
      el_.className = `fme-view is-${view}`; shown = el_;
      stage.append(el_);
      if (before) {
        Object.assign(before.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
        const gone = () => before.remove();
        if (calm() || !before.animate) gone(); else { before.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-in', fill: 'forwards' }).finished.then(gone, gone); el_.animate([{ opacity: 0, transform: 'scale(.988)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE }); }
      }
      if (view === 'map') {
        el_.classList.add('fme-map');
        map = root.FMWorkflowMap.mount(el_, { graph, ...(readOnly ? {} : { change: (run) => { const made = run(); changed(); return made; } }), current: () => stepId, noun: 'step',
          open: (id) => { stepId = id; picked = ''; if (readOnly) { showAside('step'); return; } setView('edit'); }, openOutcome: (id) => showAside(`outcome:${id}`),
          removed: (id) => { if (stepId === id) stepId = flow.steps[0].id; } });
        return;
      }
      if (view === 'edit') { mountCanvas(el_); return; }
      if (H.preview) { el_.innerHTML = '<div class="fme-play"></div>'; playAll(); return; }
      if (['stage', 'rail'].includes(inPlayer().id)) { el_.innerHTML = `<div class="fme-play ${inPlayer().id === 'rail' ? 'is-window' : ''}"></div>`; playAll(); return; }
      const wideOf = K ? K.sheetWidth(styles.find((entry) => entry.id === inPlayer().id), inPlayer().params) : 560;
      el_.innerHTML = `<div class="fme-canvas"><div class="fme-paper" style="--fme-paper:${Math.min(Number(wideOf) || 560, 960)}px"></div></div>`;
      playAll();
    }
    function playAll(){
      if (H.preview) { const place = shown.querySelector('.fme-play'); player?.destroy?.(); place.innerHTML = '<div style="height:100%"></div>'; player = H.preview(place.firstElementChild, clone(flow), () => { if (alive && view === 'preview') playAll(); }); return; }
      const chosen = inPlayer(), staged = ['stage', 'rail'].includes(chosen.id);
      const play = shown.querySelector('.fme-play');
      if (staged !== !!play || (play && play.classList.contains('is-window') !== (chosen.id === 'rail'))) { showView(); return; }
      const paper = shown.querySelector('.fme-paper,.fme-play');
      paper.innerHTML = staged ? '<div data-play style="height:100%"></div>' : '<div class="fme-screen"><div data-play></div></div>';
      player?.destroy?.();
      player = root.FirstMateFlows?.preview?.(paper.querySelector('[data-play]'), clone(flow), { style: chosen.id, styleParams: chosen.params, editable: false, onClose: () => { if (alive && view === 'preview') playAll(); } });
      if (!player) paper.querySelector('[data-play]').textContent = L('player_missing', 'The preview could not be loaded.');
    }

    // ── The canvas: this flow as its lines ──
    const fresh = new Set(), keysNow = () => [...allKeys(flow)];
    /** What may be filled in, by its path: { path: name }. A flow's own words are the kit's. */
    const names = () => H.values ? new Map(H.values(flow).flatMap((group) => group.items.map((item) => [item.expr, item.title]))) : null;
    const LIGHT = { action: 1, contact: 1, project: 1, buttons: 1, check: 1 };
    /** Typed or drawn words back to what is stored: a pill is its template, and a typed [first name] becomes one. */
    function readWords(node){
      let out = '';
      const walk = (parent) => { for (const child of parent.childNodes) { if (child.nodeType === 3) out += child.nodeValue; else if (child.nodeType === 1) { if (child.dataset?.tpl) out += child.dataset.tpl; else if (child.tagName === 'BR') out += '\n'; else { if (/^(DIV|P)$/.test(child.tagName) && out && !out.endsWith('\n')) out += '\n'; walk(child); } } } };
      walk(node); out = out.replace(/\u00a0/g, ' ').replace(/\n$/, '');
      return K ? K.templated(out, H.values ? [] : keysNow(), names()) : out;
    }
    /** What a condition says, in words: each of its rules, or that there is a rule where words cannot say it. */
    function whenWords(when){
      const rule = root.FMWorkflowGraph.ruleOfConditions(when), rules = Array.isArray(when?.rules) ? when.rules : null;
      if (rule) return root.FMWorkflowMap.ruleWords(graph(), { kind: 'rule', rule });
      const each = rules && rules.length > 1 && rules.length < 4 ? rules.map((one) => root.FMWorkflowGraph.ruleOfConditions(one?.rules ? one : { match: 'all', rules: [one] })) : [];
      const said = (rule) => root.FMWorkflowMap.ruleWords(graph(), { kind: 'rule', rule }), lead = each[0] && said({ ...each[0], value: '\u0001' }).split('\u0001')[0];
      // The same question's answers are named once: "What do they need? is A or B".
      return each.length && each.every(Boolean) ? each.map((one, index) => index && one.key === each[0].key && one.op === each[0].op && lead.length > 1 ? said(one).slice(lead.length) : said(one)).join(when.match === 'any' ? L('or_rule', ' or ') : L('and_rule', ' and ')) : L('a_rule', 'its rule says so');
    }
    const onlyWhen = (block) => block.when_expr ? L('only_when_said', 'Only when {rule}', { rule: L('a_rule', 'its rule says so') }) : block.when && Object.keys(block.when).length ? L('only_when_said', 'Only when {rule}', { rule: whenWords(block.when) }) : '';
    function lineOf(block, path){
      const own = H.lineOf?.(block);
      const base = { id: block.id, kind: block.kind, bad: issuesUnder(path).length > 0 || undefined, badge: onlyWhen(block) || undefined, ...(own || {}) };
      if (own) return base;
      switch (block.kind) {
        case 'say': return !clean(block.text) && !clean(block.image) && block.heading ? { ...base, kind: 'heading', text: block.heading } : !clean(block.text) && !block.heading && (block.image || fresh.has(block.id)) ? { ...base, kind: 'image', src: block.image || '' } : { ...base, text: block.text, heading: block.heading || '', src: block.image || '' };
        case 'note': return { ...base, text: block.text };
        case 'ask': return { ...base, label: `${block.label}`, input: block.input, note: block.placeholder || '', options: ['select', 'multi'].includes(block.input) ? block.options.map((option) => ({ id: option.id, label: option.label, ...(option.icon ? { icon: option.icon } : {}) })) : undefined, look: block.display || undefined };
        case 'choice': return { ...base, label: block.label, look: block.display || undefined, options: block.options.map((option) => ({ id: option.id, label: option.label, ...(option.icon ? { icon: option.icon } : {}) })) };
        case 'outcome': { const outcome = outcomeOf(block.outcome); return { ...base, label: outcome?.label || '', color: outcome?.color }; }
        default: return LIGHT[block.kind] ? { ...base, kind: 'chip', icon: iconOf(block), label: summaryLine(block), note: chipNote(block) } : { ...base, block, name: nameOf(block.kind) };
      }
    }
    const chipNote = (block) => block.kind === 'action' ? words(block.preview || block.input?.text || block.input?.body || '').slice(0, 220) : block.kind === 'contact' || block.kind === 'project' ? answerList().filter((answer) => Object.values(block.from || {}).includes(answer.key)).map((answer) => answer.label).join(', ') : '';
    const quickKinds = (id) => H.quick ? H.quick(stepOf(id)) : [{ kind: 'say', label: flow.kind === 'call' ? L('q_line', 'Line') : L('q_text', 'Text'), icon: 'fa-comment' }, { kind: 'note', label: L('block_note', 'Note'), icon: 'fa-circle-info' }, { kind: 'ask', label: L('block_ask', 'Question'), icon: 'fa-circle-question' }, { kind: 'choice', label: L('q_fork', 'Fork'), icon: 'fa-code-branch' }, { kind: 'action', label: L('block_action', 'Action'), icon: 'fa-bolt' }, { kind: 'widget', label: L('q_widget', 'Widget'), icon: 'fa-puzzle-piece' }]
      .filter((entry) => !kinds.length || kindInfo(entry.kind));
    /** A kind with a renderer of its own is drawn by it, as it will be when it plays. */
    function drawReal(line, slot){
      let handles = [], gone = false; const block = H.real?.(line.block) || clone(line.block), F = root.FirstMateFlows;
      slot.classList.add('fmf', 'fmdw-vars'); slot.dataset.style = 'stage'; slot.dataset.kind = flow.kind; slot.inert = true;
      const failed = () => { slot.innerHTML = `<div class="wfc-chip"><i class="fas ${iconOf(line.block)}" aria-hidden="true"></i><span>${esc(summaryLine(line.block))}${line.about ? `<small>${esc(line.about)}</small>` : ''}${block.kind === 'widget' && block.widget ? `<small>${esc(L('widget_live', 'Shows the real thing when it plays.'))}</small>` : ''}</span></div>`; };
      if (block.kind === 'widget' && !widgets && K) K.widgetCatalog().then((list) => { widgets = list; if (!gone && slot.querySelector('.wfc-chip')) failed(); });
      const context = (one) => ({ block: one, value: undefined, answers: {}, preview: true, kind: flow.kind, surface: 'preview', audience: flow.audience || 'staff', context: { contact: null, project: null, run: null, flow }, orgId: orgId(), L: F.util.L, esc, soleChoice: false, ...(H.context || {}),
        change(){}, advance(){}, live: () => ({}), footerAction(){}, run(){}, prompt: () => Promise.resolve(''), jump(){}, marker: () => '', busy: () => false, mount: (child, holder) => put(child, holder) });
      const put = (one, holder) => { const box_ = document.createElement('div'); box_.className = 'fmf-b'; holder.append(box_); const renderer = F.blockRenderer(one.kind); if (renderer) handles.push(renderer.mount(box_, context(one)) || null); };
      Promise.resolve(F?.prepareStep?.({ blocks: [block] })).then(() => { if (gone) return; if (!F?.blockRenderer(block.kind) || (block.kind === 'widget' && !block.widget)) failed(); else { put(block, slot); const look = (late) => { if (!gone && !slot.querySelector('.wfc-chip') && ((late && slot.offsetHeight < 12) || slot.querySelector('.fmf-widget-missing'))) failed(); }; look(false); setTimeout(look, 1500, true); } }).catch(failed);
      return () => { gone = true; handles.forEach((handle) => { try { handle?.destroy?.(); } catch { /* it is going anyway */ } }); handles = []; };
    }
    const blockAt = (id, line) => { const s = stepIndex(id), b = flow.steps[s]?.blocks.findIndex((block) => block.id === line) ?? -1; return { s, b, row: flow.steps[s], block: flow.steps[s]?.blocks[b], at: `steps.${s}.blocks.${b}` }; };
    /** Where a way may go, as the frame's menu. */
    function targetMenu(anchor, id, exitId){
      const go = (target) => { graph().connect(id, exitId, target); canvas.choose(id, exitId); changed(); renderPanel(); };
      const ends = (outcome) => { if (exitId !== 'next') return go({ outcome }); const row = stepOf(id), made = addBlock(id, 'outcome'); row.blocks.find((block) => block.id === made).outcome = outcome; graph().connect(id, 'next', { end: true }); changed(); };
      EF.menu(anchor, [...flow.steps.filter((row) => row.id !== id).map((row) => ({ label: row.title || L('step_n', 'Step {n}', { n: stepIndex(row.id) + 1 }), icon: 'fa-arrow-right', run: () => go({ step: row.id }) })), { label: L('new_step_option', '+ A new step').replace(/^\+\s*/, ''), icon: 'fa-plus', run: () => canvas.addStep(id, exitId) }, '-',
        ...(H.outcomes === false ? [] : [...flow.outcomes.map((outcome) => ({ label: outcome.label || outcome.id, icon: 'fa-flag-checkered', run: () => ends(outcome.id) })), { label: L('new_outcome_option', '+ A new outcome').replace(/^\+\s*/, ''), icon: 'fa-flag', run: () => { const made = addOutcome(); ends(made.id); showAside(`outcome:${made.id}`); } }]),
        ...(exitId.startsWith('option:') ? [{ label: L('goes_next', 'Carry on (after this step)'), icon: 'fa-arrow-down', run: () => go({}) }] : [{ label: L('ends_here', 'End here'), icon: 'fa-stop', run: () => go({ end: true }) }])]);
    }
    function lineMenu(anchor, id, line){
      const { row, b, block } = blockAt(id, line);
      if (!line) {
        const s = stepIndex(id);
        return EF.menu(anchor, [{ label: L('step_settings', 'Step settings'), icon: 'fa-sliders', run: () => { stepId = id; picked = ''; settingsOpen = true; canvas.select(id, '', { quiet: true }); renderPanel(); } }, { label: L('branch', 'Branch'), icon: 'fa-code-branch', run: () => { setView('map'); map?.select(id); } },
          { label: L('copy_step', 'Copy this step'), icon: 'fa-clone', run: () => { const copy = clone(flow.steps[s]), taken = allKeys(flow); copy.id = uniqueId('step', new Set(flow.steps.map((entry) => entry.id))); copy.blocks.forEach((entry) => { if (entry.key) { entry.key = uniqueId(entry.key.replace(/_\d+$/, ''), taken); taken.add(entry.key); } }); graph().insertStep(copy, id, 'next'); changed(); canvas.select(copy.id); } },
          ...(flow.start === id ? [] : [{ label: L('start_here', 'Start here'), icon: 'fa-play', run: () => { flow.start = id; changed(); } }]), '-', { label: L('remove_step', 'Remove this step'), icon: 'fa-trash-can', danger: true, disabled: flow.steps.length < 2, run: () => { graph().removeStep(id); picked = ''; changed(); } }]);
      }
      return EF.menu(anchor, [{ label: L('settings', 'Settings'), icon: 'fa-sliders', run: () => { settingsOpen = true; aside = ''; renderPanel(); } }, ...(block.kind === 'say' ? [...(block.heading ? [] : [{ label: L('add_heading', 'Add a heading'), icon: 'fa-heading', run: () => { block.heading = L('new_heading', 'New heading'); changed(); } }]), { label: block.image ? L('change_picture', 'Change the picture') : L('add_picture', 'Add a picture'), icon: 'fa-image', run: () => void pickPicture(block.id) }] : []),
        { label: L('copy', 'Copy'), icon: 'fa-clone', run: () => { const copy = clone(block); copy.id = uniqueId(block.kind, allBlockIds(row)); if (copy.key) copy.key = uniqueId(copy.key.replace(/_\d+$/, ''), allKeys(flow)); row.blocks.splice(b + 1, 0, copy); changed(); canvas.select(id, copy.id); } },
        ...(b ? [{ label: L('move_up', 'Move up'), icon: 'fa-arrow-up', run: () => { move(row.blocks, b, -1); changed(); } }] : []), ...(b < row.blocks.length - 1 ? [{ label: L('move_down', 'Move down'), icon: 'fa-arrow-down', run: () => { move(row.blocks, b, 1); changed(); } }] : [])]);
    }
    /** A picture from this computer, kept with the organization's files. */
    async function pickPicture(id){
      const at = flow.steps.flatMap((row) => row.blocks).find((block) => block.id === id); if (!at || readOnly) return;
      const url = await (H.pickImage ? H.pickImage() : choosePicture()).catch((error) => { toast(clean(error?.message) || L('picture_failed', 'That picture could not be added.'), 'error'); return ''; });
      if (!url || !alive) return;
      const now = flow.steps.flatMap((row) => row.blocks).find((block) => block.id === id); if (!now) return;
      now.image = url; fresh.delete(id); changed(); renderPanel();
    }
    function mountCanvas(host){
      const adapter = {
        readOnly, kind: () => flow.kind, graph, ruleWords: (exit) => root.FMWorkflowMap.ruleWords(graph(), exit), bad: (id) => issuesUnder(`steps.${stepIndex(id)}`).length > 0,
        lines: (id) => { const s = stepIndex(id); return (flow.steps[s]?.blocks || []).map((block, b) => ({ ...lineOf(block, `steps.${s}.blocks.${b}`), ...(block.width ? { width: block.width } : {}) })); },
        draw: (_id, line, slot) => drawReal(line, slot),
        html: (value) => K ? K.pills(value, 'wfc-tok', names()) : esc(value), read: readWords, quick: quickKinds,
        write(id, line, field, value){
          const { s, block, at } = blockAt(id, line);
          if (!line) { flow.steps[s].title = value.trim(); clearIssues(`steps.${s}.title`); return changed(`steps.${s}.title`); }
          if (!block) return;
          const key = field === 'text' && block.kind === 'say' && !clean(block.text) && block.heading && !block.image ? 'heading' : field, option = field.match(/^option:(\d+)$/);
          if (option) { const one = block.options[Number(option[1])]; if (!one) return; one.label = value.trim(); } else block[key] = key === 'label' ? value.trim() : value;
          clearIssues(at); changed(`${at}.${field}`);
          const field_ = box.querySelector(`.fme-panel [data-path="${CSS.escape(option ? `${at}.options.${option[1]}.label` : `${at}.${key}`)}"]`); if (field_) field_.value = field_.hasAttribute('data-words') ? words(value) : value;
        },
        first: chooseFirst, add: (id, kind, index) => addBlock(id, kind, index), more: (anchor, id, _index, add) => addMenu(anchor, id, add),
        move(from, line, to, index){
          const { row, b, block } = blockAt(from, line), into = stepOf(to); if (!block || !into) return line;
          row.blocks.splice(b, 1);
          if (into !== row && allBlockIds(into).has(block.id)) block.id = uniqueId(block.kind, allBlockIds(into));
          into.blocks.splice(index, 0, block); issues = []; changed(); return block.id;
        },
        remove(id, line){ const { row, b } = blockAt(id, line); if (b < 0) return; row.blocks.splice(b, 1); issues = []; changed(); },
        addAnswer(id, line){ const { block } = blockAt(id, line), n = block.options.length + 1; block.options.push({ id: uniqueId('option', new Set(block.options.map((option) => option.id))), label: L('option_n', 'Option {n}', { n }) }); changed(); return n - 1; },
        addStep(id, exitId){ const made = graph().addStep(id, { title: L('new_step', 'New step'), exitId }), key = typeof made === 'string' ? made : made?.id; stepId = key; changed(); return key; },
        menu: lineMenu, target: targetMenu, openOutcome: (id) => showAside(`outcome:${id}`),
        values: (anchor, insert) => H.values ? valuesMenu(anchor, (item) => insert(`{{${item.expr}}}`)) : EF.menu(anchor, [...new Set(K ? K.words(keysNow()) : keysNow())].map((word) => ({ label: word.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), icon: 'fa-user-tag', run: () => insert(K ? K.templated(`[${word}]`, keysNow()) : `{{answers.${word}}}`) }))),
        onPick(id, line, { settings, added } = {}){
          stepId = id; picked = line; const kind = blockAt(id, line).block?.kind;
          // A line that is more than words says the rest in its settings.
          if (settings) { settingsOpen = !(settingsOpen && !aside); aside = ''; } else if (line && !['say', 'note', 'ask', 'choice'].includes(kind) && !(added && kind === 'widget') && (added || !narrow || !settingsOpen)) { settingsOpen = true; aside = ''; }
          renderPanel(); tell();
        }
      };
      canvas = root.FirstMateWorkflowCanvas.mount(host, adapter);
      canvas.refresh({ still: true }); if (stepId !== canvas.stepId) canvas.select(stepId, '', { still: true, quiet: true }); stepId = canvas.stepId;
    }

    // ── The panel ──
    /** What the panel is about: a step, what an outcome does, the workflow's settings, its style; '' is no panel. */
    const subject = () => aside || (view === 'edit' && settingsOpen ? 'step' : '');
    const panelOf = (id) => (H.panels || []).find((entry) => `panel:${entry.id}` === id);
    function showAside(id){ aside = aside === id ? '' : id; if (narrow) sheetOpen = !!aside; renderPanel(); }
    function closePanel(){ if (aside) aside = ''; else settingsOpen = false; sheetOpen = false; renderPanel(); }
    function renderPanel({ still = false } = {}){
      const panel = box.querySelector('.fme-panel'); if (!panel || !flow) return;
      const about = subject(), was = panel.dataset.about || '';
      if (!about) {
        if (panel.hidden || panel._going) return;
        const gone = () => { panel._going = null; panel.hidden = true; panel.dataset.about = ''; panel.innerHTML = ''; };
        if (still || calm() || !panel.animate) { gone(); return; }
        panel._going = panel.animate(narrow ? [{ transform: 'none' }, { transform: 'translateY(105%)' }] : [{ width: `${panel.offsetWidth}px`, opacity: 1 }, { width: '0px', opacity: 0, marginLeft: '-12px' }], { duration: 200, easing: 'cubic-bezier(.4,0,.7,.4)', fill: 'forwards' });
        panel._going.finished.then(() => { panel._going?.cancel(); gone(); }, () => {});
        return;
      }
      if (panel._going) { panel._going.cancel(); panel._going = null; panel.hidden = true; }
      const active = document.activeElement, focus = panel.contains(active) ? active.dataset.path : '', caret = focus && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
      const body = panel.querySelector('.fme-panel-body'), same = was === about && panel.dataset.step === stepId, scroll = same ? body?.scrollTop || 0 : 0;
      moreOpen = same && !!panel.querySelector('.fme-more[open]');
      const { title, html } = about === 'settings' ? { title: headTitle(L('flow_settings', 'Settings')), html: settingsHtml() } : about === 'style' ? { title: headTitle(L('style', 'Style')), html: K.styleFormHtml(flow, styles, kinds, { readOnly }).replace('data-style-id', 'data-style-id data-style-form') } : about.startsWith('outcome:') ? outcomePanel(about.slice(8)) : about.startsWith('panel:') ? { title: headTitle(panelOf(about)?.label || ''), html: '<div data-host-panel style="display:contents"></div>' } : stepPanel();
      if (about.startsWith('panel:') && was === about && !panel.hidden) return;
      panel.dataset.about = about; panel.dataset.step = stepId; panel.classList.toggle('is-wide', !!panelOf(about)?.wide);
      panel.innerHTML = `<div class="fme-panel-head">${title}${true ? `<button type="button" class="fme-btn ghost icon" data-panel-close title="${esc(L('close', 'Close'))}" aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}</div><div class="fme-panel-body" ${about === 'style' ? 'data-style-form' : ''}>${html}</div>`;
      panel.querySelector('.fme-panel-body').scrollTop = scroll;
      if (focus) { const again = panel.querySelector(`[data-path="${CSS.escape(focus)}"]`); again?.focus?.({ preventScroll: true }); if (caret && again?.setSelectionRange) try { again.setSelectionRange(...caret); } catch { /* a number has no caret */ } }
      const own = panel.querySelector('[data-host-panel]'); if (own) panelOf(about)?.render(own);
      placeIssues();
      if (panel.hidden) {
        panel.hidden = false;
        if (!still && !calm()) panel.animate?.(narrow ? [{ transform: 'translateY(105%)' }, { transform: 'none' }] : [{ width: '0px', opacity: 0, marginLeft: '-12px' }, { width: `${panel.offsetWidth}px`, opacity: 1, marginLeft: '0px' }], { duration: 260, easing: EASE });
      } else if (was !== about && !still && !calm()) panel.lastElementChild.animate?.([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE });
    }
    const headTitle = (text) => `<strong>${esc(text)}</strong>`;

    function summaryLine(block){
      return clean(block.kind === 'say' || block.kind === 'note' ? words(block.text)
        : block.kind === 'action' ? block.label || actionTitle(block.automation)
        : block.kind === 'outcome' ? outcomeOf(block.outcome)?.label
        : block.kind === 'widget' ? block.label || widgets?.find((entry) => entry.id === block.widget)?.title
        : block.kind === 'buttons' ? block.buttons.map((entry) => entry.label || buttonName(entry.kind)).join(', ')
        : block.label) || nameOf(block.kind);
    }
    function stepPanel(){
      const index = stepIndex(stepId), row = flow.steps[index];
      const title = `<input class="fme-title" type="text" data-path="steps.${index}.title" value="${esc(row.title)}" placeholder="${esc(L('step_n', 'Step {n}', { n: index + 1 }))}" aria-label="${esc(L('step_title', 'Step name'))}" ${dis}><button type="button" class="fme-btn ghost icon bad" data-step-remove data-edit-only title="${esc(L('remove_step', 'Remove this step'))}" aria-label="${esc(L('remove_step', 'Remove this step'))}" ${flow.steps.length < 2 ? 'disabled' : ''}><i class="fas fa-trash-can" aria-hidden="true"></i></button>`;
      const b = row.blocks.findIndex((block) => block.id === picked);
      if (b >= 0) return { title: `<i class="fas ${iconOf(row.blocks[b])}" aria-hidden="true" style="color:var(--primary-readable,#2563eb);width:18px;text-align:center"></i>${headTitle(nameOf(row.blocks[b].kind))}`, html: `<div class="fme-one" style="display:contents">${blockEditor(row, index, row.blocks[b], b)}</div>` };
      // Only looking has no cards to read: a step touched on the map says what is on it.
      const said = readOnly ? row.blocks.map((block) => `<div class="fme-line" data-pick="${esc(block.id)}" style="cursor:default"><i class="fas ${iconOf(block)}" aria-hidden="true"></i><span class="t">${esc(summaryLine(block))}</span></div>`).join('') : '';
      return { title, html: `${said}<label class="fme-f"><span>${esc(L('subtitle', 'A line under its name'))}</span><input type="text" data-path="steps.${index}.subtitle" data-optional value="${esc(row.subtitle || '')}" ${dis}></label>${H.stepForm?.(row, `steps.${index}`, form) || ''}${goesHtml(row, index)}${index || row.when || row.when_expr ? whenHtml(row, `steps.${index}`) : ''}` };
    }
    /** Where the step goes on to. An answer's way is set on the answer; making a new branch is the map's. */
    function goesHtml(row, index){
      const ways = graph().exits(row.id).filter((exit) => exit.kind === 'rule' || exit.kind === 'next');
      const chosen = (exit) => exit.target?.step ? `step:${exit.target.step}` : '';
      return `<div class="fme-goes"><div class="fme-row" style="align-items:center"><span class="fme-sub" style="flex:1">${esc(L('goes_to_label', 'After this step'))}</span><button type="button" class="fme-btn small ghost" data-branch data-edit-only><i class="fas fa-code-branch" aria-hidden="true"></i>${esc(L('branch', 'Branch'))}</button></div>
        ${ways.map((exit) => `<label class="fme-f">${exit.kind === 'rule' ? `<span class="fme-rule"><i class="fas fa-code-branch" aria-hidden="true"></i>${esc(root.FMWorkflowMap.ruleWords(graph(), exit))}</span>` : exit.otherwise ? `<span class="fme-rule">${esc(L('otherwise', 'Otherwise'))}</span>` : ''}<select data-exit="${esc(exit.id)}" aria-label="${esc(L('goes_to', 'Goes to'))}" ${dis}>${targetOptions(chosen(exit))}</select></label>`).join('')}${issueHtml(`steps.${index}.next`)}</div>`;
    }
    function outcomePanel(id){
      const o = flow.outcomes.findIndex((outcome) => outcome.id === id), outcome = flow.outcomes[o], at = `outcomes.${o}`;
      if (!outcome) return { title: headTitle(''), html: '' };
      return { title: `<input type="color" data-path="${at}.color" value="${esc(outcome.color)}" style="width:26px;min-height:26px;height:26px;padding:2px" aria-label="${esc(L('color', 'Color'))}" ${dis}><input class="fme-title" type="text" data-path="${at}.label" value="${esc(outcome.label)}" aria-label="${esc(L('outcome_label', 'Outcome'))}" style="margin:0" ${dis}>`,
        html: `${issueHtml(`${at}.label`)}${outcome.effects.map((effect, e) => `<div class="fme-block inner" data-outcome="${o}"><div class="fme-row"><label class="fme-f"><span>${esc(L('does', 'Does'))}</span>${actionSelect(`${at}.effects.${e}.automation`, effect.automation)}</label><button type="button" class="fme-btn icon ghost bad" data-effect-remove="${e}" data-edit-only title="${esc(L('remove', 'Remove'))}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button></div>${effect.automation ? inputFields(`${at}.effects.${e}.input`, effect.automation, effect.input || {}) : ''}${issueHtml(`${at}.effects.${e}.automation`)}</div>`).join('')}
          <button type="button" class="fme-btn dash" data-effect-add="${o}" data-edit-only><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('add_effect', 'Add what happens'))}</button>` };
    }
    function settingsHtml(){
      const menu = flow.entry.new_menu || {};
      return `<div class="fme-icon-pick"><button type="button" class="fme-btn icon" data-icon-pick title="${esc(L('icon', 'Icon'))}" aria-label="${esc(L('icon', 'Icon'))}" ${dis}><i class="fas ${esc(flow.icon || 'fa-diagram-project')}" aria-hidden="true"></i></button><input type="color" data-path="color" value="${esc(flow.color || '#2563eb')}" aria-label="${esc(L('color', 'Color'))}" ${dis}></div>${issueHtml('icon')}${issueHtml('color')}
        <label class="fme-f"><span>${esc(L('description', 'Description'))}</span><textarea data-path="description" rows="2" ${dis}>${esc(flow.description)}</textarea>${issueHtml('description')}</label>
        <label class="fme-f"><span>${esc(L('starts_at', 'Starts at'))}</span><select data-path="start" ${dis}>${flow.steps.map((row) => `<option value="${esc(row.id)}" ${row.id === flow.start ? 'selected' : ''}>${esc(row.title || row.id)}</option>`).join('')}</select>${issueHtml('start')}</label>
        <label class="fme-check"><input type="checkbox" data-path="entry.new_menu.enabled" data-type="bool" ${menu.enabled ? 'checked' : ''} ${dis}>${esc(L('in_new_menu', 'In the New menu'))}</label>
        ${menu.enabled ? `<div class="fme-row"><label class="fme-f"><span>${esc(L('menu_label', 'Label'))}</span><input type="text" data-path="entry.new_menu.label" value="${esc(menu.label || '')}" placeholder="${esc(flow.name)}" ${dis}></label><label class="fme-f" style="flex:0 0 80px"><span>${esc(L('menu_order', 'Order'))}</span><input type="number" data-path="entry.new_menu.sort_order" data-type="int" value="${esc(menu.sort_order ?? 0)}" ${dis}></label></div>` : ''}${issueHtml('entry.new_menu')}`;
    }
    /** The app's searchable icon list (the icon.picker widget), as everywhere else. */
    function pickIcon(){
      if (!root.FirstMateWidgets?.mount) return;
      const dialog = document.createElement('dialog');
      dialog.className = 'fme-icons'; dialog.innerHTML = '<div></div>';
      document.body.append(dialog);
      const widget = root.FirstMateWidgets.mount(dialog.firstElementChild, { id: 'icon.picker', version: '1', config: { prompt: L('icon', 'Icon'), value: flow.icon } }, { surface: 'dashboard', onSelect: (choice, detail) => { if (detail?.confirmed === false || !choice?.value) return; flow.icon = clean(choice.value); changed(); renderPanel(); dialog.close(); } });
      dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
      dialog.addEventListener('close', () => { Promise.resolve(widget).then((mounted) => mounted?.destroy?.()).catch(() => {}); dialog.remove(); });
      dialog.showModal();
      if (!calm()) dialog.animate?.([{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: EASE });
    }

    /** "Goes to" choices: a step, an outcome, or (for options) whatever comes after the step. */
    function targetOptions(current, { allowNext = false, allowOutcomes = false, endLabel } = {}){
      return `${allowNext ? `<option value="" ${!current ? 'selected' : ''}>${esc(L('goes_next', 'Carry on (after this step)'))}</option>` : `<option value="" ${!current ? 'selected' : ''}>${esc(endLabel || L('ends_here', 'End here'))}</option>`}
        <optgroup label="${esc(L('steps', 'Steps'))}">${flow.steps.map((step) => `<option value="step:${esc(step.id)}" ${current === `step:${step.id}` ? 'selected' : ''}>${esc(step.title || step.id)}</option>`).join('')}<option value="new-step">${esc(L('new_step_option', '+ A new step'))}</option></optgroup>
        ${allowOutcomes && H.outcomes !== false ? `<optgroup label="${esc(L('outcomes', 'Outcomes'))}">${flow.outcomes.map((outcome) => `<option value="outcome:${esc(outcome.id)}" ${current === `outcome:${outcome.id}` ? 'selected' : ''}>${esc(outcome.label || outcome.id)}</option>`).join('')}<option value="new-outcome">${esc(L('new_outcome_option', '+ A new outcome'))}</option></optgroup>` : ''}`;
    }

    /** Words to put in what is written: [first name], [company name], the answers so far. Saved as {{templates}}. */
    const templateChips = (path) => readOnly ? '' : `<button type="button" class="fme-btn small ghost fme-insert" data-insert-into="${esc(path)}" data-edit-only aria-haspopup="menu"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('insert_word', 'Insert'))}</button>`;
    /** The host's values, a group at a time. */
    const valuesMenu = (anchor, pick) => EF.menu(anchor, H.values(flow).filter((group) => group.items.length).flatMap((group, at) => [...(at ? ['-'] : []), ...group.items.map((item) => ({ label: item.title, icon: group.icon || 'fa-user-tag', run: () => pick(item) }))]));
    function insertMenu(anchor){
      if (H.values) return void valuesMenu(anchor, (item) => putWord(anchor.dataset.insertInto, item.title));
      const list = [...new Set(K ? K.words([...allKeys(flow)]) : allKeys(flow))], path = anchor.dataset.insertInto;
      EF.menu(anchor, list.map((word) => ({ label: word.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), icon: 'fa-user-tag', run: () => putWord(path, word) })));
    }
    function putWord(path, word){
        const field = box.querySelector(`[data-path="${CSS.escape(path)}"]`); if (!field) return;
        const start = field.selectionStart ?? field.value.length, end = field.selectionEnd ?? field.value.length, put = `[${word}]`;
        field.value = `${field.value.slice(0, start)}${put}${field.value.slice(end)}`;
        field.focus({ preventScroll: true }); field.selectionStart = field.selectionEnd = start + put.length;
        field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const words = (value) => K ? K.friendly(value, names()) : String(value ?? '');

    const actionTitle = (id) => actions.find((action) => action.id === id)?.title || id;
    function actionSelect(path, current){
      const known = actions.some((action) => action.id === current);
      const groups = {};
      for (const action of actions) (groups[action.category || 'other'] ||= []).push(action);
      return `<select data-path="${path}" data-action-pick ${dis}>${!current ? `<option value="">${esc(L('pick_action', 'Pick an action'))}</option>` : ''}${known || !current ? '' : `<option value="${esc(current)}" selected>${esc(current)}</option>`}
        ${Object.entries(groups).map(([group, list]) => `<optgroup label="${esc(group)}">${list.map((action) => `<option value="${esc(action.id)}" ${action.id === current ? 'selected' : ''}>${esc(action.title)}</option>`).join('')}</optgroup>`).join('')}</select>`;
    }
    /** An action's input as fields from its schema: texts and emails show their copy; anything structured is JSON. */
    function inputFields(path, automation, input){
      const schema = actions.find((action) => action.id === automation)?.input_schema;
      const props = schema?.properties && typeof schema.properties === 'object' ? schema.properties : null;
      const names = props ? Object.keys(props).filter((name) => !['recipients'].includes(name) || input[name] !== undefined) : Object.keys(input);
      for (const name of Object.keys(input)) if (!names.includes(name)) names.push(name);
      if (!names.length) return `<p class="fme-sub">${esc(L('no_input', 'Nothing to fill in.'))}</p>`;
      const field = (name) => {
        const prop = props?.[name] || {}, value = input[name], at = `${path}.${name}`;
        const title = K?.fieldLabel(name, prop) || prop.title || name, structured = (value && typeof value === 'object') || ['object', 'array'].includes(Array.isArray(prop.type) ? '' : prop.type);
        if (structured) return `<label class="fme-f"><span>${esc(title)}</span><textarea class="code" rows="2" data-path="${at}" data-type="json" ${dis}>${esc(value === undefined ? '' : JSON.stringify(value))}</textarea>${issueHtml(at)}</label>`;
        if (Array.isArray(prop.enum)) return `<label class="fme-f"><span>${esc(title)}</span><select data-path="${at}" ${dis}><option value=""></option>${prop.enum.map((option) => `<option value="${esc(option)}" ${option === value ? 'selected' : ''}>${esc(plainWords(option))}</option>`).join('')}</select></label>`;
        if (prop.type === 'boolean') return `<label class="fme-check"><input type="checkbox" data-path="${at}" data-type="bool" ${value ? 'checked' : ''} ${dis}>${esc(title)}</label>`;
        const long = isLong(name), smsWords = name === 'text' && automation === 'communications.sendSms.v1';
        return `<label class="fme-f"><span>${esc(title)}</span>${long ? `<textarea rows="3" data-path="${at}" data-copy data-words ${smsWords ? `placeholder="${esc(L('se_text_unwritten', 'Write your text. Nothing is sent until you do.'))}"` : ''} ${dis}>${esc(words(value ?? ''))}</textarea>${templateChips(at)}` : `<input type="text" data-path="${at}" data-words value="${esc(words(value ?? ''))}" ${dis}>`}${issueHtml(at)}</label>`;
      };
      const isLong = (name) => props?.[name]?.['x-control'] === 'template_long_text' || ['text', 'message', 'body'].includes(name);
      // What it must know, says or already has is in the open; what few people set is folded.
      const plain = names.filter((name) => (schema?.required || []).includes(name) || (input[name] !== undefined && input[name] !== '') || isLong(name) || name === 'title' || issueAt(`${path}.${name}`).length), rare = names.filter((name) => !plain.includes(name));
      return `${plain.map(field).join('')}${rare.length ? more(rare.map(field).join('')) : ''}`;
    }

    function optionsEditor(step, index, block, b, withTargets){
      const at = `steps.${index}.blocks.${b}.options`;
      return `<div class="fme-f"><span>${esc(withTargets ? L('options_go', 'Options, and where each goes') : L('options', 'Options'))}</span>
        ${block.options.map((option, o) => `<div class="fme-opt ${withTargets ? '' : 'two'}"><input type="text" data-path="${at}.${o}.label" value="${esc(option.label)}" aria-label="${esc(L('option_label', 'Option'))}" ${dis}>
          ${withTargets ? `<select data-option-target="${at}.${o}" aria-label="${esc(L('goes_to', 'Goes to'))}" ${dis}>${targetOptions(option.to ? `step:${option.to}` : option.outcome ? `outcome:${option.outcome}` : '', { allowNext: true, allowOutcomes: true })}</select>` : ''}
          <button type="button" class="fme-btn icon ghost" data-option-remove="${o}" data-edit-only aria-label="${esc(L('remove_option', 'Remove option'))}" ${withTargets && block.options.length < 2 ? 'disabled' : ''}><i class="fas fa-xmark"></i></button></div>${issueHtml(`${at}.${o}.to`)}${issueHtml(`${at}.${o}.outcome`)}${issueHtml(`${at}.${o}.label`)}`).join('')}
        <button type="button" class="fme-btn small" data-option-add data-edit-only style="align-self:flex-start"><i class="fas fa-plus"></i>${esc(L('add_option', 'Add an option'))}</button>${issueHtml(at)}</div>`;
    }

    /** What fills a contact's or a lead's name, phone, address: one of the questions, by its words. */
    const FIELD_WORDS = { name: () => L('field_name', 'Name'), phone: () => L('field_phone', 'Phone'), email: () => L('field_email', 'Email'), address: () => L('field_address', 'Address'), title: () => L('field_title', 'Title') };
    const answerList = () => graph().answers().filter((answer) => answer.key !== 'answers.');
    function fromEditor(at, block, fields){
      const names = [...new Set([...fields, ...Object.keys(block.from || {})])], list = answerList();
      return `<div class="fme-row">${names.map((name) => { const now = block.from?.[name] ?? '', known = list.some((answer) => answer.key === now); return `<label class="fme-f"><span>${esc(FIELD_WORDS[name]?.() || K?.fieldLabel(name) || name)}</span><select data-path="${at}.from.${name}" data-optional ${dis}><option value="">${esc(L('from_nothing', 'Not asked'))}</option>${list.map((answer) => `<option value="${esc(answer.key)}" ${answer.key === now ? 'selected' : ''}>${esc(answer.label)}</option>`).join('')}${now && !known ? `<option value="${esc(now)}" selected>${esc(plainWords(now))}</option>` : ''}</select></label>`; }).join('')}</div>`;
    }
    /** "contact.first_name" as a person reads it: "Contact: first name". */
    const plainWords = (path) => { const [area, ...rest] = clean(path).replace(/^project\.cf\./, 'project.').split('.'); const said = (value) => value.replace(/_/g, ' '); return rest.length ? `${said(area).replace(/^./, (c) => c.toUpperCase())}: ${said(rest.join(' '))}` : said(area); };
    /** Settings few people need, folded under one word; open when something in it needs an answer. */
    const more = (html, paths = []) => `<details class="fme-more" ${paths.some((path) => issueAt(path).length) || moreOpen ? 'open' : ''}><summary>${esc(L('more', 'More'))}</summary><div class="fme-f" style="gap:10px">${html}</div></details>`;
    /** "Only when": one rule in words over what was answered; a longer condition stays as it is written. */
    function whenHtml(block, at){
      if (block.when_expr) return `<label class="fme-f"><span>${esc(L('only_when', 'Only when'))}</span><textarea class="code" rows="2" data-path="${at}.when_expr" data-optional ${dis}>${esc(block.when_expr)}</textarea></label>`;
      const rule = block.when ? root.FMWorkflowGraph.ruleOfConditions(block.when) : null, own = block.key && `answers.${block.key}`, list = answerList().filter((entry) => !own || entry.key !== own);
      if (block.when && Object.keys(block.when).length && !rule) return `<label class="fme-f"><span>${esc(L('only_when', 'Only when'))}</span><textarea class="code" rows="2" data-path="${at}.when" data-type="json" ${dis}>${esc(JSON.stringify(block.when))}</textarea>${issueHtml(`${at}.when`)}</label>`;
      const answer = list.find((entry) => entry.key === rule?.key), needs = rule && root.FMWorkflowGraph.needsValue(rule.op);
      return `<div class="fme-f"><span>${esc(L('only_when', 'Only when'))}</span><div class="fme-row" data-when="${at}">
        <select data-when-part="key" aria-label="${esc(L('question', 'Question'))}" ${dis}><option value="">${esc(L('always', 'Always'))}</option>${list.map((entry) => `<option value="${esc(entry.key)}" ${entry.key === rule?.key ? 'selected' : ''}>${esc(entry.label)}</option>`).join('')}${rule && !answer ? `<option value="${esc(rule.key)}" selected>${esc(plainWords(rule.key))}</option>` : ''}</select>
        ${rule ? `<select data-when-part="op" aria-label="${esc(L('compare', 'Compare'))}" style="flex:1 1 110px;width:auto" ${dis}>${root.FMWorkflowGraph.OPS.map((op) => `<option value="${op}" ${op === rule.op ? 'selected' : ''}>${esc(root.FMWorkflowMap.opName(op))}</option>`).join('')}</select>` : ''}
        ${needs ? answer?.options.length ? `<select data-when-part="value" aria-label="${esc(L('answer_kind', 'Answer'))}" style="flex:1 1 110px;width:auto" ${dis}>${answer.options.some((option) => option.value === rule.value) ? '' : `<option value="${esc(rule.value)}" selected>${esc(rule.value)}</option>`}${answer.options.map((option) => `<option value="${esc(option.value)}" ${option.value === rule.value ? 'selected' : ''}>${esc(option.label)}</option>`).join('')}</select>` : `<input type="text" data-when-part="value" value="${esc(rule.value)}" aria-label="${esc(L('answer_kind', 'Answer'))}" style="flex:1 1 110px;width:auto" ${dis}>` : ''}</div>${issueHtml(`${at}.when`)}</div>`;
    }

    /** Small print under a question, how its answers look, and a line under each of them. */
    /** How much of a row a line takes: two halves, or three thirds, stand side by side where there is room. */
    const widthField = (block, at) => `<label class="fme-f"><span>${esc(L('width', 'Width'))}</span><select data-path="${at}.width" data-optional ${dis}>${[['', L('width_full', 'Whole row')], ['half', L('width_half', 'Half a row')], ['third', L('width_third', 'A third of a row')]].map(([value, label]) => `<option value="${value}" ${(block.width || '') === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`;
    const aboutField = (block, at) => `<label class="fme-f"><span>${esc(L('about_question', 'A line under the question'))}</span><input type="text" data-path="${at}.description" data-optional value="${esc(block.description || '')}" ${dis}></label>`;
    const LOOKS = { ask: [['', () => L('look_auto', 'Automatic')], ['list', () => L('look_list', 'List')], ['cards', () => L('look_cards', 'Cards')], ['dropdown', () => L('look_dropdown', 'Drop-down')]], choice: [['', () => L('look_buttons', 'Buttons')], ['tiles', () => L('look_tiles', 'Tiles')], ['cards', () => L('look_cards', 'Cards')]] };
    const lookField = (block, at) => { const list = H.looks?.(block) || (block.kind === 'choice' || ['select', 'multi'].includes(block.input) ? LOOKS[block.kind].map(([id, word]) => [id, word()]) : null); return !list ? '' : `<label class="fme-f"><span>${esc(L('answers_look', 'Answers look like'))}</span><select data-path="${at}.display" data-optional ${dis}>${list.map(([id, word]) => `<option value="${id}" ${clean(block.display) === id ? 'selected' : ''}>${esc(word)}</option>`).join('')}</select></label>`; };
    const answersAbout = (block, at) => !(block.options || []).length || (block.kind === 'ask' && !['select', 'multi'].includes(block.input)) ? '' : `<div class="fme-f"><span>${esc(L('about_answers', 'A line under each answer'))}</span>${block.options.map((option, o) => `<input type="text" data-path="${at}.options.${o}.description" data-optional value="${esc(option.description || '')}" placeholder="${esc(option.label)}" aria-label="${esc(option.label)}" style="margin-bottom:6px" ${dis}>`).join('')}</div>`;
    const keyField = (at, block) => H.keyField ? H.keyField(block, at, form) : `<label class="fme-f"><span>${esc(L('answer_key', 'Saved as'))}</span><input type="text" data-path="${at}.key" value="${esc(block.key)}" ${dis}>${issueHtml(`${at}.key`)}</label>`;
    /** What a host's own forms are written with. */
    const form = { esc, L, dis, more, issueHtml, whenHtml, keyField, aboutField,
      input: (label, path, value, extra = '') => `<label class="fme-f"><span>${esc(label)}</span><input type="text" data-path="${path}" value="${esc(value ?? '')}" ${extra} ${dis}></label>`,
      check: (label, path, on) => `<label class="fme-check"><input type="checkbox" data-path="${path}" data-type="bool" ${on ? 'checked' : ''} ${dis}>${esc(label)}</label>`,
      select: (label, path, value, list, extra = '') => `<label class="fme-f"><span>${esc(label)}</span><select data-path="${path}" ${extra} ${dis}>${list.map(([id, word]) => `<option value="${esc(id)}" ${String(value ?? '') === id ? 'selected' : ''}>${esc(word)}</option>`).join('')}</select></label>` };
    function blockEditor(step, index, block, b){
      const at = `steps.${index}.blocks.${b}`;
      const errors = issuesUnder(at);
      const head = `<div class="fme-block-head"><i class="fas ${iconOf(block)} k" aria-hidden="true"></i><strong>${esc(nameOf(block.kind))}</strong>
        <span data-edit-only style="display:contents"><button type="button" class="fme-btn ghost icon" data-block-move="-1" aria-label="${esc(L('move_up', 'Move up'))}" ${b === 0 ? 'disabled' : ''}><i class="fas fa-arrow-up"></i></button><button type="button" class="fme-btn ghost icon" data-block-move="1" aria-label="${esc(L('move_down', 'Move down'))}" ${b === step.blocks.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-down"></i></button><button type="button" class="fme-btn ghost icon" data-block-remove title="${esc(L('remove_block', 'Remove'))}" aria-label="${esc(L('remove_block', 'Remove'))}"><i class="fas fa-trash-can"></i></button></span></div>${issueHtml(`${at}.id`)}${K ? K.fitHtml(fitAt(`${at}.kind`)) : ''}${issueHtml(`${at}.kind`)}`;
      let body = '';
      switch (block.kind) {
        case 'say': case 'note':
          body = `${block.kind === 'say' && (block.heading || block.image || moreOpen) ? `<label class="fme-f"><span>${esc(L('block_heading', 'Heading'))}</span><input type="text" data-path="${at}.heading" data-words data-optional value="${esc(words(block.heading || ''))}" ${dis}></label>` : ''}<textarea rows="3" data-path="${at}.text" data-words aria-label="${esc(blockName(block.kind, flow.kind))}" placeholder="${esc(block.kind === 'say' ? (flow.kind === 'call' ? L('say_hint_words', 'What to say, e.g. Hi [first name]…') : L('show_hint', 'What to show')) : L('note_hint', 'A tip for whoever plays it; never said to the customer'))}" ${dis}>${esc(words(block.text))}</textarea>${templateChips(`${at}.text`)}${issueHtml(`${at}.text`)}${block.kind === 'say' ? `${block.image ? `<img src="${esc(block.image)}" alt="" style="width:100%;border-radius:12px;display:block">` : ''}<div class="fme-row"><button type="button" class="fme-btn small" data-picture data-edit-only><i class="fas fa-image" aria-hidden="true"></i>${esc(block.image ? L('change_picture', 'Change the picture') : L('add_picture', 'Add a picture'))}</button>${block.image ? `<button type="button" class="fme-btn small ghost bad" data-picture-remove data-edit-only>${esc(L('remove', 'Remove'))}</button>` : ''}</div>` : ''}${whenHtml(block, at)}`;
          break;
        case 'ask': {
          const custom = block.saves_to && !SAVES_TO.includes(block.saves_to);
          body = `<label class="fme-f"><span>${esc(L('question', 'Question'))}</span><input type="text" data-path="${at}.label" value="${esc(block.label)}" ${dis}>${issueHtml(`${at}.label`)}</label>
            <div class="fme-row"><label class="fme-f"><span>${esc(L('answer_kind', 'Answer'))}</span><select data-path="${at}.input" data-rerender ${dis}>${(H.inputs || ASK_INPUTS).map((input) => `<option value="${input}" ${block.input === input ? 'selected' : ''}>${esc(inputName(input))}</option>`).join('')}</select></label>
              <label class="fme-check" style="min-height:36px"><input type="checkbox" data-path="${at}.required" data-type="bool" ${block.required ? 'checked' : ''} ${dis}>${esc(L('required', 'Required'))}</label></div>
            ${['select', 'multi'].includes(block.input) ? optionsEditor(step, index, block, b, false) : ''}
            ${H.askForm ? H.askForm(block, at, form) : `<label class="fme-f"><span>${esc(L('saves_to', 'Also write it to'))}</span><select data-saves-to="${at}" ${dis}><option value="">${esc(L('saves_nowhere', 'Nowhere else'))}</option>${SAVES_TO.map((field) => `<option value="${field}" ${block.saves_to === field ? 'selected' : ''}>${esc(plainWords(field))}</option>`).join('')}<option value="custom" ${custom ? 'selected' : ''}>${esc(L('saves_custom', 'A custom field…'))}</option></select>${issueHtml(`${at}.saves_to`)}</label>
            ${custom ? `<label class="fme-f"><span>${esc(L('custom_field', 'Custom field'))}</span><input type="text" data-path="${at}.saves_to" value="${esc(block.saves_to)}" placeholder="project.cf.roof_age" ${dis}></label>` : ''}`}
            ${whenHtml(block, at)}${more(`${aboutField(block, at)}${lookField(block, at)}${answersAbout(block, at)}`+`${['select', 'multi', 'yes_no'].includes(block.input) ? '' : `<label class="fme-f"><span>${esc(L('placeholder', 'Hint inside the box'))}</span><input type="text" data-path="${at}.placeholder" value="${esc(block.placeholder || '')}" ${dis}></label>`}${keyField(at, block)}`, [`${at}.key`])}`;
          break;
        }
        case 'choice':
          body = `<label class="fme-f"><span>${esc(L('question', 'Question'))}</span><input type="text" data-path="${at}.label" value="${esc(block.label)}" ${dis}></label>
            ${optionsEditor(step, index, block, b, true)}
            <label class="fme-check"><input type="checkbox" data-path="${at}.required" data-type="bool" ${block.required ? 'checked' : ''} ${dis}>${esc(L('required', 'Required'))}</label>${whenHtml(block, at)}${more(`${aboutField(block, at)}${lookField(block, at)}${answersAbout(block, at)}${H.askForm ? H.askForm(block, at, form) : ''}${keyField(at, block)}`, [`${at}.key`])}`;
          break;
        case 'contact':
          body = `<label class="fme-f"><span>${esc(L('contact_mode', 'The contact'))}</span><select data-path="${at}.mode" ${dis}>${[['find_or_create', L('find_or_create', 'Find it, or make it')], ['find', L('find', 'Find it')], ['create', L('create', 'Make a new one')]].map(([value, label]) => `<option value="${value}" ${block.mode === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>${fromEditor(at, block, ['name', 'phone', 'email', 'address'])}`;
          break;
        case 'project':
          body = `<label class="fme-f"><span>${esc(L('project_mode', 'The lead or project'))}</span><select data-path="${at}.mode" ${dis}>${[['create_lead', L('create_lead', 'Make a lead')], ['find_or_create_lead', L('find_or_create_lead', 'Find the lead, or make one')], ['create_project', L('create_project', 'Make a project')], ['find', L('find_project', 'Find the project')]].map(([value, label]) => `<option value="${value}" ${block.mode === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>
            ${fromEditor(at, block, ['address', 'title'])}${more(`<label class="fme-f"><span>${esc(L('template_id', 'Board or template'))}</span><input type="text" data-path="${at}.template_id" value="${esc(block.template_id || '')}" ${dis}></label>`)}`;
          break;
        case 'action':
          body = `<div class="fme-row"><label class="fme-f"><span>${esc(L('does', 'Does'))}</span>${actionSelect(`${at}.automation`, block.automation)}${issueHtml(`${at}.automation`)}</label><label class="fme-f"><span>${esc(L('action_label', 'Shown as'))}</span><input type="text" data-path="${at}.label" value="${esc(block.label)}" ${dis}></label></div>
            ${inputFields(`${at}.input`, block.automation, block.input || {})}
            <label class="fme-f"><span>${esc(L('preview_copy', 'What the person sees before it runs'))}</span><textarea rows="2" data-path="${at}.preview" data-words ${dis}>${esc(words(block.preview))}</textarea></label>
            ${more(`<label class="fme-f"><span>${esc(L('explainer', 'Small print'))}</span><input type="text" data-path="${at}.explainer" value="${esc(block.explainer)}" ${dis}></label>${whenHtml(block, at)}`, [`${at}.when`])}`;
          break;
        case 'outcome':
          body = `<label class="fme-f"><span>${esc(L('ends_with', 'Ends the run with'))}</span><select data-option-target="${at}" data-outcome-only ${dis}><option value="">${esc(L('pick_outcome', 'Pick an outcome'))}</option>${flow.outcomes.map((outcome) => `<option value="outcome:${esc(outcome.id)}" ${block.outcome === outcome.id ? 'selected' : ''}>${esc(outcome.label || outcome.id)}</option>`).join('')}<option value="new-outcome">${esc(L('new_outcome_option', '+ A new outcome'))}</option></select>${issueHtml(`${at}.outcome`)}</label>`;
          break;
        case 'buttons':
          body = `${block.buttons.map((button, n) => `<div class="fme-row"><label class="fme-f"><span>${esc(L('button_does', 'Button'))}</span><select data-path="${at}.buttons.${n}.kind" data-rerender ${dis}>${BUTTONS.map((kind) => `<option value="${kind}" ${button.kind === kind ? 'selected' : ''}>${esc(buttonName(kind))}</option>`).join('')}</select></label>
              <label class="fme-f"><span>${esc(L('button_label', 'Label'))}</span><input type="text" data-path="${at}.buttons.${n}.label" value="${esc(button.label)}" placeholder="${esc(buttonName(button.kind))}" ${dis}></label>
              ${button.kind === 'start_flow' ? `<label class="fme-f"><span>${esc(L('which_flow', 'Flow'))}</span><select data-path="${at}.buttons.${n}.target" ${dis}><option value=""></option>${flows.filter((entry) => entry.id !== flowId).map((entry) => `<option value="${esc(entry.id)}" ${button.target === entry.id ? 'selected' : ''}>${esc(entry.name)}</option>`).join('')}${button.target && !flows.some((entry) => entry.id === button.target) ? `<option selected>${esc(button.target)}</option>` : ''}</select></label>`
                : button.kind === 'go_to' ? `<label class="fme-f"><span>${esc(L('go_to_target', 'Page or link'))}</span><input type="text" data-path="${at}.buttons.${n}.target" value="${esc(button.target || '')}" placeholder="crm" ${dis}></label>` : ''}
              <button type="button" class="fme-btn icon ghost" data-button-remove="${n}" data-edit-only aria-label="${esc(L('remove', 'Remove'))}" ${block.buttons.length < 2 ? 'disabled' : ''}><i class="fas fa-xmark"></i></button></div>`).join('')}
            <div class="fme-row"><button type="button" class="fme-btn small" data-button-add data-edit-only ${block.buttons.length >= 6 ? 'disabled' : ''}><i class="fas fa-plus"></i>${esc(L('add_button', 'Add a button'))}</button>
              <label class="fme-f"><span>${esc(L('auto', 'Do without asking'))}</span><select data-path="${at}.auto" ${dis}><option value="">${esc(L('auto_none', 'Nothing; wait for a click'))}</option>${block.buttons.map((button) => `<option value="${button.kind}" ${block.auto === button.kind ? 'selected' : ''}>${esc(button.label || buttonName(button.kind))}</option>`).join('')}</select></label></div>${issueHtml(`${at}.buttons`)}`;
          break;
        default: body = H.blockForm?.(block, at, form) || genericBody(block, at);
      }
      if (!block.section && !['outcome', 'buttons'].includes(block.kind) && (!readOnly || block.width)) body += widthField(block, at);
      return `<div class="fme-block ${errors.length ? 'has-error' : ''}" data-step="${esc(step.id)}" data-block-index="${b}" data-block-kind="${esc(block.kind)}">${head}${body}</div>`;
    }

    /**
     * Any other kind (widget, check, group, module, and whatever the registry gains): its settings form generated from
     * its registry fields, a JSON box for a kind with none, and "Only when" / "For each row".
     */
    function genericBody(block, at){
      if (!K) return '';
      const info = kindInfo(block.kind), opts = { readOnly, issueHtml, chips: templateChips };
      const props = info?.fields?.properties || {};
      let html;
      if (block.kind === 'widget') html = widgetBody(block, at, info, opts);
      else if (Object.keys(props).length) html = K.formHtml(info.fields, block, at, { ...opts, skip: new Set(['description', 'width']) });
      else html = K.jsonPanelHtml(block, at, opts);
      const more = !readOnly || block.when || block.each ? K.moreHtml(block, at, { ...opts, whenHtml }) : '';
      return `<div class="fme-generic" data-generic>${info?.description && block.kind !== 'widget' ? `<p class="fmk-hint">${esc(info.description)}</p>` : ''}${html}${more}</div>`;
    }
    /** A platform widget: which one (the widget catalog), its own settings from its config schema, then the block's answer fields. */
    function widgetBody(block, at, info, opts){
      if (!widgets) { widgets = []; K.widgetCatalog().then((list) => { widgets = list; if (alive) renderPanel(); }); }
      const list = widgets || [], chosen = list.find((entry) => entry.id === block.widget);
      const apps = {}; for (const entry of list) (apps[entry.app || 'other'] ||= []).push(entry);
      const picker = `<label class="fme-f"><span>${esc(K.fieldLabel('widget'))}</span><select data-path="${at}.widget" data-widget-pick ${dis}>${!block.widget ? `<option value="">${esc(L('pick_widget', 'Pick a widget'))}</option>` : ''}${block.widget && !chosen ? `<option value="${esc(block.widget)}" selected>${esc(block.widget)}</option>` : ''}
        ${Object.entries(apps).map(([app, entries]) => `<optgroup label="${esc(app)}">${entries.map((entry) => `<option value="${esc(entry.id)}" ${entry.id === block.widget ? 'selected' : ''}>${esc(entry.title)}</option>`).join('')}</optgroup>`).join('')}</select>${issueHtml(`${at}.widget`)}</label>`;
      const config = chosen && Object.keys(chosen.configSchema?.properties || {}).length ? `<span class="fme-sub">${esc(K.fieldLabel('config'))}</span>${K.formHtml(chosen.configSchema, block.config, `${at}.config`, opts)}`
        : chosen || !block.widget ? '' : `<label class="fme-f"><span>${esc(K.fieldLabel('config'))}</span><textarea class="code" rows="2" data-path="${at}.config" data-type="json" ${dis}>${esc(JSON.stringify(block.config || {}))}</textarea>${issueHtml(`${at}.config`)}</label>`;
      return !block.widget ? picker : `${picker}${config}<details class="fmk-more"><summary>${esc(L('widget_answer', 'What it is called and saved as'))}</summary>${K.formHtml(info?.fields || {}, block, at, { ...opts, skip: new Set(['description', 'width', 'widget', 'version', 'config']) })}</details>`;
    }


    // ── What the server said ──
    /** Puts every issue not already beside its field next to the nearest thing its path names; the rest go in the banner. */
    function placeIssues(){
      const panel = box.querySelector('.fme-panel'), loose = [];
      for (const issue of issues) {
        if (panel.querySelector(`[data-issue="${CSS.escape(issue.path)}"]`)) continue;
        const parts = issue.path ? issue.path.split('.') : [];
        let host = null;
        for (let n = parts.length; n > 0 && !host; n -= 1) {
          const prefix = parts.slice(0, n).join('.'), field = panel.querySelector(`[data-path="${CSS.escape(prefix)}"],[data-option-target="${CSS.escape(prefix)}"]`);
          if (field) { host = field.closest('.fme-f') || field.parentElement; break; }
          const match = prefix.match(/^steps\.(\d+)\.blocks\.(\d+)$/), row = match && flow.steps[Number(match[1])];
          if (row && row.id === stepId && panel.dataset.about === 'step') host = panel.querySelector(`[data-block-index="${match[2]}"]`) || panel.querySelector(`[data-pick="${CSS.escape(row.blocks[Number(match[2])]?.id || '')}"]`);
        }
        // What is on another step is marked in the strip; what belongs to nothing drawn is said on top.
        if (!host) { if (!/^steps\.\d+/.test(issue.path) || view !== 'edit') loose.push(issue); continue; }
        const note = document.createElement('span');
        note.className = 'fme-issue'; note.setAttribute('role', 'alert'); note.dataset.issue = issue.path; note.textContent = issue.message;
        host.append(note);
      }
      const slot = box.querySelector('[data-banner]');
      slot.innerHTML = loose.length ? `<div class="fme-banner" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><div>${loose.map((issue) => esc(issue.message)).join('<br>')}</div></div>` : '';
    }
    /** `go` (Publish) opens what the first issue names; while somebody is still working it is only marked. */
    function showIssues(error, go){
      issues = issueList(error);
      if (go && issues.length) {
        const first = issues.map((issue) => issue.path.match(/^(steps|outcomes)\.(\d+)(?:\.blocks\.(\d+))?/)).find(Boolean);
        if (first?.[1] === 'steps') { if (view !== 'edit') setView('edit'); const row = flow.steps[Number(first[2])]; aside = ''; if (row) { stepId = row.id; picked = row.blocks[Number(first[3])]?.id || ''; settingsOpen = true; canvas?.select(stepId, picked, { quiet: true }); } }
        else if (first) aside = `outcome:${flow.outcomes[Number(first[2])]?.id}`;
        else if (issues.some((issue) => /^(description|start|icon|color|entry)/.test(issue.path))) aside = 'settings';
      }
      canvas?.refresh(); renderPanel();
      if (go) requestAnimationFrame(() => box.querySelector('.fme-panel .fme-issue')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }));
    }
    function clearIssues(path){ if (!issues.length) return; const before = issues.length; issues = issues.filter((issue) => !(issue.path === path || issue.path.startsWith(`${path}.`))); if (before !== issues.length) box.querySelectorAll(`[data-issue="${CSS.escape(path)}"]`).forEach((node) => node.remove()); }

    // ── Editing ──
    function setPath(path, value){
      const keys = path.split('.');
      let target = flow;
      for (let i = 0; i < keys.length - 1; i += 1) {
        const key = /^\d+$/.test(keys[i]) ? Number(keys[i]) : keys[i];
        if (target[key] === undefined || target[key] === null) target[key] = {};
        target = target[key];
      }
      const last = keys[keys.length - 1];
      if (value === undefined) delete target[last]; else target[last] = value;
    }
    function getPath(path){ return path.split('.').reduce((value, key) => value?.[/^\d+$/.test(key) ? Number(key) : key], flow); }
    function readField(field){
      const type = field.dataset.type;
      if (type === 'bool') return field.checked;
      if (type === 'int') return Math.round(Number(field.value || 0));
      if (type === 'num') return field.value === '' ? undefined : Number(field.value);
      if (type === 'json' || type === 'json-block') { const raw = clean(field.value); if (!raw) return undefined; try { return JSON.parse(raw); } catch { return Symbol.for('invalid'); } }
      if (field.tagName === 'SELECT' && field.value === '' && /\.(auto|template_id|saves_to)$/.test(field.dataset.path)) return undefined;
      // A generated form leaves an emptied optional field out rather than saving "".
      if (field.value === '' && (field.closest('[data-generic]') || field.hasAttribute('data-optional'))) return undefined;
      // [first name] words are saved as their templates ({{contact.first_name}}).
      if (field.hasAttribute('data-words')) return K ? K.templated(field.value, H.values ? [] : [...allKeys(flow)], names()) : field.value;
      return field.value;
    }
    /** Writes one field: a whole-block JSON box keeps the block's id and kind; an `each` with nothing in it is removed. */
    function writeField(path, value){
      const field = el.querySelector(`[data-path="${CSS.escape(path)}"]`);
      if (field?.dataset.type === 'json-block') { const block = getPath(path); for (const key of Object.keys(block)) if (key !== 'id' && key !== 'kind') delete block[key]; Object.assign(block, value && typeof value === 'object' ? value : {}); return; }
      setPath(path, value);
      const each = path.match(/^(steps\.\d+\.blocks\.\d+)\.each\./);
      if (each) K?.tidyEach(getPath(each[1]));
    }


    const addStep = (after) => { const made = { id: uniqueId('step', new Set(flow.steps.map((row) => row.id))), title: L('new_step', 'New step'), blocks: [], next: null }; flow.steps.splice(stepIndex(after) + 1 || flow.steps.length, 0, made); return made; };
    const addOutcome = () => outcomeOf(graph().addOutcome(L('new_outcome', 'New outcome')));
    /** A destination picked from a select; "+ A new step/outcome" makes one first. Returns { step } or { outcome } or {}. */
    function pickTarget(value, fromStep){
      if (value === 'new-step') { const step = addStep(fromStep); return { step: step.id }; }
      if (value === 'new-outcome') { const outcome = addOutcome(); return { outcome: outcome.id }; }
      if (value.startsWith('step:')) return { step: value.slice(5) };
      if (value.startsWith('outcome:')) return { outcome: value.slice(8) };
      return {};
    }

    const move = (list, index, by) => { const to = index + by; if (to < 0 || to >= list.length) return; const [item] = list.splice(index, 1); list.splice(to, 0, item); };

    function onInput(event){
      if (!readOnly && event.target.matches?.('[data-style-param][data-type="num"]') && K) { K.applyStyleField(flow, styles, event.target); return changed('style'); }
      const field = event.target.closest('[data-path]');
      if (!field || readOnly || field.matches('select') || field.type === 'checkbox') return;
      const path = field.dataset.path, value = readField(field);
      if (value === Symbol.for('invalid')) { field.setCustomValidity(L('bad_json', 'This is not valid JSON.')); return; }
      field.setCustomValidity?.('');
      const before = getPath(path);
      writeField(path, value);
      // A text's or email's copy is also what the person sees, until the preview is written separately.
      if (field.hasAttribute('data-copy')) { const blockPath = path.replace(/\.input\.[^.]+$/, ''); const block = getPath(blockPath); if (block?.kind === 'action' && (!block.preview || block.preview === before)) { block.preview = value; const preview = box.querySelector(`[data-path="${CSS.escape(`${blockPath}.preview`)}"]`); if (preview) preview.value = words(value); } }
      clearIssues(path);
      changed(path);
      if (/^outcomes\./.test(path)) map?.refresh();
    }
    function onChange(event){
      const field = event.target;
      if (readOnly) return;
      if (K && field.closest?.('[data-style-form]')) {
        if (field.matches('[data-style-param][data-type="num"]')) return;
        if (K.applyStyleField(flow, styles, field)) { changed(); renderPanel(); return; }
      }
      if (field.dataset.whenPart) {
        const row = field.closest('[data-when]'), block = getPath(row.dataset.when), at = (part) => row.querySelector(`[data-when-part="${part}"]`)?.value;
        const key = at('key'), answer = answerList().find((entry) => entry.key === key), fresh = field.dataset.whenPart === 'key';
        if (!key) delete block.when; else block.when = root.FMWorkflowGraph.conditionsOf({ key, op: fresh ? answer?.options.length ? 'equals' : 'is_present' : at('op'), value: fresh ? answer?.options[0]?.value || '' : at('value') ?? answer?.options[0]?.value ?? '' });
        clearIssues(`${row.dataset.when}.when`); moreOpen = true; changed(); renderPanel(); return;
      }
      if (field.dataset.exit) {
        const made = pickTarget(field.value, stepId);
        graph().connect(stepId, field.dataset.exit, made.step ? { step: made.step } : { end: true });
        clearIssues(`steps.${stepIndex(stepId)}.next`); changed(); renderPanel(); return;
      }
      if (field.dataset.optionTarget) {
        const at = field.dataset.optionTarget, from = flow.steps[Number(at.split('.')[1])]?.id;
        const option = getPath(at), chosen = pickTarget(field.value, from);
        if (field.hasAttribute('data-outcome-only')) option.outcome = chosen.outcome || '';
        else { delete option.to; delete option.outcome; if (chosen.step) option.to = chosen.step; if (chosen.outcome) option.outcome = chosen.outcome; }
        clearIssues(at); changed(); renderPanel(); return;
      }
      if (field.dataset.savesTo) {
        const block = getPath(field.dataset.savesTo);
        if (field.value === 'custom') block.saves_to = block.saves_to && !SAVES_TO.includes(block.saves_to) ? block.saves_to : `project.cf.${slug(block.key, 'answer')}`;
        else if (field.value) block.saves_to = field.value; else delete block.saves_to;
        clearIssues(`${field.dataset.savesTo}.saves_to`); changed(); renderPanel(); return;
      }
      const path = field.dataset.path;
      if (!path) return;
      if (field.matches('select') || field.type === 'checkbox' || field.type === 'color') {
        const value = readField(field);
        writeField(path, value === '' && /\.(auto)$/.test(path) ? undefined : value);
        if (field.hasAttribute('data-widget-pick')) {
          // Another widget starts from its own settings and version.
          const owner = getPath(path.replace(/\.widget$/, ''));
          owner.config = {}; owner.version = widgets?.find((entry) => entry.id === value)?.version || '1';
        }
        if (field.hasAttribute('data-action-pick')) {
          // A different action keeps only the input it understands; a text or an email starts with its usual recipient.
          const owner = getPath(path.replace(/\.automation$/, ''));
          const schema = actions.find((action) => action.id === value)?.input_schema?.properties || {};
          const input = Object.fromEntries(Object.entries(owner.input || {}).filter(([key]) => key in schema));
          if (value === 'communications.sendSms.v1') input.to ||= '{{project.contacts.0.phone}}';
          if (value === 'communications.sendEmail.v1') input.to ||= '{{project.contacts.0.email}}';
          owner.input = input;
          if (owner.kind === 'action' && (!owner.label || actions.some((action) => action.title === owner.label))) owner.label = actions.find((action) => action.id === value)?.title || owner.label;
        }
        if (path === 'entry.new_menu.enabled' && value && !flow.entry.new_menu.label) Object.assign(flow.entry.new_menu, { label: flow.name, icon: flow.entry.new_menu.icon || flow.icon, role_ids: flow.entry.new_menu.role_ids || [], sort_order: flow.entry.new_menu.sort_order || 0 });
        clearIssues(path);
        changed(); renderPanel(); return;
      }
    }


    /** The kinds that may go on a step, by family, as the frame's menu. */
    function addMenu(anchor, id, add){
      if (H.palette) return void EF.menu(anchor, H.palette(stepOf(id)).filter((group) => group.length).flatMap((group, at) => [...(at ? ['-'] : []), ...group.map((entry) => ({ label: entry.label, icon: entry.icon, disabled: entry.disabled, run: () => add(entry.kind) }))]));
      const row = stepOf(id), groups = K ? K.palette(kinds, flow, row) : [], known = groups.flatMap((group) => group.kinds.map((info) => info.kind));
      const list = known.length ? groups : [{ kinds: BLOCK_KINDS.map((kind) => ({ kind })) }], extra = [{ label: L('block_heading', 'Heading'), icon: 'fa-heading', run: () => add('heading') }, { label: L('block_picture', 'Picture'), icon: 'fa-image', run: () => add('image') }];
      EF.menu(anchor, list.flatMap((group, at) => [...(at ? ['-'] : []), ...group.kinds.map((info) => ({ label: nameOf(info.kind), icon: BLOCK_ICONS[info.kind] || K?.icon(info.kind), run: () => add(info.kind) })), ...(at ? [] : extra)]));
    }
    /** A widget line is nothing until it is said which widget: picked from the list, then added (`widget:<id>`). */
    function chooseFirst(kind, anchor, add){
      if (kind !== 'widget' || !anchor || !K) return false;
      void K.widgetCatalog().then((list) => { widgets = list; if (alive) root.FirstMateWorkflowCanvas.widgetPicker(anchor, { list, onPick: (entry) => add(`widget:${entry.id}`) }); });
      return true;
    }
    /** A line of a kind on a step. A heading and a picture are words shown their own way (the contract's `say`). */
    function addBlock(id, asked, at){
      const which = /^widget:/.test(asked) ? asked.slice(7) : '', kind = which ? 'widget' : asked;
      const row = stepOf(id), as = kind === 'heading' || kind === 'image' ? 'say' : kind;
      const added = H.newBlock?.(kind, row, flow, { uniqueId, ids: allBlockIds(row), keys: allKeys(flow) }) || newBlock(as, row, flow) || K?.newBlock(kindInfo(as) || { kind: as, fields: {} }, row, flow) || { id: `${as}_${row.blocks.length + 1}`, kind: as, label: '' };
      if (added.kind === 'outcome' && !added.outcome) added.outcome = addOutcome().id;
      row.blocks.splice(at ?? row.blocks.length, 0, added);
      if (kind === 'heading' && added.kind === 'say') { added.heading = L('new_heading', 'New heading'); }
      if (kind === 'image') { fresh.add(added.id); void pickPicture(added.id); }
      if (added.kind === 'ask') added.label = ''; if (added.kind === 'choice') added.label = '';
      if (which && added.kind === 'widget') Object.assign(added, { widget: which, version: widgets?.find((entry) => entry.id === which)?.version || '1', config: {} });
      changed();
      return added.id;
    }

    function onClick(event){
      const target = event.target;
      if (!flow || !box.contains(target)) return;
      const at = target.closest('button'); if (!at || at.disabled) return;
      if (at.hasAttribute('data-panel-close')) return closePanel();
      if (readOnly) return;
      if (at.hasAttribute('data-picture')) { void pickPicture(picked); return; }
      if (at.hasAttribute('data-picture-remove')) { const now = stepOf(stepId).blocks.find((block) => block.id === picked); if (now) { delete now.image; changed(); renderPanel(); } return; }
      if (at.dataset.insertInto) return insertMenu(at);
      if (at.hasAttribute('data-icon-pick')) return pickIcon();
      if (at.hasAttribute('data-branch')) { const id = stepId; setView('map'); map?.select(id); return; }
      if (at.hasAttribute('data-step-remove')) { graph().removeStep(stepId); if (!stepOf(stepId)) stepId = flow.steps[0].id; picked = ''; changed(); canvas?.select(stepId, '', { quiet: true }); renderPanel(); return; }
      if (at.dataset.effectAdd !== undefined) { flow.outcomes[Number(at.dataset.effectAdd)].effects.push({ automation: '', input: {}, explainer: '' }); changed(); renderPanel(); return; }
      if (at.dataset.effectRemove !== undefined) { flow.outcomes[Number(at.closest('[data-outcome]').dataset.outcome)].effects.splice(Number(at.dataset.effectRemove), 1); changed(); renderPanel(); return; }
      const blockEl = at.closest('[data-block-index]'), row = blockEl && stepOf(blockEl.dataset.step), b = blockEl ? Number(blockEl.dataset.blockIndex) : -1, block = row?.blocks[b];
      if (!block) return;
      if (at.dataset.blockMove) move(row.blocks, b, Number(at.dataset.blockMove));
      else if (at.hasAttribute('data-block-remove')) { row.blocks.splice(b, 1); picked = ''; }
      else if (at.hasAttribute('data-option-add')) { const ids = new Set(block.options.map((option) => option.id)), n = block.options.length + 1; block.options.push({ id: uniqueId('option', ids), label: L('option_n', 'Option {n}', { n }) }); }
      else if (at.dataset.optionRemove !== undefined) block.options.splice(Number(at.dataset.optionRemove), 1);
      else if (at.hasAttribute('data-button-add')) block.buttons.push({ kind: 'close', label: '', target: '' });
      else if (at.dataset.buttonRemove !== undefined) { const [gone] = block.buttons.splice(Number(at.dataset.buttonRemove), 1); if (block.auto === gone.kind && !block.buttons.some((entry) => entry.kind === gone.kind)) delete block.auto; }
      else return;
      issues = []; changed(); renderPanel();
    }
    function onKey(event){
      if (!flow || !alive || !box.isConnected || event.defaultPrevented) return;
      const inside = box.contains(event.target) || event.target === document.body, writing = event.target.closest?.('input,textarea,select,[contenteditable=true]');
      const meta = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
      if (!inside) return;
      if (meta && key === 's' && !readOnly) { event.preventDefault(); void saver.flush(); return; }
      if (meta && !writing && !readOnly && (key === 'z' || key === 'y')) { event.preventDefault(); if (key === 'y' || event.shiftKey) redo(); else undo(); return; }
      if (key === 'escape' && box.contains(event.target) && (aside || settingsOpen)) { event.preventDefault(); event.stopPropagation(); closePanel(); }
    }

    box.addEventListener('input', onInput);
    box.addEventListener('change', onChange);
    box.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    /** The assistant (or another window) saved this workflow: its version comes in. */
    const onElsewhere = (event) => { if (event.detail?.flow_id === flowId && flowId && event.detail.by !== el) void handle.refresh(); };
    root.addEventListener('fm:flows:changed', onElsewhere);
    const loaded = load();
    const handle = {
      loaded,
      get definition(){ return clone(flow); },
      get flowId(){ return flowId; },
      get view(){ return view; },
      get state(){ return state().id; },
      setView,
      undo, redo,
      /** Someone else's version of the whole (the assistant's, a panel's): one step to undo. */
      take: (definition) => { if (flow) take(definition); },
      /** A host's panel, by its id. */
      openPanel: (id) => { if (flow) { aside = ''; showAside(`panel:${id}`); } },
      get stepId(){ return stepId; },
      select(id){ if (!stepOf(id)) return; stepId = id; picked = ''; canvas?.select(id, '', { quiet: true }); map?.select(id); renderPanel(); },
      /** The name, the state and the buttons, when the host's have changed. */
      draw: () => head?.draw?.(),
      /** What is selected, for the assistant: the step, and the block on it (the same words the document editors use). */
      selected(){
        if (!flow) return {};
        const row = stepOf(stepId), block = row?.blocks.find((entry) => entry.id === picked), outcome = aside.startsWith('outcome:') ? outcomeOf(aside.slice(8)) : null, short = (value) => clean(value).slice(0, 80);
        return { page_id: stepId, page_title: short(row?.title), ...(outcome ? { selected_id: outcome.id, selected_kind: 'outcome', selected_name: short(outcome.label) } : block ? { selected_id: block.id, selected_kind: block.kind, selected_name: short(summaryLine(block)) } : {}) };
      },
      /** The newest saved version, when somebody else (the assistant) made it. */
      async refresh(){ if (!flowId || !flow) return; if (saver.dirty) await saver.flush(); if (saver.dirty) return; const found = await readLatest().catch(() => null); if (!found || !alive || Number(found.latest_version) === version) return; adopt(found); take(found.definition); },
      /** Whether leaving now would lose something: what is only waiting its turn is saved on the way out. */
      dirty: () => !!saver && keeps() && saver.dirty && ['error', 'conflict', 'retrying'].includes(saver.state),
      save, publish: () => save({ publish: true }),
      flush: () => saver ? saver.flush() : Promise.resolve(),
      destroy(){
        if (!alive) return Promise.resolve();
        // A setup's draft is published by its own Continue, from what onChange gave it: a last save would land on top of that.
        if (options.autosaveDraft && saver?.dirty) void saver.settle(false);
        root.removeEventListener('fm:flows:changed', onElsewhere);
        const rest = saver?.destroy();
        alive = false; watch?.disconnect(); map?.destroy(); player?.destroy?.(); canvas?.destroy();
        document.removeEventListener('keydown', onKey);
        (options.toolbarHost || box).querySelector?.('.fme-toolbar')?.remove();
        head?.destroy(); listeners.clear(); el.innerHTML = '';
        return Promise.resolve(rest).then(() => { if (flowId && version !== published) root.dispatchEvent(new CustomEvent('fm:flows:changed', { detail: { flow_id: flowId, by: el } })); });
      }
    };
    return handle;
  }

  // ── Where it opens ──────────────────────────────────────────────────────────

  /** The editor in a page, with the shared assistant beside it where this kind of editor has one (`editor_kind`). */
  function workspace(host, options = {}){
    let editor = null, inner = null, closed = false;
    const ready = ensureFrame().then((EF) => EF.workspace(host, {
      orgId: orgId(), kind: 'staff_workflow', tab: options.tab, back: options.back, subject: { flow_id: clean(options.flowId) },
      widget: { id: 'flow', label: () => editor?.definition?.name || L('flow_editor', 'Workflow'), mount(el, frame){ editor = mount(el, { ...options, frame }); return { refresh: () => editor.refresh(), destroy: () => editor.destroy() }; } },
      context: () => ({ surface: 'flow_editor', flow_id: editor?.flowId || '', ...(editor?.selected() || {}) }),
      onReply: () => editor?.refresh()
    })).then((handle) => { inner = handle; if (closed) handle.close(); return handle; });
    return { ready, get editor(){ return editor; }, async close(){ closed = true; await editor?.destroy(); inner?.close(); } };
  }

  /** The workspace in a window over the page. What changed is saved before it goes. */
  function open(flowId, options = {}){
    ensureStyles();
    const layer = document.createElement('div');
    layer.className = 'fm-flow-editor-modal fme-window';
    layer.innerHTML = `<div role="dialog" aria-modal="true" aria-label="${esc(options.label || L('flow_editor', 'Workflow'))}" style="padding:10px 14px 14px"></div>`;
    document.body.append(layer);
    if (!calm()) layer.animate?.([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE });
    let gone = false, handle = null, space = null;
    const remove = () => {
      if (gone) return;
      gone = true; document.removeEventListener('keydown', escape);
      Promise.resolve(space.close()).finally(() => options.onClose?.());
      const out = () => layer.remove();
      if (calm() || !layer.animate) out(); else layer.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(14px)' }], { duration: 180, easing: 'ease-in', fill: 'forwards' }).finished.then(out, out);
    };
    /** What cannot be saved yet is not lost without a word. */
    const close = async (force = false) => {
      const editor = space.editor;
      if (!force && editor?.dirty()) {
        await editor.flush();
        if (space.editor?.dirty()) {
          const EF = await ensureFrame(), anchor = layer.querySelector('[data-editor-back]') || layer.querySelector('.efr-state') || layer;
          EF.menu(anchor, [{ label: L('keep_editing', 'Keep editing'), icon: 'fa-pen', run: () => {} }, { label: L('leave_unsaved', 'Leave without the last change'), icon: 'fa-right-from-bracket', run: () => void close(true) }]);
          return;
        }
      }
      if (handle?.close) handle.close('close'); else remove();
    };
    const escape = (event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); void close(); } };
    space = workspace(layer.firstElementChild, { ...options, flowId, back: { label: L('close', 'Close'), run: () => void close() } });
    handle = root.Portal?.modals?.register?.(layer, { id: `flow-editor-${flowId || 'new'}`, closeOnBackdrop: false, onClose: remove });
    if (!handle) document.addEventListener('keydown', escape);
    return { close, modal: layer, ready: space.ready, get editor(){ return space.editor; } };
  }

  /**
   * One call script in a window over the page: the editor Communications and Templates open it in (documents/studio.js,
   * embed `scriptId`), with its own way back. Null where the page has no apps runtime to bring it.
   */
  function openCallScript(scriptId, options = {}){
    const apps = root.FirstMateEmbeddableApps;
    if (typeof apps?.prepare !== 'function') return null;
    ensureStyles();
    const layer = document.createElement('div');
    layer.className = 'fme-window'; layer.dataset.callScript = scriptId;
    layer.innerHTML = `<div role="dialog" aria-modal="true" aria-label="${esc(options.label || L('call_script', 'Call script'))}" style="position:relative"><div class="fme-loading"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i></div></div>`;
    document.body.append(layer);
    if (!calm()) layer.animate?.([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: EASE });
    let app = null, gone = false, handle = null;
    const remove = () => {
      if (gone) return;
      gone = true;
      const out = () => { app?.destroy?.(); layer.remove(); if (options.flowId) root.FirstMateFlows?.reloadFlow?.(options.flowId); root.dispatchEvent(new CustomEvent('fm:flows:changed', { detail: { flow_id: options.flowId || scriptId } })); options.onClose?.(); };
      if (calm() || !layer.animate) out(); else layer.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(14px)' }], { duration: 180, easing: 'ease-in', fill: 'forwards' }).finished.then(out, out);
    };
    const close = () => { if (handle?.close) handle.close('close'); else remove(); };
    handle = root.Portal?.modals?.register?.(layer, { id: `call-script-${scriptId}`, closeOnBackdrop: false, onClose: remove }) || null;
    const ready = Promise.resolve(apps.prepare('documents.studio')).then((found) => {
      if (gone) return;
      if (typeof found?.mount !== 'function') throw new Error(L('load_failed', 'This workflow could not be loaded.'));
      const host = layer.firstElementChild; host.innerHTML = '';
      app = found.mount({ root: host, panelRoot: host, roots: { main: host }, orgId: orgId(), instanceId: `call-script-${scriptId}`, params: { embed: { collection: 'call_script', scriptId, onEditing: (on) => { if (!on) close(); } } } }) || null;
    }).catch((error) => { if (!gone) { toast(clean(error?.message), 'error'); close(); } });
    return { close, modal: layer, ready };
  }

  /**
   * Opens the editor a flow has: a call compiled from a call script opens that script (its flow is only what plays), and
   * every other flow opens here. Publishing redraws the flow wherever it is on the page, at its step.
   */
  async function edit(flowId, options = {}){
    let definition = null;
    try { definition = (await api(`/flows/${encodeURIComponent(flowId)}${options.readOnly ? '' : '?latest=1'}`)).flow?.definition || null; } catch { definition = null; }
    const from = definition?.metadata?.call_script_workflow, script = clean(from?.id ?? from);
    if (script && !options.readOnly) { const opened = openCallScript(script, { ...options, flowId }); if (opened) return Object.assign(opened, { which: 'call_script' }); }
    return Object.assign(open(flowId, options), { which: 'flow' });
  }

  // `blankFlow` is what New flow starts from (the CRM's button, edit mode): a workflow comes in the default presentation.
  // testDraft: mount({ testDraft: true }) saves into the person's test draft (the assistant's large view checks this).
  root.FirstMateFlowEditor = { mount, workspace, open, edit, openCallScript, blankFlow: newFlow, library, ensureKit, testDraft: true };
})();

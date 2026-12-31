/* libraries/automation-editor/automation-editor.js
 * The automation editor (docs/architecture/automation-editor.md): make or change ONE automation, with the agent on by
 * default. It is the agentic flow `automation_edit` (config library `flow_template/automation_edit`) played by the one flow
 * player (libraries/flows/agentic.js) with its host widget `automation`: beside the conversation when the editor's own box is
 * 720px or wider, in the conversation (`inChat`) when narrower, switching as the box changes. Without the assistant or without the flow, the same form is drawn
 * alone, sized to it. Someone who may only look gets it read only, with the agent to explain it.
 *
 *   FirstMateAutomationEditor.open({ organizationId, branchId?, target, entry?, readOnly?, agent?, style?, onSaved?, onClose? })
 *   (readOnly is not read: whether the person may change it is what the server's reads say.)
 *     -> { el, close() }          // a window over the page; a bottom tray when the overlay is narrow (container query)
 *   FirstMateAutomationEditor.mount(el, sameOptions) -> { destroy(), refresh() }   // in place, for embedding
 *
 *   target: { scope_template_id, stage_id, phase? }   a new automation on a stage ('*' = every stage)
 *         | { new_leads: true }                      a new automation when a new lead arrives
 *         | { ref }                                  an automations inventory entry (A-7K3Q)
 *   entry:  the row the host already has (the CRM map's automation_list item, or an inventory entry), drawn at once and
 *           used read-only when the inventory cannot be read.
 *   style:  CSS custom properties the host wants (`--ae-accent`, `--ae-surface`, `--ae-text`, `--ae-radius`, ...); the rest
 *           inherits from the page (`--fm-*`, the font).
 *   onSaved({ ref, template_id, stage_id, pushed, updated })
 *
 * It stores nothing of its own. What it makes is a CRM automation (crm/automations.js: a work item with a `sequence` beside
 * the stage's own work) or a new-lead rule, saved through the routes the Automations app saves with: the scope
 * template save (asking first whether to push to the leads already in the pipeline, default No, with the preview from
 * `GET …/templates/:id/instances`), the organization rules, and the inventory's PATCH for the title, description and switch
 * of any other kind. Presets are the flow's data (`agent.widgets[automation].config.presets`). The agent fills the form
 * with `automation_editor_fill` (automations/editor.ts); the person saves.
 */
(function(){
  'use strict';
  const root = window;
  if (root.FirstMateAutomationEditor) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const FLOW_ID = 'automation_edit', WIDGET = 'automation', DRAFT_RENDER = 'automation_draft';
  const FLOWS_VERSION = '20261215-ae16', CRM_VERSION = '20261215-ae1', MARKS_VERSION = '20261215-rows2';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const clone = (v) => v == null ? v : JSON.parse(JSON.stringify(v));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const fill = (message, values) => values ? String(message).replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match)) : message;
  const L = (key, fallback, values) => fill(root.PlatformLanguage?.text?.('crm', key, fallback, values) ?? fallback, values);
  const term = (key, fallback) => text(root.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const lower = (v) => text(v).toLowerCase();
  const words = { lead: () => lower(term('crm.lead', 'lead')), leads: () => lower(term('crm.leads', 'leads')), stage: () => lower(term('work.stage', 'stage')), stages: () => lower(term('work.stages', 'stages')), pipeline: () => lower(term('crm.pipeline', 'pipeline')) };
  const shortId = () => Math.random().toString(36).slice(2, 10);
  const enc = encodeURIComponent;
  const v1 = (path) => `${location.origin}/v1/${path}`;
  const api = () => root.PlatformAPI;
  const UNITS = ['minutes', 'hours', 'days', 'weeks'];
  const ACTION_TYPES = ['text', 'email', 'call_list', 'todo'];

  // ---- Loading what it builds on, once ---------------------------------------------------------------------------
  const loading = new Map();
  function need(path, ready, version){
    if (ready()) return Promise.resolve();
    if (!loading.has(path)) loading.set(path, new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = SCRIPT_SRC ? new URL(`../${path}?v=${version}`, SCRIPT_SRC).href : `/libraries/${path}?v=${version}`;
      tag.onload = () => ready() ? resolve() : reject(new Error(L('ae_load_failed', 'The automation editor could not be loaded.')));
      tag.onerror = () => { tag.remove(); loading.delete(path); reject(new Error(L('ae_load_failed', 'The automation editor could not be loaded.'))); };
      document.head.appendChild(tag);
    }));
    return loading.get(path);
  }
  const needModel = () => need('apps/crm/automations.js', () => !!root.FirstMateCrmAutomations?.model, CRM_VERSION).then(() => root.FirstMateCrmAutomations.model);
  const needMarks = () => need('automation-marks/marks.js', () => !!root.FirstMateAutomationMarks, MARKS_VERSION).then(() => { root.FirstMateAutomationMarks.ensureStyles?.(); return root.FirstMateAutomationMarks; });
  const needPlayer = () => need('flows/agentic.js', () => !!root.FirstMateAgenticFlow?.open, FLOWS_VERSION).then(() => root.FirstMateAgenticFlow);

  // ---- What a new automation's form starts from, kept per organization for this page: the pipelines, the presets and
  // the new-lead rules. A new automation draws from it at once and reads it again behind (fast open, one after another).
  const DATA = new Map();
  const dataKey = (orgId, branchId) => `${orgId}:${branchId || 'default'}`;
  const readTemplates = (orgId, branchId) => root.PlatformAPI.scopes.list(orgId, branchId, { includeDisabled: true }).then((answer) => arr(answer?.templates));
  const readPresets = (orgId) => root.PlatformAPI.request(v1(`flows/organizations/${enc(orgId)}/flows/${FLOW_ID}`)).then((answer) => {
    const ref = arr(obj(obj(answer?.flow?.definition).agent).widgets).find((widget) => widget.id === WIDGET);
    const presets = obj(obj(ref?.config).presets);
    return { triggers: arr(presets.triggers).filter((p) => text(p.id) && text(p.label)), automations: arr(presets.automations).filter((p) => text(p.id) && text(p.title)) };
  }, () => ({ triggers: [], automations: [] }));
  const readRules = (orgId, branchId) => root.PlatformAPI.request(v1(`work/organizations/${enc(orgId)}/branches/${enc(branchId)}/automation-rules`)).then((rules) => ({ rules: arr(rules?.rules), revision: Number(rules?.revision || 0) }));
  function keep(orgId, branchId, part){ const key = dataKey(orgId, branchId); DATA.set(key, { ...(DATA.get(key) || {}), ...part }); }
  /**
   * Gets the editor ready to open at once (a host calls it when its edit mode turns on): its scripts, the flow player and
   * the flow, the pipelines and the presets. Safe to call again; nothing is drawn.
   */
  function preload(orgId, branchId = 'default'){
    orgId = text(orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    if (!orgId || !root.PlatformAPI?.request) return Promise.resolve();
    return Promise.all([
      needModel().catch(() => null), needMarks().catch(() => null),
      needPlayer().then((Flow) => Flow?.preload?.(orgId, FLOW_ID)).catch(() => null),
      readTemplates(orgId, branchId).then((templates) => keep(orgId, branchId, { templates })).catch(() => null),
      readPresets(orgId).then((presets) => keep(orgId, branchId, { presets }))
    ]).then(() => undefined);
  }

  // ---- Pure parts (exported as `model` for tests) ----------------------------------------------------------------
  const blankAction = (type = 'text') => ({ type, text: '', subject: '', title: '', list_title: '', list_key: '' });
  const blankStep = (wait = 0) => ({ id: '', wait: { value: wait, unit: 'days' }, conditions: null, actions: [blankAction()], saved: [] });
  const blankForm = (allStages) => ({ id: shortId(), title: '', description: '', enabled: true, all_stages: !!allStages, stop_on_reply: false, steps: [blankStep(0)] });

  /** A draft (the agent's, or a preset) onto the form: what it says replaces the form; the form's own id and kept actions stay. */
  function applyDraft(form, draft, where){
    const d = obj(draft);
    const next = clone(form);
    if ('title' in d) next.title = text(d.title);
    if ('description' in d) next.description = text(d.description);
    if (where !== 'new_leads') { next.all_stages = d.all_stages === true; next.stop_on_reply = d.stop_on_reply === true; }
    const steps = arr(d.steps).filter((step) => arr(obj(step).actions).length);
    if (steps.length) {
      next.steps = (where === 'new_leads' ? steps.slice(0, 1) : steps).map((step, index) => {
        const wait = obj(step.wait), unit = UNITS.includes(text(wait.unit)) ? text(wait.unit) : 'days';
        const value = where === 'new_leads' ? 0 : Math.max(0, Math.round(Number(wait.value || 0)));
        return { id: text(arr(form.steps)[index]?.id), wait: { value, unit }, conditions: obj(step.conditions).rules || obj(step.conditions).match ? clone(step.conditions) : null,
          actions: arr(step.actions).filter((a) => ACTION_TYPES.includes(text(obj(a).type))).map((a) => ({ ...blankAction(text(a.type)), text: text(a.text), subject: text(a.subject), title: text(a.title), list_title: text(a.list_title) })), saved: [] };
      });
    }
    // The trigger: entering runs the first step at once; after a wait needs one.
    const trigger = text(d.trigger);
    if (trigger === 'enter' && next.steps[0]) next.steps[0].wait = { value: 0, unit: next.steps[0].wait.unit };
    if (trigger === 'wait' && next.steps[0] && !Number(next.steps[0].wait.value)) next.steps[0].wait = { value: 1, unit: 'days' };
    return next;
  }
  /** What the form is now, as the pipeline's rows read it: for the marks and the plain English. */
  function rowOf(form, where){
    const first = arr(form.steps)[0] || { actions: [] };
    const action = arr(first.actions)[0] || {};
    const topic = action.type === 'todo' ? 'tasks' : 'messages';
    const then = arr(form.steps).flatMap((step) => arr(step.actions).map((a) => a.type === 'call_list' ? 'call list' : a.type === 'email' ? 'email' : a.type === 'todo' ? 'to-do' : 'text'));
    const trigger = where === 'new_leads' ? { kind: 'event', event: 'lead.received' } : Number(first.wait?.value) ? { kind: 'timer' } : { kind: 'sequence' };
    return { phase: Number(first.wait?.value) ? 'during' : 'enter', trigger, topic, then };
  }
  /** Problems that stop a save, in words; '' when there are none. */
  function problemOf(form, where, stageId){
    if (!text(form.title)) return L('ae_need_name', 'Give it a name.');
    for (const step of arr(form.steps)) {
      if (!arr(step.actions).length) return L('ae_need_action', 'Every step needs something to do.');
      for (const action of arr(step.actions)) {
        if (action.type === 'text' && !text(action.text)) return L('ae_need_text', 'Write the text message.');
        if (action.type === 'email' && (!text(action.subject) || !text(action.text))) return L('ae_need_email', 'Write the email’s subject and message.');
        if (action.type === 'call_list' && !text(action.list_title) && !text(action.list_key)) return L('ae_need_list', 'Name the call list.');
        if (action.type === 'todo' && !text(action.title)) return L('ae_need_todo', 'Say what the to-do is.');
      }
    }
    if (where !== 'new_leads' && !form.all_stages && !text(stageId)) return L('ae_need_stage', 'Choose a {stage}.', { stage: words.stage() });
    return '';
  }
  /** The template definition with the automation's description on every copy of its work item. */
  function withDescription(model, definition, form){
    const next = clone(definition);
    const visit = (nodes) => arr(nodes).forEach((node) => {
      if (text(obj(obj(node.metadata).crm_automation).id) === form.id) { if (text(form.description)) node.description = text(form.description); else delete node.description; }
      visit(node.children);
    });
    visit(obj(next.work_plan).root_nodes);
    return next;
  }
  /** The work item and its stage, by the inventory's node id. */
  function findNode(model, definition, nodeId){
    for (const stage of model.stagesOf(definition)) for (const child of arr(stage.children)) if (text(child.id) === nodeId) return { node: child, stage };
    return null;
  }
  /** What a push to the open leads would change, in words, from the instances preview. */
  function pushPreview(preview){
    const open = Number(preview?.open_instances || 0), waiting = Number(preview?.needing_update || 0);
    const titles = arr(preview?.instances).map((entry) => text(entry.title)).filter(Boolean);
    return { open, waiting, titles: titles.slice(0, 5), more: Math.max(0, titles.length - 5) };
  }

  // ---- Styles ------------------------------------------------------------------------------------------------------
  const STYLES = `
.fmae{--ae-accent-c:var(--ae-accent,var(--fm-accent,var(--fm-primary,#2563eb)));--ae-surface-c:var(--ae-surface,var(--fm-surface,#fff));--ae-text-c:var(--ae-text,var(--fm-text,#101828));--ae-muted-c:var(--ae-muted,var(--fm-text-3,#667085));--ae-line-c:var(--ae-line,var(--fm-border,#e4e7ec));--ae-soft-c:var(--ae-soft,var(--fm-surface-2,#f8fafc));--ae-radius-c:var(--ae-radius,12px);
  font:inherit;color:var(--ae-text-c);display:flex;flex-direction:column;gap:12px;min-width:0;container:fmae/inline-size}
.fmae *{box-sizing:border-box}
.fmae-where{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:13px;color:var(--ae-muted-c)}
.fmae .fmae-where select{width:auto;max-width:100%;padding:5px 8px}
.fmae-summary{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--ae-line-c);border-radius:var(--ae-radius-c);background:var(--ae-soft-c)}
.fmae-summary .fam-marks{margin-top:2px}
.fmae-summary-text{display:flex;flex-direction:column;gap:3px;font-size:13px;line-height:1.4;min-width:0}
.fmae-summary-text strong{font-size:14px}
.fmae-summary-text p{margin:0}
.fmae-chips{display:flex;flex-wrap:wrap;gap:6px}
.fmae-chips-label{font-size:12px;font-weight:700;color:var(--ae-muted-c);margin:0 0 4px}
.fmae-chip{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--ae-line-c);border-radius:999px;font-size:12.5px;background:var(--ae-surface-c);color:var(--ae-text-c)}
.fmae-chip:hover,.fmae-chip:focus-visible{border-color:var(--ae-accent-c);outline:none}
.fmae-chip[aria-pressed="true"]{border-color:var(--ae-accent-c);background:color-mix(in srgb,var(--ae-accent-c) 10%,var(--ae-surface-c));color:var(--ae-accent-c)}
.fmae-field{display:flex;flex-direction:column;gap:4px;font-size:12px;font-weight:600;color:var(--ae-muted-c)}
.fmae input[type=text],.fmae input[type=number],.fmae textarea,.fmae select{font:inherit;font-size:13.5px;color:var(--ae-text-c);background:var(--ae-surface-c);border:1px solid var(--ae-line-c);border-radius:8px;padding:7px 9px;width:100%}
.fmae input[type=number]{width:72px}
.fmae textarea{resize:vertical;min-height:62px}
.fmae input:focus,.fmae textarea:focus,.fmae select:focus{outline:2px solid color-mix(in srgb,var(--ae-accent-c) 35%,transparent);border-color:var(--ae-accent-c)}
.fmae-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.fmae-step{border:1px solid var(--ae-line-c);border-radius:var(--ae-radius-c);padding:10px;display:flex;flex-direction:column;gap:8px;background:var(--ae-surface-c)}
.fmae-step-when{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:13px;font-weight:600}
.fmae .fmae-step-when select{width:auto}
.fmae-step-when .fmae-grow{flex:1}
.fmae-action{display:flex;flex-direction:column;gap:6px}
.fmae-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.fmae-btn{all:unset;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 12px;border-radius:8px;font-size:13px;font-weight:600;border:1px solid var(--ae-line-c);background:var(--ae-surface-c);color:var(--ae-text-c)}
.fmae-btn:focus-visible{outline:2px solid var(--ae-accent-c)}
.fmae-btn.is-primary{background:var(--ae-accent-c);border-color:var(--ae-accent-c);color:#fff}
.fmae-btn.is-small{padding:4px 8px;font-size:12px}
.fmae-btn.is-ghost{border-color:transparent;background:transparent;color:var(--ae-muted-c)}
.fmae-btn[disabled]{opacity:.55;cursor:default}
.fmae-check{display:inline-flex;align-items:center;gap:8px;font-size:13px}
.fmae-note{font-size:12px;color:var(--ae-muted-c);line-height:1.45;margin:0}
.fmae-error{font-size:12.5px;color:#b42318}
.fmae-foot{display:flex;gap:8px;align-items:center;justify-content:flex-end;flex-wrap:wrap}
.fmae-foot .fmae-grow{flex:1}
.fmae-ask{border:1px solid color-mix(in srgb,var(--ae-accent-c) 40%,var(--ae-line-c));border-radius:var(--ae-radius-c);padding:12px;display:flex;flex-direction:column;gap:8px;background:color-mix(in srgb,var(--ae-accent-c) 5%,var(--ae-surface-c))}
.fmae-ask h4{margin:0;font-size:14px}
.fmae-ask ul{margin:0;padding-left:18px;font-size:12.5px}
.fmae-readonly{font-size:12px;color:var(--ae-muted-c);display:flex;align-items:center;gap:6px}
.fmae-lines{margin:0;padding-left:18px;font-size:13px;display:flex;flex-direction:column;gap:3px}
.fmae-placeholders{display:flex;flex-wrap:wrap;gap:4px;align-items:center;font-size:11.5px;color:var(--ae-muted-c)}
.fmae-placeholders .fmae-chip{padding:2px 8px;font-size:11.5px}
.fmae-loading{padding:24px;text-align:center;color:var(--ae-muted-c);font-size:13px}
/* Lead routing (target.source_id): the default, then ordered branches with conditions on the source's own fields. */
.fmae-route-go{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:13px;font-weight:600}
.fmae .fmae-route-go select{width:auto;max-width:100%}
.fmae-branches{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.fmae-branch{border:1px solid var(--ae-line-c);border-radius:var(--ae-radius-c);padding:10px;display:flex;flex-direction:column;gap:8px;background:var(--ae-surface-c)}
.fmae-branch-head{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:700}
.fmae-branch-head .fmae-grow{flex:1}
.fmae .fmae-branch-head select{width:auto}
.fmae-cond{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.fmae-cond-field{font-size:12.5px;font-weight:600;padding:4px 9px;border-radius:999px;background:var(--ae-soft-c);border:1px solid var(--ae-line-c)}
.fmae .fmae-cond select{width:auto}
.fmae .fmae-cond input[type=text],.fmae .fmae-cond input[type=date],.fmae .fmae-cond input[type=number]{width:auto;flex:1;min-width:90px}
.fmae-sample{color:var(--ae-muted-c);font-weight:400}
.fmae-shared{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:12px;color:var(--ae-muted-c);padding:6px 8px;border-radius:8px;background:var(--ae-soft-c)}
.fmae-shared .fmae-grow{flex:1}
.fmae-chip-more{border-style:dashed;color:var(--ae-muted-c)}
.fmae-next{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.fmae-next-item{all:unset;box-sizing:border-box;cursor:pointer;width:100%;display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;padding:7px 10px;border:1px solid var(--ae-line-c);border-radius:10px;background:var(--ae-surface-c);font-size:12.5px}
.fmae-next-item:hover,.fmae-next-item:focus-visible{border-color:var(--ae-accent-c);outline:none}
.fmae-next-title{font-weight:600}
.fmae-next-words{flex-basis:100%;color:var(--ae-muted-c);line-height:1.4}
.fmae-next-badge{flex:none;font-size:11px;color:var(--ae-muted-c);border:1px solid var(--ae-line-c);border-radius:999px;padding:0 7px;line-height:17px}
/* Routing as one sentence: "When [field] [is] [value], goes to [Sales] › [Appointment]", pills inline. */
.fmae-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.fmae-route-line{display:flex;flex-wrap:wrap;align-items:center;gap:5px 6px;font-size:13px;line-height:24px}
.fmae-route-line .fmae-word{color:var(--ae-muted-c)}
.fmae .fmae-route-line select,.fmae .fmae-route-line input{appearance:none;-webkit-appearance:none;field-sizing:content;width:auto;max-width:100%;min-width:0;height:24px;padding:0 9px;border-radius:999px;font-size:12.5px;font-weight:600;line-height:22px;color:var(--ae-accent-c);background-color:color-mix(in srgb,var(--ae-accent-c) 8%,var(--ae-surface-c));border:1px solid color-mix(in srgb,var(--ae-accent-c) 28%,var(--ae-line-c))}
.fmae .fmae-route-line select{padding-right:21px;cursor:pointer;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23667085' stroke-width='1.6'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 8px center}
.fmae .fmae-route-line input,.fmae .fmae-route-line .fmae-cond input[type=text],.fmae .fmae-route-line .fmae-cond input[type=number],.fmae .fmae-route-line .fmae-cond input[type=date]{flex:none;min-width:48px;font-weight:500;color:var(--ae-text-c)}
@supports not (field-sizing:content){.fmae .fmae-route-line input{width:96px}.fmae .fmae-route-line input[type=number]{width:64px}}
.fmae-route-line .fmae-cond{display:contents}
.fmae-route-line .fmae-cond-field{font-weight:600;padding:0;border:0;background:none;font-size:13px}
.fmae-route-tools{display:inline-flex;margin-left:auto}
.fmae .fmae-route-line .fmae-btn.is-small{padding:2px 5px;font-size:11.5px}
.fmae-link{all:unset;cursor:pointer;font-size:12.5px;font-weight:600;color:var(--ae-accent-c);display:inline-flex;align-items:center;gap:5px}
.fmae-link:focus-visible{outline:2px solid var(--ae-accent-c);border-radius:4px}
.fmae-tag{font-size:11px;color:var(--ae-muted-c);border:1px solid var(--ae-line-c);border-radius:999px;padding:0 7px;line-height:17px}
.fmae.is-routing .fmae-branches{gap:10px}
.fmae.is-routing .fmae-branch{border:0;border-left:2px solid var(--ae-line-c);border-radius:0;padding:0 0 0 10px;gap:6px;background:transparent}
.fmae.is-routing .fmae-chip{padding:3px 9px;font-size:12px}
.fmae-next-item{flex-wrap:nowrap;align-items:center;padding:5px 10px;gap:8px}
.fmae-next-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmae-next-more{display:flex;align-items:flex-start;gap:8px;padding:4px 10px 2px;font-size:12px;color:var(--ae-muted-c);line-height:1.4}
.fmae-next-more span{flex:1}
.fmae .fam-marks i{color:var(--ae-accent-c)}
.fmae-summary>.fam-marks{display:inline-flex;gap:4px;font-size:13px}
/* Compact (a popover beside a board, about 360-420 px): the form alone, tighter. */
.fmae.is-compact{gap:9px;font-size:13px}
.fmae.is-compact .fmae-summary{padding:8px 10px}
.fmae.is-compact .fmae-step{padding:8px;gap:6px}
.fmae.is-compact textarea{min-height:52px}
.fmae.is-compact [data-ae-description]{min-height:40px}
/* The description grows with its words (GP-671: a phone showed three lines in a two-line box with a scrollbar). */
.fmae [data-ae-description]{field-sizing:content;max-height:220px}
/* Narrow (a phone's conversation, GP-671): the marks beside the name only, and what it does the summary's full width
   under them, not a column indented past the marks. */
@container fmae (max-width:420px){.fmae:not(.is-routing) .fmae-summary{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:8px;row-gap:4px;align-items:center}.fmae:not(.is-routing) .fmae-summary .fam-marks{margin-top:0}.fmae:not(.is-routing) .fmae-summary-text{display:contents}.fmae:not(.is-routing) .fmae-summary-text>strong{grid-column:2}.fmae:not(.is-routing) .fmae-summary-text>:not(strong){grid-column:1/-1}}
@container fmae (max-width:420px){.fmae-step-when{font-size:12.5px}.fmae-foot{justify-content:stretch}.fmae-foot .fmae-btn{flex:1}}
.fmae-overlay{position:fixed;inset:0;z-index:2147483300;container:fmae-overlay/size;background:rgba(16,24,40,.45)}
.fmae-frame{height:100%;display:flex;align-items:flex-end;justify-content:center}
.fmae-sheet{width:100%;height:92%;display:flex;flex-direction:column;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);border-radius:18px 18px 0 0;box-shadow:0 -12px 40px rgba(16,24,40,.25);overflow:hidden;padding-bottom:env(safe-area-inset-bottom,0);transform:translateY(16px);opacity:0;transition:transform .2s ease,opacity .2s ease}
.fmae-overlay.is-open .fmae-sheet{transform:none;opacity:1}
@media(prefers-reduced-motion:reduce){.fmae-sheet{transition:none}}
.fmae-grab{flex:none;width:40px;height:4px;border-radius:2px;background:var(--fm-border,#d0d5dd);margin:8px auto 2px}
.fmae-sheet-body{flex:1;min-height:0;display:flex;flex-direction:column;position:relative}
.fmae-sheet-body>.fmae-solo{overflow:auto;padding:14px 16px 18px}
.fmae-solo-head{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.fmae-solo-head h2{margin:0;font-size:16px;flex:1}
.fmae-sheet-body>.fmaf{flex:1;min-height:0}
.fmae-sheet.is-solo{height:auto;max-height:92%}
[data-ae-layout=side] .fmaf .fmaf-chips,[data-ae-layout=side] .fmaf .fma-wcard{display:none}  /* one widget, already beside the chat */
@container fmae-overlay (min-width:720px){
  .fmae-frame{align-items:center;padding:24px}
  .fmae-sheet{width:min(1200px,92cqw);height:min(86cqh,calc(100% - 48px));border-radius:18px;box-shadow:0 24px 60px rgba(16,24,40,.3);padding-bottom:0}
  .fmae-grab{display:none}
  .fmae-sheet.is-solo{width:min(640px,92cqw);height:auto;max-height:min(86cqh,calc(100% - 48px))}
}
`;
  function ensureStyles(){
    if (document.getElementById('fmae-styles')) return;
    const style = document.createElement('style'); style.id = 'fmae-styles'; style.textContent = STYLES; document.head.appendChild(style);
  }
  const applyStyle = (el, style) => { for (const [name, value] of Object.entries(obj(style))) if (/^--[a-z0-9-]+$/i.test(name) && text(value)) el.style.setProperty(name, text(value)); };

  // ---- The form: one automation ------------------------------------------------------------------------------------
  /**
   * Draws and edits one automation in `el`. Returns `{ applyDraft(draft, note), context(), destroy(), ready }`.
   * `ctx` (optional): the flow player's widget context, so a save can say so in the conversation.
   */
  function createForm(el, options, ctx = null){
    ensureStyles();
    const orgId = text(options.organizationId || options.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    const branchId = text(options.branchId) || 'default';
    const target = obj(options.target);
    const state = {
      model: null, marks: null, templates: [], rules: [], rulesRevision: 0, presets: { triggers: [], automations: [] },
      mode: target.ref ? 'edit' : 'new', kind: 'crm', entry: options.entry ? clone(options.entry) : null, ref: text(target.ref),
      where: target.new_leads ? 'new_leads' : 'stage', templateId: text(target.scope_template_id), stageId: text(target.stage_id), original: null,
      // Read only is what the server says (its reads need manage_company_settings, as its saves), never the host's
      // `readOnly`: a host's edit mode or guess must not lock out someone who may change it.
      form: null, error: '', note: '', saving: false, ask: null, saved: false, readOnly: false, destroyed: false, presetId: ''
    };
    el.classList.add('fmae');
    if (options.compact === true) el.classList.add('is-compact');
    applyStyle(el, options.style);
    el.innerHTML = `<div class="fmae-loading">${esc(L('ae_loading', 'Opening…'))}</div>`;

    const isSales = (t) => [...arr(t.category_ids), ...arr(obj(t.definition).category_ids)].includes('sales');
    const pipelines = () => { const list = state.templates.filter((t) => t.enabled !== false && !t.archived_at && state.model.stagesOf(t.definition).length); return [...list.filter(isSales), ...list.filter((t) => !isSales(t))]; };
    const template = () => state.templates.find((t) => t.id === state.templateId) || null;
    const stages = () => template() ? state.model.stagesOf(template().definition) : [];
    const stageTitle = (id) => text(stages().find((s) => text(s.id) === id)?.title);

    async function loadPresets(){
      state.presets = await readPresets(orgId);
      keep(orgId, branchId, { presets: state.presets });
    }
    async function loadRules(){
      const read = await readRules(orgId, branchId);
      state.rules = read.rules; state.rulesRevision = read.revision;
      keep(orgId, branchId, { rules: read.rules, rulesRevision: read.revision });
    }
    async function loadTemplates(){
      state.templates = await readTemplates(orgId, branchId);
      keep(orgId, branchId, { templates: state.templates });
    }

    async function load(){
      const [model, marks] = await Promise.all([needModel(), needMarks().catch(() => null)]);
      state.model = model; state.marks = marks;
      // Someone who may not read automations sees what the host gave, read only.
      if (state.ref) {
        let detail;
        try { detail = await api().request(v1(`automations/organizations/${enc(orgId)}/inventory/${enc(state.ref)}?branch_id=${enc(branchId)}`)); }
        catch (error) { if ([401, 403].includes(Number(error?.status))) { state.kind = 'readonly'; state.readOnly = true; return; } throw error; }
        state.entry = obj(detail?.entry);
      }
      // A new one starts from what this page already read (the caller's pipeline and stage on it), read again behind;
      // anything else waits for its reads.
      const kept = DATA.get(dataKey(orgId, branchId));
      const fromKept = state.mode === 'new' && kept?.templates && kept.presets && (state.where !== 'new_leads' || kept.rules);
      if (fromKept) {
        state.templates = kept.templates; state.presets = kept.presets;
        if (kept.rules) { state.rules = kept.rules; state.rulesRevision = kept.rulesRevision || 0; }
        Promise.all([loadTemplates(), loadPresets(), state.where === 'new_leads' ? loadRules() : null]).catch(() => {});
      }
      else try { await Promise.all([loadTemplates(), loadPresets(), state.where === 'new_leads' || state.ref ? loadRules() : null]); }
      catch (error) { if ([401, 403].includes(Number(error?.status))) { state.kind = 'readonly'; state.readOnly = true; return; } throw error; }
      if (state.mode === 'new') {
        if (state.where === 'stage') {
          if (!template()) state.templateId = text(pipelines()[0]?.id);
          if (state.stageId !== '*' && !stages().some((s) => text(s.id) === state.stageId)) state.stageId = text(stages()[0]?.id);
        }
        state.form = blankForm(state.stageId === '*');
        if (state.stageId === '*') state.stageId = '';
        const phase = text(target.phase);
        if (phase === 'during' && state.form.steps[0]) state.form.steps[0].wait = { value: 1, unit: 'days' };
        return;
      }
      // An existing one: a CRM automation or a new-lead rule is the form; anything else is its words, title and switch.
      const edit = obj(state.entry.edit);
      if (edit.where === 'crm_automation' && text(edit.template_id) && text(edit.node_id)) {
        state.templateId = text(edit.template_id);
        const found = template() ? findNode(state.model, template().definition, text(edit.node_id)) : null;
        if (found) {
          state.form = { ...state.model.readAutomation(found.node), description: text(found.node.description) };
          state.stageId = state.form.all_stages ? '' : text(found.stage.id);
          state.original = { templateId: state.templateId, id: state.form.id };
          return;
        }
      }
      if (edit.where === 'crm_automation' && text(edit.rule_id).startsWith(state.model.NEW_LEAD_PREFIX)) {
        const rule = state.rules.find((r) => text(r.id) === text(edit.rule_id));
        if (rule) { state.where = 'new_leads'; state.form = { ...state.model.readLeadRule(rule), description: text(rule.description) }; return; }
      }
      state.kind = 'describe';
      state.form = { title: text(state.entry.title), description: text(state.entry.description_source === 'description' ? state.entry.description : ''), enabled: state.entry.enabled !== false };
    }

    // ---- Drawing ----
    // A placeholder said as words: {{contact.first_name}} is [First name].
    const spoken = (line) => arr(state.model.PLACEHOLDERS).reduce((out, [token, label]) => out.split(token).join(`[${label()}]`), String(line));
    const marksHtml = (row) => state.marks ? state.marks.html(row, L) : '';
    function summaryHtml(){
      if (state.kind === 'readonly' || state.kind === 'describe') {
        const entry = obj(state.entry), w = obj(entry.words);
        const when = text(entry.when || w.when), then = arr(entry.then).length ? arr(entry.then) : arr(w.then);
        return `<div class="fmae-summary" data-ae-summary>${marksHtml(entry)}<div class="fmae-summary-text"><strong>${esc(text(entry.title) || when || state.ref)}</strong>${when && text(entry.title) ? `<p>${esc(when)}</p>` : ''}${then.length ? `<ul class="fmae-lines">${then.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>` : ''}${text(w.only_if) ? `<p>${esc(w.only_if)}</p>` : ''}${text(entry.description) ? `<p class="fmae-note">${esc(entry.description)}</p>` : ''}</div></div>`;
      }
      const form = state.form, lines = state.model.describeAutomation(form, state.where).map(spoken);
      return `<div class="fmae-summary" data-ae-summary>${marksHtml(rowOf(form, state.where))}<div class="fmae-summary-text"><strong>${esc(text(form.title) || L('ae_untitled', 'New automation'))}</strong>${lines.map((line) => `<p>${esc(line)}</p>`).join('')}</div></div>`;
    }
    function whereHtml(){
      if (state.kind !== 'crm') {
        const g = obj(state.entry?.group);
        const label = [text(g.label), text(g.stage_title)].filter(Boolean).join(' › ');
        return label ? `<div class="fmae-where" data-ae-where>${esc(label)}</div>` : '';
      }
      const options = pipelines().map((t) => `<option value="${esc(t.id)}" ${state.where === 'stage' && t.id === state.templateId ? 'selected' : ''}>${esc(t.name || t.id)}</option>`).join('');
      const newLeads = state.mode === 'new' || state.where === 'new_leads' ? `<option value="__new_leads" ${state.where === 'new_leads' ? 'selected' : ''}>${esc(L('ae_new_leads', 'New {leads}, before any {pipeline}', { leads: words.leads(), pipeline: words.pipeline() }))}</option>` : '';
      const stageSelect = state.where === 'stage' ? `<select data-ae-stage aria-label="${esc(L('ae_stage', 'Stage'))}">${stages().map((s) => `<option value="${esc(s.id)}" ${!state.form.all_stages && text(s.id) === state.stageId ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}<option value="*" ${state.form.all_stages ? 'selected' : ''}>${esc(L('ae_all_stages', 'All {stages}', { stages: words.stages() }))}</option></select>` : '';
      // A lead rule stays a lead rule: it cannot move into a pipeline by a pick (it is another kind of automation).
      const locked = state.mode === 'edit' && state.where === 'new_leads';
      return `<div class="fmae-where" data-ae-where><span>${esc(L('ae_applies_in', 'In'))}</span>${locked ? `<strong>${esc(L('ae_new_leads', 'New {leads}, before any {pipeline}', { leads: words.leads(), pipeline: words.pipeline() }))}</strong>` : `<select data-ae-pipeline aria-label="${esc(L('ae_pipeline', 'Pipeline'))}">${options}${newLeads}</select>${stageSelect}`}</div>`;
    }
    function presetsHtml(){
      if (state.kind !== 'crm' || state.mode !== 'new' || options.compact === true) return '';
      const autos = state.presets.automations.filter((p) => (text(p.trigger) === 'new_lead') === (state.where === 'new_leads'));
      const triggers = state.presets.triggers.filter((p) => (text(p.trigger || p.id) === 'new_lead') === (state.where === 'new_leads'));
      if (!autos.length && !triggers.length) return '';
      return `${triggers.length ? `<div><p class="fmae-chips-label">${esc(L('ae_when_runs', 'When it runs'))}</p><div class="fmae-chips" data-ae-triggers>${triggers.map((p) => `<button type="button" class="fmae-chip" data-ae-trigger="${esc(p.id)}" aria-pressed="${triggerIs(p) ? 'true' : 'false'}">${text(p.icon) && /^fa-[a-z0-9-]+$/.test(p.icon) ? `<i class="fas ${p.icon}" aria-hidden="true"></i>` : ''}${esc(p.label)}</button>`).join('')}</div></div>` : ''}
        ${autos.length ? `<div><p class="fmae-chips-label">${esc(L('ae_start_from', 'Start from a preset'))}</p><div class="fmae-chips" data-ae-presets>${autos.map((p) => `<button type="button" class="fmae-chip" data-ae-preset="${esc(p.id)}" aria-pressed="${state.presetId === p.id ? 'true' : 'false'}" title="${esc(p.description || '')}">${esc(p.title)}</button>`).join('')}</div></div>` : ''}`;
    }
    function triggerIs(p){
      const first = state.form.steps[0], waited = Number(first?.wait?.value || 0);
      const kind = text(p.trigger || p.id);
      if (kind === 'enter') return !waited && state.form.steps.length === 1;
      if (kind === 'wait') return waited > 0 && state.form.steps.length === 1;
      if (kind === 'cadence') return state.form.steps.length > 1;
      return kind === 'new_lead' && state.where === 'new_leads';
    }
    const unitOptions = (unit) => [['minutes', L('ae_minutes', 'minutes')], ['hours', L('ae_hours', 'hours')], ['days', L('ae_days', 'days')], ['weeks', L('ae_weeks', 'weeks')]].map(([u, l]) => `<option value="${u}" ${u === unit ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const ACTION_LABELS = () => ({ text: L('ae_do_text', 'Send a text'), email: L('ae_do_email', 'Send an email'), call_list: L('ae_do_call_list', 'Add to a call list'), todo: L('ae_do_todo', 'Add a to-do') });
    function actionHtml(action, i, j){
      const path = `${i}.${j}`, labels = ACTION_LABELS();
      const select = `<div class="fmae-row"><select data-ae-field="${path}.type" aria-label="${esc(L('ae_what', 'What it does'))}">${ACTION_TYPES.map((type) => `<option value="${type}" ${type === action.type ? 'selected' : ''}>${esc(labels[type])}</option>`).join('')}</select>${arr(state.form.steps[i].actions).length > 1 ? `<button type="button" class="fmae-btn is-small is-ghost" data-ae-remove-action="${path}" aria-label="${esc(L('ae_remove_action', 'Remove'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}</div>`;
      if (action.type === 'other') return `<p class="fmae-note">${esc(L('ae_other_kept', 'This step also runs “{name}”, which is kept as it is.', { name: action.automation }))}</p>`;
      const holders = `<div class="fmae-placeholders"><span>${esc(L('ae_insert', 'Insert'))}</span>${arr(state.model.PLACEHOLDERS).map(([token, label]) => `<button type="button" class="fmae-chip" data-ae-token="${esc(token)}" data-ae-token-for="${path}">${esc(label())}</button>`).join('')}</div>`;
      if (action.type === 'text') return `${select}<textarea data-ae-field="${path}.text" rows="3" maxlength="1200" placeholder="${esc(L('ae_text_ph', 'The message'))}" aria-label="${esc(L('ae_text_ph', 'The message'))}">${esc(action.text)}</textarea>${holders}`;
      if (action.type === 'email') return `${select}<input type="text" data-ae-field="${path}.subject" value="${esc(action.subject)}" placeholder="${esc(L('ae_subject_ph', 'Subject'))}" aria-label="${esc(L('ae_subject_ph', 'Subject'))}"><textarea data-ae-field="${path}.text" rows="4" placeholder="${esc(L('ae_text_ph', 'The message'))}" aria-label="${esc(L('ae_text_ph', 'The message'))}">${esc(action.text)}</textarea>${holders}`;
      if (action.type === 'call_list') return `${select}<input type="text" data-ae-field="${path}.list_title" value="${esc(action.list_title)}" placeholder="${esc(L('ae_list_ph', 'Name of the call list'))}" aria-label="${esc(L('ae_list_ph', 'Name of the call list'))}">`;
      return `${select}<input type="text" data-ae-field="${path}.title" value="${esc(action.title)}" placeholder="${esc(L('ae_todo_ph', 'What needs doing'))}" aria-label="${esc(L('ae_todo_ph', 'What needs doing'))}">`;
    }
    function stepsHtml(){
      const form = state.form, newLeads = state.where === 'new_leads';
      return `<ol class="fmae-steps" data-ae-steps>${form.steps.map((step, i) => `<li class="fmae-step" data-ae-step="${i}">
        <div class="fmae-step-when">${newLeads ? `<span>${esc(L('ae_when_new_lead', 'When a new {lead} arrives', { lead: words.lead() }))}</span>`
          : `${i === 0 ? `<select data-ae-first aria-label="${esc(L('ae_when', 'When'))}"><option value="0" ${Number(step.wait.value) ? '' : 'selected'}>${esc(L('ae_when_enter', 'When a {lead} enters', { lead: words.lead() }))}</option><option value="1" ${Number(step.wait.value) ? 'selected' : ''}>${esc(L('ae_after_entering', 'After it has been in the {stage}', { stage: words.stage() }))}</option></select>` : `<span>${esc(L('ae_then_after', 'Then after'))}</span>`}
            ${i > 0 || Number(step.wait.value) ? `<input type="number" min="${i === 0 ? 1 : 0}" max="365" step="1" data-ae-wait="${i}" value="${esc(step.wait.value)}" aria-label="${esc(L('ae_wait', 'Wait'))}"><select data-ae-unit="${i}" aria-label="${esc(L('ae_unit', 'Unit'))}">${unitOptions(step.wait.unit)}</select>` : ''}`}
          <span class="fmae-grow"></span>
          ${step.conditions && arr(step.conditions.rules).length ? `<span class="fmae-note">${esc(L('ae_only_if', 'Only if its conditions match'))}</span>` : ''}
          ${form.steps.length > 1 ? `<button type="button" class="fmae-btn is-small is-ghost" data-ae-remove-step="${i}" aria-label="${esc(L('ae_remove_step', 'Remove this step'))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button>` : ''}
        </div>
        ${step.actions.map((action, j) => `<div class="fmae-action">${actionHtml(action, i, j)}</div>`).join('')}
        ${step.actions.length < 4 ? `<div><button type="button" class="fmae-btn is-small is-ghost" data-ae-add-action="${i}"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('ae_and_also', 'And also…'))}</button></div>` : ''}
      </li>`).join('')}</ol>
      ${newLeads ? '' : `<div class="fmae-row"><button type="button" class="fmae-btn is-small" data-ae-add-step><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('ae_add_step', 'Add a step'))}</button>
        <label class="fmae-check"><input type="checkbox" data-ae-reply ${form.stop_on_reply ? 'checked' : ''}>${esc(L('ae_stop_reply', 'Stop when the customer replies'))}</label></div>`}`;
    }
    function askHtml(){
      const ask = state.ask; if (!ask) return '';
      const p = ask.preview;
      return `<div class="fmae-ask" data-ae-ask role="group" aria-labelledby="fmaeAsk">
        <h4 id="fmaeAsk">${esc(L('ae_push_q', 'Also apply to the {n} {leads} already in this {pipeline}?', { n: p.open, leads: p.open === 1 ? words.lead() : words.leads(), pipeline: words.pipeline() }))}</h4>
        <p class="fmae-note">${esc(L('ae_push_no', 'No: it runs for {leads} that enter the {stage} from now on.', { leads: words.leads(), stage: words.stage() }))}</p>
        <p class="fmae-note">${esc(L('ae_push_yes', 'Yes: it is added to them too. For one already in the {stage}, its waits count from now.', { stage: words.stage() }))}${p.waiting ? ` ${esc(L('ae_push_waiting', '{n} of them also get other saved changes to this {pipeline} they do not have yet.', { n: p.waiting, pipeline: words.pipeline() }))}` : ''}</p>
        ${p.titles.length ? `<ul data-ae-push-list>${p.titles.map((t) => `<li>${esc(t)}</li>`).join('')}${p.more ? `<li>${esc(L('ae_and_more', 'and {n} more', { n: p.more }))}</li>` : ''}</ul>` : ''}
        <div class="fmae-foot"><button type="button" class="fmae-btn" data-ae-push="yes">${esc(L('ae_push_yes_btn', 'Yes, apply to them too'))}</button><button type="button" class="fmae-btn is-primary" data-ae-push="no">${esc(L('ae_push_no_btn', 'No, new ones only'))}</button></div>
      </div>`;
    }
    function draw(){
      if (state.destroyed) return;
      const active = document.activeElement && el.contains(document.activeElement) ? document.activeElement.getAttribute('data-ae-field') || document.activeElement.getAttribute('data-ae-title') : null;
      if (state.kind === 'readonly') {
        el.innerHTML = `${whereHtml()}${summaryHtml()}<p class="fmae-readonly" data-ae-readonly><i class="fas fa-lock" aria-hidden="true"></i>${esc(L('ae_read_only', 'You can see this automation. Changing it needs company settings access.'))}</p>`;
        return;
      }
      if (state.kind === 'describe') {
        el.innerHTML = `${whereHtml()}${summaryHtml()}
          <label class="fmae-field">${esc(L('ae_name', 'Name'))}<input type="text" data-ae-title maxlength="120" value="${esc(state.form.title)}"></label>
          <label class="fmae-field">${esc(L('ae_description', 'Description'))}<textarea data-ae-description rows="2" maxlength="600" placeholder="${esc(L('ae_description_ph', 'When it runs, what it does and why'))}">${esc(state.form.description)}</textarea></label>
          <label class="fmae-check"><input type="checkbox" data-ae-enabled ${state.form.enabled ? 'checked' : ''}>${esc(L('ae_on', 'On'))}</label>
          <p class="fmae-note">${esc(L('ae_describe_only', 'What this automation does is changed where it was made. Ask the agent, or open Automations.'))}</p>
          ${state.error ? `<p class="fmae-error" role="alert">${esc(state.error)}</p>` : ''}
          <div class="fmae-foot"><button type="button" class="fmae-btn is-primary" data-ae-save ${state.saving ? 'disabled' : ''}>${esc(L('ae_save', 'Save'))}</button></div>`;
        return;
      }
      el.innerHTML = `${whereHtml()}${summaryHtml()}${presetsHtml()}
        <label class="fmae-field">${esc(L('ae_name', 'Name'))}<input type="text" data-ae-title maxlength="120" value="${esc(state.form.title)}" placeholder="${esc(L('ae_name_ph', 'Quote follow-up'))}"></label>
        ${stepsHtml()}
        <label class="fmae-field">${esc(L('ae_description', 'Description'))}<textarea data-ae-description rows="2" maxlength="600" placeholder="${esc(L('ae_description_ph', 'When it runs, what it does and why'))}">${esc(state.form.description)}</textarea></label>
        ${state.note ? `<p class="fmae-note" data-ae-note><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> ${esc(state.note)}</p>` : ''}
        ${state.error ? `<p class="fmae-error" role="alert" data-ae-error>${esc(state.error)}</p>` : ''}
        ${state.ask ? askHtml() : `<div class="fmae-foot">${state.saved ? `<span class="fmae-note fmae-grow" data-ae-saved>${esc(L('ae_saved', 'Saved.'))}</span>` : '<span class="fmae-grow"></span>'}<button type="button" class="fmae-btn is-primary" data-ae-save ${state.saving ? 'disabled' : ''}>${esc(state.saving ? L('ae_saving', 'Saving…') : L('ae_save', 'Save'))}</button></div>`}`;
      if (root.FirstMateSelectList?.attach) el.querySelectorAll('select').forEach((select) => { try { root.FirstMateSelectList.attach(select, { label: select.getAttribute('aria-label') || '', floating: true, sheet: true, compact: true }); } catch (_) {} });
      if (active) el.querySelector(`[data-ae-field="${active}"],[data-ae-title]`)?.focus?.();
    }
    const redrawSummary = () => { const box = el.querySelector('[data-ae-summary]'); if (box && state.form) box.outerHTML = summaryHtml(); };

    // ---- Editing ----
    const at = (path) => { const [i, j] = path.split('.').map(Number); return state.form.steps[i]?.actions[j]; };
    el.addEventListener('input', (event) => {
      const t = event.target; if (!state.form) return;
      if (t.matches('[data-ae-title]')) state.form.title = t.value;
      else if (t.matches('[data-ae-description]')) state.form.description = t.value;
      else if (t.dataset.aeField) { const [i, j, key] = t.dataset.aeField.split('.'); const action = state.form.steps[i]?.actions[j]; if (action && key !== 'type') action[key] = t.value; }
      else if (t.dataset.aeWait !== undefined) { const step = state.form.steps[Number(t.dataset.aeWait)]; if (step) step.wait.value = Math.max(0, Math.round(Number(t.value || 0))); }
      else return;
      state.saved = false; state.error = ''; redrawSummary();
    });
    el.addEventListener('change', async (event) => {
      const t = event.target; if (!state.form) return;
      if (t.matches('[data-ae-pipeline]')) {
        if (t.value === '__new_leads') { state.where = 'new_leads'; state.form.steps = state.form.steps.slice(0, 1); state.form.steps[0].wait = { value: 0, unit: 'days' }; state.form.all_stages = false; state.form.stop_on_reply = false; if (!state.rules.length) await loadRules().catch(() => {}); }
        else { state.where = 'stage'; state.templateId = t.value; state.stageId = text(stages()[0]?.id); }
      } else if (t.matches('[data-ae-stage]')) { if (t.value === '*') { state.form.all_stages = true; } else { state.form.all_stages = false; state.stageId = t.value; } }
      else if (t.matches('[data-ae-first]')) state.form.steps[0].wait = { value: t.value === '1' ? 1 : 0, unit: state.form.steps[0].wait.unit || 'days' };
      else if (t.dataset.aeUnit !== undefined) { const step = state.form.steps[Number(t.dataset.aeUnit)]; if (step) step.wait.unit = t.value; }
      else if (t.dataset.aeField?.endsWith('.type')) { const [i, j] = t.dataset.aeField.split('.').map(Number); state.form.steps[i].actions[j] = { ...blankAction(t.value) }; }
      else if (t.matches('[data-ae-reply]')) state.form.stop_on_reply = t.checked;
      else if (t.matches('[data-ae-enabled]')) { state.form.enabled = t.checked; return; }
      else return;
      state.saved = false; state.error = ''; state.presetId = ''; draw();
    });
    el.addEventListener('click', (event) => {
      const b = event.target.closest('button'); if (!b || !el.contains(b) || !state.form) return;
      if (b.dataset.aePreset) {
        const preset = state.presets.automations.find((p) => p.id === b.dataset.aePreset);
        if (preset) { state.form = applyDraft(state.form, preset, state.where); state.presetId = preset.id; state.error = ''; draw(); }
        return;
      }
      if (b.dataset.aeTrigger) {
        const preset = state.presets.triggers.find((p) => p.id === b.dataset.aeTrigger); if (!preset) return;
        const kind = text(preset.trigger || preset.id), form = state.form;
        if (kind === 'enter') { form.steps = form.steps.slice(0, 1); form.steps[0].wait = { value: 0, unit: 'days' }; }
        if (kind === 'wait') { form.steps = form.steps.slice(0, 1); form.steps[0].wait = { value: Number(obj(preset.wait).value) || 1, unit: UNITS.includes(text(obj(preset.wait).unit)) ? text(preset.wait.unit) : 'days' }; }
        if (kind === 'cadence') { if (form.steps.length < 2) form.steps.push({ ...blankStep(Number(obj(preset.wait).value) || 2), wait: { value: Number(obj(preset.wait).value) || 2, unit: UNITS.includes(text(obj(preset.wait).unit)) ? text(preset.wait.unit) : 'days' } }); if (preset.stop_on_reply !== false) form.stop_on_reply = true; }
        state.error = ''; draw(); return;
      }
      if (b.dataset.aeToken) {
        const field = el.querySelector(`textarea[data-ae-field="${b.dataset.aeTokenFor}.text"]`), action = at(b.dataset.aeTokenFor);
        if (field && action) { const start = field.selectionStart ?? field.value.length, end = field.selectionEnd ?? start; field.value = `${field.value.slice(0, start)}${b.dataset.aeToken}${field.value.slice(end)}`; action.text = field.value; field.focus(); field.selectionStart = field.selectionEnd = start + b.dataset.aeToken.length; redrawSummary(); }
        return;
      }
      if (b.dataset.aeAddStep !== undefined) { state.form.steps.push(blankStep(2)); draw(); return; }
      if (b.dataset.aeRemoveStep !== undefined) { state.form.steps.splice(Number(b.dataset.aeRemoveStep), 1); if (state.form.steps[0] && !state.form.steps[0].wait) state.form.steps[0].wait = { value: 0, unit: 'days' }; draw(); return; }
      if (b.dataset.aeAddAction !== undefined) { state.form.steps[Number(b.dataset.aeAddAction)].actions.push(blankAction('todo')); draw(); return; }
      if (b.dataset.aeRemoveAction) { const [i, j] = b.dataset.aeRemoveAction.split('.').map(Number); state.form.steps[i].actions.splice(j, 1); draw(); return; }
      if (b.dataset.aeSave !== undefined) { void save(); return; }
      if (b.dataset.aePush) { void commit(b.dataset.aePush === 'yes'); }
    });

    // ---- Saving, through the writers the CRM editor uses ----
    async function save(){
      if (state.saving || state.readOnly) return;
      state.error = '';
      if (state.kind === 'describe') return describe();
      const problem = problemOf(state.form, state.where, state.stageId);
      if (problem) { state.error = problem; draw(); el.querySelector('[data-ae-error]')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); return; }
      if (state.where === 'new_leads') return commit(false);
      // Ask first whether it should reach the leads already in the pipeline (Jack, 2026-12-15): default No.
      let preview = null;
      try { preview = await api().request(v1(`scopes/organizations/${enc(orgId)}/branches/${enc(branchId)}/templates/${enc(state.templateId)}/instances`)); } catch (_) { preview = null; }
      const summary = pushPreview(preview);
      if (!summary.open) return commit(false);
      state.ask = { preview: summary };
      draw();
      el.querySelector('[data-ae-ask]')?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      el.querySelector('[data-ae-push="no"]')?.focus({ preventScroll: true });
    }
    async function describe(){
      state.saving = true; draw();
      try {
        const entry = obj(state.entry);
        const answer = await api().request(v1(`automations/organizations/${enc(orgId)}/inventory/${enc(state.ref)}?branch_id=${enc(branchId)}`), { method: 'PATCH', body: { title: text(state.form.title), description: text(state.form.description), ...(entry.enabled !== state.form.enabled ? { enabled: state.form.enabled } : {}), expected_revision: entry.revision } });
        state.entry = obj(answer?.entry) || entry; state.saved = true;
        done({ ref: state.ref, template_id: text(obj(entry.edit).template_id), stage_id: text(obj(entry.group).stage_id), pushed: false, updated: 0 });
      } catch (error) { state.error = failure(error); }
      finally { state.saving = false; draw(); }
    }
    const failure = (error) => Number(error?.status) === 409 ? L('ae_conflict', 'Someone else changed this meanwhile. Close it and open it again to see their change.') : (text(error?.message) || L('ae_save_failed', 'That could not be saved.'));
    async function commit(push){
      state.ask = null; state.saving = true; draw();
      const form = state.form;
      try {
        let result = null, templateId = '', stageId = '';
        if (state.where === 'new_leads') {
          await loadRules();
          const model = state.model, id = `${model.NEW_LEAD_PREFIX}${form.id}`;
          const rules = clone(state.rules), index = rules.findIndex((r) => text(r.id) === id);
          const rule = { ...model.buildLeadRule(form, index >= 0 ? rules[index] : null), ...(text(form.description) ? { description: text(form.description) } : {}) };
          if (index >= 0) rules[index] = rule; else rules.push(rule);
          await api().request(v1(`work/organizations/${enc(orgId)}/branches/${enc(branchId)}/automation-rules`), { method: 'PUT', body: { expected_revision: state.rulesRevision, rules } });
          await loadRules();
        } else {
          await loadTemplates();
          const current = template();
          if (!current) throw new Error(L('ae_no_pipeline', 'That {pipeline} is gone.', { pipeline: words.pipeline() }));
          // Moved to another pipeline: saved there first, then taken off the one it was on.
          const definition = withDescription(state.model, state.model.withAutomation(current.definition, form, state.stageId), form);
          result = await api().scopes.save(orgId, branchId, current.id, { ...definition, expected_version: current.version, ...(push ? { apply_to_instances: 'open' } : {}) });
          if (state.original && state.original.templateId !== current.id) {
            const old = state.templates.find((t) => t.id === state.original.templateId);
            if (old) await api().scopes.save(orgId, branchId, old.id, { ...state.model.withoutAutomation(old.definition, state.original.id), expected_version: old.version });
          }
          state.original = { templateId: current.id, id: form.id };
          templateId = current.id; stageId = form.all_stages ? '' : state.stageId;
        }
        state.mode = 'edit'; state.saved = true;
        const ref = await refOf(templateId, stageId).catch(() => '');
        if (ref) state.ref = ref;
        done({ ref: ref || state.ref, template_id: templateId, stage_id: stageId, pushed: !!push, updated: Number(result?.instances?.updated || 0) });
      } catch (error) { state.error = failure(error); }
      finally { state.saving = false; draw(); }
    }
    /** The saved automation's inventory ref, read back by where it was saved (inactive too: a pipeline that is off still has it). */
    async function refOf(templateId, stageId){
      const query = new URLSearchParams({ branch_id: branchId, include_inactive: '1', ...(templateId ? { template_id: templateId } : { group: 'new_leads' }), ...(stageId ? { stage: stageId } : {}) });
      const answer = await api().request(v1(`automations/organizations/${enc(orgId)}/inventory?${query}`));
      const found = arr(answer?.entries).find((entry) => templateId ? text(obj(entry.edit).crm_automation_id) === state.form.id : text(obj(entry.edit).rule_id) === `${state.model.NEW_LEAD_PREFIX}${state.form.id}`);
      return text(found?.ref);
    }
    function done(result){
      try { options.onSaved?.(result); } catch (error) { console.warn('[automation-editor] onSaved failed', error); }
      // In the conversation, the person says it, so the agent knows (the flow's widgets say their answer).
      if (ctx?.say) { try { ctx.say(result.pushed ? L('ae_said_pushed', 'I saved it and applied it to the {leads} already in the {pipeline}.', { leads: words.leads(), pipeline: words.pipeline() }) : L('ae_said_saved', 'I saved it.')); } catch (_) {} }
    }

    const ready = load().then(() => draw(), (error) => { el.innerHTML = `<p class="fmae-error" role="alert">${esc(text(error?.message) || L('ae_load_failed', 'The automation editor could not be loaded.'))}</p>`; throw error; });
    ready.catch(() => {});
    return {
      ready,
      /** The agent's draft (the `automation_draft` render). */
      applyDraft(draft, note){
        if (!state.form || state.kind !== 'crm' || state.readOnly) return false;
        const d = obj(draft);
        if (text(d.stage_id) && state.where === 'stage' && stages().some((s) => text(s.id) === text(d.stage_id))) state.stageId = text(d.stage_id);
        state.form = applyDraft(state.form, d, state.where);
        state.note = text(note); state.error = ''; state.saved = false; state.presetId = '';
        draw();
        return true;
      },
      /** What the agent is told each turn (ui_context scalars, at most 200 characters each). */
      context(){
        const cut = (v) => text(v).slice(0, 200);
        if (!state.model) return {};
        const where = state.where === 'new_leads' ? L('ae_new_leads', 'New {leads}, before any {pipeline}', { leads: words.leads(), pipeline: words.pipeline() }) : [text(template()?.name), state.form?.all_stages ? L('ae_all_stages', 'All {stages}', { stages: words.stages() }) : stageTitle(state.stageId)].filter(Boolean).join(' › ');
        return {
          ae_mode: state.readOnly ? 'read_only' : state.mode, ae_where: cut(where), ae_template_id: cut(state.where === 'stage' ? state.templateId : ''), ae_stage_id: cut(state.stageId), ae_ref: cut(state.ref),
          ae_stage_ids: cut(stages().map((s) => `${text(s.id)}=${text(s.title)}`).join(', ')),
          ae_draft: cut(state.form && state.kind === 'crm' ? `${text(state.form.title)}: ${state.model.describeAutomation(state.form, state.where).join(' ')}` : [text(state.entry?.title), text(state.entry?.words?.summary) || [text(state.entry?.words?.when || state.entry?.when), ...arr(state.entry?.words?.then || state.entry?.then).map(text)].filter(Boolean).join('. ')].filter(Boolean).join(': ')),
          ae_presets: cut(state.presets.automations.map((p) => text(p.title)).join(', '))
        };
      },
      refresh(){ if (state.form || state.kind === 'readonly') draw(); },  // still loading: the loading line stays
      destroy(){ state.destroyed = true; el.innerHTML = ''; el.classList.remove('fmae'); }
    };
  }

  // ---- The agent around it: the agentic flow, or the form alone ----------------------------------------------------

  // ---- Lead routing: what happens to a new lead from one source (target.source_id) -------------------------------
  // The CRM's per-source routing (crm/source-routing.ts, docs/architecture/crm-overview.md "Routing by source"): a view of
  // intake routing. Branches run in order; `when` is the one condition contract without the source clause; `then` is a
  // place. The default is the source's own catch-all rule, or the organization's (sent as null while unchanged).
  const ROUTE_OPERATORS = {
    text: ['equals', 'not_equals', 'contains', 'starts_with', 'is_present', 'is_missing'],
    number: ['greater_than', 'less_than', 'greater_or_equal', 'less_or_equal', 'equals'],
    select: ['equals', 'not_equals'],
    boolean: ['equals'],
    tags: ['contains', 'not_contains'],
    date: ['before', 'after']
  };
  const NO_VALUE = new Set(['is_present', 'is_missing']);
  const operatorLabel = (op) => ({
    equals: L('ae_op_equals', 'is'), not_equals: L('ae_op_not_equals', 'is not'), contains: L('ae_op_contains', 'contains'), not_contains: L('ae_op_not_contains', 'does not contain'),
    starts_with: L('ae_op_starts_with', 'starts with'), is_present: L('ae_op_is_present', 'has a value'), is_missing: L('ae_op_is_missing', 'is empty'),
    greater_than: L('ae_op_greater_than', 'is over'), less_than: L('ae_op_less_than', 'is under'), greater_or_equal: L('ae_op_greater_or_equal', 'is at least'), less_or_equal: L('ae_op_less_or_equal', 'is at most'),
    before: L('ae_op_before', 'is before'), after: L('ae_op_after', 'is after'), in: L('ae_op_in', 'is any of'), not_in: L('ae_op_not_in', 'is none of')
  }[op] || op);
  const routeKind = (field) => text(field?.group) === 'tags' || text(field?.key) === 'tags' ? 'tags' : ROUTE_OPERATORS[text(field?.type)] ? text(field.type) : (arr(field?.options).length ? 'select' : 'text');
  const routingPath = (orgId, sourceId, rest = 'routing') => v1(`crm/organizations/${enc(orgId)}/sources/${enc(sourceId)}/${rest}`);
  // stage_id is what the rule says (may be empty); entry_stage is where its leads land (the server's entry_stage_id), shown
  // when stage_id is empty and never sent: writing it into stage_id would change a rule other sources may share.
  const placeOf = (then) => { const t = obj(then); return { entry: text(t.entry) === 'unscoped' ? 'unscoped' : 'scope', template_id: text(t.template_id), stage_id: text(t.stage_id), entry_stage: text(t.entry_stage_id) }; };
  const placeBody = (p) => p.entry === 'unscoped' ? { entry: 'unscoped' } : { entry: 'scope', template_id: p.template_id, ...(p.stage_id ? { stage_id: p.stage_id } : {}) };
  const whenBody = (b) => b.formula.conditions.length ? { match: b.formula.match, rules: b.formula.conditions.map((c) => ({ field: c.field, operator: c.operator, ...(NO_VALUE.has(c.operator) ? {} : { value: c.value }) })) } : null;
  const branchKey = (b) => JSON.stringify({ enabled: b.enabled, when: whenBody(b), then: placeBody(b) });
  /**
   * The routing as the form edits it, from the server's answer (`{ routing }` or the routing itself) or an agent's
   * draft (the PUT body), keeping what the form already knew of shared rules (`known`, by rule id).
   */
  function routingDraft(answer, known = null){
    const routing = obj(obj(answer).routing && !obj(answer).branches ? obj(answer).routing : answer);
    const before = new Map(arr(known?.branches).map((b) => [b.rule_id, b]));
    const branches = arr(routing.branches).map((b) => {
      const was = before.get(text(b.rule_id));
      const others = arr(b.other_sources).length ? arr(b.other_sources) : arr(was?.others);
      const branch = {
        id: text(b.rule_id) || `new_${shortId()}`, rule_id: text(b.rule_id), title: text(b.title ?? was?.title), description: text(b.description ?? was?.description), enabled: b.enabled !== false,
        formula: { match: text(obj(b.when).match) === 'any' ? 'any' : 'all', conditions: arr(obj(b.when).rules).map((c) => ({ field: text(c.field), operator: text(c.operator) || 'equals', value: c.value ?? '' })) },
        ...placeOf(b.then), shared: b.shared === true || (b.shared === undefined && was?.shared === true), others: others.map((o) => text(o?.id) === '*' ? '*' : text(o?.label || o?.id)).filter(Boolean)
      };
      branch.original = was?.original ?? (branch.rule_id ? branchKey(branch) : '');
      return branch;
    });
    const d = routing.default;
    const fromOrg = d === null ? true : text(obj(d).from) === 'organization';
    const place = placeOf(d === null ? known?.default : obj(d).then);
    const orgPlace = fromOrg && d !== null ? JSON.stringify(placeBody(place)) : known?.default?.orgPlace || '';
    return { branches, default: { ...place, own: !fromOrg, orgPlace, rule_id: text(obj(d).rule_id) } };
  }
  /** What the server is sent. The default is null while it is still the organization's and unchanged. */
  function routingBody(draft){
    const d = draft.default, place = placeBody(d);
    const keepOrg = !d.own && d.orgPlace === JSON.stringify(place);
    return {
      branches: draft.branches.map((b) => ({ ...(b.rule_id ? { rule_id: b.rule_id } : {}), ...(b.title ? { title: b.title } : {}), ...(b.description ? { description: b.description } : {}), enabled: b.enabled, when: whenBody(b), then: placeBody(b) })),
      default: keepOrg ? null : { then: place }
    };
  }
  /** The shared rules this draft changes or leaves out (Save asks to split them first). */
  function sharedChanges(draft, original){
    const now = new Map(draft.branches.map((b) => [b.rule_id, b]));
    return arr(original?.branches).filter((b) => b.shared && b.rule_id && (!now.has(b.rule_id) || branchKey(now.get(b.rule_id)) !== b.original));
  }
  /** Why it cannot be saved yet, or ''. */
  function routingProblem(draft){
    for (const [i, b] of draft.branches.entries()) {
      if (!b.formula.conditions.length && !b.rule_id) return L('ae_r_no_condition', 'Branch {n} needs a condition: pick a field to check.', { n: i + 1 });
      const empty = b.formula.conditions.find((c) => !NO_VALUE.has(c.operator) && text(Array.isArray(c.value) ? c.value.join('') : c.value) === '');
      if (empty) return L('ae_r_no_value', 'Branch {n} needs a value for each condition.', { n: i + 1 });
      if (b.entry === 'scope' && !b.template_id) return L('ae_r_no_place', 'Branch {n} needs a {pipeline} to go to.', { n: i + 1, pipeline: words.pipeline() });
    }
    if (draft.default.entry === 'scope' && !draft.default.template_id) return L('ae_r_no_default', 'Choose where the other {leads} go.', { leads: words.leads() });
    return '';
  }

  /** The routing form: read with the source's routing and fields, saved in one PUT with the revision it read. */
  function createRoutingForm(el, options){
    ensureStyles();
    const orgId = text(options.organizationId || options.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    const branchId = text(options.branchId) || 'default';
    const sourceId = text(obj(options.target).source_id);
    const state = { model: null, templates: [], fields: [], rules: [], source: { id: sourceId, name: '' }, revision: 0, routingOn: true, read: null,
      draft: null, original: '', advanced: false, readOnly: false, denied: false, ask: null, note: '', error: '', saving: false, saved: false, destroyed: false };
    Object.assign(state, { picking: null, openRule: null, moreFields: false });
    el.classList.add('fmae', 'is-routing');
    if (options.compact === true) el.classList.add('is-compact');
    applyStyle(el, options.style);
    el.innerHTML = `<div class="fmae-loading">${esc(L('ae_loading', 'Opening…'))}</div>`;

    const pipelines = () => state.templates.filter((t) => t.enabled !== false && !t.archived_at && state.model.stagesOf(t.definition).length);
    const templateOf = (id) => state.templates.find((t) => t.id === id) || null;
    const stagesOf = (id) => templateOf(id) ? state.model.stagesOf(templateOf(id).definition) : [];
    const fieldOf = (path) => state.fields.find((f) => f.path === path) || { path, label: path, type: 'text' };
    const sourceName = () => text(state.source.name) || sourceId;
    /** The stage leads land in: the rule's own, else the server's entry stage, else the pipeline's first. */
    const landing = (p) => p.stage_id || (stagesOf(p.template_id).some((st) => text(st.id) === p.entry_stage) ? p.entry_stage : text(stagesOf(p.template_id)[0]?.id));

    function accept(answer){
      const a = obj(obj(answer).routing || answer);
      state.source = { id: sourceId, name: text(obj(a.source).label || obj(a.source).name) };
      state.revision = Number(a.revision || 0);
      state.routingOn = a.routing_on !== false;
      // What happens next: the organization rules on lead.received that run for this source's leads (inventory entries).
      state.rules = arr(a.rules).filter((r) => text(r?.ref));
      state.draft = routingDraft(a);
      state.read = routingDraft(a);
      state.original = JSON.stringify(routingBody(state.draft));
      state.advanced = state.draft.branches.length > 0;
      state.ask = null; state.note = '';
    }
    async function load(){
      state.model = await needModel();
      let routing;
      try { [routing] = await Promise.all([api().request(routingPath(orgId, sourceId)), readTemplates(orgId, branchId).then((t) => { state.templates = t; })]); }
      catch (error) { if ([401, 403].includes(Number(error?.status))) { state.readOnly = true; state.denied = true; return; } throw error; }
      accept(routing);
      try {
        const answer = obj(await api().request(routingPath(orgId, sourceId, 'fields')));
        const tags = arr(answer.tags).map((t) => text(t?.tag)).filter(Boolean);
        // What says which source a lead is from cannot be a branch condition (the server refuses it): lead_source.source_id
        // always, and lead_source.kind for a source the catalog does not know ("raw:<kind>"), which is that kind.
        const notConditions = new Set(['lead_source.source_id', ...(sourceId.startsWith('raw:') ? ['lead_source.kind'] : [])]);
        state.fields = arr(answer.fields).map((f) => ({ ...f, path: text(f.key || f.path), samples: arr(f.samples).length ? f.samples : (text(f.group) === 'tags' ? tags : []) })).filter((f) => f.path && !notConditions.has(f.path));
        if (!state.fields.some((f) => f.path === 'tags') && tags.length) state.fields.push({ path: 'tags', key: 'tags', label: L('ae_r_tags', 'Tags'), group: 'tags', type: 'text', samples: tags });
      } catch (_) { state.fields = []; }
    }

    // ---- Words ----
    function placeWords(p){
      if (p.entry === 'unscoped') return L('ae_r_stay', 'stay new {leads}', { leads: words.leads() });
      const t = templateOf(p.template_id);
      const stages = stagesOf(p.template_id);
      const stage = stages.find((s) => text(s.id) === landing(p));
      return [text(t?.name || p.template_id), text(stage?.title)].filter(Boolean).join(' › ') || L('ae_r_nowhere', 'nowhere yet');
    }
    function valueWords(c){
      const f = fieldOf(c.field);
      const option = arr(f.options).find((o) => String(o?.value ?? o) === String(c.value));
      return text(option?.label ?? (Array.isArray(c.value) ? c.value.join(', ') : c.value));
    }
    function conditionWords(c){
      const f = fieldOf(c.field), label = lower(text(f.label) || c.field), kind = routeKind(f);
      if (kind === 'boolean') return String(c.value) === 'false' ? L('ae_r_bool_no', 'not {field}', { field: label }) : label;
      // A form's number question may carry a unit (years): "roof age is over 20 years".
      const unit = kind === 'number' && !NO_VALUE.has(c.operator) ? text(f.unit) : '';
      return [label, operatorLabel(c.operator), NO_VALUE.has(c.operator) ? '' : valueWords(c), unit].filter(Boolean).join(' ');
    }
    const sentence = (key, fallback, values, place) => place.entry === 'unscoped' ? L(`${key}_stay`, fallback.replace('go to {place}', '{place}'), values) : L(key, fallback, values);
    function summaryLines(){
      const d = state.draft, lines = [];
      lines.push(sentence('ae_r_default_line', 'New {leads} from {source} go to {place}.', { leads: words.leads(), source: sourceName(), place: placeWords(d.default) }, d.default));
      for (const b of d.branches) {
        if (!b.enabled || !b.formula.conditions.length) continue;
        const joiner = b.formula.match === 'any' ? ` ${L('ae_r_or', 'or')} ` : ` ${L('ae_r_and', 'and')} `;
        lines.push(sentence('ae_r_branch_line', 'If {conditions}, they go to {place}.', { conditions: b.formula.conditions.map(conditionWords).join(joiner), place: placeWords(b) }, b));
      }
      return lines;
    }
    // The sentence the form reads as: shown when it cannot be changed, otherwise kept for screen readers (the visible
    // form is the same sentence, with its parts as pills).
    function summaryHtml(visible){
      const lines = summaryLines().map((line) => `<p>${esc(line)}</p>`).join('');
      if (!visible) return `<div class="fmae-sr" data-ae-summary>${lines}</div>`;
      const mark = '<span class="fam-marks" aria-hidden="true"><i class="fas fa-arrow-right-to-bracket"></i><i class="fas fa-route"></i></span>';
      return `<div class="fmae-summary" data-ae-summary>${mark}<div class="fmae-summary-text">${lines}</div></div>`;
    }

    // ---- Drawing ----
    function placeHtml(p, at){
      const pipelineOptions = pipelines().map((t) => `<option value="${esc(t.id)}" ${p.entry === 'scope' && t.id === p.template_id ? 'selected' : ''}>${esc(t.name || t.id)}</option>`).join('');
      const stay = `<option value="__unscoped" ${p.entry === 'unscoped' ? 'selected' : ''}>${esc(L('ae_r_stay_new', 'New {leads}', { leads: words.leads() }))}</option>`;
      const stages = p.entry === 'scope' ? stagesOf(p.template_id) : [];
      const stageSelect = stages.length ? `<select data-ae-r-stage="${at}" aria-label="${esc(L('ae_stage', 'Stage'))}">${stages.map((s, i) => `<option value="${esc(s.id)}" ${text(s.id) === landing(p) ? 'selected' : ''}>${esc(s.title)}</option>`).join('')}</select>` : '';
      return `<select data-ae-r-pipeline="${at}" aria-label="${esc(L('ae_pipeline', 'Pipeline'))}">${pipelineOptions}${stay}</select>${stageSelect ? `<span class="fmae-word" aria-hidden="true">›</span>${stageSelect}` : ''}`;
    }
    function valueHtml(c, i, k){
      const f = fieldOf(c.field), kind = routeKind(f), at = `${i}.${k}`;
      if (NO_VALUE.has(c.operator)) return '';
      if (kind === 'boolean') return `<select data-ae-r-value="${at}" aria-label="${esc(L('ae_r_value', 'Value'))}"><option value="true" ${String(c.value) !== 'false' ? 'selected' : ''}>${esc(L('ae_r_yes', 'Yes'))}</option><option value="false" ${String(c.value) === 'false' ? 'selected' : ''}>${esc(L('ae_r_no', 'No'))}</option></select>`;
      if (arr(f.options).length) return `<select data-ae-r-value="${at}" aria-label="${esc(L('ae_r_value', 'Value'))}"><option value=""></option>${arr(f.options).map((o) => { const value = o?.value ?? o; return `<option value="${esc(value)}" ${String(value) === String(c.value) ? 'selected' : ''}>${esc(o?.label ?? value)}</option>`; }).join('')}</select>`;
      const type = kind === 'number' ? 'number' : kind === 'date' ? 'date' : 'text';
      const sample = arr(f.samples).map(String).filter(Boolean)[0];
      return `<input type="${type}" data-ae-r-value="${at}" value="${esc(Array.isArray(c.value) ? c.value.join(', ') : c.value)}" ${sample ? `placeholder="${esc(L('ae_r_eg', 'e.g. {value}', { value: sample }))}"` : ''} aria-label="${esc(L('ae_r_value', 'Value'))}">`;
    }
    function fieldChipsHtml(i){
      if (!state.fields.length) return `<p class="fmae-note">${esc(L('ae_r_no_fields', 'No leads from this source yet, so there is nothing to check.'))}</p>`;
      // The most useful first (rankRouteFields); the rest wait behind "More fields".
      const ranked = rankRouteFields(state.fields), rest = Math.max(0, ranked.length - ROUTE_FIELDS_FIRST);
      const shown = state.moreFields || rest <= 1 ? ranked : ranked.slice(0, ROUTE_FIELDS_FIRST);
      const toggle = rest > 1 ? `<button type="button" class="fmae-chip fmae-chip-more" data-ae-r-more="${i}" aria-expanded="${state.moreFields ? 'true' : 'false'}">${esc(state.moreFields ? L('ae_r_fewer_fields', 'Fewer fields') : L('ae_r_more_fields', 'More fields ({count})', { count: rest }))}</button>` : '';
      return `<div><p class="fmae-chips-label">${esc(L('ae_r_pick', 'When this is true'))}</p><div class="fmae-chips" data-ae-r-fields="${i}">${shown.map((f) => {
        const samples = routeKind(f) === 'boolean' ? [] : arr(f.samples).map(String).filter(Boolean).slice(0, 1).map((v) => v.length > 20 ? `${v.slice(0, 19)}…` : v);
        return `<button type="button" class="fmae-chip" data-ae-r-add="${i}" data-ae-r-path="${esc(f.path)}">${esc(f.label || f.path)}${samples.length ? ` <span class="fmae-sample">${esc(samples.join(', '))}</span>` : ''}</button>`;
      }).join('')}${toggle}</div></div>`;
    }
    const othersWords = (b) => b.others.includes('*') ? L('ae_r_shared_all', 'This rule routes every source.') : L('ae_r_shared_some', 'This rule also routes {names}.', { names: b.others.join(', ') || L('ae_r_other_sources', 'other sources') });
    function branchHtml(b, i){
      const count = state.draft.branches.length, conds = b.formula.conditions;
      const joiner = `<span class="fmae-word">${esc(b.formula.match === 'any' ? L('ae_r_or', 'or') : L('ae_r_and', 'and'))}</span>`;
      const conditions = conds.map((c, k) => {
        const f = fieldOf(c.field), ops = ROUTE_OPERATORS[routeKind(f)].includes(c.operator) ? ROUTE_OPERATORS[routeKind(f)] : [c.operator, ...ROUTE_OPERATORS[routeKind(f)]];
        return `<span class="fmae-cond" data-ae-r-cond="${i}.${k}"><span class="fmae-cond-field">${esc(f.label || c.field)}</span><select data-ae-r-op="${i}.${k}" aria-label="${esc(L('ae_r_op', 'How'))}">${ops.map((op) => `<option value="${op}" ${op === c.operator ? 'selected' : ''}>${esc(operatorLabel(op))}</option>`).join('')}</select>${valueHtml(c, i, k)}<button type="button" class="fmae-btn is-small is-ghost" data-ae-r-drop="${i}.${k}" aria-label="${esc(L('ae_r_drop', 'Remove this condition'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>`;
      }).join(joiner);
      const picking = !conds.length || state.picking === i;
      const tools = `<span class="fmae-route-tools">${i > 0 ? `<button type="button" class="fmae-btn is-small is-ghost" data-ae-r-up="${i}" aria-label="${esc(L('ae_r_up', 'Check this one earlier'))}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button>` : ''}${i < count - 1 ? `<button type="button" class="fmae-btn is-small is-ghost" data-ae-r-down="${i}" aria-label="${esc(L('ae_r_down', 'Check this one later'))}"><i class="fas fa-arrow-down" aria-hidden="true"></i></button>` : ''}<button type="button" class="fmae-btn is-small is-ghost" data-ae-r-remove="${i}" aria-label="${esc(L('ae_r_remove', 'Remove this branch'))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button></span>`;
      return `<li class="fmae-branch" data-ae-r-branch="${i}"${b.title ? ` title="${esc(b.title)}"` : ''}>
        <div class="fmae-route-line"><span class="fmae-word">${esc(L('ae_r_when', 'When'))}</span>${conditions || `<span class="fmae-word">…</span>`}${conds.length && !picking ? `<button type="button" class="fmae-link" data-ae-r-and="${i}"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('ae_r_and', 'and'))}</button>` : ''}</div>
        <div class="fmae-route-line"><span class="fmae-word">${esc(L('ae_r_goes_lower', 'goes to'))}</span>${placeHtml(b, i)}${tools}</div>
        ${picking ? fieldChipsHtml(i) : ''}
        ${b.shared ? `<div class="fmae-shared" data-ae-r-shared="${i}"><i class="fas fa-link" aria-hidden="true"></i><span class="fmae-grow">${esc(othersWords(b))} ${esc(L('ae_r_shared_change', 'Changing it here gives this source its own copy.'))}</span></div>` : ''}
      </li>`;
    }
    function askHtml(){
      const names = state.ask.map((b) => b.title || L('ae_r_a_rule', 'a rule')).join(', ');
      return `<div class="fmae-ask" data-ae-r-ask role="group" aria-labelledby="fmaeSplit">
        <h4 id="fmaeSplit">${esc(L('ae_r_split_q', 'Give {source} its own copy of {names}?', { source: sourceName(), names }))}</h4>
        <p class="fmae-note">${esc(L('ae_r_split_body', 'That rule also routes other sources. Saving makes a copy for this source with your change; the others keep the rule as it is.'))}</p>
        <div class="fmae-foot"><button type="button" class="fmae-btn" data-ae-r-split-no>${esc(L('ae_cancel', 'Cancel'))}</button><button type="button" class="fmae-btn is-primary" data-ae-r-split-yes>${esc(L('ae_r_split_yes', 'Split and save'))}</button></div>
      </div>`;
    }
    /** The organization rules that run next for these leads (assign, tag, tell someone), each opening by its ref. */
    function nextHtml(){
      if (!state.rules.length) return '';
      return `<div data-ae-r-next><p class="fmae-chips-label">${esc(L('ae_r_then_label', 'Then'))}</p><ul class="fmae-next">${state.rules.map((r) => {
        const w = obj(r.words), then = arr(w.then).length ? arr(w.then) : arr(r.then);
        const line = [text(w.when || r.when), then.map(text).filter(Boolean).join('; ')].filter(Boolean).join(': ');
        const open = state.openRule === r.ref;
        return `<li data-ae-r-rule="${esc(r.ref)}"><button type="button" class="fmae-next-item" data-ae-r-toggle="${esc(r.ref)}" aria-expanded="${open ? 'true' : 'false'}"><span class="fmae-next-title">${esc(text(r.title) || line || r.ref)}</span>${r.enabled === false ? `<span class="fmae-tag">${esc(L('ae_off', 'off'))}</span>` : ''}${text(r.match) === 'every_source' ? `<span class="fmae-next-badge">${esc(L('ae_r_every_source_tag', 'every source'))}</span>` : ''}<i class="fas fa-chevron-${open ? 'up' : 'down'}" aria-hidden="true" style="font-size:10px;color:var(--ae-muted-c)"></i></button>${open ? `<div class="fmae-next-more"><span>${esc(line || text(r.title))}</span><button type="button" class="fmae-link" data-ae-r-open="${esc(r.ref)}">${esc(L('ae_r_open', 'Open'))}</button></div>` : ''}</li>`;
      }).join('')}</ul></div>`;
    }
    const isDirty = () => JSON.stringify(routingBody(state.draft)) !== state.original;
    function draw(){
      if (state.destroyed) return;
      if (state.denied) { el.innerHTML = `<p class="fmae-readonly" data-ae-readonly><i class="fas fa-lock" aria-hidden="true"></i>${esc(L('ae_r_denied', 'Where new {leads} go is set by people with company settings access.', { leads: words.leads() }))}</p>`; return; }
      const d = state.draft;
      if (state.readOnly) { el.innerHTML = `${summaryHtml(true)}<p class="fmae-readonly" data-ae-readonly><i class="fas fa-lock" aria-hidden="true"></i>${esc(L('ae_read_only', 'You can see this automation. Changing it needs company settings access.'))}</p>`; return; }
      const dirty = isDirty();
      el.innerHTML = `${summaryHtml()}
        ${state.routingOn ? '' : `<p class="fmae-note" data-ae-r-off><i class="fas fa-circle-info" aria-hidden="true"></i> ${esc(L('ae_r_off_short', 'Conditions apply once lead routing is on (Views settings › Who gets leads).'))}</p>`}
        ${state.advanced ? `<ol class="fmae-branches" data-ae-r-branches>${d.branches.map(branchHtml).join('')}</ol>` : ''}
        <div class="fmae-route-line" data-ae-r-default><span class="fmae-word">${esc(state.advanced ? L('ae_r_otherwise_goes', 'Otherwise goes to') : L('ae_r_goes', 'Goes to'))}</span>${placeHtml(d.default, 'default')}${!d.default.own ? `<span class="fmae-tag" data-ae-r-default-shared title="${esc(L('ae_r_default_org', 'This is your company’s default for every source. Changing it here sets this source’s own.'))}">${esc(L('ae_r_company_default', 'company default'))}</span>` : ''}</div>
        <div><button type="button" class="fmae-link" data-ae-r-branch-add><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('ae_r_add_condition', 'Add a condition'))}</button></div>
        ${nextHtml()}
        ${state.note ? `<p class="fmae-note" data-ae-note><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> ${esc(state.note)}</p>` : ''}
        ${state.error ? `<p class="fmae-error" role="alert" data-ae-error>${esc(state.error)}</p>` : ''}
        ${state.ask ? askHtml() : `<div class="fmae-foot">${state.saved && !dirty ? `<span class="fmae-note fmae-grow" data-ae-saved>${esc(L('ae_saved', 'Saved.'))}</span>` : '<span class="fmae-grow"></span>'}<button type="button" class="fmae-btn is-primary" data-ae-save ${state.saving || !dirty ? 'disabled' : ''}>${esc(state.saving ? L('ae_saving', 'Saving…') : L('ae_save', 'Save'))}</button></div>`}`;
    }
    const redrawSummary = () => { const box = el.querySelector('[data-ae-summary]'); if (box) box.outerHTML = summaryHtml(); const save = el.querySelector('[data-ae-save]'); if (save && !state.saving) save.disabled = !isDirty(); };
    const placeAt = (at) => at === 'default' ? state.draft.default : state.draft.branches[Number(at)];
    const condAt = (at) => { const [i, k] = String(at).split('.').map(Number); return state.draft.branches[i]?.formula.conditions[k]; };
    const touched = () => { state.saved = false; state.error = ''; state.ask = null; };

    el.addEventListener('input', (event) => {
      const t = event.target; if (!state.draft) return;
      if (t.dataset.aeRValue !== undefined && t.tagName === 'INPUT') { const c = condAt(t.dataset.aeRValue); if (!c) return; c.value = t.type === 'number' ? (t.value === '' ? '' : Number(t.value)) : t.value; }
      else return;
      touched(); redrawSummary();
    });
    el.addEventListener('change', (event) => {
      const t = event.target; if (!state.draft) return;
      if (t.dataset.aeRPipeline !== undefined) { const p = placeAt(t.dataset.aeRPipeline); if (!p) return; if (t.value === '__unscoped') { p.entry = 'unscoped'; p.template_id = ''; p.stage_id = ''; } else { p.entry = 'scope'; p.template_id = t.value; p.stage_id = text(stagesOf(t.value)[0]?.id); p.entry_stage = ''; } }
      else if (t.dataset.aeRStage !== undefined) { const p = placeAt(t.dataset.aeRStage); if (p) p.stage_id = t.value; }
      else if (t.dataset.aeROp !== undefined) { const c = condAt(t.dataset.aeROp); if (c) { c.operator = t.value; if (NO_VALUE.has(c.operator)) c.value = ''; } }
      else if (t.dataset.aeRValue !== undefined && t.tagName === 'SELECT') { const c = condAt(t.dataset.aeRValue); if (c) c.value = routeKind(fieldOf(c.field)) === 'boolean' ? t.value === 'true' : t.value; touched(); redrawSummary(); return; }
      else return;
      state.picking = null; touched(); draw();
    });
    el.addEventListener('click', (event) => {
      const t = event.target.closest('button'); if (!t || !el.contains(t) || !state.draft || t.disabled) return;
      const d = state.draft;
      if (t.dataset.aeRMore !== undefined) { state.moreFields = !state.moreFields; draw(); el.querySelector(`[data-ae-r-more="${t.dataset.aeRMore}"]`)?.focus?.(); return; }
      if (t.dataset.aeRToggle !== undefined) { state.openRule = state.openRule === t.dataset.aeRToggle ? null : t.dataset.aeRToggle; draw(); el.querySelector(`[data-ae-r-toggle="${t.dataset.aeRToggle}"]`)?.focus?.(); return; }
      if (t.dataset.aeRAnd !== undefined) { state.picking = Number(t.dataset.aeRAnd); draw(); el.querySelector(`[data-ae-r-fields="${t.dataset.aeRAnd}"] [data-ae-r-add]`)?.focus?.(); return; }
      if (t.matches('[data-ae-r-branch-add]')) { state.picking = d.branches.length; d.branches.push({ id: `new_${shortId()}`, rule_id: '', title: '', description: '', enabled: true, formula: { match: 'all', conditions: [] }, entry: d.default.entry, template_id: d.default.template_id, stage_id: d.default.stage_id, shared: false, others: [], original: '' }); state.advanced = true; }
      else if (t.dataset.aeRAdd !== undefined) {
        const b = d.branches[Number(t.dataset.aeRAdd)], f = fieldOf(t.dataset.aeRPath), kind = routeKind(f); if (!b) return;
        const sample = arr(f.samples)[0];
        // The server takes "all" or a single rule: a second condition makes it "all".
        if (b.formula.conditions.length) b.formula.match = 'all';
        b.formula.conditions.push({ field: f.path, operator: ROUTE_OPERATORS[kind][0], value: kind === 'boolean' ? true : kind === 'number' ? (Number.isFinite(Number(sample)) && text(sample) !== '' ? Number(sample) : '') : arr(f.options).length ? text(arr(f.options)[0]?.value ?? arr(f.options)[0]) : (sample ?? '') });
      }
      else if (t.dataset.aeRDrop !== undefined) { const [i, k] = t.dataset.aeRDrop.split('.').map(Number); d.branches[i]?.formula.conditions.splice(k, 1); }
      else if (t.dataset.aeRRemove !== undefined) { d.branches.splice(Number(t.dataset.aeRRemove), 1); state.picking = null; if (!d.branches.length) state.advanced = false; }
      else if (t.dataset.aeRUp !== undefined) { state.picking = null; const i = Number(t.dataset.aeRUp); [d.branches[i - 1], d.branches[i]] = [d.branches[i], d.branches[i - 1]]; }
      else if (t.dataset.aeRDown !== undefined) { state.picking = null; const i = Number(t.dataset.aeRDown); [d.branches[i + 1], d.branches[i]] = [d.branches[i], d.branches[i + 1]]; }
      else if (t.dataset.aeROpen) {
        const ref = t.dataset.aeROpen;
        if (typeof options.onOpenAutomation === 'function') options.onOpenAutomation(ref);
        else root.FirstMateAutomationEditor.open({ organizationId: orgId, branchId, target: { ref }, style: options.style });
        return;
      }
      else if (t.matches('[data-ae-r-split-yes]')) { save(true); return; }
      else if (t.matches('[data-ae-r-split-no]')) { state.ask = null; draw(); return; }
      else if (t.matches('[data-ae-save]')) { save(false); return; }
      else return;
      touched(); draw();
      if (t.dataset.aeRAdd !== undefined) [...el.querySelectorAll(`[data-ae-r-branch="${t.dataset.aeRAdd}"] .fmae-cond [data-ae-r-value]`)].pop()?.focus?.();
    });
    async function save(split){
      const problem = routingProblem(state.draft);
      if (problem) { state.error = problem; draw(); return; }
      const changed = sharedChanges(state.draft, state.read);
      if (changed.length && !split) { state.ask = changed; state.error = ''; draw(); return; }
      state.saving = true; state.error = ''; state.ask = null; draw();
      try {
        const body = { ...routingBody(state.draft), expected_revision: state.revision, ...(split ? { split: true } : {}) };
        const answer = await api().request(routingPath(orgId, sourceId), { method: 'PUT', body });
        accept(answer); state.saved = true;
        try { options.onSaved?.({ source_id: sourceId, routing: obj(answer).routing || answer }); } catch (error) { console.warn('[automation-editor] onSaved failed', error); }
      } catch (error) {
        const status = Number(error?.status), data = obj(error?.data), code = text(data.error || data.code || error?.code);
        if (status === 409 && code === 'routing_rule_shared') { const id = text(data.rule_id || obj(data.details).rule_id); state.ask = state.read.branches.filter((b) => b.rule_id === id); if (!state.ask.length) state.ask = [{ title: '' }]; }
        else state.error = status === 409 ? L('ae_r_conflict', 'Someone else changed lead routing. Close and open it again to see theirs.')
          : status === 403 ? L('ae_read_only', 'You can see this automation. Changing it needs company settings access.')
          : text(arr(obj(data.details).errors)[0] || data.message || error?.message) || L('ae_save_failed', 'It could not be saved.');
      } finally { state.saving = false; draw(); }
    }

    const ready = load().then(() => draw(), (error) => { el.innerHTML = `<p class="fmae-error" role="alert">${esc(text(error?.message) || L('ae_load_failed', 'The automation editor could not be loaded.'))}</p>`; throw error; });
    ready.catch(() => {});
    return {
      ready,
      /** The agent's draft (source_routing_fill's `source_routing_draft`, the PUT body): applied, not saved. */
      applyDraft(draft, note){
        if (!state.draft || state.readOnly) return;
        const raw = obj(draft), current = state.draft.default;
        const next = routingDraft({ branches: raw.branches, default: raw.default ? { then: obj(raw.default).then } : null }, state.draft);
        // null: the organization's default (as known when read); { then }: this source's own.
        if (!raw.default) next.default = current.orgPlace ? { ...placeOf(JSON.parse(current.orgPlace)), entry_stage: current.entry_stage, own: false, orgPlace: current.orgPlace, rule_id: '' } : { ...current };
        state.draft = next; state.advanced = next.branches.length > 0; state.note = text(note); touched(); draw();
      },
      context(){
        if (!state.draft) return {};
        // Places as ids (template_id/stage_id) so the agent can send them back; names for everything else.
        const at = (p) => p.entry === 'unscoped' ? 'unscoped' : `${p.template_id}/${landing(p)}`;
        const branches = state.draft.branches.map((b, i) => `${i + 1}. ${b.rule_id || 'new'}${b.shared ? ' (shared)' : ''}: ${b.formula.conditions.map((c) => `${c.field} ${c.operator} ${NO_VALUE.has(c.operator) ? '' : JSON.stringify(c.value)}`.trim()).join(b.formula.match === 'any' ? ' or ' : ' and ') || 'every lead'} -> ${at(b)}`).join('; ');
        const cut = (v) => text(v).slice(0, 200);
        return {
          sr_source_id: sourceId, sr_revision: state.revision, sr_mode: state.readOnly ? 'read_only' : 'edit', sr_now: cut(summaryLines().join(' ')),
          sr_default: cut(`${at(state.draft.default)} (${state.draft.default.own ? "this source's own" : "the organization's default: send default null to keep it"})`),
          sr_branches: cut(branches || 'none'),
          sr_pipelines: cut(pipelines().map((t) => `${t.id}=${text(t.name)}: ${stagesOf(t.id).map((st) => text(st.id)).join(',')}`).join('; ')),
          sr_fields: cut(state.fields.map((f) => `${f.path}=${f.label}`).join(', '))
        };
      },
      refresh(){ if (state.draft || state.denied) draw(); },
      destroy(){ state.destroyed = true; el.innerHTML = ''; el.classList.remove('fmae', 'is-routing', 'is-compact'); }
    };
  }

  const isNarrow = (el) => (el?.getBoundingClientRect?.().width || root.innerWidth) < 720;
  /** The conversation key: the person's own conversation about this automation (a ref), or a new one each time. */
  const keyOf = (target) => text(target.ref) ? text(target.ref).toUpperCase() : `new.${text(target.scope_template_id) || 'leads'}.${text(target.stage_id) || 'any'}.${shortId()}`.replace(/[^a-z0-9_.:-]/gi, '_').slice(0, 110);

  /**
   * A compact form tells the page's assistant what it shows (ui_context `automation_editor`) and takes the drafts the
   * agent fills (`automation_draft`). The newest compact form on the page is the one it fills.
   */
  const hooked = [];
  /**
   * `kind`: 'automation' (ui_context automation_editor, the automation_draft render) or 'routing' (ui_context
   * source_routing, the source_routing_draft render for this source: source_routing_fill, crm/source-routing-agent.ts).
   */
  function hookAssistant(formOf, kind = 'automation', sourceId = ''){
    const A = root.PlatformAssistant;
    if (!A?.provideContext || !A?.watchTurns) return () => {};
    const entry = { formOf, kind };
    hooked.push(entry);
    const current = () => hooked.filter((e) => e.kind === kind).at(-1) === entry;
    const key = kind === 'routing' ? 'source_routing' : 'automation_editor';
    const stopContext = A.provideContext(key, () => {
      if (!current()) return undefined;
      const context = formOf()?.context?.() || {};
      if (!Object.keys(context).length) return undefined;
      return kind === 'routing' ? (context.sr_mode === 'read_only' ? undefined : context) : { ...context, ae_compact: true };
    });
    const stopTurns = A.watchTurns((phase, message) => {
      if (phase !== 'done' || !current()) return;
      const render = arr(message?.data?.renders).find((r) => kind === 'routing' ? r?.type === 'source_routing_draft' && text(r.source_id) === sourceId : r?.type === DRAFT_RENDER);
      if (render) formOf()?.applyDraft(render.draft, render.note);
    });
    return () => { stopContext?.(); stopTurns?.(); const i = hooked.indexOf(entry); if (i >= 0) hooked.splice(i, 1); };
  }

  /** Draws the editor in `el`: the agentic flow when the agent is on and available, else the form alone. */
  function mountIn(el, options, { inSheet = false, close = null } = {}){
    ensureStyles();
    const orgId = text(options.organizationId || options.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
    if (!orgId) throw new Error('An organization is required.');
    const target = obj(options.target);
    let form = null, player = null, watch = null, destroyed = false, failed = false, unhookSolo = () => {};
    const routing = !!text(target.source_id);
    const makeForm = (host, extra) => routing ? createRoutingForm(host, options) : createForm(host, options, extra);
    const solo = (headed) => {
      // The form alone is as tall as it is (a window, or the tray), never a near-empty full-size window.
      el.closest('.fmae-sheet')?.classList.add('is-solo');
      const box = document.createElement('div');
      box.className = 'fmae-solo';
      if (headed) box.innerHTML = `<div class="fmae-solo-head"><h2>${esc(routing ? L('ae_r_heading', 'Lead routing') : text(target.ref) ? L('ae_title_edit', 'Automation') : L('ae_title_new', 'New automation'))}</h2>${close ? `<button type="button" class="fmae-btn is-ghost" data-ae-close aria-label="${esc(L('ae_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}</div>`;
      const body = document.createElement('div');
      box.append(body); el.replaceChildren(box);
      box.querySelector('[data-ae-close]')?.addEventListener('click', () => close?.());
      form = makeForm(body);
      if (routing) unhookSolo = hookAssistant(() => form, 'routing', text(target.source_id));
    };
    // Compact: the form alone, no conversation and no window. The assistant, where it is open on the page, still fills it.
    if (options.compact === true) {
      const box = document.createElement('div');
      el.replaceChildren(box);
      form = makeForm(box);
      const unhook = routing ? hookAssistant(() => form, 'routing', text(target.source_id)) : hookAssistant(() => form);
      return {
        refresh(){ form?.refresh(); },
        get form(){ return form; },
        destroy(){ destroyed = true; unhook(); form?.destroy?.(); el.replaceChildren(); }
      };
    }
    const start = async () => {
      const key = keyOf(target);
      // The agent's conversation is asked for by the player itself (no question first): if it cannot open, the form alone.
      // Lead routing has no conversation of its own: the page's assistant fills it (source_routing_fill).
      // Also for someone who may only look: the agent explains it (its fill tool is refused there, server and form).
      const wantAgent = !routing && options.agent !== false && !!root.PlatformAssistant?.workspace && !!root.PlatformAPI?.request;
      if (!wantAgent) { if (!destroyed) solo(inSheet); return; }
      const Flow = root.FirstMateAgenticFlow?.open ? root.FirstMateAgenticFlow : await needPlayer().catch(() => null);
      if (!Flow || destroyed) { if (!destroyed) solo(inSheet); return; }
      // One form for the whole visit: a layout switch moves it, so what the person typed stays.
      const box = document.createElement('div');
      let say = null;
      form = createForm(box, options, { say: (message) => say?.(message) });
      const play = (wide) => {
        if (destroyed) return;
        if (player) { const old = player; player = null; try { old.close({ quiet: true }); } catch (_) {} }
        el.replaceChildren();
        el.dataset.aeLayout = wide ? 'side' : 'chat';
        // Wide (the box's own width, docs/architecture/automation-editor.md): the conversation on one side and the form
        // on the other, the form shown from the start. Narrow: the form in the conversation, as on a phone.
        el.closest('.fmae-sheet')?.classList.remove('is-solo');
        player = Flow.open(el, {
          orgId, flowId: FLOW_ID, subject: { automation_key: key }, inChat: !wide, phone: !wide, ...(wide ? { open: WIDGET } : {}),
          // Fast open: the opening line and the form with the window, the conversation behind them (one after another).
          // Not for someone the page already knows may only look: the opening this page knows is for making one, and
          // theirs (questions to ask, automations/editor.ts) comes with the conversation.
          fast: !mayOnlyLook(),
          onError(){ if (destroyed || failed) return; failed = true; const old = player; player = null; watch?.disconnect(); try { old?.close({ quiet: true }); } catch (_) {} form?.destroy?.(); solo(inSheet); },
          title: text(target.ref) ? L('ae_title_edit', 'Automation') : L('ae_title_new', 'New automation'),
          widgets: { [WIDGET]: {
            label: L('ae_widget', 'Automation'), size: 'normal', phone: 'inline',
            mount(host, ctx){ say = ctx?.say ? (message) => ctx.say(message) : null; host.replaceChildren(box); return { refresh(){ form?.refresh(); }, destroy(){ if (box.parentNode === host) box.remove(); } }; }
          } },
          getContext: () => form?.context?.() || {},
          onReply(message){
            const render = arr(message?.data?.renders).find((r) => r?.type === DRAFT_RENDER);
            if (render) setTimeout(() => form?.applyDraft(render.draft, render.note), 0);
          },
          onClose(){ if (!destroyed && player) close?.(); }
        });
      };
      // The box's own width decides (it is laid out: the overlay is in the page with its size before this runs), and a
      // later change across it switches the layout.
      if (destroyed) return;
      let wide = !isNarrow(el);
      play(wide);
      if (typeof ResizeObserver === 'function') {
        watch = new ResizeObserver(() => { const now = !isNarrow(el); if (now !== wide && !destroyed) { wide = now; play(wide); } });
        watch.observe(el);
      }
    };
    start().catch((error) => { if (!destroyed) el.innerHTML = `<p class="fmae-error" role="alert">${esc(text(error?.message) || L('ae_load_failed', 'The automation editor could not be loaded.'))}</p>`; });
    return {
      refresh(){ form?.refresh(); },
      get form(){ return form; },
      destroy(){ destroyed = true; unhookSolo(); watch?.disconnect(); const was = player; player = null; try { was?.close?.({ quiet: true }); } catch (_) {} form?.destroy?.(); el.replaceChildren(); delete el.dataset.aeLayout; }
    };
  }

  /** In place, for embedding (a form, a settings page): the host's own box, no window. */
  function mount(el, options = {}){
    if (!(el instanceof Element)) throw new Error('A host element is required.');
    return mountIn(el, options);
  }

  /**
   * Whether the page's own permissions say this person may only look at automations (no manage_company_settings). Only a
   * hint for what to draw first; the server decides. Unknown (no permissions on the page) is not "only look".
   */
  function mayOnlyLook(){
    const found = [root.Portal?.currentUser?.permissions, root.Portal?.permissions, root.__APP?.permissions].find((p) => p && typeof p === 'object' && Object.keys(p).length);
    return !!found && found['*'] !== true && found.manage_company_settings !== true;
  }

  let opened = 0;
  /** Over the page: a window when the overlay is wide, a bottom tray when it is narrow (the platform's tray pattern). */
  function open(options = {}){
    ensureStyles();
    const id = `fmae-${++opened}`;
    const overlay = document.createElement('div');
    overlay.className = 'fmae-overlay';
    overlay.dataset.fmaeOverlay = '';
    overlay.innerHTML = `<div class="fmae-frame"><div class="fmae-sheet" role="dialog" aria-modal="true" aria-label="${esc(L('ae_widget', 'Automation'))}" tabindex="-1"><div class="fmae-grab" aria-hidden="true"></div><div class="fmae-sheet-body"></div></div></div>`;
    const sheet = overlay.querySelector('.fmae-sheet');
    applyStyle(sheet, options.style);
    const before = document.activeElement;
    document.body.appendChild(overlay);
    let closed = false, view = null;
    const remove = () => { if (closed) return; closed = true; view?.destroy(); overlay.remove(); try { options.onClose?.(); } catch (_) {} if (before?.focus && before.isConnected) before.focus(); };
    const handle = root.Portal?.modals?.register?.(overlay, { id, closeOnBackdrop: true, onClose: remove });
    const close = () => (handle?.close ? handle.close('close') : remove());
    overlay.addEventListener('click', (event) => { if (event.target === overlay || event.target.classList?.contains('fmae-frame')) close(); });
    overlay.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !handle) { event.stopPropagation(); close(); } });
    view = mountIn(overlay.querySelector('.fmae-sheet-body'), options, { inSheet: true, close });
    requestAnimationFrame(() => overlay.classList.add('is-open'));
    sheet.focus({ preventScroll: true });
    return { el: overlay, close, get form(){ return view?.form; } };
  }

  /**
   * Which of a source's fields to offer first. One rule for every source, from the field's own words and samples:
   * the form's own questions, then what kind of lead it is (kind, provider, channel, type, category, service), then
   * tags, then the rest; ids, names of records, numbers, timestamps and billing state come last. Ties keep the
   * server's order. A server hint `rank` (lower first) wins when it is sent.
   */
  const ROUTE_USEFUL = /(^|_)(kind|provider|channel|type|category|categories|service|services|job|trade|reason|source|insurance|roof|damage|urgency|zip|postal|city|county|state_code)(_|$)/;
  const ROUTE_TECHNICAL = /(^|_)(id|ids|uuid|guid|name|number|phone|email|extension|ext|created|updated|at|time|timestamp|date|credit|charged|billing|token|hash|url|uri|locale|feedback|campaign|resource|state|ip|user_agent)(_|$)/;
  const looksTechnical = (v) => { const t = String(v ?? ''); return /^\+?\d{7,}$/.test(t) || /^\d{4}-\d{2}-\d{2}[ T]\d/.test(t) || t.includes('/') || /^[A-Z0-9_]{12,}$/.test(t); };
  function routeFieldRank(f){
    if (Number.isFinite(Number(f?.rank)) && f?.rank !== null && f?.rank !== '') return Number(f.rank);
    const key = String(f?.key || f?.path || '').toLowerCase(), last = key.split('.').pop() || '', group = String(f?.group || '');
    const samples = Array.isArray(f?.samples) ? f.samples : [];
    if (group === 'form') return 0;
    if (ROUTE_USEFUL.test(last)) return 1;
    if (group === 'tags') return 2;
    if (f?.type === 'date' || ROUTE_TECHNICAL.test(last) || (samples.length && samples.every(looksTechnical))) return 9;
    return samples.length ? 5 : 6;
  }
  /** The fields in the order to offer them (see routeFieldRank). */
  function rankRouteFields(fields){
    return (Array.isArray(fields) ? fields : []).map((f, i) => ({ f, i, r: routeFieldRank(f) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.f);
  }
  const ROUTE_FIELDS_FIRST = 5;

  root.FirstMateAutomationEditor = Object.freeze({ open, mount, preload, model: Object.freeze({ rankRouteFields, routingDraft, routingBody, routingProblem, sharedChanges, applyDraft, rowOf, problemOf, pushPreview, keyOf, blankForm, withDescription, findNode }) });
})();

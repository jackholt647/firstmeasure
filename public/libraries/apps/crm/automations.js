/* CRM settings › Automations: one place to see and change what happens automatically
 * (docs/architecture/crm.md, "Automations"). For a chosen pipeline it lists what happens to new
 * leads before any pipeline, the automations of every stage, and each stage's own.
 *
 * It stores nothing of its own and has no engine: everything it shows is configuration that
 * already exists, and everything it changes is saved through the routes Settings › Project
 * Scopes uses (the scope template, intake routing) and the organization rules route.
 *
 *   FirstMateCrmAutomations.mount(host, { orgId, branchId, target, toast, conditionEditor, openGeneral })
 *   FirstMateCrmAutomations.mount(host, { ..., editor: { where, stage_id, automation_id, rule_id }, onClose, upgradeControls })
 *     editor only: opens one automation (or a new one) and calls onClose({ saved }) instead of drawing the list. The
 *     Automations app (apps/automations/app.js, docs/architecture/automations-app.md) is where automations are listed;
 *     it opens this editor for the kinds the CRM makes.
 *   FirstMateCrmAutomations.open({ template_id, stage_id })      // set by the CRM app: goes to this screen
 *   FirstMateCrmAutomations.model                                // the pure functions, for tests
 *
 * An automation made here is a work item beside its stage's own work (`metadata.background`),
 * carrying a `sequence`: one step for "on entering the stage", several for a cadence. "Stop when
 * the customer replies" is an external trigger on that work item, so a reply ends the cadence and
 * nothing else. An automation for all stages is the same work item on every stage, sharing one id.
 */
(function(){
  'use strict';
  const SCRIPT_SRC = document.currentScript?.src || '';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const clone = (v) => v == null ? v : JSON.parse(JSON.stringify(v));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('crm', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const term = (key, fallback) => (key && globalThis.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const lower = (value) => text(value).toLowerCase();
  const shortId = () => Math.random().toString(36).slice(2, 10);
  const words = { lead: () => lower(term('crm.lead', 'lead')), leads: () => lower(term('crm.leads', 'leads')), stage: () => lower(term('work.stage', 'stage')), stages: () => lower(term('work.stages', 'stages')), pipeline: () => lower(term('crm.pipeline', 'pipeline')) };

  // ---- The model: pure functions over a scope template definition and the rules --------------

  const SMS = 'communications.sendSms.v1', EMAIL = 'communications.sendEmail.v1', CALL_LIST = 'crm.callLists.add.v1', TODO = 'work.createTodo.v1';
  /** The actions offered here: the list actions that have an unattended twin (docs/architecture/list-actions.md). */
  const ACTIONS = [
    { type: 'text', automation: SMS, icon: 'fa-comment-sms', label: () => L('auto_do_text', 'Send a text') },
    { type: 'email', automation: EMAIL, icon: 'fa-envelope', label: () => L('auto_do_email', 'Send an email') },
    { type: 'call_list', automation: CALL_LIST, icon: 'fa-phone', label: () => L('auto_do_call_list', 'Add to a call list') },
    { type: 'todo', automation: TODO, icon: 'fa-square-check', label: () => L('auto_do_todo', 'Add a to-do') }
  ];
  const actionType = (automation) => ACTIONS.find((a) => a.automation === automation)?.type || '';
  const present = (field) => ({ match: 'all', rules: [{ field, operator: 'is_present' }] });
  const slug = (value) => lower(value).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);

  const isStage = (node) => text(node?.terminology_key).endsWith('stage');
  /** The stages of a pipeline, in order. */
  function stagesOf(definition){
    const roots = arr(obj(obj(definition).work_plan).root_nodes);
    const marked = roots.flatMap((root) => isStage(root) ? [root] : arr(root.children).filter(isStage));
    return marked.length ? marked : roots.flatMap((root) => arr(root.children).filter((child) => child.actionable !== true));
  }
  const crmMark = (node) => obj(obj(node?.metadata).crm_automation);
  const isCrmAutomation = (node) => !!text(crmMark(node).id);

  const UNITS = [['minutes', 1], ['hours', 60], ['days', 1440], ['weeks', 10080]];
  /** A step's wait as one number and unit, the largest unit that divides it. */
  function waitParts(wait){
    const w = obj(wait);
    const minutes = Number(w.minutes || 0) + Number(w.hours || 0) * 60 + Number(w.days || 0) * 1440 + Number(w.weeks || 0) * 10080;
    if (!minutes) return { value: 0, unit: 'days' };
    for (const [unit, size] of [...UNITS].reverse()) if (minutes % size === 0) return { value: minutes / size, unit };
    return { value: minutes, unit: 'minutes' };
  }

  function actionForm(binding){
    const input = obj(binding?.input), type = actionType(text(binding?.automation));
    if (type === 'text') return { type, text: text(input.text) };
    if (type === 'email') return { type, subject: text(input.subject), text: text(input.text) };
    if (type === 'call_list') return { type, list_key: text(obj(input.list).key), list_title: text(obj(input.list).title) };
    if (type === 'todo') return { type, title: text(input.title) };
    return { type: 'other', automation: text(binding?.automation), raw: clone(binding) };
  }
  function actionBinding(form, index, previous){
    const id = text(previous?.id) || `a${index + 1}`;
    if (form.type === 'other') return clone(form.raw);
    // What the form does not edit (assignees on a to-do, a list's roles) is kept from the saved action.
    const keep = previous && actionType(text(previous.automation)) === form.type ? obj(previous.input) : {};
    if (form.type === 'text') return { id, automation: SMS, input: { ...keep, to: text(keep.to) || '{{project.contacts.0.phone}}', text: text(form.text) }, conditions: previous?.conditions || present('project.contacts.0.phone') };
    if (form.type === 'email') return { id, automation: EMAIL, input: { ...keep, to: text(keep.to) || '{{project.contacts.0.email}}', subject: text(form.subject), text: text(form.text) }, conditions: previous?.conditions || present('project.contacts.0.email') };
    if (form.type === 'call_list') { const title = text(form.list_title); return { id, automation: CALL_LIST, input: { ...keep, list: { ...obj(keep.list), key: text(form.list_key) || slug(title) || 'follow_up', title } } }; }
    return { id, automation: TODO, input: { ...keep, title: text(form.title) } };
  }

  /** The editor's form for an automation work item. */
  function readAutomation(node){
    const sequence = obj(node.sequence), mark = crmMark(node);
    return {
      id: text(mark.id), title: text(node.title), enabled: sequence.enabled !== false, all_stages: mark.all_stages === true,
      stop_on_reply: arr(node.external_triggers).some((trigger) => text(trigger.event) === 'communication.received'),
      steps: arr(sequence.steps).map((step) => ({
        id: text(step.id), wait: waitParts(step.wait), conditions: clone(step.conditions) || null,
        actions: arr(step.actions).map(actionForm), saved: clone(arr(step.actions))
      }))
    };
  }
  const nodeIdFor = (stageId, automationId) => `auto_${stageId}_${automationId}`.slice(0, 170);
  /** The work item an automation is saved as, on one stage. */
  function buildNode(form, stageId, previous){
    const usedSteps = new Set();
    const steps = arr(form.steps).map((step, index) => {
      let id = text(step.id) || `s${index + 1}`;
      while (usedSteps.has(id)) id = `s${shortId()}`;
      usedSteps.add(id);
      const value = Math.max(0, Number(step.wait?.value || 0)), unit = UNITS.some(([u]) => u === step.wait?.unit) ? step.wait.unit : 'days';
      const conditions = step.conditions && arr(step.conditions.rules).length ? clone(step.conditions) : null;
      return { id, ...(value ? { wait: { [unit]: value } } : {}), ...(conditions ? { conditions } : {}), actions: arr(step.actions).map((action, i) => actionBinding(action, i, arr(step.saved)[i])) };
    });
    const kept = arr(previous?.external_triggers).filter((trigger) => text(trigger.event) !== 'communication.received');
    return {
      ...(previous ? clone(previous) : {}),
      id: nodeIdFor(stageId, form.id), title: text(form.title) || L('auto_untitled', 'Automation'),
      terminology_key: 'work.task', actionable: false, show_in_todo_list: false,
      metadata: { ...obj(previous?.metadata), background: true, crm_automation: { id: form.id, all_stages: form.all_stages === true } },
      external_triggers: [...kept, ...(form.stop_on_reply ? [{ id: 'stop_on_reply', event: 'communication.received', transition: 'completed' }] : [])],
      sequence: { ...obj(previous?.sequence), enabled: form.enabled !== false, steps }
    };
  }
  const mapStages = (definition, change) => {
    const next = clone(definition), plan = obj(next.work_plan);
    const visit = (nodes) => arr(nodes).map((node) => isStage(node) ? change(node) : (Array.isArray(node.children) ? { ...node, children: visit(node.children) } : node));
    const marked = stagesOf(definition).some(isStage);
    plan.root_nodes = marked ? visit(plan.root_nodes) : arr(plan.root_nodes).map((root) => ({ ...root, children: arr(root.children).map((child) => child.actionable !== true ? change(child) : child) }));
    next.work_plan = plan;
    return next;
  };
  /** The definition without one automation, on every stage it is on. */
  function withoutAutomation(definition, automationId){
    return mapStages(definition, (stage) => ({ ...stage, children: arr(stage.children).filter((child) => text(crmMark(child).id) !== automationId) }));
  }
  /** The definition with an automation saved on one stage, or on every stage when the form says all stages. */
  function withAutomation(definition, form, stageId){
    const saved = new Map();
    for (const stage of stagesOf(definition)) for (const child of arr(stage.children)) if (text(crmMark(child).id) === form.id) saved.set(text(stage.id), child);
    const first = [...saved.values()][0];
    return mapStages(withoutAutomation(definition, form.id), (stage) => {
      const id = text(stage.id);
      if (!form.all_stages && id !== stageId) return stage;
      return { ...stage, children: [...arr(stage.children), buildNode(form, id, saved.get(id) || (first ? { ...first, id: undefined } : null))] };
    });
  }

  function actionWords(action){
    const quote = (value) => text(value) ? ` “${text(value).length > 70 ? `${text(value).slice(0, 69)}…` : text(value)}”` : '';
    if (action.type === 'text') return L('auto_w_text', 'text the customer{what}', { what: quote(action.text) });
    if (action.type === 'email') return L('auto_w_email', 'email the customer{what}', { what: quote(action.subject) });
    if (action.type === 'call_list') return L('auto_w_call_list', 'add to the call list{what}', { what: quote(action.list_title || action.list_key) });
    if (action.type === 'todo') return L('auto_w_todo', 'add the to-do{what}', { what: quote(action.title) });
    return text(action.title) || text(action.automation);
  }
  const waitWords = (wait) => {
    const n = Number(wait?.value || 0);
    const unit = { minutes: n === 1 ? L('auto_minute', 'minute') : L('auto_minutes', 'minutes'), hours: n === 1 ? L('auto_hour', 'hour') : L('auto_hours', 'hours'), days: n === 1 ? L('auto_day', 'day') : L('auto_days', 'days'), weeks: n === 1 ? L('auto_week', 'week') : L('auto_weeks', 'weeks') }[wait?.unit] || '';
    return `${n} ${unit}`;
  };
  /** An automation in words: when each step runs and what it does. */
  function describeAutomation(form, where){
    const entering = where === 'new_leads' ? L('auto_when_new_lead', 'When a new {lead} arrives', { lead: words.lead() }) : L('auto_when_enter', 'When a {lead} enters the {stage}', { lead: words.lead(), stage: words.stage() });
    const lines = arr(form.steps).map((step, index) => {
      const what = arr(step.actions).map(actionWords).join(L('auto_and', ' and '));
      const only = step.conditions && arr(step.conditions.rules).length ? L('auto_if', ' (only if its conditions match)') : '';
      const when = Number(step.wait?.value || 0) ? (index ? L('auto_then_after', 'then after {wait}', { wait: waitWords(step.wait) }) : L('auto_after', '{wait} after a {lead} enters the {stage}', { wait: waitWords(step.wait), lead: words.lead(), stage: words.stage() })) : (index ? L('auto_then', 'then') : entering);
      return `${when}: ${what}${only}`;
    });
    if (form.stop_on_reply) lines.push(L('auto_stops_reply', 'Stops when the customer replies.'));
    return lines;
  }

  const HOOKS = { onReady: () => L('auto_h_ready', 'is ready'), onStarted: () => L('auto_h_started', 'starts'), onCompleted: () => L('auto_h_completed', 'is completed'), onSkipped: () => L('auto_h_skipped', 'is skipped'), onCanceled: () => L('auto_h_canceled', 'is canceled'), onBlocked: () => L('auto_h_blocked', 'is blocked'), onDue: () => L('auto_h_due', 'is due'), onTimer: () => L('auto_h_timer', 'reaches a timer'), onCreated: () => L('auto_h_created', 'is created') };
  /** Automations a stage has that were not made here (Settings › Project Scopes, the assistant, a preset): read only, in words. */
  function otherAutomations(stage, catalog){
    const titles = new Map(arr(catalog?.actions).map((action) => [action.id, action.title]));
    const events = new Map(arr(catalog?.events).map((event) => [event.name, event.label || event.name]));
    const rows = [];
    const visit = (node, top) => {
      if (isCrmAutomation(node)) return;
      const name = top ? L('auto_this_stage', 'this {stage}', { stage: words.stage() }) : `“${text(node.title)}”`;
      for (const [key, list] of Object.entries(obj(node.automation_bindings))) for (const binding of arr(list)) {
        if (binding.compiled_from === 'sequence') continue;
        const form = actionForm(binding);
        const what = form.type === 'other' ? (titles.get(text(binding.automation)) || text(binding.automation)) : actionWords(form);
        const when = HOOKS[key] ? L('auto_o_when', 'When {name} {does}', { name, does: HOOKS[key]() }) : L('auto_o_event', 'On “{event}” for {name}', { event: events.get(key) || key, name });
        rows.push({ when, what, enabled: binding.enabled !== false });
      }
      if (arr(obj(node.sequence).steps).length) rows.push({ when: L('auto_o_sequence', 'A cadence on {name}', { name }), what: L('auto_o_steps', '{n} steps', { n: arr(node.sequence.steps).length }), enabled: obj(node.sequence).enabled !== false });
      for (const trigger of arr(node.external_triggers)) rows.push({ when: L('auto_o_trigger', 'On “{event}”', { event: events.get(text(trigger.event)) || text(trigger.event) }), what: L('auto_o_transition', '{name} is marked {status}', { name, status: text(trigger.transition) || 'completed' }), enabled: true });
      arr(node.children).forEach((child) => visit(child, false));
    };
    visit(stage, true);
    return rows;
  }
  /** A pipeline's automations grouped for the screen. */
  function pipelineView(definition, catalog){
    const stages = stagesOf(definition);
    const all = new Map();
    const perStage = stages.map((stage) => {
      const own = [];
      for (const child of arr(stage.children)) {
        if (!isCrmAutomation(child)) continue;
        const form = readAutomation(child);
        if (form.all_stages) { if (!all.has(form.id)) all.set(form.id, { form, stage_ids: [] }); all.get(form.id).stage_ids.push(text(stage.id)); }
        else own.push(form);
      }
      return { id: text(stage.id), title: text(stage.title), own, other: otherAutomations(stage, catalog) };
    });
    const whole = [];
    const titles = new Map(arr(catalog?.actions).map((action) => [action.id, action.title]));
    for (const [key, list] of Object.entries(obj(obj(definition.work_plan).automation_bindings))) for (const binding of arr(list)) {
      const form = actionForm(binding);
      whole.push({ when: HOOKS[key] ? L('auto_o_plan', 'When the {pipeline} {does}', { pipeline: words.pipeline(), does: HOOKS[key]() }) : L('auto_o_plan_event', 'On “{event}”', { event: key }), what: form.type === 'other' ? (titles.get(text(binding.automation)) || text(binding.automation)) : actionWords(form), enabled: binding.enabled !== false });
    }
    return { stages: perStage, all: [...all.values()].map((entry) => ({ ...entry, missing: stages.filter((stage) => !entry.stage_ids.includes(text(stage.id))).map((stage) => text(stage.title)) })), whole };
  }

  const NEW_LEAD_PREFIX = 'crm_new_lead_';
  const ruleActions = (rule) => [...(text(rule.automation) ? [{ id: text(rule.id), automation: rule.automation, input: rule.input }] : []), ...arr(rule.actions)];
  /** A new-lead automation made here, as the editor's form: one step, no waits. */
  function readLeadRule(rule){
    const actions = arr(rule.actions);
    return { id: text(rule.id).slice(NEW_LEAD_PREFIX.length), title: text(rule.title), enabled: rule.enabled !== false, all_stages: false, stop_on_reply: false,
      steps: [{ id: 's1', wait: { value: 0, unit: 'days' }, conditions: rule.conditions && arr(rule.conditions.rules).length ? clone(rule.conditions) : null, actions: actions.map(actionForm), saved: clone(actions) }] };
  }
  function buildLeadRule(form, previous){
    const step = arr(form.steps)[0] || { actions: [] };
    return { ...(previous ? clone(previous) : {}), id: `${NEW_LEAD_PREFIX}${form.id}`, enabled: form.enabled !== false, title: text(form.title) || L('auto_untitled', 'Automation'),
      explainer: L('auto_rule_explainer', 'Made in CRM settings › Automations.'), event: 'lead.received',
      conditions: step.conditions && arr(step.conditions.rules).length ? clone(step.conditions) : {},
      actions: arr(step.actions).map((action, i) => actionBinding(action, i, arr(step.saved)[i])) };
  }
  /** The rules that run when a lead arrives, each in words. */
  function leadRules(rules, catalog){
    const titles = new Map(arr(catalog?.actions).map((action) => [action.id, action.title]));
    return arr(rules).filter((rule) => text(rule.event) === 'lead.received').map((rule) => {
      const id = text(rule.id);
      const kind = id.startsWith(NEW_LEAD_PREFIX) ? 'own' : id.startsWith('crm_routing_') ? 'routing' : rule.library_default ? 'default' : 'rule';
      const flow = text(obj(obj(obj(rule.input).list).metadata).flow_id);
      const what = ruleActions(rule).map((action) => { const form = actionForm(action); return form.type === 'other' ? (titles.get(text(action.automation)) || text(action.automation)) : actionWords(form); });
      if (flow) what.push(L('auto_plays_flow', 'the call plays the flow “{flow}”', { flow }));
      return { id, kind, title: text(rule.title) || text(rule.explainer) || id, what: what.join(L('auto_and', ' and ')), conditional: Object.keys(obj(rule.conditions)).length > 0, enabled: rule.enabled !== false };
    });
  }
  /** A routing field by the name the CRM's filter chips give it. */
  const ROUTE_FIELDS = {
    'lead_source.kind': () => lower(term('crm.source_type', 'Source type')), 'lead_source.source_id': () => lower(term('crm.source', 'Source')),
    'lead_source.channel': () => L('auto_rf_channel', 'channel'), 'lead_source.provider': () => L('auto_rf_provider', 'provider'),
    'lead_source.received_local.hour': () => L('auto_rf_hour', 'the hour it arrives'), 'lead_source.received_local.weekday': () => L('auto_rf_weekday', 'the day it arrives'),
    address: () => L('auto_rf_address', 'address'), title: () => L('auto_rf_name', 'name')
  };
  const routeField = (field) => (ROUTE_FIELDS[text(field)] || ROUTE_FIELDS[`lead_source.${text(field)}`] || (() => text(field).replace(/^lead_source\./, '').replace(/[._]+/g, ' ')))();
  const routeValue = (value) => (Array.isArray(value) ? value : text(value).split(',')).map((item) => text(item).replace(/_/g, ' ')).filter(Boolean).join(L('auto_or', ' or '));
  const ROUTE_OPS = {
    equals: () => L('auto_op_is', 'is'), in: () => L('auto_op_is', 'is'), not_equals: () => L('auto_op_is_not', 'is not'), not_in: () => L('auto_op_is_not', 'is not'),
    contains: () => L('auto_op_contains', 'contains'), not_contains: () => L('auto_op_not_contains', 'does not contain'), starts_with: () => L('auto_op_starts', 'starts with'), ends_with: () => L('auto_op_ends', 'ends with'),
    greater_than: () => L('auto_op_gt', 'is more than'), greater_or_equal: () => L('auto_op_gte', 'is at least'), less_than: () => L('auto_op_lt', 'is less than'), less_or_equal: () => L('auto_op_lte', 'is at most'),
    before: () => L('auto_op_before', 'is before'), after: () => L('auto_op_after', 'is after')
  };
  /** A routing rule's conditions in words: "the source type is missed call". */
  function conditionWords(rule){
    const formula = obj(rule.formula), list = arr(formula.conditions);
    const one = (field, operator, value) => {
      const name = L('auto_the_field', 'the {field}', { field: routeField(field) });
      if (operator === 'is_present') return L('auto_op_present', '{field} is filled in', { field: name });
      if (operator === 'is_missing' || (operator === 'equals' && !routeValue(value))) return L('auto_op_missing', '{field} is empty', { field: name });
      return `${name} ${(ROUTE_OPS[operator] || (() => text(operator).replace(/_/g, ' ')))()} ${routeValue(value)}`.trim();
    };
    const parts = list.length ? list.map((c) => one(c.field, text(c.operator) || 'equals', c.value)) : Object.entries(obj(rule.conditions)).map(([field, value]) => one(field, 'equals', value));
    return parts.join(formula.match === 'any' ? L('auto_or', ' or ') : L('auto_and', ' and '));
  }
  /** What a message may name, as the engine's templates spell it (the project's first contact). */
  const PLACEHOLDERS = [['{{contact.first_name}}', () => L('auto_ph_first_name', 'First name')], ['{{contact.name}}', () => L('auto_ph_name', 'Full name')], ['{{contact.company}}', () => L('auto_ph_company', 'Company')]];

  const model = { ACTIONS, PLACEHOLDERS, stagesOf, isCrmAutomation, readAutomation, buildNode, withAutomation, withoutAutomation, describeAutomation, otherAutomations, pipelineView, leadRules, readLeadRule, buildLeadRule, conditionWords, waitParts, NEW_LEAD_PREFIX };

  // ---- The screen -----------------------------------------------------------------------------

  function ensureStyles(){
    if (document.getElementById('crm-automations-styles')) return;
    const link = document.createElement('link');
    link.id = 'crm-automations-styles'; link.rel = 'stylesheet';
    link.href = SCRIPT_SRC ? SCRIPT_SRC.replace(/automations\.js(\?.*)?$/, 'automations.css$1') : '../libraries/apps/crm/automations.css';
    document.head.appendChild(link);
  }
  const api = () => window.PlatformAPI;
  const v1 = (path) => `${location.origin}/v1/${path}`;
  const enc = encodeURIComponent;
  /** Fields a step's conditions may test: the project as the engine sees it (work/conditions.ts). */
  const conditionFields = () => [
    { key: 'project.lead_source.kind', label: L('auto_f_source', 'Where the lead came from'), type: 'text' },
    { key: 'project.tags', label: L('auto_f_tags', 'Tags'), type: 'text' },
    { key: 'project.address', label: L('auto_f_address', 'Address'), type: 'text' },
    { key: 'project.contacts.0.phone', label: L('auto_f_phone', 'Customer phone'), type: 'text' },
    { key: 'project.contacts.0.email', label: L('auto_f_email', 'Customer email'), type: 'text' },
    { key: 'project.title', label: L('auto_f_title', 'Name'), type: 'text' }
  ];

  function mount(host, context = {}){
    ensureStyles();
    const orgId = context.orgId, branchId = context.branchId || 'default';
    const toast = context.toast || (() => {});
    const state = { templates: [], routing: null, rules: [], rulesRevision: 0, catalog: null, totals: null, templateId: text(context.target?.template_id), focusStage: text(context.target?.stage_id), editing: null, saving: false };
    host.classList.add('crm-am');
    host.innerHTML = '<div class="crm-loading"></div>';

    const isSales = (t) => [...arr(t.category_ids), ...arr(obj(t.definition).category_ids)].includes('sales');
    // Sales pipelines first: this is the CRM, so that is the one a manager means unless they pick another.
    const pipelines = () => { const list = state.templates.filter((t) => t.enabled !== false && !t.archived_at && stagesOf(t.definition).length); return [...list.filter(isSales), ...list.filter((t) => !isSales(t))]; };
    const current = () => pipelines().find((t) => t.id === state.templateId) || pipelines()[0] || null;
    const offered = () => { const ids = new Set(arr(state.catalog?.actions).map((a) => a.id)); return ACTIONS.filter((a) => !ids.size || ids.has(a.automation)); };

    async function load(){
      const [templates, routing, rules, catalog] = await Promise.all([
        api().scopes.list(orgId, branchId, { includeDisabled: true }),
        api().scopes.routing(orgId, branchId).catch(() => null),
        api().request(v1(`work/organizations/${enc(orgId)}/branches/${enc(branchId)}/automation-rules`)).catch(() => null),
        api().request(v1(`scopes/organizations/${enc(orgId)}/automation-catalog`)).catch(() => null)
      ]);
      state.templates = arr(templates?.templates);
      state.routing = routing?.routing || null;
      state.rules = arr(rules?.rules); state.rulesRevision = Number(rules?.revision || 0);
      state.catalog = catalog?.catalog || null;
      if (!current()) state.templateId = '';
      else state.templateId = current().id;
    }
    async function loadTotals(){
      const template = current(); state.totals = null;
      if (!template) return;
      try { state.totals = await api().request(v1(`crm/organizations/${enc(orgId)}/automation-totals?template_id=${enc(template.id)}`)); } catch { state.totals = null; }
      host.querySelectorAll('[data-am-total]').forEach((el) => { el.textContent = totalsText(el.dataset.amTotal); });
    }
    const totalsText = (stageId) => {
      const groups = arr(state.totals?.groups).filter((g) => stageId === '*' || g.stage_id === stageId);
      const sum = (key) => groups.reduce((n, g) => n + Number(g[key] || 0), 0);
      const parts = [sum('text') ? L('auto_count_texts', '{n} texts', { n: sum('text') }) : '', sum('email') ? L('auto_count_emails', '{n} emails', { n: sum('email') }) : ''].filter(Boolean);
      return parts.length ? L('auto_last_30', '{list} in the last 30 days', { list: parts.join(' · ') }) : (state.totals ? L('auto_none_30', 'Nothing sent in the last 30 days') : '');
    };

    const switchHtml = (attrs, on, label) => `<label class="crm-am-switch" title="${esc(label)}"><input type="checkbox" ${attrs} ${on ? 'checked' : ''} aria-label="${esc(label)}"><span></span></label>`;
    const rowHtml = (form, attrs, where, note = '') => `<div class="crm-am-row${form.enabled ? '' : ' off'}" ${attrs}>
        <div class="crm-am-row-main"><div class="crm-am-row-title">${esc(form.title)}</div><div class="crm-am-row-words">${describeAutomation(form, where).map((line) => `<span>${esc(line)}</span>`).join('')}</div>${note ? `<div class="crm-am-note">${esc(note)}</div>` : ''}</div>
        <div class="crm-am-row-tools">${switchHtml('data-am-toggle', form.enabled, L('auto_on', 'On'))}<button type="button" class="crm-btn small" data-am-edit>${esc(L('auto_change', 'Change'))}</button><button type="button" class="crm-btn small ghost" data-am-delete aria-label="${esc(L('auto_delete', 'Delete'))}"><i class="fas fa-trash" aria-hidden="true"></i></button></div>
      </div>`;
    const otherHtml = (row) => `<div class="crm-am-row other${row.enabled ? '' : ' off'}"><div class="crm-am-row-main"><div class="crm-am-row-words"><span>${esc(row.when)}: ${esc(row.what)}</span></div></div></div>`;

    function newLeadsHtml(){
      const routing = state.routing, list = pipelines();
      const destination = (entry, templateId) => entry === 'unscoped' ? '' : templateId;
      const options = (value) => `<option value="" ${value ? '' : 'selected'}>${esc(L('auto_stay_new', 'Stays a new {lead} until someone picks a {pipeline}', { lead: words.lead(), pipeline: words.pipeline() }))}</option>${list.map((t) => `<option value="${esc(t.id)}" ${t.id === value ? 'selected' : ''}>${esc(L('auto_goes_to', 'Goes straight onto {name}', { name: t.name || t.id }))}</option>`).join('')}`;
      const rules = leadRules(state.rules, state.catalog);
      return `<section class="crm-panel crm-am-group" data-am-group="new_leads">
        <h3 class="crm-h">${esc(term('crm.new_leads', 'New leads'))}<span class="crm-am-hint">${esc(L('auto_new_leads_hint', 'Before any {pipeline}', { pipeline: words.pipeline() }))}</span></h3>
        ${routing ? `<div class="crm-am-sub">${esc(L('auto_where', 'Where a new {lead} goes', { lead: words.lead() }))}</div>
          ${arr(routing.rules).map((rule, i) => `<div class="crm-am-row${rule.enabled === false ? ' off' : ''}" data-am-route="${i}"><div class="crm-am-row-main"><div class="crm-am-row-title">${esc(rule.title || L('auto_route_rule', 'Rule {n}', { n: i + 1 }))}</div><div class="crm-am-row-words"><span>${esc(L('auto_route_when', 'When {conditions}', { conditions: conditionWords(rule) || L('auto_always', 'always') }))}</span></div></div>
            <div class="crm-am-row-tools"><select data-am-route-dest aria-label="${esc(L('auto_destination', 'Where it goes'))}">${options(destination(rule.entry, rule.template_id))}</select>${switchHtml('data-am-route-toggle', rule.enabled !== false, L('auto_on', 'On'))}</div></div>`).join('')}
          <div class="crm-am-row" data-am-route-default><div class="crm-am-row-main"><div class="crm-am-row-title">${esc(arr(routing.rules).length ? L('auto_every_other', 'Every other new {lead}', { lead: words.lead() }) : L('auto_any_new', 'Any new {lead}', { lead: words.lead() }))}</div></div>
            <div class="crm-am-row-tools"><select data-am-default-dest aria-label="${esc(L('auto_destination', 'Where it goes'))}">${options(destination(routing.default_entry, routing.default_template_id))}</select></div></div>` : ''}
        <div class="crm-am-sub">${esc(L('auto_on_arrival', 'What happens when one arrives'))}</div>
        ${rules.map((rule) => rule.kind === 'own'
          ? rowHtml(readLeadRule(state.rules.find((r) => r.id === rule.id)), `data-am-rule="${esc(rule.id)}"`, 'new_leads')
          : `<div class="crm-am-row${rule.enabled ? '' : ' off'}" data-am-rule="${esc(rule.id)}"><div class="crm-am-row-main"><div class="crm-am-row-title">${esc(rule.title)}</div><div class="crm-am-row-words"><span>${esc(rule.what)}${rule.conditional ? esc(L('auto_if', ' (only if its conditions match)')) : ''}</span></div></div>
              <div class="crm-am-row-tools">${rule.kind === 'routing' ? `<button type="button" class="crm-btn small" data-am-open-routing>${esc(L('auto_in_routing', 'Lead routing'))}</button>` : switchHtml('data-am-toggle', rule.enabled, L('auto_on', 'On'))}</div></div>`).join('') || `<div class="crm-am-empty">${esc(L('auto_nothing_yet', 'Nothing yet.'))}</div>`}
        <button type="button" class="crm-btn small" data-am-new="new_leads"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('auto_new', 'New automation'))}</button>
      </section>`;
    }

    function render(){
      if (state.editing) return renderEditor();
      if (context.editor) { const saved = state.saved === true; state.saved = false; host.innerHTML = ''; context.onClose?.({ saved }); return; }
      const template = current();
      if (!template) { host.innerHTML = `${newLeadsHtml()}<div class="crm-empty"><h3>${esc(L('auto_no_pipeline', 'No {pipeline} with {stages} yet', { pipeline: words.pipeline(), stages: words.stages() }))}</h3></div>`; return; }
      const view = pipelineView(template.definition, state.catalog);
      host.innerHTML = `<div class="crm-am-top"><label class="crm-am-pick"><span>${esc(term('crm.pipeline', 'Pipeline'))}</span><select data-am-pipeline>${pipelines().map((t) => `<option value="${esc(t.id)}" ${t.id === template.id ? 'selected' : ''}>${esc(t.name || t.id)}</option>`).join('')}</select></label><span class="crm-am-total" data-am-total="*">${esc(totalsText('*'))}</span></div>
        ${newLeadsHtml()}
        <section class="crm-panel crm-am-group" data-am-group="all">
          <h3 class="crm-h">${esc(L('auto_all_stages', 'All {stages}', { stages: words.stages() }))}<span class="crm-am-hint">${esc(L('auto_all_hint', 'Runs in every {stage} of this {pipeline}', { stage: words.stage(), pipeline: words.pipeline() }))}</span></h3>
          ${view.all.map((entry) => rowHtml(entry.form, `data-am-auto="${esc(entry.form.id)}"`, 'stage', entry.missing.length ? L('auto_missing', 'Not on: {names}. Change and save to add it there.', { names: entry.missing.join(', ') }) : '')).join('')}
          ${view.whole.map(otherHtml).join('')}
          ${!view.all.length && !view.whole.length ? `<div class="crm-am-empty">${esc(L('auto_nothing_yet', 'Nothing yet.'))}</div>` : ''}
          <button type="button" class="crm-btn small" data-am-new="all"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('auto_new', 'New automation'))}</button>
        </section>
        ${view.stages.map((stage) => `<section class="crm-panel crm-am-group${stage.id === state.focusStage ? ' focus' : ''}" data-am-group="stage" data-am-stage="${esc(stage.id)}">
          <h3 class="crm-h">${esc(stage.title)}<span class="crm-am-hint" data-am-total="${esc(stage.id)}">${esc(totalsText(stage.id))}</span></h3>
          ${stage.own.map((form) => rowHtml(form, `data-am-auto="${esc(form.id)}"`, 'stage')).join('')}
          ${stage.other.length ? `<details class="crm-am-others"><summary>${esc(L('auto_others', '{n} set up in Project Scopes', { n: stage.other.length }))}</summary>${stage.other.map(otherHtml).join('')}</details>` : ''}
          ${!stage.own.length && !stage.other.length ? `<div class="crm-am-empty">${esc(L('auto_nothing_yet', 'Nothing yet.'))}</div>` : ''}
          <button type="button" class="crm-btn small" data-am-new="stage"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('auto_new', 'New automation'))}</button>
        </section>`).join('')}`;
      if (state.focusStage) { host.querySelector(`[data-am-stage="${CSS.escape(state.focusStage)}"]`)?.scrollIntoView({ block: 'start' }); }
    }

    // ---- Saves: the routes Project Scopes and the rules use, each with the revision read ----
    async function saving(work, done){
      if (state.saving) return false;
      state.saving = true;
      try { const result = await work(); toast(typeof done === 'function' ? done(result) : done, true); return true; }
      catch (error) {
        const conflict = error?.status === 409 || /conflict/.test(text(error?.code || error?.error));
        toast(conflict ? L('auto_conflict', 'Someone else changed this. It was reloaded; make the change again.') : (error?.message || L('auto_save_failed', 'That could not be saved.')), false);
        if (conflict) { await load().catch(() => {}); state.editing = null; render(); }
        return false;
      } finally { state.saving = false; }
    }
    async function saveTemplate(definition, options = {}){
      const template = current();
      const body = { ...definition, expected_version: template.version, ...(options.push ? { apply_to_instances: 'open', ...(options.removed ? { removed_work: 'skip' } : {}) } : {}) };
      const result = await api().scopes.save(orgId, branchId, template.id, body);
      const index = state.templates.findIndex((t) => t.id === template.id);
      if (result?.template && index >= 0) state.templates[index] = result.template;
      return result;
    }
    const savedText = (result, pushed) => pushed
      ? L('auto_saved_pushed', 'Saved. {n} {leads} already on this {pipeline} were updated too.', { n: Number(result?.instances?.updated || 0), leads: words.leads(), pipeline: words.pipeline() })
      : L('auto_saved_new', 'Saved. It applies to {leads} that enter the {stage} from now on.', { leads: words.leads(), stage: words.stage() });
    async function saveRules(change){
      const next = change(clone(state.rules));
      const result = await api().request(v1(`work/organizations/${enc(orgId)}/branches/${enc(branchId)}/automation-rules`), { method: 'PUT', body: { expected_revision: state.rulesRevision, rules: next } });
      state.rules = arr(result?.rules); state.rulesRevision = Number(result?.revision || 0);
      return result;
    }
    async function saveRouting(change){
      const { revision, updated_at: _updated, ...data } = clone(state.routing);
      const result = await api().scopes.saveRouting(orgId, branchId, { expected_revision: revision, data: change(data) });
      state.routing = result?.routing || state.routing;
      return result;
    }

    // ---- The editor: an ordered list of steps, each a wait and something to do ----
    const blankAction = () => ({ type: offered()[0]?.type || 'text', text: '', subject: '', title: '', list_title: '', list_key: '' });
    const blankStep = (first) => ({ id: '', wait: { value: first ? 0 : 2, unit: 'days' }, conditions: null, actions: [blankAction()], saved: [] });
    function startEditor(where, stageId, form){
      state.editing = { where, stage_id: stageId || '', isNew: !form, push: false, form: form ? clone(form) : { id: shortId(), title: '', enabled: true, all_stages: where === 'all', stop_on_reply: false, steps: [blankStep(true)] } };
      render();
      host.querySelector('[data-am-title]')?.focus();
    }
    function actionFields(action, path){
      if (action.type === 'other') return `<div class="crm-am-note">${esc(L('auto_other_kept', 'This step also runs “{name}”, which is kept as it is.', { name: action.automation }))}</div>`;
      const select = `<select data-am-field="${path}.type" aria-label="${esc(L('auto_what', 'What it does'))}">${offered().map((a) => `<option value="${a.type}" ${a.type === action.type ? 'selected' : ''}>${esc(a.label())}</option>`).join('')}</select>`;
      const hint = `<div class="crm-am-chips"><span>${esc(L('auto_ph_add', 'Add'))}</span>${PLACEHOLDERS.map(([token, label]) => `<button type="button" class="crm-am-chip" data-am-chip="${esc(token)}" data-am-chip-for="${path}">${esc(label())}</button>`).join('')}</div>`;
      if (action.type === 'text') return `${select}<textarea data-am-field="${path}.text" rows="3" maxlength="1200" placeholder="${esc(L('auto_text_ph', 'The message'))}" aria-label="${esc(L('auto_text_ph', 'The message'))}">${esc(action.text)}</textarea>${hint}`;
      if (action.type === 'email') return `${select}<input type="text" data-am-field="${path}.subject" value="${esc(action.subject)}" placeholder="${esc(L('auto_subject_ph', 'Subject'))}" aria-label="${esc(L('auto_subject_ph', 'Subject'))}"><textarea data-am-field="${path}.text" rows="5" placeholder="${esc(L('auto_text_ph', 'The message'))}" aria-label="${esc(L('auto_text_ph', 'The message'))}">${esc(action.text)}</textarea>${hint}`;
      if (action.type === 'call_list') return `${select}<input type="text" data-am-field="${path}.list_title" value="${esc(action.list_title)}" placeholder="${esc(L('auto_list_ph', 'Name of the call list'))}" aria-label="${esc(L('auto_list_ph', 'Name of the call list'))}">`;
      return `${select}<input type="text" data-am-field="${path}.title" value="${esc(action.title)}" placeholder="${esc(L('auto_todo_ph', 'What needs doing'))}" aria-label="${esc(L('auto_todo_ph', 'What needs doing'))}">`;
    }
    function renderEditor(){
      const edit = state.editing, form = edit.form, template = current();
      const newLeads = edit.where === 'new_leads';
      const stages = template ? stagesOf(template.definition) : [];
      const scope = form.all_stages ? '*' : edit.stage_id;
      host.innerHTML = `<section class="crm-panel crm-am-editor" data-am-editor>
        <h3 class="crm-h">${esc(edit.isNew ? L('auto_new', 'New automation') : L('auto_change_title', 'Change automation'))}</h3>
        <label class="crm-am-field"><span>${esc(L('auto_name', 'Name'))}</span><input type="text" data-am-title maxlength="120" value="${esc(form.title)}" placeholder="${esc(L('auto_name_ph', 'Quote follow-up'))}"></label>
        ${newLeads ? `<div class="crm-am-note">${esc(L('auto_new_lead_runs', 'Runs when a new {lead} arrives, before any {pipeline}. A wait needs a {stage}: add a cadence to a {stage} instead.', { lead: words.lead(), pipeline: words.pipeline(), stage: words.stage() }))}</div>`
          : `<label class="crm-am-field"><span>${esc(L('auto_for', 'It is for'))}</span><select data-am-scope>${stages.map((stage) => `<option value="${esc(stage.id)}" ${scope === stage.id ? 'selected' : ''}>${esc(stage.title)}</option>`).join('')}<option value="*" ${scope === '*' ? 'selected' : ''}>${esc(L('auto_all_stages', 'All {stages}', { stages: words.stages() }))}</option></select></label>`}
        <ol class="crm-am-steps">${form.steps.map((step, i) => `<li class="crm-am-step" data-am-step="${i}">
          <div class="crm-am-step-when">${newLeads ? `<span>${esc(L('auto_when_new_lead', 'When a new {lead} arrives', { lead: words.lead() }))}</span>` : `${i === 0 ? `<select data-am-first aria-label="${esc(L('auto_when', 'When'))}"><option value="0" ${Number(step.wait.value) ? '' : 'selected'}>${esc(L('auto_when_enter', 'When a {lead} enters the {stage}', { lead: words.lead(), stage: words.stage() }))}</option><option value="1" ${Number(step.wait.value) ? 'selected' : ''}>${esc(L('auto_after_wait', 'After a wait'))}</option></select>` : `<span>${esc(L('auto_then_wait', 'Then wait'))}</span>`}
            ${i > 0 || Number(step.wait.value) ? `<input type="number" min="${i === 0 ? 1 : 0}" max="365" step="1" data-am-wait value="${esc(step.wait.value)}" aria-label="${esc(L('auto_wait', 'Wait'))}"><select data-am-unit aria-label="${esc(L('auto_unit', 'Unit'))}">${[['minutes', L('auto_minutes', 'minutes')], ['hours', L('auto_hours', 'hours')], ['days', L('auto_days', 'days')], ['weeks', L('auto_weeks', 'weeks')]].map(([u, l]) => `<option value="${u}" ${u === step.wait.unit ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` : ''}`}
            <span class="crm-am-spacer"></span>
            ${context.conditionEditor ? `<button type="button" class="crm-btn small ghost" data-am-conditions>${esc(step.conditions && arr(step.conditions.rules).length ? L('auto_has_conditions', 'Only if… ({n})', { n: arr(step.conditions.rules).length }) : L('auto_add_conditions', 'Only if…'))}</button>` : ''}
            ${form.steps.length > 1 ? `<button type="button" class="crm-btn small ghost" data-am-step-up ${i === 0 ? 'disabled' : ''} aria-label="${esc(L('auto_move_up', 'Move up'))}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button><button type="button" class="crm-btn small ghost" data-am-step-remove aria-label="${esc(L('auto_remove_step', 'Remove this step'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>` : ''}
          </div>
          <div class="crm-am-step-do">${step.actions.map((action, j) => `<div class="crm-am-action">${actionFields(action, `${i}.${j}`)}</div>`).join('')}</div>
        </li>`).join('')}</ol>
        ${newLeads ? '' : `<button type="button" class="crm-btn small" data-am-add-step><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('auto_add_step', 'Add a step'))}</button>
        <label class="crm-option crm-am-reply"><input type="checkbox" data-am-reply ${form.stop_on_reply ? 'checked' : ''}>${esc(L('auto_stop_reply', 'Stop when the customer replies'))}</label>`}
        <div class="crm-am-foot">
          ${newLeads ? `<div class="crm-am-note">${esc(L('auto_applies_new_leads', 'It applies to {leads} that arrive from now on.', { leads: words.leads() }))}</div>` : `<div class="crm-am-note">${esc(L('auto_applies_new', 'It applies to {leads} that enter the {stage} from now on.', { leads: words.leads(), stage: words.stage() }))}</div>
          <div class="crm-am-note">${esc(L('auto_manual_move_wait', 'A {lead} moved into the {stage} by hand starts it after a short wait, and only if it is still there. Moved back in soon after, it is not sent again what it was already sent.', { lead: words.lead(), stage: words.stage() }))}</div>
          <label class="crm-option"><input type="checkbox" data-am-push ${edit.push ? 'checked' : ''}>${esc(L('auto_push', 'Also apply it to {leads} already on this {pipeline}', { leads: words.leads(), pipeline: words.pipeline() }))}</label>
          <div class="crm-am-note" data-am-push-note ${edit.push ? '' : 'hidden'}>${esc(L('auto_push_note', 'For a {lead} already in the {stage}, the waits count from now. Every other saved change to this {pipeline} reaches those {leads} too.', { lead: words.lead(), stage: words.stage(), pipeline: words.pipeline(), leads: words.leads() }))}</div>`}
          <div class="crm-toolbar"><button type="button" class="crm-btn" data-am-cancel>${esc(L('cancel', 'Cancel'))}</button><span style="flex:1"></span><button type="button" class="crm-btn primary" data-am-save>${esc(L('save', 'Save'))}</button></div>
        </div>
      </section>`;
      context.upgradeControls?.(host);
    }
    function problems(form, newLeads){
      if (!text(form.title)) return L('auto_need_name', 'Give it a name.');
      for (const step of form.steps) for (const action of step.actions) {
        if (action.type === 'text' && !text(action.text)) return L('auto_need_text', 'Write the text message.');
        if (action.type === 'email' && (!text(action.subject) || !text(action.text))) return L('auto_need_email', 'Write the email’s subject and message.');
        if (action.type === 'call_list' && !text(action.list_title) && !text(action.list_key)) return L('auto_need_list', 'Name the call list.');
        if (action.type === 'todo' && !text(action.title)) return L('auto_need_todo', 'Say what the to-do is.');
      }
      if (!newLeads && !form.all_stages && !state.editing.stage_id) return L('auto_need_stage', 'Choose a {stage}.', { stage: words.stage() });
      return '';
    }
    async function saveEditor(){
      const edit = state.editing, form = edit.form, newLeads = edit.where === 'new_leads';
      const problem = problems(form, newLeads);
      if (problem) { toast(problem, false); return; }
      const ok = newLeads
        ? await saving(() => saveRules((rules) => { const id = `${NEW_LEAD_PREFIX}${form.id}`, index = rules.findIndex((r) => r.id === id), rule = buildLeadRule(form, index >= 0 ? rules[index] : null); if (index >= 0) rules[index] = rule; else rules.push(rule); return rules; }), L('auto_saved_new_leads', 'Saved. It applies to {leads} that arrive from now on.', { leads: words.leads() }))
        : await saving(() => saveTemplate(withAutomation(current().definition, form, edit.stage_id), { push: edit.push }), (result) => savedText(result, edit.push));
      if (ok) { state.focusStage = form.all_stages ? '' : edit.stage_id; state.editing = null; state.saved = true; render(); if (!context.editor) loadTotals(); }
    }

    const formOf = (row) => {
      const ruleId = row.dataset.amRule, autoId = row.dataset.amAuto;
      if (ruleId) return { where: 'new_leads', stage_id: '', form: readLeadRule(state.rules.find((r) => r.id === ruleId)) };
      const stageId = row.closest('[data-am-stage]')?.dataset.amStage || '';
      for (const stage of stagesOf(current().definition)) for (const child of arr(stage.children)) if (text(obj(obj(child.metadata).crm_automation).id) === autoId && (!stageId || text(stage.id) === stageId)) { const form = readAutomation(child); return { where: form.all_stages ? 'all' : 'stage', stage_id: form.all_stages ? '' : text(stage.id), form }; }
      return null;
    };
    const stepOf = (el) => state.editing.form.steps[Number(el.closest('[data-am-step]').dataset.amStep)];

    host.onclick = async (event) => {
      const b = event.target.closest('button'); if (!b) return;
      if (b.dataset.amChip && state.editing) {
        // Into the field last typed in for this action (subject or message), at the cursor; the message by default.
        const path = b.dataset.amChipFor;
        const field = (state.lastField?.isConnected && state.lastField.dataset.amField?.startsWith(`${path}.`) ? state.lastField : null) || host.querySelector(`[data-am-field="${path}.text"]`);
        if (!field) return;
        const start = field.selectionStart ?? field.value.length, end = field.selectionEnd ?? start;
        field.value = `${field.value.slice(0, start)}${b.dataset.amChip}${field.value.slice(end)}`;
        const [i, j, key] = field.dataset.amField.split('.');
        state.editing.form.steps[Number(i)].actions[Number(j)][key] = field.value;
        field.focus(); field.setSelectionRange(start + b.dataset.amChip.length, start + b.dataset.amChip.length);
        return;
      }
      const row = b.closest('.crm-am-row');
      if (b.dataset.amNew) return startEditor(b.dataset.amNew, b.closest('[data-am-stage]')?.dataset.amStage || '');
      if (b.dataset.amOpenRouting !== undefined) return context.openGeneral?.();
      if (b.dataset.amEdit !== undefined && row) { const found = formOf(row); if (found) startEditor(found.where, found.stage_id, found.form); return; }
      if (b.dataset.amDelete !== undefined && row) {
        const found = formOf(row); if (!found) return;
        if (!window.confirm(L('auto_delete_confirm', 'Delete “{name}”? {leads} already in it keep running it until they leave the {stage}.', { name: found.form.title, leads: term('crm.leads', 'Leads'), stage: words.stage() }))) return;
        if (found.where === 'new_leads') await saving(() => saveRules((rules) => rules.filter((r) => r.id !== row.dataset.amRule)), L('auto_deleted', 'Deleted.'));
        else await saving(() => saveTemplate(withoutAutomation(current().definition, found.form.id)), L('auto_deleted', 'Deleted.'));
        return render();
      }
      if (!state.editing) return;
      const form = state.editing.form;
      if (b.dataset.amCancel !== undefined) { state.editing = null; return render(); }
      if (b.dataset.amSave !== undefined) return saveEditor();
      if (b.dataset.amAddStep !== undefined) { form.steps.push(blankStep(false)); return render(); }
      if (b.dataset.amStepRemove !== undefined) { form.steps.splice(Number(b.closest('[data-am-step]').dataset.amStep), 1); return render(); }
      if (b.dataset.amStepUp !== undefined) { const i = Number(b.closest('[data-am-step]').dataset.amStep); [form.steps[i - 1], form.steps[i]] = [form.steps[i], form.steps[i - 1]]; if (i === 1 && !Number(form.steps[1].wait.value)) form.steps[1].wait = { value: 2, unit: 'days' }; return render(); }
      if (b.dataset.amConditions !== undefined) {
        const step = stepOf(b);
        context.conditionEditor(b, { fields: conditionFields(), filter: step.conditions || undefined, title: L('auto_only_if', 'Only run this step if'), onApply: (next) => { step.conditions = arr(next?.rules).length ? next : null; render(); } });
      }
    };
    host.addEventListener('focusin', (event) => { if (event.target.dataset?.amField && !event.target.dataset.amField.endsWith('.type')) state.lastField = event.target; });
    host.oninput = (event) => {
      const t = event.target; if (!state.editing) return;
      const form = state.editing.form;
      if (t.dataset.amTitle !== undefined) form.title = t.value;
      else if (t.dataset.amWait !== undefined) stepOf(t).wait.value = Math.max(0, Number(t.value) || 0);
      else if (t.dataset.amField && !t.dataset.amField.endsWith('.type')) { const [i, j, key] = t.dataset.amField.split('.'); form.steps[Number(i)].actions[Number(j)][key] = t.value; }
    };
    host.onchange = async (event) => {
      const t = event.target;
      if (t.dataset.amPipeline !== undefined) { state.templateId = t.value; state.focusStage = ''; render(); loadTotals(); return; }
      const row = t.closest('.crm-am-row');
      if (t.dataset.amDefaultDest !== undefined) { await saving(() => saveRouting((data) => ({ ...data, default_entry: t.value ? 'scope' : 'unscoped', ...(t.value ? { default_template_id: t.value } : {}) })), L('auto_saved_new_leads', 'Saved. It applies to {leads} that arrive from now on.', { leads: words.leads() })); return render(); }
      if (t.dataset.amRouteDest !== undefined || t.dataset.amRouteToggle !== undefined) {
        const index = Number(row.dataset.amRoute);
        await saving(() => saveRouting((data) => { const rule = data.rules[index]; if (t.dataset.amRouteToggle !== undefined) rule.enabled = t.checked; else { rule.entry = t.value ? 'scope' : 'unscoped'; if (t.value) rule.template_id = t.value; } return data; }), L('auto_saved_new_leads', 'Saved. It applies to {leads} that arrive from now on.', { leads: words.leads() }));
        return render();
      }
      if (t.dataset.amToggle !== undefined && row) {
        if (row.dataset.amRule) await saving(() => saveRules((rules) => { const rule = rules.find((r) => r.id === row.dataset.amRule); if (rule) rule.enabled = t.checked; return rules; }), t.checked ? L('auto_turned_on', 'Turned on.') : L('auto_turned_off', 'Turned off.'));
        else { const found = formOf(row); if (found) await saving(() => saveTemplate(withAutomation(current().definition, { ...found.form, enabled: t.checked }, found.stage_id)), t.checked ? L('auto_turned_on_new', 'Turned on for {leads} that enter the {stage} from now on.', { leads: words.leads(), stage: words.stage() }) : L('auto_turned_off_new', 'Turned off for {leads} that enter the {stage} from now on.', { leads: words.leads(), stage: words.stage() })); }
        return render();
      }
      if (!state.editing) return;
      const form = state.editing.form;
      if (t.dataset.amScope !== undefined) { form.all_stages = t.value === '*'; state.editing.stage_id = t.value === '*' ? '' : t.value; state.editing.where = t.value === '*' ? 'all' : 'stage'; }
      else if (t.dataset.amFirst !== undefined) { stepOf(t).wait = t.value === '1' ? { value: 1, unit: 'days' } : { value: 0, unit: 'days' }; render(); }
      else if (t.dataset.amUnit !== undefined) stepOf(t).wait.unit = t.value;
      else if (t.dataset.amReply !== undefined) form.stop_on_reply = t.checked;
      else if (t.dataset.amPush !== undefined) { state.editing.push = t.checked; host.querySelector('[data-am-push-note]').hidden = !t.checked; }
      else if (t.dataset.amField?.endsWith('.type')) { const [i, j] = t.dataset.amField.split('.'); const previous = form.steps[Number(i)].actions[Number(j)]; form.steps[Number(i)].actions[Number(j)] = { ...blankAction(), text: previous.text || '', type: t.value }; render(); }
    };

    /** Editor only: the automation asked for, or a new one. */
    function openAsked(){
      const asked = obj(context.editor);
      if (text(asked.rule_id)) { const rule = state.rules.find((r) => r.id === text(asked.rule_id)); if (rule) return startEditor('new_leads', '', readLeadRule(rule)); }
      if (text(asked.automation_id) && current()) {
        for (const stage of stagesOf(current().definition)) for (const child of arr(stage.children)) {
          if (text(obj(obj(child.metadata).crm_automation).id) !== text(asked.automation_id) || (text(asked.stage_id) && text(stage.id) !== text(asked.stage_id) && !obj(obj(child.metadata).crm_automation).all_stages)) continue;
          const form = readAutomation(child);
          return startEditor(form.all_stages ? 'all' : 'stage', form.all_stages ? '' : text(stage.id), form);
        }
      }
      const where = ['new_leads', 'all', 'stage'].includes(text(asked.where)) ? text(asked.where) : 'stage';
      const first = current() ? text(stagesOf(current().definition)[0]?.id) : '';
      return startEditor(where, where === 'stage' ? (text(asked.stage_id) || state.focusStage || first) : '');
    }
    const ready = load().then(() => { if (context.editor) return openAsked(); render(); return loadTotals(); }).catch((error) => { host.innerHTML = `<div class="crm-empty"><h3>${esc(L('auto_load_failed', 'Automations could not be loaded'))}</h3><p>${esc(error?.message || '')}</p></div>`; });
    return { ready, show(target){ state.templateId = text(target?.template_id) || state.templateId; state.focusStage = text(target?.stage_id); state.editing = null; if (!current()) state.templateId = ''; render(); loadTotals(); } };
  }

  window.FirstMateCrmAutomations = Object.assign(window.FirstMateCrmAutomations || {}, { mount, model });
})();

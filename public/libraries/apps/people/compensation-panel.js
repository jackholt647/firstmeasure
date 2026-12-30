/* public/libraries/apps/people/compensation-panel.js
 *
 * Fills the People 'compensation' slot: how one entity is paid (docs/architecture/pay-rules.md).
 *
 * A payee (a user, a group of users, an outside company) shows the pay rules in effect with the layer each came from,
 * and edits only its own layer: every rule shows its amounts in place, and typing another one makes it this entity's own
 * (typing the usual one back, or its reset, follows what is inherited again); a rule can be switched off, and a rule or
 * a plan added. Only what differs is stored, so the rest keeps following. A default (a role, a type of group, a type of outside company) edits the layer everyone it covers starts from.
 * Both also say which pay schedule pays, and, where pay can be divided among members, how.
 *
 * Every change is made from the day in "From" (today unless changed): what was in effect is ended the day before
 * rather than rewritten. Nothing is saved without a preview of what it would change first: the panel has no Save of
 * its own, and when the modal's Save runs before a preview, save() shows the preview and rejects with an Error whose
 * `code` is 'preview_required'; the next Save saves.
 *
 * A host that shows what a change does itself (Payroll settings) mounts it with `bare`: no preview of its own, `onChange`
 * after every change, and on the handle `ready`, `dirty()`, `payload()`, `apply(values)` (fills it in, unsaved, as the
 * assistant's payroll_settings_fill sends it) and `save({ unseen:true })`.
 *
 * It talks to payroll only through PayrollAPI.pay.* and PayrollAPI.schedules.list, and opens no connection of its own.
 * The entity is a payee when its kind is one of the three assignee kinds, and a default when its kind is
 * access_role / resource_group_kind / organization_connection_type (or it carries `home: { kind, id }` with kind
 * role | group_type | company_type). Whether pay can be divided is a trait, never the kind: `entity.traits.has_members`
 * when the caller gives it, otherwise what payroll itself answers for the payee.
 */
(function(){
  'use strict';
  const People = window.FirstMatePeople = window.FirstMatePeople || {};
  if (People.compensationPanel) return;
  const kit = People.kit || {};
  const esc = kit.esc || ((value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match])));
  const t = kit.t || ((_key, fallback) => fallback);
  const tip = kit.tip || ((value) => (value ? ` title="${esc(value)}"` : ''));
  const pill = kit.pill || ((item) => `<span class="pp-pill"${tip(item.tooltip)}>${esc(item.label)}</span>`);

  const PAYEE_KINDS = ['organization_user', 'resource_group', 'organization_connection'];
  const DEFAULT_KINDS = { access_role:'role', role:'role', resource_group_kind:'group_type', group_type:'group_type', organization_connection_type:'company_type', company_type:'company_type' };
  const EARNING_KINDS = [['*', 'All earnings'], ['hourly', 'Hourly'], ['salary', 'Salary'], ['piece_rate', 'Piece rate'], ['commission', 'Commission'], ['reimbursement', 'Reimbursements'], ['adjustment', 'Adjustments'], ['clawback', 'Clawbacks']];
  const ENTRY_FIELDS = ['kind', 'plan_id', 'rule_id', 'params', 'replacement_rule_id', 'effective_from', 'effective_through', 'note'];
  const CHOICE_FIELDS = ['effective_from', 'effective_through', 'earning_kind', 'schedule_id', 'timing_basis', 'clawback_cap_percent', 'note'];
  const DISTRIBUTION_FIELDS = ['effective_from', 'mode', 'method', 'shares', 'split_rule_id', 'params'];

  const text = (...values) => { for (const value of values) { const found = String(value ?? '').trim(); if (found) return found; } return ''; };
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const pick = (value, keys) => { const out = {}; keys.forEach((key) => { if (value?.[key] !== undefined && value[key] !== null && value[key] !== '') out[key] = value[key]; }); return out; };
  const todayKey = () => { const now = new Date(); return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; };
  const dayBefore = (day) => new Date(Date.parse(`${day}T00:00:00.000Z`) - 86400000).toISOString().slice(0, 10);
  const inSpan = (entry, day) => text(entry.effective_from) <= day && (!text(entry.effective_through) || day <= text(entry.effective_through));
  const covers = (layer, day) => (!text(layer.covered_from) || text(layer.covered_from) <= day) && (!text(layer.covered_through) || day <= text(layer.covered_through));
  const versionOn = (versions, day) => arr(versions).filter((version) => text(version.effective_from) <= day).sort((a, b) => text(a.effective_from).localeCompare(text(b.effective_from))).pop() || arr(versions)[0] || null;
  const money = (cents) => (Number(cents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits:2, maximumFractionDigits:2 });
  const signed = (cents) => `${Number(cents) < 0 ? '-' : '+'}${money(Math.abs(Number(cents) || 0))}`;
  const dayLabel = (day) => { const at = Date.parse(`${text(day)}T12:00:00.000Z`); return Number.isFinite(at) ? new Date(at).toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric', timeZone:'UTC' }) : text(day); };

  /* Ends what is in effect on a day and drops what would start on or after it, for the entries a test picks out. */
  function endFrom(list, matches, day){
    return list.filter((entry) => !(matches(entry) && text(entry.effective_from) >= day))
      .map((entry) => (matches(entry) && inSpan(entry, day) ? { ...entry, effective_through:dayBefore(day) } : entry));
  }
  const typeOf = (declared, value) => {
    if (['number', 'boolean', 'text', 'cents', 'basis_points'].includes(declared?.type)) return declared.type;
    const sample = declared?.default !== undefined ? declared.default : value;
    return typeof sample === 'boolean' ? 'boolean' : typeof sample === 'string' ? 'text' : 'number';
  };
  /* Money is shown and typed in whole units and a percentage as a percentage; payroll keeps cents and basis points. */
  const paramText = (type, value) => (value === undefined || value === null || value === '' ? '' : type === 'cents' ? money(value) : type === 'basis_points' ? `${Number(value) / 100}%` : type === 'boolean' ? (value ? t('yes', 'Yes') : t('no', 'No')) : String(value));
  const paramParse = (type, raw) => {
    const value = String(raw ?? '').trim();
    if (value === '') return undefined;
    if (type === 'boolean') return value === 'true';
    if (type === 'text') return value;
    const number = Number(value);
    if (!Number.isFinite(number)) return undefined;
    return type === 'cents' || type === 'basis_points' ? Math.round(number * 100) : number;
  };

  function ensureStyles(){
    if (document.getElementById('pp_comp_css')) return;
    const style = document.createElement('style');
    style.id = 'pp_comp_css';
    style.textContent = `
      .pp-comp{display:flex;flex-direction:column;gap:10px;min-height:0;font-size:12.5px;container-type:inline-size}
      .pp-comp-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .pp-comp-bar>strong{font-size:12px;font-weight:700;color:var(--pp-strong,#344054);text-transform:uppercase;letter-spacing:.04em}
      .pp-comp-bar .grow{flex:1}
      .pp-comp-link{font-size:12px;font-weight:600;color:var(--pp-accent,#1d4ed8);cursor:pointer;text-decoration:underline;text-underline-offset:2px}
      .pp-comp-bar label{display:inline-flex;align-items:center;gap:6px;color:var(--pp-muted,#667085);font-weight:600}
      .pp-comp .pp-input{height:30px;font-size:12px;min-width:0}
      .pp-comp .pp-btn{height:30px;font-size:12px}
      /* A compact button that opens the platform's own picker: the select lies over it, unseen, and keeps the keyboard and the phone's native list. */
      .pp-comp-pick{position:relative;flex:none}
      .pp-comp-pick>select{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer;appearance:none;-webkit-appearance:none;font-size:12px}
      @media (pointer:coarse){.pp-comp-pick>select{font-size:16px}}
      .pp-comp-pick:focus-within{outline:2px solid var(--pp-accent,#d93025);outline-offset:2px}
      .pp-comp-date{display:inline-flex;align-items:center;gap:6px}
      .pp-comp-date .pp-input{width:auto}
      .pp-comp-rows{display:grid}
      .pp-comp-row{display:grid;grid-template-columns:34px minmax(0,1fr) auto auto;align-items:center;gap:2px 12px;padding:12px 0;border-top:1px solid var(--pp-line,#e4e7ec)}
      .pp-comp-row:first-child{border-top:0}
      .pp-comp-row.split{grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);border-top:0;padding:4px 0}
      .pp-comp-tile{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:var(--fm-surface-3,#f2f4f7);color:var(--pp-muted,#667085);font-size:13px;transition:background-color .2s ease,color .2s ease}
      .pp-comp-row:is([data-comp-state="override"],[data-comp-state="own"])>.pp-comp-tile{background:color-mix(in srgb,var(--primary-readable,#d93025) 11%,var(--fm-surface,#fff));color:var(--primary-readable,#d93025)}
      .pp-comp-name{display:grid;gap:2px;min-width:0;color:var(--pp-text,#101828);font-weight:650;overflow-wrap:anywhere}
      .pp-comp-name>b{font-weight:650}
      .pp-comp-name>small{color:var(--pp-muted,#667085);font-size:12px;font-weight:500}
      .pp-comp-row.off>:is(.pp-comp-tile,.pp-comp-name){opacity:.55}
      .pp-comp-params{color:var(--pp-muted,#667085)}
      .pp-comp-acts{display:flex;align-items:center;justify-content:flex-end;gap:4px;min-width:72px}
      .pp-comp-icon{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:8px;background:none;color:var(--pp-muted,#667085);font-size:12.5px;cursor:pointer;transition:background-color .14s ease}
      .pp-comp-icon:hover{background:var(--fm-surface-3,#f2f4f7)}
      .pp-comp-icon:focus-visible{outline:2px solid var(--primary-readable,#d93025);outline-offset:1px}
      .pp-comp-switch{position:relative;flex:none;width:38px;height:22px;padding:0;border:0;border-radius:11px;background:var(--fm-border-strong,#d0d5dd);cursor:pointer;transition:background-color .18s ease}
      .pp-comp-switch::after{content:"";position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(16,24,40,.25);transition:transform .2s cubic-bezier(.22,.8,.24,1)}
      .pp-comp-switch[aria-checked="true"]{background:var(--primary,#d93025)}
      .pp-comp-switch[aria-checked="true"]::after{transform:translateX(16px)}
      .pp-comp-switch:focus-visible{outline:2px solid var(--primary-readable,#d93025);outline-offset:2px}
      .pp-comp-switch:disabled{opacity:.5;cursor:default}
      /* An amount, with its sign in the box. */
      .pp-comp-amount{position:relative;display:block;width:124px}
      .pp-comp-amount>i{position:absolute;top:0;display:grid;place-items:center;height:100%;color:var(--pp-faint,#98a2b3);font-size:13px;font-style:normal;pointer-events:none}
      .pp-comp-amount.before>i{left:11px}
      .pp-comp-amount.after>i{right:11px}
      .pp-comp .pp-comp-amount>.pp-input{width:100%;height:36px;font-size:14px;font-weight:650;font-variant-numeric:tabular-nums;-moz-appearance:textfield}
      .pp-comp-amount.before>.pp-input{padding-left:25px}
      .pp-comp-amount.after>.pp-input{padding-right:28px}
      .pp-comp-amount>.pp-input::-webkit-inner-spin-button{display:none}
      .pp-comp-row.missing .pp-comp-amount>.pp-input{border-color:var(--fm-warning,#b54708)}
      .pp-comp-edit{grid-column:2/-1;display:flex;flex-wrap:wrap;gap:6px 18px;padding-top:6px}
      .pp-comp-edit label{display:inline-flex;align-items:center;gap:8px;color:var(--pp-muted,#667085);font-size:12.5px;font-weight:500}
      .pp-comp-edit .pp-input{width:72px}
      .pp-comp-edit select.pp-input{width:auto}
      .pp-comp-edit .pp-comp-amount{width:104px}
      .pp-comp-row.split>.pp-comp-edit{grid-column:1/-1}
      .pp-comp-row.split>.pp-comp-edit select.pp-input{width:220px;max-width:100%}
      .pp-comp-wait{display:grid;gap:12px;padding:14px 0}
      .pp-comp-wait>i{height:34px;border-radius:10px;background:var(--fm-surface-3,#f2f4f7);animation:pp-comp-wait 1.2s ease-in-out infinite alternate}
      .pp-comp-wait>i+i{width:72%}
      @keyframes pp-comp-wait{to{opacity:.45}}
      .pp-comp-adds{display:flex;flex-wrap:wrap;gap:8px;padding-top:4px}
      .pp-comp :is(.pp-comp-row,.pp-comp-line).filled{animation:pp-comp-filled 2.2s ease}
      @keyframes pp-comp-filled{0%,55%{box-shadow:0 0 0 6px color-mix(in srgb,var(--primary-readable,#d93025) 9%,transparent);background:color-mix(in srgb,var(--primary-readable,#d93025) 9%,transparent);border-radius:4px}}
      @media (prefers-reduced-motion:reduce){.pp-comp :is(.pp-comp-row,.pp-comp-line).filled{animation:none;background:color-mix(in srgb,var(--primary-readable,#d93025) 9%,transparent)}}
      .pp-comp-line{display:grid;grid-template-columns:minmax(110px,1fr) minmax(0,1.6fr) auto;align-items:center;gap:8px 12px;padding:5px 0}
      .pp-comp-line.add{display:flex}
      .pp-comp-warn{display:flex;align-items:center;gap:8px;padding:7px 10px;border:1px solid var(--pp-warn-line,#fedf89);border-radius:9px;background:var(--pp-warn-bg,#fffaeb);color:var(--pp-warn,#b54708);font-weight:650}
      .pp-comp-warn a{color:inherit;text-decoration:underline;cursor:pointer}
      .pp-comp-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap;border-top:1px solid var(--pp-line,#e4e7ec);padding-top:10px}
      .pp-comp-foot .status{color:var(--pp-muted,#667085);font-weight:600;min-width:0}
      .pp-comp-foot .status.bad{color:var(--pp-danger,#b42318)}
      .pp-comp-preview{display:grid;gap:3px;padding:8px 10px;border:1px solid var(--pp-line,#e4e7ec);border-radius:9px;background:var(--pp-soft,#f8fafc)}
      .pp-comp-preview>div{display:flex;justify-content:space-between;gap:12px}
      .pp-comp-preview b{white-space:nowrap}
      .pp-comp-preview small{font-size:inherit;font-weight:500;color:var(--pp-muted,#667085)}
      @container (max-width:560px){.pp-comp-edit label{flex:1 1 100%;justify-content:space-between;padding-right:0}}
      @container (max-width:400px){
        .pp-comp-row{grid-template-columns:34px minmax(0,1fr) auto}
        .pp-comp-row>.pp-comp-acts{grid-column:3;grid-row:1}
        .pp-comp-row>.pp-comp-amount{grid-column:2/-1;width:auto;margin-top:6px}
        .pp-comp-row.split{grid-template-columns:minmax(0,1fr)}
        .pp-comp-line{grid-template-columns:minmax(0,1fr) auto;row-gap:5px}
        .pp-comp-line>.pp-select{grid-column:1/-1;grid-row:2}
        .pp-comp-edit label{flex:1 1 100%;justify-content:space-between}
      }
    `;
    document.head.appendChild(style);
  }

  function target(entity){
    const home = obj(entity?.home);
    if (['role', 'group_type', 'company_type'].includes(home.kind) && text(home.id)) return { mode:'default', subject:{ type:home.kind, id:text(home.id) } };
    if (DEFAULT_KINDS[entity?.kind]) return { mode:'default', subject:{ type:DEFAULT_KINDS[entity.kind], id:text(entity.id) } };
    if (PAYEE_KINDS.includes(entity?.kind)) return { mode:'payee', payee:{ type:entity.kind, id:text(entity.id) } };
    return null;
  }

  function mount(container, context = {}){
    ensureStyles();
    const pay = window.PayrollAPI?.pay;
    const orgId = text(context.orgId);
    const entity = obj(context.entity);
    const who = target(entity);
    const readOnly = context.readOnly === true;
    let destroyed = false;
    const state = { loading:true, error:'', base:null, rules:[], plans:[], splitRules:[], schedules:[], unresolved:[], draft:null, baseline:'', date:todayKey(), dateDrawn:todayKey(), preview:null, previewKey:'', status:'', statusBad:false, busy:false, extraKinds:[], filled:{ rules:new Set(), kinds:new Set() } };
    const bare = context.bare === true;
    // What the host has read already (rules, plans, split rules, schedules) is not asked for again.
    const known = obj(context.known);

    const own = () => state.draft;
    const draftKey = () => JSON.stringify(state.draft);
    const dirty = () => !!state.draft && draftKey() !== state.baseline;
    const ruleOf = (id) => state.rules.find((rule) => rule.id === id) || null;
    const ruleName = (id) => text(ruleOf(id)?.name, id);
    const declaredOf = (id) => obj(obj(versionOn(ruleOf(id)?.versions, state.date)?.definition).parameters);
    const scheduleName = (id) => text(state.schedules.find((schedule) => schedule.id === id)?.name, t('schedule_gone', 'A schedule that no longer exists'));
    const divides = () => (who.mode === 'default' ? who.subject.type === 'group_type' : entity.traits && typeof entity.traits.has_members === 'boolean' ? entity.traits.has_members : !!state.base?.distribution_today);
    /* The layers as they would be with the draft: what is inherited, read from payroll, under this entity's own entries. */
    const layers = () => [...(who.mode === 'payee' ? arr(state.base?.layers).filter((layer) => layer?.source) : []), { source:null, entries:own().entries, schedules:own().schedules, distribution:own().distribution }];

    function originLabel(source){
      if (!source) return who.mode === 'default' ? t('comp_set_here', 'Set here') : t('only_them', 'Only them');
      const name = text(source.name, source.id);
      return ({ organization:t('comp_everyone', 'Everyone'), assignee_kind:name, worker_classification:name, role:`${name} ${t('comp_role', 'role')}`, group_type:`${name} ${t('comp_groups', 'groups')}`, company_type:`${name} ${t('comp_companies', 'companies')}` })[source.type] || name;
    }

    /* The rules in effect on the chosen day, each with the layer that first brought it, and what this entity's own layer does to it. */
    function slots(){
      const day = state.date;
      const found = new Map();
      const removedHere = [];
      layers().filter((layer) => covers(layer, day)).forEach((layer) => {
        const isOwn = !layer.source;
        const active = arr(layer.entries).filter((entry) => inSpan(entry, day)).sort((a, b) => text(a.effective_from).localeCompare(text(b.effective_from)));
        // Only a rule this entity added itself is its own to edit in place; one its own plan brings is changed or removed like an inherited one.
        const bring = (ruleId, params, added = false) => found.set(ruleId, { rule_id:ruleId, params:{ ...obj(params) }, usual:{ ...obj(params) }, origin:found.has(ruleId) ? found.get(ruleId).origin : layer.source, ownAdd:isOwn && added, changed:false });
        active.filter((entry) => entry.kind === 'plan').forEach((entry) => arr(versionOn(state.plans.find((plan) => plan.id === entry.plan_id)?.versions, day)?.rules).forEach((ref) => bring(text(ref.rule_id), ref.params)));
        active.filter((entry) => entry.kind === 'add').forEach((entry) => bring(text(entry.rule_id), entry.params, true));
        active.filter((entry) => entry.kind === 'override').forEach((entry) => { const slot = found.get(text(entry.rule_id)); if (slot) { slot.params = { ...slot.params, ...obj(entry.params) }; if (isOwn) { slot.changed = true; slot.mine = { ...obj(slot.mine), ...obj(entry.params) }; } else slot.usual = { ...slot.params }; } });
        active.filter((entry) => entry.kind === 'remove').forEach((entry) => { const slot = found.get(text(entry.rule_id)); if (slot) { found.delete(slot.rule_id); if (isOwn) removedHere.push({ ...slot, removed:true }); } });
      });
      return [...found.values(), ...removedHere];
    }
    const ownPlans = () => own().entries.filter((entry) => entry.kind === 'plan' && inSpan(entry, state.date));

    // ---- Changes to this entity's own layer, each from the chosen day ----
    const forRule = (ruleId, kinds) => (entry) => kinds.includes(entry.kind) && text(entry.rule_id) === ruleId;
    function setMode(ruleId, mode){
      const slot = slots().find((entry) => entry.rule_id === ruleId);
      let entries = endFrom(own().entries, forRule(ruleId, ['override', 'remove']), state.date);
      if (slot?.ownAdd && !slot.removed && mode === 'remove') entries = endFrom(entries, forRule(ruleId, ['add']), state.date);
      else if (mode === 'remove') entries.push({ kind:'remove', rule_id:ruleId, effective_from:state.date });
      own().entries = entries;
    }
    /* The amounts a rule has now. Only what differs from the usual is kept, so the rest goes on following it; one that
       was already this entity's own stays its own until it is itself set back. `touched` are the ones just set. */
    function setParams(ruleId, params, touched = Object.keys(params)){
      const slot = slots().find((entry) => entry.rule_id === ruleId && !entry.removed), declared = declaredOf(ruleId);
      if (slot?.ownAdd) { own().entries = [...endFrom(own().entries, forRule(ruleId, ['add']), state.date), { kind:'add', rule_id:ruleId, ...(Object.keys(params).length ? { params } : {}), effective_from:state.date }]; return; }
      const kept = {};
      Object.entries(params).forEach(([key, value]) => {
        const usual = slot?.usual?.[key] ?? declared[key]?.default;
        if (value !== usual || (!touched.includes(key) && obj(slot?.mine)[key] !== undefined)) kept[key] = value;
      });
      const rest = endFrom(own().entries, forRule(ruleId, ['override', 'remove']), state.date);
      own().entries = Object.keys(kept).length ? [...rest, { kind:'override', rule_id:ruleId, params:kept, effective_from:state.date }] : rest;
    }
    function setSchedule(kind, scheduleId){
      const of = (choice) => text(choice.earning_kind, '*') === kind;
      const current = own().schedules.filter((choice) => of(choice) && inSpan(choice, state.date)).pop();
      if (text(current?.schedule_id) === text(scheduleId)) return;
      own().schedules = endFrom(own().schedules, of, state.date);
      if (text(scheduleId)) own().schedules.push({ effective_from:state.date, earning_kind:kind, schedule_id:text(scheduleId) });
    }
    function setDistribution(value, extra = {}){
      // A distribution setting has no end: the latest to start applies. Following the default means having none of one's own.
      if (value === '') { own().distribution = []; return; }
      const next = own().distribution.filter((entry) => text(entry.effective_from) < state.date);
      next.push(value === 'as_one' ? { effective_from:state.date, mode:'as_one' } : { effective_from:state.date, mode:'split', method:value, ...extra });
      own().distribution = next;
    }
    const distributionOn = () => own().distribution.filter((entry) => text(entry.effective_from) <= state.date).sort((a, b) => text(a.effective_from).localeCompare(text(b.effective_from))).pop() || null;
    /* What the layers below say about one kind of earning, for the "inherit" choice. */
    function inheritedSchedule(kind){
      const below = layers().slice(0, -1).filter((layer) => covers(layer, state.date));
      for (let index = below.length - 1; index >= 0; index -= 1) {
        const active = arr(below[index].schedules).filter((choice) => inSpan(choice, state.date));
        const found = active.filter((choice) => text(choice.earning_kind, '*') === kind).pop() || active.filter((choice) => text(choice.earning_kind, '*') === '*').pop();
        if (found) return { schedule_id:found.schedule_id, source:below[index].source };
      }
      return null;
    }

    /* A value nobody has set has kept earnings from being worked out: setting it counts from the first of those, or they would stay so. */
    function missingSince(){
      if (readOnly) return '';
      const today = state.date;
      const since = state.unresolved.map((entry) => ({ rule_id:text(entry.rule_id), day:text(entry.earned_at).slice(0, 10) })).filter((entry) => entry.day).sort((a, b) => a.day.localeCompare(b.day)).find((entry) => {
        state.date = entry.day;
        const slot = slots().find((found) => found.rule_id === entry.rule_id && !found.removed);
        return slot && Object.entries(declaredOf(slot.rule_id)).some(([key, declared]) => (slot.params[key] ?? declared?.default) === undefined);
      });
      state.date = today;
      return since?.day || '';
    }

    // ---- Markup ----
    const disabled = readOnly ? 'disabled' : '';
    const selectBox = (attrs, options) => `<span class="pp-select"><select class="pp-input" ${attrs}>${options}</select><i class="fas fa-chevron-down" aria-hidden="true"></i></span>`;
    const pickButton = (attr, label, options) => `<span class="pp-btn pp-comp-pick"><i class="fas fa-plus" aria-hidden="true"></i>${esc(label)}<select ${attr} aria-label="${esc(label)}"><option value="">${esc(label)}</option>${options}</select></span>`;
    const KIND_ICONS = { hourly:'fa-clock', salary:'fa-calendar-check', commission:'fa-percent', piece_rate:'fa-ruler-combined', reimbursement:'fa-receipt', adjustment:'fa-scale-balanced' };
    const sign = () => { const currency = text(state.schedules.find((schedule) => schedule.status !== 'archived')?.currency, 'USD'); try { return new Intl.NumberFormat(globalThis.PlatformLanguage?.formatLocale?.() || undefined, { style:'currency', currency, currencyDisplay:'narrowSymbol' }).formatToParts(0).find((part) => part.type === 'currency')?.value || currency; } catch (_) { return currency; } };
    /* One amount of a rule, in a box that carries its sign; empty shows what applies instead. */
    function paramInput(slot, key, declared){
      const type = typeOf(declared, slot.params[key]), value = slot.params[key], known = value ?? declared?.default, label = text(declared?.label, key);
      const shown = (raw) => (raw === undefined || raw === null ? '' : type === 'cents' || type === 'basis_points' ? Number(raw) / 100 : raw);
      const attrs = `data-comp-param="${esc(key)}" data-comp-type="${type}" aria-label="${esc(label)}" ${disabled}`;
      if (type === 'boolean') return `<select class="pp-input" ${attrs}>${known === undefined ? '<option value=""></option>' : ''}<option value="true" ${known === true ? 'selected' : ''}>${esc(t('yes', 'Yes'))}</option><option value="false" ${known === false ? 'selected' : ''}>${esc(t('no', 'No'))}</option></select>`;
      const box = `<input class="pp-input" ${type === 'text' ? '' : 'type="number" min="0" step="any" inputmode="decimal"'} ${attrs} value="${esc(shown(value))}" placeholder="${esc(shown(declared?.default))}">`;
      return type === 'cents' ? `<span class="pp-comp-amount before"><i aria-hidden="true">${esc(sign())}</i>${box}</span>` : type === 'basis_points' ? `<span class="pp-comp-amount after">${box}<i aria-hidden="true">%</i></span>` : box;
    }
    /* A rule: what it is and who set it, its amount in place, the rest of its numbers under it, and whether it is paid. */
    function ruleRow(slot){
      const declared = declaredOf(slot.rule_id), keys = Object.keys(declared), mine = slot.ownAdd && !slot.removed;
      const state_ = mine ? 'own' : slot.removed ? 'remove' : slot.changed ? 'override' : 'inherit';
      const main = keys.find((key) => ['cents', 'basis_points'].includes(typeOf(declared[key], slot.params[key]))) || '';
      const missing = !slot.removed && keys.some((key) => (slot.params[key] ?? declared[key]?.default) === undefined);
      const definition = obj(versionOn(ruleOf(slot.rule_id)?.versions, state.date)?.definition), name = ruleName(slot.rule_id);
      const usual = main && slot.changed ? paramText(typeOf(declared[main]), slot.usual?.[main] ?? declared[main]?.default) : '';
      const under = [slot.removed ? t('comp_off', 'Not paid') : main ? text(declared[main]?.label) : '', slot.removed ? '' : slot.changed || mine ? originLabel(null) : originLabel(slot.origin)].filter(Boolean).join(' \u00b7 ');
      const reset = slot.changed && !readOnly ? `<button type="button" class="pp-comp-icon" data-comp-mode="inherit" aria-label="${esc(t('comp_back', 'Back to the usual'))}"${tip(usual ? t('comp_back_to', 'Back to the usual {value}', { value:usual }).replace('{value}', usual) : t('comp_back', 'Back to the usual'))}><i class="fas fa-rotate-left" aria-hidden="true"></i></button>` : '';
      const paid = mine
        ? `<button type="button" class="pp-comp-icon" data-comp-mode="remove" aria-label="${esc(t('remove', 'Remove'))}"${tip(t('remove', 'Remove'))} ${disabled}><i class="fas fa-xmark" aria-hidden="true"></i></button>`
        : `<button type="button" class="pp-comp-switch" role="switch" data-comp-mode="${slot.removed ? 'inherit' : 'remove'}" aria-checked="${!slot.removed}" aria-label="${esc(name)}" ${disabled}${tip(slot.removed ? t('comp_pay_again', 'Pay this') : t('comp_stop', 'Stop paying this'))}></button>`;
      const more = slot.removed ? [] : keys.filter((key) => key !== main);
      return `<div class="pp-comp-row${slot.removed ? ' off' : ''}${missing ? ' missing' : ''}${state.filled.rules.has(slot.rule_id) ? ' filled' : ''}" data-key="rule-${esc(slot.rule_id)}" data-comp-rule="${esc(slot.rule_id)}" data-comp-state="${state_}">
        <span class="pp-comp-tile"><i class="fas ${KIND_ICONS[definition.kind] || 'fa-calculator'}" aria-hidden="true"></i></span>
        <span class="pp-comp-name"><b${tip(text(ruleOf(slot.rule_id)?.description))}>${esc(name)}</b><small>${esc(under)}</small></span>
        ${main && !slot.removed ? paramInput(slot, main, declared[main]) : '<span data-comp-none></span>'}
        <span class="pp-comp-acts">${reset}${paid}</span>
        ${more.length ? `<div class="pp-comp-edit">${more.map((key) => `<label><span>${esc(text(declared[key]?.label, key))}</span>${paramInput(slot, key, declared[key])}</label>`).join('')}</div>` : ''}
      </div>`;
    }
    function scheduleRows(){
      const mine = (kind) => own().schedules.filter((choice) => text(choice.earning_kind, '*') === kind && inSpan(choice, state.date)).pop() || null;
      const kinds = EARNING_KINDS.filter(([kind]) => kind === '*' || mine(kind) || state.extraKinds.includes(kind));
      const rows = kinds.map(([kind, label]) => {
        const chosen = mine(kind);
        const inherited = inheritedSchedule(kind);
        const none = who.mode === 'default' ? t('not_set', 'Not set') : inherited ? `${t('comp_default', 'Default')} (${scheduleName(inherited.schedule_id)})` : t('comp_default_none', 'Default (none chosen)');
        const options = [['', none], ...state.schedules.filter((schedule) => schedule.status !== 'archived' || schedule.id === chosen?.schedule_id).map((schedule) => [schedule.id, schedule.name])];
        const source = chosen ? null : inherited?.source;
        return `<div class="pp-comp-line${state.filled.kinds.has(kind) ? ' filled' : ''}" data-key="schedule-${esc(kind)}" data-comp-schedule="${esc(kind)}"><span class="pp-comp-name">${esc(label)}</span>${selectBox(`data-comp-schedule-pick ${disabled} aria-label="${esc(label)}"`, options.map(([value, name]) => `<option value="${esc(value)}" ${value === text(chosen?.schedule_id) ? 'selected' : ''}>${esc(name)}</option>`).join(''))}${chosen || inherited ? pill({ label:originLabel(source), tone:chosen ? 'ok' : 'role' }) : '<span></span>'}</div>`;
      }).join('');
      const more = EARNING_KINDS.filter(([kind]) => !kinds.some(([shown]) => shown === kind));
      return `${rows}${more.length && !readOnly ? `<div class="pp-comp-line add">${pickButton('data-comp-add-kind', t('add_kind_pick', 'Another kind of earning'), more.map(([kind, label]) => `<option value="${esc(kind)}">${esc(label)}</option>`).join(''))}</div>` : ''}`;
    }
    function distributionMarkup(){
      const current = distributionOn();
      const value = !current ? '' : current.mode === 'as_one' ? 'as_one' : text(current.method, 'equal');
      const options = [['', who.mode === 'default' ? t('not_set', 'Not set') : t('follow_default', 'Follow the default')], ['as_one', t('as_one', 'Paid as one')], ['equal', t('split_equal', 'Split equally')], ['shares', t('split_shares', 'Split by shares')], ['rule', t('split_rule', 'Split by a rule')]];
      let extra = '';
      if (value === 'rule') {
        const rule = state.splitRules.find((entry) => entry.id === current.split_rule_id);
        const declared = obj(obj(versionOn(rule?.versions, state.date)?.definition).parameters);
        extra = `<div class="pp-comp-edit"><label><span>${esc(t('split_rule_pick', 'Split rule'))}</span><select class="pp-input" data-comp-split-rule ${disabled}><option value=""></option>${state.splitRules.filter((entry) => entry.status !== 'archived' || entry.id === current.split_rule_id).map((entry) => `<option value="${esc(entry.id)}" ${entry.id === current.split_rule_id ? 'selected' : ''}${tip(entry.description)}>${esc(text(entry.name, entry.id))}</option>`).join('')}</select></label>${Object.keys(declared).map((key) => `<label><span>${esc(text(declared[key]?.label, key))}</span><input class="pp-input" type="number" step="any" data-comp-split-param="${esc(key)}" ${disabled} value="${esc(obj(current.params)[key] ?? '')}" placeholder="${esc(declared[key]?.default ?? '')}"></label>`).join('')}</div>`;
      }
      if (value === 'shares') {
        const members = arr(entity.members).length ? arr(entity.members).map((member) => ({ id:text(member.id, member.user_id), name:text(member.name, member.id, member.user_id) })) : Object.keys(obj(current.shares)).map((id) => ({ id, name:id }));
        extra = `<div class="pp-comp-edit">${members.map((member) => `<label><span>${esc(member.name)}</span><input class="pp-input" type="number" min="0" step="any" data-comp-share="${esc(member.id)}" ${disabled} value="${esc(obj(current.shares)[member.id] ?? '')}"></label>`).join('') || `<span class="pp-comp-params">${esc(t('no_members', 'No members to share among'))}</span>`}</div>`;
      }
      return `<div class="pp-comp-bar"><strong${tip(t('divided_tip', 'How what the group earns reaches its members'))}>${esc(t('divided', 'Divided'))}</strong></div>
        <div class="pp-comp-row split" data-key="divided" data-comp-distribution><span class="pp-comp-name">${esc(t('pay_reaches', 'Pay reaches'))}</span>${selectBox(`data-comp-dist ${disabled} aria-label="${esc(t('pay_reaches', 'Pay reaches'))}"`, options.map(([id, label]) => `<option value="${id}" ${id === value ? 'selected' : ''}>${esc(label)}</option>`).join(''))}${extra}</div>`;
    }
    /** What one earning is for: the project, or the day or week it covers. */
    const unitLabel = (difference) => text(difference.project_title) || (/^\d{4}-\d{2}-\d{2}$/.test(text(difference.unit)) ? shortDay(difference.unit) : text(difference.unit));
    /** A day without the year the change starts in. */
    const shortDay = (day) => text(day).slice(0, 4) === text(state.date).slice(0, 4) ? dayLabel(day).replace(/,? \d{4}$/, '') : dayLabel(day);
    function previewMarkup(){
      const preview = state.preview;
      if (!preview) return '';
      const result = obj(preview.result);
      // A payee preview lists every earning that would post; a default preview lists, per payee, what the change itself moves.
      const lines = who.mode === 'payee'
        ? arr(result.differences).map((difference) => ({ label:`${ruleName(difference.rule_id)} · ${unitLabel(difference)}`, from:difference.posted_cents, to:difference.target_cents, delta:difference.delta_cents, held:difference.handling === 'hold', pay_date:text(difference.pay_date), schedule:text(difference.schedule_name) }))
        : arr(result.payees).flatMap((payee) => arr(payee.differences).map((difference) => ({ label:`${text(payee.payee_name, payee.payee?.id)} · ${ruleName(difference.rule_id)} · ${unitLabel(difference)}`, from:difference.without_change_cents, to:difference.target_cents, delta:difference.change_cents, held:difference.handling === 'hold', pay_date:text(difference.pay_date), schedule:text(difference.schedule_name) })));
      // The same reason for several weeks is said once.
      const unresolved = [...new Map((who.mode === 'payee' ? arr(result.unresolved) : arr(result.payees).flatMap((payee) => arr(payee.unresolved))).map((entry) => [text(entry.reason), entry])).values()];
      // When they are all paid on one day, that is said once.
      const paidOn = (line) => line.pay_date && !line.held ? `${t('paid_on', 'paid')} ${shortDay(line.pay_date)}` : '';
      const days = new Set(lines.map(paidOn)), together = days.size === 1 ? [...days][0] : '', when = (line) => (line.schedule ? tip(line.schedule) : '');
      const total = who.mode === 'payee' ? result.total_delta_cents : result.change_cents;
      return `<div class="pp-comp-preview" data-comp-preview>
        <div><strong>${esc(lines.length === 1 ? t('preview_change_one', '1 earning would change') : lines.length ? t('preview_changes', '{count} earnings would change', { count:lines.length }).replace('{count}', lines.length) : t('preview_none', 'No earnings would change'))}${together ? `<small${when(lines[0])}>, ${esc(together)}</small>` : ''}</strong>${lines.length ? `<b>${esc(signed(total))}</b>` : ''}</div>
        ${lines.slice(0, 12).map((line) => `<div data-comp-difference><span>${esc(line.label)}${Number(line.from) ? `: ${esc(money(line.from))} → ${esc(money(line.to))}` : ''}${line.held ? ` (${esc(t('held', 'held for review'))})` : !together && paidOn(line) ? `<span${when(line)}>, ${esc(paidOn(line))}</span>` : ''}</span><b>${esc(signed(line.delta))}</b></div>`).join('')}
        ${lines.length > 12 ? `<div><span>${esc(`+${lines.length - 12}`)}</span></div>` : ''}
        ${unresolved.slice(0, 3).map((entry) => `<div data-comp-preview-unresolved><span>${esc(t('not_worked_out', 'Could not be worked out'))}: ${esc(text(entry.reason))}</span></div>`).join('')}
      </div>`;
    }
    function render(){
      if (destroyed) return;
      if (!who) { draw(`<div class="pp-state"><strong>${esc(t('comp_none', 'Nothing is paid here'))}</strong></div>`); return; }
      if (state.loading) { draw(`<div class="pp pp-comp" aria-busy="true"><div class="pp-comp-wait"><i></i><i></i><i></i></div></div>`); return; }
      if (state.error) { draw(`<div class="pp pp-comp"><div class="pp-state" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><strong>${esc(state.error)}</strong></div></div>`); return; }
      const rows = slots();
      const present = new Set(rows.filter((slot) => !slot.removed).map((slot) => slot.rule_id));
      const plans = ownPlans();
      const addable = state.rules.filter((rule) => rule.status !== 'archived' && !present.has(rule.id));
      const addablePlans = state.plans.filter((plan) => plan.status !== 'archived' && !plans.some((entry) => entry.plan_id === plan.id));
      // Never an amount for something that could not be worked out: a count, the first reason, and where to look.
      const warning = state.unresolved.length ? `<div class="pp-comp-warn" data-comp-unresolved><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span${tip(text(state.unresolved[0].reason))}>${esc(state.unresolved.length === 1 ? t('unresolved_one', '1 earning could not be worked out') : `${state.unresolved.length} ${t('unresolved_many', 'earnings could not be worked out')}`)}</span><a data-comp-why role="link" tabindex="0">${esc(t('why', 'Why'))}</a></div>` : '';
      const past = state.date < todayKey();
      draw(`<div class="pp pp-comp" data-comp="${who.mode}">
        ${warning}
        <div class="pp-comp-bar"><strong${tip(t('paid_by_tip', 'The pay rules in effect on the day chosen'))}>${esc(t('paid_by', 'Paid by'))}</strong>
          ${who.mode === 'default' ? `<span data-comp-covers>${pill({ label:Number(state.base?.covers_count) === 1 ? t('comp_one_person', '1 person') : `${Number(state.base?.covers_count || 0)} ${t('comp_people', 'people')}`, tone:'role', tooltip:arr(state.base?.covers).slice(0, 12).map((payee) => text(payee.name, payee.id)).join(', ') })}</span>` : ''}
          ${who.mode === 'payee' ? `<a class="pp-comp-link" data-comp-why role="link" tabindex="0"${tip(t('why_tip', 'Opens Payroll on why they are paid what they are'))}>${esc(t('why_paid_link', 'Why'))}</a>${who.payee.type === 'resource_group' ? `<a class="pp-comp-link" data-comp-why="divided" role="link" tabindex="0"${tip(t('divided_tip', 'How what the group earned was divided among its members'))}>${esc(t('how_divided', 'How pay was divided'))}</a>` : ''}` : ''}
        </div>
        ${plans.length ? `<div class="pp-comp-bar" data-key="plans" data-comp-plans>${plans.map((entry) => `<span class="pp-pill role" data-comp-plan="${esc(entry.plan_id)}"><i class="fas fa-layer-group" aria-hidden="true"></i>${esc(text(state.plans.find((plan) => plan.id === entry.plan_id)?.name, entry.plan_id))}${readOnly ? '' : ` <a data-comp-remove-plan role="button" tabindex="0" aria-label="${esc(t('remove', 'Remove'))}" style="cursor:pointer">×</a>`}</span>`).join('')}</div>` : ''}
        <div class="pp-comp-rows" data-comp-rules>${rows.map(ruleRow).join('') || `<div class="pp-comp-line"><span class="pp-comp-params">${esc(t('comp_not_paid_yet', 'Not paid yet'))}</span></div>`}</div>
        ${readOnly ? '' : `<div class="pp-comp-adds" data-key="adds">${pickButton('data-comp-add-rule', t('comp_add_pay', 'Add pay'), addable.map((rule) => `<option value="${esc(rule.id)}">${esc(text(rule.name, rule.id))}</option>`).join(''))}${pickButton('data-comp-add-plan', t('add_plan', 'Add plan'), addablePlans.map((plan) => `<option value="${esc(plan.id)}">${esc(text(plan.name, plan.id))}</option>`).join(''))}</div>`}
        <div class="pp-comp-bar"><strong${tip(t('paid_on_tip', 'The pay schedule that decides when earnings are paid'))}>${esc(t('paid_on', 'Paid on'))}</strong></div>
        <div data-comp-schedules>${scheduleRows()}</div>
        ${divides() ? distributionMarkup() : ''}
        <div class="pp-comp-line" data-key="starts"><strong${tip(t('from_tip', 'Changes made here start on this day. What was in effect before ends the day before.'))}>${esc(t('comp_starts', 'Starts'))}</strong><span class="pp-comp-date" data-patch-opaque data-key="${esc(state.dateDrawn)}"><input class="pp-input" type="date" data-comp-date aria-label="${esc(t('comp_starts', 'Starts'))}" value="${esc(state.dateDrawn)}" ${disabled}></span>${past && !readOnly ? pill({ label:t('comp_backdated', 'Backdated'), tone:'warn', tooltip:t('comp_backdated_tip', 'What was earned from that day is worked out again, and any difference is posted as a correction. Nothing already paid is changed.') }) : '<span></span>'}</div>
        ${readOnly || bare ? '' : `<div class="pp-comp-foot"><button type="button" class="pp-btn" data-comp-preview-run ${dirty() && !state.busy ? '' : 'disabled'}${tip(t('preview_tip', 'Works out what this would change. Nothing is saved.'))}><i class="fas fa-magnifying-glass-chart" aria-hidden="true"></i>${esc(t('preview_changes_button', 'Preview changes'))}</button><span class="status ${state.statusBad ? 'bad' : ''}" data-comp-status>${esc(state.status)}</span></div>`}
        ${bare ? '' : previewMarkup()}
      </div>`);
    }
    /* Drawn over what is there, so a box being typed in keeps its place. Whose a rule is, is set after: it is not what the row is. */
    function draw(html){
      if (kit.patch) kit.patch(container, html, { key:(node) => node.getAttribute?.('data-key') || null, preserve:['data-comp-state', 'data-comp-mode'] }); else container.innerHTML = html;
      const wanted = document.createElement('template');
      wanted.innerHTML = html;
      wanted.content.querySelectorAll('[data-comp-rule]').forEach((row) => {
        const drawn = [...container.querySelectorAll('[data-comp-rule]')].find((node) => node.dataset.compRule === row.dataset.compRule);
        if (!drawn) return;
        drawn.dataset.compState = row.dataset.compState;
        const from = row.querySelectorAll('[data-comp-mode]'), to = drawn.querySelectorAll('[data-comp-mode]');
        to.forEach((button, index) => { if (from[index]) button.dataset.compMode = from[index].dataset.compMode; });
      });
    }

    // ---- Loading, previewing and saving ----
    function payload(){
      const draft = own();
      const live = distributionOn();
      if (live?.method === 'rule' && !text(live.split_rule_id)) throw new Error(t('need_split_rule', 'Choose the split rule'));
      if (live?.method === 'shares' && !Object.keys(obj(live.shares)).length) throw new Error(t('need_shares', 'Give at least one member a share'));
      const empty = draft.entries.find((entry) => entry.kind === 'override' && !Object.keys(obj(entry.params)).length && inSpan(entry, state.date));
      if (empty) throw new Error(`${ruleName(empty.rule_id)}: ${t('comp_need_value', 'set a value, or go back to the default')}`);
      return {
        ...(who.mode === 'payee' ? { payee:who.payee } : { subject:who.subject }),
        entries:draft.entries.map((entry) => pick(entry, ENTRY_FIELDS)),
        ...(draft.distribution.length ? { distribution:draft.distribution.map((entry) => pick(entry, DISTRIBUTION_FIELDS)) } : {}),
        schedules:draft.schedules.map((choice) => pick(choice, CHOICE_FIELDS)),
        expected_revision:Number(state.base?.revision || 0)
      };
    }
    function changed(){ state.preview = null; state.previewKey = ''; state.status = ''; state.statusBad = false; try { context.onDirty?.(dirty()); context.onChange?.(); } catch (_) {} render(); }
    async function load(){
      state.loading = true; state.error = ''; render();
      try {
        if (!pay) throw new Error(t('comp_unavailable', 'Pay is not available here'));
        const [base, rules, plans, schedules, unresolved] = await Promise.all([
          who.mode === 'payee' ? pay.setup(orgId, who.payee) : pay.default(orgId, who.subject), known.rules || pay.rules(orgId), known.plans || pay.plans(orgId),
          known.schedules || window.PayrollAPI.schedules.list(orgId, { includeArchived:true }).catch(() => ({ schedules:[] })),
          who.mode === 'payee' && typeof pay.unresolved === 'function' ? pay.unresolved(orgId).catch(() => []) : Promise.resolve([])
        ]);
        if (destroyed) return;
        Object.assign(state, { base:obj(base), rules:arr(rules), plans:arr(plans), schedules:arr(schedules?.schedules || schedules) });
        state.unresolved = arr(unresolved).filter((entry) => entry?.payee?.type === who.payee?.type && text(entry?.payee?.id) === who.payee?.id);
        state.draft = { entries:arr(state.base.entries).map((entry) => pick(entry, ENTRY_FIELDS)), schedules:arr(state.base.schedules).map((choice) => ({ ...pick(choice, CHOICE_FIELDS), earning_kind:text(choice.earning_kind, '*') })), distribution:arr(state.base.distribution).map((entry) => pick(entry, DISTRIBUTION_FIELDS)) };
        state.baseline = draftKey();
        state.date = state.dateDrawn = missingSince() || state.date;
        if (divides() && typeof pay.splitRules === 'function') state.splitRules = known.splitRules || arr(await pay.splitRules(orgId).catch(() => []));
        state.loading = false;
      } catch (error) { state.loading = false; state.error = error?.message || t('load_failed', 'Could not load'); }
      render();
    }
    async function preview(){
      let body;
      try { body = payload(); } catch (error) { state.status = error.message; state.statusBad = true; render(); return false; }
      state.busy = true; state.status = t('previewing', 'Working out what this changes'); state.statusBad = false; render();
      try {
        state.preview = { result:await (who.mode === 'payee' ? pay.previewSetup(orgId, body) : pay.previewDefault(orgId, body)) };
        state.previewKey = draftKey();
        state.status = t('nothing_saved', 'Nothing is saved yet');
      } catch (error) { state.preview = null; state.status = error?.message || t('preview_failed', 'The preview could not be worked out'); state.statusBad = true; }
      state.busy = false; render();
      return !!state.preview;
    }
    async function save({ unseen = false } = {}){
      if (!dirty() || readOnly) return;
      // Nothing is saved unseen: the first save shows what would change, the second saves it.
      // The refusal is a notice, not a failure: `code` tells the modal to stay open and say so plainly.
      if (!unseen && state.previewKey !== draftKey()) {
        const shown = await preview();
        const result = obj(state.preview?.result), moves = (of) => arr(of.differences).length + arr(of.unresolved).length > 0;
        // A change that moves nothing has nothing to check: it is saved at once.
        if (!shown || moves(result) || arr(result.payees).some(moves)) throw Object.assign(new Error(shown ? t('check_preview', 'Check what this changes, then save again') : state.status), { code:shown ? 'preview_required' : 'preview_failed' });
      }
      state.busy = true; state.status = t('saving', 'Saving'); state.statusBad = false; render();
      try {
        await (who.mode === 'payee' ? pay.saveSetup(orgId, payload()) : pay.saveDefault(orgId, payload()));
        state.busy = false; state.preview = null; state.previewKey = '';
        await load();
        state.status = t('saved', 'Saved'); render();
        try { context.onDirty?.(false); context.onSaved?.(); } catch (_) {}
      } catch (error) { state.busy = false; state.status = error?.message || t('save_failed', 'Could not save'); state.statusBad = true; render(); throw error; }
    }

    // ---- Events ----
    const rowParams = (row) => { const params = {}; row.querySelectorAll('[data-comp-param]').forEach((input) => { const value = paramParse(input.dataset.compType, input.value); if (value !== undefined) params[input.dataset.compParam] = value; }); return params; };
    function onClick(event){
      const element = event.target.closest('[data-comp-mode],[data-comp-preview-run],[data-comp-why],[data-comp-remove-plan]');
      if (!element || !container.contains(element)) return;
      if (element.dataset.compMode) { setMode(element.closest('[data-comp-rule]').dataset.compRule, element.dataset.compMode); changed(); }
      else if (element.dataset.compPreviewRun !== undefined) preview();
      else if (element.dataset.compRemovePlan !== undefined) { const planId = element.closest('[data-comp-plan]').dataset.compPlan; own().entries = endFrom(own().entries, (entry) => entry.kind === 'plan' && entry.plan_id === planId, state.date); changed(); }
      else if (element.dataset.compWhy !== undefined) {
        // The payee's own Why on the Payroll tab (payroll/app.js reads payrollWhy); "divided" opens how a group's pay was divided.
        event.preventDefault();
        const route = { tab:'payroll', payrollView:'payees', ...(who.mode === 'payee' ? { payrollWhy:`${who.payee.type}:${who.payee.id}`, payrollWhyTab:text(element.dataset.compWhy) } : {}) };
        try { window.Portal?.navigation?.push?.(route, { source:'people-compensation' }); } catch (_) {}
      }
    }
    /* A row's amounts as they stand. One that is not a number yet waits until it is. */
    function typed(control){
      if (control.validity?.badInput) return false;
      const row = control.closest('[data-comp-rule]');
      state.filled.rules.delete(row.dataset.compRule);
      setParams(row.dataset.compRule, rowParams(row), [control.dataset.compParam]);
      return true;
    }
    // An amount counts as it is typed, so what it changes can be shown beside it and Save is there at once.
    function onTyping(event){
      if (readOnly || !event.target.matches?.('input[data-comp-param],input[data-comp-split-param],input[data-comp-share]')) return;
      if (event.type === 'input' && event.target.dataset.compParam !== undefined) { if (typed(event.target)) changed(); return; }
      try { context.onDirty?.(event.type === 'input' || dirty()); } catch (_) {}
    }
    function onChange(event){
      const control = event.target;
      const data = control.dataset || {};
      if (data.compDate !== undefined) { if (/^\d{4}-\d{2}-\d{2}$/.test(control.value)) state.date = control.value; state.preview = null; state.previewKey = ''; render(); return; }
      if (data.compAddRule !== undefined && control.value) own().entries.push({ kind:'add', rule_id:control.value, effective_from:state.date });
      else if (data.compAddPlan !== undefined && control.value) own().entries.push({ kind:'plan', plan_id:control.value, effective_from:state.date });
      else if (data.compParam !== undefined) { if (!typed(control)) return; }
      else if (data.compSchedulePick !== undefined) setSchedule(control.closest('[data-comp-schedule]').dataset.compSchedule, control.value);
      else if (data.compAddKind !== undefined && control.value) { state.extraKinds.push(control.value); render(); return; }
      else if (data.compDist !== undefined) setDistribution(control.value);
      else if (data.compSplitRule !== undefined || data.compSplitParam !== undefined || data.compShare !== undefined) {
        const row = control.closest('[data-comp-distribution]');
        const method = row.querySelector('[data-comp-dist]').value;
        if (method === 'rule') {
          const params = {};
          row.querySelectorAll('[data-comp-split-param]').forEach((input) => { if (input.value !== '' && Number.isFinite(Number(input.value))) params[input.dataset.compSplitParam] = Number(input.value); });
          setDistribution('rule', { split_rule_id:row.querySelector('[data-comp-split-rule]').value, ...(data.compSplitRule === undefined && Object.keys(params).length ? { params } : {}) });
        } else {
          const shares = {};
          row.querySelectorAll('[data-comp-share]').forEach((input) => { if (Number(input.value) > 0) shares[input.dataset.compShare] = Number(input.value); });
          setDistribution('shares', { shares });
        }
      } else return;
      changed();
    }
    container.addEventListener('click', onClick);
    container.addEventListener('change', onChange);
    // A value still being typed can be saved at once: pressing Save is what ends the typing, and a disabled button loses that press.
    container.addEventListener('input', onTyping); container.addEventListener('focusout', onTyping);
    /* Filled in from what the assistant sends (payroll_settings_fill, `pay`): the same changes a person would make here. */
    function apply(values = {}){
      if (!state.draft || readOnly) return false;
      if (/^\d{4}-\d{2}-\d{2}$/.test(text(values.effective_from))) state.date = state.dateDrawn = text(values.effective_from);
      const plan = text(values.add_plan_id), gone = text(values.remove_plan_id);
      if (gone) own().entries = endFrom(own().entries, (entry) => entry.kind === 'plan' && entry.plan_id === gone, state.date);
      if (plan && !ownPlans().some((entry) => entry.plan_id === plan)) { own().entries.push({ kind:'plan', plan_id:plan, effective_from:state.date }); arr(versionOn(state.plans.find((entry) => entry.id === plan)?.versions, state.date)?.rules).forEach((ref) => state.filled.rules.add(text(ref.rule_id))); }
      arr(values.rules).forEach((given) => {
        const id = text(given?.rule_id), slot = () => slots().find((entry) => entry.rule_id === id);
        if (!ruleOf(id)) return;
        state.filled.rules.add(id);
        if (given.off) { if (slot() && !slot().removed) setMode(id, 'remove'); return; }
        if (slot()?.removed) setMode(id, 'inherit');
        if (!slot()) own().entries.push({ kind:'add', rule_id:id, ...(Object.keys(obj(given.params)).length ? { params:{ ...given.params } } : {}), effective_from:state.date });
        else if (Object.keys(obj(given.params)).length) setParams(id, { ...slot().params, ...given.params }, Object.keys(given.params));
      });
      arr(values.schedules).forEach((choice) => { const kind = text(choice?.earning_kind, '*'); state.filled.kinds.add(kind); setSchedule(kind, choice?.schedule_id); });
      changed();
      return true;
    }
    /* What is paid from the chosen day as the form stands: the rules with their amounts, and the schedule of each kind. */
    const view = () => ({ from:state.date, rules:slots().filter((slot) => !slot.removed).map((slot) => ({ rule_id:slot.rule_id, params:slot.params })), schedules:Object.fromEntries(EARNING_KINDS.map(([kind]) => [kind, own().schedules.filter((choice) => text(choice.earning_kind, '*') === kind && inSpan(choice, state.date)).pop()?.schedule_id || (kind === '*' ? inheritedSchedule('*')?.schedule_id : '')]).filter(([, id]) => id)) });
    const ready = who ? load() : Promise.resolve(render());
    return {
      save, ready, dirty, payload, apply, view,
      destroy(){ destroyed = true; container.removeEventListener('click', onClick); container.removeEventListener('change', onChange); container.removeEventListener('input', onTyping); container.removeEventListener('focusout', onTyping); container.replaceChildren(); }
    };
  }

  People.compensationPanel = { mount };
  if (People.slots?.register) People.slots.register('compensation', { kinds:[...PAYEE_KINDS, ...Object.keys(DEFAULT_KINDS)], mount });
})();

/* What automation did and will do on a lead: the Automation section of the CRM lead drawer
 * (docs/architecture/crm.md, "Automation on a lead"). It draws one read,
 * GET /v1/crm/organizations/:org/projects/:project/automation, and stores nothing.
 *
 *   FirstMateCrmAutomationActivity.mount(host, { orgId, projectId, canManage })
 *
 * A redraw of the drawer mounts it again: the last read for the project is drawn at once and
 * the cards are only replaced when the new read differs.
 */
(function(){
  'use strict';
  if (window.FirstMateCrmAutomationActivity) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('crm', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const term = (key, fallback) => (key && globalThis.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const lower = (value) => text(value).toLowerCase();

  function ensureStyles(){
    if (document.getElementById('crm-automations-styles')) return;
    const link = document.createElement('link');
    link.id = 'crm-automations-styles'; link.rel = 'stylesheet';
    link.href = SCRIPT_SRC ? SCRIPT_SRC.replace(/automation-activity\.js(\?.*)?$/, 'automations.css$1') : '../libraries/apps/crm/automations.css';
    document.head.appendChild(link);
  }

  const KIND = {
    text: ['fa-comment-sms', () => L('auto_kind_text', 'Text')],
    email: ['fa-envelope', () => L('auto_kind_email', 'Email')],
    call_list: ['fa-phone', () => term('crm.call_list', 'Call list')],
    todo: ['fa-square-check', () => L('auto_kind_todo', 'To-do')],
    outcome: ['fa-flag-checkered', () => L('auto_kind_outcome', 'Outcome')],
    pipeline: ['fa-diagram-project', () => term('crm.pipeline', 'Pipeline')],
    other: ['fa-bolt', () => L('auto_kind_other', 'Automation')]
  };
  const kindIcon = (kind) => (KIND[kind] || KIND.other)[0];
  const kindLabel = (kind) => (KIND[kind] || KIND.other)[1]();

  /** "Tue, Dec 8, 9:00 AM": a time someone plans around, so never "in 3 days". */
  function at(value){
    const t = Date.parse(text(value)); if (!Number.isFinite(t)) return '';
    const d = new Date(t), now = new Date();
    return d.toLocaleString(undefined, { weekday:'short', month:'short', day:'numeric', hour:'numeric', minute:'2-digit', ...(d.getFullYear() !== now.getFullYear() ? { year:'numeric' } : {}) });
  }

  /** Why a cadence ended, in words. */
  function endedText(ended){
    if (!ended) return '';
    const when = at(ended.at);
    const reason = {
      replied: L('auto_end_replied', 'Stopped: the customer replied'),
      stage_finished: L('auto_end_stage', 'Stopped: the {stage} was finished', { stage: lower(term('work.stage', 'stage')) }),
      lost: L('auto_end_lost', 'Stopped: the {lead} was lost', { lead: lower(term('crm.lead', 'lead')) }),
      person: L('auto_end_person', 'Stopped by a person'),
      removed: L('auto_end_removed', 'Stopped: the automation was removed'),
      canceled: L('auto_end_canceled', 'Stopped: canceled'),
      event: L('auto_end_event', 'Stopped: {event}', { event: text(ended.event) })
    }[ended.reason] || L('auto_end_other', 'Stopped');
    return when ? `${reason} · ${when}` : reason;
  }

  function stepStatus(step, cadence){
    if (step.status === 'done') return [ 'done', L('auto_step_sent', 'Done {when}', { when: at(step.at) }) ];
    if (step.status === 'failed') return [ 'failed', L('auto_step_failed', 'Failed {when}', { when: at(step.at) }) ];
    if (step.status === 'held') return [ 'held', L('auto_step_held', 'Not sent: its conditions were not met ({when})', { when: at(step.at) }) ];
    if (step.status === 'running') return [ 'next', L('auto_step_running', 'Running now') ];
    if (step.status === 'scheduled') return [ 'next', step.overdue ? L('auto_step_due', 'Due now') : L('auto_step_scheduled', 'Scheduled for {when}', { when: at(step.due_at) }) ];
    if (step.status === 'stopped') return [ 'off', cadence.ended?.reason === 'replied' ? L('auto_step_off_reply', 'Not sent: the customer replied') : L('auto_step_off', 'Not sent: the cadence stopped') ];
    return [ 'off', L('auto_step_waiting', 'Waiting to start') ];
  }

  const actionLine = (action) => {
    const body = action.kind === 'email' ? [action.subject, action.text].filter(Boolean).join(': ') : action.text;
    return `<div class="crm-auto-act"><i class="fas ${kindIcon(action.kind)}" aria-hidden="true"></i><span class="crm-auto-kind">${esc(kindLabel(action.kind))}</span>${body ? `<span class="crm-auto-body">${esc(body)}</span>` : ''}${action.status === 'failed' && action.error ? `<span class="crm-auto-error">${esc(action.error)}</span>` : ''}</div>`;
  };

  function cadenceHtml(cadence, options){
    const state = cadence.state;
    const pill = state === 'running' ? ['on', L('auto_running', 'Running')] : state === 'finished' ? ['done', L('auto_finished', 'Finished')] : state === 'stopped' ? ['off', L('auto_stopped', 'Stopped')] : ['off', L('auto_not_started', 'Not started')];
    const progress = L('auto_progress', '{done} of {total} done', { done: cadence.steps_done, total: cadence.steps_total });
    const next = cadence.next ? L('auto_next', 'Next: {what}, {when}', { what: arr(cadence.next.kinds).map((kind) => lower(kindLabel(kind))).join(' + '), when: at(cadence.next.due_at) }) : '';
    const summary = state === 'stopped' ? endedText(cadence.ended) : state === 'finished' ? L('auto_all_sent', 'Every step has run') : next;
    return `<div class="crm-auto-cad" data-cadence="${esc(cadence.node_id)}" data-state="${esc(state)}">
      <div class="crm-auto-head"><span class="crm-auto-title">${esc(cadence.title || L('auto_cadence', 'Cadence'))}</span><span class="crm-auto-pill ${pill[0]}">${esc(pill[1])}</span></div>
      <div class="crm-auto-sub">${cadence.stage_title ? `<span>${esc(cadence.stage_title)}</span>` : ''}<span data-progress>${esc(progress)}</span></div>
      <div class="crm-auto-dots" role="img" aria-label="${esc(progress)}">${arr(cadence.steps).map((step) => `<i class="${esc(stepStatus(step, cadence)[0])}"></i>`).join('')}</div>
      ${summary ? `<div class="crm-auto-summary" data-summary>${esc(summary)}</div>` : ''}
      <details class="crm-auto-steps"${options.open?.has(cadence.node_id) ? ' open' : ''}><summary>${esc(L('auto_steps', 'Steps'))}</summary><ol>${arr(cadence.steps).map((step) => { const [cls, label] = stepStatus(step, cadence); return `<li class="${esc(cls)}" data-step="${esc(step.id)}" data-status="${esc(step.status)}">${arr(step.actions).map(actionLine).join('')}<div class="crm-auto-when">${esc(label)}</div></li>`; }).join('')}</ol></details>
      ${options.canManage && cadence.template_id && cadence.stage_id ? `<button type="button" class="crm-auto-edit" data-auto-manage data-template="${esc(cadence.template_id)}" data-stage="${esc(cadence.stage_id)}">${esc(L('auto_edit', 'Change this automation'))}</button>` : ''}
    </div>`;
  }

  function historyHtml(history, showAll){
    const rows = arr(history);
    if (!rows.length) return '';
    const shown = showAll ? rows : rows.slice(0, 5);
    const from = (entry) => entry.source?.type === 'cadence' ? entry.source.title : entry.source?.type === 'rule' ? L('auto_from_rule', 'Company rule') : entry.source?.type === 'flow' ? L('auto_from_flow', 'Flow') : entry.stage_title || entry.source?.title || '';
    return `<div class="crm-auto-history"><div class="crm-auto-label">${esc(L('auto_history', 'What went out'))}</div><ul>${shown.map((entry) => `<li class="${entry.status === 'failed' ? 'failed' : ''}"><i class="fas ${kindIcon(entry.kind)}" aria-hidden="true"></i><div><div class="crm-auto-what"><span class="crm-auto-kind">${esc(kindLabel(entry.kind))}</span>${esc([entry.subject, entry.text].filter(Boolean).join(': '))}</div><div class="crm-auto-when">${esc([entry.status === 'failed' ? L('auto_failed', 'Failed') : '', at(entry.at), from(entry)].filter(Boolean).join(' · '))}</div></div></li>`).join('')}</ul>${rows.length > shown.length ? `<button type="button" class="crm-auto-more" data-auto-all>${esc(L('auto_show_all', 'Show all {n}', { n: rows.length }))}</button>` : ''}</div>`;
  }

  function countsText(counts){
    const c = counts || {};
    const parts = [
      c.text ? L('auto_count_texts', '{n} texts', { n: c.text }) : '', c.email ? L('auto_count_emails', '{n} emails', { n: c.email }) : '',
      c.call_list ? L('auto_count_calls', '{n} call list entries', { n: c.call_list }) : '', c.todo ? L('auto_count_todos', '{n} to-dos', { n: c.todo }) : ''
    ].filter(Boolean);
    return parts.length ? L('auto_counts', '{list} sent automatically', { list: parts.join(' · ') }) : '';
  }

  const cache = new Map();   // `${orgId}:${projectId}` -> the last read
  const view = new Map();    // the same key -> { open: Set of expanded cadences, all: bool }

  function draw(host, activity, options, ui){
    const cadences = arr(activity?.cadences), history = arr(activity?.history);
    const empty = !cadences.length && !history.length;
    host.dataset.automationState = empty ? 'empty' : 'ready';
    host.innerHTML = `<h4>${esc(L('auto_section', 'Automation'))}</h4>
      ${empty ? `<div class="crm-auto-empty">${esc(L('auto_none', 'Nothing has run automatically here.'))}${options.canManage ? ` <button type="button" class="crm-auto-edit" data-auto-manage data-template="${esc(options.templateId || '')}" data-stage="${esc(options.stageId || '')}">${esc(L('auto_set_up', 'Set up automations'))}</button>` : ''}</div>` : ''}
      ${countsText(activity?.counts) ? `<div class="crm-auto-counts" data-counts>${esc(countsText(activity.counts))}</div>` : ''}
      ${cadences.map((cadence) => cadenceHtml(cadence, { ...options, open: ui.open })).join('')}
      ${historyHtml(history, ui.all)}`;
  }

  function mount(host, options = {}){
    if (!host || !options.orgId || !options.projectId) return;
    ensureStyles();
    const key = `${options.orgId}:${options.projectId}`;
    if (!view.has(key)) view.set(key, { open: new Set(), all: false });
    const ui = view.get(key);
    host.classList.add('crm-auto');
    let drawn = '';
    const show = (activity) => { const next = JSON.stringify(activity); if (next === drawn) return; drawn = next; draw(host, activity, options, ui); };
    if (cache.has(key)) show(cache.get(key)); else host.innerHTML = `<h4>${esc(L('auto_section', 'Automation'))}</h4><div class="crm-loading"></div>`;
    host.onclick = (event) => {
      const manage = event.target.closest('[data-auto-manage]');
      if (manage) { window.FirstMateCrmAutomations?.open?.({ template_id: manage.dataset.template || '', stage_id: manage.dataset.stage || '' }); return; }
      if (event.target.closest('[data-auto-all]')) { ui.all = true; drawn = ''; show(cache.get(key)); }
    };
    // Which cadences are expanded survives the drawer's redraws.
    host.addEventListener('toggle', (event) => { const card = event.target.closest?.('[data-cadence]'); if (!card) return; event.target.open ? ui.open.add(card.dataset.cadence) : ui.open.delete(card.dataset.cadence); }, true);
    return window.PlatformAPI.request(`${location.origin}/v1/crm/organizations/${encodeURIComponent(options.orgId)}/projects/${encodeURIComponent(options.projectId)}/automation`)
      .then((response) => { cache.set(key, response.automation); if (host.isConnected) show(response.automation); return response.automation; })
      .catch((error) => { if (host.isConnected && !cache.has(key)) host.innerHTML = `<h4>${esc(L('auto_section', 'Automation'))}</h4><div class="crm-auto-empty">${esc(error?.message || L('auto_failed_load', 'This could not be loaded.'))}</div>`; });
  }

  window.FirstMateCrmAutomationActivity = { mount, endedText, countsText };
})();

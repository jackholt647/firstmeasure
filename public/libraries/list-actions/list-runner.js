/* public/libraries/list-actions/list-runner.js
 * The list runner (docs/architecture/list-actions.md, "Lists"): go through a set of leads, projects or contacts one at
 * a time. It is the CRM's worklist as its own library, so every list is worked in the same place:
 *   - a transient set of rows (checked rows, a view, a stage) worked now and forgotten, or
 *   - a saved list (a call list, a worklist, a list that plays a flow per entry) that keeps its place on the server:
 *     it can be left and picked up later, and two people working one list never get the same entry.
 * Each entry is worked with its step: a flow (the list's flow, the entry's call script, or the lead's waiting run),
 * otherwise the result form (what happened, the outcome, a note, when to try again). It writes nothing of its own:
 * a result goes through the CRM's result writer, a call through the phone, a flow through its run.
 * Looks are the CRM's (crm.css, "Worklist"); list-runner.css only adds the standalone overlay and the narrow layout.
 */
(function(root){
  'use strict';
  if (root.FirstMateListRunner) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const DAY = 86400000;
  const CLAIM_RENEW_MS = 5 * 60 * 1000;

  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = root.PlatformLanguage?.text?.('lists', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const term = (key, fallback) => (key && root.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const initials = (name) => text(name).split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
  const isoDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const currentOrg = () => text(root.__APP?.userOrgId || root.__APP?.orgId);
  const listsApi = () => root.PlatformAPI?.lists;
  const crmApi = () => root.PlatformAPI?.crm;
  const defaultToast = (message, ok = true) => {
    const ui = root.Portal?.ui || root.PlatformUI;
    if (ui?.showToast) ui.showToast(ok ? L('done', 'Done') : L('not_done', 'Not done'), message, ok);
  };

  function ensureStyles(){
    const add = (marker, href) => {
      if (document.querySelector(`link[${marker}]`)) return;
      const link = document.createElement('link');
      link.rel = 'stylesheet'; link.setAttribute(marker, ''); link.href = href;
      document.head.appendChild(link);
    };
    const version = (SCRIPT_SRC.match(/\?.*$/) || [''])[0];
    const base = SCRIPT_SRC ? SCRIPT_SRC.replace(/list-actions\/list-runner\.js(\?.*)?$/, '') : '../libraries/';
    // The CRM's stylesheet carries the worklist's look; outside the CRM tab it is loaded here.
    if (![...document.styleSheets].some((sheet) => /apps\/crm\/crm\.css/.test(sheet.href || ''))) add('data-list-runner-crm-css', `${base}apps/crm/crm.css${version}`);
    add('data-list-runner-css', `${base}list-actions/list-runner.css${version}`);
  }

  // ---- What the organization's results are (the outcomes a result chooses from) ---------------------------------
  const outcomeCache = new Map();
  function outcomesFor(orgId, given){
    if (Array.isArray(given)) return Promise.resolve(given);
    if (!outcomeCache.has(orgId)) outcomeCache.set(orgId, Promise.resolve(crmApi()?.meta?.(orgId)).then((meta) => arr(meta?.outcomes), () => { outcomeCache.delete(orgId); return []; }));
    return outcomeCache.get(orgId);
  }

  /** The project and contact behind a row, with the results recorded on the project. */
  async function defaultLoadRecord(orgId, row){
    const api = root.PlatformAPI || {};
    const projectId = text(row.project_id), contactId = text(row.contact_id);
    const contactOf = (id) => api.contacts.get(orgId, id).then((r) => ({ ...obj(r.contact || r), project_ids: arr(r.project_ids) })).catch(() => null);
    const [project, contact, results] = await Promise.all([
      projectId ? api.projects.get(orgId, projectId).then((r) => ({ id: projectId, ...obj(r.document?.data), revision: r.document?.revision })).catch(() => null) : null,
      contactId ? contactOf(contactId) : null,
      projectId ? Promise.resolve(crmApi()?.projectResults?.(orgId, projectId)).then((r) => arr(r?.results)).catch(() => []) : []
    ]);
    // A project row may not name its contact: the project's projection does.
    const linkedId = !contact && project ? text(project.primary_contact_id || project.contact_id || arr(project.contact_ids)[0]) : '';
    return { row, project, contact: contact || (linkedId ? await contactOf(linkedId) : null), results };
  }
  function defaultTimeline(record, outcomes){
    const items = arr(record.results).map((r) => ({ at: r.created_at, what: `${arr(outcomes).find((o) => o.id === r.outcome_id)?.label || r.outcome_id} · ${r.channel}`, note: r.note }));
    if (!items.length) return `<p class="crm-dim">${esc(L('no_history', 'Nothing has happened yet.'))}</p>`;
    const at = (value) => { const t = Date.parse(text(value)); return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'short' }) : ''; };
    return `<ul class="crm-timeline">${items.slice(0, 40).map((i) => `<li><div class="crm-when">${esc(at(i.at))}</div><div class="crm-what">${esc(i.what)}</div>${i.note ? `<div class="crm-note">${esc(i.note)}</div>` : ''}</li>`).join('')}</ul>`;
  }
  const phonesOf = (contact, row) => [...new Set([...arr(contact?.phones).map((p) => p.value || p), contact?.phone, row?.contact_phone, row?.phone].map(text).filter(Boolean))];
  const emailsOf = (contact, row) => [...new Set([...arr(contact?.emails).map((p) => p.value || p), contact?.email, row?.contact_email, row?.email].map(text).filter(Boolean))];
  function openProjectWindow(project, tab){
    if (!project) return;
    const open = root.Portal?.modules?.request?.openProject;
    if (open) open({ ...project }, tab ? { tab } : {});
    else root.dispatchEvent(new CustomEvent('fm:projects:open', { detail:{ project, ...(tab ? { tab } : {}) } }));
  }

  // ---- The result form ------------------------------------------------------------------------------------------
  const DISPOSITIONS = () => [['answered', L('answered', 'Talked')], ['voicemail', L('voicemail', 'Left voicemail')], ['no_answer', L('no_answer', 'No answer')], ['texted', L('texted', 'Texted')], ['emailed', L('emailed', 'Emailed')], ['met', L('met', 'Met')]];
  const CHANNEL = { texted: 'text', emailed: 'email', met: 'visit' };
  /**
   * Recording a result: what happened, the outcome, a note, and when to try again. `options`: orgId, row, project,
   * contact, outcomes, inline (no heading or Cancel), saveLabel, disposition, onDone(result), toast.
   */
  function resultForm(slot, options = {}){
    const { row = {}, project, contact } = options;
    const orgId = text(options.orgId) || currentOrg(), toast = options.toast || defaultToast;
    const outcomes = arr(options.outcomes);
    const form = { disposition: options.disposition || 'answered', outcome: '', note: '', follow_up_at: '' };
    const quick = [[1, L('tomorrow', 'Tomorrow')], [2, L('in_2_days', 'In 2 days')], [7, L('next_week', 'Next week')], [30, L('next_month', 'Next month')]];
    const render = () => {
      const chosen = outcomes.find((o) => o.id === form.outcome);
      slot.innerHTML = `<div class="${options.inline ? '' : 'crm-section'}">${options.inline ? '' : `<h4>${esc(term('crm.disposition', 'Result'))}</h4>`}
        <div class="crm-disposition" role="group" aria-label="${esc(L('what_happened', 'What happened'))}">${DISPOSITIONS().map(([v, l]) => `<button type="button" class="crm-btn small ${form.disposition === v ? 'primary' : ''}" data-rd="${v}" aria-pressed="${form.disposition === v}">${esc(l)}</button>`).join('')}</div>
        <div class="crm-outcomes">${outcomes.map((o) => `<button type="button" class="crm-outcome" data-ro="${esc(o.id)}" aria-pressed="${form.outcome === o.id}"><span class="dot" style="background:${esc(o.color || '#98a2b3')}"></span>${esc(o.label)}</button>`).join('')}</div>
        ${chosen?.action === 'reschedule' ? `<label class="crm-field"><span>${esc(L('try_again_on', 'Try again on'))}</span><input type="date" data-rf value="${esc(form.follow_up_at)}" placeholder="${esc(L('use_schedule', 'Use the follow-up schedule'))}"><div class="crm-quick">${quick.map(([d, l]) => `<button type="button" class="crm-btn small" data-rq="${d}">${esc(l)}</button>`).join('')}<span class="crm-dim" style="align-self:center">${esc(form.follow_up_at ? '' : L('blank_uses_schedule', 'Blank uses the follow-up schedule'))}</span></div></label>` : ''}
        <label class="crm-field"><span>${esc(L('note', 'Note'))}</span><textarea data-rn rows="3" placeholder="${esc(L('note_placeholder', 'What did they say?'))}">${esc(form.note)}</textarea></label>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">${options.inline ? '' : `<button type="button" class="crm-btn small ghost" data-rcancel>${esc(L('cancel', 'Cancel'))}</button>`}<button type="button" class="crm-btn ${options.inline ? '' : 'small'} primary" data-rsave ${form.outcome ? '' : 'disabled'}>${esc(options.saveLabel || L('save_result', 'Save result'))}</button></div></div>`;
    };
    render();
    slot.onclick = async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.rd) { form.disposition = b.dataset.rd; render(); }
      else if (b.dataset.ro) { form.outcome = b.dataset.ro; render(); }
      else if (b.dataset.rq) { form.follow_up_at = isoDay(new Date(Date.now() + Number(b.dataset.rq) * DAY)); render(); }
      else if (b.dataset.rcancel !== undefined) slot.innerHTML = '';
      else if (b.dataset.rsave !== undefined) {
        b.disabled = true;
        try {
          const saved = await crmApi().recordResult(orgId, {
            project_id: text(project?.id || row.project_id), contact_id: text(contact?.id || row.contact_id),
            entry_id: text(row.entry_id), node_id: text(row.node_id),
            disposition: form.disposition, outcome_id: form.outcome, note: form.note, follow_up_at: form.follow_up_at,
            channel: CHANNEL[form.disposition] || 'call'
          });
          toast(L('result_saved', 'Result saved'));
          if (!options.inline) slot.innerHTML = '';
          options.onDone?.(saved);
        } catch (error) { b.disabled = false; toast(error?.message || L('result_failed', 'The result could not be saved.'), false); }
      }
    };
    slot.oninput = (e) => { if (e.target.matches('[data-rn]')) form.note = e.target.value; if (e.target.matches('[data-rf]')) form.follow_up_at = e.target.value; };
    slot.onchange = slot.oninput;
  }

  // ---- The flow an entry is worked with ------------------------------------------------------------------------
  let launchLoading = null;
  /**
   * The flow's own launch point (`flow:<flow id>`, docs/architecture/flows.md "Launch points"): alone it plays as it
   * always did; with a flow tagged for it another may be picked. An agentic pick opens over the page and the entry
   * keeps the result form; a closed selector leaves the result form too.
   */
  async function launchPointFlow(flowId, projectId){
    if (!launchLoading) launchLoading = new Promise((resolve) => {
      if (root.FirstMateFlowLaunch?.chooseFlow) return resolve(root.FirstMateFlowLaunch);
      const tag = document.createElement('script');
      tag.src = '/libraries/flows/launch.js?v=20261129-gp324'; tag.async = true;
      tag.onload = () => resolve(root.FirstMateFlowLaunch?.chooseFlow ? root.FirstMateFlowLaunch : null);
      tag.onerror = () => { launchLoading = null; resolve(null); };
      document.head.appendChild(tag);
    });
    const launch = await launchLoading;
    const pick = launch ? await launch.chooseFlow(flowId).catch(() => undefined) : undefined;
    if (!pick || !text(pick.flow_id) || text(pick.flow_id) === flowId) return pick === null ? null : { flowId };
    if (text(pick.kind) !== 'agentic') return { flowId: text(pick.flow_id) };
    await launch.open(`flow:${flowId}`, pick, projectId ? { projectId } : {}).catch(() => false);
    return null;
  }
  /**
   * What plays for a row: the run its entry was left on, the list's flow, the lead's open run that is waiting on it
   * (started by a rule, a call list entry, the CRM or a call), else the flow its entry names. None: the result form.
   */
  async function flowFor(session, row, project){
    const flows = root.FirstMateFlows; if (!flows?.api || !flows.mount) return null;
    const projectId = text(project?.id || row.project_id);
    try {
      if (text(row.flow_run_id)) {
        const left = await flows.api(`/runs/${encodeURIComponent(row.flow_run_id)}`).catch(() => null);
        if (left?.run?.status === 'open') return { runId: left.run.id };
      }
      if (session.kind === 'flow' && session.flowId) return { flowId: session.flowId, own: true };
      if (projectId) {
        const open = arr((await flows.api(`/runs?project_id=${encodeURIComponent(projectId)}`)).runs)
          .find((run) => run.status === 'open' && ['automation', 'call_list_entry', 'crm', 'call'].includes(text(run.source?.kind)));
        if (open) return { runId: open.id };
      }
      const flowId = text(row.flow_id);
      if (flowId && (await flows.api(`/flows/${encodeURIComponent(flowId)}`)).flow) return await launchPointFlow(flowId, projectId);
    } catch { /* no flow to play: the result form */ }
    return null;
  }

  // ---- The runner ------------------------------------------------------------------------------------------------
  let current = null;

  /**
   * Open the runner. `options`:
   *   el          where it is drawn (the CRM's `.crm-worklist`); omitted, it covers the page
   *   orgId, title
   *   rows        a transient set: rows or subjects `{ id?, project_id?, contact_id?, entry_id?, node_id?, flow_id?, name? }`
   *   kind        for a transient set: 'mixed' (default), 'call' or 'flow' (with flowId)
   *   listKey     a saved list instead of rows
   *   outcomes, features: { appointment_slots }, loadRecord(row), timeline(record), toast(message, ok)
   *   closeLabel  the end screen's button; canSave: offer to keep a transient set as a saved worklist
   *   onClose({ worked, skipped, listKey })
   * Returns { close(), key(event), isOpen() }.
   */
  function open(options = {}){
    current?.close();
    ensureStyles();
    const orgId = text(options.orgId) || currentOrg();
    const toast = options.toast || defaultToast;
    let el = options.el, overlay = null;
    if (!el) {
      overlay = document.createElement('div');
      overlay.className = 'crm flr-overlay'; overlay.tabIndex = -1;
      overlay.innerHTML = '<div class="crm-worklist"></div>';
      document.body.appendChild(overlay);
      el = overlay.firstElementChild;
      overlay.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); close(); return; }
        if (event.target.matches?.('input, textarea, select, [contenteditable]') || event.ctrlKey || event.metaKey || event.altKey) return;
        key(event);
      });
    }
    el.classList.add('flr'); el.hidden = false;

    const session = {
      saved: !!text(options.listKey), listKey: text(options.listKey), kind: text(options.kind) || 'mixed', flowId: text(options.flowId), title: text(options.title),
      rows: arr(options.rows).map((row, i) => ({ ...row, id: text(row.id) || `${text(row.type) || 'row'}:${text(row.project_id || row.contact_id) || i}` })),
      index: 0, worked: new Set(), skipped: new Set(), passed: new Set(), history: [], row: null, list: null, heldByOthers: 0, outcomes: [], player: null, renew: null, token: 0
    };
    let closed = false;

    const stopStep = () => { try { session.player?.destroy?.(); } catch { /* already gone */ } session.player = null; session.renew?.(); session.renew = null; };
    function close(){
      if (closed) return; closed = true;
      stopStep();
      if (session.saved) Promise.resolve(listsApi()?.release(orgId, session.listKey)).catch(() => {});
      if (overlay) overlay.remove(); else { el.hidden = true; el.innerHTML = ''; el.classList.remove('flr'); }
      if (current === handle) current = null;
      options.onClose?.({ worked: session.worked.size, skipped: session.skipped.size, listKey: session.listKey });
    }
    const key = (event) => { if (text(event.key).toLowerCase() === 's') { event.preventDefault(); el.querySelector('[data-wl-skip]')?.click(); } };
    const handle = { close, key, isOpen: () => !closed, session };
    current = handle;

    // ---- Where the session is: a transient set walks its rows; a saved list asks the server for the next entry ----
    const rowOfEntry = (entry) => ({ id: entry.id, entry_id: entry.id, project_id: text(entry.project_id), contact_id: text(entry.contact_id), title: text(entry.title), flow_run_id: text(entry.flow_run_id),
      flow_id: text(obj(entry.metadata).flow_id), name: text(obj(entry.payload).name), phone: text(obj(entry.payload).phone) });
    const progress = () => {
      if (!session.saved) return { done: session.worked.size + session.skipped.size, total: session.rows.length, at: session.index + 1 };
      const counts = obj(session.list?.counts), done = Number(counts.done || 0) + Number(counts.skipped || 0);
      return { done, total: Number(counts.total || 0), at: Math.min(Number(counts.total || 0), done + 1) };
    };
    async function take(entryId){
      const result = await listsApi().next(orgId, session.listKey, entryId ? { entry_id: entryId } : { exclude_ids: [...session.passed] });
      session.list = result.list || session.list; session.heldByOthers = Number(result.held_by_others || 0);
      session.kind = text(session.list?.list_kind) || session.kind; session.flowId = text(session.list?.flow_id); session.title = text(session.list?.title) || session.title;
      session.row = result.entry ? rowOfEntry(result.entry) : null;
    }
    /** Move on from the current row: 'worked', 'skipped' (the person passed it) or 'passed' (left for later without a mark). */
    async function advance(outcome){
      const row = session.row; stopStep();
      if (row) {
        if (outcome === 'worked') { session.worked.add(row.id); session.skipped.delete(row.id); }
        else if (outcome === 'skipped') session.skipped.add(row.id);
        session.history.push(row.id);
      }
      if (!session.saved) {
        let next = session.index + 1;
        while (next < session.rows.length && (session.worked.has(session.rows[next].id) || session.skipped.has(session.rows[next].id))) next++;
        session.index = next; session.row = session.rows[next] || null;
        return render();
      }
      try {
        if (row && outcome !== 'worked') {
          // A call list's entry stays pending for the Calls tab; a worklist or flow list remembers the skip.
          if (outcome === 'skipped' && session.kind !== 'call') await listsApi().setEntryState(orgId, row.entry_id, { state: 'skipped' });
          else session.passed.add(row.entry_id);
        }
        await take();
      } catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
      render();
    }
    async function back(){
      stopStep();
      if (!session.saved) { if (session.index) { session.index--; session.row = session.rows[session.index]; } return render(); }
      const previous = session.history.pop(); if (!previous) return;
      try {
        if (session.skipped.has(previous) && session.kind !== 'call') await listsApi().setEntryState(orgId, previous, { state: 'pending' });
        session.skipped.delete(previous); session.passed.delete(previous);
        await take(previous);
        if (!session.row) { toast(L('entry_taken', 'Someone else has that one now.'), false); await take(); }
      } catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
      render();
    }
    // A saved entry that was worked is done: Back only returns to one that was skipped or left.
    const canBack = () => session.saved ? session.history.length > 0 && !session.worked.has(session.history[session.history.length - 1]) : session.index > 0;

    async function saveAsList(){
      const ui = root.PlatformUI;
      const name = ui?.prompt ? await ui.prompt(L('save_list_name', 'Name this list'), session.title || L('worklist', 'Worklist'), { title: L('save_list', 'Save this list') }) : root.prompt(L('save_list_name', 'Name this list'), session.title);
      if (!text(name)) return;
      const left = session.rows.filter((row) => !session.worked.has(row.id));
      try {
        const made = await listsApi().create(orgId, { title: text(name), list_kind: session.kind === 'flow' ? 'flow' : 'mixed', ...(session.kind === 'flow' ? { flow_id: session.flowId } : {}),
          subjects: left.map(subjectOfRow).filter(Boolean), origin: { kind: 'worklist' } });
        toast(L('list_saved', 'Saved. Find it under Lists in the views menu.'));
        const again = { ...options, rows: undefined, listKey: made.list.key, title: made.list.title };
        closed = true; stopStep(); if (current === handle) current = null;
        if (overlay) overlay.remove();
        // Whoever holds this runner keeps holding it: it now speaks for the saved list.
        const next = open(overlay ? { ...again, el: undefined } : again);
        handle.close = next.close; handle.key = next.key; handle.isOpen = next.isOpen;
      } catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); }
    }

    // ---- Drawing ---------------------------------------------------------------------------------------------
    function renderEnd(){
      const others = session.heldByOthers ? `<p class="crm-dim">${esc(L('held_by_others', '{n} more are with someone else right now.', { n: session.heldByOthers }))}</p>` : '';
      el.innerHTML = `<div class="crm-wl-head"><h3>${esc(session.title)}</h3><span style="flex:1"></span><button type="button" class="crm-btn" data-wl-close>${esc(L('close', 'Close'))}</button></div><div class="crm-empty"><h3>${esc(L('list_done', 'You reached the end of the list'))}</h3><p>${esc(L('list_done_detail', '{worked} worked, {skipped} skipped.', { worked: session.worked.size, skipped: session.skipped.size }))}</p>${others}<button type="button" class="crm-btn primary" data-wl-close>${esc(options.closeLabel || L('close_list', 'Close the list'))}</button></div>`;
      el.querySelectorAll('[data-wl-close]').forEach((b) => b.addEventListener('click', close));
    }
    async function render(){
      if (closed) return;
      const row = session.row, token = ++session.token;
      if (!row) return renderEnd();
      const p = progress();
      const saveButton = !session.saved && options.canSave !== false && listsApi() && session.rows.some((r) => subjectOfRow(r))
        ? `<button type="button" class="crm-btn small ghost" data-wl-save title="${esc(L('save_list_hint', 'Keep this list to finish later'))}"><i class="fas fa-bookmark" aria-hidden="true"></i><span>${esc(L('save_list', 'Save this list'))}</span></button>` : '';
      el.innerHTML = `<div class="crm-wl-head"><button type="button" class="crm-btn icon ghost" data-wl-close aria-label="${esc(L('close', 'Close'))}"><i class="fas fa-xmark"></i></button><h3>${esc(session.title)}</h3><div class="crm-wl-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${p.total}" aria-valuenow="${p.done}"><span style="width:${p.total ? Math.round(p.done / p.total * 100) : 0}%"></span></div><span class="crm-dim">${esc(L('n_of_m', '{n} of {m}', { n: p.at, m: p.total }))}</span>${saveButton}</div>
        <div class="crm-wl-body"><div class="crm-loading"></div></div>
        <div class="crm-wl-foot"><span class="crm-dim"><span class="crm-kbd">S</span> ${esc(L('skip', 'Skip'))} &nbsp; <span class="crm-kbd">Esc</span> ${esc(L('close', 'Close'))}</span><div style="display:flex;gap:8px"><button type="button" class="crm-btn" data-wl-back ${canBack() ? '' : 'disabled'}><i class="fas fa-arrow-left"></i>${esc(L('back', 'Back'))}</button><button type="button" class="crm-btn" data-wl-skip>${esc(L('skip', 'Skip'))}<i class="fas fa-arrow-right"></i></button></div></div>`;
      el.querySelector('[data-wl-close]').addEventListener('click', close);
      el.querySelector('[data-wl-skip]').addEventListener('click', () => advance('skipped'));
      el.querySelector('[data-wl-back]').addEventListener('click', back);
      el.querySelector('[data-wl-save]')?.addEventListener('click', saveAsList);
      const stale = () => closed || session.token !== token;
      let record; try { record = await (options.loadRecord ? options.loadRecord(row) : defaultLoadRecord(orgId, row)); } catch { record = { row }; }
      if (stale()) return;
      const { project, contact } = record;
      const name = contact?.name || row.contact_name || row.name || project?.title || row.title || '';
      const phones = phonesOf(contact, row), emails = emailsOf(contact, row);
      const body = el.querySelector('.crm-wl-body');
      const instance = arr(project?.work_projection?.instances).find((i) => i.status !== 'canceled');
      const booking = project && options.features?.appointment_slots && root.FirstMateBooking?.open;
      body.innerHTML = `
        <div class="crm-panel">
          <div class="crm-wl-person"><span class="crm-avatar">${esc(initials(name))}</span><div style="min-width:0"><h2>${esc(name || L('unnamed', 'Unnamed'))}</h2><div class="crm-dim">${esc([project?.address, instance ? `${instance.title}${instance.stage_title ? ` · ${instance.stage_title}` : ''}` : project ? term('crm.new_lead', 'New lead') : ''].filter(Boolean).join(' · '))}</div></div></div>
          <div class="crm-wl-contact">
            ${phones.map((ph, i) => `<button type="button" class="crm-btn ${i ? '' : 'primary'}" data-wl-call="${esc(ph)}"><i class="fas fa-phone"></i>${esc(ph)}</button>`).join('')}
            ${project ? `<button type="button" class="crm-btn" data-wl-text><i class="fas fa-comment"></i>${esc(L('text', 'Text'))}</button>` : ''}
            ${emails[0] ? `<a class="crm-btn" href="mailto:${esc(emails[0])}"><i class="fas fa-envelope"></i>${esc(L('email', 'Email'))}</a>` : ''}
            ${booking ? `<button type="button" class="crm-btn" data-wl-book><i class="fas fa-calendar-plus"></i>${esc(L('set_appointment', 'Set appointment'))}</button>` : ''}
            ${project ? `<button type="button" class="crm-btn ghost" data-wl-open><i class="fas fa-arrow-up-right-from-square"></i>${esc(L('open_project', 'Open project'))}</button>` : ''}
          </div>
          <div class="crm-section" style="margin-top:8px"><h4>${esc(L('history', 'History'))}</h4>${project ? (options.timeline ? options.timeline(record) : defaultTimeline(record, session.outcomes)) : `<p class="crm-dim">${esc(L('no_project', 'No project.'))}</p>`}</div>
        </div>
        <div class="crm-panel"><h4 style="margin:0 0 10px;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:var(--crm-muted)" data-wl-step-title>${esc(term('crm.disposition', 'Result'))}</h4><div data-wl-result></div></div>`;
      body.querySelectorAll('[data-wl-call]').forEach((b) => b.addEventListener('click', () => root.Portal?.Communications?.open?.({ project_id: project?.id || '', contact_id: contact?.id || row.contact_id || '', customer_name: name, customer_number: b.dataset.wlCall, entry_id: text(row.entry_id) })));
      body.querySelector('[data-wl-text]')?.addEventListener('click', () => openProjectWindow(project, 'comms'));
      body.querySelector('[data-wl-open]')?.addEventListener('click', () => openProjectWindow(project));
      body.querySelector('[data-wl-book]')?.addEventListener('click', () => root.FirstMateBooking.open({ orgId, projectId: project.id, lockProject: true, onBooked: () => toast(L('booked', 'Booked')) }));
      // While the entry is open it stays this person's: the claim is renewed, and lapses by itself if they walk away.
      if (session.saved && root.PlatformAttention?.every) {
        const poll = root.PlatformAttention.every(CLAIM_RENEW_MS, () => { listsApi().next(orgId, session.listKey, { entry_id: row.entry_id }).catch(() => {}); });
        session.renew = () => poll?.stop?.();
      }
      const slot = body.querySelector('[data-wl-result]');
      if (!(project || contact || row.entry_id || row.node_id)) { slot.innerHTML = `<p class="crm-dim">${esc(L('no_result_target', 'This row has no project to record a result on.'))}</p>`; return; }
      const formOptions = { orgId, row, project, contact, outcomes: session.outcomes, inline: true, saveLabel: L('save_and_next', 'Save and next'), toast, onDone: () => advance('worked') };
      const flow = await flowFor(session, row, project);
      if (stale()) return;
      if (!flow) return resultForm(slot, formOptions);
      // A row with a flow is worked by playing it. A flow list plays nothing else; any other list can fall back to the result form.
      const fallback = flow.own ? '' : `<div style="display:flex;justify-content:flex-end;margin-top:10px"><button type="button" class="crm-btn small ghost" data-wl-fixed>${esc(L('record_result_instead', 'Record a result instead'))}</button></div>`;
      slot.innerHTML = `<div data-wl-flow></div>${fallback}`;
      if (flow.own) body.querySelector('[data-wl-step-title]').textContent = text(session.list?.title) || session.title;
      const ids = Object.fromEntries([['project_id', text(project?.id || row.project_id)], ['contact_id', text(contact?.id || row.contact_id)], ['entry_id', text(row.entry_id)]].filter(([, value]) => value));
      // A saved entry's run is anyone's to continue who may work the list (`call_list_entry`), and the entry keeps its id.
      const source = { kind: row.entry_id ? 'call_list_entry' : 'crm', ...ids };
      let finished = false;
      const watch = (view) => { if (view?.run?.status === 'done') finished = true; };
      // A run that was closed before its end stays on the entry: the list comes back to it.
      const closedRun = () => advance(finished || !session.saved || !row.entry_id ? 'worked' : 'passed');
      session.player = root.FirstMateFlows.mount(slot.querySelector('[data-wl-flow]'), { ...(flow.runId ? { runId: flow.runId } : { flowId: flow.flowId, source }), surface: 'panel', onClose: closedRun, onDone: watch, onChange: watch });
      slot.querySelector('[data-wl-fixed]')?.addEventListener('click', () => { stopStep(); slot.onclick = null; resultForm(slot, formOptions); });
    }

    (async () => {
      el.innerHTML = '<div class="crm-wl-body"><div class="crm-loading"></div></div>';
      session.outcomes = await outcomesFor(orgId, options.outcomes);
      if (closed) return;
      if (session.saved) {
        try { await take(); }
        catch (error) { toast(error?.message || L('list_unavailable', 'That list is not available.'), false); return close(); }
      } else session.row = session.rows[0] || null;
      if (!session.saved && !session.row) return close();
      render();
      overlay?.focus({ preventScroll: true });
    })();
    return handle;
  }

  /** A row or subject as a list subject: its project (with its contact) or its contact alone. */
  function subjectOfRow(row){
    const projectId = text(row?.project_id), contactId = text(row?.contact_id);
    if (text(row?.type) === 'contact' || (!projectId && contactId)) return contactId ? { type: 'contact', contact_id: contactId } : null;
    return projectId ? { type: 'project', project_id: projectId, ...(contactId ? { contact_id: contactId } : {}) } : null;
  }

  root.FirstMateListRunner = { open, resultForm, subjectOfRow, current: () => current, L };
})(window);

/* public/libraries/list-actions/lists.js
 * The Lists group of the list actions (docs/architecture/list-actions.md, "Lists"): what turns a stage, a view or
 * checked rows into something to go through one at a time.
 *   call_list   make a call list from the set, or add the set to one; then offer to start working it
 *   worklist    work the set now (the person chooses per entry to call, text, email or skip); it can be saved
 *   flow        every `run.kind: "flow"` action: a list that plays the action's flow once per entry, started now
 * Every list is worked in the list runner (list-runner.js). Lists are made through /v1/lists, which only takes what
 * the person can see; nothing is sent to anyone here.
 */
(function(root){
  'use strict';
  if (root.FirstMateLists) return;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = root.PlatformLanguage?.text?.('lists', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const term = (key, fallback) => (key && root.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const api = () => root.PlatformAPI?.lists;
  const runner = () => root.FirstMateListRunner;
  const currentOrg = () => text(root.__APP?.userOrgId || root.__APP?.orgId);
  const today = () => new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const fallbackToast = (message, ok = true) => (root.Portal?.ui || root.PlatformUI)?.showToast?.(ok ? L('done', 'Done') : L('not_done', 'Not done'), message, ok);

  // ---- Where a list is worked: the app on screen (the CRM draws it over its own tab), else over the page ----------
  const hosts = [];
  /** An app that draws the runner inside itself: `{ isActive(), open(options) }`. Returns a function that removes it. */
  function registerHost(host){
    if (!host || typeof host.open !== 'function') return () => {};
    hosts.push(host);
    return () => { const at = hosts.indexOf(host); if (at >= 0) hosts.splice(at, 1); };
  }
  /** Open the runner (list-runner.js `open` options) where the person is. Resolves when it is closed, with what was done. */
  function work(options = {}){
    return new Promise((resolve) => {
      const done = (summary) => { options.onClose?.(summary); resolve(summary || { worked: 0, skipped: 0 }); };
      const host = hosts.find((entry) => { try { return entry.isActive?.() !== false; } catch { return false; } });
      const opened = host ? host.open({ ...options, onClose: done }) : runner()?.open({ ...options, onClose: done });
      if (!opened) resolve({ worked: 0, skipped: 0 });
    });
  }
  /** Open one of the person's saved lists. */
  const openList = (list, options = {}) => work({ ...options, listKey: text(list?.key || list), title: text(list?.title) });

  // ---- Subjects ----------------------------------------------------------------------------------------------
  /** A subject as the runner's row. A subject may carry what its row knew (`row`, or entry_id / node_id), so a follow-up is resolved as one. */
  const rowOf = (subject, i) => {
    const s = obj(subject), source = obj(s.row);
    return { ...source, id: text(source.id || s.row_id) || `${text(s.type) || 'row'}:${text(s.project_id || s.contact_id) || i}`, type: text(s.type), project_id: text(s.project_id || source.project_id), contact_id: text(s.contact_id || source.contact_id),
      entry_id: text(s.entry_id || source.entry_id), node_id: text(s.node_id || source.node_id), name: text(s.name || source.name || source.contact_name), flow_id: text(source.flow_id) };
  };
  const subjectOf = (subject) => runner()?.subjectOfRow?.(subject) || null;
  const KIND_NAME = { call: () => L('kind_call', 'Call list'), mixed: () => L('kind_mixed', 'Worklist'), flow: () => L('kind_flow', 'List') };
  /** What the set is called: the stage or view it came from, else the action, else the kind of list. */
  function scopeTitle(scope, action, ui, kind = 'mixed'){
    const s = obj(scope);
    return text(s.title || s.stage_title || obj(s.view).name || s.name) || text(ui?.label?.(action?.label) || action?.label) || KIND_NAME[kind]();
  }
  const datedName = (name) => L('list_name_dated', '{name} · {date}', { name, date: today() });

  // ---- worklist: work the set now ---------------------------------------------------------------------------
  async function worklist({ subjects, scope, orgId, context, ui, action }){
    const rows = arr(subjects).map(rowOf);
    if (!rows.length) { (ui?.toast || fallbackToast)(L('nothing_to_work', 'There is nothing here to work.'), false); return false; }
    ui?.close?.();
    const summary = await work({ orgId: text(orgId) || currentOrg(), title: scopeTitle(scope, action, ui), rows, kind: 'mixed', outcomes: obj(context?.meta).outcomes, features: obj(obj(context?.meta).features) });
    return summary.worked ? summary : false;
  }

  // ---- call_list: make one, or add to one ------------------------------------------------------------------
  async function callList({ subjects, scope, orgId, anchor, ui, action }){
    const org = text(orgId) || currentOrg();
    const toast = ui?.toast || fallbackToast;
    const picked = arr(subjects).map(subjectOf).filter(Boolean);
    if (!picked.length) { toast(L('nothing_to_list', 'There is nothing here to put on a list.'), false); return false; }
    const [existing, flows] = await Promise.all([
      Promise.resolve(api()?.list(org, { kinds: 'call' })).then((r) => arr(r?.lists).filter((l) => !text(obj(l.metadata).managed_by)), () => []),
      Promise.resolve(root.FirstMateFlows?.api?.('/flows')).then((r) => arr(r?.flows).filter((f) => text(f.kind) === 'call' && Number(f.published_version) > 0), () => [])
    ]);
    return new Promise((resolve) => {
      const form = { target: existing.length ? '' : 'new', name: datedName(scopeTitle(scope, null, ui, 'call')), who: 'me', flow_id: '' };
      let result = false, busy = false, el = null;
      const draw = () => {
        const adding = form.target && form.target !== 'new';
        el.innerHTML = `<h5>${esc(term('crm.call_list', 'Call list'))}</h5>
          <p class="fla-note">${esc(picked.length === 1 ? L('call_list_one', '1 to put on a call list.') : L('call_list_many', '{n} to put on a call list.', { n: picked.length }))}</p>
          <div class="fla-row"><label for="fl-target">${esc(L('which_list_short', 'List'))}</label><select id="fl-target" data-fl-target>
            <option value="new" ${form.target === 'new' ? 'selected' : ''}>${esc(L('new_list', 'A new list'))}</option>
            ${existing.map((l) => `<option value="${esc(l.key)}" ${form.target === l.key ? 'selected' : ''}>${esc(l.title)} (${Number(obj(l.counts).pending || 0)})</option>`).join('')}
          </select></div>
          ${adding ? '' : `<div class="fla-row"><label for="fl-name">${esc(L('list_name', 'Name'))}</label><input type="text" id="fl-name" data-fl-name maxlength="160" value="${esc(form.name)}"></div>
          <div class="fla-row"><label for="fl-who">${esc(L('who_works_short', 'Worked by'))}</label><select id="fl-who" data-fl-who><option value="me" ${form.who === 'me' ? 'selected' : ''}>${esc(L('who_me', 'Me'))}</option><option value="everyone" ${form.who === 'everyone' ? 'selected' : ''}>${esc(L('who_everyone', 'Anyone who makes calls'))}</option></select></div>
          ${flows.length ? `<div class="fla-row"><label for="fl-flow">${esc(L('call_script_short', 'Script'))}</label><select id="fl-flow" data-fl-flow><option value="">${esc(L('no_script', 'No script'))}</option>${flows.map((f) => `<option value="${esc(f.id)}" ${form.flow_id === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>` : ''}`}
          <div class="fla-foot"><button type="button" class="fla-btn fla-small" data-fl-cancel>${esc(L('cancel', 'Cancel'))}</button><button type="button" class="fla-btn fla-small fla-primary" data-fl-go ${busy || (!adding && !text(form.name)) ? 'disabled' : ''}>${esc(adding ? L('add_n', 'Add {n}', { n: picked.length }) : L('make_list', 'Make the list'))}</button></div>`;
      };
      const drawDone = (made) => {
        const left = Number(made.left_out || 0), already = Number(made.existing || 0);
        el.innerHTML = `<h5>${esc(made.list.title)}</h5>
          <p class="fla-note" data-fl-added>${esc(L('list_added', '{n} added.', { n: made.added }))}${already ? ` ${esc(L('list_already', '{n} were already on it.', { n: already }))}` : ''}${left ? ` ${esc(L('list_left_out', '{n} left out: you cannot see them.', { n: left }))}` : ''}</p>
          <p class="fla-note">${esc(L('call_list_where', 'It is in the Calls tab, and under Lists in the CRM’s views menu.'))}</p>
          <div class="fla-foot"><button type="button" class="fla-btn fla-small" data-fl-cancel>${esc(L('later', 'Later'))}</button><button type="button" class="fla-btn fla-small fla-primary" data-fl-start>${esc(L('start_working', 'Start working it'))}</button></div>`;
        el.querySelector('[data-fl-start]').addEventListener('click', () => { ui.close(); openList(made.list, { orgId: org }); });
      };
      el = ui.popover(anchor, '', { width: 340, alignRight: true, label: term('crm.call_list', 'Call list'), onClose: () => resolve(result) });
      el.addEventListener('input', (e) => { if (e.target.matches('[data-fl-name]')) { form.name = e.target.value; el.querySelector('[data-fl-go]').disabled = busy || !text(form.name); } });
      el.addEventListener('change', (e) => {
        if (e.target.matches('[data-fl-target]')) { form.target = e.target.value; draw(); }
        else if (e.target.matches('[data-fl-who]')) form.who = e.target.value;
        else if (e.target.matches('[data-fl-flow]')) form.flow_id = e.target.value;
      });
      el.addEventListener('click', async (e) => {
        if (e.target.closest('[data-fl-cancel]')) return ui.close();
        if (!e.target.closest('[data-fl-go]') || busy) return;
        busy = true; draw();
        try {
          const made = form.target && form.target !== 'new'
            ? await api().add(org, form.target, { subjects: picked })
            : await api().create(org, { title: text(form.name), list_kind: 'call', ...(form.flow_id ? { flow_id: form.flow_id } : {}), subjects: picked,
                ...(form.who === 'everyone' ? { visibility: 'everyone' } : {}), origin: originOf(scope, action) });
          result = { list_key: made.list.key, added: made.added };
          drawDone(made);
        } catch (error) { busy = false; draw(); toast(error?.message || L('failed', 'That did not work.'), false); }
      });
      draw();
    });
  }
  const originOf = (scope, action) => ({ kind: text(obj(scope).kind) || 'selection', ...(text(obj(scope).template_id) ? { template_id: text(scope.template_id) } : {}), ...(text(obj(scope).stage_id) ? { stage_id: text(scope.stage_id) } : {}), ...(action?.id ? { action: text(action.id) } : {}) });

  // ---- flow: a list that plays the action's flow per entry, started now ---------------------------------------
  async function flowList({ action, subjects, scope, orgId, ui }){
    const org = text(orgId) || currentOrg();
    const toast = ui?.toast || fallbackToast;
    const flowId = text(obj(action?.run).flow_id) || text(action?.id).replace(/^flow:/, '');
    const picked = arr(subjects).map(subjectOf).filter(Boolean);
    if (!flowId || !picked.length) { toast(L('nothing_to_list', 'There is nothing here to put on a list.'), false); return false; }
    const label = text(ui?.label?.(action?.label) || action?.label) || L('flow_list', 'List');
    const yes = await (ui?.confirm || ((m) => Promise.resolve(root.confirm(m))))(picked.length === 1 ? L('flow_confirm_one', '“{name}” for 1 entry?', { name: label }) : L('flow_confirm_many', '“{name}” for {n} entries, one at a time?', { name: label, n: picked.length }), { title: label, confirmLabel: L('start', 'Start') });
    if (!yes) return false;
    ui?.close?.();
    let made;
    try { made = await api().create(org, { title: datedName(text(obj(scope).title || obj(scope).stage_title || obj(obj(scope).view).name) ? L('flow_list_name', '{flow} · {from}', { flow: label, from: scopeTitle(scope, null, null, 'flow') }) : label), list_kind: 'flow', flow_id: flowId, subjects: picked, origin: originOf(scope, action) }); }
    catch (error) { toast(error?.message || L('failed', 'That did not work.'), false); return false; }
    if (made.left_out) toast(L('list_left_out', '{n} left out: you cannot see them.', { n: made.left_out }), false);
    if (!made.added && !made.existing) return false;
    const summary = await openList(made.list, { orgId: org });
    return { list_key: made.list.key, added: made.added, ...summary };
  }

  // ---- The person's saved lists, for the place they are reopened (the CRM's views menu) ---------------------
  const KIND_ICON = { call: 'fa-phone', mixed: 'fa-list-check', flow: 'fa-diagram-next' };
  /** Lists the person made or is named on, with how far each is. */
  async function mine(orgId = currentOrg(), options = {}){
    const result = await Promise.resolve(api()?.list(orgId, { mine: true, ...(options.kinds ? { kinds: options.kinds } : {}) })).catch(() => null);
    return arr(result?.lists).filter((list) => Number(obj(list.counts).total || 0) > 0);
  }

  function register(){
    const actions = root.FirstMateListActions;
    if (!actions?.registerHandler) return false;
    actions.registerHandler('worklist', worklist);
    actions.registerHandler('call_list', callList);
    actions.registerHandler('flow', flowList);
    return true;
  }
  // list-actions.js normally loads first; if it comes later, register when it does.
  if (!register()) root.addEventListener('load', register, { once: true });

  root.FirstMateLists = { registerHost, work, openList, mine, handlers: { worklist, call_list: callList, flow: flowList }, KIND_ICON, L };
})(window);

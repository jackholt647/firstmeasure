/* public/libraries/list-actions/door-knocking.js
 * The list action `door_knocking_list` (docs/architecture/list-actions.md, docs/architecture/canvassing.md
 * "Door-knocking lists"): a stage, a view or checked rows of leads become a door-knocking list in Canvassing, given
 * to a person or a group, optionally for a day and a territory. Each lead is placed at its project's stored map point;
 * leads with no address or no point are reported as skipped, with their names. The canvasser works the list on a
 * phone in Canvassing, and every knock is recorded on the lead (canvassing.knock.recorded on its project).
 *
 * `window.FirstMateDoorLists.progress(orgId, listIds)` answers each list's progress (knocked, skipped, remaining,
 * total) for a surface that shows it next to the action. Nothing here sends anything to a contact.
 */
(function(root){
  'use strict';
  if (root.FirstMateDoorLists) return;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = root.PlatformLanguage?.text?.('canvassing', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const currentOrg = () => text(root.__APP?.userOrgId || root.__APP?.orgId);
  const fallbackToast = (message, ok = true) => (root.Portal?.ui || root.PlatformUI)?.showToast?.(ok ? L('dl_done', 'Done') : L('dl_not_done', 'Not done'), message, ok);

  function cookieValue(name){
    const prefix = `${name}=`;
    const found = String(root.document?.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
    return found ? found.slice(prefix.length) : '';
  }
  function csrf(){
    const session = text(root.__APP?.platformSessionCookieName || 'fm_platform_session');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(session)) return '';
    try { return decodeURIComponent(cookieValue(`${session}_csrf`) || ''); } catch { return ''; }
  }
  /** The canvassing routes, as the person (the session cookie and its CSRF token). */
  async function request(orgId, path, options = {}){
    const method = text(options.method || 'GET').toUpperCase();
    const headers = { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) };
    if (method !== 'GET') { const token = csrf(); if (token) headers['X-Platform-CSRF'] = token; }
    const doFetch = root.PlatformAPI?.fetch || root.fetch.bind(root);
    const res = await doFetch(`/v1/canvassing/organizations/${encodeURIComponent(orgId)}${path}`, { method, headers, credentials: 'include', cache: 'no-store', body: options.body ? JSON.stringify(options.body) : undefined });
    let data = null;
    try { data = await res.json(); } catch {}
    if (!res.ok || data?.ok === false) {
      const error = new Error(text(data?.message || data?.error) || L('dl_failed', 'That did not work.'));
      error.status = res.status; error.code = text(data?.error);
      throw error;
    }
    return data || {};
  }

  const REASONS = {
    no_address: () => L('dl_skip_no_address', 'no address'),
    no_location: () => L('dl_skip_no_location', 'address not found on the map'),
    no_project: () => L('dl_skip_no_project', 'no lead for this contact'),
    do_not_knock: () => L('dl_skip_do_not_knock', 'marked do not knock'),
    already_on_list: () => L('dl_skip_already', 'already on the list'),
    unavailable: () => L('dl_skip_unavailable', 'you cannot see it'),
    not_found: () => L('dl_skip_not_found', 'not found')
  };
  const reasonText = (reason) => (REASONS[reason] || (() => reason))();

  /** What the set is called: the stage or view it came from. */
  function scopeTitle(scope){
    const s = obj(scope);
    return text(s.title || s.stage_title || obj(s.view).name || s.name);
  }
  const today = () => new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const subjectsOf = (subjects) => {
    const seen = new Set();
    return arr(subjects).map((s) => {
      const subject = obj(s), row = obj(subject.row);
      const projectId = text(subject.project_id || row.project_id), contactId = text(subject.contact_id || row.contact_id);
      const type = text(subject.type) === 'contact' || (!projectId && contactId) ? 'contact' : 'project';
      return { type, ...(projectId && type === 'project' ? { project_id: projectId } : {}), ...(contactId ? { contact_id: contactId } : {}) };
    }).filter((s) => {
      const id = `${s.type}:${s.type === 'project' ? s.project_id : s.contact_id}`;
      if ((s.type === 'project' ? !s.project_id : !s.contact_id) || seen.has(id)) return false;
      seen.add(id); return true;
    });
  };
  const runKey = () => `dl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

  /** Opens the list in Canvassing (the canvasser's map), in this window. */
  function openInCanvassing(listId){
    try { root.Portal?.navigation?.navigate?.({ tab: 'canvassing', door_list: listId }, { source: 'door-knocking-list', ownedKeys: ['door_list'] }); } catch {}
    root.dispatchEvent(new CustomEvent('fm:canvassing:open-door-list', { detail: { id: listId } }));
  }

  async function doorKnockingList({ subjects, scope, orgId, anchor, ui, action }){
    const org = text(orgId) || currentOrg();
    const toast = ui?.toast || fallbackToast;
    const picked = subjectsOf(subjects);
    if (!picked.length) { toast(L('dl_nothing', 'There are no leads here to knock.'), false); return false; }
    if (picked.length > 2000) { toast(L('dl_too_many', 'A door-knocking list takes at most 2000 leads. Pick a smaller set.'), false); return false; }
    const [people, territories] = await Promise.all([
      request(org, '/door-lists/assignees').then((r) => arr(r.assignees), (error) => { toast(error.message, false); return null; }),
      request(org, '/territories').then((r) => arr(r.territories).filter((t) => text(t.kind) !== 'no_knock'), () => [])
    ]);
    if (!people) return false;
    return new Promise((resolve) => {
      const from = scopeTitle(scope);
      const form = { name: from ? L('dl_name_from', '{from} doors · {date}', { from, date: today() }) : L('dl_name', 'Door knocking · {date}', { date: today() }), assignee: '', day: '', territory: '' };
      const key = runKey();
      let result = false, busy = false, el = null;
      const users = people.filter((p) => p.kind === 'organization_user'), groups = people.filter((p) => p.kind === 'resource_group');
      const option = (p) => `<option value="${esc(p.key)}" ${form.assignee === p.key ? 'selected' : ''}>${esc(p.name)}${p.kind === 'resource_group' ? ` (${Number(p.member_count || 0)})` : ''}</option>`;
      const ready = () => !busy && !!text(form.name) && !!form.assignee;
      const draw = () => {
        el.innerHTML = `<h5>${esc(L('dl_title', 'Door-knocking list'))}</h5>
          <p class="fla-note">${esc(picked.length === 1 ? L('dl_count_one', '1 lead to knock.') : L('dl_count_many', '{n} leads to knock.', { n: picked.length }))}</p>
          <div class="fla-row"><label for="dl-name">${esc(L('dl_field_name', 'Name'))}</label><input type="text" id="dl-name" data-dl-name maxlength="120" value="${esc(form.name)}"></div>
          <div class="fla-row"><label for="dl-who">${esc(L('dl_field_who', 'Knocked by'))}</label><select id="dl-who" data-dl-who>
            <option value="" ${form.assignee ? '' : 'selected'} disabled>${esc(L('dl_pick_who', 'Choose a person or group'))}</option>
            ${users.length ? `<optgroup label="${esc(L('dl_people', 'People'))}">${users.map(option).join('')}</optgroup>` : ''}
            ${groups.length ? `<optgroup label="${esc(L('dl_groups', 'Groups'))}">${groups.map(option).join('')}</optgroup>` : ''}
          </select></div>
          <div class="fla-row"><label for="dl-day">${esc(L('dl_field_day', 'Day (optional)'))}</label><input type="date" id="dl-day" data-dl-day value="${esc(form.day)}"></div>
          ${territories.length ? `<div class="fla-row"><label for="dl-territory">${esc(L('dl_field_territory', 'Territory (optional)'))}</label><select id="dl-territory" data-dl-territory><option value="">${esc(L('dl_no_territory', 'None'))}</option>${territories.map((t) => `<option value="${esc(t.id)}" ${form.territory === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div>` : ''}
          <p class="fla-note">${esc(L('dl_where', 'Each lead is placed at its address on the map. Every knock is recorded on the lead.'))}</p>
          <div class="fla-foot"><button type="button" class="fla-btn fla-small" data-dl-cancel>${esc(L('dl_cancel', 'Cancel'))}</button><button type="button" class="fla-btn fla-small fla-primary" data-dl-go ${ready() ? '' : 'disabled'}>${esc(busy ? L('dl_making', 'Making the list…') : L('dl_make', 'Make the list'))}</button></div>`;
      };
      const drawDone = (made) => {
        const list = obj(made.list), progress = obj(list.progress), skipped = arr(made.skipped).filter((s) => s.reason !== 'already_on_list');
        const already = arr(made.skipped).length - skipped.length;
        const byReason = {};
        for (const s of skipped) (byReason[s.reason] ||= []).push(s);
        const lines = Object.entries(byReason).map(([reason, items]) => {
          const names = items.map((s) => text(s.label)).filter(Boolean);
          const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? L('dl_and_more', ' and {n} more', { n: names.length - 3 }) : '');
          return `<li data-dl-skip="${esc(reason)}"><b>${items.length}</b> ${esc(reasonText(reason))}${shown ? `: ${esc(shown)}` : ''}</li>`;
        }).join('');
        el.innerHTML = `<h5>${esc(list.name)}</h5>
          <p class="fla-note" data-dl-added>${esc(L('dl_added', '{n} doors on the list.', { n: Number(progress.total || 0) }))}${already ? ` ${esc(L('dl_already', '{n} were already on it.', { n: already }))}` : ''}</p>
          ${skipped.length ? `<p class="fla-note">${esc(skipped.length === 1 ? L('dl_skipped_one', '1 lead left out:') : L('dl_skipped_many', '{n} leads left out:', { n: skipped.length }))}</p><ul class="fla-note" data-dl-skipped>${lines}</ul>` : ''}
          <div class="fla-foot"><button type="button" class="fla-btn fla-small" data-dl-cancel>${esc(L('dl_close', 'Close'))}</button>${Number(progress.total || 0) ? `<button type="button" class="fla-btn fla-small fla-primary" data-dl-open>${esc(L('dl_open', 'Open in Canvassing'))}</button>` : ''}</div>`;
      };
      el = ui.popover(anchor, '', { width: 360, alignRight: true, label: L('dl_title', 'Door-knocking list'), onClose: () => resolve(result) });
      el.addEventListener('input', (e) => {
        if (e.target.matches('[data-dl-name]')) { form.name = e.target.value; const go = el.querySelector('[data-dl-go]'); if (go) go.disabled = !ready(); }
      });
      el.addEventListener('change', (e) => {
        if (e.target.matches('[data-dl-who]')) form.assignee = e.target.value;
        else if (e.target.matches('[data-dl-day]')) form.day = e.target.value;
        else if (e.target.matches('[data-dl-territory]')) form.territory = e.target.value;
        const go = el.querySelector('[data-dl-go]'); if (go) go.disabled = !ready();
      });
      el.addEventListener('click', async (e) => {
        if (e.target.closest('[data-dl-cancel]')) return ui.close();
        if (e.target.closest('[data-dl-open]')) { ui.close(); openInCanvassing(text(result?.list_id)); return; }
        if (!e.target.closest('[data-dl-go]') || !ready()) return;
        busy = true; draw();
        try {
          const made = await request(org, '/door-lists', { method: 'POST', body: {
            key, name: text(form.name), assignee_refs: [form.assignee], ...(form.day ? { scheduled_on: form.day } : {}), ...(form.territory ? { territory_id: form.territory } : {}),
            subjects: picked, source: { action_id: text(action?.id) || 'door_knocking_list', scope: { kind: text(obj(scope).kind) || 'selection', ...(text(obj(scope).template_id) ? { template_id: text(scope.template_id) } : {}), ...(text(obj(scope).stage_id) ? { stage_id: text(scope.stage_id) } : {}) } }
          } });
          const list = obj(made.list);
          result = { list_id: text(list.id), name: text(list.name), progress: obj(list.progress), added: arr(made.added).length, skipped: arr(made.skipped), skipped_counts: obj(made.skipped_counts) };
          busy = false;
          drawDone(made);
        } catch (error) { busy = false; draw(); toast(error?.message || L('dl_failed', 'That did not work.'), false); }
      });
      draw();
    });
  }

  /** Each list's progress (`{ [id]: { knocked, skipped, remaining, total } }`), for a surface that shows it beside the action. */
  async function progress(orgId, listIds = []){
    const ids = arr(listIds).map(text).filter(Boolean);
    const result = await request(text(orgId) || currentOrg(), `/door-lists${ids.length ? `?ids=${encodeURIComponent(ids.join(','))}` : ''}`);
    return Object.fromEntries(arr(result.lists).map((list) => [text(list.id), obj(list.progress)]));
  }

  function register(){
    const actions = root.FirstMateListActions;
    if (!actions?.registerHandler) return false;
    actions.registerHandler('door_knocking_list', doorKnockingList);
    return true;
  }
  // list-actions.js normally loads first; if it comes later, register when it does.
  if (!register()) root.addEventListener('load', register, { once: true });

  root.FirstMateDoorLists = { handler: doorKnockingList, progress, open: openInCanvassing, subjectsOf };
})(window);

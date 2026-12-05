/* public/libraries/list-actions/handlers-core.js
 * The list action handlers that belong to no other library (docs/architecture/list-actions.md, "Handlers"): add a
 * to-do, tag, assign, move to a stage, start a scope, follow up, mark lost and merge. Each goes through the writer
 * that already exists for it (the to-do writer, the contact writer, the project custom field action, the scope and
 * work routes, the CRM result writer), as the person, and says how many were done.
 */
(function(root){
  'use strict';
  const FLA = root.FirstMateListActions;
  if (!FLA || FLA.hasHandler('todo')) return;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = FLA.ui.esc;
  const L = FLA.ui.text;
  const uid = () => (root.crypto?.randomUUID ? root.crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  const API = () => root.PlatformAPI;
  const DAY = 86400000;
  const isoDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const labelOf = (action) => FLA.labelText(action.label);
  const projects = (subjects) => subjects.filter((s) => s.type === 'project' && text(s.project_id));

  /** The fields of leads (their person fields, their stages): from the surface when it has them, else read once. */
  const fieldCache = new Map();
  async function leadFields(orgId, context){
    if (arr(context?.fields).some((f) => f.key === 'stage_id')) return arr(context.fields);
    if (!fieldCache.has(orgId)) fieldCache.set(orgId, Promise.resolve(API().crm.query(orgId, { collection: 'opportunities', definition: { layout: 'board', group_by: 'stage_id' }, limit: 1 })).then((r) => arr(r?.fields), () => { fieldCache.delete(orgId); return []; }));
    return fieldCache.get(orgId);
  }
  async function writeProjectField(orgId, projectId, path, value){
    const target = { scope: 'project', organizationId: orgId, projectId };
    const read = await API().publication.read(orgId, { provider: 'custom-fields-project', export: 'contract', target });
    const contract = read.result || read;
    const field = arr(contract.value?.fields).find((f) => f.path === path);
    if (contract.status !== 'ready' || !field?.writable) throw new Error(L('field_not_writable', 'You cannot change this field on that project.'));
    const written = await API().publication.invoke(orgId, 'custom-fields.project.write', target, { values: { [path]: value }, expectedRevision: contract.value.recordRevision }, { idempotencyKey: uid() });
    const result = written.result || written;
    if (result.status && result.status !== 'succeeded') throw new Error(result.message || L('field_not_saved', 'The field could not be saved.'));
  }
  /** A form in a popover that resolves to what `read(el)` returns when its button is pressed, or null when it is closed. */
  function form(anchor, html, { go, read, width = 300, onDraw }){
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => { if (settled) return; settled = true; resolve(value); };
      const el = FLA.ui.popover(anchor, html, { width, alignRight: true, onClose: () => done(null) });
      onDraw?.(el);
      el.addEventListener('click', (event) => {
        const b = event.target.closest(go); if (!b || !el.contains(b)) return;
        const value = read(el, b);
        if (value == null) return;
        done(value); FLA.ui.close();
      });
    });
  }
  const options = (list, selected) => arr(list).map((o) => `<option value="${esc(o.value)}" ${o.value === selected ? 'selected' : ''}>${esc(o.label)}</option>`).join('');

  // ---- Add a to-do about each one, for a person or a role ----------------------------
  FLA.registerHandler('todo', async ({ action, subjects, orgId, anchor }) => {
    const [users, roles] = await Promise.all([
      Promise.resolve(API().workforce?.users?.(orgId, 'default', { includeDisabled: false })).then((r) => arr(r?.users), () => []),
      Promise.resolve(API().workforce?.accessRoles?.(orgId)).then((r) => arr(r?.roles), () => [])
    ]);
    const me = text(root.__APP?.userId || root.Portal?.currentUser?.id);
    const userName = (u) => text(u.name || u.data?.name || u.display_name || u.email || u.data?.email || u.id);
    const people = users.filter((u) => text(u.id) && u.status !== 'disabled' && u.data?.status !== 'disabled').map((u) => ({ value: `user:${u.id}`, label: userName(u) })).sort((a, b) => a.label.localeCompare(b.label));
    const roleList = roles.filter((r) => text(r.id) && !r.archived).map((r) => ({ value: `role:${r.id}`, label: text(r.name || r.label || r.id) }));
    const n = subjects.length;
    const picked = await form(anchor, `
      <h5>${esc(labelOf(action))}</h5>
      <div class="fla-row"><input type="text" data-fla-todo-title maxlength="160" placeholder="${esc(L('todo_title', 'What needs doing?'))}" aria-label="${esc(L('todo_title', 'What needs doing?'))}" autofocus></div>
      <div class="fla-row"><label for="fla-todo-who">${esc(L('todo_for', 'For'))}</label><select id="fla-todo-who" data-fla-todo-who>
        <option value="">${esc(L('todo_anyone', 'Anyone'))}</option>${me ? `<option value="user:${esc(me)}" selected>${esc(L('todo_me', 'Me'))}</option>` : ''}
        ${people.length ? `<optgroup label="${esc(L('todo_people', 'People'))}">${options(people.filter((p) => p.value !== `user:${me}`))}</optgroup>` : ''}
        ${roleList.length ? `<optgroup label="${esc(L('todo_roles', 'Roles'))}">${options(roleList)}</optgroup>` : ''}</select></div>
      <div class="fla-row"><label for="fla-todo-due">${esc(L('todo_due', 'Due'))}</label><input type="date" id="fla-todo-due" data-fla-todo-due></div>
      <p class="fla-note">${esc(L('todo_count', 'One to-do for each of the {n}.', { n }))}</p>
      <div class="fla-foot"><button type="button" class="fla-btn fla-small fla-primary" data-fla-go>${esc(L('todo_add', 'Add {n} to-dos', { n }))}</button></div>`, {
      go: '[data-fla-go]', width: 320,
      read: (el) => {
        const title = text(el.querySelector('[data-fla-todo-title]').value);
        if (!title) { el.querySelector('[data-fla-todo-title]').focus(); return null; }
        return { title, who: el.querySelector('[data-fla-todo-who]').value, due: el.querySelector('[data-fla-todo-due]').value };
      }
    });
    if (!picked) return false;
    const [kind, id] = picked.who.split(/:(.*)/);
    const batch = uid().slice(0, 8);
    return FLA.ui.each(subjects, labelOf(action), (s, i) => API().work.createTodo(orgId, {
      // One id per subject and run, so a retry of the same request does not add a second to-do.
      id: `list_todo_${batch}_${text(s.project_id || s.contact_id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60)}`,
      title: picked.title,
      ...(s.type === 'project' ? { project_id: s.project_id } : {}),
      ...(text(s.contact_id) ? { contact_id: text(s.contact_id), ...(text(s.name) ? { contact_name: text(s.name) } : {}) } : {}),
      assigned_user_ids: kind === 'user' ? [id] : [],
      assigned_role_ids: kind === 'role' ? [id] : [],
      ...(picked.due ? { due_at: new Date(`${picked.due}T17:00:00`).toISOString() } : {})
    }));
  });

  // ---- Tag each contact --------------------------------------------------------------
  FLA.registerHandler('tag', async ({ action, subjects, orgId }) => {
    const tag = text(await FLA.ui.prompt(L('tag_prompt', 'Add which tag to these {n}?', { n: subjects.length }), '', { title: labelOf(action) }));
    if (!tag) return false;
    return FLA.ui.each(subjects, labelOf(action), async (s) => {
      const current = await API().contacts.get(orgId, s.contact_id);
      const contact = current.contact || current;
      if (arr(contact.tags).includes(tag)) return null;
      return API().contacts.update(orgId, contact.id, { tags: [...new Set([...arr(contact.tags), tag])] }, contact.revision || current.revision);
    });
  });

  // ---- Assign: set one of the project's person fields --------------------------------
  FLA.registerHandler('assign', async ({ action, subjects, orgId, anchor, context }) => {
    const userFields = (await leadFields(orgId, context)).filter((f) => f.type === 'user' && text(f.key).startsWith('cf.'));
    if (!userFields.length) { FLA.ui.toast(L('no_assign_fields', 'There are no person fields to assign.'), false); return false; }
    const people = (key) => arr(userFields.find((f) => f.key === key)?.options);
    const picked = await form(anchor, `
      <h5>${esc(labelOf(action))}</h5>
      <div class="fla-row"><select data-fla-field aria-label="${esc(L('assign_field', 'Which field'))}">${options(userFields.map((f) => ({ value: f.key, label: f.label })))}</select></div>
      <div class="fla-row"><select data-fla-user aria-label="${esc(L('assign_to', 'To whom'))}">${options(people(userFields[0].key))}</select></div>
      <div class="fla-foot"><button type="button" class="fla-btn fla-small fla-primary" data-fla-go>${esc(L('assign_go', 'Assign {n}', { n: subjects.length }))}</button></div>`, {
      go: '[data-fla-go]',
      onDraw: (el) => el.querySelector('[data-fla-field]').addEventListener('change', (e) => { el.querySelector('[data-fla-user]').innerHTML = options(people(e.target.value)); }),
      read: (el) => { const user = el.querySelector('[data-fla-user]').value; return user ? { key: el.querySelector('[data-fla-field]').value, user } : null; }
    });
    if (!picked) return false;
    return FLA.ui.each(projects(subjects), labelOf(action), (s) => writeProjectField(orgId, s.project_id, picked.key.slice(3), { subject_type: 'organization_user', subject_id: picked.user }));
  });

  // ---- Move to a stage ---------------------------------------------------------------
  /** Moves one project to a stage of a pipeline, starting the pipeline on it when it is not in it yet. */
  async function moveToStage(orgId, subject, templateId, stageId){
    if (!text(subject.plan_id) || text(subject.scope_template_id) !== templateId) {
      const started = await API().scopes.startOnProject(orgId, subject.project_id, templateId);
      const planId = text(started?.plan?.id);
      if (planId && stageId) await API().work.setManualStage(orgId, planId, stageId).catch(() => null);
      return;
    }
    await API().work.setManualStage(orgId, subject.plan_id, stageId);
  }
  FLA.registerHandler('move_stage', async ({ action, subjects, scope, orgId, anchor, context }) => {
    const stageField = (await leadFields(orgId, context)).find((f) => f.key === 'stage_id');
    const here = scope.kind === 'stage' ? `${text(scope.template_id)}:${text(scope.stage_id)}` : '';
    // Stage values are "<pipeline id>:<stage id>". From a stage, or in one pipeline's view, only that pipeline's stages are offered.
    const pipeline = text(scope.template_id);
    const stages = arr(stageField?.options).filter((o) => text(o.value).includes(':') && o.value !== here && (!pipeline || text(o.value).startsWith(`${pipeline}:`)));
    if (!stages.length) { FLA.ui.toast(L('no_stages', 'There is no other stage to move these to.'), false); return false; }
    const picked = await form(anchor, `<h5>${esc(L('move_to', 'Move {n} to', { n: subjects.length }))}</h5><div class="fla-options">${stages.map((o) => `<button type="button" class="fla-item" data-fla-stage="${esc(o.value)}"><i class="fas fa-layer-group" aria-hidden="true"></i><span class="fla-item-label">${esc(o.label)}</span></button>`).join('')}</div>`, {
      go: '[data-fla-stage]', width: 280, read: (el, b) => b.dataset.flaStage
    });
    if (!picked) return false;
    const at = picked.indexOf(':'), templateId = picked.slice(0, at), stageId = picked.slice(at + 1);
    return FLA.ui.each(projects(subjects), labelOf(action), (s) => moveToStage(orgId, s, templateId, stageId));
  });

  // ---- Start a scope on each ----------------------------------------------------------
  FLA.registerHandler('start_scope', async ({ action, subjects, orgId, anchor }) => {
    const templates = arr((await API().scopes.list(orgId, 'default')).templates).filter((t) => t.enabled !== false && t.status !== 'archived');
    const rank = (t) => arr(t.definition?.category_ids).includes('sales') ? 0 : arr(t.definition?.category_ids).includes('intake') ? 1 : 2;
    templates.sort((a, b) => rank(a) - rank(b) || text(a.name).localeCompare(text(b.name)));
    if (!templates.length) { FLA.ui.toast(L('no_scopes', 'There is nothing to start.'), false); return false; }
    const picked = await form(anchor, `<h5>${esc(labelOf(action))}</h5><div class="fla-options">${templates.map((t) => `<button type="button" class="fla-item" data-fla-template="${esc(t.id)}"><i class="fas fa-diagram-project" aria-hidden="true"></i><span class="fla-item-label">${esc(t.name || t.id)}</span></button>`).join('')}</div>`, {
      go: '[data-fla-template]', width: 280, read: (el, b) => b.dataset.flaTemplate
    });
    if (!picked) return false;
    return FLA.ui.each(projects(subjects), labelOf(action), (s) => API().scopes.startOnProject(orgId, s.project_id, picked));
  });

  // ---- Follow up on a day --------------------------------------------------------------
  FLA.registerHandler('follow_up', async ({ action, subjects, orgId, anchor, context }) => {
    const outcomes = arr(context?.meta?.outcomes).length ? arr(context.meta.outcomes) : arr((await Promise.resolve(API().crm.meta(orgId)).catch(() => null))?.outcomes);
    const followUp = outcomes.find((o) => o.action === 'reschedule');
    if (!followUp) { FLA.ui.toast(L('no_follow_up_outcome', 'No follow-up result is configured.'), false); return false; }
    const due = await form(anchor, `<h5>${esc(L('follow_up_when', 'Follow up on'))}</h5><div class="fla-row"><input type="date" data-fla-day value="${isoDay(new Date(Date.now() + DAY))}" aria-label="${esc(L('follow_up_when', 'Follow up on'))}"></div><div class="fla-foot"><button type="button" class="fla-btn fla-small fla-primary" data-fla-go>${esc(L('schedule_n', 'Schedule {n}', { n: subjects.length }))}</button></div>`, {
      go: '[data-fla-go]', width: 260, read: (el) => el.querySelector('[data-fla-day]').value || null
    });
    if (!due) return false;
    return FLA.ui.each(projects(subjects), labelOf(action), (s) => API().crm.recordResult(orgId, { project_id: s.project_id, contact_id: text(s.contact_id), disposition: 'other', outcome_id: followUp.id, follow_up_at: due, channel: 'other' }));
  });

  // ---- Mark lost -----------------------------------------------------------------------
  FLA.registerHandler('mark_lost', async ({ action, subjects, orgId, context }) => {
    const lost = arr(context?.meta?.outcomes).filter((o) => o.action === 'lost');
    const reason = await FLA.ui.prompt(L('lost_reason', 'Why were these {n} lost?', { n: subjects.length }), lost[0]?.label || L('lost', 'Lost'), { title: labelOf(action) });
    if (reason === null || reason === undefined || reason === false) return false;
    return FLA.ui.each(projects(subjects), labelOf(action), (s) => API().work.markProjectLost(orgId, s.project_id, { reason: text(reason) || 'lost' }));
  });

  // ---- Merge two -----------------------------------------------------------------------
  FLA.registerHandler('merge', async ({ subjects, orgId, anchor }) => {
    const [a, b] = subjects;
    const name = (s, i) => text(s.name) || L('merge_nth', 'Record {n}', { n: i + 1 });
    const keepIndex = await form(anchor, `<h5>${esc(L('keep_which', 'Keep which one?'))}</h5><p class="fla-note">${esc(L('merge_hint', 'The other is merged into it. This cannot be undone.'))}</p>${[a, b].map((s, i) => `<button type="button" class="fla-item" data-fla-keep="${i}"><i class="fas fa-crown" aria-hidden="true"></i><span class="fla-item-label">${esc(name(s, i))}</span></button>`).join('')}`, {
      go: '[data-fla-keep]', read: (el, button) => button.dataset.flaKeep
    });
    if (keepIndex == null) return false;
    const keep = keepIndex === '0' ? a : b, other = keep === a ? b : a;
    if (keep.type === 'contact') await API().contacts.merge(orgId, keep.contact_id, other.contact_id, {});
    else await API().contacts.mergeProjects(orgId, keep.project_id, other.project_id);
    FLA.ui.toast(L('merged', 'Merged'));
    return { done: 1, failed: 0 };
  });
})(window);

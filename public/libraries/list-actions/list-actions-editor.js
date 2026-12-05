/* public/libraries/list-actions/list-actions-editor.js
 * "Edit these actions" (docs/architecture/list-actions.md, "Editing a menu"): for people who may change company
 * settings. A menu has layers (everywhere on this surface, this pipeline, this stage); the editor changes one layer:
 * add an existing action, create a new one from a flow, reorder, send behind More, hide. It saves a patch in the slot
 * overlay's shape, so a platform action added later still reaches a menu someone edited.
 */
(function(root){
  'use strict';
  const FLA = root.FirstMateListActions;
  if (!FLA || root.FirstMateListActionsEditor) return;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = FLA.ui.esc, L = FLA.ui.text;
  const term = (key, fallback) => root.PlatformTerminology?.get?.(key, fallback) || fallback;
  const api = () => root.PlatformAPI.listActions;

  /** The layers a scope can edit, least specific first. */
  function layersFor(surface, scope){
    const templateId = text(scope.template_id), stageId = text(scope.stage_id);
    return [
      { id: 'surface', key: FLA.menuKey(surface), label: L('layer_surface', 'Everywhere'), template_id: '', stage_id: '' },
      ...(templateId ? [{ id: 'pipeline', key: FLA.menuKey(surface, templateId), label: L('layer_pipeline', 'This {pipeline}', { pipeline: term('crm.pipeline', 'Pipeline').toLowerCase() }), template_id: templateId, stage_id: '' }] : []),
      ...(templateId && stageId ? [{ id: 'stage', key: FLA.menuKey(surface, templateId, stageId), label: L('layer_stage', 'This {stage}', { stage: term('work.stage', 'Stage').toLowerCase() }), template_id: templateId, stage_id: stageId }] : [])
    ];
  }
  /** The menu as the layers up to and including `upTo` give it, hidden items kept. */
  function resolveUpTo(catalog, surface, layers, upTo, replace){
    const menus = {};
    for (const layer of layers) {
      if (layer.id === upTo) { if (replace) menus[layer.key] = replace; else if (catalog.menus[layer.key]) menus[layer.key] = catalog.menus[layer.key]; break; }
      if (catalog.menus[layer.key]) menus[layer.key] = catalog.menus[layer.key];
    }
    const at = layers.find((l) => l.id === upTo) || layers[0];
    const resolved = FLA.resolveMenu({ ...catalog, menus }, surface, { template_id: at.template_id, stage_id: at.stage_id }, { includeHidden: true });
    return [
      ...resolved.main.map((a) => ({ id: a.id, group: 'menu', hidden: false })),
      ...resolved.more.map((a) => ({ id: a.id, group: 'more', hidden: false })),
      ...resolved.hidden.map((a) => ({ id: a.id, group: 'menu', hidden: true }))
    ];
  }
  /**
   * The patch that turns the menu below a layer (`base`) into `rows`: actions the base lacks are added; the others
   * get only what differs. Order is written (as priorities 10, 20, ...) only when it differs from the base's.
   */
  function patchFor(base, rows){
    const baseById = new Map(base.map((r) => [r.id, r]));
    const shown = (list) => list.filter((r) => !r.hidden).map((r) => r.id);
    const kept = rows.filter((r) => baseById.has(r.id));
    const reordered = rows.some((r) => !baseById.has(r.id)) || JSON.stringify(shown(kept)) !== JSON.stringify(shown(base).filter((id) => kept.some((r) => r.id === id && !r.hidden)));
    const patch = { added: [], changes: {} };
    rows.forEach((row, index) => {
      const priority = (index + 1) * 10;
      const before = baseById.get(row.id);
      if (!before) { if (!row.hidden) patch.added.push({ id: row.id, group: row.group, priority }); return; }
      const change = {};
      if (row.hidden !== before.hidden) change.hidden = row.hidden;
      if (!row.hidden && row.group !== before.group) change.group = row.group;
      if (reordered && !row.hidden) change.priority = priority;
      if (Object.keys(change).length) patch.changes[row.id] = change;
    });
    return patch;
  }

  async function open(options = {}){
    const orgId = text(options.orgId), surface = text(options.surface), scope = obj(options.scope);
    let catalog = await FLA.load(orgId, { force: true });
    if (!catalog.can_edit) return;
    const layers = layersFor(surface, scope);
    // The pipeline's menu is what a stage button edits first: an action is linked to a pipeline, and one action can be on several.
    let layer = (layers.find((l) => l.id === 'pipeline') || layers[0]).id;
    let rows = [], base = [], adding = false, flows = null, busy = false;
    const types = arr(options.subjectTypes).length ? arr(options.subjectTypes) : null;
    const byId = () => new Map(catalog.actions.map((a) => [a.id, a]));
    const start = () => {
      const index = layers.findIndex((l) => l.id === layer);
      base = index > 0 ? resolveUpTo(catalog, surface, layers, layers[index - 1].id) : resolveUpTo({ ...catalog, menus: {} }, surface, layers, 'surface');
      rows = resolveUpTo(catalog, surface, layers, layer);
    };
    start();

    const el = FLA.ui.popover(options.anchor, '', { width: 340, alignRight: true, label: L('edit_actions', 'Edit these actions'), className: 'fla-editor' });
    const draw = () => {
      const actions = byId();
      const others = catalog.actions.filter((a) => !rows.some((r) => r.id === a.id && !r.hidden) && (!types || arr(a.subjects).some((s) => types.includes(s))));
      const shown = rows.filter((r) => !r.hidden || actions.has(r.id));
      el.innerHTML = `
        <h5>${esc(L('edit_actions', 'Edit these actions'))}</h5>
        ${layers.length > 1 ? `<div class="fla-editor-scope" role="group" aria-label="${esc(L('layer', 'Where this menu applies'))}">${layers.map((l) => `<button type="button" data-fla-layer="${l.id}" aria-pressed="${l.id === layer}">${esc(l.label)}</button>`).join('')}</div>` : ''}
        <div class="fla-editor-rows">${shown.map((row) => {
          const action = actions.get(row.id); if (!action) return '';
          const index = rows.indexOf(row);
          const name = FLA.labelText(action.label);
          return `<div class="fla-editor-row ${row.hidden ? 'is-hidden' : ''}" data-fla-row="${esc(row.id)}"><i class="fas ${esc(/^fa-[a-z0-9-]+$/.test(text(action.icon)) ? action.icon : 'fa-bolt')}" aria-hidden="true"></i><span>${esc(name)}</span>${row.group === 'more' && !row.hidden ? `<span class="fla-editor-tag">${esc(L('more', 'More'))}</span>` : ''}
            <button type="button" data-fla-up title="${esc(L('move_up', 'Move up'))}" aria-label="${esc(L('move_up_named', 'Move {name} up', { name }))}" ${index === 0 || row.hidden ? 'disabled' : ''}><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
            <button type="button" data-fla-down title="${esc(L('move_down', 'Move down'))}" aria-label="${esc(L('move_down_named', 'Move {name} down', { name }))}" ${index === rows.length - 1 || row.hidden ? 'disabled' : ''}><i class="fas fa-arrow-down" aria-hidden="true"></i></button>
            <button type="button" data-fla-behind aria-pressed="${row.group === 'more'}" title="${esc(L('behind_more', 'Keep behind More'))}" aria-label="${esc(L('behind_more_named', 'Keep {name} behind More', { name }))}" ${row.hidden ? 'disabled' : ''}><i class="fas fa-ellipsis" aria-hidden="true"></i></button>
            <button type="button" data-fla-hide aria-pressed="${row.hidden}" title="${esc(row.hidden ? L('show', 'Show') : L('hide', 'Hide'))}" aria-label="${esc(row.hidden ? L('show_named', 'Show {name}', { name }) : L('hide_named', 'Hide {name}', { name }))}"><i class="fas ${row.hidden ? 'fa-eye-slash' : 'fa-eye'}" aria-hidden="true"></i></button></div>`;
        }).join('') || `<p class="fla-empty">${esc(L('menu_empty', 'No actions here yet.'))}</p>`}</div>
        ${others.length ? `<div class="fla-row"><select data-fla-add aria-label="${esc(L('add_existing', 'Add an action'))}"><option value="">${esc(L('add_existing', 'Add an action'))}</option>${others.map((a) => `<option value="${esc(a.id)}">${esc(FLA.labelText(a.label))}</option>`).join('')}</select></div>` : ''}
        ${adding ? `<div class="fla-editor-new">
            <div class="fla-row"><select data-fla-flow aria-label="${esc(L('new_flow', 'Which flow'))}">${flows === null ? `<option value="">${esc(L('loading', 'Loading'))}</option>` : `<option value="">${esc(L('new_flow', 'Which flow'))}</option>${flows.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')}`}</select></div>
            <div class="fla-row"><input type="text" data-fla-name maxlength="60" placeholder="${esc(L('new_name', 'Name of the action'))}" aria-label="${esc(L('new_name', 'Name of the action'))}"></div>
            <p class="fla-note">${esc(L('new_flow_hint', 'The flow is played once for each one on the list.'))}</p>
            <div class="fla-foot"><button type="button" class="fla-btn fla-small" data-fla-new-cancel>${esc(L('cancel', 'Cancel'))}</button><button type="button" class="fla-btn fla-small fla-primary" data-fla-new-go>${esc(L('new_create', 'Create action'))}</button></div></div>`
          : `<button type="button" class="fla-item fla-edit" data-fla-new><i class="fas fa-plus" aria-hidden="true"></i><span class="fla-item-label">${esc(L('new_from_flow', 'New action from a flow'))}</span></button>`}
        ${adding ? '' : `<div class="fla-foot"><button type="button" class="fla-btn fla-small" data-fla-reset ${catalog.menus[layers.find((l) => l.id === layer).key] ? '' : 'disabled'}>${esc(L('reset', 'Reset'))}</button><button type="button" class="fla-btn fla-small fla-primary" data-fla-save ${busy ? 'disabled' : ''}>${esc(L('save', 'Save'))}</button></div>`}`;
    };
    draw();

    const fail = (error) => FLA.ui.toast(error?.message || L('action_failed', 'That did not work.'), false);
    const currentLayer = () => layers.find((l) => l.id === layer);
    async function save(menu){
      const at = currentLayer();
      busy = true;
      try {
        await api().saveMenu(orgId, { surface, ...(at.template_id ? { template_id: at.template_id } : {}), ...(at.stage_id ? { stage_id: at.stage_id } : {}), menu, expected_revision: catalog.menus[at.key]?.revision || 0 });
        await options.onSaved?.();
        FLA.ui.close();
        FLA.ui.toast(menu ? L('menu_saved', 'Menu saved') : L('menu_reset', 'Menu reset'));
      } catch (error) { busy = false; fail(error); }
    }
    el.addEventListener('change', (event) => {
      const t = event.target;
      if (t.matches('[data-fla-add]') && t.value) {
        const existing = rows.find((r) => r.id === t.value);
        if (existing) existing.hidden = false; else rows.push({ id: t.value, group: 'menu', hidden: false });
        draw();
      }
      if (t.matches('[data-fla-flow]')) { const name = el.querySelector('[data-fla-name]'); if (name && !text(name.value)) name.value = text(t.selectedOptions[0]?.textContent).slice(0, 60); }
    });
    el.addEventListener('click', async (event) => {
      const b = event.target.closest('button'); if (!b || !el.contains(b)) return;
      const rowEl = b.closest('[data-fla-row]');
      const index = rowEl ? rows.findIndex((r) => r.id === rowEl.dataset.flaRow) : -1;
      if (b.dataset.flaLayer) { layer = b.dataset.flaLayer; start(); return draw(); }
      if (index >= 0 && b.dataset.flaUp !== undefined && index > 0) { [rows[index - 1], rows[index]] = [rows[index], rows[index - 1]]; draw(); return el.querySelector(`[data-fla-row="${CSS.escape(rowEl.dataset.flaRow)}"] [data-fla-up]`)?.focus(); }
      if (index >= 0 && b.dataset.flaDown !== undefined && index < rows.length - 1) { [rows[index + 1], rows[index]] = [rows[index], rows[index + 1]]; draw(); return el.querySelector(`[data-fla-row="${CSS.escape(rowEl.dataset.flaRow)}"] [data-fla-down]`)?.focus(); }
      if (index >= 0 && b.dataset.flaBehind !== undefined) { rows[index].group = rows[index].group === 'more' ? 'menu' : 'more'; return draw(); }
      if (index >= 0 && b.dataset.flaHide !== undefined) { rows[index].hidden = !rows[index].hidden; return draw(); }
      if (b.dataset.flaReset !== undefined) return save(null);
      if (b.dataset.flaSave !== undefined) return save(patchFor(base, rows));
      if (b.dataset.flaNewCancel !== undefined) { adding = false; return draw(); }
      if (b.dataset.flaNew !== undefined) {
        adding = true; draw();
        if (flows === null) {
          try { const read = await root.FirstMateFlows?.api?.('/flows'); flows = arr(read?.flows).filter((f) => text(f.id) && !f.archived).map((f) => ({ id: text(f.id), name: text(f.name || f.title || f.id) })); }
          catch { flows = []; }
          if (adding) draw();
        }
        return;
      }
      if (b.dataset.flaNewGo !== undefined) {
        const flowId = el.querySelector('[data-fla-flow]').value, name = text(el.querySelector('[data-fla-name]').value);
        if (!flowId || !name) return (flowId ? el.querySelector('[data-fla-name]') : el.querySelector('[data-fla-flow]')).focus();
        try {
          const saved = await api().saveAction(orgId, { label: name, icon: 'fa-list-check', group: 'list', subjects: ['project', 'contact'], run: { kind: 'flow', flow_id: flowId, per: 'subject' } }, catalog.actions_revision || 0);
          const kept = rows;
          catalog = await FLA.load(orgId, { force: true });
          rows = kept;
          if (!rows.some((r) => r.id === saved.action.id)) rows.push({ id: saved.action.id, group: 'menu', hidden: false });
          else rows.find((r) => r.id === saved.action.id).hidden = false;
          adding = false; draw();
        } catch (error) { fail(error); }
      }
    });
  }

  root.FirstMateListActionsEditor = Object.freeze({ open, patchFor, layersFor });
})(window);

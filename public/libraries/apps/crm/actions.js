/* public/libraries/apps/crm/actions.js
 * The CRM's three list action surfaces (docs/architecture/list-actions.md, docs/architecture/crm.md "Actions on a
 * list"): the view's action button in the header, an action button on every board column, and the bulk bar for
 * checked rows. All three are drawn by FirstMateListActions from the organization's menus; this file only says what
 * the subjects are. app.js calls `header`, `board` and `bulk` where it draws those parts.
 */
(function(root){
  'use strict';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const FLA = () => root.FirstMateListActions;

  /** What an action acts on for one CRM row: the project (the lead) with its contact, or the contact. */
  function subjectOf(row, collection){
    if (!row) return null;
    const name = text(row.name || row.contact_name || row.title);
    if (collection === 'contacts') return { type: 'contact', contact_id: text(row.contact_id || row.id), name, row };
    if (text(row.project_id)) return { type: 'project', project_id: text(row.project_id), contact_id: text(row.contact_id), name, plan_id: text(row.plan_id), scope_template_id: text(row.scope_template_id), row };
    if (text(row.contact_id)) return { type: 'contact', contact_id: text(row.contact_id), name, row };
    return null;
  }
  const groupValue = (row, key) => { const v = row[key]; return Array.isArray(v) ? text(v[0]) : typeof v === 'boolean' ? String(v) : text(v); };

  /**
   * ctx: { orgId, draft(), result(), definition(), groupKey(), search(), meta(), fields(), selected: Set, feature(key),
   *        term(key, fallback), text(key, fallback), query(body), refresh(), redraw(), openWorklist(rows) }
   */
  function mount(ctx){
    const lib = FLA();
    if (!lib) return null;
    const orgId = ctx.orgId;
    const collection = () => text(ctx.draft()?.collection);
    const subjectTypes = () => collection() === 'contacts' ? ['contact'] : undefined;
    const context = () => ({ collection: collection(), fields: arr(ctx.fields()), meta: ctx.meta() || {}, openWorklist: ctx.openWorklist });
    const subjects = (rows) => arr(rows).map((row) => subjectOf(row, collection())).filter(Boolean);
    /** The pipeline every loaded row is in, when it is one: a pipeline's board, or a view filtered to one. */
    const pipeline = () => {
      const ids = new Set(arr(ctx.result()?.rows).map((r) => text(r.scope_template_id)));
      return ids.size === 1 ? [...ids][0] : '';
    };
    /** Every row of the view as filtered and searched, not only the ones loaded so far. */
    async function allRows(){
      const result = ctx.result(), loaded = arr(result?.rows);
      if (!result || (result.total || 0) <= loaded.length) return loaded;
      try { return arr((await ctx.query({ collection: collection(), definition: ctx.definition(), search: ctx.search(), limit: 1000 })).rows); }
      catch { return loaded; }
    }
    // Until the lists library registers its own, the worklist action opens the CRM's worklist on the rows.
    if (!lib.hasHandler('worklist')) lib.registerHandler('worklist', ({ subjects: list, context: from }) => {
      const rows = list.map((s) => s.row).filter(Boolean);
      if (!rows.length || typeof from.openWorklist !== 'function') return false;
      from.openWorklist(rows);
      return false;
    });

    const done = () => { ctx.selected.clear(); ctx.refresh(); };
    let headerButton = null, columnButtons = [], bulkBar = null, bulkEl = null;

    /** The view's action button: everything in the view, as filtered. It takes the place of the old Worklist button. */
    function header(el){
      headerButton?.destroy(); headerButton = null;
      if (!el) return;
      const draft = ctx.draft(), total = ctx.result()?.total || 0;
      headerButton = lib.button(el, {
        surface: 'crm.view', orgId, className: 'crm-btn primary', label: ctx.text('view_actions', 'Actions'), icon: 'fa-bolt',
        scope: { kind: 'view', view: { id: text(draft?.id), name: text(draft?.name), collection: collection() }, ...(pipeline() ? { template_id: pipeline() } : {}) },
        subjects: async () => subjects(await allRows()), count: total, disabled: !total,
        subjectTypes: subjectTypes(), context: context(), onDone: done
      });
    }

    /** An action button at the right of every board column's head: the rows of that column, as filtered. */
    function board(content){
      for (const b of columnButtons) b.destroy();
      columnButtons = [];
      const key = ctx.groupKey();
      content?.querySelectorAll('.crm-col').forEach((col) => {
        const row = col.querySelector('.crm-col-title-row'); if (!row) return;
        const value = text(col.dataset.col);
        const slot = document.createElement('span');
        slot.className = 'crm-col-actions';
        row.appendChild(slot);
        const at = value.indexOf(':');
        const stage = key === 'stage_id' && at > 0 ? { template_id: value.slice(0, at), stage_id: value.slice(at + 1) } : {};
        const draft = ctx.draft();
        const count = col.querySelectorAll('.crm-card').length;
        columnButtons.push(lib.button(slot, {
          surface: 'crm.stage', orgId, className: 'crm-col-action', variant: 'icon', icon: 'fa-bolt',
          label: ctx.text('column_actions', 'Actions for {name}', { name: text(col.getAttribute('aria-label')) }),
          scope: stage.template_id ? { kind: 'stage', ...stage } : { kind: 'view', view: { id: text(draft?.id), name: text(draft?.name), collection: collection() }, group: { key, value } },
          subjects: async () => subjects((await allRows()).filter((r) => groupValue(r, key) === value)),
          count, disabled: !count, subjectTypes: subjectTypes(), context: context(), onDone: done,
          // What automation does in this stage (the automations view, crm.md "Automations"), when that library is loaded.
          extras: stage.template_id && root.FirstMateCrmAutomations?.open ? [{ id: 'automations', icon: 'fa-robot', label: ctx.text('stage_automations', 'Automations for this stage'), run: () => root.FirstMateCrmAutomations?.open?.(stage) }] : []
        }));
      });
    }

    /** The bulk bar for checked rows. */
    function bulk(el, visible){
      if (!el) return;
      if (bulkEl !== el) { bulkBar?.destroy(); bulkBar = null; bulkEl = el; }
      const options = {
        surface: 'crm.selection', orgId, buttonClass: 'crm-btn small',
        selection: {
          count: () => visible === false ? 0 : ctx.selected.size,
          subjects: () => subjects(arr(ctx.result()?.rows).filter((r) => ctx.selected.has(r.id))),
          clear: () => { ctx.selected.clear(); ctx.redraw(); }
        },
        scope: pipeline() ? { template_id: pipeline() } : {},
        subjectTypes: subjectTypes(), context: context(), onDone: done
      };
      if (bulkBar) return bulkBar.update(options);
      bulkBar = lib.bar(el, options);
    }

    function destroy(){
      headerButton?.destroy(); bulkBar?.destroy();
      for (const b of columnButtons) b.destroy();
      headerButton = bulkBar = bulkEl = null; columnButtons = [];
    }
    return { header, board, bulk, destroy };
  }

  root.FirstMateCrmActions = Object.freeze({ mount, subjectOf });
})(window);

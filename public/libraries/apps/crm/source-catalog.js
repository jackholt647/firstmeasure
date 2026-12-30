/* public/libraries/apps/crm/source-catalog.js
 *
 * The list of lead sources an organization names, and the rules that give a lead one of them (docs/architecture/crm.md,
 * "Sources"). It was the Views app's Sources page; settings mount it:
 *
 *   FirstMateCrmSourceCatalog.mount(root, { orgId, canEdit, popover(anchor, width) -> element, closePopover(), toast(message, ok) }) -> { reload(), destroy() }
 *
 * `root` and the popover sit in a `.crm` layer (crm.css has their styles and colours). What was spent is entered on the "Where leads come from" widget.
 */
(function(){
  'use strict';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('crm', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const term = (key, fallback) => (key && globalThis.PlatformTerminology?.get?.(key, fallback)) || fallback;
  const clone = (v) => structuredClone(v);
  const api = () => window.PlatformAPI.crm;
  function mount(content, { orgId, canEdit = false, popover, closePopover = () => {}, toast = () => {} }){
    const SOURCE_FIELDS = [['lead_source.kind', L('lead_type', 'How it arrived')], ['lead_source.provider', L('provider', 'Provider')], ['lead_source.utm_source', L('utm_source', 'UTM source')], ['lead_source.utm_medium', L('utm_medium', 'UTM medium')], ['lead_source.utm_campaign', L('utm_campaign', 'UTM campaign')], ['lead_source.gclid', L('gclid', 'Google ad click')], ['lead_source.fbclid', L('fbclid', 'Facebook ad click')], ['lead_source.page_url', L('page_url', 'Page address')], ['lead_source.form_id', L('form', 'Form')], ['lead_source.tracking_number', L('tracking_number', 'Tracking number')], ['lead_source.connection_id', L('connection', 'Connection')]];
    const SOURCE_OPERATORS = { equals: L('is', 'is'), in: L('is_any_of', 'is any of'), contains: L('contains', 'contains'), not_equals: L('is_not', 'is not'), starts_with: L('starts_with', 'starts with'), is_present: L('is_set', 'is set'), is_missing: L('is_empty', 'is empty') };
    const VALUELESS = ['is_present', 'is_missing'];
    async function render(){
      let sources = [], channels = [];
      try { const r = await api().sources(orgId); sources = arr(r.sources); channels = arr(r.channels); }
      catch (error) { content.innerHTML = `<div class="crm-empty"><h3>${esc(L('sources_failed', 'Sources could not be loaded'))}</h3><p>${esc(error?.message || '')}</p></div>`; return; }
      const draft = sources.map(({ path_label: _p, depth: _d, ...s }) => clone(s));
      const byId = new Map(sources.map((s) => [s.id, s]));
      const ruleText = (s) => arr(s.rules?.rules).map((r) => {
        const field = SOURCE_FIELDS.find(([k]) => k === r.field)?.[1] || text(r.field).replace(/^lead_source\./, '').replace(/_/g, ' ');
        const value = VALUELESS.includes(r.operator) ? '' : (Array.isArray(r.value) ? r.value : [r.value]).map((v) => text(v).replace(/_/g, ' ')).join(', ');
        return [field, SOURCE_OPERATORS[r.operator] || text(r.operator).replace(/_/g, ' '), value].filter(Boolean).join(' ');
      }).join(` ${s.rules?.match === 'any' ? L('or', 'or') : L('and', 'and')} `);
      content.innerHTML = `<div class="crm-page">
        ${canEdit ? `<div class="crm-toolbar"><button type="button" class="crm-btn" data-src-add><i class="fas fa-plus"></i>${esc(L('add_source', 'Add a source'))}</button></div>` : ''}
        <ul class="crm-tree">${sources.map((s) => `<li style="padding-left:${10 + (s.depth || 0) * 22}px"><i class="fas ${s.depth ? 'fa-turn-up fa-rotate-90' : 'fa-circle-dot'} crm-dim"></i><div style="flex:1;min-width:0"><b>${esc(s.label)}</b> <span class="crm-tag">${esc(s.channel.replace(/_/g, ' '))}</span>${s.active ? '' : ` <span class="crm-tag">${esc(L('inactive', 'Off'))}</span>`}<div class="crm-dim" style="font-size:12px">${esc(ruleText(s) || L('no_rules', 'Matched by hand only'))}</div></div>${canEdit ? `<button type="button" class="crm-btn small" data-src-child="${esc(s.id)}">${esc(L('add_sub', 'Add under'))}</button><button type="button" class="crm-btn small" data-src-edit="${esc(s.id)}">${esc(L('edit', 'Edit'))}</button>` : ''}</li>`).join('') || `<li class="crm-dim">${esc(L('no_sources', 'No sources yet.'))}</li>`}</ul>
      </div>`;
      const editSource = (anchor, source, parent = '') => {
        const s = source ? clone(source) : { id: '', label: '', parent_id: parent, channel: 'other', rules: { match:'all', rules:[] }, active: true, position: draft.length };
        const isNew = !source;
        const rules = clone(arr(s.rules?.rules));
        const el = popover(anchor, 460);
        const draw = () => {
          el.innerHTML = `<h5>${esc(isNew ? L('add_source', 'Add a source') : L('edit_source', 'Edit source'))}</h5>
            <label class="crm-field" style="margin:6px 4px"><span>${esc(L('name', 'Name'))}</span><input type="text" data-sl value="${esc(s.label)}" autofocus></label>
            <label class="crm-field" style="margin:6px 4px"><span>${esc(L('channel', 'Channel'))}</span><select data-sc>${channels.map((c) => `<option value="${c}" ${s.channel === c ? 'selected' : ''}>${esc(c.replace(/_/g, ' '))}</option>`).join('')}</select></label>
            <label class="crm-field" style="margin:6px 4px"><span>${esc(L('under', 'Under'))}</span><select data-sp><option value="">${esc(L('top_level', 'Top level'))}</option>${draft.filter((x) => x.id !== s.id).map((x) => `<option value="${esc(x.id)}" ${s.parent_id === x.id ? 'selected' : ''}>${esc(byId.get(x.id)?.path_label || x.label)}</option>`).join('')}</select></label>
            <h5>${esc(L('matches_when', 'A lead gets this source when'))}</h5>
            ${rules.map((r, i) => `<div class="crm-frow" style="grid-template-columns:minmax(0,1fr) 110px minmax(0,1fr) 28px"><select data-rf="${i}">${SOURCE_FIELDS.map(([k, l]) => `<option value="${k}" ${r.field === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><select data-ro="${i}">${[...new Set(['equals', 'contains', 'in', 'is_present', r.operator])].map((v) => [v, SOURCE_OPERATORS[v] || v]).map(([v, l]) => `<option value="${v}" ${r.operator === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select><input type="text" data-rv="${i}" ${VALUELESS.includes(r.operator) ? 'disabled style="visibility:hidden"' : ''} value="${esc(Array.isArray(r.value) ? r.value.join(', ') : r.value)}"><button type="button" class="crm-btn icon ghost" data-rx="${i}" aria-label="${esc(L('remove', 'Remove'))}"><i class="fas fa-xmark"></i></button></div>`).join('')}
            <div class="crm-pop-row"><button type="button" class="crm-btn small ghost" data-radd><i class="fas fa-plus"></i>${esc(L('add_condition', 'Add condition'))}</button></div>
            <label class="crm-option"><input type="checkbox" data-sa ${s.active ? 'checked' : ''}>${esc(L('active', 'On'))}</label>
            <div class="crm-pop-foot">${isNew ? '' : `<button type="button" class="crm-btn small ghost" data-sdel style="color:var(--fm-danger,#b42318);margin-right:auto">${esc(L('delete', 'Delete'))}</button>`}<button type="button" class="crm-btn small ghost" data-scancel>${esc(L('cancel', 'Cancel'))}</button><button type="button" class="crm-btn small primary" data-ssave>${esc(L('save', 'Save'))}</button></div>`;
        };
        // A redraw keeps what was already typed and chosen.
        const keep = () => { s.label = el.querySelector('[data-sl]').value; s.channel = el.querySelector('[data-sc]').value; s.parent_id = el.querySelector('[data-sp]').value; s.active = el.querySelector('[data-sa]').checked; };
        draw();
        el.addEventListener('change', (e) => { const t = e.target; if (t.dataset.rf) rules[Number(t.dataset.rf)].field = t.value; if (t.dataset.ro) {
          const r = rules[Number(t.dataset.ro)], value = arr(r.value).length ? r.value.join(', ') : text(r.value);
          r.operator = t.value; r.value = VALUELESS.includes(t.value) ? '' : value; keep(); draw(); el.querySelector(`[data-ro="${t.dataset.ro}"]`)?.focus();
        } });
        el.addEventListener('input', (e) => { const t = e.target; if (t.dataset.rv) { const r = rules[Number(t.dataset.rv)]; r.value = r.operator === 'in' ? t.value.split(',').map(text).filter(Boolean) : t.value; } });
        el.addEventListener('click', async (e) => {
          const b = e.target.closest('button'); if (!b) return;
          if (b.dataset.radd !== undefined) { rules.push({ field:'lead_source.kind', operator:'equals', value:'' }); keep(); draw(); }
          else if (b.dataset.rx !== undefined) { rules.splice(Number(b.dataset.rx), 1); keep(); draw(); }
          else if (b.dataset.scancel !== undefined) closePopover();
          else if (b.dataset.sdel !== undefined || b.dataset.ssave !== undefined) {
            const label = text(el.querySelector('[data-sl]').value);
            let next = draft.filter((x) => x.id !== s.id);
            if (b.dataset.ssave !== undefined) {
              if (!label) return toast(L('name_required', 'Give it a name.'), false);
              const id = s.id || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 50) || `source_${Date.now().toString(36)}`;
              const unique = s.id ? id : (draft.some((x) => x.id === id) ? `${id}_${Date.now().toString(36).slice(-4)}` : id);
              next = [...next, { ...s, id: unique, label, channel: el.querySelector('[data-sc]').value, parent_id: el.querySelector('[data-sp]').value, active: el.querySelector('[data-sa]').checked, rules: { match: s.rules?.match || 'all', rules: rules.map((r) => ({ ...r, value: r.operator === 'in' && !Array.isArray(r.value) ? text(r.value).split(',').map(text).filter(Boolean) : r.value })).filter((r) => VALUELESS.includes(r.operator) || text(Array.isArray(r.value) ? r.value.join('') : r.value)) } }];
            } else next = next.map((x) => x.parent_id === s.id ? { ...x, parent_id: s.parent_id } : x);
            try { await api().saveSources(orgId, next); closePopover(); toast(L('saved', 'Saved')); render(); } catch (error) { toast(error?.message || L('save_failed', 'Not saved.'), false); }
          }
        });
      };
      content.onclick = async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.srcAdd !== undefined) editSource(b, null);
        if (b.dataset.srcEdit) editSource(b, draft.find((x) => x.id === b.dataset.srcEdit));
        if (b.dataset.srcChild) editSource(b, null, b.dataset.srcChild);
      };
    }
    render();
    return { reload: render, destroy(){ content.onclick = null; content.innerHTML = ''; } };
  }
  window.FirstMateCrmSourceCatalog = { mount };
})();

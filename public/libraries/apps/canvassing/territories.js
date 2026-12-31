/* libraries/apps/canvassing/territories.js
 * Territories for managers (`you.can_manage`): the list, and the editor for one (name, kind turf or no-knock,
 * colour, who it is assigned to, dates). The outline is drawn on the map by tapping corners and edited by dragging them
 * (map-layer.js startDrawing; Google's drawing library is deprecated). Everyone sees territories as outlined polygons.
 */
(function(){
  const fmtText = (text, vars) => String(text).replace(/\{(\w+)\}/g, (match, name) => vars && vars[name] != null ? String(vars[name]) : match);
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COLORS = ['#2563eb', '#16a34a', '#f59e0b', '#8b5cf6', '#0891b2', '#db2777', '#64748b'];
  const safeColor = (value) => /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : COLORS[0];

  /** The list: ctx { territories, onNew(), onEdit(id), onFocus(id), isHidden(id), onToggleVisible(id) → hidden }.
   * The eye beside each row shows or hides that territory's outline on this device's map (GP-655); nothing is saved. */
  function list(body, ctx){
    const L = (key, fallback) => globalThis.PlatformLanguage?.text("canvassing", key, fallback) ?? fallback;
    const eye = (button, hidden) => {
      button.setAttribute('aria-pressed', hidden ? 'false' : 'true');
      button.setAttribute('aria-label', hidden ? L('ui_territory_show', 'Show on the map') : L('ui_territory_hide', 'Hide on the map'));
      button.innerHTML = `<i class="fas ${hidden ? 'fa-eye-slash' : 'fa-eye'}" aria-hidden="true"></i>`;
      button.closest('li')?.classList.toggle('is-hidden', hidden);
    };
    const items = (ctx.territories || []).filter((territory) => territory.status !== 'archived');
    body.innerHTML = `
      <div class="cv-panel-pad">
        <button type="button" class="cv-btn cv-btn-primary cv-btn-block" data-cv-territory-new><i class="fas fa-draw-polygon" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","m_ee64ddbecb88a6","Draw a territory") ?? "Draw a territory"))}</button>
        <ul class="cv-territory-list">
          ${items.length ? items.map((territory) => `
            <li>
              <button type="button" class="cv-territory-row" data-cv-territory-focus="${esc(territory.id)}">
                <span class="cv-swatch ${territory.kind === 'no_knock' ? 'is-no-knock' : ''}" style="--chip:${safeColor(territory.color)}"></span>
                <span class="cv-territory-name">${esc(territory.name || (globalThis.PlatformLanguage?.text("canvassing","m_1a45d4feab18fa","Untitled territory") ?? "Untitled territory"))}</span>
                <span class="cv-meta">${esc(territory.kind === 'no_knock' ? (globalThis.PlatformLanguage?.text("canvassing","m_8e9bca3b8dda64","No-knock area") ?? "No-knock area") : ((values) => globalThis.PlatformLanguage?.text("canvassing","m_4943655a478ad2","{count} assigned",values) ?? fmtText("{count} assigned",values))({ count: (territory.assignee_refs || []).length }))}</span>
              </button>
              <button type="button" class="cv-icon-btn" data-cv-territory-visible="${esc(territory.id)}"></button>
              <button type="button" class="cv-icon-btn" data-cv-territory-edit="${esc(territory.id)}" aria-label="${esc((globalThis.PlatformLanguage?.text("canvassing","m_640c525d2de9d5","Edit territory") ?? "Edit territory"))}"><i class="fas fa-pen" aria-hidden="true"></i></button>
            </li>`).join('') : `<li class="cv-empty">${esc((globalThis.PlatformLanguage?.text("canvassing","m_266278b64ff00d","No territories yet. Draw one by tapping its corners on the map.") ?? "No territories yet. Draw one by tapping its corners on the map."))}</li>`}
        </ul>
      </div>`;
    body.querySelectorAll('[data-cv-territory-visible]').forEach((button) => eye(button, !!ctx.isHidden?.(button.dataset.cvTerritoryVisible)));
    const onClick = (event) => {
      if (event.target.closest('[data-cv-territory-new]')) return ctx.onNew?.();
      const visible = event.target.closest('[data-cv-territory-visible]');
      if (visible) return eye(visible, !!ctx.onToggleVisible?.(visible.dataset.cvTerritoryVisible));
      const edit = event.target.closest('[data-cv-territory-edit]');
      if (edit) return ctx.onEdit?.(edit.dataset.cvTerritoryEdit);
      const focus = event.target.closest('[data-cv-territory-focus]');
      if (focus) return ctx.onFocus?.(focus.dataset.cvTerritoryFocus);
    };
    body.addEventListener('click', onClick);
    return { destroy(){ body.removeEventListener('click', onClick); body.innerHTML = ''; } };
  }

  /** The editor: ctx { territory, people, onSave(payload), onArchive(), onRedraw(), onCancel() } */
  function editor(body, ctx){
    const territory = ctx.territory || {};
    // Stored as the assignee base's one string form, `organization_user:<id>` (an older object form is read too).
    const assigned = new Set((territory.assignee_refs || []).map((ref) => typeof ref === 'string' ? ref : `${ref.type}:${ref.id}`));
    const color = safeColor(territory.color);
    const points = (territory.polygon || []).length;
    body.innerHTML = `
      <form class="cv-panel-pad cv-form" data-cv-territory-form>
        <label class="cv-field"><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_8cf345002184e5","Name") ?? "Name"))}</span><input name="name" required maxlength="120" value="${esc(territory.name || '')}"></label>
        <fieldset class="cv-field"><legend>${esc((globalThis.PlatformLanguage?.text("canvassing","m_b220dbdedc8a70","Kind") ?? "Kind"))}</legend>
          <div class="cv-seg">
            <label><input type="radio" name="kind" value="turf" ${territory.kind !== 'no_knock' ? 'checked' : ''}><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_22572734555870","Turf to knock") ?? "Turf to knock"))}</span></label>
            <label><input type="radio" name="kind" value="no_knock" ${territory.kind === 'no_knock' ? 'checked' : ''}><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_8e9bca3b8dda64","No-knock area") ?? "No-knock area"))}</span></label>
          </div>
        </fieldset>
        <fieldset class="cv-field"><legend>${esc((globalThis.PlatformLanguage?.text("canvassing","m_f6432b36ef62df","Colour") ?? "Colour"))}</legend>
          <div class="cv-swatches">${COLORS.map((value) => `<label class="cv-swatch-pick"><input type="radio" name="color" value="${value}" ${value === color ? 'checked' : ''}><span style="--chip:${value}" aria-label="${value}"></span></label>`).join('')}</div>
        </fieldset>
        <fieldset class="cv-field" data-cv-assignees><legend>${esc((globalThis.PlatformLanguage?.text("canvassing","m_334a6fae05444b","Assigned to") ?? "Assigned to"))}</legend>
          ${(ctx.people || []).length ? `<div class="cv-checks">${ctx.people.map((person) => {
            const key = `organization_user:${person.user_id}`;
            return `<label><input type="checkbox" name="assignee" value="${esc(person.user_id)}" ${assigned.has(key) ? 'checked' : ''}><span>${esc(person.name || person.user_id)}</span></label>`;
          }).join('')}</div>` : `<div class="cv-meta">${esc((globalThis.PlatformLanguage?.text("canvassing","m_3179caf2b74e58","Nobody in this branch has Canvassing yet.") ?? "Nobody in this branch has Canvassing yet."))}</div>`}
        </fieldset>
        <div class="cv-two">
          <label class="cv-field"><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_7839757fa5e4ee","Starts") ?? "Starts"))}</span><input type="date" name="starts_on" value="${esc(territory.starts_on || '')}"></label>
          <label class="cv-field"><span>${esc((globalThis.PlatformLanguage?.text("canvassing","m_949158d13efad4","Ends") ?? "Ends"))}</span><input type="date" name="ends_on" value="${esc(territory.ends_on || '')}"></label>
        </div>
        <div class="cv-meta">${esc(((values) => globalThis.PlatformLanguage?.text("canvassing","m_522acbb06cf714","{count} corners",values) ?? fmtText("{count} corners",values))({ count: points }))}
          <button type="button" class="cv-link" data-cv-territory-redraw>${esc(points >= 3 ? (globalThis.PlatformLanguage?.text("canvassing","ui_outline_edit_link","Edit the outline on the map") ?? "Edit the outline on the map") : (globalThis.PlatformLanguage?.text("canvassing","ui_outline_draw_link","Draw the outline on the map") ?? "Draw the outline on the map"))}</button></div>
        <div class="cv-row-actions">
          <button type="submit" class="cv-btn cv-btn-primary">${esc((globalThis.PlatformLanguage?.text("canvassing","m_f6794229bac78b","Save territory") ?? "Save territory"))}</button>
          <button type="button" class="cv-btn" data-cv-territory-cancel>${esc((globalThis.PlatformLanguage?.text("canvassing","m_cbef679b21abb4","Cancel") ?? "Cancel"))}</button>
          ${territory.id ? `<button type="button" class="cv-btn cv-btn-quiet" data-cv-territory-archive><i class="fas fa-box-archive" aria-hidden="true"></i>${esc((globalThis.PlatformLanguage?.text("canvassing","m_5546a92389e386","Archive") ?? "Archive"))}</button>` : ''}
        </div>
      </form>`;
    const form = body.querySelector('form');
    const values = () => {
      const data = new FormData(form);
      return {
        name: String(data.get('name') || '').trim(),
        kind: data.get('kind') === 'no_knock' ? 'no_knock' : 'turf',
        color: safeColor(data.get('color')),
        polygon: territory.polygon || [],
        assignee_refs: data.getAll('assignee').map((id) => `organization_user:${id}`),
        starts_on: String(data.get('starts_on') || ''),
        ends_on: String(data.get('ends_on') || '')
      };
    };
    const onSubmit = (event) => { event.preventDefault(); ctx.onSave?.(values()); };
    const onClick = (event) => {
      if (event.target.closest('[data-cv-territory-cancel]')) return ctx.onCancel?.();
      if (event.target.closest('[data-cv-territory-archive]')) return ctx.onArchive?.();
      if (event.target.closest('[data-cv-territory-redraw]')) { const { polygon, ...typed } = values(); return ctx.onRedraw?.(typed); }
    };
    form.addEventListener('submit', onSubmit);
    body.addEventListener('click', onClick);
    return { values, destroy(){ form.removeEventListener('submit', onSubmit); body.removeEventListener('click', onClick); body.innerHTML = ''; } };
  }

  NS.Territories = { list, editor, COLORS };
})();

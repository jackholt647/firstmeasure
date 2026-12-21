/* public/libraries/apps/crm/layouts.js
 * The CRM's map and tiles layouts (GP-700, docs/architecture/crm.md "Views"), kept out of app.js:
 *
 *  - map: a view of projects or leads drawn by the CRM map (crm/map-widget.js, FirstMateCrmMap) over the view's whole
 *    content area. The CRM header floats over the map's top, translucent, like My Projects' map: floatHeader() moves it
 *    there and tells the map how much of its top it covers (--cmap-top). The layout is fixed: the header has no layout
 *    switch and no search, only the view picker, View, Actions, the view menu and CRM settings (app.js renderHeader).
 *  - tiles: a card per row (projects, leads or contacts), grouped like a list when the view is grouped.
 *  - the "map" overview widget kind: the same map in a dashboard tile (mode "widget"), with no header over it.
 *
 * FirstMateCrmLayouts.mapModel(...) turns a view's query result into what the map draws; tilesHtml(...) draws tiles;
 * floatHeader(host, on) floats the header; registerWidget() adds the map kind to the CRM overview (idempotent).
 */
(function(){
  'use strict';
  if (window.FirstMateCrmLayouts) return;

  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const safeColor = (v) => /^#[0-9a-f]{3,8}$/i.test(text(v)) ? text(v) : '';
  const initials = (name) => text(name).split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join('').toUpperCase() || '?';
  const money = (cents) => Number.isFinite(Number(cents)) && Number(cents) ? (Number(cents) / 100).toLocaleString(undefined, { style:'currency', currency:'USD', maximumFractionDigits:0 }) : '';
  const L0 = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('crm', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const term = (key, fallback) => (key && globalThis.PlatformTerminology?.get?.(key, fallback)) || fallback;
  /** Colours for groups that bring none of their own (a field's options without colours), in order. */
  const PALETTE = ['#2563eb', '#f59e0b', '#7c3aed', '#16a34a', '#dc2626', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5'];
  /** Collections a map can draw: rows that are projects. */
  const MAP_COLLECTIONS = ['projects', 'opportunities'];

  const STYLES = `
/* The map layout: the content fills the view and the header floats over it (My Projects' map look). */
.crm.crm-map-on .crm-content{position:absolute;inset:0;margin:0;border:0;border-radius:0;overflow:hidden;background:#e9edf1}
.crm.crm-map-on .crm-head{position:absolute;z-index:6;top:12px;left:calc(12px + var(--fma-dock-inset-left,0px));right:calc(12px + var(--fma-dock-inset-right,0px));min-height:0;padding:8px 10px 8px 8px;border-radius:16px;background:rgba(242,244,247,.86);-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);box-shadow:0 12px 32px rgba(15,23,42,.14),0 0 0 1px rgba(15,23,42,.07)}
.crm.crm-map-on .crm-head-actions{margin-left:auto}
.crm.crm-map-on .crm-savebar{position:absolute;z-index:6;left:calc(12px + var(--fma-dock-inset-left,0px));margin:0;box-shadow:0 8px 22px rgba(15,23,42,.14)}
.crm.crm-map-on .crm-bulkbar{display:none}
.crm-map-mount{position:absolute;inset:0}
@media (max-width:820px){
  .crm.crm-map-on .crm-head{top:8px;left:8px;right:8px;background:rgba(248,249,251,.96);-webkit-backdrop-filter:none;backdrop-filter:none}
}

/* Tiles: a card per row. */
.crm-tiles{padding:14px;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;align-content:start}
.crm-tiles-group{grid-column:1/-1;display:flex;align-items:center;gap:8px;margin:6px 2px -2px;font-size:12px;font-weight:800;color:var(--crm-soft,#344054)}
.crm-tiles-group:first-child{margin-top:0}
.crm-tiles-group .dot{width:9px;height:9px;border-radius:50%;background:var(--tile-color,#667085)}
.crm-tiles-group small{font-size:11px;font-weight:700;color:var(--crm-muted,#667085)}
.crm-tile{position:relative;display:flex;flex-direction:column;min-width:0;border:1px solid var(--crm-line,#eaecf0);border-radius:13px;background:var(--fm-surface,#fff);overflow:hidden;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.04);transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease}
.crm-tile:hover{transform:translateY(-2px);box-shadow:0 14px 30px rgba(15,23,42,.10)}
.crm-tile:focus-visible{outline:2px solid rgba(var(--crm-accent-rgb,217,48,37),.55);outline-offset:1px}
.crm-tile.crm-row-open{border-color:rgba(var(--crm-accent-rgb,217,48,37),.55);box-shadow:0 0 0 3px rgba(var(--crm-accent-rgb,217,48,37),.12)}
.crm-tile[aria-selected="true"]{border-color:rgba(var(--crm-accent-rgb,217,48,37),.55)}
.crm-tile-band{position:relative;height:64px;flex:none;background:linear-gradient(135deg,color-mix(in srgb,var(--tile-color,#667085) 22%,#fff),color-mix(in srgb,var(--tile-color,#667085) 8%,#fff))}
.crm-tile-band::after{content:'';position:absolute;left:0;right:0;bottom:0;height:3px;background:var(--tile-color,#667085)}
.crm-tile-band>i{position:absolute;right:14px;bottom:12px;font-size:26px;color:color-mix(in srgb,var(--tile-color,#667085) 55%,#fff)}
.crm-tile-avatar{position:absolute;left:14px;bottom:-20px;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:var(--tile-color,#667085);color:#fff;font-size:15px;font-weight:800;box-shadow:0 0 0 3px var(--fm-surface,#fff)}
.crm-tile.is-contact .crm-tile-band{height:44px}
.crm-tile.is-contact .crm-tile-body{padding-top:28px}
.crm-tile-check{position:absolute;top:8px;left:8px;z-index:1;margin:0;width:16px;height:16px;opacity:0;transition:opacity .15s ease}
.crm-tile:hover .crm-tile-check,.crm-tile-check:checked,.crm-tile-check:focus-visible{opacity:1}
.crm-tile-body{display:flex;flex-direction:column;gap:3px;min-width:0;padding:11px 13px 12px}
.crm-tile-title{font-size:14px;font-weight:800;color:var(--crm-text,#101828);line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-tile-sub{font-size:12px;font-weight:600;color:var(--crm-muted,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-tile-pills{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;min-width:0}
.crm-tile-pills .crm-pill{height:20px;font-size:11px}
.crm-tile-meta{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:6px;font-size:11px;font-weight:700;color:var(--crm-muted,#667085)}
.crm-tile-meta i{margin-right:4px;color:var(--crm-faint,#98a2b3)}
.crm-tile-meta .crm-due-late{color:#b42318}

/* The map widget on an overview: the map fills the tile's body. */
.crm-ov-map{position:relative;height:100%;min-height:240px;border-radius:0 0 12px 12px;overflow:hidden}
.crm-ov-map>.crm-ov-empty{position:absolute;inset:0}
`;
  function ensureStyles(){
    if (document.getElementById('crm-layouts-css')) return;
    const style = document.createElement('style'); style.id = 'crm-layouts-css'; style.textContent = STYLES; document.head.appendChild(style);
  }
  ensureStyles();

  /** A group's key value of a row (the first of a list), as the query groups it (crm/views.ts runQuery). */
  const groupValue = (row, key) => { const v = row[key]; return Array.isArray(v) ? text(v[0]) : typeof v === 'boolean' ? String(v) : text(v); };
  /** The address on two lines: street, then the rest. */
  function addressLines(address){
    const value = text(address); const at = value.indexOf(',');
    return at < 0 ? { line1: value, line2: '' } : { line1: value.slice(0, at).trim(), line2: value.slice(at + 1).trim() };
  }
  const finite = (value, limit) => { if (value === null || value === undefined || text(value) === '') return null; const n = Number(value); return Number.isFinite(n) && Math.abs(n) <= limit ? n : null; };
  function pointOf(row){
    const lat = finite(row.lat, 90), lng = finite(row.lng, 180);
    return lat !== null && lng !== null && !(lat === 0 && lng === 0) ? { lat, lng } : null;
  }
  /** The groups of a result with a colour each: the field's own, else the palette in order. */
  function groupsOf(result, key, emptyLabel){
    const field = arr(result?.fields).find((f) => f.key === key);
    const groups = arr(result?.groups).length ? arr(result.groups) : arr(field?.options).map((o) => ({ value: o.value, label: o.label, color: o.color }));
    return groups.map((g, index) => ({ id: text(g.value) || '__none', value: text(g.value), title: text(g.value) ? text(g.label) || text(g.value) : emptyLabel, color: safeColor(g.color) || (text(g.value) ? PALETTE[index % PALETTE.length] : '#98a2b3') }));
  }
  function countLabel(collection, n){
    const [one, many] = collection === 'opportunities' ? [term('crm.lead', 'Lead'), term('crm.leads', 'Leads')] : [term('projects.project', 'Project'), term('projects.projects', 'Projects')];
    return `${Number(n).toLocaleString()} ${(n === 1 ? one : many).toLowerCase()}`;
  }
  /** Opens a project's window (the same as the lead drawer's Open project). */
  function openProject(project){
    if (!project?.id) return;
    const open = window.Portal?.modules?.request?.openProject;
    if (open) open({ ...project });
    else window.dispatchEvent(new CustomEvent('fm:projects:open', { detail:{ project } }));
  }

  /**
   * What the map draws for a view's result: one item per row with a location or an address, under a header per group
   * (the view's grouping, else stages), in the groups' order. `filtered`: the view has filters or a search, so an empty
   * map says "nothing matches" rather than "no projects yet".
   */
  function mapModel({ result, collection, groupBy, viewId, filtered, emptyLabel, open }){
    const key = text(groupBy) || 'stage_id';
    const none = text(emptyLabel) || term('crm.new_leads', 'New leads');
    const groups = groupsOf(result, key, none);
    const byValue = new Map(groups.map((g) => [g.value, g]));
    const items = [];
    for (const row of arr(result?.rows)) {
      const value = groupValue(row, key);
      let group = byValue.get(value);
      if (!group) { group = { id: value || '__none', value, title: value || none, color: value ? PALETTE[byValue.size % PALETTE.length] : '#98a2b3' }; byValue.set(value, group); groups.push(group); }
      const { line1, line2 } = addressLines(row.address);
      const name = text(row.contact_name || row.name);
      items.push({
        id: text(row.id), title: name || text(row.title) || line1, line1, line2, address: text(row.address), point: pointOf(row),
        groupId: group.id, groupTitle: group.title, color: group.color,
        project: { id: text(row.project_id || row.id), title: text(row.title), address: text(row.address) }
      });
    }
    return {
      items, groups: groups.map(({ id, title, color }) => ({ id, title, color })), scopeKey: `crm:${text(viewId) || 'draft'}:${key}`,
      empty: items.length ? '' : filtered ? 'filtered' : 'none',
      countLabel: (n) => countLabel(collection, n),
      open: (project) => (open || openProject)(project)
    };
  }

  /**
   * Tiles: a card per row, under a heading per group when the view is grouped. `ctx` carries the app's helpers:
   * { result, def, collection, selected (Set), openRow, when(value), fullDate(value), emptyLabel(key), L }.
   */
  function tilesHtml(ctx){
    const { result, def, collection } = ctx;
    const L = ctx.L || L0;
    const fields = arr(result?.fields);
    const fieldOf = (k) => fields.find((f) => f.key === k);
    const contact = collection === 'contacts';
    const colorKey = text(def?.group_by) || (contact ? 'state' : collection === 'projects' ? 'stage_id' : 'stage_id');
    const colorGroups = new Map(groupsOf(result, colorKey, '').map((g) => [g.value, g]));
    const pill = (k, row) => {
      const field = fieldOf(k); const value = groupValue(row, k);
      const opt = arr(field?.options).find((o) => o.value === value);
      if (!opt) return '';
      const color = safeColor(opt.color) || '#344054';
      return `<span class="crm-pill" style="color:${esc(color)};background:${esc(color)}14"><span class="dot"></span>${esc(opt.label)}</span>`;
    };
    const tile = (row) => {
      const colorOf = colorGroups.get(groupValue(row, colorKey))?.color || '#667085';
      const check = `<input type="checkbox" class="crm-tile-check" data-select="${esc(row.id)}" aria-label="${esc(L('select', 'Select'))}" ${ctx.selected?.has(row.id) ? 'checked' : ''}>`;
      const classes = `crm-tile${contact ? ' is-contact' : ''}${ctx.openRow === row.id ? ' crm-row-open' : ''}`;
      const meta = [];
      if (contact) {
        const name = text(row.name) || L('untitled', 'Untitled');
        const sub = [row.company, row.phone, row.email].map(text).filter((v) => v && v !== name)[0] || '';
        if (row.phone && sub !== text(row.phone)) meta.push(`<span><i class="fas fa-phone" aria-hidden="true"></i>${esc(row.phone)}</span>`);
        if (row.email && sub !== text(row.email)) meta.push(`<span><i class="far fa-envelope" aria-hidden="true"></i>${esc(row.email)}</span>`);
        if (row.next_appointment_at && ctx.when) meta.push(`<span title="${esc(ctx.fullDate?.(row.next_appointment_at) || '')}"><i class="far fa-calendar" aria-hidden="true"></i>${esc(ctx.when(row.next_appointment_at))}</span>`);
        if (row.value_won_cents) meta.push(`<span><i class="fas fa-trophy" aria-hidden="true"></i>${esc(money(row.value_won_cents))}</span>`);
        const tags = arr(row.tags).slice(0, 3).map((t) => `<span class="crm-tag">${esc(arr(fieldOf('tags')?.options).find((o) => o.value === t)?.label || t)}</span>`).join('');
        return `<div class="${classes}" data-row="${esc(row.id)}" tabindex="0" aria-selected="${ctx.selected?.has(row.id) ? 'true' : 'false'}" style="--tile-color:${esc(colorOf)}">${check}<div class="crm-tile-band"><span class="crm-tile-avatar" aria-hidden="true">${esc(initials(name))}</span></div><div class="crm-tile-body"><div class="crm-tile-title">${esc(name)}</div>${sub ? `<div class="crm-tile-sub">${esc(sub)}</div>` : ''}${text(row.address) ? `<div class="crm-tile-sub">${esc(row.address)}</div>` : ''}<div class="crm-tile-pills">${pill(colorKey, row)}${tags}</div>${meta.length ? `<div class="crm-tile-meta">${meta.join('')}</div>` : ''}</div></div>`;
      }
      const { line1, line2 } = addressLines(row.address);
      const name = text(row.contact_name) || text(row.title) || line1 || L('untitled', 'Untitled');
      const sub = [text(row.title) !== name ? text(row.title) : '', line1 !== name ? line1 : '', line2].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
      if (row.value_cents) meta.push(`<span><i class="fas fa-dollar-sign" aria-hidden="true"></i>${esc(money(row.value_cents).replace('$', ''))}</span>`);
      if (row.next_appointment_at && ctx.when) meta.push(`<span title="${esc(ctx.fullDate?.(row.next_appointment_at) || '')}"><i class="far fa-calendar" aria-hidden="true"></i>${esc(ctx.when(row.next_appointment_at))}</span>`);
      const days = row.days_in_stage != null ? row.days_in_stage : null;
      if (days != null) meta.push(`<span><i class="fas fa-hourglass-half" aria-hidden="true"></i>${esc(L('days_in_stage', '{n}d in stage', { n: days }))}</span>`);
      const pills = [pill('stage_id', row), collection === 'projects' ? pill('phase', row) : pill('state', row)].filter(Boolean).join('');
      return `<div class="${classes}" data-row="${esc(row.id)}" tabindex="0" aria-selected="${ctx.selected?.has(row.id) ? 'true' : 'false'}" style="--tile-color:${esc(colorOf)}">${check}<div class="crm-tile-band"><i class="fas fa-house" aria-hidden="true"></i></div><div class="crm-tile-body"><div class="crm-tile-title">${esc(name)}</div>${sub ? `<div class="crm-tile-sub">${esc(sub)}</div>` : ''}${pills ? `<div class="crm-tile-pills">${pills}</div>` : ''}${meta.length ? `<div class="crm-tile-meta">${meta.join('')}</div>` : ''}</div></div>`;
    };
    const rows = arr(result?.rows);
    let body = '';
    if (text(def?.group_by) && arr(result?.groups).length) {
      const key = text(def.group_by);
      const groups = groupsOf(result, key, ctx.emptyLabel ? ctx.emptyLabel(key) : L('not_set', 'Not set'));
      for (const g of groups) {
        const inGroup = rows.filter((r) => groupValue(r, key) === g.value);
        if (!inGroup.length) continue;
        body += `<div class="crm-tiles-group" style="--tile-color:${esc(g.color)}"><span class="dot"></span>${esc(g.title)}<small>${inGroup.length}</small></div>${inGroup.map(tile).join('')}`;
      }
    } else body = rows.map(tile).join('');
    const more = result && result.total > rows.length ? `<div class="crm-more"><button type="button" class="crm-btn" data-load-more>${esc(L('load_more', 'Show more ({n} left)', { n: (result.total - rows.length).toLocaleString() }))}</button></div>` : '';
    return `<div class="crm-tiles">${body}</div>${more}`;
  }

  /**
   * Floats the CRM header over the map (on) or puts it back (off). The map's top inset (--cmap-top on the content) is
   * how much the header and, when shown, the save bar under it cover; both are watched while the map is on. Writes only
   * what changed (frontend-performance.md).
   */
  function floatHeader(host, on){
    if (!host) return;
    const st = host.__crmMapFloat || (host.__crmMapFloat = {});
    if (host.classList.contains('crm-map-on') !== !!on) host.classList.toggle('crm-map-on', !!on);
    const head = host.querySelector('.crm-head'), bar = host.querySelector('.crm-savebar'), content = host.querySelector('.crm-content');
    if (!on) {
      st.observer?.disconnect(); st.observer = null; st.top = null;
      if (bar?.style.top) bar.style.top = '';
      content?.style.removeProperty('--cmap-top');
      return;
    }
    if (!head || !content) return;
    const place = () => {
      if (!host.classList.contains('crm-map-on')) return;
      const box = content.getBoundingClientRect(), headBox = head.getBoundingClientRect();
      let bottom = headBox.bottom - box.top;
      if (bar && !bar.hidden) {
        const top = `${Math.round(bottom + 8)}px`;
        if (bar.style.top !== top) bar.style.top = top;
        bottom = bar.getBoundingClientRect().bottom - box.top;
      }
      const value = `${Math.max(0, Math.round(bottom))}px`;
      if (st.top !== value) { st.top = value; content.style.setProperty('--cmap-top', value); }
    };
    if (!st.observer && typeof ResizeObserver === 'function') {
      st.observer = new ResizeObserver(place);
      st.observer.observe(head); st.observer.observe(content); if (bar) st.observer.observe(bar);
    }
    place();
  }

  // ---- The overview's map widget ------------------------------------------------------------------------------------
  function mountMapWidget(host, initial){
    let ctx = initial, map = null, last = '';
    host.classList.add('crm-ov-map');
    function render(){
      const view = ctx.view || {}, collection = text(view.collection);
      if (!MAP_COLLECTIONS.includes(collection)) {
        map?.destroy(); map = null; last = '';
        host.innerHTML = `<div class="crm-ov-empty"><i class="fas fa-map-location-dot" aria-hidden="true"></i><p>${esc(ctx.L('map_only_projects', 'The map shows projects and leads.'))}</p></div>`;
        return;
      }
      if (!window.FirstMateCrmMap?.create) { host.innerHTML = `<div class="crm-ov-empty"><p>${esc(ctx.L('ov_widget_failed', 'This widget could not be shown.'))}</p></div>`; return; }
      const def = view.definition || {};
      const rows = arr(ctx.result?.rows);
      const key = JSON.stringify([view.id, collection, def.group_by, rows.map((r) => [r.id, r.stage_id, r.lat, r.lng, r.address, r.contact_name, r.title])]);
      if (key === last && map) return;
      last = key;
      if (!map) { host.replaceChildren(); map = window.FirstMateCrmMap.create(host, { mode: 'widget' }); }
      const filtered = arr(def.filter?.rules).length > 0 || !!text(ctx.search);
      map.update(mapModel({ result: ctx.result, collection, groupBy: def.group_by || 'stage_id', viewId: `${text(view.id)}:widget`, filtered, emptyLabel: term('crm.new_leads', 'New leads') }));
    }
    render();
    return { update(next){ ctx = next; render(); }, destroy(){ map?.destroy(); map = null; host.innerHTML = ''; } };
  }
  const MAP_THUMB = `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true"><rect x="8" y="8" width="144" height="68" rx="6" fill="currentColor" opacity=".12"/><path d="M8 52c26-8 40 10 66 0s42-22 78-10" stroke="currentColor" stroke-width="2" opacity=".25"/><rect x="14" y="14" width="40" height="56" rx="5" fill="currentColor" opacity=".35"/>${[[84, 30], [112, 46], [128, 24], [96, 58]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5" fill="currentColor" opacity=".85"/>`).join('')}</svg>`;
  function registerWidget(){
    const overview = window.FirstMateCrmOverview;
    if (!overview?.registerWidget) return false;
    if (overview.__mapRegistered) return true;
    overview.__mapRegistered = true;
    const T = (key, fallback) => (L) => (L || L0)(key, fallback);
    overview.registerWidget('map', {
      title: T('ov_w_map', 'Map'), description: T('ov_d_map', 'Where the projects are, with the list by stage beside the map'), icon: 'fa-map-location-dot',
      span: 12, minSpan: 4, thumbnail: () => MAP_THUMB, height: { grow: 2, min: 280 },
      key: (ctx) => ctx.L('ov_key_on_map', '{n} on the map', { n: arr(ctx.result?.rows).filter((r) => pointOf(r)).length.toLocaleString() }),
      styles: [{ id: 'tray', label: T('ov_style_tray', 'Map and list') }], defaultStyle: 'tray', mount: mountMapWidget
    });
    return true;
  }
  registerWidget();

  window.FirstMateCrmLayouts = { mapModel, tilesHtml, floatHeader, registerWidget, openProject, MAP_COLLECTIONS };
})();

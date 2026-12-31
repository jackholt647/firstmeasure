/* public/libraries/apps/crm/layouts.js
 * The CRM's map and tiles layouts (GP-700, docs/architecture/crm.md "Views"), kept out of app.js:
 *
 *  - map: a view of projects or leads drawn by the CRM map (crm/map-widget.js, FirstMateCrmMap) over the view's whole
 *    content area. The CRM header floats over the map's top, translucent, like My Projects' map: floatHeader() moves it
 *    there and tells the map how much of its top it covers (--cmap-top). The header has no search; it keeps the view
 *    picker, View, the layout switch when the view offers other layouts (GP-715), Actions, the view menu and CRM
 *    settings (app.js renderHeader).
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
  // Whole amounts are shown without cents, others with them; a row names its own currency.
  const money = (cents, currency) => { const n = Number(cents); if (!Number.isFinite(n) || !n) return ''; const digits = n % 100 ? 2 : 0; return (n / 100).toLocaleString(undefined, { style:'currency', currency: /^[A-Za-z]{3}$/.test(currency || '') ? currency.toUpperCase() : 'USD', minimumFractionDigits:digits, maximumFractionDigits:digits }); };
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
.crm.crm-map-on .crm-content{position:absolute;inset:0;margin:0;border:0;border-radius:0;overflow:hidden;background:var(--fm-surface-3,#e9edf1)}
.crm.crm-map-on .crm-head{position:absolute;z-index:6;top:12px;left:calc(12px + var(--fma-dock-inset-left,0px));right:calc(12px + var(--fma-dock-inset-right,0px));min-height:0;padding:8px 10px 8px 8px;border-radius:16px;background:color-mix(in srgb,var(--fm-surface-3,#f2f4f7) 88%,transparent);-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);box-shadow:0 12px 32px rgba(15,23,42,.14),0 0 0 1px rgba(15,23,42,.07)}
.crm.crm-map-on .crm-head-actions{margin-left:auto}
.crm.crm-map-on .crm-bulkbar{display:none}
.crm.crm-map-on.crm-beside .crm-content{right:calc(var(--crm-ev-w) + var(--fma-dock-inset-right,0px))!important;margin:0}
.crm.crm-map-on.crm-beside .crm-taps{margin-right:0}
.crm.crm-map-on.crm-beside :is(.crm-head,.crm-taps){right:calc(12px + var(--crm-ev-w) + var(--fma-dock-inset-right,0px))}
.crm.crm-map-on .crm-head{transition:right .3s cubic-bezier(.22,.8,.3,1)}
.crm.crm-map-on .crm-ev{right:var(--fma-dock-inset-right,0px);border-top:0;border-radius:0}
/* Save (GP-722) floats left of the map's zoom buttons, not over them. */
.crm.crm-map-on .crm-savebar{right:calc(64px + var(--fma-dock-inset-right,0px));bottom:22px}
/* The one-tap filters float under the header, over the map; between them the map can be dragged. */
.crm.crm-map-on .crm-taps{position:absolute;z-index:5;top:var(--crm-taps-top,84px);left:calc(12px + var(--fma-dock-inset-left,0px));right:calc(12px + var(--fma-dock-inset-right,0px));padding:0 0 6px;pointer-events:none}
.crm.crm-map-on .crm-taps .crm-tap{pointer-events:auto;box-shadow:0 2px 8px rgba(15,23,42,.14)}
.crm.crm-map-on .crm-taps .crm-tap[aria-pressed="true"]{background:color-mix(in srgb,var(--crm-accent,#d93025) 11%,var(--fm-surface,#fff))}
.crm-map-mount{position:absolute;inset:0}
@media (max-width:820px){
  .crm.crm-map-on .crm-taps{left:8px;right:8px}
  /* The title is in the top bar here: only the buttons float over the map. */
  .crm.crm-map-on .crm-head{top:8px;left:8px;right:8px;padding:0;border:0;background:none;box-shadow:none;-webkit-backdrop-filter:none;backdrop-filter:none;pointer-events:none}
  .crm.crm-map-on .crm-head-actions{padding:6px;border-radius:14px;background:var(--fm-surface,#fff);box-shadow:0 2px 10px rgba(15,23,42,.16);pointer-events:auto}
}

/* Tiles: a card per row. */
.crm-tiles{padding:14px;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(var(--tile-w,240px),100%),1fr));gap:12px;align-content:start}
@media (max-width:640px){.crm-tiles{grid-template-columns:repeat(auto-fill,minmax(min(calc(var(--tile-w,240px)*.66),100%),1fr));gap:9px;padding:10px}}
.crm-tiles-group{grid-column:1/-1;display:flex;align-items:center;gap:8px;margin:6px 2px -2px;font-size:12px;font-weight:800;color:var(--crm-soft,#344054)}
.crm-tiles-group:first-child{margin-top:0}
.crm-tiles-group .dot{width:9px;height:9px;border-radius:50%;background:var(--tile-color,#667085)}
.crm-tiles .crm-more-rows{grid-column:1/-1}
.crm-tiles-group small{font-size:11px;font-weight:700;color:var(--crm-muted,#667085)}
.crm-tile{position:relative;display:flex;flex-direction:column;min-width:0;border:1px solid var(--crm-line,#eaecf0);border-radius:13px;background:var(--fm-surface,#fff);overflow:hidden;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.04);transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease}
.crm-tile:hover{transform:translateY(-2px);box-shadow:0 14px 30px rgba(15,23,42,.10)}
.crm-tile:focus-visible{outline:2px solid rgba(var(--crm-accent-rgb,217,48,37),.55);outline-offset:1px}
.crm-tile.crm-row-open{border-color:rgba(var(--crm-accent-rgb,217,48,37),.55);box-shadow:0 0 0 3px rgba(var(--crm-accent-rgb,217,48,37),.12)}
.crm-tile[aria-selected="true"]{border-color:rgba(var(--crm-accent-rgb,217,48,37),.55)}
.crm-tile-band{position:relative;height:64px;flex:none;background:linear-gradient(135deg,color-mix(in srgb,var(--tile-color,#667085) 22%,var(--fm-surface,#fff)),color-mix(in srgb,var(--tile-color,#667085) 8%,var(--fm-surface,#fff)))}
.crm-tile-band::after{content:'';position:absolute;z-index:1;left:0;right:0;bottom:0;height:3px;background:var(--tile-color,#667085)}
.crm-tile-band>i{position:absolute;right:14px;bottom:12px;font-size:26px;color:color-mix(in srgb,var(--tile-color,#667085) 55%,var(--fm-surface,#fff))}
.crm-tile-band.is-cover{height:132px}
.crm-tile-band.is-cover>i{right:auto;bottom:auto;left:50%;top:50%;translate:-50% -50%;font-size:34px}
.crm-tile-band>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
/* The avatar sits over the band's line (the line is drawn after it, so it needs the higher layer). */
.crm-tile-avatar{position:absolute;z-index:2;left:14px;bottom:-20px;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;overflow:hidden;background:var(--tile-color,#667085);color:#fff;font-size:15px;font-weight:800;box-shadow:0 0 0 3px var(--fm-surface,#fff)}
.crm-tile-avatar>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:50%}
.crm-tile.has-avatar .crm-tile-band{height:44px}
.crm-tile.has-avatar .crm-tile-body{padding-top:28px}
.crm-tile-check{position:absolute;top:8px;left:8px;z-index:3;margin:0;width:16px;height:16px;opacity:0;transition:opacity .15s ease}
.crm-tile:hover .crm-tile-check,.crm-tile-check:checked,.crm-tile-check:focus-visible{opacity:1}
.crm-tile-body{display:flex;flex-direction:column;gap:3px;min-width:0;padding:11px 13px 12px}
.crm-tile-title{font-size:14px;font-weight:800;color:var(--crm-text,#101828);line-height:1.25;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-tile-sub{font-size:12px;font-weight:600;color:var(--crm-muted,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-tile-pills{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px;min-width:0}
.crm-tile-pills .crm-pill{display:inline-flex;align-items:center;gap:6px;height:20px;padding:0 8px;border-radius:99px;font-size:11px;font-weight:700;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:var(--fm-surface-3,#f2f4f7);color:var(--crm-soft,#344054)}
.crm-tile-pills .crm-pill .dot{width:7px;height:7px;border-radius:99px;flex:none;background:currentColor}
.crm-tile-meta{display:flex;flex-wrap:wrap;gap:4px 12px;margin-top:6px;font-size:11px;font-weight:700;color:var(--crm-muted,#667085)}
.crm-tile-meta i{margin-right:4px;color:var(--crm-faint,#98a2b3)}
.crm-tile-meta b{margin-right:4px;font-weight:700;color:var(--crm-faint,#98a2b3)}
.crm-tile-meta .crm-due-late{color:var(--fm-danger,#b42318)}
/* The full view has no card under the tiles: they sit on the page's grey (a widget keeps its own background). */
.crm-content.crm-bare{border:0;border-radius:0;background:none}
.crm-content.crm-bare>.crm-tiles{padding:4px 2px 18px}
@media (max-width:820px){.crm-content.crm-bare>.crm-tiles{padding:4px 12px 18px}}

/* The map widget on an overview: the map fills the tile's body. */
.crm-ov-map{position:relative;height:100%;min-height:240px;border-radius:0 0 12px 12px;overflow:hidden}
.crm-ov-map>.crm-ov-empty{position:absolute;inset:0}

/* The tiles widget: smaller tiles in the widget's own card, scrolling inside it. */
.crm-ov-tiles{height:100%;min-height:0;overflow:auto}
.crm-ov-tiles>.crm-tiles{padding:10px;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px}
.crm-ov-tiles .crm-tile-band.is-cover{height:104px}
.crm-ov-tiles .crm-tile-check{display:none}
.crm-ov-tiles .crm-tile-title{font-size:13px}

/* The board widget: a column per group, cards read-only, scrolling sideways inside the widget. */
.crm-ov-board{height:100%;min-height:0;display:flex;gap:10px;padding:10px;overflow:auto;align-items:stretch}
.crm-ovb-col{flex:0 0 220px;display:flex;flex-direction:column;min-height:0;border-radius:10px;background:var(--fm-surface-2,#f6f7f9)}
.crm-ovb-head{display:flex;align-items:center;gap:7px;padding:9px 10px 7px;font-size:12px;font-weight:800;color:var(--crm-soft,#344054)}
.crm-ovb-head .dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--tile-color,#667085)}
.crm-ovb-head span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ovb-head small{font-size:11px;font-weight:700;color:var(--crm-muted,#667085)}
.crm-ovb-cards{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:6px;padding:0 8px 8px}
.crm-ovb-card{display:flex;flex-direction:column;gap:2px;width:100%;padding:8px 10px;border:1px solid var(--crm-line,#eaecf0);border-left:3px solid var(--tile-color,#667085);border-radius:8px;background:var(--fm-surface,#fff);text-align:left;cursor:pointer;font:inherit;color:inherit}
.crm-ovb-card:hover{border-color:var(--crm-line-strong,#d0d5dd);border-left-color:var(--tile-color,#667085)}
.crm-ovb-card b{font-size:12.5px;font-weight:800;color:var(--crm-text,#101828);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ovb-card small{font-size:11.5px;font-weight:600;color:var(--crm-muted,#667085);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.crm-ovb-more{padding:2px 4px;font-size:11px;font-weight:700;color:var(--crm-muted,#667085)}
.crm-ov-board>.crm-ov-empty,.crm-ov-tiles>.crm-ov-empty{flex:1}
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
   * What a tile shows (a view's `tiles` setting, crm/views.ts): the picture (`cover` the project's cover photo, `icon`,
   * `initials` a round avatar, a contact's profile photo when there is one), up to four pills (select or multi fields)
   * and one text value (any field; '' for none). A view without the setting gets its collection's defaults.
   */
  const TILE_DEFAULTS = {
    projects: { image: 'cover', pills: ['stage_id', 'phase'], text: 'days_in_stage' },
    opportunities: { image: 'cover', pills: ['stage_id', 'state'], text: 'days_in_stage' },
    contacts: { image: 'initials', pills: ['state', 'tags'], text: '' }
  };
  const TILE_IMAGES = { projects: ['cover', 'icon', 'initials'], opportunities: ['cover', 'icon', 'initials'], contacts: ['initials', 'icon'] };
  /** `kind`: the kind of view as the server declares it (crm/kinds); its card says what a tile shows until the view chooses. */
  function tileSettings(def, collection, kind){
    const card = kind?.card;
    const base = TILE_DEFAULTS[collection] || (card ? { image: card.images[0], pills: card.pills, text: card.text || '' } : TILE_DEFAULTS.projects);
    const own = def?.tiles && typeof def.tiles === 'object' ? def.tiles : {};
    const images = TILE_IMAGES[collection] || card?.images || TILE_IMAGES.projects;
    return {
      image: images.includes(own.image) ? own.image : base.image,
      pills: Array.isArray(own.pills) ? own.pills.map(text).filter(Boolean).slice(0, 4) : base.pills.slice(),
      text: typeof own.text === 'string' ? text(own.text) : base.text
    };
  }
  /** A picture's address for an <img> in a grid (media-direct.md); '' without a picture or the API. */
  function photoUrl(orgId, mediaId){
    const id = text(mediaId), org = text(orgId) || text(window.__APP?.userOrgId || window.__APP?.orgId);
    if (!id || !org) return '';
    try { return text(window.PlatformAPI?.media?.imageUrl?.(org, id, 'thumb_640')); } catch (_) { return ''; }
  }
  // A picture that does not load is taken away, leaving the icon or the initials under it.
  document.addEventListener('error', (event) => { const img = event.target; if (img?.matches?.('img[data-crm-tile-img]')) img.remove(); }, true);

  /** One value as a tile shows it, in words (never a key): an option's label, a date, money, a number. */
  function valueText(field, row, ctx){
    const v = row[field.key];
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return '';
    const label = (x) => arr(field.options).find((o) => o.value === text(x))?.label || text(x);
    switch (field.type) {
      case 'money': return money(v, row.currency);
      case 'number': return Number.isFinite(Number(v)) ? Number(v).toLocaleString() : text(v);
      case 'date': return ctx.when ? ctx.when(v) : (Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleDateString() : text(v));
      case 'bool': return v === true || v === 'true' ? (ctx.L || L0)('yes', 'Yes') : (ctx.L || L0)('no', 'No');
      case 'select': case 'multi': return (Array.isArray(v) ? v : [v]).map(label).join(', ');
      case 'user': return text(row[`${field.key}_name`]) || label(v);
      default: return Array.isArray(v) ? v.map(text).join(', ') : text(v);
    }
  }

  /**
   * Tiles: a card per row, under a heading per group when the view is grouped. `ctx` carries the app's helpers:
   * { result, def, collection, orgId, selected (Set), openRow, when(value), fullDate(value), emptyLabel(key), L,
   * widget (no checkboxes) }.
   */
  function tilesHtml(ctx){
    const { result, def, collection } = ctx;
    const L = ctx.L || L0;
    const fields = arr(result?.fields);
    const fieldOf = (k) => fields.find((f) => f.key === k);
    const contact = collection === 'contacts';
    const kind = ctx.kind?.card ? ctx.kind : null, setting = tileSettings(def, collection, kind);
    // A kind the CRM did not know when this was written draws from its card alone.
    const own = kind && !TILE_DEFAULTS[collection], first = (keys, row, but = '') => arr(keys).map((k) => { const f = fieldOf(k); return f ? valueText(f, row, ctx) : text(row[k]); }).find((v) => v && v !== but) || '';
    const colorKey = text(def?.group_by) || (contact ? 'state' : own ? text(kind.group_by) : 'stage_id');
    const colorGroups = new Map(groupsOf(result, colorKey, '').map((g) => [g.value, g]));
    const pills = (k, row) => {
      const field = fieldOf(k); if (!field) return '';
      const raw = row[k]; const values = (Array.isArray(raw) ? raw : [raw]).map((v) => typeof v === 'boolean' ? String(v) : text(v)).filter(Boolean);
      return values.slice(0, 3).map((value) => {
        const opt = arr(field.options).find((o) => o.value === value);
        if (!opt && field.type !== 'multi') return '';
        const color = safeColor(opt?.color);
        return color ? `<span class="crm-pill" style="color:${esc(color)};background:${esc(color)}14"><span class="dot"></span>${esc(opt.label)}</span>` : `<span class="crm-pill">${esc(opt?.label || value)}</span>`;
      }).join('');
    };
    const textLine = (row) => {
      const key = setting.text; if (!key) return '';
      if (key === 'days_in_stage') return row.days_in_stage != null ? `<span><i class="fas fa-hourglass-half" aria-hidden="true"></i>${esc(L('days_in_stage', '{n}d in stage', { n: row.days_in_stage }))}</span>` : '';
      const field = fieldOf(key); if (!field) return '';
      const value = valueText(field, row, ctx); if (!value) return '';
      return `<span${field.type === 'date' && ctx.fullDate ? ` title="${esc(ctx.fullDate(row[key]))}"` : ''}><b>${esc(field.label)}</b>${esc(value)}</span>`;
    };
    const tile = (row) => {
      const colorOf = colorGroups.get(groupValue(row, colorKey))?.color || '#667085';
      const check = ctx.widget || (ctx.kind && !ctx.kind.subject) ? '' : `<input type="checkbox" class="crm-tile-check" data-select="${esc(row.id)}" aria-label="${esc(L('select', 'Select'))}" ${ctx.selected?.has(row.id) ? 'checked' : ''}>`;
      const { line1, line2 } = addressLines(row.address);
      const name = own ? first(kind.card.title, row) || L('untitled', 'Untitled') : contact ? text(row.name) || L('untitled', 'Untitled') : text(row.contact_name) || text(row.title) || line1 || L('untitled', 'Untitled');
      const avatar = setting.image === 'initials' || setting.image === 'photo', person = contact || own;
      const classes = `crm-tile${contact ? ' is-contact' : ''}${avatar ? ' has-avatar' : ''}${ctx.openRow === row.id ? ' crm-row-open' : ''}`;
      const img = (url) => url ? `<img data-crm-tile-img src="${esc(url)}" alt="" loading="lazy" decoding="async">` : '';
      let band;
      if (avatar) band = `<div class="crm-tile-band"><span class="crm-tile-avatar" aria-hidden="true">${/^fa-[a-z0-9-]+$/.test(text(row.avatar_icon)) ? `<i class="fas ${row.avatar_icon}"></i>` : esc(initials(name))}${person ? img(photoUrl(ctx.orgId, row.profile_media_id)) : ''}</span></div>`;
      else if (setting.image === 'cover') band = `<div class="crm-tile-band is-cover"><i class="fas fa-house" aria-hidden="true"></i>${img(photoUrl(ctx.orgId, row.cover_media_id))}</div>`;
      else band = `<div class="crm-tile-band"><i class="fas ${esc(own ? kind.icon : contact ? 'fa-user' : 'fa-house')}" aria-hidden="true"></i></div>`;
      const meta = [];
      let subs;
      if (own) subs = [first(kind.card.sub, row, name)];
      else if (contact) {
        const sub = [row.company, row.phone, row.email].map(text).filter((v) => v && v !== name)[0] || '';
        subs = [sub, text(row.address)];
        if (row.phone && sub !== text(row.phone)) meta.push(`<span><i class="fas fa-phone" aria-hidden="true"></i>${esc(row.phone)}</span>`);
        if (row.email && sub !== text(row.email)) meta.push(`<span><i class="far fa-envelope" aria-hidden="true"></i>${esc(row.email)}</span>`);
        if (row.next_appointment_at && ctx.when) meta.push(`<span title="${esc(ctx.fullDate?.(row.next_appointment_at) || '')}"><i class="far fa-calendar" aria-hidden="true"></i>${esc(ctx.when(row.next_appointment_at))}</span>`);
        if (row.value_won_cents) meta.push(`<span><i class="fas fa-trophy" aria-hidden="true"></i>${esc(money(row.value_won_cents))}</span>`);
      } else {
        subs = [[text(row.title) !== name ? text(row.title) : '', line1 !== name ? line1 : '', line2].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ')];
      }
      const line = textLine(row); if (line) meta.push(line);
      const pillHtml = setting.pills.map((k) => pills(k, row)).join('');
      return `<div class="${classes}" data-row="${esc(row.id)}" tabindex="0" aria-selected="${ctx.selected?.has(row.id) ? 'true' : 'false'}" style="--tile-color:${esc(colorOf)}">${check}${band}<div class="crm-tile-body"><div class="crm-tile-title">${esc(name)}</div>${subs.filter(Boolean).map((s) => `<div class="crm-tile-sub">${esc(s)}</div>`).join('')}${pillHtml ? `<div class="crm-tile-pills">${pillHtml}</div>` : ''}${meta.length ? `<div class="crm-tile-meta">${meta.join('')}</div>` : ''}</div></div>`;
    };
    const rows = arr(result?.rows).slice(0, ctx.limit || Infinity);
    let body = '';
    if (text(def?.group_by) && arr(result?.groups).length) {
      const key = text(def.group_by);
      const groups = groupsOf(result, key, ctx.emptyLabel ? ctx.emptyLabel(key) : L('not_set', 'Not set'));
      for (const g of groups) {
        const inGroup = rows.filter((r) => groupValue(r, key) === g.value);
        const count = ctx.count ? ctx.count(g.value) : inGroup.length;
        if (!inGroup.length && !count) continue;
        body += `<div class="crm-tiles-group" data-tile-group="${esc(g.id)}" style="--tile-color:${esc(g.color)}"><span class="dot"></span>${esc(g.title)}<small>${count.toLocaleString()}</small></div>${inGroup.map(tile).join('')}${ctx.more ? ctx.more(g.value) : ''}`;
      }
    } else body = rows.map(tile).join('') + (ctx.more ? ctx.more('*') : '');
    return `<div class="crm-tiles"${ctx.width ? ` style="--tile-w:${Number(ctx.width)}px"` : ''}>${body}</div>`;
  }

  /**
   * Floats the CRM header over the map (on) or puts it back (off). The map's top inset (--cmap-top on the content) is
   * how much the header covers; it is watched while the map is on. Save floats at the bottom right, not under the
   * header (GP-722). Writes only what changed (frontend-performance.md).
   */
  function floatHeader(host, on){
    if (!host) return;
    const st = host.__crmMapFloat || (host.__crmMapFloat = {});
    if (host.classList.contains('crm-map-on') !== !!on) host.classList.toggle('crm-map-on', !!on);
    const head = host.querySelector('.crm-head'), content = host.querySelector('.crm-content');
    if (!on) {
      st.observer?.disconnect(); st.observer = null; st.top = null;
      content?.style.removeProperty('--cmap-top'); host.style.removeProperty('--crm-taps-top'); st.taps = null;
      return;
    }
    if (!head || !content) return;
    const place = () => {
      if (!host.classList.contains('crm-map-on')) return;
      const taps = host.querySelector('.crm-taps:not([hidden])');
      const box = content.getBoundingClientRect(), headBox = head.getBoundingClientRect(), tapsHeight = taps?.offsetHeight || 0;
      const under = `${Math.round(headBox.bottom - host.getBoundingClientRect().top) + 8}px`;
      const bottom = headBox.bottom - box.top + (tapsHeight ? tapsHeight + 2 : 0);
      if (st.taps !== under) { st.taps = under; host.style.setProperty('--crm-taps-top', under); }
      const value = `${Math.max(0, Math.round(bottom))}px`;
      if (st.top !== value) { st.top = value; content.style.setProperty('--cmap-top', value); }
    };
    if (!st.observer && typeof ResizeObserver === 'function') {
      st.observer = new ResizeObserver(place);
      st.observer.observe(head); st.observer.observe(content);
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
  // ---- The overview's tiles and board widgets (GP-700) -----------------------------------------------------------
  /** The rows a widget shows: the overview's stage focus narrows them, as it does the list widget. */
  function focusedRows(ctx){
    const rows = arr(ctx.result?.rows), focus = ctx.focus;
    return focus ? rows.filter((r) => groupValue(r, focus.field) === text(focus.value)) : rows;
  }
  /** A row a widget was clicked on: its drawer on the CRM's own overview, else (another dashboard) its project. */
  function openFromWidget(ctx, id){
    const view = ctx.view || {};
    const onCrm = !!text(ctx.hostScope?.crm_view) && !text(ctx.options?.view_id);
    if (onCrm || text(view.collection) === 'contacts') { ctx.openDrawer?.(id); return; }
    const row = arr(ctx.result?.rows).find((r) => text(r.id) === text(id));
    if (row) openProject({ id: text(row.project_id || row.id), title: text(row.title), address: text(row.address) });
  }
  const WIDGET_ROWS = 120;
  function mountTilesWidget(host, initial){
    let ctx = initial, last = '';
    host.classList.add('crm-ov-tiles');
    function render(){
      const view = ctx.view || {}, rows = focusedRows(ctx);
      const def = view.definition || {};
      const key = JSON.stringify([view.id, view.collection, def.tiles, def.group_by, ctx.focus, rows.slice(0, WIDGET_ROWS).map((r) => [r.id, r.revision, r.updated_at, r.stage_id, r.state, r.phase, r.cover_media_id, r.profile_media_id, r.name, r.contact_name, r.title])]);
      if (key === last) return; last = key;
      if (!rows.length) { host.innerHTML = `<div class="crm-ov-empty"><p>${esc(ctx.L('nothing_here', 'Nothing here yet'))}</p></div>`; return; }
      // The widget's tiles ignore the view's grouping (a widget is small); the colour still follows it.
      const html = tilesHtml({ result: { ...ctx.result, rows, groups: [] }, def: { ...def, group_by: def.group_by }, collection: text(view.collection), orgId: ctx.orgId, L: ctx.L, widget: true, limit: WIDGET_ROWS });
      const patch = window.PlatformUI?.patchChildren;
      if (patch && host.querySelector(':scope > .crm-tiles')) patch(host, html, { key: (node) => node.dataset?.row ?? (node.classList?.contains('crm-tiles') ? 'tiles' : null) });
      else host.innerHTML = html;
    }
    host.addEventListener('click', (event) => { const tile = event.target.closest('[data-row]'); if (tile && host.contains(tile)) openFromWidget(ctx, tile.dataset.row); });
    host.addEventListener('keydown', (event) => { if (event.key !== 'Enter') return; const tile = event.target.closest?.('[data-row]'); if (tile) openFromWidget(ctx, tile.dataset.row); });
    render();
    return { update(next){ ctx = next; render(); }, destroy(){ host.innerHTML = ''; } };
  }
  function mountBoardWidget(host, initial){
    let ctx = initial, last = '';
    host.classList.add('crm-ov-board');
    function render(){
      const view = ctx.view || {}, collection = text(view.collection), def = view.definition || {};
      const rows = arr(ctx.result?.rows);
      const groupKey = text(def.group_by) || (collection === 'contacts' ? 'state' : 'stage_id');
      const key = JSON.stringify([view.id, collection, groupKey, rows.map((r) => [r.id, r.revision, r.updated_at, r[groupKey], r.name, r.contact_name, r.title, r.address, r.phone])]);
      if (key === last) return; last = key;
      if (!rows.length) { host.innerHTML = `<div class="crm-ov-empty"><p>${esc(ctx.L('nothing_here', 'Nothing here yet'))}</p></div>`; return; }
      const none = ['stage_id', 'scope_template_id'].includes(groupKey) ? term('crm.new_leads', 'New leads') : ctx.L('not_set', 'Not set');
      const groups = groupsOf(ctx.result, groupKey, none);
      const byValue = new Map(groups.map((g) => [g.value, { ...g, rows: [] }]));
      for (const row of rows) {
        const value = groupValue(row, groupKey);
        if (!byValue.has(value)) byValue.set(value, { id: value || '__none', value, title: value || none, color: PALETTE[byValue.size % PALETTE.length], rows: [] });
        byValue.get(value).rows.push(row);
      }
      const card = (r, color) => {
        const title = collection === 'contacts' ? text(r.name) : text(r.contact_name) || text(r.title) || addressLines(r.address).line1;
        const sub = collection === 'contacts' ? text(r.company) || text(r.phone) || text(r.email) : [text(r.title), addressLines(r.address).line1].find((v) => v && v !== title) || '';
        return `<button type="button" class="crm-ovb-card" data-row="${esc(r.id)}" style="--tile-color:${esc(color)}"><b>${esc(title || ctx.L('untitled', 'Untitled'))}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</button>`;
      };
      // A widget is small: with more than six columns (every stage of every pipeline), the empty ones are left out.
      const all = [...byValue.values()].filter((g) => g.rows.length || g.value);
      const cols = all.length > 6 ? all.filter((g) => g.rows.length) : all;
      const html = cols.map((g) => `<section class="crm-ovb-col" data-col="${esc(g.id)}" style="--tile-color:${esc(g.color)}"><div class="crm-ovb-head"><i class="dot"></i><span>${esc(g.title)}</span><small>${g.rows.length.toLocaleString()}</small></div><div class="crm-ovb-cards">${g.rows.slice(0, 50).map((r) => card(r, g.color)).join('')}${g.rows.length > 50 ? `<div class="crm-ovb-more">${esc(ctx.L('ov_more_rows', '{n} more in the list', { n: g.rows.length - 50 }))}</div>` : ''}</div></section>`).join('');
      // Patched (incremental-refresh.md): columns keep their scroll.
      const patch = window.PlatformUI?.patchChildren;
      if (patch && host.querySelector(':scope > .crm-ovb-col')) patch(host, html, { key: (node) => node.dataset?.col ?? node.dataset?.row ?? null });
      else host.innerHTML = html;
    }
    host.addEventListener('click', (event) => { const cardEl = event.target.closest('[data-row]'); if (cardEl && host.contains(cardEl)) openFromWidget(ctx, cardEl.dataset.row); });
    render();
    return { update(next){ ctx = next; render(); }, destroy(){ host.innerHTML = ''; } };
  }
  const TILES_THUMB = `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true">${[10, 58, 106].map((x) => `<rect x="${x}" y="10" width="44" height="64" rx="6" fill="currentColor" opacity=".12"/><rect x="${x}" y="10" width="44" height="26" rx="6" fill="currentColor" opacity=".35"/><rect x="${x + 6}" y="44" width="28" height="5" rx="2.5" fill="currentColor" opacity=".55"/><rect x="${x + 6}" y="56" width="18" height="7" rx="3.5" fill="currentColor" opacity=".3"/>`).join('')}</svg>`;
  const BOARD_THUMB = `<svg viewBox="0 0 160 84" fill="none" aria-hidden="true">${[10, 58, 106].map((x, i) => `<rect x="${x}" y="10" width="44" height="64" rx="6" fill="currentColor" opacity=".1"/><rect x="${x + 5}" y="16" width="22" height="4" rx="2" fill="currentColor" opacity=".55"/>${Array.from({ length: 3 - i % 2 }, (_, k) => `<rect x="${x + 5}" y="${26 + k * 15}" width="34" height="11" rx="3" fill="currentColor" opacity=".3"/>`).join('')}`).join('')}</svg>`;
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
    const count = (ctx) => ctx.L('ov_key_rows', '{n} rows', { n: focusedRows(ctx).length.toLocaleString() });
    overview.registerWidget('tiles', {
      title: T('ov_w_tiles', 'Tiles'), description: T('ov_d_tiles', 'A card per row, with its picture, as the view shows it'), icon: 'fa-grip',
      span: 6, minSpan: 3, thumbnail: () => TILES_THUMB, height: { grow: 1, min: 220 }, key: count,
      styles: [{ id: 'cards', label: T('ov_style_cards', 'Cards') }], defaultStyle: 'cards', mount: mountTilesWidget
    });
    overview.registerWidget('board', {
      title: T('ov_w_board', 'Board'), description: T('ov_d_board', 'The rows in a column per stage'), icon: 'fa-table-columns',
      span: 12, minSpan: 4, thumbnail: () => BOARD_THUMB, height: { grow: 1, min: 220 }, key: (ctx) => ctx.L('ov_key_rows', '{n} rows', { n: arr(ctx.result?.rows).length.toLocaleString() }),
      styles: [{ id: 'columns', label: T('ov_style_columns', 'Columns') }], defaultStyle: 'columns', mount: mountBoardWidget
    });
    return true;
  }
  registerWidget();

  window.FirstMateCrmLayouts = { mapModel, tilesHtml, tileSettings, TILE_IMAGES, floatHeader, registerWidget, openProject, MAP_COLLECTIONS };
})();

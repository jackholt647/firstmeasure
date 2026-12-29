/* public/libraries/data-grid/data-grid.js
 *
 * The shared data grid: rows of records against columns that are data (GP-743). A host hands it columns and rows; it
 * draws a table that always fits the room it has, whatever holds it (a page, a dashboard tile, the assistant):
 *   - columns leave by `priority` as the room shrinks (what they said is still in the row's own detail), and
 *   - below `cardWidth` each row becomes one two-line item: the lead column, a line of details and the main figure.
 * Nothing scrolls sideways unless the host asks for it (`scroll:true`, a calendar-like grid).
 *
 *   const grid = FirstMateDataGrid.create(host, {
 *     label,                             accessible name
 *     columns: [{
 *       id, label, tooltip,
 *       type: 'text' | 'money' | 'number' | 'custom',   money and number are right-aligned with tabular figures
 *       render(row, { card })            HTML of the cell (escape what it says with FirstMateDataGrid.esc)
 *       value(row)                       plain value: sorting, and whether the column has anything to say (`hideEmpty`)
 *       total(rows)                      HTML for the totals row; leave it out for none
 *       width, min                       CSS length of the column; px it needs before the next one is dropped (default 96)
 *       priority                         0 stays longest (default 5); the lead column is never dropped
 *       lead, main                       the row's name; the figure an item keeps on its right in card form
 *       inCard, cardOnly                 also drawn in an item, between the name and the figure; drawn only there
 *       hideEmpty                        no row has a value: the column is not drawn
 *       sortable, align, cls
 *     }],
 *     rows, rowId(row), rowClass(row), rowLabel(row),
 *     groups: [{ id, label, tooltip }], groupOf(row)   sections, in this order; an empty one is not drawn
 *     totalLabel                         what the totals row is called ("Total"), in the lead column unless that has a total
 *     detail(row)                        plain text of the second line in card form
 *     onOpen(row, element, event)        a row opens something (click, Enter)
 *     selected                           id of the open row
 *     sort: { id, dir }, onSort(sort)
 *     presorted                          the rows come in the order of `sort` (the server sorted them): kept as they are
 *     empty: { icon, title, action }     action is HTML
 *     loading                            skeleton rows
 *     cardWidth (default 520), scroll, dense
 *   });
 *   grid.update({ rows, selected, ... })  draws again: only what differs changes (PlatformUI.patchChildren), new rows fade in
 *   grid.options(), grid.visibleColumns(), grid.destroy()
 *
 * Controls inside cells keep their own clicks. See docs/architecture/data-grid.md.
 */
(function(root){
  'use strict';
  if (root.FirstMateDataGrid) return;
  const document = root.document;
  const SCRIPT_SRC = String(document?.currentScript?.src || '');
  const STYLE_REV = '20261229-gp750n';
  const clean = (value) => String(value ?? '').trim();
  const arr = (value) => Array.isArray(value) ? value : [];
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const tip = (text) => (text ? ` data-fm-tooltip="${esc(text)}"` : '');

  function ensureStyles(doc = document){
    if (doc.getElementById('fmdg-styles')) return;
    const link = doc.createElement('link');
    link.id = 'fmdg-styles'; link.rel = 'stylesheet';
    link.href = SCRIPT_SRC ? `${SCRIPT_SRC.replace(/data-grid\.js(\?.*)?$/, 'data-grid.css')}?v=${STYLE_REV}` : `../libraries/data-grid/data-grid.css?v=${STYLE_REV}`;
    doc.head.appendChild(link);
  }

  const numeric = (column) => column.type === 'money' || column.type === 'number';
  const isBlank = (value) => value === null || value === undefined || value === '' || value === 0 || (Array.isArray(value) && !value.length);

  function create(host, initial = {}){
    ensureStyles(host.ownerDocument);
    let options = { ...initial };
    let width = 0, shown = [], card = false, drawnOnce = false, destroyed = false;
    const el = host.ownerDocument.createElement('div');
    el.className = 'fmdg';
    host.appendChild(el);

    /* A figure is never cut: a column of figures is at least as wide as its longest one, its total or its heading, in the page's own font. */
    const figures = new Map(), widths = new Map(), ruler = host.ownerDocument.createElement('canvas').getContext?.('2d') || null;
    /* The heading's letters beside a figure's: 11.5px 600 (data-grid.css) to 700 13px. */
    const HEADING = 0.88;
    let font = '';
    function textWidth(html){
      const words = clean(html).replace(/<[^>]*>/g, '').replace(/&[^;\s]+;/g, ' ').replace(/\d/g, '0'), icons = (String(html ?? '').match(/<i\b/g) || []).length * 18;
      if (!ruler) return words.length * 7.8 + icons;
      if (!widths.has(words)) { ruler.font = font; widths.set(words, ruler.measureText(words).width); }
      return widths.get(words) + icons;
    }
    function measure(){
      figures.clear();
      const rows = arr(options.rows);
      if (!rows.length || options.loading) return;
      // Figures as wide as each other are a little wider than the page's own; the last column ends at the edge.
      const edge = parseFloat(getComputedStyle(el).getPropertyValue('--fmdg-pad')) || 16;
      const own = ruler ? `700 13px ${getComputedStyle(el).fontFamily || 'sans-serif'}` : '';
      if (own !== font) { font = own; widths.clear(); }
      for (const column of arr(options.columns)) {
        if (!column || !numeric(column) || !column.value) continue;
        const largest = rows.reduce((most, row) => (Math.abs(Number(column.value(row)) || 0) > Math.abs(Number(column.value(most)) || 0) ? row : most), rows[0]);
        figures.set(column.id, Math.ceil(Math.max(textWidth(column.render ? column.render(largest, { card:false }) : column.value(largest)), column.total ? textWidth(column.total(rows)) : 0, textWidth(column.label) * HEADING) * 1.06) + 14 + edge);
      }
    }
    const minOf = (column) => Math.max(Number(column.min) || (column.lead ? 150 : 96), figures.get(column.id) || 0);
    /** The room a column takes: a width of its own is what it is drawn with, whatever its least. */
    const roomOf = (column) => Math.max(minOf(column), /px$/.test(clean(column.width)) ? parseFloat(column.width) : 0);
    const rowId = (row) => clean(options.rowId ? options.rowId(row) : row?.id);
    const usable = () => arr(options.columns).filter((column) => column && (!column.hideEmpty || arr(options.rows).some((row) => !isBlank(column.value ? column.value(row) : null))));

    /** The columns that fit: every one, then without the least important, never without the lead. */
    function fit(){
      card = !options.scroll && width > 0 && width < (Number(options.cardWidth) || 520);
      const columns = usable().filter((column) => !column.cardOnly);
      if (options.scroll || !width) return columns;
      let used = columns.reduce((sum, column) => sum + roomOf(column), 0);
      const keep = new Set(columns);
      const order = columns.map((column, index) => ({ column, index })).filter(({ column }) => !column.lead)
        .sort((a, b) => (b.column.priority ?? 5) - (a.column.priority ?? 5) || b.index - a.index);
      for (const { column } of order) {
        if (used <= width) break;
        if (column.main) continue;
        keep.delete(column); used -= roomOf(column);
      }
      return columns.filter((column) => keep.has(column));
    }

    function sorted(){
      const rows = arr(options.rows);
      const sort = options.sort;
      const column = sort?.id ? arr(options.columns).find((entry) => entry.id === sort.id) : null;
      if (!column?.value || options.presorted) return rows;
      const dir = sort.dir === 'desc' ? -1 : 1;
      return [...rows].sort((a, b) => {
        const left = column.value(a), right = column.value(b);
        if (typeof left === 'number' || typeof right === 'number') return ((Number(left) || 0) - (Number(right) || 0)) * dir;
        return clean(left).localeCompare(clean(right), undefined, { numeric:true, sensitivity:'base' }) * dir;
      });
    }

    const alignOf = (column) => column.align || (numeric(column) ? 'end' : '');
    const cellClass = (column) => `fmdg-c${alignOf(column) ? ` ${alignOf(column)}` : ''}${numeric(column) ? ' num' : ''}${column.lead ? ' lead' : ''}${column.main ? ' figure' : ''}${column.cls ? ` ${esc(column.cls)}` : ''}`;
    const cell = (column, row) => (column.render ? column.render(row, { card }) : esc(column.value ? column.value(row) : ''));

    function headHtml(){
      return `<div class="fmdg-r fmdg-head" role="row">${shown.map((column) => {
        const active = options.sort?.id === column.id;
        const label = `<span>${esc(column.label || '')}</span>`;
        const inner = column.sortable && column.value
          ? `<button type="button" class="fmdg-sort" data-dg-sort="${esc(column.id)}"${tip(column.tooltip)}>${label}<i class="fas fa-arrow-${active && options.sort.dir === 'desc' ? 'down' : 'up'}" aria-hidden="true"></i></button>`
          : `<span${tip(column.tooltip)}>${label}</span>`;
        return `<div class="${cellClass(column)}" role="columnheader"${active ? ` aria-sort="${options.sort.dir === 'desc' ? 'descending' : 'ascending'}"` : ''}>${inner}</div>`;
      }).join('')}</div>`;
    }
    function rowHtml(row){
      const id = rowId(row);
      const open = typeof options.onOpen === 'function';
      const selected = clean(options.selected) && clean(options.selected) === id;
      const attrs = `data-dg-row="${esc(id)}" data-key="${esc(id)}"${open ? ' tabindex="0"' : ''}${selected ? ' aria-selected="true"' : ''}${options.rowLabel ? ` aria-label="${esc(options.rowLabel(row))}"` : ''}`;
      const cls = `${open ? ' opens' : ''}${selected ? ' selected' : ''}${options.rowClass ? ` ${esc(options.rowClass(row) || '')}` : ''}`;
      if (card) {
        const lead = usable().find((column) => column.lead) || usable()[0];
        const main = usable().find((column) => column.main);
        const extra = usable().filter((column) => column.inCard);
        const detail = options.detail ? clean(options.detail(row)) : '';
        return `<div class="fmdg-item${cls}" role="row" ${attrs}><div class="fmdg-item-lead" role="cell">${lead ? cell(lead, row) : ''}${detail ? `<small>${esc(detail)}</small>` : ''}</div>${extra.map((column) => `<div class="fmdg-item-extra" role="cell">${cell(column, row)}</div>`).join('')}${main ? `<div class="fmdg-item-main num" role="cell">${cell(main, row)}</div>` : ''}</div>`;
      }
      return `<div class="fmdg-r fmdg-row${cls}" role="row" ${attrs}>${shown.map((column) => `<div class="${cellClass(column)}" role="cell" data-col="${esc(column.id)}">${cell(column, row)}</div>`).join('')}</div>`;
    }
    function totalsHtml(rows){
      if (!rows.length || !shown.some((column) => column.total)) return '';
      const named = options.totalLabel ? `<span class="fmdg-total-name">${esc(options.totalLabel)}</span>` : '';
      if (card) {
        const lead = usable().find((column) => column.lead), main = usable().find((column) => column.main);
        return `<div class="fmdg-item fmdg-total" role="row"><div class="fmdg-item-lead" role="cell">${lead?.total ? lead.total(rows) : named}</div>${main?.total ? `<div class="fmdg-item-main num" role="cell">${main.total(rows)}</div>` : ''}</div>`;
      }
      return `<div class="fmdg-r fmdg-total" role="row">${shown.map((column) => `<div class="${cellClass(column)}" role="cell">${column.total ? column.total(rows) : column.lead ? named : ''}</div>`).join('')}</div>`;
    }
    function bodyHtml(){
      if (options.loading) return Array.from({ length:Number(options.skeleton) || 6 }, (_, i) => `<div class="${card ? 'fmdg-item' : 'fmdg-r fmdg-row'} fmdg-skel" data-key="skel-${i}" aria-hidden="true">${(card ? [{}, {}] : shown).map((column) => `<div class="${cellClass(column)}"><i></i></div>`).join('')}</div>`).join('');
      const rows = sorted();
      if (!rows.length) {
        const empty = options.empty || {};
        return `<div class="fmdg-empty" data-key="empty">${empty.icon ? `<i class="fas ${esc(empty.icon)}" aria-hidden="true"></i>` : ''}<span>${esc(empty.title || '')}</span>${empty.action || ''}</div>`;
      }
      if (!options.groups || !options.groupOf) return rows.map(rowHtml).join('') + totalsHtml(rows);
      return options.groups.map((group) => {
        const list = rows.filter((row) => options.groupOf(row) === group.id);
        if (!list.length) return '';
        return `<div class="fmdg-group" role="row" data-key="group-${esc(group.id)}"><span role="cell"${tip(group.tooltip)}>${esc(group.label)}</span><small>${list.length}</small></div>${list.map(rowHtml).join('')}`;
      }).join('') + totalsHtml(rows);
    }
    function draw(){
      if (destroyed) return;
      shown = fit();
      const template = shown.map((column) => column.width || (column.lead ? `minmax(${minOf(column)}px,2fr)` : numeric(column) ? `minmax(${minOf(column)}px,1fr)` : `minmax(${minOf(column)}px,1.2fr)`)).join(' ');
      el.className = `fmdg${card ? ' card' : ''}${options.scroll ? ' scroll' : ''}${options.dense ? ' dense' : ''}${options.cls ? ` ${options.cls}` : ''}`;
      el.style.setProperty('--fmdg-cols', template);
      const html = `<div class="fmdg-t" role="table" aria-label="${esc(options.label || '')}"${options.loading ? ' aria-busy="true"' : ''}>${card || options.head === false || (!options.loading && !arr(options.rows).length) ? '' : headHtml()}${bodyHtml()}</div>`;
      const patch = root.PlatformUI?.patchChildren;
      if (drawnOnce && patch) patch(el, html, { key:(node) => node.getAttribute?.('data-key') || null, added(node){ if (node.matches?.('[data-dg-row]')) node.classList.add('fmdg-in'); } });
      else el.innerHTML = html;
      drawnOnce = true;
      options.onDraw?.(el, { card, columns:shown.map((column) => column.id) });
    }

    const findRow = (id) => arr(options.rows).find((row) => rowId(row) === id);
    function onClick(event){
      const sort = event.target.closest('[data-dg-sort]');
      if (sort) {
        const id = sort.dataset.dgSort;
        const column = arr(options.columns).find((entry) => entry.id === id);
        const first = column && numeric(column) ? 'desc' : 'asc';
        const next = options.sort?.id === id ? { id, dir:options.sort.dir === 'asc' ? 'desc' : 'asc' } : { id, dir:first };
        options.sort = next; draw(); options.onSort?.(next);
        return;
      }
      const row = event.target.closest('[data-dg-row]');
      if (!row || !el.contains(row) || !options.onOpen) return;
      const control = event.target.closest('button,a,input,select,textarea,label,[data-dg-own]');
      if (control && row.contains(control)) return;
      const record = findRow(row.dataset.dgRow);
      if (record) options.onOpen(record, row, event);
    }
    function onKeydown(event){
      const row = event.target.closest?.('[data-dg-row]');
      if (!row || event.target !== row) return;
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); const record = findRow(row.dataset.dgRow); if (record) options.onOpen?.(record, row, event); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const rows = [...el.querySelectorAll('[data-dg-row]')];
        const next = rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
        if (next) { event.preventDefault(); next.focus(); }
      }
    }
    // Words cut short say the rest when pointed at.
    function onOver(event){
      const at = event.target;
      if (at.scrollWidth <= at.clientWidth || at.closest('[data-fm-tooltip]') || getComputedStyle(at).textOverflow !== 'ellipsis') return;
      at.dataset.fmTooltip = clean(at.textContent);
    }
    el.addEventListener('click', onClick);
    el.addEventListener('pointerover', onOver);
    el.addEventListener('keydown', onKeydown);

    // One read of the width per change of size; it draws again only when the columns that fit are different.
    const signature = () => { const was = [card, shown]; const next = fit().map((column) => column.id).join(','); const cardNext = card; [card, shown] = was; return `${cardNext}|${next}`; };
    let last = '';
    const Observer = host.ownerDocument.defaultView?.ResizeObserver || root.ResizeObserver;
    const observer = Observer ? new Observer((entries) => {
      const next = Math.floor(entries[entries.length - 1].contentRect.width);
      if (!next || next === width) return;
      width = next;
      const now = signature();
      if (now !== last) { last = now; draw(); }
    }) : null;
    width = Math.floor(host.clientWidth);
    measure(); draw(); last = signature();
    observer?.observe(el);
    // Measured before the page's font was there, the figures were measured in another one.
    const fonts = host.ownerDocument.fonts;
    if (fonts && fonts.status !== 'loaded') fonts.ready.then(() => { if (destroyed) return; widths.clear(); measure(); draw(); last = signature(); });

    return {
      el,
      update(next = {}){ options = { ...options, ...next }; if (next.rows || next.columns) measure(); draw(); last = signature(); },
      options:() => options,
      visibleColumns:() => shown.map((column) => column.id),
      isCard:() => card,
      destroy(){ destroyed = true; observer?.disconnect(); el.remove(); }
    };
  }

  root.FirstMateDataGrid = { create, esc, ensureStyles };
})(window);

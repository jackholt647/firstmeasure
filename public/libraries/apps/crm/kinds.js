/**
 * What the Views app draws over every kind of view (docs/architecture/crm.md, "One-tap filters" and "Tile size"; GP-774):
 * the filter button with its menu and what is picked there, and the tile size a person likes. What a kind is comes from the server (crm/kinds,
 * GET …/meta); a kind that draws itself registers with FirstMateViewKinds (libraries/view-kinds/view-kinds.js).
 */
(function(root){
  'use strict';
  if (root.FirstMateCrmKinds) return;
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));

  // ---- One-tap filters ------------------------------------------------------------------------------------------
  const PAST = [['now-1d', 'quick_day', 'Last day'], ['now-7d', 'quick_week', 'Last 7 days'], ['now-30d', 'quick_month', 'Last 30 days'], ['now-90d', 'quick_quarter', 'Last 90 days']];
  const optionsOf = (field, L) => field.type === 'bool' ? [{ value:'true', label:L('yes', 'Yes') }, { value:'false', label:L('no', 'No') }]
    : field.type === 'date' ? PAST.map(([value, key, label]) => ({ value, label:L(key, label) })) : arr(field.options);
  /** The fields a view offers as one-tap filters: its own choice, else its kind's, those that have something to pick. */
  const quickFields = (definition, kind, fields) => arr(definition?.quick ?? kind?.quick).map((key) => arr(fields).find((f) => f.key === key))
    .filter((f) => f && (['bool', 'date'].includes(f.type) || arr(f.options).length > 1));
  /** What was picked, as conditions. */
  function pickRules(picks, fields){
    const rules = [];
    for (const [key, values] of Object.entries(picks || {})) {
      const field = arr(fields).find((f) => f.key === key); if (!field || !arr(values).length) continue;
      if (field.type === 'date') rules.push({ field:key, operator:'after', value:values[0] });
      else if (field.type === 'bool') rules.push({ field:key, operator:'equals', value:values[0] });
      else if (['multi', 'user'].includes(field.type)) rules.push({ match:'any', rules:values.map((value) => ({ field:key, operator:'contains', value })) });
      else rules.push({ field:key, operator:'in', value:values });
    }
    return rules;
  }
  // Colours for the parts of a view that bring none of their own, in order.
  const PALETTE = ['#2563eb', '#f59e0b', '#16a34a', '#7c3aed', '#0891b2', '#dc2626', '#db2777', '#667085'];
  /**
   * What a view's filter button and its menu show: its one-tap filters, the field its things are sorted into (a project's
   * scope: the first quick field whose choices have colours) and the other quick fields; null when there is nothing to choose.
   * spec: { definition, segment, segments (how many each holds), counts (how many each choice of a field holds),
   * fields, kind, picks, L, term }.
   */
  function filterOf(spec){
    const { definition, segment, segments:held, fields, kind, picks, L, term } = spec;
    const field = (key) => arr(fields).find((f) => f.key === key);
    // One marked optional shows only while it holds something (or is the one tapped).
    // One that asks for something this person has none of to choose (Money on Activity without access to money) is left out.
    const choices = (key) => { const own = kind?.paged ? field(key) : null; return own?.type === 'select' ? arr(own.options).map((o) => String(o.value)) : null; };
    const possible = (s) => arr(s.filter?.rules).every((rule) => { const known = ['in', 'equals'].includes(rule.operator) ? choices(rule.field) : null; return !known?.length || [].concat(rule.value ?? []).some((v) => known.includes(String(v))); });
    // Its own colour, else that of the one choice its filter names (Completed), else one by its place.
    const colour = (s, at) => { const rules = arr(s.filter?.rules), value = rules.length === 1 ? [].concat(rules[0].value ?? []) : []; return s.color || (value.length === 1 && arr(field(rules[0].field)?.options).find((o) => String(o.value) === String(value[0]))?.color) || PALETTE[at % PALETTE.length]; };
    const parts = arr(definition?.segments).map((s, at) => ({ id:s.id, name:s.name, optional:s.optional, filter:s.filter, color:colour(s, at) })).filter((s) => (!s.optional || s.id === segment || Number(held?.[s.id]) > 0) && possible(s));
    const quick = quickFields(definition, kind, fields), lead = quick.find((f) => f.type === 'select' && arr(f.options).some((o) => o.color)) || null, rest = quick.filter((f) => f !== lead);
    if (!parts.length && !quick.length) return null;
    const label = (f) => term(f.term, f.label), values = (f) => arr(picks?.[f.key]).map((v) => optionsOf(f, L).find((o) => String(o.value) === v) || { value:v, label:v });
    const part = parts.find((s) => s.id === segment) || null, led = lead ? values(lead) : [];
    // What is chosen, in words: the coloured choice, the part of the view, then how many more.
    const named = [...led.map((o) => o.label), ...(part ? [part.name] : [])], others = rest.flatMap(values), shown = named.length ? named.slice(0, 2) : others.slice(0, 1).map((o) => o.label);
    return { parts, lead, rest, part, led, label, values, words:shown.join(' · '), more:named.length + others.length - shown.length, on:named.length + others.length > 0, color:led[0]?.color || part?.color || '' };
  }
  const number = (value) => Number.isFinite(value) ? `<span class="crm-tap-n">${value.toLocaleString()}</span>` : '';
  const dot = (color) => `<span class="crm-tap-dot"${color ? ` style="background:${esc(color)}"` : ''} aria-hidden="true"></span>`;
  /** The one filter button in a header: a colour and what is chosen. '' when a view has nothing to choose. */
  function filterButtonHtml(spec, open = false){
    const now = filterOf(spec), { L } = spec; if (!now) return '';
    const words = now.words || L('all', 'All');
    return `<button type="button" class="crm-btn crm-filter${now.on ? ' is-on' : ''}" data-filter aria-haspopup="menu" aria-expanded="${open}" aria-label="${esc(`${L('ov_filters', 'Filters')}: ${words}`)}" title="${esc(L('ov_filters', 'Filters'))}">${dot(now.color)}<span class="crm-filter-name">${esc(words)}</span>${now.more > 0 ? `<b>+${now.more}</b>` : ''}<i class="fas fa-chevron-down" aria-hidden="true"></i></button>`;
  }
  /**
   * The menu under it: everything, the coloured choices with how many each holds (those with nothing fold away), the parts
   * of the view, then each other field, folded. `open` is the set of folds that are open ('unused', a field's key).
   */
  function filterMenuHtml(spec, open){
    const now = filterOf(spec), { L, segments:held, picks } = spec; if (!now) return '';
    const counts = now.lead && spec.counts?.[now.lead.key];
    const row = (attrs, on, name, color, count) => `<button type="button" class="crm-pop-item crm-tap-option" role="menuitemradio" aria-checked="${on}" ${attrs}>${dot(color)}<span class="crm-vp-label">${esc(name)}</span>${number(count)}<i class="fas fa-check" aria-hidden="true"></i></button>`;
    const fold = (id, name, value, inner) => `<div class="crm-filter-fold" data-key="f:${esc(id)}"><button type="button" class="crm-pop-item crm-filter-more" data-filter-fold="${esc(id)}" aria-expanded="${open.has(id)}"><span class="crm-vp-label">${esc(name)}</span>${value ? `<span class="crm-pop-hint">${esc(value)}</span>` : ''}<i class="fas fa-chevron-down" aria-hidden="true"></i></button><div class="crm-ev-fold${open.has(id) ? ' is-open' : ''}"><div>${inner}</div></div></div>`;
    const group = (id, name, inner) => inner ? `<div class="crm-filter-group" role="group" aria-label="${esc(name)}" data-key="g:${esc(id)}">${inner}</div>` : '';
    const chosen = (o) => now.led.some((v) => String(v.value) === String(o.value)), count = (o) => counts ? Number(counts[o.value]) || 0 : NaN;
    const all = now.lead ? [...arr(now.lead.options)].sort((a, b) => counts ? count(b) - count(a) : 0) : [], used = all.filter((o) => !counts || count(o) || chosen(o)), unused = all.filter((o) => !used.includes(o));
    const option = (o) => row(`data-filter-lead="${esc(o.value)}" data-key="o:${esc(o.value)}"`, chosen(o), o.label, o.color, count(o));
    const whole = held?.[''] ?? spec.total;
    return `${row('data-filter-all data-key="all"', !now.on, L('all', 'All'), '', now.on && (now.led.length || Object.keys(picks || {}).length) ? NaN : whole)}
      ${group('lead', now.lead ? now.label(now.lead) : '', used.map(option).join('') + (unused.length ? fold('unused', L('filter_unused', 'Unused'), String(unused.length), unused.map(option).join('')) : ''))}
      ${group('parts', L('quick_views', 'One-tap filters'), now.parts.map((s) => row(`data-filter-part="${esc(s.id)}" data-key="s:${esc(s.id)}"`, s === now.part, s.name, s.color, held?.[s.id])).join(''))}
      ${group('rest', L('ov_filters', 'Filters'), now.rest.map((f) => { const on = now.values(f); return fold(f.key, now.label(f), on.length > 1 ? `${on[0].label} +${on.length - 1}` : on[0]?.label || '', open.has(f.key) ? pickHtml(f, picks, spec) : ''); }).join(''))}`;
  }
  /**
   * Runs an open filter menu. host: { spec() as above, segment(id), picks(next), close() }. Choosing a part or a coloured
   * choice is one answer and closes it; the folded fields take several. Returns { draw() } for when the numbers arrive.
   */
  function filterMenu(el, host){
    const open = new Set(filterOf(host.spec())?.rest.filter((f) => arr(host.spec().picks?.[f.key]).length).map((f) => f.key) || []);
    el.classList.add('crm-filter-menu');
    let find = '';
    const narrow = () => el.querySelectorAll('[data-tap-search]').forEach((input) => { const q = text(input.value).toLowerCase(); input.parentElement.querySelectorAll('[data-tap-value]').forEach((b) => { b.hidden = !!q && !b.textContent.toLowerCase().includes(q); }); });
    const draw = () => {
      const html = filterMenuHtml(host.spec(), open); if (html === find) return; find = html;
      if (el.childElementCount && root.PlatformUI?.patchChildren) root.PlatformUI.patchChildren(el, html, { key:(node) => node.dataset?.key ?? node.dataset?.tapValue ?? null }); else el.innerHTML = html;
      narrow();
    };
    draw();
    el.addEventListener('input', (event) => { if (event.target.matches('[data-tap-search]')) narrow(); });
    el.addEventListener('click', (event) => {
      const b = event.target.closest('button'); if (!b) return;
      const d = b.dataset, spec = host.spec(), now = filterOf(spec); if (!now) return;
      if (d.filterFold !== undefined) {
        // Its choices are drawn before it opens and stay while it closes, so both ways move.
        const was = open.has(d.filterFold), body = b.nextElementSibling;
        if (!was) { open.add(d.filterFold); const f = now.rest.find((one) => one.key === d.filterFold); if (f) body.firstElementChild.innerHTML = pickHtml(f, spec.picks, spec); void body.offsetHeight; }
        else open.delete(d.filterFold);
        b.setAttribute('aria-expanded', String(!was)); body.classList.toggle('is-open', !was);
        if (!was) setTimeout(() => body.isConnected && body.scrollIntoView({ block:'nearest', behavior:'smooth' }), 220);
        return;
      }
      if (d.filterAll !== undefined) { host.close(); host.clear(); return; }
      if (d.filterPart !== undefined) { host.close(); host.segment(d.filterPart === text(spec.segment) ? '' : d.filterPart); return; }
      if (d.filterLead !== undefined) { const next = { ...(spec.picks || {}) }, on = now.led.length === 1 && String(now.led[0].value) === d.filterLead; if (on) delete next[now.lead.key]; else next[now.lead.key] = [d.filterLead]; host.close(); host.picks(next); return; }
      if (d.tapValue !== undefined) { const f = now.rest.find((one) => one.key === b.closest('[data-key^="f:"]')?.dataset.key.slice(2)); if (f) { host.picks(togglePick(spec.picks, f, d.tapValue)); draw(); } }
    });
    return { draw };
  }
  /** The choices of one field: a tick each and a search over many. */
  function pickHtml(field, picks, { L, term, counts }){
    const values = new Set(arr(picks?.[field.key])), options = optionsOf(field, L), single = ['date', 'bool'].includes(field.type), name = esc(term(field.term, field.label)), own = counts?.[field.key];
    return `${options.length > 9 ? `<input type="search" data-tap-search placeholder="${name}" aria-label="${name}">` : ''}<div class="crm-options" role="group" aria-label="${name}">${options.map((o) => `<button type="button" class="crm-pop-item crm-tap-option" role="${single ? 'menuitemradio' : 'menuitemcheckbox'}" aria-checked="${values.has(String(o.value))}" data-tap-value="${esc(o.value)}">${o.color ? dot(o.color) : ''}<span class="crm-vp-label">${esc(o.label)}</span>${number(own?.[o.value])}<i class="fas fa-check" aria-hidden="true"></i></button>`).join('')}</div>`;
  }
  /** What the picks are after a value is tapped. */
  function togglePick(picks, field, value){
    const now = arr(picks?.[field.key]), on = now.includes(value), single = ['date', 'bool'].includes(field.type);
    const next = on ? now.filter((v) => v !== value) : single ? [value] : [...now, value], out = { ...(picks || {}) };
    if (next.length) out[field.key] = next; else delete out[field.key];
    return out;
  }

  // ---- Tile size ------------------------------------------------------------------------------------------------
  // How big a person likes tiles in a view is theirs: kept on this device, never a change to save.
  // The slider and its steps are view-kinds.js's, the one pictures have.
  const shared = () => root.FirstMateViewKinds;
  const sizeKey = (viewId) => `fm:crm:tile-size:${text(viewId) || 'new'}`;
  function tileSize(viewId, definition){
    let own = 0; try { own = Number(localStorage.getItem(sizeKey(viewId))); } catch { /* private window */ }
    return own >= 1 && own <= 5 ? own : shared()?.sizeOf(definition) || 3;
  }
  const setTileSize = (viewId, size) => { try { localStorage.setItem(sizeKey(viewId), String(size)); } catch { /* private window */ } };
  const tileWidth = (size) => shared()?.TILE_WIDTH[size] || 240;

  root.FirstMateCrmKinds = { quickFields, pickRules, togglePick, filterOf, filterButtonHtml, filterMenu, tileSize, setTileSize, tileWidth };
})(typeof window === 'object' ? window : globalThis);

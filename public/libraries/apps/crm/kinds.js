/**
 * What the Views app draws over every kind of view (docs/architecture/crm.md, "One-tap filters" and "Tile size"; GP-774):
 * the chips and what they pick, and the tile size a person likes. What a kind is comes from the server (crm/kinds,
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
  /** The row of chips, '' when the view has none. */
  function tapsHtml({ definition, segment, counts, fields, kind, picks, L, term }){
    // One marked optional shows only while it holds something (or is the one tapped).
    // One that asks for something this person has none of to choose (Money on Activity without access to money) is left out.
    const choices = (key) => { const field = kind?.paged ? arr(fields).find((f) => f.key === key) : null; return field?.type === 'select' ? arr(field.options).map((o) => String(o.value)) : null; };
    const possible = (s) => arr(s.filter?.rules).every((rule) => { const known = ['in', 'equals'].includes(rule.operator) ? choices(rule.field) : null; return !known?.length || [].concat(rule.value ?? []).some((v) => known.includes(String(v))); });
    const segments = arr(definition?.segments).filter((s) => (!s.optional || s.id === segment || Number(counts?.[s.id]) > 0) && possible(s)), quick = quickFields(definition, kind, fields);
    if (!segments.length && !quick.length) return '';
    const count = (id) => counts && Number.isFinite(counts[id]) ? `<span class="crm-tap-n">${Number(counts[id]).toLocaleString()}</span>` : '';
    const chip = (id, name, icon) => `<button type="button" class="crm-tap" data-segment="${esc(id)}" aria-pressed="${id === segment}">${icon ? `<i class="fas ${esc(icon)}" aria-hidden="true"></i>` : ''}<span>${esc(name)}</span>${count(id)}</button>`;
    const pick = (field) => {
      const values = arr(picks?.[field.key]), named = values.map((v) => optionsOf(field, L).find((o) => String(o.value) === v)?.label || v), label = term(field.term, field.label);
      return `<button type="button" class="crm-tap is-pick" data-quick="${esc(field.key)}" aria-haspopup="menu" aria-pressed="${values.length > 0}" aria-label="${esc(values.length ? `${label}: ${named.join(', ')}` : label)}"><span>${esc(values.length ? named[0] : label)}</span>${values.length > 1 ? `<span class="crm-tap-n">+${values.length - 1}</span>` : ''}<i class="fas fa-chevron-down" aria-hidden="true"></i></button>`;
    };
    return `${segments.length ? `<div class="crm-tap-set" role="group" aria-label="${esc(L('quick_views', 'One-tap filters'))}">${chip('', L('all', 'All'))}${segments.map((s) => chip(s.id, s.name, s.icon)).join('')}</div>` : ''}${quick.length ? `<div class="crm-tap-set" role="group" aria-label="${esc(L('ov_filters', 'Filters'))}">${quick.map(pick).join('')}</div>` : ''}`;
  }
  /** The choices of one field: a tick each, a search over many, and a way back to everything. */
  function pickHtml(field, picks, { L, term }){
    const values = new Set(arr(picks?.[field.key])), options = optionsOf(field, L), single = ['date', 'bool'].includes(field.type);
    return `${options.length > 9 ? `<input type="search" data-tap-search placeholder="${esc(term(field.term, field.label))}" aria-label="${esc(term(field.term, field.label))}">` : ''}
      <div class="crm-options" role="group" aria-label="${esc(term(field.term, field.label))}">${options.map((o) => `<button type="button" class="crm-pop-item crm-tap-option" role="${single ? 'menuitemradio' : 'menuitemcheckbox'}" aria-checked="${values.has(String(o.value))}" data-tap-value="${esc(o.value)}">${o.color ? `<span class="crm-tap-dot" style="background:${esc(o.color)}"></span>` : ''}<span class="crm-vp-label">${esc(o.label)}</span><i class="fas fa-check" aria-hidden="true"></i></button>`).join('')}</div>`;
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

  root.FirstMateCrmKinds = { quickFields, pickRules, togglePick, tapsHtml, pickHtml, tileSize, setTileSize, tileWidth };
})(typeof window === 'object' ? window : globalThis);

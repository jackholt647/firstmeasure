/* public/libraries/apps/finance/fields.js
 *
 * The fields every money form is made of (GP-760, GP-761): amount, words, date, one choice of a few, a project, a
 * contact, a vendor, files, rows to tick. Loaded before a form or a money-out panel opens.
 *
 *   const sheet = core.fields.sheet(host, {
 *     html:'<div data-f="amount"></div><div class="fms-row"><div data-f="date"></div><div data-f="method"></div></div>',
 *     fields:{ amount:core.fields.amount({ label, cents }), date:core.fields.date({ label, value }), … },
 *     onChange(name, value){}                 a person changed it (never `set`)
 *   });
 *   sheet.get(name), sheet.set(name, value), sheet.values(), sheet.dirty(), sheet.clean(), sheet.focus(name)
 *   sheet.error(name, text)                   under its field; gone when the field is changed
 *   sheet.check({ amount:'Enter the amount' }) true, or says each and goes to the first
 *   sheet.fail(error, { vendor:/vendor/ })    what the server refused: under the field its code names, else over the button
 *   sheet.field(name)                         the field itself (a picker's `ask()`, files' `add(files)`)
 *
 * A field that is folded away (.fms-fold + .fms-folded in the html) opens when it has something wrong.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, arr, num, esc, ui } = core;
  let made = 0;

  // ---- The sheet -------------------------------------------------------------------------------------------

  function sheet(host, { html = '', fields = {}, onChange = null } = {}){
    if (html) host.innerHTML = html;
    const known = new Map();
    let touched = false;
    const slotOf = (name) => known.get(name)?.slot;
    function error(name, text = ''){
      const slot = slotOf(name);
      if (!slot) return;
      slot.classList.toggle('bad', !!text);
      let line = slot.querySelector(':scope > em');
      if (!text) { line?.remove(); slot.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid'); return; }
      if (!line) { line = document.createElement('em'); line.setAttribute('role', 'alert'); slot.appendChild(line); }
      line.textContent = text;
      slot.querySelector('input,textarea,select')?.setAttribute('aria-invalid', 'true');
      const folded = slot.closest('.fms-folded:not(.open)');
      if (folded) fold(folded.previousElementSibling, true);
    }
    function fold(button, open){ button.setAttribute('aria-expanded', String(open)); button.nextElementSibling.classList.toggle('open', open); }
    /** What is wrong with the whole of it. */
    function problem(text = ''){
      let line = host.querySelector(':scope > .fmo-problem');
      if (core.sayInForm(host, text)) text = '';
      if (!text) { line?.remove(); return; }
      if (!line) { line = document.createElement('div'); line.className = 'fmf-warn fmo-problem fms-enter'; line.setAttribute('role', 'alert'); host.appendChild(line); }
      line.innerHTML = `${ui.icon('fa-triangle-exclamation')}<span>${esc(text)}</span>`;
      line.scrollIntoView({ block:'nearest', behavior:'smooth' });
    }
    for (const [name, make] of Object.entries(fields)) {
      const slot = host.querySelector(`[data-f="${name}"]`);
      if (!slot) continue;
      slot.classList.add('fms-field');
      const entry = { slot, field:null };
      known.set(name, entry);
      entry.field = make(slot, () => { touched = true; error(name); problem(); onChange?.(name, entry.field.get()); });
    }
    // A sheet inside another one's (what comes under a chosen project) hears the press first: it folds once.
    const onClick = (event) => { const button = event.target.closest('[data-fold]'); if (!button || event.fmoFolded) return; event.fmoFolded = true; fold(button, button.getAttribute('aria-expanded') !== 'true'); };
    host.addEventListener('click', onClick);
    // What the form was opened with (the assistant's `values`) goes in by the field's own name, once.
    const given = host.closest('.fmf-form')?.fmfGiven || {};
    for (const [name, value] of Object.entries(given)) if (known.has(name)) { known.get(name).field.set(value); delete given[name]; }
    const self = {
      field:(name) => known.get(name)?.field || null,
      get:(name) => known.get(name)?.field.get(),
      set(name, value){ known.get(name)?.field.set(value); error(name); },
      values:() => Object.fromEntries([...known].map(([name, { field }]) => [name, field.get()])),
      /** Goes to a field; one with something wrong comes clear of the button under the form. */
      focus(name){ const entry = known.get(name); entry?.field.focus?.({ preventScroll:true }); if (entry?.slot.classList.contains('bad')) requestAnimationFrame(() => entry.slot.scrollIntoView({ block:'center', behavior:'smooth' })); },
      error, problem,
      fail(reason, places = {}){
        const code = clean(obj(reason).code || obj(obj(reason).data).code || obj(obj(reason).data).error), text = clean(obj(reason).message) || t('not_saved', 'That could not be saved');
        const name = Object.keys(places).find((field) => known.has(field) && places[field].test(code));
        if (name) { error(name, text); self.focus(name); } else problem(text);
      },
      dirty:() => touched, clean(){ touched = false; },
      check(needed){
        const missing = Object.entries(needed).filter(([name, text]) => { const value = self.get(name), empty = !text ? false : value === null || value === undefined || value === '' || value === 0 || (typeof value === 'object' && !Array.isArray(value) && !clean(value.id) && !clean(value.name)) || (Array.isArray(value) && !value.length); error(name, empty ? text : ''); return empty; });
        if (missing.length) self.focus(missing[0][0]);
        return !missing.length;
      },
      destroy(){ host.removeEventListener('click', onClick); for (const { field } of known.values()) field.destroy?.(); }
    };
    return self;
  }

  /** A part of a form that is folded away until it is wanted. */
  const folded = (label, html, open = false) => `<div><button type="button" class="fms-fold" data-fold aria-expanded="${open}"><i class="fas fa-chevron-right" aria-hidden="true"></i><span>${esc(label)}</span></button><div class="fms-folded${open ? ' open' : ''}"><div><div class="fmo-more">${html}</div></div></div></div>`;

  // ---- One value -------------------------------------------------------------------------------------------

  const draw = (slot, label, inner) => { const id = `fmo-f${made += 1}`; slot.innerHTML = `${label ? `<span id="${id}">${esc(label)}</span>` : ''}${inner(label ? `aria-labelledby="${id}"` : '')}`; };

  /** Words: `type` text | email | tel | time; `lines` for a note. */
  const text = ({ label, value = '', type = 'text', lines = 0, placeholder = '', max = 300, autocomplete = 'off', locked = '' } = {}) => (slot, tell) => {
    draw(slot, label, (attrs) => (lines ? `<textarea class="fms-input" rows="${lines}" maxlength="${max}" placeholder="${esc(placeholder)}" ${attrs}></textarea>` : `<input class="fms-input" type="${esc(type)}" maxlength="${max}" placeholder="${esc(placeholder)}" autocomplete="${esc(autocomplete)}" ${attrs}>`));
    const input = slot.querySelector('.fms-input');
    input.value = clean(value);
    lock(slot, input, locked);
    input.addEventListener('input', tell);
    // A picker (time) sets the value and says `change`.
    if (type === 'time') input.addEventListener('change', tell);
    return { get:() => clean(input.value), set(next){ input.value = clean(next); }, focus:() => input.focus(), input };
  };
  const note = (options = {}) => text({ label:t('memo', 'Note'), lines:2, max:4000, ...options });
  const email = (options = {}) => text({ label:t('email', 'Email'), type:'email', autocomplete:'email', max:320, ...options });
  function lock(slot, input, why){ if (!why) return; input.disabled = true; slot.dataset.fmTooltip = why; slot.classList.add('fmo-locked'); }

  /** A day, YYYY-MM-DD; the portal's own date picker opens on it. `past`: something that happened, so today at the latest. */
  const date = ({ label = t('col_date', 'Date'), value = '', past = false } = {}) => (slot, tell) => {
    draw(slot, label, (attrs) => `<input class="fms-input" type="date"${past ? ` max="${esc(core.today())}"` : ''} ${attrs}>`);
    const input = slot.querySelector('input');
    input.value = clean(value).slice(0, 10);
    input.addEventListener('change', tell);
    return { get:() => input.value, set(next){ input.value = clean(next).slice(0, 10); }, focus:() => input.focus(), input };
  };

  const symbolOf = (currency) => { try { return new Intl.NumberFormat(core.locale(), { style:'currency', currency:clean(currency) || 'USD', currencyDisplay:'narrowSymbol' }).formatToParts(0).find((part) => part.type === 'currency').value; } catch (_) { return clean(currency); } };
  const typed = (cents) => (cents === null || cents === undefined ? '' : new Intl.NumberFormat(core.locale(), { minimumFractionDigits:2, maximumFractionDigits:2 }).format(num(cents) / 100));
  /** Money in cents, null while there is none. The amount a form is about is `big`. */
  const amount = ({ label = t('col_amount', 'Amount'), cents = null, currency = 'USD', big = true, locked = '' } = {}) => (slot, tell) => {
    draw(slot, big ? '' : label, (attrs) => `<div class="${big ? 'fms-amount' : 'fmo-amount'}"><span aria-hidden="true">${esc(symbolOf(currency))}</span><input ${big ? '' : 'class="fms-input"'} type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" ${attrs || `aria-label="${esc(label)}"`}></div>`);
    const input = slot.querySelector('input');
    input.value = typed(cents);
    lock(slot, input, locked);
    input.addEventListener('input', tell);
    // Typed over, not added to; and it says what was understood once it is left.
    input.addEventListener('focus', () => { const { value } = input; input.select(); requestAnimationFrame(() => { if (document.activeElement === input && input.value === value) input.select(); }); });
    input.addEventListener('blur', () => { const read = core.centsOf(input.value); if (read !== null) input.value = typed(read); });
    return { get:() => core.centsOf(input.value), set(next){ input.value = typed(next); }, focus:() => input.focus(), input };
  };

  /** One of a few, all in sight: [{ value, label, icon }]. */
  const choice = ({ label, value = '', options = [] } = {}) => (slot, tell) => {
    let now = clean(value);
    draw(slot, label, (attrs) => `<div class="fmo-chips" role="radiogroup" ${attrs}>${options.map((one) => `<button type="button" class="fms-chip" role="radio" data-value="${esc(one.value)}">${ui.icon(one.icon)}<span>${esc(one.label)}</span></button>`).join('')}</div>`);
    const chips = [...slot.querySelectorAll('[data-value]')];
    const show = () => { const at = Math.max(0, chips.findIndex((chip) => chip.dataset.value === now)); chips.forEach((chip, index) => { chip.setAttribute('aria-checked', String(chip.dataset.value === now)); chip.tabIndex = index === at ? 0 : -1; }); };
    const pick = (chip) => { now = chip.dataset.value; show(); tell(); };
    slot.addEventListener('click', (event) => { const chip = event.target.closest('[data-value]'); if (chip) pick(chip); });
    slot.addEventListener('keydown', (event) => { const step = { ArrowRight:1, ArrowDown:1, ArrowLeft:-1, ArrowUp:-1 }[event.key], at = chips.indexOf(event.target); if (!step || at < 0) return; event.preventDefault(); const next = chips[(at + step + chips.length) % chips.length]; next.focus(); pick(next); });
    show();
    return { get:() => now, set(next){ now = clean(next); show(); }, focus:() => chips.find((chip) => chip.tabIndex === 0)?.focus() };
  };
  /** How money moved. */
  const METHODS = ['check', 'card', 'ach', 'cash', 'other'];
  const method = ({ label = t('col_method', 'Method'), value = '', only = METHODS } = {}) => choice({ label, value, options:only.map((id) => ({ value:id, label:core.methodWord(id) })) });

  /** One of many, in a list that opens. */
  const select = ({ label, value = '', options = [], placeholder } = {}) => (slot, tell) => {
    draw(slot, label, () => ui.select({ label, value, options, placeholder }));
    const input = slot.querySelector('select');
    input.classList.add('fms-input');
    input.addEventListener('change', tell);
    return { get:() => input.value, set(next){ input.value = clean(next); }, focus:() => input.focus(), input };
  };

  // ---- Found by typing -------------------------------------------------------------------------------------
  /*
   * picker({ label, value:{ id, name, under }, search(words) -> Promise<[{ id, name, under, amount }]>, icon,
   *          free, none, locked }): typing finds, arrows and Enter or a press choose. `free` keeps words nobody was found
   * for as { id:'', name } (a new vendor); otherwise leaving it puts back what was chosen. `none` adds a first row that
   * chooses nothing, on purpose: the value says so with `nothing`.
   */
  /** Whether a row shows the words typed. */
  const shows = (one, words) => { const said = `${clean(one.name)} ${clean(one.under)}`.toLowerCase(); return clean(words).toLowerCase().split(/\s+/).every((word) => said.includes(word)); };
  const NOTHING = Object.freeze({ id:'', name:'', under:'' });
  const picker = ({ label, value = null, search, placeholder = '', icon = 'fa-magnifying-glass', free = false, none = '', locked = '' } = {}) => (slot, tell) => {
    const id = `fmo-l${made += 1}`;
    let now = { ...NOTHING, ...obj(value) }, found = [], at = -1, asked = 0, timer = 0, open = false, words = null, waiting = false, entered = false;
    draw(slot, label, (attrs) => `<div class="fmo-pick"><i class="fas ${esc(icon)}" aria-hidden="true"></i><input class="fms-input" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}" autocomplete="off" spellcheck="false" maxlength="200" placeholder="${esc(placeholder)}" ${attrs || `aria-label="${esc(placeholder)}"`}><div class="fmo-list" id="${id}" role="listbox" aria-label="${esc(label || placeholder)}"></div></div>`);
    const input = slot.querySelector('input'), list = slot.querySelector('.fmo-list');
    const showValue = () => { input.value = clean(now.name); };
    showValue();
    lock(slot, input, locked);
    const rows = () => [...(none && !clean(words) ? [{ ...NOTHING, name:none, nothing:true }] : []), ...found, ...(free && clean(words) && !found.some((one) => clean(one.name).toLowerCase() === clean(words).toLowerCase()) ? [{ id:'', name:clean(words), fresh:true }] : [])];
    function paint(state = ''){
      const all = rows();
      at = Math.min(at, all.length - 1);
      list.innerHTML = all.map((one, index) => `<div role="option" id="${id}-${index}" class="fmo-option${index === at ? ' at' : ''}" data-at="${index}" aria-selected="${!!one.id && one.id === now.id}"><span><b>${one.fresh ? `${ui.icon('fa-plus')} ` : ''}${esc(one.fresh ? t('add_named', 'Add {name}', { name:one.name }) : one.name)}</b>${one.under ? `<small>${esc(one.under)}</small>` : ''}</span>${one.amount ? `<b class="fms-num">${esc(one.amount)}</b>` : ''}</div>`).join('')
        || `<div class="fmo-none">${esc(state === 'wait' ? t('looking', 'Looking') : state || t('nothing_found', 'Nothing found'))}</div>`;
      input.setAttribute('aria-activedescendant', at >= 0 ? `${id}-${at}` : '');
      if (open) list.querySelector('.at')?.scrollIntoView({ block:'nearest' });
    }
    function show(value){
      if (open === value) return;
      open = value;
      list.classList.toggle('open', open); input.setAttribute('aria-expanded', String(open));
      if (open) requestAnimationFrame(() => { if (open) list.scrollIntoView({ block:'nearest', behavior:'smooth' }); });
    }
    async function ask(){
      const turn = asked += 1;
      // What was found the last time is there at once, and is put right when the answer comes.
      if (!found.length && !clean(words)) found = arr(search.last?.());
      paint(found.length ? '' : 'wait');
      show(true);
      let failed = '';
      const answer = await Promise.resolve().then(() => search(clean(words))).catch((error) => { failed = clean(error?.message) || t('search_failed', 'The search did not work'); return []; });
      if (turn !== asked) return;
      // Rows that show the words, when there are any: the rest matched something nobody sees here.
      const seen = clean(words) ? arr(answer).filter((one) => shows(one, words)) : [];
      found = seen.length ? seen : arr(answer); at = clean(words) && found.length ? (none && !clean(words) ? 1 : 0) : -1;
      paint(failed);
      waiting = false;
      if (entered) { entered = false; if (rows()[at]) choose(rows()[at]); }
    }
    function choose(one){
      clearTimeout(timer); asked += 1; words = null; waiting = entered = false;
      now = one.nothing ? { ...NOTHING, name:one.name, nothing:true } : { ...one, fresh:undefined };
      showValue(); show(false); tell();
    }
    /** Left without choosing: words nobody was found for are kept (`free`) or what was chosen comes back. */
    function settle(){
      clearTimeout(timer); asked += 1; waiting = entered = false; show(false);
      if (words === null) return;
      const said = clean(words); words = null;
      if (!said) { if (now.id || now.name) { now = { ...NOTHING }; tell(); } }
      else { const same = found.find((one) => clean(one.name).toLowerCase() === said.toLowerCase()); if (same) { if (same.id !== now.id) { now = same; tell(); } } else if (free && said !== now.name) { now = { ...NOTHING, name:said }; tell(); } }
      showValue();
    }
    input.addEventListener('input', () => { words = input.value; waiting = true; entered = false; if (open) { found = found.filter((one) => shows(one, words)); at = -1; paint(found.length ? '' : 'wait'); } clearTimeout(timer); timer = setTimeout(ask, 160); if (free) tell(); });
    input.addEventListener('focus', () => { input.select(); });
    input.addEventListener('click', () => { if (!open && !input.disabled) { found = []; void ask(); } });
    input.addEventListener('blur', settle);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!open) { void ask(); return; }
        const count = rows().length; if (!count) return;
        at = (at + (event.key === 'ArrowDown' ? 1 : -1) + count) % count; paint();
      } else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && (open || waiting)) {
        event.preventDefault();
        // Faster than the search: the best answer is chosen when it comes. New words (`free`) are kept as typed.
        if (waiting && !free) { entered = true; clearTimeout(timer); void ask(); return; }
        const one = waiting ? null : rows()[at]; if (one) choose(one); else settle();
      }
      else if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); words = null; asked += 1; showValue(); show(false); }
    });
    // Before the field loses its focus, so what is pressed is chosen and not lost.
    list.addEventListener('pointerdown', (event) => event.preventDefault());
    list.addEventListener('mousedown', (event) => event.preventDefault());
    list.addEventListener('click', (event) => { const row = event.target.closest('[data-at]'); if (row) choose(rows()[num(row.dataset.at)]); });
    return {
      // While it is typed in, the words are the answer already: a form sent with Enter has them.
      get:() => (words !== null && free ? { ...NOTHING, name:clean(words) } : now),
      set(next){ now = { ...NOTHING, ...(free && typeof next === 'string' ? { name:clean(next) } : obj(next)) }; words = null; showValue(); },
      focus:() => input.focus(), ask, input, destroy(){ clearTimeout(timer); asked += 1; }
    };
  };

  const platform = () => window.PlatformAPI;
  /** The first rows of a search, kept for the next field that asks. */
  const firsts = new Map();
  const kept = (kind, ctx, find) => { const key = `${kind}|${ctx.orgId}`; return Object.assign(async (words) => { const rows = await find(words); if (!words) firsts.set(key, rows); return rows; }, { last:() => firsts.get(key) }); };
  const SEARCHES = {
    project:(ctx) => kept('project', ctx, async (words) => arr(obj(await platform().search.projectsAndContacts(ctx.orgId, { ...(words ? { query:words } : {}), types:'projects', limit:8 })).results).map((one) => ({ id:clean(one.id), name:clean(one.title), under:[clean(one.customer), clean(one.subtitle)].filter((words) => words && !clean(one.title).includes(words)).join(' \u00b7 ') }))),
    contact:(ctx) => kept('contact', ctx, async (words) => arr(obj(await platform().search.projectsAndContacts(ctx.orgId, { ...(words ? { query:words } : {}), types:'contacts', limit:8 })).results).map((one) => ({ id:clean(one.id), name:clean(one.title), under:clean(one.subtitle) }))),
    vendor:(ctx) => kept('vendor', ctx, async (words) => arr(obj(await window.PaymentsAPI.request(`/organizations/${encodeURIComponent(ctx.orgId)}/vendors${words ? `?q=${encodeURIComponent(words)}` : ''}`)).vendors).slice(0, 8).map((one) => ({ id:clean(one.id), name:clean(one.name), under:clean(one.email) }))),
    person:(ctx) => { let people = null; return async (words) => { people = people || arr(obj(await platform().users.list(ctx.orgId)).users).map((one) => ({ id:clean(one.id), name:clean(one.name) || clean(one.email), under:clean(one.name) ? clean(one.email) : '' })).filter((one) => one.id && one.name); return people.filter((one) => `${one.name} ${one.under}`.toLowerCase().includes(words.toLowerCase())).slice(0, 8); }; }
  };
  /** Every project but the one a record is on already: where it can be moved to. */
  function otherProject(ctx, record){
    const now = clean(obj(obj(record).project).id), all = SEARCHES.project(ctx), other = (rows) => arr(rows).filter((one) => one.id !== now);
    return Object.assign(async (words) => other(await all(words)), { last:() => other(all.last?.()) });
  }
  /** A project from the record or the server, as a picker holds it. */
  const projectValue = (project) => ({ id:clean(obj(project).id), name:clean(obj(project).title) || clean(obj(project).name), under:clean(obj(project).address) });
  const project = (ctx, options = {}) => picker({ label:t('col_project', 'Project'), icon:'fa-house', search:SEARCHES.project(ctx), ...options });
  const contact = (ctx, options = {}) => picker({ label:t('col_who', 'Customer'), icon:'fa-user', search:SEARCHES.contact(ctx), ...options });
  const vendor = (ctx, options = {}) => picker({ label:t('col_who_out', 'Vendor'), icon:'fa-store', free:true, search:SEARCHES.vendor(ctx), ...options });
  const person = (ctx, options = {}) => picker({ label:t('person', 'Person'), icon:'fa-user', search:SEARCHES.person(ctx), ...options });

  /** An amount among others in a row (an item, a payment of a schedule): a box, read with `core.centsOf`. */
  const moneyBox = (attrs, cents, currency = 'USD') => `<div class="fmo-amount"><span aria-hidden="true">${esc(symbolOf(currency))}</span><input class="fms-input fms-num" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${num(cents) ? esc(typed(cents)) : ''}" data-money ${attrs}></div>`;
  // Such a box says what was understood once it is left, as an amount by itself does.
  document.addEventListener('focusout', ({ target }) => { if (!target.matches?.('[data-money]')) return; const read = core.centsOf(target.value); if (read !== null) target.value = typed(read); });
  /** The same search at a button: resolves with what was chosen, or null. `none` offers no choice as one. */
  function pick(anchor, { search, label, none = '' }){
    return new Promise((resolve) => {
      const box = document.createElement('div');
      box.className = 'fms-in-panel fmo-pop';
      box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', label);
      box.innerHTML = '<div data-f="one"></div>';
      let answer = null;
      const all = sheet(box, { fields:{ one:picker({ label, search, none }) }, onChange(_name, value){ answer = value; layer.close('select'); } });
      // Filled first: where it opens depends on how tall it is.
      const layer = core.kit().layer(anchor, box, { align:'end', onClose(){ all.destroy(); resolve(answer); } });
      all.focus('one'); void all.field('one').ask();
    });
  }

  // ---- Files -----------------------------------------------------------------------------------------------

  const TAKES = 'image/*,application/pdf';
  const fits = (file) => /^image\/|^application\/pdf$/.test(file.type) || /\.(pdf|jpe?g|png|heic|heif|webp|gif)$/i.test(file.name);
  /** Files dropped on `area` or pasted while it is on the page. Returns the way to stop. */
  function receive(area, take){
    let depth = 0;
    const has = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
    const over = (on) => area.classList.toggle('fmo-over', on);
    const enter = (event) => { if (!has(event)) return; event.preventDefault(); depth += 1; over(true); };
    const move = (event) => { if (has(event)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } };
    const leave = (event) => { if (has(event)) { depth = Math.max(0, depth - 1); if (!depth) over(false); } };
    const drop = (event) => { if (!has(event)) return; event.preventDefault(); event.stopPropagation(); depth = 0; over(false); send(event.dataTransfer.files); };
    const paste = (event) => { const files = [...(event.clipboardData?.files || [])]; if (files.length && (area.contains(event.target) || event.target === document.body)) { event.preventDefault(); send(files); } };
    const send = (files) => { const good = [...files].filter(fits); if (good.length < files.length) core.toast(t('file_kind', 'Pictures and PDF only'), '', false); if (good.length) take(good); };
    area.addEventListener('dragenter', enter); area.addEventListener('dragover', move); area.addEventListener('dragleave', leave); area.addEventListener('drop', drop); document.addEventListener('paste', paste);
    return () => { area.removeEventListener('dragenter', enter); area.removeEventListener('dragover', move); area.removeEventListener('dragleave', leave); area.removeEventListener('drop', drop); document.removeEventListener('paste', paste); };
  }
  /** The browser's own file window; on a phone it offers the camera as well. */
  function choose({ many = true } = {}){
    return new Promise((resolve) => {
      const input = document.createElement('input');
      Object.assign(input, { type:'file', accept:TAKES, multiple:many, hidden:true });
      input.addEventListener('change', () => { resolve([...input.files].filter(fits)); input.remove(); });
      input.addEventListener('cancel', () => { resolve([]); input.remove(); });
      document.body.appendChild(input);
      input.click();
    });
  }

  /*
   * Files a form sends with it: a button, dropping them anywhere on the panel, pasting. What was picked shows as tiles
   * that can be taken off. The value is [{ key, file, state, … }]; sending them is the form's.
   */
  const files = ({ label = t('files', 'Files'), add = t('add_file', 'Add file'), area = null, max = 10 } = {}) => (slot, tell) => {
    let kept = [];
    draw(slot, label, (attrs) => `<div class="fmf-files fmo-files" ${attrs}></div>`);
    const row = slot.querySelector('.fmo-files');
    function paint(){
      ui.patch(row, `${kept.map((one) => `<span class="fmo-tile" data-key="${esc(one.key)}"${core.tip(one.file.name)}>${one.url ? `<img src="${esc(one.url)}" alt="${esc(one.file.name)}">` : ui.icon('fa-file-pdf')}${one.state === 'reading' ? '<i class="fmo-wait" aria-hidden="true"></i>' : ''}<button type="button" data-off="${esc(one.key)}" aria-label="${esc(t('remove_named', 'Remove {name}', { name:one.file.name }))}">${ui.icon('fa-xmark')}</button></span>`).join('')}
        ${kept.length < max ? `<button type="button" class="fmo-tile fmo-add" data-key="add" data-add aria-label="${esc(add)}"${kept.length ? core.tip(add) : ''}>${ui.icon('fa-paperclip')}${kept.length ? '' : `<span>${esc(add)}</span>`}</button>` : ''}`);
    }
    function take(list){
      const more = [...list].slice(0, max - kept.length).map((file) => ({ key:`file${made += 1}`, file, url:/^image\/(?!hei)/.test(file.type) ? URL.createObjectURL(file) : '', state:'' }));
      if (!more.length) return;
      kept = [...kept, ...more]; paint(); tell();
    }
    const drop = (one) => { if (one.url) URL.revokeObjectURL(one.url); };
    slot.addEventListener('click', (event) => {
      const off = event.target.closest('[data-off]');
      if (off) { kept.filter((one) => one.key === off.dataset.off).forEach(drop); kept = kept.filter((one) => one.key !== off.dataset.off); paint(); tell(); return; }
      if (event.target.closest('[data-add]')) void choose().then(take);
    });
    paint();
    const stop = receive(area || slot, take);
    return {
      get:() => kept, set(){}, add:take, focus:() => row.querySelector('[data-add]')?.focus(),
      /** Says what is happening with one ('reading'). */
      mark(key, state){ const one = kept.find((entry) => entry.key === key); if (one) { one.state = state; paint(); } },
      destroy(){ stop(); kept.forEach(drop); }
    };
  };

  /** Rows to tick: [{ id, title, under, amount, on, off (cannot be ticked, why) }]. The value is the ticked ids. */
  const ticks = ({ label = '', rows = [] } = {}) => (slot, tell) => {
    let list = arr(rows).map((one) => ({ ...one }));
    draw(slot, label, (attrs) => `<div class="fmo-ticks" role="group" ${attrs}></div>`);
    const host = slot.querySelector('.fmo-ticks');
    const paint = () => ui.patch(host, list.map((one) => `<label class="fmo-tick" data-key="${esc(one.id)}"${core.tip(one.off)}><input type="checkbox" data-tick="${esc(one.id)}"${one.on ? ' checked' : ''}${one.off ? ' disabled' : ''}><span><b>${esc(one.title)}</b>${one.under ? `<small>${esc(one.under)}</small>` : ''}</span>${one.amount ? `<b class="fms-num">${esc(one.amount)}</b>` : ''}</label>`).join(''));
    host.addEventListener('change', (event) => { const one = list.find((entry) => entry.id === event.target.dataset.tick); if (one) { one.on = event.target.checked; tell(); } });
    paint();
    return { get:() => list.filter((one) => one.on && !one.off).map((one) => one.id), set(next){ list = arr(next).map((one) => ({ ...one })); paint(); }, focus:() => host.querySelector('input:not(:disabled)')?.focus() };
  };

  /** One write, once: the same id is sent again when the first try failed on the way. */
  const requestId = () => (window.crypto?.randomUUID ? crypto.randomUUID() : `r${Date.now()}${Math.random().toString(16).slice(2)}`);

  core.fields = { sheet, folded, text, note, email, date, amount, choice, method, select, picker, project, contact, vendor, person, projectValue, otherProject, SEARCHES, pick, files, ticks, receive, choose, requestId, moneyBox, typed };
})();

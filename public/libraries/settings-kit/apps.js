/* public/libraries/settings-kit/apps.js
 *
 * Where each app's settings pages are (docs/architecture/settings.md): the gear of the app and the main Settings both open
 * them from here, and nothing of them is loaded until one of the two does.
 *   await FirstMateAppSettings.load('feed')            what the app made with FirstMateSettingsKit.create
 *   await FirstMateAppSettings.open('feed', 'posts')   the window behind the gear, at a page
 */
(function(root){
  'use strict';
  if (root.FirstMateAppSettings) return;
  // id -> the files of its pages, in the order they run, and the global they make.
  const APPS = {
    feed:['FirstMateTeamSettings', ['/libraries/channels-api/channels-api.js', '/libraries/apps/settings/feed.js']],
    channels:['FirstMateChannelsSettings', ['/libraries/apps/settings/channels.js']],
    contacts:['FirstMateContactsSettings', ['/libraries/apps/settings/contacts.js']],
    documents:['FirstMateDocumentsSettings', ['/libraries/apps/settings/documents.js']],
    equipment:['FirstMateEquipmentSettings', ['/libraries/apps/settings/equipment.js']],
    reports:['FirstMateReportsSettings', ['/libraries/apps/settings/reports.js']],
    checklists:['FirstMateChecklistsSettings', ['/libraries/apps/checklists/settings.js']],
    canvassing:['FirstMateCanvassingSettings', ['/libraries/apps/canvassing/settings.js']],
    configuration:['FirstMateConfigurationSettings', ['/libraries/apps/settings/configuration.js']],
    pricebook:['FirstMatePricebookSettings', ['/libraries/apps/settings/pricebook.js']],
    stats:['FirstMateStatsSettings', ['/libraries/apps/stats/settings.js']]
  };
  const STYLES = '/libraries/settings-kit/apps.css?v=20261231-gp750b';
  const loads = new Map();
  function load(id){
    const [name, files] = APPS[id] || [];
    if (!name) return Promise.reject(new Error(`No settings: ${id}`));
    if (!loads.has(id)) {
      const runtime = root.FirstMateEmbeddableApps;
      loads.set(id, runtime.ensureFiles(['/libraries/settings-kit/kit.js']).then(() => Promise.all([root.FirstMateSettingsKit.styled(), styled()]))
        .then(async () => { if (!root[name]) for (const file of files) await runtime.ensureFiles([file]); return root[name]; })
        .catch((error) => { loads.delete(id); throw error; }));
    }
    return loads.get(id);
  }
  // ---- What the pages below all use ----------------------------------------------------------------------------------------
  /** Their words, in the language namespace app-settings. */
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('app-settings', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const term = (key, english) => root.PlatformTerminology?.get?.(key, english) || root.Portal?.terminology?.get?.(key, english) || english;
  const may = (permission) => { try { return root.Portal?.util?.mayUse?.(permission) !== false; } catch (_) { return true; } };
  /** One press is one change, however often it is sent: an action that writes refuses a call without its key. */
  const once = (action) => ({ idempotencyKey:`${action}:${root.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}` });
  /** A published action, as the person: what the assistant uses to change the same thing. */
  const save = (ctx, action, value) => root.PlatformAPI.publication.invoke(ctx.org, action, { scope:'organization', organizationId:ctx.org, ...(ctx.branch ? { branchId:ctx.branch } : {}) }, value, once(action)).then((result) => result?.value ?? result?.result ?? result);
  /** The last row of a list: a name typed, and Enter or Add puts it in. onAdd(view, run) gives run(name). */
  const adder = (label, { max = 80, before = '' } = {}) => { const { esc } = root.FirstMateSettingsKit; return `<form class="fmst-block fmst-inline" data-adder style="display:flex"><span class="fmst-input" style="flex:1">${before ? `<i>${esc(before)}</i>` : ''}<input type="text" maxlength="${max}" autocomplete="off" placeholder="${esc(label)}" aria-label="${esc(label)}"></span><button type="submit" class="fmst-btn">${esc(t('add', 'Add'))}</button></form>`; };
  let typing = false, moved = -1;
  function onAdd(view, run){
    // The page was drawn again with what was just added: the next one can be typed at once.
    if (typing) { typing = false; view.querySelector('[data-adder] input')?.focus({ preventScroll:true }); }
    view.addEventListener('submit', (event) => {
      const form = event.target.closest('[data-adder]');
      if (!form) return;
      event.preventDefault();
      const field = form.querySelector('input'), name = String(field.value).trim();
      if (!name) { field.focus(); return; }
      field.value = ''; typing = true; setTimeout(() => { typing = false; }, 4000);
      void run(name, form);
    });
  }
  /** One of a few pictures or colours; a [data-path] input beside it takes any other. choices: [[value, html, name]] */
  const swatches = (path, choices, label) => `<span class="fmas-swatches" role="radiogroup" aria-label="${root.FirstMateSettingsKit.esc(label)}" data-seg="${path}">${choices.map(([value, inner, name]) => `<button type="button" role="radio" data-value="${root.FirstMateSettingsKit.esc(value)}" aria-label="${root.FirstMateSettingsKit.esc(name || value)}">${inner}</button>`).join('')}</span>`;
  const grip = () => `<button type="button" class="fmas-grip" data-grip aria-label="${root.FirstMateSettingsKit.esc(t('move', 'Move up or down'))}"><i class="fas fa-grip-vertical" aria-hidden="true"></i></button>`;
  /** Rows in an order: dragged by their [data-grip], or the arrow keys on it. put(from, to) saves it and draws the page again. */
  function sortable(list, put){
    const rows = () => [...list.children].filter((one) => one.querySelector('[data-grip]')), at = (event) => { const hit = event.target.closest?.('[data-grip]'); return hit ? rows().findIndex((one) => one.contains(hit)) : -1; };
    if (moved >= 0) { rows()[moved]?.querySelector('[data-grip]').focus({ preventScroll:true }); moved = -1; }
    list.addEventListener('keydown', (event) => {
      const from = at(event), to = from + (event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0);
      if (from < 0 || to === from) return;
      event.preventDefault();
      if (to >= 0 && to < rows().length) { moved = to; put(from, to); }
    });
    list.addEventListener('pointerdown', (event) => {
      const from = at(event), all = rows();
      if (from < 0 || event.button || all.length < 2) return;
      event.preventDefault();
      const row = all[from], handle = event.target.closest('[data-grip]'), view = list.closest('.fmst-view'), boxes = all.map((one) => one.getBoundingClientRect()), start = event.clientY + view.scrollTop, edge = view.getBoundingClientRect();
      let y = event.clientY, to = from, frame = 0;
      handle.setPointerCapture(event.pointerId); row.classList.add('is-held'); list.classList.add('is-sorting');
      const step = () => {
        if (y < edge.top + 48) view.scrollTop -= 8; else if (y > edge.bottom - 48) view.scrollTop += 8;
        const by = y + view.scrollTop - start, middle = boxes[from].top + boxes[from].height / 2 + by;
        row.style.translate = `0 ${Math.round(by)}px`;
        const next = boxes.reduce((place, box, index) => index < from && middle < box.top + box.height / 2 ? Math.min(place, index) : index > from && middle > box.top + box.height / 2 ? Math.max(place, index) : place, from);
        if (next !== to) { to = next; all.forEach((one, index) => { if (index !== from) one.style.translate = index > from && index <= to ? `0 ${-boxes[from].height}px` : index < from && index >= to ? `0 ${boxes[from].height}px` : ''; }); }
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
      const move = (one) => { y = one.clientY; };
      const done = (one) => {
        cancelAnimationFrame(frame);
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', done); handle.removeEventListener('pointercancel', done);
        list.classList.remove('is-sorting'); row.classList.remove('is-held');
        if (one.type === 'pointerup' && to !== from) put(from, to); else all.forEach((each) => { each.style.translate = ''; });
      };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', done); handle.addEventListener('pointercancel', done);
    });
  }
  const shift = (list, from, to) => { const next = list.slice(), [one] = next.splice(from, 1); next.splice(to, 0, one); return next; };
  const open = (id, page = '', options = {}) => load(id).then((app) => app.open(page, options));
  /** The styles of the helpers above, for settings that have a file of their own. */
  const styled = () => Promise.resolve(root.FirstMateEmbeddableApps?.stylesheet?.(STYLES, { id:'settings-apps-css' }));
  root.FirstMateAppSettings = { load, open, styled, t, term, may, once, save, adder, onAdd, swatches, grip, sortable, shift };
})(window);

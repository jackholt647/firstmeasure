/* public/libraries/list-actions/list-actions.js
 * List actions (docs/architecture/list-actions.md): the one button, dropdown and bulk bar that do something to a set
 * of leads, projects or contacts. Actions and menus are data read from the server (config library kind `list_action`,
 * an organization's own actions, and menus resolved stage -> pipeline -> surface -> platform default with the slots
 * resolver). What an action does is a handler another library registers; a missing handler shows as unavailable.
 * This library writes nothing itself: handlers go through the existing writers.
 */
(function(root){
  'use strict';
  if (root.FirstMateListActions) return;
  const SCRIPT_SRC = document.currentScript?.src || '';
  const SURFACES = ['crm.stage', 'crm.view', 'crm.selection', 'projects.stage', 'projects.selection'];
  const MENU_GROUPS = [{ id: 'menu' }, { id: 'more' }];

  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = root.PlatformLanguage?.text?.('list-actions', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  /** A label that is plain text, a language ref `{ key: "<catalog>.<key>", fallback }` or a terminology ref `{ term, fallback }`. */
  function labelText(label){
    if (label && typeof label === 'object') {
      if (text(label.term)) return root.PlatformTerminology?.get?.(label.term, label.fallback) || text(label.fallback);
      const [catalog, ...rest] = text(label.key).split('.');
      return (rest.length && root.PlatformLanguage?.text?.(catalog, rest.join('.'), label.fallback)) || text(label.fallback);
    }
    return text(label);
  }
  const uid = () => (root.crypto?.randomUUID ? root.crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
  const currentOrg = () => text(root.__APP?.userOrgId || root.__APP?.orgId);
  const icon = (name) => /^fa-[a-z0-9-]{1,40}$/.test(text(name)) ? text(name) : 'fa-bolt';

  // ---- Handlers -----------------------------------------------------------------
  const handlers = new Map();
  /**
   * `fn({ action, subjects, scope, orgId, anchor, context, ui })`. Registered under an action id ("text"), under the
   * name an action's `run.handler` gives, or under "flow" for every `run.kind: "flow"` action. Return `false` when
   * nothing was done (the person cancelled), so the surface does not read its rows again.
   */
  function registerHandler(id, fn){
    const key = text(id);
    if (!key || typeof fn !== 'function') return () => {};
    handlers.set(key, fn);
    redrawOpen();
    return () => { if (handlers.get(key) === fn) handlers.delete(key); };
  }
  function handlerFor(action){
    const run = obj(action?.run);
    if (handlers.has(text(action?.id))) return handlers.get(text(action.id));
    if (run.kind === 'handler') return handlers.get(text(run.handler)) || null;
    if (run.kind === 'flow') return handlers.get('flow') || null;
    if (run.kind === 'published_action') return runPublishedAction;
    if (run.kind === 'coming_soon') return comingSoon;
    return null;
  }

  // ---- Readiness: is what an action needs set up (a text line, email) ----------------
  // `fn({ action, orgId, count? })` resolves `{ ready: boolean, experience? }`. Registered by the library that owns the action
  // (messaging.js for text). The server already marks an action whose feature is off (`unavailable: "setup"`); this
  // is for what only the browser can tell (no line this person may text from). Answers are kept for half a minute.
  const readiness = new Map(), readyAnswers = new Map();
  function registerReadiness(id, fn){
    const key = text(id);
    if (!key || typeof fn !== 'function') return () => {};
    readiness.set(key, fn); readyAnswers.clear();
    return () => { if (readiness.get(key) === fn) readiness.delete(key); };
  }
  /** What an action needs set up first: `{ experience }`, or null when it is ready (or nobody can tell). */
  async function setupNeeded(action, orgId, count){
    const declared = text(obj(action?.setup).experience);
    if (action?.unavailable === 'setup') return { experience: declared };
    const check = readiness.get(text(action?.id));
    if (!check) return null;
    // A run on a known number of subjects asks with that number (one text opens the ordinary conversation).
    if (Number.isFinite(count)) {
      const answer = obj(await Promise.resolve(check({ action, orgId, count })).catch(() => null));
      return answer.ready === false ? { experience: text(answer.experience) || declared } : null;
    }
    const key = `${text(orgId)}|${action.id}`, cached = readyAnswers.get(key);
    if (cached && Date.now() - cached.at < 30000) return cached.need;
    const answer = obj(await Promise.resolve(check({ action, orgId })).catch(() => null));
    const need = answer.ready === false ? { experience: text(answer.experience) || declared } : null;
    readyAnswers.set(key, { at: Date.now(), need });
    return need;
  }
  /**
   * Plays the setup an action needs (a guided experience, opened fast), then reads the catalog again. Resolves true
   * when the action is ready to run afterwards.
   */
  async function setUp(action, orgId, need){
    const guides = root.FirstMateGuides || (() => { try { return root.top?.FirstMateGuides; } catch { return null; } })();
    const experience = text(need?.experience);
    if (!experience || typeof guides?.play !== 'function') { toast(L('setup_ask', 'Someone who manages company settings needs to set this up first.'), false); return false; }
    let outcome = null;
    try { outcome = obj(await guides.play(experience, { replay: true, fast: true })); } catch { outcome = { status: 'failed' }; }
    if (outcome.status === 'unavailable') { toast(L('setup_ask', 'Someone who manages company settings needs to set this up first.'), false); return false; }
    readyAnswers.clear();
    await load(orgId, { force: true });
    const now = (await load(orgId)).actions.find((a) => a.id === action.id);
    return !!now && !(await setupNeeded(now, orgId));
  }

  // ---- The catalog (actions and menus), read once per organization ------------------
  const catalogs = new Map();
  function load(orgId = currentOrg(), options = {}){
    const key = text(orgId);
    if (!key) return Promise.resolve(emptyCatalog());
    if (options.force) catalogs.delete(key);
    watch(key);
    if (!catalogs.has(key)) {
      const read = Promise.resolve(root.PlatformAPI?.listActions?.get?.(key))
        .then((result) => normalizeCatalog(result), () => { catalogs.delete(key); return emptyCatalog(); });
      catalogs.set(key, read);
    }
    return catalogs.get(key);
  }
  const emptyCatalog = () => ({ version: '', actions: [], menus: {}, actions_revision: 0, can_edit: false });
  function normalizeCatalog(result){
    const value = obj(result);
    return { version: text(value.version), actions: arr(value.actions).filter((a) => text(a?.id)), menus: obj(value.menus), actions_revision: Number(value.actions_revision) || 0, can_edit: value.can_edit === true };
  }
  /** Tests and surfaces with their own data hand a catalog in instead of reading the route. */
  function setCatalog(orgId, catalog){ catalogs.set(text(orgId), Promise.resolve(normalizeCatalog(catalog))); redrawOpen(); }

  /** The key a menu layer is stored under: the surface, a pipeline on it, or one stage of that pipeline. */
  function menuKey(surface, templateId, stageId){
    return [text(surface), ...(text(templateId) ? ['p', text(templateId), ...(text(stageId) ? ['s', text(stageId)] : [])] : [])].join('|');
  }
  /**
   * The menu of a surface for a scope: the platform default (every action that names the surface), then the
   * organization's layers for the surface, the pipeline and the stage, applied in that order by the slots resolver
   * (so the most specific wins). Returns the actions shown first (`main`) and those behind More (`more`).
   */
  function resolveMenu(catalog, surface, scope = {}, options = {}){
    const byId = new Map(catalog.actions.map((a) => [a.id, a]));
    const defaults = catalog.actions.filter((a) => obj(a.surfaces)[surface]).map((a) => {
      const place = obj(a.surfaces[surface]);
      return { id: a.id, kind: 'button', group: place.more ? 'more' : 'menu', priority: Number.isFinite(place.priority) ? place.priority : 500 };
    });
    const templateId = text(scope.template_id), stageId = text(scope.stage_id);
    const layers = [catalog.menus[menuKey(surface)], templateId ? catalog.menus[menuKey(surface, templateId)] : null, templateId && stageId ? catalog.menus[menuKey(surface, templateId, stageId)] : null];
    const resolved = root.FirstMateSlotResolve.resolveSlot({ slot: { id: `list_actions.${surface}`, groups: MENU_GROUPS }, defaults, library: layers[0], overlay: layers[1], draft: layers[2], includeHidden: options.includeHidden === true });
    const types = arr(options.subjectTypes).length ? arr(options.subjectTypes) : null;
    const items = resolved.items.map((item) => ({ item, action: byId.get(item.id) })).filter(({ action }) => action && (!types || arr(action.subjects).some((s) => types.includes(s))));
    return {
      main: items.filter(({ item }) => item.group !== 'more' && item.hidden !== true).map(({ action }) => action),
      more: items.filter(({ item }) => item.group === 'more' && item.hidden !== true).map(({ action }) => action),
      hidden: items.filter(({ item }) => item.hidden === true).map(({ action }) => action)
    };
  }
  async function menu(surface, scope, options = {}){ return resolveMenu(await load(options.orgId), surface, scope, options); }

  /** Why an action cannot be run here, or '' when it can. */
  function unavailable(action, count){
    if (action.unavailable && action.unavailable !== 'setup') return action.unavailable === 'permission' ? L('no_permission', 'You do not have permission to do this.') : L('not_available', 'Not available yet');
    if (!handlerFor(action)) return L('not_available', 'Not available yet');
    const range = obj(action.count);
    if (Number.isFinite(count)) {
      if (Number.isFinite(range.min) && count < range.min) return range.min === range.max ? L('needs_exactly', 'Select exactly {n}', { n: range.min }) : L('needs_at_least', 'Select at least {n}', { n: range.min });
      if (Number.isFinite(range.max) && count > range.max) return range.min === range.max ? L('needs_exactly', 'Select exactly {n}', { n: range.max }) : L('needs_at_most', 'Select at most {n}', { n: range.max });
    }
    return '';
  }

  // ---- Small UI the handlers share ---------------------------------------------------
  let pop = null;
  function ensureStyles(){
    if (document.querySelector('link[data-list-actions-css]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.setAttribute('data-list-actions-css', '');
    link.href = SCRIPT_SRC ? SCRIPT_SRC.replace(/list-actions\.js(\?.*)?$/, (m, q) => `list-actions.css${q || ''}`) : '../libraries/list-actions/list-actions.css';
    document.head.appendChild(link);
  }
  /**
   * A popover hung from `anchor` (fixed, kept on the page); one at a time. Returns its body, the element a caller draws
   * into. Every popover but a menu has a close X in its top-right corner (`close: false` leaves it out), outside the
   * body so a redraw keeps it; it closes like Escape does, so `onClose` runs.
   */
  function popover(anchor, html, options = {}){
    closePopover();
    ensureStyles();
    const el = document.createElement('div');
    el.className = `fla-pop ${text(options.className)}`.trim(); el.setAttribute('role', options.role || 'dialog');
    if (options.label) el.setAttribute('aria-label', options.label);
    const body = document.createElement('div');
    body.className = 'fla-pop-body'; body.innerHTML = html;
    el.appendChild(body);
    if (options.close ?? el.getAttribute('role') !== 'menu') {
      el.classList.add('fla-closable');
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'fla-pop-x'; x.setAttribute('data-fla-close', '');
      x.title = L('close', 'Close'); x.setAttribute('aria-label', x.title);
      x.innerHTML = '<i class="fas fa-xmark" aria-hidden="true"></i>';
      x.addEventListener('click', () => { if (pop?.el !== el) return; const anchor = pop.anchor; closePopover(); anchor?.focus?.({ preventScroll: true }); });
      el.appendChild(x);
    }
    document.body.appendChild(el);
    const width = Math.min(options.width || 280, root.innerWidth - 16);
    el.style.width = `${width}px`;
    const place = () => {
      const a = anchor?.isConnected ? anchor.getBoundingClientRect() : pop?.rect || { left: 8, right: 8 + width, top: 8, bottom: 8 };
      if (pop && anchor?.isConnected) pop.rect = a;
      let left = options.alignRight ? a.right - width : a.left;
      left = Math.max(8, Math.min(left, root.innerWidth - width - 8));
      const tall = el.offsetHeight, below = a.bottom + 6, above = a.top - tall - 6;
      el.style.left = `${left}px`;
      el.style.top = `${below + tall <= root.innerHeight - 8 ? below : above >= 8 ? above : Math.max(8, root.innerHeight - tall - 8)}px`;
    };
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    pop = { el, body, anchor, resize, place, rect: anchor?.getBoundingClientRect?.(), onClose: options.onClose, redraw: options.redraw };
    place();
    resize?.observe(el);
    anchor?.setAttribute?.('aria-expanded', 'true');
    setTimeout(() => { if (pop?.el === el) (body.querySelector('[autofocus], input, select, textarea, button:not(:disabled)') || el).focus?.({ preventScroll: true }); }, 0);
    return body;
  }
  function closePopover(){
    if (!pop) return false;
    const closing = pop; pop = null;
    closing.resize?.disconnect(); closing.el.remove();
    closing.anchor?.setAttribute?.('aria-expanded', 'false');
    closing.onClose?.();
    return true;
  }
  function redrawOpen(){ pop?.redraw?.(); }
  document.addEventListener('mousedown', (event) => { if (pop && !pop.el.contains(event.target) && !pop.anchor?.contains?.(event.target)) closePopover(); }, true);
  document.addEventListener('keydown', (event) => {
    if (!pop) return;
    if (event.key === 'Escape') { const anchor = pop.anchor; event.preventDefault(); event.stopPropagation(); closePopover(); anchor?.focus?.({ preventScroll: true }); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = [...pop.el.querySelectorAll('.fla-item:not(:disabled)')];
    if (!items.length || !pop.el.contains(document.activeElement) || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  }, true);
  root.addEventListener('resize', () => pop?.place());

  function toast(message, ok = true){
    const ui = root.Portal?.ui || root.PlatformUI;
    if (ui?.showToast) { ui.showToast(ok ? L('done', 'Done') : L('not_done', 'Not done'), message, ok); return; }
    ensureStyles();
    const el = document.createElement('div'); el.className = 'fla-toast'; el.setAttribute('role', 'status'); el.textContent = message;
    document.body.appendChild(el); setTimeout(() => el.remove(), 2600);
  }
  const confirm = async (message, options = {}) => (root.PlatformUI?.confirm ? root.PlatformUI.confirm(message, options) : root.confirm(message));
  const prompt = async (message, value = '', options = {}) => (root.PlatformUI?.prompt ? root.PlatformUI.prompt(message, value, options) : root.prompt(message, value));
  /**
   * Runs `fn` for each subject, four at a time, then says how many were done and how many were not. Returns
   * `{ done, failed, errors }`; a handler returns it so the surface reads its rows again.
   */
  async function each(subjects, label, fn){
    let done = 0, failed = 0; const errors = [];
    const list = arr(subjects);
    for (let i = 0; i < list.length; i += 4) {
      const results = await Promise.allSettled(list.slice(i, i + 4).map((subject) => fn(subject)));
      for (const r of results) { if (r.status === 'fulfilled') done++; else { failed++; errors.push(r.reason); } }
    }
    toast(failed ? L('each_partial', '{label}: {done} done, {failed} not done', { label, done, failed }) : L('each_done', '{label}: {done} done', { label, done }), !failed);
    return { done, failed, errors };
  }
  const ui = Object.freeze({ popover, close: closePopover, toast, confirm, prompt, each, esc, text: L, label: labelText });

  // ---- Running an action -----------------------------------------------------------
  /** Subjects an action can act on: a contact-only action takes a project subject's contact, once per contact. */
  function subjectsFor(action, subjects){
    const types = arr(action.subjects).length ? arr(action.subjects) : ['project', 'contact'];
    const seen = new Set(), out = [];
    for (const subject of arr(subjects)) {
      let s = obj(subject);
      if (!types.includes(s.type)) {
        if (s.type === 'project' && types.includes('contact') && text(s.contact_id)) s = { type: 'contact', contact_id: text(s.contact_id), name: s.name };
        else continue;
      }
      const key = s.type === 'project' ? `p:${text(s.project_id)}` : `c:${text(s.contact_id)}`;
      if (key.length < 3 || seen.has(key)) continue;
      seen.add(key); out.push(s);
    }
    return out;
  }
  async function findAction(actionId, orgId){
    const id = text(actionId);
    const catalog = await load(orgId);
    return catalog.actions.find((a) => a.id === id) || (handlers.has(id) ? { id, label: id, group: 'bulk', subjects: ['project', 'contact'], run: { kind: 'handler', handler: id } } : null);
  }
  /**
   * Runs an action on subjects. `subjects` is an array or a function returning one (read only now). Resolves to the
   * handler's result, or `false` when nothing ran. Fires `fm:list-actions:done` on the document when something did.
   */
  async function run(actionId, options = {}){
    const orgId = text(options.orgId) || currentOrg();
    const action = typeof actionId === 'object' && actionId ? actionId : await findAction(actionId, orgId);
    if (!action) { toast(L('unknown_action', 'That action is no longer available.'), false); return false; }
    let handler = handlerFor(action);
    if (!handler || (action.unavailable && action.unavailable !== 'setup')) { toast(unavailable(action) || L('not_available', 'Not available yet'), false); return false; }
    const anchor = options.anchor || null;
    anchor?.setAttribute?.('aria-busy', 'true');
    let subjects;
    try { subjects = subjectsFor(action, typeof options.subjects === 'function' ? await options.subjects() : options.subjects); }
    catch (error) { toast(error?.message || L('subjects_failed', 'The list could not be read.'), false); return false; }
    finally { anchor?.removeAttribute?.('aria-busy'); }
    // A coming-soon action says so (or takes interest) whatever the set holds, an empty stage included.
    if (!subjects.length && obj(action.run).kind !== 'coming_soon') { toast(L('no_subjects', 'There is nothing here this can be done to.'), false); return false; }
    const why = unavailable(action, subjects.length);
    if (why) { toast(why, false); return false; }
    // Not set up yet (no text line, email off): the setup plays first, and the same run carries on when it is done.
    const need = options.skipSetup ? null : await setupNeeded(action, orgId, subjects.length);
    if (need) {
      if (!(await setUp(action, orgId, need))) return false;
      return run(action.id, { ...options, orgId, subjects, skipSetup: true });
    }
    let result;
    try { result = await handler({ action, subjects, scope: obj(options.scope), orgId, anchor, context: obj(options.context), ui }); }
    catch (error) { toast(error?.message || L('action_failed', 'That did not work.'), false); return false; }
    if (result === false) return false;
    const detail = { action: action.id, scope: obj(options.scope), count: subjects.length, result: result ?? null };
    try { options.onDone?.(detail); } catch { /* the surface's own redraw */ }
    document.dispatchEvent(new CustomEvent('fm:list-actions:done', { detail }));
    return result ?? true;
  }

  /** `run.kind: "published_action"`: the action is invoked once per subject, as the person, after they confirm. */
  async function runPublishedAction({ action, subjects, orgId }){
    const label = labelText(action.label);
    if (!(await confirm(L('confirm_each', '{label} for {n}?', { label, n: subjects.length }), { title: label }))) return false;
    return each(subjects, label, async (s) => {
      const target = s.type === 'project' ? { scope: 'project', organizationId: orgId, projectId: s.project_id } : { scope: 'contact', organizationId: orgId, contactId: s.contact_id };
      const written = await root.PlatformAPI.publication.invoke(orgId, action.run.action, target, { ...obj(action.run.input) }, { idempotencyKey: uid() });
      const result = written?.result || written;
      if (result?.status && result.status !== 'succeeded') throw new Error(result.message || L('action_failed', 'That did not work.'));
    });
  }
  /** `run.kind: "coming_soon"` with no handler of its own: the notice only. A handler under the action's id records interest. */
  async function comingSoon({ action }){
    toast(L('coming_soon', '{label} is coming soon.', { label: labelText(action.label) }));
    return false;
  }

  // ---- The dropdown ---------------------------------------------------------------
  function itemHtml(action, count, needs){
    const why = unavailable(action, count);
    const label = labelText(action.label), description = labelText(action.description);
    const setup = !why && needs?.has(action.id);
    return `<button type="button" class="fla-item" role="menuitem" data-fla-run="${esc(action.id)}" ${why ? `disabled title="${esc(why)}"` : setup ? `title="${esc(L('setup_tip', 'Not set up yet: set it up, then carry on'))}"` : description ? `title="${esc(description)}"` : ''}><i class="fas ${icon(action.icon)}" aria-hidden="true"></i><span class="fla-item-label">${esc(label)}</span>${why ? `<span class="fla-item-note">${esc(why)}</span>` : setup ? `<span class="fla-pill">${esc(L('setup_pill', 'Set up'))}</span>` : ''}</button>`;
  }
  /** The ids of the actions drawn that need setting up first (asked at once; an answer that takes long is left out). */
  async function needsOf(actions, orgId){
    const out = new Set();
    await Promise.race([
      Promise.all(actions.map(async (a) => { if (await setupNeeded(a, orgId).catch(() => null)) out.add(a.id); })),
      new Promise((resolve) => setTimeout(resolve, 1500))
    ]);
    return out;
  }
  /** Sections a surface adds after the actions (a stage's own Stage group): { id, heading, items: [{ id, label, icon, danger?, run({ anchor, scope }) }] }. */
  function sectionsHtml(sections){
    return arr(sections).filter((s) => arr(s?.items).length).map((s) => `<div class="fla-section" data-fla-section="${esc(text(s.id))}">${text(s.heading) ? `<h5>${esc(labelText(s.heading))}</h5>` : ''}${arr(s.items).filter((x) => text(x?.id) && typeof x.run === 'function').map((x) => `<button type="button" class="fla-item${x.danger ? ' fla-danger' : ''}" role="menuitem" data-fla-section-item="${esc(`${text(s.id)}|${text(x.id)}`)}" ${x.disabled ? 'disabled' : ''}><i class="fas ${icon(x.icon)}" aria-hidden="true"></i><span class="fla-item-label">${esc(labelText(x.label))}</span></button>`).join('')}</div>`).join('');
  }
  /** `above` is what is already drawn over these (the menu's main part): a group it headed is not headed again. */
  function groupsHtml(actions, count, above = [], needs = null){
    const bulk = actions.filter((a) => a.group !== 'list'), lists = actions.filter((a) => a.group === 'list');
    const headedBulk = above.some((a) => a.group !== 'list'), headedLists = above.some((a) => a.group === 'list');
    return `${bulk.length ? `${headedBulk ? '' : `<h5>${esc(L('group_bulk', 'Bulk actions'))}</h5>`}${bulk.map((a) => itemHtml(a, count, needs)).join('')}` : ''}${lists.length ? `${headedLists ? '' : `<h5>${esc(L('group_list', 'Lists'))}</h5>`}${lists.map((a) => itemHtml(a, count, needs)).join('')}` : ''}`;
  }
  /**
   * Opens the actions dropdown at `anchor`: bulk actions, lists, then a quiet More with the rest and, for people who
   * may change company settings, Edit these actions.
   */
  async function openMenu(anchor, options){
    const orgId = text(options.orgId) || currentOrg();
    let showMore = false;
    const draw = async () => {
      const catalog = await load(orgId);
      const resolved = resolveMenu(catalog, options.surface, options.scope, { subjectTypes: options.subjectTypes });
      const count = typeof options.count === 'function' ? options.count() : options.count;
      const main = resolved.main, more = resolved.more;
      const editor = catalog.can_edit && root.FirstMateListActionsEditor?.open;
      // Links the surface adds under More (a stage's automations): { id, label, icon, run({ anchor, scope }) }.
      const extras = arr(options.extras).filter((x) => text(x?.id) && typeof x.run === 'function');
      const sections = typeof options.sections === 'function' ? arr(options.sections()) : arr(options.sections);
      const needs = await needsOf([...main, ...(showMore ? more : [])], orgId);
      const empty = !main.length && !more.length && !sections.some((s) => arr(s?.items).length);
      const html = `${Number.isFinite(count) && options.heading ? `<div class="fla-pop-head">${esc(options.heading)}</div>` : ''}
        ${groupsHtml(main, count, [], needs)}
        ${sectionsHtml(sections)}
        ${empty ? `<p class="fla-empty">${esc(L('menu_empty', 'No actions here yet.'))}</p>` : ''}
        ${more.length || editor || extras.length ? `${main.length ? `<button type="button" class="fla-item fla-more" data-fla-more aria-expanded="${showMore}"><i class="fas fa-ellipsis" aria-hidden="true"></i><span class="fla-item-label">${esc(L('more', 'More'))}</span><i class="fas fa-chevron-${showMore ? 'up' : 'down'} fla-more-caret" aria-hidden="true"></i></button>` : ''}
          <div class="fla-more-body" ${showMore || !main.length ? '' : 'hidden'}>${groupsHtml(more, count, main, needs)}${extras.map((x) => `<button type="button" class="fla-item fla-edit" role="menuitem" data-fla-extra="${esc(x.id)}"><i class="fas ${icon(x.icon)}" aria-hidden="true"></i><span class="fla-item-label">${esc(labelText(x.label))}</span></button>`).join('')}${editor ? `<button type="button" class="fla-item fla-edit" data-fla-edit><i class="fas fa-pen" aria-hidden="true"></i><span class="fla-item-label">${esc(L('edit_actions', 'Edit these actions'))}</span></button>` : ''}</div>` : ''}`;
      if (pop?.anchor === anchor && pop.el.isConnected) { pop.body.innerHTML = html; pop.place(); return pop.body; }
      const el = popover(anchor, html, { width: 264, alignRight: options.alignRight !== false, role: 'menu', label: L('actions', 'Actions'), className: 'fla-menu', redraw: () => { void draw(); } });
      el.addEventListener('click', (event) => {
        const b = event.target.closest('button'); if (!b || !el.contains(b)) return;
        if (b.dataset.flaMore !== undefined) { showMore = !showMore; void draw(); return; }
        if (b.dataset.flaSectionItem) {
          const [sectionId, itemId] = b.dataset.flaSectionItem.split('|');
          const item = arr(arr(typeof options.sections === 'function' ? options.sections() : options.sections).find((s) => text(s?.id) === sectionId)?.items).find((x) => text(x?.id) === itemId);
          closePopover(); item?.run({ anchor, scope: obj(options.scope) }); return;
        }
        if (b.dataset.flaExtra) { const extra = arr(options.extras).find((x) => x.id === b.dataset.flaExtra); closePopover(); extra?.run({ anchor, scope: obj(options.scope) }); return; }
        if (b.dataset.flaEdit !== undefined) { closePopover(); root.FirstMateListActionsEditor.open({ orgId, surface: options.surface, scope: obj(options.scope), anchor, subjectTypes: options.subjectTypes, onSaved: () => load(orgId, { force: true }) }); return; }
        if (b.dataset.flaRun) { const id = b.dataset.flaRun; closePopover(); void run(id, { orgId, subjects: options.subjects, scope: options.scope, anchor, context: options.context, onDone: options.onDone }); }
      });
      return el;
    };
    if (pop?.anchor === anchor) { closePopover(); return null; }
    return draw();
  }

  /**
   * Draws the action button into `el` and opens its dropdown on a click.
   * options: { surface, scope, subjects: async () => Subject[], count?, orgId?, label?, icon?, className?, variant?: "icon" | "label",
   *            subjectTypes?, context?, onDone?, disabled? }
   */
  function button(el, options = {}){
    if (!el) return { refresh(){}, destroy(){} };
    ensureStyles();
    let current = options;
    const draw = () => {
      const label = text(current.label) || L('actions', 'Actions');
      const iconOnly = current.variant === 'icon';
      el.innerHTML = `<button type="button" class="${esc(text(current.className) || 'fla-btn')}${iconOnly ? ' fla-icon-only' : ''}" data-fla-button aria-haspopup="menu" aria-expanded="false" title="${esc(label)}" aria-label="${esc(label)}" ${current.disabled ? 'disabled' : ''}><i class="fas ${icon(current.icon)}" aria-hidden="true"></i>${iconOnly ? '' : `<span>${esc(label)}</span>`}<i class="fas fa-chevron-down fla-caret" aria-hidden="true"></i></button>`;
    };
    const onClick = (event) => {
      const b = event.target.closest('[data-fla-button]'); if (!b || !el.contains(b)) return;
      event.preventDefault(); event.stopPropagation();
      void openMenu(b, current);
    };
    el.addEventListener('click', onClick);
    draw();
    return {
      refresh(next){ if (next) current = { ...current, ...next }; draw(); },
      destroy(){ el.removeEventListener('click', onClick); if (pop && el.contains(pop.anchor)) closePopover(); el.innerHTML = ''; }
    };
  }

  /**
   * The bulk bar for checked rows: how many are selected, the first few actions as buttons, the rest behind More, and
   * a button that clears the selection. Call `update()` when the selection changes.
   * options: { surface, selection: { count, subjects(), clear() }, scope?, orgId?, buttonClass?, inline?: number,
   *            subjectTypes?, context?, onDone? }
   */
  function bar(el, options = {}){
    if (!el) return { update(){}, destroy(){} };
    ensureStyles();
    let current = options, sequence = 0, drawn = '';
    const countOf = () => { const c = current.selection?.count; return Number(typeof c === 'function' ? c() : c) || 0; };
    const scopeOf = () => ({ kind: 'selection', ...obj(current.scope) });
    const draw = async () => {
      const n = countOf(), turn = ++sequence;
      if (!n) { if (drawn) { el.innerHTML = ''; drawn = ''; } el.hidden = true; return; }
      const catalog = await load(text(current.orgId) || currentOrg());
      if (turn !== sequence) return;
      const resolved = resolveMenu(catalog, current.surface, scopeOf(), { subjectTypes: current.subjectTypes });
      // An action that takes a set number of subjects (merge: two) is in the bar only while that many are checked.
      const fits = (a) => { const r = obj(a.count); return !(Number.isFinite(r.min) && n < r.min) && !(Number.isFinite(r.max) && n > r.max); };
      const main = resolved.main.filter(fits);
      const inline = main.slice(0, Number.isFinite(current.inline) ? current.inline : 5);
      const rest = [...main.slice(inline.length), ...resolved.more.filter(fits)];
      const cls = esc(text(current.buttonClass) || 'fla-btn fla-small');
      const html = `<span class="fla-bar-count">${esc(L('selected', '{n} selected', { n }))}</span>${inline.map((a) => {
        const why = unavailable(a, n), label = labelText(a.label);
        return `<button type="button" class="${cls}" data-fla-run="${esc(a.id)}" title="${esc(why || label)}" aria-label="${esc(label)}" ${why ? 'disabled' : ''}><i class="fas ${icon(a.icon)}" aria-hidden="true"></i><span>${esc(label)}</span></button>`;
      }).join('')}${rest.length || catalog.can_edit ? `<button type="button" class="${cls}" data-fla-rest aria-haspopup="menu" aria-expanded="false" title="${esc(L('more', 'More'))}" aria-label="${esc(L('more', 'More'))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>` : ''}<button type="button" class="${cls}" data-fla-clear aria-label="${esc(L('clear_selection', 'Clear selection'))}" title="${esc(L('clear_selection', 'Clear selection'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`;
      el.hidden = false;
      // Written only when it changed, so a redraw does not close a menu or move focus (incremental-refresh.md).
      if (html !== drawn) { el.innerHTML = html; drawn = html; }
      el._flaRest = rest.map((a) => a.id);
    };
    const runOptions = (anchor) => ({ orgId: current.orgId, subjects: () => current.selection.subjects(), scope: scopeOf(), anchor, context: current.context, onDone: current.onDone });
    const onClick = (event) => {
      const b = event.target.closest('button'); if (!b || !el.contains(b)) return;
      if (b.dataset.flaClear !== undefined) { current.selection?.clear?.(); void draw(); return; }
      if (b.dataset.flaRun) { void run(b.dataset.flaRun, runOptions(b)); return; }
      if (b.dataset.flaRest !== undefined) {
        const keep = new Set(arr(el._flaRest));
        void openRest(b, keep);
      }
    };
    async function openRest(anchor, keep){
      const orgId = text(current.orgId) || currentOrg();
      const catalog = await load(orgId);
      if (pop?.anchor === anchor) { closePopover(); return; }
      const actions = [...keep].map((id) => catalog.actions.find((a) => a.id === id)).filter(Boolean);
      const editor = catalog.can_edit && root.FirstMateListActionsEditor?.open;
      const elPop = popover(anchor, `${groupsHtml(actions, countOf())}${editor ? `<button type="button" class="fla-item fla-edit" data-fla-edit><i class="fas fa-pen" aria-hidden="true"></i><span class="fla-item-label">${esc(L('edit_actions', 'Edit these actions'))}</span></button>` : ''}`, { width: 264, role: 'menu', label: L('more', 'More'), className: 'fla-menu' });
      elPop.addEventListener('click', (event) => {
        const b = event.target.closest('button'); if (!b) return;
        if (b.dataset.flaEdit !== undefined) { closePopover(); root.FirstMateListActionsEditor.open({ orgId, surface: current.surface, scope: scopeOf(), anchor, subjectTypes: current.subjectTypes, onSaved: () => load(orgId, { force: true }).then(draw) }); return; }
        if (b.dataset.flaRun) { const id = b.dataset.flaRun; closePopover(); void run(id, runOptions(anchor)); }
      });
    }
    el.addEventListener('click', onClick);
    void draw();
    return {
      update(next){ if (next) current = { ...current, ...next }; return draw(); },
      destroy(){ sequence++; el.removeEventListener('click', onClick); el.innerHTML = ''; drawn = ''; }
    };
  }

  // A saved menu or action on another device reaches open pages through the platform event stream (no stream of its own).
  let subscribed = '';
  function watch(orgId){
    if (!orgId || subscribed === orgId || !root.PlatformRealtime?.subscribe) return;
    subscribed = orgId;
    const again = () => { catalogs.delete(orgId); redrawOpen(); document.dispatchEvent(new CustomEvent('fm:list-actions:changed', { detail: { orgId } })); };
    root.PlatformRealtime.subscribe(orgId, 'platform.list_actions.', again, { onResync: again });
  }

  root.FirstMateListActions = Object.freeze({
    SURFACES, registerHandler, hasHandler: (id) => handlers.has(text(id)), registerReadiness, setupNeeded,
    button, bar, run, openMenu,
    load, setCatalog, menu, resolveMenu, menuKey, unavailable, subjectsFor, labelText, ui
  });
})(window);

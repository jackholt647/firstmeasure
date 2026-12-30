/* public/libraries/apps/settings/developer.js
 *
 * Settings › Developer Settings (docs/architecture/settings.md): Features, Apps, Where apps are, Presets and Permission
 * sets, on the settings kit. Only an operator of the organization has it (`canAppFlags` in company.js); the server decides
 * every save again.
 *
 * A switch saves itself, and one that is on works:
 *   - turning a feature on turns on what it needs with it, in the same save, and says what;
 *   - turning one off that other features need asks first and names them. What was on keeps its own switch, so it works
 *     again when the feature is back;
 *   - only the switches that changed are sent. The server keeps the rest, and what the feature flag console set.
 * A preset replaces every switch, so its page lists what would change, any of it can be left out, and applying is asked twice.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || K.app('app_flags')) return;
  const { esc, clean, object, array, fa, row, group, seg, input, button, chip, empty, locale } = K;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('settings-developer', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const S = K.create({
    id:'app_flags', icon:'fa-code', title:() => t('title', 'Developer Settings'),
    old:{ manage_apps:'apps', app_locations:'places', permissions:'sets' }
  });
  const Portal = () => root.Portal, caps = () => Portal().capabilities, now = () => caps().current();
  const tip = (words) => (clean(words) ? ` data-fm-tooltip="${esc(clean(words))}"` : '');
  const names = (list, max = 3) => { const shown = list.slice(0, list.length > max + 1 ? max : max + 1), rest = list.length - shown.length; return new Intl.ListFormat(locale(), { type:'conjunction' }).format(rest ? [...shown, t('and_more', '{count} more', { count:rest })] : shown); };

  function look(){
    if (document.getElementById('fmsd-css')) return;
    const style = document.createElement('style');
    style.id = 'fmsd-css';
    style.textContent = `
      .fmsd-find{width:230px}.fmst[data-size=small] .fmsd-find{width:auto;flex:0 1 190px}.fmst[data-size=small] .fmst-tools:has(.fmsd-find){min-width:0}
      .fmst .fmsd-parts{display:inline-flex;align-items:center;gap:7px;flex:none;min-height:30px;padding:0 8px;border-radius:8px;color:var(--fmst-muted);font-size:12.5px;transition:background .14s}
      .fmst .fmsd-parts:hover{background:var(--fmst-hover)}
      .fmsd-parts>i{font-size:9px;transition:transform .2s var(--fmst-ease)}.fmsd-parts[aria-expanded=true]>i{transform:rotate(180deg)}
      .fmsd-row label.fmst-row-text{cursor:pointer}
      .fmsd-row .fmst-switch,.fmsd-row .fmst-input,.fmsd-row .fmst-seg,.fmsd-row .fmst-pick{transition:opacity .16s}
      .fmsd-row.rests :is(.fmst-row-text,.fmst-switch,.fmst-input,.fmst-seg,.fmst-pick){opacity:.5}
      .fmst .fmst-card>.fmst-fold>div>.fmsd-row>.fmst-row-text:first-child{margin-left:calc(var(--fmsd-in,1)*22px)}
      .fmst .fmst-fold .fmst-fold>div>.fmsd-row{border-top:1px solid var(--fmst-line)}
      .fmst .fmst-fold .fmst-fold>div>.fmsd-row>.fmst-row-text:first-child{margin-left:calc(var(--fmsd-in,1)*22px)}
      .fmst[data-size=small] .fmst-card .fmst-fold>div>.fmsd-row>.fmst-row-text:first-child{margin-left:calc(var(--fmsd-in,1)*16px)}
      .fmsd-choices{display:flex;flex-wrap:wrap;gap:6px;padding:0 14px 12px calc(14px + var(--fmsd-in,0)*22px)}
      .fmst .fmsd-ask{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:2px 14px 12px calc(14px + var(--fmsd-in,0)*22px);border-top:0}
      .fmsd-ask span{flex:1;min-width:180px;color:var(--fmst-warning);font-size:12.5px}
      .fmst .fmsd-turn{flex:none;color:var(--fmst-ink);font-size:12.5px;font-weight:600}
      .fmst .fmsd-turn:hover{text-decoration:underline}
      .fmst-row .fmsd-quiet{flex:none;color:var(--fmst-muted);font-size:12.5px}
      .fmsd-tick{flex:none;width:16px;height:16px;accent-color:var(--fmst-brand)}
      .fmsd-yes{color:var(--fmst-success)}.fmsd-no{color:var(--fmst-faint)}
      .fmst[data-size=small] .fmsd-row{flex-wrap:nowrap}
    `;
    document.head.append(style);
  }

  // ---- The features ------------------------------------------------------------------------------------------------------
  /* Equipment's own switches are set by Equipment. A permission is not a switch of the organization. */
  const featuresOf = (state) => array(state?.definitions).filter((node) => node.stores_value !== false && node.kind !== 'permission' && !clean(node.key).startsWith('equipment.'));
  const isSwitch = (node) => (node.type || 'boolean') === 'boolean';
  const nameOf = (key) => now()?.definitions_by_key?.[key]?.label || key;
  /* A record's paths are cut at dots and so are the keys of features: `apps.crm` is { apps:{ crm } } while it is edited. */
  const nest = (flat) => { const out = {}; for (const [key, value] of Object.entries(object(flat))) { const [head, ...rest] = key.split('.'); (out[head] ||= {})[rest.join('.')] = value; } return out; };
  const flat = (nested) => Object.fromEntries(Object.entries(object(nested)).flatMap(([head, values]) => Object.entries(object(values)).map(([rest, value]) => [`${head}.${rest}`, value])));

  function features(ctx){
    const asked = ctx.data.asked ||= new Map();
    return ctx.doc('features', () => ({
      value:nest(now().raw),
      write:async (value) => {
        const saved = object(now().raw), sent = Object.fromEntries(asked);
        for (const [key, next] of Object.entries(flat(value))) if (JSON.stringify(saved[key]) !== JSON.stringify(next)) sent[key] = next;
        if (Object.keys(sent).length) await caps().update(sent);
        for (const [key, next] of Object.entries(sent)) if (asked.get(key) === next) asked.delete(key);
        return nest(now().raw);
      }
    }));
  }
  /**
   * What is on and what works, with what is still being saved. A rollout or the flag console can decide a switch for the
   * organization (docs/architecture/feature-flags.md): then what is stored says one thing and what works another.
   */
  function solve(ctx, changes = {}){
    const state = now(), stored = object(state.raw), values = { ...flat(features(ctx).value), ...changes };
    for (const node of featuresOf(state)) {
      if (!isSwitch(node) || ctx.data.asked.has(node.key) || node.key in changes) continue;
      const works = state.effective_by_key[node.key] === true, on = stored[node.key] !== false;
      if (works && !on) values[node.key] = true;
      if (!works && on && state.reasons[node.key] === 'flag_disabled') values[node.key] = false;
    }
    const { effective_by_key:works, reasons } = caps().resolveDraft(state.definitions, values);
    return { values, works, reasons, on:(key) => values[key] !== false };
  }
  /** What has to be turned on for this to work, itself first. */
  function needed(key, solved){
    const byKey = now().definitions_by_key, out = [], seen = new Set();
    (function visit(at){
      const node = byKey[at];
      if (!node || seen.has(at)) return;
      seen.add(at);
      if (node.stores_value !== false && isSwitch(node) && !solved.on(at)) out.push(at);
      for (const other of [node.parent, ...array(node.requires)]) if (other) visit(other);
    })(key);
    return out;
  }
  /** What keeps a feature that is on from working: the one at the bottom of it. */
  function missing(key, solved){
    let at = key;
    for (let step = 0; step < 12; step += 1) { const next = clean(solved.reasons[at]).startsWith('requires ') ? solved.reasons[at].slice(9) : ''; if (!next) break; at = next; }
    return at === key ? '' : at;
  }
  const under = (key, top) => { for (let at = now().definitions_by_key[key]; at?.parent; at = now().definitions_by_key[at.parent]) if (at.parent === top) return true; return false; };
  /** The other features that stop when this one is turned off. Its own parts are no news. */
  function stops(ctx, key){
    const before = solve(ctx), after = solve(ctx, { [key]:false });
    return featuresOf(now()).filter((node) => node.key !== key && before.works[node.key] && !after.works[node.key] && !under(node.key, key)).map((node) => node.key);
  }
  async function save(ctx, changes){
    const which = features(ctx);
    for (const [key, value] of Object.entries(changes)) { ctx.data.asked.set(key, value); which.set(key, value, { soon:true }); }
    const done = await which.flush();
    // Decided for every organization: saving it here changes nothing.
    const held = done && Object.entries(changes).find(([key, value]) => typeof value === 'boolean' && (now().effective_by_key[key] === true) !== value && !clean(now().reasons[key]).startsWith('requires '));
    if (held) ctx.say('wait', t('held', '{name} is set for every company in the feature flag console', { name:nameOf(held[0]) }));
    return done;
  }

  /**
   * The switches of a page: turning on brings what is needed, turning off asks when others stop. `paint` draws the page
   * again from what is so now, without touching what did not change.
   */
  function switches(ctx, view, paint){
    const close = () => { const open = view.querySelector('.fmsd-ask'); if (!open) return; const box = view.querySelector(`[data-feature="${CSS.escape(open.dataset.for)}"] input`); open.remove(); if (box) box.checked = solve(ctx).on(open.dataset.for); };
    const turn = (key, on) => {
      const list = on ? needed(key, solve(ctx)) : [key];
      ctx.data.also = on && list.length > 1 ? { key, list:list.filter((one) => one !== key) } : null;
      void save(ctx, Object.fromEntries((list.length ? list : [key]).map((one) => [one, on]))).then(paint);
      paint();
    };
    view.addEventListener('change', (event) => {
      const key = event.target.dataset.turns;
      if (!key) return;
      const on = event.target.checked, others = on ? [] : stops(ctx, key);
      close();
      if (!others.length) { turn(key, on); return; }
      event.target.checked = false;
      const line = event.target.closest('[data-feature]');
      line.insertAdjacentHTML('afterend', `<div class="fmsd-ask" data-for="${esc(key)}" role="alertdialog" aria-label="${esc(t('turn_off_name', 'Turn off {name}', { name:nameOf(key) }))}"><span>${esc(t('also_stops', 'Also stops {names}', { names:names(others.map(nameOf)) }))}</span>${button(t('keep_on', 'Keep on'), 'data-ask="keep"')}${button(t('turn_off', 'Turn off'), 'data-ask="off"', { tone:'danger' })}</div>`);
      const ask = line.nextElementSibling;
      ask.style.setProperty('--fmsd-in', line.style.getPropertyValue('--fmsd-in') || 0);
      ask.querySelector('[data-ask=keep]').focus({ preventScroll:true });
      ask.scrollIntoView({ block:'nearest' });
    });
    view.addEventListener('click', (event) => {
      const answer = event.target.closest('[data-ask]'), on = event.target.closest('[data-turn-on]');
      if (answer) { const key = answer.closest('.fmsd-ask').dataset.for, box = view.querySelector(`[data-feature="${CSS.escape(key)}"] input`); if (answer.dataset.ask === 'off') { answer.closest('.fmsd-ask').remove(); turn(key, false); } else close(); box?.focus({ preventScroll:true }); }
      if (on) turn(on.dataset.turnOn, true);
    });
    const changed = () => { const which = features(ctx); if (!which.busy) which.take(nest(now().raw)); paint(); };
    root.addEventListener('fm:capabilities:updated', changed);
    paint();
    return () => root.removeEventListener('fm:capabilities:updated', changed);
  }

  /** Shown at once from what the portal has, and read again behind it: someone else may have changed it. */
  async function load(ctx){
    if (!now()) await caps().load();
    else if (Date.now() - (ctx.data.read || 0) > 20000) void caps().load({ refresh:true }).catch(() => null);
    ctx.data.read = Date.now();
    const which = features(ctx);
    if (!which.busy && !ctx.data.asked.size) which.take(nest(now().raw));
  }

  const choicesOf = (node) => array(node.options).map((one) => (Array.isArray(one) ? one : [one, one])).map(([value, label]) => [clean(value), clean(label)]);
  const several = (value) => clean(value).split(',').map(clean).filter(Boolean);
  function control(node, value){
    const named = `aria-label="${esc(node.label)}"`;
    if (isSwitch(node)) return `<span class="fmst-switch"><input type="checkbox" role="switch" id="fmsd-${esc(node.key)}" data-turns="${esc(node.key)}" ${named}><span></span></span>`;
    if (node.type === 'number') return input(node.key, { type:'number', label:node.label, width:'92px', attrs:`min="${esc(node.min ?? '')}" step="${esc(node.step ?? 1)}"` });
    if (node.type === 'multi_select') return '';
    const options = choicesOf(node);
    if (options.length < 4 && options.every(([, label]) => label.length < 12)) return seg(node.key, options, node.label);
    return `<button type="button" class="fmst-pick" data-pick="${esc(node.key)}" ${named}><span>${esc(options.find(([one]) => one === clean(value ?? node.default))?.[1] || '')}</span>${fa('fa-chevron-down')}</button>`;
  }
  const about = (node) => { const needs = array(node.requires).filter((key) => key !== node.parent && key !== 'platform.expanded_access').map(nameOf); return [clean(node.description), needs.length ? t('needs_names', 'Needs {names}.', { names:names(needs, 4) }) : ''].filter(Boolean).join(' '); };

  S.define({
    id:'features', icon:'fa-toggle-on', title:() => t('features', 'Features'), find:'feature flags capabilities switches turn on off', load,
    draw(ctx){
      look();
      const list = featuresOf(now()), keys = new Set(list.map((node) => node.key)), which = features(ctx), opened = ctx.data.opened ||= new Set();
      const partsOf = (key) => list.filter((node) => node.parent === key);
      const line = (node, depth) => {
        const parts = partsOf(node.key), value = which.get(node.key), wide = node.type === 'multi_select' ? several(value ?? node.default) : null;
        return `<div class="fmst-row fmsd-row" data-feature="${esc(node.key)}" style="--fmsd-in:${depth}"><label class="fmst-row-text"${isSwitch(node) ? ` for="fmsd-${esc(node.key)}"` : ''}><b${tip(about(node))}>${esc(node.label)}</b><small data-note hidden></small></label>${parts.length ? `<button type="button" class="fmsd-parts" data-parts="${esc(node.key)}" aria-expanded="false" aria-label="${esc(t('parts_of', 'Parts of {name}', { name:node.label }))}">${parts.length}${fa('fa-chevron-down')}</button>` : ''}${control(node, value)}</div>${wide ? `<div class="fmsd-choices" data-choices="${esc(node.key)}" style="--fmsd-in:${depth};border-top:0">${choicesOf(node).map(([one, label]) => `<button type="button" class="fmst-choice" data-choice="${esc(one)}" aria-pressed="${wide.includes(one)}">${esc(label)}</button>`).join('')}</div>` : ''}${parts.length ? `<div class="fmst-fold" data-fold="${esc(node.key)}"><div>${parts.map((part) => line(part, depth + 1)).join('')}</div></div>` : ''}`;
      };
      // A category is the organization's own word for a part of the product; what has none comes last.
      const groups = new Map();
      for (const node of list) if (!node.parent || !keys.has(node.parent)) { const name = clean(node.category); if (!groups.has(name)) groups.set(name, []); groups.get(name).push(node); }
      const sorted = [...groups].sort(([one], [other]) => !one - !other);
      return {
        tools:`<label class="fmst-input fmsd-find">${fa('fa-magnifying-glass')}<input type="search" data-find placeholder="${esc(t('find', 'Search features'))}" aria-label="${esc(t('find', 'Search features'))}" value="${esc(ctx.data.find || '')}" autocomplete="off"></label>`,
        html:`<div data-doc="features">${sorted.map(([name, nodes]) => group(name || t('other', 'Other'), nodes.map((node) => line(node, 0)).join(''))).join('')}<div data-none hidden>${empty('fa-magnifying-glass', t('none_found', 'No features found'))}</div></div>`,
        ready(view){
          const find = view.closest('.fmst').querySelector('[data-find]'), rows = [...view.querySelectorAll('[data-feature]')];
          const text = new Map(list.map((node) => [node.key, `${node.key} ${node.label} ${node.description || ''}`.toLowerCase()]));
          const folds = (found) => { for (const fold of view.querySelectorAll('[data-fold]')) { const key = fold.dataset.fold, open = found ? found.has(key) : opened.has(key); fold.classList.toggle('open', open); fold.inert = !open; view.querySelector(`[data-parts="${CSS.escape(key)}"]`).setAttribute('aria-expanded', String(open)); } };
          const search = () => {
            const say = clean(ctx.data.find = find.value).toLowerCase(), hits = say ? list.filter((node) => say.split(/\s+/).every((word) => text.get(node.key).includes(word))) : [], shown = new Set(), inside = new Set();
            for (const node of hits) { shown.add(node.key); for (let at = node; at?.parent && keys.has(at.parent); at = now().definitions_by_key[at.parent]) { shown.add(at.parent); inside.add(at.parent); } }
            for (const one of rows) { const hide = !!say && !shown.has(one.dataset.feature); one.hidden = hide; if (one.nextElementSibling?.dataset.choices) one.nextElementSibling.hidden = hide; }
            for (const one of view.querySelectorAll('.fmst-group')) one.hidden = !!say && !one.querySelector('[data-feature]:not([hidden])');
            view.querySelector('[data-none]').hidden = !say || hits.length > 0;
            folds(say ? inside : null);
          };
          const paint = () => {
            const solved = solve(ctx), also = ctx.data.also;
            for (const one of rows) {
              const key = one.dataset.feature, node = now().definitions_by_key[key], box = one.querySelector('[data-turns]'), note = one.querySelector('[data-note]');
              if (!node) continue;
              const on = !isSwitch(node) || solved.on(key), lacks = on && !solved.works[key] ? missing(key, solved) : '';
              if (box && box.checked !== on && !view.querySelector(`.fmsd-ask[data-for="${CSS.escape(key)}"]`)) box.checked = on;
              one.classList.toggle('rests', !!lacks || !!node.parent && !solved.works[node.parent]);
              // Off because the feature it is a part of is off: that is a line above it.
              const say = also?.key === key ? esc(t('also_on', 'Also turned on {names}', { names:names(also.list.map(nameOf)) })) : lacks && (!node.parent || solved.works[node.parent]) ? `${esc(t('needs', 'Needs {name}', { name:nameOf(lacks) }))} <button type="button" class="fmsd-turn" data-turn-on="${esc(key)}">${esc(t('turn_on', 'Turn on'))}</button>` : '';
              if (note.innerHTML !== say) note.innerHTML = say;
              note.hidden = !say;
            }
            ctx.fill(view);
            for (const pick of view.querySelectorAll('[data-pick]')) { const node = now().definitions_by_key[pick.dataset.pick]; pick.firstElementChild.textContent = choicesOf(node).find(([one]) => one === clean(which.get(node.key) ?? node.default))?.[1] || ''; }
            for (const box of view.querySelectorAll('[data-choices]')) { const node = now().definitions_by_key[box.dataset.choices], chosen = several(which.get(node.key) ?? node.default); for (const one of box.children) one.setAttribute('aria-pressed', String(chosen.includes(one.dataset.choice))); }
          };
          view.addEventListener('click', (event) => {
            const parts = event.target.closest('[data-parts]'), pick = event.target.closest('[data-pick]'), choice = event.target.closest('[data-choice]');
            if (parts) { const key = parts.dataset.parts, open = parts.getAttribute('aria-expanded') !== 'true'; if (open) opened.add(key); else opened.delete(key); const fold = view.querySelector(`[data-fold="${CSS.escape(key)}"]`); fold.classList.toggle('open', open); fold.inert = !open; parts.setAttribute('aria-expanded', String(open)); }
            if (pick) { const node = now().definitions_by_key[pick.dataset.pick], at = clean(which.get(node.key) ?? node.default); ctx.menu(pick, choicesOf(node).map(([id, label]) => ({ id, label, on:id === at })), (item) => { which.set(node.key, item.id); paint(); }, { label:node.label }); }
            if (choice) { const node = now().definitions_by_key[choice.parentElement.dataset.choices], chosen = several(which.get(node.key) ?? node.default), one = choice.dataset.choice; which.set(node.key, (chosen.includes(one) ? chosen.filter((value) => value !== one) : [...chosen, one]).join(',')); paint(); }
          });
          find.addEventListener('input', search);
          const stop = switches(ctx, view, paint);
          search();
          return () => { ctx.data.also = null; stop(); };
        }
      };
    }
  });

  // ---- Apps ---------------------------------------------------------------------------------------------------------------
  S.define({
    id:'apps', icon:'fa-shapes', title:() => t('apps', 'Apps'), find:'manage my apps add app turn off set up', load,
    draw(ctx){
      look();
      const list = array(Portal().appCatalog?.list?.()), groups = new Map();
      if (!list.length) return empty('fa-shapes', t('no_apps', 'More Apps is off'), button(t('turn_on', 'Turn on'), 'data-act="more"', { tone:'primary' }));
      for (const app of list) { const name = clean(app.category); if (!groups.has(name)) groups.set(name, []); groups.get(name).push(app); }
      const line = (app) => `<div class="fmst-row fmsd-row" data-feature="${esc(app.key)}"><span class="fmst-row-icon">${fa(app.icon)}</span><label class="fmst-row-text" for="fmsd-app-${esc(app.key)}"><b${tip(app.description)}>${esc(app.label)}</b><small data-note hidden></small></label><span data-setup hidden></span><span class="fmst-switch"><input type="checkbox" role="switch" id="fmsd-app-${esc(app.key)}" data-turns="${esc(app.key)}" aria-label="${esc(app.label)}"><span></span></span></div>`;
      return {
        html:[...groups].sort(([one], [other]) => !one - !other).map(([name, apps]) => group(name || t('other', 'Other'), apps.map(line).join(''))).join(''),
        ready(view){
          const paint = () => {
            const solved = solve(ctx), apps = new Map(array(Portal().appCatalog.list()).map((app) => [app.key, app])), also = ctx.data.also;
            for (const one of view.querySelectorAll('[data-feature]')) {
              const key = one.dataset.feature, box = one.querySelector('input'), note = one.querySelector('[data-note]'), place = one.querySelector('[data-setup]');
              // An app is on when it works: one that is switched on and lacks something is brought up by its switch.
              const on = solved.works[key] === true, setup = object(apps.get(key)?.setup), waits = on && setup.launchable && setup.mode !== 'none' && setup.status !== 'complete';
              if (box.checked !== on && !view.querySelector(`.fmsd-ask[data-for="${CSS.escape(key)}"]`)) box.checked = on;
              const say = also?.key === key ? t('also_on', 'Also turned on {names}', { names:names(also.list.map(nameOf)) }) : waits && setup.mode === 'required' ? t('setup_needed', 'Not set up yet') : '';
              if (note.textContent !== say) note.textContent = say;
              note.hidden = !say;
              const act = !on || !setup.launchable ? '' : waits ? (setup.status === 'in_progress' ? t('setup_go_on', 'Continue setup') : t('setup', 'Set up')) : setup.status === 'complete' ? t('setup_again', 'Review setup') : '';
              if (place.dataset.is !== act) { place.dataset.is = act; place.innerHTML = act ? button(act, `data-setup-of="${esc(key)}"`, { tone:waits ? '' : 'quiet' }) : ''; }
              place.hidden = !act;
            }
          };
          view.addEventListener('click', (event) => { const hit = event.target.closest('[data-setup-of]'); if (hit) Promise.resolve(Portal().appSetup?.run?.(hit.dataset.setupOf, { mode:'manage', source:'manage-apps' })).catch((error) => ctx.say('failed', clean(error?.message) || t('setup_failed', 'Setup could not be opened'))); });
          root.addEventListener('fm:app-setup:updated', paint);
          const stop = switches(ctx, view, paint);
          return () => { ctx.data.also = null; root.removeEventListener('fm:app-setup:updated', paint); stop(); };
        }
      };
    },
    async act(ctx, act){ if (act === 'more' && await save(ctx, { 'platform.more_apps':true })) ctx.refresh(); }
  });

  // ---- Where apps are ------------------------------------------------------------------------------------------------------
  /** The apps a person opens from the portal, in the order they stand in. */
  function placeable(){
    const seen = new Set();
    return array(root.FirstMateEmbeddableApps?.listApps?.({ surface:'portal_tab', source:'app-locations', chrome:'tab' })).map((meta) => {
      const app = object(meta.app);
      return { id:clean(meta.id || app.id), title:clean(meta.title || meta.label || app.title || app.label || meta.id), icon:clean(meta.icon || app.icon) || 'fa-circle', order:Number(meta.order ?? app.order ?? 1000), home:clean(app.placement), without:clean(app.placementWithoutAppsMenu), settings:!!clean(app.settingsTabId), tab:app.kind === 'portal_tab' || !!meta.surfaces?.includes?.('portal_tab') };
    }).filter((app) => app.id && app.tab && app.id !== 'portal.company_settings' && !seen.has(app.id) && seen.add(app.id)).sort((one, other) => one.order - other.order || one.title.localeCompare(other.title));
  }
  S.define({
    id:'places', icon:'fa-table-columns', title:() => t('places', 'Where apps are'), find:'app locations placement left column menu', wide:false,
    async load(){ if (!Portal().appFlags.current()) await Portal().appFlags.load(); },
    draw(ctx){
      look();
      const placed = object(Portal().appFlags.current()?.app_placements), menu = caps().value('platform.advanced_app_menu', false) === true, apps = placeable();
      if (!apps.length) return empty('fa-table-columns', t('no_places', 'No apps to place'));
      const NAMES = { sidebar:t('left_column', 'Left column'), more:t('more_apps', 'More apps'), settings:t('in_settings', 'Settings'), hidden:t('hidden', 'Hidden') };
      const html = group('', apps.map((app) => {
        // Without the apps menu, what is kept there stands in the left column.
        let at = clean(placed[app.id.toLowerCase()] || app.home) || 'sidebar';
        if (at === 'settings' && !app.settings) at = 'sidebar';
        if (at === 'more' && !menu && app.id !== 'portal.assistant') at = app.without || 'sidebar';
        const places = ['sidebar', ...(menu || at === 'more' ? ['more'] : []), ...(app.settings ? ['settings'] : []), ...(at === 'hidden' ? ['hidden'] : [])];
        return row({ icon:app.icon, label:app.title, attrs:`data-place-of="${esc(app.id)}"`, control:places.length > 1 ? `<button type="button" class="fmst-pick" data-places="${places}" data-at="${at}" aria-label="${esc(app.title)}"><span>${esc(NAMES[at])}</span>${fa('fa-chevron-down')}</button>` : `<span class="fmst-value">${esc(NAMES[at])}</span>` });
      }).join(''));
      // The portal moves the app at once and puts it back when that was refused (Portal.appFlags).
      return { html, ready(view){ view.addEventListener('click', (event) => {
        const pick = event.target.closest('[data-places]');
        if (!pick) return;
        const app = pick.closest('[data-place-of]').dataset.placeOf.toLowerCase(), choose = (place) => { pick.dataset.at = place; pick.firstElementChild.textContent = NAMES[place]; };
        ctx.menu(pick, pick.dataset.places.split(',').map((id) => ({ id, label:NAMES[id], on:id === pick.dataset.at })), ({ id }) => {
          const before = pick.dataset.at;
          if (id === before) return;
          const saving = { error:'', async flush(){
            choose(id); saving.error = ''; ctx.told(saving, 'saving');
            try { await Portal().appFlags.updatePlacements({ ...object(Portal().appFlags.current()?.app_placements), [app]:id }); ctx.told(saving, 'saved'); return true; }
            catch (error) { choose(before); saving.error = clean(error?.message) || t('failed', 'Not saved'); ctx.told(saving, 'failed', saving.error); return false; }
          } };
          void saving.flush();
        }, { label:pick.getAttribute('aria-label') });
      }); } };
    }
  });

  /** What a button does: it cannot be pressed twice, and what went wrong is said where saving is. */
  async function doing(ctx, hit, run){
    hit.disabled = true; ctx.say('saving');
    try { await run(); ctx.say('saved'); return true; }
    catch (error) { ctx.say('failed', clean(error?.message) || t('failed', 'Not saved')); return false; }
    finally { hit.disabled = false; }
  }
  const press = (act, label, options, id = '') => button(label, `data-act="${act}" data-id="${esc(id)}"`, options);
  const foot = (...buttons) => (buttons.filter(Boolean).length ? `<footer class="fmst-foot">${buttons.filter(Boolean).join('')}</footer>` : '');

  // ---- Presets --------------------------------------------------------------------------------------------------------------
  /* Applying one never changes who sees the platform or the list of apps (applyCapabilityPreset on the server). */
  const NOT_PRESET = new Set(['platform.expanded_access', 'platform.more_apps']);
  const presets = () => array(now()?.presets);
  /** What a preset would change: [{ node, from, to }]. */
  function differs(ctx, preset){
    const { values } = solve(ctx), wants = object(preset.values);
    return array(now().definitions).filter((node) => node.stores_value !== false && node.kind !== 'permission' && !NOT_PRESET.has(node.key)).flatMap((node) => {
      const from = values[node.key] ?? node.default, to = node.key in wants ? wants[node.key] : isSwitch(node) ? false : node.default;
      return (isSwitch(node) ? (from !== false) === (to !== false) : String(from) === String(to)) ? [] : [{ node, from, to }];
    });
  }
  const changes = (count) => (count === 1 ? t('one_change', '1 change') : t('changes', '{count} changes', { count }));
  const valueName = (node, value) => choicesOf(node).find(([one]) => one === clean(value))?.[1] || clean(value) || '–';
  const again = async (ctx) => { await caps().load({ refresh:true }); features(ctx).take(nest(now().raw)); };

  S.define({
    id:'presets', icon:'fa-layer-group', title:() => t('presets', 'Presets'), find:'feature presets apply configuration new companies signup', load,
    draw(ctx, page){
      look();
      if (page === 'new') return { title:t('new_preset', 'New preset'), html:group('', `<label class="fmst-block"><span class="fmst-label">${esc(t('name', 'Name'))}</span><span class="fmst-input"><input type="text" data-name maxlength="120" autocomplete="off"></span></label><label class="fmst-block"><span class="fmst-label">${esc(t('description', 'Description'))}</span><span class="fmst-input"><input type="text" data-about maxlength="400" autocomplete="off"></span></label>`) + foot(press('create', t('create_preset', 'Save what is on now'), { tone:'primary' })), ready:(view) => { view.querySelector('[data-name]').focus({ preventScroll:true }); } };
      const preset = presets().find((one) => one.id === page);
      if (page && !preset) return empty('fa-layer-group', t('no_preset', 'This preset was deleted'));
      if (!page) return {
        tools:button(t('new_preset', 'New preset'), 'data-go="presets|new"', { icon:'fa-plus' }),
        html:group('', presets().map((one) => { const count = differs(ctx, one).length; return `<button type="button" class="fmst-row" data-go="presets|${esc(one.id)}"><span class="fmst-row-text"><b${tip(one.description)}>${esc(one.name)}</b></span>${now().signup_preset_id === one.id ? chip(t('new_companies', 'New companies')) : ''}<span class="fmst-value">${esc(count ? changes(count) : t('in_use', 'In use'))}</span><span class="fmst-go">${fa('fa-chevron-right')}</span></button>`; }).join(''))
      };
      const list = differs(ctx, preset), left = ctx.data.left = new Set();
      const tick = ({ node, from, to }) => `<label class="fmst-row"><input type="checkbox" class="fmsd-tick" data-take="${esc(node.key)}" checked><span class="fmst-row-text"><b${tip(node.description)}>${esc(node.label)}</b>${node.parent ? `<small>${esc(nameOf(node.parent))}</small>` : ''}</span>${isSwitch(node) ? '' : `<span class="fmst-value">${esc(valueName(node, from))} → ${esc(valueName(node, to))}</span>`}</label>`;
      const part = (title, some) => (some.length ? group(title, some.map(tick).join('')) : '');
      const say = () => (list.length - left.size === 1 ? t('apply_one', 'Apply 1 change') : t('apply_count', 'Apply {count} changes', { count:list.length - left.size }));
      return {
        title:preset.name,
        tools:list.length ? press('apply', say(), { tone:'primary' }, preset.id) : chip(t('in_use', 'In use'), 'ok'),
        html:group('', `<label class="fmst-row"><span class="fmst-row-text"><b>${esc(t('new_companies_start', 'New companies start with this'))}</b></span><span class="fmst-switch"><input type="checkbox" role="switch" data-signup ${now().signup_preset_id === preset.id ? 'checked' : ''}><span></span></span></label>`)
          + part(t('turns_on', 'Turns on'), list.filter((one) => isSwitch(one.node) && one.to !== false)) + part(t('turns_off', 'Turns off'), list.filter((one) => isSwitch(one.node) && one.to === false)) + part(t('sets', 'Changes'), list.filter((one) => !isSwitch(one.node)))
          + (preset.builtin ? '' : foot(list.length ? press('update', t('update_preset', 'Save what is on now into it'), {}, preset.id) : '', press('delete', t('delete', 'Delete'), { tone:'danger' }, preset.id))),
        ready(view){
          view.addEventListener('change', (event) => {
            const field = event.target;
            if (field.dataset.take) { if (field.checked) left.delete(field.dataset.take); else left.add(field.dataset.take); const apply = view.closest('.fmst').querySelector('[data-act=apply]'); apply.textContent = say(); apply.disabled = left.size === list.length; }
            if (field.dataset.signup !== undefined) { const on = field.checked; void doing(ctx, field, async () => { await caps().presets.setSignup(on ? preset.id : ''); await again(ctx); }).then((done) => { if (!done) field.checked = !on; }); }
          });
        }
      };
    },
    async act(ctx, act, hit, view){
      const preset = presets().find((one) => one.id === hit.dataset.id);
      if (act === 'create') {
        const name = clean(view.querySelector('[data-name]').value), description = clean(view.querySelector('[data-about]').value);
        if (!name) { ctx.say('wait', t('name_first', 'Name it first')); view.querySelector('[data-name]').focus(); return; }
        const known = new Set(presets().map((one) => one.id));
        if (await doing(ctx, hit, async () => { await caps().presets.create({ name, description, from_current:true }); await again(ctx); })) ctx.go('presets', presets().find((one) => !known.has(one.id))?.id || '');
        return;
      }
      if (!preset) return;
      if (act === 'apply') {
        const list = differs(ctx, preset).filter((one) => !ctx.data.left.has(one.node.key));
        ctx.confirm(hit, list.length === 1 ? t('apply_one_sure', 'Change 1 thing now?') : t('apply_sure', 'Change {count} things now?', { count:list.length }), async () => { if (await save(ctx, Object.fromEntries(list.map((one) => [one.node.key, one.to])))) ctx.refresh(); });
      }
      if (act === 'update') ctx.confirm(hit, t('update_sure', 'Replace what it holds?'), async () => { if (await doing(ctx, hit, async () => { await features(ctx).flush(); await caps().presets.update(preset.id, { values:object(now().raw) }); await again(ctx); })) ctx.refresh(); });
      if (act === 'delete') ctx.confirm(hit, t('delete_sure', 'Delete this preset?'), async () => { if (await doing(ctx, hit, async () => { await caps().presets.remove(preset.id); await again(ctx); })) ctx.go('presets'); });
    }
  });

  // ---- Permission sets ------------------------------------------------------------------------------------------------------
  const workforce = () => root.PlatformAPI.workforce;
  const allows = (permissions, key) => { const held = object(permissions); return held[key] === true || (held[key] !== false && held['*'] === true); };
  /** A record's paths are cut at dots, and a permission's key can have one. */
  const coded = (key) => key.replaceAll('.', '/'), plain = (key) => key.replaceAll('/', '.');
  const top = (node) => { let at = node; while (at?.parent && now().definitions_by_key[at.parent]) at = now().definitions_by_key[at.parent]; return at === node ? '' : clean(at?.label); };
  const sets = (ctx) => array(ctx.data.access?.roles).filter((one) => one.status !== 'archived');
  const heldBy = (role) => { const held = object(role.permissions); return held['*'] === true ? t('full_access', 'Full access') : (({ length }) => (length === 1 ? t('one_permission', '1 permission') : t('permissions_count', '{count} permissions', { count:length })))(Object.values(held).filter((value) => value === true)); };
  const reload = (ctx) => { ctx.fresh('access'); return ctx.read('access', () => access(ctx)); };
  async function access(ctx){
    const [roles, me] = await Promise.all([workforce().accessRoles(ctx.org), workforce().accessMe(ctx.org).catch(() => null)]);
    return ctx.data.access = { roles:array(roles?.roles), me:object(me?.access_profile) };
  }
  /** Every permission there is, by the app it is about. What only a set names (an older or a custom one) comes last. */
  function permissions(ctx){
    const groups = new Map(), known = new Set(['*']);
    for (const node of array(now().definitions)) if (node.kind === 'permission' && node.permission_key) { known.add(node.permission_key); const name = top(node); if (!groups.has(name)) groups.set(name, []); groups.get(name).push({ key:node.permission_key, label:node.label, description:node.description, off:now().effective_by_key[node.key] === false }); }
    const more = [...new Set(sets(ctx).flatMap((role) => Object.keys(object(role.permissions))))].filter((key) => !known.has(key)).sort();
    if (more.length) groups.set('', [...array(groups.get('')), ...more.map((key) => ({ key, label:clean(key).replace(/[._]+/g, ' ').replace(/^./, (ch) => ch.toUpperCase()), description:key, off:false }))]);
    return [...groups].sort(([one], [other]) => !one - !other || one.localeCompare(other));
  }
  /** A set that is edited: a permission is shown as it works, so with full access all of them are on until one is taken out. */
  function setRecord(ctx, role){
    const pack = (one) => ({ name:one.name, revision:one.revision, held:Object.fromEntries(Object.entries(object(one.permissions)).map(([key, value]) => [coded(key), value])) });
    const keep = (one) => { const at = ctx.data.access.roles.findIndex((other) => other.id === one.id); if (at >= 0) ctx.data.access.roles[at] = one; return pack(one); };
    return ctx.doc(`set:${role.id}`, () => ({
      value:pack(role),
      view:(value) => ({ ...value, held:Object.fromEntries(permissions(ctx).flatMap(([, list]) => list.map(({ key }) => [coded(key), value.held[coded(key)] === true || (value.held[coded(key)] !== false && value.held['*'] === true)])).concat([['*', value.held['*'] === true]])) }),
      valid:(value) => (clean(value.name) ? '' : t('name_first', 'Name it first')),
      read:async () => keep((await workforce().accessRole(ctx.org, role.id)).role),
      write:async (value) => {
        const before = object(sets(ctx).find((one) => one.id === role.id)?.permissions), all = value.held['*'] === true;
        // Without full access, what is not allowed is not named: only what somebody ruled out before stays ruled out.
        const held = Object.fromEntries(Object.entries(value.held).map(([key, on]) => [plain(key), on]).filter(([key, on]) => on === true || all || before[key] === false));
        return keep((await workforce().updateAccessRole(ctx.org, role.id, { name:clean(value.name), permissions:held, expected_revision:value.revision })).role);
      }
    }));
  }

  S.define({
    id:'sets', icon:'fa-user-lock', title:() => t('permission_sets', 'Permission sets'), find:'roles permissions access switch role duplicate archive',
    async load(ctx){ await Promise.all([load(ctx), ctx.read('access', () => access(ctx))]); },
    draw(ctx, page){
      look();
      const me = ctx.data.access.me, mine = array(me.access_role_ids), nameIt = (id) => sets(ctx).find((one) => one.id === id)?.name || id;
      if (page === 'new') return { title:t('new_set', 'New permission set'), html:group('', `<label class="fmst-block"><span class="fmst-label">${esc(t('name', 'Name'))}</span><span class="fmst-input"><input type="text" data-name maxlength="120" autocomplete="off"></span></label>`) + foot(press('create', t('create', 'Create'), { tone:'primary' })), ready:(view) => { view.querySelector('[data-name]').focus({ preventScroll:true }); } };
      if (page === 'me') {
        const held = me.effective_permissions || Portal().currentUser?.permissions || {};
        return { title:t('your_access', 'Your access'), html:permissions(ctx).map(([name, list]) => [name, list.filter((one) => one.description !== one.key)]).filter(([, list]) => list.length).map(([name, list]) => group(name || t('other', 'Other'), list.map((one) => { const yes = allows(held, one.key); return `<div class="fmst-row"><span class="fmst-row-text"><b${tip(one.description)}>${esc(one.label)}</b></span>${one.off ? `<span class="fmsd-quiet">${esc(t('app_off', 'App off'))}</span>` : `<span class="${yes ? 'fmsd-yes' : 'fmsd-no'}" role="img" aria-label="${esc(yes ? t('yes', 'Yes') : t('no', 'No'))}">${fa(yes ? 'fa-check' : 'fa-minus')}</span>`}</div>`; }).join(''))).join('') };
      }
      const role = sets(ctx).find((one) => one.id === page);
      if (page && !role) return empty('fa-user-lock', t('no_set', 'This set was archived'));
      if (!page) return {
        tools:button(t('new_set_short', 'New set'), 'data-go="sets|new"', { icon:'fa-plus' }),
        html:group('', row({ tag:'button', attrs:'data-go="sets|me"', icon:'fa-user', label:t('your_access', 'Your access'), note:mine.map(nameIt).join(', '), chevron:true }))
          + group(t('sets_title', 'Sets'), sets(ctx).map((one) => `<button type="button" class="fmst-row" data-go="sets|${esc(one.id)}"><span class="fmst-row-text"><b${tip(one.description)}>${esc(one.name)}</b></span>${mine.includes(one.id) ? chip(t('yours', 'Yours')) : ''}<span class="fmst-value">${esc(heldBy(one))}</span><span class="fmst-go">${fa('fa-chevron-right')}</span></button>`).join(''))
      };
      const own = !role.is_system, which = own ? setRecord(ctx, role) : null, full = object(role.permissions)['*'] === true;
      const line = ({ key, label, description }) => `<label class="fmst-row"><span class="fmst-row-text"><b${tip(description)}>${esc(label)}</b></span>${own ? `<span class="fmst-switch"><input type="checkbox" role="switch" data-path="held.${esc(coded(key))}" data-as="bool" aria-label="${esc(label)}"><span></span></span>` : `<span class="${allows(role.permissions, key) ? 'fmsd-yes' : 'fmsd-no'}" role="img" aria-label="${esc(allows(role.permissions, key) ? t('yes', 'Yes') : t('no', 'No'))}">${fa(allows(role.permissions, key) ? 'fa-check' : 'fa-minus')}</span>`}</label>`;
      return {
        title:which ? which.get('name') : role.name,
        tools:mine.length === 1 && mine[0] === role.id ? chip(t('yours', 'Yours')) : press('switch', t('switch', 'Switch to this'), {}, role.id),
        html:`<div ${own ? `data-doc="set:${esc(role.id)}"` : ''}>${own ? group('', `<label class="fmst-block"><span class="fmst-label">${esc(t('name', 'Name'))}</span>${input('name', { label:t('name', 'Name'), attrs:'data-needed maxlength="120"' })}</label>${full ? line({ key:'*', label:t('full_access', 'Full access') }) : ''}`) : full ? group('', line({ key:'*', label:t('full_access', 'Full access') })) : ''}${permissions(ctx).map(([name, list]) => group(name || t('other', 'Other'), list.map(line).join(''))).join('')}${foot(press('duplicate', t('duplicate', 'Duplicate'), {}, role.id), own ? press('archive', t('archive', 'Archive'), { tone:'danger' }, role.id) : '')}</div>`
      };
    },
    changed(ctx, which, path, view){ if (path === 'name') view.closest('.fmst').querySelector('[data-title]').textContent = which.get('name'); if (path === 'held.*') ctx.fill(view); },
    async act(ctx, act, hit, view){
      const role = sets(ctx).find((one) => one.id === hit.dataset.id), make = async (body) => { const made = (await workforce().createAccessRole(ctx.org, body)).role; await reload(ctx); return made; };
      if (act === 'create') {
        const name = clean(view.querySelector('[data-name]').value);
        if (!name) { ctx.say('wait', t('name_first', 'Name it first')); view.querySelector('[data-name]').focus(); return; }
        await doing(ctx, hit, async () => { ctx.go('sets', (await make({ name, permissions:{} })).id); });
        return;
      }
      if (!role) return;
      if (act === 'duplicate') await doing(ctx, hit, async () => { if (!role.is_system) await setRecord(ctx, role).flush(); const from = sets(ctx).find((one) => one.id === role.id); ctx.go('sets', (await make({ name:t('copy_of', '{name} copy', { name:from.name }), description:clean(from.description), permissions:{ ...object(from.permissions) } })).id); });
      if (act === 'archive') ctx.confirm(hit, t('archive_sure', 'Archive this set?'), () => doing(ctx, hit, async () => { await setRecord(ctx, role).flush(); await workforce().archiveAccessRole(ctx.org, role.id, sets(ctx).find((one) => one.id === role.id).revision); await reload(ctx); ctx.forget(`set:${role.id}`); ctx.go('sets'); }));
      if (act === 'switch') ctx.confirm(hit, t('switch_sure', 'Replace your permissions?'), async () => {
        if (!await doing(ctx, hit, async () => { await workforce().saveUserProfile(ctx.org, clean(root.__APP?.userId || Portal().currentUser?.id), { access_role_ids:[role.id] }); await reload(ctx).catch(() => null); })) return;
        root.dispatchEvent(new CustomEvent('fm:perms:updated'));
        ctx.refresh();
        ctx.say('wait', t('switched', 'Refresh the page to use it everywhere'));
      });
    }
  });
})(window);

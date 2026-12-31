/* public/libraries/apps/materials/settings-operations.js
 *
 * What the gear on a project's Operations tab has besides calculations and categories (materials/settings-pages.js): the
 * price book and its suppliers (the pages of settings/pricebook.js), the Equipment app, and the crews and subcontractors.
 * In Settings each has a place of its own, so these are only in the Operations window (ctx.options.operations).
 *
 * A page with a setup (GP-73) plays it in the page until the organization has done it (operations.setup.status, the same
 * checklist as Operations' setup cards) and is its settings after. The price book plays its own once, the first time it is
 * opened while that setup is still to do (GP-230). Leaving the page ends the setup playing in it (GP-254).
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit, S = K?.app('materials');
  if (!S || root.FirstMateOperationsPages) return;
  const { esc, clean, array, object, fa, row, group, button, empty } = K;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('materials', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const term = (key, english) => root.Portal?.terminology?.get?.(key, english) || english;
  const has = (id) => (ctx) => ctx.options.operations === true && root.FirstMateMaterialsSettings.sections({ projectId:ctx.project, categories:ctx.options.categories }).includes(id);
  const wait = `<div class="fmst-wait" role="status">${fa('fa-circle-notch fa-spin')}</div>`;

  // ---- Setups -----------------------------------------------------------------------------------------------------------------
  // The guide player of this frame, else of the portal around it (the project window is a frame).
  function guides(){ if (root.FirstMateGuides?.play) return root.FirstMateGuides; try { return root.top?.FirstMateGuides || null; } catch (_) { return null; } }
  /** Plays a setup in the page. The player of the portal around this frame cannot: it plays over the window, hidden meanwhile. */
  async function play(id, host, signal, once = false){
    const player = guides(), again = once ? {} : { replay:true, force:true };
    if (!player) return { status:'unavailable' };
    if (player === root.FirstMateGuides) return player.play(id, { ...again, container:host, signal });
    const over = host.closest('.fm-settings-modal-backdrop');
    if (over) over.style.visibility = 'hidden';
    try { return await player.play(id, again); } finally { if (over) over.style.visibility = ''; }
  }
  /** What the organization has set up, per project (manage_projects); where it cannot be read every page is its settings. */
  const status = (ctx) => ctx.read('setups', async () => {
    if (!ctx.project || root.Portal?.util?.hasPerm?.('manage_projects') !== true) return null;
    try { const answer = await root.PlatformAPI.publication.invoke(ctx.org, 'operations.setup.status', { scope:'project', organizationId:ctx.org, projectId:ctx.project }, {}); return object((answer?.value ?? answer?.result ?? answer)?.setup); } catch (_) { return null; }
  });
  const done = (value) => value === true || value?.complete === true || value?.completed === true;
  // The workforce app is turned on first, with a key of its own each time (a receipt holds the release and the person, FM-619).
  async function startWorkforce(ctx){
    if (!ctx.project) return;
    await root.PlatformAPI.publication.invoke(ctx.org, 'operations.workforce.setup.start', { scope:'project', organizationId:ctx.org, projectId:ctx.project }, {}, { idempotencyKey:`operations.workforce.start:${ctx.org}:${crypto.randomUUID()}` });
    await Promise.all([root.PlatformAPI.capabilities?.load?.(ctx.org, { refresh:true }), root.PlatformAPI.appFlags?.load?.(ctx.org, { refresh:true })]).catch(() => null);
    await root.Portal?.auth?.syncPlatformSession?.()?.catch?.(() => null);
  }
  /**
   * The page with its setup in front: setup { status?, guide, once?, before?(ctx), open?(signal), label }.
   * Whether it is set up is read again after it was played, not taken from how it ended (FM-619).
   */
  function behind(page, setup){
    const seen = (ctx) => (ctx.data.played ||= new Set());
    return { ...page, async draw(ctx, sub){
      const ready = setup.once ? seen(ctx).has(page.id) : done((await status(ctx))?.[setup.status]) || !(await status(ctx)) || ctx.data.skip === page.id;
      if (ready || !guides()) { await page.load?.(ctx); return page.draw(ctx, sub); }
      const first = !seen(ctx).has(page.id);
      return { wide:true, html:`<div class="mts-setup" data-setup>${first ? wait : empty(page.icon, setup.label(), button(t('materials_settings_setup_start', 'Start setup'), 'data-start', { tone:'primary' }))}</div>`, ready(view){
        const host = view.firstElementChild, stop = new AbortController();
        let running = false;
        const run = async () => {
          if (running) return;
          running = true; seen(ctx).add(page.id); host.innerHTML = wait;
          let ended = null;
          try { await setup.before?.(ctx); if (!stop.signal.aborted) ended = await (setup.open?.(stop.signal) || play(setup.guide, host, stop.signal, setup.once)); } catch (error) { ended = { status:'failed', error }; }
          ctx.fresh('setups');
          if (stop.signal.aborted) return;
          if (ended?.status === 'unavailable') ctx.data.skip = page.id;
          if (ended?.status === 'failed') ctx.say('failed', clean(ended.error?.message) || t('materials_settings_setup_unavailable', 'The setup is not available here.'));
          ctx.refresh();
        };
        host.addEventListener('click', (event) => { if (event.target.closest('[data-start]')) void run(); });
        if (first) void run();
        return () => stop.abort();
      } };
    }, load:undefined };
  }

  // ---- The pages ---------------------------------------------------------------------------------------------------------------
  const shared = root.FirstMatePricebookPages;
  S.define({ ...behind(shared.book('pricebook'), { guide:'materials.pricebook_setup.roofing', once:true }), allowed:has('pricebook') });
  S.define({ ...shared.shown('pricebook_shown'), title:() => t('materials_settings_book_shown', 'Prices and costs'), allowed:has('pricebook') });
  S.define({ ...behind(shared.suppliers('suppliers'), { status:'suppliers', guide:'operations.suppliers.setup', open:(signal) => root.FirstMateSupplierColumns?.openSetup?.({ signal }) || null, label:() => t('materials_settings_setup_suppliers', 'Set up your suppliers') }), allowed:has('suppliers') });

  // The Equipment app itself; where it is in the app stays its own (params.routed false).
  const equipment = { id:'equipment', title:() => term('equipment.portal_tab', t('materials_settings_tab_equipment', 'Equipment')), icon:'fa-truck-pickup',
    draw:(ctx) => ({ wide:true, html:`<div class="mts-equipment" data-own-look>${wait}</div>`, ready:(view) => root.FirstMateEmbeddableApps.mount(view.firstElementChild, 'portal.equipment', { orgId:ctx.org, surface:'portal_tab', active:true, params:{ routed:false } }) }) };
  S.define({ ...behind(equipment, { status:'equipment', guide:'operations.equipment.setup', label:() => t('materials_settings_setup_equipment', 'Set up your equipment') }), allowed:has('equipment') });

  // Who does the work, as the workforce setup saved it: what each does, who is on it and how it is paid.
  const pay = (one) => {
    if (!one) return t('materials_settings_workforce_no_pay', 'Pay not set');
    if (!one.simple) return t('set_own_pay_sheet', 'Own pay sheet');
    if (!(Number(one.simple.rate) > 0)) return t('materials_settings_workforce_no_pay', 'Pay not set');
    const per = one.simple.method === 'hourly' ? t('materials_settings_workforce_per_hour', 'per hour') : one.simple.method === 'per_job' ? t('materials_settings_workforce_per_job', 'per job') : /^roof\.(flat_)?squares/.test(clean(one.simple.measurement)) ? t('materials_settings_workforce_per_square', 'per square') : t('materials_settings_workforce_per_foot', 'per foot');
    return `${new Intl.NumberFormat(K.locale(), { style:'currency', currency:'USD', maximumFractionDigits:2 }).format(one.simple.rate)} ${per}`;
  };
  const workforce = { id:'workforce', title:() => term('workforce.settings_tab', t('materials_settings_tab_workforce', 'Crews and Subcontractors')), icon:'fa-users',
    load:(ctx) => ctx.read('workforce', async () => { const answer = await root.PlatformAPI.publication.read(ctx.org, { provider:'workforce-setup', export:'status', target:{ scope:'organization', organizationId:ctx.org } }); ctx.data.workforce = object(answer?.result?.value ?? answer?.value); }),
    draw(ctx){
      const now = ctx.data.workforce, does = new Map(array(now.profile?.services).map((one) => [one.id, one.label]));
      // Only who was given work or pay: a sales team the organization also has is not listed.
      const all = array(now.assignees).filter((one) => array(one.service_ids).length || one.pay);
      const line = (one) => { const crew = one.kind === 'resource_group'; return row({ icon:crew ? 'fa-users' : 'fa-handshake', label:one.name, note:[array(one.service_ids).map((id) => does.get(id) || id).join(', '), crew && one.members ? t('set_people_count', '{count} people', { count:one.members }) : ''].filter(Boolean).join(' · '), control:`<span class="fmst-value">${esc(pay(one.pay))}</span>` }); };
      return { html:all.length ? group('', all.map(line).join('')) : empty('fa-users', t('materials_settings_workforce_empty', 'Nobody is set up to do the work yet.')),
        tools:button(t('set_change', 'Change'), 'data-act="setup"', { icon:'fa-pen' }),
        // Leaving the page, or closing the window, ends the setup that Change plays in it.
        ready:() => () => ctx.data.changing?.abort() };
    },
    async act(ctx, name, hit, view){
      if (name !== 'setup' || ctx.data.changing) return;
      const stop = ctx.data.changing = new AbortController();
      view.classList.add('is-wide'); view.innerHTML = `<div class="mts-setup">${wait}</div>`;
      let ended = null;
      try { await startWorkforce(ctx); ended = await play('operations.workforce.setup', view.firstElementChild, stop.signal); } catch (error) { ended = { status:'failed', error }; }
      if (ctx.data.changing === stop) ctx.data.changing = null; ctx.fresh('setups', 'workforce');
      if (stop.signal.aborted) return;
      await ctx.refresh();
      if (['unavailable', 'failed'].includes(ended?.status)) ctx.say('failed', clean(ended.error?.message) || t('materials_settings_workforce_unavailable', 'The setup is not available here.'));
    } };
  S.define({ ...behind(workforce, { status:'workforce', guide:'operations.workforce.setup', before:startWorkforce, label:() => t('materials_settings_workforce_start', 'Set up who does the work') }), allowed:has('workforce') });

  const style = document.createElement('style');
  style.textContent = `.mts-setup{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;overflow:auto}.mts-setup>.fmst-empty>i{color:var(--fmst-ink)}
    .mts-equipment{position:absolute;inset:0;overflow:auto}`;
  document.head.append(style);
  root.FirstMateOperationsPages = true;
})(window);

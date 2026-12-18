/* libraries/flows/blocks/module.js
 * Renderer for `module` (server: v1/flows/blocks/module.ts): a step's own code, an ES module under /libraries/ on this
 * site, mounted with the setup-step module contract (docs/architecture/setup-steps.md, "Steps with their own code";
 * docs/architecture/flows.md, "The block registry"). Moved here from guided-setup.js unchanged in behaviour:
 *
 * - `src`: the module's path (a setup step's `module`, `?v=` allowed), or
 * - `legacy_widget`: an id in FLOW_MODULES (every setup's code, below: the module kind's allow list), or a widget the
 *   host registered (`ctx.legacyWidget(id)`, FirstMateGuidedSetup.registerWidget).
 *
 * The module exports `mount(el, ctx)` (or `mountWidget(id, el, ctx)`) and returns `{ valid(), hint(), summary(),
 * answer(), escape(), destroy() }`; a module whose step has pages of its own adds `handlesNavigation`, `back()` and
 * `backDepth()`. Mounting records the styles the module added, so a live edit takes them out before the new copy puts
 * its own in; the place a module kept (`ctx.place.keep`) before a live edit redrew it comes back as
 * `ctx.place.restored`. `ctx.mountStep(el, path, context)` mounts another step module inside this one through the same
 * loader (the workforce setup's who page).
 *
 * Editing live (docs/architecture/guided-experiences.md, "Editing a setup live"): the live layer (live-assets.js) hands
 * every changed script to `__fmHotHandlers`. A module a player shows is imported again and the player redraws its step
 * where it was; one not on screen is dropped from the cache, so the next step that needs it loads the new copy. Players
 * say what they show through `FirstMateFlows.moduleHosts` (`{ uses(key), redraw() }`).
 */
(function(){
  const root = window, F = root.FirstMateFlows;
  if (!F?.registerBlock || F.moduleHosts) return;
  const document = root.document;
  const clean = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  // Paths in FLOW_MODULES are relative to the setups' folder, as they were in guided-setup.js.
  const here = (() => { try { return document.currentScript?.src ? new URL(document.currentScript.src) : null; } catch (_) { return null; } })();
  const base = here ? new URL('../../guided-experiences/guided-setup.js', here).href : new URL('/libraries/guided-experiences/guided-setup.js', location.href).href;
  const Lg = (key, fallback) => root.FirstMateGuides?.L ? root.FirstMateGuides.L(key, fallback) : fallback;

  /**
   * Every setup's code, by the widget id an experience's step names: the ONE list (with a step's own `module` path, the
   * only way a setup step is drawn), and the `module` kind's allow list for `legacy_widget`. Each entry is one ES module
   * loaded through loadStepModule, swapped in place by a live edit, and saying where it is through ctx.place.
   * `pages: false` is a step of one page; otherwise the module has pages of its own, walked by Back and the phone's back
   * (`handlesNavigation`). Add a setup here, never as its own widget, loader or inline code in a player.
   * - operations-*: the Operations workflow (its first page is as tall as it is; the workflow and the ready page fill;
   *   the proposal setup before a first proposal is one page).
   * - comms-setup (FM-491, FM-510, GP-138), appointments-setup (FM-515, GP-85), equipment-setup (GP-15),
   *   workforce-setup (GP-28; a pay sheet calls the agent in), sales-team-setup (GP-144), team-setup (GP-176, the same module for any other role).
   * - the price book setup's steps (pricebook-setup.js).
   * - the supplier setup's steps (supplier-setup.js, GP-246).
   * The server keeps the same ids (v1/flows/blocks/module.ts FLOW_MODULE_IDS); tests/setup-modules-contract checks both.
   */
  const FLOW_MODULES = {
    // Flows phase 4: the Operations pages draw their buttons in the sheet's footer (the workflow's Previous, Next and
    // deliverables, the ready page's last row); none hides the footer.
    'operations-path': { path: './operations-setup.js?v=20261128-lift', fill: false, pages: false },
    // Before a first proposal: the proposal setup the Docs tab plays too (proposal-setup.js, GP-221).
    'operations-proposal-setup': { path: './operations-setup.js?v=20261128-lift', pages: false },
    'operations-document': { path: './operations-setup.js?v=20261128-lift', fill: true, pages: false },
    // The ready step is as tall as its cards (GP-247): filling the sheet left a gap above its button.
    'operations-ready': { path: './operations-setup.js?v=20261128-lift', fill: false, pages: false },
    'comms-setup': { path: './comms-setup.js?v=20261218-gp676e' },
    // Flows phase 2, "Host footer": the same pages, every row of buttons (and registration's, the domain workflow's) in
    // the sheet's footer; its pages are choices, so they stay one step.
    'comms-hub': { path: './comms-setup.js?v=20261218-gp676e', pages: false },
    'appointments-setup': { path: './appointments-setup.js?v=20261218-gp676e' },
    // Lifted into flow steps (flows phase 2): one step per chosen kind (`each`), the business phone offer (passed when no
    // text is wanted or texting is ready), the finish; Back, Continue and their second buttons in the sheet's footer.
    'appointments-kind': { path: './appointments-setup.js?v=20261218-gp676e', pages: false },
    'appointments-texting': { path: './appointments-setup.js?v=20261218-gp676e', pages: false },
    'appointments-done': { path: './appointments-setup.js?v=20261218-gp676e', pages: false },
    'equipment-setup': { path: './equipment-setup.js?v=20261127-lift2' },
    // Lifted into flow steps (flows phase 2): each page a step, its Back and Continue in the sheet's footer.
    'equipment-locations': { path: './equipment-setup.js?v=20261127-lift2', pages: false },
    'equipment-kinds': { path: './equipment-setup.js?v=20261127-lift2', pages: false },
    'equipment-units': { path: './equipment-setup.js?v=20261127-lift2', pages: false },
    'equipment-done': { path: './equipment-setup.js?v=20261127-lift2', pages: false },
    'workforce-setup': { path: './workforce-setup.js?v=20261127-lift' },
    // Lifted into flow steps (flows phase 2): each page a step, its Back, Continue and "Not now" in the sheet's footer;
    // a page with nothing to ask is passed (`applies`).
    'workforce-who': { path: './workforce-setup.js?v=20261127-lift', pages: false },
    'workforce-count': { path: './workforce-setup.js?v=20261127-lift', pages: false },
    'workforce-work': { path: './workforce-setup.js?v=20261127-lift', pages: false },
    'workforce-pay': { path: './workforce-setup.js?v=20261127-lift', pages: false },
    'workforce-invite': { path: './workforce-setup.js?v=20261127-lift', pages: false },
    'workforce-see': { path: './workforce-setup.js?v=20261127-lift', pages: false },
    'workforce-done': { path: './workforce-setup.js?v=20261127-lift', pages: false },
    'sales-team-setup': { path: './sales-team-setup.js?v=20261127-lift2' },
    'team-setup': { path: './sales-team-setup.js?v=20261127-lift2' },
    // Lifted into flow steps (flows phase 2): each page a step, its Back and Save in the sheet's footer.
    'sales-team-people': { path: './sales-team-setup.js?v=20261127-lift2', pages: false },
    'sales-team-done': { path: './sales-team-setup.js?v=20261127-lift2', pages: false },
    'team-people': { path: './sales-team-setup.js?v=20261127-lift2', pages: false },
    'team-done': { path: './sales-team-setup.js?v=20261127-lift2', pages: false },
    // The price book setup: one page per step, its answers the player's selections.
    'roof-types': { path: './pricebook-setup.js?v=20261125-gp231', fill: true, pages: false },
    'brand-cards': { path: './pricebook-setup.js?v=20261125-gp231', fill: true, pages: false },
    'material-defaults': { path: './pricebook-setup.js?v=20261125-gp231', pages: false },
    'default-material': { path: './pricebook-setup.js?v=20261125-gp231', fill: true, pages: false },
    'supplier-columns': { path: './pricebook-setup.js?v=20261125-gp231', fill: true, pages: false },
    'labor-assignees': { path: './pricebook-setup.js?v=20261125-gp231', pages: false },
    // The supplier setup (GP-246): the same steps as Settings › Suppliers, one page each.
    'supplier-pick': { path: './supplier-setup.js?v=20261125-gp246', pages: false },
    'supplier-products': { path: './supplier-setup.js?v=20261125-gp246', pages: false },
    'supplier-ordering': { path: './supplier-setup.js?v=20261125-gp246', pages: false }
  };

  // Every step module, by its path (no query): the loaded module, and the <style> elements it put in the page, so a
  // live change to the file can be imported again and drawn in place (hotModule below).
  const stepModules = new Map(), moduleStyles = new Map();
  const modulePath = (path) => { try { return new URL(clean(path), base).pathname.replace(/^\//, ''); } catch (_) { return ''; } };
  function loadStepModule(path, fresh){
    const url = new URL(clean(path), base);
    if (url.origin !== new URL(base).origin || !url.pathname.startsWith('/libraries/')) return Promise.reject(new Error(Lg('gx_ui_widget_missing', 'This step cannot be shown here.')));
    const key = url.pathname.replace(/^\//, '');
    // A live change imports the file again under a new URL (the live layer serves it whatever the query).
    if (fresh) url.searchParams.set('hot', String(fresh).slice(0, 12) + '-' + Date.now().toString(36));
    if (fresh || !stepModules.has(key)) stepModules.set(key, import(url.href).catch((error) => { stepModules.delete(key); throw error; }));
    return stepModules.get(key);
  }
  function mountModule(el, ctx, path, { id = '' } = {}){
    let disposed = false, handle = null;
    ctx = { ...ctx, mountStep: (target, nested, context) => mountModule(target, { ...ctx, place: null, ...object(context) }, nested) };
    const key = modulePath(path);
    el.dataset.gxModule = key;
    el.innerHTML = `<div class="gxs-module-loading"><span class="gxs-spin" aria-hidden="true"></span></div>`;
    const before = new Set(document.querySelectorAll('style'));
    loadStepModule(path).then((module) => {
      if (disposed) return;
      el.innerHTML = '';
      const mount = id && typeof module.mountWidget === 'function' ? (target, context) => module.mountWidget(id, target, context) : (module.mount || module.default);
      handle = mount?.(el, ctx) || {};
      const added = [...document.querySelectorAll('style')].filter((style) => !before.has(style));
      if (added.length) moduleStyles.set(key, added);
      ctx.change({});
    }).catch((error) => {
      if (disposed) return;
      console.warn('A setup step could not load its module.', error);
      el.innerHTML = `<p class="gxs-module-error" role="alert">${esc(Lg('gx_ui_step_load_failed', 'This step didn’t load. Close the setup and try again.'))}</p>`;
    });
    return {
      // Continue waits for the step's code to say its answer is complete.
      valid: () => !!handle && handle.valid?.() !== false,
      hint: () => handle?.hint?.() || '',
      summary: () => handle?.summary?.() || '',
      answer: () => handle?.answer?.(),
      escape: () => handle?.escape?.() === true,
      // A module with steps of its own (the Operations workflow, the document setup's price uploads) is its own
      // navigation: the sheet's footer hides, and Back and the phone's back walk its steps first. A step whose pages
      // draw their buttons in the footer (ctx.footer, "Host footer") does not hide it.
      handlesNavigation: () => handle?.handlesNavigation === true,
      back: () => handle?.back?.() === true,
      backDepth: () => Math.max(0, Number(handle?.backDepth?.()) || 0),
      // A page lifted into the style's footer (flows phase 2): what its primary does before the step is left, and its
      // labels. `commit()` may return a promise; a throw keeps the step with the reason.
      commit: () => handle?.commit?.(),
      // The page's own Skip (`nav().skip` names it): its answer instead of Continue's.
      skip: () => handle?.skip?.(),
      nav: () => handle?.nav?.() || null,
      // A host that keeps every step mounted (the New appointment pop-up, GP-325): the step is shown, its view of the
      // shared state is redrawn, focus goes where the page wants it (true: it did), a footer action of the page ran.
      enter: () => handle?.enter?.(),
      refresh: () => handle?.refresh?.(),
      focus: () => handle?.focus?.() === true,
      action: (id) => handle?.action?.(id),
      destroy(){ disposed = true; handle?.destroy?.(); }
    };
  }

  /** What a module block needs before it is mounted: whether it fills the step, and whether it has pages of its own. */
  function info(block, legacyWidget){
    const id = clean(block?.legacy_widget);
    if (id && FLOW_MODULES[id]) return { fill: !!FLOW_MODULES[id].fill, pages: FLOW_MODULES[id].pages !== false };
    if (id) { const widget = legacyWidget?.(id); return { fill: !!widget?.fill, pages: !!widget?.handlesNavigation, missing: !widget }; }
    return { fill: !!block?.fill, pages: false };
  }

  /**
   * Whether the step applies now (flows phase 2: a page with nothing to ask is passed in the direction of travel): the
   * module's own `applies(id, ctx, direction)` export, or a registered widget's `applies(ctx, direction)`; true when it
   * says nothing. `ctx` is `{ step, options, selections, read, orgId, where, L }`; `direction` is 1 going on, -1 going back.
   */
  async function applies(block, ctx, direction){
    const id = clean(block?.legacy_widget);
    if (id && !FLOW_MODULES[id]) { const widget = ctx?.legacyWidget?.(id); return typeof widget?.applies === 'function' ? widget.applies(ctx, direction) !== false : true; }
    const path = id ? FLOW_MODULES[id].path : block?.src;
    if (!path) return true;
    const module = await loadStepModule(path);
    return typeof module?.applies === 'function' ? (await module.applies(id, ctx, direction)) !== false : true;
  }

  F.registerBlock('module', {
    info, applies,
    mount(el, ctx){
      const block = ctx.block || {}, id = clean(block.legacy_widget);
      if (id && FLOW_MODULES[id]) return mountModule(el, ctx, FLOW_MODULES[id].path, { id });
      if (id) {
        const widget = ctx.legacyWidget?.(id);
        if (!widget) { el.textContent = Lg('gx_ui_widget_missing', 'This step cannot be shown here.'); return null; }
        return widget.render(el, ctx);
      }
      return mountModule(el, ctx, block.src);
    }
  });

  const hosts = new Set();
  async function hotModule(path){
    const key = String(path || '').replace(/^\//, '');
    if (!stepModules.has(key)) return false;
    const showing = [...hosts].filter((player) => player.uses(key));
    moduleStyles.get(key)?.forEach((style) => style.remove());
    moduleStyles.delete(key);
    if (!showing.length) { stepModules.delete(key); return true; }
    await loadStepModule('/' + key, Date.now().toString(36)).catch(() => null);
    for (const player of showing) player.redraw();
    return true;
  }
  try { (root.__fmHotHandlers = root.__fmHotHandlers || []).push(hotModule); } catch (_) {}
  F.moduleHosts = hosts;
  F.FLOW_MODULES = FLOW_MODULES;
})();

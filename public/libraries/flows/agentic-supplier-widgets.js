/* libraries/flows/agentic-supplier-widgets.js
 * The agentic supplier setup's widgets (GP-575; flow_template/suppliers_setup, docs/architecture/guided-experiences.md,
 * "Supplier setup"): the widget source `suppliers` for the agentic player (agentic.js loads this file before the
 * conversation draws). `config.section`:
 *
 *   picker    Where do you get your materials? The suggested suppliers (researched distributors and stores) as pills,
 *             any other typed in ("Joe down the street"), and the ones already saved. Save adds the new ones through
 *             operations.suppliers.setup.apply and says who they buy from as the person. Read through suppliers-setup.status.
 *   prices    A supplier's price list: Settings › Suppliers' own Products and costs tab (apps/settings/suppliers.js,
 *             layout `setup`), with every supplier as a pill, adding products, typing costs and reading a price sheet,
 *             every row reviewed before it is kept. A render's `set.supplier_id` opens that supplier.
 *   ordering  How each one takes orders: the same editor's Ordering and delivery and Details tabs (order email,
 *             delivery fee, branches, phone, address).
 * The agent changes suppliers with its own tools (materials/suppliers-assistant.ts), which push a render: every open
 * widget of the section reads again.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticSupplierWidgets) return;
  const VERSION = '20261207-gp575';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  const same = (a, b) => text(a).toLowerCase() === text(b).toLowerCase();
  const initials = (name) => text(name).split(/\s+/).filter((word) => /^[A-Za-z0-9]/.test(word)).slice(0, 2).map((word) => word[0].toUpperCase()).join('') || '?';
  const MAX = 20;
  const SCRIPT_SRC = text(document.currentScript?.src);

  function injectStyles(){
    if (document.getElementById('fmasu-css')) return;
    const style = document.createElement('style'); style.id = 'fmasu-css';
    style.textContent = `
.fmasu{display:flex;flex-direction:column;gap:14px;padding:4px 2px 12px;color:#101828;font-size:14px;min-width:0}
.fmasu h3{margin:0;font-size:15px;font-weight:750}
.fmasu h4{margin:4px 0 0;font-size:13px;font-weight:700;color:#344054}
.fmasu p{margin:0;color:#475467;line-height:1.5}
.fmasu-state{display:flex;align-items:center;gap:10px;min-height:120px;justify-content:center;color:#475467;text-align:center}
.fmasu-spin{width:18px;height:18px;border-radius:50%;border:2px solid #d0d5dd;border-top-color:var(--primary,#d93025);animation:fmasuSpin .8s linear infinite;flex:none}
@keyframes fmasuSpin{to{transform:rotate(360deg)}}
.fmasu-pills{display:flex;flex-wrap:wrap;gap:8px}
.fmasu-pill{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 14px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;font:inherit;font-size:13px;font-weight:650;color:#344054;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.fmasu-pill:hover:not(:disabled){border-color:#98a2b3}
.fmasu-pill i{width:9px;height:9px;border-radius:50%;background:var(--brand,#475467)}
.fmasu-pill[aria-pressed=true]{border-color:var(--brand,var(--primary,#d93025));background:var(--brand,var(--primary,#d93025));color:#fff}.fmasu-pill[aria-pressed=true] i{background:#fff}
.fmasu-pill:disabled{cursor:default;opacity:.75}
.fmasu-pill:focus-visible,.fmasu-btn:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
.fmasu-own{display:flex;gap:8px}
.fmasu-own input{flex:1 1 auto;min-width:0;height:40px;border:1px solid #d0d5dd;border-radius:10px;padding:0 12px;font:inherit;font-size:14px;outline:none}
.fmasu-own input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.14)}
.fmasu-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:38px;padding:0 14px;border:1px solid #d0d5dd;border-radius:10px;background:#fff;font:inherit;font-size:13px;font-weight:650;color:#344054;cursor:pointer;white-space:nowrap}
.fmasu-btn:hover:not(:disabled){background:#f9fafb}
.fmasu-btn.primary{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fmasu-btn.primary:hover:not(:disabled){filter:brightness(.95);background:var(--primary,#d93025)}
.fmasu-btn:disabled{opacity:.55;cursor:default}
.fmasu-chosen{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px}
.fmasu-card{display:flex;align-items:center;gap:10px;padding:11px 12px;border:1px solid #e4e7ec;border-top:3px solid var(--brand,#475467);border-radius:12px;background:#fff;min-width:0}
.fmasu-mark{flex:none;width:34px;height:34px;border-radius:9px;background:var(--brand,#475467);color:#fff;display:grid;place-items:center;font-size:12px;font-weight:800;overflow:hidden}
.fmasu-mark img{width:100%;height:100%;object-fit:contain;background:#fff}
.fmasu-card div{flex:1;min-width:0}.fmasu-card strong{display:block;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fmasu-card small{display:block;font-size:12px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmasu-card button{flex:none;width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:#98a2b3;font-size:16px;cursor:pointer}.fmasu-card button:hover{background:#f2f4f7;color:#344054}
.fmasu-empty{display:flex;align-items:center;gap:10px;padding:14px;border:1px dashed #d0d5dd;border-radius:12px;color:#667085;font-size:13px}
.fmasu-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.fmasu-error{color:#b42318!important;font-size:13px}
.fmasu-error:empty{display:none}
.fmasu-editor{flex:1 1 auto;min-height:320px;display:flex;flex-direction:column}
.fmasu-editor>.sup{height:auto;min-height:0}
.fmasu-changed{animation:fmasuFlash 1.2s ease}
@keyframes fmasuFlash{0%{background:rgba(var(--primary-rgb,217,48,37),.10)}100%{background:transparent}}
@media(max-width:560px){.fmasu-own .fmasu-btn{padding:0 12px}.fmasu-chosen{grid-template-columns:1fr}}
@media(prefers-reduced-motion:reduce){.fmasu *{animation:none!important}}`;
    document.head.append(style);
  }

  // ---- The publication layer and the materials libraries, as the portal has them.
  const api = () => root.PlatformAPI || root.parent?.PlatformAPI || null;
  async function read(orgId){
    const P = api();
    if (!P?.publication?.read) throw new Error(t('agentic_suppliers_unavailable', 'Suppliers can’t be loaded here.'));
    const result = await P.publication.read(orgId, { provider:'suppliers-setup', export:'status', target:{ scope:'organization', organizationId:orgId } });
    const value = result?.result ?? result;
    if (value?.status && value.status !== 'ready') throw new Error(text(value.message) || t('agentic_suppliers_read_failed', 'Your suppliers couldn’t be loaded.'));
    return object(value?.value);
  }
  async function invoke(orgId, action, input){
    const P = api();
    if (!P?.publication?.invoke) throw new Error(t('agentic_suppliers_unavailable_save', 'Suppliers can’t be saved here.'));
    return P.publication.invoke(orgId, action, { scope:'organization', organizationId:orgId }, input, { idempotencyKey:`${action}:${Date.now()}:${Math.random().toString(36).slice(2)}` });
  }
  const loading = new Map();
  function loadBeside(file, ready){
    if (ready()) return Promise.resolve();
    if (!loading.has(file)) loading.set(file, new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      try { tag.src = new URL(file, SCRIPT_SRC || `${location.origin}/libraries/flows/agentic-supplier-widgets.js`).href; } catch (_) { tag.src = `/libraries/${file.replace(/^\.\.\//, '')}`; }
      tag.onload = () => (ready() ? resolve() : (loading.delete(file), reject(new Error(t('agentic_suppliers_editor_failed', 'The supplier editor could not load.')))));
      tag.onerror = () => { loading.delete(file); reject(new Error(t('agentic_suppliers_editor_failed', 'The supplier editor could not load.'))); };
      document.head.appendChild(tag);
    }));
    return loading.get(file);
  }
  /** What Settings › Suppliers needs: the materials API, the price book and the supplier editor itself. */
  const pricebook = () => root.FirstMatePricebook || root.Portal?.modules?.pricebook || null;
  const loadEditor = () => Promise.all([
    loadBeside('../materials-api/materials-api.js', () => !!root.MaterialsAPI?.suppliers),
    loadBeside('../pricebook/firstmate-pricebook.js', () => !!pricebook())
  ]).then(() => loadBeside('../apps/settings/suppliers.js?v=20261125-gp246', () => !!root.FirstMateSupplierSettings));
  const toast = (title, body, ok) => { try { (root.Portal?.ui?.showToast || root.top?.Portal?.ui?.showToast)?.(title, body, ok); } catch (_) {} };

  // ---- Where do you get your materials?
  function mountPicker(el, ctx){
    injectStyles();
    const orgId = text(ctx.orgId);
    let gone = false, status = null, chosen = [], busy = false, error = '', flash = false;
    const saved = () => array(status?.suppliers);
    const suggested = () => array(status?.suggestions).filter((entry) => text(entry.name));
    const presetOf = (name) => suggested().find((entry) => same(entry.name, name));
    const brand = (name) => text(presetOf(name)?.color) || '#475467';
    const fresh = () => chosen.filter((name) => !saved().some((row) => same(row.name, name)));
    function add(name){
      name = text(name).replace(/[<>]/g, '').slice(0, 200);
      if (!name || saved().some((row) => same(row.name, name)) || chosen.some((entry) => same(entry, name)) || saved().length + fresh().length >= MAX) return;
      chosen.push(name); error = ''; draw();
    }
    function remove(name){ chosen = chosen.filter((entry) => !same(entry, name)); draw(); }
    function card(name, row){
      const facts = row
        ? [row.products ? t('agentic_suppliers_products', '{n} products', { n:row.products }) : t('agentic_suppliers_no_products', 'No products yet'), text(row.order_email)].filter(Boolean).join(' · ')
        : t('agentic_suppliers_new', 'New: not saved yet');
      return `<div class="fmasu-card" style="--brand:${esc(brand(name))}"><span class="fmasu-mark" aria-hidden="true">${esc(initials(name))}</span><div><strong title="${esc(name)}">${esc(name)}</strong><small>${esc(facts)}</small></div>${row ? '' : `<button type="button" data-remove="${esc(name)}" aria-label="${esc(t('agentic_suppliers_remove', 'Remove {name}', { name }))}">&times;</button>`}</div>`;
    }
    function draw(){
      if (gone) return;
      if (!status) { el.innerHTML = `<div class="fmasu"><div class="fmasu-state"><span class="fmasu-spin" aria-hidden="true"></span>${esc(t('agentic_suppliers_loading', 'Loading your suppliers…'))}</div></div>`; return; }
      const list = [...saved().map((row) => [row.name, row]), ...fresh().map((name) => [name, null])];
      const pending = fresh().length;
      el.innerHTML = `<div class="fmasu ${flash ? 'fmasu-changed' : ''}">
        <h3>${esc(t('agentic_suppliers_pick_title', 'Where do you get your materials?'))}</h3>
        <p>${esc(t('agentic_suppliers_pick_lead', 'Pick the suppliers you buy from, or type the name of anyone else, even a person.'))}</p>
        ${suggested().length ? `<div class="fmasu-pills">${suggested().map((entry) => {
          const isSaved = saved().some((row) => same(row.name, entry.name)), on = isSaved || chosen.some((name) => same(name, entry.name));
          return `<button type="button" class="fmasu-pill" data-pill="${esc(entry.name)}" style="--brand:${esc(text(entry.color) || '#475467')}" aria-pressed="${on}" ${isSaved || busy ? 'disabled' : ''} title="${esc(text(entry.regions))}"><i aria-hidden="true"></i>${esc(entry.name)}</button>`;
        }).join('')}</div>` : ''}
        <form class="fmasu-own" data-own><input name="name" maxlength="200" autocomplete="off" placeholder="${esc(t('agentic_suppliers_type_own', 'Another supplier? Type it and press Enter'))}" aria-label="${esc(t('agentic_suppliers_name', 'Supplier name'))}" ${busy ? 'disabled' : ''}><button type="submit" class="fmasu-btn" ${busy ? 'disabled' : ''}><i class="fas fa-plus" aria-hidden="true"></i>${esc(t('agentic_suppliers_add', 'Add'))}</button></form>
        <h4>${esc(list.length ? t('agentic_suppliers_chosen', 'Your suppliers ({n})', { n:list.length }) : t('agentic_suppliers_chosen_none', 'Your suppliers'))}</h4>
        ${list.length ? `<div class="fmasu-chosen">${list.map(([name, row]) => card(name, row)).join('')}</div>` : `<div class="fmasu-empty"><i class="fas fa-truck-ramp-box" aria-hidden="true"></i>${esc(t('agentic_suppliers_none', 'None yet. Pick one above or type its name.'))}</div>`}
        <p class="fmasu-error" role="alert">${esc(error)}</p>
        <div class="fmasu-foot"><button type="button" class="fmasu-btn primary" data-save ${busy || (!pending && !saved().length) ? 'disabled' : ''}>${busy ? `<span class="fmasu-spin" aria-hidden="true"></span>` : '<i class="fas fa-check" aria-hidden="true"></i>'}${esc(pending ? t('agentic_suppliers_save', 'Save {n} {suppliers}', { n:pending, suppliers:pending === 1 ? t('agentic_suppliers_one', 'supplier') : t('agentic_suppliers_many', 'suppliers') }) : t('agentic_suppliers_thats_all', 'That’s everyone'))}</button></div>
      </div>`;
      flash = false;
    }
    async function save(){
      if (busy) return;
      const names = fresh();
      if (!names.length) {
        if (saved().length) ctx.say?.(t('agentic_suppliers_say_all', 'That’s everyone I buy from.'));
        return;
      }
      busy = true; error = ''; draw();
      try {
        await invoke(orgId, 'operations.suppliers.setup.apply', { suppliers:names.map((name) => ({ name })) });
        status = await read(orgId); chosen = [];
        busy = false; draw();
        const all = saved().map((row) => row.name);
        ctx.say?.(t('agentic_suppliers_say_saved', 'I buy from {names}.', { names:all.length > 1 ? `${all.slice(0, -1).join(', ')} ${t('agentic_suppliers_and', 'and')} ${all.at(-1)}` : all[0] || names.join(', ') }), { suppliers_saved:String(names.length) });
      } catch (failure) { busy = false; error = text(failure?.message) || t('agentic_suppliers_save_failed', 'That didn’t save. Try again.'); draw(); }
    }
    el.addEventListener('click', (event) => {
      const pill = event.target.closest('[data-pill]');
      if (pill) { const name = pill.dataset.pill; if (chosen.some((entry) => same(entry, name))) remove(name); else add(name); return; }
      const gone = event.target.closest('[data-remove]'); if (gone) { remove(gone.dataset.remove); return; }
      if (event.target.closest('[data-save]')) void save();
    });
    el.addEventListener('submit', (event) => {
      if (!event.target.matches('[data-own]')) return;
      event.preventDefault();
      add(event.target.elements.name.value); el.querySelector('[data-own] input')?.focus();
    });
    function load(changed){
      read(orgId).then((next) => { status = next; chosen = chosen.filter((name) => !saved().some((row) => same(row.name, name))); flash = !!changed; draw(); },
        (failure) => { if (!gone) el.innerHTML = `<div class="fmasu"><p class="fmasu-error">${esc(text(failure?.message))}</p></div>`; });
    }
    draw(); load(false);
    return { refresh(){ load(true); }, destroy(){ gone = true; } };
  }

  // ---- A supplier's price list, or how it takes orders: Settings › Suppliers' own editor.
  function mountEditor(el, ctx, tabs){
    injectStyles();
    const orgId = text(ctx.orgId);
    let gone = false, handle = null, ids = [];
    const wanted = (render) => text(object(render?.set).supplier_id);
    let current = wanted(ctx.render);
    el.innerHTML = `<div class="fmasu"><div class="fmasu-state"><span class="fmasu-spin" aria-hidden="true"></span>${esc(t('agentic_suppliers_loading', 'Loading your suppliers…'))}</div></div>`;
    const fail = (failure) => { if (!gone) el.innerHTML = `<div class="fmasu"><p class="fmasu-error" role="alert">${esc(text(failure?.message) || t('agentic_suppliers_read_failed', 'Your suppliers couldn’t be loaded.'))}</p></div>`; };
    async function draw(){
      const [status] = await Promise.all([read(orgId), loadEditor()]);
      if (gone) return;
      ids = array(status.suppliers).map((row) => text(row.id)).filter(Boolean);
      if (!ids.length) {
        handle?.destroy?.(); handle = null;
        el.innerHTML = `<div class="fmasu"><div class="fmasu-empty"><i class="fas fa-truck-ramp-box" aria-hidden="true"></i>${esc(t('agentic_suppliers_none_saved', 'No suppliers saved yet. Add one first.'))}</div></div>`;
        return;
      }
      const book = pricebook();
      book?.configure?.({ currentOrganizationId:() => orgId });
      handle?.destroy?.();
      el.innerHTML = `<div class="fmasu fmasu-editor"></div>`;
      handle = root.FirstMateSupplierSettings.mount(el.firstElementChild, { orgId, pricebook:book, layout:'setup', supplierIds:ids, tabs, selectedId:ids.includes(current) ? current : '', toast });
    }
    // The person switching suppliers in the editor: a later redraw keeps the one they were on.
    el.addEventListener('click', (event) => { const pill = event.target.closest('[data-sup-open]'); if (pill) current = pill.dataset.supOpen; });
    draw().catch(fail);
    return {
      async refresh(render){
        const id = wanted(render);
        if (id) current = id;
        // A supplier the agent just added is not among the editor's pills yet: mount it again with every supplier.
        try {
          const status = await read(orgId);
          const now = array(status.suppliers).map((row) => text(row.id)).filter(Boolean);
          if (!handle || now.join(',') !== ids.join(',')) { await draw(); return; }
          await handle.reload?.();
          if (current) handle.select?.(current);
        } catch (failure) { fail(failure); }
      },
      async destroy(){ gone = true; try { await handle?.flush?.(); } catch (_) {} handle?.destroy?.(); }
    };
  }

  const sectionOf = (ref) => text(object(ref?.config).section) || 'picker';
  const handles = new Set();
  const SOURCES = {
    suppliers:{
      mount(element, ctx){
        const section = sectionOf(ctx?.widget);
        const handle = section === 'prices' ? mountEditor(element, ctx, ['products'])
          : section === 'ordering' ? mountEditor(element, ctx, ['ordering', 'details'])
            : mountPicker(element, ctx);
        const entry = { ...handle, section, destroy(){ handles.delete(entry); handle.destroy?.(); } };
        handles.add(entry);
        return entry;
      },
      // The agent changed suppliers (materials/suppliers-assistant.ts pushes a render with `set`): every open widget of the
      // section reads again, the price list opening the supplier it names.
      apply(render, ctx){ for (const entry of handles) if (entry.section === sectionOf(ctx?.widget)) entry.refresh?.(render); }
    }
  };

  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticSupplierWidgets = { version:VERSION, sources:SOURCES };
})(window);

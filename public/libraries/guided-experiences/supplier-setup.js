// The supplier setup's steps (guided experience `operations.suppliers.setup`, GP-246, docs/architecture/guided-experiences.md).
// It plays from Operations' Suppliers card, the Operations settings' Suppliers tab until suppliers are set up, and the
// Order Materials window's "Choose supplier" tag. Three steps of one page each, the same as Settings › Suppliers:
//   supplier-pick       where the materials come from: the researched suppliers (the step's options, library data) as
//                       pills, any other typed in, and the suppliers already saved
//   supplier-products   what each one carries and what it costs: Settings' own Products and costs tab
//                       (apps/settings/suppliers.js), with adding products and a price sheet read and reviewed there
//   supplier-ordering   where orders are emailed, delivery fees, locations and details: Settings' own tabs
// A supplier picked on the first step is saved when the second one opens, through the published supplier writer
// (suppliers.supplier.save) as the person; everything after saves as it is typed, through the same writer Settings
// uses. The completion (operations.suppliers.setup.apply) reads the names picked, which are saved by then.
const array = (value) => Array.isArray(value) ? value : [];
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const clean = (value) => String(value ?? '').trim();
const initials = (name) => clean(name).split(/\s+/).filter((word) => /^[A-Za-z0-9]/.test(word)).slice(0, 2).map((word) => word[0].toUpperCase()).join('') || '?';
const MAX = 20;

const css = `
.gxsu{display:flex;flex-direction:column;gap:14px;min-width:0;color:#101828}
.gxsu p{margin:0;color:#475467;line-height:1.5}
.gxsu-pills{display:flex;flex-wrap:wrap;gap:8px}
.gxsu-pill{display:inline-flex;align-items:center;gap:8px;height:38px;padding:0 15px;border:1px solid #d0d5dd;border-radius:999px;background:#fff;font:inherit;font-size:13.5px;font-weight:650;color:#344054;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
.gxsu-pill:hover{border-color:#98a2b3}
.gxsu-pill i{width:9px;height:9px;border-radius:50%;background:var(--brand,#475467)}
.gxsu-pill[aria-pressed=true]{border-color:var(--brand,var(--primary,#d93025));background:var(--brand,var(--primary,#d93025));color:#fff}.gxsu-pill[aria-pressed=true] i{background:#fff}
.gxsu-own{display:flex;gap:8px}
.gxsu-input{flex:1 1 auto;min-width:0;height:42px;border:1px solid #d0d5dd;border-radius:11px;background:#fff;padding:0 12px;font:inherit;font-size:14px;color:#101828;outline:none;transition:border-color .15s,box-shadow .15s}
.gxsu-input:focus{border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.14)}
.gxsu-btn{flex:none;height:42px;display:inline-flex;align-items:center;gap:7px;padding:0 16px;border:1px solid #d0d5dd;border-radius:11px;background:#fff;font:inherit;font-size:13.5px;font-weight:650;color:#344054;cursor:pointer}
.gxsu-btn:hover{background:#f9fafb}
.gxsu h3{margin:4px 0 0;font-size:13px;font-weight:700;color:#344054}
.gxsu-chosen{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.gxsu-card{display:flex;align-items:center;gap:10px;padding:12px;border:1px solid #e4e7ec;border-top:3px solid var(--brand,#475467);border-radius:12px;background:#fff;animation:gxsu-in .25s cubic-bezier(.2,.8,.25,1) both}
@keyframes gxsu-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
.gxsu-mark{flex:none;width:34px;height:34px;border-radius:9px;background:var(--brand,#475467);color:#fff;display:grid;place-items:center;font-size:12px;font-weight:800;overflow:hidden}
.gxsu-mark img{width:100%;height:100%;object-fit:contain;background:#fff}
.gxsu-card div{flex:1;min-width:0}.gxsu-card strong{display:block;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.gxsu-card small{display:block;font-size:12px;color:#667085;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gxsu-card button{flex:none;width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:#98a2b3;font-size:16px;cursor:pointer}.gxsu-card button:hover{background:#f2f4f7;color:#344054}
.gxsu-empty{display:flex;align-items:center;gap:10px;padding:16px;border:1px dashed #d0d5dd;border-radius:12px;color:#667085;font-size:13px}
.gxsu-busy{display:grid;place-items:center;min-height:200px}
.gxsu-error{color:#b42318!important}
.gxsu-editor{flex:1;min-height:0}
@media(prefers-reduced-motion:reduce){.gxsu-card{animation:none}}
`;
function installStyle(){
  if (document.getElementById('gx-supplier-setup-css')) return;
  const style = document.createElement('style'); style.id = 'gx-supplier-setup-css'; style.textContent = css; document.head.appendChild(style);
}

const app = () => window.__APP || window.top?.__APP || {};
const orgOf = (ctx) => clean(ctx.orgId || app().userOrgId || window.Portal?.currentUser?.orgId);
const suppliersApi = () => window.MaterialsAPI?.suppliers || null;
const pricebook = () => window.FirstMatePricebook || window.Portal?.modules?.pricebook || null;

/** The supplier editor Settings uses (apps/settings/suppliers.js), loaded once into this page. */
let editorScript = null;
function loadEditor(){
  if (window.FirstMateSupplierSettings) return Promise.resolve();
  if (!editorScript) editorScript = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('../apps/settings/suppliers.js?v=20261125-gp246', import.meta.url).href;
    script.onload = () => resolve(); script.onerror = () => { editorScript = null; reject(new Error('The supplier editor could not load.')); };
    document.head.appendChild(script);
  });
  return editorScript;
}

/** Where do you get your materials? Researched suppliers as pills, any other typed in, and the ones already saved. */
function mountPick(el, ctx){
  const { esc } = ctx;
  const L = (key, fallback, values) => { let text = ctx.L(key, fallback); for (const [name, value] of Object.entries(values || {})) text = text.split(`{${name}}`).join(String(value)); return text; };
  const presets = array(object(ctx.options).suppliers).filter((preset) => clean(preset.name));
  let saved = [], chosen = array(object(ctx.selections).suppliers).map((entry) => ({ name: clean(entry.name), preset: clean(entry.preset) })).filter((entry) => entry.name);
  let alive = true, loaded = false;
  ctx.place?.keep?.(() => ({ page: 'pick', chosen }));
  const restored = object(ctx.place?.restored);
  if (array(restored.chosen).length) chosen = restored.chosen;
  const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();
  const presetOf = (name) => presets.find((preset) => same(preset.name, name));
  const all = () => [...saved.map((row) => ({ name: row.name, saved: row })), ...chosen.filter((entry) => !saved.some((row) => same(row.name, entry.name)))];
  function report(){ ctx.change?.({ suppliers: all().map((entry) => ({ name: entry.name, ...(presetOf(entry.name) ? { preset: clean(presetOf(entry.name).id) } : {}) })) }, all().map((entry) => entry.name).join(', ')); }
  function add(name){
    name = clean(name).replace(/[<>]/g, '').slice(0, 200);
    if (!name || all().some((entry) => same(entry.name, name)) || all().length >= MAX) return;
    chosen.push({ name, preset: clean(presetOf(name)?.id) }); report(); draw();
  }
  function remove(name){ chosen = chosen.filter((entry) => !same(entry.name, name)); report(); draw(); }
  const brand = (name) => clean(presetOf(name)?.color) || '#475467';
  function card(entry){
    const row = entry.saved;
    const facts = row ? [row.offerings?.length ? L('gx_sup_set_products', '{n} products', { n: row.offerings.length }) : L('gx_sup_set_no_products', 'No products yet'), row.order_email || ''].filter(Boolean).join(' · ') : L('gx_sup_set_new', 'New: you’ll add what it sells next');
    return `<div class="gxsu-card" style="--brand:${esc(brand(entry.name))}"><span class="gxsu-mark" aria-hidden="true">${row?.logo ? `<img src="${esc(row.logo)}" alt="">` : esc(initials(entry.name))}</span><div><strong title="${esc(entry.name)}">${esc(entry.name)}</strong><small>${esc(facts)}</small></div>${row ? '' : `<button type="button" data-gxsu-remove="${esc(entry.name)}" aria-label="${esc(L('gx_sup_set_remove', 'Remove {name}', { name: entry.name }))}">&times;</button>`}</div>`;
  }
  function draw(){
    if (!alive) return;
    const list = all();
    el.innerHTML = `<div class="gxsu" data-gxsu-page="pick">
      <p>${esc(L('gx_sup_set_pick_lead', 'Pick the suppliers you buy from, or type the name of another. Next you’ll add what each one sells you and what it costs, then how you order.'))}</p>
      ${presets.length ? `<div class="gxsu-pills">${presets.map((preset) => { const on = list.some((entry) => same(entry.name, preset.name)); const locked = saved.some((row) => same(row.name, preset.name)); return `<button type="button" class="gxsu-pill" data-gxsu-preset="${esc(preset.name)}" style="--brand:${esc(clean(preset.color) || '#475467')}" aria-pressed="${on}" ${locked ? 'disabled' : ''} title="${esc(clean(preset.regions))}"><i aria-hidden="true"></i>${esc(preset.name)}</button>`; }).join('')}</div>` : ''}
      <form class="gxsu-own" data-gxsu-own><input class="gxsu-input" name="name" maxlength="200" autocomplete="off" placeholder="${esc(L('gx_sup_type_own', 'Another supplier? Type it and press Enter'))}" aria-label="${esc(L('gx_sup_set_name', 'Supplier name'))}"><button type="submit" class="gxsu-btn"><i class="fas fa-plus" aria-hidden="true"></i>${esc(L('gx_sup_add', 'Add'))}</button></form>
      <h3>${esc(list.length ? L('gx_sup_set_chosen', 'Your suppliers ({n})', { n: list.length }) : L('gx_sup_set_chosen_none', 'Your suppliers'))}</h3>
      ${list.length ? `<div class="gxsu-chosen">${list.map(card).join('')}</div>` : `<div class="gxsu-empty"><i class="fas fa-truck-ramp-box" aria-hidden="true"></i>${esc(loaded ? L('gx_sup_set_none', 'None yet. Pick one above or type its name.') : L('gx_sup_set_loading', 'Loading your suppliers…'))}</div>`}
    </div>`;
  }
  el.addEventListener('click', (event) => {
    const pill = event.target.closest('[data-gxsu-preset]');
    if (pill) { const name = pill.dataset.gxsuPreset; if (chosen.some((entry) => same(entry.name, name))) remove(name); else add(name); return; }
    const gone = event.target.closest('[data-gxsu-remove]'); if (gone) remove(gone.dataset.gxsuRemove);
  });
  el.addEventListener('submit', (event) => {
    if (!event.target.matches('[data-gxsu-own]')) return;
    event.preventDefault();
    const input = event.target.elements.name; add(input.value); el.querySelector('[data-gxsu-own] input')?.focus();
  });
  draw();
  const orgId = orgOf(ctx);
  Promise.resolve(orgId && suppliersApi()?.list ? suppliersApi().list(orgId) : { suppliers: [] }).then((result) => {
    if (!alive) return;
    saved = array(result?.suppliers); loaded = true; report(); draw();
  }).catch(() => { if (alive) { loaded = true; draw(); } });
  return {
    valid: () => all().length > 0,
    hint: () => L('gx_sup_set_hint', 'Pick at least one supplier.'),
    summary: () => all().map((entry) => entry.name).join(', '),
    destroy(){ alive = false; }
  };
}

/** Products and costs, or ordering, delivery and details: the suppliers picked, saved first, in Settings' own editor. */
function mountEditor(el, ctx, tabs, page){
  const { esc } = ctx;
  const L = (key, fallback) => ctx.L(key, fallback);
  const orgId = orgOf(ctx);
  const names = array(object(ctx.selections).suppliers).map((entry) => clean(entry.name)).filter(Boolean);
  let alive = true, handle = null, current = clean(object(ctx.place?.restored).supplier);
  ctx.place?.keep?.(() => ({ page, supplier: current }));
  el.innerHTML = '<div class="gxsu"><div class="gxsu-busy"><span class="gxs-spin" aria-hidden="true"></span></div></div>';
  const fail = (error) => { if (alive) el.innerHTML = `<div class="gxsu"><p class="gxsu-error" role="alert">${esc(clean(error?.message) || L('gx_sup_set_failed', 'Your suppliers didn’t load. Close the setup and try again.'))}</p></div>`; };
  async function ensureSaved(){
    const api = suppliersApi();
    if (!orgId || !api?.list) throw new Error(L('gx_sup_set_unavailable', 'Suppliers can’t be set up here.'));
    let saved = array((await api.list(orgId))?.suppliers);
    const missing = names.filter((name) => !saved.some((row) => row.name.toLowerCase() === name.toLowerCase()));
    for (const name of missing) {
      await window.PlatformAPI.publication.invoke(orgId, 'suppliers.supplier.save', { scope: 'organization', organizationId: orgId }, { name }, { idempotencyKey: `operations.suppliers.setup:${orgId}:${name.toLowerCase()}:${crypto.randomUUID()}` });
    }
    if (missing.length) saved = array((await api.list(orgId))?.suppliers);
    return names.map((name) => saved.find((row) => row.name.toLowerCase() === name.toLowerCase())).filter(Boolean);
  }
  Promise.all([ensureSaved(), loadEditor()]).then(([rows]) => {
    if (!alive) return;
    const ids = rows.map((row) => row.id);
    // The products step opens on the first supplier with nothing yet (one just added), unless it was somewhere already.
    if (!current && page === 'products') current = rows.find((row) => !array(row.offerings).length)?.id || '';
    const book = pricebook();
    book?.configure?.({ currentOrganizationId: () => orgId });
    el.innerHTML = `<div class="gxsu gxsu-editor"></div>`;
    handle = window.FirstMateSupplierSettings.mount(el.firstElementChild, {
      orgId, pricebook: book, layout: 'setup', supplierIds: ids, tabs, selectedId: ids.includes(current) ? current : '',
      toast: (title, body, ok) => { try { (window.Portal?.ui?.showToast || window.top?.Portal?.ui?.showToast)?.(title, body, ok); } catch (_) {} }
    });
    el.addEventListener('click', (event) => { const pill = event.target.closest('[data-sup-open]'); if (pill) current = pill.dataset.supOpen; });
    ctx.change?.({});
  }).catch(fail);
  return {
    valid: () => true,
    summary: () => names.join(', '),
    destroy(){ alive = false; handle?.destroy?.(); }
  };
}

export function mountWidget(id, el, ctx){
  installStyle();
  if (id === 'supplier-pick') return mountPick(el, ctx);
  if (id === 'supplier-products') return mountEditor(el, ctx, ['products'], 'products');
  return mountEditor(el, ctx, ['ordering', 'details'], 'ordering');
}
export function mount(el, ctx){ return mountWidget(clean(ctx.step?.widget) || 'supplier-pick', el, ctx); }
export default mount;

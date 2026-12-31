/* public/libraries/apps/settings/pricebook.js
 *
 * Settings › Pricebook on the settings kit (docs/architecture/settings.md): the price book, what of it shows, its suppliers,
 * and items read from old proposals. The price book's own gear opens the same pages, without the price book it is beside
 * (options.beside). The gear on a project's Operations tab has the first three as well (materials/settings-operations.js):
 * FirstMatePricebookPages.{ book, shown, suppliers } are the same pages for any kit app. The editors in them are
 * libraries/pricebook/firstmate-pricebook.js and settings/suppliers.js.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || root.FirstMatePricebookPages) return;
  const { esc, clean, array, fa, row, toggle, group, button, empty, menu } = K;
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('settings-work', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const term = (key, english) => root.Portal?.terminology?.get?.(key, english) || english;
  const library = () => root.FirstMatePricebook || root.Portal?.modules?.pricebook;
  const ready = (ctx) => ctx.read('pricebook', async () => { if (!library()) await root.FirstMateEmbeddableApps.ensureFiles(['/libraries/pricebook/firstmate-pricebook.js']); library().configure?.({ currentOrganizationId:() => ctx.org }); });
  const allowed = () => root.Portal?.util?.hasPerm?.('manage_company_settings') === true && (root.Portal?.appFlags || root.PlatformAPI?.appFlags)?.value?.('platform', 'pricebook', false) === true;

  /** The price book itself: its items on the left, the one that is open beside them. */
  const book = (id, title = () => term('pricebook.pricebook', t('price_book', 'Price book'))) => ({ id, title, icon:'fa-book', allowed:(ctx) => !ctx?.options?.beside && allowed(), load:ready,
    draw:() => ({ wide:true, html:'<div class="fmst-fill" data-own-look data-book></div>', tools:button(t('book_reset', 'Reset to the standard prices'), 'data-act="reset"', { icon:'fa-rotate-left' }),
      ready:(view) => library().mount(view.querySelector('[data-book]'), { settingsButton:false }) }),
    act(ctx, name, hit){
      if (name === 'reset') ctx.confirm(hit, t('book_reset_sure', 'Lose every change to it?'), async () => { const mine = { error:'', flush:() => Promise.resolve(false) }; ctx.told(mine, 'saving'); try { await library().resetToDefaults(); ctx.told(mine, 'saved'); ctx.refresh(); } catch (error) { ctx.say('failed', clean(error?.message)); } });
    } });

  /** What of it people see: money on a project's lists, and what an item can have. */
  const shown = (id) => ({ id, title:() => t('book_shown', 'What it shows'), icon:'fa-eye', allowed,
    find:() => [t('book_find_money', 'Prices and costs on material and labor lists'), t('book_find_items', 'SKUs, colors, price behaviors, variants')],
    load:(ctx) => ready(ctx).then(() => library().loadSettings(true)),
    draw(ctx){
      ctx.doc('pricebook:shown', () => ({ value:library().settings(), write:async (now) => {
        // Only what changed is sent: labor prices nobody chose keep following the material ones until a list switch is used.
        const was = library().settings(), changed = (a, b) => Object.fromEntries(Object.entries(a).filter(([key, value]) => typeof value === 'boolean' && value !== b[key]));
        const money = changed(now.list_money, was.list_money), next = { ...changed(now, was), ...(Object.keys(money).length ? { list_money:money } : {}) };
        if (Object.keys(next).length) await library().saveSettings(next);
        return null;
      } }));
      const list = (title, kind) => group(title, toggle(`list_money.${kind}_prices`, t('book_prices', 'Prices'), { icon:'fa-tag', tip:t('book_prices_tip', 'What the customer pays.') }) + toggle(`list_money.${kind}_costs`, t('book_costs', 'Costs'), { icon:'fa-receipt', tip:t('book_costs_tip', 'What it costs your company.') }));
      return `<div data-doc="pricebook:shown">${list(t('book_materials', 'On material lists'), 'material')}${list(t('book_labor', 'On labor lists'), 'labor')}
        ${group(t('book_item', 'On an item'), toggle('skus', t('book_skus', 'SKU'), { icon:'fa-barcode', tip:t('book_skus_tip', 'The manufacturer’s model or product number.') })
          + toggle('color_variants', t('book_colors', 'Colors'), { icon:'fa-palette' })
          + toggle('price_variants', t('book_behaviors', 'Price behaviors'), { icon:'fa-clock', tip:t('book_behaviors_tip', 'How long a quoted price holds, or whether it follows cost.') })
          + toggle('custom_variants', t('book_variants', 'Your own variants'), { icon:'fa-layer-group', tip:t('book_variants_tip', 'Size, thickness and the like, each with its own price.') })
          + row({ icon:'fa-globe', label:t('book_catalog', 'FirstMate catalog'), control:`<span class="fmst-note">${esc(t('book_soon', 'Coming soon'))}</span>` }))}</div>`;
    } });

  const money = (cents) => new Intl.NumberFormat(K.locale(), { style:'currency', currency:'USD', maximumFractionDigits:cents % 100 ? 2 : 0 }).format(cents / 100);
  const facts = (one) => [one.offerings.length ? t('sup_products', '{count} products', { count:one.offerings.length }) : t('sup_nothing', 'No products yet'), one.order_email || '',
    one.delivery_fee ? t('sup_delivery', 'Delivery {fee}', { fee:money(one.delivery_fee.amount_cents) }) : ''].filter(Boolean).join(' · ');
  /** Who sells what the price book holds: the list, then one supplier. */
  const suppliers = (id) => ({ id, title:() => t('suppliers', 'Suppliers'), icon:'fa-truck', allowed,
    find:() => [t('sup_find_delivery', 'Delivery fees'), t('sup_find_email', 'Order email'), t('sup_find_sheet', 'Supplier price sheet')],
    async load(ctx){ await Promise.all([ready(ctx), ctx.read('suppliers', async () => { ctx.data.suppliers = array((await root.MaterialsAPI.suppliers.list(ctx.org)).suppliers); })]); },
    draw(ctx, sub){
      const all = ctx.data.suppliers, one = sub && all.find((entry) => entry.id === sub);
      if (sub && !one) return empty('fa-truck', t('sup_gone', 'This supplier was removed.'), button(t('sup_all', 'All suppliers'), `data-go="${id}"`));
      if (one) return { title:one.name, wide:true, html:'<div class="fmst-fill" data-own-look data-supplier></div>', ready:async (view) => {
        await root.FirstMateEmbeddableApps.ensureFiles(['/libraries/apps/settings/suppliers.js']);
        const mine = { error:'', flush:() => handle.flush() }, title = view.closest('.fmst-main').querySelector('[data-title]');
        const handle = root.FirstMateSupplierSettings.mount(view.querySelector('[data-supplier]'), { orgId:() => ctx.org, pricebook:library(), selectedId:sub, toast:ctx.options.toast,
          onStatus(state, error){ mine.error = error; if (error) ctx.told(mine, 'failed', error); else if (['saving', 'saved'].includes(state)) ctx.told(mine, state); },
          onSaved(saved){ if (!saved) return; const at = all.findIndex((entry) => entry.id === saved.id); if (at >= 0) all[at] = saved; if (view.isConnected && title.textContent !== saved.name) title.textContent = saved.name; },
          onGone(){ ctx.again('suppliers'); ctx.go(id, ''); } });
        return handle;
      } };
      const add = `<form class="fmst-row" data-new><span class="fmst-row-icon">${fa('fa-plus')}</span><span class="fmst-input" style="flex:1"><input name="name" maxlength="200" autocomplete="off" placeholder="${esc(t('sup_new', 'New supplier'))}" aria-label="${esc(t('sup_new', 'New supplier'))}"></span><button class="fmst-btn">${esc(t('add', 'Add'))}</button></form>`;
      const line = (entry) => `<button type="button" class="fmst-row" data-go="${id}|${esc(entry.id)}"><span class="fmst-avatar sq">${entry.logo ? `<img src="${esc(entry.logo)}" alt="">` : esc(K.initials(entry.name))}</span><span class="fmst-row-text"><b>${esc(entry.name)}</b><small>${esc(facts(entry))}</small></span><span class="fmst-go" aria-hidden="true">${fa('fa-chevron-right')}</span></button>`;
      return { html:group('', all.map(line).join('') + add), ready(view){
        view.querySelector('[data-new]').addEventListener('submit', async (event) => {
          event.preventDefault();
          const field = event.target.elements.name, name = clean(field.value), same = all.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
          if (!name) { field.focus(); return; }
          if (same) { ctx.go(id, same.id); return; }
          ctx.say('saving');
          try { const { supplier } = await root.MaterialsAPI.suppliers.create(ctx.org, { name }); all.push({ offerings:[], locations:[], ...supplier }); ctx.say('saved'); ctx.go(id, supplier.id); }
          catch (error) { ctx.say('failed', clean(error?.message)); }
        });
      } };
    } });

  // ---- Items read from old proposals ----------------------------------------------------------------------------------------
  const UNITS = ['sq', 'lf', 'ea', 'bundle', 'hour'];
  const encoded = (file) => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve({ name:file.name, content_type:file.type, data_base64:String(reader.result || '').split(',')[1] || '' }); reader.onerror = () => reject(reader.error || new Error(file.name)); reader.readAsDataURL(file); });
  const generate = { id:'generate', title:() => t('from_proposals', 'From old proposals'), icon:'fa-file-import', allowed, load:ready, find:() => [t('gen_find', 'Generate a price book from proposals')],
    draw(ctx){
      const now = ctx.data.generate ||= { files:[], text:'', items:null, off:new Set(), busy:false, note:'' }, found = array(now.items), chosen = found.length - now.off.size;
      const file = (one, index) => `<span class="fmst-tag">${esc(one.name)}<button type="button" class="fmst-x" data-act="file-off" data-index="${index}" aria-label="${esc(t('gen_file_off', 'Remove {name}', { name:one.name }))}">${fa('fa-xmark')}</button></span>`;
      const item = (one, index) => `<div class="fmst-row"><label class="fmst-tick" style="flex:1"><input type="checkbox" data-item="${index}" ${now.off.has(index) ? '' : 'checked'}><span class="fmst-row-text"><b>${esc(one.name)}</b><small>${esc([clean(one.category).replaceAll('_', ' '), clean(one.generation?.evidence)].filter(Boolean).join(' · '))}</small></span></label>
        <span class="fmst-input" style="width:104px"><i>$</i><input type="number" min="0" step="0.01" data-price="${index}" value="${esc(Number(one.unitPrice || 0).toFixed(2))}" aria-label="${esc(t('gen_price', 'Price of {name}', { name:one.name }))}"></span><button type="button" class="fmst-pick" data-act="unit" data-index="${index}" aria-label="${esc(t('gen_unit', 'Unit of {name}', { name:one.name }))}"><span>${esc(one.unit)}</span>${fa('fa-chevron-down')}</button></div>`;
      return { html:`${group('', `<label class="fmst-block wk-drop"><input type="file" data-files multiple accept=".pdf,.txt,.csv,.json,.doc,.docx,.rtf,image/*">${fa('fa-file-arrow-up')}<b>${esc(t('gen_choose', 'Choose proposals'))}</b><small class="fmst-note">${esc(t('gen_limit', 'Up to 20 files, 10 MB each'))}</small></label>${now.files.length ? `<div class="fmst-block"><span class="fmst-tags">${now.files.map(file).join('')}</span></div>` : ''}
          <div class="fmst-block"><textarea class="fmst-words" rows="3" data-text placeholder="${esc(t('gen_paste', 'Or paste one here'))}" aria-label="${esc(t('gen_paste', 'Or paste one here'))}">${esc(now.text)}</textarea></div>`)}
        <div class="fmst-foot">${button(now.busy ? t('gen_reading', 'Reading them') : t('gen_read', 'Find the items'), `data-act="read"${now.busy ? ' aria-busy="true"' : ''}`, { icon:now.busy ? 'fa-circle-notch fa-spin' : 'fa-magnifying-glass', tone:'primary' })}</div>
        ${now.note ? `<p class="fmst-note" role="status">${esc(now.note)}</p>` : ''}
        ${now.items ? `<div style="height:22px"></div>${found.length ? `${group(t('gen_found', 'Found'), found.map(item).join(''))}<div class="fmst-foot">${button(t('gen_add', 'Add {count} to the price book', { count:chosen }), 'data-act="merge"', { tone:`primary${chosen ? '' : ' off'}` })}${button(t('gen_replace', 'Replace the price book'), 'data-act="replace"', { tone:`danger quiet${chosen ? '' : ' off'}` })}</div>` : empty('fa-circle-question', t('gen_none', 'No items were found in them.'))}` : ''}`,
        ready(view){
          view.addEventListener('change', (event) => {
            const field = event.target, { data } = ctx;
            if (field.matches('[data-files]')) { data.generate.files = [...data.generate.files, ...field.files].slice(0, 20); ctx.refresh(); }
            else if (field.matches('[data-text]')) data.generate.text = field.value;
            else if (field.dataset.price !== undefined) found[Number(field.dataset.price)].unitPrice = Math.max(0, Number(field.value) || 0);
            else if (field.dataset.item !== undefined) { const index = Number(field.dataset.item); if (field.checked) data.generate.off.delete(index); else data.generate.off.add(index); ctx.refresh(); }
          });
        } };
    },
    async act(ctx, name, hit){
      const now = ctx.data.generate, index = Number(hit.dataset.index);
      if (name === 'file-off') { now.files.splice(index, 1); ctx.refresh(); }
      if (name === 'unit') menu(hit, [...new Set([...UNITS, now.items[index].unit])].map((id) => ({ id, label:id, on:id === now.items[index].unit })), (item) => { now.items[index].unit = item.id; ctx.refresh(); });
      if (name === 'read' && !now.busy) {
        now.text = clean(hit.closest('.fmst-view').querySelector('[data-text]').value);
        if (!now.files.length && !now.text) { ctx.say('wait', t('gen_needs', 'Choose a proposal or paste one first.')); return; }
        now.busy = true; now.note = ''; ctx.refresh();
        try {
          const samples = await Promise.all(now.files.map(encoded));
          if (now.text) samples.push({ name:'pasted-proposal.txt', content_type:'text/plain', text:now.text });
          const { generation } = await root.PlatformAPI.request(`/organizations/${encodeURIComponent(ctx.org)}/branches/${encodeURIComponent(ctx.branch)}/pricebook/generate`, { method:'POST', body:{ samples } });
          now.items = array(generation?.items); now.off = new Set(); now.note = array(generation?.warnings).join(' ');
        } catch (error) { now.note = clean(error?.message) || t('gen_failed', 'They could not be read.'); }
        now.busy = false; if (ctx.data.shown === 'generate') ctx.refresh();
      }
      const keep = async (mode) => { library().importItems(now.items.filter((_, at) => !now.off.has(at)), { mode }); ctx.say('saving'); await library().flush?.(); ctx.say('saved'); ctx.data.generate = null; if (ctx.options.beside) ctx.options.close(); else ctx.go('editor'); };
      if (name === 'merge') void keep('merge');
      if (name === 'replace') ctx.confirm(hit, t('gen_replace_sure', 'Replace everything in it?'), () => keep('replace'));
    } };

  if (!document.getElementById('wk-pricebook-style')) {
    const style = document.createElement('style'); style.id = 'wk-pricebook-style';
    style.textContent = `.fmst-fill{height:100%;min-height:0}
      .wk-drop.wk-drop{position:relative;justify-items:center;padding:26px 14px;color:var(--fmst-muted);cursor:pointer;text-align:center;transition:background .14s}.wk-drop:hover{background:var(--fmst-soft)}
      .wk-drop>i{color:var(--fmst-ink);font-size:20px}.wk-drop>b{color:var(--fmst-text);font-weight:600}.wk-drop input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer}
      .fmst-avatar.sq{width:32px;height:32px;border-radius:8px;font-size:11px;overflow:hidden}.fmst-avatar.sq img{width:100%;height:100%;object-fit:contain;background:#fff}`;
    document.head.append(style);
  }

  root.FirstMatePricebookPages = { book, shown, suppliers };
  const S = K.create({ id:'pricebook', title:() => term('pricebook.settings_tab', t('pricebook', 'Pricebook')), icon:'fa-book', old:{ book:'editor', pricebook:'editor' } });
  const only = (page) => ({ ...page, load:(ctx) => { ctx.data.shown = page.id; return page.load(ctx); } });
  S.define(book('editor', () => t('items', 'Items')));
  S.define(shown('shown'));
  S.define(suppliers('suppliers'));
  S.define(only(generate));
  root.FirstMatePricebookSettings = S;
})(window);

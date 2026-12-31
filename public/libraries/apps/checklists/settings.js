/* public/libraries/apps/checklists/settings.js
 *
 * Checklists' settings (GP-1, GP-72): the checklists every new project starts with. On the settings kit
 * (docs/architecture/settings.md), so the gear in a project's Checklists and Settings › Checklists show the same page.
 * Read through the `checklist-defaults` provider, changed only through `checklists.defaults.save`. Which stage each one is
 * added at is in Settings › Automations.
 *   options: projectId, candidates() -> the open project's checklists, onChecklists(value) after a save
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateChecklistsSettings) return;
  const { esc, clean, object, array, clone, fa, group, row, toggle, seg, input, button } = K, { t, may, adder, onAdd, grip, sortable, shift } = root.FirstMateAppSettings;
  const target = (ctx) => ctx.project ? { scope:'project', organizationId:ctx.org, projectId:ctx.project } : { scope:'organization', organizationId:ctx.org };
  const answer = (sent, good) => { const result = sent?.result || sent; if (result?.status && !good.includes(result.status)) throw Object.assign(new Error(result.message || t('not_saved', 'This was not saved.')), { code:result.code || result.error }); return object(result?.value); };
  const readAll = async (ctx) => answer(await root.PlatformAPI.publication.read(ctx.org, { provider:'checklist-defaults', export:'settings', target:target(ctx) }), ['ready']);

  // One module holds them all, so saves go one after another, each on the revision the last one gave.
  function save(ctx, change){
    const run = async () => {
      const send = async () => answer(await root.PlatformAPI.publication.invoke(ctx.org, 'checklists.defaults.save', target(ctx), { expected_revision:Number(ctx.data.checklists?.revision || 0), ...change }, { idempotencyKey:root.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}` }), ['succeeded', 'ready']);
      let value;
      try { value = await send(); }
      catch (error) { if (!/changed|revision|conflict/i.test(`${error?.code} ${error?.message}`)) throw error; ctx.data.checklists = await readAll(ctx); value = await send(); }
      ctx.data.checklists = value; ctx.fresh('checklists');
      ctx.options.onChecklists?.(value);
      return value;
    };
    ctx.data.queue = (ctx.data.queue || Promise.resolve()).catch(() => null).then(run);
    return ctx.data.queue;
  }
  const S = K.create({ id:'checklists', title:() => t('checklists', 'Checklists'), icon:'fa-list-check', old:{ settings:'checklists' } });
  const itemsOf = (value) => array(value.items).map((one) => ({ title:clean(one.title), item_type:one.item_type === 'rating' ? 'rating' : 'todo' })).filter((one) => one.title);
  const note = (one) => [t(array(one.items).length === 1 ? 'checklists_item' : 'checklists_items', array(one.items).length === 1 ? '1 item' : '{count} items', { count:array(one.items).length }), one.signature_required ? t('checklists_signed', 'Signed') : '', one.customer !== 'none' ? t('checklists_seen', 'Customer sees it') : ''].filter(Boolean).join(' · ');
  const recordOf = (ctx, one) => ctx.doc(`checklist:${one.key}`, () => ({ value:{ customer:'none', ...clone(one) }, write:async (value) => { await save(ctx, { update:{ key:one.key, title:value.title, signature_required:!!value.signature_required, customer:value.customer, items:itemsOf(value) } }); return null; } }));

  /* Settings › Automations, in the portal that holds this project's window; the window closes on the way there. */
  function automations(ctx){
    let host = root;
    try { while (host.parent !== host && host.parent.Portal?.navigation) host = host.parent; } catch (_) { /* another site's page */ }
    const go = host.Portal?.navigation;
    ctx.close?.();
    (go?.navigate || go?.push)?.call(go, { tab:'company_settings', sub:'automations', settingsView:'', settingsEntity:'' }, { source:'checklist-settings-advanced', ownedKeys:['tab', 'sub', 'settingsView', 'settingsEntity'] });
    try {
      const mine = String(root.name || ''), windows = root.parent !== root ? root.parent.FirstMateProjectWindows : null, token = mine.startsWith('fm-project-window:') ? mine.slice(18) : '';
      if (token && windows?.accepts?.(token, root)) windows.close(token);
    } catch (_) { /* not in a project window */ }
  }

  function list(ctx){
    const value = ctx.data.checklists, all = array(value.checklists), used = new Set(all.map((one) => one.source_key)), here = array(ctx.options.candidates?.()).filter((one) => !used.has(clean(one.source_key)));
    ctx.doc('checklists:shown', () => ({ value:{ on:value.show_shopping_lists !== false }, write:async (now) => { await save(ctx, { show_shopping_lists:!!now.on }); return null; } }));
    return {
      html:`${group(t('checklists_start', 'New projects start with'), `${all.map((one) => { const now = recordOf(ctx, one).value; return row({ icon:'fa-list-check', label:now.title, note:note(now), tag:'button', chevron:true, attrs:`data-go="checklists|${esc(one.key)}"` }); }).join('')}${adder(t('checklists_new', 'New checklist'), { max:160 })}`, { tip:t('checklists_start_tip', 'A project that already has one keeps its own copy.') })}
        ${here.length ? group(t('checklists_here', 'On this project'), here.map((one) => row({ icon:'fa-clipboard-list', label:one.title || t('checklists_one', 'Checklist'), control:button(t('checklists_adopt', 'New projects too'), `data-act="adopt" data-id="${esc(one.id)}"`) })).join('')) : ''}
        ${group('', `${typeof value.show_shopping_lists === 'boolean' ? `<div data-doc="checklists:shown">${toggle('on', t('checklists_shopping', 'Show shopping lists with checklists'), { icon:'fa-basket-shopping' })}</div>` : ''}${row({ icon:'fa-bolt', label:t('checklists_when', 'What each stage adds'), tag:'button', chevron:true, attrs:'data-act="automations"' })}`)}`,
      ready:(view) => onAdd(view, async (title) => { try { ctx.say('saving'); const value = await save(ctx, { create:{ title } }); ctx.say('saved'); ctx.go('checklists', value.created?.key || ''); } catch (error) { ctx.say('failed', error?.message); } })
    };
  }
  function editor(ctx, one){
    const which = recordOf(ctx, one), items = array(which.get('items')), put = (next) => { which.set('items', next); ctx.refresh(); };
    ctx.data.putItems = put; ctx.data.open = one;
    return {
      title:which.get('title'),
      html:`<div data-doc="checklist:${esc(one.key)}">
        ${group(t('checklists_name', 'Name'), `<div class="fmst-block">${input('title', { label:t('checklists_name', 'Name'), attrs:'data-needed maxlength="160"' })}</div>`)}
        ${group(t('checklists_list', 'Items'), `<div data-items>${items.map((item, index) => `<div class="fmst-row fmas-item">${grip()}${input(`items.${index}.title`, { label:t('checklists_title', 'Item'), attrs:'maxlength="300"' })}<button type="button" class="fmst-btn quiet" data-act="type" data-index="${index}" aria-pressed="${item.item_type === 'rating'}" title="${esc(item.item_type === 'rating' ? t('checklists_rating_tip', 'Rated Good, Okay or Needs work') : t('checklists_todo_tip', 'Ticked off'))}">${fa(item.item_type === 'rating' ? 'fa-star-half-stroke' : 'fa-square-check')}${esc(item.item_type === 'rating' ? t('checklists_rating', 'Rating') : t('checklists_todo', 'Tick'))}</button><button type="button" class="fmst-x" data-act="gone" data-index="${index}" aria-label="${esc(t('remove', 'Remove'))}" title="${esc(t('remove', 'Remove'))}">${fa('fa-xmark')}</button></div>`).join('')}</div>${items.length < 40 ? adder(t('checklists_add', 'Add an item'), { max:300 }) : ''}`, { attrs:'data-lines' })}
        ${group(t('checklists_done', 'When it is done'), `${toggle('signature_required', t('checklists_sign', 'Whoever did it signs'), { icon:'fa-signature' })}${row({ icon:'fa-user', label:t('checklists_customer', 'The customer can'), control:seg('customer', [['none', t('checklists_none', 'Not see it')], ['view', t('checklists_view', 'See it')], ['complete', t('checklists_complete', 'Tick it off')]], t('checklists_customer', 'The customer can')) })}`)}
        <div class="fmst-foot">${button(t('checklists_drop', 'Remove checklist'), `data-act="drop" title="${esc(t('checklists_drop_tip', 'Projects that have it keep it.'))}"`, { tone:'danger' })}</div></div>`,
      ready:(view) => {
        sortable(view.querySelector('[data-items]'), (from, to) => put(shift(array(which.get('items')), from, to)));
        onAdd(view, (title) => { const now = array(which.get('items')); put([...now, { title, item_type:now.at(-1)?.item_type === 'rating' ? 'rating' : 'todo' }]); });
        // An item with no words left is taken off the list, once whatever was pressed to leave it has been done.
        view.addEventListener('focusout', (event) => { if (!/^items\./.test(event.target.dataset?.path || '') || clean(event.target.value)) return; setTimeout(() => { const now = array(which.get('items')); if (view.isConnected && now.some((item) => !clean(item.title)) && !(root.document.activeElement?.dataset?.path || '').startsWith('items.')) put(now.filter((item) => clean(item.title))); }, 250); });
        view.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.target.dataset?.path) event.target.blur(); });
      }
    };
  }
  S.define({
    id:'checklists', icon:'fa-list-check', title:() => t('checklists_default', 'Default checklists'), find:'checklist punch list safety completion items sign-off customer shopping lists template', allowed:(ctx) => may('manage_projects') && ctx.can('apps.checklists'),
    async load(ctx){ ctx.data.checklists = await ctx.read('checklists', () => readAll(ctx)); },
    draw(ctx, key){ const one = key && array(ctx.data.checklists.checklists).find((entry) => entry.key === key); return one ? editor(ctx, one) : list(ctx); },
    changed(ctx, which, path, view){
      if (path === 'title') view.closest('.fmst').querySelector('[data-title]').textContent = which.get('title');
    },
    async act(ctx, act, hit){
      if (act === 'automations') { automations(ctx); return; }
      if (act === 'adopt') { hit.disabled = true; try { ctx.say('saving'); const value = await save(ctx, { add_from_checklist_id:hit.dataset.id }); ctx.say('saved'); ctx.options.onAdopted?.(value); ctx.refresh(); } catch (error) { hit.disabled = false; ctx.say('failed', error?.message); } return; }
      if (act === 'drop') { ctx.confirm(hit, t('checklists_drop_sure', 'Remove it'), async () => { const { key } = ctx.data.open; try { ctx.say('saving'); await ctx.doc(`checklist:${key}`).flush(); await save(ctx, { remove:[key] }); ctx.forget(`checklist:${key}`); ctx.say('saved'); ctx.go('checklists', ''); } catch (error) { ctx.say('failed', error?.message); } }); return; }
      const items = clone(array(ctx.docOf(hit).get('items'))), index = Number(hit.dataset.index);
      if (act === 'gone') items.splice(index, 1); else items[index].item_type = items[index].item_type === 'rating' ? 'todo' : 'rating';
      ctx.data.putItems(items);
    }
  });
  root.FirstMateChecklistsSettings = S;
})(window);

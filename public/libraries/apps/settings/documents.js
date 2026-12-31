/* public/libraries/apps/settings/documents.js
 *
 * Documents' settings: how a document is sent, what every project has to have, and the tags templates carry. On the
 * settings kit (docs/architecture/settings.md), so the gear in Templates and Settings › Documents show the same pages.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateDocumentsSettings) return;
  const { esc, clean, object, array, clone, fa, group, toggle, words, sw, input, button } = K, { t, may, adder, onAdd } = root.FirstMateAppSettings;
  const company = () => may('manage_company_settings');
  const projects = (ctx) => company() && ctx.can('platform.project_docs');
  const keyOf = (label, index) => clean(label).toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || `required_${index + 1}`;
  const MODULE = 'document_settings';

  // ---- How documents are sent, and what is required: one record of the branch ----
  function shape(input = {}){
    return { ...input, send_include_pdf:input.send_include_pdf !== false, send_include_portal:input.send_include_portal !== false,
      completion_message:clean(input.completion_message ?? '{{company}} will reach out with next steps.'),
      required_documents:array(input.required_documents).map((one, index) => { const label = clean(one?.label || one?.name) || t('documents_required_one', 'Required document'); return { key:keyOf(one?.key || one?.id || label, index), label, document_type:clean(one?.document_type || one?.type) || 'required', enabled:one?.enabled !== false }; }) };
  }
  async function load(ctx){
    const api = root.PlatformAPI.branchModules, optional = (id) => api.get(ctx.org, ctx.branch, id).catch((error) => { if (Number(error?.status) === 404) return null; throw error; });
    const [now, style] = await ctx.read('documents', () => Promise.all([optional(MODULE), optional('presentation_style')])), dataOf = (one) => object(one?.module?.data || one?.data);
    const before = object(dataOf(style).proposal_defaults), { send_include_pdf, send_include_portal, completion_message } = before;
    ctx.data.documents = shape({ send_include_pdf, send_include_portal, completion_message, ...dataOf(now) });
  }
  const record = (ctx) => ctx.doc('documents:settings', () => ({
    value:clone(ctx.data.documents),
    write:async (value) => {
      const next = shape(value);
      await root.PlatformAPI.branchModules.save(ctx.org, ctx.branch, MODULE, next, { kind:'branch_document_settings', source:'company_settings' });
      root.dispatchEvent(new CustomEvent('fm:document-settings:updated', { detail:next }));
      return null;
    }
  }));

  const S = K.create({ id:'documents', title:() => t('documents', 'Documents'), icon:'fa-folder-open' });

  S.define({
    id:'sending', icon:'fa-paper-plane', title:() => t('documents_sending', 'Sending'), find:'send document pdf portal link attach completion message signed paid', allowed:projects, load,
    draw(ctx){
      record(ctx);
      return `<div data-doc="documents:settings">
        ${group(t('documents_start', 'A document starts with'), `${toggle('send_include_pdf', t('documents_pdf', 'The PDF attached'), { icon:'fa-file-pdf' })}${toggle('send_include_portal', t('documents_portal', 'A link to the customer portal'), { icon:'fa-link' })}`)}
        ${group(t('documents_done', 'Once it is signed and paid, the customer reads'), `<div class="fmst-block">${words('completion_message', { label:t('documents_done', 'Once it is signed and paid, the customer reads'), placeholder:t('documents_done_none', 'Nothing') })}<button type="button" class="fmst-btn quiet" data-act="company">${fa('fa-plus')}${esc(t('documents_company', 'Company name'))}</button></div>`)}</div>`;
    },
    act(ctx, act, hit, view){
      const field = view.querySelector('[data-path=completion_message]'), at = field.selectionStart ?? field.value.length;
      field.setRangeText('{{company}}', at, field.selectionEnd ?? at, 'end'); field.focus(); field.dispatchEvent(new Event('input', { bubbles:true }));
    }
  });

  S.define({
    id:'required', icon:'fa-clipboard-check', title:() => t('documents_required', 'Required documents'), find:'required project documents placeholder checklist insurance permit', allowed:projects, load,
    draw(ctx){
      const which = record(ctx), list = array(which.get('required_documents')), put = (next) => { which.set('required_documents', next); ctx.refresh(); };
      ctx.data.putRequired = put;
      return {
        html:`<div data-doc="documents:settings">${group(t('documents_every', 'Every project needs'), `${list.map((one, index) => `<div class="fmst-row fmas-item">${input(`required_documents.${index}.label`, { label:t('documents_name', 'Name'), attrs:'data-needed maxlength="120"' })}${input(`required_documents.${index}.document_type`, { label:t('documents_type', 'Type'), placeholder:t('documents_type', 'Type'), attrs:`maxlength="60" title="${esc(t('documents_type_tip', 'A document of this type counts as this one.'))}"` })}${sw(`required_documents.${index}.enabled`, t('documents_on', 'Ask for {name}', { name:one.label }))}<button type="button" class="fmst-x" data-act="gone" data-index="${index}" aria-label="${esc(t('remove', 'Remove'))}" title="${esc(t('remove', 'Remove'))}">${fa('fa-xmark')}</button></div>`).join('')}${adder(t('documents_add', 'Add a document'), { max:120 })}`, { tip:t('documents_every_tip', 'One that is missing shows as required in the project’s documents.') })}</div>`,
        ready:(view) => onAdd(view, (label) => { const now = array(which.get('required_documents')), used = new Set(now.map((one) => one.key)); let key = keyOf(label, now.length); while (used.has(key)) key += '_2'; put([...now, { key, label, document_type:'required', enabled:true }]); })
      };
    },
    act(ctx, act, hit){ ctx.data.putRequired(array(ctx.docOf(hit).get('required_documents')).filter((one, index) => index !== Number(hit.dataset.index))); }
  });

  // ---- Tags -------------------------------------------------------------------------------------------------------------------
  const request = (ctx, path = '', method = 'GET', body) => {
    const resource = `/organizations/${encodeURIComponent(ctx.org)}/tags${path}`, options = { method, ...(body === undefined ? {} : { body }) };
    if (root.DocumentsAPI?.request) return root.DocumentsAPI.request(resource, options);
    return root.PlatformAPI.request(`${new URL(root.PlatformAPI.baseUrl().replace(/\/platform\/?$/, '/documents'), root.location.href).href.replace(/\/$/, '')}${resource}`, options);
  };
  S.define({
    id:'tags', icon:'fa-tags', title:() => t('documents_tags', 'Tags'), find:'document tags template workflow archive rename automation', allowed:(ctx) => company() && ctx.can('documents.templates_studio'),
    async load(ctx){ ctx.data.tags = array((await ctx.read('tags', () => request(ctx))).tags).slice().sort((a, b) => clean(a.label).localeCompare(clean(b.label))); },
    draw(ctx){
      const tags = ctx.data.tags, live = tags.filter((one) => !one.archived), old = tags.filter((one) => one.archived);
      for (const one of live) ctx.doc(`tag:${one.id}`, () => ({
        value:clone(one),
        write:async (value) => { const { tag } = await request(ctx, `/${encodeURIComponent(one.id)}`, 'PATCH', { label:value.label, expected_revision:value.revision }); ctx.fresh('tags'); return { revision:tag.revision, label:tag.label }; },
        read:async () => array((await request(ctx)).tags).find((tag) => tag.id === one.id) || one
      }));
      return {
        html:`${group('', `${live.map((one) => `<div class="fmst-row fmas-item" data-doc="tag:${esc(one.id)}"><span class="fmst-row-icon">${fa('fa-tag')}</span>${input('label', { label:t('documents_tag', 'Tag'), attrs:'data-needed maxlength="80"' })}${button(t('documents_archive', 'Archive'), `data-act="archive" data-tag="${esc(one.id)}"`)}</div>`).join('')}${adder(t('documents_tag_new', 'New tag'))}`)}
          ${old.length ? group(t('documents_archived', 'Archived'), old.map((one) => `<div class="fmst-row"><span class="fmst-row-icon">${fa('fa-tag')}</span><span class="fmst-row-text"><b>${esc(one.label)}</b></span>${button(t('documents_restore', 'Restore'), `data-act="restore" data-tag="${esc(one.id)}"`)}</div>`).join('')) : ''}`,
        ready:(view) => onAdd(view, async (label) => { try { ctx.say('saving'); await request(ctx, '', 'POST', { label }); again(ctx); ctx.say('saved'); ctx.refresh(); } catch (error) { ctx.say('failed', error?.message); } })
      };
    },
    async act(ctx, act, hit){
      const id = hit.dataset.tag, open = ctx.docOf(hit);
      hit.disabled = true;
      try { ctx.say('saving'); await open?.flush(); const tag = array((await request(ctx)).tags).find((one) => one.id === id); await request(ctx, `/${encodeURIComponent(id)}`, 'PATCH', { archived:act === 'archive', expected_revision:tag.revision }); again(ctx); ctx.say('saved'); ctx.refresh(); }
      catch (error) { hit.disabled = false; ctx.say('failed', error?.message); }
    }
  });
  function again(ctx){ for (const one of ctx.data.tags) ctx.forget(`tag:${one.id}`); ctx.fresh('tags'); }

  // ---- What is recorded while a presentation is shown (docs/architecture/presentation-visuals.md, "What is recorded") ----------
  const activityAt = (ctx) => `${new URL(root.PlatformAPI.baseUrl().replace(/\/platform\/?$/, '/document-modules'), root.location.href).href.replace(/\/$/, '')}/organizations/${encodeURIComponent(ctx.org)}/presentation-activity/settings`;
  S.define({
    id:'presentations', icon:'fa-desktop', title:() => t('documents_presentations', 'Presentations'), find:'presentation activity slides time watched viewed analytics record tracking privacy', allowed:(ctx) => company() && ctx.can('documents.templates_studio'),
    async load(ctx){ ctx.data.activity = await ctx.read('activity', () => root.PlatformAPI.request(activityAt(ctx))); },
    draw(ctx){
      const now = object(ctx.data.activity);
      ctx.doc('presentations:activity', () => ({
        value:{ on:object(now.settings).on !== false },
        write:async (value) => { await root.PlatformAPI.request(activityAt(ctx), { method:'PUT', body:{ on:value.on !== false } }); return null; }
      }));
      return `<div data-doc="presentations:activity">${group('', toggle('on', t('documents_activity', 'Record what customers look at'), { icon:'fa-chart-column', tip:t('documents_activity_tip', 'Which slides are looked at and for how long, what is opened and what is chosen. Never what somebody types or whose device it is. Kept for {days} days, then only the totals.', { days:Number(now.events_days) || 90 }) }))}</div>`;
    }
  });

  // Domains have a category of their own in Settings, so the page is only behind the gear.
  S.define({
    id:'domains', icon:'fa-globe', title:() => t('documents_domains', 'Domains & Hosting'), allowed:(ctx) => ctx.options.rail !== false && !!ctx.options.openWebsite && ctx.can('apps.web_editor') && ctx.can('web_editor.custom_domains') && company(),
    mount(view, ctx){
      const pane = root.document.createElement('div');
      pane.dataset.ownLook = '';
      view.append(pane);
      void (async () => {
        try {
          if (!root.FirstMateDomainsSettings || !root.DomainsAPI) await root.FirstMateEmbeddableApps.ensureFiles(['/libraries/domains-api/domains-api.js', '/libraries/apps/settings/domains.js']);
          if (pane.isConnected) await root.FirstMateDomainsSettings.mount({ pane, orgId:ctx.org, embedded:true, compact:true, onOpenWebsite:(site) => { ctx.close?.(); ctx.options.openWebsite(site); } });
        } catch (error) { pane.textContent = clean(error?.message) || t('not_loaded', 'This could not be loaded.'); }
      })();
    }
  });
  root.FirstMateDocumentsSettings = S;
})(window);

/* public/libraries/apps/settings/contacts.js
 *
 * Contacts' settings: bringing contacts in from a file (vCard or a spreadsheet), what was brought in, tags and how contacts
 * are kept. On the settings kit (docs/architecture/settings.md), so Import and the gear in Contacts and Settings › Contacts
 * show the same pages. Importing is a step of its own: nothing is added before Import is pressed.
 */
(function(root){
  'use strict';
  const K = root.FirstMateSettingsKit;
  if (!K || !root.FirstMateAppSettings || root.FirstMateContactsSettings) return;
  const { esc, clean, object, array, clone, fa, row, group, toggle, input, sw, button, chip, empty, menu, locale } = K, { t, term, may, adder, onAdd } = root.FirstMateAppSettings;
  const company = () => may('manage_company_settings');
  const api = () => root.PlatformAPI.contactImports;
  const count = (value) => new Intl.NumberFormat(locale()).format(Number(value) || 0);
  const FIELDS = () => ({
    name:t('contacts_f_name', 'Full name'), first_name:t('contacts_f_first', 'First name'), middle_name:t('contacts_f_middle', 'Middle name'), last_name:t('contacts_f_last', 'Last name'), email:t('contacts_f_email', 'Email'), phone:t('contacts_f_phone', 'Phone'),
    address:t('contacts_f_address', 'Whole address'), street:t('contacts_f_street', 'Street'), city:t('contacts_f_city', 'City'), state:t('contacts_f_state', 'State or region'), postal_code:t('contacts_f_postal', 'Postal code'), country:t('contacts_f_country', 'Country'), company:t('contacts_f_company', 'Company'),
    notes:t('contacts_f_notes', 'Notes'), birthday:t('contacts_f_birthday', 'Birthday'), tags:t('contacts_f_tags', 'Tags or groups'), photo_source:t('contacts_f_photo', 'Address of a photo'), contact_kind:t('contacts_f_kind', 'Person or company'), ignore:t('contacts_f_ignore', 'Leave out')
  });

  const S = K.create({ id:'contacts', title:() => t('contacts', 'Contacts'), icon:'fa-address-book', old:{ tags:'settings', preferences:'settings' } });
  const settings = async (ctx) => { ctx.data.settings = object((await ctx.read('contacts', () => root.PlatformAPI.contacts.settings(ctx.org))).settings); };

  // ---- Import ------------------------------------------------------------------------------------------------------------------
  const START = () => ({ step:'file', file:null, preview:null, mapping:{}, tags:[], same:'skip', photos:false, busy:false, wrong:'', result:null });
  const SOURCES = () => [['fa-brands fa-apple', t('contacts_apple', 'Apple Contacts'), t('contacts_apple_tip', 'Choose the contacts, then File, Export, Export vCard.')], ['fa-brands fa-google', t('contacts_google', 'Google Contacts'), t('contacts_google_tip', 'Export as Google CSV or vCard at contacts.google.com.')], ['fa-solid fa-envelope', t('contacts_outlook', 'Outlook and others'), t('contacts_outlook_tip', 'Outlook or Yahoo CSV, or any spreadsheet with names, emails and phone numbers.')]];
  function filePage(now){
    return `<button type="button" class="fmas-drop" data-act="choose" ${now.busy ? 'disabled' : ''}>${fa(now.busy ? 'fa-circle-notch fa-spin' : 'fa-file-import')}<b>${esc(now.busy ? t('contacts_reading', 'Reading the file') : t('contacts_drop', 'Drop a contact file here, or choose one'))}</b><small>${esc(t('contacts_kinds', '.vcf, .csv or .tsv, up to 25,000 contacts'))}</small></button>
      <input type="file" data-file accept=".vcf,.csv,.tsv,.txt,text/vcard,text/csv,text/plain" hidden>
      ${now.wrong ? `<p class="fmst-wrong" role="alert">${esc(now.wrong)}</p>` : ''}
      <div class="fmst-inline wrap" style="margin-top:12px">${SOURCES().map(([icon, name, how]) => `<span class="fmst-tag quiet" tabindex="0" title="${esc(how)}"><i class="${icon}" aria-hidden="true"></i>${esc(name)}</span>`).join('')}</div>`;
  }
  const willAdd = (now) => { const sum = object(now.preview?.summary); return (Number(sum.new_count) || 0) + (now.same === 'skip' ? 0 : Number(sum.duplicate_count) || 0); };
  function checkPage(ctx, now){
    const preview = now.preview, sum = object(preview.summary), sample = array(preview.rows).slice(0, 15), same = Number(sum.duplicate_count) || 0, fields = FIELDS();
    const names = array(preview.mapping_fields).length ? preview.mapping_fields : Object.keys(fields), catalog = array(ctx.data.settings?.tags).filter((one) => one.id !== 'org' && one.enabled !== false);
    const state = { new:[t('contacts_new', 'New'), 'ok'], duplicate:[t('contacts_have', 'Already there'), 'warn'], invalid:[t('contacts_unreadable', 'Unreadable'), 'bad'] };
    const columns = preview.format === 'csv' && array(preview.headers).length;
    return `${array(preview.warnings).map((words) => `<p class="fmst-wrong">${esc(words)}</p>`).join('')}
      <div class="fmas-sums">${[[t('contacts_in_file', 'In the file'), sum.total], [t('contacts_new', 'New'), sum.new_count], [t('contacts_have', 'Already there'), sum.duplicate_count], [t('contacts_unreadable', 'Unreadable'), sum.invalid_count]].map(([label, value]) => `<span><small>${esc(label)}</small><b>${count(value)}</b></span>`).join('')}</div>
      ${same ? group(t('contacts_same', 'Contacts you already have'), `<div class="fmst-block"><span class="fmst-seg" role="radiogroup" aria-label="${esc(t('contacts_same', 'Contacts you already have'))}">${[['skip', t('contacts_skip', 'Leave as they are'), ''], ['update', t('contacts_update', 'Fill in what is missing'), ''], ['create', t('contacts_twice', 'Add them again'), t('contacts_twice_tip', 'Makes a second contact beside the one you have.')]].map(([id, label, tip]) => `<button type="button" role="radio" data-act="same" data-same="${id}" aria-checked="${now.same === id}" ${tip ? `title="${esc(tip)}"` : ''}>${esc(label)}</button>`).join('')}</span></div>`) : ''}
      ${group('', `<div class="fmst-row"><span class="fmst-row-icon">${fa('fa-tag')}</span><span class="fmst-row-text"><b>${esc(t('contacts_tag_these', 'Tag them'))}</b></span><span class="fmst-people">${now.tags.map((id) => `<span class="fmst-tag">${esc(catalog.find((one) => one.id === id)?.label || id)}<button type="button" class="fmst-x" data-act="untag" data-tag="${esc(id)}" aria-label="${esc(t('remove', 'Remove'))}">${fa('fa-xmark')}</button></span>`).join('')}${catalog.length > now.tags.length ? button(t('contacts_tag_add', 'Tag'), 'data-act="tag"', { icon:'fa-plus', tone:'quiet' }) : ''}</span></div>
        <label class="fmst-row" title="${esc(t('contacts_photos_tip', 'Photos in the vCard, and photo addresses in the file, go to each contact.'))}"><span class="fmst-row-icon">${fa('fa-image')}</span><span class="fmst-row-text"><b>${esc(t('contacts_photos', 'Bring their photos'))}</b></span><span class="fmst-switch"><input type="checkbox" role="switch" data-photos ${now.photos ? 'checked' : ''}><span></span></span></label>`)}
      ${columns ? group(t('contacts_columns', 'Columns'), `<div class="fmas-columns">${preview.headers.map((header, index) => `<button type="button" class="fmst-pick" data-act="column" data-column="${index}"><span><small>${esc(header || t('contacts_column', 'Column {number}', { number:index + 1 }))}</small>${esc(fields[now.mapping[String(index)]] || now.mapping[String(index)] || fields.ignore)}</span>${fa('fa-chevron-down')}</button>`).join('')}</div>`, { tools:now.busy ? `<span class="fmst-value">${fa('fa-circle-notch fa-spin')}</span>` : '' }) : ''}
      ${group(t('contacts_first', 'The first {count}', { count:sample.length }), `<div class="fmas-table"><table><thead><tr>${['', fields.name, fields.email, fields.phone, fields.address, fields.tags].map((name) => `<th>${esc(name)}</th>`).join('')}</tr></thead><tbody>${sample.map((one) => { const who = object(one.contact), [words, tone] = state[one.status] || state.invalid; return `<tr title="${esc(one.reason || '')}"><td>${chip(words, tone)}</td><td>${esc(who.name)}</td><td>${esc(who.email)}</td><td>${esc(who.phone)}</td><td>${esc(who.address)}</td><td>${esc(array(who.tags).join(', '))}</td></tr>`; }).join('')}</tbody></table></div>`)}`;
  }
  function donePage(now){
    const got = object(now.result?.counts), said = [['created', t('contacts_created', '{count} added')], ['updated', t('contacts_updated', '{count} updated')], ['skipped', t('contacts_skipped', '{count} left as they were')], ['invalid', t('contacts_invalid', '{count} unreadable')], ['photos_imported', t('contacts_photos_in', '{count} photos')], ['photos_failed', t('contacts_photos_out', '{count} photos failed')], ['failed', t('contacts_failed', '{count} failed')]];
    const lost = array(now.result?.ignored_tags);
    return `${empty('fa-circle-check', said.filter(([key]) => key === 'created' || Number(got[key])).map(([key, words]) => words.replace('{count}', count(got[key]))).join(' · '), `<span class="fmst-inline wrap" style="justify-content:center">${button(t('contacts_see', 'See the contacts'), 'data-act="see"', { tone:'primary' })}${button(t('contacts_another', 'Another file'), 'data-act="over"')}</span>`)}
      ${array(now.result?.photo_errors).map((one) => `<p class="fmst-wrong">${esc(t('contacts_photo_wrong', 'Photo in row {row}: {why}', { row:Number(one.row_index) + 1, why:one.message }))}</p>`).join('')}${lost.length ? `<p class="fmst-wrong">${esc(t('contacts_tags_lost', 'Not one of your tags, so left off: {tags}', { tags:lost.join(', ') }))}</p>` : ''}`;
  }
  async function read(ctx, file, mapping){
    const now = ctx.data.import, before = now.preview;
    if (!file || now.busy) return;
    now.busy = true; now.wrong = ''; ctx.refresh();
    try {
      // The preview it replaces is not kept in the history.
      if (before?.import_id) await api().discard(ctx.org, before.import_id).catch(() => null);
      now.preview = await (mapping ? api().preview(ctx.org, file, { mapping }) : api().preview(ctx.org, file));
      now.mapping = { ...object(now.preview.mapping) }; now.file = file; now.step = 'check';
      if (!mapping) now.same = 'skip';
    } catch (error) {
      const why = array(object(error?.data?.details).warnings).join(' ');
      now.wrong = [clean(error?.message) || t('contacts_not_read', 'That file could not be read.'), why].filter(Boolean).join(' ');
      if (mapping) { now.preview = null; now.step = 'file'; }
    }
    now.busy = false; ctx.refresh();
  }
  S.define({
    id:'import', icon:'fa-file-import', title:() => t('contacts_import', 'Import'), find:'import contacts vcard csv spreadsheet google apple outlook upload columns duplicates photos', allowed:company,
    load:async (ctx) => { ctx.data.import ||= START(); await settings(ctx); },
    draw(ctx){
      const now = ctx.data.import;
      return {
        title:now.step === 'check' ? clean(now.file?.name) || t('contacts_import', 'Import') : '',
        tools:now.step === 'check' ? `${button(t('contacts_over', 'Start over'), `data-act="over" ${now.busy ? 'disabled' : ''}`)}${button(willAdd(now) === 1 ? t('contacts_go_one', 'Import 1') : t('contacts_go', 'Import {count}', { count:count(willAdd(now)) }), `data-act="go" ${now.busy || !willAdd(now) ? 'disabled' : ''}`, { tone:'primary', icon:now.busy ? 'fa-circle-notch fa-spin' : '' })}` : '',
        html:now.step === 'check' ? checkPage(ctx, now) : now.step === 'done' ? donePage(now) : filePage(now),
        ready(view){
          const drop = view.querySelector('.fmas-drop'), file = view.querySelector('[data-file]');
          file?.addEventListener('change', () => void read(ctx, file.files?.[0]));
          view.querySelector('[data-photos]')?.addEventListener('change', (event) => { now.photos = event.target.checked; });
          if (!drop) return;
          // Anywhere on the page: the whole of it takes the file.
          const over = (event) => { event.preventDefault(); drop.classList.add('over'); }, off = () => drop.classList.remove('over');
          view.addEventListener('dragover', over); view.addEventListener('dragleave', off);
          view.addEventListener('drop', (event) => { event.preventDefault(); off(); void read(ctx, event.dataTransfer?.files?.[0]); });
        }
      };
    },
    async act(ctx, act, hit, view){
      const now = ctx.data.import, catalog = array(ctx.data.settings?.tags);
      if (act === 'choose') { view.querySelector('[data-file]').click(); return; }
      if (act === 'same') { now.same = hit.dataset.same; ctx.refresh(); return; }
      if (act === 'untag') { now.tags = now.tags.filter((id) => id !== hit.dataset.tag); ctx.refresh(); return; }
      if (act === 'tag') { menu(hit, catalog.filter((one) => one.id !== 'org' && one.enabled !== false && !now.tags.includes(one.id)).map((one) => ({ id:one.id, label:one.label, icon:'fa-tag' })), (item) => { now.tags.push(item.id); ctx.refresh(); }); return; }
      if (act === 'column') {
        const fields = FIELDS(), at = hit.dataset.column, names = array(now.preview.mapping_fields).length ? now.preview.mapping_fields : Object.keys(fields);
        menu(hit, names.map((id) => ({ id, label:fields[id] || id, on:now.mapping[at] === id })), (item) => { now.mapping = { ...now.mapping, [at]:item.id }; void read(ctx, now.file, now.mapping); });
        return;
      }
      if (act === 'over') { const id = now.step === 'check' && now.preview?.import_id; ctx.data.import = START(); ctx.refresh(); if (id) void api().discard(ctx.org, id).catch(() => null); return; }
      if (act === 'see') { ctx.close?.(); root.Portal?.navigation?.navigate?.({ tab:'contacts', sub:null, settingsView:null, settingsEntity:null, contactsWorkspace:null, contactsSettingsView:null }, { source:'contacts-import-open', ownedKeys:['tab', 'contactsWorkspace', 'contactsSettingsView'] }); return; }
      if (act !== 'go' || now.busy) return;
      now.busy = true; now.wrong = ''; ctx.refresh();
      try {
        now.result = await api().commit(ctx.org, now.preview.import_id, { tags:now.tags, duplicateAction:now.same, import_photos:now.photos });
        now.step = 'done'; ctx.fresh('imports');
        root.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail:{ redraw:true } }));
      } catch (error) { ctx.say('failed', clean(error?.message) || t('contacts_not_done', 'Nothing was imported. Try again.')); }
      now.busy = false; ctx.refresh();
    }
  });

  // ---- History -----------------------------------------------------------------------------------------------------------------
  S.define({
    id:'history', icon:'fa-clock-rotate-left', title:() => t('contacts_history', 'History'), find:'import history undo previous imports', allowed:company,
    load:async (ctx) => { ctx.data.imports = array((await ctx.read('imports', () => api().list(ctx.org)))?.imports).map(object).filter((one) => one.status !== 'pending'); },
    draw(ctx){
      const date = (value) => { const at = new Date(value); return Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString(locale(), { month:'short', day:'numeric', year:'numeric' }); };
      const line = (one) => {
        const got = object(one.counts), back = object(one.undo_counts), undone = one.status === 'undone';
        const said = undone ? [t('contacts_removed', '{count} removed', { count:count(back.removed) }), Number(back.kept) ? t('contacts_kept', '{count} kept, in use', { count:count(back.kept) }) : ''] : [t('contacts_created', '{count} added', { count:count(got.created) }), Number(got.updated) ? t('contacts_updated', '{count} updated', { count:count(got.updated) }) : '', Number(got.skipped) ? t('contacts_skipped', '{count} left as they were', { count:count(got.skipped) }) : ''];
        return row({ icon:'fa-file-import', label:clean(one.filename || one.source_label) || t('contacts_import', 'Import'), note:[date(one.created_at), ...said, clean(one.actor_email)].filter(Boolean).join(' · '),
          control:`${array(one.tags).slice(0, 3).map((tag) => chip(array(ctx.data.settings?.tags).find((entry) => entry.id === tag)?.label || tag)).join('')}${undone ? chip(t('contacts_undone', 'Undone')) : button(t('contacts_undo', 'Undo'), `data-act="undo" data-import="${esc(one.id)}" title="${esc(t('contacts_undo_tip', 'Removes the contacts it added. One with a project or an event since then stays.'))}"`)}` });
      };
      return ctx.data.imports.length ? group('', ctx.data.imports.map(line).join('')) : empty('fa-clock-rotate-left', t('contacts_no_imports', 'No imports yet'), button(t('contacts_import_file', 'Import a file'), 'data-go="import"'));
    },
    act(ctx, act, hit){
      const one = ctx.data.imports.find((entry) => clean(entry.id) === hit.dataset.import);
      ctx.confirm(hit, t('contacts_undo_sure', 'Remove {count}?', { count:count(object(one?.counts).created) }), async () => {
        hit.disabled = true;
        try { ctx.say('saving'); await api().undo(ctx.org, one.id); ctx.fresh('imports'); ctx.say('saved'); root.dispatchEvent(new CustomEvent('fm:projects:refresh', { detail:{ redraw:true } })); ctx.refresh(); }
        catch (error) { hit.disabled = false; ctx.say('failed', error?.message); }
      });
    }
  });

  // ---- Tags and how contacts are kept --------------------------------------------------------------------------------------------
  S.define({
    id:'settings', icon:'fa-tags', title:() => t('contacts_keeping', 'Tags and matching'), find:'contact tags catalog time zone duplicates reuse matching email phone preferences', allowed:company, load:settings,
    draw(ctx){
      const shape = (value) => ({ tags:array(value.tags), track_time_zones:value.track_time_zones === true, auto_attach_exact:value.auto_attach_exact !== false });
      const which = ctx.doc('contacts:settings', () => ({
        value:shape(clone(ctx.data.settings)),
        write:async (value) => {
          const saved = object((await root.PlatformAPI.contacts.saveSettings(ctx.org, { version:2, ...shape(value) })).settings);
          ctx.data.settings = saved; ctx.fresh('contacts');
          root.dispatchEvent(new CustomEvent('fm:contact-tags:updated'));
          root.dispatchEvent(new CustomEvent('fm:contact-settings:updated', { detail:{ track_time_zones:saved.track_time_zones === true } }));
          return null;
        }
      }));
      const put = (tags) => { which.set('tags', tags); ctx.refresh(); };
      ctx.data.putTags = put;
      return {
        html:`<div data-doc="contacts:settings">${group(t('contacts_tags', 'Tags'), `${which.get('tags').map((one, index) => one.id === 'org' ? '' : `<div class="fmst-row fmas-item"><span class="fmst-row-icon">${fa('fa-tag')}</span>${input(`tags.${index}.label`, { label:t('contacts_tag_name', 'Tag'), attrs:'data-needed maxlength="80"' })}${sw(`tags.${index}.enabled`, t('contacts_tag_on', 'Offer {name}', { name:one.label }), `title="${esc(t('contacts_tag_on_tip', 'Off: it stays on contacts that have it, and is not offered.'))}"`)}<button type="button" class="fmst-x" data-act="gone" data-tag="${esc(one.id)}" aria-label="${esc(t('remove', 'Remove'))}" title="${esc(t('contacts_tag_gone', 'Remove it from this list. Contacts that have it keep it.'))}">${fa('fa-xmark')}</button></div>`).join('')}${adder(t('contacts_tag_new', 'New tag'))}`, { tip:t('contacts_tags_tip', 'The {org} tag is not here: it follows the kind of contact.', { org:term('contacts.org', 'Org') }) })}
          ${group(t('contacts_keep', 'Keeping contacts'), `${toggle('auto_attach_exact', t('contacts_reuse', 'Use the contact with the same email or phone'), { icon:'fa-user-check', attrs:`title="${esc(t('contacts_reuse_tip', 'A new lead with an email or phone you know goes to that contact, not to a second one.'))}"` })}${toggle('track_time_zones', t('contacts_zones', 'Keep each contact’s time zone'), { icon:'fa-globe' })}`)}</div>`,
        ready:(view) => onAdd(view, (label) => put([...which.get('tags'), { id:`tag_${root.crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`, label, enabled:true }]))
      };
    },
    act(ctx, act, hit){ ctx.data.putTags(ctx.docOf(hit).get('tags').filter((one) => one.id !== hit.dataset.tag)); }
  });
  root.FirstMateContactsSettings = S;
})(window);
